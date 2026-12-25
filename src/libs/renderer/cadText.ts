import { CJK_TEXT_RE, SEGOE_UI_CAP_EM, splitCjkRuns } from '@core/textMetrics';

/**
 * CAD text on the canvas: the capitals of a text are its height, and Chinese, Japanese and Korean characters
 * are as tall as the capitals. The browser's fonts differ between systems (Segoe UI cap 0.700 em, Arial 0.716,
 * Liberation Sans 0.688), so the cap height and the CJK character height of the font really used are measured
 * once per canvas, font list and weight, and the font size is chosen from them.
 */

/** Sans font list for CAD text on the canvas. */
export const CAD_SANS = '"Inter", "Segoe UI", Arial, sans-serif';
export const CAD_SERIF = 'Georgia, "Times New Roman", serif';
export const CAD_MONO = 'ui-monospace, Consolas, monospace';

const MEASURE_PX = 256;
const CJK_SAMPLE = '中国测试图';

interface FontMetrics {
  cap: number;
  cjk: number;
}
const cache = new WeakMap<object, Map<string, Map<string, FontMetrics>>>();
let lastCtx: object | null = null;
let lastFamily = '';
let lastWeight = '';
let lastMetrics: FontMetrics | null = null;

function measure(ctx: CanvasRenderingContext2D, family: string, weight: string): FontMetrics {
  const prev = ctx.font;
  ctx.font = `${weight} ${MEASURE_PX}px ${family}`;
  const h = ctx.measureText('H');
  const z = ctx.measureText(CJK_SAMPLE);
  ctx.font = prev;
  const capRaw = (h?.actualBoundingBoxAscent ?? NaN) / MEASURE_PX;
  const cap = Number.isFinite(capRaw) && capRaw > 0.4 && capRaw < 1 ? capRaw : SEGOE_UI_CAP_EM;
  const cjkRaw = ((z?.actualBoundingBoxAscent ?? NaN) + (z?.actualBoundingBoxDescent ?? NaN)) / MEASURE_PX;
  const cjk = Number.isFinite(cjkRaw) && cjkRaw > 0.6 && cjkRaw < 1.3 ? cjkRaw : 0.977;
  return { cap, cjk };
}

/** Cap height and CJK character height, in em, of `weight family` on this canvas. */
export function cadFontMetrics(ctx: CanvasRenderingContext2D, family: string, weight: string): FontMetrics {
  // Most texts in a frame use the same font as the one before: answer those without the map lookups.
  if (ctx === lastCtx && family === lastFamily && weight === lastWeight && lastMetrics) return lastMetrics;
  let byFamily = cache.get(ctx);
  if (!byFamily) {
    byFamily = new Map();
    cache.set(ctx, byFamily);
  }
  let byWeight = byFamily.get(family);
  if (!byWeight) {
    byWeight = new Map();
    byFamily.set(family, byWeight);
  }
  let m = byWeight.get(weight);
  if (!m) {
    m = measure(ctx, family, weight);
    byWeight.set(weight, m);
  }
  lastCtx = ctx;
  lastFamily = family;
  lastWeight = weight;
  lastMetrics = m;
  return m;
}

/** Font size in px whose capitals are `capPx` tall. */
export function cadFontPx(ctx: CanvasRenderingContext2D, capPx: number, family: string, weight: string): number {
  return capPx / cadFontMetrics(ctx, family, weight).cap;
}

/** Whether `text` has characters that are sized as CJK. */
export function hasCjk(text: string): boolean {
  return CJK_TEXT_RE.test(text);
}

/**
 * Set the font for a CAD text whose capitals are `capPx` tall and return its font size in px.
 * `style` is the CSS font-style prefix (`''` or `'italic '`).
 */
export function setCadFont(ctx: CanvasRenderingContext2D, capPx: number, family: string, weight: string, style = ''): number {
  const px = cadFontPx(ctx, capPx, family, weight);
  ctx.font = `${style}${weight} ${px}px ${family}`;
  return px;
}

/** Width in px of `text` with capitals `capPx` tall (CJK runs at their own size). Leaves the Latin font set. */
export function measureCadText(ctx: CanvasRenderingContext2D, text: string, capPx: number, family: string, weight: string, style = ''): number {
  if (!hasCjk(text)) {
    setCadFont(ctx, capPx, family, weight, style);
    return ctx.measureText(text).width;
  }
  const m = cadFontMetrics(ctx, family, weight);
  const latin = `${style}${weight} ${capPx / m.cap}px ${family}`;
  const cjk = `${style}${weight} ${capPx / m.cjk}px ${family}`;
  let w = 0;
  for (const run of splitCjkRuns(text)) {
    ctx.font = run.cjk ? cjk : latin;
    w += ctx.measureText(run.text).width;
  }
  ctx.font = latin;
  return w;
}

/**
 * Fill `text` with capitals `capPx` tall at (x, y) on the current baseline, aligned by `align`. Text without
 * CJK goes to `fill` unchanged (it may draw symbols itself); text with CJK is drawn as runs, each at its size.
 * Leaves the Latin font set.
 */
export function fillCadText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  capPx: number,
  family: string,
  weight: string,
  style: string,
  align: CanvasTextAlign,
  fill?: (text: string, x: number, y: number, fontPx: number) => void,
): void {
  if (!hasCjk(text)) {
    const px = setCadFont(ctx, capPx, family, weight, style);
    ctx.textAlign = align;
    if (fill) fill(text, x, y, px);
    else ctx.fillText(text, x, y);
    return;
  }
  const m = cadFontMetrics(ctx, family, weight);
  const latin = `${style}${weight} ${capPx / m.cap}px ${family}`;
  const cjk = `${style}${weight} ${capPx / m.cjk}px ${family}`;
  const runs = splitCjkRuns(text);
  const widths: number[] = [];
  let total = 0;
  for (const run of runs) {
    ctx.font = run.cjk ? cjk : latin;
    const w = ctx.measureText(run.text).width;
    widths.push(w);
    total += w;
  }
  let cx = align === 'center' ? x - total / 2 : align === 'right' || align === 'end' ? x - total : x;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  for (let i = 0; i < runs.length; i++) {
    ctx.font = runs[i].cjk ? cjk : latin;
    ctx.fillText(runs[i].text, cx, y);
    cx += widths[i];
  }
  ctx.textAlign = prevAlign;
  ctx.font = latin;
}
