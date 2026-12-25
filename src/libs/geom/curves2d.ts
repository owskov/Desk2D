import { Arc2D, Circle2D, CurvePrimitive, DEG2RAD, Ellipse2D, EPS, Point2D, PolylineVertex, TWO_PI } from './types';
import {
  add,
  angleBetweenPoints,
  arcSweepCCW,
  clonePt,
  cross,
  dist,
  dot,
  isAngleOnArc,
  lerp,
  midpoint,
  norm,
  normalizeAngle,
  perp,
  polarPoint,
  rotatePoint,
  scale,
  sub,
} from './vec';
import { ellipseArcSweep, isFullEllipseSweep, pointOnEllipse } from './curves';
import { arcFromCenterStartAngle, arcFromStartEndAngle } from './advanced';

function isZeroVec(v: Point2D): boolean {
  return v.x === 0 && v.y === 0;
}

// ---------- BLEND ----------

/**
 * The four cubic Bézier control points of the G1 blend between two curve ends (p1 leaving along t1,
 * p2 entered against t2). Null when the ends coincide.
 */
export function blendControlPoints(p1: Point2D, t1: Point2D, p2: Point2D, t2: Point2D): [Point2D, Point2D, Point2D, Point2D] | null {
  const d = dist(p1, p2);
  if (d < EPS) return null;
  const chord = norm(sub(p2, p1));
  let u1 = norm(t1);
  let u2 = norm(t2);
  if (isZeroVec(u1)) u1 = chord;
  if (isZeroVec(u2)) u2 = scale(chord, -1);
  const entry = scale(u2, -1);
  const theta = Math.abs(Math.atan2(cross(u1, entry), dot(u1, entry)));
  const h = d / (3 * Math.cos(theta / 4) ** 2);
  return [clonePt(p1), add(p1, scale(u1, h)), add(p2, scale(u2, h)), clonePt(p2)];
}

/**
 * Tangent-continuous cubic Bezier between two open curve ends (BLEND). `t1` / `t2` point OUT of
 * their curves at `p1` / `p2` (any length; a zero tangent falls back to the chord direction).
 * Handle lengths adapt to the turning angle, so a blend across a circular gap follows the circle.
 * Returns `segments + 1` points including both exact endpoints.
 */
export function blendCurves(
  p1: Point2D,
  t1: Point2D,
  p2: Point2D,
  t2: Point2D,
  segments = 32,
): Point2D[] {
  const d = dist(p1, p2);
  if (d < EPS) return [clonePt(p1), clonePt(p2)];
  const chord = norm(sub(p2, p1));
  let u1 = norm(t1);
  let u2 = norm(t2);
  if (isZeroVec(u1)) u1 = chord;
  if (isZeroVec(u2)) u2 = scale(chord, -1);

  // For a circular arc with sweep theta the ideal handle is chord / (3 cos^2(theta / 4)).
  const entry = scale(u2, -1);
  const theta = Math.abs(Math.atan2(cross(u1, entry), dot(u1, entry)));
  const h = d / (3 * Math.cos(theta / 4) ** 2);
  const c1 = add(p1, scale(u1, h));
  const c2 = add(p2, scale(u2, h));

  const n = Math.max(1, Math.round(segments));
  const pts: Point2D[] = [clonePt(p1)];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const s = 1 - t;
    const b0 = s * s * s;
    const b1 = 3 * s * s * t;
    const b2 = 3 * s * t * t;
    const b3 = t * t * t;
    pts.push({
      x: b0 * p1.x + b1 * c1.x + b2 * c2.x + b3 * p2.x,
      y: b0 * p1.y + b1 * c1.y + b2 * c2.y + b3 * p2.y,
    });
  }
  pts.push(clonePt(p2));
  return pts;
}

// ---------- SPLINE (CONTROL VERTICES) / SPLINEDIT / REVERSE ----------

/**
 * Uniform non-rational B-spline by Cox-de Boor evaluation (SPLINE, `mode: 'cv'`). Open splines are
 * clamped (they start and end exactly on the first/last CV); closed splines are periodic and the
 * returned list repeats its first point at the end. The degree is reduced when there are too few CVs.
 */
export function sampleBSplineCV(
  controlPoints: readonly Point2D[],
  degree = 3,
  closed = false,
  samplesPerSeg = 16,
): Point2D[] {
  let cps = controlPoints.slice();
  if (closed && cps.length > 1 && dist(cps[0], cps[cps.length - 1]) < EPS) cps = cps.slice(0, -1);
  const n = cps.length;
  if (n < 2) return cps.map(clonePt);
  const periodic = closed && n >= 3;
  const p = Math.max(1, Math.min(Math.round(degree), n - 1));
  const steps = Math.max(1, Math.round(samplesPerSeg));
  const spans = periodic ? n : n - p;

  const knot = (i: number): number => (periodic ? i - p : Math.max(0, Math.min(spans, i - p)));
  const cv = (i: number): Point2D => cps[periodic ? i % n : i];

  /** De Boor on knot span k = p + span (u in [span, span + 1]). */
  const evaluate = (span: number, u: number): Point2D => {
    const k = p + span;
    const d: Point2D[] = [];
    for (let j = 0; j <= p; j++) d.push(cv(j + k - p));
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const left = knot(j + k - p);
        const alpha = (u - left) / (knot(j + 1 + k - r) - left);
        d[j] = lerp(d[j - 1], d[j], alpha);
      }
    }
    return d[p];
  };

  const out: Point2D[] = [];
  for (let s = 0; s < spans; s++) {
    for (let i = 0; i < steps; i++) out.push(evaluate(s, s + i / steps));
  }
  if (periodic) {
    out.push(clonePt(out[0]));
  } else {
    out[0] = clonePt(cps[0]);
    out.push(clonePt(cps[n - 1]));
  }
  return out;
}

/**
 * Evaluate a general (potentially non-uniform, rational) 2D NURBS curve via homogeneous Cox–de Boor.
 * Falls back to `sampleBSplineCV` when no custom knot vector or non-unit weights are supplied.
 */
export function sampleNurbsCurve(
  controlPoints: readonly Point2D[],
  degree = 3,
  knots?: readonly number[],
  weights?: readonly number[],
  closed = false,
  samplesPerSpan = 24,
): Point2D[] {
  const n = controlPoints.length;
  if (n < 2) return controlPoints.map(clonePt);
  const p = Math.max(1, Math.min(Math.round(degree), n - 1));
  const hasKnots = Boolean(knots && knots.length >= n + p + 1);
  const hasWeights = Boolean(
    weights &&
      weights.length >= n &&
      weights.some((w) => Number.isFinite(w) && w > 1e-12 && Math.abs(w - 1) > 1e-9),
  );
  if (!hasKnots && !hasWeights) {
    return sampleBSplineCV(controlPoints, p, closed, samplesPerSpan);
  }

  let ptsIn = controlPoints;
  let W: number[] = [];
  for (let i = 0; i < n; i++) {
    const wi = weights && i < weights.length ? weights[i] : 1;
    W.push(Number.isFinite(wi) && wi > 1e-12 ? wi : 1);
  }

  let K: number[];
  let m = n;
  if (hasKnots && knots) {
    K = knots.slice(0, n + p + 1);
  } else if (closed && n >= 3) {
    // Periodic closed rational B-spline: wrap first p control points & weights with uniform unclamped knots
    let baseCount = n;
    if (dist(controlPoints[0], controlPoints[n - 1]) < EPS) baseCount = n - 1;
    const basePts = controlPoints.slice(0, baseCount);
    const baseW = W.slice(0, baseCount);
    const pClosed = Math.max(1, Math.min(p, baseCount - 1));
    ptsIn = [...basePts, ...basePts.slice(0, pClosed)];
    W = [...baseW, ...baseW.slice(0, pClosed)];
    m = ptsIn.length;
    K = [];
    for (let i = 0; i <= m + pClosed; i++) K.push(i);
  } else {
    // Standard clamped uniform knot vector of length n + p + 1
    K = [];
    const interior = n - p;
    for (let i = 0; i <= p; i++) K.push(0);
    for (let i = 1; i < interior; i++) K.push(i);
    for (let i = 0; i <= p; i++) K.push(Math.max(1, interior));
  }

  const degEff = Math.min(p, Math.max(1, K.length - m - 1));
  const evalHomog = (span: number, u: number): Point2D => {
    let spanMaxW = 0;
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      if (W[idx] > spanMaxW) spanMaxW = W[idx];
    }
    const invSpanMaxW = spanMaxW > 0 ? 1 / spanMaxW : 1;
    const hx: number[] = [];
    const hy: number[] = [];
    const hw: number[] = [];
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      const w = W[idx] * invSpanMaxW;
      hx.push(ptsIn[idx].x * w);
      hy.push(ptsIn[idx].y * w);
      hw.push(w);
    }
    for (let r = 1; r <= degEff; r++) {
      for (let j = degEff; j >= r; j--) {
        const left = K[j + span - degEff];
        const right = K[j + 1 + span - r];
        const denom = right - left;
        const alpha = Math.abs(denom) > 1e-15 ? (u - left) / denom : 0;
        const oma = 1 - alpha;
        hx[j] = hx[j - 1] * oma + hx[j] * alpha;
        hy[j] = hy[j - 1] * oma + hy[j] * alpha;
        hw[j] = hw[j - 1] * oma + hw[j] * alpha;
      }
    }
    const wFinal = hw[degEff];
    if (Math.abs(wFinal) > 0) {
      const rx = hx[degEff] / wFinal;
      const ry = hy[degEff] / wFinal;
      if (Number.isFinite(rx) && Number.isFinite(ry)) return { x: rx, y: ry };
    }
    const fbIdx = Math.max(0, Math.min(m - 1, u <= K[span] ? span - degEff : span));
    return { x: ptsIn[fbIdx].x, y: ptsIn[fbIdx].y };
  };

  const activeSpans: number[] = [];
  for (let k = degEff; k < m; k++) {
    if (K[k + 1] - K[k] > 1e-12) activeSpans.push(k);
  }
  if (activeSpans.length === 0) {
    return sampleBSplineCV(controlPoints, p, closed, samplesPerSpan);
  }

  const steps = Math.max(2, Math.round(samplesPerSpan));
  const out: Point2D[] = [];
  for (const k of activeSpans) {
    const u0 = K[k];
    const u1 = K[k + 1];
    for (let s = 0; s < steps; s++) {
      out.push(evalHomog(k, u0 + ((u1 - u0) * s) / steps));
    }
  }
  const lastSpan = activeSpans[activeSpans.length - 1];
  out.push(evalHomog(lastSpan, K[lastSpan + 1]));
  return out;
}

/** Insert `pt` before position `index` (clamped to [0, length]; length appends). */
export function insertSplinePoint(points: readonly Point2D[], index: number, pt: Point2D): Point2D[] {
  const out = points.map(clonePt);
  out.splice(Math.max(0, Math.min(out.length, Math.round(index))), 0, clonePt(pt));
  return out;
}

/** Remove the point at `index`. Unchanged copy if out of range or only two points remain. */
export function removeSplinePoint(points: readonly Point2D[], index: number): Point2D[] {
  const out = points.map(clonePt);
  if (out.length > 2 && Number.isInteger(index) && index >= 0 && index < out.length) out.splice(index, 1);
  return out;
}

export function reversePoints<T>(pts: readonly T[]): T[] {
  return pts.slice().reverse();
}

/** The spline fields that decide its curve (`SplineEntity` and anything shaped like it). */
export interface ReversibleSpline {
  points: Point2D[];
  closed: boolean;
  degree?: number;
  knots?: number[];
  weights?: number[];
}

/**
 * REVERSE a spline without changing its curve: the control or fit points run the other way, each
 * weight stays with its point, and the knots used by the curve are mirrored (k → k₀ + kₗₐₛₜ − k,
 * in reverse order). Reversing twice gives the original spline. Used by REVERSE, SPLINEDIT and PEDIT.
 */
export function reverseSpline<T extends ReversibleSpline>(sp: T): T {
  const n = sp.points.length;
  const out: T = { ...sp, points: reversePoints(sp.points) };
  if (n < 2) return out;
  // The same degree and knot count as the sampler and the DXF writer.
  const p = Math.max(1, Math.min(Math.round(sp.degree ?? 3), n - 1));
  const used = n + p + 1;
  const k = sp.knots;
  const hasKnots = Boolean(k && k.length >= used);
  if (k && hasKnots) {
    const s = k[0] + k[used - 1];
    const mirrored: number[] = [];
    for (let i = 0; i < used; i++) mirrored.push(s - k[used - 1 - i]);
    out.knots = [...mirrored, ...k.slice(used)]; // knots past the curve's own are unused; keep them
  }
  const w = sp.weights;
  if (w) {
    // Weight i belongs to point i; a missing weight counts as 1, extra weights are unused.
    const own = sp.points.map((_, i) => (i < w.length ? w[i] : 1));
    let rev = reversePoints(own);
    // A closed spline without knots whose last point repeats the first uses the first point's weight
    // there; after the reversal that point is first again, so it keeps that weight.
    if (sp.closed && !hasKnots && n >= 3 && dist(sp.points[0], sp.points[n - 1]) < EPS) {
      rev = [own[0], ...rev.slice(1, -1), own[n - 1]];
    }
    out.weights = [...rev, ...w.slice(n)];
  }
  return out;
}

/**
 * REVERSE a polyline. A bulge belongs to the segment leaving its vertex, so bulges both change
 * sign and move to the vertex that now starts that segment. On open polylines the last vertex
 * starts no segment and therefore carries no bulge.
 */
export function reversePolylineVertices(verts: readonly PolylineVertex[], closed: boolean): PolylineVertex[] {
  const n = verts.length;
  return verts.map((_, i) => {
    const { bulge: _own, ...rest } = verts[n - 1 - i];
    const out: PolylineVertex = rest;
    if (!closed && i === n - 1) return out;
    const b = verts[(2 * n - 2 - i) % n].bulge;
    if (b !== undefined) out.bulge = b === 0 ? 0 : -b;
    return out;
  });
}

// ---------- ELLIPTICAL ARC / HELIX ----------

/**
 * Sample a full ellipse or an elliptical arc into exactly `segments + 1` points. Start/end are
 * ellipse parameters (DXF convention, as in `pointOnEllipse`), swept CCW; a full ellipse closes
 * exactly on its first point.
 */
export function sampleEllipticalArc(
  ellipse: Ellipse2D & { startAngle?: number; endAngle?: number },
  segments = 72,
): Point2D[] {
  const start = ellipse.startAngle ?? 0;
  const end = ellipse.endAngle ?? TWO_PI;
  // Counter-clockwise: a wrapped (2π − 5e-10) → 1e-10 sliver is a tiny arc, not a full ellipse.
  const full = isFullEllipseSweep(start, end, 1e-9) || Math.abs(end - start) < 1e-12;
  const sweep = full ? TWO_PI : ellipseArcSweep(start, end);
  const n = Math.max(full ? 3 : 1, Math.round(segments));
  const pts: Point2D[] = [];
  for (let i = 0; i <= n; i++) pts.push(pointOnEllipse(ellipse, start + (sweep * i) / n));
  if (full) pts[n] = clonePt(pts[0]);
  return pts;
}

/** 2D Archimedean spiral (HELIX), starting at angle 0 from the center. */
export function generateHelix2D(
  center: Point2D,
  startRadius: number,
  endRadius: number,
  turns: number,
  ccw = true,
  ptsPerTurn = 64,
): Point2D[] {
  const count = Math.abs(turns);
  const n = Math.max(1, Math.ceil(count * Math.max(3, ptsPerTurn) - 1e-9));
  const sweep = count * TWO_PI * (ccw ? 1 : -1);
  const pts: Point2D[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(polarPoint(center, startRadius + (endRadius - startRadius) * t, sweep * t));
  }
  return pts;
}

// ---------- CIRCLE TANGENT-TANGENT-TANGENT ----------

type Vec3 = [number, number, number];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Solve rows * x = rhs; null when (near) singular. */
function solve3(rows: readonly Vec3[], rhs: readonly number[]): Vec3 | null {
  const [a, b, c] = rows;
  const bc = cross3(b, c);
  const ca = cross3(c, a);
  const ab = cross3(a, b);
  const det = dot3(a, bc);
  if (Math.abs(det) <= 1e-11 * Math.hypot(...a) * Math.hypot(...b) * Math.hypot(...c)) return null;
  const at = (k: 0 | 1 | 2): number => (rhs[0] * bc[k] + rhs[1] * ca[k] + rhs[2] * ab[k]) / det;
  return [at(0), at(1), at(2)];
}

/** Tangency constraint in normalized coordinates: line n.p + c = s*r, circle |p - C| = |R + s*r|. */
type TangentConstraint =
  | { kind: 'line'; n: Point2D; c: number }
  | { kind: 'circle'; center: Point2D; R: number };

/** Candidate (x, y, r) triples for one choice of tangency signs. */
function solveTangency(cons: readonly TangentConstraint[], signs: Vec3): Vec3[] {
  // Each circle gives x^2 + y^2 - r^2 + row.(x, y, r) + k = 0 with an identical quadratic part, so
  // subtracting the first one from the others leaves linear equations plus at most one quadratic.
  const rows: Vec3[] = [];
  const rhs: number[] = [];
  let q: { row: Vec3; k: number } | null = null;
  for (let i = 0; i < 3; i++) {
    const con = cons[i];
    const s = signs[i];
    if (con.kind === 'line') {
      rows.push([con.n.x, con.n.y, -s]);
      rhs.push(-con.c);
      continue;
    }
    const row: Vec3 = [-2 * con.center.x, -2 * con.center.y, -2 * s * con.R];
    const k = dot(con.center, con.center) - con.R * con.R;
    if (!q) {
      q = { row, k };
    } else {
      rows.push([row[0] - q.row[0], row[1] - q.row[1], row[2] - q.row[2]]);
      rhs.push(q.k - k);
    }
  }
  if (!q) {
    const sol = solve3(rows, rhs);
    return sol ? [sol] : [];
  }

  // Intersection line (base + t * d) of the two linear constraints, substituted in the quadratic.
  const [g, h] = rows;
  const dir = cross3(g, h);
  const dl = Math.hypot(...dir);
  if (dl <= 1e-11 * Math.hypot(...g) * Math.hypot(...h)) return [];
  const d: Vec3 = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
  const base = solve3([g, h, d], [rhs[0], rhs[1], 0]);
  if (!base) return [];

  const A = d[0] * d[0] + d[1] * d[1] - d[2] * d[2];
  const B = 2 * (base[0] * d[0] + base[1] * d[1] - base[2] * d[2]) + dot3(q.row, d);
  const C = base[0] * base[0] + base[1] * base[1] - base[2] * base[2] + dot3(q.row, base) + q.k;
  const at = (t: number): Vec3 => [base[0] + t * d[0], base[1] + t * d[1], base[2] + t * d[2]];

  if (Math.abs(A) < 1e-12) return Math.abs(B) < 1e-12 ? [] : [at(-C / B)];
  const disc = B * B - 4 * A * C;
  if (disc < -1e-9 * (B * B + Math.abs(4 * A * C))) return [];
  // Numerically stable quadratic roots.
  const m = -0.5 * (B + (B >= 0 ? 1 : -1) * Math.sqrt(Math.max(0, disc)));
  const ts = [m / A];
  if (m !== 0) ts.push(C / m);
  return ts.map(at);
}

/** Newton polish of (x, y, r) on the true distance equations. */
function refineTangency(cons: readonly TangentConstraint[], signs: Vec3, start: Vec3): Vec3 {
  const evaluate = (v: Vec3): { f: number[]; rows: Vec3[]; err: number } | null => {
    const f: number[] = [];
    const rows: Vec3[] = [];
    for (let i = 0; i < 3; i++) {
      const con = cons[i];
      const s = signs[i];
      if (con.kind === 'line') {
        f.push(con.n.x * v[0] + con.n.y * v[1] + con.c - s * v[2]);
        rows.push([con.n.x, con.n.y, -s]);
      } else {
        const dx = v[0] - con.center.x;
        const dy = v[1] - con.center.y;
        const l = Math.hypot(dx, dy);
        if (l < 1e-12) return null;
        const e = con.R + s * v[2] >= 0 ? 1 : -1;
        f.push(l - e * (con.R + s * v[2]));
        rows.push([dx / l, dy / l, -e * s]);
      }
    }
    return { f, rows, err: Math.hypot(...f) };
  };

  let best = start;
  let state = evaluate(best);
  for (let it = 0; it < 12 && state && state.err > 1e-15; it++) {
    const step = solve3(state.rows, state.f);
    if (!step) break;
    const next: Vec3 = [best[0] - step[0], best[1] - step[1], best[2] - step[2]];
    const nextState = evaluate(next);
    if (!nextState || !(nextState.err < state.err)) break;
    best = next;
    state = nextState;
  }
  return best;
}

/** True when the circle touches the primitive itself rather than only its extension. */
function touchesPrimitive(prim: CurvePrimitive, circle: Circle2D): boolean {
  const c = circle.center;
  if (prim.kind === 'circle' || prim.kind === 'xline') return true;
  if (prim.kind === 'arc') {
    const enclosing = circle.radius > prim.radius && dist(c, prim.center) < circle.radius;
    const ang = enclosing ? angleBetweenPoints(c, prim.center) : angleBetweenPoints(prim.center, c);
    return isAngleOnArc(ang, prim.startAngle, prim.endAngle, !!prim.clockwise);
  }
  const origin = prim.kind === 'segment' ? prim.p1 : prim.origin;
  const v = prim.kind === 'segment' ? sub(prim.p2, prim.p1) : prim.dir;
  const t = dot(sub(c, origin), v) / dot(v, v);
  return t >= -1e-6 && (prim.kind === 'ray' || t <= 1 + 1e-6);
}

/**
 * Circle tangent to three primitives (CIRCLE, Tan-Tan-Tan). All tangent circles are found
 * analytically (lines = incircle/excircles, mixed lines and circles = Apollonius) and polished
 * with Newton iterations.
 *
 * With `hint` the solution whose center is nearest to it wins. Otherwise solutions touching the
 * primitives themselves (not just their extensions) are preferred, then the smallest radius, so
 * three triangle sides give the incircle. Returns null when no finite tangent circle exists.
 */
export function circleFromTTT(
  c1: CurvePrimitive,
  c2: CurvePrimitive,
  c3: CurvePrimitive,
  hint?: Point2D,
): Circle2D | null {
  const prims = [c1, c2, c3];

  // Normalize to local coordinates of roughly unit size.
  const ref: Point2D[] = [];
  let maxRadius = 0;
  for (const p of prims) {
    if (p.kind === 'segment') ref.push(p.p1, p.p2);
    else if (p.kind === 'ray' || p.kind === 'xline') ref.push(p.origin);
    else {
      ref.push(p.center);
      maxRadius = Math.max(maxRadius, p.radius);
    }
  }
  const o: Point2D = {
    x: ref.reduce((s, p) => s + p.x, 0) / ref.length,
    y: ref.reduce((s, p) => s + p.y, 0) / ref.length,
  };
  const extent = Math.max(maxRadius, ...ref.map((p) => dist(p, o)));
  const size = extent > EPS ? extent : 1;
  const local = (p: Point2D): Point2D => ({ x: (p.x - o.x) / size, y: (p.y - o.y) / size });

  const cons: TangentConstraint[] = [];
  for (const p of prims) {
    if (p.kind === 'circle' || p.kind === 'arc') {
      if (!(p.radius > EPS)) return null;
      cons.push({ kind: 'circle', center: local(p.center), R: p.radius / size });
    } else {
      const dir = norm(p.kind === 'segment' ? sub(p.p2, p.p1) : p.dir);
      if (isZeroVec(dir)) return null;
      const n = perp(dir);
      cons.push({ kind: 'line', n, c: -dot(n, local(p.kind === 'segment' ? p.p1 : p.origin)) });
    }
  }

  const found: Array<{ circle: Circle2D; v: Vec3 }> = [];
  for (let mask = 0; mask < 8; mask++) {
    const signs: Vec3 = [mask & 1 ? -1 : 1, mask & 2 ? -1 : 1, mask & 4 ? -1 : 1];
    for (const raw of solveTangency(cons, signs)) {
      const v = refineTangency(cons, signs, raw);
      const [x, y, r] = v;
      if (!v.every(Number.isFinite) || r < 1e-9 || r > 1e7) continue;
      const tol = 1e-7 * Math.max(1, r);
      const ok = cons.every((con) => {
        if (con.kind === 'line') return Math.abs(Math.abs(con.n.x * x + con.n.y * y + con.c) - r) <= tol;
        const l = Math.hypot(x - con.center.x, y - con.center.y);
        if (l <= tol && Math.abs(con.R - r) <= tol) return false; // the input circle itself
        return Math.abs(l - Math.abs(con.R - r)) <= tol || Math.abs(l - con.R - r) <= tol;
      });
      if (!ok) continue;
      if (found.some((f) => Math.hypot(f.v[0] - x, f.v[1] - y, f.v[2] - r) <= tol)) continue;
      found.push({ v, circle: { center: { x: o.x + x * size, y: o.y + y * size }, radius: r * size } });
    }
  }
  if (found.length === 0) return null;

  const ranked = found.map(({ circle }) => ({
    circle,
    hintDist: hint ? dist(circle.center, hint) : 0,
    touched: prims.filter((p) => touchesPrimitive(p, circle)).length,
  }));
  ranked.sort(
    (a, b) => a.hintDist - b.hintDist || b.touched - a.touched || a.circle.radius - b.circle.radius,
  );
  return ranked[0].circle;
}

// ---------- ARC CONSTRUCTORS ----------
// As elsewhere in the geometry kernel, arcs are always stored CCW (`clockwise: false`); a clockwise
// construction swaps start and end angle.

/** ARC Start, Center, End: CCW from `start`; `end` only fixes the end direction. */
export function arcFromStartCenterEnd(start: Point2D, center: Point2D, end: Point2D): Arc2D | null {
  const radius = dist(center, start);
  if (radius < EPS || dist(center, end) < EPS) return null;
  const startAngle = normalizeAngle(angleBetweenPoints(center, start));
  const endAngle = normalizeAngle(angleBetweenPoints(center, end));
  const sweep = arcSweepCCW(startAngle, endAngle);
  if (sweep < 1e-9 || sweep > TWO_PI - 1e-9) return null;
  return { center: clonePt(center), radius, startAngle, endAngle, clockwise: false };
}

/** ARC Start, Center, Angle: positive = CCW, negative = CW. */
export function arcFromStartCenterAngle(start: Point2D, center: Point2D, angleRad: number): Arc2D | null {
  if (!(Math.abs(angleRad) < TWO_PI - 1e-9)) return null;
  return arcFromCenterStartAngle(center, start, angleRad);
}

/** ARC Start, Center, chord Length: CCW; positive = minor arc, negative = major arc. */
export function arcFromStartCenterLength(start: Point2D, center: Point2D, chordLen: number): Arc2D | null {
  const radius = dist(center, start);
  const ratio = Math.abs(chordLen) / (2 * radius);
  if (radius < EPS || !(Math.abs(chordLen) > EPS) || ratio > 1 + 1e-9) return null;
  const minor = 2 * Math.asin(Math.min(1, ratio));
  return arcFromStartCenterAngle(start, center, chordLen > 0 ? minor : TWO_PI - minor);
}

/** ARC Start, End, Direction: leaves `start` along `tangentDir`. Null if it degenerates to a line. */
export function arcFromStartEndDirection(start: Point2D, end: Point2D, tangentDir: Point2D): Arc2D | null {
  const chord = sub(end, start);
  const t = norm(tangentDir);
  if (isZeroVec(t) || dist(start, end) < EPS) return null;
  // The tangent-chord angle is half the included angle.
  const half = Math.atan2(cross(t, chord), dot(t, chord));
  return arcFromStartEndAngle(start, end, 2 * half);
}

/** ARC Continue: tangent to the previous line/arc at its end point. */
export function arcContinueFromTangent(lastEnd: Point2D, lastTangent: Point2D, nextEnd: Point2D): Arc2D | null {
  return arcFromStartEndDirection(lastEnd, nextEnd, lastTangent);
}

// ---------- RECTANG / POLYGON ----------

/**
 * Closed polyline vertices for RECTANG with optional Chamfer, Fillet (exact 90 degree bulges) and
 * Rotation about `corner`. Width/height may be negative. Fillet takes precedence over Chamfer;
 * corner treatment that does not fit is skipped, as in AutoCAD.
 */
export function rectangAdvancedVertices(
  corner: Point2D,
  width: number,
  height: number,
  opts: { chamfer?: number; fillet?: number; rotationRad?: number } = {},
): PolylineVertex[] {
  const rot = opts.rotationRad ?? 0;
  const base: Point2D[] = [
    { x: corner.x, y: corner.y },
    { x: corner.x + width, y: corner.y },
    { x: corner.x + width, y: corner.y + height },
    { x: corner.x, y: corner.y + height },
  ];
  const fillet = Math.max(0, opts.fillet ?? 0);
  const requested = fillet > EPS ? fillet : Math.max(0, opts.chamfer ?? 0);
  const shortSide = Math.min(Math.abs(width), Math.abs(height));
  const cut = requested > EPS && 2 * requested <= shortSide * (1 + 1e-9) ? requested : 0;
  const bulge = fillet > EPS ? Math.tan(Math.PI / 8) * Math.sign(width * height) : 0;

  let verts: PolylineVertex[] = [];
  if (cut === 0) {
    verts = base.map((p) => ({ x: p.x, y: p.y, bulge: 0 }));
  } else {
    for (let i = 0; i < 4; i++) {
      const cur = base[i];
      const a = add(cur, scale(norm(sub(base[(i + 3) % 4], cur)), cut));
      const b = add(cur, scale(norm(sub(base[(i + 1) % 4], cur)), cut));
      verts.push({ x: a.x, y: a.y, bulge }, { x: b.x, y: b.y, bulge: 0 });
    }
    // When the cuts use up a whole side, its straight piece has zero length: drop it.
    const all = verts;
    verts = all.filter((v, i) => i % 2 === 0 || dist(v, all[(i + 1) % 8]) > 1e-8 * shortSide);
  }
  if (rot === 0) return verts;
  return verts.map((v) => ({ ...rotatePoint(v, corner, rot), bulge: v.bulge }));
}

export interface RectangBuildResult {
  vertices: PolylineVertex[];
  localW: number;
  localH: number;
  rotRad: number;
  hasCornerCut: boolean;
  hasExplicitNonCardinalRot: boolean;
}

/**
 * Shared RECTANG corner-to-corner geometry builder & validator used identically by
 * live rubber-band preview, live constraint inference, and final command commit.
 */
export function buildRectangFromCorners(
  corner1: Point2D,
  corner2: Point2D,
  opts: { chamfer?: number; fillet?: number; rotationDeg?: number } = {},
): RectangBuildResult | null {
  const chamfer = opts.chamfer ?? 0;
  const fillet = opts.fillet ?? 0;
  const rotDeg = opts.rotationDeg ?? 0;
  const rotRad = rotDeg * DEG2RAD;
  const dx = corner2.x - corner1.x;
  const dy = corner2.y - corner1.y;
  const localW = rotRad !== 0 ? dx * Math.cos(-rotRad) - dy * Math.sin(-rotRad) : dx;
  const localH = rotRad !== 0 ? dx * Math.sin(-rotRad) + dy * Math.cos(-rotRad) : dy;
  if (Math.abs(localW) < 1e-6 || Math.abs(localH) < 1e-6) return null;
  const vertices: PolylineVertex[] =
    chamfer > 0 || fillet > 0 || rotRad !== 0
      ? rectangAdvancedVertices(corner1, localW, localH, { chamfer, fillet, rotationRad: rotRad })
      : [
          { x: corner1.x, y: corner1.y, bulge: 0 },
          { x: corner2.x, y: corner1.y, bulge: 0 },
          { x: corner2.x, y: corner2.y, bulge: 0 },
          { x: corner1.x, y: corner2.y, bulge: 0 },
        ];
  const hasCornerCut =
    (chamfer > 0 || fillet > 0) && (vertices.length !== 4 || dist(vertices[0], corner1) > 1e-6);
  const hasExplicitNonCardinalRot =
    rotRad !== 0 && Math.abs(Math.sin(rotRad)) > 1e-9 && Math.abs(Math.cos(rotRad)) > 1e-9;
  return { vertices, localW, localH, rotRad, hasCornerCut, hasExplicitNonCardinalRot };
}

/** POLYGON Edge: regular polygon on the left of edge p1 -> p2 (CCW, starting at p1, p2). */
export function polygonFromEdge(p1: Point2D, p2: Point2D, sides: number): Point2D[] {
  const edge = dist(p1, p2);
  if (!(edge > EPS) || !Number.isFinite(sides)) return [];
  const n = Math.max(3, Math.round(sides));
  const apothem = edge / (2 * Math.tan(Math.PI / n));
  const center = add(midpoint(p1, p2), scale(perp(norm(sub(p2, p1))), apothem));
  const pts = [clonePt(p1), clonePt(p2)];
  for (let i = 2; i < n; i++) pts.push(rotatePoint(p1, center, (TWO_PI * i) / n));
  return pts;
}
