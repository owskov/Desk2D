/**
 * The arc-length symbol ⌒ (U+2312) is missing from many system fonts (for
 * example the default fonts of headless Linux browsers), where it renders as
 * an empty box. Canvas, SVG, and PDF therefore draw it as a true semicircular
 * circular arc stroke so it reads unambiguously as an arc symbol (never a
 * pointy `^` caret) and never depends on an installed font.
 *
 * Units are em of the label font: x to the right of the glyph origin, y up from
 * the baseline. The upper semicircle sits at (cx=0.42, cy=0.16) with radius 0.34,
 * spanning x=[0.08..0.76] and rising to a smooth rounded crown at y=0.50.
 */
export const ARC_LENGTH_SYMBOL = '⌒';
export const ARC_SYMBOL_ADVANCE_EM = 0.84;
export const ARC_SYMBOL_STROKE_EM = 0.08;
export const ARC_SYMBOL_ARC_EM = {
  cx: 0.42,
  cy: 0.16,
  radius: 0.34,
} as const;
/** Highest inked point including half the stroke. */
export const ARC_SYMBOL_ASCENT_EM = ARC_SYMBOL_ARC_EM.cy + ARC_SYMBOL_ARC_EM.radius + ARC_SYMBOL_STROKE_EM / 2;

export type DimLabelRun = { kind: 'text'; text: string } | { kind: 'arcSymbol' };

/** Split one label row into font text and vector ⌒ glyphs. */
export function splitArcSymbolRuns(row: string): DimLabelRun[] {
  const runs: DimLabelRun[] = [];
  let text = '';
  for (const ch of row) {
    if (ch === ARC_LENGTH_SYMBOL) {
      if (text) runs.push({ kind: 'text', text });
      text = '';
      runs.push({ kind: 'arcSymbol' });
    } else text += ch;
  }
  if (text) runs.push({ kind: 'text', text });
  return runs;
}
