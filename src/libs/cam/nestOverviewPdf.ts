import { bboxFromPoints, type Point2D } from '@geom/index';
import type { CadUnit } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { computePartLabelPoint, type NestResult, type NestSheetPartCount } from './nestingEngine';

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

function pdfEscapeWinAnsi(str: string): string {
  let out = '';
  for (const ch of str) {
    let code: number | null = null;
    if (WIN_ANSI_EXTRA[ch] !== undefined) {
      code = WIN_ANSI_EXTRA[ch];
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) code = cp;
    }
    if (code === null) {
      out += '?';
    } else if (code === 0x5c || code === 0x28 || code === 0x29) {
      out += `\\${String.fromCharCode(code)}`;
    } else if (code >= 0x20 && code <= 0x7e) {
      out += String.fromCharCode(code);
    } else {
      out += `\\${code.toString(8).padStart(3, '0')}`;
    }
  }
  return out;
}

function pdfText(text: string, x: number, y: number, sizePt: number, bold = false, rgb = '0.07 0.09 0.15'): string {
  return `BT /${bold ? 'F2' : 'F1'} ${pdfNum(sizePt)} Tf ${rgb} rg 1 0 0 1 ${pdfNum(x)} ${pdfNum(y)} Tm (${pdfEscapeWinAnsi(text)}) Tj ET`;
}

function pdfCenteredText(
  text: string,
  cx: number,
  cy: number,
  sizePt: number,
  bold = false,
  rgb = '0.07 0.09 0.15',
): string {
  const estWidth = text.length * sizePt * (bold ? 0.56 : 0.52);
  const x = cx - estWidth * 0.5;
  const y = cy - sizePt * 0.34;
  return pdfText(text, x, y, sizePt, bold, rgb);
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return maxChars > 2 ? `${text.slice(0, maxChars - 1)}…` : text.slice(0, maxChars);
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
}

/** Format a compact single-line breakdown of parts on a sheet: `"A ×4 · B ×3"`. */
export function formatNestSheetPartsLine(
  parts: ReadonlyArray<Pick<NestSheetPartCount, 'label' | 'count'>>,
  separator = ' · ',
): string {
  return parts.map((p) => `${p.label} ×${p.count}`).join(separator);
}

/**
 * Build a multi-page Vector PDF 1.4 nesting overview (one landscape A4 page per sheet)
 * showing the sheet number, scaled part layout with part names, and per-sheet part counts.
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
  result.extractedParts.forEach((p, idx) => partIndexMap.set(p.id, idx));
  const partNameById = new Map<string, string>();
  result.extractedParts.forEach((p) => {
    if (p.partName) partNameById.set(p.id, p.partName);
  });

  const labelFor = (partId: string, fallback: string): string =>
    options.displayLabelByPartId?.get(partId) ?? fallback;

  const sheetWord = trUi('Sheet', lang, 'nest');
  const partsWord = trUi('parts', lang);
  const usedWord = trUi('used', lang);
  const remnantWord = trUi('Remnant', lang);
  const partsOnSheetHeading = trUi('Parts on this sheet', lang);

  const pageStreams: string[] = [];

  for (const sh of sheetsToRender) {
    const ops: string[] = ['1 J 1 j'];
    const margin = 28;
    const headerH = 42;
    const shParts = sh.parts.map((entry) => ({
      ...entry,
      label: labelFor(entry.partId, entry.label),
    }));

    // Reserve clean bottom table space for per-sheet part breakdown
    const maxCols = shParts.length > 10 ? 3 : shParts.length > 5 ? 2 : 1;
    const rowsPerCol = Math.max(1, Math.min(8, Math.ceil(shParts.length / maxCols)));
    const tableH = Math.min(138, 28 + rowsPerCol * 13);

    // Page outer border
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(margin)} ${pdfNum(A4_W_PT - 2 * margin)} ${pdfNum(A4_H_PT - 2 * margin)} re S`);

    // Header band
    const headY = A4_H_PT - margin - headerH;
    ops.push('0.96 0.97 0.99 rg', `${pdfNum(margin)} ${pdfNum(headY)} ${pdfNum(A4_W_PT - 2 * margin)} ${pdfNum(headerH)} re f`);
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(headY)} m ${pdfNum(A4_W_PT - margin)} ${pdfNum(headY)} l S`);

    const matPrefix = sh.material ? `${sh.material} · ` : '';
    const sheetNum = sh.material && typeof sh.materialSheetIndex === 'number' ? sh.materialSheetIndex + 1 : sh.sheetIndex + 1;
    const sheetDenom = sh.material && typeof sh.materialSheetCount === 'number' ? sh.materialSheetCount : totalSheets;
    const sheetTitle = result.remnant
      ? `${matPrefix}${remnantWord}`
      : `${matPrefix}${sheetWord} ${sheetNum} / ${sheetDenom}`;
    ops.push(pdfText(sheetTitle, margin + 12, headY + 23, 14, true, '0.07 0.09 0.15'));
    ops.push(
      pdfText(
        truncateText(options.docName || 'Desk2D', 58),
        margin + 12,
        headY + 8,
        9,
        false,
        '0.35 0.40 0.48',
      ),
    );

    const kpiLine = `${sh.width.toFixed(dimPrec)} × ${sh.height.toFixed(dimPrec)} ${options.units}  ·  ${sh.placedCount} ${partsWord}  ·  ${sh.utilizationPct.toFixed(1)}% ${usedWord}`;
    ops.push(
      pdfText(kpiLine, A4_W_PT - margin - 12 - kpiLine.length * 4.8, headY + 18, 9.5, true, '0.12 0.18 0.28'),
    );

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

    // Sheet dimension labels along bottom & left edges
    ops.push(pdfCenteredText(`${sh.width.toFixed(dimPrec)} ${options.units}`, ox + sw * 0.5, oy - 9, 8, false, '0.35 0.40 0.48'));

    // Placed parts on this sheet
    const shPlacements = result.placements.filter((pl) => pl.sheetIndex === sh.sheetIndex);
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

      // Part name inside the placed contour (interior anchor avoids holes & concave notches)
      const pb = bboxFromPoints(pl.previewOuter);
      const anchor = computePartLabelPoint(pl.previewOuter, pl.previewHoles);
      const cx = ox + anchor.x * scale;
      const cy = oy + anchor.y * scale;
      const pwPt = (pb.maxX - pb.minX) * scale;
      const phPt = (pb.maxY - pb.minY) * scale;
      const overrideLabel = options.partNameByPartId?.get(pl.partId);
      const dispLabel = options.displayLabelByPartId?.get(pl.partId);
      const ownName =
        overrideLabel?.trim() ||
        partNameById.get(pl.partId) ||
        (dispLabel && !/\(\d+(?:[.,]\d+)?×\d+(?:[.,]\d+)?/.test(dispLabel) ? dispLabel.trim() : undefined);
      const tagText = ownName ? truncateText(ownName, 16) : `#${colorIdx + 1}`;
      const maxSize = Math.min(11, phPt * 0.42, (pwPt * 0.86) / Math.max(1, tagText.length * 0.56));
      if (maxSize >= 4.5) {
        ops.push(pdfCenteredText(tagText, cx, cy, maxSize, true, '0.08 0.12 0.20'));
      }
    }

    // Bottom per-sheet parts table
    const tableTopY = margin + tableH;
    ops.push('0.97 0.98 0.99 rg', `${pdfNum(margin)} ${pdfNum(margin)} ${pdfNum(A4_W_PT - 2 * margin)} ${pdfNum(tableH)} re f`);
    ops.push('0.82 0.85 0.89 RG 0.6 w', `${pdfNum(margin)} ${pdfNum(tableTopY)} m ${pdfNum(A4_W_PT - margin)} ${pdfNum(tableTopY)} l S`);

    const headingLine = `${partsOnSheetHeading} (${sh.placedCount})`;
    ops.push(pdfText(headingLine, margin + 12, tableTopY - 14, 9.5, true, '0.10 0.14 0.22'));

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
      const nameBudget = maxCols === 1 ? 46 : maxCols === 2 ? 24 : 15;
      const rowLabel = `${truncateText(p.label, nameBudget)}  (${p.width.toFixed(dimPrec)}×${p.height.toFixed(dimPrec)} ${options.units})`;
      ops.push(pdfText(rowLabel, rx + 10, ry + 1, 8.2, false, '0.14 0.18 0.26'));
      const qtyStr = `×${p.count}`;
      ops.push(pdfText(qtyStr, rx + colW - 14 - qtyStr.length * 5, ry + 1, 8.5, true, '0.07 0.09 0.15'));
    }
    if (shParts.length > maxVisible) {
      const moreText = trFmt('+{count} more', { count: shParts.length - maxVisible }, lang);
      ops.push(pdfText(moreText, A4_W_PT - margin - 72, margin + 6, 8, false, '0.35 0.40 0.48'));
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

  const pageObjNums: number[] = [];
  for (const streamStr of pageStreams) {
    const pageNum = objects.length + 1;
    const contentNum = pageNum + 1;
    pageObjNums.push(pageNum);
    objects.push(
      asciiBytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNum(A4_W_PT)} ${pdfNum(A4_H_PT)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>`,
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
