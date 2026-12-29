import type { CadDocument, CadEntity, ParametricConstraint, PolylineEntity } from '../core/types';
import { isEntityLocked } from '../core/colors';
import { evalParamExpr, resolveParameters } from './expressions';
import {
  DEFAULT_PRIORITY_RELAX_ITER,
  directedConstraintAngle,
  extractConstraintComponent,
  hasCollapsedConstrainedEntity,
  hasCollapsedEntityGeometry,
  isPointFix,
  isWholeEntityFix,
  movesPinnedPoint,
  resolveCoincidentPointIndices,
  resolveSingleConstraintPointPair,
  CONSTRAINT_SOLVE_TOLERANCE,
  editPins,
  largestShift,
  pinMiss,
  shiftedAlongPins,
  solveConstraints,
  type SolveOptions,
  type SolvePin,
  type SolveResult,
} from './solver';
import { syncAssociativeDimensions, syncAssociativeHatches } from './associative';
import { solveMinimalChangeVerified, type MinimalChangeAnchors } from './minimalSolver';
import { bulgeRadiusPerChord, polylineSegmentBulge, polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';
import { describeConstraint, paramMsg } from './parametricText';
import { gripHoldRules } from './figureOrigin';

/** Plain-language conflict warning (no internal ids) — "Conflicting constraints: …; geometry rolled back." */
function conflictWarning(doc: CadDocument, ids: readonly string[]): string {
  const byId = new Map((doc.constraints ?? []).map((c) => [c.id, c]));
  const list = ids
    .slice(0, 3)
    .map((id) => byId.get(id))
    .filter((c): c is ParametricConstraint => Boolean(c))
    .map((c) => `"${describeConstraint(c, doc)}"`)
    .join(', ');
  return `${paramMsg('conflictBetween', { list })} ${paramMsg('conflictFix')} ${paramMsg('rolledBack')}`;
}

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
  remainingForSelection: (entityIds: readonly string[]) => number | null;
  summary: string;
}

export type VarKind = 'pos' | 'radius' | 'angle';

export interface VarLayout {
  entityOffsets: Map<string, { start: number; count: number; entity: CadEntity }>;
  values: number[];
  kinds: VarKind[];
}

export function packFreeVariables(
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

export function readPtFromVars(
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

export function readEdgeFromVars(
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
/** Symmetric rules the equation model covers (same pairing as solver.ts `symmetry`). */
export function symmetricAxisSupported(c: ParametricConstraint, entityMap: Map<string, CadEntity>): boolean {
  const [ia, ib, iax] = c.entityIds;
  const a = entityMap.get(ia), b = entityMap.get(ib);
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'polyline' && b.type === 'polyline') {
    // Straight-segment polylines pair vertex by vertex (bulges are not solver variables here).
    if (a.vertices.length !== b.vertices.length || a.vertices.length === 0 || !!a.closed !== !!b.closed) return false;
    if (a.vertices.some((v) => (v.bulge ?? 0) !== 0) || b.vertices.some((v) => (v.bulge ?? 0) !== 0)) return false;
  } else if (a.type === 'arc' && b.type === 'arc') {
    // As mirrorEntity: the mirror swaps the ends and keeps the turning direction.
    if (!!a.clockwise !== !!b.clockwise) return false;
  } else if (a.type !== 'point' && a.type !== 'line' && a.type !== 'circle') return false;
  if (!iax) return true; // midpoint axis, inferred like the classic solver
  const ax = entityMap.get(iax);
  return Boolean(ax && (ax.type === 'line' || (ax.type === 'polyline' && ax.vertices.length >= 2)));
}

/**
 * Symmetric: the mirror of the first object must coincide with the second (points; line ends p1/p2; circle / arc centre +
 * equal radius, arc ends swapped; straight-segment polyline vertices pairwise). The axis is the picked line / the first segment of a picked polyline, or — without an axis object —
 * the line through the midpoint of both centroids, perpendicular to their larger separation (as solver.ts). The
 * direction of that inferred axis is chosen from the stored geometry, so it stays fixed during one solve.
 */
function symmetricEquations(
  c: ParametricConstraint,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): number[] | null {
  if (!symmetricAxisSupported(c, entityMap)) return null;
  const [ia, ib, iax] = c.entityIds;
  const a = entityMap.get(ia)!, b = entityMap.get(ib)!;
  let px: number, py: number, dx: number, dy: number;
  if (iax) {
    const p = readPtFromVars(iax, 0, layout, vars, entityMap);
    const q = readPtFromVars(iax, 1, layout, vars, entityMap);
    if (!p || !q) return null;
    px = p.x; py = p.y; dx = q.x - p.x; dy = q.y - p.y;
  } else {
    // As solver.ts: the axis goes through the midpoint of both centroids (line ends / polyline vertices / centre /
    // position) of the STORED geometry and stays fixed for this solve; perpendicular to their larger separation.
    const stored = (e: CadEntity): { x: number; y: number } => {
      if (e.type === 'line') return { x: (e.p1.x + e.p2.x) / 2, y: (e.p1.y + e.p2.y) / 2 };
      if (e.type === 'polyline') {
        let x = 0, y = 0;
        for (const v of e.vertices) { x += v.x; y += v.y; }
        return { x: x / e.vertices.length, y: y / e.vertices.length };
      }
      return e.type === 'point' ? e.position : e.type === 'circle' || e.type === 'arc' ? e.center : { x: 0, y: 0 };
    };
    const ga = stored(a), gb = stored(b);
    const vertical = Math.abs(ga.x - gb.x) >= Math.abs(ga.y - gb.y);
    px = (ga.x + gb.x) / 2; py = (ga.y + gb.y) / 2; dx = vertical ? 0 : 1; dy = vertical ? 1 : 0;
  }
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 1e-18)) return null;
  const out: number[] = [];
  const pair = (idx: number | undefined, idxB: number | undefined = idx): boolean => {
    const s = readPtFromVars(ia, idx, layout, vars, entityMap);
    const t = readPtFromVars(ib, idxB, layout, vars, entityMap);
    if (!s || !t) return false;
    const k = ((s.x - px) * dx + (s.y - py) * dy) / l2;
    out.push(2 * (px + k * dx) - s.x - t.x, 2 * (py + k * dy) - s.y - t.y);
    return true;
  };
  const radius = (id: string, e: CadEntity) => {
    const slot = layout.entityOffsets.get(id);
    return slot ? vars[slot.start + 2] : e.type === 'circle' || e.type === 'arc' ? e.radius : NaN;
  };
  if (a.type === 'point') return pair(undefined) ? out : null;
  if (a.type === 'line') return pair(0) && pair(1) ? out : null;
  if (a.type === 'polyline') {
    for (let i = 0; i < a.vertices.length; i++) if (!pair(i)) return null;
    return out;
  }
  if (a.type === 'arc') {
    // Centre, equal radius, and the mirrored start point is b's end point (and vice versa), as mirrorEntity.
    if (!pair(2) || !pair(0, 1) || !pair(1, 0)) return null;
    out.push(radius(ib, b) - radius(ia, a));
    return out;
  }
  if (!pair(undefined)) return null;
  out.push(radius(ib, b) - radius(ia, a));
  return out;
}

export function evalConstraintEquations(
  c: ParametricConstraint,
  target: number | undefined,
  layout: VarLayout,
  vars: readonly number[],
  entityMap: Map<string, CadEntity>,
): number[] | null {
  const [id0, id1] = c.entityIds;
  const e0 = entityMap.get(id0);
  if (!e0) return null;
  const e1 = id1 ? entityMap.get(id1) : undefined;
  const i0 = c.pointIndices?.[0];
  const i1 = c.pointIndices?.[1];
  const def0 = defaultPointIndex(e0);
  const def1 = defaultPointIndex(e1);
  if (c.kind === 'symmetric') return symmetricEquations(c, layout, vars, entityMap);
  switch (c.kind) {
    case 'fix': {
      // Point-level Fix: each pinned point stays at its anchor (whole-entity fixes are removed from the variables).
      const at = c.anchorPoints;
      if (!c.pointIndices?.length || !at || at.length !== c.pointIndices.length) return null;
      const out: number[] = [];
      for (let k = 0; k < c.pointIndices.length; k++) {
        const p = readPtFromVars(id0, c.pointIndices[k], layout, vars, entityMap);
        if (!p) return null;
        out.push(p.x - at[k].x, p.y - at[k].y);
      }
      return out;
    }
    case 'horizontal':
    case 'vertical':
    case 'distance':
    case 'horizontalDist':
    case 'verticalDist': {
      if (c.kind === 'distance' && c.parallelDistance) {
        const a = readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap);
        const b = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
        if (!a || !b || target === undefined) return null;
        const dx = a.q.x - a.p.x, dy = a.q.y - a.p.y;
        const length = Math.hypot(dx, dy);
        if (!(length > 1e-9)) return null;
        // Both ends must lie on the SAME offset line, even for an antiparallel selection.
        const h = (p: { x: number; y: number }) => ((p.y - a.p.y) * dx - (p.x - a.p.x) * dy) / length;
        const hp = h(b.p), hq = h(b.q);
        const goal = hp + hq < 0 ? -target : target;
        return [hp - goal, hq - goal];
      }
      const indices = id1 ? [i0 ?? def0, i1 ?? def1] : resolveSingleConstraintPointPair(e0, i0, i1);
      if (!indices) return null;
      const p = readPtFromVars(id0, indices[0], layout, vars, entityMap);
      const q = readPtFromVars(id1 ?? id0, indices[1], layout, vars, entityMap);
      if (!p || !q) return null;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      if (c.kind === 'horizontal') return [dy];
      if (c.kind === 'vertical') return [dx];
      if (target === undefined) return null;
      if (c.kind === 'distance') return [Math.hypot(dx, dy) - target];
      const offset = c.kind === 'horizontalDist' ? dx : dy;
      return [(target <= 0 ? offset : Math.abs(offset)) - target];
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
    case 'radius':
    case 'diameter': {
      if (target === undefined) return null;
      if (e0.type === 'polyline' && !id1) {
        // Curved polyline segment: its included angle (bulge) stays, so the radius follows the chord.
        const start = polylineSegmentStart(e0, i0, i1);
        const bulge = polylineSegmentBulge(e0, i0, i1);
        if (start < 0 || !bulge) return null;
        const p = readPtFromVars(id0, start, layout, vars, entityMap);
        const q = readPtFromVars(id0, polylineSegmentEnd(e0, start), layout, vars, entityMap);
        if (!p || !q) return null;
        const r = Math.hypot(q.x - p.x, q.y - p.y) * bulgeRadiusPerChord(bulge);
        return [(c.kind === 'diameter' ? 2 * r : r) - target];
      }
      const r = readRadiusFromVars(id0, layout, vars, entityMap);
      if (r === null) return null;
      return [(c.kind === 'diameter' ? 2 * r : r) - target];
    }
    case 'angle': {
      if (target === undefined) return null;
      const s = id1 ? readEdgeFromVars(id0, i0, undefined, layout, vars, entityMap) : readEdgeFromVars(id0, i0, i1, layout, vars, entityMap);
      if (!s) return null;
      const as = Math.atan2(s.q.y - s.p.y, s.q.x - s.p.x);
      if (!id1) return [wrapPi(as - target * DEG2RAD_EQ)];
      const t = readEdgeFromVars(id1, i1, undefined, layout, vars, entityMap);
      if (!t) return null;
      const at = Math.atan2(t.q.y - t.p.y, t.q.x - t.p.x);
      return [wrapPi(at - as - directedConstraintAngle(c, target) * DEG2RAD_EQ)];
    }
    case 'collinear': {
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
    case 'tangent': {
      // Smooth tangency on the branch the geometry is closest to (external/internal, either side of the line).
      // Bulged polyline segments are left to the classic solver.
      if (!id1 || !e0 || !e1) return null;
      if ((e0.type === 'polyline' && e0.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-9)) ||
          (e1.type === 'polyline' && e1.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-9))) return null;
      const round0 = e0.type === 'circle' || e0.type === 'arc';
      const round1 = e1.type === 'circle' || e1.type === 'arc';
      if (round0 && round1) {
        const c0 = readPtFromVars(id0, 2, layout, vars, entityMap);
        const c1 = readPtFromVars(id1, 2, layout, vars, entityMap);
        const r0 = readRadiusFromVars(id0, layout, vars, entityMap);
        const r1 = readRadiusFromVars(id1, layout, vars, entityMap);
        if (!c0 || !c1 || r0 === null || r1 === null) return null;
        const d = Math.hypot(c1.x - c0.x, c1.y - c0.y);
        const ext = d - (r0 + r1);
        const int = d - Math.abs(r0 - r1);
        return [Math.abs(ext) <= Math.abs(int) ? ext : int];
      }
      if (round0 === round1) return null;
      const roundId = round0 ? id0 : id1;
      const segId = round0 ? id1 : id0;
      const s = readEdgeFromVars(segId, round0 ? i1 : i0, undefined, layout, vars, entityMap);
      const ctr = readPtFromVars(roundId, 2, layout, vars, entityMap);
      const r = readRadiusFromVars(roundId, layout, vars, entityMap);
      if (!s || !ctr || r === null) return null;
      const dx = s.q.x - s.p.x, dy = s.q.y - s.p.y;
      const l = Math.hypot(dx, dy);
      if (l < 1e-12) return null;
      return [Math.abs(dx * (ctr.y - s.p.y) - dy * (ctr.x - s.p.x)) / l - r];
    }
    default:
      return null;
  }
}

const DEG2RAD_EQ = Math.PI / 180;
function wrapPi(a: number): number {
  let x = a % (2 * Math.PI);
  if (x > Math.PI) x -= 2 * Math.PI;
  if (x < -Math.PI) x += 2 * Math.PI;
  return x;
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
  if (c.kind === 'parallel' || c.kind === 'perpendicular' || c.kind === 'angle') {
    return 1e-6; // dimensionless: normalized direction cross/dot products, angles in radians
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
      rows[r][col] = (c.kind === 'angle' ? wrapPi(plus[r] - minus[r]) : plus[r] - minus[r]) / step;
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

type MotionProjection = {
  offsets: VarLayout['entityOffsets'];
  rows: Float64Array[];
};

/** Express each coordinate's motion in terms of the component's independent free coordinates. */
function projectMotions(
  layout: VarLayout,
  basis: ReadonlyArray<{ pivotCol: number; row: Float64Array }>,
): MotionProjection {
  const nVars = layout.values.length;
  const nFree = nVars - basis.length;
  if (nFree === 0) return { offsets: layout.entityOffsets, rows: [] };
  const pivots = new Set(basis.map((b) => b.pivotCol));
  const motions = Array.from({ length: nVars }, () => new Float64Array(nFree));
  let free = 0;
  for (let col = 0; col < nVars; col++) {
    if (!pivots.has(col)) motions[col][free++] = 1;
  }
  for (let i = basis.length - 1; i >= 0; i--) {
    const { pivotCol, row } = basis[i];
    for (let col = 0; col < nVars; col++) {
      if (col === pivotCol || Math.abs(row[col]) < 1e-14) continue;
      for (let j = 0; j < nFree; j++) motions[pivotCol][j] -= row[col] * motions[col][j];
    }
  }
  return { offsets: layout.entityOffsets, rows: motions };
}

function motionRank({ offsets, rows }: MotionProjection, entityIds: Iterable<string>): number {
  if (rows.length === 0) return 0;
  const projected: Array<{ pivotCol: number; row: Float64Array }> = [];
  for (const id of entityIds) {
    const { start, count } = offsets.get(id)!;
    for (let col = start; col < start + count; col++) tryInsertBasisRow(projected, rows[col]);
  }
  return projected.length;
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
  remainingByEntity: Map<string, number>;
  projectionByEntity: Map<string, MotionProjection>;
} {
  const remainingByEntity = new Map<string, number>();
  const projectionByEntity = new Map<string, MotionProjection>();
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
      remainingByEntity,
      projectionByEntity,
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
    if ((c.kind === 'fix' && !isPointFix(c)) || redundantSet.has(c.id) || conflictSet.has(c.id)) continue;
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
    let canProject = !flagFailedSolveConflicts && layout.entityOffsets.size === eids.length;
    const usableConstraints: ParametricConstraint[] = [];

    for (const c of cList) {
      const target = evalTarget(c);
      const curEval = computeConstraintRowsAt(c, target, layout, layout.values, entityMap, compScale);
      if (!curEval) {
        canProject = false;
        continue;
      }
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
      // An inferred symmetry axis can move when the next solve infers a new axis.
      // Its frozen linearisation is suitable for detecting dependent rules, but not for reporting motion.
      if (isSatisfied && pertEval && (c.kind !== 'symmetric' || c.entityIds[2]) &&
          c.entityIds.every((id) => layout.entityOffsets.has(id) || fixedEntityIds.has(id))) {
        usableConstraints.push(c);
      } else {
        canProject = false;
      }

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
    if (canProject && basisCur.length === basisPert.length) {
      const projection = projectMotions(layout, basisCur);
      for (const id of layout.entityOffsets.keys()) {
        remainingByEntity.set(id, motionRank(projection, [id]));
        projectionByEntity.set(id, projection);
      }
    } else if (!flagFailedSolveConflicts && usableConstraints.length > 0) {
      // Supported, satisfied equations can still prove some members immobile.
      // Dropping rules admits extra motions, so only zero ranks from this subset are conclusive.
      const usableCur: typeof basisCur = [];
      const usablePert: typeof basisPert = [];
      for (const c of usableConstraints) {
        const target = evalTarget(c);
        const current = computeConstraintRowsAt(c, target, layout, layout.values, entityMap, compScale);
        const perturbed = computeConstraintRowsAt(c, target, layout, perturbedBase, entityMap, compScale);
        for (const row of current?.rows ?? []) tryInsertBasisRow(usableCur, row);
        for (const row of perturbed?.rows ?? []) tryInsertBasisRow(usablePert, row);
      }
      if (usableCur.length > 0 && usableCur.length === usablePert.length) {
        const projection = projectMotions(layout, usableCur);
        for (const id of layout.entityOffsets.keys()) {
          if (motionRank(projection, [id]) === 0) remainingByEntity.set(id, 0);
        }
      }
    }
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
    remainingByEntity,
    projectionByEntity,
  };
}

const LOCAL_RANK_VARS = 160;

/** Rank test of one candidate against the constraints around it (bounded neighbourhood; see caller). */
function localCandidateIndependent(
  cand: ParametricConstraint,
  around: readonly ParametricConstraint[],
  entityMap: Map<string, CadEntity>,
  fixed: ReadonlySet<string>,
  evalTarget: (c: ParametricConstraint) => number | undefined,
): boolean {
  const set = new Set<string>();
  let vars = 0;
  const tryAdd = (id: string): void => {
    if (set.has(id) || fixed.has(id)) return;
    const e = entityMap.get(id);
    if (!e) return;
    const n = entityBaseDof(e);
    if (vars + n > LOCAL_RANK_VARS) return;
    set.add(id);
    vars += n;
  };
  for (const id of cand.entityIds) tryAdd(id);
  if (set.size === 0) return false;
  // Two rings of neighbours through the existing constraints.
  for (let ring = 0; ring < 2; ring++) {
    const snapshot = [...set];
    for (const c of around) if (c.entityIds.some((id) => snapshot.includes(id))) for (const id of c.entityIds) tryAdd(id);
  }
  const layout = packFreeVariables(entityMap, set, fixed as Set<string>);
  if (layout.values.length === 0) return false;
  const touching = around.filter((c) => c.entityIds.some((id) => set.has(id)));
  const scale = computeComponentScale([...set], [...touching, cand], entityMap, evalTarget);
  const basis: Array<{ pivotCol: number; row: Float64Array }> = [];
  for (const c of touching) {
    const rows = computeConstraintRowsAt(c, evalTarget(c), layout, layout.values, entityMap, scale);
    if (rows) for (const r of rows.rows) tryInsertBasisRow(basis, r);
  }
  const rows = computeConstraintRowsAt(cand, evalTarget(cand), layout, layout.values, entityMap, scale);
  if (!rows) return true; // not modelled numerically: the conflict-safe apply step validates it
  let independent = false;
  for (const r of rows.rows) {
    let n2 = 0;
    for (let k = 0; k < r.length; k++) n2 += r[k] * r[k];
    if (n2 < 1e-18) continue;
    if (tryInsertBasisRow(basis, r)) independent = true;
  }
  return independent;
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
  if (c.parallelDistance) return 2;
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
  options?: { flagFailedSolveConflicts?: boolean; skipJacobianRedundancy?: boolean },
): ParametricDofAnalysis {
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
    if (c.parallelDistance) return 'gap:' + c.entityIds.map((id, i) => id + '#' + (c.pointIndices?.[i] ?? 0)).sort().join('|');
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
    const rawTarget = evalConstraintTarget(c);
    const target = c.kind === 'angle' && rawTarget !== undefined ? directedConstraintAngle(c, rawTarget) : rawTarget;
    const prev = seenConstraintKeys.get(key);
    if (!prev) {
      seenConstraintKeys.set(key, { first: c, target });
    } else if (
      prev.target !== undefined &&
      target !== undefined &&
      (c.kind === 'angle'
        ? Math.abs(wrapPi((prev.target - target) * DEG2RAD_EQ)) > 1e-4 * DEG2RAD_EQ
        : Math.abs(prev.target - target) > 1e-4)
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
    if (isWholeEntityFix(c)) {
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
        for (const c of group) addConflictId(c.id);
      }
    }
    const allRadiusDims = list.filter((c) => c.kind === 'radius' || c.kind === 'diameter');
    // On a polyline each curved segment has its own radius: compare only rules on the same segment.
    const radiusGroups: ParametricConstraint[][] = [allRadiusDims];
    if (ent.type === 'polyline' && allRadiusDims.length > 1) {
      const bySegment = new Map<number, ParametricConstraint[]>();
      for (const c of allRadiusDims) {
        const start = polylineSegmentStart(ent, c.pointIndices?.[0], c.pointIndices?.[1]);
        bySegment.set(start, [...(bySegment.get(start) ?? []), c]);
      }
      radiusGroups.splice(0, 1, ...bySegment.values());
    }
    for (const radiusDims of radiusGroups) {
      if (radiusDims.length <= 1) continue;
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
  if (!options?.skipJacobianRedundancy) {
    for (const depId of jacobian.dependentIds) {
      if (!redundantSet.has(depId)) {
        redundantSet.add(depId);
        redundantConstraintIds.push(depId);
      }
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
    const projected = jacobian.remainingByEntity.get(eid);
    if (isFixed) {
      roundedRemoved = initDof;
      remaining = 0;
    } else if (projected !== undefined) {
      roundedRemoved = initDof - projected;
      remaining = projected;
    } else {
      // Allocate ONLY non-redundant independent constraint DOF across unique free (non-fixed) participants
      let removed = 0;
      for (const c of list) {
        if (redundantSet.has(c.id)) continue;
        const freeParticipants = Array.from(new Set(c.entityIds)).filter(
          (id) => entityMap.has(id) && !fixedEntityIds.has(id),
        );
        const denom = Math.max(1, freeParticipants.length);
        // A modelled symmetric rule fixes the whole mirrored object (line ends, circle centre + radius …).
        // The classic solver places the whole mirror (b = mirror of a) for every same-type pair (arcs, polylines …).
        const symA = c.kind === 'symmetric' ? entityMap.get(c.entityIds[0]) : undefined;
        const symB = c.kind === 'symmetric' ? entityMap.get(c.entityIds[1]) : undefined;
        // Polyline / spline pairs only mirror vertex by vertex (same count, same closed flag), as in solver.ts.
        const ptsOf = (e: CadEntity) => (e.type === 'polyline' ? e.vertices : e.type === 'spline' ? e.points : undefined);
        const symPa = symA ? ptsOf(symA) : undefined;
        const symPb = symB ? ptsOf(symB) : undefined;
        const mirrorable =
          !symPa || !symPb || (symPa.length === symPb.length && symPa.length > 0 && !!(symA as { closed?: boolean }).closed === !!(symB as { closed?: boolean }).closed);
        const mirrored = symA && symB && symA.type === symB.type && mirrorable ? symB : undefined;
        // Without an axis object the inferred midpoint axis is re-inferred on every solve, so the mirrored object can
        // be dragged along the mirror direction: one freedom stays. A free axis line is only pinned as an infinite
        // line (offset + angle), never in length or position along itself.
        // When the axis also has one end pinned (point Fix), that pin already holds the line's offset: the mirror only
        // adds its angle, and the axis can still be stretched along itself.
        const onlyAxisFree = freeParticipants.length === 1 && freeParticipants[0] === c.entityIds[2];
        const axisPinned =
          onlyAxisFree &&
          list.some((k) => k !== c && !redundantSet.has(k.id) && isPointFix(k) && k.pointIndices!.length === 1);
        const cost = mirrored
          ? onlyAxisFree
            ? Math.min(axisPinned ? 1 : 2, entityBaseDof(mirrored))
            : entityBaseDof(mirrored) - (c.entityIds[2] ? 0 : 1)
          : constraintDofCost(c, denom === 1 ? ent : undefined);
        removed += cost / denom;
      }
      // Sharing independent equations across their participants can assign too much to one
      // edge of a solved sketch. Only detected contradictions are evidence of a conflict.
      roundedRemoved = Math.min(initDof, Math.round(removed * 100) / 100);
      remaining = Math.round((initDof - roundedRemoved) * 100) / 100;
    }

    let status: EntityDofStatus;
    if (hasConflict) {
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

  const remainingForSelection = (entityIds: readonly string[]): number | null => {
    const groups = new Map<MotionProjection, string[]>();
    let remaining = 0;
    for (const id of new Set(entityIds)) {
      const entity = entityMap.get(id);
      if (!entity || fixedEntityIds.has(id) || jacobian.remainingByEntity.get(id) === 0) continue;
      const projection = jacobian.projectionByEntity.get(id);
      if (projection) {
        const ids = groups.get(projection);
        if (ids) ids.push(id);
        else groups.set(projection, [id]);
      } else if (perEntityConstraints.has(id)) {
        return null;
      } else {
        remaining += entityBaseDof(entity);
      }
    }
    for (const [projection, ids] of groups) remaining += motionRank(projection, ids);
    return remaining;
  };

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
    remainingForSelection,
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

  // parametrik-rest-01: hold the points the user moved where the edit put them until the rules are met, so the edit
  // lands exactly when the rules allow it. Only when they do not is the edit relaxed below (nearest result).
  const pinned = options?.pins?.length && options.priorityEntityIds?.size ? solvePinned(doc, maxIter, tol, options, hasAnyCollapse) : null;
  if (pinned) return { result: pinned, collapsedDuringSolve: false };
  const plain = options?.pins ? { ...options, pins: undefined } : options;

  let res = solveConstraints(
    doc,
    maxIter,
    tol,
    plain?.priorityEntityIds && plain.priorityEntityIds.size > 0
      ? plain
      : plain?.skipAssociativeSync
        ? { skipAssociativeSync: true }
        : undefined,
  );
  // Always scan for solver-induced collapses even when `res.converged` is false (e.g. a collapsed line
  // also causing `parallel`/`perpendicular`/`angle`/`collinear`/`smooth`/`tangent` to return Infinity).
  const collapsedDuringSolve = hasAnyCollapse(res.doc);

  if (!res.converged && !collapsedDuringSolve && plain?.priorityEntityIds && plain.priorityEntityIds.size > 0) {
    const extendedIter = maxIter * 2;
    const retry = solveConstraints(doc, extendedIter, tol, plain);
    if (retry.converged && !hasAnyCollapse(retry.doc)) {
      res = retry;
    } else {
      const fallback = solveConstraints(
        doc,
        maxIter,
        tol,
        plain.skipAssociativeSync ? { skipAssociativeSync: true } : undefined,
      );
      if (fallback.converged && !hasAnyCollapse(fallback.doc)) {
        res = fallback;
      }
    }
  }

  return { result: res, collapsedDuringSolve };
}

/** Polish an exact result to this fraction of the tolerance, so the objects that follow the edit land exactly too. */
const PIN_POLISH = 0.1;
/** Passes without the largest error dropping by a tenth before a pinned solve relaxes, then gives up (solver.ts). */
const PIN_STALL_WINDOW = 8;
/** A solve within this of moving the whole figure along with the held points is taken as that exact shift. */
const PIN_SHIFT_NEAR = 1e-4;

/**
 * Solve with the edit's points held (`options.pins`) and the edited objects kept as the priority until the end.
 * Returns the result (pins removed again) only when every rule and pin is met; null when the rules do not allow it.
 */
function solvePinned(
  doc: CadDocument,
  maxIter: number,
  tol: number,
  options: SolveOptions,
  hasAnyCollapse: (candidateDoc: CadDocument) => boolean,
): SolveResult | null {
  const pins = options.pins!;
  // The edited objects lead for the usual 48 passes (sooner when that stalls), then the pins alone hold the moved
  // points: an end the user did not move can then follow (STRETCH of one side of a rectangle with a fixed length).
  const strict: SolveOptions = { ...options, pins, polish: undefined, stallWindow: PIN_STALL_WINDOW };
  // maxError covers every rule and pin, so within the tolerance all of them are met.
  const met = (r: SolveResult) => Number.isFinite(r.maxError) && r.maxError <= tol;
  let res = solveConstraints(doc, maxIter * 2, tol, strict);
  if (!met(res) || hasAnyCollapse(res.doc)) return null;
  // The commit also lands the objects that follow the edit exactly (a live preview stops at the tolerance). When the
  // solve moved the whole figure along with the held points, that exact shift is the answer; else it goes on below
  // the tolerance from where it is.
  const tight = tol * PIN_POLISH;
  if (options.polish !== false && res.maxError > tight) {
    const shifted = shiftedAlongPins(doc, pins);
    if (shifted && largestShift(shifted, res.doc) <= PIN_SHIFT_NEAR) {
      const exact = solveConstraints(shifted, 0, tol, { ...strict, priorityEntityIds: undefined });
      if (exact.converged && Number.isFinite(exact.maxError) && !hasAnyCollapse(exact.doc)) {
        return { ...exact, iterations: res.iterations, converged: true, satisfiedCount: exact.totalCount };
      }
    }
    const more = solveConstraints(res.doc, maxIter, tight, { ...strict, priorityRelaxIter: 0 });
    if (met(more) && more.maxError < res.maxError && !hasAnyCollapse(more.doc)) {
      res = { ...more, iterations: res.iterations + more.iterations };
    }
  }
  return { ...res, converged: true, satisfiedCount: res.totalCount };
}

/** A plain-language note when the result missed the user's edit by more than the tolerance. */
function pinMissWarning(doc: CadDocument, pins: readonly SolvePin[] | undefined): string | undefined {
  if (!pins?.length) return undefined;
  const miss = pinMiss(doc, pins);
  if (!(miss > CONSTRAINT_SOLVE_TOLERANCE)) return undefined;
  const d = miss >= 1e-3 ? String(Number(miss.toFixed(4))) : String(Number(miss.toPrecision(2)));
  return paramMsg('editNearest', { d });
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
): { fullSolve?: boolean; priorityEntityIds?: Set<string>; scopeEntityIds?: Set<string>; pins?: SolvePin[] } {
  if (parametersChanged(prevDoc, nextDoc) || prevDoc.settings.units !== nextDoc.settings.units) {
    return { fullSolve: true };
  }
  let priority: Set<string> | undefined = explicitPriority ? new Set(explicitPriority) : undefined;
  let scope: Set<string> | undefined = explicitPriority ? new Set(explicitPriority) : undefined;

  // The points the edit moved, so the solve lands them exactly (parametrik-rest-01).
  const pins: SolvePin[] = [];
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
        for (const pin of editPins(prevEnt, ent)) pins.push(pin);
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
    ...(pins.length > 0 ? { pins } : {}),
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
      if (c.kind === 'fix') {
        // A point-level Fix pins a vertex index: never compact (re-index) that polyline.
        if (isPointFix(c)) nonCompactablePolys.add(eid);
        continue;
      }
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
  if (e.type === 'ellipse') return [[e.center.x, e.center.y], [e.rx, e.ry]];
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
/** Union-find root per entity id over the constraint graph (ids without constraints are their own root). */
function constraintComponentRoots(constraints: readonly ParametricConstraint[]): (id: string) => string {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    for (let p = parent.get(r); p !== undefined && p !== r; p = parent.get(r)) r = p;
    for (let y = x, p = parent.get(y); p !== undefined && p !== r; p = parent.get(y)) {
      parent.set(y, r);
      y = p;
    }
    return r;
  };
  for (const c of constraints) {
    const ids = c.entityIds;
    for (let i = 1; i < ids.length; i++) {
      const ra = find(ids[0]);
      const rb = find(ids[i]);
      if (ra !== rb) parent.set(ra, rb);
    }
  }
  return find;
}

/**
 * Per-sketch minimal-change solve (see solveConstraintsSafe). Returns null when all seeds share one sketch.
 * Each sketch is solved on a sub-drawing holding only its own objects and rules; results are merged only when every
 * sketch succeeded, otherwise the untouched drawing comes back rolled back.
 */
function splitSolveByComponent(
  doc: CadDocument,
  seeds: ReadonlySet<string>,
  options: NonNullable<Parameters<typeof solveConstraintsSafe>[1]>,
): SafeSolveResult | null {
  const constraints = doc.constraints ?? [];
  const rootOf = constraintComponentRoots(constraints);
  const seedsByRoot = new Map<string, string[]>();
  for (const id of seeds) {
    const r = rootOf(id);
    const list = seedsByRoot.get(r);
    if (list) list.push(id);
    else seedsByRoot.set(r, [id]);
  }
  if (seedsByRoot.size <= 1) return null;
  const consByRoot = new Map<string, ParametricConstraint[]>();
  for (const c of constraints) {
    if (c.entityIds.length === 0) continue;
    const r = rootOf(c.entityIds[0]);
    if (!seedsByRoot.has(r)) continue;
    const list = consByRoot.get(r);
    if (list) list.push(c);
    else consByRoot.set(r, [c]);
  }
  const entsByRoot = new Map<string, CadEntity[]>();
  for (const e of doc.entities) {
    const r = rootOf(e.id);
    if (!seedsByRoot.has(r)) continue;
    const list = entsByRoot.get(r);
    if (list) list.push(e);
    else entsByRoot.set(r, [e]);
  }
  const solvedById = new Map<string, CadEntity>();
  let parameters = doc.parameters; // the same for every sketch (resolved from the shared variables)
  let satisfied = 0;
  let total = 0;
  let iterations = 0;
  let maxError = 0;
  let allConverged = true;
  // Sub-drawings carry no blocks; each sub-solve skips the associative sync (the merge syncs the real drawing once)
  // and gets only its own sketch's anchors, so the work per sketch stays proportional to that sketch.
  const anchorIdsByRoot = new Map<string, string[]>();
  const anchorPtsByRoot = new Map<string, Array<{ entityId: string; index: number }>>();
  for (const id of options.minimalChange?.entityIds ?? []) {
    const r = rootOf(id);
    const list = anchorIdsByRoot.get(r);
    if (list) list.push(id);
    else anchorIdsByRoot.set(r, [id]);
  }
  for (const p of options.minimalChange?.points ?? []) {
    const r = rootOf(p.entityId);
    const list = anchorPtsByRoot.get(r);
    if (list) list.push(p);
    else anchorPtsByRoot.set(r, [p]);
  }
  for (const [root, group] of seedsByRoot) {
    const sub: CadDocument = {
      ...doc,
      blocks: {},
      entities: entsByRoot.get(root) ?? [],
      constraints: consByRoot.get(root) ?? [],
    };
    const part = solveConstraintsSafe(sub, {
      ...options,
      scopeEntityIds: new Set(group),
      minimalChange: { entityIds: anchorIdsByRoot.get(root) ?? [], points: anchorPtsByRoot.get(root) ?? [], freeLengths: options.minimalChange?.freeLengths, keepDirections: options.minimalChange?.keepDirections },
      skipAssociativeSync: true,
    });
    const failed = part.rolledBack || !Number.isFinite(part.maxError) || (part.totalCount > 0 && !part.converged && part.maxError > 0.5);
    if (failed) return { ...part, doc, rolledBack: true, warning: part.warning, dof: analyzeParametricDof(doc) };
    if (part.doc !== sub) for (const e of part.doc.entities) solvedById.set(e.id, e);
    if (part.doc.parameters !== doc.parameters) parameters = part.doc.parameters;
    allConverged = allConverged && part.converged;
    satisfied += part.satisfiedCount;
    total += part.totalCount;
    iterations += part.iterations;
    maxError = Math.max(maxError, part.maxError);
  }
  // Dimensions / hatches tied to the moved objects live outside the sketch sub-drawings: sync them once, on the merge.
  const out: CadDocument =
    solvedById.size > 0 || parameters !== doc.parameters
      ? syncAssociativeDimensions(
          syncAssociativeHatches({
            ...doc,
            parameters,
            entities: solvedById.size > 0 ? doc.entities.map((e) => solvedById.get(e.id) ?? e) : doc.entities,
          }),
        )
      : doc;
  return {
    doc: out,
    converged: allConverged,
    iterations,
    maxError,
    satisfiedCount: satisfied,
    totalCount: total,
    rolledBack: false,
    dof: analyzeParametricDof(out),
  };
}

export function solveConstraintsSafe(
  doc: CadDocument,
  options?: {
    maxDisplacement?: number;
    maxIterations?: number;
    priorityEntityIds?: ReadonlySet<string>;
    scopeEntityIds?: ReadonlySet<string>;
    /**
     * Prefer the minimal-change solve (smallest weighted geometry change, anchors stay put) and fall back to the
     * classic Gauss-Seidel solve. Used when the user adds a constraint or changes a driving value.
     */
    minimalChange?: MinimalChangeAnchors;
    /** Internal (per-sketch sub-solves): leave dimension / hatch sync to the caller, which syncs once after merging. */
    skipAssociativeSync?: boolean;
    /** The points the edit moved (`computeSolveScope`): held exactly when the rules allow, else a note (`warning`). */
    pins?: readonly SolvePin[];
  },
): SafeSolveResult {
  const priority = options?.priorityEntityIds && options.priorityEntityIds.size > 0 ? options.priorityEntityIds : undefined;
  const scopeSeeds = new Set<string>();
  if (priority) for (const id of priority) scopeSeeds.add(id);
  if (options?.scopeEntityIds) for (const id of options.scopeEntityIds) scopeSeeds.add(id);

  // Several separate sketches in scope (e.g. one variable drives a plate and another sketch): solve each sketch on its
  // own, so a sketch that needs the classic fallback (symmetric …) never drags the others out of the minimal-change
  // solve (whose anchors keep their reference edges in place). The result is only used when every sketch succeeds.
  // Components come from one union-find pass and each sketch is solved on its own small sub-drawing, so the cost stays
  // linear in the drawing (one DOF analysis of the whole drawing, at the end).
  if (options?.minimalChange && scopeSeeds.size > 1 && !priority) {
    const split = splitSolveByComponent(doc, scopeSeeds, options);
    if (split) return split;
  }

  const dof = analyzeParametricDof(doc);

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
        warning: conflictWarning(doc, relevantConflicts),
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
      warning: conflictWarning(doc, dof.conflictingConstraintIds),
    };
  }

  if (options?.minimalChange) {
    const minimalDoc = solveMinimalChangeVerified(solveDoc, options.minimalChange);
    if (minimalDoc) {
      const prevById = new Map(solveDoc.entities.map((e) => [e.id, e]));
      const collapsed = minimalDoc.entities.some((e) => {
        const prev = prevById.get(e.id);
        return Boolean(prev && hasCollapsedEntityGeometry(prev, e, false));
      });
      const maxDispMin = options.maxDisplacement ?? DEFAULT_MAX_SOLVE_DISPLACEMENT;
      if (!collapsed && !hasExceededMaxDisplacement(solveDoc.entities, minimalDoc.entities, maxDispMin)) {
        const solvedById = new Map(minimalDoc.entities.map((e) => [e.id, e]));
        const merged: CadDocument = {
          ...doc,
          entities: doc.entities.map((e) => solvedById.get(e.id) ?? e),
          parameters: minimalDoc.parameters,
        };
        const finalMin = options?.skipAssociativeSync ? merged : syncAssociativeDimensions(syncAssociativeHatches(merged));
        const total = solveDoc.constraints?.length ?? 0;
        const missedMin = pinMissWarning(finalMin, options.pins);
        return {
          doc: finalMin,
          converged: true,
          iterations: 0,
          maxError: 0,
          satisfiedCount: total,
          totalCount: total,
          rolledBack: false,
          dof: analyzeParametricDof(finalMin),
          ...(missedMin ? { warning: missedMin } : {}),
        };
      }
    }
  }

  const compacted = compactPolylinesForSolve(solveDoc.entities, solveDoc.constraints ?? []);
  const usedCompaction = compacted.originalPolys.size > 0;
  const effectiveSolveDoc: CadDocument = usedCompaction
    ? { ...solveDoc, entities: compacted.entities, constraints: compacted.constraints }
    : solveDoc;

  // A compacted polyline has other vertex indices in the solve: its pins are left out (it solves as before).
  const pins = priority ? options?.pins?.filter((p) => !compacted.originalPolys.has(p.entityId)) : undefined;
  const { result: res, collapsedDuringSolve } = solveWithPriorityFallback(
    effectiveSolveDoc,
    options?.maxIterations ?? 160,
    1e-6,
    priority || componentScoped || usedCompaction
      ? {
          ...(priority ? { priorityEntityIds: priority } : {}),
          ...(pins?.length ? { pins } : {}),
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
      collapsedDuringSolve,
      dof: hasPostConflicts ? postDof : dof,
      warning: collapsedDuringSolve
        ? paramMsg('collapseRejected')
        : hasPostConflicts
          ? conflictWarning(doc, postDof.conflictingConstraintIds)
          : `${paramMsg('unstable')} ${paramMsg('rolledBack')}`,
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
    finalDoc = options?.skipAssociativeSync ? merged : syncAssociativeDimensions(syncAssociativeHatches(merged));
  } else if (usedCompaction) {
    const expanded: CadDocument = { ...doc, entities: solvedEntities, parameters: res.doc.parameters };
    finalDoc = options?.skipAssociativeSync ? expanded : syncAssociativeDimensions(syncAssociativeHatches(expanded));
  }

  const missed = pinMissWarning(finalDoc, options?.pins);
  return {
    ...res,
    doc: finalDoc,
    rolledBack: false,
    dof: analyzeParametricDof(finalDoc),
    ...(missed ? { warning: missed } : {}),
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
  if (nextDoc.parameters !== prevDoc.parameters) return { reject: false, doc: nextDoc, merged: false };
  if (nextDoc.constraints !== prevDoc.constraints) {
    // A transform can change axis or size rules as well as geometry. After a failed solve
    // neither half can be committed. A direct rule edit has no moved points to roll back.
    if (computeSolveScope(prevDoc, nextDoc, priorityEntityIds).pins?.length) {
      return { reject: true, doc: prevDoc, merged: false };
    }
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
    conList.some((c) => c.kind === 'fix' && !isPointFix(c) && c.entityIds.includes(target.id)) ||
    movesPinnedPoint(conList, moved, undefined, { entity: target, constraints: conList });
  if (hasFixOnTarget) return [target];
  if (conList.length === 0 || !conList.some((c) => c.entityIds.includes(target.id))) {
    return [moved];
  }
  if (hasCollapsedEntityGeometry(target, moved, true)) {
    return [target];
  }

  const comp = extractConstraintComponent(doc, [target.id]);
  if (comp.constraints.length === 0) return [moved];
  // A bound figure keeps its origin while its grip is dragged, as in the commit (greb-paa-bundet-01).
  const holds = gripHoldRules(doc, target, moved);
  const compConstraints = holds.length ? [...comp.constraints, ...holds] : comp.constraints;

  const compOrig = doc.entities.filter((e) => comp.entityIds.has(e.id));
  const compEntities = compOrig.map((e) => (e.id === target.id ? moved : e));
  const origMap = new Map(compOrig.map((e) => [e.id, e]));

  const compacted = compactPolylinesForSolve(compEntities, compConstraints, { prevEntitiesById: origMap });
  const usedCompaction = compacted.originalPolys.size > 0;
  const effectiveCompDoc: CadDocument = {
    ...doc,
    entities: usedCompaction ? compacted.entities : compEntities,
    constraints: usedCompaction ? compacted.constraints : compConstraints,
  };

  const { result: solved, collapsedDuringSolve: collapsed } = solveWithPriorityFallback(
    effectiveCompDoc,
    160,
    1e-6,
    {
      priorityEntityIds: new Set([target.id]),
      priorityRelaxIter: DEFAULT_PRIORITY_RELAX_ITER,
      skipAssociativeSync: true,
      // Same held points as the commit (computeSolveScope), so the preview shows where the drop lands (within the
      // tolerance: the preview skips the final polish).
      ...(usedCompaction && compacted.originalPolys.has(target.id) ? {} : { pins: editPins(target, moved), polish: false }),
    },
    usedCompaction ? (candDoc) => hasCompactedClosingEdgeCollapse(compacted, candDoc.entities, false) : undefined,
  );

  let valid =
    !collapsed &&
    // With the origin held a grip may stop short of the mouse: every rule met is enough to show where it lands.
    (solved.converged || (holds.length > 0 && solved.satisfiedCount === solved.totalCount)) &&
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

/**
 * Keep only candidates that remove at least one new degree of freedom at the CURRENT geometry, given the
 * already-present `base` constraints (processed first) and the earlier candidates (processed in order).
 * Auto-detected candidates are satisfied by construction, so a dependent row means the candidate is implied by
 * the others (e.g. perpendicular between a horizontal and a vertical edge, or "equal" on a rectangle's opposite
 * sides) and would only add noise and redundancy.
 */
export function filterIndependentConstraints(
  doc: CadDocument,
  base: readonly ParametricConstraint[],
  candidates: readonly ParametricConstraint[],
): ParametricConstraint[] {
  if (candidates.length === 0) return [];
  const entityMap = new Map(doc.entities.map((e) => [e.id, e]));
  const fixed = new Set<string>();
  for (const c of base) if (c.kind === 'fix' && !isPointFix(c)) for (const id of c.entityIds) fixed.add(id);
  for (const e of doc.entities) if (isEntityLocked(e, doc)) fixed.add(e.id);
  const { values } = resolveParameters(doc.parameters ?? []);
  const evalTarget = (c: ParametricConstraint): number | undefined => {
    if (c.expression?.trim()) {
      const v = evalParamExpr(c.expression, values);
      return v !== null && Number.isFinite(v) ? v : undefined;
    }
    if (c.parameterName && Object.hasOwn(values, c.parameterName)) return values[c.parameterName];
    return c.targetValue;
  };

  // Split into independent components over FREE entities (base + candidates) so cost scales per sketch.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = x;
    while (cur !== r) {
      const nxt = parent.get(cur)!;
      parent.set(cur, r);
      cur = nxt;
    }
    return r;
  };
  const link = (c: ParametricConstraint) => {
    const free = c.entityIds.filter((id) => entityMap.has(id) && !fixed.has(id));
    for (const id of free) if (!parent.has(id)) parent.set(id, id);
    for (let k = 1; k < free.length; k++) {
      const a = find(free[0]), b = find(free[k]);
      if (a !== b) parent.set(a, b);
    }
  };
  const activeBase = base.filter((c) => c.kind !== 'fix' || isPointFix(c));
  for (const c of candidates) link(c);
  // Base constraints may chain further entities into a candidate component
  let grew = true;
  const linked = new Set<string>();
  while (grew) {
    grew = false;
    for (const c of activeBase) {
      if (linked.has(c.id)) continue;
      if (c.entityIds.some((id) => parent.has(id))) {
        linked.add(c.id);
        const before = parent.size;
        link(c);
        if (parent.size !== before) grew = true;
      }
    }
  }

  const rootOf = (c: ParametricConstraint): string | null => {
    const free = c.entityIds.find((id) => parent.has(id));
    return free ? find(free) : null;
  };
  const groups = new Map<string, { ents: Set<string>; base: ParametricConstraint[]; cands: ParametricConstraint[] }>();
  const group = (root: string) => {
    let g = groups.get(root);
    if (!g) {
      g = { ents: new Set(), base: [], cands: [] };
      groups.set(root, g);
    }
    return g;
  };
  for (const id of parent.keys()) group(find(id)).ents.add(id);
  for (const c of activeBase) {
    const r = linked.has(c.id) ? rootOf(c) : null;
    if (r) group(r).base.push(c);
  }
  const keptIds = new Set<string>();
  for (const c of candidates) {
    // Candidates whose objects are all fixed/locked constrain nothing: they get no group and are dropped.
    const r = rootOf(c);
    if (r) group(r).cands.push(c);
  }

  for (const g of groups.values()) {
    if (g.cands.length === 0) continue;
    for (const c of [...g.base, ...g.cands]) for (const id of c.entityIds) if (entityMap.has(id)) g.ents.add(id);
    const layout = packFreeVariables(entityMap, g.ents, fixed);
    if (layout.values.length === 0) continue;
    if (layout.values.length > MAX_COMPONENT_JACOBIAN_VARS * 4) {
      // Too large for one dense rank test (e.g. a plate joined to a 500-point polyline): test each candidate in its
      // local neighbourhood instead — its objects plus nearby objects up to a variable budget, the rest held still.
      // Holding outside objects still can only make a candidate look MORE dependent, so this never lets a
      // redundant rule through (at worst a borderline rule is skipped).
      const local = [...g.base];
      for (const c of g.cands) {
        if (localCandidateIndependent(c, local, entityMap, fixed, evalTarget)) {
          keptIds.add(c.id);
          local.push(c);
        }
      }
      continue;
    }
    const compScale = computeComponentScale([...g.ents], [...g.base, ...g.cands], entityMap, evalTarget);
    const basis: Array<{ pivotCol: number; row: Float64Array }> = [];
    for (const c of g.base) {
      const rows = computeConstraintRowsAt(c, evalTarget(c), layout, layout.values, entityMap, compScale);
      if (rows) for (const r of rows.rows) tryInsertBasisRow(basis, r);
    }
    for (const c of g.cands) {
      const rows = computeConstraintRowsAt(c, evalTarget(c), layout, layout.values, entityMap, compScale);
      if (!rows) {
        // Not modelled numerically (e.g. tangent): keep — the conflict-safe apply step validates it.
        keptIds.add(c.id);
        continue;
      }
      let independent = false;
      for (const r of rows.rows) {
        let n2 = 0;
        for (let k = 0; k < r.length; k++) n2 += r[k] * r[k];
        if (n2 < 1e-18) continue;
        if (tryInsertBasisRow(basis, r)) independent = true;
      }
      if (independent) keptIds.add(c.id);
    }
  }
  return candidates.filter((c) => keptIds.has(c.id));
}
