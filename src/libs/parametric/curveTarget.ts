/**
 * What DIMRADIUS, DIMDIAMETER and DIMARC measure under the cursor: a circle, an arc, the curved segment of a
 * polyline (a rounded RECTANG corner, a FILLET on a polyline), a circular hole / curved outer edge / rounded corner
 * of a REGION, or a tessellated circular polyline/arc (e.g. reopened from DWG/DXF), also inside a block or XREF.
 */
import { closestPointOnArc, distPointToSegment, polarPoint, normalizeAngle, type Point2D } from '@geom/index';
import { arcEndpoints, bulgeToArc } from '../geom/curves';
import type { CadDocument, CadEntity, DimensionAssocRef, InsertEntity, RegionEntity } from '../core/types';
import { isEntityVisible } from '../core/colors';
import { pickBestEntity, resolveInsertEntities, transformEntityByMatrix } from '../core/entityOps';
import { matBlockTransform } from '@geom/index';
import {
  getCachedPolylineTessellatedCurves,
  getCachedRegionSnapData,
  isPolylineTessellatedSmoothEdge,
  type CompiledRegionCurve,
} from '../core/regionSnap';
import { polylineSegmentBulge, polylineSegmentEnd } from './bulgeSegment';
import { closestPolylineEdgeIndices } from './inference';

export interface CurveTarget {
  center: Point2D;
  radius: number;
  /** The arc's ends in counter-clockwise order (a DIMARC measures from `start` to `end`); absent on a circle. */
  start?: Point2D;
  end?: Point2D;
  /** The picked arc's extent (radians, counter-clockwise from start to end); absent on a full circle. */
  arcExtent?: { start: number; end: number };
  /** The picked object in the drawing; absent when it lies in a block/XREF (the dimension is then not associative). */
  entityId?: string;
  /** Polyline bulge segment start vertex, or region curveIndex, or tessellated polyline curveIndex. */
  segment?: number;
  /** Distinguishes how associative refs are constructed for `entityId` + `segment`. */
  targetKind?: 'entity' | 'polylineBulge' | 'regionCurve' | 'polylineTess';
}

export type CurvePick =
  | { kind: 'curve'; target: CurveTarget }
  /** A straight segment of a polyline was clicked. */
  | { kind: 'straight' }
  /** A straight edge of a region was clicked. */
  | { kind: 'regionStraight' }
  /** Clicked inside a region's fill away from any edge. */
  | { kind: 'regionInterior' }
  /** A non-circular curve (ellipse, spline, deformed smooth edge) was clicked. */
  | { kind: 'nonCircular' }
  /** A straight line entity was clicked. */
  | { kind: 'lineStraight' }
  /** A full circle was clicked when only an open arc is allowed (DIMARC). */
  | { kind: 'circleOnly' }
  | { kind: 'none' };

type Allowed = { circle: boolean };

function packedEdgesMinDist(edges: Float64Array, pt: Point2D, pickTol: number): number {
  let best = Infinity;
  const px = pt.x;
  const py = pt.y;
  for (let i = 0; i < edges.length; i += 8) {
    if (px < edges[i + 4] - pickTol || px > edges[i + 6] + pickTol || py < edges[i + 5] - pickTol || py > edges[i + 7] + pickTol) {
      continue;
    }
    const d = distPointToSegment(pt, { x: edges[i], y: edges[i + 1] }, { x: edges[i + 2], y: edges[i + 3] });
    if (d < best) best = d;
  }
  return best;
}

function regionCurvePick(
  e: RegionEntity,
  pt: Point2D,
  pickTol: number,
  allowed: Allowed,
  inBlock: boolean,
): { pick: CurvePick; dist: number } {
  const data = getCachedRegionSnapData(e);
  let bestCurve: Extract<CompiledRegionCurve, { kind: 'circle' | 'arc' }> | null = null;
  let bestCurveD = pickTol;
  for (let i = 0; i < data.curves.length; i++) {
    const c = data.curves[i];
    if (c.kind === 'ellipse') continue;
    if (pt.x < c.minX - pickTol || pt.x > c.maxX + pickTol || pt.y < c.minY - pickTol || pt.y > c.maxY + pickTol) {
      continue;
    }
    const d =
      c.kind === 'circle'
        ? Math.abs(Math.hypot(pt.x - c.center.x, pt.y - c.center.y) - c.radius)
        : closestPointOnArc(pt, c).dist;
    if (d <= bestCurveD) {
      bestCurveD = d;
      bestCurve = c;
    }
  }
  const smoothD = packedEdgesMinDist(data.smoothEdges, pt, pickTol);
  const straightD = packedEdgesMinDist(data.straightEdges, pt, pickTol);

  if (bestCurve && bestCurveD <= Math.min(smoothD, straightD) + 1e-4) {
    if (bestCurve.kind === 'circle') {
      if (!allowed.circle) return { pick: { kind: 'circleOnly' }, dist: bestCurveD };
      return {
        dist: bestCurveD,
        pick: {
          kind: 'curve',
          target: {
            center: bestCurve.center,
            radius: bestCurve.radius,
            ...(inBlock ? {} : { entityId: e.id, segment: bestCurve.curveIndex, targetKind: 'regionCurve' }),
          },
        },
      };
    }
    const sa = bestCurve.clockwise ? bestCurve.endAngle : bestCurve.startAngle;
    const ea = bestCurve.clockwise ? bestCurve.startAngle : bestCurve.endAngle;
    return {
      dist: bestCurveD,
      pick: {
        kind: 'curve',
        target: {
          center: bestCurve.center,
          radius: bestCurve.radius,
          start: polarPoint(bestCurve.center, bestCurve.radius, sa),
          end: polarPoint(bestCurve.center, bestCurve.radius, ea),
          ...(inBlock ? {} : { entityId: e.id, segment: bestCurve.curveIndex, targetKind: 'regionCurve' }),
        },
      },
    };
  }
  if (smoothD <= pickTol && smoothD <= straightD) {
    return { pick: { kind: 'nonCircular' }, dist: smoothD };
  }
  if (straightD <= pickTol) {
    return { pick: { kind: 'regionStraight' }, dist: straightD };
  }
  return { pick: { kind: 'regionInterior' }, dist: Infinity };
}

function curveOf(e: CadEntity, pt: Point2D, pickTol: number, allowed: Allowed, inBlock: boolean): CurvePick {
  if (e.type === 'circle') {
    return allowed.circle
      ? { kind: 'curve', target: { center: e.center, radius: e.radius, ...(inBlock ? {} : { entityId: e.id, targetKind: 'entity' }) } }
      : { kind: 'circleOnly' };
  }
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints(e);
    const arcExtent = e.clockwise
      ? { start: normalizeAngle(e.endAngle), end: normalizeAngle(e.startAngle) }
      : { start: normalizeAngle(e.startAngle), end: normalizeAngle(e.endAngle) };
    return { kind: 'curve', target: { center: e.center, radius: e.radius, start, end, arcExtent, ...(inBlock ? {} : { entityId: e.id, targetKind: 'entity' }) } };
  }
  if (e.type === 'region') {
    return regionCurvePick(e, pt, pickTol, allowed, inBlock).pick;
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = closestPolylineEdgeIndices(e, pt);
    if (!pair) return { kind: 'none' };
    const s = pair[0];
    const bulge = polylineSegmentBulge(e, s);
    const p = e.vertices[s];
    const q = e.vertices[polylineSegmentEnd(e, s)];
    const arc = bulge ? bulgeToArc(p, q, bulge) : null;
    if (arc) {
      const [start, end] = bulge > 0 ? [p, q] : [q, p];
      const arcExtent = arc.clockwise
        ? { start: normalizeAngle(arc.endAngle), end: normalizeAngle(arc.startAngle) }
        : { start: normalizeAngle(arc.startAngle), end: normalizeAngle(arc.endAngle) };
      return {
        kind: 'curve',
        target: {
          arcExtent,
          center: arc.center,
          radius: arc.radius,
          start: { x: start.x, y: start.y },
          end: { x: end.x, y: end.y },
          ...(inBlock ? {} : { entityId: e.id, segment: s, targetKind: 'polylineBulge' }),
        },
      };
    }
    const tess = getCachedPolylineTessellatedCurves(e);
    if (tess.length > 0) {
      let best: (typeof tess)[number] | null = null;
      let bestD = pickTol;
      for (let i = 0; i < tess.length; i++) {
        const c = tess[i];
        if (pt.x < c.minX - pickTol || pt.x > c.maxX + pickTol || pt.y < c.minY - pickTol || pt.y > c.maxY + pickTol) {
          continue;
        }
        const d =
          c.kind === 'circle'
            ? Math.abs(Math.hypot(pt.x - c.center.x, pt.y - c.center.y) - c.radius)
            : closestPointOnArc(pt, c).dist;
        if (d <= bestD) {
          bestD = d;
          best = c;
        }
      }
      if (best) {
        if (best.kind === 'circle') {
          if (!allowed.circle) return { kind: 'circleOnly' };
          return {
            kind: 'curve',
            target: {
              center: best.center,
              radius: best.radius,
              ...(inBlock ? {} : { entityId: e.id, segment: best.curveIndex, targetKind: 'polylineTess' }),
            },
          };
        }
        const sa = best.clockwise ? best.endAngle : best.startAngle;
        const ea = best.clockwise ? best.startAngle : best.endAngle;
        return {
          kind: 'curve',
          target: {
            center: best.center,
            radius: best.radius,
            start: polarPoint(best.center, best.radius, sa),
            end: polarPoint(best.center, best.radius, ea),
            ...(inBlock ? {} : { entityId: e.id, segment: best.curveIndex, targetKind: 'polylineTess' }),
          },
        };
      }
    }
    if (isPolylineTessellatedSmoothEdge(e, s)) return { kind: 'nonCircular' };
    return { kind: 'straight' };
  }
  if (e.type === 'ellipse' || e.type === 'spline') return { kind: 'nonCircular' };
  if (e.type === 'line') return { kind: 'lineStraight' };
  return { kind: 'none' };
}

const isCurve = (e: CadEntity) => e.type === 'circle' || e.type === 'arc' || e.type === 'polyline' || e.type === 'region';
const isUnmeasurableHint = (e: CadEntity) => e.type === 'ellipse' || e.type === 'spline' || e.type === 'line';

/** The circle, arc, polyline segment or region curve under `pt`; `circle: false` for DIMARC (an arc length needs an arc). */
export function pickCurveTarget(doc: CadDocument, pt: Point2D, pickTol: number, allowed: Allowed = { circle: true }): CurvePick {
  const hit = pickBestEntity(doc, pt, pickTol, (e) => (isCurve(e) || e.type === 'insert' || e.type === 'xref') && isEntityVisible(e, doc));
  if (hit) {
    if (hit.type === 'insert') {
      const children = resolveInsertEntities(hit as InsertEntity, doc).filter((e) => e.visible !== false);
      const child = pickBestEntity({ ...doc, entities: children }, pt, pickTol, (e) => isCurve(e) || isUnmeasurableHint(e));
      return child ? curveOf(child, pt, pickTol, allowed, true) : { kind: 'none' };
    }
    if (hit.type === 'xref' && hit.loaded && hit.entities.length > 0) {
      const m = matBlockTransform(hit.position, hit.rotation, hit.scaleX, hit.scaleY, { x: 0, y: 0 });
      const children = hit.entities.filter((e) => e.visible !== false).map((ch) => transformEntityByMatrix(ch, m));
      const child = pickBestEntity({ ...doc, entities: children }, pt, pickTol, (e) => isCurve(e) || isUnmeasurableHint(e));
      return child ? curveOf(child, pt, pickTol, allowed, true) : { kind: 'none' };
    }
    if (hit.type === 'region') {
      const primary = regionCurvePick(hit, pt, pickTol, allowed, false);
      if (primary.pick.kind === 'curve') return primary.pick;
      // When overlapping regions share an interior, check if another visible region's rim sits directly under `pt`.
      let bestPick: CurvePick = primary.pick;
      let bestDist = primary.dist;
      for (let i = doc.entities.length - 1; i >= 0; i--) {
        const e = doc.entities[i];
        if (e.type !== 'region' || e.id === hit.id || !isEntityVisible(e, doc)) continue;
        const cand = regionCurvePick(e, pt, pickTol, allowed, false);
        if (cand.pick.kind === 'curve' && (bestPick.kind !== 'curve' || cand.dist < bestDist - 1e-6)) {
          bestPick = cand.pick;
          bestDist = cand.dist;
        } else if (bestPick.kind === 'regionInterior' && cand.pick.kind !== 'regionInterior' && cand.dist < bestDist) {
          bestPick = cand.pick;
          bestDist = cand.dist;
        }
      }
      if (bestPick.kind !== 'regionInterior') return bestPick;
      // A standalone ellipse/spline/line sitting inside the region fill takes precedence for error guidance.
      const nonCurve = pickBestEntity(doc, pt, pickTol, (e) => isUnmeasurableHint(e) && isEntityVisible(e, doc));
      if (nonCurve) return curveOf(nonCurve, pt, pickTol, allowed, false);
      return bestPick;
    }
    return curveOf(hit, pt, pickTol, allowed, false);
  }
  const nonCurve = pickBestEntity(doc, pt, pickTol, (e) => isUnmeasurableHint(e) && isEntityVisible(e, doc));
  return nonCurve ? curveOf(nonCurve, pt, pickTol, allowed, false) : { kind: 'none' };
}

/** The refs that keep a radius / diameter (`radial`) or arc length dimension on a polyline bulge segment. */
export function polylineSegmentRefs(
  entityId: string, segment: number, kind: 'radial' | 'arcLength', rimAngle = 0,
): { assocRef1: DimensionAssocRef; assocRef2: DimensionAssocRef; assocRef3?: DimensionAssocRef } {
  const ref = (pointRole: DimensionAssocRef['pointRole'], extra?: Partial<DimensionAssocRef>): DimensionAssocRef =>
    ({ entityId, pointRole, vertexIndex: segment, ...extra });
  return kind === 'radial'
    ? { assocRef1: ref('center'), assocRef2: ref('rim', { angle: rimAngle }) }
    : { assocRef1: ref('center'), assocRef2: ref('start'), assocRef3: ref('end') };
}

/** The refs that keep a radius / diameter (`radial`) or arc length dimension on a region's circular curve. */
export function regionCurveRefs(
  entityId: string, curveIndex: number, kind: 'radial' | 'arcLength', rimAngle = 0,
): { assocRef1: DimensionAssocRef; assocRef2: DimensionAssocRef; assocRef3?: DimensionAssocRef } {
  const ref = (pointRole: DimensionAssocRef['pointRole'], extra?: Partial<DimensionAssocRef>): DimensionAssocRef =>
    ({ entityId, pointRole, vertexIndex: curveIndex, ...extra });
  return kind === 'radial'
    ? { assocRef1: ref('center'), assocRef2: ref('rim', { angle: rimAngle }) }
    : { assocRef1: ref('center'), assocRef2: ref('start'), assocRef3: ref('end') };
}

/** The refs that keep a radius / diameter / arc length dimension on a tessellated circular polyline span (`loopIndex: -1`). */
export function polylineTessCurveRefs(
  entityId: string, curveIndex: number, kind: 'radial' | 'arcLength', rimAngle = 0,
): { assocRef1: DimensionAssocRef; assocRef2: DimensionAssocRef; assocRef3?: DimensionAssocRef } {
  const ref = (pointRole: DimensionAssocRef['pointRole'], extra?: Partial<DimensionAssocRef>): DimensionAssocRef =>
    ({ entityId, pointRole, loopIndex: -1, vertexIndex: curveIndex, ...extra });
  return kind === 'radial'
    ? { assocRef1: ref('center'), assocRef2: ref('rim', { angle: rimAngle }) }
    : { assocRef1: ref('center'), assocRef2: ref('start'), assocRef3: ref('end') };
}
