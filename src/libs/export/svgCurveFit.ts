import type { Point2D, PolylineVertex } from '@geom/index';

/**
 * Curve → arc fitting for SVG import (svg-import-kurver-01).
 *
 * Bézier curves and non-circular elliptical arcs become runs of circular arcs (polyline bulges) and straight
 * pieces that stay within a tolerance of the mathematical curve. A bulged polyline is the one object type that
 * keeps the curve exactly the same through .f2d, DXF (LWPOLYLINE), DWG, PDF and laser/CAM output: splines are
 * simplified by the DWG writer and by many cutting programs, while arcs and lines are read everywhere.
 * Circular SVG arcs are written as exact bulges, so no fitting error is added for them.
 */

/** Point at parameter t, written into `o` (and returned). */
export type CurveFn = (t: number, o: Point2D) => Point2D;

const MAX_DEPTH = 18;
/** Sample positions inside a piece (besides its midpoint) used to measure the deviation. */
const SAMPLES = [0.125, 0.25, 0.375, 0.625, 0.75, 0.875];
/** Where the deviation of a 3-point arc or a chord peaks first (near ¼ and ¾), so a failing try stops early. */
const CHECK_ORDER = [1, 4, 0, 5, 2, 3];
const TWO_PI = Math.PI * 2;

/** Append `p` as the end of a segment from the current last vertex; `bulge` describes that segment. */
export function pushBulgeVertex(out: PolylineVertex[], p: Point2D, bulge: number, eps: number): void {
  const prev = out[out.length - 1];
  if (prev && Math.abs(prev.x - p.x) <= eps && Math.abs(prev.y - p.y) <= eps) return;
  if (prev) {
    if (Math.abs(bulge) > 1e-12) prev.bulge = bulge;
    else delete prev.bulge;
  }
  out.push({ x: p.x, y: p.y });
}

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** Normalised angle travelled from `a0` in direction `dir` (+1 CCW, −1 CW), in [0, 2π). */
function travelled(a0: number, a: number, dir: number): number {
  const r = ((a - a0) * dir) % TWO_PI;
  return r < 0 ? r + TWO_PI : r;
}

/** Reused sample points per recursion depth (6 samples + the midpoint), so fitting allocates almost nothing. */
const SCRATCH: Point2D[][] = Array.from({ length: MAX_DEPTH + 2 }, () => Array.from({ length: 7 }, () => ({ x: 0, y: 0 })));

/**
 * Fit `f` on [t0, t1] (f(t0) is already the last vertex of `out`) with arcs and lines within `tol`.
 * `p1` is the exact end point, so consecutive curves meet without a gap. `f(t, o)` writes the point into `o`.
 */
export function fitCurveToBulges(
  out: PolylineVertex[],
  f: CurveFn,
  t0: number,
  t1: number,
  p0: Point2D,
  p1: Point2D,
  tol: number,
  eps: number,
  depth = 0,
): void {
  const dt = t1 - t0;
  const tm = t0 + dt * 0.5;
  const scr = SCRATCH[Math.min(depth, MAX_DEPTH + 1)];
  const pm = f(tm, scr[6]);
  // Samples are evaluated only when a test needs them: most tries fail on the first one.
  let have = 0;
  const at = (i: number): Point2D => {
    if (!(have & (1 << i))) {
      f(t0 + dt * SAMPLES[i], scr[i]);
      have |= 1 << i;
    }
    return scr[i];
  };

  // A straight piece is enough when every sample is within the tolerance of the chord.
  let straight = distToSegment(pm, p0, p1) <= tol;
  for (let j = 0; straight && j < CHECK_ORDER.length; j++) straight = distToSegment(at(CHECK_ORDER[j]), p0, p1) <= tol;
  if (straight) {
    pushBulgeVertex(out, p1, 0, eps);
    return;
  }

  let splitInto = 2;
  // Circle through start, middle and end.
  const ax = p0.x, ay = p0.y, bx = pm.x, by = pm.y, cx = p1.x, cy = p1.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) > 1e-18) {
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    const r = Math.hypot(ax - ux, ay - uy);
    const dir = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0 ? 1 : -1;
    // Every sample must lie on the circle …
    let ok = true;
    for (let j = 0; j < CHECK_ORDER.length; j++) {
      const q = at(CHECK_ORDER[j]);
      const err = Math.abs(Math.hypot(q.x - ux, q.y - uy) - r);
      if (err > tol) {
        // The first samples sit where the error peaks, so this one also tells how far to split.
        ok = false;
        splitInto = splitCount(err, tol);
        break;
      }
    }
    // … and in order along the arc (no loop or cusp hidden inside): each step turns the same way around the
    // centre. Steps are short, so no step can wrap past half a turn unnoticed.
    if (ok) {
      let px = ax - ux, py = ay - uy;
      for (let i = 0; i <= SAMPLES.length + 1 && ok; i++) {
        const q = i < 3 ? at(i) : i === 3 ? pm : i <= SAMPLES.length ? at(i - 1) : p1;
        const qx = q.x - ux, qy = q.y - uy;
        if ((px * qy - py * qx) * dir <= 0) ok = false;
        px = qx;
        py = qy;
      }
    }
    const a0 = Math.atan2(ay - uy, ax - ux);
    const sweep = ok ? travelled(a0, Math.atan2(cy - uy, cx - ux), dir) : 0;
    if (ok && !(sweep > 0)) ok = false;
    if (ok || depth >= MAX_DEPTH) {
      pushBulgeVertex(out, p1, ok ? Math.tan((dir * sweep) / 4) : 0, eps);
      return;
    }
  } else if (depth >= MAX_DEPTH) {
    pushBulgeVertex(out, p1, 0, eps);
    return;
  }
  if (splitInto <= 2) {
    // pm lives in this depth's scratch, which the deeper calls never touch.
    fitCurveToBulges(out, f, t0, tm, p0, pm, tol, eps, depth + 1);
    fitCurveToBulges(out, f, tm, t1, pm, p1, tol, eps, depth + 1);
    return;
  }
  // The arc error shrinks with about the cube of the piece length: split straight into enough pieces.
  let prev = p0;
  for (let i = 1; i <= splitInto; i++) {
    const tb = i === splitInto ? t1 : t0 + (dt * i) / splitInto;
    const pb = i === splitInto ? p1 : f(tb, { x: 0, y: 0 });
    fitCurveToBulges(out, f, t0 + (dt * (i - 1)) / splitInto, tb, prev, pb, tol, eps, depth + 1);
    prev = pb;
  }
}

function splitCount(worst: number, tol: number): number {
  return Math.max(2, Math.min(16, Math.ceil(Math.cbrt(worst / tol) * 1.6)));
}

/** An ellipse (or circle) in parametric form C + U cos θ + V sin θ, with its principal axes. */
export interface ParamEllipse {
  c: Point2D;
  u: Point2D;
  v: Point2D;
  /** True when U and V are perpendicular and equally long: a circle (also after a mirror). */
  circle: boolean;
  /** Radius for a circle, else the semi-major axis. */
  rx: number;
  ry: number;
  /** Direction of the major axis (radians). */
  rotation: number;
  /** Parameter of the major axis vertex: θ − θ0 is the ellipse's own angle (times `orient`). */
  theta0: number;
  /** +1 when the parametrisation runs counter-clockwise in CAD space, −1 when mirrored. */
  orient: number;
}

export function paramEllipse(c: Point2D, u: Point2D, v: Point2D): ParamEllipse {
  const a = u.x * u.x + u.y * u.y;
  const b = v.x * v.x + v.y * v.y;
  const k = u.x * v.x + u.y * v.y;
  const orient = u.x * v.y - u.y * v.x >= 0 ? 1 : -1;
  const scale = a + b;
  const circle = Math.abs(a - b) <= 1e-9 * scale && Math.abs(k) <= 1e-9 * scale;
  if (circle) {
    const r = Math.sqrt(scale / 2);
    return { c, u, v, circle, rx: r, ry: r, rotation: Math.atan2(u.y, u.x), theta0: 0, orient };
  }
  const theta0 = 0.5 * Math.atan2(2 * k, a - b);
  const cs = Math.cos(theta0), sn = Math.sin(theta0);
  const ax = u.x * cs + v.x * sn, ay = u.y * cs + v.y * sn;
  const bx = -u.x * sn + v.x * cs, by = -u.y * sn + v.y * cs;
  return {
    c, u, v, circle,
    rx: Math.hypot(ax, ay),
    ry: Math.hypot(bx, by),
    rotation: Math.atan2(ay, ax),
    theta0,
    orient,
  };
}

export const ellipsePointAt = (e: ParamEllipse, th: number): Point2D => ellipsePointInto(e, th, { x: 0, y: 0 });

function ellipsePointInto(e: ParamEllipse, th: number, o: Point2D): Point2D {
  const c = Math.cos(th), s = Math.sin(th);
  o.x = e.c.x + e.u.x * c + e.v.x * s;
  o.y = e.c.y + e.u.y * c + e.v.y * s;
  return o;
}

/**
 * Append the arc θ1 → θ1 + dθ of `e` to `out`. A circular arc is written as exact bulges (at most 90° each);
 * an elliptical one is fitted within `tol`.
 */
export function appendEllipseArc(
  out: PolylineVertex[],
  e: ParamEllipse,
  th1: number,
  dth: number,
  end: Point2D,
  tol: number,
  eps: number,
): void {
  const n = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9));
  const step = dth / n;
  let prev = out[out.length - 1] as Point2D;
  for (let i = 1; i <= n; i++) {
    const p = i === n ? end : ellipsePointAt(e, th1 + step * i);
    if (e.circle) pushBulgeVertex(out, p, Math.tan((e.orient * step) / 4), eps);
    else {
      const a = th1 + step * (i - 1);
      fitCurveToBulges(out, (t, o) => ellipsePointInto(e, a + step * t, o), 0, 1, prev, p, tol, eps);
    }
    prev = p;
  }
}

/** The ellipse's own start/end angles (CCW, radians in [0, 2π)) for the arc θ1 → θ1 + dθ. */
export function ellipseEntityAngles(e: ParamEllipse, th1: number, dth: number): { start: number; end: number } {
  const norm = (x: number) => ((x % TWO_PI) + TWO_PI) % TWO_PI;
  const a = e.orient * (th1 - e.theta0);
  const b = e.orient * (th1 + dth - e.theta0);
  return e.orient * dth > 0 ? { start: norm(a), end: norm(b) } : { start: norm(b), end: norm(a) };
}
