import { Point2D, PolylineVertex } from './types';

/**
 * Exact area and length of curved outlines: the one place every area or perimeter the user sees is computed
 * (area-polylinjebuer-01). Sampling arcs into short chords made circles 0.16 % too small.
 *
 * - Polyline bulge segments (DXF group 42): exact circular segment and arc length.
 * - Ellipses: exact area and an exact perimeter from the arithmetic-geometric mean.
 * - Elliptical arcs: length by adaptive Gauss-Legendre quadrature to 1e-13 relative.
 * - Splines (no closed form): {@link measureSampledCurve} refines and extrapolates until the estimate is within
 *   {@link SPLINE_MEASURE_TOLERANCE}, independent of the zoom.
 */

/** Relative accuracy promised for spline area and length (checked, not assumed). */
export const SPLINE_MEASURE_TOLERANCE = 1e-8;

/** θ − sin θ without cancellation for small θ (series below 1e-2 rad). */
function thetaMinusSin(theta: number): number {
  if (Math.abs(theta) < 1e-2) {
    const t2 = theta * theta;
    return theta * t2 * (1 / 6 - t2 * (1 / 120 - t2 * (1 / 5040 - t2 / 362880)));
  }
  return theta - Math.sin(theta);
}

/**
 * Signed area between a bulge arc and its chord. Positive bulge (counter-clockwise arc) adds area to the left-hand
 * (counter-clockwise) region, so `shoelace(vertices) + Σ bulgeSegmentArea` is the exact signed area.
 */
export function bulgeSegmentArea(chord: number, bulge: number): number {
  if (!bulge || !(chord > 0) || !Number.isFinite(bulge)) return 0;
  const b = Math.abs(bulge);
  const theta = 4 * Math.atan(b);
  // R = c (1 + b²) / (4 b); A = R² (θ − sin θ) / 2
  const radius = (chord * (1 + b * b)) / (4 * b);
  const area = 0.5 * radius * radius * thetaMinusSin(theta);
  return bulge > 0 ? area : -area;
}

/** Arc length of a bulge segment over a chord of length `chord`. */
export function bulgeArcLength(chord: number, bulge: number): number {
  if (!(chord > 0)) return 0;
  const b = Math.abs(bulge || 0);
  if (!(b > 1e-12) || !Number.isFinite(b)) return chord;
  // L = R θ = c (1 + b²) atan(b) / b
  return (chord * (1 + b * b) * Math.atan(b)) / b;
}

/** Vertices that are closer than this are one point (as decomposePolyline). */
const SAME_POINT = 1e-9;

/**
 * Exact signed area of a polyline with bulges (positive counter-clockwise). An open polyline is closed by a
 * straight chord. Self-intersecting outlines give the same signed sum of lobes as the sampled outline did.
 * Shifted to the first vertex, so coordinates far from the origin keep their precision.
 */
export function polylineSignedArea(vertices: readonly PolylineVertex[], closed = true): number {
  const n = vertices.length;
  if (n < 2) return 0;
  const ox = vertices[0].x;
  const oy = vertices[0].y;
  let twice = 0;
  let segments = 0;
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const ax = a.x - ox, ay = a.y - oy, bx = b.x - ox, by = b.y - oy;
    twice += ax * by - bx * ay;
    if (a.bulge) {
      const chord = Math.hypot(bx - ax, by - ay);
      if (chord >= SAME_POINT) segments += bulgeSegmentArea(chord, a.bulge);
    }
  }
  // An open polyline closes with a straight chord back to the first vertex: (0, 0) in local coordinates adds nothing.
  return twice * 0.5 + segments;
}

/**
 * The polyline is a closed boundary: closed by its flag, or with three vertices or more whose ends meet within
 * `endTolerance`. Two vertices are enough when a segment is an arc: a circle of two half arcs (how many DXF files
 * bring circles in) or one arc and its chord (hatch-to-buer-01). Two vertices without an arc enclose nothing.
 */
export function polylineIsClosedLoop(vertices: readonly PolylineVertex[], closed: boolean, endTolerance = 1e-3): boolean {
  const n = vertices.length;
  if (n >= 3) {
    if (closed) return true;
    const a = vertices[0], b = vertices[n - 1];
    return Math.hypot(a.x - b.x, a.y - b.y) <= endTolerance;
  }
  if (n !== 2 || !closed) return false;
  const [a, b] = vertices;
  return Math.hypot(a.x - b.x, a.y - b.y) >= SAME_POINT && vertices.some((v) => Number.isFinite(v.bulge) && Math.abs(v.bulge!) > 1e-12);
}

/** Exact enclosed area of a polyline with bulges (always ≥ 0). */
export function polylineArea(vertices: readonly PolylineVertex[], closed = true): number {
  return Math.abs(polylineSignedArea(vertices, closed));
}

/** Exact length of a polyline with bulges. */
export function polylineExactLength(vertices: readonly PolylineVertex[], closed: boolean): number {
  const n = vertices.length;
  if (n < 2) return 0;
  const count = closed ? n : n - 1;
  let total = 0;
  for (let i = 0; i < count; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < SAME_POINT) continue;
    total += a.bulge ? bulgeArcLength(chord, a.bulge) : chord;
  }
  return total;
}

/** Exact area of an ellipse. */
export function ellipseArea(rx: number, ry: number): number {
  return Math.PI * Math.abs(rx) * Math.abs(ry);
}

/**
 * Exact perimeter of a full ellipse (complete elliptic integral of the second kind by the arithmetic-geometric
 * mean, converges to machine precision in a few steps): P = 2π/M(a,b) · (a² − Σ 2ⁿ⁻¹ cₙ²).
 */
export function ellipseExactPerimeter(rx: number, ry: number): number {
  let a = Math.max(Math.abs(rx), Math.abs(ry));
  let b = Math.min(Math.abs(rx), Math.abs(ry));
  if (!(a > 0)) return 0;
  if (!(b > 0)) return 4 * a;
  const a0 = a;
  let sum = 0.5 * (a * a - b * b); // 2⁻¹ c₀²
  let pow = 0.5;
  for (let i = 0; i < 40; i++) {
    const c = 0.5 * (a - b);
    const an = 0.5 * (a + b);
    const bn = Math.sqrt(a * b);
    pow *= 2;
    sum += pow * c * c;
    a = an;
    b = bn;
    if (Math.abs(a - b) <= 1e-16 * a0) break;
  }
  return ((2 * Math.PI) / ((a + b) * 0.5)) * (a0 * a0 - sum);
}

const GL_X = [
  -0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
  0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363,
];
const GL_W = [
  0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
  0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
];

/** ∫ f over [a, b] by composite 8-point Gauss-Legendre, doubling the panels until it agrees to `tol`. */
function integrate(f: (t: number) => number, a: number, b: number, tol = 1e-13): number {
  const panel = (lo: number, hi: number) => {
    const h = 0.5 * (hi - lo);
    const m = 0.5 * (hi + lo);
    let s = 0;
    for (let k = 0; k < 8; k++) s += GL_W[k] * f(m + h * GL_X[k]);
    return s * h;
  };
  let panels = 4;
  let prev = NaN;
  for (let round = 0; round < 12; round++) {
    let s = 0;
    const step = (b - a) / panels;
    for (let i = 0; i < panels; i++) s += panel(a + i * step, a + (i + 1) * step);
    if (Math.abs(s - prev) <= tol * Math.abs(s)) return s;
    prev = s;
    panels *= 2;
  }
  return prev;
}

/** Exact (to 1e-13) length of an elliptical arc between parameters t0 and t1 (radians, counter-clockwise). */
export function ellipticalArcLength(rx: number, ry: number, t0: number, t1: number): number {
  const a = Math.abs(rx), b = Math.abs(ry);
  if (t1 < t0) [t0, t1] = [t1, t0];
  if (Math.abs(a - b) <= 1e-15 * Math.max(a, b)) return a * (t1 - t0);
  return integrate((t) => Math.hypot(a * Math.sin(t), b * Math.cos(t)), t0, t1);
}

/** Signed area of a closed point loop (positive counter-clockwise), shifted to its first point. */
function shoelace(points: readonly Point2D[]): number {
  const n = points.length;
  if (n < 3) return 0;
  const ox = points[0].x, oy = points[0].y;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    s += (a.x - ox) * (b.y - oy) - (b.x - ox) * (a.y - oy);
  }
  return s * 0.5;
}

function pathLength(points: readonly Point2D[], closed: boolean): number {
  let s = 0;
  const n = points.length;
  for (let i = 0; i + 1 < n; i++) s += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  if (closed && n > 2) s += Math.hypot(points[0].x - points[n - 1].x, points[0].y - points[n - 1].y);
  return s;
}

export interface CurveMeasure {
  /** Signed area (closed curves only; 0 when open). */
  signedArea: number;
  length: number;
  /** Estimated relative error of the result. */
  error: number;
}

/**
 * Area and length of a smooth curve that `sample(k)` samples uniformly in its parameter with `k` steps per span
 * (splines). Chord error falls as 1/k², so two samplings extrapolate (Richardson); the step count doubles until two
 * extrapolations agree within {@link SPLINE_MEASURE_TOLERANCE}; the extrapolated error then falls 16× per doubling,
 * so the result is about a fifteenth of that change from the true value. Zoom never enters.
 */
export function measureSampledCurve(
  sample: (stepsPerSpan: number) => readonly Point2D[],
  closed: boolean,
  startSteps = 16,
  maxSteps = 4096,
  /** Work limit: no sampling beyond this many points (a 2 000-point spline still measures in well under a second). */
  maxPoints = 1 << 18,
): CurveMeasure {
  let lastCount = 0;
  const measure = (k: number) => {
    const pts = sample(k);
    lastCount = pts.length;
    return { area: closed ? shoelace(pts) : 0, length: pathLength(pts, closed) };
  };
  let k = startSteps;
  let coarse = measure(k);
  let fine = measure(2 * k);
  let prev: { area: number; length: number } | null = null;
  let best = { area: fine.area, length: fine.length };
  let error = 1;
  while (true) {
    const extra = {
      area: (4 * fine.area - coarse.area) / 3,
      length: (4 * fine.length - coarse.length) / 3,
    };
    if (prev) {
      const ea = Math.abs(extra.area - prev.area) / Math.max(Math.abs(extra.area), 1e-300);
      const el = Math.abs(extra.length - prev.length) / Math.max(extra.length, 1e-300);
      error = closed ? Math.max(ea, el) : el;
      best = extra;
      if (error <= SPLINE_MEASURE_TOLERANCE) break;
    }
    prev = extra;
    k *= 2;
    // The next sampling has 2k steps per span, about twice the points of the last one.
    if (2 * k > maxSteps || lastCount * 2 > maxPoints) {
      best = extra;
      break;
    }
    coarse = fine;
    fine = measure(2 * k);
  }
  return { signedArea: closed ? best.area : 0, length: best.length, error };
}

/** Signed angle the samples sweep around `center` (closed: back to the first sample too). */
export function sweepFromSamples(center: Point2D, pts: readonly Point2D[], closed = false): number {
  const n = pts.length;
  let sweep = 0;
  const steps = closed ? n : n - 1;
  for (let i = 0; i < steps; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    const ux = p.x - center.x, uy = p.y - center.y, vx = q.x - center.x, vy = q.y - center.y;
    sweep += Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  }
  return sweep;
}

/** Length of a run of samples (closed: back to the first). */
export function samplesLength(pts: readonly Point2D[], closed = false): number {
  return pathLength(pts, closed);
}

/**
 * Signed area between a circular arc and its chord, from the arc's own sample points (any start angle convention):
 * the swept angle is summed from the samples, so a parser's choice of angle direction does not matter.
 * `closed` treats the samples as a full circle.
 */
export function circularSegmentFromSamples(center: Point2D, radius: number, pts: readonly Point2D[], closed = false): number {
  if (pts.length < 2 || !(radius > 0)) return 0;
  const sweep = sweepFromSamples(center, pts, closed);
  const area = 0.5 * radius * radius * thetaMinusSin(Math.abs(sweep));
  return sweep >= 0 ? area : -area;
}

/** As {@link circularSegmentFromSamples} for an elliptical arc (local frame: rotate back and scale to a unit circle). */
export function ellipticalSegmentFromSamples(
  center: Point2D,
  rx: number,
  ry: number,
  rotation: number,
  pts: readonly Point2D[],
  closed = false,
): number {
  const n = pts.length;
  if (n < 2 || !(rx > 0) || !(ry > 0)) return 0;
  const c = Math.cos(-rotation), s = Math.sin(-rotation);
  const local = (p: Point2D) => {
    const dx = p.x - center.x, dy = p.y - center.y;
    return { x: (dx * c - dy * s) / rx, y: (dx * s + dy * c) / ry };
  };
  let sweep = 0;
  const steps = closed ? n : n - 1;
  let p = local(pts[0]);
  for (let i = 0; i < steps; i++) {
    const q = local(pts[(i + 1) % n]);
    sweep += Math.atan2(p.x * q.y - p.y * q.x, p.x * q.x + p.y * q.y);
    p = q;
  }
  const area = 0.5 * rx * ry * thetaMinusSin(Math.abs(sweep));
  return sweep >= 0 ? area : -area;
}

/** Exact length of an elliptical arc given by its samples (local parameter angles from the samples). */
export function ellipticalLengthFromSamples(
  center: Point2D,
  rx: number,
  ry: number,
  rotation: number,
  pts: readonly Point2D[],
  closed = false,
): number {
  const n = pts.length;
  if (n < 2 || !(rx > 0) || !(ry > 0)) return 0;
  const c = Math.cos(-rotation), s = Math.sin(-rotation);
  const local = (p: Point2D) => {
    const dx = p.x - center.x, dy = p.y - center.y;
    return { x: (dx * c - dy * s) / rx, y: (dx * s + dy * c) / ry };
  };
  const first = local(pts[0]);
  const sweep = sweepFromSamples({ x: 0, y: 0 }, pts.map(local), closed);
  const t0 = Math.atan2(first.y, first.x);
  return sweep >= 0 ? ellipticalArcLength(rx, ry, t0, t0 + sweep) : ellipticalArcLength(rx, ry, t0 + sweep, t0);
}

/** Signed area of an open run of samples closed by its chord (what the samples alone contribute beyond the chord). */
export function sampledSegmentArea(pts: readonly Point2D[]): number {
  return shoelace(pts);
}

// ---------------------------------------------------------------------------------------------------------------
// Exact areas for fills (HATCH, GRADIENT, REGION), whose loops are stored as sampled points.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The exact area and length of one stored fill loop, kept beside its sampled points. The ratios survive moves,
 * rotations, mirroring and scaling (any affine map keeps area ratios; similarity maps keep length ratios), so no
 * edit command needs to know about it. Fingerprints taken at the same time detect any other change to the points,
 * and the loop then falls back to its sampled area.
 */
export interface ExactLoopArea {
  /** Exact signed area ÷ signed area of the stored points. */
  r: number;
  /** Exact length ÷ length of the stored points. */
  l?: number;
  /** Number of stored points. */
  n: number;
  /** Affine-invariant fingerprint (triangle area ÷ loop area at fixed point indices). */
  f: number[];
  /** Similarity-invariant fingerprint (distance ratios at fixed point indices), guards `l`. */
  g?: number[];
}

const FINGERPRINTS = 8;
const FINGERPRINT_TOL = 1e-6;

function indexTriple(n: number, k: number): [number, number, number] {
  const off = Math.floor((k * n) / (3 * FINGERPRINTS));
  return [off % n, (off + Math.floor(n / 3)) % n, (off + Math.floor((2 * n) / 3)) % n];
}

function affinePrint(loop: readonly Point2D[], area: number, out: number[]): void {
  const n = loop.length;
  for (let k = 0; k < FINGERPRINTS; k++) {
    const [i, j, m] = indexTriple(n, k);
    const a = loop[i], b = loop[j], c = loop[m];
    out[k] = (0.5 * ((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y))) / area;
  }
}

function similarityPrint(loop: readonly Point2D[], out: number[]): boolean {
  const n = loop.length;
  for (let k = 0; k < FINGERPRINTS; k++) {
    const [i, j, m] = indexTriple(n, k);
    const a = loop[i], b = loop[j], c = loop[m];
    const d2 = Math.hypot(c.x - a.x, c.y - a.y);
    if (!(d2 > 0)) return false;
    out[k] = Math.hypot(b.x - a.x, b.y - a.y) / d2;
  }
  return true;
}

/**
 * Tag a sampled loop with its exact signed area (and length, when known). Returns null when the loop is too small
 * or the exact value is not close to the sampled one (then the samples are not of this outline).
 */
export function tagExactLoop(loop: readonly Point2D[], exactSignedArea: number, exactLength?: number): ExactLoopArea | null {
  const n = loop.length;
  if (n < 3 || !Number.isFinite(exactSignedArea)) return null;
  const sampled = shoelace(loop);
  if (!(Math.abs(sampled) > 0)) return null;
  const r = exactSignedArea / sampled;
  // Sampling never changes an area by half; a larger ratio means the value belongs to something else.
  if (!(r > 0.5 && r < 2)) return null;
  const f = new Array<number>(FINGERPRINTS);
  affinePrint(loop, sampled, f);
  const tag: ExactLoopArea = { r, n, f };
  if (exactLength !== undefined && Number.isFinite(exactLength)) {
    const len = pathLength(loop, true);
    const g = new Array<number>(FINGERPRINTS);
    if (len > 0 && similarityPrint(loop, g)) {
      tag.l = exactLength / len;
      tag.g = g;
    }
  }
  return tag;
}

const scratch: number[] = new Array<number>(FINGERPRINTS);

function tagMatches(loop: readonly Point2D[], tag: ExactLoopArea, sampled: number): boolean {
  // A tag read from a file is untrusted: the ratio must be one sampling can give.
  if (typeof tag !== 'object' || tag === null || tag.n !== loop.length || !Array.isArray(tag.f) || tag.f.length !== FINGERPRINTS) return false;
  if (!(tag.r > 0.5 && tag.r < 2)) return false;
  if (!(Math.abs(sampled) > 0)) return false;
  affinePrint(loop, sampled, scratch);
  for (let k = 0; k < FINGERPRINTS; k++) if (!(Math.abs(scratch[k] - tag.f[k]) <= FINGERPRINT_TOL)) return false;
  return true;
}

/** The tag still describes these points (no edit other than an affine map since it was taken). */
export function exactLoopTagFits(loop: readonly Point2D[], tag?: ExactLoopArea | null): boolean {
  return Boolean(tag) && tagMatches(loop, tag!, shoelace(loop));
}

/** Exact signed area of a stored fill loop, or its sampled area when the tag is missing or no longer fits. */
export function exactLoopSignedArea(loop: readonly Point2D[], tag?: ExactLoopArea | null): number {
  const sampled = shoelace(loop);
  if (!tag || !tagMatches(loop, tag, sampled)) return sampled;
  return sampled * tag.r;
}

/** Exact length of a stored fill loop, or the length of its points when the tag cannot vouch for it. */
export function exactLoopLength(loop: readonly Point2D[], tag?: ExactLoopArea | null): number {
  const len = pathLength(loop, true);
  if (!tag || !(typeof tag.l === 'number' && tag.l > 0.5 && tag.l < 2) || !Array.isArray(tag.g) || tag.g.length !== FINGERPRINTS) return len;
  if (!tagMatches(loop, tag, shoelace(loop))) return len;
  if (!similarityPrint(loop, scratch)) return len;
  for (let k = 0; k < FINGERPRINTS; k++) if (!(Math.abs(scratch[k] - tag.g[k]) <= FINGERPRINT_TOL)) return len;
  return len * tag.l;
}

/** Tags for every loop of a fill, or undefined when no loop has one (nothing to store). */
export function compactExactLoops(tags: readonly (ExactLoopArea | null | undefined)[]): (ExactLoopArea | null)[] | undefined {
  return tags.some(Boolean) ? tags.map((t) => t ?? null) : undefined;
}

/**
 * Collects, while a reader samples a boundary loop edge by edge (DXF/DWG hatch boundaries), how far each curved
 * edge's exact area and length differ from its samples; `tag` then gives the loop's exact-area tag.
 */
export function exactLoopBuilder() {
  let area = 0;
  let length = 0;
  const add = (samples: readonly Point2D[], exactSegment: number, exactLength: number) => {
    area += exactSegment - shoelace(samples);
    length += exactLength - pathLength(samples, false);
  };
  return {
    /** A bulge arc over the chord p1 → p2, sampled as `samples` (from p1 to p2). */
    bulge(p1: Point2D, p2: Point2D, bulge: number, samples: readonly Point2D[]) {
      const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      add(samples, bulgeSegmentArea(chord, bulge), bulgeArcLength(chord, bulge));
    },
    /** A circular arc edge, sampled in its direction of travel. */
    arc(center: Point2D, radius: number, samples: readonly Point2D[]) {
      add(samples, circularSegmentFromSamples(center, radius, samples), radius * Math.abs(sweepFromSamples(center, samples)));
    },
    /** A whole circle whose samples close on themselves (first point not repeated). */
    circle(center: Point2D, radius: number, samples: readonly Point2D[]) {
      const sign = sweepFromSamples(center, samples, true) >= 0 ? 1 : -1;
      area += sign * Math.PI * radius * radius - shoelace(samples);
      length += 2 * Math.PI * radius - pathLength(samples, true);
    },
    /** An elliptical arc (or a whole ellipse with its first point repeated at the end). */
    ellipse(center: Point2D, rx: number, ry: number, rotation: number, samples: readonly Point2D[]) {
      add(
        samples,
        ellipticalSegmentFromSamples(center, rx, ry, rotation, samples),
        ellipticalLengthFromSamples(center, rx, ry, rotation, samples),
      );
    },
    /** Exact-area tag for the finished loop, or null when it has no curved edge. */
    tag(loop: readonly Point2D[]): ExactLoopArea | null {
      if (area === 0 && length === 0) return null;
      return tagExactLoop(loop, shoelace(loop) + area, pathLength(loop, true) + length);
    },
  };
}
