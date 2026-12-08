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
    const sample = loop[0];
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

/**
 * FR-014: Bridge small boundary gaps up to `gapTolerance` (HPGAPTOL) by inserting synthetic closing segments
 * between pairs of dangling endpoints within tolerance, then tracing the minimal enclosing polygon around `seedPt`.
 */
export function traceEnclosedCycleWithGapTolerance(
  primitives: readonly CurvePrimitive[],
  seedPt: Point2D,
  gapTolerance: number,
): Point2D[] | null {
  const bridged: CurvePrimitive[] = [...primitives];
  if (gapTolerance > 1e-6) {
    const leaks = findBoundaryLeakPoints(primitives, 1e-4);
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

  // Split all segments at mutual intersections and find planar face containing seedPt
  const segs: Array<[Point2D, Point2D]> = [];
  for (const p of bridged) {
    if (p.kind === 'segment') segs.push([p.p1, p.p2]);
    else if (p.kind === 'arc') {
      const steps = 16;
      const sweep = p.clockwise
        ? -normalizeAngle(p.startAngle - p.endAngle)
        : normalizeAngle(p.endAngle - p.startAngle);
      for (let s = 0; s < steps; s++) {
        const a0 = p.startAngle + (sweep * s) / steps;
        const a1 = p.startAngle + (sweep * (s + 1)) / steps;
        segs.push([
          pt(p.center.x + p.radius * Math.cos(a0), p.center.y + p.radius * Math.sin(a0)),
          pt(p.center.x + p.radius * Math.cos(a1), p.center.y + p.radius * Math.sin(a1)),
        ]);
      }
    }
  }
  if (segs.length < 3) return null;

  const snapTol = Math.max(1e-4, Math.min(gapTolerance * 0.25, 0.05));
  const splitSegs: Array<[Point2D, Point2D]> = [];
  for (let i = 0; i < segs.length; i++) {
    const [a, b] = segs[i];
    const pts: Point2D[] = [a, b];
    const pi: CurvePrimitive = { kind: 'segment', p1: a, p2: b };
    for (let j = 0; j < segs.length; j++) {
      if (i === j) continue;
      const hits = intersectPrimitives(pi, { kind: 'segment', p1: segs[j][0], p2: segs[j][1] });
      for (const h of hits) pts.push(h);
    }
    const dir = sub(b, a);
    const l2 = dir.x * dir.x + dir.y * dir.y;
    if (l2 < 1e-12) continue;
    pts.sort((u, v) => ((u.x - a.x) * dir.x + (u.y - a.y) * dir.y) - ((v.x - a.x) * dir.x + (v.y - a.y) * dir.y));
    const unique: Point2D[] = [pts[0]];
    for (let k = 1; k < pts.length; k++) {
      if (dist(pts[k], unique[unique.length - 1]) > snapTol) unique.push(pts[k]);
    }
    for (let k = 0; k < unique.length - 1; k++) {
      splitSegs.push([unique[k], unique[k + 1]]);
    }
  }

  // Build vertex graph
  const nodes: Point2D[] = [];
  const findOrAddNode = (p: Point2D): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (dist(nodes[i], p) <= snapTol) return i;
    }
    nodes.push({ x: p.x, y: p.y });
    return nodes.length - 1;
  };

  interface HalfEdge {
    from: number;
    to: number;
    angle: number;
    used: boolean;
  }
  const adj: HalfEdge[][] = [];
  const halfEdges: HalfEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const [a, b] of splitSegs) {
    const u = findOrAddNode(a);
    const v = findOrAddNode(b);
    if (u === v) continue;
    while (adj.length < nodes.length) adj.push([]);
    const k1 = `${u}:${v}`;
    if (!edgeKeys.has(k1)) {
      edgeKeys.add(k1);
      const he1: HalfEdge = { from: u, to: v, angle: Math.atan2(nodes[v].y - nodes[u].y, nodes[v].x - nodes[u].x), used: false };
      adj[u].push(he1);
      halfEdges.push(he1);
    }
    const k2 = `${v}:${u}`;
    if (!edgeKeys.has(k2)) {
      edgeKeys.add(k2);
      const he2: HalfEdge = { from: v, to: u, angle: Math.atan2(nodes[u].y - nodes[v].y, nodes[u].x - nodes[v].x), used: false };
      adj[v].push(he2);
      halfEdges.push(he2);
    }
  }
  for (const list of adj) list.sort((a, b) => a.angle - b.angle);

  let bestLoop: Point2D[] | null = null;
  let bestArea = Infinity;

  for (const startEdge of halfEdges) {
    if (startEdge.used) continue;
    const poly: Point2D[] = [];
    let cur = startEdge;
    let guard = 0;
    let closed = false;
    while (guard++ < halfEdges.length + 2) {
      if (cur.used) break;
      cur.used = true;
      poly.push(nodes[cur.from]);
      const list = adj[cur.to];
      if (!list || list.length === 0) break;
      const backAngle = Math.atan2(nodes[cur.from].y - nodes[cur.to].y, nodes[cur.from].x - nodes[cur.to].x);
      let idx = list.findIndex((e) => e.to === cur.from);
      if (idx < 0) {
        idx = list.findIndex((e) => Math.abs(normalizeAngle(e.angle - backAngle)) < 1e-4);
      }
      if (idx < 0) break;
      const next = list[(idx - 1 + list.length) % list.length];
      cur = next;
      if (cur === startEdge) {
        closed = true;
        break;
      }
    }
    if (closed && poly.length >= 3) {
      const area = polygonArea(poly);
      if (area > 1e-6 && area < bestArea && pointInPolygon(seedPt, poly)) {
        bestArea = area;
        bestLoop = poly;
      }
    }
  }

  return bestLoop;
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
  for (const def of pattern.lines.slice(0, PAT_MAX_LINES)) {
    if (out.length >= maxSegments || workOps >= maxWorkOps) return out;
    const dy = Math.abs(def.deltaY * sc);
    if (!Number.isFinite(dy) || dy < PAT_MIN_DELTA_Y) continue;
    workOps += totalLoopPts * 2;
    if (workOps > maxWorkOps) return out;
    const rad = ((def.angleDeg + extraAngleDeg) * Math.PI) / 180;
    const rotLoops = loops.map((loop) => loop.map((p) => rotatePoint(p, center, -rad)));
    let rMinY = Infinity, rMaxY = -Infinity;
    for (const loop of rotLoops) {
      for (const p of loop) {
        if (p.y < rMinY) rMinY = p.y;
        if (p.y > rMaxY) rMaxY = p.y;
      }
    }

    const originRot = rotatePoint(pt(def.originX * sc, def.originY * sc), center, -rad);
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
    const maxLines = 1500;
    const stepIdx = Math.max(1, Math.ceil(span / maxLines));
    const totalIters = Math.min(maxLines, Math.ceil(span / stepIdx));
    const scaledDashes = def.dashes.slice(0, PAT_MAX_DASHES).map((d) => d * sc);
    const dashPeriod = scaledDashes.reduce((acc, d) => acc + Math.abs(d), 0);

    for (let iter = 0; iter < totalIters; iter++) {
      if (out.length >= maxSegments || ++workOps > maxWorkOps) return out;
      const idx = startIdx + iter * stepIdx;
      if (idx > endIdx) break;
      const y = originRot.y + idx * dy;
      const xs: number[] = [];
      for (const loop of rotLoops) {
        const m = loop.length;
        workOps += m;
        if (workOps > maxWorkOps) return out;
        for (let i = 0; i < m; i++) {
          const a = loop[i];
          const b = loop[(i + 1) % m];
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
          const xShift = originRot.x + idx * def.deltaX * sc;
          if (!Number.isFinite(xShift) || Math.abs(xShift) > 1e12) continue;
          let cursor = xShift + Math.floor((x0 - xShift) / dashPeriod) * dashPeriod;
          let safety = 0;
          while (cursor < x1 && safety++ < 2000 && out.length < maxSegments && workOps < maxWorkOps) {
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
