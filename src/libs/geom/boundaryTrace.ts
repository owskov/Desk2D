import { CurvePrimitive, EPS, Point2D, PolylineVertex, TWO_PI } from './types';
import {
  angleBetweenPoints,
  arcSweepCCW,
  dist,
  distPointToSegment,
  eqPt,
  isAngleOnArc,
  normalizeAngle,
  polarPoint,
} from './vec';
import { bulgeToArc, sampleArc } from './curves';
import { polylineExactLength, polylineSignedArea } from './exactMeasure';
import { intersectPrimitives } from './intersections';

/**
 * Exact point-in-closed-polyline test supporting arbitrary circular arc bulges (including 2-vertex circles,
 * major arcs > 180°, points on chords, and circle centres). Splits each arc at its horizontal extrema (π/2, 3π/2)
 * so every sub-arc is strictly y-monotone and participates in the standard half-open Jordan ray-cast cleanly.
 */
export function pointInBulgePolyline(point: Point2D, vertices: readonly PolylineVertex[]): boolean {
  const n = vertices.length;
  if (n < 2) return false;
  const px = point.x;
  const py = point.y;
  let inside = false;

  const castYMonotoneArc = (cx: number, cy: number, r: number, p1y: number, p2y: number, aMid: number) => {
    if ((p1y > py) === (p2y > py)) return;
    const dy = py - cy;
    const dxSq = r * r - dy * dy;
    const dx = dxSq > 0 ? Math.sqrt(dxSq) : 0;
    const ix = Math.cos(aMid) >= 0 ? cx + dx : cx - dx;
    if (px < ix) inside = !inside;
  };

  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) < 1e-9) {
      if ((a.y > py) !== (b.y > py)) {
        const ix = a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (px < ix) inside = !inside;
      }
      continue;
    }
    const arc = bulgeToArc(a, b, bulge);
    if (!arc) {
      if ((a.y > py) !== (b.y > py)) {
        const ix = a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (px < ix) inside = !inside;
      }
      continue;
    }
    // Split arc at y-extrema π/2 (cy + r) and 3π/2 (cy - r) strictly inside its sweep,
    // using the EXACT vertex y values `a.y` and `b.y` at the ends so adjacent edges share
    // bitwise-identical endpoint y coordinates (immune to sin(π) ≈ 1.22e-16 drift).
    const cw = !!arc.clockwise;
    const totalSweep = cw ? arcSweepCCW(arc.endAngle, arc.startAngle) : arcSweepCCW(arc.startAngle, arc.endAngle);
    const knots: Array<{ da: number; y: number }> = [{ da: 0, y: a.y }, { da: totalSweep, y: b.y }];
    for (const [ext, extY] of [
      [Math.PI * 0.5, arc.center.y + arc.radius],
      [Math.PI * 1.5, arc.center.y - arc.radius],
    ] as const) {
      const da = cw ? arcSweepCCW(ext, arc.startAngle) : arcSweepCCW(arc.startAngle, ext);
      if (da > 1e-9 && da < totalSweep - 1e-9) knots.push({ da, y: extY });
    }
    knots.sort((u, v) => u.da - v.da);
    for (let k = 0; k < knots.length - 1; k++) {
      const daMid = (knots[k].da + knots[k + 1].da) * 0.5;
      const aMid = cw ? arc.startAngle - daMid : arc.startAngle + daMid;
      castYMonotoneArc(arc.center.x, arc.center.y, arc.radius, knots[k].y, knots[k + 1].y, aMid);
    }
  }
  return inside;
}

const tracedLoopExactMeasure = new WeakMap<readonly Point2D[], { area: number; length: number }>();

/** Exact area and perimeter of a sampled loop produced by `sampleBulgeLoopForFill` from a curved traced face. */
export function getTracedLoopExactMeasure(loop: readonly Point2D[]): { area: number; length: number } | undefined {
  return tracedLoopExactMeasure.get(loop);
}

/**
 * Sample a closed bulge polyline into a dense polygon loop for HATCH / GRADIENT / traceEnclosedCycle
 * without duplicating the closing vertex.
 */
export function sampleBulgeLoopForFill(vertices: readonly PolylineVertex[]): Point2D[] {
  const n = vertices.length;
  if (n === 0) return [];
  let hasBulge = false;
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) < 1e-9) {
      pts.push({ x: a.x, y: a.y });
      continue;
    }
    const arc = bulgeToArc(a, b, bulge);
    if (!arc) {
      pts.push({ x: a.x, y: a.y });
      continue;
    }
    hasBulge = true;
    const sweep = arc.clockwise ? arcSweepCCW(arc.endAngle, arc.startAngle) : arcSweepCCW(arc.startAngle, arc.endAngle);
    const minSegs = Math.max(24, Math.ceil((sweep / TWO_PI) * 96));
    const sampled = sampleArc(arc, undefined, minSegs);
    // Exclude the last point because the next edge begins there (closed loop).
    for (let j = 0; j < sampled.length - 1; j++) {
      pts.push(sampled[j]);
    }
  }
  if (hasBulge && pts.length >= 3) {
    tracedLoopExactMeasure.set(pts, {
      area: Math.abs(polylineSignedArea(vertices, true)),
      length: polylineExactLength(vertices, true),
    });
  }
  return pts;
}

export interface TracedFace {
  vertices: PolylineVertex[];
  /** Unsigned exact area (> 0). */
  area: number;
  /** Exact bounding box (including circular arc extrema). */
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** Distinct indices into the input `primitives` array that formed this face (including deduplicated overlapping copies). */
  primIndices: number[];
}

export interface TracedArrangementResult {
  /** Smallest CCW bounded face containing `seedPoint`, or null when `seedPoint` is null or outside all faces. */
  outer: TracedFace | null;
  /** All other CCW bounded faces in the arrangement (all bounded faces when `seedPoint` is null). */
  faces: TracedFace[];
}

/**
 * Guaranteed strictly-interior point of a simple non-degenerate polygon (convex or concave),
 * computed via horizontal scanline midpoint away from vertices so tangent boundary vertices never
 * cause false containment results.
 */
export function interiorPointOfPolygon(poly: readonly Point2D[]): Point2D | null {
  const n = poly.length;
  if (n < 3) return null;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const y = poly[i].y;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanY = maxY - minY;
  if (!(spanY > 1e-12)) return poly[0];

  let scanY = (minY + maxY) * 0.5;
  const vertEps = spanY * 1e-7;
  let hitsVert = false;
  for (let i = 0; i < n; i++) {
    if (Math.abs(poly[i].y - scanY) <= vertEps) {
      hitsVert = true;
      break;
    }
  }
  if (hitsVert) {
    const ys = poly.map((p) => p.y).sort((a, b) => a - b);
    let bestGap = -1;
    for (let i = 0; i < ys.length - 1; i++) {
      const gap = ys[i + 1] - ys[i];
      if (gap > bestGap) {
        bestGap = gap;
        scanY = (ys[i] + ys[i + 1]) * 0.5;
      }
    }
  }

  const xs: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if ((a.y <= scanY && b.y > scanY) || (b.y <= scanY && a.y > scanY)) {
      const t = (scanY - a.y) / (b.y - a.y);
      xs.push(a.x + t * (b.x - a.x));
    }
  }
  if (xs.length < 2) return poly[0];
  xs.sort((a, b) => a - b);
  let bestW = -1;
  let bestX = (xs[0] + xs[1]) * 0.5;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const w = xs[i + 1] - xs[i];
    if (w > bestW) {
      bestW = w;
      bestX = (xs[i] + xs[i + 1]) * 0.5;
    }
  }
  return { x: bestX, y: scanY };
}

function bulgePolylineBBox(verts: readonly PolylineVertex[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) < 1e-9) continue;
    const b = verts[(i + 1) % n];
    const arc = bulgeToArc(a, b, bulge);
    if (!arc) continue;
    const cw = !!arc.clockwise;
    const sAng = cw ? arc.endAngle : arc.startAngle;
    const eAng = cw ? arc.startAngle : arc.endAngle;
    for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
      if (isAngleOnArc(ang, sAng, eAng, false, 1e-7)) {
        const px = arc.center.x + arc.radius * Math.cos(ang);
        const py = arc.center.y + arc.radius * Math.sin(ang);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

type TracePrim =
  | {
      kind: 'segment';
      sourceIdx: number;
      p1: Point2D;
      p2: Point2D;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'arc';
      sourceIdx: number;
      center: Point2D;
      radius: number;
      /** Always normalized CCW */
      startAngle: number;
      endAngle: number;
      sweep: number;
      p1: Point2D;
      p2: Point2D;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'circle';
      sourceIdx: number;
      center: Point2D;
      radius: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    };

function arcExactBBox(center: Point2D, radius: number, startAngle: number, endAngle: number, p1: Point2D, p2: Point2D) {
  let minX = Math.min(p1.x, p2.x);
  let maxX = Math.max(p1.x, p2.x);
  let minY = Math.min(p1.y, p2.y);
  let maxY = Math.max(p1.y, p2.y);
  for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
    if (isAngleOnArc(ang, startAngle, endAngle, false, 1e-7)) {
      const px = center.x + radius * Math.cos(ang);
      const py = center.y + radius * Math.sin(ang);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  return { minX, minY, maxX, maxY };
}

function toCurvePrim(tp: TracePrim): CurvePrimitive {
  if (tp.kind === 'segment') return { kind: 'segment', p1: tp.p1, p2: tp.p2 };
  if (tp.kind === 'circle') return { kind: 'circle', center: tp.center, radius: tp.radius };
  return {
    kind: 'arc',
    center: tp.center,
    radius: tp.radius,
    startAngle: tp.startAngle,
    endAngle: tp.endAngle,
    clockwise: false,
  };
}

function distToTracePrim(p: Point2D, tp: TracePrim): number {
  if (tp.kind === 'segment') return distPointToSegment(p, tp.p1, tp.p2);
  if (tp.kind === 'circle') return Math.abs(dist(p, tp.center) - tp.radius);
  const ang = angleBetweenPoints(tp.center, p);
  const angTol = Math.min(1e-5, Math.max(1e-10, 1e-5 / Math.max(1, tp.radius)));
  if (isAngleOnArc(ang, tp.startAngle, tp.endAngle, false, angTol)) {
    return Math.abs(dist(p, tp.center) - tp.radius);
  }
  return Math.min(dist(p, tp.p1), dist(p, tp.p2));
}

function addSplitPoint(tp: TracePrim, splits: number[], p: Point2D, tol: number): void {
  if (tp.kind === 'segment') {
    const dx = tp.p2.x - tp.p1.x;
    const dy = tp.p2.y - tp.p1.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-16) return;
    const t = ((p.x - tp.p1.x) * dx + (p.y - tp.p1.y) * dy) / l2;
    const len = Math.sqrt(l2);
    const tTol = Math.min(1e-2, tol / len);
    if (t > tTol && t < 1 - tTol) splits.push(t);
    return;
  }
  if (tp.kind === 'arc') {
    const ang = normalizeAngle(angleBetweenPoints(tp.center, p));
    const da = arcSweepCCW(tp.startAngle, ang);
    const aTol = Math.min(1e-2, tol / Math.max(tp.radius, 1e-6));
    if (da > aTol && da < tp.sweep - aTol) splits.push(da);
    return;
  }
  // circle: normalized angle in [0, 2π)
  splits.push(normalizeAngle(angleBetweenPoints(tp.center, p)));
}

/**
 * Exact curved planar arrangement tracer for segments, circular arcs, and full circles.
 * Splits primitives at exact analytic intersections (spatial hash grid), preserves original endpoints
 * and true circular arc bulges, prunes dangling spurs, merges synthetic split vertices left behind by
 * pruned spurs, and traces all minimal CCW bounded faces (identifying the smallest face containing
 * `seedPoint` when provided, alongside all other bounded faces for island / selected-contour detection).
 */
export function traceEnclosedFaces(
  primitives: readonly CurvePrimitive[],
  seedPoint: Point2D | null,
  tol = 1e-3,
): TracedArrangementResult {
  const rawPrims: TracePrim[] = [];
  for (let sourceIdx = 0; sourceIdx < primitives.length; sourceIdx++) {
    const pr = primitives[sourceIdx];
    if (pr.kind === 'segment') {
      if (dist(pr.p1, pr.p2) > 1e-7) {
        rawPrims.push({
          kind: 'segment',
          sourceIdx,
          p1: pr.p1,
          p2: pr.p2,
          minX: Math.min(pr.p1.x, pr.p2.x),
          minY: Math.min(pr.p1.y, pr.p2.y),
          maxX: Math.max(pr.p1.x, pr.p2.x),
          maxY: Math.max(pr.p1.y, pr.p2.y),
        });
      }
    } else if (pr.kind === 'arc') {
      if (!(pr.radius > 1e-7) || !Number.isFinite(pr.radius)) continue;
      const startAngle = normalizeAngle(pr.clockwise ? pr.endAngle : pr.startAngle);
      const endAngle = normalizeAngle(pr.clockwise ? pr.startAngle : pr.endAngle);
      const sweep = arcSweepCCW(startAngle, endAngle);
      if (sweep < 1e-7) continue;
      if (sweep >= TWO_PI - 1e-6) {
        rawPrims.push({
          kind: 'circle',
          sourceIdx,
          center: pr.center,
          radius: pr.radius,
          minX: pr.center.x - pr.radius,
          minY: pr.center.y - pr.radius,
          maxX: pr.center.x + pr.radius,
          maxY: pr.center.y + pr.radius,
        });
      } else {
        const p1 = polarPoint(pr.center, pr.radius, startAngle);
        const p2 = polarPoint(pr.center, pr.radius, endAngle);
        const bb = arcExactBBox(pr.center, pr.radius, startAngle, endAngle, p1, p2);
        rawPrims.push({ kind: 'arc', sourceIdx, center: pr.center, radius: pr.radius, startAngle, endAngle, sweep, p1, p2, ...bb });
      }
    } else if (pr.kind === 'circle') {
      if (!(pr.radius > 1e-7) || !Number.isFinite(pr.radius)) continue;
      rawPrims.push({
        kind: 'circle',
        sourceIdx,
        center: pr.center,
        radius: pr.radius,
        minX: pr.center.x - pr.radius,
        minY: pr.center.y - pr.radius,
        maxX: pr.center.x + pr.radius,
        maxY: pr.center.y + pr.radius,
      });
    }
  }
  if (rawPrims.length === 0) return { outer: null, faces: [] };

  // For massive drawings, focus on the 4,000 primitives nearest to seedPoint (arcs & circles count as 1 each!).
  const MAX_TRACE_PRIMS = 4000;
  let prims: TracePrim[] = rawPrims;
  if (seedPoint !== null && rawPrims.length > MAX_TRACE_PRIMS) {
    const ranked = rawPrims.map((p, idx) => {
      const dx = seedPoint.x < p.minX ? p.minX - seedPoint.x : seedPoint.x > p.maxX ? seedPoint.x - p.maxX : 0;
      const dy = seedPoint.y < p.minY ? p.minY - seedPoint.y : seedPoint.y > p.maxY ? seedPoint.y - p.maxY : 0;
      return { idx, d2: dx * dx + dy * dy };
    });
    ranked.sort((a, b) => a.d2 - b.d2);
    prims = new Array<TracePrim>(MAX_TRACE_PRIMS);
    for (let i = 0; i < MAX_TRACE_PRIMS; i++) prims[i] = rawPrims[ranked[i].idx];
  }

  // 1. Spatial hash grid for near-O(N) pairwise exact analytic intersections
  const n = prims.length;
  const splitParams: number[][] = prims.map((p) =>
    p.kind === 'segment' ? [0, 1] : p.kind === 'arc' ? [0, p.sweep] : [],
  );
  const curvePrims: CurvePrimitive[] = prims.map(toCurvePrim);
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;
  let spanSum = 0;
  for (let i = 0; i < n; i++) {
    const p = prims[i];
    if (p.minX < gMinX) gMinX = p.minX;
    if (p.maxX > gMaxX) gMaxX = p.maxX;
    if (p.minY < gMinY) gMinY = p.minY;
    if (p.maxY > gMaxY) gMaxY = p.maxY;
    spanSum += Math.hypot(p.maxX - p.minX, p.maxY - p.minY);
  }
  const avgSpan = spanSum / n;
  const globalSpan = Math.max(gMaxX - gMinX, gMaxY - gMinY);
  const cellSize = Math.max(tol * 20, avgSpan * 1.5, globalSpan / 64, 1e-3);
  const invCell = 1 / cellSize;
  const pad = Math.max(tol * 2, 1e-4);

  const grid = new Map<string, number[]>();
  const primCells: string[][] = new Array(n);
  const oversized: number[] = [];
  const MAX_CELLS_PER_PRIM = 256;

  for (let i = 0; i < n; i++) {
    const p = prims[i];
    const cx0 = Math.floor((p.minX - pad) * invCell);
    const cx1 = Math.floor((p.maxX + pad) * invCell);
    const cy0 = Math.floor((p.minY - pad) * invCell);
    const cy1 = Math.floor((p.maxY + pad) * invCell);
    const cellCount = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
    if (cellCount > MAX_CELLS_PER_PRIM) {
      oversized.push(i);
      primCells[i] = [];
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
    primCells[i] = keys;
  }

  const testPair = (i: number, j: number) => {
    const a = prims[i];
    const b = prims[j];
    if (a.maxX + pad < b.minX || b.maxX + pad < a.minX || a.maxY + pad < b.minY || b.maxY + pad < a.minY) {
      return;
    }
    const hits = intersectPrimitives(curvePrims[i], curvePrims[j]);
    for (let hi = 0; hi < hits.length; hi++) {
      const h = hits[hi];
      addSplitPoint(a, splitParams[i], h, tol);
      addSplitPoint(b, splitParams[j], h, tol);
    }
    // Also check endpoints touching/lying on the other primitive (T-junctions, collinear/concentric overlaps).
    if (a.kind !== 'circle') {
      if (distToTracePrim(a.p1, b) <= tol) addSplitPoint(b, splitParams[j], a.p1, tol);
      if (distToTracePrim(a.p2, b) <= tol) addSplitPoint(b, splitParams[j], a.p2, tol);
    }
    if (b.kind !== 'circle') {
      if (distToTracePrim(b.p1, a) <= tol) addSplitPoint(a, splitParams[i], b.p1, tol);
      if (distToTracePrim(b.p2, a) <= tol) addSplitPoint(a, splitParams[i], b.p2, tol);
    }
  };

  const seenStamp = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const keys = primCells[i];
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
  for (let oi = 0; oi < oversized.length; oi++) {
    const i = oversized[oi];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      if (primCells[j].length === 0 && j < i) continue;
      testPair(i, j);
    }
  }

  // 2. Build welded vertex table (preserving original endpoint coordinates!) & curved undirected edge list
  const vertices: Point2D[] = [];
  const isOriginalVert: boolean[] = [];
  const weldTol = tol * 2;
  const weldCell = Math.max(weldTol * 2, 1e-6);
  const invWeldCell = 1 / weldCell;
  const vertGrid = new Map<string, number[]>();

  const getVertIdx = (p: Point2D, isOriginal: boolean): number => {
    const cx = Math.floor(p.x * invWeldCell);
    const cy = Math.floor(p.y * invWeldCell);
    let bestIdx = -1;
    let bestD = weldTol;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = vertGrid.get(`${cx + dx},${cy + dy}`);
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const idx = bucket[bi];
          const d = dist(vertices[idx], p);
          if (d <= bestD) {
            bestD = d;
            bestIdx = idx;
          }
        }
      }
    }
    if (bestIdx >= 0) {
      // Upgrade synthetic intersection vertex coordinates to exact original endpoint if one welds in.
      if (isOriginal && !isOriginalVert[bestIdx]) {
        vertices[bestIdx] = { x: p.x, y: p.y };
        isOriginalVert[bestIdx] = true;
      }
      return bestIdx;
    }
    const idx = vertices.length;
    vertices.push({ x: p.x, y: p.y });
    isOriginalVert.push(isOriginal);
    const homeKey = `${cx},${cy}`;
    let home = vertGrid.get(homeKey);
    if (!home) {
      home = [];
      vertGrid.set(homeKey, home);
    }
    home.push(idx);
    return idx;
  };

  interface CurvedEdge {
    u: number;
    v: number;
    /** Signed bulge from u -> v (0 for straight, > 0 CCW, < 0 CW) */
    bulge: number;
    /** Radius when arc (> 0), 0 when straight */
    radius: number;
    /** Center when arc */
    center?: Point2D;
    /** Midpoint on the curve for parallel-edge deduplication */
    mid: Point2D;
    /** Source primitive index (for merging synthetic split vertices after spur pruning) */
    primIdx: number;
    /** Additional primitive indices deduplicated onto this same edge (e.g. duplicate overlapping arcs). */
    dupPrimIndices?: number[];
  }

  const edges: CurvedEdge[] = [];
  const edgeBuckets = new Map<string, number[]>();
  const dedupMidTol = Math.max(weldTol * 2, 1e-4);

  const addCurvedEdge = (
    p1: Point2D,
    orig1: boolean,
    p2: Point2D,
    orig2: boolean,
    bulge: number,
    radius: number,
    center: Point2D | undefined,
    mid: Point2D,
    primIdx: number,
  ) => {
    const u = getVertIdx(p1, orig1);
    const v = getVertIdx(p2, orig2);
    if (u === v) return;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    let bucket = edgeBuckets.get(key);
    if (bucket) {
      for (let bi = 0; bi < bucket.length; bi++) {
        const existing = edges[bucket[bi]];
        if (dist(existing.mid, mid) <= dedupMidTol) {
          if (primIdx !== existing.primIdx) {
            if (!existing.dupPrimIndices) existing.dupPrimIndices = [primIdx];
            else if (!existing.dupPrimIndices.includes(primIdx)) existing.dupPrimIndices.push(primIdx);
          }
          return;
        }
      }
    } else {
      bucket = [];
      edgeBuckets.set(key, bucket);
    }
    bucket.push(edges.length);
    edges.push({ u, v, bulge, radius, center, mid, primIdx });
  };

  for (let i = 0; i < n; i++) {
    const p = prims[i];
    if (p.kind === 'segment') {
      const ts = splitParams[i].sort((a, b) => a - b);
      const len = dist(p.p1, p.p2);
      const minDt = Math.min(1e-4, weldTol / Math.max(len, 1e-6));
      for (let k = 0; k < ts.length - 1; k++) {
        if (ts[k + 1] - ts[k] <= minDt * 0.5) continue;
        const orig1 = ts[k] === 0;
        const orig2 = ts[k + 1] === 1;
        const pt1 = orig1 ? p.p1 : { x: p.p1.x + (p.p2.x - p.p1.x) * ts[k], y: p.p1.y + (p.p2.y - p.p1.y) * ts[k] };
        const pt2 = orig2 ? p.p2 : { x: p.p1.x + (p.p2.x - p.p1.x) * ts[k + 1], y: p.p1.y + (p.p2.y - p.p1.y) * ts[k + 1] };
        if (eqPt(pt1, pt2, 1e-7)) continue;
        const mid = { x: (pt1.x + pt2.x) * 0.5, y: (pt1.y + pt2.y) * 0.5 };
        addCurvedEdge(pt1, orig1, pt2, orig2, 0, 0, undefined, mid, i);
      }
    } else if (p.kind === 'arc') {
      const das = splitParams[i].sort((a, b) => a - b);
      const minDa = Math.min(1e-4, weldTol / Math.max(p.radius, 1e-6));
      const cleanDas: number[] = [0];
      for (let k = 1; k < das.length; k++) {
        if (das[k] - cleanDas[cleanDas.length - 1] > minDa * 0.5) cleanDas.push(das[k]);
      }
      if (cleanDas[cleanDas.length - 1] < p.sweep) cleanDas[cleanDas.length - 1] = p.sweep;
      for (let k = 0; k < cleanDas.length - 1; k++) {
        const da1 = cleanDas[k];
        const da2 = cleanDas[k + 1];
        const sw = da2 - da1;
        if (sw <= 1e-6) continue;
        const orig1 = da1 === 0;
        const orig2 = da2 === p.sweep;
        const emitArcSpan = (s1: number, o1: boolean, s2: number, o2: boolean) => {
          const span = s2 - s1;
          const pt1 = o1 ? p.p1 : polarPoint(p.center, p.radius, p.startAngle + s1);
          const pt2 = o2 ? p.p2 : polarPoint(p.center, p.radius, p.startAngle + s2);
          const mid = polarPoint(p.center, p.radius, p.startAngle + (s1 + s2) * 0.5);
          addCurvedEdge(pt1, o1, pt2, o2, Math.tan(span * 0.25), p.radius, p.center, mid, i);
        };
        if (sw > TWO_PI - 1e-3) {
          const midDa = (da1 + da2) * 0.5;
          emitArcSpan(da1, orig1, midDa, false);
          emitArcSpan(midDa, false, da2, orig2);
        } else {
          emitArcSpan(da1, orig1, da2, orig2);
        }
      }
    } else {
      // circle
      const rawAngles = splitParams[i].sort((a, b) => a - b);
      const minDa = Math.min(1e-4, weldTol / Math.max(p.radius, 1e-6));
      const angles: number[] = [];
      for (let k = 0; k < rawAngles.length; k++) {
        const a = rawAngles[k];
        if (angles.length === 0 || a - angles[angles.length - 1] > minDa) {
          angles.push(a);
        }
      }
      if (angles.length > 1 && TWO_PI - angles[angles.length - 1] + angles[0] <= minDa) {
        angles.pop();
      }
      let finalAngles: number[];
      if (angles.length === 0) {
        finalAngles = [0, Math.PI];
      } else if (angles.length === 1) {
        finalAngles = [angles[0], normalizeAngle(angles[0] + Math.PI)];
      } else {
        finalAngles = angles;
      }
      const m = finalAngles.length;
      for (let k = 0; k < m; k++) {
        const a1 = finalAngles[k];
        const a2 = finalAngles[(k + 1) % m];
        const sw = arcSweepCCW(a1, a2);
        if (sw <= 1e-6) continue;
        const emitCircleArc = (ang1: number, ang2: number, span: number) => {
          const pt1 = polarPoint(p.center, p.radius, ang1);
          const pt2 = polarPoint(p.center, p.radius, ang2);
          const mid = polarPoint(p.center, p.radius, ang1 + span * 0.5);
          addCurvedEdge(pt1, false, pt2, false, Math.tan(span * 0.25), p.radius, p.center, mid, i);
        };
        if (sw > TWO_PI - 1e-3) {
          const aMid = normalizeAngle(a1 + sw * 0.5);
          emitCircleArc(a1, aMid, sw * 0.5);
          emitCircleArc(aMid, a2, sw * 0.5);
        } else {
          emitCircleArc(a1, a2, sw);
        }
      }
    }
  }

  if (edges.length < 2) return { outer: null, faces: [] };

  // 3. Prune dangling degree-1 vertices in O(V + E) time via queue peeling
  const numVerts = vertices.length;
  const deg = new Int32Array(numVerts);
  const vertEdges: number[][] = Array.from({ length: numVerts }, () => []);
  const edgeAlive = new Uint8Array(edges.length).fill(1);
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    deg[e.u]++;
    deg[e.v]++;
    vertEdges[e.u].push(ei);
    vertEdges[e.v].push(ei);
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
      const e = edges[ei];
      const other = e.u === u ? e.v : e.u;
      deg[u]--;
      deg[other]--;
      if (deg[other] === 1) pruneQueue.push(other);
    }
  }

  // 4. Merge synthetic degree-2 split vertices left behind by pruned spurs on the same source primitive
  //    (Never collapses a 2-vertex circle into a self-loop, and never removes original endpoints!)
  for (let w = 0; w < numVerts; w++) {
    if (isOriginalVert[w] || deg[w] !== 2) continue;
    const alive: number[] = [];
    for (const ei of vertEdges[w]) if (edgeAlive[ei]) alive.push(ei);
    if (alive.length !== 2) continue;
    const ei1 = alive[0];
    const ei2 = alive[1];
    const e1 = edges[ei1];
    const e2 = edges[ei2];
    if (e1.primIdx !== e2.primIdx) continue;

    // Orient e1 as a -> w and e2 as w -> b
    const a = e1.u === w ? e1.v : e1.u;
    const b1 = e1.u === w ? -e1.bulge : e1.bulge;
    const b = e2.u === w ? e2.v : e2.u;
    const b2 = e2.u === w ? e2.bulge : -e2.bulge;
    if (a === b) continue; // Keep 2-vertex circles intact!

    let mergedBulge = 0;
    let mergedMid: Point2D;
    if (Math.abs(b1) < 1e-9 && Math.abs(b2) < 1e-9) {
      mergedBulge = 0;
      mergedMid = { x: (vertices[a].x + vertices[b].x) * 0.5, y: (vertices[a].y + vertices[b].y) * 0.5 };
    } else if (e1.center && e1.radius > 0 && Math.sign(b1) === Math.sign(b2) && b1 !== 0) {
      const sw1 = 4 * Math.atan(Math.abs(b1));
      const sw2 = 4 * Math.atan(Math.abs(b2));
      const totalSw = sw1 + sw2;
      if (totalSw >= TWO_PI - 1e-3) continue;
      mergedBulge = Math.sign(b1) * Math.tan(totalSw * 0.25);
      const angA = angleBetweenPoints(e1.center, vertices[a]);
      mergedMid = polarPoint(e1.center, e1.radius, angA + Math.sign(b1) * totalSw * 0.5);
    } else {
      continue;
    }

    // Replace ei1 & ei2 with a single merged edge in edges[ei1]
    edgeAlive[ei2] = 0;
    const mergedDups = e1.dupPrimIndices || e2.dupPrimIndices
      ? Array.from(new Set([...(e1.dupPrimIndices ?? []), ...(e2.dupPrimIndices ?? [])]))
      : undefined;
    edges[ei1] = {
      u: a,
      v: b,
      bulge: mergedBulge,
      radius: e1.radius,
      center: e1.center,
      mid: mergedMid,
      primIdx: e1.primIdx,
      ...(mergedDups ? { dupPrimIndices: mergedDups } : {}),
    };
    // Update vertex incidence list of b so it points to ei1 instead of ei2
    const incB = vertEdges[b];
    const pos = incB.indexOf(ei2);
    if (pos >= 0) incB[pos] = ei1;
    else incB.push(ei1);
    deg[w] = 0;
  }

  const activeEdges: CurvedEdge[] = [];
  for (let ei = 0; ei < edges.length; ei++) {
    if (edgeAlive[ei]) activeEdges.push(edges[ei]);
  }
  if (activeEdges.length < 2) return { outer: null, faces: [] };

  // 5. Build directed curved half-edges with exact outgoing tangent & signed curvature tie-breaking
  interface HalfEdge {
    id: number;
    from: number;
    to: number;
    bulge: number;
    tangent: number;
    kappa: number;
    twin: number;
    primIdx: number;
    dupPrimIndices?: number[];
    visited: boolean;
  }

  const halfEdges: HalfEdge[] = [];
  const adj: number[][] = Array.from({ length: numVerts }, () => []);

  const outgoingTangent = (from: Point2D, to: Point2D, bulge: number): number => {
    const chordAng = angleBetweenPoints(from, to);
    let t = normalizeAngle(Math.abs(bulge) < 1e-9 ? chordAng : chordAng - 2 * Math.atan(bulge));
    if (t >= TWO_PI - 1e-6) t = 0;
    return t;
  };

  for (const e of activeEdges) {
    const id1 = halfEdges.length;
    const id2 = id1 + 1;
    const k1 = e.radius > EPS && Math.abs(e.bulge) >= 1e-9 ? (e.bulge > 0 ? 1 / e.radius : -1 / e.radius) : 0;
    halfEdges.push({
      id: id1,
      from: e.u,
      to: e.v,
      bulge: e.bulge,
      tangent: outgoingTangent(vertices[e.u], vertices[e.v], e.bulge),
      kappa: k1,
      twin: id2,
      primIdx: e.primIdx,
      dupPrimIndices: e.dupPrimIndices,
      visited: false,
    });
    halfEdges.push({
      id: id2,
      from: e.v,
      to: e.u,
      bulge: -e.bulge,
      tangent: outgoingTangent(vertices[e.v], vertices[e.u], -e.bulge),
      kappa: -k1,
      twin: id1,
      primIdx: e.primIdx,
      dupPrimIndices: e.dupPrimIndices,
      visited: false,
    });
    adj[e.u].push(id1);
    adj[e.v].push(id2);
  }

  for (const list of adj) {
    list.sort((a, b) => {
      const ha = halfEdges[a];
      const hb = halfEdges[b];
      const da = ha.tangent - hb.tangent;
      if (Math.abs(da) > 1e-6) return da;
      return ha.kappa - hb.kappa;
    });
  }

  // Next half-edge turning LEFT-most (yields minimal CCW bounded faces!)
  const nextHalfEdge = (he: HalfEdge): number => {
    const list = adj[he.to];
    const idx = list.indexOf(he.twin);
    return list[(idx - 1 + list.length) % list.length];
  };

  let bestOuter: TracedFace | null = null;
  let bestArea = Infinity;
  const faces: TracedFace[] = [];

  for (const startHe of halfEdges) {
    if (startHe.visited) continue;
    const faceVerts: PolylineVertex[] = [];
    const facePrims = new Set<number>();
    let cur: HalfEdge = startHe;
    let guard = 0;
    let closedOk = false;

    while (guard++ < halfEdges.length + 2) {
      if (cur.visited) break;
      cur.visited = true;
      const p = vertices[cur.from];
      faceVerts.push(Math.abs(cur.bulge) > 1e-9 ? { x: p.x, y: p.y, bulge: cur.bulge } : { x: p.x, y: p.y });
      facePrims.add(prims[cur.primIdx].sourceIdx);
      if (cur.dupPrimIndices) {
        for (let di = 0; di < cur.dupPrimIndices.length; di++) {
          facePrims.add(prims[cur.dupPrimIndices[di]].sourceIdx);
        }
      }
      const nxtId = nextHalfEdge(cur);
      if (nxtId === startHe.id) {
        closedOk = true;
        break;
      }
      cur = halfEdges[nxtId];
    }

    if (!closedOk || faceVerts.length < 2) continue;
    if (faceVerts.length === 2 && !faceVerts.some((v) => v.bulge && Math.abs(v.bulge) > 1e-9)) continue;
    const signedA = polylineSignedArea(faceVerts, true);
    if (signedA <= 1e-6) continue;
    const face: TracedFace = {
      vertices: faceVerts,
      area: signedA,
      bbox: bulgePolylineBBox(faceVerts),
      primIndices: Array.from(facePrims),
    };
    if (seedPoint !== null && pointInBulgePolyline(seedPoint, faceVerts)) {
      if (signedA < bestArea) {
        bestArea = signedA;
        bestOuter = face;
      }
    } else {
      faces.push(face);
    }
  }

  return { outer: bestOuter, faces };
}

/**
 * Exact curved planar arrangement tracer returning only the minimal CCW bounded face containing `seedPoint`.
 */
export function traceEnclosedPolyline(
  primitives: readonly CurvePrimitive[],
  seedPoint: Point2D,
  tol = 1e-3,
): PolylineVertex[] | null {
  return traceEnclosedFaces(primitives, seedPoint, tol).outer?.vertices ?? null;
}
