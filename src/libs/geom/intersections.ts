import { Arc2D, Circle2D, CurvePrimitive, EPS, Point2D } from './types';
import {
  angleBetweenPoints,
  cross,
  dist,
  eqPt,
  isAngleOnArc,
  len,
  polarPoint,
  sub,
} from './vec';

export interface LineLineHit {
  point: Point2D;
  t1: number;
  t2: number;
}

/**
 * Intersect two lines defined by (a1->a2) and (b1->b2).
 * Returns null if parallel/collinear.
 */
export function intersectInfiniteLines(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
): LineLineHit | null {
  const r = sub(a2, a1);
  const s = sub(b2, b1);
  const lenR = Math.hypot(r.x, r.y);
  const lenS = Math.hypot(s.x, s.y);
  if (lenR < EPS || lenS < EPS) return null;
  const denom = cross(r, s);
  // Scale-invariant parallelism guard: |sin(theta)| <= 1e-12 across micro-mm and 10 km UTM lines
  if (Math.abs(denom) <= 1e-12 * lenR * lenS) return null;
  const qp = sub(b1, a1);
  const t1 = cross(qp, s) / denom;
  const t2 = cross(qp, r) / denom;
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  const point =
    Math.abs(t1) * lenR <= Math.abs(t2) * lenS
      ? { x: a1.x + t1 * r.x, y: a1.y + t1 * r.y }
      : { x: b1.x + t2 * s.x, y: b1.y + t2 * s.y };
  return { point, t1, t2 };
}

function segmentParamTol(segLen: number, worldTol = 1e-6, coordMag = 1): number {
  const effWorldTol = Math.max(worldTol, 32 * Number.EPSILON * Math.max(1, coordMag));
  return segLen > EPS ? Math.min(1e-2, effWorldTol / segLen) : effWorldTol;
}

function ptsCoordMag(a: Point2D, b: Point2D): number {
  return Math.max(1, Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y));
}

export function intersectSegments(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  tol = 1e-6,
): LineLineHit | null {
  const hit = intersectInfiniteLines(a1, a2, b1, b2);
  if (!hit) return null;
  const tol1 = segmentParamTol(dist(a1, a2), tol, ptsCoordMag(a1, a2));
  const tol2 = segmentParamTol(dist(b1, b2), tol, ptsCoordMag(b1, b2));
  if (
    hit.t1 >= -tol1 &&
    hit.t1 <= 1 + tol1 &&
    hit.t2 >= -tol2 &&
    hit.t2 <= 1 + tol2
  ) {
    return hit;
  }
  return null;
}

/**
 * Intersect infinite line (p1->p2) with circle.
 * Returns array of { point, t } where t is line parameter.
 */
export function intersectInfiniteLineCircle(
  p1: Point2D,
  p2: Point2D,
  c: Circle2D,
  tol = 1e-6,
): Array<{ point: Point2D; t: number }> {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const L = Math.hypot(dx, dy);
  if (L < EPS) return [];
  const ux = dx / L;
  const uy = dy / L;
  const fx = p1.x - c.center.x;
  const fy = p1.y - c.center.y;
  // Exact signed projection along unit direction u from p1 to closest point on line to circle center
  const proj = -(fx * ux + fy * uy);
  // Exact perpendicular distance from circle center to infinite line (zero R^2 squaring or cancellation!)
  const hPerp = Math.abs(fx * uy - fy * ux);
  // Directional first-order error bound on hPerp = |fx*uy - fy*ux|:
  // translating a horizontal secant by +1e11 in X has uy=0, so X magnitude contributes ZERO error to hPerp!
  const xMag = Math.max(1, Math.abs(c.center.x), Math.abs(p1.x), Math.abs(p2.x));
  const yMag = Math.max(1, Math.abs(c.center.y), Math.abs(p1.y), Math.abs(p2.y));
  const perpErrScale = Math.max(1, c.radius, xMag * Math.abs(uy) + yMag * Math.abs(ux), Math.hypot(fx, fy));
  const missTol = Math.max(tol, 32 * Number.EPSILON * perpErrScale);
  if (hPerp > c.radius + missTol) return [];
  // Scale ULP tangency threshold by radius & directional error bound so rotated tangents at
  // R=1..1e7 and large offsets (e.g. 5e5, 1e7) emit 1 single tangent point while keeping translated secants exact!
  const ulpTangency = Math.max(Math.min(1e-11, c.radius * 1e-9), 32 * Number.EPSILON * perpErrScale);
  if (hPerp >= c.radius - ulpTangency) {
    const t = proj / L;
    return [{ point: { x: p1.x + t * dx, y: p1.y + t * dy }, t }];
  }
  const halfChord = Math.sqrt((c.radius - hPerp) * (c.radius + hPerp));
  const t1 = (proj - halfChord) / L;
  const t2 = (proj + halfChord) / L;
  const out: Array<{ point: Point2D; t: number }> = [
    { point: { x: p1.x + t1 * dx, y: p1.y + t1 * dy }, t: t1 },
  ];
  // Deduplicate by world-space chord separation (2 * halfChord), never dimensionless |t2 - t1|!
  if (2 * halfChord > 1e-7) {
    out.push({ point: { x: p1.x + t2 * dx, y: p1.y + t2 * dy }, t: t2 });
  }
  return out;
}

export function intersectSegmentCircle(
  p1: Point2D,
  p2: Point2D,
  c: Circle2D,
  tol = 1e-6,
): Array<{ point: Point2D; t: number }> {
  const tTol = segmentParamTol(dist(p1, p2), tol, ptsCoordMag(p1, p2));
  return intersectInfiniteLineCircle(p1, p2, c, tol).filter(
    (h) => h.t >= -tTol && h.t <= 1 + tTol,
  );
}

/** Convert a drawing distance to radians, keeping the small-radius cap and numerical floor. */
export function arcAngleTol(radius: number, distance = 1e-5): number {
  return Math.max(1e-11, distance / Math.max(1, radius));
}

export function intersectSegmentArc(
  p1: Point2D,
  p2: Point2D,
  arc: Arc2D,
  tol = 1e-6,
): Array<{ point: Point2D; t: number }> {
  const angTol = arcAngleTol(arc.radius);
  return intersectSegmentCircle(p1, p2, arc, tol).filter((h) => {
    const ang = angleBetweenPoints(arc.center, h.point);
    return isAngleOnArc(ang, arc.startAngle, arc.endAngle, !!arc.clockwise, angTol);
  });
}

export function intersectCircleCircle(c1: Circle2D, c2: Circle2D, tol = 1e-6): Point2D[] {
  // Canonical ordering: smaller radius first, breaking equal-radius ties by center coordinates
  // so outputs are bitwise identical in both operand orders (c1, c2) and (c2, c1)!
  const swapped =
    c1.radius > c2.radius ||
    (c1.radius === c2.radius &&
      (c1.center.x > c2.center.x || (c1.center.x === c2.center.x && c1.center.y > c2.center.y)));
  const small = swapped ? c2 : c1;
  const large = swapped ? c1 : c2;
  const dx = large.center.x - small.center.x;
  const dy = large.center.y - small.center.y;
  const d = Math.hypot(dx, dy);
  if (d < EPS) return []; // concentric

  const rSum = small.radius + large.radius;
  const rDiff = large.radius - small.radius;
  const coordScale = Math.max(
    1,
    small.radius,
    large.radius,
    d,
    Math.abs(small.center.x),
    Math.abs(small.center.y),
    Math.abs(large.center.x),
    Math.abs(large.center.y),
  );
  // ULP-aware tangency tolerance: collapses exact & rotated external/internal tangencies (e.g. R=13e6,
  // r=6.5e6, d=6.5e6) into a single exact point WITHOUT admitting strictly nested near-concentric circles
  // (e.g. R=100 vs R=100.0000005 offset by d=1e-8) or dividing by near-zero 2*d!
  const tangTol = Math.max(Math.min(1e-9, Math.max(1e-12, small.radius * 1e-7)), 32 * Number.EPSILON * coordScale);
  const missTol = Math.min(Math.max(tol, tangTol), Math.max(tangTol, 1e-9));

  if (d > rSum + missTol) return [];
  if (d < rDiff - missTol) return [];

  const ux = dx / d;
  const uy = dy / d;

  // Exact / ULP external tangency -> single exact point along small -> large ray
  if (d >= rSum - tangTol) {
    if (small.radius === large.radius) {
      return [{ x: (small.center.x + large.center.x) * 0.5, y: (small.center.y + large.center.y) * 0.5 }];
    }
    return [{ x: small.center.x + small.radius * ux, y: small.center.y + small.radius * uy }];
  }

  // Exact / ULP internal tangency -> single exact point on large.center -> small.center ray (-u)
  if (d <= rDiff + tangTol) {
    if (d < rDiff - tangTol) return [];
    return [{ x: large.center.x - large.radius * ux, y: large.center.y - large.radius * uy }];
  }

  // Strictly intersecting secant circles (rDiff + tangTol < d < rSum - tangTol):
  // Cancellation-free grouping for BOTH near-equal radii (rSmall >= d) AND huge radius ratios (d > rSmall)!
  const a =
    small.radius >= d
      ? ((small.radius - large.radius) * (small.radius + large.radius) + d * d) / (2 * d)
      : (small.radius * small.radius + (d - large.radius) * (d + large.radius)) / (2 * d);
  if (!Number.isFinite(a) || Math.abs(a) > small.radius + tangTol) return [];
  const hSq = (small.radius - a) * (small.radius + a);
  const h = hSq > 0 ? Math.sqrt(hSq) : 0;
  const xm = small.radius === large.radius ? (small.center.x + large.center.x) * 0.5 : small.center.x + a * ux;
  const ym = small.radius === large.radius ? (small.center.y + large.center.y) * 0.5 : small.center.y + a * uy;
  const rx = -uy * h;
  const ry = ux * h;

  const p1 = { x: xm + rx, y: ym + ry };
  const p2 = { x: xm - rx, y: ym - ry };
  if (2 * h <= 1e-7 || eqPt(p1, p2, 1e-7)) return [p1];
  return [p1, p2];
}

export function intersectCircleArc(c: Circle2D, arc: Arc2D, tol = 1e-6): Point2D[] {
  const angTol = arcAngleTol(arc.radius);
  return intersectCircleCircle(c, arc, tol).filter((p) => {
    const ang = angleBetweenPoints(arc.center, p);
    return isAngleOnArc(ang, arc.startAngle, arc.endAngle, !!arc.clockwise, angTol);
  });
}

export function intersectArcArc(a1: Arc2D, a2: Arc2D, tol = 1e-6): Point2D[] {
  const tol1 = arcAngleTol(a1.radius);
  const tol2 = arcAngleTol(a2.radius);
  return intersectCircleCircle(a1, a2, tol).filter((p) => {
    const ang1 = angleBetweenPoints(a1.center, p);
    const ang2 = angleBetweenPoints(a2.center, p);
    return (
      isAngleOnArc(ang1, a1.startAngle, a1.endAngle, !!a1.clockwise, tol1) &&
      isAngleOnArc(ang2, a2.startAngle, a2.endAngle, !!a2.clockwise, tol2)
    );
  });
}

function checkLinearParam(kind: 'segment' | 'ray' | 'xline', t: number, segLen = 1, worldTol = 1e-6, coordMag = 1): boolean {
  if (kind === 'xline') return true;
  const tTol = segmentParamTol(segLen, worldTol, coordMag);
  if (kind === 'ray') return t >= -tTol;
  return t >= -tTol && t <= 1 + tTol;
}

function linearEndpoints(prim: Extract<CurvePrimitive, { kind: 'segment' | 'ray' | 'xline' }>): [Point2D, Point2D] {
  if (prim.kind === 'segment') return [prim.p1, prim.p2];
  return [prim.origin, { x: prim.origin.x + prim.dir.x, y: prim.origin.y + prim.dir.y }];
}

/**
 * Generic intersection between any two 2D CAD curve primitives.
 * If `extendFirst` is true, the first primitive is treated as infinite (xline / full circle)
 * — ideal for EXTEND command!
 */
export function intersectPrimitives(
  a: CurvePrimitive,
  b: CurvePrimitive,
  extendFirst = false,
): Point2D[] {
  const isLinA = a.kind === 'segment' || a.kind === 'ray' || a.kind === 'xline';
  const isLinB = b.kind === 'segment' || b.kind === 'ray' || b.kind === 'xline';

  if (isLinA && isLinB) {
    const [a1, a2] = linearEndpoints(a);
    const [b1, b2] = linearEndpoints(b);
    const hit = intersectInfiniteLines(a1, a2, b1, b2);
    if (!hit) return [];
    const okA = extendFirst || checkLinearParam(a.kind, hit.t1, dist(a1, a2), 1e-6, ptsCoordMag(a1, a2));
    const okB = checkLinearParam(b.kind, hit.t2, dist(b1, b2), 1e-6, ptsCoordMag(b1, b2));
    return okA && okB ? [hit.point] : [];
  }

  if (isLinA && (b.kind === 'circle' || b.kind === 'arc')) {
    const [a1, a2] = linearEndpoints(a);
    const lenA = dist(a1, a2);
    const magA = ptsCoordMag(a1, a2);
    const hits = intersectInfiniteLineCircle(a1, a2, b);
    const res: Point2D[] = [];
    for (const h of hits) {
      if (!extendFirst && !checkLinearParam(a.kind, h.t, lenA, 1e-6, magA)) continue;
      if (b.kind === 'arc') {
        const ang = angleBetweenPoints(b.center, h.point);
        if (!isAngleOnArc(ang, b.startAngle, b.endAngle, !!b.clockwise, arcAngleTol(b.radius))) continue;
      }
      res.push(h.point);
    }
    return res;
  }

  if ((a.kind === 'circle' || a.kind === 'arc') && isLinB) {
    const [b1, b2] = linearEndpoints(b);
    const lenB = dist(b1, b2);
    const magB = ptsCoordMag(b1, b2);
    const hits = intersectInfiniteLineCircle(b1, b2, a);
    const res: Point2D[] = [];
    for (const h of hits) {
      if (!checkLinearParam(b.kind, h.t, lenB, 1e-6, magB)) continue;
      if (!extendFirst && a.kind === 'arc') {
        const ang = angleBetweenPoints(a.center, h.point);
        if (!isAngleOnArc(ang, a.startAngle, a.endAngle, !!a.clockwise, arcAngleTol(a.radius))) continue;
      }
      res.push(h.point);
    }
    return res;
  }

  if ((a.kind === 'circle' || a.kind === 'arc') && (b.kind === 'circle' || b.kind === 'arc')) {
    const pts = intersectCircleCircle(a, b);
    return pts.filter((p) => {
      if (!extendFirst && a.kind === 'arc') {
        const ang = angleBetweenPoints(a.center, p);
        if (!isAngleOnArc(ang, a.startAngle, a.endAngle, !!a.clockwise, arcAngleTol(a.radius))) return false;
      }
      if (b.kind === 'arc') {
        const ang = angleBetweenPoints(b.center, p);
        if (!isAngleOnArc(ang, b.startAngle, b.endAngle, !!b.clockwise, arcAngleTol(b.radius))) return false;
      }
      return true;
    });
  }

  return [];
}

/** Exact tangent points on a circle from an external point (used by OSNAP Tangent) */
export function tangentPointsFromPointToCircle(p: Point2D, c: Circle2D): Point2D[] {
  const d = dist(p, c.center);
  if (d < c.radius - 1e-6) return [];
  if (Math.abs(d - c.radius) <= 1e-6) {
    return [polarPoint(c.center, c.radius, angleBetweenPoints(c.center, p))];
  }
  const baseAngle = angleBetweenPoints(c.center, p);
  const alpha = Math.acos(Math.min(1, c.radius / d));
  return [
    polarPoint(c.center, c.radius, baseAngle + alpha),
    polarPoint(c.center, c.radius, baseAngle - alpha),
  ];
}

/** Deduplicate intersection points within tolerance */
export function dedupePoints(points: readonly Point2D[], tol = 1e-5): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    if (!out.some((q) => eqPt(p, q, tol))) {
      out.push(p);
    }
  }
  return out;
}

/** Test if segment intersects axis-aligned rectangle (for Crossing Selection, including 0D point & 1D collinear boxes at any coordinate origin) */
export function segmentIntersectsRect(
  p1: Point2D,
  p2: Point2D,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  // Translate to segment-local origin at p1 so precision is invariant to large coordinate offsets (e.g. X=1e9, Y=6.2e9)
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const segLen = Math.hypot(dx, dy);
  const absX = Math.max(1, Math.abs(p1.x), Math.abs(p2.x), Math.abs(minX), Math.abs(maxX));
  const absY = Math.max(1, Math.abs(p1.y), Math.abs(p2.y), Math.abs(minY), Math.abs(maxY));
  const epsX = Math.max(1e-12 * Math.max(1, segLen), 16 * Number.EPSILON * absX);
  const epsY = Math.max(1e-12 * Math.max(1, segLen), 16 * Number.EPSILON * absY);

  const ex0 = minX - p1.x - epsX;
  const ex1 = maxX - p1.x + epsX;
  const ey0 = minY - p1.y - epsY;
  const ey1 = maxY - p1.y + epsY;

  // Exact Liang-Barsky slab clipping in local coordinates: handles 0D point picks,
  // 1D collinear horizontal/vertical boxes, tiny 2e-9 boxes, and arbitrary large origins.
  let t0 = 0;
  let t1 = 1;
  if (dx === 0) {
    if (0 < ex0 || 0 > ex1) return false;
  } else {
    let tx0 = ex0 / dx;
    let tx1 = ex1 / dx;
    if (tx0 > tx1) {
      const tmp = tx0;
      tx0 = tx1;
      tx1 = tmp;
    }
    if (tx0 > t0) t0 = tx0;
    if (tx1 < t1) t1 = tx1;
    if (t0 > t1) return false;
  }
  if (dy === 0) {
    if (0 < ey0 || 0 > ey1) return false;
  } else {
    let ty0 = ey0 / dy;
    let ty1 = ey1 / dy;
    if (ty0 > ty1) {
      const tmp = ty0;
      ty0 = ty1;
      ty1 = tmp;
    }
    if (ty0 > t0) t0 = ty0;
    if (ty1 < t1) t1 = ty1;
    if (t0 > t1) return false;
  }
  return t0 <= t1;
}

/** Normalize direction vector helper */
export function unitDir(p1: Point2D, p2: Point2D): Point2D {
  const v = sub(p2, p1);
  const l = len(v);
  return l < EPS ? { x: 1, y: 0 } : { x: v.x / l, y: v.y / l };
}
