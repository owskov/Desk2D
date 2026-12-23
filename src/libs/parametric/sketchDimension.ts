/**
 * Sketch dimensions (SKETCHDIM, Preview): an Inventor-style driving dimension on a line or a straight polyline edge.
 *
 * A sketch dimension is ONE object for the user, stored as two linked parts that reuse existing machinery:
 *  - an ordinary associative DIMENSION entity (aligned, or linear horizontal / vertical) that shows the value, follows
 *    the geometry via `syncAssociativeDimensions` and is written to DWG/DXF like any other dimension;
 *  - a dimensional `ParametricConstraint` (distance / horizontalDist / verticalDist) whose `dimensionId` points at
 *    that dimension. The existing solver (`solveConstraintsSafe`) moves the geometry when the value changes.
 *
 * A dimension that cannot drive (the length is already fixed by other rules) is a DRIVEN (reference) dimension: a
 * plain associative dimension shown in parentheses with the AutoCAD `(<>)` text override, so it also reads as a
 * reference dimension after saving to DWG/DXF. No new solver is introduced here.
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, DimensionEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { createId, makeBaseProps, pickBestEntity } from '../core/entityOps';
import type { AppLanguage } from '../core/i18n';
import { syncAssociativeDimensions } from './associative';
import { explainConstraintFailure } from './constraintHelpers';
import { analyzeParametricDof, solveConstraintsSafe } from './dofAnalyzer';
import { evalParamExpr, resolveParameters } from './expressions';
import { closestPolylineEdgeIndices } from './inference';
import { anchorsForConstraints, type MinimalChangeAnchors } from './minimalSolver';
import { paramMsg } from './parametricText';

export type SketchDimOrientation = 'aligned' | 'horizontal' | 'vertical';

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

export type SketchEdgePick =
  | { edge: SketchEdge }
  | { edge?: undefined; reason: 'none' | 'unsupported' | 'notSelected' | 'arcSegment' | 'locked' | 'tooShort' };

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

const isSketchable = (e: CadEntity) => e.type === 'line' || (e.type === 'polyline' && e.vertices.length >= 2);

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

/** The associative dimension that shows a sketch dimension on `edge`, its dimension line through `placePt`. */
export function buildSketchDimension(
  doc: CadDocument,
  edge: SketchEdge,
  orient: SketchDimOrientation,
  placePt: Point2D,
  id: string = createId(),
): DimensionEntity {
  return {
    ...(makeBaseProps(doc) as Omit<DimensionEntity, 'type'>),
    id,
    layer: doc.layers.some((l) => l.name === 'DIMENSIONS') ? 'DIMENSIONS' : doc.currentLayer,
    type: 'dimension',
    dimType: orient === 'aligned' ? 'aligned' : 'linear',
    p1: { x: edge.p.x, y: edge.p.y },
    p2: { x: edge.q.x, y: edge.q.y },
    textPos: { x: placePt.x, y: placePt.y },
    linearDir: orient === 'aligned' ? 'auto' : orient,
    ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
    ...edgeRefs(edge),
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

/** Where the dimension text sits (the middle of the dimension line), used to anchor the inline value box. */
export function sketchDimensionTextPoint(dim: DimensionEntity): Point2D {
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
  /** Plain-language reason (driven fallback or failure) with what the user can do. */
  message?: string;
  /** Existing rules whose removal would let the value apply (best first). */
  removableIds?: string[];
  /** The value the expression evaluated to. */
  value?: number;
}

/** Evaluate a typed value / variable / formula, with the messages the command line and the value box show. */
export function evaluateSketchValue(
  doc: CadDocument,
  expression: string,
  lang?: AppLanguage,
): { value: number } | { error: string } {
  const expr = expression.trim();
  if (!expr) return { error: paramMsg('sdEnterValue', undefined, lang) };
  const values = resolveParameters(doc.parameters ?? []).values;
  const num = Number(expr);
  const value = Number.isFinite(num) ? num : evalParamExpr(expr, values);
  if (value === null || !Number.isFinite(value)) {
    const names = Object.keys(values);
    const known = names.length > 0 ? paramMsg('knownVars', { list: names.join(', ') }, lang) : '';
    return { error: paramMsg('badFormula', { expr, known }, lang) };
  }
  if (value <= 0) return { error: paramMsg('sdPositive', undefined, lang) };
  return { value };
}

/**
 * Add the driving rule `c` (its dimension already in `doc`) and solve only the touched sketch, keeping the first picked
 * point in place. A rule the other rules already determine is reported as `redundant` (nothing changes).
 */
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
 * Grip drag on an object held by sketch dimensions: keep the dragged end point where the user put it, so the other
 * points move as the dimensions require (Inventor-like; a fully dimensioned line slides with the mouse). Only applies
 * to objects with a sketch-dimension rule (`dimensionId`), so drawings without sketch dimensions solve as before.
 */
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

export function sketchGripAnchor(doc: CadDocument, entityId: string, gripId: string): MinimalChangeAnchors | undefined {
  if (!(doc.constraints ?? []).some((c) => c.dimensionId && c.entityIds.includes(entityId))) return undefined;
  const e = doc.entities.find((x) => x.id === entityId);
  if (!e) return undefined;
  let index = -1;
  if (e.type === 'line') index = gripId === 'p1' ? 0 : gripId === 'p2' ? 1 : -1;
  else if (e.type === 'polyline' && /^v\d+$/.test(gripId)) index = Number(gripId.slice(1));
  return index >= 0 ? { entityIds: [], points: [{ entityId, index }] } : undefined;
}

function solveWithRule(
  doc: CadDocument,
  c: ParametricConstraint,
  lang?: AppLanguage,
): { doc: CadDocument; ok: true } | { ok: false; redundant: boolean; message: string; removableIds?: string[] } {
  const withCon: CadDocument = { ...doc, constraints: [...(doc.constraints ?? []), c] };
  const dof = analyzeParametricDof(withCon);
  if (dof.redundantConstraintIds.includes(c.id)) {
    return { ok: false, redundant: true, message: paramMsg('sdAlreadyDetermined', undefined, lang) };
  }
  const solve = (d: CadDocument) =>
    solveConstraintsSafe(d, {
      scopeEntityIds: new Set(c.entityIds),
      minimalChange: anchorsForConstraints([c], d.entities),
    });
  let solved = solve(withCon);
  if (solved.rolledBack) {
    for (const angle of [TILT, -TILT]) {
      const tilted = tiltEdge(withCon, c, angle);
      if (!tilted) break;
      const retry = solve(tilted);
      if (!retry.rolledBack) {
        solved = retry;
        break;
      }
    }
  }
  if (solved.rolledBack) {
    const why = explainConstraintFailure(withCon, [c.id], lang);
    return { ok: false, redundant: false, message: why.message, removableIds: why.removableIds };
  }
  return { ok: true, doc: syncAssociativeDimensions(solved.doc) };
}

/**
 * Place a sketch dimension on `edge` and apply `expression` (a number, variable or formula; the measured value when the
 * user only accepted it). Returns the new document (one Undo step for the caller) or a failure with an explanation:
 *  - driving: the dimension drives the edge and the geometry was solved;
 *  - driven: the length is already fixed by other rules and the typed value equals it — the dimension is added in
 *    parentheses as a reference;
 *  - failed: nothing changed (`message` says why and what to do).
 */
export function applySketchDimension(
  doc: CadDocument,
  edge: SketchEdge,
  orient: SketchDimOrientation,
  placePt: Point2D,
  expression: string,
  opts: { dimId?: string; constraintId?: string; asDriven?: boolean; lang?: AppLanguage } = {},
): SketchDimApplyResult {
  const lang = opts.lang;
  const live = refreshSketchEdge(doc, edge);
  if (!live) return { doc, status: 'failed', message: paramMsg('sdEdgeGone', undefined, lang) };
  const dim = buildSketchDimension(doc, live, orient, placePt, opts.dimId);
  const withDim: CadDocument = { ...doc, entities: [...doc.entities, dim] };
  const driven = (): CadDocument => ({
    ...doc,
    entities: [...doc.entities, { ...dim, textOverride: DRIVEN_DIMENSION_TEXT }],
  });
  if (opts.asDriven) return { doc: driven(), status: 'driven', message: paramMsg('sdAddedDriven', undefined, lang) };
  const evaluated = evaluateSketchValue(doc, expression, lang);
  if ('error' in evaluated) return { doc, status: 'failed', message: evaluated.error };
  const c = buildSketchConstraint(live, orient, expression.trim(), dim.id, opts.constraintId);
  const res = solveWithRule(withDim, c, lang);
  if (res.ok) return { doc: res.doc, status: 'driving', value: evaluated.value };
  if (res.redundant) {
    const measured = measureSketchEdge(live, orient);
    const tol = Math.max(1e-6, Math.abs(measured) * 1e-9);
    if (Math.abs(measured - evaluated.value) <= tol) {
      return { doc: driven(), status: 'driven', message: res.message, value: measured };
    }
    return { doc, status: 'failed', message: paramMsg('sdDeterminedCannotChange', undefined, lang), value: evaluated.value };
  }
  return { doc, status: 'failed', message: res.message, removableIds: res.removableIds, value: evaluated.value };
}

/**
 * Turn an existing dimension on one line / polyline edge (a driven sketch dimension, or an ordinary associative aligned
 * / horizontal / vertical dimension) into a driving one with `expression`.
 */
export function makeDimensionDriving(
  doc: CadDocument,
  dimId: string,
  expression: string,
  lang?: AppLanguage,
): SketchDimApplyResult {
  const dim = doc.entities.find((e): e is DimensionEntity => e.id === dimId && e.type === 'dimension');
  const source = dim ? sketchEdgeFromDimension(doc, dim) : null;
  if (!dim || !source) return { doc, status: 'failed', message: paramMsg('sdNotEdgeDim', undefined, lang) };
  const target = doc.entities.find((e) => e.id === source.edge.entityId);
  if (target && isEntityLocked(target, doc)) return { doc, status: 'failed', message: paramMsg('sdLocked', undefined, lang) };
  const evaluated = evaluateSketchValue(doc, expression, lang);
  if ('error' in evaluated) return { doc, status: 'failed', message: evaluated.error };
  const plainDim: DimensionEntity = { ...dim };
  if (isDrivenDimension(plainDim)) delete plainDim.textOverride;
  const withDim: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === dimId ? plainDim : e)) };
  const c = buildSketchConstraint(source.edge, source.orient, expression.trim(), dimId);
  const res = solveWithRule(withDim, c, lang);
  if (res.ok) return { doc: res.doc, status: 'driving', value: evaluated.value };
  return {
    doc,
    status: 'failed',
    message: res.redundant ? paramMsg('sdDeterminedCannotChange', undefined, lang) : res.message,
    ...(res.redundant ? {} : { removableIds: res.removableIds }),
    value: evaluated.value,
  };
}

/** The constraint that a sketch dimension drives, if any. */
export function sketchDimensionConstraint(doc: CadDocument, dimId: string): ParametricConstraint | undefined {
  return (doc.constraints ?? []).find((c) => c.dimensionId === dimId);
}
