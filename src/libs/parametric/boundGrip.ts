/**
 * A grip drag on a bound figure (greb-paa-bundet-01). The figure's origin stays where it is (see `figureOrigin`), so
 * only the corners its dimensions leave free follow the grip. When nothing can follow, nothing changes: the drawing is
 * left as it was and the message names the dimension that holds the point, with one click to change it.
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import type { AppLanguage } from '../core/i18n';
import { applyEntityGripMove, getEntityGrips } from '../core/entityOps';
import { analyzeParametricDof, computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';
import { boundFigureOf, gripHoldRules } from './figureOrigin';
import { constraintKindName, constraintValueText, paramMsg } from './parametricText';
import { sketchGripAnchor } from './sketchDimension';
import { resolveSingleConstraintPointPair } from './solver';

/** Points closer than this are the same point (drawing units; above the solver's own rounding of ~1e-6). */
const SAME = 1e-4;

export type BoundGripResult =
  /** Not a bound figure (or locked by the user's own Fix): the ordinary grip commit applies. */
  | { kind: 'ordinary' }
  /** The solved drawing; `note` when the grip could only go part of the way. */
  | { kind: 'moved'; doc: CadDocument; changedIds: string[]; note?: string }
  /** Nothing can move: the drawing stays as it is. */
  | { kind: 'held'; message: string; blockerIds: string[]; entityIds: string[]; actionLabel?: string }
  /** The solve failed (e.g. a conflict); nothing changes. */
  | { kind: 'rejected'; message: string };

function moved(a: CadEntity, b: CadEntity): number {
  const pts = (e: CadEntity): Point2D[] => {
    switch (e.type) {
      case 'line': return [e.p1, e.p2];
      case 'polyline': return e.vertices;
      case 'circle': return [e.center, { x: e.center.x + e.radius, y: e.center.y }];
      case 'arc': return [e.center, { x: e.center.x + e.radius, y: e.center.y }, { x: e.startAngle, y: e.endAngle }];
      case 'point': return [e.position];
      default: return [];
    }
  };
  const p = pts(a), q = pts(b);
  if (p.length !== q.length) return Infinity;
  let most = 0;
  for (let i = 0; i < p.length; i++) most = Math.max(most, Math.hypot(p[i].x - q[i].x, p[i].y - q[i].y));
  return most;
}

/** The ids of the objects of `ids` that `b` changed compared with `a`. */
function changedOf(a: CadDocument, b: CadDocument, ids: ReadonlySet<string>): string[] {
  const before = new Map(a.entities.map((e) => [e.id, e]));
  const out: string[] = [];
  for (const e of b.entities) {
    if (!ids.has(e.id)) continue;
    const p = before.get(e.id);
    if (p && moved(p, e) > SAME) out.push(e.id);
  }
  return out;
}

interface GripSolve {
  doc: CadDocument;
  rolledBack: boolean;
  warning?: string;
  /** How far the dragged grip ended from where the user put it. */
  miss: number;
}

/** Where grip `gripId` of `entityId` is in `doc`. */
function gripPoint(doc: CadDocument, entityId: string, gripId: string): Point2D | undefined {
  const e = doc.entities.find((x) => x.id === entityId);
  return e ? getEntityGrips(e, doc).find((g) => g.gripId === gripId)?.point : undefined;
}

/** A point of an object by the rules' index (polyline vertex, line end 0/1, circle / arc centre 2). */
function rulePoint(e: CadEntity, index: number): Point2D | undefined {
  switch (e.type) {
    case 'line': return index === 0 ? e.p1 : index === 1 ? e.p2 : undefined;
    case 'polyline': return e.vertices[index];
    case 'circle': case 'arc': case 'ellipse': return index === 2 ? e.center : undefined;
    case 'point': return index === 0 ? e.position : undefined;
    default: return undefined;
  }
}

/**
 * True when every horizontal / vertical distance keeps its side: such a rule only holds the size of the offset, so a
 * solve that starts far from the answer can meet it with a hole on the wrong side of its edge (outside the plate).
 */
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
    const s0 = side(a), s1 = side(b);
    if (s0 === undefined || s1 === undefined || Math.abs(s0) <= SAME) continue;
    if (Math.sign(s0) !== Math.sign(s1)) return false;
  }
  return true;
}

/**
 * Drag grip `gripId` of `entityId` in `doc` to `to` and solve with the figure's origin held (`holds`, removed again from
 * the result). The same solve as an ordinary grip commit (the points the user moved lead), plus the held origin.
 */
function solveHeld(doc: CadDocument, entityId: string, gripId: string, to: Point2D, holds: ParametricConstraint[]): GripSolve {
  const prev = doc.entities.find((e) => e.id === entityId);
  if (!prev) return { doc, rolledBack: true, miss: Infinity };
  const after = applyEntityGripMove(prev, gripId, to, doc);
  const before: CadDocument = { ...doc, constraints: [...(doc.constraints ?? []), ...holds] };
  const trial: CadDocument = { ...before, entities: doc.entities.map((e) => (e.id === entityId ? after : e)) };
  const scope = computeSolveScope(before, trial, new Set([entityId]));
  const anchor = sketchGripAnchor(doc, entityId, gripId);
  const solved = solveConstraintsSafe(trial, anchor ? { ...scope, minimalChange: anchor } : scope);
  const out: CadDocument = { ...solved.doc, constraints: doc.constraints };
  const at = gripPoint(out, entityId, gripId);
  // A hole flipped to the other side of its edge is not a solution the user asked for.
  const flipped = !solved.rolledBack && !sidesKept(doc, out);
  if (flipped) return { doc, rolledBack: true, miss: Infinity };
  return {
    doc: out,
    rolledBack: solved.rolledBack,
    ...(solved.warning ? { warning: solved.warning } : {}),
    miss: solved.rolledBack || !at ? Infinity : Math.hypot(at.x - to.x, at.y - to.y),
  };
}

/**
 * The grip drag with the figure's origin held. When the rules do not let the grip reach `to`, the drag is also tried
 * one axis at a time (across, then up, and the other way round), so a corner whose width is bound still follows the
 * mouse up and down; the result closest to `to` wins.
 */
function dragHeld(doc: CadDocument, entityId: string, gripId: string, to: Point2D, holds: ParametricConstraint[]): GripSolve {
  const first = solveHeld(doc, entityId, gripId, to, holds);
  if (first.miss <= SAME) return first;
  const from = gripPoint(doc, entityId, gripId);
  if (!from) return first;
  let best = first;
  for (const xFirst of [true, false]) {
    const mid = xFirst ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
    const step = solveHeld(doc, entityId, gripId, mid, holds);
    if (step.rolledBack) continue;
    const reached = gripPoint(step.doc, entityId, gripId);
    if (!reached) continue;
    if (Math.hypot(reached.x - from.x, reached.y - from.y) <= SAME) {
      // A first step that went nowhere: the other axis alone is what the other order tries anyway. Still, a solve that
      // keeps every rule beats one that had to be rolled back.
      if (best.rolledBack) best = { ...step, miss: Math.hypot(reached.x - to.x, reached.y - to.y) };
      continue;
    }
    const last = solveHeld(step.doc, entityId, gripId, xFirst ? { x: reached.x, y: to.y } : { x: to.x, y: reached.y }, holds);
    const done = last.rolledBack ? step : last;
    const at = gripPoint(done.doc, entityId, gripId);
    const miss = at ? Math.hypot(at.x - to.x, at.y - to.y) : Infinity;
    if (miss < best.miss - SAME) best = { ...done, miss };
  }
  return best;
}

/** "Length = B (200)" for a dimension, for the message. */
function dimensionLabel(c: ParametricConstraint, doc: CadDocument, lang?: AppLanguage): string {
  return `"${constraintKindName(c.kind, lang)}${constraintValueText(c, doc)}"`;
}

/**
 * The dragged object's remaining freedom in the figure with its origin held, without rule `withoutId` (a rank test,
 * much cheaper than a solve). `exact` is false when the analysis had to fall back to counting.
 */
function freedom(
  doc: CadDocument,
  figure: { entities: CadEntity[]; constraints: ParametricConstraint[] },
  entityId: string,
  holds: ParametricConstraint[],
  withoutId?: string,
): { remaining: number; exact: boolean } {
  const test: CadDocument = {
    ...doc,
    blocks: {},
    entities: figure.entities,
    constraints: [...figure.constraints.filter((c) => c.id !== withoutId), ...holds],
  };
  const dof = analyzeParametricDof(test);
  return { remaining: dof.entities[entityId]?.remainingDof ?? Infinity, exact: dof.analysisMode === 'full-jacobian' };
}

/**
 * A deadline can expire before even the first dimension is checked, turning a held grip into a rejection.
 * Count work instead. Allow fewer rank checks on large figures (100 checks for 80 objects) and cap the
 * more expensive trial solves separately, including when rank analysis is unavailable.
 */
const MAX_RANK_WORK = 8000;
const MAX_TRIAL_SOLVES = 8;

/**
 * The dimensions that hold the dragged point: without each of them the same grip would change the figure. Only rules
 * whose removal frees the dragged object are tried (a rank test), each along the directions the grip could not go;
 * the ones on the dragged object first. At most two are named, within `MAX_RANK_WORK` and `MAX_TRIAL_SOLVES`.
 */
function holdingDimensions(
  doc: CadDocument,
  entityId: string,
  gripId: string,
  to: Point2D,
  holds: ParametricConstraint[],
  figure: { entities: CadEntity[]; constraints: ParametricConstraint[] },
): ParametricConstraint[] {
  const dims = figure.constraints.filter((c) => c.category === 'dimensional');
  dims.sort((a, b) => Number(!a.entityIds.includes(entityId)) - Number(!b.entityIds.includes(entityId)));
  const found: ParametricConstraint[] = [];
  const target = doc.entities.find((e) => e.id === entityId);
  const from = gripPoint(doc, entityId, gripId);
  if (!target || !from) return found;
  // The directions the grip was asked to go, the larger first.
  const steps = [{ x: to.x - from.x, y: 0 }, { x: 0, y: to.y - from.y }]
    .filter((d) => Math.hypot(d.x, d.y) > SAME)
    .sort((a, b) => Math.hypot(b.x, b.y) - Math.hypot(a.x, a.y));
  const base = freedom(doc, figure, entityId, holds);
  const rankCost = Math.max(1, figure.entities.length);
  let rankWork = 0;
  let solves = 0;
  for (const c of dims) {
    if (found.length >= 2) break;
    if (base.exact) {
      rankWork += rankCost;
      if (rankWork > MAX_RANK_WORK) break;
      const f = freedom(doc, figure, entityId, holds, c.id);
      if (f.exact && f.remaining <= base.remaining + 1e-6) continue;
    }
    const without: CadDocument = { ...doc, constraints: (doc.constraints ?? []).filter((x) => x.id !== c.id) };
    for (const d of steps) {
      if (++solves > MAX_TRIAL_SOLVES) return found;
      const res = solveHeld(without, entityId, gripId, { x: from.x + d.x, y: from.y + d.y }, holds);
      const after = res.rolledBack ? undefined : res.doc.entities.find((e) => e.id === entityId);
      if (after && moved(target, after) > SAME) {
        found.push(c);
        break;
      }
    }
  }
  return found;
}

/**
 * Plan a grip drag of `gripId` on `entityId` to `newPos`. For an object of a bound figure (a rule-connected closed
 * outline without a Fix of the user's own) the figure's origin is held, and the result is either the solved drawing
 * or `held` (nothing can move) with the dimensions that hold the point.
 */
export function planBoundGrip(
  doc: CadDocument,
  entityId: string,
  gripId: string,
  newPos: Point2D,
  lang?: AppLanguage,
): BoundGripResult {
  const prev = doc.entities.find((e) => e.id === entityId);
  if (!prev) return { kind: 'ordinary' };
  const figure = boundFigureOf(doc, entityId);
  if (!figure?.origin) return { kind: 'ordinary' };
  const after = applyEntityGripMove(prev, gripId, newPos, doc);
  if (moved(prev, after) <= SAME) return { kind: 'ordinary' };
  const holds = gripHoldRules(doc, prev, after);
  if (!holds.length) return { kind: 'ordinary' };
  const res = dragHeld(doc, entityId, gripId, newPos, holds);
  const ids = new Set(figure.entities.map((e) => e.id));
  if (!res.rolledBack) {
    const changedIds = changedOf(doc, res.doc, ids);
    if (changedIds.length > 0) {
      return {
        kind: 'moved',
        doc: res.doc,
        changedIds,
        ...(res.miss > SAME ? { note: paramMsg('editNearest', { d: String(Number(res.miss.toFixed(4))) }, lang) } : {}),
      };
    }
  }
  // Nothing followed the grip (or the held solve could not finish): say which dimension holds the point.
  const blockers = holdingDimensions(doc, entityId, gripId, newPos, holds, figure);
  if (res.rolledBack && blockers.length === 0) {
    return { kind: 'rejected', message: res.warning ?? paramMsg('editRejected', undefined, lang) };
  }
  const list = blockers.map((c) => dimensionLabel(c, doc, lang)).join(` ${paramMsg('andWord', undefined, lang)} `);
  const message = blockers.length ? paramMsg('gripHeldBy', { n: blockers.length, list }, lang) : paramMsg('gripHeldFull', undefined, lang);
  const variable = blockers.map((c) => c.parameterName || c.expression?.trim()).find((v) => v && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v));
  return {
    kind: 'held',
    message,
    blockerIds: blockers.map((c) => c.id),
    entityIds: [entityId],
    ...(blockers.length ? { actionLabel: variable ? paramMsg('gripChangeVar', { name: variable }, lang) : paramMsg('gripChangeDim', undefined, lang) } : {}),
  };
}
