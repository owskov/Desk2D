/**
 * Target picking and vertex-vs-line classification for DIMANGULAR.
 *
 * Reuses the 2-line quadrant geometry in `sketchDimension.ts` (`sketchEdgesMakeAngle`, `sketchAngleSigns`,
 * `sketchAngleGeometry`) and the curve/block resolution pattern in `curveTarget.ts`.
 */
import {
  angleBetweenPoints,
  arcEndpoints,
  arcSweepCCW,
  bulgeToArc,
  closestPointOnSegment,
  dist,
  normalizeAngle,
  polarPoint,
  type Point2D,
} from '@geom/index';
import type { CadDocument, CadEntity, InsertEntity, PolylineEntity } from '../core/types';
import { isEntityVisible } from '../core/colors';
import { pickBestEntity, resolveInsertEntities } from '../core/entityOps';
import type { SnapResult } from '../core/snap';
import { polylineSegmentBulge, polylineSegmentEnd } from './bulgeSegment';
import { closestPolylineEdgeIndices } from './inference';
import { sketchAngleGeometry, sketchAngleSigns, sketchEdgesMakeAngle, type SketchEdge } from './sketchDimension';

/** A straight edge picked for 2-line DIMANGULAR (line, straight polyline segment, xline/ray, or inside a block). */
export interface AngularEdge {
  p: Point2D;
  q: Point2D;
  /** Model/paper entity ID when directly pickable; omitted when inside a block (non-associative). */
  entityId?: string;
  i?: number;
  j?: number;
  polyline?: boolean;
}

/** An arc or curved polyline segment picked for 1-click arc DIMANGULAR (start -> end always runs CCW). */
export interface AngularArc {
  center: Point2D;
  radius: number;
  /** Counter-clockwise start point of the arc sweep. */
  start: Point2D;
  /** Counter-clockwise end point of the arc sweep. */
  end: Point2D;
  /** True when the source ARC entity has `clockwise: true` (so start/end map to entity end/start refs). */
  clockwise?: boolean;
  /** Source entity ID; omitted when inside a block (non-associative). */
  entityId?: string;
  /** Polyline segment start vertex index when picked on a curved polyline segment. */
  segment?: number;
}

export type AngularPick =
  | { kind: 'edge'; edge: AngularEdge }
  | { kind: 'arc'; arc: AngularArc }
  | { kind: 'none' };

const EDGE_MIN_LEN = 1e-9;

export function angularEdgeAsSketchEdge(edge: AngularEdge, fallbackId = '__block__'): SketchEdge {
  return {
    entityId: edge.entityId ?? fallbackId,
    i: edge.i ?? 0,
    j: edge.j ?? 1,
    p: edge.p,
    q: edge.q,
    polyline: Boolean(edge.polyline),
  };
}

export function sameAngularEdge(a: AngularEdge, b: AngularEdge): boolean {
  if (a.entityId && b.entityId) {
    return a.entityId === b.entityId && (a.i ?? 0) === (b.i ?? 0) && (a.j ?? 1) === (b.j ?? 1);
  }
  const sameOrder = dist(a.p, b.p) <= 1e-6 && dist(a.q, b.q) <= 1e-6;
  const revOrder = dist(a.p, b.q) <= 1e-6 && dist(a.q, b.p) <= 1e-6;
  return sameOrder || revOrder;
}

export function angularEdgesMakeAngle(a: AngularEdge, b: AngularEdge): boolean {
  if (sameAngularEdge(a, b)) return false;
  return sketchEdgesMakeAngle(angularEdgeAsSketchEdge(a, '__block_a__'), angularEdgeAsSketchEdge(b, '__block_b__'));
}

export function angularEdgeSigns(a: AngularEdge, b: AngularEdge, at: Point2D): [1 | -1, 1 | -1] | null {
  return sketchAngleSigns(angularEdgeAsSketchEdge(a), angularEdgeAsSketchEdge(b), at);
}

export function angularEdgeGeometry(a: AngularEdge, b: AngularEdge, signs: [1 | -1, 1 | -1]) {
  return sketchAngleGeometry(angularEdgeAsSketchEdge(a), angularEdgeAsSketchEdge(b), signs);
}

function edgeFromEntity(e: CadEntity, pt: Point2D, inBlock: boolean): AngularEdge | null {
  if (e.type === 'line') {
    if (dist(e.p1, e.p2) <= EDGE_MIN_LEN) return null;
    return { p: { x: e.p1.x, y: e.p1.y }, q: { x: e.p2.x, y: e.p2.y }, ...(inBlock ? {} : { entityId: e.id, i: 0, j: 1, polyline: false }) };
  }
  if (e.type === 'xline' || e.type === 'ray') {
    const len = Math.hypot(e.dir.x, e.dir.y);
    if (len <= EDGE_MIN_LEN) return null;
    const dx = e.dir.x / len;
    const dy = e.dir.y / len;
    return { p: { x: e.origin.x, y: e.origin.y }, q: { x: e.origin.x + dx * 100, y: e.origin.y + dy * 100 } };
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = closestPolylineEdgeIndices(e, pt);
    if (!pair) return null;
    const [i, j] = pair;
    if (Math.abs(polylineSegmentBulge(e, i)) > 1e-7) return null;
    const p = e.vertices[i];
    const q = e.vertices[j];
    if (dist(p, q) <= EDGE_MIN_LEN) return null;
    return {
      p: { x: p.x, y: p.y },
      q: { x: q.x, y: q.y },
      ...(inBlock ? {} : { entityId: e.id, i, j, polyline: true }),
    };
  }
  return null;
}

function arcFromEntity(e: CadEntity, pt: Point2D, inBlock: boolean): AngularArc | null {
  if (e.type === 'arc') {
    if (!(e.radius > EDGE_MIN_LEN)) return null;
    const ends = arcEndpoints(e);
    const [start, end] = e.clockwise ? [ends.end, ends.start] : [ends.start, ends.end];
    return {
      center: { x: e.center.x, y: e.center.y },
      radius: e.radius,
      start: { x: start.x, y: start.y },
      end: { x: end.x, y: end.y },
      ...(e.clockwise ? { clockwise: true } : {}),
      ...(inBlock ? {} : { entityId: e.id }),
    };
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = closestPolylineEdgeIndices(e, pt);
    if (!pair) return null;
    const s = pair[0];
    const bulge = polylineSegmentBulge(e, s);
    if (!bulge || Math.abs(bulge) <= 1e-7) return null;
    const p = e.vertices[s];
    const q = e.vertices[polylineSegmentEnd(e, s)];
    const arc = bulgeToArc(p, q, bulge);
    if (!arc || !(arc.radius > EDGE_MIN_LEN)) return null;
    const [start, end] = bulge > 0 ? [p, q] : [q, p];
    return {
      center: { x: arc.center.x, y: arc.center.y },
      radius: arc.radius,
      start: { x: start.x, y: start.y },
      end: { x: end.x, y: end.y },
      ...(inBlock ? {} : { entityId: e.id, segment: s }),
    };
  }
  return null;
}

const isStraightSource = (e: CadEntity) =>
  e.type === 'line' || e.type === 'polyline' || e.type === 'xline' || e.type === 'ray';

const isAngularSource = (e: CadEntity) => isStraightSource(e) || e.type === 'arc';

function targetFromEntity(e: CadEntity, pt: Point2D, inBlock: boolean): AngularPick {
  if (e.type === 'arc') {
    const arc = arcFromEntity(e, pt, inBlock);
    return arc ? { kind: 'arc', arc } : { kind: 'none' };
  }
  if (e.type === 'polyline') {
    const arc = arcFromEntity(e, pt, inBlock);
    if (arc) return { kind: 'arc', arc };
    const edge = edgeFromEntity(e, pt, inBlock);
    return edge ? { kind: 'edge', edge } : { kind: 'none' };
  }
  const edge = edgeFromEntity(e, pt, inBlock);
  return edge ? { kind: 'edge', edge } : { kind: 'none' };
}

/** Pick a straight line or polyline segment (also inside a block) for the 2nd line of 2-line DIMANGULAR. */
export function pickAngularEdge(doc: CadDocument, pt: Point2D, pickTol: number): AngularEdge | null {
  const hit = pickBestEntity(doc, pt, pickTol, (e) => (isStraightSource(e) || e.type === 'insert') && isEntityVisible(e, doc));
  if (!hit) return null;
  if (hit.type !== 'insert') return edgeFromEntity(hit, pt, false);
  const children = resolveInsertEntities(hit as InsertEntity, doc).filter((e) => e.visible !== false);
  const child = pickBestEntity({ ...doc, entities: children }, pt, pickTol, isStraightSource);
  return child ? edgeFromEntity(child, pt, true) : null;
}

/** Pick a straight line/segment OR an arc/curved polyline segment (also inside a block) for step 0 of DIMANGULAR. */
export function pickAngularTarget(doc: CadDocument, pt: Point2D, pickTol: number): AngularPick {
  const hit = pickBestEntity(doc, pt, pickTol, (e) => (isAngularSource(e) || e.type === 'insert') && isEntityVisible(e, doc));
  if (!hit) return { kind: 'none' };
  if (hit.type !== 'insert') return targetFromEntity(hit, pt, false);
  const children = resolveInsertEntities(hit as InsertEntity, doc).filter((e) => e.visible !== false);
  const child = pickBestEntity({ ...doc, entities: children }, pt, pickTol, isAngularSource);
  return child ? targetFromEntity(child, pt, true) : { kind: 'none' };
}

const VERTEX_SNAP_KINDS = new Set<string>(['endpoint', 'intersection', 'node', 'insertion', 'geometricCenter']);

/**
 * Rule for when a step-0 OSNAP hit on the canvas means "start 3-point vertex mode" vs "pick the line or arc":
 * - Endpoint, Intersection, Node, Insertion and Geometric Center snaps ALWAYS start 3-point mode at that corner/point.
 * - Center snap starts 3-point mode ONLY when the cursor is actually near the center (not an indirect arc-rim hover).
 * - Midpoint, Nearest, Quadrant, Extension, Polar, Ortho and Grid snaps do NOT steal a line or arc body pick.
 */
export function isAngularVertexSnap(
  snap: SnapResult | null | undefined,
  rawPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): boolean {
  if (!snap || !snap.kind) return false;
  if (VERTEX_SNAP_KINDS.has(snap.kind)) return true;
  if (snap.kind === 'center') {
    const dCenter = dist(rawPt, snap.point);
    const directTol = Math.max(pickTol * 1.15, 1e-4);
    if (dCenter > directTol) return false;
    // If the cursor is actually on a small arc's rim rather than at its center, let the arc win.
    const hit = pickAngularTarget(doc, rawPt, pickTol);
    if (hit.kind === 'arc') {
      const dRim = Math.abs(dist(rawPt, hit.arc.center) - hit.arc.radius);
      if (dRim < dCenter) return false;
    }
    return true;
  }
  return false;
}

/** Collect straight segments from an entity (line or polyline) for headless intersection detection. */
function straightSegmentsOf(e: CadEntity): Array<[Point2D, Point2D]> {
  if (e.type === 'line') return [[e.p1, e.p2]];
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const out: Array<[Point2D, Point2D]> = [];
    const n = e.vertices.length;
    const count = e.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      if (Math.abs(polylineSegmentBulge(e as PolylineEntity, i)) > 1e-7) continue;
      out.push([e.vertices[i], e.vertices[(i + 1) % n]]);
    }
    return out;
  }
  return [];
}

/**
 * Fallback corner/intersection check for headless/script calls where no canvas OSNAP metadata was supplied:
 * returns true if `pt` lies on an endpoint/vertex of `pick` or at the intersection of `pick` with another segment.
 */
export function isHeadlessAngularCorner(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  pick: Exclude<AngularPick, { kind: 'none' }>,
): boolean {
  const cornerTol = Math.max(1e-4, pickTol * 0.4);
  if (pick.kind === 'arc') {
    return (
      dist(pt, pick.arc.start) <= cornerTol ||
      dist(pt, pick.arc.end) <= cornerTol ||
      dist(pt, pick.arc.center) <= cornerTol
    );
  }
  const { p, q } = pick.edge;
  if (dist(pt, p) <= cornerTol || dist(pt, q) <= cornerTol) return true;
  // Also check if `pt` sits on another non-collinear visible segment (i.e. a T-junction or X-intersection).
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy);
  if (len <= EDGE_MIN_LEN) return false;
  const ux = dx / len;
  const uy = dy / len;
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc) || (e.type !== 'line' && e.type !== 'polyline')) continue;
    for (const [a, b] of straightSegmentsOf(e)) {
      const sdx = b.x - a.x;
      const sdy = b.y - a.y;
      const slen = Math.hypot(sdx, sdy);
      if (slen <= EDGE_MIN_LEN) continue;
      const cr = Math.abs((ux * sdy - uy * sdx) / slen);
      if (cr <= 1e-4) continue;
      if (closestPointOnSegment(pt, a, b).dist <= cornerTol) return true;
    }
  }
  return false;
}

/**
 * Keep an arc-picked DIMANGULAR inside the arc's own sweep so dragging outside a narrow arc wedge
 * never accidentally flips to the 360° - sweep reflex angle.
 */
export function clampArcAngularTextPos(arc: AngularArc, cursor: Point2D): Point2D {
  const a1 = normalizeAngle(angleBetweenPoints(arc.center, arc.start));
  const a2 = normalizeAngle(angleBetweenPoints(arc.center, arc.end));
  const sweep = arcSweepCCW(a1, a2);
  const r = Math.max(dist(arc.center, cursor), 1e-3);
  if (dist(arc.center, cursor) > 1e-6) {
    const aT = normalizeAngle(angleBetweenPoints(arc.center, cursor));
    const rel = normalizeAngle(aT - a1);
    if (rel > 1e-4 && rel < sweep - 1e-4) return { x: cursor.x, y: cursor.y };
  }
  return polarPoint(arc.center, r, a1 + sweep * 0.5);
}

/** Short chord rubber-band segments highlighting an arc on hover. */
export function angularArcHoverBands(arc: AngularArc, color: string): Array<{ p1: Point2D; p2: Point2D; color: string }> {
  const a1 = normalizeAngle(angleBetweenPoints(arc.center, arc.start));
  const a2 = normalizeAngle(angleBetweenPoints(arc.center, arc.end));
  const sweep = arcSweepCCW(a1, a2);
  const steps = Math.max(8, Math.min(36, Math.ceil(sweep / (Math.PI / 18))));
  const out: Array<{ p1: Point2D; p2: Point2D; color: string }> = [];
  let prev = polarPoint(arc.center, arc.radius, a1);
  for (let i = 1; i <= steps; i++) {
    const next = polarPoint(arc.center, arc.radius, a1 + (sweep * i) / steps);
    out.push({ p1: prev, p2: next, color });
    prev = next;
  }
  return out;
}
