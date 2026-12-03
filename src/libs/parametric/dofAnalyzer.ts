import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { evalParamExpr, resolveParameters } from './expressions';
import { solveConstraints, type SolveResult } from './solver';

export type EntityDofStatus = 'under' | 'full' | 'over';

export interface EntityDofReport {
  entityId: string;
  status: EntityDofStatus;
  initialDof: number;
  constrainedDof: number;
  remainingDof: number;
  constraintIds: string[];
}

export interface ParametricDofAnalysis {
  entities: Record<string, EntityDofReport>;
  totalDof: number;
  totalRemovedDof: number;
  underConstrainedIds: string[];
  fullyConstrainedIds: string[];
  overConstrainedIds: string[];
  conflictingConstraintIds: string[];
  redundantConstraintIds: string[];
  summary: string;
}

function entityBaseDof(e: CadEntity): number {
  switch (e.type) {
    case 'point': return 2;
    case 'line': return 4;
    case 'circle': return 3;
    case 'arc': return 5;
    case 'ellipse': return 5;
    case 'polyline': return Math.max(2, e.vertices.length * 2);
    case 'spline': return Math.max(4, e.points.length * 2);
    default: return 0;
  }
}

function constraintDofCost(c: ParametricConstraint, ent?: CadEntity): number {
  switch (c.kind) {
    case 'fix':
      if (!c.pointIndices || c.pointIndices.length === 0) {
        return ent ? entityBaseDof(ent) : 2;
      }
      return Math.min(ent ? entityBaseDof(ent) : 4, c.pointIndices.length * 2);
    case 'coincident': return 2;
    case 'concentric': return 2;
    case 'collinear': return 2;
    case 'symmetric': return 2;
    case 'parallel':
    case 'perpendicular':
    case 'horizontal':
    case 'vertical':
    case 'tangent':
    case 'smooth':
    case 'equal':
    case 'distance':
    case 'horizontalDist':
    case 'verticalDist':
    case 'radius':
    case 'diameter':
    case 'angle':
      return 1;
    default:
      return 1;
  }
}

/**
 * FR-019: Analyze 2D parametric degrees of freedom (DOF) across all constrained entities.
 * Classifies entities as under-constrained (blue), fully constrained (green), or over-constrained (red).
 */
export function analyzeParametricDof(doc: CadDocument): ParametricDofAnalysis {
  const constraints = doc.constraints ?? [];
  const entities: Record<string, EntityDofReport> = {};
  const entityMap = new Map(doc.entities.map((e) => [e.id, e]));

  // Track which entities participate in at least one constraint
  const perEntityConstraints = new Map<string, ParametricConstraint[]>();
  for (const c of constraints) {
    for (const id of c.entityIds) {
      if (!entityMap.has(id)) continue;
      if (!perEntityConstraints.has(id)) perEntityConstraints.set(id, []);
      perEntityConstraints.get(id)!.push(c);
    }
  }

  let totalDof = 0;
  let totalRemovedDof = 0;
  const underConstrainedIds: string[] = [];
  const fullyConstrainedIds: string[] = [];
  const overConstrainedIds: string[] = [];
  const conflictingConstraintIds: string[] = [];
  const redundantConstraintIds: string[] = [];

  // Resolve evaluated numeric targets using the EXACT same precedence as solver.ts:
  // expression -> parameterName -> targetValue
  const paramValues = resolveParameters(doc.parameters ?? []).values;
  const evalConstraintTarget = (c: ParametricConstraint): number | undefined => {
    if (c.expression && c.expression.trim()) {
      const ev = evalParamExpr(c.expression, paramValues);
      if (ev !== null && Number.isFinite(ev)) return ev;
      return undefined;
    }
    if (c.parameterName && Object.prototype.hasOwnProperty.call(paramValues, c.parameterName)) {
      const pv = paramValues[c.parameterName];
      if (Number.isFinite(pv)) return pv;
    }
    return c.targetValue;
  };

  // Deduplicate redundant/equivalent constraints while keeping entity+point bindings paired together
  // and preserving operand order for directional constraints!
  const SYMMETRIC_KINDS = new Set([
    'distance',
    'coincident',
    'parallel',
    'perpendicular',
    'equal',
    'concentric',
    'collinear',
    'tangent',
    'smooth',
  ]);
  const seenConstraintKeys = new Map<string, { first: ParametricConstraint; target?: number }>();
  const redundantSet = new Set<string>();
  const canonicalConstraintKey = (c: ParametricConstraint): string => {
    const pts = c.pointIndices ?? [];
    let tuples: string[];
    if (c.entityIds.length === 1 && pts.length > 1) {
      tuples = pts.map((pi) => `${c.entityIds[0]}#${pi}`);
    } else {
      tuples = c.entityIds.map((id, i) => `${id}#${pts[i] ?? ''}`);
    }
    if (SYMMETRIC_KINDS.has(c.kind)) {
      tuples = [...tuples].sort();
    } else if (c.kind === 'symmetric' && tuples.length >= 2) {
      const pair = [tuples[0], tuples[1]].sort();
      tuples = [...pair, ...tuples.slice(2)];
    }
    return `${c.kind}:${tuples.join('|')}`;
  };
  for (const c of constraints) {
    const key = canonicalConstraintKey(c);
    const target = evalConstraintTarget(c);
    const prev = seenConstraintKeys.get(key);
    if (!prev) {
      seenConstraintKeys.set(key, { first: c, target });
    } else if (
      prev.target !== undefined &&
      target !== undefined &&
      Math.abs(prev.target - target) > 1e-4
    ) {
      // Same entity/kind with differing evaluated target -> direct conflict!
      conflictingConstraintIds.push(prev.first.id, c.id);
    } else {
      // Exact duplicate/redundant constraint -> record as redundant, do NOT count extra DOF!
      redundantSet.add(c.id);
      redundantConstraintIds.push(c.id);
    }
  }

  // Identify entities completely anchored by a whole-entity `fix` constraint
  const fixedEntityIds = new Set<string>();
  for (const c of constraints) {
    if (c.kind === 'fix' && (!c.pointIndices || c.pointIndices.length === 0)) {
      for (const id of c.entityIds) {
        if (entityMap.has(id)) fixedEntityIds.add(id);
      }
    }
  }

  // Check for direct contradictions (e.g. horizontal + vertical on the SAME edge/point-pair, or conflicting radius/diameter targets)
  const hvScopeKey = (c: ParametricConstraint, ent: CadEntity): string => {
    if (c.entityIds.length <= 1) {
      if (ent.type === 'polyline') {
        const i0 = c.pointIndices?.[0] ?? 0;
        let i1 = c.pointIndices?.[1] ?? i0 + 1;
        if (ent.closed && i1 === ent.vertices.length) i1 = 0;
        return `single:${i0 <= i1 ? `${i0},${i1}` : `${i1},${i0}`}`;
      }
      if (ent.type === 'arc' || ent.type === 'spline') {
        const i0 = c.pointIndices?.[0] ?? 0;
        const i1 = c.pointIndices?.[1] ?? 1;
        return `single:${i0 <= i1 ? `${i0},${i1}` : `${i1},${i0}`}`;
      }
      return 'single:0,1';
    }
    const pts = c.pointIndices ?? [];
    return `pair:${c.entityIds.map((id, i) => `${id}#${pts[i] ?? ''}`).sort().join('|')}`;
  };

  for (const [eid, list] of perEntityConstraints.entries()) {
    const ent = entityMap.get(eid)!;
    const hvByScope = new Map<string, ParametricConstraint[]>();
    for (const c of list) {
      if (c.kind !== 'horizontal' && c.kind !== 'vertical') continue;
      const scope = hvScopeKey(c, ent);
      const arr = hvByScope.get(scope);
      if (arr) arr.push(c);
      else hvByScope.set(scope, [c]);
    }
    for (const group of hvByScope.values()) {
      const hasH = group.some((c) => c.kind === 'horizontal');
      const hasV = group.some((c) => c.kind === 'vertical');
      if (hasH && hasV) {
        for (const c of group) conflictingConstraintIds.push(c.id);
      }
    }
    const radiusDims = list.filter((c) => c.kind === 'radius' || c.kind === 'diameter');
    if (radiusDims.length > 1) {
      const vals = radiusDims
        .map((c) => {
          const tv = evalConstraintTarget(c);
          return c.kind === 'diameter' && tv !== undefined ? tv / 2 : tv;
        })
        .filter((v): v is number => v !== undefined);
      if (vals.length > 1 && vals.some((v) => Math.abs(v - vals[0]) > 1e-4)) {
        for (const c of radiusDims) conflictingConstraintIds.push(c.id);
      }
    }

    const initDof = entityBaseDof(ent);
    const isFixed = fixedEntityIds.has(eid);
    const hasConflict = list.some((c) => conflictingConstraintIds.includes(c.id));

    let roundedRemoved: number;
    let remaining: number;
    if (isFixed) {
      roundedRemoved = initDof;
      remaining = 0;
    } else {
      // Allocate ONLY non-redundant independent constraint DOF across free (non-fixed) participants
      let removed = 0;
      for (const c of list) {
        if (redundantSet.has(c.id)) continue;
        const freeParticipants = c.entityIds.filter((id) => entityMap.has(id) && !fixedEntityIds.has(id));
        const denom = Math.max(1, freeParticipants.length);
        const cost = constraintDofCost(c, denom === 1 ? ent : undefined);
        removed += cost / denom;
      }
      roundedRemoved = Math.round(removed * 100) / 100;
      remaining = Math.round((initDof - roundedRemoved) * 100) / 100;
    }

    let status: EntityDofStatus;
    if (hasConflict || remaining < -1e-6) {
      status = 'over';
      overConstrainedIds.push(eid);
    } else if (Math.abs(remaining) <= 1e-6) {
      status = 'full';
      fullyConstrainedIds.push(eid);
    } else {
      status = 'under';
      underConstrainedIds.push(eid);
    }

    entities[eid] = {
      entityId: eid,
      status,
      initialDof: initDof,
      constrainedDof: roundedRemoved,
      remainingDof: Math.max(0, remaining),
      constraintIds: list.map((c) => c.id),
    };
    totalDof += initDof;
    totalRemovedDof += Math.min(initDof, roundedRemoved);
  }

  const uniqueConflicts = [...new Set(conflictingConstraintIds)];
  const summary =
    perEntityConstraints.size === 0
      ? 'No parametric constraints active.'
      : `${fullyConstrainedIds.length} fully constrained, ${underConstrainedIds.length} under-constrained, ${overConstrainedIds.length} over-constrained${uniqueConflicts.length ? ` (${uniqueConflicts.length} conflicts)` : ''}${redundantConstraintIds.length ? ` (${redundantConstraintIds.length} redundant)` : ''}.`;

  return {
    entities,
    totalDof,
    totalRemovedDof: Math.round(totalRemovedDof * 100) / 100,
    underConstrainedIds,
    fullyConstrainedIds,
    overConstrainedIds,
    conflictingConstraintIds: uniqueConflicts,
    redundantConstraintIds,
    summary,
  };
}

export interface SafeSolveResult extends SolveResult {
  rolledBack: boolean;
  dof: ParametricDofAnalysis;
  warning?: string;
}

/**
 * FR-019: Snapshot-safe parametric solve that detects over-constrained contradictions or exploding coordinates
 * and rolls back cleanly instead of corrupting geometry.
 */
export function solveConstraintsSafe(
  doc: CadDocument,
  options?: { maxDisplacement?: number; maxIterations?: number },
): SafeSolveResult {
  const dof = analyzeParametricDof(doc);
  if (dof.conflictingConstraintIds.length > 0) {
    return {
      doc,
      converged: false,
      iterations: 0,
      maxError: Infinity,
      satisfiedCount: 0,
      totalCount: doc.constraints?.length ?? 0,
      rolledBack: true,
      dof,
      warning: `Conflicting constraints detected (${dof.conflictingConstraintIds.join(', ')}); geometry rolled back.`,
    };
  }

  const res = solveConstraints(doc, options?.maxIterations);
  const maxDisp = options?.maxDisplacement ?? 1e6;

  // Measure actual before -> after relative displacement AND reject any non-converged / contradictory solve
  const prevById = new Map(doc.entities.map((e) => [e.id, e]));
  let exploded = !Number.isFinite(res.maxError) || !res.converged;

  const entityPoints = (e: CadEntity): Array<[number, number]> => {
    if (e.type === 'line') return [[e.p1.x, e.p1.y], [e.p2.x, e.p2.y]];
    if (e.type === 'circle' || e.type === 'arc') return [[e.center.x, e.center.y], [e.radius, 0]];
    if (e.type === 'polyline') return e.vertices.map((v) => [v.x, v.y]);
    if (e.type === 'point') return [[e.position.x, e.position.y]];
    return [];
  };

  if (!exploded) {
    for (const e of res.doc.entities) {
      const afterPts = entityPoints(e);
      if (afterPts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
        exploded = true;
        break;
      }
      const prev = prevById.get(e.id);
      if (prev) {
        const beforePts = entityPoints(prev);
        for (let i = 0; i < Math.min(beforePts.length, afterPts.length); i++) {
          const d = Math.hypot(afterPts[i][0] - beforePts[i][0], afterPts[i][1] - beforePts[i][1]);
          if (!Number.isFinite(d) || d > maxDisp) {
            exploded = true;
            break;
          }
        }
      }
      if (exploded) break;
    }
  }

  if (exploded) {
    return {
      ...res,
      doc,
      converged: false,
      rolledBack: true,
      dof,
      warning: 'Solver produced unstable geometry; changes rolled back safely.',
    };
  }

  return {
    ...res,
    rolledBack: false,
    dof: analyzeParametricDof(res.doc),
  };
}
