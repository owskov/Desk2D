import { hexToRgb, resolvePlotGradientColor, toGrayscaleHex, type SheetPlotColorContext } from './colors';
import type { CadDocument, GradientEntity, SectionStyle } from './types';

/**
 * Shared fill & opacity rules for vector PDF output, Paper Space sheets, and Plot Preview.
 *
 * Keeping these calculations in one place ensures the live preview in Plot PDF and Paper Space
 * cannot drift from what `multiPagePdf.ts` writes to the PDF file:
 * - SOLID hatches, pattern hatches, gradients, blocks, Xrefs, and entities with screen-only
 *   transparency or on locked layers print at full opacity (`1`) in PDF.
 * - Gradients print as an opaque flat mid-tone resolved through `resolvePlotGradientColor`
 *   (honouring colour, grayscale, monochrome, CTB and STB).
 * - Section-style interior fills are omitted in monochrome, grayscaled in grayscale, and keep
 *   their configured `fillOpacity` (clamped to `[0, 1]`).
 *
 * Model Space on screen (`!plotCtx`) keeps its soft translucent drafting fills.
 */

export interface PlotFillPaint {
  color: string;
  alpha: number;
}

/** Printed opacity of CAD entities (hatches, patterns, gradients, strokes, locked layers, Xrefs) in PDF & Plot Preview. */
export const PLOT_ENTITY_ALPHA = 1;

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('');
}

function normalizeHex(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r, g, b);
}

/** Printed opacity of a SOLID hatch in PDF & Plot Preview (screen-only `solidOpacity` and `transparency` do not dim the plot). */
export function resolvePlotSolidFillAlpha(): number {
  return PLOT_ENTITY_ALPHA;
}

/** Printed opacity of an XREF container in PDF & Plot Preview (screen-only `xref.opacity` dimming does not dim the plot). */
export function resolvePlotXrefAlpha(): number {
  return PLOT_ENTITY_ALPHA;
}

/**
 * Printed fill colour & opacity of a `gradient` entity — shared verbatim by `multiPagePdf.ts` and `canvasRenderer.ts`
 * so Plot Preview, Paper Space, and the exported PDF always agree across colour, grayscale, monochrome, CTB, and STB.
 */
export function resolvePlotGradientPaint(
  entity: GradientEntity,
  doc: CadDocument,
  ctx: SheetPlotColorContext,
): PlotFillPaint {
  const a = hexToRgb(entity.color1);
  const b = hexToRgb(entity.color2);
  const mid = rgbToHex((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return {
    color: resolvePlotGradientColor(entity, doc, ctx, mid),
    alpha: PLOT_ENTITY_ALPHA,
  };
}

/**
 * Printed interior fill colour & opacity of a named Section / Graphic Style (`sectionStyleId`),
 * shared by `multiPagePdf.ts` and `canvasRenderer.ts` (`null` when omitted, e.g. monochrome or ~0 opacity).
 */
export function resolvePlotSectionFillPaint(
  secStyle: SectionStyle | undefined,
  ctx: Pick<SheetPlotColorContext, 'monochrome' | 'grayscale'>,
): PlotFillPaint | null {
  if (!secStyle?.fillColor || ctx.monochrome) return null;
  const alpha = Math.max(0, Math.min(1, secStyle.fillOpacity ?? 1));
  if (alpha <= 1e-4) return null;
  const norm = normalizeHex(secStyle.fillColor);
  const color = ctx.grayscale ? toGrayscaleHex(norm) : norm;
  return { color, alpha };
}
