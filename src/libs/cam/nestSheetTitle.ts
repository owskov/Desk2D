// Single-source-of-truth sheet title sizing, measurement, and width-safe formatting for 2D Nesting.
// Shared by model drawing entities, Nesting Studio Apply & SVG preview, Sheet DXF/DWG exports,
// Nesting Overview PDF, and paper-sheet Plot PDF so every output obeys the exact same rule.

import type { CadUnit, NestCopyTag } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { CJK_TEXT_RE, estimateTextWidth, HELVETICA_CAP_EM } from '@core/textMetrics';
import { decomposeLatinDiacritic, helveticaAdvanceEm, isCjkChar } from '@export/pdfUnicodeAndImages';
import { decimalMarkForLang, formatOverviewNumber } from './nestSheetOverview';

/** Older drawings have only the label. Match the complete engine format, never a user name with a similar prefix. */
export function printedNestPartName(tag: NestCopyTag, lang: AppLanguage): string {
  const name = tag.partName?.trim() ?? '';
  if (tag.customPartName) return name;
  const label = /^(Part|Disc|Ellipse|Spline|Contour|Block) #(\d+)(?: \((\d+\.\d+)×(\d+\.\d+)(?:, (\d+)H)?\))?$/.exec(name);
  if (!label) return name;
  const [, kind, index, width, height, holes] = label;
  const title = `${trUi(kind, lang, 'nestPart')} #${index}`;
  if (!width) return title;
  const mark = decimalMarkForLang(lang);
  const dimensions = `${width.replace('.', mark)}×${height.replace('.', mark)}`;
  if (!holes) return `${title} (${dimensions})`;
  const detail = holes === '1' ? trUi('1 hole', lang, 'nestPart') : trFmt('{count} holes', { count: holes }, lang, 'nestPart');
  return `${title} (${dimensions}, ${detail})`;
}

const UNIT_TO_MM: Record<string, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

const WIN_ANSI_EXTRA_CHARS = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

/** Cross-font width safety factor (covers Segoe UI, Inter, Arial, Liberation Sans, DejaVu Sans, and SHX fonts). */
const LATIN_CROSS_FONT_SAFETY = 1.18;
/** CJK advance in cap-height units (covers STSong-Light, Microsoft YaHei, Noto Sans CJK, SimHei). */
const CJK_CAP_UNIT_ADVANCE = 1.15;
/** Conservative average-character advance factor in cap-height units. */
const AVG_CHAR_CAP_ADVANCE = 0.92;

/**
 * Measure one Unicode character's conservative advance width in cap-height units (`height = 1`).
 */
function charCapUnits(ch: string): number {
  if (CJK_TEXT_RE.test(ch) || isCjkChar(ch)) {
    return CJK_CAP_UNIT_ADVANCE;
  }
  const cp = ch.codePointAt(0) ?? 0;
  let em: number;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WIN_ANSI_EXTRA_CHARS.includes(ch)) {
    em = helveticaAdvanceEm(ch, false);
  } else {
    const dec = decomposeLatinDiacritic(ch, (b) => helveticaAdvanceEm(b, false));
    em = dec ? helveticaAdvanceEm(dec.base, false) : 0.62;
  }
  return (em / HELVETICA_CAP_EM) * LATIN_CROSS_FONT_SAFETY;
}

/**
 * Conservative advance width of `text` in cap-height units (i.e. width / textHeight).
 * Compatible with `fitPartLabelInContour`'s `measureEm` callback and cross-renderer safe for
 * canvas (Windows/Linux/macOS), PDF, DXF, and DWG.
 */
export function measureNestTitleCapUnits(text: string): number {
  let glyphCap = 0;
  let count = 0;
  for (const ch of text) {
    glyphCap += charCapUnits(ch);
    count++;
  }
  const estCap = estimateTextWidth(text, 1);
  const avgCap = count * AVG_CHAR_CAP_ADVANCE;
  return Math.max(glyphCap, estCap, avgCap);
}

/**
 * Conservative rendered width of a single-line sheet title in drawing units (or PDF points when
 * `capHeight` is given in points).
 */
export function measureNestTitleWidth(text: string, capHeight: number): number {
  if (!text || !(capHeight > 0)) return 0;
  return measureNestTitleCapUnits(text) * capHeight;
}

/**
 * Truncate `text` cleanly by measured width so `measureNestTitleWidth(result, capHeight) <= maxWidth`.
 * Respects Unicode code points (never splits surrogate pairs).
 */
export function truncateTextByWidth(
  text: string,
  maxWidth: number,
  capHeight: number,
  ellipsis = '…',
): string {
  if (!text || !(capHeight > 0) || !(maxWidth > 0)) return '';
  if (measureNestTitleWidth(text, capHeight) <= maxWidth + 1e-9) return text;
  const ellW = measureNestTitleWidth(ellipsis, capHeight);
  if (ellW > maxWidth + 1e-9) return '';
  let acc = '';
  for (const ch of text) {
    const next = acc + ch;
    if (measureNestTitleWidth(next + ellipsis, capHeight) > maxWidth + 1e-9) break;
    acc = next;
  }
  const trimmed = acc.trimEnd();
  return trimmed ? `${trimmed}${ellipsis}` : ellipsis;
}

/**
 * Format `"<material> · <sheetTag>"` (or `"<sheetTag>"` when unnamed) so the sheet number/tag is
 * ALWAYS preserved intact at the end and the combined width stays `<= maxWidth`.
 * Only the material prefix is shortened with `…` if needed.
 */
export function fitMaterialAndSheetTag(
  material: string | undefined,
  sheetTag: string,
  maxWidth: number,
  capHeight: number,
): string {
  const mat = material?.trim() ?? '';
  if (!mat) return sheetTag;
  const full = `${mat} · ${sheetTag}`;
  if (measureNestTitleWidth(full, capHeight) <= maxWidth + 1e-9) return full;
  const suffix = ` · ${sheetTag}`;
  const suffixW = measureNestTitleWidth(suffix, capHeight);
  const matBudget = maxWidth - suffixW;
  const ellW = measureNestTitleWidth('…', capHeight);
  if (matBudget <= ellW + 1e-9) return sheetTag;
  let acc = '';
  for (const ch of mat) {
    const next = acc + ch;
    if (measureNestTitleWidth(`${next}…${suffix}`, capHeight) > maxWidth + 1e-9) break;
    acc = next;
  }
  const trimmed = acc.trimEnd();
  if (!trimmed) return sheetTag;
  return `${trimmed}…${suffix}`;
}

export interface NestSheetTitleSheet {
  sheetIndex: number;
  material?: string;
  materialSheetIndex?: number;
  width: number;
  height: number;
  placedCount: number;
  utilizationPct: number;
}

export interface NestSheetTitleOptions {
  sheet: NestSheetTitleSheet;
  units: CadUnit | string;
  dimPrec: number;
  remnant: boolean;
  /** Ordered per-part counts on this sheet (matches `nestSheetOverview` order & labels). */
  parts?: ReadonlyArray<{ label: string; count: number }>;
  /** Optional pre-formatted comma-separated parts brief (used when `parts` is not supplied). */
  partsBrief?: string;
  lang?: AppLanguage;
  /** Preferred text cap height in drawing units (defaults to the standard sheet-height rule). */
  preferredHeight?: number;
  /** Maximum allowed rendered width in drawing units (defaults to `sheet.width * 0.96`). */
  maxWidth?: number;
  /** Include sheet dimensions in the richest tier (default true; false for compact SVG preview). */
  includeDimensions?: boolean;
}

export interface NestSheetTitleLayout {
  text: string;
  /** Cap height in drawing units (always legible on print, shrunk only on narrow sheets when needed). */
  height: number;
  /** Vertical offset above the sheet's top edge (`height * 0.6`). */
  yOffset: number;
  /** Conservative rendered width in drawing units (`<= maxWidth`). */
  measuredWidth: number;
}

/** Default sheet header cap height in drawing units for normal sheets. */
export function defaultNestSheetTitleHeight(sheetHeight: number, units: CadUnit | string): number {
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[units] ?? 1);
  return Math.max(mmToDoc(6), Math.min(sheetHeight * 0.022, mmToDoc(22)));
}

/**
 * Single-source-of-truth sheet title layout rule.
 * Guarantees:
 * 1. `measuredWidth <= maxWidth` (default `sheet.width * 0.96`), so titles NEVER cross into a neighbor sheet.
 * 2. Sheet number (or Remnant label) and material are ALWAYS preserved (never sliced off the sheet number).
 * 3. Parts list is shortened cleanly at item boundaries with `…` (full list lives in Sheet Overview).
 * 4. Text height stays at the familiar preferred size on normal sheets and stays legible on print (`>= 2.5 mm`
 *    floor unless a micro-sheet is physically narrower than the sheet tag itself).
 */
export function layoutNestSheetTitle(options: NestSheetTitleOptions): NestSheetTitleLayout {
  const { sheet, units, dimPrec, remnant } = options;
  const lang: AppLanguage = options.lang ?? 'en';
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[units] ?? 1);
  const safeSheetW = Math.max(1e-6, Number.isFinite(sheet.width) ? sheet.width : 1);
  const safeSheetH = Math.max(1e-6, Number.isFinite(sheet.height) ? sheet.height : 1);

  const preferredH =
    options.preferredHeight !== undefined && Number.isFinite(options.preferredHeight) && options.preferredHeight > 0
      ? options.preferredHeight
      : defaultNestSheetTitleHeight(safeSheetH, units);

  const maxWidth =
    options.maxWidth !== undefined && Number.isFinite(options.maxWidth) && options.maxWidth > 0
      ? options.maxWidth
      : safeSheetW * 0.96;

  // Keep printed height legible (>= 2.5 mm ISO standard; gentler on large sheets, adapts smoothly on narrow sheets)
  const minLegibleH = Math.min(preferredH, Math.max(mmToDoc(2.5), Math.min(preferredH * 0.5, safeSheetW * 0.05)));

  // The UI language's decimal mark, like the rest of the Studio (27,0 % in German; User Test core-pladerest-01 R1).
  const pct = formatOverviewNumber(sheet.utilizationPct, 1, lang);
  const displayNum =
    sheet.material && typeof sheet.materialSheetIndex === 'number'
      ? sheet.materialSheetIndex + 1
      : sheet.sheetIndex + 1;
  const matName = sheet.material?.trim() ?? '';
  const matPrefix = matName ? `${matName} · ` : '';

  const fullHead = remnant
    ? sheet.placedCount === 1
      ? trFmt('REMNANT — 1 part · {pct}% of remnant used', { pct }, lang, 'nest')
      : trFmt('REMNANT — {count} parts · {pct}% of remnant used', { count: sheet.placedCount, pct }, lang, 'nest')
    : sheet.placedCount === 1
      ? trFmt(
          'SHEET {n} — {w}×{h} {units} · 1 part · {pct}% used',
          { n: displayNum, w: formatOverviewNumber(sheet.width, dimPrec, lang), h: formatOverviewNumber(sheet.height, dimPrec, lang), units, pct },
          lang,
          'nest',
        )
      : trFmt(
          'SHEET {n} — {w}×{h} {units} · {count} parts · {pct}% used',
          { n: displayNum, w: formatOverviewNumber(sheet.width, dimPrec, lang), h: formatOverviewNumber(sheet.height, dimPrec, lang), units, count: sheet.placedCount, pct },
          lang,
          'nest',
        );

  const dashIdx = fullHead.indexOf(' — ');
  const sheetTag = (dashIdx > 0 ? fullHead.slice(0, dashIdx) : fullHead).trim();

  const compactHead = remnant
    ? sheet.placedCount === 1
      ? trFmt('REMNANT · 1 part · {pct}% of the remnant used', { pct }, lang)
      : `${trUi('REMNANT', lang)} · ${sheet.placedCount} ${trUi('parts', lang)} · ${pct}% ${trUi('of the remnant used', lang)}`
    : sheet.placedCount === 1
      ? trFmt('SHEET {n} · 1 part · {pct}% used', { n: displayNum, pct }, lang)
      : trFmt('SHEET {n} · {count} parts · {pct}% used', { n: displayNum, count: sheet.placedCount, pct }, lang);

  const partItems: string[] = options.parts
    ? options.parts.map((p) => `${p.label} ×${p.count}`)
    : (options.partsBrief ?? '')
        .split(/,\s*/)
        .map((s) => s.trim())
        .filter(Boolean);

  const fits = (text: string, h: number): boolean => measureNestTitleWidth(text, h) <= maxWidth + 1e-9;

  const makeResult = (text: string, height: number): NestSheetTitleLayout => ({
    text,
    height,
    yOffset: height * 0.6,
    measuredWidth: measureNestTitleWidth(text, height),
  });

  const appendPartsIfRoom = (headText: string, h: number): string | null => {
    if (!fits(headText, h)) return null;
    if (partItems.length === 0) return headText;

    // 1. All parts fit untruncated
    const allParts = `${headText} · ${partItems.join(', ')}`;
    if (fits(allParts, h)) return allParts;

    // 2. Fit as many whole comma-separated part entries as possible, then ", …"
    let bestWhole = '';
    for (let i = 0; i < partItems.length; i++) {
      const prefix = partItems.slice(0, i + 1).join(', ');
      const cand = `${headText} · ${prefix}, …`;
      if (fits(cand, h)) {
        bestWhole = cand;
      } else {
        break;
      }
    }
    if (bestWhole) return bestWhole;

    // 3. Fit a meaningful prefix of the first part entry with "…" (at least 3 visible chars)
    const firstItem = partItems[0];
    let acc = '';
    let visCount = 0;
    for (const ch of firstItem) {
      const next = acc + ch;
      if (!fits(`${headText} · ${next}…`, h)) break;
      acc = next;
      if (ch.trim()) visCount++;
    }
    const trimmed = acc.trimEnd();
    if (visCount >= 3 && trimmed) {
      return `${headText} · ${trimmed}…`;
    }

    // 4. Not enough room for a readable part snippet — keep clean header (Sheet Overview lists every part)
    return headText;
  };

  // Tier 1: Full localized header (+ parts brief) at preferred height
  if (options.includeDimensions !== false) {
    const t1 = appendPartsIfRoom(`${matPrefix}${fullHead}`, preferredH);
    if (t1) return makeResult(t1, preferredH);
  }

  // Tier 2: Compact localized header without dimensions (+ parts brief) at preferred height
  const t2 = appendPartsIfRoom(`${matPrefix}${compactHead}`, preferredH);
  if (t2) return makeResult(t2, preferredH);

  // Tier 3: Material + sheet tag + utilization % at preferred height
  const t3 = `${matPrefix}${sheetTag} · ${pct}%`;
  if (fits(t3, preferredH)) return makeResult(t3, preferredH);

  // Tier 4: Mandatory identity (material + sheet tag) at preferred height
  const identity = `${matPrefix}${sheetTag}`;
  if (fits(identity, preferredH)) return makeResult(identity, preferredH);

  // Tier 5: Narrow sheet or very long material name — adapt height down to minLegibleH while
  // keeping BOTH material and sheet number intact; only shorten material with "…" if still wider.
  const idUnits = Math.max(1e-6, measureNestTitleCapUnits(identity));
  const fitH = maxWidth / idUnits;
  if (fitH >= minLegibleH) {
    return makeResult(identity, fitH);
  }

  const fittedMat = fitMaterialAndSheetTag(matName, sheetTag, maxWidth, minLegibleH);
  if (fits(fittedMat, minLegibleH)) {
    return makeResult(fittedMat, minLegibleH);
  }

  // Micro-sheet fallback: sheet is physically narrower than `sheetTag` at `minLegibleH`.
  // Scale height so `sheetTag` (with its sheet number) ALWAYS stays strictly inside `maxWidth`.
  const tagUnits = Math.max(1e-6, measureNestTitleCapUnits(sheetTag));
  const microH = Math.max(1e-4, maxWidth / tagUnits);
  return makeResult(sheetTag, microH);
}

/**
 * Backwards-compatible text-only helper delegating directly to `layoutNestSheetTitle`.
 */
export function formatNestSheetTitle(
  sheet: NestSheetTitleSheet,
  units: string,
  dimPrec: number,
  remnant: boolean,
  partsBrief: string,
  lang: AppLanguage = 'en',
  maxChars?: number,
): string {
  const preferredH = defaultNestSheetTitleHeight(sheet.height, units);
  const sheetMaxW = Math.max(1e-6, sheet.width * 0.96);
  const charMaxW =
    maxChars !== undefined && Number.isFinite(maxChars) && maxChars > 0
      ? maxChars * preferredH * AVG_CHAR_CAP_ADVANCE
      : sheetMaxW;
  return layoutNestSheetTitle({
    sheet,
    units,
    dimPrec,
    remnant,
    partsBrief,
    lang,
    preferredHeight: preferredH,
    maxWidth: Math.min(sheetMaxW, charMaxW),
  }).text;
}
