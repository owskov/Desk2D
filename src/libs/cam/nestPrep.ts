/**
 * nesting-rodet-fil: help the user when the opened drawing is messy. Pure functions for the Nesting Studio:
 *  - duplicates (lines, arcs, circles drawn twice or overlapping) in the geometry that feeds the parts, with the
 *    Overkill cleanup that removes them in one undo step;
 *  - outlines that do not close, with the reason in numbers (overlap, gap, branch) and the fix that would help;
 *  - outlines that look like a title block or a drawing frame, so they are never offered as a part without a word.
 * Nothing here edits the drawing on its own: the Studio shows the findings and the user chooses.
 */
import {
  CadDocument,
  CadEntity,
  explodeEntity,
  isEntityVisible,
  overkillDocument,
  sampleSplineEntity,
} from '@core/index';
import { arcEndpoints, dist, distPointToSegment, pointInPolygon, type Point2D } from '@geom/index';
import type { ExtractedNestPart, SkippedNestEntity } from './nestingEngine';

const UNIT_TO_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const mmToDoc = (doc: CadDocument, mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);

/** Same tolerance as the OVERKILL command. */
const DUP_TOL = 1e-3;

// ---------------------------------------------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------------------------------------------

export interface NestDuplicateCount {
  /** Lines and polylines drawn twice or overlapping another line. */
  lines: number;
  arcs: number;
  circles: number;
  other: number;
  total: number;
  /**
   * Objects drawn twice that Remove duplicates keeps, because a dimension, hatch, constraint or group is linked to
   * them (as OVERKILL does). They are still cut twice: the Studio warns and does not offer to remove them.
   */
  linked: number;
}

const countRemoved = (removed: readonly CadEntity[], linked = 0): NestDuplicateCount => {
  const c: NestDuplicateCount = { lines: 0, arcs: 0, circles: 0, other: 0, total: removed.length, linked };
  for (const e of removed) {
    if (e.type === 'line' || e.type === 'polyline') c.lines++;
    else if (e.type === 'arc') c.arcs++;
    else if (e.type === 'circle') c.circles++;
    else c.other++;
  }
  return c;
};

/**
 * Overkill on the given ids only: identical lines, arcs, circles and polylines, and lines that overlap a
 * collinear line (lines that merely touch end to end are left alone). Locked layers are never touched.
 */
export function removeNestDuplicates(doc: CadDocument, scopeIds: readonly string[]): { doc: CadDocument; count: NestDuplicateCount } {
  const scope = new Set(scopeIds);
  const inScope = doc.entities.filter((e) => scope.has(e.id));
  // An empty scope means "everything" to Overkill: never pass one.
  if (inScope.length < 2 || inScope.length > NEST_DUP_MAX_OBJECTS) return { doc, count: countRemoved([]) };
  // The whole drawing, limited to the parts: Overkill sees the dimensions, hatches and constraints outside the parts
  // that are linked to an object and keeps it. It compares only objects in scope.
  // Overkill compares every pair of lines, circles and arcs of one style; give it only those that could be copies.
  const candidates = duplicateCandidates(inScope);
  if (candidates.size < 2) return { doc, count: countRemoved([]) };
  const res = overkillDocument(doc, DUP_TOL, candidates, true);
  const linked = Math.max(0, unlinkedDuplicateCount(doc, inScope.filter((e) => candidates.has(e.id))) - res.removedEntities.length);
  if (res.removedEntities.length === 0) return { doc, count: countRemoved([], linked) };
  return { doc: res.doc, count: countRemoved(res.removedEntities, linked) };
}

/**
 * The objects that could be a copy of another one by the Overkill rules (with a margin): lines on top of each other,
 * circles and arcs with the same centre and radius. Polylines are compared by Overkill in linear time and always
 * pass. A spatial grid keeps this near linear; Overkill then decides on the few candidates.
 */
function duplicateCandidates(entities: readonly CadEntity[]): Set<string> {
  const out = new Set<string>();
  type Box = { e: CadEntity; minX: number; minY: number; maxX: number; maxY: number };
  const boxes: Box[] = [];
  const m = DUP_TOL * 2;
  for (const e of entities) {
    if (e.type === 'line') {
      boxes.push({ e, minX: Math.min(e.p1.x, e.p2.x) - m, minY: Math.min(e.p1.y, e.p2.y) - m, maxX: Math.max(e.p1.x, e.p2.x) + m, maxY: Math.max(e.p1.y, e.p2.y) + m });
    } else if (e.type === 'circle' || e.type === 'arc') {
      boxes.push({ e, minX: e.center.x - m, minY: e.center.y - m, maxX: e.center.x + m, maxY: e.center.y + m });
    } else out.add(e.id);
  }
  if (boxes.length < 2) return out;
  // Cell size from the average object: most objects touch one to four cells.
  let span = 0;
  for (const b of boxes) span += Math.max(b.maxX - b.minX, b.maxY - b.minY);
  const cell = Math.max(span / boxes.length, DUP_TOL * 100);
  const grid = new Map<string, number[]>();
  const big: number[] = [];
  boxes.forEach((b, i) => {
    const x0 = Math.floor(b.minX / cell), x1 = Math.floor(b.maxX / cell);
    const y0 = Math.floor(b.minY / cell), y1 = Math.floor(b.maxY / cell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) { big.push(i); return; }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = `${x},${y}`;
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
  });
  const lineOff = (a: Extract<CadEntity, { type: 'line' }>, p: Point2D) => distToInfiniteLine(p, a.p1, a.p2);
  const could = (a: CadEntity, b: CadEntity): boolean => {
    if (a.type !== b.type) return false;
    if (a.type === 'line' && b.type === 'line') {
      const on = (u: typeof a, v: typeof a) => lineOff(u, v.p1) <= m && lineOff(u, v.p2) <= m;
      if (!on(a, b) && !on(b, a)) return false;
      const dx = a.p2.x - a.p1.x, dy = a.p2.y - a.p1.y;
      const len = Math.hypot(dx, dy);
      if (len <= DUP_TOL) return true;
      const along = (p: Point2D) => ((p.x - a.p1.x) * dx + (p.y - a.p1.y) * dy) / len;
      const s = along(b.p1), t = along(b.p2);
      return Math.min(len, Math.max(s, t)) - Math.max(0, Math.min(s, t)) > -m;
    }
    if ((a.type === 'circle' && b.type === 'circle') || (a.type === 'arc' && b.type === 'arc')) {
      return dist(a.center, b.center) <= m && Math.abs(a.radius - b.radius) <= m;
    }
    return false;
  };
  const mark = (i: number, j: number) => {
    if (could(boxes[i].e, boxes[j].e)) {
      out.add(boxes[i].e.id);
      out.add(boxes[j].e.id);
    }
  };
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) mark(list[a], list[b]);
  }
  for (const i of big) for (let j = 0; j < boxes.length; j++) if (j !== i) mark(i, j);
  return out;
}

function distToInfiniteLine(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return dist(p, a);
  return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

/** How many of these objects Overkill would remove if nothing were linked to them (for the warning only). */
function unlinkedDuplicateCount(doc: CadDocument, entities: readonly CadEntity[]): number {
  const loose = entities.map((e) => (e.groupId || e.url ? { ...e, groupId: undefined, url: undefined } : e));
  return overkillDocument({ ...doc, constraints: [], entities: loose }, DUP_TOL, undefined, true).removedEntities.length;
}

/** Above this many objects in the parts the duplicate check is skipped. */
export const NEST_DUP_MAX_OBJECTS = 50000;

/** How many objects `removeNestDuplicates` would remove, by kind (nothing is changed). */
export function countNestDuplicates(doc: CadDocument, scopeIds: readonly string[]): NestDuplicateCount {
  return removeNestDuplicates(doc, scopeIds).count;
}

// ---------------------------------------------------------------------------------------------------------------
// Outlines that do not close
// ---------------------------------------------------------------------------------------------------------------

export type NestOpenOutlineFix = 'remove-duplicates' | 'bridge-gap' | 'none';

export interface NestOpenOutline {
  /** Stable key: the sorted entity ids. */
  key: string;
  entityIds: string[];
  /** Objects in the outline (lines, arcs, open polylines …). */
  objects: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** Longest stretch where two different collinear lines lie on top of each other (drawing units), 0 if none. */
  overlap: number;
  /** Middle of that stretch. */
  overlapAt?: Point2D;
  /** Pairs of identical lines (the same line drawn twice). */
  identical: number;
  /** Objects that Overkill would remove from this outline (identical or overlapping). */
  duplicates: number;
  /** Copies Overkill keeps because a dimension, hatch, constraint or group is linked to them. */
  linkedDuplicates: number;
  /** Largest distance between two open ends that belong together, after the duplicates are gone. */
  gap: { distance: number; at: Point2D } | null;
  /** Points where three or more objects meet (after the duplicates are gone). */
  branchPoints: number;
  fix: NestOpenOutlineFix;
  /** For `bridge-gap`: the chaining tolerance (drawing units) that closes every gap of this outline. */
  bridgeTolerance?: number;
  /** Part ids of loose discs (circles without holes) that lie inside this outline: probably its holes. */
  discPartIds: string[];
}

const OPEN_CURVE_REASON = 'Open curve (does not form a closed loop)';

function openEnds(e: CadEntity): [Point2D, Point2D] | null {
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints({ center: e.center, radius: e.radius, startAngle: e.startAngle, endAngle: e.endAngle, clockwise: e.clockwise });
    return [start, end];
  }
  if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) return [e.vertices[0], e.vertices[e.vertices.length - 1]];
  if (e.type === 'spline' && !e.closed) {
    const pts = sampleSplineEntity(e);
    return pts.length >= 2 ? [pts[0], pts[pts.length - 1]] : null;
  }
  return null;
}

/** Length along a line where `b` lies on top of `a` (collinear within `tol`), 0 when they only touch or are apart. */
function collinearOverlap(a: { p1: Point2D; p2: Point2D }, b: { p1: Point2D; p2: Point2D }, tol: number): number {
  const dx = a.p2.x - a.p1.x;
  const dy = a.p2.y - a.p1.y;
  const len = Math.hypot(dx, dy);
  if (len <= tol) return 0;
  const off = (p: Point2D) => Math.abs(dx * (p.y - a.p1.y) - dy * (p.x - a.p1.x)) / len;
  if (off(b.p1) > tol || off(b.p2) > tol) return 0;
  const along = (p: Point2D) => ((p.x - a.p1.x) * dx + (p.y - a.p1.y) * dy) / len;
  const s = along(b.p1);
  const t = along(b.p2);
  const o = Math.min(len, Math.max(s, t)) - Math.max(0, Math.min(s, t));
  return o > tol ? o : 0;
}

function bboxOf(ents: readonly CadEntity[]): NestOpenOutline['bbox'] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (p: Point2D) => {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  };
  for (const e of ents) {
    if (e.type === 'arc') {
      // Arc extremes: the end points plus every quadrant point the sweep passes.
      const ends = openEnds(e);
      if (ends) { add(ends[0]); add(ends[1]); }
      for (let q = 0; q < 4; q++) {
        const ang = (q * Math.PI) / 2;
        const sweep = (((e.clockwise ? e.startAngle - e.endAngle : e.endAngle - e.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const off = (((e.clockwise ? e.startAngle - ang : ang - e.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (off <= sweep) add({ x: e.center.x + e.radius * Math.cos(ang), y: e.center.y + e.radius * Math.sin(ang) });
      }
    } else if (e.type === 'line') {
      add(e.p1); add(e.p2);
    } else if (e.type === 'polyline') {
      for (const v of e.vertices) add(v);
    } else if (e.type === 'spline') {
      for (const p of sampleSplineEntity(e)) add(p);
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Cluster end points within `tol` and count how many object ends meet at each point. */
function endNodes(ends: readonly Point2D[], tol: number): Array<{ p: Point2D; degree: number }> {
  const nodes: Array<{ p: Point2D; degree: number }> = [];
  for (const p of ends) {
    const n = nodes.find((x) => dist(x.p, p) <= tol);
    if (n) n.degree++;
    else nodes.push({ p, degree: 1 });
  }
  return nodes;
}

/**
 * Group the open curves the extraction skipped into outlines and say why each does not close.
 * Only groups that are almost an outline are listed (two or more objects with an area, at most four open ends):
 * a stray bend line or a divider stays in the Ignored list as before.
 */
export function diagnoseOpenOutlines(
  doc: CadDocument,
  skipped: readonly SkippedNestEntity[],
  parts: readonly ExtractedNestPart[],
  opts: { chainTolerance?: number; maxBridge?: number; scopeIds?: readonly string[] } = {},
): NestOpenOutline[] {
  const chainTol = opts.chainTolerance ?? mmToDoc(doc, 0.05);
  const maxBridge = opts.maxBridge ?? mmToDoc(doc, 1);
  const linkTol = Math.max(maxBridge, chainTol);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const seen = new Set<string>();
  const ents: CadEntity[] = [];
  for (const s of skipped) {
    if (s.reason !== OPEN_CURVE_REASON || seen.has(s.entityId)) continue;
    seen.add(s.entityId);
    const e = byId.get(s.entityId);
    if (e && openEnds(e)) ents.push(e);
  }
  // A line drawn twice can vanish in the chaining without being listed anywhere: count it with its outline.
  if (opts.scopeIds && ents.length > 0) {
    const used = new Set(parts.flatMap((p) => p.sourceEntityIds));
    for (const id of opts.scopeIds) {
      const e = byId.get(id);
      if (!e || seen.has(id) || used.has(id) || !isEntityVisible(e, doc) || !openEnds(e)) continue;
      seen.add(id);
      ents.push(e);
    }
  }
  if (ents.length < 1 || ents.length > 4000) return [];

  // Union-find: objects whose ends are near each other, or lines lying on top of each other, form one group.
  const parent = ents.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a: number, b: number) => { parent[find(a)] = find(b); };
  const ends = ents.map((e) => openEnds(e)!);
  const cell = Math.max(linkTol, 1e-6);
  const grid = new Map<string, number[]>();
  ends.forEach((pair, i) => {
    for (const p of pair) {
      const cx = Math.floor(p.x / cell);
      const cy = Math.floor(p.y / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (j !== i && ends[j].some((q) => dist(p, q) <= linkTol)) unite(i, j);
          }
        }
      }
      const k = `${cx},${cy}`;
      const bucket = grid.get(k);
      if (bucket) bucket.push(i);
      else grid.set(k, [i]);
    }
  });
  const lineIdx = ents.map((e, i) => (e.type === 'line' ? i : -1)).filter((i) => i >= 0);
  if (lineIdx.length <= 1500) {
    for (let a = 0; a < lineIdx.length; a++) {
      for (let b = a + 1; b < lineIdx.length; b++) {
        const la = ents[lineIdx[a]], lb = ents[lineIdx[b]];
        if (la.type === 'line' && lb.type === 'line') {
          if (collinearOverlap(la, lb, DUP_TOL) > 0) unite(lineIdx[a], lineIdx[b]);
          // An end on the middle of another line (a T) connects them as well.
          else if ([lb.p1, lb.p2].some((p) => distPointToSegment(p, la.p1, la.p2) <= chainTol) ||
            [la.p1, la.p2].some((p) => distPointToSegment(p, lb.p1, lb.p2) <= chainTol)) unite(lineIdx[a], lineIdx[b]);
        }
      }
    }
  }
  const groups = new Map<number, number[]>();
  ents.forEach((_, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  });

  const discs = parts.filter((p) => (p.sourceKind === 'circle' || p.sourceKind === 'ellipse') && p.holes.length === 0);
  // One Overkill over the whole drawing, limited to these objects (never an empty scope): dimensions, hatches and
  // constraints linked to a copy keep it, as Remove duplicates will. Copies always share a group (same ends or overlap).
  const candidates = duplicateCandidates(ents);
  const res = candidates.size >= 2
    ? overkillDocument(doc, DUP_TOL, candidates, true)
    : { removedEntities: [] as CadEntity[], doc: { ...doc, entities: [] as CadEntity[] } };
  const cleaned = { removed: new Set(res.removedEntities.map((e) => e.id)), kept: new Map(res.doc.entities.map((e) => [e.id, e])) };
  const out: NestOpenOutline[] = [];
  for (const idx of groups.values()) {
    // One object alone is an outline only as a polyline or spline (for example loose lines joined with JOIN that
    // still have a gap); a single line or arc is an ordinary open curve.
    const single = idx.length === 1;
    if (single && ents[idx[0]].type !== 'polyline' && ents[idx[0]].type !== 'spline') continue;
    const group = idx.map((i) => ents[i]);
    const bbox = bboxOf(group);
    if (bbox.maxX - bbox.minX <= chainTol * 10 || bbox.maxY - bbox.minY <= chainTol * 10) continue;
    const ids = group.map((e) => e.id);

    let overlap = 0;
    let overlapAt: Point2D | undefined;
    let identical = 0;
    const lines = group.filter((e): e is Extract<CadEntity, { type: 'line' }> => e.type === 'line');
    const same = (a: Point2D, b: Point2D) => dist(a, b) <= DUP_TOL;
    for (let a = 0; a < lines.length; a++) {
      for (let b = a + 1; b < lines.length; b++) {
        const la = lines[a], lb = lines[b];
        if ((same(la.p1, lb.p1) && same(la.p2, lb.p2)) || (same(la.p1, lb.p2) && same(la.p2, lb.p1))) identical++;
        else {
          const o = collinearOverlap(la, lb, DUP_TOL);
          if (o > overlap) {
            overlap = o;
            // Middle of the stretch both lines cover: the ends of the shorter one, clamped to the other.
            const ends = [la.p1, la.p2, lb.p1, lb.p2].sort((p, q) => (p.x - q.x) || (p.y - q.y));
            overlapAt = { x: (ends[1].x + ends[2].x) / 2, y: (ends[1].y + ends[2].y) / 2 };
          }
        }
      }
    }
    // What is left after Overkill (on the whole drawing, so linked copies stay) decides whether the outline closes.
    const after = group.filter((e) => !cleaned.removed.has(e.id)).map((e) => cleaned.kept.get(e.id) ?? e);
    const nodes = endNodes(after.flatMap((e) => openEnds(e) ?? []), chainTol);
    const open = nodes.filter((n) => n.degree % 2 === 1);
    const branchPoints = nodes.filter((n) => n.degree >= 3).length;
    if (open.length > 4) continue;

    // Pair the open ends, nearest first; the widest pair is the gap that must be closed.
    let gap: NestOpenOutline['gap'] = null;
    const free = open.map((n) => n.p);
    while (free.length >= 2) {
      let best = { i: 0, j: 1, d: Infinity };
      for (let i = 0; i < free.length; i++) {
        for (let j = i + 1; j < free.length; j++) {
          const d = dist(free[i], free[j]);
          if (d < best.d) best = { i, j, d };
        }
      }
      if (!gap || best.d > gap.distance) {
        const p = free[best.i], q = free[best.j];
        gap = { distance: best.d, at: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } };
      }
      free.splice(best.j, 1);
      free.splice(best.i, 1);
    }

    const duplicates = ids.filter((id) => cleaned.removed.has(id)).length;
    const linkedDuplicates = identical > 0 || overlap > 0
      ? Math.max(0, unlinkedDuplicateCount(doc, group.filter((e) => candidates.has(e.id))) - duplicates)
      : 0;
    let fix: NestOpenOutlineFix = 'none';
    let bridgeTolerance: number | undefined;
    // Remove duplicates is offered only when it removes every copy; a linked copy must be fixed by hand.
    if (duplicates > 0 && linkedDuplicates === 0) fix = 'remove-duplicates';
    else if (gap && gap.distance <= maxBridge && branchPoints === 0) {
      fix = 'bridge-gap';
      // Just above the gap, rounded up to 0.01 mm, never below the default.
      const step = mmToDoc(doc, 0.01);
      bridgeTolerance = Math.max(chainTol, Math.ceil((gap.distance * 1.05) / step) * step);
    }
    const inside = (p: ExtractedNestPart) => {
      const xs = p.outerPolygon.map((q) => q.x), ys = p.outerPolygon.map((q) => q.y);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      return cx > bbox.minX && cx < bbox.maxX && cy > bbox.minY && cy < bbox.maxY &&
        Math.max(...xs) - Math.min(...xs) < bbox.maxX - bbox.minX && Math.max(...ys) - Math.min(...ys) < bbox.maxY - bbox.minY;
    };
    const discPartIds = discs.filter(inside).map((p) => p.id);
    // A single open polyline counts only when it almost closes or has loose discs inside (not an L-shaped path).
    if (single) {
      const diag = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
      if (!gap || (gap.distance > diag * 0.1 && discPartIds.length === 0)) continue;
    }
    out.push({
      key: [...ids].sort().join('|'),
      entityIds: ids,
      objects: ids.length,
      bbox,
      overlap,
      overlapAt,
      identical,
      duplicates,
      linkedDuplicates,
      gap,
      branchPoints,
      fix,
      bridgeTolerance,
      discPartIds,
    });
  }
  out.sort((a, b) => (b.bbox.maxX - b.bbox.minX) * (b.bbox.maxY - b.bbox.minY) - (a.bbox.maxX - a.bbox.minX) * (a.bbox.maxY - a.bbox.minY));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Title blocks and drawing frames
// ---------------------------------------------------------------------------------------------------------------

/** Names that only mean a title block (TITLEBLOCK, CARTOUCHE, SCHRIFTFELD …): enough on their own. */
const TITLE_WORDS = /(title[\s_-]*block|titel[\s_-]*(blok|block|feld|felt|f[aä]lt)|tittel[\s_-]*(blokk|felt)|namnruta|cartouche|cartiglio|schriftfeld|标题栏|图签)/i;
/**
 * Words that also name real parts: a sign (rótulo, tabliczka), a stamp or punch (stempel, carimbo), a box
 * (cajetín), a cap (başlık), a heading (title, titel, antet, 标题). They need text or parts inside to count as
 * sure; alone they only tag the part "title block?" and it is nested.
 */
const TITLE_MAYBE_WORDS = /(title|titel|tittel|r[oó]tulo|cajet[ií]n|tytu[lł]|tabliczka|antet|ba[sş]l[iı]k|stempel|carimbo|标题)/i;
/** Words for a frame or border. On their own they are not enough: woodworkers draw face frames as parts. */
const FRAME_WORDS = /(frame|border|bordure|rahmen|ramme|cadre|cornice|marco|kader|ramka|[cç]er[cç]eve|moldura|quadro|图框)/i;

export interface NestNonPartSuspect {
  /** Stable key: the sorted ids that would be left out. */
  key: string;
  partId: string;
  kind: 'title-block' | 'frame';
  /** Sure enough to leave it out by default (a telling layer or block name); otherwise only a warning. */
  certain: boolean;
  /** The layer or block name that gave it away, if any. */
  name?: string;
  /** Other parts that lie inside it. */
  enclosedParts: number;
  /** Texts inside its outline. */
  texts: number;
  /** Top-level entity ids to leave out of the nesting (empty when a block also holds real parts). */
  outerIds: string[];
  width: number;
  height: number;
  label: string;
}

function textAnchors(doc: CadDocument): Point2D[] {
  const pts: Point2D[] = [];
  let inserts = 0;
  const visit = (e: CadEntity, depth: number) => {
    if ((e.type === 'text' || e.type === 'mtext') && e.text.trim()) pts.push(e.position);
    else if (e.type === 'insert' && depth < 2 && inserts++ < 400) {
      for (const child of explodeEntity(e, doc) ?? []) visit(child, depth + 1);
    }
  };
  for (const e of doc.entities) if (isEntityVisible(e, doc)) visit(e, 0);
  return pts;
}

/**
 * Parts that look like a title block or a drawing frame rather than a part:
 *  - certain: the layer or block name says title block (TITLEBLOCK, CARTOUCHE …), or a word that may also name a
 *    part (TITLE, STEMPEL, RÓTULO …) or frame/border, and the outline holds other parts or text;
 *  - uncertain: such a word alone, the outline holds other parts in its opening (a frame), or it has no holes and
 *    two or more texts.
 */
export function findNonPartSuspects(doc: CadDocument, parts: readonly ExtractedNestPart[]): NestNonPartSuspect[] {
  if (parts.length === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const anchors = textAnchors(doc);
  const centre = (p: ExtractedNestPart): Point2D => {
    const xs = p.outerPolygon.map((q) => q.x), ys = p.outerPolygon.map((q) => q.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  };
  const centres = parts.map(centre);
  const found: NestNonPartSuspect[] = [];
  parts.forEach((p, i) => {
    const insert = p.sourceKind === 'block' ? byId.get(p.sourceEntityIds[0]) : undefined;
    const names = [p.layer, ...(insert?.type === 'insert' ? [insert.blockName, insert.layer] : [])];
    const title = names.find((n) => TITLE_WORDS.test(n));
    const maybeTitle = title ? undefined : names.find((n) => TITLE_MAYBE_WORDS.test(n));
    const frame = names.find((n) => FRAME_WORDS.test(n));
    let enclosed = 0;
    parts.forEach((q, j) => {
      if (j !== i && q.grossArea < p.grossArea && p.holes.some((h) => pointInPolygon(centres[j], h.polygon))) enclosed++;
    });
    const texts = anchors.filter((a) => pointInPolygon(a, p.outerPolygon)).length;
    const inside = enclosed > 0 || texts > 0;
    const certain = Boolean(title) || ((Boolean(maybeTitle) || Boolean(frame)) && inside);
    const suspect = certain || Boolean(maybeTitle) || enclosed > 0 || (p.holes.length === 0 && texts >= 2);
    if (!suspect) return;
    const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
    const outerIds = insert ? [insert.id] : p.sourceEntityIds.filter((id) => !holeIds.has(id));
    found.push({
      key: '',
      partId: p.id,
      kind: enclosed > 0 ? 'frame' : 'title-block',
      certain,
      name: title ?? maybeTitle ?? (certain ? frame : undefined),
      enclosedParts: enclosed,
      texts,
      outerIds,
      width: p.width,
      height: p.height,
      label: p.label,
    });
  });
  // A block that also yields real parts cannot be left out by its insert id: the user unticks the row instead.
  const suspectIds = new Set(found.map((s) => s.partId));
  for (const s of found) {
    if (s.outerIds.length === 1 && byId.get(s.outerIds[0])?.type === 'insert' &&
      parts.some((q) => !suspectIds.has(q.id) && q.sourceEntityIds.includes(s.outerIds[0]))) s.outerIds = [];
    s.key = s.outerIds.length ? [...s.outerIds].sort().join('|') : `part:${s.partId}`;
  }
  return found;
}

// ---------------------------------------------------------------------------------------------------------------
// Polylines that run back on themselves
// ---------------------------------------------------------------------------------------------------------------

/**
 * Remove zero-length segments and straight "spikes" (a segment that runs straight back over the previous one) from
 * a polyline. A closed polyline made by an old JOIN over an overlap goes 40 mm back and forth; without this the
 * nesting calls it self-intersecting. Returns null when nothing changes.
 */
export function removePolylineSpikes<V extends { x: number; y: number; bulge?: number }>(
  vertices: readonly V[],
  closed: boolean,
  tol: number,
): V[] | null {
  const straight = (v: V) => !(v.bulge ?? 0);
  const zero = (a: V, b: V) => Math.hypot(b.x - a.x, b.y - a.y) <= tol;
  // a→b→c runs straight back: both segments straight and collinear, pointing opposite ways.
  const spike = (a: V, b: V, c: V) => {
    if (!straight(a) || !straight(b)) return false;
    const ab = Math.hypot(b.x - a.x, b.y - a.y);
    const bc = Math.hypot(c.x - b.x, c.y - b.y);
    if (ab <= tol || bc <= tol) return false;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
    return Math.abs(cross) <= tol * Math.max(ab, bc) && dot < 0;
  };
  let changed = false;
  // One pass with a stack: O(n) also for very long polylines.
  const out: V[] = [];
  for (const v of vertices) {
    const top = out[out.length - 1];
    if (top && straight(top) && zero(top, v)) {
      // Zero-length segment top→v: v is dropped, top continues with v's outgoing bulge.
      out[out.length - 1] = { ...top, bulge: v.bulge };
      changed = true;
      continue;
    }
    while (out.length >= 2 && spike(out[out.length - 2], out[out.length - 1], v)) {
      out.pop();
      changed = true;
    }
    out.push({ ...v });
  }
  if (closed) {
    for (let guard = out.length; guard > 0 && out.length > 3; guard--) {
      const n = out.length;
      const last = out[n - 1], first = out[0];
      if (straight(last) && zero(last, first)) out.pop();
      else if (spike(out[n - 2], last, first)) out.pop();
      else if (spike(last, first, out[1])) out.shift();
      else break;
      changed = true;
    }
  }
  return changed ? out : null;
}
