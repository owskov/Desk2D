/**
 * The origin of a bound figure (greb-paa-bundet-01).
 *
 * A plate drawn at 0,0 and bound with dimensions has no rule that holds it in place: only its size is set. When a
 * variable changes, or the user drags one of its grips, the solver is free to move the whole plate, and the zero point
 * for CAM/laser drifts without notice. Without a point the user locked (Fix), the figure's lower left corner is its
 * origin and stays where it is; a Fix the user set always wins.
 */
import { arcEndpoints, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked } from '../core/colors';
import { extractConstraintComponent } from './solver';
import { anchorsForConstraints, type MinimalChangeAnchors } from './minimalSolver';

/** A point of an object, with the index the rules use for it (polyline vertex, line end 0/1, circle centre 2). */
export interface FigurePoint {
  entityId: string;
  index: number;
  at: Point2D;
}

const EPS = 1e-9;

/** Corner points of the straight outline objects: polyline vertices and line ends. */
function outlinePoints(e: CadEntity): FigurePoint[] {
  if (e.type === 'polyline') return e.vertices.map((v, index) => ({ entityId: e.id, index, at: { x: v.x, y: v.y } }));
  if (e.type === 'line') return [{ entityId: e.id, index: 0, at: e.p1 }, { entityId: e.id, index: 1, at: e.p2 }];
  return [];
}

/**
 * True when the objects hold a closed outline: a closed polyline, or lines whose every end meets another line's end
 * (an outline drawn with LINE). A single dimensioned line is not a figure: it may still slide with its grip.
 */
export function holdsClosedOutline(entities: readonly CadEntity[]): boolean {
  if (entities.some((e) => e.type === 'polyline' && e.closed && e.vertices.length >= 3)) return true;
  const segs = entities.filter(
    (e): e is Extract<CadEntity, { type: 'line' | 'arc' }> => e.type === 'line' || e.type === 'arc',
  );
  if (segs.length < 3 && !(segs.length >= 2 && segs.some((e) => e.type === 'arc'))) return false;
  const ends = segs.flatMap((e, k) => {
    if (e.type === 'line') return [{ k, p: e.p1 }, { k, p: e.p2 }];
    const { start, end } = arcEndpoints(e);
    return [{ k, p: start }, { k, p: end }];
  });
  const scale = Math.max(1, ...ends.map(({ p }) => Math.max(Math.abs(p.x), Math.abs(p.y))));
  const tol = 1e-6 * scale;
  return ends.every((a) => ends.some((b) => b.k !== a.k && Math.abs(a.p.x - b.p.x) <= tol && Math.abs(a.p.y - b.p.y) <= tol));
}

/** The lower left corner of the outline objects (lowest, then leftmost), skipping `skip` points. */
export function lowerLeftCorner(entities: readonly CadEntity[], skip?: (p: FigurePoint) => boolean): FigurePoint | null {
  const pts = entities.flatMap(outlinePoints).filter((p) => !skip?.(p));
  if (!pts.length) return null;
  const scale = Math.max(1, ...pts.map(({ at }) => Math.max(Math.abs(at.x), Math.abs(at.y))));
  const tol = 1e-6 * scale;
  let best = pts[0];
  for (const p of pts) {
    if (p.at.y < best.at.y - tol || (Math.abs(p.at.y - best.at.y) <= tol && p.at.x < best.at.x - EPS)) best = p;
  }
  return best;
}

/** True when the user locked something in these rules or objects (a Fix, or an object on a locked layer). */
function userLocked(doc: CadDocument, entities: readonly CadEntity[], constraints: readonly ParametricConstraint[]): boolean {
  return constraints.some((c) => c.kind === 'fix') || entities.some((e) => isEntityLocked(e, doc));
}

export interface BoundFigure {
  entities: CadEntity[];
  constraints: ParametricConstraint[];
  /** The figure's origin (lower left corner); null when the user locked a point (that lock holds the figure). */
  origin: FigurePoint | null;
}

/**
 * The bound figure that `entityId` belongs to: its rule-connected objects, when they hold a closed outline. Null for
 * objects without rules or without a closed outline.
 */
export function boundFigureOf(doc: CadDocument, entityId: string): BoundFigure | null {
  const comp = extractConstraintComponent(doc, [entityId]);
  if (!comp.constraints.length) return null;
  const entities = doc.entities.filter((e) => comp.entityIds.has(e.id));
  if (!holdsClosedOutline(entities)) return null;
  const origin = userLocked(doc, entities, comp.constraints) ? null : lowerLeftCorner(entities);
  return { entities, constraints: comp.constraints, origin };
}

/**
 * The anchors for a variable change that drives `driven`: in every bound figure without a lock of the user's own its
 * lower left corner stays where it is (holes then follow their dimensions from the edges). Elsewhere (a Fix, an open
 * sketch) the first object or point of each driven rule stays, as before.
 */
export function variableChangeAnchors(doc: CadDocument, driven: readonly ParametricConstraint[]): MinimalChangeAnchors {
  const entityIds: string[] = [];
  const points: Array<{ entityId: string; index: number }> = [];
  // One figure per rule-connected group: every driven rule of the same plate shares its origin.
  const figureOf = new Map<string, BoundFigure | null>();
  for (const c of driven) {
    const seed = c.entityIds[0];
    if (!seed) continue;
    let figure = figureOf.get(seed);
    if (figure === undefined) {
      figure = boundFigureOf(doc, seed);
      if (figure) for (const e of figure.entities) figureOf.set(e.id, figure);
      else figureOf.set(seed, null);
    }
    if (figure?.origin) {
      const o = figure.origin;
      if (!points.some((p) => p.entityId === o.entityId && p.index === o.index)) points.push({ entityId: o.entityId, index: o.index });
      continue;
    }
    const def = anchorsForConstraints([c], doc.entities);
    for (const id of def.entityIds ?? []) entityIds.push(id);
    for (const p of def.points ?? []) points.push(p);
  }
  return { entityIds, points };
}

/** Temporary rule ids that hold a figure's origin during a grip solve (never stored in the drawing). */
export const GRIP_HOLD_PREFIX = '__gripHold';

export const isGripHoldRule = (c: ParametricConstraint): boolean => c.id.startsWith(GRIP_HOLD_PREFIX);

/**
 * The temporary rule that keeps a bound figure in place while one of its grips is dragged: a point Fix on its lower
 * left corner (on the corner farthest from the grip when that corner is the one dragged). The dragged point then only
 * goes where the dimensions let it, and a fully bound figure does not move at all. Empty for objects that are not part
 * of a bound figure, and for figures with a Fix of the user's own (that Fix holds them already).
 */
export function gripHoldRules(doc: CadDocument, prev: CadEntity, moved: CadEntity): ParametricConstraint[] {
  const figure = boundFigureOf(doc, prev.id);
  if (!figure?.origin) return [];
  const movedPts = new Set<string>();
  const before = outlinePoints(prev);
  const after = new Map(outlinePoints(moved).map((p) => [p.index, p.at]));
  for (const p of before) {
    const q = after.get(p.index);
    if (!q || Math.abs(q.x - p.at.x) > EPS || Math.abs(q.y - p.at.y) > EPS) movedPts.add(`${p.entityId}:${p.index}`);
  }
  // A circle moved by its centre grip: it is not an outline point, so the origin is never the dragged point.
  const key = (p: FigurePoint) => `${p.entityId}:${p.index}`;
  let hold: FigurePoint | null = figure.origin;
  if (movedPts.has(key(hold))) {
    const dragged = figure.origin.at;
    const rest = figure.entities.flatMap(outlinePoints).filter((p) => !movedPts.has(key(p)));
    hold = null;
    let far = -1;
    for (const p of rest) {
      const d = Math.hypot(p.at.x - dragged.x, p.at.y - dragged.y);
      if (d > far + EPS) {
        far = d;
        hold = p;
      }
    }
  }
  if (!hold) return [];
  return [{
    id: `${GRIP_HOLD_PREFIX}0`,
    category: 'geometric',
    kind: 'fix',
    entityIds: [hold.entityId],
    pointIndices: [hold.index],
    anchorPoints: [{ x: hold.at.x, y: hold.at.y }],
  }];
}
