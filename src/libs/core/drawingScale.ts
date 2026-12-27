/**
 * Drawing scales: the one list every scale picker offers, how a typed scale is read and how a scale is shown.
 *
 * A scale is stored as the N of 1:N (paper : model), as it always was: 1:50 is 50 and an enlargement is below 1,
 * so 5:1 is 0.2. Files that already hold 0.2 therefore open unchanged and are now shown as 5:1.
 * Pure functions only (no DOM, no React).
 */

/** ISO 5455 enlargements (50:1 … 2:1), full size and the reductions (with 1:2.5 and 1:25), largest drawing first. */
export const DRAWING_SCALES: readonly number[] = [0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

/** A short pick of {@link DRAWING_SCALES} for command-line chips, where the whole list does not fit. */
export const QUICK_DRAWING_SCALES: readonly number[] = [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];

/** The list for a picker that also offers Fit (0), with the current value added when it is not a listed scale. */
export function drawingScaleOptions(current?: number): number[] {
  const list = [0, ...DRAWING_SCALES];
  if (current === undefined || !Number.isFinite(current) || current < 0 || list.includes(current)) return list;
  return [...list, current].sort((a, b) => a - b);
}

/** 1:50, 1:1, 5:1 or 1:12.5. A value that is no scale (0 = Fit) gives `fit`. */
export function formatDrawingScale(scale: number, fit = 'Fit'): string {
  if (!Number.isFinite(scale) || scale <= 0) return fit;
  if (scale >= 1) return `1:${Number(scale.toPrecision(6))}`;
  const ratio = 1 / scale;
  const whole = Math.round(ratio);
  // A scale read back from a file (0.3333) is still the 3:1 the user chose.
  if (Math.abs(ratio - whole) <= 1e-3 * ratio) return `${whole}:1`;
  return `${Number(ratio.toPrecision(4))}:1`;
}

const NUM = String.raw`(\d+(?:[.,]\d*)?|[.,]\d+)`;
const SCALE_TEXT = new RegExp(String.raw`^\s*(?:${NUM}\s*[:/]\s*${NUM}|${NUM})\s*$`);

/**
 * The N of 1:N for what the user typed, read the same in every place: "1:20", "1/20" and "20" are 1:20, "5:1" is
 * 5:1 (0.2), and "0.2" or "0,2" is 1:0.2 = 5:1. Only a ratio with 1 on one side is a scale ("2:50" is not).
 * "0" is Fit where `allowFit` is set. Anything else returns null so the caller can say so.
 */
export function parseDrawingScale(text: string, opts: { allowFit?: boolean; readComma?: (value: string) => number | null } = {}): number | null {
  const m = SCALE_TEXT.exec(text);
  if (!m) return null;
  // Command input observes the user's comma setting on either side of a ratio.
  const num = (s: string) => s.includes(',') && opts.readComma ? (opts.readComma(s) ?? NaN) : Number(s.replace(',', '.'));
  if (m[3] !== undefined) {
    const n = num(m[3]);
    if (!Number.isFinite(n)) return null;
    if (n === 0) return opts.allowFit ? 0 : null;
    return n;
  }
  const paper = num(m[1]);
  const model = num(m[2]);
  if (!(paper > 0) || !(model > 0) || !Number.isFinite(paper) || !Number.isFinite(model)) return null;
  if (paper === 1) return model;
  if (model === 1) return 1 / paper;
  return null;
}
