import { type Point2D } from '@geom/index';
import type { CadUnit } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { HELVETICA_CAP_EM } from '@core/textMetrics';
import {
  decomposeLatinDiacritic,
  encodePdfUtf16BeHex,
  helveticaAdvanceEm,
  isCjkChar,
} from '@export/pdfUnicodeAndImages';
import { type NestResult, type NestSheetPartCount } from './nestingEngine';
import { fitMaterialAndSheetTag } from './nestSheetTitle';
import {
  buildNestSheetOverview,
  fitPartLabelInContour,
  formatOverviewArea,
  formatFinishedAndCutSize,
  formatOverviewNumber,
  type NestSheetOverview,
} from './nestSheetOverview';

const MM_TO_PT = 72 / 25.4;
const A4_W_PT = 297 * MM_TO_PT;
const A4_H_PT = 210 * MM_TO_PT;

const WIN_ANSI_EXTRA: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89,
  'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

function pdfNum(v: number): string {
  return Number.isFinite(v) ? (Math.abs(v) < 1e-6 ? '0' : v.toFixed(2)) : '0';
}

function winAnsiCodeOf(ch: string): number | null {
  if (WIN_ANSI_EXTRA[ch] !== undefined) return WIN_ANSI_EXTRA[ch];
  const cp = ch.codePointAt(0) ?? 0;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  return null;
}

function escapeWinAnsiCode(code: number): string {
  if (code === 0x5c || code === 0x28 || code === 0x29) return `\\${String.fromCharCode(code)}`;
  if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
  return `\\${code.toString(8).padStart(3, '0')}`;
}

function measurePdfTextWidthPt(text: string, sizePt: number, bold = false): number {
  let em = 0;
  for (const ch of text) {
    if (isCjkChar(ch)) {
      em += 1.0;
    } else if (winAnsiCodeOf(ch) !== null) {
      em += helveticaAdvanceEm(ch, bold);
    } else {
      const dec = decomposeLatinDiacritic(ch, (b) => helveticaAdvanceEm(b, bold));
      em += dec ? helveticaAdvanceEm(dec.base, bold) : 0.56;
    }
  }
  return em * sizePt;
}

/**
 * Emit PDF text supporting all 13 UI languages cleanly:
 * - WinAnsi Latin (`en, da, de, es, fr, it, nl, no, pt, sv`) via Type1 Helvetica / Helvetica-Bold
 * - Extended Latin (`pl, tr` such as ł, ą, ę, ğ, ş, ı, İ) via base Latin + `/ActualText` (never `?`)
 * - Chinese (`zh`) via Type0 CIDFont `/F5` (`STSong-Light` `/UniGB-UTF16-H`) + `/ActualText`
 */
function pdfText(
  text: string,
  x: number,
  y: number,
  sizePt: number,
  bold = false,
  rgb = '0.07 0.09 0.15',
  onCjkUsed?: () => void,
): string {
  if (!text) return '';
  let hasNonWinAnsi = false;
  let hasCjk = false;
  for (const ch of text) {
    if (isCjkChar(ch)) {
      hasCjk = true;
      hasNonWinAnsi = true;
      break;
    }
    if (winAnsiCodeOf(ch) === null) hasNonWinAnsi = true;
  }

  if (!hasNonWinAnsi) {
    let encoded = '';
    for (const ch of text) encoded += escapeWinAnsiCode(winAnsiCodeOf(ch)!);
    return `BT /${bold ? 'F2' : 'F1'} ${pdfNum(sizePt)} Tf ${rgb} rg 1 0 0 1 ${pdfNum(x)} ${pdfNum(y)} Tm (${encoded}) Tj ET`;
  }

  if (hasCjk) onCjkUsed?.();

  // Split into WinAnsi/Latin and CJK runs so mixed strings (e.g. "钢板_3mm · 53.2%") render cleanly
  type Run = { cjk: boolean; text: string };
  const runs: Run[] = [];
  for (const ch of text) {
    const cjk = isCjkChar(ch);
    const prev = runs[runs.length - 1];
    if (prev && prev.cjk === cjk) prev.text += ch;
    else runs.push({ cjk, text: ch });
  }

  const ops: string[] = [];
  let cursorX = x;
  for (const run of runs) {
    if (run.cjk) {
      const hex = encodePdfUtf16BeHex(run.text, false);
      const actualHex = encodePdfUtf16BeHex(run.text, true);
      ops.push(
        `/Span << /ActualText <${actualHex}> >> BDC BT /F5 ${pdfNum(sizePt)} Tf ${rgb} rg 1 0 0 1 ${pdfNum(cursorX)} ${pdfNum(y)} Tm <${hex}> Tj ET EMC`,
      );
      cursorX += run.text.length * sizePt;
    } else {
      let encoded = '';
      let needActual = false;
      for (const ch of run.text) {
        const code = winAnsiCodeOf(ch);
        if (code !== null) {
          encoded += escapeWinAnsiCode(code);
        } else {
          needActual = true;
          const dec = decomposeLatinDiacritic(ch, (b) => helveticaAdvanceEm(b, bold));
          const fallback = dec ? dec.base : ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '') || ' ';
          for (const fc of fallback) {
            const fcCode = winAnsiCodeOf(fc);
            encoded += escapeWinAnsiCode(fcCode ?? 0x20);
          }
        }
      }
      const core = `BT /${bold ? 'F2' : 'F1'} ${pdfNum(sizePt)} Tf ${rgb} rg 1 0 0 1 ${pdfNum(cursorX)} ${pdfNum(y)} Tm (${encoded}) Tj ET`;
      if (needActual) {
        const actualHex = encodePdfUtf16BeHex(run.text, true);
        ops.push(`/Span << /ActualText <${actualHex}> >> BDC ${core} EMC`);
      } else {
        ops.push(core);
      }
      cursorX += measurePdfTextWidthPt(run.text, sizePt, bold);
    }
  }
  return ops.join('\n');
}

function pdfRightText(
  text: string,
  rightX: number,
  y: number,
  sizePt: number,
  bold = false,
  rgb = '0.07 0.09 0.15',
  onCjkUsed?: () => void,
): string {
  const w = measurePdfTextWidthPt(text, sizePt, bold);
  return pdfText(text, rightX - w, y, sizePt, bold, rgb, onCjkUsed);
}

function pdfCenteredText(
  text: string,
  cx: number,
  cy: number,
  sizePt: number,
  bold = false,
  rgb = '0.07 0.09 0.15',
  onCjkUsed?: () => void,
): string {
  const w = measurePdfTextWidthPt(text, sizePt, bold);
  const x = cx - w * 0.5;
  const y = cy - sizePt * 0.34;
  return pdfText(text, x, y, sizePt, bold, rgb, onCjkUsed);
}

function truncateTextToWidth(text: string, maxWidthPt: number, sizePt: number, bold = false): string {
  if (measurePdfTextWidthPt(text, sizePt, bold) <= maxWidthPt) return text;
  const ellW = measurePdfTextWidthPt('…', sizePt, bold);
  const budget = Math.max(sizePt, maxWidthPt - ellW);
  let acc = '';
  for (const ch of text) {
    if (measurePdfTextWidthPt(acc + ch, sizePt, bold) > budget) break;
    acc += ch;
  }
  return `${acc.trimEnd()}…`;
}

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

const PART_FILL_PALETTE = [
  '0.86 0.94 0.99',
  '0.87 0.96 0.91',
  '0.99 0.94 0.84',
  '0.93 0.90 0.99',
  '0.99 0.89 0.91',
  '0.86 0.96 0.96',
  '0.96 0.93 0.87',
  '0.91 0.94 0.99',
];

const PART_STROKE_PALETTE = [
  '0.07 0.42 0.65',
  '0.10 0.48 0.28',
  '0.68 0.39 0.04',
  '0.42 0.24 0.68',
  '0.68 0.16 0.27',
  '0.08 0.47 0.50',
  '0.53 0.36 0.14',
  '0.20 0.36 0.68',
];

export interface NestOverviewPdfOptions {
  docName: string;
  units: CadUnit;
  lang?: AppLanguage;
  /** Optional single 0-based sheet index to export, a list of sheet indices, or `'all'` (default) for every sheet. */
  sheetFilter?: number | 'all' | readonly number[];
  /** Optional display label resolver per partId (for localized generic labels, edited names, or external filenames). */
  displayLabelByPartId?: ReadonlyMap<string, string>;
  /** Optional explicit short part names (auto-discovered or user-edited) shown inside placed contours. */
  partNameByPartId?: ReadonlyMap<string, string>;
  /** Optional requested copy counts per partId so unplaced parts match the UI overview exactly. */
  requestedQtyByPart?: ReadonlyMap<string, number>;
}

/** "1 part" / "4 parts" in the language: the singular for exactly one (nesting-tal-finpuds-01). */
export function nestPartCountText(count: number, lang: AppLanguage): string {
  return `${count} ${count === 1 ? trUi('part', lang, 'nestOverview') : trUi('parts', lang)}`;
}

/** Format a compact single-line breakdown of parts on a sheet: `"A ×4 · B ×3"`. */
export function formatNestSheetPartsLine(
  parts: ReadonlyArray<Pick<NestSheetPartCount, 'label' | 'count'>>,
  separator = ' · ',
): string {
  return parts.map((p) => `${p.label} ×${p.count}`).join(separator);
}

/** Render Page 1 (and continuation pages if 40+ distinct sheet rows) with the exact Sheet Overview + Material Totals + Unplaced Parts. */
function buildSummaryPages(
  overview: NestSheetOverview,
  docName: string,
  lang: AppLanguage,
  onCjkUsed: () => void,
): string[] {
  const margin = 28;
  const headerH = 44;
  const contentW = A4_W_PT - 2 * margin;
  const headY = A4_H_PT - margin - headerH;
  const tableLeft = margin + 12;
  const tableRight = A4_W_PT - margin - 12;
  const tableW = tableRight - tableLeft;

  const fmtDim = (v: number) => formatOverviewNumber(v, overview.dimPrec, lang);
  const fmtPct = (v: number) => formatOverviewNumber(v, 1, lang);
  const fmtArea = (v: number) => formatOverviewArea(v, lang);

  // Column X positions inside tableW (~762 pt)
  const colSheet = tableLeft;
  // The sheet column fits a group label with its numbers, e.g. "Sheet 1–4, 6 (identical)".
  const colMat = tableLeft + 128;
  const colSize = tableLeft + 244;
  const colParts = tableLeft + 344;
  const colQtyRight = tableRight - 108;
  const colUtilRight = tableRight - 54;
  const colScrapRight = tableRight;

  const sheetTitleHeading = trUi('Sheet overview', lang, 'nestOverview');
  const kpiSummary = `${overview.totalSheets} ${trUi(overview.totalSheets === 1 ? 'sheet' : 'sheets', lang, 'nestOverview')}  ·  ${nestPartCountText(overview.totalPlacedParts, lang)}  ·  ${fmtArea(overview.totalArea)} ${overview.areaUnit}  ·  ${fmtPct(overview.utilizationPct)}% ${trUi('used', lang)}`;

  const pages: string[] = [];
  let ops: string[] = [];
  let y = 0;

  const startOverviewPage = (pageNumInSummary: number) => {
    ops = ['1 J 1 j'];
    // Outer frame
    ops.push(
      '0.82 0.85 0.89 RG 0.6 w',
      `${pdfNum(margin)} ${pdfNum(margin)} ${pdfNum(contentW)} ${pdfNum(A4_H_PT - 2 * margin)} re S`,
    );
    // Header band
    ops.push('0.95 0.97 0.99 rg', `${pdfNum(margin)} ${pdfNum(headY)} ${pdfNum(contentW)} ${pdfNum(headerH)} re f`);
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(headY)} m ${pdfNum(A4_W_PT - margin)} ${pdfNum(headY)} l S`);

    const titleText = pageNumInSummary > 1 ? `${sheetTitleHeading} (${pageNumInSummary})` : sheetTitleHeading;
    ops.push(pdfText(titleText, tableLeft, headY + 24, 14, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(
      pdfText(
        truncateTextToWidth(docName || 'Desk2D', 340, 9, false),
        tableLeft,
        headY + 9,
        9,
        false,
        '0.35 0.40 0.48',
        onCjkUsed,
      ),
    );
    ops.push(pdfRightText(kpiSummary, tableRight, headY + 19, 9.2, true, '0.12 0.18 0.28', onCjkUsed));
    y = headY - 14;
  };

  const drawSheetTableHeader = () => {
    ops.push('0.93 0.95 0.98 rg', `${pdfNum(tableLeft)} ${pdfNum(y - 13)} ${pdfNum(tableW)} 16 re f`);
    ops.push('0.80 0.84 0.89 RG 0.5 w', `${pdfNum(tableLeft)} ${pdfNum(y - 13)} m ${pdfNum(tableRight)} ${pdfNum(y - 13)} l S`);
    const ty = y - 9;
    ops.push(pdfText(trUi('Sheet', lang, 'nest'), colSheet + 4, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    ops.push(pdfText(trUi('Material / Thk.', lang, 'nestOverview'), colMat, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    ops.push(pdfText(trUi('Sheet size', lang, 'nestOverview'), colSize, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    ops.push(pdfText(trUi('Parts on sheet', lang, 'nestOverview'), colParts, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    ops.push(pdfRightText(trUi('Parts', lang, 'nestOverview'), colQtyRight, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    ops.push(pdfRightText(trUi('Used', lang, 'nestOverview'), colUtilRight, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    ops.push(pdfRightText(trUi('Scrap', lang, 'nestOverview'), colScrapRight - 4, ty, 8, true, '0.20 0.25 0.33', onCjkUsed));
    y -= 17;
  };

  let summaryPageNum = 1;
  startOverviewPage(summaryPageNum);
  drawSheetTableHeader();

  const rowH = 15;
  const bottomLimit = margin + 18;

  for (let i = 0; i < overview.rows.length; i++) {
    const r = overview.rows[i];
    if (y - rowH < bottomLimit) {
      pages.push(ops.join('\n') + '\n');
      summaryPageNum += 1;
      startOverviewPage(summaryPageNum);
      drawSheetTableHeader();
    }
    if (i % 2 === 1) {
      ops.push('0.98 0.99 1.00 rg', `${pdfNum(tableLeft)} ${pdfNum(y - rowH + 3)} ${pdfNum(tableW)} ${pdfNum(rowH)} re f`);
    }
    ops.push('0.90 0.92 0.95 RG 0.35 w', `${pdfNum(tableLeft)} ${pdfNum(y - rowH + 3)} m ${pdfNum(tableRight)} ${pdfNum(y - rowH + 3)} l S`);

    const ty = y - 9;
    const matStr = r.material
      ? r.thicknessLabel && !r.material.toLowerCase().includes(r.thicknessLabel.replace(/\s+/g, '').toLowerCase())
        ? `${r.material} · ${r.thicknessLabel}`
        : r.material
      : r.thicknessLabel || trUi('Default', lang, 'nestOverview');
    const sizeStr = `${fmtDim(r.width)} × ${fmtDim(r.height)} ${overview.units}`;
    const partsStr = r.parts
      .map((p) => (p.partNumber > 0 ? `#${p.partNumber} ${p.label} ×${p.countPerSheet}` : `${p.label} ×${p.countPerSheet}`))
      .join(' · ');
    const qtyStr = r.sheetCount > 1 ? `${r.placedCountPerSheet} (${r.totalPlacedCount})` : String(r.placedCountPerSheet);

    ops.push(pdfText(truncateTextToWidth(r.sheetLabel, colMat - colSheet - 8, 8.2, true), colSheet + 4, ty, 8.2, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfText(truncateTextToWidth(matStr, colSize - colMat - 8, 8, false), colMat, ty, 8, false, '0.14 0.18 0.26', onCjkUsed));
    ops.push(pdfText(truncateTextToWidth(sizeStr, colParts - colSize - 8, 8, false), colSize, ty, 8, false, '0.14 0.18 0.26', onCjkUsed));
    ops.push(pdfText(truncateTextToWidth(partsStr, colQtyRight - colParts - 28, 7.8, false), colParts, ty, 7.8, false, '0.14 0.18 0.26', onCjkUsed));
    ops.push(pdfRightText(qtyStr, colQtyRight, ty, 8, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfRightText(`${fmtPct(r.utilizationPct)}%`, colUtilRight, ty, 8, true, '0.07 0.42 0.26', onCjkUsed));
    ops.push(pdfRightText(`${fmtPct(r.wastePct)}%`, colScrapRight - 4, ty, 8, false, '0.35 0.40 0.48', onCjkUsed));
    y -= rowH;
  }

  // Totals by material block
  const totRowCount = overview.materialTotals.length + (overview.materialTotals.length > 1 ? 1 : 0);
  const totBlockH = 22 + 16 + totRowCount * 15;
  if (y - totBlockH < bottomLimit) {
    pages.push(ops.join('\n') + '\n');
    summaryPageNum += 1;
    startOverviewPage(summaryPageNum);
  }

  y -= 12;
  ops.push(pdfText(trUi('Total by material', lang, 'nestOverview'), tableLeft, y, 9.5, true, '0.07 0.09 0.15', onCjkUsed));
  y -= 6;

  // Material totals table header
  const tColMat = tableLeft;
  const tColThk = tableLeft + 190;
  const tColSheetsRight = tableLeft + 335;
  const tColAreaRight = tableLeft + 465;
  const tColScrapRight = tableLeft + 585;
  const tColUtilRight = tableRight - 82;
  const tColPartsRight = tableRight;

  ops.push('0.93 0.95 0.98 rg', `${pdfNum(tableLeft)} ${pdfNum(y - 13)} ${pdfNum(tableW)} 16 re f`);
  ops.push('0.80 0.84 0.89 RG 0.5 w', `${pdfNum(tableLeft)} ${pdfNum(y - 13)} m ${pdfNum(tableRight)} ${pdfNum(y - 13)} l S`);
  const thY = y - 9;
  ops.push(pdfText(trUi('Material', lang, 'nestMat'), tColMat + 4, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  ops.push(pdfText(trUi('Thickness', lang, 'nestOverview'), tColThk, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  ops.push(pdfRightText(trUi('Sheets', lang, 'nestOverview'), tColSheetsRight, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  ops.push(pdfRightText(trFmt('Area ({unit})', { unit: overview.areaUnit }, lang, 'nestOverview'), tColAreaRight, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  ops.push(pdfRightText(trFmt('Scrap ({unit})', { unit: overview.areaUnit }, lang, 'nestOverview'), tColScrapRight, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  ops.push(pdfRightText(trUi('Used', lang, 'nestOverview'), tColUtilRight, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  ops.push(pdfRightText(trUi('Parts', lang, 'nestOverview'), tColPartsRight - 4, thY, 8, true, '0.20 0.25 0.33', onCjkUsed));
  y -= 17;

  for (const tot of overview.materialTotals) {
    const ty = y - 9;
    ops.push('0.90 0.92 0.95 RG 0.35 w', `${pdfNum(tableLeft)} ${pdfNum(y - rowH + 3)} m ${pdfNum(tableRight)} ${pdfNum(y - rowH + 3)} l S`);
    ops.push(pdfText(truncateTextToWidth(tot.material || trUi('Default', lang, 'nestOverview'), 178, 8.3, true), tColMat + 4, ty, 8.3, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfText(tot.thicknessLabel || '—', tColThk, ty, 8, false, '0.25 0.30 0.38', onCjkUsed));
    ops.push(pdfRightText(String(tot.sheetCount), tColSheetsRight, ty, 8.5, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfRightText(`${fmtArea(tot.totalArea)} ${overview.areaUnit}`, tColAreaRight, ty, 8.2, false, '0.14 0.18 0.26', onCjkUsed));
    ops.push(pdfRightText(`${fmtArea(tot.scrapArea)} ${overview.areaUnit}`, tColScrapRight, ty, 8.2, false, '0.35 0.40 0.48', onCjkUsed));
    ops.push(pdfRightText(`${fmtPct(tot.utilizationPct)}%`, tColUtilRight, ty, 8.2, true, '0.07 0.42 0.26', onCjkUsed));
    ops.push(pdfRightText(String(tot.placedPartsCount), tColPartsRight - 4, ty, 8.5, true, '0.07 0.09 0.15', onCjkUsed));
    y -= rowH;
  }

  if (overview.materialTotals.length > 1) {
    const ty = y - 9;
    ops.push('0.94 0.96 0.99 rg', `${pdfNum(tableLeft)} ${pdfNum(y - rowH + 3)} ${pdfNum(tableW)} ${pdfNum(rowH)} re f`);
    ops.push('0.70 0.76 0.84 RG 0.6 w', `${pdfNum(tableLeft)} ${pdfNum(y - rowH + 3)} m ${pdfNum(tableRight)} ${pdfNum(y - rowH + 3)} l S`);
    ops.push(pdfText(trUi('Grand total', lang, 'nestOverview'), tColMat + 4, ty, 8.5, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfRightText(String(overview.totalSheets), tColSheetsRight, ty, 8.5, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfRightText(`${fmtArea(overview.totalArea)} ${overview.areaUnit}`, tColAreaRight, ty, 8.5, true, '0.07 0.09 0.15', onCjkUsed));
    ops.push(pdfRightText(`${fmtArea(overview.totalScrapArea)} ${overview.areaUnit}`, tColScrapRight, ty, 8.5, false, '0.25 0.30 0.38', onCjkUsed));
    ops.push(pdfRightText(`${fmtPct(overview.utilizationPct)}%`, tColUtilRight, ty, 8.5, true, '0.07 0.42 0.26', onCjkUsed));
    ops.push(pdfRightText(String(overview.totalPlacedParts), tColPartsRight - 4, ty, 8.5, true, '0.07 0.09 0.15', onCjkUsed));
    y -= rowH;
  }

  // Unplaced parts callout block (clearly separated)
  if (overview.unplacedParts.length > 0) {
    const unpNeeded = 26 + overview.unplacedParts.length * 14;
    if (y - unpNeeded < bottomLimit) {
      pages.push(ops.join('\n') + '\n');
      summaryPageNum += 1;
      startOverviewPage(summaryPageNum);
    }
    y -= 12;
    const boxTop = y;
    const boxH = Math.min(boxTop - bottomLimit, 20 + overview.unplacedParts.length * 14 + 4);
    ops.push('1.00 0.96 0.94 rg 0.82 0.30 0.24 RG 0.8 w', `${pdfNum(tableLeft)} ${pdfNum(boxTop - boxH)} ${pdfNum(tableW)} ${pdfNum(boxH)} re B`);
    ops.push(
      pdfText(
        `${trUi('Unplaced parts', lang, 'nestOverview')} (${overview.totalUnplacedParts})`,
        tableLeft + 8,
        boxTop - 13,
        8.8,
        true,
        '0.68 0.14 0.12',
        onCjkUsed,
      ),
    );
    let uy = boxTop - 27;
    for (const u of overview.unplacedParts) {
      if (uy < boxTop - boxH + 4) break;
      const matTag = u.material ? ` [${u.material}]` : '';
      const line = `${u.partNumber > 0 ? `#${u.partNumber} ` : ''}${u.label}${matTag} (${fmtDim(u.width)}×${fmtDim(u.height)} ${overview.units})  ·  ×${u.unplacedCount}  —  ${u.reason}`;
      ops.push(pdfText(truncateTextToWidth(line, tableW - 16, 8, false), tableLeft + 8, uy, 8, false, '0.25 0.10 0.10', onCjkUsed));
      uy -= 14;
    }
  }

  pages.push(ops.join('\n') + '\n');
  return pages;
}

/**
 * Build a multi-page Vector PDF 1.4 nesting overview:
 * - Page 1: Consolidated Sheet Overview (identical sheets grouped, material totals, unplaced parts)
 * - Pages 2..N+1: One landscape A4 diagram per sheet with contour-bounded part labels & numbered legend.
 * Zero external dependencies.
 */
export function buildNestOverviewPdf(result: NestResult, options: NestOverviewPdfOptions): Uint8Array {
  const lang: AppLanguage = options.lang ?? 'en';
  const totalSheets = result.sheets.length;
  const selectedSheets = Array.isArray(options.sheetFilter)
    ? result.sheets.filter((s) => (options.sheetFilter as readonly number[]).includes(s.sheetIndex))
    : typeof options.sheetFilter === 'number'
      ? result.sheets.filter((s) => s.sheetIndex === options.sheetFilter)
      : result.sheets;
  const sheetsToRender = selectedSheets.length > 0 ? selectedSheets : result.sheets;
  const dimPrec = options.units === 'm' || options.units === 'ft' ? 3 : options.units === 'in' ? 2 : 1;

  const partIndexMap = new Map<string, number>();
  const partNameById = new Map<string, string>();
  result.extractedParts.forEach((p, idx) => {
    partIndexMap.set(p.id, idx);
    if (p.partName) partNameById.set(p.id, p.partName);
  });

  const labelFor = (partId: string, fallback: string): string =>
    options.displayLabelByPartId?.get(partId) ?? fallback;

  const sheetWord = trUi('Sheet', lang, 'nest');
  const usedWord = trUi('used', lang);
  const remnantWord = trUi('Remnant', lang);
  const partsOnSheetHeading = trUi('Parts on this sheet', lang);

  let usedCjkFont = false;
  const markCjk = () => {
    usedCjkFont = true;
  };

  // Page 1: Consolidated Sheet Overview (single source of truth shared with UI and CSV)
  const overview = buildNestSheetOverview(result, {
    units: options.units,
    lang,
    sheetFilter: options.sheetFilter,
    displayLabelByPartId: options.displayLabelByPartId,
    partNameByPartId: options.partNameByPartId,
    requestedQtyByPart: options.requestedQtyByPart,
  });

  const pageStreams: string[] = [];
  if (overview.rows.length > 0 || overview.unplacedParts.length > 0) {
    pageStreams.push(...buildSummaryPages(overview, options.docName, lang, markCjk));
  }

  // Group placements by sheet once (O(P) instead of O(S*P) for 40+ sheets)
  const placementsBySheet = new Map<number, typeof result.placements>();
  for (const pl of result.placements) {
    let arr = placementsBySheet.get(pl.sheetIndex);
    if (!arr) {
      arr = [];
      placementsBySheet.set(pl.sheetIndex, arr);
    }
    arr.push(pl);
  }

  for (const sh of sheetsToRender) {
    const ops: string[] = ['1 J 1 j'];
    const margin = 28;
    const headerH = 42;
    const shParts = sh.parts.map((entry) => ({
      ...entry,
      label: labelFor(entry.partId, entry.label),
    }));

    const maxCols = shParts.length > 10 ? 3 : shParts.length > 5 ? 2 : 1;
    const rowsPerCol = Math.max(1, Math.min(8, Math.ceil(shParts.length / maxCols)));
    const tableH = Math.min(138, 28 + rowsPerCol * 13);

    // Page outer border
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(margin)} ${pdfNum(A4_W_PT - 2 * margin)} ${pdfNum(A4_H_PT - 2 * margin)} re S`);

    // Header band
    const headY = A4_H_PT - margin - headerH;
    ops.push('0.96 0.97 0.99 rg', `${pdfNum(margin)} ${pdfNum(headY)} ${pdfNum(A4_W_PT - 2 * margin)} ${pdfNum(headerH)} re f`);
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(headY)} m ${pdfNum(A4_W_PT - margin)} ${pdfNum(headY)} l S`);

    // One number per physical sheet across all materials (nesting-tal-finpuds-01).
    const sheetNum = sh.sheetIndex + 1;
    const sheetDenom = totalSheets;
    const kpiLine = `${formatOverviewNumber(sh.width, dimPrec, lang)} × ${formatOverviewNumber(sh.height, dimPrec, lang)} ${options.units}  ·  ${nestPartCountText(sh.placedCount, lang)}  ·  ${formatOverviewNumber(sh.utilizationPct, 1, lang)}% ${usedWord}`;
    const kpiW = measurePdfTextWidthPt(kpiLine, 9.5, true);
    const titleMaxW = Math.max(80, A4_W_PT - 2 * margin - 24 - kpiW - 14);
    const baseSheetTag = result.remnant ? remnantWord : `${sheetWord} ${sheetNum} / ${sheetDenom}`;
    const sheetTitle = fitMaterialAndSheetTag(sh.material, baseSheetTag, titleMaxW, 14 * HELVETICA_CAP_EM);
    ops.push(pdfText(sheetTitle, margin + 12, headY + 23, 14, true, '0.07 0.09 0.15', markCjk));
    ops.push(
      pdfText(
        truncateTextToWidth(options.docName || 'Desk2D', Math.min(330, titleMaxW), 9, false),
        margin + 12,
        headY + 8,
        9,
        false,
        '0.35 0.40 0.48',
        markCjk,
      ),
    );
    ops.push(pdfRightText(kpiLine, A4_W_PT - margin - 12, headY + 18, 9.5, true, '0.12 0.18 0.28', markCjk));

    // Drawing area for scaled sheet vector diagram
    const drawX = margin + 24;
    const drawY = margin + tableH + 18;
    const drawW = A4_W_PT - 2 * margin - 48;
    const drawH = headY - drawY - 16;

    const scale = Math.min(drawW / Math.max(1e-6, sh.width), drawH / Math.max(1e-6, sh.height));
    const sw = sh.width * scale;
    const shPt = sh.height * scale;
    const ox = drawX + (drawW - sw) * 0.5;
    const oy = drawY + (drawH - shPt) * 0.5;

    const tx = (p: Point2D) => ({ x: ox + p.x * scale, y: oy + p.y * scale });

    // Sheet outline (or remnant polygon)
    if (result.remnant) {
      const remPath = [result.remnant.outerLocal, ...result.remnant.holesLocal]
        .filter((ring) => ring.length >= 3)
        .map((ring) => {
          const pts = ring.map(tx);
          return `${pdfNum(pts[0].x)} ${pdfNum(pts[0].y)} m ${pts.slice(1).map((q) => `${pdfNum(q.x)} ${pdfNum(q.y)} l`).join(' ')} h`;
        })
        .join(' ');
      if (remPath) {
        ops.push(`0.98 0.99 1.00 rg 0.35 0.40 0.48 RG 1.1 w ${remPath} B*`);
      }
    } else {
      ops.push('0.98 0.99 1.00 rg 0.35 0.40 0.48 RG 1.1 w', `${pdfNum(ox)} ${pdfNum(oy)} ${pdfNum(sw)} ${pdfNum(shPt)} re B`);
      if (result.effectiveMargin > 0 && sh.width > result.effectiveMargin * 2 && sh.height > result.effectiveMargin * 2) {
        const mPt = result.effectiveMargin * scale;
        ops.push(
          '0.62 0.67 0.74 RG [4 3] 0 d 0.5 w',
          `${pdfNum(ox + mPt)} ${pdfNum(oy + mPt)} ${pdfNum(sw - 2 * mPt)} ${pdfNum(shPt - 2 * mPt)} re S`,
          '[] 0 d',
        );
      }
    }

    // Sheet dimension label along bottom edge
    ops.push(
      pdfCenteredText(
        `${formatOverviewNumber(sh.width, dimPrec, lang)} ${options.units}`,
        ox + sw * 0.5,
        oy - 9,
        8,
        false,
        '0.35 0.40 0.48',
        markCjk,
      ),
    );

    // Placed parts on this sheet
    const shPlacements = placementsBySheet.get(sh.sheetIndex) ?? [];
    for (const pl of shPlacements) {
      if (pl.previewOuter.length < 3) continue;
      const colorIdx = partIndexMap.get(pl.partId) ?? 0;
      const fillRgb = PART_FILL_PALETTE[colorIdx % PART_FILL_PALETTE.length];
      const strokeRgb = PART_STROKE_PALETTE[colorIdx % PART_STROKE_PALETTE.length];

      const rings = [pl.previewOuter, ...pl.previewHoles].filter((r) => r.length >= 3);
      const ringOps = rings
        .map((ring) => {
          const pts = ring.map(tx);
          return `${pdfNum(pts[0].x)} ${pdfNum(pts[0].y)} m ${pts.slice(1).map((q) => `${pdfNum(q.x)} ${pdfNum(q.y)} l`).join(' ')} h`;
        })
        .join(' ');
      ops.push(`${fillRgb} rg ${strokeRgb} RG 0.8 w ${ringOps} B*`);

      // Marking lines (engraving / bend lines) drawn dashed
      if (pl.previewMarks && pl.previewMarks.length > 0) {
        const markOps = pl.previewMarks
          .filter((m) => m.length >= 2)
          .map((m) => {
            const pts = m.map(tx);
            return `${pdfNum(pts[0].x)} ${pdfNum(pts[0].y)} m ${pts.slice(1).map((q) => `${pdfNum(q.x)} ${pdfNum(q.y)} l`).join(' ')}`;
          })
          .join(' ');
        if (markOps) {
          ops.push(`0.70 0.42 0.08 RG [2.5 2] 0 d 0.55 w ${markOps} S [] 0 d`);
        }
      }

      // Contour-bounded part label: shrinks, falls back to #N (explained in legend/overview), or omits
      const overrideLabel = options.partNameByPartId?.get(pl.partId);
      const dispLabel = options.displayLabelByPartId?.get(pl.partId);
      const ownName =
        overrideLabel?.trim() ||
        partNameById.get(pl.partId) ||
        (dispLabel && !/\(\d+(?:[.,]\d+)?×\d+(?:[.,]\d+)?/.test(dispLabel) ? dispLabel.trim() : undefined);
      const shortName = ownName ? (ownName.length > 16 ? `${ownName.slice(0, 15)}…` : ownName) : undefined;
      const numberTag = `#${colorIdx + 1}`;
      const candidates = shortName && shortName !== numberTag ? [shortName, numberTag] : [numberTag];
      const fitted = fitPartLabelInContour(pl.previewOuter, pl.previewHoles, {
        candidates,
        maxFontSize: 11 / Math.max(1e-6, scale),
        minFontSize: 4.5 / Math.max(1e-6, scale),
        measureEm: (s) => measurePdfTextWidthPt(s, 1, true),
      });
      if (fitted) {
        const ptPos = tx({ x: fitted.x, y: fitted.y });
        ops.push(pdfCenteredText(fitted.text, ptPos.x, ptPos.y, fitted.fontSize * scale, true, '0.08 0.12 0.20', markCjk));
      }
    }

    // Bottom per-sheet parts legend (includes #N so numbered labels on small parts are always explained)
    const tableTopY = margin + tableH;
    ops.push('0.97 0.98 0.99 rg', `${pdfNum(margin)} ${pdfNum(margin)} ${pdfNum(A4_W_PT - 2 * margin)} ${pdfNum(tableH)} re f`);
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(tableTopY)} m ${pdfNum(A4_W_PT - margin)} ${pdfNum(tableTopY)} l S`);

    const headingLine = `${partsOnSheetHeading} (${sh.placedCount})`;
    ops.push(pdfText(headingLine, margin + 12, tableTopY - 14, 9.5, true, '0.10 0.14 0.22', markCjk));

    const colW = (A4_W_PT - 2 * margin - 24) / maxCols;
    const maxVisible = maxCols * rowsPerCol;
    const shownParts = shParts.slice(0, maxVisible);
    for (let i = 0; i < shownParts.length; i++) {
      const p = shownParts[i];
      const col = Math.floor(i / rowsPerCol);
      const row = i % rowsPerCol;
      const rx = margin + 12 + col * colW;
      const ry = tableTopY - 29 - row * 13;
      const colorIdx = partIndexMap.get(p.partId) ?? i;
      const dotRgb = PART_STROKE_PALETTE[colorIdx % PART_STROKE_PALETTE.length];
      ops.push(`${dotRgb} rg`, `${pdfNum(rx)} ${pdfNum(ry + 1)} 6 6 re f`);
      const qtyStr = `×${p.count}`;
      const qtyW = measurePdfTextWidthPt(qtyStr, 8.5, true) + 16;
      const dimsStr = p.kerf !== undefined
        ? `(${formatFinishedAndCutSize(p.width, p.height, p.kerf, options.units, lang)})`
        : `(${formatOverviewNumber(p.width, dimPrec, lang)}×${formatOverviewNumber(p.height, dimPrec, lang)} ${options.units})`;
      const rowLabel = truncateTextToWidth(`#${colorIdx + 1} ${p.label}  ${dimsStr}`, Math.max(40, colW - qtyW - 14), 8.2, false);
      ops.push(pdfText(rowLabel, rx + 10, ry + 1, 8.2, false, '0.14 0.18 0.26', markCjk));
      ops.push(pdfRightText(qtyStr, rx + colW - 10, ry + 1, 8.5, true, '0.07 0.09 0.15', markCjk));
    }
    if (shParts.length > maxVisible) {
      const moreText = trFmt('+{count} more', { count: shParts.length - maxVisible }, lang);
      ops.push(pdfRightText(moreText, A4_W_PT - margin - 12, margin + 6, 8, false, '0.35 0.40 0.48', markCjk));
    }

    pageStreams.push(ops.join('\n') + '\n');
  }

  // Assemble minimal, byte-accurate PDF 1.4 binary
  const objects: Uint8Array[] = [
    asciiBytes(''), // 1: Catalog
    asciiBytes(''), // 2: Pages
    asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
  ];

  let cjkFontRef = '';
  if (usedCjkFont) {
    const f5Num = objects.length + 1;
    const cidNum = f5Num + 1;
    const descNum = f5Num + 2;
    objects.push(
      asciiBytes(`<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [${cidNum} 0 R] >>`),
      asciiBytes(
        `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 /FontDescriptor ${descNum} 0 R >>`,
      ),
      asciiBytes(
        '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-100 -250 1100 950] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>',
      ),
    );
    cjkFontRef = ` /F5 ${f5Num} 0 R`;
  }

  const pageObjNums: number[] = [];
  for (const streamStr of pageStreams) {
    const pageNum = objects.length + 1;
    const contentNum = pageNum + 1;
    pageObjNums.push(pageNum);
    objects.push(
      asciiBytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNum(A4_W_PT)} ${pdfNum(A4_H_PT)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R${cjkFontRef} >> >> /Contents ${contentNum} 0 R >>`,
      ),
    );
    const streamBytes = asciiBytes(streamStr);
    const head = asciiBytes(`<< /Length ${streamBytes.length} >>\nstream\n`);
    const tail = asciiBytes('\nendstream');
    const full = new Uint8Array(head.length + streamBytes.length + tail.length);
    full.set(head, 0);
    full.set(streamBytes, head.length);
    full.set(tail, head.length + streamBytes.length);
    objects.push(full);
  }

  objects[0] = asciiBytes('<< /Type /Catalog /Pages 2 0 R >>');
  objects[1] = asciiBytes(
    `<< /Type /Pages /Kids [${pageObjNums.map((num) => `${num} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`,
  );

  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  const emit = (c: Uint8Array) => {
    chunks.push(c);
    totalLen += c.length;
  };
  emit(asciiBytes('%PDF-1.4\n'));
  emit(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(totalLen);
    emit(asciiBytes(`${i + 1} 0 obj\n`));
    emit(objects[i]);
    emit(asciiBytes('\nendobj\n'));
  }

  const xrefStart = totalLen;
  let trailer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) trailer += `${String(off).padStart(10, '0')} 00000 n \n`;
  trailer += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  emit(asciiBytes(trailer));

  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  return out;
}
