import { validPaperHeight } from '@core/paperHeight';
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
import { entityBBox, resolveDimStyle } from './entityOps';
import { isEntityPlotted, plotExtents } from './plotExtents';
import { viewportDocument } from './xrefLayerTable';
import { resolvePlotArea } from './plotArea';
import { computeViewportModelTransform, docUnitToMm, fitPlotViewport, normalizeViewportTwistRad } from './paperSheet';
import { bboxCenter, bboxSize, emptyBBox, isBBoxValid, type BBox } from '@geom/index';
import { type CadDocument, type DimStyle, type DimensionEntity, type LayoutConfig, PAPER_SIZES_MM, type PaperViewport, type PlotAreaChoice } from './types';
import { isViewportUnusableForDimScale } from './viewportSheetCheck';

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
  /** Worst plot scale denominator considered, e.g. 50 for 1:50. */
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

function printableDims(doc: CadDocument, frozenLayers?: ReadonlySet<string>): DimensionEntity[] {
  return doc.entities.filter(
    (e): e is DimensionEntity => e.type === 'dimension' && isEntityPlotted(e, doc, frozenLayers),
  );
}

interface DimSizing {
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

function sizeDims(doc: CadDocument, scale: number, frozenLayers?: ReadonlySet<string>): DimSizing[] {
  const u = docMmPerUnit(doc);
  return printableDims(doc, frozenLayers).map((dim) => {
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
  });
}

function neededArrowSizeFor(factor: number, mmPerUnit: number, scaleDenominator: number): number {
  const raw = (MIN_PRINTED_DIM_ARROW_MM * scaleDenominator) / Math.max(EPS, factor * mmPerUnit);
  return Math.ceil(raw * 10 - 1e-9) / 10;
}

function summarizeDimLegibility(
  doc: CadDocument,
  entries: Array<{ scale: number; estimated: boolean; sized: DimSizing[] }>,
): DimLegibilityResult | null {
  const checkedIds = new Set<string>();
  const smallEntries: Array<{ scale: number; estimated: boolean; s: DimSizing }> = [];
  const largeEntries: Array<{ scale: number; estimated: boolean; s: DimSizing }> = [];
  for (const entry of entries) {
    for (const s of entry.sized) {
      checkedIds.add(s.dim.id);
      if (s.small) smallEntries.push({ scale: entry.scale, estimated: entry.estimated, s });
      if (s.large) largeEntries.push({ scale: entry.scale, estimated: entry.estimated, s });
    }
  }
  const u = docMmPerUnit(doc);
  const finite = (v: number) => (Number.isFinite(v) ? v : 0);

  if (smallEntries.length > 0) {
    const worst = smallEntries.reduce((a, b) => (b.scale > a.scale ? b : a));
    let fixFactor: number | null = null;
    let hasArrowFix = false;
    const smallIds = new Set<string>();
    const largeIds = new Set<string>(largeEntries.map((e) => e.s.dim.id));
    for (const { scale, s } of smallEntries) {
      smallIds.add(s.dim.id);
      if (s.textSmall) {
        const rawTextNeed = s.style.textHeight > 0 ? (TARGET_PRINTED_DIM_TEXT_MM * scale) / (s.style.textHeight * u) : null;
        const f =
          rawTextNeed !== null && rawTextNeed < 1
            ? legibleDimScaleFactorUp(s.style, u, scale)
            : legibleDimScaleFactor(s.style, u, scale);
        if (f !== null && f > s.factor + EPS) fixFactor = Math.max(fixFactor ?? 0, f);
      } else if (s.arrowSmall && s.style.arrowSize > 0) {
        hasArrowFix = true;
      }
    }
    const fixKind: 'scale' | 'arrows' | null =
      fixFactor !== null ? 'scale' : hasArrowFix ? 'arrows' : null;
    return {
      scale: worst.scale,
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
      scale: worst.scale,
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

/** Check one sheet; null when all dimensions print within [1.8, 8] mm (or there is no scale to judge). */
export function checkDimLegibility(doc: CadDocument, layout: LayoutConfig, plotArea?: PlotAreaChoice): DimLegibilityResult | null {
  const views: Parameters<typeof inspectNotes>[0] = [];
  if (layout.paperEntities?.length && !layout.tiledPrint) {
    views.push({ doc: { ...doc, entities: layout.paperEntities }, scale: 1, estimated: false, paper: true });
  }
  const combined = (dims: DimLegibilityResult | null): DimLegibilityResult | null => {
    const notes = inspectNotes(views, MIN_PRINTED_DIM_TEXT_MM, MAX_PRINTED_DIM_TEXT_MM);
    if (!notes) return dims;
    if (dims) return { ...dims, notes };
    const factor = legibleDimScaleFactorDown(doc.dimStyle, docMmPerUnit(doc), notes.scale) ?? doc.dimStyle.scale;
    return {
      notes, scale: notes.scale, estimated: notes.estimated, checked: 0,
      tooSmall: 0, tooLarge: 0, status: notes.small ? 'tooSmall' : 'tooLarge', textMm: 0, arrowMm: 0,
      fixKind: notes.automatic ? 'scale' : null, fixFactor: factor,
    };
  };
  if (!layout.tiledPrint && layout.viewports?.length) {
    const usable = layout.viewports.filter((vp) => !isViewportUnusableForDimScale(doc, layout, vp));
    if (!usable.length) return combined(null);
    const entries: Array<{ scale: number; estimated: boolean; sized: DimSizing[] }> = [];
    for (const vp of usable) {
      const vpDoc = viewportDocument(doc, vp);
      const vpScale = viewportPlotScale(doc, layout, vp);
      if (!vpScale) continue;
      views.push({ doc: vpDoc, ...vpScale, frozen: lowerFrozenSet(vp.frozenLayers) });
      entries.push({
        scale: vpScale.scale,
        estimated: vpScale.estimated,
        sized: sizeDims(vpDoc, vpScale.scale, lowerFrozenSet(vp.frozenLayers)),
      });
    }
    return combined(summarizeDimLegibility(doc, entries));
  }
  const scales = plotScalesForLayout(doc, layout, plotArea);
  if (!scales.length) return combined(null);
  const { doc: areaDoc, windowBox } = (!layout.viewports?.length || layout.tiledPrint) ? resolvePlotArea(doc, plotArea) : { doc, windowBox: undefined };
  const filterWindow = (items: DimSizing[]) =>
    items.filter((s) => {
      if (!windowBox) return true;
      const eb = entityBBox(s.dim, areaDoc);
      return isBBoxValid(eb) && eb.maxX >= windowBox.minX && eb.minX <= windowBox.maxX && eb.maxY >= windowBox.minY && eb.minY <= windowBox.maxY;
    });
  const entries = scales.map((sc) => ({
    scale: sc.scale,
    estimated: sc.estimated,
    sized: filterWindow(sizeDims(areaDoc, sc.scale)),
  }));
  for (const sc of scales) views.push({ doc: areaDoc, ...sc, windowBox });
  return combined(summarizeDimLegibility(areaDoc, entries));
}

function sameDefinition(a: DimStyle, b: DimStyle): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Array<keyof DimStyle>);
  return [...keys].every((k) => k === 'name' || a[k] === b[k]);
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
  let fixed = fixDimensions(doc, scaleDenominator);
  const mm = docMmPerUnit(doc);
  if (notes && (notes.automatic || (includeCustom && notes.custom))) {
    // A text-only drawing has no dimensions from which to infer the next DIMSCALE.
    if (fixed === doc && !printableDims(doc).length) {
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

function fixDimensions(doc: CadDocument, scaleDenominator: number): CadDocument {
  if (!(scaleDenominator > 0)) return doc;
  const u = docMmPerUnit(doc);
  const sized = sizeDims(doc, scaleDenominator).filter(s => !validPaperHeight(s.dim.paperHeightMm));
  const small = sized.filter((s) => s.small);
  const large = sized.filter((s) => s.large);
  if (!small.length && !large.length) return doc;

  const styleFactor = new Map<DimStyle, number>();
  const styleArrow = new Map<DimStyle, number>();
  const entityFactor = new Map<string, number>();

  for (const s of small) {
    if (s.textSmall) {
      const rawTextNeed = s.style.textHeight > 0 ? (TARGET_PRINTED_DIM_TEXT_MM * scaleDenominator) / (s.style.textHeight * u) : null;
      const f =
        rawTextNeed !== null && rawTextNeed < 1
          ? legibleDimScaleFactorUp(s.style, u, scaleDenominator)
          : legibleDimScaleFactor(s.style, u, scaleDenominator);
      const effectiveFactor = f !== null && f > s.factor + EPS ? f : s.factor;
      if (f !== null && f > s.factor + EPS) {
        if (s.dim.dimScale !== undefined) entityFactor.set(s.dim.id, Math.max(entityFactor.get(s.dim.id) ?? 0, f));
        else styleFactor.set(s.style, Math.max(styleFactor.get(s.style) ?? 0, f));
      }
      // If arrowheads would still be too small at the chosen text scale, enlarge arrowSize separately.
      if (s.style.arrowSize > 0 && printedMm(s.style.arrowSize * effectiveFactor, u, scaleDenominator) < MIN_PRINTED_DIM_ARROW_MM - EPS) {
        const needArrow = neededArrowSizeFor(effectiveFactor, u, scaleDenominator);
        if (needArrow > s.style.arrowSize) {
          styleArrow.set(s.style, Math.max(styleArrow.get(s.style) ?? 0, needArrow));
        }
      }
    } else if (s.arrowSmall && s.style.arrowSize > 0) {
      // Text is already legible: NEVER increase overall scale; enlarge only arrowSize.
      const needArrow = neededArrowSizeFor(s.factor, u, scaleDenominator);
      if (needArrow > s.style.arrowSize) {
        styleArrow.set(s.style, Math.max(styleArrow.get(s.style) ?? 0, needArrow));
      }
    }
  }
  for (const s of large) {
    const f = legibleDimScaleFactorDown(s.style, u, scaleDenominator);
    if (f === null || f >= s.factor - EPS) continue;
    if (s.dim.dimScale !== undefined) {
      const cur = entityFactor.get(s.dim.id);
      entityFactor.set(s.dim.id, cur === undefined ? f : Math.min(cur, f));
    } else if (!styleFactor.has(s.style)) {
      styleFactor.set(s.style, f);
    }
  }
  if (!styleFactor.size && !styleArrow.size && !entityFactor.size) return doc;

  // A style is changed where it is stored: the named library entry and/or the current style. A
  // library entry and the current style with the same name and definition are one style.
  const lookupStyleMap = (map: Map<DimStyle, number>, style: DimStyle): number | undefined => {
    for (const [target, val] of map) {
      if (style === target || (style.name === target.name && sameDefinition(style, target))) return val;
    }
    return undefined;
  };
  const patchStyle = (style: DimStyle): DimStyle => {
    const f = lookupStyleMap(styleFactor, style);
    const a = lookupStyleMap(styleArrow, style);
    if (f === undefined && a === undefined) return style;
    return {
      ...style,
      ...(f !== undefined ? { scale: f } : {}),
      ...(a !== undefined ? { arrowSize: a } : {}),
    };
  };

  return {
    ...doc,
    dimStyle: patchStyle(doc.dimStyle),
    ...(doc.dimStyles ? { dimStyles: doc.dimStyles.map(patchStyle) } : {}),
    entities: entityFactor.size
      ? doc.entities.map((e) => (entityFactor.has(e.id) && e.type === 'dimension' ? { ...e, dimScale: entityFactor.get(e.id)! } : e))
      : doc.entities,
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
