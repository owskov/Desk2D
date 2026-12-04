import type {
  ArcEntity, CadDocument, CadEntity, CircleEntity, GeometricConstraintKind, ParametricConstraint,
} from '../core/types';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { createId, mirrorEntity, rotateEntity, translateEntity } from '../core/entityOps';
import {
  add, angleOf, arcEndpoints, closestPointOnSegment, DEG2RAD, dist, dot, isAngleOnArc, len,
  midpoint, normalizeAngleSigned, polarPoint, pt, RAD2DEG, scale, sub, type Point2D,
} from '../geom/index';
import { evalParamExpr, resolveParameters } from './expressions';
import { syncAssociativeDimensions, syncAssociativeHatches } from './associative';

export interface SolveResult {
  doc: CadDocument;
  converged: boolean;
  iterations: number;
  maxError: number;
  satisfiedCount: number;
  totalCount: number;
}

type Round = CircleEntity | ArcEntity;
const round = (e: CadEntity): e is Round => e.type === 'circle' || e.type === 'arc';
const unit = (v: Point2D) => len(v) ? scale(v, 1 / len(v)) : pt(1, 0);
const origin = pt(0, 0);
const direction = (angle: number) => pt(Math.cos(angle), Math.sin(angle));
const parallelTurn = (angle: number) => 0.5 * Math.atan2(Math.sin(2 * angle), Math.cos(2 * angle));

// A polyline index addresses a vertex. On arcs 0/1/2 address start/end/center.
// Spline endpoint indices follow the same 0=start, 1=end convention as lines.
function point(e: CadEntity, index: number): Point2D | undefined {
  switch (e.type) {
    case 'line': return [e.p1, e.p2][index];
    case 'polyline': return e.vertices[index];
    case 'spline': return [e.points[0], e.points.at(-1)][index];
    case 'circle':
    case 'ellipse': return index === 2 ? e.center : undefined;
    case 'arc':
      if (index === 2) return e.center;
      return [arcEndpoints(e).start, arcEndpoints(e).end][index];
    case 'point': return index === 0 ? e.position : undefined;
  }
}

function indices(e: CadEntity, includeCenter = true): number[] {
  switch (e.type) {
    case 'circle':
    case 'ellipse': return includeCenter ? [2] : [];
    case 'arc': return includeCenter ? [0, 1, 2] : [0, 1];
    case 'polyline': return e.vertices.map((_, i) => i);
    case 'line': case 'spline': return [0, 1];
    case 'point': return [0];
    default: return [];
  }
}

function withPoint(e: CadEntity, index: number, p: Point2D): CadEntity {
  switch (e.type) {
    case 'line': return index === 0 ? { ...e, p1: p } : { ...e, p2: p };
    case 'polyline': return { ...e, vertices: e.vertices.map((v, i) => i === index ? { ...v, ...p } : v) };
    case 'spline': return { ...e, points: e.points.map((v, i) => i === (index === 0 ? 0 : e.points.length - 1) ? p : v) };
    case 'point': return { ...e, position: p };
    case 'circle':
    case 'ellipse': return { ...e, center: p };
    case 'arc': {
      if (index === 2) return { ...e, center: p };
      // Translate the whole arc when attaching an endpoint so its radius and sweep survive.
      const delta = sub(p, point(e, index)!);
      return { ...e, center: add(e.center, delta) };
    }
    default: return e;
  }
}

interface Edge { i: number; j: number; p: Point2D; q: Point2D; angle: number; length: number }
function edge(e: CadEntity, start = 0, end?: number): Edge | undefined {
  if (e.type !== 'line' && e.type !== 'polyline') return;
  const i = e.type === 'line' ? 0 : start;
  let j = end ?? i + 1;
  if (e.type === 'polyline' && e.closed && j === e.vertices.length) j = 0;
  const p = point(e, i), q = point(e, j);
  if (p && q && i !== j) return { i, j, p, q, angle: angleOf(sub(q, p)), length: dist(p, q) };
}

function withEdge(e: CadEntity, s: Edge, p: Point2D, q: Point2D) {
  return withPoint(withPoint(e, s.i, p), s.j, q);
}

type Centered = CircleEntity | ArcEntity | Extract<CadEntity, { type: 'ellipse' }>;
const centered = (e: CadEntity): e is Centered => e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse';

function centroid(e: CadEntity): Point2D | undefined {
  if (centered(e)) return e.center;
  const pts = indices(e).map(i => point(e, i)).filter((p): p is Point2D => !!p);
  if (pts.length) return scale(pts.reduce(add, origin), 1 / pts.length);
}

function closestIndices(a: CadEntity, b: CadEntity, selected: number[], centers: boolean) {
  let best = Infinity;
  let pair = selected;
  for (const i of selected[0] === undefined ? indices(a, centers) : [selected[0]]) {
    for (const j of selected[1] === undefined ? indices(b, centers) : [selected[1]]) {
      const p = point(a, i), q = point(b, j);
      if (!p || !q || (a.id === b.id && i === j)) continue;
      const error = dist(p, q);
      if (error < best) { best = error; pair = [i, j]; }
    }
  }
  return pair;
}

type Put = (e: CadEntity) => void;
type Rule = (put: Put, balanced: boolean) => number;
const invalid: Rule = () => Infinity;
const measure: Put = () => {};

function tangentAngle(e: CadEntity, index: number): number | undefined {
  if (e.type === 'arc' && (index === 0 || index === 1) && e.radius > 0) {
    const sweep = e.clockwise ? -1 : 1;
    return index === 0 ? e.startAngle + sweep * Math.PI / 2 : e.endAngle - sweep * Math.PI / 2;
  }
  const p = point(e, index);
  let neighbor: Point2D | undefined;
  switch (e.type) {
    case 'line': neighbor = point(e, 1 - index); break;
    case 'spline': neighbor = e.points[index === 0 ? 1 : e.points.length - 2]; break;
    case 'polyline': neighbor = e.vertices[index + 1] ?? e.vertices[index - 1]; break;
  }
  if (p && neighbor && dist(p, neighbor) > 0) return angleOf(sub(neighbor, p));
}

function angleToArc(e: Round, radial: number) {
  if (e.type === 'circle' || isAngleOnArc(radial, e.startAngle, e.endAngle, e.clockwise, 1e-12)) return 0;
  const a = normalizeAngleSigned(radial - e.startAngle);
  const b = normalizeAngleSigned(radial - e.endAngle);
  return Math.abs(a) < Math.abs(b) ? a : b;
}

// Tangency uses finite segments and the actual arc sweep. The shorter translation
// selects the external/internal branch, preserving an existing tangency of either kind.
function tangent(a: CadEntity, b: CadEntity, ia: number, ib: number, put: Put): number {
  if (round(a) && round(b)) {
    if (!(a.radius > 0 && b.radius > 0)) return Infinity;
    const angle = angleOf(sub(b.center, a.center));
    let error = Infinity;
    let destination = b.center, rotation = 0;
    for (const sign of [1, -1]) {
      const signedDistance = a.radius + sign * b.radius;
      if (signedDistance === 0) continue;
      const radial = angle + (signedDistance < 0 ? Math.PI : 0);
      const contact = radial - angleToArc(a, radial);
      const goal = polarPoint(a.center, signedDistance, contact);
      const turn = angleToArc(b, contact + (sign > 0 ? Math.PI : 0));
      const cost = dist(goal, b.center) + Math.abs(turn) * b.radius;
      if (cost < error) { error = cost; destination = goal; rotation = turn; }
    }
    if (put !== measure && Number.isFinite(error)) {
      const rotated = rotation ? rotateEntity(b, b.center, rotation) : b;
      put({ ...rotated, center: destination });
    }
    return error;
  }
  const curve = round(a) ? a : round(b) ? b : undefined;
  const segment = round(a) ? b : a;
  const s = edge(segment, round(a) ? ib : ia);
  if (!curve || !s?.length || curve.radius <= 0) return Infinity;
  const foot = closestPointOnSegment(curve.center, s.p, s.q);
  let best = Infinity;
  let apply = () => {};
  for (const side of [-1, 1]) {
    const radial = s.angle + side * Math.PI / 2;
    const turn = angleToArc(curve, radial);
    if (curve.id === b.id) {
      const center = polarPoint(foot.point, -curve.radius, radial);
      const cost = dist(curve.center, center) + Math.abs(turn) * curve.radius;
      if (cost < best) {
        best = cost;
        apply = () => put({ ...rotateEntity(curve, curve.center, turn), center });
      }
    } else {
      const contact = polarPoint(curve.center, curve.radius, radial - turn);
      const dir = direction(s.angle - turn);
      const p = add(contact, scale(dir, -foot.t * s.length));
      const q = add(p, scale(dir, s.length));
      const cost = Math.max(dist(s.p, p), dist(s.q, q));
      if (cost < best) { best = cost; apply = () => put(withEdge(segment, s, p, q)); }
    }
  }
  if (put !== measure) apply();
  return best;
}

function symmetry(a: CadEntity, b: CadEntity, axis: Edge, put: Put): number {
  if (a.type !== b.type || !axis.length) return Infinity;
  const mirrored = mirrorEntity(a, axis.p, axis.q);
  let error = 0;
  const compare = (p: Point2D, q: Point2D) => { error = Math.max(error, dist(p, q)); };
  switch (b.type) {
    case 'line':
      if (mirrored.type !== 'line') return Infinity;
      compare(mirrored.p1, b.p1); compare(mirrored.p2, b.p2);
      if (put !== measure) put({ ...b, p1: mirrored.p1, p2: mirrored.p2 });
      break;
    case 'point':
      if (mirrored.type !== 'point') return Infinity;
      compare(mirrored.position, b.position);
      if (put !== measure) put({ ...b, position: mirrored.position });
      break;
    case 'polyline': case 'spline': {
      const src = mirrored.type === 'polyline' ? mirrored.vertices : mirrored.type === 'spline' ? mirrored.points : [];
      const dst = b.type === 'polyline' ? b.vertices : b.points;
      if (src.length !== dst.length || !src.length) return Infinity;
      src.forEach((p, i) => compare(p, dst[i]));
      if (b.type === 'polyline' && mirrored.type === 'polyline') {
        b.vertices.forEach((v, i) => { error = Math.max(error, Math.abs((v.bulge ?? 0) - (mirrored.vertices[i].bulge ?? 0))); });
        if (put !== measure) put({ ...b, vertices: mirrored.vertices, closed: mirrored.closed });
      } else if (b.type === 'spline' && mirrored.type === 'spline' && put !== measure) put({ ...b, points: src });
      break;
    }
    case 'arc': case 'circle':
      if (!round(mirrored)) return Infinity;
      compare(mirrored.center, b.center);
      error = Math.max(error, Math.abs(b.radius - mirrored.radius));
      if (b.type === 'arc' && mirrored.type === 'arc') {
        compare(arcEndpoints(b).start, arcEndpoints(mirrored).start);
        compare(arcEndpoints(b).end, arcEndpoints(mirrored).end);
        if (!!b.clockwise !== !!mirrored.clockwise) error = Math.max(error, b.radius);
        if (put !== measure) put({ ...b, center: mirrored.center, radius: mirrored.radius,
          startAngle: mirrored.startAngle, endAngle: mirrored.endAngle, clockwise: mirrored.clockwise });
      } else if (put !== measure) put({ ...b, center: mirrored.center, radius: mirrored.radius });
      break;
    default: return Infinity;
  }
  return error;
}

function compile(c: ParametricConstraint, entities: Map<string, CadEntity>, fixed: Set<string>,
  values: Record<string, number>): Rule {
  const ids = c.entityIds;
  if (!ids.length || ids.some(id => !entities.has(id))) return invalid;
  const first = entities.get(ids[0])!;
  const second = entities.get(ids[1]);
  if (c.kind === 'fix') return () => 0;
  let selected = c.pointIndices ?? [];
  if (second && (c.kind === 'coincident' || c.kind === 'smooth')) {
    selected = closestIndices(first, second, selected, c.kind === 'coincident');
  }
  const target = c.expression?.trim() ? evalParamExpr(c.expression, values)
    : c.parameterName && Object.hasOwn(values, c.parameterName) ? values[c.parameterName] : c.targetValue;
  if (c.category === 'dimensional' && (target == null || !Number.isFinite(target))) return invalid;
  const n = target ?? 0;
  let inferredAxis: Edge | undefined;
  if (c.kind === 'symmetric' && second && !ids[2]) {
    const p = centroid(first), q = centroid(second);
    if (p && q) {
      const center = midpoint(p, q);
      const dir = Math.abs(p.x - q.x) >= Math.abs(p.y - q.y) ? pt(0, 1) : pt(1, 0);
      inferredAxis = { i: 0, j: 1, p: center, q: add(center, dir), angle: angleOf(dir), length: 1 };
    }
  }
  return (write, balanced) => {
    const reverse = !!second && fixed.has(second.id) && !fixed.has(first.id);
    const a = entities.get(reverse ? ids[1] : ids[0])!;
    const b = entities.get(reverse ? ids[0] : ids[1]);
    const ia = selected[reverse ? 1 : 0], ib = selected[reverse ? 0 : 1];
    const lockA = fixed.has(a.id);
    const put = fixed.has((b ?? a).id) ? measure : write;
    const s = edge(a, ia, b ? undefined : ib);
    const t = b && edge(b, ib);

    // On the first pass use the first entity as the reference. In a coupled
    // sketch distribute corrections across free endpoints to close constraint loops.
    const share = balanced && !lockA ? 0.5 : 0;
    function adjustPoints(i: number, j: number, delta: Point2D) {
      const dest = b ?? a;
      const p = point(a, i)!, q = point(dest, j)!;
      if (put === measure) return;
      if (a.id === dest.id && a.type === 'arc' && dist(p, q) > 0) {
        const chord = sub(q, p);
        const goal = add(chord, delta);
        const factor = len(goal) / len(chord);
        const turn = angleOf(goal) - angleOf(chord);
        const anchor = sub(p, scale(delta, share));
        const center = polarPoint(anchor, dist(a.center, p) * factor, angleOf(sub(a.center, p)) + turn);
        put({ ...a, center, radius: a.radius * factor, startAngle: a.startAngle + turn, endAngle: a.endAngle + turn });
        return;
      }
      const moved = withPoint(a, i, sub(p, scale(delta, share)));
      if (dest.id === a.id) put(withPoint(moved, j, add(q, scale(delta, 1 - share))));
      else {
        if (share) put(moved);
        put(withPoint(dest, j, add(q, scale(delta, 1 - share))));
      }
    }
    function orient(entity: CadEntity, seg: Edge, angle: number, length = seg.length) {
      const v = scale(direction(angle), length);
      const p = balanced ? sub(midpoint(seg.p, seg.q), scale(v, 0.5)) : seg.p;
      put(withEdge(entity, seg, p, add(p, v)));
    }
    switch (c.kind) {
      case 'horizontal': case 'vertical':
      case 'horizontalDist': case 'verticalDist': case 'distance': case 'coincident': {
        const i = b ? ia ?? (centered(a) ? 2 : 0) : s?.i ?? ia ?? 0;
        const j = b ? ib ?? (centered(b) ? 2 : 0) : s?.j ?? ib ?? 1;
        const p = point(a, i), q = point(b ?? a, j);
        if (!p || !q || ((b ?? a).id === a.id && i === j)) return Infinity;
        const v = sub(q, p);
        let goal: Point2D;
        switch (c.kind) {
          case 'horizontal': goal = pt(v.x, 0); break;
          case 'vertical': goal = pt(0, v.y); break;
          case 'coincident': goal = origin; break;
          case 'horizontalDist': case 'verticalDist': {
            const k = c.kind === 'horizontalDist' ? 'x' : 'y';
            // A positive offset preserves ordering. Negative offsets explicitly
            // request a signed separation in the caller's entity order.
            goal = { ...v, [k]: n < 0 ? (reverse ? -n : n) : (Math.sign(v[k]) || 1) * n };
            break;
          }
          case 'distance':
            if (n < 0) return Infinity;
            goal = scale(unit(v), n);
        }
        const correction = sub(goal, v);
        adjustPoints(i, j, correction);
        return len(correction);
      }
      case 'radius': case 'diameter': {
        if (!round(a) || n < 0) return Infinity;
        const factor = c.kind === 'diameter' ? 2 : 1;
        if (put !== measure && !lockA) put({ ...a, radius: n / factor });
        return Math.abs(a.radius * factor - n);
      }
      case 'concentric': {
        if (!b || !centered(a) || !centered(b)) return Infinity;
        const delta = sub(a.center, b.center);
        if (put !== measure) {
          if (share) put({ ...a, center: sub(a.center, scale(delta, share)) });
          put({ ...b, center: add(b.center, scale(delta, 1 - share)) });
        }
        return len(delta);
      }
      case 'equal': {
        if (!b) return Infinity;
        if (round(a) && round(b)) {
          const delta = a.radius - b.radius;
          if (put !== measure) {
            if (share) put({ ...a, radius: a.radius - share * delta });
            put({ ...b, radius: b.radius + (1 - share) * delta });
          }
          return Math.abs(delta);
        }
        if (!s || !t) return Infinity;
        const delta = s.length - t.length;
        if (put !== measure) {
          if (share) orient(a, s, s.angle, s.length - share * delta);
          orient(b, t, t.angle, t.length + (1 - share) * delta);
        }
        return Math.abs(delta);
      }
      case 'parallel': case 'perpendicular': case 'angle': {
        if (!s?.length || (b && !t?.length) || (!b && c.kind !== 'angle')) return Infinity;
        const base = b ? s.angle : 0;
        const follower = t ?? s;
        const offset = c.kind === 'angle' ? n * DEG2RAD * (reverse ? -1 : 1) :
          c.kind === 'perpendicular' ? Math.PI / 2 : 0;
        const difference = base + offset - follower.angle;
        const turn = c.kind === 'angle' ? normalizeAngleSigned(difference) : parallelTurn(difference);
        if (put !== measure) {
          const part = b ? share * turn : 0;
          if (part) orient(a, s, s.angle - part);
          orient(b ?? a, follower, follower.angle + turn - part);
        }
        return Math.abs(turn) * RAD2DEG;
      }
      case 'collinear': {
        if (!s?.length || !b || !t) return Infinity;
        const dir = direction(s.angle);
        const project = (p: Point2D) => add(s.p, scale(dir, dot(sub(p, s.p), dir)));
        const p = project(t.p), q = project(t.q);
        const error = Math.max(dist(t.p, p), dist(t.q, q));
        if (put !== measure) {
          // A perpendicular projection would collapse the target to a point.
          put(withEdge(b, t, p, dist(p, q) < 1e-12 * t.length ? add(p, scale(dir, t.length)) : q));
        }
        return error;
      }
      case 'tangent': return b ? tangent(a, b, ia, ib, put) : Infinity;
      case 'symmetric': {
        const axisEntity = entities.get(ids[2]);
        const axis = axisEntity ? edge(axisEntity) : inferredAxis;
        if (!b || !axis?.length) return Infinity;
        return symmetry(a, b, axis, put);
      }
      case 'smooth': {
        if (!b) return Infinity;
        const p = point(a, ia), q = point(b, ib);
        const alpha = tangentAngle(a, ia), beta = tangentAngle(b, ib);
        if (!p || !q || alpha == null || beta == null) return Infinity;
        // The rays from the common endpoint into the two curves must point in
        // opposite directions. Parallel rays on the same side form a cusp.
        const turn = normalizeAngleSigned(alpha + Math.PI - beta);
        const delta = sub(p, q);
        if (put !== measure) put(translateEntity(rotateEntity(b, q, turn), delta.x, delta.y));
        return Math.max(len(delta), Math.abs(turn) * RAD2DEG);
      }
    }
    return Infinity;
  };
}

/** Project in Gauss-Seidel order. The reported residuals are always measured
 * on the returned geometry (drawing units for lengths and degrees for angles). */
export function solveConstraints(doc: CadDocument, maxIter = 160, tol = 1e-6): SolveResult {
  const { resolved, values } = resolveParameters(doc.parameters ?? []);
  const constraints = doc.constraints ?? [];
  const fixed = new Set(constraints.filter(c => c.kind === 'fix').flatMap(c => c.entityIds));
  for (const e of doc.entities) {
    if (isEntityLocked(e, doc)) fixed.add(e.id);
  }
  const entities = new Map(doc.entities.map(e => [e.id, e]));
  const rules = constraints.map(c => compile(c, entities, fixed, values));
  const tolerance = Number.isFinite(tol) ? Math.max(0, tol) : 1e-6;
  const limit = Number.isFinite(maxIter) ? Math.max(0, Math.floor(maxIter)) : 160;
  const residual = (r: Rule) => {
    const error = r(measure, false);
    return Number.isFinite(error) ? error : Infinity;
  };
  let canAdvance = false;
  const put: Put = e => { entities.set(e.id, e); canAdvance = true; };
  let iterations = 0, satisfiedCount = 0, maxError = 0;
  for (;;) {
    satisfiedCount = 0; maxError = 0;
    for (const rule of rules) {
      const error = residual(rule);
      if (error <= tolerance) satisfiedCount++;
      maxError = Math.max(maxError, error);
    }
    if (satisfiedCount === rules.length || iterations === limit) break;
    canAdvance = false;
    for (const rule of rules) {
      const error = residual(rule);
      if (error > tolerance && Number.isFinite(error)) {
        rule(put, iterations > 0);
      }
    }
    if (!canAdvance) break;
    iterations++;
  }
  const updated = { ...doc, entities: doc.entities.map(e => entities.get(e.id)!), parameters: resolved };
  return { doc: syncAssociativeDimensions(syncAssociativeHatches(updated)), iterations, maxError,
    converged: satisfiedCount === rules.length, satisfiedCount, totalCount: rules.length };
}

/** Return newly inferred constraints for the selected entities. Re-running on
 * a document that already contains the suggestions is idempotent. */
export function autoConstrainEntities(doc: CadDocument, entityIds: readonly string[], tol = 1e-5): ParametricConstraint[] {
  const requested = new Set(entityIds);
  const entities = doc.entities.filter(e => requested.has(e.id) && isEntityVisible(e, doc) && !isEntityLocked(e, doc));
  const lookup = new Map(entities.map(e => [e.id, e]));
  const result: ParametricConstraint[] = [];
  function key(c: Pick<ParametricConstraint, 'kind' | 'entityIds' | 'pointIndices'>) {
    if (c.entityIds.length === 1) {
      return JSON.stringify([c.kind, c.entityIds, lookup.get(c.entityIds[0])?.type === 'line' ? [] : c.pointIndices ?? []]);
    }
    const references = c.entityIds.map((id, k) => {
      const isEdge = ['parallel', 'perpendicular', 'equal'].includes(c.kind);
      const i = isEdge && lookup.get(id)?.type !== 'polyline' ? null : c.pointIndices?.[k] ?? null;
      return JSON.stringify([id, i]);
    }).sort();
    return JSON.stringify([c.kind, references]);
  }
  const seen = new Set(doc.constraints?.map(key));
  function suggest(kind: GeometricConstraintKind, ids: string[], pointIndices?: number[]) {
    const spec = { category: 'geometric' as const, kind, entityIds: ids, ...(pointIndices && { pointIndices }) };
    const k = key(spec);
    if (seen.has(k)) return;
    seen.add(k);
    result.push({ id: createId('constraint'), ...spec });
  }
  const features = entities.map(e => {
    const pts = indices(e).map(i => ({ i, p: point(e, i) })).filter((f): f is { i: number; p: Point2D } => !!f.p);
    const edges: Edge[] = [];
    const count = e.type === 'polyline' ? e.vertices.length - (e.closed ? 0 : 1) : 1;
    for (let i = 0; i < count; i++) {
      const seg = edge(e, i);
      if (!seg || seg.length <= tol || (e.type === 'polyline' && e.vertices[i].bulge)) continue;
      edges.push(seg);
      const endpoints = e.type === 'polyline' ? [seg.i, seg.j] : undefined;
      if (Math.abs(seg.p.y - seg.q.y) <= tol) suggest('horizontal', [e.id], endpoints);
      if (Math.abs(seg.p.x - seg.q.x) <= tol) suggest('vertical', [e.id], endpoints);
    }
    return { e, pts, edges };
  });
  for (let i = 0; i < features.length; i++) {
    const a = features[i];
    for (const b of features.slice(i + 1)) {
      const ids = [a.e.id, b.e.id];
      const circles = round(a.e) && round(b.e);
      if (round(a.e) && round(b.e)) {
        if (dist(a.e.center, b.e.center) <= tol) suggest('concentric', ids);
        if (Math.abs(a.e.radius - b.e.radius) <= tol) suggest('equal', ids);
      }
      for (const p of a.pts) for (const q of b.pts) {
        if (circles && p.i === 2 && q.i === 2) continue;
        if (dist(p.p, q.p) <= tol) suggest('coincident', ids, [p.i, q.i]);
      }
      for (const s of a.edges) for (const t of b.edges) {
        const segments = a.e.type === 'polyline' || b.e.type === 'polyline' ? [s.i, t.i] : undefined;
        const turn = s.angle - t.angle;
        if (Math.abs(Math.sin(turn)) <= tol) suggest('parallel', ids, segments);
        if (Math.abs(Math.cos(turn)) <= tol) suggest('perpendicular', ids, segments);
        if (Math.abs(s.length - t.length) <= tol) suggest('equal', ids, segments);
      }
    }
  }
  return result;
}

export function deleteConstraintsForEntities(doc: CadDocument, entityIds?: readonly string[]): CadDocument {
  const selected = new Set(entityIds);
  const previous = doc.constraints ?? [];
  const constraints = entityIds ? previous.filter(c => !c.entityIds.some(id => selected.has(id))) : [];
  return constraints.length === previous.length ? doc : { ...doc, constraints };
}
