import { atPaperHeight, validPaperHeight } from '@core/paperHeight';
/**
 * Printed size of dimension text and arrowheads for a plot scale (PDF / plot pre-check).
 *
 * A dimension is drawn in model units: its text is `textHeight × (dimScale ?? style.scale)` model
 * units high, exactly as the PDF exporter draws it. On paper at 1:N that becomes
 * `height × mmPerUnit / N` millimetres. Desk2D's default ISO-25 style (text 10, arrow 6, scale 1, mm)
 * therefore prints 0.2 mm text at 1:50 and 0.1 mm at 1:100.
 *
 * Limits (documented in the plot dialog tooltip and in the tests):
 * - ISO 3098-1 lettering: the smallest nominal height is h = 1.8 mm. Text below that is not
 *   reliably legible on paper, so the pre-check warns below 1.8 mm.
 * - ISO 129-1 sizes the dimension-line terminations (arrowheads, ticks, dots) with the
 *   lettering, so arrowheads use the same 1.8 mm floor.
 * - The one-click fix aims at h = 2.5 mm text (the usual ISO 129-1 / ISO 3098 size for
 *   dimensions on A4–A1 sheets) while keeping arrowheads at or above 1.8 mm, rounded up to a
 *   whole overall scale (DIMSCALE) so the value is easy to read back in the style dialog.
 *
 * Pure functions only (no DOM, no React).
 */
import { formatDrawingScale, parseDrawingScale } from './drawingScale';
import { inspectNotes, resizeNote, type PlotNotes } from './plotText';
import { scaledTextSettings, upsertDimStyle } from './annotationOps';
import { getLayer } from './colors';
import { entityBBox, resolveDimStyle } from './entityOps';
import { isEntityPlotted, plotExtents } from './plotExtents';
import { viewportDocument } from './xrefLayerTable';
import { resolvePlotArea } from './plotArea';
import { computeViewportModelTransform, docUnitToMm, fitPlotViewport, normalizeViewportTwistRad, viewportModelCullBounds, viewportModelToPaperMm, type ViewportModelTransform } from './paperSheet';
import { bboxCenter, bboxSize, emptyBBox, isBBoxValid, polygonArea, type BBox, type Point2D } from '@geom/index';
import { type CadDocument, type CadEntity, type DimStyle, type DimensionEntity, type LayoutConfig, PAPER_SIZES_MM, type PaperViewport, type PlotAreaChoice } from './types';
import { clipPolygonToRect, effectiveViewportPaperPolys, inspectSingleViewport, isViewportUnusableForDimScale } from './viewportSheetCheck';

/** ISO 3098-1 smallest nominal lettering height (mm). Below this the pre-check warns. */
export const MIN_PRINTED_DIM_TEXT_MM = 1.8;
/** Arrowheads/ticks follow the lettering (ISO 129-1); same floor (mm). */
export const MIN_PRINTED_DIM_ARROW_MM = 1.8;
/** Upper bound for printed dimension text on paper (mm). Above this the pre-check warns. */
export const MAX_PRINTED_DIM_TEXT_MM = 8;
/** Upper bound for printed dimension arrowheads/ticks on paper (mm). */
export const MAX_PRINTED_DIM_ARROW_MM = 8;
/** Text height the one-click fix aims for (mm). */
export const TARGET_PRINTED_DIM_TEXT_MM = 2.5;
/** Never let an unusually small arrow ratio blow up overall scale so text exceeds this height (mm). */
const MAX_SCALE_TEXT_MM = 5.0;

const EPS = 1e-6;
/** Same sheet margins as the PDF exporter (10 mm border, 22 mm title block). */
const SHEET_MARGIN_MM = 10;
const TITLE_BLOCK_MM = 22;

export function docMmPerUnit(doc: CadDocument): number {
  switch (doc.settings.units) {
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

/** Printed size in mm of one model-unit length at plot scale 1:N. */
export function printedMm(modelLength: number, mmPerUnit: number, scaleDenominator: number): number {
  if (!(scaleDenominator > 0) || !Number.isFinite(modelLength)) return 0;
  return (modelLength * mmPerUnit) / scaleDenominator;
}

function roundNicePositive(value: number, mode: 'up' | 'nearest'): number {
  if (!(value > 0) || !Number.isFinite(value)) return 1;
  if (mode === 'up') {
    if (value >= 1) return Math.ceil(value - 1e-9);
    const mag = Math.pow(10, Math.floor(Math.log10(value)) - 1);
    return Number((Math.ceil(value / mag - 1e-9) * mag).toPrecision(3));
  }
  if (value >= 1) return Math.max(1, Math.round(value));
  const mag = Math.pow(10, Math.floor(Math.log10(value)) - 1);
  return Number((Math.round(value / mag) * mag).toPrecision(3));
}

/**
 * Smallest whole overall dimension scale that prints `style` text at ≥ 2.5 mm and arrowheads at
 * ≥ 1.8 mm on paper at 1:N. Returns null when the style has no text and no arrows to size.
 */
export function legibleDimScaleFactor(
  style: Pick<DimStyle, 'textHeight' | 'arrowSize'>,
  mmPerUnit: number,
  scaleDenominator: number,
): number | null {
  if (!(scaleDenominator > 0) || !(mmPerUnit > 0)) return null;
  const textNeed = style.textHeight > 0 ? (TARGET_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.textHeight * mmPerUnit) : null;
  const arrowNeed = style.arrowSize > 0 ? (MIN_PRINTED_DIM_ARROW_MM * scaleDenominator) / (style.arrowSize * mmPerUnit) : null;
  if (textNeed === null && arrowNeed === null) return null;
  if (textNeed !== null && arrowNeed !== null) {
    // Only let arrowheads raise overall scale if text stays within a sensible cap; otherwise arrows are resized alone.
    const combined = Math.max(1, Math.ceil(Math.max(textNeed, arrowNeed) - 1e-9));
    if (printedMm(style.textHeight * combined, mmPerUnit, scaleDenominator) <= MAX_SCALE_TEXT_MM + EPS) {
      return combined;
    }
    return Math.max(1, Math.ceil(textNeed - 1e-9));
  }
  const single = textNeed ?? arrowNeed!;
  return Math.max(1, Math.ceil(single - 1e-9));
}

function lowerFrozenSet(frozenLayers?: readonly string[]): ReadonlySet<string> | undefined {
  if (!frozenLayers || frozenLayers.length === 0) return undefined;
  return new Set(frozenLayers.map((l) => l.toLowerCase()));
}

function legibleDimScaleFactorUp(
  style: Pick<DimStyle, 'textHeight' | 'arrowSize'>,
  mmPerUnit: number,
  scaleDenominator: number,
): number | null {
  if (!(scaleDenominator > 0) || !(mmPerUnit > 0)) return null;
  const needs: number[] = [];
  if (style.textHeight > 0) needs.push((TARGET_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.textHeight * mmPerUnit));
  if (style.arrowSize > 0) needs.push((MIN_PRINTED_DIM_ARROW_MM * scaleDenominator) / (style.arrowSize * mmPerUnit));
  if (!needs.length) return null;
  const raw = Math.max(...needs);
  if (raw >= 1) return Math.ceil(raw - 1e-9);
  return Math.max(1e-4, roundNicePositive(raw, 'up'));
}

/**
 * Overall dimension scale that scales down overly large dimensions so text prints near 2.5 mm
 * (staying within [1.8, 8] mm for both text and arrows where possible).
 */
export function legibleDimScaleFactorDown(
  style: Pick<DimStyle, 'textHeight' | 'arrowSize'>,
  mmPerUnit: number,
  scaleDenominator: number,
): number | null {
  if (!(scaleDenominator > 0) || !(mmPerUnit > 0)) return null;
  const textTarget = style.textHeight > 0 ? (TARGET_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.textHeight * mmPerUnit) : null;
  const arrowTarget = style.arrowSize > 0 ? (TARGET_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.arrowSize * mmPerUnit) : null;
  const maxTextScale = style.textHeight > 0 ? (MAX_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.textHeight * mmPerUnit) : Infinity;
  const maxArrowScale = style.arrowSize > 0 ? (MAX_PRINTED_DIM_ARROW_MM * scaleDenominator) / (style.arrowSize * mmPerUnit) : Infinity;
  const minTextScale = style.textHeight > 0 ? (MIN_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.textHeight * mmPerUnit) : 0;
  const minArrowScale = style.arrowSize > 0 ? (MIN_PRINTED_DIM_ARROW_MM * scaleDenominator) / (style.arrowSize * mmPerUnit) : 0;
  const base = textTarget ?? arrowTarget;
  if (base === null) return null;
  const upperBound = Math.min(maxTextScale, maxArrowScale);
  const lowerBound = Math.max(minTextScale, minArrowScale);
  const ideal = Math.min(upperBound, Math.max(lowerBound <= upperBound ? lowerBound : 0, base));
  let candidate = roundNicePositive(ideal, 'nearest');
  if (candidate > upperBound + EPS) {
    candidate = ideal >= 1 ? Math.max(1, Math.floor(upperBound)) : Number((upperBound * 0.95).toPrecision(2));
  }
  if (lowerBound <= upperBound && candidate < lowerBound - EPS) {
    candidate = roundNicePositive(lowerBound, 'up');
    if (candidate > upperBound + EPS) candidate = Number(((lowerBound + upperBound) * 0.5).toPrecision(2));
  }
  return candidate > 0 ? candidate : null;
}

function viewportPlotScale(
  doc: CadDocument,
  layout: LayoutConfig,
  vp: PaperViewport,
): { scale: number; estimated: boolean } | null {
  if (vp.scale > 0) return { scale: vp.scale, estimated: false };
  const plotVp = fitPlotViewport(layout, vp);
  const vpDoc = viewportDocument(doc, plotVp);
  const bb = plotExtents(vpDoc, vpDoc.entities, { frozenLayers: plotVp.frozenLayers }) ?? emptyBBox();
  if (!isBBoxValid(bb) || plotVp.width <= 0 || plotVp.height <= 0) return null;
  const vpt = computeViewportModelTransform(plotVp, vpDoc.settings.units, {
    size: bboxSize(bb),
    center: bboxCenter(bb),
  });
  if (!(vpt.paperMmPerModelUnit > 0)) return null;
  return { scale: docUnitToMm(vpDoc.settings.units) / vpt.paperMmPerModelUnit, estimated: true };
}

/**
 * The plot scale denominators that apply to a sheet: tiled scale, each fixed viewport scale,
 * the sheet scale, or (Fit) an estimate of the fitted scale. `estimated` marks a Fit estimate.
 */
export function plotScalesForLayout(
  doc: CadDocument,
  layout: LayoutConfig,
  plotArea?: PlotAreaChoice,
): Array<{ scale: number; estimated: boolean }> {
  if (layout.tiledPrint) {
    const s = layout.tileScale && layout.tileScale > 0 ? layout.tileScale : 1;
    return [{ scale: s, estimated: false }];
  }
  if (layout.viewports?.length) {
    // Never derive dimension scale suggestions from tiny, empty or off-paper viewports.
    const usable = layout.viewports.filter((vp) => !isViewportUnusableForDimScale(doc, layout, vp));
    if (!usable.length) return [];
    return usable
      .map((vp) => viewportPlotScale(doc, layout, vp))
      .filter((s): s is { scale: number; estimated: boolean } => s !== null);
  }
  if (layout.scale > 0) return [{ scale: layout.scale, estimated: false }];
  const { doc: areaDoc, windowBox } = resolvePlotArea(doc, plotArea);
  const paper = PAPER_SIZES_MM[layout.paperSize] ?? PAPER_SIZES_MM.A3;
  const long = Math.max(paper.width, paper.height);
  const short = Math.min(paper.width, paper.height);
  const w = layout.orientation === 'landscape' ? long : short;
  const h = layout.orientation === 'landscape' ? short : long;
  const isFullPage = layout.pageMargin === 'full';
  const fit = estimateFit(
    areaDoc,
    isFullPage ? w : w - 2 * SHEET_MARGIN_MM - 8 * 25.4 / 72,
    isFullPage ? h - (layout.showTitleBlock ? TITLE_BLOCK_MM : 0) : h - 2 * SHEET_MARGIN_MM - (layout.showTitleBlock ? TITLE_BLOCK_MM : 0) - 8 * 25.4 / 72,
    undefined,
    windowBox,
  );
  return fit ? [fit] : [];
}

/** Fit-to-paper scale as the PDF exporter computes it (90 % of the window, plotted model extents). */
function estimateFit(
  doc: CadDocument,
  widthMm: number,
  heightMm: number,
  viewTwistAngle?: number,
  windowBox?: BBox,
  frozenLayers?: readonly string[],
): { scale: number; estimated: boolean } | null {
  const bb = windowBox ?? plotExtents(doc, doc.entities, { frozenLayers }) ?? emptyBBox();
  if (!isBBoxValid(bb) || widthMm <= 0 || heightMm <= 0) return null;
  const rawW = Math.max(1e-3, bb.maxX - bb.minX);
  const rawH = Math.max(1e-3, bb.maxY - bb.minY);
  const twistRad = normalizeViewportTwistRad(viewTwistAngle);
  const c = twistRad === 0 ? 1 : Math.abs(Math.cos(twistRad));
  const s = twistRad === 0 ? 0 : Math.abs(Math.sin(twistRad));
  const bw = Math.max(1e-3, rawW * c + rawH * s);
  const bh = Math.max(1e-3, rawW * s + rawH * c);
  const mmPerModelUnitOnPaper = Math.min(widthMm / bw, heightMm / bh) * 0.9;
  if (!(mmPerModelUnitOnPaper > 0)) return null;
  return { scale: docMmPerUnit(doc) / mmPerModelUnitOnPaper, estimated: true };
}

export interface DimLegibilityResult {
  notes?: PlotNotes;
  /** Worst plot scale denominator considered, e.g. 50 for 1:50 (1 for dimensions drawn on the sheet itself). */
  scale: number;
  /** True when `scale` is an estimate of Fit to paper. */
  estimated: boolean;
  /** Printed dimensions checked (model space, visible on a printable layer). */
  checked: number;
  /** Dimensions whose text or arrowheads print below the minimum. */
  tooSmall: number;
  /** Dimensions whose text or arrowheads print above the maximum. */
  tooLarge: number;
  /** Whether the warning is for too-small or too-large printed dimensions. */
  status: 'tooSmall' | 'tooLarge';
  /** Worst printed text height among the flagged dimensions (mm). */
  textMm: number;
  /** Worst printed arrowhead size among the flagged dimensions (mm). */
  arrowMm: number;
  /** Overall scale the one-click fix sets, or null. */
  fixFactor: number | null;
  /** 'scale' when text is too small (raises DIMSCALE), 'arrows' when text is already legible and only arrows are small. */
  fixKind: 'scale' | 'arrows' | null;
}

// A caller can replace an entity in the same list (e.g. assigning a fixed paper height).
// Share one snapshot across sheets, and invalidate their measurements when an entry changes.
const dimListCache = new WeakMap<readonly CadEntity[], { snapshot: CadEntity[]; dims: DimensionEntity[] }>();

function modelDims(entities: CadEntity[]): DimensionEntity[] {
  const cached = dimListCache.get(entities);
  if (cached && cached.snapshot.length === entities.length && cached.snapshot.every((e, i) => e === entities[i])) return cached.dims;
  const dims = entities.filter((e): e is DimensionEntity => e.type === 'dimension');
  dimListCache.set(entities, { snapshot: entities.slice(), dims });
  return dims;
}

/**
 * A cheap box round a dimension's own points, wide enough for its text and arrowheads: a dimension whose box
 * misses a viewport's window cannot print there, so its exact outline is not needed. Null for kinds whose lines
 * can reach beyond their points (angular and arc dimensions): those are always measured.
 */
function quickDimBox(dim: DimensionEntity, doc: CadDocument): BBox | null {
  if (dim.dimType !== 'linear' && dim.dimType !== 'aligned' && dim.dimType !== 'radius' && dim.dimType !== 'diameter' && dim.dimType !== 'ordinate') return null;
  const style = resolveDimStyle(dim, doc);
  const f = dim.dimScale ?? style.scale ?? 1;
  const label = Math.max(12, (dim.textOverride ?? '').length + 12);
  const pad = (Math.max(style.textHeight, 0) * label + Math.max(style.arrowSize, 0) * 2 + Math.abs(style.extOffset ?? 0) + Math.abs(style.extExtend ?? 0)) * f;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of [dim.p1, dim.p2, dim.p3, dim.textPos]) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!(minX <= maxX) || !Number.isFinite(pad)) return null;
  // A radius or diameter dimension is drawn across its circle: p1 is the centre, p2 a point on it.
  const r = dim.dimType === 'radius' || dim.dimType === 'diameter' ? Math.hypot(dim.p2.x - dim.p1.x, dim.p2.y - dim.p1.y) : 0;
  return { minX: minX - pad - r, minY: minY - pad - r, maxX: maxX + pad + r, maxY: maxY + pad + r };
}

export interface DimSizing {
  dim: DimensionEntity;
  style: DimStyle;
  factor: number;
  textMm: number;
  arrowMm: number;
  textSmall: boolean;
  arrowSmall: boolean;
  small: boolean;
  large: boolean;
}

function sizeOne(dim: DimensionEntity, doc: CadDocument, scale: number, u: number): DimSizing {
  const style = resolveDimStyle(dim, doc);
  const factor = validPaperHeight(dim.paperHeightMm) && style.textHeight > 0
    ? dim.paperHeightMm * scale / (u * style.textHeight) : dim.dimScale ?? style.scale ?? 1;
  const textMm = style.textHeight > 0 ? printedMm(style.textHeight * factor, u, scale) : Infinity;
  const arrowMm = style.arrowSize > 0 ? printedMm(style.arrowSize * factor, u, scale) : Infinity;
  const textSmall = textMm < MIN_PRINTED_DIM_TEXT_MM - EPS;
  const arrowSmall = arrowMm < MIN_PRINTED_DIM_ARROW_MM - EPS;
  const small = textSmall || arrowSmall;
  const large =
    (Number.isFinite(textMm) && textMm > MAX_PRINTED_DIM_TEXT_MM + EPS) ||
    (Number.isFinite(arrowMm) && arrowMm > MAX_PRINTED_DIM_ARROW_MM + EPS);
  return { dim, style, factor, textMm, arrowMm, textSmall, arrowSmall, small, large };
}

function sizeDims(doc: CadDocument, scale: number, frozenLayers?: ReadonlySet<string>): DimSizing[] {
  const u = docMmPerUnit(doc);
  return modelDims(doc.entities).filter((e) => isEntityPlotted(e, doc, frozenLayers)).map((dim) => sizeOne(dim, doc, scale, u));
}

function neededArrowSizeFor(factor: number, mmPerUnit: number, scaleDenominator: number): number {
  const raw = (MIN_PRINTED_DIM_ARROW_MM * scaleDenominator) / Math.max(EPS, factor * mmPerUnit);
  return Math.ceil(raw * 10 - 1e-9) / 10;
}

function summarizeDimLegibility(
  doc: CadDocument,
  entries: Array<{ scale: number; estimated: boolean; paper?: boolean; sized: DimSizing[] }>,
): DimLegibilityResult | null {
  const checkedIds = new Set<string>();
  const smallEntries: Array<{ scale: number; estimated: boolean; paper?: boolean; s: DimSizing }> = [];
  const largeEntries: Array<{ scale: number; estimated: boolean; paper?: boolean; s: DimSizing }> = [];
  for (const entry of entries) {
    for (const s of entry.sized) {
      checkedIds.add(s.dim.id);
      if (s.small) smallEntries.push({ scale: entry.scale, estimated: entry.estimated, paper: entry.paper, s });
      if (s.large) largeEntries.push({ scale: entry.scale, estimated: entry.estimated, paper: entry.paper, s });
    }
  }
  const u = docMmPerUnit(doc);
  const finite = (v: number) => (Number.isFinite(v) ? v : 0);
  // Dimensions drawn on the sheet print 1:1; internally their scale is the unit size (see sheetDimUses).
  const shownScale = (e: { scale: number; paper?: boolean }) => (e.paper ? 1 : e.scale);

  if (smallEntries.length > 0) {
    const worst = smallEntries.reduce((a, b) => (b.scale > a.scale ? b : a));
    let fixFactor: number | null = null;
    let hasArrowFix = false;
    const smallIds = new Set<string>();
    const largeIds = new Set<string>(largeEntries.map((e) => e.s.dim.id));
    for (const { scale, s } of smallEntries) {
      smallIds.add(s.dim.id);
      if (s.textSmall) {
        const f = legibleFactorForSmallText(s.style, u, scale);
        if (f !== null && f > s.factor + EPS) fixFactor = Math.max(fixFactor ?? 0, f);
      } else if (s.arrowSmall && s.style.arrowSize > 0) {
        hasArrowFix = true;
      }
    }
    const fixKind: 'scale' | 'arrows' | null =
      fixFactor !== null ? 'scale' : hasArrowFix ? 'arrows' : null;
    return {
      scale: shownScale(worst),
      estimated: worst.estimated,
      checked: checkedIds.size,
      tooSmall: smallIds.size,
      tooLarge: largeIds.size,
      status: 'tooSmall',
      textMm: finite(Math.min(...smallEntries.map((e) => e.s.textMm))),
      arrowMm: finite(Math.min(...smallEntries.map((e) => e.s.arrowMm))),
      fixFactor: smallEntries.some(e => e.s.dim.paperHeightMm) ? null : fixFactor,
      fixKind: smallEntries.some(e => e.s.dim.paperHeightMm) ? null : fixKind,
    };
  }

  if (largeEntries.length > 0) {
    const worst = largeEntries.reduce((a, b) => (b.scale < a.scale ? b : a));
    let fixFactor: number | null = null;
    const largeIds = new Set<string>();
    for (const { scale, s } of largeEntries) {
      largeIds.add(s.dim.id);
      const f = legibleDimScaleFactorDown(s.style, u, scale);
      if (f !== null && f < s.factor - EPS) {
        fixFactor = fixFactor === null ? f : Math.min(fixFactor, f);
      }
    }
    const maxFinite = (vals: number[]) => {
      const f = vals.filter(Number.isFinite);
      return f.length ? Math.max(...f) : 0;
    };
    return {
      scale: shownScale(worst),
      estimated: worst.estimated,
      checked: checkedIds.size,
      tooSmall: 0,
      tooLarge: largeIds.size,
      status: 'tooLarge',
      textMm: maxFinite(largeEntries.map((e) => e.s.textMm)),
      arrowMm: maxFinite(largeEntries.map((e) => e.s.arrowMm)),
      fixFactor: largeEntries.some(e => e.s.dim.paperHeightMm) ? null : fixFactor,
      fixKind: fixFactor !== null && !largeEntries.some(e => e.s.dim.paperHeightMm) ? 'scale' : null,
    };
  }

  return null;
}

/** Whole overall scale (or a nice fraction below 1) that prints too-small text at about 2.5 mm. */
function legibleFactorForSmallText(style: DimStyle, u: number, scale: number): number | null {
  const rawTextNeed = style.textHeight > 0 ? (TARGET_PRINTED_DIM_TEXT_MM * scale) / (style.textHeight * u) : null;
  return rawTextNeed !== null && rawTextNeed < 1 ? legibleDimScaleFactorUp(style, u, scale) : legibleDimScaleFactor(style, u, scale);
}

// ---------------------------------------------------------------------------------------------
// What a sheet actually prints (Publish and Plot share this): per viewport only the dimensions
// inside its frame (or clip outline), on layers that print there, at that viewport's scale, plus
// the dimensions drawn on the sheet itself at 1:1.
// ---------------------------------------------------------------------------------------------

/** One dimension as it prints on a sheet at one scale. */
export interface DimUse extends DimSizing {
  /**
   * Plot scale denominator in drawing units. A dimension drawn on the sheet itself prints 1:1 in sheet
   * millimetres; it gets the unit size here (25.4 for inches) so `printedMm` stays one formula.
   */
  scale: number;
  estimated: boolean;
  /** Drawn on the sheet itself (paper space). */
  paper: boolean;
}

function viewportWindow(
  doc: CadDocument,
  layout: LayoutConfig,
  vp: PaperViewport,
): { scale: number; estimated: boolean; t: ViewportModelTransform } | null {
  if (vp.scale > 0) {
    return { scale: vp.scale, estimated: false, t: computeViewportModelTransform(vp, doc.settings.units) };
  }
  const plotVp = fitPlotViewport(layout, vp);
  const vpDoc = viewportDocument(doc, plotVp);
  const bb = plotExtents(vpDoc, vpDoc.entities, { frozenLayers: plotVp.frozenLayers }) ?? emptyBBox();
  if (!isBBoxValid(bb) || plotVp.width <= 0 || plotVp.height <= 0) return null;
  const t = computeViewportModelTransform(plotVp, vpDoc.settings.units, { size: bboxSize(bb), center: bboxCenter(bb) });
  if (!(t.paperMmPerModelUnit > 0)) return null;
  return { scale: docUnitToMm(vpDoc.settings.units) / t.paperMmPerModelUnit, estimated: true, t };
}

/** True when any part of the dimension (lines, arrows or text) falls inside the viewport's visible outline. */
function shownInViewport(bb: BBox, t: ViewportModelTransform, polys: readonly Point2D[][]): boolean {
  if (!isBBoxValid(bb)) return false;
  const corners = [
    viewportModelToPaperMm({ x: bb.minX, y: bb.minY }, t),
    viewportModelToPaperMm({ x: bb.maxX, y: bb.minY }, t),
    viewportModelToPaperMm({ x: bb.maxX, y: bb.maxY }, t),
    viewportModelToPaperMm({ x: bb.minX, y: bb.maxY }, t),
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  // A zero-width dimension box (degenerate) still counts when its line touches the outline.
  const pad = 1e-6;
  for (const poly of polys) {
    const hit = clipPolygonToRect(poly, minX - pad, minY - pad, maxX + pad, maxY + pad);
    if (hit.length >= 3 && polygonArea(hit) > 1e-12) return true;
  }
  return false;
}

// Publish and Plot ask again for the same drawing and sheet (ticking sheets, typing a scale): answer from memory,
// as long as the drawing's entities, layers, units and dimension styles are the very same lists as last time.
interface SheetUsesEntry {
  dims: DimensionEntity[];
  layers: CadDocument['layers'];
  dimStyle: CadDocument['dimStyle'];
  dimStyles: CadDocument['dimStyles'];
  units: CadDocument['settings']['units'];
  uses: DimUse[];
}
const sheetUsesCache = new WeakMap<CadDocument, WeakMap<LayoutConfig, SheetUsesEntry>>();

/** Every dimension that prints on `layout`, once per viewport (and scale) it prints in. */
export function sheetDimUses(doc: CadDocument, layout: LayoutConfig, plotArea?: PlotAreaChoice): DimUse[] {
  if (plotArea) return computeSheetDimUses(doc, layout, plotArea);
  let perDoc = sheetUsesCache.get(doc);
  const hit = perDoc?.get(layout);
  if (
    hit && hit.dims === modelDims(doc.entities) && hit.layers === doc.layers && hit.dimStyle === doc.dimStyle &&
    hit.dimStyles === doc.dimStyles && hit.units === doc.settings.units
  ) return hit.uses;
  const uses = computeSheetDimUses(doc, layout);
  if (!perDoc) sheetUsesCache.set(doc, (perDoc = new WeakMap()));
  perDoc.set(layout, { dims: modelDims(doc.entities), layers: doc.layers, dimStyle: doc.dimStyle, dimStyles: doc.dimStyles, units: doc.settings.units, uses });
  return uses;
}

function computeSheetDimUses(doc: CadDocument, layout: LayoutConfig, plotArea?: PlotAreaChoice): DimUse[] {
  const u = docMmPerUnit(doc);
  const out: DimUse[] = [];
  for (const e of layout.paperEntities ?? []) {
    if (e.type !== 'dimension' || !isEntityPlotted(e, doc)) continue;
    out.push({ ...sizeOne(e, doc, u, u), scale: u, estimated: false, paper: true });
  }
  if (!layout.tiledPrint && layout.viewports?.length) {
    const dims = modelDims(doc.entities);
    for (const vp of layout.viewports) {
      // Never derive dimension sizes from tiny or off-paper viewports. An empty one shows no dimensions anyway, so
      // the costly emptiness test (it measures the whole drawing) is skipped here.
      if (inspectSingleViewport(doc, layout, vp, false).length > 0) continue;
      const win = viewportWindow(doc, layout, vp);
      if (!win) continue;
      const plotVp = vp.scale > 0 ? vp : fitPlotViewport(layout, vp);
      const polys = effectiveViewportPaperPolys(plotVp);
      const vpDoc = viewportDocument(doc, vp);
      const cull = viewportModelCullBounds(plotVp, win.t);
      const frozen = lowerFrozenSet(vp.frozenLayers);
      for (const dim of dims) {
        if (!isEntityPlotted(dim, vpDoc, frozen)) continue;
        const plotted = atPaperHeight(vpDoc, dim, u / win.scale) as DimensionEntity;
        const q = quickDimBox(plotted, vpDoc);
        if (q && (q.maxX < cull.minX || q.minX > cull.maxX || q.maxY < cull.minY || q.minY > cull.maxY)) continue;
        if (!shownInViewport(entityBBox(plotted, vpDoc), win.t, polys)) continue;
        out.push({ ...sizeOne(dim, vpDoc, win.scale, u), scale: win.scale, estimated: win.estimated, paper: false });
      }
    }
    return out;
  }
  const scales = plotScalesForLayout(doc, layout, plotArea);
  if (!scales.length) return out;
  const { doc: areaDoc, windowBox } = resolvePlotArea(doc, plotArea);
  const inWindow = (s: DimSizing, scale: number) => {
    if (!windowBox) return true;
    const eb = entityBBox(atPaperHeight(areaDoc, s.dim, u / scale), areaDoc);
    return isBBoxValid(eb) && eb.maxX >= windowBox.minX && eb.minX <= windowBox.maxX && eb.maxY >= windowBox.minY && eb.minY <= windowBox.maxY;
  };
  for (const sc of scales) {
    for (const s of sizeDims(areaDoc, sc.scale)) {
      if (inWindow(s, sc.scale)) out.push({ ...s, scale: sc.scale, estimated: sc.estimated, paper: false });
    }
  }
  return out;
}

/** The Plot check result for the dimensions a sheet prints (see `sheetDimUses`). */
export function dimLegibilityOfUses(doc: CadDocument, uses: readonly DimUse[]): DimLegibilityResult | null {
  const groups = new Map<string, { scale: number; estimated: boolean; paper: boolean; sized: DimSizing[] }>();
  for (const use of uses) {
    const key = `${use.paper ? 'p' : 'm'}|${use.scale}|${use.estimated ? 1 : 0}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { scale: use.scale, estimated: use.estimated, paper: use.paper, sized: [] }));
    g.sized.push(use);
  }
  return groups.size ? summarizeDimLegibility(doc, [...groups.values()]) : null;
}

/** Plot checks notes in the same windows as dimensions. Publish uses just the dimension results. */
export function checkDimLegibility(
  doc: CadDocument, layout: LayoutConfig, plotArea?: PlotAreaChoice, uses = sheetDimUses(doc, layout, plotArea),
): DimLegibilityResult | null {
  const views: Parameters<typeof inspectNotes>[0] = [];
  if (layout.paperEntities?.length && !layout.tiledPrint) {
    views.push({ doc: { ...doc, entities: layout.paperEntities }, scale: 1, estimated: false, paper: true });
  }
  let areaDoc = doc;
  if (!layout.tiledPrint && layout.viewports?.length) {
    for (const vp of layout.viewports) {
      if (inspectSingleViewport(doc, layout, vp, false).length) continue;
      const win = viewportWindow(doc, layout, vp);
      if (!win) continue;
      const vpDoc = viewportDocument(doc, vp);
      const polys = effectiveViewportPaperPolys(vp.scale > 0 ? vp : fitPlotViewport(layout, vp));
      views.push({
        doc: vpDoc, scale: win.scale, estimated: win.estimated, frozen: lowerFrozenSet(vp.frozenLayers),
        visible: (note) => shownInViewport(entityBBox(atPaperHeight(vpDoc, note, win.t.paperMmPerModelUnit), vpDoc), win.t, polys),
      });
    }
  } else {
    const area = resolvePlotArea(doc, plotArea);
    areaDoc = area.doc;
    for (const sc of plotScalesForLayout(doc, layout, plotArea)) views.push({ doc: areaDoc, ...sc, windowBox: area.windowBox });
  }
  const dims = dimLegibilityOfUses(areaDoc, uses);
  const notes = inspectNotes(views, MIN_PRINTED_DIM_TEXT_MM, MAX_PRINTED_DIM_TEXT_MM);
  if (!notes) return dims;
  if (dims) return { ...dims, notes };
  return {
    notes, scale: notes.scale, estimated: notes.estimated, checked: 0,
    tooSmall: 0, tooLarge: 0, status: notes.small ? 'tooSmall' : 'tooLarge', textMm: 0, arrowMm: 0,
    fixKind: notes.automatic ? 'scale' : null,
    fixFactor: legibleDimScaleFactorDown(doc.dimStyle, docMmPerUnit(doc), notes.scale) ?? doc.dimStyle.scale,
  };
}

/** The dimension check of one sheet for Publish: its name, paper and the same result as Plot. */
export interface SheetDimCheck {
  layoutId: string;
  name: string;
  paperSize: LayoutConfig['paperSize'];
  result: DimLegibilityResult;
}

/** Sheets among `layouts` whose dimensions print too small or too large (Publish shows these, it never blocks). */
export function publishDimChecks(doc: CadDocument, layouts: readonly LayoutConfig[]): SheetDimCheck[] {
  const out: SheetDimCheck[] = [];
  for (const layout of layouts) {
    const result = dimLegibilityOfUses(doc, sheetDimUses(doc, layout));
    if (result) out.push({ layoutId: layout.id, name: layout.name, paperSize: layout.paperSize, result });
  }
  return out;
}

function sameDefinition(a: DimStyle, b: DimStyle): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Array<keyof DimStyle>);
  return [...keys].every((k) => k === 'name' || a[k] === b[k]);
}

/** The stored style a dimension follows (its own overrides aside). */
function baseDimStyle(dim: DimensionEntity, doc: CadDocument): DimStyle {
  return (dim.styleName ? doc.dimStyles?.find((s) => s.name === dim.styleName) : undefined) || doc.dimStyle;
}

/** The dimension carries its own overall scale (Properties → Dim Scale, or DIMSCALE in a DXF/DWG override). */
function hasOwnScale(dim: DimensionEntity): boolean {
  return dim.dimScale !== undefined;
}

/**
 * What a dimension-scale fix changes: overall scale and/or arrow size of stored styles, and the own
 * scale of single dimensions (model space or drawn on a sheet).
 */
export interface DimScalePatch {
  styles: Array<{ style: DimStyle; scale?: number; arrowSize?: number }>;
  entities: Map<string, number>;
}

const isEmptyPatch = (p: DimScalePatch) => p.styles.length === 0 && p.entities.size === 0;

/** Apply a fix as one document change (one Undo step for the caller). */
export function applyDimScalePatch(doc: CadDocument, patch: DimScalePatch): CadDocument {
  if (isEmptyPatch(patch)) return doc;
  // A style is changed where it is stored: the named library entry and/or the current style. A
  // library entry and the current style with the same name and definition are one style.
  const find = (style: DimStyle) =>
    patch.styles.find((p) => style === p.style || (style.name === p.style.name && sameDefinition(style, p.style)));
  const patchStyle = (style: DimStyle): DimStyle => {
    const p = find(style);
    if (!p) return style;
    return { ...style, ...(p.scale !== undefined ? { scale: p.scale } : {}), ...(p.arrowSize !== undefined ? { arrowSize: p.arrowSize } : {}) };
  };
  const patchEntity = <E extends CadEntity>(e: E): E =>
    e.type === 'dimension' && patch.entities.has(e.id) ? { ...e, dimScale: patch.entities.get(e.id)! } : e;
  const onSheets = patch.entities.size > 0 && doc.layouts.some((l) => l.paperEntities?.some((e) => patch.entities.has(e.id)));
  return {
    ...doc,
    ...(patch.styles.length ? { dimStyle: patchStyle(doc.dimStyle) } : {}),
    ...(patch.styles.length && doc.dimStyles ? { dimStyles: doc.dimStyles.map(patchStyle) } : {}),
    entities: patch.entities.size ? doc.entities.map(patchEntity) : doc.entities,
    ...(onSheets
      ? { layouts: doc.layouts.map((l) => (l.paperEntities?.some((e) => patch.entities.has(e.id)) ? { ...l, paperEntities: l.paperEntities.map(patchEntity) } : l)) }
      : {}),
  };
}

/**
 * The one-click fix for the given printed dimensions: raise the overall scale (DIMSCALE) of styles whose
 * text prints too small, raise only `arrowSize` when text is already legible (>= 1.8 mm), and scale
 * DIMSCALE down when dimensions print too large (> 8 mm), so dimensions print near 2.5 mm.
 */
function legiblePatch(doc: CadDocument, uses: ReadonlyArray<DimSizing & { scale: number }>): DimScalePatch {
  const u = docMmPerUnit(doc);
  const styleFactor = new Map<DimStyle, number>();
  const styleArrow = new Map<DimStyle, number>();
  const entityFactor = new Map<string, number>();
  for (const s of uses) {
    if (!s.small || validPaperHeight(s.dim.paperHeightMm)) continue;
    const base = baseDimStyle(s.dim, doc);
    if (s.textSmall) {
      const f = legibleFactorForSmallText(s.style, u, s.scale);
      const effectiveFactor = f !== null && f > s.factor + EPS ? f : s.factor;
      if (f !== null && f > s.factor + EPS) {
        if (hasOwnScale(s.dim)) entityFactor.set(s.dim.id, Math.max(entityFactor.get(s.dim.id) ?? 0, f));
        else styleFactor.set(base, Math.max(styleFactor.get(base) ?? 0, f));
      }
      // If arrowheads would still be too small at the chosen text scale, enlarge arrowSize separately.
      if (s.style.arrowSize > 0 && printedMm(s.style.arrowSize * effectiveFactor, u, s.scale) < MIN_PRINTED_DIM_ARROW_MM - EPS) {
        const needArrow = neededArrowSizeFor(effectiveFactor, u, s.scale);
        if (needArrow > s.style.arrowSize) styleArrow.set(base, Math.max(styleArrow.get(base) ?? 0, needArrow));
      }
    } else if (s.arrowSmall && s.style.arrowSize > 0) {
      // Text is already legible: NEVER increase overall scale; enlarge only arrowSize.
      const needArrow = neededArrowSizeFor(s.factor, u, s.scale);
      if (needArrow > s.style.arrowSize) styleArrow.set(base, Math.max(styleArrow.get(base) ?? 0, needArrow));
    }
  }
  for (const s of uses) {
    if (!s.large || s.small || validPaperHeight(s.dim.paperHeightMm)) continue;
    const f = legibleDimScaleFactorDown(s.style, u, s.scale);
    if (f === null || f >= s.factor - EPS) continue;
    const base = baseDimStyle(s.dim, doc);
    if (hasOwnScale(s.dim)) {
      const cur = entityFactor.get(s.dim.id);
      entityFactor.set(s.dim.id, cur === undefined ? f : Math.min(cur, f));
    } else if (!styleFactor.has(base)) {
      styleFactor.set(base, f);
    }
  }
  const styles = new Map<DimStyle, { style: DimStyle; scale?: number; arrowSize?: number }>();
  for (const [style, scale] of styleFactor) styles.set(style, { style, scale });
  for (const [style, arrowSize] of styleArrow) styles.set(style, { ...(styles.get(style) ?? { style }), arrowSize });
  return { styles: [...styles.values()], entities: entityFactor };
}

/**
 * One-click fix: raise the overall scale (DIMSCALE) of styles whose text prints too small,
 * raise only `arrowSize` when text is already legible (>= 1.8 mm), and scale down DIMSCALE when
 * dimensions print too large (> 8 mm) so dimensions print legibly near 2.5 mm at 1:N.
 * Returns the document unchanged when nothing needs fixing.
 */
export function applyLegibleDimScale(doc: CadDocument, scaleDenominator: number, includeCustom = false, scopedNotes?: PlotNotes): CadDocument {
  if (!(scaleDenominator > 0) || !Number.isFinite(scaleDenominator)) return doc;
  const notes = scopedNotes ?? inspectNotes([{ doc, scale: scaleDenominator, estimated: false }], MIN_PRINTED_DIM_TEXT_MM, MAX_PRINTED_DIM_TEXT_MM);
  const patch = legiblePatch(doc, sizeDims(doc, scaleDenominator).map((s) => ({ ...s, scale: scaleDenominator })));
  return applyPlotFix(doc, patch, notes, includeCustom);
}

/** Apply only the planned dimension changes and the notes selected by Plot in one undo step. */
export function applyPlotFix(doc: CadDocument, patch: DimScalePatch, notes?: PlotNotes, includeCustom = false): CadDocument {
  let fixed = applyDimScalePatch(doc, patch);
  const mm = docMmPerUnit(doc);
  if (notes && (notes.automatic || (includeCustom && notes.custom))) {
    const scaleDenominator = notes.scale;
    // A text-only drawing has no dimensions from which to infer the next DIMSCALE.
    if (fixed === doc && !modelDims(doc.entities).some((dim) => isEntityPlotted(dim, doc))) {
      const factor = legibleDimScaleFactorDown(doc.dimStyle, mm, scaleDenominator);
      if (factor && factor !== doc.dimStyle.scale) {
        fixed = upsertDimStyle(doc, { ...doc.dimStyle, scale: factor }, true);
      }
    }
    fixed = { ...fixed, entities: fixed.entities.map(e => notes.ids.has(e.id)
      ? resizeNote(e, mm, scaleDenominator, includeCustom) : e) };
  }
  if (fixed === doc || (fixed.dimStyle.scale === doc.dimStyle.scale && !notes?.automatic)) return fixed;
  return { ...fixed, settings: scaledTextSettings(fixed, fixed.dimStyle.scale) };
}

// ---------------------------------------------------------------------------------------------
// The Plot fix across sheets. A style is shared by every sheet that prints it, so the fix is
// checked on all of them before it is offered:
//   'style'     the usual fix; no other sheet ends up with illegible dimensions (they are named).
//   'common'    the usual fix would break another sheet, but one scale prints legibly on all of them.
//   'sheetOnly' no shared scale exists; the illegible dimensions that print on this sheet only get
//               their own dimension scale (the same field as Properties → Dim Scale).
//   'blocked'   no shared scale, and every illegible dimension also prints on another sheet.
// ---------------------------------------------------------------------------------------------

export interface OtherSheetDims {
  layoutId: string;
  name: string;
  uses: DimUse[];
}

/** The other sheets of a drawing as Plot compares them (the sheets Publish would print). */
export function otherSheetDims(doc: CadDocument, layouts: readonly LayoutConfig[], exceptId?: string): OtherSheetDims[] {
  return layouts
    .filter((l) => l.id !== exceptId)
    .map((l) => ({ layoutId: l.id, name: l.name, uses: sheetDimUses(doc, l) }))
    .filter((s) => s.uses.length > 0);
}

/** How a fix changes another sheet's dimensions. */
export interface DimFixEffect {
  layoutId: string;
  name: string;
  /** Scale denominator as printed (1 for dimensions drawn on the sheet). */
  scale: number;
  estimated: boolean;
  /** 'text' unless only arrowheads change. */
  what: 'text' | 'arrows';
  beforeMm: number;
  afterMm: number;
  /** Every changed dimension on that sheet still prints legibly. */
  ok: boolean;
}

export type DimFixPlan =
  | { kind: 'style' | 'common'; fixKind: 'scale' | 'arrows'; factor: number | null; patch: DimScalePatch; effects: DimFixEffect[] }
  | {
      kind: 'sheetOnly';
      patch: DimScalePatch;
      /** Smallest and largest own scale set (equal unless styles differ). */
      factorMin: number;
      factorMax: number;
      count: number;
      conflict: DimFixEffect | null;
      shared: { count: number; sheets: string[] };
      locked: number;
    }
  | { kind: 'blocked'; conflict: DimFixEffect | null; shared: { count: number; sheets: string[] }; locked: number };

const legibleText = (mm: number) => !Number.isFinite(mm) || (mm >= MIN_PRINTED_DIM_TEXT_MM - EPS && mm <= MAX_PRINTED_DIM_TEXT_MM + EPS);
const arrowsNotHuge = (mm: number) => !Number.isFinite(mm) || mm <= MAX_PRINTED_DIM_ARROW_MM + EPS;
/** How far printed text is from the legible range: 1 inside it, else the factor it is off by. */
const textOff = (mm: number) => (!Number.isFinite(mm) || mm <= 0 ? 1 : mm < MIN_PRINTED_DIM_TEXT_MM ? MIN_PRINTED_DIM_TEXT_MM / mm : mm > MAX_PRINTED_DIM_TEXT_MM ? mm / MAX_PRINTED_DIM_TEXT_MM : 1);
/**
 * Does a fix spoil this dimension on another sheet? Only when it ends up unreadable and the fix moved it further
 * from readable: a sheet that was already hard to read and gets better (or is left alone) is not spoiled by it.
 */
const spoiled = (before: DimSizing, after: DimSizing) =>
  (!legibleText(after.textMm) && textOff(after.textMm) > textOff(before.textMm) * (1 + 1e-6)) ||
  (!arrowsNotHuge(after.arrowMm) && after.arrowMm > before.arrowMm + EPS);

function dimIndex(doc: CadDocument): Map<string, DimensionEntity> {
  const m = new Map<string, DimensionEntity>();
  for (const e of doc.entities) if (e.type === 'dimension') m.set(e.id, e);
  for (const l of doc.layouts) for (const e of l.paperEntities ?? []) if (e.type === 'dimension') m.set(e.id, e);
  return m;
}

function resize(use: DimUse, doc: CadDocument, index: Map<string, DimensionEntity>, u: number): DimUse {
  const dim = index.get(use.dim.id) ?? use.dim;
  return { ...sizeOne(dim, doc, use.scale, u), scale: use.scale, estimated: use.estimated, paper: use.paper };
}

function effectsOf(doc: CadDocument, candidate: CadDocument, others: readonly OtherSheetDims[]): DimFixEffect[] {
  const u = docMmPerUnit(doc);
  const index = dimIndex(candidate);
  const out: DimFixEffect[] = [];
  for (const sheet of others) {
    const changed = sheet.uses
      .map((before) => ({ before, after: resize(before, candidate, index, u) }))
      .filter(({ before, after }) => Math.abs(after.textMm - before.textMm) > 1e-9 || Math.abs(after.arrowMm - before.arrowMm) > 1e-9);
    if (!changed.length) continue;
    const textChanged = changed.filter(({ before, after }) => Math.abs(after.textMm - before.textMm) > 1e-9 && Number.isFinite(after.textMm));
    const bad = changed.filter(({ before, after }) => spoiled(before, after));
    const pool = bad.length ? bad : textChanged.length ? textChanged : changed;
    const what: 'text' | 'arrows' = textChanged.length ? 'text' : 'arrows';
    const val = (x: (typeof changed)[number]) => (what === 'text' ? x.after.textMm : x.after.arrowMm);
    const maxBy = (xs: typeof changed) => xs.reduce((a, b) => (val(b) > val(a) ? b : a));
    const minBy = (xs: typeof changed) => xs.reduce((a, b) => (val(b) < val(a) ? b : a));
    // The worst value: the biggest when too large, the smallest when too small, else the biggest.
    const tooBig = bad.filter((x) => val(x) > MAX_PRINTED_DIM_TEXT_MM + EPS);
    const pick = bad.length ? (tooBig.length ? maxBy(tooBig) : minBy(bad)) : maxBy(pool);
    out.push({
      layoutId: sheet.layoutId,
      name: sheet.name,
      scale: pick.before.paper ? 1 : pick.before.scale,
      estimated: pick.before.estimated,
      what,
      beforeMm: what === 'text' ? pick.before.textMm : pick.before.arrowMm,
      afterMm: what === 'text' ? pick.after.textMm : pick.after.arrowMm,
      ok: bad.length === 0,
    });
  }
  return out;
}

/** A nice factor inside [lo, hi], as close to `ideal` as possible; null when the range is empty. */
function niceFactorIn(lo: number, hi: number, ideal: number): number | null {
  if (!(lo <= hi + EPS) || !(hi > 0)) return null;
  const target = Math.min(hi, Math.max(lo, ideal));
  const candidates = [roundNicePositive(target, 'nearest'), Math.ceil(lo - 1e-9), Math.floor(hi + 1e-9), roundNicePositive(lo, 'up')];
  for (const c of candidates) if (c > 0 && c >= lo - EPS && c <= hi + EPS) return c;
  const mid = Number(((lo + hi) / 2).toPrecision(3));
  return mid >= lo - EPS && mid <= hi + EPS ? mid : null;
}

/** Overall scales that print every use legibly (text 1.8–8 mm, arrowheads at most 8 mm). */
function legibleRange(uses: readonly DimUse[], u: number): { lo: number; hi: number } {
  let lo = 0;
  let hi = Infinity;
  for (const s of uses) {
    if (s.style.textHeight > 0) {
      lo = Math.max(lo, (MIN_PRINTED_DIM_TEXT_MM * s.scale) / (s.style.textHeight * u));
      hi = Math.min(hi, (MAX_PRINTED_DIM_TEXT_MM * s.scale) / (s.style.textHeight * u));
    }
    if (s.style.arrowSize > 0) hi = Math.min(hi, (MAX_PRINTED_DIM_ARROW_MM * s.scale) / (s.style.arrowSize * u));
  }
  return { lo, hi };
}

/**
 * Plan the Plot fix for the sheet being plotted (`current`, with its check result), knowing what every
 * other sheet prints. The plan never changes a sheet silently: `effects` names each other sheet the fix
 * touches and how high its text becomes.
 */
export function planDimFix(
  doc: CadDocument,
  current: readonly DimUse[],
  check: DimLegibilityResult | null,
  others: readonly OtherSheetDims[],
  /** Name of the sheet being plotted, for a conflict between its own viewports. */
  currentName = '',
): DimFixPlan | null {
  if (!check || check.fixKind === null) return null;
  const u = docMmPerUnit(doc);
  const fixKind = check.fixKind;
  const ownPatch = legiblePatch(doc, current);
  if (isEmptyPatch(ownPatch)) return null;
  const ownDoc = applyDimScalePatch(doc, ownPatch);
  const ownEffects = effectsOf(doc, ownDoc, others);
  // The same sheet can print the same style in another viewport at another scale.
  const ownHere = effectsOf(doc, ownDoc, [{ layoutId: '', name: currentName, uses: [...current] }]);
  if (ownEffects.every((e) => e.ok) && ownHere.every((e) => e.ok)) {
    return { kind: 'style', fixKind, factor: check.fixFactor, patch: ownPatch, effects: ownEffects };
  }
  const conflict = [...ownHere, ...ownEffects].find((e) => !e.ok) ?? null;

  // One scale for every sheet: each changed style (or dimension with its own scale) must print legibly
  // everywhere it prints.
  const all = [...current, ...others.flatMap((o) => o.uses)].filter((s) => !validPaperHeight(s.dim.paperHeightMm));
  const keyOf = (dim: DimensionEntity): string | DimStyle => (hasOwnScale(dim) ? dim.id : baseDimStyle(dim, doc));
  if (fixKind === 'scale') {
    const common: DimScalePatch = { styles: [], entities: new Map() };
    let possible = true;
    for (const p of ownPatch.styles) {
      if (p.scale === undefined) continue;
      const uses = all.filter((s) => !hasOwnScale(s.dim) && keyOf(s.dim) === p.style);
      const { lo, hi } = legibleRange(uses, u);
      const f = niceFactorIn(lo, hi, p.scale);
      if (f === null) {
        possible = false;
        break;
      }
      // Arrowheads follow the lettering: enlarge them where the shared scale leaves them below 1.8 mm.
      let arrowLo = 0;
      let arrowHi = Infinity;
      for (const use of uses) {
        if (!(use.style.arrowSize > 0)) continue;
        arrowLo = Math.max(arrowLo, (MIN_PRINTED_DIM_ARROW_MM * use.scale) / (f * u));
        arrowHi = Math.min(arrowHi, (MAX_PRINTED_DIM_ARROW_MM * use.scale) / (f * u));
      }
      const arrow = p.style.arrowSize;
      const arrowSize = arrow > 0 && arrow < arrowLo - EPS ? Math.min(arrowHi, Math.ceil(arrowLo * 10 - 1e-9) / 10) : undefined;
      common.styles.push({ style: p.style, scale: f, ...(arrowSize !== undefined && arrowSize > arrow ? { arrowSize } : {}) });
    }
    for (const [id, ideal] of ownPatch.entities) {
      if (!possible) break;
      const { lo, hi } = legibleRange(all.filter((s) => s.dim.id === id), u);
      const f = niceFactorIn(lo, hi, ideal);
      if (f === null) possible = false;
      else common.entities.set(id, f);
    }
    if (possible && !isEmptyPatch(common)) {
      const candidate = applyDimScalePatch(doc, common);
      const index = dimIndex(candidate);
      const here = current.map((s) => resize(s, candidate, index, u));
      const effects = effectsOf(doc, candidate, others);
      if (here.every((s) => legibleText(s.textMm)) && effects.every((e) => e.ok)) {
        const factors = [...common.styles.map((s) => s.scale!), ...common.entities.values()];
        return { kind: 'common', fixKind, factor: factors.length === 1 ? factors[0] : Math.max(...factors), patch: common, effects };
      }
    }
  }

  // This sheet only: the illegible dimensions that no other sheet prints get their own scale.
  const elsewhere = new Map<string, Set<string>>();
  for (const o of others) for (const s of o.uses) {
    let names = elsewhere.get(s.dim.id);
    if (!names) elsewhere.set(s.dim.id, (names = new Set()));
    names.add(o.name);
  }
  const byDim = new Map<string, DimUse[]>();
  for (const s of current) {
    if (!(s.small || s.large) || validPaperHeight(s.dim.paperHeightMm)) continue;
    const list = byDim.get(s.dim.id);
    if (list) list.push(s);
    else byDim.set(s.dim.id, [s]);
  }
  const sharedSheets = new Set<string>();
  let shared = 0;
  let locked = 0;
  const entities = new Map<string, number>();
  for (const [id, uses] of byDim) {
    const names = elsewhere.get(id);
    if (names) {
      shared++;
      for (const n of names) sharedSheets.add(n);
      continue;
    }
    const dim = uses[0].dim;
    const layer = getLayer(doc, dim.layer);
    if (layer?.locked && layer.name.toLowerCase() === dim.layer.toLowerCase()) {
      locked++;
      continue;
    }
    if (fixKind !== 'scale') continue;
    // Shown in two viewports of this sheet at different scales: one own scale must suit both.
    const { lo, hi } = legibleRange(current.filter((s) => s.dim.id === id), u);
    const worst = uses.reduce((a, b) => (b.scale > a.scale ? b : a));
    const ideal = worst.small
      ? legibleFactorForSmallText(worst.style, u, worst.scale) ?? worst.factor
      : legibleDimScaleFactorDown(worst.style, u, uses.reduce((a, b) => (b.scale < a.scale ? b : a)).scale) ?? worst.factor;
    const f = niceFactorIn(lo, hi, ideal);
    if (f !== null && Math.abs(f - worst.factor) > EPS) entities.set(id, f);
  }
  const sharedInfo = { count: shared, sheets: [...sharedSheets] };
  if (!entities.size) return { kind: 'blocked', conflict, shared: sharedInfo, locked };
  const values = [...entities.values()];
  return {
    kind: 'sheetOnly',
    patch: { styles: [], entities },
    factorMin: Math.min(...values),
    factorMax: Math.max(...values),
    count: entities.size,
    conflict,
    shared: sharedInfo,
    locked,
  };
}


/**
 * Reads the plot dialog's scale field like every other scale input (`parseDrawingScale`): "50", "1:50", "1/50" or
 * "12,5" give the denominator N, "5:1" or "0,2" an enlargement (0.2), and "0" means Fit to paper. Anything else
 * (e.g. "1:", "abc", "2:50") returns null so the dialog can flag it instead of silently dropping characters.
 */
export function parsePlotScaleText(text: string): number | null {
  return parseDrawingScale(text, { allowFit: true });
}

/** The plot dialog's scale field shows the same ratio as its quick-scale buttons: 2 reads `1:2`, Fit reads `0`. */
export function formatPlotScaleText(scale: number): string {
  return formatDrawingScale(scale, '0');
}

/** A valid typed scale ("2", "1/2", "1 : 2") is shown as `1:2`; anything else is left for the field to flag. */
export function normalizePlotScaleText(text: string): string {
  const n = parsePlotScaleText(text);
  return n === null ? text : formatPlotScaleText(n);
}
