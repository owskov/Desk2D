/**
 * Re-solve the drawing after a variable got a new value (Parameters panel) or on "Re-solve all".
 *
 * A bound figure keeps its origin: without a Fix of the user's own its lower left corner stays where it is
 * (greb-paa-bundet-01). When a variable drives one OR several dimensional rules (e.g. a rectangle's width and a hole
 * centered at width/2, or two rectangles sharing a parameter), each connected sketch keeps its edge directions and
 * un-driven fillet radii during the solve — falling back to the raw user rules only if explicit user rules ask for a
 * skewed shape (parametrisk-rektangel-01).
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, DimensionEntity, ParametricConstraint } from '../core/types';
import { computeDimensionGeometry } from '../core/entityOps';
import type { AppLanguage } from '../core/i18n';
import { edgeOfRef, parallelWitnesses, syncAssociativeDimensions, syncAssociativeHatches } from './associative';
import { bulgeRadiusPerChord, polylineSegmentBulge, polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';
import { explainConstraintFailure } from './constraintHelpers';
import { solveConstraintsSafe } from './dofAnalyzer';
import { evalParamExpr, resolveParameters } from './expressions';
import { variableChangeAnchors } from './figureOrigin';
import { describeConstraint, paramLang, paramMsg } from './parametricText';
import { cornersHold, planCornerSolveForRules } from './sketchCorners';
import { updateRuleKeepingCorners } from './sketchDimension';
import {
  CONSTRAINT_SOLVE_TOLERANCE,
  extractConstraintComponent,
  resolveSingleConstraintPointPair,
  solveConstraints,
} from './solver';
import { localizeParamErrors } from './variableDelete';
import type { MinimalChangeAnchors } from './minimalSolver';

export type VariableChangeResult =
  | { ok: true; doc: CadDocument; note?: string }
  | { ok: false; message: string; removableId?: string };

/** Group `driven` constraints into disconnected constraint components so each shape solves & falls back independently. */
function groupDrivenByComponent(
  doc: CadDocument,
  driven: readonly ParametricConstraint[],
): ParametricConstraint[][] {
  if (driven.length <= 1) return driven.length ? [[...driven]] : [];
  const groups: ParametricConstraint[][] = [];
  const compOfEntity = new Map<string, number>();
  for (const c of driven) {
    let idx: number | undefined;
    for (const eid of c.entityIds) {
      const existing = compOfEntity.get(eid);
      if (existing !== undefined) {
        idx = existing;
        break;
      }
    }
    if (idx === undefined) {
      const comp = extractConstraintComponent(doc, c.entityIds);
      idx = groups.length;
      groups.push([]);
      for (const eid of comp.entityIds) compOfEntity.set(eid, idx);
      for (const eid of c.entityIds) compOfEntity.set(eid, idx);
    }
    groups[idx].push(c);
  }
  return groups;
}

/** Merge `plan.anchors.freeLengths` and `plan.keepDirections` into the base anchors for a multi-rule component solve. */
function mergePlanAnchors(
  base: MinimalChangeAnchors,
  plan: ReturnType<typeof planCornerSolveForRules>,
): MinimalChangeAnchors {
  const freeLengths = plan.anchors?.freeLengths ? [...plan.anchors.freeLengths] : undefined;
  const keepDirections = plan.keepDirections?.length ? [...plan.keepDirections] : undefined;
  if (!freeLengths && !keepDirections) return base;
  return {
    ...base,
    ...(freeLengths ? { freeLengths } : {}),
    ...(keepDirections ? { keepDirections } : {}),
  };
}

/**
 * `baseDoc` is the drawing before the change, `withParams` the same drawing with the new variable values, `driven` the
 * rules that use the changed variable (directly or through other variables).
 */
export function solveVariableChange(
  baseDoc: CadDocument,
  withParams: CadDocument,
  driven: readonly ParametricConstraint[],
  fallbackMessage: string,
  lang?: AppLanguage,
): VariableChangeResult {
  if (driven.length === 0) {
    return { ok: true, doc: withParams };
  }
  const groups = groupDrivenByComponent(baseDoc, driven);
  let curBase = baseDoc;
  let curDoc = withParams;
  let note: string | undefined;

  for (const compDriven of groups) {
    const anchors = variableChangeAnchors(curBase, compDriven);
    if (compDriven.length === 1 && compDriven[0].category === 'dimensional') {
      // One dimension in this sketch uses the variable: the same corner plan as placing or editing that dimension
      // (dc-maal-hjoerner-01), so ends that meet keep meeting and nothing changes when they cannot.
      const kept = updateRuleKeepingCorners(curDoc, compDriven[0].id, {}, lang, anchors);
      if (!kept.ok) {
        return {
          ok: false,
          message: kept.message,
          ...(kept.reason === 'failed' && kept.removableIds?.[0] ? { removableId: kept.removableIds[0] } : {}),
        };
      }
      curBase = kept.doc;
      curDoc = kept.doc;
      if (!note && kept.note) note = kept.note;
      continue;
    }

    // Several dimensions in this sketch use the variable (e.g. rectangle width + centered hole at width/2):
    // preserve edge directions & un-driven fillet radii first, falling back to raw user constraints if an explicit
    // user rule intentionally skews the figure.
    const plan = planCornerSolveForRules(curDoc, compDriven);
    const joined: CadDocument = plan.joins.length
      ? { ...curDoc, constraints: [...(curDoc.constraints ?? []), ...plan.joins] }
      : curDoc;
    const baseConstraints = joined.constraints ?? [];
    const scopeEntityIds = new Set([...plan.scope, ...compDriven.flatMap((c) => c.entityIds)]);
    const minimalChange = mergePlanAnchors(anchors, plan);

    let accepted: CadDocument | null = null;
    let openedCorner = false;
    let lastSolved: ReturnType<typeof solveConstraintsSafe> | null = null;

    const attempts: CadDocument[] = [];
    if (plan.temporary.length > 0) {
      attempts.push({ ...joined, constraints: [...baseConstraints, ...plan.temporary] });
    }
    attempts.push(joined);

    for (const candidate of attempts) {
      const solved = solveConstraintsSafe(candidate, { minimalChange, scopeEntityIds });
      lastSolved = solved;
      if (solved.rolledBack || !Number.isFinite(solved.maxError) || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
        continue;
      }
      if (!cornersHold(curBase, solved.doc)) {
        openedCorner = true;
        continue;
      }
      // Strip temporary direction/chord rules and re-sync associative dimensions/hatches on the kept constraint list.
      const stripped: CadDocument = { ...solved.doc, constraints: baseConstraints };
      accepted = syncAssociativeDimensions(syncAssociativeHatches(stripped));
      break;
    }

    if (!accepted) {
      if (openedCorner) {
        return { ok: false, message: paramMsg('dcCornerOpens', undefined, lang) };
      }
      const explained = explainConstraintFailure(curDoc, compDriven.map((c) => c.id), lang);
      return {
        ok: false,
        message: explained.message || lastSolved?.warning || fallbackMessage,
        ...(explained.removableIds[0] ? { removableId: explained.removableIds[0] } : {}),
      };
    }

    curBase = accepted;
    curDoc = accepted;
  }

  return { ok: true, doc: curDoc, ...(note ? { note } : {}) };
}

// ---------------------------------------------------------------------------
// Post-solve verification for "Re-solve all" (Point 3 of parametrisk-rektangel-01)
// ---------------------------------------------------------------------------

export interface SolvedDimensionMismatch {
  constraintId: string;
  expected: number;
  actual: number;
  reason: 'invalidParam' | 'geometry' | 'dimension';
}

export interface VerifyAndSolveAllResult {
  ok: boolean;
  doc: CadDocument;
  rolledBack: boolean;
  satisfiedCount: number;
  totalCount: number;
  mismatches: SolvedDimensionMismatch[];
  message: string;
}

function readEntityPoint(e: CadEntity | undefined, idx: number | undefined): Point2D | null {
  if (!e) return null;
  switch (e.type) {
    case 'point':
      return e.position;
    case 'line':
      return (idx ?? 0) === 1 ? e.p2 : e.p1;
    case 'circle':
    case 'ellipse':
      return e.center;
    case 'arc': {
      if (idx === 2) return e.center;
      const a = (idx ?? 0) === 1 ? e.endAngle : e.startAngle;
      return { x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) };
    }
    case 'polyline': {
      const i = idx ?? 0;
      return e.vertices[i] ? { x: e.vertices[i].x, y: e.vertices[i].y } : null;
    }
    default:
      return null;
  }
}

function defaultPtIndex(e: CadEntity | undefined): number {
  return e && (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse') ? 2 : 0;
}

/** Resolve the numeric target a dimensional constraint demands from `doc.parameters` (same precedence as solver.ts). */
export function resolveConstraintTargetValue(
  c: ParametricConstraint,
  values: Record<string, number>,
): number | undefined {
  if (c.expression?.trim()) {
    const v = evalParamExpr(c.expression, values);
    return v !== null && Number.isFinite(v) ? v : undefined;
  }
  if (c.parameterName && Object.hasOwn(values, c.parameterName)) {
    const v = values[c.parameterName];
    return Number.isFinite(v) ? v : undefined;
  }
  return c.targetValue !== undefined && Number.isFinite(c.targetValue) ? c.targetValue : undefined;
}

/** Measure the actual geometric value of a dimensional constraint directly from `doc.entities`. */
function measureActualConstraintGeometry(
  doc: CadDocument,
  c: ParametricConstraint,
  expected: number,
  entityMap: Map<string, CadEntity>,
): number | null {
  const [id0, id1] = c.entityIds;
  const e0 = entityMap.get(id0);
  if (!e0) return null;
  const e1 = id1 ? entityMap.get(id1) : undefined;
  if (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist') {
    if (c.parallelDistance) {
      const a = edgeOfRef(e0, { entityId: id0, pointRole: 'edge', vertexIndex: c.pointIndices?.[0] });
      const b = edgeOfRef(e1, { entityId: id1, pointRole: 'edge', vertexIndex: c.pointIndices?.[1] });
      return a && b ? parallelWitnesses(a, b)?.distance ?? null : null;
    }
    const pair = id1
      ? ([c.pointIndices?.[0] ?? defaultPtIndex(e0), c.pointIndices?.[1] ?? defaultPtIndex(e1)] as [number, number])
      : resolveSingleConstraintPointPair(e0, c.pointIndices?.[0], c.pointIndices?.[1]);
    if (!pair) return null;
    const p = readEntityPoint(e0, pair[0]);
    const q = readEntityPoint(e1 ?? e0, pair[1]);
    if (!p || !q) return null;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    if (c.kind === 'distance') return Math.hypot(dx, dy);
    const delta = c.kind === 'horizontalDist' ? dx : dy;
    return expected <= 0 ? delta : Math.abs(delta);
  }
  if (c.kind === 'radius' || c.kind === 'diameter') {
    let r: number | null = null;
    if (e0.type === 'circle' || e0.type === 'arc') {
      r = e0.radius;
    } else if (e0.type === 'polyline' && !id1) {
      const start = polylineSegmentStart(e0, c.pointIndices?.[0], c.pointIndices?.[1]);
      const bulge = polylineSegmentBulge(e0, c.pointIndices?.[0], c.pointIndices?.[1]);
      if (start >= 0 && bulge) {
        const p = e0.vertices[start];
        const q = e0.vertices[polylineSegmentEnd(e0, start)];
        if (p && q) r = Math.hypot(q.x - p.x, q.y - p.y) * bulgeRadiusPerChord(bulge);
      }
    }
    if (r === null) return null;
    return c.kind === 'diameter' ? 2 * r : r;
  }
  if (c.kind === 'angle') {
    const check = solveConstraints({ ...doc, constraints: [c] }, 0, 1e-4, { skipAssociativeSync: true });
    return check.converged ? expected : expected + check.maxError;
  }
  return null;
}

/** Check what numeric value a `DimensionEntity` displays on screen (`value` or explicit non-`<>` `textOverride`). */
function displayedDimensionValue(dim: DimensionEntity, doc: CadDocument): { value: number; hasStaticOverride: boolean } {
  const geom = computeDimensionGeometry(dim, doc);
  const ov = dim.textOverride?.trim();
  if (!ov || ov.includes('<>')) {
    return { value: geom.value, hasStaticOverride: false };
  }
  // Static text override (e.g. "160", "R15", "Ø30", "R?"): extract number if present, otherwise NaN (mismatch).
  const cleaned = ov.replace(/^[RØ⌀∠±\s]+/i, '').replace(/[°\s]+$/g, '').replace(',', '.');
  const parsed = cleaned !== '' ? Number(cleaned) : NaN;
  return { value: Number.isFinite(parsed) ? parsed : NaN, hasStaticOverride: true };
}

/**
 * Audit every dimensional constraint (and any linked `DimensionEntity`) in `doc` so "Re-solve all" can never claim
 * all constraints are satisfied when the geometry or displayed dimension number disagrees with the parameter.
 */
export function auditSolvedDimensions(doc: CadDocument): SolvedDimensionMismatch[] {
  const constraints = doc.constraints ?? [];
  if (constraints.length === 0) return [];
  const { values } = resolveParameters(doc.parameters ?? []);
  const entityMap = new Map(doc.entities.map((e) => [e.id, e]));
  const mismatches: SolvedDimensionMismatch[] = [];
  const precTol = Math.max(1e-3, Math.pow(10, -(doc.settings.precision ?? 2)) * 0.6);

  for (const c of constraints) {
    if (c.category !== 'dimensional') continue;
    const expected = resolveConstraintTargetValue(c, values);
    if (expected === undefined || !Number.isFinite(expected)) {
      mismatches.push({ constraintId: c.id, expected: NaN, actual: NaN, reason: 'invalidParam' });
      continue;
    }
    const tol = Math.max(1e-4, 1e-4 * Math.abs(expected));
    const actual = measureActualConstraintGeometry(doc, c, expected, entityMap);
    if (actual === null || !Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
      mismatches.push({ constraintId: c.id, expected, actual: actual ?? NaN, reason: 'geometry' });
      continue;
    }
    if (c.dimensionId) {
      const dim = entityMap.get(c.dimensionId);
      if (!dim || dim.type !== 'dimension') {
        mismatches.push({ constraintId: c.id, expected, actual: NaN, reason: 'dimension' });
        continue;
      }
      const geom = computeDimensionGeometry(dim, doc);
      const disp = displayedDimensionValue(dim, doc);
      const dispTol = disp.hasStaticOverride ? Math.max(tol, precTol) : tol;
      if (!Number.isFinite(geom.value) || Math.abs(geom.value - expected) > tol) {
        mismatches.push({ constraintId: c.id, expected, actual: geom.value, reason: 'dimension' });
        continue;
      }
      if (!Number.isFinite(disp.value) || Math.abs(disp.value - expected) > dispTol) {
        mismatches.push({ constraintId: c.id, expected, actual: disp.value, reason: 'dimension' });
        continue;
      }
    }
  }
  return mismatches;
}

/**
 * Full verified "Re-solve all" used by ParametersPanel:
 * 1. Rejects broken parameter formulas before solving.
 * 2. Preserves shape directions when solving unmet dimensional rules (so rectangles never skew).
 * 3. Runs `solveConstraintsSafe` and syncs associative dimensions/hatches.
 * 4. Independently audits every constraint residual AND displayed dimension against its parameter value; never reports
 *    all satisfied when any constraint, geometry, or displayed dimension disagrees.
 */
export function verifyAndSolveAll(doc: CadDocument, lang?: AppLanguage): VerifyAndSolveAllResult {
  const l = paramLang(lang);
  const constraints = doc.constraints ?? [];
  const totalCount = constraints.length;
  const { resolved, errors } = resolveParameters(doc.parameters ?? []);
  if (errors.length > 0) {
    return {
      ok: false,
      doc,
      rolledBack: true,
      satisfiedCount: 0,
      totalCount,
      mismatches: [],
      message: paramMsg('paramError', { errors: localizeParamErrors(errors, l) }, l),
    };
  }
  if (totalCount === 0) {
    return {
      ok: true,
      doc,
      rolledBack: false,
      satisfiedCount: 0,
      totalCount: 0,
      mismatches: [],
      message: paramMsg('resolveAll', { ok: 0, total: 0 }, l),
    };
  }

  // If any dimensional rule is currently unmet against the parameters, solve those components with direction
  // preservation first so an un-synced parameter never skews a rectangle during Re-solve all.
  let workDoc: CadDocument = { ...doc, parameters: resolved };
  const preMismatches = auditSolvedDimensions(workDoc);
  if (preMismatches.length > 0) {
    const unmetIds = new Set(preMismatches.map((m) => m.constraintId));
    const unmetRules = constraints.filter((c) => unmetIds.has(c.id));
    const guided = solveVariableChange(workDoc, workDoc, unmetRules, paramMsg('unstable', undefined, l), l);
    if (guided.ok) workDoc = guided.doc;
  }

  const res = solveConstraintsSafe(workDoc);
  if (res.rolledBack) {
    return {
      ok: false,
      doc,
      rolledBack: true,
      satisfiedCount: res.satisfiedCount,
      totalCount: res.totalCount,
      mismatches: [],
      message: res.warning ?? paramMsg('unstable', undefined, l),
    };
  }

  const finalDoc = syncAssociativeDimensions(syncAssociativeHatches({ ...res.doc, parameters: resolved }));
  const measured = solveConstraints(finalDoc, 0, CONSTRAINT_SOLVE_TOLERANCE, { skipAssociativeSync: true });
  const mismatches = auditSolvedDimensions(finalDoc);
  const mismatchIds = new Set(mismatches.map((m) => m.constraintId));
  const verifiedOk = Math.max(0, Math.min(measured.satisfiedCount, totalCount - mismatchIds.size));

  if (mismatches.length > 0) {
    const first = mismatches[0];
    const c = constraints.find((x) => x.id === first.constraintId);
    const prec = Math.max(0, Math.min(6, finalDoc.settings.precision ?? 2));
    const fmtVal = (v: number) => (Number.isFinite(v) ? String(Number(v.toFixed(prec))) : '?');
    const what = c ? describeConstraint(c, finalDoc, l) : first.constraintId;
    const message = paramMsg(
      'resolveMismatch',
      { ok: verifiedOk, total: totalCount, what, actual: fmtVal(first.actual), expected: fmtVal(first.expected) },
      l,
    );
    return {
      ok: false,
      doc: finalDoc,
      rolledBack: false,
      satisfiedCount: verifiedOk,
      totalCount,
      mismatches,
      message,
    };
  }

  if (!measured.converged || verifiedOk < totalCount) {
    const message = paramMsg('solverPartial', { ok: verifiedOk, total: totalCount, err: measured.maxError.toFixed(3) }, l);
    return {
      ok: false,
      doc: finalDoc,
      rolledBack: false,
      satisfiedCount: verifiedOk,
      totalCount,
      mismatches: [],
      message,
    };
  }

  return {
    ok: true,
    doc: finalDoc,
    rolledBack: false,
    satisfiedCount: totalCount,
    totalCount,
    mismatches: [],
    message: paramMsg('resolveAll', { ok: totalCount, total: totalCount }, l),
  };
}
