/**
 * Sheet paper from a DXF/DWG layout when its plot settings have no paper size (toast-over-gembanner-01, User Test S4).
 *
 * An unused layout of a drawing template (often "Layout2") is stored with paper width and height 0. Desk2D then
 * shows it on a size guessed from the sheet limits (12×9 inch limits round to A4) and used to say nothing. Now:
 * - when the file still names the paper (the canonical media name, such as `ISO_A3_(420.00_x_297.00_MM)`,
 *   `ANSI_B_(17.00_x_11.00_Inches)` or `Letter`), that paper is kept;
 * - otherwise the sheet keeps the guessed size and the open says so (`guessedSheetPapers`).
 */

/** Paper of a canonical media name in mm, as printed (width × height), or null when the name gives none. */
export function paperFromMediaName(name: string | undefined | null): { w: number; h: number } | null {
  const raw = String(name ?? '').trim();
  if (!raw) return null;
  // `ISO_A3_(420.00_x_297.00_MM)`, `ANSI_B_(17.00_x_11.00_Inches)`, `ISO_full_bleed_A4_(297.00_x_210.00_MM)`.
  const m = /\(\s*(\d+(?:[.,]\d+)?)\s*[_ ]?x[_ ]?\s*(\d+(?:[.,]\d+)?)\s*[_ ]?(mm|millimet(?:er|re)s?|in|inch(?:es)?|")\s*\)/i.exec(raw);
  if (m) {
    const f = /^m/i.test(m[3]) ? 1 : 25.4;
    const w = parseFloat(m[1].replace(',', '.')) * f;
    const h = parseFloat(m[2].replace(',', '.')) * f;
    return w > 10 && h > 10 ? { w, h } : null;
  }
  const key = raw.toUpperCase().replace(/[\s-]+/g, '_');
  const named: Record<string, [number, number]> = {
    A0: [1189, 841], A1: [841, 594], A2: [594, 420], A3: [420, 297], A4: [297, 210],
    ISO_A0: [1189, 841], ISO_A1: [841, 594], ISO_A2: [594, 420], ISO_A3: [420, 297], ISO_A4: [297, 210],
    LETTER: [279.4, 215.9], ANSI_A: [279.4, 215.9], ANSI_B: [431.8, 279.4], ANSI_C: [558.8, 431.8], ANSI_D: [863.6, 558.8],
    ARCH_D: [914.4, 609.6],
  };
  const hit = named[key];
  return hit ? { w: hit[0], h: hit[1] } : null;
}

/** Sheets whose paper the file did not give, per opened drawing (kept with the document object, never saved). */
const guessed = new WeakMap<object, string[]>();

export function noteGuessedSheetPaper(doc: object, sheetName: string): void {
  const list = guessed.get(doc) ?? [];
  list.push(sheetName);
  guessed.set(doc, list);
}

/** The names of the sheets of a just-opened drawing that got a guessed paper size. */
export function guessedSheetPapers(doc: object): readonly string[] {
  return guessed.get(doc) ?? [];
}

/** The same note on a copy of the document (a reader step that returns a new document object). */
export function carryGuessedSheetPaper(from: object, to: object): void {
  if (from === to) return;
  for (const name of guessedSheetPapers(from)) noteGuessedSheetPaper(to, name);
}
