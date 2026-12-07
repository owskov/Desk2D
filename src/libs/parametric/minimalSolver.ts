import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked } from '../core/colors';
import { DEG2RAD } from '../geom/index';
import { evalParamExpr, resolveParameters } from './expressions';
import {
  evalConstraintEquations,
  packFreeVariables,
  readEdgeFromVars,
  type VarLayout,
} from './dofAnalyzer';
import { isPointFix, solveConstraints } from './solver';

/**
 * Minimal-change parametric solve (damped Gauss-Newton, weighted minimum-norm steps).
 *
 * The Gauss-Seidel projection solver in `solver.ts` is fast and keeps live grip previews responsive, but when a
 * new driving dimension is added to an unanchored sketch it distributes corrections across the whole loop: a plate
 * dimensioned from 120 to 150 grows to both sides and its (free) height drifts. Here every step is the smallest
 * weighted change that satisfies the linearized constraints, so geometry the user did not ask to change stays put.
 * "Anchors" get a large weight: the first point of a newly added dimension (its reference) and the first object of a
 * newly added pair constraint stay where they are whenever the constraints allow it.
 *
 * Returns `null` when the component uses a constraint kind without smooth equations here (tangent, symmetric,
 * smooth, splines) or is too large; callers then fall back to the classic solver.
 */

export interface MinimalChangeAnchors {
  /** Entities whose every variable should stay put if possible (e.g. the reference object of a pair constraint). */
  entityIds?: Iterable<string>;
  /** Single points that should stay put (e.g. the reference end of a length dimension). */
  points?: Iterable<{ entityId: string; index: number }>;
}

export interface MinimalChangeResult {
  doc: CadDocument;
  iterations: number;
}

const MAX_VARS = 480;
const MAX_ROWS = 480;
const ANCHOR_WEIGHT = 1e10;

type Row = { c: ParametricConstraint; target: number | undefined };

function constraintTarget(c: ParametricConstraint, values: Record<string, number>): number | undefined {
  // Same precedence as solver.ts: expression -> parameterName -> targetValue
  if (c.expression?.trim()) {
    const v = evalParamExpr(c.expression, values);
    return v !== null && Number.isFinite(v) ? v : undefined;
  }
  if (c.parameterName && Object.hasOwn(values, c.parameterName)) return values[c.parameterName];
  return c.targetValue;
}

function wrapPi(a: number): number {
  let x = a % (2 * Math.PI);
  if (x > Math.PI) x -= 2 * Math.PI;
  if (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

/** Residuals for kinds the DOF analyzer does not model (angle, collinear). */
function evalExtraEquations(
  c: ParametricConstraint,
  target: number | undefined,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): number[] | null {
  const [id0, id1] = c.entityIds;
  const i0 = c.pointIndices?.[0];
  const i1 = c.pointIndices?.[1];
  if (c.kind === 'angle') {
    if (target === undefined) return null;
    const s = id1 ? readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap);
    if (!s) return null;
    const as = Math.atan2(s.q.y - s.p.y, s.q.x - s.p.x);
    if (!id1) return [wrapPi(as - target * DEG2RAD)];
    const t = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
    if (!t) return null;
    const at = Math.atan2(t.q.y - t.p.y, t.q.x - t.p.x);
    return [wrapPi(at - as - target * DEG2RAD)];
  }
  if (c.kind === 'collinear') {
    if (!id1) return null;
    const s = readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap);
    const t = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
    if (!s || !t) return null;
    const dx = s.q.x - s.p.x, dy = s.q.y - s.p.y;
    const l = Math.hypot(dx, dy);
    if (l < 1e-12) return null;
    const ux = dx / l, uy = dy / l;
    return [ux * (t.p.y - s.p.y) - uy * (t.p.x - s.p.x), ux * (t.q.y - s.p.y) - uy * (t.q.x - s.p.x)];
  }
  return null;
}

function evalRow(row: Row, layout: VarLayout, vars: readonly number[], entityMap: Map<string, CadEntity>): number[] | null {
  const { c, target } = row;
  if (c.kind === 'angle' || c.kind === 'collinear') return evalExtraEquations(c, target, layout, vars, entityMap);
  return evalConstraintEquations(c, target, layout, vars, entityMap);
}

function unpack(layout: VarLayout, vars: readonly number[]): Map<string, CadEntity> {
  const out = new Map<string, CadEntity>();
  for (const [id, slot] of layout.entityOffsets) {
    const e = slot.entity;
    const o = slot.start;
    switch (e.type) {
      case 'point':
        out.set(id, { ...e, position: { x: vars[o], y: vars[o + 1] } });
        break;
      case 'line':
        out.set(id, { ...e, p1: { x: vars[o], y: vars[o + 1] }, p2: { x: vars[o + 2], y: vars[o + 3] } });
        break;
      case 'circle':
        out.set(id, { ...e, center: { x: vars[o], y: vars[o + 1] }, radius: vars[o + 2] });
        break;
      case 'arc':
        out.set(id, {
          ...e,
          center: { x: vars[o], y: vars[o + 1] },
          radius: vars[o + 2],
          startAngle: vars[o + 3],
          endAngle: vars[o + 4],
        });
        break;
      case 'ellipse':
        out.set(id, { ...e, center: { x: vars[o], y: vars[o + 1] }, rx: vars[o + 2], ry: vars[o + 3], rotation: vars[o + 4] });
        break;
      case 'polyline':
        out.set(id, {
          ...e,
          vertices: e.vertices.map((v, k) => ({ ...v, x: vars[o + 2 * k], y: vars[o + 2 * k + 1] })),
        });
        break;
      default:
        break;
    }
  }
  return out;
}

const SUPPORTED_KINDS = new Set<ParametricConstraint['kind']>([
  'fix', 'horizontal', 'vertical', 'coincident', 'concentric', 'parallel', 'perpendicular', 'equal',
  'distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter', 'angle', 'collinear',
]);
const SUPPORTED_TYPES = new Set<CadEntity['type']>(['point', 'line', 'circle', 'arc', 'polyline']);

/** Solve the system in Cholesky form: A y = b (A symmetric positive definite after damping). In place. */
function choleskySolve(a: Float64Array, n: number, b: Float64Array): boolean {
  for (let j = 0; j < n; j++) {
    let d = a[j * n + j];
    for (let k = 0; k < j; k++) d -= a[j * n + k] * a[j * n + k];
    if (!(d > 0) || !Number.isFinite(d)) return false;
    const djj = Math.sqrt(d);
    a[j * n + j] = djj;
    for (let i = j + 1; i < n; i++) {
      let s = a[i * n + j];
      for (let k = 0; k < j; k++) s -= a[i * n + k] * a[j * n + k];
      a[i * n + j] = s / djj;
    }
  }
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= a[i * n + k] * b[k];
    b[i] = s / a[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= a[k * n + i] * b[k];
    b[i] = s / a[i * n + i];
  }
  return true;
}

export function solveMinimalChange(
  doc: CadDocument,
  anchors?: MinimalChangeAnchors,
  maxIter = 40,
): MinimalChangeResult | null {
  const constraints = doc.constraints ?? [];
  if (constraints.length === 0) return { doc, iterations: 0 };
  for (const c of constraints) {
    if (!SUPPORTED_KINDS.has(c.kind)) return null;
    // Legacy indexed fixes (no anchor positions) are handled by the classic solver only.
    if (c.kind === 'fix' && (c.pointIndices?.length ?? 0) > 0 && !isPointFix(c)) return null;
  }
  const entityMap = new Map(doc.entities.map((e) => [e.id, e]));
  const fixed = new Set<string>();
  for (const c of constraints) if (c.kind === 'fix' && !isPointFix(c)) for (const id of c.entityIds) fixed.add(id);
  for (const e of doc.entities) if (isEntityLocked(e, doc)) fixed.add(e.id);

  const participating = new Set<string>();
  for (const c of constraints) {
    for (const id of c.entityIds) {
      const e = entityMap.get(id);
      if (!e) return null;
      if (!SUPPORTED_TYPES.has(e.type)) return null;
      participating.add(id);
    }
  }
  const layout = packFreeVariables(entityMap, participating, fixed);
  const n = layout.values.length;
  if (n === 0) return null;
  if (n > MAX_VARS) return null;

  const { values } = resolveParameters(doc.parameters ?? []);
  const rows: Row[] = [];
  for (const c of constraints) {
    if (c.kind === 'fix' && !isPointFix(c)) continue;
    const target = constraintTarget(c, values);
    if (c.category === 'dimensional' && (target === undefined || !Number.isFinite(target))) return null;
    if (!c.entityIds.some((id) => layout.entityOffsets.has(id))) continue;
    rows.push({ c, target });
  }

  // Characteristic length for scale-invariant steps & weights
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxR = 0;
  for (let j = 0; j < n; j++) {
    const kind = layout.kinds[j];
    if (kind === 'radius') maxR = Math.max(maxR, Math.abs(layout.values[j]));
  }
  for (const id of participating) {
    const e = entityMap.get(id)!;
    const pts = e.type === 'line' ? [e.p1, e.p2]
      : e.type === 'polyline' ? e.vertices
        : e.type === 'point' ? [e.position]
          : e.type === 'circle' || e.type === 'arc' ? [e.center] : [];
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  const L = Math.max(Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) : 0, maxR, 1e-9) || 1;

  // Inverse weights (W^-1). Anchored variables get a tiny inverse weight.
  const invW = new Float64Array(n);
  for (let j = 0; j < n; j++) invW[j] = layout.kinds[j] === 'angle' ? 1 / (L * L) : 1;
  const anchorEntity = (id: string) => {
    const slot = layout.entityOffsets.get(id);
    if (!slot) return;
    for (let k = 0; k < slot.count; k++) invW[slot.start + k] /= ANCHOR_WEIGHT;
  };
  const anchorPoint = (id: string, index: number) => {
    const slot = layout.entityOffsets.get(id);
    if (!slot) return;
    const e = slot.entity;
    const o = slot.start;
    let cols: number[] = [];
    if (e.type === 'line') cols = index === 1 ? [o + 2, o + 3] : [o, o + 1];
    else if (e.type === 'polyline') cols = index >= 0 && 2 * index + 1 < slot.count ? [o + 2 * index, o + 2 * index + 1] : [];
    else if (e.type === 'circle' || e.type === 'arc' || e.type === 'point') cols = [o, o + 1];
    for (const col of cols) invW[col] /= ANCHOR_WEIGHT;
  };
  if (anchors?.entityIds) for (const id of anchors.entityIds) anchorEntity(id);
  if (anchors?.points) for (const p of anchors.points) anchorPoint(p.entityId, p.index);

  // Active columns per row
  const rowCols: number[][] = rows.map((r) => {
    const cols: number[] = [];
    for (const id of new Set(r.c.entityIds)) {
      const slot = layout.entityOffsets.get(id);
      if (!slot) continue;
      for (let k = 0; k < slot.count; k++) cols.push(slot.start + k);
    }
    return cols;
  });

  const vars = layout.values.slice();
  const evaluate = (x: readonly number[]): number[][] | null => {
    const out: number[][] = [];
    for (const r of rows) {
      const eq = evalRow(r, layout, x, entityMap);
      if (!eq || eq.some((v) => !Number.isFinite(v))) return null;
      out.push(eq);
    }
    return out;
  };
  // Residual scaling: length-type equations divided by L, angular / normalized ones are already O(1).
  const scaleOf = (c: ParametricConstraint): number =>
    c.kind === 'parallel' || c.kind === 'perpendicular' || c.kind === 'angle' ? 1 : 1 / L;
  const norm2 = (res: number[][]): number => {
    let s = 0;
    for (let i = 0; i < res.length; i++) {
      const k = scaleOf(rows[i].c);
      for (const v of res[i]) s += (v * k) * (v * k);
    }
    return s;
  };

  let res = evaluate(vars);
  if (!res) return null;
  let f2 = norm2(res);
  const tol2 = 1e-26;
  let iter = 0;
  for (; iter < maxIter && f2 > tol2; iter++) {
    // Build scaled Jacobian rows (only active columns are non-zero)
    const jRows: Array<{ cols: number[]; vals: Float64Array; f: number }> = [];
    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri];
      const k = scaleOf(r.c);
      const cols = rowCols[ri];
      const base = res[ri];
      const derivs = base.map(() => new Float64Array(cols.length));
      for (let ci = 0; ci < cols.length; ci++) {
        const col = cols[ci];
        const orig = vars[col];
        const h = layout.kinds[col] === 'angle' ? 1e-7 : Math.max(1e-8 * L, 1e-11 * Math.abs(orig));
        vars[col] = orig + h;
        const plus = evalRow(r, layout, vars, entityMap);
        vars[col] = orig - h;
        const minus = evalRow(r, layout, vars, entityMap);
        vars[col] = orig;
        if (!plus || !minus) return null;
        for (let e = 0; e < base.length; e++) {
          let d = plus[e] - minus[e];
          if (r.c.kind === 'angle') d = wrapPi(d);
          derivs[e][ci] = (d / (2 * h)) * k;
        }
      }
      for (let e = 0; e < base.length; e++) jRows.push({ cols, vals: derivs[e], f: base[e] * k });
    }
    const m = jRows.length;
    if (m === 0) break;
    if (m > MAX_ROWS) return null;
    // A = J W^-1 J^T (m x m), sparse-aware dot products over active columns
    const dense = jRows.map((row) => {
      const d = new Map<number, number>();
      row.cols.forEach((col, i) => d.set(col, (d.get(col) ?? 0) + row.vals[i]));
      return d;
    });
    const A = new Float64Array(m * m);
    let trace = 0;
    for (let i = 0; i < m; i++) {
      for (let j = 0; j <= i; j++) {
        let s = 0;
        const di = dense[i], dj = dense[j];
        const [small, big] = di.size <= dj.size ? [di, dj] : [dj, di];
        for (const [col, v] of small) {
          const w = big.get(col);
          if (w !== undefined) s += v * w * invW[col];
        }
        A[i * m + j] = s;
        A[j * m + i] = s;
      }
      trace += A[i * m + i];
    }
    let lambda = Math.max(1e-14, 1e-10 * (trace / m));
    let accepted = false;
    for (let attempt = 0; attempt < 8 && !accepted; attempt++) {
      const Ad = A.slice();
      for (let i = 0; i < m; i++) Ad[i * m + i] += lambda;
      const y = new Float64Array(m);
      for (let i = 0; i < m; i++) y[i] = -jRows[i].f;
      if (!choleskySolve(Ad, m, y)) {
        lambda *= 100;
        continue;
      }
      const delta = new Float64Array(n);
      for (let i = 0; i < m; i++) {
        const row = jRows[i];
        for (let c = 0; c < row.cols.length; c++) delta[row.cols[c]] += row.vals[c] * y[i];
      }
      for (let j = 0; j < n; j++) delta[j] *= invW[j];
      // Backtracking line search on the scaled residual norm
      let alpha = 1;
      for (let ls = 0; ls < 12; ls++) {
        const trial = vars.slice();
        for (let j = 0; j < n; j++) trial[j] += alpha * delta[j];
        let ok = true;
        for (let j = 0; j < n; j++) {
          if (layout.kinds[j] === 'radius' && !(trial[j] > 0)) { ok = false; break; }
        }
        const tRes = ok ? evaluate(trial) : null;
        if (tRes) {
          const t2 = norm2(tRes);
          if (t2 < f2) {
            for (let j = 0; j < n; j++) vars[j] = trial[j];
            res = tRes;
            f2 = t2;
            accepted = true;
            break;
          }
        }
        alpha *= 0.5;
      }
      if (!accepted) lambda *= 100;
    }
    if (!accepted) break;
  }
  if (!(f2 <= 1e-18)) return null;

  const solved = unpack(layout, vars);
  const next: CadDocument = {
    ...doc,
    entities: doc.entities.map((e) => solved.get(e.id) ?? e),
  };
  return { doc: next, iterations: iter };
}

/**
 * Anchor policy for constraints the user just added or changed:
 * - pair constraints keep their first (reference) object in place;
 * - single-object dimensions keep the first point of the measured edge (or a circle's centre) in place.
 */
export function anchorsForConstraints(constraints: readonly ParametricConstraint[]): MinimalChangeAnchors {
  const entityIds: string[] = [];
  const points: Array<{ entityId: string; index: number }> = [];
  for (const c of constraints) {
    const [first, second] = c.entityIds;
    if (!first) continue;
    if (second && second !== first) {
      entityIds.push(first);
    } else {
      points.push({ entityId: first, index: c.pointIndices?.[0] ?? 0 });
      if (c.kind === 'radius' || c.kind === 'diameter') points.push({ entityId: first, index: 2 });
    }
  }
  return { entityIds, points };
}

/**
 * Run the minimal-change solve and verify the result with the classic solver's own residual measure
 * (identical tolerances & signed semantics); polish with the classic solver if needed.
 */
export function solveMinimalChangeVerified(
  doc: CadDocument,
  anchors?: MinimalChangeAnchors,
): CadDocument | null {
  const minimal = solveMinimalChange(doc, anchors);
  if (!minimal) return null;
  const check = solveConstraints(minimal.doc, 0, 1e-6, { skipAssociativeSync: true });
  if (check.converged) return check.doc;
  const polished = solveConstraints(minimal.doc, 160, 1e-6, { skipAssociativeSync: true });
  return polished.converged ? polished.doc : null;
}
