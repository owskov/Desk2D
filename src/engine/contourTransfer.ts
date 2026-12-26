import { joinedEntityStyle, type CadDocument, type CadEntity, type DimensionAssocRef, type ParametricConstraint, type PolylineEntity } from '@core/index';
import { dist, dot, sub, type Point2D } from '@geom/index';
import { isPointFix, resolveCoincidentPointIndices, resolveSingleConstraintPointPair } from '@parametric/index';

/** The ordered edges before the edit and the corresponding segments of its result.
 * A span covers one source object. Its first/count address the old chain in walk
 * order. wallStarts[i] is the start vertex of the surviving part of old edge i.
 * New segments between walls belong to the following source. */
export interface ContourReplacement {
  outline: PolylineEntity;
  sourceVertices: readonly Point2D[];
  spans: readonly { id: string; first: number; count: number; forward: boolean }[];
  wallStarts: readonly number[];
}

type Wall = { start: number; end: number; a: Point2D; b: Point2D };
interface Mapping {
  source: CadEntity;
  target: PolylineEntity;
  walls: Wall[];
  forward: boolean;
}

// One object has one group, one link and one cut list entry. Preserve distinct
// owners in separate pieces whose endpoints still meet.
function mapPieces({ outline: result, sourceVertices, spans, wallStarts }: ContourReplacement,
  byId: ReadonlyMap<string, CadEntity>, mappings: Map<string, Mapping>) {
  const pieces = spans.map(s => byId.get(s.id)!);
  const split = pieces.some(e => e.groupId !== pieces[0].groupId) ||
    new Set(pieces.map(e => e.url).filter(Boolean)).size > 1 ||
    new Set(pieces.filter(e => e.cutListMeta).map(e => JSON.stringify(e.cutListMeta))).size > 1;
  const vertices = result.vertices;
  const n = vertices.length;
  const m = sourceVertices.length;
  const entrance = (i: number) => i === 0 && !result.closed ? 0 : (wallStarts[(i + m - 1) % m] + 1) % n;
  const template = pieces[0];
  const target = { ...result, ...joinedEntityStyle(template),
    url: pieces.find(e => e.url)?.url, cutListMeta: pieces.find(e => e.cutListMeta)?.cutListMeta };

  for (const { id, first, count, forward } of spans) {
    const source = byId.get(id)!;
    const from = split ? entrance(first) : 0;
    const to = entrance(first + count);
    const part = split ? { ...result, ...joinedEntityStyle(source), id, closed: false, cutListMeta: source.cutListMeta,
      vertices: [...(from < to ? vertices.slice(from, to) : vertices.slice(from).concat(vertices.slice(0, to))),
        { x: vertices[to].x, y: vertices[to].y }] } : target;
    const walls: Wall[] = [];
    for (let k = first; k < first + count; k++) {
      const start = (wallStarts[k] + n - from) % n;
      walls.push({ start, end: (start + 1) % part.vertices.length, a: sourceVertices[k], b: sourceVertices[(k + 1) % m] });
    }
    mappings.set(id, { source, target: part, walls: forward ? walls : walls.reverse(), forward });
  }
  if (pieces.length === 1 || split) return false;
  const style = (e: CadEntity) => JSON.stringify({ ...joinedEntityStyle(e), url: undefined });
  const firstStyle = style(template);
  return pieces.some(e => style(e) !== firstStyle);
}

function endpoint(map: Mapping, index: number) {
  const last = index === map.walls.length;
  const wall = map.walls[last ? index - 1 : index];
  if (!wall) return;
  const start = map.forward !== last;
  return { wall, vertex: start ? wall.start : wall.end, point: start ? wall.a : wall.b };
}

function rebind(ref: DimensionAssocRef, map: Mapping): DimensionAssocRef {
  const entityId = map.target.id;
  const { pointRole: role, vertexIndex: index = 0 } = ref;
  if (role === 'edge' || role === 'center' || role === 'rim' || role === 'start' || role === 'end') {
    // Polyline arc start/end are in CCW order. An ARC may have been drawn clockwise.
    const flip = map.source.type === 'arc' && map.source.clockwise;
    const pointRole = flip && role === 'start' ? 'end' : flip && role === 'end' ? 'start' : role;
    const segment = map.source.type === 'arc' && role === 'end' ? map.walls.length - 1 : index;
    return { ...ref, entityId, pointRole, vertexIndex: map.walls[segment]?.start };
  }
  const ep = endpoint(map, role === 'p2' ? 1 : role === 'p1' ? 0 : index);
  if (!ep) return ref;
  const v = map.target.vertices;
  if (dist(ep.point, v[ep.vertex]) < 1e-8) return { entityId, pointRole: 'vertex', vertexIndex: ep.vertex };
  // The wall was trimmed. Keep its nominal end, not the nearby tangent point.
  const a = v[ep.wall.start], delta = sub(v[ep.wall.end], a);
  const wallFraction = dot(sub(ep.point, a), delta) / dot(delta, delta);
  return { entityId, pointRole: 'vertex', vertexIndex: ep.wall.start, wallFraction };
}

function exactPoint(map: Mapping, i: number) {
  if (map.source.type === 'arc' && i === 2) return;
  const ep = endpoint(map, map.source.type === 'arc' && i === 1 ? map.walls.length : i);
  if (ep && dist(ep.point, map.target.vertices[ep.vertex]) < 1e-7) return ep.vertex;
}

function transfer(c: ParametricConstraint, mappings: Map<string, Mapping>, byId: ReadonlyMap<string, CadEntity>): ParametricConstraint | undefined {
  const maps = c.entityIds.map(id => mappings.get(id));
  if (!maps.some(Boolean)) return c;
  const entityIds = c.entityIds.map((id, i) => maps[i]?.target.id ?? id);
  const map = maps[0];
  let indices = c.pointIndices ?? [];
  if (map && entityIds.length === 1) {
    if (c.kind === 'fix') {
      if (!isPointFix(c)) {
        if (map.source.type === 'polyline' && map.source.closed) return;
        // A whole fixed wall pins its surviving ends, not every wall of the part.
        const pointIndices = [...new Set(map.walls.flatMap(w => [w.start, w.end]))];
        return { ...c, entityIds, pointIndices, anchorPoints: pointIndices.map(i => {
          const { x, y } = map.target.vertices[i];
          return { x, y };
        }) };
      }
    } else if (c.kind === 'radius' || c.kind === 'diameter') {
      const w = map.walls[indices[0] ?? 0];
      if (!w || !map.target.vertices[w.start].bulge) return;
      return { ...c, entityIds, pointIndices: [w.start, w.end] };
    } else if (c.kind === 'angle') {
      const w = map.walls[indices[0] ?? 0];
      if (!w) return;
      return { ...c, entityIds, pointIndices: map.forward ? [w.start, w.end] : [w.end, w.start] };
    } else {
      const pair = resolveSingleConstraintPointPair(map.source, indices[0], indices[1]);
      if (!pair) return;
      indices = pair;
      if (c.kind === 'horizontalDist' || c.kind === 'verticalDist' || c.kind === 'distance') {
        const [p, q] = pair.map(i => endpoint(map, i));
        if (!p || !q || map.source.type === 'arc') return;
        const measure = (a: Point2D, b: Point2D) => c.kind === 'distance' ? dist(a, b)
          : c.kind === 'horizontalDist' ? b.x - a.x : b.y - a.y;
        const v = map.target.vertices;
        if (Math.abs(measure(p.point, q.point) - measure(v[p.vertex], v[q.vertex])) > 1e-7) return;
        return { ...c, entityIds, pointIndices: [p.vertex, q.vertex] };
      }
      if ((c.kind === 'horizontal' || c.kind === 'vertical') && map.source.type === 'line') {
        const w = map.walls[0];
        return { ...c, entityIds, pointIndices: [w.start, w.end] };
      }
    }
    const pointIndices = indices.map(i => exactPoint(map, i));
    if (pointIndices.some(i => i === undefined)) return;
    return { ...c, entityIds, pointIndices: pointIndices as number[] };
  }
  if (entityIds.length !== 2) return;
  if (['parallel', 'perpendicular', 'collinear', 'equal', 'angle'].includes(c.kind)) {
    const pointIndices = maps.map((m, i) => {
      const index = indices[i] ?? 0;
      if (!m) return index;
      const w = m.walls[index];
      if (!w || (c.kind === 'angle' && !m.forward)) return;
      if (c.kind === 'equal' && (m.source.type === 'arc' ||
          Math.abs(dist(w.a, w.b) - dist(m.target.vertices[w.start], m.target.vertices[w.end])) > 1e-7)) return;
      return w.start;
    });
    if (pointIndices.some(i => i === undefined)) return;
    return { ...c, entityIds, pointIndices: pointIndices as number[] };
  }
  if (c.kind === 'coincident') {
    indices = resolveCoincidentPointIndices(byId.get(c.entityIds[0])!, byId.get(c.entityIds[1])!, indices);
  } else if (!['distance', 'horizontalDist', 'verticalDist', 'horizontal', 'vertical'].includes(c.kind)) return;
  const pair = maps.map((m, i) => {
    const source = byId.get(c.entityIds[i]);
    const index = indices[i] ?? (source?.type === 'arc' || source?.type === 'circle' ? 2 : 0);
    return m ? exactPoint(m, index) : index;
  });
  if (pair.some(i => i === undefined) || (entityIds[0] === entityIds[1] && pair[0] === pair[1])) return;
  return { ...c, entityIds, pointIndices: pair as number[] };
}

/** Preview a batch without mutating the document. Report unrepresentable
 * constraints to the caller before it submits the single undoable patch. */
export function prepareContourTransfer(doc: CadDocument, replacements: readonly ContourReplacement[],
  byId: ReadonlyMap<string, CadEntity> = new Map(doc.entities.map(e => [e.id, e]))) {
  const mappings = new Map<string, Mapping>();
  let differentStyles = false;
  for (const replacement of replacements) {
    if (mapPieces(replacement, byId, mappings)) differentStyles = true;
  }
  const joinedIds = new Map<string, string>();
  for (const [id, m] of mappings) if (m.target.id !== id) joinedIds.set(id, m.target.id);
  const lost: ParametricConstraint[] = [];
  const constraints = doc.constraints?.flatMap(c => {
    const moved = transfer(c, mappings, byId);
    if (moved) return [moved];
    lost.push(c);
    return [];
  });
  function update(e: CadEntity): CadEntity {
    if (e.type === 'dimension') {
      let next = e;
      for (const key of ['assocRef1', 'assocRef2', 'assocRef3'] as const) {
        const ref = e[key], map = ref && mappings.get(ref.entityId);
        if (map) next = { ...next, [key]: rebind(ref, map) };
      }
      return next;
    }
    if ((e.type === 'hatch' || e.type === 'gradient') && e.associativeIds?.some(id => id && joinedIds.has(id))) {
      return { ...e, associativeIds: e.associativeIds.map(id => id && (joinedIds.get(id) ?? id)) };
    }
    return e;
  }
  function patch(d: CadDocument): CadDocument {
    const emitted = new Set<string>();
    const entities: CadEntity[] = [];
    for (const e of d.entities) {
      const outline = mappings.get(e.id)?.target;
      if (!outline) entities.push(update(e));
      else if (!emitted.has(outline.id)) {
        emitted.add(outline.id);
        entities.push(outline);
      }
    }
    const layouts = d.layouts.map(l => l.paperEntities ? { ...l, paperEntities: l.paperEntities.map(update) } : l);
    return { ...d, entities, layouts, constraints };
  }
  return { patch, joinedIds, lost, differentStyles };
}
