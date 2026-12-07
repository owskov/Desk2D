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
import { evalParamExpr, resolveParameters } from './expressions';
import { solveConstraintsSafe, type SafeSolveResult } from './dofAnalyzer';
import { anchorsForConstraints } from './minimalSolver';
import { extractConstraintComponent } from './solver';
import { describeConstraint, describeEntity, paramMsg } from './parametricText';
import type { AppLanguage } from '../core/i18n';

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
      : { ok: false, reason: `${String(kind).toUpperCase()} requires a Circle or Arc (got ${ent.type.toUpperCase()}).` };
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
      : { ok: false, reason: `${String(kind).toUpperCase()} requires a Line or Polyline (got ${ent.type.toUpperCase()}).` };
  }
  if (kind === 'equal') {
    return isRoundEntity(ent) || isEdgeEntity(ent)
      ? { ok: true }
      : { ok: false, reason: `EQUAL requires Lines, Polylines, Circles, or Arcs (got ${ent.type.toUpperCase()}).` };
  }
  if (kind === 'tangent') {
    return isRoundEntity(ent) || isEdgeEntity(ent)
      ? { ok: true }
      : { ok: false, reason: `TANGENT requires Lines, Polylines, Circles, or Arcs (got ${ent.type.toUpperCase()}).` };
  }
  // coincident, smooth, symmetric, distance, horizontalDist, verticalDist
  if (category === 'dimensional' || kind === 'coincident' || kind === 'smooth' || kind === 'symmetric') {
    return hasConstraintPoints(ent)
      ? { ok: true }
      : { ok: false, reason: `${String(kind).toUpperCase()} cannot be applied to ${ent.type.toUpperCase()} entities.` };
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
    return { ok: false, reason: `${String(kind).toUpperCase()} needs at least ${bounds.min} compatible object(s).` };
  }
  for (let i = 0; i < entities.length; i++) {
    const ent = entities[i];
    if (kind === 'symmetric' && i === 2) {
      if (!isEdgeEntity(ent)) {
        return { ok: false, reason: `SYMMETRIC axis (3rd object) must be a Line or Polyline (got ${ent.type.toUpperCase()}).` };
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
        reason: `Single-object ${String(kind).toUpperCase()} requires a Line, Arc, or Polyline — or pick 2 objects.`,
      };
    }
  }
  if (entities.length >= 2 && kind === 'equal') {
    const r0 = isRoundEntity(entities[0]);
    const r1 = isRoundEntity(entities[1]);
    if (r0 !== r1) {
      return { ok: false, reason: 'EQUAL requires two Circles/Arcs OR two Lines/Polylines (cannot mix line and circle).' };
    }
  }
  if (entities.length >= 2 && kind === 'tangent') {
    if (!isRoundEntity(entities[0]) && !isRoundEntity(entities[1])) {
      return { ok: false, reason: 'TANGENT requires at least one Circle or Arc.' };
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

/**
 * Upsert a parametric constraint cleanly:
 * - Matches exact `pointIndices` so edge-level constraints on the same polyline are NEVER clobbered.
 * - Matches solver semantics: `distance` and `symmetric` (partners) are order-insensitive;
 *   `horizontalDist`/`verticalDist` are order-insensitive unless signed negative (literal or expression); `angle` preserves order.
 * - Replaces mutually exclusive pairs (`radius`<->`diameter`, `horizontal`<->`vertical`, `parallel`<->`perpendicular`<->`angle`).
 * - Preserves the existing constraint `id` when replacing in place.
 */
export function upsertParametricConstraint(
  existing: readonly ParametricConstraint[] | undefined,
  next: ParametricConstraint,
  paramValues?: Record<string, number>,
): ParametricConstraint[] {
  const list = existing ?? [];
  const isSizeDim = next.category === 'dimensional' && (next.kind === 'radius' || next.kind === 'diameter');
  const isOrientation = next.category === 'geometric' && (next.kind === 'horizontal' || next.kind === 'vertical');
  const isAngular = next.entityIds.length === 2 && isAngularRelationKind(next.kind);

  let replacedId: string | null = null;
  const filtered = list.filter((c) => {
    if (!samePointIndices(c.pointIndices, next.pointIndices)) return true;

    const exactSameKind = c.category === next.category && c.kind === next.kind;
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
        replacedId = replacedId ?? c.id;
        return false;
      }
      return true;
    }

    if (isSizeDim && c.category === 'dimensional' && (c.kind === 'radius' || c.kind === 'diameter')) {
      if (sameEntityTarget(c.entityIds, next.entityIds, false)) {
        replacedId = replacedId ?? c.id;
        return false;
      }
    }

    if (isOrientation && c.category === 'geometric' && (c.kind === 'horizontal' || c.kind === 'vertical')) {
      if (sameEntityTarget(c.entityIds, next.entityIds, false)) {
        replacedId = replacedId ?? c.id;
        return false;
      }
    }

    if (isAngular && c.entityIds.length === 2 && isAngularRelationKind(c.kind)) {
      if (sameEntityTarget(c.entityIds, next.entityIds, false)) {
        replacedId = replacedId ?? c.id;
        return false;
      }
    }

    return true;
  });

  const finalConstraint: ParametricConstraint = replacedId ? { ...next, id: replacedId } : next;
  return [...filtered, finalConstraint];
}

export interface SafeConstraintApplyOutcome {
  ok: boolean;
  doc: CadDocument;
  warning?: string;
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
export function tryApplyConstraintSafely(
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
      return { ok: false, doc, warning: `Cannot constrain entity on a hidden or frozen layer ("${ent.layer}").` };
    }
    if (isEntityLocked(ent, doc)) {
      return { ok: false, doc, warning: `Cannot constrain entity on locked layer "${ent.layer}". Unlock the layer first.` };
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
    const rawVal = exprClean || '50';
    if (paramClean) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(paramClean)) {
        return {
          ok: false,
          doc,
          warning: `Invalid parameter name "${paramClean}" (use letters, digits, or underscore starting with a letter).`,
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
          return { ok: false, doc, warning: `Parameter error: ${resolved.errors.join(' | ')}` };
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
    }
  }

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
        }
      : {}),
  };

  const removeSet = new Set(spec.removeConstraintIds ?? []);
  const baseConstraints = removeSet.size > 0 ? (doc.constraints ?? []).filter((c) => !removeSet.has(c.id)) : doc.constraints;
  const upsertedConstraints = upsertParametricConstraint(baseConstraints, constraint, resolvedValues);
  const finalConstraint = upsertedConstraints[upsertedConstraints.length - 1];
  const candidateDoc: CadDocument = {
    ...doc,
    ...(nextParams ? { parameters: nextParams } : {}),
    constraints: upsertedConstraints,
  };

  // A (re)defined parameter can drive other constraints too: solve the whole drawing then.
  const solved = solveConstraintsSafe(candidateDoc, {
    ...(nextParams === doc.parameters ? { scopeEntityIds: new Set(finalConstraint.entityIds) } : {}),
    minimalChange: anchorsForConstraints([finalConstraint]),
  });
  if (solved.rolledBack || !Number.isFinite(solved.maxError) || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
    const why = explainConstraintFailure(candidateDoc, [finalConstraint.id], spec.lang);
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

const SUGGEST_ORDER: Record<string, number> = { geometric: 0, fix: 1, dimensional: 2 };

/**
 * Explain why `withNew` (= `before` + the constraints in `newIds`) cannot be solved, in words a CAD user understands,
 * and find which EXISTING constraint(s) block it: each candidate is removed on its own and the system re-solved.
 */
export function explainConstraintFailure(
  withNew: CadDocument,
  newIds: readonly string[],
  lang?: AppLanguage,
  maxTrials = 40,
): ConstraintFailureExplanation {
  const newSet = new Set(newIds);
  const newCons = (withNew.constraints ?? []).filter((c) => newSet.has(c.id));
  const seeds = newCons.flatMap((c) => c.entityIds);
  const comp = extractConstraintComponent(withNew, seeds);
  const existing = comp.constraints.filter((c) => !newSet.has(c.id));
  const removable: ParametricConstraint[] = [];
  if (existing.length <= maxTrials) {
    for (const c of existing) {
      const trial: CadDocument = { ...withNew, constraints: (withNew.constraints ?? []).filter((x) => x.id !== c.id) };
      const solved = solveConstraintsSafe(trial, {
        scopeEntityIds: new Set(seeds),
        minimalChange: anchorsForConstraints(newCons),
      });
      if (!solved.rolledBack) removable.push(c);
    }
  }
  removable.sort((a, b) => {
    const ka = a.kind === 'fix' ? 'fix' : a.category;
    const kb = b.kind === 'fix' ? 'fix' : b.category;
    return (SUGGEST_ORDER[ka] ?? 3) - (SUGGEST_ORDER[kb] ?? 3);
  });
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
    message = paramMsg('unstable', undefined, lang);
  }
  return { message, removableIds: removable.map((c) => c.id) };
}
