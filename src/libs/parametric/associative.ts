import type { ArcEntity, CadDocument, CadEntity, DimensionEntity, ParametricConstraint, RegionCurveSpan, RegionEntity } from '../core/types';
import { jambAfterHingeChange, jambVisitor, resolveJamb } from '../core/jambDimensions';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { LOST_DIMENSION_VALUE, withLostDimensionValue } from '../core/dimensionLostValue';
import { syncHoleCountScope, type HoleCountNotice } from '../core/holeCountSync';
import {
  exactFillLoopTags,
  exactTagFromEntity,
  extractClosedLoop,
  extractLooseClosedLoops,
  getTracedLoopSourceIds,
} from '../core/entityOps';
import {
  type CompiledRegionSnap,
  findRegionCorner,
  findRegionCurve,
  getCachedPolylineTessellatedCurves,
  getCachedRegionSnapData,
  sameCompiledCurveSpan,
} from '../core/regionSnap';
import { clipEditedFill, updateCircleFillBoundary } from '../core/fillArea';
import {
  add,
  normalizeAngle,
  isFullEllipseSweep,
  pointOnEllipse,
  angleBetweenPoints,
  arcEndpoints,
  arcMidpoint,
  arcSweepCCW,
  bulgeToArc,
  dist,
  eqPt,
  interiorPointOfPolygon,
  pointInPolygon,
  polarPoint,
  polygonArea,
  polygonCentroid,
  scale,
  sub,
  type ExactLoopArea,
  type Point2D,
} from '../geom/index';
import { polylineSegmentBulge, polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';
import { withMeasuredArcExtent } from '../core/radialArcExtent';

type Ref = NonNullable<DimensionEntity['assocRef1']>;
type Anchor = { ref: Ref; point: Point2D; entity: CadEntity };
export interface DimensionPickedSnap {
  kind?: string | null;
  entityId?: string;
  pointIndex?: number;
  point?: Point2D;
}

/** A ref to a curved polyline bulge segment (radius / diameter / arc length): the segment starts at `vertexIndex`. */
const isSegmentArcRef = (ref: Ref | undefined): boolean => ref?.vertexIndex !== undefined && ref.loopIndex === undefined &&
  (ref.pointRole === 'center' || ref.pointRole === 'rim' || ref.pointRole === 'start' || ref.pointRole === 'end');

/** A ref to a tessellated circular span on a polyline (`loopIndex === -1`). */
const isTessPolylineRef = (ref: Ref | undefined): boolean => ref?.loopIndex === -1 && ref.vertexIndex !== undefined &&
  (ref.pointRole === 'center' || ref.pointRole === 'rim' || ref.pointRole === 'start' || ref.pointRole === 'end');

const ARC_LOST_TEXT: Partial<Record<DimensionEntity['dimType'], string>> = {
  radius: LOST_DIMENSION_VALUE.radius, diameter: LOST_DIMENSION_VALUE.diameter, arcLength: LOST_DIMENSION_VALUE.arcLength,
};

/**
 * The polyline arc a dimension measured is gone (made sharp or straight): the dimension stays where it was, no longer
 * associative, and shows "R?" / "Ø?" / "⌒?" instead of a value that no longer belongs to anything. A text of the
 * user's own without the measured value (`<>`) is kept.
 */
function withoutArc(dim: DimensionEntity): DimensionEntity {
  // The arc is gone, so there is no arc end to extend from either.
  const { assocRef1: _r1, assocRef2: _r2, assocRef3: _r3, arcExtent: _ext, ...rest } = dim;
  return withLostDimensionValue(rest as DimensionEntity, ARC_LOST_TEXT[dim.dimType]);
}

function* anchors(entity: CadEntity): Generator<Anchor> {
  const anchor = (pointRole: Ref['pointRole'], point: Point2D, vertexIndex?: number): Anchor => ({
    point,
    entity,
    ref: vertexIndex === undefined ? { entityId: entity.id, pointRole } : { entityId: entity.id, pointRole, vertexIndex },
  });
  switch (entity.type) {
    case 'line':
      yield anchor('p1', entity.p1);
      yield anchor('p2', entity.p2);
      break;
    case 'circle': case 'ellipse':
      yield anchor('center', entity.center);
      if (entity.type === 'ellipse' && entity.startAngle !== undefined && entity.endAngle !== undefined &&
          !isFullEllipseSweep(entity.startAngle, entity.endAngle)) {
        yield anchor('start', pointOnEllipse(entity, entity.startAngle));
        yield anchor('end', pointOnEllipse(entity, entity.endAngle));
      }
      break;
    case 'arc': {
      const ends = arcEndpoints(entity);
      yield anchor('center', entity.center);
      yield anchor('start', ends.start);
      yield anchor('end', ends.end);
      break;
    }
    case 'polyline': case 'spline': {
      const points = entity.type === 'polyline' ? entity.vertices : entity.points;
      for (const [i, point] of points.entries()) yield anchor('vertex', point, i);
      break;
    }
    case 'point':
      yield anchor('vertex', entity.position, 0);
      break;
    case 'region': {
      const snapData = getCachedRegionSnapData(entity);
      for (const c of snapData.corners) {
        yield {
          point: { x: c.x, y: c.y },
          entity,
          ref: { entityId: entity.id, pointRole: 'vertex', loopIndex: c.loopIndex, vertexIndex: c.vertexIndex },
        };
      }
      for (const curve of snapData.curves) {
        yield {
          point: curve.center,
          entity,
          ref: { entityId: entity.id, pointRole: 'center', vertexIndex: curve.curveIndex },
        };
      }
      break;
    }
  }
}

/**
 * Priority when multiple geometric anchors coincide at the same point (lower is preferred):
 * demote ARC centers below coincident endpoints (578e6bd95: so a linear dimension on a corner sitting
 * on an arc center follows the line rather than the arc center), while full CIRCLE centers (holes)
 * keep beta.38's draw-order parity with coincident lines and polylines.
 */
function anchorCoincidentRank(anchor: Anchor): number {
  if (anchor.ref.pointRole === 'center') {
    return anchor.entity.type === 'arc' ? 2 : 0;
  }
  if (anchor.entity.type === 'line' || anchor.entity.type === 'polyline') return 0;
  return 1;
}

function matchExplicitSnapAnchor(
  candidates: readonly CadEntity[],
  snap: DimensionPickedSnap | null | undefined,
  pos: Point2D,
  tol: number,
): Anchor | undefined {
  if (!snap?.entityId || !snap.kind) return undefined;
  if (snap.point && dist(snap.point, pos) > tol) return undefined;
  const target = candidates.find((e) => e.id === snap.entityId);
  if (!target) return undefined;
  const wantCenter = snap.kind === 'center';
  const wantEndpoint = snap.kind === 'endpoint';
  const wantNode = snap.kind === 'node';
  if (!wantCenter && !wantEndpoint && !wantNode) return undefined;

  let best: Anchor | undefined;
  let bestDist = tol;
  let bestExactIdx = false;
  for (const a of anchors(target)) {
    const d = dist(pos, a.point);
    if (d > tol) continue;
    if (wantCenter && a.ref.pointRole !== 'center') continue;
    if (wantEndpoint && a.ref.pointRole === 'center') continue;
    if (wantNode && !(target.type === 'point' && a.ref.pointRole === 'vertex')) continue;
    const exactIdx =
      snap.pointIndex !== undefined &&
      ((target.type === 'line' && ((snap.pointIndex === 0 && a.ref.pointRole === 'p1') || (snap.pointIndex === 1 && a.ref.pointRole === 'p2'))) ||
        (target.type === 'arc' &&
          ((snap.pointIndex === 0 && a.ref.pointRole === 'start') ||
            (snap.pointIndex === 1 && a.ref.pointRole === 'end') ||
            (snap.pointIndex === 2 && a.ref.pointRole === 'center'))) ||
        ((target.type === 'polyline' || target.type === 'spline') && a.ref.vertexIndex === snap.pointIndex));
    if (!best || (exactIdx && !bestExactIdx && d <= bestDist + 1e-6) || (exactIdx === bestExactIdx && d < bestDist)) {
      best = a;
      bestDist = d;
      bestExactIdx = exactIdx;
    }
  }
  return best;
}

function attach(dim: DimensionEntity, p1: Point2D, p2: Point2D, p3?: Point2D): DimensionEntity {
  const p3Same = p3 === undefined ? dim.p3 === undefined : dim.p3 !== undefined && eqPt(p3, dim.p3, 0);
  if (eqPt(p1, dim.p1, 0) && eqPt(p2, dim.p2, 0) && p3Same) return dim;
  if (dim.dimType === 'angular' && dim.p3 && p3) {
    const oldA1 = normalizeAngle(angleBetweenPoints(dim.p1, dim.p2));
    const oldA2 = normalizeAngle(angleBetweenPoints(dim.p1, dim.p3));
    const oldSweepCCW = arcSweepCCW(oldA1, oldA2);
    const oldR = dist(dim.p1, dim.textPos);
    let inFirst = oldSweepCCW <= Math.PI;
    let frac = 0.5;
    if (oldR > 1e-6) {
      const aT = normalizeAngle(angleBetweenPoints(dim.p1, dim.textPos));
      const rel = normalizeAngle(aT - oldA1);
      const onBoundary = rel < 1e-4 || Math.abs(rel - Math.PI * 2) < 1e-4 || Math.abs(rel - oldSweepCCW) < 1e-4;
      if (!onBoundary) {
        inFirst = rel <= oldSweepCCW;
        const chosenSweep = inFirst ? oldSweepCCW : arcSweepCCW(oldA2, oldA1);
        const chosenRel = inFirst ? rel : normalizeAngle(aT - oldA2);
        if (chosenSweep > 1e-6) frac = Math.min(0.95, Math.max(0.05, chosenRel / chosenSweep));
      }
    }
    const newA1 = normalizeAngle(angleBetweenPoints(p1, p2));
    const newA2 = normalizeAngle(angleBetweenPoints(p1, p3));
    const newStart = inFirst ? newA1 : newA2;
    const newSweep = inFirst ? arcSweepCCW(newA1, newA2) : arcSweepCCW(newA2, newA1);
    const radius = Math.max(oldR, 1e-3);
    const nextTextPos = polarPoint(p1, radius, newStart + newSweep * frac);
    const vShift = sub(p1, dim.p1);
    return {
      ...dim,
      p1: { ...p1 },
      p2: { ...p2 },
      p3: { ...p3 },
      textPos: nextTextPos,
      ...(dim.userTextPos ? { userTextPos: add(dim.userTextPos, vShift) } : {}),
    };
  }
  const shift = scale(add(sub(p1, dim.p1), sub(p2, dim.p2)), 0.5);
  return {
    ...dim,
    p1: { ...p1 },
    p2: { ...p2 },
    ...(p3 !== undefined ? { p3: { ...p3 } } : {}),
    textPos: add(dim.textPos, shift),
    // A moved value keeps its place beside the dimension (maal-tekst-udenfor-01).
    ...(dim.userTextPos ? { userTextPos: add(dim.userTextPos, shift) } : {}),
  };
}

export function bindDimensionAssociations(
  dim: DimensionEntity,
  doc: CadDocument,
  tol = 1e-4,
  preferredEntityId?: string,
  pickedSnaps?: readonly (DimensionPickedSnap | null | undefined)[],
  allowedEntityIds?: ReadonlySet<string>,
): DimensionEntity {
  const block = Object.values(doc.blocks).find(b => b.entities.some(e => e.id === dim.id));
  const paper = doc.layouts.find(l => l.paperEntities?.some(e => e.id === dim.id))
    ?? (doc.entities.some(e => e.id === dim.id) ? undefined : doc.layouts.find(l => l.id === doc.activeSpace));
  const allCandidates = block?.entities ?? (paper?.paperEntities ? [...paper.paperEntities, ...doc.entities] : doc.entities);
  const candidates = allowedEntityIds ? allCandidates.filter((e) => allowedEntityIds.has(e.id)) : allCandidates;

  // Direct binding when caller knows the exact picked circle/arc (prevents concentric circles or lines at center from hijacking!)
  if (preferredEntityId) {
    const picked = candidates.find((e) => e.id === preferredEntityId);
    if (
      picked &&
      (picked.type === 'circle' || picked.type === 'arc') &&
      (dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged')
    ) {
      const rimAng = angleBetweenPoints(picked.center, dim.p2);
      const exactRim = polarPoint(picked.center, picked.radius, rimAng);
      return {
        ...attach(dim, picked.center, exactRim),
        assocRef1: { entityId: picked.id, pointRole: 'center' },
        assocRef2: { entityId: picked.id, pointRole: 'rim', angle: rimAng },
      };
    }
    if (picked && picked.type === 'region' && (dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged')) {
      const snap = getCachedRegionSnapData(picked);
      const dimRad = dist(dim.p1, dim.p2);
      let bestCurve: Extract<CompiledRegionSnap['curves'][number], { kind: 'circle' | 'arc' }> | undefined;
      let bestScore = Infinity;
      for (const c of snap.curves) {
        if (c.kind === 'ellipse') continue;
        const centerErr = dist(dim.p1, c.center);
        const radErr = Math.abs(dimRad - c.radius);
        if (centerErr <= Math.max(tol, 1e-2) && radErr <= Math.max(tol, 1e-2)) {
          const score = centerErr + radErr;
          if (score < bestScore) {
            bestScore = score;
            bestCurve = c;
          }
        }
      }
      if (bestCurve) {
        const rimAng = angleBetweenPoints(bestCurve.center, dim.p2);
        const exactRim = polarPoint(bestCurve.center, bestCurve.radius, rimAng);
        return {
          ...attach(dim, bestCurve.center, exactRim),
          assocRef1: { entityId: picked.id, pointRole: 'center', vertexIndex: bestCurve.curveIndex },
          assocRef2: { entityId: picked.id, pointRole: 'rim', vertexIndex: bestCurve.curveIndex, angle: rimAng },
        };
      }
    }
    if (picked && picked.type === 'arc' && dim.dimType === 'arcLength') {
      const ends = arcEndpoints(picked);
      return {
        ...attach(dim, picked.center, ends.start, ends.end),
        assocRef1: { entityId: picked.id, pointRole: 'center' },
        assocRef2: { entityId: picked.id, pointRole: 'start' },
        assocRef3: { entityId: picked.id, pointRole: 'end' },
      };
    }
  }

  // Fallback for radial/diameter/jogged dimensions when no picked ID was supplied: match BOTH center AND radius!
  if (dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged') {
    const dimRad = dist(dim.p1, dim.p2);
    let bestCircle: Extract<CadEntity, { type: 'circle' | 'arc' }> | undefined;
    let bestScore = Infinity;
    for (const entity of candidates) {
      if (entity.type !== 'circle' && entity.type !== 'arc') continue;
      const centerErr = dist(dim.p1, entity.center);
      const radErr = Math.abs(dimRad - entity.radius);
      if (centerErr <= tol && radErr <= Math.max(tol, 1e-2)) {
        const score = centerErr + radErr;
        if (score < bestScore) {
          bestScore = score;
          bestCircle = entity;
        }
      }
    }
    if (bestCircle) {
      const rimAng = angleBetweenPoints(bestCircle.center, dim.p2);
      const exactRim = polarPoint(bestCircle.center, bestCircle.radius, rimAng);
      return {
        ...attach(dim, bestCircle.center, exactRim),
        assocRef1: { entityId: bestCircle.id, pointRole: 'center' },
        assocRef2: { entityId: bestCircle.id, pointRole: 'rim', angle: rimAng },
      };
    }
  }

  const positions: Point2D[] = dim.p3 ? [dim.p1, dim.p2, dim.p3] : [dim.p1, dim.p2];
  const explicit: (Anchor | undefined)[] = positions.map((p, i) =>
    matchExplicitSnapAnchor(candidates, pickedSnaps?.[i], p, tol),
  );
  const perPos: Array<Array<{ anchor: Anchor; dist: number; rank: number }>> = positions.map(() => []);
  const minDist = positions.map(() => Infinity);

  for (const entity of candidates) {
    for (const anchor of anchors(entity)) {
      positions.forEach((p, i) => {
        if (explicit[i]) return;
        const d = dist(p, anchor.point);
        if (d <= tol) {
          perPos[i].push({ anchor, dist: d, rank: anchorCoincidentRank(anchor) });
          if (d < minDist[i]) minDist[i] = d;
        }
      });
    }
  }

  if ((dim.dimType === 'linear' || dim.dimType === 'aligned') && candidates.some(e => e.type === 'insert')) {
    const visit = jambVisitor(doc, allCandidates);
    for (const entity of candidates) {
      if (entity.type !== 'insert' || !isEntityVisible(entity, doc)) continue;
      visit(entity, (point, ref) => {
        positions.forEach((p, i) => {
          if (explicit[i]) return;
          const d = dist(p, point);
          if (d > tol) return;
          const anchor = { entity, point, ref };
          if (pickedSnaps?.[i]?.entityId === entity.id) explicit[i] = anchor;
          perPos[i].push({ anchor, dist: d, rank: 1 });
          minDist[i] = Math.min(minDist[i], d);
        });
      });
    }
  }
  const best: (Anchor | undefined)[] = explicit.slice();
  const tieTol = 1e-6;
  for (let i = 0; i < positions.length; i++) {
    if (best[i]) continue;
    const nearBest = perPos[i].filter((c) => c.dist <= minDist[i] + tieTol);
    nearBest.sort((a, b) => a.rank - b.rank || a.dist - b.dist);
    best[i] = nearBest[0]?.anchor;
  }

  // For linear/aligned dimensions, if neither endpoint was explicitly pinned elsewhere (nor already bound
  // to a circle center by draw order) and a single line/polyline has coincident endpoints at BOTH p1 and p2,
  // prefer that shared entity for both ends.
  if (
    (dim.dimType === 'linear' || dim.dimType === 'aligned') &&
    positions.length >= 2 &&
    !explicit[0] &&
    !explicit[1] &&
    best[0]?.entity.type !== 'circle' &&
    best[1]?.entity.type !== 'circle'
  ) {
    const isLineOrPoly = (c: { anchor: Anchor; dist: number; rank: number }) =>
      c.rank === 0 && (c.anchor.entity.type === 'line' || c.anchor.entity.type === 'polyline');
    const near0 = perPos[0].filter((c) => c.dist <= minDist[0] + tieTol && isLineOrPoly(c));
    const near1 = perPos[1].filter((c) => c.dist <= minDist[1] + tieTol && isLineOrPoly(c));
    let shared: [Anchor, Anchor] | undefined;
    for (const a0 of near0) {
      const a1 = near1.find((c) => c.anchor.entity.id === a0.anchor.entity.id);
      if (a1) {
        shared = [a0.anchor, a1.anchor];
        break;
      }
    }
    if (shared) {
      best[0] = shared[0];
      best[1] = shared[1];
    }
  }

  const ref1 = best[0]?.ref;
  const ref2 = best[1]?.ref;
  const ref3 = best[2]?.ref;

  return {
    ...attach(dim, best[0]?.point ?? dim.p1, best[1]?.point ?? dim.p2, dim.p3 ? (best[2]?.point ?? dim.p3) : undefined),
    assocRef1: ref1,
    assocRef2: ref2,
    ...(ref3 ? { assocRef3: ref3 } : {}),
  };
}

/**
 * Detect geometry topology / endpoint-order changes (e.g., FILLET Polyline, REVERSE on LINE/POLYLINE/SPLINE/ARC,
 * PEDIT Reverse, or TRIM opening a closed polyline) and re-bind or drop affected dimension references so dimensions
 * NEVER jump to stale vertices or swapped endpoints!
 */
function isAssociativeDimension(entity: CadEntity): boolean {
  return entity.type === 'dimension' && Boolean(entity.assocRef1 || entity.assocRef2 || entity.assocRef3);
}

function isAssociativeHatch(entity: CadEntity): boolean {
  return (entity.type === 'hatch' || entity.type === 'gradient')
    && Boolean(entity.associativeIds?.length || entity.associativeLoopGroups?.length);
}

function resolveRegionAnchor(
  source: RegionEntity,
  ref: Ref,
  fallbackPoint?: Point2D,
  dimP1?: Point2D,
): Point2D | undefined {
  const snapData = getCachedRegionSnapData(source);
  if (ref.pointRole === 'vertex') {
    if (ref.loopIndex === undefined || ref.vertexIndex === undefined) return undefined;
    const corner = findRegionCorner(snapData, ref.loopIndex, ref.vertexIndex);
    return corner ? { x: corner.x, y: corner.y } : undefined;
  }
  if (ref.vertexIndex === undefined) return undefined;
  const curve = findRegionCurve(snapData, ref.vertexIndex);
  if (!curve) return undefined;
  if (ref.pointRole === 'center') return curve.center;
  if (ref.pointRole === 'rim' && (curve.kind === 'circle' || curve.kind === 'arc')) {
    const ang = ref.angle ?? (fallbackPoint && dimP1 ? angleBetweenPoints(dimP1, fallbackPoint) : 0);
    return polarPoint(curve.center, curve.radius, ang);
  }
  if ((ref.pointRole === 'start' || ref.pointRole === 'end') && curve.kind === 'arc') {
    const startAng = curve.clockwise ? curve.endAngle : curve.startAngle;
    const endAng = curve.clockwise ? curve.startAngle : curve.endAngle;
    return polarPoint(curve.center, curve.radius, ref.pointRole === 'start' ? startAng : endAng);
  }
  return undefined;
}

function isExactRegionReversal(prev: RegionEntity, next: RegionEntity): boolean {
  if (prev.loops.length !== next.loops.length || prev.loops.length === 0) return false;
  let anyChanged = false;
  for (let li = 0; li < prev.loops.length; li++) {
    const pLoop = prev.loops[li];
    const nLoop = next.loops[li];
    if (pLoop.length !== nLoop.length || pLoop.length < 2) return false;
    for (let i = 0; i < pLoop.length; i++) {
      if (!eqPt(pLoop[i], nLoop[nLoop.length - 1 - i], 1e-6)) return false;
      if (!anyChanged && !eqPt(pLoop[i], nLoop[i], 1e-6)) anyChanged = true;
    }
  }
  if (!anyChanged) return false;
  const pCurves = prev.curves ?? [];
  const nCurves = next.curves ?? [];
  if (pCurves.length !== nCurves.length) return false;
  for (let ci = 0; ci < pCurves.length; ci++) {
    const pc = pCurves[ci];
    const nc = nCurves[ci];
    if (pc.kind !== nc.kind || pc.loopIndex !== nc.loopIndex) return false;
    if (pc.kind !== 'smooth' && nc.kind !== 'smooth' && !eqPt(pc.center, nc.center, 1e-6)) return false;
  }
  return true;
}

function detachRegionDimension(
  dim: DimensionEntity,
  prevDim: DimensionEntity | undefined,
  locked: boolean,
): DimensionEntity {
  const { assocRef1: _r1, assocRef2: _r2, assocRef3: _r3, ...rest } = dim;
  if (!prevDim || locked) return rest as DimensionEntity;
  const restored: DimensionEntity = {
    ...(rest as DimensionEntity),
    p1: { ...prevDim.p1 },
    p2: { ...prevDim.p2 },
    textPos: { ...prevDim.textPos },
  };
  if (prevDim.p3) restored.p3 = { ...prevDim.p3 };
  else delete restored.p3;
  if (prevDim.userTextPos) restored.userTextPos = { ...prevDim.userTextPos };
  else delete restored.userTextPos;
  if (prevDim.jogPoint) restored.jogPoint = { ...prevDim.jogPoint };
  else delete restored.jogPoint;
  if (prevDim.breaks) restored.breaks = prevDim.breaks.map((b) => ({ ...b }));
  else delete restored.breaks;
  if (prevDim.ordinateOrigin) restored.ordinateOrigin = { ...prevDim.ordinateOrigin };
  else delete restored.ordinateOrigin;
  if (prevDim.ordinateRotation !== undefined) restored.ordinateRotation = prevDim.ordinateRotation;
  else delete restored.ordinateRotation;
  return restored;
}

/** Where an association ref points on its source entity (no circle-rim refs: ordinates bind to points). */
function anchorPoint(source: CadEntity | undefined, ref: Ref): Point2D | undefined {
  if (!source) return;
  if (source.type === 'region') return resolveRegionAnchor(source, ref);
  for (const a of anchors(source)) {
    if (a.ref.pointRole === ref.pointRole && a.ref.loopIndex === ref.loopIndex && a.ref.vertexIndex === ref.vertexIndex) return a.point;
  }
}

/**
 * An associative dimension stays on its geometry: when only the dimension was moved, rotated, mirrored or scaled,
 * `syncAssociativeDimensions` puts its points back on the unchanged geometry. An ordinate's origin and axes must
 * then stay as well, or its value would change although nothing moved. When the geometry moved too, the
 * transformed origin is kept (moving the whole drawing keeps the value).
 */
function keepAssociativeOrdinateFrames(prevById: Map<string, CadEntity>, nextDoc: CadDocument): CadDocument {
  let nextById: Map<string, CadEntity> | null = null;
  let entities: CadEntity[] | null = null;
  for (let i = 0; i < nextDoc.entities.length; i++) {
    const ent = nextDoc.entities[i];
    if (ent.type !== 'dimension' || ent.dimType !== 'ordinate' || !(ent.assocRef1 || ent.assocRef2)) continue;
    const prev = prevById.get(ent.id);
    if (!prev || prev === ent || prev.type !== 'dimension') continue;
    const po = prev.ordinateOrigin ?? { x: 0, y: 0 };
    const no = ent.ordinateOrigin ?? { x: 0, y: 0 };
    if (eqPt(po, no, 0) && (prev.ordinateRotation ?? 0) === (ent.ordinateRotation ?? 0)) continue;
    nextById ??= new Map(nextDoc.entities.map((e) => [e.id, e]));
    const refs = [ent.assocRef1, ent.assocRef2].filter((r): r is Ref => Boolean(r));
    const geometryStill = refs.every((r) => {
      const before = anchorPoint(prevById.get(r.entityId), r);
      const after = anchorPoint(nextById!.get(r.entityId), r);
      return before !== undefined && after !== undefined && eqPt(before, after, 1e-9);
    });
    if (!geometryStill) continue;
    entities ??= nextDoc.entities.slice();
    const kept: DimensionEntity = { ...ent };
    if (prev.ordinateOrigin) kept.ordinateOrigin = { ...prev.ordinateOrigin };
    else delete kept.ordinateOrigin;
    if (prev.ordinateRotation) kept.ordinateRotation = prev.ordinateRotation;
    else delete kept.ordinateRotation;
    entities[i] = kept;
  }
  return entities ? { ...nextDoc, entities } : nextDoc;
}

/** The segment of `next` with the same two end points as the segment of `prev` that starts at `start`. */
function remapSegmentStart(prev: CadEntity | undefined, next: CadEntity | undefined, start: number): number | undefined {
  if (prev?.type !== 'polyline' || next?.type !== 'polyline') return undefined;
  const s = polylineSegmentStart(prev, start);
  if (s < 0) return undefined;
  const a = prev.vertices[s];
  const b = prev.vertices[polylineSegmentEnd(prev, s)];
  const n = next.vertices.length;
  const segments = next.closed ? n : n - 1;
  for (let k = 0; k < segments; k++) {
    const p = next.vertices[k];
    const q = next.vertices[(k + 1) % n];
    if ((eqPt(p, a, 1e-3) && eqPt(q, b, 1e-3)) || (eqPt(p, b, 1e-3) && eqPt(q, a, 1e-3))) return k;
  }
  return undefined;
}

export function repairDimensionVertexRefs(
  prevDoc: CadDocument,
  nextDocIn: CadDocument,
  onDetach?: (dim: DimensionEntity) => void,
): CadDocument {
  // Fast-exit with zero Map/Array allocations when no associative dimensions exist in model or paper scopes
  const hasModelAssocDim = nextDocIn.entities.some(isAssociativeDimension);
  const hasLayoutAssocDim = nextDocIn.layouts.some((l) => Boolean(l.paperEntities?.some(isAssociativeDimension)));
  if (!hasModelAssocDim && !hasLayoutAssocDim) return nextDocIn;

  const prevById = new Map(prevDoc.entities.map((e) => [e.id, e]));
  const nextDoc = hasModelAssocDim ? keepAssociativeOrdinateFrames(prevById, nextDocIn) : nextDocIn;
  const topoChanged = new Map<string, Point2D[]>();
  const modifiedRegions = new Map<string, { prev: RegionEntity; next: RegionEntity; prevSnap?: CompiledRegionSnap; nextSnap?: CompiledRegionSnap; exactReversed?: boolean }>();
  const modifiedTessPolylines = new Map<string, { prev: Extract<CadEntity, { type: 'polyline' }>; next: Extract<CadEntity, { type: 'polyline' }> }>();
  const swappedLines = new Set<string>();
  const swappedArcs = new Set<string>();
  const reshapedArcs = new Map<string, { prev: ArcShape; next: ArcShape }>();
  // Polylines whose vertices moved without a topology change (STRETCH of a rounded corner): their curved segments
  // may be reshaped with one end kept, like an arc.
  const movedPolylines = new Set<string>();

  for (const nextEnt of nextDoc.entities) {
    const prevEnt = prevById.get(nextEnt.id);
    if (!prevEnt || prevEnt === nextEnt || prevEnt.type !== nextEnt.type) continue;

    if (nextEnt.type === 'line' && prevEnt.type === 'line') {
      if (
        eqPt(prevEnt.p1, nextEnt.p2, 1e-3) &&
        eqPt(prevEnt.p2, nextEnt.p1, 1e-3) &&
        !eqPt(prevEnt.p1, prevEnt.p2, 1e-3)
      ) {
        swappedLines.add(nextEnt.id);
      }
      continue;
    }

    if (nextEnt.type === 'arc' && prevEnt.type === 'arc') {
      const prevEnds = arcEndpoints(prevEnt);
      const nextEnds = arcEndpoints(nextEnt);
      if (
        eqPt(prevEnds.start, nextEnds.end, 1e-3) &&
        eqPt(prevEnds.end, nextEnds.start, 1e-3) &&
        !eqPt(prevEnds.start, prevEnds.end, 1e-3) &&
        eqPt(arcMidpoint(prevEnt), arcMidpoint(nextEnt), 1e-3)
      ) {
        swappedArcs.add(nextEnt.id);
      } else if (isOneEndArcReshape(prevEnt, nextEnt, prevEnds, nextEnds)) {
        reshapedArcs.set(nextEnt.id, { prev: prevEnt, next: nextEnt });
      }
      continue;
    }

    if (nextEnt.type === 'region' && prevEnt.type === 'region') {
      // Only inspect regions whose geometry or curve metadata actually changed (O(1) reference check skips unchanged ones).
      if (prevEnt.loops !== nextEnt.loops || prevEnt.curves !== nextEnt.curves) {
        modifiedRegions.set(nextEnt.id, { prev: prevEnt, next: nextEnt });
      }
      continue;
    }

    if (nextEnt.type === 'polyline' && prevEnt.type === 'polyline' && prevEnt.vertices !== nextEnt.vertices) {
      if (getCachedPolylineTessellatedCurves(prevEnt).length > 0) {
        modifiedTessPolylines.set(nextEnt.id, { prev: prevEnt, next: nextEnt });
      }
    }

    if (nextEnt.type !== 'polyline' && nextEnt.type !== 'spline') continue;
    const prevPts = prevEnt.type === 'polyline' ? prevEnt.vertices : (prevEnt as typeof nextEnt & { points: Point2D[] }).points;
    const nextPts = nextEnt.type === 'polyline' ? nextEnt.vertices : nextEnt.points;
    let changedTopology =
      prevPts.length !== nextPts.length ||
      (prevEnt.type === 'polyline' && nextEnt.type === 'polyline' && prevEnt.closed !== nextEnt.closed);
    if (!changedTopology && prevPts.length >= 2) {
      // Detect vertex reversal (REVERSE / PEDIT Reverse): every prev[i] matches next[n-1-i] while differing from next[i]
      const reversed =
        prevPts.every((p, i) => eqPt(p, nextPts[nextPts.length - 1 - i], 1e-3)) &&
        prevPts.some((p, i) => !eqPt(p, nextPts[i], 1e-3));
      if (reversed) changedTopology = true;
    }
    if (changedTopology) {
      topoChanged.set(nextEnt.id, nextPts);
    } else if (nextEnt.type === 'polyline' && prevPts !== nextPts) {
      movedPolylines.add(nextEnt.id);
    }
  }

  if (topoChanged.size === 0 && modifiedRegions.size === 0 && modifiedTessPolylines.size === 0 && swappedLines.size === 0 && swappedArcs.size === 0 && reshapedArcs.size === 0 &&
    movedPolylines.size === 0) return nextDoc;
  let nextById: Map<string, CadEntity> | null = null;

  const validateRegionRef = (ref: Ref): { ref: Ref | undefined; lost: boolean } => {
    const entry = modifiedRegions.get(ref.entityId)!;
    const { prev, next } = entry;
    const nextSnap = (entry.nextSnap ??= getCachedRegionSnapData(next));

    if (ref.pointRole === 'vertex') {
      const li = ref.loopIndex;
      const vi = ref.vertexIndex;
      if (
        li !== undefined &&
        vi !== undefined &&
        prev.loops.length === next.loops.length &&
        li >= 0 &&
        li < next.loops.length &&
        prev.loops[li].length === next.loops[li].length &&
        vi >= 0 &&
        vi < next.loops[li].length
      ) {
        const reversed = (entry.exactReversed ??= isExactRegionReversal(prev, next));
        const mappedVi = reversed ? next.loops[li].length - 1 - vi : vi;
        if (findRegionCorner(nextSnap, li, mappedVi) !== undefined) {
          return { ref: mappedVi === vi ? ref : { ...ref, vertexIndex: mappedVi }, lost: false };
        }
      }
      return { ref: undefined, lost: true };
    }

    if (ref.pointRole === 'center' || ref.pointRole === 'rim' || ref.pointRole === 'start' || ref.pointRole === 'end') {
      const ci = ref.vertexIndex;
      if (ci === undefined) return { ref: undefined, lost: true };
      const prevSnap = (entry.prevSnap ??= getCachedRegionSnapData(prev));
      const prevCurve = findRegionCurve(prevSnap, ci);
      if (
        !prevCurve ||
        prev.loops.length !== next.loops.length ||
        prevCurve.loopIndex < 0 ||
        prevCurve.loopIndex >= next.loops.length ||
        prev.loops[prevCurve.loopIndex].length !== next.loops[prevCurve.loopIndex].length
      ) {
        return { ref: undefined, lost: true };
      }
      const needCircular = ref.pointRole === 'rim' || ref.pointRole === 'start' || ref.pointRole === 'end';
      const compatibleKind = (cand: CompiledRegionSnap['curves'][number]) =>
        needCircular ? cand.kind === 'circle' || cand.kind === 'arc' : true;
      // Fast path: same curve slot index with matching structural span identity (loopIndex, startVertex, edgeCount)
      const sameIdx = findRegionCurve(nextSnap, ci);
      if (sameIdx && sameCompiledCurveSpan(prevCurve, sameIdx) && compatibleKind(sameIdx)) {
        return { ref, lost: false };
      }
      // Structural index shift (e.g. an unrelated tiny curve shrank below EPS during SCALE): match strictly by span slot, never by coordinate!
      let matchIndex = -1;
      for (let k = 0; k < nextSnap.curves.length; k++) {
        const cand = nextSnap.curves[k];
        if (sameCompiledCurveSpan(prevCurve, cand) && compatibleKind(cand)) {
          if (matchIndex >= 0) {
            matchIndex = -1;
            break;
          }
          matchIndex = cand.curveIndex;
        }
      }
      if (matchIndex >= 0) {
        return { ref: matchIndex === ci ? ref : { ...ref, vertexIndex: matchIndex }, lost: false };
      }
      return { ref: undefined, lost: true };
    }

    return { ref: undefined, lost: true };
  };

  const repairScope = (
    scope: CadEntity[],
    prevScopeById: Map<string, CadEntity>,
  ): { entities: CadEntity[]; changed: boolean } => {
    let anyUpdated = false;
    const nextScope = scope.map((ent) => {
      if (ent.type !== 'dimension') return ent;
      if (!(ent.assocRef1 || ent.assocRef2 || ent.assocRef3)) return ent;
      let lostArc = false;
      let lostRegionLink = false;
      let reshapedRim: { prev: ArcShape; next: ArcShape; angle: number } | undefined;
      const reshapedSegment = (id: string, vi: number): { prev: ArcShape; next: ArcShape } | undefined => {
        nextById ??= new Map(nextDoc.entities.map((e) => [e.id, e]));
        const prev = segmentArcShape(prevById.get(id), vi);
        const next = segmentArcShape(nextById.get(id), vi);
        if (!prev || !next) return undefined;
        return isOneEndArcReshape(prev, next, arcEndpoints(prev), arcEndpoints(next)) ? { prev, next } : undefined;
      };
      const previous = prevScopeById.get(ent.id);
      const fixRef = (ref: Ref | undefined, currentPt: Point2D | undefined, old?: Ref): Ref | undefined => {
        if (!ref) return ref;
        // A topology command can supply its own new segment indices.
        if (old && ref !== old && (ref.entityId !== old.entityId || ref.vertexIndex !== old.vertexIndex ||
            ref.wallFraction !== old.wallFraction || ref.pointRole !== old.pointRole)) return ref;
        if (swappedLines.has(ref.entityId)) {
          if (ref.pointRole === 'p1') {
            anyUpdated = true;
            return { ...ref, pointRole: 'p2' };
          }
          if (ref.pointRole === 'p2') {
            anyUpdated = true;
            return { ...ref, pointRole: 'p1' };
          }
          if (ref.pointRole === 'edge' && ref.edgeSign !== undefined) {
            anyUpdated = true;
            return { ...ref, edgeSign: ref.edgeSign === 1 ? -1 : 1 };
          }
        }
        const reshaped = ref.pointRole !== 'rim' || ref.angle === undefined ? undefined
          : ref.vertexIndex === undefined ? reshapedArcs.get(ref.entityId)
          : movedPolylines.has(ref.entityId) ? reshapedSegment(ref.entityId, ref.vertexIndex) : undefined;
        if (reshaped) {
          // A radius or diameter on an arc that STRETCH reshaped (one end moved): keep its arrow at the same place
          // along the arc, so it never points past the new arc end.
          const angle = remapArcAngle(ref.angle!, reshaped.prev, reshaped.next);
          reshapedRim = { ...reshaped, angle };
          if (angle === ref.angle) return ref;
          anyUpdated = true;
          return { ...ref, angle };
        }
        if (swappedArcs.has(ref.entityId)) {
          if (ref.pointRole === 'start') {
            anyUpdated = true;
            return { ...ref, pointRole: 'end' };
          }
          if (ref.pointRole === 'end') {
            anyUpdated = true;
            return { ...ref, pointRole: 'start' };
          }
        }
        if (isTessPolylineRef(ref) && modifiedTessPolylines.has(ref.entityId)) {
          const entry = modifiedTessPolylines.get(ref.entityId)!;
          const prevCurves = getCachedPolylineTessellatedCurves(entry.prev);
          const nextCurves = getCachedPolylineTessellatedCurves(entry.next);
          const ci = ref.vertexIndex!;
          const prevCurve = prevCurves[ci];
          if (!prevCurve || entry.prev.vertices.length !== entry.next.vertices.length) {
            lostRegionLink = true;
            anyUpdated = true;
            return undefined;
          }
          const same = nextCurves[ci];
          if (same && same.startVertex === prevCurve.startVertex && same.edgeCount === prevCurve.edgeCount) {
            return ref;
          }
          const matched = nextCurves.find((c) => c.startVertex === prevCurve.startVertex && c.edgeCount === prevCurve.edgeCount);
          if (matched) {
            anyUpdated = true;
            return { ...ref, vertexIndex: matched.curveIndex };
          }
          lostRegionLink = true;
          anyUpdated = true;
          return undefined;
        }
        if (ref.vertexIndex !== undefined && ref.loopIndex === undefined && topoChanged.has(ref.entityId)) {
          // A split has already translated this reference into the new chain's numbering.
          const prevDim = prevScopeById.get(ent.id);
          if (prevDim?.type === 'dimension' && prevDim !== ent &&
              ref !== prevDim.assocRef1 && ref !== prevDim.assocRef2 && ref !== prevDim.assocRef3) return ref;
        }
        if (ref.vertexIndex !== undefined && ref.loopIndex === undefined && ref.pointRole !== 'vertex' && topoChanged.has(ref.entityId)) {
          // A ref to a polyline segment (radius / diameter / arc length / SKETCHDIM / DIMANGULAR angle): follow the segment with
          // the same end points.
          nextById ??= new Map(nextDoc.entities.map((e) => [e.id, e]));
          const prevPoly = prevById.get(ref.entityId);
          const nextPoly = nextById.get(ref.entityId);
          const remapped = remapSegmentStart(prevPoly, nextPoly, ref.vertexIndex);
          let nextEdgeSign = ref.edgeSign;
          if (
            remapped !== undefined &&
            ref.pointRole === 'edge' &&
            ref.edgeSign !== undefined &&
            prevPoly?.type === 'polyline' &&
            nextPoly?.type === 'polyline'
          ) {
            const oldS = polylineSegmentStart(prevPoly, ref.vertexIndex);
            if (oldS >= 0) {
              const oldA = prevPoly.vertices[oldS];
              const oldB = prevPoly.vertices[polylineSegmentEnd(prevPoly, oldS)];
              const newA = nextPoly.vertices[remapped];
              const newB = nextPoly.vertices[polylineSegmentEnd(nextPoly, remapped)];
              if (eqPt(newA, oldB, 1e-3) && eqPt(newB, oldA, 1e-3) && !eqPt(oldA, oldB, 1e-3)) {
                nextEdgeSign = ref.edgeSign === 1 ? -1 : 1;
              }
            }
          }
          if (remapped === ref.vertexIndex && nextEdgeSign === ref.edgeSign) return ref;
          anyUpdated = true;
          if (remapped === undefined && isSegmentArcRef(ref)) lostArc = true;
          return remapped === undefined
            ? undefined
            : { ...ref, vertexIndex: remapped, ...(nextEdgeSign !== undefined ? { edgeSign: nextEdgeSign } : {}) };
        }
        if (modifiedRegions.has(ref.entityId)) {
          const check = validateRegionRef(ref);
          if (check.lost) {
            lostRegionLink = true;
            anyUpdated = true;
            return undefined;
          }
          if (check.ref !== ref) anyUpdated = true;
          return check.ref;
        }
        if (ref.pointRole !== 'vertex' || !currentPt) return ref;
        const pts = topoChanged.get(ref.entityId);
        if (!pts) return ref;
        // Re-bind to the vertex that still sits at the exact old anchor location; otherwise drop the stale index!
        let bestIdx = -1;
        let bestD = 1e-2;
        for (let i = 0; i < pts.length; i++) {
          const d = dist(currentPt, pts[i]);
          if (d <= bestD) {
            bestD = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          if (bestIdx === ref.vertexIndex) return ref;
          anyUpdated = true;
          return { ...ref, vertexIndex: bestIdx };
        }
        anyUpdated = true;
        return undefined;
      };

      const old = previous?.type === 'dimension' ? previous : undefined;
      const r1 = fixRef(ent.assocRef1, ent.p1, old?.assocRef1);
      const r2 = fixRef(ent.assocRef2, ent.p2, old?.assocRef2);
      const r3 = fixRef(ent.assocRef3, ent.p3, old?.assocRef3);
      if (lostArc) return withoutArc(ent);
      if (lostRegionLink) {
        const prevEnt = prevScopeById.get(ent.id);
        const detached = detachRegionDimension(
          ent,
          prevEnt?.type === 'dimension' ? prevEnt : undefined,
          isEntityLocked(ent, nextDoc),
        );
        onDetach?.(detached);
        return detached;
      }
      if (reshapedRim && (ent.dimType === 'radius' || ent.dimType === 'diameter')) {
        // A radius or diameter dimension draws its arrow toward its value: move the value with the arc too, to the
        // same place along it and the same distance from it, so the arrow stays on the reshaped arc.
        anyUpdated = true;
        return { ...placeOnReshapedArc(ent, reshapedRim), assocRef1: r1, assocRef2: r2, assocRef3: r3 };
      }
      if (r1 !== ent.assocRef1 || r2 !== ent.assocRef2 || r3 !== ent.assocRef3) {
        return { ...ent, assocRef1: r1, assocRef2: r2, assocRef3: r3 };
      }
      return ent;
    });
    return { entities: anyUpdated ? nextScope : scope, changed: anyUpdated };
  };

  const mainRes = repairScope(nextDoc.entities, prevById);
  let layouts = nextDoc.layouts;
  let layoutsChanged = false;
  for (let i = 0; i < nextDoc.layouts.length; i++) {
    const pe = nextDoc.layouts[i].paperEntities;
    if (!pe || pe.length === 0) continue;
    const prevLayout = prevDoc.layouts.find((l) => l.id === nextDoc.layouts[i].id);
    const prevPaperById = new Map((prevLayout?.paperEntities ?? []).map((e) => [e.id, e]));
    const pRes = repairScope(pe, prevPaperById);
    if (pRes.changed) {
      if (!layoutsChanged) {
        layouts = [...nextDoc.layouts];
        layoutsChanged = true;
      }
      layouts[i] = { ...layouts[i], paperEntities: pRes.entities };
    }
  }

  return mainRes.changed || layoutsChanged
    ? { ...nextDoc, entities: mainRes.entities, layouts }
    : nextDoc;
}

type ArcShape = Pick<ArcEntity, 'center' | 'radius' | 'startAngle' | 'endAngle' | 'clockwise'>;

/** The curved polyline segment starting at `vi` as a counter-clockwise arc, or null when it is straight. */
function segmentArcShape(source: CadEntity | undefined, vi: number): ArcShape | null {
  const seg = source ? polylineSegmentArc(source, vi) : null;
  if (!seg) return null;
  const { center, radius } = seg;
  return {
    center, radius, clockwise: false,
    startAngle: Math.atan2(seg.start.y - center.y, seg.start.x - center.x),
    endAngle: Math.atan2(seg.end.y - center.y, seg.end.x - center.x),
  };
}

/**
 * A radius or diameter dimension on an arc STRETCH reshaped: center and rim on the new arc, and the value (and a
 * moved value) at the same place along the arc and the same distance outside it (or the same share of the radius
 * inside it). A value at the center stays at the center. A value on the far side (its direction misses the arc, the
 * opposite one hits it) stays exactly opposite the same place on the arc: a diameter keeps its other arrow on the
 * arc, and a radius keeps pointing through the center away from it, as before the stretch.
 */
function placeOnReshapedArc(
  dim: DimensionEntity, { prev, next, angle }: { prev: ArcShape; next: ArcShape; angle: number },
): DimensionEntity {
  const r0 = Math.max(prev.radius, 1e-12);
  const move = (p: Point2D): Point2D => {
    const d = dist(dim.p1, p);
    if (d <= Math.max(r0, 1) * 1e-6) return { ...next.center };
    const toward = angleBetweenPoints(dim.p1, p);
    const onArc = (t: number | null) => t !== null && t >= -1e-9 && t <= 1 + 1e-9;
    const farSide = !onArc(arcFraction(toward, prev)) && onArc(arcFraction(toward + Math.PI, prev));
    const a = farSide ? remapArcAngle(toward + Math.PI, prev, next) + Math.PI : remapArcAngle(toward, prev, next);
    return polarPoint(next.center, d >= r0 ? next.radius + (d - r0) : d * (next.radius / r0), a);
  };
  return {
    ...dim,
    p1: { ...next.center },
    p2: polarPoint(next.center, next.radius, angle),
    textPos: move(dim.textPos),
    ...(dim.userTextPos ? { userTextPos: move(dim.userTextPos) } : {}),
  };
}

/** Signed travel sweep of an arc from its start (negative for a clockwise arc). */
function arcTravelSweep(a: ArcShape): number {
  return a.clockwise ? -arcSweepCCW(a.endAngle, a.startAngle) : arcSweepCCW(a.startAngle, a.endAngle);
}

/** STRETCH moved exactly one end of the arc: the other end stayed, and the center or radius changed. */
function isOneEndArcReshape(
  prev: ArcShape, next: ArcShape, prevEnds: { start: Point2D; end: Point2D }, nextEnds: { start: Point2D; end: Point2D },
): boolean {
  const tol = 1e-7 * Math.max(prev.radius, next.radius, 1e-9);
  const startStays = eqPt(prevEnds.start, nextEnds.start, tol);
  const endStays = eqPt(prevEnds.end, nextEnds.end, tol);
  if (startStays === endStays) return false;
  return !eqPt(prev.center, next.center, tol) || Math.abs(prev.radius - next.radius) > tol;
}

/** How far along `arc` the direction `angle` lies: 0 at its start, 1 at its end (null for an arc without sweep). */
function arcFraction(angle: number, arc: ArcShape): number | null {
  const sweep = Math.abs(arcTravelSweep(arc));
  if (!(sweep > 1e-12)) return null;
  let off = arc.clockwise ? arcSweepCCW(angle, arc.startAngle) : arcSweepCCW(arc.startAngle, angle);
  if (off >= Math.PI * 2 - 1e-12) off = 0;
  // A point on the arc's extension before its start counts as a small negative offset, not almost a full turn.
  if (off > (sweep + Math.PI * 2) / 2) off -= Math.PI * 2;
  return off / sweep;
}

/** The angle at the same fraction along `next` as `angle` was along `prev` (both measured from the arc start). */
function remapArcAngle(angle: number, prev: ArcShape, next: ArcShape): number {
  const t = arcFraction(angle, prev);
  return t === null ? angle : next.startAngle + t * arcTravelSweep(next);
}

type Sources = (id: string) => CadEntity | undefined;
function syncEntities(
  doc: CadDocument,
  hasTarget: (entity: CadEntity) => boolean,
  update: (entity: CadEntity, source: Sources, before: Sources) => CadEntity,
  prev?: CadDocument,
): CadDocument {
  const none: Sources = () => undefined;
  const lookup = (list: readonly CadEntity[] | undefined): Sources => {
    if (!list) return none;
    let map: Map<string, CadEntity> | null = null;
    return (id) => (map ??= new Map(list.map((e) => [e.id, e]))).get(id);
  };
  let modelMap: Map<string, CadEntity> | null = null;
  const getModel = (id: string): CadEntity | undefined => {
    if (!modelMap) {
      modelMap = new Map(doc.entities.map((e) => [e.id, e]));
    }
    return modelMap.get(id);
  };

  function sync(scope: CadEntity[], source: Sources, before: Sources): CadEntity[] {
    let next: CadEntity[] | null = null;
    for (let i = 0; i < scope.length; i++) {
      const ent = scope[i];
      if (!hasTarget(ent)) {
        if (next) next[i] = ent;
        continue;
      }
      const updated = update(ent, source, before);
      if (updated !== ent) {
        if (!next) {
          next = scope.slice();
        }
        next[i] = updated;
      }
    }
    return next ?? scope;
  }

  const prevModel = lookup(prev?.entities);
  const entities = doc.entities.some(hasTarget) ? sync(doc.entities, getModel, prevModel) : doc.entities;
  let blocks = doc.blocks;
  for (const [name, block] of Object.entries(doc.blocks)) {
    if (!block.entities.some(hasTarget)) continue;
    const local = new Map(block.entities.map((e) => [e.id, e]));
    const members = sync(block.entities, (id) => local.get(id), lookup(prev?.blocks[name]?.entities));
    if (members !== block.entities) {
      if (blocks === doc.blocks) blocks = { ...blocks };
      blocks[name] = { ...block, entities: members };
    }
  }
  let layouts = doc.layouts;
  for (const [i, layout] of doc.layouts.entries()) {
    if (!layout.paperEntities?.length || !layout.paperEntities.some(hasTarget)) continue;
    const local = new Map(layout.paperEntities.map((e) => [e.id, e]));
    const prevPaper = lookup(prev?.layouts.find((l) => l.id === layout.id)?.paperEntities);
    const members = sync(layout.paperEntities, (id) => local.get(id) ?? getModel(id), (id) => prevPaper(id) ?? prevModel(id));
    if (members !== layout.paperEntities) {
      if (layouts === doc.layouts) layouts = [...layouts];
      layouts[i] = { ...layout, paperEntities: members };
    }
  }
  return entities === doc.entities && blocks === doc.blocks && layouts === doc.layouts ? doc : { ...doc, entities, blocks, layouts };
}

/**
 * The arc of the curved polyline segment that starts at vertex `start` (center / rim / start / end refs with a
 * vertexIndex). `start` / `end` are the arc's ends in counter-clockwise order, as an arc length dimension reads them.
 */
export function polylineSegmentArc(
  source: CadEntity, start: number | undefined,
): { center: Point2D; radius: number; start: Point2D; end: Point2D } | null {
  if (source.type !== 'polyline' || start === undefined) return null;
  const s = polylineSegmentStart(source, start);
  const bulge = polylineSegmentBulge(source, s);
  if (s < 0 || !bulge) return null;
  const p = source.vertices[s];
  const q = source.vertices[polylineSegmentEnd(source, s)];
  const arc = bulgeToArc(p, q, bulge);
  if (!arc) return null;
  const [a, b] = bulge > 0 ? [p, q] : [q, p];
  return { center: arc.center, radius: arc.radius, start: { x: a.x, y: a.y }, end: { x: b.x, y: b.y } };
}

/** The straight edge an `edge` ref names: a line, or the polyline segment starting at `vertexIndex`. */
export function edgeOfRef(source: CadEntity | undefined, ref: Ref | undefined): { p: Point2D; q: Point2D } | null {
  if (!source || !ref || ref.pointRole !== 'edge') return null;
  if (source.type === 'line') return { p: source.p1, q: source.p2 };
  if (source.type !== 'polyline') return null;
  const s = polylineSegmentStart(source, ref.vertexIndex);
  if (s < 0 || polylineSegmentBulge(source, s)) return null;
  return { p: source.vertices[s], q: source.vertices[polylineSegmentEnd(source, s)] };
}

/** The two perpendicular witness points. Do not treat nearly parallel or coincident edges as a gap. */
export function parallelWitnesses(a: { p: Point2D; q: Point2D }, b: { p: Point2D; q: Point2D }) {
  const u = unitOf(sub(a.q, a.p)), v = unitOf(sub(b.q, b.p));
  if (!u || !v || !(Math.abs(u.x * v.y - u.y * v.x) < 1e-9)) return null;
  const normal = { x: -u.y, y: u.x };
  const h = (b.p.x - a.p.x) * normal.x + (b.p.y - a.p.y) * normal.y;
  if (!Number.isFinite(h) || Math.abs(h) <= 1e-9) return null;
  return { p1: { x: a.p.x, y: a.p.y }, p2: add(a.p, scale(normal, h)), distance: Math.abs(h) };
}

/** A sketch angle dimension (SKETCHDIM): an angular dimension whose rays are kept on two straight edges. */
export function isSketchAngleDimension(dim: CadEntity): boolean {
  return dim.type === 'dimension' && dim.dimType === 'angular' && !!dim.p3 &&
    dim.assocRef2?.pointRole === 'edge' && dim.assocRef3?.pointRole === 'edge';
}

const unitOf = (v: Point2D): Point2D | null => {
  const l = Math.hypot(v.x, v.y);
  return l > 1e-12 ? { x: v.x / l, y: v.y / l } : null;
};

/**
 * Keep a sketch angle dimension on its two edges: the vertex is where the edge lines cross, and each ray stays on the
 * side of its edge it was on (a driving dimension takes the second side from its rule, so a large solve that turns
 * the second edge keeps the measured sector). The text stays where it was unless it would leave the sector.
 */
function syncSketchAngleDimension(
  dim: DimensionEntity,
  get: (id: string) => CadEntity | undefined,
  constraints: readonly ParametricConstraint[] | undefined,
): DimensionEntity {
  const a = edgeOfRef(dim.assocRef2 && get(dim.assocRef2.entityId), dim.assocRef2);
  const b = edgeOfRef(dim.assocRef3 && get(dim.assocRef3.entityId), dim.assocRef3);
  if (!a || !b || !dim.p3) return dim;
  const ua = unitOf(sub(a.q, a.p));
  const ub = unitOf(sub(b.q, b.p));
  if (!ua || !ub) return dim;
  const cr = ua.x * ub.y - ua.y * ub.x;
  if (Math.abs(cr) < 1e-9) return dim;
  const t = ((b.p.x - a.p.x) * ub.y - (b.p.y - a.p.y) * ub.x) / cr;
  const vertex = { x: a.p.x + ua.x * t, y: a.p.y + ua.y * t };
  const prev1 = sub(dim.p2, dim.p1);
  const prev2 = sub(dim.p3, dim.p1);
  const s1 = dim.assocRef2?.edgeSign ?? (ua.x * prev1.x + ua.y * prev1.y >= 0 ? 1 : -1);
  const rule = constraints?.find((c) => c.dimensionId === dim.id && c.kind === 'angle' && c.angleReference);
  const s2 = rule?.angleReference
    ? (rule.angleReference.offset === 180 ? -s1 : s1)
    : (dim.assocRef3?.edgeSign ?? (ub.x * prev2.x + ub.y * prev2.y >= 0 ? 1 : -1));
  const r1 = { x: ua.x * s1, y: ua.y * s1 };
  const r2 = { x: ub.x * s2, y: ub.y * s2 };
  const l1 = Math.max(Math.hypot(prev1.x, prev1.y), 1e-6);
  const l2 = Math.max(Math.hypot(prev2.x, prev2.y), 1e-6);
  const p2 = { x: vertex.x + r1.x * l1, y: vertex.y + r1.y * l1 };
  const p3 = { x: vertex.x + r2.x * l2, y: vertex.y + r2.y * l2 };
  const vShift = sub(vertex, dim.p1);
  let textPos = add(vertex, sub(dim.textPos, dim.p1));
  const d = sub(textPos, vertex);
  const rc = r1.x * r2.y - r1.y * r2.x;
  const inside = Math.abs(rc) > 1e-12 && (d.x * r2.y - d.y * r2.x) / rc > 0 && (r1.x * d.y - r1.y * d.x) / rc > 0;
  if (!inside) {
    const mid = unitOf(add(r1, r2)) ?? r1;
    const r = Math.max(Math.hypot(d.x, d.y), 1e-6);
    textPos = { x: vertex.x + mid.x * r, y: vertex.y + mid.y * r };
  }
  const nextUserTextPos = dim.userTextPos ? add(dim.userTextPos, vShift) : undefined;
  const userTextSame = dim.userTextPos === undefined ? nextUserTextPos === undefined : nextUserTextPos !== undefined && eqPt(dim.userTextPos, nextUserTextPos, 0);
  if (eqPt(vertex, dim.p1, 0) && eqPt(p2, dim.p2, 0) && eqPt(p3, dim.p3, 0) && eqPt(textPos, dim.textPos, 0) && userTextSame) return dim;
  return { ...dim, p1: vertex, p2, p3, textPos, ...(nextUserTextPos ? { userTextPos: nextUserTextPos } : {}) };
}

export function syncAssociativeDimensions(
  docIn: CadDocument,
  prev?: CadDocument,
  onHoleNotice?: (notice: HoleCountNotice) => void,
): CadDocument {
  // Update Desk2D-managed hole counts BEFORE anchor rim/center sync so prevDia is preserved when the anchor hole itself is resized.
  let doc = docIn;
  const syncedModel = syncHoleCountScope(doc.entities, prev?.entities, doc, onHoleNotice);
  let blocks = doc.blocks;
  for (const [name, block] of Object.entries(doc.blocks)) {
    const syncedBlock = syncHoleCountScope(block.entities, prev?.blocks[name]?.entities, doc);
    if (syncedBlock !== block.entities) {
      if (blocks === doc.blocks) blocks = { ...blocks };
      blocks[name] = { ...block, entities: syncedBlock };
    }
  }
  let layouts = doc.layouts;
  for (let i = 0; i < doc.layouts.length; i++) {
    const pe = doc.layouts[i].paperEntities;
    if (!pe?.length) continue;
    const prevPe = prev?.layouts.find((l) => l.id === doc.layouts[i].id)?.paperEntities;
    const syncedPaper = syncHoleCountScope(pe, prevPe, doc);
    if (syncedPaper !== pe) {
      if (layouts === doc.layouts) layouts = [...layouts];
      layouts[i] = { ...layouts[i], paperEntities: syncedPaper };
    }
  }
  if (syncedModel !== doc.entities || blocks !== doc.blocks || layouts !== doc.layouts) {
    doc = { ...doc, entities: syncedModel, blocks, layouts };
  }

  return syncEntities(doc, e => isAssociativeDimension(e) || (e.type === 'leader' && !!e.arrowRef) ||
    (e.type === 'line' && !!e.centerMarkOf), (entity, get, before) => {
    if (entity.type === 'leader' && entity.arrowRef && !isEntityLocked(entity, doc)) {
      const ref = entity.arrowRef, src = get(ref.entityId);
      const tip = ref.pointRole === 'rim' && (src?.type === 'circle' || src?.type === 'arc')
        ? polarPoint(src.center, src.radius, ref.angle ?? 0) : anchorPoint(src, ref);
      return tip && entity.points.length && !eqPt(entity.points[0], tip, 1e-9)
        ? { ...entity, points: [{ ...tip }, ...entity.points.slice(1)] } : entity;
    }
    if (entity.type === 'line' && entity.centerMarkOf && !isEntityLocked(entity, doc)) {
      const src = get(entity.centerMarkOf);
      if (src?.type !== 'arc' && src?.type !== 'circle') return entity;
      const delta = sub(src.center, scale(add(entity.p1, entity.p2), 0.5));
      return Math.hypot(delta.x, delta.y) < 1e-9 ? entity
        : { ...entity, p1: add(entity.p1, delta), p2: add(entity.p2, delta) };
    }
    if (entity.type !== 'dimension' || !(entity.assocRef1 || entity.assocRef2 || entity.assocRef3)) return entity;
    if (isEntityLocked(entity, doc)) return entity;
    if (entity.dimType === 'aligned' && entity.assocRef1?.pointRole === 'edge' && entity.assocRef2?.pointRole === 'edge') {
      const a = edgeOfRef(get(entity.assocRef1.entityId), entity.assocRef1);
      const b = edgeOfRef(get(entity.assocRef2.entityId), entity.assocRef2);
      const gap = a && b && parallelWitnesses(a, b);
      return gap ? attach(entity, gap.p1, gap.p2) : withLostDimensionValue(entity);
    }
    if (isSketchAngleDimension(entity)) return syncSketchAngleDimension(entity as DimensionEntity, get, doc.constraints);
    if (prev && (entity.assocRef1?.pointRole === 'jamb' || entity.assocRef2?.pointRole === 'jamb')) {
      const keepSide = (ref: Ref | undefined, point: Point2D) => ref?.pointRole === 'jamb'
        ? jambAfterHingeChange(doc, before(ref.entityId), get(ref.entityId), ref, point) : ref;
      const assocRef1 = keepSide(entity.assocRef1, entity.p1);
      const assocRef2 = keepSide(entity.assocRef2, entity.p2);
      if (assocRef1 !== entity.assocRef1 || assocRef2 !== entity.assocRef2) {
        entity = { ...entity, assocRef1, assocRef2 };
      }
    }
    const dim = entity;
    const lost = (ref?: Ref) => ref?.pointRole === 'jamb' && get(ref.entityId)?.type !== 'insert';
    if (lost(dim.assocRef1) || lost(dim.assocRef2)) {
      return withLostDimensionValue({ ...dim, assocRef1: lost(dim.assocRef1) ? undefined : dim.assocRef1,
        assocRef2: lost(dim.assocRef2) ? undefined : dim.assocRef2 });
    }
    // The curved polyline segment it measures is now straight: never show a radius or length that is gone.
    const segRefs = [dim.assocRef1, dim.assocRef2, dim.assocRef3].filter(isSegmentArcRef);
    if (segRefs.some((ref) => {
      const source = get(ref!.entityId);
      return source?.type === 'polyline' && !polylineSegmentArc(source, ref!.vertexIndex);
    })) return withoutArc(dim);
    function follow(ref?: Ref, fallbackPoint?: Point2D): Point2D | undefined {
      const source = ref && get(ref.entityId);
      if (!source || !ref) return;
      if (ref.pointRole === 'jamb') return resolveJamb(doc, source, ref);
      if (ref.wallFraction !== undefined && ref.vertexIndex !== undefined && source.type === 'polyline') {
        const p = source.vertices[ref.vertexIndex], q = source.vertices[(ref.vertexIndex + 1) % source.vertices.length];
        if (p && q) return add(p, scale(sub(q, p), ref.wallFraction));
        return;
      }
      if (ref.pointRole === 'rim' && (source.type === 'circle' || source.type === 'arc')) {
        const ang = ref.angle ?? (fallbackPoint ? angleBetweenPoints(dim.p1, fallbackPoint) : 0);
        return polarPoint(source.center, source.radius, ang);
      }
      if ((ref.pointRole === 'center' || ref.pointRole === 'rim' || ref.pointRole === 'start' || ref.pointRole === 'end') &&
        source.type === 'polyline' && ref.vertexIndex !== undefined) {
        if (ref.loopIndex === -1) {
          const c = getCachedPolylineTessellatedCurves(source)[ref.vertexIndex];
          if (!c) return;
          if (ref.pointRole === 'center') return c.center;
          if (ref.pointRole === 'rim') {
            const ang = ref.angle ?? (fallbackPoint ? angleBetweenPoints(dim.p1, fallbackPoint) : 0);
            return polarPoint(c.center, c.radius, ang);
          }
          if (c.kind === 'arc') {
            const startAng = c.clockwise ? c.endAngle : c.startAngle;
            const endAng = c.clockwise ? c.startAngle : c.endAngle;
            return polarPoint(c.center, c.radius, ref.pointRole === 'start' ? startAng : endAng);
          }
          return;
        }
        // A radius, diameter or arc length on a curved polyline segment (DIMRADIUS, DIMDIAMETER, DIMARC, SKETCHDIM).
        const arc = polylineSegmentArc(source, ref.vertexIndex);
        if (!arc) return;
        if (ref.pointRole === 'center') return arc.center;
        if (ref.pointRole === 'start') return arc.start;
        if (ref.pointRole === 'end') return arc.end;
        const ang = ref.angle ?? (fallbackPoint ? angleBetweenPoints(dim.p1, fallbackPoint) : 0);
        return polarPoint(arc.center, arc.radius, ang);
      }
      if (source.type === 'region') {
        return resolveRegionAnchor(source, ref, fallbackPoint, dim.p1);
      }
      for (const a of anchors(source)) {
        if (a.ref.pointRole === ref.pointRole && a.ref.loopIndex === ref.loopIndex && a.ref.vertexIndex === ref.vertexIndex) return a.point;
      }
    }
    const nextP1 = follow(entity.assocRef1, entity.p1) ?? entity.p1;
    let nextP2 = follow(entity.assocRef2, entity.p2);
    // Back-compat: if a radius/diameter/jogged dim only stored center ref1 without rim ref2, keep p2 locked on the circle rim!
    if (
      !nextP2 &&
      (entity.dimType === 'radius' || entity.dimType === 'diameter' || entity.dimType === 'jogged') &&
      entity.assocRef1?.pointRole === 'center'
    ) {
      const src = get(entity.assocRef1.entityId);
      if (src && (src.type === 'circle' || src.type === 'arc')) {
        const ang = angleBetweenPoints(entity.p1, entity.p2);
        nextP2 = polarPoint(src.center, src.radius, ang);
      } else if (src && src.type === 'region' && entity.assocRef1.vertexIndex !== undefined) {
        const c = findRegionCurve(getCachedRegionSnapData(src), entity.assocRef1.vertexIndex);
        if (c && (c.kind === 'circle' || c.kind === 'arc')) {
          const ang = angleBetweenPoints(entity.p1, entity.p2);
          nextP2 = polarPoint(c.center, c.radius, ang);
        }
      }
    }
    const nextP3 = entity.p3 ? (follow(entity.assocRef3, entity.p3) ?? entity.p3) : undefined;
    // A radius or diameter keeps the arc it measures, for its extension arc (maal-hjaelpebue-01).
    return withMeasuredArcExtent(attach(entity, nextP1, nextP2 ?? entity.p2, nextP3), get);
  }, prev);
}

/** The boundary object is where it was before this edit (same object, or the same outline). */
function unmoved(before: CadEntity | undefined, now: CadEntity): boolean {
  if (!before) return false;
  if (before === now) return true;
  const a = extractClosedLoop(before);
  const b = extractClosedLoop(now);
  return Boolean(a && b) && sameLoops([a!], [b!]);
}

const sameLoops = (a: readonly Point2D[][], b: readonly Point2D[][]): boolean =>
  a === b || (a.length === b.length && a.every((l, i) => l === b[i] || (l.length === b[i].length && l.every((p, j) => eqPt(p, b[i][j], 0)))));

function isInteriorHoleLoop(loops: readonly Point2D[][], idx: number): boolean {
  if (loops.length < 2) return false;
  const target = loops[idx];
  if (!target || target.length < 3) return false;
  const targetArea = Math.abs(polygonArea(target));
  const probe = interiorPointOfPolygon(target) ?? target[0];
  if (!probe) return false;
  for (let j = 0; j < loops.length; j++) {
    if (j === idx || loops[j].length < 3) continue;
    if (Math.abs(polygonArea(loops[j])) > targetArea + 1e-6 && pointInPolygon(probe, loops[j])) {
      return true;
    }
  }
  return false;
}

function pickBestCompositeLoop(candidates: readonly Point2D[][], previous?: readonly Point2D[]): Point2D[] {
  if (candidates.length === 1 || !previous || previous.length < 3) return candidates[0];
  const prevC = polygonCentroid(previous);
  const prevA = Math.abs(polygonArea(previous));
  let best = candidates[0];
  let bestScore = Infinity;
  for (const cand of candidates) {
    const c = polygonCentroid(cand);
    const a = Math.abs(polygonArea(cand));
    const score = dist(c, prevC) + Math.abs(a - prevA) / Math.max(prevA, 1);
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

interface ArcReshape {
  prev: ArcEntity;
  next: ArcEntity;
  /** Where the moved end was before this edit. */
  movedFrom: Point2D;
}

/** The arc `id` had exactly one end moved by this edit (STRETCH of an arc end). */
function arcReshapeOf(id: string, get: Sources, before: Sources): ArcReshape | undefined {
  const next = get(id);
  if (next?.type !== 'arc') return undefined;
  const prev = before(id);
  if (prev?.type !== 'arc' || prev === next) return undefined;
  const prevEnds = arcEndpoints(prev);
  const nextEnds = arcEndpoints(next);
  if (!isOneEndArcReshape(prev, next, prevEnds, nextEnds)) return undefined;
  const tol = 1e-7 * Math.max(prev.radius, next.radius, 1e-9);
  return { prev, next, movedFrom: eqPt(prevEnds.start, nextEnds.start, tol) ? prevEnds.end : prevEnds.start };
}

/** The arcs of the model space whose one end this edit moved (looked up once, only when a fill needs it). */
function collectArcReshapes(doc: CadDocument, before: Sources): ArcReshape[] {
  const out: ArcReshape[] = [];
  for (const e of doc.entities) {
    if (e.type !== 'arc') continue;
    const r = arcReshapeOf(e.id, () => e, before);
    if (r) out.push(r);
  }
  return out;
}

/** Every vertex STRETCH moved in `now` sat exactly on the old position of a moved arc end. */
function movedOnlyArcEndCorners(old: CadEntity, now: CadEntity, reshapes: readonly ArcReshape[]): boolean {
  if (reshapes.length === 0) return false;
  if ((old.type !== 'hatch' && old.type !== 'gradient') || now.type !== old.type) return false;
  const a = old.loops;
  const b = now.loops;
  if (a.length !== b.length) return false;
  let moved = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i].length !== b[i].length) return false;
    for (let j = 0; j < a[i].length; j++) {
      const p = a[i][j];
      if (eqPt(p, b[i][j], 0)) continue;
      const tol = 1e-9 * Math.max(1, Math.abs(p.x), Math.abs(p.y));
      if (!reshapes.some((r) => eqPt(r.movedFrom, p, tol))) return false;
      moved++;
    }
  }
  return moved > 0;
}

/** All points of `inner` lie inside `outer`. */
function loopInsideLoop(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  return inner.every((p) => pointInPolygon(p, outer as Point2D[]));
}

/**
 * A fill whose composite boundary contains an arc that this edit reshaped by moving one end (STRETCH): rebuild
 * each loop that changed from exactly the same boundary objects as before. The fill never re-traces from a seed
 * point, so it cannot run into a neighbour room. When a changed loop does not close as exactly one loop of those
 * objects, or a hole would no longer sit inside its outline, the fill keeps its old shape and `onKept` is told.
 * Hidden fills are left alone. Returns null when the fill has no such arc.
 */
function followReshapedArcs(
  entity: CadEntity, old: CadEntity, get: Sources, before: Sources, doc: CadDocument, onKept?: (entity: CadEntity) => void,
): CadEntity | null {
  if ((entity.type !== 'hatch' && entity.type !== 'gradient') || old.type !== entity.type) return null;
  const groups = old.associativeLoopGroups;
  if (!groups?.some((g) => g?.some((id) => arcReshapeOf(id, get, before)))) return null;
  if (!isEntityVisible(entity, doc)) return entity;
  const keep = (): CadEntity => {
    onKept?.(old);
    return old;
  };
  const base = old.associativeBoundary?.loops ?? old.loops;
  const loops = base.slice();
  const followed: ExactLoopArea[] = [];
  const gapTol = old.type === 'hatch' ? (old.gapTolerance ?? 0) : 0;
  const slots = Math.max(old.associativeIds?.length ?? 0, groups.length);
  for (let i = 0; i < slots && i < base.length; i++) {
    const id = old.associativeIds?.[i] ?? null;
    if (id) {
      const source = get(id);
      if (!source) continue;
      const loop = source.type === 'circle' ? updateCircleFillBoundary(source, base[i]) : extractClosedLoop(source);
      if (!loop || sameLoops([loop], [base[i]])) continue;
      loops[i] = loop;
      const tag = exactTagFromEntity(loop, source);
      if (tag) followed.push(tag);
      continue;
    }
    const group = groups[i];
    if (!group || group.length === 0) continue;
    const sources: CadEntity[] = [];
    let allUnmoved = true;
    for (const sid of group) {
      const src = get(sid);
      if (!src) return keep();
      sources.push(src);
      if (!unmoved(before(sid), src)) allUnmoved = false;
    }
    if (allUnmoved) continue;
    const want = new Set(group);
    const traced = sources.length >= 2 ? extractLooseClosedLoops(sources, undefined, gapTol).loops : [];
    const same = traced.filter((loop) => {
      const ids = getTracedLoopSourceIds(loop);
      return ids !== undefined && ids.length === want.size && ids.every((x) => want.has(x));
    });
    if (same.length !== 1) return keep();
    loops[i] = same[0];
  }
  const changed: number[] = [];
  for (let i = 0; i < loops.length; i++) if (loops[i] !== base[i]) changed.push(i);
  if (changed.length === 0) return old;
  // Nesting stays as it was: a loop that lay inside a changed loop (a hole, or an island in a hole) still lies inside
  // it, and a changed loop still lies inside every loop that held it.
  const probes = new Map<number, { p: Point2D; area: number }>();
  const probeOf = (i: number) => {
    let r = probes.get(i);
    if (!r) probes.set(i, (r = { p: interiorPointOfPolygon(base[i]) ?? base[i][0], area: Math.abs(polygonArea(base[i])) }));
    return r;
  };
  for (const c of changed) {
    const outer = probeOf(c);
    for (let j = 0; j < base.length; j++) {
      if (j === c || base[j].length < 3) continue;
      const inner = probeOf(j);
      if (inner.area < outer.area && pointInPolygon(inner.p, base[c]) && !loopInsideLoop(loops[j], loops[c])) return keep();
      if (inner.area > outer.area && pointInPolygon(outer.p, base[j]) && !loopInsideLoop(loops[c], loops[j])) return keep();
    }
  }
  const clipped = clipEditedFill(base, loops, old.associativeBoundary);
  const { associativeBoundary: _b, exactLoops: _stale, ...rest } = old;
  void _b;
  void _stale;
  const next = { ...rest, ...clipped } as CadEntity & { loops: Point2D[][] };
  const exactLoops = exactFillLoopTags(null, next.loops, undefined, [...followed, ...(old.exactLoops ?? [])]);
  return (exactLoops ? { ...next, exactLoops } : next) as CadEntity;
}

/**
 * Associative hatches and gradients follow their boundary objects (both single closed entities via
 * `associativeIds` and composite loose-piece chains via `associativeLoopGroups`). With `prev` (the
 * document before this edit), a fill that was itself moved, rotated, scaled, mirrored or stretched away
 * from a boundary that stayed where it was (locked, frozen, off or simply not selected) keeps the shape
 * the user gave it and loses its associativity, as in AutoCAD; `onDetach` is told so the user gets a
 * notice. Pulling it back onto the unmoved boundary would silently change its shape, e.g. clip its hole
 * away (skravering-areal-01). Without `prev`, boundaries always win.
 */
export function syncAssociativeHatches(
  doc: CadDocument, prev?: CadDocument, onDetach?: (entity: CadEntity) => void,
  /** A fill on an arc that STRETCH reshaped kept its old shape: its new outline does not close as one loop. */
  onKept?: (entity: CadEntity) => void,
): CadDocument {
  let reshapes: ArcReshape[] | null = null;
  return syncEntities(doc, isAssociativeHatch, (entityIn, get, before) => {
    if (entityIn.type !== 'hatch' && entityIn.type !== 'gradient') return entityIn;
    const hasSingleIds = Boolean(entityIn.associativeIds?.length);
    const hasGroupIds = Boolean(entityIn.associativeLoopGroups?.length);
    if (!hasSingleIds && !hasGroupIds) return entityIn;
    if (isEntityLocked(entityIn, doc)) return entityIn;
    const old = before(entityIn.id);
    let entity = entityIn;
    if (prev && old && (old.type === 'hatch' || old.type === 'gradient')) {
      const onArc = followReshapedArcs(entity, old, get, before, doc, onKept);
      if (onArc) return onArc;
      // STRETCH moved only the corners this fill shares with a moved arc end (a neighbour room): that is not an
      // edit of this fill, so it keeps its shape and its links.
      if (old !== entity && movedOnlyArcEndCorners(old, entity, (reshapes ??= collectArcReshapes(doc, before)))) entity = old;
    }
    const edited = old !== undefined && old !== entity && (old.type === 'hatch' || old.type === 'gradient')
      && !sameLoops(old.associativeBoundary?.loops ?? old.loops, entity.associativeBoundary?.loops ?? entity.loops);
    // Keep index alignment with source IDs even if a previous edit clipped away part of a hole.
    const original = entity.associativeBoundary?.loops ?? entity.loops;
    const loops = original.slice();
    const nextIds = entity.associativeIds ? entity.associativeIds.slice() : undefined;
    const nextGroups = entity.associativeLoopGroups
      ? entity.associativeLoopGroups.map((g) => (g ? g.slice() : null))
      : undefined;
    const removedIndices = new Set<number>();
    // Exact-area tags of the boundary loops that now follow their source (area-polylinjebuer-01).
    const followed: ExactLoopArea[] = [];
    let changed = false;

    const detachAll = () => {
      const {
        associativeIds: _ids,
        associativeLoopGroups: _groups,
        associativeBoundary: _boundary,
        ...rest
      } = entity;
      void _ids;
      void _groups;
      void _boundary;
      onDetach?.(entity);
      return rest as CadEntity;
    };

    const loopSlots = Math.max(entity.associativeIds?.length ?? 0, entity.associativeLoopGroups?.length ?? 0);
    for (let i = 0; i < loopSlots; i++) {
      const id = entity.associativeIds?.[i] ?? null;
      if (id) {
        const source = get(id);
        if (!source || i > loops.length) continue;
        const previous = loops[i];
        const loop = source.type === 'circle' && previous ? updateCircleFillBoundary(source, previous) : extractClosedLoop(source);
        if (!loop || loop === previous) continue;
        if (previous?.length === loop.length && previous.every((p, j) => eqPt(p, loop[j], 0))) continue;
        if (edited && unmoved(before(id), source)) return detachAll();
        loops[i] = loop;
        const tag = exactTagFromEntity(loop, source);
        if (tag) followed.push(tag);
        changed = true;
        continue;
      }

      const group = entity.associativeLoopGroups?.[i] ?? null;
      if (!group || group.length === 0 || i >= loops.length) continue;
      const sources: CadEntity[] = [];
      let allUnmoved = true;
      for (let gi = 0; gi < group.length; gi++) {
        const sid = group[gi];
        const src = get(sid);
        if (!src) break;
        sources.push(src);
        if (!unmoved(before(sid), src)) allUnmoved = false;
      }
      // An incomplete chain cannot define a replacement outline, even if a subset closes.
      // Keep the last shape and its exact area, just as for a missing outer boundary.
      if (sources.length !== group.length) {
        nextGroups![i] = null;
        changed = true;
        continue;
      }
      if (prev && allUnmoved) {
        if (edited) return detachAll();
        continue;
      }
      const gapTol = entity.type === 'hatch' ? (entity.gapTolerance ?? 0) : 0;
      const traced = sources.length >= 2 ? extractLooseClosedLoops(sources, undefined, gapTol) : { loops: [] as Point2D[][], usedEntityIds: new Set<string>() };
      if (traced.loops.length > 0) {
        const loop = pickBestCompositeLoop(traced.loops, loops[i]);
        const previous = loops[i];
        const samePts = previous?.length === loop.length && previous.every((p, j) => eqPt(p, loop[j], 0));
        if (!samePts) {
          loops[i] = loop;
          changed = true;
        }
      } else if (isInteriorHoleLoop(original, i)) {
        // All pieces remain but were reshaped or moved apart.
        removedIndices.add(i);
        changed = true;
      } else if (nextGroups) {
        // Outer composite boundary opened: keep the fill shape and detach that link.
        nextGroups[i] = null;
        changed = true;
      }
    }

    if (!changed) return entity;

    let finalOriginal = original;
    let finalLoops = loops;
    let finalIds = nextIds;
    let finalGroups = nextGroups;
    let boundaryForClip = entity.associativeBoundary;
    if (removedIndices.size > 0) {
      finalOriginal = original.filter((_, i) => !removedIndices.has(i));
      finalLoops = loops.filter((_, i) => !removedIndices.has(i));
      finalIds = finalIds?.filter((_, i) => !removedIndices.has(i));
      finalGroups = finalGroups?.filter((_, i) => !removedIndices.has(i));
      // Recompute piece ownership cleanly on the remaining loops.
      boundaryForClip = undefined;
    }

    const clipped = clipEditedFill(finalOriginal, finalLoops, boundaryForClip);
    const keepIds = finalIds?.some((id) => id !== null) ? finalIds : undefined;
    const keepGroups = finalGroups?.some((g) => g !== null && g.length > 0) ? finalGroups : undefined;
    const {
      associativeIds: _oldIds,
      associativeLoopGroups: _oldGroups,
      associativeBoundary: _oldBoundary,
      exactLoops: _stale,
      ...baseEntity
    } = entity;
    void _oldIds;
    void _oldGroups;
    void _oldBoundary;
    void _stale;
    const next = {
      ...baseEntity,
      ...clipped,
      ...(keepIds ? { associativeIds: keepIds } : {}),
      ...(keepGroups ? { associativeLoopGroups: keepGroups } : {}),
    };
    const exactLoops = exactFillLoopTags(null, next.loops, undefined, [...followed, ...(entity.exactLoops ?? [])]);
    return (exactLoops ? { ...next, exactLoops } : next) as CadEntity;
  }, prev);
}

function resolveOldRefAnchor(source: CadEntity | undefined, ref: Ref, fallback?: Point2D): Point2D | undefined {
  if (!source) return fallback;
  switch (source.type) {
    case 'line':
      if (ref.pointRole === 'p1') return source.p1;
      if (ref.pointRole === 'p2') return source.p2;
      return fallback;
    case 'arc': {
      if (ref.pointRole === 'center') return source.center;
      const ends = arcEndpoints(source);
      if (ref.pointRole === 'start') return ends.start;
      if (ref.pointRole === 'end') return ends.end;
      if (ref.pointRole === 'rim') return source.center;
      return fallback;
    }
    case 'polyline': {
      if (ref.pointRole === 'vertex' && ref.vertexIndex !== undefined) {
        return source.vertices[ref.vertexIndex] ?? fallback;
      }
      if (ref.vertexIndex !== undefined && (ref.pointRole === 'center' || ref.pointRole === 'rim')) {
        const segArc = polylineSegmentArc(source, ref.vertexIndex);
        return segArc?.center ?? fallback;
      }
      return fallback;
    }
    default:
      return fallback;
  }
}

function rebindSingleDimRefAfterJoin(
  ref: Ref | undefined,
  currentPt: Point2D | undefined,
  prevById: ReadonlyMap<string, CadEntity>,
  consumedToJoined: ReadonlyMap<string, CadEntity>,
  matchTol: number,
): Ref | undefined {
  if (!ref) return ref;
  const target = consumedToJoined.get(ref.entityId);
  if (!target) return ref;
  const oldEnt = prevById.get(ref.entityId);
  const anchorPt = resolveOldRefAnchor(oldEnt, ref, currentPt);

  if (target.type === 'polyline') {
    if (ref.pointRole === 'center' || ref.pointRole === 'rim') {
      const centerPt = anchorPt ?? currentPt;
      if (!centerPt) return undefined;
      const segCount = target.closed ? target.vertices.length : target.vertices.length - 1;
      let bestSeg = -1;
      let bestD = matchTol;
      for (let s = 0; s < segCount; s++) {
        const segArc = polylineSegmentArc(target, s);
        if (!segArc) continue;
        const d = dist(centerPt, segArc.center);
        if (d <= bestD) {
          bestD = d;
          bestSeg = s;
        }
      }
      if (bestSeg < 0) return undefined;
      return { ...ref, entityId: target.id, vertexIndex: bestSeg };
    }
    if (ref.pointRole === 'edge') {
      if (!oldEnt) return undefined;
      const oldEdge = oldEnt.type === 'line'
        ? { p: oldEnt.p1, q: oldEnt.p2 }
        : edgeOfRef(oldEnt, ref);
      if (!oldEdge) return undefined;
      const segCount = target.closed ? target.vertices.length : target.vertices.length - 1;
      for (let s = 0; s < segCount; s++) {
        if (polylineSegmentBulge(target, s)) continue;
        const a = target.vertices[s];
        const b = target.vertices[polylineSegmentEnd(target, s)];
        if (
          (dist(oldEdge.p, a) <= matchTol && dist(oldEdge.q, b) <= matchTol) ||
          (dist(oldEdge.p, b) <= matchTol && dist(oldEdge.q, a) <= matchTol)
        ) {
          return { entityId: target.id, pointRole: 'edge', vertexIndex: s };
        }
      }
      return undefined;
    }
    if (!anchorPt) return undefined;
    let bestIdx = -1;
    let bestD = matchTol;
    for (let i = 0; i < target.vertices.length; i++) {
      const d = dist(anchorPt, target.vertices[i]);
      if (d <= bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    return bestIdx >= 0 ? { entityId: target.id, pointRole: 'vertex', vertexIndex: bestIdx } : undefined;
  }

  if (target.type === 'line') {
    if (ref.pointRole === 'edge') return { entityId: target.id, pointRole: 'edge' };
    if (!anchorPt) return undefined;
    if (dist(anchorPt, target.p1) <= matchTol) return { entityId: target.id, pointRole: 'p1' };
    if (dist(anchorPt, target.p2) <= matchTol) return { entityId: target.id, pointRole: 'p2' };
    return undefined;
  }

  if (target.type === 'arc') {
    if (ref.pointRole === 'center') return { entityId: target.id, pointRole: 'center' };
    if (ref.pointRole === 'rim') return { ...ref, entityId: target.id, vertexIndex: undefined };
    if (!anchorPt) return undefined;
    const ends = arcEndpoints(target);
    if (dist(anchorPt, ends.start) <= matchTol) return { entityId: target.id, pointRole: 'start' };
    if (dist(anchorPt, ends.end) <= matchTol) return { entityId: target.id, pointRole: 'end' };
    return undefined;
  }

  return undefined;
}

/**
 * Rebind associative dimensions and composite associative hatches whose source entities were merged by JOIN
 * (or 1-click gap-tolerance JOIN) onto the newly created polyline / line / arc entity.
 */
export function rebindAssociativeRefsAfterJoin(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  joined: readonly CadEntity[],
  consumedIdsByChain: readonly ReadonlySet<string>[],
  gapTol = 1e-2,
): CadDocument {
  if (joined.length === 0 || consumedIdsByChain.length === 0) return nextDoc;
  const hasAnyModel = nextDoc.entities.some((e) => isAssociativeDimension(e) || isAssociativeHatch(e));
  const hasAnyLayout = nextDoc.layouts.some((l) => Boolean(l.paperEntities?.some(isAssociativeDimension)));
  if (!hasAnyModel && !hasAnyLayout) return nextDoc;

  const consumedToJoined = new Map<string, CadEntity>();
  for (let i = 0; i < joined.length; i++) {
    const chain = consumedIdsByChain[i];
    if (!chain) continue;
    for (const id of chain) consumedToJoined.set(id, joined[i]);
  }
  if (consumedToJoined.size === 0) return nextDoc;

  const prevById = new Map(prevDoc.entities.map((e) => [e.id, e]));
  const matchTol = Math.max(1e-2, gapTol * 1.5);

  const rebindEntity = (ent: CadEntity): CadEntity => {
    if (ent.type === 'dimension' && (ent.assocRef1 || ent.assocRef2 || ent.assocRef3)) {
      const r1 = rebindSingleDimRefAfterJoin(ent.assocRef1, ent.p1, prevById, consumedToJoined, matchTol);
      const r2 = rebindSingleDimRefAfterJoin(ent.assocRef2, ent.p2, prevById, consumedToJoined, matchTol);
      const r3 = rebindSingleDimRefAfterJoin(ent.assocRef3, ent.p3, prevById, consumedToJoined, matchTol);
      if (r1 !== ent.assocRef1 || r2 !== ent.assocRef2 || r3 !== ent.assocRef3) {
        return { ...ent, assocRef1: r1, assocRef2: r2, assocRef3: r3 };
      }
      return ent;
    }

    if ((ent.type === 'hatch' || ent.type === 'gradient') && (ent.associativeIds?.length || ent.associativeLoopGroups?.length)) {
      let changed = false;
      const loopSlots = Math.max(ent.associativeIds?.length ?? 0, ent.associativeLoopGroups?.length ?? 0);
      const nextIds: (string | null)[] = Array.from({ length: loopSlots }, (_, i) => ent.associativeIds?.[i] ?? null);
      const nextGroups: (string[] | null)[] = Array.from(
        { length: loopSlots },
        (_, i) => (ent.associativeLoopGroups?.[i] ? ent.associativeLoopGroups[i]!.slice() : null),
      );

      for (let i = 0; i < loopSlots; i++) {
        const single = nextIds[i];
        if (single && consumedToJoined.has(single)) {
          const repl = consumedToJoined.get(single)!;
          nextIds[i] = extractClosedLoop(repl) ? repl.id : null;
          changed = true;
        }
        const group = nextGroups[i];
        if (group && group.some((sid) => consumedToJoined.has(sid))) {
          const mapped: string[] = [];
          const seen = new Set<string>();
          for (const sid of group) {
            const nextId = consumedToJoined.get(sid)?.id ?? sid;
            if (!seen.has(nextId)) {
              seen.add(nextId);
              mapped.push(nextId);
            }
          }
          if (mapped.length === 1) {
            const sole = joined.find((j) => j.id === mapped[0]);
            if (sole && extractClosedLoop(sole)) {
              nextIds[i] = sole.id;
              nextGroups[i] = null;
              changed = true;
              continue;
            }
          }
          nextGroups[i] = mapped;
          changed = true;
        }
      }
      if (!changed) return ent;
      const keepIds = nextIds.some((id) => id !== null) ? nextIds : undefined;
      const keepGroups = nextGroups.some((g) => g !== null && g.length > 0) ? nextGroups : undefined;
      const { associativeIds: _a, associativeLoopGroups: _g, ...rest } = ent;
      void _a;
      void _g;
      return {
        ...rest,
        ...(keepIds ? { associativeIds: keepIds } : {}),
        ...(keepGroups ? { associativeLoopGroups: keepGroups } : {}),
      } as CadEntity;
    }

    return ent;
  };

  let modelChanged = false;
  const entities = nextDoc.entities.map((e) => {
    const u = rebindEntity(e);
    if (u !== e) modelChanged = true;
    return u;
  });

  let layoutsChanged = false;
  const layouts = nextDoc.layouts.map((l) => {
    if (!l.paperEntities?.some(isAssociativeDimension)) return l;
    let lc = false;
    const paperEntities = l.paperEntities.map((e) => {
      const u = rebindEntity(e);
      if (u !== e) lc = true;
      return u;
    });
    if (!lc) return l;
    layoutsChanged = true;
    return { ...l, paperEntities };
  });

  return modelChanged || layoutsChanged ? { ...nextDoc, entities, layouts } : nextDoc;
}

/**
 * When 1-click closePolylineGap closes an open contour by merging its duplicate closing endpoint onto vertex 0,
 * remap any associative dimension attached to that dropped last vertex onto vertex 0 so it stays bound.
 */
export function rebindAssociativeRefsAfterClosePolyline(
  doc: CadDocument,
  oldPoly: Extract<CadEntity, { type: 'polyline' }>,
  closedPoly: Extract<CadEntity, { type: 'polyline' }>,
): CadDocument {
  if (closedPoly.vertices.length >= oldPoly.vertices.length || closedPoly.vertices.length === 0) return doc;
  const droppedIdx = oldPoly.vertices.length - 1;
  const v0 = closedPoly.vertices[0];
  const remapRef = (ref: Ref | undefined): { ref: Ref | undefined; remapped: boolean } => {
    if (!ref || ref.entityId !== oldPoly.id || ref.pointRole !== 'vertex') return { ref, remapped: false };
    if (ref.vertexIndex === droppedIdx) return { ref: { ...ref, vertexIndex: 0 }, remapped: true };
    return { ref, remapped: false };
  };
  const remapDim = (ent: CadEntity): CadEntity => {
    if (ent.type !== 'dimension' || !(ent.assocRef1 || ent.assocRef2 || ent.assocRef3)) return ent;
    const m1 = remapRef(ent.assocRef1);
    const m2 = remapRef(ent.assocRef2);
    const m3 = remapRef(ent.assocRef3);
    if (m1.remapped || m2.remapped || m3.remapped) {
      return {
        ...ent,
        assocRef1: m1.ref,
        assocRef2: m2.ref,
        assocRef3: m3.ref,
        ...(m1.remapped ? { p1: { x: v0.x, y: v0.y } } : {}),
        ...(m2.remapped ? { p2: { x: v0.x, y: v0.y } } : {}),
        ...(m3.remapped ? { p3: { x: v0.x, y: v0.y } } : {}),
      };
    }
    return ent;
  };

  let modelChanged = false;
  const entities = doc.entities.map((e) => {
    const u = remapDim(e);
    if (u !== e) modelChanged = true;
    return u;
  });
  let layoutsChanged = false;
  const layouts = doc.layouts.map((l) => {
    if (!l.paperEntities?.some(isAssociativeDimension)) return l;
    let lc = false;
    const paperEntities = l.paperEntities.map((e) => {
      const u = remapDim(e);
      if (u !== e) lc = true;
      return u;
    });
    if (!lc) return l;
    layoutsChanged = true;
    return { ...l, paperEntities };
  });
  return modelChanged || layoutsChanged ? { ...doc, entities, layouts } : doc;
}
