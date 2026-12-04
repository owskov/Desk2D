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

export type DofAnalysisMode = 'full-jacobian' | 'partial-fallback' | 'structural-fallback';

export interface ParametricDofAnalysis {
  entities: Record<string, EntityDofReport>;
  totalDof: number;
  totalRemovedDof: number;
  jacobianRank?: number;
  analysisMode: DofAnalysisMode;
  skippedComponentCount: number;
  underConstrainedIds: string[];
  fullyConstrainedIds: string[];
  overConstrainedIds: string[];
  conflictingConstraintIds: string[];
  redundantConstraintIds: string[];
  summary: string;
}

type VarKind = 'pos' | 'radius' | 'angle';

interface VarLayout {
  entityOffsets: Map<string, { start: number; count: number; entity: CadEntity }>;
  values: number[];
  kinds: VarKind[];
}

function packFreeVariables(
  entityMap: Map<string, CadEntity>,
  participatingIds: Iterable<string>,
  fixedEntityIds: Set<string>,
): VarLayout {
  const entityOffsets = new Map<string, { start: number; count: number; entity: CadEntity }>();
  const values: number[] = [];
  const kinds: VarKind[] = [];
  for (const id of participatingIds) {
    if (fixedEntityIds.has(id)) continue;
    const e = entityMap.get(id);
    if (!e) continue;
    const start = values.length;
    switch (e.type) {
      case 'point':
        values.push(e.position.x, e.position.y);
        kinds.push('pos', 'pos');
        break;
      case 'line':
        values.push(e.p1.x, e.p1.y, e.p2.x, e.p2.y);
        kinds.push('pos', 'pos', 'pos', 'pos');
        break;
      case 'circle':
        values.push(e.center.x, e.center.y, e.radius);
        kinds.push('pos', 'pos', 'radius');
        break;
      case 'arc':
        values.push(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle);
        kinds.push('pos', 'pos', 'radius', 'angle', 'angle');
        break;
      case 'ellipse':
        values.push(e.center.x, e.center.y, e.rx, e.ry, e.rotation);
        kinds.push('pos', 'pos', 'radius', 'radius', 'angle');
        break;
      case 'polyline':
        for (const v of e.vertices) {
          values.push(v.x, v.y);
          kinds.push('pos', 'pos');
        }
        break;
      default:
        break;
    }
    const count = values.length - start;
    if (count > 0) entityOffsets.set(id, { start, count, entity: e });
  }
  return { entityOffsets, values, kinds };
}

function readPtFromVars(
  id: string,
  idx: number | undefined,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): { x: number; y: number } | null {
  const slot = layout.entityOffsets.get(id);
  const e = slot?.entity ?? entityMap.get(id);
  if (!e) return null;
  if (!slot) {
    // Fixed entity: read static coordinates
    if (e.type === 'point') return e.position;
    if (e.type === 'line') return (idx ?? 0) === 0 ? e.p1 : e.p2;
    if (e.type === 'circle' || e.type === 'ellipse') return e.center;
    if (e.type === 'arc') {
      if (idx === 2) return e.center;
      const a = (idx ?? 0) === 0 ? e.startAngle : e.endAngle;
      return { x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) };
    }
    if (e.type === 'polyline') return e.vertices[idx ?? 0] ?? null;
    return null;
  }
  const o = slot.start;
  if (e.type === 'point') return { x: vars[o], y: vars[o + 1] };
  if (e.type === 'line') return (idx ?? 0) === 0 ? { x: vars[o], y: vars[o + 1] } : { x: vars[o + 2], y: vars[o + 3] };
  if (e.type === 'circle' || e.type === 'ellipse') return { x: vars[o], y: vars[o + 1] };
  if (e.type === 'arc') {
    if (idx === 2) return { x: vars[o], y: vars[o + 1] };
    const a = (idx ?? 0) === 0 ? vars[o + 3] : vars[o + 4];
    return { x: vars[o] + vars[o + 2] * Math.cos(a), y: vars[o + 1] + vars[o + 2] * Math.sin(a) };
  }
  if (e.type === 'polyline') {
    const vi = idx ?? 0;
    if (vi < 0 || vi * 2 + 1 >= slot.count) return null;
    return { x: vars[o + vi * 2], y: vars[o + vi * 2 + 1] };
  }
  return null;
}

function readEdgeFromVars(
  id: string,
  i0: number | undefined,
  i1: number | undefined,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): { p: { x: number; y: number }; q: { x: number; y: number } } | null {
  const e = entityMap.get(id);
  if (!e || (e.type !== 'line' && e.type !== 'polyline')) return null;
  const aIdx = e.type === 'line' ? 0 : (i0 ?? 0);
  let bIdx = e.type === 'line' ? 1 : (i1 ?? aIdx + 1);
  if (e.type === 'polyline' && e.closed && bIdx === e.vertices.length) bIdx = 0;
  const p = readPtFromVars(id, aIdx, layout, vars, entityMap);
  const q = readPtFromVars(id, bIdx, layout, vars, entityMap);
  if (!p || !q) return null;
  return { p, q };
}

function readRadiusFromVars(
  id: string,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): number | null {
  const slot = layout.entityOffsets.get(id);
  const e = slot?.entity ?? entityMap.get(id);
  if (!e || (e.type !== 'circle' && e.type !== 'arc')) return null;
  return slot ? vars[slot.start + 2] : e.radius;
}

function defaultPointIndex(e: CadEntity | undefined): number {
  if (!e) return 0;
  return e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse' ? 2 : 0;
}

/**
 * Evaluate scalar constraint equations g_k(x) = 0 for numeric Jacobian rank analysis.
 * Returns null if the constraint type is unsupported for smooth numeric differentiation.
 * Note: partial `fix` constraints (with `pointIndices`) are intentionally excluded here so
 * rank analysis remains conservative (no false-positive redundancies).
 */
function evalConstraintEquations(
  c: ParametricConstraint,
  target: number | undefined,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): number[] | null {
  const [id0, id1] = c.entityIds;
  if (!id0 || !entityMap.has(id0)) return null;
  const e0 = entityMap.get(id0);
  const e1 = id1 ? entityMap.get(id1) : undefined;
  const i0 = c.pointIndices?.[0];
  const i1 = c.pointIndices?.[1];
  const def0 = defaultPointIndex(e0);
  const def1 = defaultPointIndex(e1);
  switch (c.kind) {
    case 'horizontal': {
      const p = id1 ? readPtFromVars(id0, i0 ?? def0, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.p;
      const q = id1 ? readPtFromVars(id1, i1 ?? def1, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.q;
      return p && q ? [q.y - p.y] : null;
    }
    case 'vertical': {
      const p = id1 ? readPtFromVars(id0, i0 ?? def0, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.p;
      const q = id1 ? readPtFromVars(id1, i1 ?? def1, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.q;
      return p && q ? [q.x - p.x] : null;
    }
    case 'coincident': {
      if (!id1) return null;
      const p = readPtFromVars(id0, i0 ?? def0, layout, vars, entityMap);
      const q = readPtFromVars(id1, i1 ?? def1, layout, vars, entityMap);
      return p && q ? [q.x - p.x, q.y - p.y] : null;
    }
    case 'concentric': {
      if (!id1) return null;
      const p = readPtFromVars(id0, 2, layout, vars, entityMap);
      const q = readPtFromVars(id1, 2, layout, vars, entityMap);
      return p && q ? [q.x - p.x, q.y - p.y] : null;
    }
    case 'parallel': {
      if (!id1) return null;
      const e1Edge = readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap);
      const e2Edge = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
      if (!e1Edge || !e2Edge) return null;
      const dx1 = e1Edge.q.x - e1Edge.p.x, dy1 = e1Edge.q.y - e1Edge.p.y;
      const dx2 = e2Edge.q.x - e2Edge.p.x, dy2 = e2Edge.q.y - e2Edge.p.y;
      const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      if (l1 < 1e-9 || l2 < 1e-9) return null;
      return [(dx1 * dy2 - dy1 * dx2) / (l1 * l2)];
    }
    case 'perpendicular': {
      if (!id1) return null;
      const e1Edge = readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap);
      const e2Edge = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
      if (!e1Edge || !e2Edge) return null;
      const dx1 = e1Edge.q.x - e1Edge.p.x, dy1 = e1Edge.q.y - e1Edge.p.y;
      const dx2 = e2Edge.q.x - e2Edge.p.x, dy2 = e2Edge.q.y - e2Edge.p.y;
      const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      if (l1 < 1e-9 || l2 < 1e-9) return null;
      return [(dx1 * dx2 + dy1 * dy2) / (l1 * l2)];
    }
    case 'equal': {
      if (!id1) return null;
      const r1 = readRadiusFromVars(id0, layout, vars, entityMap);
      const r2 = readRadiusFromVars(id1, layout, vars, entityMap);
      if (r1 !== null && r2 !== null) return [r1 - r2];
      const e1Edge = readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap);
      const e2Edge = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
      if (!e1Edge || !e2Edge) return null;
      return [Math.hypot(e1Edge.q.x - e1Edge.p.x, e1Edge.q.y - e1Edge.p.y) - Math.hypot(e2Edge.q.x - e2Edge.p.x, e2Edge.q.y - e2Edge.p.y)];
    }
    case 'distance': {
      if (target === undefined) return null;
      const p = id1 ? readPtFromVars(id0, i0 ?? def0, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.p;
      const q = id1 ? readPtFromVars(id1, i1 ?? def1, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.q;
      return p && q ? [Math.hypot(q.x - p.x, q.y - p.y) - target] : null;
    }
    case 'horizontalDist': {
      if (target === undefined) return null;
      const p = id1 ? readPtFromVars(id0, i0 ?? def0, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.p;
      const q = id1 ? readPtFromVars(id1, i1 ?? def1, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.q;
      return p && q ? [Math.abs(q.x - p.x) - Math.abs(target)] : null;
    }
    case 'verticalDist': {
      if (target === undefined) return null;
      const p = id1 ? readPtFromVars(id0, i0 ?? def0, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.p;
      const q = id1 ? readPtFromVars(id1, i1 ?? def1, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap)?.q;
      return p && q ? [Math.abs(q.y - p.y) - Math.abs(target)] : null;
    }
    case 'radius':
    case 'diameter': {
      if (target === undefined) return null;
      const r = readRadiusFromVars(id0, layout, vars, entityMap);
      if (r === null) return null;
      return [(c.kind === 'diameter' ? 2 * r : r) - target];
    }
    default:
      return null;
  }
}

const MAX_COMPONENT_JACOBIAN_VARS = 256;
const MAX_TOTAL_JACOBIAN_WORK = 256 * 256 * 4; // sum of nVars^2 work units across analyzed components

function computeComponentScale(
  compEntityIds: readonly string[],
  cList: readonly ParametricConstraint[],
  entityMap: Map<string, CadEntity>,
  evalTarget: (c: ParametricConstraint) => number | undefined,
): number {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let maxRadius = 0;
  let maxTarget = 0;
  const allIds = new Set<string>(compEntityIds);
  for (const c of cList) {
    for (const eid of c.entityIds) allIds.add(eid);
    if (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist' || c.kind === 'radius' || c.kind === 'diameter') {
      const t = evalTarget(c);
      if (t !== undefined && Number.isFinite(t)) maxTarget = Math.max(maxTarget, Math.abs(t));
    }
  }
  const addPt = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const id of allIds) {
    const e = entityMap.get(id);
    if (!e) continue;
    switch (e.type) {
      case 'point':
        addPt(e.position.x, e.position.y);
        break;
      case 'line':
        addPt(e.p1.x, e.p1.y);
        addPt(e.p2.x, e.p2.y);
        break;
      case 'circle':
      case 'arc':
        addPt(e.center.x, e.center.y);
        if (Number.isFinite(e.radius)) maxRadius = Math.max(maxRadius, Math.abs(e.radius));
        break;
      case 'ellipse':
        addPt(e.center.x, e.center.y);
        if (Number.isFinite(e.rx)) maxRadius = Math.max(maxRadius, Math.abs(e.rx));
        if (Number.isFinite(e.ry)) maxRadius = Math.max(maxRadius, Math.abs(e.ry));
        break;
      case 'polyline':
        for (const v of e.vertices) addPt(v.x, v.y);
        break;
      default:
        break;
    }
  }
  const diag = Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) : 0;
  const scale = Math.max(diag, maxRadius, maxTarget);
  return scale > 1e-12 ? scale : 1;
}

function equationSatisfiedTol(c: ParametricConstraint, componentScale: number): number {
  if (c.kind === 'parallel' || c.kind === 'perpendicular') {
    return 1e-6; // dimensionless normalized direction cross/dot products
  }
  return Math.max(1e-9, 1e-6 * componentScale);
}

function computeConstraintRowsAt(
  c: ParametricConstraint,
  target: number | undefined,
  layout: VarLayout,
  baseVars: readonly number[],
  entityMap: Map<string, CadEntity>,
  componentScale: number,
): { baseEqs: number[]; rows: Float64Array[] } | null {
  const baseEqs = evalConstraintEquations(c, target, layout, baseVars, entityMap);
  if (!baseEqs || baseEqs.length === 0) return null;

  const activeCols: number[] = [];
  for (const eid of c.entityIds) {
    const slot = layout.entityOffsets.get(eid);
    if (!slot) continue;
    for (let k = 0; k < slot.count; k++) activeCols.push(slot.start + k);
  }
  if (activeCols.length === 0) return null;

  const nVars = baseVars.length;
  const perturbed = baseVars.slice();
  const rows = baseEqs.map(() => new Float64Array(nVars));
  for (const col of activeCols) {
    const orig = baseVars[col];
    const kind = layout.kinds[col] ?? 'pos';
    // Scale-invariant central-difference step with IEEE-754 float64 ULP floor for UTM coordinates
    const h =
      kind === 'angle'
        ? 1e-7
        : Math.max(1e-7 * componentScale, 1e-11 * Math.abs(orig), 1e-12);
    const plusVal = orig + h;
    const minusVal = orig - h;
    const step = plusVal - minusVal;
    if (!(step > 0)) continue;
    perturbed[col] = plusVal;
    const plus = evalConstraintEquations(c, target, layout, perturbed, entityMap);
    perturbed[col] = minusVal;
    const minus = evalConstraintEquations(c, target, layout, perturbed, entityMap);
    perturbed[col] = orig;
    if (!plus || !minus) continue;
    for (let r = 0; r < baseEqs.length; r++) {
      rows[r][col] = (plus[r] - minus[r]) / step;
    }
  }
  return { baseEqs, rows };
}

function tryInsertBasisRow(
  basis: Array<{ pivotCol: number; row: Float64Array }>,
  rawRow: Float64Array,
): boolean {
  const nVars = rawRow.length;
  let rowNormSq = 0;
  for (let j = 0; j < nVars; j++) rowNormSq += rawRow[j] * rawRow[j];
  const rowNorm = Math.sqrt(rowNormSq);
  if (rowNorm < 1e-9) return true; // zero-gradient degenerate row: do not falsely flag

  const work = rawRow.slice();
  for (const b of basis) {
    const factor = work[b.pivotCol];
    if (Math.abs(factor) < 1e-14) continue;
    for (let j = 0; j < nVars; j++) {
      work[j] -= factor * b.row[j];
    }
  }
  let bestCol = -1;
  let bestAbs = 0;
  for (let j = 0; j < nVars; j++) {
    const a = Math.abs(work[j]);
    if (a > bestAbs) {
      bestAbs = a;
      bestCol = j;
    }
  }
  if (bestCol < 0 || bestAbs <= 1e-6 * rowNorm) {
    return false; // linearly dependent on prior constraint rows
  }
  const inv = 1 / work[bestCol];
  for (let j = 0; j < nVars; j++) work[j] *= inv;
  basis.push({ pivotCol: bestCol, row: work });
  return true;
}

/**
 * Connected-component numerical Jacobian rank tracker over free sketch variables.
 * - Decomposes the constraint graph via union-find so memory/time scale per independent sketch
 *   rather than quadratically with total document size (guarded by hard component & total caps).
 * - Confirms linear dependency at a deterministically perturbed configuration to avoid
 *   singular-configuration false positives (e.g. distance(a,b)=10 + horizontalDist(a,b)=10).
 * - Flags confirmed-dependent satisfied constraints as redundant and confirmed-dependent
 *   unsatisfied constraints as conflicting.
 */
function analyzeJacobianRedundancy(
  constraints: readonly ParametricConstraint[],
  entityMap: Map<string, CadEntity>,
  participatingIds: Iterable<string>,
  fixedEntityIds: Set<string>,
  redundantSet: Set<string>,
  conflictSet: Set<string>,
  evalTarget: (c: ParametricConstraint) => number | undefined,
  flagFailedSolveConflicts = false,
): {
  rank: number | undefined;
  analysisMode: DofAnalysisMode;
  skippedComponentCount: number;
  dependentIds: string[];
  dependentConflictIds: string[];
} {
  const freeIds: string[] = [];
  for (const id of participatingIds) {
    if (fixedEntityIds.has(id)) continue;
    const e = entityMap.get(id);
    if (!e) continue;
    freeIds.push(id);
  }
  if (freeIds.length === 0) {
    return {
      rank: 0,
      analysisMode: 'full-jacobian',
      skippedComponentCount: 0,
      dependentIds: [],
      dependentConflictIds: [],
    };
  }

  // Union-Find to decompose into independent connected constraint components
  const parent = new Map<string, string>();
  for (const id of freeIds) parent.set(id, id);
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur)!;
    let p = x;
    while (p !== cur) {
      const nxt = parent.get(p)!;
      parent.set(p, cur);
      p = nxt;
    }
    return cur;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  const activeConstraints: ParametricConstraint[] = [];
  for (const c of constraints) {
    if (c.kind === 'fix' || redundantSet.has(c.id) || conflictSet.has(c.id)) continue;
    const freeParticipants = c.entityIds.filter((id) => parent.has(id));
    if (freeParticipants.length === 0) continue;
    activeConstraints.push(c);
    for (let i = 1; i < freeParticipants.length; i++) {
      union(freeParticipants[0], freeParticipants[i]);
    }
  }

  const compEntities = new Map<string, string[]>();
  for (const id of freeIds) {
    const root = find(id);
    const arr = compEntities.get(root);
    if (arr) arr.push(id);
    else compEntities.set(root, [id]);
  }
  const compConstraints = new Map<string, ParametricConstraint[]>();
  for (const c of activeConstraints) {
    const firstFree = c.entityIds.find((id) => parent.has(id));
    if (!firstFree) continue;
    const root = find(firstFree);
    const arr = compConstraints.get(root);
    if (arr) arr.push(c);
    else compConstraints.set(root, [c]);
  }

  let totalRank = 0;
  let analyzedComponentCount = 0;
  let skippedComponentCount = 0;
  let cumulativeWork = 0;
  const dependentIds: string[] = [];
  const dependentConflictIds: string[] = [];

  for (const [root, eids] of compEntities.entries()) {
    const cList = compConstraints.get(root);
    if (!cList || cList.length === 0) continue;
    const layout = packFreeVariables(entityMap, eids, fixedEntityIds);
    const nVars = layout.values.length;
    if (nVars === 0) continue;
    const compWork = nVars * nVars;
    if (nVars > MAX_COMPONENT_JACOBIAN_VARS || cumulativeWork + compWork > MAX_TOTAL_JACOBIAN_WORK) {
      skippedComponentCount++;
      continue;
    }
    cumulativeWork += compWork;
    analyzedComponentCount++;

    // Scale-invariant characteristic length L for this component (independent of global origin offset!)
    const compScale = computeComponentScale(eids, cList, entityMap, evalTarget);

    // Deterministic scale-invariant perturbation to confirm generic (non-singular) dependency
    const perturbedBase = layout.values.map((v, j) => {
      const kind = layout.kinds[j] ?? 'pos';
      const wave = Math.sin((j + 1) * 1.6180339887 + 0.37);
      if (kind === 'angle') return v + 1e-2 * wave;
      const jitter = 1e-2 * compScale * wave;
      if (kind === 'radius') return Math.max(1e-6 * compScale, v + jitter);
      return v + jitter;
    });

    const basisCur: Array<{ pivotCol: number; row: Float64Array }> = [];
    const basisPert: Array<{ pivotCol: number; row: Float64Array }> = [];
    let basisAllSatisfied = true;

    for (const c of cList) {
      const target = evalTarget(c);
      const curEval = computeConstraintRowsAt(c, target, layout, layout.values, entityMap, compScale);
      if (!curEval) continue;
      const pertEval = computeConstraintRowsAt(c, target, layout, perturbedBase, entityMap, compScale);

      let anyIndepCur = false;
      for (const row of curEval.rows) {
        if (tryInsertBasisRow(basisCur, row)) anyIndepCur = true;
      }

      let anyIndepPert = true;
      if (pertEval) {
        anyIndepPert = false;
        for (const row of pertEval.rows) {
          if (tryInsertBasisRow(basisPert, row)) anyIndepPert = true;
        }
      }

      const eqTol = equationSatisfiedTol(c, compScale);
      const isSatisfied = curEval.baseEqs.every((v) => Math.abs(v) <= eqTol);

      // Pre-solve: require dependency at BOTH current and perturbed shapes so singular configs never false-rollback.
      // Post-failed-solve: solver already failed to converge, so use the generic perturbed basis alone so
      // singular stopped states (e.g. [hd, dd, h1]) still report order-independent conflicts across all permutations.
      const isDependent = flagFailedSolveConflicts
        ? !anyIndepPert
        : !anyIndepCur && !anyIndepPert;

      if (!isDependent) {
        if (!isSatisfied) basisAllSatisfied = false;
      } else {
        if ((!isSatisfied && basisAllSatisfied) || (flagFailedSolveConflicts && (!isSatisfied || !basisAllSatisfied))) {
          dependentConflictIds.push(c.id);
        } else {
          dependentIds.push(c.id);
        }
      }
    }
    totalRank += basisCur.length;
  }

  const analysisMode: DofAnalysisMode =
    skippedComponentCount === 0
      ? 'full-jacobian'
      : analyzedComponentCount > 0
        ? 'partial-fallback'
        : 'structural-fallback';

  return {
    rank: skippedComponentCount > 0 ? undefined : totalRank,
    analysisMode,
    skippedComponentCount,
    dependentIds,
    dependentConflictIds,
  };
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
export function analyzeParametricDof(
  doc: CadDocument,
  options?: { flagFailedSolveConflicts?: boolean },
): ParametricDofAnalysis {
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

  // First pass: detect direct per-entity conflicts (horizontal + vertical on same edge, conflicting radius/diameter)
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
  }

  // Numerical Jacobian rank analysis: catch transitively redundant constraints (e.g. parallel(A,B)+parallel(B,C)+parallel(A,C))
  const conflictSet = new Set(conflictingConstraintIds);
  const jacobian = analyzeJacobianRedundancy(
    constraints,
    entityMap,
    perEntityConstraints.keys(),
    fixedEntityIds,
    redundantSet,
    conflictSet,
    evalConstraintTarget,
    Boolean(options?.flagFailedSolveConflicts),
  );
  for (const depId of jacobian.dependentIds) {
    if (!redundantSet.has(depId)) {
      redundantSet.add(depId);
      redundantConstraintIds.push(depId);
    }
  }
  for (const cId of jacobian.dependentConflictIds) {
    if (!conflictSet.has(cId)) {
      conflictSet.add(cId);
      conflictingConstraintIds.push(cId);
    }
  }

  // Second pass: allocate remaining non-redundant independent DOF per entity
  for (const [eid, list] of perEntityConstraints.entries()) {
    const ent = entityMap.get(eid)!;
    const initDof = entityBaseDof(ent);
    const isFixed = fixedEntityIds.has(eid);
    const hasConflict = list.some((c) => conflictSet.has(c.id));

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
  const fallbackNote =
    jacobian.skippedComponentCount > 0
      ? ` (${jacobian.skippedComponentCount} large component${jacobian.skippedComponentCount === 1 ? '' : 's'} used structural fallback)`
      : '';
  const summary =
    perEntityConstraints.size === 0
      ? 'No parametric constraints active.'
      : `${fullyConstrainedIds.length} fully constrained, ${underConstrainedIds.length} under-constrained, ${overConstrainedIds.length} over-constrained${uniqueConflicts.length ? ` (${uniqueConflicts.length} conflicts)` : ''}${redundantConstraintIds.length ? ` (${redundantConstraintIds.length} redundant)` : ''}${fallbackNote}.`;

  return {
    entities,
    totalDof,
    totalRemovedDof: Math.round(totalRemovedDof * 100) / 100,
    jacobianRank: jacobian.rank,
    analysisMode: jacobian.analysisMode,
    skippedComponentCount: jacobian.skippedComponentCount,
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
    if (e.type === 'ellipse') return [[e.center.x, e.center.y], [e.rx, e.ry]];
    if (e.type === 'polyline') return e.vertices.map((v) => [v.x, v.y]);
    if (e.type === 'spline') return e.points.map((p) => [p.x, p.y]);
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
    // Re-analyze the solver's discarded best-effort geometry for conflict attribution while returning rolled-back `doc`
    const postDof = Number.isFinite(res.maxError)
      ? analyzeParametricDof(res.doc, { flagFailedSolveConflicts: true })
      : dof;
    const hasPostConflicts = postDof.conflictingConstraintIds.length > 0;
    return {
      ...res,
      doc,
      converged: false,
      rolledBack: true,
      dof: hasPostConflicts ? postDof : dof,
      warning: hasPostConflicts
        ? `Conflicting constraints detected (${postDof.conflictingConstraintIds.join(', ')}); geometry rolled back.`
        : 'Solver produced unstable geometry; changes rolled back safely.',
    };
  }

  return {
    ...res,
    rolledBack: false,
    dof: analyzeParametricDof(res.doc),
  };
}
