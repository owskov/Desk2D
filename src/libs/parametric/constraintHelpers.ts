import {
  CadDocument,
  CadEntity,
  createId,
  DimensionalConstraintKind,
  GeometricConstraintKind,
  isEntityLocked,
  isEntityVisible,
  ParametricConstraint,
  UserParameter,
} from '@core/index';
import { dimensionValueMustBePositive, evalParamExpr, exactValueText, exprUsesVariable, resolveParameters } from './expressions';
import { planCornerSolveForRules } from './sketchCorners';
import { syncAssociativeDimensions, syncAssociativeHatches } from './associative';
import { solveConstraintsSafe, type SafeSolveResult } from './dofAnalyzer';
import { anchorsForConstraints } from './minimalSolver';
import { extractConstraintComponent, resolveSingleConstraintPointPair } from './solver';
import { entityConstraintPoints, measureDimensionInputValue, joinedAngleReference } from './inference';
import { constraintKindName, describeConstraint, describeEntity, entityTypeName, paramLang, paramMsg } from './parametricText';
import { localizeParamErrors } from './variableDelete';
import type { AppLanguage } from '../core/i18n';
import { arcEndpoints, dist, type Point2D } from '../geom/index';

export interface InteractiveConstraintPickSpec {
  category: 'geometric' | 'dimensional';
  kind: GeometricConstraintKind | DimensionalConstraintKind;
  expression?: string;
  parameterName?: string;
  overwriteExistingParam?: boolean;
}

export interface ConstraintEntityBounds {
  min: 1 | 2;
  max: 1 | 2 | 3;
}

/**
 * Exact entity-count bounds supported by `@parametric/solver.ts`:
 * - `distance` / `horizontalDist` / `verticalDist` / `angle`: 1 entity (line length/ΔX/ΔY/angle-to-X) OR 2 entities.
 * - `symmetric`: 2 entities (auto-axis) OR 3 entities (explicit 3rd symmetry axis line).
 * - `fix`: 1+ entities (supports fixing multiple selected entities at once).
 */
export function getConstraintEntityBounds(
  category: 'geometric' | 'dimensional',
  kind: GeometricConstraintKind | DimensionalConstraintKind,
): ConstraintEntityBounds {
  if (category === 'geometric') {
    if (kind === 'horizontal' || kind === 'vertical') return { min: 1, max: 1 };
    if (kind === 'fix') return { min: 1, max: 3 };
    if (kind === 'symmetric') return { min: 2, max: 3 };
    return { min: 2, max: 2 };
  }
  if (kind === 'radius' || kind === 'diameter') return { min: 1, max: 1 };
  // distance, horizontalDist, verticalDist, angle all support 1-entity (single line) OR 2-entity pairs!
  return { min: 1, max: 2 };
}

export function getRequiredConstraintEntityCount(
  category: 'geometric' | 'dimensional',
  kind: GeometricConstraintKind | DimensionalConstraintKind,
): 1 | 2 {
  return getConstraintEntityBounds(category, kind).min;
}

function isRoundEntity(ent: CadEntity): boolean {
  return ent.type === 'circle' || ent.type === 'arc';
}

function isEdgeEntity(ent: CadEntity): boolean {
  return ent.type === 'line' || (ent.type === 'polyline' && ent.vertices.length >= 2);
}

function hasConstraintPoints(ent: CadEntity): boolean {
  return (
    ent.type === 'line' ||
    (ent.type === 'polyline' && ent.vertices.length >= 2) ||
    ent.type === 'arc' ||
    ent.type === 'circle' ||
    ent.type === 'point' ||
    ent.type === 'ellipse' ||
    (ent.type === 'spline' && ent.points.length >= 2)
  );
}

/**
 * Validate whether an individual entity is geometrically compatible with a given constraint kind.
 */
export function isEntityCompatibleWithConstraint(
  ent: CadEntity,
  category: 'geometric' | 'dimensional',
  kind: GeometricConstraintKind | DimensionalConstraintKind,
): { ok: boolean; reason?: string } {
  if (kind === 'fix') return { ok: true };
  if (kind === 'radius' || kind === 'diameter' || kind === 'concentric') {
    return isRoundEntity(ent)
      ? { ok: true }
      : { ok: false, reason: paramMsg('needRound', { kind: constraintKindName(kind), type: entityTypeName(ent.type) }) };
  }
  if (
    kind === 'horizontal' ||
    kind === 'vertical' ||
    kind === 'parallel' ||
    kind === 'perpendicular' ||
    kind === 'collinear' ||
    kind === 'angle'
  ) {
    return isEdgeEntity(ent)
      ? { ok: true }
      : { ok: false, reason: paramMsg('needEdge', { kind: constraintKindName(kind), type: entityTypeName(ent.type) }) };
  }
  if (kind === 'equal') {
    return isRoundEntity(ent) || isEdgeEntity(ent)
      ? { ok: true }
      : { ok: false, reason: paramMsg('needEdgeOrRound', { kind: constraintKindName(kind), type: entityTypeName(ent.type) }) };
  }
  if (kind === 'tangent') {
    return isRoundEntity(ent) || isEdgeEntity(ent)
      ? { ok: true }
      : { ok: false, reason: paramMsg('needEdgeOrRound', { kind: constraintKindName(kind), type: entityTypeName(ent.type) }) };
  }
  // coincident, smooth, symmetric, distance, horizontalDist, verticalDist
  if (category === 'dimensional' || kind === 'coincident' || kind === 'smooth' || kind === 'symmetric') {
    return hasConstraintPoints(ent)
      ? { ok: true }
      : { ok: false, reason: paramMsg('cannotApply', { kind: constraintKindName(kind), type: entityTypeName(ent.type) }) };
  }
  return { ok: true };
}

/**
 * Validate a complete or partial picked entity sequence against constraint rules
 * (including pair checks such as EQUAL requiring matching round/linear types, TANGENT requiring at least one round entity,
 * and single-entity DISTANCE/HORIZONTALDIST/VERTICALDIST requiring a multi-point entity like a line/arc/polyline).
 */
export function validateConstraintEntities(
  entities: readonly CadEntity[],
  category: 'geometric' | 'dimensional',
  kind: GeometricConstraintKind | DimensionalConstraintKind,
  isFinal = true,
): { ok: boolean; reason?: string } {
  const bounds = getConstraintEntityBounds(category, kind);
  if (isFinal && entities.length < bounds.min) {
    return { ok: false, reason: paramMsg('needCount', { kind: constraintKindName(kind), n: bounds.min }) };
  }
  for (let i = 0; i < entities.length; i++) {
    const ent = entities[i];
    if (kind === 'symmetric' && i === 2) {
      if (!isEdgeEntity(ent)) {
        return { ok: false, reason: paramMsg('symAxis', { type: entityTypeName(ent.type) }) };
      }
      continue;
    }
    const single = isEntityCompatibleWithConstraint(ent, category, kind);
    if (!single.ok) return single;
  }
  if (isFinal && entities.length === 1 && (kind === 'distance' || kind === 'horizontalDist' || kind === 'verticalDist')) {
    const e0 = entities[0];
    if (e0.type !== 'line' && e0.type !== 'arc' && !(e0.type === 'polyline' && e0.vertices.length >= 2)) {
      return {
        ok: false,
        reason: paramMsg('singleDist', { kind: constraintKindName(kind) }),
      };
    }
  }
  if (entities.length >= 2 && kind === 'equal') {
    const r0 = isRoundEntity(entities[0]);
    const r1 = isRoundEntity(entities[1]);
    if (r0 !== r1) {
      return { ok: false, reason: paramMsg('equalMix') };
    }
  }
  if (entities.length >= 2 && kind === 'tangent') {
    if (!isRoundEntity(entities[0]) && !isRoundEntity(entities[1])) {
      return { ok: false, reason: paramMsg('tangentRound') };
    }
  }
  return { ok: true };
}

function samePointIndices(a?: readonly number[], b?: readonly number[]): boolean {
  const pa = a ?? [];
  const pb = b ?? [];
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) {
    if (pa[i] !== pb[i]) return false;
  }
  return true;
}

function sameEntityTarget(
  aIds: readonly string[],
  bIds: readonly string[],
  orderSensitive: boolean,
): boolean {
  if (aIds.length !== bIds.length) return false;
  if (orderSensitive) {
    return aIds.every((id, idx) => id === bIds[idx]);
  }
  const sa = [...aIds].sort();
  const sb = [...bIds].sort();
  return sa.every((id, idx) => id === sb[idx]);
}

function sameSymmetricTarget(aIds: readonly string[], bIds: readonly string[]): boolean {
  if (aIds.length !== bIds.length) return false;
  if (aIds.length < 2) return sameEntityTarget(aIds, bIds, true);
  // First 2 entities are symmetric partners (order-insensitive); optional 3rd entity is the axis!
  const pairMatch = sameEntityTarget(aIds.slice(0, 2), bIds.slice(0, 2), false);
  return aIds.length === 2 ? pairMatch : pairMatch && aIds[2] === bIds[2];
}

function isAngularRelationKind(kind: string): boolean {
  return kind === 'parallel' || kind === 'perpendicular' || kind === 'angle';
}

function resolveConstraintNumericTarget(
  c: ParametricConstraint,
  paramValues?: Record<string, number>,
): number | undefined {
  const vars = paramValues ?? {};
  if (c.expression?.trim()) {
    const ev = evalParamExpr(c.expression, vars);
    if (ev !== null && Number.isFinite(ev)) return ev;
  }
  if (c.parameterName && Object.hasOwn(vars, c.parameterName) && Number.isFinite(vars[c.parameterName])) {
    return vars[c.parameterName];
  }
  return typeof c.targetValue === 'number' && Number.isFinite(c.targetValue) ? c.targetValue : undefined;
}

function isOrderSensitiveConstraint(c: ParametricConstraint, paramValues?: Record<string, number>): boolean {
  if (c.kind === 'angle') return true;
  // In solver.ts, positive horizontalDist/verticalDist preserve existing ordering; negative values (literal OR expression!) are signed-order!
  if (c.kind === 'horizontalDist' || c.kind === 'verticalDist') {
    const val = resolveConstraintNumericTarget(c, paramValues);
    return val !== undefined && val < 0;
  }
  return false;
}

function matchingSingleDistancePair(
  constraint: ParametricConstraint,
  entity: CadEntity,
  [start, end]: readonly [number, number],
): [number, number] | undefined {
  if (constraint.entityIds.length !== 1 || constraint.entityIds[0] !== entity.id) return;
  const pair = resolveSingleConstraintPointPair(entity, constraint.pointIndices?.[0], constraint.pointIndices?.[1]);
  if (pair && ((pair[0] === start && pair[1] === end) || (pair[0] === end && pair[1] === start))) return pair;
}

/** A blank Builder value locks the current measurement in the existing signed reference, when there is one. */
export function measureBuilderDimensionValue(
  doc: CadDocument,
  kind: DimensionalConstraintKind,
  entities: readonly CadEntity[],
  paramValues?: Record<string, number>,
): number | null {
  const measured = measureDimensionInputValue(kind, entities);
  if (measured === null || entities.length !== 1 || (kind !== 'horizontalDist' && kind !== 'verticalDist')) return measured;
  const [entity] = entities;
  const defaultPair = resolveSingleConstraintPointPair(entity);
  if (!defaultPair) return measured;

  for (const constraint of doc.constraints ?? []) {
    if (constraint.category !== 'dimensional' || constraint.kind !== kind) continue;
    const pair = matchingSingleDistancePair(constraint, entity, defaultPair);
    if (!pair) continue;
    const target = resolveConstraintNumericTarget(constraint, paramValues ?? resolveParameters(doc.parameters ?? []).values);
    if (target === undefined || target >= 0) return measured;

    const points = entityConstraintPoints(entity);
    const start = points.find((entry) => entry.index === pair[0])?.point;
    const end = points.find((entry) => entry.index === pair[1])?.point;
    const axis = kind === 'horizontalDist' ? 'x' : 'y';
    return start && end && end[axis] < start[axis] ? -measured : measured;
  }
  return measured;
}

/**
 * Upsert a parametric constraint cleanly:
 * - Matches exact `pointIndices`, or the same physical pair for an implicit single-entity distance.
 * - Matches solver semantics: `distance` and `symmetric` (partners) are order-insensitive;
 *   `horizontalDist`/`verticalDist` are order-insensitive unless signed negative (literal or expression); `angle` preserves order.
 * - Replaces mutually exclusive pairs (`radius`<->`diameter`, `horizontal`<->`vertical`, `parallel`<->`perpendicular`<->`angle`).
 * - Preserves the existing constraint `id` when replacing in place.
 */
export function upsertParametricConstraint(
  existing: readonly ParametricConstraint[] | undefined,
  next: ParametricConstraint,
  paramValues?: Record<string, number>,
  singleTarget?: CadEntity,
): ParametricConstraint[] {
  const list = existing ?? [];
  const isSizeDim = next.category === 'dimensional' && (next.kind === 'radius' || next.kind === 'diameter');
  const isOrientation = next.category === 'geometric' && (next.kind === 'horizontal' || next.kind === 'vertical');
  const isAngular = next.entityIds.length === 2 && isAngularRelationKind(next.kind);
  const implicitDistancePair = singleTarget && next.entityIds.length === 1 && next.entityIds[0] === singleTarget.id &&
    next.category === 'dimensional' && !next.pointIndices?.length &&
    (next.kind === 'distance' || next.kind === 'horizontalDist' || next.kind === 'verticalDist')
    ? resolveSingleConstraintPointPair(singleTarget)
    : undefined;

  let replaced: ParametricConstraint | undefined;
  const filtered = list.filter((c) => {
    if (!!c.parallelDistance !== !!next.parallelDistance) return true;
    const exactSameKind = c.category === next.category && c.kind === next.kind;
    if (!samePointIndices(c.pointIndices, next.pointIndices)) {
      if (!implicitDistancePair || !singleTarget || !exactSameKind || !matchingSingleDistancePair(c, singleTarget, implicitDistancePair)) return true;
    }

    if (exactSameKind) {
      const targetMatches =
        next.kind === 'symmetric'
          ? sameSymmetricTarget(c.entityIds, next.entityIds)
          : sameEntityTarget(
              c.entityIds,
              next.entityIds,
              isOrderSensitiveConstraint(next, paramValues) || isOrderSensitiveConstraint(c, paramValues),
            );
      if (targetMatches) {
        replaced ??= c;
        return false;
      }
      return true;
    }

    if (isSizeDim && c.category === 'dimensional' && (c.kind === 'radius' || c.kind === 'diameter')) {
      if (sameEntityTarget(c.entityIds, next.entityIds, false)) {
        replaced ??= c;
        return false;
      }
    }

    if (isOrientation && c.category === 'geometric' && (c.kind === 'horizontal' || c.kind === 'vertical')) {
      if (sameEntityTarget(c.entityIds, next.entityIds, false)) {
        replaced ??= c;
        return false;
      }
    }

    if (isAngular && c.entityIds.length === 2 && isAngularRelationKind(c.kind)) {
      if (sameEntityTarget(c.entityIds, next.entityIds, false)) {
        replaced ??= c;
        return false;
      }
    }

    return true;
  });

  // An implicit edit leaves the existing ordered reference intact, including for signed offsets.
  const finalConstraint = replaced
    ? { ...next, id: replaced.id, ...(implicitDistancePair ? { pointIndices: replaced.pointIndices } : {}) }
    : next;
  return [...filtered, finalConstraint];
}

const CORNER_SAFE_KINDS = new Set<ParametricConstraint['kind']>([
  'horizontal', 'vertical', 'parallel', 'perpendicular', 'collinear', 'angle',
]);

/**
 * GCCOINCIDENT on two lines "closes the corner": both picked ends move to the intersection of the two lines
 * (instead of dragging one line askew). The chosen end pair is stored on the constraint so every solver binds
 * exactly those ends. Skipped when an end is held by other rules (fix, a dimension, another joint at that end).
 */
export function closeCornerForCoincident(
  doc: CadDocument,
  c: ParametricConstraint,
): { doc: CadDocument; constraint: ParametricConstraint } {
  const none = { doc, constraint: c };
  if (c.kind !== 'coincident' || c.entityIds.length !== 2) return none;
  const a = doc.entities.find((e) => e.id === c.entityIds[0]);
  const b = doc.entities.find((e) => e.id === c.entityIds[1]);
  if (!a || !b || a.type !== 'line' || b.type !== 'line' || a.id === b.id) return none;
  const endsA = [a.p1, a.p2];
  const endsB = [b.p1, b.p2];
  let ia = c.pointIndices?.[0];
  let ib = c.pointIndices?.[1];
  if (ia === undefined || ib === undefined || ia > 1 || ib > 1) {
    let best = Infinity;
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        const d = Math.hypot(endsA[i].x - endsB[j].x, endsA[i].y - endsB[j].y);
        if (d < best) {
          best = d;
          ia = i;
          ib = j;
        }
      }
    }
  }
  if (ia === undefined || ib === undefined) return none;
  const withEnds: ParametricConstraint = { ...c, pointIndices: [ia, ib] };
  const keep = { doc, constraint: withEnds };
  if (isEntityLocked(a, doc) || isEntityLocked(b, doc)) return keep;
  // Other rules may only fix orientation, or hold the *other* end of the line.
  const movingIdx = new Map([[a.id, ia], [b.id, ib]]);
  for (const x of doc.constraints ?? []) {
    for (let k = 0; k < x.entityIds.length; k++) {
      const id = x.entityIds[k];
      const mi = movingIdx.get(id);
      if (mi === undefined) continue;
      if (CORNER_SAFE_KINDS.has(x.kind)) continue;
      if ((x.kind === 'coincident' || x.kind === 'smooth' || x.kind === 'tangent') && x.pointIndices?.[k] !== undefined && x.pointIndices[k] !== mi) continue;
      return keep;
    }
  }
  const dax = a.p2.x - a.p1.x, day = a.p2.y - a.p1.y;
  const dbx = b.p2.x - b.p1.x, dby = b.p2.y - b.p1.y;
  const den = dax * dby - day * dbx;
  const la = Math.hypot(dax, day), lb = Math.hypot(dbx, dby);
  if (la < 1e-12 || lb < 1e-12 || Math.abs(den) < 1e-6 * la * lb) return keep; // (nearly) parallel
  const t = ((b.p1.x - a.p1.x) * dby - (b.p1.y - a.p1.y) * dbx) / den;
  const x = { x: a.p1.x + t * dax, y: a.p1.y + t * day };
  const fixedA = endsA[1 - ia], fixedB = endsB[1 - ib];
  // Only when the corner is plausibly "the" corner: the moved ends stay on their own side and lines keep a length.
  const newLa = Math.hypot(x.x - fixedA.x, x.y - fixedA.y);
  const newLb = Math.hypot(x.x - fixedB.x, x.y - fixedB.y);
  const moveA = Math.hypot(x.x - endsA[ia].x, x.y - endsA[ia].y);
  const moveB = Math.hypot(x.x - endsB[ib].x, x.y - endsB[ib].y);
  if (newLa < 1e-9 * la || newLb < 1e-9 * lb || moveA > la || moveB > lb) return keep;
  const sameDirA = (x.x - fixedA.x) * (endsA[ia].x - fixedA.x) + (x.y - fixedA.y) * (endsA[ia].y - fixedA.y) > 0;
  const sameDirB = (x.x - fixedB.x) * (endsB[ib].x - fixedB.x) + (x.y - fixedB.y) * (endsB[ib].y - fixedB.y) > 0;
  if (!sameDirA || !sameDirB) return keep;
  const movedA: CadEntity = ia === 0 ? { ...a, p1: x } : { ...a, p2: x };
  const movedB: CadEntity = ib === 0 ? { ...b, p1: x } : { ...b, p2: x };
  return {
    doc: { ...doc, entities: doc.entities.map((e) => (e.id === a.id ? movedA : e.id === b.id ? movedB : e)) },
    constraint: withEnds,
  };
}

export interface SafeConstraintApplyOutcome {
  ok: boolean;
  doc: CadDocument;
  warning?: string;
  /** On success: a short note for the command line, e.g. which object stayed. */
  note?: string;
  solveResult?: SafeSolveResult;
  constraint?: ParametricConstraint;
  /** On failure: existing constraints whose removal would let this one solve (best first). */
  removableIds?: string[];
}

/**
 * Atomically validate (including locked/hidden layer guards), parameter-link (without silently
 * overwriting existing parameters unless explicitly requested), upsert, and solve a constraint.
 * If validation fails, expression evaluation fails, or `solveConstraintsSafe` rolls back / fails to converge,
 * returns `{ ok: false, doc }` with the ORIGINAL document 100% untouched (never poisons `doc.constraints`!).
 */
/** Ends of an open edge that can join a neighbour in an outline: a line's two ends, an arc's two ends. */
function outlineEnds(e: CadEntity): Point2D[] {
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints(e);
    return [start, end];
  }
  if (e.type === 'polyline' && !e.closed && e.vertices.length > 1) return [e.vertices[0], e.vertices[e.vertices.length - 1]];
  return [];
}

/**
 * True when solving `before` into `after` pulled apart an end that touched a neighbour's end, for example an end arc
 * moved away from the straight edges of its bracket (bindinger-valg-01). Only entities the solve changed are checked.
 */
export function opensOutlineJoint(before: CadDocument, after: CadDocument): boolean {
  const old = new Map(before.entities.map((e) => [e.id, e]));
  const now = new Map(after.entities.map((e) => [e.id, e]));
  const moved = after.entities.filter((e) => old.has(e.id) && old.get(e.id) !== e && outlineEnds(e).length > 0);
  if (moved.length === 0) return false;
  let size = 1;
  for (const e of before.entities) for (const p of outlineEnds(e)) size = Math.max(size, Math.abs(p.x), Math.abs(p.y));
  const tol = size * 1e-7;
  for (const e of moved) {
    const ends = outlineEnds(old.get(e.id)!);
    for (const other of before.entities) {
      if (other.id === e.id || !isEntityVisible(other, before)) continue;
      const otherEnds = outlineEnds(other);
      if (otherEnds.length === 0) continue;
      const otherNow = outlineEnds(now.get(other.id) ?? other);
      const endsNow = outlineEnds(e);
      for (let i = 0; i < ends.length; i++) {
        for (let j = 0; j < otherEnds.length; j++) {
          if (dist(ends[i], otherEnds[j]) > tol) continue;
          if (dist(endsNow[i], otherNow[j]) > tol * 10) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Add one rule and solve it, or change nothing. Concentric keeps the first object where it is, unless that would pull
 * an arc loose from the outline it sits in: then the other object moves, and when both orders pull an outline apart
 * the rule is refused (bindinger-valg-01).
 */
export function tryApplyConstraintSafely(
  doc: CadDocument,
  spec: Parameters<typeof applyConstraintOnce>[1],
): SafeConstraintApplyOutcome {
  const first = applyConstraintOnce(doc, spec);
  if (spec.kind !== 'concentric' || !first.ok || spec.entityIds.length !== 2 || !opensOutlineJoint(doc, first.doc)) return first;
  const other = applyConstraintOnce(doc, { ...spec, entityIds: [spec.entityIds[1], spec.entityIds[0]] });
  if (other.ok && !opensOutlineJoint(doc, other.doc)) return { ...other, note: paramMsg('gcConcentricKept', { cmd: constraintKindName('concentric', spec.lang) }, spec.lang) };
  return { ok: false, doc, warning: paramMsg('gcConcentricTear', { cmd: constraintKindName('concentric', spec.lang) }, spec.lang) };
}

function applyConstraintOnce(
  doc: CadDocument,
  spec: {
    category: 'geometric' | 'dimensional';
    kind: GeometricConstraintKind | DimensionalConstraintKind;
    entityIds: readonly string[];
    expression?: string;
    parameterName?: string;
    overwriteExistingParam?: boolean;
    /** Only removes these existing constraints first (one-click "remove the conflicting constraint"). */
    removeConstraintIds?: readonly string[];
    lang?: AppLanguage;
  },
): SafeConstraintApplyOutcome {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const targetEntities = spec.entityIds.map((id) => byId.get(id)).filter((e): e is CadEntity => Boolean(e));
  for (const ent of targetEntities) {
    if (!isEntityVisible(ent, doc)) {
      return { ok: false, doc, warning: paramMsg('hiddenLayer', { layer: ent.layer }, spec.lang) };
    }
    if (isEntityLocked(ent, doc)) {
      return { ok: false, doc, warning: paramMsg('lockedLayer', { layer: ent.layer }, spec.lang) };
    }
  }
  const valid = validateConstraintEntities(targetEntities, spec.category, spec.kind, true);
  if (!valid.ok) {
    return { ok: false, doc, warning: valid.reason ?? 'Incompatible objects selected for constraint.' };
  }

  const exprClean = (spec.expression ?? '').trim();
  const paramClean = (spec.parameterName ?? '').trim();
  let nextParams: UserParameter[] | undefined = doc.parameters;
  let resolvedValues: Record<string, number> = resolveParameters(doc.parameters ?? []).values;
  let constraintExpr: string | undefined;
  let constraintTargetValue: number | undefined;

  if (spec.category === 'dimensional') {
    // No value typed: lock what the objects measure today (never an arbitrary default that would resize them).
    // Measured only when the value is actually used (reusing an existing variable needs none).
    const reusesVariable = Boolean(paramClean) && !spec.overwriteExistingParam && (doc.parameters ?? []).some((p) => p.name === paramClean);
    let rawVal = exprClean;
    if (!rawVal && !reusesVariable) {
      const m = measureBuilderDimensionValue(doc, spec.kind as DimensionalConstraintKind, targetEntities, resolvedValues);
      if (m === null || !Number.isFinite(m)) return { ok: false, doc, warning: paramMsg('needValue', undefined, spec.lang) };
      rawVal = exactValueText(m); // a tiny Ø4e-7 never rounds to 0
    }
    if (paramClean) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(paramClean)) {
        return {
          ok: false,
          doc,
          warning: paramMsg('badParamName', { name: paramClean }, spec.lang),
        };
      }
      const existingParam = (doc.parameters ?? []).find((p) => p.name === paramClean);
      if (existingParam && !spec.overwriteExistingParam) {
        // Reuse existing parameter value cleanly instead of silently overwriting it and moving unrelated geometry!
        constraintExpr = paramClean;
        const val = Object.hasOwn(resolvedValues, paramClean) ? resolvedValues[paramClean] : existingParam.value;
        constraintTargetValue = Number.isFinite(val) ? val : undefined;
      } else {
        const candParams: UserParameter[] = [
          ...(doc.parameters ?? []).filter((p) => p.name !== paramClean),
          { name: paramClean, expression: rawVal, value: Number.isFinite(Number(rawVal)) ? Number(rawVal) : 0 },
        ];
        const resolved = resolveParameters(candParams);
        if (resolved.errors.length > 0) {
          return { ok: false, doc, warning: paramMsg('paramError', { errors: localizeParamErrors(resolved.errors, spec.lang ?? paramLang()) }, spec.lang) };
        }
        nextParams = resolved.resolved;
        resolvedValues = resolved.values;
        // Drive the constraint from the named parameter so editing it later updates geometry!
        constraintExpr = paramClean;
        const foundParam = resolved.resolved.find((p) => p.name === paramClean);
        constraintTargetValue = foundParam && Number.isFinite(foundParam.value) ? foundParam.value : undefined;
      }
    } else {
      constraintExpr = rawVal;
      const evaluated = evalParamExpr(rawVal, resolvedValues);
      constraintTargetValue = evaluated !== null && Number.isFinite(evaluated) ? evaluated : undefined;
      if (constraintTargetValue === undefined) {
        // Say what is wrong with the value instead of letting the solver report "unstable geometry".
        const names = Object.keys(resolvedValues);
        const known = names.length > 0 ? paramMsg('knownVars', { list: names.join(', ') }, spec.lang) : '';
        return { ok: false, doc, warning: paramMsg('badFormula', { expr: rawVal, known }, spec.lang) };
      }
    }
    // A length / radius / distance must be positive: say so now instead of a solver failure after many trial solves.
    if (dimensionValueMustBePositive(spec.kind) && constraintTargetValue !== undefined && constraintTargetValue <= 0) {
      return {
        ok: false,
        doc,
        // Name the formula when it is not a plain number, as Quick-Dim and the badge editor do.
        warning: paramMsg(
          'mustBePositive',
          {
            what: rawVal && !Number.isFinite(Number(rawVal)) ? `${constraintKindName(spec.kind, spec.lang)} (${rawVal})` : constraintKindName(spec.kind, spec.lang),
            v: Number(constraintTargetValue.toFixed(6)),
          },
          spec.lang,
        ),
      };
    }
  }

  const angleReference = joinedAngleReference(spec.kind, targetEntities, constraintTargetValue);
  const constraint: ParametricConstraint = {
    id: createId('con'),
    category: spec.category,
    kind: spec.kind,
    entityIds: [...spec.entityIds],
    ...(spec.category === 'dimensional'
      ? {
          expression: constraintExpr,
          targetValue: constraintTargetValue,
          parameterName: paramClean || undefined,
          ...(angleReference ? { angleReference } : {}),
        }
      : {}),
  };

  const removeSet = new Set(spec.removeConstraintIds ?? []);
  const baseConstraints = removeSet.size > 0 ? (doc.constraints ?? []).filter((c) => !removeSet.has(c.id)) : doc.constraints;
  // GCCOINCIDENT from the Builder closes the corner the same way as the direct command — decided BEFORE the upsert
  // (so an existing identical corner is recognised) and without the rules the user chose to remove.
  const baseDoc: CadDocument = { ...doc, constraints: baseConstraints };
  const corner = closeCornerForCoincident(baseDoc, constraint);
  const upsertedConstraints = upsertParametricConstraint(baseConstraints, corner.constraint, resolvedValues, targetEntities[0]);
  const finalConstraint = upsertedConstraints[upsertedConstraints.length - 1];
  const candidateDoc: CadDocument = {
    ...corner.doc,
    ...(nextParams ? { parameters: nextParams } : {}),
    constraints: upsertedConstraints,
  };

  // A (re)defined variable can drive other dimensions too: solve the sketches of every dimension it drives (directly or
  // through other variables) and keep their reference ends in place. Unrelated sketches are never touched — not even
  // when they hold an old unsatisfied rule or a conflict of their own.
  const anchorCons: ParametricConstraint[] = [finalConstraint];
  if (nextParams && nextParams !== doc.parameters && paramClean) {
    const names = new Set([paramClean]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of nextParams) {
        if (names.has(p.name)) continue;
        if ([...names].some((n) => exprUsesVariable(p.expression, n))) {
          names.add(p.name);
          grew = true;
        }
      }
    }
    for (const c of upsertedConstraints) {
      if (c === finalConstraint || c.category !== 'dimensional') continue;
      const ex = c.expression ?? '';
      if ((c.parameterName && names.has(c.parameterName)) || [...names].some((n) => exprUsesVariable(ex, n))) anchorCons.push(c);
    }
    // The overwritten value must also be valid for every other dimension it drives: name that dimension precisely
    // instead of a generic solver failure.
    for (const c of anchorCons) {
      if (c === finalConstraint || !dimensionValueMustBePositive(c.kind)) continue;
      const v = evalParamExpr((c.expression ?? '').trim() || c.parameterName || '', resolvedValues);
      if (v !== null && Number.isFinite(v) && v <= 0) {
        return {
          ok: false,
          doc,
          warning: paramMsg('mustBePositive', { what: `${constraintKindName(c.kind, spec.lang)} (${c.expression ?? c.parameterName})`, v: Number(v.toFixed(6)) }, spec.lang),
        };
      }
    }
  }
  const scopeEntityIds = new Set(anchorCons.flatMap((c) => c.entityIds));
  const minimalChange = anchorsForConstraints(anchorCons, candidateDoc.entities);
  let solved: SafeSolveResult | null = null;
  if (spec.category === 'dimensional' && anchorCons.every((c) => c.category === 'dimensional')) {
    const plan = planCornerSolveForRules(candidateDoc, anchorCons);
    if (plan.temporary.length > 0) {
      const joinedCons = plan.joins.length ? [...upsertedConstraints, ...plan.joins] : upsertedConstraints;
      const guided = solveConstraintsSafe(
        { ...candidateDoc, constraints: [...joinedCons, ...plan.temporary] },
        {
          scopeEntityIds: new Set([...scopeEntityIds, ...plan.scope]),
          minimalChange: plan.anchors?.freeLengths
            ? { ...minimalChange, freeLengths: [...plan.anchors.freeLengths] }
            : minimalChange,
        },
      );
      if (!guided.rolledBack && Number.isFinite(guided.maxError) && !(guided.totalCount > 0 && !guided.converged && guided.maxError > 0.5)) {
        solved = {
          ...guided,
          doc: syncAssociativeDimensions(syncAssociativeHatches({ ...guided.doc, constraints: joinedCons })),
        };
      }
    }
  }
  solved ??= solveConstraintsSafe(candidateDoc, {
    scopeEntityIds,
    minimalChange,
  });
  if (solved.rolledBack || !Number.isFinite(solved.maxError) || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
    // Search for the blocking rule around EVERY dimension the value drives (an overwritten variable can fail elsewhere).
    const why = explainConstraintFailure(candidateDoc, anchorCons.map((c) => c.id), spec.lang);
    return {
      ok: false,
      doc,
      solveResult: solved,
      warning: why.message,
      removableIds: why.removableIds,
    };
  }

  return {
    ok: true,
    doc: solved.doc,
    solveResult: solved,
    constraint: finalConstraint,
  };
}

export interface ConstraintFailureExplanation {
  /** Plain-language explanation (no internal ids). */
  message: string;
  /** Existing constraints whose removal alone would let the new constraint(s) solve — best suggestion first. */
  removableIds: string[];
}

const ORIENTATION_KINDS = new Set<ParametricConstraint['kind']>(['horizontal', 'vertical', 'parallel', 'perpendicular', 'collinear', 'equal', 'symmetric']);

/**
 * Explain why `withNew` (= `before` + the constraints in `newIds`) cannot be solved, in words a CAD user understands,
 * and find which EXISTING constraint(s) block it: each candidate is removed on its own and the system re-solved.
 */
export function explainConstraintFailure(
  withNew: CadDocument,
  newIds: readonly string[],
  lang?: AppLanguage,
  maxTrials = 60,
): ConstraintFailureExplanation {
  const newSet = new Set(newIds);
  const newCons = (withNew.constraints ?? []).filter((c) => newSet.has(c.id));
  const seeds = newCons.flatMap((c) => c.entityIds);
  const comp = extractConstraintComponent(withNew, seeds);
  const existing = comp.constraints.filter((c) => !newSet.has(c.id));
  const removable: ParametricConstraint[] = [];
  // Suggest what a CAD user would change: another dimension driving the same thing first, then direction rules,
  // then a Fix — and only last a rule that would tear the outline open (corner joins, tangency, concentric).
  const newDimKinds = new Set(newCons.filter((c) => c.category === 'dimensional').map((c) => c.kind));
  const touched = new Set(seeds);
  const rank = (c: ParametricConstraint): number => {
    const near = c.entityIds.some((id) => touched.has(id)) ? 0 : 0.5;
    if (c.category === 'dimensional') return (newDimKinds.has(c.kind) ? 0 : 1) + near;
    if (ORIENTATION_KINDS.has(c.kind)) return 2 + near;
    if (c.kind === 'fix') return 3 + near;
    return 4 + near;
  };
  const ordered = [...existing].sort((a, b) => rank(a) - rank(b)).slice(0, maxTrials);
  // Budget: stop after a few hits or ~300 ms so a large sketch never freezes the UI.
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const minimalChange = anchorsForConstraints(newCons, withNew.entities);
  const t0 = now();
  for (const c of ordered) {
    if (removable.length >= 2 || now() - t0 > 300) break;
    const trial: CadDocument = { ...withNew, constraints: (withNew.constraints ?? []).filter((x) => x.id !== c.id) };
    const solved = solveConstraintsSafe(trial, {
      scopeEntityIds: new Set(seeds),
      minimalChange,
    });
    // Same acceptance test as the real apply, so an offered "Remove … & apply" never fails when clicked.
    const accepted =
      !solved.rolledBack && Number.isFinite(solved.maxError) && !(solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5);
    if (accepted) removable.push(c);
  }
  const byId = new Map(withNew.entities.map((e) => [e.id, e]));
  const fixedTouch = existing.find(
    (c) => c.kind === 'fix' && c.entityIds.some((id) => newCons.some((n) => n.entityIds.includes(id))),
  );
  let message: string;
  if (removable.length > 0) {
    const list = removable.slice(0, 3).map((c) => `"${describeConstraint(c, withNew, lang)}"`).join(', ');
    message = `${paramMsg('conflictWith', { list }, lang)} ${paramMsg('conflictFix', undefined, lang)}`;
  } else if (fixedTouch) {
    message = paramMsg('fixedBlocks', { what: describeEntity(byId.get(fixedTouch.entityIds[0]), lang, withNew.settings.precision) }, lang);
  } else {
    // No single rule is to blame: still name the rules already on the same objects, so the user sees what clashes.
    const sameObjects = existing.filter((c) => c.entityIds.some((id) => touched.has(id))).sort((a, b) => rank(a) - rank(b));
    message = sameObjects.length > 0
      ? paramMsg('conflictAmong', { list: sameObjects.slice(0, 3).map((c) => `"${describeConstraint(c, withNew, lang)}"`).join(', ') }, lang)
      : paramMsg('unstable', undefined, lang);
  }
  return { message, removableIds: removable.map((c) => c.id) };
}
