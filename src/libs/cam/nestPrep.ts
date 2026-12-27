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
  createId,
  explodeEntity,
  isEntityLocked,
  isEntityVisible,
  linkedEntityIds,
  overkillDocument,
  overkillStyleKey,
  polylineGeometryKey,
  sampleSplineEntity,
} from '@core/index';
import { arcEndpoints, decomposePolyline, dist, distPointToSegment, pointInPolygon, type Point2D } from '@geom/index';
// nestingEngine imports removePolylineSpikes from here; both are only called after the modules have loaded.
import { extractNestableParts, isBendInstruction, isMarkingLayer, type ExtractedNestPart, type SkippedNestEntity } from './nestingEngine';

const UNIT_TO_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const mmToDoc = (doc: CadDocument, mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);

/** Same tolerance as the OVERKILL command. */
const DUP_TOL = 1e-3;

// ---------------------------------------------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------------------------------------------

export interface NestDuplicateCount {
  /** Lines and polylines drawn twice, overlapping another line or lying on another object's edge. */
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

export interface NestDuplicateOptions {
  /**
   * The parts extracted from this drawing. A line or arc that closes a part (for example the shared edge of a
   * neighbouring part drawn with lines) is never a copy of the polyline edge it lies on. Read from the drawing
   * when left out and needed.
   */
  parts?: readonly ExtractedNestPart[];
}

/**
 * Overkill on the given ids only: identical lines, arcs, circles and polylines, and lines that overlap a
 * collinear line (lines that merely touch end to end are left alone). Then lines, arcs and polylines that lie on top
 * of another object's edge (a line on a polyline edge, an arc on a slot's arc, the same outline drawn twice) are
 * removed, or trimmed to the part that is not on the edge. Nothing that closes a part is removed or trimmed, so no
 * outline opens. Locked layers are never touched.
 */
export function removeNestDuplicates(
  doc: CadDocument,
  scopeIds: readonly string[],
  opts: NestDuplicateOptions = {},
): { doc: CadDocument; count: NestDuplicateCount } {
  const scope = new Set(scopeIds);
  const inScope = doc.entities.filter((e) => !e.isoLinkId && scope.has(e.id));
  // An empty scope means "everything" to Overkill: never pass one.
  if (inScope.length < 2 || inScope.length > NEST_DUP_MAX_OBJECTS) return { doc, count: countRemoved([]) };
  // The whole drawing, limited to the parts: Overkill sees the dimensions, hatches and constraints outside the parts
  // that are linked to an object and keeps it. It compares only objects in scope.
  // Overkill compares every pair of lines, circles and arcs of one style; give it only those that could be copies.
  const candidates = duplicateCandidates(inScope);
  let base = doc;
  let removed: CadEntity[] = [];
  let linked = 0;
  if (candidates.size >= 2) {
    const res = overkillDocument(doc, DUP_TOL, candidates, true);
    linked = Math.max(0, unlinkedDuplicateCount(doc, inScope.filter((e) => candidates.has(e.id))) - res.removedEntities.length);
    if (res.removedEntities.length > 0) {
      base = res.doc;
      removed = res.removedEntities;
    }
  }
  const cov = removeCoveredObjects(base, scope, opts.parts);
  linked += cov.linked;
  if (cov.touched.length === 0) return { doc: base, count: countRemoved(removed, linked) };
  return { doc: cov.doc, count: countRemoved([...removed, ...cov.touched], linked) };
}

// ---------------------------------------------------------------------------------------------------------------
// Objects on top of another object's edge
// ---------------------------------------------------------------------------------------------------------------

/** A straight piece, or an arc counter-clockwise from `a0` over `sweep` (radians, up to 2π). */
type EdgePrim =
  | { kind: 'line'; a: Point2D; b: Point2D; len: number }
  | { kind: 'arc'; c: Point2D; r: number; a0: number; sweep: number; len: number };

interface IndexedPrim {
  owner: string;
  prim: EdgePrim;
  alive: boolean;
  /** Lookup stamp, so a piece in several cells is returned once. */
  seen: number;
  minX: number; minY: number; maxX: number; maxY: number;
}

const TAU = 2 * Math.PI;
const normAng = (a: number) => ((a % TAU) + TAU) % TAU;
/** Covered or left stretches shorter than this are ignored (drawing units). */
const PIECE_MIN = DUP_TOL * 10;

function linePrim(a: Point2D, b: Point2D): EdgePrim | null {
  const len = dist(a, b);
  return len > DUP_TOL ? { kind: 'line', a, b, len } : null;
}

/** Counter-clockwise form of an arc given by start, end and direction. */
function arcPrim(c: Point2D, r: number, start: number, end: number, clockwise: boolean | undefined, full = false): EdgePrim | null {
  const a0 = clockwise ? end : start;
  let sweep = full ? TAU : normAng(clockwise ? start - end : end - start);
  if (!full && sweep <= 1e-12) sweep = TAU;
  return r > DUP_TOL ? { kind: 'arc', c, r, a0: normAng(a0), sweep, len: r * sweep } : null;
}

/** The pieces of an object in its own direction, with whether each arc runs clockwise there. */
function entityPrims(e: CadEntity): Array<{ prim: EdgePrim; cw: boolean }> {
  const out: Array<{ prim: EdgePrim; cw: boolean }> = [];
  const push = (prim: EdgePrim | null, cw = false) => { if (prim) out.push({ prim, cw }); };
  if (e.type === 'line') push(linePrim(e.p1, e.p2));
  else if (e.type === 'arc') push(arcPrim(e.center, e.radius, e.startAngle, e.endAngle, e.clockwise), Boolean(e.clockwise));
  else if (e.type === 'circle') push(arcPrim(e.center, e.radius, 0, 0, false, true));
  else if (e.type === 'polyline' && e.vertices.length >= 2) {
    for (const pc of decomposePolyline(e.vertices, e.closed)) {
      if (pc.kind === 'line') push(linePrim(pc.p1, pc.p2));
      else push(arcPrim(pc.arc.center, pc.arc.radius, pc.arc.startAngle, pc.arc.endAngle, pc.arc.clockwise), Boolean(pc.arc.clockwise));
    }
  }
  return out;
}

function primBox(p: EdgePrim): { minX: number; minY: number; maxX: number; maxY: number } {
  if (p.kind === 'line') {
    return { minX: Math.min(p.a.x, p.b.x), minY: Math.min(p.a.y, p.b.y), maxX: Math.max(p.a.x, p.b.x), maxY: Math.max(p.a.y, p.b.y) };
  }
  // The circle's box is enough for a spatial lookup.
  return { minX: p.c.x - p.r, minY: p.c.y - p.r, maxX: p.c.x + p.r, maxY: p.c.y + p.r };
}

const pointOnPrim = (p: EdgePrim, t: number): Point2D =>
  p.kind === 'line'
    ? { x: p.a.x + (p.b.x - p.a.x) * t, y: p.a.y + (p.b.y - p.a.y) * t }
    : { x: p.c.x + p.r * Math.cos(p.a0 + p.sweep * t), y: p.c.y + p.r * Math.sin(p.a0 + p.sweep * t) };

/** The stretches of `p` (parameter 0..1, counter-clockwise for arcs) that lie on `k` within the tolerance. */
const NOT_COVERED: Array<[number, number]> = [];
function coveredBy(p: EdgePrim, k: EdgePrim): Array<[number, number]> {
  if (p.kind === 'line' && k.kind === 'line') {
    const dx = p.b.x - p.a.x, dy = p.b.y - p.a.y;
    // k lies wholly on one side of p's line, farther than the tolerance: nothing of it is on p.
    const ca = (dx * (k.a.y - p.a.y) - dy * (k.a.x - p.a.x)) / p.len, cb = (dx * (k.b.y - p.a.y) - dy * (k.b.x - p.a.x)) / p.len;
    if ((ca > DUP_TOL && cb > DUP_TOL) || (ca < -DUP_TOL && cb < -DUP_TOL)) return NOT_COVERED;
    const along = (q: Point2D) => ((q.x - p.a.x) * dx + (q.y - p.a.y) * dy) / (p.len * p.len);
    const s = along(k.a), t = along(k.b);
    const lo = Math.max(0, Math.min(s, t)), hi = Math.min(1, Math.max(s, t));
    if ((hi - lo) * p.len <= DUP_TOL) return NOT_COVERED;
    // Both ends of the shared stretch lie on k, so the whole stretch does.
    if (distPointToSegment(pointOnPrim(p, lo), k.a, k.b) > DUP_TOL || distPointToSegment(pointOnPrim(p, hi), k.a, k.b) > DUP_TOL) return NOT_COVERED;
    return [[lo, hi]];
  }
  if (p.kind === 'arc' && k.kind === 'arc') {
    if (dist(p.c, k.c) > DUP_TOL || Math.abs(p.r - k.r) > DUP_TOL) return NOT_COVERED;
    if (k.sweep >= TAU - 1e-9) return [[0, 1]];
    const off = normAng(k.a0 - p.a0);
    const out: Array<[number, number]> = [];
    for (const start of [off, off - TAU]) {
      const lo = Math.max(0, start), hi = Math.min(p.sweep, start + k.sweep);
      if ((hi - lo) * p.r > DUP_TOL) out.push([lo / p.sweep, hi / p.sweep]);
    }
    return out;
  }
  return NOT_COVERED;
}

/** Merge intervals and return the stretches of 0..1 that are not covered. */
function uncovered(intervals: Array<[number, number]>, len: number): Array<[number, number]> {
  intervals.sort((a, b) => a[0] - b[0]);
  const gapMin = PIECE_MIN / len;
  const out: Array<[number, number]> = [];
  let at = 0;
  for (const [lo, hi] of intervals) {
    if (lo - at > gapMin) out.push([at, lo]);
    at = Math.max(at, hi);
  }
  if (1 - at > gapMin) out.push([at, 1]);
  return out;
}

/** Objects that belong to a group, carry a hyperlink, or were made by nesting, CAM, cut list, array, slot or engraving. */
const isAssociated = (e: CadEntity) => Boolean(e.groupId || e.url || e.nestCopy || e.camKerf || e.cutListMeta || e.arrayMeta ||
  (e.type === 'polyline' && (e.slotMeta || e.nestedOutput || e.engravingStroke)));

const NEST_UI_EXTRACT = { groupHoles: true, attachMarkings: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true } as const;

/**
 * Lines, arcs and polylines in scope that lie (wholly or partly) on top of another object's edge. A loose one is
 * removed, or trimmed to what is not on the edge; one that closes a part is left alone, unless that whole part lies
 * on one closed outline (the same plate drawn twice). A closed polyline is removed only when it lies wholly on one
 * other closed outline. Later objects in the drawing are treated as the copies.
 */
function removeCoveredObjects(
  doc: CadDocument,
  scope: ReadonlySet<string>,
  givenParts: readonly ExtractedNestPart[] | undefined,
): { doc: CadDocument; touched: CadEntity[]; linked: number } {
  const none = { doc, touched: [] as CadEntity[], linked: 0 };
  const ents = doc.entities.filter((e) => !e.isoLinkId && scope.has(e.id) && isEntityVisible(e, doc) &&
    (e.type === 'line' || e.type === 'arc' || e.type === 'circle' || e.type === 'polyline'));
  if (ents.length < 2) return none;

  const byId = new Map(ents.map((e) => [e.id, e]));
  // Spatial index of every piece of every object, sized from the average piece.
  const index: IndexedPrim[] = [];
  const add = (owner: string, prim: EdgePrim) => {
    const b = primBox(prim);
    const item: IndexedPrim = { owner, prim, alive: true, seen: 0, minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
    index.push(item);
    return item;
  };
  const primsOf = new Map<string, Array<{ prim: EdgePrim; cw: boolean }>>();
  const itemsOf = new Map<string, IndexedPrim[]>();
  // Circles only matter to arcs: leave them out when nothing else is curved.
  const curved = ents.some((e) => e.type === 'arc' || (e.type === 'polyline' && e.vertices.some((v) => v.bulge)));
  for (const e of ents) {
    if (e.type === 'circle' && !curved) continue;
    const ps = entityPrims(e);
    primsOf.set(e.id, ps);
    itemsOf.set(e.id, ps.map((p) => add(e.id, p.prim)));
  }
  if (index.length < 2) return none;
  let span = 0;
  for (const it of index) span += Math.max(it.maxX - it.minX, it.maxY - it.minY);
  const cell = Math.max(span / index.length, DUP_TOL * 100);
  // Numeric cell keys: a hash collision only adds a candidate, the geometry test decides.
  const key = (x: number, y: number) => (Math.imul(x, 92837111) ^ Math.imul(y, 689287499)) | 0;
  // A line only lies on lines and an arc only on arcs or circles: one grid each.
  const grids = { line: new Map<number, IndexedPrim[]>(), arc: new Map<number, IndexedPrim[]>() };
  const bigs = { line: [] as IndexedPrim[], arc: [] as IndexedPrim[] };
  const cellsOf = (b: { minX: number; minY: number; maxX: number; maxY: number }) => {
    const x0 = Math.floor((b.minX - DUP_TOL) / cell), x1 = Math.floor((b.maxX + DUP_TOL) / cell);
    const y0 = Math.floor((b.minY - DUP_TOL) / cell), y1 = Math.floor((b.maxY + DUP_TOL) / cell);
    return { x0, x1, y0, y1, many: (x1 - x0 + 1) * (y1 - y0 + 1) > 64 };
  };
  const place = (it: IndexedPrim) => {
    const { x0, x1, y0, y1, many } = cellsOf(it);
    if (many) { bigs[it.prim.kind].push(it); return; }
    const grid = grids[it.prim.kind];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = key(x, y);
      const list = grid.get(k);
      if (list) list.push(it);
      else grid.set(k, [it]);
    }
  };
  for (const it of index) place(it);
  let stamp = 0;
  /** Calls `visit` once for every piece whose box meets `q`'s box; stops when it returns true. */
  const visitNear = (q: IndexedPrim, visit: (it: IndexedPrim) => boolean | void): boolean => {
    const s = ++stamp;
    const take = (it: IndexedPrim) => {
      if (it.seen === s || it.maxX < q.minX - DUP_TOL || it.minX > q.maxX + DUP_TOL || it.maxY < q.minY - DUP_TOL || it.minY > q.maxY + DUP_TOL) return false;
      it.seen = s;
      return visit(it) === true;
    };
    for (const it of bigs[q.prim.kind]) if (take(it)) return true;
    const x0 = Math.floor((q.minX - DUP_TOL) / cell), x1 = Math.floor((q.maxX + DUP_TOL) / cell);
    const y0 = Math.floor((q.minY - DUP_TOL) / cell), y1 = Math.floor((q.maxY + DUP_TOL) / cell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) { for (const it of index) if (it.prim.kind === q.prim.kind && take(it)) return true; return false; }
    const grid = grids[q.prim.kind];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const list = grid.get(key(x, y));
      if (list) for (const it of list) if (take(it)) return true;
    }
    return false;
  };
  // Pairs Overkill compares (same type and style: lines on lines, identical arcs or polylines) were removed by it or are
  // linked copies it already counted; they are left to it.
  const styleOf = new Map<string, string>();
  const style = (e: CadEntity) => styleOf.get(e.id) ?? styleOf.set(e.id, overkillStyleKey(e)).get(e.id)!;
  const overkillJudges = (a: string, b: string) => {
    const x = byId.get(a), y = byId.get(b);
    if (!x || !y || x.type !== y.type || style(x) !== style(y)) return false;
    if (x.type === 'line') return true;
    if (x.type === 'arc' && y.type === 'arc') {
      return dist(x.center, y.center) <= DUP_TOL && Math.abs(x.radius - y.radius) <= DUP_TOL && Boolean(x.clockwise) === Boolean(y.clockwise) &&
        Math.abs(normAng(x.startAngle) - normAng(y.startAngle)) <= 1e-3 && Math.abs(normAng(x.endAngle) - normAng(y.endAngle)) <= 1e-3;
    }
    return x.type === 'polyline' && y.type === 'polyline' && polylineGeometryKey(x, DUP_TOL, true) === polylineGeometryKey(y, DUP_TOL, true);
  };
  /** Per piece of `id`: covered stretches by every other living object, and by each single other object. */
  const coverage = (id: string) => (itemsOf.get(id) ?? []).map((item) => {
    const prim = item.prim;
    const all: Array<[number, number]> = [];
    const byOwner = new Map<string, Array<[number, number]>>();
    visitNear(item, (it) => {
      if (!it.alive || it.owner === id) return;
      const iv = coveredBy(prim, it.prim);
      if (!iv.length || overkillJudges(id, it.owner)) return;
      all.push(...iv);
      const list = byOwner.get(it.owner);
      if (list) list.push(...iv);
      else byOwner.set(it.owner, [...iv]);
    });
    return { prim, all, byOwner };
  });
  /** Whether anything else lies on a piece of `id` at all (most objects: no, and nothing is allocated). */
  const anyCover = (id: string) => (itemsOf.get(id) ?? []).some((item) =>
    visitNear(item, (it) => it.alive && it.owner !== id && coveredBy(item.prim, it.prim).length > 0 && !overkillJudges(id, it.owner)));
  const closedOutline = (id: string) => {
    const e = byId.get(id);
    return e?.type === 'circle' || (e?.type === 'polyline' && e.closed);
  };
  /** The closed outlines that alone cover every piece of these objects. */
  const singleCover = (ids: readonly string[]): string | undefined => {
    let owners = null as Set<string> | null;
    for (const id of ids) {
      for (const { prim, byOwner } of coverage(id)) {
        const full = new Set([...byOwner].filter(([o, iv]) => closedOutline(o) && !ids.includes(o) && uncovered(iv, prim.len).length === 0).map(([o]) => o));
        owners = owners ? new Set([...owners].filter((o) => full.has(o))) : full;
        if (!owners.size) return undefined;
      }
    }
    return owners ? [...owners][0] : undefined;
  };

  let linkedIds: Set<string> | null = null;
  const removable = (e: CadEntity) => {
    if (!linkedIds) {
      linkedIds = linkedEntityIds(doc);
      // One edge cannot follow an entire covering polyline. Count it as protected.
      for (const link of doc.isoLinks ?? []) for (const id of link.sourceIds) linkedIds.add(id);
    }
    return !isAssociated(e) && !linkedIds.has(e.id);
  };
  // Parts are read only when something lies on an edge.
  let partState: { sources: Set<string>; byEntity: Map<string, string[]> } | null = null;
  const parts = () => {
    if (partState) return partState;
    const list = givenParts ?? extractNestableParts(doc, [...scope], NEST_UI_EXTRACT).parts;
    const sources = new Set<string>();
    const byEntity = new Map<string, string[]>();
    for (const p of list) {
      const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
      const outer = p.sourceEntityIds.filter((id) => !holeIds.has(id));
      for (const id of p.sourceEntityIds) sources.add(id);
      if (p.sourceKind === 'chained') for (const id of outer) byEntity.set(id, outer);
    }
    return (partState = { sources, byEntity });
  };

  const removedIds = new Set<string>();
  const replaced = new Map<string, CadEntity[]>();
  const touched: CadEntity[] = [];
  let linked = 0;
  const drop = (e: CadEntity) => {
    removedIds.add(e.id);
    touched.push(e);
    for (const it of itemsOf.get(e.id) ?? []) it.alive = false;
  };

  for (let i = ents.length - 1; i >= 0; i--) {
    const e = ents[i];
    // Locked layers are never touched, as in OVERKILL.
    if (removedIds.has(e.id) || e.type === 'circle' || isEntityLocked(e, doc) || !anyCover(e.id)) continue;
    const cov = coverage(e.id);
    if (!cov.some((c) => c.all.length)) continue;
    const closed = e.type === 'polyline' && e.closed;
    if (closed) {
      // The same outline drawn twice: only when one other closed outline covers all of it.
      if (!singleCover([e.id])) continue;
      if (!removable(e)) { linked++; continue; }
      drop(e);
      continue;
    }
    const left = cov.map((c) => uncovered([...c.all], c.prim.len));
    const coveredLen = cov.reduce((s, c, k) => s + c.prim.len * (1 - left[k].reduce((t, [lo, hi]) => t + hi - lo, 0)), 0);
    if (coveredLen <= PIECE_MIN) continue;
    const { sources, byEntity } = parts();
    if (sources.has(e.id)) {
      // It closes a part: a copy only when that whole part lies on one closed outline (drawn twice), never trimmed.
      const outline = byEntity.get(e.id);
      if (!outline || !outline.every((id) => byId.has(id) && !removedIds.has(id)) || !singleCover(outline)) continue;
      const copies = outline.map((id) => byId.get(id)!);
      if (copies.some((c) => isEntityLocked(c, doc))) continue;
      if (!copies.every(removable)) { linked += copies.length; continue; }
      for (const c of copies) drop(c);
      continue;
    }
    if (!removable(e)) { linked++; continue; }
    const pieces = trimmedPieces(e, primsOf.get(e.id) ?? [], left);
    drop(e);
    if (pieces.length) {
      replaced.set(e.id, pieces);
      for (const p of pieces) itemsOf.set(p.id, entityPrims(p).map((x) => {
        const it = add(p.id, x.prim);
        place(it);
        return it;
      }));
    }
  }
  if (!touched.length) return { ...none, linked };
  const entities = doc.entities.flatMap((e) => (removedIds.has(e.id) ? replaced.get(e.id) ?? [] : [e]));
  return { doc: { ...doc, entities }, touched, linked };
}

/**
 * What is left of a line, arc or open polyline when the covered stretches are cut away. `left` holds, per piece, the
 * uncovered stretches (counter-clockwise parameter for arcs). The first piece keeps the object's id.
 */
function trimmedPieces(e: CadEntity, prims: ReadonlyArray<{ prim: EdgePrim; cw: boolean }>, left: Array<Array<[number, number]>>): CadEntity[] {
  // Stretches in the object's own direction: [prim index, from, to] with from < to along the object.
  type Stretch = { k: number; from: number; to: number };
  const runs: Stretch[][] = [];
  let run: Stretch[] = [];
  let lastEnd: { k: number; to: number } | null = null;
  prims.forEach(({ cw }, k) => {
    const own = left[k].map(([lo, hi]) => (cw ? [1 - hi, 1 - lo] : [lo, hi]) as [number, number]).sort((a, b) => a[0] - b[0]);
    for (const [from, to] of own) {
      const joins = lastEnd && ((lastEnd.k === k - 1 && lastEnd.to >= 1 - 1e-9 && from <= 1e-9));
      if (!joins && run.length) { runs.push(run); run = []; }
      run.push({ k, from, to });
      lastEnd = { k, to };
    }
    if (!own.length && run.length) { runs.push(run); run = []; lastEnd = null; }
  });
  if (run.length) runs.push(run);
  // A point at own-direction parameter t of piece k.
  const at = (k: number, t: number) => {
    const { prim, cw } = prims[k];
    return pointOnPrim(prim, cw ? 1 - t : t);
  };
  const out: CadEntity[] = [];
  const nextId = () => (out.length === 0 ? e.id : createId());
  for (const r of runs) {
    if (e.type === 'line') {
      const s = r[0];
      out.push({ ...e, id: nextId(), p1: at(s.k, s.from), p2: at(s.k, s.to) });
    } else if (e.type === 'arc') {
      const s = r[0];
      const { prim } = prims[s.k];
      if (prim.kind !== 'arc') continue;
      // Back to counter-clockwise parameters, then to the arc's own start and end.
      const lo = e.clockwise ? 1 - s.to : s.from, hi = e.clockwise ? 1 - s.from : s.to;
      const a = normAng(prim.a0 + prim.sweep * lo), b = normAng(prim.a0 + prim.sweep * hi);
      out.push({ ...e, id: nextId(), startAngle: e.clockwise ? b : a, endAngle: e.clockwise ? a : b });
    } else if (e.type === 'polyline') {
      const vertices: Array<{ x: number; y: number; bulge?: number }> = [];
      for (const s of r) {
        const { prim, cw } = prims[s.k];
        const bulge = prim.kind === 'arc' ? (cw ? -1 : 1) * Math.tan((prim.sweep * (s.to - s.from)) / 4) : 0;
        const p = at(s.k, s.from), q = at(s.k, s.to);
        if (vertices.length) vertices[vertices.length - 1].bulge = bulge;
        else vertices.push({ x: p.x, y: p.y, bulge });
        vertices.push({ x: q.x, y: q.y, bulge: 0 });
      }
      out.push({ ...e, id: nextId(), closed: false, vertices });
    }
  }
  return out;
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
  return overkillDocument({ ...doc, isoLinks: undefined, constraints: [], entities: loose }, DUP_TOL, undefined, true).removedEntities.length;
}

/** Above this many objects in the parts the duplicate check is skipped. */
export const NEST_DUP_MAX_OBJECTS = 50000;

/** How many objects `removeNestDuplicates` would remove, by kind (nothing is changed). */
export function countNestDuplicates(doc: CadDocument, scopeIds: readonly string[], opts: NestDuplicateOptions = {}): NestDuplicateCount {
  return removeNestDuplicates(doc, scopeIds, opts).count;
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
  /** Crossing corner overhangs where two lines extend past their intersection instead of leaving a gap. */
  crossing: { overshoot: number; at: Point2D; count: number } | null;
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

/** Strict interior intersection of two straight segments (excludes collinear/parallel and endpoint touches). */
function properSegmentCrossing(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, tol: number): Point2D | null {
  const adx = a2.x - a1.x;
  const ady = a2.y - a1.y;
  const bdx = b2.x - b1.x;
  const bdy = b2.y - b1.y;
  const lenA = Math.hypot(adx, ady);
  const lenB = Math.hypot(bdx, bdy);
  if (lenA <= tol || lenB <= tol) return null;
  const denom = adx * bdy - ady * bdx;
  if (Math.abs(denom) <= 1e-6 * lenA * lenB) return null;
  const dx = b1.x - a1.x;
  const dy = b1.y - a1.y;
  const ta = (dx * bdy - dy * bdx) / denom;
  const tb = (dx * ady - dy * adx) / denom;
  if (!(ta > 0 && ta < 1 && tb > 0 && tb < 1)) return null;
  const da = Math.min(ta, 1 - ta) * lenA;
  const db = Math.min(tb, 1 - tb) * lenB;
  if (da <= tol || db <= tol) return null;
  return { x: a1.x + ta * adx, y: a1.y + ta * ady };
}

/** Terminal segment of an open line or straight polyline at its start (endIndex 0) or end (endIndex 1). */
function terminalStraightSegment(e: CadEntity, endIndex: 0 | 1): [Point2D, Point2D] | null {
  if (e.type === 'line') return endIndex === 0 ? [e.p1, e.p2] : [e.p2, e.p1];
  if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
    const vs = e.vertices;
    if (endIndex === 0 && !(vs[0].bulge ?? 0)) return [vs[0], vs[1]];
    if (endIndex === 1 && !(vs[vs.length - 2].bulge ?? 0)) return [vs[vs.length - 1], vs[vs.length - 2]];
  }
  return null;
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
          // An end on the middle of another line (a T) or two lines crossing connects them as well.
          else if ([lb.p1, lb.p2].some((p) => distPointToSegment(p, la.p1, la.p2) <= chainTol) ||
            [la.p1, la.p2].some((p) => distPointToSegment(p, lb.p1, lb.p2) <= chainTol) ||
            properSegmentCrossing(la.p1, la.p2, lb.p1, lb.p2, chainTol) !== null) unite(lineIdx[a], lineIdx[b]);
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
    : { removedEntities: [] as CadEntity[], trimmedLines: undefined, doc: { ...doc, entities: [] as CadEntity[] } };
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
    // A trimmed line counts as one cleanup but can leave one or two
    // stretches. Use their final geometry, including the newly allocated ID.
    const after = group.flatMap(e => {
      const pieces = res.trimmedLines?.get(e.id);
      if (pieces) return pieces.flatMap(p => cleaned.kept.get(p.id) ?? []);
      return cleaned.removed.has(e.id) ? [] : [cleaned.kept.get(e.id) ?? e];
    });
    const taggedEnds: Array<{ p: Point2D; ent: CadEntity; endIndex: 0 | 1 }> = [];
    for (const e of after) {
      const pair = openEnds(e);
      if (pair) {
        taggedEnds.push({ p: pair[0], ent: e, endIndex: 0 });
        taggedEnds.push({ p: pair[1], ent: e, endIndex: 1 });
      }
    }
    const nodes = endNodes(taggedEnds.map((x) => x.p), chainTol);
    const open = nodes.filter((n) => n.degree % 2 === 1);
    const branchPoints = nodes.filter((n) => n.degree >= 3).length;
    if (open.length > 4) continue;

    // Detect crossing corner overhangs before measuring gaps: two open ends whose lines cross past each other
    // do not have a missing piece — they need trimming, not bridging or drawing a gap segment.
    const openTagged = open.map((n) => ({
      p: n.p,
      sources: taggedEnds.filter((te) => dist(te.p, n.p) <= chainTol),
    }));
    const usedInCrossing = new Set<number>();
    let crossing: NestOpenOutline['crossing'] = null;
    for (let i = 0; i < openTagged.length; i++) {
      if (usedInCrossing.has(i)) continue;
      for (let j = i + 1; j < openTagged.length; j++) {
        if (usedInCrossing.has(j)) continue;
        let hit: { at: Point2D; overshoot: number } | null = null;
        for (const sa of openTagged[i].sources) {
          const segA = terminalStraightSegment(sa.ent, sa.endIndex);
          if (!segA) continue;
          for (const sb of openTagged[j].sources) {
            if (sa.ent.id === sb.ent.id) continue;
            const segB = terminalStraightSegment(sb.ent, sb.endIndex);
            if (!segB) continue;
            const xPt = properSegmentCrossing(segA[0], segA[1], segB[0], segB[1], chainTol);
            if (!xPt) continue;
            const ov = Math.max(dist(xPt, segA[0]), dist(xPt, segB[0]));
            if (!hit || ov < hit.overshoot) hit = { at: xPt, overshoot: ov };
          }
        }
        if (hit) {
          usedInCrossing.add(i);
          usedInCrossing.add(j);
          if (!crossing) crossing = { overshoot: hit.overshoot, at: hit.at, count: 1 };
          else {
            crossing.count += 1;
            if (hit.overshoot > crossing.overshoot) {
              crossing.overshoot = hit.overshoot;
              crossing.at = hit.at;
            }
          }
          break;
        }
      }
    }

    // Pair the remaining open ends, nearest first; the widest pair is the gap that must be closed.
    let gap: NestOpenOutline['gap'] = null;
    const free = openTagged.filter((_, idx) => !usedInCrossing.has(idx)).map((n) => n.p);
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
    else if (gap && !crossing && gap.distance <= maxBridge && branchPoints === 0) {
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
      crossing,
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
  /** `marking`: a closed loop on a bend or marking layer that lies outside every part. */
  kind: 'title-block' | 'frame' | 'marking' | 'remnant';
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
  /** `remnant`: an entity of the drawing that Nest on Remnant can take as the sheet (absent for files and blocks). */
  remnantEntityId?: string;
  /** `remnant`: the remnant word in a text inside the outline. */
  remnantText?: string;
  /** `remnant`: an earlier nesting in the same drawing used this outline as its remnant sheet. */
  remnantEarlier?: boolean;
}

function textAnchors(doc: CadDocument): Point2D[] {
  const pts: Point2D[] = [];
  let inserts = 0;
  const visit = (e: CadEntity, depth: number) => {
    if ((e.type === 'text' || e.type === 'mtext') && e.text.trim() && !isBendInstruction(e)) pts.push(e.position);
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
    const outer = () => {
      if (insert) return [insert.id];
      const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
      return p.sourceEntityIds.filter((id) => !holeIds.has(id));
    };
    // A closed loop on a bend or marking layer outside every part (a loose bend circle) is not cut: it used to
    // become a disc. Markings inside a part travel with that part and never get here.
    if (isMarkingLayer(p.layer)) {
      found.push({
        key: '', partId: p.id, kind: 'marking', certain: true, name: p.layer, enclosedParts: 0, texts: 0,
        outerIds: outer(), width: p.width, height: p.height, label: p.label,
      });
      return;
    }
    // Chained outlines of a block's lines carry the block names too (also nested blocks), not only whole blocks.
    const names = [p.layer, ...(p.blockNames ?? []), ...(insert?.type === 'insert' ? [insert.blockName, insert.layer] : [])];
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
    const outerIds = outer();
    found.push({
      key: '',
      partId: p.id,
      kind: enclosed > 0 || (frame && !title && !maybeTitle) ? 'frame' : 'title-block',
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
// Remnant sheets drawn among the parts
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whole words that only mean a remnant sheet, in the 13 app languages. Words that also mean something else on their
 * own (REST, CHUTE, RESZTKA, ARTIK) count only together with the word for sheet.
 */
const REMNANT_TERMS = [
  'remnants?', 'off-?cuts?', // en
  'restplade(?:n|r|rne)?', 'pladerest(?:en|er|erne)?', // da
  'restbleche?', 'restplatten?', 'blechreste?', 'reststücke?', // de
  'chutes? de t[oô]les?', 'restes? de t[oô]les?', // fr
  'retal(?:es)?', // es
  'avanz[oi]', 'ritagli[o]? di lamiera', // it
  'restpla(?:at|ten)', 'plaatrest(?:en)?', // nl
  'restplate(?:n|r|ne)?', 'platerest(?:en|er|ene)?', // no
  'restpl[aå]t(?:en|ar|arna)?', 'pl[aå]trest(?:en|er|erna)?', // sv
  'resztk[ai] blachy', 'blacha resztkowa', // pl
  'retalhos?', 'sobras? de chapa', // pt
  'art[ıiIİ]k sac', 'sac art[ıiIİ]ğ[ıiIİ]', 'art[ıiIİ]k levha', 'art[ıiIİ]k par[çc]a', // tr
];
const REMNANT_WORD_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${REMNANT_TERMS.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
/** Chinese has no spaces between words: the terms are matched as they stand. */
const REMNANT_CJK_RE = /余料|边角料|剩余板料|余板/u;

/** The remnant word in a text, layer or block name (as written), or null. */
export function remnantWord(text: string): string | null {
  const plain = text.replace(/\\[A-Za-z][^;\\]*;|\\P|[{}]/g, ' ').replace(/[_]+/g, ' ');
  return plain.match(REMNANT_WORD_RE)?.[0] ?? plain.match(REMNANT_CJK_RE)?.[0] ?? null;
}

function textItems(doc: CadDocument): Array<{ text: string; at: Point2D }> {
  const out: Array<{ text: string; at: Point2D }> = [];
  let inserts = 0;
  const visit = (e: CadEntity, depth: number) => {
    if ((e.type === 'text' || e.type === 'mtext') && e.text.trim()) out.push({ text: e.text, at: e.position });
    else if (e.type === 'insert' && depth < 2 && inserts++ < 400) {
      for (const child of explodeEntity(e, doc) ?? []) visit(child, depth + 1);
    }
  };
  for (const e of doc.entities) if (isEntityVisible(e, doc)) visit(e, 0);
  return out;
}

/**
 * Outlines that a nesting in this drawing used as its remnant sheet: every packed part of a remnant nest records
 * them in `nestCopy.remnantIds`. They are stock, not parts (the same rule CNC / CAM Studio uses).
 */
export function nestRemnantStockIds(doc: Pick<CadDocument, 'entities'>): Set<string> {
  const stock = new Set<string>();
  const runs = new Set<string>();
  for (const { nestCopy: tag } of doc.entities) {
    if (!tag?.remnantIds || runs.has(tag.run)) continue;
    runs.add(tag.run);
    for (const id of tag.remnantIds) stock.add(id);
  }
  return stock;
}

/**
 * Parts that are a remnant sheet rather than a part (nesting-pladerest K2): the outline's own layer or block name is
 * a remnant word, or a text with one lies inside exactly that outline (not in one of its holes, not in a smaller
 * part inside it), or an earlier nesting in the same drawing used it as its remnant (`earlierRemnantIds`, from
 * `nestRemnantStockIds`). Other parts on the same layer as the text are not touched; nothing is guessed from the
 * shape. The parts start unticked: `outerIds` is empty, so the row is unticked and its holes stay with it.
 */
export function findRemnantSuspects(
  doc: CadDocument,
  parts: readonly ExtractedNestPart[],
  skipPartIds: ReadonlySet<string> = new Set(),
  earlierRemnantIds: ReadonlySet<string> = nestRemnantStockIds(doc),
): NestNonPartSuspect[] {
  if (parts.length === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const word = new Map<string, string>();
  const texts = new Map<string, number>();
  for (const t of textItems(doc)) {
    const w = remnantWord(t.text);
    if (!w) continue;
    let best: ExtractedNestPart | undefined;
    for (const p of parts) {
      if ((best && p.grossArea >= best.grossArea) || !pointInPolygon(t.at, p.outerPolygon)) continue;
      best = p;
    }
    if (!best || best.holes.some((h) => pointInPolygon(t.at, h.polygon))) continue;
    if (!word.has(best.id)) word.set(best.id, w);
    texts.set(best.id, (texts.get(best.id) ?? 0) + 1);
  }
  const found: NestNonPartSuspect[] = [];
  for (const p of parts) {
    if (skipPartIds.has(p.id)) continue;
    const insert = p.sourceKind === 'block' ? byId.get(p.sourceEntityIds[0]) : undefined;
    const names = [p.layer, ...(p.blockNames ?? []), ...(insert?.type === 'insert' ? [insert.blockName, insert.layer] : [])];
    let name: string | undefined;
    for (const n of names) {
      name = remnantWord(n) ? n : undefined;
      if (name) break;
    }
    const remnantText = word.get(p.id);
    const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
    const remnantEarlier = earlierRemnantIds.size > 0 && p.sourceEntityIds.some((id) => !holeIds.has(id) && earlierRemnantIds.has(id));
    if (!name && !remnantText && !remnantEarlier) continue;
    const outline = insert ? undefined : p.sourceEntityIds.find((id) => !holeIds.has(id) && byId.has(id));
    found.push({
      key: `remnant:${p.id}`,
      partId: p.id,
      kind: 'remnant',
      certain: true,
      name,
      enclosedParts: 0,
      texts: texts.get(p.id) ?? 0,
      outerIds: [],
      width: p.width,
      height: p.height,
      label: p.label,
      remnantEntityId: outline,
      remnantText,
      ...(remnantEarlier && { remnantEarlier: true }),
    });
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
