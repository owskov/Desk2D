import {
  add,
  angleBetweenPoints,
  closestPointOnArc,
  dist,
  distPointToSegment,
  len,
  normalizeAngle,
  perp,
  Point2D,
  pointInPolygon,
  polygonArea,
  PolylineVertex,
  pt,
  rotatePoint,
  scale,
  sub,
  unitDir,
} from './index';
import type { CurvePrimitive } from './types';
import { intersectPrimitives } from './intersections';
import {
  interiorPointOfPolygon,
  sampleBulgeLoopForFill,
  traceEnclosedFaces,
  type TracedFace,
} from './boundaryTrace';
import { FlatBvh2D } from './flatBvh2D';

/**
 * FR-002: Compute symmetric line endpoints outward from a midpoint.
 */
export function midpointLineEndpoints(center: Point2D, halfEnd: Point2D): { p1: Point2D; p2: Point2D } {
  const dx = halfEnd.x - center.x;
  const dy = halfEnd.y - center.y;
  return {
    p1: { x: center.x - dx, y: center.y - dy },
    p2: { x: center.x + dx, y: center.y + dy },
  };
}

/**
 * FR-001: Offset a single line segment symmetrically to both sides, optionally closing ends.
 */
export function offsetLineSymmetricGeom(
  p1: Point2D,
  p2: Point2D,
  distance: number,
  closeEnds: 'none' | 'line' | 'arc' = 'none',
): { sideA: [Point2D, Point2D]; sideB: [Point2D, Point2D]; closedPolyline?: PolylineVertex[] } | null {
  if (!(distance > 1e-9)) return null;
  const d = sub(p2, p1);
  const l = len(d);
  if (l < 1e-9) return null;
  const n = scale(perp(d), distance / l);
  const a1 = add(p1, n);
  const a2 = add(p2, n);
  const b1 = sub(p1, n);
  const b2 = sub(p2, n);

  if (closeEnds === 'none') {
    return { sideA: [a1, a2], sideB: [b1, b2] };
  }

  if (closeEnds === 'line') {
    return {
      sideA: [a1, a2],
      sideB: [b1, b2],
      closedPolyline: [
        { x: a1.x, y: a1.y },
        { x: a2.x, y: a2.y },
        { x: b2.x, y: b2.y },
        { x: b1.x, y: b1.y },
      ],
    };
  }

  // Semicircular end caps (bulge = -1 for clockwise cap on right-hand side)
  return {
    sideA: [a1, a2],
    sideB: [b1, b2],
    closedPolyline: [
      { x: a1.x, y: a1.y, bulge: 0 },
      { x: a2.x, y: a2.y, bulge: -1 },
      { x: b2.x, y: b2.y, bulge: 0 },
      { x: b1.x, y: b1.y, bulge: -1 },
    ],
  };
}

/**
 * FR-001: Offset an open or closed vertex chain to one signed side (+dist = left normal, -dist = right normal).
 */
export function offsetVertexChain(vertices: readonly Point2D[], signedDist: number, closed: boolean): Point2D[] {
  const n = vertices.length;
  if (n < 2) return vertices.map((v) => ({ ...v }));
  const segCount = closed ? n : n - 1;
  const normals: Point2D[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const d = sub(b, a);
    const l = len(d);
    normals.push(l > 1e-9 ? scale(perp(d), 1 / l) : pt(0, 1));
  }

  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && i === 0) {
      out.push(add(vertices[0], scale(normals[0], signedDist)));
      continue;
    }
    if (!closed && i === n - 1) {
      out.push(add(vertices[n - 1], scale(normals[segCount - 1], signedDist)));
      continue;
    }
    const nPrev = normals[(i - 1 + segCount) % segCount];
    const nNext = normals[i % segCount];
    const bisector = add(nPrev, nNext);
    const bl = len(bisector);
    if (bl < 1e-6) {
      out.push(add(vertices[i], scale(nNext, signedDist)));
    } else {
      const unitB = scale(bisector, 1 / bl);
      const denom = unitB.x * nNext.x + unitB.y * nNext.y;
      // Clamp miter ratio to 4x to prevent spikes at very sharp angles
      const miterLen = Math.abs(denom) > 0.25 ? signedDist / denom : signedDist * Math.sign(denom || 1) * 4;
      out.push(add(vertices[i], scale(unitB, miterLen)));
    }
  }
  return out;
}

/**
 * FR-004: Build a straight slot (stadium shape) polyline from two end centers and slot width.
 */
export function buildStraightSlotVertices(center1: Point2D, center2: Point2D, width: number): PolylineVertex[] | null {
  const r = width / 2;
  if (!(r > 1e-9)) return null;
  const d = dist(center1, center2);
  if (d < 1e-9) return null;
  const res = offsetLineSymmetricGeom(center1, center2, r, 'arc');
  return res?.closedPolyline ?? null;
}

/**
 * FR-004: Build a curved (arc) slot polyline around arcCenter from startAngle to endAngle with slot width.
 */
export function buildArcSlotVertices(
  arcCenter: Point2D,
  midRadius: number,
  startAngle: number,
  endAngle: number,
  width: number,
): PolylineVertex[] | null {
  const r = width / 2;
  if (!(r > 1e-9) || !(midRadius > r + 1e-6)) return null;
  let sweep = normalizeAngle(endAngle - startAngle);
  if (sweep < 1e-6) sweep = Math.PI / 2;
  const rOut = midRadius + r;
  const rIn = midRadius - r;
  const outerBulge = Math.tan(sweep / 4);
  const innerBulge = -Math.tan(sweep / 4);

  const pOutStart = pt(arcCenter.x + rOut * Math.cos(startAngle), arcCenter.y + rOut * Math.sin(startAngle));
  const pOutEnd = pt(arcCenter.x + rOut * Math.cos(startAngle + sweep), arcCenter.y + rOut * Math.sin(startAngle + sweep));
  const pInEnd = pt(arcCenter.x + rIn * Math.cos(startAngle + sweep), arcCenter.y + rIn * Math.sin(startAngle + sweep));
  const pInStart = pt(arcCenter.x + rIn * Math.cos(startAngle), arcCenter.y + rIn * Math.sin(startAngle));

  return [
    { x: pOutStart.x, y: pOutStart.y, bulge: outerBulge },
    { x: pOutEnd.x, y: pOutEnd.y, bulge: 1 },
    { x: pInEnd.x, y: pInEnd.y, bulge: innerBulge },
    { x: pInStart.x, y: pInStart.y, bulge: 1 },
  ];
}

/**
 * FR-014: Filter hatch loops by island detection mode ('normal' | 'outer' | 'ignore').
 */
export function filterHatchLoopsByIslandMode(
  loops: Point2D[][],
  mode: 'normal' | 'outer' | 'ignore',
): Point2D[][] {
  if (loops.length <= 1) return loops;
  // Sort descending by unsigned area so index 0 is outermost
  const sorted = [...loops].sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
  if (mode === 'ignore') {
    return [sorted[0]];
  }
  if (mode === 'normal') {
    return sorted;
  }
  // 'outer': keep outer loop (depth 0) and direct children (depth 1), discard nested islands (depth >= 2)
  const depths = sorted.map((loop, idx) => {
    const sample = interiorPointOfPolygon(loop) ?? loop[0];
    if (!sample) return 0;
    let depth = 0;
    for (let j = 0; j < idx; j++) {
      if (pointInPolygon(sample, sorted[j])) depth++;
    }
    return depth;
  });
  return sorted.filter((_, idx) => depths[idx] <= 1);
}

/**
 * FR-014: Find dangling/open endpoints in a primitive set (boundary leak diagnostic).
 */
export function findBoundaryLeakPoints(primitives: readonly CurvePrimitive[], gapTolerance = 1e-3): Point2D[] {
  const eps = Math.max(gapTolerance, 1e-4);
  const endpoints: Array<{ p: Point2D; primIdx: number }> = [];
  primitives.forEach((p, idx) => {
    if (p.kind === 'segment') {
      endpoints.push({ p: p.p1, primIdx: idx }, { p: p.p2, primIdx: idx });
    } else if (p.kind === 'arc') {
      endpoints.push(
        {
          p: pt(p.center.x + p.radius * Math.cos(p.startAngle), p.center.y + p.radius * Math.sin(p.startAngle)),
          primIdx: idx,
        },
        {
          p: pt(p.center.x + p.radius * Math.cos(p.endAngle), p.center.y + p.radius * Math.sin(p.endAngle)),
          primIdx: idx,
        },
      );
    }
  });

  const distToPrim = (point: Point2D, prim: CurvePrimitive): number => {
    if (prim.kind === 'segment') return distPointToSegment(point, prim.p1, prim.p2);
    if (prim.kind === 'arc') {
      return closestPointOnArc(point, prim).dist;
    }
    if (prim.kind === 'circle') {
      return Math.abs(dist(point, prim.center) - prim.radius);
    }
    return Infinity;
  };
  // Reject distant curves before doing a closest-point calculation. A circle's
  // full bounds also enclose any arc on it, including arcs that wrap past 0°.
  const bounds = primitives.map((prim) => {
    if (prim.kind === 'segment') {
      return {
        minX: Math.min(prim.p1.x, prim.p2.x) - eps,
        minY: Math.min(prim.p1.y, prim.p2.y) - eps,
        maxX: Math.max(prim.p1.x, prim.p2.x) + eps,
        maxY: Math.max(prim.p1.y, prim.p2.y) + eps,
      };
    }
    if (prim.kind === 'arc' || prim.kind === 'circle') {
      const r = Math.abs(prim.radius) + eps;
      return { minX: prim.center.x - r, minY: prim.center.y - r, maxX: prim.center.x + r, maxY: prim.center.y + r };
    }
    return null;
  });
  const indices: number[] = [];
  const coords: number[] = [];
  if (Number.isFinite(eps)) {
    bounds.forEach((b, index) => {
      if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return;
      indices.push(index);
      coords.push(b.minX, b.minY, b.maxX, b.maxY);
    });
  }
  const index = Number.isFinite(eps) ? new FlatBvh2D(indices, Float64Array.from(coords)) : null;
  const candidates: number[] = [];

  const leaks: Point2D[] = [];
  const leakCells = new Map<string, Point2D[]>();
  for (const ep of endpoints) {
    const { x, y } = ep.p;
    if (!index || !Number.isFinite(x) || !Number.isFinite(y)) {
      const connected = bounds.some((b, j) => j !== ep.primIdx && b &&
        !(x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) && distToPrim(ep.p, primitives[j]) <= eps);
      if (!connected && !leaks.some((p) => Math.abs(p.x - x) <= eps && Math.abs(p.y - y) <= eps && dist(p, ep.p) <= eps)) {
        leaks.push({ x, y });
      }
      continue;
    }
    candidates.length = 0;
    index.query(x, y, x, y, candidates);
    if (candidates.some((j) => j !== ep.primIdx && distToPrim(ep.p, primitives[j]) <= eps)) continue;

    // Keep the first point in each tolerance neighbourhood, including across grid cell boundaries.
    const cellX = Math.floor(x / eps), cellY = Math.floor(y / eps);
    let duplicate = false;
    for (let dx = -1; dx <= 1 && !duplicate; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const nearby = leakCells.get(`${cellX + dx},${cellY + dy}`);
        if (nearby?.some((p) => dist(p, ep.p) <= eps)) {
          duplicate = true;
          break;
        }
      }
    }
    if (duplicate) continue;
    const key = `${cellX},${cellY}`;
    const cell = leakCells.get(key);
    const point = { x, y };
    if (cell) cell.push(point);
    else leakCells.set(key, [point]);
    leaks.push(point);
  }
  return leaks;
}

export interface BoundaryGap {
  /** First endpoint of the gap (world coordinates). */
  p1: Point2D;
  /** Second endpoint (or nearest target curve point for a T-gap) of the gap (world coordinates). */
  p2: Point2D;
  /** Midpoint `(p1 + p2) / 2` where the canvas marker sits. */
  point: Point2D;
  /** Exact Euclidean gap distance `dist(p1, p2)` in drawing units. */
  size: number;
  /** 'endpoints' when two open ends face each other; 't-junction' when one open end stops short of a curve. */
  kind: 'endpoints' | 't-junction';
  /** Layer of the primary boundary entity (for closing line placement when unlocked & editable). */
  layer?: string;
  /** True only if the gap belongs to top-level unlocked model entities (not locked layer, block, or xref). */
  editable?: boolean;
}

export interface BoundaryGapPrimitive {
  prim: CurvePrimitive;
  entityId?: string;
  layer?: string;
  editable?: boolean;
}

export interface FindBoundaryGapsOptions {
  /** Base coincidence tolerance for connected endpoints (drawing units). */
  connectEps?: number;
  /** Ignore gaps `<= minGap` (e.g. already bridged by HPGAPTOL). */
  minGap?: number;
  /** Maximum gap span to pair into a boundary gap (drawing units). */
  maxGap?: number;
}

/**
 * Find real boundary gaps (opening pairs & forward T-gaps that close cycles) while rejecting free ends
 * that are not part of a boundary (centerlines, helper lines, zero-length lines, stray ticks).
 *
 * Scales near-O(N log N) via FlatBvh2D + iterative Tarjan bridge filtering so 30,000+ entity drawings
 * stay responsive, handles overlapping collinear duplicates without masking open ends, and uses
 * magnitude-scaled tolerances for large coordinates and meter/inch drawings.
 */
export function findBoundaryGaps(
  items: readonly BoundaryGapPrimitive[],
  opts: FindBoundaryGapsOptions = {},
): BoundaryGap[] {
  const baseEps = Math.max(1e-7, opts.connectEps ?? 1e-4);
  const maxGap = Math.max(baseEps * 10, opts.maxGap ?? 25);

  // 1. Filter valid curve primitives & compute coordinate bounds for large-coordinate precision
  type NormPrim =
    | {
        kind: 'segment';
        prim: CurvePrimitive;
        p1: Point2D;
        p2: Point2D;
        inDir1: Point2D;
        inDir2: Point2D;
        len: number;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        layer?: string;
        editable: boolean;
        v1: number;
        v2: number;
        contacts: Array<{ param: number; vId: number }>;
        danglingEndCount: number;
        hasInteriorCrossing: boolean;
      }
    | {
        kind: 'arc';
        prim: CurvePrimitive;
        center: Point2D;
        radius: number;
        startAngle: number;
        endAngle: number;
        clockwise: boolean;
        sweep: number;
        p1: Point2D;
        p2: Point2D;
        inDir1: Point2D;
        inDir2: Point2D;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        layer?: string;
        editable: boolean;
        v1: number;
        v2: number;
        contacts: Array<{ param: number; vId: number }>;
        danglingEndCount: number;
        hasInteriorCrossing: boolean;
      }
    | {
        kind: 'circle';
        prim: CurvePrimitive;
        center: Point2D;
        radius: number;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        layer?: string;
        editable: boolean;
        contacts: Array<{ param: number; vId: number }>;
        danglingEndCount: number;
        hasInteriorCrossing: boolean;
      };

  let maxCoordMag = 1;
  let originX = Infinity;
  let originY = Infinity;
  const trackPt = (x: number, y: number) => {
    const ax = Math.abs(x);
    const ay = Math.abs(y);
    if (ax > maxCoordMag) maxCoordMag = ax;
    if (ay > maxCoordMag) maxCoordMag = ay;
    if (x < originX) originX = x;
    if (y < originY) originY = y;
  };

  for (const item of items) {
    const pr = item.prim;
    if (pr.kind === 'segment') {
      if (Number.isFinite(pr.p1.x) && Number.isFinite(pr.p1.y) && Number.isFinite(pr.p2.x) && Number.isFinite(pr.p2.y)) {
        trackPt(pr.p1.x, pr.p1.y);
        trackPt(pr.p2.x, pr.p2.y);
      }
    } else if (pr.kind === 'arc' || pr.kind === 'circle') {
      if (Number.isFinite(pr.center.x) && Number.isFinite(pr.center.y) && Number.isFinite(pr.radius)) {
        trackPt(pr.center.x - pr.radius, pr.center.y - pr.radius);
        trackPt(pr.center.x + pr.radius, pr.center.y + pr.radius);
      }
    }
  }
  if (!Number.isFinite(originX) || !Number.isFinite(originY)) return [];

  const eps = Math.max(baseEps, maxCoordMag * 1e-11);
  const minGap = Math.max(eps, opts.minGap ?? 0);
  const valid: NormPrim[] = [];

  for (const item of items) {
    const pr = item.prim;
    const editable = item.editable !== false;
    if (pr.kind === 'segment') {
      if (!Number.isFinite(pr.p1.x) || !Number.isFinite(pr.p1.y) || !Number.isFinite(pr.p2.x) || !Number.isFinite(pr.p2.y)) {
        continue;
      }
      const dx = pr.p2.x - pr.p1.x;
      const dy = pr.p2.y - pr.p1.y;
      const segLen = Math.hypot(dx, dy);
      if (!(segLen > eps)) continue;
      const ux = dx / segLen;
      const uy = dy / segLen;
      valid.push({
        kind: 'segment',
        prim: pr,
        p1: pr.p1,
        p2: pr.p2,
        inDir1: { x: ux, y: uy },
        inDir2: { x: -ux, y: -uy },
        len: segLen,
        minX: Math.min(pr.p1.x, pr.p2.x),
        minY: Math.min(pr.p1.y, pr.p2.y),
        maxX: Math.max(pr.p1.x, pr.p2.x),
        maxY: Math.max(pr.p1.y, pr.p2.y),
        layer: item.layer,
        editable,
        v1: -1,
        v2: -1,
        contacts: [],
        danglingEndCount: 0,
        hasInteriorCrossing: false,
      });
    } else if (pr.kind === 'arc') {
      if (!Number.isFinite(pr.center.x) || !Number.isFinite(pr.center.y) || !(pr.radius > eps) || !Number.isFinite(pr.radius)) {
        continue;
      }
      const cw = Boolean(pr.clockwise);
      const sweep = cw ? normalizeAngle(pr.startAngle - pr.endAngle) : normalizeAngle(pr.endAngle - pr.startAngle);
      if (sweep <= 1e-7) continue;
      if (sweep >= Math.PI * 2 - 1e-6) {
        const r = pr.radius;
        valid.push({
          kind: 'circle',
          prim: { kind: 'circle', center: pr.center, radius: r },
          center: pr.center,
          radius: r,
          minX: pr.center.x - r,
          minY: pr.center.y - r,
          maxX: pr.center.x + r,
          maxY: pr.center.y + r,
          layer: item.layer,
          editable,
          contacts: [],
          danglingEndCount: 0,
          hasInteriorCrossing: false,
        });
      } else {
        const p1 = pt(pr.center.x + pr.radius * Math.cos(pr.startAngle), pr.center.y + pr.radius * Math.sin(pr.startAngle));
        const p2 = pt(pr.center.x + pr.radius * Math.cos(pr.endAngle), pr.center.y + pr.radius * Math.sin(pr.endAngle));
        const sign = cw ? -1 : 1;
        const inDir1 = { x: -Math.sin(pr.startAngle) * sign, y: Math.cos(pr.startAngle) * sign };
        const inDir2 = { x: Math.sin(pr.endAngle) * sign, y: -Math.cos(pr.endAngle) * sign };
        const r = pr.radius;
        valid.push({
          kind: 'arc',
          prim: pr,
          center: pr.center,
          radius: r,
          startAngle: pr.startAngle,
          endAngle: pr.endAngle,
          clockwise: cw,
          sweep,
          p1,
          p2,
          inDir1,
          inDir2,
          minX: pr.center.x - r,
          minY: pr.center.y - r,
          maxX: pr.center.x + r,
          maxY: pr.center.y + r,
          layer: item.layer,
          editable,
          v1: -1,
          v2: -1,
          contacts: [],
          danglingEndCount: 0,
          hasInteriorCrossing: false,
        });
      }
    } else if (pr.kind === 'circle') {
      if (!Number.isFinite(pr.center.x) || !Number.isFinite(pr.center.y) || !(pr.radius > eps) || !Number.isFinite(pr.radius)) {
        continue;
      }
      const r = pr.radius;
      valid.push({
        kind: 'circle',
        prim: pr,
        center: pr.center,
        radius: r,
        minX: pr.center.x - r,
        minY: pr.center.y - r,
        maxX: pr.center.x + r,
        maxY: pr.center.y + r,
        layer: item.layer,
        editable,
        contacts: [],
        danglingEndCount: 0,
        hasInteriorCrossing: false,
      });
    }
  }
  if (valid.length === 0) return [];

  // 2. Anchored spatial hash vertex registry (merges points within eps)
  const vertexPts: Point2D[] = [];
  const vertexCells = new Map<string, number[]>();
  const cellSize = Math.max(eps * 2, 1e-7);
  const getOrCreateVertex = (p: Point2D): number => {
    const cx = Math.floor((p.x - originX) / cellSize);
    const cy = Math.floor((p.y - originY) / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = vertexCells.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const vid = list[k];
          if (dist(vertexPts[vid], p) <= eps) return vid;
        }
      }
    }
    const vid = vertexPts.length;
    vertexPts.push({ x: p.x, y: p.y });
    const key = `${cx},${cy}`;
    const bucket = vertexCells.get(key);
    if (bucket) bucket.push(vid);
    else vertexCells.set(key, [vid]);
    return vid;
  };

  // Assign vertices to endpoints & build primitive BVH
  const bvhIndices: number[] = [];
  const bvhCoords = new Float64Array(valid.length * 4);
  for (let i = 0; i < valid.length; i++) {
    const vp = valid[i];
    if (vp.kind !== 'circle') {
      vp.v1 = getOrCreateVertex(vp.p1);
      vp.v2 = getOrCreateVertex(vp.p2);
    }
    bvhIndices.push(i);
    bvhCoords[i * 4] = vp.minX - eps;
    bvhCoords[i * 4 + 1] = vp.minY - eps;
    bvhCoords[i * 4 + 2] = vp.maxX + eps;
    bvhCoords[i * 4 + 3] = vp.maxY + eps;
  }
  const primBvh = new FlatBvh2D(bvhIndices, bvhCoords);

  const closestOnNormPrim = (point: Point2D, vp: NormPrim): { dist: number; point: Point2D; param: number } => {
    if (vp.kind === 'segment') {
      const dx = vp.p2.x - vp.p1.x;
      const dy = vp.p2.y - vp.p1.y;
      const l2 = dx * dx + dy * dy;
      const rawT = l2 > 0 ? ((point.x - vp.p1.x) * dx + (point.y - vp.p1.y) * dy) / l2 : 0;
      const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
      const cp = { x: vp.p1.x + dx * t, y: vp.p1.y + dy * t };
      return { dist: dist(point, cp), point: cp, param: t };
    }
    if (vp.kind === 'arc') {
      const res = closestPointOnArc(point, vp.prim as Extract<CurvePrimitive, { kind: 'arc' }>);
      const ang = angleBetweenPoints(vp.center, res.point);
      const da = vp.clockwise ? normalizeAngle(vp.startAngle - ang) : normalizeAngle(ang - vp.startAngle);
      const param = Math.max(0, Math.min(vp.sweep, da));
      return { dist: res.dist, point: res.point, param };
    }
    const ang = angleBetweenPoints(vp.center, point);
    const cp = { x: vp.center.x + vp.radius * Math.cos(ang), y: vp.center.y + vp.radius * Math.sin(ang) };
    return { dist: Math.abs(dist(point, vp.center) - vp.radius), point: cp, param: normalizeAngle(ang) };
  };

  // 3. Find dangling endpoints (overlap-safe!) and record interior T-contacts
  interface DanglingEnd {
    vId: number;
    p: Point2D;
    primIdx: number;
    inDir: Point2D;
    outDir: Point2D;
    layer?: string;
    editable: boolean;
  }
  const danglingByVertex = new Map<number, DanglingEnd>();
  const candidates: number[] = [];

  for (let i = 0; i < valid.length; i++) {
    const vp = valid[i];
    if (vp.kind === 'circle') continue;
    const ends: Array<{ p: Point2D; inDir: Point2D; vId: number }> = [
      { p: vp.p1, inDir: vp.inDir1, vId: vp.v1 },
      { p: vp.p2, inDir: vp.inDir2, vId: vp.v2 },
    ];
    for (const ep of ends) {
      candidates.length = 0;
      primBvh.query(ep.p.x, ep.p.y, ep.p.x, ep.p.y, candidates);
      let connected = false;
      for (let ci = 0; ci < candidates.length; ci++) {
        const j = candidates[ci];
        if (j === i) continue;
        const other = valid[j];
        const cl = closestOnNormPrim(ep.p, other);
        if (cl.dist > eps) continue;

        if (other.kind === 'circle') {
          connected = true;
          other.contacts.push({ param: cl.param, vId: ep.vId });
          continue;
        }
        const nearStart = dist(ep.p, other.p1) <= eps;
        const nearEnd = dist(ep.p, other.p2) <= eps;
        if (nearStart || nearEnd) {
          const otherInDir = nearStart ? other.inDir1 : other.inDir2;
          const dot = ep.inDir.x * otherInDir.x + ep.inDir.y * otherInDir.y;
          // Overlapping duplicate collinear segments or identical arcs ending at the same point do NOT close the gap!
          if (vp.kind === 'segment' && other.kind === 'segment' && dot > 0.999) {
            continue;
          }
          if (
            vp.kind === 'arc' &&
            other.kind === 'arc' &&
            dot > 0.999 &&
            dist(vp.center, other.center) <= eps * 10 + vp.radius * 1e-4 &&
            Math.abs(vp.radius - other.radius) <= eps * 10
          ) {
            continue;
          }
          connected = true;
        } else {
          // Strictly interior touch on `other`
          connected = true;
          other.contacts.push({ param: cl.param, vId: ep.vId });
        }
      }
      if (!connected) {
        vp.danglingEndCount++;
        const existing = danglingByVertex.get(ep.vId);
        if (!existing) {
          danglingByVertex.set(ep.vId, {
            vId: ep.vId,
            p: ep.p,
            primIdx: i,
            inDir: ep.inDir,
            outDir: { x: -ep.inDir.x, y: -ep.inDir.y },
            layer: vp.layer,
            editable: vp.editable,
          });
        } else if (!vp.editable) {
          existing.editable = false;
        }
      }
    }
  }

  const dangling = Array.from(danglingByVertex.values());
  if (dangling.length === 0) return [];

  // 4. Record interior curve-curve crossings for primitives in components with dangling endpoints
  //    (handles overshoot corners and crossing centerlines cleanly without slowing 30k-entity closed drawings).
  const numInitialVerts = vertexPts.length;
  const ufParent = new Int32Array(numInitialVerts);
  for (let v = 0; v < numInitialVerts; v++) ufParent[v] = v;
  const ufFind = (x: number): number => {
    let r = x;
    while (ufParent[r] !== r) r = ufParent[r];
    while (ufParent[x] !== r) {
      const next = ufParent[x];
      ufParent[x] = r;
      x = next;
    }
    return r;
  };
  const ufUnion = (a: number, b: number) => {
    const ra = ufFind(a);
    const rb = ufFind(b);
    if (ra !== rb) ufParent[ra] = rb;
  };
  for (let i = 0; i < valid.length; i++) {
    const vp = valid[i];
    if (vp.kind !== 'circle') {
      ufUnion(vp.v1, vp.v2);
      for (const c of vp.contacts) ufUnion(vp.v1, c.vId);
    } else if (vp.contacts.length >= 2) {
      const baseV = vp.contacts[0].vId;
      for (let k = 1; k < vp.contacts.length; k++) ufUnion(baseV, vp.contacts[k].vId);
    }
  }
  const openRoots = new Set<number>();
  for (const d of dangling) openRoots.add(ufFind(d.vId));

  const openPrimIndices: number[] = [];
  for (let i = 0; i < valid.length; i++) {
    const vp = valid[i];
    if (vp.kind !== 'circle') {
      if (openRoots.has(ufFind(vp.v1)) || openRoots.has(ufFind(vp.v2))) openPrimIndices.push(i);
    } else if (vp.contacts.some((c) => openRoots.has(ufFind(c.vId)))) {
      openPrimIndices.push(i);
    }
  }
  // If an entire giant drawing is one open component, restrict interior crossing checks to direct dangling primitives
  const crossCheckPrims =
    openPrimIndices.length <= 6000
      ? openPrimIndices
      : Array.from(new Set(dangling.map((d) => d.primIdx)));

  const checkedCrossPairs = new Set<number>();
  const stride = valid.length + 1;
  for (let idx = 0; idx < crossCheckPrims.length; idx++) {
    const i = crossCheckPrims[idx];
    const vp = valid[i];
    candidates.length = 0;
    primBvh.query(vp.minX, vp.minY, vp.maxX, vp.maxY, candidates);
    for (let ci = 0; ci < candidates.length; ci++) {
      const j = candidates[ci];
      if (j === i) continue;
      const lo = i < j ? i : j;
      const hi = i < j ? j : i;
      const pairKey = lo * stride + hi;
      if (checkedCrossPairs.has(pairKey)) continue;
      checkedCrossPairs.add(pairKey);
      const other = valid[j];
      const ips = intersectPrimitives(vp.prim, other.prim);
      for (let k = 0; k < ips.length; k++) {
        const ip = ips[k];
        if (!Number.isFinite(ip.x) || !Number.isFinite(ip.y)) continue;
        const onEndI = vp.kind !== 'circle' && (dist(ip, vp.p1) <= eps || dist(ip, vp.p2) <= eps);
        const onEndJ = other.kind !== 'circle' && (dist(ip, other.p1) <= eps || dist(ip, other.p2) <= eps);
        if (onEndI && onEndJ) continue;
        const iv = getOrCreateVertex(ip);
        if (!onEndI) {
          const ciRes = closestOnNormPrim(ip, vp);
          vp.contacts.push({ param: ciRes.param, vId: iv });
          vp.hasInteriorCrossing = true;
        }
        if (!onEndJ) {
          const cjRes = closestOnNormPrim(ip, other);
          other.contacts.push({ param: cjRes.param, vId: iv });
          other.hasInteriorCrossing = true;
        }
      }
    }
  }

  // 5. Pair dangling endpoints into candidate boundary gaps (O(D log D) via FlatBvh2D)
  const dIndices: number[] = [];
  const dCoords = new Float64Array(dangling.length * 4);
  for (let i = 0; i < dangling.length; i++) {
    dIndices.push(i);
    dCoords[i * 4] = dangling[i].p.x;
    dCoords[i * 4 + 1] = dangling[i].p.y;
    dCoords[i * 4 + 2] = dangling[i].p.x;
    dCoords[i * 4 + 3] = dangling[i].p.y;
  }
  const danglingBvh = new FlatBvh2D(dIndices, dCoords);

  const pairCandidates: Array<{ a: number; b: number; d: number }> = [];
  const dNear: number[] = [];
  for (let a = 0; a < dangling.length; a++) {
    const da = dangling[a];
    dNear.length = 0;
    danglingBvh.query(da.p.x - maxGap, da.p.y - maxGap, da.p.x + maxGap, da.p.y + maxGap, dNear);
    for (let k = 0; k < dNear.length; k++) {
      const b = dNear[k];
      if (b <= a) continue;
      const db = dangling[b];
      const d = dist(da.p, db.p);
      if (!(d > eps && d <= maxGap)) continue;
      // Never pair the two ends of a single isolated straight line segment with itself
      if (da.primIdx === db.primIdx) {
        const prim = valid[da.primIdx];
        if (prim.kind === 'segment' && prim.contacts.length === 0) continue;
      }
      // Reject pairs where BOTH open ends point strictly away from each other (e.g. outer ends of collinear helper dashes)
      const dirABx = (db.p.x - da.p.x) / d;
      const dirABy = (db.p.y - da.p.y) / d;
      const dotA = da.outDir.x * dirABx + da.outDir.y * dirABy;
      const dotB = -(db.outDir.x * dirABx + db.outDir.y * dirABy);
      if (dotA < -0.2 && dotB < -0.2) continue;
      pairCandidates.push({ a, b, d });
    }
  }
  pairCandidates.sort(
    (u, v) =>
      u.d - v.d ||
      dangling[u.a].p.x - dangling[v.a].p.x ||
      dangling[u.a].p.y - dangling[v.a].p.y,
  );

  interface CandidateGap {
    kind: 'endpoints' | 't-junction';
    uVId: number;
    vVId: number;
    p1: Point2D;
    p2: Point2D;
    size: number;
    layer?: string;
    editable: boolean;
  }
  const candidateGaps: CandidateGap[] = [];
  const usedDangling = new Uint8Array(dangling.length);
  for (let i = 0; i < pairCandidates.length; i++) {
    const { a, b, d } = pairCandidates[i];
    if (usedDangling[a] || usedDangling[b]) continue;
    usedDangling[a] = 1;
    usedDangling[b] = 1;
    const da = dangling[a];
    const db = dangling[b];
    candidateGaps.push({
      kind: 'endpoints',
      uVId: da.vId,
      vVId: db.vId,
      p1: da.p,
      p2: db.p,
      size: d,
      layer: da.layer ?? db.layer,
      editable: da.editable && db.editable,
    });
  }

  // 5b. Forward T-junction gaps for remaining unpaired dangling endpoints (walls stopping short of a curve)
  const isCrossingCenterline = (prim: NormPrim): boolean =>
    prim.kind === 'segment' && prim.danglingEndCount >= 2 && prim.hasInteriorCrossing;

  for (let a = 0; a < dangling.length; a++) {
    if (usedDangling[a]) continue;
    const da = dangling[a];
    const primA = valid[da.primIdx];
    if (isCrossingCenterline(primA)) continue;

    candidates.length = 0;
    primBvh.query(da.p.x - maxGap, da.p.y - maxGap, da.p.x + maxGap, da.p.y + maxGap, candidates);
    let bestJ = -1;
    let bestDist = maxGap + 1;
    let bestPt: Point2D | null = null;
    let bestParam = 0;

    for (let ci = 0; ci < candidates.length; ci++) {
      const j = candidates[ci];
      if (j === da.primIdx) continue;
      const other = valid[j];
      if (isCrossingCenterline(other)) continue;
      if (other.kind !== 'circle' && (other.v1 === da.vId || other.v2 === da.vId)) continue;
      const cl = closestOnNormPrim(da.p, other);
      if (!(cl.dist > eps && cl.dist <= maxGap) || cl.dist >= bestDist) continue;
      // Require forward extension alignment (stops short of curve rather than protruding away from it)
      const vx = (cl.point.x - da.p.x) / cl.dist;
      const vy = (cl.point.y - da.p.y) / cl.dist;
      const forwardDot = da.outDir.x * vx + da.outDir.y * vy;
      if (forwardDot < 0.5) continue;
      bestDist = cl.dist;
      bestJ = j;
      bestPt = cl.point;
      bestParam = cl.param;
    }

    if (bestJ >= 0 && bestPt) {
      const qVId = getOrCreateVertex(bestPt);
      if (qVId !== da.vId) {
        valid[bestJ].contacts.push({ param: bestParam, vId: qVId });
        candidateGaps.push({
          kind: 't-junction',
          uVId: da.vId,
          vVId: qVId,
          p1: da.p,
          p2: bestPt,
          size: bestDist,
          layer: da.layer,
          editable: da.editable,
        });
      }
    }
  }

  if (candidateGaps.length === 0) return [];

  // 6. Iterative Tarjan bridge check on the undirected multigraph (V, E):
  //    A candidate gap is a real boundary gap iff it lies on a simple cycle (i.e. NOT a bridge / cut-edge).
  const numVerts = vertexPts.length;
  const adj: Array<Array<{ to: number; edgeId: number }>> = Array.from({ length: numVerts }, () => []);
  let nextEdgeId = 0;
  const addEdge = (u: number, v: number): number => {
    if (u === v) return -1;
    const eid = nextEdgeId++;
    adj[u].push({ to: v, edgeId: eid });
    adj[v].push({ to: u, edgeId: eid });
    return eid;
  };

  for (let i = 0; i < valid.length; i++) {
    const vp = valid[i];
    if (vp.kind !== 'circle') {
      if (vp.contacts.length === 0) {
        addEdge(vp.v1, vp.v2);
      } else {
        vp.contacts.sort((a, b) => a.param - b.param);
        let prev = vp.v1;
        for (let k = 0; k < vp.contacts.length; k++) {
          const cur = vp.contacts[k].vId;
          if (cur !== prev) {
            addEdge(prev, cur);
            prev = cur;
          }
        }
        if (prev !== vp.v2) addEdge(prev, vp.v2);
      }
    } else if (vp.contacts.length >= 2) {
      vp.contacts.sort((a, b) => a.param - b.param);
      const unique: number[] = [];
      for (const c of vp.contacts) {
        if (unique.length === 0 || unique[unique.length - 1] !== c.vId) unique.push(c.vId);
      }
      if (unique.length >= 2) {
        for (let k = 0; k < unique.length; k++) {
          addEdge(unique[k], unique[(k + 1) % unique.length]);
        }
      }
    }
  }

  const gapEdgeIds = new Int32Array(candidateGaps.length);
  for (let k = 0; k < candidateGaps.length; k++) {
    gapEdgeIds[k] = addEdge(candidateGaps[k].uVId, candidateGaps[k].vVId);
  }

  const disc = new Int32Array(numVerts);
  const low = new Int32Array(numVerts);
  const isBridge = new Uint8Array(nextEdgeId);
  let timer = 0;

  interface DfsFrame {
    u: number;
    parentEdge: number;
    idx: number;
  }
  const stack: DfsFrame[] = [];

  for (let start = 0; start < numVerts; start++) {
    if (disc[start] !== 0 || adj[start].length === 0) continue;
    disc[start] = low[start] = ++timer;
    stack.push({ u: start, parentEdge: -1, idx: 0 });
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const neighbors = adj[top.u];
      if (top.idx < neighbors.length) {
        const edge = neighbors[top.idx++];
        if (edge.edgeId === top.parentEdge) continue;
        const v = edge.to;
        if (disc[v] === 0) {
          disc[v] = low[v] = ++timer;
          stack.push({ u: v, parentEdge: edge.edgeId, idx: 0 });
        } else if (disc[v] < low[top.u]) {
          low[top.u] = disc[v];
        }
      } else {
        stack.pop();
        if (stack.length > 0) {
          const parent = stack[stack.length - 1];
          if (low[top.u] < low[parent.u]) low[parent.u] = low[top.u];
          if (low[top.u] > disc[parent.u] && top.parentEdge >= 0) {
            isBridge[top.parentEdge] = 1;
          }
        }
      }
    }
  }

  const result: BoundaryGap[] = [];
  for (let k = 0; k < candidateGaps.length; k++) {
    const eid = gapEdgeIds[k];
    const g = candidateGaps[k];
    if (eid < 0 || isBridge[eid]) continue;
    if (!(g.size > minGap)) continue;
    result.push({
      p1: g.p1,
      p2: g.p2,
      point: { x: (g.p1.x + g.p2.x) * 0.5, y: (g.p1.y + g.p2.y) * 0.5 },
      size: g.size,
      kind: g.kind,
      layer: g.layer,
      editable: g.editable,
    });
  }

  result.sort((a, b) => b.size - a.size || a.point.x - b.point.x || a.point.y - b.point.y);
  return result;
}

/**
 * FR-014: Bridge small boundary gaps up to `gapTolerance` (HPGAPTOL) by inserting synthetic closing segments
 * between pairs of dangling endpoints within tolerance, then tracing the minimal enclosing curved face
 * (and all other bounded faces in the arrangement for island detection) via `traceEnclosedFaces`.
 */
export function traceEnclosedFacesWithGapTolerance(
  primitives: readonly CurvePrimitive[],
  seedPt: Point2D | null,
  gapTolerance: number,
  precomputedLeaks?: readonly Point2D[],
): { outer: TracedFace | null; faces: TracedFace[]; leaks: Point2D[] } {
  const leaks = precomputedLeaks ? [...precomputedLeaks] : findBoundaryLeakPoints(primitives, 1e-4);
  const bridged: CurvePrimitive[] = [...primitives];
  if (gapTolerance > 1e-6 && leaks.length >= 2) {
    const used = new Set<number>();
    for (let i = 0; i < leaks.length; i++) {
      if (used.has(i)) continue;
      let bestJ = -1;
      let bestD = gapTolerance;
      for (let j = i + 1; j < leaks.length; j++) {
        if (used.has(j)) continue;
        const d = dist(leaks[i], leaks[j]);
        if (d > 1e-6 && d <= bestD) {
          bestD = d;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        used.add(i);
        used.add(bestJ);
        bridged.push({ kind: 'segment', p1: leaks[i], p2: leaks[bestJ] });
      }
    }
  }
  const traceTol = Math.max(1e-4, Math.min(1e-3, gapTolerance > 0 ? gapTolerance * 0.25 : 1e-3));
  const { outer, faces } = traceEnclosedFaces(bridged, seedPt, traceTol);
  return { outer, faces, leaks };
}

export function traceEnclosedPolylineWithGapTolerance(
  primitives: readonly CurvePrimitive[],
  seedPt: Point2D,
  gapTolerance: number,
  precomputedLeaks?: readonly Point2D[],
): { loop: PolylineVertex[] | null; leaks: Point2D[] } {
  const { outer, leaks } = traceEnclosedFacesWithGapTolerance(primitives, seedPt, gapTolerance, precomputedLeaks);
  return { loop: outer?.vertices ?? null, leaks };
}

export function traceEnclosedCycleWithGapTolerance(
  primitives: readonly CurvePrimitive[],
  seedPt: Point2D,
  gapTolerance: number,
): Point2D[] | null {
  const { loop } = traceEnclosedPolylineWithGapTolerance(primitives, seedPt, gapTolerance);
  return loop ? sampleBulgeLoopForFill(loop) : null;
}

/**
 * FR-015: Parse standard AutoCAD `.PAT` hatch pattern text into CustomPatDefinition objects.
 */
export interface ParsedPatLine {
  angleDeg: number;
  originX: number;
  originY: number;
  deltaX: number;
  deltaY: number;
  dashes: number[];
}

export interface ParsedPatPattern {
  name: string;
  description: string;
  lines: ParsedPatLine[];
}

const PAT_MAX_COORD = 1e7;
const PAT_MIN_DELTA_Y = 1e-6;
const PAT_MAX_LINES = 256;
const PAT_MAX_DASHES = 64;

export function parsePatFile(patText: string): ParsedPatPattern[] {
  const patterns: ParsedPatPattern[] = [];
  let current: ParsedPatPattern | null = null;
  const rawLines = patText.split(/\r?\n/);
  const isBounded = (n: number) => Number.isFinite(n) && Math.abs(n) <= PAT_MAX_COORD;
  for (const raw of rawLines) {
    const noComment = raw.split(';')[0].trim();
    if (!noComment) continue;
    if (noComment.startsWith('*')) {
      if (patterns.length >= 256) break;
      const commaIdx = noComment.indexOf(',');
      const name = (commaIdx >= 0 ? noComment.slice(1, commaIdx) : noComment.slice(1)).trim().toUpperCase();
      const description = commaIdx >= 0 ? noComment.slice(commaIdx + 1).trim() : '';
      if (name) {
        current = { name, description, lines: [] };
        patterns.push(current);
      }
      continue;
    }
    if (!current || current.lines.length >= PAT_MAX_LINES) continue;
    const parts = noComment.split(',').map((s) => Number(s.trim()));
    if (
      parts.length >= 5 &&
      parts.slice(0, 5).every(isBounded) &&
      Math.abs(parts[4]) >= PAT_MIN_DELTA_Y
    ) {
      const dashes = parts.slice(5).filter(isBounded).slice(0, PAT_MAX_DASHES);
      current.lines.push({
        angleDeg: parts[0],
        originX: parts[1],
        originY: parts[2],
        deltaX: parts[3],
        deltaY: parts[4],
        dashes,
      });
    }
  }
  return patterns.filter((p) => p.lines.length > 0);
}

/**
 * FR-015: Generate clipped 2D hatch line segments from a parsed `.PAT` definition
 * with a shared total work budget across definitions, scanlines, edge intersections, and dashes.
 */
export function generateCustomPatSegments(
  loops: readonly Point2D[][],
  pattern: ParsedPatPattern,
  patScale = 1,
  extraAngleDeg = 0,
  maxSegments = 6000,
): Array<[Point2D, Point2D]> {
  if (loops.length === 0 || pattern.lines.length === 0) return [];
  const sc = Math.max(1e-4, patScale);
  const out: Array<[Point2D, Point2D]> = [];
  let workOps = 0;
  const maxWorkOps = Math.max(25000, maxSegments * 12);

  // Compute overall bounding box
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const loop of loops) {
    for (const p of loop) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return [];
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const center = pt(cx, cy);
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < 1e-9) return [];

  const totalLoopPts = loops.reduce((acc, l) => acc + l.length, 0);
  const activeDefs = pattern.lines.slice(0, PAT_MAX_LINES);
  const maxLines = Math.min(1500, Math.max(1, maxSegments));
  const maxPeriods = Math.max(400, maxLines);

  // Precompute uniform thinning factor across all .PAT families so dense custom patterns stay proportional and complete.
  let thinFactor = 1;
  let solidAt1 = 0;
  let dashedAt1 = 0;
  const familyInfo: Array<{
    def: (typeof activeDefs)[number];
    rad: number;
    rotLoops: Point2D[][];
    rMinY: number;
    rMaxY: number;
    rMinX: number;
    rMaxX: number;
    originRot: Point2D;
    baseDy: number;
    basePeriod: number;
  }> = [];

  for (const def of activeDefs) {
    const baseDy = Math.abs(def.deltaY * sc);
    if (!Number.isFinite(baseDy) || baseDy < PAT_MIN_DELTA_Y) continue;
    workOps += totalLoopPts * 2;
    if (workOps > maxWorkOps) return out;
    const rad = ((def.angleDeg + extraAngleDeg) * Math.PI) / 180;
    const rotLoops = loops.map((loop) => loop.map((p) => rotatePoint(p, center, -rad)));
    let rMinY = Infinity, rMaxY = -Infinity, rMinX = Infinity, rMaxX = -Infinity;
    for (const loop of rotLoops) {
      for (const p of loop) {
        if (p.y < rMinY) rMinY = p.y;
        if (p.y > rMaxY) rMaxY = p.y;
        if (p.x < rMinX) rMinX = p.x;
        if (p.x > rMaxX) rMaxX = p.x;
      }
    }
    const originRot = rotatePoint(pt(def.originX * sc, def.originY * sc), center, -rad);
    const rawStart = Math.floor((rMinY - originRot.y) / baseDy);
    const rawEnd = Math.ceil((rMaxY - originRot.y) / baseDy);
    if (
      !Number.isFinite(rawStart) ||
      !Number.isFinite(rawEnd) ||
      Math.abs(rawStart) > 1e9 ||
      Math.abs(rawEnd) > 1e9
    ) {
      continue;
    }
    const spanY = rMaxY - rMinY;
    const spanX = rMaxX - rMinX;
    const linesAt1 = spanY / baseDy;
    const mLines = linesAt1 / maxLines;
    if (mLines > thinFactor) thinFactor = mLines;
    const dashesSlice = def.dashes.slice(0, PAT_MAX_DASHES);
    const basePeriod = dashesSlice.reduce((acc, d) => acc + Math.abs(d * sc), 0);
    if (basePeriod <= 1e-6) {
      solidAt1 += linesAt1;
    } else {
      const mSpan = spanX / (basePeriod * maxPeriods);
      if (mSpan > thinFactor) thinFactor = mSpan;
      const drawCount = Math.max(1, dashesSlice.filter((d) => d >= 0).length);
      dashedAt1 += ((spanX * spanY) / (baseDy * basePeriod)) * drawCount;
    }
    familyInfo.push({ def, rad, rotLoops, rMinY, rMaxY, rMinX, rMaxX, originRot, baseDy, basePeriod });
  }

  if (solidAt1 + dashedAt1 > maxSegments) {
    let mBudget = 1;
    if (dashedAt1 <= 0) {
      mBudget = solidAt1 / maxSegments;
    } else {
      const disc = solidAt1 * solidAt1 + 4 * dashedAt1 * maxSegments;
      const u = (-solidAt1 + Math.sqrt(disc)) / (2 * dashedAt1);
      if (u > 0) mBudget = 1 / u;
    }
    if (mBudget > thinFactor) thinFactor = mBudget;
  }
  const m = thinFactor > 1 + 1e-6 ? thinFactor : 1;

  for (const fi of familyInfo) {
    if (out.length >= maxSegments || workOps >= maxWorkOps) return out;
    const { def, rad, rotLoops, rMinY, rMaxY, originRot, baseDy } = fi;
    const dy = baseDy * m;
    const startIdx = Math.floor((rMinY - originRot.y) / dy);
    const endIdx = Math.ceil((rMaxY - originRot.y) / dy);
    if (
      !Number.isFinite(startIdx) ||
      !Number.isFinite(endIdx) ||
      Math.abs(startIdx) > 1e9 ||
      Math.abs(endIdx) > 1e9
    ) {
      continue;
    }
    const span = endIdx - startIdx + 1;
    if (span <= 0) continue;
    const scaledDashes = def.dashes.slice(0, PAT_MAX_DASHES).map((d) => d * sc * m);
    const dashPeriod = scaledDashes.reduce((acc, d) => acc + Math.abs(d), 0);

    for (let idx = startIdx; idx <= endIdx; idx++) {
      if (out.length >= maxSegments || ++workOps > maxWorkOps) return out;
      const y = originRot.y + idx * dy;
      const xs: number[] = [];
      for (const loop of rotLoops) {
        const ml = loop.length;
        workOps += ml;
        if (workOps > maxWorkOps) return out;
        for (let i = 0; i < ml; i++) {
          const a = loop[i];
          const b = loop[(i + 1) % ml];
          if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
            const t = (y - a.y) / (b.y - a.y);
            xs.push(a.x + t * (b.x - a.x));
          }
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        if (out.length >= maxSegments || workOps > maxWorkOps) return out;
        const x0 = xs[k];
        const x1 = xs[k + 1];
        if (x1 - x0 < 1e-6) continue;
        if (dashPeriod <= 1e-6) {
          out.push([
            rotatePoint(pt(x0, y), center, rad),
            rotatePoint(pt(x1, y), center, rad),
          ]);
        } else {
          const xShift = originRot.x + idx * def.deltaX * sc * m;
          if (!Number.isFinite(xShift) || Math.abs(xShift) > 1e12) continue;
          let cursor = xShift + Math.floor((x0 - xShift) / dashPeriod) * dashPeriod;
          const maxIter = Math.ceil((x1 - x0) / dashPeriod) + 4;
          let iter = 0;
          while (cursor < x1 && iter++ < maxIter && out.length < maxSegments && workOps < maxWorkOps) {
            const prevCursor = cursor;
            for (const dVal of scaledDashes) {
              if (out.length >= maxSegments || ++workOps > maxWorkOps) return out;
              const absD = Math.abs(dVal);
              const segStart = Math.max(x0, cursor);
              const segEnd = Math.min(x1, cursor + (absD < 1e-6 ? 1e-3 : absD));
              if (dVal >= 0 && segEnd > segStart + 1e-6) {
                out.push([
                  rotatePoint(pt(segStart, y), center, rad),
                  rotatePoint(pt(segEnd, y), center, rad),
                ]);
              }
              cursor += absD;
              if (cursor >= x1) break;
            }
            if (cursor <= prevCursor) break;
          }
        }
      }
    }
  }
  return out;
}

/**
 * FR-032 / FR-010: Douglas-Peucker polyline simplification.
 */
export function simplifyPolylineDP(points: readonly Point2D[], epsilon: number): Point2D[] {
  if (points.length <= 2 || epsilon <= 0) return points.map((p) => ({ ...p }));
  let maxDist = 0;
  let maxIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = distPointToSegment(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = simplifyPolylineDP(points.slice(0, maxIdx + 1), epsilon);
    const right = simplifyPolylineDP(points.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [{ ...first }, { ...last }];
}

/**
 * Largest angle (radians) a single segment may subtend on its fitted circle to count as an arc "micro-segment".
 * 10° keeps deliberate polygons (hexagon … 24-gon, every rectangle) as polygons; only tessellated curves
 * (≥ 36 segments per full circle, typical DXF/SVG export) are turned back into true arcs.
 */
const MAX_ARC_FIT_SEGMENT_SWEEP = Math.PI / 18 + 1e-9;
/** Minimum number of consecutive micro-segments that may be replaced by one arc. */
const MIN_ARC_FIT_SEGMENTS = 4;

/**
 * FR-032: Fit circular arc bulges to runs of collinear-curvature micro-segments (e.g. from PDFIMPORT).
 */
export function fitArcsToMicroSegments(points: readonly Point2D[], tolerance = 0.05): PolylineVertex[] {
  if (points.length < 4) return points.map((p) => ({ x: p.x, y: p.y }));
  const out: PolylineVertex[] = [];
  let i = 0;
  while (i < points.length) {
    if (i + 3 < points.length) {
      // Attempt to fit a circle through points[i], points[i+1], points[i+2]
      const a = points[i];
      const b = points[i + 1];
      const c = points[i + 2];
      const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
      if (Math.abs(d) > 1e-6) {
        const ux =
          ((a.x * a.x + a.y * a.y) * (b.y - c.y) +
            (b.x * b.x + b.y * b.y) * (c.y - a.y) +
            (c.x * c.x + c.y * c.y) * (a.y - b.y)) /
          d;
        const uy =
          ((a.x * a.x + a.y * a.y) * (c.x - b.x) +
            (b.x * b.x + b.y * b.y) * (a.x - c.x) +
            (c.x * c.x + c.y * c.y) * (b.x - a.x)) /
          d;
        const r = Math.hypot(a.x - ux, a.y - uy);
        // Only true micro-segments may become an arc. Any polygon whose vertices happen to be concyclic
        // (every rectangle's 4 corners lie on one circle!) must never be turned into a bulged "barrel".
        const isMicroChord = (p: Point2D, q: Point2D) => dist(p, q) <= 2 * r * Math.sin(MAX_ARC_FIT_SEGMENT_SWEEP / 2) + 1e-9;
        if (r > 1e-3 && r < 1e5 && isMicroChord(a, b) && isMicroChord(b, c)) {
          let end = i + 2;
          while (end + 1 < points.length) {
            const cand = points[end + 1];
            const err = Math.abs(Math.hypot(cand.x - ux, cand.y - uy) - r);
            if (err <= tolerance && isMicroChord(points[end], cand)) end++;
            else break;
          }
          if (end - i >= MIN_ARC_FIT_SEGMENTS) {
            const pStart = points[i];
            const pEnd = points[end];
            const a0 = angleBetweenPoints(pt(ux, uy), pStart);
            const aMid = angleBetweenPoints(pt(ux, uy), points[Math.floor((i + end) / 2)]);
            const a1 = angleBetweenPoints(pt(ux, uy), pEnd);
            const ccwSweep = normalizeAngle(a1 - a0);
            const midOffset = normalizeAngle(aMid - a0);
            const isCCW = midOffset <= ccwSweep;
            const sweep = isCCW ? ccwSweep : -(2 * Math.PI - ccwSweep);
            if (Math.abs(sweep) > 0.05 && Math.abs(sweep) < Math.PI * 1.95) {
              out.push({ x: pStart.x, y: pStart.y, bulge: Math.tan(sweep / 4) });
              i = end;
              continue;
            }
          }
        }
      }
    }
    out.push({ x: points[i].x, y: points[i].y });
    i++;
  }
  return out;
}

/**
 * FR-032: Pure TypeScript Marching Squares raster-to-vector contour tracer.
 * Converts a binary foreground mask (`mask[y * width + x] === 1`) into simplified 2D polygons.
 */
export function traceBinaryMaskToPolygons(
  width: number,
  height: number,
  mask: Uint8Array,
  cellSize = 1,
  simplifyEpsilon = 0.75,
): Point2D[][] {
  if (width < 2 || height < 2 || mask.length < width * height) return [];
  const segs: Array<[Point2D, Point2D]> = [];
  const at = (x: number, y: number): number =>
    x >= 0 && y >= 0 && x < width && y < height ? (mask[y * width + x] ? 1 : 0) : 0;

  // Marching squares cell edges (Y inverted to CAD Y-up)
  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const tl = at(x, y);
      const tr = at(x + 1, y);
      const br = at(x + 1, y + 1);
      const bl = at(x, y + 1);
      const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (code === 0 || code === 15) continue;

      const worldY = (gy: number) => (height - gy) * cellSize;
      const top = pt((x + 0.5) * cellSize, worldY(y));
      const right = pt((x + 1) * cellSize, worldY(y + 0.5));
      const bottom = pt((x + 0.5) * cellSize, worldY(y + 1));
      const left = pt(x * cellSize, worldY(y + 0.5));

      switch (code) {
        case 1: case 14: segs.push([left, bottom]); break;
        case 2: case 13: segs.push([bottom, right]); break;
        case 3: case 12: segs.push([left, right]); break;
        case 4: case 11: segs.push([top, right]); break;
        case 5: segs.push([left, top], [bottom, right]); break;
        case 6: case 9: segs.push([top, bottom]); break;
        case 7: case 8: segs.push([left, top]); break;
        case 10: segs.push([left, bottom], [top, right]); break;
      }
    }
  }

  // Stitch unordered segments into closed loops
  const used = new Uint8Array(segs.length);
  const keyOf = (p: Point2D) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
  const map = new Map<string, number[]>();
  segs.forEach(([a, b], idx) => {
    const ka = keyOf(a), kb = keyOf(b);
    if (!map.has(ka)) map.set(ka, []);
    if (!map.has(kb)) map.set(kb, []);
    map.get(ka)!.push(idx);
    map.get(kb)!.push(idx);
  });

  const polygons: Point2D[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Point2D[] = [segs[i][0], segs[i][1]];
    let growing = true;
    while (growing) {
      growing = false;
      const tip = chain[chain.length - 1];
      const candidates = map.get(keyOf(tip)) ?? [];
      for (const idx of candidates) {
        if (used[idx]) continue;
        used[idx] = 1;
        const [a, b] = segs[idx];
        const nextPt = keyOf(a) === keyOf(tip) ? b : a;
        chain.push(nextPt);
        growing = true;
        break;
      }
    }
    if (chain.length >= 4) {
      // Strip duplicated closing vertex before simplifying closed ring
      const openRing =
        dist(chain[0], chain[chain.length - 1]) < 1e-6 ? chain.slice(0, -1) : chain;
      if (openRing.length >= 3) {
        const simplified = simplifyPolylineDP([...openRing, openRing[0]], simplifyEpsilon * cellSize);
        const simpRing =
          simplified.length > 1 && dist(simplified[0], simplified[simplified.length - 1]) < 1e-6
            ? simplified.slice(0, -1)
            : simplified;
        if (simpRing.length >= 3 && Math.abs(polygonArea(simpRing)) > 1e-6) {
          polygons.push(simpRing);
        } else if (Math.abs(polygonArea(openRing)) > 1e-6) {
          polygons.push(openRing);
        }
      }
    }
  }
  return polygons;
}

/** Helper re-export for angle-aligned block direction */
export function tangentDirectionAt(p1: Point2D, p2: Point2D): Point2D {
  return unitDir(p1, p2);
}
