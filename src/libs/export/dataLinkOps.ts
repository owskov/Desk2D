import { CadDocument, computeTableLayout, createId, makeBaseProps, TABLE_MIN_ROW_HEIGHT_RATIO, TableEntity } from '@core/index';
import { inflateRawSync } from './pdfUnicodeAndImages';
import { detectCsvDelimiter } from '@core/csvDelimiter';

/**
 * GAP-11: Pure TypeScript CSV / TSV / Excel (`.xlsx` OOXML ZIP) Data Link importer & updater.
 * Zero external runtime dependencies — validates ZIP CRC-32, sizes, exact DEFLATE consumption,
 * OOXML package relationships, self-closing cells, and strict memory/dimension budgets.
 */

export interface ParsedDataLinkResult {
  format: 'csv' | 'tsv' | 'xlsx';
  sheetName?: string;
  sheetNames?: string[];
  rows: string[][];
  warnings: string[];
}

const MAX_ZIP_ENTRIES = 512;
const MAX_XLSX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_XLSX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_XLSX_TOTAL_DECODED_BYTES = 32 * 1024 * 1024;
// Aligned strictly with projectIO.ts TableEntity validation cap (5000 rows) so saved .f2d/.f2dst always re-open cleanly!
const MAX_SHEET_ROWS = 5_000;
const MAX_SHEET_COLS = 256;
const MAX_MATERIALIZED_CELLS = 200_000;
const MAX_XML_ELEMENTS = 500_000;

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipDirectoryEntry {
  name: string;
  /** General purpose bit flags; bit 0 means the entry is encrypted. */
  flags: number;
  method: number;
  crc: number;
  compSize: number;
  uncompSize: number;
  localOff: number;
}

/** The entries of a ZIP's central directory, or null when it is no ZIP (or larger than `maxInputBytes`). */
export function indexZipDirectory(bytes: Uint8Array, maxInputBytes = MAX_XLSX_INPUT_BYTES): ZipDirectoryEntry[] | null {
  if (bytes.byteLength > maxInputBytes || bytes.length < 22) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD signature 0x06054b50 scanning backwards from end (max 64KB comment)
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return null;

  const declaredEntries = dv.getUint16(eocdPos + 10, true);
  if (declaredEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive exceeds entry limit (${declaredEntries} > ${MAX_ZIP_ENTRIES}).`);
  }
  const cdSize = dv.getUint32(eocdPos + 12, true);
  let cdPos = dv.getUint32(eocdPos + 16, true);
  if (cdPos + cdSize > eocdPos) return null;

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const list: ZipDirectoryEntry[] = [];
  for (let i = 0; i < declaredEntries && cdPos + 46 <= bytes.length; i++) {
    if (dv.getUint32(cdPos, true) !== 0x02014b50) return null;
    const flags = dv.getUint16(cdPos + 8, true);
    const method = dv.getUint16(cdPos + 10, true);
    const crc = dv.getUint32(cdPos + 16, true);
    const compSize = dv.getUint32(cdPos + 20, true);
    const uncompSize = dv.getUint32(cdPos + 24, true);
    const nameLen = dv.getUint16(cdPos + 28, true);
    const extraLen = dv.getUint16(cdPos + 30, true);
    const commentLen = dv.getUint16(cdPos + 32, true);
    const localOff = dv.getUint32(cdPos + 42, true);
    if (cdPos + 46 + nameLen + extraLen + commentLen > bytes.length) return null;
    const name = decoder.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));
    cdPos += 46 + nameLen + extraLen + commentLen;
    list.push({ name, flags, method, crc, compSize, uncompSize, localOff });
  }
  return list;
}

/** One entry's bytes, checked against its headers, sizes and CRC-32; counts them against `budget`. */
export function extractZipEntry(
  bytes: Uint8Array,
  entry: ZipDirectoryEntry,
  budget: { remaining: number },
  maxEntryBytes = MAX_XLSX_ENTRY_BYTES,
): Uint8Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.localOff + 30 > bytes.length || dv.getUint32(entry.localOff, true) !== 0x04034b50) {
    throw new Error(`Corrupt ZIP local header for "${entry.name}".`);
  }
  const localMethod = dv.getUint16(entry.localOff + 8, true);
  const localFlags = dv.getUint16(entry.localOff + 6, true);
  const lNameLen = dv.getUint16(entry.localOff + 26, true);
  const lExtraLen = dv.getUint16(entry.localOff + 28, true);
  if (localMethod !== entry.method) {
    throw new Error(`ZIP compression method mismatch for "${entry.name}".`);
  }
  const localName = new TextDecoder('utf-8', { fatal: false }).decode(
    bytes.subarray(entry.localOff + 30, entry.localOff + 30 + lNameLen),
  );
  if (localName !== entry.name) {
    throw new Error(`ZIP local/central filename mismatch for "${entry.name}".`);
  }
  // If data descriptor bit (bit 3) is NOT set, local header sizes & CRC must match central directory
  if ((localFlags & 0x08) === 0) {
    const lCrc = dv.getUint32(entry.localOff + 14, true);
    const lComp = dv.getUint32(entry.localOff + 18, true);
    const lUncomp = dv.getUint32(entry.localOff + 22, true);
    if (lCrc !== entry.crc || lComp !== entry.compSize || lUncomp !== entry.uncompSize) {
      throw new Error(`ZIP local/central integrity mismatch for "${entry.name}".`);
    }
  }

  const dataStart = entry.localOff + 30 + lNameLen + lExtraLen;
  if (dataStart + entry.compSize > bytes.length) {
    throw new Error(`ZIP entry "${entry.name}" is truncated.`);
  }
  if ((localFlags & 0x01) !== 0 || (entry.flags & 0x01) !== 0) {
    throw new Error(`ZIP entry "${entry.name}" is encrypted.`);
  }
  if (entry.uncompSize > maxEntryBytes || entry.uncompSize > budget.remaining) {
    throw new Error(`ZIP entry "${entry.name}" exceeds decoded memory safety budget.`);
  }

  const rawSlice = bytes.subarray(dataStart, dataStart + entry.compSize);
  let out: Uint8Array;
  if (entry.method === 0) {
    if (entry.compSize !== entry.uncompSize || entry.compSize > maxEntryBytes || entry.compSize > budget.remaining) {
      throw new Error(`ZIP stored entry "${entry.name}" failed size validation.`);
    }
    out = new Uint8Array(rawSlice);
  } else if (entry.method === 8) {
    const maxCap = Math.min(maxEntryBytes, budget.remaining);
    const inflated = inflateRawSync(rawSlice, 0, maxCap, true);
    if (!inflated) {
      throw new Error(`ZIP deflate decompression failed for "${entry.name}".`);
    }
    out = inflated;
  } else {
    throw new Error(`Unsupported ZIP compression method ${entry.method} for "${entry.name}".`);
  }

  if (out.length !== entry.uncompSize) {
    throw new Error(`ZIP uncompressed size mismatch for "${entry.name}" (expected ${entry.uncompSize}, got ${out.length}).`);
  }
  if (crc32(out) !== entry.crc) {
    throw new Error(`ZIP CRC-32 checksum mismatch for "${entry.name}".`);
  }
  budget.remaining -= out.length;
  return out;
}

/**
 * Pure-TS ZIP reader supporting Stored (method 0) and Deflate (method 8) entries.
 * Enforces per-entry & aggregate byte budgets, local/central header consistency, and CRC-32!
 */
export function readZipArchiveEntries(
  bytes: Uint8Array,
  filter?: (entryName: string) => boolean,
): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>();
  const dir = indexZipDirectory(bytes);
  if (!dir) return entries;
  const budget = { remaining: MAX_XLSX_TOTAL_DECODED_BYTES };
  for (const item of dir) {
    if (filter && !filter(item.name)) continue;
    entries.set(item.name, extractZipEntry(bytes, item, budget));
  }
  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]{1,8});/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
      return String.fromCodePoint(cp);
    })
    .replace(/&#(\d{1,10});/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
      return String.fromCodePoint(cp);
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeOoxmlPath(baseDir: string, target: string): string | null {
  const raw = target.trim().replace(/\\/g, '/');
  if (!raw || /^[a-z]+:/i.test(raw)) return null; // Reject external URLs / schemes
  const combined = raw.startsWith('/') ? raw.slice(1) : (baseDir ? `${baseDir}/${raw}` : raw);
  const parts = combined.split('/');
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null; // Reject path traversal above archive root
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

function dirOf(pathStr: string): string {
  const idx = pathStr.lastIndexOf('/');
  return idx >= 0 ? pathStr.slice(0, idx) : '';
}

function relsPathFor(partPath: string): string {
  const idx = partPath.lastIndexOf('/');
  if (idx < 0) return `_rels/${partPath}.rels`;
  return `${partPath.slice(0, idx)}/_rels/${partPath.slice(idx + 1)}.rels`;
}

function parseXmlAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`(?:^|[\\s:])${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  return m ? (m[1] ?? m[2] ?? '') : null;
}

function parseRelsXml(xml: string, basePartPath: string): Array<{ id: string; type: string; target: string }> {
  const baseDir = dirOf(basePartPath);
  const out: Array<{ id: string; type: string; target: string }> = [];
  const re = /<(?:[a-zA-Z0-9_-]+:)?Relationship\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const tag = m[0];
    const targetMode = parseXmlAttr(tag, 'TargetMode');
    if (targetMode && targetMode.toLowerCase() === 'external') continue;
    const id = parseXmlAttr(tag, 'Id');
    const type = parseXmlAttr(tag, 'Type') ?? '';
    const rawTarget = parseXmlAttr(tag, 'Target');
    if (id && rawTarget) {
      const normalized = normalizeOoxmlPath(baseDir, rawTarget);
      if (normalized) out.push({ id, type, target: normalized });
    }
  }
  return out;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

/**
 * Linear O(n) namespace-aware XML element scanner with strict element budget.
 * Explicitly handles self-closing tags (`<row r="1"/>`, `<c r="A1"/>`) and never backtracks on malformed XML!
 */
function scanXmlElements(
  xml: string,
  localName: string,
  budget: { remaining: number },
  onElement: (attrs: string, inner: string, isSelfClosing: boolean) => boolean | void,
): void {
  let pos = 0;
  const len = xml.length;
  const openRe = new RegExp(`^<(?:[a-zA-Z0-9_-]+:)?${localName}(?=[\\s/>])`);
  const closeRe = new RegExp(`</(?:[a-zA-Z0-9_-]+:)?${localName}\\s*>`, 'g');

  while (pos < len) {
    const start = xml.indexOf('<', pos);
    if (start < 0) break;
    if (--budget.remaining < 0) {
      throw new Error(`XML exceeds structural element budget (${MAX_XML_ELEMENTS}).`);
    }
    const probe = xml.slice(start, start + localName.length + 34);
    if (!openRe.test(probe)) {
      pos = start + 1;
      continue;
    }
    // Find closing `>` respecting quoted attribute values
    let i = start + 1;
    let quote: string | null = null;
    while (i < len) {
      const ch = xml[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      i++;
    }
    if (i >= len) break;
    const tagEnd = i;
    const isSelfClosing = xml[tagEnd - 1] === '/';
    let nameEnd = start + 1;
    while (nameEnd < tagEnd && !/\s/.test(xml[nameEnd]) && xml[nameEnd] !== '/') nameEnd++;
    const attrs =
      nameEnd < tagEnd
        ? xml.slice(nameEnd, isSelfClosing ? tagEnd - 1 : tagEnd)
        : '';

    if (isSelfClosing) {
      if (onElement(attrs, '', true) === false) return;
      pos = tagEnd + 1;
      continue;
    }

    closeRe.lastIndex = tagEnd + 1;
    const cm = closeRe.exec(xml);
    if (!cm) break;
    const inner = xml.slice(tagEnd + 1, cm.index);
    if (onElement(attrs, inner, false) === false) return;
    pos = cm.index + cm[0].length;
  }
}

function scanWorksheetCells(
  rowInner: string,
  budget: { remaining: number },
  onCell: (attrs: string, inner: string) => void,
): void {
  scanXmlElements(rowInner, 'c', budget, (attrs, inner) => {
    onCell(attrs, inner);
  });
}

/**
 * Parse an Excel `.xlsx` binary workbook into rectangular string cell rows (pure TypeScript, zero deps).
 * Loads ONLY required workbook parts lazily from the ZIP central directory and enforces strict budgets.
 */
export function parseXlsxWorkbook(
  bytes: Uint8Array,
  requestedSheet?: string,
): ParsedDataLinkResult {
  const warnings: string[] = [];
  if (bytes.byteLength > MAX_XLSX_INPUT_BYTES) {
    return {
      format: 'xlsx',
      rows: [],
      warnings: [`Workbook exceeds input size limit (${Math.round(MAX_XLSX_INPUT_BYTES / (1024 * 1024))} MiB).`],
    };
  }

  let dir: ZipDirectoryEntry[] | null;
  try {
    dir = indexZipDirectory(bytes);
  } catch (err) {
    return {
      format: 'xlsx',
      rows: [],
      warnings: [err instanceof Error ? err.message : 'Invalid .xlsx ZIP archive.'],
    };
  }
  if (!dir || dir.length === 0) {
    return { format: 'xlsx', rows: [], warnings: ['File is not a valid .xlsx (ZIP/OOXML) archive.'] };
  }

  const byName = new Map<string, ZipDirectoryEntry>();
  for (const e of dir) byName.set(e.name, e);
  const budget = { remaining: MAX_XLSX_TOTAL_DECODED_BYTES };
  const dec = new TextDecoder('utf-8', { fatal: false });
  const readPart = (partName: string): string | null => {
    const entry = byName.get(partName);
    if (!entry) return null;
    const raw = extractZipEntry(bytes, entry, budget);
    return dec.decode(raw);
  };

  try {
    // 1. Resolve workbook part via root `_rels/.rels` (fallback `xl/workbook.xml`)
    let workbookPath = 'xl/workbook.xml';
    const rootRelsXml = readPart('_rels/.rels');
    if (rootRelsXml) {
      const rootRels = parseRelsXml(rootRelsXml, '');
      const wbRel = rootRels.find((r) => r.type.toLowerCase().endsWith('/officedocument'));
      if (wbRel) workbookPath = wbRel.target;
    }

    const wbXml = readPart(workbookPath);
    const wbRelsXml = readPart(relsPathFor(workbookPath));
    const wbRels = wbRelsXml ? parseRelsXml(wbRelsXml, workbookPath) : [];
    const relById = new Map<string, { type: string; target: string }>();
    for (const r of wbRels) relById.set(r.id, { type: r.type, target: r.target });

    // 2. Discover worksheet list from workbook + typed relationships
    const sheetInfos: Array<{ name: string; path: string }> = [];
    if (wbXml) {
      const shRe = /<(?:[a-zA-Z0-9_-]+:)?sheet\b[^>]*>/g;
      let sm: RegExpExecArray | null;
      while ((sm = shRe.exec(wbXml)) !== null) {
        const name = parseXmlAttr(sm[0], 'name');
        const rid = parseXmlAttr(sm[0], 'id');
        if (name) {
          const rel = rid ? relById.get(rid) : undefined;
          const resolved =
            rel?.target ??
            normalizeOoxmlPath(dirOf(workbookPath), `worksheets/sheet${sheetInfos.length + 1}.xml`);
          if (resolved) {
            sheetInfos.push({ name: decodeXmlEntities(name), path: resolved });
          }
        }
      }
    }
    if (sheetInfos.length === 0) {
      for (const k of Array.from(byName.keys()).sort()) {
        if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
          sheetInfos.push({ name: k.replace(/^xl\/worksheets\/|\.xml$/gi, ''), path: k });
        }
      }
    }
    if (sheetInfos.length === 0) {
      return { format: 'xlsx', rows: [], warnings: ['No worksheets found in .xlsx archive.'] };
    }

    const sheetNames = sheetInfos.map((s) => s.name);
    let chosen: { name: string; path: string } | undefined;
    if (requestedSheet && requestedSheet.trim().length > 0) {
      chosen = sheetInfos.find((s) => s.name.toLowerCase() === requestedSheet.trim().toLowerCase());
      if (!chosen) {
        return {
          format: 'xlsx',
          sheetNames,
          rows: [],
          warnings: [`Worksheet "${requestedSheet}" was not found (available: ${sheetNames.join(', ')}).`],
        };
      }
    } else {
      chosen = sheetInfos[0];
    }

    // 3. Parse shared strings via typed relationship (fallback `xl/sharedStrings.xml`) using linear O(n) XML scanner
    const xmlBudget = { remaining: MAX_XML_ELEMENTS };
    const sharedStrings: string[] = [];
    const ssRel = wbRels.find((r) => r.type.toLowerCase().endsWith('/sharedstrings'));
    const ssPath = ssRel?.target ?? normalizeOoxmlPath(dirOf(workbookPath), 'sharedStrings.xml') ?? 'xl/sharedStrings.xml';
    const ssXml = readPart(ssPath);
    if (ssXml) {
      scanXmlElements(ssXml, 'si', xmlBudget, (_attrs, siInner, isSelfClosing) => {
        if (isSelfClosing) {
          sharedStrings.push('');
          return;
        }
        let combined = '';
        scanXmlElements(siInner, 't', xmlBudget, (_ta, tInner) => {
          combined += decodeXmlEntities(tInner);
        });
        sharedStrings.push(combined);
      });
    }

    // 4. Read ONLY the chosen worksheet XML
    const sheetXml = readPart(chosen.path);
    if (sheetXml === null) {
      return {
        format: 'xlsx',
        sheetName: chosen.name,
        sheetNames,
        rows: [],
        warnings: [`Worksheet "${chosen.path}" is missing from archive.`],
      };
    }

    // 5. Parse rows & cells with linear O(n) scanner (handles self-closing `<row r="1"/>` accurately!) & strict bounds
    const gridMap = new Map<number, Map<number, string>>();
    let maxRow = -1;
    let maxCol = -1;
    let fallbackRowIdx = 0;
    let sheetBoundError: string | null = null;

    scanXmlElements(sheetXml, 'row', xmlBudget, (rowAttrs, rowInner, isSelfClosing) => {
      if (sheetBoundError) return false;
      const rAttr = parseXmlAttr(rowAttrs, 'r');
      const rowIdx = rAttr && /^\d+$/.test(rAttr) ? Math.max(0, parseInt(rAttr, 10) - 1) : fallbackRowIdx;
      fallbackRowIdx = rowIdx + 1;
      if (rowIdx >= MAX_SHEET_ROWS) {
        sheetBoundError = `Worksheet row index ${rowIdx + 1} exceeds safety limit (${MAX_SHEET_ROWS} rows).`;
        return false;
      }
      // Record explicit empty/self-closing row index in maxRow before returning so trailing empty rows are preserved!
      if (rowIdx > maxRow) maxRow = rowIdx;
      if (isSelfClosing || !rowInner) return;

      let colCursor = 0;
      scanWorksheetCells(rowInner, xmlBudget, (attrs, inner) => {
        if (sheetBoundError) return;
        const refStr = parseXmlAttr(attrs, 'r');
        const refM = refStr ? /^([A-Z]+)(\d+)$/i.exec(refStr) : null;
        const colIdx = refM ? colLettersToIndex(refM[1].toUpperCase()) : colCursor;
        colCursor = colIdx + 1;
        if (colIdx < 0 || colIdx >= MAX_SHEET_COLS) {
          sheetBoundError = `Worksheet column index ${colIdx + 1} exceeds safety limit (${MAX_SHEET_COLS} columns).`;
          return;
        }
        const cellType = parseXmlAttr(attrs, 't') ?? '';
        let val = '';
        if (cellType === 'inlineStr') {
          scanXmlElements(inner, 't', xmlBudget, (_ta, tInner) => {
            val += decodeXmlEntities(tInner);
          });
        } else {
          let rawV = '';
          scanXmlElements(inner, 'v', xmlBudget, (_va, vInner) => {
            rawV = decodeXmlEntities(vInner);
            return false;
          });
          if (cellType === 's') {
            const si = parseInt(rawV, 10);
            val = Number.isInteger(si) && si >= 0 && si < sharedStrings.length ? sharedStrings[si] : '';
          } else if (cellType === 'b') {
            val = rawV === '1' ? 'TRUE' : 'FALSE';
          } else {
            val = rawV;
          }
        }

        if (!gridMap.has(rowIdx)) gridMap.set(rowIdx, new Map());
        gridMap.get(rowIdx)!.set(colIdx, val);
        if (rowIdx > maxRow) maxRow = rowIdx;
        if (colIdx > maxCol) maxCol = colIdx;
      });
    });

    if (sheetBoundError) {
      return {
        format: 'xlsx',
        sheetName: chosen.name,
        sheetNames,
        rows: [],
        warnings: [sheetBoundError],
      };
    }

    if (maxRow < 0 || maxCol < 0) {
      return {
        format: 'xlsx',
        sheetName: chosen.name,
        sheetNames,
        rows: [],
        warnings: ['Worksheet contains no cells.'],
      };
    }

    const totalCells = (maxRow + 1) * (maxCol + 1);
    if (totalCells > MAX_MATERIALIZED_CELLS) {
      return {
        format: 'xlsx',
        sheetName: chosen.name,
        sheetNames,
        rows: [],
        warnings: [
          `Worksheet materialized grid (${maxRow + 1}×${maxCol + 1} = ${totalCells} cells) exceeds safety limit (${MAX_MATERIALIZED_CELLS}).`,
        ],
      };
    }

    const rows: string[][] = [];
    for (let r = 0; r <= maxRow; r++) {
      const rMap = gridMap.get(r);
      const outRow: string[] = [];
      for (let c = 0; c <= maxCol; c++) {
        outRow.push(rMap?.get(c) ?? '');
      }
      rows.push(outRow);
    }

    return {
      format: 'xlsx',
      sheetName: chosen.name,
      sheetNames,
      rows,
      warnings,
    };
  } catch (err) {
    return {
      format: 'xlsx',
      rows: [],
      warnings: [err instanceof Error ? err.message : 'Failed to parse .xlsx workbook.'],
    };
  }
}

/**
 * Parse RFC 4180 CSV or TSV text into rectangular rows.
 * Preserves spaces inside quoted fields, rejects unterminated quotes, and enforces strict cell budgets.
 */
export function parseDelimitedTable(text: string, formatHint?: 'csv' | 'tsv'): ParsedDataLinkResult {
  if (text.length > MAX_XLSX_INPUT_BYTES) {
    return {
      format: formatHint ?? 'csv',
      rows: [],
      warnings: ['CSV/TSV input exceeds size safety limit.'],
    };
  }
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] ?? '';
  const delim =
    formatHint === 'tsv' || (formatHint !== 'csv' && firstLine.includes('\t') && !firstLine.includes(','))
      ? '\t'
      : (firstLine.includes(';') && !firstLine.includes(',')) || detectCsvDelimiter(clean) === ';'
        ? ';'
        : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let fieldWasQuoted = false;

  const pushCell = () => {
    row.push(fieldWasQuoted ? cell : cell.trim());
    cell = '';
    fieldWasQuoted = false;
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim().length === 0 && !fieldWasQuoted) {
      cell = '';
      inQuotes = true;
      fieldWasQuoted = true;
    } else if (ch === delim) {
      pushCell();
      if (row.length > MAX_SHEET_COLS) {
        return {
          format: delim === '\t' ? 'tsv' : 'csv',
          rows: [],
          warnings: [`CSV/TSV exceeds column limit (${MAX_SHEET_COLS} columns).`],
        };
      }
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      const wasQuoted = fieldWasQuoted;
      const hadRowFields = row.length > 0 || wasQuoted || cell.length > 0;
      pushCell();
      // Preserve explicit empty data rows (e.g. `,` or `"" , ""`) while ignoring bare blank separator lines!
      if (hadRowFields && (row.length > 1 || row[0].length > 0 || wasQuoted)) {
        rows.push(row);
        if (rows.length > MAX_SHEET_ROWS) {
          return {
            format: delim === '\t' ? 'tsv' : 'csv',
            rows: [],
            warnings: [`CSV/TSV exceeds row limit (${MAX_SHEET_ROWS} rows).`],
          };
        }
      }
      row = [];
    } else {
      cell += ch;
    }
  }
  if (inQuotes) {
    return {
      format: delim === '\t' ? 'tsv' : 'csv',
      rows: [],
      warnings: ['Malformed CSV/TSV: unterminated quoted field.'],
    };
  }
  if (cell.length > 0 || row.length > 0 || fieldWasQuoted) {
    const hadMultiOrQuoted = row.length > 0 || fieldWasQuoted;
    pushCell();
    if (hadMultiOrQuoted || row.some((c) => c.length > 0)) {
      rows.push(row);
      if (rows.length > MAX_SHEET_ROWS) {
        return {
          format: delim === '\t' ? 'tsv' : 'csv',
          rows: [],
          warnings: [`CSV/TSV exceeds row limit (${MAX_SHEET_ROWS} rows).`],
        };
      }
    }
  }

  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (maxCols > MAX_SHEET_COLS || rows.length * maxCols > MAX_MATERIALIZED_CELLS) {
    return {
      format: delim === '\t' ? 'tsv' : 'csv',
      rows: [],
      warnings: [
        `CSV/TSV materialized grid (${rows.length}×${maxCols}) exceeds safety limit (${MAX_MATERIALIZED_CELLS} cells).`,
      ],
    };
  }
  for (const r of rows) {
    while (r.length < maxCols) r.push('');
  }
  return {
    format: delim === '\t' ? 'tsv' : 'csv',
    rows,
    warnings: rows.length === 0 ? ['No tabular rows found.'] : [],
  };
}

/**
 * Create or update a `TableEntity` bound via `dataLinkMeta` from `.csv`, `.tsv`, or `.xlsx` data (GAP-11).
 */
export function applyDataLinkToDocument(
  doc: CadDocument,
  input: string | Uint8Array,
  options: {
    sourceName: string;
    sheetName?: string;
    targetTableId?: string;
    position?: { x: number; y: number };
    textHeight?: number;
  },
): { doc: CadDocument; tableId: string | null; rows: number; cols: number; warnings: string[] } {
  const existingTarget = options.targetTableId
    ? doc.entities.find((e): e is TableEntity => e.id === options.targetTableId && e.type === 'table')
    : undefined;
  const effectiveSheetName = options.sheetName ?? existingTarget?.dataLinkMeta?.sheetName;
  const isXlsx =
    input instanceof Uint8Array ||
    options.sourceName.toLowerCase().endsWith('.xlsx');
  const parsed = isXlsx
    ? parseXlsxWorkbook(
        input instanceof Uint8Array ? input : new TextEncoder().encode(input),
        effectiveSheetName,
      )
    : parseDelimitedTable(
        typeof input === 'string' ? input : new TextDecoder('utf-8').decode(input),
        options.sourceName.toLowerCase().endsWith('.tsv') ? 'tsv' : undefined,
      );

  if (parsed.rows.length === 0) {
    return { doc, tableId: null, rows: 0, cols: 0, warnings: parsed.warnings };
  }

  const rowCount = parsed.rows.length;
  const colCount = parsed.rows[0].length;
  const th = options.textHeight ?? existingTarget?.textHeight ?? Math.max(2.5, doc.settings.textHeight || 2.5);
  const meta: NonNullable<TableEntity['dataLinkMeta']> = {
    sourceName: options.sourceName,
    format: parsed.format,
    sheetName: parsed.sheetName,
    lastSyncedAt: new Date().toISOString(),
    rowCount,
    colCount,
  };

  const title = parsed.sheetName ? `${options.sourceName} (${parsed.sheetName})` : options.sourceName;

  if (existingTarget) {
    const scale = existingTarget.textHeight > 0 ? th / existingTarget.textHeight : 1;
    const layout = computeTableLayout(parsed.rows, th, { title: existingTarget.title });
    const minRowH = th * TABLE_MIN_ROW_HEIGHT_RATIO;
    const refRowH =
      existingTarget.rowHeights.length > 1
        ? existingTarget.rowHeights[existingTarget.rowHeights.length - 1] * scale
        : (existingTarget.rowHeights[0] !== undefined ? existingTarget.rowHeights[0] * scale : layout.rowHeights[0]);
    const colWidths = Array.from({ length: colCount }, (_, c) => {
      if (existingTarget.colWidths[c] === undefined) return layout.colWidths[c];
      const scaled = existingTarget.colWidths[c] * scale;
      return scaled >= layout.colWidths[c] - 1e-3 * Math.max(1, scale) ? scaled : layout.colWidths[c];
    });
    const rowHeights = Array.from({ length: rowCount }, (_, r) => {
      if (existingTarget.rowHeights[r] === undefined) return Math.max(refRowH, minRowH);
      const scaled = existingTarget.rowHeights[r] * scale;
      return scaled >= minRowH - 1e-3 * Math.max(1, scale) ? scaled : minRowH;
    });
    const updated: TableEntity = {
      ...existingTarget,
      rows: rowCount,
      cols: colCount,
      colWidths,
      rowHeights,
      textHeight: th,
      cells: parsed.rows,
      dataLinkMeta: meta,
    };
    return {
      doc: { ...doc, entities: doc.entities.map((e) => (e.id === existingTarget.id ? updated : e)) },
      tableId: existingTarget.id,
      rows: rowCount,
      cols: colCount,
      warnings: parsed.warnings,
    };
  }

  const base = makeBaseProps(doc);
  const id = createId();
  const layout = computeTableLayout(parsed.rows, th, { title });
  const table: TableEntity = {
    ...base,
    id,
    type: 'table',
    position: options.position ?? { x: 0, y: 0 },
    rows: rowCount,
    cols: colCount,
    colWidths: layout.colWidths,
    rowHeights: layout.rowHeights,
    cells: parsed.rows,
    textHeight: th,
    title,
    dataLinkMeta: meta,
  };

  return {
    doc: { ...doc, entities: [...doc.entities, table] },
    tableId: id,
    rows: rowCount,
    cols: colCount,
    warnings: parsed.warnings,
  };
}
