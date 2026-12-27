/**
 * Sheet viewport usability checks & 1-click fitting for Plot PDF and Pre-Export Check.
 *
 * Detects imported or misconfigured viewports that are tiny, off the paper, or show nothing,
 * lets Plot from Model Space preview the drawing without mutating any sheet, and fixes
 * broken viewports in a single immutable update (one Ctrl+Z step) when the user clicks.
 *
 * Uses the same `computeViewportModelTransform` + `fitPlotViewport` projection as the canvas
 * renderer and PDF exporter so rotated (`viewTwistAngle`) and clipped (`clipPolygon`) viewports
 * can never disagree with what is drawn or printed.
 *
 * Pure functions only (no DOM, no React).
 */
import {
  bboxCenter,
  bboxFromPoints,
  bboxSize,
  booleanLoops2D,
  distPointToSegment,
  emptyBBox,
  intersectSegmentCircle,
  intersectSegments,
  isBBoxValid,
  matBlockTransform,
  sampleArc,
  sampleEllipse,
  samplePolyline,
  type BBox,
  type Point2D,
} from '@geom/index';
import { resolveDynamicInsertEntities } from './blockOps';
import { isEntityVisible } from './colors';
import {
  clipEntitiesToPolygon,
  entityExtentsBBox,
  sampleSplineEntity,
  transformEntityByMatrix,
} from './entityOps';
import { isEntityPlotted, lowerLayerSet, plotExtents } from './plotExtents';
import { xrefChildDoc } from './xrefLayers';
import { viewportDocument, xrefChildFrozen } from './xrefLayerTable';
import {
  arrangeViewports,
  computeViewportModelTransform,
  fitPlotViewport,
  paperDrawingArea,
  paperSheetSizeMm,
  viewportModelToPaperMm,
  viewportPaperMmToModel,
  type ViewportModelTransform,
} from './paperSheet';
import type { CadDocument, CadEntity, LayoutConfig, PaperSizeName, PaperViewport } from './types';

/** Quick-select plot scale denominators in the Plot dialog (`0` = Fit to paper). */
export const PLOT_SCALE_PRESETS = [0, 1, 2, 5, 10, 20, 50, 100] as const;

export type ViewportIssueReason = 'tiny' | 'outside' | 'empty';

export interface LayoutViewportCheck {
  readonly hasIssue: boolean;
  /** True when the layout has viewports and every one of them is tiny, outside or empty. */
  readonly allBad: boolean;
  readonly reasons: readonly ViewportIssueReason[];
  readonly badViewportIds: readonly string[];
  readonly badCount: number;
}

const MIN_USABLE_VP_SIDE_MM = 15;
const MIN_USABLE_VP_AREA_RATIO = 0.05;
const MIN_ON_PAPER_OVERLAP_RATIO = 0.05;
const MAX_PLOT_DEPTH = 8;
const PAPER_EPS_MM = 1e-5;

function polygonSignedArea(poly: readonly Point2D[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    sum += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  }
  return sum * 0.5;
}

function polygonArea(poly: readonly Point2D[]): number {
  return Math.abs(polygonSignedArea(poly));
}

/** Sutherland-Hodgman clip of a 2D polygon against an axis-aligned rectangle `[minX..maxX] × [minY..maxY]`. */
export function clipPolygonToRect(
  poly: readonly Point2D[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): Point2D[] {
  if (poly.length < 3 || maxX <= minX || maxY <= minY) return [];
  const clipHalfPlane = (
    input: readonly Point2D[],
    inside: (p: Point2D) => boolean,
    intersect: (a: Point2D, b: Point2D) => Point2D,
  ): Point2D[] => {
    const out: Point2D[] = [];
    if (input.length === 0) return out;
    let prev = input[input.length - 1];
    let prevIn = inside(prev);
    for (let i = 0; i < input.length; i++) {
      const curr = input[i];
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) out.push(intersect(prev, curr));
        out.push(curr);
      } else if (prevIn) {
        out.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    return out;
  };
  const atX = (x: number) => (a: Point2D, b: Point2D): Point2D => {
    const dx = b.x - a.x;
    const t = Math.abs(dx) < 1e-12 ? 0 : (x - a.x) / dx;
    return { x, y: a.y + t * (b.y - a.y) };
  };
  const atY = (y: number) => (a: Point2D, b: Point2D): Point2D => {
    const dy = b.y - a.y;
    const t = Math.abs(dy) < 1e-12 ? 0 : (y - a.y) / dy;
    return { x: a.x + t * (b.x - a.x), y };
  };

  let cur: Point2D[] = [...poly];
  cur = clipHalfPlane(cur, (p) => p.x >= minX, atX(minX));
  cur = clipHalfPlane(cur, (p) => p.x <= maxX, atX(maxX));
  cur = clipHalfPlane(cur, (p) => p.y >= minY, atY(minY));
  cur = clipHalfPlane(cur, (p) => p.y <= maxY, atY(maxY));
  return cur;
}

function hasValidClipPolygon(vp: Pick<PaperViewport, 'clipPolygon'>): vp is { clipPolygon: Point2D[] } {
  return (
    Array.isArray(vp.clipPolygon) &&
    vp.clipPolygon.length >= 3 &&
    vp.clipPolygon.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
  );
}

/**
 * Visible sheet-mm polygon(s) of a viewport, matching PDF export (`rect` intersected with `clipPolygon` when set).
 */
export function effectiveViewportPaperPolys(vp: Pick<PaperViewport, 'x' | 'y' | 'width' | 'height' | 'clipPolygon'>): Point2D[][] {
  const vpW = Number.isFinite(vp.width) ? vp.width : 0;
  const vpH = Number.isFinite(vp.height) ? vp.height : 0;
  if (!(vpW > 0) || !(vpH > 0) || !Number.isFinite(vp.x) || !Number.isFinite(vp.y)) return [];
  const x0 = vp.x;
  const y0 = vp.y;
  const x1 = vp.x + vpW;
  const y1 = vp.y + vpH;
  const rectPoly: Point2D[] = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  if (!hasValidClipPolygon(vp)) return [rectPoly];
  const clip = vp.clipPolygon;
  const allInsideRect = clip.every(
    (p) => p.x >= x0 - PAPER_EPS_MM && p.x <= x1 + PAPER_EPS_MM && p.y >= y0 - PAPER_EPS_MM && p.y <= y1 + PAPER_EPS_MM,
  );
  if (allInsideRect) return polygonArea(clip) > 1e-9 ? [clip] : [];
  const intersected = booleanLoops2D([rectPoly], [clip], 'intersect').filter((loop) => polygonArea(loop) > 1e-9);
  if (intersected.length > 0) return intersected;
  const fallback = clipPolygonToRect(clip, x0, y0, x1, y1);
  return polygonArea(fallback) > 1e-9 ? [fallback] : [];
}

function pointInOrOnPolygon(p: Point2D, poly: readonly Point2D[], eps = PAPER_EPS_MM): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (distPointToSegment(p, a, b) <= eps) return true;
    const intersects = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygons(p: Point2D, polys: readonly Point2D[][], eps = PAPER_EPS_MM): boolean {
  for (let i = 0; i < polys.length; i++) {
    if (pointInOrOnPolygon(p, polys[i], eps)) return true;
  }
  return false;
}

function segmentIntersectsPolygon(a: Point2D, b: Point2D, poly: readonly Point2D[], eps = PAPER_EPS_MM): boolean {
  if (pointInOrOnPolygon(a, poly, eps) || pointInOrOnPolygon(b, poly, eps)) return true;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    if (intersectSegments(a, b, poly[j], poly[i], eps)) return true;
  }
  return false;
}

function segmentIntersectsPolygons(a: Point2D, b: Point2D, polys: readonly Point2D[][], eps = PAPER_EPS_MM): boolean {
  for (let i = 0; i < polys.length; i++) {
    if (segmentIntersectsPolygon(a, b, polys[i], eps)) return true;
  }
  return false;
}

function pathIntersectsPolygons(pts: readonly Point2D[], closed: boolean, polys: readonly Point2D[][]): boolean {
  if (pts.length === 0) return false;
  if (pts.length === 1) return pointInPolygons(pts[0], polys);
  const segCount = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    if (segmentIntersectsPolygons(pts[i], pts[(i + 1) % pts.length], polys)) return true;
  }
  return false;
}

function polygonsIntersect(polyA: readonly Point2D[], polyB: readonly Point2D[], eps = PAPER_EPS_MM): boolean {
  if (polyA.length === 0 || polyB.length === 0) return false;
  for (let i = 0; i < polyA.length; i++) {
    if (pointInOrOnPolygon(polyA[i], polyB, eps)) return true;
  }
  for (let i = 0; i < polyB.length; i++) {
    if (pointInOrOnPolygon(polyB[i], polyA, eps)) return true;
  }
  const nA = polyA.length;
  const nB = polyB.length;
  for (let i = 0, j = nA - 1; i < nA; j = i++) {
    const a1 = polyA[j];
    const a2 = polyA[i];
    for (let k = 0, m = nB - 1; k < nB; m = k++) {
      if (intersectSegments(a1, a2, polyB[m], polyB[k], eps)) return true;
    }
  }
  return false;
}

function polygonIntersectsPolygons(polyA: readonly Point2D[], polys: readonly Point2D[][]): boolean {
  for (let i = 0; i < polys.length; i++) {
    if (polygonsIntersect(polyA, polys[i])) return true;
  }
  return false;
}

function circleIntersectsPolygons(center: Point2D, radius: number, polys: readonly Point2D[][]): boolean {
  if (!(radius > PAPER_EPS_MM)) return pointInPolygons(center, polys);
  // A circle's outline intersects a polygon iff a point on the circle is inside/on the polygon or any polygon edge hits the circle.
  const samplePt: Point2D = { x: center.x + radius, y: center.y };
  if (pointInPolygons(samplePt, polys)) return true;
  const circle = { center, radius };
  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      if (intersectSegmentCircle(poly[j], poly[i], circle).length > 0) return true;
    }
  }
  return false;
}

function xlineIntersectsPolygons(origin: Point2D, dir: Point2D, polys: readonly Point2D[][]): boolean {
  const len = Math.hypot(dir.x, dir.y);
  if (!(len > 1e-12)) return false;
  const nx = -dir.y / len;
  const ny = dir.x / len;
  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    let hasPos = false;
    let hasNeg = false;
    for (let i = 0; i < poly.length; i++) {
      const side = (poly[i].x - origin.x) * nx + (poly[i].y - origin.y) * ny;
      if (Math.abs(side) <= PAPER_EPS_MM) return true;
      if (side > 0) hasPos = true;
      else hasNeg = true;
      if (hasPos && hasNeg) return true;
    }
  }
  return false;
}

function rayIntersectsPolygons(origin: Point2D, dir: Point2D, polys: readonly Point2D[][]): boolean {
  const len = Math.hypot(dir.x, dir.y);
  if (!(len > 1e-12)) return false;
  const ux = dir.x / len;
  const uy = dir.y / len;
  let maxDist = 0;
  for (let p = 0; p < polys.length; p++) {
    for (const v of polys[p]) {
      const d = Math.hypot(v.x - origin.x, v.y - origin.y);
      if (d > maxDist) maxDist = d;
    }
  }
  const farPt: Point2D = { x: origin.x + ux * (maxDist + 10), y: origin.y + uy * (maxDist + 10) };
  return segmentIntersectsPolygons(origin, farPt, polys);
}

function rotateDirToPaper(dir: Point2D, t: ViewportModelTransform): Point2D {
  if (t.twistRad === 0) return dir;
  return { x: dir.x * t.cos - dir.y * t.sin, y: dir.x * t.sin + dir.y * t.cos };
}

function entityIntersectsViewportPaper(
  e: CadEntity,
  doc: CadDocument,
  frozen: ReadonlySet<string>,
  vpt: ViewportModelTransform,
  vpModelBBox: BBox,
  paperPolys: readonly Point2D[][],
  depth: number,
): boolean {
  if (depth > MAX_PLOT_DEPTH || !isEntityPlotted(e, doc, frozen)) return false;
  const toPaper = (p: Point2D) => viewportModelToPaperMm(p, vpt);

  if (e.type === 'xline') {
    return xlineIntersectsPolygons(toPaper(e.origin), rotateDirToPaper(e.dir, vpt), paperPolys);
  }
  if (e.type === 'ray') {
    return rayIntersectsPolygons(toPaper(e.origin), rotateDirToPaper(e.dir, vpt), paperPolys);
  }
  if (e.type === 'insert') {
    const autoWipe = `autowipe_${e.id}`;
    let children = resolveDynamicInsertEntities(e, doc).filter((c) => c.id !== autoWipe);
    if (children.length === 0) return pointInPolygons(toPaper(e.position), paperPolys);
    if (e.clipPolygon && e.clipPolygon.length >= 3) {
      children = clipEntitiesToPolygon(children, e.clipPolygon, doc);
    }
    for (const c of children) {
      if (entityIntersectsViewportPaper(c, doc, frozen, vpt, vpModelBBox, paperPolys, depth + 1)) return true;
    }
    return false;
  }
  if (e.type === 'xref') {
    if (!e.loaded) return false;
    const xdoc = xrefChildDoc(doc, e);
    const inside = xrefChildFrozen(frozen, e) ?? frozen;
    const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
    const hasXrefClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
    for (const child of e.entities) {
      if (!isEntityPlotted(child, xdoc, inside)) continue;
      const worldChild = transformEntityByMatrix(child, m);
      if (hasXrefClip) {
        const clipped = clipEntitiesToPolygon([worldChild], e.clipPolygon!, xdoc);
        for (const c of clipped) {
          if (entityIntersectsViewportPaper(c, xdoc, inside, vpt, vpModelBBox, paperPolys, depth + 1)) return true;
        }
      } else if (entityIntersectsViewportPaper(worldChild, xdoc, inside, vpt, vpModelBBox, paperPolys, depth + 1)) {
        return true;
      }
    }
    return false;
  }

  // Fast AABB rejection in Model Space before projecting geometry to paper mm.
  const eb = entityExtentsBBox(e, doc);
  if (!isBBoxValid(eb)) return false;
  const modelEps = PAPER_EPS_MM / Math.max(1e-9, vpt.paperMmPerModelUnit);
  if (
    eb.maxX < vpModelBBox.minX - modelEps ||
    eb.minX > vpModelBBox.maxX + modelEps ||
    eb.maxY < vpModelBBox.minY - modelEps ||
    eb.minY > vpModelBBox.maxY + modelEps
  ) {
    return false;
  }

  switch (e.type) {
    case 'line':
      return segmentIntersectsPolygons(toPaper(e.p1), toPaper(e.p2), paperPolys);
    case 'polyline': {
      const pts = samplePolyline(e.vertices, e.closed).map(toPaper);
      return pathIntersectsPolygons(pts, e.closed, paperPolys);
    }
    case 'circle':
      return circleIntersectsPolygons(toPaper(e.center), e.radius * vpt.paperMmPerModelUnit, paperPolys);
    case 'arc': {
      const pts = sampleArc(e, undefined, 24).map(toPaper);
      return pathIntersectsPolygons(pts, false, paperPolys);
    }
    case 'ellipse': {
      const pts = sampleEllipse(e, 48).map(toPaper);
      return pathIntersectsPolygons(pts, false, paperPolys);
    }
    case 'spline': {
      const pts = sampleSplineEntity(e).map(toPaper);
      return pathIntersectsPolygons(pts, e.closed, paperPolys);
    }
    case 'point':
      return pointInPolygons(toPaper(e.position), paperPolys);
    case 'hatch':
      return e.loops.some((loop) => loop.length >= 3 && polygonIntersectsPolygons(loop.map(toPaper), paperPolys));
    case 'wipeout':
      return e.points.length >= 3 && polygonIntersectsPolygons(e.points.map(toPaper), paperPolys);
    default: {
      const corners = [
        toPaper({ x: eb.minX, y: eb.minY }),
        toPaper({ x: eb.maxX, y: eb.minY }),
        toPaper({ x: eb.maxX, y: eb.maxY }),
        toPaper({ x: eb.minX, y: eb.maxY }),
      ];
      return polygonIntersectsPolygons(corners, paperPolys);
    }
  }
}

function printableModelBBoxForViewport(doc: CadDocument, vp: PaperViewport): BBox {
  const vpDoc = viewportDocument(doc, vp);
  return plotExtents(vpDoc, vpDoc.entities, { frozenLayers: vp.frozenLayers }) ?? emptyBBox();
}

function docHasPrintableModelGeometry(doc: CadDocument): boolean {
  const nonPrinting = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name.toLowerCase()));
  return doc.entities.some(
    (e) => isEntityVisible(e, doc) && !nonPrinting.has(e.layer.toLowerCase()) && e.type !== 'xline' && e.type !== 'ray',
  );
}

/** Classify a single viewport against the sheet paper and printable model geometry. */
export function inspectSingleViewport(
  doc: CadDocument,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin'>,
  vp: PaperViewport,
  docHasModel?: boolean,
): ViewportIssueReason[] {
  const reasons: ViewportIssueReason[] = [];
  const { pw, ph } = paperSheetSizeMm(layout);
  const area = paperDrawingArea(layout);
  const paperPolys = effectiveViewportPaperPolys(vp);

  let effArea = 0;
  let effBBox = emptyBBox();
  let overlapArea = 0;
  for (const poly of paperPolys) {
    effArea += polygonArea(poly);
    const pb = bboxFromPoints(poly);
    if (isBBoxValid(pb)) {
      effBBox = isBBoxValid(effBBox)
        ? {
            minX: Math.min(effBBox.minX, pb.minX),
            minY: Math.min(effBBox.minY, pb.minY),
            maxX: Math.max(effBBox.maxX, pb.maxX),
            maxY: Math.max(effBBox.maxY, pb.maxY),
          }
        : pb;
    }
    const onPaper = clipPolygonToRect(poly, 0, 0, pw, ph);
    overlapArea += polygonArea(onPaper);
  }

  const effW = isBBoxValid(effBBox) ? effBBox.maxX - effBBox.minX : 0;
  const effH = isBBoxValid(effBBox) ? effBBox.maxY - effBBox.minY : 0;

  // 1. Outside paper: little or no overlap with [0, pw] × [0, ph].
  if (effArea <= 1e-9 || overlapArea <= 1e-9 || overlapArea / effArea < MIN_ON_PAPER_OVERLAP_RATIO) {
    reasons.push('outside');
  }

  // 2. Tiny: smaller than 15 mm on a side or under 5% of the sheet's drawing area.
  const drawingAreaMm2 = Math.max(1, area.width * area.height);
  if (effW < MIN_USABLE_VP_SIDE_MM || effH < MIN_USABLE_VP_SIDE_MM || effArea / drawingAreaMm2 < MIN_USABLE_VP_AREA_RATIO) {
    reasons.push('tiny');
  }

  // 3. Empty: drawing has printable model geometry, yet this viewport shows none of it.
  const hasModel = docHasModel ?? docHasPrintableModelGeometry(doc);
  if (hasModel) {
    const plotVp = fitPlotViewport(layout as LayoutConfig, vp);
    const vpDoc = viewportDocument(doc, plotVp);
    const bb = plotExtents(vpDoc, vpDoc.entities, { frozenLayers: plotVp.frozenLayers }) ?? emptyBBox();
    if (!isBBoxValid(bb) || effArea <= 1e-9) {
      reasons.push('empty');
    } else if (plotVp.scale > 0 || hasValidClipPolygon(plotVp)) {
      const fitBox = plotVp.scale > 0 ? null : { size: bboxSize(bb), center: bboxCenter(bb) };
      const vpt = computeViewportModelTransform(plotVp, vpDoc.settings.units, fitBox);
      const plotPolys = plotVp === vp ? paperPolys : effectiveViewportPaperPolys(plotVp);
      const modelPts: Point2D[] = [];
      for (const poly of plotPolys) {
        for (const pt of poly) modelPts.push(viewportPaperMmToModel(pt, vpt));
      }
      const vpModelBBox = bboxFromPoints(modelPts);
      const modelEps = PAPER_EPS_MM / Math.max(1e-9, vpt.paperMmPerModelUnit);
      const disjointWhole =
        !isBBoxValid(vpModelBBox) ||
        bb.maxX < vpModelBBox.minX - modelEps ||
        bb.minX > vpModelBBox.maxX + modelEps ||
        bb.maxY < vpModelBBox.minY - modelEps ||
        bb.minY > vpModelBBox.maxY + modelEps;
      if (disjointWhole) {
        reasons.push('empty');
      } else {
        const frozen = lowerLayerSet(plotVp.frozenLayers);
        const anyVisible = vpDoc.entities.some((e) =>
          entityIntersectsViewportPaper(e, vpDoc, frozen, vpt, vpModelBBox, plotPolys, 0),
        );
        if (!anyVisible) reasons.push('empty');
      }
    }
  }

  return reasons;
}

/** True when a viewport is tiny, outside the paper or empty, so dimension scale must never be derived from it. */
export function isViewportUnusableForDimScale(
  doc: CadDocument,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin'>,
  vp: PaperViewport,
): boolean {
  return inspectSingleViewport(doc, layout, vp).length > 0;
}

/** Inspect all viewports of a layout for tiny, off-paper, or empty frames. */
export function inspectLayoutViewports(doc: CadDocument, layout: LayoutConfig): LayoutViewportCheck {
  const vps = layout.viewports;
  if (!vps?.length || layout.tiledPrint) {
    return { hasIssue: false, allBad: false, reasons: [], badViewportIds: [], badCount: 0 };
  }
  const hasModel = docHasPrintableModelGeometry(doc);
  const reasonSet = new Set<ViewportIssueReason>();
  const badViewportIds: string[] = [];
  for (const vp of vps) {
    const r = inspectSingleViewport(doc, layout, vp, hasModel);
    if (r.length > 0) {
      badViewportIds.push(vp.id);
      for (const reason of r) reasonSet.add(reason);
    }
  }
  return {
    hasIssue: badViewportIds.length > 0,
    allBad: badViewportIds.length === vps.length,
    reasons: [...reasonSet],
    badViewportIds,
    badCount: badViewportIds.length,
  };
}

/**
 * When opening Plot from Model Space, if the inherited sheet's viewports are all unusable
 * (tiny, empty or off-paper), preview/plot Model Space directly without mutating the sheet.
 */
export function resolveModelPlotLayout(
  doc: CadDocument,
  layout: LayoutConfig,
  fromModelSpace: boolean,
): LayoutConfig {
  if (!fromModelSpace || layout.tiledPrint || !layout.viewports?.length) return layout;
  const check = inspectLayoutViewports(doc, layout);
  if (!check.allBad) return layout;
  return { ...layout, viewports: undefined };
}

/**
 * One-click fix: arrange and fit broken (tiny, off-paper or empty) viewports to the sheet's
 * drawing area in a single immutable update (restored by one Ctrl+Z), leaving good viewports
 * untouched and preserving each viewport's `viewTwistAngle`. Returns the same layout reference
 * when nothing needs fixing.
 */
export function fitSheetViewportsToPaper(doc: CadDocument, layout: LayoutConfig): LayoutConfig {
  const vps = layout.viewports;
  if (!vps?.length) return layout;
  const hasModel = docHasPrintableModelGeometry(doc);

  const reasonsById = new Map<string, ViewportIssueReason[]>();
  const badIds = new Set<string>();
  const needsPlaceIds = new Set<string>();
  for (const vp of vps) {
    const r = inspectSingleViewport(doc, layout, vp, hasModel);
    if (r.length > 0) {
      reasonsById.set(vp.id, r);
      badIds.add(vp.id);
      if (r.includes('tiny') || r.includes('outside')) needsPlaceIds.add(vp.id);
    }
  }
  if (badIds.size === 0) return layout;

  // Arrange ONLY the viewports that are tiny or outside the paper; lock all other viewports
  // temporarily so good (or empty-but-well-placed) viewports keep their exact sheet frames.
  let placedById: Map<string, PaperViewport> | null = null;
  if (needsPlaceIds.size > 0) {
    const prepared: LayoutConfig = {
      ...layout,
      viewports: vps.map((vp) => ({ ...vp, locked: !needsPlaceIds.has(vp.id) })),
    };
    const arranged = arrangeViewports(prepared);
    if (arranged) {
      placedById = new Map(arranged.map((vp) => [vp.id, vp]));
    }
  }
  const area = paperDrawingArea(layout);

  const nextVps: PaperViewport[] = vps.map((orig) => {
    if (!badIds.has(orig.id)) return orig;
    const reasons = reasonsById.get(orig.id)!;
    const needsPlace = needsPlaceIds.has(orig.id);
    const placed: PaperViewport = needsPlace
      ? placedById?.get(orig.id) ?? { ...orig, x: area.x, y: area.y, width: area.width, height: area.height }
      : orig;

    // Clear clipPolygon on tiny/off-paper viewports so it never clips the newly fitted frame; preserve viewTwistAngle.
    const { clipPolygon: _dropClip, ...withoutClip } = placed;
    let fitted: PaperViewport = needsPlace
      ? { ...withoutClip, locked: false, scale: 0 }
      : { ...placed, scale: 0 };

    // If all printable layers were VP-frozen or hidden by layerOverrides, clear them so the drawing shows.
    let vpBb = printableModelBBoxForViewport(doc, fitted);
    if (reasons.includes('empty') && !isBBoxValid(vpBb)) {
      let layerOverrides = fitted.layerOverrides;
      if (layerOverrides) {
        const cleaned: NonNullable<PaperViewport['layerOverrides']> = Object.assign(Object.create(null), layerOverrides);
        for (const k of Object.keys(cleaned)) {
          const { visible: _vis, ...rest } = cleaned[k];
          if (Object.keys(rest).length === 0) delete cleaned[k];
          else cleaned[k] = rest;
        }
        layerOverrides = Object.keys(cleaned).length > 0 ? cleaned : undefined;
      }
      fitted = {
        ...fitted,
        frozenLayers: [],
        ...(layerOverrides ? { layerOverrides } : { layerOverrides: undefined }),
      };
      vpBb = printableModelBBoxForViewport(doc, fitted);
    }

    if (isBBoxValid(vpBb)) {
      const ctr = bboxCenter(vpBb);
      fitted = { ...fitted, camera: { ...fitted.camera, x: ctr.x, y: ctr.y } };
    }

    // If a custom clipPolygon still cuts away all geometry even at Fit scale, clear clipPolygon while keeping viewTwistAngle.
    if (hasValidClipPolygon(fitted) && inspectSingleViewport(doc, layout, fitted, hasModel).includes('empty')) {
      const { clipPolygon: _dropEmptyClip, ...rest } = fitted;
      fitted = rest;
    }

    return fitted;
  });

  return { ...layout, viewports: nextVps };
}

/**
 * Format a sheet checkbox label with its paper size, without duplicating `(A3)` when the
 * sheet name already ends with `(A3)` (e.g. `Layout 1 (A3)` → `Layout 1 (A3)`).
 */
export function formatSheetLabelWithPaper(name: string, paperSize: PaperSizeName | string): string {
  const trimmed = name.trim();
  const suffix = `(${paperSize})`;
  if (trimmed.toLowerCase().endsWith(suffix.toLowerCase())) return trimmed;
  return `${trimmed} ${suffix}`;
}

/** Default output filename (without extension) for Export All as PDF / Batch Export. */
export function defaultBatchExportFileName(
  format: 'pdf-merged' | 'pdf-zip' | 'dwg-zip' | 'dxf-zip' | 'f2d-zip' | 'svg-zip',
  selectedDrawingNames: readonly string[],
): string {
  const fallback = (() => {
    switch (format) {
      case 'pdf-merged':
        return 'Desk2D_All_Drawings';
      case 'pdf-zip':
        return 'Desk2D_All_PDFs';
      case 'dwg-zip':
        return 'Desk2D_All_DWG';
      case 'dxf-zip':
        return 'Desk2D_All_DXF';
      case 'f2d-zip':
        return 'Desk2D_All_F2D';
      case 'svg-zip':
        return 'Desk2D_All_SVG';
    }
  })();
  if (selectedDrawingNames.length !== 1) return fallback;
  const cleaned = (selectedDrawingNames[0] || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\.(dwg|dxf|f2d|dwt|svg|pdf|json|zip)$/i, '')
    .trim();
  return cleaned || fallback;
}

/**
 * Anonymous workflow completion key for a dialog file download.
 * When a user opens Publish PDF from inside the Plot dialog ("All sheets in one PDF ->") and saves
 * the PDF, it completes the already-opened 'plot' workflow instead of looking like an abandoned Plot.
 */
export function resolveDialogDownloadWorkflow(
  dialog: string | null,
  filename: string,
  publishOpenedFromPlot: boolean,
): string | null {
  if (dialog === 'layouts' && publishOpenedFromPlot && /\.pdf$/i.test(filename)) {
    return 'plot';
  }
  return dialog;
}
