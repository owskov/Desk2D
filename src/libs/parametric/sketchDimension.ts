/**
 * Sketch dimensions (SKETCHDIM, Preview): Inventor-style driving dimensions on lines and polyline edges (length),
 * circles, arcs and curved polyline segments (radius / diameter), and between two straight edges (angle).
 *
 * A sketch dimension is ONE object for the user, stored as two linked parts that reuse existing machinery:
 *  - an ordinary associative DIMENSION entity (aligned / linear, radius / diameter, or angular) that shows the value,
 *    follows the geometry via `syncAssociativeDimensions` and is written to DWG/DXF like any other dimension;
 *  - a dimensional `ParametricConstraint` (distance / horizontalDist / verticalDist / radius / diameter / angle) whose
 *    `dimensionId` points at that dimension. The existing solver (`solveConstraintsSafe`) moves the geometry when the
 *    value changes.
 *
 * A dimension that cannot drive (the value is already fixed by other rules) is a DRIVEN (reference) dimension: a
 * plain associative dimension shown in parentheses with the AutoCAD `(<>)` text override, so it also reads as a
 * reference dimension after saving to DWG/DXF. No new solver is introduced here.
 */
import type { Point2D } from '@geom/index';
import { bulgeToArc } from '../geom/curves';
import type { CadDocument, CadEntity, DimensionAssocRef, DimensionEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { computeDimensionGeometry, createId, makeBaseProps, pickBestEntity, resolveDimStyle } from '../core/entityOps';
import { parseNumberExpr } from '../core/coords';
import { TEXT_CHAR_WIDTH } from '../core/textMetrics';
import { annotationLayerFor } from '../core/annotationLayer';
import type { AppLanguage } from '../core/i18n';
import { parallelWitnesses, edgeOfRef, isSketchAngleDimension, polylineSegmentArc, syncAssociativeDimensions } from './associative';
import { polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';
import { explainConstraintFailure } from './constraintHelpers';
import { analyzeParametricDof, solveConstraintsSafe } from './dofAnalyzer';
import { evalParamExpr, exactValueText, resolveParameters } from './expressions';
import { closestPolylineEdgeIndices } from './inference';
import { anchorsForConstraints, type MinimalChangeAnchors } from './minimalSolver';
import { cornersHold, otherEdgesStretched, planCornerSolve, type CornerSolvePlan } from './sketchCorners';
import { variableChangeAnchors } from './figureOrigin';
import { constraintKindName, constraintValueText, entityTypeName, paramLang, paramMsg } from './parametricText';

export type SketchDimOrientation = 'aligned' | 'horizontal' | 'vertical';
export type SketchRadialKind = 'radius' | 'diameter';
export type SketchDimKind = 'distance' | 'horizontalDist' | 'verticalDist' | 'radius' | 'diameter' | 'angle';

/** The text override that marks a driven (reference) dimension: the measured value in parentheses. */
export const DRIVEN_DIMENSION_TEXT = '(<>)';

/** A straight edge of a line (`i = 0, j = 1`) or of a polyline (vertex indices; `j` wraps to 0 on a closed one). */
export interface SketchEdge {
  entityId: string;
  i: number;
  j: number;
  p: Point2D;
  q: Point2D;
  polyline: boolean;
}

/** A circle, an arc, or the curved polyline segment from vertex `i` to `j` (its bulge sits on `i`). */
export interface SketchRound {
  entityId: string;
  i?: number;
  j?: number;
  center: Point2D;
  radius: number;
  /** A whole circle (diameter is the natural first choice). */
  full: boolean;
}

/** What a sketch dimension measures. An angle keeps the sector the mouse chose as the sides of its two edges. */
export interface SketchPoint {
  entityId: string;
  index: number;
  p: Point2D;
  ref: DimensionAssocRef;
}

export type SketchPair =
  | { type: 'points'; a: SketchPoint; b: SketchPoint }
  | { type: 'gap'; a: SketchEdge; b: SketchEdge };

export type SketchTarget =
  | SketchPair
  | { type: 'edge'; edge: SketchEdge; orient: SketchDimOrientation }
  | { type: 'round'; round: SketchRound; radial: SketchRadialKind }
  | { type: 'angle'; a: SketchEdge; b: SketchEdge; signs: [1 | -1, 1 | -1] };

export type SketchEdgePick =
  | { edge: SketchEdge }
  | { edge?: undefined; reason: 'none' | 'unsupported' | 'notSelected' | 'arcSegment' | 'locked' | 'tooShort' };

export type SketchTargetPick =
  | { edge: SketchEdge; round?: undefined }
  | { round: SketchRound; edge?: undefined }
  | { edge?: undefined; round?: undefined; reason: 'none' | 'unsupported' | 'notSelected' | 'locked' | 'tooShort' };

const EDGE_MIN_LENGTH = 1e-9;

/** The straight edge of `e` nearest to `near` (lines have one edge). `arcSegment` for a bulged polyline segment. */
export function sketchEdgeOf(e: CadEntity, near?: Point2D): SketchEdge | 'arcSegment' | null {
  if (e.type === 'line') {
    return { entityId: e.id, i: 0, j: 1, p: e.p1, q: e.p2, polyline: false };
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = near ? closestPolylineEdgeIndices(e, near) : [0, 1];
    if (!pair) return null;
    const [i, j] = pair;
    if (Math.abs(e.vertices[i].bulge ?? 0) > 1e-7) return 'arcSegment';
    return { entityId: e.id, i, j, p: e.vertices[i], q: e.vertices[j], polyline: true };
  }
  return null;
}

/** The circle, arc or curved polyline segment of `e` nearest to `near`, or null. */
export function sketchRoundOf(e: CadEntity, near?: Point2D): SketchRound | null {
  if (e.type === 'circle' || e.type === 'arc') {
    return { entityId: e.id, center: e.center, radius: e.radius, full: e.type === 'circle' };
  }
  if (e.type === 'polyline' && e.vertices.length >= 2 && near) {
    const pair = closestPolylineEdgeIndices(e, near);
    return pair ? polylineRound(e, pair[0]) : null;
  }
  return null;
}

function polylineRound(e: CadEntity, start: number): SketchRound | null {
  if (e.type !== 'polyline') return null;
  const arc = polylineSegmentArc(e, start);
  if (!arc) return null;
  return { entityId: e.id, i: start, j: polylineSegmentEnd(e, start), center: arc.center, radius: arc.radius, full: false };
}

const isSketchable = (e: CadEntity) => e.type === 'line' || (e.type === 'polyline' && e.vertices.length >= 2);
const isRoundable = (e: CadEntity) => e.type === 'circle' || e.type === 'arc';

/** Pick the line / polyline edge under the cursor; `onlyIds` restricts the pick (noun-first polyline). */
export function pickSketchEdge(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  onlyIds?: ReadonlySet<string>,
): SketchEdgePick {
  const hit = pickBestEntity(
    doc,
    pt,
    pickTol,
    (e) => isSketchable(e) && isEntityVisible(e, doc) && (!onlyIds || onlyIds.has(e.id)),
  );
  if (!hit) {
    const other = pickBestEntity(doc, pt, pickTol, (e) => isEntityVisible(e, doc) && e.type !== 'dimension');
    if (!other) return { reason: 'none' };
    return { reason: onlyIds && !onlyIds.has(other.id) && isSketchable(other) ? 'notSelected' : 'unsupported' };
  }
  if (isEntityLocked(hit, doc)) return { reason: 'locked' };
  const edge = sketchEdgeOf(hit, pt);
  if (edge === 'arcSegment') return { reason: 'arcSegment' };
  if (!edge) return { reason: 'none' };
  if (Math.hypot(edge.q.x - edge.p.x, edge.q.y - edge.p.y) <= EDGE_MIN_LENGTH) return { reason: 'tooShort' };
  return { edge };
}

/** Pick what a new sketch dimension can measure: a straight edge, or a circle / arc / curved polyline segment. */
export function pickSketchTarget(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  onlyIds?: ReadonlySet<string>,
): SketchTargetPick {
  const hit = pickBestEntity(
    doc,
    pt,
    pickTol,
    (e) => (isSketchable(e) || isRoundable(e)) && isEntityVisible(e, doc) && (!onlyIds || onlyIds.has(e.id)),
    false, true,
  );
  if (!hit) {
    const other = pickBestEntity(doc, pt, pickTol, (e) => isEntityVisible(e, doc) && e.type !== 'dimension');
    if (!other) return { reason: 'none' };
    return { reason: onlyIds && !onlyIds.has(other.id) && (isSketchable(other) || isRoundable(other)) ? 'notSelected' : 'unsupported' };
  }
  if (isEntityLocked(hit, doc)) return { reason: 'locked' };
  if (isRoundable(hit)) {
    const round = sketchRoundOf(hit);
    return round ? { round } : { reason: 'none' };
  }
  const edge = sketchEdgeOf(hit, pt);
  if (edge === 'arcSegment') {
    const round = sketchRoundOf(hit, pt);
    return round ? { round } : { reason: 'tooShort' };
  }
  if (!edge) return { reason: 'none' };
  if (Math.hypot(edge.q.x - edge.p.x, edge.q.y - edge.p.y) <= EDGE_MIN_LENGTH) return { reason: 'tooShort' };
  return { edge };
}

/** Re-read an edge's end points from the current document (the geometry may have moved since it was picked). */
export function refreshSketchEdge(doc: CadDocument, edge: SketchEdge): SketchEdge | null {
  const e = doc.entities.find((x) => x.id === edge.entityId);
  if (!e) return null;
  if (e.type === 'line') return { ...edge, p: e.p1, q: e.p2 };
  if (e.type === 'polyline' && e.vertices[edge.i] && e.vertices[edge.j]) {
    return { ...edge, p: e.vertices[edge.i], q: e.vertices[edge.j] };
  }
  return null;
}

export function refreshSketchRound(doc: CadDocument, round: SketchRound): SketchRound | null {
  const e = doc.entities.find((x) => x.id === round.entityId);
  if (!e) return null;
  if (round.i === undefined) return e.type === 'circle' || e.type === 'arc' ? { ...round, center: e.center, radius: e.radius } : null;
  return polylineRound(e, round.i);
}

export function measureSketchEdge(edge: Pick<SketchEdge, 'p' | 'q'>, orient: SketchDimOrientation): number {
  const dx = edge.q.x - edge.p.x;
  const dy = edge.q.y - edge.p.y;
  if (orient === 'horizontal') return Math.abs(dx);
  if (orient === 'vertical') return Math.abs(dy);
  return Math.hypot(dx, dy);
}

export function sketchDimConstraintKind(orient: SketchDimOrientation): 'distance' | 'horizontalDist' | 'verticalDist' {
  return orient === 'horizontal' ? 'horizontalDist' : orient === 'vertical' ? 'verticalDist' : 'distance';
}

// ---------------------------------------------------------------------------------------------------------------
// Angles between two straight edges
// ---------------------------------------------------------------------------------------------------------------

export interface SketchAngleGeometry {
  vertex: Point2D;
  /** Unit rays of the measured sector (each along its edge, on the side the mouse chose). */
  ray1: Point2D;
  ray2: Point2D;
  /** The angle between the rays in degrees (0 < value < 180). */
  value: number;
}

const unitVec = (p: Point2D, q: Point2D): Point2D | null => {
  const l = Math.hypot(q.x - p.x, q.y - p.y);
  return l > EDGE_MIN_LENGTH ? { x: (q.x - p.x) / l, y: (q.y - p.y) / l } : null;
};

/** Two edges on parallel lines (or the same edge) have no angle. */
export function sketchEdgesMakeAngle(a: SketchEdge, b: SketchEdge): boolean {
  if (a.entityId === b.entityId && a.i === b.i && a.j === b.j) return false;
  const ua = unitVec(a.p, a.q);
  const ub = unitVec(b.p, b.q);
  return !!ua && !!ub && Math.abs(ua.x * ub.y - ua.y * ub.x) > 1e-6;
}

/** Which side of each edge the sector containing `at` lies on (the quadrant the mouse chooses). */
export function sketchAngleSigns(a: SketchEdge, b: SketchEdge, at: Point2D): [1 | -1, 1 | -1] | null {
  const ua = unitVec(a.p, a.q);
  const ub = unitVec(b.p, b.q);
  if (!ua || !ub) return null;
  const cr = ua.x * ub.y - ua.y * ub.x;
  if (Math.abs(cr) <= 1e-6) return null;
  const t = ((b.p.x - a.p.x) * ub.y - (b.p.y - a.p.y) * ub.x) / cr;
  const vertex = { x: a.p.x + ua.x * t, y: a.p.y + ua.y * t };
  const d = { x: at.x - vertex.x, y: at.y - vertex.y };
  // d = alpha * ua + beta * ub
  const alpha = (d.x * ub.y - d.y * ub.x) / cr;
  const beta = (ua.x * d.y - ua.y * d.x) / cr;
  return [alpha >= 0 ? 1 : -1, beta >= 0 ? 1 : -1];
}

export function sketchAngleGeometry(a: SketchEdge, b: SketchEdge, signs: [1 | -1, 1 | -1]): SketchAngleGeometry | null {
  const ua = unitVec(a.p, a.q);
  const ub = unitVec(b.p, b.q);
  if (!ua || !ub) return null;
  const cr = ua.x * ub.y - ua.y * ub.x;
  if (Math.abs(cr) <= 1e-6) return null;
  const t = ((b.p.x - a.p.x) * ub.y - (b.p.y - a.p.y) * ub.x) / cr;
  const vertex = { x: a.p.x + ua.x * t, y: a.p.y + ua.y * t };
  const ray1 = { x: ua.x * signs[0], y: ua.y * signs[0] };
  const ray2 = { x: ub.x * signs[1], y: ub.y * signs[1] };
  const cos = Math.max(-1, Math.min(1, ray1.x * ray2.x + ray1.y * ray2.y));
  return { vertex, ray1, ray2, value: (Math.acos(cos) * 180) / Math.PI };
}

/**
 * How the existing directed `angle` rule (angle of edge b minus angle of edge a, see `directedConstraintAngle`) reads
 * the shown sector: direction +1 when the sector turns counter-clockwise from ray 1 to ray 2, offset 180 when exactly
 * one ray points against its edge.
 */
export function sketchAngleReference(g: SketchAngleGeometry, signs: [1 | -1, 1 | -1]): NonNullable<ParametricConstraint['angleReference']> {
  const ccw = g.ray1.x * g.ray2.y - g.ray1.y * g.ray2.x > 0;
  return { direction: ccw ? 1 : -1, offset: signs[0] !== signs[1] ? 180 : 0 };
}

const edgeRef = (edge: SketchEdge): DimensionAssocRef =>
  edge.polyline ? { entityId: edge.entityId, pointRole: 'edge', vertexIndex: edge.i } : { entityId: edge.entityId, pointRole: 'edge' };

// ---------------------------------------------------------------------------------------------------------------
// Targets: what is measured, its dimension and its rule
// ---------------------------------------------------------------------------------------------------------------

export function sketchPoint(e: CadEntity, index: number): SketchPoint | null {
  const entityId = e.id;
  if (e.type === 'line' && (index === 0 || index === 1)) {
    const pointRole = index === 0 ? 'p1' : 'p2';
    return { entityId, index, p: e[pointRole], ref: { entityId, pointRole } };
  }
  if ((e.type === 'circle' || e.type === 'arc') && index === 2) {
    return { entityId, index, p: e.center, ref: { entityId, pointRole: 'center' } };
  }
  const p = e.type === 'point' && index === 0 ? e.position : e.type === 'polyline' ? e.vertices[index] : null;
  return p ? { entityId, index, p, ref: { entityId, pointRole: 'vertex', vertexIndex: index } } : null;
}

function pointOfRef(doc: CadDocument, ref?: DimensionAssocRef) {
  const e = ref && doc.entities.find(x => x.id === ref.entityId);
  if (!e || !ref) return null;
  const index = ref.pointRole === 'p1' ? 0 : ref.pointRole === 'p2' ? 1 : ref.pointRole === 'center' ? 2 : ref.vertexIndex;
  const point = index == null ? null : sketchPoint(e, index);
  return point?.ref.pointRole === ref.pointRole ? point : null;
}

export function sketchPairGeometry(t: SketchPair) {
  if (t.type === 'gap') return parallelWitnesses(t.a, t.b);
  const p1 = t.a.p, p2 = t.b.p;
  const distance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  return Number.isFinite(distance) && distance > EDGE_MIN_LENGTH ? { p1, p2, distance } : null;
}

export function sketchTargetKind(t: SketchTarget): SketchDimKind {
  if (t.type === 'points' || t.type === 'gap') return 'distance';
  if (t.type === 'edge') return sketchDimConstraintKind(t.orient);
  if (t.type === 'round') return t.radial;
  return 'angle';
}

export function refreshSketchTarget(doc: CadDocument, t: SketchTarget): SketchTarget | null {
  if (t.type === 'edge') {
    const edge = refreshSketchEdge(doc, t.edge);
    return edge ? { ...t, edge } : null;
  }
  if (t.type === 'round') {
    const round = refreshSketchRound(doc, t.round);
    return round ? { ...t, round } : null;
  }
  if (t.type === 'points') {
    const a = pointOfRef(doc, t.a.ref), b = pointOfRef(doc, t.b.ref);
    return a && b && sketchPairGeometry({ type: 'points', a, b }) ? { ...t, a, b } : null;
  }
  if (t.type === 'gap') {
    const a = edgeFromAngleRef(doc, edgeRef(t.a)), b = edgeFromAngleRef(doc, edgeRef(t.b));
    return a && b && parallelWitnesses(a, b) ? { ...t, a, b } : null;
  }
  const a = refreshSketchEdge(doc, t.a);
  const b = refreshSketchEdge(doc, t.b);
  return a && b ? { ...t, a, b } : null;
}

/** The current value of what `t` measures (length, radius, diameter or angle in degrees). */
export function measureSketchTarget(t: SketchTarget): number {
  if (t.type === 'edge') return measureSketchEdge(t.edge, t.orient);
  if (t.type === 'round') return t.radial === 'diameter' ? t.round.radius * 2 : t.round.radius;
  if (t.type === 'points' || t.type === 'gap') return sketchPairGeometry(t)?.distance ?? 0;
  return sketchAngleGeometry(t.a, t.b, t.signs)?.value ?? 0;
}

/** A point of the measured geometry the value box opens away from (edge middle, centre, angle vertex). */
export function sketchTargetAwayPoint(t: SketchTarget): Point2D {
  if (t.type === 'edge') return { x: (t.edge.p.x + t.edge.q.x) / 2, y: (t.edge.p.y + t.edge.q.y) / 2 };
  if (t.type === 'round') return t.round.center;
  if (t.type === 'points' || t.type === 'gap') return t.a.p;
  return sketchAngleGeometry(t.a, t.b, t.signs)?.vertex ?? t.a.p;
}

function edgeRefs(edge: SketchEdge): Pick<DimensionEntity, 'assocRef1' | 'assocRef2'> {
  return edge.polyline
    ? {
        assocRef1: { entityId: edge.entityId, pointRole: 'vertex', vertexIndex: edge.i },
        assocRef2: { entityId: edge.entityId, pointRole: 'vertex', vertexIndex: edge.j },
      }
    : {
        assocRef1: { entityId: edge.entityId, pointRole: 'p1' },
        assocRef2: { entityId: edge.entityId, pointRole: 'p2' },
      };
}

function dimBase(doc: CadDocument, id: string): Omit<DimensionEntity, 'dimType' | 'p1' | 'p2' | 'textPos'> {
  return {
    ...(makeBaseProps(doc) as Omit<DimensionEntity, 'type'>),
    id,
    layer: annotationLayerFor(doc, 'dim'),
    type: 'dimension',
    ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
  };
}

/** The associative dimension that shows a sketch dimension on `edge`, its dimension line through `placePt`. */
export function buildSketchDimension(
  doc: CadDocument,
  edge: SketchEdge,
  orient: SketchDimOrientation,
  placePt: Point2D,
  id: string = createId(),
): DimensionEntity {
  return {
    ...dimBase(doc, id),
    dimType: orient === 'aligned' ? 'aligned' : 'linear',
    p1: { x: edge.p.x, y: edge.p.y },
    p2: { x: edge.q.x, y: edge.q.y },
    textPos: { x: placePt.x, y: placePt.y },
    linearDir: orient === 'aligned' ? 'auto' : orient,
    ...edgeRefs(edge),
  };
}

/** The dimension of any sketch target; its text / dimension line sits at `placePt`. */
export function buildSketchTargetDimension(
  doc: CadDocument,
  t: SketchTarget,
  placePt: Point2D,
  id: string = createId(),
): DimensionEntity | null {
  if (t.type === 'edge') return buildSketchDimension(doc, t.edge, t.orient, placePt, id);
  if (t.type === 'round') {
    const { center, radius, entityId, i } = t.round;
    const dx = placePt.x - center.x;
    const dy = placePt.y - center.y;
    const angle = Math.hypot(dx, dy) > EDGE_MIN_LENGTH ? Math.atan2(dy, dx) : 0;
    return {
      ...dimBase(doc, id),
      dimType: t.radial,
      p1: { x: center.x, y: center.y },
      p2: { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) },
      textPos: { x: placePt.x, y: placePt.y },
      assocRef1: i === undefined ? { entityId, pointRole: 'center' } : { entityId, pointRole: 'center', vertexIndex: i },
      assocRef2: i === undefined ? { entityId, pointRole: 'rim', angle } : { entityId, pointRole: 'rim', vertexIndex: i, angle },
    };
  }
  if (t.type === 'points' || t.type === 'gap') {
    const pair = sketchPairGeometry(t);
    if (!pair) return null;
    return {
      ...dimBase(doc, id), dimType: 'aligned', p1: { ...pair.p1 }, p2: { ...pair.p2 }, textPos: { ...placePt },
      ...(t.type === 'points' ? { sketchPoints: true, assocRef1: t.a.ref, assocRef2: t.b.ref }
        : { assocRef1: edgeRef(t.a), assocRef2: edgeRef(t.b) }),
    };
  }
  const g = sketchAngleGeometry(t.a, t.b, t.signs);
  if (!g) return null;
  const r = Math.max(Math.hypot(placePt.x - g.vertex.x, placePt.y - g.vertex.y), 1e-6);
  return {
    ...dimBase(doc, id),
    dimType: 'angular',
    p1: { x: g.vertex.x, y: g.vertex.y },
    p2: { x: g.vertex.x + g.ray1.x * r, y: g.vertex.y + g.ray1.y * r },
    p3: { x: g.vertex.x + g.ray2.x * r, y: g.vertex.y + g.ray2.y * r },
    textPos: { x: placePt.x, y: placePt.y },
    assocRef2: edgeRef(t.a),
    assocRef3: edgeRef(t.b),
  };
}

/** The driving rule behind a sketch dimension. */
export function buildSketchConstraint(
  edge: SketchEdge,
  orient: SketchDimOrientation,
  expression: string,
  dimensionId: string,
  id: string = createId('con'),
): ParametricConstraint {
  const num = Number(expression);
  return {
    id,
    category: 'dimensional',
    kind: sketchDimConstraintKind(orient),
    entityIds: [edge.entityId],
    ...(edge.polyline ? { pointIndices: [edge.i, edge.j] } : {}),
    expression,
    ...(Number.isFinite(num) ? { targetValue: num } : {}),
    dimensionId,
  };
}

/** The driving rule of any sketch target (the existing radius / diameter / angle rules, linked by `dimensionId`). */
export function buildSketchTargetConstraint(
  t: SketchTarget,
  expression: string,
  dimensionId: string,
  id: string = createId('con'),
): ParametricConstraint | null {
  if (t.type === 'edge') return buildSketchConstraint(t.edge, t.orient, expression, dimensionId, id);
  const num = Number(expression);
  const value = Number.isFinite(num) ? { targetValue: num } : {};
  if (t.type === 'points' || t.type === 'gap') {
    const same = t.type === 'points' && t.a.entityId === t.b.entityId;
    return {
      id, category: 'dimensional', kind: 'distance', expression, ...value, dimensionId,
      entityIds: same ? [t.a.entityId] : [t.a.entityId, t.b.entityId],
      ...(t.type === 'gap' ? { parallelDistance: true, pointIndices: [t.a.i, t.b.i] }
        : { pointIndices: [t.a.index, t.b.index] }),
    };
  }
  if (t.type === 'round') {
    const { entityId, i, j } = t.round;
    return {
      id,
      category: 'dimensional',
      kind: t.radial,
      entityIds: [entityId],
      ...(i !== undefined && j !== undefined ? { pointIndices: [i, j] } : {}),
      expression,
      ...value,
      dimensionId,
    };
  }
  const g = sketchAngleGeometry(t.a, t.b, t.signs);
  if (!g) return null;
  return {
    id,
    category: 'dimensional',
    kind: 'angle',
    entityIds: [t.a.entityId, t.b.entityId],
    pointIndices: [t.a.polyline ? t.a.i : 0, t.b.polyline ? t.b.i : 0],
    expression,
    ...value,
    angleReference: sketchAngleReference(g, t.signs),
    dimensionId,
  };
}

/** Where the dimension text sits, used to anchor the inline value box. */
export function sketchDimensionTextPoint(dim: DimensionEntity): Point2D {
  if (dim.dimType === 'radius' || dim.dimType === 'diameter') return { x: dim.textPos.x, y: dim.textPos.y };
  if (dim.dimType === 'angular' && dim.p3) {
    const u1 = unitVec(dim.p1, dim.p2);
    const u2 = unitVec(dim.p1, dim.p3);
    const r = Math.hypot(dim.textPos.x - dim.p1.x, dim.textPos.y - dim.p1.y);
    if (!u1 || !u2 || r <= EDGE_MIN_LENGTH) return { x: dim.textPos.x, y: dim.textPos.y };
    const mid = unitVec({ x: 0, y: 0 }, { x: u1.x + u2.x, y: u1.y + u2.y }) ?? u1;
    return { x: dim.p1.x + mid.x * r, y: dim.p1.y + mid.y * r };
  }
  const mx = (dim.p1.x + dim.p2.x) / 2;
  const my = (dim.p1.y + dim.p2.y) / 2;
  if (dim.dimType === 'linear') {
    if (dim.linearDir === 'horizontal') return { x: mx, y: dim.textPos.y };
    if (dim.linearDir === 'vertical') return { x: dim.textPos.x, y: my };
  }
  const dx = dim.p2.x - dim.p1.x;
  const dy = dim.p2.y - dim.p1.y;
  const l = Math.hypot(dx, dy);
  if (l <= EDGE_MIN_LENGTH) return { x: dim.textPos.x, y: dim.textPos.y };
  const nx = -dy / l;
  const ny = dx / l;
  const off = (dim.textPos.x - dim.p1.x) * nx + (dim.textPos.y - dim.p1.y) * ny;
  return { x: mx + nx * off, y: my + ny * off };
}

/** The edge and orientation a dimension measures, when it is attached to one straight line / polyline edge. */
export function sketchEdgeFromDimension(
  doc: CadDocument,
  dim: DimensionEntity,
): { edge: SketchEdge; orient: SketchDimOrientation } | null {
  if (dim.dimType !== 'aligned' && dim.dimType !== 'linear') return null;
  const orient: SketchDimOrientation | null =
    dim.dimType === 'aligned' ? 'aligned' : dim.linearDir === 'horizontal' || dim.linearDir === 'vertical' ? dim.linearDir : null;
  const r1 = dim.assocRef1;
  const r2 = dim.assocRef2;
  if (!orient || !r1 || !r2 || r1.entityId !== r2.entityId) return null;
  const e = doc.entities.find((x) => x.id === r1.entityId);
  if (!e) return null;
  if (e.type === 'line') {
    if (r1.pointRole === 'p1' && r2.pointRole === 'p2') return { edge: { entityId: e.id, i: 0, j: 1, p: e.p1, q: e.p2, polyline: false }, orient };
    if (r1.pointRole === 'p2' && r2.pointRole === 'p1') return { edge: { entityId: e.id, i: 1, j: 0, p: e.p2, q: e.p1, polyline: false }, orient };
    return null;
  }
  if (e.type === 'polyline' && r1.pointRole === 'vertex' && r2.pointRole === 'vertex') {
    const n = e.vertices.length;
    const i = r1.vertexIndex ?? -1;
    const j = r2.vertexIndex ?? -1;
    if (i < 0 || j < 0 || i >= n || j >= n) return null;
    const forward = j === i + 1 || (e.closed && i === n - 1 && j === 0);
    const backward = i === j + 1 || (e.closed && j === n - 1 && i === 0);
    if (!forward && !backward) return null;
    const segStart = forward ? i : j;
    if (Math.abs(e.vertices[segStart].bulge ?? 0) > 1e-7) return null;
    return { edge: { entityId: e.id, i, j, p: e.vertices[i], q: e.vertices[j], polyline: true }, orient };
  }
  return null;
}

function edgeFromAngleRef(doc: CadDocument, ref: DimensionAssocRef | undefined): SketchEdge | null {
  const source = ref && doc.entities.find((x) => x.id === ref.entityId);
  const seg = edgeOfRef(source, ref);
  if (!seg || !source || !ref) return null;
  if (source.type === 'line') return { entityId: source.id, i: 0, j: 1, p: seg.p, q: seg.q, polyline: false };
  const i = polylineSegmentStart(source, ref.vertexIndex);
  if (source.type !== 'polyline' || i < 0) return null;
  return { entityId: source.id, i, j: polylineSegmentEnd(source, i), p: seg.p, q: seg.q, polyline: true };
}

/**
 * What a dimension measures as a sketch target: a length on one straight edge, a radius / diameter on one circle, arc
 * or curved polyline segment, or a sketch angle between two edges. Null for any other dimension.
 */
export function sketchTargetFromDimension(doc: CadDocument, dim: DimensionEntity): SketchTarget | null {
  if (dim.dimType === 'aligned' && dim.sketchPoints) {
    const a = pointOfRef(doc, dim.assocRef1), b = pointOfRef(doc, dim.assocRef2);
    return a && b ? { type: 'points', a, b } : null;
  }
  if (dim.dimType === 'aligned' && dim.assocRef1?.pointRole === 'edge' && dim.assocRef2?.pointRole === 'edge') {
    const a = edgeFromAngleRef(doc, dim.assocRef1), b = edgeFromAngleRef(doc, dim.assocRef2);
    return a && b && parallelWitnesses(a, b) ? { type: 'gap', a, b } : null;
  }
  const edge = sketchEdgeFromDimension(doc, dim);
  if (edge) return { type: 'edge', edge: edge.edge, orient: edge.orient };
  if (dim.dimType === 'radius' || dim.dimType === 'diameter') {
    const r1 = dim.assocRef1;
    if (r1?.pointRole !== 'center') return null;
    const e = doc.entities.find((x) => x.id === r1.entityId);
    if (!e) return null;
    const round = r1.vertexIndex === undefined ? (isRoundable(e) ? sketchRoundOf(e) : null) : polylineRound(e, r1.vertexIndex);
    return round ? { type: 'round', round, radial: dim.dimType } : null;
  }
  if (isSketchAngleDimension(dim) && dim.p3) {
    const a = edgeFromAngleRef(doc, dim.assocRef2);
    const b = edgeFromAngleRef(doc, dim.assocRef3);
    if (!a || !b || !sketchEdgesMakeAngle(a, b)) return null;
    const ua = unitVec(a.p, a.q)!;
    const ub = unitVec(b.p, b.q)!;
    const s1 = ua.x * (dim.p2.x - dim.p1.x) + ua.y * (dim.p2.y - dim.p1.y) >= 0 ? 1 : -1;
    const s2 = ub.x * (dim.p3.x - dim.p1.x) + ub.y * (dim.p3.y - dim.p1.y) >= 0 ? 1 : -1;
    return { type: 'angle', a, b, signs: [s1, s2] };
  }
  return null;
}

/** dimension id -> driving constraint, for every sketch dimension that drives geometry. */
export function sketchDimensionLinks(doc: CadDocument): Map<string, ParametricConstraint> {
  const out = new Map<string, ParametricConstraint>();
  for (const c of doc.constraints ?? []) if (c.dimensionId) out.set(c.dimensionId, c);
  return out;
}

export function isDrivenDimension(dim: DimensionEntity): boolean {
  return dim.textOverride === DRIVEN_DIMENSION_TEXT;
}

export type SketchDimApplyStatus = 'driving' | 'driven' | 'failed';

export interface SketchDimApplyResult {
  doc: CadDocument;
  status: SketchDimApplyStatus;
  /** Plain-language reason (driven fallback or failure) with what the user can do; for driving, a note on what else changed. */
  message?: string;
  /** Existing rules whose removal would let the value apply (best first). */
  removableIds?: string[];
  /** The failure is a conflict with the existing rules (not a typing error): "Add as driven" is a way out. */
  conflict?: boolean;
  /** The value the expression evaluated to. */
  value?: number;
}

/**
 * A plain number typed with a decimal comma ("12,5"), or plain arithmetic ("(25,4 + 12,7) / 2"), becomes the number
 * itself (same reading as the command line, `parseNumberExpr`). Variables and formulas stay as typed.
 */
export function normalizeSketchExpression(expression: string): string {
  const expr = expression.trim();
  if (!expr || Number.isFinite(Number(expr))) return expr;
  const plain = parseNumberExpr(expr);
  return plain !== null && expr.includes(',') ? exactValueText(plain) : expr;
}

function valueRangeError(kind: SketchDimKind, value: number, lang?: AppLanguage): string | null {
  if (kind === 'angle') return value > 0 && value < 180 ? null : paramMsg('sdAngleRange', undefined, lang);
  if (value > 0) return null;
  return paramMsg(kind === 'radius' ? 'sdRadiusPositive' : kind === 'diameter' ? 'sdDiameterPositive' : 'sdPositive', undefined, lang);
}

/** Evaluate a typed value / variable / formula, with the messages the command line and the value box show. */
export function evaluateSketchValue(
  doc: CadDocument,
  expression: string,
  lang?: AppLanguage,
  kind: SketchDimKind = 'distance',
): { value: number } | { error: string } {
  const expr = normalizeSketchExpression(expression);
  if (!expr) return { error: paramMsg('sdEnterValue', undefined, lang) };
  const values = resolveParameters(doc.parameters ?? []).values;
  const num = Number(expr);
  const value = Number.isFinite(num) ? num : evalParamExpr(expr, values);
  if (value === null || !Number.isFinite(value)) {
    const names = Object.keys(values);
    const known = names.length > 0 ? paramMsg('knownVars', { list: names.join(', ') }, lang) : '';
    return { error: paramMsg('badFormula', { expr, known }, lang) };
  }
  const range = valueRangeError(kind, value, lang);
  return range ? { error: range } : { value };
}

/**
 * The edge of `c` with its second end rotated by `angle` about its first end, or null. An exactly horizontal edge with a
 * fixed length has a zero gradient for a horizontal distance (and a vertical edge for a vertical one), so the solver can
 * stall there although a tilted solution exists; a small tilt gives it a direction.
 */
function tiltEdge(doc: CadDocument, c: ParametricConstraint, angle: number): CadDocument | null {
  const id = c.entityIds[0];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const turn = (o: Point2D, q: Point2D): Point2D => ({
    x: o.x + (q.x - o.x) * cos - (q.y - o.y) * sin,
    y: o.y + (q.x - o.x) * sin + (q.y - o.y) * cos,
  });
  let changed = false;
  const entities = doc.entities.map((e) => {
    if (e.id !== id) return e;
    if (e.type === 'line') {
      changed = true;
      return { ...e, p2: turn(e.p1, e.p2) };
    }
    if (e.type === 'polyline' && c.pointIndices && e.vertices[c.pointIndices[0]] && e.vertices[c.pointIndices[1]]) {
      const [i, j] = c.pointIndices;
      changed = true;
      return { ...e, vertices: e.vertices.map((v, k) => (k === j ? { ...v, ...turn(e.vertices[i], v) } : v)) };
    }
    return e;
  });
  return changed ? { ...doc, entities } : null;
}

const TILT = (2 * Math.PI) / 180;

/**
 * A sketch dimension and its geometry are one object for the user: dragging the dimension's end grip (`p1`/`p2`)
 * drags the line end or polyline corner it measures. Returns that geometry grip, or undefined for any other
 * dimension or grip (the ordinary dimension grip edit then applies).
 */
export function sketchDimensionGripTarget(doc: CadDocument, entityId: string, gripId: string): { entityId: string; gripId: string } | undefined {
  if (gripId !== 'p1' && gripId !== 'p2') return undefined;
  if (!(doc.constraints ?? []).some((c) => c.dimensionId === entityId)) return undefined;
  const dim = doc.entities.find((x) => x.id === entityId);
  if (dim?.type !== 'dimension') return undefined;
  const ref = gripId === 'p1' ? dim.assocRef1 : dim.assocRef2;
  const target = ref && doc.entities.find((x) => x.id === ref.entityId);
  if (!ref || !target) return undefined;
  if (target.type === 'line' && (ref.pointRole === 'p1' || ref.pointRole === 'p2')) return { entityId: target.id, gripId: ref.pointRole };
  if (target.type === 'polyline' && ref.pointRole === 'vertex' && ref.vertexIndex !== undefined
    && ref.vertexIndex >= 0 && ref.vertexIndex < target.vertices.length) return { entityId: target.id, gripId: `v${ref.vertexIndex}` };
  return undefined;
}

/**
 * Grip drag on an object held by sketch dimensions: keep the dragged end point where the user put it, so the other
 * points move as the dimensions require (Inventor-like; a fully dimensioned line slides with the mouse). Only applies
 * to objects with a sketch-dimension rule (`dimensionId`), so drawings without sketch dimensions solve as before.
 */
export function sketchGripAnchor(doc: CadDocument, entityId: string, gripId: string): MinimalChangeAnchors | undefined {
  if (!(doc.constraints ?? []).some((c) => c.dimensionId && c.entityIds.includes(entityId))) return undefined;
  const e = doc.entities.find((x) => x.id === entityId);
  if (!e) return undefined;
  let index = -1;
  if (e.type === 'line') index = gripId === 'p1' ? 0 : gripId === 'p2' ? 1 : -1;
  else if (e.type === 'polyline' && /^v\d+$/.test(gripId)) index = Number(gripId.slice(1));
  return index >= 0 ? { entityIds: [], points: [{ entityId, index }] } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Conflicts: name the rule in the way in plain words and show it on the drawing
// ---------------------------------------------------------------------------------------------------------------

/** "the dimension "Length = 60"" for a sketch dimension, "the rule "Horizontal" (line)" for any other rule. */
export function describeSketchBlocker(c: ParametricConstraint, doc: CadDocument, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const what = `${constraintKindName(c.kind, l)}${constraintValueText(c, doc)}`;
  if (c.dimensionId && doc.entities.some((e) => e.id === c.dimensionId)) return paramMsg('sdBlockerDim', { what }, l);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const nouns = [...new Set(c.entityIds)].map((id) => entityTypeName(byId.get(id)?.type ?? 'line', l));
  return paramMsg('sdBlockerRule', { what, obj: nouns.join(' + ') }, l);
}

export type SketchConflictContext = 'place' | 'edit' | 'driven';

/** The plain-language conflict message for the rules `removableIds`, or null when none was found. */
export function sketchConflictMessage(
  doc: CadDocument,
  removableIds: readonly string[] | undefined,
  context: SketchConflictContext,
  lang?: AppLanguage,
): string | null {
  const byId = new Map((doc.constraints ?? []).map((c) => [c.id, c]));
  const names = (removableIds ?? []).slice(0, 2).flatMap((id) => {
    const c = byId.get(id);
    return c ? [describeSketchBlocker(c, doc, lang)] : [];
  });
  if (!names.length) return null;
  const key = context === 'edit' ? 'sdConflictEdit' : context === 'driven' ? 'sdConflictDriven' : 'sdConflict';
  const list = names.length > 1 ? paramMsg('sdListOr', { a: names[0], b: names[1] }, lang) : names[0];
  return paramMsg(key, { list }, lang);
}

export interface SketchHighlightBand {
  p1: Point2D;
  p2: Point2D;
  color: string;
  dashed: boolean;
}

/** Red outline color for the rule in the way (same red as conflict badges). */
export const SKETCH_CONFLICT_COLOR = '#ef4444';

function arcBands(out: SketchHighlightBand[], center: Point2D, radius: number, start: number, sweep: number): void {
  const steps = Math.max(8, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * 48));
  let prev = { x: center.x + radius * Math.cos(start), y: center.y + radius * Math.sin(start) };
  for (let k = 1; k <= steps; k++) {
    const a = start + (sweep * k) / steps;
    const next = { x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) };
    out.push({ p1: prev, p2: next, color: SKETCH_CONFLICT_COLOR, dashed: false });
    prev = next;
  }
}

const ccwSweep = (a: number, b: number) => {
  let s = (b - a) % (2 * Math.PI);
  if (s < 0) s += 2 * Math.PI;
  return s;
};

function entityBands(out: SketchHighlightBand[], e: CadEntity, pointIndices?: readonly number[]): void {
  const band = (p1: Point2D, p2: Point2D) => out.push({ p1, p2, color: SKETCH_CONFLICT_COLOR, dashed: false });
  if (e.type === 'line') band(e.p1, e.p2);
  else if (e.type === 'circle') arcBands(out, e.center, e.radius, 0, 2 * Math.PI);
  else if (e.type === 'arc') arcBands(out, e.center, e.radius, e.startAngle, ccwSweep(e.startAngle, e.endAngle));
  else if (e.type === 'polyline') {
    const n = e.vertices.length;
    const only = pointIndices?.length ? polylineSegmentStart(e, pointIndices[0], pointIndices[1]) : -1;
    const segments = e.closed ? n : n - 1;
    for (let k = 0; k < segments; k++) {
      if (only >= 0 && k !== only) continue;
      const p = e.vertices[k];
      const q = e.vertices[(k + 1) % n];
      const arc = Math.abs(p.bulge ?? 0) > 1e-7 ? bulgeToArc(p, q, p.bulge!) : null;
      if (arc) {
        const sweep = arc.clockwise ? -ccwSweep(arc.endAngle, arc.startAngle) : ccwSweep(arc.startAngle, arc.endAngle);
        arcBands(out, arc.center, arc.radius, arc.startAngle, sweep);
      } else band(p, q);
    }
  }
}

/** Outline of a circle, arc or curved polyline segment in `color` (hover highlight of SKETCHDIM). */
export function sketchRoundBands(doc: CadDocument, round: SketchRound, color: string): SketchHighlightBand[] {
  const e = doc.entities.find((x) => x.id === round.entityId);
  if (!e) return [];
  const out: SketchHighlightBand[] = [];
  entityBands(out, e, round.i !== undefined && round.j !== undefined ? [round.i, round.j] : undefined);
  return out.map((b) => ({ ...b, color }));
}

function dimensionBands(out: SketchHighlightBand[], dim: DimensionEntity, doc: CadDocument): void {
  const g = computeDimensionGeometry(dim, doc);
  const band = (p1?: Point2D, p2?: Point2D) => {
    if (p1 && p2) out.push({ p1, p2, color: SKETCH_CONFLICT_COLOR, dashed: false });
  };
  if (g.arc) arcBands(out, g.arc.center, g.arc.radius, g.arc.startAngle, ccwSweep(g.arc.startAngle, g.arc.endAngle));
  else band(g.dimLineStart, g.dimLineEnd);
  band(g.ext1Start, g.ext1End);
  band(g.ext2Start, g.ext2End);
  for (const arc of g.arcExtensions ?? []) arcBands(out, arc.center, arc.radius, arc.startAngle, ccwSweep(arc.startAngle, arc.endAngle));
  // A frame around the value, so the dimension in the way stands out even where its lines are short.
  const ds = resolveDimStyle(dim, doc);
  const h = ds.textHeight * (dim.dimScale ?? ds.scale ?? 1);
  // The value's capitals stand 0.35…1.35 × height above the dimension line.
  const hw = Math.max(h, g.label.length * h * TEXT_CHAR_WIDTH * 0.5) + h * 0.3;
  const hh = h * 1.1;
  const c = Math.cos(g.textAngle);
  const s = Math.sin(g.textAngle);
  const corner = (x: number, y: number) => ({ x: g.textPoint.x + x * c - y * s, y: g.textPoint.y + x * s + y * c });
  const box = [corner(-hw, -hh * 0.4), corner(hw, -hh * 0.4), corner(hw, hh * 1.4), corner(-hw, hh * 1.4)];
  for (let k = 0; k < 4; k++) band(box[k], box[(k + 1) % 4]);
}

/**
 * Red outlines on the drawing for the rules in the way: the dimension of a sketch dimension, otherwise the objects of
 * the rule (only the named polyline segment when the rule has one). Cheap enough to build on each preview.
 */
export function sketchConflictBands(doc: CadDocument, ids: readonly string[] | undefined): SketchHighlightBand[] {
  const out: SketchHighlightBand[] = [];
  if (!ids?.length) return out;
  const byId = new Map((doc.constraints ?? []).map((c) => [c.id, c]));
  for (const id of ids.slice(0, 2)) {
    const c = byId.get(id);
    if (!c) continue;
    const dim = c.dimensionId ? doc.entities.find((e) => e.id === c.dimensionId) : undefined;
    if (dim?.type === 'dimension') {
      dimensionBands(out, dim, doc);
      continue;
    }
    for (const eid of new Set(c.entityIds)) {
      const e = doc.entities.find((x) => x.id === eid);
      if (e) entityBands(out, e, c.entityIds.length === 1 ? c.pointIndices : undefined);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Solving
// ---------------------------------------------------------------------------------------------------------------

type RuleSolve =
  | { doc: CadDocument; ok: true; stretched: boolean }
  | { ok: false; redundant: boolean; reason: RuleCornerFailure; message: string; removableIds?: string[] };

/** Why a rule could not apply while keeping corners together. */
export type RuleCornerFailure = 'redundant' | 'corner' | 'tooBig' | 'failed';

/**
 * Whose words the corner messages use: a sketch dimension can stay driven (in parentheses), a plain dimensional rule
 * (DC commands, badge edit, variables) cannot, so its message ends with what the user can do instead.
 */
export type CornerMessageFlavor = 'sketch' | 'rule';

const cornerMessage = (why: 'corner' | 'tooBig', flavor: CornerMessageFlavor, lang?: AppLanguage) =>
  paramMsg(flavor === 'sketch' ? (why === 'corner' ? 'sdCornerOpens' : 'sdFilletTooBig') : why === 'corner' ? 'dcCornerOpens' : 'dcFilletTooBig', undefined, lang);

interface CornerSolve {
  doc: CadDocument;
  stretched: boolean;
}

/**
 * Add the driving rule `c` (its dimension already in `doc`) and solve only the touched sketch, keeping the first picked
 * point in place. A rule the other rules already determine is reported as `redundant` (nothing changes).
 */
function solveWithRule(doc: CadDocument, c: ParametricConstraint, lang?: AppLanguage, flavor: CornerMessageFlavor = 'sketch'): RuleSolve {
  const withCon: CadDocument = { ...doc, constraints: [...(doc.constraints ?? []), c] };
  const plan = planCornerSolve(withCon, c);
  const joined: CadDocument = plan.joins.length ? { ...withCon, constraints: [...withCon.constraints!, ...plan.joins] } : withCon;
  const dof = analyzeParametricDof(joined);
  if (dof.redundantConstraintIds.includes(c.id)) {
    return { ok: false, redundant: true, reason: 'redundant', message: paramMsg('sdAlreadyDetermined', undefined, lang) };
  }
  const solved = solveKeepingCorners(joined, c, plan, true);
  if (solved === 'corner' || solved === 'tooBig') {
    return { ok: false, redundant: false, reason: solved, message: cornerMessage(solved, flavor, lang) };
  }
  if (!solved) {
    const why = explainConstraintFailure(withCon, [c.id], lang);
    return { ok: false, redundant: false, reason: 'failed', message: why.message, removableIds: why.removableIds };
  }
  return { ok: true, ...solved };
}

/** A dimensional rule applied with the sketch-dimension corner plan, or why it could not apply (nothing changed). */
export type RuleKeepingCorners =
  | { ok: true; doc: CadDocument; /** Set when edges nobody dimensioned changed length (tell the user). */ note?: string }
  | { ok: false; reason: RuleCornerFailure; message: string; removableIds?: string[] };

const noteOf = (stretched: boolean, lang?: AppLanguage) => (stretched ? { note: paramMsg('sdOtherEdgesChanged', undefined, lang) } : {});

/**
 * Add the new dimensional rule `c` (DC commands) with the same corner plan and solve as a sketch dimension: ends that
 * meet keep meeting (they get Join points rules, which stay in the drawing), edges nobody dimensioned keep their
 * length and direction where they can, and a value that would pull a corner apart or a radius that does not fit
 * changes nothing. No new solver.
 */
export function addRuleKeepingCorners(doc: CadDocument, c: ParametricConstraint, lang?: AppLanguage): RuleKeepingCorners {
  const res = solveWithRule(doc, c, lang, c.dimensionId ? 'sketch' : 'rule');
  if (res.ok) return { ok: true, doc: res.doc, ...noteOf(res.stretched, lang) };
  return { ok: false, reason: res.reason, message: res.message, ...(res.removableIds ? { removableIds: res.removableIds } : {}) };
}

/**
 * Give the existing dimensional rule `constraintId` a new value (`patch`: expression / targetValue / parameterName; a
 * key set to undefined is cleared) and re-solve it with the corner plan (badge edit, Parameters, variables). An empty
 * patch re-solves the rule with its current value, e.g. after a variable changed in `doc.parameters`.
 */
export function updateRuleKeepingCorners(
  doc: CadDocument,
  constraintId: string,
  patch: Partial<Pick<ParametricConstraint, 'expression' | 'targetValue' | 'parameterName'>>,
  lang?: AppLanguage,
  /** Points that stay instead of the rule's first point (a variable change keeps the figure's origin). */
  anchors?: MinimalChangeAnchors,
): RuleKeepingCorners {
  const link = (doc.constraints ?? []).find((c) => c.id === constraintId);
  if (!link) return { ok: false, reason: 'failed', message: paramMsg('unstable', undefined, lang) };
  const updated: ParametricConstraint = { ...link, ...patch };
  const trial: CadDocument = { ...doc, constraints: (doc.constraints ?? []).map((c) => (c.id === link.id ? updated : c)) };
  const plan = planCornerSolve(trial, updated);
  const joined: CadDocument = plan.joins.length ? { ...trial, constraints: [...trial.constraints!, ...plan.joins] } : trial;
  const solved = solveKeepingCorners(joined, updated, plan, false, anchors ?? variableChangeAnchors(doc, [updated]));
  if (solved === 'corner' || solved === 'tooBig') {
    return { ok: false, reason: solved, message: cornerMessage(solved, link.dimensionId ? 'sketch' : 'rule', lang) };
  }
  if (solved) return { ok: true, doc: solved.doc, ...noteOf(solved.stretched, lang) };
  const explained = explainConstraintFailure(trial, [link.id], lang);
  return {
    ok: false,
    reason: 'failed',
    message: explained.message || paramMsg('unstable', undefined, lang),
    ...(explained.removableIds.length ? { removableIds: explained.removableIds } : {}),
  };
}

/**
 * Solve `doc` (which holds the driving rule `c` and the Join points rules of `plan`) so the ends that meet keep
 * meeting. First with the plan's tangent joins, edges kept on their lines and anchors, then with only the Join points
 * rules, then (a length on an exactly horizontal / vertical edge) slightly tilted. Returns the solved drawing (the
 * temporary rules removed; `stretched` when an edge the user did not dimension changed length), `'corner'` when
 * every solve that worked would pull a corner apart, `'tooBig'` when a fillet arc's new radius does not fit between
 * its lines, or null when no solve worked.
 */
function solveKeepingCorners(
  doc: CadDocument,
  c: ParametricConstraint,
  plan: CornerSolvePlan,
  tilt: boolean,
  anchors?: MinimalChangeAnchors,
): CornerSolve | 'corner' | 'tooBig' | null {
  if (plan.tooBig) return 'tooBig';
  const constraints = doc.constraints ?? [];
  const attempts: Array<{ d: CadDocument; anchors: MinimalChangeAnchors }> = [];
  const defaults = (d: CadDocument) => anchors ?? anchorsForConstraints([c], d.entities);
  const sketchAnchors = (d: CadDocument): MinimalChangeAnchors => {
    const base = defaults(d);
    // An angle inside one polyline keeps both ends of its first (reference) edge, so the second edge turns about
    // the shared corner instead of the polyline swinging about one vertex.
    const e = d.entities.find((x) => x.id === c.entityIds[0]);
    if (c.kind === 'angle' && c.entityIds[0] === c.entityIds[1] && e?.type === 'polyline') {
      const i = polylineSegmentStart(e, c.pointIndices?.[0]);
      if (i >= 0) return { ...base, points: [{ entityId: e.id, index: i }, { entityId: e.id, index: polylineSegmentEnd(e, i) }] };
    }
    return base;
  };
  if (plan.temporary.length || plan.anchors || plan.seed) {
    const seed = plan.seed;
    const d: CadDocument = {
      ...doc,
      ...(seed ? { entities: doc.entities.map((e) => seed.get(e.id) ?? e) } : {}),
      constraints: [...constraints, ...plan.temporary],
    };
    attempts.push({ d, anchors: plan.anchors ?? sketchAnchors(d) });
  }
  attempts.push({ d: doc, anchors: sketchAnchors(doc) });
  const linear = c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist';
  if (tilt && linear && c.entityIds.length === 1) {
    for (const angle of [TILT, -TILT]) {
      const tilted = tiltEdge(doc, c, angle);
      if (tilted) attempts.push({ d: tilted, anchors: sketchAnchors(tilted) });
    }
  }
  let opened = false;
  for (const { d, anchors } of attempts) {
    // Edges the plan keeps in their direction (where the lengths allow it) apply to every attempt.
    const keep = plan.keepDirections ? { ...anchors, keepDirections: plan.keepDirections } : anchors;
    const solved = solveConstraintsSafe(d, { scopeEntityIds: plan.scope, minimalChange: keep });
    if (solved.rolledBack) continue;
    if (!cornersHold(doc, solved.doc)) {
      opened = true;
      continue;
    }
    const result = syncAssociativeDimensions({ ...solved.doc, constraints });
    if (c.kind === 'distance' && c.dimensionId) {
      const dim = result.entities.find(e => e.id === c.dimensionId);
      if (dim?.type === 'dimension' && (c.parallelDistance || dim.sketchPoints)) {
        const pair = sketchTargetFromDimension(result, dim);
        const value = evaluateSketchValue(result, c.expression ?? String(c.targetValue));
        if (!pair || 'error' in value) continue;
        const actual = measureSketchTarget(pair);
        const shown = Math.hypot(dim.p2.x - dim.p1.x, dim.p2.y - dim.p1.y);
        const tolerance = Math.max(1e-6, value.value * 1e-9);
        if (!(actual > EDGE_MIN_LENGTH && Math.abs(actual - value.value) <= tolerance && Math.abs(shown - actual) <= tolerance)) continue;
      }
    }
    return {
      doc: result,
      stretched: otherEdgesStretched(doc, solved.doc, plan.scope, plan.ownEdges),
    };
  }
  return opened ? 'corner' : null;
}

/** The note for a value that applied but had to change edges the user did not dimension. */
const stretchedNote = (s: CornerSolve, lang?: AppLanguage) => (s.stretched ? { message: paramMsg('sdOtherEdgesChanged', undefined, lang) } : {});

/** The rules that keep an already-determined value from changing (for the conflict message and highlight). */
function blockersOfRedundant(doc: CadDocument, c: ParametricConstraint, lang?: AppLanguage): string[] {
  const withCon: CadDocument = { ...doc, constraints: [...(doc.constraints ?? []), c] };
  return explainConstraintFailure(withCon, [c.id], lang).removableIds;
}

function conflictResult(
  doc: CadDocument,
  fallback: string,
  removableIds: string[] | undefined,
  context: SketchConflictContext,
  value: number,
  lang?: AppLanguage,
): SketchDimApplyResult {
  const named = sketchConflictMessage(doc, removableIds, context, lang);
  return {
    doc,
    status: 'failed',
    message: named ?? fallback,
    ...(removableIds?.length ? { removableIds } : {}),
    conflict: true,
    value,
  };
}

/**
 * Place a sketch dimension on any target and apply `expression` (a number, variable or formula; the measured value when
 * the user only accepted it). Returns the new document (one Undo step for the caller) or a failure with an explanation:
 *  - driving: the dimension drives the geometry and the geometry was solved;
 *  - driven: the value is already fixed by other rules and the typed value equals it — the dimension is added in
 *    parentheses as a reference;
 *  - failed: nothing changed (`message` says why and what to do; `removableIds` are the rules in the way).
 */
export function applySketchTarget(
  doc: CadDocument,
  target: SketchTarget,
  placePt: Point2D,
  expression: string,
  opts: { dimId?: string; constraintId?: string; asDriven?: boolean; lang?: AppLanguage } = {},
): SketchDimApplyResult {
  const lang = opts.lang;
  const live = refreshSketchTarget(doc, target);
  if ((target.type === 'gap' || target.type === 'points') &&
    doc.entities.some(e => (e.id === target.a.entityId || e.id === target.b.entityId) && isEntityLocked(e, doc))) {
    return { doc, status: 'failed', message: paramMsg('sdLocked', undefined, lang) };
  }
  if (!live) return { doc, status: 'failed', message: paramMsg('sdEdgeGone', undefined, lang) };
  const dim = buildSketchTargetDimension(doc, live, placePt, opts.dimId);
  if (!dim) return { doc, status: 'failed', message: paramMsg('sdParallel', undefined, lang) };
  const withDim: CadDocument = { ...doc, entities: [...doc.entities, dim] };
  const driven = (): CadDocument => ({
    ...doc,
    entities: [...doc.entities, { ...dim, textOverride: DRIVEN_DIMENSION_TEXT }],
  });
  if (opts.asDriven) return { doc: driven(), status: 'driven', message: paramMsg('sdAddedDriven', undefined, lang) };
  const kind = sketchTargetKind(live);
  const evaluated = evaluateSketchValue(doc, expression, lang, kind);
  if ('error' in evaluated) return { doc, status: 'failed', message: evaluated.error };
  const c = buildSketchTargetConstraint(live, normalizeSketchExpression(expression), dim.id, opts.constraintId);
  if (!c) return { doc, status: 'failed', message: paramMsg('sdParallel', undefined, lang) };
  const res = solveWithRule(withDim, c, lang);
  if (res.ok) return { doc: res.doc, status: 'driving', value: evaluated.value, ...stretchedNote(res, lang) };
  if (res.redundant) {
    const measured = measureSketchTarget(live);
    const tol = Math.max(1e-6, Math.abs(measured) * 1e-9);
    if (Math.abs(measured - evaluated.value) <= tol) {
      return { doc: driven(), status: 'driven', message: res.message, value: measured };
    }
    const blockers = blockersOfRedundant(withDim, c, lang);
    return conflictResult(doc, paramMsg('sdDeterminedCannotChange', undefined, lang), blockers, 'place', evaluated.value, lang);
  }
  return conflictResult(doc, res.message, res.removableIds, 'place', evaluated.value, lang);
}

/**
 * Place a sketch dimension on `edge` and apply `expression` (phase 1 entry point; see `applySketchTarget`).
 */
export function applySketchDimension(
  doc: CadDocument,
  edge: SketchEdge,
  orient: SketchDimOrientation,
  placePt: Point2D,
  expression: string,
  opts: { dimId?: string; constraintId?: string; asDriven?: boolean; lang?: AppLanguage } = {},
): SketchDimApplyResult {
  return applySketchTarget(doc, { type: 'edge', edge, orient }, placePt, expression, opts);
}

/**
 * Turn an existing dimension (a driven sketch dimension, or an ordinary associative dimension on one straight edge,
 * circle, arc or curved polyline segment, or a sketch angle) into a driving one with `expression`.
 */
export function makeDimensionDriving(
  doc: CadDocument,
  dimId: string,
  expression: string,
  lang?: AppLanguage,
): SketchDimApplyResult {
  const dim = doc.entities.find((e): e is DimensionEntity => e.id === dimId && e.type === 'dimension');
  const source = dim ? sketchTargetFromDimension(doc, dim) : null;
  if (!dim || !source) return { doc, status: 'failed', message: paramMsg('sdNotEdgeDim', undefined, lang) };
  const ids = source.type !== 'round' && source.type !== 'edge' ? [source.a.entityId, source.b.entityId] : [source.type === 'edge' ? source.edge.entityId : source.round.entityId];
  if (ids.some((id) => {
    const target = doc.entities.find((e) => e.id === id);
    return target && isEntityLocked(target, doc);
  })) return { doc, status: 'failed', message: paramMsg('sdLocked', undefined, lang) };
  const kind = sketchTargetKind(source);
  const evaluated = evaluateSketchValue(doc, expression, lang, kind);
  if ('error' in evaluated) return { doc, status: 'failed', message: evaluated.error };
  const wasDriven = isDrivenDimension(dim);
  const plainDim: DimensionEntity = { ...dim };
  if (wasDriven) delete plainDim.textOverride;
  const withDim: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === dimId ? plainDim : e)) };
  const c = buildSketchTargetConstraint(source, normalizeSketchExpression(expression), dimId);
  if (!c) return { doc, status: 'failed', message: paramMsg('sdParallel', undefined, lang) };
  const res = solveWithRule(withDim, c, lang);
  if (res.ok) return { doc: res.doc, status: 'driving', value: evaluated.value, ...stretchedNote(res, lang) };
  const context: SketchConflictContext = wasDriven ? 'driven' : 'place';
  if (res.redundant) {
    return conflictResult(doc, paramMsg('sdDeterminedCannotChange', undefined, lang), blockersOfRedundant(withDim, c, lang), context, evaluated.value, lang);
  }
  return conflictResult(doc, res.message, res.removableIds, context, evaluated.value, lang);
}

/**
 * Try a new value on a driving sketch dimension exactly as the badge / Parameters edit applies it (same scope and
 * anchors), without changing anything. A conflict comes back with the rules in the way, so the value box can name and
 * show them instead of opening the command-line fix.
 */
export function trySketchDimensionValue(
  doc: CadDocument,
  dimId: string,
  expression: string,
  lang?: AppLanguage,
): SketchDimApplyResult {
  const link = sketchDimensionConstraint(doc, dimId);
  if (!link) return makeDimensionDriving(doc, dimId, expression, lang);
  if (doc.entities.some(e => (e.id === dimId || link.entityIds.includes(e.id)) && isEntityLocked(e, doc))) {
    return { doc, status: 'failed', message: paramMsg('sdLocked', undefined, lang) };
  }
  const evaluated = evaluateSketchValue(doc, expression, lang, link.kind as SketchDimKind);
  if ('error' in evaluated) return { doc, status: 'failed', message: evaluated.error };
  const expr = normalizeSketchExpression(expression);
  const num = Number(expr);
  const res = updateRuleKeepingCorners(doc, link.id, { expression: expr, targetValue: Number.isFinite(num) ? num : undefined, parameterName: undefined }, lang);
  if (res.ok) return { doc: res.doc, status: 'driving', value: evaluated.value, ...(res.note ? { message: res.note } : {}) };
  return conflictResult(doc, res.message, res.removableIds, 'edit', evaluated.value, lang);
}

/**
 * Make a sketch dimension (or an ordinary one) a driven reference dimension in parentheses: its driving rule, if any,
 * is removed and nothing moves. One Undo step for the caller.
 */
export function makeDimensionDriven(doc: CadDocument, dimId: string): CadDocument {
  const dim = doc.entities.find((e) => e.id === dimId);
  if (dim?.type !== 'dimension') return doc;
  return {
    ...doc,
    entities: doc.entities.map((e) => (e.id === dimId ? { ...dim, textOverride: DRIVEN_DIMENSION_TEXT } : e)),
    constraints: (doc.constraints ?? []).filter((c) => c.dimensionId !== dimId),
  };
}

/** The constraint that a sketch dimension drives, if any. */
export function sketchDimensionConstraint(doc: CadDocument, dimId: string): ParametricConstraint | undefined {
  return (doc.constraints ?? []).find((c) => c.dimensionId === dimId);
}
