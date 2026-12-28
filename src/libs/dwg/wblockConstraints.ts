import type { CadDocument, CadEntity, ParametricConstraint } from '@core/types';
import { usedVariables } from '@core/wblockRules';
import { createId } from '@core/entityOps';
import { solveConstraints } from '@parametric/solver';
import { resolveParameters } from '@parametric/expressions';

const supported = (kind: unknown) =>
  kind === 'fix' || kind === 'distance' || kind === 'horizontalDist' || kind === 'verticalDist';

function satisfied(doc: CadDocument, rule: ParametricConstraint, entities: CadEntity[]): boolean {
  return solveConstraints({ ...doc, entities, constraints: [rule] }, 0, undefined, { skipAssociativeSync: true }).converged;
}

/** Use the actual DWG handles of native objects. No drawing-local ids or references outside the exported selection. */
export function wblockData(doc: CadDocument, handles: Map<string, string>) {
  const byId = new Map(doc.entities.map(e => [e.id, e]));
  const rules = (doc.constraints ?? []).filter(c => {
    if (!supported(c.kind) || !c.entityIds.every(id => handles.has(id)) || (c.dimensionId && !handles.has(c.dimensionId))) return false;
    // Do not count a stale rule as saved if the reader would reject it on reopening.
    return satisfied(doc, c, c.entityIds.map(id => byId.get(id)!));
  });
  return {
    variables: usedVariables(doc, rules),
    rules: rules.map(c => ({
      kind: c.kind, objects: c.entityIds.map(id => handles.get(id)), dimension: c.dimensionId && handles.get(c.dimensionId),
      pointIndices: c.pointIndices, anchorPoints: c.anchorPoints, targetValue: c.targetValue,
      expression: c.expression, parameterName: c.parameterName,
    })),
  };
}

/** A file may have been edited elsewhere. Only restore complete, well-formed rules that the geometry still satisfies. */
export function restoreWblockData(doc: CadDocument, data: unknown, byHandle: ReadonlyMap<string, CadEntity[]>): void {
  if (!data || typeof data !== 'object') return;
  const { rules, variables } = data as Partial<ReturnType<typeof wblockData>>;
  if (!Array.isArray(rules) || !rules.length || !Array.isArray(variables)) return;
  if (variables.some(p => !p || typeof p.name !== 'string' || typeof p.expression !== 'string' || !Number.isFinite(p.value))) return;
  const parameters = variables.map(({ name, expression, value }) => ({ name, expression, value }));
  if (resolveParameters(parameters).errors.length) return;
  const model = new Set(doc.entities);
  const object = (handle?: string) => {
    const matches = handle && byHandle.get(handle);
    return matches && matches.length === 1 && model.has(matches[0]) ? matches[0] : undefined;
  };
  const constraints: ParametricConstraint[] = [];
  for (const r of rules) {
    if (!r || !supported(r.kind) || !Array.isArray(r.objects) || !r.objects.length) continue;
    const objects = r.objects.map(object);
    if (objects.some(e => !e)) continue;
    const dim = object(r.dimension);
    if (r.dimension !== undefined && dim?.type !== 'dimension') continue;
    const { pointIndices, anchorPoints, targetValue, expression, parameterName } = r;
    if (pointIndices !== undefined && (!Array.isArray(pointIndices) || pointIndices.some(i => !Number.isSafeInteger(i) || i < 0))) continue;
    if (anchorPoints !== undefined && (r.kind !== 'fix' || !Array.isArray(anchorPoints) || !anchorPoints.length
      || anchorPoints.length !== pointIndices?.length || anchorPoints.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y)))) continue;
    if ((targetValue !== undefined && !Number.isFinite(targetValue)) || (expression !== undefined && typeof expression !== 'string')
      || (parameterName !== undefined && typeof parameterName !== 'string')) continue;
    if (r.kind !== 'fix' && (objects.length > 2 || (targetValue === undefined && !expression && !parameterName))) continue;
    const rule: ParametricConstraint = {
      id: createId('con'), category: r.kind === 'fix' ? 'geometric' : 'dimensional', kind: r.kind,
      entityIds: objects.map(e => e!.id), dimensionId: dim?.id, pointIndices,
      anchorPoints: anchorPoints?.map(({ x, y }) => ({ x, y })), targetValue, expression, parameterName,
    };
    if (satisfied({ ...doc, parameters }, rule, objects as CadEntity[])) constraints.push(rule);
  }
  doc.constraints = constraints;
  doc.parameters = usedVariables({ ...doc, parameters }, constraints);
}
