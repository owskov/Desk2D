import { aciToHex, hexToClosestAci, hexToRgb, NamedPlotStyleEntry, PlotStyleEntry } from '@core/index';
import { adler32, deflateZlibStoredSync, inflateZlibSync } from './pdfUnicodeAndImages';

/**
 * GAP-08: Pure TypeScript parser & serializer for standard `.ctb` (Color-Dependent)
 * and `.stb` (Named) Plot Style Table files (PIAFILEVERSION_2.0 pmzlibcodec binary format, zero external dependencies).
 */

const CTB_HEADER_LINE = 'PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec';
const STB_HEADER_LINE = 'PIAFILEVERSION_2.0,STBVER1,compress\r\npmzlibcodec';
const MAX_PLOT_STYLE_BYTES = 8 * 1024 * 1024;

export interface ParsedPlotStyleFile {
  kind: 'ctb' | 'stb';
  description: string;
  ctbTable: PlotStyleEntry[];
  stbTable: NamedPlotStyleEntry[];
  warnings: string[];
}

// Exact 256-entry CAD ACI RGB palette matching DXF / ezdxf colors.py DXF_DEFAULT_COLORS (exact plot RGB, NOT dark-UI tints)
const STANDARD_CAD_ACI_RGB: readonly number[] = [
  0x000000, 0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff, 0xffffff, 0x808080, 0xc0c0c0,
  0xff0000, 0xff7f7f, 0xa50000, 0xa55252, 0x7f0000, 0x7f3f3f, 0x4c0000, 0x4c2626, 0x260000, 0x261313,
  0xff3f00, 0xff9f7f, 0xa52900, 0xa56752, 0x7f1f00, 0x7f4f3f, 0x4c1300, 0x4c2f26, 0x260900, 0x261713,
  0xff7f00, 0xffbf7f, 0xa55200, 0xa57c52, 0x7f3f00, 0x7f5f3f, 0x4c2600, 0x4c3926, 0x261300, 0x261c13,
  0xffbf00, 0xffdf7f, 0xa57c00, 0xa59152, 0x7f5f00, 0x7f6f3f, 0x4c3900, 0x4c4226, 0x261c00, 0x262113,
  0xffff00, 0xffff7f, 0xa5a500, 0xa5a552, 0x7f7f00, 0x7f7f3f, 0x4c4c00, 0x4c4c26, 0x262600, 0x262613,
  0xbfff00, 0xdfff7f, 0x7ca500, 0x91a552, 0x5f7f00, 0x6f7f3f, 0x394c00, 0x424c26, 0x1c2600, 0x212613,
  0x7fff00, 0xbfff7f, 0x52a500, 0x7ca552, 0x3f7f00, 0x5f7f3f, 0x264c00, 0x394c26, 0x132600, 0x1c2613,
  0x3fff00, 0x9fff7f, 0x29a500, 0x67a552, 0x1f7f00, 0x4f7f3f, 0x134c00, 0x2f4c26, 0x092600, 0x172613,
  0x00ff00, 0x7fff7f, 0x00a500, 0x52a552, 0x007f00, 0x3f7f3f, 0x004c00, 0x264c26, 0x002600, 0x132613,
  0x00ff3f, 0x7fff9f, 0x00a529, 0x52a567, 0x007f1f, 0x3f7f4f, 0x004c13, 0x264c2f, 0x002609, 0x135817,
  0x00ff7f, 0x7fffbf, 0x00a552, 0x52a57c, 0x007f3f, 0x3f7f5f, 0x004c26, 0x264c39, 0x002613, 0x13581c,
  0x00ffbf, 0x7fffdf, 0x00a57c, 0x52a591, 0x007f5f, 0x3f7f6f, 0x004c39, 0x264c42, 0x00261c, 0x135858,
  0x00ffff, 0x7fffff, 0x00a5a5, 0x52a5a5, 0x007f7f, 0x3f7f7f, 0x004c4c, 0x264c4c, 0x002626, 0x135858,
  0x00bfff, 0x7fdfff, 0x007ca5, 0x5291a5, 0x005f7f, 0x3f6f7f, 0x00394c, 0x26427e, 0x001c26, 0x135858,
  0x007fff, 0x7fbfff, 0x0052a5, 0x527ca5, 0x003f7f, 0x3f5f7f, 0x00264c, 0x26397e, 0x001326, 0x131c58,
  0x003fff, 0x7f9fff, 0x0029a5, 0x5267a5, 0x001f7f, 0x3f4f7f, 0x00134c, 0x262f7e, 0x000926, 0x131758,
  0x0000ff, 0x7f7fff, 0x0000a5, 0x5252a5, 0x00007f, 0x3f3f7f, 0x00004c, 0x26267e, 0x000026, 0x131358,
  0x3f00ff, 0x9f7fff, 0x2900a5, 0x6752a5, 0x1f007f, 0x4f3f7f, 0x13004c, 0x2f267e, 0x090026, 0x171358,
  0x7f00ff, 0xbf7fff, 0x5200a5, 0x7c52a5, 0x3f007f, 0x5f3f7f, 0x26004c, 0x39267e, 0x130026, 0x1c1358,
  0xbf00ff, 0xdf7fff, 0x7c00a5, 0x9152a5, 0x5f007f, 0x6f3f7f, 0x39004c, 0x42264c, 0x1c0026, 0x581358,
  0xff00ff, 0xff7fff, 0xa500a5, 0xa552a5, 0x7f007f, 0x7f3f7f, 0x4c004c, 0x4c264c, 0x260026, 0x581358,
  0xff00bf, 0xff7fdf, 0xa5007c, 0xa55291, 0x7f005f, 0x7f3f6f, 0x4c0039, 0x4c2642, 0x26001c, 0x581358,
  0xff007f, 0xff7fbf, 0xa50052, 0xa5527c, 0x7f003f, 0x7f3f5f, 0x4c0026, 0x4c2639, 0x260013, 0x58131c,
  0xff003f, 0xff7f9f, 0xa50029, 0xa55267, 0x7f001f, 0x7f3f4f, 0x4c0013, 0x4c262f, 0x260009, 0x581317,
  0x000000, 0x656565, 0x666666, 0x999999, 0xcccccc, 0xffffff,
];

function standardPlotAciToHex(aci: number): string {
  const n = Math.round(aci);
  if (n >= 1 && n <= 255) {
    return `#${STANDARD_CAD_ACI_RGB[n].toString(16).padStart(6, '0')}`;
  }
  return aciToHex(n);
}

function decodeAutoCadPlotColor(raw: number): string {
  // Standard PIA plot style color integer (matching ezdxf acadctb.py):
  // -1006632961 (0xC3FFFFFF) or 0xC0xxxxxx = Use Object Color
  // 0xC3000001..0xC30000FF = ACI color index (1..255)
  // 0xC2RRGGBB / 0xC1RRGGBB / 0x00RRGGBB = True Color RGB
  if (!Number.isFinite(raw)) return 'OBJECT';
  const u = raw >>> 0;
  const flag = (u >>> 24) & 0xff;
  if (raw === -1006632961 || raw === -1 || flag === 0xc0) {
    return 'OBJECT';
  }
  if (flag === 0xc3) {
    const low24 = u & 0x00ffffff;
    if (low24 >= 1 && low24 <= 255) return standardPlotAciToHex(low24);
    return 'OBJECT';
  }
  const r = (u >>> 16) & 0xff;
  const g = (u >>> 8) & 0xff;
  const b = u & 0xff;
  if (flag === 0xc2 || flag === 0xc1 || flag === 0x00) {
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  return 'OBJECT';
}

function encodeAutoCadPlotColor(hexOrObject: string): number {
  if (!hexOrObject || hexOrObject.toUpperCase() === 'OBJECT') {
    return -1006632961; // 0xC3FFFFFF = Use object color
  }
  const [r, g, b] = hexToRgb(hexOrObject);
  const packed = ((0xc2 << 24) | ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) | 0;
  return packed;
}

// Complete 27-entry standard CTB/STB millimeter lineweight table (matching ezdxf acadctb.py DEFAULT_LINEWEIGHTS)
const STANDARD_LINEWEIGHT_TABLE_MM: readonly number[] = [
  0.0, 0.05, 0.09, 0.1, 0.13, 0.15, 0.18, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.53,
  0.6, 0.65, 0.7, 0.8, 0.9, 1.0, 1.06, 1.2, 1.4, 1.58, 2.0, 2.11,
];

function extractZlibPayload(bytes: Uint8Array): {
  text: string;
  kindHint: 'ctb' | 'stb' | null;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (bytes.byteLength > MAX_PLOT_STYLE_BYTES) {
    throw new Error('Plot style file exceeds 8 MiB safety limit.');
  }
  const headerProbeLen = Math.min(bytes.length, 96);
  let headerAscii = '';
  for (let i = 0; i < headerProbeLen; i++) headerAscii += String.fromCharCode(bytes[i]);
  const kindHint: 'ctb' | 'stb' | null = /STBVER/i.test(headerAscii)
    ? 'stb'
    : /CTBVER/i.test(headerAscii)
      ? 'ctb'
      : null;

  // 1. Standard PIAFILEVERSION_2.0 binary file: 60-byte fixed header:
  //    [0..47] ASCII header ("PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec\0...")
  //    [48..51] uint32 LE Adler-32 of compressed zlib stream
  //    [52..55] uint32 LE uncompressed byte size
  //    [56..59] uint32 LE compressed byte size
  //    [60..]   zlib stream
  if (headerAscii.startsWith('PIAFILEVERSION_2.0')) {
    if (bytes.length < 66) {
      throw new Error('Corrupt .ctb/.stb file: PIAFILEVERSION_2.0 header is truncated.');
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerAdler = dv.getUint32(48, true);
    const uncompSize = dv.getUint32(52, true);
    const compSize = dv.getUint32(56, true);
    if (uncompSize > MAX_PLOT_STYLE_BYTES || compSize === 0 || 60 + compSize > bytes.length) {
      throw new Error('Corrupt .ctb/.stb envelope: invalid compressed/uncompressed lengths.');
    }
    const compSlice = bytes.subarray(60, 60 + compSize);
    const isPmZlib = headerAscii.includes('pmzlibcodec');
    const actualCompAdler = adler32(compSlice);
    const inflated = inflateZlibSync(compSlice, MAX_PLOT_STYLE_BYTES);
    if (!inflated) {
      throw new Error('Corrupt .ctb/.stb file: zlib stream decompression or Adler-32 check failed.');
    }
    if (inflated.length !== uncompSize) {
      throw new Error(`Corrupt .ctb/.stb file: uncompressed size mismatch (expected ${uncompSize}, got ${inflated.length}).`);
    }
    if (isPmZlib && headerAdler !== actualCompAdler) {
      throw new Error('Corrupt .ctb/.stb file: pmzlibcodec compressed-stream Adler-32 mismatch.');
    }
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(inflated).replace(/\0+$/, ''),
      kindHint,
      warnings,
    };
  }

  // 2. Fallback: raw zlib stream starting at byte 0
  if (bytes.length >= 6 && (bytes[0] & 0x0f) === 8 && ((bytes[0] << 8) + bytes[1]) % 31 === 0) {
    const inflated = inflateZlibSync(bytes, MAX_PLOT_STYLE_BYTES);
    if (!inflated) {
      throw new Error('Corrupt zlib plot style stream.');
    }
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(inflated).replace(/\0+$/, ''),
      kindHint,
      warnings,
    };
  }

  // 3. Fallback: uncompressed plain-text PIA plot style file
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(bytes), kindHint, warnings };
}

interface PiaBlock {
  props: Record<string, string>;
  children: Record<string, PiaBlock>;
}

function parsePiaTree(text: string): PiaBlock {
  const root: PiaBlock = { props: {}, children: {} };
  const stack: PiaBlock[] = [root];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;
    const cur = stack[stack.length - 1];

    if (line === '}') {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const openMatch = /^([^{=\s]+)\s*\{$/.exec(line);
    if (openMatch) {
      const child: PiaBlock = { props: {}, children: {} };
      cur.children[openMatch[1]] = child;
      stack.push(child);
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1);
      } else if (val.startsWith('"')) {
        // Genuine CAD / ezdxf PIA syntax prefixes string values with a single leading `"` and no closing quote!
        val = val.slice(1);
      }
      cur.props[key] = val;
    }
  }

  return root;
}

/**
 * Parse a genuine AutoCAD `.ctb` or `.stb` file (zlib-compressed PIA binary or uncompressed text).
 */
export function parseAutoCadPlotStyleFile(
  input: Uint8Array | string,
  fileName?: string,
): ParsedPlotStyleFile {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const extracted = extractZlibPayload(bytes);
  const warnings: string[] = [...extracted.warnings];
  const { text, kindHint } = extracted;
  const tree = parsePiaTree(text);

  const description = tree.props['description'] ?? '';
  const aciFlag = tree.props['aci_table_available'];
  const fileExtHint = fileName?.toLowerCase().endsWith('.stb')
    ? 'stb'
    : fileName?.toLowerCase().endsWith('.ctb')
      ? 'ctb'
      : null;

  const isStb =
    kindHint === 'stb' ||
    aciFlag === 'FALSE' ||
    (kindHint === null && fileExtHint === 'stb');

  // Parse custom lineweight table (mm) if present
  const lwTable: number[] = [...STANDARD_LINEWEIGHT_TABLE_MM];
  const lwBlock = tree.children['custom_lineweight_table'];
  if (lwBlock) {
    for (const [k, v] of Object.entries(lwBlock.props)) {
      const idx = Number(k);
      const mm = Number(v);
      if (Number.isInteger(idx) && idx >= 0 && Number.isFinite(mm) && mm >= 0) {
        lwTable[idx] = mm;
      }
    }
  }

  const plotStyleRoot = tree.children['plot_style'] ?? tree;
  const ctbTable: PlotStyleEntry[] = [];
  const stbTable: NamedPlotStyleEntry[] = [];

  for (const [styleIdxStr, styleNode] of Object.entries(plotStyleRoot.children)) {
    const styleNum = Number(styleIdxStr);
    const name = styleNode.props['name'] || `Style_${styleIdxStr}`;
    const rawColor = styleNode.props['color'] !== undefined ? Number(styleNode.props['color']) : -1006632961;
    const rawModeColor = styleNode.props['mode_color'] !== undefined ? Number(styleNode.props['mode_color']) : -1006632961;
    // Standard CTB/STB (ezdxf acadctb.py): color_policy bit 1 (0x02) = grayscale, bit 0 (0x01) = dither; fallback to legacy mode_flag
    const policyRaw = styleNode.props['color_policy'] !== undefined
      ? Number(styleNode.props['color_policy'])
      : Number(styleNode.props['mode_flag'] ?? '0');
    const grayscale = Number.isFinite(policyRaw) && Boolean(policyRaw & 2);
    // Standard field is `screen` (0..100); preserve 0 without clobbering! Accept legacy `screening` fallback.
    const rawScreenProp = styleNode.props['screen'] ?? styleNode.props['screening'];
    const parsedScreen = rawScreenProp !== undefined ? Number(rawScreenProp) : 100;
    const screening = Number.isFinite(parsedScreen) ? Math.max(0, Math.min(100, parsedScreen)) : 100;
    const lwIdx = Number(styleNode.props['lineweight'] ?? '0');
    // Standard CTB/STB: lineweight=0 means "Use object lineweight" (-1 in Desk2D); k >= 1 indexes custom_lineweight_table[k]
    const lineweightMm =
      Number.isInteger(lwIdx) && lwIdx > 0 ? (lwTable[lwIdx] ?? 0.25) : -1;
    // Prefer `mode_color` when it carries an explicit RGB/ACI override (ezdxf acadctb.py), falling back to `color`
    const decodedModeColor = decodeAutoCadPlotColor(rawModeColor);
    const decodedColor = decodeAutoCadPlotColor(rawColor);
    const outputColor = decodedModeColor !== 'OBJECT' ? decodedModeColor : decodedColor;

    if (isStb) {
      stbTable.push({
        name,
        description: styleNode.props['description'] || undefined,
        outputColor,
        lineweightMm,
        screening,
        grayscale,
      });
    } else {
      const aci = Number.isInteger(styleNum) ? styleNum + 1 : 7;
      if (aci < 1 || aci > 255) continue;
      const sourceColor = aciToHex(aci);
      // Skip completely default no-op pens only if there are 255 entries and caller wants compact? Keep customized pens + first 9 standard pens for usability, or keep any non-default pen!
      const isDefaultNoOp =
        outputColor === 'OBJECT' && lineweightMm < 0 && screening === 100 && !grayscale;
      if (!isDefaultNoOp || aci <= 9) {
        ctbTable.push({
          aci,
          sourceColor,
          outputColor,
          lineweightMm,
          screening,
          grayscale,
        });
      }
    }
  }

  if (ctbTable.length === 0 && stbTable.length === 0) {
    warnings.push('No plot style definitions were found in the supplied .ctb/.stb file.');
  }

  return {
    kind: isStb ? 'stb' : 'ctb',
    description,
    ctbTable,
    stbTable,
    warnings,
  };
}

function buildPiaBinary(headerStr: string, bodyText: string): Uint8Array {
  const headerBytes = new TextEncoder().encode(headerStr);
  // Genuine PIA / ezdxf streams terminate the uncompressed UTF-8 text body with a single NUL byte (\0)
  const terminated = bodyText.endsWith('\0') ? bodyText : `${bodyText}\0`;
  const rawBody = new TextEncoder().encode(terminated);
  const compressed = deflateZlibStoredSync(rawBody);

  // Standard 60-byte PIA pmzlibcodec header:
  // 48 bytes ASCII header padded with NULs + uint32 LE Adler-32(compressed) + uint32 LE uncompressedSize + uint32 LE compressedSize
  const prefix = new Uint8Array(60);
  prefix.set(headerBytes.subarray(0, Math.min(48, headerBytes.length)), 0);
  const dv = new DataView(prefix.buffer);
  const compAdler = adler32(compressed);
  dv.setUint32(48, compAdler >>> 0, true);
  dv.setUint32(52, rawBody.length >>> 0, true);
  dv.setUint32(56, compressed.length >>> 0, true);

  const out = new Uint8Array(prefix.length + compressed.length);
  out.set(prefix, 0);
  out.set(compressed, prefix.length);
  return out;
}

function formatLwMm(mm: number): string {
  const rounded = Math.round(mm * 10000) / 10000;
  const trimmed = rounded.toFixed(4).replace(/0+$/, '');
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx < 0 || trimmed.length - dotIdx - 1 < 2) return rounded.toFixed(2);
  return trimmed;
}

function resolveOrAppendLwIndex(mm: number, lwTable: number[]): number {
  if (!(mm >= 0)) return 0; // Use object lineweight
  const rounded = Math.round(mm * 10000) / 10000;
  for (let i = 1; i < lwTable.length; i++) {
    if (Math.abs(lwTable[i] - rounded) < 1e-5) return i;
  }
  // Preserve custom pen lineweights (e.g. 0.37 mm, 0.375 mm) verbatim in `custom_lineweight_table` instead of snapping!
  if (lwTable.length < 128) {
    lwTable.push(rounded);
    return lwTable.length - 1;
  }
  let bestIdx = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < lwTable.length; i++) {
    const d = Math.abs(lwTable[i] - rounded);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Serialize Desk2D's CTB table into a genuine zlib-compressed AutoCAD `.ctb` binary file.
 */
export function serializeCtbFile(
  ctbTable: readonly PlotStyleEntry[],
  description = 'Desk2D Plot Style Table',
): Uint8Array {
  const lwTable: number[] = [...STANDARD_LINEWEIGHT_TABLE_MM];
  const byAci = new Map<number, PlotStyleEntry>();
  for (const entry of ctbTable) {
    const aci = entry.aci && entry.aci >= 1 && entry.aci <= 255
      ? entry.aci
      : hexToClosestAci(entry.sourceColor);
    byAci.set(aci, entry);
  }

  // PIA string format (AutoCAD / ezdxf acadctb.py): single leading `"` with NO closing quote!
  const piaStr = (s: string) => `"${s.replace(/[\r\n"]/g, ' ')}`;
  const lines: string[] = [
    `description=${piaStr(description)}`,
    'aci_table_available=TRUE',
    'scale_factor=1.0',
    'apply_factor=FALSE',
    'custom_lineweight_display_units=0',
    'aci_table{',
  ];
  for (let i = 0; i < 255; i++) {
    lines.push(` ${i}=${piaStr(`Color_${i + 1}`)}`);
  }
  lines.push('}', 'plot_style{');
  for (let i = 0; i < 255; i++) {
    const aci = i + 1;
    const entry = byAci.get(aci);
    const colorInt = entry ? encodeAutoCadPlotColor(entry.outputColor) : -1006632961;
    const screening = entry ? Math.round(Math.max(0, Math.min(100, entry.screening))) : 100;
    const lwIdx = entry ? resolveOrAppendLwIndex(entry.lineweightMm, lwTable) : 0;
    const colorPolicy = (entry?.grayscale ? 2 : 0) | 1 | (entry && entry.outputColor.toUpperCase() !== 'OBJECT' ? 4 : 0);
    lines.push(
      ` ${i}{`,
      `  name=${piaStr(`Color_${aci}`)}`,
      `  localized_name=${piaStr(`Color_${aci}`)}`,
      `  description=${piaStr('')}`,
      `  color=${colorInt}`,
      `  mode_color=${colorInt}`,
      `  color_policy=${colorPolicy}`,
      `  physical_pen_number=0`,
      `  virtual_pen_number=0`,
      `  screen=${screening}`,
      `  linepattern_size=0.5`,
      `  linetype=31`,
      `  adaptive_linetype=TRUE`,
      `  lineweight=${lwIdx}`,
      ' }',
    );
  }
  lines.push('}', 'custom_lineweight_table{');
  lwTable.forEach((mm, idx) => {
    lines.push(` ${idx}=${formatLwMm(mm)}`);
  });
  lines.push('}', '');

  return buildPiaBinary(CTB_HEADER_LINE, lines.join('\r\n'));
}

/**
 * Serialize Desk2D's named STB styles into a genuine zlib-compressed AutoCAD `.stb` binary file.
 */
export function serializeStbFile(
  stbTable: readonly NamedPlotStyleEntry[],
  description = 'Desk2D Named Plot Style Table',
): Uint8Array {
  const lwTable: number[] = [...STANDARD_LINEWEIGHT_TABLE_MM];
  const styles: NamedPlotStyleEntry[] =
    stbTable.length > 0
      ? [...stbTable]
      : [{ name: 'Normal', outputColor: 'OBJECT', lineweightMm: -1, screening: 100 }];

  const piaStr = (s: string) => `"${s.replace(/[\r\n"]/g, ' ')}`;
  const lines: string[] = [
    `description=${piaStr(description)}`,
    'aci_table_available=FALSE',
    'scale_factor=1.0',
    'apply_factor=FALSE',
    'custom_lineweight_display_units=0',
    'plot_style{',
  ];
  styles.forEach((st, i) => {
    const colorInt = encodeAutoCadPlotColor(st.outputColor);
    const screening = Math.round(Math.max(0, Math.min(100, st.screening)));
    const lwIdx = resolveOrAppendLwIndex(st.lineweightMm, lwTable);
    const colorPolicy = (st.grayscale ? 2 : 0) | 1 | (st.outputColor.toUpperCase() !== 'OBJECT' ? 4 : 0);
    lines.push(
      ` ${i}{`,
      `  name=${piaStr(st.name)}`,
      `  localized_name=${piaStr(st.name)}`,
      `  description=${piaStr(st.description ?? '')}`,
      `  color=${colorInt}`,
      `  mode_color=${colorInt}`,
      `  color_policy=${colorPolicy}`,
      `  physical_pen_number=0`,
      `  virtual_pen_number=0`,
      `  screen=${screening}`,
      `  linepattern_size=0.5`,
      `  linetype=31`,
      `  adaptive_linetype=TRUE`,
      `  lineweight=${lwIdx}`,
      ' }',
    );
  });
  lines.push('}', 'custom_lineweight_table{');
  lwTable.forEach((mm, idx) => {
    lines.push(` ${idx}=${formatLwMm(mm)}`);
  });
  lines.push('}', '');

  return buildPiaBinary(STB_HEADER_LINE, lines.join('\r\n'));
}
