import {
  Arc2D,
  Circle2D,
  CurvePrimitive,
  EPS,
  Point2D,
  PolylineVertex,
  Segment2D,
  TWO_PI,
} from './types';
import {
  add,
  angleBetweenPoints,
  arcSweepCCW,
  closestPointOnSegment,
  dist,
  dot,
  eqPt,
  norm,
  normalizeAngle,
  perp,
  polarPoint,
  scale,
  sub,
} from './vec';
import {
  arcLength,
  arcToBulge,
  bulgeToArc,
  closestPointOnArc,
  pointInPolygon,
  polygonArea,
  polygonSignedArea,
  sampleArc,
} from './curves';
import {
  intersectCircleCircle,
  intersectInfiniteLineCircle,
  intersectInfiniteLines,
  intersectSegments,
} from './intersections';
import { computeFilletLines } from './operations';

// ---------- ARC VARIANTS (SER, SEA, CSA) ----------

export function arcFromStartEndRadius(
  start: Point2D,
  end: Point2D,
  radius: number,
): Arc2D | null {
  const r = Math.abs(radius);
  const chord = dist(start, end);
  if (chord < EPS || chord > 2 * r + 1e-6) return null;
  const mid = { x: (start.x + end.x) * 0.5, y: (start.y + end.y) * 0.5 };
  const h = Math.sqrt(Math.max(0, r * r - (chord * 0.5) ** 2));
  const dir = norm(sub(end, start));
  const left = perp(dir);
  // Positive radius -> minor CCW arc (center to left); negative radius -> major CCW arc (center to right)
  const center = add(mid, scale(left, radius >= 0 ? h : -h));
  return {
    center,
    radius: r,
    startAngle: normalizeAngle(angleBetweenPoints(center, start)),
    endAngle: normalizeAngle(angleBetweenPoints(center, end)),
    clockwise: false,
  };
}

export function arcFromStartEndAngle(
  start: Point2D,
  end: Point2D,
  includedAngleRad: number,
): Arc2D | null {
  const chord = dist(start, end);
  if (chord < EPS || Math.abs(includedAngleRad) < 1e-5 || Math.abs(includedAngleRad) >= TWO_PI - 1e-5) {
    return null;
  }
  const half = includedAngleRad * 0.5;
  const r = Math.abs(chord / (2 * Math.sin(half)));
  const h = (chord * 0.5) / Math.tan(half);
  const mid = { x: (start.x + end.x) * 0.5, y: (start.y + end.y) * 0.5 };
  const left = perp(norm(sub(end, start)));
  const center = add(mid, scale(left, h));
  const a1 = normalizeAngle(angleBetweenPoints(center, start));
  const a2 = normalizeAngle(angleBetweenPoints(center, end));
  return includedAngleRad >= 0
    ? { center, radius: r, startAngle: a1, endAngle: a2, clockwise: false }
    : { center, radius: r, startAngle: a2, endAngle: a1, clockwise: false };
}

export function arcFromCenterStartAngle(
  center: Point2D,
  start: Point2D,
  includedAngleRad: number,
): Arc2D | null {
  const r = dist(center, start);
  if (r < EPS || Math.abs(includedAngleRad) < 1e-5) return null;
  const a1 = normalizeAngle(angleBetweenPoints(center, start));
  const a2 = normalizeAngle(a1 + includedAngleRad);
  return includedAngleRad >= 0
    ? { center: { ...center }, radius: r, startAngle: a1, endAngle: a2, clockwise: false }
    : { center: { ...center }, radius: r, startAngle: a2, endAngle: a1, clockwise: false };
}

// ---------- CIRCLE TANGENT-TANGENT-RADIUS (TTR) ----------

/**
 * Exact Circle TTR solver: finds a circle of radius `r` tangent to two primitives
 * (Segment/Line or Circle/Arc), picking the candidate center closest to the midpoint of `hint1` & `hint2`.
 */
export function circleFromTTR(
  p1: CurvePrimitive,
  p2: CurvePrimitive,
  radius: number,
  hint1: Point2D,
  hint2: Point2D,
): Circle2D | null {
  if (radius <= 1e-6) return null;
  const target = { x: (hint1.x + hint2.x) * 0.5, y: (hint1.y + hint2.y) * 0.5 };
  const centers: Point2D[] = [];

  const isLin = (p: CurvePrimitive): p is Extract<CurvePrimitive, { kind: 'segment' | 'ray' | 'xline' }> =>
    p.kind === 'segment' || p.kind === 'ray' || p.kind === 'xline';
  const linPts = (p: Extract<CurvePrimitive, { kind: 'segment' | 'ray' | 'xline' }>): [Point2D, Point2D] =>
    p.kind === 'segment' ? [p.p1, p.p2] : [p.origin, add(p.origin, p.dir)];

  if (isLin(p1) && isLin(p2)) {
    const [a1, a2] = linPts(p1);
    const [b1, b2] = linPts(p2);
    const n1 = perp(norm(sub(a2, a1)));
    const n2 = perp(norm(sub(b2, b1)));
    for (const s1 of [-1, 1]) {
      for (const s2 of [-1, 1]) {
        const hit = intersectInfiniteLines(
          add(a1, scale(n1, s1 * radius)),
          add(a2, scale(n1, s1 * radius)),
          add(b1, scale(n2, s2 * radius)),
          add(b2, scale(n2, s2 * radius)),
        );
        if (hit) centers.push(hit.point);
      }
    }
  } else if (isLin(p1) && (p2.kind === 'circle' || p2.kind === 'arc')) {
    const [a1, a2] = linPts(p1);
    const n1 = perp(norm(sub(a2, a1)));
    for (const s1 of [-1, 1]) {
      const la = add(a1, scale(n1, s1 * radius));
      const lb = add(a2, scale(n1, s1 * radius));
      for (const rc of [p2.radius + radius, Math.abs(p2.radius - radius)]) {
        if (rc < 1e-6) continue;
        for (const h of intersectInfiniteLineCircle(la, lb, { center: p2.center, radius: rc })) {
          centers.push(h.point);
        }
      }
    }
  } else if ((p1.kind === 'circle' || p1.kind === 'arc') && isLin(p2)) {
    return circleFromTTR(p2, p1, radius, hint2, hint1);
  } else if ((p1.kind === 'circle' || p1.kind === 'arc') && (p2.kind === 'circle' || p2.kind === 'arc')) {
    for (const r1 of [p1.radius + radius, Math.abs(p1.radius - radius)]) {
      for (const r2 of [p2.radius + radius, Math.abs(p2.radius - radius)]) {
        if (r1 < 1e-6 || r2 < 1e-6) continue;
        centers.push(...intersectCircleCircle({ center: p1.center, radius: r1 }, { center: p2.center, radius: r2 }));
      }
    }
  }

  if (centers.length === 0) return null;
  centers.sort((a, b) => dist(a, target) - dist(b, target));
  return { center: centers[0], radius };
}

// ---------- POLYLINE FILLET ALL CORNERS ----------

export function filletPolylineVertices(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  radius: number,
): PolylineVertex[] {
  const n = vertices.length;
  if (n < 3 || radius <= 1e-5) return vertices.map((v) => ({ ...v }));

  const out: PolylineVertex[] = [];
  const startIdx = closed ? 0 : 1;
  const endIdx = closed ? n - 1 : n - 2;

  if (!closed) out.push({ ...vertices[0] });

  for (let i = startIdx; i <= endIdx; i++) {
    const prev = vertices[(i - 1 + n) % n];
    const curr = vertices[i];
    const next = vertices[(i + 1) % n];

    const corner = polylineCornerFillet(prev, curr, next, radius);
    if (!corner) {
      out.push({ ...curr });
      continue;
    }
    out.push({ x: corner.t1.x, y: corner.t1.y, bulge: corner.bulge });
    out.push({ x: corner.t2.x, y: corner.t2.y, bulge: 0 });
  }

  if (!closed) out.push({ ...vertices[n - 1] });
  return out;
}

/**
 * The rounding of one polyline corner (prev → curr → next) with `radius`, as filletPolylineVertices makes it,
 * or null when that corner is skipped: next to an arc segment, no fillet, or tangent points past 49 % of a side.
 */
function polylineCornerFillet(
  prev: PolylineVertex,
  curr: PolylineVertex,
  next: PolylineVertex,
  radius: number,
): { t1: Point2D; t2: Point2D; bulge: number } | null {
  // Skip corners adjacent to existing arcs
  if ((prev.bulge && Math.abs(prev.bulge) > 1e-5) || (curr.bulge && Math.abs(curr.bulge) > 1e-5)) return null;
  const res = computeFilletLines(
    { p1: prev, p2: curr },
    { p1: curr, p2: next },
    radius,
    prev,
    next,
  );
  if (!res || !res.arc) return null;
  const t1 = res.seg1.p2;
  const t2 = res.seg2.p2;
  // Check tangent points actually lie inside adjacent segments (up to half length to avoid overlap)
  if (dist(curr, t1) > dist(curr, prev) * 0.49 || dist(curr, t2) > dist(curr, next) * 0.49) return null;
  // Determine CCW vs CW orientation of arc from t1 -> t2
  const a1 = normalizeAngle(angleBetweenPoints(res.arc.center, t1));
  const a2 = normalizeAngle(angleBetweenPoints(res.arc.center, t2));
  const ccwSweep = arcSweepCCW(a1, a2);
  const isCw = ccwSweep > Math.PI;
  return { t1, t2, bulge: arcToBulge(a1, a2, isCw) };
}

/** Sine tolerance for "this arc is tangent to the straight segment next to it" (~0.006°). */
const FILLET_TANGENT_TOL = 1e-4;

/**
 * FILLET Polyline with radius 0 (AutoCAD convention): every arc segment that is a corner fillet — shorter
 * than a half circle, between two straight segments and tangent to both — is replaced by the sharp corner
 * where those two straight segments meet. Other arcs (slot ends, free arcs) stay. Returns the new vertex
 * list and how many corners were made sharp; with 0 the vertices are a plain copy.
 */
export function sharpenPolylineFilletVertices(
  vertices: readonly PolylineVertex[],
  closed: boolean,
): { vertices: PolylineVertex[]; sharpened: number } {
  const corners = findPolylineFilletCorners(vertices, closed);
  const res = sharpenPolylineCorners(vertices, corners);
  return { vertices: res.vertices, sharpened: corners.size };
}

/** Arc segment index → sharp corner point, for every tangent corner fillet (see sharpenPolylineFilletVertices). */
function findPolylineFilletCorners(vertices: readonly PolylineVertex[], closed: boolean): Map<number, Point2D> {
  const n = vertices.length;
  const at = (k: number) => vertices[((k % n) + n) % n];
  const isArc = (k: number) => Math.abs(at(k).bulge ?? 0) > 1e-9;
  const corners = new Map<number, Point2D>();
  const segCount = closed ? n : n - 1;
  for (let i = 0; n >= 3 && i < segCount; i++) {
    const bulge = at(i).bulge ?? 0;
    if (!isArc(i) || Math.abs(bulge) >= 1 - 1e-9) continue;
    if (!closed && (i < 1 || i > n - 3)) continue;
    if (isArc(i - 1) || isArc(i + 1)) continue;
    const prev = at(i - 1);
    const a = at(i);
    const b = at(i + 1);
    const next = at(i + 2);
    if (dist(prev, a) < EPS || dist(b, next) < EPS || dist(a, b) < EPS) continue;
    const dIn = norm(sub(a, prev));
    const dOut = norm(sub(next, b));
    const chord = norm(sub(b, a));
    const half = 2 * Math.atan(bulge); // half the included angle, signed like the bulge
    const rot = (v: Point2D, t: number): Point2D => ({ x: v.x * Math.cos(t) - v.y * Math.sin(t), y: v.x * Math.sin(t) + v.y * Math.cos(t) });
    const tStart = rot(chord, -half);
    const tEnd = rot(chord, half);
    const cross = (u: Point2D, v: Point2D) => u.x * v.y - u.y * v.x;
    if (dot(tStart, dIn) <= 0 || Math.abs(cross(tStart, dIn)) > FILLET_TANGENT_TOL) continue;
    if (dot(tEnd, dOut) <= 0 || Math.abs(cross(tEnd, dOut)) > FILLET_TANGENT_TOL) continue;
    const hit = intersectInfiniteLines(prev, a, b, next);
    if (!hit) continue;
    // The corner lies beyond the arc's start along the incoming segment and before its end along the outgoing one.
    if (dot(sub(hit.point, a), dIn) < -EPS || dot(sub(b, hit.point), dOut) < -EPS) continue;
    corners.set(i, hit.point);
  }
  return corners;
}

/**
 * Replaces the given fillet arcs (arc index → corner point) by their sharp corners. Returns the new vertices and,
 * per arc index, the index of its corner vertex in them.
 */
function sharpenPolylineCorners(
  vertices: readonly PolylineVertex[],
  corners: ReadonlyMap<number, Point2D>,
): { vertices: PolylineVertex[]; cornerIndex: Map<number, number> } {
  const n = vertices.length;
  // Arc i runs from vertex i to vertex i+1: vertex i becomes the corner (its outgoing segment is the straight
  // one that followed the arc) and vertex i+1 is dropped. Fillet arcs never sit next to each other, so no overlap.
  const dropped = new Set<number>();
  for (const i of corners.keys()) dropped.add((i + 1) % n);
  const out: PolylineVertex[] = [];
  const cornerIndex = new Map<number, number>();
  for (let k = 0; k < n; k++) {
    if (dropped.has(k)) continue;
    const corner = corners.get(k);
    if (corner) {
      const { bulge: _bulge, ...rest } = vertices[k];
      cornerIndex.set(k, out.length);
      out.push({ ...rest, x: corner.x, y: corner.y });
    } else {
      out.push({ ...vertices[k] });
    }
  }
  return { vertices: out, cornerIndex };
}

/**
 * FILLET Polyline with a radius above 0 on a polyline that may already be rounded (AutoCAD convention): every
 * tangent corner fillet (as in sharpenPolylineFilletVertices) is replaced by a rounding with the new radius,
 * and the sharp corners are rounded as before. An old fillet whose corner cannot take the new radius stays as
 * it is. `replaced` counts the old fillets that were rounded again.
 */
export function refilletPolylineVertices(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  radius: number,
): { vertices: PolylineVertex[]; replaced: number } {
  const n = vertices.length;
  const corners = new Map(findPolylineFilletCorners(vertices, closed));
  // Dropping an old fillet that does not fit shortens the straight sides next to it, so check again until stable.
  for (let pass = 0; pass <= n; pass++) {
    const sharp = sharpenPolylineCorners(vertices, corners);
    const m = sharp.vertices.length;
    const misfits = [...sharp.cornerIndex].filter(([, k]) =>
      !polylineCornerFillet(sharp.vertices[(k - 1 + m) % m], sharp.vertices[k], sharp.vertices[(k + 1) % m], radius),
    );
    if (misfits.length === 0) {
      return { vertices: filletPolylineVertices(sharp.vertices, closed, radius), replaced: corners.size };
    }
    for (const [i] of misfits) corners.delete(i);
  }
  return { vertices: filletPolylineVertices(vertices, closed, radius), replaced: 0 };
}

// ---------- ONE POLYLINE CORNER (FILLET / CHAMFER by two picked edges) ----------

const isArcVertex = (v: PolylineVertex | undefined) => Math.abs(v?.bulge ?? 0) > 1e-9;

/** Index of the polyline segment nearest to `p` (segment k runs from vertex k to vertex k + 1), or -1. */
export function nearestPolylineSegment(vertices: readonly PolylineVertex[], closed: boolean, p: Point2D): number {
  const n = vertices.length;
  const count = closed ? n : n - 1;
  let best = -1;
  let bestDist = Infinity;
  for (let k = 0; k < count; k++) {
    const a = vertices[k];
    const b = vertices[(k + 1) % n];
    const arc = isArcVertex(a) ? bulgeToArc(a, b, a.bulge!) : null;
    const d = arc ? closestPointOnArc(p, arc).dist : closestPointOnSegment(p, a, b).dist;
    if (d < bestDist) {
      bestDist = d;
      best = k;
    }
  }
  return best;
}

/** Why one corner of a polyline cannot be rounded or chamfered. */
export type PolylineCornerRefusal = 'arc-edge' | 'not-corner' | 'too-large' | 'already-sharp';

interface PolylineCorner {
  /** The vertices with that corner sharp (an old fillet arc between the two edges made sharp again). */
  sharp: PolylineVertex[];
  /** Index of the corner vertex in `sharp`. */
  corner: number;
  /** The corner had a fillet arc. */
  rounded: boolean;
  /** Edge `a` (the first pick) runs into the corner; otherwise it leaves it. */
  aIncoming: boolean;
}

/**
 * The corner between two picked straight edges `a` and `b` of one polyline: they meet at a vertex, or one tangent
 * corner fillet arc lies between them (an already rounded corner, see sharpenPolylineFilletVertices).
 */
function polylineCornerBetween(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  a: number,
  b: number,
): PolylineCorner | PolylineCornerRefusal {
  const n = vertices.length;
  const count = closed ? n : n - 1;
  if (n < 3 || a < 0 || b < 0 || a >= count || b >= count) return 'not-corner';
  if (isArcVertex(vertices[a]) || isArcVertex(vertices[b])) return 'arc-edge';
  const after = (k: number, step: number) => (closed ? (k + step) % n : k + step);
  if (a !== b && after(a, 1) === b) return { sharp: vertices.map((v) => ({ ...v })), corner: b, rounded: false, aIncoming: true };
  if (a !== b && after(b, 1) === a) return { sharp: vertices.map((v) => ({ ...v })), corner: a, rounded: false, aIncoming: false };
  const fillets = findPolylineFilletCorners(vertices, closed);
  for (const [arc, aIncoming] of [[after(a, 1), true], [after(b, 1), false]] as const) {
    const from = aIncoming ? a : b;
    const to = aIncoming ? b : a;
    const point = fillets.get(arc);
    if (!point || after(from, 2) !== to) continue;
    const res = sharpenPolylineCorners(vertices, new Map([[arc, point]]));
    return { sharp: res.vertices, corner: res.cornerIndex.get(arc)!, rounded: true, aIncoming };
  }
  return 'not-corner';
}

/** The two neighbours of a corner vertex and the lengths of the straight edges to them. */
function cornerSides(sharp: readonly PolylineVertex[], k: number) {
  const m = sharp.length;
  const prev = sharp[(k - 1 + m) % m];
  const curr = sharp[k];
  const next = sharp[(k + 1) % m];
  const u = norm(sub(curr, prev));
  const v = norm(sub(next, curr));
  // The two edges continue in a straight line: there is no corner.
  const straight = Math.abs(u.x * v.y - u.y * v.x) < 1e-9;
  return { prev, curr, next, lenIn: dist(prev, curr), lenOut: dist(curr, next), straight };
}

/**
 * FILLET by two picked edges of the same polyline: rounds only the corner between them with `radius`. An old
 * rounding of that corner is replaced, and radius 0 makes it sharp again. Edge `a` is the first pick.
 */
export function filletPolylineCorner(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  a: number,
  b: number,
  radius: number,
): { vertices: PolylineVertex[]; rounded: boolean } | PolylineCornerRefusal {
  const found = polylineCornerBetween(vertices, closed, a, b);
  if (typeof found === 'string') return found;
  const { sharp, corner, rounded } = found;
  if (radius <= 1e-9) return rounded ? { vertices: sharp, rounded } : 'already-sharp';
  const { prev, curr, next, lenIn, lenOut, straight } = cornerSides(sharp, corner);
  if (straight) return 'not-corner';
  const res = computeFilletLines({ p1: prev, p2: curr }, { p1: curr, p2: next }, radius, prev, next);
  if (!res?.arc) return 'too-large';
  const t1 = res.seg1.p2;
  const t2 = res.seg2.p2;
  // One corner may use its whole sides, but must leave a straight piece on each (never past the next vertex).
  if (dist(curr, t1) > lenIn - 1e-6 || dist(curr, t2) > lenOut - 1e-6) return 'too-large';
  const a1 = normalizeAngle(angleBetweenPoints(res.arc.center, t1));
  const a2 = normalizeAngle(angleBetweenPoints(res.arc.center, t2));
  const bulge = arcToBulge(a1, a2, arcSweepCCW(a1, a2) > Math.PI);
  const out = sharp.slice(0, corner);
  out.push({ x: t1.x, y: t1.y, bulge }, { x: t2.x, y: t2.y, bulge: 0 }, ...sharp.slice(corner + 1));
  return { vertices: out, rounded };
}

/**
 * CHAMFER by two picked edges of the same polyline: cuts only the corner between them, `d1` along the first
 * picked edge `a` and `d2` along `b`. An old rounding of that corner is replaced by the chamfer.
 */
export function chamferPolylineCorner(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  a: number,
  b: number,
  d1: number,
  d2: number,
): { vertices: PolylineVertex[] } | PolylineCornerRefusal {
  const found = polylineCornerBetween(vertices, closed, a, b);
  if (typeof found === 'string') return found;
  const { sharp, corner, rounded, aIncoming } = found;
  const dIn = aIncoming ? d1 : d2;
  const dOut = aIncoming ? d2 : d1;
  if (dIn <= 1e-9 && dOut <= 1e-9) return rounded ? { vertices: sharp } : 'already-sharp';
  const { prev, curr, next, lenIn, lenOut, straight } = cornerSides(sharp, corner);
  if (straight) return 'not-corner';
  if (dIn <= 1e-9 || dOut <= 1e-9 || dIn > lenIn - 1e-6 || dOut > lenOut - 1e-6) return 'too-large';
  const c1 = add(curr, scale(norm(sub(prev, curr)), dIn));
  const c2 = add(curr, scale(norm(sub(next, curr)), dOut));
  const out = sharp.slice(0, corner);
  out.push({ x: c1.x, y: c1.y, bulge: 0 }, { x: c2.x, y: c2.y, bulge: 0 }, ...sharp.slice(corner + 1));
  return { vertices: out };
}

// ---------- MULTILINE (MLINE) PARALLEL WALL GEOMETRY ----------

export function computeMLineOutlines(
  points: readonly Point2D[],
  width: number,
  justification: 'top' | 'zero' | 'bottom' = 'zero',
  closed = false,
): { left: Point2D[]; right: Point2D[] } {
  const n = points.length;
  if (n < 2) return { left: [], right: [] };
  const half = Math.max(1e-7, width) * 0.5;
  const offLeft = justification === 'top' ? 0 : justification === 'bottom' ? width : half;
  const offRight = justification === 'top' ? -width : justification === 'bottom' ? 0 : -half;

  const buildOffset = (off: number): Point2D[] => {
    const edgeCount = closed ? n : n - 1;
    const segs: Segment2D[] = [];
    for (let i = 0; i < edgeCount; i++) {
      const a = points[i];
      const b = points[(i + 1) % n];
      const nrm = perp(norm(sub(b, a)));
      segs.push({ p1: add(a, scale(nrm, off)), p2: add(b, scale(nrm, off)) });
    }
    const res: Point2D[] = [];
    if (closed) {
      for (let i = 0; i < n; i++) {
        const prev = segs[(i - 1 + edgeCount) % edgeCount];
        const cur = segs[i];
        const hit = intersectInfiniteLines(prev.p1, prev.p2, cur.p1, cur.p2);
        res.push(hit && dist(hit.point, points[i]) < Math.abs(off) * 6 + 1 ? hit.point : cur.p1);
      }
    } else {
      res.push(segs[0].p1);
      for (let i = 1; i < n - 1; i++) {
        const prev = segs[i - 1];
        const cur = segs[i];
        const hit = intersectInfiniteLines(prev.p1, prev.p2, cur.p1, cur.p2);
        res.push(hit && dist(hit.point, points[i]) < Math.abs(off) * 6 + 1 ? hit.point : cur.p1);
      }
      res.push(segs[edgeCount - 1].p2);
    }
    return res;
  };

  return {
    left: buildOffset(offLeft),
    right: buildOffset(offRight),
  };
}

// ---------- PATH SAMPLING FOR ARRAYPATH ----------

export interface PathSample {
  point: Point2D;
  tangentAngle: number;
}

/** Point and direction at parameter t ∈ [0, 1] of one path primitive (in its own direction of travel). */
function primitiveSampleAt(pr: CurvePrimitive, t: number): PathSample | null {
  if (pr.kind === 'segment') {
    return {
      point: { x: pr.p1.x + (pr.p2.x - pr.p1.x) * t, y: pr.p1.y + (pr.p2.y - pr.p1.y) * t },
      tangentAngle: angleBetweenPoints(pr.p1, pr.p2),
    };
  }
  if (pr.kind === 'arc') {
    const sweep = pr.clockwise ? -arcSweepCCW(pr.endAngle, pr.startAngle) : arcSweepCCW(pr.startAngle, pr.endAngle);
    const a = pr.startAngle + sweep * t;
    return { point: polarPoint(pr.center, pr.radius, a), tangentAngle: a + (pr.clockwise ? -Math.PI * 0.5 : Math.PI * 0.5) };
  }
  if (pr.kind === 'circle') {
    const a = TWO_PI * t;
    return { point: polarPoint(pr.center, pr.radius, a), tangentAngle: a + Math.PI * 0.5 };
  }
  return null;
}

export interface SampleAlongOptions {
  /**
   * Reproduce the sampling of releases before the closed-path fix (both ends of a closed path, and the incoming
   * direction at a vertex). Only used to recognise path arrays saved by those releases, never to place new items.
   */
  legacy?: boolean;
}

/** Lengths of a chain of path primitives, and whether it is a loop. */
interface PathMetrics {
  segLens: number[];
  /** Indices of the primitives with a length. */
  used: number[];
  totalLen: number;
  /** Endpoints and places closer than this (relative to the path) are the same. */
  tol: number;
  closed: boolean;
}

function pathMetrics(primitives: readonly CurvePrimitive[], legacy: boolean): PathMetrics | null {
  if (primitives.length === 0) return null;
  const segLens: number[] = [];
  for (const pr of primitives) {
    if (pr.kind === 'segment') segLens.push(dist(pr.p1, pr.p2));
    else if (pr.kind === 'arc') segLens.push(arcLength(pr));
    else if (pr.kind === 'circle') segLens.push(TWO_PI * pr.radius);
    else segLens.push(0);
  }
  const totalLen = segLens.reduce((a, b) => a + b, 0);
  if (totalLen < EPS) return null;
  const used = primitives.map((_, i) => i).filter((i) => segLens[i] >= EPS);
  // Endpoints closer than this (relative to the path) close the loop: snapped or imported ends are never exact.
  const tol = 1e-6 * Math.max(1, totalLen);
  const first = primitiveSampleAt(primitives[used[0]], 0);
  const last = primitiveSampleAt(primitives[used[used.length - 1]], 1);
  const closed =
    !legacy &&
    ((used.length === 1 && primitives[used[0]].kind === 'circle') ||
      (first !== null && last !== null && dist(first.point, last.point) <= tol));
  return { segLens, used, totalLen, tol, closed };
}

/** Point and direction at each arc-length distance along the chain. */
function sampleAtDistances(primitives: readonly CurvePrimitive[], m: PathMetrics, distances: readonly number[], legacy: boolean): PathSample[] {
  const out: PathSample[] = [];
  for (const targetD of distances) {
    let acc = 0;
    for (let k = 0; k < m.used.length; k++) {
      const i = m.used[k];
      const sl = m.segLens[i];
      // A place on a vertex belongs to the primitive that starts there (legacy: the one that ends there).
      const here = legacy ? acc + sl >= targetD - 1e-5 : acc + sl > targetD + m.tol;
      if (here || k === m.used.length - 1) {
        const s = primitiveSampleAt(primitives[i], Math.max(0, Math.min(1, (targetD - acc) / sl)));
        if (s) out.push(s);
        break;
      }
      acc += sl;
    }
  }
  return out;
}

/** Arc-length distance along the chain to the point of the path nearest to `p` (the first one on a tie). */
function nearestAlong(primitives: readonly CurvePrimitive[], m: PathMetrics, p: Point2D): number {
  let acc = 0;
  let best = Infinity;
  let at = 0;
  for (const i of m.used) {
    const pr = primitives[i];
    const sl = m.segLens[i];
    let d = Infinity;
    let local = 0;
    if (pr.kind === 'segment') {
      const c = closestPointOnSegment(p, pr.p1, pr.p2);
      d = c.dist;
      local = c.t * sl;
    } else if (pr.kind === 'arc') {
      const c = closestPointOnArc(p, pr);
      const sweep = pr.clockwise ? arcSweepCCW(pr.endAngle, pr.startAngle) : arcSweepCCW(pr.startAngle, pr.endAngle);
      let rel = pr.clockwise ? pr.startAngle - c.angle : c.angle - pr.startAngle;
      rel = ((rel % TWO_PI) + TWO_PI) % TWO_PI;
      // Just before the start (within the on-arc tolerance) is the start, not the end.
      if (rel > sweep) rel = rel - sweep < TWO_PI - rel ? sweep : 0;
      d = c.dist;
      local = sweep > 0 ? (rel / sweep) * sl : 0;
    } else if (pr.kind === 'circle') {
      const a = ((Math.atan2(p.y - pr.center.y, p.x - pr.center.x) % TWO_PI) + TWO_PI) % TWO_PI;
      d = Math.abs(dist(p, pr.center) - pr.radius);
      local = (a / TWO_PI) * sl;
    }
    if (d < best - 1e-12) {
      best = d;
      at = acc + local;
    }
    acc += sl;
  }
  return Math.max(0, Math.min(m.totalLen, at));
}

/**
 * Places along a chain of primitives for ARRAYPATH. `count` = number of items (the first one is the start point);
 * `distance` = spacing from the start point. An open path keeps both ends. A closed path (a circle, or a chain that
 * ends where it starts — also a polyline without the closed flag) is a loop: n items sit L/n apart and no item lands
 * on the start point again. At a vertex the direction is the one the path goes on in, like at the start point.
 * (New arrays are placed from the source with `pathArrayPlaces`; this is kept for arrays saved before that.)
 */
export function sampleAlongPrimitives(
  primitives: readonly CurvePrimitive[],
  mode: 'count' | 'distance',
  value: number,
  options: SampleAlongOptions = {},
): PathSample[] {
  if (value <= 0) return [];
  const legacy = options.legacy === true;
  const m = pathMetrics(primitives, legacy);
  if (!m) return [];
  const { totalLen, tol, closed } = m;

  const distances: number[] = [];
  if (mode === 'count') {
    const n = Math.max(2, Math.min(360, Math.round(value)));
    const steps = closed ? n : n - 1;
    for (let i = 0; i < n; i++) distances.push((totalLen * i) / steps);
  } else {
    const end = closed ? totalLen - tol : totalLen + 1e-6;
    for (let d = 0; (closed ? d < end : d <= end) && distances.length < 360; d += value) {
      distances.push(Math.min(d, totalLen));
    }
  }
  return sampleAtDistances(primitives, m, distances, legacy);
}

/** Where the source sits on the path (`anchor`) and the places of its copies, in the order they are made. */
export interface PathArrayPlaces {
  anchor: PathSample;
  places: PathSample[];
}

/**
 * The places of ARRAYPATH counted from the source's own place on the path: `from` (the source's reference point) is
 * taken to the nearest point of the path, s0. The source is item 1 there.
 * - Closed path: the copies sit at s0 + i·L/n (`count` n), or s0 + i·d for as long as i·d < L (`distance` d), so
 *   none lands on the source or on another copy.
 * - Open path: the copies go from the source to the farther end of the path (forward when both are as far): `count`
 *   divides that stretch into n − 1 equal steps, the last copy on the end; `distance` steps d while on the path.
 * A source at the path's start gives exactly the places of `sampleAlongPrimitives`.
 */
export function pathArrayPlaces(
  primitives: readonly CurvePrimitive[],
  mode: 'count' | 'distance',
  value: number,
  from: Point2D,
): PathArrayPlaces | null {
  if (!(value > 0)) return null;
  const m = pathMetrics(primitives, false);
  if (!m) return null;
  const { totalLen: L, tol, closed } = m;
  let s0 = nearestAlong(primitives, m, from);
  if (closed && s0 > L - tol) s0 = 0;
  const ds: number[] = [];
  if (closed) {
    const wrap = (d: number) => {
      const x = d >= L ? d - L : d;
      return x > L - tol ? 0 : x;
    };
    if (mode === 'count') {
      const n = Math.max(2, Math.min(360, Math.round(value)));
      for (let i = 1; i < n; i++) ds.push(wrap(s0 + (L * i) / n));
    } else {
      for (let i = 1; i * value < L - tol && ds.length < 359; i++) ds.push(wrap(s0 + i * value));
    }
  } else {
    const forward = L - s0 >= s0 - tol;
    const span = forward ? L - s0 : s0;
    const sign = forward ? 1 : -1;
    const clamp = (d: number) => Math.max(0, Math.min(L, d));
    if (mode === 'count') {
      const n = Math.max(2, Math.min(360, Math.round(value)));
      for (let i = 1; i < n; i++) ds.push(clamp(s0 + (sign * span * i) / (n - 1)));
    } else {
      for (let i = 1; i * value <= span + 1e-6 && ds.length < 359; i++) ds.push(clamp(s0 + sign * i * value));
    }
  }
  const [anchor] = sampleAtDistances(primitives, m, [s0], false);
  if (!anchor) return null;
  return { anchor, places: sampleAtDistances(primitives, m, ds, false) };
}

// ---------- PLANAR GRAPH MINIMAL ENCLOSED BOUNDARY TRACER (BOUNDARY + HATCH!) ----------

/**
 * Given a set of arbitrary intersecting 2D primitives (lines, arcs, polylines, circles)
 * and a click point `seedPoint`, splits all curves at pairwise intersections, builds a
 * planar half-edge arrangement, prunes dead-end spurs, and traces the minimal enclosed
 * polygon cycle containing `seedPoint`!
 */
export function traceEnclosedCycle(
  primitives: readonly CurvePrimitive[],
  seedPoint: Point2D,
  tol = 1e-3,
): Point2D[] | null {
  // Flatten primitives into straight segments (approximating arcs/circles finely)
  const rawSegs: Segment2D[] = [];
  for (const pr of primitives) {
    if (pr.kind === 'segment') {
      if (dist(pr.p1, pr.p2) > tol) rawSegs.push({ p1: pr.p1, p2: pr.p2 });
    } else if (pr.kind === 'arc') {
      const pts = sampleArc(pr, undefined, 16);
      for (let i = 0; i < pts.length - 1; i++) rawSegs.push({ p1: pts[i], p2: pts[i + 1] });
    } else if (pr.kind === 'circle') {
      const steps = 36;
      for (let i = 0; i < steps; i++) {
        const a1 = (TWO_PI * i) / steps;
        const a2 = (TWO_PI * (i + 1)) / steps;
        rawSegs.push({
          p1: polarPoint(pr.center, pr.radius, a1),
          p2: polarPoint(pr.center, pr.radius, a2),
        });
      }
    }
  }
  if (rawSegs.length < 3) return null;

  // For massive drawings, focus on the 4,000 segments nearest to seedPoint so HATCH / BOUNDARY
  // remains fast and responsive instead of aborting at an arbitrary 600-segment ceiling.
  const MAX_TRACE_SEGMENTS = 4000;
  let segs: Segment2D[] = rawSegs;
  if (rawSegs.length > MAX_TRACE_SEGMENTS) {
    const ranked = rawSegs.map((s, idx) => {
      const minX = Math.min(s.p1.x, s.p2.x);
      const maxX = Math.max(s.p1.x, s.p2.x);
      const minY = Math.min(s.p1.y, s.p2.y);
      const maxY = Math.max(s.p1.y, s.p2.y);
      const dx = seedPoint.x < minX ? minX - seedPoint.x : seedPoint.x > maxX ? seedPoint.x - maxX : 0;
      const dy = seedPoint.y < minY ? minY - seedPoint.y : seedPoint.y > maxY ? seedPoint.y - maxY : 0;
      return { idx, d2: dx * dx + dy * dy };
    });
    ranked.sort((a, b) => a.d2 - b.d2);
    segs = new Array<Segment2D>(MAX_TRACE_SEGMENTS);
    for (let i = 0; i < MAX_TRACE_SEGMENTS; i++) segs[i] = rawSegs[ranked[i].idx];
  }

  // 1. Split every segment at all intersections using a uniform spatial hash grid (near O(N) instead of O(N²))
  const n = segs.length;
  const splitParams: number[][] = Array.from({ length: n }, () => [0, 1]);
  const sMinX = new Float64Array(n);
  const sMinY = new Float64Array(n);
  const sMaxX = new Float64Array(n);
  const sMaxY = new Float64Array(n);
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;
  let lenSum = 0;
  for (let i = 0; i < n; i++) {
    const s = segs[i];
    const x1 = s.p1.x;
    const y1 = s.p1.y;
    const x2 = s.p2.x;
    const y2 = s.p2.y;
    const lx = x1 < x2 ? x1 : x2;
    const hx = x1 > x2 ? x1 : x2;
    const ly = y1 < y2 ? y1 : y2;
    const hy = y1 > y2 ? y1 : y2;
    sMinX[i] = lx;
    sMaxX[i] = hx;
    sMinY[i] = ly;
    sMaxY[i] = hy;
    if (lx < gMinX) gMinX = lx;
    if (hx > gMaxX) gMaxX = hx;
    if (ly < gMinY) gMinY = ly;
    if (hy > gMaxY) gMaxY = hy;
    lenSum += Math.hypot(x2 - x1, y2 - y1);
  }
  const avgLen = lenSum / n;
  const span = Math.max(gMaxX - gMinX, gMaxY - gMinY);
  const cellSize = Math.max(tol * 20, avgLen * 1.5, span / 64, 1e-3);
  const invCell = 1 / cellSize;
  const pad = Math.max(tol * 2, 1e-4);

  const grid = new Map<string, number[]>();
  const segCells: string[][] = new Array(n);
  const oversizedSegs: number[] = [];
  const MAX_CELLS_PER_SEG = 256;

  for (let i = 0; i < n; i++) {
    const cx0 = Math.floor((sMinX[i] - pad) * invCell);
    const cx1 = Math.floor((sMaxX[i] + pad) * invCell);
    const cy0 = Math.floor((sMinY[i] - pad) * invCell);
    const cy1 = Math.floor((sMaxY[i] + pad) * invCell);
    const cellCount = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
    if (cellCount > MAX_CELLS_PER_SEG) {
      oversizedSegs.push(i);
      segCells[i] = [];
      continue;
    }
    const keys: string[] = [];
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = `${cx},${cy}`;
        keys.push(key);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(i);
      }
    }
    segCells[i] = keys;
  }

  const testPair = (i: number, j: number) => {
    if (
      sMaxX[i] + pad < sMinX[j] ||
      sMaxX[j] + pad < sMinX[i] ||
      sMaxY[i] + pad < sMinY[j] ||
      sMaxY[j] + pad < sMinY[i]
    ) {
      return;
    }
    const hit = intersectSegments(segs[i].p1, segs[i].p2, segs[j].p1, segs[j].p2, 1e-4);
    if (hit) {
      if (hit.t1 > 1e-4 && hit.t1 < 1 - 1e-4) splitParams[i].push(hit.t1);
      if (hit.t2 > 1e-4 && hit.t2 < 1 - 1e-4) splitParams[j].push(hit.t2);
    }
  };

  const seenStamp = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const keys = segCells[i];
    for (let ki = 0; ki < keys.length; ki++) {
      const bucket = grid.get(keys[ki]);
      if (!bucket) continue;
      for (let bi = 0; bi < bucket.length; bi++) {
        const j = bucket[bi];
        if (j <= i || seenStamp[j] === i) continue;
        seenStamp[j] = i;
        testPair(i, j);
      }
    }
  }
  for (let oi = 0; oi < oversizedSegs.length; oi++) {
    const i = oversizedSegs[oi];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      if (segCells[j].length === 0 && j < i) continue; // avoid double-testing oversized-oversized pairs
      testPair(i, j);
    }
  }

  // 2. Build welded vertex table using a spatial hash grid (O(1) amortized) and undirected edge list
  const vertices: Point2D[] = [];
  const weldTol = tol * 2;
  const weldCell = Math.max(weldTol * 2, 1e-6);
  const invWeldCell = 1 / weldCell;
  const vertGrid = new Map<string, number[]>();

  const getVertIdx = (p: Point2D): number => {
    const cx = Math.floor(p.x * invWeldCell);
    const cy = Math.floor(p.y * invWeldCell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = vertGrid.get(`${cx + dx},${cy + dy}`);
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const idx = bucket[bi];
          if (eqPt(vertices[idx], p, weldTol)) return idx;
        }
      }
    }
    const idx = vertices.length;
    vertices.push({ x: p.x, y: p.y });
    const homeKey = `${cx},${cy}`;
    let home = vertGrid.get(homeKey);
    if (!home) {
      home = [];
      vertGrid.set(homeKey, home);
    }
    home.push(idx);
    return idx;
  };

  const edgeSet = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const s = segs[i];
    const ts = splitParams[i].sort((a, b) => a - b);
    for (let k = 0; k < ts.length - 1; k++) {
      if (ts[k + 1] - ts[k] < 1e-5) continue;
      const p1 = { x: s.p1.x + (s.p2.x - s.p1.x) * ts[k], y: s.p1.y + (s.p2.y - s.p1.y) * ts[k] };
      const p2 = { x: s.p1.x + (s.p2.x - s.p1.x) * ts[k + 1], y: s.p1.y + (s.p2.y - s.p1.y) * ts[k + 1] };
      const u = getVertIdx(p1);
      const v = getVertIdx(p2);
      if (u === v) continue;
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push([u, v]);
      }
    }
  }

  // 3. Prune dangling degree-1 vertices in O(V + E) time via queue peeling
  const numVerts = vertices.length;
  const deg = new Int32Array(numVerts);
  const vertEdges: number[][] = Array.from({ length: numVerts }, () => []);
  const edgeAlive = new Uint8Array(edges.length).fill(1);
  for (let ei = 0; ei < edges.length; ei++) {
    const [u, v] = edges[ei];
    deg[u]++;
    deg[v]++;
    vertEdges[u].push(ei);
    vertEdges[v].push(ei);
  }
  const pruneQueue: number[] = [];
  for (let vi = 0; vi < numVerts; vi++) {
    if (deg[vi] === 1) pruneQueue.push(vi);
  }
  let qHead = 0;
  while (qHead < pruneQueue.length) {
    const u = pruneQueue[qHead++];
    if (deg[u] !== 1) continue;
    const incident = vertEdges[u];
    for (let k = 0; k < incident.length; k++) {
      const ei = incident[k];
      if (!edgeAlive[ei]) continue;
      edgeAlive[ei] = 0;
      const [a, b] = edges[ei];
      const other = a === u ? b : a;
      deg[u]--;
      deg[other]--;
      if (deg[other] === 1) pruneQueue.push(other);
    }
  }
  const activeEdges: Array<[number, number]> = [];
  for (let ei = 0; ei < edges.length; ei++) {
    if (edgeAlive[ei]) activeEdges.push(edges[ei]);
  }
  if (activeEdges.length < 3) return null;

  // 4. Build directed half-edges & angularly sorted adjacency lists
  interface HalfEdge {
    id: number;
    from: number;
    to: number;
    angle: number;
    twin: number;
    visited: boolean;
  }

  const halfEdges: HalfEdge[] = [];
  const adj: number[][] = Array.from({ length: vertices.length }, () => []);

  for (const [u, v] of activeEdges) {
    const id1 = halfEdges.length;
    const id2 = id1 + 1;
    halfEdges.push({
      id: id1,
      from: u,
      to: v,
      angle: angleBetweenPoints(vertices[u], vertices[v]),
      twin: id2,
      visited: false,
    });
    halfEdges.push({
      id: id2,
      from: v,
      to: u,
      angle: angleBetweenPoints(vertices[v], vertices[u]),
      twin: id1,
      visited: false,
    });
    adj[u].push(id1);
    adj[v].push(id2);
  }

  for (const list of adj) {
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }

  // Next half-edge turning LEFT-most (yields minimal CCW bounded faces!)
  const nextHalfEdge = (he: HalfEdge): number => {
    const list = adj[he.to];
    const idx = list.indexOf(he.twin);
    // Step clockwise one slot from twin = sharpest CCW left turn!
    return list[(idx - 1 + list.length) % list.length];
  };

  let bestFace: Point2D[] | null = null;
  let bestArea = Infinity;

  for (const startHe of halfEdges) {
    if (startHe.visited) continue;
    const facePts: Point2D[] = [];
    let cur: HalfEdge = startHe;
    let guard = 0;
    let closedOk = false;

    while (guard++ < halfEdges.length + 2) {
      if (cur.visited) break;
      cur.visited = true;
      facePts.push(vertices[cur.from]);
      const nxtId = nextHalfEdge(cur);
      if (nxtId === startHe.id) {
        closedOk = true;
        break;
      }
      cur = halfEdges[nxtId];
    }

    if (!closedOk || facePts.length < 3) continue;
    // Bounded CCW faces have positive signed area; unbounded outer face has negative signed area
    const signedA = polygonSignedArea(facePts);
    if (signedA <= 1e-4) continue;
    if (pointInPolygon(seedPoint, facePts)) {
      const a = Math.abs(signedA);
      if (a < bestArea) {
        bestArea = a;
        bestFace = facePts;
      }
    }
  }

  return bestFace;
}

/** Helper to check if two line segments are collinear and overlapping (for OVERKILL) */
export function mergeCollinearSegments(
  a: Segment2D,
  b: Segment2D,
  tol = 1e-3,
): Segment2D | null {
  const dirA = norm(sub(a.p2, a.p1));
  const dirB = norm(sub(b.p2, b.p1));
  if (Math.abs(dot(dirA, dirB)) < 1 - 1e-4) return null; // not parallel

  // Check perpendicular distance from b.p1 to line A
  const nrm = perp(dirA);
  const perpD = Math.abs(dot(sub(b.p1, a.p1), nrm));
  if (perpD > tol) return null;

  // Project all 4 endpoints onto 1D axis along dirA
  const tA1 = 0;
  const tA2 = dist(a.p1, a.p2);
  const tB1 = dot(sub(b.p1, a.p1), dirA);
  const tB2 = dot(sub(b.p2, a.p1), dirA);
  const minB = Math.min(tB1, tB2);
  const maxB = Math.max(tB1, tB2);

  // Must overlap or touch within tolerance
  if (maxB < tA1 - tol || minB > tA2 + tol) return null;

  const lo = Math.min(tA1, minB);
  const hi = Math.max(tA2, maxB);
  return {
    p1: add(a.p1, scale(dirA, lo)),
    p2: add(a.p1, scale(dirA, hi)),
  };
}

export { polygonArea };
