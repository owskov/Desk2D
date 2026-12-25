import { Arc2D, Circle2D, Ellipse2D, EPS, Point2D, PolylineVertex, TWO_PI } from './types';
import { ellipseExactPerimeter, polylineExactLength } from './exactMeasure';
import {
  angleBetweenPoints,
  arcSweepCCW,
  dist,
  distPointToSegment,
  isAngleOnArc,
  normalizeAngle,
  polarPoint,
  rotatePoint,
} from './vec';

/** Convert DXF polyline bulge between p1 and p2 into an Arc2D (or null if straight) */
export function bulgeToArc(p1: Point2D, p2: Point2D, bulge: number): Arc2D | null {
  if (!bulge || Math.abs(bulge) < EPS) return null;
  const flipBulge =
    typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
    __FREE2DCAD_MUTANT_HARNESS__ &&
    (globalThis as { __DESK2D_TEST__?: { getMutant?: () => string | null } }).__DESK2D_TEST__?.getMutant?.() ===
      'M05_GEOM_BULGE_SIGN';
  const effBulge = flipBulge ? -bulge : bulge;
  const chord = dist(p1, p2);
  if (chord < EPS) return null;

  const theta = 4 * Math.atan(Math.abs(effBulge));
  const sinHalf = Math.sin(theta / 2);
  if (Math.abs(sinHalf) < EPS) return null;

  const radius = chord / (2 * sinHalf);
  const s = Math.sign(effBulge); // +1 = CCW, -1 = CW
  // Signed sagitta distance from midpoint along left normal
  const midX = (p1.x + p2.x) * 0.5;
  const midY = (p1.y + p2.y) * 0.5;
  const dx = (p2.x - p1.x) / chord;
  const dy = (p2.y - p1.y) / chord;
  // Left unit normal: (-dy, dx)
  const apothem = (chord / 2) * ((1 - effBulge * effBulge) / (2 * effBulge));
  if (!Number.isFinite(radius) || !Number.isFinite(apothem)) return null;
  const cx = midX - dy * apothem;
  const cy = midY + dx * apothem;
  const center = { x: cx, y: cy };

  return {
    center,
    radius: Math.abs(radius),
    startAngle: angleBetweenPoints(center, p1),
    endAngle: angleBetweenPoints(center, p2),
    clockwise: s < 0,
  };
}

export function arcToBulge(startAngle: number, endAngle: number, clockwise = false): number {
  const sweep = clockwise ? arcSweepCCW(endAngle, startAngle) : arcSweepCCW(startAngle, endAngle);
  const b = Math.tan(sweep / 4);
  return clockwise ? -b : b;
}

export function circleFrom2Points(p1: Point2D, p2: Point2D): Circle2D | null {
  const r = dist(p1, p2) * 0.5;
  if (r < EPS) return null;
  return {
    center: { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 },
    radius: r,
  };
}

export function circleFrom3Points(p1: Point2D, p2: Point2D, p3: Point2D): Circle2D | null {
  // Translate to local origin at p1 to prevent catastrophic cancellation at large UTM coordinates
  const bx = p2.x - p1.x;
  const by = p2.y - p1.y;
  const cx = p3.x - p1.x;
  const cy = p3.y - p1.y;
  const d = 2 * (bx * cy - by * cx);
  const lenB = Math.hypot(bx, by);
  const lenC = Math.hypot(cx, cy);
  if (lenB < EPS || lenC < EPS) return null;
  if (Math.abs(d) <= Math.max(1e-18, 1e-12 * lenB * lenC)) return null;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (cy * b2 - by * c2) / d;
  const uy = (bx * c2 - cx * b2) / d;
  const radius = Math.hypot(ux, uy);
  if (!Number.isFinite(radius) || radius < EPS) return null;
  return { center: { x: p1.x + ux, y: p1.y + uy }, radius };
}

/** Create CCW or CW arc passing through p1 -> p2 -> p3 */
export function arcFrom3Points(p1: Point2D, p2: Point2D, p3: Point2D): Arc2D | null {
  const circle = circleFrom3Points(p1, p2, p3);
  if (!circle) return null;
  const a1 = normalizeAngle(angleBetweenPoints(circle.center, p1));
  const a2 = normalizeAngle(angleBetweenPoints(circle.center, p2));
  const a3 = normalizeAngle(angleBetweenPoints(circle.center, p3));

  // Check if a2 lies on CCW arc from a1 to a3
  const ccw = isAngleOnArc(a2, a1, a3, false);
  if (ccw) {
    return { center: circle.center, radius: circle.radius, startAngle: a1, endAngle: a3, clockwise: false };
  }
  // Normalize to always CCW by swapping start/end? Keep AutoCAD convention (always CCW):
  // If p1->p2->p3 is CW, in AutoCAD arc goes CCW from a3 to a1!
  return { center: circle.center, radius: circle.radius, startAngle: a3, endAngle: a1, clockwise: false };
}

export function arcEndpoints(arc: Arc2D): { start: Point2D; end: Point2D } {
  return {
    start: polarPoint(arc.center, arc.radius, arc.startAngle),
    end: polarPoint(arc.center, arc.radius, arc.endAngle),
  };
}

export function arcMidpoint(arc: Arc2D): Point2D {
  const sweep = arc.clockwise
    ? -arcSweepCCW(arc.endAngle, arc.startAngle)
    : arcSweepCCW(arc.startAngle, arc.endAngle);
  const midAngle = arc.startAngle + sweep * 0.5;
  return polarPoint(arc.center, arc.radius, midAngle);
}

export function arcLength(arc: Arc2D): number {
  const sweep = arc.clockwise
    ? arcSweepCCW(arc.endAngle, arc.startAngle)
    : arcSweepCCW(arc.startAngle, arc.endAngle);
  return arc.radius * sweep;
}

export function sampleArc(arc: Arc2D, maxSegLen?: number, minSegs = 12): Point2D[] {
  const sweep = arc.clockwise
    ? -arcSweepCCW(arc.endAngle, arc.startAngle)
    : arcSweepCCW(arc.startAngle, arc.endAngle);
  const absSweep = Math.abs(sweep);
  let steps = Math.max(minSegs, Math.ceil((absSweep / TWO_PI) * 64));
  if (maxSegLen && maxSegLen > EPS) {
    steps = Math.max(steps, Math.ceil((arc.radius * absSweep) / maxSegLen));
  }
  steps = Math.min(steps, 512);
  const pts: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = arc.startAngle + sweep * t;
    pts.push({
      x: arc.center.x + arc.radius * Math.cos(a),
      y: arc.center.y + arc.radius * Math.sin(a),
    });
  }
  return pts;
}

export function closestPointOnCircle(p: Point2D, c: Circle2D): { point: Point2D; dist: number; angle: number } {
  const ang = angleBetweenPoints(c.center, p);
  const point = polarPoint(c.center, c.radius, ang);
  return { point, dist: Math.abs(dist(p, c.center) - c.radius), angle: ang };
}

export function closestPointOnArc(p: Point2D, arc: Arc2D): { point: Point2D; dist: number; angle: number } {
  const ang = angleBetweenPoints(arc.center, p);
  const angTol = Math.min(1e-6, Math.max(1e-12, 1e-7 / Math.max(1, arc.radius)));
  if (isAngleOnArc(ang, arc.startAngle, arc.endAngle, !!arc.clockwise, angTol)) {
    const point = polarPoint(arc.center, arc.radius, ang);
    return { point, dist: dist(p, point), angle: ang };
  }
  const { start, end } = arcEndpoints(arc);
  const ds = dist(p, start);
  const de = dist(p, end);
  return ds <= de
    ? { point: start, dist: ds, angle: arc.startAngle }
    : { point: end, dist: de, angle: arc.endAngle };
}

export function pointOnEllipse(el: Ellipse2D, t: number): Point2D {
  const local: Point2D = { x: el.rx * Math.cos(t), y: el.ry * Math.sin(t) };
  if (Math.abs(el.rotation) < EPS) {
    return { x: el.center.x + local.x, y: el.center.y + local.y };
  }
  const rot = rotatePoint(local, { x: 0, y: 0 }, el.rotation);
  return { x: el.center.x + rot.x, y: el.center.y + rot.y };
}

/**
 * Whether an elliptical arc from `start` to `end` (radians, counter-clockwise) is a full ellipse.
 * Exact full turns (either sign) and CCW sweeps within `eps` of 2π are full; a wrapped sliver
 * such as (2π − 5e-7) → 1e-7 is a tiny arc. Shared by sampling, the DXF parser/writer and laser cleanup.
 */
export function isFullEllipseSweep(start: number, end: number, eps = 1e-6): boolean {
  const raw = end - start;
  if (Math.abs(raw) >= TWO_PI - 1e-12) return true;
  if (raw >= TWO_PI - eps) return true;
  return ((raw % TWO_PI) + TWO_PI) % TWO_PI >= TWO_PI - eps;
}

/** Use the raw parameters so even a short arc crossing zero keeps its full sweep. */
export function ellipseArcSweep(start: number, end: number): number {
  const sweep = (end - start) % TWO_PI;
  return sweep <= 0 ? sweep + TWO_PI : sweep;
}

export function sampleEllipse(el: Ellipse2D, segments = 72): Point2D[] {
  const start = el.startAngle ?? 0;
  const end = el.endAngle ?? TWO_PI;
  const isFull = (el.startAngle === undefined && el.endAngle === undefined) || isFullEllipseSweep(start, end);
  const sweep = isFull ? TWO_PI : ellipseArcSweep(start, end);
  const n = Math.max(16, Math.round((sweep / TWO_PI) * segments));
  const pts: Point2D[] = [];
  for (let i = 0; i <= n; i++) {
    pts.push(pointOnEllipse(el, start + (sweep * i) / n));
  }
  return pts;
}

/** Exact perimeter of a full ellipse (arithmetic-geometric mean, see exactMeasure.ts). */
export function ellipsePerimeter(rx: number, ry: number): number {
  return ellipseExactPerimeter(rx, ry);
}

/**
 * Evaluate smooth centripetal Catmull-Rom spline passing through all fit points
 * (authentic AutoCAD SPLINE fit-points mode!).
 */
export function sampleSpline(points: readonly Point2D[], closed = false, segsPerSpan = 16): Point2D[] {
  const n = points.length;
  if (n < 2) return points.map((p) => ({ ...p }));
  if (n === 2) return [{ ...points[0] }, { ...points[1] }];

  const out: Point2D[] = [];
  const totalSpans = closed ? n : n - 1;
  const alpha = 0.5; // centripetal prevents cusps and self-intersections

  const getP = (idx: number): Point2D => {
    if (closed) return points[((idx % n) + n) % n];
    if (idx < 0) {
      // Extrapolate phantom start point
      return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y };
    }
    if (idx >= n) {
      return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y };
    }
    return points[idx];
  };

  for (let i = 0; i < totalSpans; i++) {
    const p0 = getP(i - 1);
    const p1 = getP(i);
    const p2 = getP(i + 1);
    const p3 = getP(i + 2);

    const d01 = Math.max(dist(p0, p1), 1e-4);
    const d12 = Math.max(dist(p1, p2), 1e-4);
    const d23 = Math.max(dist(p2, p3), 1e-4);

    const t0 = 0;
    const t1 = t0 + Math.pow(d01, alpha);
    const t2 = t1 + Math.pow(d12, alpha);
    const t3 = t2 + Math.pow(d23, alpha);

    for (let s = 0; s < segsPerSpan; s++) {
      const t = t1 + ((t2 - t1) * s) / segsPerSpan;
      const A1 = interp(p0, p1, t0, t1, t);
      const A2 = interp(p1, p2, t1, t2, t);
      const A3 = interp(p2, p3, t2, t3, t);
      const B1 = interp(A1, A2, t0, t2, t);
      const B2 = interp(A2, A3, t1, t3, t);
      const C = interp(B1, B2, t1, t2, t);
      out.push(C);
    }
  }
  out.push(closed ? { ...points[0] } : { ...points[n - 1] });
  return out;
}

function interp(a: Point2D, b: Point2D, ta: number, tb: number, t: number): Point2D {
  const denom = tb - ta;
  if (Math.abs(denom) < EPS) return a;
  const u = (t - ta) / denom;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}

/** Decompose an LWPolyline (with optional bulges) into Line segments and Arc2D pieces */
export type PolylinePiece =
  | { kind: 'line'; p1: Point2D; p2: Point2D; index: number }
  | { kind: 'arc'; arc: Arc2D; p1: Point2D; p2: Point2D; index: number };

export function decomposePolyline(vertices: readonly PolylineVertex[], closed: boolean): PolylinePiece[] {
  const pieces: PolylinePiece[] = [];
  const n = vertices.length;
  if (n < 2) return pieces;
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const v1 = vertices[i];
    const v2 = vertices[(i + 1) % n];
    const p1 = { x: v1.x, y: v1.y };
    const p2 = { x: v2.x, y: v2.y };
    if (dist(p1, p2) < EPS) continue;
    const arc = v1.bulge ? bulgeToArc(p1, p2, v1.bulge) : null;
    if (arc) {
      pieces.push({ kind: 'arc', arc, p1, p2, index: i });
    } else {
      pieces.push({ kind: 'line', p1, p2, index: i });
    }
  }
  return pieces;
}

/** Sample a polyline (expanding bulge arcs) into a flat array of 2D points */
export function samplePolyline(vertices: readonly PolylineVertex[], closed: boolean): Point2D[] {
  const pieces = decomposePolyline(vertices, closed);
  if (pieces.length === 0) return vertices.map((v) => ({ x: v.x, y: v.y }));
  const pts: Point2D[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const pc = pieces[i];
    if (pc.kind === 'line') {
      if (i === 0) pts.push(pc.p1);
      pts.push(pc.p2);
    } else {
      const arcPts = sampleArc(pc.arc, undefined, 10);
      for (let j = i === 0 ? 0 : 1; j < arcPts.length; j++) {
        pts.push(arcPts[j]);
      }
    }
  }
  return pts;
}

/** Exact length along the bulge arcs (the one formula in exactMeasure.ts). */
export function polylineLength(vertices: readonly PolylineVertex[], closed: boolean): number {
  return polylineExactLength(vertices, closed);
}

/** Signed polygon area (positive for CCW, negative for CW), shifted to points[0] for large-coordinate/UTM precision */
export function polygonSignedArea(points: readonly Point2D[]): number {
  const n = points.length;
  if (n < 3) return 0;
  const ox = points[0].x;
  const oy = points[0].y;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sum += (a.x - ox) * (b.y - oy) - (b.x - ox) * (a.y - oy);
  }
  return sum * 0.5;
}

export function polygonArea(points: readonly Point2D[]): number {
  return Math.abs(polygonSignedArea(points));
}

export function polygonCentroid(points: readonly Point2D[]): Point2D {
  const n = points.length;
  if (n === 0) return { x: 0, y: 0 };
  const ox = points[0].x;
  const oy = points[0].y;
  let maxSpanSq = 0;
  for (let i = 1; i < n; i++) {
    const dx = points[i].x - ox;
    const dy = points[i].y - oy;
    const dSq = dx * dx + dy * dy;
    if (dSq > maxSpanSq) maxSpanSq = dSq;
  }
  const area = polygonSignedArea(points);
  if (Math.abs(area) <= EPS * EPS || Math.abs(area) <= maxSpanSq * 1e-12) {
    let sx = 0, sy = 0;
    for (const p of points) { sx += p.x - ox; sy += p.y - oy; }
    return { x: ox + sx / n, y: oy + sy / n };
  }
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const ax = a.x - ox;
    const ay = a.y - oy;
    const bx = b.x - ox;
    const by = b.y - oy;
    const f = ax * by - bx * ay;
    cx += (ax + bx) * f;
    cy += (ay + by) * f;
  }
  return { x: ox + cx / (6 * area), y: oy + cy / (6 * area) };
}

/** Ray-casting point-in-polygon test */
export function pointInPolygon(p: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** True if point `p` lies inside `poly` or within `tol` of any boundary edge. */
export function pointInsideOrOnPolygon(p: Point2D, poly: readonly Point2D[], tol = 1e-5): boolean {
  if (pointInPolygon(p, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    if (distPointToSegment(p, poly[i], poly[(i + 1) % poly.length]) <= tol) return true;
  }
  return false;
}

/** True if point `p` lies inside or on the boundary of every clip polygon in `polys`. */
export function pointInsideAllPolygons(
  p: Point2D,
  polys: readonly (readonly Point2D[])[],
  tol = 1e-5,
): boolean {
  for (const poly of polys) {
    if (!pointInsideOrOnPolygon(p, poly, tol)) return false;
  }
  return true;
}

/** Clip segment (p1, p2) to the intersection of one or more 2D clip polygons (supports convex & concave XCLIP boundaries). */
export function clipSegmentToPolygons(
  p1: Point2D,
  p2: Point2D,
  polys: readonly (readonly Point2D[])[],
): Array<{ p1: Point2D; p2: Point2D }> {
  if (polys.length === 0) return [{ p1, p2 }];
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return pointInsideAllPolygons(p1, polys) ? [{ p1, p2 }] : [];
  }

  const rawTs: number[] = [0, 1];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) > 1e-10) {
        const qx = a.x - p1.x;
        const qy = a.y - p1.y;
        const t = (qx * ey - qy * ex) / denom;
        const u = (qx * dy - qy * dx) / denom;
        if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
          rawTs.push(Math.max(0, Math.min(1, t)));
        }
      } else {
        for (const ep of [a, b]) {
          if (distPointToSegment(ep, p1, p2) <= 1e-5) {
            const t = ((ep.x - p1.x) * dx + (ep.y - p1.y) * dy) / lenSq;
            if (t >= 0 && t <= 1) rawTs.push(t);
          }
        }
      }
    }
  }

  rawTs.sort((a, b) => a - b);
  const ts: number[] = [];
  for (const t of rawTs) {
    if (ts.length === 0 || t - ts[ts.length - 1] > 1e-7) ts.push(t);
  }

  const kept: Array<[number, number]> = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < 1e-7) continue;
    const tm = (t0 + t1) * 0.5;
    const mid = { x: p1.x + dx * tm, y: p1.y + dy * tm };
    if (pointInsideAllPolygons(mid, polys)) {
      if (kept.length > 0 && Math.abs(kept[kept.length - 1][1] - t0) < 1e-6) {
        kept[kept.length - 1][1] = t1;
      } else {
        kept.push([t0, t1]);
      }
    }
  }

  return kept.map(([t0, t1]) => ({
    p1: { x: p1.x + dx * t0, y: p1.y + dy * t0 },
    p2: { x: p1.x + dx * t1, y: p1.y + dy * t1 },
  }));
}

/** Exact minimum Euclidean distance between two closed 2D line segments [a1, a2] and [b1, b2]. */
export function distSegmentToSegment(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): number {
  const cross = (o: Point2D, p: Point2D, q: Point2D) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(a1, a2, b1);
  const d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1);
  const d4 = cross(b1, b2, a2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }
  return Math.min(
    distPointToSegment(a1, b1, b2),
    distPointToSegment(a2, b1, b2),
    distPointToSegment(b1, a1, a2),
    distPointToSegment(b2, a1, a2),
  );
}

/**
 * Concave-safe check: true iff segment [p1, p2] lies completely inside every clip polygon in `polys`
 * (never crossing a concave notch or boundary) with optional half-width clearance `margin`.
 */
export function isSegmentFullyInsidePolygons(
  p1: Point2D,
  p2: Point2D,
  polys: readonly (readonly Point2D[])[],
  margin = 0,
): boolean {
  if (polys.length === 0) return true;
  const segs = clipSegmentToPolygons(p1, p2, polys);
  if (segs.length !== 1) return false;
  if (dist(segs[0].p1, p1) > 1e-4 || dist(segs[0].p2, p2) > 1e-4) return false;
  if (margin > 1e-6) {
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        if (distSegmentToSegment(p1, p2, poly[i], poly[(i + 1) % poly.length]) < margin - 1e-5) {
          return false;
        }
      }
    }
  }
  return true;
}

/** Concave-safe check: true iff every edge of a polyline/polygon path lies completely inside every clip polygon. */
export function isPathFullyInsidePolygons(
  pts: readonly Point2D[],
  closed: boolean,
  polys: readonly (readonly Point2D[])[],
  margin = 0,
): boolean {
  if (polys.length === 0) return true;
  if (pts.length === 0) return false;
  if (pts.length === 1) return pointInsideAllPolygons(pts[0], polys);
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    if (!isSegmentFullyInsidePolygons(pts[i], pts[(i + 1) % pts.length], polys, margin)) {
      return false;
    }
  }
  return true;
}

/**
 * Exact theorem for circles & donuts against arbitrary convex or concave simple clip polygons:
 * closed disk B(center, radius) ⊂ P iff center ∈ P and distance(center, edge) >= radius for every edge of P.
 */
export function isDiskFullyInsidePolygons(
  center: Point2D,
  radius: number,
  polys: readonly (readonly Point2D[])[],
): boolean {
  if (polys.length === 0) return true;
  const r = Math.max(0, radius);
  for (const poly of polys) {
    if (r <= 1e-6) {
      if (!pointInsideOrOnPolygon(center, poly)) return false;
      continue;
    }
    if (!pointInPolygon(center, poly)) return false;
    for (let i = 0; i < poly.length; i++) {
      if (distPointToSegment(center, poly[i], poly[(i + 1) % poly.length]) < r - 1e-6) {
        return false;
      }
    }
  }
  return true;
}

/** Exact intersections of segment [a, b] with circle (center, radius), returning angles in [0, 2π). */
function segmentCircleIntersectionAngles(a: Point2D, b: Point2D, center: Point2D, radius: number): number[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  if (L < 1e-12) return [];
  const ux = dx / L;
  const uy = dy / L;
  const fx = a.x - center.x;
  const fy = a.y - center.y;
  const proj = -(fx * ux + fy * uy);
  const hPerp = Math.abs(fx * uy - fy * ux);
  const tol = 1e-9;
  if (hPerp > radius + tol) return [];
  const ts: number[] = [];
  if (hPerp >= radius) {
    ts.push(proj / L);
  } else {
    const halfChord = Math.sqrt((radius - hPerp) * (radius + hPerp));
    ts.push((proj - halfChord) / L, (proj + halfChord) / L);
  }
  const out: number[] = [];
  for (const t of ts) {
    if (t >= -1e-7 && t <= 1 + 1e-7) {
      const tc = Math.max(0, Math.min(1, t));
      out.push(normalizeAngle(Math.atan2(a.y + dy * tc - center.y, a.x + dx * tc - center.x)));
    }
  }
  return out;
}

/**
 * Sample a circle (or donut boundary) with exact analytic intersections against every edge of `polys`
 * inserted as vertices, so even a razor-thin concave notch between uniform samples is clipped accurately.
 */
export function sampleCircleWithClipIntersections(
  center: Point2D,
  radius: number,
  polys: readonly (readonly Point2D[])[],
  baseSegs = 64,
  reverse = false,
): Point2D[] {
  const angles: number[] = [];
  for (let i = 0; i < baseSegs; i++) {
    angles.push((i / baseSegs) * TWO_PI);
  }
  const hitAngles: number[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      for (const ang of segmentCircleIntersectionAngles(poly[i], poly[(i + 1) % poly.length], center, radius)) {
        hitAngles.push(ang);
        angles.push(ang);
      }
    }
  }
  // Also add midpoints between consecutive intersection angles so narrow notch chords stay faithful to the circle
  if (hitAngles.length >= 2) {
    hitAngles.sort((a, b) => a - b);
    for (let i = 0; i < hitAngles.length; i++) {
      const a0 = hitAngles[i];
      const a1 = i + 1 < hitAngles.length ? hitAngles[i + 1] : hitAngles[0] + TWO_PI;
      const gap = a1 - a0;
      if (gap > 1e-10 && gap < (TWO_PI / baseSegs) * 1.5) {
        angles.push(normalizeAngle(a0 + gap * 0.5));
      }
    }
  }
  angles.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const a of angles) {
    if (uniq.length === 0 || a - uniq[uniq.length - 1] > 1e-10) {
      if (uniq.length === 0 || TWO_PI - a + uniq[0] > 1e-10) uniq.push(a);
    }
  }
  if (reverse) uniq.reverse();
  return uniq.map((a) => ({
    x: center.x + radius * Math.cos(a),
    y: center.y + radius * Math.sin(a),
  }));
}

/** Concave-safe check: true iff every point on the arc lies inside `polys` (catching arbitrarily narrow notches!). */
export function isArcFullyInsidePolygons(
  arc: { center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise?: boolean },
  polys: readonly (readonly Point2D[])[],
): boolean {
  if (polys.length === 0) return true;
  const pts = sampleArc(arc, 64);
  if (!isPathFullyInsidePolygons(pts, false, polys)) return false;
  const sweep = arc.clockwise
    ? arcSweepCCW(arc.endAngle, arc.startAngle)
    : arcSweepCCW(arc.startAngle, arc.endAngle);
  const dir = arc.clockwise ? -1 : 1;
  const hitOffsets: number[] = [0, sweep];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const hits = segmentCircleIntersectionAngles(poly[i], poly[(i + 1) % poly.length], arc.center, arc.radius);
      for (const ang of hits) {
        const off = arc.clockwise
          ? normalizeAngle(arc.startAngle - ang)
          : normalizeAngle(ang - arc.startAngle);
        if (off >= -1e-7 && off <= sweep + 1e-7) {
          hitOffsets.push(Math.max(0, Math.min(sweep, off)));
        }
      }
    }
  }
  if (hitOffsets.length > 2) {
    hitOffsets.sort((a, b) => a - b);
    for (let k = 0; k < hitOffsets.length - 1; k++) {
      const gap = hitOffsets[k + 1] - hitOffsets[k];
      if (gap <= 1e-11) continue;
      const midAngle = arc.startAngle + dir * (hitOffsets[k] + gap * 0.5);
      const midPt = {
        x: arc.center.x + arc.radius * Math.cos(midAngle),
        y: arc.center.y + arc.radius * Math.sin(midAngle),
      };
      if (!pointInsideAllPolygons(midPt, polys)) return false;
    }
  }
  return true;
}

/** Sample an arc with exact analytic clip-edge intersections inserted along its sweep. */
export function sampleArcWithClipIntersections(
  arc: { center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise?: boolean },
  polys: readonly (readonly Point2D[])[],
  baseSegs = 64,
): Point2D[] {
  const sweep = arc.clockwise
    ? arcSweepCCW(arc.endAngle, arc.startAngle)
    : arcSweepCCW(arc.startAngle, arc.endAngle);
  const dir = arc.clockwise ? -1 : 1;
  const offsets: number[] = [];
  for (let i = 0; i <= baseSegs; i++) {
    offsets.push((i / baseSegs) * sweep);
  }
  const hitOffsets: number[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      for (const ang of segmentCircleIntersectionAngles(poly[i], poly[(i + 1) % poly.length], arc.center, arc.radius)) {
        const off = arc.clockwise
          ? normalizeAngle(arc.startAngle - ang)
          : normalizeAngle(ang - arc.startAngle);
        if (off >= -1e-6 && off <= sweep + 1e-6) {
          const clamped = Math.max(0, Math.min(sweep, off));
          hitOffsets.push(clamped);
          offsets.push(clamped);
        }
      }
    }
  }
  if (hitOffsets.length >= 2) {
    hitOffsets.sort((a, b) => a - b);
    for (let i = 0; i < hitOffsets.length - 1; i++) {
      const gap = hitOffsets[i + 1] - hitOffsets[i];
      if (gap > 1e-10 && gap < (sweep / baseSegs) * 1.5) {
        offsets.push(hitOffsets[i] + gap * 0.5);
      }
    }
  }
  offsets.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const off of offsets) {
    if (uniq.length === 0 || off - uniq[uniq.length - 1] > 1e-10) uniq.push(off);
  }
  return uniq.map((off) => {
    const a = arc.startAngle + dir * off;
    return {
      x: arc.center.x + arc.radius * Math.cos(a),
      y: arc.center.y + arc.radius * Math.sin(a),
    };
  });
}

/**
 * Analytically clip a full circle against the intersection of one or more clip polygons,
 * preserving exact circular geometry (`full: true` or exact CCW `Arc2D` angular spans)
 * instead of coarse straight-chord tessellation.
 */
export function clipCircleToPolygons(
  center: Point2D,
  radius: number,
  polys: readonly (readonly Point2D[])[],
): { full: boolean; arcs: Array<{ startAngle: number; endAngle: number }> } {
  if (polys.length === 0) return { full: true, arcs: [] };
  if (!(radius > 1e-9)) {
    return pointInsideAllPolygons(center, polys) ? { full: true, arcs: [] } : { full: false, arcs: [] };
  }
  // Scale angular tolerances inversely with radius so short visible arcs on huge-radius circles
  // (e.g. 0.5 units on R = 1,000,000 => 5e-7 rad) are preserved instead of discarded!
  const dedupeTol = Math.min(1e-10, Math.max(1e-14, 1e-8 / Math.max(1, radius)));
  const mergeTol = dedupeTol * 10;
  const minSpan = Math.min(1e-9, Math.max(1e-13, 1e-7 / Math.max(1, radius)));
  const fullSpan = TWO_PI - Math.min(1e-6, Math.max(1e-12, 1e-5 / Math.max(1, radius)));

  const rawAngles: number[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      for (const ang of segmentCircleIntersectionAngles(poly[i], poly[(i + 1) % poly.length], center, radius)) {
        rawAngles.push(normalizeAngle(ang));
      }
    }
  }
  if (rawAngles.length === 0) {
    const samplePt = { x: center.x + radius, y: center.y };
    return polys.every((poly) => pointInPolygon(samplePt, poly))
      ? { full: true, arcs: [] }
      : { full: false, arcs: [] };
  }
  rawAngles.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const a of rawAngles) {
    if (uniq.length === 0 || a - uniq[uniq.length - 1] > dedupeTol) {
      if (uniq.length === 0 || TWO_PI - a + uniq[0] > dedupeTol) uniq.push(a);
    }
  }
  const kept: Array<[number, number]> = [];
  for (let i = 0; i < uniq.length; i++) {
    const a0 = uniq[i];
    const a1 = i + 1 < uniq.length ? uniq[i + 1] : uniq[0] + TWO_PI;
    if (a1 - a0 <= dedupeTol) continue;
    const am = (a0 + a1) * 0.5;
    const midPt = { x: center.x + radius * Math.cos(am), y: center.y + radius * Math.sin(am) };
    // A circle of radius > 0 cannot be collinear with any straight polygon edge, so the midpoint of
    // every non-degenerate interval between consecutive edge intersections is strictly inside or outside.
    if (polys.every((poly) => pointInPolygon(midPt, poly))) {
      if (kept.length > 0 && Math.abs(kept[kept.length - 1][1] - a0) <= mergeTol) {
        kept[kept.length - 1][1] = a1;
      } else {
        kept.push([a0, a1]);
      }
    }
  }
  // Merge wraparound span if first and last kept arcs meet at uniq[0] (e.g. a tangent graze)
  if (kept.length > 1 && Math.abs(kept[kept.length - 1][1] - (kept[0][0] + TWO_PI)) <= mergeTol) {
    kept[0][0] = kept[kept.length - 1][0] - TWO_PI;
    kept.pop();
  }
  if (kept.length === 1 && kept[0][1] - kept[0][0] >= fullSpan) {
    return { full: true, arcs: [] };
  }
  const arcs: Array<{ startAngle: number; endAngle: number }> = [];
  for (const [a0, a1] of kept) {
    const span = a1 - a0;
    if (span <= minSpan) continue;
    if (span >= fullSpan) return { full: true, arcs: [] };
    arcs.push({ startAngle: normalizeAngle(a0), endAngle: normalizeAngle(a1) });
  }
  return { full: false, arcs };
}

/**
 * Analytically clip a circular arc against the intersection of one or more clip polygons,
 * returning exact CCW sub-arc angular spans without tessellating the curve into line segments.
 */
export function clipArcToPolygons(
  arc: { center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise?: boolean },
  polys: readonly (readonly Point2D[])[],
): Array<{ startAngle: number; endAngle: number }> {
  const ccwStart = normalizeAngle(arc.clockwise ? arc.endAngle : arc.startAngle);
  const ccwEnd = normalizeAngle(arc.clockwise ? arc.startAngle : arc.endAngle);
  const sweep = arcSweepCCW(ccwStart, ccwEnd);
  if (polys.length === 0) return [{ startAngle: ccwStart, endAngle: ccwEnd }];
  const dedupeTol = Math.min(1e-10, Math.max(1e-14, 1e-8 / Math.max(1, arc.radius)));
  const mergeTol = dedupeTol * 10;
  const minSpan = Math.min(1e-9, Math.max(1e-13, 1e-7 / Math.max(1, arc.radius)));
  if (!(arc.radius > 1e-9) || sweep <= minSpan) return [];

  const rawOffsets: number[] = [0, sweep];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      for (const ang of segmentCircleIntersectionAngles(poly[i], poly[(i + 1) % poly.length], arc.center, arc.radius)) {
        let off = normalizeAngle(ang - ccwStart);
        if (off > TWO_PI - mergeTol) off = 0;
        if (off >= -mergeTol && off <= sweep + mergeTol) {
          rawOffsets.push(Math.max(0, Math.min(sweep, off)));
        }
      }
    }
  }
  rawOffsets.sort((a, b) => a - b);
  const offsets: number[] = [];
  for (const off of rawOffsets) {
    if (offsets.length === 0 || off - offsets[offsets.length - 1] > dedupeTol) offsets.push(off);
  }

  const kept: Array<[number, number]> = [];
  for (let i = 0; i < offsets.length - 1; i++) {
    const o0 = offsets[i];
    const o1 = offsets[i + 1];
    if (o1 - o0 <= dedupeTol) continue;
    const am = ccwStart + (o0 + o1) * 0.5;
    const midPt = { x: arc.center.x + arc.radius * Math.cos(am), y: arc.center.y + arc.radius * Math.sin(am) };
    if (polys.every((poly) => pointInPolygon(midPt, poly))) {
      if (kept.length > 0 && Math.abs(kept[kept.length - 1][1] - o0) <= mergeTol) {
        kept[kept.length - 1][1] = o1;
      } else {
        kept.push([o0, o1]);
      }
    }
  }

  const arcs: Array<{ startAngle: number; endAngle: number }> = [];
  for (const [o0, o1] of kept) {
    if (o1 - o0 <= minSpan) continue;
    arcs.push({ startAngle: normalizeAngle(ccwStart + o0), endAngle: normalizeAngle(ccwStart + o1) });
  }
  return arcs;
}

/** Font size per unit of text height: capitals are the text height (Segoe UI capHeight 1434/2048; core `TEXT_DISPLAY_FONT_SCALE`). */
const FONT_PER_TEXT_HEIGHT = 2048 / 1434;

/**
 * Conservative proportional character width factor (relative to text height `h`) matching
 * the shown sans-serif CAD font (capitals as tall as the text height) so wide glyphs
 * (`W`, `M`, `@`, `%`) never protrude past `XCLIP` boundaries.
 */
function charWidthFactor(ch: string): number {
  let em: number;
  if (ch === ' ') em = 0.33;
  else if ('ilIjtfr1.,:;!|\'`'.includes(ch)) em = 0.365;
  else if ('WM@%'.includes(ch)) em = 0.996;
  else if ('mwGOQDHNUABCEFKLPRSVXYZ&'.includes(ch)) em = 0.783;
  else em = 0.626;
  return em * FONT_PER_TEXT_HEIGHT;
}

/**
 * Clip a single-line CAD text string to one or more 2D clip polygons (`XCLIP`).
 * Uses proportional glyph width bounds to trim characters extending outside the clip boundary
 * and re-anchors position so exported text never protrudes past XCLIP.
 */
export function clipTextToPolygons(
  pos: Point2D,
  text: string,
  height: number,
  rotation: number,
  polys: readonly (readonly Point2D[])[],
  align: 'left' | 'center' | 'right' = 'left',
  widthFactor = 1,
  obliqueDeg = 0,
): { pos: Point2D; text: string; trimmed: boolean } | null {
  if (!text) return null;
  if (polys.length === 0) return { pos, text, trimmed: false };
  const h = Math.max(0.2, height);
  const wf = Number.isFinite(widthFactor) && widthFactor > 0 ? widthFactor : 1;
  const shearX =
    Number.isFinite(obliqueDeg) && Math.abs(obliqueDeg) > 1e-4
      ? Math.tan((Math.max(-85, Math.min(85, obliqueDeg)) * Math.PI) / 180) * h
      : 0;
  const widths: number[] = [];
  const offsets: number[] = [];
  let totalW = 0;
  for (let i = 0; i < text.length; i++) {
    offsets.push(totalW);
    const w = h * charWidthFactor(text[i]) * wf;
    widths.push(w);
    totalW += w;
  }
  totalW = Math.max(h * 0.5 * wf, totalW);
  const startOffX = align === 'center' ? -totalW * 0.5 : align === 'right' ? -totalW : 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const toWorld = (lx: number, ly: number): Point2D => ({
    x: pos.x + lx * cos - ly * sin,
    y: pos.y + lx * sin + ly * cos,
  });

  const corners = [
    toWorld(startOffX, 0),
    toWorld(startOffX + totalW, 0),
    toWorld(startOffX + totalW + shearX, h),
    toWorld(startOffX + shearX, h),
  ];
  if (isPathFullyInsidePolygons(corners, true, polys)) {
    return { pos, text, trimmed: false };
  }

  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 0; i < text.length; i++) {
    const x0 = startOffX + offsets[i];
    const x1 = x0 + widths[i];
    const charCorners = [
      toWorld(x0, 0),
      toWorld(x1, 0),
      toWorld(x1 + shearX, h),
      toWorld(x0 + shearX, h),
    ];
    if (charCorners.every((c) => pointInsideAllPolygons(c, polys))) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    } else if (firstIdx !== -1) {
      break;
    }
  }
  if (firstIdx === -1) return null;
  const clippedText = text.slice(firstIdx, lastIdx + 1).trimEnd();
  if (!clippedText) return null;
  const newPos = toWorld(startOffX + offsets[firstIdx], 0);
  return { pos: newPos, text: clippedText, trimmed: true };
}

/** Regular N-sided polygon vertices (inscribed or circumscribed) */
export function regularPolygonVertices(
  center: Point2D,
  sides: number,
  radius: number,
  startAngle = 0,
  circumscribed = false,
): Point2D[] {
  const n = Math.max(3, Math.round(sides));
  const r = circumscribed ? radius / Math.cos(Math.PI / n) : radius;
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = startAngle + (TWO_PI * i) / n;
    pts.push({ x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) });
  }
  return pts;
}
