/**
 * Text height is the height of capital letters (ISO 3098), as DWG/DXF from other CAD programs store it: a 10 mm
 * TEXT in Arial, Segoe UI, txt.shx or simplex.shx has a capital H exactly 10 mm tall. Chinese, Japanese and
 * Korean have no capitals; there the characters are the text height, as with the CAD Chinese big font.
 * Every output (screen, PNG, PDF, SVG, print) draws text so, and everything that computes with the shown size
 * of text uses the numbers here.
 */

/** Cap height of Segoe UI, the font Windows shows text in (OS/2 capHeight 1434 of 2048 units). */
export const SEGOE_UI_CAP_EM = 1434 / 2048;
/** Cap height of Arial (1467 of 2048), the first sans font of an SVG and the system sans of macOS. */
export const ARIAL_CAP_EM = 1467 / 2048;
/** Cap height of the PDF base font Helvetica (AFM CapHeight 718). */
export const HELVETICA_CAP_EM = 0.718;
/** Height of the Greek capitals of the PDF base font Symbol (AFM glyph boxes 0…673). */
export const SYMBOL_CAP_EM = 0.673;
/** Ink height of Chinese characters in Desk2D's bundled CJK font (中国测试图: −0.080…0.840 em). */
export const CJK_PDF_FACE_EM = 0.92;
/** Ink height of Chinese characters in Microsoft YaHei, which SVG viewers on Windows use (中国测试图: −0.141…0.836 em). */
export const CJK_SVG_FACE_EM = 0.977;

/**
 * Font size of shown text per unit of text height where no font can be measured (engine estimates, TXTEXP).
 * The screen measures the font it really draws with instead (see `renderer/cadText.ts`).
 */
export const TEXT_DISPLAY_FONT_SCALE = 1 / SEGOE_UI_CAP_EM;

/** Average advance of a character of shown sans text, in text heights (Segoe UI and Arial both 0.77). */
export const TEXT_CHAR_WIDTH = 0.77;
/** Top of the ascenders above the baseline, in text heights (b, d, l, Å reach about 1.04 h). */
export const TEXT_ASCENT = 1.05;
/** Bottom of the descenders below the baseline, in text heights (g, j, p, y). */
export const TEXT_DESCENT = 0.3;

/** Desk2D's MTEXT line spacing value for single spacing; it is the AutoCAD line spacing factor 1.0. */
export const MTEXT_SINGLE_SPACING = 1.35;
/** Baseline to baseline at single spacing, in text heights (AutoCAD: 5/3 × height). */
export const TEXT_LINE_PITCH = 5 / 3;

/** Baseline to baseline of MTEXT lines with Desk2D's `lineSpacing` (1.35 = single spacing = 5/3 × height). */
export function mtextLinePitch(height: number, lineSpacing: number | undefined): number {
  const s = lineSpacing && lineSpacing > 0 ? lineSpacing : MTEXT_SINGLE_SPACING;
  return (height * TEXT_LINE_PITCH * s) / MTEXT_SINGLE_SPACING;
}

/** DWG/DXF line spacing factor (group 44) of a Desk2D `lineSpacing`. */
export function lineSpacingToDxfFactor(lineSpacing: number | undefined): number {
  const s = lineSpacing && lineSpacing > 0 ? lineSpacing : MTEXT_SINGLE_SPACING;
  return s / MTEXT_SINGLE_SPACING;
}

/** Desk2D `lineSpacing` of a DWG/DXF line spacing factor (group 44; missing or 0 means 1.0). */
export function dxfFactorToLineSpacing(factor: number | undefined): number {
  const f = factor && factor > 0 ? factor : 1;
  return f * MTEXT_SINGLE_SPACING;
}

/**
 * Chinese, Japanese and Korean characters (ideographs, kana, hangul, CJK punctuation and full-width forms),
 * which are sized by their character height instead of a capital height.
 */
export const CJK_TEXT_RE =
  /[\u1100-\u11ff\u2e80-\u2fdf\u3000-\u303f\u3040-\u30ff\u3100-\u31ff\u3200-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[\ud840-\ud87f][\udc00-\udfff]/u;

/** Split `text` into runs that are all CJK or all other characters, in order. */
export function splitCjkRuns(text: string): Array<{ text: string; cjk: boolean }> {
  const runs: Array<{ text: string; cjk: boolean }> = [];
  for (const ch of text) {
    const cjk = CJK_TEXT_RE.test(ch);
    const last = runs[runs.length - 1];
    if (last && last.cjk === cjk) last.text += ch;
    else runs.push({ text: ch, cjk });
  }
  return runs;
}

/** Estimated shown width of a line of text, in drawing units (CJK characters count about 1.0 h, the rest 0.77 h). */
export function estimateTextWidth(text: string, height: number, widthFactor = 1): number {
  let w = 0;
  for (const ch of text) w += CJK_TEXT_RE.test(ch) ? 1.02 : TEXT_CHAR_WIDTH;
  return w * height * widthFactor;
}

/** Stacked fractions in MTEXT (`\S1/2;`): digit height, numerator and denominator baselines and bar, in heights of the run. */
export const MTEXT_STACK_CAP = 0.5;
/** Numerator baseline above the line's baseline. */
export const MTEXT_STACK_TOP = 0.55;
/** Denominator baseline below the line's baseline (its digits reach up to 0.42). */
export const MTEXT_STACK_BOTTOM = 0.08;
/** Fraction bar above the line's baseline. */
export const MTEXT_STACK_BAR = 0.485;

/** Table title text height as a multiple of the table's text height. */
export const TABLE_TITLE_SCALE = 1.1;
/** Title row height of a table as a multiple of its text height. */
export const TABLE_TITLE_ROW = 2.2;

/** Baseline (y up) of text with capitals `capHeight` tall, centred in a table row whose top is at `rowTop`. */
export function tableTextBaseline(rowTop: number, rowHeight: number, capHeight: number): number {
  return rowTop - (rowHeight + capHeight) / 2;
}

/** Insertion point of a leader's text: 0.4 × height after the last point, capitals centred on it (y up). */
export function leaderTextOrigin(last: { x: number; y: number }, textHeight: number): { x: number; y: number } {
  return { x: last.x + textHeight * 0.4, y: last.y - textHeight * 0.5 };
}

/**
 * Insertion point and horizontal alignment of a leader's text, following the final segment's horizontal direction:
 * right-pointing or vertical leaders stay left-aligned to the right of the landing point; left-pointing leaders
 * right-align to the left of the landing point so the leader line stops cleanly before the text (as in standard CAD).
 */
export function leaderTextPlacement(
  points: readonly { x: number; y: number }[],
  textHeight: number,
): { origin: { x: number; y: number }; align: 'left' | 'right' } {
  const last = points[points.length - 1];
  let pointsLeft = false;
  for (let i = points.length - 2; i >= 0; i--) {
    const dx = last.x - points[i].x;
    if (Math.abs(dx) > 1e-6) {
      pointsLeft = dx < 0;
      break;
    }
  }
  const gap = textHeight * 0.4;
  return {
    origin: { x: last.x + (pointsLeft ? -gap : gap), y: last.y - textHeight * 0.5 },
    align: pointsLeft ? 'right' : 'left',
  };
}

/** Height of an MTEXT of `lineCount` lines: from the top of the first capitals to the descenders of the last line. */
export function mtextShownHeight(lineCount: number, height: number, lineSpacing: number | undefined): number {
  return (Math.max(1, lineCount) - 1) * mtextLinePitch(height, lineSpacing) + height * (1 + TEXT_DESCENT);
}

/** Font size of shown text for an indent or bullet given in em (rich MTEXT `\pxi…;`), in drawing units per em. */
export function textEmSize(height: number): number {
  return height * TEXT_DISPLAY_FONT_SCALE;
}

/**
 * Registered application name that marks a DWG/DXF whose MTEXT line spacing (group 44) is the AutoCAD factor.
 * Files from older Desk2D register `DESK2D` without it; they stored Desk2D's own `lineSpacing` in group 44.
 */
export const DESK2D_TEXT_CAP_APPID = 'DESK2D_TEXTCAP';

/**
 * MTEXT read from a file of an older Desk2D (DESK2D registered, DESK2D_TEXTCAP not): group 44 held Desk2D's own
 * `lineSpacing`, which reading turned into `factor × 1.35`. Undo that so the lines keep the spacing they were drawn with.
 */
export function restoreLegacyDesk2dMTextSpacing(lists: Iterable<ReadonlyArray<{ type: string; lineSpacing?: number }>>): void {
  const seen = new Set<object>();
  for (const list of lists) {
    for (const e of list) {
      if (e.type === 'mtext' && e.lineSpacing && e.lineSpacing > 0 && !seen.has(e)) {
        seen.add(e);
        e.lineSpacing = e.lineSpacing / MTEXT_SINGLE_SPACING;
      }
    }
  }
}
