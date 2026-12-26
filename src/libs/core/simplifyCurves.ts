/**
 * simplify-tolerance-01: SIMPLIFYCURVES with a chosen tolerance, for a whole selection at once.
 *
 * Each polyline is simplified with `simplifyPathWithinTolerance` (never further from the old line than the
 * tolerance, measured along the whole line). On top of that, this file looks at the drawing around it:
 * - points another line touches stay (a hole and an outline that share an edge get no gap). Where two selected
 *   polylines share the very same points, that shared stretch is simplified once and used by both;
 * - points a dimension is attached to stay, so the dimension follows; associative hatches follow the new outline;
 * - a polyline with parametric constraints or a slot is left alone (their rules count its points);
 * - a polyline that would cross itself or another selected polyline more often than before is done again with a
 *   smaller tolerance there (down to unchanged).
 */
import {
  bulgeToArc,
  segmentsCross,
  simplifyPathWithinTolerance,
  type Point2D,
  type PolylineVertex,
  type RunPlan,
} from '@geom/index';
import type { CadDocument, CadEntity, PolylineEntity } from './types';
import { isEntityVisible } from './colors';

/** Today's fixed value of SIMPLIFYCURVES, in drawing units (kept for scripts and AI calls without a number). */
export const SIMPLIFY_LEGACY_TOLERANCE = 0.05;

const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** The suggested tolerance in drawing units: 0.05 mm (today's value in a mm drawing), e.g. 0.002 in an inch drawing. */
export function suggestedSimplifyTolerance(units: string | undefined): number {
  const mm = UNIT_MM[units ?? 'mm'] ?? 1;
  if (mm === 1) return SIMPLIFY_LEGACY_TOLERANCE;
  return Number((SIMPLIFY_LEGACY_TOLERANCE / mm).toPrecision(1));
}

export interface SimplifyCurvesPlan {
  tolerance: number;
  /** New version of every polyline that changes. */
  changed: Map<string, PolylineEntity>;
  /** Polylines looked at (selected and usable). */
  checked: number;
  pointsBefore: number;
  pointsAfter: number;
  /** Largest distance between new and old line over all changed polylines. */
  maxDeviation: number;
  /** Left alone because constraints or slot rules count their points. */
  skippedConstrained: number;
  /** Associative hatches that follow a changed outline. */
  hatchesFollowing: number;
  /** Dimensions attached to a changed polyline (their points stay, so they follow). */
  dimensionsKept: number;
  /** Polylines done again with a smaller tolerance so they do not cross. */
  refined: number;
}

interface Target {
  entity: PolylineEntity;
  fixed: Set<number>;
}

const keyOf = (p: Point2D, q: number) => `${Math.round(p.x / q)},${Math.round(p.y / q)}`;

/** Straight pieces of every visible line and polyline (chords of arcs), for "does another line touch here". */
interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  owner: string;
  /** Index of the segment in its polyline (-1 for a LINE). */
  index: number;
}

class SegGrid {
  private cells = new Map<string, Seg[]>();
  constructor(private readonly cell: number) {}
  private k(ix: number, iy: number) {
    return `${ix},${iy}`;
  }
  add(s: Seg): void {
    const c = this.cell;
    const x0 = Math.floor(Math.min(s.ax, s.bx) / c), x1 = Math.floor(Math.max(s.ax, s.bx) / c);
    const y0 = Math.floor(Math.min(s.ay, s.by) / c), y1 = Math.floor(Math.max(s.ay, s.by) / c);
    // Very long segments would fill many cells: cap the work, they are found through their end cells and the cap.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) {
      for (const [ix, iy] of [[x0, y0], [x1, y1]] as const) this.push(ix, iy, s);
      this.long.push(s);
      return;
    }
    for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) this.push(ix, iy, s);
  }
  private push(ix: number, iy: number, s: Seg) {
    const key = this.k(ix, iy);
    const list = this.cells.get(key);
    if (list) list.push(s);
    else this.cells.set(key, [s]);
  }
  readonly long: Seg[] = [];
  near(p: Point2D): readonly Seg[] {
    const list = this.cells.get(this.k(Math.floor(p.x / this.cell), Math.floor(p.y / this.cell))) ?? [];
    return this.long.length ? [...list, ...this.long] : list;
  }
}

/** Every point of every visible line (polyline points, line and arc ends), by grid cell. */
class PointGrid {
  private cells = new Map<string, Array<{ x: number; y: number; owner: string; index: number }>>();
  constructor(private readonly cell: number) {}
  add(x: number, y: number, owner: string, index: number): void {
    const key = `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`;
    const list = this.cells.get(key);
    const item = { x, y, owner, index };
    if (list) list.push(item);
    else this.cells.set(key, [item]);
  }
  /** Points in the cells a segment crosses (by its box; a very long segment looks at every point once). */
  forEachNear(a: Point2D, b: Point2D, fn: (p: { x: number; y: number; owner: string; index: number }) => void): void {
    const c = this.cell;
    const x0 = Math.floor(Math.min(a.x, b.x) / c), x1 = Math.floor(Math.max(a.x, b.x) / c);
    const y0 = Math.floor(Math.min(a.y, b.y) / c), y1 = Math.floor(Math.max(a.y, b.y) / c);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.cells.size) {
      for (const list of this.cells.values()) for (const p of list) fn(p);
      return;
    }
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        const list = this.cells.get(`${ix},${iy}`);
        if (list) for (const p of list) fn(p);
      }
    }
  }
}

function distToSeg(px: number, py: number, s: { ax: number; ay: number; bx: number; by: number }): { d: number; t: number } {
  const dx = s.bx - s.ax, dy = s.by - s.ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - s.ax) * dx + (py - s.ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(px - (s.ax + t * dx), py - (s.ay + t * dy)), t };
}

/** Straight pieces of a polyline; arc segments as short chords (for crossing counts). */
function polylinePieces(vs: readonly PolylineVertex[], closed: boolean): Array<[Point2D, Point2D, number]> {
  const out: Array<[Point2D, Point2D, number]> = [];
  const segs = closed ? vs.length : vs.length - 1;
  for (let s = 0; s < segs; s++) {
    const a = vs[s];
    const b = vs[(s + 1) % vs.length];
    const arc = a.bulge ? bulgeToArc(a, b, a.bulge) : null;
    if (!arc) {
      out.push([a, b, s]);
      continue;
    }
    const sweep = 4 * Math.atan(a.bulge!);
    const k = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
    const a0 = Math.atan2(a.y - arc.center.y, a.x - arc.center.x);
    let prev: Point2D = a;
    for (let i = 1; i <= k; i++) {
      const next = i === k ? b : { x: arc.center.x + arc.radius * Math.cos(a0 + (sweep * i) / k), y: arc.center.y + arc.radius * Math.sin(a0 + (sweep * i) / k) };
      out.push([prev, next, s]);
      prev = next;
    }
  }
  return out;
}

/**
 * Proper crossings per pair of polylines (and of a polyline with itself), keyed "a|b" with a ≤ b. Neighbouring
 * pieces of the same polyline never count.
 */
function crossingCounts(lines: ReadonlyArray<{ id: string; vertices: readonly PolylineVertex[]; closed: boolean }>): Map<string, number> {
  type P = { a: Point2D; b: Point2D; id: string; seg: number; n: number; closed: boolean; minX: number; maxX: number; minY: number; maxY: number };
  const all: P[] = [];
  for (const l of lines) {
    const segs = l.closed ? l.vertices.length : l.vertices.length - 1;
    for (const [a, b, seg] of polylinePieces(l.vertices, l.closed)) {
      all.push({ a, b, id: l.id, seg, n: segs, closed: l.closed, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
    }
  }
  all.sort((p, q) => p.minX - q.minX);
  const counts = new Map<string, number>();
  const active: P[] = [];
  for (const p of all) {
    for (let i = active.length - 1; i >= 0; i--) if (active[i].maxX < p.minX) active.splice(i, 1);
    for (const q of active) {
      if (q.maxY < p.minY || q.minY > p.maxY) continue;
      if (q.id === p.id) {
        const d = Math.abs(q.seg - p.seg);
        if (d <= 1 || (p.closed && d === p.n - 1)) continue;
      }
      if (!segmentsCross(p.a, p.b, q.a, q.b)) continue;
      const key = p.id < q.id ? `${p.id}|${q.id}` : `${q.id}|${p.id}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    active.push(p);
  }
  return counts;
}

/** Indices of polyline points that a dimension is attached to (the point, or both ends of the measured segment). */
function dimensionAnchors(doc: CadDocument): { byId: Map<string, Set<number>>; dims: Map<string, number> } {
  const byId = new Map<string, Set<number>>();
  const dims = new Map<string, number>();
  const polyById = new Map<string, PolylineEntity>();
  for (const e of doc.entities) if (e.type === 'polyline') polyById.set(e.id, e);
  for (const e of doc.entities) {
    if (e.type !== 'dimension') continue;
    const seen = new Set<string>();
    for (const ref of [e.assocRef1, e.assocRef2, e.assocRef3]) {
      if (!ref || ref.vertexIndex === undefined) continue;
      const pl = polyById.get(ref.entityId);
      if (!pl) continue;
      const set = byId.get(pl.id) ?? new Set<number>();
      set.add(ref.vertexIndex);
      // A segment reference (radius, arc length, angle …) keeps the whole segment.
      if (ref.pointRole !== 'vertex') set.add((ref.vertexIndex + 1) % pl.vertices.length);
      byId.set(pl.id, set);
      if (!seen.has(pl.id)) {
        seen.add(pl.id);
        dims.set(pl.id, (dims.get(pl.id) ?? 0) + 1);
      }
    }
  }
  return { byId, dims };
}

export interface PlanOptions {
  /** Skip the crossing check (for quick counts, e.g. when looking for a tolerance that works). */
  quick?: boolean;
}

/** What SIMPLIFYCURVES would do to `ids` at `tolerance` (nothing is changed). */
export function planSimplifyCurves(doc: CadDocument, ids: readonly string[], tolerance: number, opts: PlanOptions = {}): SimplifyCurvesPlan {
  const idSet = new Set(ids);
  const constrained = new Set<string>();
  for (const c of doc.constraints ?? []) for (const id of c.entityIds) constrained.add(id);
  const plan: SimplifyCurvesPlan = {
    tolerance, changed: new Map(), checked: 0, pointsBefore: 0, pointsAfter: 0, maxDeviation: 0,
    skippedConstrained: 0, hatchesFollowing: 0, dimensionsKept: 0, refined: 0,
  };
  const targets: Target[] = [];
  for (const e of doc.entities) {
    if (e.type !== 'polyline' || !idSet.has(e.id)) continue;
    if (constrained.has(e.id) || e.slotMeta) {
      plan.skippedConstrained++;
      continue;
    }
    plan.checked++;
    plan.pointsBefore += e.vertices.length;
    targets.push({ entity: e, fixed: new Set() });
  }
  if (!(tolerance > 0) || targets.length === 0) {
    plan.pointsAfter = plan.pointsBefore;
    return plan;
  }
  const eps = Math.max(1e-9, tolerance * 1e-3);
  const targetIds = new Set(targets.map((t) => t.entity.id));

  // Everything visible that another line could share an edge or a point with.
  const segs: Seg[] = [];
  const points = new Map<string, Set<string>>(); // point key → owners (polyline / line / arc ends)
  const q = eps * 2;
  const addPoint = (p: Point2D, owner: string) => {
    const k = keyOf(p, q);
    const set = points.get(k);
    if (set) set.add(owner);
    else points.set(k, new Set([owner]));
  };
  let totalLen = 0;
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc) && !targetIds.has(e.id)) continue;
    if (e.type === 'polyline') {
      const n = e.vertices.length;
      const segCount = e.closed ? n : n - 1;
      for (let s = 0; s < segCount; s++) {
        const a = e.vertices[s];
        const b = e.vertices[(s + 1) % n];
        addPoint(a, e.id);
        if (a.bulge) continue; // an arc touches others at its ends only (checked as points)
        segs.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, owner: e.id, index: s });
        totalLen += Math.hypot(b.x - a.x, b.y - a.y);
      }
      if (!e.closed && n) addPoint(e.vertices[n - 1], e.id);
    } else if (e.type === 'line') {
      segs.push({ ax: e.p1.x, ay: e.p1.y, bx: e.p2.x, by: e.p2.y, owner: e.id, index: -1 });
      addPoint(e.p1, e.id);
      addPoint(e.p2, e.id);
      totalLen += Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y);
    } else if (e.type === 'arc') {
      const ang = [e.startAngle, e.endAngle];
      for (const a of ang) addPoint({ x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) }, e.id);
    }
  }
  const cell = Math.max(eps * 8, segs.length ? (totalLen / segs.length) * 2 : 1);
  const grid = new SegGrid(cell);
  for (const s of segs) grid.add(s);
  const pointGrid = new PointGrid(cell);
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc) && !targetIds.has(e.id)) continue;
    if (e.type === 'polyline') e.vertices.forEach((v, i) => pointGrid.add(v.x, v.y, e.id, i));
    else if (e.type === 'line') {
      pointGrid.add(e.p1.x, e.p1.y, e.id, -1);
      pointGrid.add(e.p2.x, e.p2.y, e.id, -1);
    } else if (e.type === 'arc') {
      for (const ang of [e.startAngle, e.endAngle]) pointGrid.add(e.center.x + e.radius * Math.cos(ang), e.center.y + e.radius * Math.sin(ang), e.id, -1);
    }
  }

  // Which points stay: touched by something that is not simplified with it, or touching a segment's middle.
  const { byId: dimAnchors, dims } = dimensionAnchors(doc);
  const pinnedPoints = new Set<string>(); // point keys that must stay in every polyline that has them
  const partnersOf = (t: Target, i: number): string => {
    const owners = points.get(keyOf(t.entity.vertices[i], q));
    if (!owners || owners.size <= 1) return '';
    const others = [...owners].filter((o) => o !== t.entity.id);
    if (others.some((o) => !targetIds.has(o))) return '!';
    return others.sort().join(',');
  };
  const partnerKeys = new Map<Target, string[]>();
  for (const t of targets) {
    const vs = t.entity.vertices;
    const n = vs.length;
    const keys = vs.map((_, i) => partnersOf(t, i));
    partnerKeys.set(t, keys);
    for (const f of dimAnchors.get(t.entity.id) ?? []) if (f < n) t.fixed.add(f);
    for (let i = 0; i < n; i++) {
      if (keys[i] === '!') t.fixed.add(i);
      // A point lying on the middle of another line's segment (or of a non-neighbouring segment of its own)
      const p = vs[i];
      for (const s of grid.near(p)) {
        if (s.owner === t.entity.id && s.index >= 0) {
          const segCount = t.entity.closed ? n : n - 1;
          if (s.index === i || (s.index + 1) % n === i || s.index === (i - 1 + n) % n || segCount < 3) continue;
        }
        const { d, t: along } = distToSeg(p.x, p.y, s);
        if (d > eps) continue;
        const segLen = Math.hypot(s.bx - s.ax, s.by - s.ay);
        const atEnd = along * segLen <= eps || (1 - along) * segLen <= eps;
        if (!atEnd || s.owner === t.entity.id) {
          t.fixed.add(i);
          break;
        }
      }
    }
    // A segment with another line's point on its middle keeps both ends (so that point stays on it).
    const segCount = t.entity.closed ? n : n - 1;
    for (let s = 0; s < segCount; s++) {
      const a = vs[s];
      const b = vs[(s + 1) % n];
      if (a.bulge) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len <= 2 * eps) continue;
      let touched = false;
      pointGrid.forEachNear(a, b, (pt) => {
        if (touched || (pt.owner === t.entity.id && (pt.index === s || pt.index === (s + 1) % n))) return;
        const { d, t: along } = distToSeg(pt.x, pt.y, { ax: a.x, ay: a.y, bx: b.x, by: b.y });
        if (d <= eps && along * len > eps && (1 - along) * len > eps) touched = true;
      });
      if (touched) {
        t.fixed.add(s);
        t.fixed.add((s + 1) % n);
      }
    }
    // The ends of a shared stretch stay, so both lines start and end their shared part at the same points.
    for (let i = 0; i < n; i++) {
      if (!keys[i] || keys[i] === '!') continue;
      const prev = t.entity.closed || i > 0 ? keys[(i - 1 + n) % n] : '';
      const next = t.entity.closed || i < n - 1 ? keys[(i + 1) % n] : '';
      if (prev !== keys[i] || next !== keys[i]) t.fixed.add(i);
    }
    for (const f of t.fixed) pinnedPoints.add(keyOf(vs[f], q));
  }
  // A point that stays in one polyline stays in every selected polyline that shares it.
  for (const t of targets) {
    const vs = t.entity.vertices;
    for (let i = 0; i < vs.length; i++) if (partnerKeys.get(t)![i] && pinnedPoints.has(keyOf(vs[i], q))) t.fixed.add(i);
  }

  const runCache = new Map<string, RunPlan>();
  const tolOf = new Map<string, number>();
  const simplify = (t: Target, tol: number) => {
    const res = simplifyPathWithinTolerance({ vertices: t.entity.vertices, closed: t.entity.closed, fixed: t.fixed }, { tolerance: tol, runCache });
    if (res.removed > 0) plan.changed.set(t.entity.id, { ...t.entity, vertices: res.vertices });
    else plan.changed.delete(t.entity.id);
    tolOf.set(t.entity.id, tol);
    return res;
  };
  const results = new Map<string, number>();
  for (const t of targets) results.set(t.entity.id, simplify(t, tolerance).maxDeviation);

  if (!opts.quick && plan.changed.size > 0) {
    const lines = (useNew: boolean) => targets.map((t) => {
      const e = useNew ? plan.changed.get(t.entity.id) ?? t.entity : t.entity;
      return { id: e.id, vertices: e.vertices, closed: e.closed };
    });
    const before = crossingCounts(lines(false));
    const refinedIds = new Set<string>();
    for (let round = 0; round < 8; round++) {
      const after = crossingCounts(lines(true));
      const worse = new Set<string>();
      for (const [key, count] of after) {
        if (count <= (before.get(key) ?? 0)) continue;
        for (const id of key.split('|')) if (plan.changed.has(id)) worse.add(id);
      }
      if (worse.size === 0) break;
      for (const t of targets) {
        if (!worse.has(t.entity.id)) continue;
        refinedIds.add(t.entity.id);
        const tol = (tolOf.get(t.entity.id) ?? tolerance) / 2;
        if (round === 7 || tol < tolerance / 64) {
          plan.changed.delete(t.entity.id);
          results.set(t.entity.id, 0);
        } else results.set(t.entity.id, simplify(t, tol).maxDeviation);
      }
    }
    plan.refined = refinedIds.size;
  }

  plan.pointsAfter = plan.pointsBefore;
  for (const t of targets) {
    const next = plan.changed.get(t.entity.id);
    if (!next) continue;
    plan.pointsAfter -= t.entity.vertices.length - next.vertices.length;
    plan.maxDeviation = Math.max(plan.maxDeviation, results.get(t.entity.id) ?? 0);
    plan.dimensionsKept += dims.get(t.entity.id) ?? 0;
  }
  for (const e of doc.entities) {
    if (e.type !== 'hatch' && e.type !== 'gradient') continue;
    const refs = [...(e.associativeIds ?? []), ...(e.associativeLoopGroups ?? []).flat()];
    if (refs.some((id) => id && plan.changed.has(id))) plan.hatchesFollowing++;
  }
  return plan;
}

/** The drawing with the plan applied (one change, one Undo). Polylines changed since the plan are left alone. */
export function applySimplifyCurvesPlan(doc: CadDocument, plan: SimplifyCurvesPlan, source?: CadDocument): CadDocument {
  if (plan.changed.size === 0) return doc;
  const sourceById = source ? new Map(source.entities.map((e) => [e.id, e])) : null;
  let any = false;
  const entities = doc.entities.map((e): CadEntity => {
    const next = plan.changed.get(e.id);
    if (!next || e.type !== 'polyline') return e;
    if (sourceById && sourceById.get(e.id) !== e) return e;
    any = true;
    return { ...e, vertices: next.vertices };
  });
  return any ? { ...doc, entities } : doc;
}

/**
 * The smallest tolerance (rounded up to two digits) above `from` that removes at least one point, up to `limit`,
 * with the number of points it removes; null when even `limit` removes nothing.
 */
export function findWorkingSimplifyTolerance(
  doc: CadDocument, ids: readonly string[], from: number, limit: number,
): { tolerance: number; removed: number } | null {
  const removedAt = (t: number) => {
    const p = planSimplifyCurves(doc, ids, t, { quick: true });
    return p.pointsBefore - p.pointsAfter;
  };
  if (!(limit > from) || removedAt(limit) === 0) return null;
  let lo = from;
  let hi = limit;
  for (let i = 0; i < 18 && hi / lo > 1.02; i++) {
    const mid = Math.sqrt(lo * hi);
    if (removedAt(mid) > 0) hi = mid;
    else lo = mid;
  }
  // Round up to two significant digits, then make sure the rounded value still works (and say what it does).
  const mag = 10 ** (Math.floor(Math.log10(hi)) - 1);
  let t = Math.ceil(hi / mag - 1e-9) * mag;
  t = Number(t.toPrecision(2));
  for (let k = 0; k < 5; k++) {
    const p = planSimplifyCurves(doc, ids, t);
    const removed = p.pointsBefore - p.pointsAfter;
    if (removed > 0) return { tolerance: t, removed };
    t = Number((t * 1.25).toPrecision(2));
  }
  return null;
}

/** Smallest round tolerance above `t` (two significant digits). */
function roundUpTolerance(t: number): number {
  const mag = 10 ** (Math.floor(Math.log10(t)) - 1);
  return Number((Math.ceil(t / mag - 1e-9) * mag).toPrecision(2));
}

/**
 * When a result still has many points because the bumps are larger than the tolerance (User Test r2: "877 → 320
 * points within 0.1 mm" still looked jagged), the smallest round tolerance up to `limit` at which the point count
 * reaches its floor (the bumps are gone; larger tolerances remove little more), with the point count it gives.
 * Null when no larger tolerance up to `limit` would at least halve the points.
 */
export function findStraighteningSimplifyTolerance(
  doc: CadDocument, ids: readonly string[], from: number, pointsAfter: number, limit: number,
): { tolerance: number; pointsAfter: number } | null {
  if (!(from > 0) || !(limit > from * 1.2) || pointsAfter < 4) return null;
  const count = (t: number) => planSimplifyCurves(doc, ids, t, { quick: true }).pointsAfter;
  const STEPS = 8;
  const grid = Array.from({ length: STEPS }, (_, i) => from * (limit / from) ** ((i + 1) / STEPS));
  const counts = grid.map(count);
  const floor = Math.min(...counts);
  if (floor * 2 > pointsAfter) return null;
  const target = Math.max(floor + 2, Math.floor(floor * 1.5));
  const first = counts.findIndex((c) => c <= target);
  let hi = grid[first];
  let lo = first > 0 ? grid[first - 1] : from;
  for (let i = 0; i < 5 && hi / lo > 1.05; i++) {
    const mid = Math.sqrt(lo * hi);
    if (count(mid) <= target) hi = mid;
    else lo = mid;
  }
  let t = roundUpTolerance(hi);
  for (let k = 0; k < 4 && t <= limit * 1.25; k++) {
    const p = planSimplifyCurves(doc, ids, t);
    if (p.pointsAfter <= target) return { tolerance: t, pointsAfter: p.pointsAfter };
    t = Number((t * 1.25).toPrecision(2));
  }
  return null;
}
