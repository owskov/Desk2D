import type { CadDocument, CadEntity, DimensionEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { LOST_DIMENSION_VALUE, withLostDimensionValue } from '../core/dimensionLostValue';
import { entityBBox, entityDistanceToPoint, exactFillLoopTags, exactTagFromEntity, extractClosedLoop } from '../core/entityOps';
import { clipEditedFill, detectFillArea, pointInLoops, updateCircleFillBoundary } from '../core/fillArea';
import {
  add,
  angleBetweenPoints,
  arcEndpoints,
  bboxExpand,
  bboxFromPoints,
  bboxIntersects,
  bulgeToArc,
  dist,
  eqPt,
  polarPoint,
  polygonCentroid,
  scale,
  sub,
  type ExactLoopArea,
  type Point2D,
} from '../geom/index';
import { polylineSegmentBulge, polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';

type Ref = NonNullable<DimensionEntity['assocRef1']>;
type Anchor = { ref: Ref; point: Point2D; entity: CadEntity };
export interface DimensionPickedSnap {
  kind?: string | null;
  entityId?: string;
  pointIndex?: number;
  point?: Point2D;
}

/** A ref to a curved polyline segment (radius / diameter / arc length): the segment starts at `vertexIndex`. */
const isSegmentArcRef = (ref: Ref | undefined): boolean => ref?.vertexIndex !== undefined &&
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
  const { assocRef1: _r1, assocRef2: _r2, assocRef3: _r3, ...rest } = dim;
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
  }
}

/**
 * Priority when multiple geometric anchors coincide at the same point (lower is preferred):
 * line/polyline endpoints beat arc/spline/point endpoints, and all endpoints beat curve centers so
 * a linear dimension on a corner that happens to sit on an arc center follows the line rather than the arc center.
 */
function anchorCoincidentRank(anchor: Anchor): number {
  if (anchor.ref.pointRole === 'center') return 2;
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
  const shift = scale(add(sub(p1, dim.p1), sub(p2, dim.p2)), 0.5);
  return {
    ...dim,
    p1: { ...p1 },
    p2: { ...p2 },
    ...(p3 !== undefined ? { p3: { ...p3 } } : {}),
    textPos: add(dim.textPos, shift),
  };
}

export function bindDimensionAssociations(
  dim: DimensionEntity,
  doc: CadDocument,
  tol = 1e-4,
  preferredEntityId?: string,
  pickedSnaps?: readonly (DimensionPickedSnap | null | undefined)[],
): DimensionEntity {
  const block = Object.values(doc.blocks).find(b => b.entities.some(e => e.id === dim.id));
  const paper = doc.layouts.find(l => l.paperEntities?.some(e => e.id === dim.id))
    ?? (doc.entities.some(e => e.id === dim.id) ? undefined : doc.layouts.find(l => l.id === doc.activeSpace));
  const candidates = block?.entities ?? (paper?.paperEntities ? [...paper.paperEntities, ...doc.entities] : doc.entities);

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

  const best: (Anchor | undefined)[] = explicit.slice();
  const tieTol = 1e-6;
  for (let i = 0; i < positions.length; i++) {
    if (best[i]) continue;
    const nearBest = perPos[i].filter((c) => c.dist <= minDist[i] + tieTol);
    nearBest.sort((a, b) => a.rank - b.rank || a.dist - b.dist);
    best[i] = nearBest[0]?.anchor;
  }

  // For linear/aligned dimensions, if neither endpoint was explicitly pinned elsewhere and a single line/polyline
  // has coincident endpoints at BOTH p1 and p2, prefer that shared entity for both ends.
  if (
    (dim.dimType === 'linear' || dim.dimType === 'aligned') &&
    positions.length >= 2 &&
    !explicit[0] &&
    !explicit[1]
  ) {
    const near0 = perPos[0].filter((c) => c.dist <= minDist[0] + tieTol && c.rank === 0);
    const near1 = perPos[1].filter((c) => c.dist <= minDist[1] + tieTol && c.rank === 0);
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
  return (entity.type === 'hatch' || entity.type === 'gradient') && Boolean(entity.associativeIds?.length);
}

/** Where an association ref points on its source entity (no circle-rim refs: ordinates bind to points). */
function anchorPoint(source: CadEntity | undefined, ref: Ref): Point2D | undefined {
  if (!source) return;
  for (const a of anchors(source)) {
    if (a.ref.pointRole === ref.pointRole && a.ref.vertexIndex === ref.vertexIndex) return a.point;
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

export function repairDimensionVertexRefs(prevDoc: CadDocument, nextDocIn: CadDocument): CadDocument {
  // Fast-exit with zero Map/Array allocations when no associative dimensions exist in model or paper scopes
  const hasModelAssocDim = nextDocIn.entities.some(isAssociativeDimension);
  const hasLayoutAssocDim = nextDocIn.layouts.some((l) => Boolean(l.paperEntities?.some(isAssociativeDimension)));
  if (!hasModelAssocDim && !hasLayoutAssocDim) return nextDocIn;

  const prevById = new Map(prevDoc.entities.map((e) => [e.id, e]));
  const nextDoc = hasModelAssocDim ? keepAssociativeOrdinateFrames(prevById, nextDocIn) : nextDocIn;
  const topoChanged = new Map<string, Point2D[]>();
  const swappedLines = new Set<string>();
  const swappedArcs = new Set<string>();
  const stretchedArcCenters = new Map<string, Point2D>();

  for (const nextEnt of nextDoc.entities) {
    const prevEnt = prevById.get(nextEnt.id);
    if (!prevEnt || prevEnt.type !== nextEnt.type) continue;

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
        !eqPt(prevEnds.start, prevEnds.end, 1e-3)
      ) {
        swappedArcs.add(nextEnt.id);
      }
      // Single-endpoint arc STRETCH changes center and radius while keeping one endpoint fixed.
      if (
        !eqPt(prevEnt.center, nextEnt.center, 1e-6) &&
        Math.abs(prevEnt.radius - nextEnt.radius) > 1e-6 &&
        (eqPt(prevEnds.start, nextEnds.start, 1e-4) || eqPt(prevEnds.end, nextEnds.end, 1e-4))
      ) {
        stretchedArcCenters.set(nextEnt.id, prevEnt.center);
      }
      continue;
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
    }
  }

  if (topoChanged.size === 0 && swappedLines.size === 0 && swappedArcs.size === 0 && stretchedArcCenters.size === 0) return nextDoc;
  let nextById: Map<string, CadEntity> | null = null;

  /**
   * Re-bind a legacy saved dimension whose `center` ref pointed to a stretched arc onto a coincident
   * non-center endpoint (e.g. the corner of a line/polyline that stayed at the old center).
   */
  const findCoincidentEndpointAtPrevCenter = (
    arcId: string,
    prevCenter: Point2D,
    otherPt: Point2D | undefined,
  ): Ref | undefined => {
    nextById ??= new Map(nextDoc.entities.map((e) => [e.id, e]));
    let best: { ref: Ref; rank: number; matchesOther: boolean; dist: number } | undefined;
    for (const prevEnt of prevDoc.entities) {
      if (prevEnt.id === arcId || !nextById.has(prevEnt.id)) continue;
      if (prevEnt.type !== 'line' && prevEnt.type !== 'polyline' && prevEnt.type !== 'spline' && prevEnt.type !== 'point') continue;
      for (const a of anchors(prevEnt)) {
        if (a.ref.pointRole === 'center') continue;
        const d = dist(prevCenter, a.point);
        if (d > 1e-3) continue;
        const matchesOther =
          otherPt !== undefined &&
          Array.from(anchors(prevEnt)).some(
            (b) => b.ref.pointRole !== 'center' && (b.ref.pointRole !== a.ref.pointRole || b.ref.vertexIndex !== a.ref.vertexIndex) && dist(otherPt, b.point) <= 1e-3,
          );
        const rank = anchorCoincidentRank(a);
        if (
          !best ||
          (matchesOther && !best.matchesOther) ||
          (matchesOther === best.matchesOther && (rank < best.rank || (rank === best.rank && d < best.dist)))
        ) {
          best = { ref: a.ref, rank, matchesOther, dist: d };
        }
      }
    }
    return best?.ref;
  };

  const repairScope = (scope: CadEntity[]): { entities: CadEntity[]; changed: boolean } => {
    let anyUpdated = false;
    const nextScope = scope.map((ent) => {
      if (ent.type !== 'dimension') return ent;
      const isNonRadial = ent.dimType === 'linear' || ent.dimType === 'aligned' || ent.dimType === 'angular' || ent.dimType === 'ordinate';
      const prevDim = prevById.get(ent.id);
      const prevDimP1 = prevDim?.type === 'dimension' ? prevDim.p1 : ent.p1;
      const prevDimP2 = prevDim?.type === 'dimension' ? prevDim.p2 : ent.p2;
      let lostArc = false;
      const fixRef = (ref: Ref | undefined, currentPt: Point2D | undefined, otherPrevPt?: Point2D): Ref | undefined => {
        if (!ref) return ref;
        if (isNonRadial && ref.pointRole === 'center' && stretchedArcCenters.has(ref.entityId)) {
          const prevCenter = stretchedArcCenters.get(ref.entityId)!;
          const rebind = findCoincidentEndpointAtPrevCenter(ref.entityId, prevCenter, otherPrevPt);
          if (rebind) {
            anyUpdated = true;
            return rebind;
          }
        }
        if (swappedLines.has(ref.entityId)) {
          if (ref.pointRole === 'p1') {
            anyUpdated = true;
            return { ...ref, pointRole: 'p2' };
          }
          if (ref.pointRole === 'p2') {
            anyUpdated = true;
            return { ...ref, pointRole: 'p1' };
          }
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
        if (ref.vertexIndex !== undefined && ref.pointRole !== 'vertex' && topoChanged.has(ref.entityId)) {
          // A ref to a polyline segment (radius / diameter / arc length / SKETCHDIM angle): follow the segment with
          // the same end points.
          nextById ??= new Map(nextDoc.entities.map((e) => [e.id, e]));
          const remapped = remapSegmentStart(prevById.get(ref.entityId), nextById.get(ref.entityId), ref.vertexIndex);
          if (remapped === ref.vertexIndex) return ref;
          anyUpdated = true;
          if (remapped === undefined && isSegmentArcRef(ref)) lostArc = true;
          return remapped === undefined ? undefined : { ...ref, vertexIndex: remapped };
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

      const r1 = fixRef(ent.assocRef1, ent.p1, prevDimP2);
      const r2 = fixRef(ent.assocRef2, ent.p2, prevDimP1);
      const r3 = fixRef(ent.assocRef3, ent.p3);
      if (lostArc) return withoutArc(ent);
      if (r1 !== ent.assocRef1 || r2 !== ent.assocRef2 || r3 !== ent.assocRef3) {
        return { ...ent, assocRef1: r1, assocRef2: r2, assocRef3: r3 };
      }
      return ent;
    });
    return { entities: anyUpdated ? nextScope : scope, changed: anyUpdated };
  };

  const mainRes = repairScope(nextDoc.entities);
  let layouts = nextDoc.layouts;
  let layoutsChanged = false;
  for (let i = 0; i < nextDoc.layouts.length; i++) {
    const pe = nextDoc.layouts[i].paperEntities;
    if (!pe || pe.length === 0) continue;
    const pRes = repairScope(pe);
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
  const s1 = ua.x * prev1.x + ua.y * prev1.y >= 0 ? 1 : -1;
  const rule = constraints?.find((c) => c.dimensionId === dim.id && c.kind === 'angle' && c.angleReference);
  const s2 = rule?.angleReference
    ? (rule.angleReference.offset === 180 ? -s1 : s1)
    : (ub.x * prev2.x + ub.y * prev2.y >= 0 ? 1 : -1);
  const r1 = { x: ua.x * s1, y: ua.y * s1 };
  const r2 = { x: ub.x * s2, y: ub.y * s2 };
  const l1 = Math.max(Math.hypot(prev1.x, prev1.y), 1e-6);
  const l2 = Math.max(Math.hypot(prev2.x, prev2.y), 1e-6);
  const p2 = { x: vertex.x + r1.x * l1, y: vertex.y + r1.y * l1 };
  const p3 = { x: vertex.x + r2.x * l2, y: vertex.y + r2.y * l2 };
  let textPos = add(vertex, sub(dim.textPos, dim.p1));
  const d = sub(textPos, vertex);
  const rc = r1.x * r2.y - r1.y * r2.x;
  const inside = Math.abs(rc) > 1e-12 && (d.x * r2.y - d.y * r2.x) / rc > 0 && (r1.x * d.y - r1.y * d.x) / rc > 0;
  if (!inside) {
    const mid = unitOf(add(r1, r2)) ?? r1;
    const r = Math.max(Math.hypot(d.x, d.y), 1e-6);
    textPos = { x: vertex.x + mid.x * r, y: vertex.y + mid.y * r };
  }
  if (eqPt(vertex, dim.p1, 0) && eqPt(p2, dim.p2, 0) && eqPt(p3, dim.p3, 0) && eqPt(textPos, dim.textPos, 0)) return dim;
  return { ...dim, p1: vertex, p2, p3, textPos };
}

export function syncAssociativeDimensions(doc: CadDocument): CadDocument {
  return syncEntities(doc, isAssociativeDimension, (entity, get) => {
    if (entity.type !== 'dimension' || !(entity.assocRef1 || entity.assocRef2 || entity.assocRef3)) return entity;
    if (isEntityLocked(entity, doc)) return entity;
    if (isSketchAngleDimension(entity)) return syncSketchAngleDimension(entity as DimensionEntity, get, doc.constraints);
    const dim = entity;
    // The curved polyline segment it measures is now straight: never show a radius or length that is gone.
    const segRefs = [dim.assocRef1, dim.assocRef2, dim.assocRef3].filter(isSegmentArcRef);
    if (segRefs.some((ref) => {
      const source = get(ref!.entityId);
      return source?.type === 'polyline' && !polylineSegmentArc(source, ref!.vertexIndex);
    })) return withoutArc(dim);
    function follow(ref?: Ref, fallbackPoint?: Point2D): Point2D | undefined {
      const source = ref && get(ref.entityId);
      if (!source || !ref) return;
      if (ref.pointRole === 'rim' && (source.type === 'circle' || source.type === 'arc')) {
        const ang = ref.angle ?? (fallbackPoint ? angleBetweenPoints(dim.p1, fallbackPoint) : 0);
        return polarPoint(source.center, source.radius, ang);
      }
      if ((ref.pointRole === 'center' || ref.pointRole === 'rim' || ref.pointRole === 'start' || ref.pointRole === 'end') &&
        source.type === 'polyline' && ref.vertexIndex !== undefined) {
        // A radius, diameter or arc length on a curved polyline segment (DIMRADIUS, DIMDIAMETER, DIMARC, SKETCHDIM).
        const arc = polylineSegmentArc(source, ref.vertexIndex);
        if (!arc) return;
        if (ref.pointRole === 'center') return arc.center;
        if (ref.pointRole === 'start') return arc.start;
        if (ref.pointRole === 'end') return arc.end;
        const ang = ref.angle ?? (fallbackPoint ? angleBetweenPoints(dim.p1, fallbackPoint) : 0);
        return polarPoint(arc.center, arc.radius, ang);
      }
      for (const a of anchors(source)) {
        if (a.ref.pointRole === ref.pointRole && a.ref.vertexIndex === ref.vertexIndex) return a.point;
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
      }
    }
    const nextP3 = entity.p3 ? (follow(entity.assocRef3, entity.p3) ?? entity.p3) : undefined;
    return attach(entity, nextP1, nextP2 ?? entity.p2, nextP3);
  });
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

function isCompositeBoundaryCandidate(e: CadEntity): boolean {
  return (
    e.type === 'line' ||
    e.type === 'arc' ||
    e.type === 'circle' ||
    e.type === 'polyline' ||
    e.type === 'ellipse' ||
    e.type === 'spline'
  );
}

/** Find a guaranteed interior point of `loops` (outer loop + optional holes) for re-detecting a composite fill boundary. */
function interiorSeedOfLoops(loops: readonly (readonly Point2D[])[]): Point2D | null {
  const outer = loops[0];
  if (!outer || outer.length < 3) return null;
  const c = polygonCentroid(outer as Point2D[]);
  if (pointInLoops(c, loops)) return c;
  const bb = bboxFromPoints(outer as Point2D[]);
  const h = bb.maxY - bb.minY;
  if (!(h > 1e-9)) return null;
  for (const frac of [0.5, 0.25, 0.75, 0.35, 0.65, 0.15, 0.85]) {
    const y = bb.minY + h * frac;
    const xs: number[] = [];
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
      const a = outer[j];
      const b = outer[i];
      if ((a.y > y) !== (b.y > y)) {
        xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const mid = { x: (xs[k] + xs[k + 1]) * 0.5, y };
      if (pointInLoops(mid, loops)) return mid;
    }
  }
  return null;
}

/** Sample vertices and edge midpoints of a loop to test whether it sits cleanly on boundary geometry (detects tears). */
function loopFitsBoundaryGeometry(
  loop: readonly Point2D[],
  candidates: readonly CadEntity[],
  doc: CadDocument,
  tol: number,
  checkMidpoints: boolean,
): boolean {
  if (loop.length < 3 || candidates.length === 0) return false;
  const n = loop.length;
  const step = Math.max(1, Math.floor(n / 96));
  const nearAny = (pt: Point2D): boolean => {
    for (const e of candidates) {
      if (entityDistanceToPoint(e, pt, doc) <= tol) return true;
    }
    return false;
  };
  for (let i = 0; i < n; i += step) {
    if (!nearAny(loop[i])) return false;
    if (checkMidpoints) {
      const next = loop[(i + 1) % n];
      const mid = { x: (loop[i].x + next.x) * 0.5, y: (loop[i].y + next.y) * 0.5 };
      if (!nearAny(mid)) return false;
    }
  }
  return true;
}

/**
 * Re-trace fills whose outer loop came from loose/composite boundary objects (e.g. 2 lines + 1 arc, where
 * `associativeIds[0]` is null/missing) when one of those boundary objects changed (STRETCH on an arc end,
 * arc grip edit, TRIM/EXTEND/LENGTHEN) and the fill's loop no longer lies cleanly on its boundary.
 */
function syncCompositeBoundaryFills(doc: CadDocument, prev: CadDocument | undefined): CadDocument {
  if (!prev) return doc;
  const compositeFills = doc.entities.some(
    (e) =>
      (e.type === 'hatch' || e.type === 'gradient') &&
      !isEntityLocked(e, doc) &&
      e.loops.length > 0 &&
      !e.associativeIds?.[0],
  );
  if (!compositeFills) return doc;

  const prevById = new Map<string, CadEntity>();
  for (const e of prev.entities) prevById.set(e.id, e);
  const nextById = new Map<string, CadEntity>();
  for (const e of doc.entities) nextById.set(e.id, e);

  // Fast-exit when no visible boundary geometry changed, was added, or was removed.
  let anyBoundaryChanged = false;
  for (const e of prev.entities) {
    if (!isCompositeBoundaryCandidate(e) || !isEntityVisible(e, prev)) continue;
    const now = nextById.get(e.id);
    if (now !== e) {
      anyBoundaryChanged = true;
      break;
    }
  }
  if (!anyBoundaryChanged) return doc;

  let nextEntities: CadEntity[] | null = null;
  for (let idx = 0; idx < doc.entities.length; idx++) {
    const entity = doc.entities[idx];
    if (
      (entity.type !== 'hatch' && entity.type !== 'gradient') ||
      isEntityLocked(entity, doc) ||
      entity.loops.length === 0 ||
      entity.associativeIds?.[0]
    ) {
      continue;
    }
    const old = prevById.get(entity.id);
    if (!old || old.type !== entity.type || old.loops.length === 0) continue;

    const prevOuter = old.loops[0];
    if (prevOuter.length < 3) continue;
    const prevBB = bboxFromPoints(prevOuter);
    const diag = Math.hypot(prevBB.maxX - prevBB.minX, prevBB.maxY - prevBB.minY);
    if (!(diag > 1e-6)) continue;
    const tol = Math.max(0.15, Math.min(2, diag * 0.004));
    const searchBB = bboxExpand(prevBB, tol * 4);

    // Find visible boundary entities in `prev` overlapping `old.loops[0]`.
    const prevNearby: CadEntity[] = [];
    for (const e of prev.entities) {
      if (!isCompositeBoundaryCandidate(e) || !isEntityVisible(e, prev)) continue;
      if (bboxIntersects(entityBBox(e, prev), searchBB)) prevNearby.push(e);
    }
    if (prevNearby.length === 0) continue;
    if (!loopFitsBoundaryGeometry(prevOuter, prevNearby, prev, tol, false)) continue;

    // Identify which of `prevNearby` actually touched `prevOuter`, and check if at least one changed in `doc`.
    const touchingPrevIds: string[] = [];
    const sampleStep = Math.max(1, Math.floor(prevOuter.length / 64));
    for (const e of prevNearby) {
      for (let i = 0; i < prevOuter.length; i += sampleStep) {
        if (entityDistanceToPoint(e, prevOuter[i], prev) <= tol) {
          touchingPrevIds.push(e.id);
          break;
        }
      }
    }
    if (touchingPrevIds.length === 0) continue;
    const touchedChanged = touchingPrevIds.some((id) => nextById.get(id) !== prevById.get(id));
    if (!touchedChanged) continue;

    // If the fill already sits cleanly on the updated boundary in `doc` (e.g. rigid MOVE/ROTATE/SCALE/MIRROR
    // of the whole figure, or STRETCH of straight lines), leave it untouched.
    const nextOuter = entity.loops[0];
    const nextBB = bboxExpand(bboxFromPoints(nextOuter), tol * 4);
    const nextNearby: CadEntity[] = [];
    for (const e of doc.entities) {
      if (!isCompositeBoundaryCandidate(e) || !isEntityVisible(e, doc)) continue;
      if (bboxIntersects(entityBBox(e, doc), nextBB)) nextNearby.push(e);
    }
    if (loopFitsBoundaryGeometry(nextOuter, nextNearby, doc, tol, true)) continue;

    // Re-detect the closed fill area from a guaranteed interior point of the previous fill.
    const seed = interiorSeedOfLoops(old.loops);
    if (!seed) continue;
    const gapTol = entity.type === 'hatch' ? entity.gapTolerance : undefined;
    const detected = detectFillArea(doc, seed, gapTol);
    if (!detected.loops || detected.loops.length === 0) continue;

    // Verify the re-traced outer loop still borders at least one of the surviving boundary entities (or a new piece).
    const newOuter = detected.loops[0];
    const surviving = touchingPrevIds.map((id) => nextById.get(id)).filter((e): e is CadEntity => Boolean(e));
    if (surviving.length > 0 && !surviving.some((e) => newOuter.some((p) => entityDistanceToPoint(e, p, doc) <= tol))) {
      continue;
    }

    const updated: CadEntity = {
      ...entity,
      loops: detected.loops,
      ...(detected.exactLoops ? { exactLoops: detected.exactLoops } : { exactLoops: undefined }),
    };
    if (!nextEntities) nextEntities = doc.entities.slice();
    nextEntities[idx] = updated;
  }

  return nextEntities ? { ...doc, entities: nextEntities } : doc;
}

/**
 * Associative hatches and gradients follow their boundary objects. With `prev` (the document before this edit),
 * a fill that was itself moved, rotated, scaled, mirrored or stretched away from a boundary that stayed where it
 * was (locked, frozen, off or simply not selected) keeps the shape the user gave it and loses its associativity,
 * as in AutoCAD; `onDetach` is told so the user gets a notice. Pulling it back onto the unmoved boundary would
 * silently change its shape, e.g. clip its hole away (skravering-areal-01). Without `prev`, boundaries always win.
 */
export function syncAssociativeHatches(
  doc: CadDocument, prev?: CadDocument, onDetach?: (entity: CadEntity) => void,
): CadDocument {
  const syncedSingle = syncEntities(doc, isAssociativeHatch, (entity, get, before) => {
    if ((entity.type !== 'hatch' && entity.type !== 'gradient') || !entity.associativeIds?.length) return entity;
    if (isEntityLocked(entity, doc)) return entity;
    const old = before(entity.id);
    const edited = old !== undefined && old !== entity && (old.type === 'hatch' || old.type === 'gradient')
      && !sameLoops(old.associativeBoundary?.loops ?? old.loops, entity.associativeBoundary?.loops ?? entity.loops);
    // Keep index alignment with source IDs even if a previous edit clipped away part of a hole.
    const original = entity.associativeBoundary?.loops ?? entity.loops;
    const loops = original.slice();
    // Exact-area tags of the boundary loops that now follow their source (area-polylinjebuer-01).
    const followed: ExactLoopArea[] = [];
    let changed = false;
    for (const [i, id] of entity.associativeIds.entries()) {
      if (!id) continue;
      const source = get(id);
      if (!source || i > loops.length) continue;
      const previous = loops[i];
      const loop = source.type === 'circle' && previous ? updateCircleFillBoundary(source, previous) : extractClosedLoop(source);
      if (!loop || loop === previous) continue;
      if (previous?.length === loop.length && previous.every((p, j) => eqPt(p, loop[j], 0))) continue;
      if (edited && unmoved(before(id), source)) {
        // The fill moved away from a boundary that stayed: keep the fill as edited, drop the association.
        const { associativeIds: _ids, associativeBoundary: _boundary, ...rest } = entity;
        onDetach?.(entity);
        return rest as CadEntity;
      }
      loops[i] = loop;
      const tag = exactTagFromEntity(loop, source);
      if (tag) followed.push(tag);
      changed = true;
    }
    if (!changed) return entity;
    const next = { ...entity, ...clipEditedFill(original, loops, entity.associativeBoundary) };
    const exactLoops = exactFillLoopTags(null, next.loops, undefined, [...followed, ...(entity.exactLoops ?? [])]);
    const { exactLoops: _stale, ...plain } = next;
    void _stale;
    return exactLoops ? { ...plain, exactLoops } : plain;
  }, prev);
  return syncCompositeBoundaryFills(syncedSingle, prev);
}
