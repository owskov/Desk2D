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
import { isEntityVisible } from './colors';
import { entityBBox, resolveDimStyle } from './entityOps';
import { resolvePlotArea } from './plotArea';
import { normalizeViewportTwistRad } from './paperSheet';
import { bboxUnion, emptyBBox, isBBoxValid, type BBox } from '@geom/index';
import { type CadDocument, type DimStyle, type DimensionEntity, type LayoutConfig, PAPER_SIZES_MM, type PlotAreaChoice } from './types';

/** ISO 3098-1 smallest nominal lettering height (mm). Below this the pre-check warns. */
export const MIN_PRINTED_DIM_TEXT_MM = 1.8;
/** Arrowheads/ticks follow the lettering (ISO 129-1); same floor (mm). */
export const MIN_PRINTED_DIM_ARROW_MM = 1.8;
/** Text height the one-click fix aims for (mm). */
export const TARGET_PRINTED_DIM_TEXT_MM = 2.5;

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
  const needs: number[] = [];
  if (style.textHeight > 0) needs.push((TARGET_PRINTED_DIM_TEXT_MM * scaleDenominator) / (style.textHeight * mmPerUnit));
  if (style.arrowSize > 0) needs.push((MIN_PRINTED_DIM_ARROW_MM * scaleDenominator) / (style.arrowSize * mmPerUnit));
  if (!needs.length) return null;
  return Math.max(1, Math.ceil(Math.max(...needs) - 1e-9));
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
    return layout.viewports.map((vp) =>
      vp.scale > 0 ? { scale: vp.scale, estimated: false } : estimateFit(doc, vp.width, vp.height, vp.viewTwistAngle),
    ).filter((s): s is { scale: number; estimated: boolean } => s !== null);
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
    isFullPage ? w : w - 2 * SHEET_MARGIN_MM - 3,
    isFullPage ? h - (layout.showTitleBlock ? TITLE_BLOCK_MM : 0) : h - 2 * SHEET_MARGIN_MM - (layout.showTitleBlock ? TITLE_BLOCK_MM : 0) - 3,
    undefined,
    windowBox,
  );
  return fit ? [fit] : [];
}

/** Fit-to-paper scale as the PDF exporter computes it (90 % of the window, visible model extents). */
function estimateFit(
  doc: CadDocument,
  widthMm: number,
  heightMm: number,
  viewTwistAngle?: number,
  windowBox?: BBox,
): { scale: number; estimated: boolean } | null {
  let bb = windowBox ?? emptyBBox();
  if (!windowBox) {
    for (const e of doc.entities) {
      if (!isEntityVisible(e, doc) || e.type === 'xline' || e.type === 'ray') continue;
      const eb = entityBBox(e, doc);
      if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
    }
  }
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
  /** Worst (largest) plot scale denominator considered, e.g. 50 for 1:50. */
  scale: number;
  /** True when `scale` is an estimate of Fit to paper. */
  estimated: boolean;
  /** Printed dimensions checked (model space, visible on a printable layer). */
  checked: number;
  /** Dimensions whose text or arrowheads print below the minimum. */
  tooSmall: number;
  /** Smallest printed text height and arrowhead size among the too-small dimensions (mm). */
  textMm: number;
  arrowMm: number;
  /** Overall scale the one-click fix sets (largest needed among affected styles), or null. */
  fixFactor: number | null;
}

function printableDims(doc: CadDocument): DimensionEntity[] {
  const nonPrinting = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name.toLowerCase()));
  return doc.entities.filter(
    (e): e is DimensionEntity =>
      e.type === 'dimension' && isEntityVisible(e, doc) && !nonPrinting.has(e.layer.toLowerCase()),
  );
}

interface DimSizing {
  dim: DimensionEntity;
  style: DimStyle;
  factor: number;
  textMm: number;
  arrowMm: number;
  small: boolean;
}

function sizeDims(doc: CadDocument, scale: number): DimSizing[] {
  const u = docMmPerUnit(doc);
  return printableDims(doc).map((dim) => {
    const style = resolveDimStyle(dim, doc);
    const factor = dim.dimScale ?? style.scale ?? 1;
    const textMm = style.textHeight > 0 ? printedMm(style.textHeight * factor, u, scale) : Infinity;
    const arrowMm = style.arrowSize > 0 ? printedMm(style.arrowSize * factor, u, scale) : Infinity;
    const small = textMm < MIN_PRINTED_DIM_TEXT_MM - EPS || arrowMm < MIN_PRINTED_DIM_ARROW_MM - EPS;
    return { dim, style, factor, textMm, arrowMm, small };
  });
}

/** Check one sheet; null when no dimension prints too small (or there is no scale to judge). */
export function checkDimLegibility(doc: CadDocument, layout: LayoutConfig, plotArea?: PlotAreaChoice): DimLegibilityResult | null {
  const scales = plotScalesForLayout(doc, layout, plotArea);
  if (!scales.length) return null;
  const { doc: areaDoc, windowBox } = !layout.viewports?.length ? resolvePlotArea(doc, plotArea) : { doc, windowBox: undefined };
  const worst = scales.reduce((a, b) => (b.scale > a.scale ? b : a));
  const sized = sizeDims(areaDoc, worst.scale).filter((s) => {
    if (!windowBox) return true;
    const eb = entityBBox(s.dim, areaDoc);
    return isBBoxValid(eb) && eb.maxX >= windowBox.minX && eb.minX <= windowBox.maxX && eb.maxY >= windowBox.minY && eb.minY <= windowBox.maxY;
  });
  const small = sized.filter((s) => s.small);
  if (!small.length) return null;
  const u = docMmPerUnit(doc);
  let fixFactor: number | null = null;
  for (const s of small) {
    const f = legibleDimScaleFactor(s.style, u, worst.scale);
    if (f !== null && f > s.factor) fixFactor = Math.max(fixFactor ?? 0, f);
  }
  const finite = (v: number) => (Number.isFinite(v) ? v : 0);
  return {
    scale: worst.scale,
    estimated: worst.estimated,
    checked: sized.length,
    tooSmall: small.length,
    textMm: finite(Math.min(...small.map((s) => s.textMm))),
    arrowMm: finite(Math.min(...small.map((s) => s.arrowMm))),
    fixFactor,
  };
}

function sameDefinition(a: DimStyle, b: DimStyle): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Array<keyof DimStyle>);
  return [...keys].every((k) => k === 'name' || a[k] === b[k]);
}

/**
 * One-click fix: raise the overall scale (DIMSCALE) of every style used by a too-small dimension
 * (and the own scale of a dimension that overrides it) to the smallest whole value that prints
 * legibly at 1:N. Returns the document unchanged when nothing needs fixing.
 */
export function applyLegibleDimScale(doc: CadDocument, scaleDenominator: number): CadDocument {
  if (!(scaleDenominator > 0)) return doc;
  const u = docMmPerUnit(doc);
  const small = sizeDims(doc, scaleDenominator).filter((s) => s.small);
  if (!small.length) return doc;

  const styleFactor = new Map<DimStyle, number>();
  const entityFactor = new Map<string, number>();
  for (const s of small) {
    const f = legibleDimScaleFactor(s.style, u, scaleDenominator);
    if (f === null || f <= s.factor) continue;
    if (s.dim.dimScale !== undefined) entityFactor.set(s.dim.id, Math.max(entityFactor.get(s.dim.id) ?? 0, f));
    else styleFactor.set(s.style, Math.max(styleFactor.get(s.style) ?? 0, f));
  }
  if (!styleFactor.size && !entityFactor.size) return doc;

  // A style is changed where it is stored: the named library entry and/or the current style. A
  // library entry and the current style with the same name and definition are one style.
  const newFactorFor = (style: DimStyle): number | undefined => {
    for (const [target, f] of styleFactor) {
      if (style === target || (style.name === target.name && sameDefinition(style, target))) return f;
    }
    return undefined;
  };
  const patchStyle = (style: DimStyle): DimStyle => {
    const f = newFactorFor(style);
    return f !== undefined ? { ...style, scale: f } : style;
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
 * Reads the plot dialog's scale field: "50", "1:50", "1/50" or "12,5" give the denominator N,
 * "0" means Fit to paper. Anything else (e.g. "1:", "abc", "2:50") returns null so the dialog can
 * flag it instead of silently dropping characters ("1:50" used to become 150).
 */
export function parsePlotScaleText(text: string): number | null {
  const m = /^\s*(?:1\s*[:/]\s*)?(\d+(?:[.,]\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}
