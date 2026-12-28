/**
 * simplify-tolerance-01: polyline simplification that never moves the line more than a chosen tolerance.
 *
 * The result is checked against the ORIGINAL line along its whole length, not only at the points that stay:
 * - a straight replacement of a straight run is within the tolerance exactly when every removed point is (the
 *   distance to a segment is largest at the ends of a straight piece, and the run covers the whole chord);
 * - an arc replacement is measured radially at every removed point and at the point of each original segment that
 *   is closest to the centre (where a chord sags furthest inside the arc).
 *
 * What stays exactly as it was: the end points of an open line, every true arc (bulge) and its two ends, every
 * point in `fixed` (the caller marks points shared with other lines, dimension anchors …) and sharp corners. A
 * closed outline stays closed. Self-crossings are repaired by the caller with a smaller tolerance (see
 * `refineTolerance`), because it can see several lines at once.
 *
 * Pure, no allocation in the inner distance loops; runs in O(n log n) for typical noisy input.
 */
import type { Point2D, PolylineVertex } from './types';

/** Largest angle one original segment may span on a fitted arc (keeps deliberate polygons as polygons). */
const ARC_SEGMENT_SWEEP = Math.PI / 18 + 1e-9;
/** At least this many original segments are replaced by one arc. */
const ARC_MIN_SEGMENTS = 4;
/** A turn of at least this angle, measured a few tolerances away on both sides, is a corner that stays. */
const CORNER_ANGLE = (55 * Math.PI) / 180;
/** Corners are judged at this many tolerances from the point, so noise smaller than the tolerance is no corner. */
const CORNER_SCALE = 4;

export interface SimplifyPathInput {
  vertices: readonly PolylineVertex[];
  closed: boolean;
  /** Point indices that must stay where they are (shared with another line, a dimension anchor …). */
  fixed?: ReadonlySet<number>;
}

export interface SimplifyPathOptions {
  tolerance: number;
  /** Replace runs of short segments that follow a circle by true arcs (default true). */
  fitArcs?: boolean;
  /**
   * Shared runs (the same points in two lines, e.g. a hole and an outline that share an edge) are simplified once in
   * a canonical direction and reused, so both lines get exactly the same new points there and no gap opens.
   */
  runCache?: Map<string, RunPlan>;
}

/** One replacement piece, in original point indices (`to` may wrap past the end of a closed line). */
export interface RunPiece {
  from: number;
  to: number;
  bulge: number;
}

export type RunPlan = ReadonlyArray<{ from: number; to: number; bulge: number }>;

export interface SimplifyPathResult {
  vertices: PolylineVertex[];
  /** Original index of each new point. */
  kept: number[];
  /** Largest distance between the new and the original line (0 when nothing changed). */
  maxDeviation: number;
  removed: number;
}

const hypot = Math.hypot;

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 0) return hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Path of point indices along one run (wrapping for closed lines). */
interface Run {
  idx: number[];
}

/** Largest distance of the run's points between i and j (run positions) from the chord i–j. */
function chordDeviation(xs: Float64Array, ys: Float64Array, idx: readonly number[], i: number, j: number): { dev: number; at: number } {
  const a = idx[i];
  const b = idx[j];
  const ax = xs[a];
  const ay = ys[a];
  const bx = xs[b];
  const by = ys[b];
  let dev = 0;
  let at = -1;
  for (let k = i + 1; k < j; k++) {
    const p = idx[k];
    const d = distToSegment(xs[p], ys[p], ax, ay, bx, by);
    if (d > dev) {
      dev = d;
      at = k;
    }
  }
  return { dev, at };
}

/** Douglas–Peucker on run positions [i, j], iterative; returns kept positions (sorted, incl. i and j). */
function douglasPeucker(xs: Float64Array, ys: Float64Array, idx: readonly number[], i: number, j: number, tol: number): number[] {
  if (j - i < 2) return j > i ? [i, j] : [i];
  const keep = new Uint8Array(j - i + 1);
  keep[0] = 1;
  keep[j - i] = 1;
  const stack: number[] = [i, j];
  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    if (b - a < 2) continue;
    const { dev, at } = chordDeviation(xs, ys, idx, a, b);
    if (dev > tol && at > a) {
      keep[at - i] = 1;
      stack.push(a, at, at, b);
    }
  }
  const out: number[] = [];
  for (let k = 0; k < keep.length; k++) if (keep[k]) out.push(i + k);
  return out;
}

interface ArcFit {
  bulge: number;
  dev: number;
}

/**
 * The arc from run position i to j that best follows the points in between, or null when it would leave the
 * tolerance anywhere along the original segments, or when the points are not a tessellated curve.
 */
function fitArc(xs: Float64Array, ys: Float64Array, idx: readonly number[], i: number, j: number, tol: number): ArcFit | null {
  const s = idx[i];
  const e = idx[j];
  const m = idx[(i + j) >> 1];
  const sx = xs[s], sy = ys[s], ex = xs[e], ey = ys[e], mx = xs[m], my = ys[m];
  const chord = hypot(ex - sx, ey - sy);
  if (!(chord > 0)) return null;
  // Circle through start, middle and end
  const d = 2 * (sx * (my - ey) + mx * (ey - sy) + ex * (sy - my));
  if (Math.abs(d) < 1e-12 * chord * chord) return null;
  const s2 = sx * sx + sy * sy;
  const m2 = mx * mx + my * my;
  const e2 = ex * ex + ey * ey;
  const cx = (s2 * (my - ey) + m2 * (ey - sy) + e2 * (sy - my)) / d;
  const cy = (s2 * (ex - mx) + m2 * (sx - ex) + e2 * (mx - sx)) / d;
  const r = hypot(sx - cx, sy - cy);
  if (!(r > 0) || !Number.isFinite(r) || r > 1e7 * Math.max(tol, 1e-12)) return null;
  // Sweep from start to end through the middle point
  const a0 = Math.atan2(sy - cy, sx - cx);
  const norm = (a: number) => {
    let v = a % (2 * Math.PI);
    if (v < 0) v += 2 * Math.PI;
    return v;
  };
  const ccwEnd = norm(Math.atan2(ey - cy, ex - cx) - a0);
  const ccwMid = norm(Math.atan2(my - cy, mx - cx) - a0);
  const ccw = ccwMid <= ccwEnd;
  const sweep = ccw ? ccwEnd : 2 * Math.PI - ccwEnd;
  if (!(sweep > 1e-6) || sweep > Math.PI * 1.95) return null;
  const slack = Math.min(0.5, tol / r + 1e-9);
  let dev = 0;
  let prevRel = -slack;
  for (let k = i; k <= j; k++) {
    const p = idx[k];
    const px = xs[p], py = ys[p];
    if (k > i) {
      const q = idx[k - 1];
      const qx = xs[q], qy = ys[q];
      // Each original segment is a short chord of the circle (a tessellated curve, not a deliberate polygon edge).
      if (hypot(px - qx, py - qy) > 2 * r * Math.sin(ARC_SEGMENT_SWEEP / 2) * (1 + 1e-6)) return null;
      // A chord sags inside the arc: furthest at the point closest to the centre.
      const inside = r - distToSegment(cx, cy, qx, qy, px, py);
      if (inside > dev) dev = inside;
    }
    let rel = ccw ? norm(Math.atan2(py - cy, px - cx) - a0) : norm(a0 - Math.atan2(py - cy, px - cx));
    if (rel > 2 * Math.PI - slack) rel -= 2 * Math.PI;
    // The points must run along the arc in order, inside its sweep.
    if (rel < prevRel - slack || rel > sweep + slack) return null;
    if (rel > prevRel) prevRel = rel;
    const radial = Math.abs(hypot(px - cx, py - cy) - r);
    if (radial > dev) dev = radial;
    if (dev > tol) return null;
  }
  const b = Math.tan(sweep / 4);
  return { bulge: ccw ? b : -b, dev };
}

/** Pieces for a run of straight segments between two fixed ends (run positions 0 … L). */
function planStraightRun(xs: Float64Array, ys: Float64Array, idx: readonly number[], tol: number, fitArcs: boolean): RunPiece[] {
  const L = idx.length - 1;
  const pieces: RunPiece[] = [];
  const pushLines = (a: number, b: number) => {
    const kept = douglasPeucker(xs, ys, idx, a, b, tol);
    for (let k = 0; k + 1 < kept.length; k++) pieces.push({ from: kept[k], to: kept[k + 1], bulge: 0 });
  };
  if (!fitArcs || L < ARC_MIN_SEGMENTS) {
    pushLines(0, L);
    return pieces;
  }
  let open = 0; // start of the stretch not yet covered by an arc
  let i = 0;
  while (i + ARC_MIN_SEGMENTS <= L) {
    let best = -1;
    let bestFit: ArcFit | null = null;
    const first = fitArc(xs, ys, idx, i, i + ARC_MIN_SEGMENTS, tol);
    if (first) {
      best = i + ARC_MIN_SEGMENTS;
      bestFit = first;
      // Grow by doubling, then narrow down by halving
      let step = ARC_MIN_SEGMENTS;
      let failAt = -1;
      while (best + step <= L) {
        const f = fitArc(xs, ys, idx, i, best + step, tol);
        if (!f) {
          failAt = best + step;
          break;
        }
        best += step;
        bestFit = f;
        step *= 2;
      }
      if (failAt < 0 && best < L) {
        const f = fitArc(xs, ys, idx, i, L, tol);
        if (f) {
          best = L;
          bestFit = f;
        } else failAt = L;
      }
      let lo = best;
      let hi = failAt;
      while (hi > lo + 1) {
        const mid = (lo + hi) >> 1;
        const f = fitArc(xs, ys, idx, i, mid, tol);
        if (f) {
          lo = mid;
          bestFit = f;
        } else hi = mid;
      }
      if (lo !== best) {
        best = lo;
        bestFit = fitArc(xs, ys, idx, i, best, tol);
      }
    }
    // A stretch that a straight line covers within the tolerance stays a line (no shallow arc for a noisy edge).
    if (bestFit && best > i && chordDeviation(xs, ys, idx, i, best).dev > tol) {
      if (i > open) pushLines(open, i);
      pieces.push({ from: i, to: best, bulge: bestFit.bulge });
      i = best;
      open = best;
    } else i++;
  }
  if (open < L) pushLines(open, L);
  return pieces;
}

/** Signed turn at run position k measured `reach` along the run on both sides; 0 when it is no corner. */
function cornerAngle(
  xs: Float64Array, ys: Float64Array, idx: readonly number[], k: number, reach: number, tol: number, cyclic: boolean,
): number {
  const n = idx.length;
  const p = idx[k];
  const px = xs[p], py = ys[p];
  const side = (dir: 1 | -1): { x: number; y: number } | null => {
    let acc = 0;
    let cur = k;
    let cx = px, cy = py;
    const passed: number[] = [];
    for (let steps = 1; steps < n; steps++) {
      let next = cur + dir;
      if (cyclic) next = (next + n) % n;
      else if (next < 0 || next >= n) break;
      const q = idx[next];
      const seg = hypot(xs[q] - cx, ys[q] - cy);
      if (acc + seg >= reach) {
        const t = seg > 0 ? (reach - acc) / seg : 0;
        cx += (xs[q] - cx) * t;
        cy += (ys[q] - cy) * t;
        acc = reach;
        break;
      }
      acc += seg;
      cx = xs[q];
      cy = ys[q];
      passed.push(q);
      cur = next;
    }
    if (acc <= 0) return null;
    // The leg must be straight at this scale (a bump of noise is no corner).
    for (const q of passed) if (distToSegment(xs[q], ys[q], px, py, cx, cy) > tol * 0.5) return null;
    return { x: cx, y: cy };
  };
  const back = side(-1);
  const fwd = side(1);
  if (!back || !fwd) return 0;
  const ux = px - back.x, uy = py - back.y;
  const vx = fwd.x - px, vy = fwd.y - py;
  const lu = hypot(ux, uy), lv = hypot(vx, vy);
  if (!(lu > 0) || !(lv > 0)) return 0;
  const cos = (ux * vx + uy * vy) / (lu * lv);
  const ang = Math.acos(Math.max(-1, Math.min(1, cos)));
  return ang >= CORNER_ANGLE ? ang : 0;
}

/** Corners inside a run (run positions), one per corner region (the sharpest; ties by position along x, y). */
function findCorners(xs: Float64Array, ys: Float64Array, idx: readonly number[], tol: number, cyclic: boolean): number[] {
  const n = idx.length;
  const reach = CORNER_SCALE * tol;
  const angles = new Float64Array(n);
  const lo = cyclic ? 0 : 1;
  const hi = cyclic ? n : n - 1;
  for (let k = lo; k < hi; k++) angles[k] = cornerAngle(xs, ys, idx, k, reach, tol, cyclic);
  const out: number[] = [];
  const better = (a: number, b: number) => {
    if (angles[a] !== angles[b]) return angles[a] > angles[b];
    const pa = idx[a], pb = idx[b];
    return xs[pa] !== xs[pb] ? xs[pa] < xs[pb] : ys[pa] < ys[pb];
  };
  for (let k = lo; k < hi; k++) {
    if (!(angles[k] > 0)) continue;
    // Keep only the sharpest point within `reach` along the run.
    let best = true;
    const p = idx[k];
    for (const dir of [-1, 1] as const) {
      let acc = 0;
      let cur = k;
      for (let steps = 1; steps < n && best; steps++) {
        let next = cur + dir;
        if (cyclic) next = (next + n) % n;
        else if (next < 0 || next >= n) break;
        if (next === k) break;
        const q = idx[next];
        const c = idx[cur];
        acc += hypot(xs[q] - xs[c], ys[q] - ys[c]);
        if (acc > reach) break;
        if (angles[next] > 0 && better(next, k)) best = false;
        cur = next;
      }
    }
    if (best && p >= 0) out.push(k);
  }
  return out;
}

function runKey(xs: Float64Array, ys: Float64Array, idx: readonly number[], reversed: boolean, tol: number): string {
  const parts: string[] = [String(tol)];
  for (let k = 0; k < idx.length; k++) {
    const p = idx[reversed ? idx.length - 1 - k : k];
    parts.push(`${xs[p]},${ys[p]}`);
  }
  return parts.join(';');
}

function lexLess(xs: Float64Array, ys: Float64Array, a: number, b: number): boolean {
  return xs[a] !== xs[b] ? xs[a] < xs[b] : ys[a] < ys[b];
}

/**
 * Plan for one straight run (its two ends stay). Shared runs are planned in a canonical direction so two lines with
 * the same points there get the same result.
 */
function planRun(xs: Float64Array, ys: Float64Array, idx: number[], tol: number, fitArcs: boolean, cache?: Map<string, RunPlan>): RunPiece[] {
  const reversed = lexLess(xs, ys, idx[idx.length - 1], idx[0]);
  const canon = reversed ? idx.slice().reverse() : idx;
  const key = cache ? runKey(xs, ys, idx, reversed, tol) : '';
  let plan = cache?.get(key);
  if (!plan) {
    // Corners inside the run split it further (judged only on the run's own points, so shared runs agree).
    const corners = findCorners(xs, ys, canon, tol, false);
    const cuts = [0, ...corners, canon.length - 1];
    const pieces: RunPiece[] = [];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const sub = canon.slice(cuts[c], cuts[c + 1] + 1);
      for (const piece of planStraightRun(xs, ys, sub, tol, fitArcs)) {
        pieces.push({ from: piece.from + cuts[c], to: piece.to + cuts[c], bulge: piece.bulge });
      }
    }
    plan = pieces;
    cache?.set(key, plan);
  }
  if (!reversed) return plan.map((p) => ({ ...p }));
  // Map back: canonical position q is run position (L - q); a reversed arc has the opposite bulge.
  const L = idx.length - 1;
  return plan.map((p) => ({ from: L - p.to, to: L - p.from, bulge: -p.bulge })).reverse();
}

/** Simplify one polyline within `tolerance`. Never returns a closed line with fewer than 3 points. */
export function simplifyPathWithinTolerance(input: SimplifyPathInput, opts: SimplifyPathOptions): SimplifyPathResult {
  const { vertices, closed } = input;
  const n = vertices.length;
  const tol = opts.tolerance;
  const unchanged = (): SimplifyPathResult => ({
    vertices: vertices.map((v) => ({ ...v })),
    kept: vertices.map((_, i) => i),
    maxDeviation: 0,
    removed: 0,
  });
  if (!(tol > 0) || n < 3) return unchanged();
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = vertices[i].x;
    ys[i] = vertices[i].y;
  }
  const segCount = closed ? n : n - 1;
  const isArc = (s: number) => Math.abs(vertices[s].bulge ?? 0) > 1e-12;
  const anchor = new Uint8Array(n);
  if (!closed) {
    anchor[0] = 1;
    anchor[n - 1] = 1;
  }
  for (const f of input.fixed ?? []) if (f >= 0 && f < n) anchor[f] = 1;
  for (let s = 0; s < segCount; s++) {
    if (isArc(s)) {
      anchor[s] = 1;
      anchor[(s + 1) % n] = 1;
    }
  }
  let anchors: number[] = [];
  for (let i = 0; i < n; i++) if (anchor[i]) anchors.push(i);
  if (closed && anchors.length === 0) {
    // A closed outline without fixed points: its own corners are the ends of the runs; else the point furthest away.
    const all = Array.from({ length: n }, (_, i) => i);
    const corners = findCorners(xs, ys, all, tol, true);
    if (corners.length >= 1) anchors = corners.slice().sort((a, b) => a - b);
    if (anchors.length === 0) {
      // No corner: the left-most point (ties by y), so every copy of the same loop starts at the same place.
      let first = 0;
      for (let i = 1; i < n; i++) if (lexLess(xs, ys, i, first)) first = i;
      anchors = [first];
    }
  }
  if (closed && anchors.length < 2) {
    // A closed outline needs ends to walk between: thirds of the way round (arcs of 120° at most).
    const a = anchors[0];
    anchors = [a, (a + Math.round(n / 3)) % n, (a + Math.round((2 * n) / 3)) % n]
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .sort((x, y) => x - y);
  }
  const fitArcs = opts.fitArcs ?? true;
  /** Walk the line from anchor to anchor; arcs stay, straight runs are planned. */
  const piecesFor = (ends: readonly number[]): { pieces: RunPiece[]; runs: number[][] } => {
    const pieces: RunPiece[] = [];
    const runs: number[][] = [];
    for (let k = 0; k < ends.length; k++) {
      const a = ends[k];
      const bRaw = k + 1 < ends.length ? ends[k + 1] : closed ? ends[0] + n : -1;
      if (bRaw < 0) break;
      // An arc segment starts at an anchor, so it is always a whole stretch.
      if (bRaw - a === 1 && isArc(a % n)) {
        pieces.push({ from: a % n, to: bRaw % n, bulge: vertices[a % n].bulge ?? 0 });
        continue;
      }
      const idx: number[] = [];
      for (let i = a; i <= bRaw; i++) idx.push(i % n);
      runs.push(idx);
      if (idx.length <= 2) {
        pieces.push({ from: idx[0], to: idx[idx.length - 1], bulge: 0 });
        continue;
      }
      for (const p of planRun(xs, ys, idx, tol, fitArcs, opts.runCache)) {
        pieces.push({ from: idx[p.from], to: idx[p.to], bulge: p.bulge });
      }
    }
    return { pieces, runs };
  };
  let { pieces: outPieces, runs } = piecesFor(anchors);
  if (closed && outPieces.length < 3) {
    // Only two points would be left: keep also the point furthest from the chord of the longest stretch.
    const longest = runs.reduce((best, r) => (r.length > best.length ? r : best), runs[0] ?? []);
    if (longest.length > 2) {
      const { at } = chordDeviation(xs, ys, longest, 0, longest.length - 1);
      const extra = longest[at > 0 ? at : longest.length >> 1];
      ({ pieces: outPieces, runs } = piecesFor([...anchors, extra].sort((x, y) => x - y)));
    }
  }
  // Build the new point list
  const kept: number[] = [];
  const out: PolylineVertex[] = [];
  for (const piece of outPieces) {
    kept.push(piece.from);
    const v = vertices[piece.from];
    const nv: PolylineVertex = { ...v, x: v.x, y: v.y };
    if (piece.bulge) nv.bulge = piece.bulge;
    else delete nv.bulge;
    out.push(nv);
  }
  if (!closed) {
    const last = vertices[n - 1];
    const lv: PolylineVertex = { ...last };
    kept.push(n - 1);
    out.push(lv);
  }
  if ((closed && out.length < 3) || out.length >= n) return unchanged();
  if (closed) {
    // Keep the original start point first when it stays (the loop itself is the same either way).
    let start = 0;
    for (let k = 1; k < kept.length; k++) if (kept[k] < kept[start]) start = k;
    if (start > 0) {
      kept.push(...kept.splice(0, start));
      out.push(...out.splice(0, start));
    }
  }
  const maxDeviation = measureDeviation(vertices, closed, out, kept);
  if (!(maxDeviation <= tol * (1 + 1e-9))) return unchanged();
  return { vertices: out, kept, maxDeviation, removed: n - out.length };
}

/**
 * Largest distance between the original line and a simplified one made of its own points `kept` (in order), along
 * the whole length of both. Each new piece is compared with the original stretch it replaces.
 */
export function measureDeviation(
  original: readonly PolylineVertex[], closed: boolean, simplified: readonly PolylineVertex[], kept: readonly number[],
): number {
  const n = original.length;
  const pieces = closed ? kept.length : kept.length - 1;
  let worst = 0;
  for (let k = 0; k < pieces; k++) {
    const from = kept[k];
    const to = k + 1 < kept.length ? kept[k + 1] : kept[0];
    const span = (to - from + n) % n || (closed ? n : 0);
    if (span <= 1) continue; // the original segment itself
    const a = simplified[k];
    const b = simplified[(k + 1) % simplified.length];
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) <= 1e-12) {
      for (let s = 1; s < span; s++) {
        const p = original[(from + s) % n];
        const d = distToSegment(p.x, p.y, a.x, a.y, b.x, b.y);
        if (d > worst) worst = d;
      }
      continue;
    }
    // Arc piece: centre and radius from the bulge
    const chord = hypot(b.x - a.x, b.y - a.y);
    const theta = 4 * Math.atan(Math.abs(bulge));
    const r = chord / (2 * Math.sin(theta / 2));
    const apothem = (chord / 2) * ((1 - bulge * bulge) / (2 * bulge));
    const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * apothem;
    const cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * apothem;
    for (let s = 0; s < span; s++) {
      const p = original[(from + s) % n];
      const q = original[(from + s + 1) % n];
      if (s > 0) {
        const radial = Math.abs(hypot(p.x - cx, p.y - cy) - r);
        if (radial > worst) worst = radial;
      }
      const inside = r - distToSegment(cx, cy, p.x, p.y, q.x, q.y);
      if (inside > worst) worst = inside;
    }
  }
  return worst;
}

/** Proper crossing of segments ab and cd (touching at an end or overlapping on a line does not count). */
export function segmentsCross(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const o = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(a, b, c);
  const d2 = o(a, b, d);
  const d3 = o(c, d, a);
  const d4 = o(c, d, b);
  const scale = Math.max(Math.abs(b.x - a.x) + Math.abs(b.y - a.y), Math.abs(d.x - c.x) + Math.abs(d.y - c.y), 1e-300);
  const eps = 1e-12 * scale * scale;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}
