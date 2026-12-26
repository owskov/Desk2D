/**
 * Remnant nesting (Preview): turn one picked closed contour into a nesting sheet.
 *
 * The picked outline becomes the sheet boundary. Every other closed contour lying completely inside it
 * (bolt holes, earlier cut-outs, parts already cut from the remnant) becomes a forbidden zone, and none of
 * these entities is ever nested as a part. Problems come back as a plain reason plus, where one exists,
 * a one-click repair (an open polyline whose ends only need a straight closing segment).
 */
import { bboxFromPoints, dist, Point2D, pointInPolygon, polygonArea } from '@geom/index';
import { CadDocument, CadEntity, isEntityVisible } from '@core/index';
import { extractNestableParts, type NestSheetContour } from './nestingEngine';
import { isKerfToolpath } from './kerfSources';

export type NestRemnantProblem = 'not-found' | 'not-contour' | 'open' | 'self-intersecting' | 'too-small';

export interface NestRemnantOk {
  ok: true;
  pickedId: string;
  contour: NestSheetContour;
  /** The outline and every cut-out entity: kept out of the parts list. */
  sourceEntityIds: string[];
  holeCount: number;
  width: number;
  height: number;
  grossArea: number;
  netArea: number;
}

export interface NestRemnantFail {
  ok: false;
  pickedId: string;
  problem: NestRemnantProblem;
  /** Open polyline: distance between its two ends (drawing units). */
  gap?: number;
  /** One-click repair: close the polyline with a straight segment between its ends. */
  fix?: { kind: 'close-polyline'; entityId: string };
}

export type NestRemnantResolution = NestRemnantOk | NestRemnantFail;

const UNIT_TO_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const CONTOUR_TYPES = new Set<CadEntity['type']>(['polyline', 'circle', 'ellipse', 'spline', 'region', 'line', 'arc']);

function ringArea(pts: readonly Point2D[]): number {
  return Math.abs(polygonArea(pts as Point2D[]));
}

function segmentsCross(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const o = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(a1, a2, b1);
  const d2 = o(a1, a2, b2);
  const d3 = o(b1, b2, a1);
  const d4 = o(b1, b2, a2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** True when ring `inner` lies completely inside ring `outer` (no crossing edges, every vertex inside). */
export function ringInsideRing(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  if (inner.length < 3 || outer.length < 3) return false;
  const ib = bboxFromPoints(inner as Point2D[]);
  const ob = bboxFromPoints(outer as Point2D[]);
  if (ib.minX < ob.minX || ib.maxX > ob.maxX || ib.minY < ob.minY || ib.maxY > ob.maxY) return false;
  for (const p of inner) if (!pointInPolygon(p, outer)) return false;
  for (let i = 0; i < inner.length; i++) {
    const a1 = inner[i];
    const a2 = inner[(i + 1) % inner.length];
    for (let j = 0; j < outer.length; j++) {
      if (segmentsCross(a1, a2, outer[j], outer[(j + 1) % outer.length])) return false;
    }
  }
  return true;
}

function fail(pickedId: string, problem: NestRemnantProblem, extra: Partial<NestRemnantFail> = {}): NestRemnantFail {
  return { ok: false, pickedId, problem, ...extra };
}

/** Outer ring + its own inner rings for the picked entity, or the reason it cannot be a remnant. */
function pickedOutline(
  doc: CadDocument,
  ent: CadEntity,
): { outer: Point2D[]; ownHoles: Point2D[][]; curvePad: number; ids: string[] } | NestRemnantFail {
  const mm = UNIT_TO_MM[doc.settings.units] ?? 1;
  if (ent.type === 'region') {
    const loops = ent.loops.filter((l) => l.length >= 3);
    if (loops.length === 0) return fail(ent.id, 'too-small');
    const outer = loops.reduce((best, l) => (ringArea(l) > ringArea(best) ? l : best), loops[0]);
    const ownHoles = loops.filter((l) => l !== outer && ringInsideRing(l, outer));
    return { outer, ownHoles, curvePad: 0, ids: [ent.id] };
  }
  if (ent.type === 'polyline' && !ent.closed && ent.vertices.length >= 2) {
    const gap = dist(ent.vertices[0], ent.vertices[ent.vertices.length - 1]);
    if (gap > Math.max(1e-3, 0.05 / mm)) {
      return ent.vertices.length >= 3
        ? fail(ent.id, 'open', { gap, fix: { kind: 'close-polyline', entityId: ent.id } })
        : fail(ent.id, 'open', { gap });
    }
  }
  // LINE / ARC outlines are chained with the other loose segments of the drawing, exactly as NEST does for parts.
  const chainIds =
    ent.type === 'line' || ent.type === 'arc' || (ent.type === 'polyline' && !ent.closed)
      ? doc.entities
          .filter((e) => e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed))
          .map((e) => e.id)
      : [ent.id];
  const ex = extractNestableParts(doc, chainIds, {
    groupHoles: false,
    autoChainOpenContours: true,
    resolveBlocks: false,
    excludeNonCuttingLayers: false,
    attachMarkings: false,
  });
  const part = ex.parts.find((p) => p.sourceEntityIds.includes(ent.id));
  if (part) return { outer: part.outerPolygon, ownHoles: [], curvePad: part.curvePad, ids: [...part.sourceEntityIds] };
  const skip = ex.skipped.find((s) => s.entityId === ent.id);
  if (skip && /self-intersect/i.test(skip.reason)) return fail(ent.id, 'self-intersecting');
  if (skip && /degenerate|zero/i.test(skip.reason)) return fail(ent.id, 'too-small');
  return fail(ent.id, 'open');
}

/**
 * Resolve the picked entity into a remnant sheet. Closed contours of the drawing that lie completely inside the
 * outline are cut-outs (forbidden zones); contours that cross the outline are left alone and can still be nested.
 */
export function resolveNestRemnant(doc: CadDocument, pickedId: string): NestRemnantResolution {
  const ent = doc.entities.find((e) => e.id === pickedId);
  if (!ent || !isEntityVisible(ent, doc)) return fail(pickedId, 'not-found');
  if (isKerfToolpath(ent) || !CONTOUR_TYPES.has(ent.type)) return fail(pickedId, 'not-contour');

  const picked = pickedOutline(doc, ent);
  if ('ok' in picked) return picked;

  const mm = UNIT_TO_MM[doc.settings.units] ?? 1;
  const outerBox = bboxFromPoints(picked.outer);
  const width = outerBox.maxX - outerBox.minX;
  const height = outerBox.maxY - outerBox.minY;
  const grossArea = ringArea(picked.outer);
  if (width * mm < 1 || height * mm < 1 || grossArea * mm * mm < 1) return fail(pickedId, 'too-small');

  const own = new Set(picked.ids);
  const candidateIds: string[] = [];
  for (const e of doc.entities) {
    if (own.has(e.id) || (!CONTOUR_TYPES.has(e.type) && e.type !== 'insert')) continue;
    if (!isEntityVisible(e, doc)) continue;
    candidateIds.push(e.id);
  }
  const holes: Point2D[][] = [...picked.ownHoles];
  let curvePad = picked.curvePad;
  const sourceEntityIds = [...picked.ids];
  if (candidateIds.length > 0) {
    const inner = extractNestableParts(doc, candidateIds, {
      groupHoles: false,
      autoChainOpenContours: true,
      resolveBlocks: true,
      excludeNonCuttingLayers: true,
      attachMarkings: false,
    });
    for (const p of inner.parts) {
      if (p.sourceEntityIds.some((id) => own.has(id))) continue;
      if (!ringInsideRing(p.outerPolygon, picked.outer)) continue;
      holes.push(p.outerPolygon);
      curvePad = Math.max(curvePad, p.curvePad);
      for (const id of p.sourceEntityIds) if (!sourceEntityIds.includes(id)) sourceEntityIds.push(id);
    }
  }

  let netArea = grossArea;
  for (const h of holes) netArea -= ringArea(h);
  if (netArea * mm * mm < 1) return fail(pickedId, 'too-small');

  return {
    ok: true,
    pickedId,
    contour: { outer: picked.outer, holes, curvePad, sourceEntityIds },
    sourceEntityIds,
    holeCount: holes.length,
    width,
    height,
    grossArea,
    netArea,
  };
}

/** Rough size of a closed contour (bounding-box area), or 0 when the entity is not a closed contour. */
function closedContourSize(e: CadEntity): number {
  let pts: readonly Point2D[] | null = null;
  if (e.type === 'circle') return 4 * e.radius * e.radius;
  if (e.type === 'ellipse') return 4 * e.rx * e.ry;
  if (e.type === 'region') pts = e.loops.flat();
  else if (e.type === 'polyline' && e.closed) pts = e.vertices;
  else if (e.type === 'spline' && e.closed) pts = e.points;
  if (!pts || pts.length < 3) return 0;
  const b = bboxFromPoints(pts as Point2D[]);
  return (b.maxX - b.minX) * (b.maxY - b.minY);
}

/**
 * Noun-first: the remnant among the selected objects is the largest closed contour. When nothing selected is
 * closed, the first selected contour is returned so the dialog can explain what is wrong with it.
 */
export function pickRemnantFromSelection(doc: CadDocument, selectedIds: Iterable<string>): string | null {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  let bestId: string | null = null;
  let bestSize = 0;
  let firstContour: string | null = null;
  for (const id of selectedIds) {
    const e = byId.get(id);
    if (!e || isKerfToolpath(e) || !CONTOUR_TYPES.has(e.type)) continue;
    firstContour ??= id;
    const size = closedContourSize(e);
    if (size > bestSize) {
      bestSize = size;
      bestId = id;
    }
  }
  return bestId ?? firstContour;
}

/** The 1-click repair for an open remnant polyline: close it with a straight segment (one Undo step). */
export function closeRemnantPolyline(doc: CadDocument, entityId: string): CadDocument {
  return {
    ...doc,
    entities: doc.entities.map((e) => (e.id === entityId && e.type === 'polyline' ? { ...e, closed: true } : e)),
    modifiedAt: new Date().toISOString(),
  };
}
