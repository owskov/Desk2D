/**
 * What DIMRADIUS, DIMDIAMETER and DIMARC measure under the cursor: a circle, an arc, or the curved segment of a
 * polyline (a rounded RECTANG corner, a FILLET on a polyline), also inside a block. A dimension on a polyline
 * segment names it by the vertex the segment starts at, so it follows the polyline like any associative dimension.
 */
import { normalizeAngle, type Point2D } from '@geom/index';
import { arcEndpoints, bulgeToArc } from '../geom/curves';
import type { CadDocument, CadEntity, DimensionAssocRef, InsertEntity } from '../core/types';
import { isEntityVisible } from '../core/colors';
import { pickBestEntity, resolveInsertEntities } from '../core/entityOps';
import { polylineSegmentBulge, polylineSegmentEnd } from './bulgeSegment';
import { closestPolylineEdgeIndices } from './inference';

export interface CurveTarget {
  center: Point2D;
  radius: number;
  /** The arc's ends in counter-clockwise order (a DIMARC measures from `start` to `end`); absent on a circle. */
  start?: Point2D;
  end?: Point2D;
  /** CCW angular span of the picked arc (radians); absent on a full circle. */
  arcSpan?: { startAngle: number; endAngle: number };
  /** The picked object in the drawing; absent when it lies in a block (the dimension is then not associative). */
  entityId?: string;
  /** The polyline segment (the vertex it starts at). */
  segment?: number;
}

export type CurvePick =
  | { kind: 'curve'; target: CurveTarget }
  /** A straight segment of a polyline was clicked. */
  | { kind: 'straight' }
  | { kind: 'none' };

type Allowed = { circle: boolean };

function curveOf(e: CadEntity, pt: Point2D, allowed: Allowed, inBlock: boolean): CurvePick {
  if (e.type === 'circle') {
    return allowed.circle ? { kind: 'curve', target: { center: e.center, radius: e.radius, ...(inBlock ? {} : { entityId: e.id }) } } : { kind: 'none' };
  }
  if (e.type === 'arc') {
    // The arc's own start / end, as the arc's associative refs name them.
    const { start, end } = arcEndpoints(e);
    const arcSpan = e.clockwise
      ? { startAngle: normalizeAngle(e.endAngle), endAngle: normalizeAngle(e.startAngle) }
      : { startAngle: normalizeAngle(e.startAngle), endAngle: normalizeAngle(e.endAngle) };
    return { kind: 'curve', target: { center: e.center, radius: e.radius, start, end, arcSpan, ...(inBlock ? {} : { entityId: e.id }) } };
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = closestPolylineEdgeIndices(e, pt);
    if (!pair) return { kind: 'none' };
    const s = pair[0];
    const bulge = polylineSegmentBulge(e, s);
    const p = e.vertices[s];
    const q = e.vertices[polylineSegmentEnd(e, s)];
    const arc = bulge ? bulgeToArc(p, q, bulge) : null;
    if (!arc) return { kind: 'straight' };
    // A positive bulge runs counter-clockwise from the segment's start, a negative one clockwise.
    const [start, end] = bulge > 0 ? [p, q] : [q, p];
    const arcSpan = arc.clockwise
      ? { startAngle: normalizeAngle(arc.endAngle), endAngle: normalizeAngle(arc.startAngle) }
      : { startAngle: normalizeAngle(arc.startAngle), endAngle: normalizeAngle(arc.endAngle) };
    return {
      kind: 'curve',
      target: {
        center: arc.center, radius: arc.radius, start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y }, arcSpan,
        ...(inBlock ? {} : { entityId: e.id, segment: s }),
      },
    };
  }
  return { kind: 'none' };
}

const isCurve = (e: CadEntity) => e.type === 'circle' || e.type === 'arc' || e.type === 'polyline';

/** The circle, arc or polyline segment under `pt`; `circle: false` for DIMARC (an arc length needs an arc). */
export function pickCurveTarget(doc: CadDocument, pt: Point2D, pickTol: number, allowed: Allowed = { circle: true }): CurvePick {
  const hit = pickBestEntity(doc, pt, pickTol, (e) => (isCurve(e) || e.type === 'insert') && isEntityVisible(e, doc));
  if (!hit) return { kind: 'none' };
  if (hit.type !== 'insert') return curveOf(hit, pt, allowed, false);
  const children = resolveInsertEntities(hit as InsertEntity, doc).filter((e) => e.visible !== false);
  const child = pickBestEntity({ ...doc, entities: children }, pt, pickTol, isCurve);
  return child ? curveOf(child, pt, allowed, true) : { kind: 'none' };
}

/** The refs that keep a radius / diameter (`radial`) or arc length dimension on a polyline segment. */
export function polylineSegmentRefs(
  entityId: string, segment: number, kind: 'radial' | 'arcLength', rimAngle = 0,
): { assocRef1: DimensionAssocRef; assocRef2: DimensionAssocRef; assocRef3?: DimensionAssocRef } {
  const ref = (pointRole: DimensionAssocRef['pointRole'], extra?: Partial<DimensionAssocRef>): DimensionAssocRef =>
    ({ entityId, pointRole, vertexIndex: segment, ...extra });
  return kind === 'radial'
    ? { assocRef1: ref('center'), assocRef2: ref('rim', { angle: rimAngle }) }
    : { assocRef1: ref('center'), assocRef2: ref('start'), assocRef3: ref('end') };
}
