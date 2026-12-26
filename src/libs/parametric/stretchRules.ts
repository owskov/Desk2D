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
import { arcEndpoints, dist, unitDir } from '@geom/index';
import type { CadDocument, CadEntity, ParametricConstraint, UserParameter } from '../core/types';
import { readAppLanguage, trFmt, type AppLanguage } from '../core/i18n';
import { exprUsesVariable, resolveParameters } from './expressions';
import { computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';
import { boundFigureOf, GRIP_HOLD_PREFIX, type FigurePoint } from './figureOrigin';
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

interface SegInfo {
  key: string;
  entityId: string;
  i: number;
  j: number;
  p0: Point2D;
  q0: Point2D;
  p1: Point2D;
  q1: Point2D;
  len0: number;
  dir0: Point2D;
  unmoved: boolean;
}

function segmentKey(e: CadEntity, i: number, j: number): string {
  if (e.type === 'line') return `line:${e.id}`;
  return `seg:${e.id}:${Math.min(i, j)}:${Math.max(i, j)}`;
}

function resolveSegmentKey(doc: CadDocument, entityId: string, pIdx?: number, pIdx2?: number): string | null {
  const e = doc.entities.find((x) => x.id === entityId);
  if (!e) return null;
  if (e.type === 'line') return `line:${e.id}`;
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const i = pIdx ?? 0;
    let j = pIdx2 ?? i + 1;
    if (e.closed && j === e.vertices.length) j = 0;
    if (i >= 0 && i < e.vertices.length && j >= 0 && j < e.vertices.length && i !== j) {
      return segmentKey(e, i, j);
    }
  }
  return null;
}

function buildConstrainedAxes(
  before: CadDocument,
  stretched: CadDocument,
  entityIds: ReadonlySet<string>,
  constraints: readonly ParametricConstraint[],
): { axisMap: Map<string, Point2D>; segMap: Map<string, SegInfo> } {
  const segMap = new Map<string, SegInfo>();
  const afterMap = new Map(stretched.entities.map((e) => [e.id, e]));
  for (const a of before.entities) {
    if (!entityIds.has(a.id)) continue;
    const b = afterMap.get(a.id);
    if (!b) continue;
    if (a.type === 'line' && b.type === 'line') {
      const len0 = dist(a.p1, a.p2);
      if (len0 <= SAME) continue;
      const key = `line:${a.id}`;
      segMap.set(key, {
        key,
        entityId: a.id,
        i: 0,
        j: 1,
        p0: a.p1,
        q0: a.p2,
        p1: b.p1,
        q1: b.p2,
        len0,
        dir0: unitDir(a.p1, a.p2),
        unmoved: dist(a.p1, b.p1) <= SAME && dist(a.p2, b.p2) <= SAME,
      });
    } else if (a.type === 'polyline' && b.type === 'polyline' && a.vertices.length === b.vertices.length) {
      const n = a.vertices.length;
      const segCount = a.closed ? n : n - 1;
      for (let k = 0; k < segCount; k++) {
        const k2 = (k + 1) % n;
        const p0 = a.vertices[k];
        const q0 = a.vertices[k2];
        const p1 = b.vertices[k];
        const q1 = b.vertices[k2];
        const len0 = dist(p0, q0);
        if (len0 <= SAME) continue;
        const key = segmentKey(a, k, k2);
        segMap.set(key, {
          key,
          entityId: a.id,
          i: k,
          j: k2,
          p0,
          q0,
          p1,
          q1,
          len0,
          dir0: unitDir(p0, q0),
          unmoved: dist(p0, p1) <= SAME && dist(q0, q1) <= SAME,
        });
      }
    }
  }

  const adj = new Map<string, Array<{ to: string; perp: boolean }>>();
  const link = (k1: string, k2: string, perp: boolean) => {
    if (k1 === k2) return;
    if (!adj.has(k1)) adj.set(k1, []);
    if (!adj.has(k2)) adj.set(k2, []);
    adj.get(k1)!.push({ to: k2, perp });
    adj.get(k2)!.push({ to: k1, perp });
  };

  const axisMap = new Map<string, Point2D>();
  const queue: string[] = [];
  const seed = (key: string | null, dir: Point2D) => {
    if (!key || !segMap.has(key) || axisMap.has(key)) return;
    axisMap.set(key, dir);
    queue.push(key);
  };

  for (const c of constraints) {
    if (c.kind === 'horizontal' || c.kind === 'vertical') {
      if (c.entityIds.length === 1 || c.entityIds[0] === c.entityIds[1]) {
        const key = resolveSegmentKey(before, c.entityIds[0], c.pointIndices?.[0], c.pointIndices?.[1]);
        seed(key, c.kind === 'horizontal' ? { x: 1, y: 0 } : { x: 0, y: 1 });
      }
    } else if (c.kind === 'parallel' || c.kind === 'perpendicular') {
      const id1 = c.entityIds[0];
      const id2 = c.entityIds[1] ?? id1;
      const k1 = resolveSegmentKey(before, id1, c.pointIndices?.[0]);
      const k2 = resolveSegmentKey(before, id2, c.pointIndices?.[1]);
      if (k1 && k2) link(k1, k2, c.kind === 'perpendicular');
    }
  }

  // Also seed from unmoved edges linked by parallel/perpendicular (supports rotated-UCS orthogonal figures).
  for (const [key, seg] of segMap) {
    if (seg.unmoved && adj.has(key)) seed(key, seg.dir0);
  }

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const u = axisMap.get(cur)!;
    for (const nb of adj.get(cur) ?? []) {
      if (axisMap.has(nb.to)) continue;
      axisMap.set(nb.to, nb.perp ? { x: -u.y, y: u.x } : u);
      queue.push(nb.to);
    }
  }

  return { axisMap, segMap };
}

/** Measure the geometric quantity currently represented by dimensional constraint `c` in `doc`. */
function measureConstraint(
  doc: CadDocument,
  c: ParametricConstraint,
  axisMap?: ReadonlyMap<string, Point2D>,
): number | null {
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
  if (axisMap && (!id2 || id2 === e1.id)) {
    const u = axisMap.get(segmentKey(e1, i, j));
    if (u) return Math.abs((q.x - p.x) * u.x + (q.y - p.y) * u.y);
  }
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
    const movedCoords: Point2D[] = [];
    const allOutlinePts: FigurePoint[] = [];
    const recordMoved = (at: Point2D, key: string) => {
      movedPtKeys.add(key);
      if (!movedCoords.some((c) => Math.hypot(c.x - at.x, c.y - at.y) <= SAME)) movedCoords.push(at);
    };
    for (const e of figure.entities) {
      const a = beforeMap.get(e.id);
      const b = afterMap.get(e.id);
      if (!a || !b) continue;
      if (a.type === 'polyline' && b.type === 'polyline') {
        a.vertices.forEach((v, idx) => {
          allOutlinePts.push({ entityId: e.id, index: idx, at: { x: v.x, y: v.y } });
          const nv = b.vertices[idx];
          if (nv && Math.hypot(nv.x - v.x, nv.y - v.y) > SAME) recordMoved(v, `${e.id}:${idx}`);
        });
      } else if (a.type === 'line' && b.type === 'line') {
        allOutlinePts.push({ entityId: e.id, index: 0, at: a.p1 }, { entityId: e.id, index: 1, at: a.p2 });
        if (Math.hypot(b.p1.x - a.p1.x, b.p1.y - a.p1.y) > SAME) recordMoved(a.p1, `${e.id}:0`);
        if (Math.hypot(b.p2.x - a.p2.x, b.p2.y - a.p2.y) > SAME) recordMoved(a.p2, `${e.id}:1`);
      }
    }

    // Hold the untouched corner farthest from the centroid of moved corners (ties broken by lower-left),
    // so dragging any of the 4 corners or any edge keeps the opposite untouched corner stationary.
    const untouched = allOutlinePts.filter(
      (p) => !movedPtKeys.has(`${p.entityId}:${p.index}`) && !movedCoords.some((c) => Math.hypot(c.x - p.at.x, c.y - p.at.y) <= SAME),
    );
    let hold: FigurePoint | null = null;
    if (untouched.length > 0 && movedCoords.length > 0) {
      const cx = movedCoords.reduce((s, p) => s + p.x, 0) / movedCoords.length;
      const cy = movedCoords.reduce((s, p) => s + p.y, 0) / movedCoords.length;
      const scale = Math.max(1, ...untouched.map(({ at }) => Math.max(Math.abs(at.x), Math.abs(at.y))));
      const tol = 1e-6 * scale;
      let best = untouched[0];
      let bestDist = Math.hypot(best.at.x - cx, best.at.y - cy);
      for (const p of untouched) {
        const d = Math.hypot(p.at.x - cx, p.at.y - cy);
        if (
          d > bestDist + tol ||
          (Math.abs(d - bestDist) <= tol &&
            (p.at.y < best.at.y - tol || (Math.abs(p.at.y - best.at.y) <= tol && p.at.x < best.at.x - 1e-9)))
        ) {
          best = p;
          bestDist = d;
        }
      }
      hold = best;
    } else if (movedCoords.length === 0) {
      hold = figure.origin;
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

  const { axisMap, segMap } = buildConstrainedAxes(before, stretched, comp.entityIds, comp.constraints);

  // Find directly stretched dimensional constraints whose measured value actually changed (projected along
  // constrained H/V/parallel/perpendicular axes so corner drags never write skewed Euclidean lengths).
  const changedDims: Array<{ c: ParametricConstraint; oldVal: number; newVal: number }> = [];
  const changedIds = new Set<string>();
  const directDimBySegKey = new Map<string, ParametricConstraint>();
  for (const c of comp.constraints) {
    if (
      c.category === 'dimensional' &&
      (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist') &&
      (c.entityIds.length === 1 || c.entityIds[0] === c.entityIds[1])
    ) {
      const k = resolveSegmentKey(before, c.entityIds[0], c.pointIndices?.[0], c.pointIndices?.[1]);
      if (k) directDimBySegKey.set(k, c);
    }
    if (!isDirectlyStretchedDimension(c, before, touchedIds)) continue;
    const oldVal = measureConstraint(before, c, axisMap);
    const newVal = measureConstraint(stretched, c, axisMap);
    if (oldVal === null || newVal === null) continue;
    if (Math.abs(newVal - oldVal) > SAME) {
      changedDims.push({ c, oldVal, newVal: cleanNumber(newVal) });
      changedIds.add(c.id);
    }
  }

  // Check if the whole constrained component was moved rigidly (no dimensional rule changed and all geometric rules hold).
  const hasBoundFigure = Array.from(touchedIds).some((id) => Boolean(boundFigureOf(before, id)?.origin));

  // Corner STRETCH on a bound figure: when the user drags a corner on an un-dimensioned opposite parallel edge
  // (e.g. top-right while B sits on the bottom edge, or bottom-left while H sits on the right edge), map that
  // projected axis change onto the opposite dimensioned edge so the dragged corner reaches the requested size.
  if (cmd === 'STRETCH' && hasBoundFigure) {
    const fixedEntityOrPts = new Set<string>();
    for (const c of comp.constraints) {
      if (c.kind !== 'fix') continue;
      for (let idx = 0; idx < c.entityIds.length; idx++) {
        const ptIdx = c.pointIndices?.[idx];
        fixedEntityOrPts.add(ptIdx !== undefined ? `${c.entityIds[idx]}:${ptIdx}` : `${c.entityIds[idx]}:*`);
      }
    }
    const isFixedEnd = (entityId: string, idx: number) =>
      fixedEntityOrPts.has(`${entityId}:${idx}`) || fixedEntityOrPts.has(`${entityId}:*`);

    for (const [segKey, c] of directDimBySegKey) {
      if (changedIds.has(c.id)) continue;
      const u =
        c.kind === 'horizontalDist'
          ? { x: 1, y: 0 }
          : c.kind === 'verticalDist'
            ? { x: 0, y: 1 }
            : axisMap.get(segKey);
      if (!u) continue;
      const oldVal = measureConstraint(before, c, axisMap);
      if (oldVal === null || oldVal <= SAME) continue;

      // Require this constraint to be the only size rule along axis `u` with length `oldVal` on this outline.
      let sameAxisPeers = 0;
      for (const [otherKey, otherC] of directDimBySegKey) {
        if (otherC.id === c.id) continue;
        const uo =
          otherC.kind === 'horizontalDist'
            ? { x: 1, y: 0 }
            : otherC.kind === 'verticalDist'
              ? { x: 0, y: 1 }
              : axisMap.get(otherKey);
        if (!uo || Math.abs(uo.x * u.x + uo.y * u.y) <= 1 - 1e-6) continue;
        const otherOld = measureConstraint(before, otherC, axisMap);
        if (otherOld !== null && Math.abs(otherOld - oldVal) <= SAME) sameAxisPeers++;
      }
      if (sameAxisPeers > 0) continue;

      const oppNewVals: number[] = [];
      for (const seg of segMap.values()) {
        if (seg.key === segKey || directDimBySegKey.has(seg.key)) continue;
        const u2 = axisMap.get(seg.key);
        if (!u2 || Math.abs(u2.x * u.x + u2.y * u.y) <= 1 - 1e-6) continue;
        if (Math.abs(seg.len0 - oldVal) > SAME) continue;
        if ((dist(seg.p0, seg.p1) > SAME && isFixedEnd(seg.entityId, seg.i)) || (dist(seg.q0, seg.q1) > SAME && isFixedEnd(seg.entityId, seg.j))) {
          continue;
        }
        const proj = Math.abs((seg.q1.x - seg.p1.x) * u.x + (seg.q1.y - seg.p1.y) * u.y);
        if (Math.abs(proj - oldVal) > SAME) oppNewVals.push(proj);
      }
      if (oppNewVals.length > 0 && oppNewVals.every((v) => Math.abs(v - oppNewVals[0]) <= SAME)) {
        changedDims.push({ c, oldVal, newVal: cleanNumber(oppNewVals[0]) });
        changedIds.add(c.id);
      }
    }
  }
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

  // First try solving from the stretched geometry with the figure's opposite untouched corner held.
  const holds = stretchOriginHold(before, stretched, Array.from(touchedIds));
  const holdAnchors =
    holds.length > 0
      ? {
          entityIds: [] as string[],
          points: holds
            .filter((h) => h.entityIds[0] && h.pointIndices?.[0] !== undefined)
            .map((h) => ({ entityId: h.entityIds[0], index: h.pointIndices![0] })),
        }
      : undefined;
  const acceptSolved = (doc: CadDocument, rolledBack: boolean): boolean =>
    !rolledBack &&
    sidesKept(before, doc) &&
    cornersHold(before, doc) &&
    changedDims.every(({ c, newVal }) => {
      const got = measureConstraint(doc, c);
      return got !== null && Math.abs(got - newVal) <= 1e-2;
    });

  // Prefer minimal-change solve from `before` anchored at the held untouched corner (keeps all corners exact & orthogonal).
  const withUpdatedRules: CadDocument = {
    ...before,
    parameters: resolvedParams,
    constraints: updatedConstraints,
  };
  if (holdAnchors && holdAnchors.points.length > 0) {
    const solvedHeld = solveConstraintsSafe(withUpdatedRules, {
      minimalChange: holdAnchors,
      scopeEntityIds: comp.entityIds,
    });
    if (acceptSolved(solvedHeld.doc, solvedHeld.rolledBack)) {
      return {
        kind: 'applied',
        doc: solvedHeld.doc,
        updates,
        message: trFmt('{cmd}: Updated {updates} and solved.', { cmd, updates: updates.join(', ') }, lang),
      };
    }
  }

  const stretchedWithRules: CadDocument = {
    ...stretched,
    parameters: resolvedParams,
    constraints: [...updatedConstraints, ...holds],
  };
  const solvedStretched = solveConstraintsSafe(stretchedWithRules, { scopeEntityIds: comp.entityIds });
  const strippedStretched: CadDocument = { ...solvedStretched.doc, constraints: updatedConstraints };

  if (acceptSolved(strippedStretched, solvedStretched.rolledBack)) {
    return {
      kind: 'applied',
      doc: strippedStretched,
      updates,
      message: trFmt('{cmd}: Updated {updates} and solved.', { cmd, updates: updates.join(', ') }, lang),
    };
  }

  // Fallback: solve via solveVariableChange (same exact anchor/corner solver as editing the variable in Parameters).
  const fallback = solveVariableChange(before, withUpdatedRules, drivenConstraints, paramMsg('editRejected', undefined, lang), lang);
  if (fallback.ok && acceptSolved(fallback.doc, false)) {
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
