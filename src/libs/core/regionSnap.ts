import {
  angleBetweenPoints,
  arcMidpoint,
  arcSweepCCW,
  BBox,
  bboxFromArc,
  CurvePrimitive,
  EPS,
  isAngleOnArc,
  matApply,
  Matrix2D,
  mirrorPoint,
  normalizeAngle,
  Point2D,
  polarPoint,
  rotatePoint,
  scalePoint,
  TWO_PI,
} from '@geom/index';
import type {
  RegionArcSpan,
  RegionCircleSpan,
  RegionCurveSpan,
  RegionEllipseSpan,
  RegionEntity,
  RegionSmoothSpan,
} from './types';

export interface RegionCorner {
  x: number;
  y: number;
  loopIndex: number;
  vertexIndex: number;
}

export type CompiledRegionCurve =
  | {
      kind: 'circle';
      curveIndex: number;
      loopIndex: number;
      center: Point2D;
      radius: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'arc';
      curveIndex: number;
      loopIndex: number;
      startVertex: number;
      edgeCount: number;
      center: Point2D;
      radius: number;
      startAngle: number;
      endAngle: number;
      clockwise: boolean;
      mid: Point2D;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'ellipse';
      curveIndex: number;
      loopIndex: number;
      startVertex?: number;
      edgeCount?: number;
      center: Point2D;
      rx: number;
      ry: number;
      rotation: number;
      startAngle?: number;
      endAngle?: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    };

/**
 * Precomputed zero-allocation OSNAP representation of a `RegionEntity`.
 *
 * `straightEdges` and `smoothEdges` pack 8 floats per segment:
 * `[ax, ay, bx, by, minX, minY, maxX, maxY]`, enabling scalar AABB rejection
 * and zero-allocation projection inside the mousemove OSNAP hot loop.
 */
export interface CompiledRegionSnap {
  loopsRef: RegionEntity['loops'];
  loopsLen: number;
  firstLoopLen: number;
  firstX: number;
  firstY: number;
  lastLoopLen: number;
  lastX: number;
  lastY: number;
  curvesRef: RegionEntity['curves'];
  curvesLen: number;

  /** True corner vertices (never interior tessellation vertices of arcs/circles/splines). */
  corners: RegionCorner[];
  /** Packed straight edges: 8 floats per edge [ax, ay, bx, by, minX, minY, maxX, maxY]. */
  straightEdges: Float64Array;
  /** Packed untagged/spline smooth edges: 8 floats per edge [ax, ay, bx, by, minX, minY, maxX, maxY]. */
  smoothEdges: Float64Array;
  /** Validated exact circular/arc/elliptical spans from `entity.curves` (never guessed). */
  curves: CompiledRegionCurve[];
  /** Overall finite bounding box of the region. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  hasValidBounds: boolean;
  /** True when at least one exact circle/arc/ellipse curve exists. */
  hasCurvedCenter: boolean;
}

const regionSnapCache = new WeakMap<RegionEntity, CompiledRegionSnap>();

/** Max turning angle (~14.3°) for untagged smooth-run corner suppression (keeps 24-gons as corners, suppresses 32+ sampled curves). */
const SMOOTH_TURN_MAX_RAD = 0.25;
const SMOOTH_TURN_MIN_RAD = 5e-4;
const SMOOTH_MIN_RUN = 6;

function finitePt(p: Point2D | undefined): p is Point2D {
  return Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y));
}

function unitCircleImageEllipse2D(
  a: number,
  b: number,
  c: number,
  d: number,
): { rx: number; ry: number; rotation: number } {
  const E = a * a + c * c;
  const F = a * b + c * d;
  const H = b * b + d * d;
  const tr = E + H;
  const disc = Math.hypot(E - H, 2 * F);
  const lam1 = Math.max(0, (tr + disc) * 0.5);
  const lam2 = Math.max(0, (tr - disc) * 0.5);
  const rotation =
    Math.abs(F) < 1e-12 && E >= H
      ? 0
      : Math.abs(F) < 1e-12
        ? Math.PI * 0.5
        : normalizeAngle(0.5 * Math.atan2(2 * F, E - H));
  return {
    rx: Math.max(1e-6, Math.sqrt(lam1)),
    ry: Math.max(1e-6, Math.sqrt(lam2)),
    rotation,
  };
}

function ellipseParamAngle2D(
  pt: Point2D,
  center: Point2D,
  rx: number,
  ry: number,
  rotation: number,
): number {
  const dx = pt.x - center.x;
  const dy = pt.y - center.y;
  const cos = Math.cos(-rotation);
  const sin = Math.sin(-rotation);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  return normalizeAngle(Math.atan2(ly / Math.max(ry, 1e-9), lx / Math.max(rx, 1e-9)));
}

function ellipseExtents(center: Point2D, rx: number, ry: number, rotation: number): BBox {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const ex = Math.hypot(rx * cos, ry * sin);
  const ey = Math.hypot(rx * sin, ry * cos);
  return { minX: center.x - ex, minY: center.y - ey, maxX: center.x + ex, maxY: center.y + ey };
}

function circleSpanFitsLoop(loop: readonly Point2D[], center: Point2D, radius: number, start: number, count: number): boolean {
  if (!finitePt(center) || !Number.isFinite(radius) || radius <= EPS) return false;
  const n = loop.length;
  const tol = Math.max(1e-3, radius * 1.5e-2);
  const i0 = ((start % n) + n) % n;
  const iMid = (i0 + Math.max(1, count >> 1)) % n;
  const iEnd = (i0 + count) % n;
  for (const idx of [i0, iMid, iEnd]) {
    const p = loop[idx];
    if (!finitePt(p)) return false;
    const err = Math.abs(Math.hypot(p.x - center.x, p.y - center.y) - radius);
    if (err > tol) return false;
  }
  return true;
}

function ellipseSpanFitsLoop(
  loop: readonly Point2D[],
  center: Point2D,
  rx: number,
  ry: number,
  rotation: number,
  start: number,
  count: number,
): boolean {
  if (!finitePt(center) || !Number.isFinite(rx) || !Number.isFinite(ry) || rx <= EPS || ry <= EPS || !Number.isFinite(rotation)) {
    return false;
  }
  const n = loop.length;
  const cos = Math.cos(-rotation);
  const sin = Math.sin(-rotation);
  const i0 = ((start % n) + n) % n;
  const iMid = (i0 + Math.max(1, count >> 1)) % n;
  const iEnd = (i0 + count) % n;
  for (const idx of [i0, iMid, iEnd]) {
    const p = loop[idx];
    if (!finitePt(p)) return false;
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    const lx = (dx * cos - dy * sin) / rx;
    const ly = (dx * sin + dy * cos) / ry;
    const err = Math.abs(Math.hypot(lx, ly) - 1);
    if (err > 0.03) return false;
  }
  return true;
}

function buildCompiledRegionSnap(entity: RegionEntity): CompiledRegionSnap {
  const loops = entity.loops;
  const loopsLen = loops.length;
  const firstLoop = loopsLen > 0 ? loops[0] : undefined;
  const lastLoop = loopsLen > 0 ? loops[loopsLen - 1] : undefined;
  const firstLoopLen = firstLoop ? firstLoop.length : 0;
  const lastLoopLen = lastLoop ? lastLoop.length : 0;
  const firstX = firstLoopLen > 0 ? firstLoop![0].x : 0;
  const firstY = firstLoopLen > 0 ? firstLoop![0].y : 0;
  const lastX = lastLoopLen > 0 ? lastLoop![lastLoopLen - 1].x : 0;
  const lastY = lastLoopLen > 0 ? lastLoop![lastLoopLen - 1].y : 0;

  // Per-loop edge flags: 0 = uncovered straight, 1 = covered by exact curve, 2 = smooth (spline / untagged tessellation)
  const edgeFlags: Uint8Array[] = loops.map((l) => new Uint8Array(l.length));
  // Per-loop vertex flags: 1 = interior vertex of a curve/smooth span (never an Endpoint corner)
  const interiorVerts: Uint8Array[] = loops.map((l) => new Uint8Array(l.length));

  const compiledCurves: CompiledRegionCurve[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expandPt = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  const expandBox = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  };

  for (let li = 0; li < loopsLen; li++) {
    const loop = loops[li];
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i];
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) expandPt(p.x, p.y);
    }
  }

  const rawCurves = entity.curves;
  if (rawCurves && rawCurves.length > 0) {
    for (let ci = 0; ci < rawCurves.length; ci++) {
      const span = rawCurves[ci];
      const li = span.loopIndex;
      if (!Number.isInteger(li) || li < 0 || li >= loopsLen) continue;
      const loop = loops[li];
      const n = loop.length;
      if (n < 3) continue;
      const eFlags = edgeFlags[li];
      const vFlags = interiorVerts[li];

      if (span.kind === 'circle') {
        if (!circleSpanFitsLoop(loop, span.center, span.radius, 0, n)) continue;
        eFlags.fill(1);
        vFlags.fill(1);
        const cx = span.center.x;
        const cy = span.center.y;
        const r = span.radius;
        expandBox(cx - r, cy - r, cx + r, cy + r);
        compiledCurves.push({
          kind: 'circle',
          curveIndex: ci,
          loopIndex: li,
          center: span.center,
          radius: r,
          minX: cx - r,
          minY: cy - r,
          maxX: cx + r,
          maxY: cy + r,
        });
      } else if (span.kind === 'arc') {
        const sv = span.startVertex;
        const ec = span.edgeCount;
        if (!Number.isInteger(sv) || sv < 0 || sv >= n || !Number.isInteger(ec) || ec < 1 || ec >= n) continue;
        if (!Number.isFinite(span.startAngle) || !Number.isFinite(span.endAngle)) continue;
        if (!circleSpanFitsLoop(loop, span.center, span.radius, sv, ec)) continue;
        for (let k = 0; k < ec; k++) {
          eFlags[(sv + k) % n] = 1;
          if (k > 0) vFlags[(sv + k) % n] = 1;
        }
        const arcGeom = {
          center: span.center,
          radius: span.radius,
          startAngle: span.startAngle,
          endAngle: span.endAngle,
          clockwise: Boolean(span.clockwise),
        };
        const bb = bboxFromArc(arcGeom);
        expandBox(bb.minX, bb.minY, bb.maxX, bb.maxY);
        compiledCurves.push({
          kind: 'arc',
          curveIndex: ci,
          loopIndex: li,
          startVertex: sv,
          edgeCount: ec,
          center: span.center,
          radius: span.radius,
          startAngle: span.startAngle,
          endAngle: span.endAngle,
          clockwise: Boolean(span.clockwise),
          mid: arcMidpoint(arcGeom),
          minX: bb.minX,
          minY: bb.minY,
          maxX: bb.maxX,
          maxY: bb.maxY,
        });
      } else if (span.kind === 'ellipse') {
        const isPartial = span.startVertex !== undefined && span.edgeCount !== undefined;
        const sv = isPartial ? span.startVertex! : 0;
        const ec = isPartial ? span.edgeCount! : n;
        if (isPartial && (!Number.isInteger(sv) || sv < 0 || sv >= n || !Number.isInteger(ec) || ec < 1 || ec >= n)) {
          continue;
        }
        if (!ellipseSpanFitsLoop(loop, span.center, span.rx, span.ry, span.rotation, sv, ec)) continue;
        if (!isPartial) {
          eFlags.fill(2); // Keep ellipse loop segments in smoothEdges for exact nearest/perpendicular on rim
          vFlags.fill(1);
        } else {
          for (let k = 0; k < ec; k++) {
            eFlags[(sv + k) % n] = 2;
            if (k > 0) vFlags[(sv + k) % n] = 1;
          }
        }
        const bb = ellipseExtents(span.center, span.rx, span.ry, span.rotation);
        expandBox(bb.minX, bb.minY, bb.maxX, bb.maxY);
        compiledCurves.push({
          kind: 'ellipse',
          curveIndex: ci,
          loopIndex: li,
          ...(isPartial ? { startVertex: sv, edgeCount: ec } : {}),
          center: span.center,
          rx: span.rx,
          ry: span.ry,
          rotation: span.rotation,
          ...(span.startAngle !== undefined && span.endAngle !== undefined
            ? { startAngle: span.startAngle, endAngle: span.endAngle }
            : {}),
          minX: bb.minX,
          minY: bb.minY,
          maxX: bb.maxX,
          maxY: bb.maxY,
        });
      } else if (span.kind === 'smooth') {
        const isPartial = span.startVertex !== undefined && span.edgeCount !== undefined;
        if (!isPartial) {
          eFlags.fill(2);
          vFlags.fill(1);
        } else {
          const sv = span.startVertex!;
          const ec = span.edgeCount!;
          if (!Number.isInteger(sv) || sv < 0 || sv >= n || !Number.isInteger(ec) || ec < 1 || ec >= n) continue;
          for (let k = 0; k < ec; k++) {
            eFlags[(sv + k) % n] = 2;
            if (k > 0) vFlags[(sv + k) % n] = 1;
          }
        }
      }
    }
  }

  // Fallback for legacy / untagged polygon-only loops: detect long runs of uniform small-turn short chords
  // so OSNAP never spams Endpoint on every tessellation segment, WITHOUT ever guessing a center.
  for (let li = 0; li < loopsLen; li++) {
    const loop = loops[li];
    const n = loop.length;
    if (n < SMOOTH_MIN_RUN + 2) continue;
    const eFlags = edgeFlags[li];
    const vFlags = interiorVerts[li];

    // Skip loops already fully covered by explicit curve spans
    let uncoveredCount = 0;
    let perim = 0;
    const edgeLens = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      edgeLens[i] = l;
      perim += l;
      if (eFlags[i] === 0) uncoveredCount++;
    }
    if (uncoveredCount < SMOOTH_MIN_RUN || perim <= EPS) continue;
    const maxSmoothLen = perim / 16;

    // Sign of turn at each vertex: +1 (CCW small turn), -1 (CW small turn), 0 (sharp corner / collinear / covered)
    const smoothSign = new Int8Array(n);
    for (let i = 0; i < n; i++) {
      const prevEdge = (i - 1 + n) % n;
      if (eFlags[prevEdge] !== 0 || eFlags[i] !== 0) continue;
      const l1 = edgeLens[prevEdge];
      const l2 = edgeLens[i];
      if (l1 <= EPS || l2 <= EPS || l1 > maxSmoothLen || l2 > maxSmoothLen) continue;
      if (l1 > l2 * 2 || l2 > l1 * 2) continue;
      const pPrev = loop[prevEdge];
      const pCur = loop[i];
      const pNext = loop[(i + 1) % n];
      const dx1 = pCur.x - pPrev.x;
      const dy1 = pCur.y - pPrev.y;
      const dx2 = pNext.x - pCur.x;
      const dy2 = pNext.y - pCur.y;
      const ang = Math.atan2(dx1 * dy2 - dy1 * dx2, dx1 * dx2 + dy1 * dy2);
      const absAng = Math.abs(ang);
      if (absAng > SMOOTH_TURN_MIN_RAD && absAng < SMOOTH_TURN_MAX_RAD) {
        smoothSign[i] = ang > 0 ? 1 : -1;
      }
    }

    // Check if entire loop is one uniform smooth closed curve (e.g. legacy 256-seg circle)
    const firstSign = smoothSign[0];
    if (firstSign !== 0 && n >= 24 && smoothSign.every((s) => s === firstSign)) {
      eFlags.fill(2);
      vFlags.fill(1);
      continue;
    }

    // Otherwise scan maximal runs starting from a non-matching boundary
    let startAt = -1;
    for (let i = 0; i < n; i++) {
      if (smoothSign[i] === 0 || smoothSign[i] !== smoothSign[(i - 1 + n) % n]) {
        startAt = i;
        break;
      }
    }
    if (startAt < 0) continue;

    let walked = 0;
    while (walked < n) {
      const idx = (startAt + walked) % n;
      const sign = smoothSign[idx];
      if (sign === 0) {
        walked++;
        continue;
      }
      let runLen = 1;
      while (walked + runLen < n && smoothSign[(startAt + walked + runLen) % n] === sign) {
        runLen++;
      }
      if (runLen >= SMOOTH_MIN_RUN) {
        // Vertices idx .. idx + runLen - 1 are smooth interior vertices; their edges become smoothEdges
        for (let k = 0; k < runLen; k++) {
          const vi = (idx + k) % n;
          vFlags[vi] = 1;
          eFlags[(vi - 1 + n) % n] = 2;
          eFlags[vi] = 2;
        }
      }
      walked += runLen;
    }
  }

  // Pack straightEdges, smoothEdges, and true corners
  let straightCount = 0;
  let smoothCount = 0;
  const corners: RegionCorner[] = [];

  for (let li = 0; li < loopsLen; li++) {
    const loop = loops[li];
    const n = loop.length;
    if (n < 3) continue;
    const eFlags = edgeFlags[li];
    const vFlags = interiorVerts[li];
    for (let i = 0; i < n; i++) {
      if (vFlags[i] === 0) {
        const p = loop[i];
        if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
          corners.push({ x: p.x, y: p.y, loopIndex: li, vertexIndex: i });
        }
      }
      if (eFlags[i] === 0) straightCount++;
      else if (eFlags[i] === 2) smoothCount++;
    }
  }

  const straightEdges = new Float64Array(straightCount * 8);
  const smoothEdges = new Float64Array(smoothCount * 8);
  let si = 0;
  let smi = 0;

  for (let li = 0; li < loopsLen; li++) {
    const loop = loops[li];
    const n = loop.length;
    if (n < 3) continue;
    const eFlags = edgeFlags[li];
    for (let i = 0; i < n; i++) {
      const f = eFlags[i];
      if (f === 1) continue; // Handled analytically by `compiledCurves`
      const a = loop[i];
      const b = loop[(i + 1) % n];
      const ax = a.x;
      const ay = a.y;
      const bx = b.x;
      const by = b.y;
      const x0 = ax < bx ? ax : bx;
      const y0 = ay < by ? ay : by;
      const x1 = ax > bx ? ax : bx;
      const y1 = ay > by ? ay : by;
      if (f === 0) {
        straightEdges[si] = ax;
        straightEdges[si + 1] = ay;
        straightEdges[si + 2] = bx;
        straightEdges[si + 3] = by;
        straightEdges[si + 4] = x0;
        straightEdges[si + 5] = y0;
        straightEdges[si + 6] = x1;
        straightEdges[si + 7] = y1;
        si += 8;
      } else {
        smoothEdges[smi] = ax;
        smoothEdges[smi + 1] = ay;
        smoothEdges[smi + 2] = bx;
        smoothEdges[smi + 3] = by;
        smoothEdges[smi + 4] = x0;
        smoothEdges[smi + 5] = y0;
        smoothEdges[smi + 6] = x1;
        smoothEdges[smi + 7] = y1;
        smi += 8;
      }
    }
  }

  return {
    loopsRef: loops,
    loopsLen,
    firstLoopLen,
    firstX,
    firstY,
    lastLoopLen,
    lastX,
    lastY,
    curvesRef: rawCurves,
    curvesLen: rawCurves ? rawCurves.length : 0,
    corners,
    straightEdges,
    smoothEdges,
    curves: compiledCurves,
    minX,
    minY,
    maxX,
    maxY,
    hasValidBounds: minX <= maxX && minY <= maxY,
    hasCurvedCenter: compiledCurves.length > 0,
  };
}

export function findRegionCorner(
  snap: CompiledRegionSnap,
  loopIndex: number,
  vertexIndex: number,
): RegionCorner | undefined {
  const corners = snap.corners;
  let lo = 0;
  let hi = corners.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const c = corners[mid];
    if (c.loopIndex === loopIndex && c.vertexIndex === vertexIndex) return c;
    if (c.loopIndex < loopIndex || (c.loopIndex === loopIndex && c.vertexIndex < vertexIndex)) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return undefined;
}

export function findRegionCurve(
  snap: CompiledRegionSnap,
  curveIndex: number,
): CompiledRegionCurve | undefined {
  const curves = snap.curves;
  if (curveIndex >= 0 && curveIndex < curves.length && curves[curveIndex].curveIndex === curveIndex) {
    return curves[curveIndex];
  }
  let lo = 0;
  let hi = curves.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const ci = curves[mid].curveIndex;
    if (ci === curveIndex) return curves[mid];
    if (ci < curveIndex) lo = mid + 1;
    else hi = mid - 1;
  }
  return undefined;
}

export function getCachedRegionSnapData(entity: RegionEntity): CompiledRegionSnap {
  const loops = entity.loops;
  const loopsLen = loops.length;
  const firstLoop = loopsLen > 0 ? loops[0] : undefined;
  const lastLoop = loopsLen > 0 ? loops[loopsLen - 1] : undefined;
  const firstLoopLen = firstLoop ? firstLoop.length : 0;
  const lastLoopLen = lastLoop ? lastLoop.length : 0;
  const firstX = firstLoopLen > 0 ? firstLoop![0].x : 0;
  const firstY = firstLoopLen > 0 ? firstLoop![0].y : 0;
  const lastX = lastLoopLen > 0 ? lastLoop![lastLoopLen - 1].x : 0;
  const lastY = lastLoopLen > 0 ? lastLoop![lastLoopLen - 1].y : 0;
  const curvesLen = entity.curves ? entity.curves.length : 0;

  const cached = regionSnapCache.get(entity);
  if (
    cached &&
    cached.loopsRef === loops &&
    cached.loopsLen === loopsLen &&
    cached.firstLoopLen === firstLoopLen &&
    cached.firstX === firstX &&
    cached.firstY === firstY &&
    cached.lastLoopLen === lastLoopLen &&
    cached.lastX === lastX &&
    cached.lastY === lastY &&
    cached.curvesRef === entity.curves &&
    cached.curvesLen === curvesLen
  ) {
    return cached;
  }
  const built = buildCompiledRegionSnap(entity);
  regionSnapCache.set(entity, built);
  return built;
}

/** Exact curve primitives of a `RegionEntity` (straight segments + exact circles/arcs + smooth chords) for intersections. */
export function regionToPrimitives(entity: RegionEntity, box?: BBox, limit = Infinity): CurvePrimitive[] {
  const data = getCachedRegionSnapData(entity);
  const out: CurvePrimitive[] = [];
  const minX = box ? box.minX : -Infinity;
  const minY = box ? box.minY : -Infinity;
  const maxX = box ? box.maxX : Infinity;
  const maxY = box ? box.maxY : Infinity;
  const se = data.straightEdges;
  for (let i = 0; i < se.length && out.length < limit; i += 8) {
    if (box && (se[i + 6] < minX || se[i + 4] > maxX || se[i + 7] < minY || se[i + 5] > maxY)) continue;
    out.push({ kind: 'segment', p1: { x: se[i], y: se[i + 1] }, p2: { x: se[i + 2], y: se[i + 3] } });
  }
  const sm = data.smoothEdges;
  for (let i = 0; i < sm.length && out.length < limit; i += 8) {
    if (box && (sm[i + 6] < minX || sm[i + 4] > maxX || sm[i + 7] < minY || sm[i + 5] > maxY)) continue;
    out.push({ kind: 'segment', p1: { x: sm[i], y: sm[i + 1] }, p2: { x: sm[i + 2], y: sm[i + 3] } });
  }
  for (let i = 0; i < data.curves.length && out.length < limit; i++) {
    const c = data.curves[i];
    if (box && (c.maxX < minX || c.minX > maxX || c.maxY < minY || c.minY > maxY)) continue;
    if (c.kind === 'circle') {
      out.push({ kind: 'circle', center: c.center, radius: c.radius });
    } else if (c.kind === 'arc') {
      out.push({
        kind: 'arc',
        center: c.center,
        radius: c.radius,
        startAngle: c.startAngle,
        endAngle: c.endAngle,
        clockwise: c.clockwise,
      });
    }
    // Note: ellipse boundary segments are already in `smoothEdges`
  }
  return out;
}

// ---------- BOOLEAN CURVE PROVENANCE HELPERS ----------

export type RegionSourceCurve =
  | { kind: 'circle'; center: Point2D; radius: number }
  | { kind: 'ellipse'; center: Point2D; rx: number; ry: number; rotation: number }
  | { kind: 'smooth' };

/** Map an operand's `loops` + optional `curves` into per-edge curve IDs indexing into `sourceTable`. */
export function expandOperandEdgeCurves(
  loops: readonly Point2D[][],
  curves: readonly RegionCurveSpan[] | undefined,
  sourceTable: RegionSourceCurve[],
): number[][] {
  const edgeCurves: number[][] = loops.map((l) => new Array<number>(l.length).fill(-1));
  if (!curves || curves.length === 0) return edgeCurves;
  for (const span of curves) {
    const li = span.loopIndex;
    if (!Number.isInteger(li) || li < 0 || li >= loops.length) continue;
    const n = loops[li].length;
    if (n < 3) continue;
    let id: number;
    if (span.kind === 'circle' || span.kind === 'arc') {
      id = sourceTable.length;
      sourceTable.push({ kind: 'circle', center: { x: span.center.x, y: span.center.y }, radius: span.radius });
    } else if (span.kind === 'ellipse') {
      id = sourceTable.length;
      sourceTable.push({
        kind: 'ellipse',
        center: { x: span.center.x, y: span.center.y },
        rx: span.rx,
        ry: span.ry,
        rotation: span.rotation,
      });
    } else {
      id = sourceTable.length;
      sourceTable.push({ kind: 'smooth' });
    }
    const row = edgeCurves[li];
    if (span.kind === 'circle' || span.startVertex === undefined || span.edgeCount === undefined) {
      row.fill(id);
    } else {
      const sv = span.startVertex;
      const ec = span.edgeCount;
      for (let k = 0; k < ec; k++) {
        row[(sv + k) % n] = id;
      }
    }
  }
  return edgeCurves;
}

/** Reconstruct compact `RegionCurveSpan[]` from `booleanLoopsWithCurves2D` output loops and per-edge curve IDs. */
export function reconstructRegionCurves(
  loops: readonly Point2D[][],
  edgeCurves: readonly (readonly number[])[],
  sourceTable: readonly RegionSourceCurve[],
): RegionCurveSpan[] | undefined {
  const out: RegionCurveSpan[] = [];
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const ec = edgeCurves[li];
    const n = loop.length;
    if (n < 3 || !ec || ec.length !== n) continue;

    // Check if entire loop belongs to a single source curve
    const firstId = ec[0];
    if (firstId >= 0 && firstId < sourceTable.length && ec.every((id) => id === firstId)) {
      const src = sourceTable[firstId];
      if (src.kind === 'circle') {
        out.push({ kind: 'circle', loopIndex: li, center: { ...src.center }, radius: src.radius });
      } else if (src.kind === 'ellipse') {
        out.push({
          kind: 'ellipse',
          loopIndex: li,
          center: { ...src.center },
          rx: src.rx,
          ry: src.ry,
          rotation: src.rotation,
        });
      } else {
        out.push({ kind: 'smooth', loopIndex: li });
      }
      continue;
    }

    // Find a boundary where curveId changes
    let startBoundary = -1;
    for (let i = 0; i < n; i++) {
      if (ec[i] !== ec[(i - 1 + n) % n]) {
        startBoundary = i;
        break;
      }
    }
    if (startBoundary < 0) continue;

    let walked = 0;
    while (walked < n) {
      const sv = (startBoundary + walked) % n;
      const cid = ec[sv];
      let runLen = 1;
      while (walked + runLen < n && ec[(startBoundary + walked + runLen) % n] === cid) {
        runLen++;
      }
      walked += runLen;
      if (cid < 0 || cid >= sourceTable.length) continue;
      const src = sourceTable[cid];
      if (src.kind === 'smooth') {
        out.push({ kind: 'smooth', loopIndex: li, startVertex: sv, edgeCount: runLen });
        continue;
      }
      const pStart = loop[sv];
      const pEnd = loop[(sv + runLen) % n];
      if (src.kind === 'circle') {
        // Compute signed angular sweep around exact center across the run
        let signedSweep = 0;
        for (let k = 0; k < runLen; k++) {
          const a = loop[(sv + k) % n];
          const b = loop[(sv + k + 1) % n];
          const ux = a.x - src.center.x;
          const uy = a.y - src.center.y;
          const vx = b.x - src.center.x;
          const vy = b.y - src.center.y;
          signedSweep += Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        }
        if (Math.abs(signedSweep) < 1e-6) continue;
        if (Math.abs(signedSweep) >= TWO_PI - 1e-3) {
          out.push({ kind: 'circle', loopIndex: li, center: { ...src.center }, radius: src.radius });
          continue;
        }
        const clockwise = signedSweep < 0;
        const startAngle = normalizeAngle(angleBetweenPoints(src.center, pStart));
        const endAngle = normalizeAngle(angleBetweenPoints(src.center, pEnd));
        out.push({
          kind: 'arc',
          loopIndex: li,
          startVertex: sv,
          edgeCount: runLen,
          center: { ...src.center },
          radius: src.radius,
          startAngle,
          endAngle,
          clockwise,
        });
      } else if (src.kind === 'ellipse') {
        const pMid = loop[(sv + (runLen >> 1)) % n];
        const t1 = ellipseParamAngle2D(pStart, src.center, src.rx, src.ry, src.rotation);
        const t2 = ellipseParamAngle2D(pMid, src.center, src.rx, src.ry, src.rotation);
        const t3 = ellipseParamAngle2D(pEnd, src.center, src.rx, src.ry, src.rotation);
        const s13 = arcSweepCCW(t1, t3);
        const s12 = arcSweepCCW(t1, t2);
        const ccw = s12 <= s13 + 1e-4;
        out.push({
          kind: 'ellipse',
          loopIndex: li,
          startVertex: sv,
          edgeCount: runLen,
          center: { ...src.center },
          rx: src.rx,
          ry: src.ry,
          rotation: src.rotation,
          startAngle: ccw ? t1 : t3,
          endAngle: ccw ? t3 : t1,
        });
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

// ---------- CURVE TRANSFORMS (KEEP METADATA EXACT UNDER ALL EDITS) ----------

export function cloneRegionCurves(curves: readonly RegionCurveSpan[] | undefined): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  return curves.map((c) => {
    if (c.kind === 'circle' || c.kind === 'arc' || c.kind === 'ellipse') {
      return { ...c, center: { x: c.center.x, y: c.center.y } };
    }
    return { ...c };
  });
}

export function translateRegionCurves(curves: readonly RegionCurveSpan[] | undefined, dx: number, dy: number): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  return curves.map((c) => {
    if (c.kind === 'circle' || c.kind === 'arc' || c.kind === 'ellipse') {
      return { ...c, center: { x: c.center.x + dx, y: c.center.y + dy } };
    }
    return { ...c };
  });
}

export function rotateRegionCurves(
  curves: readonly RegionCurveSpan[] | undefined,
  center: Point2D,
  angleRad: number,
): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  return curves.map((c) => {
    if (c.kind === 'circle') {
      return { ...c, center: rotatePoint(c.center, center, angleRad) };
    }
    if (c.kind === 'arc') {
      return {
        ...c,
        center: rotatePoint(c.center, center, angleRad),
        startAngle: normalizeAngle(c.startAngle + angleRad),
        endAngle: normalizeAngle(c.endAngle + angleRad),
      };
    }
    if (c.kind === 'ellipse') {
      return {
        ...c,
        center: rotatePoint(c.center, center, angleRad),
        rotation: normalizeAngle(c.rotation + angleRad),
      };
    }
    return { ...c };
  });
}

export function scaleRegionCurves(
  curves: readonly RegionCurveSpan[] | undefined,
  center: Point2D,
  factor: number,
): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  const f = Math.abs(factor) < 1e-6 ? 1 : factor;
  const absF = Math.abs(f);
  const flipAngle = f < 0 ? Math.PI : 0;
  const out: RegionCurveSpan[] = [];
  for (const c of curves) {
    if (c.kind === 'circle') {
      const r = c.radius * absF;
      if (Number.isFinite(r) && r > EPS) out.push({ ...c, center: scalePoint(c.center, center, f, f), radius: r });
    } else if (c.kind === 'arc') {
      const r = c.radius * absF;
      if (Number.isFinite(r) && r > EPS) {
        out.push({
          ...c,
          center: scalePoint(c.center, center, f, f),
          radius: r,
          startAngle: flipAngle ? normalizeAngle(c.startAngle + flipAngle) : c.startAngle,
          endAngle: flipAngle ? normalizeAngle(c.endAngle + flipAngle) : c.endAngle,
        });
      }
    } else if (c.kind === 'ellipse') {
      const rx = c.rx * absF;
      const ry = c.ry * absF;
      if (Number.isFinite(rx) && Number.isFinite(ry) && rx > EPS && ry > EPS) {
        out.push({
          ...c,
          center: scalePoint(c.center, center, f, f),
          rx,
          ry,
          rotation: flipAngle ? normalizeAngle(c.rotation + flipAngle) : c.rotation,
        });
      }
    } else {
      out.push({ ...c });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function mirrorRegionCurves(
  curves: readonly RegionCurveSpan[] | undefined,
  axisP1: Point2D,
  axisP2: Point2D,
): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  const axisAngle = angleBetweenPoints(axisP1, axisP2);
  const mirrorAngle = (a: number) => normalizeAngle(2 * axisAngle - a);
  return curves.map((c) => {
    if (c.kind === 'circle') {
      return { ...c, center: mirrorPoint(c.center, axisP1, axisP2) };
    }
    if (c.kind === 'arc') {
      return {
        ...c,
        center: mirrorPoint(c.center, axisP1, axisP2),
        startAngle: mirrorAngle(c.startAngle),
        endAngle: mirrorAngle(c.endAngle),
        clockwise: !c.clockwise,
      };
    }
    if (c.kind === 'ellipse') {
      const next: RegionEllipseSpan = {
        ...c,
        center: mirrorPoint(c.center, axisP1, axisP2),
        rotation: mirrorAngle(c.rotation),
      };
      if (c.startAngle !== undefined && c.endAngle !== undefined) {
        next.startAngle = normalizeAngle(-c.endAngle);
        next.endAngle = normalizeAngle(-c.startAngle);
      }
      return next;
    }
    return { ...c };
  });
}

export function transformRegionCurvesByMatrix(
  curves: readonly RegionCurveSpan[] | undefined,
  m: Matrix2D,
): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  const det = m.a * m.d - m.b * m.c;
  const flipped = det < 0;
  const avgScale = (sx + sy) * 0.5;
  const dotCols = m.a * m.c + m.b * m.d;
  const isConformal =
    sx > 1e-9 &&
    sy > 1e-9 &&
    Math.abs(sx - sy) <= 1e-5 * Math.max(sx, sy) &&
    Math.abs(dotCols) <= 1e-5 * sx * sy;

  const tx = (p: Point2D) => matApply(m, p);
  const out: RegionCurveSpan[] = [];

  for (const c of curves) {
    if (c.kind === 'smooth') {
      out.push({ ...c });
      continue;
    }
    if (c.kind === 'circle') {
      const nc = tx(c.center);
      if (isConformal) {
        const r = c.radius * avgScale;
        if (Number.isFinite(r) && r > EPS) out.push({ ...c, center: nc, radius: r });
      } else {
        const svd = unitCircleImageEllipse2D(m.a * c.radius, m.b * c.radius, m.c * c.radius, m.d * c.radius);
        if (svd.rx > EPS && svd.ry > EPS) {
          out.push({
            kind: 'ellipse',
            loopIndex: c.loopIndex,
            center: nc,
            rx: svd.rx,
            ry: svd.ry,
            rotation: svd.rotation,
          });
        }
      }
      continue;
    }
    if (c.kind === 'arc') {
      const nc = tx(c.center);
      const ns = tx(polarPoint(c.center, c.radius, c.startAngle));
      const ne = tx(polarPoint(c.center, c.radius, c.endAngle));
      if (isConformal) {
        const r = c.radius * avgScale;
        if (Number.isFinite(r) && r > EPS) {
          out.push({
            ...c,
            center: nc,
            radius: r,
            startAngle: normalizeAngle(angleBetweenPoints(nc, ns)),
            endAngle: normalizeAngle(angleBetweenPoints(nc, ne)),
            clockwise: flipped ? !c.clockwise : c.clockwise,
          });
        }
      } else {
        const svd = unitCircleImageEllipse2D(m.a * c.radius, m.b * c.radius, m.c * c.radius, m.d * c.radius);
        const nm = tx(arcMidpoint(c));
        const t1 = ellipseParamAngle2D(ns, nc, svd.rx, svd.ry, svd.rotation);
        const t2 = ellipseParamAngle2D(nm, nc, svd.rx, svd.ry, svd.rotation);
        const t3 = ellipseParamAngle2D(ne, nc, svd.rx, svd.ry, svd.rotation);
        const s13 = arcSweepCCW(t1, t3);
        const s12 = arcSweepCCW(t1, t2);
        const ccw = s12 <= s13 + 1e-4;
        out.push({
          kind: 'ellipse',
          loopIndex: c.loopIndex,
          startVertex: c.startVertex,
          edgeCount: c.edgeCount,
          center: nc,
          rx: svd.rx,
          ry: svd.ry,
          rotation: svd.rotation,
          startAngle: ccw ? t1 : t3,
          endAngle: ccw ? t3 : t1,
        });
      }
      continue;
    }
    if (c.kind === 'ellipse') {
      const ux = c.rx * Math.cos(c.rotation);
      const uy = c.rx * Math.sin(c.rotation);
      const vx = -c.ry * Math.sin(c.rotation);
      const vy = c.ry * Math.cos(c.rotation);
      const ux2 = m.a * ux + m.c * uy;
      const uy2 = m.b * ux + m.d * uy;
      const vx2 = m.a * vx + m.c * vy;
      const vy2 = m.b * vx + m.d * vy;
      const nc = tx(c.center);
      const svd = unitCircleImageEllipse2D(ux2, uy2, vx2, vy2);
      const next: RegionEllipseSpan = {
        ...c,
        center: nc,
        rx: svd.rx,
        ry: svd.ry,
        rotation: svd.rotation,
      };
      if (c.startAngle !== undefined && c.endAngle !== undefined) {
        const ptOnEl = (t: number): Point2D => {
          const lx = c.rx * Math.cos(t);
          const ly = c.ry * Math.sin(t);
          const cr = Math.cos(c.rotation);
          const sr = Math.sin(c.rotation);
          return { x: c.center.x + lx * cr - ly * sr, y: c.center.y + lx * sr + ly * cr };
        };
        const sw = arcSweepCCW(c.startAngle, c.endAngle);
        const ns = tx(ptOnEl(c.startAngle));
        const nm = tx(ptOnEl(c.startAngle + sw * 0.5));
        const ne = tx(ptOnEl(c.endAngle));
        const t1 = ellipseParamAngle2D(ns, nc, svd.rx, svd.ry, svd.rotation);
        const t2 = ellipseParamAngle2D(nm, nc, svd.rx, svd.ry, svd.rotation);
        const t3 = ellipseParamAngle2D(ne, nc, svd.rx, svd.ry, svd.rotation);
        const s13 = arcSweepCCW(t1, t3);
        const s12 = arcSweepCCW(t1, t2);
        const ccw = s12 <= s13 + 1e-4;
        next.startAngle = ccw ? t1 : t3;
        next.endAngle = ccw ? t3 : t1;
      }
      out.push(next);
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Update curve metadata during STRETCH / partial vertex shift with independent per-vertex X/Y deltas:
 * - Every vertex of a curve span shifts by the exact same `(sdx, sdy)` -> translate its center by `(sdx, sdy)`.
 * - Vertices of a curve span shift by different deltas (deformed!) -> downgrade to `smooth` so OSNAP never
 *   reports a wrong center, radius, or quadrant.
 */
export function stretchRegionCurvesByDelta(
  prevLoops: readonly Point2D[][],
  curves: readonly RegionCurveSpan[] | undefined,
  deltaX: (p: Point2D) => number,
  deltaY: (p: Point2D) => number,
): RegionCurveSpan[] | undefined {
  if (!curves || curves.length === 0) return undefined;
  const out: RegionCurveSpan[] = [];
  for (const c of curves) {
    if (c.kind === 'smooth') {
      out.push({ ...c });
      continue;
    }
    const loop = prevLoops[c.loopIndex];
    if (!loop || loop.length < 3) continue;
    const n = loop.length;
    const sv = c.kind === 'circle' || c.startVertex === undefined ? 0 : c.startVertex;
    const vCount = c.kind === 'circle' || c.edgeCount === undefined ? n : c.edgeCount + 1;
    const p0 = loop[sv % n];
    const sdx0 = deltaX(p0);
    const sdy0 = deltaY(p0);
    let uniform = true;
    for (let k = 1; k < vCount; k++) {
      const pk = loop[(sv + k) % n];
      if (Math.abs(deltaX(pk) - sdx0) > 1e-9 || Math.abs(deltaY(pk) - sdy0) > 1e-9) {
        uniform = false;
        break;
      }
    }
    if (uniform) {
      out.push({ ...c, center: { x: c.center.x + sdx0, y: c.center.y + sdy0 } });
    } else {
      // Partially stretched: curve is deformed, never keep a stale circle/ellipse center!
      const sm: RegionSmoothSpan =
        c.kind === 'circle' || c.startVertex === undefined
          ? { kind: 'smooth', loopIndex: c.loopIndex }
          : { kind: 'smooth', loopIndex: c.loopIndex, startVertex: c.startVertex, edgeCount: c.edgeCount };
      out.push(sm);
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Update curve metadata during STRETCH / partial vertex shift:
 * - All vertices of a curve span moved identically -> translate its center by `(dx, dy)`.
 * - Zero vertices of a curve span moved -> keep unchanged.
 * - Partially moved (deformed!) -> downgrade to `smooth` so OSNAP never reports a wrong center/radius.
 */
export function stretchRegionCurves(
  prevLoops: readonly Point2D[][],
  curves: readonly RegionCurveSpan[] | undefined,
  isMoved: (p: Point2D) => boolean,
  dx: number,
  dy: number,
): RegionCurveSpan[] | undefined {
  return stretchRegionCurvesByDelta(
    prevLoops,
    curves,
    (p) => (isMoved(p) ? dx : 0),
    (p) => (isMoved(p) ? dy : 0),
  );
}

// ---------- SERIALIZATION & VALIDATION (DXF XDATA + .f2d JSON) ----------

function parseValidRegionCurve(item: unknown, loops?: readonly Point2D[][]): RegionCurveSpan | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  if (!Number.isInteger(r.loopIndex) || (r.loopIndex as number) < 0) return null;
  const loopIndex = r.loopIndex as number;
  const loop = loops ? loops[loopIndex] : undefined;
  if (loops && (!loop || loop.length < 3)) return null;

  if (r.kind === 'circle') {
    const c = r.center as Point2D | undefined;
    if (!finitePt(c) || typeof r.radius !== 'number' || !Number.isFinite(r.radius) || r.radius <= EPS) return null;
    if (loop && !circleSpanFitsLoop(loop, c, r.radius, 0, loop.length)) return null;
    return { kind: 'circle', loopIndex, center: { x: c.x, y: c.y }, radius: r.radius };
  }
  if (r.kind === 'arc') {
    const c = r.center as Point2D | undefined;
    if (
      !finitePt(c) ||
      typeof r.radius !== 'number' ||
      !Number.isFinite(r.radius) ||
      r.radius <= EPS ||
      !Number.isInteger(r.startVertex) ||
      (r.startVertex as number) < 0 ||
      !Number.isInteger(r.edgeCount) ||
      (r.edgeCount as number) < 1 ||
      typeof r.startAngle !== 'number' ||
      !Number.isFinite(r.startAngle) ||
      typeof r.endAngle !== 'number' ||
      !Number.isFinite(r.endAngle)
    ) {
      return null;
    }
    const sv = r.startVertex as number;
    const ec = r.edgeCount as number;
    if (loop && (sv >= loop.length || ec >= loop.length || !circleSpanFitsLoop(loop, c, r.radius, sv, ec))) return null;
    return {
      kind: 'arc',
      loopIndex,
      startVertex: sv,
      edgeCount: ec,
      center: { x: c.x, y: c.y },
      radius: r.radius,
      startAngle: r.startAngle,
      endAngle: r.endAngle,
      clockwise: Boolean(r.clockwise),
    };
  }
  if (r.kind === 'ellipse') {
    const c = r.center as Point2D | undefined;
    if (
      !finitePt(c) ||
      typeof r.rx !== 'number' ||
      !Number.isFinite(r.rx) ||
      r.rx <= EPS ||
      typeof r.ry !== 'number' ||
      !Number.isFinite(r.ry) ||
      r.ry <= EPS ||
      typeof r.rotation !== 'number' ||
      !Number.isFinite(r.rotation)
    ) {
      return null;
    }
    const sp: RegionEllipseSpan = {
      kind: 'ellipse',
      loopIndex,
      center: { x: c.x, y: c.y },
      rx: r.rx,
      ry: r.ry,
      rotation: r.rotation,
    };
    const isPartial = r.startVertex !== undefined || r.edgeCount !== undefined;
    if (isPartial) {
      if (!Number.isInteger(r.startVertex) || (r.startVertex as number) < 0 || !Number.isInteger(r.edgeCount) || (r.edgeCount as number) < 1) {
        return null;
      }
      sp.startVertex = r.startVertex as number;
      sp.edgeCount = r.edgeCount as number;
    }
    if (r.startAngle !== undefined || r.endAngle !== undefined) {
      if (typeof r.startAngle !== 'number' || !Number.isFinite(r.startAngle) || typeof r.endAngle !== 'number' || !Number.isFinite(r.endAngle)) {
        return null;
      }
      sp.startAngle = r.startAngle;
      sp.endAngle = r.endAngle;
    }
    if (loop) {
      const sv = isPartial ? sp.startVertex! : 0;
      const ec = isPartial ? sp.edgeCount! : loop.length;
      if ((isPartial && (sv >= loop.length || ec >= loop.length)) || !ellipseSpanFitsLoop(loop, c, r.rx, r.ry, r.rotation, sv, ec)) {
        return null;
      }
    }
    return sp;
  }
  if (r.kind === 'smooth') {
    const sp: RegionSmoothSpan = { kind: 'smooth', loopIndex };
    if (r.startVertex !== undefined || r.edgeCount !== undefined) {
      if (!Number.isInteger(r.startVertex) || (r.startVertex as number) < 0 || !Number.isInteger(r.edgeCount) || (r.edgeCount as number) < 1) {
        return null;
      }
      if (loop && ((r.startVertex as number) >= loop.length || (r.edgeCount as number) >= loop.length)) return null;
      sp.startVertex = r.startVertex as number;
      sp.edgeCount = r.edgeCount as number;
    }
    return sp;
  }
  return null;
}

export function validateRegionCurves(raw: unknown): RegionCurveSpan[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: RegionCurveSpan[] = [];
  for (const item of raw) {
    const valid = parseValidRegionCurve(item);
    if (!valid) return undefined;
    out.push(valid);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Strip empty, malformed, tiny-radius, or stale curve entries from untrusted `.f2d` data without ever rejecting
 * the region itself (`curves` is optional OSNAP helper metadata; `loops` is the source geometry).
 */
export function sanitizeRegionCurves(raw: unknown, loops?: readonly Point2D[][]): RegionCurveSpan[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: RegionCurveSpan[] = [];
  for (const item of raw) {
    const valid = parseValidRegionCurve(item, loops);
    if (valid) out.push(valid);
  }
  return out.length > 0 ? out : undefined;
}

const XDATA_PREFIX = 'C1:';
const XDATA_CHUNK_LEN = 200;

/**
 * Conservative upper bound of AutoCAD's binary XDATA byte count for one DXF group pair (`1000..1071`).
 * Counts UTF-16 string storage (`3 + 2 * utf8Bytes`) so both R2000 ANSI and R2007+ Unicode databases stay safely
 * below the 16,383-byte hard limit per object.
 */
export function dxfXdataPairBytes(code: number, value: string | number): number {
  if (code < 1000 || code > 1071) return 0;
  if (code === 1000 || code === 1001 || code === 1003) {
    const s = String(value);
    // ASCII strings have utf8Len === s.length; non-ASCII conservatively bounded by 3 bytes/char
    let chars = s.length;
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) > 0x7f) chars++;
    }
    return 3 + chars * 2;
  }
  if (code === 1002) return 2;
  if (code === 1004) return 2 + Math.ceil(String(value).trim().length / 2);
  if (code === 1005 || code === 1040 || code === 1041 || code === 1042) return 9;
  if (code >= 1010 && code <= 1033) return 9;
  if (code === 1070) return 3;
  if (code === 1071) return 5;
  return 9;
}

/** Round curve numbers compactly while staying orders of magnitude tighter than `circleSpanFitsLoop` self-check. */
function compactCurveNum(n: number): number {
  if (n === 0) return 0;
  const a = Math.abs(n);
  if (a < 1) return Number(n.toPrecision(7));
  if (a < 1e9) return Math.round(n * 1e6) / 1e6;
  return Number(n.toPrecision(12));
}

function xdataChunksByteCost(payloadLen: number): number {
  if (payloadLen <= 0) return 0;
  const chunks = Math.ceil(payloadLen / XDATA_CHUNK_LEN);
  return chunks * 3 + payloadLen * 2;
}

/**
 * Encode `RegionEntity.curves` into DXF-safe <=200-char group 1000 strings that strictly fit within `maxXdataBytes`.
 * When a region has more curves than fit in the remaining per-object XDATA budget, keeps the prefix of valid curves
 * that fits (or returns `[]` if none fit) so the DXF file never exceeds AutoCAD's 16,383-byte XDATA limit.
 */
export function encodeRegionCurvesXdata(
  curves: readonly RegionCurveSpan[] | undefined,
  maxXdataBytes = 14_500,
): string[] {
  if (!curves || curves.length === 0 || maxXdataBytes < 32) return [];
  const rows: string[] = [];
  // Wrapper is `C1:[` + rows joined by `,` + `]` -> base length = 5
  let payloadLen = XDATA_PREFIX.length + 2;
  for (const c of curves) {
    let row: unknown[];
    if (c.kind === 'circle') {
      row = ['c', c.loopIndex, compactCurveNum(c.center.x), compactCurveNum(c.center.y), compactCurveNum(c.radius)];
    } else if (c.kind === 'arc') {
      row = [
        'a',
        c.loopIndex,
        c.startVertex,
        c.edgeCount,
        compactCurveNum(c.center.x),
        compactCurveNum(c.center.y),
        compactCurveNum(c.radius),
        compactCurveNum(c.startAngle),
        compactCurveNum(c.endAngle),
        c.clockwise ? 1 : 0,
      ];
    } else if (c.kind === 'ellipse') {
      row =
        c.startVertex !== undefined
          ? [
              'e',
              c.loopIndex,
              compactCurveNum(c.center.x),
              compactCurveNum(c.center.y),
              compactCurveNum(c.rx),
              compactCurveNum(c.ry),
              compactCurveNum(c.rotation),
              c.startVertex,
              c.edgeCount,
              c.startAngle !== undefined ? compactCurveNum(c.startAngle) : null,
              c.endAngle !== undefined ? compactCurveNum(c.endAngle) : null,
            ]
          : [
              'e',
              c.loopIndex,
              compactCurveNum(c.center.x),
              compactCurveNum(c.center.y),
              compactCurveNum(c.rx),
              compactCurveNum(c.ry),
              compactCurveNum(c.rotation),
            ];
    } else {
      row = c.startVertex !== undefined ? ['s', c.loopIndex, c.startVertex, c.edgeCount] : ['s', c.loopIndex];
    }
    const rowJson = JSON.stringify(row);
    const nextLen = payloadLen + rowJson.length + (rows.length > 0 ? 1 : 0);
    if (xdataChunksByteCost(nextLen) > maxXdataBytes) break;
    rows.push(rowJson);
    payloadLen = nextLen;
  }
  if (rows.length === 0) return [];
  const payload = `${XDATA_PREFIX}[${rows.join(',')}]`;
  const chunks: string[] = [];
  for (let i = 0; i < payload.length; i += XDATA_CHUNK_LEN) {
    chunks.push(payload.slice(i, i + XDATA_CHUNK_LEN));
  }
  return chunks;
}

/** Decode `RegionEntity.curves` from DXF group 1000 strings (returns undefined on missing/invalid data). */
export function decodeRegionCurvesXdata(strings: readonly string[] | undefined): RegionCurveSpan[] | undefined {
  if (!strings || strings.length === 0) return undefined;
  const joined = strings.join('');
  if (!joined.startsWith(XDATA_PREFIX)) return undefined;
  let arr: unknown;
  try {
    arr = JSON.parse(joined.slice(XDATA_PREFIX.length));
  } catch {
    return undefined;
  }
  if (!Array.isArray(arr) || arr.length === 0) return undefined;
  const raw: unknown[] = [];
  for (const row of arr) {
    if (!Array.isArray(row) || row.length < 2) return undefined;
    const tag = row[0];
    if (tag === 'c' && row.length >= 5) {
      raw.push({ kind: 'circle', loopIndex: row[1], center: { x: row[2], y: row[3] }, radius: row[4] });
    } else if (tag === 'a' && row.length >= 10) {
      raw.push({
        kind: 'arc',
        loopIndex: row[1],
        startVertex: row[2],
        edgeCount: row[3],
        center: { x: row[4], y: row[5] },
        radius: row[6],
        startAngle: row[7],
        endAngle: row[8],
        clockwise: Boolean(row[9]),
      });
    } else if (tag === 'e' && row.length >= 7) {
      const obj: Record<string, unknown> = {
        kind: 'ellipse',
        loopIndex: row[1],
        center: { x: row[2], y: row[3] },
        rx: row[4],
        ry: row[5],
        rotation: row[6],
      };
      if (row.length >= 9 && row[7] != null && row[8] != null) {
        obj.startVertex = row[7];
        obj.edgeCount = row[8];
      }
      if (row.length >= 11 && row[9] != null && row[10] != null) {
        obj.startAngle = row[9];
        obj.endAngle = row[10];
      }
      raw.push(obj);
    } else if (tag === 's') {
      const obj: Record<string, unknown> = { kind: 'smooth', loopIndex: row[1] };
      if (row.length >= 4 && row[2] != null && row[3] != null) {
        obj.startVertex = row[2];
        obj.edgeCount = row[3];
      }
      raw.push(obj);
    } else {
      return undefined;
    }
  }
  return validateRegionCurves(raw);
}

/** Check if an ellipse parametric angle lies on an elliptical arc span (or always true for full ellipse). */
export function isAngleOnRegionEllipse(
  curve: Extract<CompiledRegionCurve, { kind: 'ellipse' }>,
  angle: number,
): boolean {
  if (curve.startAngle === undefined || curve.endAngle === undefined) return true;
  return isAngleOnArc(angle, curve.startAngle, curve.endAngle, false);
}
