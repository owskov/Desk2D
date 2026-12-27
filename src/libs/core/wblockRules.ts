import type { CadDocument, ParametricConstraint, UserParameter } from './types';
import type { Point2D } from '@geom/index';
import { exprUsesVariable } from '@parametric/expressions';

/** Only the variables needed by the exported rules, including dependencies. Never export unrelated definitions. */
export function usedVariables(doc: CadDocument, rules: ParametricConstraint[]): UserParameter[] {
  const params = doc.parameters ?? [];
  const needed = new Set<string>();
  const pending = rules.map(c => c.expression || c.parameterName || '').filter(Boolean);
  while (pending.length) {
    const expr = pending.pop()!;
    for (const p of params) {
      if (needed.has(p.name) || !exprUsesVariable(expr, p.name)) continue;
      needed.add(p.name);
      if (p.expression) pending.push(p.expression);
    }
  }
  return params.filter(p => needed.has(p.name)).map(({ name, expression, value }) => ({ name, expression, value }));
}

export function wblockRules(doc: CadDocument, ids: ReadonlySet<string>, base: Point2D) {
  const constraints: ParametricConstraint[] = [];
  for (const c of doc.constraints ?? []) {
    const members = c.dimensionId ? [...c.entityIds, c.dimensionId] : c.entityIds;
    if (!members.every(id => ids.has(id))) continue;
    constraints.push(c.anchorPoints ? {
      ...c, anchorPoints: c.anchorPoints.map(p => ({ x: p.x - base.x, y: p.y - base.y })),
    } : c);
  }
  return { constraints, parameters: usedVariables(doc, constraints) };
}

/** Include cross-boundary rules, but do not warn about unrelated objects left behind. */
export function wblockLossCount(doc: CadDocument, exported: CadDocument, kept: number): number {
  const ids = new Set(exported.entities.map(e => e.id));
  const touched = doc.constraints?.filter(c => c.entityIds.some(id => ids.has(id)) || (c.dimensionId && ids.has(c.dimensionId)));
  return (touched?.length ?? 0) - kept;
}
