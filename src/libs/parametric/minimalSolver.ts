import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked } from '../core/colors';
import { isAngleOnArc, normalizeAngleSigned } from '../geom/vec';
import { evalParamExpr, resolveParameters } from './expressions';
import { evalConstraintEquations, packFreeVariables, readEdgeFromVars, readPtFromVars, symmetricAxisSupported, type VarLayout } from './dofAnalyzer';
import { isPointFix, resolveSingleConstraintPointPair, solveConstraints } from './solver';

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
 * Only the sketches (connected constraint groups) that contain an anchor are solved; when no anchors are given the
 * whole drawing is. Returns `null` when such a group uses a constraint kind without smooth equations here
 * (smooth, splines, bulged tangents, symmetric other than points / lines / circles / arcs / straight-segment polylines about a line, a polyline segment or
 * the midpoint axis) or is too large; callers then fall back to the classic solver.
 *
 * Rotations keep lengths: before solving, every line length and circle/arc radius that the constraints do not
 * already determine is held at its current value (rank-tested, so it never over-constrains). If that is not
 * possible the solve is repeated without those extra rows.
 */

export interface MinimalChangeAnchors {
  /** Entities whose every variable should stay put if possible (e.g. the reference object of a pair constraint). */
  entityIds?: Iterable<string>;
  /** Single points that should stay put (e.g. the reference end of a length dimension). */
  points?: Iterable<{ entityId: string; index: number }>;
  /**
   * Straight edges whose length may change without that being held (a line id, or `<polyline id>:<segment start>`),
   * e.g. the edges next to an arc whose radius changes.
   */
  freeLengths?: Iterable<string>;
  /**
   * Straight edges (same keys) that keep their direction where the lengths allow it, held after the lengths and
   * rank-tested like them: an edge next to a sketch angle moves along instead of turning.
   */
  keepDirections?: Iterable<string>;
}

export interface MinimalChangeResult {
  doc: CadDocument;
  iterations: number;
}

const MAX_VARS = 480;
const MAX_ROWS = 480;
const ANCHOR_WEIGHT = 1e10;
const SYMMETRY_AXIS_WEIGHT = 1e3;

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

function evalRow(row: Row, layout: VarLayout, vars: readonly number[], entityMap: Map<string, CadEntity>): number[] | null {
  const eq = evalConstraintEquations(row.c, row.target, layout, vars, entityMap);
  return eq && row.c.kind === 'tangent' ? withContactOnEdge(row.c, eq, layout, vars, entityMap) : eq;
}

/**
 * A straight edge and a circle or arc touch ON the edge and ON the arc (the classic solver and the check measure it
 * so). Two more equations: the distance by which the touching point lies beyond an end of the edge, and the length
 * of arc by which it lies beyond an end of the arc; both are zero while it lies on them. Without them the bottom of a
 * bracket stayed short while its end arc moved along, and the check refused the result as a conflict
 * (bindinger-valg-01 K8). The choice of which free lengths to hold is made without them (`lengthKeepingRows`), as
 * before, so they only add what the check already asks for.
 */
function withContactOnEdge(
  c: ParametricConstraint,
  eq: number[],
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): number[] {
  const [id0, id1] = c.entityIds;
  const e0 = entityMap.get(id0);
  const e1 = id1 ? entityMap.get(id1) : undefined;
  if (!e0 || !e1) return eq;
  const round0 = e0.type === 'circle' || e0.type === 'arc';
  const round1 = e1.type === 'circle' || e1.type === 'arc';
  if (round0 === round1) return eq;
  const roundId = round0 ? id0 : id1;
  const curve = (round0 ? e0 : e1) as Extract<CadEntity, { type: 'circle' | 'arc' }>;
  const s = readEdgeFromVars(round0 ? id1 : id0, round0 ? c.pointIndices?.[1] : c.pointIndices?.[0], undefined, layout, vars, entityMap);
  const ctr = readPtFromVars(roundId, 2, layout, vars, entityMap);
  if (!s || !ctr) return eq;
  const dx = s.q.x - s.p.x, dy = s.q.y - s.p.y;
  const l = Math.hypot(dx, dy);
  if (l < 1e-12) return eq;
  const t = ((ctr.x - s.p.x) * dx + (ctr.y - s.p.y) * dy) / l;
  const slot = layout.entityOffsets.get(roundId);
  const r = slot ? vars[slot.start + 2] : curve.radius;
  const offEdge = t < 0 ? t : t > l ? t - l : 0;
  if (curve.type !== 'arc') return [...eq, offEdge];
  const start = slot ? vars[slot.start + 3] : curve.startAngle;
  const end = slot ? vars[slot.start + 4] : curve.endAngle;
  // The direction from the centre to the touching point: square to the edge, towards it.
  const cross = (dx * (ctr.y - s.p.y) - dy * (ctr.x - s.p.x)) / l;
  const radial = Math.atan2(dy, dx) + (cross > 0 ? -Math.PI / 2 : Math.PI / 2);
  let offArc = 0;
  if (!isAngleOnArc(radial, start, end, curve.clockwise, 1e-12)) {
    const a = normalizeAngleSigned(radial - start);
    const b = normalizeAngleSigned(radial - end);
    offArc = (Math.abs(a) < Math.abs(b) ? a : b) * r;
  }
  return [...eq, offEdge, offArc];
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
  'distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter', 'angle', 'collinear', 'tangent', 'symmetric',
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

/** Constraints in the connected groups (over free entities) that contain one of `seedIds`. */
function constraintsInScope(
  constraints: readonly ParametricConstraint[],
  seedIds: ReadonlySet<string>,
  fixed: ReadonlySet<string>,
): ParametricConstraint[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (x !== r) {
      const nx = parent.get(x)!;
      parent.set(x, r);
      x = nx;
    }
    return r;
  };
  for (const c of constraints) {
    const free = c.entityIds.filter((id) => !fixed.has(id));
    for (const id of free) if (!parent.has(id)) parent.set(id, id);
    for (let k = 1; k < free.length; k++) {
      const ra = find(free[0]), rb = find(free[k]);
      if (ra !== rb) parent.set(ra, rb);
    }
  }
  const roots = new Set<string>();
  for (const id of seedIds) {
    if (parent.has(id)) roots.add(find(id));
    else if (fixed.has(id)) {
      // A Fixed (or locked) reference object: scope the sketches of the free objects constrained to it.
      for (const c of constraints) {
        if (!c.entityIds.includes(id)) continue;
        for (const other of c.entityIds) if (parent.has(other)) roots.add(find(other));
      }
    }
  }
  return constraints.filter((c) => c.entityIds.some((id) => parent.has(id) && roots.has(find(id))));
}

export function solveMinimalChange(
  doc: CadDocument,
  anchors?: MinimalChangeAnchors,
  maxIter = 40,
): MinimalChangeResult | null {
  const all = doc.constraints ?? [];
  if (all.length === 0) return { doc, iterations: 0 };
  const entityMap = new Map(doc.entities.map((e) => [e.id, e]));
  const fixed = new Set<string>();
  for (const c of all) if (c.kind === 'fix' && !isPointFix(c)) for (const id of c.entityIds) fixed.add(id);
  for (const e of doc.entities) if (isEntityLocked(e, doc)) fixed.add(e.id);

  // Scope to the sketches the change touches, so unrelated groups (with e.g. symmetric rules) cannot force a fallback.
  const seeds = new Set<string>();
  if (anchors?.entityIds) for (const id of anchors.entityIds) seeds.add(id);
  if (anchors?.points) for (const p of anchors.points) seeds.add(p.entityId);
  const constraints = seeds.size > 0 ? constraintsInScope(all, seeds, fixed) : all;
  if (constraints.length === 0) return { doc, iterations: 0 };

  for (const c of constraints) {
    if (!SUPPORTED_KINDS.has(c.kind)) return null;
    // Legacy indexed fixes (no anchor positions) are handled by the classic solver only.
    if (c.kind === 'fix' && (c.pointIndices?.length ?? 0) > 0 && !isPointFix(c)) return null;
    // Symmetric is modelled for points / lines / circles / arcs / straight-segment polylines about a line, a polyline's first segment or the midpoint axis.
    if (c.kind === 'symmetric' && !symmetricAxisSupported(c, entityMap)) return null;
  }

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

  // Inverse weights (W^-1). Anchored variables get a tiny inverse weight. When an anchor has to move anyway (e.g. the
  // reference end of a dimension whose variable also drives the width), a huge weight makes the system too stiff
  // to converge, so the solve is retried with softer anchor weights before giving up.
  const invW = new Float64Array(n);
  // Each column keeps its STRONGEST weight (never multiplied up by repeated anchors / several rules on one axis, which
  // would make the system too stiff for the damped steps).
  const colWeight = new Float64Array(n);
  const setWeights = (anchorWeight: number) => {
    colWeight.fill(1);
    const weigh = (col: number, w: number) => {
      if (w > colWeight[col]) colWeight[col] = w;
    };
    const anchorEntity = (id: string, w: number) => {
      const slot = layout.entityOffsets.get(id);
      if (!slot) return;
      for (let k = 0; k < slot.count; k++) weigh(slot.start + k, w);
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
      for (const col of cols) weigh(col, anchorWeight);
    };
    if (anchors?.entityIds) for (const id of anchors.entityIds) anchorEntity(id, anchorWeight);
    if (anchors?.points) for (const p of anchors.points) anchorPoint(p.entityId, p.index);
    // A symmetry axis is a reference (the classic solver never moves it): prefer moving the mirrored objects. A mild
    // weight only (softened with the anchors on retries), so an axis that a dimension drives can still follow it.
    const axisWeight = Math.min(SYMMETRY_AXIS_WEIGHT, anchorWeight);
    for (const r of rows) if (r.c.kind === 'symmetric' && r.c.entityIds[2]) anchorEntity(r.c.entityIds[2], axisWeight);
    for (let j = 0; j < n; j++) invW[j] = (layout.kinds[j] === 'angle' ? 1 / (L * L) : 1) / colWeight[j];
  };
  setWeights(ANCHOR_WEIGHT);

  const colsOf = (r: Row): number[] => {
    const cols: number[] = [];
    for (const id of new Set(r.c.entityIds)) {
      const slot = layout.entityOffsets.get(id);
      if (!slot) continue;
      for (let k = 0; k < slot.count; k++) cols.push(slot.start + k);
    }
    return cols;
  };
  // Residual scaling: length-type equations divided by L, angular / normalized ones are already O(1).
  const scaleOf = (c: ParametricConstraint): number =>
    c.kind === 'parallel' || c.kind === 'perpendicular' || c.kind === 'angle' ? 1 : 1 / L;

  /** Scaled Jacobian rows of `r` at `x` (one per equation), plus the scaled residuals. */
  const jacobianOf = (
    r: Row,
    cols: readonly number[],
    x: number[],
    base: readonly number[],
  ): Float64Array[] | null => {
    const k = scaleOf(r.c);
    const derivs = base.map(() => new Float64Array(cols.length));
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci];
      const orig = x[col];
      const h = layout.kinds[col] === 'angle' ? 1e-7 : Math.max(1e-8 * L, 1e-11 * Math.abs(orig));
      x[col] = orig + h;
      const plus = evalRow(r, layout, x, entityMap);
      x[col] = orig - h;
      const minus = evalRow(r, layout, x, entityMap);
      x[col] = orig;
      if (!plus || !minus) return null;
      for (let e = 0; e < base.length; e++) {
        let d = plus[e] - minus[e];
        if (r.c.kind === 'angle') d = wrapPi(d);
        derivs[e][ci] = (d / (2 * h)) * k;
      }
    }
    return derivs;
  };

  /** Damped Gauss-Newton with weighted minimum-norm steps over `rs`; returns the solved variables or null. */
  const run = (rs: readonly Row[]): { vars: number[]; iter: number } | null => {
    const rowCols = rs.map(colsOf);
    const vars = layout.values.slice();
    const evaluate = (x: readonly number[]): number[][] | null => {
      const out: number[][] = [];
      for (const r of rs) {
        const eq = evalRow(r, layout, x, entityMap);
        if (!eq || eq.some((v) => !Number.isFinite(v))) return null;
        out.push(eq);
      }
      return out;
    };
    const norm2 = (res: number[][]): number => {
      let s = 0;
      for (let i = 0; i < res.length; i++) {
        const k = scaleOf(rs[i].c);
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
      const jRows: Array<{ cols: number[]; vals: Float64Array; f: number }> = [];
      for (let ri = 0; ri < rs.length; ri++) {
        const r = rs[ri];
        const k = scaleOf(r.c);
        const cols = rowCols[ri];
        const base = res[ri];
        const derivs = jacobianOf(r, cols, vars, base);
        if (!derivs) return null;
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
    return f2 <= 1e-18 ? { vars, iter } : null;
  };

  const freeLengths = new Set(anchors?.freeLengths ?? []);
  const keepDirections = new Set(anchors?.keepDirections ?? []);
  const keepRows = n <= MAX_KEEP_VARS
    ? lengthKeepingRows(rows, layout, participating, entityMap, colsOf, jacobianOf, freeLengths, keepDirections,
      keepDirections.size ? [...colWeight.keys()].filter((j) => colWeight[j] >= ANCHOR_WEIGHT) : [])
    : [];
  const useKeep = keepRows.length > 0 && rows.length + keepRows.length <= MAX_ROWS;
  const hasAnchors = Boolean(anchors?.entityIds || anchors?.points);
  let solvedVars: { vars: number[]; iter: number } | null = null;
  for (const w of hasAnchors ? [ANCHOR_WEIGHT, 1e5, 1e2] : [ANCHOR_WEIGHT]) {
    if (w !== ANCHOR_WEIGHT) setWeights(w);
    solvedVars = (useKeep ? run([...rows, ...keepRows]) : null) ?? run(rows);
    if (solvedVars) break;
  }
  if (!solvedVars) return null;

  const solved = unpack(layout, solvedVars.vars);
  const next: CadDocument = {
    ...doc,
    entities: doc.entities.map((e) => solved.get(e.id) ?? e),
  };
  return { doc: next, iterations: solvedVars.iter };
}

const MAX_KEEP_VARS = 240;

/**
 * "Keep this length" rows for every line length and circle/arc radius that the constraints leave free, selected by
 * rank (Gram-Schmidt on the Jacobian at the current geometry) so they never over-constrain the sketch.
 */
function lengthKeepingRows(
  rows: readonly Row[],
  layout: VarLayout,
  participating: ReadonlySet<string>,
  entityMap: Map<string, CadEntity>,
  colsOf: (r: Row) => number[],
  jacobianOf: (r: Row, cols: readonly number[], x: number[], base: readonly number[]) => Float64Array[] | null,
  freeLengths: ReadonlySet<string> = new Set(),
  keepDirections: ReadonlySet<string> = new Set(),
  anchoredCols: readonly number[] = [],
): Row[] {
  const n = layout.values.length;
  const x = layout.values.slice();
  const basis: Float64Array[] = [];
  /** Add a row to the orthonormal basis if it is independent; returns whether it was. */
  const addIndependent = (cols: readonly number[], vals: Float64Array): boolean => {
    const v = new Float64Array(n);
    for (let i = 0; i < cols.length; i++) v[cols[i]] += vals[i];
    let n0 = 0;
    for (let j = 0; j < n; j++) n0 += v[j] * v[j];
    if (!(n0 > 0)) return false;
    for (let pass = 0; pass < 2; pass++) {
      for (const b of basis) {
        let d = 0;
        for (let j = 0; j < n; j++) d += v[j] * b[j];
        if (d !== 0) for (let j = 0; j < n; j++) v[j] -= d * b[j];
      }
    }
    let n1 = 0;
    for (let j = 0; j < n; j++) n1 += v[j] * v[j];
    if (!(n1 > 1e-12 * n0)) return false;
    const inv = 1 / Math.sqrt(n1);
    for (let j = 0; j < n; j++) v[j] *= inv;
    basis.push(v);
    return true;
  };
  for (const r of rows) {
    const base = evalRow(r, layout, x, entityMap);
    if (!base) return [];
    const cols = colsOf(r);
    const derivs = jacobianOf(r, cols, x, base);
    if (!derivs) return [];
    // Only the rule's own equations: the touching rows of a tangent (`withContactOnEdge`) do not decide what is held.
    const own = r.c.kind === 'tangent' ? evalConstraintEquations(r.c, r.target, layout, x, entityMap)?.length ?? 0 : derivs.length;
    for (const d of derivs.slice(0, own)) addIndependent(cols, d);
  }
  if (basis.length >= n) return [];
  const candidates: Row[] = [];
  // Radii first (a tangent line should move rather than a circle grow), then line lengths.
  for (const id of participating) {
    const slot = layout.entityOffsets.get(id);
    const e = slot?.entity;
    if (e && (e.type === 'circle' || e.type === 'arc')) {
      candidates.push({ c: { id: `keep_r_${id}`, kind: 'radius', category: 'dimensional', entityIds: [id] } as ParametricConstraint, target: x[slot!.start + 2] });
    }
  }
  for (const id of participating) {
    const slot = layout.entityOffsets.get(id);
    const e = slot?.entity;
    if (e && e.type === 'line' && !freeLengths.has(id)) {
      const o = slot!.start;
      const len = Math.hypot(x[o + 2] - x[o], x[o + 3] - x[o + 1]);
      if (len > 1e-9) candidates.push({ c: { id: `keep_l_${id}`, kind: 'distance', category: 'dimensional', entityIds: [id] } as ParametricConstraint, target: len });
    }
  }
  // Straight polyline edges too, so an angle or radius on one edge does not stretch the edges next to it.
  for (const id of participating) {
    const slot = layout.entityOffsets.get(id);
    const e = slot?.entity;
    if (!e || e.type !== 'polyline') continue;
    const o = slot!.start;
    const count = e.vertices.length;
    const segments = e.closed ? count : count - 1;
    for (let k = 0; k < segments; k++) {
      if (Math.abs(e.vertices[k].bulge ?? 0) > 1e-9 || freeLengths.has(`${id}:${k}`)) continue;
      const m = (k + 1) % count;
      const len = Math.hypot(x[o + 2 * m] - x[o + 2 * k], x[o + 2 * m + 1] - x[o + 2 * k + 1]);
      if (len > 1e-9) {
        candidates.push({
          c: { id: `keep_l_${id}_${k}`, kind: 'distance', category: 'dimensional', entityIds: [id], pointIndices: [k, m] } as ParametricConstraint,
          target: len,
        });
      }
    }
  }
  // Then the directions asked for (after the lengths, so a closed outline still keeps its edge lengths first).
  const directions: Row[] = [];
  for (const id of participating) {
    const slot = layout.entityOffsets.get(id);
    const e = slot?.entity;
    if (!e || (e.type !== 'line' && e.type !== 'polyline')) continue;
    const o = slot!.start;
    const count = e.type === 'line' ? 2 : e.vertices.length;
    const segments = e.type === 'line' ? 1 : e.closed ? count : count - 1;
    for (let k = 0; k < segments; k++) {
      const key = e.type === 'line' ? id : `${id}:${k}`;
      if (!keepDirections.has(key) || (e.type === 'polyline' && Math.abs(e.vertices[k].bulge ?? 0) > 1e-9)) continue;
      const m = (k + 1) % count;
      const dx = x[o + 2 * m] - x[o + 2 * k];
      const dy = x[o + 2 * m + 1] - x[o + 2 * k + 1];
      if (Math.hypot(dx, dy) <= 1e-9) continue;
      directions.push({
        c: { id: `keep_a_${key}`, kind: 'angle', category: 'dimensional', entityIds: [id], pointIndices: [k, m] } as ParametricConstraint,
        target: (Math.atan2(dy, dx) * 180) / Math.PI,
      });
    }
  }
  const out: Row[] = [];
  const select = (list: readonly Row[]) => {
    for (const r of list) {
      if (basis.length >= n) break;
      const base = evalRow(r, layout, x, entityMap);
      if (!base) continue;
      const cols = colsOf(r);
      const derivs = jacobianOf(r, cols, x, base);
      if (!derivs || derivs.length !== 1) continue;
      if (addIndependent(cols, derivs[0])) out.push(r);
    }
  };
  select(candidates);
  if (directions.length) {
    // A kept direction must not take the place of an anchor (it would turn the anchored reference instead): the
    // anchored variables count as held before any direction is.
    for (const col of anchoredCols) addIndependent([col], Float64Array.of(1));
    select(directions);
  }
  return out;
}

/**
 * Anchor policy for constraints the user just added or changed:
 * - pair constraints keep their first (reference) object in place, EXCEPT when positioning a hole (circle/arc) against
 *   a plate/outline (polyline/line) that was created earlier: the plate stays put and the hole moves (K1);
 * - single-object dimensions keep the first point of the measured edge (or a circle's centre) in place.
 */
export function anchorsForConstraints(
  constraints: readonly ParametricConstraint[],
  entities: readonly CadEntity[],
): MinimalChangeAnchors {
  const entitiesById = new Map<string, CadEntity>();
  const entityOrder = new Map<string, number>();
  entities.forEach((entity, idx) => {
    entitiesById.set(entity.id, entity);
    entityOrder.set(entity.id, idx);
  });
  const entityIds: string[] = [];
  const points: Array<{ entityId: string; index: number }> = [];
  const isRound = (e: CadEntity | undefined) => e?.type === 'circle' || e?.type === 'arc';
  const isPlateEdge = (e: CadEntity | undefined) => e?.type === 'polyline' || e?.type === 'line';
  for (const c of constraints) {
    const [first, second] = c.entityIds;
    if (!first) continue;
    if (second && second !== first) {
      const eFirst = entitiesById.get(first);
      const eSecond = entitiesById.get(second);
      const isPositionalDist = c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist';
      const plateCameFirst =
        isPositionalDist &&
        isRound(eFirst) &&
        isPlateEdge(eSecond) &&
        (entityOrder.get(second) ?? Infinity) < (entityOrder.get(first) ?? -1);
      entityIds.push(plateCameFirst ? second : first);
      // Symmetric: the axis stays too — only the second object is mirrored into place (same as the classic solver).
      if (c.kind === 'symmetric' && c.entityIds[2]) entityIds.push(c.entityIds[2]);
    } else {
      let index = c.pointIndices?.[0] ?? 0;
      if (c.kind === 'radius' || c.kind === 'diameter') {
        // A circle / arc keeps its centre; a curved polyline segment keeps its first vertex.
        index = entitiesById.get(first)?.type === 'polyline' ? (c.pointIndices?.[0] ?? 0) : 2;
      } else if (!second && (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist')) {
        // A legacy stored index can differ from the actual first point of the dimension.
        const entity = entitiesById.get(first);
        const pair = entity && resolveSingleConstraintPointPair(entity, c.pointIndices?.[0], c.pointIndices?.[1]);
        if (pair) index = pair[0];
      }
      points.push({ entityId: first, index });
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
