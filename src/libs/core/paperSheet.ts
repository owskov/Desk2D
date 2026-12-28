/**
 * Paper Space sheet helpers shared by the canvas (MVIEW mouse placement), the Layouts dialog
 * and the sheet/publish exporters. Pure functions only (no DOM, no React).
 */
import { drawingScaleOptions, formatDrawingScale } from './drawingScale';
import { pointFitPadMm } from './pointMarker';
import { createId, entityBBox } from './entityOps';
import { type AppLanguage, formatUi, trUi } from './i18n';
import { pointInPolygon, type Point2D } from '@geom/index';
import {
  type CadDocument,
  type LayoutConfig,
  createDefaultLayouts,
  PAPER_SIZES_MM,
  type PaperViewport,
} from './types';

/** Pan/zoom of the on-screen sheet preview (mirrors `PaperViewTransform` in the renderer). */
export interface PaperSheetView {
  panX: number;
  panY: number;
  zoom: number;
}

export interface PaperSheetTransform {
  /** Sheet width/height in mm (orientation applied). */
  pw: number;
  ph: number;
  /** Screen pixels per sheet millimetre. */
  pxPerMm: number;
  /** Screen position of the sheet's top-left corner. */
  sx: number;
  sy: number;
}

/** Layout constants shared with `renderPaperSpaceLayout` so hit-testing matches the drawn sheet 1:1. */
export const PAPER_SHEET_TOP_PAD = 54;
export const PAPER_SHEET_SIDE_PAD = 36;
export const PAPER_SHEET_BOTTOM_PAD = 24;
/** Default sheet margin (mm) used by the paper renderer & PDF title block. */
export const PAPER_SHEET_MARGIN_MM = 10;
/** Fit (0) and the shared drawing scales, for the sheet and viewport pickers. */
export const VIEWPORT_SCALE_PRESETS: readonly number[] = drawingScaleOptions();
const TITLE_HEIGHT_MM = 22;

/** Warn about intersections without changing the two corners the user picked. */
export function viewportOverlap(
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'viewports'>,
  rect: Pick<PaperViewport, 'x' | 'y' | 'width' | 'height'>,
) {
  const intersects = (x: number, y: number, width: number, height: number) =>
    rect.x < x + width && rect.x + rect.width > x && rect.y < y + height && rect.y + rect.height > y;
  const m = PAPER_SHEET_MARGIN_MM;
  if (layout.showTitleBlock && intersects(m, m, paperSheetSizeMm(layout).pw - 2 * m, TITLE_HEIGHT_MM)) return 'title';
  return layout.viewports?.some(v => intersects(v.x, v.y, v.width, v.height)) ? 'viewport' : null;
}

export function paperSheetSizeMm(layout: Pick<LayoutConfig, 'paperSize' | 'orientation'>): { pw: number; ph: number } {
  const base = PAPER_SIZES_MM[layout.paperSize] ?? PAPER_SIZES_MM.A3;
  const long = Math.max(base.width, base.height);
  const short = Math.min(base.width, base.height);
  return layout.orientation === 'landscape' ? { pw: long, ph: short } : { pw: short, ph: long };
}

export function computePaperSheetTransform(
  width: number,
  height: number,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation'>,
  view?: PaperSheetView,
): PaperSheetTransform {
  const { pw, ph } = paperSheetSizeMm(layout);
  const basePxPerMm = Math.min(
    (width - PAPER_SHEET_SIDE_PAD * 2) / pw,
    (height - PAPER_SHEET_TOP_PAD - PAPER_SHEET_BOTTOM_PAD) / ph,
  );
  const pxPerMm = Math.max(0.2, basePxPerMm * (view?.zoom ?? 1));
  const sheetW = pw * pxPerMm;
  const sheetH = ph * pxPerMm;
  const sx = (width - sheetW) * 0.5 + (view?.panX ?? 0);
  const sy = PAPER_SHEET_TOP_PAD + (height - PAPER_SHEET_TOP_PAD - PAPER_SHEET_BOTTOM_PAD - sheetH) * 0.5 + (view?.panY ?? 0);
  return { pw, ph, pxPerMm, sx, sy };
}

/** Screen pixel → sheet millimetres (origin bottom-left of the paper, +Y up). */
export function screenToPaperMm(screen: Point2D, t: PaperSheetTransform): Point2D {
  return {
    x: (screen.x - t.sx) / t.pxPerMm,
    y: t.ph - (screen.y - t.sy) / t.pxPerMm,
  };
}

/** Sheet millimetres → screen pixel. */
export function paperMmToScreen(mm: Point2D, t: PaperSheetTransform): Point2D {
  return {
    x: t.sx + mm.x * t.pxPerMm,
    y: t.sy + (t.ph - mm.y) * t.pxPerMm,
  };
}

/** Millimetres per model drawing unit. */
export function docUnitToMm(units: CadDocument['settings']['units']): number {
  switch (units) {
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    default:
      return 1;
  }
}

/**
 * Normalize a viewport view twist angle to `(-π, π]` radians CCW, snapping tiny/zero values to exact `0`
 * so unrotated viewports keep the zero-overhead unrotated fast path.
 */
export function normalizeViewportTwistRad(rad?: number): number {
  if (typeof rad !== 'number' || !Number.isFinite(rad)) return 0;
  const twoPi = Math.PI * 2;
  let a = ((rad % twoPi) + twoPi) % twoPi;
  if (a > Math.PI) a -= twoPi;
  if (Math.abs(a) < 1e-9 || Math.abs(Math.abs(a) - Math.PI) < 1e-9 && a < 0) {
    return Math.abs(a) < 1e-9 ? 0 : Math.PI;
  }
  return a;
}

/**
 * Recover the WCS model center shown at the middle of a DXF/DWG `VIEWPORT`.
 * In DXF/DWG, `targetPoint` (17/27) is in WCS while `displayCenter` (12/22) is in DCS (rotated by `+twistRad`).
 */
export function viewportDcsToWcsCenter(target: Point2D, displayCenter: Point2D, twistRad: number): Point2D {
  const a = normalizeViewportTwistRad(twistRad);
  if (a === 0) return { x: target.x + displayCenter.x, y: target.y + displayCenter.y };
  const c = Math.cos(a);
  const s = Math.sin(a);
  return {
    x: target.x + displayCenter.x * c + displayCenter.y * s,
    y: target.y - displayCenter.x * s + displayCenter.y * c,
  };
}

/**
 * Convert a WCS model center into DXF/DWG `VIEWPORT` DCS `displayCenter` (12/22) for a given `target` (17/27).
 * Inverse of `viewportDcsToWcsCenter`.
 */
export function viewportWcsToDcsCenter(
  modelCenter: Point2D,
  twistRad: number,
  target: Point2D = { x: 0, y: 0 },
): Point2D {
  const dx = modelCenter.x - target.x;
  const dy = modelCenter.y - target.y;
  const a = normalizeViewportTwistRad(twistRad);
  if (a === 0) return { x: dx, y: dy };
  const c = Math.cos(a);
  const s = Math.sin(a);
  return {
    x: dx * c - dy * s,
    y: dx * s + dy * c,
  };
}

/** Unified Paper Space viewport <-> Model Space affine transform (sheet mm, origin bottom-left, +Y up). */
export interface ViewportModelTransform {
  paperCx: number;
  paperCy: number;
  modelCx: number;
  modelCy: number;
  paperMmPerModelUnit: number;
  twistRad: number;
  cos: number;
  sin: number;
}

/**
 * Compute the single-source-of-truth paper<->model transform for a `PaperViewport`.
 * Shared by canvas rendering, PDF export, DXF export, overview preview, and hit/snap inverse mapping.
 */
export function computeViewportModelTransform(
  vp: Pick<PaperViewport, 'x' | 'y' | 'width' | 'height' | 'camera' | 'scale' | 'viewTwistAngle'>,
  units: CadDocument['settings']['units'],
  fitBox?: { size: { width: number; height: number }; center: Point2D; points?: Pick<CadDocument['settings'], 'pdmode' | 'pdsize'> } | null,
  padMm = 0,
): ViewportModelTransform {
  const paperCx = vp.x + vp.width * 0.5;
  const paperCy = vp.y + vp.height * 0.5;
  const twistRad = normalizeViewportTwistRad(vp.viewTwistAngle);
  const cos = twistRad === 0 ? 1 : Math.cos(twistRad);
  const sin = twistRad === 0 ? 0 : Math.sin(twistRad);
  const unitMm = docUnitToMm(units);

  let paperMmPerModelUnit: number;
  let modelCx: number;
  let modelCy: number;

  if (vp.scale > 0) {
    paperMmPerModelUnit = unitMm / vp.scale;
    modelCx = vp.camera.x;
    modelCy = vp.camera.y;
  } else {
    const size = fitBox?.size ?? { width: 100, height: 100 };
    const ctr = fitBox?.center ?? { x: vp.camera.x, y: vp.camera.y };
    const rotW = twistRad === 0 ? size.width : size.width * Math.abs(cos) + size.height * Math.abs(sin);
    const rotH = twistRad === 0 ? size.height : size.width * Math.abs(sin) + size.height * Math.abs(cos);
    if (fitBox?.points) padMm = pointFitPadMm(fitBox.points.pdmode, fitBox.points.pdsize, vp.height);
    const availW = Math.max(1e-3, vp.width - 2 * padMm);
    const availH = Math.max(1e-3, vp.height - 2 * padMm);
    paperMmPerModelUnit =
      size.width <= 1e-9 && size.height <= 1e-9
        ? unitMm
        : Math.min(availW / Math.max(1e-3, rotW), availH / Math.max(1e-3, rotH)) * 0.9;
    modelCx = ctr.x;
    modelCy = ctr.y;
  }

  return { paperCx, paperCy, modelCx, modelCy, paperMmPerModelUnit, twistRad, cos, sin };
}

/** Map a Model Space (WCS) point into Paper Space sheet millimetres (+Y up) through a viewport. */
export function viewportModelToPaperMm(p: Point2D, t: ViewportModelTransform): Point2D {
  const dx = p.x - t.modelCx;
  const dy = p.y - t.modelCy;
  if (t.twistRad === 0) {
    return {
      x: t.paperCx + dx * t.paperMmPerModelUnit,
      y: t.paperCy + dy * t.paperMmPerModelUnit,
    };
  }
  const rx = dx * t.cos - dy * t.sin;
  const ry = dx * t.sin + dy * t.cos;
  return {
    x: t.paperCx + rx * t.paperMmPerModelUnit,
    y: t.paperCy + ry * t.paperMmPerModelUnit,
  };
}

/** Inverse map: Paper Space sheet millimetres (+Y up) -> Model Space (WCS) point through a viewport. */
export function viewportPaperMmToModel(p: Point2D, t: ViewportModelTransform): Point2D {
  const inv = 1 / Math.max(1e-12, t.paperMmPerModelUnit);
  const px = (p.x - t.paperCx) * inv;
  const py = (p.y - t.paperCy) * inv;
  if (t.twistRad === 0) {
    return { x: t.modelCx + px, y: t.modelCy + py };
  }
  return {
    x: t.modelCx + px * t.cos + py * t.sin,
    y: t.modelCy - px * t.sin + py * t.cos,
  };
}

/** Axis-aligned Model Space culling bounds covering the (possibly rotated) viewport rectangle + optional margin in paper mm. */
export function viewportModelCullBounds(
  vp: Pick<PaperViewport, 'width' | 'height'>,
  t: ViewportModelTransform,
  padPaperMm = 0,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const inv = 1 / Math.max(1e-9, t.paperMmPerModelUnit);
  const halfW = (vp.width * 0.5 + padPaperMm) * inv;
  const halfH = (vp.height * 0.5 + padPaperMm) * inv;
  const worldHalfX = t.twistRad === 0 ? halfW : halfW * Math.abs(t.cos) + halfH * Math.abs(t.sin);
  const worldHalfY = t.twistRad === 0 ? halfH : halfW * Math.abs(t.sin) + halfH * Math.abs(t.cos);
  return {
    minX: t.modelCx - worldHalfX,
    minY: t.modelCy - worldHalfY,
    maxX: t.modelCx + worldHalfX,
    maxY: t.modelCy + worldHalfY,
  };
}

/** The 4 corners of a viewport's paper frame projected into Model Space (CCW from bottom-left). */
export function viewportFrameCornersInModel(
  vp: Pick<PaperViewport, 'x' | 'y' | 'width' | 'height'>,
  t: ViewportModelTransform,
): [Point2D, Point2D, Point2D, Point2D] {
  return [
    viewportPaperMmToModel({ x: vp.x, y: vp.y }, t),
    viewportPaperMmToModel({ x: vp.x + vp.width, y: vp.y }, t),
    viewportPaperMmToModel({ x: vp.x + vp.width, y: vp.y + vp.height }, t),
    viewportPaperMmToModel({ x: vp.x, y: vp.y + vp.height }, t),
  ];
}

export interface PaperSnapResult {
  point: Point2D;
  kind: 'corner' | 'edge' | 'grid' | 'none';
}

/**
 * Paper-space OSNAP for viewport placement: snaps to sheet corners, the printable margin,
 * the title-block top edge and existing viewport corners/edges, then falls back to a 1 mm grid.
 */
export function snapPaperPoint(
  raw: Point2D,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'viewports' | 'showTitleBlock'>,
  tolMm = 3,
): PaperSnapResult {
  const { pw, ph } = paperSheetSizeMm(layout);
  const m = PAPER_SHEET_MARGIN_MM;
  const xs = [0, m, pw - m, pw];
  const ys = [0, m, ph - m, ph];
  if (layout.showTitleBlock) ys.push(m + TITLE_HEIGHT_MM);
  for (const vp of layout.viewports ?? []) {
    xs.push(vp.x, vp.x + vp.width);
    ys.push(vp.y, vp.y + vp.height);
  }
  const nearest = (v: number, list: number[]): number | null => {
    let best: number | null = null;
    let bestD = tolMm;
    for (const c of list) {
      const d = Math.abs(c - v);
      if (d <= bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  };
  const sxv = nearest(raw.x, xs);
  const syv = nearest(raw.y, ys);
  if (sxv !== null && syv !== null) return { point: { x: sxv, y: syv }, kind: 'corner' };
  if (sxv !== null || syv !== null) {
    return {
      point: { x: sxv ?? Math.round(raw.x), y: syv ?? Math.round(raw.y) },
      kind: 'edge',
    };
  }
  return { point: { x: Math.round(raw.x), y: Math.round(raw.y) }, kind: 'grid' };
}

/** A rectangle on the sheet in mm (from the bottom-left corner). */
export type PaperRect = { x: number; y: number; width: number; height: number };
/** Clamp an arbitrary two-corner rectangle onto the sheet; returns null when it is too small (< 5 mm). */
export function normalizePaperRect(
  a: Point2D,
  b: Point2D,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation'>,
): { x: number; y: number; width: number; height: number } | null {
  const { pw, ph } = paperSheetSizeMm(layout);
  const x1 = Math.max(0, Math.min(pw, Math.min(a.x, b.x)));
  const x2 = Math.max(0, Math.min(pw, Math.max(a.x, b.x)));
  const y1 = Math.max(0, Math.min(ph, Math.min(a.y, b.y)));
  const y2 = Math.max(0, Math.min(ph, Math.max(a.y, b.y)));
  const width = Math.round((x2 - x1) * 10) / 10;
  const height = Math.round((y2 - y1) * 10) / 10;
  if (width < 5 || height < 5) return null;
  return { x: Math.round(x1 * 10) / 10, y: Math.round(y1 * 10) / 10, width, height };
}

export function viewportContains(v: PaperViewport, p: Point2D, slack = 0) {
  if (v.clipPolygon && v.clipPolygon.length >= 3) return pointInPolygon(p, v.clipPolygon);
  return p.x >= v.x - slack && p.y >= v.y - slack && p.x <= v.x + v.width + slack && p.y <= v.y + v.height + slack;
}

export function viewAt(views: readonly PaperViewport[], point: Point2D) {
  for (let i = views.length - 1; i >= 0; i--) if (viewportContains(views[i], point)) return views[i];
  return null;
}

/** DEFPOINTS (as in other CAD programs) or a layer set not to print: a viewport frame on it never prints. */
export function isNonPrintingLayerName(doc: Pick<CadDocument, 'layers'>, name: string | undefined): boolean {
  if (!name) return false;
  if (name.toUpperCase() === 'DEFPOINTS') return true;
  const key = name.toLowerCase();
  return doc.layers.some((l) => l.name.toLowerCase() === key && l.printable === false);
}

/**
 * Does the frame of `vp` print in PDF and print? A frame on DEFPOINTS or on a layer set not to print never does.
 * Otherwise its Print border choice; a viewport without one (older sheets, received DXF/DWG) keeps its frame.
 * What the viewport shows prints either way.
 */
export function viewportPrintsBorder(doc: Pick<CadDocument, 'layers'>, vp: Pick<PaperViewport, 'layer' | 'plotBorder'>): boolean {
  if (isNonPrintingLayerName(doc, vp.layer)) return false;
  return vp.plotBorder !== false;
}

/**
 * The layer a DXF or DWG file gets for the viewport: its own layer while the frame prints, otherwise its own
 * non-printing layer or DEFPOINTS, so other programs leave the frame out of print too.
 */
export function viewportFileLayer(doc: Pick<CadDocument, 'layers'>, vp: Pick<PaperViewport, 'layer' | 'plotBorder'>): string {
  const own = vp.layer && (vp.layer.toUpperCase() === 'DEFPOINTS' || doc.layers.some((l) => l.name.toLowerCase() === vp.layer!.toLowerCase()))
    ? vp.layer : undefined;
  if (viewportPrintsBorder(doc, vp)) return own ?? '0';
  return own && isNonPrintingLayerName(doc, own) ? own : 'DEFPOINTS';
}

/** The drawing with a DEFPOINTS layer (not printing) when a viewport frame needs one in a DXF or DWG file. */
export function withViewportBorderLayer<T extends Pick<CadDocument, 'layers' | 'layouts'>>(doc: T): T {
  if (doc.layers.some((l) => l.name.toUpperCase() === 'DEFPOINTS')) return doc;
  const needs = (doc.layouts ?? []).some((l) => (l.viewports ?? []).some((vp) => viewportFileLayer(doc, vp) === 'DEFPOINTS'));
  if (!needs) return doc;
  return {
    ...doc,
    layers: [...doc.layers, { name: 'DEFPOINTS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: false }],
  };
}

/** A viewport read from file data with its frame fields kept only when well-formed (layer text, Print border yes/no). */
export function cleanViewportBorderFields<T extends PaperViewport>(vp: T): T {
  const { layer, plotBorder, ...rest } = vp;
  return {
    ...rest,
    ...(typeof layer === 'string' && layer.trim() ? { layer } : {}),
    ...(typeof plotBorder === 'boolean' ? { plotBorder } : {}),
  } as T;
}

/** Build a new MVIEW viewport for a picked sheet rectangle, centred on the current model view. */
export function createViewportFromRect(
  rect: { x: number; y: number; width: number; height: number },
  doc: Pick<CadDocument, 'camera'>,
  scale: number,
): PaperViewport {
  return {
    id: createId('vp'),
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    camera: { ...doc.camera },
    scale: Number.isFinite(scale) && scale >= 0 ? scale : 0,
    locked: false,
    frozenLayers: [],
    // A clean sheet without boxes around each view (skitsemaal-eksport-01): tick Print border to get the frame.
    plotBorder: false,
  };
}

/**
 * Drawing area of a sheet (inside the margin and above the title block) in sheet mm.
 */
export function paperDrawingArea(
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock'>,
): { x: number; y: number; width: number; height: number } {
  const { pw, ph } = paperSheetSizeMm(layout);
  const m = PAPER_SHEET_MARGIN_MM;
  const tb = layout.showTitleBlock ? TITLE_HEIGHT_MM : 0;
  return { x: m + 2, y: m + tb + 2, width: pw - 2 * m - 4, height: ph - 2 * m - tb - 4 };
}

/** The strip Desk2D's own title block covers on a sheet, in sheet mm (origin at the paper's lower left). */
export function titleBlockZoneMm(layout: Pick<LayoutConfig, 'paperSize' | 'orientation'>): PaperRect {
  const m = PAPER_SHEET_MARGIN_MM;
  return { x: m, y: m, width: paperSheetSizeMm(layout).pw - 2 * m, height: TITLE_HEIGHT_MM };
}

/** `p` (sheet mm) is on Desk2D's own title block where the sheet shows it (also with a Full page margin). */
export function onDesk2dTitleBlock(layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin'>, p: Point2D): boolean {
  if (!layout.showTitleBlock) return false;
  const m = layout.pageMargin === 'full' ? 0 : PAPER_SHEET_MARGIN_MM;
  return p.x >= m && p.x <= paperSheetSizeMm(layout).pw - m && p.y >= m && p.y <= m + TITLE_HEIGHT_MM;
}

/**
 * True when something drawn on the sheet itself (paper space) lies where Desk2D's title block
 * would be printed, typically the customer's own title block. Viewports do not count.
 */
export function sheetHasOwnTitleArea(doc: CadDocument, layout: LayoutConfig): boolean {
  const ents = layout.paperEntities;
  if (!ents?.length) return false;
  // Notes the user wrote in the strip on a sheet with Desk2D's title block switched on are not a title block of its own.
  if (layout.keepTitleBlock && layout.showTitleBlock) return false;
  // The screen asks on every redraw: remember the answer per paper content, blocks and sheet size.
  const key = `${layout.paperSize}|${layout.orientation}`;
  const hit = ownTitleAreaCache.get(ents);
  if (hit && hit.blocks === doc.blocks && hit.layers === doc.layers && hit.key === key) return hit.value;
  const z = titleBlockZoneMm(layout);
  const value = ents.some((e) => {
    const b = entityBBox(e, doc, 0, true, true);
    return b.minX < z.x + z.width && b.maxX > z.x && b.minY < z.y + z.height && b.maxY > z.y;
  });
  ownTitleAreaCache.set(ents, { blocks: doc.blocks, layers: doc.layers, key, value });
  return value;
}
const ownTitleAreaCache = new WeakMap<readonly unknown[], { blocks: unknown; layers: unknown; key: string; value: boolean }>();

// The frame is ink only. It never changes the margin, printable area or scale.
export function sheetPrintsBorder(doc: CadDocument, layout: LayoutConfig): boolean {
  return layout.pageMargin !== 'full' &&
    (layout.showSheetBorder ?? (layout.showTitleBlock || !sheetHasOwnTitleArea(doc, layout)));
}

/**
 * Imported sheets that carry their own content in the title strip start without Desk2D's title
 * block, so it is never printed on top of the customer's. Empty sheets keep the default.
 */
export function applyOwnTitleBlockDefault(doc: CadDocument, layouts: LayoutConfig[]): void {
  for (const l of layouts) if (l.showTitleBlock && sheetHasOwnTitleArea(doc, l)) l.showTitleBlock = false;
}

/** Labels of Desk2D's title block on screen and on paper, in the app language. */
export function titleBlockLabels(lang: AppLanguage = 'en') {
  return {
    title: trUi('DRAWING TITLE', lang, 'titleBlock'),
    number: trUi('DWG NO.', lang, 'titleBlock'),
    author: trUi('AUTHOR', lang, 'titleBlock'),
    scale: trUi('SCALE', lang, 'titleBlock'),
    units: trUi('UNITS', lang, 'titleBlock'),
    sheet: trUi('SHEET', lang, 'titleBlock'),
    date: trUi('DATE', lang, 'titleBlock'),
    rev: trUi('REV', lang, 'titleBlock'),
    material: trUi('MATERIAL', lang, 'titleBlock'),
    asShown: trUi('AS SHOWN', lang, 'titleBlock'),
    fit: trUi('FIT', lang, 'titleBlock'),
    footer: (sheetName: string, page: number, count: number) =>
      formatUi(trUi('Generated by Desk2D - {sheet} - Page {page}/{count}', lang, 'titleBlock'), { sheet: sheetName, page, count }),
  };
}

/**
 * The lines of Desk2D's title block, as fractions of its width (screen, PDF, DWG and DXF use the same). Without a
 * material it is the title block of earlier versions. With one, the title cell gives room for a Material cell of full
 * height between the drawing number and the scale, so the material also fits on A4 portrait.
 */
export function titleBlockColumns(layout: Pick<LayoutConfig, 'material'>): {
  number: number;
  material?: number;
  scale: number;
  sheet: number;
  /** Where the line through the middle runs, from–to (the Material cell has none). */
  middle: Array<[number, number]>;
} {
  if (!titleBlockMaterial(layout)) return { number: 0.48, scale: 0.72, sheet: 0.88, middle: [[0.48, 1]] };
  return { number: 0.36, material: 0.56, scale: 0.72, sheet: 0.88, middle: [[0.36, 0.56], [0.72, 1]] };
}

/** The material the title block shows (one line), or '' for none. */
export function titleBlockMaterial(layout: Pick<LayoutConfig, 'material'>): string {
  return (layout.material ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The revision as the title block shows it after its REV label: a leading "Rev", "Rev.", "Revision" or the label
 * itself is left out, so "Rev A" is printed "REV A" and not "REV Rev A". The field keeps what the user typed.
 */
export function revisionValue(raw: string | undefined, revLabel = 'REV'): string {
  const value = (raw ?? '').trim();
  const words = ['revision', 'rev', 'rew', ...(revLabel.trim() ? [escapeRe(revLabel.trim())] : [])];
  const m = new RegExp(`^(?:${words.join('|')})(?:\\s*[.:]\\s*|\\s+|(?=\\d))`, 'i').exec(value);
  return m && value.length > m[0].length ? value.slice(m[0].length).trim() : value;
}

/** Width of bold Helvetica text in em, rounded up per letter, so a fitted text never runs out of its cell. */
function boldWidthEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    em += /[ÆŒæœ]/.test(ch) ? 1 : /[MWmw@%]/.test(ch) ? 0.95 : /[A-ZÀ-Ý&]/.test(ch) ? 0.78
      : /[\s.,:;'!|ijlft()[\]\-/]/.test(ch) ? 0.34 : 0.62;
  }
  return em;
}

/** Splits text into lines no wider than `room` pt at `sizePt`; a word longer than a line is split. */
function wrapBold(text: string, room: number, sizePt: number): string[] {
  const fits = (s: string) => boldWidthEm(s) * sizePt <= room;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) { line = next; continue; }
    if (line) lines.push(line);
    let rest = word;
    while (!fits(rest) && rest.length > 1) {
      let n = rest.length - 1;
      while (n > 1 && !fits(rest.slice(0, n))) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A material in its cell: one line at 9 pt when it fits, otherwise two lines and smaller letters, then more lines (not
 * below 5.5 pt), and as a last resort the end is cut with »…«. It never runs into the cells next to it (User Test R1 #3).
 */
function fitMaterial(text: string, room: number, bottom: number, top: number, centre: number) {
  const tries: Array<[number, number]> = [[9, 1], [9, 2], [8, 2], [7, 2], [6.5, 2], [7, 9], [6.5, 9], [6, 9], [5.5, 9]];
  for (const [sizePt, most] of tries) {
    const lineHeight = sizePt * 1.15;
    const cap = sizePt * 0.72;
    const maxLines = Math.min(most, Math.max(1, Math.floor((top - bottom - cap) / lineHeight) + 1));
    let lines = wrapBold(text, room, sizePt);
    if (lines.length > maxLines) {
      if (sizePt > 5.5) continue;
      // Only the last try (5.5 pt, as many lines as the cell holds) gets here.
      lines = lines.slice(0, maxLines);
      let last = lines[maxLines - 1];
      while (last && boldWidthEm(`${last}…`) * sizePt > room) last = last.slice(0, -1);
      lines[maxLines - 1] = `${last.trimEnd()}…`;
    }
    let firstBaseline = centre - cap / 2 + ((lines.length - 1) * lineHeight) / 2;
    firstBaseline = Math.min(firstBaseline, top - cap);
    firstBaseline = Math.max(firstBaseline, bottom + (lines.length - 1) * lineHeight);
    return { lines, sizePt, lineHeight, firstBaseline };
  }
  return { lines: [text], sizePt: 5.5, lineHeight: 0, firstBaseline: centre };
}

/** One text of Desk2D's title block: position of its baseline start in pt from the page's lower left corner, size in pt. */
export interface TitleBlockText {
  x: number;
  y: number;
  text: string;
  sizePt: number;
  bold: boolean;
  /** A field label (small), a field value, the drawing title, or the footer line. */
  role: 'label' | 'value' | 'title' | 'footer';
}

const PT_PER_MM = 72 / 25.4;

/**
 * Every text of Desk2D's title block, as the PDF prints it (Helvetica at `sizePt`). The sheet on the canvas draws the
 * same list at the same place, with capitals as tall as the PDF's (sizePt × Helvetica's cap height), so the title
 * block on screen is the one on paper.
 */
export function titleBlockTexts(
  doc: Pick<CadDocument, 'name' | 'settings'> & Partial<Pick<CadDocument, 'layouts'>>,
  layout: LayoutConfig,
  pageWidthPt: number,
  footer: string,
  lang: AppLanguage = 'en',
  today = new Date().toISOString().slice(0, 10),
  setPosition?: string,
): TitleBlockText[] {
  const L = titleBlockLabels(lang);
  const margin = layout.pageMargin === 'full' ? 0 : PAPER_SHEET_MARGIN_MM * PT_PER_MM;
  const y = margin;
  const w = pageWidthPt - 2 * margin;
  const h = TITLE_HEIGHT_MM * PT_PER_MM;
  const cols = titleBlockColumns(layout);
  const col1 = margin + w * cols.number;
  const col2 = margin + w * cols.scale;
  const col3 = margin + w * cols.sheet;
  const titleText = resolveSheetTitle(layout, doc.name);
  // Old drawings may still carry the demo author/number/revision; never print them.
  const fields = clearDemoTitleFields(layout);
  const maxTitlePt = Math.max(40, col1 - (margin + 8) - 8);
  const estTitleW = Math.max(1, titleText.length) * 13 * 0.6;
  const fittedTitlePt = estTitleW > maxTitlePt ? Math.max(6.5, 13 * (maxTitlePt / estTitleW)) : 13;
  const t = (x: number, ty: number, text: string, sizePt: number, role: TitleBlockText['role'], bold = false): TitleBlockText =>
    ({ x, y: ty, text, sizePt, bold, role });
  const revision = revisionValue(fields.revision, L.rev);
  // Sheet position belongs to the drawing, even when only a subset is printed.
  const index = doc.layouts?.findIndex(l => l.id === layout.id) ?? -1;
  const position = setPosition ?? (index >= 0 && doc.layouts ? `${index + 1}/${doc.layouts.length}` : '');
  const sheetLabel = layout.sheetFraction && position
    ? `${L.sheet} ${position}`
    : index >= 0 && doc.layouts && doc.layouts.length > 1
      ? formatUi(trUi('{sheet} {number} of {total}', lang, 'titleBlock'),
        { sheet: L.sheet, number: index + 1, total: doc.layouts.length })
      : L.sheet;
  const material = titleBlockMaterial(layout);
  const materialTexts: TitleBlockText[] = [];
  if (material && cols.material !== undefined) {
    const colM = margin + w * cols.material;
    const fit = fitMaterial(material, col2 - colM - 12, y + 3, y + h - 12, y + h * 0.5 - 0.76);
    materialTexts.push(
      t(colM + 6, y + h - 10, L.material, 5.5, 'label'),
      ...fit.lines.map((line, i) => t(colM + 6, fit.firstBaseline - i * fit.lineHeight, line, fit.sizePt, 'value', true)),
    );
  }
  return [
    t(margin + 8, y + h - 13, L.title, 6, 'label'),
    t(margin + 8, y + 12, titleText, fittedTitlePt, 'title', true),
    t(margin + 8, y + 3, footer, 5.5, 'footer'),
    t(col1 + 6, y + h - 10, L.number, 5.5, 'label'),
    t(col1 + 6, y + h * 0.5 + 4, fields.drawingNumber || '', 9, 'value', true),
    t(col1 + 6, y + h * 0.5 - 9, L.author, 5.5, 'label'),
    t(col1 + 6, y + 5, fields.author || '', 8, 'value'),
    ...materialTexts,
    t(col2 + 6, y + h - 10, L.scale, 5.5, 'label'),
    t(col2 + 6, y + h * 0.5 + 4, sheetScaleLabel(layout, lang), 9, 'value', true),
    t(col2 + 6, y + h * 0.5 - 9, L.units, 5.5, 'label'),
    t(col2 + 6, y + 5, doc.settings.units.toUpperCase(), 8, 'value'),
    t(col3 + 6, y + h - 10, sheetLabel, 5.5, 'label'),
    t(col3 + 6, y + h * 0.5 + 4, revision ? `${layout.paperSize} ${L.rev} ${revision}` : layout.paperSize, 8.5, 'value', true),
    t(col3 + 6, y + h * 0.5 - 9, L.date, 5.5, 'label'),
    t(col3 + 6, y + 5, today, 7.5, 'value'),
  ];
}

/** Reserve the title strip when plotting a rectangular Fit viewport from a full-page layout.
 * Fixed scales, custom clipping and the editable viewport itself are left untouched. */
export function fitPlotViewport(layout: LayoutConfig, vp: PaperViewport, titleHeightMm = TITLE_HEIGHT_MM): PaperViewport {
  if (!layout.showTitleBlock || vp.scale > 0 || vp.clipPolygon?.length) return vp;
  const margin = layout.pageMargin === 'full' ? 0 : PAPER_SHEET_MARGIN_MM;
  const bottom = margin + titleHeightMm + 2;
  const top = vp.y + vp.height;
  if (vp.y >= bottom || top <= bottom) return vp;
  return { ...vp, y: bottom, height: top - bottom };
}

/**
 * Re-tile `count` viewports so they fill the WHOLE drawing area (1 = full sheet, 2 = side by side,
 * 3–4 = 2×2, 5–6 = 3×2 …). Fixes the old fixed 2×2 grid that left the lower half of the sheet empty.
 */
export function autoTileViewportRects(
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock'>,
  count: number,
  gapMm = 6,
): Array<{ x: number; y: number; width: number; height: number }> {
  return tileRect(paperDrawingArea(layout), count, gapMm);
}

/** Tile `count` cells over `area` (1 = full, 2 = side by side, then a near-square grid). */
export function tileRect(area: PaperRect, count: number, gapMm = 6): PaperRect[] {
  if (count <= 0) return [];
  const cols = count === 1 ? 1 : count === 2 ? 2 : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const cellW = (area.width - gapMm * (cols - 1)) / cols;
  const cellH = (area.height - gapMm * (rows - 1)) / rows;
  const out: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols); // row 0 = top
    out.push({
      x: Math.round((area.x + col * (cellW + gapMm)) * 10) / 10,
      y: Math.round((area.y + (rows - 1 - row) * (cellH + gapMm)) * 10) / 10,
      width: Math.round(cellW * 10) / 10,
      height: Math.round(cellH * 10) / 10,
    });
  }
  return out;
}

/**
 * True when `name` cannot be given to a sheet: another sheet has it (case and spaces at the ends ignored, as a tab
 * shows it), or it is "Model" or one of the `reserved` names (the Model tab as it is shown in the app language).
 */
export function sheetNameTaken(
  layouts: readonly Pick<LayoutConfig, 'id' | 'name'>[],
  name: string,
  exceptId?: string,
  reserved: readonly string[] = [],
): boolean {
  const key = name.trim().toUpperCase();
  if (key === 'MODEL' || reserved.some((r) => r.trim().toUpperCase() === key)) return true;
  return layouts.some((l) => l.id !== exceptId && l.name.trim().toUpperCase() === key);
}

/** The automatic name of a new sheet ("Sheet 3 (A3)"): the first number from `count + 1` that no sheet has yet. */
export function nextSheetName(
  layouts: readonly Pick<LayoutConfig, 'id' | 'name'>[],
  word: string,
  paperSize: string,
  reserved: readonly string[] = [],
): string {
  for (let n = layouts.length + 1; ; n++) {
    const name = `${word} ${n} (${paperSize})`;
    if (!sheetNameTaken(layouts, name, undefined, reserved)) return name;
  }
}

export function newPaperSheet(doc: CadDocument, lang: AppLanguage, options: {
  paperSize?: LayoutConfig['paperSize']; orientation?: LayoutConfig['orientation']; name?: string; withViewport?: boolean;
} = {}): LayoutConfig {
  const paperSize = options.paperSize ?? (doc.settings.units === 'in' || doc.settings.units === 'ft' ? 'ArchD' : 'A3');
  const name = options.name || nextSheetName(doc.layouts, trUi('Sheet', lang), paperSize);
  const sheet: LayoutConfig = {
    id: createId('layout'), name, autoName: !options.name, paperSize, orientation: options.orientation ?? 'landscape',
    scale: 0, monochrome: false, showTitleBlock: true, title: '', author: '', drawingNumber: '', revision: '',
  };
  if (options.withViewport) sheet.viewports = [createViewportFromRect(paperDrawingArea(sheet), doc, 0)];
  return sheet;
}

export const DEFAULT_LAYOUT_TITLE = 'UNTITLED DRAWING';
const DEFAULT_LAYOUT_NAME_RE = /^layout\s*\d+(\s*\([^)]*\))?$/i;

/** True when the layout name is one of Desk2D's auto names ("Layout 1 (A3)", "Layout2" …). */
export function isDefaultLayoutName(name: string): boolean {
  return DEFAULT_LAYOUT_NAME_RE.test(name.trim());
}

/**
 * An auto-named sheet carries its paper size in the name ("Layout 1 (A3)"). When the sheet is
 * printed on another paper size, the name follows it ("Layout 1 (A4)") so the PDF footer and the
 * sheet tab never claim the wrong sheet. A name the user typed is returned unchanged.
 */
export function automaticSheetWord(name: string, automatic = true): string | undefined {
  if (!automatic) return undefined;
  // Old drawings have no provenance flag. Match only the historical localized generators.
  const m = /^(Layout)\s*\d+\s*\(([^)]*)\)$/i.exec(name.trim())
    ?? /^(Sheet|Ark|Plan|Plano|Feuille|Foglio|Blad|Arkusz|Folha|Pafta|图纸) [1-9]\d* \(([^)]+)\)$/.exec(name);
  return m && Object.hasOwn(PAPER_SIZES_MM, m[2].trim()) ? m[1] : undefined;
}

export function autoLayoutNameForPaper(name: string, paperSize: string, automatic = true): string {
  return automaticSheetWord(name, automatic) ? name.trim().replace(/\([^)]*\)$/, '(' + paperSize + ')') : name;
}

/** Never leave a stale suffix when the resized name is taken. */
export function resizedSheetName(layout: LayoutConfig, size: string, layouts: readonly LayoutConfig[]): string {
  const name = autoLayoutNameForPaper(layout.name, size, layout.autoName);
  if (name === layout.name || !sheetNameTaken(layouts, name, layout.id)) return name;
  return nextSheetName(layouts, automaticSheetWord(name)!, size);
}

/** Demo title-block values older Desk2D versions wrote into every new or imported sheet. */
const DEMO_AUTHORS = new Set(['Desk2D User', 'Desk2D']);

/**
 * Title-block fields without Desk2D's old demo text: a sheet whose author is still the demo
 * author ("Desk2D User") gets an empty author, and its untouched demo drawing number
 * ("DWG-001" …) and revision "A" are cleared with it. Fields the user changed stay as they are.
 */
export function clearDemoTitleFields<T extends Pick<LayoutConfig, 'author' | 'drawingNumber' | 'revision'>>(layout: T): T {
  if (!DEMO_AUTHORS.has((layout.author ?? '').trim())) return layout;
  return {
    ...layout,
    author: '',
    drawingNumber: /^DWG-\d{3}$/.test((layout.drawingNumber ?? '').trim()) ? '' : layout.drawingNumber,
    revision: (layout.revision ?? '').trim() === 'A' ? '' : layout.revision,
  };
}

/**
 * True for an untouched auto-created sheet (Desk2D adds "Layout 1 (A3)" + "Layout 2 (A4)" to every
 * new or imported drawing): default name & title, no viewports and nothing drawn on the paper.
 */
export function isPristineDefaultLayout(layout: LayoutConfig): boolean {
  // Page Setup edits (paper size/orientation/scale/drawing no./revision/author/title block) make it "yours".
  const sizeInName = layout.name.match(/\(([^)]+)\)/)?.[1];
  return (
    layout.autoName === undefined && isDefaultLayoutName(layout.name) &&
    (!layout.title || (layout.title === DEFAULT_LAYOUT_TITLE && layout.autoTitle !== '')) &&
    (layout.viewports?.length ?? 0) === 0 &&
    (layout.paperEntities?.length ?? 0) === 0 &&
    (!sizeInName || sizeInName === layout.paperSize) &&
    // The name follows the paper (autoLayoutNameForPaper), so a resized auto sheet is still "yours".
    (layout.id === 'layout-1' ? ['A3', 'ArchD'].includes(layout.paperSize) : layout.id === 'layout-2' ? ['A4', 'Letter'].includes(layout.paperSize) : true) &&
    layout.orientation === 'landscape' &&
    (layout.scale ?? 0) === 0 &&
    layout.showTitleBlock !== false &&
    !layout.sheetFraction &&
    !layout.material &&
    (!layout.drawingNumber || layout.drawingNumber === defaultDrawingNumber(layout.id)) &&
    (!layout.revision || layout.revision === 'A') &&
    (!layout.author || layout.author === 'Desk2D User') &&
    !layout.plotStyleName &&
    // Desk2D's own defaults: "Layout 1" in colour; "Layout 2" in colour now and in black and white in drawings saved
    // before (ark-sorthvid-standard). Saved sheets keep their value, and both are still the untouched default.
    (layout.id === 'layout-1' ? !layout.monochrome : true)
  );
}

/** The drawing number Desk2D gives its own auto-created sheets (a renumbered sheet is the user's). */
function defaultDrawingNumber(layoutId: string): string | null {
  return layoutId === 'layout-1' ? 'DWG-001' : layoutId === 'layout-2' ? 'DWG-002' : null;
}

/** Viewports whose frame reaches outside the paper (e.g. after switching to portrait or a smaller size). */
export function viewportsOffPaper(layout: LayoutConfig): PaperViewport[] {
  const { pw, ph } = paperSheetSizeMm(layout);
  const eps = 0.01;
  return (layout.viewports ?? []).filter((v) => v.x < -eps || v.y < -eps || v.x + v.width > pw + eps || v.y + v.height > ph + eps);
}

/** Strip a known CAD extension from a file or drawing name. */
export function drawingBaseName(name: string): string {
  return name.replace(/\.(dwg|dxf|f2d|dwt|f2dt|json)$/i, '').trim() || 'Drawing';
}

const AUTO_PARSER_TITLE = 'Imported_DXF';

/** True when a sheet title stored in file metadata was explicitly entered by the user (not an automatic filename/placeholder). */
export function isStoredUserSheetTitle(title: unknown, autoTitle?: unknown): boolean {
  const t = typeof title === 'string' ? title.trim() : '';
  const a = typeof autoTitle === 'string' ? autoTitle.trim() : '';
  return Boolean(t) && t !== a && (autoTitle === '' || (t !== DEFAULT_LAYOUT_TITLE && t !== AUTO_PARSER_TITLE));
}

/** An explicit empty marker distinguishes a typed legacy placeholder from an untouched one. */
export function typedSheetTitle(title: string): Pick<LayoutConfig, 'title' | 'autoTitle'> {
  return { title, autoTitle: title.trim() && !isStoredUserSheetTitle(title) ? '' : undefined };
}

/**
 * Human sheet title for title blocks & sheet lists: an explicit title wins, then a user-given
 * sheet name, then the drawing name (never the placeholder "UNTITLED DRAWING").
 */
export function resolveSheetTitle(layout: LayoutConfig, drawingName: string): string {
  if (isStoredUserSheetTitle(layout.title, layout.autoTitle)) return layout.title;
  const name = layout.name?.trim();
  if (name && (layout.autoName === false || (name !== 'Model' && !isDefaultLayoutName(name) && !automaticSheetWord(name)))) {
    return layout.name;
  }
  return drawingBaseName(drawingName);
}

/** Text shown in the title block on screen and on paper. */
export function sheetScaleLabel(layout: LayoutConfig, lang: AppLanguage = 'en'): string {
  const first = layout.viewports?.length ? layout.viewports[0].scale : layout.scale;
  if (layout.viewports?.some((viewport) => viewport.scale !== first)) return titleBlockLabels(lang).asShown;
  return formatDrawingScale(first, titleBlockLabels(lang).fit);
}

/** Human-readable list of viewport scales for the PDF dialog when a sheet uses viewports (never shows "0"). */
export function viewportScalesSummary(layout: Pick<LayoutConfig, 'viewports'>, lang: AppLanguage = 'en'): string {
  const vps = layout.viewports ?? [];
  if (vps.length === 0) return '';
  const fit = trUi('Fit', lang);
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const vp of vps) {
    const label = formatDrawingScale(vp.scale, fit);
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.join(', ');
}

/** A model-only drawing can be printed on one temporary sheet without changing the drawing. */
export function paperLayoutsForPublishing(doc: CadDocument): LayoutConfig[] {
  return doc.layouts.length > 0 ? doc.layouts : [createDefaultLayouts(doc.settings.units)[0]];
}

// A border choice selects the sheet for publishing without changing automatic paper, scale or title suggestions.
export function isUntouchedPublishSheet(layout: LayoutConfig): boolean {
  return layout.showSheetBorder === undefined && isPristineDefaultLayout(layout);
}

/**
 * Layouts that should be published by default: every sheet the user created or edited. When ALL
 * sheets are untouched auto-sheets, only the first is kept (one page showing the model).
 */
export function defaultPublishLayouts(layouts: readonly LayoutConfig[]): LayoutConfig[] {
  const edited = layouts.filter((l) => !isUntouchedPublishSheet(l));
  if (edited.length > 0) return edited;
  return layouts.length > 0 ? [layouts[0]] : [];
}

/**
 * One "hidden in this viewport" state for VPLAYER and the VP Freeze panel: a layer is hidden when it is
 * VP-frozen or its viewport override says `visible: false`.
 */
export function isLayerHiddenInViewport(vp: PaperViewport, layerName: string): boolean {
  const key = layerName.toLowerCase();
  if ((vp.frozenLayers ?? []).some((n) => n.toLowerCase() === key)) return true;
  const ov = Object.entries(vp.layerOverrides ?? {}).find(([n]) => n.toLowerCase() === key)?.[1];
  return ov?.visible === false || ov?.frozen === true;
}

/**
 * Hide/show a layer in one viewport. Hiding uses VP Freeze (`frozenLayers`, honoured by the canvas and the
 * PDF); showing clears the freeze AND any `visible: false` / `frozen: true` override while keeping colour overrides.
 */
export function setLayerHiddenInViewport(vp: PaperViewport, layerName: string, hidden: boolean): PaperViewport {
  const key = layerName.toLowerCase();
  const frozen = (vp.frozenLayers ?? []).filter((n) => n.toLowerCase() !== key);
  let layerOverrides = vp.layerOverrides;
  if (layerOverrides) {
    const next: NonNullable<PaperViewport['layerOverrides']> = Object.assign(Object.create(null), layerOverrides);
    for (const n of Object.keys(next)) {
      if (n.toLowerCase() !== key) continue;
      const { visible: _visible, frozen: _frozen, ...rest } = next[n];
      if (Object.keys(rest).length === 0) delete next[n];
      else next[n] = rest;
    }
    layerOverrides = next;
  }
  return { ...vp, frozenLayers: hidden ? [...frozen, layerName] : frozen, ...(layerOverrides ? { layerOverrides } : {}) };
}

/**
 * Auto-arrange: tile the UNLOCKED viewports over the drawing area without covering locked ones (which
 * stay put) and move/scale each viewport's clip polygon together with its frame.
 */
export function arrangeViewports(layout: LayoutConfig, gapMm = 6): PaperViewport[] | null {
  const all = layout.viewports ?? [];
  const locked = all.filter((v) => v.locked);
  const free = all.filter((v) => !v.locked);
  const overlaps = (a: PaperRect, b: PaperRect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  // Try grids with more and more cells until every unlocked viewport gets a cell that is clear of all
  // locked frames. Locked viewports never move and are never covered; null = no room (caller explains).
  let rects: PaperRect[] | null = null;
  for (let cells = free.length; cells <= Math.max(free.length, 1) + locked.length * 4 + 4; cells++) {
    const clear = autoTileViewportRects(layout, cells, gapMm).filter((r) => !locked.some((l) => overlaps(r, l)));
    if (clear.length >= free.length) {
      rects = clear.slice(0, free.length);
      break;
    }
  }
  if (!rects && locked.length > 0) {
    // Fallback: the largest clear strip beside/above/below a locked frame (e.g. both sides of a
    // full-height locked viewport in the middle of the sheet).
    const area = paperDrawingArea(layout);
    const candidates: PaperRect[] = [];
    for (const l of locked) {
      candidates.push(
        { x: area.x, y: area.y, width: l.x - gapMm - area.x, height: area.height },
        { x: l.x + l.width + gapMm, y: area.y, width: area.x + area.width - (l.x + l.width + gapMm), height: area.height },
        { x: area.x, y: area.y, width: area.width, height: l.y - gapMm - area.y },
        { x: area.x, y: l.y + l.height + gapMm, width: area.width, height: area.y + area.height - (l.y + l.height + gapMm) },
      );
    }
    const usable = candidates
      .filter((c) => c.width >= 20 && c.height >= 20 && !locked.some((l) => overlaps(c, l)))
      .sort((a, b) => b.width * b.height - a.width * a.height);
    // In each strip try the normal grid, then one column (stacked), then one row.
    const strip = (r: PaperRect, n: number, vertical: boolean): PaperRect[] => {
      const along = vertical ? r.height : r.width;
      const size = (along - gapMm * (n - 1)) / n;
      return Array.from({ length: n }, (_, i) =>
        vertical
          ? { x: r.x, y: r.y + i * (size + gapMm), width: r.width, height: size }
          : { x: r.x + i * (size + gapMm), y: r.y, width: size, height: r.height },
      );
    };
    search: for (const region of usable) {
      for (const cells of [tileRect(region, free.length, gapMm), strip(region, free.length, true), strip(region, free.length, false)]) {
        if (cells.every((c) => c.width >= 15 && c.height >= 15)) {
          rects = cells;
          break search;
        }
      }
    }
  }
  if (!rects) return null;
  let k = 0;
  return all.map((v) => {
    if (v.locked) return v;
    const r = rects![k++];
    if (!r) return v;
    const sx = v.width > 0 ? r.width / v.width : 1;
    const sy = v.height > 0 ? r.height / v.height : 1;
    const clipPolygon = v.clipPolygon?.map((p) => ({ x: r.x + (p.x - v.x) * sx, y: r.y + (p.y - v.y) * sy }));
    return { ...v, ...r, ...(clipPolygon ? { clipPolygon } : {}) };
  });
}
