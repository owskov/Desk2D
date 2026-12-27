import { Point2D } from './types';
import { pointInPolygon, polygonSignedArea } from './curves';
import { exactLoopSignedArea, type ExactLoopArea } from './exactMeasure';

/**
 * 2D polygon Boolean operations for REGION (UNION / SUBTRACT / INTERSECT).
 *
 * Operands are sets of closed loops with EVEN-ODD fill (matching `RegionEntity.loops`), so loop
 * orientation is irrelevant on input and holes are simply nested loops.
 *
 * Results are simple loops with the material on the left: outer loops CCW, hole loops CW. Outer
 * loops come largest first and each one is directly followed by its own holes.
 *
 * Method: every edge of A and B is split into one shared planar arrangement whose vertices are
 * snapped to common ids. Each unique arrangement edge then knows, for A and for B, whether the
 * areas to its left and right are filled. Edges where the Boolean result differs between the two
 * sides form the result boundary. Shared collinear edges need no special case, and no
 * epsilon-offset sampling is used.
 */
export type BooleanOp = 'union' | 'subtract' | 'intersect';

/**
 * Undirected arrangement edge between vertex ids; inA/inB hold even-odd multiplicity. `src` is the index of the
 * operand loop the edge came from (A loops first, then B loops), used only to report which loop each result loop
 * was traced from.
 */
interface ArrEdge {
  u: number;
  v: number;
  inA: boolean;
  inB: boolean;
  src: number;
  /** Optional source curve ID (-1 = straight segment, >= 0 = curve index in caller's curve table). */
  curve: number;
}

/**
 * Vertex pool that snaps points closer than `tol` onto one shared id. Grid cells are keyed by two nested numeric
 * maps (column, then row): the same cells and the same scan order as a `"x,y"` string key, without building a string
 * per lookup.
 */
class VertexPool {
  readonly pts: Point2D[] = [];
  private readonly grid = new Map<number, Map<number, number[]>>();
  private readonly tol: number;

  constructor(tol: number) {
    this.tol = tol;
  }

  id(p: Point2D): number {
    const cx = Math.floor(p.x / this.tol);
    const cy = Math.floor(p.y / this.tol);
    let best = -1;
    let bestD = this.tol;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      const col = this.grid.get(ix);
      if (!col) continue;
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        const cell = col.get(iy);
        if (!cell) continue;
        for (const i of cell) {
          const d = Math.hypot(this.pts[i].x - p.x, this.pts[i].y - p.y);
          if (d <= bestD) {
            best = i;
            bestD = d;
          }
        }
      }
    }
    if (best >= 0) return best;
    const id = this.pts.length;
    this.pts.push({ x: p.x, y: p.y });
    let col = this.grid.get(cx);
    if (!col) {
      col = new Map<number, number[]>();
      this.grid.set(cx, col);
    }
    const cell = col.get(cy);
    if (cell) cell.push(id);
    else col.set(cy, [id]);
    return id;
  }
}

function orient(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function finiteLoops(loops: readonly Point2D[][]): Point2D[][] {
  return loops
    .map((l) => l.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))
    .filter((l) => l.length >= 3);
}

/** Absolute snapping tolerance scaled to the extents (and double precision) of the operands. */
function snapTolerance(loops: readonly Point2D[][]): number {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of loops) {
    for (const p of l) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  return snapToleranceForBounds(minX, minY, maxX, maxY);
}

/** @internal `snapTolerance` from the operands' exact bounding box (min/max of every coordinate). */
export function snapToleranceForBounds(minX: number, minY: number, maxX: number, maxY: number): number {
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const maxAbs = Math.max(Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY));
  return Math.max(diag * 1e-9, maxAbs * 4e-15, 1e-300);
}

/** Largest id bound for which `u * bound + v` stays an exact integer key (bound² < 2⁵³). */
const MAX_NUMERIC_EDGE_KEY_BOUND = 90_000_000;

/**
 * Collapse duplicate edges; an edge used an even number of times by an operand cancels out. `idBound` is greater
 * than every vertex id, so `u * idBound + v` is a collision-free key (a Map keeps the same first-insertion order as
 * a `"u,v"` string key).
 */
function dedupeEdges(edges: readonly ArrEdge[], idBound: number): ArrEdge[] {
  if (idBound > MAX_NUMERIC_EDGE_KEY_BOUND) return dedupeEdgesByString(edges);
  const map = new Map<number, ArrEdge>();
  for (const e of edges) {
    if (e.u === e.v) continue;
    const u = Math.min(e.u, e.v);
    const v = Math.max(e.u, e.v);
    const key = u * idBound + v;
    const old = map.get(key);
    if (old) {
      old.inA = old.inA !== e.inA;
      old.inB = old.inB !== e.inB;
    } else {
      map.set(key, { u, v, inA: e.inA, inB: e.inB, src: e.src, curve: e.curve });
    }
  }
  return [...map.values()].filter((e) => e.inA || e.inB);
}

function dedupeEdgesByString(edges: readonly ArrEdge[]): ArrEdge[] {
  const map = new Map<string, ArrEdge>();
  for (const e of edges) {
    if (e.u === e.v) continue;
    const u = Math.min(e.u, e.v);
    const v = Math.max(e.u, e.v);
    const key = `${u},${v}`;
    const old = map.get(key);
    if (old) {
      old.inA = old.inA !== e.inA;
      old.inB = old.inB !== e.inB;
    } else {
      map.set(key, { u, v, inA: e.inA, inB: e.inB, src: e.src, curve: e.curve });
    }
  }
  return [...map.values()].filter((e) => e.inA || e.inB);
}

/** One splitting pass. Returns the new edge list, or null if the edges are already planar. */
function splitPass(edges: readonly ArrEdge[], pool: VertexPool, tol: number): ArrEdge[] | null {
  const pts = pool.pts;
  const n = edges.length;
  const minX = new Float64Array(n);
  const maxX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[edges[i].u];
    const b = pts[edges[i].v];
    minX[i] = Math.min(a.x, b.x) - tol;
    maxX[i] = Math.max(a.x, b.x) + tol;
    minY[i] = Math.min(a.y, b.y) - tol;
    maxY[i] = Math.max(a.y, b.y) + tol;
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => minX[i] - minX[j]);
  const splits: Array<Set<number> | undefined> = new Array(n);
  let any = false;

  const addSplit = (ei: number, vid: number): void => {
    const e = edges[ei];
    if (vid === e.u || vid === e.v) return;
    (splits[ei] ??= new Set<number>()).add(vid);
    any = true;
  };
  /** True when vertex `vid` lies on edge `ei` (splitting it there if it is an interior vertex). */
  const touch = (ei: number, vid: number): boolean => {
    const e = edges[ei];
    if (vid === e.u || vid === e.v) return true;
    const a = pts[e.u];
    const b = pts[e.v];
    const p = pts[vid];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy);
    if (!(t > 0 && t < 1)) return false;
    if (Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) > tol) return false;
    addSplit(ei, vid);
    return true;
  };

  for (let oi = 0; oi < n; oi++) {
    const i = order[oi];
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj];
      if (minX[j] > maxX[i]) break;
      if (minY[j] > maxY[i] || maxY[j] < minY[i]) continue;
      const ei = edges[i];
      const ej = edges[j];
      const t1 = touch(i, ej.u);
      const t2 = touch(i, ej.v);
      const t3 = touch(j, ei.u);
      const t4 = touch(j, ei.v);
      if (t1 || t2 || t3 || t4) continue;
      const a = pts[ei.u], b = pts[ei.v], c = pts[ej.u], d = pts[ej.v];
      // Endpoint contacts were handled above. Collinear extensions of two
      // disjoint pieces of the same cutter can round to opposite sides of
      // zero. Splitting beyond an endpoint then alternately cancels and
      // restores the short edge between them, leaving an open boundary.
      const oc = orient(a, b, c);
      const od = orient(a, b, d);
      if (oc === 0 || od === 0 || oc > 0 === od > 0) continue;
      const oa = orient(c, d, a);
      const ob = orient(c, d, b);
      if (oa === 0 || ob === 0 || oa > 0 === ob > 0) continue;
      if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
          Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue;
      const t = oa / (oa - ob);
      const vid = pool.id({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      addSplit(i, vid);
      addSplit(j, vid);
    }
  }
  if (!any) return null;

  const out: ArrEdge[] = [];
  for (let i = 0; i < n; i++) {
    const e = edges[i];
    const s = splits[i];
    if (!s) {
      out.push(e);
      continue;
    }
    const a = pts[e.u];
    const dx = pts[e.v].x - a.x;
    const dy = pts[e.v].y - a.y;
    const param = (id: number): number => (pts[id].x - a.x) * dx + (pts[id].y - a.y) * dy;
    const chain = [e.u, ...[...s].sort((p, q) => param(p) - param(q)), e.v];
    for (let k = 1; k < chain.length; k++) {
      out.push({ u: chain[k - 1], v: chain[k], inA: e.inA, inB: e.inB, src: e.src, curve: e.curve });
    }
  }
  return dedupeEdges(out, pts.length);
}

function buildArrangement(
  loopsA: readonly Point2D[][],
  loopsB: readonly Point2D[][],
  pool: VertexPool,
  tol: number,
  edgeCurvesA?: readonly (readonly number[] | undefined)[],
  edgeCurvesB?: readonly (readonly number[] | undefined)[],
): ArrEdge[] {
  const raw: ArrEdge[] = [];
  let src = 0;
  const addLoops = (loops: readonly Point2D[][], inA: boolean, loopCurves?: readonly (readonly number[] | undefined)[]): void => {
    for (let li = 0; li < loops.length; li++) {
      const loop = loops[li];
      const cArr = loopCurves?.[li];
      const ids = loop.map((p) => pool.id(p));
      for (let i = 0; i < ids.length; i++) {
        const curve = cArr && i < cArr.length ? cArr[i] : -1;
        raw.push({ u: ids[i], v: ids[(i + 1) % ids.length], inA, inB: !inA, src, curve });
      }
      src++;
    }
  };
  addLoops(loopsA, true, edgeCurvesA);
  addLoops(loopsB, false, edgeCurvesB);

  let edges = dedupeEdges(raw, pool.pts.length);
  // Snapping can nudge edges by up to `tol`, so repeat until planar (normally 2 passes).
  for (let pass = 0; pass < 12; pass++) {
    const next = splitPass(edges, pool, tol);
    if (!next) break;
    edges = next;
  }
  return edges;
}

const BAND_COUNT_CAP = 16384;

/** Band index answering "which edges span coordinate c along one axis" for ray casting. */
class BandIndex {
  private readonly bands: number[][];
  private readonly lo: number;
  private readonly inv: number;

  constructor(edges: readonly ArrEdge[], coord: (vid: number) => number) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const e of edges) {
      lo = Math.min(lo, coord(e.u), coord(e.v));
      hi = Math.max(hi, coord(e.u), coord(e.v));
    }
    // More bands only shorten each band's list: an edge sits in every band its range covers, so `at(c)` still holds
    // every edge that spans `c` and the crossing parity is unchanged.
    const count = Math.max(1, Math.min(BAND_COUNT_CAP, Math.ceil(edges.length / 4)));
    this.lo = lo;
    this.inv = hi > lo ? count / (hi - lo) : 0;
    this.bands = Array.from({ length: count }, () => []);
    edges.forEach((e, i) => {
      const b1 = this.band(Math.min(coord(e.u), coord(e.v)));
      const b2 = this.band(Math.max(coord(e.u), coord(e.v)));
      for (let b = b1; b <= b2; b++) this.bands[b].push(i);
    });
  }

  private band(c: number): number {
    return Math.max(0, Math.min(this.bands.length - 1, Math.floor((c - this.lo) * this.inv)));
  }

  at(c: number): readonly number[] {
    return this.bands[this.band(c)];
  }
}

function applyOp(a: boolean, b: boolean, op: BooleanOp): boolean {
  if (op === 'union') return a || b;
  if (op === 'intersect') return a && b;
  return a && !b;
}

/**
 * Directed result edges [from, to] with the filled result on their left. `srcOut`, when given, receives each
 * result edge's operand loop index.
 */
function selectEdges(
  edges: readonly ArrEdge[],
  pts: readonly Point2D[],
  op: BooleanOp,
  srcOut?: number[],
  curveOut?: number[],
): Array<[number, number]> {
  if (edges.length === 0) return [];
  const byY = new BandIndex(edges, (v) => pts[v].y);
  const byX = new BandIndex(edges, (v) => pts[v].x);
  const out: Array<[number, number]> = [];

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const p = pts[e.u];
    const q = pts[e.v];
    const mx = (p.x + q.x) * 0.5;
    const my = (p.y + q.y) * 0.5;
    const steep = Math.abs(q.y - p.y) >= Math.abs(q.x - p.x);

    // Ray from the midpoint towards +X (steep edges) or +Y (flat edges). Leaving out the edge
    // itself, crossing parity is the exact fill state of the face bordering it on that side.
    let a = false;
    let b = false;
    for (const k of steep ? byY.at(my) : byX.at(mx)) {
      if (k === i) continue;
      const f = edges[k];
      const c = pts[f.u];
      const d = pts[f.v];
      if (steep) {
        if (c.y > my === d.y > my) continue;
        if (c.x + ((my - c.y) / (d.y - c.y)) * (d.x - c.x) <= mx) continue;
      } else {
        if (c.x > mx === d.x > mx) continue;
        if (c.y + ((mx - c.x) / (d.x - c.x)) * (d.y - c.y) <= my) continue;
      }
      if (f.inA) a = !a;
      if (f.inB) b = !b;
    }
    const near = applyOp(a, b, op);
    const far = applyOp(a !== e.inA, b !== e.inB, op);
    if (near === far) continue;

    // Is the ray (near) side on the left of u -> v?
    const nearIsLeft = steep ? q.y < p.y : q.x > p.x;
    out.push(nearIsLeft === near ? [e.u, e.v] : [e.v, e.u]);
    srcOut?.push(e.src);
    curveOut?.push(e.curve);
  }
  return out;
}

/**
 * Stitch directed edges into simple loops of vertex ids. With `srcs` (one per directed edge), `loopSrc` receives
 * for every loop the source of the edge whose turn in the scan started the path the loop was traced on.
 * With `edgeCurves`, `loopCurvesOut` receives the parallel per-edge curve IDs for each stitched loop.
 */
function stitch(
  dirEdges: ReadonlyArray<[number, number]>,
  pts: readonly Point2D[],
  srcs?: readonly number[],
  loopSrc?: number[],
  edgeCurves?: readonly number[],
  loopCurvesOut?: number[][],
): { loops: number[][]; junctions?: Set<Point2D> } {
  let junctions: Set<Point2D> | undefined;
  const outgoing = new Map<number, Array<{ to: number; curve: number }>>();
  for (let di = 0; di < dirEdges.length; di++) {
    const [u, v] = dirEdges[di];
    const curve = edgeCurves ? edgeCurves[di] : -1;
    const list = outgoing.get(u);
    if (list) {
      // Multiple outgoing edges meet at a snapped contact. Removing it from just
      // one contour can move that edge across the other side of a thin spike.
      (junctions ??= new Set()).add(pts[u]);
      list.push({ to: v, curve });
    } else outgoing.set(u, [{ to: v, curve }]);
  }

  /** Remove and return the next vertex from `at`, hugging the material (sharpest left turn). */
  const takeNext = (from: number, at: number): { to: number; curve: number } | null => {
    const list = outgoing.get(at);
    if (!list || list.length === 0) return null;
    let best = 0;
    if (list.length > 1) {
      const back = Math.atan2(pts[from].y - pts[at].y, pts[from].x - pts[at].x);
      let bestCw = Infinity;
      for (let i = 0; i < list.length; i++) {
        const w = pts[list[i].to];
        let cw = back - Math.atan2(w.y - pts[at].y, w.x - pts[at].x);
        while (cw <= 1e-12) cw += Math.PI * 2;
        if (cw < bestCw) {
          bestCw = cw;
          best = i;
        }
      }
    }
    return list.splice(best, 1)[0];
  };

  const loops: number[][] = [];
  for (let di = 0; di < dirEdges.length; di++) {
    const start = dirEdges[di][0];
    const list = outgoing.get(start);
    if (!list || list.length === 0) continue;
    const path = [start];
    const pathCurves: number[] = [];
    const seen = new Map<number, number>([[start, 0]]);
    let prev = start;
    const first = list.pop()!;
    let cur = first.to;
    let curCurve = first.curve;
    for (;;) {
      const at = seen.get(cur);
      if (at !== undefined) {
        // Vertex revisited: peel off the closed simple loop and carry on from the pinch point.
        const loop = path.slice(at);
        if (loop.length >= 3) {
          loops.push(loop);
          if (loopSrc && srcs) loopSrc.push(srcs[di]);
          if (loopCurvesOut) loopCurvesOut.push([...pathCurves.slice(at), curCurve]);
        }
        for (const id of path.splice(at + 1)) seen.delete(id);
        pathCurves.splice(at);
        if (at === 0) break;
      } else {
        seen.set(cur, path.length);
        path.push(cur);
        pathCurves.push(curCurve);
      }
      const next = takeNext(prev, cur);
      if (!next) break; // numerically unbalanced remnant: drop the open chain
      prev = cur;
      cur = next.to;
      curCurve = next.curve;
    }
  }
  return { loops, junctions };
}

/** Drop split vertices that ended up in the middle of a straight run. */
function removeCollinear(loop: readonly Point2D[], tol: number, junctions?: ReadonlySet<Point2D>): Point2D[] {
  let pts = loop.slice();
  for (let changed = true; changed && pts.length >= 3; ) {
    changed = false;
    const out: Point2D[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = out.length > 0 ? out[out.length - 1] : pts[pts.length - 1];
      const cur = pts[i];
      const next = pts[(i + 1) % pts.length];
      const base = Math.hypot(next.x - prev.x, next.y - prev.y);
      const between = (cur.x - prev.x) * (next.x - cur.x) + (cur.y - prev.y) * (next.y - cur.y) > 0;
      if (between && Math.abs(orient(prev, cur, next)) <= tol * base && !junctions?.has(cur)) changed = true;
      else out.push(cur);
    }
    pts = out;
  }
  return pts;
}

function perimeter(loop: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sum;
}

/** Signed area relative to the first vertex (keeps precision far from the origin). */
function localSignedArea(loop: readonly Point2D[]): number {
  return polygonSignedArea(loop.map((p) => ({ x: p.x - loop[0].x, y: p.y - loop[0].y })));
}

/**
 * Boolean of two multi-loop regions (even-odd fill). An empty operand is allowed, so
 * `booleanLoops2D(loops, [], 'union')` normalizes loops (orientation, self-intersections, overlaps).
 */
export function booleanLoops2D(
  loopsA: readonly Point2D[][],
  loopsB: readonly Point2D[][],
  op: BooleanOp,
): Point2D[][] {
  const a = finiteLoops(loopsA);
  const b = finiteLoops(loopsB);
  const all = [...a, ...b];
  if (all.length === 0) return [];

  const tol = snapTolerance(all);
  const pool = new VertexPool(tol);
  const edges = buildArrangement(a, b, pool, tol);
  const { loops, junctions } = stitch(selectEdges(edges, pool.pts, op), pool.pts);
  return orderBooleanLoops(loops.map((ids) => ids.map((i) => pool.pts[i])), tol, junctions);
}

/**
 * @internal Traced (not yet ordered or cleaned) result loops of a Boolean whose operands are already finite loops
 * of at least 3 points, at a given snapping tolerance. `src[i]` is the operand loop index (A loops first, then B)
 * of the edge whose turn in the stitching scan started loop `i`'s path. Used by {@link subtractEachLoops2D} to
 * rebuild the exact `booleanLoops2D` result from a part of the operands.
 */
export function booleanLoopsTraced2D(
  a: readonly Point2D[][],
  b: readonly Point2D[][],
  op: BooleanOp,
  tol: number,
): { loops: Point2D[][]; src: number[]; junctions?: ReadonlySet<Point2D> } {
  const pool = new VertexPool(tol);
  const edges = buildArrangement(a, b, pool, tol);
  const edgeSrc: number[] = [];
  const loopSrc: number[] = [];
  const dir = selectEdges(edges, pool.pts, op, edgeSrc);
  const { loops, junctions } = stitch(dir, pool.pts, edgeSrc, loopSrc);
  return { loops: loops.map((ids) => ids.map((i) => pool.pts[i])), src: loopSrc, junctions };
}

/** @internal `booleanLoops2D`'s final step: drop slivers, order outers largest first, attach holes, clean. */
function orderBooleanLoops(raw: Point2D[][], tol: number, junctions?: ReadonlySet<Point2D>): Point2D[][] {
  const outers: Array<{ pts: Point2D[]; area: number; holes: Point2D[][] }> = [];
  const holes: Point2D[][] = [];
  for (const pts of raw) {
    const area = localSignedArea(pts);
    if (Math.abs(area) <= tol * perimeter(pts)) continue; // sliver below snapping resolution
    if (area > 0) outers.push({ pts, area, holes: [] });
    else holes.push(pts);
  }
  outers.sort((p, q) => q.area - p.area);

  for (const h of holes) {
    // An edge midpoint of a hole never lies on an outer loop (shared edges cancel out), and the
    // smallest outer loop containing it is the owner.
    const mid = { x: (h[0].x + h[1].x) * 0.5, y: (h[0].y + h[1].y) * 0.5 };
    for (let i = outers.length - 1; i >= 0; i--) {
      if (i === 0 || pointInPolygon(mid, outers[i].pts)) {
        outers[i].holes.push(h);
        break;
      }
    }
  }

  const clean = (l: Point2D[]): Point2D[] => removeCollinear(l, tol, junctions).map((p) => ({ x: p.x, y: p.y }));
  return outers.flatMap((o) => [clean(o.pts), ...o.holes.map(clean)]);
}

/** Drop split vertices in straight runs (`curve === -1` on both incident edges) while keeping curve IDs aligned. */
function removeCollinearWithCurves(
  loop: readonly Point2D[],
  curves: readonly number[],
  tol: number,
  junctions?: ReadonlySet<Point2D>,
): { pts: Point2D[]; curves: number[] } {
  let pts = loop.slice();
  let curCurves = curves.slice();
  for (let changed = true; changed && pts.length >= 3; ) {
    changed = false;
    const out: Point2D[] = [];
    const outC: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = out.length > 0 ? out[out.length - 1] : pts[pts.length - 1];
      const inCurve = outC.length > 0 ? outC[outC.length - 1] : curCurves[pts.length - 1];
      const cur = pts[i];
      const outCurve = curCurves[i];
      const next = i === pts.length - 1 && out.length > 0 ? out[0] : pts[(i + 1) % pts.length];
      const base = Math.hypot(next.x - prev.x, next.y - prev.y);
      const between = (cur.x - prev.x) * (next.x - cur.x) + (cur.y - prev.y) * (next.y - cur.y) > 0;
      if (inCurve === -1 && outCurve === -1 && between && Math.abs(orient(prev, cur, next)) <= tol * base && !junctions?.has(cur)) {
        changed = true;
      } else {
        out.push(cur);
        outC.push(outCurve);
      }
    }
    pts = out;
    curCurves = outC;
  }
  return { pts, curves: curCurves };
}

/**
 * Boolean of two multi-loop regions while preserving per-edge curve IDs (`-1` = straight, `>= 0` = source curve).
 * Every split sub-edge inherits its source curve ID, and collinear cleanup never drops curve endpoints.
 */
export function booleanLoopsWithCurves2D(
  loopsA: readonly Point2D[][],
  edgeCurvesA: readonly (readonly number[] | undefined)[],
  loopsB: readonly Point2D[][],
  edgeCurvesB: readonly (readonly number[] | undefined)[],
  op: BooleanOp,
): { loops: Point2D[][]; edgeCurves: number[][] } {
  const filterPaired = (
    loops: readonly Point2D[][],
    curves: readonly (readonly number[] | undefined)[],
  ): { loops: Point2D[][]; curves: (readonly number[] | undefined)[] } => {
    const outL: Point2D[][] = [];
    const outC: (readonly number[] | undefined)[] = [];
    for (let i = 0; i < loops.length; i++) {
      const l = loops[i];
      const c = curves[i];
      const pts: Point2D[] = [];
      const ecs: number[] = [];
      for (let j = 0; j < l.length; j++) {
        if (Number.isFinite(l[j].x) && Number.isFinite(l[j].y)) {
          pts.push(l[j]);
          ecs.push(c && j < c.length ? c[j] : -1);
        }
      }
      if (pts.length >= 3) {
        outL.push(pts);
        outC.push(ecs);
      }
    }
    return { loops: outL, curves: outC };
  };
  const a = filterPaired(loopsA, edgeCurvesA);
  const b = filterPaired(loopsB, edgeCurvesB);
  const all = [...a.loops, ...b.loops];
  if (all.length === 0) return { loops: [], edgeCurves: [] };

  const tol = snapTolerance(all);
  const pool = new VertexPool(tol);
  const edges = buildArrangement(a.loops, b.loops, pool, tol, a.curves, b.curves);
  const dirCurves: number[] = [];
  const dir = selectEdges(edges, pool.pts, op, undefined, dirCurves);
  const stitchedCurves: number[][] = [];
  const { loops, junctions } = stitch(dir, pool.pts, undefined, undefined, dirCurves, stitchedCurves);
  const raw = loops.map((ids) => ids.map((i) => pool.pts[i]));

  const outers: Array<{ pts: Point2D[]; curves: number[]; area: number; holes: Array<{ pts: Point2D[]; curves: number[] }> }> = [];
  const holes: Array<{ pts: Point2D[]; curves: number[] }> = [];
  for (let i = 0; i < raw.length; i++) {
    const pts = raw[i];
    const curves = stitchedCurves[i];
    const area = localSignedArea(pts);
    if (Math.abs(area) <= tol * perimeter(pts)) continue;
    if (area > 0) outers.push({ pts, curves, area, holes: [] });
    else holes.push({ pts, curves });
  }
  outers.sort((p, q) => q.area - p.area);
  for (const h of holes) {
    const mid = { x: (h.pts[0].x + h.pts[1].x) * 0.5, y: (h.pts[0].y + h.pts[1].y) * 0.5 };
    for (let i = outers.length - 1; i >= 0; i--) {
      if (i === 0 || pointInPolygon(mid, outers[i].pts)) {
        outers[i].holes.push(h);
        break;
      }
    }
  }
  const clean = (item: { pts: Point2D[]; curves: number[] }) => {
    const res = removeCollinearWithCurves(item.pts, item.curves, tol, junctions);
    return { pts: res.pts.map((p) => ({ x: p.x, y: p.y })), curves: res.curves };
  };
  const outLoops: Point2D[][] = [];
  const outCurves: number[][] = [];
  for (const o of outers) {
    const co = clean(o);
    outLoops.push(co.pts);
    outCurves.push(co.curves);
    for (const h of o.holes) {
      const ch = clean(h);
      outLoops.push(ch.pts);
      outCurves.push(ch.curves);
    }
  }
  return { loops: outLoops, edgeCurves: outCurves };
}

/** @internal Exported for {@link subtractEachLoops2D}, which replays `orderBooleanLoops` incrementally. */
export { localSignedArea as booleanLocalSignedArea, perimeter as booleanLoopPerimeter, removeCollinear as booleanRemoveCollinear };

/** Boolean of two single polygons (no holes on input; holes may appear in the result). */
export function booleanPolygons2D(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[],
  op: BooleanOp,
): Point2D[][] {
  return booleanLoops2D([polyA.slice()], [polyB.slice()], op);
}

/**
 * Filled (even-odd) area of a set of loops, always >= 0. Independent of loop orientation, so it
 * is correct both for Boolean results (CCW outers / CW holes) and for hand-made regions.
 */
export function polygonBooleanArea(loops: readonly Point2D[][]): number {
  const total = booleanLoops2D(loops, [], 'union').reduce((sum, l) => sum + localSignedArea(l), 0);
  return Math.max(0, total);
}

const fillAreaCache = new WeakMap<readonly Point2D[][], { n: number; sx: number; sy: number; tags: unknown; area: number }>();

/**
 * The area a HATCH, GRADIENT or REGION covers as it is drawn: even-odd over all loops, in any order, with islands
 * on any level, separate pieces and overlapping loops. The one net-area rule for Properties, LIST, AREA, fields,
 * data extraction and the AI tools. Cached per loop array, so selecting or listing the same fill again is free;
 * an in-place edit of the points changes the fingerprint and is recomputed.
 */
export function fillLoopsArea(loops: readonly Point2D[][], exact?: readonly (ExactLoopArea | null)[]): number {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (const loop of loops) {
    for (const p of loop) {
      n++;
      sx += p.x * n;
      sy += p.y * (n + 1);
    }
  }
  const hit = fillAreaCache.get(loops);
  if (hit && hit.n === n && hit.sx === sx && hit.sy === sy && hit.tags === exact) return hit.area;
  const usable: Point2D[][] = [];
  const usableExact: (number | undefined)[] = [];
  loops.forEach((l, i) => {
    if (l.length < 3) return;
    usable.push(l);
    const tag = exact?.[i];
    usableExact.push(tag ? Math.abs(exactLoopSignedArea(l, tag)) : undefined);
  });
  // Exact loop areas apply when the loops nest cleanly; overlapping loops fall back to the Boolean of the samples.
  const area = usable.length === 0 ? 0 : (nestedLoopsArea(usable, usableExact) ?? polygonBooleanArea(usable));
  fillAreaCache.set(loops, { n, sx, sy, tags: exact, area });
  return area;
}

/**
 * Even-odd area of loops that neither cross nor touch (the normal hatch: pieces, holes and islands on any level):
 * each loop counts + or − by how many other loops enclose it. Near-linear (edge grid), unlike the full Boolean.
 * Returns null when any two edges cross or touch, or a loop crosses itself; the caller then uses the Boolean.
 */
function nestedLoopsArea(input: readonly Point2D[][], exactAreas?: readonly (number | undefined)[]): number | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const loop of input) {
    for (const p of loop) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const span = Math.max(maxX - minX, maxY - minY);
  if (!(span > 0)) return 0;
  const eps = Math.max(span * 1e-9, Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY)) * 1e-12);
  // Drop repeated points (a closing point equal to the first), so neighbouring edges are the only ones that meet.
  const loops: Point2D[][] = [];
  const loopExact: (number | undefined)[] = [];
  for (let r = 0; r < input.length; r++) {
    const raw = input[r];
    const loop: Point2D[] = [];
    for (const p of raw) {
      const q = loop[loop.length - 1];
      if (!q || Math.abs(p.x - q.x) > eps || Math.abs(p.y - q.y) > eps) loop.push(p);
    }
    while (loop.length > 1 && Math.abs(loop[0].x - loop[loop.length - 1].x) <= eps && Math.abs(loop[0].y - loop[loop.length - 1].y) <= eps) loop.pop();
    if (loop.length >= 3) {
      loops.push(loop);
      loopExact.push(exactAreas?.[r]);
    }
  }
  if (loops.length === 0) return 0;

  const edgeLoop: number[] = [];
  const edgeIdx: number[] = [];
  for (let li = 0; li < loops.length; li++) {
    for (let k = 0; k < loops[li].length; k++) {
      edgeLoop.push(li);
      edgeIdx.push(k);
    }
  }
  const total = edgeLoop.length;
  const cols = Math.max(1, Math.min(2048, Math.ceil(Math.sqrt(total) * ((maxX - minX) / span || 1 / span))));
  const rows = Math.max(1, Math.min(2048, Math.ceil(Math.sqrt(total) * ((maxY - minY) / span || 1 / span))));
  const cw = (maxX - minX) / cols || 1;
  const ch = (maxY - minY) / rows || 1;
  const cell = (v: number, lo: number, size: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor((v - lo) / size)));
  const grid = new Map<number, number[]>();
  for (let e = 0; e < total; e++) {
    const loop = loops[edgeLoop[e]];
    const a = loop[edgeIdx[e]];
    const b = loop[(edgeIdx[e] + 1) % loop.length];
    const c0 = cell(Math.min(a.x, b.x) - eps, minX, cw, cols), c1 = cell(Math.max(a.x, b.x) + eps, minX, cw, cols);
    const r0 = cell(Math.min(a.y, b.y) - eps, minY, ch, rows), r1 = cell(Math.max(a.y, b.y) + eps, minY, ch, rows);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 16384) return null;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = r * cols + c;
        const list = grid.get(key);
        if (list) list.push(e);
        else grid.set(key, [e]);
      }
    }
  }
  let budget = 64 * total + 100_000;
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) {
      const ei = list[i];
      const la = loops[edgeLoop[ei]];
      const a = la[edgeIdx[ei]];
      const b = la[(edgeIdx[ei] + 1) % la.length];
      for (let j = i + 1; j < list.length; j++) {
        if (--budget < 0) return null;
        const ej = list[j];
        if (edgeLoop[ei] === edgeLoop[ej]) {
          const m = la.length;
          const d = Math.abs(edgeIdx[ei] - edgeIdx[ej]);
          if (d === 1 || d === m - 1) continue; // neighbours share exactly their common corner
        }
        const lb = loops[edgeLoop[ej]];
        const c = lb[edgeIdx[ej]];
        const d = lb[(edgeIdx[ej] + 1) % lb.length];
        if (Math.max(a.x, b.x) + eps < Math.min(c.x, d.x) || Math.max(c.x, d.x) + eps < Math.min(a.x, b.x)) continue;
        if (Math.max(a.y, b.y) + eps < Math.min(c.y, d.y) || Math.max(c.y, d.y) + eps < Math.min(a.y, b.y)) continue;
        // A point within eps of the other edge's line counts as touching, like a crossing: the exact path decides.
        const tab = eps * Math.hypot(b.x - a.x, b.y - a.y);
        const tcd = eps * Math.hypot(d.x - c.x, d.y - c.y);
        const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
        const s1 = Math.abs(o1) <= tab ? 0 : Math.sign(o1), s2 = Math.abs(o2) <= tab ? 0 : Math.sign(o2);
        const s3 = Math.abs(o3) <= tcd ? 0 : Math.sign(o3), s4 = Math.abs(o4) <= tcd ? 0 : Math.sign(o4);
        if (s1 * s2 <= 0 && s3 * s4 <= 0) return null;
      }
    }
  }

  const boxes = loops.map((loop) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of loop) {
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.y > y1) y1 = p.y;
    }
    return { x0, y0, x1, y1 };
  });
  let area = 0;
  for (let i = 0; i < loops.length; i++) {
    const p = loops[i][0];
    let depth = 0;
    for (let j = 0; j < loops.length; j++) {
      if (j === i) continue;
      const bx = boxes[j];
      if (p.x < bx.x0 || p.x > bx.x1 || p.y < bx.y0 || p.y > bx.y1) continue;
      if (pointInPolygon(p, loops[j])) depth++;
    }
    const a = loopExact[i] ?? Math.abs(polygonSignedArea(loops[i]));
    area += depth % 2 === 0 ? a : -a;
  }
  return Math.max(0, area);
}

/**
 * Triangulate an arbitrary 2D even-odd multi-loop region (supporting concave polygons, >4-vertex
 * boundaries, multiple islands, and holes) into exact non-overlapping CCW triangles.
 * Used by DWG AC1004 `SOLID` export so complex SOLID hatches and elliptical donuts keep their exact fill & holes!
 */
export function triangulateLoops2D(loops: readonly Point2D[][]): Array<[Point2D, Point2D, Point2D]> {
  const norm = booleanLoops2D(loops, [], 'union');
  if (norm.length === 0) return [];

  // booleanLoops2D guarantees: each CCW outer loop (area > 0) is immediately followed by its own CW holes (area < 0)
  const groups: Array<{ outer: Point2D[]; holes: Point2D[][] }> = [];
  for (const loop of norm) {
    if (loop.length < 3) continue;
    const area = localSignedArea(loop);
    if (area > 0) {
      groups.push({ outer: loop.slice(), holes: [] });
    } else if (groups.length > 0) {
      groups[groups.length - 1].holes.push(loop.slice());
    }
  }

  const samePt = (a: Point2D, b: Point2D, eps: number): boolean =>
    Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

  const ptInTri = (p: Point2D, a: Point2D, b: Point2D, c: Point2D, eps: number): boolean => {
    if (samePt(p, a, eps) || samePt(p, b, eps) || samePt(p, c, eps)) return false;
    const o1 = orient(a, b, p);
    const o2 = orient(b, c, p);
    const o3 = orient(c, a, p);
    const tol = -eps * eps;
    return o1 >= tol && o2 >= tol && o3 >= tol;
  };

  /**
   * 100% exact horizontal-slab trapezoidation for any normalized planar CCW-outer / CW-hole group.
   * Immune to multi-pinch vertices, touching holes, and collinear degeneracies.
   */
  const triangulateGroupBySlabs = (groupLoops: readonly Point2D[][], tol: number): Array<[Point2D, Point2D, Point2D]> => {
    const rawYs: number[] = [];
    const segs: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    for (const loop of groupLoops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        rawYs.push(a.y);
        if (Math.abs(a.y - b.y) > tol) {
          segs.push(a.y < b.y ? { x0: a.x, y0: a.y, x1: b.x, y1: b.y } : { x0: b.x, y0: b.y, x1: a.x, y1: a.y });
        }
      }
    }
    rawYs.sort((a, b) => a - b);
    const ys: number[] = [];
    for (const y of rawYs) {
      if (ys.length === 0 || y - ys[ys.length - 1] > tol) ys.push(y);
    }
    const out: Array<[Point2D, Point2D, Point2D]> = [];
    for (let k = 0; k < ys.length - 1; k++) {
      const yBot = ys[k];
      const yTop = ys[k + 1];
      const yMid = (yBot + yTop) * 0.5;
      const active: Array<{ xBot: number; xMid: number; xTop: number }> = [];
      for (const s of segs) {
        if (s.y0 <= yBot + tol && s.y1 >= yTop - tol) {
          const invDy = 1 / (s.y1 - s.y0);
          const dx = s.x1 - s.x0;
          active.push({
            xBot: s.x0 + (yBot - s.y0) * invDy * dx,
            xMid: s.x0 + (yMid - s.y0) * invDy * dx,
            xTop: s.x0 + (yTop - s.y0) * invDy * dx,
          });
        }
      }
      active.sort((a, b) => a.xMid - b.xMid);
      for (let i = 0; i + 1 < active.length; i += 2) {
        const L = active[i];
        const R = active[i + 1];
        const bl: Point2D = { x: L.xBot, y: yBot };
        const br: Point2D = { x: R.xBot, y: yBot };
        const tr: Point2D = { x: R.xTop, y: yTop };
        const tl: Point2D = { x: L.xTop, y: yTop };
        if (R.xBot - L.xBot > tol) out.push([bl, br, tr]);
        if (R.xTop - L.xTop > tol) out.push([bl, tr, tl]);
      }
    }
    return out;
  };

  const triangles: Array<[Point2D, Point2D, Point2D]> = [];

  for (const grp of groups) {
    const grpTris: Array<[Point2D, Point2D, Point2D]> = [];
    let poly = grp.outer.slice();
    const tol = Math.max(snapTolerance([poly, ...grp.holes]), 1e-9);
    const expectedArea =
      localSignedArea(grp.outer) + grp.holes.reduce((sum, h) => sum + localSignedArea(h), 0);

    // 1. Bridge every CW hole into the CCW outer boundary via exact vertex-splice (touching holes)
    //    or Eberly's horizontal +X ray visibility bridge (disjoint holes)
    if (grp.holes.length > 0) {
      // Split any loop edge that passes strictly through a vertex of another loop (e.g. touching holes
      // where removeCollinear dropped the shared pinch vertex on one of the two loops).
      const allPts: Point2D[] = [...poly, ...grp.holes.flat()];
      const splitLoopAtTouchingVerts = (loop: Point2D[]): Point2D[] => {
        const res: Point2D[] = [];
        const m = loop.length;
        for (let i = 0; i < m; i++) {
          const a = loop[i];
          const b = loop[(i + 1) % m];
          res.push(a);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const lenSq = dx * dx + dy * dy;
          if (lenSq <= tol * tol) continue;
          const len = Math.sqrt(lenSq);
          const hits: Array<{ t: number; p: Point2D }> = [];
          for (const p of allPts) {
            if (samePt(p, a, tol * 10) || samePt(p, b, tol * 10)) continue;
            const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
            if (t <= 1e-6 || t >= 1 - 1e-6) continue;
            if (Math.abs(orient(a, b, p)) <= tol * 10 * len) {
              hits.push({ t, p });
            }
          }
          if (hits.length > 0) {
            hits.sort((u, v) => u.t - v.t);
            for (const hit of hits) {
              if (!samePt(res[res.length - 1], hit.p, tol * 10)) {
                res.push({ x: hit.p.x, y: hit.p.y });
              }
            }
          }
        }
        return res;
      };
      poly = splitLoopAtTouchingVerts(poly);
      const splitHoles = grp.holes.map(splitLoopAtTouchingVerts);

      const sortedHoles = splitHoles
        .map((h) => {
          let mIdx = 0;
          for (let i = 1; i < h.length; i++) {
            if (h[i].x > h[mIdx].x + tol || (Math.abs(h[i].x - h[mIdx].x) <= tol && h[i].y > h[mIdx].y)) {
              mIdx = i;
            }
          }
          return { h, mIdx, maxX: h[mIdx].x };
        })
        .sort((a, b) => b.maxX - a.maxX);

      const inCone = (prev: Point2D, cur: Point2D, next: Point2D, target: Point2D): boolean => {
        const isConvex = orient(prev, cur, next) >= -tol * tol;
        if (isConvex) {
          return orient(cur, target, prev) <= tol * tol && orient(cur, next, target) >= -tol * tol;
        }
        return !(orient(cur, prev, target) >= tol * tol && orient(cur, target, next) >= tol * tol);
      };

      for (const { h, mIdx } of sortedHoles) {
        const n = poly.length;

        // Case A: ANY vertex h[j] of the hole coincides with a vertex poly[k] (shared touch/pinch point).
        // Rotate the hole to start at j and splice directly into the matching angular cone at poly[k]!
        let splicedAtVertex = false;
        for (let j = 0; j < h.length && !splicedAtVertex; j++) {
          const V = h[j];
          const vNext = h[(j + 1) % h.length];
          let matchK = -1;
          for (let k = 0; k < n; k++) {
            if (!samePt(poly[k], V, tol * 10)) continue;
            const prev = poly[(k - 1 + n) % n];
            const next = poly[(k + 1) % n];
            if (inCone(prev, poly[k], next, vNext)) {
              matchK = k;
              break;
            }
            if (matchK < 0) matchK = k;
          }
          if (matchK >= 0) {
            const rotAtJ: Point2D[] = [];
            for (let t = 0; t < h.length; t++) rotAtJ.push(h[(j + t) % h.length]);
            poly = [
              ...poly.slice(0, matchK + 1),
              ...rotAtJ.slice(1),
              V,
              ...poly.slice(matchK + 1),
            ];
            splicedAtVertex = true;
          }
        }
        if (splicedAtVertex) continue;

        const M = h[mIdx];
        const rotatedHole: Point2D[] = [];
        for (let k = 0; k < h.length; k++) {
          rotatedHole.push(h[(mIdx + k) % h.length]);
        }

        // Case B: Standard Eberly horizontal +X visibility ray bridge for disjoint holes
        let bestIx = Infinity;
        let bestEdge = -1;

        for (let i = 0; i < n; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % n];
          // Upward-crossing edges on a CCW outer polygon bound the interior on their left (-X) side
          if (a.y <= M.y + tol && b.y > M.y + tol) {
            const t = (M.y - a.y) / (b.y - a.y);
            const ix = a.x + t * (b.x - a.x);
            if (ix >= M.x - tol && ix < bestIx) {
              bestIx = ix;
              bestEdge = i;
            }
          } else if (Math.abs(b.y - M.y) <= tol && a.y < M.y - tol) {
            const ix = b.x;
            if (ix >= M.x - tol && ix < bestIx) {
              bestIx = ix;
              bestEdge = i;
            }
          }
        }

        // Fallback: closest vertex to the right (or globally closest) if ray hit was degenerate
        let bridgeIdx = 0;
        if (bestEdge >= 0) {
          const a = poly[bestEdge];
          const b = poly[(bestEdge + 1) % n];
          const I: Point2D = { x: bestIx, y: M.y };
          if (samePt(I, M, tol * 10)) {
            poly = [
              ...poly.slice(0, bestEdge + 1),
              ...rotatedHole,
              h[mIdx],
              ...poly.slice(bestEdge + 1),
            ];
            continue;
          }
          if (samePt(I, a, tol * 10)) {
            bridgeIdx = bestEdge;
          } else if (samePt(I, b, tol * 10)) {
            bridgeIdx = (bestEdge + 1) % n;
          } else {
            const candIdx = a.x >= b.x ? bestEdge : (bestEdge + 1) % n;
            const P = poly[candIdx];
            bridgeIdx = candIdx;
            // Ensure triangle (M, I, P) is oriented CCW for point-in-triangle check
            const triA = M;
            const triB = orient(M, I, P) >= 0 ? I : P;
            const triC = orient(M, I, P) >= 0 ? P : I;
            let bestSlope = Infinity;
            let bestDist = Infinity;
            for (let k = 0; k < n; k++) {
              if (k === candIdx) continue;
              const prev = poly[(k - 1 + n) % n];
              const cur = poly[k];
              const next = poly[(k + 1) % n];
              if (cur.x < M.x - tol) continue;
              // Reflex vertex check (CW turn on CCW outer polygon)
              if (orient(prev, cur, next) >= tol * tol) continue;
              if (!ptInTri(cur, triA, triB, triC, tol)) continue;
              const dx = Math.max(tol, cur.x - M.x);
              const slope = Math.abs(cur.y - M.y) / dx;
              const d = Math.hypot(cur.x - M.x, cur.y - M.y);
              if (slope < bestSlope - 1e-9 || (Math.abs(slope - bestSlope) <= 1e-9 && d < bestDist)) {
                bestSlope = slope;
                bestDist = d;
                bridgeIdx = k;
              }
            }
          }
        } else {
          let bestD = Infinity;
          for (let k = 0; k < n; k++) {
            const d = Math.hypot(poly[k].x - M.x, poly[k].y - M.y);
            if (d < bestD) {
              bestD = d;
              bridgeIdx = k;
            }
          }
        }

        poly = [
          ...poly.slice(0, bridgeIdx + 1),
          ...rotatedHole,
          h[mIdx],
          poly[bridgeIdx],
          ...poly.slice(bridgeIdx + 1),
        ];
      }
    }

    // 2. Ear-clip the merged simple CCW polygon into exact non-overlapping CCW triangles
    //    With pinch-vertex material guard: when holes are present, verify every ear centroid lies
    //    inside the material (outside every hole) and its diagonal never crosses another polygon edge.
    const holeBoxes = grp.holes.map((h) => {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of h) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return { h, minX, minY, maxX, maxY };
    });
    const ptInMaterial = (p: Point2D): boolean => {
      if (!pointInPolygon(p, grp.outer)) return false;
      for (let hi = 0; hi < holeBoxes.length; hi++) {
        const hb = holeBoxes[hi];
        if (p.x >= hb.minX && p.x <= hb.maxX && p.y >= hb.minY && p.y <= hb.maxY) {
          if (pointInPolygon(p, hb.h)) return false;
        }
      }
      return true;
    };
    const properCross = (a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean => {
      if (samePt(a, c, tol) || samePt(a, d, tol) || samePt(b, c, tol) || samePt(b, d, tol)) return false;
      const o1 = orient(a, b, c);
      const o2 = orient(a, b, d);
      const o3 = orient(c, d, a);
      const o4 = orient(c, d, b);
      return ((o1 > areaTol && o2 < -areaTol) || (o1 < -areaTol && o2 > areaTol)) &&
        ((o3 > areaTol && o4 < -areaTol) || (o3 < -areaTol && o4 > areaTol));
    };

    const verts = poly.slice();
    const areaTol = tol * tol;
    const hasHoles = grp.holes.length > 0;
    const earValid = (a: Point2D, b: Point2D, c: Point2D, idxPrev: number, idxCur: number, idxNext: number): boolean => {
      if (hasHoles) {
        const centroid = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
        if (!ptInMaterial(centroid)) return false;
        const diagMid = { x: (a.x + c.x) * 0.5, y: (a.y + c.y) * 0.5 };
        // Also ensure diagonal doesn't cross any non-adjacent edge (pinch bridges)
        for (let k = 0; k < verts.length; k++) {
          const k2 = (k + 1) % verts.length;
          if (k === idxPrev || k === idxCur || k === idxNext || k2 === idxPrev || k2 === idxCur || k2 === idxNext) continue;
          if (properCross(a, c, verts[k], verts[k2])) return false;
        }
        // Check diagonal midpoint unless it lies right on a boundary edge
        let onBoundary = false;
        for (let k = 0; k < verts.length; k++) {
          const u = verts[k];
          const v = verts[(k + 1) % verts.length];
          const dx = v.x - u.x;
          const dy = v.y - u.y;
          const l2 = dx * dx + dy * dy;
          if (l2 > areaTol) {
            const t = ((diagMid.x - u.x) * dx + (diagMid.y - u.y) * dy) / l2;
            if (t >= -1e-6 && t <= 1 + 1e-6 && Math.hypot(u.x + t * dx - diagMid.x, u.y + t * dy - diagMid.y) <= tol * 10) {
              onBoundary = true;
              break;
            }
          }
        }
        if (!onBoundary && !ptInMaterial(diagMid)) return false;
      }
      return true;
    };

    let guard = verts.length * verts.length + 16;

    while (verts.length > 3 && guard-- > 0) {
      let clipped = false;

      // Pass 1: strict convex ear with no interior vertices & material check
      for (let i = 0; i < verts.length; i++) {
        const iPrev = (i - 1 + verts.length) % verts.length;
        const iNext = (i + 1) % verts.length;
        const a = verts[iPrev];
        const b = verts[i];
        const c = verts[iNext];
        if (orient(a, b, c) <= areaTol) continue;
        let blocked = false;
        for (let j = 0; j < verts.length; j++) {
          if (j === i || j === iPrev || j === iNext) continue;
          if (ptInTri(verts[j], a, b, c, tol)) {
            blocked = true;
            break;
          }
        }
        if (!blocked && earValid(a, b, c, iPrev, i, iNext)) {
          grpTris.push([a, b, c]);
          verts.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (clipped) continue;

      // Pass 2: trim degenerate zero-area / collinear / duplicate bridge vertices
      for (let i = 0; i < verts.length; i++) {
        const a = verts[(i - 1 + verts.length) % verts.length];
        const b = verts[i];
        const c = verts[(i + 1) % verts.length];
        if (samePt(a, b, tol) || samePt(b, c, tol) || Math.abs(orient(a, b, c)) <= areaTol) {
          verts.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (clipped) continue;

      // Pass 3: relaxed positive-orientation ear fallback (still strictly honoring material check!)
      for (let i = 0; i < verts.length; i++) {
        const iPrev = (i - 1 + verts.length) % verts.length;
        const iNext = (i + 1) % verts.length;
        const a = verts[iPrev];
        const b = verts[i];
        const c = verts[iNext];
        if (orient(a, b, c) > 0 && earValid(a, b, c, iPrev, i, iNext)) {
          grpTris.push([a, b, c]);
          verts.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }

    if (verts.length === 3 && orient(verts[0], verts[1], verts[2]) > areaTol) {
      const c0 = { x: (verts[0].x + verts[1].x + verts[2].x) / 3, y: (verts[0].y + verts[1].y + verts[2].y) / 3 };
      if (!hasHoles || ptInMaterial(c0)) {
        grpTris.push([verts[0], verts[1], verts[2]]);
      }
    }

    // Self-verify exact area conservation: if multi-pinch touching holes left any discrepancy,
    // fall back to 100% exact horizontal-slab trapezoidation!
    const gotArea = grpTris.reduce(
      (sum, [a, b, c]) => sum + ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5,
      0,
    );
    if (Math.abs(gotArea - expectedArea) <= Math.max(1e-5, expectedArea * 1e-6)) {
      triangles.push(...grpTris);
    } else {
      triangles.push(...triangulateGroupBySlabs([grp.outer, ...grp.holes], tol));
    }
  }

  return triangles;
}
