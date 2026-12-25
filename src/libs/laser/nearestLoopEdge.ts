/**
 * Exact nearest-edge search on one closed loop, for the AI → Laser stencil-bridge spans (bank-f-002-04).
 *
 * `findBestBridgeSpans` looks, for every bridge anchor on an island, for the nearest edge of the enclosing hole that
 * passes its filters. The plain code tests every hole edge in order and keeps an edge only when it is strictly nearer
 * than the best so far, so it returns the accepted edge with the smallest distance and, among equal distances, the
 * one with the lowest index. On a hole outline with 100 000 points and 60–90 islands that scan took minutes.
 *
 * `nearest()` returns exactly that edge, with the same distance and closest point (computed by the same function),
 * from a uniform grid: cells are visited in rings around the query point, and the search stops only when every edge
 * not yet tested is provably farther away than the best accepted one (its bounding box lies outside the square of
 * rings already visited). Ties are broken by the lowest edge index, as in the plain scan.
 */
import type { Point2D } from '@geom/index';

export interface SegDist {
  d: number;
  closest: Point2D;
}

/** Edges whose bounding box covers more cells than this are kept in a short list checked by every query. */
const MAX_CELLS_PER_EDGE = 256;

export class NearestLoopEdge {
  private readonly pts: readonly Point2D[];
  private readonly n: number;
  private readonly ox: number;
  private readonly oy: number;
  private readonly cs: number;
  private readonly cols: number;
  private readonly rows: number;
  /** Cell → edge indices (ascending). */
  private readonly cells: Int32Array[];
  private readonly large: number[] = [];
  private readonly stamp: Uint32Array;
  private stampNow = 0;

  constructor(loop: readonly Point2D[]) {
    this.pts = loop;
    const n = loop.length;
    this.n = n;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of loop) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(minX)) {
      minX = minY = 0;
      maxX = maxY = 1;
    }
    const w = Math.max(maxX - minX, 1e-9);
    const h = Math.max(maxY - minY, 1e-9);
    // About two edges per cell on average.
    const target = Math.max(1, Math.min(1 << 20, Math.ceil(n / 2)));
    let cs = Math.sqrt((w * h) / target);
    if (!(cs > 0) || !Number.isFinite(cs)) cs = Math.max(w, h);
    cs = Math.max(cs, Math.max(w, h) / 4096);
    this.cs = cs;
    this.ox = minX;
    this.oy = minY;
    this.cols = Math.max(1, Math.floor(w / cs) + 1);
    this.rows = Math.max(1, Math.floor(h / cs) + 1);
    const lists: number[][] = new Array(this.cols * this.rows);
    for (let e = 0; e < n; e++) {
      const a = loop[e];
      const b = loop[(e + 1) % n];
      const c0 = this.col(Math.min(a.x, b.x));
      const c1 = this.col(Math.max(a.x, b.x));
      const r0 = this.row(Math.min(a.y, b.y));
      const r1 = this.row(Math.max(a.y, b.y));
      if ((c1 - c0 + 1) * (r1 - r0 + 1) > MAX_CELLS_PER_EDGE) {
        this.large.push(e);
        continue;
      }
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const k = r * this.cols + c;
          (lists[k] ??= []).push(e);
        }
      }
    }
    this.cells = new Array(lists.length);
    const empty = new Int32Array(0);
    for (let k = 0; k < lists.length; k++) this.cells[k] = lists[k] ? Int32Array.from(lists[k]) : empty;
    this.stamp = new Uint32Array(n);
  }

  private col(x: number): number {
    const c = Math.floor((x - this.ox) / this.cs);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  private row(y: number): number {
    const r = Math.floor((y - this.oy) / this.cs);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  /**
   * The edge `h` (from `pts[h]` to `pts[(h + 1) % n]`) with the smallest `dist(p, edge).d` among the edges with
   * `d > minD` that `accept` takes, lowest `h` on ties; null when there is none. `dist` and `accept` must be pure.
   */
  nearest(
    p: Point2D,
    minD: number,
    dist: (p: Point2D, a: Point2D, b: Point2D) => SegDist,
    accept: (res: SegDist) => boolean,
  ): { h: number; res: SegDist } | null {
    const pts = this.pts;
    const n = this.n;
    if (n === 0) return null;
    if (++this.stampNow === 0xffffffff) {
      this.stamp.fill(0);
      this.stampNow = 1;
    }
    const now = this.stampNow;
    let bestD = Infinity;
    let bestH = -1;
    let bestRes: SegDist | null = null;
    const test = (e: number): void => {
      if (this.stamp[e] === now) return;
      this.stamp[e] = now;
      const res = dist(p, pts[e], pts[(e + 1) % n]);
      if (res.d <= minD) return;
      if (res.d > bestD || (res.d === bestD && e > bestH)) return;
      if (!accept(res)) return;
      bestD = res.d;
      bestH = e;
      bestRes = res;
    };
    for (const e of this.large) test(e);
    const pc = this.col(p.x);
    const pr = this.row(p.y);
    const maxRing = Math.max(pc, this.cols - 1 - pc, pr, this.rows - 1 - pr);
    // Cell boundaries are computed, so allow a little slack before trusting the bound.
    const slack = this.cs * 1e-9 + 1e-12;
    for (let ring = 0; ring <= maxRing; ring++) {
      const r0 = pr - ring, r1 = pr + ring, c0 = pc - ring, c1 = pc + ring;
      for (let r = Math.max(0, r0); r <= Math.min(this.rows - 1, r1); r++) {
        const edgeRow = r === r0 || r === r1;
        for (let c = Math.max(0, c0); c <= Math.min(this.cols - 1, c1); c++) {
          if (!edgeRow && c !== c0 && c !== c1) continue;
          const list = this.cells[r * this.cols + c];
          for (let i = 0; i < list.length; i++) test(list[i]);
        }
      }
      if (bestH >= 0) {
        // Every edge not yet tested lies wholly outside the square of the cells within `ring`: its distance is at
        // least the distance from p to that square's border (0 when p lies outside the square).
        const x0 = c0 <= 0 ? -Infinity : this.ox + c0 * this.cs;
        const x1 = c1 >= this.cols - 1 ? Infinity : this.ox + (c1 + 1) * this.cs;
        const y0 = r0 <= 0 ? -Infinity : this.oy + r0 * this.cs;
        const y1 = r1 >= this.rows - 1 ? Infinity : this.oy + (r1 + 1) * this.cs;
        const bound = Math.min(p.x - x0, x1 - p.x, p.y - y0, y1 - p.y) - slack;
        if (bestD < bound) break;
      }
    }
    return bestRes ? { h: bestH, res: bestRes } : null;
  }
}

/**
 * `pointInPolygon(p, poly)` (crossing parity with the same formula and 1e-18 guard) answered from horizontal bands:
 * only edges whose y-range holds `p.y` can count as a crossing, and parity does not depend on the order of the edges,
 * so the answer is identical to the full scan. For many tests against one large island outline.
 */
export class PolygonBands {
  private readonly poly: readonly Point2D[];
  private readonly oy: number;
  private readonly bh: number;
  private readonly bands: Int32Array[];
  private readonly wide: number[] = [];

  constructor(poly: readonly Point2D[]) {
    this.poly = poly;
    const n = poly.length;
    let minY = Infinity, maxY = -Infinity;
    for (const p of poly) {
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(minY)) minY = maxY = 0;
    const count = Math.max(1, Math.min(4096, Math.ceil(n / 4)));
    this.oy = minY;
    this.bh = Math.max((maxY - minY) / count, 1e-12);
    const lists: number[][] = Array.from({ length: count }, () => []);
    // Edge i runs from poly[i - 1] (j) to poly[i], as in pointInPolygon.
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const y0 = Math.min(poly[i].y, poly[j].y);
      const y1 = Math.max(poly[i].y, poly[j].y);
      const b0 = this.band(y0, count);
      const b1 = this.band(y1, count);
      if (b1 - b0 + 1 > 256) {
        this.wide.push(i);
        continue;
      }
      for (let b = b0; b <= b1; b++) lists[b].push(i);
    }
    this.bands = lists.map((l) => Int32Array.from(l));
  }

  private band(y: number, count = this.bands.length): number {
    const b = Math.floor((y - this.oy) / this.bh);
    return b < 0 ? 0 : b >= count ? count - 1 : b;
  }

  contains(p: Point2D): boolean {
    const poly = this.poly;
    const n = poly.length;
    let inside = false;
    const cross = (i: number): void => {
      const j = i === 0 ? n - 1 : i - 1;
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-18) + xi) inside = !inside;
    };
    for (const i of this.wide) cross(i);
    // An edge that straddles p.y has min(y) <= p.y < max(y). `band` is monotone in y (rounded subtraction, division
    // by a positive number and floor all are), so band(min y) <= band(p.y) <= band(max y): the edge is in p.y's band.
    const list = this.bands[this.band(p.y)];
    for (let k = 0; k < list.length; k++) cross(list[k]);
    return inside;
  }
}
