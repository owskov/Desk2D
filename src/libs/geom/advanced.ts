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

    // Skip corners adjacent to existing arcs
    if ((prev.bulge && Math.abs(prev.bulge) > 1e-5) || (curr.bulge && Math.abs(curr.bulge) > 1e-5)) {
      out.push({ ...curr });
      continue;
    }

    const res = computeFilletLines(
      { p1: prev, p2: curr },
      { p1: curr, p2: next },
      radius,
      prev,
      next,
    );
    if (!res || !res.arc) {
      out.push({ ...curr });
      continue;
    }
    const t1 = res.seg1.p2;
    const t2 = res.seg2.p2;
    // Check tangent points actually lie inside adjacent segments (up to half length to avoid overlap)
    if (dist(curr, t1) > dist(curr, prev) * 0.49 || dist(curr, t2) > dist(curr, next) * 0.49) {
      out.push({ ...curr });
      continue;
    }
    // Determine CCW vs CW orientation of arc from t1 -> t2
    const a1 = normalizeAngle(angleBetweenPoints(res.arc.center, t1));
    const a2 = normalizeAngle(angleBetweenPoints(res.arc.center, t2));
    const ccwSweep = arcSweepCCW(a1, a2);
    const isCw = ccwSweep > Math.PI;
    const bulge = arcToBulge(a1, a2, isCw);
    out.push({ x: t1.x, y: t1.y, bulge });
    out.push({ x: t2.x, y: t2.y, bulge: 0 });
  }

  if (!closed) out.push({ ...vertices[n - 1] });
  return out;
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

export function sampleAlongPrimitives(
  primitives: readonly CurvePrimitive[],
  mode: 'count' | 'distance',
  value: number,
): PathSample[] {
  if (primitives.length === 0 || value <= 0) return [];
  const segLens: number[] = [];
  for (const pr of primitives) {
    if (pr.kind === 'segment') segLens.push(dist(pr.p1, pr.p2));
    else if (pr.kind === 'arc') segLens.push(arcLength(pr));
    else if (pr.kind === 'circle') segLens.push(TWO_PI * pr.radius);
    else segLens.push(0);
  }
  const totalLen = segLens.reduce((a, b) => a + b, 0);
  if (totalLen < EPS) return [];

  const distances: number[] = [];
  if (mode === 'count') {
    const n = Math.max(2, Math.min(360, Math.round(value)));
    for (let i = 0; i < n; i++) distances.push((totalLen * i) / (n - 1));
  } else {
    for (let d = 0; d <= totalLen + 1e-6 && distances.length < 360; d += value) {
      distances.push(Math.min(d, totalLen));
    }
  }

  const out: PathSample[] = [];
  for (const targetD of distances) {
    let acc = 0;
    for (let i = 0; i < primitives.length; i++) {
      const sl = segLens[i];
      if (sl < EPS) continue;
      if (acc + sl >= targetD - 1e-5 || i === primitives.length - 1) {
        const localT = Math.max(0, Math.min(1, (targetD - acc) / sl));
        const pr = primitives[i];
        if (pr.kind === 'segment') {
          out.push({
            point: {
              x: pr.p1.x + (pr.p2.x - pr.p1.x) * localT,
              y: pr.p1.y + (pr.p2.y - pr.p1.y) * localT,
            },
            tangentAngle: angleBetweenPoints(pr.p1, pr.p2),
          });
        } else if (pr.kind === 'arc') {
          const sweep = pr.clockwise
            ? -arcSweepCCW(pr.endAngle, pr.startAngle)
            : arcSweepCCW(pr.startAngle, pr.endAngle);
          const a = pr.startAngle + sweep * localT;
          out.push({
            point: polarPoint(pr.center, pr.radius, a),
            tangentAngle: a + (pr.clockwise ? -Math.PI * 0.5 : Math.PI * 0.5),
          });
        } else if (pr.kind === 'circle') {
          const a = TWO_PI * localT;
          out.push({
            point: polarPoint(pr.center, pr.radius, a),
            tangentAngle: a + Math.PI * 0.5,
          });
        }
        break;
      }
      acc += sl;
    }
  }
  return out;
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
  if (rawSegs.length < 3 || rawSegs.length > 600) return null;

  // 1. Split every segment at all intersections with other segments
  const splitParams: number[][] = rawSegs.map(() => [0, 1]);
  for (let i = 0; i < rawSegs.length; i++) {
    for (let j = i + 1; j < rawSegs.length; j++) {
      const hit = intersectSegments(rawSegs[i].p1, rawSegs[i].p2, rawSegs[j].p1, rawSegs[j].p2, 1e-4);
      if (hit) {
        if (hit.t1 > 1e-4 && hit.t1 < 1 - 1e-4) splitParams[i].push(hit.t1);
        if (hit.t2 > 1e-4 && hit.t2 < 1 - 1e-4) splitParams[j].push(hit.t2);
      }
    }
  }

  // 2. Build welded vertex table and undirected edge list
  const vertices: Point2D[] = [];
  const getVertIdx = (p: Point2D): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (eqPt(vertices[i], p, tol * 2)) return i;
    }
    vertices.push({ x: p.x, y: p.y });
    return vertices.length - 1;
  };

  const edgeSet = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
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

  // 3. Prune dangling degree-1 vertices iteratively
  let activeEdges = edges;
  let changed = true;
  while (changed) {
    changed = false;
    const deg = new Array<number>(vertices.length).fill(0);
    for (const [u, v] of activeEdges) {
      deg[u]++;
      deg[v]++;
    }
    const next = activeEdges.filter(([u, v]) => deg[u] >= 2 && deg[v] >= 2);
    if (next.length !== activeEdges.length) {
      activeEdges = next;
      changed = true;
    }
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
