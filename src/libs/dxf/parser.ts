import { readCustomPattern, hideMaskFrames, restoreHatchLinks } from '@core/cadExchangeGeometry';
import { solidAlpha } from './solidAlpha';
import { TableImportLimitError } from './tableImportLimit';
import { HATCH_PATTERNS } from '@geom/index';
import { acceptsPaperHeight, PAPER_HEIGHT_APP, readPaperHeight } from '@core/paperHeight';
import { DESK2D_TEXT_CAP_APPID, dxfFactorToLineSpacing, estimateTextWidth, mtextLinePitch, restoreLegacyDesk2dMTextSpacing, TEXT_CHAR_WIDTH } from '@core/textMetrics';
import { importedFont } from '@core/cadExchange';
import { ARC_EXTENT_XDATA_TAG, parseArcExtentXdata } from '@core/radialArcExtent';
import { parseInspectionXdata } from '@core/inspectionXdata';
import { applyOwnTitleBlockDefault } from '@core/titleBlockDetect';
import { parseBlockPinsXdata, parseBlockUnitsXdata, noteRailData, parseWireNetXdata, restoreWireNets, WIRE_LABEL_XDATA_TAG, WIRE_NET_XDATA_TAG, type WireNetXdata } from '@core/wireNetExchange';
import { parseXrefFileMeta, restoreXrefsFromBlocks, XREF_LAYER_SEPARATOR, type XrefFileMeta } from '@core/xrefExchange';
import { isStoredUserSheetTitle, restoreFileTitleBlocks } from '@core/titleBlockFile';
import {
  angleBetweenPoints,
  arcSweepCCW,
  bulgeToArc,
  compactExactLoops,
  DEG2RAD,
  dist,
  exactLoopBuilder,
  type ExactLoopArea,
  midpoint,
  normalizeAngle,
  normalizePolylineWidths,
  Point2D,
  PolylineVertex,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
  sampleNurbsCurve,
  sampleSpline,
  unitDir,
} from '@geom/index';

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DOC_MINSERT_INSTANCES = 50_000;
const MAX_DOC_TABLE_CELLS = 100_000;
const MAX_TABLE_ROWS = 2_000;
const MAX_TABLE_COLS = 500;

interface DxfExpansionBudget {
  minsertRemaining: number;
  tableCellsRemaining: number;
}

function createDxfExpansionBudget(): DxfExpansionBudget {
  return {
    minsertRemaining: MAX_DOC_MINSERT_INSTANCES,
    tableCellsRemaining: MAX_DOC_TABLE_CELLS,
  };
}
import {
  aciToHex,
  ALL_LINETYPES,
  applyParsedDimAltPost,
  applyParsedDimPost,
  decodeRegionCurvesXdata,
  mirrorRegionCurves,
  normalizeLegacyAltPostOverride,
  BlockDefinition,
  InsertEntity,
  CadDocument,
  CadEntity,
  CadUnit,
  createBlankDocument,
  withoutUnusedStarterLayers,
  createLegacyImportDimStyle,
  createLegacyImportSettings,
  entityBBox,
  isEntityVisible,
  withLayerTableSpelling,
  createId,
  DimensionEntity,
  restoreBlockDimensionSpace,
  DimStyle,
  DimStyleOverrides,
  dimDecimalSeparatorFromFile,
  DrawingSettings,
  dxfTrueColorToHex,
  EntityColor,
  GdtSymbol,
  keepStyleDecimalSeparator,
  MTextEntity,
  TableEntity,
  TextEntity,
  Layer,
  LayoutConfig,
  LinetypeName,
  LinetypeDefinition,
  LinetypeStyleRecord,
  DxfRawPair,
  PAPER_SIZES_MM,
  PaperSizeName,
  PaperViewport,
  attributeKey,
  TextStyle,
  ucsFromFileAxes,
} from '@core/index';
import { isFullEllipseSweep, unsupportedInsunitsReason } from './declaredUnits';
import { DxfPairReader, type DxfPair } from './pairReader';
import { paperEntitiesToMm, paperUnitMm } from './paperUnits';
import { noteGuessedSheetPaper, paperFromMediaName } from './sheetPaper';
import { getTableRecord, putTableRecord, resolveTableNameCase } from '@core/tableNames';
import { julianDateToMs } from '@core/compareOrder';
import { emptyOpenReplacements, noteHatchPattern, noteLinetype, noteSolidFill, type OpenReplacements } from '@core/openReplacements';
import { settleFileLinetypes } from '@core/fileLinetypes';
import { applyFileObjects } from '@core/fileObjects';
import { applyFileClipFilters, fileClipFilters, hasBlockClipReadNote, type FileSpatialFilter } from '@core/blockClip';
import { cleanLinetypePattern, fileLinetypeNameOf, mapDxfLinetype } from '@core/linetypePatterns';
import { applyFileDimensionAssociations, type FileDimAssoc, type FileDimAssocRef } from '@core/dimensionAssociation';
import { fileDimLayer } from '@core/dimLayerFile';
import { noteProductionData, restoreProductionData } from '@cam/productionExchange';
import { parseArrayXdata, restoreArraysFromFile, type ArrayFileTag } from '@core/arrayExchange';
import { imageFromFileRecord, PENDING_IMAGE_DEF, resolveImageFiles } from '@core/imageExchange';
import { cleanViewportBorderFields, normalizeViewportTwistRad, viewportDcsToWcsCenter } from '@core/paperSheet';

/** Infer font family + bold/italic from a DXF/DWG STYLE font filename and optional ACAD TrueType XDATA (`1000` family / `1071` flags). */
export function inferTextStyleFontMeta(
  fontFile: string,
  ttFamily = '',
  ttFlags = 0,
): { fontFamily: TextStyle['fontFamily']; bold: boolean; italic: boolean } {
  const f = (fontFile || '').trim().toLowerCase();
  const fam = (ttFamily || '').trim().toLowerCase();
  const combined = `${f} ${fam}`;
  const fontFamily: TextStyle['fontFamily'] =
    combined.includes('mono') ||
    combined.includes('courier') ||
    combined.includes('cour') ||
    combined.includes('consola') ||
    combined.includes('menlo') ||
    combined.includes('fira') ||
    combined.includes('jetbrains')
      ? 'mono'
      : combined.includes('roman') ||
          combined.includes('times') ||
          combined.includes('serif') ||
          combined.includes('georgia') ||
          combined.includes('garamond') ||
          combined.includes('cambria')
        ? 'serif'
        : 'sans';
  const baseName = f.replace(/\.(ttf|otf|shx)$/i, '');
  const boldFromFlags = (ttFlags & 0x02000000) !== 0;
  const italicFromFlags = (ttFlags & 0x01000000) !== 0;
  const boldFromName =
    baseName.includes('bold') ||
    /(?:^|[^a-z])(arialbd|timesbd|consolab|courbd|georgiab|arialbi|timesbi|consolaz|courbi|georgiaz)$/.test(baseName);
  const italicFromName =
    baseName.includes('italic') ||
    baseName.includes('oblique') ||
    /(?:^|[^a-z])(ariali|timesi|consolai|couri|georgiai|arialbi|timesbi|consolaz|courbi|georgiaz)$/.test(baseName);
  return {
    fontFamily,
    bold: boldFromFlags || boldFromName,
    italic: italicFromFlags || italicFromName,
  };
}

/**
 * Map the standard single-line SHX font files back to Desk2D's built-in stroke fonts (engraving round trip).
 * Only applied to Desk2D engraving styles (`ENGRAVE_*`) so ordinary SHX drawings keep their existing rendering.
 */
export function shxFileToStrokeFont(fontFile: string): TextStyle['strokeFont'] | undefined {
  const f = (fontFile || '').trim().toLowerCase().replace(/^.*[\\/]/, '');
  if (!f.endsWith('.shx') && f.includes('.')) return undefined;
  const base = f.replace(/\.shx$/, '');
  if (base === 'simplex') return 'simplex';
  if (base === 'romans') return 'romans';
  if (base === 'isocp' || base === 'iso' || base === 'isoct') return 'iso';
  if (base === 'gothice' || base === 'gothicg' || base === 'gothici') return 'gothic';
  return undefined;
}

const GDT_CHAR_TO_SYMBOL: Record<string, GdtSymbol> = {
  j: 'position',
  b: 'perpendicularity',
  f: 'parallelism',
  r: 'concentricity',
  c: 'flatness',
  u: 'straightness',
  e: 'circularity',
  g: 'cylindricity',
  k: 'profileLine',
  d: 'profileSurface',
  a: 'angularity',
  h: 'runout',
  t: 'totalRunout',
  i: 'symmetry',
};

const GDT_CHAR_TO_UNICODE: Record<string, string> = {
  j: '⌖',
  b: '⊥',
  f: '∥',
  r: '◎',
  c: '⏥',
  u: '⎯',
  e: '○',
  g: '⌭',
  k: '⌒',
  d: '⌓',
  a: '∠',
  h: '↗',
  t: '⌰',
  i: '⌯',
  n: '⌀',
  m: 'Ⓜ',
  l: 'Ⓛ',
  s: 'Ⓢ',
  p: 'Ⓟ',
};

/** Parse an AutoCAD `TOLERANCE` feature control frame string (e.g. `{\Fgdt;j}%%v{\Fgdt;n}0.25{\Fgdt;m}%%vA%%vB%%vC^J10`). */
export function parseGdtControlFrameText(raw: string): {
  symbol: GdtSymbol;
  diameterSymbol: boolean;
  toleranceValue: string;
  materialCondition: '' | 'M' | 'L' | 'S';
  datum1?: string;
  datum2?: string;
  datum3?: string;
  extraRows?: string[];
  rawRows?: string[][];
} {
  // AutoCAD TOLERANCE separates stacked rows with `\P`, caret newline `^J`, or LF/CRLF
  const splitRows = (raw || '').split(/\\P|\^J|\r?\n/);
  const firstRow = splitRows[0] ?? '';
  const cells = firstRow.split(/%%v/i).map((c) => c.trim());
  const stripFont = (s: string) =>
    s
      .replace(/\{\\Fgdt(?:\.shx)?(?:[^;]*);([^}]*)\}/gi, '$1')
      .replace(/\{\\f[^;]*;([^}]*)\}/gi, '$1')
      .replace(/[{}]/g, '')
      .trim();

  // Cell 0: geometric characteristic symbol (GDT font letter or name)
  let symbol: GdtSymbol = 'position';
  const symCell = cells[0] ?? '';
  const gdtSymMatch = /\{\\Fgdt(?:\.shx)?(?:[^;]*);([a-z])\}/i.exec(symCell);
  if (gdtSymMatch && GDT_CHAR_TO_SYMBOL[gdtSymMatch[1].toLowerCase()]) {
    symbol = GDT_CHAR_TO_SYMBOL[gdtSymMatch[1].toLowerCase()];
  } else {
    const cleanSym = stripFont(symCell).toLowerCase();
    if (cleanSym.length === 1 && GDT_CHAR_TO_SYMBOL[cleanSym]) {
      symbol = GDT_CHAR_TO_SYMBOL[cleanSym];
    } else if (cleanSym.includes('perp') || cleanSym === '⊥') symbol = 'perpendicularity';
    else if (cleanSym.includes('para') || cleanSym === '//' || cleanSym === '∥') symbol = 'parallelism';
    else if (cleanSym.includes('conc') || cleanSym === '◎') symbol = 'concentricity';
    else if (cleanSym.includes('flat') || cleanSym === '⏥') symbol = 'flatness';
    else if (cleanSym.includes('str') || cleanSym === '⎯') symbol = 'straightness';
    else if (cleanSym.includes('circ') || cleanSym === '○') symbol = 'circularity';
    else if (cleanSym.includes('cyl') || cleanSym === '⌭') symbol = 'cylindricity';
    else if (cleanSym.includes('prl') || cleanSym === '⌒') symbol = 'profileLine';
    else if (cleanSym.includes('prs') || cleanSym === '⌓') symbol = 'profileSurface';
    else if (cleanSym.includes('ang') || cleanSym === '∠') symbol = 'angularity';
    else if (cleanSym.includes('trun') || cleanSym === '⌰') symbol = 'totalRunout';
    else if (cleanSym.includes('run') || cleanSym === '↗') symbol = 'runout';
    else if (cleanSym.includes('sym') || cleanSym === '⌯') symbol = 'symmetry';
  }

  // Cell 1: tolerance zone (optional diameter `{\Fgdt;n}` / `%%c` / `Ø`, numeric value, optional MMC/LMC/RFS `{\Fgdt;m/l/s}`)
  let tolRaw = cells[1] ?? '';
  let diameterSymbol = /\{\\Fgdt(?:\.shx)?(?:[^;]*);n\}|%%c|Ø|⌀/i.test(tolRaw);
  tolRaw = tolRaw.replace(/\{\\Fgdt(?:\.shx)?(?:[^;]*);n\}|%%c|Ø|⌀/gi, '');
  let materialCondition: '' | 'M' | 'L' | 'S' = '';
  const mcMatch = /\{\\Fgdt(?:\.shx)?(?:[^;]*);([mls])\}|\(([MLS])\)|([ⓂⓁⓈ])/i.exec(tolRaw);
  if (mcMatch) {
    const mcChar = mcMatch[1] || mcMatch[2] || (mcMatch[3] === 'Ⓜ' ? 'M' : mcMatch[3] === 'Ⓛ' ? 'L' : 'S');
    materialCondition = mcChar.toUpperCase() as 'M' | 'L' | 'S';
    tolRaw = tolRaw.replace(mcMatch[0], '');
  }
  const toleranceValue = decodeAutoCadText(stripFont(tolRaw)) || '0.05';

  const cleanDatum = (s?: string): string | undefined => {
    if (!s) return undefined;
    const cleaned = decodeAutoCadText(
      s
        .replace(/\{\\Fgdt(?:\.shx)?(?:[^;]*);([a-z]+)\}/gi, (_, chars: string) =>
          Array.from(chars)
            .map((ch) => GDT_CHAR_TO_UNICODE[ch.toLowerCase()] ?? ch)
            .join(''),
        )
        .replace(/\{\\f[^;]*;([^}]*)\}/gi, '$1')
        .replace(/[{}]/g, '')
        .trim(),
    );
    return cleaned || undefined;
  };
  const datumOffset = cells.length >= 6 ? 3 : 2;
  const datum1 = cleanDatum(cells[datumOffset]);
  const datum2 = cleanDatum(cells[datumOffset + 1]);
  const datum3 = cleanDatum(cells[datumOffset + 2]);
  const parsedRawRows: string[][] =
    raw && raw.length > 0
      ? splitRows.map((r) => r.split(/%%v/i).map((c) => cleanDatum(c) ?? ''))
      : [];
  const extraRows = splitRows
    .slice(1)
    .map((r) => {
      const parsedCells = r.split(/%%v/i).map((c) => cleanDatum(c) ?? '');
      while (parsedCells.length > 1 && parsedCells[parsedCells.length - 1] === '') {
        parsedCells.pop();
      }
      return parsedCells.some((c) => c.length > 0) ? parsedCells.join(' | ') : '';
    })
    .filter((r) => r.length > 0);
  return {
    symbol,
    diameterSymbol,
    toleranceValue,
    materialCondition,
    ...(datum1 ? { datum1 } : {}),
    ...(datum2 ? { datum2 } : {}),
    ...(datum3 ? { datum3 } : {}),
    ...(extraRows.length > 0 ? { extraRows } : {}),
    ...(parsedRawRows.length > 0 ? { rawRows: parsedRawRows } : {}),
  };
}

const DXF_CODEPAGE_MAP: Record<string, string> = {
  ANSI_1250: 'windows-1250',
  ANSI_1251: 'windows-1251',
  ANSI_1252: 'windows-1252',
  ANSI_1253: 'windows-1253',
  ANSI_1254: 'windows-1254',
  ANSI_1255: 'windows-1255',
  ANSI_1256: 'windows-1256',
  ANSI_1257: 'windows-1257',
  ANSI_1258: 'windows-1258',
  ANSI_874: 'windows-874',
  ANSI_932: 'shift_jis',
  ANSI_936: 'gbk',
  ANSI_949: 'euc-kr',
  ANSI_950: 'big5',
  'ISO8859-1': 'windows-1252',
  'ISO8859-2': 'iso-8859-2',
  'ISO8859-5': 'iso-8859-5',
  'ISO8859-7': 'iso-8859-7',
  'ISO8859-9': 'windows-1254',
  DOS437: 'cp437',
  DOS850: 'cp850',
  DOS852: 'windows-1250',
  DOS865: 'cp865',
  DOS866: 'ibm866',
  MACINTOSH: 'macintosh',
  BIG5: 'big5',
  GB2312: 'gb18030',
  JOHAB: 'euc-kr',
};

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧' +
  '╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩' +
  '≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

const CP865_HIGH =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜø£Ø₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«¤' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧' +
  '╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩' +
  '≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

const CP850_HIGH =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜø£Ø×ƒ' +
  'áíóúñÑªº¿®¬½¼¡«»' +
  '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
  '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤' +
  'ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
  'ÓßÔÒõÕµþÞÚÛÙýÝ¯´' +
  '\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';

function decodeSingleByteTable(bytes: Uint8Array, high128: string): string {
  const chars = new Array<string>(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    chars[i] = b < 0x80 ? String.fromCharCode(b) : high128[b - 0x80];
  }
  return chars.join('');
}

function decodeWithCodepage(bytes: Uint8Array, encoding: string): string {
  if (encoding === 'cp437') return decodeSingleByteTable(bytes, CP437_HIGH);
  if (encoding === 'cp850') return decodeSingleByteTable(bytes, CP850_HIGH);
  if (encoding === 'cp865') return decodeSingleByteTable(bytes, CP865_HIGH);
  return new TextDecoder(encoding).decode(bytes);
}

function detectDxfHeaderEncodingInfo(bytes: Uint8Array): {
  declaredEncoding: string | null;
  isPreR2007: boolean;
} {
  const sampleLen = Math.min(bytes.length, 32768);
  let ascii = '';
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    ascii += b >= 0x09 && b <= 0x7e ? String.fromCharCode(b) : ' ';
  }
  const verMatch = /\$ACADVER\s+\d+\s+AC(\d{4})/i.exec(ascii);
  const verNum = verMatch ? parseInt(verMatch[1], 10) : NaN;
  const isPreR2007 = Number.isFinite(verNum) && verNum < 1021;
  const cpMatch = /\$DWGCODEPAGE\s+\d+\s+([A-Za-z0-9_-]+)/i.exec(ascii);
  const declaredEncoding = cpMatch ? (DXF_CODEPAGE_MAP[cpMatch[1].toUpperCase()] ?? null) : null;
  return { declaredEncoding, isPreR2007 };
}

const BINARY_DXF_SENTINEL = 'AutoCAD Binary DXF\r\n\x1a\x00';

/** Check whether raw DXF bytes begin with the 22-byte Autodesk Binary DXF sentinel. */
export function isBinaryDxfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < BINARY_DXF_SENTINEL.length) return false;
  for (let i = 0; i < BINARY_DXF_SENTINEL.length; i++) {
    if (bytes[i] !== BINARY_DXF_SENTINEL.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Decode an Autodesk Binary DXF byte stream (both R10–R12 1-byte group codes with `0xFF` 2-byte escapes
 * and R13–R2024 2-byte little-endian `Int16` group codes) into standard ASCII DXF text for `parseDxf`.
 */
export function decodeBinaryDxfToAscii(bytes: Uint8Array): string {
  if (!isBinaryDxfBytes(bytes) || bytes.length <= 24) {
    throw new Error('Failed to decode Binary DXF: file is truncated or missing Binary DXF header.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = BINARY_DXF_SENTINEL.length;

  // R10–R12 uses 1-byte group codes (0xFF followed by Int16LE for >= 255); R13+ uses 2-byte Int16LE group codes.
  let is16BitCode: boolean;
  if (bytes[pos] === 0 && bytes[pos + 1] === 0) {
    is16BitCode = true;
  } else if (bytes[pos] === 0 && bytes[pos + 1] !== 0) {
    is16BitCode = false;
  } else if (bytes[pos] === 0xff && pos + 2 < bytes.length && bytes[pos + 1] === 0xe7 && bytes[pos + 2] === 0x03) {
    is16BitCode = false;
  } else {
    is16BitCode = true;
  }

  const readCode = (): number | null => {
    if (is16BitCode) {
      if (pos + 2 > bytes.length) return null;
      const c = dv.getInt16(pos, true);
      pos += 2;
      return c;
    }
    if (pos >= bytes.length) return null;
    const b = bytes[pos++];
    if (b === 0xff) {
      if (pos + 2 > bytes.length) return null;
      const c = dv.getInt16(pos, true);
      pos += 2;
      return c;
    }
    return b;
  };

  let isPreR2007 = !is16BitCode;
  let declaredEncoding: string | null = null;
  let lastHeaderVar = '';
  const latin1Dec = new TextDecoder('latin1');
  const utf8Dec = new TextDecoder('utf-8', { fatal: true });
  const decodeRawString = (raw: Uint8Array): string => {
    let allAscii = true;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] >= 0x80) {
        allAscii = false;
        break;
      }
    }
    if (allAscii) return latin1Dec.decode(raw);
    if (isPreR2007 && declaredEncoding) {
      try {
        return decodeWithCodepage(raw, declaredEncoding);
      } catch {
        // Fall through to UTF-8 / windows-1252
      }
    }
    if (!isPreR2007) {
      try {
        return utf8Dec.decode(raw);
      } catch {
        // Fall through to codepage fallback
      }
    }
    try {
      return decodeWithCodepage(raw, declaredEncoding ?? 'windows-1252');
    } catch {
      return latin1Dec.decode(raw);
    }
  };

  const out: string[] = [];
  let pairCount = 0;
  while (pos < bytes.length) {
    const code = readCode();
    if (code === null) break;
    let val: string;
    if (
      (code >= 0 && code <= 9) ||
      (code >= 100 && code <= 109) ||
      (code >= 300 && code <= 309) ||
      (code >= 320 && code <= 369) ||
      (code >= 390 && code <= 399) ||
      (code >= 410 && code <= 419) ||
      (code >= 430 && code <= 439) ||
      (code >= 470 && code <= 481) ||
      code === 999 ||
      (code >= 1000 && code <= 1003) ||
      (code >= 1005 && code <= 1009)
    ) {
      const start = pos;
      while (pos < bytes.length && bytes[pos] !== 0) pos++;
      val = decodeRawString(bytes.subarray(start, pos));
      if (pos < bytes.length) pos++; // consume NUL terminator
      if (code === 9) {
        lastHeaderVar = val.trim().toUpperCase();
      } else if (code === 1 && lastHeaderVar === '$ACADVER') {
        const verMatch = /^AC(\d{4})/i.exec(val.trim());
        if (verMatch) isPreR2007 = parseInt(verMatch[1], 10) < 1021;
      } else if (code === 3 && lastHeaderVar === '$DWGCODEPAGE') {
        declaredEncoding = DXF_CODEPAGE_MAP[val.trim().toUpperCase()] ?? declaredEncoding;
      }
    } else if ((code >= 310 && code <= 319) || code === 1004) {
      if (pos >= bytes.length) {
        throw new Error(`Failed to decode Binary DXF: truncated binary chunk for group code ${code}.`);
      }
      const chunkLen = bytes[pos++];
      if (pos + chunkLen > bytes.length) {
        throw new Error(`Failed to decode Binary DXF: binary chunk overflows EOF for group code ${code}.`);
      }
      let hex = '';
      for (let i = 0; i < chunkLen; i++) {
        hex += bytes[pos++].toString(16).padStart(2, '0').toUpperCase();
      }
      val = hex;
    } else if (
      (code >= 10 && code <= 59) ||
      (code >= 110 && code <= 149) ||
      (code >= 210 && code <= 239) ||
      (code >= 460 && code <= 469) ||
      (code >= 1010 && code <= 1059)
    ) {
      if (pos + 8 > bytes.length) {
        throw new Error(`Failed to decode Binary DXF: truncated double value for group code ${code}.`);
      }
      val = String(dv.getFloat64(pos, true));
      pos += 8;
    } else if (
      (code >= 60 && code <= 79) ||
      (code >= 170 && code <= 179) ||
      (code >= 270 && code <= 289) ||
      (code >= 370 && code <= 389) ||
      (code >= 400 && code <= 409) ||
      (code >= 1060 && code <= 1070)
    ) {
      if (pos + 2 > bytes.length) {
        throw new Error(`Failed to decode Binary DXF: truncated 16-bit integer for group code ${code}.`);
      }
      val = String(dv.getInt16(pos, true));
      pos += 2;
    } else if (code >= 290 && code <= 299) {
      if (pos + 1 > bytes.length) {
        throw new Error(`Failed to decode Binary DXF: truncated boolean value for group code ${code}.`);
      }
      val = String(bytes[pos++]);
    } else if (
      (code >= 90 && code <= 99) ||
      (code >= 420 && code <= 429) ||
      (code >= 440 && code <= 459) ||
      code === 1071
    ) {
      if (pos + 4 > bytes.length) {
        throw new Error(`Failed to decode Binary DXF: truncated 32-bit integer for group code ${code}.`);
      }
      val = String(dv.getInt32(pos, true));
      pos += 4;
    } else if (code >= 160 && code <= 169) {
      if (pos + 8 > bytes.length) {
        throw new Error(`Failed to decode Binary DXF: truncated 64-bit integer for group code ${code}.`);
      }
      const lo = dv.getUint32(pos, true);
      const hi = dv.getInt32(pos + 4, true);
      val = String(hi * 4294967296 + lo);
      pos += 8;
    } else {
      throw new Error(`Failed to decode Binary DXF: unsupported group code ${code} at byte offset ${pos}.`);
    }
    out.push(String(code), val);
    pairCount++;
    if (code === 0 && val === 'EOF') break;
  }

  if (pairCount === 0) {
    throw new Error('Failed to decode Binary DXF: no DXF records found.');
  }
  return out.join('\n') + '\n';
}

/** Reject MicroStation DGN v7 / v8 (OLE2) files renamed as .dxf with an actionable message. */
function assertNotDgnBytes(bytes: Uint8Array): void {
  // Detect Bentley MicroStation DGN v7 (2D: 08 09 FE 02, 3D: C8 09 FE 02) and DGN v8 / OLE2 Compound File (D0 CF 11 E0 A1 B1 1A E1)
  if (
    bytes.length >= 4 &&
    (bytes[0] === 0x08 || bytes[0] === 0xc8) &&
    bytes[1] === 0x09 &&
    bytes[2] === 0xfe &&
    bytes[3] === 0x02
  ) {
    const dimLabel = bytes[0] === 0xc8 ? '3D' : '2D';
    throw new Error(
      `Failed to decode DXF: file is a binary ${dimLabel} DGN (IGDS v7) design file renamed as .dxf — please export as DXF or DWG.`,
    );
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  ) {
    throw new Error(
      'Failed to decode DXF: file is an OLE2 / MicroStation DGN v8 compound binary file renamed as .dxf — please export as DXF or DWG.',
    );
  }
}

/** Single-byte codepages where `0xC2` is `Â` (making repeated `Â²`/`Â°`/`Â±`/`Â«`/`Â»` unmistakable UTF-8 mojibake). */
const C2_ACIRC_ENCODINGS = new Set(['windows-1250', 'windows-1252', 'windows-1254', 'windows-1258', 'iso-8859-2']);

/** Single-byte Latin codepages where `0xC3..0xC5` UTF-8 lead bytes produce classic Latin mojibake (`Ã¦`, `Ã¸`, `Ã¥`, `Ä™`, etc.). */
const LATIN_MOJIBAKE_ENCODINGS = new Set([
  'windows-1250',
  'windows-1252',
  'windows-1254',
  'windows-1257',
  'windows-1258',
  'iso-8859-2',
]);

/** Multi-byte East Asian codepages where valid codepage bytes must always take precedence over UTF-8 heuristics. */
const MULTIBYTE_LEGACY_ENCODINGS = new Set(['gbk', 'gb18030', 'shift_jis', 'big5', 'euc-kr']);

const BIT_ILLEGAL = 1;
const BIT_CAD_PUNCT = 2;
const BIT_EXTRA_AMBIG = 4;
const BIT_C3_PUNCT_AMBIG = 8;

const CAD_PUNCT_BYTES = [
  0x85, 0x91, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97,
  0xa0, 0xa7, 0xab, 0xb0, 0xb1, 0xb2, 0xb3, 0xb5, 0xb7, 0xbb,
];
const C3_PUNCT_AMBIG_BYTES = [0x96, 0x97, 0xab, 0xb0, 0xb1, 0xb2, 0xbb];

function buildCodepageByteTable(illegal: number[], extraAmbig: number[]): Uint8Array {
  const tbl = new Uint8Array(256);
  for (const b of CAD_PUNCT_BYTES) tbl[b] |= BIT_CAD_PUNCT;
  for (const b of C3_PUNCT_AMBIG_BYTES) tbl[b] |= BIT_C3_PUNCT_AMBIG;
  for (const b of illegal) tbl[b] |= BIT_ILLEGAL;
  for (const b of extraAmbig) tbl[b] |= BIT_EXTRA_AMBIG;
  return tbl;
}

const DEFAULT_BYTE_TABLE = buildCodepageByteTable([], []);
const ISO_C1_ILLEGAL = Array.from({ length: 32 }, (_, idx) => 0x80 + idx);
const CODEPAGE_BYTE_TABLES: Record<string, Uint8Array> = {
  'windows-1250': buildCodepageByteTable(
    [0x81, 0x83, 0x88, 0x90, 0x98],
    [0x8a, 0x8c, 0x8d, 0x8e, 0x8f, 0x9a, 0x9c, 0x9d, 0x9e, 0x9f, 0xa3, 0xa5, 0xaa, 0xaf, 0xb3, 0xb9, 0xba, 0xbc, 0xbe, 0xbf],
  ),
  'windows-1251': buildCodepageByteTable([0x98], []),
  'windows-1252': buildCodepageByteTable([0x81, 0x8d, 0x8f, 0x90, 0x9d], [0x8a, 0x8c, 0x8e, 0x9a, 0x9c, 0x9e, 0x9f]),
  'windows-1253': buildCodepageByteTable(
    [0x81, 0x88, 0x8a, 0x8c, 0x8d, 0x8e, 0x8f, 0x90, 0x98, 0x9a, 0x9c, 0x9d, 0x9e, 0x9f, 0xaa, 0xd2, 0xff],
    [],
  ),
  'windows-1254': buildCodepageByteTable([0x81, 0x8d, 0x8e, 0x8f, 0x90, 0x9d, 0x9e], [0x8a, 0x8c, 0x9a, 0x9c, 0x9f]),
  'windows-1257': buildCodepageByteTable(
    [0x81, 0x83, 0x88, 0x8a, 0x8c, 0x90, 0x98, 0x9a, 0x9c, 0x9f, 0xa1, 0xa5],
    [0xa8, 0xaa, 0xaf, 0xb8, 0xba, 0xbf],
  ),
  'windows-1258': buildCodepageByteTable([0x81, 0x8a, 0x8d, 0x8e, 0x8f, 0x90, 0x9a, 0x9d, 0x9e], []),
  'iso-8859-2': buildCodepageByteTable(ISO_C1_ILLEGAL, []),
  'iso-8859-5': buildCodepageByteTable(ISO_C1_ILLEGAL, []),
  'iso-8859-7': buildCodepageByteTable(ISO_C1_ILLEGAL, []),
};

function isContraUtf8Codepoint(cp: number, declaredEncoding: string): boolean {
  // C1 controls, surrogates, Private Use Area, and Unicode non-characters never occur in genuine UTF-8 CAD text.
  if (cp >= 0x0080 && cp <= 0x009f) return true;
  if (cp >= 0xd800 && cp <= 0xf8ff) return true;
  if ((cp >= 0xfdd0 && cp <= 0xfdef) || (cp & 0xffff) >= 0xfffe) return true;
  // Accidental 2-byte/3-byte/4-byte legacy collisions land in combining marks, obscure/historic ranges, or alien scripts.
  if (cp >= 0x0250 && cp <= 0x036f) return true;
  if (cp >= 0x0370 && cp <= 0x0385) return true;
  if (cp >= 0x03d0 && cp <= 0x03ff) return true;
  if (cp >= 0x0460 && cp <= 0x04ff) return true;
  if (cp >= 0x0530 && cp <= 0x1fff) {
    if (declaredEncoding === 'windows-1255' && cp >= 0x0590 && cp <= 0x05ff) return false;
    if (declaredEncoding === 'windows-1256' && cp >= 0x0600 && cp <= 0x06ff) return false;
    if (declaredEncoding === 'windows-874' && cp >= 0x0e00 && cp <= 0x0e7f) return false;
    if (declaredEncoding === 'windows-1258' && cp >= 0x1e00 && cp <= 0x1eff) return false;
    return true;
  }
  if (cp >= 0x20d0 && cp <= 0x20ff) return true;
  if (cp >= 0x2c00 && cp <= 0x2fff) return true;
  if (cp >= 0x3400 && cp <= 0x4dbf) return true;
  if (cp >= 0xa000 && cp <= 0xabff) return true;
  if (cp >= 0xfb00 && cp <= 0xfeff) return true;
  if (cp >= 0x10000 && (cp < 0x1f300 || cp > 0x1faff)) return true;
  return false;
}

/**
 * Decide ONCE per file whether a pre-R2007 DXF file declaring a legacy `$DWGCODEPAGE` was actually written as UTF-8.
 * Declared codepage always wins whenever the bytes can reasonably be read as the declared codepage (including
 * accidental valid-UTF-8 legacy pairs like CP1252 `BLÅ–HVID` [C5 96], `MÅ²` [C5 B2], `Å° Å°` [C5 B0], `Ø°` [D8 B0],
 * CP1250 `Äš` [C4 9A], CP1251 `а«»` [E0 AB BB], or isolated `Ã©` [C3 A9]).
 * Returns true only when the entire file is 100% valid UTF-8 with zero contra-evidence and strong whole-file UTF-8
 * proof (repeated mojibake / codepage-illegal bytes, or invalid/PUA decoding in a declared multi-byte CJK codepage).
 */
function isUnambiguousUtf8InLegacyCodepage(bytes: Uint8Array, declaredEncoding: string): boolean {
  const isMultibyte = MULTIBYTE_LEGACY_ENCODINGS.has(declaredEncoding);
  const tbl = CODEPAGE_BYTE_TABLES[declaredEncoding] ?? DEFAULT_BYTE_TABLE;
  const c2IsAcirc = C2_ACIRC_ENCODINGS.has(declaredEncoding);
  const isLatinMojibake = LATIN_MOJIBAKE_ENCODINGS.has(declaredEncoding);
  const isCp1252 = declaredEncoding === 'windows-1252';

  let seqCount = 0;
  let strongCount = 0;
  let illegalCount = 0;
  let suspectCount = 0;
  let cyrRun = 0;
  let cyrNonPunct = 0;
  let cyrStrong = 0;
  let grkRun = 0;
  let grkNonPunct = 0;
  let grkStrong = 0;
  let cjkRun = 0;
  let cjkStrong = 0;
  let activeRun = 0;

  const flushRuns = () => {
    if (cyrRun > 0) {
      if (cyrRun >= 2 && cyrNonPunct >= 2) cyrStrong += cyrRun;
      cyrRun = 0;
      cyrNonPunct = 0;
    }
    if (grkRun > 0) {
      if (grkRun >= 2 && grkNonPunct >= 2) grkStrong += grkRun;
      grkRun = 0;
      grkNonPunct = 0;
    }
    if (cjkRun > 0) {
      if (cjkRun >= 2) cjkStrong += cjkRun;
      else suspectCount++;
      cjkRun = 0;
    }
    activeRun = 0;
  };

  let i = 0;
  const n = bytes.length;
  while (i < n) {
    if (bytes[i] < 0x80) {
      if (activeRun !== 0) flushRuns();
      i++;
      while (i < n && bytes[i] < 0x80) i++;
      continue;
    }
    const b0 = bytes[i];
    let cp = 0;
    let len = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= n) return false;
      b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return false;
      cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      len = 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= n) return false;
      b1 = bytes[i + 1];
      b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return false;
      if (b0 === 0xe0 && b1 < 0xa0) return false;
      if (b0 === 0xed && b1 >= 0xa0) return false;
      cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      len = 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= n) return false;
      b1 = bytes[i + 1];
      b2 = bytes[i + 2];
      b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return false;
      if (b0 === 0xf0 && b1 < 0x90) return false;
      if (b0 === 0xf4 && b1 > 0x8f) return false;
      cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      len = 4;
    } else {
      return false;
    }
    if (isContraUtf8Codepoint(cp, declaredEncoding)) return false;
    seqCount++;

    if (!isMultibyte) {
      const m0 = tbl[b0];
      const m1 = tbl[b1];
      const m2 = len >= 3 ? tbl[b2] : 0;
      const m3 = len === 4 ? tbl[b3] : 0;
      const hasIllegal = ((m0 | m1 | m2 | m3) & BIT_ILLEGAL) !== 0;
      if (hasIllegal) illegalCount++;

      const isE2Punct = len === 3 && b0 === 0xe2 && (b1 === 0x80 || b1 === 0x82 || (b1 >= 0x84 && b1 <= 0x89));
      if (len === 3 && !isE2Punct && (m1 & BIT_CAD_PUNCT) !== 0 && (m2 & BIT_CAD_PUNCT) !== 0) {
        return false;
      }

      if (len === 2 && (b0 === 0xd0 || b0 === 0xd1) && (cp === 0x0401 || cp === 0x0451 || (cp >= 0x0410 && cp <= 0x044f))) {
        if (activeRun !== 0 && activeRun !== 1) flushRuns();
        cyrRun++;
        if ((m1 & BIT_CAD_PUNCT) === 0) cyrNonPunct++;
        activeRun = 1;
      } else if (len === 2 && (b0 === 0xce || b0 === 0xcf) && cp >= 0x0386 && cp <= 0x03ce) {
        if (activeRun !== 0 && activeRun !== 2) flushRuns();
        grkRun++;
        if ((m1 & BIT_CAD_PUNCT) === 0) grkNonPunct++;
        activeRun = 2;
      } else if (
        len === 3 &&
        ((cp >= 0x3000 && cp <= 0x30ff) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xac00 && cp <= 0xd7a3))
      ) {
        if (activeRun !== 0 && activeRun !== 3) flushRuns();
        cjkRun++;
        activeRun = 3;
      } else {
        if (activeRun !== 0) flushRuns();
        if (isE2Punct) {
          strongCount += 2;
        } else if (len === 2 && b0 === 0xc2 && b1 >= 0xa0) {
          if (c2IsAcirc) strongCount++;
        } else if (len === 2 && b0 === 0xc3 && isLatinMojibake) {
          if ((m1 & BIT_C3_PUNCT_AMBIG) === 0) strongCount++;
        } else if (len === 2 && (b0 === 0xc4 || b0 === 0xc5) && isLatinMojibake) {
          if (hasIllegal) {
            strongCount++;
          } else if ((m1 & (BIT_CAD_PUNCT | BIT_EXTRA_AMBIG)) !== 0) {
            if (isCp1252) suspectCount++;
          } else {
            strongCount++;
          }
        } else if (hasIllegal) {
          strongCount++;
        }
      }
    }
    i += len;
  }
  if (activeRun !== 0) flushRuns();
  if (seqCount === 0) return false;
  if (isMultibyte) {
    // For multi-byte East Asian codepages (Shift-JIS, GBK, Big5, EUC-KR), the declared codepage wins whenever the
    // bytes decode cleanly without error or Private Use Area corruption; only provably invalid/PUA files switch to UTF-8.
    try {
      const decoded = new TextDecoder(declaredEncoding, { fatal: true }).decode(bytes);
      if (seqCount >= 2) {
        for (let k = 0; k < decoded.length; k++) {
          const c = decoded.charCodeAt(k);
          if (c >= 0xe000 && c <= 0xf8ff) return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  }
  const totalStrong = strongCount + cyrStrong + grkStrong + cjkStrong;
  if (totalStrong < 2) return false;
  if (illegalCount >= 2) return true;
  if (illegalCount >= 1 && totalStrong > suspectCount) return true;
  return totalStrong >= suspectCount * 2;
}

/**
 * Decode raw DXF bytes into a JS string:
 * - Transparently decodes Autodesk Binary DXF (`AutoCAD Binary DXF\r\n\x1a\x00`, R10–R2024) into ASCII DXF text.
 * - Honors UTF-8 BOM when present.
 * - Per Autodesk DXF specification, pre-R2007 files (`$ACADVER < AC1021`) with a declared legacy `$DWGCODEPAGE`
 *   (e.g. `ANSI_1252`, `ANSI_1251`) decode directly under that codepage unless the byte stream is unambiguously
 *   UTF-8 written under a single-byte legacy header (e.g. `m²` as `C2 B2` in `AC1015`/`ANSI_1252`).
 * - R2007+ (`AC1021+`) and unversioned files try strict UTF-8 first, falling back to `$DWGCODEPAGE` / `windows-1252`.
 */
export function decodeDxfBytes(bytes: Uint8Array): string {
  assertNotDgnBytes(bytes);
  if (isBinaryDxfBytes(bytes)) {
    return decodeBinaryDxfToAscii(bytes);
  }
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (hasUtf8Bom) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  const { declaredEncoding, isPreR2007 } = detectDxfHeaderEncodingInfo(bytes);
  if (isPreR2007 && declaredEncoding && !isUnambiguousUtf8InLegacyCodepage(bytes, declaredEncoding)) {
    try {
      return decodeWithCodepage(bytes, declaredEncoding);
    } catch {
      // Fall through to UTF-8 / fallback below
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const enc = declaredEncoding ?? 'windows-1252';
    try {
      return decodeWithCodepage(bytes, enc);
    } catch {
      try {
        return new TextDecoder('windows-1252').decode(bytes);
      } catch {
        return new TextDecoder('latin1').decode(bytes);
      }
    }
  }
}

/** Decode `\U+XXXX` escapes inside DXF symbol identifiers (layer, block, dimstyle, layout names, tags). */
export function decodeDxfSymbolName(raw: string): string {
  if (typeof raw !== 'string' || !raw || (!raw.includes('\\U+') && !raw.includes('\\u+'))) {
    return typeof raw === 'string' ? raw : '';
  }
  return raw.replace(/\\[uU]\+([0-9A-Fa-f]{4})/g, (_, hex: string) => {
    const n = parseInt(hex, 16);
    return Number.isFinite(n) ? String.fromCharCode(n) : '';
  });
}

/** Infer the closest standard Free2dCad `PaperSizeName` and orientation from sheet dimensions in mm. */
export function inferPaperSizeFromMm(
  w: number,
  h: number,
): { paperSize: PaperSizeName; orientation: 'landscape' | 'portrait' } {
  if (!(w > 10 && h > 10)) return { paperSize: 'A3', orientation: 'landscape' };
  const orientation: 'landscape' | 'portrait' = w >= h ? 'landscape' : 'portrait';
  const shortSide = Math.min(w, h);
  const longSide = Math.max(w, h);
  let best: PaperSizeName = 'A3';
  let bestErr = Infinity;
  for (const [name, sz] of Object.entries(PAPER_SIZES_MM) as Array<[PaperSizeName, { width: number; height: number }]>) {
    const err = Math.abs(sz.width - shortSide) + Math.abs(sz.height - longSide);
    if (err < bestErr) {
      bestErr = err;
      best = name;
    }
  }
  return { paperSize: best, orientation };
}

/**
 * Unwrap trailing wrapped control points emitted by AutoCAD/Free2dCad for canonical periodic closed B-splines
 * so editing a single grip or toggling Open/Close in SPLINEDIT preserves exact closed geometry without duplicate CVs.
 */
export function unwrapPeriodicSpline(
  ctrlPts: Point2D[],
  degree: number,
  closed: boolean,
  knots?: number[],
  weights?: number[],
): { points: Point2D[]; knots?: number[]; weights?: number[] } {
  if (!closed || ctrlPts.length <= degree + 2) {
    return { points: ctrlPts, knots, weights };
  }
  const baseN = ctrlPts.length - degree;
  for (let i = 0; i < degree; i++) {
    if (dist(ctrlPts[i], ctrlPts[baseN + i]) > 1e-5) {
      return { points: ctrlPts, knots, weights };
    }
    if (weights && weights.length === ctrlPts.length && Math.abs(weights[i] - weights[baseN + i]) > 1e-5) {
      return { points: ctrlPts, knots, weights };
    }
  }
  if (knots && knots.length >= ctrlPts.length + degree + 1) {
    const step = knots[1] - knots[0];
    if (step <= 1e-12) return { points: ctrlPts, knots, weights };
    for (let k = 1; k < ctrlPts.length + degree; k++) {
      if (Math.abs(knots[k + 1] - knots[k] - step) > 1e-4 * Math.max(1, Math.abs(step))) {
        return { points: ctrlPts, knots, weights };
      }
    }
  }
  return {
    points: ctrlPts.slice(0, baseN),
    knots: undefined,
    weights: weights && weights.length === ctrlPts.length ? weights.slice(0, baseN) : weights,
  };
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function decodeMifEscape(codepageNum: string, hex4: string): string {
  const cpMap: Record<string, string> = {
    '1': 'shift_jis',
    '2': 'big5',
    '3': 'euc-kr',
    '4': 'euc-kr',
    '5': 'gbk',
  };
  const hi = parseInt(hex4.slice(0, 2), 16);
  const lo = parseInt(hex4.slice(2, 4), 16);
  const enc = cpMap[codepageNum];
  if (enc && Number.isFinite(hi) && Number.isFinite(lo)) {
    try {
      return new TextDecoder(enc).decode(new Uint8Array([hi, lo]));
    } catch {
      // Fallback below
    }
  }
  const n = parseInt(hex4, 16);
  return Number.isFinite(n) ? String.fromCharCode(n) : '';
}

/**
 * How many drawing units one paper unit is at a named annotation scale (`$CANNOSCALE`): "1:50" → 50, "2:1" → 0.5,
 * `1/4" = 1'-0"` → 48. Undefined for a name that is not a scale.
 */
export function annotationScaleRatio(name: string): number | undefined {
  const t = name.trim();
  const ratio = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(t);
  if (ratio) {
    const paper = Number(ratio[1]);
    const model = Number(ratio[2]);
    return paper > 0 && model > 0 ? model / paper : undefined;
  }
  const imperial = /^(\d+)(?:\/(\d+))?"\s*=\s*(\d+)'(?:\s*-?\s*(\d+)")?$/.exec(t);
  if (imperial) {
    const paperIn = Number(imperial[1]) / (imperial[2] ? Number(imperial[2]) : 1);
    const modelIn = Number(imperial[3]) * 12 + (imperial[4] ? Number(imperial[4]) : 0);
    return paperIn > 0 && modelIn > 0 ? modelIn / paperIn : undefined;
  }
  return undefined;
}

/** LTYPE groups after the name and description that make up the pattern (linjetyper-bevares-01). */
const LTYPE_ELEMENT_CODES = new Set([72, 73, 40, 49, 74, 75, 340, 46, 50, 44, 45, 9]);
/** STYLE groups after the name a complex linetype's style is written back with. */
const STYLE_RECORD_CODES = new Set([70, 40, 41, 50, 71, 42, 3, 4]);

/**
 * A complex linetype keeps its elements when every style it points to was found: 340 values become `@n` into
 * `styles`. One whose style is missing is not kept (a save writes the built-in, as before).
 */
function resolveComplexLinetypes(
  defs: Record<string, LinetypeDefinition>,
  raw: ReadonlyMap<string, DxfRawPair[]>,
  styles: ReadonlyMap<string, LinetypeStyleRecord>,
): void {
  for (const [key, pairs] of raw) {
    const used: LinetypeStyleRecord[] = [];
    const index = new Map<string, number>();
    let ok = true;
    const out = pairs.map(([code, value]): DxfRawPair => {
      if (code !== 340) return [code, value];
      const style = styles.get(value);
      if (!style) {
        // A 340 of 0 (no style) is right for an element without text or shape; any other handle must be found.
        if (!/^0*$/.test(value)) ok = false;
        return [code, value];
      }
      let n = index.get(value);
      if (n === undefined) {
        n = used.length;
        used.push(style);
        index.set(value, n);
      }
      return [code, `@${n}`];
    });
    if (!ok) continue;
    defs[key] = { ...defs[key], complex: { pairs: out, ...(used.length ? { styles: used } : {}) } };
  }
}

/**
 * A DXF in an older version keeps the element flags it cannot write (text or shape "upright", 74 bit 8) in an XRECORD
 * `ACAD_ROUNDTRIP_2011_LINETYPE`: little-endian int32 values, the element count + 1 first, then every element's full
 * flags. Those flags replace the file's 74 values when they agree with them in every bit the version can write, so a
 * save, in any version, keeps the upright text (linjetyper-bevares-01). Anything else leaves the pairs as they are.
 */
export function withRoundtripLinetypeFlags(pairs: readonly DxfRawPair[], hex: string | undefined): DxfRawPair[] {
  const flags = pairs.filter(([c]) => c === 74).map(([, v]) => parseInt(v, 10));
  const clean = (hex ?? '').replace(/\s+/g, '');
  if (!clean || clean.length % 8 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return [...pairs];
  const words: number[] = [];
  for (let i = 0; i < clean.length; i += 8) {
    const b = clean.slice(i, i + 8).match(/../g)!.map((x) => parseInt(x, 16));
    words.push((b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0);
  }
  if (words[0] !== flags.length + 1 || words.length !== flags.length + 1) return [...pairs];
  const full = words.slice(1);
  if (full.some((f, i) => !Number.isFinite(flags[i]) || f > 0xffff || (f & 7) !== (flags[i] & 7))) return [...pairs];
  let i = 0;
  return pairs.map(([c, v]): DxfRawPair => (c === 74 ? [c, String(full[i++])] : [c, v]));
}

/** The Desk2D linetype for a DXF name; a name it does not have is counted in `replaced` (dxf-besked-erstattet-01). */
function parseLinetype(raw?: string, replaced?: OpenReplacements, onLayer = false): LinetypeName {
  const mapped = mapDxfLinetype(raw);
  if (replaced && raw) noteLinetype(replaced, raw, mapped, onLayer);
  return mapped;
}

/** The Desk2D linetype a DXF or DWG linetype name is read as (core `linetypePatterns.ts`, shared with the DWG reader). */
export { mapDxfLinetype };

/** The file's own linetype name to keep beside the built-in one (linjetype-skala-03, linjetyper-bevares-01). */
const linetypeNameOf = fileLinetypeNameOf;

function parseColor(aci?: number, trueColor?: number): EntityColor {
  if (trueColor !== undefined && trueColor >= 0) {
    return dxfTrueColorToHex(trueColor);
  }
  if (aci === undefined || aci === 256) return 'BYLAYER';
  if (aci === 0) return 'BYBLOCK';
  return aciToHex(Math.abs(aci));
}

/** Decode classic AutoCAD DXF/DWG text escape codes (%%c -> Ø, %%d -> °, %%p -> ±, %%% -> %, %%nnn, \U+XXXX) in single-pass order. */
export function decodeAutoCadText(raw: string): string {
  if (typeof raw !== 'string' || !raw) return typeof raw === 'string' ? raw : '';
  let out = raw;
  // Decode `%%` BEFORE `\U+XXXX` so encoded literal `\U+0025\U+0025c` -> `%%c` and `\U+005CU+0041` -> `\U+0041`!
  if (out.includes('%%')) {
    out = out
      .replace(/%%%/g, '\u0000PCT\u0000')
      .replace(/%%[cC]/g, 'Ø')
      .replace(/%%[dD]/g, '°')
      .replace(/%%[pP]/g, '±')
      .replace(/%%[uUoOkK]/g, '')
      .replace(/%%(\d{3})/g, (_, code: string) => {
        const n = parseInt(code, 10);
        return Number.isFinite(n) && n >= 32 ? String.fromCharCode(n) : '';
      })
      .replace(/\u0000PCT\u0000/g, '%');
  }
  if (out.includes('\\M+') || out.includes('\\m+')) {
    out = out.replace(/\\[mM]\+([1-5])([0-9A-Fa-f]{4})/g, (_, cp: string, hex: string) => decodeMifEscape(cp, hex));
  }
  if (out.includes('\\U+') || out.includes('\\u+')) {
    out = out.replace(/\\[uU]\+([0-9A-Fa-f]{4})/g, (_, hex: string) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCharCode(n) : '';
    });
  }
  return out;
}

/**
 * Clean AutoCAD MTEXT inline formatting without eating stacked fractions (`\S1/2;`),
 * underlined runs (`\L...\l`), Unicode escapes (`\U+00B0`), literal braces (`{b}`),
 * literal backslashes (`\\`), literal `^I`/`^J`/`%%c`, or Free2dCad shorthand fields (`{{LAYER}}`).
 */
export function cleanAutoCadMText(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/\\\\/g, '\u0000BSL\u0000')
    .replace(/\\\{/g, '\u0000LBR\u0000')
    .replace(/\\\}/g, '\u0000RBR\u0000');

  // Protect Free2dCad shorthand fields `{{FIELD}}` so wrapping MTEXT format braces like `{\L{{LAYER}}\l}` unwrap cleanly!
  s = s.replace(/\{\{([^{}]+)\}\}/g, '\u0000F2L\u0000$1\u0000F2R\u0000');

  // Paragraph/column breaks, non-breaking spaces, and caret tab/newline escapes (^I, ^J) run BEFORE \U+XXXX
  // so escaped literal `\U+005EI` / `\U+005EJ` round-trip intact as `^I` / `^J`!
  s = s
    .replace(/\\[PN]/g, '\n')
    .replace(/\\~/g, ' ')
    .replace(/\^[JM]/g, '\n')
    .replace(/\^I/g, ' ');

  // Stacked fractions & tolerances: \S<a>/<b>;, \S<a>^<b>;, \S<a>#<b>;
  // Insert a separating space when a stacked numeric fraction immediately follows a digit (e.g. `3\S1/2;"` -> `3 1/2"`).
  s = s.replace(/(\d)?\\S([^;]*);/g, (_m, prevDigit: string | undefined, body: string) => {
    const formatted = body.replace(/[#\^]/g, '/').trim();
    if (prevDigit) {
      return /^\d/.test(formatted) ? `${prevDigit} \u0001${formatted}` : `${prevDigit}\u0001${formatted}`;
    }
    return `\u0001${formatted}`;
  });

  // Toggle formatting codes (\L/\l underline, \O/\o overline, \K/\k strikethrough) — NO trailing semicolon!
  s = s.replace(/\\[LlOoKk]/g, '\u0001');

  // Parameterized MTEXT format codes ending with `;` (upper or lowercase \A,\C,\F,\H,\Q,\T,\W,\p)
  s = s.replace(/\\(?:[ACFHQTWacfhqtw]|p)[^;]*;/g, '\u0001');

  // Unwrap ONLY `{...}` groups that contained an MTEXT formatting control marker `\u0001`,
  // preserving literal braces like `{b}` and shorthand fields like `{{LAYER}}` / `{{FILENAME}}`!
  let prev = '';
  while (prev !== s) {
    prev = s;
    s = s.replace(/\{([^{}]*\u0001[^{}]*)\}/g, '$1');
  }

  s = s.replace(/\u0001/g, '');

  // Decode \M+nXXXX MIF escapes and %% / \U+XXXX BEFORE stripping empty `{}` grouping breaks
  // (`\\{}U+0041`, `%{}%c`, `^{}I`, `^{}J`) and restoring protected literal `\\`, `\{`, `\}`, `{{FIELD}}`!
  s = s.replace(/\\[mM]\+([1-5])([0-9A-Fa-f]{4})/g, (_, cp: string, hex: string) => decodeMifEscape(cp, hex));
  return decodeAutoCadText(s)
    .replace(/\{\}/g, '')
    .replace(/\u0000F2L\u0000/g, '{{')
    .replace(/\u0000F2R\u0000/g, '}}')
    .replace(/\u0000LBR\u0000/g, '{')
    .replace(/\u0000RBR\u0000/g, '}')
    .replace(/\u0000BSL\u0000/g, '\\');
}

/**
 * Convert an AutoCAD MTEXT insertion point with attachment point `71` (1..9: TL/TC/TR/ML/MC/MR/BL/BC/BR)
 * into Free2dCad's canonical top-left `MTextEntity.position` in world space.
 */
export function adjustMTextAnchorToTopLeft(
  pos: Point2D,
  attachmentPoint: number,
  text: string,
  height: number,
  boxWidth: number,
  lineSpacing: number,
  rotation: number,
): Point2D {
  const att = Math.round(attachmentPoint);
  if (!Number.isFinite(att) || att <= 1 || att > 9) return pos;
  const col = (att - 1) % 3; // 0=left, 1=center, 2=right
  const row = Math.floor((att - 1) / 3); // 0=top, 1=middle, 2=bottom
  const lines = text.split('\n');
  const estTextW = Math.max(height * TEXT_CHAR_WIDTH, ...lines.map((l) => estimateTextWidth(l, height)));
  const w = boxWidth > 0 ? Math.min(boxWidth, estTextW) : estTextW;
  const h = height + Math.max(0, lines.length - 1) * mtextLinePitch(height, lineSpacing);
  const dx = col === 1 ? -w * 0.5 : col === 2 ? -w : 0;
  const dy = row === 1 ? h * 0.5 : row === 2 ? h : 0;
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  return {
    x: pos.x + dx * c - dy * s,
    y: pos.y + dx * s + dy * c,
  };
}

/** Numeric/boolean DimStyle fields a DSTYLE entry can override (DIMDSEP, DIMTOL/DIMLIM, DIMPOST/DIMAPOST are read on their own). */
type NumericDimOverride = Exclude<keyof DimStyleOverrides, 'decimalSeparator' | 'toleranceMode' | 'dimPost' | 'altPost'>;

/** DSTYLE dimvar code → DimStyle field Desk2D applies per dimension. */
const DSTYLE_OVERRIDE_FIELDS: Record<number, NumericDimOverride> = {
  140: 'textHeight', // DIMTXT
  41: 'arrowSize', // DIMASZ
  42: 'extOffset', // DIMEXO
  44: 'extExtend', // DIMEXE
  45: 'roundOff', // DIMRND
  47: 'toleranceUpper', // DIMTP
  48: 'toleranceLower', // DIMTM
  75: 'suppressExt1', // DIMSE1
  76: 'suppressExt2', // DIMSE2
  78: 'zeroSuppression', // DIMZIN
  79: 'angularZeroSuppression', // DIMAZIN
  143: 'altScale', // DIMALTF
  144: 'linearFactor', // DIMLFAC
  170: 'altUnits', // DIMALT
  171: 'altPrecision', // DIMALTD
  172: 'lineInside', // DIMTOFL
  174: 'textInside', // DIMTIX
  179: 'angularPrecision', // DIMADEC
  271: 'precision', // DIMDEC
  272: 'tolerancePrecision', // DIMTDEC
  275: 'angularUnitFormat', // DIMAUNIT
  276: 'fractionFormat', // DIMFRAC
  277: 'unitFormat', // DIMLUNIT
  279: 'textMove', // DIMTMOVE
  289: 'fit', // DIMATFIT
};

/** DIMTMOVE, DIMATFIT, DIMTIX and DIMTOFL as Desk2D keeps them (maal-tekst-udenfor-01); undefined when not valid. */
export function dimFitStyleValue(field: 'textMove' | 'fit' | 'textInside' | 'lineInside', raw: unknown): DimStyle[typeof field] | undefined {
  const v = Number(raw);
  if (!Number.isInteger(v)) return undefined;
  if (field === 'textMove') return v === 0 || v === 1 || v === 2 ? v : undefined;
  if (field === 'fit') return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
  return v === 0 ? false : v === 1 ? true : undefined;
}

function dstyleOverrideValue(field: NumericDimOverride, raw: string): DimStyleOverrides[NumericDimOverride] | undefined {
  if (field === 'textMove' || field === 'fit' || field === 'textInside' || field === 'lineInside') return dimFitStyleValue(field, raw);
  const v = Number(raw);
  if (!Number.isFinite(v)) return undefined;
  switch (field) {
    case 'textHeight':
    case 'arrowSize':
    case 'altScale':
      return v > 0 ? v : undefined;
    case 'extOffset':
    case 'extExtend':
    case 'roundOff':
      return v >= 0 ? v : undefined;
    case 'toleranceUpper':
    case 'toleranceLower':
      return v;
    case 'linearFactor':
      return Math.abs(v) > 1e-9 ? v : undefined;
    case 'altUnits':
    case 'suppressExt1':
    case 'suppressExt2':
      return v === 0 ? false : v === 1 ? true : undefined;
    case 'precision':
    case 'tolerancePrecision':
    case 'altPrecision':
      return Number.isInteger(v) && v >= 0 && v <= 8 ? v : undefined;
    case 'angularPrecision':
      return Number.isInteger(v) && v >= -1 && v <= 8 ? v : undefined;
    case 'angularUnitFormat':
      return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
    case 'angularZeroSuppression':
      return Number.isInteger(v) && v >= 0 && v <= 3 ? v : undefined;
    case 'fractionFormat':
      return v === 0 || v === 1 || v === 2 ? v : undefined;
    case 'unitFormat':
      return Number.isInteger(v) && v >= 1 && v <= 6 ? v : undefined;
    case 'zeroSuppression':
      return Number.isInteger(v) && v >= 0 ? v : undefined;
  }
}

/**
 * Read a DIMENSION's `ACAD`/`DSTYLE` XDATA override list (`1070 <dimvar>` followed by its value). DIMSCALE
 * becomes `dimScale`, values Desk2D's style carries become `styleOverrides`, and the rest is kept verbatim so
 * a DXF save writes it back. Handle values (1005) are dropped: they point at records whose handles change on save.
 */
export function parseDxfDimensionDstyle(pairs: readonly DxfPair[]): Pick<DimensionEntity, 'dimScale' | 'styleOverrides' | 'dstyleUnmapped'> {
  let app = '';
  let start = -1;
  for (let i = 0; i < pairs.length && start < 0; i++) {
    const p = pairs[i];
    if (p.code === 1001) app = p.value.trim().toUpperCase();
    else if (app === 'ACAD' && p.code === 1000 && p.value.trim().toUpperCase() === 'DSTYLE') start = i;
  }
  if (start < 0) return {};
  const out: Pick<DimensionEntity, 'dimScale' | 'styleOverrides' | 'dstyleUnmapped'> = {};
  let dimTol: number | undefined;
  let dimLim: number | undefined;
  let depth = 0;
  for (let i = start + 1; i < pairs.length; i++) {
    const p = pairs[i];
    if (p.code === 1001) break;
    if (p.code === 1002) {
      if (p.value.trim() === '{') depth++;
      else if (p.value.trim() === '}' && --depth <= 0) break;
      continue;
    }
    if (depth !== 1 || p.code !== 1070) continue;
    const next = pairs[i + 1];
    if (!next || next.code < 1000 || next.code === 1001 || next.code === 1002) continue;
    i++;
    const dimvar = parseInt(p.value, 10);
    if (!Number.isFinite(dimvar)) continue;
    if (dimvar === 40) {
      const sc = parseFloat(next.value);
      if (Number.isFinite(sc) && sc > 0 && out.dimScale === undefined) out.dimScale = sc;
      continue;
    }
    if (dimvar === 71 || dimvar === 72) {
      const flag = parseInt(next.value, 10);
      if (flag === 0 || flag === 1) {
        if (dimvar === 71) dimTol = flag;
        else dimLim = flag;
        continue;
      }
    }
    if ((dimvar === 3 || dimvar === 4) && next.code === 1000) {
      const decoded = decodeAutoCadText(next.value);
      const baseNorm = decoded.trim() === '.' ? '' : decoded;
      const norm = dimvar === 4 ? normalizeLegacyAltPostOverride(baseNorm) : baseNorm;
      (out.styleOverrides ??= {})[dimvar === 3 ? 'dimPost' : 'altPost'] = norm;
      continue;
    }
    const sep = dimvar === 278 ? dimDecimalSeparatorFromFile(next.value) : undefined;
    if (sep) {
      (out.styleOverrides ??= {}).decimalSeparator = sep; // DIMDSEP
      continue;
    }
    const field = DSTYLE_OVERRIDE_FIELDS[dimvar];
    const value = field ? dstyleOverrideValue(field, next.value) : undefined;
    if (field && value !== undefined) {
      ((out.styleOverrides ??= {}) as Record<string, unknown>)[field] = value;
    } else if (next.code !== 1005) {
      (out.dstyleUnmapped ??= []).push([dimvar, next.code, next.value]);
    }
  }
  if (dimLim === 1) {
    (out.styleOverrides ??= {}).toleranceMode = 'limits';
  } else if (dimTol === 1) {
    const up = out.styleOverrides?.toleranceUpper;
    const lo = out.styleOverrides?.toleranceLower;
    (out.styleOverrides ??= {}).toleranceMode =
      up !== undefined && lo !== undefined && Math.abs(up - lo) >= 1e-9 ? 'deviation' : 'symmetrical';
  } else if (dimTol === 0 || dimLim === 0) {
    (out.styleOverrides ??= {}).toleranceMode = 'none';
  }
  return out;
}

function pushUniqueLoopPts(out: Point2D[], pts: readonly Point2D[]): void {
  for (const pt of pts) {
    if (out.length === 0 || dist(out[out.length - 1], pt) > 1e-6) {
      out.push({ x: pt.x, y: pt.y });
    }
  }
}

/**
 * Hatch boundary loops as sampled points. `exactOut` receives, per loop, its exact area from the bulges and the arc
 * and ellipse edges (area-polylinjebuer-01): exact = area of the samples + Σ (exact segment − sampled segment).
 */
function parseDxfHatchLoops(pairs: DxfPair[], exactOut?: (ExactLoopArea | null)[]): Point2D[][] {
  const loops: Point2D[][] = [];
  // Find boundary loop slices: each starts at code 92 and ends at the next 92, 75, 76, or 98.
  const slices: Array<{ flags: number; body: DxfPair[] }> = [];
  let i = 0;
  while (i < pairs.length) {
    if (pairs[i].code === 92) {
      const flags = parseInt(pairs[i].value, 10) || 0;
      i++;
      const start = i;
      while (i < pairs.length && pairs[i].code !== 92 && pairs[i].code !== 75 && pairs[i].code !== 76 && pairs[i].code !== 98) {
        i++;
      }
      slices.push({ flags, body: pairs.slice(start, i) });
    } else if (slices.length > 0 && (pairs[i].code === 75 || pairs[i].code === 76 || pairs[i].code === 98)) {
      break;
    } else {
      i++;
    }
  }

  for (const { flags, body } of slices) {
    const isPolylineLoop = (flags & 2) !== 0;
    const pts: Point2D[] = [];
    const exact = exactLoopBuilder();

    if (isPolylineLoop) {
      const verts: PolylineVertex[] = [];
      let cur: PolylineVertex | null = null;
      let isClosed = true;
      for (const p of body) {
        if (p.code === 97) break; // source boundary object handles start here
        if (p.code === 73) {
          isClosed = parseInt(p.value, 10) !== 0;
        } else if (p.code === 10) {
          if (cur) verts.push(cur);
          cur = { x: parseFloat(p.value) || 0, y: 0 };
        } else if (p.code === 20 && cur) {
          cur.y = parseFloat(p.value) || 0;
        } else if (p.code === 42 && cur) {
          const b = parseFloat(p.value);
          if (Number.isFinite(b) && Math.abs(b) > 1e-7) cur.bulge = b;
        }
      }
      if (cur) verts.push(cur);
      const n = verts.length;
      const segCount = isClosed ? n : n - 1;
      for (let k = 0; k < segCount; k++) {
        const v1 = verts[k];
        const v2 = verts[(k + 1) % n];
        if (v1.bulge && Math.abs(v1.bulge) > 1e-6) {
          const arc = bulgeToArc(v1, v2, v1.bulge);
          if (arc) {
            const ap = sampleArc(arc, undefined, 64);
            pushUniqueLoopPts(pts, ap);
            exact.bulge(v1, v2, v1.bulge, ap);
            continue;
          }
        }
        pushUniqueLoopPts(pts, [v1, v2]);
      }
    } else {
      // Edge boundary loop: split into individual edges starting at each code 72
      const edges: Array<{ kind: number; pairs: DxfPair[] }> = [];
      let ei = 0;
      while (ei < body.length) {
        if (body[ei].code === 72) {
          const kind = parseInt(body[ei].value, 10) || 0;
          ei++;
          const eStart = ei;
          while (ei < body.length && body[ei].code !== 72) {
            // Stop before loop-level 97/330 source object references (only when NOT a spline edge whose 97 is numFitPts)
            if (kind !== 4 && body[ei].code === 97) break;
            if (body[ei].code === 330) break;
            ei++;
          }
          edges.push({ kind, pairs: body.slice(eStart, ei) });
          if (ei < body.length && body[ei].code !== 72) break;
        } else {
          ei++;
        }
      }

      for (const edge of edges) {
        const eNum = (code: number, fallback = 0): number => {
          const f = edge.pairs.find((p) => p.code === code);
          if (!f) return fallback;
          const v = parseFloat(f.value);
          return Number.isFinite(v) ? v : fallback;
        };

        if (edge.kind === 1) {
          // Line edge: (10,20) -> (11,21)
          pushUniqueLoopPts(pts, [
            { x: eNum(10), y: eNum(20) },
            { x: eNum(11), y: eNum(21) },
          ]);
        } else if (edge.kind === 2) {
          // Circular arc edge: center (10,20), radius (40), startDeg (50), endDeg (51), isCCW (73)
          const center = { x: eNum(10), y: eNum(20) };
          const radius = eNum(40, 0);
          if (radius <= 1e-9) continue;
          const startDeg = eNum(50, 0);
          const endDeg = eNum(51, 360);
          const isCCW = Math.round(eNum(73, 1)) !== 0;
          if (Math.abs(endDeg - startDeg) >= 359.99) {
            const circ: Point2D[] = [];
            for (let s = 0; s < 96; s++) {
              const a = (s / 96) * Math.PI * 2;
              circ.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
            }
            pushUniqueLoopPts(pts, circ);
            exact.circle(center, radius, circ);
          } else if (isCCW) {
            const ap = sampleArc(
              {
                center,
                radius,
                startAngle: normalizeAngle(startDeg * DEG2RAD),
                endAngle: normalizeAngle(endDeg * DEG2RAD),
                clockwise: false,
              },
              undefined,
              32,
            );
            pushUniqueLoopPts(pts, ap);
            exact.arc(center, radius, ap);
          } else {
            // CW arc edge: handle both AutoCAD mirrored CW angles (360 - deg) and standard math CW angles
            const acadStart = normalizeAngle((360 - startDeg) * DEG2RAD);
            const acadEnd = normalizeAngle((360 - endDeg) * DEG2RAD);
            const stdStart = normalizeAngle(startDeg * DEG2RAD);
            const stdEnd = normalizeAngle(endDeg * DEG2RAD);
            let chosenStart = acadStart;
            let chosenEnd = acadEnd;
            if (pts.length > 0) {
              const prev = pts[pts.length - 1];
              const pAcad = { x: center.x + radius * Math.cos(acadStart), y: center.y + radius * Math.sin(acadStart) };
              const pStd = { x: center.x + radius * Math.cos(stdStart), y: center.y + radius * Math.sin(stdStart) };
              if (dist(prev, pStd) < dist(prev, pAcad)) {
                chosenStart = stdStart;
                chosenEnd = stdEnd;
              }
            }
            const ap = sampleArc(
              {
                center,
                radius,
                startAngle: chosenStart,
                endAngle: chosenEnd,
                clockwise: true,
              },
              undefined,
              32,
            );
            pushUniqueLoopPts(pts, ap);
            exact.arc(center, radius, ap);
          }
        } else if (edge.kind === 3) {
          // Elliptic arc edge: center (10,20), majorAxisEnd (11,21), ratio (40), startDeg (50), endDeg (51), isCCW (73)
          const center = { x: eNum(10), y: eNum(20) };
          const mx = eNum(11, 1);
          const my = eNum(21, 0);
          const rx = Math.hypot(mx, my);
          if (rx <= 1e-9) continue;
          const ry = rx * Math.max(1e-4, eNum(40, 0.5));
          const rotation = Math.atan2(my, mx);
          const startDeg = eNum(50, 0);
          const endDeg = eNum(51, 360);
          const isCCW = Math.round(eNum(73, 1)) !== 0;
          if (Math.abs(endDeg - startDeg) >= 359.99) {
            const full = sampleEllipse({ center, rx, ry, rotation }, 64);
            pushUniqueLoopPts(pts, full);
            exact.ellipse(center, rx, ry, rotation, full);
          } else {
            const sRad = normalizeAngle((isCCW ? startDeg : 360 - startDeg) * DEG2RAD);
            const eRad = normalizeAngle((isCCW ? endDeg : 360 - endDeg) * DEG2RAD);
            const sampled = isCCW
              ? sampleEllipticalArc({ center, rx, ry, rotation, startAngle: sRad, endAngle: eRad }, 48)
              : sampleEllipticalArc({ center, rx, ry, rotation, startAngle: eRad, endAngle: sRad }, 48).reverse();
            pushUniqueLoopPts(pts, sampled);
            exact.ellipse(center, rx, ry, rotation, sampled);
          }
        } else if (edge.kind === 4) {
          // Spline edge: degree (94), rational (73), periodic (74), knots (40), control points (10,20) + weights (42), fit points (11,21)
          const degree = Math.max(1, Math.round(eNum(94, 3)));
          const periodic = Math.round(eNum(74, 0)) !== 0;
          const knots: number[] = [];
          const ctrlPts: Point2D[] = [];
          const weights: number[] = [];
          const fitPts: Point2D[] = [];
          let curCtrl: { x: number; y: number; w: number } | null = null;
          let curFit: Point2D | null = null;
          for (const p of edge.pairs) {
            if (p.code === 40) {
              const kv = parseFloat(p.value);
              if (Number.isFinite(kv)) knots.push(kv);
            } else if (p.code === 10) {
              if (curCtrl) {
                ctrlPts.push({ x: curCtrl.x, y: curCtrl.y });
                weights.push(curCtrl.w);
              }
              curCtrl = { x: parseFloat(p.value) || 0, y: 0, w: 1 };
            } else if (p.code === 20 && curCtrl) {
              curCtrl.y = parseFloat(p.value) || 0;
            } else if (p.code === 42 && curCtrl) {
              const wv = parseFloat(p.value);
              if (Number.isFinite(wv) && wv > 1e-12) curCtrl.w = wv;
            } else if (p.code === 11) {
              if (curFit) fitPts.push(curFit);
              curFit = { x: parseFloat(p.value) || 0, y: 0 };
            } else if (p.code === 21 && curFit) {
              curFit.y = parseFloat(p.value) || 0;
            }
          }
          if (curCtrl) {
            ctrlPts.push({ x: curCtrl.x, y: curCtrl.y });
            weights.push(curCtrl.w);
          }
          if (curFit) fitPts.push(curFit);
          if (ctrlPts.length >= 2) {
            pushUniqueLoopPts(pts, sampleNurbsCurve(ctrlPts, degree, knots, weights, periodic, 48));
          } else if (fitPts.length >= 2) {
            pushUniqueLoopPts(pts, sampleSpline(fitPts, periodic, 16));
          }
        }
      }
    }

    if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= 1e-6) {
      pts.pop();
    }
    if (pts.length >= 3) {
      loops.push(pts);
      exactOut?.push(exact.tag(pts));
    }
  }
  return loops;
}

interface RawEntityBlock {
  type: string;
  pairs: DxfPair[];
}

interface ParseEntityCtx {
  dimStyles?: Map<string, DimStyle>;
  defaultDimStyle?: Partial<DimStyle>;
  styleHandles?: Map<string, string>;
  budget?: DxfExpansionBudget;
  /** What reading replaced (linetypes, hatch patterns, solid fills), for the note on opening. */
  replaced?: OpenReplacements;
  /** ACAD_TABLE entities without an explicit group 140 text height, resolved from TABLESTYLE (342) or `*T` block (2) after OBJECTS. */
  patterns?: CadDocument['customHatchPatterns'];
  hatchLinks?: Map<string, string[][]>;
  tableStyleRefs?: Map<TableEntity, { styleHandle?: string; blockName?: string }>;
}

function parseDxfXdataDstyle(pairs: DxfPair[]): { dimTxt?: number; dimScale?: number } {
  let inAcad = false;
  let inDstyle = false;
  let pendingCode: number | null = null;
  let dimTxt: number | undefined;
  let dimScale: number | undefined;
  for (const p of pairs) {
    if (p.code === 1001) {
      inAcad = p.value.trim().toUpperCase() === 'ACAD';
      inDstyle = false;
      pendingCode = null;
    } else if (inAcad && p.code === 1000 && p.value.trim().toUpperCase() === 'DSTYLE') {
      inDstyle = true;
    } else if (inDstyle && p.code === 1002 && p.value.trim() === '}') {
      inDstyle = false;
      pendingCode = null;
    } else if (inDstyle && p.code === 1070) {
      pendingCode = parseInt(p.value, 10);
    } else if (inDstyle && p.code === 1040 && pendingCode !== null) {
      const v = parseFloat(p.value);
      if (Number.isFinite(v) && v > 0) {
        if (pendingCode === 140) dimTxt = v;
        else if (pendingCode === 40) dimScale = v;
      }
      pendingCode = null;
    }
  }
  return { dimTxt, dimScale };
}

/** Desk2D XDATA tag (`1001 DESK2D` → first `1000` string), e.g. REGION / REGION_EDGE. */
function desk2dXdata(pairs: readonly DxfPair[]): { tag: string; reals: number[]; strings: string[] } | null {
  const i = pairs.findIndex((p) => p.code === 1001 && p.value.trim().toUpperCase() === 'DESK2D');
  if (i < 0) return null;
  let tag = '';
  const reals: number[] = [];
  const strings: string[] = [];
  for (let k = i + 1; k < pairs.length && pairs[k].code !== 1001; k++) {
    if (pairs[k].code === 1000 && !tag) tag = pairs[k].value.trim().toUpperCase();
    else if (pairs[k].code === 1000) strings.push(pairs[k].value.trim());
    else if (pairs[k].code === 1040) {
      const v = parseFloat(pairs[k].value);
      if (Number.isFinite(v)) reals.push(v);
    }
  }
  return { tag, reals, strings };
}

/** INSERTs of XREFs saved by Desk2D (dxf-xref-tab-01), turned back into XREFs by `restoreXrefsFromBlocks`. */
const dxfXrefMeta = new WeakMap<InsertEntity, XrefFileMeta>();

/** The XREF data (`{"v":1,"xref":…}`) in an INSERT's DESK2D XDATA, as the DWG reader reads it. */
function desk2dXrefXdata(pairs: readonly DxfPair[]): XrefFileMeta | undefined {
  const i = pairs.findIndex((p) => p.code === 1001 && p.value.trim().toUpperCase() === 'DESK2D');
  if (i < 0) return undefined;
  const strings: string[] = [];
  for (let k = i + 1; k < pairs.length && pairs[k].code !== 1001; k++) if (pairs[k].code === 1000) strings.push(pairs[k].value);
  return strings[0]?.startsWith('{') ? parseXrefFileMeta(strings.join('')) : undefined;
}

/** Wire and pipe connections (FR-044) found on model-space objects, restored once the whole file is read. */
const dxfWireMeta = new WeakMap<CadEntity, WireNetXdata>();
const dxfWireLabelMeta = new WeakMap<CadEntity, string>();

function noteWireXdata(ent: CadEntity, pairs: readonly DxfPair[]): void {
  const x = desk2dXdata(pairs);
  if (x?.tag === WIRE_NET_XDATA_TAG && ent.type === 'polyline') {
    const meta = parseWireNetXdata(x.strings);
    if (meta) dxfWireMeta.set(ent, meta);
  } else if (x?.tag === WIRE_LABEL_XDATA_TAG && ent.type === 'text' && x.strings[0]) {
    dxfWireLabelMeta.set(ent, x.strings[0]);
  }
}

/** Array data (dwg-moenster-advarsel-01) on model-space objects, restored once the whole file is read. */
const dxfArrayTags = new WeakMap<CadEntity, ArrayFileTag>();

function noteModelXdata(ent: CadEntity, pairs: readonly DxfPair[]): void {
  const x = desk2dXdata(pairs);
  if (x) {
    noteRailData(ent, [x.tag, ...x.strings]);
    noteProductionData(ent, [x.tag, ...x.strings]);
  }
  if (x?.tag !== 'ARRAY' && x?.tag !== 'ARRAY_PATH') return;
  const tag = parseArrayXdata([x.tag, ...x.strings]);
  if (tag) dxfArrayTags.set(ent, tag);
}

/** The strings of the Desk2D block data on a BLOCK_RECORD (written by Desk2D, or by another program from a Desk2D DWG). */
function blockDataStrings(pairs: readonly DxfPair[]): string[] | undefined {
  const i = pairs.findIndex((p) => p.code === 1001 && p.value.trim().toUpperCase() === 'DESK2D');
  if (i < 0) return undefined;
  const strings: string[] = [];
  for (let k = i + 1; k < pairs.length && pairs[k].code !== 1001; k++) if (pairs[k].code === 1000) strings.push(pairs[k].value);
  return strings;
}

/** Restores the connections of a Desk2D DXF: pins onto their blocks, then the wires that still end on them. */
function restoreDxfWireNets(doc: CadDocument, pinsByBlock: ReadonlyMap<string, NonNullable<BlockDefinition['connectionPins']>>): void {
  if (pinsByBlock.size) {
    for (const block of Object.values(doc.blocks)) {
      const pins = pinsByBlock.get(block.name.toUpperCase());
      if (pins && !block.connectionPins?.length) block.connectionPins = pins;
    }
  }
  const wires = new Map<CadEntity, WireNetXdata>();
  const labels = new Map<CadEntity, string>();
  for (const e of doc.entities) {
    const meta = dxfWireMeta.get(e);
    if (meta) wires.set(e, meta);
    const label = dxfWireLabelMeta.get(e);
    if (label) labels.set(e, label);
  }
  restoreWireNets(doc, wires, labels);
}

const DXF_GRADIENT_STYLES: Record<string, 'linear' | 'radial' | 'cylindrical'> = {
  LINEAR: 'linear',
  SPHERICAL: 'radial',
  HEMISPHERICAL: 'radial',
  CURVED: 'radial',
  CYLINDER: 'cylindrical',
  INVCYLINDER: 'cylindrical',
  INVSPHERICAL: 'radial',
  INVHEMISPHERICAL: 'radial',
  INVCURVED: 'radial',
};

/** An object's group 370: mm, or ByBlock (-2) and Default (-3) kept; -1 and anything else is ByLayer (stregtykkelse-byblock-01). */
function dxfEntityLineweight(raw: string | undefined): number {
  const lw = raw === undefined ? NaN : parseInt(raw, 10);
  if (lw >= 0) return lw / 100;
  return lw === -2 || lw === -3 ? lw : -1;
}

function parseEntityRecord(rec: RawEntityBlock, skipPaperSpace = false, ctx?: ParseEntityCtx): CadEntity | null {
  const { type, pairs } = rec;
  let dxfHandle: string | undefined;
  let layer = '0';
  let aci: number | undefined;
  let trueColor: number | undefined;
  let linetypeRaw: string | undefined;
  let lineweight = -1;
  let ltscale = 1;
  let visible = true;
  let transparency: number | undefined;
  let nativeAlpha = 255;
  let importedZ = 0;

  for (const p of pairs) {
    if (p.code === 67 && skipPaperSpace && parseInt(p.value, 10) === 1) return null;
    // Desk2D is strictly 2D: remember the largest Z/elevation the import drops so PREEXPORTAUDIT can report it.
    // MTEXT: only the insertion point Z (30); 31 is the Z of its direction vector, not a height.
    if ((p.code >= 30 && p.code <= 38) && (type !== 'MTEXT' || p.code === 30)) {
      const z = Math.abs(parseFloat(p.value));
      if (Number.isFinite(z) && z > importedZ) importedZ = z;
    }
    if (p.code === 5 && !dxfHandle) {
      const h = p.value.trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
      if (/^[0-9A-F]{1,16}$/.test(h) && h !== '0' && h !== 'FFFFFFFFFFFFFFFF') dxfHandle = h;
    } else if (p.code === 8) layer = decodeDxfSymbolName(p.value) || '0';
    else if (p.code === 62) aci = parseInt(p.value, 10);
    else if (p.code === 420) trueColor = parseInt(p.value, 10);
    else if (p.code === 6) linetypeRaw = p.value;
    else if (p.code === 60) visible = parseInt(p.value, 10) !== 1;
    else if (p.code === 370) {
      lineweight = dxfEntityLineweight(p.value);
    } else if (p.code === 48) {
      const sc = parseFloat(p.value);
      if (sc > 0) ltscale = sc;
    } else if (p.code === 440) {
      const rawT = parseInt(p.value, 10);
      if (Number.isFinite(rawT) && (rawT & 0x02000000) !== 0) {
        const alpha = rawT & 0xff;
        nativeAlpha = alpha;
        const frac = Number(Math.max(0, Math.min(0.95, 1 - alpha / 255)).toFixed(3));
        if (frac > 0) transparency = frac;
      }
    }
  }

  const absAci = aci !== undefined ? Math.abs(aci) : undefined;
  const base = {
    id: createId(),
    ...(dxfHandle ? { dxfHandle } : {}),
    ...(importedZ > 1e-9 ? { importedZ } : {}),
    layer,
    color: parseColor(aci, trueColor),
    ...(trueColor !== undefined
      ? { colorTrueColor: true }
      : absAci !== undefined && absAci >= 1 && absAci <= 255
        ? { colorAci: absAci }
        : {}),
    linetype: parseLinetype(linetypeRaw, ctx?.replaced),
    ...linetypeNameOf(linetypeRaw, mapDxfLinetype(linetypeRaw)),
    lineweight,
    ltscale,
    visible,
    ...(transparency !== undefined ? { transparency } : {}),
  };

  const num = (code: number, fallback = 0): number => {
    const f = pairs.find((p) => p.code === code);
    if (!f) return fallback;
    const v = parseFloat(f.value);
    return Number.isFinite(v) ? v : fallback;
  };
  const str = (code: number, fallback = ''): string => {
    const f = pairs.find((p) => p.code === code);
    return f ? f.value : fallback;
  };
  const hasCode = (code: number): boolean => pairs.some((p) => p.code === code);
  // AutoCAD Arbitrary Axis Algorithm: extrusion (0, 0, -1) maps OCS (x, y) -> WCS (-x, y)!
  const flipOcsX = num(230, 1) < -0.5;
  const ocsX = (x: number): number => (flipOcsX ? -x : x);

  switch (type) {
    case 'LINE':
      return {
        ...base,
        type: 'line',
        p1: { x: num(10), y: num(20) },
        p2: { x: num(11), y: num(21) },
      };

    case 'LWPOLYLINE': {
      const tag = desk2dXdata(pairs)?.tag;
      const flags = Math.round(num(70, 0));
      const closed = (flags & 1) === 1;
      const constWidth = num(43, 0);
      const vertices: PolylineVertex[] = [];
      let cur: PolylineVertex | null = null;
      for (const p of pairs) {
        if (p.code === 10) {
          if (cur) vertices.push(cur);
          cur = { x: ocsX(parseFloat(p.value) || 0), y: 0 };
        } else if (p.code === 20 && cur) {
          cur.y = parseFloat(p.value) || 0;
        } else if (p.code === 42 && cur) {
          const b = parseFloat(p.value);
          if (Number.isFinite(b) && Math.abs(b) > 1e-7) cur.bulge = flipOcsX ? -b : b;
        } else if ((p.code === 40 || p.code === 41) && cur) {
          const w = Math.max(0, parseFloat(p.value) || 0);
          if (p.code === 40) cur.startWidth = w;
          else cur.endWidth = w;
        }
      }
      if (cur) vertices.push(cur);
      if (vertices.length < 2) return null;
      // Start and end width per segment (40/41) win over the constant width (43), as in the file format.
      const widths = normalizePolylineWidths(vertices, closed, constWidth > 0 ? constWidth : undefined);
      return { ...base, type: 'polyline', vertices: widths.vertices, closed, width: widths.width, ...(tag === 'ENGRAVING_STROKE' ? { engravingStroke: true as const } : {}) };
    }

    case 'CIRCLE': {
      const radius = num(40, 1);
      if (radius <= 0) return null;
      return {
        ...base,
        type: 'circle',
        center: { x: ocsX(num(10)), y: num(20) },
        radius,
      };
    }

    case 'ARC': {
      const radius = num(40, 1);
      if (radius <= 0) return null;
      const rawStart = num(50, 0) * DEG2RAD;
      const rawEnd = num(51, 90) * DEG2RAD;
      return {
        ...base,
        type: 'arc',
        center: { x: ocsX(num(10)), y: num(20) },
        radius,
        startAngle: flipOcsX ? normalizeAngle(Math.PI - rawEnd) : rawStart,
        endAngle: flipOcsX ? normalizeAngle(Math.PI - rawStart) : rawEnd,
        clockwise: false,
      };
    }

    case 'ELLIPSE': {
      const cx = num(10), cy = num(20);
      const mx = num(11, 10), my = num(21, 0);
      // Never widen a narrow ellipse (a 1000 × 1 mm slot must stay 1 mm): only guard against 0.
      const ratio = Math.max(1e-6, num(40, 0.5));
      const rx = Math.hypot(mx, my);
      if (rx <= 1e-6) return null;
      const ry = rx * ratio;
      const rotation = Math.atan2(my, mx);
      const startParam = num(41, 0);
      const endParam = num(42, Math.PI * 2);
      // Only a true full turn is a full ellipse: a near-full one keeps its (physical) gap.
      // (1e-6 rad = the curve sampler's threshold; 7-digit exporters write 6.283185.)
      // Counter-clockwise: a wrapped (2π − 5e-7) → 1e-7 sliver is a tiny arc, not a full ellipse.
      const isFull = isFullEllipseSweep(startParam, endParam);
      return {
        ...base,
        type: 'ellipse',
        center: { x: cx, y: cy },
        rx,
        ry,
        rotation,
        ...(isFull
          ? {}
          : flipOcsX
            ? { startAngle: normalizeAngle(-endParam), endAngle: normalizeAngle(-startParam) }
            : { startAngle: startParam, endAngle: endParam }),
      };
    }

    case 'SPLINE': {
      const flags = Math.round(num(70, 0));
      const closed = (flags & 1) === 1;
      const degree = Math.max(1, Math.round(num(71, 3)));
      // Always prefer exact NURBS control points (10,20) + knots (40) + weights (41) when present;
      // fall back to fit points (11,21) only when control points are absent!
      const fitPts: Point2D[] = [];
      const ctrlPts: Point2D[] = [];
      const knots: number[] = [];
      const weights: number[] = [];
      let curFit: Point2D | null = null;
      let curCtrl: Point2D | null = null;
      // Start (12, 22) and end (13, 23) tangents of a fit-point spline, when the file gives them.
      const tan = { sx: NaN, sy: NaN, ex: NaN, ey: NaN };
      for (const p of pairs) {
        if (p.code === 12) tan.sx = parseFloat(p.value);
        else if (p.code === 22) tan.sy = parseFloat(p.value);
        else if (p.code === 13) tan.ex = parseFloat(p.value);
        else if (p.code === 23) tan.ey = parseFloat(p.value);
        if (p.code === 40) {
          const kv = parseFloat(p.value);
          if (Number.isFinite(kv)) knots.push(kv);
        } else if (p.code === 41) {
          const wv = parseFloat(p.value);
          if (Number.isFinite(wv) && wv > 1e-12) weights.push(wv);
        } else if (p.code === 11) {
          if (curFit) fitPts.push(curFit);
          curFit = { x: parseFloat(p.value) || 0, y: 0 };
        } else if (p.code === 21 && curFit) {
          curFit.y = parseFloat(p.value) || 0;
        } else if (p.code === 10) {
          if (curCtrl) ctrlPts.push(curCtrl);
          curCtrl = { x: parseFloat(p.value) || 0, y: 0 };
        } else if (p.code === 20 && curCtrl) {
          curCtrl.y = parseFloat(p.value) || 0;
        }
      }
      if (curFit) fitPts.push(curFit);
      if (curCtrl) ctrlPts.push(curCtrl);
      if (ctrlPts.length >= 2) {
        const validKnots = knots.length >= ctrlPts.length + degree + 1 ? knots : undefined;
        const validWeights =
          weights.length === ctrlPts.length && weights.some((w) => Math.abs(w - 1) > 1e-9)
            ? weights
            : undefined;
        const unwrapped = unwrapPeriodicSpline(ctrlPts, degree, closed, validKnots, validWeights);
        return {
          ...base,
          type: 'spline',
          points: unwrapped.points,
          closed,
          mode: 'cv',
          degree,
          ...(unwrapped.knots ? { knots: unwrapped.knots } : {}),
          ...(unwrapped.weights ? { weights: unwrapped.weights } : {}),
        };
      }
      if (fitPts.length >= 2) {
        if (!closed && fitLoopCloses(fitPts, tan)) {
          // The last fit point repeats the first and the ends run on smoothly (or no end tangents are given):
          // a closed loop. Kept open, it would show a corner where the ends meet.
          return { ...base, type: 'spline', points: fitPts.slice(0, -1), closed: true, mode: 'fit', degree };
        }
        return { ...base, type: 'spline', points: fitPts, closed, mode: 'fit', degree };
      }
      return null;
    }

    case 'POINT': {
      const angPair = pairs.find((p) => p.code === 50);
      const angVal = angPair ? parseFloat(angPair.value) : NaN;
      return {
        ...base,
        type: 'point',
        position: { x: num(10), y: num(20) },
        ...(Number.isFinite(angVal) ? { angle: angVal * DEG2RAD } : {}),
      };
    }

    case 'XLINE': {
      const dx = num(11, 1), dy = num(21, 0);
      return {
        ...base,
        type: 'xline',
        origin: { x: num(10), y: num(20) },
        dir: unitDir({ x: 0, y: 0 }, { x: dx, y: dy }),
      };
    }

    case 'RAY': {
      const dx = num(11, 1), dy = num(21, 0);
      return {
        ...base,
        type: 'ray',
        origin: { x: num(10), y: num(20) },
        dir: unitDir({ x: 0, y: 0 }, { x: dx, y: dy }),
      };
    }

    case 'TEXT': {
      const hAlign = Math.round(num(72, 0));
      const vAlign = Math.round(num(73, 0));
      const isAlignedOrFit = hAlign === 3 || hAlign === 5;
      const align =
        hAlign === 1 || hAlign === 4 ? 'center' : hAlign === 2 ? 'right' : 'left';
      const hasAlignPt = !isAlignedOrFit && (hAlign !== 0 || vAlign !== 0) && hasCode(11);
      const p10 = { x: ocsX(num(10)), y: num(20) };
      const p11 = { x: ocsX(num(11)), y: num(21) };
      let height = Math.max(1e-4, num(40, 10));
      const baseWf = num(41, 1);
      let widthFactor = baseWf > 0 ? baseWf : 1;
      const styleName = decodeDxfSymbolName(str(7, '').trim()) || undefined;
      const obliqueDeg = num(51, 0);
      const rawRot = num(50, 0) * DEG2RAD;
      let rotation = flipOcsX ? normalizeAngle(-rawRot) : rawRot;
      const decodedText = decodeAutoCadText(str(1, ''));
      if (isAlignedOrFit && hasCode(11)) {
        const span = dist(p10, p11);
        if (span > 1e-6) {
          rotation = angleBetweenPoints(p10, p11);
          const natW = Math.max(height * TEXT_CHAR_WIDTH, estimateTextWidth(decodedText, height)) * widthFactor;
          if (natW > 1e-6) {
            if (hAlign === 3) {
              height = Math.max(1e-4, height * (span / natW));
            } else {
              widthFactor = Math.max(1e-9, widthFactor * (span / natW));
            }
          }
        }
      }
      const anchor = hasAlignPt ? p11 : p10;
      const vShift = hAlign === 4 || vAlign === 2 ? -0.5 * height : vAlign === 3 ? -height : 0;
      const position: Point2D =
        vShift !== 0
          ? {
              x: anchor.x - Math.sin(rotation) * vShift,
              y: anchor.y + Math.cos(rotation) * vShift,
            }
          : anchor;
      return {
        ...base,
        type: 'text',
        position,
        text: decodedText,
        height,
        rotation,
        align,
        ...(styleName ? { styleName } : {}),
        ...(hasCode(41) || isAlignedOrFit || styleName || Math.abs(widthFactor - 1) > 1e-9
          ? { widthFactor }
          : {}),
        ...(hasCode(51) || styleName || Math.abs(obliqueDeg) > 1e-4 ? { obliqueDeg } : {}),
      };
    }

    case 'MTEXT': {
      // MTEXT may split long text across multiple code 3 + final code 1
      let content = '';
      for (const p of pairs) {
        if (p.code === 3 || p.code === 1) content += p.value;
      }
      const cleaned = cleanAutoCadMText(content);
      const styleName = decodeDxfSymbolName(str(7, '').trim()) || undefined;
      const mHeight = Math.max(1e-4, num(40, 10));
      const rawWidth = num(41, 0);
      const boxWidth = rawWidth > 0 ? rawWidth : Math.max(mHeight * 12, 1e-3);
      // Group 44 is the AutoCAD line spacing factor (missing = 1.0 = single spacing).
      const lineSpacing = dxfFactorToLineSpacing(num(44, 1));
      // DXF MTEXT rotation can be encoded either as code 50 (degrees) or x-axis direction vector (11, 21)!
      let rotation = num(50, 0) * DEG2RAD;
      if (hasCode(11) && (!hasCode(50) || Math.abs(rotation) < 1e-6)) {
        const dx = num(11, 0);
        const dy = num(21, 0);
        if (Math.hypot(dx, dy) > 1e-6) {
          rotation = Math.atan2(dy, dx);
        }
      }
      const rawPos = { x: num(10), y: num(20) };
      const attPt = Math.round(num(71, 1));
      const pos = adjustMTextAnchorToTopLeft(rawPos, attPt, cleaned, mHeight, rawWidth, lineSpacing, rotation);
      return {
        ...base,
        type: 'mtext',
        position: pos,
        text: cleaned,
        height: mHeight,
        width: boxWidth,
        rotation,
        lineSpacing,
        ...(styleName ? { styleName } : {}),
      };
    }

    case 'INSERT':
    case 'ACIDBLOCKREFERENCE': {
      const blockName = decodeDxfSymbolName(str(2, ''));
      if (!blockName || RESERVED_OBJECT_KEYS.has(blockName)) return null;
      const sx = num(41, 1) || 1;
      const sy = num(42, 1) || 1;
      const rawRot = num(50, 0) * DEG2RAD;
      const ins: InsertEntity = {
        ...base,
        type: 'insert',
        blockName,
        position: { x: ocsX(num(10)), y: num(20) },
        scaleX: flipOcsX ? -sx : sx,
        scaleY: sy,
        rotation: flipOcsX ? normalizeAngle(-rawRot) : rawRot,
      };
      // An XREF saved by Desk2D (dxf-xref-tab-01): turned back into an XREF once the whole file is read.
      const xrefMeta = desk2dXrefXdata(pairs);
      if (xrefMeta) dxfXrefMeta.set(ins, xrefMeta);
      return ins;
    }

    case 'LEADER': {
      const pts: Point2D[] = [];
      let cur: Point2D | null = null;
      for (const p of pairs) {
        if (p.code === 10) {
          if (cur) pts.push(cur);
          cur = { x: parseFloat(p.value) || 0, y: 0 };
        } else if (p.code === 20 && cur) {
          cur.y = parseFloat(p.value) || 0;
        }
      }
      if (cur) pts.push(cur);
      if (pts.length < 2) return null;
      const th = num(40, 0);
      const leaderStyle = decodeDxfSymbolName(str(7, '').trim()) || undefined;
      return {
        ...base,
        type: 'leader',
        points: pts,
        text: '',
        textHeight: th > 1e-4 ? th : 10,
        ...(leaderStyle ? { styleName: leaderStyle } : {}),
      };
    }

    case 'SOLID':
    case 'TRACE':
    case '3DFACE': {
      const fx = type === '3DFACE' ? (v: number) => v : ocsX;
      noteSolidFill(ctx?.replaced, type);
      const p1 = { x: fx(num(10)), y: num(20) };
      const p2 = { x: fx(num(11)), y: num(21) };
      const p3 = { x: fx(num(12)), y: num(22) };
      const p4 = { x: fx(num(13, num(12))), y: num(23, num(22)) };
      // DXF SOLID/TRACE store corners in Z-order (1,2,4,3); 3DFACE stores corners cyclically (1,2,3,4)!
      const pts: Point2D[] =
        dist(p3, p4) <= 1e-7
          ? [p1, p2, p3]
          : type === '3DFACE'
            ? [p1, p2, p3, p4]
            : [p1, p2, p4, p3];
      return {
        ...base,
        type: 'hatch',
        loops: [pts],
        pattern: 'SOLID',
        solidOpacity: nativeAlpha / 255,
        visible: visible && nativeAlpha !== 0,
        transparency: undefined,
        scale: 1,
        angle: 0,
      };
    }

    case 'MLINE': {
      const pts: Point2D[] = [];
      let cur: Point2D | null = null;
      for (const p of pairs) {
        if (p.code === 11) {
          if (cur) pts.push(cur);
          cur = { x: parseFloat(p.value) || 0, y: 0 };
        } else if (p.code === 21 && cur) {
          cur.y = parseFloat(p.value) || 0;
        }
      }
      if (cur) pts.push(cur);
      if (pts.length < 2) return null;
      const just = Math.round(num(70, 1));
      const flags = Math.round(num(71, 0));
      return {
        ...base,
        type: 'mline',
        points: pts,
        width: Math.max(1e-4, Math.abs(num(40, 20))),
        justification: just === 0 ? 'top' : just === 2 ? 'bottom' : 'zero',
        closed: (flags & 2) === 2,
        caps: (flags & 12) === 0,
      };
    }

    case 'WIPEOUT': {
      const px = num(10), py = num(20);
      const ux = num(11, 1), uy = num(21, 0);
      const vx = num(12, 0), vy = num(22, 1);
      const imgW = num(13, 1) || 1;
      const imgH = num(23, 1) || 1;
      const clipPts: Point2D[] = [];
      let cur: Point2D | null = null;
      for (const p of pairs) {
        if (p.code === 14) {
          if (cur) clipPts.push(cur);
          cur = { x: parseFloat(p.value) || 0, y: 0 };
        } else if (p.code === 24 && cur) {
          cur.y = parseFloat(p.value) || 0;
        }
      }
      if (cur) clipPts.push(cur);
      const last = clipPts[clipPts.length - 1];
      if (clipPts.length > 3 && last.x === clipPts[0].x && last.y === clipPts[0].y) clipPts.pop();
      let rawBoundary = clipPts;
      // AutoCAD rectangular WIPEOUT (boundary type 1): 2 diagonal vertices -> expand to 4-corner rectangle!
      if (rawBoundary.length === 2) {
        const [a, b] = rawBoundary;
        rawBoundary = [
          { x: a.x, y: a.y },
          { x: b.x, y: a.y },
          { x: b.x, y: b.y },
          { x: a.x, y: b.y },
        ];
      }
      if (rawBoundary.length < 3) return null;
      const pts: Point2D[] = rawBoundary.map((bp) => ({
        x: px + (bp.x + 0.5) * imgW * ux + (0.5 - bp.y) * imgH * vx,
        y: py + (bp.x + 0.5) * imgW * uy + (0.5 - bp.y) * imgH * vy,
      }));
      return {
        ...base,
        type: 'wipeout',
        points: pts,
        showFrame: true,
      };
    }

    case 'IMAGE': {
      // billede-i-dxf-01: a raster picture that links to its picture file (IMAGEDEF in OBJECTS, resolved by
      // `resolveDxfImageFiles`). It opens as a placeholder until the picture file is given: never a cut line.
      const clip: Point2D[] = [];
      for (let k = 0; k < pairs.length; k++) {
        if (pairs[k].code === 14) clip.push({ x: parseFloat(pairs[k].value) || 0, y: 0 });
        else if (pairs[k].code === 24 && clip.length) clip[clip.length - 1].y = parseFloat(pairs[k].value) || 0;
      }
      const clipOn = num(280, 0) === 1 && (num(70, 0) & 4) === 4;
      const image = imageFromFileRecord({
        position: { x: num(10), y: num(20) },
        u: { x: num(11, 1), y: num(21, 0) },
        v: { x: num(12, 0), y: num(22, 1) },
        pixels: { w: num(13, 1), h: num(23, 1) },
        ...(clipOn ? { clip } : {}),
        file: '',
      });
      if (!image) return null;
      const fade = num(283, 0);
      return {
        ...base,
        type: 'image',
        ...image,
        opacity: Math.max(0.05, Math.min(1, 1 - fade / 100)),
        // The IMAGEDEF's handle until OBJECTS is read (see resolveDxfImageFiles).
        file: PENDING_IMAGE_DEF + normalizeObjectHandle(str(340)),
      } as CadEntity;
    }

    case 'HATCH': {
      const patRaw = str(2, 'ANSI31').toUpperCase();
      const known: readonly string[] = HATCH_PATTERNS;
      const pattern = (known.includes(patRaw) ? patRaw : num(70, 0) === 1 ? 'SOLID' : 'ANSI31') as any;
      const scale = Math.max(1e-4, num(41, 1));
      const angle = num(52, 0);

      const exactTags: (ExactLoopArea | null)[] = [];
      let loops = parseDxfHatchLoops(pairs, exactTags);
      if (loops.length === 0) return null;
      if (flipOcsX) {
        // A mirror keeps the exact-area tags valid (any affine map does).
        loops = loops.map((loop) => loop.map((pt) => ({ x: -pt.x, y: pt.y })));
      }
      const exactLoops = compactExactLoops(exactTags);
      const exact = exactLoops ? { exactLoops } : {};
      const xd = desk2dXdata(pairs);
      if (xd?.tag === 'REGION') {
        const { transparency: _t, ...regionBase } = base;
        void _t;
        let curves = decodeRegionCurvesXdata(xd.strings);
        if (flipOcsX && curves) {
          curves = mirrorRegionCurves(curves, { x: 0, y: 0 }, { x: 0, y: 1 });
        }
        return {
          ...regionBase,
          type: 'region',
          loops,
          fillOpacity: xd.reals[0] ?? 0.18,
          ...exact,
          ...(curves ? { curves } : {}),
        };
      }
      if (xd?.tag === 'GRADIENT') {
        // Desk2D's own gradient settings (exact opacity/angle; also for AC1015 files without native records).
        const { transparency: _gt, ...gBase } = base;
        void _gt;
        const style = (xd.strings[0] ?? 'linear').toLowerCase();
        return {
          ...gBase,
          type: 'gradient',
          loops,
          gradientStyle: style === 'radial' || style === 'cylindrical' ? style : 'linear',
          color1: xd.strings[1] || '#0ea5e9',
          color2: xd.strings[2] || xd.strings[1] || '#1e3a8a',
          opacity: xd.reals[0] ?? 1,
          angle: xd.reals[1] ?? 0,
          ...exact,
        };
      }
      if (num(450, 0) === 1) {
        // Two-colour gradient fill: 463 value, then 63 ACI / 421 true colour per stop.
        const stops: string[] = [];
        for (let k = 0; k < pairs.length; k++) {
          if (pairs[k].code !== 463) continue;
          let hex: string | undefined;
          for (let m = k + 1; m < pairs.length && pairs[m].code !== 463 && pairs[m].code !== 470; m++) {
            if (pairs[m].code === 421) hex = dxfTrueColorToHex(parseInt(pairs[m].value, 10));
            else if (pairs[m].code === 63 && !hex) hex = aciToHex(Math.abs(parseInt(pairs[m].value, 10) || 7));
          }
          if (hex) stops.push(hex);
        }
        const { transparency, ...gBase } = base;
        return {
          ...gBase,
          type: 'gradient',
          loops,
          color1: stops[0] ?? '#0ea5e9',
          color2: stops[1] ?? stops[0] ?? '#1e3a8a',
          gradientStyle: DXF_GRADIENT_STYLES[str(470, 'LINEAR').trim().toUpperCase()] ?? 'linear',
          angle: Number(((num(460, 0) * 180) / Math.PI).toFixed(6)),
          ...(transparency !== undefined ? { opacity: Number((1 - transparency).toFixed(3)) } : {}),
          ...exact,
        };
      }

      let custom: string | undefined;
      if (ctx?.patterns && !known.includes(patRaw) && pattern !== 'SOLID' && num(76, 0) === 2) {
        const lines: Parameters<typeof readCustomPattern>[4] = [];
        for (const { code, value } of pairs) {
          if (code === 53) lines.push({ radians: Number(value) * Math.PI / 180, x: 0, y: 0, dx: 0, dy: 0, dash: [] });
          const line = lines[lines.length - 1];
          if (!line) continue;
          if (code === 43) line.x = Number(value);
          if (code === 44) line.y = Number(value);
          if (code === 45) line.dx = Number(value);
          if (code === 46) line.dy = Number(value);
          if (code === 49) line.dash.push(Number(value));
        }
        custom = readCustomPattern(ctx.patterns, patRaw, angle, scale, lines);
      }
      if (!custom) noteHatchPattern(ctx?.replaced, patRaw, pattern);
      // SOLID paint has its own alpha on the canvas. Do not apply 440
      // twice or use the generic entity transparency cap for these fills.
      // Honor external edits to the native byte over stale application data.
      let solidOpacity = nativeAlpha / 255;
      if (pattern === 'SOLID') {
        base.transparency = undefined;
        if (!nativeAlpha) base.visible = false;
        else if (xd?.tag === 'SOLID_ALPHA') {
          const [opacity, objectTransparency] = xd.reals;
          if (opacity > 0 && opacity <= 1 && objectTransparency >= 0 && objectTransparency < 1 &&
              solidAlpha(opacity, objectTransparency) === nativeAlpha) {
            solidOpacity = opacity;
            base.transparency = objectTransparency || undefined;
          }
        }
      }
      if (dxfHandle && ctx?.hatchLinks && num(71, 0) === 1) {
        const groups: string[][] = [];
        for (let i = 0; i < pairs.length; i++) {
          if (pairs[i].code !== 97) continue;
          const refs: string[] = [];
          while (pairs[i + 1]?.code === 330) refs.push(normalizeObjectHandle(pairs[++i].value));
          if (refs.length) groups.push(refs);
        }
        if (groups.length === loops.length) ctx.hatchLinks.set(dxfHandle, groups);
      }
      return {
        ...base,
        type: 'hatch',
        loops,
        ...(custom ? { customPatternName: custom } : {}),
        ...(num(75, 0) === 1 ? { islandMode: 'outer' as const } : num(75, 0) === 2 ? { islandMode: 'ignore' as const } : {}),
        pattern,
        ...(pattern === 'SOLID' ? { solidOpacity } : {}),
        scale,
        angle,
        ...exact,
      };
    }

    case 'DIMENSION': {
      const rawFlags = Math.round(num(70, 0));
      const dimKind = rawFlags & 0x0f;
      const rawOverride = str(1, '').trim();
      const textOverride = rawOverride && rawOverride !== '<>' ? decodeAutoCadText(rawOverride) : undefined;
      const styleName = decodeDxfSymbolName(str(3, '').trim()) || undefined;
      // A Desk2D inspection frame (DESK2D INSPECT), drawn again from the dimension (maal-hjaelpebue-02 F3).
      const desk2d = desk2dXdata(pairs);
      const inspection = desk2d ? parseInspectionXdata([desk2d.tag, ...desk2d.strings.map(decodeAutoCadText)]) : undefined;
      const dimExtra = {
        ...(styleName ? { styleName } : {}),
        ...parseDxfDimensionDstyle(pairs),
        ...(inspection ? { inspection } : {}),
      };
      const hasCode = (c: number) => pairs.some((p) => p.code === c);
      // A value the user moved (flag 128): group 11 is its place (maal-tekst-udenfor-01).
      const moved = (rawFlags & 128) !== 0 && hasCode(11) ? { userTextPos: { x: num(11), y: num(21) } } : {};

      // The arc a Desk2D radius or diameter measured (DESK2D ARC_EXT), for its extension arc (maal-hjaelpebue-01).
      const arcXdata = dimKind === 3 || dimKind === 4 ? desk2dXdata(pairs) : null;
      const arcExtent = arcXdata?.tag === ARC_EXTENT_XDATA_TAG ? parseArcExtentXdata(arcXdata.strings) : undefined;
      const arcExtra = arcExtent ? { arcExtent } : {};

      if (dimKind === 3) {
        // AutoCAD DXF kind 3 (Diameter): group 10 and group 15 are opposite rim points!
        const pt10 = { x: num(10), y: num(20) };
        const pt15 = { x: num(15, pt10.x), y: num(25, pt10.y) };
        const center = midpoint(pt10, pt15);
        return {
          ...base,
          ...dimExtra,
          type: 'dimension',
          dimType: 'diameter',
          ...(num(40, 0) > 0 ? { diameterLeader: true } : {}),
          ...arcExtra,
          p1: center,
          p2: pt15,
          textPos: hasCode(11) ? { x: num(11), y: num(21) } : pt15,
          textOverride,
        };
      }
      if (dimKind === 4) {
        // AutoCAD DXF kind 4 (Radius): group 10 = center, group 15 = rim point
        return {
          ...base,
          ...dimExtra,
          type: 'dimension',
          dimType: 'radius',
          ...arcExtra,
          p1: { x: num(10), y: num(20) },
          p2: { x: num(15), y: num(25) },
          textPos: hasCode(11) ? { x: num(11), y: num(21) } : { x: num(15), y: num(25) },
          textOverride,
        };
      }
      if (dimKind === 5) {
        // AutoCAD DXF kind 5 (3-point Angular): 15 = vertex, 13 = ray1, 14 = ray2, 10 = arc point
        const vertex = { x: num(15), y: num(25) };
        const ray1 = { x: num(13), y: num(23) };
        const ray2 = { x: num(14), y: num(24) };
        const arcPt = hasCode(10) ? { x: num(10), y: num(20) } : { x: num(11), y: num(21) };
        return {
          ...base,
          ...dimExtra,
          type: 'dimension',
          dimType: 'angular',
          p1: vertex,
          p2: ray1,
          p3: ray2,
          textPos: arcPt,
          ...moved,
          textOverride,
        };
      }
      if (dimKind === 2) {
        // AutoCAD DXF kind 2 (2-line Angular): line1 = (13,23)->(14,24), line2 = (15,25)->(10,20), arcPt = (16,26)
        const a1 = { x: num(13), y: num(23) };
        const a2 = { x: num(14), y: num(24) };
        const b1 = { x: num(15), y: num(25) };
        const b2 = { x: num(10), y: num(20) };
        const arcPt = hasCode(16) ? { x: num(16), y: num(26) } : hasCode(11) ? { x: num(11), y: num(21) } : b2;
        const d1x = a2.x - a1.x;
        const d1y = a2.y - a1.y;
        const d2x = b2.x - b1.x;
        const d2y = b2.y - b1.y;
        const det = d1x * d2y - d1y * d2x;
        const vertex: Point2D =
          Math.abs(det) > 1e-9
            ? {
                x: a1.x + (((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / det) * d1x,
                y: a1.y + (((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / det) * d1y,
              }
            : b1;
        const u1 = unitDir(a1, a2);
        const u2 = unitDir(b1, b2);
        const arcAngle = normalizeAngle(angleBetweenPoints(vertex, arcPt));
        const rayLen = Math.max(10, dist(vertex, arcPt));
        let bestS1 = 1;
        let bestS2 = 1;
        for (const s1 of [1, -1]) {
          for (const s2 of [1, -1]) {
            const ang1 = normalizeAngle(Math.atan2(s1 * u1.y, s1 * u1.x));
            const ang2 = normalizeAngle(Math.atan2(s2 * u2.y, s2 * u2.x));
            let sA = ang1;
            let sweep = arcSweepCCW(ang1, ang2);
            if (sweep > Math.PI) {
              sA = ang2;
              sweep = arcSweepCCW(ang2, ang1);
            }
            const rel = normalizeAngle(arcAngle - sA);
            if (rel <= sweep + 1e-4) {
              bestS1 = s1;
              bestS2 = s2;
            }
          }
        }
        return {
          ...base,
          ...dimExtra,
          type: 'dimension',
          dimType: 'angular',
          p1: vertex,
          p2: { x: vertex.x + bestS1 * u1.x * rayLen, y: vertex.y + bestS1 * u1.y * rayLen },
          p3: { x: vertex.x + bestS2 * u2.x * rayLen, y: vertex.y + bestS2 * u2.y * rayLen },
          textPos: arcPt,
          ...moved,
          textOverride,
        };
      }
      if (dimKind === 6) {
        // AutoCAD DXF kind 6 (Ordinate): bit 64 = X-type ordinate; 10 = origin (UCS origin when made),
        // 13 = feature, 14 = leader endpoint, 51 = minus the angle of the UCS X axis (degrees).
        // Desk2D-authored ordinates carry DESK2D ORD_PREFIX XDATA; received CAD files show plain values as AutoCAD does.
        const isXType = (rawFlags & 64) !== 0;
        const feat = { x: num(13), y: num(23) };
        const leaderEnd = hasCode(14) ? { x: num(14), y: num(24) } : { x: num(11, feat.x), y: num(21, feat.y) };
        const origin = { x: num(10, 0), y: num(20, 0) };
        const axisRot = normalizeAngle((-num(51, 0) * Math.PI) / 180);
        const keepDesk2dPrefix = desk2dXdata(pairs)?.tag === 'ORD_PREFIX';
        return {
          ...base,
          ...dimExtra,
          type: 'dimension',
          dimType: 'ordinate',
          p1: feat,
          p2: leaderEnd,
          textPos: leaderEnd,
          ordinateAxis: isXType ? 'x' : 'y',
          ...(origin.x !== 0 || origin.y !== 0 ? { ordinateOrigin: origin } : {}),
          ...(Number.isFinite(axisRot) && axisRot > 1e-12 && Math.PI * 2 - axisRot > 1e-12 ? { ordinateRotation: axisRot } : {}),
          ...(!keepDesk2dPrefix ? { ordinatePlain: true } : {}),
          textOverride,
        };
      }

      // Linear (kind 0, supporting arbitrary DXF code 50 rotation!) or Aligned (kind 1)
      const p1 = { x: num(13), y: num(23) };
      const p2 = { x: num(14), y: num(24) };
      const textPos = hasCode(10) ? { x: num(10), y: num(20) } : { x: num(11), y: num(21) };
      let linearDir: 'auto' | 'horizontal' | 'vertical' = 'auto';
      let rotation: number | undefined;
      if (dimKind === 0) {
        const hasRot = hasCode(50);
        const rawRotDeg = num(50, 0);
        const rotNorm = ((rawRotDeg % 180) + 180) % 180;
        if (Math.abs(rotNorm - 90) < 1e-3) {
          linearDir = 'vertical';
          rotation = Math.PI * 0.5;
        } else if (Math.abs(rotNorm) < 1e-3 || Math.abs(rotNorm - 180) < 1e-3) {
          if (!hasRot && Math.abs(p2.x - p1.x) < 1e-4 && Math.abs(p2.y - p1.y) > 1e-4) {
            linearDir = 'vertical';
            rotation = Math.PI * 0.5;
          } else {
            linearDir = 'horizontal';
            rotation = 0;
          }
        } else {
          rotation = normalizeAngle(rawRotDeg * DEG2RAD);
        }
      }
      return {
        ...base,
        ...dimExtra,
        type: 'dimension',
        dimType: dimKind === 1 ? 'aligned' : 'linear',
        ...(hasCode(52) && num(52) ? { extensionAngle: num(52) * DEG2RAD } : {}),
        p1,
        p2,
        textPos,
        ...moved,
        linearDir,
        ...(rotation !== undefined ? { rotation } : {}),
        textOverride,
      };
    }

    case 'ARC_DIMENSION': {
      const center: Point2D = { x: ocsX(num(15, 0)), y: num(25, 0) };
      const p13: Point2D = { x: ocsX(num(13, 0)), y: num(23, 0) };
      const p14: Point2D = { x: ocsX(num(14, 0)), y: num(24, 0) };
      const p10: Point2D = { x: ocsX(num(10, 0)), y: num(20, 0) };
      // A moved value (flag 128) leaves group 11 to the value: the arc stays at group 10 (maal-tekst-udenfor-01).
      const movedArc = (Math.round(num(70, 0)) & 128) !== 0 && hasCode(11) && hasCode(10);
      const textPos: Point2D = hasCode(11) && !movedArc ? { x: ocsX(num(11, 0)), y: num(21, 0) } : p10;
      const rawOv = str(1, '').trim();
      const textOverride = rawOv && rawOv !== '<>' ? decodeAutoCadText(rawOv) : undefined;
      const styleName = decodeDxfSymbolName(str(3, '').trim()) || undefined;
      return {
        ...base,
        type: 'dimension',
        dimType: 'arcLength',
        p1: center,
        p2: p13,
        p3: p14,
        textPos,
        ...(movedArc ? { userTextPos: { x: ocsX(num(11, 0)), y: num(21, 0) } } : {}),
        ...(styleName ? { styleName } : {}),
        // Per-dimension style overrides (DSTYLE XDATA), as for DIMENSION (maal-tekst-udenfor-01)
        ...parseDxfDimensionDstyle(pairs),
        ...(textOverride ? { textOverride } : {}),
      };
    }

    case 'TOLERANCE': {
      const parsed = parseGdtControlFrameText(str(1, ''));
      const dstyleOv = parseDxfXdataDstyle(pairs);
      const styleRef = decodeDxfSymbolName(str(3, '').trim());
      const refDs = (styleRef && ctx?.dimStyles && getTableRecord(ctx.dimStyles, styleRef)) || ctx?.defaultDimStyle;
      let height: number;
      if (dstyleOv.dimTxt !== undefined) {
        height = dstyleOv.dimTxt * (dstyleOv.dimScale ?? refDs?.scale ?? 1);
      } else if (hasCode(40) && num(40, 0) > 0) {
        height = num(40, 3.5);
      } else if (refDs && refDs.textHeight && refDs.textHeight > 0) {
        height = refDs.textHeight * (dstyleOv.dimScale ?? refDs.scale ?? 1);
      } else {
        height = 3.5;
      }
      const dirX = num(11, 1);
      const dirY = num(21, 0);
      const rot = Math.hypot(dirX, dirY) > 1e-6 ? Math.atan2(dirY, ocsX(dirX)) : 0;
      return {
        ...base,
        type: 'tolerance',
        position: { x: ocsX(num(10)), y: num(20) },
        height: Math.max(1e-4, height),
        ...(Math.abs(rot) > 1e-6 ? { rotation: rot } : {}),
        ...parsed,
        // Kept so a save writes the frame with the dimension style it came with (dwg-tolerance).
        ...(styleRef && refDs && refDs !== ctx?.defaultDimStyle && styleRef.toLowerCase() !== ctx?.defaultDimStyle?.name?.toLowerCase()
          ? { styleName: styleRef } : {}),
      };
    }

    case 'ACAD_TABLE': {
      // Scope parsing strictly to `AcDbTable` subclass when subclass markers are present so `AcDbEntity` proxy
      // graphics (`92` byte count, `310` hex data) NEVER overwrite the table's column count (`92`)!
      const hasSubclassMarkers = pairs.some((p) => p.code === 100);
      const tablePairs: DxfPair[] = [];
      let inAcDbTable = !hasSubclassMarkers;
      let originX: number | null = null;
      let originY: number | null = null;
      let tableBlockName = '';
      for (const p of pairs) {
        if (p.code === 100) {
          const sub = p.value.trim();
          if (sub === 'AcDbTable') inAcDbTable = true;
          else if (sub === 'AcDbEntity' || sub === 'AcDbBlockReference') inAcDbTable = false;
          continue;
        }
        // Origin (10/20) and generated anonymous block name (2, e.g. `*T1`) sit in AcDbBlockReference
        if (!inAcDbTable && !tableBlockName && p.code === 2) tableBlockName = decodeDxfSymbolName(p.value.trim());
        if (!inAcDbTable && originX === null && p.code === 10) originX = parseFloat(p.value) || 0;
        if (!inAcDbTable && originY === null && p.code === 20) originY = parseFloat(p.value) || 0;
        if (inAcDbTable) tablePairs.push(p);
      }
      const scanPairs = tablePairs.length > 0 ? tablePairs : pairs;
      let rows = 1;
      let cols = 1;
      let foundRows = false;
      let foundCols = false;
      const rowHeights: number[] = [];
      const colWidths: number[] = [];
      const cellTexts: string[] = [];
      let explicitTextHeight: number | undefined;
      let tableStyleHandle = '';
      let inCell = false;
      let cur303Chunks: string[] = [];
      let curPrimaryText = '';
      let cur302Text = '';
      let cur301Fallback = '';
      // Structural DXF delimiter sentinels ONLY occur in metadata codes 301/304 (NEVER drop literal cell text in 1/302/303!)
      const META_SENTINELS = new Set(['CELL_VALUE', 'ACVALUE_END', 'CONTENT', 'CUSTOMDATA', 'FORMAT', 'DATATYPE', 'FIELD']);
      const flushCell = () => {
        const primary = cur303Chunks.join('') + curPrimaryText;
        const chosen = primary || cur302Text || cur301Fallback;
        cellTexts.push(cleanAutoCadMText(chosen));
      };
      for (const p of scanPairs) {
        if (!inCell && p.code === 342 && !tableStyleHandle) {
          tableStyleHandle = normalizeObjectHandle(p.value);
        } else if (!inCell && p.code === 91 && !foundRows) {
          const v = parseInt(p.value, 10);
          // Ignoring an oversized dimension would silently leave the default of one.
          if (v > MAX_TABLE_ROWS) {
            throw new TableImportLimitError(`DXF import aborted: ACAD_TABLE exceeds ${MAX_TABLE_ROWS} rows.`);
          }
          if (Number.isFinite(v) && v >= 1) {
            rows = v;
            foundRows = true;
          }
        } else if (!inCell && p.code === 92 && !foundCols) {
          const v = parseInt(p.value, 10);
          if (v > MAX_TABLE_COLS) {
            throw new TableImportLimitError(`DXF import aborted: ACAD_TABLE exceeds ${MAX_TABLE_COLS} columns.`);
          }
          if (Number.isFinite(v) && v >= 1) {
            cols = v;
            foundCols = true;
          }
        } else if (!inCell && p.code === 141) {
          const v = parseFloat(p.value);
          if (Number.isFinite(v) && v > 0) rowHeights.push(v);
        } else if (!inCell && p.code === 142) {
          const v = parseFloat(p.value);
          if (Number.isFinite(v) && v > 0) colWidths.push(v);
        } else if (p.code === 140) {
          const v = parseFloat(p.value);
          if (Number.isFinite(v) && v > 0 && explicitTextHeight === undefined) explicitTextHeight = v;
        } else if (p.code === 171) {
          if (inCell) flushCell();
          inCell = true;
          cur303Chunks = [];
          curPrimaryText = '';
          cur302Text = '';
          cur301Fallback = '';
        } else if (inCell) {
          if (p.code === 303) {
            // Multiple 303 chunks precede the final group 1 chunk in exact forward order!
            cur303Chunks.push(p.value);
          } else if (p.code === 1 || p.code === 2) {
            curPrimaryText += p.value;
          } else if (p.code === 302) {
            // R2018 cell text fallback (only used when primary 303+1 is empty; preserve literal cell words like FIELD/FORMAT/CONTENT!)
            if (!cur302Text && p.value.trim().toUpperCase() !== 'CELL_VALUE') {
              cur302Text = p.value;
            }
          } else if (p.code === 301) {
            if (!META_SENTINELS.has(p.value.trim().toUpperCase()) && !cur301Fallback) {
              cur301Fallback = p.value;
            }
          }
        }
      }
      if (inCell) flushCell();
      if (cellTexts.length === 0) {
        for (const p of scanPairs) {
          if (p.code === 1) {
            cellTexts.push(cleanAutoCadMText(p.value));
          }
        }
      }
      const origin: Point2D = {
        x: ocsX(originX ?? num(10)),
        y: originY ?? num(20),
      };
      const tableCellsNeeded = rows * cols;
      const budget = ctx?.budget;
      if (
        tableCellsNeeded > MAX_DOC_TABLE_CELLS ||
        (budget && tableCellsNeeded > budget.tableCellsRemaining)
      ) {
        throw new TableImportLimitError(
          `DXF import aborted: ACAD_TABLE cell count (${rows}x${cols}) exceeds document safety budget (${MAX_DOC_TABLE_CELLS} cells).`,
        );
      }
      if (budget) budget.tableCellsRemaining -= tableCellsNeeded;
      const cells: string[][] = [];
      for (let r = 0; r < rows; r++) {
        const row: string[] = [];
        for (let c = 0; c < cols; c++) {
          row.push(cellTexts[r * cols + c] ?? '');
        }
        cells.push(row);
      }
      const normCols = Array.from({ length: cols }, (_, ci) => colWidths[ci] ?? colWidths[colWidths.length - 1] ?? 60);
      const normRows = Array.from({ length: rows }, (_, ri) => rowHeights[ri] ?? rowHeights[rowHeights.length - 1] ?? 20);
      const fallbackTextHeight =
        rowHeights.length > 0 ? Math.max(1e-3, Math.min(...rowHeights) * 0.36) : 8;
      const tableEntity: TableEntity = {
        ...base,
        type: 'table',
        position: origin,
        rows,
        cols,
        colWidths: normCols,
        rowHeights: normRows,
        cells,
        textHeight: explicitTextHeight ?? fallbackTextHeight,
      };
      if (explicitTextHeight === undefined && (tableStyleHandle || tableBlockName) && ctx?.tableStyleRefs) {
        ctx.tableStyleRefs.set(tableEntity, {
          ...(tableStyleHandle ? { styleHandle: tableStyleHandle } : {}),
          ...(tableBlockName ? { blockName: tableBlockName } : {}),
        });
      }
      return tableEntity;
    }

    case 'MULTILEADER': {
      // Parse DXF MLEADER CONTEXT_DATA / LEADER / LEADER_LINE nested groups (300/302/304/305)
      const branches: Point2D[][] = [];
      let inContext = false;
      let inLeader = false;
      let inLeaderLine = false;
      let curLinePts: Point2D[] = [];
      let curLeaderLastPt: Point2D | null = null;
      let curLeaderBranches: Point2D[][] = [];
      let pendingX: number | null = null;
      let textContent = '';
      let textHeight = 10;
      let arrowSize: number | undefined;
      let styleName: string | undefined;
      for (const p of pairs) {
        const vUpper = p.value.trim().toUpperCase();
        if (p.code === 300 && vUpper === 'CONTEXT_DATA{') {
          inContext = true;
          continue;
        }
        if (p.code === 301 && vUpper === '}') {
          inContext = false;
          continue;
        }
        if (p.code === 302 && vUpper === 'LEADER{') {
          inLeader = true;
          curLeaderLastPt = null;
          curLeaderBranches = [];
          pendingX = null;
          continue;
        }
        if (p.code === 303 && vUpper === '}') {
          if (curLeaderLastPt) {
            for (const br of curLeaderBranches) {
              const last = br[br.length - 1];
              if (!last || dist(last, curLeaderLastPt) > 1e-6) br.push(curLeaderLastPt);
            }
          }
          for (const br of curLeaderBranches) {
            if (br.length >= 2) branches.push(br);
          }
          inLeader = false;
          curLeaderLastPt = null;
          curLeaderBranches = [];
          pendingX = null;
          continue;
        }
        if (p.code === 304 && vUpper === 'LEADER_LINE{') {
          inLeaderLine = true;
          curLinePts = [];
          pendingX = null;
          continue;
        }
        if (p.code === 305 && vUpper === '}') {
          if (curLinePts.length >= 1) curLeaderBranches.push(curLinePts);
          inLeaderLine = false;
          curLinePts = [];
          pendingX = null;
          continue;
        }
        if (inLeaderLine) {
          if (p.code === 10) {
            pendingX = parseFloat(p.value) || 0;
          } else if (p.code === 20 && pendingX !== null) {
            curLinePts.push({ x: ocsX(pendingX), y: parseFloat(p.value) || 0 });
            pendingX = null;
          }
        } else if (inLeader) {
          if (p.code === 10) {
            pendingX = parseFloat(p.value) || 0;
          } else if (p.code === 20 && pendingX !== null) {
            curLeaderLastPt = { x: ocsX(pendingX), y: parseFloat(p.value) || 0 };
            pendingX = null;
          }
        } else if (inContext) {
          if (p.code === 304) textContent += p.value;
          else if (p.code === 41) {
            const v = parseFloat(p.value);
            if (Number.isFinite(v) && v > 0) textHeight = v;
          } else if (p.code === 340 && !styleName) {
            const h = p.value.trim().toUpperCase();
            const byH = h ? ctx?.styleHandles?.get(h) : undefined;
            if (byH) styleName = byH;
          } else if (p.code === 7 && !styleName) {
            styleName = decodeDxfSymbolName(p.value.trim()) || undefined;
          }
        } else {
          if (p.code === 42) {
            const v = parseFloat(p.value);
            if (Number.isFinite(v) && v > 0) arrowSize = v;
          } else if (p.code === 7 && !styleName) {
            styleName = decodeDxfSymbolName(p.value.trim()) || undefined;
          }
        }
      }
      if (branches.length === 0) {
        // Fallback for simplified DXF MULTILEADER records without CONTEXT_DATA/LEADER/LEADER_LINE wrappers
        const flatPts: Point2D[] = [];
        let fx: number | null = null;
        let lx: number | null = null;
        for (const p of pairs) {
          if (p.code === 10) fx = parseFloat(p.value) || 0;
          else if (p.code === 20 && fx !== null) {
            flatPts.push({ x: ocsX(fx), y: parseFloat(p.value) || 0 });
            fx = null;
          } else if (p.code === 11) lx = parseFloat(p.value) || 0;
          else if (p.code === 21 && lx !== null) {
            flatPts.push({ x: ocsX(lx), y: parseFloat(p.value) || 0 });
            lx = null;
          } else if ((p.code === 304 || p.code === 1) && !p.value.trim().endsWith('{')) {
            textContent += p.value;
          } else if ((p.code === 40 || p.code === 41) && textHeight === 10) {
            const v = parseFloat(p.value);
            if (Number.isFinite(v) && v > 0) textHeight = v;
          }
        }
        if (flatPts.length >= 2) branches.push(flatPts);
      }
      if (branches.length === 0) return null;
      return {
        ...base,
        type: 'leader',
        points: branches[0],
        ...(branches.length > 1 ? { extraLeaders: branches.slice(1) } : {}),
        text: cleanAutoCadMText(textContent),
        textHeight,
        ...(arrowSize !== undefined ? { arrowSize } : {}),
        ...(styleName ? { styleName } : {}),
      };
    }

    default:
      return null;
  }
}

interface RawDxfViewport {
  id: number;
  status: number;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  dispCenterX: number;
  dispCenterY: number;
  targetX: number;
  targetY: number;
  viewHeight: number;
  viewTwistDeg: number;
  statusFlags: number;
  frozenLayerHandles: string[];
  frozenLayerNames: string[];
  /** Layer of the viewport frame (group 8). On a layer that does not print, the frame stays off paper. */
  layer: string;
}

interface EntitySeqOptions {
  blockMeasurements?: Map<DimensionEntity, number>;
  /** When set, `67 = 1` Paper Space entities are routed here instead of Model Space. */
  paperOut?: CadEntity[];
  /** Optional collector for native Paper Space `VIEWPORT` entities encountered in this sequence. */
  viewportsOut?: RawDxfViewport[];
  /** Optional collector for unsupported entity type names encountered in this sequence. */
  skipped?: { count: number; types: Set<string> };
  auxiliaryHandles?: Set<string>;
  /** Parsed document DIMSTYLE context for TOLERANCE text height resolution. */
  entityCtx?: ParseEntityCtx;
  /** Shared document-wide expansion budget for MINSERT arrays and tables. */
  budget?: DxfExpansionBudget;
  /** What reading replaced, for the note on opening (dxf-besked-erstattet-01). */
  replaced?: OpenReplacements;
  /** Read an ATTDEF outside a block as a free field (shown as its name), as in ENTITIES and on layouts. */
  freeAttDefs?: boolean;
}

const IGNORED_AUX_ENTITY_TYPES = new Set([
  'ATTDEF',
  'ATTRIB',
  'SEQEND',
  'VERTEX',
  'VIEWPORT',
  'ENDSEC',
  'ENDBLK',
  'EOF',
]);

function addAuxiliaryHandle(handles: Set<string> | undefined, pair: DxfPair): void {
  if (pair.code !== 5 || !handles) return;
  const handle = pair.value.trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
  if (/^[0-9A-F]{1,16}$/.test(handle) && handle !== '0' && handle !== 'FFFFFFFFFFFFFFFF') handles.add(handle);
}

/**
 * Parse a sequence of DXF pairs representing entities (handles legacy POLYLINE..VERTEX..SEQEND, MINSERT, and Paper Space routing).
 */
function parseEntitySequence(pairs: DxfPair[], opts: EntitySeqOptions = {}): CadEntity[] {
  const entities: CadEntity[] = [];
  const { paperOut, viewportsOut, skipped } = opts;
  const recordAuxiliaryHandle = (pair: DxfPair) => addAuxiliaryHandle(opts.auxiliaryHandles, pair);
  // The same for every record of the sequence: built once, not per entity.
  const effectiveCtx: ParseEntityCtx | undefined = opts.budget || opts.replaced
    ? { ...(opts.entityCtx ?? {}), ...(opts.budget ? { budget: opts.budget } : {}), ...(opts.replaced ? { replaced: opts.replaced } : {}) }
    : opts.entityCtx;
  let i = 0;

  while (i < pairs.length) {
    if (pairs[i].code !== 0) {
      i++;
      continue;
    }
    const type = pairs[i].value.toUpperCase();
    i++;

    if (type === 'POLYLINE') {
      const polyPairs: DxfPair[] = [];
      while (i < pairs.length && pairs[i].code !== 0) {
        polyPairs.push(pairs[i++]);
      }
      const isPaper = parseInt(polyPairs.find((p) => p.code === 67)?.value ?? '0', 10) === 1;
      if (isPaper) polyPairs.forEach(recordAuxiliaryHandle);
      const flipOcsX = parseFloat(polyPairs.find((p) => p.code === 230)?.value ?? '1') < -0.5;
      const flags = parseInt(polyPairs.find((p) => p.code === 70)?.value ?? '0', 10) || 0;
      const closed = (flags & 1) === 1;
      const defaultStartW = parseFloat(polyPairs.find((p) => p.code === 40)?.value ?? '0') || 0;
      const defaultEndW = parseFloat(polyPairs.find((p) => p.code === 41)?.value ?? '0') || 0;
      // Largest Z the 2D import drops (POLYLINE elevation + vertex Z), reported by PREEXPORTAUDIT.
      let polyZ = 0;
      for (const p of polyPairs) {
        if (p.code === 30) { const z = Math.abs(parseFloat(p.value)); if (Number.isFinite(z) && z > polyZ) polyZ = z; }
      }
      const vertices: PolylineVertex[] = [];
      while (i < pairs.length) {
        if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'SEQEND') {
          i++;
          while (i < pairs.length && pairs[i].code !== 0) recordAuxiliaryHandle(pairs[i++]);
          break;
        }
        if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'VERTEX') {
          i++;
          let x = 0, y = 0, bulge = 0, vFlag = 0;
          // A vertex without its own widths uses the polyline's default start and end width (40/41 on POLYLINE).
          let sw = defaultStartW, ew = defaultEndW;
          while (i < pairs.length && pairs[i].code !== 0) {
            if (pairs[i].code === 5) recordAuxiliaryHandle(pairs[i]);
            else if (pairs[i].code === 10) x = parseFloat(pairs[i].value) || 0;
            else if (pairs[i].code === 20) y = parseFloat(pairs[i].value) || 0;
            else if (pairs[i].code === 30) { const z = Math.abs(parseFloat(pairs[i].value)); if (Number.isFinite(z) && z > polyZ) polyZ = z; }
            else if (pairs[i].code === 42) bulge = parseFloat(pairs[i].value) || 0;
            else if (pairs[i].code === 70) vFlag = parseInt(pairs[i].value, 10) || 0;
            else if (pairs[i].code === 40) sw = Math.max(0, parseFloat(pairs[i].value) || 0);
            else if (pairs[i].code === 41) ew = Math.max(0, parseFloat(pairs[i].value) || 0);
            i++;
          }
          // Skip spline-frame control vertices (70 & 16) and polyface mesh face index records ((70 & 128) && !(70 & 64))
          if ((vFlag & 16) !== 0 || ((vFlag & 128) !== 0 && (vFlag & 64) === 0)) {
            continue;
          }
          const wx = flipOcsX ? -x : x;
          const wb = flipOcsX ? -bulge : bulge;
          vertices.push({ ...(Math.abs(wb) > 1e-7 ? { x: wx, y, bulge: wb } : { x: wx, y }), startWidth: sw, endWidth: ew });
        } else {
          i++;
        }
      }
      if (vertices.length >= 2) {
        // A polyface (70 & 64) or polygon mesh (70 & 16) is read as one polyline through its vertices.
        if ((flags & 80) !== 0 && opts.replaced) opts.replaced.meshes++;
        const layer = decodeDxfSymbolName(polyPairs.find((p) => p.code === 8)?.value || '0') || '0';
        const aciStr = polyPairs.find((p) => p.code === 62)?.value;
        const aci = aciStr ? parseInt(aciStr, 10) : undefined;
        const widths = normalizePolylineWidths(vertices, closed, undefined);
        const width = widths.width;
        const visFlag = parseInt(polyPairs.find((p) => p.code === 60)?.value ?? '0', 10);
        const rawPolyHandle = (polyPairs.find((p) => p.code === 5)?.value ?? '').trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
        const polyDxfHandle =
          /^[0-9A-F]{1,16}$/.test(rawPolyHandle) && rawPolyHandle !== '0' && rawPolyHandle !== 'FFFFFFFFFFFFFFFF'
            ? rawPolyHandle
            : undefined;
        const plEnt: CadEntity = {
          id: createId(),
          ...(polyDxfHandle ? { dxfHandle: polyDxfHandle } : {}),
          type: 'polyline',
          layer,
          color: parseColor(aci),
          linetype: parseLinetype(polyPairs.find((p) => p.code === 6)?.value, opts.replaced),
          ...linetypeNameOf(polyPairs.find((p) => p.code === 6)?.value, mapDxfLinetype(polyPairs.find((p) => p.code === 6)?.value)),
          lineweight: dxfEntityLineweight(polyPairs.find((p) => p.code === 370)?.value),
          ltscale: 1,
          visible: visFlag !== 1,
          vertices: widths.vertices,
          closed,
          ...(width ? { width } : {}),
          ...(polyZ > 1e-9 ? { importedZ: polyZ } : {}),
          ...(desk2dXdata(polyPairs)?.tag === 'ENGRAVING_STROKE' ? { engravingStroke: true as const } : {}),
        };
        if (isPaper && paperOut) paperOut.push(plEnt);
        else entities.push(plEnt);
      } else if (!isPaper) {
        polyPairs.forEach(recordAuxiliaryHandle);
      }
      continue;
    }

    const body: DxfPair[] = [];
    while (i < pairs.length && pairs[i].code !== 0) {
      body.push(pairs[i++]);
    }
    if (type === 'VIEWPORT') {
      body.forEach(recordAuxiliaryHandle);
      if (viewportsOut) {
        let vpId = 0;
        let status = 1;
        let cx = 0;
        let cy = 0;
        let w = 0;
        let h = 0;
        let dx = 0;
        let dy = 0;
        let tx = 0;
        let ty = 0;
        let viewH = 0;
        let viewTwistDeg = 0;
        let statusFlags = 0;
        let vpLayer = '';
        const frozenLayerHandles: string[] = [];
        const frozenLayerNames: string[] = [];
        let inMviewXdata = false;
        for (const p of body) {
          if (p.code === 69) vpId = parseInt(p.value, 10) || 0;
          else if (p.code === 8 && !inMviewXdata) vpLayer = decodeDxfSymbolName(p.value.trim());
          else if (p.code === 68) status = parseInt(p.value, 10) || 0;
          else if (p.code === 10) cx = parseFloat(p.value) || 0;
          else if (p.code === 20) cy = parseFloat(p.value) || 0;
          else if (p.code === 40) w = parseFloat(p.value) || 0;
          else if (p.code === 41) h = parseFloat(p.value) || 0;
          else if (p.code === 12) dx = parseFloat(p.value) || 0;
          else if (p.code === 22) dy = parseFloat(p.value) || 0;
          else if (p.code === 17) tx = parseFloat(p.value) || 0;
          else if (p.code === 27) ty = parseFloat(p.value) || 0;
          else if (p.code === 45) viewH = parseFloat(p.value) || 0;
          else if (p.code === 51) viewTwistDeg = parseFloat(p.value) || 0;
          else if (p.code === 90) statusFlags = parseInt(p.value, 10) || 0;
          else if (p.code === 331 || p.code === 341) {
            // DXF spec & ezdxf use 331 for VP-frozen layer handles (keep 341 as legacy fallback)
            const lh = p.value.trim().toUpperCase();
            if (lh) frozenLayerHandles.push(lh);
          } else if (p.code === 1001) {
            inMviewXdata = p.value.trim().toUpperCase() === 'ACAD';
          } else if (inMviewXdata && p.code === 1003) {
            const ln = decodeDxfSymbolName(p.value.trim());
            if (ln) frozenLayerNames.push(ln);
          }
        }
        viewportsOut.push({
          id: vpId,
          status,
          centerX: cx,
          centerY: cy,
          width: w,
          height: h,
          dispCenterX: dx,
          dispCenterY: dy,
          targetX: tx,
          targetY: ty,
          viewHeight: viewH,
          viewTwistDeg,
          statusFlags,
          frozenLayerHandles,
          frozenLayerNames,
          layer: vpLayer,
        });
      }
      continue;
    }
    // The tagged REGION hatch already carries these companion outlines.
    // Skip them before reporting unsupported entities.
    if (type === 'LWPOLYLINE' && desk2dXdata(body)?.tag === 'REGION_EDGE') {
      body.forEach(recordAuxiliaryHandle);
      continue;
    }
    const isPaper = body.some((p) => p.code === 67 && parseInt(p.value, 10) === 1);
    if (isPaper) body.forEach(recordAuxiliaryHandle);
    const targetList = isPaper && paperOut ? paperOut : entities;
    const ent = type === 'ATTDEF' && opts.freeAttDefs ? parseFreeAttDef(body, effectiveCtx) : parseEntityRecord({ type, pairs: body }, false, effectiveCtx);
    if (!ent) {
      if (!isPaper) body.forEach(recordAuxiliaryHandle);
      if (skipped && !IGNORED_AUX_ENTITY_TYPES.has(type)) {
        skipped.count++;
        skipped.types.add(type);
      }
      continue;
    }
    if (opts.blockMeasurements && ent.type === 'dimension') {
      const measurement = body.find(p => p.code === 42);
      if (measurement) opts.blockMeasurements.set(ent, Number(measurement.value));
    }
    if (ent.type === 'polyline' || ent.type === 'text') noteWireXdata(ent, body);
    if (!isPaper) noteModelXdata(ent, body);
    if (!isPaper && acceptsPaperHeight(ent)) {
      const i = body.findIndex(p => p.code === 1001 && p.value.trim().toUpperCase() === PAPER_HEIGHT_APP);
      if (i >= 0 && body[i+1]?.code === 1000) readPaperHeight(ent, body[i+1].value.trim());
    }
    if (ent.type === 'insert') {
      // The copy carries exactly the ATTRIBs that follow it (none, when nothing follows), as in AutoCAD.
      ent.exactAttributes = true;
      // Consume any following ATTRIB records up to SEQEND and bind values + per-ATTRIB overrides!
      const hasFollow = body.some((p) => p.code === 66 && parseInt(p.value, 10) === 1);
      if (hasFollow || (i < pairs.length && pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ATTRIB')) {
        const attrs: Record<string, string> = {};
        const attrTags: Record<string, string> = {};
        const overrides: NonNullable<typeof ent.attributeOverrides> = {};
        while (i < pairs.length && pairs[i].code === 0) {
          const subType = pairs[i].value.toUpperCase();
          if (subType === 'SEQEND') {
            i++;
            while (i < pairs.length && pairs[i].code !== 0) recordAuxiliaryHandle(pairs[i++]);
            break;
          }
          if (subType !== 'ATTRIB') break;
          i++;
          let tag = '';
          let val = '';
          let aFlags = 0;
          let ax = 0;
          let ay = 0;
          let has10 = false;
          let ax11 = 0;
          let ay11 = 0;
          let has11 = false;
          let hAlign = 0;
          let vAlign = 0;
          let aHeight: number | undefined;
          let aRotDeg: number | undefined;
          let aWf: number | undefined;
          let aObl: number | undefined;
          let aStyle: string | undefined;
          let aLayer: string | undefined;
          let aAci: number | undefined;
          let aTrueCol: number | undefined;
          let aFlipOcs = false;
          while (i < pairs.length && pairs[i].code !== 0) {
            const p = pairs[i++];
            if (p.code === 5) recordAuxiliaryHandle(p);
            else if (p.code === 2) tag = decodeDxfSymbolName(p.value.trim());
            else if (p.code === 1) val = decodeAutoCadText(p.value);
            else if (p.code === 70) aFlags = parseInt(p.value, 10) || 0;
            else if (p.code === 10) {
              ax = parseFloat(p.value) || 0;
              has10 = true;
            } else if (p.code === 20) ay = parseFloat(p.value) || 0;
            else if (p.code === 11) {
              ax11 = parseFloat(p.value) || 0;
              has11 = true;
            } else if (p.code === 21) ay11 = parseFloat(p.value) || 0;
            else if (p.code === 40) {
              const v = parseFloat(p.value);
              if (Number.isFinite(v) && v > 0) aHeight = v;
            } else if (p.code === 50) aRotDeg = parseFloat(p.value) || 0;
            else if (p.code === 41) {
              const v = parseFloat(p.value);
              if (Number.isFinite(v) && v > 0) aWf = v;
            } else if (p.code === 51) aObl = parseFloat(p.value) || 0;
            else if (p.code === 7) aStyle = decodeDxfSymbolName(p.value.trim()) || undefined;
            else if (p.code === 8) aLayer = decodeDxfSymbolName(p.value.trim()) || undefined;
            else if (p.code === 62) aAci = parseInt(p.value, 10);
            else if (p.code === 420) aTrueCol = parseInt(p.value, 10);
            else if (p.code === 72) hAlign = parseInt(p.value, 10) || 0;
            else if (p.code === 74) vAlign = parseInt(p.value, 10) || 0;
            else if (p.code === 230) aFlipOcs = (parseFloat(p.value) || 1) < -0.5;
          }
          if (tag && tag !== '__proto__' && tag !== 'constructor' && tag !== 'prototype') {
            // A second ATTRIB with the same tag is kept under its own key (attributeKey) and written back as `TAG`.
            let key = attributeKey(tag, 1);
            for (let n = 2; Object.prototype.hasOwnProperty.call(attrs, key); n++) key = attributeKey(tag, n);
            if (key !== tag) attrTags[key] = tag;
            attrs[key] = val;
            const ov: NonNullable<typeof ent.attributeOverrides>[string] = {};
            if ((aFlags & 1) !== 0) ov.invisible = true;
            const align: 'left' | 'center' | 'right' =
              hAlign === 1 || hAlign === 4 ? 'center' : hAlign === 2 ? 'right' : 'left';
            const effRot =
              aRotDeg !== undefined
                ? aFlipOcs
                  ? normalizeAngle(-(aRotDeg * DEG2RAD))
                  : aRotDeg * DEG2RAD
                : undefined;
            if (has10 || has11) {
              const isAlignedOrFit = hAlign === 3 || hAlign === 5;
              const use11 = !isAlignedOrFit && (hAlign !== 0 || vAlign !== 0) && has11;
              const rawX = use11 ? ax11 : ax;
              const rawY = use11 ? ay11 : ay;
              const wx = aFlipOcs ? -rawX : rawX;
              const hEff = aHeight ?? 10;
              const rot = effRot ?? 0;
              const vShift = hAlign === 4 || vAlign === 2 ? -0.5 * hEff : vAlign === 3 ? -hEff : 0;
              ov.position =
                vShift !== 0
                  ? { x: wx - Math.sin(rot) * vShift, y: rawY + Math.cos(rot) * vShift }
                  : { x: wx, y: rawY };
            }
            if (aHeight !== undefined) ov.height = aHeight;
            if (effRot !== undefined) ov.rotation = effRot;
            if (align !== 'left') ov.align = align;
            if (aStyle) ov.styleName = aStyle;
            if (aWf !== undefined) ov.widthFactor = aWf;
            if (aObl !== undefined) ov.obliqueDeg = aObl;
            if (aLayer) ov.layer = aLayer;
            if (aTrueCol !== undefined || aAci !== undefined) ov.color = parseColor(aAci, aTrueCol);
            if (Object.keys(ov).length > 0) overrides[key] = ov;
          }
        }
        if (Object.keys(attrs).length > 0) {
          ent.attributes = attrs;
        }
        if (Object.keys(attrTags).length > 0) ent.attributeTags = attrTags;
        if (Object.keys(overrides).length > 0) {
          ent.attributeOverrides = overrides;
        }
      }
      // Handle AutoCAD MINSERT grid arrays (70=cols, 71=rows, 44=colSpacing, 45=rowSpacing)
      const rawCols = Math.max(1, parseInt(body.find((p) => p.code === 70)?.value ?? '1', 10) || 1);
      const rawRows = Math.max(1, parseInt(body.find((p) => p.code === 71)?.value ?? '1', 10) || 1);
      if (rawCols > 1 || rawRows > 1) {
        const needed = rawCols * rawRows;
        const budget = opts.budget;
        const remaining = budget ? budget.minsertRemaining : MAX_DOC_MINSERT_INSTANCES;
        if (!Number.isSafeInteger(needed) || needed > remaining) {
          throw new Error(
            `DXF import aborted: MINSERT expansion (${rawCols}x${rawRows}) exceeds document safety budget (${MAX_DOC_MINSERT_INSTANCES} instances).`,
          );
        }
        if (budget) budget.minsertRemaining -= needed;
        const cols = rawCols;
        const rows = rawRows;
        const colSpacing = parseFloat(body.find((p) => p.code === 44)?.value ?? '0') || 0;
        const rowSpacing = parseFloat(body.find((p) => p.code === 45)?.value ?? '0') || 0;
        const flipOcsX = parseFloat(body.find((p) => p.code === 230)?.value ?? '1') < -0.5;
        const cosR = Math.cos(ent.rotation);
        const sinR = Math.sin(ent.rotation);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const lx = (flipOcsX ? -1 : 1) * c * colSpacing;
            const ly = r * rowSpacing;
            targetList.push({
              ...ent,
              id: createId(),
              position: {
                x: ent.position.x + lx * cosR - ly * sinR,
                y: ent.position.y + lx * sinR + ly * cosR,
              },
            });
          }
        }
        continue;
      }
    }
    targetList.push(ent);
  }

  return entities;
}

interface StoredLayoutMeta {
  primaryLayoutIdx?: number;
  paperBlockNames?: string[];
  layouts?: LayoutConfig[];
}

interface NativeDxfLayoutRecord {
  name: string;
  tabOrder: number;
  plotW: number;
  plotH: number;
  plotPaperUnits?: number;
  /** AcDbPlotSettings 142/143: plot scale (paper units = drawing units). */
  plotScaleNum?: number;
  plotScaleDen?: number;
  plotRot: number;
  /** AcDbPlotSettings code 4: canonical media name, such as `ISO_A3_(420.00_x_297.00_MM)`. */
  plotMedia?: string;
  limW: number;
  limH: number;
  blockRecHandle: string;
}

function unitFromInsunitsCode(uCode: number): CadUnit | null {
  if (uCode === 1) return 'in';
  if (uCode === 2) return 'ft';
  if (uCode === 4) return 'mm';
  if (uCode === 5) return 'cm';
  if (uCode === 6) return 'm';
  return null;
}

/**
 * Parse a complete ASCII DXF string into a Free2dCad `CadDocument` along with skipped-entity statistics.
 */
/** Result of a DXF import, with statistics for the import log. */
export interface DxfParseStats {
  doc: CadDocument;
  skippedCount: number;
  skippedTypes: string[];
  /** What reading replaced with something Desk2D has (linetypes, hatch patterns, solid fills, meshes). */
  replaced: OpenReplacements;
  hasExplicitUnits: boolean;
  /** Raw `$INSUNITS` code (null = not present). */
  insunitsCode: number | null;
  /** Units were only inferred from `$MEASUREMENT` / `$LUNITS`, not declared by `$INSUNITS`. */
  unitsInferred: boolean;
}

/**
 * Parse a complete ASCII DXF string into a Free2dCad `CadDocument` along with skipped-entity statistics.
 */
export function parseDxfWithStats(dxfText: string, fileName = 'Imported_DXF'): DxfParseStats {
  if (!dxfText || !dxfText.trim()) {
    throw new Error(`Failed to parse DXF "${fileName}": file is empty.`);
  }
  if (dxfText.startsWith('AutoCAD Binary DXF')) {
    throw new Error(
      `Failed to parse DXF "${fileName}": Binary DXF format is not supported — please export as ASCII DXF or binary DWG.`,
    );
  }
  return runDxfParseSync(new DxfPairReader(dxfText), fileName);
}

/** Pairs per ENTITIES/BLOCKS part: bounds the transient pair memory regardless of file size. */
const DXF_SECTION_PART_PAIRS = 120_000;

interface DxfSectionPart {
  /** Upper-cased section name (`''` when the SECTION has no name). */
  name: string;
  pairs: DxfPair[];
  /** First part of this section (ENTITIES restarts its entity list here). */
  first: boolean;
  /** Last part of this section (a BLOCK still open here ends with the section). */
  last: boolean;
}

/**
 * Stream a DXF section by section. Small sections arrive whole; ENTITIES is split between top-level
 * entities (never inside POLYLINE…SEQEND or INSERT…ATTRIB…SEQEND) and BLOCKS between blocks or, inside
 * a very large block, between its top-level entities, so at most one bounded part of the file exists
 * as pairs at any time and no single parse step runs for long.
 */
function* iterateDxfSectionParts(reader: DxfPairReader, partPairs = DXF_SECTION_PART_PAIRS): Generator<DxfSectionPart, void, void> {
  let p: DxfPair | null;
  while ((p = reader.next()) !== null) {
    if (p.code !== 0 || p.value.toUpperCase() !== 'SECTION') continue;
    const namePair = reader.next();
    if (namePair === null) return;
    const name = namePair.code === 2 ? namePair.value.toUpperCase() : '';
    const splitEntities = name === 'ENTITIES';
    const splitBlocks = name === 'BLOCKS';
    let part: DxfPair[] = [];
    let first = true;
    let openPolyline = false;
    let inBlock = false;
    while ((p = reader.next()) !== null) {
      if (p.code === 0) {
        const u = p.value.toUpperCase();
        if (u === 'ENDSEC') break;
        if (part.length >= partPairs) {
          const entityBoundary = !openPolyline && u !== 'VERTEX' && u !== 'SEQEND' && u !== 'ATTRIB' && u !== 'ENDBLK';
          const boundary = splitBlocks ? u === 'BLOCK' || (inBlock && entityBoundary) : splitEntities && entityBoundary;
          if (boundary) {
            yield { name, pairs: part, first, last: false };
            first = false;
            part = [];
          }
        }
        if (splitEntities || splitBlocks) {
          if (u === 'POLYLINE') openPolyline = true;
          else if (u === 'SEQEND') openPolyline = false;
        }
        if (splitBlocks) {
          if (u === 'BLOCK') {
            inBlock = true;
            openPolyline = false;
          } else if (u === 'ENDBLK') {
            inBlock = false;
            openPolyline = false;
          }
        }
      }
      part.push(p);
    }
    yield { name, pairs: part, first, last: true };
  }
}

/** Drive the parse generator to completion synchronously. */
function runDxfParseSync(reader: DxfPairReader, fileName: string): DxfParseStats {
  const gen = parseDxfCore(reader, fileName);
  for (;;) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}

/**
 * An ATTDEF outside a block (a field made before its block, insert-feltvaerdier-01): drawn as its field name, with the
 * question, default and flags kept, so BLOCK can make it a field and a save writes it back as ATTDEF.
 */
function parseFreeAttDef(body: DxfPair[], ctx: ParseEntityCtx | undefined): CadEntity | null {
  const defs: NonNullable<BlockDefinition['attDefs']> = [];
  collectDxfBlockAttDefs([{ code: 0, value: 'ATTDEF' }, ...body], 0, 0, defs);
  const def = defs[0];
  if (!def) return null;
  // Read as TEXT for layer, colour, style and place: ATTDEF's vertical justification is group 74 (73 is its length).
  const pairs = body
    .filter((p) => p.code !== 73 && p.code !== 1)
    .map((p) => (p.code === 74 ? { ...p, code: 73 } : p));
  pairs.push({ code: 1, value: def.tag });
  const asText = parseEntityRecord({ type: 'TEXT', pairs }, false, ctx);
  if (!asText || asText.type !== 'text') return null;
  asText.text = def.tag;
  asText.attDef = {
    tag: def.tag,
    prompt: def.prompt,
    defaultValue: def.defaultValue,
    ...(def.invisible ? { invisible: true } : {}),
    ...(def.constant ? { constant: true } : {}),
    ...(def.otherFlags ? { otherFlags: def.otherFlags } : {}),
  };
  return asText;
}

/** Collect the ATTDEF records of one block-body chunk (each record is whole within the chunk). */
function collectDxfBlockAttDefs(
  blkSlice: DxfPair[],
  bx: number,
  by: number,
  attDefs: NonNullable<BlockDefinition['attDefs']>,
): void {
  let bi = 0;
  while (bi < blkSlice.length) {
    if (blkSlice[bi].code === 0 && blkSlice[bi].value.toUpperCase() === 'ATTDEF') {
      bi++;
      let tag = '';
      let prompt = '';
      let defVal = '';
      let ax = bx;
      let ay = by;
      let ax11 = bx;
      let ay11 = by;
      let has11 = false;
      let hAlign = 0;
      let vAlign = 0;
      let attFlags = 0;
      let h = 10;
      let rotDeg = 0;
      let aWf: number | undefined;
      let aObl: number | undefined;
      let aStyle: string | undefined;
      let aLayer: string | undefined;
      let aAci: number | undefined;
      let aTrueCol: number | undefined;
      let flipOcsX = false;
      while (bi < blkSlice.length && blkSlice[bi].code !== 0) {
        const p = blkSlice[bi++];
        if (p.code === 2) tag = decodeDxfSymbolName(p.value.trim());
        else if (p.code === 3) prompt = decodeAutoCadText(p.value);
        else if (p.code === 1) defVal = decodeAutoCadText(p.value);
        else if (p.code === 10) ax = parseFloat(p.value) || 0;
        else if (p.code === 20) ay = parseFloat(p.value) || 0;
        else if (p.code === 11) {
          ax11 = parseFloat(p.value) || 0;
          has11 = true;
        } else if (p.code === 21) ay11 = parseFloat(p.value) || 0;
        else if (p.code === 40) h = parseFloat(p.value) || 10;
        else if (p.code === 50) rotDeg = parseFloat(p.value) || 0;
        else if (p.code === 41) {
          const v = parseFloat(p.value);
          if (Number.isFinite(v) && v > 0) aWf = v;
        } else if (p.code === 51) aObl = parseFloat(p.value) || 0;
        else if (p.code === 7) aStyle = decodeDxfSymbolName(p.value.trim()) || undefined;
        else if (p.code === 8) aLayer = decodeDxfSymbolName(p.value.trim()) || undefined;
        else if (p.code === 62) aAci = parseInt(p.value, 10);
        else if (p.code === 420) aTrueCol = parseInt(p.value, 10);
        else if (p.code === 70) attFlags = parseInt(p.value, 10) || 0;
        else if (p.code === 72) hAlign = parseInt(p.value, 10) || 0;
        else if (p.code === 74) vAlign = parseInt(p.value, 10) || 0;
        else if (p.code === 230) flipOcsX = (parseFloat(p.value) || 1) < -0.5;
      }
      if (tag) {
        const effH = Math.max(1e-4, h);
        const align: 'left' | 'center' | 'right' =
          hAlign === 1 || hAlign === 4 ? 'center' : hAlign === 2 ? 'right' : 'left';
        const isAlignedOrFit = hAlign === 3 || hAlign === 5;
        const use11 = !isAlignedOrFit && (hAlign !== 0 || vAlign !== 0) && has11;
        const rawX = use11 ? ax11 : ax;
        const rawY = use11 ? ay11 : ay;
        const wx = flipOcsX ? -rawX : rawX;
        const rotRad = flipOcsX ? normalizeAngle(-(rotDeg * DEG2RAD)) : rotDeg * DEG2RAD;
        const vShift = hAlign === 4 || vAlign === 2 ? -0.5 * effH : vAlign === 3 ? -effH : 0;
        const finalX = vShift !== 0 ? wx - Math.sin(rotRad) * vShift : wx;
        const finalY = vShift !== 0 ? rawY + Math.cos(rotRad) * vShift : rawY;
        const invisible = (attFlags & 1) !== 0;
        const constant = (attFlags & 2) !== 0;
        const attColor = aTrueCol !== undefined || aAci !== undefined ? parseColor(aAci, aTrueCol) : undefined;
        attDefs.push({
          tag,
          prompt: prompt || tag,
          defaultValue: defVal,
          position: { x: finalX - bx, y: finalY - by },
          height: effH,
          rotation: rotRad,
          ...(align !== 'left' ? { align } : {}),
          ...(invisible ? { invisible: true } : {}),
          ...(constant ? { constant: true } : {}),
          ...((attFlags & ~3) > 0 ? { otherFlags: attFlags & ~3 } : {}),
          ...(aStyle ? { styleName: aStyle } : {}),
          ...(aWf !== undefined && Math.abs(aWf - 1) > 1e-9 ? { widthFactor: aWf } : {}),
          ...(aObl !== undefined && Math.abs(aObl) > 1e-4 ? { obliqueDeg: aObl } : {}),
          ...(aLayer && aLayer !== '0' ? { layer: aLayer } : {}),
          ...(attColor && attColor !== 'BYLAYER' ? { color: attColor } : {}),
        });
      }
    } else {
      bi++;
    }
  }
}

/**
 * Parse DXF pairs into a document. Yields between section parts so an async driver can keep the
 * UI responsive, report progress and cancel; validation of SECTION/ENDSEC/EOF markers happens once
 * the whole input has been read (the reader counts them while streaming).
 */
function* parseDxfCore(
  reader: DxfPairReader,
  fileName: string,
  partPairs = DXF_SECTION_PART_PAIRS,
): Generator<void, DxfParseStats, void> {
  const doc = createBlankDocument(fileName.replace(/\.dxf$/i, ''), 'mm');
  doc.importedCadFormat = 'dxf';

  const layersMap = new Map<string, Layer>();
  const sourceLayerNames = new Set<string>();
  for (const l of doc.layers) layersMap.set(l.name.toUpperCase(), l);
  // The blank drawing's layers and text styles give way to the file's own; a second spelling of a file's name does not.
  const starterLayerKeys = new Set(layersMap.keys());
  const layerHandleToName = new Map<string, string>();
  const dimStylesMap = new Map<string, DimStyle>();
  const textStylesMap = new Map<string, TextStyle>();
  const styleHandleToName = new Map<string, string>();
  for (const ts of doc.textStyles ?? []) {
    if (ts.name) textStylesMap.set(ts.name.toUpperCase(), { ...ts });
  }
  const starterStyleKeys = new Set(textStylesMap.keys());
  const headerDimPatch: Partial<DimStyle> = {};
  const headerFitPatch: Partial<DimStyle> = {};
  const headerSettingsPatch: Partial<DrawingSettings> = {};
  let detectedUnits: CadUnit | null = null;
  let rawInsunits: number | null = null;
  let headerMeasurement: number | undefined;
  // linjetype-skala-02: linetype scaling of the file (PSLTSCALE, MSLTSCALE with CANNOSCALE).
  let headerPsltscale: number | undefined;
  let headerMsltscale: number | undefined;
  let headerCannoscale: number | undefined;
  let headerClayer = '';
  // tekst-i-drejet-ucs-01: the current UCS (origin, X axis) of the file.
  let headerUcsOrg: { x?: number; y?: number } | undefined;
  let headerUcsXDir: { x?: number; y?: number } | undefined;
  let headerSavedAt: string | undefined;
  let headerUserI4: number | undefined;
  let headerUserI5: number | undefined;
  let headerLunits: number | undefined;
  let headerDimStyleName = '';
  let headerDimTol: number | undefined;
  let headerDimLim: number | undefined;
  let headerDimTp: number | undefined;
  let headerDimTm: number | undefined;
  let headerLuprec: number | undefined;
  const headerCustomProperties: Record<string, string> = {};
  let pendingCustomPropTag: string | null = null;
  let storedLayoutMeta: StoredLayoutMeta | null = null;
  const blocks: Record<string, BlockDefinition> = {};
  const blockMeasurements = new Map<DimensionEntity, number>();
  // Registered application names (APPID table): tells files of older Desk2D from today's (MTEXT spacing).
  const registeredApps = new Set<string>();
  let entities: CadEntity[] = [];
  const auxiliaryHandles = new Set<string>();
  const primaryPaperEntities: CadEntity[] = [];
  const primaryPaperViewports: RawDxfViewport[] = [];
  const paperByBlockName = new Map<string, CadEntity[]>();
  const viewportsByBlockName = new Map<string, RawDxfViewport[]>();
  const ac1004PaperByIdx = new Map<number, CadEntity[]>();
  const blockRecordHandleToName = new Map<string, string>();
  // grupper-lagtilstande-gem-01: dictionaries, GROUP and XRECORD objects and linetype handles, for groups and layer states.
  const ltypeHandleToName = new Map<string, string>();
  const ltypePatterns: Record<string, number[]> = {};
  const ltypeDefinitions: Record<string, LinetypeDefinition> = {};
  // linjetyper-bevares-01: a complex linetype's elements as the file wrote them, with the STYLE handles they point to,
  // resolved once all tables are read (STYLE usually comes after LTYPE).
  const ltypeComplexRaw = new Map<string, DxfRawPair[]>();
  const styleRecordsByHandle = new Map<string, LinetypeStyleRecord>();
  // Its extension dictionary, and the round-trip XRECORDs an older version keeps the newer element flags in.
  const ltypeXdicts = new Map<string, string>();
  const ltypeRoundtrip2011 = new Map<string, string>();
  const objectDicts = new Map<string, Array<[string, string]>>();
  const objectGroups = new Map<string, { description: string; unnamed: boolean; selectable: boolean; handles: string[] }>();
  const objectXrecords = new Map<string, DxfPair[]>();
  // blok-beskaering-01: block clips (ACAD_FILTER → SPATIAL → SPATIAL_FILTER), the owners of dictionaries and the
  // XRECORDs of inverted clips, to find each clip's INSERT.
  const clipObjects = { filters: [] as FileSpatialFilter[], dicts: new Map<string, { owner: string; entries: Array<[string, string]> }>(),
    xrecords: new Map<string, { owner: string; data: Array<{ code: number; value: unknown }> }>() };
  // maal-paa-valgt-lag-01: drawing variables kept as DICTIONARYVAR objects (DIMLAYER), by handle.
  const objectDictVars = new Map<string, string>();
  // maal-kobling-dxf-dwg-01: the DIMASSOC objects (associative dimensions), by the handle of their dimension.
  let showMaskFrame = true;
  const objectDimAssocs: Array<{ dimension: string; assoc: FileDimAssoc }> = [];
  // billede-i-dxf-01: IMAGEDEF objects by handle: the picture file each IMAGE links to.
  const objectImageDefs = new Map<string, { file: string }>();
  // TABLESTYLE data cell text height (group 140) by object handle, plus pending ACAD_TABLE entities lacking explicit group 140.
  const objectTableStyleHeights = new Map<string, number>();
  const patterns: NonNullable<CadDocument['customHatchPatterns']> = [];
  const hatchLinks = new Map<string, string[][]>();
  const tableStyleRefs = new Map<TableEntity, { styleHandle?: string; blockName?: string }>();
  const blockPinsByName = new Map<string, NonNullable<BlockDefinition['connectionPins']>>();
  const blockUnitsByName = new Map<string, NonNullable<BlockDefinition['units']>>();
  const nativeLayouts: NativeDxfLayoutRecord[] = [];
  const skipped = { count: 0, types: new Set<string>() };
  const replaced = emptyOpenReplacements();
  const docBudget = createDxfExpansionBudget();

  /** BLOCK being read; its body may arrive in several chunks when a very large block spans section parts. */
  interface OpenDxfBlock {
    name: string;
    upper: string;
    bx: number;
    by: number;
    layoutChunks: string[];
    attDefs: NonNullable<BlockDefinition['attDefs']>;
    entities: CadEntity[];
    /** BLOCK group 70 and group 1 (the path of an external reference). */
    flags?: number;
    xrefPath?: string;
  }
  let openBlock: OpenDxfBlock | null = null;
  // *X anonymous blocks can be referenced by INSERT, unlike generated *D dimension graphics.
  const isRegularDxfBlock = (b: OpenDxfBlock): boolean =>
    Boolean(b.name) && b.upper !== '*MODEL_SPACE' && !b.upper.startsWith('*D');
  /** Read one chunk of a block body (chunks split only between top-level entities). */
  const feedDxfBlockBody = (b: OpenDxfBlock, blkSlice: DxfPair[]): void => {
    if (b.upper === '*F2D_LYT') {
      // AC1004 DWG layout metadata block (chunked TEXT records carrying FREE2DCAD_LAYOUTS_B64:<b64>)
      let bi = 0;
      while (bi < blkSlice.length) {
        if (blkSlice[bi].code === 0 && blkSlice[bi].value.toUpperCase() === 'TEXT') {
          bi++;
          while (bi < blkSlice.length && blkSlice[bi].code !== 0) {
            if (blkSlice[bi].code === 1) b.layoutChunks.push(blkSlice[bi].value);
            bi++;
          }
        } else {
          bi++;
        }
      }
    } else if (b.upper === '*PAPER_SPACE' || /^\*PAPER_SPACE(\d+)$/.test(b.upper)) {
      // Additional layouts store their paper entities in BLOCKS, including child records.
      for (const pair of blkSlice) addAuxiliaryHandle(auxiliaryHandles, pair);
      const blkVps: RawDxfViewport[] = [];
      const pEnts = parseEntitySequence(blkSlice, { viewportsOut: blkVps, budget: docBudget, replaced, freeAttDefs: true, entityCtx: { tableStyleRefs, hatchLinks, patterns } });
      if (pEnts.length > 0) {
        const prev = paperByBlockName.get(b.upper) ?? [];
        for (let k = 0; k < pEnts.length; k++) prev.push(pEnts[k]);
        paperByBlockName.set(b.upper, prev);
      }
      if (blkVps.length > 0) {
        const prevVps = viewportsByBlockName.get(b.upper) ?? [];
        for (let k = 0; k < blkVps.length; k++) prevVps.push(blkVps[k]);
        viewportsByBlockName.set(b.upper, prevVps);
      }
    } else if (/^\*P(\d+)$/.test(b.upper)) {
      for (const pair of blkSlice) addAuxiliaryHandle(auxiliaryHandles, pair);
      const m = /^\*P(\d+)$/.exec(b.upper);
      const lIdx = m ? parseInt(m[1], 10) : 0;
      const pEnts = parseEntitySequence(blkSlice, { budget: docBudget, replaced, entityCtx: { tableStyleRefs, hatchLinks, patterns } });
      if (pEnts.length > 0) {
        const prev = ac1004PaperByIdx.get(lIdx) ?? [];
        for (let k = 0; k < pEnts.length; k++) prev.push(pEnts[k]);
        ac1004PaperByIdx.set(lIdx, prev);
      }
    } else if (isRegularDxfBlock(b) && !RESERVED_OBJECT_KEYS.has(b.name)) {
      // Extract ATTDEF records inside the block definition into `attDefs`
      collectDxfBlockAttDefs(blkSlice, b.bx, b.by, b.attDefs);
      // Count unsupported objects inside blocks too: a re-written file would silently lose them.
      const blkEntities = parseEntitySequence(blkSlice, { blockMeasurements, budget: docBudget, skipped, replaced, entityCtx: { tableStyleRefs, hatchLinks, patterns } });
      for (let k = 0; k < blkEntities.length; k++) b.entities.push(blkEntities[k]);
    }
  };
  /** Finish a block at its ENDBLK (or at the end of the BLOCKS section). */
  const finishDxfBlock = (b: OpenDxfBlock): void => {
    if (b.upper === '*F2D_LYT') {
      const joined = b.layoutChunks.join('');
      if (joined.startsWith('FREE2DCAD_LAYOUTS_B64:')) {
        try {
          const parsed = JSON.parse(decodeBase64Utf8(joined.slice('FREE2DCAD_LAYOUTS_B64:'.length).trim()));
          if (parsed && Array.isArray(parsed.layouts) && parsed.layouts.length > 0) {
            storedLayoutMeta = parsed;
          }
        } catch {
          // Ignore malformed block metadata
        }
      }
    } else if (
      isRegularDxfBlock(b) &&
      !/^\*PAPER_SPACE(\d+)?$/.test(b.upper) &&
      !/^\*P(\d+)$/.test(b.upper) &&
      !RESERVED_OBJECT_KEYS.has(b.name) &&
      (b.entities.length > 0 || b.attDefs.length > 0 || !b.upper.startsWith('*'))
    ) {
      blocks[b.name] = {
        name: b.name,
        basePoint: { x: b.bx, y: b.by },
        entities: b.entities,
        ...(b.attDefs.length > 0 ? { attDefs: b.attDefs } : {}),
        ...((b.flags ?? 0) & 4 && b.xrefPath ? { xref: { path: b.xrefPath, ...((b.flags ?? 0) & 8 ? { overlay: true } : {}) } } : {}),
      };
      // Opening says which external files are not shown, by file name only (gns-lag-blokke-01).
      if ((b.flags ?? 0) & 4 && b.xrefPath) (replaced.xrefs ??= []).push(b.xrefPath.split(/[\\/]/).pop() || b.xrefPath);
    }
  };

  // Read current and legacy layout metadata from top-level group 999 comments (last valid one wins;
  // a `*F2D_LYT` block still takes priority, as before).
  const commentLayoutMeta: { value: StoredLayoutMeta | null } = { value: null };
  reader.onComment = (value) => {
    const tag = /^(DESK2D_LAYOUTS_B64|FREE2DCAD_LAYOUTS_B64|FREE2DCAD_LAYOUTS):/.exec(value)?.[0];
    if (!tag) return;
    try {
      const payload = value.slice(tag.length);
      const parsed = JSON.parse(tag.endsWith('_B64:') ? decodeBase64Utf8(payload.trim()) : decodeAutoCadText(payload));
      if (parsed && Array.isArray(parsed.layouts) && parsed.layouts.length > 0) {
        commentLayoutMeta.value = parsed;
      }
    } catch {
      // Ignore malformed comment metadata.
    }
  };

  for (const { name: secName, pairs: secPairs, first: firstPart, last: lastPart } of iterateDxfSectionParts(reader, partPairs)) {
    {
      if (secName === 'HEADER') {
        for (let k = 0; k < secPairs.length - 1; k++) {
          if (secPairs[k].code !== 9) continue;
          const varName = secPairs[k].value.toUpperCase();
          if (varName !== '$CUSTOMPROPERTY' && varName !== '$CUSTOMPROPERTYTAG') {
            pendingCustomPropTag = null;
          }
          // Skip Autodesk DXF group 999 comment pairs that may legally appear between a variable name and its value
          let valIdx = k + 1;
          while (valIdx < secPairs.length && secPairs[valIdx].code === 999) valIdx++;
          if (valIdx >= secPairs.length || secPairs[valIdx].code === 9) {
            if (varName === '$CUSTOMPROPERTYTAG' || varName === '$CUSTOMPROPERTY') {
              pendingCustomPropTag = null;
            }
            continue;
          }
          const valStr = secPairs[valIdx].value;
          const valCode = secPairs[valIdx].code;
          if (varName === '$INSUNITS') {
            const codeNum = parseInt(valStr, 10);
            if (Number.isFinite(codeNum)) rawInsunits = codeNum;
            const u = unitFromInsunitsCode(codeNum);
            if (u) detectedUnits = u;
          } else if (varName === '$TDUPDATE') {
            const savedMs = julianDateToMs(parseFloat(valStr));
            if (savedMs !== null) headerSavedAt = new Date(savedMs).toISOString();
          } else if (varName === '$MEASUREMENT') {
            headerMeasurement = parseInt(valStr, 10);
          } else if (varName === '$CLAYER') {
            const ln = decodeDxfSymbolName(valStr.trim());
            if (ln) headerClayer = ln;
          } else if (varName === '$UCSORG' || varName === '$UCSXDIR') {
            const pt: { x?: number; y?: number } = {};
            for (let q = valIdx; q < secPairs.length && secPairs[q].code !== 9; q++) {
              const n = parseFloat(secPairs[q].value);
              if (secPairs[q].code === 10 && Number.isFinite(n)) pt.x = n;
              else if (secPairs[q].code === 20 && Number.isFinite(n)) pt.y = n;
            }
            if (varName === '$UCSORG') headerUcsOrg = pt;
            else headerUcsXDir = pt;
          } else if (varName === '$PDMODE') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v)) headerSettingsPatch.pdmode = Math.max(0, Math.min(100, v));
          } else if (varName === '$USERI4') {
            headerUserI4 = parseInt(valStr, 10);
          } else if (varName === '$USERI5') {
            headerUserI5 = parseInt(valStr, 10);
          } else if (varName === '$LUNITS') {
            headerLunits = parseInt(valStr, 10);
          } else if (varName === '$PSLTSCALE') {
            headerPsltscale = parseInt(valStr, 10);
          } else if (varName === '$MSLTSCALE') {
            headerMsltscale = parseInt(valStr, 10);
          } else if (varName === '$CANNOSCALE') {
            headerCannoscale = annotationScaleRatio(valStr);
          } else if (varName === '$LTSCALE') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v > 0) headerSettingsPatch.ltscale = Math.min(1e6, v);
          } else if (varName === '$TEXTSIZE') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v > 0) headerSettingsPatch.textHeight = Math.min(1e9, v);
          } else if (varName === '$FILLETRAD') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerSettingsPatch.filletRadius = v;
          } else if (varName === '$CHAMFERA') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerSettingsPatch.chamferDist1 = v;
          } else if (varName === '$CHAMFERB') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerSettingsPatch.chamferDist2 = v;
          } else if (varName === '$PDSIZE') {
            const v = parseFloat(valStr);
            if (v > 0) headerSettingsPatch.pdsize = v;
          } else if (varName === '$DIMSTYLE') {
            const nm = decodeDxfSymbolName(valStr.trim());
            if (nm) {
              headerDimStyleName = nm;
              headerDimPatch.name = nm;
            }
          } else if (varName === '$DIMTXT') {
            const v = parseFloat(valStr);
            if (v > 0) headerDimPatch.textHeight = v;
          } else if (varName === '$DIMASZ') {
            const v = parseFloat(valStr);
            if (v > 0) headerDimPatch.arrowSize = v;
          } else if (varName === '$DIMSCALE') {
            const v = parseFloat(valStr);
            if (v > 0) headerDimPatch.scale = v;
          } else if (varName === '$DIMDEC') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 0 && v <= 8) headerDimPatch.precision = v;
          } else if (varName === '$LUPREC') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 0 && v <= 8) {
              headerLuprec = v;
              headerSettingsPatch.precision = v;
            }
          } else if (varName === '$DIMEXO') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerDimPatch.extOffset = v;
          } else if (varName === '$DIMEXE') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerDimPatch.extExtend = v;
          } else if (varName === '$DIMTMOVE' || varName === '$DIMATFIT' || varName === '$DIMTIX' || varName === '$DIMTOFL') {
            // What moves out without room, and with a moved value (maal-tekst-udenfor-01).
            // These are the settings for the next dimension: dimensions already drawn follow their style,
            // so they count only when the file has no DIMSTYLE table.
            const field = ({ $DIMTMOVE: 'textMove', $DIMATFIT: 'fit', $DIMTIX: 'textInside', $DIMTOFL: 'lineInside' } as const)[varName];
            const v = dimFitStyleValue(field, valStr.trim());
            if (v !== undefined) (headerFitPatch as Record<string, unknown>)[field] = v;
          } else if (varName === '$DIMDLI') {
            // Baseline spacing, kept as written so a save gives it back unchanged (maal-ucs-og-stabling-01)
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerDimPatch.lineIncrement = v;
          } else if (varName === '$DIMLFAC') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && Math.abs(v) > 1e-9) headerDimPatch.linearFactor = v;
          } else if (varName === '$DIMRND') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v) && v >= 0) headerDimPatch.roundOff = v;
          } else if (varName === '$DIMFRAC') {
            const v = Number(valStr);
            if (v === 0 || v === 1 || v === 2) headerDimPatch.fractionFormat = v;
          } else if (varName === '$DIMLUNIT') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 1 && v <= 6) headerDimPatch.unitFormat = v;
          } else if (varName === '$DIMZIN') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 0) headerDimPatch.zeroSuppression = v;
          } else if (varName === '$DIMDSEP') {
            const sep = dimDecimalSeparatorFromFile(valStr);
            if (sep) headerDimPatch.decimalSeparator = sep;
          } else if (varName === '$DIMTSZ') {
            const v = parseFloat(valStr);
            if (v > 0) headerDimPatch.tickStyle = 'archtick';
          } else if (varName === '$DIMBLK') {
            const blk = valStr.toUpperCase();
            if (blk.includes('DOT')) headerDimPatch.tickStyle = 'dot';
            else if (blk.includes('TICK') || blk.includes('OBLIQUE')) headerDimPatch.tickStyle = 'archtick';
          } else if (varName === '$DIMPOST') {
            const trimmed = decodeAutoCadText(valStr).trim();
            if (trimmed && trimmed !== '.') {
              const idx = trimmed.indexOf('<>');
              const suf = idx >= 0 ? trimmed.slice(idx + 2).trim() : trimmed;
              if (suf) headerDimPatch.unitSuffix = suf;
            }
          } else if (varName === '$DIMTOL') {
            headerDimTol = parseInt(valStr, 10) || 0;
          } else if (varName === '$DIMLIM') {
            headerDimLim = parseInt(valStr, 10) || 0;
          } else if (varName === '$DIMTP') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v)) headerDimTp = v;
          } else if (varName === '$DIMTM') {
            const v = parseFloat(valStr);
            if (Number.isFinite(v)) headerDimTm = v;
          } else if (varName === '$DIMALT') {
            headerDimPatch.altUnits = parseInt(valStr, 10) === 1;
          } else if (varName === '$DIMALTF') {
            const v = parseFloat(valStr);
            if (v > 0) headerDimPatch.altScale = v;
          } else if (varName === '$DIMAPOST') {
            applyParsedDimAltPost(headerDimPatch, decodeAutoCadText(valStr), true);
          } else if (varName === '$DIMTDEC') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 0 && v <= 8) headerDimPatch.tolerancePrecision = v;
          } else if (varName === '$DIMALTD') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 0 && v <= 8) headerDimPatch.altPrecision = v;
          } else if (varName === '$DIMAUNIT') {
            const v = parseInt(valStr, 10);
            if (v === 1 || v === 2 || v === 3) headerDimPatch.angularUnitFormat = v;
          } else if (varName === '$DIMADEC') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= -1 && v <= 8) headerDimPatch.angularPrecision = v;
          } else if (varName === '$DIMAZIN') {
            const v = parseInt(valStr, 10);
            if (Number.isFinite(v) && v >= 1 && v <= 3) headerDimPatch.angularZeroSuppression = v;
          } else if (varName === '$CUSTOMPROPERTYTAG') {
            if (valCode === 1 || valCode === 3) {
              const tag = decodeDxfSymbolName(valStr).trim().slice(0, 256);
              pendingCustomPropTag =
                tag && tag !== '__proto__' && tag !== 'constructor' && tag !== 'prototype' && !(tag in Object.prototype)
                  ? tag
                  : null;
            } else {
              pendingCustomPropTag = null;
            }
          } else if (varName === '$CUSTOMPROPERTY') {
            if (pendingCustomPropTag && (valCode === 1 || valCode === 3) && Object.keys(headerCustomProperties).length < 256) {
              headerCustomProperties[pendingCustomPropTag] = decodeDxfSymbolName(valStr).slice(0, 16384);
            }
            pendingCustomPropTag = null;
          }
        }
        if (headerDimLim === 1) {
          headerDimPatch.toleranceMode = 'limits';
        } else if (headerDimTol === 1) {
          const up = headerDimTp ?? 0;
          const lo = headerDimTm ?? up;
          headerDimPatch.toleranceMode = Math.abs(up - lo) < 1e-9 ? 'symmetrical' : 'deviation';
        } else if (headerDimLim === 0 && headerDimTol === 0) {
          headerDimPatch.toleranceMode = 'none';
        }
        if (headerDimTp !== undefined) headerDimPatch.toleranceUpper = headerDimTp;
        if (headerDimTm !== undefined) headerDimPatch.toleranceLower = headerDimTm;
      } else if (secName === 'TABLES') {
        const resolvedUnitsNow: CadUnit =
          detectedUnits ??
          (headerUserI4 === 0x4632 && headerUserI5 !== undefined ? unitFromInsunitsCode(headerUserI5) : null) ??
          (headerLunits === 3 || headerLunits === 4 ? 'in' : 'mm');
        let k = 0;
        while (k < secPairs.length) {
          if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'APPID') {
            k++;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 2) registeredApps.add(p.value.trim().toUpperCase());
            }
            continue;
          }
          if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'LAYER') {
            k++;
            let handle = '';
            let name = '';
            let aci = 7;
            let trueColor: number | undefined;
            let flags = 0;
            let lt: Exclude<LinetypeName, 'BYLAYER'> = 'CONTINUOUS';
            let ltRaw: string | undefined;
            let lw = 0.25;
            // linjetyper-bevares-01: Default (-3, or no 370 at all) is drawn as 0.25 mm and saved as Default, as in DWG.
            let lwDefault = true;
            let plotFlag = 1;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 5) handle = p.value.trim().toUpperCase();
              else if (p.code === 2) name = decodeDxfSymbolName(p.value);
              else if (p.code === 62) aci = parseInt(p.value, 10) || 7;
              else if (p.code === 420) trueColor = parseInt(p.value, 10);
              else if (p.code === 70) flags = parseInt(p.value, 10) || 0;
              else if (p.code === 290) plotFlag = parseInt(p.value, 10);
              else if (p.code === 6) {
                const parsed = parseLinetype(p.value, replaced, true);
                lt = parsed === 'BYLAYER' ? 'CONTINUOUS' : parsed;
                ltRaw = p.value;
              } else if (p.code === 370) {
                const w = parseInt(p.value, 10);
                lwDefault = !(w >= 0);
                if (w >= 0) lw = w / 100;
              }
            }
            if (name) {
              if (handle) layerHandleToName.set(handle, name);
              sourceLayerNames.add(name.toUpperCase());
              const layerHex = trueColor !== undefined ? dxfTrueColorToHex(trueColor) : aciToHex(Math.abs(aci));
              const absAci = Math.abs(aci);
              putTableRecord(layersMap, {
                name,
                color: layerHex,
                ...(absAci >= 1 && absAci <= 255 ? { colorAci: absAci } : {}),
                ...(trueColor !== undefined ? { sourceTrueColor: layerHex } : {}),
                linetype: lt,
                ...linetypeNameOf(ltRaw, lt),
                lineweight: lw,
                ...(lwDefault ? { lineweightDefault: true as const } : {}),
                visible: aci >= 0,
                frozen: (flags & 1) === 1,
                locked: (flags & 4) === 4,
                printable: plotFlag !== 0 && name.toUpperCase() !== 'DEFPOINTS',
              }, starterLayerKeys);
            }
          } else if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'LTYPE') {
            k++;
            let handle = '';
            let name = '';
            let description = '';
            let complex = false;
            const elements: number[] = [];
            const raw: DxfRawPair[] = [];
            let xdict = '';
            let inXdict = false;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 102) inXdict = p.value.trim().toUpperCase() === '{ACAD_XDICTIONARY';
              else if (inXdict && p.code === 360 && !xdict) xdict = normalizeObjectHandle(p.value);
              if (p.code === 5 && !handle) handle = normalizeObjectHandle(p.value);
              else if (p.code === 2) name = decodeDxfSymbolName(p.value);
              else if (p.code === 3) description = p.value;
              else if (p.code === 49) elements.push(parseFloat(p.value));
              else if (p.code === 74 && (parseInt(p.value, 10) & 6) !== 0) complex = true;
              if (LTYPE_ELEMENT_CODES.has(p.code)) raw.push([p.code, p.code === 340 ? normalizeObjectHandle(p.value) : p.value]);
            }
            if (handle && name) ltypeHandleToName.set(handle, name);
            // linjetype-skala-03: the file's own pattern lengths (drawing units), kept by the upper-case name.
            const pattern = cleanLinetypePattern(elements);
            const key = name.trim().toUpperCase();
            if (key && pattern) ltypePatterns[key] = pattern;
            // linjetyper-bevares-01: its spelling and description, and whether it has text or shapes.
            if (key && key !== 'BYLAYER' && key !== 'BYBLOCK') {
              const def: LinetypeDefinition = {
                ...(name.trim() !== key ? { name: name.trim() } : {}),
                ...(description ? { description } : {}),
                ...(complex ? { complex: {} } : {}),
              };
              if (Object.keys(def).length > 0) ltypeDefinitions[key] = def;
              if (complex) ltypeComplexRaw.set(key, raw);
              if (complex && xdict) ltypeXdicts.set(key, xdict);
            }
          } else if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'DIMSTYLE') {
            k++;
            const ds: DimStyle = createLegacyImportDimStyle(resolvedUnitsNow);
            let dsName = '';
            let dsTol = 0;
            let dsLim = 0;
            let dsTp: number | undefined;
            let dsTm: number | undefined;
            let dsTdec: number | undefined;
            let dsAltd: number | undefined;
            let dsAdec: number | undefined;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 2) dsName = decodeDxfSymbolName(p.value.trim());
              else if (p.code === 3) {
                applyParsedDimPost(ds, decodeAutoCadText(p.value));
              } else if (p.code === 4) {
                applyParsedDimAltPost(ds, decodeAutoCadText(p.value));
              } else if (p.code === 5) {
                const blk = p.value.toUpperCase();
                if (blk.includes('DOT')) ds.tickStyle = 'dot';
                else if (blk.includes('TICK') || blk.includes('OBLIQUE')) ds.tickStyle = 'archtick';
              } else if (p.code === 40) {
                const v = parseFloat(p.value);
                if (v > 0) ds.scale = v;
              } else if (p.code === 41) {
                const v = parseFloat(p.value);
                if (v > 0) ds.arrowSize = v;
              } else if (p.code === 42) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && v >= 0) ds.extOffset = v;
              } else if (p.code === 44) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && v >= 0) ds.extExtend = v;
              } else if (p.code === 43) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && v >= 0) ds.lineIncrement = v; // DIMDLI
              } else if (p.code === 45) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && v >= 0) ds.roundOff = v;
              } else if (p.code === 47) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v)) dsTp = v;
              } else if (p.code === 48) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v)) dsTm = v;
              } else if (p.code === 75 || p.code === 76) {
                // DIMSE1 / DIMSE2: extension line off (the extension arc of a radius or diameter, maal-hjaelpebue-01).
                // Only "off" is kept: missing means drawn, as every Desk2D style.
                if (parseInt(p.value, 10) === 1) ds[p.code === 75 ? 'suppressExt1' : 'suppressExt2'] = true;
              } else if (p.code === 71) {
                dsTol = parseInt(p.value, 10) || 0;
              } else if (p.code === 72) {
                dsLim = parseInt(p.value, 10) || 0;
              } else if (p.code === 78) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= 0) ds.zeroSuppression = v;
              } else if (p.code === 79) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= 1 && v <= 3) ds.angularZeroSuppression = v;
              } else if (p.code === 140) {
                const v = parseFloat(p.value);
                if (v > 0) ds.textHeight = v;
              } else if (p.code === 142) {
                const v = parseFloat(p.value);
                if (v > 0) ds.tickStyle = 'archtick';
              } else if (p.code === 143) {
                const v = parseFloat(p.value);
                if (v > 0) ds.altScale = v;
              } else if (p.code === 144) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && Math.abs(v) > 1e-9) ds.linearFactor = v;
              } else if (p.code === 170) {
                ds.altUnits = parseInt(p.value, 10) === 1;
              } else if (p.code === 171) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= 0 && v <= 8) dsAltd = v;
              } else if (p.code === 172 || p.code === 174 || p.code === 279 || p.code === 289) {
                const field = ({ 172: 'lineInside', 174: 'textInside', 279: 'textMove', 289: 'fit' } as const)[p.code];
                const v = dimFitStyleValue(field, p.value.trim());
                if (v !== undefined) (ds as unknown as Record<string, unknown>)[field] = v;
              } else if (p.code === 179) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= -1 && v <= 8) dsAdec = v;
              } else if (p.code === 271) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= 0 && v <= 8) ds.precision = v;
              } else if (p.code === 272) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= 0 && v <= 8) dsTdec = v;
              } else if (p.code === 275) {
                const v = parseInt(p.value, 10);
                if (v === 1 || v === 2 || v === 3) ds.angularUnitFormat = v;
              } else if (p.code === 276) {
                const v = Number(p.value);
                if (v === 0 || v === 1 || v === 2) ds.fractionFormat = v;
              } else if (p.code === 277) {
                const v = parseInt(p.value, 10);
                if (Number.isFinite(v) && v >= 1 && v <= 6) ds.unitFormat = v;
              } else if (p.code === 278) {
                const sep = dimDecimalSeparatorFromFile(p.value);
                // '.' is the default and is kept as no value of its own, as Desk2D writes it.
                if (sep === ',') ds.decimalSeparator = ',';
              }
            }
            if (dsName) {
              ds.name = dsName;
              if (dsLim === 1) ds.toleranceMode = 'limits';
              else if (dsTol === 1) {
                const up = dsTp ?? 0;
                const lo = dsTm ?? up;
                ds.toleranceMode = Math.abs(up - lo) < 1e-9 ? 'symmetrical' : 'deviation';
              }
              if (dsTp !== undefined) ds.toleranceUpper = dsTp;
              if (dsTm !== undefined) ds.toleranceLower = dsTm;
              if (dsTdec !== undefined && dsTdec !== ds.precision) ds.tolerancePrecision = dsTdec;
              if (dsAltd !== undefined && dsAltd !== ds.precision) ds.altPrecision = dsAltd;
              if (dsAdec !== undefined && dsAdec !== -1 && dsAdec !== Math.min(ds.precision, 2)) ds.angularPrecision = dsAdec;
              putTableRecord(dimStylesMap, ds);
            }
          } else if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'STYLE') {
            k++;
            let sHandle = '';
            const styleStart = k;
            let sName = '';
            let sHeight = 0;
            let sWf = 1;
            let sObl = 0;
            let sFlags = 0;
            let sFont = '';
            let sTtFamily = '';
            let sTtFlags = 0;
            let inAcadXdata = false;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 5) sHandle = p.value.trim().toUpperCase();
              else if (p.code === 2) sName = decodeDxfSymbolName(p.value.trim());
              else if (p.code === 40) sHeight = parseFloat(p.value) || 0;
              else if (p.code === 41) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && v > 0) sWf = v;
              } else if (p.code === 50) sObl = parseFloat(p.value) || 0;
              else if (p.code === 70) sFlags = parseInt(p.value, 10) || 0;
              else if (p.code === 3) sFont = decodeDxfSymbolName(p.value.trim());
              else if (p.code === 1001) inAcadXdata = p.value.trim().toUpperCase() === 'ACAD';
              else if (inAcadXdata && p.code === 1000 && !sTtFamily) sTtFamily = decodeDxfSymbolName(p.value.trim());
              else if (inAcadXdata && p.code === 1071) sTtFlags = parseInt(p.value, 10) || 0;
            }
            // linjetyper-bevares-01: the record as written, for a complex linetype that points to it (also a shape file).
            if (sHandle) {
              styleRecordsByHandle.set(normalizeObjectHandle(sHandle), {
                name: secPairs.slice(styleStart, k).find((p) => p.code === 2)?.value.trim() ?? '',
                pairs: secPairs.slice(styleStart, k).filter((p) => STYLE_RECORD_CODES.has(p.code) || p.code >= 1000).map((p) => [p.code, p.value] as DxfRawPair),
              });
            }
            // Skip SHX shape-file records (bit 1 in flags) and empty style names
            if (sName && (sFlags & 1) === 0) {
              if (sHandle) styleHandleToName.set(sHandle, sName);
              const fontMeta = inferTextStyleFontMeta(sFont, sTtFamily, sTtFlags);
              const strokeFont = /^ENGRAVE_/i.test(sName) ? shxFileToStrokeFont(sFont) : undefined;
              putTableRecord(textStylesMap, {
                name: sName,
                ...importedFont(sFont, sTtFamily, { ...fontMeta, strokeFont }),
                ...(strokeFont ? { strokeFont } : {}),
                fontFamily: fontMeta.fontFamily,
                height: sHeight > 0 ? sHeight : 0,
                widthFactor: sWf,
                obliqueDeg: sObl,
                bold: fontMeta.bold,
                italic: fontMeta.italic,
              }, starterStyleKeys);
            }
          } else if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'BLOCK_RECORD') {
            k++;
            let handle = '';
            let recName = '';
            const recStart = k;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 5) handle = p.value.trim().toUpperCase();
              else if (p.code === 2) recName = decodeDxfSymbolName(p.value.trim());
            }
            if (handle && recName) {
              blockRecordHandleToName.set(handle, recName.toUpperCase());
            }
            const data = recName ? blockDataStrings(secPairs.slice(recStart, k)) : undefined;
            const pins = data ? parseBlockPinsXdata(data) : undefined;
            if (pins) blockPinsByName.set(recName.toUpperCase(), pins);
            const ownUnit = data ? parseBlockUnitsXdata(data) : undefined;
            if (ownUnit) blockUnitsByName.set(recName.toUpperCase(), ownUnit);
          } else {
            k++;
          }
        }
      } else if (secName === 'BLOCKS') {
        // A block may span several parts (very large blocks are split between their entities), so the
        // block being read stays open across parts until its ENDBLK (or the end of the section).
        const n = secPairs.length;
        let k = 0;
        while (k < n) {
          if (!openBlock) {
            if (!(secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'BLOCK')) {
              k++;
              continue;
            }
            k++;
            let bName = '';
            let bx = 0, by = 0;
            let flags = 0;
            let xrefPath = '';
            while (k < n && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 2) bName = decodeDxfSymbolName(p.value);
              else if (p.code === 10) bx = parseFloat(p.value) || 0;
              else if (p.code === 20) by = parseFloat(p.value) || 0;
              else if (p.code === 70) flags = parseInt(p.value, 10) || 0;
              else if (p.code === 1) xrefPath = decodeDxfSymbolName(p.value.trim());
            }
            openBlock = { name: bName, upper: bName.toUpperCase(), bx, by, layoutChunks: [], attDefs: [], entities: [], flags, xrefPath };
          }
          const bodyStart = k;
          while (k < n && !(secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'ENDBLK')) {
            k++;
          }
          if (k > bodyStart) feedDxfBlockBody(openBlock, secPairs.slice(bodyStart, k));
          if (k < n) {
            finishDxfBlock(openBlock);
            openBlock = null;
          }
        }
        if (lastPart && openBlock) {
          finishDxfBlock(openBlock);
          openBlock = null;
        }
      } else if (secName === 'ENTITIES') {
        const entityCtx: ParseEntityCtx = {
          dimStyles: dimStylesMap,
          defaultDimStyle: { ...doc.dimStyle, ...headerDimPatch },
          styleHandles: styleHandleToName,
          budget: docBudget,
          tableStyleRefs, hatchLinks, patterns,
        };
        if (firstPart) entities = [];
        const partEntities = parseEntitySequence(secPairs, {
          paperOut: primaryPaperEntities,
          viewportsOut: primaryPaperViewports,
          skipped,
          auxiliaryHandles,
          entityCtx,
          budget: docBudget,
          replaced,
          freeAttDefs: true,
        });
        for (let k = 0; k < partEntities.length; k++) entities.push(partEntities[k]);
      } else if (secName === 'OBJECTS') {
        let k = 0;
        while (k < secPairs.length) {
          if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'WIPEOUTVARIABLES') {
            k++;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const pair = secPairs[k++];
              if (pair.code === 70) showMaskFrame = Number(pair.value) !== 0;
            }
            continue;
          }
          if (secPairs[k].code === 0 && secPairs[k].value.toUpperCase() === 'LAYOUT') {
            k++;
            let subclass = '';
            let layoutName = '';
            let tabOrder = nativeLayouts.length + 1;
            let plotW = 0;
            let plotH = 0;
            let plotPaperUnits: number | undefined;
            let plotScaleNum: number | undefined;
            let plotScaleDen: number | undefined;
            let plotRot = 0;
            let plotMedia = '';
            let minX = 0;
            let minY = 0;
            let maxX = 0;
            let maxY = 0;
            let blockRecHandle = '';
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 100) {
                subclass = p.value.trim();
              } else if (subclass === 'AcDbLayout') {
                if (p.code === 1) layoutName = decodeDxfSymbolName(p.value.trim());
                else if (p.code === 71) tabOrder = parseInt(p.value, 10) || 0;
                else if (p.code === 10) minX = parseFloat(p.value) || 0;
                else if (p.code === 20) minY = parseFloat(p.value) || 0;
                else if (p.code === 11) maxX = parseFloat(p.value) || 0;
                else if (p.code === 21) maxY = parseFloat(p.value) || 0;
                else if (p.code === 330) blockRecHandle = p.value.trim().toUpperCase();
              } else if (subclass === 'AcDbPlotSettings') {
                if (p.code === 4) plotMedia = p.value.trim();
                else if (p.code === 44) plotW = parseFloat(p.value) || 0;
                else if (p.code === 45) plotH = parseFloat(p.value) || 0;
                else if (p.code === 72) plotPaperUnits = parseInt(p.value, 10);
                else if (p.code === 142) plotScaleNum = parseFloat(p.value);
                else if (p.code === 143) plotScaleDen = parseFloat(p.value);
                else if (p.code === 73) plotRot = parseInt(p.value, 10) || 0;
              }
            }
            const blkNameUpper = blockRecordHandleToName.get(blockRecHandle) ?? '';
            const isModel =
              blkNameUpper === '*MODEL_SPACE' ||
              (layoutName.toUpperCase() === 'MODEL' && !blkNameUpper.startsWith('*PAPER_SPACE')) ||
              (tabOrder === 0 && !layoutName);
            if (!isModel && (layoutName || blockRecHandle)) {
              nativeLayouts.push({
                name: layoutName || `Layout ${nativeLayouts.length + 1}`,
                tabOrder,
                plotW,
                plotH,
                plotPaperUnits,
                plotScaleNum,
                plotScaleDen,
                plotRot,
                plotMedia,
                limW: Math.abs(maxX - minX),
                limH: Math.abs(maxY - minY),
                blockRecHandle,
              });
            }
          } else if (secPairs[k].code === 0 && secPairs[k].value.trim().toUpperCase() === 'TABLESTYLE') {
            k++;
            let handle = '';
            let seenSubclass = false;
            let inStyle = true;
            let dataTextHeight: number | undefined;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 5 && !handle) handle = normalizeObjectHandle(p.value);
              else if (p.code === 100) {
                seenSubclass = true;
                inStyle = p.value.trim() === 'AcDbTableStyle';
              } else if ((inStyle || !seenSubclass) && p.code === 140 && dataTextHeight === undefined) {
                const v = parseFloat(p.value);
                if (Number.isFinite(v) && v > 0) dataTextHeight = v;
              }
            }
            if (handle && dataTextHeight !== undefined) objectTableStyleHeights.set(handle, dataTextHeight);
          } else if (secPairs[k].code === 0 && secPairs[k].value.trim().toUpperCase() === 'IMAGEDEF') {
            // billede-i-dxf-01: the picture file an IMAGE links to.
            k++;
            let handle = '';
            let file = '';
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              if (p.code === 5 && !handle) handle = normalizeObjectHandle(p.value);
              else if (p.code === 1) file = decodeDxfSymbolName(p.value);
            }
            if (handle) objectImageDefs.set(handle, { file });
          } else if (secPairs[k].code === 0 && secPairs[k].value.trim().toUpperCase() === 'DIMASSOC') {
            k++;
            const start = k;
            while (k < secPairs.length && secPairs[k].code !== 0) k++;
            const read = readDxfDimAssoc(secPairs.slice(start, k));
            if (read) objectDimAssocs.push(read);
          } else if (secPairs[k].code === 0 && secPairs[k].value.trim().toUpperCase() === 'SPATIAL_FILTER') {
            k++;
            const start = k;
            while (k < secPairs.length && secPairs[k].code !== 0) k++;
            const read = readDxfSpatialFilter(secPairs.slice(start, k));
            if (read) clipObjects.filters.push(read);
          } else if (secPairs[k].code === 0 && secPairs[k].value.trim().toUpperCase() === 'DICTIONARYVAR') {
            k++;
            let handle = '';
            let value: string | null = null;
            for (; k < secPairs.length && secPairs[k].code !== 0; k++) {
              const p = secPairs[k];
              if (p.code === 5 && !handle) handle = normalizeObjectHandle(p.value);
              else if (p.code === 1 && value === null) value = p.value;
            }
            if (handle && value !== null) objectDictVars.set(handle, value);
          } else if (secPairs[k].code === 0 && ['DICTIONARY', 'GROUP', 'XRECORD'].includes(secPairs[k].value.toUpperCase())) {
            const kind = secPairs[k++].value.toUpperCase();
            let handle = '';
            let owner = '';
            const clipData: Array<{ code: number; value: unknown }> = [];
            let subclass = '';
            const entries: Array<[string, string]> = [];
            const group = { description: '', unnamed: false, selectable: true, handles: [] as string[] };
            const data: DxfPair[] = [];
            let entryName: string | null = null;
            let inGroup = false;
            let roundtrip: string[] | null = null;
            let inRoundtrip = false;
            while (k < secPairs.length && secPairs[k].code !== 0) {
              const p = secPairs[k++];
              // linjetyper-bevares-01: the newer linetype element flags an older version keeps for itself.
              if (kind === 'XRECORD' && p.code === 102) {
                inRoundtrip = p.value.trim() === 'ACAD_ROUNDTRIP_2011_LINETYPE';
                if (inRoundtrip) roundtrip = [];
              } else if (inRoundtrip && p.code === 310) roundtrip!.push(p.value.trim());
              else if (p.code !== 310) inRoundtrip = false;
              // An inverted clip's XRECORD marks its point lists with 102 ACAD_INVERTEDCLIP_ROUNDTRIP(_COMPARE).
              if (kind === 'XRECORD' && subclass === 'AcDbXrecord' && !inGroup) clipData.push(dxfClipDatum(p));
              if (p.code === 5 && !handle) handle = normalizeObjectHandle(p.value);
              else if (p.code === 102) inGroup = p.value.trim().startsWith('{');
              else if (p.code === 330 && !inGroup && !owner && !subclass) owner = normalizeObjectHandle(p.value);
              else if (p.code === 100) subclass = p.value.trim();
              else if (inGroup) continue;
              else if (kind === 'XRECORD' && subclass === 'AcDbXrecord') data.push(p);
              else if (kind === 'DICTIONARY' && p.code === 3) entryName = decodeDxfSymbolName(p.value);
              else if (kind === 'DICTIONARY' && (p.code === 350 || p.code === 360) && entryName !== null) {
                entries.push([entryName, normalizeObjectHandle(p.value)]);
                entryName = null;
              } else if (kind === 'GROUP' && subclass === 'AcDbGroup') {
                if (p.code === 300) group.description = decodeDxfSymbolName(p.value);
                else if (p.code === 70) group.unnamed = parseInt(p.value, 10) === 1;
                else if (p.code === 71) group.selectable = parseInt(p.value, 10) !== 0;
                else if (p.code === 340) group.handles.push(normalizeObjectHandle(p.value));
              }
            }
            if (handle) {
              if (kind === 'DICTIONARY') clipObjects.dicts.set(handle, { owner, entries });
              else if (kind === 'XRECORD' && clipData.some((d) => d.code === 102)) clipObjects.xrecords.set(handle, { owner, data: clipData });
              if (kind === 'DICTIONARY') objectDicts.set(handle, entries);
              else if (kind === 'GROUP') objectGroups.set(handle, group);
              else objectXrecords.set(handle, data);
              if (roundtrip?.length) ltypeRoundtrip2011.set(handle, roundtrip.join(''));
            }
          } else {
            k++;
          }
        }
      }
    }
    yield;
  }
  reader.onComment = null;
  if (reader.sectionCount === 0 || reader.endsecCount === 0) {
    throw new Error(`Failed to parse DXF "${fileName}": invalid or non-DXF content (missing SECTION/ENDSEC markers).`);
  }
  if (!reader.hasEof || reader.endsecCount < reader.sectionCount) {
    throw new Error(`Failed to parse DXF "${fileName}": truncated or corrupt DXF file (missing EOF or unclosed SECTION).`);
  }
  if (!storedLayoutMeta) storedLayoutMeta = commentLayoutMeta.value;

  // Merge ENTITIES `67=1` Paper Space records & native VIEWPORTs into canonical `*PAPER_SPACE` bucket
  if (primaryPaperEntities.length > 0) {
    const prev = paperByBlockName.get('*PAPER_SPACE') ?? [];
    paperByBlockName.set('*PAPER_SPACE', [...prev, ...primaryPaperEntities]);
  }
  if (primaryPaperViewports.length > 0) {
    const prev = viewportsByBlockName.get('*PAPER_SPACE') ?? [];
    viewportsByBlockName.set('*PAPER_SPACE', [...prev, ...primaryPaperViewports]);
  }

  // Rebuild unit-aware drafting settings & camera defaults from detected $INSUNITS (or AC1004 $USERI4/$USERI5 / $LUNITS / $MEASUREMENT)
  const finalUnits: CadUnit =
    detectedUnits ??
    (headerUserI4 === 0x4632 && headerUserI5 !== undefined ? unitFromInsunitsCode(headerUserI5) : null) ??
    (headerLunits === 3 || headerLunits === 4 ? 'in' : headerMeasurement === 0 ? 'in' : 'mm');
  const unitMm =
    finalUnits === 'in' ? 25.4 : finalUnits === 'ft' ? 304.8 : finalUnits === 'cm' ? 10 : finalUnits === 'm' ? 1000 : 1;
  for (const [key, xdict] of ltypeXdicts) {
    const rec = objectDicts.get(xdict)?.find(([n]) => n === 'ACAD_XREC_ROUNDTRIP')?.[1];
    const hex = rec ? ltypeRoundtrip2011.get(rec) : undefined;
    if (hex) ltypeComplexRaw.set(key, withRoundtripLinetypeFlags(ltypeComplexRaw.get(key)!, hex));
  }
  resolveComplexLinetypes(ltypeDefinitions, ltypeComplexRaw, styleRecordsByHandle);
  doc.settings = {
    ...createLegacyImportSettings(finalUnits),
    ...headerSettingsPatch,
    units: finalUnits,
    // Patterns of a DXF are drawing units (linetypeScale.ts).
    linetypeUnits: 'drawing',
    ...(Object.keys(ltypePatterns).length > 0 ? { linetypePatterns: ltypePatterns } : {}),
    ...(Object.keys(ltypeDefinitions).length > 0 ? { linetypeDefinitions: ltypeDefinitions } : {}),
    ...(headerPsltscale === 0 ? { psltscale: false } : {}),
    ...(headerMsltscale === 1 && headerCannoscale !== undefined && Math.abs(headerCannoscale - 1) > 1e-9
      ? { linetypeModelScale: headerCannoscale }
      : {}),
  };
  doc.camera.zoom =
    finalUnits === 'in' ? 40 : finalUnits === 'ft' ? 30 : finalUnits === 'm' ? 80 : finalUnits === 'cm' ? 15 : 2.0;

  const convertRawViewports = (rawList: RawDxfViewport[] | undefined, paperScaleToMm = 1): PaperViewport[] => {
    if (!rawList || rawList.length === 0) return [];
    const out: PaperViewport[] = [];
    for (const rv of rawList) {
      // Skip Paper Space overall viewport (ID === 1) and turned-off or degenerate viewports
      if (rv.id === 1 || rv.status === 0 || (rv.statusFlags & 131072) !== 0) continue;
      if (rv.width <= 1e-4 || rv.height <= 1e-4) continue;
      const wMm = rv.width * paperScaleToMm;
      const hMm = rv.height * paperScaleToMm;
      const xMm = rv.centerX * paperScaleToMm - wMm * 0.5;
      const yMm = rv.centerY * paperScaleToMm - hMm * 0.5;
      let scale = 0;
      if (rv.viewHeight > 1e-6) {
        const rawScale = (rv.viewHeight * unitMm) / hMm;
        const nearestInt = Math.round(rawScale);
        scale = Math.abs(rawScale - nearestInt) < 1e-3 && nearestInt > 0 ? nearestInt : Number(rawScale.toFixed(4));
      }
      const frozenSet = new Set<string>(rv.frozenLayerNames);
      for (const lh of rv.frozenLayerHandles) {
        const nm = layerHandleToName.get(lh);
        if (nm) frozenSet.add(nm);
      }
      const twistRad = normalizeViewportTwistRad((rv.viewTwistDeg * Math.PI) / 180);
      const centerWcs = viewportDcsToWcsCenter(
        { x: rv.targetX, y: rv.targetY },
        { x: rv.dispCenterX, y: rv.dispCenterY },
        twistRad,
      );
      out.push({
        id: createId(),
        x: Number(xMm.toFixed(3)),
        y: Number(yMm.toFixed(3)),
        width: Number(wMm.toFixed(3)),
        height: Number(hMm.toFixed(3)),
        camera: { x: centerWcs.x, y: centerWcs.y, zoom: 1 },
        scale,
        ...(twistRad !== 0 ? { viewTwistAngle: twistRad } : {}),
        locked: (rv.statusFlags & 16384) !== 0,
        frozenLayers: Array.from(frozenSet),
        ...(rv.layer && rv.layer !== '0' ? { layer: rv.layer } : {}),
      });
    }
    return out;
  };

  // Restore custom layout sheets & Paper Space entities cleanly (3-tier priority:
  // 1) Free2dCad comment metadata, 2) Native AutoCAD OBJECTS/LAYOUT table, 3) External *Paper_Space* block separation)
  const makeDefaultSheet = (index: number, sheetName?: string, paperW = 420, paperH = 297): LayoutConfig => {
    const inferred = inferPaperSizeFromMm(paperW, paperH);
    return {
      id: `layout-${index + 1}`,
      name: sheetName || `Layout ${index + 1} (${inferred.paperSize})`,
      paperSize: inferred.paperSize,
      orientation: inferred.orientation,
      scale: 0,
      monochrome: false,
      showTitleBlock: true,
      title: doc.name,
      autoTitle: doc.name,
      // No demo title-block text on imported sheets (the user fills in their own).
      author: '',
      drawingNumber: '',
      revision: '',
      paperEntities: [],
    };
  };

  const paperToMm = new Map<LayoutConfig, number>();
  if (storedLayoutMeta?.layouts && storedLayoutMeta.layouts.length > 0) {
    doc.layouts = storedLayoutMeta.layouts.map((l, idx) => {
      const keepDefault = (l.title ?? '').trim() === 'UNTITLED DRAWING';
      const hasUserTitle = isStoredUserSheetTitle(l.title, l.autoTitle);
      return {
        ...l,
        id: l.id || `layout-${idx + 1}`,
        title: keepDefault || hasUserTitle ? l.title : doc.name,
        ...(keepDefault || hasUserTitle ? { autoTitle: l.autoTitle === '' ? '' : undefined } : { autoTitle: doc.name }),
        paperEntities: [],
        ...(l.viewports
          ? {
              viewports: l.viewports.map((vp) => {
                const twistRad = normalizeViewportTwistRad(vp.viewTwistAngle);
                const { viewTwistAngle: _t, ...restVp } = cleanViewportBorderFields(vp);
                return twistRad !== 0 ? { ...restVp, viewTwistAngle: twistRad } : restVp;
              }),
            }
          : {}),
      };
    });
    const reqPrimary =
      storedLayoutMeta.primaryLayoutIdx !== undefined &&
      storedLayoutMeta.primaryLayoutIdx >= 0 &&
      storedLayoutMeta.primaryLayoutIdx < doc.layouts.length
        ? storedLayoutMeta.primaryLayoutIdx
        : 0;
    if (
      Array.isArray(storedLayoutMeta.paperBlockNames) &&
      storedLayoutMeta.paperBlockNames.length === doc.layouts.length
    ) {
      for (let li = 0; li < doc.layouts.length; li++) {
        const blkKey = String(storedLayoutMeta.paperBlockNames[li] || '').toUpperCase();
        const pEnts = paperByBlockName.get(blkKey);
        if (pEnts && pEnts.length > 0) {
          doc.layouts[li].paperEntities = [...pEnts];
        }
      }
    } else {
      const primEnts = paperByBlockName.get('*PAPER_SPACE');
      if (primEnts && primEnts.length > 0 && doc.layouts[reqPrimary]) {
        doc.layouts[reqPrimary].paperEntities = [...primEnts];
      }
      for (const [blkName, pEnts] of paperByBlockName.entries()) {
        if (blkName === '*PAPER_SPACE') continue;
        const m = /^\*PAPER_SPACE(\d+)$/.exec(blkName);
        if (!m) continue;
        const idx = parseInt(m[1], 10);
        // Legacy Free2dCad DXFs wrote *Paper_Space{layoutIdx} directly while AutoCAD uses *Paper_Space0 for sheet 2
        const targetIdx = idx === reqPrimary ? idx + 1 : idx;
        while (doc.layouts.length <= targetIdx) {
          doc.layouts.push(makeDefaultSheet(doc.layouts.length));
        }
        doc.layouts[targetIdx].paperEntities = [...(doc.layouts[targetIdx].paperEntities ?? []), ...pEnts];
      }
    }
    for (const [lIdx, pEnts] of ac1004PaperByIdx.entries()) {
      while (doc.layouts.length <= lIdx) {
        doc.layouts.push(makeDefaultSheet(doc.layouts.length));
      }
      doc.layouts[lIdx].paperEntities = [...(doc.layouts[lIdx].paperEntities ?? []), ...pEnts];
    }
  } else if (nativeLayouts.length > 0) {
    const ordered = [...nativeLayouts].sort((a, b) => a.tabOrder - b.tabOrder);
    doc.layouts = ordered.map((nl, idx) => {
      // Autodesk AcDbPlotSettings: `44/45` are physical media width/height in mm; `73` rotates 90°/270° CCW (swapping W/H).
      // Prefer physical `44/45` + `73` over `10/20..11/21` layout limits (which may be in inches or default 12x9)!
      let w = 420;
      let h = 297;
      // toast-over-gembanner-01 (S4): no paper size, but the file still names the paper: keep that paper.
      const media = nl.plotW > 10 && nl.plotH > 10 ? null : paperFromMediaName(nl.plotMedia);
      const plotW = media ? media.w : nl.plotW;
      const plotH = media ? media.h : nl.plotH;
      if (plotW > 10 && plotH > 10) {
        const swap = nl.plotRot === 1 || nl.plotRot === 3;
        w = swap ? plotH : plotW;
        h = swap ? plotW : plotH;
      } else if (nl.limW > 1 && nl.limH > 1) {
        const isInchLimits =
          nl.plotPaperUnits === 0 ||
          (nl.plotPaperUnits === undefined && finalUnits === 'in' && Math.max(nl.limW, nl.limH) <= 60);
        const factor = isInchLimits ? 25.4 : 1;
        w = nl.limW * factor;
        h = nl.limH * factor;
      }
      const sheet = makeDefaultSheet(idx, nl.name, w, h);
      // The file gives no paper for this sheet: it keeps the guessed size, and the open says so.
      if (!(plotW > 10 && plotH > 10)) noteGuessedSheetPaper(doc, sheet.name);
      const blkNameUpper = blockRecordHandleToName.get(nl.blockRecHandle) ?? '';
      const pEnts = blkNameUpper ? paperByBlockName.get(blkNameUpper) : undefined;
      // ark-tommer-forkert-01: objects, viewports and sheet size in the same unit (mm).
      const fromPlot = plotW > 10 && plotH > 10;
      const sheetUnitMm = paperUnitMm({ plotPaperUnits: nl.plotPaperUnits, scaleNum: nl.plotScaleNum, scaleDen: nl.plotScaleDen, paperW: fromPlot ? w : 0, paperH: fromPlot ? h : 0, limW: nl.limW, limH: nl.limH });
      if (pEnts && pEnts.length > 0) {
        sheet.paperEntities = [...pEnts];
        // Converted once the dimension styles are known (below).
        paperToMm.set(sheet, sheetUnitMm);
      }
      const nativeVps = blkNameUpper ? convertRawViewports(viewportsByBlockName.get(blkNameUpper), sheetUnitMm) : [];
      if (nativeVps.length > 0) {
        sheet.viewports = nativeVps;
      }
      return sheet;
    });
  } else {
    doc.layouts = [];
    // External DXF without OBJECTS/LAYOUT or comment metadata: order `*Paper_Space` first, then numeric `*Paper_Space{N}`
    // sequentially so sparse/large suffixes (e.g. `*Paper_Space999`) never allocate hundreds of empty sheets!
    const allPaperBlkNames = new Set<string>([
      ...Array.from(paperByBlockName.entries()).filter(([, pEnts]) => pEnts.length > 0).map(([k]) => k),
      ...Array.from(viewportsByBlockName.entries())
        .filter(([, vps]) => convertRawViewports(vps).length > 0)
        .map(([k]) => k),
    ]);
    const nonEmptyPaperKeys = Array.from(allPaperBlkNames).sort((a, b) => {
      if (a === '*PAPER_SPACE') return -1;
      if (b === '*PAPER_SPACE') return 1;
      const na = parseInt(/^\*PAPER_SPACE(\d+)$/.exec(a)?.[1] ?? '0', 10);
      const nb = parseInt(/^\*PAPER_SPACE(\d+)$/.exec(b)?.[1] ?? '0', 10);
      return na - nb;
    });
    let nextExtraSlot = 1;
    for (const blkName of nonEmptyPaperKeys) {
      const targetIdx = blkName === '*PAPER_SPACE' ? 0 : nextExtraSlot++;
      while (doc.layouts.length <= targetIdx) {
        doc.layouts.push(makeDefaultSheet(doc.layouts.length));
      }
      const pEnts = paperByBlockName.get(blkName);
      if (pEnts && pEnts.length > 0) {
        doc.layouts[targetIdx].paperEntities = [...(doc.layouts[targetIdx].paperEntities ?? []), ...pEnts];
      }
      const nativeVps = convertRawViewports(viewportsByBlockName.get(blkName));
      if (nativeVps.length > 0) {
        doc.layouts[targetIdx].viewports = nativeVps;
      }
    }
    const sortedAc1004 = Array.from(ac1004PaperByIdx.entries())
      .filter(([, pEnts]) => pEnts.length > 0)
      .sort(([a], [b]) => a - b);
    for (const [lIdx, pEnts] of sortedAc1004) {
      const targetIdx = Math.min(lIdx, Math.max(doc.layouts.length, 64));
      while (doc.layouts.length <= targetIdx) {
        doc.layouts.push(makeDefaultSheet(doc.layouts.length));
      }
      doc.layouts[targetIdx].paperEntities = [...(doc.layouts[targetIdx].paperEntities ?? []), ...pEnts];
    }
  }

  // Ensure every layer referenced by a Model Space or Paper Space entity exists
  for (const list of [entities, ...doc.layouts.map(l => l.paperEntities ?? [])]) {
    for (let i = 0; i < list.length; i++) {
      if (i && i % 8192 === 0) yield;
      const e = list[i];
      const key = e.layer.toUpperCase();
      sourceLayerNames.add(key);
      if (layersMap.has(key)) continue;
      layersMap.set(key, {
        name: e.layer,
        color: '#e6edf3',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });
    }
  }

  // Reconcile parsed DIMSTYLE table records and HEADER dimension overrides
  // (Pre-R13 AC1004/AC1009 files store dimension decimal precision in $LUPREC when $DIMDEC and DIMSTYLE are absent)
  if (headerDimPatch.precision === undefined && headerLuprec !== undefined && dimStylesMap.size === 0) {
    headerDimPatch.precision = headerLuprec;
  }
  if (dimStylesMap.size === 0) Object.assign(headerDimPatch, headerFitPatch);
  const hasDimStyles = dimStylesMap.size > 0;
  const defaultUnitDim = createLegacyImportDimStyle(finalUnits);
  const baseActive =
    getTableRecord(dimStylesMap, headerDimStyleName || defaultUnitDim.name || 'ISO-25') ??
    (dimStylesMap.size > 0 && !headerDimStyleName ? Array.from(dimStylesMap.values())[0] : undefined) ??
    defaultUnitDim;
  // DIMDSEP the active style's own record carries (absent in DXF = '.'), before the header value is applied.
  const activeRecordSep = baseActive === defaultUnitDim ? headerDimPatch.decimalSeparator : baseActive.decimalSeparator;
  doc.dimStyle = { ...baseActive, ...headerDimPatch };
  if (doc.dimStyle.dimPost === undefined) delete doc.dimStyle.dimPost;
  if (doc.dimStyle.altPost === undefined) delete doc.dimStyle.altPost;
  if (doc.dimStyle.altSuffix === undefined) delete doc.dimStyle.altSuffix;
  // Match the style table's implicit defaults. A header repeating them must not pin automatic precision.
  if (doc.dimStyle.angularPrecision === Math.min(doc.dimStyle.precision, 2)) delete doc.dimStyle.angularPrecision;
  if (doc.dimStyle.tolerancePrecision === doc.dimStyle.precision) delete doc.dimStyle.tolerancePrecision;
  if (doc.dimStyle.decimalSeparator === '.') delete doc.dimStyle.decimalSeparator;
  putTableRecord(dimStylesMap, { ...doc.dimStyle, name: doc.dimStyle.name || defaultUnitDim.name });
  doc.dimStyle = getTableRecord(dimStylesMap, doc.dimStyle.name || defaultUnitDim.name) ?? doc.dimStyle;
  doc.dimStyles = Array.from(dimStylesMap.values());
  if (tableStyleRefs.size > 0) {
    const blocksByUpper = new Map<string, BlockDefinition>();
    for (const [bName, bDef] of Object.entries(blocks)) blocksByUpper.set(bName.toUpperCase(), bDef);
    for (const [tbl, ref] of tableStyleRefs) {
      const styleH = ref.styleHandle ? objectTableStyleHeights.get(ref.styleHandle) : undefined;
      if (styleH !== undefined && styleH > 0) {
        tbl.textHeight = styleH;
        continue;
      }
      if (ref.blockName) {
        const blk = blocks[ref.blockName] ?? blocksByUpper.get(ref.blockName.toUpperCase());
        if (blk) {
          const heights = blk.entities
            .filter((e): e is TextEntity | MTextEntity => (e.type === 'text' || e.type === 'mtext') && Number.isFinite(e.height) && e.height > 0)
            .map((e) => e.height)
            .sort((a, b) => a - b);
          if (heights.length > 0) {
            tbl.textHeight = heights[Math.floor((heights.length - 1) / 2)];
          }
        }
      }
    }
  }
  for (const [sheet, f] of paperToMm) sheet.paperEntities = paperEntitiesToMm(sheet.paperEntities ?? [], f, doc);
  if (textStylesMap.size > 0) {
    doc.textStyles = Array.from(textStylesMap.values());
  }

  doc.layers = Array.from(layersMap.values());
  if (headerUcsOrg || headerUcsXDir) {
    const fileUcs = ucsFromFileAxes(headerUcsOrg, headerUcsXDir);
    if (fileUcs) doc.ucs = fileUcs;
  }
  if (headerSavedAt) doc.sourceSavedAt = headerSavedAt;
  if (headerClayer) {
    const matchedLayer = getTableRecord(layersMap, headerClayer);
    if (matchedLayer) doc.currentLayer = matchedLayer.name;
  }
  const hasExplicitUnits = Boolean(
    detectedUnits ||
      (headerUserI4 === 0x4632 && headerUserI5 !== undefined && unitFromInsunitsCode(headerUserI5)) ||
      headerLunits === 3 ||
      headerLunits === 4 ||
      headerMeasurement === 0 ||
      headerMeasurement === 1,
  );
  // A Desk2D DWG→DXF round trip may carry the code in $USERI5 ('F2' magic in $USERI4).
  const declaredCode = (rawInsunits !== null && rawInsunits !== 0 ? rawInsunits : null) ?? (headerUserI4 === 0x4632 && headerUserI5 !== undefined ? headerUserI5 : null);
  const badUnits = unsupportedInsunitsReason(declaredCode);
  if (headerLunits && headerLunits >= 1 && headerLunits <= 5) doc.settings.lengthFormat = headerLunits;
  if (badUnits) doc.settings = { ...doc.settings, unsupportedSourceUnits: badUnits, unsupportedSourceUnitsCode: declaredCode ?? undefined };
  const viaUserI = headerUserI4 === 0x4632 && headerUserI5 !== undefined && !!unitFromInsunitsCode(headerUserI5);
  const unitsInferred = hasExplicitUnits && !detectedUnits && !viaUserI;
  if (!badUnits && unitsInferred) {
    doc.settings = { ...doc.settings, importUnitsNote: `Units not declared by $INSUNITS — read as ${doc.settings.units} from $MEASUREMENT/$LUNITS; check the size before cutting.` };
  } else if (!badUnits && !hasExplicitUnits) {
    doc.settings = { ...doc.settings, importUnitsNote: `The DXF does not declare units — read as ${doc.settings.units}; check the size before cutting.` };
  }
  doc.blocks = blocks;
  for (const [dim, value] of blockMeasurements) restoreBlockDimensionSpace(dim, doc, value);
  doc.entities = entities;
  keepStyleDecimalSeparator(doc, doc.dimStyle.name, activeRecordSep, headerDimPatch.decimalSeparator);
  if (registeredApps.has('DESK2D') && !registeredApps.has(DESK2D_TEXT_CAP_APPID)) {
    restoreLegacyDesk2dMTextSpacing([
      entities,
      ...Object.values(blocks).map((b) => b.entities),
      ...doc.layouts.flatMap((l) => (l.paperEntities ? [l.paperEntities] : [])),
    ]);
  }
  applyDxfGroupsAndLayerStates(doc, objectDicts, objectGroups, objectXrecords, layerHandleToName, ltypeHandleToName, replaced);
  const dimLayer = fileDimLayer(objectDicts, objectDictVars, decodeDxfSymbolName);
  if (dimLayer) doc.settings = { ...doc.settings, dimLayer };
  if (patterns.length) doc.customHatchPatterns = patterns;
  if (!showMaskFrame) hideMaskFrames(doc);
  restoreHatchLinks(doc, hatchLinks, e => e.dxfHandle);
  applyFileDimensionAssociations(doc, objectDimAssocs, dxfObjectsByHandle(doc));
  // blok-beskaering-01: XCLIP of a block or XREF, before the XREFs Desk2D wrote are made XREFs again.
  if (clipObjects.filters.length || clipObjects.dicts.size) {
    const clips = applyFileClipFilters(doc, fileClipFilters(clipObjects), (e) => (e.dxfHandle ? normalizeObjectHandle(e.dxfHandle) : undefined));
    if (hasBlockClipReadNote(clips)) replaced.blockClips = clips;
  }
  resolveImageFiles(doc, objectImageDefs);
  // After the groups: an XREF keeps the group of the INSERT it was written as (dxf-xref-tab-01, as in DWG).
  restoreXrefsFromBlocks(doc, (ins) => dxfXrefMeta.get(ins), decodeDxfSymbolName, XREF_LAYER_SEPARATOR);
  // Desk2D's title block written for other programs: back into the sheet's fields, off the sheet.
  restoreFileTitleBlocks(doc);
  restoreDxfWireNets(doc, blockPinsByName);
  // A block drawn in its own unit (a standard part in mm) says so again (indsaet-tommer-rest-01).
  if (blockUnitsByName.size) {
    for (const block of Object.values(doc.blocks)) {
      const own = blockUnitsByName.get(block.name.toUpperCase());
      if (own && !block.units) block.units = own;
    }
  }
  // Associative arrays whose members are all still where the array puts them (dwg-moenster-advarsel-01).
  restoreArraysFromFile(doc, (e) => dxfArrayTags.get(e));
  // Supply missing annotation sizes only. Preserve authored styles, overrides and existing dimensions.
  if (entities.length && (headerSettingsPatch.textHeight === undefined || !hasDimStyles)) {
    // Avoid constructing the scene index during streaming import.
    let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
    for (const entity of entities) {
      if (entity.type === 'xline' || entity.type === 'ray' || !isEntityVisible(entity, doc)) continue;
      const box = entityBBox(entity, doc, 0, true);
      left = Math.min(left, box.minX);
      bottom = Math.min(bottom, box.minY);
      right = Math.max(right, box.maxX);
      top = Math.max(top, box.maxY);
    }
    const span = Math.max(right - left, top - bottom);
    if (Number.isFinite(span) && span > 0 && span <= 1e9) {
      const height = headerSettingsPatch.textHeight ?? Number((span / 60).toPrecision(2));
      if (headerSettingsPatch.textHeight === undefined) doc.settings.textHeight = height;
      if (!hasDimStyles && !entities.some((e) => e.type === 'dimension') && !headerDimPatch.scale) {
        if (headerDimPatch.textHeight === undefined) doc.dimStyle.textHeight = height;
        if (headerDimPatch.arrowSize === undefined) doc.dimStyle.arrowSize = height * 0.6;
      }
    }
  }
  // A sheet with its own title block never gets Desk2D's printed on top (sheets saved by Desk2D keep their choice).
  if (!storedLayoutMeta?.layouts?.length) applyOwnTitleBlockDefault(doc, doc.layouts);
  if (auxiliaryHandles.size > 0) doc.dxfAuxiliaryHandles = [...auxiliaryHandles];
  if (Object.keys(headerCustomProperties).length > 0) {
    doc.customProperties = headerCustomProperties;
  }
  doc.layers = withoutUnusedStarterLayers(doc, sourceLayerNames);
  settleFileLinetypes(doc, replaced);
  // "Wall" and "WALL" are one name elsewhere: keep both records' properties (lag-navne-store-smaa-01).
  const caseNames = resolveTableNameCase(doc);
  if (caseNames.changes.length) replaced.names = [...caseNames.changes];
  // Group 8 is free text: other programs write "Walls" for the layer WALLS. Use the table's spelling (laymrg-retning-01).
  const opened = withLayerTableSpelling(caseNames.doc);
  restoreProductionData(opened);
  return {
    doc: opened,
    skippedCount: skipped.count,
    skippedTypes: Array.from(skipped.types),
    replaced,
    hasExplicitUnits,
    insunitsCode: rawInsunits,
    unitsInferred,
  };
}

function normalizeObjectHandle(raw: string): string {
  return raw.trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
}

/** The drawing objects of model space and the sheets by the handle they had in the file. */
function dxfObjectsByHandle(doc: CadDocument): Map<string, CadEntity[]> {
  const byHandle = new Map<string, CadEntity[]>();
  for (const list of [doc.entities, ...(doc.layouts ?? []).map((l) => l.paperEntities ?? [])]) {
    for (const e of list) {
      if (!e.dxfHandle) continue;
      const key = normalizeObjectHandle(e.dxfHandle);
      const at = byHandle.get(key);
      if (at) at.push(e);
      else byHandle.set(key, [e]);
    }
  }
  return byHandle;
}

/** One XRECORD pair for the clip records: a point (10/20/30 follow each other) is joined later. */
function dxfClipDatum(p: DxfPair): { code: number; value: unknown } {
  const n = parseFloat(p.value);
  return { code: p.code, value: p.code === 102 ? p.value.trim() : Number.isFinite(n) && p.code >= 10 && p.code < 60 ? n : p.value };
}

/**
 * blok-beskaering-01: one SPATIAL_FILTER object (the pairs after its 0 record): owner, boundary, flags, clip planes and
 * the two matrices (12 × 40 each, after the 40 of the front plane when 72 = 1).
 */
function readDxfSpatialFilter(pairs: readonly DxfPair[]): FileSpatialFilter | null {
  let handle = '';
  let owner = '';
  let inGroup = false;
  let sub = '';
  const points: Point2D[] = [];
  const origin = { x: 0, y: 0, z: 0 };
  const normal = { x: 0, y: 0, z: 1 };
  let shown = true;
  let frontOn = false;
  let backOn = false;
  let front: number | undefined;
  let back: number | undefined;
  const reals: number[] = [];
  const num = (v: string) => { const n = parseFloat(v); return Number.isFinite(n) ? n : NaN; };
  for (const p of pairs) {
    if (p.code === 102) { inGroup = p.value.trim().startsWith('{'); continue; }
    if (inGroup) continue;
    if (p.code === 5 && !handle) { handle = normalizeObjectHandle(p.value); continue; }
    if (p.code === 330 && !owner && !sub) { owner = normalizeObjectHandle(p.value); continue; }
    if (p.code === 100) { sub = p.value.trim(); continue; }
    if (sub !== 'AcDbSpatialFilter') continue;
    if (p.code === 10) points.push({ x: num(p.value), y: 0 });
    else if (p.code === 20 && points.length) points[points.length - 1].y = num(p.value);
    else if (p.code === 210) normal.x = num(p.value);
    else if (p.code === 220) normal.y = num(p.value);
    else if (p.code === 230) normal.z = num(p.value);
    else if (p.code === 11) origin.x = num(p.value);
    else if (p.code === 21) origin.y = num(p.value);
    else if (p.code === 31) origin.z = num(p.value);
    else if (p.code === 71) shown = parseInt(p.value, 10) !== 0;
    else if (p.code === 72) frontOn = parseInt(p.value, 10) === 1;
    else if (p.code === 73) backOn = parseInt(p.value, 10) === 1;
    else if (p.code === 41 && backOn) back = num(p.value);
    // The front plane's 40 comes right after 72 = 1, before 73; every other 40 belongs to the matrices.
    else if (p.code === 40) {
      if (frontOn && front === undefined && !reals.length) front = num(p.value);
      else reals.push(num(p.value));
    }
  }
  if (!handle || !owner) return null;
  return {
    handle, owner, points, shown, origin, normal,
    inverse: reals.slice(0, 12), transform: reals.slice(12, 24),
    ...(front !== undefined ? { front } : {}), ...(back !== undefined ? { back } : {}),
  };
}

/**
 * maal-kobling-dxf-dwg-01: one DIMASSOC object (the pairs after its 0 record): its dimension and point refs. A ref that
 * also names an intersecting object or an external reference is kept as unclear, so the dimension stays fixed.
 */
function readDxfDimAssoc(pairs: readonly DxfPair[]): { dimension: string; assoc: FileDimAssoc } | null {
  let inGroup = false;
  let sub = false;
  let dimension = '';
  let associativity = 0;
  let transSpace = false;
  const refs: Array<FileDimAssocRef & { mains: number }> = [];
  let ref: (FileDimAssocRef & { mains: number }) | null = null;
  const real = (v: string) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  for (const p of pairs) {
    if (p.code === 102) { inGroup = p.value.trim().startsWith('{'); continue; }
    if (inGroup) continue;
    if (p.code === 100) { sub = p.value.trim() === 'AcDbDimAssoc'; continue; }
    if (!sub) continue;
    if (p.code === 1) {
      ref = { osnap: 0, geometry: '', gsMarker: 0, param: 0, point: { x: 0, y: 0 }, mains: 0 };
      refs.push(ref);
    } else if (!ref) {
      if (p.code === 330 && !dimension) dimension = normalizeObjectHandle(p.value);
      else if (p.code === 90) associativity = parseInt(p.value, 10) || 0;
      else if (p.code === 70) transSpace = parseInt(p.value, 10) === 1;
    } else if (p.code === 72) ref.osnap = parseInt(p.value, 10) || 0;
    else if (p.code === 331) { ref.geometry = normalizeObjectHandle(p.value); if (++ref.mains > 1) ref.unclear = true; }
    else if (p.code === 91) ref.gsMarker = parseInt(p.value, 10) || 0;
    else if (p.code === 40) ref.param = real(p.value);
    else if (p.code === 10) ref.point = { ...ref.point, x: real(p.value) };
    else if (p.code === 20) ref.point = { ...ref.point, y: real(p.value) };
    else if (p.code === 332 || p.code === 301 || p.code === 302) ref.unclear = true;
  }
  if (!dimension) return null;
  return { dimension, assoc: { associativity, transSpace, refs: refs.map(({ mains: _m, ...r }) => r) } };
}

/**
 * grupper-lagtilstande-gem-01: the GROUP objects of ACAD_GROUP become Desk2D groups, and the layer states of
 * ACAD_LAYERSTATES (the LAYER table's extension dictionary) become Desk2D layer states.
 */
function applyDxfGroupsAndLayerStates(
  doc: CadDocument,
  dicts: ReadonlyMap<string, ReadonlyArray<[string, string]>>,
  groups: ReadonlyMap<string, { description: string; unnamed: boolean; selectable: boolean; handles: string[] }>,
  xrecords: ReadonlyMap<string, DxfPair[]>,
  layerHandleToName: ReadonlyMap<string, string>,
  ltypeHandleToName: ReadonlyMap<string, string>,
  replaced: OpenReplacements,
): void {
  const byHandle = dxfObjectsByHandle(doc);
  const layerName = new Map([...layerHandleToName].map(([h, n]) => [normalizeObjectHandle(h), n]));
  applyFileObjects(doc, { dicts, groups, xrecords, byHandle, replaced,
    layerName: (h) => layerName.get(h),
    linetype: (h) => {
      const lt = ltypeHandleToName.get(h);
      if (!lt) return undefined;
      const mapped = parseLinetype(lt, undefined, true);
      return mapped === 'BYLAYER' ? 'CONTINUOUS' : mapped;
    } });
}

/**
 * Parse a complete ASCII DXF string into a Free2dCad `CadDocument`.
 */
export function parseDxf(dxfText: string, fileName = 'Imported_DXF'): CadDocument {
  return parseDxfWithStats(dxfText, fileName).doc;
}

// ---------------------------------------------------------------------------------------------
// Byte streaming import (large files): no whole-file string, no whole-file pair array.
// ---------------------------------------------------------------------------------------------

/** Bytes decoded per chunk when streaming a DXF from raw bytes. */
const DXF_DECODE_CHUNK_BYTES = 4 * 1024 * 1024;

/** Decodes one chunk of bytes; `last` flushes any buffered partial character. */
type DxfChunkDecoder = (chunk: Uint8Array, last: boolean) => string;

/** Raised inside a strict UTF-8 attempt: the file is not UTF-8, so the import restarts with the fallback codepage. */
class DxfNotUtf8Signal extends Error {}

/** The user cancelled a running DXF import. */
export class DxfImportCancelledError extends Error {
  constructor() {
    super('DXF import cancelled.');
    this.name = 'DxfImportCancelledError';
  }
}

/** The drawing is too large for the memory available to the app; nothing was opened. */
export class DxfImportTooLargeError extends Error {
  constructor(fileName: string) {
    super(
      `"${fileName}" is too large to open on this device: it needs more memory than the app can use. Nothing was changed. ` +
        'Close other open drawings (or restart Desk2D) and try again. If it still does not open, split the drawing, ' +
        'purge unused blocks/layers (PURGE) or export only the needed area/layers.',
    );
    this.name = 'DxfImportTooLargeError';
  }
}

function utf8ChunkDecoder(fatal: boolean): DxfChunkDecoder {
  const decoder = new TextDecoder('utf-8', { fatal });
  return (chunk, last) => {
    try {
      return decoder.decode(chunk, { stream: !last });
    } catch (err) {
      if (fatal) throw new DxfNotUtf8Signal();
      throw err;
    }
  };
}

/** Streaming decoder for a codepage, or null when the runtime does not support the label. */
function codepageChunkDecoderFactory(encoding: string): (() => DxfChunkDecoder) | null {
  if (encoding === 'cp437') return () => (chunk) => decodeSingleByteTable(chunk, CP437_HIGH);
  if (encoding === 'cp850') return () => (chunk) => decodeSingleByteTable(chunk, CP850_HIGH);
  if (encoding === 'cp865') return () => (chunk) => decodeSingleByteTable(chunk, CP865_HIGH);
  try {
    new TextDecoder(encoding);
  } catch {
    return null;
  }
  return () => {
    const decoder = new TextDecoder(encoding);
    return (chunk, last) => decoder.decode(chunk, { stream: !last });
  };
}

function byteStreamReader(bytes: Uint8Array, start: number, decode: DxfChunkDecoder): DxfPairReader {
  let offset = start;
  let finished = false;
  const span = Math.max(1, bytes.length - start);
  return new DxfPairReader('', {
    more: () => {
      if (finished) return null;
      const end = Math.min(bytes.length, offset + DXF_DECODE_CHUNK_BYTES);
      const last = end >= bytes.length;
      const text = decode(bytes.subarray(offset, end), last);
      offset = end;
      if (last) finished = true;
      return text;
    },
    progress: () => Math.min(1, (offset - start) / span),
  });
}

function startsWithAscii(bytes: Uint8Array, start: number, prefix: string): boolean {
  if (bytes.length - start < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[start + i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Reader attempts for raw DXF bytes, in order. Encoding choice matches `decodeDxfBytes`: Binary DXF,
 * UTF-8 BOM, declared pre-R2007 `$DWGCODEPAGE`, else strict UTF-8 with the declared / Windows-1252
 * codepage as fallback (the second attempt runs only if the first meets invalid UTF-8).
 */
function dxfByteReaderAttempts(bytes: Uint8Array, fileName: string): Array<() => DxfPairReader> {
  assertNotDgnBytes(bytes);
  if (isBinaryDxfBytes(bytes)) {
    const text = decodeBinaryDxfToAscii(bytes);
    return [() => new DxfPairReader(text)];
  }
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const start = hasUtf8Bom ? 3 : 0;
  let firstNonSpace = start;
  while (firstNonSpace < bytes.length && (bytes[firstNonSpace] === 32 || (bytes[firstNonSpace] >= 9 && bytes[firstNonSpace] <= 13))) {
    firstNonSpace++;
  }
  if (firstNonSpace >= bytes.length) {
    throw new Error(`Failed to parse DXF "${fileName}": file is empty.`);
  }
  if (startsWithAscii(bytes, start, 'AutoCAD Binary DXF')) {
    throw new Error(
      `Failed to parse DXF "${fileName}": Binary DXF format is not supported — please export as ASCII DXF or binary DWG.`,
    );
  }
  if (hasUtf8Bom) return [() => byteStreamReader(bytes, 3, utf8ChunkDecoder(false))];
  const { declaredEncoding, isPreR2007 } = detectDxfHeaderEncodingInfo(bytes);
  if (isPreR2007 && declaredEncoding && !isUnambiguousUtf8InLegacyCodepage(bytes, declaredEncoding)) {
    const declared = codepageChunkDecoderFactory(declaredEncoding);
    if (declared) return [() => byteStreamReader(bytes, 0, declared())];
  }
  const fallback =
    codepageChunkDecoderFactory(declaredEncoding ?? 'windows-1252') ??
    codepageChunkDecoderFactory('windows-1252') ??
    codepageChunkDecoderFactory('latin1');
  const attempts: Array<() => DxfPairReader> = [() => byteStreamReader(bytes, 0, utf8ChunkDecoder(true))];
  if (fallback) attempts.push(() => byteStreamReader(bytes, 0, fallback()));
  return attempts;
}

/**
 * Parse raw DXF bytes without ever holding the whole file as one string or one pair array.
 * Same result as `parseDxfWithStats(decodeDxfBytes(bytes))`, with far lower peak memory.
 */
export function parseDxfBytesWithStats(bytes: Uint8Array, fileName = 'Imported_DXF'): DxfParseStats {
  const attempts = dxfByteReaderAttempts(bytes, fileName);
  for (let a = 0; ; a++) {
    try {
      return runDxfParseSync(attempts[a](), fileName);
    } catch (err) {
      if (err instanceof DxfNotUtf8Signal && a + 1 < attempts.length) continue;
      throw err;
    }
  }
}

export interface ParseDxfAsyncOptions {
  /** Progress in [0, 1] (share of the file read), reported between work slices. */
  onProgress?: (fraction: number) => void;
  /** Abort to cancel; the promise then rejects with `DxfImportCancelledError`. */
  signal?: AbortSignal;
  /** Return true to stop because memory is running out; rejects with `DxfImportTooLargeError`. */
  isMemoryExhausted?: () => boolean;
  /**
   * Called once, the first time `isMemoryExhausted` reports true, to free unreachable memory (e.g. a just
   * closed drawing); resolve true when memory is available again so the import continues.
   */
  relieveMemory?: () => Promise<boolean>;
  /** Maximum uninterrupted work per slice (ms). */
  sliceMs?: number;
  /** Pairs per streamed ENTITIES/BLOCKS part (default 120 000); smaller parts mean shorter parse steps. */
  partPairs?: number;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function runDxfParseAsync(reader: DxfPairReader, fileName: string, opts: ParseDxfAsyncOptions): Promise<DxfParseStats> {
  const sliceMs = opts.sliceMs ?? 16;
  // End each UI slice at a complete record. Keep the synchronous reader's larger batches.
  const gen = parseDxfCore(reader, fileName, opts.partPairs ?? 24_000);
  let sliceStart = Date.now();
  let relieved = false;
  for (;;) {
    const step = gen.next();
    if (step.done) return step.value;
    if (Date.now() - sliceStart < sliceMs) continue;
    if (opts.isMemoryExhausted?.()) {
      const freed = !relieved && opts.relieveMemory ? ((relieved = true), await opts.relieveMemory()) : false;
      if (opts.signal?.aborted) throw new DxfImportCancelledError();
      if (!freed || opts.isMemoryExhausted()) throw new DxfImportTooLargeError(fileName);
    }
    opts.onProgress?.(reader.progress());
    await yieldToEventLoop();
    if (opts.signal?.aborted) throw new DxfImportCancelledError();
    sliceStart = Date.now();
  }
}

/**
 * Asynchronous variant of `parseDxfBytesWithStats` for the UI: yields to the event loop between
 * bounded work slices so progress can be painted and the import cancelled.
 */
export async function parseDxfBytesAsync(
  bytes: Uint8Array,
  fileName = 'Imported_DXF',
  opts: ParseDxfAsyncOptions = {},
): Promise<DxfParseStats> {
  if (opts.signal?.aborted) throw new DxfImportCancelledError();
  const attempts = dxfByteReaderAttempts(bytes, fileName);
  for (let a = 0; ; a++) {
    try {
      return await runDxfParseAsync(attempts[a](), fileName, opts);
    } catch (err) {
      if (err instanceof DxfNotUtf8Signal && a + 1 < attempts.length) continue;
      throw err;
    }
  }
}

/**
 * Whether an open fit-point spline is really a closed loop: at least 4 distinct fit points, the last one on the
 * first (relative to the loop size), and either no end tangents or start and end tangents pointing the same way.
 */
function fitLoopCloses(pts: readonly Point2D[], tan: { sx: number; sy: number; ex: number; ey: number }): boolean {
  if (pts.length < 5) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const size = Math.max(maxX - minX, maxY - minY);
  const a = pts[0];
  const b = pts[pts.length - 1];
  if (!(size > 0) || Math.hypot(a.x - b.x, a.y - b.y) > size * 1e-9) return false;
  const hasStart = Number.isFinite(tan.sx) && Number.isFinite(tan.sy) && Math.hypot(tan.sx, tan.sy) > 0;
  const hasEnd = Number.isFinite(tan.ex) && Number.isFinite(tan.ey) && Math.hypot(tan.ex, tan.ey) > 0;
  if (!hasStart && !hasEnd) return true;
  if (!hasStart || !hasEnd) return false;
  const cos = (tan.sx * tan.ex + tan.sy * tan.ey) / (Math.hypot(tan.sx, tan.sy) * Math.hypot(tan.ex, tan.ey));
  return cos > 0.9999;
}
