import { includedKerf, isKerfToolpath, nestSourceIds } from './kerfSources';
import {
  KERF_MATCH_TOL_MM,
  kerfMatchTolerance,
  kerfPathGeometryMatches,
  kerfWidthMatches,
} from './kerfValidation';
export { KERF_MATCH_TOL_MM, kerfMatchTolerance, kerfPathGeometryMatches, kerfWidthMatches };
import {
  add,
  arcSweepCCW,
  angleBetweenPoints,
  bboxFromPoints,
  closestPointOnArc,
  decomposePolyline,
  dist,
  distPointToSegment,
  isAngleOnArc,
  isFullEllipseSweep,
  len,
  normalizeAngle,
  perp,
  Point2D,
  pointInPolygon,
  polygonArea,
  PolylinePiece,
  PolylineVertex,
  pt,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
  samplePolyline,
  scale,
  sub,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  createId,
  isEntityLocked,
  isEntityVisible,
  makeBaseProps,
  NON_PART_LAYER_RE,
  PolylineEntity,
  resolveInsertEntities,
  sampleSplineEntity,
  translateEntity,
  isDrawingNoteLayer,
} from '@core/index';
import { isEngraveLayerName, isMarkLayerName } from '../laser/layerRoles';
import { nestSheetKey, nestSheetNumbers } from './nestSheetCut';
import {
  chainLooseEntitiesStrict,
  defaultChainTolerance,
  smallConvexHull,
  type ChainedOpenIssue,
  type ChainedOpenIssueKind,
  type ChainedOpenLoop,
} from './nestingEngine';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

/** Signed polygon area (>0 CCW, <0 CW), shifted to pts[0] for large-coordinate precision */
function signedPolygonArea(pts: readonly Point2D[]): number {
  if (pts.length < 3) return 0;
  const ox = pts[0].x;
  const oy = pts[0].y;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += (a.x - ox) * (b.y - oy) - (b.x - ox) * (a.y - oy);
  }
  return sum * 0.5;
}

function dedupeRing(pts: Point2D[], tol = 1e-6): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || dist(out[out.length - 1], p) > tol) out.push(p);
  }
  while (out.length > 2 && dist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

function entityToClosedPoints(ent: CadEntity): Point2D[] | null {
  if (ent.type === 'circle') {
    return sampleArc(
      { center: ent.center, radius: ent.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
      48,
    ).slice(0, -1);
  }
  if (
    ent.type === 'ellipse' &&
    (ent.startAngle === undefined ||
      ent.endAngle === undefined ||
      Math.abs(ent.endAngle - ent.startAngle) < 1e-6 ||
      Math.abs(Math.abs(ent.endAngle - ent.startAngle) - Math.PI * 2) < 1e-3)
  ) {
    return dedupeRing(sampleEllipse(ent, 72));
  }
  if (
    ent.type === 'polyline' &&
    ent.vertices.length >= 2 &&
    (ent.closed || dist(ent.vertices[0], ent.vertices[ent.vertices.length - 1]) < 1e-3)
  ) {
    const pts = dedupeRing(samplePolyline(ent.vertices, true));
    return pts.length >= 3 ? pts : null;
  }
  if (ent.type === 'spline' && ent.closed && ent.points.length >= 3) {
    const pts = dedupeRing(sampleSplineEntity(ent, 48));
    return pts.length >= 3 ? pts : null;
  }
  return null;
}

/** Chord length whose sagitta on radius r equals tol. */
function chordForSagitta(r: number, tol: number): number {
  // A circle smaller than the tolerance is within tolerance of any chord (exact-fit micro paths): never oversample it
  if (tol >= r) return Math.max(1e-9, 2 * r);
  return Math.max(1e-9, 2 * Math.sqrt(Math.max(0, 2 * r * tol - tol * tol)));
}

/** Points along polyline pieces with arcs sampled finely enough that no chord strays more than `tol` from the true arc. */
function samplePolylineFine(vertices: readonly PolylineVertex[], closed: boolean, tol: number): Point2D[] {
  const pieces = decomposePolyline(vertices, closed);
  if (pieces.length === 0) return vertices.map((v) => pt(v.x, v.y));
  const pts: Point2D[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const pc = pieces[i];
    if (pc.kind === 'line') {
      if (i === 0) pts.push(pc.p1);
      pts.push(pc.p2);
    } else {
      const arcPts = sampleArc(pc.arc, chordForSagitta(pc.arc.radius, tol), 4);
      for (let j = i === 0 ? 0 : 1; j < arcPts.length; j++) pts.push(arcPts[j]);
    }
  }
  return pts;
}

type CamEllipse = Extract<CadEntity, { type: 'ellipse' }>;
type CamSpline = Extract<CadEntity, { type: 'spline' }>;

function isFullCamEllipse(ent: CamEllipse): boolean {
  const start = ent.startAngle ?? 0;
  const end = ent.endAngle ?? 2 * Math.PI;
  return isFullEllipseSweep(start, end, 1e-9) || Math.abs(end - start) < 1e-12;
}

function sampleCamEllipse(ent: CamEllipse, tol: number): Point2D[] {
  const radius = Math.max(ent.rx, ent.ry);
  const sweep = isFullCamEllipse(ent) ? 2 * Math.PI : arcSweepCCW(ent.startAngle ?? 0, ent.endAngle ?? 2 * Math.PI);
  // An ellipse is an affine image of a circle. Scaling the sagitta by the larger semiaxis bounds the chord error.
  const step = radius > tol ? 4 * Math.asin(Math.sqrt(tol / (2 * radius))) : Math.PI / 4;
  return sampleEllipticalArc(ent, Math.min(20000, Math.max(8, Math.ceil(sweep / step))));
}

function sampleCamSpline(ent: CamSpline, tol: number): Point2D[] {
  let points: Point2D[] = [];
  for (let segs = 32; segs <= 1024; segs *= 2) {
    points = sampleSplineEntity(ent, segs);
    let deviation = 0;
    for (let k = 1; k < points.length - 1; k += 2) {
      deviation = Math.max(deviation, distPointToSegment(points[k], points[k - 1], points[k + 1]));
    }
    if (deviation <= tol) break;
  }
  return points;
}

/** CAM-grade ring with physical chord and endpoint tolerances, regardless of the drawing units. */
export function camClosedRing(ent: CadEntity, doc: CadDocument): Point2D[] | null {
  const tol = camChordTol(doc);
  if (ent.type === 'circle') {
    return sampleArc(
      { center: ent.center, radius: ent.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
      chordForSagitta(ent.radius, tol),
      ent.radius <= tol ? 8 : 48,
    ).slice(0, -1);
  }
  if (
    ent.type === 'polyline' &&
    ent.vertices.length >= 2 &&
    (ent.closed || dist(ent.vertices[0], ent.vertices[ent.vertices.length - 1]) <= 0.001 / (UNIT_TO_MM[doc.settings.units] ?? 1))
  ) {
    const pts = dedupeRing(samplePolylineFine(ent.vertices, true, tol));
    return pts.length >= 3 ? pts : null;
  }
  if (ent.type === 'ellipse' && isFullCamEllipse(ent)) {
    return dedupeRing(sampleCamEllipse(ent, tol));
  }
  if (ent.type === 'spline' && ent.closed && ent.points.length >= 3) {
    const ring = dedupeRing(sampleCamSpline(ent, tol));
    return ring.length >= 3 ? ring : null;
  }
  return null;
}

/**
 * Curves of a laser / plasma SVG cut file as polylines within the 0.002 mm CAM chord tolerance (the general SVG
 * exporter flattens arcs coarsely — on a 500 mm radius that is ~0.6 mm, more than a laser kerf). Circles and lines
 * stay native. Closed curves stay closed.
 */
export function densifyCurvesForCutFile(doc: CadDocument, entities: readonly CadEntity[]): CadEntity[] {
  // Allow for rounding when the cut file serializes the vertices.
  const tol = camChordTol(doc) * 0.99;
  // Some curves become new polylines without their source metadata.
  const paths = doc.isoLinks?.length ? entities.filter(e => !e.isoLinkId) : entities;
  return paths.map((e): CadEntity => {
    const asPoly = (pts: Point2D[], closed: boolean): CadEntity =>
      ({ ...makeBaseProps(doc), id: e.id, layer: e.layer, color: e.color, type: 'polyline', closed, vertices: pts.map((p) => ({ x: p.x, y: p.y })) }) as CadEntity;
    if (e.type === 'polyline' && e.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-9)) {
      const pts = samplePolylineFine(e.vertices, e.closed, tol);
      return asPoly(e.closed ? dedupeRing(pts) : pts, e.closed);
    }
    if (e.type === 'arc') {
      return asPoly(sampleArc(e, chordForSagitta(e.radius, tol), 8), false);
    }
    if (e.type === 'ellipse' || (e.type === 'spline' && e.points.length >= 2)) {
      const closed = e.type === 'ellipse' ? isFullCamEllipse(e) : e.closed;
      const points = e.type === 'ellipse' ? sampleCamEllipse(e, tol) : sampleCamSpline(e, tol);
      return asPoly(closed ? dedupeRing(points) : points, closed);
    }
    return e;
  });
}

/** 0.002 mm in document units: the chord tolerance used when sampling curves for CAM. */
function camChordTol(doc: CadDocument): number {
  return 0.002 / (UNIT_TO_MM[doc.settings.units] ?? 1);
}

function segmentsIntersectInclusive(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, eps = 1e-9): boolean {
  const orient = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const onSeg = (p: Point2D, q: Point2D, r: Point2D) =>
    q.x <= Math.max(p.x, r.x) + eps &&
    q.x >= Math.min(p.x, r.x) - eps &&
    q.y <= Math.max(p.y, r.y) + eps &&
    q.y >= Math.min(p.y, r.y) - eps;

  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);

  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) {
    return true;
  }
  if (Math.abs(o1) <= eps && onSeg(a1, b1, a2)) return true;
  if (Math.abs(o2) <= eps && onSeg(a1, b2, a2)) return true;
  if (Math.abs(o3) <= eps && onSeg(b1, a1, b2)) return true;
  if (Math.abs(o4) <= eps && onSeg(b1, a2, b2)) return true;
  return false;
}

function hasSelfIntersection(pts: readonly Point2D[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i], a2 = pts[(i + 1) % n];
    const minX = Math.min(a1.x, a2.x) - 1e-9, maxX = Math.max(a1.x, a2.x) + 1e-9;
    const minY = Math.min(a1.y, a2.y) - 1e-9, maxY = Math.max(a1.y, a2.y) + 1e-9;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j], b2 = pts[(j + 1) % n];
      if (Math.max(b1.x, b2.x) < minX || Math.min(b1.x, b2.x) > maxX || Math.max(b1.y, b2.y) < minY || Math.min(b1.y, b2.y) > maxY) continue;
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

function ringEdgesIntersect(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  const na = a.length;
  const nb = b.length;
  for (let i = 0; i < na; i++) {
    const a1 = a[i], a2 = a[(i + 1) % na];
    const minX = Math.min(a1.x, a2.x) - 1e-9, maxX = Math.max(a1.x, a2.x) + 1e-9;
    const minY = Math.min(a1.y, a2.y) - 1e-9, maxY = Math.max(a1.y, a2.y) + 1e-9;
    for (let j = 0; j < nb; j++) {
      const b1 = b[j], b2 = b[(j + 1) % nb];
      if (Math.max(b1.x, b2.x) < minX || Math.min(b1.x, b2.x) > maxX || Math.max(b1.y, b2.y) < minY || Math.min(b1.y, b2.y) > maxY) continue;
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/** Strict part-in-part containment (no edge crossings or touching): the ONE rule CAM and the cut list share. */
export function ringStrictlyInside(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  if (inner.length < 3 || outer.length < 3) return false;
  // A contour that crosses or touches the outer boundary is NOT a strict interior hole!
  if (ringEdgesIntersect(inner, outer)) return false;
  // By the Jordan Curve Theorem, for simple non-crossing rings, ALL vertices inside `outer`
  // (plus an edge midpoint to reject degenerate collinear overlap) guarantees strict containment
  // even for concave/U-shaped rings whose vertex average falls outside the ring!
  for (const p of inner) {
    if (!pointInPolygon(p, outer)) return false;
  }
  const mid0 = pt((inner[0].x + inner[1].x) * 0.5, (inner[0].y + inner[1].y) * 0.5);
  return pointInPolygon(mid0, outer);
}

// ============================================================================
// Shared part / hole classification for KERFCOMP, DOGBONE, CUTLIST and the CNC / CAM Studio
// ============================================================================

/** Layer that receives kerf-compensated toolpaths, so the design outlines stay untouched and are never cut twice. */
export const CAM_KERF_LAYER = 'CAM_KERF';

/**
 * Layers that never hold parts (title blocks, construction / centre lines, annotations…). Deliberately NOT
 * FRAME / STOCK / SHEET / BORDER: woodworkers draw real parts (face frames, stock panels) on such layers.
 */
export const CAM_NON_PART_LAYER_RE = NON_PART_LAYER_RE;

/** Shared marking / engraving layer recognizer (same fixed rules as Laser Clean / cutPathCheck, no new word list). */
export const isCamMarkingLayer = (name: string): boolean => isMarkLayerName(name) || isEngraveLayerName(name);

/** True for open cuttable curve geometry (used for marking-only selection & skipped-marking reporting). */
function isCamOpenGeometry(ent: CadEntity): boolean {
  return (
    ent.type === 'line' ||
    ent.type === 'arc' ||
    ent.type === 'ellipse' ||
    (ent.type === 'polyline' && !ent.closed) ||
    (ent.type === 'spline' && !ent.closed)
  );
}

/** True for marking / engraving geometry (packed nest markings, laser marking/engraving layers, or engraving strokes). */
export function isCamMarkingEntity(ent: CadEntity): boolean {
  return Boolean(ent.nestCopy?.mark || isCamMarkingLayer(ent.layer) || (ent.type === 'polyline' && ent.engravingStroke));
}

/**
 * Single shared strict rule for whether CNC / CAM includes marking / engraving entities from a selection:
 * returns `true` ONLY when `selectedIds` is non-empty, contains at least one printable cuttable marking path,
 * AND EVERY visible selected entity (checked BEFORE any CAM-suitability, reference-layer, or printability filter)
 * is a directly cuttable marking / engraving entity.
 * Any visible `insert` (regardless of content or layer, because CAM never cuts block children directly) and any
 * other non-marking entity — including `xref`, `text` (on `0` or `TEXT`), `mtext`, `hatch` (on `0` or `HATCH`),
 * `dimension` (on `0` or `DIMENSIONS`), `image`, `donut`, `region`, `point`, normal contours on non-printable
 * (`printable: false`) or locked layers, `DEFPOINTS`, or unknown types — returns `false`.
 */
export function selectionIsMarkingOnly(
  doc: CadDocument,
  selectedIds: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean {
  if (!selectedIds) return false;
  const ids: ReadonlySet<string> = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
  if (ids.size === 0) return false;
  const layerPrintable = new Map(doc.layers.map((l) => [l.name, l.printable !== false]));
  let hasMarking = false;
  for (const e of doc.entities) {
    if (!ids.has(e.id)) continue;
    if (!isEntityVisible(e, doc)) continue;
    if (e.camKerf || e.type === 'insert') return false;
    if (!isCamMarkingEntity(e)) return false;
    if (layerPrintable.get(e.layer) !== false && (camClosedRing(e, doc) || isCamOpenGeometry(e))) {
      hasMarking = true;
    }
  }
  return hasMarking;
}

/**
 * Explains skipped blocks and marking geometry in a CAM scope:
 * counts visible blocks (`insert`) with visible geometry that CAM cannot cut directly (must be exploded or
 * selected differently), visible marking/engraving geometry left out (grouped by layer) when the selection
 * is not marking-only, and selected TEXT / MTEXT on marking layers: CAM cuts lines only, so that text is never cut
 * (it must become lines first: TXTEXP or engraving text).
 */
export function camSkippedScopeReasons(
  doc: CadDocument,
  scopeIds?: ReadonlySet<string> | readonly string[] | null,
): { blocks: number; markingLayers: Array<{ layer: string; count: number }>; markingTexts: number } {
  const idSet = scopeIds ? (scopeIds instanceof Set ? scopeIds : new Set(scopeIds)) : null;
  const allowMarking = idSet ? selectionIsMarkingOnly(doc, idSet) : false;
  let blocks = 0;
  let markingTexts = 0;
  const markByLayer = new Map<string, number>();
  const recordMark = (c: CadEntity) => {
    if (!isEntityVisible(c, doc) || c.layer.toUpperCase() === 'DEFPOINTS') return;
    if (!isCamMarkingEntity(c)) return;
    if (!(camClosedRing(c, doc) || isCamOpenGeometry(c))) return;
    markByLayer.set(c.layer, (markByLayer.get(c.layer) ?? 0) + 1);
  };
  for (const e of doc.entities) {
    if (idSet && !idSet.has(e.id)) continue;
    if (!isEntityVisible(e, doc)) continue;
    if (idSet && (e.type === 'text' || e.type === 'mtext') && e.layer.toUpperCase() !== 'DEFPOINTS' && isCamMarkingEntity(e)) {
      markingTexts++;
      continue;
    }
    if (e.type === 'insert') {
      const children = resolveInsertEntities(e, doc);
      if (children.some((c) => isEntityVisible(c, doc))) blocks++;
      if (!allowMarking) {
        for (const child of children) recordMark(child);
      }
      continue;
    }
    if (!allowMarking) recordMark(e);
  }
  return {
    blocks,
    markingLayers: [...markByLayer].map(([layer, count]) => ({ layer, count })),
    markingTexts,
  };
}

/** Outlines and marking geometry ignored as cut parts because of their layer or marking flag (DEFPOINTS excluded): say so in the UI. */
export function referenceLayerOutlines(doc: CadDocument): Array<{ layer: string; count: number }> {
  const byLayer = new Map<string, number>();
  const record = (e: CadEntity) => {
    if (e.layer.toUpperCase() === 'DEFPOINTS' || !isEntityVisible(e, doc)) return;
    const isRef = CAM_NON_PART_LAYER_RE.test(e.layer);
    const isMark = isCamMarkingEntity(e);
    if (!isRef && !isMark) return;
    if (isMark ? !(camClosedRing(e, doc) || isCamOpenGeometry(e)) : !camClosedRing(e, doc)) return;
    byLayer.set(e.layer, (byLayer.get(e.layer) ?? 0) + 1);
  };
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    if (e.type === 'insert') {
      for (const child of resolveInsertEntities(e, doc)) record(child);
    } else {
      record(e);
    }
  }
  return [...byLayer].map(([layer, count]) => ({ layer, count }));
}

/** Common sheet goods sizes in mm (4×8 ft, 4×4 ft, 5×10 ft and metric boards); either orientation. */
const STANDARD_SHEETS_MM: ReadonlyArray<readonly [number, number]> = [
  [1220, 2440], [1220, 1220], [1250, 2500], [1500, 3000], [1525, 1525], [1525, 3050], [1830, 2440], [2070, 2800], [1000, 2000],
];

function isStandardSheet(doc: CadDocument, id: string): boolean {
  const ring = contourRingById(doc, id);
  if (!ring) return false;
  const bb = bboxFromPoints(ring);
  const w = bb.maxX - bb.minX;
  const h = bb.maxY - bb.minY;
  if (Math.abs(signedPolygonArea(ring)) < 0.98 * w * h) return false; // a rectangle
  const mm = UNIT_TO_MM[doc.settings.units] ?? 1;
  const a = Math.min(w, h) * mm;
  const b = Math.max(w, h) * mm;
  return STANDARD_SHEETS_MM.some(([s, l]) => Math.abs(a - s) <= s * 0.005 && Math.abs(b - l) <= l * 0.005);
}

/**
 * Outlines that look like a drawn sheet / stock border rather than a part. Everything inside such a border is
 * cut as a hole (smaller, no tabs), so the UI must say so. A top-level outline is flagged when
 *  (a) it encloses a "hole" that has holes of its own (a panel with holes drawn inside the sheet), or
 *  (b) it encloses two or more outlines covering at least a quarter of it (panels on a sheet or offcut — a face
 *      frame matches as well, which is why the UI asks instead of acting), or
 *  (c) it is a standard sheet size (4×8 ft, 2500×1250…) with anything inside.
 * With a scope only the outlines around the scope are considered, plus (d) the scope holds nothing but "holes"
 * (the user picked the panels) of a real size (≥ 5 % of the outline) — a part's own small holes do not count.
 */
export function findLikelySheetBorders(doc: CadDocument, scopeIds?: readonly string[]): string[] {
  const analysis = analyzeCamContours(doc);
  const tree = analysis.tree;
  const children = new Map<string, string[]>();
  for (const [id, node] of tree) if (node.parent) children.set(node.parent, [...(children.get(node.parent) ?? []), id]);
  const areaOf = (id: string) => analysis.contourById.get(id)?.area ?? 0;
  const rootOf = (id: string) => {
    let cur = id;
    while (tree.get(cur)?.parent) cur = tree.get(cur)!.parent!;
    return cur;
  };
  const looksLikeBorder = (root: string) => {
    const kids = children.get(root) ?? [];
    if (kids.length === 0) return false;
    if (kids.some((k) => (children.get(k) ?? []).length > 0)) return true;
    // (b) also offcuts / small stock: a missed border makes every part inside it undersized. A face frame with
    // openings matches too, so the UI only ASKS ("if it is a sheet border — not a part with openings…").
    if (kids.length >= 2 && kids.reduce((s, k) => s + areaOf(k), 0) >= 0.25 * areaOf(root)) return true;
    return isStandardSheet(doc, root);
  };
  const inScope = scopeIds && scopeIds.length > 0 ? resolveCamContourIds(doc, scopeIds) : null;
  const roots = inScope && inScope.length > 0
    ? [...new Set(inScope.map(rootOf))]
    : [...tree].filter(([, n]) => n.depth === 0).map(([id]) => id);
  const borders = new Set(roots.filter(looksLikeBorder));
  if (inScope && inScope.length > 0 && inScope.every((id) => tree.get(id)!.depth % 2 === 1)) {
    for (const id of inScope) {
      const root = rootOf(id);
      if (root !== id && (areaOf(id) >= 0.05 * areaOf(root) || isStandardSheet(doc, root))) borders.add(root);
    }
  }
  return [...borders];
}

/**
 * Move outlines to the non-printing DEFPOINTS layer (reusing an existing one whatever its case, created when
 * missing) so they stop counting as parts. Outlines on locked layers are left alone.
 */
export function moveToDefpoints(doc: CadDocument, ids: readonly string[]): CadDocument {
  const analysis = analyzeCamContours(doc);
  const expanded: string[] = [];
  for (const id of ids) {
    const c = analysis.contourById.get(id);
    if (c) expanded.push(...c.sourceEntityIds);
    else expanded.push(id);
  }
  const locked = new Set(doc.layers.filter((l) => l.locked).map((l) => l.name));
  const idSet = new Set(expanded.filter((id) => {
    const e = doc.entities.find((x) => x.id === id);
    return e && !locked.has(e.layer);
  }));
  if (idSet.size === 0) return doc;
  const existing = doc.layers.find((l) => l.name.toUpperCase() === 'DEFPOINTS');
  const base = doc.layers[0];
  const name = existing?.name ?? 'DEFPOINTS';
  return {
    ...doc,
    layers: existing || !base ? doc.layers : [...doc.layers, { ...base, name, printable: false, locked: false, visible: true, frozen: false, description: 'Sheet frames and reference geometry (never cut)' }],
    entities: doc.entities.map((e) => (idSet.has(e.id) ? { ...e, layer: name } : e)),
  };
}

// Keep the original remnant untouched. Its boundary is stock only while the drawing holds the nest.
const remnantCache = new WeakMap<CadDocument, Set<string>>();
/** Sheet frames, labels and the remnant a nest was laid on: stock, never a part. Shared by CAM and Laser Clean. */
export function isNestStock(doc: CadDocument, ent: CadEntity): boolean {
  if (ent.nestCopy) return ent.nestCopy.role === 'sheet';
  let stock = remnantCache.get(doc);
  if (!stock) {
    stock = new Set<string>();
    const runs = new Set<string>();
    for (const { nestCopy: tag } of doc.entities) {
      if (!tag?.remnantIds || runs.has(tag.run)) continue;
      runs.add(tag.run);
      for (const id of tag.remnantIds) stock.add(id);
    }
    remnantCache.set(doc, stock);
  }
  return stock.has(ent.id);
}

/**
 * True for geometry that can be a real part outline: visible, printable, not a sheet frame (DEFPOINTS),
 * not a kerf toolpath, and (unless `allowMarking` is set for explicit user selection) not marking/engraving geometry.
 */
export function isCamPartCandidate(doc: CadDocument, ent: CadEntity, allowMarking = false): boolean {
  const layer = ent.layer.toUpperCase();
  if (ent.isoLinkId || isKerfToolpath(ent) || CAM_NON_PART_LAYER_RE.test(layer)) return false;
  // Keep the reserved layer out of raw CAM jobs, but honour a real contour packed on its original layer.
  if (layer === CAM_KERF_LAYER && ent.nestCopy?.role !== 'part') return false;
  // The original remnant's boundary is stock while the drawing holds the nest.
  if (isNestStock(doc, ent)) return false;
  // Marking packed by 2D Nesting or placed on a laser marking / engraving layer is never cut automatically;
  // only a marking-only user selection (`allowMarking = true`) cuts / engraves it deliberately.
  if (!allowMarking && isCamMarkingEntity(ent)) {
    return false;
  }
  if (!isEntityVisible(ent, doc)) return false;
  const lay = doc.layers.find((l) => l.name === ent.layer);
  return !lay || lay.printable !== false;
}

// A packed outline can be a hole only inside another contour on its own sheet.
function canEnclose(outer: CadEntity, inner: CadEntity): boolean {
  const tag = inner.nestCopy;
  if (tag?.role !== 'part') return true;
  const parent = outer.nestCopy;
  return parent?.role === 'part' && parent.run === tag.run && parent.sheet === tag.sheet;
}

interface ClassifiedRing {
  spans?: ChainedOpenLoop['spans'];
  id: string;
  sourceEntityIds: string[];
  chained: boolean;
  entity: CadEntity;
  layer: string;
  color: string;
  ring: Point2D[];
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function toClassifiedRing(ent: CadEntity, doc: CadDocument): ClassifiedRing | null {
  // CAM-precision ring: a hole close to a big curved edge must not cross a coarse chord and become a "part"
  const ring = camClosedRing(ent, doc);
  if (!ring) return null;
  const bb = bboxFromPoints(ring);
  return {
    id: ent.id,
    sourceEntityIds: [ent.id],
    chained: false,
    entity: ent,
    layer: ent.layer,
    color: ent.color,
    ring,
    area: Math.abs(signedPolygonArea(ring)),
    minX: bb.minX,
    minY: bb.minY,
    maxX: bb.maxX,
    maxY: bb.maxY,
  };
}

export interface ContourNode {
  /** 0 = part outline, 1 = hole / pocket, 2 = island part inside a hole, … */
  depth: number;
  /** Smallest closed contour that contains this one (null for top-level parts). */
  parent: string | null;
}

export interface CamContour {
  spans?: ChainedOpenLoop['spans'];
  /** Stable deterministic contour ID (`ent.id` for single closed entities, `chain:${firstId}` for multi-piece). */
  id: string;
  /** Original entity IDs in `doc.entities` that form this contour (each piece is used in at most one contour). */
  sourceEntityIds: string[];
  /** True when assembled from loose pieces (or a single open piece closed within nesting's 0.05 mm tolerance). */
  chained: boolean;
  /** Entity used for offsetting and G-code: original entity for single closed objects, virtual closed polyline (with exact bulges) for chained contours. */
  entity: CadEntity;
  layer: string;
  color: string;
  ring: Point2D[];
  area: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  depth: number;
  parent: string | null;
}

export type CamContourIssueKind = ChainedOpenIssueKind;

export interface CamContourIssue {
  kind: CamContourIssueKind;
  entityIds: string[];
  /** Coordinates of open endpoints, branch junctions, duplicate edges, or self-intersections (in document units). */
  points: Point2D[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** Closed contours enclosed by this broken contour and therefore held back so no hole is treated as an outer outline. */
  blockedContourIds: string[];
}

export interface CamContourAnalysis {
  contours: CamContour[];
  contourById: Map<string, CamContour>;
  /** Maps EVERY member entity ID of a valid contour to that contour. */
  contourByEntityId: Map<string, CamContour>;
  tree: Map<string, ContourNode>;
  issues: CamContourIssue[];
  /** Closed contour IDs whose parity (outer vs hole) cannot be trusted because a broken contour surrounds them. */
  blockedContourIds: Set<string>;
  /** All loose entity IDs belonging to unclosed / branched / duplicate / self-intersecting issues. */
  issueEntityIds: Set<string>;
}

/** Pick a guaranteed interior point of a simple closed ring. */
function interiorPointOfRing(ring: readonly Point2D[], bb: { minX: number; minY: number; maxX: number; maxY: number }): Point2D {
  const center = pt((bb.minX + bb.maxX) * 0.5, (bb.minY + bb.maxY) * 0.5);
  if (pointInPolygon(center, ring)) return center;
  const w = bb.maxX - bb.minX;
  const h = bb.maxY - bb.minY;
  for (let ix = 1; ix <= 5; ix++) {
    const x = bb.minX + (w * ix) / 6;
    for (let iy = 1; iy <= 5; iy++) {
      const p = pt(x, bb.minY + (h * iy) / 6);
      if (pointInPolygon(p, ring)) return p;
    }
  }
  return center;
}

/** Total angular coverage in [0, 2π] subtended around `origin` by a set of polylines. */
function angularCoverageAround(origin: Point2D, polylines: readonly (readonly Point2D[])[]): number {
  const intervals: Array<[number, number]> = [];
  const addInterval = (a: number, b: number) => {
    let lo = a;
    let hi = b;
    if (hi < lo) {
      const tmp = lo;
      lo = hi;
      hi = tmp;
    }
    if (hi - lo <= Math.PI) {
      intervals.push([lo, hi]);
    } else {
      intervals.push([-Math.PI, lo]);
      intervals.push([hi, Math.PI]);
    }
  };
  for (const poly of polylines) {
    for (let i = 0; i + 1 < poly.length; i++) {
      const p1 = poly[i];
      const p2 = poly[i + 1];
      if (dist(p1, p2) <= 1e-12) continue;
      const a1 = Math.atan2(p1.y - origin.y, p1.x - origin.x);
      const a2 = Math.atan2(p2.y - origin.y, p2.x - origin.x);
      addInterval(a1, a2);
    }
  }
  if (intervals.length === 0) return 0;
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curLo = intervals[0][0];
  let curHi = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    const [lo, hi] = intervals[i];
    if (lo <= curHi + 1e-9) {
      if (hi > curHi) curHi = hi;
    } else {
      total += curHi - curLo;
      curLo = lo;
      curHi = hi;
    }
  }
  total += curHi - curLo;
  return total;
}

function ringCrossesPolylines(ring: readonly Point2D[], polylines: readonly (readonly Point2D[])[]): boolean {
  const n = ring.length;
  for (const poly of polylines) {
    for (let j = 0; j + 1 < poly.length; j++) {
      const b1 = poly[j];
      const b2 = poly[j + 1];
      const bMinX = Math.min(b1.x, b2.x) - 1e-9;
      const bMaxX = Math.max(b1.x, b2.x) + 1e-9;
      const bMinY = Math.min(b1.y, b2.y) - 1e-9;
      const bMaxY = Math.max(b1.y, b2.y) + 1e-9;
      for (let i = 0; i < n; i++) {
        const a1 = ring[i];
        const a2 = ring[(i + 1) % n];
        if (Math.max(a1.x, a2.x) < bMinX || Math.min(a1.x, a2.x) > bMaxX || Math.max(a1.y, a2.y) < bMinY || Math.min(a1.y, a2.y) > bMaxY) continue;
        if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
      }
    }
  }
  return false;
}

const camContourAnalysisMemo = new WeakMap<CadDocument, CamContourAnalysis>();

/**
 * Unified CAM contour analysis for the WHOLE drawing (KERFCOMP, DOGBONE, holding tabs, GCODEOUT, simulation & laser-kerf):
 * - Reuses Nesting's exact loose-piece chaining (`chainLooseEntitiesStrict`, 0.05 mm tolerance) for LINE, ARC, open POLYLINE,
 *   elliptical ARC, and open SPLINE entities without modifying originals.
 * - Computes even-odd outer / hole / island depth across mixed closed + loose contours (each piece used at most once).
 * - Never guesses at branches or duplicate lines, reports every unclosed / branched / duplicate contour with coordinates,
 *   and holds back any closed contour enclosed by a broken contour so no hole is ever treated as an outer outline.
 */
export function analyzeCamContours(doc: CadDocument): CamContourAnalysis {
  const hit = camContourAnalysisMemo.get(doc);
  if (hit) return hit;

  const rings: ClassifiedRing[] = [];
  const looseEntities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (!isCamPartCandidate(doc, e)) continue;
    const r = toClassifiedRing(e, doc);
    if (r && r.area > 0) {
      rings.push(r);
    } else if (
      e.type === 'line' ||
      e.type === 'arc' ||
      (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) ||
      (e.type === 'ellipse' && !isFullCamEllipse(e)) ||
      (e.type === 'spline' && !e.closed && e.points.length >= 2)
    ) {
      looseEntities.push(e);
    }
  }

  let rawIssues: ChainedOpenIssue[] = [];
  if (looseEntities.length > 0) {
    const reliefs = new Map<string, NonNullable<CadEntity['camDogbone']>>();
    for (const e of looseEntities) if (e.camDogbone) reliefs.set(e.id, e.camDogbone);
    const chained = chainLooseEntitiesStrict(looseEntities, doc, {
      tolerance: defaultChainTolerance(doc.settings.units),
      curveChordTol: camChordTol(doc),
    });
    for (const loop of chained.loops) {
      const bb = bboxFromPoints(loop.ring);
      // Separate groups may share a relieved loop. Keep the bit check on the virtual outline too.
      const relief = reliefs.size ? reliefs.get(loop.sourceEntityIds.find(id => reliefs.has(id)) ?? '') : undefined;
      rings.push({
        id: loop.id,
        spans: loop.spans,
        sourceEntityIds: loop.sourceEntityIds,
        chained: true,
        entity: relief ? { ...loop.polyline, camDogbone: relief } : loop.polyline,
        layer: loop.layer,
        color: loop.color,
        ring: loop.ring,
        area: loop.area,
        minX: bb.minX,
        minY: bb.minY,
        maxX: bb.maxX,
        maxY: bb.maxY,
      });
    }
    rawIssues = chained.issues;
  }

  // Sort by area descending so any enclosing contour precedes its children
  rings.sort((a, b) => b.area - a.area);
  const parentIdx = new Int32Array(rings.length).fill(-1);
  const depthByIdx = new Int32Array(rings.length).fill(0);
  for (let i = 0; i < rings.length; i++) {
    const c = rings[i];
    let parent = -1;
    for (let j = i - 1; j >= 0; j--) {
      const o = rings[j];
      if (o.area <= c.area) continue;
      if (c.minX < o.minX || c.maxX > o.maxX || c.minY < o.minY || c.maxY > o.maxY) continue;
      if (!canEnclose(o.entity, c.entity)) continue;
      if (ringStrictlyInside(c.ring, o.ring) && (parent < 0 || o.area < rings[parent].area)) parent = j;
    }
    parentIdx[i] = parent;
    depthByIdx[i] = parent >= 0 ? depthByIdx[parent] + 1 : 0;
  }

  const issues: CamContourIssue[] = rawIssues.map((ri) => ({
    kind: ri.kind,
    entityIds: ri.entityIds,
    points: ri.points,
    bbox: ri.bbox,
    blockedContourIds: [],
  }));
  const blockedByIssue = new Int32Array(rings.length).fill(-1);

  if (rawIssues.length > 0 && rings.length > 0) {
    const issueMeta = rawIssues.map((ri) => {
      const allPts: Point2D[] = [];
      for (const poly of ri.edgePolylines) for (const p of poly) allPts.push(p);
      const hull = allPts.length >= 3 ? smallConvexHull(allPts) : [];
      const gapPoly = ri.openChainPts ? dedupeRing(ri.openChainPts) : null;
      const gapArea = gapPoly && gapPoly.length >= 3 ? Math.abs(signedPolygonArea(gapPoly)) : 0;
      return { ri, hull, gapPoly: gapPoly && gapPoly.length >= 3 ? gapPoly : null, gapArea };
    });

    for (let i = 0; i < rings.length; i++) {
      // Propagate block from an already-blocked parent contour (descendant parity depends on parent parity)
      const pIdx = parentIdx[i];
      if (pIdx >= 0 && blockedByIssue[pIdx] >= 0) {
        blockedByIssue[i] = blockedByIssue[pIdx];
        issues[blockedByIssue[i]].blockedContourIds.push(rings[i].id);
        continue;
      }
      const c = rings[i];
      const cPt = interiorPointOfRing(c.ring, c);
      const parentRing = pIdx >= 0 ? rings[pIdx] : null;
      let hitIssue = -1;

      for (let k = 0; k < issueMeta.length; k++) {
        const im = issueMeta[k];
        const ib = im.ri.bbox;
        if (c.minX <= ib.minX || c.maxX >= ib.maxX || c.minY <= ib.minY || c.maxY >= ib.maxY) continue;
        // If c has a valid closed parent, only an issue INSIDE that same parent can alter c's parity
        if (parentRing) {
          if (ib.minX < parentRing.minX || ib.maxX > parentRing.maxX || ib.minY < parentRing.minY || ib.maxY > parentRing.maxY) continue;
          const samplePt = im.ri.edgePolylines[0]?.[0];
          if (samplePt && !pointInPolygon(samplePt, parentRing.ring)) continue;
        }
        if (ringCrossesPolylines(c.ring, im.ri.edgePolylines)) continue;
        if (im.gapPoly) {
          if (im.gapArea > c.area && ringStrictlyInside(c.ring, im.gapPoly) && angularCoverageAround(cPt, im.ri.edgePolylines) >= Math.PI * 1.1) {
            hitIssue = k;
            break;
          }
        } else if (im.hull.length >= 3) {
          if (ringStrictlyInside(c.ring, im.hull) && angularCoverageAround(cPt, im.ri.edgePolylines) >= Math.PI * 1.5) {
            hitIssue = k;
            break;
          }
        }
      }

      // Multi-gap broken contour check (e.g. 4 disconnected lines with gaps at 2-4 corners surrounding a hole)
      if (hitIssue < 0 && depthByIdx[i] % 2 === 0 && rawIssues.length >= 2) {
        const cW = c.maxX - c.minX;
        const cH = c.maxY - c.minY;
        const maxGap = Math.max(5 / (UNIT_TO_MM[doc.settings.units] ?? 1), Math.max(cW, cH) * 0.25);
        const openIdxs: number[] = [];
        for (let k = 0; k < issueMeta.length; k++) {
          const ri = issueMeta[k].ri;
          if (ri.kind !== 'open') continue;
          if (parentRing) {
            const ib = ri.bbox;
            if (ib.minX < parentRing.minX || ib.maxX > parentRing.maxX || ib.minY < parentRing.minY || ib.maxY > parentRing.maxY) continue;
          }
          // Must not lie inside c or cross c
          const p0 = ri.edgePolylines[0]?.[0];
          if (!p0 || pointInPolygon(p0, c.ring) || ringCrossesPolylines(c.ring, ri.edgePolylines)) continue;
          openIdxs.push(k);
        }
        if (openIdxs.length >= 2) {
          // Cluster open issues whose open endpoints are within `maxGap` of each other
          const used = new Uint8Array(openIdxs.length);
          for (let a = 0; a < openIdxs.length && hitIssue < 0; a++) {
            if (used[a]) continue;
            const cluster = [a];
            used[a] = 1;
            for (let qi = 0; qi < cluster.length; qi++) {
              const ca = issueMeta[openIdxs[cluster[qi]]].ri;
              for (let b = 0; b < openIdxs.length; b++) {
                if (used[b]) continue;
                const cb = issueMeta[openIdxs[b]].ri;
                if (ca.points.some((pa) => cb.points.some((pb) => dist(pa, pb) <= maxGap))) {
                  used[b] = 1;
                  cluster.push(b);
                }
              }
            }
            if (cluster.length < 2) continue;
            const combinedPolys: Point2D[][] = [];
            const combinedPts: Point2D[] = [];
            for (const ci of cluster) {
              for (const poly of issueMeta[openIdxs[ci]].ri.edgePolylines) {
                combinedPolys.push(poly);
                for (const p of poly) combinedPts.push(p);
              }
            }
            const hull = combinedPts.length >= 3 ? smallConvexHull(combinedPts) : [];
            if (hull.length >= 3 && ringStrictlyInside(c.ring, hull) && angularCoverageAround(cPt, combinedPolys) >= Math.PI * 1.5) {
              hitIssue = openIdxs[cluster[0]];
            }
          }
        }
      }

      if (hitIssue >= 0) {
        blockedByIssue[i] = hitIssue;
        issues[hitIssue].blockedContourIds.push(c.id);
      }
    }
  }

  const contours: CamContour[] = [];
  const contourById = new Map<string, CamContour>();
  const contourByEntityId = new Map<string, CamContour>();
  const tree = new Map<string, ContourNode>();
  const blockedContourIds = new Set<string>();
  const issueEntityIds = new Set<string>();

  for (const iss of issues) {
    for (const eid of iss.entityIds) issueEntityIds.add(eid);
    for (const cid of iss.blockedContourIds) blockedContourIds.add(cid);
  }

  for (let i = 0; i < rings.length; i++) {
    const r = rings[i];
    if (blockedByIssue[i] >= 0) continue;
    const pIdx = parentIdx[i];
    const contour: CamContour = {
      id: r.id,
      spans: r.spans,
      sourceEntityIds: r.sourceEntityIds,
      chained: r.chained,
      entity: r.entity,
      layer: r.layer,
      color: r.color,
      ring: r.ring,
      area: r.area,
      bbox: { minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY },
      depth: depthByIdx[i],
      parent: pIdx >= 0 ? rings[pIdx].id : null,
    };
    contours.push(contour);
    contourById.set(contour.id, contour);
    for (const sid of contour.sourceEntityIds) contourByEntityId.set(sid, contour);
    tree.set(contour.id, { depth: contour.depth, parent: contour.parent });
  }

  const result: CamContourAnalysis = {
    contours,
    contourById,
    contourByEntityId,
    tree,
    issues,
    blockedContourIds,
    issueEntityIds,
  };
  camContourAnalysisMemo.set(doc, result);
  return result;
}

/** Resolve any mix of contour IDs, member entity IDs, or CAM_KERF IDs to unique valid CAM contour IDs (in order). */
export function resolveCamContourIds(doc: CadDocument, ids: readonly string[]): string[] {
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (cid: string | undefined) => {
    if (!cid || seen.has(cid) || !analysis.contourById.has(cid)) return;
    seen.add(cid);
    out.push(cid);
  };
  for (const id of ids) {
    if (analysis.contourById.has(id)) {
      add(id);
      continue;
    }
    const byEnt = analysis.contourByEntityId.get(id);
    if (byEnt) {
      add(byEnt.id);
      continue;
    }
    const kSrc = byId.get(id)?.camKerf?.sourceId;
    if (kSrc) add(kSrc);
  }
  return out;
}

function contourRingById(doc: CadDocument, id: string): Point2D[] | null {
  const analysis = analyzeCamContours(doc);
  const c = analysis.contourById.get(id) ?? analysis.contourByEntityId.get(id);
  if (c) return c.ring;
  const ent = doc.entities.find((e) => e.id === id);
  return ent ? camClosedRing(ent, doc) : null;
}

const singleEntityContourTreeMemo = new WeakMap<CadDocument, Map<string, ContourNode>>();

/** Even-odd containment tree of single closed entities only (no loose-piece chaining; used by woodworking CUTLIST). */
export function getSingleEntityContourTree(doc: CadDocument): Map<string, ContourNode> {
  const hit = singleEntityContourTreeMemo.get(doc);
  if (hit) return hit;
  const rings: ClassifiedRing[] = [];
  for (const e of doc.entities) {
    if (!isCamPartCandidate(doc, e)) continue;
    const r = toClassifiedRing(e, doc);
    if (r && r.area > 0) rings.push(r);
  }
  rings.sort((a, b) => b.area - a.area);
  const depthByIdx: number[] = new Array(rings.length).fill(0);
  const out = new Map<string, ContourNode>();
  for (let i = 0; i < rings.length; i++) {
    const c = rings[i];
    let parent = -1;
    for (let j = i - 1; j >= 0; j--) {
      const o = rings[j];
      if (o.area <= c.area) continue;
      if (c.minX < o.minX || c.maxX > o.maxX || c.minY < o.minY || c.maxY > o.maxY) continue;
      if (!canEnclose(o.entity, c.entity)) continue;
      if (ringStrictlyInside(c.ring, o.ring) && (parent < 0 || o.area < rings[parent].area)) parent = j;
    }
    depthByIdx[i] = parent >= 0 ? depthByIdx[parent] + 1 : 0;
    out.set(c.id, { depth: depthByIdx[i], parent: parent >= 0 ? rings[parent].id : null });
  }
  singleEntityContourTreeMemo.set(doc, out);
  return out;
}

/** Even-odd containment tree of every closed part-candidate contour in the WHOLE drawing (including chained loose contours). */
export function getContourTree(doc: CadDocument): Map<string, ContourNode> {
  return analyzeCamContours(doc).tree;
}

const contourDepthMemo = new WeakMap<CadDocument, Map<string, number>>();

/**
 * Even-odd nesting depth of every closed part-candidate contour in the drawing:
 * 0 = part outline, 1 = hole / pocket in a part, 2 = island part inside a hole, …
 * Always computed against the WHOLE drawing, so a selected hole is still recognised as a hole.
 */
export function getContourDepths(doc: CadDocument): Map<string, number> {
  const hit = contourDepthMemo.get(doc);
  if (hit) return hit;
  const out = new Map<string, number>();
  for (const [id, n] of getContourTree(doc)) out.set(id, n.depth);
  contourDepthMemo.set(doc, out);
  return out;
}

/** Add the holes / pockets of every selected part outline, so "cut this part" always includes its cut-outs. */
export function expandPartsWithHoles(doc: CadDocument, ids: readonly string[]): string[] {
  const analysis = analyzeCamContours(doc);
  const tree = analysis.tree;
  const resolved = resolveCamContourIds(doc, ids);
  const chosen = new Set(resolved);
  const out = [...resolved];
  // Preserve any non-contour IDs passed in (e.g. open paths) if caller relied on them? No: keep non-contour IDs that aren't members of a resolved contour
  for (const id of ids) {
    if (!analysis.contourById.has(id) && !analysis.contourByEntityId.has(id) && !chosen.has(id)) {
      chosen.add(id);
      out.push(id);
    }
  }
  for (const [id, n] of tree) {
    if (chosen.has(id) || !n.parent || !chosen.has(n.parent)) continue;
    if ((tree.get(n.parent)?.depth ?? 0) % 2 === 0 && n.depth % 2 === 1) {
      chosen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Geometry-only signature of an outline (ignores id, layer, colour, nestCopy…) so kerf toolpaths can tell when their source changed. */
export function camGeometrySignature(ent: CadEntity): string {
  const {
    id: _id,
    layer: _l,
    color: _c,
    colorAci: _ca,
    colorTrueColor: _ct,
    linetype: _lt,
    linetypeName: _ltn,
    lineweight: _lw,
    ltscale: _ls,
    visible: _v,
    transparency: _t,
    cutListMeta: _m,
    camKerf: _k,
    camDogbone: _db,
    nestCopy: _nc,
    nestedOutput: _no,
    dxfHandle: _h,
    groupId: _g,
    url: _u,
    annotative: _an,
    arrayMeta: _am,
    sectionStyleId: _ss,
    plotStyleName: _ps,
    importedZ: _iz,
    ...geom
  } = ent as CadEntity & Record<string, unknown>;
  const json = JSON.stringify(geom);
  let h = 5381;
  for (let i = 0; i < json.length; i++) h = ((h << 5) + h + json.charCodeAt(i)) | 0;
  return `${json.length}:${(h >>> 0).toString(36)}`;
}

/** Geometry signature of a CAM contour (for single-entity contours identical to `camGeometrySignature`). */
export function camContourSignature(doc: CadDocument, contour: CamContour, byId?: ReadonlyMap<string, CadEntity>): string {
  if (!contour.chained || contour.sourceEntityIds.length === 1) {
    const src = byId ? byId.get(contour.sourceEntityIds[0]) : doc.entities.find((e) => e.id === contour.sourceEntityIds[0]);
    if (src) return camGeometrySignature(src);
  }
  const map = byId ?? new Map(doc.entities.map((e) => [e.id, e]));
  const parts = contour.sourceEntityIds.map((sid) => {
    const e = map.get(sid);
    return e ? camGeometrySignature(e) : '';
  });
  return `chain:${parts.join('|')}`;
}

export interface KerfPathInfo {
  /** The source itself is the finished cut path. Never substitute, drop or offset it again. */
  embedded?: boolean;
  kerfId: string;
  /** Cutter width the path was generated for (document units). */
  width: number;
  /**
   * False when the path no longer matches its outline: the outline changed after the kerf step (e.g. dog-bones added),
   * the path itself was moved / copied / edited, a hole became a part (or the other way round), or several paths claim
   * the same outline.
   */
  fresh: boolean;
}

const kerfInfoMemo = new WeakMap<CadDocument, Map<string, KerfPathInfo>>();

/** Compute the expected single kerf entity for `contourId` at `width` (including exact-fit clearance fallback). */
function computeExpectedKerfEntity(doc: CadDocument, contourId: string, width: number): CadEntity | null {
  if (!(width > 0)) return null;
  const first = applyKerfCompensation(doc, [contourId], {
    kerfWidth: width,
    keepOriginal: true,
    targetLayer: CAM_KERF_LAYER,
  });
  if (first.createdEntities.length === 1) return first.createdEntities[0];
  if (first.collapsedIds.includes(contourId)) {
    const retry = applyKerfCompensation(doc, [contourId], {
      kerfWidth: width * (1 - EXACT_FIT_CLEARANCE),
      keepOriginal: true,
      targetLayer: CAM_KERF_LAYER,
    });
    if (retry.createdEntities.length === 1) return retry.createdEntities[0];
  }
  return null;
}

/** Current cut paths keyed by source contour, including outlines that already carry their kerf. */
export function getKerfPaths(doc: CadDocument): Map<string, KerfPathInfo> {
  const hit = kerfInfoMemo.get(doc);
  if (hit) return hit;
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out = new Map<string, KerfPathInfo>();
  const claims = new Map<string, number>();
  for (const c of analysis.contours) {
    const width = includedKerf(c.sourceEntityIds.map(id => byId.get(id)));
    if (width === undefined) continue;
    out.set(c.id, { kerfId: c.id, width, fresh: true, embedded: true });
    // Any additional generated path for this plate is a conflicting claim and must be replaced.
    claims.set(c.id, 1);
  }
  const tol = kerfMatchTolerance(doc.settings.units);
  for (const e of doc.entities) {
    if (!e.camKerf || e.layer.toUpperCase() !== CAM_KERF_LAYER || !isEntityVisible(e, doc)) continue;
    const k = e.camKerf;
    let contour = analysis.contourById.get(k.sourceId);
    if (!contour && k.sourceIds?.length) {
      const cand = analysis.contourByEntityId.get(k.sourceIds[0]);
      if (
        cand &&
        cand.sourceEntityIds.length === k.sourceIds.length &&
        k.sourceIds.every((sid) => cand.sourceEntityIds.includes(sid))
      ) {
        contour = cand;
      }
    }
    const srcSingle = byId.get(k.sourceId);
    if (!contour && !srcSingle) continue;
    const keyId = contour?.id ?? k.sourceId;
    claims.set(keyId, (claims.get(keyId) ?? 0) + 1);
    const hasSignatures = Boolean(k.sourceSig && k.pathSig);
    const sourceMembersMatch =
      !k.sourceIds?.length ||
      (contour !== undefined &&
        contour.sourceEntityIds.length === k.sourceIds.length &&
        k.sourceIds.every((sid) => contour.sourceEntityIds.includes(sid)));
    const roleMatches = contour !== undefined && (contour.depth % 2 === 0) === k.outer && sourceMembersMatch;
    const sigMatch = contour
      ? camContourSignature(doc, contour, byId) === k.sourceSig
      : srcSingle
        ? camGeometrySignature(srcSingle) === k.sourceSig
        : false;
    let fresh = hasSignatures && roleMatches && sigMatch && camGeometrySignature(e) === k.pathSig;
    if (!fresh && hasSignatures && roleMatches && contour && k.width > 0) {
      // Signatures can differ after whole-sheet translation/rotation (nestSheetsOnlyDoc, MOVE, COPY, ROTATE)
      // or file rounding (DXF/DWG). Verify the actual toolpath geometrically against the contour within 0.001 mm.
      const expected = computeExpectedKerfEntity(doc, contour.id, k.width);
      if (expected && kerfPathGeometryMatches(e, expected, tol)) {
        fresh = true;
      }
    }
    out.set(keyId, { kerfId: e.id, width: k.width, fresh });
  }
  // A copied part brought its toolpath along: neither copy can be trusted for this outline any more
  for (const [id, n] of claims) if (n > 1) out.set(id, { ...out.get(id)!, fresh: false });
  kerfInfoMemo.set(doc, out);
  return out;
}

/** Readiness in a cut scope, before any job-specific exceptions for drills or narrow cutouts. */
export function kerfScope(info: ReadonlyMap<string, KerfPathInfo>, ids: readonly string[]) {
  const fresh: string[] = [], stale: string[] = [], missing: string[] = [], embedded: string[] = [];
  for (const id of ids) {
    const path = info.get(id);
    if (!path) missing.push(id);
    else if (!path.fresh) stale.push(id);
    else {
      fresh.push(id);
      if (path.embedded) embedded.push(id);
    }
  }
  const active = fresh.length + stale.length > 0;
  return { fresh, stale, embedded, active, missing: active ? missing : [] };
}

/** Map each closed source outline to its up-to-date cut path (stale paths are left out). */
export function findKerfPathsFor(doc: CadDocument, sourceIds: readonly string[]): Map<string, string> {
  const info = getKerfPaths(doc);
  const out = new Map<string, string>();
  for (const id of resolveCamContourIds(doc, sourceIds)) {
    const k = info.get(id);
    if (k && k.fresh) out.set(id, k.kerfId);
  }
  return out;
}

/**
 * Parts whose kerf toolpath runs closer than the cutter radius to ANOTHER outline: the cutter would cut into
 * that neighbour (e.g. two panels drawn edge to edge, or parts nested with less spacing than the cutter).
 * Returns the source outline ids of both sides of every clash.
 */
export function findCutterInterference(doc: CadDocument, sourceIds: readonly string[]): string[] {
  const info = getKerfPaths(doc);
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const rings = new Map<string, { ring: Point2D[]; minX: number; minY: number; maxX: number; maxY: number }>();
  const ringOf = (id: string) => {
    if (rings.has(id)) return rings.get(id)!;
    const contour = analysis.contourById.get(id);
    if (contour) {
      const r = { ring: contour.ring, ...contour.bbox };
      rings.set(id, r);
      return r;
    }
    const e = byId.get(id);
    const ring = e ? camClosedRing(e, doc) : null;
    if (!ring) return null;
    const bb = bboxFromPoints(ring);
    const r = { ring, minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
    rings.set(id, r);
    return r;
  };
  const ringDist = (a: Point2D[], b: Point2D[], limit: number) => {
    let best = Infinity;
    for (let i = 0; i < a.length; i++) {
      const a1 = a[i], a2 = a[(i + 1) % a.length];
      for (let j = 0; j < b.length; j++) {
        const b1 = b[j], b2 = b[(j + 1) % b.length];
        if (segmentsIntersectInclusive(a1, a2, b1, b2)) return 0;
        const d = Math.min(distPointToSegment(a1, b1, b2), distPointToSegment(b1, a1, a2));
        if (d < best) {
          best = d;
          if (best < limit) return best;
        }
      }
    }
    return best;
  };
  const clash = new Set<string>();
  const others = [...analysis.contourById.keys()];
  for (const id of resolveCamContourIds(doc, sourceIds)) {
    const k = info.get(id);
    if (!k?.fresh) continue;
    const path = ringOf(k.kerfId);
    if (!path) continue;
    const r = k.width / 2;
    const limit = r - Math.max(r * 1e-3, 1e-6);
    for (const other of others) {
      if (other === id) continue;
      const o = ringOf(other);
      if (!o || o.maxX < path.minX - r || o.minX > path.maxX + r || o.maxY < path.minY - r || o.minY > path.maxY + r) continue;
      if (ringDist(path.ring, o.ring, limit) < limit) {
        clash.add(id);
        clash.add(other);
      }
    }
  }
  return [...clash];
}

/**
 * Closed outlines in `ids` drawn exactly on top of an earlier one in `ids` (same corner points, any start point or
 * direction): the cutter would run the same outline twice. Returns the repeats only; the first copy is not listed.
 */
export function findDuplicateOutlines(doc: CadDocument, ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeats: string[] = [];
  for (const id of ids) {
    const ring = contourRingById(doc, id);
    if (!ring || ring.length < 3) continue;
    const q = (v: number) => Math.round(v * 1e6);
    const key = `${q(Math.abs(signedPolygonArea(ring)))}|${ring.map((p) => `${q(p.x)},${q(p.y)}`).sort().join(';')}`;
    if (seen.has(key)) repeats.push(id);
    else seen.add(key);
  }
  return repeats;
}

// ============================================================================
// FR-037: Kerf & Tool Diameter Compensation (KERFCOMP)
// ============================================================================

export interface KerfCompOptions {
  kerfWidth: number;
  targetLayer?: string;
  keepOriginal?: boolean;
}

type OffsetSourcePiece =
  | { kind: 'line'; p1: Point2D; p2: Point2D }
  | {
      kind: 'arc';
      center: Point2D;
      radius: number;
      startAngle: number;
      endAngle: number;
      clockwise: boolean;
      p1: Point2D;
      p2: Point2D;
    };

function polylinePiecesToOffsetSource(pieces: readonly PolylinePiece[]): OffsetSourcePiece[] {
  const out: OffsetSourcePiece[] = [];
  for (const pc of pieces) {
    if (pc.kind === 'line') {
      if (dist(pc.p1, pc.p2) > 1e-12) out.push({ kind: 'line', p1: pc.p1, p2: pc.p2 });
    } else {
      const sw = pc.arc.clockwise
        ? arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
        : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
      if (pc.arc.radius > 1e-12 && sw > 1e-12) {
        out.push({
          kind: 'arc',
          center: pc.arc.center,
          radius: pc.arc.radius,
          startAngle: pc.arc.startAngle,
          endAngle: pc.arc.endAngle,
          clockwise: !!pc.arc.clockwise,
          p1: pc.p1,
          p2: pc.p2,
        });
      }
    }
  }
  return out;
}

function ringToOffsetSource(pts: readonly Point2D[]): OffsetSourcePiece[] {
  const out: OffsetSourcePiece[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    if (dist(p1, p2) > 1e-12) out.push({ kind: 'line', p1, p2 });
  }
  return out;
}

/**
 * The cutter-centre path of a cutter of radius |d| running along the left side (d > 0) of the closed line+arc ring
 * `pieces`. Built from true geometric elements: straight edges offset by d, circular arcs offset concentrically to
 * `R_arc - dir * d`, plus round corner-swing arcs (radius |d| about the corner) at every diverging corner so an acute
 * outside corner is never gouged. Neighbouring elements are joined at their true analytical intersection (line–line,
 * line–arc, arc–arc). An element whose join points pass each other (a smooth fillet, step or notch tighter than the
 * cutter) is dropped and its neighbours are re-joined; a non-tangent undercut relief (dog-bone / T-bone / semicircular
 * pocket) narrower than the cutter is refused (returns null) so the caller reports why the cutter does not fit.
 */
function offsetPiecesTrimmed(
  pieces: readonly OffsetSourcePiece[],
  d: number,
  minSegDoc: number,
  maxDevDoc: number,
): { vertices: PolylineVertex[]; maxDroppedRun: number; dropped: number } | null {
  const n = pieces.length;
  if (n < 2) return null;
  const R = Math.abs(d);
  const eps = R * 1e-9 + 1e-12;

  type PieceInfo = {
    piece: OffsetSourcePiece;
    uStart: Point2D;
    uEnd: Point2D;
    nStart: Point2D;
    nEnd: Point2D;
    len: number;
    arcDir: number;
    arcSweep: number;
  };
  const info: PieceInfo[] = [];
  for (let i = 0; i < n; i++) {
    const pc = pieces[i];
    if (pc.kind === 'line') {
      const v = sub(pc.p2, pc.p1);
      const l = Math.hypot(v.x, v.y);
      if (l < 1e-12) return null;
      const u = pt(v.x / l, v.y / l);
      const nrm = pt(-u.y * d, u.x * d);
      info.push({ piece: pc, uStart: u, uEnd: u, nStart: nrm, nEnd: nrm, len: l, arcDir: 0, arcSweep: 0 });
    } else {
      const dir = pc.clockwise ? -1 : 1;
      const sweep = pc.clockwise
        ? arcSweepCCW(pc.endAngle, pc.startAngle)
        : arcSweepCCW(pc.startAngle, pc.endAngle);
      if (sweep < 1e-12 || pc.radius < 1e-12) return null;
      const uStart = pt(-dir * Math.sin(pc.startAngle), dir * Math.cos(pc.startAngle));
      const uEnd = pt(-dir * Math.sin(pc.endAngle), dir * Math.cos(pc.endAngle));
      const nStart = pt(-uStart.y * d, uStart.x * d);
      const nEnd = pt(-uEnd.y * d, uEnd.x * d);
      info.push({ piece: pc, uStart, uEnd, nStart, nEnd, len: pc.radius * sweep, arcDir: dir, arcSweep: sweep });
    }
  }

  // Classify every corner between piece i and piece (i + 1) % n before emitting offset elements
  const cornerTheta: number[] = new Array(n);
  const cornerSwing: boolean[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ni = info[i].nEnd;
    const nj = info[j].nStart;
    const theta = Math.atan2(ni.x * nj.y - ni.y * nj.x, ni.x * nj.x + ni.y * nj.y);
    const gap = (nj.x - ni.x) * info[i].uEnd.x + (nj.y - ni.y) * info[i].uEnd.y;
    cornerTheta[i] = theta;
    cornerSwing[i] = gap > R * 1e-9 && Math.abs(theta) > 1e-9;
  }

  type El =
    | { kind: 'line'; p: Point2D; u: Point2D; len: number; s: number; e: number; src: boolean }
    | { kind: 'arc'; c: Point2D; r: number; a0: number; dir: number; sweep: number; s: number; e: number; src: boolean };

  const els: El[] = [];
  const srcLen: number[] = [];
  const preDroppedAfter: number[] = []; // source length dropped between el[k] and el[k+1]
  let preDroppedCount = 0;
  let pendingDroppedLen = 0;
  let leadingDroppedLen = 0;

  for (let i = 0; i < n; i++) {
    const inf = info[i];
    const pc = inf.piece;
    let omittedArc = false;
    if (pc.kind === 'line') {
      if (els.length > 0 && pendingDroppedLen > 0) {
        preDroppedAfter[els.length - 1] += pendingDroppedLen;
        pendingDroppedLen = 0;
      }
      els.push({
        kind: 'line',
        p: pt(pc.p1.x + inf.nStart.x, pc.p1.y + inf.nStart.y),
        u: inf.uStart,
        len: inf.len,
        s: 0,
        e: inf.len,
        src: true,
      });
      srcLen.push(inf.len);
      preDroppedAfter.push(0);
    } else {
      const rOff = pc.radius - inf.arcDir * d;
      if (rOff > eps) {
        if (els.length > 0 && pendingDroppedLen > 0) {
          preDroppedAfter[els.length - 1] += pendingDroppedLen;
          pendingDroppedLen = 0;
        }
        els.push({
          kind: 'arc',
          c: pc.center,
          r: rOff,
          a0: pc.startAngle,
          dir: inf.arcDir,
          sweep: inf.arcSweep,
          s: 0,
          e: inf.arcSweep,
          src: true,
        });
        srcLen.push(inf.len);
        preDroppedAfter.push(0);
      } else if (Math.abs(rOff) <= eps) {
        // Exact-radius arc (R_arc == halfKerf): shrinks cleanly to its center point, no rounding error.
        omittedArc = true;
      } else {
        // Concave arc tighter than the cutter radius:
        // If it is a semicircular/undercut relief (dog-bone, T-bone, narrow slot end) or bounded by sharp reflex
        // swing corners, the cutter physically cannot enter it — refuse so the caller explains why.
        const prevCorner = (i - 1 + n) % n;
        if (inf.arcSweep >= Math.PI - 1e-3 || cornerSwing[prevCorner] || cornerSwing[i]) {
          return null;
        }
        // Smooth tangent inside fillet (e.g. r < halfKerf on a 90° corner): omit it so adjacent walls meet at the
        // cutter radius and report the outline in `roundedIds`.
        omittedArc = true;
        preDroppedCount++;
        if (els.length === 0) leadingDroppedLen += inf.len;
        else pendingDroppedLen += inf.len;
      }
    }

    if (cornerSwing[i]) {
      const ni = inf.nEnd;
      const theta = cornerTheta[i];
      els.push({
        kind: 'arc',
        c: pc.p2,
        r: R,
        a0: Math.atan2(ni.y, ni.x),
        dir: Math.sign(theta),
        sweep: Math.abs(theta),
        s: 0,
        e: Math.abs(theta),
        src: false,
      });
      srcLen.push(0);
      preDroppedAfter.push(0);
    }
  }
  if (els.length > 0 && (pendingDroppedLen > 0 || leadingDroppedLen > 0)) {
    preDroppedAfter[els.length - 1] += pendingDroppedLen + leadingDroppedLen;
  }

  const m = els.length;
  if (m < 2) return null;

  const at = (el: El, t: number): Point2D =>
    el.kind === 'line'
      ? pt(el.p.x + el.u.x * t, el.p.y + el.u.y * t)
      : pt(el.c.x + el.r * Math.cos(el.a0 + el.dir * t), el.c.y + el.r * Math.sin(el.a0 + el.dir * t));
  const paramOf = (el: El, q: Point2D): number => {
    if (el.kind === 'line') return (q.x - el.p.x) * el.u.x + (q.y - el.p.y) * el.u.y;
    let a = el.dir * (Math.atan2(q.y - el.c.y, q.x - el.c.x) - el.a0) - el.sweep / 2;
    a = Math.atan2(Math.sin(a), Math.cos(a)); // wrap to (−π, π] about the arc middle
    return a + el.sweep / 2;
  };
  const extent = (el: El) => (el.kind === 'line' ? el.e - el.s : (el.e - el.s) * el.r);
  const epsOf = (el: El) => (el.kind === 'line' ? eps : eps / Math.max(el.r, 1e-9));

  const intersections = (a: El, b: El): Point2D[] => {
    if (a.kind === 'line' && b.kind === 'line') {
      const den = a.u.x * b.u.y - a.u.y * b.u.x;
      if (Math.abs(den) < 1e-12) return [];
      const t = ((b.p.x - a.p.x) * b.u.y - (b.p.y - a.p.y) * b.u.x) / den;
      return [at(a, t)];
    }
    if (a.kind === 'arc' && b.kind === 'arc') {
      const dx = b.c.x - a.c.x;
      const dy = b.c.y - a.c.y;
      const dd = Math.hypot(dx, dy);
      const r1 = a.r;
      const r2 = b.r;
      const tol = Math.max(r1, r2) * 1e-7 + 1e-10;
      if (dd < 1e-12 || dd > r1 + r2 + tol || dd < Math.abs(r1 - r2) - tol) return [];
      const aDist = (r1 * r1 - r2 * r2 + dd * dd) / (2 * dd);
      const h2 = r1 * r1 - aDist * aDist;
      const h = Math.sqrt(Math.max(0, h2));
      const mx = a.c.x + (dx / dd) * aDist;
      const my = a.c.y + (dy / dd) * aDist;
      if (h < 1e-12) return [pt(mx, my)];
      return [pt(mx - (dy / dd) * h, my + (dx / dd) * h), pt(mx + (dy / dd) * h, my - (dx / dd) * h)];
    }
    const ln = (a.kind === 'line' ? a : b) as Extract<El, { kind: 'line' }>;
    const ar = (a.kind === 'arc' ? a : b) as Extract<El, { kind: 'arc' }>;
    const t0 = (ar.c.x - ln.p.x) * ln.u.x + (ar.c.y - ln.p.y) * ln.u.y;
    const foot = at(ln, t0);
    const off = Math.hypot(foot.x - ar.c.x, foot.y - ar.c.y);
    if (off > ar.r * (1 + 1e-7) + 1e-10) return [];
    const h = Math.sqrt(Math.max(0, ar.r * ar.r - off * off));
    if (h < 1e-12) return [at(ln, t0)];
    return [at(ln, t0 - h), at(ln, t0 + h)];
  };

  const prev = Array.from({ length: m }, (_, i) => (i - 1 + m) % m);
  const next = Array.from({ length: m }, (_, i) => (i + 1) % m);
  const alive = new Array<boolean>(m).fill(true);

  // Re-join two elements at their true intersection: prefer a hit inside both active ranges; otherwise pick the
  // forward-first hit keeping both alive, else the hit nearest `refPt` so the loop can drop further.
  const rejoin = (i: number, refPt: Point2D, preferWithinRange = false): boolean => {
    const a = els[i];
    const b = els[next[i]];
    const hits = intersections(a, b);
    if (hits.length === 0) return false;
    const epsA = epsOf(a);
    const epsB = epsOf(b);
    let best: Point2D | null = null;
    if (preferWithinRange && hits.length > 1) {
      let bestDist = Infinity;
      for (const h of hits) {
        const ta = paramOf(a, h);
        const tb = paramOf(b, h);
        if (ta >= a.s - epsA && ta <= a.e + epsA && tb >= b.s - epsB && tb <= b.e + epsB) {
          const dd = dist(h, refPt);
          if (dd < bestDist) {
            bestDist = dd;
            best = h;
          }
        }
      }
    }
    if (!best) {
      let bestT = Infinity;
      for (const h of hits) {
        const ta = paramOf(a, h);
        const tb = paramOf(b, h);
        if (ta >= a.s - epsA && tb <= b.e + epsB && ta < bestT) {
          bestT = ta;
          best = h;
        }
      }
    }
    if (!best) {
      best = hits.reduce((p, q) => (dist(q, refPt) < dist(p, refPt) ? q : p));
    }
    a.e = paramOf(a, best);
    b.s = paramOf(b, best);
    return true;
  };

  // Initial joins: tangent pairs and swing-arc transitions already meet at the same point; converging corners
  // (line–line, line–arc, arc–arc, or across a dropped smooth fillet) are trimmed to their true intersection.
  for (let i = 0; i < m; i++) {
    const a = els[i];
    const b = els[next[i]];
    const endA = at(a, a.e);
    const startB = at(b, b.s);
    if (dist(endA, startB) <= eps * 10) continue;
    if (a.kind === 'line' && b.kind === 'line') {
      if (Math.abs(a.u.x * b.u.y - a.u.y * b.u.x) < 1e-12 && a.u.x * b.u.x + a.u.y * b.u.y > 0) continue;
    }
    if (!rejoin(i, pt((endA.x + startB.x) * 0.5, (endA.y + startB.y) * 0.5), true)) return null;
  }

  let active = m;
  let dropped = preDroppedCount;
  for (let guard = 0; guard < 4 * m + 8; guard++) {
    let worst = -1;
    let worstLen = -eps;
    for (let i = 0; i < m; i++) {
      if (!alive[i]) continue;
      const ext = extent(els[i]);
      if (ext < worstLen) {
        worstLen = ext;
        worst = i;
      }
    }
    if (worst < 0) break;
    if (active <= 2) return null;
    const mid = at(els[worst], (els[worst].s + els[worst].e) / 2);
    alive[worst] = false;
    active--;
    if (els[worst].src) dropped++;
    const p = prev[worst];
    const q = next[worst];
    next[p] = q;
    prev[q] = p;
    if (!rejoin(p, mid, false)) return null;
  }
  if (els.some((el, i) => alive[i] && extent(el) < -eps)) return null;

  // Longest run of consecutive dropped source elements (by source length): a long one means a whole feature is skipped
  let maxDroppedRun = 0;
  const first = alive.indexOf(true);
  if (first < 0) return null;
  let run = 0;
  for (let k = 1; k <= m; k++) {
    const i = (first + k) % m;
    if (alive[i]) {
      if (preDroppedAfter[i] > maxDroppedRun) maxDroppedRun = preDroppedAfter[i];
      run = preDroppedAfter[i];
    } else {
      run += srcLen[i] + preDroppedAfter[i];
      if (run > maxDroppedRun) maxDroppedRun = run;
    }
  }

  // Assemble clean surviving elements as a closed bulged polyline; collapse sub-0.01 mm residual micro-arcs whose
  // radius is within maxDevDoc (<= 0.0045 mm) into their center so they never emit sub-0.01 mm moves.
  const surviving: Array<{ el: El; start: Point2D; end: Point2D; length: number; isMicroArc: boolean }> = [];
  let idx = first;
  do {
    const el = els[idx];
    const l = extent(el);
    if (l > 1e-9) {
      const start = at(el, el.s);
      const end = at(el, el.e);
      const isMicroArc = el.kind === 'arc' && l < minSegDoc && el.r <= maxDevDoc;
      surviving.push({ el, start, end, length: l, isMicroArc });
    }
    idx = next[idx];
  } while (idx !== first);

  if (surviving.length < 2) return null;

  // Replace any micro-arc whose radius <= maxDevDoc by meeting its neighbours at its arc center
  const filtered: typeof surviving = [];
  for (let k = 0; k < surviving.length; k++) {
    const cur = surviving[k];
    if (cur.isMicroArc && cur.el.kind === 'arc') {
      const center = cur.el.c;
      const prevIdx = (k - 1 + surviving.length) % surviving.length;
      const nextIdx = (k + 1) % surviving.length;
      if (prevIdx !== k && nextIdx !== k) {
        surviving[prevIdx].end = center;
        surviving[nextIdx].start = center;
        continue;
      }
    }
    filtered.push(cur);
  }
  if (filtered.length < 2) return null;

  const out: PolylineVertex[] = [];
  for (const item of filtered) {
    const { el, start, end } = item;
    if (el.kind === 'arc') {
      const sw = el.e - el.s;
      if (sw * el.r <= 1e-9) continue;
      if (sw > Math.PI * 1.95) {
        // Split near-full arcs into two halves so bulge = tan(sweep / 4) stays well-conditioned
        const half = sw * 0.5;
        const midPt = at(el, el.s + half);
        const halfBulge = Math.tan((el.dir * half) / 4);
        out.push({ x: start.x, y: start.y, bulge: halfBulge });
        out.push({ x: midPt.x, y: midPt.y, bulge: halfBulge });
      } else {
        // Recompute exact bulge if endpoints were snapped to a collapsed micro-arc center
        const bulge = Math.tan((el.dir * sw) / 4);
        if (dist(start, end) > 1e-9) {
          out.push({ x: start.x, y: start.y, bulge });
        }
      }
    } else if (dist(start, end) > 1e-9) {
      out.push({ x: start.x, y: start.y });
    }
  }
  return out.length >= 2 ? { vertices: out, maxDroppedRun, dropped } : null;
}

/** Chord ring of a bulged closed path; step angle stays ≤4° and chord dip ≤ maxSagitta when given. */
function sampleToolpathRing(vertices: readonly PolylineVertex[], maxSagitta?: number): Point2D[] {
  const out: Point2D[] = [];
  const n = vertices.length;
  for (let k = 0; k < n; k++) {
    const a = vertices[k];
    const b = vertices[(k + 1) % n];
    out.push(pt(a.x, a.y));
    const bu = a.bulge ?? 0;
    if (Math.abs(bu) < 1e-12) continue;
    const theta = 4 * Math.atan(bu);
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) continue;
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const h = r * Math.cos(Math.abs(theta) / 2) * Math.sign(theta);
    // centre lies to the left of a→b for a CCW (positive bulge) arc
    const cx = mx - ((b.y - a.y) / chord) * h;
    const cy = my + ((b.x - a.x) / chord) * h;
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    const sagStep = maxSagitta && r > maxSagitta ? 2 * Math.acos(Math.max(-1, 1 - maxSagitta / r)) : Math.PI / 45;
    const stepRad = Math.min(Math.PI / 45, Math.max(1e-4, sagStep));
    const steps = Math.max(1, Math.min(2048, Math.ceil(Math.abs(theta) / stepRad)));
    for (let s = 1; s < steps; s++) {
      const ang = a0 + (theta * s) / steps;
      out.push(pt(cx + r * Math.cos(ang), cy + r * Math.sin(ang)));
    }
  }
  return dedupeRing(out, 1e-9);
}

/** Exact signed area of a closed bulged polyline (chords plus exact circular segment areas). */
function bulgedPolylineSignedArea(vertices: readonly PolylineVertex[]): number {
  const n = vertices.length;
  if (n < 2) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    sum += 0.5 * (a.x * b.y - b.x * a.y);
    const bu = a.bulge ?? 0;
    if (Math.abs(bu) < 1e-12) continue;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) continue;
    const theta = 4 * Math.atan(bu);
    if (Math.abs(theta) < 1e-6) {
      sum += (chord * chord * theta) / 24;
    } else {
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      sum += 0.5 * r * r * (theta - Math.sin(theta));
    }
  }
  return sum;
}

/** True when some segment of closed ring `a` comes closer than `limit` to some segment of closed ring `b`. */
function ringsCloserThan(a: readonly Point2D[], b: readonly Point2D[], limit: number): boolean {
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i], a2 = a[(i + 1) % a.length];
    const minX = Math.min(a1.x, a2.x) - limit, maxX = Math.max(a1.x, a2.x) + limit;
    const minY = Math.min(a1.y, a2.y) - limit, maxY = Math.max(a1.y, a2.y) + limit;
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j], b2 = b[(j + 1) % b.length];
      if (Math.max(b1.x, b2.x) < minX || Math.min(b1.x, b2.x) > maxX || Math.max(b1.y, b2.y) < minY || Math.min(b1.y, b2.y) > maxY) continue;
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
      if (Math.min(distPointToSegment(a1, b1, b2), distPointToSegment(a2, b1, b2), distPointToSegment(b1, a1, a2), distPointToSegment(b2, a1, a2)) < limit) return true;
    }
  }
  return false;
}

/** Analytical distance between straight segment `(a1, a2)` and circular arc `pc`. */
function distSegmentToArcPiece(a1: Point2D, a2: Point2D, pc: Extract<OffsetSourcePiece, { kind: 'arc' }>): number {
  const arc = { center: pc.center, radius: pc.radius, startAngle: pc.startAngle, endAngle: pc.endAngle, clockwise: pc.clockwise };
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const segLen = Math.hypot(dx, dy);
  if (segLen < 1e-12) return closestPointOnArc(a1, arc).dist;
  const ux = dx / segLen;
  const uy = dy / segLen;
  const t0 = (pc.center.x - a1.x) * ux + (pc.center.y - a1.y) * uy;
  const foot = pt(a1.x + ux * t0, a1.y + uy * t0);
  const off = dist(foot, pc.center);
  const angTol = Math.min(1e-6, Math.max(1e-12, 1e-7 / Math.max(1, pc.radius)));
  if (off <= pc.radius + 1e-9) {
    const h = Math.sqrt(Math.max(0, pc.radius * pc.radius - off * off));
    for (const t of [t0 - h, t0 + h]) {
      if (t >= -1e-9 && t <= segLen + 1e-9) {
        const hit = pt(a1.x + ux * t, a1.y + uy * t);
        if (isAngleOnArc(angleBetweenPoints(pc.center, hit), pc.startAngle, pc.endAngle, pc.clockwise, angTol)) {
          return 0;
        }
      }
    }
  }
  let best = Math.min(
    closestPointOnArc(a1, arc).dist,
    closestPointOnArc(a2, arc).dist,
    distPointToSegment(pc.p1, a1, a2),
    distPointToSegment(pc.p2, a1, a2),
  );
  if (t0 >= 0 && t0 <= segLen && off > 1e-12) {
    const ang = angleBetweenPoints(pc.center, foot);
    if (isAngleOnArc(ang, pc.startAngle, pc.endAngle, pc.clockwise, angTol)) {
      best = Math.min(best, Math.abs(off - pc.radius));
    }
  }
  return best;
}

/** Exact analytical minimum distance between two circular arc pieces `a` and `b`. */
function distArcPieceToArcPiece(
  a: Extract<OffsetSourcePiece, { kind: 'arc' }>,
  b: Extract<OffsetSourcePiece, { kind: 'arc' }>,
): number {
  const arcA = { center: a.center, radius: a.radius, startAngle: a.startAngle, endAngle: a.endAngle, clockwise: a.clockwise };
  const arcB = { center: b.center, radius: b.radius, startAngle: b.startAngle, endAngle: b.endAngle, clockwise: b.clockwise };
  const angTolA = Math.min(1e-6, Math.max(1e-12, 1e-7 / Math.max(1, a.radius)));
  const angTolB = Math.min(1e-6, Math.max(1e-12, 1e-7 / Math.max(1, b.radius)));

  // Boundary candidates (endpoint of each arc to the other arc)
  let best = Math.min(
    closestPointOnArc(a.p1, arcB).dist,
    closestPointOnArc(a.p2, arcB).dist,
    closestPointOnArc(b.p1, arcA).dist,
    closestPointOnArc(b.p2, arcA).dist,
  );

  const dx = b.center.x - a.center.x;
  const dy = b.center.y - a.center.y;
  const d = Math.hypot(dx, dy);
  if (d <= 1e-12) return best;

  const scaleTol = Math.max(a.radius, b.radius, 1) * 1e-9;

  // Circle-circle intersections: distance is 0 whenever an intersection lies on BOTH arcs
  if (d <= a.radius + b.radius + scaleTol && d >= Math.abs(a.radius - b.radius) - scaleTol) {
    const aDist = (a.radius * a.radius - b.radius * b.radius + d * d) / (2 * d);
    const h2 = a.radius * a.radius - aDist * aDist;
    const h = Math.sqrt(Math.max(0, h2));
    const ux = dx / d;
    const uy = dy / d;
    const mx = a.center.x + ux * aDist;
    const my = a.center.y + uy * aDist;
    const hits = h < 1e-12
      ? [pt(mx, my)]
      : [pt(mx - uy * h, my + ux * h), pt(mx + uy * h, my - ux * h)];
    for (const hit of hits) {
      if (
        isAngleOnArc(angleBetweenPoints(a.center, hit), a.startAngle, a.endAngle, a.clockwise, angTolA) &&
        isAngleOnArc(angleBetweenPoints(b.center, hit), b.startAngle, b.endAngle, b.clockwise, angTolB)
      ) {
        return 0;
      }
    }
  }

  // Interior stationary points: any common normal passes through both arc centres (angles phi and phi + pi)
  const phi = Math.atan2(dy, dx);
  const opp = phi + Math.PI;
  const ptsA: Point2D[] = [];
  if (isAngleOnArc(phi, a.startAngle, a.endAngle, a.clockwise, angTolA)) {
    ptsA.push(pt(a.center.x + a.radius * Math.cos(phi), a.center.y + a.radius * Math.sin(phi)));
  }
  if (isAngleOnArc(opp, a.startAngle, a.endAngle, a.clockwise, angTolA)) {
    ptsA.push(pt(a.center.x - a.radius * Math.cos(phi), a.center.y - a.radius * Math.sin(phi)));
  }
  if (ptsA.length > 0) {
    const ptsB: Point2D[] = [];
    if (isAngleOnArc(phi, b.startAngle, b.endAngle, b.clockwise, angTolB)) {
      ptsB.push(pt(b.center.x + b.radius * Math.cos(phi), b.center.y + b.radius * Math.sin(phi)));
    }
    if (isAngleOnArc(opp, b.startAngle, b.endAngle, b.clockwise, angTolB)) {
      ptsB.push(pt(b.center.x - b.radius * Math.cos(phi), b.center.y - b.radius * Math.sin(phi)));
    }
    for (const pa of ptsA) {
      for (const pb of ptsB) {
        const dd = dist(pa, pb);
        if (dd < best) best = dd;
      }
    }
  }
  return best;
}

function offsetPieceBBox(pc: OffsetSourcePiece): { minX: number; maxX: number; minY: number; maxY: number } {
  if (pc.kind === 'line') {
    return {
      minX: Math.min(pc.p1.x, pc.p2.x),
      maxX: Math.max(pc.p1.x, pc.p2.x),
      minY: Math.min(pc.p1.y, pc.p2.y),
      maxY: Math.max(pc.p1.y, pc.p2.y),
    };
  }
  return {
    minX: pc.center.x - pc.radius,
    maxX: pc.center.x + pc.radius,
    minY: pc.center.y - pc.radius,
    maxY: pc.center.y + pc.radius,
  };
}

/** True when every true line/arc piece of `pathPieces` stays at least `minDist` from every true line/arc piece of `sourcePieces`. */
function piecesClearanceAtLeastPieces(
  pathPieces: readonly OffsetSourcePiece[],
  sourcePieces: readonly OffsetSourcePiece[],
  minDist: number,
): boolean {
  const pathBoxes = pathPieces.map(offsetPieceBBox);
  const srcBoxes = sourcePieces.map(offsetPieceBBox);
  for (let i = 0; i < pathPieces.length; i++) {
    const a = pathPieces[i];
    const ab = pathBoxes[i];
    const aMinX = ab.minX - minDist;
    const aMaxX = ab.maxX + minDist;
    const aMinY = ab.minY - minDist;
    const aMaxY = ab.maxY + minDist;
    for (let j = 0; j < sourcePieces.length; j++) {
      const bb = srcBoxes[j];
      if (bb.maxX < aMinX || bb.minX > aMaxX || bb.maxY < aMinY || bb.minY > aMaxY) continue;
      const b = sourcePieces[j];
      if (a.kind === 'line' && b.kind === 'line') {
        if (segmentsIntersectInclusive(a.p1, a.p2, b.p1, b.p2)) return false;
        const dd = Math.min(
          distPointToSegment(a.p1, b.p1, b.p2),
          distPointToSegment(a.p2, b.p1, b.p2),
          distPointToSegment(b.p1, a.p1, a.p2),
          distPointToSegment(b.p2, a.p1, a.p2),
        );
        if (dd < minDist) return false;
      } else if (a.kind === 'line' && b.kind === 'arc') {
        if (distSegmentToArcPiece(a.p1, a.p2, b) < minDist) return false;
      } else if (a.kind === 'arc' && b.kind === 'line') {
        if (distSegmentToArcPiece(b.p1, b.p2, a) < minDist) return false;
      } else if (a.kind === 'arc' && b.kind === 'arc') {
        if (distArcPieceToArcPiece(a, b) < minDist) return false;
      }
    }
  }
  return true;
}

export interface KerfCompResult {
  doc: CadDocument;
  outerCompensated: number;
  innerCompensated: number;
  createdIds: string[];
  createdEntities: CadEntity[];
  /** For each created entity (same index), the id of the outline it was offset from. */
  sourceIdsOfCreated: string[];
  replacedIds: string[];
  collapsedIds: string[];
  /** Outlines with a curve or notch tighter than the cutter: the toolpath rounds it at the cutter radius. */
  roundedIds: string[];
}

export function applyKerfCompensation(
  doc: CadDocument,
  entityIds: readonly string[],
  options: KerfCompOptions,
): KerfCompResult {
  const halfKerf = options.kerfWidth / 2;
  if (!(halfKerf > 1e-6)) {
    return { doc, outerCompensated: 0, innerCompensated: 0, createdIds: [], createdEntities: [], sourceIdsOfCreated: [], replacedIds: [], collapsedIds: [], roundedIds: [] };
  }

  // Part vs hole is decided against the WHOLE drawing (even-odd), including chained loose-piece contours
  const analysis = analyzeCamContours(doc);
  const contourIds = resolveCamContourIds(doc, entityIds);
  const items: Array<{ contour: CamContour; ent: CadEntity; pts: Point2D[]; area: number; depth: number }> = [];
  for (const cid of contourIds) {
    const contour = analysis.contourById.get(cid);
    if (!contour) continue;
    items.push({ contour, ent: contour.entity, pts: contour.ring, area: contour.area, depth: contour.depth });
  }
  if (items.length === 0) {
    return { doc, outerCompensated: 0, innerCompensated: 0, createdIds: [], createdEntities: [], sourceIdsOfCreated: [], replacedIds: [], collapsedIds: [], roundedIds: [] };
  }

  const created: CadEntity[] = [];
  const createdIds: string[] = [];
  const sourceIdsOfCreated: string[] = [];
  const collapsedIds: string[] = [];
  const roundedIds: string[] = [];
  const replacedIds = new Set<string>();
  let outerCompensated = 0;
  let innerCompensated = 0;
  const base = makeBaseProps(doc);
  const unitScale = 1 / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const minValidArea = 1e-4 * unitScale * unitScale;
  const areaEps = 1e-6 * unitScale * unitScale;

  for (let i = 0; i < items.length; i++) {
    const { contour, ent, pts, area, depth } = items[i];
    const isOuter = depth % 2 === 0;
    const layer = options.targetLayer ?? contour.layer;

    if (ent.type === 'circle') {
      const nextR = isOuter ? ent.radius + halfKerf : ent.radius - halfKerf;
      if (nextR > 1e-5 * unitScale) {
        const id = createId();
        createdIds.push(id);
        sourceIdsOfCreated.push(contour.id);
        for (const sid of contour.sourceEntityIds) replacedIds.add(sid);
        created.push({
          ...base,
          id,
          layer,
          color: contour.color,
          type: 'circle',
          center: { x: ent.center.x, y: ent.center.y },
          radius: nextR,
        });
        if (isOuter) outerCompensated++;
        else innerCompensated++;
      } else {
        collapsedIds.push(contour.id);
      }
      continue;
    }

    const origSignedArea = ent.type === 'polyline' ? bulgedPolylineSignedArea(ent.vertices) : signedPolygonArea(pts);
    const origExactArea = Math.abs(origSignedArea);
    const isCCW = origSignedArea >= 0;
    const outwardSign = isCCW ? -1 : 1;
    const signedOffset = (isOuter ? outwardSign : -outwardSign) * halfKerf;
    // Offset polylines directly on their true line+arc pieces (preserving dog-bones, T-bones, fillets and arcs as
    // exact circular arcs instead of shattering them into hundreds of micro-chords). Ellipses and splines use their
    // fine sampled ring. Validate the path that is actually WRITTEN against the true source pieces.
    const sourcePieces: OffsetSourcePiece[] =
      ent.type === 'polyline'
        ? polylinePiecesToOffsetSource(decomposePolyline(ent.vertices, true))
        : ringToOffsetSource(pts);
    const minSegDoc = 0.01 * unitScale;
    const maxDevDoc = 0.0045 * unitScale;
    const trimmed = offsetPiecesTrimmed(sourcePieces, signedOffset, minSegDoc, maxDevDoc);
    const pathPieces = trimmed ? polylinePiecesToOffsetSource(decomposePolyline(trimmed.vertices, true)) : null;
    const ring = trimmed ? sampleToolpathRing(trimmed.vertices, Math.min(camChordTol(doc), halfKerf * 0.25)) : null;
    const nextSignedArea = trimmed ? bulgedPolylineSignedArea(trimmed.vertices) : 0;
    const sameSign =
      (origSignedArea >= 0 && nextSignedArea > minValidArea) ||
      (origSignedArea < 0 && nextSignedArea < -minValidArea);
    const valid =
      !!trimmed &&
      !!pathPieces &&
      pathPieces.length >= 2 &&
      !!ring &&
      sameSign &&
      trimmed.maxDroppedRun <= Math.PI * options.kerfWidth &&
      (isOuter
        ? Math.abs(nextSignedArea) > origExactArea + areaEps && pointInPolygon(pts[0], ring)
        : Math.abs(nextSignedArea) < origExactArea - areaEps && pointInPolygon(ring[0], pts)) &&
      !hasSelfIntersection(ring) &&
      piecesClearanceAtLeastPieces(pathPieces, sourcePieces, halfKerf * (1 - 1e-3));
    if (!valid) {
      collapsedIds.push(contour.id);
      continue;
    }
    if (trimmed.dropped > 0) roundedIds.push(contour.id);
    const vertices = trimmed.vertices;
    const id = createId();
    createdIds.push(id);
    sourceIdsOfCreated.push(contour.id);
    for (const sid of contour.sourceEntityIds) replacedIds.add(sid);
    created.push({
      ...base,
      id,
      layer,
      color: contour.color,
      type: 'polyline',
      closed: true,
      vertices,
    });
    if (isOuter) outerCompensated++;
    else innerCompensated++;
  }

  const kept = options.keepOriginal ?? true ? doc.entities : doc.entities.filter((e) => !replacedIds.has(e.id));
  return {
    doc: { ...doc, entities: [...kept, ...created] },
    outerCompensated,
    innerCompensated,
    createdIds,
    createdEntities: created,
    sourceIdsOfCreated,
    replacedIds: [...replacedIds],
    collapsedIds,
    roundedIds,
  };
}

/** Drill tolerance: a round hole within ±0.5 % of the bit is drilled to size (unit rounding), anything else is milled. */
export const DRILL_DIAMETER_TOLERANCE = 0.005;

/** The ONE rule (Studio + exporter) for "this hole is the bit size and can be drilled". */
export function isDrillableDiameter(holeDia: number, toolDia: number): boolean {
  return toolDia > 0 && Math.abs(holeDia - toolDia) <= toolDia * DRILL_DIAMETER_TOLERANCE;
}

/** Relative clearance used to toolpath a slot / notch / hole that is exactly the cutter width. */
export const EXACT_FIT_CLEARANCE = 1e-4;

/** A kerf run that writes toolpaths to {@link CAM_KERF_LAYER} and replaces earlier kerf paths of the same outlines. */
export interface KerfToolpathPlan {
  result: KerfCompResult;
  /** Closed part / hole outlines that were offset. */
  sourceIds: string[];
  /** Earlier kerf toolpaths of these outlines that the run replaces (re-running never stacks offsets). */
  replacedKerfIds: string[];
  /** Outlines with a slot, notch or hole exactly the cutter width: offset at 99.99 % of the width so the part is still cut. */
  exactFitIds: string[];
  /** Unclosed, branched, duplicate, or self-intersecting loose contours in scope (never silently skipped). */
  issues: CamContourIssue[];
  /** Closed contours held back because an unclosed / branched / duplicate contour surrounds them. */
  blockedContourIds: string[];
  /**
   * Outlines that already are the cut path (`cutListMeta.kerf`, Box Maker plates): never offset a second time.
   * `alreadyKerf` is that kerf when they all share one.
   */
  alreadyKerfIds: string[];
  alreadyKerf?: number;
}

export function planKerfToolpaths(doc: CadDocument, requestedIds: readonly string[] | undefined, kerfWidth: number): KerfToolpathPlan {
  const analysis = analyzeCamContours(doc);
  const allSourceIds = requestedIds
    ? resolveCamContourIds(doc, requestedIds)
    : analysis.contours.map((c) => c.id);
  // A Box Maker plate is drawn as the cut path already (outline + kerf / 2): offsetting it again cuts the kerf twice.
  const entById = new Map(doc.entities.map((e) => [e.id, e]));
  const embedded = new Map<string, number>();
  for (const id of allSourceIds) {
    const contour = analysis.contourById.get(id)!;
    const width = includedKerf(contour.sourceEntityIds.map(eid => entById.get(eid)));
    if (width !== undefined) embedded.set(id, width);
  }
  const alreadyKerfIds = [...embedded.keys()];
  const alreadyKerfs = new Set(embedded.values());
  const sourceIds = allSourceIds.filter(id => !embedded.has(id));
  const reqSet = requestedIds ? new Set(requestedIds) : null;
  const issues = reqSet
    ? analysis.issues.filter(
        (iss) =>
          iss.entityIds.some((eid) => reqSet.has(eid)) ||
          iss.blockedContourIds.some((cid) => reqSet.has(cid)),
      )
    : analysis.issues;
  const blockedContourIds = [...new Set(issues.flatMap((iss) => iss.blockedContourIds))];
  const srcSet = new Set(allSourceIds);
  // Every earlier toolpath of these outlines is replaced — also when the new cutter is too big for a hole,
  // so an old path can never be cut by mistake.
  const replacedKerfIds = doc.entities.filter((e) => e.camKerf && srcSet.has(e.camKerf.sourceId)).map((e) => e.id);
  const result = applyKerfCompensation(doc, sourceIds, { kerfWidth, keepOriginal: true, targetLayer: CAM_KERF_LAYER });
  // A slot, notch or hole exactly the cutter width makes the offset touch itself (zero-width) and the whole
  // outline would be dropped. The cutter does fit, so retry those outlines a hair narrower (0.01 %, far below
  // machine resolution: a 6 mm bit is offset 0.0003 mm less) — a feature even 0.1 % narrower is still rejected.
  const exactFitIds: string[] = [];
  if (result.collapsedIds.length > 0) {
    const retry = applyKerfCompensation(doc, result.collapsedIds, { kerfWidth: kerfWidth * (1 - EXACT_FIT_CLEARANCE), keepOriginal: true, targetLayer: CAM_KERF_LAYER });
    if (retry.createdEntities.length > 0) {
      const fitted = new Set(retry.sourceIdsOfCreated);
      exactFitIds.push(...fitted);
      result.createdEntities.push(...retry.createdEntities);
      result.createdIds.push(...retry.createdIds);
      result.sourceIdsOfCreated.push(...retry.sourceIdsOfCreated);
      result.replacedIds.push(...retry.replacedIds);
      result.outerCompensated += retry.outerCompensated;
      result.innerCompensated += retry.innerCompensated;
      result.collapsedIds = result.collapsedIds.filter((id) => !fitted.has(id));
      result.roundedIds.push(...retry.roundedIds);
      result.doc = { ...result.doc, entities: [...result.doc.entities, ...retry.createdEntities] };
    }
  }
  result.createdEntities.forEach((e, i) => {
    e.color = 'BYLAYER';
    const srcId = result.sourceIdsOfCreated[i];
    const contour = analysis.contourById.get(srcId);
    if (contour)
      e.camKerf = {
        sourceId: srcId,
        ...(contour.sourceEntityIds.length > 1 ? { sourceIds: contour.sourceEntityIds } : {}),
        width: kerfWidth,
        sourceSig: camContourSignature(doc, contour, entById),
        pathSig: camGeometrySignature(e),
        outer: contour.depth % 2 === 0,
      };
  });
  return {
    result, sourceIds, replacedKerfIds, exactFitIds, issues, blockedContourIds, alreadyKerfIds,
    ...(alreadyKerfs.size === 1 ? { alreadyKerf: [...alreadyKerfs][0] } : {}),
  };
}

/** True when a kerf run changes the drawing (new toolpaths, or old ones dropped because their hole is now too small). */
export function kerfPlanChangesDoc(plan: KerfToolpathPlan): boolean {
  return plan.result.createdEntities.length > 0 || plan.replacedKerfIds.length > 0;
}

/** Commit a {@link planKerfToolpaths} result: ensure the CAM_KERF layer exists, drop replaced paths, add the new ones. */
export function applyKerfToolpathPlan(doc: CadDocument, plan: KerfToolpathPlan): CadDocument {
  const drop = new Set(plan.replacedKerfIds);
  const hasLayer = doc.layers.some((l) => l.name.toUpperCase() === CAM_KERF_LAYER);
  return {
    ...doc,
    // A hidden / frozen / non-printing CAM_KERF layer would silently ignore the new toolpaths: an explicit kerf run shows it again
    layers: hasLayer
      ? doc.layers.map((l) => (l.name.toUpperCase() === CAM_KERF_LAYER && (!l.visible || l.frozen || l.printable === false) ? { ...l, visible: true, frozen: false, printable: true } : l))
      : [
          ...doc.layers,
          {
            name: CAM_KERF_LAYER,
            color: '#ff00ff',
            linetype: 'CONTINUOUS',
            lineweight: 0.25,
            visible: true,
            frozen: false,
            locked: false,
            printable: true,
            description: 'Kerf-compensated CNC / laser toolpaths (generated by KERFCOMP)',
          },
        ],
    entities: [...doc.entities.filter((e) => !drop.has(e.id)), ...plan.result.createdEntities],
  };
}

// ============================================================================
// FR-038: True-Shape 2D Nesting (Re-exported from dedicated nestingEngine.ts)
// ============================================================================
export interface NestCandidateSummary {
  closedIds: string[];
  openIds: string[];
  unsupportedIds: string[];
  skippedLockedOrHidden: number;
  totalChecked: number;
}

/**
 * Inspect candidate entities before nesting so the UI can warn clearly about open lines
 * or unsupported entity types instead of silently packing 0 parts.
 * Automatically ignores invisible/frozen layers, locked layers, and DEFPOINTS sheet frames.
 */
export function analyzeNestCandidates(
  doc: CadDocument,
  entityIds: readonly string[],
  options?: { excludeNestedOutput?: boolean },
): NestCandidateSummary {
  const idSet = new Set(nestSourceIds(doc, entityIds));
  const excludeNested = options?.excludeNestedOutput ?? false;
  const closedIds: string[] = [];
  const openIds: string[] = [];
  const unsupportedIds: string[] = [];
  let skippedLockedOrHidden = 0;
  for (const e of doc.entities) {
    if (e.isoLinkId || !idSet.has(e.id)) continue;
    if (e.layer.toUpperCase() === 'DEFPOINTS') continue;
    if (excludeNested && ((e.type === 'polyline' && e.nestedOutput) || e.nestCopy)) continue;
    if (!isEntityVisible(e, doc) || isEntityLocked(e, doc)) {
      skippedLockedOrHidden++;
      continue;
    }
    if (entityToClosedPoints(e)) {
      closedIds.push(e.id);
    } else if (e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed) || e.type === 'spline') {
      openIds.push(e.id);
    } else {
      unsupportedIds.push(e.id);
    }
  }
  return {
    closedIds,
    openIds,
    unsupportedIds,
    skippedLockedOrHidden,
    totalChecked: closedIds.length + openIds.length + unsupportedIds.length,
  };
}

export {
  buildSheetLocalExportDocument,
  extractNestableParts,
  getSheetPresetsForUnits,
  nestParts2D,
  type ExtractedNestHole,
  type ExtractedNestPart,
  type NestedPartPlacement,
  type NestFillStopReason,
  type NestGravity,
  type NestOptions,
  type NestPlacementMode,
  type NestQuality,
  type NestResult,
  type NestSheetPreset,
  type NestSheetSummary,
  type PartExtractionResult,
  type SheetExportDocumentResult,
  type SkippedNestEntity,
} from './nestingEngine';

// ============================================================================
// FR-039: True Circular-Arc Dog-Bone / T-Bone Fillets
// ============================================================================

function computeArcBulgeThroughMid(center: Point2D, pStart: Point2D, pThrough: Point2D, pEnd: Point2D): number {
  const a0 = angleBetweenPoints(center, pStart);
  const aMid = angleBetweenPoints(center, pThrough);
  const a1 = angleBetweenPoints(center, pEnd);
  const ccwSweep = normalizeAngle(a1 - a0);
  const midOff = normalizeAngle(aMid - a0);
  const isCCW = midOff <= ccwSweep + 1e-6;
  const sweep = isCCW ? ccwSweep : -(Math.PI * 2 - ccwSweep);
  return Math.tan(sweep / 4);
}

/**
 * FR-039: Insert mathematically exact circular-arc Dog-Bone or T-Bone reliefs (using polyline `bulge`)
 * so a round CNC cutter of `toolDiameter` physically clears square/arbitrary corners!
 * `cornerMode`: `'concave'` (outer profiles with reflex corners), `'convex'` (interior rectangular pockets), or `'all'`.
 */
export function applyDogBoneFillets(
  pl: PolylineEntity,
  toolDiameter: number,
  style: 'dogbone' | 'tbone' = 'dogbone',
  cornerMode: 'concave' | 'convex' | 'all' = 'concave',
  // A matching cutter contracts the relief to its centre. Oversizing by 1% left
  // a reverse arc of radius 0.03 mm for a 6 mm bit after kerf compensation.
  clearanceTolerance = 0,
): { entity: PolylineEntity; cornersModified: number; walls?: number[]; blocked?: 'acute' | 'curve' } {
  const r = toolDiameter / 2;
  const rEff = r * (1 + Math.max(0, clearanceTolerance));
  if (!(rEff > 1e-6) || !pl.closed || pl.vertices.length < 3) {
    return { entity: pl, cornersModified: 0 };
  }
  // Deduplicate consecutive coincident vertices while preserving original bulges
  const verts: PolylineVertex[] = [];
  const original: number[] = [];
  for (const v of pl.vertices) {
    if (verts.length === 0 || dist(verts[verts.length - 1], v) > 1e-6) {
      verts.push({ x: v.x, y: v.y, ...(v.bulge ? { bulge: v.bulge } : {}) });
    }
    original.push(verts.length - 1);
  }
  while (verts.length > 2 && dist(verts[0], verts[verts.length - 1]) <= 1e-6) verts.pop();
  if (verts.length < 3) return { entity: pl, cornersModified: 0 };

  const ccw = signedPolygonArea(verts) >= 0;
  const n = verts.length;
  const edgeLens: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    edgeLens[i] = dist(verts[i], verts[(i + 1) % n]);
  }

  // Pass 1: evaluate candidate corner reliefs and per-edge leg consumption budgets
  interface CornerPlan {
    active: boolean;
    inNeed: number;
    outNeed: number;
    pStart: Point2D;
    pEnd: Point2D;
    tangent?: { start: Point2D; end: Point2D };
    bulge: number;
  }
  const plans: CornerPlan[] = new Array(n);
  let curvedCorner = false;

  for (let i = 0; i < n; i++) {
    const prevIdx = (i - 1 + n) % n;
    const nextIdx = (i + 1) % n;
    const prev = verts[prevIdx];
    const curr = verts[i];
    const next = verts[nextIdx];
    // Preserve any existing arc segments adjacent to this corner
    if (Math.abs(prev.bulge ?? 0) > 1e-6 || Math.abs(curr.bulge ?? 0) > 1e-6) {
      // Test the actual tangents, not the chords. A smooth line/arc join needs no warning.
      const incoming = Math.atan2(curr.y - prev.y, curr.x - prev.x) + 2 * Math.atan(prev.bulge ?? 0);
      const outgoing = Math.atan2(next.y - curr.y, next.x - curr.x) - 2 * Math.atan(curr.bulge ?? 0);
      const turn = Math.sin(outgoing - incoming) * (ccw ? 1 : -1);
      if ((cornerMode !== 'convex' && turn < -1e-6) || (cornerMode !== 'concave' && turn > 1e-6)) curvedCorner = true;
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }
    const vIn = sub(curr, prev);
    const vOut = sub(next, curr);
    const lIn = edgeLens[prevIdx];
    const lOut = edgeLens[i];
    if (lIn < 1e-6 || lOut < 1e-6) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }
    const cross = vIn.x * vOut.y - vIn.y * vOut.x;
    const isConcave = ccw ? cross < -1e-6 : cross > 1e-6;
    const isConvex = ccw ? cross > 1e-6 : cross < -1e-6;
    const shouldModify =
      (cornerMode === 'concave' && isConcave) ||
      (cornerMode === 'convex' && isConvex) ||
      (cornerMode === 'all' && (isConcave || isConvex));

    if (!shouldModify) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }

    const uIn = scale(vIn, 1 / lIn);
    const uOut = scale(vOut, 1 / lOut);
    const airBisectorRaw = sub(uOut, uIn);
    const bl = len(airBisectorRaw);
    if (bl < 1e-6) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }
    const airDir = scale(airBisectorRaw, 1 / bl);
    const cosPhi = Math.max(0, Math.min(1, airDir.x * -uIn.x + airDir.y * -uIn.y));

    if (style === 'tbone') {
      // Below 90 degrees the opposite wall cuts through the bit at the
      // semicircle's centre. Kerf compensation would bypass the relief.
      if (uIn.x * uOut.x + uIn.y * uOut.y < -1e-10) {
        return { entity: pl, cornersModified: 0, blocked: 'acute' };
      }
      const need = 2 * rEff;
      if (lOut < need + 1e-4) {
        plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
        continue;
      }
      const center = add(curr, scale(uOut, rEff));
      const pStart = curr;
      const pEnd = add(curr, scale(uOut, need));
      const nOut = perp(uOut);
      const matNormal = nOut.x * uIn.x + nOut.y * uIn.y >= 0 ? nOut : scale(nOut, -1);
      const pMid = add(center, scale(matNormal, rEff));
      const bulge = computeArcBulgeThroughMid(center, pStart, pMid, pEnd);
      plans[i] = { active: true, inNeed: 0, outNeed: need, pStart, pEnd, bulge };
    } else {
      // In an acute corner the circle alone has a neck narrower than the bit.
      // Flare its entrance with two tangents. In bisector coordinates the circle
      // centre is (r,0) and the upper tangent has normal (-sin b, cos b).
      // Intersect it with the original wall at distance dLeg from the corner.
      const half = Math.acos(cosPhi);
      const flare = Math.min(half / 3, (Math.PI / 4 - half) / 2);
      const acute = flare > 1e-8;
      const dLeg = acute
        ? rEff * (1 - Math.sin(flare)) / Math.sin(half - flare)
        : 2 * rEff * cosPhi;
      if (lIn < dLeg + 1e-4 || lOut < dLeg + 1e-4) {
        plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
        continue;
      }
      const center = add(curr, scale(airDir, rEff));
      const pBefore = sub(curr, scale(uIn, dLeg));
      const pAfter = add(curr, scale(uOut, dLeg));
      let tangent: CornerPlan['tangent'];
      if (acute) {
        const mid = sub(center, scale(airDir, rEff * Math.sin(flare)));
        const side = scale(perp(airDir), Math.sign(cross) * rEff * Math.cos(flare));
        tangent = { start: add(mid, side), end: sub(mid, side) };
      }
      const bulge = computeArcBulgeThroughMid(center, tangent?.start ?? pBefore, curr, tangent?.end ?? pAfter);
      plans[i] = { active: true, inNeed: dLeg, outNeed: dLeg, pStart: pBefore, pEnd: pAfter, bulge, tangent };
    }
  }

  // Pass 2: enforce shared-edge budget so adjacent corner reliefs NEVER overlap or reverse an edge!
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (plans[i].active && plans[j].active) {
      if (plans[i].outNeed + plans[j].inNeed > edgeLens[i] - 1e-4) {
        plans[j].active = false;
        plans[j].inNeed = 0;
        plans[j].outNeed = 0;
      }
    }
  }

  // Pass 3: assemble final polyline preserving unmodified bulges
  const outVerts: PolylineVertex[] = [];
  const walls: number[] = [];
  let cornersModified = 0;
  for (let i = 0; i < n; i++) {
    const p = plans[i];
    if (p.active) {
      cornersModified++;
      if (p.tangent) {
        outVerts.push(p.pStart, { ...p.tangent.start, bulge: p.bulge }, p.tangent.end, p.pEnd);
      } else {
        outVerts.push({ ...p.pStart, bulge: p.bulge }, { ...p.pEnd, bulge: 0 });
      }
    } else {
      outVerts.push({ x: verts[i].x, y: verts[i].y, ...(verts[i].bulge ? { bulge: verts[i].bulge } : {}) });
    }
    walls.push(outVerts.length - 1);
  }

  // Final self-intersection safety check on sampled outline
  const sampledOut = dedupeRing(samplePolyline(outVerts, true));
  if (cornersModified > 0 && hasSelfIntersection(sampledOut)) {
    return { entity: pl, cornersModified: 0 };
  }

  return {
    entity: {
      ...pl,
      vertices: outVerts,
      ...(cornersModified > 0 ? { camDogbone: { bitDiameter: toolDiameter, style } } : {}),
    },
    cornersModified,
    walls: original.map(i => walls[i % n]),
    ...(curvedCorner ? { blocked: 'curve' as const } : {}),
  };
}

/**
 * True when `ent` is a closed contour lying strictly inside another visible closed contour — i.e. a hole,
 * pocket or slot cut out of a part (its material corners are the contour's convex corners).
 */
export function isContourInsideAnother(doc: CadDocument, ent: CadEntity): boolean {
  // Even-odd: an island inside a hole is a part again; sheet frames (DEFPOINTS) and kerf toolpaths never count
  const analysis = analyzeCamContours(doc);
  const contour = analysis.contourById.get(ent.id) ?? analysis.contourByEntityId.get(ent.id);
  return ((contour?.depth ?? 0) % 2) === 1;
}

// ============================================================================
// FR-040: Unit-Safe 2D CAM / G-Code Exporter (GRBL / ISO)
// ============================================================================

export interface CamUnitDefaults {
  sheetW: number;
  sheetH: number;
  /** Nesting Studio's gap between parts: small, so a laser or plasma sheet holds as many parts as it can. */
  partSpacing: number;
  kerfW: number;
  cutDepth: number;
  stepDown: number;
  feedRate: number;
  gcodeUnits: 'mm' | 'in';
}

/**
 * Unit-aware safe CAM defaults so opening CNC/Laser/Nesting/G-Code Studio on an inch, cm, m, or ft
 * drawing NEVER pre-fills 25.4× oversized millimeter plunges or feeds!
 */
export function getDefaultCamParamsForUnits(units: CadUnit): CamUnitDefaults {
  switch (units) {
    case 'in':
      return {
        sheetW: 24,
        sheetH: 16,
        partSpacing: 0.2,
        kerfW: 0.006,
        cutDepth: 0.25,
        stepDown: 0.08,
        feedRate: 30,
        gcodeUnits: 'in',
      };
    case 'ft':
      return {
        sheetW: 2,
        sheetH: 1.333,
        partSpacing: 0.02,
        kerfW: 0.0005,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
    case 'cm':
      return {
        sheetW: 60,
        sheetH: 40,
        partSpacing: 0.5,
        kerfW: 0.015,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
    case 'm':
      return {
        sheetW: 0.6,
        sheetH: 0.4,
        partSpacing: 0.005,
        kerfW: 0.00015,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
    case 'mm':
    default:
      return {
        sheetW: 600,
        sheetH: 400,
        partSpacing: 5,
        kerfW: 0.15,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
  }
}

export type CamPostProcessor = 'grbl' | 'linuxcnc' | 'mach3' | 'fanuc' | 'marlin';
export type CamCutterComp = 'none' | 'G41' | 'G42';
export type CamDrillCycle = 'none' | 'G81' | 'G83';

export interface CamToolPreset {
  id: string;
  toolNumber: number;
  name: string;
  kind: 'endmill' | 'vbit' | 'drill' | 'laser';
  diameterMm: number;
  flutes: number;
  spindleRpm: number;
  feedRateMmMin: number;
  plungeRateMmMin: number;
  stepDownMm: number;
}

export const CAM_TOOL_LIBRARY: readonly CamToolPreset[] = [
  { id: 'em-3mm', toolNumber: 1, name: '3.0mm 2F Flat Endmill (Wood/Alu)', kind: 'endmill', diameterMm: 3.0, flutes: 2, spindleRpm: 16000, feedRateMmMin: 900, plungeRateMmMin: 300, stepDownMm: 1.5 },
  { id: 'em-6mm', toolNumber: 2, name: '6.0mm 2F Flat Endmill (Plywood/MDF)', kind: 'endmill', diameterMm: 6.0, flutes: 2, spindleRpm: 14000, feedRateMmMin: 1400, plungeRateMmMin: 400, stepDownMm: 3.0 },
  { id: 'em-1-8in', toolNumber: 7, name: '1/8" (3.175mm) 2F Flat Endmill (Wood)', kind: 'endmill', diameterMm: 3.175, flutes: 2, spindleRpm: 16000, feedRateMmMin: 1000, plungeRateMmMin: 300, stepDownMm: 1.6 },
  { id: 'em-1-4in', toolNumber: 8, name: '1/4" (6.35mm) 2F Flat Endmill (Plywood/MDF)', kind: 'endmill', diameterMm: 6.35, flutes: 2, spindleRpm: 14000, feedRateMmMin: 1500, plungeRateMmMin: 400, stepDownMm: 3.2 },
  { id: 'em-1.5mm', toolNumber: 3, name: '1.5mm 2F Detail Endmill (PCB/Acrylic)', kind: 'endmill', diameterMm: 1.5, flutes: 2, spindleRpm: 20000, feedRateMmMin: 450, plungeRateMmMin: 150, stepDownMm: 0.6 },
  { id: 'dr-5mm', toolNumber: 4, name: '5.0mm Twist Drill (HSS)', kind: 'drill', diameterMm: 5.0, flutes: 2, spindleRpm: 3000, feedRateMmMin: 200, plungeRateMmMin: 180, stepDownMm: 2.0 },
  { id: 'vb-60', toolNumber: 5, name: '60° V-Bit Engraving Cutter', kind: 'vbit', diameterMm: 6.0, flutes: 2, spindleRpm: 18000, feedRateMmMin: 600, plungeRateMmMin: 200, stepDownMm: 1.0 },
  { id: 'laser-10w', toolNumber: 6, name: '10W Diode / CO2 Laser (0.15mm Kerf)', kind: 'laser', diameterMm: 0.15, flutes: 0, spindleRpm: 1000, feedRateMmMin: 1200, plungeRateMmMin: 1200, stepDownMm: 1.0 },
];

export interface CamCutterPreset {
  /** Short chip label, e.g. "Laser 0.15 mm" */
  label: string;
  /** Kerf width / bit diameter in DOCUMENT units */
  width: number;
  kind: 'laser' | 'plasma' | 'bit';
}

/**
 * Single source of truth for the cut widths offered by KERFCOMP, DOGBONE and the CNC / CAM Studio.
 * For a laser or plasma the kerf is the burnt-away strip; for a router the kerf IS the bit diameter.
 */
export function getCamCutterPresets(units: CadUnit): CamCutterPreset[] {
  const toDoc = (mm: number) => Number((mm / (UNIT_TO_MM[units] ?? 1)).toPrecision(4));
  const fmt = (v: number) => `${v} ${units}`;
  if (units === 'in') {
    return [
      { label: `Laser ${fmt(0.006)}`, width: 0.006, kind: 'laser' },
      { label: `Plasma ${fmt(0.05)}`, width: 0.05, kind: 'plasma' },
      { label: 'Router bit Ø1/8" (0.125 in)', width: 0.125, kind: 'bit' },
      { label: 'Router bit Ø1/4" (0.25 in)', width: 0.25, kind: 'bit' },
    ];
  }
  const laser = Number(getDefaultCamParamsForUnits(units).kerfW.toPrecision(4));
  const bits = CAM_TOOL_LIBRARY.filter((t) => t.kind === 'endmill')
    .map((t) => t.diameterMm)
    .sort((a, b) => b - a);
  return [
    { label: `Laser ${fmt(laser)}`, width: laser, kind: 'laser' },
    { label: `Plasma ${fmt(toDoc(1.2))}`, width: toDoc(1.2), kind: 'plasma' },
    ...bits.map((mm) => ({ label: `Router bit Ø${fmt(toDoc(mm))}`, width: toDoc(mm), kind: 'bit' as const })),
  ];
}

/** Standard router bit of CNC / CAM Studio: Ø3 mm in metric drawings, the same-size 1/8" bit in inch and foot drawings. */
export function defaultRouterToolId(units: CadUnit): string {
  return units === 'in' || units === 'ft' ? 'em-1-8in' : 'em-3mm';
}

/**
 * Smallest gap between two neighbouring parts for a router bit (document units, same as `bitDia`). The bit cuts a
 * channel one bit wide on the waste side of each outline. A holding tab bridges that channel to the material between
 * the parts, so with tabs the two channels must not meet (2 × bit); without tabs a channel may only not reach the
 * neighbour part (1 × bit). The G-code export's tab check measures the same.
 */
export function routerGapNeed(bitDia: number, holdingTabs: number): number {
  return (holdingTabs > 0 ? 2 : 1) * bitDia;
}

/** Nesting Studio's gap step per unit (0.5 mm, 0.1 cm, 0.001 m, 0.025 in, 0.005 ft): a gap rounded up to one a user types. */
export function roundGapUp(v: number, units: CadUnit): number {
  const step = units === 'in' ? 0.025 : units === 'ft' ? 0.005 : units === 'cm' ? 0.1 : units === 'm' ? 0.001 : 0.5;
  const n = Math.ceil(v / step - 1e-6);
  return Number((n * step).toFixed(6));
}

/** True when `gap` holds `need` (the export allows 0.1 % for rounding, as its own check does). */
const gapHolds = (gap: number, need: number) => gap >= need * (1 - 1e-3);

/**
 * Nesting Studio's gap for parts cut with this router bit (document units): what the bit needs, rounded up to a gap a
 * user types, and never below the laser gap. Standard bit with 2 tabs: 6 mm, 0.6 cm, 0.006 m, 0.25 in, 0.025 ft.
 */
export function routerPartSpacing(units: CadUnit, bitDia: number, holdingTabs: number): number {
  return Math.max(getDefaultCamParamsForUnits(units).partSpacing, roundGapUp(routerGapNeed(bitDia, holdingTabs), units));
}

const isInchTool = (t: CamToolPreset) => /in$/.test(t.id);

/**
 * The widest end mill of the library that fits `gap` (document units) with these holding tabs, or null. Bits of the
 * drawing's own system come first (metric in mm/cm/m, inch sizes in in/ft), as a user there buys them.
 */
export function fitRouterToolFor(gap: number, holdingTabs: number, units: CadUnit): CamToolPreset | null {
  const k = UNIT_TO_MM[units] ?? 1;
  const imperial = units === 'in' || units === 'ft';
  const fits = CAM_TOOL_LIBRARY.filter((t) => t.kind === 'endmill' && gapHolds(gap, routerGapNeed(t.diameterMm / k, holdingTabs)));
  const own = fits.filter((t) => isInchTool(t) === imperial);
  return (own.length > 0 ? own : fits).sort((a, b) => b.diameterMm - a.diameterMm)[0] ?? null;
}

/** Smallest distance between two closed rings (0 when they touch or cross). */
function ringGap(a: readonly Point2D[], b: readonly Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i], a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j], b2 = b[(j + 1) % b.length];
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return 0;
      const d = Math.min(distPointToSegment(a1, b1, b2), distPointToSegment(a2, b1, b2), distPointToSegment(b1, a1, a2), distPointToSegment(b2, a1, a2));
      if (d < best) best = d;
    }
  }
  return best;
}

/** Distance between two closed outlines of the drawing (document units), or null when one is not a closed outline. */
export function outlineGap(doc: CadDocument, idA: string, idB: string): number | null {
  const ra = contourRingById(doc, idA);
  const rb = contourRingById(doc, idB);
  return ra && rb ? ringGap(ra, rb) : null;
}

export interface NestGapCheck {
  /** Two outlines of different packed parts on one sheet are closer than `need`. */
  tooClose: boolean;
  /** The smallest such gap (document units), null when every gap holds `need`. */
  gap: number | null;
  need: number;
  /** The outlines that are too close (both sides), in drawing order. */
  ids: string[];
  /** Their sheets (1-based, over all runs in drawing order). */
  sheets: number[];
}

/**
 * Pre-check of CNC / CAM Studio (cam-tommer-afstand-01): after 2D Nesting, are the packed parts in `ids` far enough apart
 * for the router (`need`, see {@link routerGapNeed})? Compares the closed outlines of different placements on the same
 * sheet (a part in another part's hole counts too). Read only. Bounding boxes first, so it stays fast on big nests.
 */
export function checkNestGap(doc: CadDocument, ids: readonly string[], need: number): NestGapCheck {
  const none: NestGapCheck = { tooClose: false, gap: null, need, ids: [], sheets: [] };
  if (!(need > 0)) return none;
  const inScope = new Set(ids);
  const sheetNo = nestSheetNumbers(doc);
  type Item = { id: string; sheet: string; place: string; ring: Point2D[]; minX: number; minY: number; maxX: number; maxY: number };
  const items: Item[] = [];
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (!inScope.has(e.id) || tag?.role !== 'part' || typeof tag.run !== 'string' || !tag.run || typeof tag.sheet !== 'number') continue;
    const ring = camClosedRing(e, doc);
    if (!ring) continue;
    const sheet = nestSheetKey(tag);
    const bb = bboxFromPoints(ring);
    items.push({ id: e.id, sheet, place: `${tag.run}:${tag.place ?? e.id}`, ring, minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY });
  }
  if (items.length < 2) return none;
  const reach = need * (1 - 1e-3);
  const order = [...items].sort((a, b) => a.minX - b.minX);
  let gap = Infinity;
  const close = new Set<string>();
  const sheets = new Set<number>();
  for (let i = 0; i < order.length; i++) {
    const a = order[i];
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j];
      if (b.minX > a.maxX + reach) break;
      if (a.sheet !== b.sheet || a.place === b.place) continue;
      if (b.minY > a.maxY + reach || a.minY > b.maxY + reach) continue;
      const g = ringGap(a.ring, b.ring);
      if (g >= reach) continue;
      gap = Math.min(gap, g);
      close.add(a.id);
      close.add(b.id);
      const n = sheetNo.get(a.sheet);
      if (n !== undefined) sheets.add(n + 1);
    }
  }
  if (close.size === 0) return none;
  return {
    tooClose: true,
    gap,
    need,
    ids: items.filter((it) => close.has(it.id)).map((it) => it.id),
    sheets: [...sheets].sort((x, y) => x - y),
  };
}

export const workZeroNames = {
  bottomLeft: 'lower left', bottomRight: 'lower right', topLeft: 'upper left', topRight: 'upper right',
  center: 'center', drawing: 'drawing 0,0', sheet: 'sheet lower left',
} as const;
export type WorkZero = Point2D & { name: keyof typeof workZeroNames };

export interface GcodeExportOptions {
  /** XY in document units, before conversion to the post's units. Omit for legacy output. */
  workZero?: WorkZero;
  /** Explicitly approved through-cut waste, keyed by the actual path (including kerf offsets). */
  innerTabs?: ReadonlySet<string>;
  /** Material thickness from Z0, in output units. Independent of the selected XY datum. */
  stockThickness?: number;
  cutDepth: number;
  stepDown?: number;
  safeZ?: number;
  feedRate?: number;
  plungeRate?: number;
  /** Spindle RPM (M3 S<rpm>; 0 skips spindle spin-up dwell). */
  spindleRpm?: number;
  /** Spindle spin-up dwell in seconds after M3 S<rpm> (default 3 s when spindleRpm > 0; 0 disables). */
  spindleDwellSec?: number;
  leadInLength?: number;
  holdingTabs?: number;
  tabWidth?: number;
  tabHeight?: number;
  units?: 'mm' | 'in';
  includeNonPrintableLayers?: boolean;
  /** Target CNC controller post-processor (default 'grbl') (GAP-13) */
  postProcessor?: CamPostProcessor;
  /** Tool number for T<n> M6 tool-change header (default 1) (GAP-13) */
  toolNumber?: number;
  /** Human-readable tool name for the top-of-file header comment (sanitized to controller-safe ASCII). */
  toolName?: string;
  /** Tool diameter in output units (used for drill recognition & header comment) (GAP-13) */
  toolDiameter?: number;
  /** Controller-side cutter radius compensation G41 (left) / G42 (right) with G40 cancel (GAP-13) */
  cutterComp?: CamCutterComp;
  /** Canned drilling cycle for POINT entities & small drill circles (G81 standard / G83 peck) (GAP-13) */
  drillCycle?: CamDrillCycle;
  /** Peck increment Q for G83 peck drilling (default = stepDown) (GAP-13) */
  peckDepth?: number;
  /** Retract plane R for G81/G83 canned cycles (default = safeZ * 0.5) (GAP-13) */
  retractZ?: number;
  /** Enable flood coolant M8 / M9 (default false) (GAP-13) */
  coolant?: boolean;
  /** Program number O<n> for Fanuc post-processor (default 1001) */
  programNumber?: number;
  /**
   * Write circular stretches (circles, arcs, dog-bone reliefs, rounded kerf offsets) as true G2/G3 arcs
   * instead of many short G1 lines (default true). Smoother motion and far smaller files.
   */
  arcs?: boolean;
  /**
   * Part / hole depth per entity id, classified against the WHOLE drawing (see getContourDepths). Without it the
   * exporter classifies only the exported subset, so a hole exported on its own would be treated as a part.
   */
  depthById?: ReadonlyMap<string, number>;
  /**
   * Outlines of the job that the caller left out because the bit does not fit them (cnc-kun-huller-01): counted in the
   * header's skipped= and named by size, so the file itself says that something is missing.
   */
  leftOut?: { count: number; sizes: string };
}

type ToolMove = { p: Point2D; isTab: boolean };
type EmitMove = ToolMove & { arc?: { center: Point2D; cw: boolean; via: Point2D[] } };

/**
 * Merge runs of ≥ 4 consecutive moves that lie on one circle (within `tol`, each step ≤ 15° and turning the same way)
 * into single arc moves. Moves with a different `isTab` flag never merge, so holding tabs stay exact.
 */
export function fitArcMoves(start: Point2D, moves: readonly ToolMove[], tol: number): EmitMove[] {
  const out: EmitMove[] = [];
  const pts: Point2D[] = [start, ...moves.map((m) => m.p)];
  const maxStep = Math.PI / 12;
  const circleThrough = (a: Point2D, b: Point2D, c: Point2D): { center: Point2D; r: number } | null => {
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < 1e-12) return null;
    const a2 = a.x * a.x + a.y * a.y;
    const b2 = b.x * b.x + b.y * b.y;
    const c2 = c.x * c.x + c.y * c.y;
    const ux = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
    const uy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
    const center = pt(ux, uy);
    return { center, r: dist(center, a) };
  };
  // Does pts[i..j] form one arc?
  const tryArc = (i: number, j: number): { center: Point2D; cw: boolean } | null => {
    const tab = moves[i].isTab; // moves[i] ends at pts[i + 1]
    for (let k = i; k < j; k++) if (moves[k].isTab !== tab) return null;
    const c = circleThrough(pts[i], pts[Math.floor((i + j) / 2)], pts[j]);
    if (!c || c.r < tol * 10 || c.r > 1e5) return null;
    let turn = 0;
    let sweep = 0;
    for (let k = i; k <= j; k++) {
      if (Math.abs(dist(pts[k], c.center) - c.r) > tol) return null;
      if (k === i) continue;
      const a0 = Math.atan2(pts[k - 1].y - c.center.y, pts[k - 1].x - c.center.x);
      const a1 = Math.atan2(pts[k].y - c.center.y, pts[k].x - c.center.x);
      let da = a1 - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      if (Math.abs(da) < 1e-9 || Math.abs(da) > maxStep) return null;
      const sgn = Math.sign(da);
      if (turn !== 0 && sgn !== turn) return null;
      turn = sgn;
      sweep += Math.abs(da);
      // Every drawn chord must lie within `tol` of the arc that replaces it: a deliberate polygon (whose facets are
      // the design) never qualifies, only finely sampled true curves do.
      if (c.r * (1 - Math.cos(Math.abs(da) / 2)) > tol) return null;
    }
    if (sweep > Math.PI * 1.9) return null;
    return { center: c.center, cw: turn < 0 };
  };
  let i = 0;
  while (i < moves.length) {
    let best: { j: number; arc: { center: Point2D; cw: boolean } } | null = null;
    for (let j = i + 4; j <= moves.length && j - i <= 400; j++) {
      const arc = tryArc(i, j);
      if (arc) best = { j, arc };
      else if (best) break;
      else if (j - i >= 4) break;
    }
    if (best) {
      const end = moves[best.j - 1];
      out.push({ p: end.p, isTab: end.isTab, arc: { ...best.arc, via: moves.slice(i, best.j - 1).map((m) => m.p) } });
      i = best.j;
    } else {
      out.push(moves[i]);
      i++;
    }
  }
  return out;
}

let lastTabSubdivisionWorkSteps = 0;

/** Exact loop-step count from the most recent `subdivideLoopWithTabs` call (diagnostic/complexity metric). */
export function getLastTabSubdivisionWorkSteps(): number {
  return lastTabSubdivisionWorkSteps;
}

type GcodeSeg =
  | { kind: 'line'; from: Point2D; to: Point2D; isTab: boolean }
  | { kind: 'arc'; from: Point2D; to: Point2D; center: Point2D; radius: number; cw: boolean; sweep: number; isTab: boolean };

function gcodeSegLen(s: GcodeSeg): number {
  return s.kind === 'line' ? dist(s.from, s.to) : s.radius * s.sweep;
}

function gcodeSegPointAt(s: GcodeSeg, frac: number): Point2D {
  const t = Math.max(0, Math.min(1, frac));
  if (s.kind === 'line') {
    return pt(s.from.x + (s.to.x - s.from.x) * t, s.from.y + (s.to.y - s.from.y) * t);
  }
  const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
  const ang = a0 + (s.cw ? -1 : 1) * s.sweep * t;
  return pt(s.center.x + s.radius * Math.cos(ang), s.center.y + s.radius * Math.sin(ang));
}

function gcodeSegSubSlice(s: GcodeSeg, t0: number, t1: number, isTab: boolean): GcodeSeg {
  const p0 = t0 <= 1e-12 ? s.from : gcodeSegPointAt(s, t0);
  const p1 = t1 >= 1 - 1e-12 ? s.to : gcodeSegPointAt(s, t1);
  if (s.kind === 'line') {
    return { kind: 'line', from: p0, to: p1, isTab };
  }
  return {
    kind: 'arc',
    from: p0,
    to: p1,
    center: s.center,
    radius: s.radius,
    cw: s.cw,
    sweep: s.sweep * Math.max(0, t1 - t0),
    isTab,
  };
}

function pushSplitArcSeg(
  out: GcodeSeg[],
  center: Point2D,
  radius: number,
  startAngle: number,
  sweep: number,
  cw: boolean,
  pStart: Point2D,
  pEnd: Point2D,
) {
  if (!(radius > 1e-12) || !(sweep > 1e-12)) return;
  // Split arcs > 185° into two equal halves so every G2/G3 arc stays <= ~180° (keeping 180° dog-bones as one single arc)
  const dir = cw ? -1 : 1;
  if (sweep > Math.PI * 1.03) {
    const half = sweep * 0.5;
    const midA = startAngle + dir * half;
    const mid = pt(center.x + radius * Math.cos(midA), center.y + radius * Math.sin(midA));
    out.push({ kind: 'arc', from: pStart, to: mid, center, radius, cw, sweep: half, isTab: false });
    out.push({ kind: 'arc', from: mid, to: pEnd, center, radius, cw, sweep: half, isTab: false });
  } else {
    out.push({ kind: 'arc', from: pStart, to: pEnd, center, radius, cw, sweep, isTab: false });
  }
}

function reverseGcodeSegs(segs: readonly GcodeSeg[]): GcodeSeg[] {
  const out: GcodeSeg[] = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (s.kind === 'line') {
      out.push({ kind: 'line', from: s.to, to: s.from, isTab: s.isTab });
    } else {
      out.push({ kind: 'arc', from: s.to, to: s.from, center: s.center, radius: s.radius, cw: !s.cw, sweep: s.sweep, isTab: s.isTab });
    }
  }
  return out;
}

/** Merge consecutive collinear straight segments (same isTab) with zero geometric deviation. */
function mergeCollinearSegs(segs: readonly GcodeSeg[], closed: boolean): GcodeSeg[] {
  if (segs.length < 2) return segs.slice();
  const canMerge = (a: GcodeSeg, b: GcodeSeg): boolean => {
    if (a.kind !== 'line' || b.kind !== 'line' || a.isTab !== b.isTab) return false;
    if (dist(a.to, b.from) > 1e-9) return false;
    const la = dist(a.from, a.to);
    const lb = dist(b.from, b.to);
    if (la < 1e-12 || lb < 1e-12) return true;
    const ux = (a.to.x - a.from.x) / la;
    const uy = (a.to.y - a.from.y) / la;
    const vx = (b.to.x - b.from.x) / lb;
    const vy = (b.to.y - b.from.y) / lb;
    const dot = ux * vx + uy * vy;
    const cross = Math.abs(ux * vy - uy * vx);
    return dot > 0 && cross < 1e-9 && distPointToSegment(a.to, a.from, b.to) <= 1e-9;
  };
  const out: GcodeSeg[] = [];
  for (const s of segs) {
    if (out.length > 0 && canMerge(out[out.length - 1], s)) {
      const prev = out[out.length - 1] as Extract<GcodeSeg, { kind: 'line' }>;
      out[out.length - 1] = { kind: 'line', from: prev.from, to: s.to, isTab: prev.isTab };
    } else {
      out.push(s);
    }
  }
  if (closed && out.length > 1 && canMerge(out[out.length - 1], out[0])) {
    const last = out.pop() as Extract<GcodeSeg, { kind: 'line' }>;
    out[0] = { kind: 'line', from: last.from, to: out[0].to, isTab: out[0].isTab };
  }
  return out;
}

/** Sample a GcodeSeg list into fine points for geometric containment / clearance / lead-in validation. */
function sampleGcodeSegsPoints(segs: readonly GcodeSeg[], closed: boolean, chordTol: number): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.kind === 'line') {
      if (i === 0) pts.push(s.from);
      pts.push(s.to);
    } else {
      const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
      const a1 = a0 + (s.cw ? -1 : 1) * s.sweep;
      const arcPts = sampleArc(
        { center: s.center, radius: s.radius, startAngle: a0, endAngle: a1, clockwise: s.cw },
        chordForSagitta(s.radius, chordTol),
        4,
      );
      for (let j = i === 0 ? 0 : 1; j < arcPts.length; j++) pts.push(arcPts[j]);
    }
  }
  return closed ? dedupeRing(pts, 1e-9) : pts;
}

/**
 * O(N + T) holding-tab subdivision directly on native line+arc segments: arc segments split at exact angles into
 * true sub-arcs instead of being flattened into chords.
 */
function subdivideSegsWithTabs(
  segs: readonly GcodeSeg[],
  tabCount: number,
  tabWidth: number,
  cornerClearance?: number,
): GcodeSeg[] {
  let workSteps = 0;
  const nSegs = segs.length;
  const cumLen = new Float64Array(nSegs + 1);
  cumLen[0] = 0;
  for (let i = 1; i <= nSegs; i++) {
    workSteps++;
    cumLen[i] = cumLen[i - 1] + gcodeSegLen(segs[i - 1]);
  }
  const perim = cumLen[nSegs];
  if (tabCount <= 0 || perim < 1e-3) {
    lastTabSubdivisionWorkSteps = workSteps;
    return segs.map((s) => ({ ...s, isTab: false }));
  }

  const maxSafeTabW = (perim / tabCount) * 0.5;
  const effTabWidth = Math.min(tabWidth, maxSafeTabW);
  if (effTabWidth < 1e-3) {
    lastTabSubdivisionWorkSteps = workSteps;
    return segs.map((s) => ({ ...s, isTab: false }));
  }

  // On new jobs put a whole raised span inside one smooth run. The start of the
  // loop is also a break: a plunge or the compensation lead must never land on a tab.
  const breaks = [0];
  if (cornerClearance !== undefined) {
    const tangent = (s: GcodeSeg, at: Point2D) => s.kind === 'line'
      ? sub(s.to, s.from) : scale(perp(sub(at, s.center)), s.cw ? -1 : 1);
    for (let i = 1; i < nSegs; i++) {
      const a = tangent(segs[i - 1], segs[i - 1].to);
      const b = tangent(segs[i], segs[i].from);
      if (a.x*b.x + a.y*b.y < Math.cos(Math.PI / 18) * len(a) * len(b)) breaks.push(cumLen[i]);
    }
    breaks.push(perim);
  }
  const tabRanges: Array<[number, number]> = [];
  const tabBreaks: number[] = [];
  for (let k = 0; k < tabCount; k++) {
    const ideal = ((k + 0.5) * perim) / tabCount;
    let c = ideal;
    if (cornerClearance !== undefined) {
      // Use disjoint sectors so neighbouring tabs (also across the seam) cannot overlap.
      const margin = effTabWidth / 2 + cornerClearance;
      let best = Infinity;
      for (let i = 1; i < breaks.length; i++) {
        const lo = Math.max(breaks[i-1], k * perim / tabCount) + margin;
        const hi = Math.min(breaks[i], (k+1) * perim / tabCount) - margin;
        if (hi < lo) continue;
        const candidate = Math.max(lo, Math.min(ideal, hi));
        if (Math.abs(candidate - ideal) < best) {
          best = Math.abs(candidate - ideal);
          c = candidate;
        }
      }
      if (!Number.isFinite(best)) return [];
    }
    const s0 = Math.max(0, c - effTabWidth / 2);
    const s1 = Math.min(perim, c + effTabWidth / 2);
    tabRanges.push([s0, s1]);
    tabBreaks.push(s0, s1);
  }

  // O(N + T) two-pointer merge of already-sorted `cumLen` and `tabBreaks`
  const sorted: number[] = [];
  let ci = 0;
  let ti = 0;
  const pushSorted = (v: number) => {
    if (sorted.length === 0 || v - sorted[sorted.length - 1] > 1e-9) {
      sorted.push(v);
    }
  };
  while (ci <= nSegs && ti < tabBreaks.length) {
    workSteps++;
    if (cumLen[ci] <= tabBreaks[ti]) pushSorted(cumLen[ci++]);
    else pushSorted(tabBreaks[ti++]);
  }
  while (ci <= nSegs) {
    workSteps++;
    pushSorted(cumLen[ci++]);
  }
  while (ti < tabBreaks.length) {
    workSteps++;
    pushSorted(tabBreaks[ti++]);
  }

  const out: GcodeSeg[] = [];
  let segIdx = 0;
  let tabIdx = 0;
  for (let i = 1; i < sorted.length; i++) {
    workSteps++;
    const s0 = sorted[i - 1];
    const s1 = sorted[i];
    if (s1 - s0 < 1e-9) continue;
    while (segIdx < nSegs - 1 && cumLen[segIdx + 1] <= s0 + 1e-9) {
      workSteps++;
      segIdx++;
    }
    const segStart = cumLen[segIdx];
    const segLen = Math.max(1e-12, cumLen[segIdx + 1] - segStart);
    const t0 = Math.max(0, Math.min(1, (s0 - segStart) / segLen));
    const t1 = Math.max(0, Math.min(1, (s1 - segStart) / segLen));

    const mid = (s0 + s1) * 0.5;
    while (tabIdx < tabRanges.length && tabRanges[tabIdx][1] < mid - 1e-6) {
      workSteps++;
      tabIdx++;
    }
    const isTab =
      tabIdx < tabRanges.length &&
      mid >= tabRanges[tabIdx][0] - 1e-6 &&
      mid <= tabRanges[tabIdx][1] + 1e-6;
    out.push(gcodeSegSubSlice(segs[segIdx], t0, t1, isTab));
  }
  lastTabSubdivisionWorkSteps = workSteps;
  return out;
}

/**
 * Remove micro-segments shorter than `minSegOut` (0.01 mm or inch equivalent) while keeping deviation <= `maxDevOut`
 * (<= 0.0045 mm) and preserving loop closure and holding-tab transitions.
 */
function cleanMicroGcodeSegs(
  input: readonly GcodeSeg[],
  closed: boolean,
  minSegOut: number,
  maxDevOut: number,
): GcodeSeg[] {
  const segs = mergeCollinearSegs(input, closed);
  if (segs.length <= 1) return segs;
  const out = segs.slice();
  let changed = true;
  let guard = 0;
  while (changed && out.length > 1 && guard < out.length * 4 + 8) {
    changed = false;
    guard++;
    for (let i = 0; i < out.length; i++) {
      const cur = out[i];
      const l = gcodeSegLen(cur);
      if (l >= minSegOut - 1e-9) continue;
      // Preserve an entire exact-fit tiny circle (all arcs tiny) as-is so zero-length quantization collapses it cleanly
      const hasPrev = closed || i > 0;
      const hasNext = closed || i + 1 < out.length;
      const prevIdx = (i - 1 + out.length) % out.length;
      const nextIdx = (i + 1) % out.length;
      const prev = hasPrev ? out[prevIdx] : null;
      const next = hasNext ? out[nextIdx] : null;

      // Option 1: merge micro-segment into following straight line (keeping start at cur.from)
      if (next && next.kind === 'line' && cur.isTab === next.isTab) {
        const dev = cur.kind === 'line'
          ? distPointToSegment(cur.to, cur.from, next.to)
          : Math.max(distPointToSegment(cur.to, cur.from, next.to), cur.radius);
        if (dev <= maxDevOut) {
          out[nextIdx] = { kind: 'line', from: cur.from, to: next.to, isTab: next.isTab };
          out.splice(i, 1);
          changed = true;
          break;
        }
      }
      // Option 2: merge micro-segment into preceding straight line (keeping end at cur.to)
      if (prev && prev.kind === 'line' && cur.isTab === prev.isTab) {
        const dev = cur.kind === 'line'
          ? distPointToSegment(cur.from, prev.from, cur.to)
          : Math.max(distPointToSegment(cur.from, prev.from, cur.to), cur.radius);
        if (dev <= maxDevOut) {
          out[prevIdx] = { kind: 'line', from: prev.from, to: cur.to, isTab: prev.isTab };
          out.splice(i, 1);
          changed = true;
          break;
        }
      }
      // Option 3: tiny micro-stub across a tab boundary (or between two arcs): collapse if total span <= maxDevOut
      if (l <= maxDevOut && prev && next) {
        if (next.kind === 'line') {
          out[nextIdx] = { kind: 'line', from: cur.from, to: next.to, isTab: next.isTab };
          out.splice(i, 1);
          changed = true;
          break;
        }
        if (prev.kind === 'line') {
          out[prevIdx] = { kind: 'line', from: prev.from, to: cur.to, isTab: prev.isTab };
          out.splice(i, 1);
          changed = true;
          break;
        }
        if (cur.kind === 'arc' && cur.radius <= maxDevOut) {
          const mid = cur.center;
          out[prevIdx] = { ...prev, to: mid };
          out[nextIdx] = { ...next, from: mid };
          out.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
  }
  return out;
}

/** Linearize a true arc segment into chords >= minSegOut with sagitta <= maxDevOut (used when arcs=false). */
function linearizeArcSeg(seg: Extract<GcodeSeg, { kind: 'arc' }>, minSegOut: number, maxDevOut: number): GcodeSeg[] {
  const arcLen = seg.radius * seg.sweep;
  if (arcLen < minSegOut) {
    return [{ kind: 'line', from: seg.from, to: seg.to, isTab: seg.isTab }];
  }
  const maxChord = chordForSagitta(seg.radius, maxDevOut);
  const maxByMinLen = Math.max(1, Math.floor(arcLen / (minSegOut * 1.02)));
  const needByTol = Math.max(1, Math.ceil(arcLen / maxChord));
  const steps = Math.min(maxByMinLen, needByTol);
  const out: GcodeSeg[] = [];
  let prev = seg.from;
  for (let s = 1; s <= steps; s++) {
    const next = s === steps ? seg.to : gcodeSegPointAt(seg, s / steps);
    out.push({ kind: 'line', from: prev, to: next, isTab: seg.isTab });
    prev = next;
  }
  return out;
}

export interface GcodeExportResult {
  gcode: string;
  pathCount: number;
  passCount: number;
  skippedCount: number;
  error?: string;
  /**
   * Set with `error` when the full-depth cut of one outline would cut away the holding tabs of another
   * (cam-tommer-afstand-01): the ids of both, as given in `entityIds`, so the Studio can name and show them.
   */
  invalidTabs?: boolean;
  tabClash?: { tabId: string; cutId: string };
}

export function exportDocumentToGcode(
  doc: CadDocument,
  entityIds?: readonly string[],
  options: GcodeExportOptions = { cutDepth: 3 },
): GcodeExportResult {
  const outUnits: 'mm' | 'in' = options.units ?? (doc.settings.units === 'in' ? 'in' : 'mm');
  // Physical coordinate conversion from document units -> output G-code units (G21 mm / G20 in)
  const docToOut = UNIT_TO_MM[doc.settings.units] / UNIT_TO_MM[outUnits];
  const zero = options.workZero;
  const scalePt = (p: Point2D): Point2D => pt((p.x - (zero?.x ?? 0)) * docToOut, (p.y - (zero?.y ?? 0)) * docToOut);

  const minUnitClamp = outUnits === 'in' ? 0.05 : 0.5;
  if (!Number.isFinite(options.cutDepth) || options.cutDepth <= 0) {
    return { gcode: '', pathCount: 0, passCount: 0, skippedCount: 0, error: 'cutDepth must be a positive finite number.' };
  }
  const cutDepth = options.cutDepth;
  const rawStepDown = options.stepDown ?? cutDepth;
  if (!Number.isFinite(rawStepDown) || rawStepDown <= 0) {
    return { gcode: '', pathCount: 0, passCount: 0, skippedCount: 0, error: 'stepDown must be a positive finite number.' };
  }

  // Plan passes at exact 3-decimal output precision (integer thousandths) so NO emitted rounded Z delta EVER exceeds rawStepDown!
  const maxPasses = 200;
  const cutDepthMils = Math.round(cutDepth * 1000);
  let maxStepMils = Math.floor(rawStepDown * 1000);
  if ((maxStepMils + 1) / 1000 <= rawStepDown) maxStepMils++;
  if (cutDepthMils < 1 || maxStepMils < 1 || maxStepMils / 1000 > rawStepDown) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: 0,
      skippedCount: 0,
      error: `Requested stepDown (${rawStepDown}) or cutDepth (${cutDepth}) is finer than 0.001 ${outUnits} output precision.`,
    };
  }
  const requiredPasses = Math.max(1, Math.ceil(cutDepthMils / maxStepMils));
  if (requiredPasses > maxPasses) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: requiredPasses,
      skippedCount: 0,
      error: `Requested cutDepth (${cutDepth}) / stepDown (${rawStepDown}) requires ${requiredPasses} passes at 0.001 ${outUnits} precision, exceeding safe maximum of ${maxPasses}. Increase stepDown or reduce cutDepth.`,
    };
  }

  const safeZ = Math.max(minUnitClamp, options.safeZ ?? (outUnits === 'in' ? 0.25 : 5));
  const feed = Math.max(1, options.feedRate ?? (outUnits === 'in' ? 30 : 800));
  const plunge = Math.max(1, options.plungeRate ?? (outUnits === 'in' ? 10 : 250));
  const rpm = Math.max(0, options.spindleRpm ?? 12000);
  const leadIn = Math.max(0, options.leadInLength ?? 0);
  const outerCount = Math.max(0, Math.floor(options.holdingTabs ?? 0));
  // Supplying thickness alone must not change XY placement, tab spans or the original-file header.
  const strictTabs = !!(zero || options.innerTabs || (options.stockThickness !== undefined &&
    (options.tabHeight !== undefined || options.tabWidth !== undefined)));
  const tabWidth = Math.max(minUnitClamp, options.tabWidth ?? (outUnits === 'in' ? 0.16 : 4));
  const requestedHeight = options.tabHeight ?? (outUnits === 'in' ? 0.06 : 1.5);
  const tabHeight = options.stockThickness === undefined ? Math.min(cutDepth * 0.9, Math.max(0, requestedHeight)) : requestedHeight;

  const idSet = entityIds ? new Set(entityIds) : null;
  const noPrintLayers = new Set(doc.layers.filter((l) => !l.printable).map((l) => l.name.toUpperCase()));
  noPrintLayers.add('DEFPOINTS');

  const paths: Array<{ id: string; pts: Point2D[]; segs: GcodeSeg[]; closed: boolean; area: number; isOuter: boolean; depth: number }> = [];
  const chordTol = camChordTol(doc);
  const outChordTol = chordTol * docToOut;
  const minSegOut = outUnits === 'in' ? 0.01 / 25.4 : 0.01;
  const maxDevOut = outUnits === 'in' ? 0.0045 / 25.4 : 0.0045;
  const drillHoles: Point2D[] = [];
  let skippedCount = 0;
  const leftOutCount = Math.max(0, Math.floor(options.leftOut?.count ?? 0));

  const postProcessor: CamPostProcessor = options.postProcessor ?? 'grbl';
  const postCaps: Record<
    CamPostProcessor,
    { supportsCutterComp: boolean; supportsCannedDrill: boolean; requireDecimal: boolean; parenComments: boolean }
  > = {
    grbl: { supportsCutterComp: false, supportsCannedDrill: false, requireDecimal: false, parenComments: false },
    marlin: { supportsCutterComp: false, supportsCannedDrill: false, requireDecimal: false, parenComments: false },
    linuxcnc: { supportsCutterComp: true, supportsCannedDrill: true, requireDecimal: false, parenComments: true },
    mach3: { supportsCutterComp: true, supportsCannedDrill: true, requireDecimal: true, parenComments: true },
    fanuc: { supportsCutterComp: true, supportsCannedDrill: true, requireDecimal: true, parenComments: true },
  };
  const caps = postCaps[postProcessor];
  const toolNumber = Math.max(1, Math.floor(options.toolNumber ?? 1));
  const requestedCutterComp: CamCutterComp = options.cutterComp ?? 'none';
  const effectiveCutterComp: CamCutterComp = caps.supportsCutterComp ? requestedCutterComp : 'none';
  const drillCycle: CamDrillCycle = options.drillCycle ?? 'none';
  const toolDia = options.toolDiameter && options.toolDiameter > 0 ? options.toolDiameter : undefined;
  const compMargin = outUnits === 'in' ? 0.01 : 0.25;
  // G41/G42 entry and G40 exit moves longer than the cutter DIAMETER (+ margin): LinuxCNC / Fanuc reject a comp
  // move that does not clear the cutter, and a shorter exit swings the cutter into the part.
  const minCompLead =
    effectiveCutterComp !== 'none' && toolDia
      ? Math.max(minUnitClamp, toolDia + compMargin)
      : 0;
  const effectiveLeadIn =
    effectiveCutterComp !== 'none'
      ? Math.max(leadIn, minCompLead)
      : leadIn;

  // Shared marking rule: marking/engraving entities are included ONLY when the entire selection is marking.
  const allowMarking = idSet ? selectionIsMarkingOnly(doc, idSet) : false;
  const analysis = analyzeCamContours(doc);
  const emittedContours = new Set<string>();
  const ptsToLineSegs = (pts: readonly Point2D[], closed: boolean): GcodeSeg[] => {
    const segs: GcodeSeg[] = [];
    const count = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (dist(a, b) > 1e-12) segs.push({ kind: 'line', from: a, to: b, isTab: false });
    }
    return segs;
  };
  const buildEntitySegs = (ent: CadEntity, closed: boolean, fallbackPts: readonly Point2D[]): GcodeSeg[] => {
    if (ent.type === 'circle') {
      const c = scalePt(ent.center);
      const r = ent.radius * docToOut;
      const p0 = pt(c.x + r, c.y);
      const p1 = pt(c.x - r, c.y);
      return [
        { kind: 'arc', from: p0, to: p1, center: c, radius: r, cw: false, sweep: Math.PI, isTab: false },
        { kind: 'arc', from: p1, to: p0, center: c, radius: r, cw: false, sweep: Math.PI, isTab: false },
      ];
    }
    if (ent.type === 'arc') {
      const c = scalePt(ent.center);
      const r = ent.radius * docToOut;
      const cw = !!ent.clockwise;
      const sweep = cw ? arcSweepCCW(ent.endAngle, ent.startAngle) : arcSweepCCW(ent.startAngle, ent.endAngle);
      const p0 = pt(c.x + r * Math.cos(ent.startAngle), c.y + r * Math.sin(ent.startAngle));
      const p1 = pt(c.x + r * Math.cos(ent.endAngle), c.y + r * Math.sin(ent.endAngle));
      const out: GcodeSeg[] = [];
      pushSplitArcSeg(out, c, r, ent.startAngle, sweep, cw, p0, p1);
      return out;
    }
    if (ent.type === 'polyline' && ent.vertices.length >= 2) {
      const pieces = decomposePolyline(ent.vertices, closed);
      const out: GcodeSeg[] = [];
      for (const pc of pieces) {
        if (pc.kind === 'line') {
          const p1 = scalePt(pc.p1);
          const p2 = scalePt(pc.p2);
          if (dist(p1, p2) > 1e-12) out.push({ kind: 'line', from: p1, to: p2, isTab: false });
        } else {
          const c = scalePt(pc.arc.center);
          const r = pc.arc.radius * docToOut;
          const cw = !!pc.arc.clockwise;
          const sweep = cw
            ? arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
            : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
          pushSplitArcSeg(out, c, r, pc.arc.startAngle, sweep, cw, scalePt(pc.p1), scalePt(pc.p2));
        }
      }
      return out.length > 0 ? out : ptsToLineSegs(fallbackPts, closed);
    }
    return ptsToLineSegs(fallbackPts, closed);
  };

  for (const e of doc.entities) {
    if (e.isoLinkId || (idSet && !idSet.has(e.id))) continue;
    if (!isEntityVisible(e, doc)) continue;
    if (!options.includeNonPrintableLayers && noPrintLayers.has(e.layer.toUpperCase())) continue;
    if (!allowMarking && isCamMarkingEntity(e)) continue;
    if (isNestStock(doc, e)) continue;
    // Drawing notes are never cut, even on explicitly selected layers.
    if (isDrawingNoteLayer(e.layer)) continue;

    // A closed contour enclosed by an unclosed / branched / duplicate contour must never be cut as an outer profile
    if (analysis.blockedContourIds.has(e.id) && options.depthById?.get(e.id) === undefined) {
      skippedCount++;
      continue;
    }

    if (drillCycle !== 'none' && e.type === 'point') {
      drillHoles.push(scalePt(e.position));
      continue;
    }
    // Drill only a drawn HOLE (odd depth: inside a part) that IS the bit size: a kerf toolpath circle, a bigger /
    // smaller hole, or a free-standing round PART of that size is milled (drilling it would ruin the part).
    if (
      drillCycle !== 'none' &&
      e.type === 'circle' &&
      !e.camKerf &&
      toolDia !== undefined &&
      isDrillableDiameter(e.radius * 2 * docToOut, toolDia) &&
      ((options.depthById?.get(e.id) ?? analysis.contourById.get(e.id)?.depth ?? 0) % 2 === 1)
    ) {
      drillHoles.push(scalePt(e.center));
      continue;
    }

    // Chained loose-piece contour: emit ONCE as a closed path (preserving true arcs, holding tabs, and outer/hole depth)
    const chainedContour = analysis.contourByEntityId.get(e.id);
    if (
      chainedContour &&
      chainedContour.chained &&
      (!idSet || chainedContour.sourceEntityIds.every((sid) => idSet.has(sid)))
    ) {
      if (!emittedContours.has(chainedContour.id)) {
        emittedContours.add(chainedContour.id);
        const sp = chainedContour.ring.map(scalePt);
        const segs = buildEntitySegs(chainedContour.entity, true, sp);
        if (segs.length > 0) {
          paths.push({
            id: chainedContour.id,
            pts: sp,
            segs,
            closed: true,
            area: Math.abs(polygonArea(sp)),
            isOuter: chainedContour.depth % 2 === 0,
            depth: chainedContour.depth,
          });
        }
      }
      continue;
    }

    const closedPts = camClosedRing(e, doc);
    const open = (pts: Point2D[], segs: GcodeSeg[]) => ({
      id: e.id,
      pts,
      segs,
      closed: false,
      area: 0,
      isOuter: false,
      depth: Number.POSITIVE_INFINITY,
    });
    if (closedPts) {
      const sp = closedPts.map(scalePt);
      const segs = buildEntitySegs(e, true, sp);
      if (segs.length > 0) {
        paths.push({ id: e.id, pts: sp, segs, closed: true, area: Math.abs(polygonArea(sp)), isOuter: true, depth: 0 });
      }
    } else if (e.type === 'line') {
      const sp = [scalePt(e.p1), scalePt(e.p2)];
      paths.push(open(sp, ptsToLineSegs(sp, false)));
    } else if (e.type === 'arc') {
      const sp = sampleArc(e, chordForSagitta(e.radius, chordTol), 8).map(scalePt);
      paths.push(open(sp, buildEntitySegs(e, false, sp)));
    } else if (e.type === 'ellipse') {
      const sp = sampleCamEllipse(e, chordTol).map(scalePt);
      paths.push(open(sp, ptsToLineSegs(sp, false)));
    } else if (e.type === 'spline' && e.points.length >= 2) {
      const sp = sampleCamSpline(e, chordTol).map(scalePt);
      paths.push(open(sp, ptsToLineSegs(sp, false)));
    } else if (e.type === 'polyline' && e.vertices.length >= 2) {
      const sp = samplePolylineFine(e.vertices, false, chordTol).map(scalePt);
      paths.push(open(sp, buildEntitySegs(e, false, sp)));
    } else {
      skippedCount++;
    }
  }

  // Also emit chained contours passed explicitly by their contour ID (`chain:...`, e.g. from CNC / CAM Studio)
  if (entityIds) {
    for (const id of entityIds) {
      if (emittedContours.has(id)) continue;
      const ch = analysis.contourById.get(id);
      if (!ch || !ch.chained) continue;
      emittedContours.add(ch.id);
      const sp = ch.ring.map(scalePt);
      const segs = buildEntitySegs(ch.entity, true, sp);
      if (segs.length > 0) {
        paths.push({
          id: ch.id,
          pts: sp,
          segs,
          closed: true,
          area: Math.abs(polygonArea(sp)),
          isOuter: ch.depth % 2 === 0,
          depth: ch.depth,
        });
      }
    }
  }

  if (paths.length === 0 && drillHoles.length === 0) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: 0,
      skippedCount,
      error: 'No cuttable paths found in selection/drawing.',
    };
  }

  // Classify closed contours by nesting containment depth:
  // - even depth (0, 2, ...) = outer profile (tabs & outside lead-in)
  // - odd depth (1, 3, ...)  = interior cutout hole (inside lead-in, opt-in bridges)
  // Cutting strictly deepest-first guarantees parts nested inside a hole are cut BEFORE the enclosing hole detaches them!
  const closedPaths = paths.filter((p) => p.closed);
  for (let i = 0; i < closedPaths.length; i++) {
    const known = options.depthById?.get(closedPaths[i].id) ?? analysis.contourById.get(closedPaths[i].id)?.depth;
    if (known !== undefined) {
      closedPaths[i].depth = known;
      closedPaths[i].isOuter = known % 2 === 0;
      continue;
    }
    let depth = 0;
    for (let j = 0; j < closedPaths.length; j++) {
      if (i === j || closedPaths[j].area <= closedPaths[i].area + 1e-6) continue;
      if (ringStrictlyInside(closedPaths[i].pts, closedPaths[j].pts)) depth++;
    }
    closedPaths[i].depth = depth;
    closedPaths[i].isOuter = depth % 2 === 0;
  }

  // Cut open scribe/engraving paths & deepest nested contours FIRST, working outward to outer profiles LAST
  paths.sort((a, b) => b.depth - a.depth || a.area - b.area);

  // Normalize closed loop winding so identical contours ALWAYS cut in one fixed direction regardless of how they were drawn:
  // - Climb milling (default when cutterComp is 'none', and required for G41 — tool LEFT of motion, M3 CW spindle):
  //   Outer profile -> CW (material on right, waste on left/outside), Inner cutout -> CCW (material on right, waste on left/inside)
  // - Conventional milling (required for G42 — tool RIGHT of motion):
  //   Outer profile -> CCW (waste on right/outside), Inner cutout -> CW (waste on right/inside)
  for (const p of paths) {
    if (!p.closed || p.pts.length < 3) continue;
    p.segs = mergeCollinearSegs(p.segs, true);
    const isCCW = signedPolygonArea(p.pts) >= 0;
    const wantCCW = effectiveCutterComp === 'G42' ? p.isOuter : !p.isOuter;
    if (isCCW !== wantCCW) {
      p.pts = [p.pts[0], ...p.pts.slice(1).reverse()];
      p.segs = reverseGcodeSegs(p.segs);
    }
    if (effectiveCutterComp === 'none') {
      // Keep `pts` aligned with `segs[0].from` so lead-in and closure start at the exact same vertex
      if (p.segs.length > 0 && dist(p.pts[0], p.segs[0].from) > 1e-6) {
        p.pts = sampleGcodeSegsPoints(p.segs, true, outChordTol);
      }
      continue;
    }
    // Start in the middle of the longest straight edge (or longest segment if all curved): a straight (180°) waste
    // side there, so the perpendicular comp lead-in never lies along a neighbouring edge (rectangular holes) and the
    // G41 entry / G40 exit never cut into the corner next to the start (a vertex start would gouge an inside corner).
    let best = -1;
    let bestLen = 0;
    for (let k = 0; k < p.segs.length; k++) {
      if (p.segs[k].kind !== 'line') continue;
      const l = gcodeSegLen(p.segs[k]);
      if (l > bestLen) {
        bestLen = l;
        best = k;
      }
    }
    if (best < 0) {
      for (let k = 0; k < p.segs.length; k++) {
        const l = gcodeSegLen(p.segs[k]);
        if (l > bestLen) {
          bestLen = l;
          best = k;
        }
      }
    }
    if (best >= 0 && bestLen > 1e-6) {
      const seg = p.segs[best];
      const firstHalf = gcodeSegSubSlice(seg, 0, 0.5, seg.isTab);
      const secondHalf = gcodeSegSubSlice(seg, 0.5, 1, seg.isTab);
      p.segs = [secondHalf, ...p.segs.slice(best + 1), ...p.segs.slice(0, best), firstHalf];
      p.pts = sampleGcodeSegsPoints(p.segs, true, outChordTol);
    }
  }

  // With G41/G42 the cutter runs outside the drawn line: outlines NOT in this job (outside the selection) are
  // still on the sheet, so plunge points and neighbour clearance are checked against them too.
  const compSheet: Array<{ pts: Point2D[]; isOuter: boolean; area: number }> = [];
  if (effectiveCutterComp !== 'none' && toolDia && idSet) {
    const inJob = new Set(paths.map((p) => p.id));
    const kerfSources = new Set(doc.entities.filter((e) => inJob.has(e.id) && e.camKerf).map((e) => e.camKerf!.sourceId));
    for (const c of analysis.contours) {
      if (inJob.has(c.id) || kerfSources.has(c.id)) continue;
      const sp = c.ring.map(scalePt);
      compSheet.push({ pts: sp, isOuter: c.depth % 2 === 0, area: Math.abs(polygonArea(sp)) });
    }
  }

  // Nearest-neighbor sort on drill holes to minimize rapid travel
  if (drillHoles.length > 2) {
    const remaining = drillHoles.slice();
    const sorted: Point2D[] = [];
    let cur = pt(0, 0);
    while (remaining.length > 0) {
      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d = dist(cur, remaining[i]);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      const next = remaining.splice(bestIdx, 1)[0];
      sorted.push(next);
      cur = next;
    }
    drillHoles.splice(0, drillHoles.length, ...sorted);
  }

  // Euclidean integer-thousandths distribution: EVERY emitted Z increment <= maxStepMils / 1000 <= rawStepDown!
  const passes: number[] = [];
  const baseStepMils = Math.floor(cutDepthMils / requiredPasses);
  const remMils = cutDepthMils % requiredPasses;
  let accumMils = 0;
  for (let p = 0; p < requiredPasses; p++) {
    const incMils = baseStepMils + (p < remMils ? 1 : 0);
    if (incMils > maxStepMils) {
      return {
        gcode: '',
        pathCount: 0,
        passCount: requiredPasses,
        skippedCount,
        error: `Cannot satisfy stepDown (${rawStepDown}) at 0.001 ${outUnits} precision.`,
      };
    }
    accumMils += incMils;
    passes.push(accumMils / 1000);
  }
  const finalPassZMils = -Math.round(passes[passes.length - 1] * 1000);
  // The portion cut into the spoilboard is not material that can hold a bridge.
  const stockDepth = options.stockThickness ?? cutDepthMils / 1000;
  const tabZMils = -Math.max(0, Math.round((stockDepth - tabHeight) * 1000));
  const countFor = (p: typeof paths[number]) => !p.closed ? 0 : p.isOuter ? outerCount : options.innerTabs?.has(p.id) ? 2 : 0;
  const hasTabs = paths.some(p => countFor(p) > 0);
  if ((strictTabs || options.stockThickness !== undefined) && hasTabs && (!(stockDepth > 0) || tabHeight >= stockDepth ||
      (options.tabHeight !== undefined && tabHeight !== options.tabHeight) ||
      (options.tabWidth !== undefined && tabWidth !== options.tabWidth) || -tabZMils >= stockDepth * 1000)) {
    return { gcode: '', pathCount: 0, passCount: 0, skippedCount, invalidTabs: true, error: 'Check tab width and height against stock and cut depth.' };
  }
  if (
    hasTabs &&
    (!Number.isFinite(tabHeight) || !(tabHeight > 0) || !Number.isFinite(tabZMils) ||
      // A shallow cut may stop above the bridge altogether. Never plunge farther just to mark a tab.
      (tabZMils <= finalPassZMils && stockDepth <= -finalPassZMils / 1000))
  ) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: 0,
      skippedCount,
      error: `Requested holding tabs produce zero emitted Z lift at 0.001 ${outUnits} precision (final Z=${(finalPassZMils / 1000).toFixed(3)}, tab Z=${Number.isFinite(tabZMils) ? (tabZMils / 1000).toFixed(3) : 'NaN'}). Increase cutDepth/tabHeight or set Holding Tabs to 0.`,
    };
  }

  const xyDec = outUnits === 'in' ? 4 : 3;
  const ijDec = outUnits === 'in' ? 5 : 4;
  const fmt = (n: number) => {
    const s = Number(n.toFixed(3)).toString();
    if (caps.requireDecimal && !s.includes('.')) return `${s}.`;
    return s;
  };
  const fmtXY = (n: number) => {
    const s = Number(n.toFixed(xyDec)).toString();
    if (caps.requireDecimal && !s.includes('.')) return `${s}.`;
    return s;
  };
  const qPt = (p: Point2D): Point2D => pt(Number(p.x.toFixed(xyDec)), Number(p.y.toFixed(xyDec)));
  const fmtIJ = (n: number) => {
    const s = Number(n.toFixed(ijDec)).toString();
    if (caps.requireDecimal && !s.includes('.')) return `${s}.`;
    return s;
  };
  const qAllPaths = paths.map((p) => ({ ref: p, pts: p.pts.map(qPt) }));
  const comment = (txt: string) => (caps.parenComments ? `(${txt.replace(/[()]/g, '')})` : `; ${txt}`);
  const withComment = (code: string, txt: string) =>
    caps.parenComments ? `${code} (${txt.replace(/[()]/g, '')})` : `${code} ; ${txt}`;
  const lines: string[] = [];
  if (postProcessor === 'fanuc') {
    lines.push('%');
    lines.push(`O${String(Math.max(1, Math.min(9999, Math.floor(options.programNumber ?? 1001)))).padStart(4, '0')}`);
  } else if (postProcessor === 'linuxcnc') {
    lines.push('%');
  }
  lines.push(
    comment(
      `Desk2D 2D CAM G-Code [${postProcessor.toUpperCase()}] (${paths.length} paths, ${drillHoles.length} drill(s), ${passes.length} pass(es), skipped=${skippedCount + leftOutCount})`,
    ),
  );
  if (strictTabs) lines.push(comment('XY zero: ' + workZeroNames[zero?.name ?? 'drawing']));
  const sanitizeHeaderText = (txt: string): string =>
    txt
      .replace(/"/g, 'in')
      .replace(/[();%]/g, '')
      .replace(/[^\x20-\x7E]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const fmtHeaderNum = (n: number): string => String(Number(n.toFixed(outUnits === 'in' ? 4 : 3)));
  const cleanToolName = options.toolName ? sanitizeHeaderText(options.toolName) : '';
  const toolLabel = cleanToolName ? `T${toolNumber} ${cleanToolName}` : `T${toolNumber}`;
  const diaLabel = toolDia !== undefined ? `${fmtHeaderNum(toolDia)} ${outUnits}` : 'not specified';
  lines.push(
    comment(
      `Tool: ${toolLabel}, diameter ${diaLabel}, depth ${fmtHeaderNum(cutDepth)} ${outUnits}, passes ${passes.length}, units ${outUnits}`,
    ),
  );
  lines.push(
    comment('Z0: top surface of material, Z+ above material, Z- cuts down into material'),
  );
  if (leftOutCount > 0) {
    lines.push(comment(`NOT CUT: ${leftOutCount} outline(s) narrower than the tool were left out (${options.leftOut!.sizes}); cut them in a separate file with a narrower tool`));
  }
  if (requestedCutterComp !== 'none' && !caps.supportsCutterComp) {
    lines.push(
      comment(`WARNING: ${postProcessor.toUpperCase()} does not support ${requestedCutterComp} cutter compensation; omitted for controller safety`),
    );
  }
  if (drillCycle !== 'none' && drillHoles.length > 0 && !caps.supportsCannedDrill) {
    lines.push(
      comment(`NOTE: ${postProcessor.toUpperCase()} does not support canned ${drillCycle}; expanded to portable G0/G1 moves`),
    );
  }
  if (postProcessor === 'fanuc' || postProcessor === 'linuxcnc' || postProcessor === 'mach3') {
    lines.push('G17 G40 G80 G94');
    if (options.arcs !== false && postProcessor !== 'fanuc') lines.push(withComment('G91.1', 'Arc centre I/J relative to the arc start'));
  } else if (postProcessor === 'marlin') {
    lines.push(withComment('G17', 'XY plane'));
  } else {
    lines.push(withComment('G17 G94', 'XY plane, units/min feed'));
  }
  lines.push(outUnits === 'in' ? withComment('G20', 'Inches') : withComment('G21', 'Millimeters'));
  lines.push(withComment('G90', 'Absolute positioning'));
  if (postProcessor === 'fanuc' || postProcessor === 'linuxcnc' || postProcessor === 'mach3') {
    lines.push(`T${toolNumber} M6`);
    lines.push(`G43 H${toolNumber}`);
  }
  lines.push(`G0 Z${fmt(safeZ)}`);
  lines.push(`M3 S${Math.round(rpm)}`);
  const spindleDwellSec =
    options.spindleDwellSec !== undefined
      ? Math.max(0, options.spindleDwellSec)
      : 3;
  if (rpm > 0 && spindleDwellSec > 0) {
    const secLabel = fmtHeaderNum(spindleDwellSec);
    // Controller-verified G4 spin-up dwell syntax:
    // - GRBL v1.1: G4 P<seconds>
    // - Marlin:    G4 S<seconds> (P is milliseconds in Marlin)
    // - LinuxCNC:  G4 P<seconds>
    // - Mach3/4:   G4 P<seconds with decimal> (Mach4 requires decimal point for seconds; integer P is ms)
    // - Fanuc:     G4 P<integer ms> (Fanuc alarms PS0007 on decimal point in P; avoids X word ambiguity)
    if (postProcessor === 'marlin') {
      lines.push(withComment(`G4 S${secLabel}`, `Spindle spin-up dwell ${secLabel} s`));
    } else if (postProcessor === 'mach3') {
      const machSec = Number.isInteger(spindleDwellSec) ? `${spindleDwellSec}.0` : secLabel;
      lines.push(withComment(`G4 P${machSec}`, `Spindle spin-up dwell ${secLabel} s`));
    } else if (postProcessor === 'fanuc') {
      lines.push(withComment(`G4 P${Math.max(1, Math.round(spindleDwellSec * 1000))}`, `Spindle spin-up dwell ${secLabel} s`));
    } else {
      lines.push(withComment(`G4 P${secLabel}`, `Spindle spin-up dwell ${secLabel} s`));
    }
  }
  if (options.coolant) lines.push('M8');

  const planned: Array<{
    pIdx: number;
    path: (typeof paths)[number];
    startPt: Point2D;
    leadPt: Point2D;
    hasLeadMove: boolean;
    segs: GcodeSeg[];
  }> = [];

  for (let pIdx = 0; pIdx < paths.length; pIdx++) {
    const path = paths[pIdx];
    const startPt = path.segs.length > 0 ? path.segs[0].from : path.pts[0];
    const qStart = qPt(startPt);
    const qSelf = qAllPaths.find((q) => q.ref === path)?.pts ?? path.pts.map(qPt);
    // Waste-side perpendicular lead-in verified at BOTH exact and quantized output precision against ALL contours in the job!
    let leadPt = startPt;
    let hasLeadMove = false;
    const pathLeadIn = path.closed ? effectiveLeadIn : leadIn;
    if (pathLeadIn > 0 && path.pts.length >= 2) {
      let segDir: Point2D;
      if (path.segs.length > 0 && path.segs[0].kind === 'arc') {
        const s0 = path.segs[0];
        const a0 = Math.atan2(s0.from.y - s0.center.y, s0.from.x - s0.center.x);
        const dir = s0.cw ? -1 : 1;
        segDir = pt(-dir * Math.sin(a0), dir * Math.cos(a0));
      } else if (path.segs.length > 0) {
        segDir = sub(path.segs[0].to, path.segs[0].from);
      } else {
        segDir = sub(path.pts[1], startPt);
      }
      const sl = len(segDir);
      if (sl > 1e-6) {
        const leftN = scale(perp(segDir), 1 / sl);
        const isCCW = path.closed ? signedPolygonArea(path.pts) >= 0 : true;
        const outwardN = isCCW ? scale(leftN, -1) : leftN;
        const wasteN = path.isOuter ? outwardN : scale(outwardN, -1);
        let effLead = pathLeadIn;
        const pathMinCompLead = path.closed ? minCompLead : 0;
        for (let attempt = 0; attempt < 8; attempt++) {
          if (pathMinCompLead > 0 && effLead < pathMinCompLead) break;
          const cand = add(startPt, scale(wasteN, effLead));
          const midPt = pt((cand.x + startPt.x) * 0.5, (cand.y + startPt.y) * 0.5);
          const qCand = qPt(cand);
          const qMid = pt((qCand.x + qStart.x) * 0.5, (qCand.y + qStart.y) * 0.5);
          let safe = dist(qCand, qStart) > 1e-6;
          // 1. Check own contour waste-side & non-crossing across ALL edges (including edges incident to startPt!)
          if (safe) {
            const checkSelfEdges = (c: Point2D, s: Point2D, m: Point2D, ring: readonly Point2D[], isClosed: boolean) => {
              if (isClosed) {
                const candInWaste = path.isOuter
                  ? !pointInPolygon(c, ring) && !pointInPolygon(m, ring)
                  : pointInPolygon(c, ring) && pointInPolygon(m, ring);
                if (!candInWaste) return false;
              }
              const pn = ring.length;
              const edgeCount = isClosed ? pn : pn - 1;
              for (let ei = 0; ei < edgeCount; ei++) {
                const a = ring[ei];
                const b = ring[(ei + 1) % pn];
                const aAtStart = dist(a, s) <= 1e-6;
                const bAtStart = dist(b, s) <= 1e-6;
                if (!aAtStart && !bAtStart) {
                  if (segmentsIntersectInclusive(c, s, a, b)) return false;
                } else {
                  // Incident edge touching `s`: allow contact ONLY at `s`; reject any overlap along the edge!
                  const otherEnd = aAtStart ? b : a;
                  if (dist(otherEnd, s) > 1e-6) {
                    if (
                      distPointToSegment(c, s, otherEnd) <= 1e-6 ||
                      distPointToSegment(m, s, otherEnd) <= 1e-6 ||
                      distPointToSegment(otherEnd, c, s) <= 1e-6
                    ) {
                      return false;
                    }
                  }
                }
              }
              return true;
            };
            const qPathPts = qSelf ?? path.pts.map(qPt);
            if (!checkSelfEdges(cand, startPt, midPt, path.pts, path.closed) || !checkSelfEdges(qCand, qStart, qMid, qPathPts, path.closed)) {
              safe = false;
            }
          }
          // 2. Verify lead-in does NOT cross, touch, or enter ANY OTHER toolpath (closed OR open, exact + quantized)!
          if (safe) {
            for (const qOther of qAllPaths) {
              const other = qOther.ref;
              if (other === path) continue;
              const checkOther = (c: Point2D, s: Point2D, m: Point2D, ring: readonly Point2D[]) => {
                const on = ring.length;
                const edgeCount = other.closed ? on : on - 1;
                for (let ei = 0; ei < edgeCount; ei++) {
                  if (segmentsIntersectInclusive(c, s, ring[ei], ring[(ei + 1) % on])) {
                    return false;
                  }
                }
                if (other.closed && path.isOuter && other.isOuter && (pointInPolygon(c, ring) || pointInPolygon(m, ring))) {
                  return false;
                }
                return true;
              };
              if (!checkOther(cand, startPt, midPt, other.pts) || !checkOther(qCand, qStart, qMid, qOther.pts)) {
                safe = false;
                break;
              }
            }
          }
          // 3. Cutter compensation: the bit plunges at the lead point with comp OFF (and returns there on G40), so the
          //    whole cutter (radius = bit / 2) must clear this outline and every other one there — no plunge gouge.
          if (safe && pathMinCompLead > 0 && toolDia) {
            const clr = toolDia / 2 - 1e-4;
            const tooClose = (ring: readonly Point2D[], closed: boolean) => {
              const k = closed ? ring.length : ring.length - 1;
              for (let ei = 0; ei < k; ei++) if (distPointToSegment(cand, ring[ei], ring[(ei + 1) % ring.length]) < clr) return true;
              return false;
            };
            if (
              tooClose(path.pts, path.closed) ||
              qAllPaths.some((qo) => qo.ref !== path && tooClose(qo.ref.pts, qo.ref.closed)) ||
              compSheet.some((o) => tooClose(o.pts, true))
            )
              safe = false;
          }
          if (safe) {
            leadPt = cand;
            hasLeadMove = true;
            break;
          }
          effLead *= 0.5;
        }
      }
    }

    const tabCount = countFor(path);
    const buildRoundedSafeTabSegs = (): { segs: GcodeSeg[]; ok: boolean; error?: string } => {
      let perim = 0;
      for (const s of path.segs) perim += gcodeSegLen(s);
      if (perim < 1e-3) {
        return {
          segs: [],
          ok: false,
          error: `Cannot place ${tabCount} holding tab(s) on outer profile #${pIdx + 1}: perimeter (${fmt(perim)} ${outUnits}) is too small at 0.001 ${outUnits} precision. Set Holding Tabs to 0 or enlarge geometry.`,
        };
      }
      // The cutter eats half its diameter into each end of a raised span: the span is the bridge left standing
      // (tabWidth) PLUS the bit diameter, otherwise the full-depth cuts on both sides meet and the part drops loose.
      const bitDia = toolDia ?? 0;
      // (with an unknown bit the old span-only rule applies)
      const minBridge = bitDia > 0 ? (outUnits === 'in' ? 0.04 : 1) : 0;
      const minTabSpan = outUnits === 'in' ? 0.003 : 0.05;
      let effW = Math.min(tabWidth + bitDia, (perim / tabCount) * 0.5);
      if (bitDia > 0 && effW - bitDia < minBridge) {
        return {
          segs: [],
          ok: false,
          error: `Outer profile #${pIdx + 1} is too small for ${tabCount} holding tab(s) with a Ø${fmt(bitDia)} ${outUnits} bit (each tab needs the bit diameter + at least ${minBridge} ${outUnits} of bridge). Reduce Holding Tabs or set Holding Tabs to 0.`,
        };
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        if (effW < minTabSpan) break;
        if (strictTabs && effW < tabWidth + bitDia) break;
        const candSegs = subdivideSegsWithTabs(path.segs, tabCount, effW, strictTabs ? Math.max(minSegOut, bitDia / 2) : undefined);
        if (!candSegs.length) break;
        // Verify ACTUAL emitted quantized XY travel AND count distinct raised tab spans separated by cumulative
        // non-zero full-depth XY runs.
        let prevQ = qPt(startPt);
        let qTab = 0;
        let qFull = 0;
        let distinctNonZeroTabs = 0;
        let inTab = false;
        let curTabSpanLen = 0;
        let inFullAfterTab = false;
        let curFullGapLen = 0;
        let sawFullBeforeFirstTab = false;
        let firstTabStartsAtZero = false;
        let hasZeroLengthFullBetweenTabs = false;
        for (const sg of candSegs) {
          const nextQ = qPt(sg.to);
          const segD = sg.kind === 'arc' && dist(prevQ, nextQ) > 1e-9 ? sg.radius * sg.sweep : dist(prevQ, nextQ);
          if (sg.isTab) {
            qTab += segD;
            if (inFullAfterTab) {
              if (curFullGapLen <= 1e-6) hasZeroLengthFullBetweenTabs = true;
              inFullAfterTab = false;
            }
            if (!inTab) {
              inTab = true;
              curTabSpanLen = segD;
              if (distinctNonZeroTabs === 0 && !sawFullBeforeFirstTab) {
                firstTabStartsAtZero = true;
              }
            } else {
              curTabSpanLen += segD;
            }
          } else {
            qFull += segD;
            if (inTab) {
              if (curTabSpanLen > 1e-6) distinctNonZeroTabs++;
              inTab = false;
              curTabSpanLen = 0;
              inFullAfterTab = true;
              curFullGapLen = segD;
            } else if (inFullAfterTab) {
              curFullGapLen += segD;
            } else if (segD > 1e-6 && distinctNonZeroTabs === 0) {
              sawFullBeforeFirstTab = true;
            }
          }
          prevQ = nextQ;
        }
        if (inTab && curTabSpanLen > 1e-6 && !firstTabStartsAtZero) {
          distinctNonZeroTabs++;
        }
        if (inFullAfterTab && curFullGapLen <= 1e-6 && firstTabStartsAtZero) {
          hasZeroLengthFullBetweenTabs = true;
        }

        if (
          !hasZeroLengthFullBetweenTabs &&
          effW - bitDia >= minBridge &&
          qTab > 1e-6 &&
          distinctNonZeroTabs >= tabCount &&
          qTab <= qFull + 1e-9
        ) {
          return { segs: candSegs, ok: true };
        }
        if (qTab > qFull + 1e-9) {
          const excess = qTab - qFull;
          effW = Math.min(effW * 0.85, effW - excess / Math.max(1, tabCount) - (outUnits === 'in' ? 0.0002 : 0.002));
        } else {
          break;
        }
      }
      return {
        segs: [],
        ok: false,
        error: `Cannot place ${tabCount} holding tab(s) on outer profile #${pIdx + 1} (perimeter ${fmt(perim)} ${outUnits} cannot hold ${tabCount} distinct tabs separated by full-depth cuts at 0.001 ${outUnits} precision without exceeding 50% tab coverage). Reduce Holding Tabs or set Holding Tabs to 0.`,
      };
    };

    let segs: GcodeSeg[];
    if (tabCount > 0) {
      const tabRes = buildRoundedSafeTabSegs();
      if (!tabRes.ok) {
        return {
          gcode: '',
          pathCount: 0,
          passCount: 0,
          skippedCount,
          invalidTabs: true,
          error: tabRes.error,
        };
      }
      segs = tabRes.segs;
    } else {
      segs = path.segs.map((s) => ({ ...s, isTab: false }));
    }

    planned.push({ pIdx, path, startPt, leadPt, hasLeadMove, segs });
  }

  // Requested radius compensation that cannot be applied to a closed profile would cut it ON the line (wrong size):
  // refuse instead of silently falling back.
  if (effectiveCutterComp !== 'none') {
    const bad = planned.find((pl) => pl.path.closed && !(pl.hasLeadMove && toolDia && toolDia > 0));
    if (bad) {
      return {
        gcode: '',
        pathCount: 0,
        passCount: 0,
        skippedCount,
        error: `${effectiveCutterComp} radius compensation cannot be applied to profile #${bad.pIdx + 1} (${
          !(toolDia && toolDia > 0) ? 'the tool diameter is unknown' : 'no room for a lead-in longer than the tool diameter whose plunge point clears every outline by the tool radius (a small hole or a neighbouring outline is too close)'
        }); it would be cut on the line and come out the wrong size. Set Radius compensation to None and use step 3 kerf toolpaths instead.`,
      };
    }
    // The controller runs the bit centre half a bit outside every outline (on its waste side): two outlines that
    // share the same waste area (parts side by side, an island and its hole) closer than the bit diameter would be
    // cut into by each other's cutter. Same rule as the kerf toolpath interference check.
    if (toolDia && toolDia > 0) {
      type Ring = { pts: Point2D[]; isOuter: boolean; area: number; job: number };
      // Job profiles + every other part / hole on the sheet (a neighbour outside the selection is still cut into)
      const closed: Ring[] = [
        ...planned.filter((pl) => pl.path.closed).map((pl) => ({ pts: pl.path.pts, isOuter: pl.path.isOuter, area: pl.path.area, job: paths.indexOf(pl.path) + 1 })),
        ...compSheet.map((s) => ({ ...s, job: 0 })),
      ];
      const parentOf = new Map<Ring, Ring | null>();
      for (const c of closed) {
        let best: Ring | null = null;
        for (const o of closed) {
          if (o === c || o.area <= c.area + 1e-9) continue;
          if ((!best || o.area < best.area) && ringStrictlyInside(c.pts, o.pts)) best = o;
        }
        parentOf.set(c, best);
      }
      const wasteOf = (c: Ring) => (c.isOuter ? parentOf.get(c) ?? null : c);
      const reach = toolDia * (1 - 1e-3);
      const boxes = closed.map((c) => bboxFromPoints(c.pts));
      for (let a = 0; a < closed.length; a++) {
        for (let b = a + 1; b < closed.length; b++) {
          if (!closed[a].job && !closed[b].job) continue;
          if (wasteOf(closed[a]) !== wasteOf(closed[b])) continue;
          const A = boxes[a], B = boxes[b];
          if (A.maxX + reach < B.minX || B.maxX + reach < A.minX || A.maxY + reach < B.minY || B.maxY + reach < A.minY) continue;
          if (ringsCloserThan(closed[a].pts, closed[b].pts, reach)) {
            const who = closed[b].job ? `profiles #${closed[a].job} and #${closed[b].job} are` : `profile #${closed[a].job} and an outline outside the selection are`;
            return {
              gcode: '',
              pathCount: 0,
              passCount: 0,
              skippedCount,
              error: `${effectiveCutterComp}: ${who} closer than the Ø${fmt(toolDia)} ${outUnits} bit, so the compensated cutter would cut into the neighbouring part. Move them apart (at least the bit diameter), or use step 3 kerf toolpaths (the Studio shows the clash).`,
            };
          }
        }
      }
    }
  }

  // Cross-path holding-tab integrity check: refuse export if another toolpath's full-depth cut (closed OR open path)
  // runs so close to a raised holding tab that its cutter eats the bridge — with a known bit: centre lines closer
  // than the bit diameter over the bridge part of the span (the ends of the span are cut by the ramps anyway);
  // without one: coincident / duplicate contours cutting away each other's tabs.
  if (hasTabs && (planned.length > 1 || (drillCycle !== 'none' && drillHoles.length > 0))) {
    const reach = toolDia ? toolDia * (1 - 1e-3) : 1e-4;
    const trim = toolDia ? toolDia / 2 : 0;
    const pathBoxes = planned.map((pl) => bboxFromPoints(pl.path.pts));
    const pathSegs = planned.map((pl) => {
      const tabRuns: Point2D[][] = [];
      const fullSegs: Array<[Point2D, Point2D]> = [];
      let prev = qPt(pl.startPt);
      let run: Point2D[] | null = null;
      for (const sg of pl.segs) {
        let subPts: Point2D[];
        if (sg.kind === 'line') {
          subPts = [qPt(sg.to)];
        } else {
          const arcSteps = Math.max(2, Math.ceil(sg.sweep / (Math.PI / 18)));
          subPts = Array.from({ length: arcSteps }, (_, k) =>
            qPt(k + 1 === arcSteps ? sg.to : gcodeSegPointAt(sg, (k + 1) / arcSteps)),
          );
        }
        for (const next of subPts) {
          if (dist(prev, next) > 1e-6) {
            if (sg.isTab) {
              if (!run) {
                run = [prev];
                tabRuns.push(run);
              }
              run.push(next);
            } else {
              run = null;
              fullSegs.push([prev, next]);
            }
          }
          prev = next;
        }
      }
      // The bridge: each raised run without the first / last half bit
      const tabSegs: Array<[Point2D, Point2D]> = [];
      for (const r of tabRuns) {
        let total = 0;
        for (let k = 1; k < r.length; k++) total += dist(r[k - 1], r[k]);
        const from = Math.min(trim, total / 2 - 1e-6);
        const to = total - from;
        let acc = 0;
        for (let k = 1; k < r.length; k++) {
          const l = dist(r[k - 1], r[k]);
          const s0 = Math.max(from, acc);
          const s1 = Math.min(to, acc + l);
          if (s1 > s0 && l > 0) {
            const at = (s: number) => pt(r[k - 1].x + ((r[k].x - r[k - 1].x) * (s - acc)) / l, r[k - 1].y + ((r[k].y - r[k - 1].y) * (s - acc)) / l);
            tabSegs.push([at(s0), at(s1)]);
          }
          acc += l;
        }
      }
      // With G41/G42 the controller runs the bit centre half a bit to the waste side (G41: left of the motion,
      // G42: right; windings were normalised above) — measure tabs and cuts where the cutter really goes.
      if (effectiveCutterComp !== 'none' && toolDia && pl.path.closed) {
        const side = effectiveCutterComp === 'G41' ? 1 : -1;
        const shift = ([a, b]: [Point2D, Point2D]): [Point2D, Point2D] => {
          const l = dist(a, b);
          if (l < 1e-12) return [a, b];
          const nx = (-(b.y - a.y) / l) * side * (toolDia / 2);
          const ny = ((b.x - a.x) / l) * side * (toolDia / 2);
          return [pt(a.x + nx, a.y + ny), pt(b.x + nx, b.y + ny)];
        };
        return { tabSegs: tabSegs.map(shift), fullSegs: fullSegs.map(shift) };
      }
      return { tabSegs, fullSegs };
    });
    const segDist = (a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D) =>
      segmentsIntersectInclusive(a1, a2, b1, b2)
        ? 0
        : Math.min(distPointToSegment(a1, b1, b2), distPointToSegment(a2, b1, b2), distPointToSegment(b1, a1, a2), distPointToSegment(b2, a1, a2));
    for (let i = 0; i < planned.length; i++) {
      const tabsI = pathSegs[i].tabSegs;
      if (tabsI.length === 0) continue;
      // A full-depth drill plunge (bit-size hole) on or next to a tab bridge cuts it through as well
      if (drillCycle !== 'none') {
        for (const h of drillHoles) {
          if (tabsI.some(([ta, tb]) => distPointToSegment(h, ta, tb) < reach)) {
            return {
              gcode: '',
              pathCount: 0,
              passCount: 0,
              skippedCount,
              error: `Holding tabs on outer profile #${i + 1} would be drilled through by the drill hole at X${fmt(h.x)} Y${fmt(h.y)}. Move the drill point away from the part edge, or set Holding Tabs to 0.`,
            };
          }
        }
      }
      const bi = pathBoxes[i];
      for (let j = 0; j < planned.length; j++) {
        if (i === j) continue;
        const bj = pathBoxes[j];
        const m = reach + 1e-3 + (effectiveCutterComp !== 'none' && toolDia ? toolDia : 0);
        if (bi.maxX + m < bj.minX || bj.maxX + m < bi.minX || bi.maxY + m < bj.minY || bj.maxY + m < bi.minY) {
          continue;
        }
        const fullJ = pathSegs[j].fullSegs;
        for (const [ta, tb] of tabsI) {
          for (const [fa, fb] of fullJ) {
            if (segDist(ta, tb, fa, fb) < reach) {
              return {
                gcode: '',
                pathCount: 0,
                passCount: 0,
                skippedCount,
                error: `Holding tabs on outer profile #${i + 1} would be cut away at full depth by toolpath #${j + 1}${toolDia ? ` (it passes within the Ø${fmt(toolDia)} ${outUnits} bit of the tab)` : ''}. Move that cut or the part apart, remove duplicate contours (OVERKILL / GEOMDOCTOR), or set Holding Tabs to 0.`,
                tabClash: { tabId: planned[i].path.id, cutId: planned[j].path.id },
              };
            }
          }
        }
      }
    }
  }

  // Optional drilling cycle (native G81/G83 on Fanuc/LinuxCNC/Mach3; expanded portable G0/G1 on Grbl/Marlin)
  if (drillHoles.length > 0 && drillCycle !== 'none') {
    // R must stay below the initial Z (safeZ) — inch jobs use inch-sized minimums
    const retractZ = Math.min(safeZ, Math.max(outUnits === 'in' ? 0.02 : 0.5, options.retractZ ?? safeZ * 0.5));
    const peckQ = Math.max(outUnits === 'in' ? 0.004 : 0.1, options.peckDepth ?? rawStepDown);
    const drillZ = -cutDepth;
    lines.push(comment(`Drilling Cycle ${drillCycle} (${drillHoles.length} hole(s))`));
    lines.push(`G0 Z${fmt(safeZ)}`);
    if (caps.supportsCannedDrill) {
      const first = drillHoles[0];
      if (drillCycle === 'G83') {
        lines.push(`G98 G83 X${fmtXY(first.x)} Y${fmtXY(first.y)} Z${fmt(drillZ)} R${fmt(retractZ)} Q${fmt(peckQ)} F${fmt(plunge)}`);
      } else {
        lines.push(`G98 G81 X${fmtXY(first.x)} Y${fmtXY(first.y)} Z${fmt(drillZ)} R${fmt(retractZ)} F${fmt(plunge)}`);
      }
      for (let hi = 1; hi < drillHoles.length; hi++) {
        lines.push(`X${fmtXY(drillHoles[hi].x)} Y${fmtXY(drillHoles[hi].y)}`);
      }
      lines.push('G80');
      lines.push(`G0 Z${fmt(safeZ)}`);
    } else {
      // Mark the first plunge in each expanded cycle so the simulator can count a hole once, even with multiple pecks.
      const drillMarker = comment('Desk2D drill');
      for (const hole of drillHoles) {
        lines.push(`G0 X${fmtXY(hole.x)} Y${fmtXY(hole.y)}`);
        lines.push(`G0 Z${fmt(retractZ)}`);
        if (drillCycle === 'G83') {
          let curDepth = 0;
          while (curDepth < cutDepth - 1e-6) {
            const marker = curDepth === 0 ? ` ${drillMarker}` : '';
            curDepth = Math.min(cutDepth, curDepth + peckQ);
            lines.push(`G1 Z${fmt(-curDepth)} F${fmt(plunge)}${marker}`);
            lines.push(`G0 Z${fmt(retractZ)}`);
          }
        } else {
          lines.push(`G1 Z${fmt(drillZ)} F${fmt(plunge)} ${drillMarker}`);
          lines.push(`G0 Z${fmt(retractZ)}`);
        }
        lines.push(`G0 Z${fmt(safeZ)}`);
      }
    }
  }

  const arcTol = outUnits === 'in' ? 0.0004 : 0.01;
  const minArcChord = outUnits === 'in' ? 0.0002 : 0.005;
  const minArcRadius = outUnits === 'in' ? 0.0001 : 0.0025;
  const maxArcRadiusDiff = outUnits === 'in' ? 0.00005 : 0.001;
  /**
   * G2/G3 with I/J measured from the ROUNDED start and the centre moved onto the bisector of the rounded end points,
   * so start and end radius are identical for the controller (GRBL error 33 safe). Returns null — caller writes G1 —
   * when rounding collapses the move, the radius vanishes, or the rounded arc would sweep the other way.
   */
  const formatArcMove = (
    from: Point2D,
    to: Point2D,
    arc: { center: Point2D; cw: boolean; sweep?: number },
  ): string | null => {
    const qa = qPt(from);
    const qb = qPt(to);
    const chord = sub(qb, qa);
    const cl = len(chord);
    if (cl < minArcChord) return null;
    const mid = pt((qa.x + qb.x) / 2, (qa.y + qb.y) / 2);
    const nrm = scale(perp(chord), 1 / cl);
    const toC = sub(arc.center, mid);
    const c = add(mid, scale(nrm, toC.x * nrm.x + toC.y * nrm.y));
    const i = Number((c.x - qa.x).toFixed(ijDec));
    const j = Number((c.y - qa.y).toFixed(ijDec));
    const rStart = Math.hypot(i, j);
    const rEnd = Math.hypot(qb.x - (qa.x + i), qb.y - (qa.y + j));
    if (!(rStart >= minArcRadius) || rStart < cl / 2 - maxArcRadiusDiff || Math.abs(rStart - rEnd) > maxArcRadiusDiff) {
      return null;
    }
    const sweepOf = (center: Point2D, a: Point2D, b: Point2D, cw: boolean) => {
      let d = Math.atan2(b.y - center.y, b.x - center.x) - Math.atan2(a.y - center.y, a.x - center.x);
      if (cw) d = -d;
      while (d <= 0) d += 2 * Math.PI;
      return d;
    };
    const want = arc.sweep ?? sweepOf(arc.center, from, to, arc.cw);
    const got = sweepOf(pt(qa.x + i, qa.y + j), qa, qb, arc.cw);
    // Reject sweep flips (e.g. minor arc flipping to ~2π) while allowing sub-micron quantization on tiny arcs (R=0.0075 mm)
    if (Math.abs(want - got) > 0.35 || (Math.abs(want - got) > 0.05 && rStart * Math.abs(want - got) > maxDevOut)) {
      return null;
    }
    return `${arc.cw ? 'G2' : 'G3'} X${fmtXY(qb.x)} Y${fmtXY(qb.y)} I${fmtIJ(i)} J${fmtIJ(j)} F${fmt(feed)}`;
  };
  for (const { pIdx, path, startPt, leadPt, hasLeadMove, segs } of planned) {
    // Prepare emission segments:
    // - Native arc segments stay true G2/G3 arcs (when arcs !== false), or linearize cleanly with chords >= minSegOut.
    // - Straight runs (e.g. ellipses, splines, faceted polylines) still run through fitArcMoves when arcs !== false.
    // - Micro-segments (< 0.01 mm / inch equivalent) are cleaned within <= 0.0045 mm before emission.
    const preparedSegs: GcodeSeg[] = [];
    if (options.arcs === false) {
      for (const sg of segs) {
        if (sg.kind === 'arc') {
          preparedSegs.push(...linearizeArcSeg(sg, minSegOut, maxDevOut));
        } else {
          preparedSegs.push(sg);
        }
      }
    } else {
      let i = 0;
      while (i < segs.length) {
        if (segs[i].kind === 'arc') {
          preparedSegs.push(segs[i]);
          i++;
          continue;
        }
        const runStart = segs[i].from;
        const runMoves: ToolMove[] = [];
        const runSegs: GcodeSeg[] = [];
        while (i < segs.length && segs[i].kind === 'line') {
          runSegs.push(segs[i]);
          runMoves.push({ p: segs[i].to, isTab: segs[i].isTab });
          i++;
        }
        if (runMoves.length >= 4) {
          const fitted = fitArcMoves(runStart, runMoves, arcTol);
          let cur = runStart;
          for (const fm of fitted) {
            if (fm.arc) {
              const r = dist(cur, fm.arc.center);
              let sw = Math.atan2(fm.p.y - fm.arc.center.y, fm.p.x - fm.arc.center.x) - Math.atan2(cur.y - fm.arc.center.y, cur.x - fm.arc.center.x);
              if (fm.arc.cw) sw = -sw;
              while (sw <= 0) sw += 2 * Math.PI;
              preparedSegs.push({
                kind: 'arc',
                from: cur,
                to: fm.p,
                center: fm.arc.center,
                radius: r,
                cw: fm.arc.cw,
                sweep: sw,
                isTab: fm.isTab,
              });
            } else {
              preparedSegs.push({ kind: 'line', from: cur, to: fm.p, isTab: fm.isTab });
            }
            cur = fm.p;
          }
        } else {
          preparedSegs.push(...runSegs);
        }
      }
    }
    const emitSegs = cleanMicroGcodeSegs(preparedSegs, path.closed, minSegOut, maxDevOut);
    const emitStart = emitSegs.length > 0 ? emitSegs[0].from : startPt;

    lines.push(comment(`Path ${pIdx + 1} (${path.closed ? (path.isOuter ? 'Outer Profile' : 'Inner Cutout') : 'Open'})`));
    const canApplyComp = effectiveCutterComp !== 'none' && path.closed && hasLeadMove && Boolean(toolDia && toolDia > 0);
    if (effectiveCutterComp !== 'none' && !canApplyComp) {
      const reason = !path.closed
        ? 'open path has no closed side orientation'
        : !(toolDia && toolDia > 0)
          ? 'tool diameter is unknown'
          : 'could not place safe lead-in > tool diameter';
      lines.push(comment(`WARNING: ${effectiveCutterComp} skipped for Path ${pIdx + 1} (${reason}) to prevent controller alarm`));
    }
    for (let passIdx = 0; passIdx < passes.length; passIdx++) {
      const zMils = -Math.round(passes[passIdx] * 1000);
      const z = zMils / 1000;
      const effLeadPt = hasLeadMove ? leadPt : emitStart;
      lines.push(`G0 Z${fmt(safeZ)}`);
      lines.push(`G0 X${fmtXY(effLeadPt.x)} Y${fmtXY(effLeadPt.y)}`);
      lines.push(`G1 Z${fmt(z)} F${fmt(plunge)}`);
      if (canApplyComp) {
        lines.push(`${effectiveCutterComp} D${toolNumber} G1 X${fmtXY(emitStart.x)} Y${fmtXY(emitStart.y)} F${fmt(feed)}`);
      } else if (hasLeadMove) {
        lines.push(`G1 X${fmtXY(emitStart.x)} Y${fmtXY(emitStart.y)} F${fmt(feed)}`);
      }

      let curMils = zMils;
      let curQ = qPt(emitStart);
      for (const sg of emitSegs) {
        // Lift to tabZ on EVERY pass that cuts deeper than the tab top, and step down in <= maxStepMils increments when exiting tabs!
        const targetMils = sg.isTab && zMils < tabZMils ? tabZMils : zMils;
        if (targetMils !== curMils) {
          if (targetMils < curMils && curMils - targetMils > maxStepMils) {
            let stepMils = curMils;
            while (stepMils - targetMils > maxStepMils) {
              stepMils -= maxStepMils;
              lines.push(`G1 Z${fmt(stepMils / 1000)} F${fmt(plunge)}`);
            }
          }
          const zMove = `G1 Z${fmt(targetMils / 1000)} F${fmt(plunge)}`;
          lines.push(sg.isTab ? withComment(zMove, 'Holding tab') : zMove);
          curMils = targetMils;
        }
        const nextQ = qPt(sg.to);
        if (sg.kind === 'arc') {
          const arcLine = formatArcMove(curQ, sg.to, { center: sg.center, cw: sg.cw, sweep: sg.sweep });
          if (arcLine) {
            lines.push(arcLine);
            curQ = nextQ;
          } else if (nextQ.x !== curQ.x || nextQ.y !== curQ.y) {
            // Not safely expressible as G2/G3 after rounding: linearize cleanly with chords >= minSegOut (never micro-points)
            for (const ch of linearizeArcSeg(sg, minSegOut, maxDevOut)) {
              const chQ = qPt(ch.to);
              if (chQ.x !== curQ.x || chQ.y !== curQ.y) {
                lines.push(`G1 X${fmtXY(chQ.x)} Y${fmtXY(chQ.y)} F${fmt(feed)}`);
                curQ = chQ;
              }
            }
          }
        } else if (nextQ.x !== curQ.x || nextQ.y !== curQ.y) {
          // (a zero-length move after rounding, e.g. around an exact-fit hole path, is never written)
          lines.push(`G1 X${fmtXY(nextQ.x)} Y${fmtXY(nextQ.y)} F${fmt(feed)}`);
          curQ = nextQ;
        }
      }
      if (canApplyComp) {
        lines.push(`G40 G1 X${fmtXY(effLeadPt.x)} Y${fmtXY(effLeadPt.y)} F${fmt(feed)}`);
      }
    }
    lines.push(`G0 Z${fmt(safeZ)}`);
  }

  if (options.coolant) lines.push('M9');
  lines.push(withComment('M5', 'Spindle stop'), `G0 X${fmt(0)} Y${fmt(0)}`);
  if (postProcessor === 'fanuc' || postProcessor === 'mach3') {
    lines.push('M30');
    if (postProcessor === 'fanuc') lines.push('%');
  } else if (postProcessor === 'linuxcnc') {
    lines.push('M2');
    lines.push('%');
  } else {
    lines.push(withComment('M2', 'End program'));
  }
  return {
    gcode: lines.join('\n') + '\n',
    pathCount: paths.length + drillHoles.length,
    passCount: passes.length,
    skippedCount: skippedCount + leftOutCount,
  };
}

// ============================================================================
// GAP-13: 2D G-Code Toolpath Simulator
// ============================================================================

export interface GcodeSimSegment {
  path?: number;
  tab?: boolean;
  kind: 'rapid' | 'cut' | 'plunge' | 'drill';
  from: Point2D;
  to: Point2D;
  zFrom: number;
  zTo: number;
  feedRate: number;
  lineIndex: number;
}

export interface GcodeSimulationResult {
  segments: GcodeSimSegment[];
  units: 'mm' | 'in';
  totalCutDistance: number;
  totalRapidDistance: number;
  drillCount: number;
  estimatedTimeSec: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

/**
 * GAP-13: Parse standard 2D CNC G-Code (`G0`, `G1`, `G81`, `G83`, `G80`, `G20`/`G21`, `G90`/`G91`, `F`)
 * into ordered 2D simulation segments with accurate travel metrics & cycle-time estimate.
 */
export function simulateGcodeToolpath(gcode: string, rapidRate?: number): GcodeSimulationResult {
  const segments: GcodeSimSegment[] = [];
  let units: 'mm' | 'in' = 'mm';
  let absolute = true;
  let modalMotion: 'G0' | 'G1' | 'G2' | 'G3' | 'G81' | 'G83' = 'G0';
  let retractMode: 'G98' | 'G99' = 'G98';
  let x = 0;
  let y = 0;
  let z = 0;
  let initialZ = 0;
  let feed = 800;
  let drillZ = -3;
  let drillR = 2;
  let drillQ = 1;
  let totalCutDistance = 0;
  let totalRapidDistance = 0;
  let drillCount = 0;
  let estimatedTimeSec = 0;

  const effRapidRate = () => {
    if (rapidRate !== undefined && rapidRate > 0) return rapidRate;
    return units === 'in' ? 120 : 3000;
  };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (px: number, py: number) => {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  };

  let path: number | undefined;
  let tab = false;
  const rawLines = gcode.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const marker = /^(?:;|\()\s*Path (\d+)\b/.exec(rawLines[lineIndex]);
    if (marker) path = Number(marker[1]);
    const stripped = rawLines[lineIndex]
      .replace(/;.*$/, '')
      .replace(/\([^)]*\)/g, '')
      .trim()
      .toUpperCase();
    if (!stripped || stripped === '%') continue;

    const tokens = stripped.match(/[A-Z][+-]?(?:\d+\.?\d*|\.\d+)/g);
    if (!tokens) continue;

    let nextX: number | null = null;
    let nextY: number | null = null;
    let nextZ: number | null = null;
    let arcI: number | null = null;
    let arcJ: number | null = null;
    let wordR: number | null = null;
    let wordQ: number | null = null;
    let enteredCannedCycle = false;

    for (const tok of tokens) {
      const code = tok[0];
      const val = parseFloat(tok.slice(1));
      if (!Number.isFinite(val)) continue;
      if (code === 'G') {
        // Sub-codes such as G91.1 (arc centre mode) or G64.1 are not the integer code — never treat G91.1 as G91
        if (Math.abs(val - Math.round(val)) > 1e-6) continue;
        const g = Math.round(val);
        if (g === 0) modalMotion = 'G0';
        else if (g === 1) modalMotion = 'G1';
        else if (g === 2) modalMotion = 'G2';
        else if (g === 3) modalMotion = 'G3';
        else if (g === 20) units = 'in';
        else if (g === 21) units = 'mm';
        else if (g === 90) absolute = true;
        else if (g === 91) absolute = false;
        else if (g === 98) retractMode = 'G98';
        else if (g === 99) retractMode = 'G99';
        else if (g === 81) {
          modalMotion = 'G81';
          enteredCannedCycle = true;
        } else if (g === 83) {
          modalMotion = 'G83';
          enteredCannedCycle = true;
        } else if (g === 80) modalMotion = 'G0';
      } else if (code === 'X') nextX = absolute ? val : x + val;
      else if (code === 'Y') nextY = absolute ? val : y + val;
      else if (code === 'Z') nextZ = absolute ? val : z + val;
      else if (code === 'I') arcI = val;
      else if (code === 'J') arcJ = val;
      else if (code === 'R') wordR = val;
      else if (code === 'Q' && val > 0) wordQ = val;
      else if (code === 'F' && val > 0) feed = val;
    }

    const rRate = effRapidRate();

    if (modalMotion === 'G81' || modalMotion === 'G83') {
      if (enteredCannedCycle) initialZ = z;
      if (wordR !== null) drillR = wordR;
      if (wordQ !== null) drillQ = wordQ;
      if (nextZ !== null) drillZ = nextZ;
      if (nextX !== null || nextY !== null) {
        const tx = nextX ?? x;
        const ty = nextY ?? y;
        const rapidD = Math.hypot(tx - x, ty - y);
        if (rapidD > 1e-6) {
          segments.push({ kind: 'rapid', from: pt(x, y), to: pt(tx, ty), zFrom: z, zTo: z, feedRate: rRate, lineIndex });
          totalRapidDistance += rapidD;
          estimatedTimeSec += (rapidD / Math.max(1, rRate)) * 60;
        }
        const holeDepth = Math.max(0, drillR - drillZ);
        let cutTravel = holeDepth;
        let rapidVertical = Math.abs(z - drillR) + holeDepth;
        if (modalMotion === 'G83' && drillQ > 1e-6 && holeDepth > drillQ) {
          const pecks = Math.ceil(holeDepth / drillQ);
          // Each peck plunges to new depth and retracts to R-plane
          cutTravel = 0;
          rapidVertical = Math.abs(z - drillR);
          for (let pk = 1; pk <= pecks; pk++) {
            const dPk = Math.min(holeDepth, pk * drillQ);
            cutTravel += pk === 1 ? dPk : drillQ + Math.min(0.5, drillQ * 0.25);
            rapidVertical += dPk * 2;
          }
        }
        const finalZ = retractMode === 'G98' ? Math.max(initialZ, drillR) : drillR;
        rapidVertical += Math.abs(finalZ - drillR);
        segments.push({ kind: 'drill', from: pt(tx, ty), to: pt(tx, ty), zFrom: drillR, zTo: drillZ, feedRate: feed, lineIndex });
        drillCount++;
        totalCutDistance += cutTravel;
        totalRapidDistance += rapidVertical;
        estimatedTimeSec += (cutTravel / Math.max(1, feed)) * 60 + (rapidVertical / Math.max(1, rRate)) * 60;
        expand(x, y);
        expand(tx, ty);
        x = tx;
        y = ty;
        z = finalZ;
      }
      continue;
    }

    if ((modalMotion === 'G2' || modalMotion === 'G3') && (nextX !== null || nextY !== null || arcI !== null || arcJ !== null)) {
      const tx = nextX ?? x;
      const ty = nextY ?? y;
      const tz = nextZ ?? z;
      const cw = modalMotion === 'G2';
      let cx = x;
      let cy = y;
      let radius = 0;
      let validArc = false;

      if (arcI !== null || arcJ !== null) {
        cx = x + (arcI ?? 0);
        cy = y + (arcJ ?? 0);
        radius = Math.hypot(x - cx, y - cy);
        validArc = radius > 1e-6;
      } else if (wordR !== null && Math.abs(wordR) > 1e-6) {
        const dx = tx - x;
        const dy = ty - y;
        const chord = Math.hypot(dx, dy);
        const absR = Math.abs(wordR);
        if (chord > 1e-6 && absR >= chord * 0.5 - 1e-6) {
          const h = Math.sqrt(Math.max(0, absR * absR - (chord * 0.5) * (chord * 0.5)));
          const mx = (x + tx) * 0.5;
          const my = (y + ty) * 0.5;
          const nx = -dy / chord;
          const ny = dx / chord;
          // Choose center side matching CW/CCW and sign of R (R > 0 => minor arc <= 180°, R < 0 => major arc > 180°)
          const leftSide = (cw ? -1 : 1) * (wordR > 0 ? 1 : -1);
          cx = mx + nx * h * leftSide;
          cy = my + ny * h * leftSide;
          radius = absR;
          validArc = true;
        }
      }

      if (validArc) {
        const startAng = Math.atan2(y - cy, x - cx);
        const endAng = Math.atan2(ty - cy, tx - cx);
        const isFullCircle = Math.hypot(tx - x, ty - y) < 1e-5;
        let sweep: number;
        if (isFullCircle) {
          sweep = cw ? -Math.PI * 2 : Math.PI * 2;
        } else if (cw) {
          sweep = endAng - startAng;
          if (sweep >= 0) sweep -= Math.PI * 2;
        } else {
          sweep = endAng - startAng;
          if (sweep <= 0) sweep += Math.PI * 2;
        }
        const steps = Math.max(4, Math.min(72, Math.ceil(Math.abs(sweep) / (Math.PI / 18))));
        let px = x;
        let py = y;
        let pz = z;
        // Include each axis extremum on the commanded arc. Chords alone can understate
        // travel and let an off-sheet cut pass the same check that drives the preview.
        const quadrant = Math.PI / 2;
        const direction = cw ? -1 : 1;
        let nextAxis = (Math.floor(direction * startAng / quadrant) + 1) * direction * quadrant;
        for (let s = 1; s <= steps; ) {
          const axisFraction = (nextAxis - startAng) / sweep;
          const sample = s / steps;
          const split = axisFraction < sample - 1e-12;
          const frac = split ? axisFraction : sample;
          const ang = split ? nextAxis : startAng + sweep * frac;
          const nx = !split && s === steps ? tx : cx + radius * Math.cos(ang);
          const ny = !split && s === steps ? ty : cy + radius * Math.sin(ang);
          if (axisFraction <= sample + 1e-12) nextAxis += direction * quadrant;
          if (!split) s++;
          const nz = z + (tz - z) * frac;
          segments.push({ kind: 'cut', path, tab, from: pt(px, py), to: pt(nx, ny), zFrom: pz, zTo: nz, feedRate: feed, lineIndex });
          expand(px, py);
          expand(nx, ny);
          px = nx;
          py = ny;
          pz = nz;
        }
        const arcLen = Math.hypot(Math.abs(sweep) * radius, tz - z);
        totalCutDistance += arcLen;
        estimatedTimeSec += (arcLen / Math.max(1, feed)) * 60;
        x = tx;
        y = ty;
        z = tz;
        continue;
      }
    }

    if (nextX === null && nextY === null && nextZ === null) continue;
    const tx = nextX ?? x;
    const ty = nextY ?? y;
    const tz = nextZ ?? z;
    if (nextZ !== null) tab = rawLines[lineIndex].includes('Holding tab');
    const d3 = Math.hypot(tx - x, ty - y, tz - z);
    if (d3 > 1e-6) {
      const xyD = Math.hypot(tx - x, ty - y);
      const isRapid = modalMotion === 'G0';
      const isPlunge = !isRapid && xyD <= 1e-6 && tz < z;
      const isDrill = isPlunge && /(?:;\s*Desk2D drill\s*$|\(Desk2D drill\)\s*$)/i.test(rawLines[lineIndex]);
      const kind: GcodeSimSegment['kind'] = isRapid ? 'rapid' : isDrill ? 'drill' : isPlunge ? 'plunge' : 'cut';
      if (isDrill) drillCount++;
      const rate = isRapid ? rRate : feed;
      segments.push({ kind, path, tab: tab && xyD > 1e-6, from: pt(x, y), to: pt(tx, ty), zFrom: z, zTo: tz, feedRate: rate, lineIndex });
      if (isRapid) totalRapidDistance += d3;
      else totalCutDistance += d3;
      estimatedTimeSec += (d3 / Math.max(1, rate)) * 60;
      expand(x, y);
      expand(tx, ty);
    }
    x = tx;
    y = ty;
    z = tz;
  }

  return {
    segments,
    units,
    totalCutDistance,
    totalRapidDistance,
    drillCount,
    estimatedTimeSec,
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  };
}

export { translateEntity };
