/**
 * Exact spatial index over the edges of a set of closed loops, for the AI → Laser stencil-bridge stage (F-031).
 *
 * Every query returns the same answer as the plain "test every edge of every loop" code it replaces. The grid only
 * skips edges and loops that provably cannot change the answer:
 * - a strict segment crossing (`segIntersectPoint` ≠ null) needs a common point, which lies in an edge's bounding
 *   box and in a grid cell the query segment passes through;
 * - `pointInPolygon` is false outside the loop's y-range, and well outside its x-range when no edge is flat enough
 *   for the polygon test's 1e-18 guard to move a crossing;
 * - an accepted ray hit at distance t lies within t of the ray origin and on the (1e-6-extended) edge.
 */
import { pointInPolygon, type Point2D } from '@geom/index';

type SegCross = (a: Point2D, b: Point2D, c: Point2D, d: Point2D) => Point2D | null;

interface LoopBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Smallest non-zero |Δy| of any edge (see `pointInLoop`). */
  minDy: number;
}

/** Edges whose bounding box covers more cells than this are kept in a short list checked by every query. */
const MAX_CELLS_PER_EDGE = 256;

export class LoopEdgeGrid {
  readonly loops: readonly (readonly Point2D[])[];
  readonly boxes: readonly LoopBox[];
  private readonly cs: number;
  private readonly ox: number;
  private readonly oy: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly cells = new Map<number, number[]>();
  private readonly large: number[] = [];
  /** Flat edge id → loop index, and each loop's first flat id. */
  private readonly loopOf: Int32Array;
  private readonly firstEdge: Int32Array;
  private readonly stamp: Uint32Array;
  private stampNow = 0;
  /** Longest edge stored in the grid cells (not in `large`), for the ray-query margin. */
  private maxCellEdge = 0;

  constructor(loops: readonly (readonly Point2D[])[]) {
    this.loops = loops;
    let edgeCount = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let lenSum = 0;
    const boxes: LoopBox[] = [];
    for (const l of loops) {
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      let minDy = Infinity;
      const n = l.length;
      for (let i = 0; i < n; i++) {
        const p = l[i];
        const q = l[(i + 1) % n];
        if (p.x < bx0) bx0 = p.x;
        if (p.y < by0) by0 = p.y;
        if (p.x > bx1) bx1 = p.x;
        if (p.y > by1) by1 = p.y;
        const dy = Math.abs(q.y - p.y);
        if (dy > 0 && dy < minDy) minDy = dy;
        lenSum += Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
      }
      edgeCount += n;
      boxes.push({ minX: bx0, minY: by0, maxX: bx1, maxY: by1, minDy });
      if (bx0 < minX) minX = bx0;
      if (by0 < minY) minY = by0;
      if (bx1 > maxX) maxX = bx1;
      if (by1 > maxY) maxY = by1;
    }
    this.boxes = boxes;
    this.loopOf = new Int32Array(edgeCount);
    this.firstEdge = new Int32Array(loops.length + 1);
    this.stamp = new Uint32Array(edgeCount);
    if (edgeCount === 0 || !Number.isFinite(minX)) {
      this.cs = 1;
      this.ox = 0;
      this.oy = 0;
      this.cols = 1;
      this.rows = 1;
      return;
    }
    const span = Math.max(maxX - minX, maxY - minY, 1e-9);
    this.cs = Math.max(span / 512, (lenSum / edgeCount) * 8, 1e-9);
    this.ox = minX;
    this.oy = minY;
    this.cols = Math.floor((maxX - minX) / this.cs) + 1;
    this.rows = Math.floor((maxY - minY) / this.cs) + 1;
    const m = this.cs * 1e-6;
    let flat = 0;
    for (let li = 0; li < loops.length; li++) {
      const l = loops[li];
      const n = l.length;
      this.firstEdge[li] = flat;
      for (let i = 0; i < n; i++, flat++) {
        this.loopOf[flat] = li;
        const p = l[i];
        const q = l[(i + 1) % n];
        const x0 = this.cx(Math.min(p.x, q.x) - m), x1 = this.cx(Math.max(p.x, q.x) + m);
        const y0 = this.cy(Math.min(p.y, q.y) - m), y1 = this.cy(Math.max(p.y, q.y) + m);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS_PER_EDGE) {
          this.large.push(flat);
          continue;
        }
        const len = Math.hypot(q.x - p.x, q.y - p.y);
        if (len > this.maxCellEdge) this.maxCellEdge = len;
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            const key = this.key(x, y);
            const arr = this.cells.get(key);
            if (arr) arr.push(flat);
            else this.cells.set(key, [flat]);
          }
        }
      }
    }
    this.firstEdge[loops.length] = flat;
  }

  private cx(x: number): number {
    return Math.floor((x - this.ox) / this.cs);
  }

  private cy(y: number): number {
    return Math.floor((y - this.oy) / this.cs);
  }

  /** Cells outside the occupied range are clamped to one border ring (they hold nothing beyond it). */
  private key(x: number, y: number): number {
    const xx = x < -1 ? -1 : x > this.cols ? this.cols : x;
    const yy = y < -1 ? -1 : y > this.rows ? this.rows : y;
    return (yy + 1) * (this.cols + 2) + xx + 1;
  }

  private nextStamp(): number {
    this.stampNow++;
    if (this.stampNow === 0xffffffff) {
      this.stamp.fill(0);
      this.stampNow = 1;
    }
    return this.stampNow;
  }

  private edgePts(flat: number): [Point2D, Point2D] {
    const li = this.loopOf[flat];
    const l = this.loops[li];
    const i = flat - this.firstEdge[li];
    return [l[i], l[(i + 1) % l.length]];
  }

  /**
   * `pointInPolygon(p, loops[li])`, answered without the loop scan where it is provably false: outside the y-range
   * (no edge straddles), or more than 0.2 % of the width outside the x-range when every edge has |Δy| ≥ 1e-15 (then
   * the 1e-18 guard moves a crossing by at most 0.1 % of that edge's x-extent).
   */
  pointInLoop(p: Point2D, li: number): boolean {
    const b = this.boxes[li];
    if (p.y >= b.maxY || p.y < b.minY) return false;
    if (b.minDy >= 1e-15) {
      const m = (b.maxX - b.minX) * 0.002 + 1e-12;
      if (p.x > b.maxX + m || p.x < b.minX - m) return false;
    }
    return pointInPolygon(p, this.loops[li]);
  }

  /** Same as `loops.some((l, i) => i !== skip && l.length >= 3 && pointInPolygon(p, l))`. */
  pointInAnyLoop(p: Point2D, skip = -1): boolean {
    for (let li = 0; li < this.loops.length; li++) {
      if (li === skip || this.loops[li].length < 3) continue;
      if (this.pointInLoop(p, li)) return true;
    }
    return false;
  }

  /** Same as the even-odd parity of `pointInPolygon(p, l)` over every loop with at least 3 points. */
  insideEvenOdd(p: Point2D): boolean {
    let inside = false;
    for (let li = 0; li < this.loops.length; li++) {
      if (this.loops[li].length >= 3 && this.pointInLoop(p, li)) inside = !inside;
    }
    return inside;
  }

  /**
   * Same as testing `cross(p0, p1, edge)` for every edge of every loop except `skip` and loops with fewer than 3
   * points, returning true on the first hit. Walks the cells along p0 → p1 (samples ≤ cs/2 apart, each with its
   * 3 × 3 block: every point of the segment is within cs/4 of a sample, so its cell is in that block).
   */
  segmentCrossesAny(p0: Point2D, p1: Point2D, cross: SegCross, skip = -1, skip2 = -1): boolean {
    const st = this.nextStamp();
    const test = (flat: number): boolean => {
      if (this.stamp[flat] === st) return false;
      this.stamp[flat] = st;
      const li = this.loopOf[flat];
      if (li === skip || li === skip2 || this.loops[li].length < 3) return false;
      const [a, b] = this.edgePts(flat);
      return cross(p0, p1, a, b) !== null;
    };
    for (const flat of this.large) if (test(flat)) return true;
    const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const steps = Math.max(1, Math.ceil(len / (this.cs * 0.5)));
    let lastKey = NaN;
    const seen = new Set<number>();
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const x = this.cx(p0.x + (p1.x - p0.x) * t);
      const y = this.cy(p0.y + (p1.y - p0.y) * t);
      const centre = this.key(x, y);
      if (centre === lastKey) continue;
      lastKey = centre;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const key = this.key(x + dx, y + dy);
          if (seen.has(key)) continue;
          seen.add(key);
          const arr = this.cells.get(key);
          if (arr) for (const flat of arr) if (test(flat)) return true;
        }
      }
    }
    return false;
  }

  /**
   * Same as `rayFirstHitDist(origin, dir, loops, minT)` (unit `dir`): the smallest accepted hit distance over every
   * edge. Scans the cells around the ray segment [origin, origin + r·dir] for growing r; an accepted hit at t ≤ r
   * lies on that segment and on its (1e-6-extended) edge, so once the best hit is ≤ r no unscanned edge can beat it.
   * One extra cell of margin on every side covers grazing (near-parallel) hits, whose computed t is least precise.
   */
  rayFirstHit(origin: Point2D, dir: Point2D, minT: number): number {
    return this.rayScan(origin, dir, minT);
  }

  /** Loop index of the edge hit by the last `rayFirstHitLoop` call (-1 = no hit). */
  hitLoop = -1;

  /**
   * `rayFirstHit`, and the index of the loop whose edge gives that first hit in `hitLoop` (-1 when nothing is hit).
   * On equal distances the edge tested first wins, as in `rayFirstHit`.
   */
  rayFirstHitLoop(origin: Point2D, dir: Point2D, minT: number): number {
    return this.rayScan(origin, dir, minT);
  }

  private done(bestT: number, bestFlat: number): number {
    this.hitLoop = bestFlat >= 0 ? this.loopOf[bestFlat] : -1;
    return bestT;
  }

  private rayScan(origin: Point2D, dir: Point2D, minT: number): number {
    let bestT = Infinity;
    let bestLoop = -1;
    const test = (flat: number): void => {
      const [c, d] = this.edgePts(flat);
      const ex = d.x - c.x;
      const ey = d.y - c.y;
      const denom = dir.x * ey - dir.y * ex;
      if (Math.abs(denom) < 1e-11) return;
      const t = ((c.x - origin.x) * ey - (c.y - origin.y) * ex) / denom;
      const u = ((c.x - origin.x) * dir.y - (c.y - origin.y) * dir.x) / denom;
      if (t > minT && u >= -1e-6 && u <= 1 + 1e-6 && t < bestT) {
        bestT = t;
        bestLoop = flat;
      }
    };
    for (const flat of this.large) test(flat);
    // Ray parameter at which it leaves the grid (padded by one cell): beyond it no cell edge can be hit.
    const gx0 = this.ox - this.cs, gx1 = this.ox + (this.cols + 1) * this.cs;
    const gy0 = this.oy - this.cs, gy1 = this.oy + (this.rows + 1) * this.cs;
    const exitT = (o: number, d: number, lo: number, hi: number): number => {
      if (d > 0) return (hi - o) / d;
      if (d < 0) return (lo - o) / d;
      return o >= lo && o <= hi ? Infinity : -Infinity;
    };
    const tExit = Math.min(exitT(origin.x, dir.x, gx0, gx1), exitT(origin.y, dir.y, gy0, gy1));
    if (!(tExit >= 0)) return this.done(bestT, bestLoop);
    let r = this.cs * 2;
    let x0 = 0, x1 = -1, y0 = 0, y1 = -1;
    const st = this.nextStamp();
    for (;;) {
      const pad = r * 1e-9 + this.cs + this.maxCellEdge * 2e-6;
      const endX = origin.x + dir.x * r;
      const endY = origin.y + dir.y * r;
      const cx0 = Math.max(-1, this.cx(Math.min(origin.x, endX) - pad));
      const cx1 = Math.min(this.cols, this.cx(Math.max(origin.x, endX) + pad));
      const cy0 = Math.max(-1, this.cy(Math.min(origin.y, endY) - pad));
      const cy1 = Math.min(this.rows, this.cy(Math.max(origin.y, endY) + pad));
      for (let x = cx0; x <= cx1; x++) {
        for (let y = cy0; y <= cy1; y++) {
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) continue; // already scanned (the boxes only grow)
          const arr = this.cells.get(this.key(x, y));
          if (!arr) continue;
          for (const flat of arr) {
            if (this.stamp[flat] === st) continue;
            this.stamp[flat] = st;
            test(flat);
          }
        }
      }
      x0 = cx0;
      x1 = cx1;
      y0 = cy0;
      y1 = cy1;
      if (bestT <= r) return this.done(bestT, bestLoop);
      if (r >= tExit) return this.done(bestT, bestLoop);
      r *= 2;
    }
  }
}
