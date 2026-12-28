/**
 * Exact 2D spline geometry operations (NURBS Boehm knot insertion, exact arc-length
 * Gauss-Legendre integration, exact tangent extension, and shape-preserving fit-point
 * reconstruction) shared by LENGTHEN, BREAK, TRIM, and EXTEND.
 *
 * Pure 2D geometry, zero external dependencies.
 */
import { EPS, type Point2D } from './types';
import { dist } from './vec';
import { sampleSpline } from './curves';
import { sampleNurbsCurve } from './curves2d';
import { measureSampledCurve } from './exactMeasure';

export interface SplineGeomInput {
  points: readonly Point2D[];
  closed: boolean;
  mode?: 'fit' | 'cv';
  degree?: number;
  knots?: readonly number[];
  weights?: readonly number[];
}

export interface SplineGeomResult {
  points: Point2D[];
  closed: boolean;
  mode: 'fit' | 'cv';
  degree: number;
  knots?: number[];
  weights?: number[];
}

export interface NurbsData {
  degree: number;
  points: Point2D[];
  knots: number[];
  weights: number[];
  rational: boolean;
}

export interface NurbsSpanArc {
  span: number;
  u0: number;
  u1: number;
  s0: number;
  s1: number;
}

export interface NurbsArcTable {
  spans: NurbsSpanArc[];
  totalLen: number;
  uMin: number;
  uMax: number;
}

// 16-point Gauss-Legendre quadrature nodes and weights on [-1, 1] (symmetric positive halves).
const GL16_X = [
  0.09501250983763744,
  0.2816035507792589,
  0.45801677765722737,
  0.6178762444026438,
  0.755404408355003,
  0.8656312023878318,
  0.9445750230732326,
  0.9894009349916499,
] as const;

const GL16_W = [
  0.1894506104550685,
  0.18260341504492358,
  0.16915651939500254,
  0.14959598881657674,
  0.12462897125553388,
  0.09515851168249279,
  0.062253523938647894,
  0.027152459411754095,
] as const;

const KNOT_EPS = 1e-11;

function finitePt(p: Point2D | undefined): p is Point2D {
  return Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y));
}

function bboxDiag(pts: readonly Point2D[]): number {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) : 0;
}

/**
 * Exact conversion of a centripetal Catmull-Rom fit spline (Desk2D `mode: 'fit'`) into an
 * equivalent clamped piecewise-cubic B-spline (Bezier spans joined by triple interior knots).
 */
export function fitSplineToNurbs(points: readonly Point2D[], closed: boolean, repeatPeriod = false): NurbsData | null {
  const n = points.length;
  if (n < 2) return null;
  for (const p of points) if (!finitePt(p)) return null;
  if (n === 2) {
    if (closed) return null;
    return {
      degree: 1,
      points: [{ x: points[0].x, y: points[0].y }, { x: points[1].x, y: points[1].y }],
      knots: [0, 0, 1, 1],
      weights: [1, 1],
      rational: false,
    };
  }

  const getP = (idx: number): Point2D => {
    if (closed) return points[((idx % n) + n) % n];
    if (idx < 0) return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y };
    if (idx >= n) return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y };
    return points[idx];
  };

  const baseSpans = closed ? n : n - 1;
  const spans = closed && repeatPeriod ? baseSpans * 2 : baseSpans;
  const cvs: Point2D[] = [];
  const sub = (a: Point2D, b: Point2D, s: number): Point2D => ({ x: (a.x - b.x) / s, y: (a.y - b.y) / s });

  for (let i = 0; i < spans; i++) {
    const p0 = getP(i - 1);
    const p1 = getP(i);
    const p2 = getP(i + 1);
    const p3 = getP(i + 2);
    const t0 = 0;
    const t1 = Math.sqrt(Math.max(dist(p0, p1), 1e-4));
    const t2 = t1 + Math.sqrt(Math.max(dist(p1, p2), 1e-4));
    const t3 = t2 + Math.sqrt(Math.max(dist(p2, p3), 1e-4));
    const a = sub(p1, p0, t1 - t0);
    const b = sub(p2, p0, t2 - t0);
    const c = sub(p2, p1, t2 - t1);
    const m1 = { x: a.x - b.x + c.x, y: a.y - b.y + c.y };
    const d = sub(p3, p1, t3 - t1);
    const e = sub(p3, p2, t3 - t2);
    const m2 = { x: c.x - d.x + e.x, y: c.y - d.y + e.y };
    const h = (t2 - t1) / 3;
    if (i === 0) cvs.push({ x: p1.x, y: p1.y });
    cvs.push({ x: p1.x + m1.x * h, y: p1.y + m1.y * h });
    cvs.push({ x: p2.x - m2.x * h, y: p2.y - m2.y * h });
    cvs.push({ x: p2.x, y: p2.y });
  }
  const knots: number[] = [0, 0, 0, 0];
  for (let s = 1; s < spans; s++) knots.push(s, s, s);
  knots.push(spans, spans, spans, spans);
  const weights = new Array<number>(cvs.length).fill(1);
  return { degree: 3, points: cvs, knots, weights, rational: false };
}

/**
 * Validate and normalize a `SplineGeomInput` into canonical `NurbsData`.
 * Returns `null` for malformed knots, non-positive/NaN weights, non-finite points, or zero domain.
 */
export function splineToNurbs(sp: SplineGeomInput, repeatClosedPeriod = false): {
  nurbs: NurbsData;
  period: number;
} | null {
  const n = sp.points.length;
  if (n < 2) return null;
  for (const p of sp.points) if (!finitePt(p)) return null;

  if (sp.mode !== 'cv') {
    const nurbs = fitSplineToNurbs(sp.points, sp.closed, repeatClosedPeriod);
    if (!nurbs) return null;
    const baseSpans = sp.closed ? n : n - 1;
    return { nurbs, period: baseSpans };
  }

  // Validate degree
  const rawDeg = sp.degree ?? 3;
  if (!Number.isFinite(rawDeg) || rawDeg < 1) return null;
  const p = Math.max(1, Math.min(Math.round(rawDeg), n - 1));

  // Validate explicit weights if supplied
  const hasExplicitWeights = Boolean(sp.weights && sp.weights.length > 0);
  if (hasExplicitWeights) {
    if (sp.weights!.length < n) return null;
    for (let i = 0; i < n; i++) {
      const wi = sp.weights![i];
      if (!Number.isFinite(wi) || wi <= 1e-12) return null;
    }
  }
  const baseWeights = hasExplicitWeights
    ? sp.weights!.slice(0, n)
    : new Array<number>(n).fill(1);
  const rational = hasExplicitWeights && baseWeights.some((w) => Math.abs(w - 1) > 1e-9);

  // Validate explicit knots if supplied
  const hasExplicitKnots = Boolean(sp.knots && sp.knots.length > 0);
  if (hasExplicitKnots) {
    const need = n + p + 1;
    if (sp.knots!.length < need) return null;
    const K = sp.knots!.slice(0, need);
    for (let i = 0; i < K.length; i++) {
      if (!Number.isFinite(K[i])) return null;
      if (i > 0 && K[i] < K[i - 1] - 1e-12) return null;
    }
    // Snap tiny numeric noise while rejecting genuinely non-monotonic knots
    for (let i = 1; i < K.length; i++) {
      if (K[i] < K[i - 1]) K[i] = K[i - 1];
    }
    const uMin = K[p];
    const uMax = K[n];
    if (uMax - uMin <= 1e-12) return null;

    const base: NurbsData = {
      degree: p,
      points: sp.points.map((pt) => ({ x: pt.x, y: pt.y })),
      knots: K,
      weights: baseWeights,
      rational,
    };

    if (sp.closed && repeatClosedPeriod) {
      // Clamp to [uMin, uMax] and concatenate a second period for seam-crossing cuts
      const clamped = nurbsExtractSubcurve(base, uMin, uMax);
      if (!clamped) return null;
      const period = uMax - uMin;
      const m = clamped.points.length;
      const extPts = [...clamped.points, ...clamped.points.slice(1).map((pt) => ({ x: pt.x, y: pt.y }))];
      const extW = [...clamped.weights, ...clamped.weights.slice(1)];
      // Replace the last copy of uMax (multiplicity p+1 -> p) and append shifted knots from index 1..m+p
      const extK = [
        ...clamped.knots.slice(0, clamped.knots.length - 1),
        ...clamped.knots.slice(p + 1).map((kv) => kv + period),
      ];
      // Verify exact knot count = extPts.length + p + 1
      if (extK.length === extPts.length + p + 1) {
        return { nurbs: { degree: p, points: extPts, knots: extK, weights: extW, rational }, period };
      }
      return { nurbs: clamped, period };
    }

    return { nurbs: base, period: uMax - uMin };
  }

  // No explicit knots: periodic closed or clamped uniform open
  if (sp.closed && n >= 3) {
    let baseCount = n;
    if (dist(sp.points[0], sp.points[n - 1]) < EPS) baseCount = n - 1;
    if (baseCount < 3) return null;
    const basePts = sp.points.slice(0, baseCount).map((pt) => ({ x: pt.x, y: pt.y }));
    const baseW = baseWeights.slice(0, baseCount);
    const pClosed = Math.max(1, Math.min(Math.round(rawDeg), baseCount - 1));
    const totalCount = repeatClosedPeriod ? baseCount * 2 + pClosed : baseCount + pClosed;
    const ptsOut: Point2D[] = [];
    const wOut: number[] = [];
    for (let i = 0; i < totalCount; i++) {
      const idx = i % baseCount;
      ptsOut.push({ x: basePts[idx].x, y: basePts[idx].y });
      wOut.push(baseW[idx]);
    }
    const K: number[] = [];
    for (let i = 0; i <= totalCount + pClosed; i++) K.push(i);
    return {
      nurbs: { degree: pClosed, points: ptsOut, knots: K, weights: wOut, rational },
      period: baseCount,
    };
  }

  // Standard clamped uniform open B-spline
  const interior = n - p;
  const K: number[] = [];
  for (let i = 0; i <= p; i++) K.push(0);
  for (let i = 1; i < interior; i++) K.push(i);
  for (let i = 0; i <= p; i++) K.push(Math.max(1, interior));
  return {
    nurbs: {
      degree: p,
      points: sp.points.map((pt) => ({ x: pt.x, y: pt.y })),
      knots: K,
      weights: baseWeights,
      rational,
    },
    period: Math.max(1, interior),
  };
}

/** Find active knot span `k` in `[p, n - 1]` for `u` inside `[K[p], K[n]]` with `K[k + 1] > K[k]`. */
function findKnotSpan(nurbs: NurbsData, u: number): number {
  const { degree: p, points, knots: K } = nurbs;
  const n = points.length;
  const uMin = K[p];
  const uMax = K[n];
  if (u <= uMin) {
    for (let k = p; k < n; k++) if (K[k + 1] - K[k] > 1e-12) return k;
    return p;
  }
  if (u >= uMax) {
    for (let k = n - 1; k >= p; k--) if (K[k + 1] - K[k] > 1e-12) return k;
    return n - 1;
  }
  let lo = p;
  let hi = n;
  let mid = (lo + hi) >> 1;
  while (u < K[mid] || u >= K[mid + 1]) {
    if (u < K[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
    if (hi - lo <= 1) break;
  }
  while (mid < n - 1 && K[mid + 1] <= u) mid++;
  while (mid > p && K[mid] > u) mid--;
  if (K[mid + 1] - K[mid] <= 1e-12) {
    for (let k = mid; k < n; k++) if (K[k + 1] - K[k] > 1e-12) return k;
    for (let k = mid; k >= p; k--) if (K[k + 1] - K[k] > 1e-12) return k;
  }
  return mid;
}

/**
 * Evaluate exact 2D NURBS position `C(u)` and exact first derivative `C'(u)` at parameter `u`
 * (optionally forcing a specific knot span `spanOverride` for one-sided limits at `C^0` joins).
 */
export function evalNurbsPointAndDeriv(
  nurbs: NurbsData,
  u: number,
  spanOverride?: number,
): { point: Point2D; deriv: Point2D } {
  const { degree: p, points, knots: K, weights: W } = nurbs;
  const n = points.length;
  const span = spanOverride ?? findKnotSpan(nurbs, u);

  // Scale weights in this span for numerical stability
  let spanMaxW = 0;
  for (let j = 0; j <= p; j++) {
    const idx = Math.max(0, Math.min(n - 1, j + span - p));
    if (W[idx] > spanMaxW) spanMaxW = W[idx];
  }
  const invMaxW = spanMaxW > 0 ? 1 / spanMaxW : 1;

  // Homogeneous points on local span
  const px = new Array<number>(p + 1);
  const py = new Array<number>(p + 1);
  const pw = new Array<number>(p + 1);
  for (let j = 0; j <= p; j++) {
    const idx = Math.max(0, Math.min(n - 1, j + span - p));
    const w = W[idx] * invMaxW;
    px[j] = points[idx].x * w;
    py[j] = points[idx].y * w;
    pw[j] = w;
  }

  // Exact homogeneous derivative control points Q^w_0 .. Q^w_{p-1} (degree p - 1)
  const qx = new Array<number>(p);
  const qy = new Array<number>(p);
  const qw = new Array<number>(p);
  for (let j = 0; j < p; j++) {
    const idx = span - p + j;
    const denom = K[idx + p + 1] - K[idx + 1];
    if (denom > 1e-15) {
      const scale = p / denom;
      qx[j] = (px[j + 1] - px[j]) * scale;
      qy[j] = (py[j + 1] - py[j]) * scale;
      qw[j] = (pw[j + 1] - pw[j]) * scale;
    } else {
      qx[j] = 0;
      qy[j] = 0;
      qw[j] = 0;
    }
  }

  // De Boor for C^w(u) (degree p)
  const hx = px.slice();
  const hy = py.slice();
  const hw = pw.slice();
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const left = K[j + span - p];
      const right = K[j + 1 + span - r];
      const denom = right - left;
      const alpha = denom > 1e-15 ? (u - left) / denom : 0;
      const oma = 1 - alpha;
      hx[j] = hx[j - 1] * oma + hx[j] * alpha;
      hy[j] = hy[j - 1] * oma + hy[j] * alpha;
      hw[j] = hw[j - 1] * oma + hw[j] * alpha;
    }
  }

  // De Boor for C^w'(u) (degree p - 1) on K' = K[1..] with active span k' = span - 1
  const q = p - 1;
  for (let r = 1; r <= q; r++) {
    for (let j = q; j >= r; j--) {
      const left = K[j + span - p + 1];
      const right = K[j + 1 + span - r];
      const denom = right - left;
      const alpha = denom > 1e-15 ? (u - left) / denom : 0;
      const oma = 1 - alpha;
      qx[j] = qx[j - 1] * oma + qx[j] * alpha;
      qy[j] = qy[j - 1] * oma + qy[j] * alpha;
      qw[j] = qw[j - 1] * oma + qw[j] * alpha;
    }
  }

  const wVal = hw[p];
  const invW = Math.abs(wVal) > 1e-15 ? 1 / wVal : 1;
  const cx = hx[p] * invW;
  const cy = hy[p] * invW;
  const dx = (qx[q] - qw[q] * cx) * invW;
  const dy = (qy[q] - qw[q] * cy) * invW;
  return {
    point: { x: cx, y: cy },
    deriv: { x: dx, y: dy },
  };
}

/**
 * Compute exact endpoint position and outward unit tangent direction at `uMin` (`atStart = true`)
 * or `uMax` (`atStart = false`). Falls back to inward L'Hopital probes if `C'(uEnd) = 0`.
 */
export function evalNurbsEndTangent(
  nurbs: NurbsData,
  atStart: boolean,
): { point: Point2D; tangent: Point2D; speed: number } | null {
  const { degree: p, points, knots: K } = nurbs;
  const n = points.length;
  const scale = Math.max(1, bboxDiag(points));
  let span = -1;
  if (atStart) {
    for (let k = p; k < n; k++) {
      if (K[k + 1] - K[k] > 1e-12) { span = k; break; }
    }
  } else {
    for (let k = n - 1; k >= p; k--) {
      if (K[k + 1] - K[k] > 1e-12) { span = k; break; }
    }
  }
  if (span < 0) return null;

  const uEnd = atStart ? K[span] : K[span + 1];
  const sign = atStart ? -1 : 1;
  const endEval = evalNurbsPointAndDeriv(nurbs, uEnd, span);
  const speed = Math.hypot(endEval.deriv.x, endEval.deriv.y);
  if (Number.isFinite(speed) && speed > 1e-10 * scale) {
    return {
      point: endEval.point,
      tangent: { x: (sign * endEval.deriv.x) / speed, y: (sign * endEval.deriv.y) / speed },
      speed,
    };
  }

  // Degenerate zero derivative at exact endpoint (e.g. coincident first/last CVs): probe slightly inward
  const spanW = K[span + 1] - K[span];
  for (const frac of [1e-5, 1e-4, 1e-3, 1e-2, 5e-2]) {
    const uProbe = atStart ? uEnd + spanW * frac : uEnd - spanW * frac;
    const probe = evalNurbsPointAndDeriv(nurbs, uProbe, span);
    const sp = Math.hypot(probe.deriv.x, probe.deriv.y);
    if (Number.isFinite(sp) && sp > 1e-10 * scale) {
      return {
        point: endEval.point,
        tangent: { x: (sign * probe.deriv.x) / sp, y: (sign * probe.deriv.y) / sp },
        speed: 0,
      };
    }
  }
  return null;
}

/** Single 16-point Gauss-Legendre arc-length integral over `[a, b]` inside one knot span. */
function gl16SpanLength(nurbs: NurbsData, span: number, a: number, b: number): number {
  const half = 0.5 * (b - a);
  if (half <= 1e-15) return 0;
  const mid = 0.5 * (a + b);
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const dx = half * GL16_X[i];
    const d1 = evalNurbsPointAndDeriv(nurbs, mid - dx, span).deriv;
    const d2 = evalNurbsPointAndDeriv(nurbs, mid + dx, span).deriv;
    sum += GL16_W[i] * (Math.hypot(d1.x, d1.y) + Math.hypot(d2.x, d2.y));
  }
  return half * sum;
}

/** Adaptive 16-point Gauss-Legendre arc-length integral over `[a, b]` inside one knot span. */
function adaptiveSpanLength(nurbs: NurbsData, span: number, a: number, b: number, tol: number, depth = 0): number {
  const whole = gl16SpanLength(nurbs, span, a, b);
  if (depth >= 8 || b - a <= 1e-13) return whole;
  const mid = 0.5 * (a + b);
  const left = gl16SpanLength(nurbs, span, a, mid);
  const right = gl16SpanLength(nurbs, span, mid, b);
  const sum = left + right;
  if (Math.abs(sum - whole) <= tol * Math.max(1, sum)) return sum;
  return (
    adaptiveSpanLength(nurbs, span, a, mid, tol * 0.5, depth + 1) +
    adaptiveSpanLength(nurbs, span, mid, b, tol * 0.5, depth + 1)
  );
}

/** Build exact cumulative arc-length table for all active knot spans of `nurbs`. */
export function buildNurbsArcTable(nurbs: NurbsData, uLimitMax?: number): NurbsArcTable {
  const { degree: p, points, knots: K } = nurbs;
  const n = points.length;
  const uMin = K[p];
  const uMax = uLimitMax !== undefined ? Math.min(K[n], uLimitMax) : K[n];
  const spans: NurbsSpanArc[] = [];
  let acc = 0;
  for (let k = p; k < n; k++) {
    const a = K[k];
    const b = Math.min(K[k + 1], uMax);
    if (b - a <= 1e-12) continue;
    const len = adaptiveSpanLength(nurbs, k, a, b, 1e-11);
    spans.push({ span: k, u0: a, u1: b, s0: acc, s1: acc + len });
    acc += len;
    if (b >= uMax - 1e-12) break;
  }
  return { spans, totalLen: acc, uMin, uMax };
}

/** Exact arc length from `table.uMin` to parameter `u`. */
export function nurbsArcLengthAtParam(nurbs: NurbsData, table: NurbsArcTable, u: number): number {
  if (table.spans.length === 0 || u <= table.uMin) return 0;
  if (u >= table.uMax) return table.totalLen;
  for (const sp of table.spans) {
    if (u <= sp.u1 + 1e-12) {
      if (u <= sp.u0) return sp.s0;
      if (u >= sp.u1) return sp.s1;
      return sp.s0 + adaptiveSpanLength(nurbs, sp.span, sp.u0, u, 1e-11);
    }
  }
  return table.totalLen;
}

/** Invert `s(u) = sTarget` using safeguarded Newton-Raphson + bisection to `< 1e-11` accuracy. */
export function nurbsParamAtArcLength(nurbs: NurbsData, table: NurbsArcTable, sTarget: number): number {
  if (table.spans.length === 0 || sTarget <= 0) return table.uMin;
  if (sTarget >= table.totalLen) return table.uMax;

  // Binary search span
  let loIdx = 0;
  let hiIdx = table.spans.length - 1;
  while (loIdx < hiIdx) {
    const mid = (loIdx + hiIdx) >> 1;
    if (table.spans[mid].s1 < sTarget) loIdx = mid + 1;
    else hiIdx = mid;
  }
  const sp = table.spans[loIdx];
  const spanLen = sp.s1 - sp.s0;
  const localTarget = sTarget - sp.s0;
  if (spanLen <= 1e-14) return sp.u0;

  let lo = sp.u0;
  let hi = sp.u1;
  let u = lo + (hi - lo) * Math.max(0, Math.min(1, localTarget / spanLen));
  const tol = 1e-11 * Math.max(1, table.totalLen);

  for (let iter = 0; iter < 40; iter++) {
    const s = adaptiveSpanLength(nurbs, sp.span, sp.u0, u, 1e-11);
    const err = s - localTarget;
    if (Math.abs(err) <= tol) break;
    if (err < 0) lo = u;
    else hi = u;
    if (hi - lo <= 1e-14 * Math.max(1, sp.u1 - sp.u0)) break;

    const deriv = evalNurbsPointAndDeriv(nurbs, u, sp.span).deriv;
    const speed = Math.hypot(deriv.x, deriv.y);
    const newton = speed > 1e-12 ? u - err / speed : NaN;
    if (Number.isFinite(newton) && newton > lo && newton < hi) {
      u = newton;
    } else {
      u = 0.5 * (lo + hi);
    }
  }
  return u;
}

/** Find exact parameter `u` on `nurbs` closest to `pt` within `[table.uMin, table.uMax]`. */
export function nurbsClosestParam(nurbs: NurbsData, table: NurbsArcTable, pt: Point2D): { u: number; point: Point2D; dist: number } {
  let bestU = table.uMin;
  let bestSpan = table.spans[0]?.span ?? nurbs.degree;
  let bestD2 = Infinity;
  let bestStep = 0;

  const samplesPerSpan = 32;
  for (const sp of table.spans) {
    const du = (sp.u1 - sp.u0) / samplesPerSpan;
    for (let i = 0; i <= samplesPerSpan; i++) {
      const u = i === samplesPerSpan ? sp.u1 : sp.u0 + du * i;
      const p = evalNurbsPointAndDeriv(nurbs, u, sp.span).point;
      const dx = p.x - pt.x;
      const dy = p.y - pt.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestU = u;
        bestSpan = sp.span;
        bestStep = du;
      }
    }
  }

  // Golden-section refinement inside the best span
  const spObj = table.spans.find((s) => s.span === bestSpan);
  if (spObj && bestStep > 0) {
    let a = Math.max(spObj.u0, bestU - bestStep);
    let b = Math.min(spObj.u1, bestU + bestStep);
    const phi = 0.6180339887498949;
    let c = b - phi * (b - a);
    let d = a + phi * (b - a);
    const dist2 = (u: number): number => {
      const q = evalNurbsPointAndDeriv(nurbs, u, bestSpan).point;
      const dx = q.x - pt.x;
      const dy = q.y - pt.y;
      return dx * dx + dy * dy;
    };
    let fc = dist2(c);
    let fd = dist2(d);
    for (let iter = 0; iter < 60; iter++) {
      if (b - a <= 1e-13 * Math.max(1, spObj.u1 - spObj.u0)) break;
      if (fc < fd) {
        b = d;
        d = c;
        fd = fc;
        c = b - phi * (b - a);
        fc = dist2(c);
      } else {
        a = c;
        c = d;
        fc = fd;
        d = a + phi * (b - a);
        fd = dist2(d);
      }
    }
    // A one-sided search must not move an exact endpoint into the curve.
    const refined = 0.5 * (a + b);
    if (dist2(refined) < bestD2) bestU = refined;
  }

  const finalPt = evalNurbsPointAndDeriv(nurbs, bestU, bestSpan).point;
  return { u: bestU, point: finalPt, dist: dist(finalPt, pt) };
}

/**
 * Exact Boehm single-knot insertion (Piegl & Tiller, Algorithm A5.1) for `u` in `[K[p], K[n]]`.
 * Leaves the NURBS curve mathematically identical while increasing knot multiplicity at `u` by 1.
 */
export function nurbsInsertKnot(nurbs: NurbsData, u: number): NurbsData {
  const { degree: p, points, knots: K, weights: W, rational } = nurbs;
  const n = points.length;

  // Find k in [p, n - 1] such that K[k] <= u < K[k+1], or for u == K[n], largest k with K[k] < K[n]
  let k = p;
  if (u >= K[n] - KNOT_EPS) {
    k = n - 1;
    while (k > p && K[k] >= K[n] - KNOT_EPS) k--;
  } else {
    for (let i = p; i < n; i++) {
      if (K[i] <= u + KNOT_EPS && u < K[i + 1] - KNOT_EPS) {
        k = i;
        break;
      }
      if (K[i] <= u + KNOT_EPS) k = i;
    }
  }

  const newK = new Array<number>(K.length + 1);
  for (let i = 0; i <= k; i++) newK[i] = K[i];
  newK[k + 1] = u;
  for (let i = k + 1; i < K.length; i++) newK[i + 1] = K[i];

  const newPts = new Array<Point2D>(n + 1);
  const newW = new Array<number>(n + 1);

  for (let i = 0; i <= n; i++) {
    if (i <= k - p) {
      newPts[i] = { x: points[i].x, y: points[i].y };
      newW[i] = W[i];
    } else if (i >= k + 1) {
      newPts[i] = { x: points[i - 1].x, y: points[i - 1].y };
      newW[i] = W[i - 1];
    } else {
      const denom = K[i + p] - K[i];
      const alpha = denom > 1e-15 ? (u - K[i]) / denom : 0;
      const oma = 1 - alpha;
      const w0 = W[i - 1];
      const w1 = W[i];
      const w = oma * w0 + alpha * w1;
      const invW = w > 1e-15 ? 1 / w : 1;
      newPts[i] = {
        x: (oma * points[i - 1].x * w0 + alpha * points[i].x * w1) * invW,
        y: (oma * points[i - 1].y * w0 + alpha * points[i].y * w1) * invW,
      };
      newW[i] = w;
    }
  }

  return { degree: p, points: newPts, knots: newK, weights: newW, rational };
}

function knotMultiplicity(knots: readonly number[], u: number, eps: number): number {
  let count = 0;
  for (let i = 0; i < knots.length; i++) {
    if (Math.abs(knots[i] - u) <= eps) count++;
  }
  return count;
}

/**
 * Extract the exact clamped sub-NURBS on `[uStart, uEnd]` (`K[p] <= uStart < uEnd <= K[n]`)
 * via Boehm knot insertion. Zero curve deviation; preserves degree, knots, and rational weights.
 */
export function nurbsExtractSubcurve(nurbs: NurbsData, uStart: number, uEnd: number): NurbsData | null {
  const { degree: p } = nurbs;
  const domain = nurbs.knots[nurbs.points.length] - nurbs.knots[p];
  if (domain <= 1e-12 || uEnd - uStart <= 1e-12 * Math.max(1, domain)) return null;
  const eps = KNOT_EPS * Math.max(1, domain);

  let cur = nurbs;
  const sStart = knotMultiplicity(cur.knots, uStart, eps);
  for (let i = sStart; i < p; i++) {
    cur = nurbsInsertKnot(cur, uStart);
  }
  const sEnd = knotMultiplicity(cur.knots, uEnd, eps);
  for (let i = sEnd; i < p; i++) {
    cur = nurbsInsertKnot(cur, uEnd);
  }

  const K = cur.knots;
  let lastStart = -1;
  for (let i = 0; i < K.length; i++) {
    if (Math.abs(K[i] - uStart) <= eps) lastStart = i;
  }
  let firstEnd = -1;
  for (let i = 0; i < K.length; i++) {
    if (Math.abs(K[i] - uEnd) <= eps) { firstEnd = i; break; }
  }
  if (lastStart < p || firstEnd < 0 || firstEnd <= lastStart) return null;

  const cvStart = lastStart - p;
  const cvEnd = firstEnd - 1;
  if (cvStart < 0 || cvEnd >= cur.points.length || cvEnd - cvStart + 1 < p + 1) return null;

  const startKnotIdx = lastStart - p + 1;
  const endKnotIdx = firstEnd + p - 1;
  if (startKnotIdx < 0 || endKnotIdx >= K.length) return null;

  const subPts = cur.points.slice(cvStart, cvEnd + 1).map((pt) => ({ x: pt.x, y: pt.y }));
  const subW = cur.weights.slice(cvStart, cvEnd + 1);
  const subK = [uStart, ...K.slice(startKnotIdx, endKnotIdx + 1), uEnd];

  if (subK.length !== subPts.length + p + 1) return null;
  // Normalize exact clamped ends so floating-point noise never breaks monotonicity
  for (let i = 0; i <= p; i++) subK[i] = uStart;
  for (let i = subK.length - p - 1; i < subK.length; i++) subK[i] = uEnd;
  for (let i = 1; i < subK.length; i++) {
    if (subK[i] < subK[i - 1]) subK[i] = subK[i - 1];
  }
  return { degree: p, points: subPts, knots: subK, weights: subW, rational: cur.rational };
}

/**
 * Extend a NURBS curve at its start (`atStart = true`) or end (`atStart = false`) by exact
 * length `deltaLen > 0` along the exact end tangent, preserving the original curve identically
 * (0.0 mm deviation) and preserving degree, original control points, knots, and weights.
 */
export function nurbsExtendByLength(nurbs: NurbsData, atStart: boolean, deltaLen: number, totalLen: number): NurbsData | null {
  if (!Number.isFinite(deltaLen) || deltaLen <= 1e-9) return null;
  const { degree: p } = nurbs;
  const n0 = nurbs.points.length;
  const uMin0 = nurbs.knots[p];
  const uMax0 = nurbs.knots[n0];
  const domain = uMax0 - uMin0;
  if (domain <= 1e-12) return null;
  const eps = KNOT_EPS * Math.max(1, domain);

  // Ensure ends are clamped (0.0 mm curve change if originally unclamped)
  const startClamped = Math.abs(nurbs.knots[0] - uMin0) <= eps && Math.abs(nurbs.knots[p] - uMin0) <= eps;
  const endClamped = Math.abs(nurbs.knots[n0] - uMax0) <= eps && Math.abs(nurbs.knots[n0 + p] - uMax0) <= eps;
  const base = startClamped && endClamped ? nurbs : nurbsExtractSubcurve(nurbs, uMin0, uMax0);
  if (!base) return null;

  const tanInfo = evalNurbsEndTangent(base, atStart);
  if (!tanInfo) return null;
  const { point: anchor, tangent: dir, speed } = tanInfo;

  const n = base.points.length;
  const uMin = base.knots[p];
  const uMax = base.knots[n];
  const baseDomain = uMax - uMin;
  // Choose C^1 knot increment du = deltaLen / speed when speed is well-conditioned
  let du = speed > 1e-8 ? deltaLen / speed : baseDomain * (deltaLen / Math.max(1e-6, totalLen));
  du = Math.max(baseDomain * 1e-6, Math.min(baseDomain * 1e6, du));
  if (!Number.isFinite(du) || du <= 0) return null;

  if (!atStart) {
    const uNew = uMax + du;
    const wEnd = base.weights[n - 1];
    const extPts: Point2D[] = [];
    const extW: number[] = [];
    for (let j = 1; j <= p; j++) {
      const f = (deltaLen * j) / p;
      extPts.push({ x: anchor.x + dir.x * f, y: anchor.y + dir.y * f });
      extW.push(wEnd);
    }
    const newK = [...base.knots.slice(0, base.knots.length - 1), ...new Array<number>(p + 1).fill(uNew)];
    return {
      degree: p,
      points: [...base.points.map((pt) => ({ x: pt.x, y: pt.y })), ...extPts],
      knots: newK,
      weights: [...base.weights, ...extW],
      rational: base.rational,
    };
  }

  const uNew = uMin - du;
  const wStart = base.weights[0];
  const prePts: Point2D[] = [];
  const preW: number[] = [];
  for (let j = p; j >= 1; j--) {
    const f = (deltaLen * j) / p;
    prePts.push({ x: anchor.x + dir.x * f, y: anchor.y + dir.y * f });
    preW.push(wStart);
  }
  const newK = [...new Array<number>(p + 1).fill(uNew), ...base.knots.slice(1)];
  return {
    degree: p,
    points: [...prePts, ...base.points.map((pt) => ({ x: pt.x, y: pt.y }))],
    knots: newK,
    weights: [...preW, ...base.weights],
    rational: base.rational,
  };
}

// ---------- Shape-preserving fit-point reconstruction helpers ----------

function distToPolylineWindowed(p: Point2D, poly: readonly Point2D[], from: number, to: number): number {
  let best = Infinity;
  for (let i = Math.max(0, from); i + 1 < poly.length && i < to; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (d < best) best = d;
  }
  return best;
}

function cumulativeFracs(pts: readonly Point2D[]): number[] {
  const out = new Array<number>(pts.length);
  out[0] = 0;
  for (let i = 1; i < pts.length; i++) out[i] = out[i - 1] + dist(pts[i - 1], pts[i]);
  const total = out[out.length - 1] || 1;
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function directedPolylineDev(a: readonly Point2D[], b: readonly Point2D[]): number {
  if (b.length < 2) return Infinity;
  const fa = cumulativeFracs(a);
  const fb = cumulativeFracs(b);
  const win = 32;
  let worst = 0;
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    while (j + 1 < fb.length && fb[j + 1] < fa[i]) j++;
    const d = distToPolylineWindowed(a[i], b, j - win, j + win + 1);
    if (d > worst) worst = d;
  }
  return worst;
}

function symPolylineDev(a: readonly Point2D[], b: readonly Point2D[]): number {
  return Math.max(directedPolylineDev(a, b), directedPolylineDev(b, a));
}

function measureFitPointsLength(pts: readonly Point2D[]): number {
  return measureSampledCurve((k) => sampleSpline(pts, false, k), false).length;
}

function sampleNurbsPoints(nurbs: NurbsData, segsPerSpan: number): Point2D[] {
  return sampleNurbsCurve(
    nurbs.points,
    nurbs.degree,
    nurbs.knots,
    nurbs.rational ? nurbs.weights : undefined,
    false,
    segsPerSpan,
  );
}

function dedupePts(pts: readonly Point2D[], eps: number): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || dist(out[out.length - 1], p) > eps) out.push({ x: p.x, y: p.y });
  }
  return out;
}

/**
 * Convert a clamped NURBS sub-curve back into a `mode: 'fit'` point list staying within
 * tight geometric deviation (`<= devTol`). Returns `null` if tolerance cannot be achieved.
 */
function nurbsToFitPointsTight(
  nurbs: NurbsData,
  devTol: number,
): { points: Point2D[]; maxDev: number } | null {
  const activeSpans: number[] = [];
  const { degree: p, points, knots: K } = nurbs;
  for (let k = p; k < points.length; k++) {
    if (K[k + 1] - K[k] > 1e-12) activeSpans.push(k);
  }
  if (activeSpans.length === 0) return null;

  const refSegs = Math.max(128, Math.min(512, Math.ceil(4096 / activeSpans.length)));
  const truth = sampleNurbsPoints(nurbs, refSegs);
  if (truth.length < 2) return null;
  const eps = Math.max(1e-9, devTol * 1e-3);

  // Measure each active span's approximate length so clipped short end spans get proportional
  // sample counts (avoiding chord-ratio jumps across partial/full span boundaries).
  const spanLens = activeSpans.map((k) => {
    const u0 = K[k];
    const u1 = K[k + 1];
    let len = 0;
    let prev = evalNurbsPointAndDeriv(nurbs, u0, k).point;
    for (let s = 1; s <= 8; s++) {
      const cur = evalNurbsPointAndDeriv(nurbs, u0 + ((u1 - u0) * s) / 8, k).point;
      len += dist(prev, cur);
      prev = cur;
    }
    return len;
  });
  const maxSpanLen = Math.max(EPS, ...spanLens);

  const sampleProportional = (per: number): Point2D[] => {
    const out: Point2D[] = [];
    for (let idx = 0; idx < activeSpans.length; idx++) {
      const k = activeSpans[idx];
      const u0 = K[k];
      const u1 = K[k + 1];
      const steps = Math.max(2, Math.round(per * (spanLens[idx] / maxSpanLen)));
      for (let s = 0; s < steps; s++) {
        out.push(evalNurbsPointAndDeriv(nurbs, u0 + ((u1 - u0) * s) / steps, k).point);
      }
    }
    const lastK = activeSpans[activeSpans.length - 1];
    out.push(evalNurbsPointAndDeriv(nurbs, K[lastK + 1], lastK).point);
    return out;
  };

  let bestPts: Point2D[] | null = null;
  let bestDev = Infinity;

  for (const per of [2, 4, 8, 16, 32, 64, 128, 256]) {
    if (per > 8 && activeSpans.length * per > 16000) break;
    const raw = sampleProportional(per);
    const base = dedupePts(raw, eps);
    if (base.length < 2) continue;

    // Also try end-tangent anchor variant (adds 1 point near each open end so Catmull-Rom phantom tangent matches exact tangent)
    const candidates: Point2D[][] = [base];
    if (base.length >= 3) {
      const firstSpan = activeSpans[0];
      const lastSpan = activeSpans[activeSpans.length - 1];
      const firstSteps = Math.max(2, Math.round(per * (spanLens[0] / maxSpanLen)));
      const lastSteps = Math.max(2, Math.round(per * (spanLens[activeSpans.length - 1] / maxSpanLen)));
      const uFirst = K[firstSpan] + (K[firstSpan + 1] - K[firstSpan]) / (firstSteps * 4);
      const uLast = K[lastSpan + 1] - (K[lastSpan + 1] - K[lastSpan]) / (lastSteps * 4);
      const pFirst = evalNurbsPointAndDeriv(nurbs, uFirst, firstSpan).point;
      const pLast = evalNurbsPointAndDeriv(nurbs, uLast, lastSpan).point;
      const anchored = dedupePts([base[0], pFirst, ...base.slice(1, -1), pLast, base[base.length - 1]], eps);
      if (anchored.length >= 2) candidates.push(anchored);
    }

    for (const cand of candidates) {
      const candSegs = Math.max(4, Math.min(64, Math.ceil((refSegs * activeSpans.length) / Math.max(1, cand.length - 1))));
      const dev = symPolylineDev(truth, sampleSpline(cand, false, candSegs));
      if (dev < bestDev) {
        bestDev = dev;
        bestPts = cand;
      }
      if (dev <= devTol) return { points: cand, maxDev: dev };
    }
  }
  return bestPts ? { points: bestPts, maxDev: bestDev } : null;
}

/**
 * Extend an open `mode: 'fit'` spline at its end (`atStart = false`) or start (`atStart = true`)
 * by `deltaLen > 0` along its exact end tangent without moving the old part.
 */
function extendFitSplineByLength(
  points: readonly Point2D[],
  atStart: boolean,
  deltaLen: number,
  origLen: number,
  devTol: number,
): Point2D[] | null {
  const pts = atStart ? points.slice().reverse() : points.slice();
  const n = pts.length;
  if (n < 2) return null;
  const targetLen = origLen + deltaLen;

  // 2-point fit spline is a straight segment
  if (n === 2) {
    const d01 = dist(pts[0], pts[1]);
    if (d01 <= EPS) return null;
    const tx = (pts[1].x - pts[0].x) / d01;
    const ty = (pts[1].y - pts[0].y) / d01;
    const out = [
      { x: pts[0].x, y: pts[0].y },
      { x: pts[1].x + tx * deltaLen, y: pts[1].y + ty * deltaLen },
    ];
    return atStart ? out.reverse() : out;
  }

  // Exact fast path: Desk2D's open centripetal Catmull-Rom uses phantom P_n = 2*P_{n-1} - P_{n-2},
  // so placing P_n = P_{n-1} + dEnd * T keeps ALL original spans 0.000000 mm unchanged!
  const pPrev = pts[n - 2];
  const pEnd = pts[n - 1];
  const dEnd = dist(pPrev, pEnd);
  if (dEnd > EPS) {
    const tx = (pEnd.x - pPrev.x) / dEnd;
    const ty = (pEnd.y - pPrev.y) / dEnd;
    if (deltaLen >= dEnd - 1e-9) {
      const out = pts.map((p) => ({ x: p.x, y: p.y }));
      if (Math.abs(deltaLen - dEnd) <= 1e-9) {
        out.push({ x: pEnd.x + tx * deltaLen, y: pEnd.y + ty * deltaLen });
      } else {
        out.push({ x: pEnd.x + tx * dEnd, y: pEnd.y + ty * dEnd });
        out.push({ x: pEnd.x + tx * deltaLen, y: pEnd.y + ty * deltaLen });
      }
      return atStart ? out.reverse() : out;
    }
  }

  // General case (0 < deltaLen < dEnd): exact NURBS conversion + refined fit-point representation
  // with collinear tangent extension and exact tip polish along T.
  const nurbs = fitSplineToNurbs(pts, false);
  if (!nurbs) return null;
  const tanInfo = evalNurbsEndTangent(nurbs, false);
  if (!tanInfo) return null;
  const { point: anchor, tangent: dir } = tanInfo;

  const activeSpans = n - 1;
  const refSegs = Math.max(128, Math.min(512, Math.ceil(4096 / activeSpans)));
  const origTruth = sampleNurbsPoints(nurbs, refSegs);
  const eps = Math.max(1e-9, devTol * 1e-3);

  let bestPts: Point2D[] | null = null;
  let bestScore = Infinity;

  for (const per of [2, 4, 8, 16, 32, 64, 128, 256]) {
    if (per > 8 && activeSpans * per > 16000) break;
    const rawBase = sampleNurbsPoints(nurbs, per);
    const base = dedupePts(rawBase, eps);
    if (base.length < 2) continue;

    const hEnd = dist(base[base.length - 2], anchor);

    // Collinear extension along exact end tangent dir: place matched-spacing point right after anchor
    const extPts: Point2D[] = [];
    const matchStep = Math.min(hEnd, deltaLen * 0.5);
    if (matchStep > eps && deltaLen - matchStep > eps) {
      extPts.push({ x: anchor.x + dir.x * matchStep, y: anchor.y + dir.y * matchStep });
    }
    extPts.push({ x: anchor.x + dir.x * deltaLen, y: anchor.y + dir.y * deltaLen });

    const cand = [...base, ...extPts];
    // Polish ONLY the final tip along dir so total measured length hits targetLen to < 1e-6
    let tipDist = deltaLen;
    for (let it = 0; it < 4; it++) {
      const curLen = measureFitPointsLength(cand);
      const err = targetLen - curLen;
      if (Math.abs(err) <= 1e-6) break;
      tipDist += err;
      if (tipDist <= eps) break;
      cand[cand.length - 1] = { x: anchor.x + dir.x * tipDist, y: anchor.y + dir.y * tipDist };
    }

    const candSegs = Math.max(4, Math.min(64, Math.ceil((refSegs * activeSpans) / Math.max(1, base.length - 1))));
    const sampledCand = sampleSpline(cand, false, candSegs);
    const oldSampleCount = Math.min(sampledCand.length, (base.length - 1) * candSegs + 1);
    const oldDev = symPolylineDev(origTruth, sampledCand.slice(0, oldSampleCount));
    const lenErr = Math.abs(measureFitPointsLength(cand) - targetLen);
    const score = Math.max(oldDev, lenErr);
    if (score < bestScore) {
      bestScore = score;
      bestPts = cand;
    }
    if (oldDev <= devTol && lenErr <= 2e-4) {
      return atStart ? cand.reverse() : cand;
    }
  }

  if (bestPts && bestScore <= Math.max(devTol * 4, 9e-4)) {
    return atStart ? bestPts.reverse() : bestPts;
  }
  return null;
}

// ---------- High-level exported spline modify operations ----------

function nurbsToResult(nurbs: NurbsData): SplineGeomResult {
  return {
    points: nurbs.points.map((pt) => ({ x: pt.x, y: pt.y })),
    closed: false,
    mode: 'cv',
    degree: nurbs.degree,
    knots: nurbs.knots.slice(),
    ...(nurbs.rational ? { weights: nurbs.weights.slice() } : {}),
  };
}

function validateResultFinite(res: SplineGeomResult): boolean {
  if (res.points.length < 2) return false;
  for (const p of res.points) if (!finitePt(p)) return false;
  if (res.mode === 'cv') {
    if (!res.knots || res.knots.length !== res.points.length + res.degree + 1) return false;
    for (let i = 0; i < res.knots.length; i++) {
      if (!Number.isFinite(res.knots[i])) return false;
      if (i > 0 && res.knots[i] < res.knots[i - 1] - 1e-12) return false;
    }
    if (res.weights) {
      if (res.weights.length !== res.points.length) return false;
      for (const w of res.weights) if (!Number.isFinite(w) || w <= 1e-12) return false;
    }
  }
  return true;
}

function exactResultLength(res: SplineGeomResult): number {
  if (res.mode === 'cv') {
    const conv = splineToNurbs(res, false);
    if (!conv) return NaN;
    return buildNurbsArcTable(conv.nurbs).totalLen;
  }
  return measureFitPointsLength(res.points);
}

/**
 * Exact LENGTHEN on an open spline (fit or CV NURBS) for Delta, Percent, or Total.
 * Guarantees length accuracy within 0.001 drawing units and preserves mode/degree/knots/weights,
 * or rejects cleanly with `reason: 'spline_invalid' | 'closed' | 'too_short'`.
 */
export function lengthenSplineGeom(
  sp: SplineGeomInput,
  mode: 'delta' | 'percent' | 'total',
  value: number,
  clickPoint: Point2D,
): { spline: SplineGeomResult | null; reason?: 'closed' | 'too_short' | 'spline_invalid' } {
  if (sp.closed) return { spline: null, reason: 'closed' };
  const conv = splineToNurbs(sp, false);
  if (!conv) return { spline: null, reason: 'spline_invalid' };

  const { nurbs } = conv;
  const table = buildNurbsArcTable(nurbs);
  const totalLen = table.totalLen;
  if (!Number.isFinite(totalLen) || totalLen <= EPS) {
    return { spline: null, reason: 'too_short' };
  }

  const targetLen =
    mode === 'delta' ? totalLen + value : mode === 'percent' ? (totalLen * value) / 100 : value;
  if (!Number.isFinite(targetLen) || targetLen <= 1e-4) {
    return { spline: null, reason: 'too_short' };
  }

  const deltaLen = targetLen - totalLen;
  const isCv = sp.mode === 'cv';
  if (Math.abs(deltaLen) <= 1e-9) {
    return {
      spline: {
        points: sp.points.map((pt) => ({ x: pt.x, y: pt.y })),
        closed: false,
        mode: isCv ? 'cv' : 'fit',
        degree: isCv ? nurbs.degree : 3,
        ...(isCv && sp.knots ? { knots: sp.knots.slice() } : {}),
        ...(isCv && sp.weights ? { weights: sp.weights.slice() } : {}),
      },
    };
  }

  const clickHit = nurbsClosestParam(nurbs, table, clickPoint);
  const clickS = nurbsArcLengthAtParam(nurbs, table, clickHit.u);
  const atStart = clickS < totalLen * 0.5;
  const diag = Math.max(1, bboxDiag(sp.points));
  const fitDevTol = Math.min(5e-4, Math.max(1e-5, diag * 1e-5));

  let result: SplineGeomResult | null = null;

  if (deltaLen < 0) {
    // Shorten by exact curve splitting
    const cut = -deltaLen;
    if (isCv) {
      const uA = atStart ? nurbsParamAtArcLength(nurbs, table, cut) : table.uMin;
      const uB = atStart ? table.uMax : nurbsParamAtArcLength(nurbs, table, totalLen - cut);
      const sub = nurbsExtractSubcurve(nurbs, uA, uB);
      if (!sub) return { spline: null, reason: 'spline_invalid' };
      result = nurbsToResult(sub);
    } else if (sp.points.length === 2) {
      const d01 = dist(sp.points[0], sp.points[1]);
      if (d01 <= EPS) return { spline: null, reason: 'too_short' };
      const tx = (sp.points[1].x - sp.points[0].x) / d01;
      const ty = (sp.points[1].y - sp.points[0].y) / d01;
      const pts = atStart
        ? [{ x: sp.points[0].x + tx * cut, y: sp.points[0].y + ty * cut }, { x: sp.points[1].x, y: sp.points[1].y }]
        : [{ x: sp.points[0].x, y: sp.points[0].y }, { x: sp.points[0].x + tx * targetLen, y: sp.points[0].y + ty * targetLen }];
      result = { points: pts, closed: false, mode: 'fit', degree: 3 };
    } else {
      // Exact NURBS split + tight fit conversion + optional 1-2 secant length polish steps
      let sCut = cut;
      for (let polish = 0; polish < 3; polish++) {
        const uA = atStart ? nurbsParamAtArcLength(nurbs, table, sCut) : table.uMin;
        const uB = atStart ? table.uMax : nurbsParamAtArcLength(nurbs, table, totalLen - sCut);
        const sub = nurbsExtractSubcurve(nurbs, uA, uB);
        if (!sub) return { spline: null, reason: 'spline_invalid' };
        const fit = nurbsToFitPointsTight(sub, fitDevTol);
        if (!fit) return { spline: null, reason: 'spline_invalid' };
        const cand: SplineGeomResult = { points: fit.points, closed: false, mode: 'fit', degree: 3 };
        const actualLen = measureFitPointsLength(cand.points);
        result = cand;
        const err = actualLen - targetLen;
        if (Math.abs(err) <= 1e-4) break;
        const nextCut = sCut + err;
        if (nextCut <= 1e-6 || nextCut >= totalLen - 1e-6) break;
        sCut = nextCut;
      }
    }
  } else {
    // Extend along exact end tangent without moving the old portion
    if (isCv) {
      const ext = nurbsExtendByLength(nurbs, atStart, deltaLen, totalLen);
      if (!ext) return { spline: null, reason: 'spline_invalid' };
      result = nurbsToResult(ext);
    } else {
      const extPts = extendFitSplineByLength(sp.points, atStart, deltaLen, totalLen, fitDevTol);
      if (!extPts) return { spline: null, reason: 'spline_invalid' };
      result = { points: extPts, closed: false, mode: 'fit', degree: 3 };
    }
  }

  if (!result || !validateResultFinite(result)) {
    return { spline: null, reason: 'spline_invalid' };
  }
  const verifiedLen = exactResultLength(result);
  if (!Number.isFinite(verifiedLen) || Math.abs(verifiedLen - targetLen) > 1e-3) {
    return { spline: null, reason: 'spline_invalid' };
  }
  return { spline: result };
}

/**
 * Exact end tangent ray for EXTEND on an open spline.
 */
export function splineEndTangentRay(
  sp: SplineGeomInput,
  atStart: boolean,
): { point: Point2D; dir: Point2D; totalLen: number } | null {
  if (sp.closed) return null;
  const conv = splineToNurbs(sp, false);
  if (!conv) return null;
  const tan = evalNurbsEndTangent(conv.nurbs, atStart);
  if (!tan) return null;
  const totalLen = buildNurbsArcTable(conv.nurbs).totalLen;
  if (!Number.isFinite(totalLen) || totalLen <= EPS) return null;
  return { point: tan.point, dir: tan.tangent, totalLen };
}

/**
 * Extend an open spline (fit or CV) by exact `deltaLen > 0` along its end tangent (used by EXTEND).
 */
export function extendSplineGeomByLength(
  sp: SplineGeomInput,
  atStart: boolean,
  deltaLen: number,
): SplineGeomResult | null {
  if (sp.closed || !Number.isFinite(deltaLen) || deltaLen <= 1e-6) return null;
  const conv = splineToNurbs(sp, false);
  if (!conv) return null;
  const totalLen = buildNurbsArcTable(conv.nurbs).totalLen;
  if (!Number.isFinite(totalLen) || totalLen <= EPS) return null;
  if (sp.mode === 'cv') {
    const ext = nurbsExtendByLength(conv.nurbs, atStart, deltaLen, totalLen);
    if (!ext) return null;
    const res = nurbsToResult(ext);
    return validateResultFinite(res) ? res : null;
  }
  const diag = Math.max(1, bboxDiag(sp.points));
  const fitDevTol = Math.min(5e-4, Math.max(1e-5, diag * 1e-5));
  const pts = extendFitSplineByLength(sp.points, atStart, deltaLen, totalLen, fitDevTol);
  if (!pts) return null;
  const res: SplineGeomResult = { points: pts, closed: false, mode: 'fit', degree: 3 };
  return validateResultFinite(res) ? res : null;
}

/**
 * Extract an exact sub-spline covering one or two contiguous arc-length ranges (second range
 * handles seam-wrapping `[[sHi, totalLen], [0, sLo]]` on closed splines). Used by BREAK and TRIM.
 */
export function extractSplineByArcRanges(
  sp: SplineGeomInput,
  ranges: ReadonlyArray<[number, number]>,
): SplineGeomResult | null {
  const validRanges = ranges.filter(([lo, hi]) => hi - lo > 1e-6);
  if (validRanges.length === 0) return null;

  const wrapsSeam = sp.closed && validRanges.length === 2;
  const conv = splineToNurbs(sp, wrapsSeam);
  if (!conv) return null;

  const { nurbs, period } = conv;
  const baseTable = buildNurbsArcTable(nurbs, nurbs.knots[nurbs.degree] + period);
  const totalLen = baseTable.totalLen;
  if (!Number.isFinite(totalLen) || totalLen <= EPS) return null;

  let uA: number;
  let uB: number;
  if (wrapsSeam) {
    const [sHi] = validRanges[0];
    const [, sLo] = validRanges[1];
    uA = nurbsParamAtArcLength(nurbs, baseTable, Math.max(0, Math.min(totalLen, sHi)));
    uB = nurbsParamAtArcLength(nurbs, baseTable, Math.max(0, Math.min(totalLen, sLo))) + period;
  } else {
    const [sLo, sHi] = validRanges[0];
    uA = nurbsParamAtArcLength(nurbs, baseTable, Math.max(0, Math.min(totalLen, sLo)));
    uB = nurbsParamAtArcLength(nurbs, baseTable, Math.max(0, Math.min(totalLen, sHi)));
  }

  if (uB - uA <= 1e-11 * Math.max(1, period)) return null;
  const sub = nurbsExtractSubcurve(nurbs, uA, uB);
  if (!sub) return null;

  if (sp.mode === 'cv') {
    const res = nurbsToResult(sub);
    return validateResultFinite(res) ? res : null;
  }

  const diag = Math.max(1, bboxDiag(sp.points));
  const fitDevTol = Math.min(2e-4, Math.max(1e-6, diag * 1e-5));
  const fit = nurbsToFitPointsTight(sub, fitDevTol);
  if (!fit) return null;
  const res: SplineGeomResult = { points: fit.points, closed: false, mode: 'fit', degree: 3 };
  return validateResultFinite(res) ? res : null;
}

/**
 * Exact spline arc-length query helper for BREAK and TRIM (maps any 2D point or cutter
 * intersection hit to exact arc-length `s`).
 */
export function buildExactSplineArcLocator(sp: SplineGeomInput): {
  totalLen: number;
  arcLengthOfPoint: (pt: Point2D) => number;
  arcLengthOfCut: (
    approxHit: Point2D,
    signedDist?: (p: Point2D) => number,
  ) => number;
} | null {
  const conv = splineToNurbs(sp, false);
  if (!conv) return null;
  const table = buildNurbsArcTable(conv.nurbs);
  if (!Number.isFinite(table.totalLen) || table.totalLen <= EPS) return null;
  const wrapS = (s: number) => (sp.closed && s >= table.totalLen - 1e-6 ? 0 : s);
  return {
    totalLen: table.totalLen,
    arcLengthOfPoint: (pt: Point2D) => {
      const hit = nurbsClosestParam(conv.nurbs, table, pt);
      return wrapS(nurbsArcLengthAtParam(conv.nurbs, table, hit.u));
    },
    arcLengthOfCut: (approxHit: Point2D, signedDist?: (p: Point2D) => number) => {
      const hit = nurbsClosestParam(conv.nurbs, table, approxHit);
      let uBest = hit.u;
      if (signedDist) {
        const spObj = table.spans.find((s) => uBest >= s.u0 - 1e-12 && uBest <= s.u1 + 1e-12) ?? table.spans[0];
        if (spObj) {
          const step = (spObj.u1 - spObj.u0) / 32;
          let a = Math.max(spObj.u0, uBest - step);
          let b = Math.min(spObj.u1, uBest + step);
          let fa = signedDist(evalNurbsPointAndDeriv(conv.nurbs, a, spObj.span).point);
          let fb = signedDist(evalNurbsPointAndDeriv(conv.nurbs, b, spObj.span).point);
          if (Number.isFinite(fa) && Number.isFinite(fb) && fa * fb <= 0) {
            for (let it = 0; it < 36; it++) {
              const mid = 0.5 * (a + b);
              const fm = signedDist(evalNurbsPointAndDeriv(conv.nurbs, mid, spObj.span).point);
              if (Math.abs(fm) <= 1e-12 || b - a <= 1e-13 * Math.max(1, spObj.u1 - spObj.u0)) {
                uBest = mid;
                break;
              }
              if (fa * fm <= 0) {
                b = mid;
                fb = fm;
              } else {
                a = mid;
                fa = fm;
              }
              uBest = 0.5 * (a + b);
            }
          }
        }
      }
      return wrapS(nurbsArcLengthAtParam(conv.nurbs, table, uBest));
    },
  };
}
