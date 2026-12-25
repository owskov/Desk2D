import { Point2D } from './types';
import { pointInPolygon } from './curves';
import {
  booleanLocalSignedArea,
  booleanLoopPerimeter,
  booleanLoops2D,
  booleanLoopsTraced2D,
  booleanRemoveCollinear,
  snapToleranceForBounds,
} from './boolean2d';

/**
 * Subtract many small cutters from one region, one after the other:
 *
 * ```ts
 * let acc = booleanLoops2D(loops, [cutters[0]], 'subtract');
 * for (const c of cutters.slice(1)) { if (acc.length === 0) break; acc = booleanLoops2D(acc, [c], 'subtract'); }
 * ```
 *
 * and return exactly what that loop returns (same loops, same vertices, same order) — but without re-tracing the
 * whole region for every cutter. The plain loop costs (cutters × all vertices); here each step re-traces only the
 * loops whose bounding box meets the cutter and replays `booleanLoops2D`'s final ordering (outers largest first,
 * each followed by its holes) around the untouched loops.
 *
 * Why that is the same result (see `booleanSequential.test.ts`, which checks it against the loop, and the
 * AI → Laser before/after comparison in `aiToLaser.bridgeSpeed.test.ts`):
 * - `booleanLoops2D` only lets two pieces of geometry interact when they cross (exact orientation signs) or come
 *   within its snap tolerance `tol` (vertex snapping, T-junction splits). A loop whose bounding box is more than
 *   `eps = 2 × tolMax` away from the cutter (tolMax = the largest tolerance any step can have) shares nothing with
 *   it, and the cutter adds no crossing parity to its edges, so `booleanLoops2D` hands it back unchanged, traced
 *   from the same first vertex; its position in the traced order is its input position.
 * - The re-traced loops are traced with the step's exact snap tolerance (computed from the bounding box of all
 *   loops and the cutter, as `booleanLoops2D` does) and in their input order, so vertex ids, snapping, splits,
 *   crossing parity (loops that do not contain them add none) and stitching choices are the same.
 * - Geometry that comes within `eps` of other geometry (touching islands, a vertex grazing a bridge side,
 *   overlapping bridges near a wall) is found up front as "hot points": every loop whose box comes within `eps` of
 *   one is re-traced at every step, so the pieces near it always interact exactly as in the full Boolean. A loop
 *   with a vertex or a collinear kink within `eps` of the snapping threshold (which a slightly larger tolerance
 *   could change) is re-traced whenever the step's tolerance differs from the previous step's. At an unchanged
 *   tolerance it snaps, splits and cleans as it did in the step that made it, so it comes back unchanged.
 * - That holds only for a loop the Boolean output with no near contact. A step can create one (a bridge across a
 *   spike thinner than the tolerance can leave a vertex on another loop's edge; see `nearContacts`), so each step's
 *   result near its cutter is checked like the input, and every new contact becomes a hot point. With more than
 *   {@link MAX_HOT_POINTS} hot points the input is treated as degenerate and the plain loop runs (for the remaining
 *   cutters, if they are reached on the way).
 */
export interface SubtractEachStats {
  /** 'plain' = the plain loop ran; 'local' = untouched loops were carried over. */
  path: 'plain' | 'local';
  /** Why the plain loop ran (small input, near-touching geometry, forced). */
  reason?: 'single' | 'small' | 'empty' | 'near-touching' | 'forced' | 'degenerate-cutter';
  /** Loop re-traces summed over all steps (local path), for tests. */
  retracedLoops: number;
  /** Near-touching spots found up front (local path). */
  hotPoints?: number;
}

export interface SubtractEachOptions {
  /** 'auto' (default): the plain loop for small inputs, else the incremental replay. Tests force either. */
  mode?: 'auto' | 'local' | 'plain';
  /** Receives which path ran. */
  stats?: SubtractEachStats;
  /** Called after each cutter with (cutters done, cutters in all), e.g. for a progress bar. */
  onStep?: (done: number, total: number) => void;
}

/** Below this many (vertices × remaining cutters) the plain loop is fast, so ordinary drawings keep it. */
const LOCAL_MIN_WORK = 400_000;

/** More near-touching spots than this: degenerate input, use the plain loop. */
export const MAX_HOT_POINTS = 2000;

interface Ctx {
  /** Margin for "near" (2 × the largest snap tolerance of any step). */
  eps: number;
  /** Hot points found up front, plus the near contacts later steps create (see `nearContacts`). */
  hot: Point2D[];
  /** `"x,y"` of every hot point, so a contact found again is not added twice. */
  hotKeys: Set<string>;
}

interface Rec {
  pts: Point2D[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
  perim: number;
  /**
   * Re-trace this loop even far from the cutter: it has a feature close to the snapping threshold (re-traced only when
   * the step's snap tolerance differs from the previous step's) or lies near a hot point (re-traced at every step).
   */
  sticky: boolean;
  /** Sticky because a hot point lies near its box (not only because of its own vertices). */
  stickyHot: boolean;
  /** Smallest non-zero |Δy| of any edge: below 1e-15 the point-in-polygon x-shortcut is not used. */
  minDy: number;
  /** Cached `pointInPolygon(hole midpoint, pts)` per hole record. */
  pip?: Map<Rec, boolean>;
}

function plainLoop(
  acc: Point2D[][],
  cutters: readonly Point2D[][],
  from: number,
  onStep?: (done: number, total: number) => void,
): Point2D[][] {
  for (let k = from; k < cutters.length; k++) {
    if (acc.length === 0) break;
    acc = booleanLoops2D(acc, [cutters[k]], 'subtract');
    onStep?.(k + 1, cutters.length);
  }
  return acc;
}

function orient(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Loop record; `ctx` null = only the box and shape data are needed (never kept between steps). */
function makeRec(pts: Point2D[], ctx: Ctx | null): Rec {
  const stickyTol = ctx ? ctx.eps : -1;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let minDy = Infinity;
  let sticky = false;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    const q = pts[(i + 1) % n];
    const dy = Math.abs(q.y - p.y);
    if (dy > 0 && dy < minDy) minDy = dy;
    if (!sticky && ctx) {
      // Same tests as the vertex pool (distance <= tol) and `removeCollinear` (|orient| <= tol × base), with margin.
      if (Math.hypot(q.x - p.x, q.y - p.y) <= stickyTol) sticky = true;
      else {
        const prev = pts[(i - 1 + n) % n];
        const base = Math.hypot(q.x - prev.x, q.y - prev.y);
        const between = (p.x - prev.x) * (q.x - p.x) + (p.y - prev.y) * (q.y - p.y) > 0;
        if (between && Math.abs(orient(prev, p, q)) <= stickyTol * base) sticky = true;
      }
    }
  }
  let stickyHot = false;
  if (ctx) {
    const e = ctx.eps;
    for (const h of ctx.hot) {
      if (h.x >= minX - e && h.x <= maxX + e && h.y >= minY - e && h.y <= maxY + e) {
        stickyHot = true;
        break;
      }
    }
  }
  if (stickyHot) sticky = true;
  return {
    pts,
    minX,
    minY,
    maxX,
    maxY,
    area: booleanLocalSignedArea(pts),
    perim: booleanLoopPerimeter(pts),
    sticky,
    stickyHot,
    minDy,
  };
}

/**
 * `pointInPolygon(p, rec.pts)`, skipped (false) only where it provably is false: outside the y-range (no edge
 * straddles), or well outside the x-range when no edge is flat enough for `pointInPolygon`'s 1e-18 guard to move
 * the crossing (then every crossing lies within 0.1 % of the edge's x-extent).
 */
function pipRec(p: Point2D, rec: Rec): boolean {
  if (p.y >= rec.maxY || p.y < rec.minY) return false;
  if (rec.minDy >= 1e-15) {
    const m = (rec.maxX - rec.minX) * 0.002 + 1e-12;
    if (p.x > rec.maxX + m || p.x < rec.minX - m) return false;
  }
  return pointInPolygon(p, rec.pts);
}

function distPointSeg(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

interface Probe {
  p: Point2D;
  /** The two cutter edges that cross at `p`: [loop index, edge index] in `loops`. */
  a: [number, number];
  b: [number, number];
}

/**
 * Hot points: every vertex (of a loop or cutter) within `eps` of an edge of another loop or cutter, or of a
 * non-adjacent edge of its own loop, and every crossing of two cutters within `eps` of a third edge. Null when
 * there are more than `cap`.
 */
function hotPoints(loops: readonly Point2D[][], probes: readonly Probe[], eps: number, cap: number): Point2D[] | null {
  const hot: Point2D[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let segCount = 0;
  let lenSum = 0;
  for (const l of loops) {
    for (let i = 0; i < l.length; i++) {
      const p = l[i];
      const q = l[(i + 1) % l.length];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      lenSum += Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
      segCount++;
    }
  }
  if (segCount === 0) return hot;
  const span = Math.max(maxX - minX, maxY - minY, eps);
  const cell = Math.max(lenSum / segCount, span / 2048, eps * 4);
  const gx = (x: number) => Math.floor((x - minX) / cell);
  const gy = (y: number) => Math.floor((y - minY) / cell);
  const cols = gx(maxX) + 1;
  const cells = new Map<number, number[]>();
  const large: number[] = [];
  // Segment ids: loop index in the high part, edge index in the low part (edge < 2^26).
  const SEG = 67_108_864;
  for (let li = 0; li < loops.length; li++) {
    const l = loops[li];
    for (let i = 0; i < l.length; i++) {
      const p = l[i];
      const q = l[(i + 1) % l.length];
      const x0 = gx(Math.min(p.x, q.x) - eps), x1 = gx(Math.max(p.x, q.x) + eps);
      const y0 = gy(Math.min(p.y, q.y) - eps), y1 = gy(Math.max(p.y, q.y) + eps);
      const id = li * SEG + i;
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) {
        large.push(id);
        continue;
      }
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = y * (cols + 2) + x + 1;
          const arr = cells.get(key);
          if (arr) arr.push(id);
          else cells.set(key, [id]);
        }
      }
    }
  }
  const segPts = (id: number): [Point2D, Point2D] => {
    const l = loops[Math.floor(id / SEG)];
    const i = id % SEG;
    return [l[i], l[(i + 1) % l.length]];
  };
  /** Any segment within eps of p, other than the excluded ids. */
  const near = (p: Point2D, skip: (id: number) => boolean): boolean => {
    const test = (id: number): boolean => {
      if (skip(id)) return false;
      const [a, b] = segPts(id);
      if (p.x < Math.min(a.x, b.x) - eps || p.x > Math.max(a.x, b.x) + eps) return false;
      if (p.y < Math.min(a.y, b.y) - eps || p.y > Math.max(a.y, b.y) + eps) return false;
      return distPointSeg(p, a, b) <= eps;
    };
    for (const id of large) if (test(id)) return true;
    const x = gx(p.x), y = gy(p.y);
    for (let cx = x - 1; cx <= x + 1; cx++) {
      for (let cy = y - 1; cy <= y + 1; cy++) {
        const arr = cells.get(cy * (cols + 2) + cx + 1);
        if (arr) for (const id of arr) if (test(id)) return true;
      }
    }
    return false;
  };
  for (let li = 0; li < loops.length; li++) {
    const l = loops[li];
    const n = l.length;
    for (let i = 0; i < n; i++) {
      const own0 = li * SEG + i;
      const own1 = li * SEG + ((i - 1 + n) % n);
      if (near(l[i], (id) => id === own0 || id === own1)) {
        hot.push(l[i]);
        if (hot.length > cap) return null;
      }
    }
  }
  for (const pr of probes) {
    const sa = pr.a[0] * SEG + pr.a[1];
    const sb = pr.b[0] * SEG + pr.b[1];
    if (near(pr.p, (id) => id === sa || id === sb)) {
      hot.push(pr.p);
      if (hot.length > cap) return null;
    }
  }
  return hot;
}

/**
 * Near contacts a step created near its cutter `B`: every vertex of `loops` within `2 × eps` of the cutter's box that
 * lies within `eps` of an edge of another loop or of a non-adjacent edge of its own loop (the `hotPoints` test).
 *
 * Needed because a Boolean's output is not always its own fixpoint. Example: a bridge side crosses a spike thinner
 * than the snap tolerance, so its two crossings snap to one vertex that the bridge's outline and the island share;
 * `removeCollinear` then drops that vertex from the straight bridge side only. The island's vertex lies on the bridge
 * side without being one of its vertices, and the next Boolean (whatever its cutter) splits the side there and traces
 * the two loops differently. Such a contact has no hot point up front, because it only exists after the cut.
 */
function nearContacts(loops: readonly Point2D[][], B: readonly Point2D[], eps: number): Point2D[] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of B) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  // New geometry lies within the snap tolerance of the cutter's outline; an old vertex near a new edge within eps more.
  const m = 2 * eps;
  x0 -= m;
  y0 -= m;
  x1 += m;
  y1 += m;
  const eLoop: number[] = [];
  const eIdx: number[] = [];
  for (let li = 0; li < loops.length; li++) {
    const l = loops[li];
    const n = l.length;
    for (let i = 0; i < n; i++) {
      const p = l[i];
      const q = l[(i + 1) % n];
      if (Math.max(p.x, q.x) + eps < x0 || Math.min(p.x, q.x) - eps > x1) continue;
      if (Math.max(p.y, q.y) + eps < y0 || Math.min(p.y, q.y) - eps > y1) continue;
      eLoop.push(li);
      eIdx.push(i);
    }
  }
  const out: Point2D[] = [];
  if (eLoop.length === 0) return out;
  const edge = (e: number): [Point2D, Point2D] => {
    const l = loops[eLoop[e]];
    return [l[eIdx[e]], l[(eIdx[e] + 1) % l.length]];
  };
  const cell = Math.max(eps * 4, Math.max(x1 - x0, y1 - y0) / 512);
  const gx = (x: number) => Math.floor((x - x0) / cell);
  const gy = (y: number) => Math.floor((y - y0) / cell);
  const cols = gx(x1) + 3;
  const cells = new Map<number, number[]>();
  const large: number[] = [];
  for (let e = 0; e < eLoop.length; e++) {
    const [p, q] = edge(e);
    const cx0 = gx(Math.min(p.x, q.x) - eps), cx1 = gx(Math.max(p.x, q.x) + eps);
    const cy0 = gy(Math.min(p.y, q.y) - eps), cy1 = gy(Math.max(p.y, q.y) + eps);
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 64) {
      large.push(e);
      continue;
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = cy * cols + cx + 1;
        const arr = cells.get(key);
        if (arr) arr.push(e);
        else cells.set(key, [e]);
      }
    }
  }
  for (let li = 0; li < loops.length; li++) {
    const l = loops[li];
    const n = l.length;
    for (let i = 0; i < n; i++) {
      const p = l[i];
      if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
      const prevEdge = (i - 1 + n) % n;
      const test = (e: number): boolean => {
        if (eLoop[e] === li && (eIdx[e] === i || eIdx[e] === prevEdge)) return false;
        const [a, b] = edge(e);
        if (p.x < Math.min(a.x, b.x) - eps || p.x > Math.max(a.x, b.x) + eps) return false;
        if (p.y < Math.min(a.y, b.y) - eps || p.y > Math.max(a.y, b.y) + eps) return false;
        return distPointSeg(p, a, b) <= eps;
      };
      let hit = false;
      for (const e of large) {
        if (test(e)) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        const x = gx(p.x), y = gy(p.y);
        for (let cx = x - 1; cx <= x + 1 && !hit; cx++) {
          for (let cy = y - 1; cy <= y + 1 && !hit; cy++) {
            const arr = cells.get(cy * cols + cx + 1);
            if (!arr) continue;
            for (const e of arr) {
              if (test(e)) {
                hit = true;
                break;
              }
            }
          }
        }
      }
      if (hit) out.push(p);
    }
  }
  return out;
}

/**
 * Adds a step's new near contacts to the hot points, and marks the loops kept from before that come within `eps` of
 * one (normally none: they lie more than `eps` from the cutter). False when there are more than {@link MAX_HOT_POINTS}.
 */
function addNearContacts(loops: readonly Point2D[][], B: readonly Point2D[], ctx: Ctx, kept: readonly Rec[]): boolean {
  const e = ctx.eps;
  for (const h of nearContacts(loops, B, e)) {
    const key = `${h.x},${h.y}`;
    if (ctx.hotKeys.has(key)) continue;
    ctx.hotKeys.add(key);
    ctx.hot.push(h);
    for (const r of kept) {
      if (!r.stickyHot && h.x >= r.minX - e && h.x <= r.maxX + e && h.y >= r.minY - e && h.y <= r.maxY + e) {
        r.stickyHot = true;
        r.sticky = true;
      }
    }
  }
  return ctx.hot.length <= MAX_HOT_POINTS;
}

/** Proper crossing point of segments ab and cd, or null. */
function crossPoint(a: Point2D, b: Point2D, c: Point2D, d: Point2D): Point2D | null {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  if (o1 > 0 === o2 > 0 || o1 === 0 || o2 === 0) return null;
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (o3 > 0 === o4 > 0 || o3 === 0 || o4 === 0) return null;
  const t = o3 / (o3 - o4);
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/** Crossings between edges of different cutters (overlapping bridges); cutter `i` is loop `offset + i`. */
function cutterCrossings(cutters: readonly Point2D[][], offset: number): Probe[] {
  const boxes = cutters.map((c) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of c) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
  });
  const order = cutters.map((_, i) => i).sort((i, j) => boxes[i].minX - boxes[j].minX);
  const out: Probe[] = [];
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi];
    for (let oj = oi + 1; oj < order.length; oj++) {
      const j = order[oj];
      if (boxes[j].minX > boxes[i].maxX) break;
      if (boxes[j].minY > boxes[i].maxY || boxes[j].maxY < boxes[i].minY) continue;
      const A = cutters[i];
      const B = cutters[j];
      for (let a = 0; a < A.length; a++) {
        for (let b = 0; b < B.length; b++) {
          const x = crossPoint(A[a], A[(a + 1) % A.length], B[b], B[(b + 1) % B.length]);
          if (x) out.push({ p: x, a: [offset + i, a], b: [offset + j, b] });
        }
      }
    }
  }
  return out;
}

export function subtractEachLoops2D(
  loops: readonly Point2D[][],
  cutters: readonly Point2D[][],
  options: SubtractEachOptions = {},
): Point2D[][] {
  const mode = options.mode ?? 'auto';
  const stats: SubtractEachStats = options.stats ?? { path: 'plain', retracedLoops: 0 };
  stats.path = 'plain';
  stats.retracedLoops = 0;
  if (cutters.length === 0) {
    stats.reason = 'single';
    return loops.slice();
  }
  const onStep = options.onStep;
  const first = booleanLoops2D(loops, [cutters[0]], 'subtract');
  onStep?.(1, cutters.length);
  if (cutters.length === 1 || first.length === 0) {
    stats.reason = first.length === 0 ? 'empty' : 'single';
    return first;
  }
  if (mode === 'plain') {
    stats.reason = 'forced';
    return plainLoop(first, cutters, 1, onStep);
  }
  let vertexCount = 0;
  for (const l of first) vertexCount += l.length;
  if (mode === 'auto' && vertexCount * (cutters.length - 1) < LOCAL_MIN_WORK) {
    stats.reason = 'small';
    return plainLoop(first, cutters, 1, onStep);
  }
  const rest = cutters.slice(1);
  for (const c of rest) {
    // A cutter that `booleanLoops2D` would drop (non-finite or < 3 points) re-normalizes everything: plain loop.
    if (c.length < 3 || c.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
      stats.reason = 'degenerate-cutter';
      return plainLoop(first, cutters, 1, onStep);
    }
  }

  // Upper bound of every later step's snap tolerance: the region only shrinks, so its box stays inside this one.
  let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
  for (const l of [...first, ...rest]) {
    for (const p of l) {
      if (p.x < bMinX) bMinX = p.x;
      if (p.y < bMinY) bMinY = p.y;
      if (p.x > bMaxX) bMaxX = p.x;
      if (p.y > bMaxY) bMaxY = p.y;
    }
  }
  const tolMax = snapToleranceForBounds(bMinX, bMinY, bMaxX, bMaxY) * (1 + 1e-9);
  const eps = tolMax * 2;
  const probes = cutterCrossings(rest, first.length);
  const hot = hotPoints([...first, ...rest], probes, eps, MAX_HOT_POINTS);
  if (!hot) {
    stats.reason = 'near-touching';
    return plainLoop(first, cutters, 1, onStep);
  }

  stats.path = 'local';
  stats.hotPoints = hot.length;
  const hotKeys = new Set<string>();
  for (const h of hot) hotKeys.add(`${h.x},${h.y}`);
  const ctx: Ctx = { eps, hot, hotKeys };
  let S: Rec[] = first.map((l) => makeRec(l, ctx));
  // Snap tolerance of the previous step's Boolean (NaN: unknown, so the first step re-traces every sticky loop).
  let prevTol = NaN;
  for (let k = 0; k < rest.length; k++) {
    const B = rest[k];
    // `booleanLoops2D` drops operand loops with fewer than 3 points (a cleaned loop can shrink to 2).
    if (S.some((r) => r.pts.length < 3)) S = S.filter((r) => r.pts.length >= 3);
    if (S.length === 0) {
      // booleanLoops2D([], [B], 'subtract'): nothing is filled, so nothing remains.
      S = booleanLoops2D([], [B], 'subtract').map((l) => makeRec(l, ctx));
      prevTol = NaN;
      if (S.length === 0) break;
      continue;
    }
    const step = localStep(S, B, ctx, stats, prevTol);
    let ok = step.ok;
    if (step.next) S = step.next;
    else {
      // The full Boolean takes its tolerance from the same box (every loop of S and B), so `step.tol` is its too.
      const full = booleanLoops2D(S.map((r) => r.pts), [B], 'subtract');
      ok = addNearContacts(full, B, ctx, []);
      S = full.map((l) => makeRec(l, ctx));
    }
    prevTol = step.tol;
    onStep?.(k + 2, cutters.length);
    if (S.length === 0) break;
    // Too many near contacts: degenerate input. The plain loop does the rest, from the same state.
    if (!ok) {
      stats.path = 'plain';
      stats.reason = 'near-touching';
      return plainLoop(S.map((r) => r.pts), cutters, k + 2, onStep);
    }
  }
  return S.map((r) => r.pts);
}

/**
 * One cutter, replayed on the loops it touches; `next` is null if the trace order is not the expected one. `tol` is
 * the step's snap tolerance. A loop sticky only by its own features is re-traced far from the cutter just when `tol`
 * differs from `prevTol`: every loop in S came out of (or was carried over from) a Boolean at `prevTol`, and at that
 * same tolerance its near-threshold features snap, split and clean exactly as they did then.
 */
function localStep(
  S: Rec[],
  B: readonly Point2D[],
  ctx: Ctx,
  stats: SubtractEachStats,
  prevTol: number,
): { next: Rec[] | null; tol: number; ok: boolean } {
  const eps = ctx.eps;
  {
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    for (const p of B) {
      if (p.x < cMinX) cMinX = p.x;
      if (p.y < cMinY) cMinY = p.y;
      if (p.x > cMaxX) cMaxX = p.x;
      if (p.y > cMaxY) cMaxY = p.y;
    }
    let minX = cMinX, minY = cMinY, maxX = cMaxX, maxY = cMaxY;
    for (const r of S) {
      if (r.minX < minX) minX = r.minX;
      if (r.minY < minY) minY = r.minY;
      if (r.maxX > maxX) maxX = r.maxX;
      if (r.maxY > maxY) maxY = r.maxY;
    }
    const tol = snapToleranceForBounds(minX, minY, maxX, maxY);

    const take = new Uint8Array(S.length);
    const far: Rec[] = [];
    for (let i = 0; i < S.length; i++) {
      const r = S[i];
      if (!(r.minX > cMaxX + eps || r.maxX < cMinX - eps || r.minY > cMaxY + eps || r.maxY < cMinY - eps)) {
        take[i] = 1;
      } else if (r.stickyHot || (r.sticky && tol !== prevTol)) {
        take[i] = 1;
        far.push(r);
      }
    }
    // A re-traced loop's edges get their side (fill parity) from every loop enclosing them. Loops near the cutter
    // bring their enclosers along by themselves (an encloser's box holds theirs); a sticky loop far from the cutter
    // must take every loop whose box holds its own, or a hole re-traced alone would come back as an outer.
    if (far.length > 0) {
      for (let i = 0; i < S.length; i++) {
        if (take[i]) continue;
        const m = S[i];
        for (const r of far) {
          if (m.minX <= r.minX && m.minY <= r.minY && m.maxX >= r.maxX && m.maxY >= r.maxY) {
            take[i] = 1;
            break;
          }
        }
      }
    }
    const inc: number[] = [];
    for (let i = 0; i < S.length; i++) if (take[i]) inc.push(i);
    stats.retracedLoops += inc.length;
    const traced =
      inc.length > 0
        ? booleanLoopsTraced2D(inc.map((i) => S[i].pts), [B as Point2D[]], 'subtract', tol)
        : { loops: [] as Point2D[][], src: [] as number[] };

    // Traced order of the whole Boolean: untouched loops at their input index, re-traced loops at the input index
    // of the loop their path started on (the cutter's own edges come after every input loop).
    interface Raw {
      pts: Point2D[];
      rec: Rec | null;
      area: number;
      perim: number;
    }
    const raw: Raw[] = [];
    let ti = 0;
    let ii = 0;
    const keyOf = (t: number) => (traced.src[t] < inc.length ? inc[traced.src[t]] : S.length);
    for (let i = 0; i <= S.length; i++) {
      while (ti < traced.loops.length && keyOf(ti) === i) {
        const pts = traced.loops[ti++];
        raw.push({ pts, rec: null, area: booleanLocalSignedArea(pts), perim: booleanLoopPerimeter(pts) });
      }
      if (i === S.length) break;
      if (ii < inc.length && inc[ii] === i) {
        ii++;
        continue;
      }
      const r = S[i];
      raw.push({ pts: r.pts, rec: r, area: r.area, perim: r.perim });
    }
    // Trace sources out of order (never expected): let the caller run this step in full.
    if (ti !== traced.loops.length) return { next: null, tol, ok: true };

    // `orderBooleanLoops`, replayed.
    interface Outer {
      raw: Raw;
      area: number;
      holes: Raw[];
      rec: Rec;
    }
    const outers: Outer[] = [];
    const holes: Raw[] = [];
    for (const rw of raw) {
      if (Math.abs(rw.area) <= tol * rw.perim) continue;
      if (rw.area > 0) outers.push({ raw: rw, area: rw.area, holes: [], rec: rw.rec ?? makeRec(rw.pts, null) });
      else holes.push(rw);
    }
    outers.sort((p, q) => q.area - p.area);
    for (const h of holes) {
      const mid = { x: (h.pts[0].x + h.pts[1].x) * 0.5, y: (h.pts[0].y + h.pts[1].y) * 0.5 };
      for (let i = outers.length - 1; i >= 0; i--) {
        if (i === 0) {
          outers[0].holes.push(h);
          break;
        }
        const o = outers[i];
        let inside: boolean;
        if (o.raw.rec && h.rec) {
          const memo = (o.rec.pip ??= new Map<Rec, boolean>());
          const hit = memo.get(h.rec);
          if (hit === undefined) {
            inside = pipRec(mid, o.rec);
            memo.set(h.rec, inside);
          } else inside = hit;
        } else inside = pipRec(mid, o.rec);
        if (inside) {
          o.holes.push(h);
          break;
        }
      }
    }
    // Clean the re-traced loops first: their near contacts at this cutter must be hot points before their records exist.
    const order: Raw[] = [];
    for (const o of outers) {
      order.push(o.raw);
      for (const h of o.holes) order.push(h);
    }
    const cleaned = order.map((rw) => (rw.rec ? null : booleanRemoveCollinear(rw.pts, tol).map((p) => ({ x: p.x, y: p.y }))));
    const ok = addNearContacts(
      cleaned.filter((c): c is Point2D[] => c !== null),
      B,
      ctx,
      order.flatMap((rw) => (rw.rec ? [rw.rec] : [])),
    );
    const next: Rec[] = order.map((rw, i) => rw.rec ?? makeRec(cleaned[i] as Point2D[], ctx));
    return { next, tol, ok };
  }
}
