import { hexToRgb, resolvePlotGradientColor, toGrayscaleHex, type SheetPlotColorContext } from './colors';
import type { CadDocument, CadEntity, GradientEntity, RegionEntity, SectionStyle } from './types';

/**
 * Shared fill & opacity rules for vector PDF output, Paper Space sheets, and Plot Preview.
 *
 * Keeping these calculations in one place ensures the live preview in Plot PDF and Paper Space
 * cannot drift from what `multiPagePdf.ts` writes to the PDF file:
 * - Entity transparency overrides layer transparency. Drafting fades (locked layers,
 *   Xref opacity and SOLID preview opacity) are ignored. PDF/A suppresses transparency.
 * - Gradients print as a flat mid-tone resolved through `resolvePlotGradientColor`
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

/** PDF graphics state for an entity. Block and Xref children have their own graphics state. */
export function resolvePlotEntityAlpha(
  entity: Pick<CadEntity, 'type' | 'transparency'>,
  layerTransparency?: number,
  pdfA = false,
): number {
  if (pdfA || entity.type === 'xref' || entity.type === 'insert') return 1;
  const transparency = entity.transparency ?? layerTransparency ?? 0;
  return transparency > 0 ? Math.max(0.08, 1 - transparency) : 1;
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('');
}

function normalizeHex(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r, g, b);
}

/** Region paint is relative to the entity's opacity. PDF/A flattens the tint onto white paper. */
export function regionFillPaint(
  region: RegionEntity, pen: string, section?: SectionStyle,
  plot?: SheetPlotColorContext,
): PlotFillPaint | null {
  const paint = section?.fillColor
    ? resolvePlotSectionFillPaint(section, plot ?? { monochrome: false, grayscale: false })
    : { color: pen, alpha: Math.max(0, Math.min(1, region.fillOpacity ?? 0.16)) };
  if (!paint || !paint.alpha) return null;
  if (!plot?.pdfA || paint.alpha === 1) return paint;
  const [r, g, b] = hexToRgb(paint.color);
  const tint = (v: number) => 255 + (v - 255) * paint.alpha;
  return { color: rgbToHex(tint(r), tint(g), tint(b)), alpha: 1 };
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
    alpha: 1,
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
