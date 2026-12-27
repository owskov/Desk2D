import type { TableEntity } from './types';
import { CJK_TEXT_RE, estimateTextWidth, TABLE_TITLE_SCALE } from './textMetrics';
import { tableCellInset } from './entityOps';

/** Default data/header row height as a multiple of `textHeight` (matches `TABLE_TITLE_ROW = 2.2`). */
export const TABLE_ROW_HEIGHT_RATIO = 2.2;
/** Minimum row height as a multiple of `textHeight` so ascenders + descenders keep breathing room. */
export const TABLE_MIN_ROW_HEIGHT_RATIO = 1.8;
/** Minimum column width as a multiple of `textHeight` so empty or short columns stay legible. */
export const TABLE_MIN_COL_WIDTH_RATIO = 4.5;

const round4 = (n: number): number => Number(n.toFixed(4));

const NARROW_CHARS = new Set(['i', 'l', 'I', '1', '.', ',', ':', ';', '|', "'", '!', '`', '(', ')', '[', ']']);
const WIDE_CHARS = new Set(['M', 'W', 'm', 'w', '@', '%', 'Ø', 'Æ', 'Œ']);

/**
 * Conservative shown text width in drawing units for table layout & fit calculations across
 * Canvas (Segoe UI), Vector PDF (Helvetica), SVG (Arial), and DXF/DWG (standard CAD fonts).
 */
export function tableTextRequiredWidth(text: string, capHeight: number, bold = false): number {
  if (!text || capHeight <= 0) return 0;
  let perChar = 0;
  for (const ch of text) {
    if (CJK_TEXT_RE.test(ch)) perChar += 1.06;
    else if (WIDE_CHARS.has(ch)) perChar += 1.16;
    else if (NARROW_CHARS.has(ch)) perChar += 0.48;
    else if (ch >= 'A' && ch <= 'Z') perChar += 0.92;
    else perChar += 0.77;
  }
  const weightScale = bold ? 1.08 : 1.0;
  const charEst = perChar * capHeight * weightScale;
  const baseEst = estimateTextWidth(text, capHeight) * (bold ? 1.06 : 1.0);
  return Math.max(charEst, baseEst);
}

/**
 * Minimum column width in drawing units so `text` at `textHeight` stays cleanly inside the cell
 * with symmetric horizontal air (`tableCellInset` on both sides plus a crisp visual margin).
 */
export function tableCellMinWidth(text: string, textHeight: number, bold = false): number {
  const th = Math.max(0.001, textHeight);
  const textW = tableTextRequiredWidth(text, th, bold);
  if (textW <= 0) return th * TABLE_MIN_COL_WIDTH_RATIO;
  // Account for tableCellInset(th, cw) = min(th / 3, cw / 10) on BOTH left and right edges,
  // plus extra horizontal air (0.5 * th) so letters never touch the right cell border.
  const padded = textW + th * 0.5;
  const withStdInset = padded + (2 * th) / 3;
  const withRatioInset = padded / 0.8;
  return Math.max(withStdInset, withRatioInset);
}

/**
 * Compute proportional `colWidths` and `rowHeights` for a new table at `textHeight`.
 * Shared single source of truth for TABLE, DATALINK, and WORKSHEET.
 */
export function computeTableLayout(
  cells: readonly (readonly string[])[],
  textHeight: number,
  options?: {
    title?: string;
    rowHeightRatio?: number;
    minColWidthRatio?: number;
    evaluateText?: (raw: string) => string;
  },
): { colWidths: number[]; rowHeights: number[] } {
  const th = Math.max(0.001, Number.isFinite(textHeight) ? textHeight : 2.5);
  const rowCount = cells.length;
  const colCount = rowCount > 0 ? Math.max(...cells.map((r) => r.length), 0) : 0;
  const minColW = th * (options?.minColWidthRatio ?? TABLE_MIN_COL_WIDTH_RATIO);
  const rowH = round4(th * (options?.rowHeightRatio ?? TABLE_ROW_HEIGHT_RATIO));
  const evalText = options?.evaluateText ?? ((s: string) => s);

  const colWidths = Array.from({ length: colCount }, (_, c) => {
    let w = minColW;
    for (let r = 0; r < rowCount; r++) {
      const raw = cells[r]?.[c] ?? '';
      if (!raw) continue;
      const shown = evalText(raw);
      w = Math.max(w, tableCellMinWidth(shown, th, r === 0));
    }
    return round4(w);
  });

  if (options?.title && colCount > 0) {
    const titleShown = evalText(options.title);
    const titleCap = th * TABLE_TITLE_SCALE;
    const titleNeed = tableCellMinWidth(titleShown, titleCap, true);
    const totalW = colWidths.reduce((a, b) => a + b, 0);
    if (totalW < titleNeed && totalW > 0) {
      const factor = titleNeed / totalW;
      for (let c = 0; c < colCount; c++) {
        colWidths[c] = round4(colWidths[c] * factor);
      }
    }
  }

  const rowHeights = Array.from({ length: rowCount }, () => rowH);
  return { colWidths, rowHeights };
}

/**
 * Resize an existing table to a new `textHeight`: scales column widths, row heights and title band
 * proportionally while preserving user-customized column proportions and guaranteeing that no cell
 * text or title overflows its cell.
 */
export function resizeTableForTextHeight(
  table: TableEntity,
  nextTextHeight: number,
  options?: { evaluateText?: (raw: string) => string },
): TableEntity {
  if (!Number.isFinite(nextTextHeight) || nextTextHeight <= 0) return table;
  const th = Math.max(0.001, nextTextHeight);
  const scale = table.textHeight > 0 ? th / table.textHeight : 1;
  const evalText = options?.evaluateText ?? ((s: string) => s);
  const minRowH = th * TABLE_MIN_ROW_HEIGHT_RATIO;

  const nextColWidths = Array.from({ length: table.cols }, (_, c) => {
    const prev = table.colWidths[c];
    const scaled = prev !== undefined && prev > 0 ? prev * scale : th * TABLE_MIN_COL_WIDTH_RATIO;
    let minNeed = th * TABLE_MIN_COL_WIDTH_RATIO;
    for (let r = 0; r < table.rows; r++) {
      const raw = table.cells[r]?.[c] ?? '';
      if (!raw) continue;
      minNeed = Math.max(minNeed, tableCellMinWidth(evalText(raw), th, r === 0));
    }
    // Preserve exact proportional scaling (bit-for-bit) when already wide enough for the text.
    return scaled >= minNeed - 1e-3 * Math.max(1, scale) ? scaled : round4(minNeed);
  });

  if (table.title && table.cols > 0) {
    const titleCap = th * TABLE_TITLE_SCALE;
    const titleNeed = tableCellMinWidth(evalText(table.title), titleCap, true);
    const totalW = nextColWidths.reduce((a, b) => a + b, 0);
    if (totalW < titleNeed - 1e-3 * Math.max(1, scale) && totalW > 0) {
      const factor = titleNeed / totalW;
      for (let c = 0; c < table.cols; c++) {
        nextColWidths[c] = round4(nextColWidths[c] * factor);
      }
    }
  }

  const nextRowHeights = Array.from({ length: table.rows }, (_, r) => {
    const prev = table.rowHeights[r];
    const scaled = prev !== undefined && prev > 0 ? prev * scale : th * TABLE_ROW_HEIGHT_RATIO;
    return scaled >= minRowH - 1e-3 * Math.max(1, scale) ? scaled : round4(minRowH);
  });

  return {
    ...table,
    textHeight: th,
    colWidths: nextColWidths,
    rowHeights: nextRowHeights,
  };
}

/**
 * Horizontal width factor (<= 1) for DXF/DWG text inside a cell or title band so text in a narrow
 * or legacy column compresses cleanly like Canvas `maxWidth`, PDF `Tz`, and SVG `textLength`
 * instead of overflowing past the cell border.
 */
export function tableTextWidthFactor(
  text: string,
  capHeight: number,
  cellWidth: number,
  bold = false,
): number {
  if (!text || capHeight <= 0 || cellWidth <= 0) return 1;
  const inset = tableCellInset(capHeight, cellWidth);
  const available = cellWidth - 2 * inset;
  if (available <= 1e-6) return 1;
  const needed = tableTextRequiredWidth(text, capHeight, bold);
  if (needed <= available) return 1;
  return Math.max(0.25, available / needed);
}
