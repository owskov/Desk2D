/**
 * Cut-path check: the rules Laser Studio cuts by, as one fast read-only pass over a drawing (kontrol-foer-eksport-laser-01).
 *
 * The Pre-Export Check, Laser Studio and AUDIT's pointer use this one function, so they can never disagree about a file:
 * - **Double paths**: an object that is an exact copy of another (≤ 0.05 mm), and every stretch where straight edges
 *   or arcs/circles lie on top of each other (≤ 0.05 mm apart). Overlapping pieces are split at each other's ends and
 *   every extra layer counts once, the way Laser Studio removes them. The laser would cut there twice.
 * - **Small gaps**: two path ends 0.001–0.5 mm apart. Laser Studio joins (≤ 0.15 mm) or closes (≤ 0.5 mm) them.
 * - **Open ends**: a path end that meets no other end within 0.5 mm and does not touch another path. Laser Studio cannot
 *   close it, so that outline is not cut as a closed part.
 * - **Small holes**: closed inner contours smaller than the sheet thickness (or a standard limit when no thickness is set).
 *
 * Same inputs as Laser Studio: blocks are read through (nested too), hidden/frozen layers and hidden objects are left
 * out, text/dimensions are no paths, and layers Laser Studio treats as marking or help (SCORE, BEND, DIM, CENTER…) are
 * not cut, nor is marking that 2D Nesting carries with a part. Non-printing layers count: DXF export writes them and a
 * laser cuts them. Everything is O(n) with grids.
 */
import { withoutSurfaceMarks } from '@core/cutAnnotations';
import type { Point2D, CurvePrimitive } from '@geom/index';
import type { CadDocument, CadEntity } from '@core/types';
import { clipEntitiesToPolygon, entityToPrimitives, resolveInsertEntities } from '@core/entityOps';
import { getLayer, isEntityVisible } from '@core/colors';
import { hasCenterPattern } from '@core/partCenters';
import { mmPerUnit } from '@core/v4SymbolLibrary';
import { classifyLayerAutoRole } from './layerRoles';

/** Laser Studio (Auto preset) joins path ends this close (mm). */
export const CUT_JOIN_TOL_MM = 0.15;
/** Laser Studio (Auto preset) closes a contour's own gap up to this size (mm). */
export const CUT_CLOSE_GAP_MM = 0.5;
/** Laser Studio treats paths this close as the same cut (duplicate and covered-edge removal, mm). */
export const CUT_OVERLAP_TOL_MM = 0.05;
/** Ends closer than this meet exactly (mm). */
export const CUT_EXACT_MM = 0.001;
/** Smallest hole when no sheet thickness is set (mm): Laser Studio's standard "tiny cutout" limit. */
export const DEFAULT_MIN_HOLE_MM = 1;

export interface CutPathCheck {
  /** Paths looked at (lines, arcs, circles, polylines… also inside blocks). */
  paths: number;
  /** Path ends that are not closed (free ends plus small-gap ends). */
  ends: number;
  /** Free ends: no other end within 0.5 mm, not touching another path. */
  openEnds: Point2D[];
  /** Small gaps (0.001–0.5 mm), one point per gap. Laser Studio closes them. */
  smallGaps: Point2D[];
  /** Top-level objects with an open end or a small gap (an insert for an end inside a block). */
  openIds: string[];
  /** Double pieces (the laser cuts there twice), one point per piece. */
  doublePoints: Point2D[];
  /** The extra objects lying on another one (never the first, so deleting them keeps one path). */
  doubleIds: string[];
}

interface CutPath {
  ownerId: string;
  prims: CurvePrimitive[];
  closed: boolean;
  start?: Point2D;
  end?: Point2D;
  length: number;
  /** Straight/arc pieces only (sampled splines and ellipses are compared as whole objects). */
  exactPieces: boolean;
  entity: CadEntity;
}

const TAU = Math.PI * 2;
/** Number key for a grid cell. Two cells may share a key far apart; every lookup still measures the real distance. */
const cellKey = (x: number, y: number) => x * 73856093 + y * 19349663;
const normAngle = (a: number) => ((a % TAU) + TAU) % TAU;

function arcSpan(p: Extract<CurvePrimitive, { kind: 'arc' }>): [number, number] {
  // CCW from start to end; a clockwise arc covers the same points from end to start.
  const s = normAngle(p.clockwise ? p.endAngle : p.startAngle);
  let e = normAngle(p.clockwise ? p.startAngle : p.endAngle);
  if (e <= s + 1e-12) e += TAU;
  return [s, e];
}

function primLength(p: CurvePrimitive): number {
  if (p.kind === 'segment') return Math.hypot(p.p2.x - p.p1.x, p.p2.y - p.p1.y);
  if (p.kind === 'circle') return TAU * p.radius;
  if (p.kind === 'arc') { const [s, e] = arcSpan(p); return (e - s) * p.radius; }
  return 0;
}

function primEnds(p: CurvePrimitive): [Point2D, Point2D] | null {
  if (p.kind === 'segment') return [p.p1, p.p2];
  if (p.kind === 'arc') {
    return [
      { x: p.center.x + p.radius * Math.cos(p.startAngle), y: p.center.y + p.radius * Math.sin(p.startAngle) },
      { x: p.center.x + p.radius * Math.cos(p.endAngle), y: p.center.y + p.radius * Math.sin(p.endAngle) },
    ];
  }
  return null;
}

const near = (a: Point2D, b: Point2D, tol: number) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.hypot(a.x - b.x, a.y - b.y) <= tol;

/** Start/end of a chain of primitives (they follow each other in the entity's own order, arcs in either direction). */
function chainEnds(prims: readonly CurvePrimitive[], tol: number): { start: Point2D; end: Point2D } | null {
  const ends = prims.map(primEnds);
  if (ends.some((e) => !e)) return null;
  const list = ends as Array<[Point2D, Point2D]>;
  if (list.length === 1) return { start: list[0][0], end: list[0][1] };
  // Orient the first piece so that it meets the second one.
  let start = list[0][0];
  let cur = list[0][1];
  const [a1, b1] = list[1];
  if (!near(cur, a1, tol) && !near(cur, b1, tol) && (near(start, a1, tol) || near(start, b1, tol))) {
    start = list[0][1];
    cur = list[0][0];
  }
  for (let i = 1; i < list.length; i++) {
    const [a, b] = list[i];
    cur = near(cur, a, tol) || !near(cur, b, tol) ? b : a;
  }
  return { start, end: cur };
}

function isClosedEntity(e: CadEntity): boolean {
  if (e.type === 'circle') return true;
  if (e.type === 'polyline') return Boolean(e.closed);
  if (e.type === 'ellipse') return e.startAngle === undefined || e.endAngle === undefined || Math.abs(normAngle(e.endAngle - e.startAngle)) < 1e-9;
  if (e.type === 'spline') return Boolean((e as { closed?: boolean }).closed);
  return false;
}

const PATH_TYPES = new Set(['line', 'arc', 'circle', 'polyline', 'ellipse', 'spline']);

function collectPaths(doc: CadDocument, scopeIds?: ReadonlySet<string> | null): CutPath[] {
  const tol = CUT_EXACT_MM / mmPerUnit(doc.settings.units);
  const roleOf = new Map<string, boolean>();
  const isCutLayer = (name: string): boolean => {
    let v = roleOf.get(name);
    if (v === undefined) {
      const l = getLayer(doc, name);
      const role = classifyLayerAutoRole(name, l ? l.visible && !l.frozen : true, l?.color, false, {
        ignoreHiddenLayers: true, ignoreTextAndAnnotations: true,
      });
      v = role === 'cut';
      roleOf.set(name, v);
    }
    return v;
  };
  const out: CutPath[] = [];
  const add = (e: CadEntity, ownerId: string) => {
    // Marking packed by 2D Nesting (engraving, bend lines on their own layer) is never cut.
    if (e.nestCopy?.mark) return;
    if (!PATH_TYPES.has(e.type) || !isEntityVisible(e, doc) || !isCutLayer(e.layer) || hasCenterPattern(e, doc)) return;
    const prims = entityToPrimitives(e, doc).filter((p) => p.kind === 'segment' || p.kind === 'arc' || p.kind === 'circle');
    if (prims.length === 0) return;
    const length = prims.reduce((s, p) => s + primLength(p), 0);
    if (!(length > tol)) return; // zero-length objects have their own check
    let closed = isClosedEntity(e);
    let start: Point2D | undefined;
    let end: Point2D | undefined;
    if (!closed) {
      const ce = chainEnds(prims, tol * 10);
      if (ce) {
        if (near(ce.start, ce.end, tol)) closed = true;
        else { start = ce.start; end = ce.end; }
      } else closed = true;
    }
    out.push({ ownerId, prims, closed, start, end, length, exactPieces: e.type !== 'ellipse' && e.type !== 'spline', entity: e });
  };
  for (const e of doc.entities) {
    if (e.isoLinkId || (scopeIds && !scopeIds.has(e.id))) continue;
    if (!isEntityVisible(e, doc)) continue;
    if (e.type === 'insert') {
      // A clipped copy is cut where its clip leaves it visible (blok-beskaering-01).
      const children = resolveInsertEntities(e, doc);
      const shown = e.clipPolygon && e.clipPolygon.length >= 3 ? clipEntitiesToPolygon(children, e.clipPolygon, doc) : children;
      for (const c of shown) if (c.type !== 'insert') add(c, e.id);
    } else add(e, e.id);
  }
  return out;
}

/** Cell grid of points, for "is there another end within r" in O(1). */
class PointGrid {
  private cells = new Map<number, number[]>();
  constructor(private pts: readonly Point2D[], private cell: number) {
    pts.forEach((p, i) => {
      const k = cellKey(Math.floor(p.x / cell), Math.floor(p.y / cell));
      const list = this.cells.get(k);
      if (list) list.push(i); else this.cells.set(k, [i]);
    });
  }
  /** Nearest point index within r (r ≤ cell), excluding `skip`. */
  nearest(q: Point2D, r: number, skip: (i: number) => boolean): { i: number; d: number } | null {
    const cx = Math.floor(q.x / this.cell), cy = Math.floor(q.y / this.cell);
    let best: { i: number; d: number } | null = null;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of this.cells.get(cellKey(cx + dx, cy + dy)) ?? []) {
        if (skip(i)) continue;
        const d = Math.hypot(this.pts[i].x - q.x, this.pts[i].y - q.y);
        if (d <= r && (!best || d < best.d)) best = { i, d };
      }
    }
    return best;
  }
}

/** Grid of primitives by bounding box, for "does this end touch another path". */
function primitiveIndex(paths: readonly CutPath[], cell: number) {
  const cells = new Map<number, Array<[number, number]>>();
  const MAX_CELLS = 4096;
  const big: Array<[number, number]> = [];
  paths.forEach((p, pi) => p.prims.forEach((pr, ki) => {
    let minX: number, minY: number, maxX: number, maxY: number;
    if (pr.kind === 'segment') {
      minX = Math.min(pr.p1.x, pr.p2.x); maxX = Math.max(pr.p1.x, pr.p2.x); minY = Math.min(pr.p1.y, pr.p2.y); maxY = Math.max(pr.p1.y, pr.p2.y);
    } else if (pr.kind === 'arc' || pr.kind === 'circle') {
      minX = pr.center.x - pr.radius; maxX = pr.center.x + pr.radius; minY = pr.center.y - pr.radius; maxY = pr.center.y + pr.radius;
    } else return;
    const x0 = Math.floor(minX / cell), x1 = Math.floor(maxX / cell), y0 = Math.floor(minY / cell), y1 = Math.floor(maxY / cell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) { big.push([pi, ki]); return; }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = cellKey(x, y);
      const list = cells.get(k);
      if (list) list.push([pi, ki]); else cells.set(k, [[pi, ki]]);
    }
  }));
  return (q: Point2D): Array<[number, number]> => [...(cells.get(cellKey(Math.floor(q.x / cell), Math.floor(q.y / cell))) ?? []), ...big];
}

function distToPrim(q: Point2D, p: CurvePrimitive): number {
  if (p.kind === 'segment') {
    const dx = p.p2.x - p.p1.x, dy = p.p2.y - p.p1.y;
    const L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((q.x - p.p1.x) * dx + (q.y - p.p1.y) * dy) / L2)) : 0;
    return Math.hypot(q.x - (p.p1.x + t * dx), q.y - (p.p1.y + t * dy));
  }
  if (p.kind === 'circle') return Math.abs(Math.hypot(q.x - p.center.x, q.y - p.center.y) - p.radius);
  if (p.kind === 'arc') {
    const a = normAngle(Math.atan2(q.y - p.center.y, q.x - p.center.x));
    const [s, e] = arcSpan(p);
    const inside = (a >= s && a <= e) || (a + TAU >= s && a + TAU <= e);
    if (inside) return Math.abs(Math.hypot(q.x - p.center.x, q.y - p.center.y) - p.radius);
    const ends = primEnds(p)!;
    return Math.min(Math.hypot(q.x - ends[0].x, q.y - ends[0].y), Math.hypot(q.x - ends[1].x, q.y - ends[1].y));
  }
  return Infinity;
}

/** Whole objects that are the same path within `tol` (either direction, any start on a closed path). */
function samePath(a: CutPath, b: CutPath, tol: number): boolean {
  if (a.closed !== b.closed || a.prims.length !== b.prims.length) return false;
  if (Math.abs(a.length - b.length) > Math.max(tol * 4, a.length * 1e-6)) return false;
  const n = a.prims.length;
  const primEq = (p: CurvePrimitive, q: CurvePrimitive): boolean => {
    if (p.kind !== q.kind) return false;
    if (p.kind === 'segment' && q.kind === 'segment') return (near(p.p1, q.p1, tol) && near(p.p2, q.p2, tol)) || (near(p.p1, q.p2, tol) && near(p.p2, q.p1, tol));
    if (p.kind === 'circle' && q.kind === 'circle') return near(p.center, q.center, tol) && Math.abs(p.radius - q.radius) <= tol;
    if (p.kind === 'arc' && q.kind === 'arc') {
      if (!near(p.center, q.center, tol) || Math.abs(p.radius - q.radius) > tol) return false;
      const ep = primEnds(p)!, eq = primEnds(q)!;
      const sameDir = near(ep[0], eq[0], tol) && near(ep[1], eq[1], tol);
      const revDir = near(ep[0], eq[1], tol) && near(ep[1], eq[0], tol);
      // Same end points can still be the short or the long way round: compare the covered length too.
      return (sameDir || revDir) && Math.abs(primLength(p) - primLength(q)) <= tol * 4;
    }
    return false;
  };
  const tryShift = (shift: number, rev: boolean) => {
    for (let i = 0; i < n; i++) {
      const j = rev ? ((shift - i) % n + n) % n : (i + shift) % n;
      if (!primEq(a.prims[i], b.prims[j])) return false;
    }
    return true;
  };
  const shifts = a.closed ? n : 1;
  for (let s = 0; s < shifts; s++) {
    if (tryShift(s, false)) return true;
    if (tryShift(a.closed ? s : n - 1, true)) return true;
  }
  return false;
}

/**
 * Read-only cut-path check (see the file comment). `scopeIds` limits it to these top-level objects, as Laser Studio does
 * for a selection.
 */
export function checkCutPaths(doc: CadDocument, scopeIds?: ReadonlySet<string> | null): CutPathCheck {
  const u = mmPerUnit(doc.settings.units);
  const exact = CUT_EXACT_MM / u;
  const ovl = CUT_OVERLAP_TOL_MM / u;
  const gapMax = CUT_CLOSE_GAP_MM / u;
  const all = collectPaths(withoutSurfaceMarks(doc), scopeIds);

  // 1. Exact copies of a whole object: the later copy is the double one, and the rest of the check ignores it.
  const dropped = new Uint8Array(all.length);
  const doublePoints: Point2D[] = [];
  const doubleIds = new Set<string>();
  {
    const cell = Math.max(ovl * 20, 1 / u);
    const grid = new Map<number, number[]>();
    // Lower-left corner of the piece boxes: a copy within the tolerance lands in the same or a neighbouring cell.
    const anchor = (p: CutPath): Point2D => {
      let x = Infinity, y = Infinity;
      for (const f of p.prims) {
        if (f.kind === 'segment') { x = Math.min(x, f.p1.x, f.p2.x); y = Math.min(y, f.p1.y, f.p2.y); }
        else if (f.kind === 'arc' || f.kind === 'circle') { x = Math.min(x, f.center.x - f.radius); y = Math.min(y, f.center.y - f.radius); }
      }
      return { x, y };
    };
    all.forEach((p, i) => {
      const a = anchor(p);
      const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
      let dup = false;
      for (let dx = -1; dx <= 1 && !dup; dx++) for (let dy = -1; dy <= 1 && !dup; dy++) {
        for (const j of grid.get(cellKey(cx + dx, cy + dy)) ?? []) {
          if (samePath(all[j], p, ovl)) { dup = true; break; }
        }
      }
      if (dup) {
        dropped[i] = 1;
        doubleIds.add(p.ownerId);
        const ends = primEnds(p.prims[0]);
        doublePoints.push(ends ? { x: (ends[0].x + ends[1].x) / 2, y: (ends[0].y + ends[1].y) / 2 } : anchor(p));
        return;
      }
      const k = cellKey(cx, cy);
      const list = grid.get(k);
      if (list) list.push(i); else grid.set(k, [i]);
    });
  }
  const paths = all.filter((_, i) => !dropped[i]);

  // 2. Overlapping stretches of straight pieces (same line within 0.05 mm) and of arcs/circles (same centre and radius).
  {
    interface Seg { pi: number; a: Point2D; b: Point2D }
    const segs: Seg[] = [];
    interface Arc { pi: number; c: Point2D; r: number; s: number; e: number }
    const arcs: Arc[] = [];
    paths.forEach((p, pi) => {
      if (!p.exactPieces) return;
      for (const pr of p.prims) {
        if (pr.kind === 'segment') { if (primLength(pr) > ovl) segs.push({ pi, a: pr.p1, b: pr.p2 }); }
        else if (pr.kind === 'circle') arcs.push({ pi, c: pr.center, r: pr.radius, s: 0, e: TAU });
        else if (pr.kind === 'arc') { const [s, e] = arcSpan(pr); arcs.push({ pi, c: pr.center, r: pr.radius, s, e }); }
      }
    });
    // Lines: bucket by direction and distance from the origin, then compare neighbours exactly.
    const angStep = 1e-3;
    const offStep = Math.max(ovl * 2, 1e-9);
    const key = (s: Seg) => {
      let th = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
      if (th < 0) th += Math.PI;
      if (th >= Math.PI) th -= Math.PI;
      const off = -Math.sin(th) * s.a.x + Math.cos(th) * s.a.y;
      return { qa: Math.round(th / angStep), qo: Math.round(off / offStep) };
    };
    const buckets = new Map<string, number[]>();
    const keys = segs.map(key);
    keys.forEach((k, i) => {
      const kk = `${k.qa}|${k.qo}`;
      const list = buckets.get(kk);
      if (list) list.push(i); else buckets.set(kk, [i]);
    });
    const nA = Math.round(Math.PI / angStep);
    const parent = segs.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const perp = (p: Point2D, s: Seg) => {
      const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, L = Math.hypot(dx, dy);
      return Math.abs((p.x - s.a.x) * dy - (p.y - s.a.y) * dx) / L;
    };
    const proj = (p: Point2D, s: Seg) => {
      const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, L = Math.hypot(dx, dy);
      return ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / L;
    };
    const overlaps = (s: Seg, t: Seg) => {
      if (perp(t.a, s) > ovl || perp(t.b, s) > ovl) return false;
      const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      const lo = Math.max(0, Math.min(proj(t.a, s), proj(t.b, s)));
      const hi = Math.min(L, Math.max(proj(t.a, s), proj(t.b, s)));
      return hi - lo > ovl;
    };
    // Per bucket: the pieces of it and of its neighbours, swept along the bucket's direction, so only pieces whose
    // extents overlap are compared (a row of 100 collinear part edges stays linear, not 100 × 100).
    for (const [kk, own] of buckets) {
      const [qa0, qo0] = kk.split('|').map(Number);
      const th = qa0 * angStep;
      const ux = Math.cos(th), uy = Math.sin(th);
      const cand: Array<{ i: number; lo: number; hi: number; own: boolean }> = [];
      for (let da = -1; da <= 1; da++) for (let dof = -1; dof <= 1; dof++) {
        let qa = qa0 + da, qo = qo0 + dof;
        // Directions just under 180° meet those just over 0° with the offset sign flipped.
        if (qa < 0) { qa += nA; qo = -qo; } else if (qa >= nA) { qa -= nA; qo = -qo; }
        const list = da === 0 && dof === 0 ? own : buckets.get(`${qa}|${qo}`);
        if (!list) continue;
        for (const i of list) {
          const s = segs[i];
          const a = s.a.x * ux + s.a.y * uy, b = s.b.x * ux + s.b.y * uy;
          cand.push({ i, lo: Math.min(a, b), hi: Math.max(a, b), own: da === 0 && dof === 0 });
        }
      }
      if (cand.length < 2) continue;
      cand.sort((p, q) => p.lo - q.lo);
      const active: typeof cand = [];
      for (const c of cand) {
        for (let k = active.length - 1; k >= 0; k--) if (active[k].hi < c.lo + ovl) active.splice(k, 1);
        for (const o of active) {
          // Each pair once: at least one of the two belongs to this bucket.
          if (!c.own && !o.own) continue;
          if (find(c.i) === find(o.i)) continue;
          if (overlaps(segs[c.i], segs[o.i]) || overlaps(segs[o.i], segs[c.i])) parent[find(o.i)] = find(c.i);
        }
        active.push(c);
      }
    }
    const groups = new Map<number, number[]>();
    segs.forEach((_, i) => { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); });
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      // Axis of the longest piece; every piece becomes an interval on it.
      const axis = segs[g.reduce((m, i) => (primLength({ kind: 'segment', p1: segs[i].a, p2: segs[i].b }) > primLength({ kind: 'segment', p1: segs[m].a, p2: segs[m].b }) ? i : m), g[0])];
      const ivs = g.map((i) => { const a = proj(segs[i].a, axis), b = proj(segs[i].b, axis); return { lo: Math.min(a, b), hi: Math.max(a, b), i }; });
      countStretches(ivs, ovl, (t) => {
        const L = Math.hypot(axis.b.x - axis.a.x, axis.b.y - axis.a.y);
        return { x: axis.a.x + ((axis.b.x - axis.a.x) * t) / L, y: axis.a.y + ((axis.b.y - axis.a.y) * t) / L };
      }, (i) => paths[segs[i].pi].ownerId, doublePoints, doubleIds);
    }
    // Arcs and circles: same centre and radius within 0.05 mm.
    const arcBuckets = new Map<string, number[]>();
    const arcKey = (a: Arc, dx = 0, dy = 0, dr = 0) => `${Math.round(a.c.x / offStep) + dx}|${Math.round(a.c.y / offStep) + dy}|${Math.round(a.r / offStep) + dr}`;
    arcs.forEach((a, i) => { const k = arcKey(a); const l = arcBuckets.get(k); if (l) l.push(i); else arcBuckets.set(k, [i]); });
    const aParent = arcs.map((_, i) => i);
    const aFind = (i: number): number => { while (aParent[i] !== i) { aParent[i] = aParent[aParent[i]]; i = aParent[i]; } return i; };
    arcs.forEach((a, i) => {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dr = -1; dr <= 1; dr++) {
        for (const j of arcBuckets.get(arcKey(a, dx, dy, dr)) ?? []) {
          if (j <= i) continue;
          const b = arcs[j];
          if (near(a.c, b.c, ovl) && Math.abs(a.r - b.r) <= ovl) aParent[aFind(j)] = aFind(i);
        }
      }
    });
    const aGroups = new Map<number, number[]>();
    arcs.forEach((_, i) => { const r = aFind(i); const g = aGroups.get(r); if (g) g.push(i); else aGroups.set(r, [i]); });
    for (const g of aGroups.values()) {
      if (g.length < 2) continue;
      const c = arcs[g[0]].c, r = arcs[g[0]].r;
      // Angles on [0, 2π): an arc over 0° is split in two pieces of the same object.
      const ivs: Array<{ lo: number; hi: number; i: number }> = [];
      for (const i of g) {
        const { s, e } = arcs[i];
        if (e - s >= TAU - 1e-9) ivs.push({ lo: 0, hi: TAU, i });
        else if (e <= TAU) ivs.push({ lo: s, hi: e, i });
        else { ivs.push({ lo: s, hi: TAU, i }); ivs.push({ lo: 0, hi: e - TAU, i }); }
      }
      countStretches(ivs, ovl / Math.max(r, 1e-9), (t) => ({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) }),
        (i) => paths[arcs[i].pi].ownerId, doublePoints, doubleIds);
    }
  }

  // 3. Path ends: joined (≤ 0.001 mm), touching another path, a small gap (≤ 0.5 mm) or open.
  const endPts: Point2D[] = [];
  const endPath: number[] = [];
  paths.forEach((p, pi) => {
    if (p.closed || !p.start || !p.end) return;
    endPts.push(p.start, p.end);
    endPath.push(pi, pi);
  });
  const openEnds: Point2D[] = [];
  const smallGaps: Point2D[] = [];
  const openIds = new Set<string>();
  if (endPts.length > 0) {
    const grid = new PointGrid(endPts, gapMax);
    // Touch test grid: cells about the size of an average piece.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of endPts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    const primCount = paths.reduce((s, p) => s + p.prims.length, 0);
    const cell = Math.max(gapMax, Math.hypot(maxX - minX, maxY - minY) / Math.max(1, Math.sqrt(primCount)));
    let touchIndex: ((q: Point2D) => Array<[number, number]>) | null = null;
    const touches = (q: Point2D, self: number): boolean => {
      touchIndex ??= primitiveIndex(paths, cell);
      for (const [pi, ki] of touchIndex(q)) {
        const p = paths[pi];
        if (pi === self) {
          // The own path counts only away from this end (a hook that comes back onto itself).
          const pr = p.prims[ki];
          const pe = primEnds(pr);
          if (pe && (near(pe[0], q, exact) || near(pe[1], q, exact))) continue;
        }
        if (distToPrim(q, p.prims[ki]) <= exact) return true;
      }
      return false;
    };
    const seenGap = new Set<string>();
    endPts.forEach((q, i) => {
      const pi = endPath[i];
      const own = i ^ 1;
      const ownLen = paths[pi].length;
      const hit = grid.nearest(q, gapMax, (j) => j === i || (j === own && ownLen <= Math.max(3 * Math.hypot(endPts[own].x - q.x, endPts[own].y - q.y), 1 / u)));
      if (hit && hit.d <= exact) return;
      if (touches(q, pi)) return;
      openIds.add(paths[pi].ownerId);
      if (hit) {
        const k = i < hit.i ? `${i}|${hit.i}` : `${hit.i}|${i}`;
        if (!seenGap.has(k)) {
          seenGap.add(k);
          smallGaps.push({ x: (q.x + endPts[hit.i].x) / 2, y: (q.y + endPts[hit.i].y) / 2 });
        }
      } else openEnds.push(q);
    });
  }
  return {
    paths: all.length,
    ends: endPts.length,
    openEnds,
    smallGaps,
    openIds: [...openIds],
    doublePoints,
    doubleIds: [...doubleIds],
  };
}

/**
 * Split intervals at each other's ends and count every extra layer once (Laser Studio's double-cut pieces). The first
 * interval (lowest index) on a stretch is the path that stays; the others are the double ones.
 */
function countStretches(
  ivs: Array<{ lo: number; hi: number; i: number }>,
  minLen: number,
  at: (t: number) => Point2D,
  owner: (i: number) => string,
  points: Point2D[],
  ids: Set<string>,
): void {
  const cuts = [...new Set(ivs.flatMap((v) => [v.lo, v.hi]))].sort((a, b) => a - b);
  for (let k = 0; k + 1 < cuts.length; k++) {
    const lo = cuts[k], hi = cuts[k + 1];
    if (hi - lo <= minLen) continue;
    const mid = (lo + hi) / 2;
    const over = ivs.filter((v) => v.lo <= mid && v.hi >= mid).map((v) => v.i);
    const distinct = [...new Set(over)].sort((a, b) => a - b);
    if (distinct.length < 2) continue;
    for (const extra of distinct.slice(1)) {
      points.push(at(mid));
      ids.add(owner(extra));
    }
  }
}

/** Sheet thickness set on the objects (Properties → Cut list), in mm; the largest when several are set. */
export function sheetThicknessMm(doc: CadDocument, scopeIds?: ReadonlySet<string> | null): number | null {
  let best: number | null = null;
  const u = mmPerUnit(doc.settings.units);
  for (const e of doc.entities) {
    if (e.isoLinkId || (scopeIds && !scopeIds.has(e.id))) continue;
    const t = e.cutListMeta?.thickness;
    if (typeof t === 'number' && t > 0 && Number.isFinite(t)) best = Math.max(best ?? 0, t * u);
  }
  return best;
}
