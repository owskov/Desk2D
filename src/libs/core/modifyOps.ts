import { followIsoDuplicates } from './isoSourceCleanup';
import { prepareSplitTransfer } from './splitTransfer';
import {
  angleBetweenPoints,
  arcEndpoints,
  arcLength,
  arcSweepCCW,
  arcToBulge,
  BBox,
  bboxCenter,
  bboxFromArc,
  bboxFromCircle,
  bboxFromPoints,
  bboxUnion,
  buildExactSplineArcLocator,
  bulgeToArc,
  closestPointOnArc,
  closestPointOnCircle,
  closestPointOnSegment,
  computeChamferLines,
  computeFilletLineArc,
  computeFilletLineCircle,
  computeFilletLines,
  computeFilletTwoCirclesOrArcs,
  type FilletRoundInput,
  decomposePolyline,
  DEG2RAD,
  dist,
  ellipticalArcLength,
  emptyBBox,
  EPS,
  eqPt,
  extendArcByAngles,
  extendSegmentByParams,
  extendSplineGeomByLength,
  extractSplineByArcRanges,
  filletPolylineVertices,
  sharpenPolylineFilletVertices,
  refilletPolylineVertices,
  intersectPrimitives,
  isBBoxValid,
  isFullEllipseSweep,
  lengthenSplineGeom,
  mergeCollinearSegments,
  midpoint,
  normalizeAngle,
  offsetArc,
  offsetCircle,
  offsetPolyline,
  offsetPolylineDetailed,
  offsetSegment,
  Point2D,
  pointOnEllipse,
  polarPoint,
  PolylineVertex,
  projectPointOnLine,
  pt,
  rotatePoint,
  pathArrayPlaces,
  type PathSample,
  polylineHasVertexWidths,
  polylineHasWidth,
  sampleAlongPrimitives,
  type SampleAlongOptions,
  sampleEllipse,
  splineEndTangentRay,
  type SplineGeomResult,
  trimArcByAngles,
  trimCircleByAngles,
  transferPolylineWidths,
  trimSegmentByParams,
  TWO_PI,
  unitDir,
} from '@geom/index';
import {
  ArcEntity,
  CadDocument,
  CadEntity,
  CircleEntity,
  EllipseEntity,
  LineEntity,
  PointEntity,
  PolylineEntity,
  SplineEntity,
  WireNet,
} from './types';
import { freezeNonDefaultTableHandles, LAYER_HANDLE_PREFIX } from './colors';
import { isEntityLocked, isEntityVisible } from './colors';
import { remapFilletMemoryIds, resolveValidFilletMemory, stripFilletMemory } from './filletMemory';
import { DIM_LAYER_CURRENT } from './annotationLayer';
import { remapLayerReferences, tableNameKey } from './tableNames';
import { noteCopiedGroup } from './drawingGroups';
import { isHostSharedLayer, xrefHasOwnLayers } from './xrefLayers';
import {
  joinedEntityStyle,
  cloneEntity,
  createId,
  entityBBox,
  entityToPrimitives,
  getDocumentSceneIndex,
  rotateEntity,
  sampleSplineEntity,
  scaleEntity,
  translateEntity,
} from './entityOps';

function isFullEllipse(el: EllipseEntity): boolean {
  return (
    el.startAngle === undefined ||
    el.endAngle === undefined ||
    isFullEllipseSweep(el.startAngle, el.endAngle)
  );
}

function ellipseSpanInfo(el: EllipseEntity): { isFull: boolean; start: number; end: number; sweep: number } {
  const isFull = isFullEllipse(el);
  if (isFull) return { isFull: true, start: 0, end: TWO_PI, sweep: TWO_PI };
  const start = normalizeAngle(el.startAngle!);
  const end = normalizeAngle(el.endAngle!);
  const sweep = arcSweepCCW(start, end);
  return { isFull: sweep === TWO_PI, start, end, sweep };
}

function ellipseParamForPoint(el: EllipseEntity, pt: Point2D): number {
  const cosR = Math.cos(el.rotation);
  const sinR = Math.sin(el.rotation);
  const dx = pt.x - el.center.x;
  const dy = pt.y - el.center.y;
  const lx = dx * cosR + dy * sinR;
  const ly = -dx * sinR + dy * cosR;
  return normalizeAngle(Math.atan2(ly / Math.max(EPS, el.ry), lx / Math.max(EPS, el.rx)));
}

function closestEllipseParam(el: EllipseEntity, pt: Point2D, iterations = 24): number {
  const { isFull, start, sweep } = ellipseSpanInfo(el);
  const steps = Math.max(48, Math.round((sweep / TWO_PI) * 144));
  let bestT = start;
  let bestD = Infinity;
  let prevPt = pointOnEllipse(el, start);
  let prevT = start;
  for (let i = 1; i <= steps; i++) {
    const curT = start + (sweep * i) / steps;
    const curPt = pointOnEllipse(el, curT);
    const cp = closestPointOnSegment(pt, prevPt, curPt);
    if (cp.dist < bestD) {
      bestD = cp.dist;
      bestT = prevT + (curT - prevT) * cp.t;
    }
    prevPt = curPt;
    prevT = curT;
  }
  const dt = sweep / steps;
  let lo = isFull ? bestT - dt : Math.max(start, bestT - dt);
  let hi = isFull ? bestT + dt : Math.min(start + sweep, bestT + dt);
  for (let iter = 0; iter < iterations; iter++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (dist(pt, pointOnEllipse(el, m1)) < dist(pt, pointOnEllipse(el, m2))) hi = m2;
    else lo = m1;
  }
  return normalizeAngle((lo + hi) * 0.5);
}

function intersectEllipseWithPrimitives(
  el: EllipseEntity,
  prims: readonly ReturnType<typeof entityToPrimitives>[number][],
  fullRange: boolean,
): number[] {
  const rx = Math.max(EPS, el.rx);
  const ry = Math.max(EPS, el.ry);
  const cosR = Math.cos(el.rotation);
  const sinR = Math.sin(el.rotation);
  const toUnit = (p: Point2D): Point2D => {
    const dx = p.x - el.center.x;
    const dy = p.y - el.center.y;
    return {
      x: (dx * cosR + dy * sinR) / rx,
      y: (-dx * sinR + dy * cosR) / ry,
    };
  };

  const { isFull, start, sweep } = ellipseSpanInfo(el);
  const inRange = (t: number): boolean => {
    if (fullRange || isFull) return true;
    const off = normalizeAngle(t - start);
    return off <= sweep + 1e-4 || TWO_PI - off <= 1e-4;
  };

  let sampledChords: Array<{ t0: number; t1: number; p0: Point2D; p1: Point2D }> | null = null;
  const getChords = () => {
    if (sampledChords) return sampledChords;
    const sStart = fullRange || isFull ? 0 : start;
    const sSweep = fullRange || isFull ? TWO_PI : sweep;
    const steps = Math.max(48, Math.round((sSweep / TWO_PI) * 144));
    sampledChords = [];
    let prevT = sStart;
    let prevP = pointOnEllipse(el, prevT);
    for (let i = 1; i <= steps; i++) {
      const curT = sStart + (sSweep * i) / steps;
      const curP = pointOnEllipse(el, curT);
      sampledChords.push({ t0: prevT, t1: curT, p0: prevP, p1: curP });
      prevT = curT;
      prevP = curP;
    }
    return sampledChords;
  };

  const rawAngles: number[] = [];
  for (const cp of prims) {
    if (cp.kind === 'segment' || cp.kind === 'ray' || cp.kind === 'xline') {
      const p1 = cp.kind === 'segment' ? cp.p1 : cp.origin;
      const p2 = cp.kind === 'segment' ? cp.p2 : { x: cp.origin.x + cp.dir.x, y: cp.origin.y + cp.dir.y };
      const q1 = toUnit(p1);
      const q2 = toUnit(p2);
      const ux = q2.x - q1.x;
      const uy = q2.y - q1.y;
      const a = ux * ux + uy * uy;
      if (a < 1e-18) continue;
      const b = 2 * (q1.x * ux + q1.y * uy);
      const c = q1.x * q1.x + q1.y * q1.y - 1;
      const disc = b * b - 4 * a * c;
      if (disc < -1e-9) continue;
      const sqrtD = Math.sqrt(Math.max(0, disc));
      const roots = disc <= 1e-12 ? [-b / (2 * a)] : [(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)];
      for (const s of roots) {
        if (cp.kind === 'segment' && (s < -1e-6 || s > 1 + 1e-6)) continue;
        if (cp.kind === 'ray' && s < -1e-6) continue;
        const sc = cp.kind === 'segment' ? Math.max(0, Math.min(1, s)) : s;
        const t = normalizeAngle(Math.atan2(q1.y + uy * sc, q1.x + ux * sc));
        if (inRange(t)) rawAngles.push(t);
      }
    } else if (cp.kind === 'circle' || cp.kind === 'arc') {
      for (const ch of getChords()) {
        const hits = intersectPrimitives({ kind: 'segment', p1: ch.p0, p2: ch.p1 }, cp, false);
        for (const h of hits) {
          let tBest = ellipseParamForPoint(el, h);
          const f0 = dist(pointOnEllipse(el, ch.t0), cp.center) - cp.radius;
          const f1 = dist(pointOnEllipse(el, ch.t1), cp.center) - cp.radius;
          if (f0 * f1 <= 0) {
            let aT = ch.t0;
            let bT = ch.t1;
            let fa = f0;
            for (let it = 0; it < 16; it++) {
              const mT = (aT + bT) * 0.5;
              const fm = dist(pointOnEllipse(el, mT), cp.center) - cp.radius;
              if (fa * fm <= 0) bT = mT;
              else {
                aT = mT;
                fa = fm;
              }
            }
            tBest = normalizeAngle((aT + bT) * 0.5);
          }
          if (inRange(tBest)) rawAngles.push(tBest);
        }
      }
    }
  }

  rawAngles.sort((a, b) => a - b);
  const dedup: number[] = [];
  for (const a of rawAngles) {
    if (dedup.length === 0 || a - dedup[dedup.length - 1] > 1e-4) {
      dedup.push(a);
    }
  }
  if (dedup.length >= 2 && TWO_PI - dedup[dedup.length - 1] + dedup[0] < 1e-4) {
    dedup.pop();
  }
  return dedup;
}

function applySplineGeomToStyle(
  style: Omit<SplineEntity, 'id' | 'type' | 'points' | 'closed' | 'mode' | 'degree' | 'knots' | 'weights'>,
  id: string,
  geom: SplineGeomResult,
): SplineEntity {
  const ent: SplineEntity = {
    ...style,
    id,
    type: 'spline',
    points: geom.points,
    closed: geom.closed,
    mode: geom.mode,
    degree: geom.degree,
  };
  if (geom.knots) ent.knots = geom.knots;
  if (geom.weights) ent.weights = geom.weights;
  return ent;
}

function buildSplineCoarseSegments(spline: SplineEntity, segsPerSpan = 64): Array<{ p1: Point2D; p2: Point2D }> {
  const rawPts = sampleSplineEntity(spline, segsPerSpan);
  if (rawPts.length < 2) return [];
  const segs: Array<{ p1: Point2D; p2: Point2D }> = [];
  const count = spline.closed ? rawPts.length : rawPts.length - 1;
  for (let i = 0; i < count; i++) {
    const p1 = rawPts[i];
    const p2 = rawPts[(i + 1) % rawPts.length];
    if (dist(p1, p2) > EPS) segs.push({ p1, p2 });
  }
  return segs;
}

/** True when `entity` is one of the 6 curve types supported by TRIM (and open curves by EXTEND). */
export function isTrimmableCurve(entity: CadEntity): boolean {
  return (
    entity.type === 'line' ||
    entity.type === 'arc' ||
    entity.type === 'circle' ||
    entity.type === 'polyline' ||
    entity.type === 'ellipse' ||
    entity.type === 'spline'
  );
}

/** True when `entity` is a closed curve with no open endpoints (cannot be extended, needs 2 cuts to trim). */
export function isClosedCurveEntity(entity: CadEntity): boolean {
  if (entity.type === 'circle') return true;
  if (entity.type === 'polyline') return Boolean(entity.closed);
  if (entity.type === 'spline') return Boolean(entity.closed);
  if (entity.type === 'ellipse') return ellipseSpanInfo(entity).isFull;
  return false;
}

/**
 * Called only after `trimEntityAtPoint` returns null on a closed curve: returns true when at least one cutting
 * intersection exists (so trimming failed specifically because a closed curve needs two cutting intersections).
 */
export function closedCurveHasSingleCut(
  doc: CadDocument,
  target: CadEntity,
  cuttingEdgeIds?: ReadonlySet<string>,
): boolean {
  if (!isClosedCurveEntity(target)) return false;
  const cutters = doc.entities.filter((e) => {
    if (e.id === target.id) return false;
    if (!isEntityVisible(e, doc)) return false;
    if (cuttingEdgeIds && cuttingEdgeIds.size > 0) return cuttingEdgeIds.has(e.id);
    return e.type !== 'pdfunderlay';
  });
  const cutterPrims = cutters.flatMap((c) => entityToPrimitives(c, doc));
  if (cutterPrims.length === 0) return false;
  if (target.type === 'ellipse') {
    return intersectEllipseWithPrimitives(target, cutterPrims, false).length === 1;
  }
  const targetPrims = entityToPrimitives(target, doc);
  for (const tp of targetPrims) {
    for (const cp of cutterPrims) {
      if (intersectPrimitives(tp, cp, false).length > 0) return true;
    }
  }
  return false;
}

/**
 * Perform AutoCAD TRIM on `target` entity at `clickPoint` against `cuttingEdges` (defaults to all visible entities!).
 * Returns `{ removeIds, addEntities }` or null if nothing can be trimmed.
 */
/** TRIM one object. A wide or tapered polyline's pieces keep the width they had where they lie (polylineWidth.ts). */
export function trimEntityAtPoint(
  doc: CadDocument,
  target: CadEntity,
  clickPoint: Point2D,
  cuttingEdgeIds?: ReadonlySet<string>,
): { removeIds: string[]; addEntities: CadEntity[] } | null {
  const res = prepareTrim(doc, target, cuttingEdgeIds)?.(clickPoint, false) ?? null;
  if (!res || target.type !== 'polyline' || !polylineHasWidth(target)) return res;
  return { ...res, addEntities: res.addEntities.map((e) => (e.type === 'polyline' ? transferPolylineWidths([target], e) : e)) };
}

// Arclength intervals for polylines and splines. A closed span may cross the seam.
type CutRange = [number, number];
function trimRanges(cuts: number[], total: number, click: number, closed: boolean, removedOnly: boolean): CutRange[][] {
  const bounds = closed ? cuts : [0, ...cuts.filter(s => s > 1e-4 && s < total - 1e-4), total];
  if (bounds.length < (closed ? 2 : 3)) return [];
  const last = bounds.length - 1;
  if (closed && (click < bounds[0] || click > bounds[last])) {
    return removedOnly ? [[[bounds[last], total], [0, bounds[0]]]] : [[[bounds[0], bounds[last]]]];
  }
  const pos = Math.max(0, Math.min(total, click));
  let i = 0;
  while (i < last - 1 && pos > bounds[i + 1] + 1e-5) i++;
  const lo = bounds[i], hi = bounds[i + 1];
  if (removedOnly) return [[[lo, hi]]];
  if (closed) return [[[hi, total], [0, lo]]];
  const ranges: CutRange[][] = [];
  if (lo > 1e-4) ranges.push([[0, lo]]);
  if (total - hi > 1e-4) ranges.push([[hi, total]]);
  return ranges;
}

// Intersections are independent of pointer position. Keep them for the duration of a hover,
// and use exactly the same interval selection for the removed piece and the retained pieces.
function prepareTrim(
  doc: CadDocument, target: CadEntity, cuttingEdgeIds?: ReadonlySet<string>,
): ((clickPoint: Point2D, removedOnly: boolean) => { removeIds: string[]; addEntities: CadEntity[] } | null) | null {
  if (isEntityLocked(target, doc)) return null;

  const cutters = doc.entities.filter((e) => {
    if (e.id === target.id) return false;
    if (!isEntityVisible(e, doc)) return false;
    if (cuttingEdgeIds && cuttingEdgeIds.size > 0) return cuttingEdgeIds.has(e.id);
    return e.type !== 'pdfunderlay';
  });

  const cutterPrims = cutters.flatMap((c) => entityToPrimitives(c, doc));
  if (cutterPrims.length === 0) return null;

  // Preserve full entity metadata (colorAci, colorTrueColor, linetypeName, plotStyleName, transparency, groupId, url, annotative) across TRIM!
  const style = {
    ...joinedEntityStyle(target),
    ...(target.cutListMeta ? { cutListMeta: { ...target.cutListMeta } } : {}),
  };

  if (target.type === 'line') {
    const prim = { kind: 'segment' as const, p1: target.p1, p2: target.p2 };
    const cutTs: number[] = [];
    for (const cp of cutterPrims) {
      const hits = intersectPrimitives(prim, cp, false);
      for (const h of hits) {
        const proj = projectPointOnLine(h, target.p1, target.p2);
        cutTs.push(proj.t);
      }
    }
    return (clickPoint, removedOnly) => {
      const clickT = closestPointOnSegment(clickPoint, target.p1, target.p2).t;
      const rem = trimSegmentByParams({ p1: target.p1, p2: target.p2 }, cutTs, clickT, removedOnly);
      if (!rem) return null;
      return {
        removeIds: [target.id],
        addEntities: rem.map((seg, idx) => ({
          ...style,
          id: idx === 0 ? target.id : createId(),
          type: 'line' as const,
          p1: seg.p1,
          p2: seg.p2,
        })),
      };
    };
  }

  if (target.type === 'circle') {
    const prim = { kind: 'circle' as const, center: target.center, radius: target.radius };
    const cutAngles: number[] = [];
    for (const cp of cutterPrims) {
      for (const h of intersectPrimitives(prim, cp, false)) {
        cutAngles.push(angleBetweenPoints(target.center, h));
      }
    }
    return (clickPoint, removedOnly) => {
      const clickAng = angleBetweenPoints(target.center, clickPoint);
      const arc = trimCircleByAngles(target, cutAngles, clickAng);
      if (!arc) return null;
      return {
        removeIds: [target.id],
        addEntities: [
          {
            ...style,
            id: target.id,
            type: 'arc',
            center: arc.center,
            radius: arc.radius,
            startAngle: removedOnly ? arc.endAngle : arc.startAngle,
            endAngle: removedOnly ? arc.startAngle : arc.endAngle,
            clockwise: false,
          },
        ],
      };
    };
  }

  if (target.type === 'arc') {
    const prim = {
      kind: 'arc' as const,
      center: target.center,
      radius: target.radius,
      startAngle: target.startAngle,
      endAngle: target.endAngle,
      clockwise: target.clockwise,
    };
    const cutAngles: number[] = [];
    for (const cp of cutterPrims) {
      for (const h of intersectPrimitives(prim, cp, false)) {
        cutAngles.push(angleBetweenPoints(target.center, h));
      }
    }
    return (clickPoint, removedOnly) => {
      const clickAng = closestPointOnArc(clickPoint, target).angle;
      const rem = trimArcByAngles(target, cutAngles, clickAng, removedOnly);
      if (!rem) return null;
      return {
        removeIds: [target.id],
        addEntities: (target.clockwise ? rem.reverse() : rem).map((a, idx) => ({
          ...style,
          id: idx === 0 ? target.id : createId(),
          type: 'arc' as const,
          center: a.center,
          radius: a.radius,
          // Preserve clockwise orientation so start/end endpoints don't silently flip on associative dimensions!
          startAngle: target.clockwise ? a.endAngle : a.startAngle,
          endAngle: target.clockwise ? a.startAngle : a.endAngle,
          clockwise: Boolean(target.clockwise),
        })),
      };
    };
  }

  if (target.type === 'polyline') {
    // Cumulative arc-length polyline TRIM across ALL segments & bulge arcs (handles corners, stubs, non-intersected clicked spans!)
    const rawPieces = decomposePolyline(target.vertices, target.closed);
    const pieces = rawPieces.filter((pc) =>
      (pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc)) > EPS,
    );
    if (pieces.length === 0) return null;

    const lens: number[] = [];
    const starts: number[] = [];
    let totalLen = 0;
    for (const pc of pieces) {
      starts.push(totalLen);
      const len = pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc);
      lens.push(len);
      totalLen += len;
    }
    if (totalLen < EPS) return null;

    const pieceParamAt = (pc: (typeof pieces)[number], pt: Point2D): number => {
      if (pc.kind === 'line') {
        return Math.max(0, Math.min(1, closestPointOnSegment(pt, pc.p1, pc.p2).t));
      }
      const absSweep = pc.arc.clockwise
        ? arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
        : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
      if (absSweep < EPS) return 0;
      const ang = closestPointOnArc(pt, pc.arc).angle;
      let delta = pc.arc.clockwise
        ? normalizeAngle(pc.arc.startAngle - ang)
        : normalizeAngle(ang - pc.arc.startAngle);
      if (delta > absSweep) {
        delta = TWO_PI - delta < delta - absSweep ? 0 : absSweep;
      }
      return Math.max(0, Math.min(1, delta / absSweep));
    };

    // Collect intersections across EVERY piece along cumulative parameter s in [0, totalLen]
    const rawCuts: number[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i];
      const prim =
        pc.kind === 'line'
          ? { kind: 'segment' as const, p1: pc.p1, p2: pc.p2 }
          : {
              kind: 'arc' as const,
              center: pc.arc.center,
              radius: pc.arc.radius,
              startAngle: pc.arc.startAngle,
              endAngle: pc.arc.endAngle,
              clockwise: pc.arc.clockwise,
            };
      for (const cp of cutterPrims) {
        for (const h of intersectPrimitives(prim, cp, false)) {
          let s = starts[i] + pieceParamAt(pc, h) * lens[i];
          if (target.closed && s >= totalLen - 1e-4) s = 0;
          rawCuts.push(s);
        }
      }
    }

    if (rawCuts.length === 0) return null;
    rawCuts.sort((a, b) => a - b);
    const cuts: number[] = [];
    for (const s of rawCuts) {
      if (cuts.length === 0 || s - cuts[cuts.length - 1] > 1e-4) {
        cuts.push(s);
      }
    }
    if (target.closed && cuts.length >= 2 && totalLen - cuts[cuts.length - 1] + cuts[0] < 1e-4) {
      cuts.pop();
    }

    // Slice a list of contiguous parameter ranges into one PolylineVertex[] (preserving exact arc bulges!)
    const sliceRangesToVerts = (ranges: Array<[number, number]>): PolylineVertex[] => {
      const segs: { p1: Point2D; p2: Point2D; bulge: number }[] = [];
      for (const [lo, hi] of ranges) {
        if (hi - lo < 1e-5) continue;
        for (let i = 0; i < pieces.length; i++) {
          const segStart = starts[i];
          const segEnd = segStart + lens[i];
          if (segEnd <= lo + 1e-5 || segStart >= hi - 1e-5) continue;
          const u0 = Math.max(0, (lo - segStart) / lens[i]);
          const u1 = Math.min(1, (hi - segStart) / lens[i]);
          if (u1 - u0 < 1e-6) continue;
          const pc = pieces[i];
          if (pc.kind === 'line') {
            segs.push({
              p1: { x: pc.p1.x + (pc.p2.x - pc.p1.x) * u0, y: pc.p1.y + (pc.p2.y - pc.p1.y) * u0 },
              p2: { x: pc.p1.x + (pc.p2.x - pc.p1.x) * u1, y: pc.p1.y + (pc.p2.y - pc.p1.y) * u1 },
              bulge: 0,
            });
          } else {
            const sweep = pc.arc.clockwise
              ? -arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
              : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
            const a0 = pc.arc.startAngle + sweep * u0;
            const a1 = pc.arc.startAngle + sweep * u1;
            const subSweep = sweep * (u1 - u0);
            segs.push({
              p1: polarPoint(pc.arc.center, pc.arc.radius, a0),
              p2: polarPoint(pc.arc.center, pc.arc.radius, a1),
              bulge: Math.tan(subSweep / 4),
            });
          }
        }
      }
      if (segs.length === 0) return [];
      const verts: PolylineVertex[] = [];
      for (let i = 0; i < segs.length; i++) {
        const sg = segs[i];
        verts.push({
          x: sg.p1.x,
          y: sg.p1.y,
          ...(Math.abs(sg.bulge) > 1e-7 ? { bulge: sg.bulge } : {}),
        });
      }
      const last = segs[segs.length - 1];
      verts.push({ x: last.p2.x, y: last.p2.y });
      return verts;
    };

    return (clickPoint, removedOnly) => {
      // Locate clickS on closest piece
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < pieces.length; i++) {
        const pc = pieces[i];
        const d =
          pc.kind === 'line'
            ? closestPointOnSegment(clickPoint, pc.p1, pc.p2).dist
            : closestPointOnArc(clickPoint, pc.arc).dist;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      let clickS = starts[bestIdx] + pieceParamAt(pieces[bestIdx], clickPoint) * lens[bestIdx];
      if (target.closed && clickS >= totalLen - 1e-6) clickS = 0;

      const survivingPolys = trimRanges(cuts, totalLen, clickS, !!target.closed, removedOnly)
        .map(sliceRangesToVerts).filter(v => v.length >= 2);
      if (survivingPolys.length === 0) return null;
      const addEntities: PolylineEntity[] = survivingPolys.map((vertices, idx) => ({
        ...style,
        ...(target.width !== undefined ? { width: target.width } : {}),
        id: idx === 0 ? target.id : createId(),
        type: 'polyline',
        vertices,
        closed: false,
      }));
      return { removeIds: [target.id], addEntities };
    };
  }

  if (target.type === 'ellipse') {
    const cuts = intersectEllipseWithPrimitives(target, cutterPrims, false);
    if (cuts.length === 0) return null;
    return (clickPoint, removedOnly) => {
      const clickT = closestEllipseParam(target, clickPoint);
      const { isFull, start, end, sweep } = ellipseSpanInfo(target);

      if (isFull) {
        if (cuts.length < 2) return null;
        const m = cuts.length;
        let startOut = cuts[0];
        let endOut = cuts[m - 1];
        if (clickT >= cuts[0] && clickT <= cuts[m - 1]) {
          for (let i = 0; i < m - 1; i++) {
            if (clickT >= cuts[i] - 1e-5 && clickT <= cuts[i + 1] + 1e-5) {
              startOut = cuts[i + 1];
              endOut = cuts[i];
              break;
            }
          }
        }
        if (arcSweepCCW(startOut, endOut) < 1e-4) return null;
        const trimmed: EllipseEntity = {
          ...style,
          id: target.id,
          type: 'ellipse',
          center: { ...target.center },
          rx: target.rx,
          ry: target.ry,
          rotation: target.rotation,
          startAngle: removedOnly ? endOut : startOut,
          endAngle: removedOnly ? startOut : endOut,
        };
        return { removeIds: [target.id], addEntities: [trimmed] };
      }

      const interior = cuts
        .map((a) => normalizeAngle(a - start))
        .filter((o) => o > 1e-4 && o < sweep - 1e-4)
        .sort((a, b) => a - b);
      if (interior.length === 0) return null;
      const bounds = [0, ...interior, sweep];
      let clickOff = normalizeAngle(clickT - start);
      if (clickOff > sweep) clickOff = TWO_PI - clickOff < clickOff - sweep ? 0 : sweep;
      let k = 0;
      for (let i = 0; i < bounds.length - 1; i++) {
        if (clickOff >= bounds[i] - 1e-5 && clickOff <= bounds[i + 1] + 1e-5) {
          k = i;
          break;
        }
      }
      if (removedOnly) return {
        removeIds: [target.id],
        addEntities: [{ ...target, startAngle: normalizeAngle(start + bounds[k]), endAngle: normalizeAngle(start + bounds[k + 1]) }],
      };
      const addEntities: EllipseEntity[] = [];
      if (bounds[k] > 1e-4) {
        addEntities.push({
          ...style,
          id: target.id,
          type: 'ellipse',
          center: { ...target.center },
          rx: target.rx,
          ry: target.ry,
          rotation: target.rotation,
          startAngle: start,
          endAngle: normalizeAngle(start + bounds[k]),
        });
      }
      if (sweep - bounds[k + 1] > 1e-4) {
        addEntities.push({
          ...style,
          id: addEntities.length === 0 ? target.id : createId(),
          type: 'ellipse',
          center: { ...target.center },
          rx: target.rx,
          ry: target.ry,
          rotation: target.rotation,
          startAngle: normalizeAngle(start + bounds[k + 1]),
          endAngle: end,
        });
      }
      return { removeIds: [target.id], addEntities };
    };
  }

  if (target.type === 'spline') {
    const locator = buildExactSplineArcLocator(target);
    if (!locator) return null;
    const { totalLen, arcLengthOfPoint, arcLengthOfCut } = locator;
    const segs = buildSplineCoarseSegments(target, 64);
    if (segs.length === 0) return null;

    const rawCuts: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const segPrim = { kind: 'segment' as const, p1: segs[i].p1, p2: segs[i].p2 };
      for (const cp of cutterPrims) {
        const hits = intersectPrimitives(segPrim, cp, false);
        if (hits.length === 0) continue;
        let signedDist: ((p: Point2D) => number) | undefined;
        if (cp.kind === 'segment') {
          const dx = cp.p2.x - cp.p1.x;
          const dy = cp.p2.y - cp.p1.y;
          const len = Math.hypot(dx, dy);
          if (len > EPS) {
            const nx = -dy / len;
            const ny = dx / len;
            signedDist = (p) => (p.x - cp.p1.x) * nx + (p.y - cp.p1.y) * ny;
          }
        } else if (cp.kind === 'circle' || cp.kind === 'arc') {
          const c = cp.center;
          const r = cp.radius;
          signedDist = (p) => dist(p, c) - r;
        }
        for (const h of hits) {
          let s = arcLengthOfCut(h, signedDist);
          if (target.closed && s >= totalLen - 1e-4) s = 0;
          rawCuts.push(s);
        }
      }
    }
    if (rawCuts.length === 0) return null;
    rawCuts.sort((a, b) => a - b);
    const cuts: number[] = [];
    for (const s of rawCuts) {
      if (cuts.length === 0 || s - cuts[cuts.length - 1] > 1e-4) cuts.push(s);
    }
    if (target.closed && cuts.length >= 2 && totalLen - cuts[cuts.length - 1] + cuts[0] < 1e-4) {
      cuts.pop();
    }

    return (clickPoint, removedOnly) => {
      const clickS = arcLengthOfPoint(clickPoint);
      const survivingPieces = trimRanges(cuts, totalLen, clickS, !!target.closed, removedOnly)
        .map(ranges => extractSplineByArcRanges(target, ranges)).filter((g): g is SplineGeomResult => !!g);
      if (survivingPieces.length === 0) return null;
      const addEntities: SplineEntity[] = survivingPieces.map((geom, idx) =>
        applySplineGeomToStyle(style, idx === 0 ? target.id : createId(), geom),
      );
      return { removeIds: [target.id], addEntities };
    };
  }

  return null;
}

export interface CurveEditPreview {
  piece: CadEntity;
  stop?: Point2D;
}

function openEnds(e: CadEntity) {
  switch (e.type) {
    case 'line': return { start: e.p1, end: e.p2 };
    case 'arc': return arcEndpoints(e);
    case 'ellipse': {
      const { start, end } = ellipseSpanInfo(e);
      return { start: pointOnEllipse(e, start), end: pointOnEllipse(e, end) };
    }
    case 'polyline': return e.vertices.length < 2 ? null : { start: e.vertices[0], end: e.vertices[e.vertices.length - 1] };
    case 'spline': {
      const start = splineEndTangentRay(e, true), end = splineEndTangentRay(e, false);
      return start && end ? { start: start.point, end: end.point } : null;
    }
    default: return null;
  }
}

/** From an actual EXTEND result, isolate the newly added span. Spline extensions follow the end tangent. */
function extensionSpan(target: CadEntity, result: CadEntity, atStart: boolean, from: Point2D): CurveEditPreview | null {
  const ends = openEnds(result);
  if (!ends) return null;
  const stop = atStart ? ends.start : ends.end;
  if (target.type === 'ellipse' && result.type === 'ellipse') {
    const old = ellipseSpanInfo(target);
    return { stop, piece: { ...result, ...(atStart ? { endAngle: old.start } : { startAngle: old.end }) } };
  }
  if (target.type === 'arc' && result.type === 'arc') {
    // At the zero seam a sub-nanoradian preview can normalize to a full circle.
    // Use its chord for the overlay only, keeping the exact arc in the drawing.
    const angle = atStart ? 'startAngle' : 'endAngle';
    if (normalizeAngle(target[angle]) === normalizeAngle(result[angle])) {
      return { stop, piece: { ...joinedEntityStyle(target), id: target.id, type: 'line', p1: from, p2: stop } };
    }
    return { stop, piece: { ...result, ...(atStart ? { endAngle: target.startAngle } : { startAngle: target.endAngle }) } };
  }
  if (target.type === 'polyline') {
    const v = target.vertices;
    const i = atStart ? 0 : v.length - 2;
    const bulge = v[i].bulge ?? 0;
    const arc = Math.abs(bulge) > 1e-7 && bulgeToArc(v[i], v[i + 1], bulge);
    if (arc) {
      const angle = angleBetweenPoints(arc.center, stop);
      return { stop, piece: { ...joinedEntityStyle(target), id: target.id, type: 'arc', ...arc,
        startAngle: atStart ? angle : arc.endAngle, endAngle: atStart ? arc.startAngle : angle } };
    }
  }
  return { stop, piece: { ...joinedEntityStyle(target), id: target.id, type: 'line', p1: from, p2: stop } };
}

/** One picker per hovered target. Even on a large drawing, compute EXTEND at most once per end. */
export function prepareCurveEdit(
  doc: CadDocument, target: CadEntity, operation: 'TRIM' | 'EXTEND', edges?: ReadonlySet<string>,
): ((point: Point2D) => CurveEditPreview | null) | null {
  if (operation === 'TRIM') {
    const trim = prepareTrim(doc, target, edges);
    if (!trim) return null;
    return point => {
      const piece = trim(point, true)?.addEntities[0];
      return piece ? { piece } : null;
    };
  }
  if (isClosedCurveEntity(target)) return null;
  const ends = openEnds(target);
  if (!ends) return null;
  const cache: (CurveEditPreview | null | undefined)[] = [];
  return point => {
    const atStart = dist(point, ends.start) < dist(point, ends.end);
    const index = atStart ? 0 : 1;
    const cached = cache[index];
    if (cached !== undefined) return cached;
    const result = extendEntityAtPoint(doc, target, point, edges);
    return cache[index] = result && extensionSpan(target, result, atStart, atStart ? ends.start : ends.end);
  };
}

/**
 * Perform AutoCAD EXTEND on `target` entity near `clickPoint` toward nearest boundary intersection.
 */
/** EXTEND one object. An extended wide polyline end keeps the end segment's width. */
export function extendEntityAtPoint(
  doc: CadDocument,
  target: CadEntity,
  clickPoint: Point2D,
  boundaryIds?: ReadonlySet<string>,
): CadEntity | null {
  const res = extendEntityAtPointRaw(doc, target, clickPoint, boundaryIds);
  if (!res || res.type !== 'polyline' || target.type !== 'polyline' || !polylineHasWidth(target)) return res;
  return transferPolylineWidths([target], res);
}

function extendEntityAtPointRaw(
  doc: CadDocument,
  target: CadEntity,
  clickPoint: Point2D,
  boundaryIds?: ReadonlySet<string>,
): CadEntity | null {
  if (isEntityLocked(target, doc)) return null;

  const boundaries = doc.entities.filter((e) => {
    if (e.id === target.id) return false;
    if (!isEntityVisible(e, doc)) return false;
    if (boundaryIds && boundaryIds.size > 0) return boundaryIds.has(e.id);
    return e.type !== 'pdfunderlay';
  });
  const boundaryPrims = boundaries.flatMap((b) => entityToPrimitives(b, doc));
  if (boundaryPrims.length === 0) return null;

  if (target.type === 'line') {
    const prim = { kind: 'segment' as const, p1: target.p1, p2: target.p2 };
    const params: number[] = [];
    for (const bp of boundaryPrims) {
      for (const h of intersectPrimitives(prim, bp, true)) {
        params.push(projectPointOnLine(h, target.p1, target.p2).t);
      }
    }
    const extendEnd: 1 | 2 = dist(clickPoint, target.p1) < dist(clickPoint, target.p2) ? 1 : 2;
    const ext = extendSegmentByParams({ p1: target.p1, p2: target.p2 }, extendEnd, params);
    if (!ext) return null;
    const updated = cloneEntity(target);
    updated.p1 = ext.p1;
    updated.p2 = ext.p2;
    return updated;
  }

  if (target.type === 'arc') {
    const prim = {
      kind: 'arc' as const,
      center: target.center,
      radius: target.radius,
      startAngle: target.startAngle,
      endAngle: target.endAngle,
      clockwise: target.clockwise,
    };
    const angles: number[] = [];
    for (const bp of boundaryPrims) {
      for (const h of intersectPrimitives(prim, bp, true)) {
        angles.push(angleBetweenPoints(target.center, h));
      }
    }
    const { start, end } = arcEndpoints(target);
    const extendStart = dist(clickPoint, start) < dist(clickPoint, end);
    const ext = extendArcByAngles(target, extendStart, angles);
    if (!ext) return null;
    const updated = cloneEntity(target);
    updated.startAngle = ext.startAngle;
    updated.endAngle = ext.endAngle;
    updated.clockwise = Boolean(ext.clockwise);
    return updated;
  }

  if (target.type === 'polyline' && !target.closed && target.vertices.length >= 2) {
    const first = target.vertices[0];
    const lastIdx = target.vertices.length - 1;
    const last = target.vertices[lastIdx];
    const extendStart = dist(clickPoint, first) < dist(clickPoint, last);
    const segBulge = extendStart ? (first.bulge ?? 0) : (target.vertices[lastIdx - 1].bulge ?? 0);
    if (Math.abs(segBulge) > 1e-7) {
      const arcStart = extendStart ? first : target.vertices[lastIdx - 1];
      const arcEnd = extendStart ? target.vertices[1] : last;
      const arc = bulgeToArc(arcStart, arcEnd, segBulge);
      if (!arc) return null;
      const prim = {
        kind: 'arc' as const,
        center: arc.center,
        radius: arc.radius,
        startAngle: arc.startAngle,
        endAngle: arc.endAngle,
        clockwise: arc.clockwise,
      };
      const angles: number[] = [];
      for (const bp of boundaryPrims) {
        for (const h of intersectPrimitives(prim, bp, true)) {
          angles.push(angleBetweenPoints(arc.center, h));
        }
      }
      const ext = extendArcByAngles(arc, extendStart, angles);
      if (!ext) return null;
      const newBulge = arcToBulge(ext.startAngle, ext.endAngle, Boolean(ext.clockwise));
      if (!Number.isFinite(newBulge)) return null;
      const newPt = polarPoint(ext.center, ext.radius, extendStart ? ext.startAngle : ext.endAngle);
      const updated = cloneEntity(target);
      if (extendStart) {
        updated.vertices[0] = { ...updated.vertices[0], x: newPt.x, y: newPt.y, bulge: newBulge };
      } else {
        updated.vertices[lastIdx - 1] = { ...updated.vertices[lastIdx - 1], bulge: newBulge };
        updated.vertices[lastIdx] = { ...updated.vertices[lastIdx], x: newPt.x, y: newPt.y };
      }
      return updated;
    }
    const segP1 = extendStart ? target.vertices[1] : target.vertices[lastIdx - 1];
    const segP2 = extendStart ? first : last;
    const prim = { kind: 'segment' as const, p1: segP1, p2: segP2 };
    const params: number[] = [];
    for (const bp of boundaryPrims) {
      for (const h of intersectPrimitives(prim, bp, true)) {
        params.push(projectPointOnLine(h, segP1, segP2).t);
      }
    }
    const ext = extendSegmentByParams({ p1: segP1, p2: segP2 }, 2, params);
    if (!ext) return null;
    const updated = cloneEntity(target);
    if (extendStart) {
      updated.vertices[0] = { ...updated.vertices[0], x: ext.p2.x, y: ext.p2.y };
    } else {
      updated.vertices[lastIdx] = { ...updated.vertices[lastIdx], x: ext.p2.x, y: ext.p2.y };
    }
    return updated;
  }

  if (target.type === 'ellipse') {
    const { isFull, start, end, sweep } = ellipseSpanInfo(target);
    if (isFull) return null;
    const angles = intersectEllipseWithPrimitives(target, boundaryPrims, true);
    if (angles.length === 0) return null;
    const startPt = pointOnEllipse(target, start);
    const endPt = pointOnEllipse(target, end);
    const extendStart = dist(clickPoint, startPt) < dist(clickPoint, endPt);
    const gap = TWO_PI - sweep;
    let bestAngle: number | null = null;
    let bestDelta = Infinity;
    for (const a of angles) {
      const delta = extendStart ? normalizeAngle(start - a) : normalizeAngle(a - end);
      if (delta > 1e-4 && delta < gap - 1e-4 && delta < bestDelta) {
        bestDelta = delta;
        bestAngle = a;
      }
    }
    if (bestAngle === null) return null;
    const updated = cloneEntity(target);
    if (extendStart) updated.startAngle = bestAngle;
    else updated.endAngle = bestAngle;
    return updated;
  }

  if (target.type === 'spline' && !target.closed) {
    const startRay = splineEndTangentRay(target, true);
    const endRay = splineEndTangentRay(target, false);
    if (!startRay || !endRay) return null;
    const extendStart = dist(clickPoint, startRay.point) < dist(clickPoint, endRay.point);
    const ray = extendStart ? startRay : endRay;
    // Ray segment of unit length from endpoint along exact outward end tangent
    const rayEnd = { x: ray.point.x + ray.dir.x, y: ray.point.y + ray.dir.y };
    const prim = { kind: 'segment' as const, p1: ray.point, p2: rayEnd };
    let bestDelta = Infinity;
    for (const bp of boundaryPrims) {
      for (const h of intersectPrimitives(prim, bp, true)) {
        const t = projectPointOnLine(h, ray.point, rayEnd).t;
        if (t > 1e-4 && t < bestDelta) bestDelta = t;
      }
    }
    if (!Number.isFinite(bestDelta) || bestDelta <= 1e-4) return null;
    const geom = extendSplineGeomByLength(target, extendStart, bestDelta);
    if (!geom) return null;
    const updated = cloneEntity(target);
    updated.points = geom.points;
    updated.closed = false;
    updated.mode = geom.mode;
    updated.degree = geom.degree;
    if (geom.knots) updated.knots = geom.knots;
    else delete updated.knots;
    if (geom.weights) updated.weights = geom.weights;
    else delete updated.weights;
    return updated;
  }

  return null;
}

export type OffsetEntityStatus = 'ok' | 'self-intersecting' | 'no-room' | 'unsupported';

export interface OffsetEntityResult {
  status: OffsetEntityStatus;
  entities: CadEntity[];
}

/** Perform CAD OFFSET on an entity, returning all non-self-intersecting result parts and status. */
/** OFFSET one object. The copy of a wide or tapered polyline keeps the widths of the segments it follows. */
export function offsetEntityDetailed(
  entity: CadEntity,
  distance: number,
  sidePoint: Point2D,
): OffsetEntityResult {
  const res = offsetEntityDetailedRaw(entity, distance, sidePoint);
  if (entity.type !== 'polyline' || !polylineHasWidth(entity)) return res;
  // The copy lies `distance` beside the source: read the widths off the source moved onto the copy's side.
  return { ...res, entities: res.entities.map((e) => (e.type === 'polyline' ? offsetWidths(entity, e) : e)) };
}

/** Widths for an offset copy: segment i of the copy follows segment i of the source when the counts match. */
function offsetWidths(src: PolylineEntity, copy: PolylineEntity): PolylineEntity {
  const sameShape = copy.vertices.length === src.vertices.length && copy.closed === src.closed;
  if (!sameShape) return transferPolylineWidths([src], copy);
  const vertices = copy.vertices.map((v, i) => {
    const { startWidth, endWidth } = src.vertices[i];
    const { startWidth: _s, endWidth: _e, ...rest } = v;
    return startWidth === undefined && endWidth === undefined ? rest : { ...rest, startWidth, endWidth };
  });
  return { ...copy, vertices, ...(src.width ? { width: src.width } : {}) };
}

function offsetEntityDetailedRaw(
  entity: CadEntity,
  distance: number,
  sidePoint: Point2D,
): OffsetEntityResult {
  if (!(distance > 1e-6) || !Number.isFinite(distance)) return { status: 'unsupported', entities: [] };
  const copy = stripFilletMemory(cloneEntity(entity, true));

  if (copy.type === 'line') {
    const res = offsetSegment({ p1: copy.p1, p2: copy.p2 }, distance, sidePoint);
    copy.p1 = res.p1;
    copy.p2 = res.p2;
    return { status: 'ok', entities: [copy] };
  }
  if (copy.type === 'circle') {
    const res = offsetCircle(copy, distance, sidePoint);
    if (!res) return { status: 'no-room', entities: [] };
    copy.radius = res.radius;
    return { status: 'ok', entities: [copy] };
  }
  if (copy.type === 'arc') {
    const res = offsetArc(copy, distance, sidePoint);
    if (!res) return { status: 'no-room', entities: [] };
    copy.radius = res.radius;
    return { status: 'ok', entities: [copy] };
  }
  if (copy.type === 'polyline') {
    const res = offsetPolylineDetailed(copy.vertices, copy.closed, distance, sidePoint);
    if (res.status !== 'ok' || res.polylines.length === 0) {
      return {
        status: res.status === 'invalid' ? 'unsupported' : res.status,
        entities: [],
      };
    }
    const entities: CadEntity[] = res.polylines.map((part, idx) => {
      const ent = idx === 0 ? copy : (cloneEntity(entity, true) as PolylineEntity);
      ent.vertices = part.vertices;
      ent.closed = part.closed;
      return ent;
    });
    return { status: 'ok', entities };
  }
  if (copy.type === 'ellipse') {
    const cosR = Math.cos(copy.rotation);
    const sinR = Math.sin(copy.rotation);
    const dx = sidePoint.x - copy.center.x;
    const dy = sidePoint.y - copy.center.y;
    // Transform sidePoint into ellipse local coordinates to test exact inside vs outside: (lx/rx)^2 + (ly/ry)^2
    const lx = dx * cosR + dy * sinR;
    const ly = -dx * sinR + dy * cosR;
    const normSq = (lx / Math.max(1e-9, copy.rx)) ** 2 + (ly / Math.max(1e-9, copy.ry)) ** 2;
    const sign = normSq >= 1 ? 1 : -1;
    // Special case: true circle-shaped ellipse stays an exact ellipse
    if (Math.abs(copy.rx - copy.ry) <= 1e-6) {
      const nr = copy.rx + sign * distance;
      if (nr <= 1e-4) return { status: 'no-room', entities: [] };
      copy.rx = nr;
      copy.ry = nr;
      return { status: 'ok', entities: [copy] };
    }
    // True parallel offset curve of an ellipse (exact distance along analytical outward/inward unit normal,
    // with exact closed-form swallowtail trimming whenever inward offset exceeds minimum curvature radius b^2/a!)
    const isFull =
      copy.startAngle === undefined ||
      copy.endAngle === undefined ||
      Math.abs(copy.endAngle - copy.startAngle) >= TWO_PI - 1e-4;
    if (sign < 0 && distance >= Math.min(copy.rx, copy.ry) - 1e-4) return { status: 'no-room', entities: [] };

    // Work in a canonical major-axis-along-X frame (a >= b) so closed-form swallowtail trimming applies uniformly
    const swapAxes = copy.ry > copy.rx;
    const a = swapAxes ? copy.ry : copy.rx;
    const b = swapAxes ? copy.rx : copy.ry;
    const effRot = swapAxes ? copy.rotation + Math.PI * 0.5 : copy.rotation;
    const cR = Math.cos(effRot);
    const sR = Math.sin(effRot);

    const evalOffsetPt = (t: number): Point2D => {
      const ct = Math.cos(t);
      const st = Math.sin(t);
      const px = a * ct;
      const py = b * st;
      const nx = ct / a;
      const ny = st / b;
      const nLen = Math.hypot(nx, ny) || 1;
      const ox = px + sign * distance * (nx / nLen);
      const oy = py + sign * distance * (ny / nLen);
      return {
        x: copy.center.x + ox * cR - oy * sR,
        y: copy.center.y + ox * sR + oy * cR,
      };
    };

    const verts: PolylineVertex[] = [];
    const minCurvR = (b * b) / Math.max(1e-9, a);
    if (isFull && sign < 0 && distance > minCurvR + 1e-9) {
      // Exact cusp parameter where upper & lower parallel branches meet on the major axis (oy(t_c) = 0)
      const cosSq = Math.max(0, Math.min(1, ((a * a) / (a * a - b * b)) * (1 - (distance * distance) / (b * b))));
      const tc = Math.acos(Math.sqrt(cosSq));
      const branchSteps = 48;
      // Upper branch: t in [tc, pi - tc]
      for (let i = 0; i <= branchSteps; i++) {
        const t = tc + ((Math.PI - 2 * tc) * i) / branchSteps;
        verts.push(evalOffsetPt(t));
      }
      // Lower branch: t in [pi + tc, 2*pi - tc] (skip duplicate cusp endpoints)
      for (let i = 1; i < branchSteps; i++) {
        const t = Math.PI + tc + ((Math.PI - 2 * tc) * i) / branchSteps;
        verts.push(evalOffsetPt(t));
      }
    } else {
      const shift = swapAxes ? -Math.PI * 0.5 : 0;
      const startA = isFull ? 0 : normalizeAngle(copy.startAngle! + shift);
      const sweep = isFull ? TWO_PI : arcSweepCCW(copy.startAngle!, copy.endAngle!);
      const steps = Math.max(24, Math.round((sweep / TWO_PI) * 96));
      for (let i = 0; i <= (isFull ? steps - 1 : steps); i++) {
        const t = startA + (sweep * i) / steps;
        verts.push(evalOffsetPt(t));
      }
    }
    if (verts.length < 2) return { status: 'no-room', entities: [] };
    return {
      status: 'ok',
      entities: [
        {
          id: createId(),
          type: 'polyline',
          layer: copy.layer,
          color: copy.color,
          linetype: copy.linetype,
          lineweight: copy.lineweight,
          ltscale: copy.ltscale,
          visible: copy.visible,
          ...(copy.transparency !== undefined ? { transparency: copy.transparency } : {}),
          ...(copy.url !== undefined ? { url: copy.url } : {}),
          ...(copy.annotative !== undefined ? { annotative: copy.annotative } : {}),
          vertices: verts,
          closed: isFull,
        },
      ],
    };
  }
  if (copy.type === 'spline') {
    const sampled = sampleSplineEntity(copy, 16);
    if (sampled.length < 2) return { status: 'unsupported', entities: [] };
    const res = offsetPolylineDetailed(
      sampled.map((p) => ({ x: p.x, y: p.y })),
      copy.closed,
      distance,
      sidePoint,
    );
    if (res.status !== 'ok' || res.polylines.length === 0) {
      return {
        status: res.status === 'invalid' ? 'unsupported' : res.status,
        entities: [],
      };
    }
    return {
      status: 'ok',
      entities: res.polylines.map((part) => ({
        id: createId(),
        type: 'polyline',
        layer: copy.layer,
        color: copy.color,
        linetype: copy.linetype,
        lineweight: copy.lineweight,
        ltscale: copy.ltscale,
        visible: copy.visible,
        ...(copy.transparency !== undefined ? { transparency: copy.transparency } : {}),
        ...(copy.url !== undefined ? { url: copy.url } : {}),
        ...(copy.annotative !== undefined ? { annotative: copy.annotative } : {}),
        vertices: part.vertices,
        closed: part.closed,
      })),
    };
  }
  return { status: 'unsupported', entities: [] };
}

/** Perform CAD OFFSET on an entity (returns primary result entity or null; use `offsetEntityDetailed` for multi-part splits). */
export function offsetEntity(
  entity: CadEntity,
  distance: number,
  sidePoint: Point2D,
): CadEntity | null {
  const res = offsetEntityDetailed(entity, distance, sidePoint);
  return res.status === 'ok' && res.entities.length > 0 ? res.entities[0] : null;
}

/** Perform AutoCAD FILLET on two Line entities */
export function filletTwoLines(
  line1: LineEntity,
  line2: LineEntity,
  radius: number,
  click1: Point2D,
  click2: Point2D,
): { updated1: LineEntity; updated2: LineEntity; arc: ArcEntity | null } | null {
  const res = computeFilletLines(
    { p1: line1.p1, p2: line1.p2 },
    { p1: line2.p1, p2: line2.p2 },
    radius,
    click1,
    click2,
  );
  if (!res) return null;
  const orientSeg = (orig: LineEntity, seg: { p1: Point2D; p2: Point2D }): { p1: Point2D; p2: Point2D } => {
    const dot = (orig.p2.x - orig.p1.x) * (seg.p2.x - seg.p1.x) + (orig.p2.y - orig.p1.y) * (seg.p2.y - seg.p1.y);
    return dot < 0 ? { p1: seg.p2, p2: seg.p1 } : seg;
  };
  const s1 = orientSeg(line1, res.seg1);
  const s2 = orientSeg(line2, res.seg2);
  const updated1 = cloneEntity(line1);
  updated1.p1 = s1.p1;
  updated1.p2 = s1.p2;
  const updated2 = cloneEntity(line2);
  updated2.p1 = s2.p1;
  updated2.p2 = s2.p2;
  const arc: ArcEntity | null = res.arc
    ? {
        id: createId(),
        type: 'arc',
        layer: line1.layer,
        color: line1.color,
        linetype: line1.linetype,
        lineweight: line1.lineweight,
        ltscale: line1.ltscale,
        center: res.arc.center,
        radius: res.arc.radius,
        startAngle: res.arc.startAngle,
        endAngle: res.arc.endAngle,
        clockwise: false,
      }
    : null;
  return { updated1, updated2, arc };
}

/** Perform AutoCAD FILLET between a Line entity and an Arc entity */
export function filletLineAndArc(
  line: LineEntity,
  arcEnt: ArcEntity,
  radius: number,
  clickLine: Point2D,
  clickArc: Point2D,
): { updatedLine: LineEntity; updatedArc: ArcEntity; filletArc: ArcEntity | null } | null {
  const res = computeFilletLineArc(
    { p1: line.p1, p2: line.p2 },
    {
      center: arcEnt.center,
      radius: arcEnt.radius,
      startAngle: arcEnt.startAngle,
      endAngle: arcEnt.endAngle,
      clockwise: arcEnt.clockwise,
    },
    radius,
    clickLine,
    clickArc,
  );
  if (!res) return null;
  const dot = (line.p2.x - line.p1.x) * (res.seg.p2.x - res.seg.p1.x) + (line.p2.y - line.p1.y) * (res.seg.p2.y - res.seg.p1.y);
  const s = dot < 0 ? { p1: res.seg.p2, p2: res.seg.p1 } : res.seg;
  const updatedLine = cloneEntity(line);
  updatedLine.p1 = s.p1;
  updatedLine.p2 = s.p2;
  const updatedArc = cloneEntity(arcEnt);
  updatedArc.center = res.trimmedArc.center;
  updatedArc.radius = res.trimmedArc.radius;
  updatedArc.startAngle = res.trimmedArc.startAngle;
  updatedArc.endAngle = res.trimmedArc.endAngle;
  updatedArc.clockwise = false;
  const filletArc: ArcEntity | null = res.filletArc
    ? {
        id: createId(),
        type: 'arc',
        layer: line.layer,
        color: line.color,
        linetype: line.linetype,
        lineweight: line.lineweight,
        ltscale: line.ltscale,
        center: res.filletArc.center,
        radius: res.filletArc.radius,
        startAngle: res.filletArc.startAngle,
        endAngle: res.filletArc.endAngle,
        clockwise: false,
      }
    : null;
  return { updatedLine, updatedArc, filletArc };
}

/** Perform FILLET between a Line entity and a Circle entity (circle is never trimmed) */
export function filletLineAndCircle(
  line: LineEntity,
  circle: CircleEntity,
  radius: number,
  clickLine: Point2D,
  clickCircle: Point2D,
): { updatedLine: LineEntity; filletArc: ArcEntity } | null {
  const res = computeFilletLineCircle(
    { p1: line.p1, p2: line.p2 },
    { center: circle.center, radius: circle.radius },
    radius,
    clickLine,
    clickCircle,
  );
  if (!res) return null;
  const dot = (line.p2.x - line.p1.x) * (res.seg.p2.x - res.seg.p1.x) + (line.p2.y - line.p1.y) * (res.seg.p2.y - res.seg.p1.y);
  const s = dot < 0 ? { p1: res.seg.p2, p2: res.seg.p1 } : res.seg;
  const updatedLine = cloneEntity(line);
  updatedLine.p1 = s.p1;
  updatedLine.p2 = s.p2;
  const filletArc: ArcEntity = {
    id: createId(),
    type: 'arc',
    layer: line.layer,
    color: line.color,
    linetype: line.linetype,
    lineweight: line.lineweight,
    ltscale: line.ltscale,
    center: res.filletArc.center,
    radius: res.filletArc.radius,
    startAngle: res.filletArc.startAngle,
    endAngle: res.filletArc.endAngle,
    clockwise: false,
  };
  return { updatedLine, filletArc };
}

/** Perform FILLET between two circular entities (circle-circle, arc-circle, circle-arc, or arc-arc) */
export function filletTwoCurves(
  e1: ArcEntity | CircleEntity,
  e2: ArcEntity | CircleEntity,
  radius: number,
  click1: Point2D,
  click2: Point2D,
): { updated1: ArcEntity | null; updated2: ArcEntity | null; filletArc: ArcEntity | null } | null {
  const toInput = (e: ArcEntity | CircleEntity): FilletRoundInput =>
    e.type === 'circle'
      ? { kind: 'circle', center: e.center, radius: e.radius }
      : {
          kind: 'arc',
          center: e.center,
          radius: e.radius,
          startAngle: e.startAngle,
          endAngle: e.endAngle,
          clockwise: e.clockwise,
        };
  const res = computeFilletTwoCirclesOrArcs(toInput(e1), toInput(e2), radius, click1, click2);
  if (!res) return null;
  const applyArc = (orig: ArcEntity | CircleEntity, next: { center: Point2D; radius: number; startAngle: number; endAngle: number } | null): ArcEntity | null => {
    if (!next || orig.type !== 'arc') return null;
    const copy = cloneEntity(orig);
    copy.center = next.center;
    copy.radius = next.radius;
    copy.startAngle = next.startAngle;
    copy.endAngle = next.endAngle;
    copy.clockwise = false;
    return copy;
  };
  const updated1 = applyArc(e1, res.updated1);
  const updated2 = applyArc(e2, res.updated2);
  const filletArc: ArcEntity | null = res.filletArc
    ? {
        id: createId(),
        type: 'arc',
        layer: e1.layer,
        color: e1.color,
        linetype: e1.linetype,
        lineweight: e1.lineweight,
        ltscale: e1.ltscale,
        center: res.filletArc.center,
        radius: res.filletArc.radius,
        startAngle: res.filletArc.startAngle,
        endAngle: res.filletArc.endAngle,
        clockwise: false,
      }
    : null;
  return { updated1, updated2, filletArc };
}

/** Perform AutoCAD CHAMFER on two Line entities */
export function chamferTwoLines(
  line1: LineEntity,
  line2: LineEntity,
  d1: number,
  d2: number,
  click1: Point2D,
  click2: Point2D,
): { updated1: LineEntity; updated2: LineEntity; chamfer: LineEntity | null } | null {
  const res = computeChamferLines(
    { p1: line1.p1, p2: line1.p2 },
    { p1: line2.p1, p2: line2.p2 },
    d1,
    d2,
    click1,
    click2,
  );
  if (!res) return null;
  const orientSeg = (orig: LineEntity, seg: { p1: Point2D; p2: Point2D }): { p1: Point2D; p2: Point2D } => {
    const dot = (orig.p2.x - orig.p1.x) * (seg.p2.x - seg.p1.x) + (orig.p2.y - orig.p1.y) * (seg.p2.y - seg.p1.y);
    return dot < 0 ? { p1: seg.p2, p2: seg.p1 } : seg;
  };
  const s1 = orientSeg(line1, res.seg1);
  const s2 = orientSeg(line2, res.seg2);
  const updated1 = cloneEntity(line1);
  updated1.p1 = s1.p1;
  updated1.p2 = s1.p2;
  const updated2 = cloneEntity(line2);
  updated2.p1 = s2.p1;
  updated2.p2 = s2.p2;
  const chamfer: LineEntity | null = res.chamferLine
    ? {
        id: createId(),
        type: 'line',
        layer: line1.layer,
        color: line1.color,
        linetype: line1.linetype,
        lineweight: line1.lineweight,
        ltscale: line1.ltscale,
        p1: res.chamferLine.p1,
        p2: res.chamferLine.p2,
      }
    : null;
  return { updated1, updated2, chamfer };
}

type PolylinePiece = ReturnType<typeof decomposePolyline>[number];

function buildPolylineArcLengthTable(entity: PolylineEntity): {
  pieces: PolylinePiece[];
  starts: number[];
  lens: number[];
  totalLen: number;
  paramOfPoint: (pt: Point2D) => number;
} | null {
  const rawPieces = decomposePolyline(entity.vertices, entity.closed);
  const pieces = rawPieces.filter((pc) => (pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc)) > EPS);
  if (pieces.length === 0) return null;
  const lens: number[] = [];
  const starts: number[] = [];
  let totalLen = 0;
  for (const pc of pieces) {
    starts.push(totalLen);
    const len = pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc);
    lens.push(len);
    totalLen += len;
  }
  if (totalLen < EPS) return null;

  const paramOfPoint = (pt: Point2D): number => {
    let bestS = 0;
    let bestD = Infinity;
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i];
      if (pc.kind === 'line') {
        const cp = closestPointOnSegment(pt, pc.p1, pc.p2);
        if (cp.dist < bestD) {
          bestD = cp.dist;
          bestS = starts[i] + Math.max(0, Math.min(1, cp.t)) * lens[i];
        }
      } else {
        const cp = closestPointOnArc(pt, pc.arc);
        if (cp.dist < bestD) {
          bestD = cp.dist;
          const absSweep = pc.arc.clockwise
            ? arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
            : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
          let delta = pc.arc.clockwise
            ? normalizeAngle(pc.arc.startAngle - cp.angle)
            : normalizeAngle(cp.angle - pc.arc.startAngle);
          if (delta > absSweep) delta = TWO_PI - delta < delta - absSweep ? 0 : absSweep;
          bestS = starts[i] + (absSweep > EPS ? Math.max(0, Math.min(1, delta / absSweep)) : 0) * lens[i];
        }
      }
    }
    return entity.closed && bestS >= totalLen - 1e-6 ? 0 : bestS;
  };

  return { pieces, starts, lens, totalLen, paramOfPoint };
}

// Absolute distance in drawing units. A fraction of a long curve can be a real part.
const BREAK_EPS = 1e-6;

function slicePolylinePiecesToVerts(
  pieces: readonly PolylinePiece[],
  starts: readonly number[],
  lens: readonly number[],
  ranges: ReadonlyArray<[number, number]>,
  minLength = 1e-5,
): PolylineVertex[] {
  const segs: { p1: Point2D; p2: Point2D; bulge: number }[] = [];
  for (const [lo, hi] of ranges) {
    if (hi - lo < minLength) continue;
    for (let i = 0; i < pieces.length; i++) {
      const segStart = starts[i];
      const segEnd = segStart + lens[i];
      if (Math.min(segEnd, hi) - Math.max(segStart, lo) <= minLength) continue;
      const u0 = Math.max(0, (lo - segStart) / lens[i]);
      const u1 = Math.min(1, (hi - segStart) / lens[i]);
      const pc = pieces[i];
      if (pc.kind === 'line') {
        segs.push({
          p1: { x: pc.p1.x + (pc.p2.x - pc.p1.x) * u0, y: pc.p1.y + (pc.p2.y - pc.p1.y) * u0 },
          p2: { x: pc.p1.x + (pc.p2.x - pc.p1.x) * u1, y: pc.p1.y + (pc.p2.y - pc.p1.y) * u1 },
          bulge: 0,
        });
      } else {
        const sweep = pc.arc.clockwise
          ? -arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
          : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
        const a0 = pc.arc.startAngle + sweep * u0;
        const a1 = pc.arc.startAngle + sweep * u1;
        segs.push({
          p1: polarPoint(pc.arc.center, pc.arc.radius, a0),
          p2: polarPoint(pc.arc.center, pc.arc.radius, a1),
          bulge: Math.tan((sweep * (u1 - u0)) / 4),
        });
      }
    }
  }
  if (segs.length === 0) return [];
  const verts: PolylineVertex[] = segs.map((sg) => ({
    x: sg.p1.x,
    y: sg.p1.y,
    ...(Math.abs(sg.bulge) > 1e-7 ? { bulge: sg.bulge } : {}),
  }));
  verts.push({ x: segs[segs.length - 1].p2.x, y: segs[segs.length - 1].p2.y });
  return verts;
}

/** Compare projected cuts by distance around the loop, including across its seam. */
function sameClosedCut(gap: number, length: number, tolerance: number): boolean {
  return Math.min(gap, length - gap) <= Math.max(1e-4, tolerance);
}

/**
 * Split at an interior point or remove the span between distinct cuts.
 * null rejects a cut (including a repeated endpoint). Only [] removes the whole object.
 */
export function breakEntityAtPoints(
  entity: CadEntity,
  p1: Point2D,
  p2: Point2D,
  // BREAK requires distinct cuts on closed curves. Omit for single-point splits (BREAKATPOINT).
  closedPointTolerance?: number,
): CadEntity[] | null {
  const style = {
    ...joinedEntityStyle(entity),
    ...(entity.cutListMeta ? { cutListMeta: { ...entity.cutListMeta } } : {}),
  };

  if (entity.type === 'line') {
    const t1 = closestPointOnSegment(p1, entity.p1, entity.p2).t;
    const t2 = closestPointOnSegment(p2, entity.p1, entity.p2).t;
    const lo = Math.min(t1, t2);
    const hi = Math.max(t1, t2);
    const length = dist(entity.p1, entity.p2);
    if (hi * length <= BREAK_EPS || (1 - lo) * length <= BREAK_EPS) return null;
    const pAt = (t: number) => ({
      x: entity.p1.x + (entity.p2.x - entity.p1.x) * t,
      y: entity.p1.y + (entity.p2.y - entity.p1.y) * t,
    });
    const out: CadEntity[] = [];
    if (lo * length > BREAK_EPS) out.push({ ...style, id: createId(), type: 'line', p1: entity.p1, p2: pAt(lo) });
    if ((1 - hi) * length > BREAK_EPS) out.push({ ...style, id: createId(), type: 'line', p1: pAt(hi), p2: entity.p2 });
    return out;
  }

  if (entity.type === 'circle') {
    const a1 = normalizeAngle(angleBetweenPoints(entity.center, p1));
    const a2 = normalizeAngle(angleBetweenPoints(entity.center, p2));
    const diff = normalizeAngle(a1 - a2);
    if (diff < 1e-4 || TWO_PI - diff < 1e-4) return null;
    if (closedPointTolerance && 2 * entity.radius * Math.sin(diff / 2) <= closedPointTolerance) return null;
    // Remove CCW arc from a1 to a2, keep CCW arc from a2 to a1
    return [
      {
        ...style,
        id: createId(),
        type: 'arc',
        center: { ...entity.center },
        radius: entity.radius,
        startAngle: a2,
        endAngle: a1,
        clockwise: false,
      },
    ];
  }

  if (entity.type === 'arc') {
    const start = entity.clockwise ? normalizeAngle(entity.endAngle) : normalizeAngle(entity.startAngle);
    const end = entity.clockwise ? normalizeAngle(entity.startAngle) : normalizeAngle(entity.endAngle);
    const total = arcSweepCCW(start, end);
    const offset = (p: Point2D) => {
      const t = normalizeAngle(closestPointOnArc(p, entity).angle - start);
      return t <= total ? t : TWO_PI - t < t - total ? 0 : total;
    };
    const o1 = offset(p1);
    const o2 = offset(p2);
    const lo = Math.min(o1, o2);
    const hi = Math.max(o1, o2);
    if (hi * entity.radius <= BREAK_EPS || (total - lo) * entity.radius <= BREAK_EPS) return null;
    const out: ArcEntity[] = [];
    if (lo * entity.radius > BREAK_EPS) {
      out.push({
        ...style,
        id: createId(),
        type: 'arc',
        center: { ...entity.center },
        radius: entity.radius,
        startAngle: start,
        endAngle: normalizeAngle(start + lo),
        clockwise: false,
      });
    }
    if ((total - hi) * entity.radius > BREAK_EPS) {
      out.push({
        ...style,
        id: createId(),
        type: 'arc',
        center: { ...entity.center },
        radius: entity.radius,
        startAngle: normalizeAngle(start + hi),
        endAngle: end,
        clockwise: false,
      });
    }
    if (entity.clockwise) {
      out.reverse();
      for (const arc of out) {
        [arc.startAngle, arc.endAngle] = [arc.endAngle, arc.startAngle];
        arc.clockwise = true;
      }
    }
    return out;
  }

  if (entity.type === 'polyline') {
    const tbl = buildPolylineArcLengthTable(entity);
    if (!tbl) return null;
    const { pieces, starts, lens, totalLen, paramOfPoint } = tbl;
    const sliceRangesToVerts = (ranges: Array<[number, number]>): PolylineVertex[] =>
      slicePolylinePiecesToVerts(pieces, starts, lens, ranges, BREAK_EPS);

    const s1 = paramOfPoint(p1);
    const s2 = paramOfPoint(p2);
    const lo = Math.min(s1, s2);
    const hi = Math.max(s1, s2);
    const out: PolylineEntity[] = [];
    const widthProp = entity.width !== undefined ? { width: entity.width } : {};

    if (entity.closed) {
      if (closedPointTolerance !== undefined && sameClosedCut(hi - lo, totalLen, closedPointTolerance)) return null;
      if (hi - lo < 1e-4) {
        // Single-point break on closed polyline opens it into a single open polyline starting/ending at `lo`
        const verts = sliceRangesToVerts(lo > 1e-4 ? [[lo, totalLen], [0, lo]] : [[0, totalLen]]);
        if (verts.length >= 2) {
          out.push({ ...style, ...widthProp, id: createId(), type: 'polyline', vertices: verts, closed: false });
        }
      } else {
        // Remove shorter span between lo and hi; keep complementary single open polyline
        const directGap = hi - lo;
        const wrapGap = totalLen - directGap;
        const keepRanges: Array<[number, number]> =
          directGap <= wrapGap ? [[hi, totalLen], [0, lo]] : [[lo, hi]];
        const verts = sliceRangesToVerts(keepRanges);
        if (verts.length >= 2) {
          out.push({ ...style, ...widthProp, id: createId(), type: 'polyline', vertices: verts, closed: false });
        }
      }
      return out;
    }

    if (hi <= BREAK_EPS || totalLen - lo <= BREAK_EPS) return null;
    if (lo > BREAK_EPS) {
      const left = sliceRangesToVerts([[0, lo]]);
      if (left.length < 2) return null;
      out.push({ ...style, ...widthProp, id: createId(), type: 'polyline', vertices: left, closed: false });
    }
    if (totalLen - hi > BREAK_EPS) {
      const right = sliceRangesToVerts([[hi, totalLen]]);
      if (right.length < 2) return null;
      out.push({ ...style, ...widthProp, id: createId(), type: 'polyline', vertices: right, closed: false });
    }
    return out;
  }

  if (entity.type === 'ellipse') {
    const { isFull, start, end, sweep } = ellipseSpanInfo(entity);
    // Refine open-arc projections below the endpoint tolerance even on large ellipses.
    const iterations = isFull ? 24 : 80;
    const t1 = closestEllipseParam(entity, p1, iterations);
    const t2 = closestEllipseParam(entity, p2, iterations);
    if (isFull) {
      const diff = normalizeAngle(t1 - t2);
      if (diff < 1e-4 || TWO_PI - diff < 1e-4) return null;
      if (closedPointTolerance && dist(pointOnEllipse(entity, t1), pointOnEllipse(entity, t2)) <= closedPointTolerance) return null;
      return [
        {
          ...style,
          id: createId(),
          type: 'ellipse',
          center: { ...entity.center },
          rx: entity.rx,
          ry: entity.ry,
          rotation: entity.rotation,
          startAngle: t2,
          endAngle: t1,
        },
      ];
    }
    let o1 = normalizeAngle(t1 - start);
    let o2 = normalizeAngle(t2 - start);
    if (o1 > sweep) o1 = TWO_PI - o1 < o1 - sweep ? 0 : sweep;
    if (o2 > sweep) o2 = TWO_PI - o2 < o2 - sweep ? 0 : sweep;
    const lo = Math.min(o1, o2);
    const hi = Math.max(o1, o2);
    const length = (a: number, b: number) => ellipticalArcLength(entity.rx, entity.ry, start + a, start + b);
    if (length(0, hi) <= BREAK_EPS || length(lo, sweep) <= BREAK_EPS) return null;
    const out: EllipseEntity[] = [];
    if (length(0, lo) > BREAK_EPS) {
      out.push({
        ...style,
        id: createId(),
        type: 'ellipse',
        center: { ...entity.center },
        rx: entity.rx,
        ry: entity.ry,
        rotation: entity.rotation,
        startAngle: start,
        endAngle: normalizeAngle(start + lo),
      });
    }
    if (length(hi, sweep) > BREAK_EPS) {
      out.push({
        ...style,
        id: createId(),
        type: 'ellipse',
        center: { ...entity.center },
        rx: entity.rx,
        ry: entity.ry,
        rotation: entity.rotation,
        startAngle: normalizeAngle(start + hi),
        endAngle: end,
      });
    }
    return out;
  }

  if (entity.type === 'spline') {
    const locator = buildExactSplineArcLocator(entity);
    if (!locator) return null;
    const { totalLen, arcLengthOfPoint } = locator;
    const s1 = arcLengthOfPoint(p1);
    const s2 = arcLengthOfPoint(p2);
    const lo = Math.min(s1, s2);
    const hi = Math.max(s1, s2);
    const out: SplineEntity[] = [];

    if (entity.closed) {
      if (closedPointTolerance !== undefined && sameClosedCut(hi - lo, totalLen, closedPointTolerance)) return null;
      const keepRanges: Array<[number, number]> =
        hi - lo < 1e-4
          ? lo > 1e-4
            ? [[lo, totalLen], [0, lo]]
            : [[0, totalLen]]
          : hi - lo <= totalLen - (hi - lo)
            ? [[hi, totalLen], [0, lo]]
            : [[lo, hi]];
      const geom = extractSplineByArcRanges(entity, keepRanges);
      if (geom) out.push(applySplineGeomToStyle(style, createId(), geom));
      return out;
    }

    if (hi <= BREAK_EPS || totalLen - lo <= BREAK_EPS) return null;
    if (lo > BREAK_EPS) {
      const leftGeom = extractSplineByArcRanges(entity, [[0, lo]]);
      if (!leftGeom) return null;
      out.push(applySplineGeomToStyle(style, createId(), leftGeom));
    }
    if (totalLen - hi > BREAK_EPS) {
      const rightGeom = extractSplineByArcRanges(entity, [[hi, totalLen]]);
      if (!rightGeom) return null;
      out.push(applySplineGeomToStyle(style, createId(), rightGeom));
    }
    return out;
  }

  return null;
}

/**
 * Clone & transform a set of entities together, assigning fresh IDs, remapping associative
 * references (dimensions & hatches) within the cloned set (dropping references outside the set),
 * and giving each copied group its own fresh groupId so originals and copies never merge.
 * Callers may retain a cut entity's ID when the original has already been removed.
 */
export function cloneEntitySetWithRemap(
  entities: readonly CadEntity[],
  transform: (e: CadEntity) => CadEntity,
  preserveIds?: ReadonlySet<string>,
  idMapOut?: Map<string, string>,
): CadEntity[] {
  const idMap = new Map<string, string>();
  const groupMap = new Map<string, string>();
  const rawCopies: CadEntity[] = [];

  for (const orig of entities) {
    const copy = transform(orig);
    const newId = preserveIds?.has(orig.id) ? orig.id : createId();
    idMap.set(orig.id, newId);
    idMapOut?.set(orig.id, newId);
    copy.id = newId;
    if ('dxfHandle' in copy) delete (copy as { dxfHandle?: string }).dxfHandle;
    if (copy.groupId) {
      let mappedGrp = groupMap.get(copy.groupId);
      if (!mappedGrp) {
        mappedGrp = createId('grp');
        groupMap.set(copy.groupId, mappedGrp);
        // The drawing names the copy after this group when the copy is kept (gruppe-navn-01).
        noteCopiedGroup(mappedGrp, copy.groupId);
      }
      copy.groupId = mappedGrp;
    }
    rawCopies.push(copy);
  }

  return rawCopies.map((e) => {
    if (e.type === 'mline' && (e.joints?.length || e.openings?.length)) {
      // Reconnect only within the copy, before MIRROR checks for detached openings.
      const joints = e.joints?.flatMap(joint => {
        const host = idMap.get(joint.host);
        const branch = idMap.get(joint.branch);
        return host && branch ? [{ ...joint, host, branch }] : [];
      });
      const openings = e.openings?.flatMap(opening => {
        const insertId = idMap.get(opening.insertId);
        return insertId ? [{ ...opening, id: createId(), insertId }] : [];
      });
      return {
        ...e,
        joints: joints?.length ? joints : undefined,
        openings: openings?.length ? openings : undefined,
      };
    }
    if (e.type === 'leader' && e.arrowRef) {
      const entityId = idMap.get(e.arrowRef.entityId);
      return { ...e, arrowRef: entityId ? { ...e.arrowRef, entityId } : undefined };
    }
    if (e.type === 'line' && e.centerMarkOf) return { ...e, centerMarkOf: idMap.get(e.centerMarkOf) };
    if (e.type === 'dimension') {
      const remapRef = (ref: typeof e.assocRef1) => {
        if (!ref) return undefined;
        const mapped = idMap.get(ref.entityId);
        return mapped ? { ...ref, entityId: mapped } : undefined;
      };
      const remapIds = (ids: readonly string[] | undefined) => {
        if (!ids?.length) return undefined;
        const mapped = ids.map((id) => idMap.get(id)).filter((id): id is string => Boolean(id));
        return mapped.length ? mapped : undefined;
      };
      const holeCountRefs = remapIds(e.holeCountRefs);
      const holePartIds = holeCountRefs ? remapIds(e.holePartIds) : undefined;
      return {
        ...e,
        assocRef1: remapRef(e.assocRef1),
        assocRef2: remapRef(e.assocRef2),
        assocRef3: remapRef(e.assocRef3),
        holeCountRefs,
        holePartIds,
      };
    }
    if ((e.type === 'hatch' || e.type === 'gradient') && (e.associativeIds?.length || e.associativeLoopGroups?.length)) {
      const mappedIds = e.associativeIds?.map((id) => (id ? idMap.get(id) ?? null : null));
      const hasAny = Boolean(mappedIds?.some((id) => Boolean(id)));
      const mappedGroups = e.associativeLoopGroups?.map((g) => {
        if (!g) return null;
        const m = g.map((id) => idMap.get(id)).filter((id): id is string => Boolean(id));
        return m.length > 0 && m.length === g.length ? m : null;
      });
      const hasAnyGroup = Boolean(mappedGroups?.some((g) => Boolean(g)));
      return {
        ...e,
        associativeIds: hasAny ? mappedIds : undefined,
        associativeLoopGroups: hasAnyGroup ? mappedGroups : undefined,
      };
    }
    let next = e;
    if (next.camKerf) {
      const k = next.camKerf;
      if (k.sourceIds?.length) {
        const mapped = k.sourceIds.map((sid) => idMap.get(sid)).filter((id): id is string => Boolean(id));
        if (mapped.length === k.sourceIds.length) {
          const sorted = [...mapped].sort();
          next = {
            ...next,
            camKerf: {
              ...k,
              sourceId: sorted.length === 1 ? sorted[0] : `chain:${sorted[0]}`,
              sourceIds: mapped,
            },
          };
        }
      } else {
        const mapped = idMap.get(k.sourceId);
        if (mapped) {
          next = {
            ...next,
            camKerf: {
              ...k,
              sourceId: mapped,
            },
          };
        }
      }
    }
    if ((next.type === 'arc' || next.type === 'line') && next.filletMemory) {
      next = remapFilletMemoryIds(next, idMap);
    }
    return next;
  });
}

function withoutNestSheetBox<T extends CadEntity>(e: T): T {
  if (!e.nestCopy?.sheetBox) return e;
  const { sheetBox: _drop, ...restTag } = e.nestCopy;
  return { ...e, nestCopy: restTag };
}

/**
 * Remap electrical/piping wire nets whose wire polyline and both connected symbols are inside `idMap`.
 * Nets pointing outside the copied selection are omitted; an unselected label is cleared instead of
 * referencing the original text entity. Runs in O(wireNets.length).
 */
export function remapWireNetsForCopy(
  wireNets: readonly WireNet[] | undefined,
  idMap: ReadonlyMap<string, string>,
  railKeys?: ReadonlyMap<string, string>,
): WireNet[] {
  if (!wireNets?.length || idMap.size === 0) return [];
  const out: WireNet[] = [];
  for (const net of wireNets) {
    const entityId = idMap.get(net.entityId);
    const fromId = net.from.kind === 'rail' ? railKeys?.get(net.from.railKey) : idMap.get(net.from.insertId);
    const toInsertId = idMap.get(net.to.insertId);
    if (!entityId || !fromId || !toInsertId) continue;
    const labelEntityId = net.labelEntityId ? idMap.get(net.labelEntityId) : undefined;
    out.push({
      ...net,
      id: createId(),
      entityId,
      from: net.from.kind === 'rail' ? { ...net.from, railKey: fromId } : { ...net.from, insertId: fromId },
      to: { ...net.to, insertId: toInsertId },
      labelEntityId,
    });
  }
  return out;
}

/** Per-item copy metadata emitted by array generators so callers can remap constraints and wire nets per copy. */
export interface ArrayCopyItem {
  copies: CadEntity[];
  idMap: Map<string, string>;
  dx: number;
  dy: number;
  rotationCenter?: Point2D;
  rotationRad?: number;
}

/**
 * Generate Rectangular Array copies. `angleRad` turns the rows and columns: the X axis of the UCS the array was made
 * in (tekst-i-drejet-ucs-01), so columns run along the UCS X axis and rows along its Y axis. 0 = world axes.
 */
export function createRectangularArray(
  entities: readonly CadEntity[],
  rows: number,
  cols: number,
  rowSpacing: number,
  colSpacing: number,
  angleRad = 0,
  onItem?: (step: ArrayCopyItem) => void,
): CadEntity[] {
  const out: CadEntity[] = [];
  const rCount = Math.max(1, Math.min(100, Math.round(rows)));
  const cCount = Math.max(1, Math.min(100, Math.round(cols)));
  const turned = Number.isFinite(angleRad) && angleRad !== 0;
  const cs = turned ? Math.cos(angleRad) : 1;
  const sn = turned ? Math.sin(angleRad) : 0;
  for (let r = 0; r < rCount; r++) {
    for (let c = 0; c < cCount; c++) {
      if (r === 0 && c === 0) continue; // keep original in place
      const lx = c * colSpacing;
      const ly = r * rowSpacing;
      const dx = turned ? lx * cs - ly * sn : lx;
      const dy = turned ? lx * sn + ly * cs : ly;
      const idMap = onItem ? new Map<string, string>() : undefined;
      const copies = cloneEntitySetWithRemap(entities, (e) => withoutNestSheetBox(translateEntity(e, dx, dy)), undefined, idMap);
      if (onItem && idMap) onItem({ copies, idMap, dx, dy });
      out.push(...copies);
    }
  }
  return out;
}

/** Generate Polar Array copies */
export function createPolarArray(
  entities: readonly CadEntity[],
  center: Point2D,
  count: number,
  fillAngleDeg = 360,
  rotateItems = true,
  doc?: CadDocument,
  onItem?: (step: ArrayCopyItem) => void,
): CadEntity[] {
  const out: CadEntity[] = [];
  const n = Math.max(2, Math.min(360, Math.round(count)));
  const fullCircle = Math.abs(fillAngleDeg) >= 359.99;
  const stepDeg = fullCircle ? fillAngleDeg / n : fillAngleDeg / (n - 1);

  // Use ONE shared union bounding-box center for the entire selection set so non-rotated multi-object copies
  // (including hatches, dimensions, regions, leaders, mlines, wipeouts) orbit cleanly without pulling toward (0,0)!
  const groupRef = !rotateItems && entities.length > 0 ? getEntitySetRefPoint(entities, doc) : { x: 0, y: 0 };

  for (let i = 1; i < n; i++) {
    const angRad = i * stepDeg * DEG2RAD;
    const targetGroupRef = !rotateItems ? rotatePointSafe(groupRef, center, angRad) : groupRef;
    const dx = targetGroupRef.x - groupRef.x;
    const dy = targetGroupRef.y - groupRef.y;
    const idMap = onItem ? new Map<string, string>() : undefined;
    const copies = cloneEntitySetWithRemap(
      entities,
      (e) => {
        if (rotateItems) {
          return withoutNestSheetBox(rotateEntity(e, center, angRad));
        }
        return withoutNestSheetBox(translateEntity(e, dx, dy));
      },
      undefined,
      idMap,
    );
    if (onItem && idMap) {
      onItem(
        rotateItems
          ? { copies, idMap, dx: 0, dy: 0, rotationCenter: center, rotationRad: angRad }
          : { copies, idMap, dx, dy },
      );
    }
    out.push(...copies);
  }
  return out;
}

function rotatePointSafe(p: Point2D, c: Point2D, rad: number): Point2D {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: c.x + (p.x - c.x) * cos - (p.y - c.y) * sin,
    y: c.y + (p.x - c.x) * sin + (p.y - c.y) * cos,
  };
}

function fallbackEntityBBox(e: CadEntity): BBox {
  switch (e.type) {
    case 'line':
      return bboxFromPoints([e.p1, e.p2]);
    case 'circle':
      return bboxFromCircle(e);
    case 'arc':
      return bboxFromArc(e);
    case 'ellipse':
      return bboxFromCircle({ center: e.center, radius: Math.max(e.rx, e.ry) });
    case 'donut':
      return bboxFromCircle({ center: e.center, radius: e.outerRadius });
    case 'polyline':
      return e.vertices.length > 0 ? bboxFromPoints(e.vertices) : emptyBBox();
    case 'spline':
      return e.points.length > 0 ? bboxFromPoints(e.points) : emptyBBox();
    case 'hatch':
    case 'gradient':
    case 'region': {
      const pts = e.loops.flat();
      return pts.length > 0 ? bboxFromPoints(pts) : emptyBBox();
    }
    case 'dimension':
      return bboxFromPoints(e.p3 ? [e.p1, e.p2, e.p3, e.textPos] : [e.p1, e.p2, e.textPos]);
    case 'leader':
    case 'wipeout':
    case 'mline':
      return e.points.length > 0 ? bboxFromPoints(e.points) : emptyBBox();
    case 'xline':
    case 'ray':
      return bboxFromPoints([e.origin]);
    case 'arctext':
      return bboxFromCircle({ center: e.center, radius: e.radius });
    default:
      return 'position' in e ? bboxFromPoints([e.position]) : emptyBBox();
  }
}

function getEntitySetRefPoint(entities: readonly CadEntity[], doc?: CadDocument): Point2D {
  let union = emptyBBox();
  for (const e of entities) {
    const bb = doc ? entityBBox(e, doc) : fallbackEntityBBox(e);
    if (isBBoxValid(bb)) union = bboxUnion(union, bb);
  }
  if (isBBoxValid(union)) return bboxCenter(union);
  return { x: 0, y: 0 };
}

/** AutoCAD DIVIDE / MEASURE: place Point entities along Line, Circle, Arc, or Polyline */
export function divideOrMeasureEntity(
  entity: CadEntity,
  mode: 'divide' | 'measure',
  value: number,
  layer: string,
): PointEntity[] {
  if (value <= 0) return [];
  const pts: Point2D[] = [];

  if (entity.type === 'line') {
    const total = dist(entity.p1, entity.p2);
    if (total < EPS) return [];
    const count = mode === 'divide' ? Math.max(2, Math.round(value)) : Math.floor(total / value);
    for (let i = 1; i < (mode === 'divide' ? count : count + 1); i++) {
      const t = mode === 'divide' ? i / count : (i * value) / total;
      if (t >= 1 - 1e-6) break;
      pts.push({
        x: entity.p1.x + (entity.p2.x - entity.p1.x) * t,
        y: entity.p1.y + (entity.p2.y - entity.p1.y) * t,
      });
    }
  } else if (entity.type === 'circle') {
    const total = TWO_PI * entity.radius;
    if (total < EPS) return [];
    if (mode === 'divide') {
      const count = Math.max(2, Math.round(value));
      for (let i = 0; i < count; i++) {
        pts.push(polarPoint(entity.center, entity.radius, (TWO_PI * i) / count));
      }
    } else {
      for (let k = 1; ; k++) {
        const d = k * value;
        if (d < total - 1e-5) {
          pts.push(polarPoint(entity.center, entity.radius, d / entity.radius));
        } else {
          if (Math.abs(d - total) <= 1e-5) pts.push(polarPoint(entity.center, entity.radius, 0));
          break;
        }
      }
    }
  } else if (entity.type === 'arc') {
    const total = arcLength(entity);
    const sweep = entity.clockwise
      ? -arcSweepCCW(entity.endAngle, entity.startAngle)
      : arcSweepCCW(entity.startAngle, entity.endAngle);
    const count = mode === 'divide' ? Math.max(2, Math.round(value)) : Math.floor(total / value);
    for (let i = 1; i < (mode === 'divide' ? count : count + 1); i++) {
      const t = mode === 'divide' ? i / count : (i * value) / total;
      if (t >= 1 - 1e-6) break;
      pts.push(polarPoint(entity.center, entity.radius, entity.startAngle + sweep * t));
    }
  } else if (entity.type === 'polyline') {
    const pieces = decomposePolyline(entity.vertices, entity.closed);
    const segLens = pieces.map((pc) => (pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc)));
    const total = segLens.reduce((a, b) => a + b, 0);
    if (total < EPS) return [];
    const targets: number[] = [];
    if (mode === 'divide') {
      const n = Math.max(2, Math.round(value));
      for (let i = entity.closed ? 0 : 1; i < n; i++) targets.push((total * i) / n);
    } else {
      for (let k = 1; ; k++) {
        const d = k * value;
        if (d < total - 1e-5) {
          targets.push(d);
        } else {
          if (entity.closed && Math.abs(d - total) <= 1e-5) targets.push(0);
          break;
        }
      }
    }
    for (const targetD of targets) {
      if (targetD <= 1e-7 && entity.vertices.length > 0) {
        pts.push({ x: entity.vertices[0].x, y: entity.vertices[0].y });
        continue;
      }
      let acc = 0;
      for (let i = 0; i < pieces.length; i++) {
        const sl = segLens[i];
        if (acc + sl >= targetD - 1e-6) {
          const localT = sl > EPS ? Math.max(0, Math.min(1, (targetD - acc) / sl)) : 0;
          const pc = pieces[i];
          if (pc.kind === 'line') {
            pts.push({
              x: pc.p1.x + (pc.p2.x - pc.p1.x) * localT,
              y: pc.p1.y + (pc.p2.y - pc.p1.y) * localT,
            });
          } else {
            const sweep = pc.arc.clockwise
              ? -arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
              : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
            pts.push(polarPoint(pc.arc.center, pc.arc.radius, pc.arc.startAngle + sweep * localT));
          }
          break;
        }
        acc += sl;
      }
    }
  } else if (entity.type === 'ellipse' || entity.type === 'spline') {
    const isClosed =
      entity.type === 'spline'
        ? entity.closed
        : entity.startAngle === undefined ||
          entity.endAngle === undefined ||
          Math.abs(entity.endAngle - entity.startAngle) >= TWO_PI - 1e-4;
    const sampled =
      entity.type === 'ellipse'
        ? sampleEllipse(entity, 128)
        : sampleSplineEntity(entity, 24);
    if (sampled.length < 2) return [];
    const segLens: number[] = [];
    let total = 0;
    for (let i = 0; i < sampled.length - 1; i++) {
      const sl = dist(sampled[i], sampled[i + 1]);
      segLens.push(sl);
      total += sl;
    }
    if (total < EPS) return [];
    const targets: number[] = [];
    if (mode === 'divide') {
      const n = Math.max(2, Math.round(value));
      for (let i = isClosed ? 0 : 1; i < n; i++) targets.push((total * i) / n);
    } else {
      for (let k = 1; ; k++) {
        const d = k * value;
        if (d < total - 1e-5) {
          targets.push(d);
        } else {
          if (isClosed && Math.abs(d - total) <= 1e-5) targets.push(0);
          break;
        }
      }
    }
    for (const targetD of targets) {
      if (targetD <= 1e-7) {
        pts.push({ x: sampled[0].x, y: sampled[0].y });
        continue;
      }
      let acc = 0;
      for (let i = 0; i < segLens.length; i++) {
        const sl = segLens[i];
        if (acc + sl >= targetD - 1e-6) {
          const localT = sl > EPS ? Math.max(0, Math.min(1, (targetD - acc) / sl)) : 0;
          pts.push({
            x: sampled[i].x + (sampled[i + 1].x - sampled[i].x) * localT,
            y: sampled[i].y + (sampled[i + 1].y - sampled[i].y) * localT,
          });
          break;
        }
        acc += sl;
      }
    }
  }

  return pts.map((position) => ({
    id: createId(),
    type: 'point',
    layer,
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    position,
  }));
}

/** AutoCAD ALIGN (2-point align + optional uniform scale) */
export function alignEntities2Point(
  entities: readonly CadEntity[],
  src1: Point2D,
  dst1: Point2D,
  src2: Point2D,
  dst2: Point2D,
  doScale: boolean,
): CadEntity[] {
  const srcLen = dist(src1, src2);
  const dstLen = dist(dst1, dst2);
  const angleDelta = angleBetweenPoints(dst1, dst2) - angleBetweenPoints(src1, src2);
  const scaleFactor = doScale && srcLen > EPS ? dstLen / srcLen : 1;

  const hasFrame = entities.some((e) => e.nestCopy?.role === 'sheet');
  return entities.map((e) => {
    let cur = translateEntity(e, dst1.x - src1.x, dst1.y - src1.y);
    cur = rotateEntity(cur, dst1, angleDelta);
    if (Math.abs(scaleFactor - 1) > 1e-6) {
      cur = scaleEntity(cur, dst1, scaleFactor);
    }
    return hasFrame ? cur : withoutNestSheetBox(cur);
  });
}

/** PURGE and OOPS must agree on what each object needs. Visit nested definitions before their parents. */
export function entityTableReferences(doc: CadDocument) {
  const usedLayers = new Set<string>();
  const usedBlocksKey = new Set<string>();
  const blocks: CadDocument['blocks'][string][] = [];
  const textStyles = new Set<string>();
  const dimStyles = new Set<string>();
  let blocksByKey: Map<string, CadDocument['blocks'][string]> | undefined;
  const visitBlock = (rawName: string | undefined) => {
    const name = rawName?.trim();
    if (!name) return;
    const blkKey = tableNameKey(name);
    if (!usedBlocksKey.has(blkKey)) {
      usedBlocksKey.add(blkKey);
      // Most names match exactly. Avoid indexing the whole drawing on every erase.
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, name) ? doc.blocks[name]
        : (blocksByKey ??= new Map(Object.entries(doc.blocks).map(([k, v]) => [tableNameKey(k), v]))).get(blkKey);
      if (blk) {
        for (const ad of blk.attDefs ?? []) {
          if (ad.styleName) textStyles.add(tableNameKey(ad.styleName));
          if (ad.layer) usedLayers.add(tableNameKey(ad.layer));
        }
        for (const child of blk.entities) visitEntity(child, false);
        blocks.push(blk);
      }
    }
  };

  const visitEntity = (e: CadEntity, insideOwnLayerXref = false) => {
    if (e.layer && (!insideOwnLayerXref || isHostSharedLayer(e.layer))) {
      usedLayers.add(tableNameKey(e.layer));
    }
    if ((e.type === 'text' || e.type === 'mtext') && e.styleName) textStyles.add(tableNameKey(e.styleName));
    if ((e.type === 'dimension' || e.type === 'tolerance') && e.styleName) dimStyles.add(tableNameKey(e.styleName));
    if (e.type === 'insert') {
      if (!insideOwnLayerXref && e.attributeOverrides) {
        for (const ov of Object.values(e.attributeOverrides)) {
          if (ov?.styleName) textStyles.add(tableNameKey(ov.styleName));
          if (ov?.layer) usedLayers.add(tableNameKey(ov.layer));
        }
      }
      visitBlock(e.blockName);
    } else if (e.type === 'leader') {
      if (e.blockName) visitBlock(e.blockName);
    } else if (e.type === 'table') {
      if (!insideOwnLayerXref && e.worksheetBinding?.filterLayer) {
        usedLayers.add(tableNameKey(e.worksheetBinding.filterLayer));
      }
    } else if (e.type === 'xref') {
      const ownLayers = insideOwnLayerXref || xrefHasOwnLayers(e);
      for (const child of e.entities) visitEntity(child, ownLayers);
    }
  };

  return { visitEntity, usedLayers, usedBlocksKey, blocks, textStyles, dimStyles };
}

/** PURGE: remove unused layers (except '0', current, and configured dimLayer) and unused blocks across Model, Paper Space, Traces, XREFs, Leaders & nested Blocks */
export function purgeDocument(
  doc: CadDocument,
  filter?: { layers?: ReadonlySet<string>; blocks?: ReadonlySet<string> },
): {
  doc: CadDocument;
  removedLayers: string[];
  removedBlocks: string[];
} {
  const { visitEntity, usedLayers, usedBlocksKey } = entityTableReferences(doc);
  usedLayers.add('0');
  usedLayers.add(tableNameKey(doc.currentLayer));
  const configuredDimLayer = doc.settings?.dimLayer?.trim();
  if (configuredDimLayer && configuredDimLayer !== DIM_LAYER_CURRENT) {
    usedLayers.add(tableNameKey(configuredDimLayer));
  }
  for (const e of doc.entities) visitEntity(e);
  for (const layout of doc.layouts) {
    if (layout.paperEntities) {
      for (const pe of layout.paperEntities) visitEntity(pe);
    }
  }
  for (const tr of doc.traces ?? []) {
    for (const te of tr.entities) visitEntity(te);
  }

  const removedLayers: string[] = [];
  // Freeze derived handles before removing unused layers so deleting a renamed layer never shifts remaining handles!
  const frozenLayers = freezeNonDefaultTableHandles(LAYER_HANDLE_PREFIX, doc.layers);
  const nextLayers = frozenLayers.filter((l) => {
    if (usedLayers.has(tableNameKey(l.name))) return true;
    if (filter?.layers && !filter.layers.has(l.name)) return true;
    removedLayers.push(l.name);
    return false;
  });

  const removedBlocks: string[] = [];
  const nextBlocks: typeof doc.blocks = {};
  for (const [k, v] of Object.entries(doc.blocks)) {
    if (usedBlocksKey.has(tableNameKey(k)) || (filter?.blocks && !filter.blocks.has(k))) nextBlocks[k] = v;
    else removedBlocks.push(k);
  }

  let purgedDoc: CadDocument = { ...doc, layers: nextLayers, blocks: nextBlocks };
  if (removedLayers.length > 0) {
    const removedKeys = new Set(removedLayers.map(tableNameKey));
    purgedDoc = remapLayerReferences(
      purgedDoc,
      (name) => (removedKeys.has(tableNameKey(name)) ? null : undefined),
      { includeEntities: false },
    );
  }

  return {
    doc: purgedDoc,
    removedLayers,
    removedBlocks,
  };
}

/** AutoCAD FILLET Polyline: rounds all straight corners of a polyline with radius R */
export function filletPolylineEntity(pl: PolylineEntity, radius: number): PolylineEntity {
  const copy = cloneEntity(pl);
  copy.vertices = filletPolylineVertices(pl.vertices, pl.closed, radius);
  // A rounded corner of a wide polyline gets the width of the corner it replaces.
  return polylineHasVertexWidths(pl) ? transferPolylineWidths([pl], copy) : copy;
}

/** AutoCAD FILLET Polyline with R=0: turns every tangent corner fillet arc back into its sharp corner. */
export function sharpenPolylineEntity(pl: PolylineEntity): { polyline: PolylineEntity; sharpened: number } {
  const res = sharpenPolylineFilletVertices(pl.vertices, pl.closed);
  const copy = cloneEntity(pl);
  copy.vertices = res.vertices;
  return { polyline: copy, sharpened: res.sharpened };
}

/** AutoCAD FILLET Polyline with R>0: rounds every corner, replacing old corner fillets with the new radius. */
export function refilletPolylineEntity(pl: PolylineEntity, radius: number): { polyline: PolylineEntity; replaced: number; rounded: number } {
  const res = refilletPolylineVertices(pl.vertices, pl.closed, radius);
  const copy = cloneEntity(pl);
  copy.vertices = res.vertices;
  return { polyline: copy, replaced: res.replaced, rounded: res.rounded };
}

export type LengthenRejectReason = 'unsupported' | 'closed' | 'too_short' | 'arc_full' | 'spline_invalid';

/** AutoCAD LENGTHEN (Delta / Percent / Total) on open Lines, Arcs, Polylines, and Splines, with rejection reason. */
export function lengthenEntityDetailed(
  entity: CadEntity,
  mode: 'delta' | 'percent' | 'total',
  value: number,
  clickPoint: Point2D,
): { entity: CadEntity | null; reason?: LengthenRejectReason } {
  const computeTargetLen = (curLen: number): number =>
    mode === 'delta' ? curLen + value : mode === 'percent' ? (curLen * value) / 100 : value;

  if (entity.type === 'circle') {
    return { entity: null, reason: 'closed' };
  }
  if (entity.type === 'ellipse') {
    return { entity: null, reason: isFullEllipse(entity) ? 'closed' : 'unsupported' };
  }

  if (entity.type === 'line') {
    const curLen = dist(entity.p1, entity.p2);
    if (curLen < EPS) return { entity: null, reason: 'too_short' };
    const newLen = computeTargetLen(curLen);
    if (!Number.isFinite(newLen) || newLen <= 1e-4) return { entity: null, reason: 'too_short' };
    const extendStart = dist(clickPoint, entity.p1) < dist(clickPoint, entity.p2);
    const copy = cloneEntity(entity);
    if (extendStart) {
      const dir = unitDir(entity.p2, entity.p1);
      copy.p1 = { x: entity.p2.x + dir.x * newLen, y: entity.p2.y + dir.y * newLen };
    } else {
      const dir = unitDir(entity.p1, entity.p2);
      copy.p2 = { x: entity.p1.x + dir.x * newLen, y: entity.p1.y + dir.y * newLen };
    }
    return { entity: copy };
  }

  if (entity.type === 'arc') {
    const start = entity.clockwise ? normalizeAngle(entity.endAngle) : normalizeAngle(entity.startAngle);
    const end = entity.clockwise ? normalizeAngle(entity.startAngle) : normalizeAngle(entity.endAngle);
    const sweep = arcSweepCCW(start, end);
    const curLen = entity.radius * sweep;
    const newLen = computeTargetLen(curLen);
    if (!Number.isFinite(newLen) || newLen <= 1e-4) return { entity: null, reason: 'too_short' };
    if (newLen >= TWO_PI * entity.radius - 1e-4) return { entity: null, reason: 'arc_full' };
    const newSweep = newLen / entity.radius;
    const { start: sp, end: ep } = arcEndpoints(entity);
    const extendStart = dist(clickPoint, sp) < dist(clickPoint, ep);
    const copy = cloneEntity(entity);
    if (entity.clockwise) {
      copy.clockwise = true;
      if (extendStart) {
        copy.startAngle = normalizeAngle(entity.endAngle + newSweep);
        copy.endAngle = normalizeAngle(entity.endAngle);
      } else {
        copy.startAngle = normalizeAngle(entity.startAngle);
        copy.endAngle = normalizeAngle(entity.startAngle - newSweep);
      }
    } else {
      copy.clockwise = false;
      if (extendStart) {
        copy.startAngle = normalizeAngle(end - newSweep);
        copy.endAngle = end;
      } else {
        copy.startAngle = start;
        copy.endAngle = normalizeAngle(start + newSweep);
      }
    }
    return { entity: copy };
  }

  if (entity.type === 'polyline') {
    if (entity.closed) return { entity: null, reason: 'closed' };
    const tbl = buildPolylineArcLengthTable(entity);
    if (!tbl) return { entity: null, reason: 'too_short' };
    const { pieces, starts, lens, totalLen, paramOfPoint } = tbl;
    const newLen = computeTargetLen(totalLen);
    if (!Number.isFinite(newLen) || newLen <= 1e-4) return { entity: null, reason: 'too_short' };
    const deltaLen = newLen - totalLen;
    if (Math.abs(deltaLen) <= 1e-9) return { entity: cloneEntity(entity) };
    const clickS = paramOfPoint(clickPoint);
    const extendStart = clickS < totalLen * 0.5;

    if (deltaLen < 0) {
      const cut = -deltaLen;
      const keepRange: [number, number] = extendStart ? [cut, totalLen] : [0, totalLen - cut];
      const nextVerts = slicePolylinePiecesToVerts(pieces, starts, lens, [keepRange]);
      if (nextVerts.length < 2) return { entity: null, reason: 'too_short' };
      const copy = cloneEntity(entity);
      copy.vertices = nextVerts;
      return { entity: copy };
    }

    // Lengthen open polyline from start or end along the end segment (line or arc preserving center & radius)
    const copy = cloneEntity(entity);
    const verts: PolylineVertex[] = copy.vertices.map((v) => ({ ...v }));
    while (verts.length > 2 && dist(verts[0], verts[1]) <= EPS) verts.shift();
    while (verts.length > 2 && dist(verts[verts.length - 2], verts[verts.length - 1]) <= EPS) verts.pop();
    if (verts.length < 2 || dist(verts[0], verts[1]) <= EPS) return { entity: null, reason: 'too_short' };

    if (extendStart) {
      const b = verts[0].bulge ?? 0;
      if (Math.abs(b) > 1e-7) {
        const arc = bulgeToArc(verts[0], verts[1], b);
        if (!arc || arc.radius <= EPS) return { entity: null, reason: 'too_short' };
        const curSweep = arc.clockwise
          ? arcSweepCCW(arc.endAngle, arc.startAngle)
          : arcSweepCCW(arc.startAngle, arc.endAngle);
        const dAngle = deltaLen / arc.radius;
        const newSweep = curSweep + dAngle;
        if (newSweep >= TWO_PI - 1e-4) return { entity: null, reason: 'arc_full' };
        const newStartAngle = arc.clockwise ? arc.startAngle + dAngle : arc.startAngle - dAngle;
        const newStartPt = polarPoint(arc.center, arc.radius, newStartAngle);
        const newBulge = (arc.clockwise ? -1 : 1) * Math.tan(newSweep / 4);
        verts[0] = { ...verts[0], x: newStartPt.x, y: newStartPt.y, bulge: newBulge };
      } else {
        const dir = unitDir(verts[1], verts[0]);
        verts[0] = { ...verts[0], x: verts[0].x + dir.x * deltaLen, y: verts[0].y + dir.y * deltaLen };
      }
    } else {
      const lastIdx = verts.length - 1;
      const prevIdx = lastIdx - 1;
      const b = verts[prevIdx].bulge ?? 0;
      if (Math.abs(b) > 1e-7) {
        const arc = bulgeToArc(verts[prevIdx], verts[lastIdx], b);
        if (!arc || arc.radius <= EPS) return { entity: null, reason: 'too_short' };
        const curSweep = arc.clockwise
          ? arcSweepCCW(arc.endAngle, arc.startAngle)
          : arcSweepCCW(arc.startAngle, arc.endAngle);
        const dAngle = deltaLen / arc.radius;
        const newSweep = curSweep + dAngle;
        if (newSweep >= TWO_PI - 1e-4) return { entity: null, reason: 'arc_full' };
        const newEndAngle = arc.clockwise ? arc.endAngle - dAngle : arc.endAngle + dAngle;
        const newEndPt = polarPoint(arc.center, arc.radius, newEndAngle);
        const newBulge = (arc.clockwise ? -1 : 1) * Math.tan(newSweep / 4);
        verts[prevIdx] = { ...verts[prevIdx], bulge: newBulge };
        verts[lastIdx] = { ...verts[lastIdx], x: newEndPt.x, y: newEndPt.y };
      } else {
        const dir = unitDir(verts[prevIdx], verts[lastIdx]);
        verts[lastIdx] = { ...verts[lastIdx], x: verts[lastIdx].x + dir.x * deltaLen, y: verts[lastIdx].y + dir.y * deltaLen };
      }
    }
    copy.vertices = verts;
    return { entity: copy };
  }

  if (entity.type === 'spline') {
    const res = lengthenSplineGeom(entity, mode, value, clickPoint);
    if (!res.spline) return { entity: null, reason: res.reason ?? 'spline_invalid' };
    const copy = cloneEntity(entity);
    copy.points = res.spline.points;
    copy.closed = false;
    copy.mode = res.spline.mode;
    copy.degree = res.spline.degree;
    if (res.spline.knots) copy.knots = res.spline.knots;
    else delete copy.knots;
    if (res.spline.weights) copy.weights = res.spline.weights;
    else delete copy.weights;
    return { entity: copy };
  }

  return { entity: null, reason: 'unsupported' };
}

/** AutoCAD LENGTHEN (Delta / Percent / Total) on open Lines, Arcs, Polylines, and Splines */
export function lengthenEntity(
  entity: CadEntity,
  mode: 'delta' | 'percent' | 'total',
  value: number,
  clickPoint: Point2D,
): CadEntity | null {
  return lengthenEntityDetailed(entity, mode, value, clickPoint).entity;
}

/** Shared winding- and start-independent key. Destructive cleanup keeps even tiny arc differences. */
export function polylineGeometryKey(e: PolylineEntity, tol: number, exactBulges = false): string {
  const q = (n: number) => tol > 0 ? Math.round(n / tol) : n;
  const verts = e.vertices;
  const fmtV = (v: PolylineVertex) => `${q(v.x)},${q(v.y)},${exactBulges ? (v.bulge ?? 0) : Math.round((v.bulge ?? 0) * 10000)}`;
  if (!e.closed || verts.length < 2) {
    // Open polyline: canonicalize forward vs reversed direction (flipping bulges accurately!)
    const fwd = verts.map(fmtV).join('|');
    const revVerts: PolylineVertex[] = verts.map((_, idx) => {
      const origIdx = verts.length - 1 - idx;
      const prevOrig = origIdx > 0 ? verts[origIdx - 1] : undefined;
      return { x: verts[origIdx].x, y: verts[origIdx].y, bulge: prevOrig ? -(prevOrig.bulge ?? 0) : 0 };
    });
    const rev = revVerts.map(fmtV).join('|');
    return `P:0:${fwd <= rev ? fwd : rev}`;
  }
  // Closed polyline: deduplicate closing vertex, then find lexicographically smallest across ALL cyclic shifts AND reversed winding!
  const ring: PolylineVertex[] =
    verts.length > 2 && dist(verts[0], verts[verts.length - 1]) <= tol
      ? verts.slice(0, -1)
      : verts;
  const m = ring.length;
  const revRing: PolylineVertex[] = ring.map((_, idx) => {
    const origIdx = (m - idx) % m;
    const prevOrigIdx = (origIdx - 1 + m) % m;
    return { x: ring[origIdx].x, y: ring[origIdx].y, bulge: -(ring[prevOrigIdx].bulge ?? 0) };
  });
  // Booth's O(n) lexicographically minimal cyclic rotation algorithm
  const boothMinRotation = (tokens: readonly string[]): number => {
    const n = tokens.length;
    if (n <= 1) return 0;
    const f = new Int32Array(2 * n);
    f.fill(-1);
    let k = 0;
    for (let j = 1; j < 2 * n; j++) {
      const sj = tokens[j % n];
      let i = f[j - k - 1];
      while (i !== -1 && sj !== tokens[(k + i + 1) % n]) {
        if (sj < tokens[(k + i + 1) % n]) k = j - i - 1;
        i = f[i];
      }
      if (sj !== tokens[(k + i + 1) % n]) {
        if (sj < tokens[k % n]) k = j;
        f[j - k] = -1;
      } else {
        f[j - k] = i + 1;
      }
    }
    return k % n;
  };
  const minCyclic = (arr: readonly PolylineVertex[]): string => {
    const tokens = arr.map(fmtV);
    const start = boothMinRotation(tokens);
    if (start === 0) return tokens.join('|');
    return [...tokens.slice(start), ...tokens.slice(0, start)].join('|');
  };
  const f = minCyclic(ring);
  const r = minCyclic(revRing);
  return `P:1:${f <= r ? f : r}`;
}

export const OVERKILL_TOLERANCE = 1e-3;
const OVERKILL_ANGLE_TOLERANCE = 1e-3;

/** Object types OVERKILL compares. Everything else (text, blocks, hatches …) is always kept unchanged. */
const OVERKILL_TYPES: ReadonlySet<CadEntity['type']> = new Set(['line', 'circle', 'arc', 'point', 'polyline']);

/**
 * The one OVERKILL rule for "same style": two objects are only duplicates when every property that changes how
 * they look, plot or export is equal (layer, colour incl. ACI/truecolor, linetype and its scale, lineweight,
 * polyline width, transparency, annotative, plot style, section style and the Z flattened away on import).
 */
function normalizedImportedZ(e: CadEntity): number {
  return typeof e.importedZ === 'number' && Math.abs(e.importedZ) > 1e-9 ? Number(e.importedZ.toFixed(6)) : 0;
}

function overkillStyleKeyBase(e: CadEntity): string {
  return JSON.stringify([e.layer, e.color, e.colorAci, e.colorTrueColor, e.linetype, e.lineweight, e.ltscale,
    e.type === 'polyline' ? e.width ?? 0 : 0, e.transparency, e.annotative, e.plotStyleName, e.sectionStyleId]);
}

export function overkillStyleKey(e: CadEntity): string {
  return JSON.stringify([e.layer, e.color, e.colorAci, e.colorTrueColor, e.linetype, e.lineweight, e.ltscale,
    e.type === 'polyline' ? e.width ?? 0 : 0, e.transparency, e.annotative, e.plotStyleName, e.sectionStyleId,
    normalizedImportedZ(e)]);
}

/** Exact matches only. OVERKILL can also merge partial lines, which are not duplicate copies. */
function sameOverkillGeometry(k: CadEntity, e: CadEntity, tol: number): boolean {
  switch (e.type) {
    case 'line':
      return k.type === 'line' && (
        (eqPt(k.p1, e.p1, tol) && eqPt(k.p2, e.p2, tol)) ||
        (eqPt(k.p1, e.p2, tol) && eqPt(k.p2, e.p1, tol))
      );
    case 'circle':
      return k.type === 'circle' && eqPt(k.center, e.center, tol) && Math.abs(k.radius - e.radius) <= tol;
    case 'arc':
      return k.type === 'arc' &&
        Boolean(k.clockwise) === Boolean(e.clockwise) &&
        eqPt(k.center, e.center, tol) &&
        Math.abs(k.radius - e.radius) <= tol &&
        Math.abs(normalizeAngle(k.startAngle) - normalizeAngle(e.startAngle)) <= OVERKILL_ANGLE_TOLERANCE &&
        Math.abs(normalizeAngle(k.endAngle) - normalizeAngle(e.endAngle)) <= OVERKILL_ANGLE_TOLERANCE;
    case 'point':
      return k.type === 'point' && eqPt(k.position, e.position, tol);
    default:
      return false;
  }
}

function overkillPolylineKey(e: PolylineEntity, tol: number): string | null {
  return e.vertices.length < 2 ? null : overkillStyleKey(e) + polylineGeometryKey(e, tol, true);
}

/** Query the original drawing only. Associations prevent deletion by OVERKILL, but not a warning. */
export function countOverlappingCopies(doc: CadDocument, copies: readonly CadEntity[]): number {
  const tol = OVERKILL_TOLERANCE;
  let count = 0;
  let index: ReturnType<typeof getDocumentSceneIndex> | undefined;
  for (const copy of copies) {
    if (!OVERKILL_TYPES.has(copy.type) || !isEntityVisible(copy, doc)) continue;
    const box = entityBBox(copy, doc);
    if (!isBBoxValid(box)) continue;
    // Very short arcs can be apart by the angular tolerance times the radius.
    const pad = copy.type === 'arc' ? 2 * tol + copy.radius * OVERKILL_ANGLE_TOLERANCE : tol;
    const key = copy.type === 'polyline' ? overkillPolylineKey(copy, tol) : null;
    let found = false;
    index ??= getDocumentSceneIndex(doc);
    index.topBvh.forEachIntersecting(box.minX - pad, box.minY - pad, box.maxX + pad, box.maxY + pad, (i) => {
      if (found) return;
      const e = doc.entities[i];
      if (e.type !== copy.type || e.layer !== copy.layer || !isEntityVisible(e, doc)) return;
      found = e.type === 'polyline'
        ? key !== null && key === overkillPolylineKey(e, tol)
        : sameOverkillGeometry(e, copy, tol) && overkillStyleKey(e) === overkillStyleKey(copy);
    });
    if (found) count++;
  }
  return count;
}

/**
 * IDs that other data points to: parametric constraints, associative dimensions and hatches, CAM kerf and array
 * sources, nesting sources and FILLET/CHAMFER memory and wall jambs. Deleting or reshaping one breaks that link.
 */
export function linkedEntityIds(doc: CadDocument): Set<string> {
  const linked = new Set(doc.constraints?.flatMap((c) => c.entityIds));
  for (const e of doc.entities) {
    if (e.camKerf) linked.add(e.camKerf.sourceId);
    if (e.arrayMeta?.pathEntityId) linked.add(e.arrayMeta.pathEntityId);
    for (const id of e.arrayMeta?.sourceIds ?? []) linked.add(id);
    for (const id of e.nestCopy?.sourceIds ?? []) linked.add(id);
    if ((e.type === 'line' || e.type === 'arc') && e.filletMemory) {
      const valid = resolveValidFilletMemory(doc, e);
      if (valid) {
        linked.add(e.id);
        linked.add(valid.line1.id);
        linked.add(valid.line2.id);
      }
    }
    if (e.type === 'line' && e.wallJamb) linked.add(e.id);
    if (e.type === 'dimension') {
      for (const ref of [e.assocRef1, e.assocRef2, e.assocRef3]) if (ref) linked.add(ref.entityId);
      for (const id of e.holeCountRefs ?? []) linked.add(id);
    }
    if ('associativeIds' in e) for (const id of e.associativeIds ?? []) if (id) linked.add(id);
    if ('associativeLoopGroups' in e) {
      for (const g of e.associativeLoopGroups ?? []) if (g) for (const id of g) if (id) linked.add(id);
    }
  }
  return linked;
}

/** Objects that belong to a group, carry a hyperlink, or were made by nesting, CAM, cut list, array, slot or engraving. */
function hasOwnAssociation(e: CadEntity): boolean {
  return Boolean(e.isoLinkId || e.groupId || e.url || e.nestCopy || e.camKerf || e.cutListMeta || e.arrayMeta ||
    (e.type === 'polyline' && (e.slotMeta || e.nestedOutput || e.engravingStroke)));
}

/**
 * AutoCAD OVERKILL: remove duplicate objects and merge overlapping collinear lines.
 * Only visible, unlocked, unassociated objects in scope take part, as the deleted copy or as the kept one. Hidden
 * objects (HIDEOBJECTS, layer off or frozen) are never deleted or changed; `hiddenSkipped` counts them.
 */
export function overkillDocument(
  doc: CadDocument,
  tol = OVERKILL_TOLERANCE,
  scopeIds?: ReadonlySet<string>,
  strictOverlap = false,
): {
  doc: CadDocument;
  removedCount: number;
  mergedCount: number;
  partialIsoOverlap?: boolean;
  /** Remaining segments keyed by the line whose overlap was trimmed. */
  trimmedLines?: ReadonlyMap<string, LineEntity[]>;
  removedEntities: CadEntity[];
  mergedIds: string[];
  /** Hidden lines, circles, arcs, points and polylines in scope that were left out of the comparison. */
  hiddenSkipped: number;
  /** Overlapping or duplicate objects left untouched solely because their imported Z heights differ (run FLATTEN first). */
  zSkipped: number;
} {
  let removedCount = 0;
  let partialIsoOverlap = false;
  let mergedCount = 0;
  let hiddenSkipped = 0;
  const kept: CadEntity[] = [];
  const comparableKept: CadEntity[] = [];
  let hasNonZeroImportedZ = false;
  const removedEntities: CadEntity[] = [];
  const mergedIdSet = new Set<string>();
  const polylines = new Map<string, string>();
  const hasScope = Boolean(scopeIds && scopeIds.size > 0);
  const inScope = (id: string) => !hasScope || scopeIds!.has(id);
  const linked = linkedEntityIds(doc);
  // Unlike constraints, iso links can follow a surviving duplicate. Never extend
  // an original just because an unrelated line touches it at an endpoint.
  const originals = doc.isoLinks?.length ? new Set(doc.isoLinks.flatMap(l => l.sourceIds)) : undefined;
  const replacements = originals ? new Map<string, string>() : undefined;
  const trimmedLines = originals ? new Map<string, LineEntity[]>() : undefined;
  // Prefer an eligible original to an exact free copy, even if the free
  // copy appears first and could merge with a third line before we see it.
  const signature = (e: LineEntity) => {
    const { p1: a, p2: b } = e;
    const [p, q] = a.x < b.x || (a.x === b.x && a.y < b.y) ? [a, b] : [b, a];
    return overkillStyleKey(e) + JSON.stringify([p.x, p.y, q.x, q.y]);
  };
  const protectedLines = originals ? new Set<string>() : undefined;
  if (originals && protectedLines) {
    for (const e of doc.entities) {
      if (e.type === 'line' && originals.has(e.id) && inScope(e.id) && !hasOwnAssociation(e) &&
          !linked.has(e.id) && !isEntityLocked(e, doc) && isEntityVisible(e, doc)) protectedLines.add(signature(e));
    }
  }
  const follow = (removed: string, keptId: string) => {
    if (!originals?.has(removed)) return;
    originals.add(keptId);
    replacements!.set(removed, keptId);
  };
  // Indices into `kept` of the comparable objects, per type and style: only these can be kept or merged into.
  const buckets = new Map<string, number[]>();

  for (const e of doc.entities) {
    // Never delete or modify entities outside requested scope or on locked layers!
    if (!inScope(e.id) || isEntityLocked(e, doc) || !OVERKILL_TYPES.has(e.type)) {
      kept.push(e);
      continue;
    }
    if (!isEntityVisible(e, doc)) {
      hiddenSkipped++;
      kept.push(e);
      continue;
    }
    if (hasOwnAssociation(e) || linked.has(e.id)) {
      kept.push(e);
      continue;
    }
    if (normalizedImportedZ(e) !== 0) hasNonZeroImportedZ = true;

    if (e.type === 'line' && protectedLines?.size && !originals?.has(e.id) && protectedLines.has(signature(e))) {
      removedCount++;
      removedEntities.push(e);
      continue;
    }

    // RECTANG creates a closed polyline. Keep the first matching contour in scope.
    if (e.type === 'polyline') {
      const key = overkillPolylineKey(e, tol);
      if (key === null) {
        kept.push(e);
        continue;
      }
      const first = polylines.get(key);
      if (first !== undefined) {
        follow(e.id, first);
        removedCount++;
        removedEntities.push(e);
      } else {
        polylines.set(key, e.id);
        kept.push(e);
        comparableKept.push(e);
      }
      continue;
    }

    const bucketKey = `${e.type}\u0000${overkillStyleKey(e)}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = [];
      buckets.set(bucketKey, bucket);
    }
    const keep = () => {
      bucket!.push(kept.length);
      kept.push(e);
      comparableKept.push(e);
    };

    if (e.type === 'line') {
      let merged = false;
      for (const i of bucket) {
        const k = kept[i];
        if (k.type !== 'line') continue;
        if (sameOverkillGeometry(k, e, tol)) {
          follow(e.id, k.id);
          removedCount++;
          removedEntities.push(e);
          merged = true;
          break;
        }
        // Export cleanup must not straighten an angled segment or silently bridge a gap.
        if (strictOverlap || originals?.has(e.id) || originals?.has(k.id)) {
          const dx = k.p2.x - k.p1.x, dy = k.p2.y - k.p1.y;
          const len = Math.hypot(dx, dy);
          const offset = (p: typeof k.p1) => Math.abs(dx * (p.y - k.p1.y) - dy * (p.x - k.p1.x));
          if (len <= tol || offset(e.p1) > tol * len || offset(e.p2) > tol * len) continue;
          const along = (p: typeof k.p1) => ((p.x - k.p1.x) * dx + (p.y - k.p1.y) * dy) / len;
          const a = along(e.p1), b = along(e.p2);
          if (Math.min(len, Math.max(a, b)) - Math.max(0, Math.min(a, b)) <= tol) continue;
          // Never extend a selected original into an unselected stretch. A
          // contained free copy can still be removed, in either input order.
          const keepK = originals?.has(k.id), keepE = originals?.has(e.id);
          const extendsK = Math.min(a, b) < -tol || Math.max(a, b) > len + tol;
          const extendsE = Math.min(a, b) > tol || Math.max(a, b) < len - tol;
          if ((keepK && extendsK) || (keepE && extendsE)) {
            const belongs = (ids: string[], id: string) => ids.some(source => (replacements?.get(source) ?? source) === id);
            const different = doc.isoLinks!.some(link => belongs(link.sourceIds, e.id) !== belongs(link.sourceIds, k.id));
            if (different && keepE && keepK) {
              partialIsoOverlap = true;
              continue;
            }
            if (different) {
              // Cut only the free line back to the original's endpoints.
              // A line covering both ends leaves two disjoint stretches.
              const original = keepK ? k : e, free = keepK ? e : k;
              const start = along(original.p1) < along(original.p2) ? original.p1 : original.p2;
              const end = start === original.p1 ? original.p2 : original.p1;
              const pieces: LineEntity[] = [];
              for (const point of [free.p1, free.p2]) {
                const edge = along(point) < along(start) - tol ? start :
                  along(point) > along(end) + tol ? end : null;
                if (!edge) continue;
                pieces.push({ ...free, id: pieces.length ? createId() : free.id,
                  p1: point === free.p1 ? point : edge, p2: point === free.p1 ? edge : point });
              }
              trimmedLines!.set(free.id, pieces);
              kept[i] = original;
              for (const piece of pieces) {
                bucket.push(kept.length);
                kept.push(piece);
                comparableKept.push(piece);
                mergedIdSet.add(piece.id);
              }
              mergedCount++;
              removedEntities.push(free);
              merged = true;
              break;
            }
          }
        }
        // Collinear overlapping merge
        const m = mergeCollinearSegments({ p1: k.p1, p2: k.p2 }, { p1: e.p1, p2: e.p2 }, tol);
        if (m) {
          follow(e.id, k.id);
          kept[i] = { ...k, p1: m.p1, p2: m.p2 };
          mergedCount++;
          removedEntities.push(e);
          mergedIdSet.add(k.id);
          merged = true;
          break;
        }
      }
      if (!merged) keep();
      continue;
    }

    const dup = bucket.find((i) => sameOverkillGeometry(kept[i], e, tol));
    if (dup !== undefined) {
      follow(e.id, kept[dup].id);
      removedCount++;
      removedEntities.push(e);
    } else keep();
  }

  // Count overlapping/duplicate objects kept apart strictly because their importedZ values differ,
  // so OVERKILL can explain why they stayed and point the user to FLATTEN.
  let zSkipped = 0;
  if (hasNonZeroImportedZ && comparableKept.length >= 2) {
    const byBaseStyle = new Map<string, CadEntity[]>();
    for (const e of comparableKept) {
      const k = `${e.type}\u0000${overkillStyleKeyBase(e)}`;
      const list = byBaseStyle.get(k);
      if (list) list.push(e);
      else byBaseStyle.set(k, [e]);
    }
    for (const group of byBaseStyle.values()) {
      if (group.length < 2) continue;
      const firstZ = normalizedImportedZ(group[0]);
      if (group.every((g) => normalizedImportedZ(g) === firstZ)) continue;
      const flatGroup = group.map((g) => (g.importedZ === undefined ? g : { ...g, importedZ: undefined }));
      const probe = overkillDocument({ ...doc, entities: flatGroup }, tol, undefined, strictOverlap);
      zSkipped += probe.removedCount + probe.mergedCount;
    }
  }

  const cleaned = removedCount > 0 || mergedCount > 0 ? { ...doc, entities: kept } : doc;
  if (replacements?.size) {
    cleaned.isoLinks = followIsoDuplicates(doc.isoLinks!, replacements);
  }
  return {
    doc: cleaned,
    removedCount,
    mergedCount,
    ...(partialIsoOverlap ? { partialIsoOverlap } : {}),
    ...(trimmedLines?.size ? { trimmedLines } : {}),
    removedEntities,
    mergedIds: [...mergedIdSet],
    hiddenSkipped,
    zSkipped,
  };
}

/** AutoCAD ARRAYPATH: Array selected objects evenly along a curve entity */
/** How an older release placed a path array: only to recognise arrays saved by it, never to place new items. */
export interface PathArrayOptions extends SampleAlongOptions {
  /**
   * The places counted from the path's start, with each copy's reference point put on the path there (releases up to
   * arraypath-kilde-paa-sti; with `legacy` also the sampling from before the closed-path fix).
   */
  fromPathStart?: boolean;
}

/**
 * ARRAYPATH: copies of `entities` along `pathEntity`, counted from the source's own place on the path (see
 * `pathArrayPlaces`). Each copy moves the way the path does from there: it is moved by P(σ) − P(s0) and, with
 * `alignToPath`, turned about P(σ) by the change of the path's direction, so a source on the path gives copies on the
 * path and a source beside it keeps its distance. Never a copy on the source or two on each other: should turning put
 * two items in one place (a source in the centre of a circle path), the copies are only moved.
 */
export function createPathArray(
  entities: readonly CadEntity[],
  pathEntity: CadEntity,
  doc: CadDocument,
  mode: 'count' | 'distance',
  value: number,
  alignToPath = true,
  options: PathArrayOptions = {},
  onItem?: (step: ArrayCopyItem) => void,
): CadEntity[] {
  if (entities.length === 0) return [];
  const prims = entityToPrimitives(pathEntity, doc);
  const baseRef = getEntitySetRefPoint(entities, doc);
  let anchor: PathSample;
  let places: PathSample[];
  let anchorAt: Point2D;
  if (options.fromPathStart) {
    const samples = sampleAlongPrimitives(prims, mode, value, options);
    if (samples.length < 2) return [];
    anchor = samples[0];
    places = samples.slice(1);
    anchorAt = baseRef; // the older placement put the reference point itself on each place
  } else {
    const found = pathArrayPlaces(prims, mode, value, baseRef);
    if (!found || found.places.length === 0) return [];
    ({ anchor, places } = found);
    anchorAt = anchor.point;
  }
  let turn = alignToPath;
  if (turn && !options.fromPathStart) {
    // Where the reference point of each item ends up; any two together → move only.
    const at = [baseRef, ...places.map((s) => rotatePoint(pt(baseRef.x + s.point.x - anchorAt.x, baseRef.y + s.point.y - anchorAt.y), s.point, s.tangentAngle - anchor.tangentAngle))];
    let span = 0;
    for (const q of at) span = Math.max(span, Math.abs(q.x - baseRef.x), Math.abs(q.y - baseRef.y));
    const tol = 1e-6 * Math.max(1, span);
    outer: for (let i = 0; i < at.length; i++) {
      for (let j = i + 1; j < at.length; j++) {
        if (Math.abs(at[i].x - at[j].x) <= tol && Math.abs(at[i].y - at[j].y) <= tol) {
          turn = false;
          break outer;
        }
      }
    }
  }

  const out: CadEntity[] = [];
  for (const s of places) {
    const dx = s.point.x - anchorAt.x;
    const dy = s.point.y - anchorAt.y;
    const rotRad = turn ? s.tangentAngle - anchor.tangentAngle : 0;
    const idMap = onItem ? new Map<string, string>() : undefined;
    const copies = cloneEntitySetWithRemap(
      entities,
      (e) => {
        let copy = translateEntity(e, dx, dy);
        if (turn) {
          copy = rotateEntity(copy, s.point, rotRad);
        }
        return withoutNestSheetBox(copy);
      },
      undefined,
      idMap,
    );
    if (onItem && idMap) {
      onItem(turn ? { copies, idMap, dx, dy, rotationCenter: s.point, rotationRad: rotRad } : { copies, idMap, dx, dy });
    }
    out.push(...copies);
  }
  return out;
}

/** AutoCAD CENTERMARK: Create center cross lines on a Circle or Arc */
export function createCenterMark(target: CircleEntity | ArcEntity, doc: CadDocument): LineEntity[] {
  const layer = doc.layers.some((l) => l.name === 'CENTER') ? 'CENTER' : doc.currentLayer;
  const ext = target.radius * 1.18;
  const base = {
    ...(doc.entities.includes(target) ? { centerMarkOf: target.id } : {}),
    layer,
    color: 'BYLAYER' as const,
    linetype: 'CENTER' as const,
    lineweight: -1,
    ltscale: 1,
  };
  return [
    {
      ...base,
      id: createId(),
      type: 'line',
      p1: { x: target.center.x - ext, y: target.center.y },
      p2: { x: target.center.x + ext, y: target.center.y },
    },
    {
      ...base,
      id: createId(),
      type: 'line',
      p1: { x: target.center.x, y: target.center.y - ext },
      p2: { x: target.center.x, y: target.center.y + ext },
    },
  ];
}

/** Standard centerline overhang beyond endpoints in drawing units (3.5 mm metric, 0.12 in imperial). */
function centerlineExtensionForUnits(units: CadDocument['settings']['units']): number {
  switch (units) {
    case 'cm':
      return 0.35;
    case 'm':
      return 0.0035;
    case 'in':
      return 0.12;
    case 'ft':
      return 0.01;
    default:
      return 3.5;
  }
}

/** AutoCAD CENTERLINE: Create centerline bisector between two Line segments */
export function createCenterLineBetweenLines(
  l1: LineEntity | Pick<LineEntity, 'p1' | 'p2'>,
  l2: LineEntity | Pick<LineEntity, 'p1' | 'p2'>,
  doc: CadDocument,
  pick1?: Point2D,
  pick2?: Point2D,
): LineEntity {
  const d1 = unitDir(l1.p1, l1.p2);
  const d2 = unitDir(l2.p1, l2.p2);
  const cross = d1.x * d2.y - d1.y * d2.x;
  const ext = centerlineExtensionForUnits(doc.settings.units);

  let sPt: Point2D;
  let ePt: Point2D;
  let dir: Point2D;

  if (Math.abs(cross) < 1e-9) {
    // Parallel (or collinear) lines
    const sameDir = d1.x * d2.x + d1.y * d2.y >= 0;
    const b1 = sameDir ? l2.p1 : l2.p2;
    const b2 = sameDir ? l2.p2 : l2.p1;
    const perpDist = Math.abs((l2.p1.x - l1.p1.x) * d1.y - (l2.p1.y - l1.p1.y) * d1.x);
    const mid1 = midpoint(l1.p1, l1.p2);
    const mid2 = midpoint(l2.p1, l2.p2);
    if (perpDist < 1e-7 && dist(mid1, mid2) > 1e-7) {
      sPt = mid1;
      ePt = mid2;
    } else {
      sPt = midpoint(l1.p1, b1);
      ePt = midpoint(l1.p2, b2);
    }
    dir = dist(sPt, ePt) > EPS ? unitDir(sPt, ePt) : d1;
  } else {
    // Intersecting (or nearly parallel) lines: compute true angle bisector through the intersection I.
    const dx = l2.p1.x - l1.p1.x;
    const dy = l2.p1.y - l1.p1.y;
    const tI = (dx * d2.y - dy * d2.x) / cross;
    const I: Point2D = { x: l1.p1.x + tI * d1.x, y: l1.p1.y + tI * d1.y };

    const dot = (p: Point2D, v: Point2D) => (p.x - I.x) * v.x + (p.y - I.y) * v.y;
    const mid1 = midpoint(l1.p1, l1.p2);
    const mid2 = midpoint(l2.p1, l2.p2);

    let r1 = pick1 ? dot(pick1, d1) : 0;
    if (Math.abs(r1) < 1e-6) r1 = dot(mid1, d1);
    let r2 = pick2 ? dot(pick2, d2) : 0;
    if (Math.abs(r2) < 1e-6) r2 = dot(mid2, d2);

    const s1 = Math.abs(r1) >= 1e-6 ? (r1 >= 0 ? 1 : -1) : 1;
    const v1: Point2D = { x: d1.x * s1, y: d1.y * s1 };
    const s2 =
      Math.abs(r2) >= 1e-6
        ? r2 >= 0
          ? 1
          : -1
        : v1.x * d2.x + v1.y * d2.y >= 0
          ? 1
          : -1;
    const v2: Point2D = { x: d2.x * s2, y: d2.y * s2 };

    const bx = v1.x + v2.x;
    const by = v1.y + v2.y;
    const blen = Math.hypot(bx, by);
    const bisector: Point2D = blen > 1e-12 ? { x: bx / blen, y: by / blen } : { x: -v1.y, y: v1.x };

    const t1a = dot(l1.p1, v1);
    const t1b = dot(l1.p2, v1);
    const [a1, tA1, a2, tA2] = t1a <= t1b ? [l1.p1, t1a, l1.p2, t1b] : [l1.p2, t1b, l1.p1, t1a];

    const t2a = dot(l2.p1, v2);
    const t2b = dot(l2.p2, v2);
    const [b1, tB1, b2, tB2] = t2a <= t2b ? [l2.p1, t2a, l2.p2, t2b] : [l2.p2, t2b, l2.p1, t2a];

    // Intersect paired endpoint chords with the bisector via convex combination (avoids cancellation
    // for nearly parallel lines), clamping opposite-sign pairs at the intersection I.
    const bisectorPoint = (pa: Point2D, ta: number, pb: Point2D, tb: number): Point2D => {
      if (ta * tb > 0) {
        const lambda = ta / (ta + tb);
        return { x: pa.x + lambda * (pb.x - pa.x), y: pa.y + lambda * (pb.y - pa.y) };
      }
      return { x: I.x, y: I.y };
    };

    sPt = bisectorPoint(a1, tA1, b1, tB1);
    ePt = bisectorPoint(a2, tA2, b2, tB2);

    if (dist(sPt, ePt) < 1e-6) {
      const projs = [l1.p1, l1.p2, l2.p1, l2.p2].map((p) => dot(p, bisector));
      const pMin = Math.min(...projs);
      const pMax = Math.max(...projs);
      sPt = { x: I.x + bisector.x * pMin, y: I.y + bisector.y * pMin };
      ePt = { x: I.x + bisector.x * pMax, y: I.y + bisector.y * pMax };
    }
    dir = dist(sPt, ePt) > EPS ? unitDir(sPt, ePt) : bisector;
  }

  const layer = doc.layers.some((l) => l.name === 'CENTER') ? 'CENTER' : doc.currentLayer;
  return {
    id: createId(),
    type: 'line',
    layer,
    color: 'BYLAYER',
    linetype: 'CENTER',
    lineweight: -1,
    ltscale: 1,
    p1: { x: sPt.x - dir.x * ext, y: sPt.y - dir.y * ext },
    p2: { x: ePt.x + dir.x * ext, y: ePt.y + dir.y * ext },
  };
}

export interface PowerTrimOptions {
  resolvePair?: Parameters<typeof prepareSplitTransfer>[3];
  /** When true (e.g. Shift held during TRIM drag), extends crossed entities instead of trimming. */
  extendMode?: boolean;
  /** Optional restricted set of cutting/boundary edge IDs (default: all visible entities). */
  cuttingEdgeIds?: ReadonlySet<string>;
}

export interface PowerTrimResult {
  removed?: number;
  detached?: number;
  doc: CadDocument;
  modifiedCount: number;
  affectedIds: string[];
}

/**
 * GAP-03: PowerTrim / Freehand Drag Trim (or Shift-Extend) along a world-space drag polyline.
 * Crosses entities in exact stroke order, respects locked layers, and returns one atomic document state
 * so an entire drag stroke forms a single Undo entry.
 */
export function powerTrimAlongStroke(
  doc: CadDocument,
  strokePoints: readonly Point2D[],
  options: PowerTrimOptions = {},
): PowerTrimResult {
  if (strokePoints.length < 2) {
    return { doc, modifiedCount: 0, affectedIds: [] };
  }

  let removed = 0, detached = 0;
  let curDoc = doc;
  let modifiedCount = 0;
  const affectedIds: string[] = [];
  const extendMode = Boolean(options.extendMode);

  // Broad-phase BBox cache keyed by entity object reference (zero deep-clones, invalidated on mutation)
  const bboxCache = new WeakMap<CadEntity, BBox>();
  const getEntBBox = (ent: CadEntity, d: CadDocument): BBox => {
    let bb = bboxCache.get(ent);
    if (!bb) {
      bb = entityBBox(ent, d);
      bboxCache.set(ent, bb);
    }
    return bb;
  };

  for (let i = 0; i < strokePoints.length - 1; i++) {
    const s1 = strokePoints[i];
    const s2 = strokePoints[i + 1];
    const segLen = dist(s1, s2);
    if (!(segLen > 1e-6)) continue;

    const isLastSeg = i === strokePoints.length - 2;
    const segMinX = Math.min(s1.x, s2.x) - 1e-4;
    const segMaxX = Math.max(s1.x, s2.x) + 1e-4;
    const segMinY = Math.min(s1.y, s2.y) - 1e-4;
    const segMaxY = Math.max(s1.y, s2.y) + 1e-4;

    const strokePrim = { kind: 'segment' as const, p1: s1, p2: s2 };
    const strokeHits: Array<{ entId: string; hit: Point2D; t: number }> = [];

    for (const ent of curDoc.entities) {
      if (
        ent.type !== 'line' &&
        ent.type !== 'arc' &&
        ent.type !== 'circle' &&
        ent.type !== 'polyline' &&
        ent.type !== 'ellipse' &&
        ent.type !== 'spline'
      ) {
        continue;
      }
      if (!isEntityVisible(ent, curDoc) || isEntityLocked(ent, curDoc)) continue;
      if (
        (curDoc.constraints ?? []).some(
          (c) =>
            c.kind === 'fix' &&
            !(c.pointIndices?.length && c.anchorPoints?.length === c.pointIndices.length) &&
            c.entityIds.includes(ent.id),
        )
      ) {
        continue;
      }
      // Fast broad-phase BBox cull before decomposing entity into primitives
      const eb = getEntBBox(ent, curDoc);
      if (
        !isBBoxValid(eb) ||
        eb.maxX < segMinX ||
        eb.minX > segMaxX ||
        eb.maxY < segMinY ||
        eb.minY > segMaxY
      ) {
        continue;
      }
      const prims = entityToPrimitives(ent, curDoc);
      for (const ep of prims) {
        const pts = intersectPrimitives(strokePrim, ep, false);
        for (const h of pts) {
          const t = projectPointOnLine(h, s1, s2).t;
          // Half-open [0, 1) on non-final segments prevents double-processing hits at shared stroke vertices
          const inRange = isLastSeg
            ? t >= -1e-6 && t <= 1 + 1e-6
            : t >= -1e-6 && t < 1 - 1e-6;
          if (inRange) {
            strokeHits.push({ entId: ent.id, hit: h, t });
          }
        }
      }
    }

    strokeHits.sort((a, b) => a.t - b.t);
    const handledInStep = new Set<string>();
    for (const item of strokeHits) {
      if (handledInStep.has(item.entId)) continue;
      const ent = curDoc.entities.find((e) => e.id === item.entId);
      if (!ent) continue;
      if (extendMode) {
        const extRes = extendEntityAtPoint(curDoc, ent, item.hit, options.cuttingEdgeIds);
        if (!extRes) continue;
        handledInStep.add(item.entId);
        curDoc = {
          ...curDoc,
          entities: curDoc.entities.map((e) => (e.id === item.entId ? extRes : e)),
        };
      } else {
        const trimRes = trimEntityAtPoint(curDoc, ent, item.hit, options.cuttingEdgeIds);
        if (!trimRes) continue;
        handledInStep.add(item.entId);
        const cut = prepareSplitTransfer(curDoc, ent, trimRes.addEntities, options.resolvePair);
        curDoc = cut.next;
        removed += cut.removed;
        detached += cut.detached;
      }
      modifiedCount++;
      affectedIds.push(item.entId);
    }
  }

  return { doc: curDoc, modifiedCount, affectedIds, removed, detached };
}
