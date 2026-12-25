/**
 * Sketch dimensions keep corners together (SKETCHDIM, Preview).
 *
 * Lines, arcs and polylines that only touch (no Join points rule between them) used to come apart when a sketch
 * dimension moved one of them: an angle turned the second line about its own middle, a radius grew the arc away from
 * its lines, and polyline edges that nobody dimensioned changed length. This module adds no solver. Before the
 * existing solver runs it
 *  - finds the ends that meet (line ends, arc ends, polyline vertices; the touching network, capped),
 *  - joins them with ordinary Join points rules, which stay in the drawing so later edits keep the corner,
 *  - for the solve only, keeps a tangent join tangent and, when a radius changes, keeps the neighbouring straight edges
 *    on their lines (their far ends stay, their near ends follow the arc, as a fillet with a new radius), and when a
 *    length changes, keeps every straight edge of the sketch in its direction (edges move, they do not turn); for an
 *    angle the other edges keep their direction where their lengths allow it (a soft, rank-tested preference),
 * and afterwards `cornersHold` checks that every end that met before still meets, and `otherEdgesStretched` tells
 * whether an edge nobody dimensioned had to change length (the user is told).
 */
import type { Point2D } from '@geom/index';
import { arcEndpoints } from '../geom/index';
import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { createId } from '../core/entityOps';
import { polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';
import { isWholeEntityFix } from './solver';
import { evalParamExpr, resolveParameters } from './expressions';
import type { MinimalChangeAnchors } from './minimalSolver';

/** Ends closer than this meet (drawing units). */
export const JOINT_TOL = 1e-6;
/** At most this many objects are joined around one sketch dimension (keeps the solve interactive). */
const MAX_JOINED = 48;
const CELL = 1e-3;
const BULGE_EPS = 1e-7;

export interface JointEnd {
  id: string;
  index: number;
}
export interface Joint {
  a: JointEnd;
  b: JointEnd;
}

type End = JointEnd & { p: Point2D };

const joinable = (e: CadEntity): boolean =>
  e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && e.vertices.length >= 2);

/** The points of `e` where another object can meet it: line ends, arc ends, polyline vertices. */
function endsOf(e: CadEntity): End[] {
  if (e.type === 'line') return [{ id: e.id, index: 0, p: e.p1 }, { id: e.id, index: 1, p: e.p2 }];
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints(e);
    return [{ id: e.id, index: 0, p: start }, { id: e.id, index: 1, p: end }];
  }
  if (e.type === 'polyline') return e.vertices.map((v, index) => ({ id: e.id, index, p: v }));
  return [];
}

const meets = (p: Point2D, q: Point2D, tol = JOINT_TOL) => Math.abs(p.x - q.x) <= tol && Math.abs(p.y - q.y) <= tol;

/** Ends of all visible lines / arcs / polylines in a grid, so "who meets here" is a constant-time lookup. */
class EndGrid {
  private cells = new Map<string, End[]>();
  constructor(doc: CadDocument) {
    for (const e of doc.entities) {
      if (!joinable(e) || !isEntityVisible(e, doc)) continue;
      for (const end of endsOf(e)) {
        const key = `${Math.floor(end.p.x / CELL)},${Math.floor(end.p.y / CELL)}`;
        const list = this.cells.get(key);
        if (list) list.push(end);
        else this.cells.set(key, [end]);
      }
    }
  }
  /** Ends of OTHER objects that meet `end`. */
  near(end: End): End[] {
    const cx = Math.floor(end.p.x / CELL);
    const cy = Math.floor(end.p.y / CELL);
    const out: End[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (other.id !== end.id && meets(other.p, end.p)) out.push(other);
        }
      }
    }
    return out;
  }
}

function fixedIds(doc: CadDocument): Set<string> {
  const out = new Set<string>();
  for (const c of doc.constraints ?? []) if (c.kind === 'fix' && isWholeEntityFix(c)) for (const id of c.entityIds) out.add(id);
  for (const e of doc.entities) if (isEntityLocked(e, doc)) out.add(e.id);
  return out;
}

/**
 * The ends that meet around `seedIds`: every object whose end touches a seed, and so on (at most `MAX_JOINED`
 * objects). Fixed and locked objects are joined to but never followed further: they do not move.
 */
export function cornerNetwork(doc: CadDocument, seedIds: Iterable<string>): { ids: Set<string>; joints: Joint[] } {
  const grid = new EndGrid(doc);
  const fixed = fixedIds(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const ids = new Set<string>();
  const queue: string[] = [];
  for (const id of seedIds) {
    const e = byId.get(id);
    if (e && joinable(e) && !ids.has(id)) {
      ids.add(id);
      queue.push(id);
    }
  }
  const joints: Joint[] = [];
  const seen = new Set<string>();
  while (queue.length) {
    const e = byId.get(queue.shift()!)!;
    if (fixed.has(e.id)) continue;
    for (const end of endsOf(e)) {
      for (const other of grid.near(end)) {
        const key = [`${end.id}#${end.index}`, `${other.id}#${other.index}`].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        if (!ids.has(other.id)) {
          if (ids.size >= MAX_JOINED) continue;
          ids.add(other.id);
          queue.push(other.id);
        }
        joints.push({ a: { id: end.id, index: end.index }, b: { id: other.id, index: other.index } });
      }
    }
  }
  return { ids, joints };
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Join points rules for the joints that no existing Join points rule covers (these stay in the drawing). */
export function jointRules(doc: CadDocument, joints: readonly Joint[]): ParametricConstraint[] {
  const joined = new Set<string>();
  for (const c of doc.constraints ?? []) {
    if (c.kind === 'coincident' && c.entityIds.length >= 2) joined.add(pairKey(c.entityIds[0], c.entityIds[1]));
  }
  const fixed = fixedIds(doc);
  const out: ParametricConstraint[] = [];
  const added = new Set<string>();
  for (const j of joints) {
    if (fixed.has(j.a.id) && fixed.has(j.b.id)) continue;
    const key = `${pairKey(j.a.id, j.b.id)}:${[`${j.a.id}#${j.a.index}`, `${j.b.id}#${j.b.index}`].sort().join(',')}`;
    if (joined.has(pairKey(j.a.id, j.b.id)) || added.has(key)) continue;
    added.add(key);
    out.push({
      id: createId('con'),
      category: 'geometric',
      kind: 'coincident',
      entityIds: [j.a.id, j.b.id],
      pointIndices: [j.a.index, j.b.index],
    });
  }
  return out;
}

const unit = (v: Point2D): Point2D | null => {
  const l = Math.hypot(v.x, v.y);
  return l > 1e-12 ? { x: v.x / l, y: v.y / l } : null;
};
const degOf = (p: Point2D, q: Point2D) => (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;

/** Direction of an arc at its end `index` (any sign) as the unit tangent. */
function arcTangentAt(e: Extract<CadEntity, { type: 'arc' }>, index: number): Point2D {
  const a = index === 0 ? e.startAngle : e.endAngle;
  return { x: -Math.sin(a), y: Math.cos(a) };
}

const parallel = (u: Point2D, v: Point2D) => Math.abs(u.x * v.y - u.y * v.x) <= 1e-6;

/** A straight edge kept on its line during one solve (the existing single-edge angle rule). */
function keepDirection(entityId: string, i: number, j: number, p: Point2D, q: Point2D): ParametricConstraint {
  const value = degOf(p, q);
  return {
    id: createId('con'),
    category: 'dimensional',
    kind: 'angle',
    entityIds: [entityId],
    pointIndices: [i, j],
    expression: String(value),
    targetValue: value,
  };
}

export interface CornerSolvePlan {
  /** Join points rules to add (kept in the drawing). */
  joins: ParametricConstraint[];
  /** Rules used for this solve only (straight edges kept on their lines). */
  temporary: ParametricConstraint[];
  /** Objects the solve may move. */
  scope: Set<string>;
  /** Anchors that replace the default ones (a radius next to straight edges keeps their far ends instead of its centre). */
  anchors?: MinimalChangeAnchors;
  /** Start geometry for that solve: a fillet arc with its new radius and its lines trimmed to it. */
  seed?: Map<string, CadEntity>;
  /** The new radius does not fit between the arc's lines (nothing should change). */
  tooBig?: boolean;
  /** Straight edges whose length the rule itself changes (the measured edge, a fillet's lines): `id` or `id:segment`. */
  ownEdges: Set<string>;
  /** Straight edges that keep their direction where the lengths allow it (an angle: every edge but its own two). */
  keepDirections?: string[];
}

/** Where the line through `p1`,`p2` crosses the line through `q1`,`q2` (null when they are parallel). */
function crossing(p1: Point2D, p2: Point2D, q1: Point2D, q2: Point2D): Point2D | null {
  const da = { x: p2.x - p1.x, y: p2.y - p1.y };
  const db = { x: q2.x - q1.x, y: q2.y - q1.y };
  const cr = da.x * db.y - da.y * db.x;
  if (Math.abs(cr) <= 1e-9 * Math.hypot(da.x, da.y) * Math.hypot(db.x, db.y)) return null;
  const t = ((q1.x - p1.x) * db.y - (q1.y - p1.y) * db.x) / cr;
  return { x: p1.x + da.x * t, y: p1.y + da.y * t };
}

/** `p`, scaled about `origin` by `k`, would lie past `far` (seen from `near`): a fillet end beyond its edge's far end. */
const pastFarEnd = (origin: Point2D, near: Point2D, far: Point2D, k: number) => {
  const p = scaleAbout(origin, near, k);
  return (far.x - near.x) * (far.x - p.x) + (far.y - near.y) * (far.y - p.y) <= 0;
};

/** Every straight edge of a line or polyline as `[key, i, j]` (`id` for a line, `id:segment` for a polyline edge). */
function straightEdges(e: CadEntity): Array<[string, number, number, Point2D, Point2D]> {
  if (e.type === 'line') return [[e.id, 0, 1, e.p1, e.p2]];
  if (e.type !== 'polyline') return [];
  const n = e.vertices.length;
  const out: Array<[string, number, number, Point2D, Point2D]> = [];
  for (let k = 0; k < (e.closed ? n : n - 1); k++) {
    if (Math.abs(e.vertices[k].bulge ?? 0) > BULGE_EPS) continue;
    const m = (k + 1) % n;
    out.push([`${e.id}:${k}`, k, m, e.vertices[k], e.vertices[m]]);
  }
  return out;
}

/**
 * True when solving changed the length of a straight edge in `scope` other than `ownEdges`: keeping the corners together
 * cost an edge the user did not dimension (the user is told, so nothing changes silently).
 */
export function otherEdgesStretched(before: CadDocument, after: CadDocument, scope: ReadonlySet<string>, ownEdges: ReadonlySet<string>): boolean {
  const afterById = new Map(after.entities.map((e) => [e.id, e]));
  for (const e of before.entities) {
    const now = scope.has(e.id) ? afterById.get(e.id) : undefined;
    if (!now || now === e || now.type !== e.type) continue;
    const was = straightEdges(e);
    const is = new Map(straightEdges(now).map(([key, , , p, q]) => [key, Math.hypot(q.x - p.x, q.y - p.y)]));
    for (const [key, , , p, q] of was) {
      if (ownEdges.has(key)) continue;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      const next = is.get(key);
      if (next !== undefined && Math.abs(next - len) > 1e-6 * Math.max(1, len)) return true;
    }
  }
  return false;
}

/** The value a dimensional rule asks for (same precedence as the solver: expression, variable, stored value). */
function ruleValue(doc: CadDocument, c: ParametricConstraint): number | undefined {
  const values = resolveParameters(doc.parameters ?? []).values;
  const v = c.expression?.trim() ? evalParamExpr(c.expression, values)
    : c.parameterName && Object.hasOwn(values, c.parameterName) ? values[c.parameterName] : c.targetValue;
  return v !== null && v !== undefined && Number.isFinite(v) ? v : undefined;
}

type ArcEntity = Extract<CadEntity, { type: 'arc' }>;
type LineEntity = Extract<CadEntity, { type: 'line' }>;
interface TangentLine { line: LineEntity; lineIndex: number; arcIndex: number }

/** The lines that meet `arc` at one of its ends and run along it there (a fillet arc's lines), one per arc end. */
function tangentLines(doc: CadDocument, arc: ArcEntity, joints: readonly Joint[]): TangentLine[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out: TangentLine[] = [];
  for (const j of joints) {
    const [arcEnd, otherEnd] = j.a.id === arc.id ? [j.a, j.b] : j.b.id === arc.id ? [j.b, j.a] : [null, null];
    const line = otherEnd && byId.get(otherEnd.id);
    if (!arcEnd || !otherEnd || line?.type !== 'line' || out.some((t) => t.arcIndex === arcEnd.index)) continue;
    const u = unit({ x: line.p2.x - line.p1.x, y: line.p2.y - line.p1.y });
    if (u && parallel(u, arcTangentAt(arc, arcEnd.index))) out.push({ line, lineIndex: otherEnd.index, arcIndex: arcEnd.index });
  }
  return out;
}

const scaleAbout = (o: Point2D, p: Point2D, k: number): Point2D => ({ x: o.x + (p.x - o.x) * k, y: o.y + (p.y - o.y) * k });

/**
 * A fillet arc with radius `radius`: scaled about the corner of its two lines (or about its one tangent point), so it
 * stays tangent with the same sweep, and the lines' near ends trimmed or extended to it. The existing solver then only
 * has to confirm it.
 */
function filletSeed(arc: ArcEntity, tangents: readonly TangentLine[], radius: number): Map<string, CadEntity> | 'tooBig' | undefined {
  const k = radius / arc.radius;
  const ends = arcEndpoints(arc);
  const at = (t: TangentLine) => (t.arcIndex === 0 ? ends.start : ends.end);
  let origin: Point2D | null = null;
  if (tangents.length === 2) {
    const [a, b] = tangents;
    origin = crossing(a.line.p1, a.line.p2, b.line.p1, b.line.p2);
    if (!origin) return undefined;
  } else if (tangents.length === 1) {
    origin = at(tangents[0]);
  }
  if (!origin) return undefined;
  const out = new Map<string, CadEntity>();
  out.set(arc.id, { ...arc, center: scaleAbout(origin, arc.center, k), radius });
  if (tangents.length === 2) {
    for (const t of tangents) {
      const near = at(t);
      const far = t.lineIndex === 0 ? t.line.p2 : t.line.p1;
      // The arc no longer fits: its new end would lie past the far end of the line.
      if (pastFarEnd(origin, near, far, k)) return 'tooBig';
      const p = scaleAbout(origin, near, k);
      out.set(t.line.id, t.lineIndex === 0 ? { ...t.line, p1: p } : { ...t.line, p2: p });
    }
  }
  return out;
}

/** Every bulged (curved) segment of a polyline as `[key, i, j, p, q, chord]`. */
function bulgedSegments(e: CadEntity): Array<[string, number, number, Point2D, Point2D, number]> {
  if (e.type !== 'polyline') return [];
  const n = e.vertices.length;
  const out: Array<[string, number, number, Point2D, Point2D, number]> = [];
  for (let k = 0; k < (e.closed ? n : n - 1); k++) {
    if (Math.abs(e.vertices[k].bulge ?? 0) <= BULGE_EPS) continue;
    const m = (k + 1) % n;
    const p = e.vertices[k];
    const q = e.vertices[m];
    const chord = Math.hypot(q.x - p.x, q.y - p.y);
    if (chord > 1e-9) out.push([`${e.id}:${k}`, k, m, p, q, chord]);
  }
  return out;
}

/** Temporary chord-length constraint that keeps a bulged fillet arc's radius constant during a linear resize. */
function keepChordLength(entityId: string, i: number, j: number, chord: number): ParametricConstraint {
  return {
    id: createId('con'),
    category: 'dimensional',
    kind: 'distance',
    entityIds: [entityId],
    pointIndices: [i, j],
    expression: String(chord),
    targetValue: chord,
  };
}

/** True when `doc` already holds an explicit horizontal, vertical or single-edge angle rule on `(entityId, i, j)`. */
function hasExplicitDirectionRule(doc: CadDocument, entityId: string, i: number, j: number): boolean {
  for (const r of doc.constraints ?? []) {
    if (r.entityIds.length !== 1 || r.entityIds[0] !== entityId) continue;
    if (r.kind !== 'horizontal' && r.kind !== 'vertical' && r.kind !== 'angle') continue;
    if (!r.pointIndices?.length) return true;
    const a = r.pointIndices[0];
    const b = r.pointIndices[1];
    if (b === undefined) {
      if (a === i) return true;
    } else if ((a === i && b === j) || (a === j && b === i)) {
      return true;
    }
  }
  return false;
}

/**
 * What the solve of the driving rule `c` needs so the corners around it stay together. `doc` already contains `c`.
 */
export function planCornerSolve(doc: CadDocument, c: ParametricConstraint): CornerSolvePlan {
  const { ids, joints } = cornerNetwork(doc, c.entityIds);
  const joins = jointRules(doc, joints);
  const temporary: ParametricConstraint[] = [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const fixed = fixedIds(doc);
  let anchors: MinimalChangeAnchors | undefined;
  let seed: Map<string, CadEntity> | undefined;
  let tooBig = false;
  const ownEdges = new Set<string>();
  const keepDirections: string[] = [];
  const measured = c.entityIds.length === 1 ? byId.get(c.entityIds[0]) : undefined;
  if (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist') {
    // A length moves the edges that meet it but never turns them: every straight edge of the sketch keeps its
    // direction (the solver drops a "keep this length" that the new length makes impossible, e.g. the opposite side),
    // and curved fillet segments keep their radius & tangent direction.
    if (measured?.type === 'line') ownEdges.add(measured.id);
    else if (measured?.type === 'polyline') {
      const k = polylineSegmentStart(measured, c.pointIndices?.[0], c.pointIndices?.[1]);
      if (k >= 0) ownEdges.add(`${measured.id}:${k}`);
    }
    for (const id of new Set([...c.entityIds, ...ids])) {
      const e = byId.get(id);
      if (!e || fixed.has(id)) continue;
      for (const [, i, j, p, q] of straightEdges(e)) {
        if (Math.hypot(q.x - p.x, q.y - p.y) > 1e-9 && !hasExplicitDirectionRule(doc, id, i, j)) {
          temporary.push(keepDirection(id, i, j, p, q));
        }
      }
      for (const [, i, j, p, q, chord] of bulgedSegments(e)) {
        temporary.push(keepDirection(id, i, j, p, q));
        temporary.push(keepChordLength(id, i, j, chord));
      }
    }
  } else if (c.kind === 'angle') {
    // The two edges of the angle turn; every other edge of the sketch moves along instead of turning where its length
    // allows it (User Test R3: the edge after the corner used to tilt by a few degrees).
    const turning = new Set<string>();
    c.entityIds.forEach((id, k) => {
      const e = byId.get(id);
      if (e?.type === 'line') turning.add(id);
      else if (e?.type === 'polyline') {
        const s = polylineSegmentStart(e, c.pointIndices?.[k]);
        if (s >= 0) turning.add(`${id}:${s}`);
      }
    });
    for (const id of new Set([...c.entityIds, ...ids])) {
      const e = byId.get(id);
      if (!e || fixed.has(id)) continue;
      for (const [key] of straightEdges(e)) if (!turning.has(key)) keepDirections.push(key);
    }
  } else if (c.kind === 'radius' || c.kind === 'diameter') {
    // A new radius next to straight edges works like a new fillet: the edges stay on their lines, their far ends stay
    // and their near ends follow the arc (their length changes because the radius does).
    const round = byId.get(c.entityIds[0]);
    const points: Array<{ entityId: string; index: number }> = [];
    const freeLengths: string[] = [];
    const target = ruleValue(doc, c);
    if (round?.type === 'arc' && target !== undefined && round.radius > 0) {
      const radius = c.kind === 'diameter' ? target / 2 : target;
      const tangents = tangentLines(doc, round, joints);
      if (tangents.length && tangents.every((t) => !fixed.has(t.line.id))) {
        const fillet = filletSeed(round, tangents, radius);
        if (fillet === 'tooBig') tooBig = true;
        else seed = fillet;
        for (const { line, lineIndex } of tangents) {
          temporary.push(keepDirection(line.id, 0, 1, line.p1, line.p2));
          points.push({ entityId: line.id, index: lineIndex === 0 ? 1 : 0 });
          freeLengths.push(line.id);
        }
      }
    } else if (round?.type === 'polyline' && !fixed.has(round.id)) {
      const n = round.vertices.length;
      const start = polylineSegmentStart(round, c.pointIndices?.[0], c.pointIndices?.[1]);
      const end = start >= 0 ? polylineSegmentEnd(round, start) : -1;
      const straight = (k: number) => k >= 0 && k < (round.closed ? n : n - 1) && Math.abs(round.vertices[k].bulge ?? 0) <= BULGE_EPS;
      const prev = start > 0 ? start - 1 : round.closed ? n - 1 : -1;
      const next = end >= 0 && (end < n - 1 || round.closed) ? end : -1;
      if (start >= 0 && end >= 0) {
        const v = round.vertices;
        const after = next >= 0 ? polylineSegmentEnd(round, next) : -1;
        const before = prev >= 0 && straight(prev) && prev !== end;
        const following = next >= 0 && straight(next) && after !== start;
        // The bend keeps its direction, so it stays tangent to (or at the same corner with) its neighbours.
        if (before || following) temporary.push(keepDirection(round.id, start, end, v[start], v[end]));
        if (before && following) {
          // Edges on both sides: both stay on their lines with their far vertices in place (a fillet with a new radius).
          // As for loose lines, a radius whose arc would run past an edge's far vertex does not fit.
          const corner = crossing(v[prev], v[start], v[end], v[after]);
          const b = v[start].bulge ?? 0;
          const chord = Math.hypot(v[end].x - v[start].x, v[end].y - v[start].y);
          const r0 = Math.abs(b) > BULGE_EPS ? (chord * (1 + b * b)) / (4 * Math.abs(b)) : 0;
          if (corner && r0 > 0 && target !== undefined) {
            const k = (c.kind === 'diameter' ? target / 2 : target) / r0;
            if (pastFarEnd(corner, v[start], v[prev], k) || pastFarEnd(corner, v[end], v[after], k)) tooBig = true;
          }
          temporary.push(keepDirection(round.id, prev, start, v[prev], v[start]));
          temporary.push(keepDirection(round.id, next, after, v[next], v[after]));
          points.push({ entityId: round.id, index: prev }, { entityId: round.id, index: after });
          freeLengths.push(`${round.id}:${prev}`, `${round.id}:${next}`);
        } else if (before || following) {
          // An edge on one side only: that edge and the shared vertex stay, the free end of the bend moves.
          points.push({ entityId: round.id, index: before ? start : end }, { entityId: round.id, index: before ? prev : after });
        }
      }
    }
    if (points.length) anchors = { entityIds: [], points, freeLengths };
    for (const key of freeLengths) ownEdges.add(key);
  }
  return { joins, temporary, scope: new Set([...c.entityIds, ...ids]), anchors, seed, ...(tooBig ? { tooBig } : {}), ownEdges,
    ...(keepDirections.length ? { keepDirections } : {}) };
}

/**
 * Corner & shape-direction plan for a set of dimensional rules driven together (for example, changing a variable that
 * drives both a rectangle's width and a hole's centering formula, or two rectangles sharing a parameter).
 * Keeps every straight edge's direction (so a rectangle stays rectangular — including rotated or moved ones — and a
 * user-skewed polygon keeps its slant) and keeps un-driven bulged fillet arcs at their radius and tangent angle.
 */
export function planCornerSolveForRules(doc: CadDocument, rules: readonly ParametricConstraint[]): CornerSolvePlan {
  if (rules.length === 1) return planCornerSolve(doc, rules[0]);
  const seedIds = rules.flatMap((r) => r.entityIds);
  const { ids, joints } = cornerNetwork(doc, seedIds);
  const joins = jointRules(doc, joints);
  const temporary: ParametricConstraint[] = [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const fixed = fixedIds(doc);
  const ownEdges = new Set<string>();
  const keepDirections: string[] = [];
  const freeLengths: string[] = [];

  const turningEdges = new Set<string>();
  const drivenArcSegments = new Set<string>();
  let hasLinear = false;
  let hasAngle = false;

  for (const r of rules) {
    if (r.kind === 'distance' || r.kind === 'horizontalDist' || r.kind === 'verticalDist') {
      hasLinear = true;
      if (r.entityIds.length === 1) {
        const measured = byId.get(r.entityIds[0]);
        if (measured?.type === 'line') ownEdges.add(measured.id);
        else if (measured?.type === 'polyline') {
          const k = polylineSegmentStart(measured, r.pointIndices?.[0], r.pointIndices?.[1]);
          if (k >= 0) ownEdges.add(`${measured.id}:${k}`);
        }
      }
    } else if (r.kind === 'angle') {
      hasAngle = true;
      r.entityIds.forEach((id, k) => {
        const e = byId.get(id);
        if (e?.type === 'line') turningEdges.add(id);
        else if (e?.type === 'polyline') {
          const s = polylineSegmentStart(e, r.pointIndices?.[k]);
          if (s >= 0) turningEdges.add(`${id}:${s}`);
        }
      });
    } else if (r.kind === 'radius' || r.kind === 'diameter') {
      const round = byId.get(r.entityIds[0]);
      if (round?.type === 'polyline' && !fixed.has(round.id)) {
        const start = polylineSegmentStart(round, r.pointIndices?.[0], r.pointIndices?.[1]);
        if (start >= 0) {
          drivenArcSegments.add(`${round.id}:${start}`);
          const n = round.vertices.length;
          const end = polylineSegmentEnd(round, start);
          const straight = (k: number) => k >= 0 && k < (round.closed ? n : n - 1) && Math.abs(round.vertices[k].bulge ?? 0) <= BULGE_EPS;
          const prev = start > 0 ? start - 1 : round.closed ? n - 1 : -1;
          const next = end >= 0 && (end < n - 1 || round.closed) ? end : -1;
          const after = next >= 0 ? polylineSegmentEnd(round, next) : -1;
          if (prev >= 0 && straight(prev) && prev !== end) freeLengths.push(`${round.id}:${prev}`);
          if (next >= 0 && straight(next) && after !== start) freeLengths.push(`${round.id}:${next}`);
        }
      }
    }
  }

  const scope = new Set([...seedIds, ...ids]);
  if (hasLinear) {
    for (const id of scope) {
      const e = byId.get(id);
      if (!e || fixed.has(id)) continue;
      for (const [key, i, j, p, q] of straightEdges(e)) {
        if (turningEdges.has(key)) continue;
        if (Math.hypot(q.x - p.x, q.y - p.y) <= 1e-9) continue;
        if (hasAngle) keepDirections.push(key);
        else if (!hasExplicitDirectionRule(doc, id, i, j)) temporary.push(keepDirection(id, i, j, p, q));
      }
      for (const [key, i, j, p, q, chord] of bulgedSegments(e)) {
        if (turningEdges.has(key)) continue;
        temporary.push(keepDirection(id, i, j, p, q));
        if (!drivenArcSegments.has(key)) temporary.push(keepChordLength(id, i, j, chord));
      }
    }
  } else if (hasAngle) {
    for (const id of scope) {
      const e = byId.get(id);
      if (!e || fixed.has(id)) continue;
      for (const [key] of straightEdges(e)) if (!turningEdges.has(key)) keepDirections.push(key);
    }
  }

  for (const key of freeLengths) ownEdges.add(key);
  return {
    joins,
    temporary,
    scope,
    ...(freeLengths.length ? { anchors: { entityIds: [], points: [], freeLengths } } : {}),
    ownEdges,
    ...(keepDirections.length ? { keepDirections } : {}),
  };
}

/**
 * Every end that met another object's end in `before` still meets it in `after` (only objects that changed are
 * checked). A polyline's own vertices always stay joined.
 */
export function cornersHold(before: CadDocument, after: CadDocument): boolean {
  const afterById = new Map(after.entities.map((e) => [e.id, e]));
  const changed = before.entities.filter((e) => joinable(e) && afterById.get(e.id) !== e);
  if (!changed.length) return true;
  const grid = new EndGrid(before);
  const endAfter = (id: string, index: number): Point2D | undefined => {
    const e = afterById.get(id);
    return e ? endsOf(e).find((x) => x.index === index)?.p : undefined;
  };
  for (const e of changed) {
    if (!isEntityVisible(e, before)) continue;
    for (const end of endsOf(e)) {
      for (const other of grid.near(end)) {
        const p = endAfter(end.id, end.index);
        const q = endAfter(other.id, other.index);
        if (!p || !q || !meets(p, q, JOINT_TOL * 10)) return false;
      }
    }
  }
  return true;
}
