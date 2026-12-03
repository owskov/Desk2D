import { EPS, TWO_PI, Matrix2D, Point2D, Vec2 } from './types';

export function pt(x: number, y: number): Point2D {
  return { x, y };
}

export function clonePt(p: Point2D): Point2D {
  return { x: p.x, y: p.y };
}

export function add(a: Point2D, b: Point2D): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Point2D, b: Point2D): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(v: Vec2, s: number): Vec2 {
  return { x: v.x * s, y: v.y * s };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function lenSq(v: Vec2): number {
  return v.x * v.x + v.y * v.y;
}

export function len(v: Vec2): number {
  return Math.hypot(v.x, v.y);
}

export function distSq(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function eqPt(a: Point2D, b: Point2D, tol = 1e-6): boolean {
  return distSq(a, b) <= tol * tol;
}

export function norm(v: Vec2): Vec2 {
  const l = len(v);
  if (l < EPS) return { x: 0, y: 0 };
  return { x: v.x / l, y: v.y / l };
}

export function perp(v: Vec2): Vec2 {
  return { x: -v.y, y: v.x };
}

export function lerp(a: Point2D, b: Point2D, t: number): Point2D {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function midpoint(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

export function angleOf(v: Vec2): number {
  return Math.atan2(v.y, v.x);
}

export function angleBetweenPoints(a: Point2D, b: Point2D): number {
  return Math.atan2(b.y - a.y, b.x - a.x);
}

export function polarPoint(origin: Point2D, distance: number, angleRad: number): Point2D {
  return {
    x: origin.x + distance * Math.cos(angleRad),
    y: origin.y + distance * Math.sin(angleRad),
  };
}

/** Normalize angle to [0, 2*PI) */
export function normalizeAngle(a: number): number {
  let r = a % TWO_PI;
  if (r < 0) r += TWO_PI;
  if (Math.abs(r - TWO_PI) < EPS) r = 0;
  return r;
}

/** Normalize angle to (-PI, PI] */
export function normalizeAngleSigned(a: number): number {
  let r = normalizeAngle(a);
  if (r > Math.PI) r -= TWO_PI;
  return r;
}

/** CCW sweep from start to end in [0, 2*PI]. If start ~= end returns 2*PI if full else 0 */
export function arcSweepCCW(startAngle: number, endAngle: number): number {
  const s = normalizeAngle(startAngle);
  const e = normalizeAngle(endAngle);
  let sweep = e - s;
  if (sweep <= 0) sweep += TWO_PI;
  return sweep;
}

/** Check if angle `a` lies on arc from startAngle to endAngle */
export function isAngleOnArc(
  angle: number,
  startAngle: number,
  endAngle: number,
  clockwise = false,
  tol = 1e-6,
): boolean {
  const a = normalizeAngle(angle);
  const s = normalizeAngle(startAngle);
  const e = normalizeAngle(endAngle);

  if (!clockwise) {
    const sweep = arcSweepCCW(s, e);
    const delta = normalizeAngle(a - s);
    return delta <= sweep + tol || delta >= TWO_PI - tol;
  } else {
    const sweep = arcSweepCCW(e, s);
    const delta = normalizeAngle(s - a);
    return delta <= sweep + tol || delta >= TWO_PI - tol;
  }
}

export function rotatePoint(p: Point2D, center: Point2D, angleRad: number): Point2D {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * c - dy * s,
    y: center.y + dx * s + dy * c,
  };
}

export function scalePoint(p: Point2D, center: Point2D, sx: number, sy = sx): Point2D {
  return {
    x: center.x + (p.x - center.x) * sx,
    y: center.y + (p.y - center.y) * sy,
  };
}

export function mirrorPoint(p: Point2D, lineP1: Point2D, lineP2: Point2D): Point2D {
  const dx = lineP2.x - lineP1.x;
  const dy = lineP2.y - lineP1.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < EPS) return clonePt(p);
  const t = ((p.x - lineP1.x) * dx + (p.y - lineP1.y) * dy) / l2;
  const projX = lineP1.x + t * dx;
  const projY = lineP1.y + t * dy;
  return {
    x: 2 * projX - p.x,
    y: 2 * projY - p.y,
  };
}

/** Signed perpendicular distance from point p to infinite line (p1 -> p2) */
export function signedDistPointToLine(p: Point2D, p1: Point2D, p2: Point2D): number {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const l = Math.hypot(dx, dy);
  if (l < EPS) return dist(p, p1);
  return ((p.x - p1.x) * -dy + (p.y - p1.y) * dx) / l;
}

/** Project point onto infinite line (p1 -> p2), returns projected point and parameter t */
export function projectPointOnLine(
  p: Point2D,
  p1: Point2D,
  p2: Point2D,
): { point: Point2D; t: number } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < EPS) return { point: clonePt(p1), t: 0 };
  const t = ((p.x - p1.x) * dx + (p.y - p1.y) * dy) / l2;
  return { point: { x: p1.x + t * dx, y: p1.y + t * dy }, t };
}

/** Closest point on finite segment [p1, p2] */
export function closestPointOnSegment(
  p: Point2D,
  p1: Point2D,
  p2: Point2D,
): { point: Point2D; t: number; dist: number } {
  const proj = projectPointOnLine(p, p1, p2);
  const t = Math.max(0, Math.min(1, proj.t));
  const point = { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
  return { point, t, dist: dist(p, point) };
}

export function distPointToSegment(p: Point2D, p1: Point2D, p2: Point2D): number {
  return closestPointOnSegment(p, p1, p2).dist;
}

// ---------- Affine 2D Matrix ----------

export function matIdentity(): Matrix2D {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

export function matTranslate(tx: number, ty: number): Matrix2D {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

export function matScale(sx: number, sy = sx): Matrix2D {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}

export function matRotate(angleRad: number): Matrix2D {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return { a: c, b: s, c: -s, d: c, e: 0, f: 0 };
}

export function matMultiply(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

export function matApply(m: Matrix2D, p: Point2D): Point2D {
  return {
    x: m.a * p.x + m.c * p.y + m.e,
    y: m.b * p.x + m.d * p.y + m.f,
  };
}

export function matInvert(m: Matrix2D): Matrix2D | null {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < EPS) return null;
  const inv = 1 / det;
  return {
    a: m.d * inv,
    b: -m.b * inv,
    c: -m.c * inv,
    d: m.a * inv,
    e: (m.c * m.f - m.d * m.e) * inv,
    f: (m.b * m.e - m.a * m.f) * inv,
  };
}

/** Compose standard CAD Block Insert transform: Translate(pos) * Rotate(rot) * Scale(sx, sy) * Translate(-base) */
export function matBlockTransform(
  position: Point2D,
  rotationRad: number,
  scaleX: number,
  scaleY: number,
  basePoint: Point2D = { x: 0, y: 0 },
): Matrix2D {
  let m = matTranslate(position.x, position.y);
  m = matMultiply(m, matRotate(rotationRad));
  m = matMultiply(m, matScale(scaleX, scaleY));
  if (basePoint.x !== 0 || basePoint.y !== 0) {
    m = matMultiply(m, matTranslate(-basePoint.x, -basePoint.y));
  }
  return m;
}
