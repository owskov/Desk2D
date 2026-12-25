/**
 * Adapts dimensional rules for STRETCH and LENGTHEN on constrained figures (stretch-bunden-plade).
 *
 * When a stretch or lengthen changes a dimensional rule whose target is a plain number (either directly on the rule
 * or through a single unshared plain-number variable such as `B = 200`), the rule/variable follows the new size and
 * the figure is re-solved with its origin held so holes and opposite edges follow without drifting the plate.
 * When the rule is driven by a formula/expression or a variable shared with other rules or parameters, nothing changes
 * and a plain explanation is returned.
 */
import type { Point2D } from '@geom/index';
import { arcEndpoints, dist } from '@geom/index';
import type { CadDocument, CadEntity, ParametricConstraint, UserParameter } from '../core/types';
import { readAppLanguage, trFmt, type AppLanguage } from '../core/i18n';
import { exprUsesVariable, resolveParameters } from './expressions';
import { computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';
import { boundFigureOf, GRIP_HOLD_PREFIX, lowerLeftCorner, type FigurePoint } from './figureOrigin';
import { constraintKindName, constraintValueText, paramMsg } from './parametricText';
import { cornersHold } from './sketchCorners';
import { extractConstraintComponent, resolveSingleConstraintPointPair } from './solver';
import { constraintUsesAny } from './variableDelete';
import { solveVariableChange } from './variableChange';

const SIZE_KINDS = new Set<ParametricConstraint['kind']>([
  'distance',
  'horizontalDist',
  'verticalDist',
  'radius',
  'diameter',
]);
const SAME = 1e-4;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLAIN_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export type BoundStretchResult =
  /** No constrained component was deformed (unconstrained drawing or rigid whole-figure translation). */
  | { kind: 'ordinary' }
  /** Pure numeric/variable rules updated and solved cleanly with the figure's origin held. */
  | { kind: 'applied'; doc: CadDocument; updates: string[]; message: string }
  /** Refused without modifying the drawing (formula, shared variable, fixed lock, or conflict). */
  | { kind: 'blocked'; message: string; blockerIds: string[] };

const isPlainNumber = (expr: string | undefined): boolean => {
  const t = expr?.trim() ?? '';
  return t !== '' && PLAIN_NUMBER_RE.test(t) && Number.isFinite(Number(t));
};

const cleanNumber = (v: number): number => Number(v.toPrecision(12));

function rulePoint(e: CadEntity, index: number): Point2D | undefined {
  switch (e.type) {
    case 'line': return index === 0 ? e.p1 : index === 1 ? e.p2 : undefined;
    case 'polyline': return e.vertices[index];
    case 'circle': case 'ellipse': return index === 2 ? e.center : undefined;
    case 'arc': {
      if (index === 2) return e.center;
      const ends = arcEndpoints(e);
      return index === 0 ? ends.start : index === 1 ? ends.end : undefined;
    }
    case 'point': return index === 0 ? e.position : undefined;
    default: return undefined;
  }
}

function entityPoints(e: CadEntity): Point2D[] {
  switch (e.type) {
    case 'line': return [e.p1, e.p2];
    case 'polyline': return e.vertices;
    case 'circle': return [e.center, { x: e.center.x + e.radius, y: e.center.y }];
    case 'arc': return [e.center, { x: e.center.x + e.radius, y: e.center.y }, { x: e.startAngle, y: e.endAngle }];
    case 'point': return [e.position];
    default: return [];
  }
}

function maxShiftEntity(a: CadEntity, b: CadEntity): number {
  const p = entityPoints(a);
  const q = entityPoints(b);
  if (p.length !== q.length) return Infinity;
  let m = 0;
  for (let i = 0; i < p.length; i++) m = Math.max(m, Math.hypot(p[i].x - q[i].x, p[i].y - q[i].y));
  return m;
}

function maxShiftDoc(a: CadDocument, b: CadDocument, ids: ReadonlySet<string>): number {
  const before = new Map(a.entities.map((e) => [e.id, e]));
  let m = 0;
  for (const e of b.entities) {
    if (!ids.has(e.id)) continue;
    const prev = before.get(e.id);
    if (prev) m = Math.max(m, maxShiftEntity(prev, e));
  }
  return m;
}

/** Measure the geometric quantity currently represented by dimensional constraint `c` in `doc`. */
function measureConstraint(doc: CadDocument, c: ParametricConstraint): number | null {
  const e1 = doc.entities.find((e) => e.id === c.entityIds[0]);
  if (!e1) return null;
  if (c.kind === 'radius') {
    return e1.type === 'circle' || e1.type === 'arc' ? e1.radius : null;
  }
  if (c.kind === 'diameter') {
    return e1.type === 'circle' || e1.type === 'arc' ? e1.radius * 2 : null;
  }
  if (c.kind !== 'distance' && c.kind !== 'horizontalDist' && c.kind !== 'verticalDist') return null;

  const id2 = c.entityIds[1];
  const e2 = id2 ? doc.entities.find((e) => e.id === id2) : e1;
  if (!e2) return null;
  let i = c.pointIndices?.[0];
  let j = c.pointIndices?.[1];
  if (!id2 || id2 === e1.id) {
    const pair = resolveSingleConstraintPointPair(e1, i, j);
    if (!pair) return null;
    [i, j] = pair;
  }
  if (i === undefined || j === undefined) return null;
  const p = rulePoint(e1, i);
  const q = rulePoint(e2, j);
  if (!p || !q) return null;
  if (c.kind === 'horizontalDist') return Math.abs(q.x - p.x);
  if (c.kind === 'verticalDist') return Math.abs(q.y - p.y);
  return dist(p, q);
}

function sidesKept(before: CadDocument, after: CadDocument): boolean {
  const a = new Map(before.entities.map((e) => [e.id, e]));
  const b = new Map(after.entities.map((e) => [e.id, e]));
  for (const c of before.constraints ?? []) {
    if (c.kind !== 'horizontalDist' && c.kind !== 'verticalDist') continue;
    const [id1, id2] = c.entityIds;
    const k = c.kind === 'horizontalDist' ? 'x' : 'y';
    const side = (m: Map<string, CadEntity>): number | undefined => {
      const e1 = m.get(id1);
      const e2 = m.get(id2 ?? id1);
      if (!e1 || !e2) return undefined;
      let i = c.pointIndices?.[0];
      let j = c.pointIndices?.[1];
      if (!id2 || id2 === id1) {
        const pair = resolveSingleConstraintPointPair(e1, i, j);
        if (!pair) return undefined;
        [i, j] = pair;
      }
      const p = i === undefined ? undefined : rulePoint(e1, i);
      const q = j === undefined ? undefined : rulePoint(e2, j);
      return p && q ? q[k] - p[k] : undefined;
    };
    const s0 = side(a);
    const s1 = side(b);
    if (s0 === undefined || s1 === undefined || Math.abs(s0) <= SAME) continue;
    if (Math.sign(s0) !== Math.sign(s1)) return false;
  }
  return true;
}

const isOutlineEntity = (e: CadEntity | undefined): boolean =>
  e?.type === 'line' || e?.type === 'polyline';

/**
 * Decide whether a dimensional constraint `c` was directly deformed by the stretch/lengthen.
 * Excludes attached-hole offset rules when the user stretched the plate outline rather than the hole itself
 * (those holes should follow the stretched edge at their existing offset).
 */
function isDirectlyStretchedDimension(
  c: ParametricConstraint,
  doc: CadDocument,
  stretchedIds: ReadonlySet<string>,
): boolean {
  if (c.category !== 'dimensional' || !SIZE_KINDS.has(c.kind)) return false;
  if (!c.entityIds.some((id) => stretchedIds.has(id))) return false;
  if (c.entityIds.length === 1 || c.entityIds[0] === c.entityIds[1]) return true;
  const e1 = doc.entities.find((e) => e.id === c.entityIds[0]);
  const e2 = doc.entities.find((e) => e.id === c.entityIds[1]);
  if (isOutlineEntity(e1) && isOutlineEntity(e2)) return true;
  // A hole/point attached to an outline: only treat the offset rule as stretched if the hole/point itself was in the stretch set.
  if (!isOutlineEntity(e1) && stretchedIds.has(c.entityIds[0])) return true;
  if (!isOutlineEntity(e2) && stretchedIds.has(c.entityIds[1])) return true;
  return false;
}

type TargetClassification =
  | { kind: 'direct-number' }
  | { kind: 'plain-var'; name: string; param: UserParameter }
  | { kind: 'shared-var'; name: string }
  | { kind: 'formula'; expr: string };

function classifyTarget(doc: CadDocument, c: ParametricConstraint): TargetClassification {
  const rawExpr = c.expression?.trim() ?? '';
  const varName =
    c.parameterName && IDENT_RE.test(c.parameterName)
      ? c.parameterName
      : IDENT_RE.test(rawExpr) && rawExpr.toLowerCase() !== 'pi'
        ? rawExpr
        : null;

  if (!varName) {
    if (!rawExpr || isPlainNumber(rawExpr)) return { kind: 'direct-number' };
    return { kind: 'formula', expr: rawExpr };
  }

  const params = doc.parameters ?? [];
  const param = params.find((p) => p.name === varName);
  if (!param) return { kind: 'formula', expr: varName };
  if (!isPlainNumber(param.expression)) {
    return { kind: 'formula', expr: `${varName} = ${param.expression.trim()}` };
  }

  const varSet = new Set([varName]);
  const usedByOtherConstraint = (doc.constraints ?? []).some((other) => other.id !== c.id && constraintUsesAny(other, varSet));
  const usedByOtherParam = params.some((other) => other.name !== varName && exprUsesVariable(other.expression, varName));
  if (usedByOtherConstraint || usedByOtherParam) {
    return { kind: 'shared-var', name: varName };
  }
  return { kind: 'plain-var', name: varName, param };
}

function dimensionLabel(c: ParametricConstraint, doc: CadDocument, lang: AppLanguage): string {
  return `"${constraintKindName(c.kind, lang)}${constraintValueText(c, doc)}"`;
}

/** Temporary point-fix hold on the figure's unstretched origin corner (same idea as `gripHoldRules`). */
function stretchOriginHold(
  before: CadDocument,
  stretched: CadDocument,
  entityIds: readonly string[],
): ParametricConstraint[] {
  const holds: ParametricConstraint[] = [];
  const seenFigures = new Set<string>();
  const beforeMap = new Map(before.entities.map((e) => [e.id, e]));
  const afterMap = new Map(stretched.entities.map((e) => [e.id, e]));

  for (const id of entityIds) {
    if (seenFigures.has(id)) continue;
    const figure = boundFigureOf(before, id);
    if (!figure?.origin) continue;
    for (const e of figure.entities) seenFigures.add(e.id);

    const movedPtKeys = new Set<string>();
    for (const e of figure.entities) {
      const a = beforeMap.get(e.id);
      const b = afterMap.get(e.id);
      if (!a || !b) continue;
      if (a.type === 'polyline' && b.type === 'polyline') {
        a.vertices.forEach((v, idx) => {
          const nv = b.vertices[idx];
          if (nv && Math.hypot(nv.x - v.x, nv.y - v.y) > SAME) movedPtKeys.add(`${e.id}:${idx}`);
        });
      } else if (a.type === 'line' && b.type === 'line') {
        if (Math.hypot(b.p1.x - a.p1.x, b.p1.y - a.p1.y) > SAME) movedPtKeys.add(`${e.id}:0`);
        if (Math.hypot(b.p2.x - a.p2.x, b.p2.y - a.p2.y) > SAME) movedPtKeys.add(`${e.id}:1`);
      }
    }

    const originKey = `${figure.origin.entityId}:${figure.origin.index}`;
    let hold: FigurePoint | null = figure.origin;
    if (movedPtKeys.has(originKey)) {
      hold = lowerLeftCorner(figure.entities, (p) => movedPtKeys.has(`${p.entityId}:${p.index}`));
    }
    if (hold) {
      holds.push({
        id: `${GRIP_HOLD_PREFIX}_stretch_${holds.length}`,
        category: 'geometric',
        kind: 'fix',
        entityIds: [hold.entityId],
        pointIndices: [hold.index],
        anchorPoints: [{ x: hold.at.x, y: hold.at.y }],
      });
    }
  }
  return holds;
}

/**
 * Adapt dimensional rules & solve after STRETCH or LENGTHEN.
 * `before`: original document. `stretched`: document after raw stretch/lengthen geometry edit.
 * `touchedIds`: entities whose geometry changed in `stretched`.
 */
export function adaptBoundStretch(
  before: CadDocument,
  stretched: CadDocument,
  touchedIds: ReadonlySet<string>,
  cmd: 'STRETCH' | 'LENGTHEN',
  lang: AppLanguage = readAppLanguage(),
): BoundStretchResult {
  const constraints = before.constraints ?? [];
  if (constraints.length === 0 || touchedIds.size === 0) return { kind: 'ordinary' };

  const comp = extractConstraintComponent(before, Array.from(touchedIds));
  if (comp.constraints.length === 0) return { kind: 'ordinary' };

  // Find directly stretched dimensional constraints whose measured value actually changed.
  const changedDims: Array<{ c: ParametricConstraint; oldVal: number; newVal: number }> = [];
  for (const c of comp.constraints) {
    if (!isDirectlyStretchedDimension(c, before, touchedIds)) continue;
    const oldVal = measureConstraint(before, c);
    const newVal = measureConstraint(stretched, c);
    if (oldVal === null || newVal === null) continue;
    if (Math.abs(newVal - oldVal) > SAME) {
      changedDims.push({ c, oldVal, newVal: cleanNumber(newVal) });
    }
  }

  // Check if the whole constrained component was moved rigidly (no dimensional rule changed and all geometric rules hold).
  const hasBoundFigure = Array.from(touchedIds).some((id) => Boolean(boundFigureOf(before, id)?.origin));
  if (changedDims.length === 0) {
    // Check whether every outline entity of the figure moved by the exact same delta (rigid move) or if a bound figure
    // edge was pulled while a dimension on another edge holds it (e.g. LENGTHEN on top edge while B is on bottom edge).
    if (!hasBoundFigure) return { kind: 'ordinary' };
    const holds = stretchOriginHold(before, stretched, Array.from(touchedIds));
    if (holds.length === 0) {
      // Every corner of the figure moved (whole-figure stretch = rigid move) — let ordinary stretch move it.
      return { kind: 'ordinary' };
    }
    const trial: CadDocument = { ...stretched, constraints: [...constraints, ...holds] };
    const scope = computeSolveScope(before, trial, touchedIds);
    const solved = solveConstraintsSafe(trial, scope);
    const cleaned: CadDocument = { ...solved.doc, constraints: before.constraints };
    if (!solved.rolledBack && sidesKept(before, cleaned) && cornersHold(before, cleaned) && maxShiftDoc(before, cleaned, comp.entityIds) > SAME) {
      return { kind: 'applied', doc: cleaned, updates: [], message: '' };
    }
    const dimIds = comp.constraints.filter((c) => c.category === 'dimensional').map((c) => c.id);
    const firstDim = comp.constraints.find((c) => c.category === 'dimensional');
    const reason = firstDim ? dimensionLabel(firstDim, before, lang) : paramMsg('editRejected', undefined, lang);
    return {
      kind: 'blocked',
      message: trFmt('{cmd}: Nothing changed — {rule} holds this edge.', { cmd, rule: reason }, lang),
      blockerIds: dimIds,
    };
  }

  // Validate every changed dimension before modifying anything.
  const nextParamsMap = new Map<string, UserParameter>((before.parameters ?? []).map((p) => [p.name, { ...p }]));
  const nextConstraintsMap = new Map<string, ParametricConstraint>(constraints.map((c) => [c.id, { ...c }]));
  const updates: string[] = [];
  const drivenConstraints: ParametricConstraint[] = [];

  for (const { c, newVal } of changedDims) {
    if (!Number.isFinite(newVal) || newVal <= 1e-6) {
      return {
        kind: 'blocked',
        message: paramMsg('collapseRejected', undefined, lang),
        blockerIds: [c.id],
      };
    }
    const cls = classifyTarget(before, c);
    if (cls.kind === 'formula') {
      return {
        kind: 'blocked',
        message: trFmt(
          '{cmd}: Nothing changed — {rule} is controlled by a formula ({expr}), so it cannot be stretched directly.',
          { cmd, rule: dimensionLabel(c, before, lang), expr: cls.expr },
          lang,
        ),
        blockerIds: [c.id],
      };
    }
    if (cls.kind === 'shared-var') {
      return {
        kind: 'blocked',
        message: trFmt(
          '{cmd}: Nothing changed — variable "{name}" in {rule} is shared with other rules, so it was left unchanged.',
          { cmd, name: cls.name, rule: dimensionLabel(c, before, lang) },
          lang,
        ),
        blockerIds: [c.id],
      };
    }
    if (cls.kind === 'plain-var') {
      nextParamsMap.set(cls.name, { ...cls.param, expression: String(newVal), value: newVal });
      const cur = nextConstraintsMap.get(c.id)!;
      const upd: ParametricConstraint = { ...cur, targetValue: newVal };
      nextConstraintsMap.set(c.id, upd);
      drivenConstraints.push(upd);
      updates.push(`${cls.name} = ${newVal}`);
    } else {
      const cur = nextConstraintsMap.get(c.id)!;
      const upd: ParametricConstraint = {
        ...cur,
        targetValue: newVal,
        ...(cur.expression !== undefined ? { expression: String(newVal) } : {}),
      };
      nextConstraintsMap.set(c.id, upd);
      drivenConstraints.push(upd);
      updates.push(`${constraintKindName(c.kind, lang)} = ${newVal}`);
    }
  }

  const resolvedParams = resolveParameters(Array.from(nextParamsMap.values())).resolved;
  const updatedConstraints = constraints.map((c) => nextConstraintsMap.get(c.id)!);

  // First try solving from the stretched geometry with the figure's unstretched origin held.
  const holds = stretchOriginHold(before, stretched, Array.from(touchedIds));
  const stretchedWithRules: CadDocument = {
    ...stretched,
    parameters: resolvedParams,
    constraints: [...updatedConstraints, ...holds],
  };
  const scope = computeSolveScope(before, stretchedWithRules, touchedIds);
  const solvedStretched = solveConstraintsSafe(stretchedWithRules, scope);
  const strippedStretched: CadDocument = { ...solvedStretched.doc, constraints: updatedConstraints };

  if (
    !solvedStretched.rolledBack &&
    sidesKept(before, strippedStretched) &&
    cornersHold(before, strippedStretched) &&
    changedDims.every(({ c, newVal }) => {
      const got = measureConstraint(strippedStretched, c);
      return got !== null && Math.abs(got - newVal) <= 1e-2;
    })
  ) {
    return {
      kind: 'applied',
      doc: strippedStretched,
      updates,
      message: trFmt('{cmd}: Updated {updates} and solved.', { cmd, updates: updates.join(', ') }, lang),
    };
  }

  // Fallback: solve via solveVariableChange (same exact anchor/corner solver as editing the variable in Parameters).
  const withUpdatedRules: CadDocument = {
    ...before,
    parameters: resolvedParams,
    constraints: updatedConstraints,
  };
  const fallback = solveVariableChange(before, withUpdatedRules, drivenConstraints, paramMsg('editRejected', undefined, lang), lang);
  if (
    fallback.ok &&
    sidesKept(before, fallback.doc) &&
    cornersHold(before, fallback.doc) &&
    changedDims.every(({ c, newVal }) => {
      const got = measureConstraint(fallback.doc, c);
      return got !== null && Math.abs(got - newVal) <= 1e-2;
    })
  ) {
    return {
      kind: 'applied',
      doc: fallback.doc,
      updates,
      message: trFmt('{cmd}: Updated {updates} and solved.', { cmd, updates: updates.join(', ') }, lang),
    };
  }

  return {
    kind: 'blocked',
    message: !fallback.ok ? `${cmd}: ${fallback.message}` : `${cmd}: ${paramMsg('editRejected', undefined, lang)}`,
    blockerIds: changedDims.map(({ c }) => c.id),
  };
}
