import { angleBetweenPoints, arcEndpoints, bulgeToArc, closestPointOnArc, closestPointOnSegment, dist, eqPt, pointOnEllipse, type Point2D } from '@geom/index';
import type { ArcEntity, CadDocument, CadEntity, DimensionAssocRef as Ref, DimensionEntity, LineEntity, ParametricConstraint, PolylineEntity } from './types';
import { historyLine } from './historyMessage';
import { extractClosedLoop } from './entityOps';
import { withLostDimensionValue } from './dimensionLostValue';
import { maxFiniteTangentError, remapConstraintsAfterCurveSplitTrim, remapPolylineConstraintsAfterSplitTrim } from './v4ModifyOps';

export function splitWarnings(count: number, detached: number): string[] {
  const warnings = count ? [`removed ${count} invalidated constraint(s)`] : [];
  if (detached) warnings.push(historyLine('The fill keeps its shape and no longer follows the cut boundary.'));
  return warnings;
}

type ResolvePair = (a: CadEntity, b: CadEntity, center: boolean) => [number, number];
const same = (a: Point2D, b: Point2D) => eqPt(a, b, 1e-6);

// Pieces retain the traversal direction. Prefer a surviving anchor. Only a removed
// endpoint follows the cut, and never an arbitrary nearby object in the drawing.
function splitRef(source: CadEntity, pieces: CadEntity[], ref: Ref, point: Point2D): Ref | undefined {
  const role = ref.pointRole;
  const first = pieces[0], last = pieces[pieces.length - 1];
  if (!first) return;
  if (source.type === 'polyline' && ref.vertexIndex !== undefined) {
    const i = ref.vertexIndex, a = source.vertices[i], b = source.vertices[(i + 1) % source.vertices.length];
    if (!a) return;
    if (role === 'vertex') {
      for (const piece of pieces) {
        if (piece.type !== 'polyline') continue;
        const index = piece.vertices.findIndex(v => same(v, a));
        if (index >= 0) return { ...ref, entityId: piece.id, vertexIndex: index };
      }
      if (!source.closed && i === 0) return { ...ref, entityId: first.id, vertexIndex: 0 };
      if (!source.closed && i === source.vertices.length - 1 && last.type === 'polyline') {
        return { ...ref, entityId: last.id, vertexIndex: last.vertices.length - 1 };
      }
      return;
    }
    const original = a.bulge && bulgeToArc(a, b, a.bulge);
    let best: Ref | undefined, min = Infinity;
    for (const piece of pieces) {
      if (piece.type !== 'polyline') continue;
      for (let j = 0; j + 1 < piece.vertices.length; ++j) {
        const u = piece.vertices[j], v = piece.vertices[j + 1];
        const arc = u.bulge && bulgeToArc(u, v, u.bulge);
        let distance: number, angle: number | undefined;
        if (arc && original) {
          if (!same(arc.center, original.center) || Math.abs(arc.radius - original.radius) > 1e-6 ||
              (!same(u, a) && !same(v, b))) continue;
          const hit = closestPointOnArc(point, arc);
          distance = role === 'start' ? dist(point, arc.clockwise ? v : u)
            : role === 'end' ? dist(point, arc.clockwise ? u : v) : hit.dist;
          if (role === 'rim') angle = hit.angle;
        } else if (role === 'edge' && !arc && !original &&
            closestPointOnSegment(u, a, b).dist < 1e-6 && closestPointOnSegment(v, a, b).dist < 1e-6) {
          distance = closestPointOnSegment(point, u, v).dist;
        } else continue;
        if (distance >= min) continue;
        best = { ...ref, entityId: piece.id, vertexIndex: j, ...(angle === undefined ? {} : { angle }) };
        min = distance;
      }
    }
    return best;
  }
  if (source.type === 'spline' && role === 'vertex' && ref.vertexIndex !== undefined) {
    for (const piece of pieces) {
      if (piece.type !== 'spline') continue;
      const index = piece.points.findIndex(v => same(v, point));
      if (index >= 0) return { ...ref, entityId: piece.id, vertexIndex: index };
    }
    if (ref.vertexIndex === 0) return { ...ref, entityId: first.id };
    if (ref.vertexIndex === source.points.length - 1 && last.type === 'spline') {
      return { ...ref, entityId: last.id, vertexIndex: last.points.length - 1 };
    }
    return;
  }
  if (role === 'rim') {
    let best: Ref | undefined, min = Infinity;
    for (const piece of pieces) {
      if (piece.type !== 'arc') continue;
      const hit = closestPointOnArc(point, piece);
      if (hit.dist < min) {
        best = { ...ref, entityId: piece.id, angle: hit.angle };
        min = hit.dist;
      }
    }
    return best;
  }
  if (role === 'edge' && last.type === 'line' && first.type === 'line' &&
      closestPointOnSegment(point, last.p1, last.p2).dist < closestPointOnSegment(point, first.p1, first.p2).dist) {
    return { ...ref, entityId: last.id };
  }
  return { ...ref, entityId: role === 'p2' || role === 'end' ? last.id : first.id };
}

function endpointAt(source: CadEntity, point: Point2D): Ref | undefined {
  const entityId = source.id;
  if (source.type === 'polyline') {
    const vertexIndex = source.vertices.findIndex(v => same(v, point));
    if (vertexIndex >= 0) return { entityId, pointRole: 'vertex', vertexIndex };
  }
  if (source.type === 'line') {
    if (same(source.p1, point)) return { entityId, pointRole: 'p1' };
    if (same(source.p2, point)) return { entityId, pointRole: 'p2' };
  }
  if (source.type === 'arc') {
    const ends = arcEndpoints(source);
    if (same(ends.start, point)) return { entityId, pointRole: 'start' };
    if (same(ends.end, point)) return { entityId, pointRole: 'end' };
  }
  if (source.type === 'ellipse' && source.startAngle !== undefined && source.endAngle !== undefined) {
    if (same(pointOnEllipse(source, source.startAngle), point)) return { entityId, pointRole: 'start' };
    if (same(pointOnEllipse(source, source.endAngle), point)) return { entityId, pointRole: 'end' };
  }
  if ((source.type === 'arc' || source.type === 'circle') && Math.abs(dist(source.center, point) - source.radius) < 1e-6) {
    return { entityId, pointRole: 'rim', angle: angleBetweenPoints(source.center, point) };
  }
}

function transferDimension(dim: DimensionEntity, source: CadEntity, pieces: CadEntity[]): DimensionEntity {
  const owns = (r?: Ref) => r?.entityId === source.id;
  if (!owns(dim.assocRef1) && !owns(dim.assocRef2) && !owns(dim.assocRef3)) return dim;
  const map = (r: Ref | undefined, p: Point2D) => r && owns(r) ? splitRef(source, pieces, r, p) : r;
  const radial = dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged';
  const r2 = !dim.assocRef2 && radial && owns(dim.assocRef1)
    ? splitRef(source, pieces, { ...dim.assocRef1!, pointRole: 'rim' }, dim.p2) : map(dim.assocRef2, dim.p2);
  const r3 = map(dim.assocRef3, dim.p3 ?? dim.p2);
  // A radius and its centre must always follow the SAME piece, even if its sibling has the same centre today.
  const r1 = owns(dim.assocRef1) && dim.assocRef1?.pointRole === 'center' && (owns(dim.assocRef2) || !dim.assocRef2) &&
    (r2?.pointRole === 'rim' || r2?.pointRole === 'start')
    ? { ...r2, pointRole: 'center' as const, angle: undefined } : map(dim.assocRef1, dim.p1);
  if ((owns(dim.assocRef1) && !r1) || (owns(dim.assocRef2) && !r2) || (owns(dim.assocRef3) && !r3)) {
    return withLostDimensionValue({ ...dim, assocRef1: undefined, assocRef2: undefined, assocRef3: undefined });
  }
  return { ...dim, assocRef1: r1, assocRef2: r2, assocRef3: r3 };
}

function remapConstraints(doc: CadDocument, source: CadEntity, pieces: CadEntity[], resolvePairFast?: ResolvePair): CadDocument {
  if (!doc.constraints?.some(c => c.entityIds.includes(source.id))) return doc;
  if (!pieces.length) return { ...doc, constraints: doc.constraints.filter(c => !c.entityIds.includes(source.id)) };
  if (source.type === 'line' || source.type === 'arc') {
    return remapConstraintsAfterCurveSplitTrim(doc, source, pieces as (LineEntity | ArcEntity)[], resolvePairFast);
  }
  if (source.type === 'polyline') {
    return remapPolylineConstraintsAfterSplitTrim(doc, source, pieces as PolylineEntity[], resolvePairFast);
  }
  const survivingEnt = pieces[0];
  if (source.type === 'circle' && survivingEnt.type === 'arc') {
    // Converting circle -> arc under the same ID shifts center point index from 0 to 2, pins unindexed
    // center coincidences explicitly to index 2, drops symmetry, and prunes tangent if contact was trimmed off!
    const nextCons: ParametricConstraint[] = [];
    for (const c of doc.constraints ?? []) {
      if (!c.entityIds.includes(source.id)) {
        nextCons.push(c);
        continue;
      }
      if (c.kind === 'symmetric' && (c.entityIds[0] === source.id || c.entityIds[1] === source.id)) {
        continue;
      }
      if (c.kind === 'tangent' && c.entityIds.length === 2) {
        const slot = c.entityIds[0] === source.id ? 0 : 1;
        const otherEnt = doc.entities.find((e) => e.id === c.entityIds[1 - slot]);
        if (otherEnt) {
          const idx0 = c.pointIndices?.[0] ?? 0;
          const idx1 = c.pointIndices?.[1] ?? 0;
          const beforeErr = maxFiniteTangentError(
            slot === 0 ? source : otherEnt,
            slot === 0 ? otherEnt : source,
            idx0,
            idx1,
          );
          const afterErr = maxFiniteTangentError(
            slot === 0 ? survivingEnt : otherEnt,
            slot === 0 ? otherEnt : survivingEnt,
            idx0,
            idx1,
          );
          if (afterErr > 1e-3 && afterErr > beforeErr + 1e-4) continue;
        }
      }
      if (c.pointIndices && c.pointIndices.length > 0) {
        const remappedPts = c.pointIndices.map((idx, slot) =>
          c.entityIds[slot] === source.id && idx === 0 ? 2 : idx,
        );
        nextCons.push({ ...c, pointIndices: remappedPts });
      } else if (c.kind === 'coincident' && c.entityIds.length === 2) {
        const slot = c.entityIds[0] === source.id ? 0 : 1;
        const otherEnt = doc.entities.find((e) => e.id === c.entityIds[1 - slot]);
        if (otherEnt && resolvePairFast) {
          const [iA, iB] = resolvePairFast(
            slot === 0 ? source : otherEnt,
            slot === 0 ? otherEnt : source,
            true,
          );
          const pinned = slot === 0 ? [2, iB] : [iA, 2];
          nextCons.push({ ...c, pointIndices: pinned });
        } else {
          nextCons.push(c);
        }
      } else {
        nextCons.push(c);
      }
    }
    return { ...doc, constraints: nextCons };
  }
  return doc;
}

/** One source -> ordered survivors. Geometry, annotations and rules are committed in the same undo entry. */
export function prepareSplitTransfer(doc: CadDocument, source: CadEntity, parts: CadEntity[], resolvePair?: ResolvePair) {
  const pieces = parts.map((part, i) => i === 0 && part.id !== source.id ? { ...part, id: source.id } : part);
  // BREAKATPOINT opens the polyline even though its two independent ends
  // initially coincide and a geometric loop can still be traced.
  const openedPolyline = source.type === 'polyline' && source.closed && pieces[0]?.type === 'polyline' && !pieces[0].closed;
  let detached = 0;
  const transfer = (e: CadEntity): CadEntity => {
    // The first fragment reuses the source id. Freeze the opened loop before
    // associative sync mistakes that fragment for a complete boundary edge.
    if ((e.type === 'hatch' || e.type === 'gradient') &&
        (e.associativeIds?.includes(source.id) || e.associativeLoopGroups?.some(group => group?.includes(source.id))) &&
        (pieces.length !== 1 || openedPolyline || !extractClosedLoop(pieces[0]))) {
      const ids = e.associativeIds?.map(id => id === source.id ? null : id);
      const groups = e.associativeLoopGroups?.map(group => group?.includes(source.id) ? null : group);
      detached++;
      return {
        ...e,
        associativeIds: ids?.some(Boolean) ? ids : undefined,
        associativeLoopGroups: groups?.some(Boolean) ? groups : undefined,
      };
    }
    if (e.type === 'dimension') return transferDimension(e, source, pieces);
    if (e.type === 'leader' && e.points.length) {
      const ref = e.arrowRef ?? endpointAt(source, e.points[0]);
      // Do not guess which object a previously unbound tip at a shared corner belongs to.
      if (ref && !e.arrowRef && doc.entities.some(other => other !== source && endpointAt(other, e.points[0]))) return e;
      if (ref?.entityId === source.id) return { ...e, arrowRef: splitRef(source, pieces, ref, e.points[0]) };
    }
    return e;
  };
  const entities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (e.id === source.id) entities.push(...pieces);
    else entities.push(transfer(e));
  }
  let layouts = doc.layouts;
  for (const [i, layout] of layouts.entries()) {
    if (!layout.paperEntities?.length) continue;
    const paperEntities = layout.paperEntities.map(transfer);
    if (!paperEntities.some((e, j) => e !== layout.paperEntities![j])) continue;
    if (layouts === doc.layouts) layouts = layouts.slice();
    layouts[i] = { ...layout, paperEntities };
  }
  const next = remapConstraints({ ...doc, entities, layouts }, source, pieces, resolvePair);
  let removed = 0;
  if (next.constraints !== doc.constraints) {
    const retained = new Set(next.constraints?.map(c => c.id));
    removed = doc.constraints?.filter(c => !retained.has(c.id)).length ?? 0;
  }
  return { next, removed, detached, pieces };
}
