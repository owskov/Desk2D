import type { Point2D } from '@geom/index';
import { CJK_PDF_FACE_EM, CJK_TEXT_RE, HELVETICA_CAP_EM } from '@core/textMetrics';
import { measurePdfTextEm } from './multiPagePdf';
import { CONSOLAS_PER_CAP, GEORGIA_CAP_EM, georgiaAdvanceEm } from './pdfUnicodeAndImages';

/**
 * Joins the text pieces of a PDF into words and lines. Many writers place every glyph on its own (one Tj per letter),
 * so an import gave one text per letter. A piece joins the one before it on the same baseline when font, size,
 * direction, width, colour and layer match and the gap is that of ordinary text: none (kerning, letter spacing) or one
 * word space. A wider gap (a new column, the next field of a title block) splits. In doubt, nothing is joined.
 */

/** One imported text, with where its last glyph ends. Only pieces whose glyph widths are known take part. */
export interface PdfTextRun {
  entity: {
    text: string;
    position: Point2D;
    /** Height of the capitals (Chinese, Japanese, Korean: of the characters), in drawing units. */
    height: number;
    widthFactor?: number;
    layer: string;
    color: string;
    fontFamily?: string;
    bold?: boolean;
    italic?: boolean;
  };
  page: number;
  /** End of the last visible glyph on the baseline, in drawing units. */
  end: Point2D;
  /** Font size in the PDF, in drawing units. */
  size: number;
  /** Height of the font's capitals as a share of its size (the entity's height is size × capEm, CJK aside). */
  capEm: number;
  rotation: number;
  widthFactor: number;
  /** The PDF font, without a subset prefix. */
  font: string;
  /**
   * A text that cannot be joined (its glyph widths are unknown, or it holds /ActualText). It never joins, but no
   * two pieces join across it. Its `end` is estimated from Desk2D's own text width.
   */
  blocker?: boolean;
}

export interface PdfDividerSegment {
  page: number;
  p1: Point2D;
  p2: Point2D;
}

export interface PdfTextJoinResult {
  /** The entities that were joined into an earlier one, to be dropped. */
  removed: Set<object>;
  /** How many pieces were joined, and into how many texts. */
  pieces: number;
  texts: number;
}

/** Up to this gap (in em) the next glyph continues the word: kerning and letter spacing. Word spaces are 0.2–0.35 em. */
const TIGHT_EM = 0.17;
/** Up to this gap, one word space. Wider is a new column or field. */
const WORD_EM = 0.55;
/** Monospace fonts (e.g. Courier) have a 0.60 em single word space; two spaces (1.20 em) still split. */
const MONO_WORD_EM = 0.65;
/** Pieces may overlap this much (kerning) and still continue. */
const OVERLAP_EM = 0.2;
/** A digit followed by a digit joins only when the next glyph starts at most this far after (two table cells never fuse). */
const DIGIT_EM = 0.06;
/** Baselines within this offset are the same line; a raised or lowered piece is not. */
const BASELINE_EM = 0.05;
const ROTATION_TOL = 0.002;
/** Most pieces that may lie between two candidates before the join is given up (duplicates drawn twice). */
const MAX_BETWEEN = 16;

const CJK = /[\u2E80-\u303F\u3040-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]|[\u{20000}-\u{3FFFF}]/u;
const DIGIT_TAIL = /\d$/;
const NUMBER_HEAD = /^[-−+]?[.,]?\d/;
const LIGATURES: Record<string, string> = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };
/** Spacing accents a writer draws over the previous letter, as combining marks. */
const SPACING_ACCENTS: Record<string, string> = {
  '`': '\u0300', '´': '\u0301', 'ˆ': '\u0302', '^': '\u0302', '˜': '\u0303', '~': '\u0303', '¯': '\u0304', '˘': '\u0306',
  '˙': '\u0307', '¨': '\u0308', '˚': '\u030A', '˝': '\u030B', 'ˇ': '\u030C', '¸': '\u0327', '˛': '\u0328',
};

interface Item {
  run: PdfTextRun;
  along: number;
  across: number;
  alongEnd: number;
  key: number;
}

interface Chain {
  first: Item;
  text: string;
  alongEnd: number;
  /** Index of the chain's last piece in its line. */
  last: number;
  count: number;
}

const sameStyle = (a: PdfTextRun, b: PdfTextRun) =>
  a.page === b.page &&
  a.font === b.font &&
  a.entity.layer === b.entity.layer &&
  a.entity.color === b.entity.color &&
  a.entity.fontFamily === b.entity.fontFamily &&
  Boolean(a.entity.bold) === Boolean(b.entity.bold) &&
  Boolean(a.entity.italic) === Boolean(b.entity.italic) &&
  Math.abs(a.size - b.size) <= 0.01 * a.size &&
  Math.abs(a.widthFactor - b.widthFactor) <= 0.01 &&
  Math.abs(Math.atan2(Math.sin(a.rotation - b.rotation), Math.cos(a.rotation - b.rotation))) <= ROTATION_TOL;

const isCombiningAccent = (shown: string): boolean => /^\p{M}$/u.test(shown);
const spacingAccentMark = (shown: string): string | null => SPACING_ACCENTS[shown] ?? null;

/** One perpendicular divider segment projected into a text line's (along, across) frame, indexed by aMin. */
interface ProjectedDivider {
  a0: number;
  y0: number;
  a1: number;
  y1: number;
  aMin: number;
  aMax: number;
  yLo: number;
  yHi: number;
}

interface DividerIndex {
  segs: ProjectedDivider[];
  prefixMax: number[];
}

function buildDividerIndex(segments: readonly PdfDividerSegment[], ux: number, uy: number): DividerIndex {
  const segs: ProjectedDivider[] = [];
  for (const s of segments) {
    const a0 = s.p1.x * ux + s.p1.y * uy;
    const y0 = -s.p1.x * uy + s.p1.y * ux;
    const a1 = s.p2.x * ux + s.p2.y * uy;
    const y1 = -s.p2.x * uy + s.p2.y * ux;
    const dy = Math.abs(y1 - y0);
    if (!(dy > 1e-6)) continue;
    // Only segments nearly perpendicular to the text baseline (table/column dividers);
    // horizontal underlines, overlines, fraction bars and shallow diagonals are ignored.
    if (Math.abs(a1 - a0) > 0.25 * dy) continue;
    segs.push({
      a0, y0, a1, y1,
      aMin: Math.min(a0, a1),
      aMax: Math.max(a0, a1),
      yLo: Math.min(y0, y1),
      yHi: Math.max(y0, y1),
    });
  }
  segs.sort((x, y) => x.aMin - y.aMin);
  const prefixMax = new Array<number>(segs.length);
  let best = -Infinity;
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].aMax > best) best = segs[i].aMax;
    prefixMax[i] = best;
  }
  return { segs, prefixMax };
}

/** True when a perpendicular line segment crosses the text band strictly inside (gapStart, gapEnd). */
function hasDividerInGap(idx: DividerIndex | undefined, yBase: number, size: number, gapStart: number, gapEnd: number): boolean {
  if (!idx || idx.segs.length === 0 || !(gapEnd > gapStart)) return false;
  const { segs, prefixMax } = idx;
  // Largest index with aMin < gapEnd
  let lo = 0;
  let hi = segs.length - 1;
  let right = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (segs[mid].aMin < gapEnd) {
      right = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (right < 0) return false;
  const minSpan = 0.5 * size;
  const lowBand = yBase + 0.2 * size;
  const highBand = yBase + 0.55 * size;
  const yMid = yBase + 0.35 * size;
  for (let i = right; i >= 0 && prefixMax[i] > gapStart; i--) {
    const seg = segs[i];
    if (seg.aMax <= gapStart) continue;
    if (seg.yHi - seg.yLo < minSpan) continue;
    if (seg.yLo > lowBand || seg.yHi < highBand) continue;
    const t = (yMid - seg.y0) / (seg.y1 - seg.y0);
    const aCross = seg.a0 + (seg.a1 - seg.a0) * t;
    if (aCross > gapStart && aCross < gapEnd) return true;
  }
  return false;
}

/** The accent drawn over the last letter of `text`, composed into it, or null when it does not compose. */
function composeAccent(text: string, mark: string): string | null {
  const chars = Array.from(text);
  const lastChar = chars.pop();
  if (!lastChar || !/\p{L}/u.test(lastChar)) return null;
  const composed = (lastChar + mark).normalize('NFC');
  return Array.from(composed).length === 1 ? chars.join('') + composed : null;
}

/**
 * How `item` continues `chain`: the text to append, or null when it does not continue it. `score` is the size of the
 * gap, to pick the closest chain when pieces are drawn twice on the same spot.
 */
function continuation(
  chain: Chain,
  item: Item,
  line: Item[],
  index: number,
  dividers: DividerIndex | undefined,
): { text: string; score: number; accent: boolean } | null {
  const a = chain.first.run;
  const b = item.run;
  if (!sameStyle(a, b)) return null;
  const size = a.size;
  if (Math.abs(item.across - chain.first.across) > BASELINE_EM * size) return null;
  const g = (item.along - chain.alongEnd) / size;
  const shown = b.entity.text.trim();

  // An accent drawn over the last letter: non-spacing Unicode combining marks may sit at g <= 0.05,
  // while spacing glyphs (^, ~, ´, ¨ ...) only count as an accent when actually drawn on top of the letter (g < -0.12).
  let mark: string | null = null;
  if (isCombiningAccent(shown)) {
    if (g <= 0.05 && g >= -1.2) mark = shown;
  } else if (g <= -0.12 && g >= -1.2 && item.alongEnd <= chain.alongEnd + 0.25 * size) {
    mark = spacingAccentMark(shown);
  }
  if (mark !== null) {
    const composed = composeAccent(chain.text, mark);
    if (composed !== null) return { text: composed, score: Math.abs(g), accent: true };
  }
  const wordEm = a.entity.fontFamily === 'mono' ? MONO_WORD_EM : WORD_EM;
  if (g < -OVERLAP_EM || g > wordEm) return null;

  // Nothing else may stand in the gap (another font, colour or layer, a text that cannot join, or a table divider).
  // A copy of the same glyphs drawn on the same spot does not count: it lies over the pieces, not in the gap.
  const gapStart = chain.alongEnd + 0.05 * size;
  const gapEnd = item.along - 0.05 * size;
  if (index - chain.last - 1 > MAX_BETWEEN) return null;
  if (gapStart < gapEnd) {
    for (let k = chain.last + 1; k < index; k++) {
      const other = line[k];
      if (other.along < gapEnd && other.alongEnd > gapStart) return null;
    }
  }
  if (item.along > chain.alongEnd + 0.02 * size && hasDividerInGap(dividers, chain.first.across, size, chain.alongEnd, item.along)) {
    return null;
  }

  const tail = chain.text.trimEnd();
  const lead = b.entity.text;
  const leadSpace = /^\s/.test(lead);
  const lastChar = Array.from(tail).pop() ?? '';
  const firstChar = Array.from(shown)[0] ?? '';
  // Digits next to digits: only an exact or kerned continuation (kerning pulls "11" together; two cells never overlap).
  // A space or any wider gap between two numbers may be two cells of a table.
  if (DIGIT_TAIL.test(tail) && NUMBER_HEAD.test(shown)) {
    if (leadSpace || g > DIGIT_EM) return null;
    return { text: chain.text + lead, score: Math.abs(g), accent: false };
  }
  if (g <= TIGHT_EM) return { text: chain.text + lead, score: Math.abs(g), accent: false };
  // A word space. Chinese and Japanese are written without spaces: a gap there is a new field.
  if (CJK.test(lastChar) || CJK.test(firstChar)) return null;
  return { text: chain.text + (leadSpace ? '' : ' ') + lead, score: Math.abs(g), accent: false };
}

/** The height an imported text gets: that of its capitals, or of its characters when it holds Chinese, Japanese or Korean. */
const textHeight = (run: PdfTextRun, text: string) => run.size * (CJK_TEXT_RE.test(text) ? CJK_PDF_FACE_EM : run.capEm);

/**
 * Desk2D's own shown width of a text at width factor 1, measured in the font Desk2D actually draws
 * (sans: Helvetica/Arial, serif: Georgia, mono: Consolas; CJK characters at their character height).
 */
export function shownTextWidth(
  text: string,
  height: number,
  fontFamily: string | undefined,
  bold: boolean,
  italic = false,
): number {
  if (fontFamily === 'mono') {
    let hUnits = 0;
    for (const ch of Array.from(text)) {
      hUnits += CJK_TEXT_RE.test(ch) ? 1 / CJK_PDF_FACE_EM : CONSOLAS_PER_CAP;
    }
    return hUnits * height;
  }
  if (fontFamily === 'serif') {
    let total = 0;
    for (const ch of Array.from(text)) {
      if (CJK_TEXT_RE.test(ch)) {
        total += height / CJK_PDF_FACE_EM;
      } else {
        const cp = ch.codePointAt(0) ?? 0;
        const winAnsi = (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || /[€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/.test(ch);
        total += winAnsi
          ? (georgiaAdvanceEm(ch, bold, italic) * height) / GEORGIA_CAP_EM
          : (measurePdfTextEm(ch, bold) * height) / HELVETICA_CAP_EM;
      }
    }
    return total;
  }
  return (measurePdfTextEm(text, bold) * height) / HELVETICA_CAP_EM;
}

/**
 * Gives the joined text the height of its capitals (a Chinese character joined later makes it a CJK text), and the
 * width factor so it is as wide as in the PDF (within 2 %, as Desk2D measures text in its drawn font).
 */
function fitWidth(chain: Chain): void {
  const run = chain.first.run;
  run.entity.height = textHeight(run, chain.text);
  const width = chain.alongEnd - chain.first.along;
  const shown = shownTextWidth(
    chain.text,
    run.entity.height,
    run.entity.fontFamily,
    Boolean(run.entity.bold),
    Boolean(run.entity.italic),
  );
  if (!(width > 0) || !(shown > 0)) return;
  const wf = width / shown;
  if (Math.abs(wf - 1) <= 0.02) delete run.entity.widthFactor;
  else run.entity.widthFactor = wf;
}

export function joinPdfTextRuns(
  runs: readonly PdfTextRun[],
  dividerSegments: readonly PdfDividerSegment[] = [],
): PdfTextJoinResult {
  const removed = new Set<object>();
  let pieces = 0;
  let texts = 0;
  const items: Item[] = [];
  for (const run of runs) {
    if (/[\uFB00-\uFB06]/.test(run.entity.text)) {
      run.entity.text = run.entity.text.replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c] ?? c);
    }
    if (!(run.size > 0)) continue;
    const ux = Math.cos(run.rotation);
    const uy = Math.sin(run.rotation);
    const p = run.entity.position;
    const across = -p.x * uy + p.y * ux;
    const along = p.x * ux + p.y * uy;
    const key = Math.round(run.rotation / ROTATION_TOL);
    if (run.blocker) {
      const width =
        shownTextWidth(
          run.entity.text,
          run.entity.height,
          run.entity.fontFamily,
          Boolean(run.entity.bold),
          Boolean(run.entity.italic),
        ) * (run.entity.widthFactor ?? 1);
      items.push({ run, along, across, alongEnd: along + width, key });
      continue;
    }
    // A piece whose end leaves its baseline (vertical writing) is left alone.
    if (Math.abs(-run.end.x * uy + run.end.y * ux - across) > BASELINE_EM * run.size) {
      items.push({ run: { ...run, blocker: true }, along, across, alongEnd: run.end.x * ux + run.end.y * uy, key });
      continue;
    }
    items.push({ run, along, across, alongEnd: run.end.x * ux + run.end.y * uy, key });
  }
  items.sort((a, b) => a.run.page - b.run.page || a.key - b.key || a.across - b.across);

  // Group divider segments by page once, and build per-(page, rotation) sorted indices lazily.
  const segsByPage = new Map<number, PdfDividerSegment[]>();
  for (const seg of dividerSegments) {
    let arr = segsByPage.get(seg.page);
    if (!arr) {
      arr = [];
      segsByPage.set(seg.page, arr);
    }
    arr.push(seg);
  }
  const dividerCache = new Map<string, DividerIndex>();
  const getDividers = (page: number, key: number, rotation: number): DividerIndex | undefined => {
    const pageSegs = segsByPage.get(page);
    if (!pageSegs || pageSegs.length === 0) return undefined;
    const cacheKey = `${page}:${key}`;
    let idx = dividerCache.get(cacheKey);
    if (!idx) {
      idx = buildDividerIndex(pageSegs, Math.cos(rotation), Math.sin(rotation));
      dividerCache.set(cacheKey, idx);
    }
    return idx;
  };

  const joinLine = (line: Item[]) => {
    const joinable = line.filter((item) => !item.run.blocker);
    if (joinable.length < 2) return;
    line.sort((a, b) => a.along - b.along);
    const dividers = getDividers(joinable[0].run.page, joinable[0].key, joinable[0].run.rotation);
    const chains: Chain[] = [];
    let open: Chain[] = [];
    line.forEach((item, index) => {
      if (item.run.blocker) return;
      let best: Chain | null = null;
      let bestStep: { text: string; score: number; accent: boolean } | null = null;
      for (const chain of open) {
        const step = continuation(chain, item, line, index, dividers);
        if (step && (!bestStep || step.score < bestStep.score)) {
          best = chain;
          bestStep = step;
        }
      }
      if (best && bestStep) {
        best.text = bestStep.text;
        if (!bestStep.accent) best.alongEnd = Math.max(best.alongEnd, item.alongEnd);
        best.last = index;
        best.count++;
        removed.add(item.run.entity);
      } else {
        const chain: Chain = { first: item, text: item.run.entity.text, alongEnd: item.alongEnd, last: index, count: 1 };
        chains.push(chain);
        open.push(chain);
      }
      // A chain far behind can no longer continue.
      const pruneEm = 2 * MONO_WORD_EM;
      if (open.some((c) => item.along - c.alongEnd > pruneEm * c.first.run.size)) {
        open = open.filter((c) => item.along - c.alongEnd <= pruneEm * c.first.run.size);
      }
    });
    for (const chain of chains) {
      if (chain.count < 2) continue;
      chain.first.run.entity.text = chain.text.trimEnd();
      fitWidth(chain);
      pieces += chain.count;
      texts++;
    }
  };

  let start = 0;
  for (let i = 1; i <= items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    if (
      !cur ||
      cur.run.page !== prev.run.page ||
      cur.key !== prev.key ||
      cur.across - prev.across > BASELINE_EM * Math.max(cur.run.size, prev.run.size)
    ) {
      joinLine(items.slice(start, i));
      start = i;
    }
  }
  return { removed, pieces, texts };
}
