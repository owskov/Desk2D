import type { CadDocument, CadEntity, ParametricConstraint, PolylineEntity } from '../core/types';
import { isEntityLocked } from '../core/colors';
import { evalParamExpr, resolveParameters } from './expressions';
import {
  DEFAULT_PRIORITY_RELAX_ITER,
  extractConstraintComponent,
  hasCollapsedConstrainedEntity,
  hasCollapsedEntityGeometry,
  resolveCoincidentPointIndices,
  solveConstraints,
  type SolveOptions,
  type SolveResult,
} from './solver';
import { syncAssociativeDimensions, syncAssociativeHatches } from './associative';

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

  // Track which entities participate in at least one constraint (dedup self-constraints like [polyId, polyId])
  const perEntityConstraints = new Map<string, ParametricConstraint[]>();
  for (const c of constraints) {
    for (const id of new Set(c.entityIds)) {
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
  const conflictingSet = new Set<string>();
  const addConflictId = (id: string) => {
    if (!conflictingSet.has(id)) {
      conflictingSet.add(id);
      conflictingConstraintIds.push(id);
    }
  };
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
  const SINGLE_SEG_DEFAULT_KINDS = new Set([
    'horizontal',
    'vertical',
    'distance',
    'horizontalDist',
    'verticalDist',
    'angle',
  ]);
  const canonicalConstraintKey = (c: ParametricConstraint): string => {
    const pts = c.pointIndices ?? [];
    if (c.entityIds.length === 1 && SINGLE_SEG_DEFAULT_KINDS.has(c.kind)) {
      const ent = entityMap.get(c.entityIds[0]);
      if (ent?.type === 'polyline' || ent?.type === 'line') {
        const isDefaultSeg0 =
          pts.length === 0 ||
          (pts.length === 1 && pts[0] === 0) ||
          (pts.length >= 2 &&
            ((pts[0] === 0 && pts[1] === 1) ||
              ((c.kind === 'horizontal' || c.kind === 'vertical' || c.kind === 'distance') &&
                pts[0] === 1 &&
                pts[1] === 0)));
        if (isDefaultSeg0) {
          return `${c.kind}:${c.entityIds[0]}#0|${c.entityIds[0]}#1`;
        }
      }
    }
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
      addConflictId(prev.first.id);
      addConflictId(c.id);
    } else {
      // Exact duplicate/redundant constraint -> record as redundant, do NOT count extra DOF!
      redundantSet.add(c.id);
      redundantConstraintIds.push(c.id);
    }
  }

  // Identify entities completely anchored by a whole-entity `fix` constraint OR on a locked layer (matches solver.ts!)
  const fixedEntityIds = new Set<string>();
  for (const c of constraints) {
    if (c.kind === 'fix' && (!c.pointIndices || c.pointIndices.length === 0)) {
      for (const id of c.entityIds) {
        if (entityMap.has(id)) fixedEntityIds.add(id);
      }
    }
  }
  for (const e of doc.entities) {
    if (isEntityLocked(e, doc)) fixedEntityIds.add(e.id);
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
        for (const c of group) addConflictId(c.id);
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
        for (const c of radiusDims) addConflictId(c.id);
      }
    }

    const initDof = entityBaseDof(ent);
    const isFixed = fixedEntityIds.has(eid);
    const hasConflict = list.some((c) => conflictingSet.has(c.id));

    let roundedRemoved: number;
    let remaining: number;
    if (isFixed) {
      roundedRemoved = initDof;
      remaining = 0;
    } else {
      // Allocate ONLY non-redundant independent constraint DOF across unique free (non-fixed) participants
      let removed = 0;
      for (const c of list) {
        if (redundantSet.has(c.id)) continue;
        const freeParticipants = Array.from(new Set(c.entityIds)).filter(
          (id) => entityMap.has(id) && !fixedEntityIds.has(id),
        );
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

const SHARED_DOF_CACHE = new WeakMap<
  readonly CadEntity[],
  {
    layers: CadDocument['layers'];
    constraints: readonly ParametricConstraint[] | undefined;
    parameters: CadDocument['parameters'];
    result: ParametricDofAnalysis;
  }
>();

/**
 * Shared memoized DOF analysis keyed by `(doc.entities, doc.layers, doc.constraints, doc.parameters)`.
 * Survives camera pan/zoom and UI state updates with zero recomputation.
 */
export function getCachedParametricDof(doc: CadDocument): ParametricDofAnalysis {
  const entry = SHARED_DOF_CACHE.get(doc.entities);
  if (
    entry &&
    entry.layers === doc.layers &&
    entry.constraints === doc.constraints &&
    entry.parameters === doc.parameters
  ) {
    return entry.result;
  }
  const result = analyzeParametricDof(doc);
  SHARED_DOF_CACHE.set(doc.entities, {
    layers: doc.layers,
    constraints: doc.constraints,
    parameters: doc.parameters,
    result,
  });
  return result;
}

export interface SafeSolveResult extends SolveResult {
  rolledBack: boolean;
  /** True when the solver pass itself collapsed a previously non-degenerate line/polyline/circle/arc. */
  collapsedDuringSolve?: boolean;
  dof: ParametricDofAnalysis;
  warning?: string;
}

export interface PrioritySolveOutcome {
  result: SolveResult;
  collapsedDuringSolve: boolean;
}

/**
 * Shared prioritized parametric solver used identically by both `solveConstraintsSafe` (commit)
 * and live grip-drag preview (`CadCanvas`), guaranteeing preview === commit parity:
 *   1. Try prioritized Gauss-Seidel solve (`maxIter`, `tol`).
 *   2. If it did not converge and did not collapse geometry, retry prioritized with 2x budget
 *      so medium chains (e.g. 8–9 links) converge while preserving user drag intent.
 *   3. If still unconverged without collapsing, fall back to the classic unprioritized balanced solve.
 */
export function solveWithPriorityFallback(
  doc: CadDocument,
  maxIter = 160,
  tol = 1e-6,
  options?: SolveOptions,
  extraCollapseCheck?: (candidateDoc: CadDocument) => boolean,
): PrioritySolveOutcome {
  const prevById = new Map(doc.entities.map((e) => [e.id, e]));
  const hasAnyCollapse = (candidateDoc: CadDocument): boolean => {
    if (extraCollapseCheck?.(candidateDoc)) return true;
    for (const e of candidateDoc.entities) {
      const prev = prevById.get(e.id);
      if (prev && hasCollapsedEntityGeometry(prev, e, false)) return true;
    }
    return false;
  };

  let res = solveConstraints(
    doc,
    maxIter,
    tol,
    options?.priorityEntityIds && options.priorityEntityIds.size > 0
      ? options
      : options?.skipAssociativeSync
        ? { skipAssociativeSync: true }
        : undefined,
  );
  // Always scan for solver-induced collapses even when `res.converged` is false (e.g. a collapsed line
  // also causing `parallel`/`perpendicular`/`angle`/`collinear`/`smooth`/`tangent` to return Infinity).
  const collapsedDuringSolve = hasAnyCollapse(res.doc);

  if (!res.converged && !collapsedDuringSolve && options?.priorityEntityIds && options.priorityEntityIds.size > 0) {
    const extendedIter = maxIter * 2;
    const retry = solveConstraints(doc, extendedIter, tol, options);
    if (retry.converged && !hasAnyCollapse(retry.doc)) {
      res = retry;
    } else {
      const fallback = solveConstraints(
        doc,
        maxIter,
        tol,
        options.skipAssociativeSync ? { skipAssociativeSync: true } : undefined,
      );
      if (fallback.converged && !hasAnyCollapse(fallback.doc)) {
        res = fallback;
      }
    }
  }

  return { result: res, collapsedDuringSolve };
}

/**
 * Compute `priorityEntityIds` (modified existing entities) and `scopeEntityIds` (also including newly drawn
 * entities and entities of newly added/modified constraints) for component-scoped solving.
 * Returns empty options on parameter or unit changes so the whole drawing re-solves cleanly.
 */
function parametersChanged(prevDoc: CadDocument, nextDoc: CadDocument): boolean {
  const a = prevDoc.parameters ?? [];
  const b = nextDoc.parameters ?? [];
  if (a === b) return false;
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if (a[i].name !== b[i].name || a[i].expression !== b[i].expression || a[i].value !== b[i].value) {
      return true;
    }
  }
  return false;
}

export function computeSolveScope(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  explicitPriority?: ReadonlySet<string>,
): { fullSolve?: boolean; priorityEntityIds?: Set<string>; scopeEntityIds?: Set<string> } {
  if (parametersChanged(prevDoc, nextDoc) || prevDoc.settings.units !== nextDoc.settings.units) {
    return { fullSolve: true };
  }
  let priority: Set<string> | undefined = explicitPriority ? new Set(explicitPriority) : undefined;
  let scope: Set<string> | undefined = explicitPriority ? new Set(explicitPriority) : undefined;

  if (nextDoc.entities !== prevDoc.entities) {
    const prevMap = new Map(prevDoc.entities.map((e) => [e.id, e]));
    for (const ent of nextDoc.entities) {
      const prevEnt = prevMap.get(ent.id);
      if (!prevEnt) {
        if (!scope) scope = new Set();
        scope.add(ent.id);
      } else if (prevEnt !== ent) {
        if (!priority) priority = new Set();
        priority.add(ent.id);
        if (!scope) scope = new Set();
        scope.add(ent.id);
      }
    }
  }

  if (nextDoc.constraints !== prevDoc.constraints) {
    const prevCons = prevDoc.constraints ?? [];
    const nextCons = nextDoc.constraints ?? [];
    const prevConMap = new Map(prevCons.map((c) => [c.id, c]));
    const nextConIds = new Set<string>();
    for (const con of nextCons) {
      nextConIds.add(con.id);
      const prevCon = prevConMap.get(con.id);
      if (!prevCon || prevCon !== con) {
        for (const eid of con.entityIds) {
          if (!scope) scope = new Set();
          scope.add(eid);
        }
      }
    }
    // Also include surviving entities of removed constraints ONLY on pure constraint-removal edits
    // (when no entity geometry changed) so deleting a conflicting constraint heals its component,
    // without pulling detached untouched neighbors into a curve/topology edit solve!
    if (prevCons.length > 0 && nextDoc.entities === prevDoc.entities) {
      const nextEntIds = new Set(nextDoc.entities.map((e) => e.id));
      for (const prevCon of prevCons) {
        if (!nextConIds.has(prevCon.id)) {
          for (const eid of prevCon.entityIds) {
            if (nextEntIds.has(eid)) {
              if (!scope) scope = new Set();
              scope.add(eid);
            }
          }
        }
      }
    }
  }

  // Unlocking a layer allows previously pinned constrained entities on that layer to move & satisfy constraints.
  if (nextDoc.layers !== prevDoc.layers) {
    const prevLockedByName = new Map(prevDoc.layers.map((l) => [l.name.toLowerCase(), Boolean(l.locked)]));
    const unlockedLayers = new Set<string>();
    for (const layer of nextDoc.layers) {
      const key = layer.name.toLowerCase();
      if (prevLockedByName.get(key) === true && !layer.locked) {
        unlockedLayers.add(key);
      }
    }
    if (unlockedLayers.size > 0) {
      for (const ent of nextDoc.entities) {
        if (unlockedLayers.has(ent.layer.toLowerCase())) {
          if (!scope) scope = new Set();
          scope.add(ent.id);
        }
      }
    }
  }

  return {
    ...(priority && priority.size > 0 ? { priorityEntityIds: priority } : {}),
    ...(scope && scope.size > 0 ? { scopeEntityIds: scope } : {}),
  };
}

export const DEFAULT_MAX_SOLVE_DISPLACEMENT = 1e6;

const COMPACTABLE_POLY_CONSTRAINT_KINDS = new Set<ParametricConstraint['kind']>([
  'fix',
  'coincident',
  'horizontal',
  'vertical',
  'horizontalDist',
  'verticalDist',
  'distance',
  'angle',
  'parallel',
  'perpendicular',
  'equal',
  'collinear',
]);

const EDGE_PAIR_POLY_CONSTRAINT_KINDS = new Set<ParametricConstraint['kind']>([
  'angle',
  'parallel',
  'perpendicular',
  'equal',
  'collinear',
]);

const UNINDEXED_COINC_PAIR_CACHE = new WeakMap<CadEntity, WeakMap<CadEntity, [number, number]>>();
// Cache best pair when excluding one specific vertex index on an immutable partner (for dragging the coincident vertex itself!)
const EXCLUDED_COINC_A_CACHE = new WeakMap<
  CadEntity,
  WeakMap<CadEntity, Map<number, { i: number; j: number; dist: number }>>
>();
const EXCLUDED_COINC_B_CACHE = new WeakMap<
  CadEntity,
  WeakMap<CadEntity, Map<number, { i: number; j: number; dist: number }>>
>();

function getCachedExcludedCoincidentA(
  prev0: PolylineEntity,
  e1: PolylineEntity,
  excludeIdx: number,
): { i: number; j: number; dist: number } | null {
  if (prev0.vertices.length <= 1) return null;
  let byPartner = EXCLUDED_COINC_A_CACHE.get(prev0);
  if (!byPartner) {
    byPartner = new WeakMap();
    EXCLUDED_COINC_A_CACHE.set(prev0, byPartner);
  }
  let byIdx = byPartner.get(e1);
  if (!byIdx) {
    byIdx = new Map();
    byPartner.set(e1, byIdx);
  }
  const hit = byIdx.get(excludeIdx);
  if (hit) return hit;
  const [ai, aj] = resolveCoincidentPointIndices(prev0, e1, undefined, excludeIdx, undefined);
  if (ai === excludeIdx) return null;
  const p = prev0.vertices[ai];
  const q = e1.vertices[aj];
  if (!p || !q) return null;
  const d = Math.hypot(p.x - q.x, p.y - q.y);
  if (!Number.isFinite(d)) return null;
  const entry = { i: ai, j: aj, dist: d };
  byIdx.set(excludeIdx, entry);
  return entry;
}

function getCachedExcludedCoincidentB(
  e0: PolylineEntity,
  prev1: PolylineEntity,
  excludeIdx: number,
): { i: number; j: number; dist: number } | null {
  if (prev1.vertices.length <= 1) return null;
  let byPartner = EXCLUDED_COINC_B_CACHE.get(e0);
  if (!byPartner) {
    byPartner = new WeakMap();
    EXCLUDED_COINC_B_CACHE.set(e0, byPartner);
  }
  let byIdx = byPartner.get(prev1);
  if (!byIdx) {
    byIdx = new Map();
    byPartner.set(prev1, byIdx);
  }
  const hit = byIdx.get(excludeIdx);
  if (hit) return hit;
  const [ai, aj] = resolveCoincidentPointIndices(e0, prev1, undefined, undefined, excludeIdx);
  if (aj === excludeIdx) return null;
  const p = e0.vertices[ai];
  const q = prev1.vertices[aj];
  if (!p || !q) return null;
  const d = Math.hypot(p.x - q.x, p.y - q.y);
  if (!Number.isFinite(d)) return null;
  const entry = { i: ai, j: aj, dist: d };
  byIdx.set(excludeIdx, entry);
  return entry;
}

function getDeltaEntityPoint(e: CadEntity, idx: number): { x: number; y: number } | null {
  if (e.type === 'polyline') return e.vertices[idx] ?? null;
  if (e.type === 'line') return idx === 0 ? e.p1 : idx === 1 ? e.p2 : null;
  if (e.type === 'point') return idx === 0 ? e.position : null;
  if (e.type === 'circle') return idx === 2 ? e.center : null;
  if (e.type === 'spline') return idx === 0 ? (e.points[0] ?? null) : idx === 1 ? (e.points[e.points.length - 1] ?? null) : null;
  return null;
}

function findSingleMovedPolyVertex(prev: PolylineEntity, next: PolylineEntity): number {
  const n = prev.vertices.length;
  if (next.vertices.length !== n) return -1;
  let movedIdx = -1;
  for (let i = 0; i < n; i++) {
    const a = prev.vertices[i];
    const b = next.vertices[i];
    if (a !== b && (a.x !== b.x || a.y !== b.y)) {
      if (movedIdx !== -1) return -1;
      movedIdx = i;
    }
  }
  return movedIdx;
}

function resolveCachedUnindexedCoincident(
  e0: CadEntity,
  e1: CadEntity,
  pointIndices?: readonly number[],
  prevEntitiesById?: ReadonlyMap<string, CadEntity>,
): [number, number] {
  if (pointIndices && pointIndices.length > 0) {
    return resolveCoincidentPointIndices(e0, e1, pointIndices);
  }
  let inner = UNINDEXED_COINC_PAIR_CACHE.get(e0);
  const hit = inner?.get(e1);
  if (hit) return hit;

  // Exact single-vertex delta fast-path for interactive grip drags on a large polyline:
  // If `e0` (or `e1`) differs from its pre-drag snapshot at only 1 vertex `mIdx !== prevBest`,
  // every other pair `(i, j)` has the identical distance as in `(prev0, prev1)`, so checking ONLY
  // `mIdx` against the unchanged partner is 100% mathematically identical to full closestIndices!
  if (prevEntitiesById && e0.id !== e1.id) {
    const prev0 = prevEntitiesById.get(e0.id);
    const prev1 = prevEntitiesById.get(e1.id);
    if (prev0 && prev1) {
      let deltaPair: [number, number] | null = null;
      if (e0 !== prev0 && e1 === prev1 && e0.type === 'polyline' && prev0.type === 'polyline' && e1.type === 'polyline') {
        const mIdx = findSingleMovedPolyVertex(prev0, e0);
        if (mIdx >= 0) {
          const [prevI, prevJ] = resolveCachedUnindexedCoincident(prev0, prev1);
          const mPt = e0.vertices[mIdx];
          if (mPt && Number.isFinite(mPt.x) && Number.isFinite(mPt.y)) {
            let baseI = prevI;
            let baseJ = prevJ;
            let baseDist = NaN;
            if (mIdx !== prevI) {
              const pPrev = prev0.vertices[prevI];
              const qPrev = e1.vertices[prevJ];
              if (pPrev && qPrev) baseDist = Math.hypot(pPrev.x - qPrev.x, pPrev.y - qPrev.y);
            } else {
              // Dragging the coincident vertex itself: reuse cached best pair excluding `mIdx`!
              const excl = getCachedExcludedCoincidentA(prev0, e1, mIdx);
              if (excl) {
                baseI = excl.i;
                baseJ = excl.j;
                baseDist = excl.dist;
              }
            }
            if (Number.isFinite(baseDist)) {
              if (baseDist === 0 && baseI < mIdx) {
                deltaPair = [baseI, baseJ];
              } else {
                let bestD = baseDist;
                let bestI = baseI;
                let bestJ = baseJ;
                const verts1 = e1.vertices;
                for (let j = 0; j < verts1.length; j++) {
                  const q = verts1[j];
                  const d = Math.hypot(mPt.x - q.x, mPt.y - q.y);
                  if (d < bestD || (d === bestD && (mIdx < bestI || (mIdx === bestI && j < bestJ)))) {
                    bestD = d;
                    bestI = mIdx;
                    bestJ = j;
                  }
                }
                deltaPair = [bestI, bestJ];
              }
            }
          }
        }
      } else if (e1 !== prev1 && e0 === prev0 && e1.type === 'polyline' && prev1.type === 'polyline' && e0.type === 'polyline') {
        const mIdx = findSingleMovedPolyVertex(prev1, e1);
        if (mIdx >= 0) {
          const [prevI, prevJ] = resolveCachedUnindexedCoincident(prev0, prev1);
          const mPt = e1.vertices[mIdx];
          if (mPt && Number.isFinite(mPt.x) && Number.isFinite(mPt.y)) {
            let baseI = prevI;
            let baseJ = prevJ;
            let baseDist = NaN;
            if (mIdx !== prevJ) {
              const pPrev = e0.vertices[prevI];
              const qPrev = prev1.vertices[prevJ];
              if (pPrev && qPrev) baseDist = Math.hypot(pPrev.x - qPrev.x, pPrev.y - qPrev.y);
            } else {
              const excl = getCachedExcludedCoincidentB(e0, prev1, mIdx);
              if (excl) {
                baseI = excl.i;
                baseJ = excl.j;
                baseDist = excl.dist;
              }
            }
            if (Number.isFinite(baseDist)) {
              if (baseDist === 0 && baseI === 0 && baseJ < mIdx) {
                deltaPair = [baseI, baseJ];
              } else {
                let bestD = baseDist;
                let bestI = baseI;
                let bestJ = baseJ;
                const verts0 = e0.vertices;
                for (let i = 0; i < verts0.length; i++) {
                  const p = verts0[i];
                  const d = Math.hypot(p.x - mPt.x, p.y - mPt.y);
                  if (d < bestD || (d === bestD && (i < bestI || (i === bestI && mIdx < bestJ)))) {
                    bestD = d;
                    bestI = i;
                    bestJ = mIdx;
                  }
                }
                deltaPair = [bestI, bestJ];
              }
            }
          }
        }
      } else if (
        (e0 !== prev0 && e1 === prev1 && e0.type === 'polyline' && prev0.type === 'polyline') ||
        (e1 !== prev1 && e0 === prev0 && e1.type === 'polyline' && prev1.type === 'polyline')
      ) {
        // One side is a non-polyline (point/line/circle) and the moved side is a large polyline
        const movedIsFirst = e0 !== prev0;
        const mPoly = (movedIsFirst ? e0 : e1) as PolylineEntity;
        const pPoly = (movedIsFirst ? prev0 : prev1) as PolylineEntity;
        const other = movedIsFirst ? e1 : e0;
        const mIdx = findSingleMovedPolyVertex(pPoly, mPoly);
        if (mIdx >= 0) {
          const [prevI, prevJ] = resolveCachedUnindexedCoincident(prev0, prev1);
          const prevPolyIdx = movedIsFirst ? prevI : prevJ;
          const prevOtherIdx = movedIsFirst ? prevJ : prevI;
          const otherPt = getDeltaEntityPoint(other, prevOtherIdx);
          if (mIdx !== prevPolyIdx && otherPt) {
            const pPrev = pPoly.vertices[prevPolyIdx];
            const mPt = mPoly.vertices[mIdx];
            if (pPrev && mPt && Number.isFinite(mPt.x) && Number.isFinite(mPt.y)) {
              const prevDist = Math.hypot(pPrev.x - otherPt.x, pPrev.y - otherPt.y);
              const dMoved = Math.hypot(mPt.x - otherPt.x, mPt.y - otherPt.y);
              if (Number.isFinite(prevDist) && Number.isFinite(dMoved) && (other.type === 'point' || other.type === 'circle')) {
                const candI = movedIsFirst ? mIdx : prevOtherIdx;
                const candJ = movedIsFirst ? prevOtherIdx : mIdx;
                deltaPair =
                  dMoved < prevDist || (dMoved === prevDist && (candI < prevI || (candI === prevI && candJ < prevJ)))
                    ? [candI, candJ]
                    : [prevI, prevJ];
              }
            }
          }
        }
      }
      if (deltaPair) {
        if (!inner) {
          inner = new WeakMap<CadEntity, [number, number]>();
          UNINDEXED_COINC_PAIR_CACHE.set(e0, inner);
        }
        inner.set(e1, deltaPair);
        return deltaPair;
      }
    }
  }

  const pair = resolveCoincidentPointIndices(e0, e1);
  if (!inner) {
    inner = new WeakMap<CadEntity, [number, number]>();
    UNINDEXED_COINC_PAIR_CACHE.set(e0, inner);
  }
  inner.set(e1, pair);
  return pair;
}

export interface CompactedPolySolveSet {
  entities: CadEntity[];
  constraints: ParametricConstraint[];
  polyIndexMaps: Map<string, Map<number, number>>;
  originalPolys: Map<string, PolylineEntity>;
  totalVerts: number;
  exceededVerts: boolean;
}

/**
 * Compact large polylines (>64 vertices) down to only their constrained vertices and immediate
 * incident neighbors (`idx - 1`, `idx`, `idx + 1`), inserting far unreferenced sentinel vertices
 * across index gaps so non-adjacent vertices never form phantom collapsing edges.
 * Used identically by preview probes, commit inference validation, and `solveConstraintsSafe`.
 */
export function compactPolylinesForSolve(
  entities: readonly CadEntity[],
  constraints: readonly ParametricConstraint[],
  options?: {
    extraPolyRefs?: ReadonlyArray<{ entityId: string; pointIndex: number }>;
    maxVerts?: number;
    minVerticesToCompact?: number;
    prevEntitiesById?: ReadonlyMap<string, CadEntity>;
  },
): CompactedPolySolveSet {
  const minVerts = options?.minVerticesToCompact ?? 64;
  const maxVerts = options?.maxVerts;
  const entityById = new Map<string, CadEntity>();
  let hasLargePoly = false;
  for (const ent of entities) {
    entityById.set(ent.id, ent);
    if (ent.type === 'polyline' && ent.vertices.length > minVerts) {
      hasLargePoly = true;
    }
  }

  const polyIndexMaps = new Map<string, Map<number, number>>();
  const originalPolys = new Map<string, PolylineEntity>();

  if (!hasLargePoly) {
    let totalVerts = 0;
    let exceededVerts = false;
    for (const ent of entities) {
      totalVerts +=
        ent.type === 'polyline'
          ? ent.vertices.length
          : ent.type === 'spline'
            ? ent.points.length
            : ent.type === 'point'
              ? 1
              : 2;
      if (maxVerts !== undefined && totalVerts > maxVerts) {
        exceededVerts = true;
        break;
      }
    }
    return {
      entities: entities as CadEntity[],
      constraints: constraints as ParametricConstraint[],
      polyIndexMaps,
      originalPolys,
      totalVerts,
      exceededVerts,
    };
  }

  const polyRefIndices = new Map<string, Set<number>>();
  const nonCompactablePolys = new Set<string>();
  const addPolyRef = (eid: string, idx: number) => {
    let s = polyRefIndices.get(eid);
    if (!s) {
      s = new Set<number>();
      polyRefIndices.set(eid, s);
    }
    s.add(idx);
  };

  if (options?.extraPolyRefs) {
    for (const ref of options.extraPolyRefs) {
      const ent = entityById.get(ref.entityId);
      if (!ent || ent.type !== 'polyline' || ent.vertices.length <= minVerts) continue;
      if (ref.pointIndex < 0 || ref.pointIndex >= ent.vertices.length) {
        nonCompactablePolys.add(ref.entityId);
      } else {
        addPolyRef(ref.entityId, ref.pointIndex);
      }
    }
  }

  const resolvedCoincMap = new Map<string, [number, number]>();
  for (const c of constraints) {
    const compactKind = COMPACTABLE_POLY_CONSTRAINT_KINDS.has(c.kind);
    const isUnindexedTwoEntCoinc =
      c.kind === 'coincident' && c.entityIds.length >= 2 && (!c.pointIndices || c.pointIndices.length < 2);
    const isTwoEntityEdge = c.entityIds.length === 2 && EDGE_PAIR_POLY_CONSTRAINT_KINDS.has(c.kind);

    let resolvedPair: [number, number] | undefined;
    if (isUnindexedTwoEntCoinc) {
      const e0 = entityById.get(c.entityIds[0]);
      const e1 = entityById.get(c.entityIds[1]);
      if (
        e0 &&
        e1 &&
        ((e0.type === 'polyline' && e0.vertices.length > minVerts) ||
          (e1.type === 'polyline' && e1.vertices.length > minVerts))
      ) {
        // Resolve unindexed 2-entity coincident ONCE via cached dual-tree `resolveCoincidentPointIndices`
        // (matching solver.ts 1:1) so unchanged or single-vertex-moved large polyline pairs resolve in <1 ms!
        resolvedPair = resolveCachedUnindexedCoincident(e0, e1, c.pointIndices, options?.prevEntitiesById);
        resolvedCoincMap.set(c.id, resolvedPair);
      }
    }

    for (let slot = 0; slot < c.entityIds.length; slot++) {
      const eid = c.entityIds[slot];
      const ent = entityById.get(eid);
      if (!ent || ent.type !== 'polyline' || ent.vertices.length <= minVerts) continue;
      if (!compactKind || (isUnindexedTwoEntCoinc && (!resolvedPair || slot >= 2))) {
        nonCompactablePolys.add(eid);
        continue;
      }
      if (c.kind === 'fix') continue;
      if (c.entityIds.length === 1) {
        const i0 = c.pointIndices?.[0] ?? 0;
        let i1 = c.pointIndices?.[1] ?? i0 + 1;
        if (ent.closed && i1 === ent.vertices.length) i1 = 0;
        if (i0 < 0 || i0 >= ent.vertices.length || i1 < 0 || i1 >= ent.vertices.length) {
          nonCompactablePolys.add(eid);
          continue;
        }
        addPolyRef(eid, i0);
        addPolyRef(eid, i1);
      } else {
        const idx = (resolvedPair ? resolvedPair[slot] : c.pointIndices?.[slot]) ?? 0;
        if (isTwoEntityEdge) {
          // 2-entity edge constraints address consecutive edge (idx, idx + 1) in compactVerts.
          if (idx < 0 || idx + 1 >= ent.vertices.length) {
            nonCompactablePolys.add(eid);
            continue;
          }
          addPolyRef(eid, idx);
          addPolyRef(eid, idx + 1);
        } else {
          if (idx < 0 || idx >= ent.vertices.length) {
            nonCompactablePolys.add(eid);
            continue;
          }
          addPolyRef(eid, idx);
        }
      }
    }
  }

  const compEntities: CadEntity[] = [];
  let totalVerts = 0;
  let exceededVerts = false;
  for (const ent of entities) {
    if (ent.type === 'polyline' && ent.vertices.length > minVerts && !nonCompactablePolys.has(ent.id)) {
      const rawRefs = polyRefIndices.get(ent.id);
      const expandedRefs = new Set<number>();
      if (rawRefs && rawRefs.size > 0) {
        for (const idx of rawRefs) {
          expandedRefs.add(idx);
          if (idx > 0) expandedRefs.add(idx - 1);
          if (idx + 1 < ent.vertices.length) expandedRefs.add(idx + 1);
        }
      } else {
        expandedRefs.add(0);
      }
      const sortedRefs = Array.from(expandedRefs).sort((a, b) => a - b);
      let finiteSafe = true;
      for (const oldIdx of sortedRefs) {
        const v = ent.vertices[oldIdx];
        if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y) || Math.abs(v.x) > 1e12 || Math.abs(v.y) > 1e12) {
          finiteSafe = false;
          break;
        }
      }
      if (finiteSafe) {
        const remap = new Map<number, number>();
        const compactVerts: PolylineEntity['vertices'] = [];
        let prevOldIdx = -1;
        for (const oldIdx of sortedRefs) {
          if (prevOldIdx !== -1 && oldIdx > prevOldIdx + 1) {
            const prevV = ent.vertices[prevOldIdx];
            const nextV = ent.vertices[oldIdx];
            const pad = Math.max(1e4, Math.hypot(prevV.x - nextV.x, prevV.y - nextV.y));
            compactVerts.push({
              x: Math.max(prevV.x, nextV.x) + pad,
              y: Math.max(prevV.y, nextV.y) + pad,
              bulge: 0,
            });
          }
          remap.set(oldIdx, compactVerts.length);
          compactVerts.push(ent.vertices[oldIdx]);
          prevOldIdx = oldIdx;
        }
        polyIndexMaps.set(ent.id, remap);
        originalPolys.set(ent.id, ent);
        compEntities.push({ ...ent, vertices: compactVerts, closed: false });
        totalVerts += compactVerts.length;
      } else {
        compEntities.push(ent);
        totalVerts += ent.vertices.length;
      }
    } else {
      compEntities.push(ent);
      totalVerts +=
        ent.type === 'polyline'
          ? ent.vertices.length
          : ent.type === 'spline'
            ? ent.points.length
            : ent.type === 'point'
              ? 1
              : 2;
    }
    if (maxVerts !== undefined && totalVerts > maxVerts) {
      exceededVerts = true;
      break;
    }
  }

  if (exceededVerts || polyIndexMaps.size === 0) {
    return {
      entities: compEntities,
      constraints: constraints as ParametricConstraint[],
      polyIndexMaps,
      originalPolys,
      totalVerts,
      exceededVerts,
    };
  }

  const remappedConstraints = constraints.map((c): ParametricConstraint => {
    if (c.kind === 'fix') return c;
    if (!c.entityIds.some((eid) => polyIndexMaps.has(eid))) return c;
    if (c.entityIds.length === 1) {
      const eid = c.entityIds[0];
      const remap = polyIndexMaps.get(eid);
      if (!remap) return c;
      const orig = originalPolys.get(eid)!;
      const i0 = c.pointIndices?.[0] ?? 0;
      let i1 = c.pointIndices?.[1] ?? i0 + 1;
      if (orig.closed && i1 === orig.vertices.length) i1 = 0;
      return { ...c, pointIndices: [remap.get(i0) ?? 0, remap.get(i1) ?? 0] };
    }
    const baseIndices = resolvedCoincMap.get(c.id) ?? c.pointIndices;
    const nextIdx = c.entityIds.map((eid, slot) => {
      const remap = polyIndexMaps.get(eid);
      if (remap) {
        const raw = baseIndices?.[slot] ?? 0;
        return remap.get(raw) ?? raw;
      }
      const ent = entityById.get(eid);
      const defaultIdx = ent && (ent.type === 'circle' || ent.type === 'arc') ? 2 : 0;
      return baseIndices?.[slot] ?? defaultIdx;
    });
    return { ...c, pointIndices: nextIdx };
  });

  return {
    entities: compEntities,
    constraints: remappedConstraints,
    polyIndexMaps,
    originalPolys,
    totalVerts,
    exceededVerts: false,
  };
}

/** Check whether any compacted closed polyline collapsed its wrap-around closing edge `(n-1, 0)`. */
export function hasCompactedClosingEdgeCollapse(
  compacted: CompactedPolySolveSet,
  solvedEntities: readonly CadEntity[],
  strictOnly = false,
): boolean {
  if (compacted.originalPolys.size === 0) return false;
  let solvedById: Map<string, CadEntity> | null = null;
  for (const [eid, orig] of compacted.originalPolys.entries()) {
    if (!orig.closed || orig.vertices.length < 2) continue;
    const remap = compacted.polyIndexMaps.get(eid);
    const n = orig.vertices.length;
    if (!remap || (!remap.has(0) && !remap.has(n - 1))) continue;
    if (!solvedById) solvedById = new Map(solvedEntities.map((e) => [e.id, e]));
    const solved = solvedById.get(eid);
    if (!solved || solved.type !== 'polyline') continue;
    const pFirst = orig.vertices[0];
    const pLast = orig.vertices[n - 1];
    const sFirst = remap.has(0) ? (solved.vertices[remap.get(0)!] ?? pFirst) : pFirst;
    const sLast = remap.has(n - 1) ? (solved.vertices[remap.get(n - 1)!] ?? pLast) : pLast;
    const pLen = Math.hypot(pFirst.x - pLast.x, pFirst.y - pLast.y);
    const nLen = Math.hypot(sFirst.x - sLast.x, sFirst.y - sLast.y);
    if (pLen > 1e-6 && nLen < 1e-6) return true;
    if (!strictOnly && pLen > 1e-4 && nLen < Math.min(1e-4, pLen * 1e-3)) return true;
  }
  return false;
}

/** Write solved vertices of compacted polylines back onto the original full-resolution polylines. */
export function expandCompactedPolylines(
  compacted: CompactedPolySolveSet,
  solvedEntities: readonly CadEntity[],
): CadEntity[] {
  if (compacted.originalPolys.size === 0) return solvedEntities as CadEntity[];
  return solvedEntities.map((e) => {
    const orig = compacted.originalPolys.get(e.id);
    if (!orig || e.type !== 'polyline') return e;
    const remap = compacted.polyIndexMaps.get(e.id);
    if (!remap) return orig;
    let changed = false;
    for (const [oldIdx, newIdx] of remap.entries()) {
      const sv = e.vertices[newIdx];
      const ov = orig.vertices[oldIdx];
      if (sv && ov && (sv.x !== ov.x || sv.y !== ov.y)) {
        changed = true;
        break;
      }
    }
    if (!changed) return orig;
    const nextVerts = orig.vertices.slice();
    for (const [oldIdx, newIdx] of remap.entries()) {
      const sv = e.vertices[newIdx];
      if (sv) nextVerts[oldIdx] = sv;
    }
    return { ...orig, vertices: nextVerts };
  });
}

function entitySolvePoints(e: CadEntity): Array<[number, number]> {
  if (e.type === 'line') return [[e.p1.x, e.p1.y], [e.p2.x, e.p2.y]];
  if (e.type === 'circle') return [[e.center.x, e.center.y], [e.radius, 0]];
  if (e.type === 'arc') {
    return [
      [e.center.x, e.center.y],
      [e.radius, 0],
      [e.center.x + e.radius * Math.cos(e.startAngle), e.center.y + e.radius * Math.sin(e.startAngle)],
      [e.center.x + e.radius * Math.cos(e.endAngle), e.center.y + e.radius * Math.sin(e.endAngle)],
    ];
  }
  if (e.type === 'polyline') return e.vertices.map((v) => [v.x, v.y]);
  if (e.type === 'spline') return e.points.map((p) => [p.x, p.y]);
  if (e.type === 'point') return [[e.position.x, e.position.y]];
  return [];
}

/**
 * Shared stability guard used by both `solveConstraintsSafe` and live grip preview so
 * non-finite coordinates or astronomical (>1e6) jumps produce identical rejection behavior.
 */
export function hasExceededMaxDisplacement(
  beforeEntities: readonly CadEntity[],
  afterEntities: readonly CadEntity[],
  maxDisp = DEFAULT_MAX_SOLVE_DISPLACEMENT,
): boolean {
  const prevById = new Map(beforeEntities.map((e) => [e.id, e]));
  for (const e of afterEntities) {
    const afterPts = entitySolvePoints(e);
    if (afterPts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
      return true;
    }
    const prev = prevById.get(e.id);
    if (prev) {
      const beforePts = entitySolvePoints(prev);
      for (let i = 0; i < Math.min(beforePts.length, afterPts.length); i++) {
        const d = Math.hypot(afterPts[i][0] - beforePts[i][0], afterPts[i][1] - beforePts[i][1]);
        if (!Number.isFinite(d) || d > maxDisp) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Shared preflight safety guard for local curve/topology editing commands (`TRIM`, `EXTEND`, `FILLET`,
 * `CHAMFER`, `LENGTHEN`, `PEDIT`, `RESTORECORNER`, `FILLETRAD`): rejects edits that roll back or move
 * geometry on a previously-satisfied component, AND guards untouched neighbors against newly introduced
 * displacement even when a pre-existing constraint in the component was slightly unsatisfied.
 */
export function curveEditPreflightFails(
  beforeDoc: CadDocument,
  previewDoc: CadDocument,
  touchedIds: readonly string[],
): boolean {
  const touchedSet = new Set(touchedIds);
  // Match `commitDocChange` scope and priority 1:1 (do NOT force newly split piece IDs into `priorityEntityIds`,
  // since commit gives priority only to modified existing entities!).
  const commitScope = computeSolveScope(beforeDoc, previewDoc);
  const solveScope = new Set<string>(commitScope.scopeEntityIds ?? []);
  for (const id of touchedIds) solveScope.add(id);
  const solvePriority = commitScope.priorityEntityIds;
  if (!(previewDoc.constraints ?? []).some((c) => c.entityIds.some((id) => solveScope.has(id)))) {
    return false;
  }
  if (hasCollapsedConstrainedEntity(beforeDoc, previewDoc, true)) {
    return true;
  }
  const solveOpts = solvePriority
    ? { scopeEntityIds: solveScope, priorityEntityIds: solvePriority }
    : { scopeEntityIds: solveScope };
  const solved = solveConstraintsSafe(previewDoc, solveOpts);
  if (
    solved.collapsedDuringSolve ||
    hasCollapsedConstrainedEntity(previewDoc, solved.doc, true) ||
    (solved.rolledBack &&
      (hasCollapsedConstrainedEntity(beforeDoc, previewDoc, false) ||
        resolveGeometryEditRollback(beforeDoc, previewDoc, solvePriority).reject))
  ) {
    return true;
  }
  if (isComponentCurrentlySatisfied(beforeDoc, touchedIds)) {
    return solved.rolledBack || hasExceededMaxDisplacement(previewDoc.entities, solved.doc.entities, 1e-3);
  }
  const beforeSolved = solveConstraintsSafe(beforeDoc, solveOpts);
  if (solved.rolledBack && !beforeSolved.rolledBack) return true;
  const beforeUntouched = previewDoc.entities.filter((e) => !touchedSet.has(e.id));
  const afterUntouched = solved.doc.entities.filter((e) => !touchedSet.has(e.id));
  if (!hasExceededMaxDisplacement(beforeUntouched, afterUntouched, 1e-3)) return false;
  const baseUntouched = beforeSolved.doc.entities.filter((e) => !touchedSet.has(e.id));
  return hasExceededMaxDisplacement(baseUntouched, afterUntouched, 1e-3);
}

/**
 * FR-019: Snapshot-safe parametric solve that detects over-constrained contradictions or exploding coordinates
 * and rolls back cleanly instead of corrupting geometry.
 *
 * When `options.priorityEntityIds` or `options.scopeEntityIds` is provided, solving and convergence are scoped
 * strictly to the connected constraint component(s) of those entities — matching live grip preview 1:1 and ensuring
 * an unrelated already-violated constraint elsewhere in the drawing cannot block or poison the active edit or new entity.
 */
export function solveConstraintsSafe(
  doc: CadDocument,
  options?: {
    maxDisplacement?: number;
    maxIterations?: number;
    priorityEntityIds?: ReadonlySet<string>;
    scopeEntityIds?: ReadonlySet<string>;
  },
): SafeSolveResult {
  const dof = analyzeParametricDof(doc);
  const priority = options?.priorityEntityIds && options.priorityEntityIds.size > 0 ? options.priorityEntityIds : undefined;
  const scopeSeeds = new Set<string>();
  if (priority) for (const id of priority) scopeSeeds.add(id);
  if (options?.scopeEntityIds) for (const id of options.scopeEntityIds) scopeSeeds.add(id);

  let solveDoc = doc;
  let componentScoped = false;
  if (scopeSeeds.size > 0) {
    const comp = extractConstraintComponent(doc, Array.from(scopeSeeds));
    if (comp.constraints.length === 0) {
      return {
        doc,
        converged: true,
        iterations: 0,
        maxError: 0,
        satisfiedCount: 0,
        totalCount: 0,
        rolledBack: false,
        dof,
      };
    }
    const compConIds = new Set(comp.constraints.map((c) => c.id));
    const relevantConflicts = dof.conflictingConstraintIds.filter((id) => compConIds.has(id));
    if (relevantConflicts.length > 0) {
      return {
        doc,
        converged: false,
        iterations: 0,
        maxError: Infinity,
        satisfiedCount: 0,
        totalCount: comp.constraints.length,
        rolledBack: true,
        dof,
        warning: `Conflicting constraints detected (${relevantConflicts.join(', ')}); geometry rolled back.`,
      };
    }
    solveDoc = {
      ...doc,
      entities: doc.entities.filter((e) => comp.entityIds.has(e.id)),
      constraints: comp.constraints,
    };
    componentScoped = true;
  } else if (dof.conflictingConstraintIds.length > 0) {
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

  const compacted = compactPolylinesForSolve(solveDoc.entities, solveDoc.constraints ?? []);
  const usedCompaction = compacted.originalPolys.size > 0;
  const effectiveSolveDoc: CadDocument = usedCompaction
    ? { ...solveDoc, entities: compacted.entities, constraints: compacted.constraints }
    : solveDoc;

  const { result: res, collapsedDuringSolve } = solveWithPriorityFallback(
    effectiveSolveDoc,
    options?.maxIterations ?? 160,
    1e-6,
    priority || componentScoped || usedCompaction
      ? {
          ...(priority ? { priorityEntityIds: priority } : {}),
          ...(componentScoped || usedCompaction ? { skipAssociativeSync: true } : {}),
        }
      : undefined,
    usedCompaction ? (candDoc) => hasCompactedClosingEdgeCollapse(compacted, candDoc.entities, false) : undefined,
  );
  const maxDisp = options?.maxDisplacement ?? DEFAULT_MAX_SOLVE_DISPLACEMENT;

  // Measure actual before -> after relative displacement AND reject any non-converged / contradictory solve
  let exploded = !Number.isFinite(res.maxError) || !res.converged || collapsedDuringSolve;
  if (!exploded && hasExceededMaxDisplacement(effectiveSolveDoc.entities, res.doc.entities, maxDisp)) {
    exploded = true;
  }

  if (exploded) {
    return {
      ...res,
      doc,
      converged: false,
      rolledBack: true,
      collapsedDuringSolve,
      dof,
      warning: collapsedDuringSolve
        ? 'Edit rejected: constrained geometry cannot collapse to zero length or radius.'
        : 'Solver produced unstable geometry; changes rolled back safely.',
    };
  }

  const solvedEntities = usedCompaction ? expandCompactedPolylines(compacted, res.doc.entities) : res.doc.entities;
  let finalDoc = res.doc;
  if (componentScoped) {
    const solvedById = new Map(solvedEntities.map((e) => [e.id, e]));
    const merged: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => solvedById.get(e.id) ?? e),
      parameters: res.doc.parameters,
    };
    finalDoc = syncAssociativeDimensions(syncAssociativeHatches(merged));
  } else if (usedCompaction) {
    finalDoc = syncAssociativeDimensions(
      syncAssociativeHatches({
        ...doc,
        entities: solvedEntities,
        parameters: res.doc.parameters,
      }),
    );
  }

  return {
    ...res,
    doc: finalDoc,
    rolledBack: false,
    dof: analyzeParametricDof(finalDoc),
  };
}

/**
 * Return true if the connected constraint component(s) containing `seedEntityIds` currently satisfy
 * all constraints at tolerance `1e-6` with zero iterations (O(compact component)).
 */
export function isComponentCurrentlySatisfied(
  doc: CadDocument,
  seedEntityIds: readonly string[],
): boolean {
  if ((doc.constraints?.length ?? 0) === 0 || seedEntityIds.length === 0) return true;
  const comp = extractConstraintComponent(doc, seedEntityIds);
  if (comp.constraints.length === 0) return true;
  const compEntities = doc.entities.filter((e) => comp.entityIds.has(e.id));
  const compacted = compactPolylinesForSolve(compEntities, comp.constraints);
  const checkDoc: CadDocument = {
    ...doc,
    entities: compacted.originalPolys.size > 0 ? compacted.entities : compEntities,
    constraints: compacted.originalPolys.size > 0 ? compacted.constraints : comp.constraints,
  };
  const res = solveConstraints(checkDoc, 0, 1e-6, { skipAssociativeSync: true });
  return res.converged && Number.isFinite(res.maxError);
}

/**
 * Resolve a rolled-back pure geometry edit (`prevDoc` -> `nextDoc`, constraints/parameters/units unchanged)
 * by evaluating each touched connected component independently:
 * - If ANY previously-satisfied component fails to converge, returns `{ reject: true, doc: prevDoc }`.
 * - If every previously-satisfied component converges (i.e. rollback was caused solely by an unrelated
 *   pre-existing broken component in the same multi-selection), merges the solved entities of all healthy
 *   components into `nextDoc` and returns `{ reject: false, doc: mergedDoc }` so no healthy constraint is left broken!
 */
export function resolveGeometryEditRollback(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  priorityEntityIds: ReadonlySet<string> | undefined,
): { reject: boolean; doc: CadDocument; merged: boolean } {
  if (!priorityEntityIds || priorityEntityIds.size === 0) return { reject: false, doc: nextDoc, merged: false };
  if (prevDoc.settings.units !== nextDoc.settings.units) return { reject: false, doc: nextDoc, merged: false };
  if (nextDoc.constraints !== prevDoc.constraints || nextDoc.parameters !== prevDoc.parameters) {
    return { reject: false, doc: nextDoc, merged: false };
  }
  const allConstraints = prevDoc.constraints ?? [];
  if (allConstraints.length === 0) return { reject: false, doc: nextDoc, merged: false };

  // Build entity lookup maps, constraint adjacency, and whole-doc DOF conflicts ONCE in O(E + C)!
  const prevById = new Map<string, CadEntity>();
  for (const e of prevDoc.entities) prevById.set(e.id, e);
  const nextById = new Map<string, CadEntity>();
  for (const e of nextDoc.entities) nextById.set(e.id, e);

  const adj = new Map<string, ParametricConstraint[]>();
  for (const c of allConstraints) {
    for (const eid of c.entityIds) {
      let bucket = adj.get(eid);
      if (!bucket) {
        bucket = [];
        adj.set(eid, bucket);
      }
      bucket.push(c);
    }
  }
  let conflictIds: Set<string> | null = null;

  const visited = new Set<string>();
  const visitedCons = new Set<string>();
  const entToCompIdx = new Map<string, number>();
  const components: Array<{ entIds: Set<string>; cons: ParametricConstraint[] }> = [];

  for (const seedId of priorityEntityIds) {
    if (visited.has(seedId)) continue;
    const compIdx = components.length;
    const compEntIds = new Set<string>([seedId]);
    const queue: string[] = [seedId];
    let head = 0;
    while (head < queue.length) {
      const eid = queue[head++];
      visited.add(eid);
      entToCompIdx.set(eid, compIdx);
      const list = adj.get(eid);
      if (!list) continue;
      for (const c of list) {
        if (visitedCons.has(c.id)) continue;
        visitedCons.add(c.id);
        for (const otherId of c.entityIds) {
          if (!compEntIds.has(otherId)) {
            compEntIds.add(otherId);
            queue.push(otherId);
          }
        }
      }
    }
    components.push({ entIds: compEntIds, cons: [] });
  }

  // Partition touched constraints in ONE O(C) pass to preserve exact document order for Gauss-Seidel determinism!
  for (const c of allConstraints) {
    let compIdx: number | undefined;
    for (const eid of c.entityIds) {
      compIdx = entToCompIdx.get(eid);
      if (compIdx !== undefined) break;
    }
    if (compIdx !== undefined) components[compIdx].cons.push(c);
  }

  const mergedById = new Map<string, CadEntity>();
  let anySolvedMerged = false;

  for (const { entIds: compEntIds, cons: compCons } of components) {
    if (compCons.length === 0) continue;

    // 1. Check whether THIS component was satisfied before the edit (O(|comp|), 0 iterations)
    const prevCompEnts: CadEntity[] = [];
    const nextCompEnts: CadEntity[] = [];
    for (const eid of compEntIds) {
      const pe = prevById.get(eid);
      if (pe) prevCompEnts.push(pe);
      const ne = nextById.get(eid);
      if (ne) nextCompEnts.push(ne);
    }
    const prevCompacted = compactPolylinesForSolve(prevCompEnts, compCons);
    const prevCheckDoc: CadDocument = {
      ...prevDoc,
      entities: prevCompacted.originalPolys.size > 0 ? prevCompacted.entities : prevCompEnts,
      constraints: prevCompacted.originalPolys.size > 0 ? prevCompacted.constraints : compCons,
    };
    const prevRes = solveConstraints(prevCheckDoc, 0, 1e-6, { skipAssociativeSync: true });
    if (!prevRes.converged || !Number.isFinite(prevRes.maxError)) continue;

    // 2. This component WAS satisfied — check lazily-computed conflicts & solve THIS component directly in O(|comp|)!
    if (!conflictIds) {
      conflictIds = new Set(analyzeParametricDof(nextDoc).conflictingConstraintIds);
    }
    if (compCons.some((c) => conflictIds!.has(c.id))) {
      return { reject: true, doc: prevDoc, merged: false };
    }
    const compPriority = new Set<string>();
    for (const eid of compEntIds) {
      if (priorityEntityIds.has(eid)) compPriority.add(eid);
    }
    const nextCompacted = compactPolylinesForSolve(nextCompEnts, compCons);
    const usedCompaction = nextCompacted.originalPolys.size > 0;
    const effectiveCompDoc: CadDocument = {
      ...nextDoc,
      entities: usedCompaction ? nextCompacted.entities : nextCompEnts,
      constraints: usedCompaction ? nextCompacted.constraints : compCons,
    };
    const { result: res, collapsedDuringSolve } = solveWithPriorityFallback(
      effectiveCompDoc,
      160,
      1e-6,
      { priorityEntityIds: compPriority, skipAssociativeSync: true },
      usedCompaction
        ? (candDoc) => hasCompactedClosingEdgeCollapse(nextCompacted, candDoc.entities, false)
        : undefined,
    );
    if (
      !Number.isFinite(res.maxError) ||
      !res.converged ||
      collapsedDuringSolve ||
      hasExceededMaxDisplacement(effectiveCompDoc.entities, res.doc.entities) ||
      hasCollapsedConstrainedEntity(effectiveCompDoc, res.doc, true)
    ) {
      return { reject: true, doc: prevDoc, merged: false };
    }
    const solvedEnts = usedCompaction ? expandCompactedPolylines(nextCompacted, res.doc.entities) : res.doc.entities;
    for (const e of solvedEnts) {
      mergedById.set(e.id, e);
      anySolvedMerged = true;
    }
  }

  if (!anySolvedMerged) return { reject: false, doc: nextDoc, merged: false };
  const mergedDoc: CadDocument = {
    ...nextDoc,
    entities: nextDoc.entities.map((e) => mergedById.get(e.id) ?? e),
  };
  return {
    reject: false,
    doc: syncAssociativeDimensions(syncAssociativeHatches(mergedDoc)),
    merged: true,
  };
}

/** Convenience predicate for callers/tests checking whether a geometry edit should be rejected. */
export function shouldRejectUnsatisfiedGeometryEdit(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  priorityEntityIds: ReadonlySet<string> | undefined,
): boolean {
  return resolveGeometryEditRollback(prevDoc, nextDoc, priorityEntityIds).reject;
}

/**
 * Compute live grip-drag preview entities over ONLY the connected constraint component, compacting large
 * polylines (>64 vertices) with the exact same pipeline as `solveConstraintsSafe` so interactive drag
 * stays millisecond-fast even on 100k-vertex constrained polylines and matches commit 1:1.
 */
export function solveGripPreviewComponent(
  doc: CadDocument,
  target: CadEntity,
  moved: CadEntity,
): CadEntity[] {
  const conList = doc.constraints ?? [];
  const hasFixOnTarget =
    isEntityLocked(target, doc) ||
    conList.some((c) => c.kind === 'fix' && c.entityIds.includes(target.id));
  if (hasFixOnTarget) return [target];
  if (conList.length === 0 || !conList.some((c) => c.entityIds.includes(target.id))) {
    return [moved];
  }
  if (hasCollapsedEntityGeometry(target, moved, true)) {
    return [target];
  }

  const comp = extractConstraintComponent(doc, [target.id]);
  if (comp.constraints.length === 0) return [moved];

  const compOrig = doc.entities.filter((e) => comp.entityIds.has(e.id));
  const compEntities = compOrig.map((e) => (e.id === target.id ? moved : e));
  const origMap = new Map(compOrig.map((e) => [e.id, e]));

  const compacted = compactPolylinesForSolve(compEntities, comp.constraints, { prevEntitiesById: origMap });
  const usedCompaction = compacted.originalPolys.size > 0;
  const effectiveCompDoc: CadDocument = {
    ...doc,
    entities: usedCompaction ? compacted.entities : compEntities,
    constraints: usedCompaction ? compacted.constraints : comp.constraints,
  };

  const { result: solved, collapsedDuringSolve: collapsed } = solveWithPriorityFallback(
    effectiveCompDoc,
    160,
    1e-6,
    {
      priorityEntityIds: new Set([target.id]),
      priorityRelaxIter: DEFAULT_PRIORITY_RELAX_ITER,
      skipAssociativeSync: true,
    },
    usedCompaction ? (candDoc) => hasCompactedClosingEdgeCollapse(compacted, candDoc.entities, false) : undefined,
  );

  let valid =
    !collapsed &&
    solved.converged &&
    Number.isFinite(solved.maxError) &&
    !hasExceededMaxDisplacement(effectiveCompDoc.entities, solved.doc.entities);

  if (valid) {
    for (const nextE of solved.doc.entities) {
      if (
        (nextE.type === 'line' &&
          (!Number.isFinite(nextE.p1.x) ||
            !Number.isFinite(nextE.p1.y) ||
            !Number.isFinite(nextE.p2.x) ||
            !Number.isFinite(nextE.p2.y))) ||
        (nextE.type === 'point' &&
          (!Number.isFinite(nextE.position.x) || !Number.isFinite(nextE.position.y))) ||
        (nextE.type === 'polyline' &&
          nextE.vertices.some((v) => !Number.isFinite(v.x) || !Number.isFinite(v.y))) ||
        (nextE.type === 'circle' &&
          (!Number.isFinite(nextE.center.x) ||
            !Number.isFinite(nextE.center.y) ||
            !Number.isFinite(nextE.radius) ||
            nextE.radius <= 0)) ||
        (nextE.type === 'arc' &&
          (!Number.isFinite(nextE.center.x) ||
            !Number.isFinite(nextE.center.y) ||
            !Number.isFinite(nextE.radius) ||
            nextE.radius <= 0))
      ) {
        valid = false;
        break;
      }
    }
  }

  if (collapsed) return [target];
  if (!valid) {
    // Match App.tsx commit rollback 1:1: if the component was satisfied before this drag, hold `target`
    // instead of previewing constraint-violating geometry (while pre-existing broken components still show `moved`).
    return isComponentCurrentlySatisfied(doc, [target.id]) ? [target] : [moved];
  }

  const expandedEntities = usedCompaction
    ? expandCompactedPolylines(compacted, solved.doc.entities)
    : solved.doc.entities;
  const changed: CadEntity[] = [];
  for (const nextE of expandedEntities) {
    if (nextE.id === target.id || nextE !== origMap.get(nextE.id)) {
      changed.push(nextE);
    }
  }
  return changed.length > 0 ? changed : [moved];
}
