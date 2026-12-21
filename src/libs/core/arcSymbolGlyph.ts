/**
 * The arc-length symbol ⌒ (U+2312) is missing from many system fonts (for
 * example the default fonts of headless Linux browsers), where it renders as
 * an empty box. Canvas and SVG therefore draw it as a stroke, like the PDF
 * stroke font, so the label never depends on an installed font.
 *
 * Units are em of the label font: x to the right of the glyph origin, y up from
 * the baseline. The parabola passes through the same end points and apex as
 * the PDF stroke glyph (0.08,0.22) → (0.34,0.56) → (0.60,0.22).
 */
export const ARC_LENGTH_SYMBOL = '⌒';
export const ARC_SYMBOL_ADVANCE_EM = 0.68;
export const ARC_SYMBOL_STROKE_EM = 0.085;
export const ARC_SYMBOL_CURVE_EM = {
  start: { x: 0.08, y: 0.22 },
  control: { x: 0.34, y: 0.9 },
  end: { x: 0.6, y: 0.22 },
} as const;
/** Highest inked point including half the stroke. */
export const ARC_SYMBOL_ASCENT_EM = 0.56 + ARC_SYMBOL_STROKE_EM / 2;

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
