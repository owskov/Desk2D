import { dimToleranceMinus } from '@core/dimensionUnits';
import { railMarks } from '@core/wireRails';
import { withModelSizes, hasPaperHeight, PAPER_HEIGHT_APP, validPaperHeight } from '@core/paperHeight';
import { DESK2D_TEXT_CAP_APPID, lineSpacingToDxfFactor, TABLE_TITLE_ROW, TABLE_TITLE_SCALE, tableTextBaseline } from '@core/textMetrics';
import { resolveTableNameCase } from '@core/tableNames';
import { isMutantActive } from '@core/testHooks';
import { filledTitleFields, isDesk2dTitleBlock, sheetFieldsForFile, titleFieldIssues, withFileTitleBlocks, type TitleFieldIssue } from '@core/titleBlockFile';
import { originalFont } from '@core/cadExchange';
import { arcExtentXdataStrings } from '@core/radialArcExtent';
import { freeFieldDef } from '@core/blockFieldEntry';
import { groupsToWrite, orderGroupHandles } from '@core/drawingGroups';
import { isAssociativeDim, planDimensionAssociations, writtenAsFileDimension } from '@core/dimensionAssociation';
/**
 * Native AutoCAD 2000 (`AC1015`) binary DWG writer — pure TypeScript, zero runtime dependencies.
 *
 * Implemented from the public ODA "Open Design Specification for .dwg files" (R13–R15 chapters:
 * file header + section locators, AuxHeader, header variables, classes, object data, object map,
 * second header and template section; bit-coded B/BB/BS/BL/BD/RC/RS/RL/RD/MC/MS/H/TV/DD/BT/BE/CMC
 * types; CRC-16 with section seeds). No GNU LibreDWG (or other copyleft DWG library) source code
 * was read, copied or ported; LibreDWG binaries were only used as an external black-box validator.
 *
 * Native entities: pattern HATCH, MLINE, WIPEOUT, LINE, CIRCLE, ARC, LWPOLYLINE, POINT, TEXT, MTEXT, ELLIPSE, SOLID, INSERT
 * (+ ATTRIB / SEQEND), DIMENSION (linear, aligned, 3-point angular, radius, diameter, ordinate; each with
 * its anonymous `*D` geometry block, as AutoCAD writes them) and user BLOCK definitions with ATTDEFs.
 * Every other Desk2D entity (arc-length and jogged dimensions, other hatches, splines, leaders, tables, xrefs,
 * images, …) is lowered to those primitives.
 *
 * Desk2D-only block metadata (dynamic parameters, attribute links, auto-wipeout, connection pins,
 * description) is stored as XDATA under the registered application `DESK2D` on the BLOCK_HEADER
 * table record (JSON split into 1000-group strings of ≤255 chars).
 *
 * Stretched / visibility-state copies of dynamic blocks are written the way AutoCAD stores dynamic-block
 * instances: an INSERT of an anonymous `*U<n>` block holding the resolved geometry, with ATTRIBs for the
 * copy's values. Its DESK2D XDATA names the original block and the copy's dynamic values, so the reader
 * restores an editable copy. Every Desk2D layout is written as its own paper-space layout
 * (`*Paper_Space`, `*Paper_Space0`, `*Paper_Space1`, … + LAYOUT objects in `ACAD_LAYOUT`).
 */
import {
  arcSweepCCW,
  bboxCenter,
  bboxSize,
  BBox,
  generateHatchSegments, isMaterial,
  isBBoxValid,
  matBlockTransform,
  Point2D,
  polarPoint,
  triangulateLoops2D,
} from '@geom/index';
import { customPattern, hatchSources, mlineRecord, patternRecord, wipeoutRecord } from '@core/cadExchangeGeometry';
import type { CustomPatDefinition, HatchEntity } from '@core/types';

import { computeViewportModelTransform, viewportWcsToDcsCenter } from '@core/paperSheet';
import {
  arctextGlyphs,
  BlockAttributeDef,
  BlockDefinition,
  CadDocument,
  CadEntity,
  clipEntitiesToPolygon,
  collectModelOnlyBlockNames,
  blockDimensionMeasurement,
  computeDimensionGeometry,
  ordinateMeasurement,
  computeDimensionTicks,
  dimensionInspectionLayout,
  createDefaultDimStyle,
  DimensionEntity,
  dimDecimalSeparatorCode,
  DimStyle,
  documentBBox,
  effectiveLinearRotation,
  effectiveDimLineIncrement,
  effectiveMTextWidth,
  effectiveTextHeight,
  explodeEntity,
  getAnnotativeScaleFactor,
  aciToHex,
  hexToClosestAci,
  layerColorAci,
  InsertEntity,
  Layer,
  LayoutConfig,
  PaperViewport,
  LINETYPE_DASHES,
  exchangeLinetypeName,
  exchangeLinetypePattern,
  extraLinetypeNames,
  linetypeDefinitionOf,
  exchangeLtscale,
  PAPER_SIZES_MM,
  insertAttributeSlots,
  resolveBlockAttributeTexts,
  resolveDynamicInsertEntities,
  sampleSplineEntity,
  scaleRichMTextAbsHeights,
  tableCellInset,
  tableTextWidthFactor,
  TextEntity,
  TextStyle,
  transformEntityByMatrix,
  type XrefEntity,
  ucsFileAxes,
} from '@core/index';
import { toleranceFrameText, toleranceStyleName } from '@core/gdtFrameText';
import { blockHasSpaceDependentField, evaluateFieldText, type FieldEvalContext } from '@scripting/index';
import { arcLengthPrimitives } from '@export/arcLengthDimension';
import { dimensionDstyleEntries } from '@dxf/writer';
import { railXdata, WIRE_LABEL_XDATA_TAG, WIRE_NET_XDATA_TAG, wireNetRoles, wireNetXdataStrings } from '@core/wireNetExchange';
import { XREF_LAYER_SEPARATOR, XREF_UNSAFE_NAME, xrefCopyKey, xrefFileForFile, xrefFileMeta, xrefHelperLayer, xrefXdataChunks } from '@core/xrefExchange';
import { tableNameKey } from '@core/tableNames';
import { isHostSharedLayer } from '@core/xrefLayers';
import { planProductionExchange, sheetDrawingForExchange } from '@cam/productionExchange';
import { wblockData } from './wblockConstraints';
import { planArrayExchange } from '@core/arrayExchange';
import { DIM_LAYER_VARIABLE, dimLayerToWrite, VARIABLE_DICTIONARY } from '@core/dimLayerFile';
import { withoutPdfUnderlays } from '@core/pdfUnderlayExchange';
import { clipFilterToWrite } from '@core/blockClip';
import type { InsertClipFilter } from '@core/types';
import { withoutImages } from '@core/imageExchange';

export interface WriteDwgR2000Options {
  /**
   * Attribute definitions emitted as model-space ATTDEF entities (how AutoCAD's WBLOCK writes a
   * block's attributes into the new drawing). Positions are absolute model-space coordinates.
   */
  modelSpaceAttDefs?: BlockAttributeDef[];
  /** Save complete model-space Fix and distance rules for WBLOCK. */
  wblock?: boolean;
}

/** XDATA application name used for Desk2D block metadata. */
export const DESK2D_DWG_APPID = 'DESK2D';
/**
 * Registered application for Desk2D's exact colors. R2000 stores only the 255 indexed colors, so a color with no
 * exact index gets the nearest one, and its exact value goes in this XDATA: a 1000 string `#rrggbb` on the object,
 * and `{"v":1,"layers":{name:"#rrggbb"}}` on the *Model_Space block for layers. Desk2D uses it only while the
 * file's index is still the nearest to it, so a color changed in another program wins.
 */
export const DESK2D_COLOR_APPID = 'DESK2D_COLOR';

/** See `@core/xrefExchange`: the DXF writer names and stores XREFs the same way (dxf-xref-tab-01). */
export { XREF_LAYER_SEPARATOR, xrefFileForFile as xrefFileForDwg } from '@core/xrefExchange';

// ============================================================================
// CRC-16 (reflected polynomial 0xA001) as used by every DWG R13–R15 section
// ============================================================================

const CRC16_TABLE: Uint16Array = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc16(data: Uint8Array, start: number, end: number, seed: number): number {
  let crc = seed & 0xffff;
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ CRC16_TABLE[(crc ^ data[i]) & 0xff];
  return crc & 0xffff;
}

// ============================================================================
// Bit stream writer (MSB-first bit order, little-endian multi-byte values)
// ============================================================================

const F64_SCRATCH = new DataView(new ArrayBuffer(8));

/**
 * The name a dimension written as plain geometry is counted under, so the save notice can say which dimensions
 * lose their editability: arc length and jogged dimensions, and dimensions with breaks or an inspection frame.
 */
export function loweredDimensionType(e: DimensionEntity): string {
  if (e.dimType === 'arcLength') return 'arcLengthDimension';
  if (e.dimType === 'jogged' || e.jogPoint) return 'joggedDimension';
  if (e.inspection) return 'inspectionDimension';
  if (e.breaks?.length) return 'brokenDimension';
  return 'dimension';
}

class BitWriter {
  private buf: Uint8Array;
  bit = 0;

  constructor(capacityBytes = 128) {
    this.buf = new Uint8Array(capacityBytes);
  }

  private grow(extraBits: number): void {
    const need = ((this.bit + extraBits + 7) >> 3) + 1;
    if (need <= this.buf.length) return;
    let n = this.buf.length * 2;
    while (n < need) n *= 2;
    const nb = new Uint8Array(n);
    nb.set(this.buf);
    this.buf = nb;
  }

  B(v: number | boolean): void {
    this.grow(1);
    if (v) this.buf[this.bit >> 3] |= 0x80 >> (this.bit & 7);
    this.bit++;
  }

  BB(v: number): void {
    this.B(v & 2);
    this.B(v & 1);
  }

  RC(v: number): void {
    this.grow(8);
    const i = this.bit >> 3;
    const s = this.bit & 7;
    const b = v & 0xff;
    if (s === 0) {
      this.buf[i] = b;
    } else {
      this.buf[i] |= b >> s;
      this.buf[i + 1] |= (b << (8 - s)) & 0xff;
    }
    this.bit += 8;
  }

  RS(v: number): void {
    this.RC(v & 0xff);
    this.RC((v >>> 8) & 0xff);
  }

  RL(v: number): void {
    const u = v >>> 0;
    this.RC(u & 0xff);
    this.RC((u >>> 8) & 0xff);
    this.RC((u >>> 16) & 0xff);
    this.RC((u >>> 24) & 0xff);
  }

  RD(v: number): void {
    F64_SCRATCH.setFloat64(0, Number.isFinite(v) ? v : 0, true);
    for (let i = 0; i < 8; i++) this.RC(F64_SCRATCH.getUint8(i));
  }

  BS(v: number): void {
    const u = v & 0xffff;
    if (u === 0) this.BB(2);
    else if (u === 256) this.BB(3);
    else if (u < 256) {
      this.BB(1);
      this.RC(u);
    } else {
      this.BB(0);
      this.RS(u);
    }
  }

  BL(v: number): void {
    const u = v >>> 0;
    if (u === 0) this.BB(2);
    else if (u < 256) {
      this.BB(1);
      this.RC(u);
    } else {
      this.BB(0);
      this.RL(u);
    }
  }

  BD(v: number): void {
    const d = Number.isFinite(v) ? (v === 0 ? 0 : v) : 0;
    if (d === 1) this.BB(1);
    else if (d === 0) this.BB(2);
    else {
      this.BB(0);
      this.RD(d);
    }
  }

  /** Bit double with default: `00` = default value, `11` = full RD. */
  DD(v: number, def: number): void {
    const d = Number.isFinite(v) ? v : 0;
    F64_SCRATCH.setFloat64(0, d, true);
    const lo = F64_SCRATCH.getUint32(0, true);
    const hi = F64_SCRATCH.getUint32(4, true);
    F64_SCRATCH.setFloat64(0, Number.isFinite(def) ? def : 0, true);
    if (lo === F64_SCRATCH.getUint32(0, true) && hi === F64_SCRATCH.getUint32(4, true)) {
      this.BB(0);
    } else {
      this.BB(3);
      this.RD(d);
    }
  }

  /** R2000+ bit thickness. */
  BT(v: number): void {
    if (!v) this.B(1);
    else {
      this.B(0);
      this.BD(v);
    }
  }

  /** R2000+ bit extrusion; Desk2D is strictly 2D so always the default (0,0,1). */
  BE(): void {
    this.B(1);
  }

  CMC(index: number): void {
    this.BS(index);
  }

  /** Handle reference: |code(4)|counter(4)|value bytes (big-endian)|. */
  H(code: number, value: number): void {
    let n = 0;
    let tmp = value >>> 0;
    while (tmp > 0) {
      n++;
      tmp = Math.floor(tmp / 256);
    }
    this.RC(((code & 0xf) << 4) | n);
    for (let i = n - 1; i >= 0; i--) this.RC(Math.floor(value / 2 ** (8 * i)) & 0xff);
  }

  /** R2000 text value: BS length (including the trailing NUL) + 8-bit code-page characters. */
  TV(raw: string): void {
    // BS length (incl. NUL) caps an R2000 string at 65534 characters
    const s = raw && raw.length > 65534 ? raw.slice(0, 65534) : raw;
    if (!s) {
      this.BS(0);
      return;
    }
    this.BS(s.length + 1);
    for (let i = 0; i < s.length; i++) this.RC(s.charCodeAt(i));
    this.RC(0);
  }

  P2RD(p: Point2D): void {
    this.RD(p.x);
    this.RD(p.y);
  }

  P3BD(x: number, y: number, z = 0): void {
    this.BD(x);
    this.BD(y);
    this.BD(z);
  }

  /** Overwrite a previously reserved (all-zero) 32-bit RL slot. */
  patchRL(bitPos: number, v: number): void {
    const saved = this.bit;
    this.bit = bitPos;
    this.RL(v);
    this.bit = saved;
  }

  bytes(): Uint8Array {
    return this.buf.slice(0, (this.bit + 7) >> 3);
  }
}

/** Growable byte sink for file-level assembly. */
class ByteSink {
  private parts: Uint8Array[] = [];
  length = 0;

  push(bytes: Uint8Array | readonly number[]): void {
    const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    this.parts.push(arr);
    this.length += arr.length;
  }

  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let off = 0;
    for (const p of this.parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }
}

function u16le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff];
}

function u32le(v: number): number[] {
  const u = v >>> 0;
  return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
}

/** Signed modular char (7 data bits per byte, high bit = continuation, bit 0x40 of last byte = sign). */
function modularChar(v: number): number[] {
  const out: number[] = [];
  const neg = v < 0;
  let a = Math.abs(Math.trunc(v));
  while (a > 0x3f) {
    out.push((a & 0x7f) | 0x80);
    a = Math.floor(a / 128);
  }
  out.push(a | (neg ? 0x40 : 0));
  return out;
}

/** Modular short used for object sizes (15 data bits per LE word, bit 15 = continuation). */
function modularShort(size: number): number[] {
  if (size < 0x8000) return u16le(size);
  return [...u16le((size & 0x7fff) | 0x8000), ...u16le(size >>> 15)];
}

// ============================================================================
// Section sentinels
// ============================================================================

const SENT_FILE_HEADER_END = [0x95, 0xa0, 0x4e, 0x28, 0x99, 0x82, 0x1a, 0xe5, 0x5e, 0x41, 0xe0, 0x5f, 0x9d, 0x3a, 0x4d, 0x00];
const SENT_HEADER_START = [0xcf, 0x7b, 0x1f, 0x23, 0xfd, 0xde, 0x38, 0xa9, 0x5f, 0x7c, 0x68, 0xb8, 0x4e, 0x6d, 0x33, 0x5f];
const SENT_HEADER_END = [0x30, 0x84, 0xe0, 0xdc, 0x02, 0x21, 0xc7, 0x56, 0xa0, 0x83, 0x97, 0x47, 0xb1, 0x92, 0xcc, 0xa0];
const SENT_CLASSES_START = [0x8d, 0xa1, 0xc4, 0xb8, 0xc4, 0xa9, 0xf8, 0xc5, 0xc0, 0xdc, 0xf4, 0x5f, 0xe7, 0xcf, 0xb6, 0x8a];
const SENT_CLASSES_END = [0x72, 0x5e, 0x3b, 0x47, 0x3b, 0x56, 0x07, 0x3a, 0x3f, 0x23, 0x0b, 0xa0, 0x18, 0x30, 0x49, 0x75];
const SENT_THUMB_START = [0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28, 0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b];
const SENT_THUMB_END = [0xe0, 0xda, 0x92, 0xf8, 0x2b, 0xc9, 0xd7, 0xd7, 0x62, 0xa8, 0x35, 0xc0, 0x62, 0xbb, 0xef, 0xd4];
const SENT_2NDHDR_START = [0xd4, 0x7b, 0x21, 0xce, 0x28, 0x93, 0x9f, 0xbf, 0x53, 0x24, 0x40, 0x09, 0x12, 0x3c, 0xaa, 0x01];
const SENT_2NDHDR_END = [0x2b, 0x84, 0xde, 0x31, 0xd7, 0x6c, 0x60, 0x40, 0xac, 0xdb, 0xbf, 0xf6, 0xed, 0xc3, 0x55, 0xfe];

// ============================================================================
// Fixed object type numbers (ODA spec §"Object types") and R2000 classes
// ============================================================================

const T = {
  TEXT: 1,
  ATTRIB: 2,
  ATTDEF: 3,
  BLOCK: 4,
  ENDBLK: 5,
  SEQEND: 6,
  INSERT: 7,
  ARC: 17,
  CIRCLE: 18,
  LINE: 19,
  POINT: 27,
  SOLID: 31,
  DIMENSION_ORDINATE: 20,
  DIMENSION_LINEAR: 21,
  DIMENSION_ALIGNED: 22,
  DIMENSION_ANG3PT: 23,
  DIMENSION_RADIUS: 25,
  DIMENSION_DIAMETER: 26,
  VIEWPORT: 34,
  ELLIPSE: 35,
  DICTIONARY: 42,
  GROUP: 72,
  MTEXT: 44,
  TOLERANCE: 46,
  MLINE: 47,
  BLOCK_CONTROL: 48,
  BLOCK_HEADER: 49,
  LAYER_CONTROL: 50,
  LAYER: 51,
  STYLE_CONTROL: 52,
  STYLE: 53,
  LTYPE_CONTROL: 56,
  LTYPE: 57,
  VIEW_CONTROL: 60,
  UCS_CONTROL: 62,
  VPORT_CONTROL: 64,
  VPORT: 65,
  APPID_CONTROL: 66,
  APPID: 67,
  DIMSTYLE_CONTROL: 68,
  DIMSTYLE: 69,
  VX_CONTROL: 70,
  VX_TABLE_RECORD: 71,
  MLINESTYLE: 73,
  LWPOLYLINE: 77,
  HATCH: 78,
} as const;

const CLASS_DICTIONARYWDFLT = 500;
const CLASS_PLACEHOLDER = 501;
const CLASS_LAYOUT = 502;
/** Only listed when the drawing has a dimension link (DIMASSOC). */
const CLASS_DIMASSOC = 503;
/** Only listed when the drawing sets DIMLAYER (maal-paa-valgt-lag-01). */
const CLASS_DICTIONARYVAR = 504;
/** Only listed when the drawing has a clipped block copy (blok-beskaering-01); the classes before it are listed too. */
const CLASS_SPATIAL_FILTER = 505;
const CLASS_WIPEOUT = 506;
const CLASS_WIPEOUT_VARS = 507;
/** XRECORD has a fixed object type in R13–R2000. */
const T_XRECORD = 79;

const R2000_CLASSES: ReadonlyArray<{ num: number; cpp: string; dxf: string }> = [
  { num: CLASS_DICTIONARYWDFLT, cpp: 'AcDbDictionaryWithDefault', dxf: 'ACDBDICTIONARYWDFLT' },
  { num: CLASS_PLACEHOLDER, cpp: 'AcDbPlaceHolder', dxf: 'ACDBPLACEHOLDER' },
  { num: CLASS_LAYOUT, cpp: 'AcDbLayout', dxf: 'LAYOUT' },
];

/** AcDb::AcDbDwgVersion code for AC1015 ("saved by" bytes). */
const ACAD_DWG_VERSION_AC1015 = 0x17;
const CODEPAGE_ANSI_1252 = 30;

/** Lineweight enum table (index -> mm) shared by AutoCAD R2000+. */
const LWEIGHT_MM: readonly number[] = [
  0.0, 0.05, 0.09, 0.13, 0.15, 0.18, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.53, 0.6, 0.7, 0.8, 0.9, 1.0, 1.06, 1.2, 1.4,
  1.58, 2.0, 2.11,
];
/** DWG keeps a file's simple linetypes; one with text or shapes is written as before (linjetyper-bevares-01). */
const DWG_LINETYPES = { complex: false } as const;
const LW_BYLAYER = 29;
const LW_BYBLOCK = 30;
const LW_DEFAULT = 31;

function lineweightIndex(mm: number | undefined): number {
  if (mm === -2) return LW_BYBLOCK;
  if (mm === -3) return LW_DEFAULT;
  if (mm === undefined || mm === null || !Number.isFinite(mm) || mm < 0) return LW_BYLAYER;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < LWEIGHT_MM.length; i++) {
    const d = Math.abs(LWEIGHT_MM[i] - mm);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ============================================================================
// Text helpers (R2000 strings are 8-bit code-page; non-ASCII becomes AutoCAD `\U+XXXX`)
// ============================================================================

function toUnicodeEscapes(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return code >= 0x80 && code <= 0xffff ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}` : ' ';
  });
}

/**
 * Encode a single-line TEXT/ATTRIB/ATTDEF value (same escaping rules as the AC1004 writer). The arc symbol ⌒ is
 * kept (as \U+2312) like every other character: replacing it with "ARC " changed the user's text, and the label of an
 * exploded arc-length dimension, on the next DWG save without a word.
 */
function encodeText(s: string): string {
  return toUnicodeEscapes(
    s
      .replace(/\\(?=[uUmM]\+[0-9A-Fa-f]{4})/g, '\\U+005C')
      .replace(/%(?=%)/g, '\\U+0025')
      .replace(/\^([IJM])/g, '\\U+005E$1'),
  );
}

/** Encode an MTEXT payload (literal backslashes/braces escaped, newlines -> `\P`). */
function encodeMText(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) =>
      toUnicodeEscapes(
        line
          .replace(/\\/g, '\\\\')
          .replace(/\{/g, '\\{')
          .replace(/\}/g, '\\}')
          .replace(/\\\\(?=[uUmM]\+[0-9A-Fa-f]{4})/g, '\\\\{}')
          .replace(/%(?=%)/g, '%{}')
          .replace(/\^([IJM])/g, '^{}$1'),
      ),
    )
    .join('\\P');
}

/** Sanitize a symbol-table name (layer / style / block / linetype) for R2000. */
function sanitizeSymbolName(raw: string, fallback: string, allowLeadingStar = false): string {
  let s = (raw ?? '').trim();
  const star = allowLeadingStar && s.startsWith('*');
  if (star) s = s.slice(1);
  s = toUnicodeEscapes(s.replace(/[<>/":;?*|=,`]/g, '_').replace(/\\(?![uU]\+[0-9A-Fa-f]{4})/g, '_'));
  if (s.length > 250) s = s.slice(0, 250);
  if (!s) s = fallback;
  return star ? `*${s}` : s;
}

function uniqueName(base: string, used: Set<string>): string {
  let cand = base;
  let n = 2;
  while (used.has(cand.toUpperCase())) cand = `${base}_${n++}`;
  used.add(cand.toUpperCase());
  return cand;
}

function fontFileForStyle(ts: TextStyle): string {
  const original = originalFont(ts);
  if (original) return original.file;
  const b = Boolean(ts.bold);
  const it = Boolean(ts.italic);
  if (ts.fontFamily === 'mono') return b && it ? 'consolaz.ttf' : b ? 'consolab.ttf' : it ? 'consolai.ttf' : 'consola.ttf';
  if (ts.fontFamily === 'serif') return b && it ? 'timesbi.ttf' : b ? 'timesbd.ttf' : it ? 'timesi.ttf' : 'times.ttf';
  return b && it ? 'arialbi.ttf' : b ? 'arialbd.ttf' : it ? 'ariali.ttf' : 'arial.ttf';
}

function julianDate(ms: number): [number, number] {
  const jd = ms / 86400000 + 2440587.5;
  const day = Math.floor(jd);
  const msDay = Math.min(86399999, Math.max(0, Math.round((jd - day) * 86400000)));
  return [day, msDay];
}

function parseDateMs(iso: string | undefined, fallback: number): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : fallback;
}

/** Deterministic GUID-shaped string derived from a seed (FNV-1a), e.g. `{A1B2C3D4-....}`. */
function guidFromSeed(seed: string): string {
  let hex = '';
  let h = 0x811c9dc5;
  for (let round = 0; hex.length < 32; round++) {
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i) + round;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    hex += h.toString(16).toUpperCase().padStart(8, '0');
  }
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}}`;
}

// ============================================================================
// Primitive model (what the lowering pass produces and the serializer writes)
// ============================================================================

interface Sty {
  layer: number;
  color: number;
  /** The exact color (`#rrggbb`) when `color` is only its nearest index. */
  rgb?: string;
  /** 0 = ByLayer, 1 = ByBlock, 3 = explicit linetype handle */
  ltFlag: number;
  ltype: number;
  lw: number;
  ltscale: number;
  /** The object is hidden (DXF 60): it stays in the file and can be shown again. */
  invisible?: boolean;
}

interface TextSpec {
  p: Point2D;
  h: number;
  rot: number;
  /** 0 = left, 1 = center, 2 = right */
  align: number;
  wf: number;
  obl: number;
  style: number;
  text: string;
}

interface AttribSpec {
  sty: Sty;
  t: TextSpec;
  tag: string;
  flags: number;
}

type PrimBody =
  | { k: 'viewport'; width: number; height: number; view?: PaperViewport }
  | { k: 'hatch'; entity: HatchEntity; custom?: CustomPatDefinition; refs?: number[][] }
  | { k: 'mline'; wall: NonNullable<ReturnType<typeof mlineRecord>> }
  | { k: 'wipeout'; mask: NonNullable<ReturnType<typeof wipeoutRecord>> }
  | { k: 'line'; p1: Point2D; p2: Point2D }
  | { k: 'circle'; c: Point2D; r: number }
  | { k: 'arc'; c: Point2D; r: number; a0: number; a1: number }
  | { k: 'point'; p: Point2D; ang: number }
  | { k: 'lwpoly'; v: ReadonlyArray<{ x: number; y: number; bulge?: number; startWidth?: number; endWidth?: number }>; closed: boolean; width: number; eed?: EedBlock[] }
  | { k: 'text'; t: TextSpec; eed?: EedBlock[] }
  | { k: 'mtext'; p: Point2D; h: number; w: number; rot: number; text: string; spacing: number; style: number; lines: number }
  | { k: 'ellipse'; c: Point2D; major: Point2D; ratio: number; s: number; e: number }
  | { k: 'solid'; c1: Point2D; c2: Point2D; c3: Point2D; c4: Point2D }
  | { k: 'insert'; block: number; p: Point2D; sx: number; sy: number; rot: number; attribs: AttribSpec[]; eed?: EedBlock[]; clip?: InsertClipFilter }
  | { k: 'attdef'; t: TextSpec; tag: string; prompt: string; flags: number }
  /** A GD&T feature control frame (TOLERANCE): its text, direction and dimension style; the frame is drawn by the reader. */
  | { k: 'tolerance'; p: Point2D; dir: Point2D; text: string; dimstyle: number }
  | {
      k: 'dimension';
      /** Object type (`T.DIMENSION_*`). */
      type: number;
      /** Text middle point (DXF 11). */
      textMid: Point2D;
      /** The user moved the value to textMid (DXF 70 bit 128; flags 1 bit 0 cleared). */
      userPlaced?: boolean;
      /** User text (DXF 1); empty for the measured value. */
      userText: string;
      measurement: number;
      /** Horizontal direction (DXF 51) in radians; for ordinates minus the UCS X axis angle. Missing = 0. */
      horizDir?: number;
      /** The type-specific fields after the common dimension data, in file order. */
      tail: ReadonlyArray<{ p: Point2D } | { bd: number } | { rc: number }>;
      dimstyle: number;
      /** BLOCK_HEADER of the anonymous `*D` block holding the drawn geometry. */
      block: number;
      eed?: EedBlock[];
    };

/**
 * The object an entity is written as, when it is one native object of its own kind that a dimension link (DIMASSOC)
 * can point to (or a native dimension).
 */
function isNativePrim(prim: PrimBody, e: CadEntity): boolean {
  switch (e.type) {
    case 'line': case 'circle': case 'arc': case 'point': case 'ellipse':
      return prim.k === e.type;
    case 'polyline':
      return prim.k === 'lwpoly' && prim.v.length === e.vertices.length && prim.closed === Boolean(e.closed);
    case 'dimension':
      return prim.k === 'dimension';
    default:
      return false;
  }
}

/** `group`: the Desk2D group id of the model-space or sheet object this was written for (grupper-lagtilstande-gem-01). */
/** `eed`: XDATA of the object itself (a wire's connection, an array's layout, …). */
type Prim = PrimBody & { sty: Sty; group?: string; groupMember?: string; src?: string; eed?: EedBlock[] };

interface EedBlock {
  app: number;
  data: number[];
}

/** Build an R2000 EED payload of 1000-group strings (each ≤255 chars, code page ANSI_1252). */
/** `#rrggbb` when the color is stored as the nearest index `aci` and differs from it, so its exact value is kept. */
function exactColor(color: string, aci: number): string | undefined {
  const hex = color.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(hex) || aci !== hexToClosestAci(hex)) return undefined;
  return aciToHex(aci).toLowerCase() === hex ? undefined : hex;
}

function eedStrings(app: number, strings: readonly string[]): EedBlock {
  const data: number[] = [];
  for (const s of strings) {
    const str = s.length > 255 ? s.slice(0, 255) : s;
    // EED string: RC group code 0 (1000), RC length, RS code page stored big-endian
    data.push(0, str.length, (CODEPAGE_ANSI_1252 >>> 8) & 0xff, CODEPAGE_ANSI_1252 & 0xff);
    for (let i = 0; i < str.length; i++) data.push(str.charCodeAt(i) & 0xff);
  }
  return { app, data };
}

/**
 * AutoCAD's per-dimension style overrides as R2000 EED under `ACAD`: 1000 "DSTYLE", 1002 "{", then pairs of
 * 1070 dimvar code and its value (1040 real, 1070 / 1071 integer, 1000 string), 1002 "}". Null when there is
 * nothing to override or a value cannot be stored.
 */
function dstyleEed(app: number, entries: ReadonlyArray<[number, number, string | number]>): EedBlock | null {
  if (!entries.length) return null;
  const data: number[] = [];
  const bytes = (n: number, size: number) => {
    for (let i = 0; i < size; i++) data.push(Number((BigInt.asUintN(size * 8, BigInt(n)) >> BigInt(8 * i)) & 0xffn));
  };
  const str = (s: string) => {
    const t = s.slice(0, 255);
    data.push(0, t.length, (CODEPAGE_ANSI_1252 >>> 8) & 0xff, CODEPAGE_ANSI_1252 & 0xff);
    for (let i = 0; i < t.length; i++) data.push(t.charCodeAt(i) & 0xff);
  };
  const int16 = (n: number) => { data.push(70); bytes(Math.round(n), 2); };
  str('DSTYLE');
  data.push(2, 0);
  for (const [dimvar, code, raw] of entries) {
    const n = Number(raw);
    if (code === 1000) {
      const encoded = encodeText(String(raw));
      if (!/^[\x20-\x7e]*$/.test(encoded)) continue;
      int16(dimvar);
      str(encoded);
    } else if (code === 1040 && Number.isFinite(n)) {
      int16(dimvar);
      data.push(40);
      const f = new DataView(new ArrayBuffer(8));
      f.setFloat64(0, n, true);
      for (let i = 0; i < 8; i++) data.push(f.getUint8(i));
    } else if (code === 1070 && Number.isInteger(Math.round(n)) && Math.abs(n) < 32768) {
      int16(dimvar);
      int16(n);
    } else if (code === 1071 && Number.isFinite(n)) {
      int16(dimvar);
      data.push(71);
      bytes(Math.round(n), 4);
    }
  }
  data.push(2, 1);
  return { app, data };
}

/** Serialize a Desk2D metadata object into ASCII-only JSON chunks (non-ASCII as JSON `\uXXXX`). */
function jsonEedChunks(meta: Record<string, unknown>): string[] | null {
  const json = JSON.stringify(meta).replace(
    /[\u007f-\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  // AutoCAD caps XDATA at 16 KB per object; skip (rather than corrupt) oversized payloads.
  if (json.length > 15000) return null;
  const chunks: string[] = [];
  for (let i = 0; i < json.length; i += 255) chunks.push(json.slice(i, i + 255));
  return chunks;
}

/**
 * Visibility states list block entity indices; when one entity is written as several objects (or skipped),
 * map each index to the indices of the objects it became so the states still point at the same geometry.
 */
export function remapVisibilityStates(block: BlockDefinition, ranges: readonly (readonly [number, number])[]): BlockDefinition {
  const params = block.dynamicParams;
  if (!params?.some((p) => p.kind === 'visibility' && p.states)) return block;
  const identity = ranges.every(([a, b], i) => a === i && b === i + 1);
  if (identity) return block;
  const mapIdx = (i: number): number[] => {
    const r = ranges[i];
    if (!r) return [];
    const out: number[] = [];
    for (let k = r[0]; k < r[1]; k++) out.push(k);
    return out;
  };
  return {
    ...block,
    dynamicParams: params.map((p) =>
      p.kind === 'visibility' && p.states
        ? { ...p, states: Object.fromEntries(Object.entries(p.states).map(([name, idx]) => [name, idx.flatMap(mapIdx)])) }
        : p,
    ),
  };
}

/** Serialize Desk2D block metadata into ASCII-only JSON chunks (non-ASCII as JSON `\uXXXX`). */
function desk2dBlockMetaChunks(block: BlockDefinition): string[] | null | 'tooLarge' {
  const meta: Record<string, unknown> = { v: 1 };
  let any = false;
  if (block.dynamicParams && block.dynamicParams.length > 0) {
    meta.dynamicParams = block.dynamicParams;
    any = true;
  }
  if (block.attrParamLinks && block.attrParamLinks.length > 0) {
    meta.attrParamLinks = block.attrParamLinks;
    any = true;
  }
  if (block.autoWipeout !== undefined) {
    meta.autoWipeout = block.autoWipeout;
    any = true;
  }
  if (block.wipeoutPadding !== undefined) {
    meta.wipeoutPadding = block.wipeoutPadding;
    any = true;
  }
  if (block.connectionPins && block.connectionPins.length > 0) {
    meta.connectionPins = block.connectionPins;
    any = true;
  }
  if (block.description) {
    meta.description = block.description;
    any = true;
  }
  // A block drawn in its own unit (a standard part in mm) keeps it after a save and open (indsaet-tommer-rest-01).
  if (block.units) {
    meta.units = block.units;
    any = true;
  }
  if (!any) return null;
  return jsonEedChunks(meta) ?? 'tooLarge';
}

/**
 * DESK2D XDATA stored on the INSERT of an anonymous (`*U`) dynamic-block instance: the original block
 * name (as written to the file) plus the copy's dynamic values, so Desk2D restores an editable copy.
 */
function desk2dDynamicInsertChunks(blockName: string, e: InsertEntity): string[] | null {
  const insert: Record<string, unknown> = { block: blockName, dynamicValues: e.dynamicValues ?? {} };
  if (e.attributeOverrides && Object.keys(e.attributeOverrides).length > 0) {
    const withOverrides = jsonEedChunks({ v: 1, insert: { ...insert, attributeOverrides: e.attributeOverrides } });
    if (withOverrides) return withOverrides;
  }
  return jsonEedChunks({ v: 1, insert });
}

// ============================================================================
// Main entry point
// ============================================================================

/**
 * Serialize a `CadDocument` into a genuine AutoCAD 2000 (`AC1015`) binary `.dwg` file.
 */
export function writeDwgR2000(doc: CadDocument, opts: WriteDwgR2000Options = {}): Uint8Array {
  return writeDwgR2000WithReport(doc, opts).bytes;
}

/** Result of {@link writeDwgR2000WithReport}. */
export interface DwgR2000WriteReport {
  bytes: Uint8Array;
  /** Objects left out because they could not be converted (malformed data, unloaded xrefs, …). */
  skipped: number;
  /** The skipped objects counted by Desk2D entity type. */
  skippedByType: Record<string, number>;
  /**
   * Objects written as plain geometry instead of an editable native object (dimension, hatch, spline,
   * table, leader, …), counted by Desk2D entity type. Only top-level objects of model space, the layouts
   * and the block definitions are counted, not the pieces they are lowered to.
   */
  simplified: Record<string, number>;
  /** Associative dimensions written as fixed dimensions: the file cannot point to their geometry (maal-kobling-dxf-dwg-01). */
  dimensionLinksLost: number;
  /**
   * Native user viewports (kept), with any trimmed or omitted Desk2D-only metadata counted separately.
   * The overall paper views are implicit in the sheet count.
   */
  layoutViewports: { kept: number; trimmed: number; dropped: number };
  /**
   * Blocks whose Desk2D data (grips, field links, visibility states, …) was too large for one object's XDATA
   * and is NOT in the file: the geometry and fields are written, the grips are not.
   */
  blockMetaDropped: string[];
  /** Page Setup fields the file cannot keep the way the user sees them (named per sheet and field). */
  titleFields: TitleFieldIssue[];
  /**
   * XREF copies written as INSERTs of named blocks on `FILE$0$LAYER` layers. Desk2D opens them again as XREFs; other
   * programs show blocks without the link to the source file.
   */
  xrefs: number;
  wblockRulesKept: number;
  /**
   * Associative arrays kept as Desk2D XDATA on their own objects (Desk2D opens them as arrays again, other programs see
   * the objects), and arrays written as separate objects only (dwg-moenster-advarsel-01).
   */
  arrays: { kept: number; lost: number };
  productionLost: boolean;
}

/** One sentence for the user about layout viewports in an R2000 file, or '' when there were none. */
export function describeLayoutViewportReport(r: DwgR2000WriteReport['layoutViewports']): string {
  const limited = r.trimmed + r.dropped;
  return limited ? `${limited} native layout viewport(s) saved without some Desk2D settings (XDATA size limit).` : '';
}

/** One sentence about blocks whose grips / Desk2D data did not fit in the file, or '' when none. */
export function describeBlockMetaDropped(names: readonly string[]): string {
  if (names.length === 0) return '';
  const list = names.slice(0, 3).map((n) => `"${n}"`).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  return `The grips and other Desk2D block data of ${list} were too large to store and are not in the file (geometry and fields are).`;
}

/**
 * Like {@link writeDwgR2000}, but also reports which objects were skipped or simplified, so the UI can tell
 * the user what will not come back as an editable object in other CAD programs.
 */
export function writeDwgR2000WithReport(doc: CadDocument, opts: WriteDwgR2000Options = {}): DwgR2000WriteReport {
  // Sheets showing Desk2D's title block get it as a block with attributes, so other programs show the fields.
  // A name twice in another letter case would be dropped (one layer, one block): write the second under a free name.
  const fileDoc = sheetDrawingForExchange(withFileTitleBlocks(resolveTableNameCase(withModelSizes(doc)).doc));
  const builder = new R2000Builder(fileDoc, opts);
  const bytes = builder.build();
  return {
    bytes,
    skipped: builder.skipped,
    skippedByType: builder.skippedByType,
    simplified: builder.simplified,
    dimensionLinksLost: builder.dimensionLinksLost,
    layoutViewports: { ...builder.layoutViewports },
    blockMetaDropped: [...builder.blockMetaDropped],
    titleFields: titleFieldReport(doc, fileDoc, builder.sheetFieldsDropped),
    xrefs: builder.xrefs,
    productionLost: builder.productionLost,
    wblockRulesKept: builder.wblockRulesKept,
    arrays: { kept: builder.arraysKept, lost: builder.arraysLost },
  };
}

/**
 * The title-block fields a DWG cannot keep the way the user sees them. When a sheet's fields did not fit in the Desk2D
 * data and no title block on the sheet carries them (title block off, or the sheet's own objects in its place), they
 * are lost: that is said instead of the other notes for that sheet.
 */
function titleFieldReport(doc: CadDocument, fileDoc: CadDocument, dropped: readonly LayoutConfig[]): TitleFieldIssue[] {
  const lost = dropped
    .filter((l) => {
      const written = fileDoc.layouts?.find((f) => f.id === l.id);
      return !written?.paperEntities?.some((e) => isDesk2dTitleBlock(e, fileDoc));
    })
    .map((l) => ({ sheet: l.name, kind: 'tooLong' as const, fields: filledTitleFields(l, doc.name) }))
    .filter((i) => i.fields.length > 0);
  const lostSheets = new Set(lost.map((i) => i.sheet));
  return [...titleFieldIssues(doc).filter((i) => !lostSheets.has(i.sheet)), ...lost];
}

interface BlockOut {
  name: string;
  header: number;
  blockEnt: number;
  endblk: number;
  entmode: number;
  basePoint: Point2D;
  prims: Prim[];
  handles: number[];
  inserts: number[];
  layout: number;
  anonymous: boolean;
  hasAttDefs: boolean;
  description: string;
  eed: EedBlock[];
}

interface LayoutOut {
  handle: number;
  name: string;
  tab: number;
  block: number;
  activeVport: number;
  isModel: boolean;
}

// The bundled LibreDWG reader returns no vertices above this limit per LWPOLYLINE.
const MAX_LWPOLYLINE_VERTICES = 20000;

class R2000Builder {
  private readonly doc: CadDocument;
  private readonly opts: WriteDwgR2000Options;
  private nextHandle = 0x10;
  private loweringPaperSpace = false;
  private readonly objects = new Map<number, Uint8Array>();

  // Fixed control objects & dictionaries
  private readonly H_BLOCK_CONTROL = 0x1;
  private readonly H_LAYER_CONTROL = 0x2;
  private readonly H_STYLE_CONTROL = 0x3;
  private readonly H_LTYPE_CONTROL = 0x5;
  private readonly H_VIEW_CONTROL = 0x6;
  private readonly H_UCS_CONTROL = 0x7;
  private readonly H_VPORT_CONTROL = 0x8;
  private readonly H_APPID_CONTROL = 0x9;
  private readonly H_DIMSTYLE_CONTROL = 0xa;
  private readonly H_VX_CONTROL = 0xb;
  private readonly H_NOD = 0xc;
  private readonly H_GROUP_DICT = 0xd;
  private readonly H_PLOTSTYLE_DICT = 0xe;
  private readonly H_PLACEHOLDER = 0xf;

  private H_LAYOUT_DICT = 0;
  private H_MLSTYLE_DICT = 0;
  private H_MLSTYLE = 0;
  private H_PLOTSETTINGS_DICT = 0;
  private H_VPORT_ACTIVE = 0;
  private H_APPID_ACAD = 0;
  private H_APPID_DESK2D = 0;
  private H_APPID_COLOR = 0;
  /** Registered only, no data: MTEXT spacing in this file is the AutoCAD factor (see DESK2D_TEXT_CAP_APPID). */
  private H_APPID_TEXTCAP = 0;
  private H_APPID_HEIGHT = 0;
  private H_LT_BYBLOCK = 0;
  private H_LT_BYLAYER = 0;
  private H_LT_CONTINUOUS = 0;
  private H_STYLE_STANDARD = 0;
  private H_DIMSTYLE_ACTIVE = 0;

  private layers: Array<{ handle: number; name: string; layer: Layer }> = [];
  private readonly viewportHeaders = new Map<number, number>();
  private readonly layerByKey = new Map<string, number>();
  private layer0 = 0;
  private ltypes: Array<{ handle: number; name: string; desc: string; dashes: number[] }> = [];
  private readonly ltypeByKey = new Map<string, number>();
  private styles: Array<{ handle: number; name: string; style: TextStyle }> = [];
  private readonly styleByKey = new Map<string, number>();
  private readonly inlineStyleByKey = new Map<string, number>();
  private styleDefsByKey = new Map<string, TextStyle>();
  private dimstyles: Array<{ handle: number; name: string; ds: DimStyle }> = [];

  private modelSpace!: BlockOut;
  private paperSpace!: BlockOut;
  /** Further paper-space layouts (`*Paper_Space0`, `*Paper_Space1`, …), paired with their Desk2D layout. */
  private extraPaper: Array<{ out: BlockOut; layout: LayoutConfig }> = [];
  private firstPaperLayout: LayoutConfig | undefined;
  private userBlocks: BlockOut[] = [];
  /** Anonymous `*U` blocks holding the resolved geometry of dynamic-block copies. */
  private anonBlocks: BlockOut[] = [];
  private readonly anonByKey = new Map<string, BlockOut>();
  private readonly spaceAnonByKey = new Map<string, BlockOut>();
  private fieldSpace: FieldEvalContext['space'] | undefined = 'model';
  private preserveSpaceFields = false;
  private nextAnonIndex = 1;
  private nextDimIndex = 1;
  private readonly usedBlockNames = new Set<string>(['*MODEL_SPACE', '*PAPER_SPACE']);
  private readonly blockByName = new Map<string, BlockOut>();
  private readonly paperSizeByLayout = new Map<number, { w: number; h: number; name: string }>();

  skipped = 0;
  readonly skippedByType: Record<string, number> = {};
  readonly simplified: Record<string, number> = {};
  readonly layoutViewports = { kept: 0, trimmed: 0, dropped: 0 };
  /** Sheets whose Page Setup fields were too large for the Desk2D XDATA. */
  readonly sheetFieldsDropped: LayoutConfig[] = [];
  readonly blockMetaDropped: string[] = [];
  /** XREF copies written as INSERTs of named blocks (dwg-xref-tab-01). */
  xrefs = 0;
  /** One block per distinct XREF content (name, objects and layer settings). */
  private readonly xrefBlocks: BlockOut[] = [];
  private readonly xrefByKey = new Map<string, { out: BlockOut; children: CadEntity[]; renamed: Record<string, string> }>();
  private readonly blockRefs = new Map<string, Set<string>>();
  private layouts: LayoutOut[] = [];

  private readonly bbox: BBox | null;
  private readonly isMetric: boolean;
  /** GROUP handle per Desk2D group id, and the GROUP the entity being written points back to. */
  private readonly groupHandles = new Map<string, number>();
  private pendingReactor = 0;
  /** Dimensions, hatches and block clips share extra reactors and extension dictionary per written entity handle. */
  private readonly dimAssocLinks = new Map<number, { reactors: number[]; xdic: number }>();
  private pendingDimAssoc: { reactors: number[]; xdic: number } | undefined;
  private dimAssocUsed = false;
  /** A clipped block copy was written with its SPATIAL_FILTER (blok-beskaering-01). */
  private clipFilterUsed = false;
  private dictVarUsed = false;
  dimensionLinksLost = 0;
  wblockRulesKept = 0;
  /** Associative arrays kept as Desk2D XDATA on their objects, and those written as separate objects (dwg-moenster-advarsel-01). */
  arraysKept = 0;
  arraysLost = 0;
  productionLost = false;

  constructor(doc: CadDocument, opts: WriteDwgR2000Options) {
    this.doc = doc;
    this.opts = opts;
    let bb: BBox | null = null;
    try {
      // The extents fit what the file holds: PDF underlays are left out (underlag-i-dxf-01).
      const raw = documentBBox(withoutImages(withoutPdfUnderlays(doc)));
      bb = isBBoxValid(raw) ? raw : null;
    } catch {
      bb = null;
    }
    this.bbox = bb;
    const u = doc.settings?.units ?? 'mm';
    this.isMetric = u !== 'in' && u !== 'ft';
  }

  private alloc(): number {
    return this.nextHandle++;
  }

  // --------------------------------------------------------------------------
  // Build pipeline
  // --------------------------------------------------------------------------

  build(): Uint8Array {
    this.allocateTables();
    this.allocateBlocks();
    this.lowerAllSpaces();
    // After lowering: XREF layers are added while their objects are written.
    this.attachLayerColors();

    // Allocate every entity handle up front, so each BLOCK_HEADER lists all INSERTs that reference it
    // (including INSERTs inside blocks written after it).
    const all = this.allBlocks();
    const byHeader = new Map(all.map((b) => [b.header, b] as [number, BlockOut]));
    for (const b of all) {
      b.handles = b.prims.map(() => this.alloc());
      for (let i = 0; i < b.prims.length; i++) {
        const prim = b.prims[i];
        if (prim.k === 'insert') byHeader.get(prim.block)?.inserts.push(b.handles[i]);
      }
    }
    if (this.opts.wblock && this.doc.constraints?.length) {
      const handles = new Map<string, string>();
      this.modelSpace.prims.forEach((prim, i) => {
        if (prim.src) handles.set(prim.src, this.modelSpace.handles[i].toString(16).toUpperCase());
      });
      const wblock = wblockData(this.doc, handles);
      const chunks = wblock.rules.length && jsonEedChunks({ v: 1, wblock });
      if (chunks) {
        const data = eedStrings(this.H_APPID_DESK2D, chunks);
        // Share the model-space XDATA budget with exact layer colours.
        if (this.modelSpace.eed.reduce((n, b) => n + b.data.length, data.data.length) <= 16000) {
          this.modelSpace.eed.push(data);
          this.wblockRulesKept = wblock.rules.length;
        }
      }
    }
    // R2000 infers the overall viewport (ID 1) from the first entity in each paper block.
    for (const layout of this.layouts) {
      if (!layout.isModel) layout.activeVport = byHeader.get(layout.block)!.handles[0];
    }
    this.writeControls();
    this.writeTableRecords();
    this.writeDictionariesAndLayouts();
    this.writeGroups();
    this.writeDimAssocs();
    this.writeClipFilters(all);
    this.linkHatches(all);
    for (const b of all) this.writeBlock(b);

    return this.assembleFile();
  }

  private allBlocks(): BlockOut[] {
    return [this.modelSpace, this.paperSpace, ...this.extraPaper.map((p) => p.out), ...this.userBlocks, ...this.xrefBlocks, ...this.anonBlocks];
  }

  private allocateTables(): void {
    const doc = this.doc;
    // Linetypes: ByBlock, ByLayer, Continuous + every Desk2D linetype
    this.H_LT_BYBLOCK = this.alloc();
    this.H_LT_BYLAYER = this.alloc();
    this.H_LT_CONTINUOUS = this.alloc();
    this.ltypes.push({ handle: this.H_LT_CONTINUOUS, name: 'Continuous', desc: 'Solid line', dashes: [] });
    this.ltypeByKey.set('CONTINUOUS', this.H_LT_CONTINUOUS);
    this.ltypeByKey.set('BYBLOCK', this.H_LT_BYBLOCK);
    this.ltypeByKey.set('BYLAYER', this.H_LT_BYLAYER);
    // linjetype-skala-03: built-in linetypes with the drawing's own lengths, then the file's other dashed linetypes.
    // linjetyper-bevares-01: with the file's spelling and description; one with text or shapes DWG does not keep.
    for (const name of [...Object.keys(LINETYPE_DASHES), ...extraLinetypeNames(doc.settings, DWG_LINETYPES)]) {
      if (name === 'CONTINUOUS') continue;
      const h = this.alloc();
      const def = linetypeDefinitionOf(doc.settings, name);
      this.ltypes.push({ handle: h, name: def?.name ?? name, desc: def?.description ?? name, dashes: exchangeLinetypePattern(doc.settings, name) });
      this.ltypeByKey.set(name.toUpperCase(), h);
    }

    // Text styles: Standard + document styles
    const usedStyle = new Set<string>(['STANDARD']);
    const stdFound = (doc.textStyles ?? []).find((ts) => ts.name?.trim().toLowerCase() === 'standard');
    this.H_STYLE_STANDARD = this.alloc();
    const std: TextStyle = stdFound ?? {
      name: 'Standard',
      fontFamily: 'sans',
      height: 0,
      widthFactor: 1,
      obliqueDeg: 0,
      bold: false,
      italic: false,
    };
    this.styles.push({ handle: this.H_STYLE_STANDARD, name: 'Standard', style: std });
    this.styleByKey.set('standard', this.H_STYLE_STANDARD);
    this.styleDefsByKey.set('standard', std);
    for (const ts of doc.textStyles ?? []) {
      const key = ts.name?.trim().toLowerCase();
      if (!key || this.styleByKey.has(key)) continue;
      const name = uniqueName(sanitizeSymbolName(ts.name, 'STYLE'), usedStyle);
      const h = this.alloc();
      this.styles.push({ handle: h, name, style: ts });
      this.styleByKey.set(key, h);
      this.styleDefsByKey.set(key, ts);
    }
    const scanInlineStyles = (list: readonly CadEntity[]) => {
      for (const ent of list) {
        if (ent.type !== 'text' && ent.type !== 'mtext' && ent.type !== 'leader') continue;
        if (ent.fontFamily === undefined && ent.bold === undefined && ent.italic === undefined) continue;
        const baseKey = ent.styleName?.trim().toLowerCase();
        const base = (baseKey && this.styleDefsByKey.get(baseKey)) || std;
        const baseHandle = (baseKey && this.styleByKey.get(baseKey)) || this.H_STYLE_STANDARD;
        const effFam = ent.fontFamily ?? base.fontFamily ?? 'sans';
        const effBold = Boolean(ent.bold ?? base.bold);
        const effItalic = Boolean(ent.italic ?? base.italic);
        if (effFam === (base.fontFamily ?? 'sans') && effBold === Boolean(base.bold) && effItalic === Boolean(base.italic)) continue;
        const inlineKey = `${baseHandle}|${effFam}|${effBold ? 1 : 0}|${effItalic ? 1 : 0}`;
        if (this.inlineStyleByKey.has(inlineKey)) continue;
        const famTag = effFam === 'mono' ? 'Mono' : effFam === 'serif' ? 'Serif' : 'Sans';
        const weightTag = effBold && effItalic ? '_BI' : effBold ? '_B' : effItalic ? '_I' : '';
        const basePrefix = baseHandle === this.H_STYLE_STANDARD ? 'Desk2D' : sanitizeSymbolName(base.name, 'STYLE');
        const name = uniqueName(sanitizeSymbolName(`${basePrefix}_${famTag}${weightTag}`, 'STYLE'), usedStyle);
        const h = this.alloc();
        const synth: TextStyle = { ...base, name, fontFamily: effFam, bold: effBold, italic: effItalic, sourceFont: undefined };
        this.styles.push({ handle: h, name, style: synth });
        this.inlineStyleByKey.set(inlineKey, h);
      }
    };
    scanInlineStyles(doc.entities);
    for (const lay of doc.layouts ?? []) if (lay.paperEntities?.length) scanInlineStyles(lay.paperEntities);
    for (const blk of Object.values(doc.blocks ?? {})) if (blk.entities?.length) scanInlineStyles(blk.entities);

    // Layers: '0' first
    const usedLayer = new Set<string>();
    const ordered = [...doc.layers.filter((l) => l.name === '0'), ...doc.layers.filter((l) => l.name !== '0')];
    if (!ordered.some((l) => l.name === '0')) {
      ordered.unshift({
        name: '0',
        color: '#ffffff',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });
    }
    for (const layer of ordered) {
      const key = (layer.name || '0').toLowerCase();
      if (this.layerByKey.has(key)) continue;
      const name = uniqueName(sanitizeSymbolName(layer.name, 'LAYER'), usedLayer);
      const h = this.alloc();
      this.layers.push({ handle: h, name, layer });
      this.layerByKey.set(key, h);
    }
    this.layer0 = this.layerByKey.get('0') ?? this.layers[0].handle;

    // APPIDs
    this.H_APPID_ACAD = this.alloc();
    this.H_APPID_DESK2D = this.alloc();
    this.H_APPID_COLOR = this.alloc();
    this.H_APPID_TEXTCAP = this.alloc();
    if (hasPaperHeight(this.doc)) this.H_APPID_HEIGHT = this.alloc();

    // DIMSTYLEs: Standard + active + named document styles
    const usedDim = new Set<string>();
    const addDim = (name: string, ds: DimStyle): number => {
      const key = name.toUpperCase();
      const existing = this.dimstyles.find((d) => d.name.toUpperCase() === key);
      if (existing) return existing.handle;
      usedDim.add(key);
      const h = this.alloc();
      this.dimstyles.push({ handle: h, name, ds });
      return h;
    };
    // Standard keeps its own values (#176): the active style when Standard is active (the newest values), else the
    // drawing's own Standard in any case, else the app's neutral defaults. Never the values of another active style.
    const activeName = sanitizeSymbolName(doc.dimStyle?.name || 'Standard', 'Standard');
    const isStandard = (name: string) => name.toUpperCase() === 'STANDARD';
    const ownStandard = isStandard(activeName)
      ? doc.dimStyle
      : (doc.dimStyles ?? []).find((ds) => ds?.name && isStandard(sanitizeSymbolName(ds.name, 'DIMSTYLE')));
    addDim('Standard', ownStandard ?? { ...createDefaultDimStyle(doc.settings?.units ?? 'mm'), name: 'Standard' });
    this.H_DIMSTYLE_ACTIVE = addDim(activeName, doc.dimStyle);
    for (const ds of doc.dimStyles ?? []) {
      if (!ds?.name) continue;
      addDim(sanitizeSymbolName(ds.name, 'DIMSTYLE'), ds);
    }

    // VPORT, dictionaries, MLINESTYLE
    this.H_VPORT_ACTIVE = this.alloc();
    this.H_LAYOUT_DICT = this.alloc();
    this.H_MLSTYLE_DICT = this.alloc();
    this.H_MLSTYLE = this.alloc();
    this.H_PLOTSETTINGS_DICT = this.alloc();
  }

  private newBlockOut(name: string, entmode: number, basePoint: Point2D): BlockOut {
    return {
      name,
      header: this.alloc(),
      blockEnt: this.alloc(),
      endblk: this.alloc(),
      entmode,
      basePoint,
      prims: [],
      handles: [],
      inserts: [],
      layout: 0,
      anonymous: false,
      hasAttDefs: false,
      description: '',
      eed: [],
    };
  }

  /** Exact layer colors that have no palette index of their own, as DESK2D_COLOR XDATA on the *Model_Space block. */
  private attachLayerColors(): void {
    const layers: Record<string, string> = {};
    for (const { name, layer } of this.layers) {
      const rgb = exactColor(layer.color, layerColorAci(layer));
      if (rgb) layers[name] = rgb;
    }
    if (!Object.keys(layers).length) return;
    const chunks = jsonEedChunks({ v: 1, layers });
    if (chunks) this.modelSpace.eed.push(eedStrings(this.H_APPID_COLOR, chunks));
  }

  private allocateBlocks(): void {
    this.modelSpace = this.newBlockOut('*Model_Space', 2, { x: 0, y: 0 });
    this.paperSpace = this.newBlockOut('*Paper_Space', 1, { x: 0, y: 0 });
    const modelLayout: LayoutOut = {
      handle: this.alloc(),
      name: 'Model',
      tab: 0,
      block: this.modelSpace.header,
      activeVport: this.H_VPORT_ACTIVE,
      isModel: true,
    };
    this.modelSpace.layout = modelLayout.handle;
    this.layouts = [modelLayout];

    // Every Desk2D layout becomes its own paper-space layout: the first one owns `*Paper_Space`, the
    // others get `*Paper_Space0`, `*Paper_Space1`, … (block records whose entities carry an explicit owner).
    const docLayouts = (this.doc.layouts ?? []).filter((l): l is LayoutConfig => Boolean(l));
    const usedLayoutNames = new Set<string>(['MODEL']);
    const paperCount = Math.max(1, docLayouts.length);
    for (let i = 0; i < paperCount; i++) {
      const src = docLayouts[i];
      let out: BlockOut;
      if (i === 0) {
        out = this.paperSpace;
        this.firstPaperLayout = src;
      } else {
        out = this.newBlockOut(`*Paper_Space${i - 1}`, 0, { x: 0, y: 0 });
        this.usedBlockNames.add(out.name.toUpperCase());
        this.extraPaper.push({ out, layout: src });
      }
      const lyt: LayoutOut = {
        handle: this.alloc(),
        name: uniqueName(sanitizeSymbolName(src?.name || `Layout${i + 1}`, `Layout${i + 1}`), usedLayoutNames),
        tab: i + 1,
        block: out.header,
        activeVport: 0,
        isModel: false,
      };
      out.layout = lyt.handle;
      this.layouts.push(lyt);
      const paper = this.paperSizeOf(src);
      this.paperSizeByLayout.set(lyt.handle, paper);
      const sty: Sty = { layer: this.layer0, color: 256, ltFlag: 0, ltype: 0, lw: LW_BYLAYER, ltscale: 1 };
      out.prims.push({ k: 'viewport', sty, width: paper.w, height: paper.h });
      for (const view of src?.viewports ?? []) {
        out.prims.push({ k: 'viewport', sty, width: view.width, height: view.height, view });
      }
      // Page Setup fields (title block on/off, title, drawing number …) that the reader's defaults would lose.
      const sheet = src ? sheetFieldsForFile(src, this.doc.name) : null;
      if (sheet) {
        const chunks = jsonEedChunks({ v: 1, layoutName: lyt.name, sheet });
        if (chunks) out.eed.push(eedStrings(this.H_APPID_DESK2D, chunks));
        else this.sheetFieldsDropped.push(src!);
      }
    }

    const used = this.usedBlockNames;
    for (const [key, block] of Object.entries(this.doc.blocks ?? {})) {
      if (!block || !Array.isArray(block.entities)) continue;
      const rawName = block.name || key;
      const name = uniqueName(sanitizeSymbolName(rawName, 'BLOCK', true), used);
      const out = this.newBlockOut(name, 0, block.basePoint ?? { x: 0, y: 0 });
      out.anonymous = name.startsWith('*');
      out.hasAttDefs = (block.attDefs?.length ?? 0) > 0;
      out.description = block.description ? encodeText(block.description) : '';
      // Desk2D metadata (grips etc.) is attached after lowering: visibility states need the written object indices.
      this.userBlocks.push(out);
      this.blockByName.set(key, out);
      const refs = new Set<string>();
      for (const e of block.entities) if (e?.type === 'insert') refs.add(e.blockName);
      this.blockRefs.set(key, refs);
    }
  }

  /** Physical paper size of a Desk2D layout in mm (landscape/portrait as configured). */
  private paperSizeOf(l: LayoutConfig | undefined): { w: number; h: number; name: string } {
    const sz = l?.paperSize ? PAPER_SIZES_MM[l.paperSize] : undefined;
    if (!sz) return this.isMetric ? { w: 297, h: 210, name: 'ISO_A4_(297.00_x_210.00_MM)' } : { w: 279.4, h: 215.9, name: 'Letter' };
    const landscape = l?.orientation !== 'portrait';
    const w = landscape ? Math.max(sz.width, sz.height) : Math.min(sz.width, sz.height);
    const h = landscape ? Math.min(sz.width, sz.height) : Math.max(sz.width, sz.height);
    const name = /^A\d$/.test(l!.paperSize) ? `ISO_${l!.paperSize}_(${w.toFixed(2)}_x_${h.toFixed(2)}_MM)` : l!.paperSize.replace(' ', '_');
    return { w, h, name };
  }

  /** True when `from` (transitively) inserts `target` — used to break cyclic block references. */
  private reaches(from: string, target: string): boolean {
    if (from === target) return true;
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === target) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const n of this.blockRefs.get(cur) ?? []) stack.push(n);
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // Lowering Desk2D entities to native R2000 primitives
  // --------------------------------------------------------------------------

  /** A model-space or sheet object: everything it is written as belongs to its group. */
  private lowerTop(out: Prim[], e: CadEntity): void {
    const start = out.length;
    // A free field (ATTDEF outside a block) is written as ATTDEF, as AutoCAD keeps it (insert-feltvaerdier-01).
    if (e.type === 'text' && e.attDef) {
      const prim = this.attDefPrim(freeFieldDef(e), { x: 0, y: 0 });
      out.push(e.visible === false ? { ...prim, sty: { ...prim.sty, invisible: true } } : prim);
    } else this.lowerSource(out, e, null);
    if (out.length === start + 1 && isNativePrim(out[start], e)) out[start].src = e.id;
    if (!e.groupId) return;
    for (let i = start; i < out.length; i++) {
      out[i].group = e.groupId;
      out[i].groupMember = e.id;
    }
  }

  private lowerAllSpaces(): void {
    const doc = this.doc;
    const roles = wireNetRoles(doc);
    /** Model-space objects written as exactly one object of the file. */
    const single = new Map<string, Prim>();
    const marks = railMarks(doc);
    for (const e of marks.length ? [...doc.entities, ...marks] : doc.entities) {
      const start = this.modelSpace.prims.length;
      this.lowerTop(this.modelSpace.prims, e);
      // A wire or pipe connection (FR-044) is kept on the wire and its number, so Desk2D can restore it on open.
      const net = roles.wires.get(e.id), label = roles.labels.get(e.id);
      const prim = this.modelSpace.prims.length === start + 1 ? this.modelSpace.prims[start] : undefined;
      if (prim) single.set(e.id, prim);
      const tag = railXdata(e);
      if (tag && prim) {
        prim.eed = [...(prim.eed ?? []), eedStrings(this.H_APPID_DESK2D, tag)];
      } else if (net && prim?.k === 'lwpoly') {
        const chunks = wireNetXdataStrings(net, prim.v);
        if (chunks.length) prim.eed = [eedStrings(this.H_APPID_DESK2D, [WIRE_NET_XDATA_TAG, ...chunks])];
      } else if (label && prim?.k === 'text') {
        prim.eed = [...(prim.eed ?? []), eedStrings(this.H_APPID_DESK2D, [WIRE_LABEL_XDATA_TAG, label.id])];
      }
    }
    // Associative arrays (dwg-moenster-advarsel-01) are kept as XDATA on their own objects: one object of the file each,
    // without other Desk2D data. Other programs see the objects; Desk2D opens the array again.
    const plan = planArrayExchange(doc, (e) => {
      const prim = single.get(e.id);
      return !!prim && !prim.eed?.some((b) => b.app === this.H_APPID_DESK2D);
    });
    for (const [id, strings] of plan.tags) {
      const prim = single.get(id)!;
      prim.eed = [...(prim.eed ?? []), eedStrings(this.H_APPID_DESK2D, strings)];
    }
    const production = planProductionExchange(doc, e => {
      const prim = single.get(e.id);
      return !!prim && !prim.eed?.some(b => b.app === this.H_APPID_DESK2D);
    });
    this.productionLost = production.lost;
    for (const [id, strings] of production.tags) {
      const prim = single.get(id)!;
      prim.eed = [...(prim.eed ?? []), eedStrings(this.H_APPID_DESK2D, strings)];
    }
    this.arraysKept = plan.kept;
    this.arraysLost = plan.lost;
    for (const ad of this.opts.modelSpaceAttDefs ?? []) {
      this.modelSpace.prims.push(this.attDefPrim(ad, { x: 0, y: 0 }));
    }
    this.loweringPaperSpace = true;
    try {
      this.fieldSpace = this.firstPaperLayout ?? 'model';
      for (const e of this.firstPaperLayout?.paperEntities ?? []) this.lowerTop(this.paperSpace.prims, e);
      for (const { out, layout } of this.extraPaper) {
        this.fieldSpace = layout ?? 'model';
        for (const e of layout?.paperEntities ?? []) this.lowerTop(out.prims, e);
      }
    } finally {
      this.loweringPaperSpace = false;
      this.fieldSpace = 'model';
    }
    const modelOnlyBlocks = collectModelOnlyBlockNames(doc);
    this.preserveSpaceFields = true;
    this.fieldSpace = undefined;
    try {
      for (const out of this.userBlocks) {
        const key = [...this.blockByName.entries()].find(([, v]) => v === out)?.[0] ?? out.name;
        const block = doc.blocks[key];
        // Remember which written objects each block entity became (a table becomes many lines and texts).
        const ranges: [number, number][] = [];
        this.loweringPaperSpace = !modelOnlyBlocks.has(key);
        try {
          for (const e of block.entities) {
            const start = out.prims.length;
            this.lowerSource(out.prims, e, key);
            ranges.push([start, out.prims.length]);
          }
        } finally {
          this.loweringPaperSpace = false;
        }
        for (const ad of block.attDefs ?? []) out.prims.push(this.attDefPrim(ad, block.basePoint ?? { x: 0, y: 0 }));
        const chunks = desk2dBlockMetaChunks(remapVisibilityStates(block, ranges));
        if (chunks === 'tooLarge') this.blockMetaDropped.push(key);
        else if (chunks) out.eed.push(eedStrings(this.H_APPID_DESK2D, chunks));
      }
    } finally {
      this.preserveSpaceFields = false;
      this.fieldSpace = 'model';
    }
  }

  /**
   * An object of the drawing itself (Model, a paper layout or a block definition). A hidden one is written
   * like a visible one, with the entity invisibility flag (DXF 60) on everything it became, so it stays in
   * the file, hidden, and can be shown again.
   */
  private lowerSource(out: Prim[], e: CadEntity, inBlock: string | null): void {
    const mark = out.length;
    this.lowerSafe(out, e?.visible === false ? { ...e, visible: true } : e, 0, inBlock);
    if (inBlock && out.length === mark + 1 && isNativePrim(out[mark], e)) out[mark].src = e.id;
    for (let i = mark; i < out.length; i++) {
      const prim = out[i];
      if (e.visible === false) prim.sty = { ...prim.sty, invisible: true };
      if (!this.H_APPID_HEIGHT || !validPaperHeight(e.paperHeightMm)) continue;
      if (prim.k !== 'text' && prim.k !== 'mtext' && prim.k !== 'dimension') continue;
      const scale = e.type === 'table' && prim.k === 'text' && e.textHeight > 0 ? prim.t.h / e.textHeight : 1;
      prim.eed = [...(prim.eed ?? []), eedStrings(this.H_APPID_HEIGHT, [String(e.paperHeightMm * scale)])];
    }
  }

  private lowerSafe(out: Prim[], e: CadEntity, depth: number, inBlock: string | null): void {
    const mark = out.length;
    try {
      this.lower(out, e, depth, inBlock);
    } catch {
      // Unsupported or malformed leftovers are skipped rather than aborting the whole export.
      out.length = mark;
      this.noteSkipped(e);
    }
  }

  private noteSkipped(e: CadEntity | null | undefined): void {
    const type = String((e as { type?: unknown } | null | undefined)?.type ?? 'unknown');
    this.skipped++;
    this.skippedByType[type] = (this.skippedByType[type] ?? 0) + 1;
  }

  /**
   * Half length of the finite line an XLINE or RAY becomes: at least 5000, and always long enough to cross the whole
   * drawing from `origin`, so a construction line in a drawing drawn in large units does not shrink to a dot.
   */
  private infiniteSpan(origin: Point2D): number {
    const bb = this.bbox;
    if (!bb) return 5000;
    const reach = Math.hypot(origin.x - (bb.minX + bb.maxX) / 2, origin.y - (bb.minY + bb.maxY) / 2)
      + Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
    return Number.isFinite(reach) ? Math.max(5000, reach) : 5000;
  }

  /** Count a top-level object that is written as plain geometry rather than its own editable object. */
  private noteSimplified(type: string, depth: number): void {
    if (depth !== 0) return;
    this.simplified[type] = (this.simplified[type] ?? 0) + 1;
  }

  private styOf(e: Pick<CadEntity, 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'> & { colorAci?: number; linetypeName?: string }): Sty {
    const layer = this.layerByKey.get((e.layer || '0').toLowerCase()) ?? this.layer0;
    let color = 256;
    let rgb: string | undefined;
    if (e.color === 'BYBLOCK') color = 0;
    else if (e.color && e.color !== 'BYLAYER') {
      color = e.colorAci && e.colorAci >= 1 && e.colorAci <= 255 ? e.colorAci : hexToClosestAci(e.color);
      rgb = exactColor(e.color, color);
    }
    let ltFlag = 0;
    let ltype = 0;
    const lt = String(e.linetype ?? 'BYLAYER').toUpperCase();
    if (lt === 'BYBLOCK') ltFlag = 1;
    else if (lt !== 'BYLAYER') {
      ltFlag = 3;
      ltype = this.ltypeByKey.get(exchangeLinetypeName(this.doc.settings, lt, e.linetypeName, DWG_LINETYPES)) ?? this.ltypeByKey.get(lt) ?? this.H_LT_CONTINUOUS;
    }
    return {
      layer,
      color,
      ltFlag,
      ltype,
      lw: lineweightIndex(e.lineweight),
      ltscale: e.ltscale && e.ltscale > 0 ? e.ltscale : 1,
      ...(rgb ? { rgb } : {}),
    };
  }

  private styleHandle(name: string | undefined): number {
    if (!name || !name.trim()) return this.H_STYLE_STANDARD;
    return this.styleByKey.get(name.trim().toLowerCase()) ?? this.H_STYLE_STANDARD;
  }

  private styleDef(name: string | undefined): TextStyle | undefined {
    if (!name || !name.trim()) return undefined;
    return this.styleDefsByKey.get(name.trim().toLowerCase());
  }

  private fieldContext(): FieldEvalContext {
    return this.preserveSpaceFields ? { preserveSpaceFields: true } : { space: this.fieldSpace ?? 'model' };
  }

  private fieldSpaceKey(): string {
    if (this.preserveSpaceFields) return '__preserve__';
    const sp = this.fieldSpace ?? 'model';
    return typeof sp === 'object' ? sp.id : String(sp);
  }

  private attDefPrim(ad: BlockAttributeDef, base: Point2D): Prim {
    const st = this.styleDef(ad.styleName);
    const sty = this.styOf({
      layer: ad.layer ?? '0',
      color: ad.color ?? 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
    });
    // DWG stores a tag as any string, so a name with a space (from a DXF made by another program) is kept as it is.
    const tag = encodeText(ad.tag || 'TAG');
    const defVal = ad.constant
      ? evaluateFieldText(ad.defaultValue ?? '', this.doc, undefined, this.fieldContext())
      : (ad.defaultValue ?? '');
    return {
      k: 'attdef',
      sty,
      tag,
      prompt: encodeText(ad.prompt ?? ad.tag ?? ''),
      flags: (ad.invisible ? 1 : 0) | (ad.constant ? 2 : 0) | ((ad.otherFlags ?? 0) & ~3 & 0xff),
      t: {
        p: { x: base.x + ad.position.x, y: base.y + ad.position.y },
        h: ad.height > 0 ? ad.height : 1,
        rot: ad.rotation ?? 0,
        align: ad.align === 'center' ? 1 : ad.align === 'right' ? 2 : 0,
        wf: ad.widthFactor ?? st?.widthFactor ?? 1,
        obl: ((ad.obliqueDeg ?? st?.obliqueDeg ?? 0) * Math.PI) / 180,
        style: this.styleHandle(ad.styleName),
        text: encodeText(defVal),
      },
    };
  }

  private styleHandleForEntity(
    e: { styleName?: string; fontFamily?: TextStyle['fontFamily']; bold?: boolean; italic?: boolean },
  ): number {
    const baseHandle = this.styleHandle(e.styleName);
    if (e.fontFamily !== undefined || e.bold !== undefined || e.italic !== undefined) {
      const base = this.styleDef(e.styleName) ?? this.styleDefsByKey.get('standard');
      const effFam = e.fontFamily ?? base?.fontFamily ?? 'sans';
      const effBold = Boolean(e.bold ?? base?.bold);
      const effItalic = Boolean(e.italic ?? base?.italic);
      const synth = this.inlineStyleByKey.get(`${baseHandle}|${effFam}|${effBold ? 1 : 0}|${effItalic ? 1 : 0}`);
      if (synth) return synth;
    }
    return baseHandle;
  }

  private pushText(
    out: Prim[],
    sty: Sty,
    pos: Point2D,
    height: number,
    raw: string,
    rotation: number,
    align: 'left' | 'center' | 'right' | undefined,
    styleName?: string,
    widthFactor?: number,
    obliqueDeg?: number,
    styleHandleOverride?: number,
  ): void {
    const text = encodeText(raw ?? '');
    if (!text.trim()) return;
    const st = this.styleDef(styleName);
    out.push({
      k: 'text',
      sty,
      t: {
        p: pos,
        h: height > 0 ? height : 1,
        rot: rotation || 0,
        align: align === 'center' ? 1 : align === 'right' ? 2 : 0,
        wf: widthFactor && widthFactor > 0 ? widthFactor : st?.widthFactor && st.widthFactor > 0 ? st.widthFactor : 1,
        obl: (((obliqueDeg ?? st?.obliqueDeg ?? 0) || 0) * Math.PI) / 180,
        style: styleHandleOverride ?? this.styleHandle(styleName),
        text,
      },
    });
  }

  private pushFill(out: Prim[], sty: Sty, loops: readonly (readonly Point2D[])[]): void {
    const valid = loops.filter((l) => l.length >= 3);
    if (valid.length === 0) return;
    if (valid.length === 1 && valid[0].length === 3) {
      const l = valid[0];
      out.push({ k: 'solid', sty, c1: l[0], c2: l[1], c3: l[2], c4: l[2] });
      return;
    }
    if (valid.length === 1 && valid[0].length === 4 && isConvexQuad(valid[0])) {
      const l = valid[0];
      // SOLID corners are stored in Z-order (1, 2, 4, 3)
      out.push({ k: 'solid', sty, c1: l[0], c2: l[1], c3: l[3], c4: l[2] });
      return;
    }
    for (const [a, b, c] of triangulateLoops2D(valid.map((l) => l.map((p) => ({ x: p.x, y: p.y }))))) {
      out.push({ k: 'solid', sty, c1: a, c2: b, c3: c, c4: c });
    }
  }

  private pushPolyline(
    out: Prim[],
    sty: Sty,
    verts: ReadonlyArray<{ x: number; y: number; bulge?: number; startWidth?: number; endWidth?: number }>,
    closed: boolean,
    width = 0,
  ): void {
    if (verts.length < 2) return;
    if (verts.length > MAX_LWPOLYLINE_VERTICES) {
      // Share the joining vertex. Its bulge belongs to the next segment, including
      // the original closing arc, so never close individual pieces.
      const end = verts.length - 1 + Number(closed);
      for (let start = 0; start < end; start += MAX_LWPOLYLINE_VERTICES - 1) {
        const last = Math.min(start + MAX_LWPOLYLINE_VERTICES - 1, end);
        const points = verts.slice(start, last + 1);
        if (last === verts.length) points.push(verts[0]);
        out.push({ k: 'lwpoly', sty, v: points, closed: false, width: width > 1e-9 ? width : 0 });
      }
      return;
    }
    out.push({ k: 'lwpoly', sty, v: verts, closed, width: width > 1e-9 ? width : 0 });
  }

  private isTrivialDynamic(e: InsertEntity): boolean {
    const dv = e.dynamicValues;
    if (!dv) return true;
    return !(Math.abs(dv.stretchX ?? 0) > 1e-9 || Math.abs(dv.stretchY ?? 0) > 1e-9 || dv.visibilityState);
  }

  private lowerArcLength(out: Prim[], e: DimensionEntity, depth: number, inBlock: string | null, clip?: readonly Point2D[]): void {
    if (depth > 8 || e.visible === false) return;
    this.noteSimplified(loweredDimensionType(e), depth);
    const g = computeDimensionGeometry(e, this.doc);
    const { arcs, lines, labels, height } = arcLengthPrimitives(e, g, this.doc);
    const { id, layer, color, colorAci, lineweight, linetype, ltscale } = e;
    const style = { id, layer, color, colorAci, lineweight, linetype, ltscale };
    const parts: CadEntity[] = arcs.map(arc => ({ ...style, type: 'arc', ...arc }));
    for (const tick of computeDimensionTicks(e, g, this.doc)) {
      if (tick.kind === 'archtick') {
        parts.push({ ...style, type: 'line', p1: tick.p1, p2: tick.p2 });
        if (tick.ext) parts.push({ ...style, type: 'line', p1: tick.ext[0], p2: tick.ext[1] });
      } else {
        parts.push({ ...style, type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
          loops: [tick.kind === 'dot' ? tick.loop : tick.triangle] });
      }
    }
    for (const [p1, p2] of lines) parts.push({ ...style, type: 'line', p1, p2 });
    for (const { position, text } of labels) {
      parts.push({ ...style, type: 'text', position, height, text, rotation: g.textAngle, align: 'center' });
    }
    // DIMINSPECT: the frame, its label and its rate, as on screen (maal-hjaelpebue-02 r2 N1).
    const insp = dimensionInspectionLayout(e, g, height);
    for (const stroke of insp?.strokes ?? []) parts.push({ ...style, type: 'polyline', vertices: stroke.map(p => ({ x: p.x, y: p.y })), closed: false });
    for (const t of insp?.texts ?? []) {
      parts.push({ ...style, type: 'text', position: t.pos, height: insp!.fontHeight, text: t.text, rotation: insp!.angle, align: 'center' });
    }
    for (const part of clip ? clipEntitiesToPolygon(parts, clip, this.doc) : parts) {
      if (part.type === 'text') {
        this.pushText(out, this.styOf(part), part.position, part.height, evaluateFieldText(part.text, this.doc, part, this.fieldContext()),
          part.rotation, part.align, part.styleName, part.widthFactor, part.obliqueDeg);
      } else if (part.type === 'hatch' && part.pattern === 'SOLID') {
        // Generated arrowheads and dots belong to the dimension. Only source
        // hatches should contribute a separate simplification notice.
        this.pushFill(out, this.styOf(part), part.loops);
      } else {
        this.lowerSafe(out, part, depth, inBlock);
      }
    }
  }

  /** Generic clipping explodes partially visible dimensions. Split DIMARC first
   * while its original break markers and formatted label are still available. */
  private lowerClipped(out: Prim[], children: readonly CadEntity[], clip: readonly Point2D[], depth: number, inBlock: string | null): void {
    let start = 0;
    const flush = (end: number) => {
      if (end === start) return;
      const batch = start === 0 && end === children.length ? children : children.slice(start, end);
      for (const part of clipEntitiesToPolygon(batch, clip, this.doc)) this.lowerSafe(out, part, depth, inBlock);
    };
    for (const [i, child] of children.entries()) {
      if (child.type === 'dimension' && child.dimType === 'arcLength' && child.p3) {
        flush(i);
        this.lowerArcLength(out, child, depth, inBlock, clip);
        start = i + 1;
      }
    }
    flush(children.length);
  }

  private lower(out: Prim[], e: CadEntity, depth: number, inBlock: string | null): void {
    if (!e || e.visible === false || depth > 8) return;
    const doc = this.doc;
    const sty = this.styOf(e);
    const recurse = (children: readonly CadEntity[] | null | undefined) => {
      if (!children) return;
      for (const ch of children) this.lowerSafe(out, ch, depth + 1, inBlock);
    };
    switch (e.type) {
      case 'line':
        out.push({ k: 'line', sty, p1: e.p1, p2: e.p2 });
        return;
      case 'circle':
        if (typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M09_DWG_UNDECLARED_DROP')) return;
        if (e.radius > 1e-9) out.push({ k: 'circle', sty, c: e.center, r: e.radius });
        return;
      case 'arc':
        if (e.radius > 1e-9) {
          out.push({
            k: 'arc',
            sty,
            c: e.center,
            r: e.radius,
            a0: e.clockwise ? e.endAngle : e.startAngle,
            a1: e.clockwise ? e.startAngle : e.endAngle,
          });
        }
        return;
      case 'point':
        out.push({ k: 'point', sty, p: e.position, ang: e.angle ?? 0 });
        return;
      case 'polyline':
        if (e.vertices.length > MAX_LWPOLYLINE_VERTICES) this.noteSimplified(e.type, depth);
        this.pushPolyline(out, sty, e.vertices, e.closed, e.width ?? 0);
        return;
      case 'ellipse': {
        let rx = Math.abs(e.rx);
        let ry = Math.abs(e.ry);
        if (rx < 1e-9 || ry < 1e-9) return;
        let rot = e.rotation || 0;
        let s = e.startAngle ?? 0;
        let en = e.endAngle ?? Math.PI * 2;
        if (ry > rx) {
          [rx, ry] = [ry, rx];
          rot += Math.PI / 2;
          s -= Math.PI / 2;
          en -= Math.PI / 2;
          if (e.startAngle === undefined) {
            s = 0;
            en = Math.PI * 2;
          }
        }
        out.push({
          k: 'ellipse',
          sty,
          c: e.center,
          major: { x: rx * Math.cos(rot), y: rx * Math.sin(rot) },
          ratio: ry / rx,
          s,
          e: en,
        });
        return;
      }
      case 'spline':
        this.noteSimplified(e.type, depth);
        this.pushPolyline(out, sty, sampleSplineEntity(e, 24), e.closed);
        return;
      case 'xline': {
        this.noteSimplified(e.type, depth);
        const span = this.infiniteSpan(e.origin);
        out.push({
          k: 'line',
          sty,
          p1: { x: e.origin.x - e.dir.x * span, y: e.origin.y - e.dir.y * span },
          p2: { x: e.origin.x + e.dir.x * span, y: e.origin.y + e.dir.y * span },
        });
        return;
      }
      case 'ray': {
        this.noteSimplified(e.type, depth);
        const span = this.infiniteSpan(e.origin);
        out.push({ k: 'line', sty, p1: e.origin, p2: { x: e.origin.x + e.dir.x * span, y: e.origin.y + e.dir.y * span } });
        return;
      }
      case 'text':
        this.pushText(
          out,
          sty,
          e.position,
          effectiveTextHeight(doc, e, this.loweringPaperSpace),
          evaluateFieldText(e.fieldExpr || e.text, doc, e, this.fieldContext()),
          e.rotation,
          e.align,
          e.styleName,
          e.widthFactor,
          e.obliqueDeg,
          this.styleHandleForEntity(e),
        );
        return;
      case 'mtext': {
        const resolved = evaluateFieldText(e.fieldExpr || e.text, doc, e, this.fieldContext());
        const effH = effectiveTextHeight(doc, e, this.loweringPaperSpace);
        const effW = effectiveMTextWidth(doc, e, this.loweringPaperSpace);
        const annoScale = this.loweringPaperSpace ? 1 : getAnnotativeScaleFactor(doc, e);
        const text = encodeMText(scaleRichMTextAbsHeights(resolved ?? '', annoScale));
        if (!text.trim()) return;
        out.push({
          k: 'mtext',
          sty,
          p: e.position,
          h: effH > 0 ? effH : 1,
          w: effW > 0 ? effW : 0,
          rot: e.rotation || 0,
          text,
          // The AutoCAD line spacing factor: 1.0 = single spacing (Desk2D 1.35).
          spacing: Math.max(0.25, Math.min(4, lineSpacingToDxfFactor(e.lineSpacing))),
          style: this.styleHandle(e.styleName),
          lines: Math.max(1, (resolved ?? '').split(/\r?\n/).length),
        });
        return;
      }
      case 'wipeout': {
        const mask = wipeoutRecord(e.points);
        if (!mask) { this.noteSkipped(e); return; }
        this.maskVariables ||= this.alloc();
        this.maskFrame ||= doc.settings.wipeoutFrame || e.showFrame;
        out.push({ k: 'wipeout', sty, mask });
        return;
      }
      case 'mline': {
        const wall = mlineRecord(e);
        if (!wall) {
          this.noteSimplified(e.type, depth);
          recurse(explodeEntity(e, doc));
          return;
        }
        this.wallStyle ||= this.alloc();
        out.push({ k: 'mline', sty, wall });
        return;
      }
      case 'hatch': {
        const custom = customPattern(doc, e);
        if ((e.pattern !== 'SOLID' || 'railMark' in e) && (!e.customPatternName || custom) && e.loops.length && e.loops.every(loop => loop.length >= 3)) {
          out.push({ k: 'hatch', sty, entity: e, custom });
          return;
        }
        this.noteSimplified(e.type, depth);
        if (e.pattern === 'SOLID') {
          this.pushFill(out, sty, e.loops);
        } else {
          for (const s of generateHatchSegments(e.loops, e.pattern, e.angle, e.scale, 180)) {
            out.push({ k: 'line', sty, p1: s.p1, p2: s.p2 });
          }
        }
        return;
      }
      case 'gradient':
      case 'region':
        this.noteSimplified(e.type, depth);
        for (const loop of e.loops) {
          if (loop.length >= 3) this.pushPolyline(out, sty, loop, true);
        }
        return;
      case 'image':
        // billede-i-dxf-01: never a frame among the user's own lines. Desk2D's R2000 DWG has no IMAGE object, so the
        // picture is left out; serializeDrawingDwg names it in the question (DXF keeps it as an IMAGE).
        return;
      case 'table': {
        this.noteSimplified(e.type, depth);
        const totalW = e.colWidths.reduce((a, b) => a + b, 0);
        const titleH = e.title ? e.textHeight * TABLE_TITLE_ROW : 0;
        const totalH = titleH + e.rowHeights.reduce((a, b) => a + b, 0);
        const x0 = e.position.x;
        let cy = e.position.y;
        const hline = (y: number) => out.push({ k: 'line', sty, p1: { x: x0, y }, p2: { x: x0 + totalW, y } });
        hline(cy);
        if (e.title) {
          const titleText = evaluateFieldText(e.title, doc, e, this.fieldContext());
          const titleCap = e.textHeight * TABLE_TITLE_SCALE;
          const titleWf = tableTextWidthFactor(titleText, titleCap, totalW, true);
          this.pushText(out, sty, { x: x0 + totalW * 0.5, y: tableTextBaseline(cy, titleH, titleCap) }, titleCap, titleText, 0, 'center', undefined, titleWf);
          cy -= titleH;
          hline(cy);
        }
        for (let r = 0; r < e.rows; r++) {
          const rh = e.rowHeights[r] ?? e.textHeight * 2;
          let cx = x0;
          for (let c = 0; c < e.cols; c++) {
            const cw = e.colWidths[c] ?? 60;
            const val = e.cells[r]?.[c] ?? '';
            if (val) {
              const cellText = evaluateFieldText(val, doc, e, this.fieldContext());
              const cellWf = tableTextWidthFactor(cellText, e.textHeight, cw, r === 0);
              this.pushText(out, sty, { x: cx + tableCellInset(e.textHeight, cw), y: tableTextBaseline(cy, rh, e.textHeight) }, e.textHeight, cellText, 0, 'left', undefined, cellWf);
            }
            cx += cw;
          }
          cy -= rh;
          hline(cy);
        }
        let vx = x0;
        for (let c = 0; c <= e.cols; c++) {
          const startY = c === 0 || c === e.cols ? e.position.y : e.position.y - titleH;
          out.push({ k: 'line', sty, p1: { x: vx, y: startY }, p2: { x: vx, y: e.position.y - totalH } });
          if (c < e.cols) vx += e.colWidths[c] ?? 60;
        }
        return;
      }
      case 'tolerance': {
        // A real TOLERANCE (dwg-tolerance): the program that opens the file draws the frame, its boxes and GD&T symbols
        // from the text, in the dimension style it came with. Its height goes along as a DIMTXT override, the same
        // DSTYLE data a DXF save writes, so the frame keeps its size whatever that style's text height is.
        const rot = e.rotation ?? 0;
        const eed = Number.isFinite(e.height) && e.height > 0 ? dstyleEed(this.H_APPID_ACAD, [[140, 1040, e.height], [40, 1040, 1]]) : null;
        out.push({
          k: 'tolerance',
          sty,
          p: e.position,
          dir: { x: Math.abs(Math.cos(rot)) < 1e-12 ? 0 : Math.cos(rot), y: Math.abs(Math.sin(rot)) < 1e-12 ? 0 : Math.sin(rot) },
          text: toleranceFrameText(e, encodeText, '\n'),
          dimstyle: this.dimstyleHandle(toleranceStyleName(e, doc)),
          ...(eed ? { eed: [eed] } : {}),
        });
        return;
      }
      case 'arctext':
        this.noteSimplified(e.type, depth);
        for (const g of arctextGlyphs(e, evaluateFieldText(e.text, doc, e, this.fieldContext()))) {
          this.pushText(out, sty, g.pos, e.height, g.char, g.rotation, 'center');
        }
        return;
      case 'insert':
        this.lowerInsert(out, e, depth, inBlock, sty);
        return;
      case 'xref':
        this.lowerXref(out, e, depth, sty);
        return;
      case 'pdfunderlay':
        // underlag-i-dxf-01: never loose lines among the user's own. R2000 has no PDFUNDERLAY and Desk2D keeps no PDF
        // file to point at, so the DWG leaves the underlay out; serializeDrawingDwg names it in the question.
        return;
      default:
        if (e.type === 'dimension' && e.dimType === 'arcLength' && e.p3) {
          this.lowerArcLength(out, e, depth, inBlock);
          return;
        }
        if (e.type === 'dimension' && this.lowerNativeDimension(out, e, sty, depth, inBlock)) return;
        // leader, donut, … -> core explode helper, then re-lower
        this.noteSimplified(e.type === 'dimension' ? loweredDimensionType(e) : e.type, depth);
        recurse(explodeEntity(e, doc));
    }
  }

  /**
   * Linear, aligned, 3-point angular, radius, diameter and ordinate dimensions become native DIMENSION objects,
   * so they stay editable dimensions in Desk2D and other CAD programs. The drawn geometry goes into the
   * dimension's anonymous `*D` block, exactly the lines, fills and text written before, so every program shows
   * the same picture. The fields mirror the DXF writer's DIMENSION records. Dimensions with Desk2D-only
   * decorations that DWG has no field for (breaks, inspection frame, jog) stay plain geometry and are counted.
   */
  private lowerNativeDimension(out: Prim[], e: DimensionEntity, sty: Sty, depth: number, inBlock: string | null): boolean {
    const doc = this.doc;
    if (e.breaks?.length || e.inspection || e.jogPoint) return false;
    const g = computeDimensionGeometry(e, doc);
    const p = (pt: Point2D) => ({ p: pt });
    let type: number;
    let tail: Array<{ p: Point2D } | { bd: number } | { rc: number }>;
    let measurement = Number.isFinite(g.value) ? g.value : 0;
    let horizDir = 0;
    switch (e.dimType) {
      case 'linear':
        type = T.DIMENSION_LINEAR;
        tail = [p(e.p1), p(e.p2), p(g.dimLineEnd), { bd: e.extensionAngle ?? 0 }, { bd: effectiveLinearRotation(e) }];
        break;
      case 'aligned':
        type = T.DIMENSION_ALIGNED;
        tail = [p(e.p1), p(e.p2), p(g.dimLineEnd), { bd: e.extensionAngle ?? 0 }];
        break;
      case 'angular': {
        if (!e.p3 || !g.arc) return false;
        type = T.DIMENSION_ANG3PT;
        const arcPt = polarPoint(e.p1, g.arc.radius, g.arc.startAngle + arcSweepCCW(g.arc.startAngle, g.arc.endAngle) * 0.5);
        tail = [p(arcPt), p(e.p2), p(e.p3), p(e.p1)];
        measurement = (measurement * Math.PI) / 180;
        break;
      }
      case 'radius':
        type = T.DIMENSION_RADIUS;
        tail = [p(e.p1), p(g.dimLineEnd), { bd: 0 }];
        break;
      case 'diameter':
        type = T.DIMENSION_DIAMETER;
        tail = [p(g.dimLineEnd), p(g.dimLineStart),
          { bd: e.diameterLeader ? Math.hypot(g.textPoint.x - g.dimLineEnd.x, g.textPoint.y - g.dimLineEnd.y) : 0 }];
        break;
      case 'ordinate': {
        type = T.DIMENSION_ORDINATE;
        // 10-pt (def_pt) = the ordinate origin, horiz_dir = minus the UCS X axis angle; value and axis as Desk2D shows.
        const { isY, value } = ordinateMeasurement(e);
        measurement = value;
        horizDir = -(e.ordinateRotation ?? 0);
        tail = [p(e.ordinateOrigin ?? { x: 0, y: 0 }), p(e.p1), p(e.textPos), { rc: isY ? 0 : 1 }];
        break;
      }
      default:
        return false;
    }
    const geometry: Prim[] = [];
    for (const ch of explodeEntity(e, doc) ?? []) this.lowerSafe(geometry, ch, depth + 1, inBlock);
    let name = '';
    do name = `*D${this.nextDimIndex++}`;
    while (this.usedBlockNames.has(name.toUpperCase()));
    this.usedBlockNames.add(name.toUpperCase());
    const block = this.newBlockOut(name, 0, { x: 0, y: 0 });
    block.anonymous = true;
    block.prims = geometry;
    this.anonBlocks.push(block);
    const eeds: EedBlock[] = [];
    const dstyle = dstyleEed(this.H_APPID_ACAD, dimensionDstyleEntries(e, doc));
    if (dstyle) eeds.push(dstyle);
    if (e.dimType === 'ordinate' && !e.ordinatePlain) eeds.push(eedStrings(this.H_APPID_DESK2D, ['ORD_PREFIX']));
    // The arc a radius or diameter measures, so Desk2D draws its extension arc again after opening (maal-hjaelpebue-01).
    const arcExt = arcExtentXdataStrings(e);
    if (arcExt) eeds.push(eedStrings(this.H_APPID_DESK2D, arcExt));
    // A moved value keeps its place (maal-tekst-udenfor-01).
    const userPlaced = !!e.userTextPos && (e.dimType === 'linear' || e.dimType === 'aligned' || e.dimType === 'angular');
    out.push({
      k: 'dimension',
      sty,
      type,
      textMid: userPlaced ? e.userTextPos! : g.textPoint,
      ...(userPlaced ? { userPlaced } : {}),
      userText: e.textOverride ? encodeMText(e.textOverride) : '',
      measurement: blockDimensionMeasurement(e, doc, measurement),
      ...(horizDir ? { horizDir } : {}),
      tail,
      dimstyle: this.dimstyleHandle(e.styleName),
      block: block.header,
      ...(eeds.length ? { eed: eeds } : {}),
    });
    return true;
  }

  private dimstyleHandle(name: string | undefined): number {
    const key = name?.trim() ? sanitizeSymbolName(name.trim(), 'DIMSTYLE').toUpperCase() : '';
    return (key && this.dimstyles.find((d) => d.name.toUpperCase() === key)?.handle) || this.H_DIMSTYLE_ACTIVE;
  }

  private lowerInsert(out: Prim[], e: InsertEntity, depth: number, inBlock: string | null, sty: Sty): void {
    const doc = this.doc;
    const target = this.blockByName.get(e.blockName);
    const block = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
    const hasClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
    const hasVisibilityParam = Boolean(block?.dynamicParams?.some((p) => p.kind === 'visibility'));
    const cyclic = inBlock !== null && this.reaches(e.blockName, inBlock);
    // blok-beskaering-01: a plain copy keeps its clip (SPATIAL_FILTER), as other programs write XCLIP. A stretched or
    // visibility-state copy is an anonymous block of its own: its clip is written as the visible part, as before.
    const plain = !hasVisibilityParam && this.isTrivialDynamic(e);
    const clip = target && block && !cyclic && plain ? clipFilterToWrite(e, doc) : undefined;
    if (target && block && (!hasClip || clip) && !cyclic) {
      const dv = e.dynamicValues ?? {};
      const insertPrim = (blockHeader: number, eed?: EedBlock[]): Prim => ({
        k: 'insert',
        sty,
        block: blockHeader,
        p: e.position,
        sx: (e.scaleX || 1) * (dv.flipX ? -1 : 1),
        sy: (e.scaleY || 1) * (dv.flipY ? -1 : 1),
        rot: (e.rotation || 0) + (dv.extraRotation ?? 0),
        attribs: this.attribsFor(e, block),
        ...(eed ? { eed } : {}),
      });
      if (plain) {
        const needsSpaceBlock = !this.preserveSpaceFields && blockHasSpaceDependentField(e.blockName, doc);
        const blockHeader = needsSpaceBlock ? this.spaceAnonBlockFor(e.blockName, block).header : target.header;
        out.push(clip ? { ...insertPrim(blockHeader), clip } as Prim : insertPrim(blockHeader));
        return;
      }
      // Stretched / visibility-state copy: the resolved shape goes into an anonymous `*U` block (how
      // AutoCAD stores dynamic-block instances), so every CAD program shows the right geometry, and the
      // INSERT carries DESK2D XDATA naming the original block + dynamic values, so Desk2D restores an
      // editable copy (same block, field values and grips) when the file is opened again.
      const anon = hasClip ? undefined : this.anonBlockFor(e, block, depth);
      if (anon) {
        const chunks = desk2dDynamicInsertChunks(target.name, e);
        out.push(insertPrim(anon.header, chunks ? [eedStrings(this.H_APPID_DESK2D, chunks)] : undefined));
        return;
      }
    }
    // Lower: XCLIP boundaries, cyclic or missing blocks
    this.noteSimplified('insert', depth);
    const children = resolveDynamicInsertEntities(e, doc, { applyLayerVisibility: false });
    if (hasClip) this.lowerClipped(out, children, e.clipPolygon!, depth + 1, inBlock);
    else for (const ch of children) this.lowerSafe(out, ch, depth + 1, inBlock);
  }

  /**
   * An XREF (dwg-xref-tab-01) is written as an INSERT of a named block that holds its objects, on layers named
   * `FILE$0$LAYER` like the layers of a bound XREF, so other programs show it on the right layers and can move,
   * copy and explode it. Copies with the same objects and layer settings share one block. A clipped copy is an
   * INSERT of an anonymous block with the clipped result (R2000 has no clip object here), an unloaded copy an
   * invisible INSERT. DESK2D XDATA on each INSERT names the file and keeps the clip, scale and settings, so Desk2D
   * opens it again as an XREF that can be reloaded, also when the source file is not at hand.
   */
  private lowerXref(out: Prim[], e: XrefEntity, depth: number, sty: Sty): void {
    const def = this.xrefBlockFor(e);
    const clip = e.clipPolygon && e.clipPolygon.length >= 3 ? e.clipPolygon : undefined;
    let block = def.out.header;
    let placed = { p: e.position, sx: e.scaleX || 1, sy: e.scaleY || 1, rot: e.rotation || 0 };
    if (clip) {
      // The clipped picture, in drawing coordinates, in its own anonymous block placed at 0,0.
      let name = '';
      do name = `*U${this.nextAnonIndex++}`;
      while (this.usedBlockNames.has(name.toUpperCase()));
      this.usedBlockNames.add(name.toUpperCase());
      const anon = this.newBlockOut(name, 0, { x: 0, y: 0 });
      anon.anonymous = true;
      const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
      const children = def.children.map((ch) => transformEntityByMatrix(ch, m));
      this.lowerClipped(anon.prims, children, clip, depth + 1, name);
      this.anonBlocks.push(anon);
      block = anon.header;
      placed = { p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0 };
    }
    // Very large layer settings or clip outlines that do not fit in one object's XDATA: the copy stays a block.
    const chunks = xrefXdataChunks(xrefFileMeta(e, def.out.name, def.renamed));
    out.push({
      k: 'insert',
      sty: e.loaded ? sty : { ...sty, invisible: true },
      block,
      ...placed,
      attribs: [],
      ...(chunks ? { eed: [eedStrings(this.H_APPID_DESK2D, chunks)] } : {}),
    });
    this.xrefs++;
  }

  /** The named block holding an XREF's objects, on its own `FILE$0$LAYER` layers. */
  private xrefBlockFor(e: XrefEntity): { out: BlockOut; children: CadEntity[]; renamed: Record<string, string> } {
    const overrides = e.layerOverrides ?? {};
    // Copies (COPY, ARRAY) have new object ids but the same content: they share the block.
    const key = xrefCopyKey(e);
    const cached = this.xrefByKey.get(key);
    if (cached) return cached;
    const name = uniqueName(sanitizeSymbolName(e.name, 'XREF'), this.usedBlockNames);
    const out = this.newBlockOut(name, 0, { x: 0, y: 0 });
    out.description = encodeText(xrefFileForFile(e));
    const usedLayers = new Set(this.layers.map((l) => l.name.toUpperCase()));
    const layerFor = new Map<string, string>();
    const mappedKeys = new Set<string>();
    const renamed: Record<string, string> = {};
    const mapLayer = (raw: string | undefined): string => {
      const src = raw || '0';
      // Layer 0 stays 0 (its objects take the INSERT's layer), unless this copy changes how layer 0 looks.
      if (src === '0' && !Object.prototype.hasOwnProperty.call(overrides, '0')) return '0';
      const known = layerFor.get(src);
      if (known) return known;
      const wanted = `${name}${XREF_LAYER_SEPARATOR}${sanitizeSymbolName(src, 'LAYER')}`;
      const layerName = uniqueName(wanted, usedLayers);
      // Keep the source name whenever the file layer name differs from `BLOCK$0$SOURCE` (collision, unsafe chars, etc.).
      if (layerName !== wanted || XREF_UNSAFE_NAME.test(src) || src !== src.trim() || src.length > 250) renamed[layerName] = src;
      const layer: Layer = xrefHelperLayer(this.doc.layers, src, layerName, overrides, e.layers);
      const h = this.alloc();
      this.layers.push({ handle: h, name: layerName, layer });
      this.layerByKey.set(layerName.toLowerCase(), h);
      layerFor.set(src, layerName);
      mappedKeys.add(tableNameKey(src));
      return layerName;
    };
    const children = e.entities.map((ch) => ({ ...ch, layer: mapLayer(ch.layer) }) as CadEntity);
    // Also emit helper layers for own layers with 0 objects (empty Xref layers), without duplicating case variants.
    for (const l of e.layers ?? []) {
      if (!isHostSharedLayer(l.name) && !mappedKeys.has(tableNameKey(l.name))) mapLayer(l.name);
    }
    for (const ch of children) this.lowerSafe(out.prims, ch, 1, name);
    this.xrefBlocks.push(out);
    const made = { out, children, renamed };
    this.xrefByKey.set(key, made);
    return made;
  }

  /**
   * ATTRIBs of an INSERT, positioned exactly where Desk2D draws the copy's attribute values. Also an attribute whose
   * field is not (or no longer) in the block keeps its ATTRIB; the block definition is written unchanged.
   */
  private attribsFor(e: InsertEntity, block: BlockDefinition): AttribSpec[] {
    const attribs: AttribSpec[] = [];
    // A constant field has no ATTRIB, and a field an opened copy had no value for gets none.
    const slots = insertAttributeSlots(e, block).filter(s => !s.constant);
    if (slots.length === 0) return attribs;
    const texts = resolveBlockAttributeTexts(e, block, undefined, { includeExtraAttributes: true });
    const byId = new Map<string, TextEntity>();
    for (const t of texts) byId.set(t.id, t);
    for (const { key, tag, def: ad, value: raw } of slots) {
      const t = byId.get(`${e.id}_att_${key}`);
      if (!t) continue;
      const ov =
        e.attributeOverrides && Object.prototype.hasOwnProperty.call(e.attributeOverrides, key)
          ? e.attributeOverrides[key]
          : undefined;
      const st = this.styleDef(t.styleName);
      attribs.push({
        sty: this.styOf(t),
        tag: encodeText(tag || 'TAG'),
        flags: (ov?.invisible ?? ad.invisible) ? 1 : 0,
        t: {
          p: t.position,
          h: t.height,
          rot: t.rotation || 0,
          align: t.align === 'center' ? 1 : t.align === 'right' ? 2 : 0,
          wf: t.widthFactor && t.widthFactor > 0 ? t.widthFactor : st?.widthFactor && st.widthFactor > 0 ? st.widthFactor : 1,
          obl: (((t.obliqueDeg ?? st?.obliqueDeg ?? 0) || 0) * Math.PI) / 180,
          style: this.styleHandle(t.styleName),
          text: encodeText(evaluateFieldText(String(raw ?? '').replace(/\r?\n/g, ' '), this.doc, t, this.fieldContext())),
        },
      });
    }
    return attribs;
  }

  /**
   * Per-space anonymous `*U` block for a shared block that contains a space-dependent field
   * (such as `%<\AcVar Layout>%`), so each layout and Model Space shows its own evaluated text
   * without mutating the shared block definition.
   */
  private spaceAnonBlockFor(blockName: string, block: BlockDefinition): BlockOut {
    const key = `${blockName}\u0000${this.fieldSpaceKey()}`;
    const cached = this.spaceAnonByKey.get(key);
    if (cached) return cached;

    const bp = block.basePoint ?? { x: 0, y: 0 };
    let name = '';
    do name = `*U${this.nextAnonIndex++}`;
    while (this.usedBlockNames.has(name.toUpperCase()));
    this.usedBlockNames.add(name.toUpperCase());
    const out = this.newBlockOut(name, 0, { x: bp.x, y: bp.y });
    out.anonymous = true;
    out.hasAttDefs = (block.attDefs?.length ?? 0) > 0;
    this.spaceAnonByKey.set(key, out);
    for (const ch of block.entities) this.lowerSource(out.prims, ch, blockName);
    for (const ad of block.attDefs ?? []) out.prims.push(this.attDefPrim(ad, bp));
    this.anonBlocks.push(out);
    return out;
  }

  /**
   * The anonymous `*U` block holding `block` resolved with the copy's stretch / visibility state, in the
   * block's own coordinates (flips and extra rotation stay on the INSERT transform, exactly as for plain
   * copies). Copies with the same values share one `*U` block.
   */
  private anonBlockFor(e: InsertEntity, block: BlockDefinition, depth: number): BlockOut | null {
    const dv = e.dynamicValues ?? {};
    const stretchX = dv.stretchX ?? 0;
    const stretchY = dv.stretchY ?? 0;
    const spaceSuffix = !this.preserveSpaceFields && blockHasSpaceDependentField(e.blockName, this.doc)
      ? `\u0000${this.fieldSpaceKey()}`
      : '';
    const key = `${e.blockName}\u0000${stretchX}\u0000${stretchY}\u0000${dv.visibilityState ?? ''}${spaceSuffix}`;
    const cached = this.anonByKey.get(key);
    if (cached) return cached;

    const bp = block.basePoint ?? { x: 0, y: 0 };
    const localId = '__desk2d_dyn__';
    // Resolve at the base point with an identity transform, on layer 0 with ByBlock color/linetype, so the
    // geometry stays in block coordinates and keeps inheriting the INSERT's properties.
    const local: InsertEntity = {
      ...e,
      id: localId,
      layer: '0',
      color: 'BYBLOCK',
      linetype: 'BYBLOCK' as unknown as InsertEntity['linetype'],
      visible: true,
      position: { x: bp.x, y: bp.y },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: {
        ...(stretchX ? { stretchX } : {}),
        ...(stretchY ? { stretchY } : {}),
        ...(dv.visibilityState ? { visibilityState: dv.visibilityState } : {}),
      },
      attributes: undefined,
      attributeOverrides: undefined,
      clipPolygon: undefined,
    };
    const attPrefix = `${localId}_att_`;
    const children = resolveDynamicInsertEntities(local, this.doc, { applyLayerVisibility: false }).filter(
      (ch) => !(ch.type === 'text' && ch.id.startsWith(attPrefix)),
    );

    let name = '';
    do name = `*U${this.nextAnonIndex++}`;
    while (this.usedBlockNames.has(name.toUpperCase()));
    this.usedBlockNames.add(name.toUpperCase());
    const out = this.newBlockOut(name, 0, { x: bp.x, y: bp.y });
    out.anonymous = true;
    out.hasAttDefs = (block.attDefs?.length ?? 0) > 0;
    for (const ch of children) this.lowerSafe(out.prims, ch, depth + 1, e.blockName);
    for (const ad of block.attDefs ?? []) out.prims.push(this.attDefPrim(ad, bp));
    this.anonBlocks.push(out);
    this.anonByKey.set(key, out);
    return out;
  }

  // --------------------------------------------------------------------------
  // Object serialization helpers
  // --------------------------------------------------------------------------

  private begin(type: number, handle: number, eed?: readonly EedBlock[]): { w: BitWriter; sizePos: number } {
    const w = new BitWriter(96);
    w.BS(type);
    const sizePos = w.bit;
    w.RL(0);
    w.H(0, handle);
    for (const blk of eed ?? []) {
      if (blk.data.length === 0 || blk.data.length > 0xffff) continue;
      w.BS(blk.data.length);
      w.H(5, blk.app);
      for (const b of blk.data) w.RC(b);
    }
    w.BS(0);
    return { w, sizePos };
  }

  private finish(handle: number, w: BitWriter): void {
    const body = w.bytes();
    const ms = modularShort(body.length);
    const out = new Uint8Array(ms.length + body.length + 2);
    out.set(ms, 0);
    out.set(body, ms.length);
    const crc = crc16(out, 0, ms.length + body.length, 0xc0c1);
    out[ms.length + body.length] = crc & 0xff;
    out[ms.length + body.length + 1] = (crc >>> 8) & 0xff;
    this.objects.set(handle, out);
  }

  /** Non-entity object: common data up to (and including) the reactor count. */
  private beginObject(type: number, handle: number, reactors: readonly number[], eed?: readonly EedBlock[]) {
    const ctx = this.begin(type, handle, eed);
    ctx.w.BL(reactors.length);
    return ctx;
  }

  /** Write the common non-entity handle refs: owner, reactors, xdictionary. */
  private objectHandles(w: BitWriter, sizePos: number, owner: number, reactors: readonly number[]): void {
    w.patchRL(sizePos, w.bit);
    w.H(4, owner);
    for (const r of reactors) w.H(4, r);
    w.H(3, 0);
  }

  /** Common table-record data (after the reactor count). */
  private tableCommon(w: BitWriter, name: string): void {
    w.TV(name);
    w.B(1); // 64-flag (referenced)
    w.BS(0); // xrefindex + 1
    w.B(0); // xdep
  }

  private tableHandles(w: BitWriter, sizePos: number, owner: number): void {
    this.objectHandles(w, sizePos, owner, []);
    w.H(5, 0); // external reference block handle
  }

  // --------------------------------------------------------------------------
  // Control objects
  // --------------------------------------------------------------------------

  private writeControl(type: number, handle: number, entries: readonly number[], extra?: (w: BitWriter) => void, preHandles?: (w: BitWriter) => void): void {
    const { w, sizePos } = this.beginObject(type, handle, []);
    // R2000 control records use a bit-long count. A bit-short diverges at 256 entries.
    w.BL(entries.length);
    preHandles?.(w);
    this.objectHandles(w, sizePos, 0, []);
    for (const h of entries) w.H(2, h);
    extra?.(w);
    this.finish(handle, w);
  }

  private writeControls(): void {
    this.writeControl(
      T.BLOCK_CONTROL,
      this.H_BLOCK_CONTROL,
      [...this.extraPaper.map((p) => p.out), ...this.userBlocks, ...this.xrefBlocks, ...this.anonBlocks].map((b) => b.header),
      (w) => {
        w.H(3, this.modelSpace.header);
        w.H(3, this.paperSpace.header);
      },
    );
    this.writeControl(T.LAYER_CONTROL, this.H_LAYER_CONTROL, this.layers.map((l) => l.handle));
    this.writeControl(T.STYLE_CONTROL, this.H_STYLE_CONTROL, this.styles.map((s) => s.handle));
    this.writeControl(
      T.LTYPE_CONTROL,
      this.H_LTYPE_CONTROL,
      this.ltypes.map((l) => l.handle),
      (w) => {
        w.H(3, this.H_LT_BYBLOCK);
        w.H(3, this.H_LT_BYLAYER);
      },
    );
    this.writeControl(T.VIEW_CONTROL, this.H_VIEW_CONTROL, []);
    this.writeControl(T.UCS_CONTROL, this.H_UCS_CONTROL, []);
    this.writeControl(T.VPORT_CONTROL, this.H_VPORT_CONTROL, [this.H_VPORT_ACTIVE]);
    this.writeControl(T.APPID_CONTROL, this.H_APPID_CONTROL, [this.H_APPID_ACAD, this.H_APPID_DESK2D, this.H_APPID_COLOR, this.H_APPID_TEXTCAP, this.H_APPID_HEIGHT].filter(Boolean));
    this.writeControl(
      T.DIMSTYLE_CONTROL,
      this.H_DIMSTYLE_CONTROL,
      this.dimstyles.map((d) => d.handle),
      (w) => {
        w.H(5, this.dimstyles[0].handle);
      },
      (w) => {
        w.RC(1); // R2000+: count of extra DIMSTYLE hard pointers
      },
    );
    // Only the current paper block participates in the R2000 viewport header chain.
    // Other layouts activate their own views when selected. The first VX entry is reserved.
    const records = [this.alloc()];
    for (let i = 0; i < this.paperSpace.prims.length && this.paperSpace.prims[i].k === 'viewport'; i++) {
      const h = this.alloc();
      this.viewportHeaders.set(this.paperSpace.handles[i], h);
      records.push(h);
    }
    this.writeControl(T.VX_CONTROL, this.H_VX_CONTROL, records);
    records.forEach((h, i) => {
      const { w, sizePos } = this.beginObject(T.VX_TABLE_RECORD, h, []);
      this.tableCommon(w, i === 1 ? '1' : '');
      w.B(1); // on
      this.tableHandles(w, sizePos, this.H_VX_CONTROL);
      w.H(2, i ? this.paperSpace.handles[i - 1] : 0);
      w.H(5, i ? records[i + 1] ?? 0 : 0);
      this.finish(h, w);
    });
  }

  // --------------------------------------------------------------------------
  // Table records
  // --------------------------------------------------------------------------

  private writeTableRecords(): void {
    const doc = this.doc;
    // LTYPE: ByBlock / ByLayer (owned via control's special handles) + Continuous + patterns
    const writeLtype = (handle: number, name: string, desc: string, dashes: readonly number[]) => {
      const { w, sizePos } = this.beginObject(T.LTYPE, handle, []);
      this.tableCommon(w, name);
      w.TV(desc);
      w.BD(dashes.reduce((a, v) => a + Math.abs(v), 0));
      w.RC(0x41); // 'A' alignment
      w.RC(dashes.length);
      for (let i = 0; i < dashes.length; i++) {
        w.BD(dashes[i]); // signed: + dash, − gap, 0 dot
        w.BS(0); // complex shapecode
        w.RD(0); // x offset
        w.RD(0); // y offset
        w.BD(1); // scale
        w.BD(0); // rotation
        w.BS(0); // shape flag
      }
      for (let i = 0; i < 256; i++) w.RC(0); // R13–R2004 strings area
      this.tableHandles(w, sizePos, this.H_LTYPE_CONTROL);
      for (let i = 0; i < dashes.length; i++) w.H(5, 0); // shapefile per dash
      this.finish(handle, w);
    };
    writeLtype(this.H_LT_BYBLOCK, 'ByBlock', '', []);
    writeLtype(this.H_LT_BYLAYER, 'ByLayer', '', []);
    for (const lt of this.ltypes) writeLtype(lt.handle, lt.name, lt.desc, lt.dashes);

    // LAYER
    for (const { handle, name, layer } of this.layers) {
      const { w, sizePos } = this.beginObject(T.LAYER, handle, []);
      this.tableCommon(w, name);
      const lwIdx = typeof layer.lineweight === 'number' && layer.lineweight >= 0 &&
        !(layer.lineweightDefault && layer.lineweight === 0.25) ? lineweightIndex(layer.lineweight) : LW_DEFAULT;
      const plot = layer.printable !== false && name.toUpperCase() !== 'DEFPOINTS';
      const flags =
        (layer.frozen ? 1 : 0) | (layer.visible === false ? 2 : 0) | (layer.locked ? 8 : 0) | (plot ? 16 : 0) | ((lwIdx & 0x1f) << 5);
      w.BS(flags);
      // DWG stores off in the layer flags. Only DXF uses a negative color index.
      w.CMC(layerColorAci(layer));
      this.tableHandles(w, sizePos, this.H_LAYER_CONTROL);
      w.H(5, this.H_PLACEHOLDER); // plot style
      const layerLt = String(layer.linetype || 'CONTINUOUS').toUpperCase();
      w.H(5, this.ltypeByKey.get(exchangeLinetypeName(this.doc.settings, layerLt, layer.linetypeName, DWG_LINETYPES)) ?? this.ltypeByKey.get(layerLt) ?? this.H_LT_CONTINUOUS);
      this.finish(handle, w);
    }

    // STYLE
    for (const { handle, name, style } of this.styles) {
      const { w, sizePos } = this.beginObject(T.STYLE, handle, []);
      this.tableCommon(w, name);
      w.B(0); // shape file
      w.B(0); // vertical
      const h = style.height > 0 ? style.height : 0;
      w.BD(h);
      w.BD(style.widthFactor > 0 ? style.widthFactor : 1);
      w.BD(((style.obliqueDeg ?? 0) * Math.PI) / 180);
      w.RC(0); // generation
      w.BD(h > 0 ? h : doc.settings?.textHeight > 0 ? doc.settings.textHeight : 2.5);
      w.TV(fontFileForStyle(style));
      w.TV('');
      this.tableHandles(w, sizePos, this.H_STYLE_CONTROL);
      this.finish(handle, w);
    }

    // APPID
    for (const [handle, name] of [
      [this.H_APPID_ACAD, 'ACAD'],
      [this.H_APPID_DESK2D, DESK2D_DWG_APPID],
      [this.H_APPID_COLOR, DESK2D_COLOR_APPID],
      [this.H_APPID_TEXTCAP, DESK2D_TEXT_CAP_APPID],
      [this.H_APPID_HEIGHT, PAPER_HEIGHT_APP],
    ] as const) {
      if (!handle) continue;
      const { w, sizePos } = this.beginObject(T.APPID, handle, []);
      this.tableCommon(w, name);
      w.RC(0);
      this.tableHandles(w, sizePos, this.H_APPID_CONTROL);
      this.finish(handle, w);
    }

    // DIMSTYLE
    for (const { handle, name, ds } of this.dimstyles) {
      const { w, sizePos } = this.beginObject(T.DIMSTYLE, handle, []);
      this.tableCommon(w, name);
      w.TV(ds.dimPost !== undefined ? encodeText(ds.dimPost) : ds.unitSuffix ? encodeText(`<> ${ds.unitSuffix}`) : '');
      w.TV(ds.altPost !== undefined ? encodeText(ds.altPost) : ds.altSuffix ? encodeText(` ${ds.altSuffix}`) : '');
      this.writeDimBody(w, ds);
      w.B(0); // unknown
      this.tableHandles(w, sizePos, this.H_DIMSTYLE_CONTROL);
      w.H(5, this.H_STYLE_STANDARD); // DIMTXSTY
      w.H(5, 0); // DIMLDRBLK
      w.H(5, 0); // DIMBLK
      w.H(5, 0); // DIMBLK1
      w.H(5, 0); // DIMBLK2
      this.finish(handle, w);
    }

    // VPORT *Active
    {
      const { w, sizePos } = this.beginObject(T.VPORT, this.H_VPORT_ACTIVE, []);
      this.tableCommon(w, '*Active');
      const bb = this.bbox;
      const cx = bb ? (bb.minX + bb.maxX) / 2 : this.isMetric ? 210 : 6;
      const cy = bb ? (bb.minY + bb.maxY) / 2 : this.isMetric ? 148.5 : 4.5;
      const aspect = 1.6;
      const viewH = bb
        ? Math.max((bb.maxY - bb.minY) * 1.1, ((bb.maxX - bb.minX) * 1.1) / aspect, 1e-3)
        : this.isMetric
          ? 297
          : 9;
      const grid = this.doc.settings?.gridSpacing > 0 ? this.doc.settings.gridSpacing : 10;
      const snap = this.doc.settings?.snapSpacing > 0 ? this.doc.settings.snapSpacing : 10;
      w.BD(viewH);
      w.BD(viewH * aspect);
      w.P2RD({ x: cx, y: cy });
      w.P3BD(0, 0, 0); // target
      w.P3BD(0, 0, 1); // view direction
      w.BD(0); // twist
      w.BD(50); // lens length
      w.BD(0); // front clip
      w.BD(0); // back clip
      w.B(0);
      w.B(0);
      w.B(0);
      w.B(0); // VIEWMODE (4 bits)
      w.RC(0); // render mode
      w.P2RD({ x: 0, y: 0 });
      w.P2RD({ x: 1, y: 1 });
      w.B(0); // UCSFOLLOW
      w.BS(1000); // circle zoom
      w.B(1); // fast zoom
      w.BB(3); // UCSICON
      w.B(this.doc.settings?.gridVisible ? 1 : 0);
      w.P2RD({ x: grid, y: grid });
      w.B(this.doc.settings?.snapEnabled ? 1 : 0);
      w.B(0); // snap style
      w.BS(0); // snap isopair
      w.BD(0); // snap rotation
      w.P2RD({ x: 0, y: 0 });
      w.P2RD({ x: snap, y: snap });
      w.B(0); // ucs at origin
      w.B(1); // UCSVP
      // tekst-i-drejet-ucs-01: the viewport's UCS is the drawing's current UCS (world: as before).
      const vpUcs = ucsFileAxes(this.doc.ucs);
      w.P3BD(vpUcs?.origin.x ?? 0, vpUcs?.origin.y ?? 0, 0);
      w.P3BD(vpUcs?.xDir.x ?? 1, vpUcs?.xDir.y ?? 0, 0);
      w.P3BD(vpUcs?.yDir.x ?? 0, vpUcs?.yDir.y ?? 1, 0);
      w.BD(0); // UCS elevation
      w.BS(0); // UCSORTHOVIEW
      this.tableHandles(w, sizePos, this.H_VPORT_CONTROL);
      w.H(5, 0); // named UCS
      w.H(5, 0); // base UCS
      this.finish(this.H_VPORT_ACTIVE, w);
    }
  }

  /** DIMSTYLE / header shared dimension variables (DIMSCALE … DIMLWE) in R2000 order. */
  private writeDimBody(w: BitWriter, ds: DimStyle, inlineHandles?: () => void): void {
    const tolMode = ds.toleranceMode ?? 'none';
    const asz = ds.arrowSize > 0 ? ds.arrowSize : 2.5;
    const txt = ds.textHeight > 0 ? ds.textHeight : 2.5;
    const dec = Math.max(0, Math.min(8, Math.round(ds.precision ?? 2)));
    w.BD(ds.scale > 0 ? ds.scale : 1); // DIMSCALE
    w.BD(asz); // DIMASZ
    w.BD(ds.extOffset >= 0 ? ds.extOffset : 0.625); // DIMEXO
    // DIMDLI: the value read from the file, unchanged, or the spacing Desk2D stacks baseline dimensions with
    const dli = ds.lineIncrement;
    w.BD(dli !== undefined && Number.isFinite(dli) && dli >= 0 ? dli : effectiveDimLineIncrement({ ...ds, textHeight: txt, arrowSize: asz }));
    w.BD(ds.extExtend >= 0 ? ds.extExtend : 1.25); // DIMEXE
    w.BD(ds.roundOff ?? 0); // DIMRND
    w.BD(0); // DIMDLE
    w.BD(ds.toleranceUpper ?? 0); // DIMTP
    w.BD(dimToleranceMinus(ds)); // DIMTM
    w.B(tolMode === 'symmetrical' || tolMode === 'deviation' ? 1 : 0); // DIMTOL
    w.B(tolMode === 'limits' ? 1 : 0); // DIMLIM
    w.B(0); // DIMTIH
    w.B(0); // DIMTOH
    w.B(ds.suppressExt1 ? 1 : 0); // DIMSE1
    w.B(ds.suppressExt2 ? 1 : 0); // DIMSE2
    w.BS(1); // DIMTAD
    // DIMZIN as Desk2D shows it (unset = 0: "100.00"), so the dimensions read the same in every program and after reopening.
    w.BS(ds.zeroSuppression ?? 0); // DIMZIN
    w.BS(ds.angularZeroSuppression ?? 0); // DIMAZIN
    w.BD(txt); // DIMTXT
    w.BD(asz); // DIMCEN
    w.BD(ds.tickStyle === 'archtick' ? asz * 0.5 : 0); // DIMTSZ
    w.BD(ds.altScale ?? 1 / 25.4); // DIMALTF
    w.BD(ds.linearFactor ?? 1); // DIMLFAC
    w.BD(0); // DIMTVP
    w.BD(1); // DIMTFAC
    w.BD(txt * 0.25); // DIMGAP
    w.BD(0); // DIMALTRND
    w.B(ds.altUnits ? 1 : 0); // DIMALT
    w.BS(ds.altPrecision ?? dec); // DIMALTD
    w.B(ds.lineInside === false ? 0 : 1); // DIMTOFL
    w.B(0); // DIMSAH
    w.B(ds.textInside ? 1 : 0); // DIMTIX
    w.B(0); // DIMSOXD
    w.CMC(0); // DIMCLRD
    w.CMC(0); // DIMCLRE
    w.CMC(0); // DIMCLRT
    w.BS(ds.angularPrecision ?? Math.min(dec, 2)); // DIMADEC
    w.BS(dec); // DIMDEC
    w.BS(ds.tolerancePrecision ?? dec); // DIMTDEC
    w.BS(2); // DIMALTU
    w.BS(dec); // DIMALTTD
    w.BS(ds.angularUnitFormat ?? 0); // DIMAUNIT
    w.BS(ds.fractionFormat ?? 0); // DIMFRAC
    w.BS(ds.unitFormat ?? 2); // DIMLUNIT
    w.BS(dimDecimalSeparatorCode(ds.decimalSeparator)); // DIMDSEP: 44 ',' or 46 '.', as Desk2D shows the dimensions
    w.BS(ds.textMove ?? 0); // DIMTMOVE
    w.BS(0); // DIMJUST
    w.B(0); // DIMSD1
    w.B(0); // DIMSD2
    w.BS(1); // DIMTOLJ
    w.BS(0); // DIMTZIN
    w.BS(0); // DIMALTZ
    w.BS(0); // DIMALTTZ
    w.B(0); // DIMUPT
    w.BS(ds.fit ?? 3); // DIMATFIT
    inlineHandles?.();
    w.BS(-2); // DIMLWD (ByBlock)
    w.BS(-2); // DIMLWE (ByBlock)
  }

  // --------------------------------------------------------------------------
  // Dictionaries, placeholder, MLINESTYLE, layouts
  // --------------------------------------------------------------------------

  private writeDictionary(
    handle: number,
    owner: number,
    items: ReadonlyArray<[string, number]>,
    type: number = T.DICTIONARY,
    defaultId = 0,
  ): void {
    const reactors = owner ? [owner] : [];
    const { w, sizePos } = this.beginObject(type, handle, reactors);
    w.BL(items.length);
    w.BS(1); // cloning: keep existing
    w.RC(0); // hard owner flag
    for (const [name] of items) w.TV(name);
    this.objectHandles(w, sizePos, owner, reactors);
    for (const [, h] of items) w.H(2, h);
    if (type === CLASS_DICTIONARYWDFLT) w.H(5, defaultId);
    this.finish(handle, w);
  }

  /**
   * ACAD_GROUP with one GROUP object per Desk2D group that has objects in model space or on a sheet. Each written
   * entity points back to its GROUP (reactor), as other CAD programs require. Entity handles are allocated already.
   */
  private writeGroups(): void {
    const plan = groupsToWrite(this.doc);
    const written = new Map<string, Array<{ id: string; handle: number }>>();
    for (const b of [this.modelSpace, this.paperSpace, ...this.extraPaper.map((p) => p.out)]) {
      b.prims.forEach((prim, i) => {
        if (!prim.group) return;
        const list = written.get(prim.group) ?? [];
        list.push({ id: prim.groupMember ?? '', handle: b.handles[i] });
        written.set(prim.group, list);
      });
    }
    const entries: [string, number][] = [];
    for (const g of plan) {
      const members = written.get(g.id);
      if (!members?.length) continue;
      const handle = this.alloc();
      this.groupHandles.set(g.id, handle);
      entries.push([toUnicodeEscapes(g.name), handle]);
      const order = orderGroupHandles(g, members.map((m) => ({ id: m.id, handle: String(m.handle) }))).map(Number);
      const reactors = [this.H_GROUP_DICT];
      const { w, sizePos } = this.beginObject(T.GROUP, handle, reactors);
      w.TV(encodeText(g.description));
      w.BS(g.unnamed ? 1 : 0);
      w.BS(g.selectable ? 1 : 0);
      w.BL(order.length);
      this.objectHandles(w, sizePos, this.H_GROUP_DICT, reactors);
      for (const h of order) w.H(5, h);
      this.finish(handle, w);
    }
    this.writeDictionary(this.H_GROUP_DICT, this.H_NOD, entries);
  }

  /**
   * Dimension links (maal-kobling-dxf-dwg-01): an associative dimension in model space or on a sheet whose geometry is
   * written in the same space, each as one native object, gets a DIMASSOC in its extension dictionary, and the geometry
   * points back to it, so the dimension still follows its geometry after the file is opened again. Entity handles are
   * allocated already; the entities are written after this.
   */
  private writeDimAssocs(): void {
    const spaces: Array<[BlockOut, readonly CadEntity[] | undefined]> = [
      [this.modelSpace, this.doc.entities],
      [this.paperSpace, this.firstPaperLayout?.paperEntities],
      ...this.extraPaper.map((p): [BlockOut, readonly CadEntity[] | undefined] => [p.out, p.layout?.paperEntities]),
    ];
    // Dimensions in blocks keep no link; arc length and jogged ones are named as plain geometry already.
    const linkable = (e: CadEntity) => isAssociativeDim(e) && writtenAsFileDimension(e);
    for (const block of Object.values(this.doc.blocks)) this.dimensionLinksLost += block.entities.filter(linkable).length;
    for (const [b, entities] of spaces) {
      if (!entities?.some(isAssociativeDim)) continue;
      const handleOf = new Map<string, number>();
      b.prims.forEach((prim, i) => {
        if (prim.src) handleOf.set(prim.src, b.handles[i]);
      });
      const plan = planDimensionAssociations(entities, (e) => handleOf.has(e.id));
      this.dimensionLinksLost += entities.filter((e) => linkable(e) && handleOf.has(e.id) && !plan.has(e.id)).length;
      for (const [dimId, assoc] of plan) {
        const dim = handleOf.get(dimId)!;
        const dict = this.alloc();
        const obj = this.alloc();
        this.dimAssocLinks.set(dim, { reactors: [obj], xdic: dict });
        for (const r of assoc.refs) {
          const g = handleOf.get(r.geometry)!;
          const link = this.dimAssocLinks.get(g) ?? { reactors: [], xdic: 0 };
          if (!link.reactors.includes(obj)) link.reactors.push(obj);
          this.dimAssocLinks.set(g, link);
        }
        // The dimension's extension dictionary: owned by the dimension, hard-owns its DIMASSOC.
        const d = this.beginObject(T.DICTIONARY, dict, []);
        d.w.BL(1);
        d.w.BS(1); // cloning: keep existing
        d.w.RC(1); // hard owner
        d.w.TV('ACAD_DIMASSOC');
        this.objectHandles(d.w, d.sizePos, dim, []);
        d.w.H(2, obj);
        this.finish(dict, d.w);
        // AcDbDimAssoc: associativity bits, then one AcDbOsnapPointRef per bit.
        const { w, sizePos } = this.beginObject(CLASS_DIMASSOC, obj, [dict]);
        w.BL(assoc.associativity);
        w.B(0); // not trans-space
        w.RC(0); // rotated dimension type
        for (const r of assoc.refs) {
          w.TV('AcDbOsnapPointRef');
          w.RC(r.osnap);
          w.BL(1); // one main object
          w.BS(2); // subentity type: edge
          w.BL(r.gsMarker);
          w.BL(0); // no intersection objects
          w.BD(r.param);
          w.BD(r.point.x);
          w.BD(r.point.y);
          w.BD(0);
          w.B(0); // no last point ref
        }
        this.objectHandles(w, sizePos, dict, [dict]);
        w.H(4, dim);
        for (const r of assoc.refs) w.H(4, handleOf.get(r.geometry)!);
        this.finish(obj, w);
        this.dimAssocUsed = true;
      }
    }
  }

  /**
   * blok-beskaering-01: each clipped block copy gets an extension dictionary → ACAD_FILTER → SPATIAL → SPATIAL_FILTER,
   * as other programs write XCLIP. An inverted clip's filter has its own dictionary with the ACAD_XREC_ROUNDTRIP record
   * (the drawn boundary and the outline it was written as), so it opens inverted again. Entity handles are allocated.
   */
  private writeClipFilters(blocks: readonly BlockOut[]): void {
    for (const b of blocks) {
      b.prims.forEach((prim, i) => {
        if (prim.k !== 'insert' || !prim.clip) return;
        const f = prim.clip;
        const ins = b.handles[i];
        const xdict = this.alloc();
        const fd = this.alloc();
        const sf = this.alloc();
        const sx = f.inverted ? this.alloc() : 0;
        const link = this.dimAssocLinks.get(ins);
        this.dimAssocLinks.set(ins, { reactors: link?.reactors ?? [], xdic: xdict });
        this.writeOwnedDictionary(xdict, ins, [], 'ACAD_FILTER', fd);
        this.writeOwnedDictionary(fd, xdict, [xdict], 'SPATIAL', sf);
        const { w, sizePos } = this.beginObject(CLASS_SPATIAL_FILTER, sf, [fd]);
        w.BS(f.points.length);
        for (const p of f.points) w.P2RD(p);
        const n = f.normal ?? { x: 0, y: 0, z: 1 };
        const o = f.origin ?? { x: 0, y: 0, z: 0 };
        w.P3BD(n.x, n.y, n.z);
        w.P3BD(o.x, o.y, o.z);
        w.BS(f.off ? 0 : 1);
        w.BS(f.front !== undefined ? 1 : 0);
        if (f.front !== undefined) w.BD(f.front);
        w.BS(f.back !== undefined ? 1 : 0);
        if (f.back !== undefined) w.BD(f.back);
        for (const v of f.inverse) w.BD(v);
        for (const v of f.transform) w.BD(v);
        w.patchRL(sizePos, w.bit);
        w.H(4, fd);
        w.H(4, fd);
        w.H(3, sx);
        this.finish(sf, w);
        if (sx && f.inverted) {
          const xr = this.alloc();
          this.writeOwnedDictionary(sx, sf, [], 'ACAD_XREC_ROUNDTRIP', xr);
          this.writeClipRoundTrip(xr, sx, f.inverted, f.points);
        }
        this.clipFilterUsed = true;
      });
    }
  }

  /** A hard-owner dictionary with one entry, owned by `owner` (an extension dictionary or one inside it). */
  private writeOwnedDictionary(handle: number, owner: number, reactors: readonly number[], name: string, item: number): void {
    const d = this.beginObject(T.DICTIONARY, handle, reactors);
    d.w.BL(1);
    d.w.BS(1); // cloning: keep existing
    d.w.RC(1); // hard owner
    d.w.TV(name);
    this.objectHandles(d.w, d.sizePos, owner, reactors);
    d.w.H(2, item);
    this.finish(handle, d.w);
  }

  /** The XRECORD of an inverted clip: 102 markers with the drawn boundary and the outline written for it. */
  private writeClipRoundTrip(handle: number, owner: number, drawn: readonly Point2D[], outline: readonly Point2D[]): void {
    const { w, sizePos } = this.beginObject(T_XRECORD, handle, [owner]);
    const markers: Array<[string, readonly Point2D[]]> = [['ACAD_INVERTEDCLIP_ROUNDTRIP', drawn], ['ACAD_INVERTEDCLIP_ROUNDTRIP_COMPARE', outline]];
    // Group code (RS), then a string as RS length + RC code page + bytes, a point as 3 RD.
    let bytes = 0;
    for (const [m, pts] of markers) bytes += 2 + 2 + 1 + m.length + pts.length * (2 + 24);
    w.BL(bytes);
    for (const [m, pts] of markers) {
      w.RS(102);
      w.RS(m.length);
      w.RC(CODEPAGE_ANSI_1252);
      for (let i = 0; i < m.length; i++) w.RC(m.charCodeAt(i));
      for (const p of pts) {
        w.RS(10);
        w.RD(p.x);
        w.RD(p.y);
        w.RD(0);
      }
    }
    w.BS(1); // cloning flag: keep existing
    this.objectHandles(w, sizePos, owner, [owner]);
    this.finish(handle, w);
  }

  /** Link only boundaries that survived in the same space. DWG requires a reactor on each source, too. */
  private linkHatches(blocks: BlockOut[]): void {
    for (const block of blocks) {
      if (!block.prims.some(p => p.k === 'hatch')) continue;
      const handles = new Map<string, number>();
      block.prims.forEach((p, i) => {
        if (p.src && p.k !== 'dimension' && p.k !== 'point') handles.set(p.src, block.handles[i]);
      });
      block.prims.forEach((p, i) => {
        if (p.k !== 'hatch') return;
        const e = p.entity;
        const groups = hatchSources(e);
        if (!groups || groups.some(group => group.some(id => !handles.has(id)))) return;
        const refs = groups.map(group => group.map(id => handles.get(id)!));
        p.refs = refs;
        for (const targets of refs) for (const target of targets) {
          const link = this.dimAssocLinks.get(target) ?? { reactors: [], xdic: 0 };
          if (!link.reactors.includes(block.handles[i])) link.reactors.push(block.handles[i]);
          this.dimAssocLinks.set(target, link);
        }
      });
    }
  }

  private maskVariables = 0;
  private maskFrame = false;
  private wallStyle = 0;

  private writeDictionariesAndLayouts(): void {
    // maal-paa-valgt-lag-01: the layer chosen for new dimensions, as DIMLAYER in AcDbVariableDictionary.
    const dimLayer = dimLayerToWrite(this.doc);
    const varDict = dimLayer ? this.alloc() : 0;
    // Named object dictionary (entries sorted like AutoCAD)
    this.writeDictionary(this.H_NOD, 0, [
      ['ACAD_GROUP', this.H_GROUP_DICT],
      ['ACAD_LAYOUT', this.H_LAYOUT_DICT],
      ['ACAD_MLINESTYLE', this.H_MLSTYLE_DICT],
      ['ACAD_PLOTSETTINGS', this.H_PLOTSETTINGS_DICT],
      ['ACAD_PLOTSTYLENAME', this.H_PLOTSTYLE_DICT],
      ...(this.maskVariables ? [['ACAD_WIPEOUT_VARS', this.maskVariables] as [string, number]] : []),
      ...(varDict ? [[VARIABLE_DICTIONARY, varDict] as [string, number]] : []),
    ]);
    if (dimLayer && varDict) {
      const variable = this.alloc();
      this.writeDictionary(varDict, this.H_NOD, [[DIM_LAYER_VARIABLE, variable]]);
      const layerKey = dimLayer.toLowerCase();
      const written = dimLayer === '.' ? '.' : this.layers.find((l) => l.handle === this.layerByKey.get(layerKey))?.name
        ?? sanitizeSymbolName(dimLayer, 'LAYER');
      const { w, sizePos } = this.beginObject(CLASS_DICTIONARYVAR, variable, [varDict]);
      w.RC(0); // schema
      w.TV(written);
      this.objectHandles(w, sizePos, varDict, [varDict]);
      this.finish(variable, w);
      this.dictVarUsed = true;
    }
    this.writeDictionary(this.H_PLOTSETTINGS_DICT, this.H_NOD, []);
    this.writeDictionary(
      this.H_LAYOUT_DICT,
      this.H_NOD,
      this.layouts.map((l) => [l.name, l.handle] as [string, number]),
    );
    const styles: [string, number][] = [['Standard', this.H_MLSTYLE]];
    if (this.wallStyle) styles.push(['Desk2D', this.wallStyle]);
    this.writeDictionary(this.H_MLSTYLE_DICT, this.H_NOD, styles);
    if (this.maskVariables) {
      const { w, sizePos } = this.beginObject(CLASS_WIPEOUT_VARS, this.maskVariables, [this.H_NOD]);
      w.BS(this.maskFrame ? 1 : 0);
      this.objectHandles(w, sizePos, this.H_NOD, [this.H_NOD]);
      this.finish(this.maskVariables, w);
    }
    this.writeDictionary(
      this.H_PLOTSTYLE_DICT,
      this.H_NOD,
      [['Normal', this.H_PLACEHOLDER]],
      CLASS_DICTIONARYWDFLT,
      this.H_PLACEHOLDER,
    );

    // ACDBPLACEHOLDER "Normal"
    {
      const reactors = [this.H_PLOTSTYLE_DICT];
      const { w, sizePos } = this.beginObject(CLASS_PLACEHOLDER, this.H_PLACEHOLDER, reactors);
      this.objectHandles(w, sizePos, this.H_PLOTSTYLE_DICT, reactors);
      this.finish(this.H_PLACEHOLDER, w);
    }

    for (const [name, handle] of styles) {
      const reactors = [this.H_MLSTYLE_DICT];
      const { w, sizePos } = this.beginObject(T.MLINESTYLE, handle, reactors);
      w.TV(name);
      w.TV('');
      w.BS(handle === this.wallStyle ? 16 | 256 : 0); // square ends unless suppressed by the entity
      w.CMC(256); // fill color ByLayer
      w.BD(Math.PI / 2);
      w.BD(Math.PI / 2);
      w.RC(2);
      for (const off of [0.5, -0.5]) {
        w.BD(off);
        w.CMC(256);
        w.BS(0x7fff); // ByLayer linetype index
      }
      this.objectHandles(w, sizePos, this.H_MLSTYLE_DICT, reactors);
      this.finish(handle, w);
    }

    // LAYOUT objects
    const defaultPaper = this.isMetric ? { w: 297, h: 210, name: 'ISO_A4_(297.00_x_210.00_MM)' } : { w: 279.4, h: 215.9, name: 'Letter' };
    for (const lyt of this.layouts) {
      const paperMm = this.paperSizeByLayout.get(lyt.handle) ?? defaultPaper;
      const reactors = [this.H_LAYOUT_DICT];
      const { w, sizePos } = this.beginObject(CLASS_LAYOUT, lyt.handle, reactors);
      // PlotSettings part
      w.TV(''); // page setup name
      w.TV('none_device'); // printer / plot configuration
      w.BS(688); // plot layout flags
      w.BD(0);
      w.BD(0);
      w.BD(0);
      w.BD(0); // margins
      w.BD(paperMm.w);
      w.BD(paperMm.h);
      w.TV(paperMm.name);
      w.BD(0);
      w.BD(0); // plot origin
      // ark-tommer-forkert-01: sheets are written in mm (as in DXF), so their paper units are mm whatever the drawing units.
      w.BS(lyt.isModel && !this.isMetric ? 0 : 1); // paper units (1 = mm)
      w.BS(0); // plot rotation
      w.BS(lyt.isModel ? 0 : 5); // plot type (display / layout)
      w.BD(0);
      w.BD(0); // window min
      w.BD(0);
      w.BD(0); // window max
      w.TV(''); // plot view name
      w.BD(1); // real world units
      w.BD(1); // drawing units
      w.TV(''); // current style sheet
      w.BS(0); // scale type
      w.BD(1); // scale factor
      w.BD(0);
      w.BD(0); // paper image origin
      // Layout part
      w.TV(lyt.name);
      w.BS(lyt.tab);
      w.BS(lyt.isModel ? 1 : 0);
      w.P3BD(0, 0, 0); // INSBASE
      if (lyt.isModel) {
        w.P2RD({ x: 0, y: 0 });
        w.P2RD(this.isMetric ? { x: 420, y: 297 } : { x: 12, y: 9 });
      } else {
        w.P2RD({ x: 0, y: 0 });
        w.P2RD({ x: paperMm.w, y: paperMm.h }); // limits are in paper units (mm)
      }
      w.P3BD(0, 0, 0); // UCS origin
      w.P3BD(1, 0, 0); // UCS X axis
      w.P3BD(0, 1, 0); // UCS Y axis
      w.BD(0); // elevation
      w.BS(0); // ortho view type
      const bb = lyt.isModel ? this.bbox : null;
      if (bb) {
        w.P3BD(bb.minX, bb.minY, 0);
        w.P3BD(bb.maxX, bb.maxY, 0);
      } else {
        w.P3BD(1e20, 1e20, 1e20);
        w.P3BD(-1e20, -1e20, -1e20);
      }
      this.objectHandles(w, sizePos, this.H_LAYOUT_DICT, reactors);
      w.H(4, lyt.block);
      w.H(4, lyt.activeVport);
      w.H(5, 0); // base UCS
      w.H(5, 0); // named UCS
      this.finish(lyt.handle, w);
    }
  }

  // --------------------------------------------------------------------------
  // Blocks & entities
  // --------------------------------------------------------------------------

  private writeBlock(b: BlockOut): void {
    // Entity handles were allocated in build(), so prev/next links and owner refs are known
    const handles = b.handles;
    for (let i = 0; i < b.prims.length; i++) {
      const prim = b.prims[i];
      const prev = i > 0 ? handles[i - 1] : 0;
      const next = i + 1 < handles.length ? handles[i + 1] : 0;
      this.writeEntity(prim, handles[i], b, prev, next);
    }

    // BLOCK / ENDBLK entities
    const owner = b.entmode === 0 ? b.header : 0;
    const blockSty: Sty = { layer: this.layer0, color: 256, ltFlag: 0, ltype: 0, lw: LW_BYLAYER, ltscale: 1 };
    {
      // The DESK2D EED is mirrored on the BLOCK (AcDbBlockBegin) entity so entity-level readers can see it too.
      const ctx = this.beginEntity(T.BLOCK, b.blockEnt, blockSty, b.entmode, b.eed);
      ctx.w.TV(b.name);
      this.entityHandles(ctx, blockSty, b.entmode, owner, 0, 0);
      this.finish(b.blockEnt, ctx.w);
    }
    {
      const ctx = this.beginEntity(T.ENDBLK, b.endblk, blockSty, b.entmode);
      this.entityHandles(ctx, blockSty, b.entmode, owner, 0, 0);
      this.finish(b.endblk, ctx.w);
    }

    // BLOCK_HEADER table record
    const { w, sizePos } = this.beginObject(T.BLOCK_HEADER, b.header, [], b.eed);
    // AutoCAD adds the numeric suffix to both anonymous and extra paper block headers.
    // The BLOCK entity itself retains its full name.
    const paper = b.layout && b !== this.modelSpace;
    this.tableCommon(w, b.anonymous ? b.name.slice(0, 2) : paper ? '*Paper_Space' : b.name);
    w.B(b.anonymous ? 1 : 0);
    w.B(b.hasAttDefs ? 1 : 0);
    w.B(0); // is xref
    w.B(0); // xref overlaid
    w.B(0); // loaded xref
    w.P3BD(b.basePoint.x, b.basePoint.y, 0);
    w.TV(''); // xref path
    for (let i = 0; i < b.inserts.length; i++) w.RC(1); // insert count bytes
    w.RC(0);
    w.TV(b.description);
    w.BL(0); // preview data size
    this.tableHandles(w, sizePos, this.H_BLOCK_CONTROL);
    w.H(3, b.blockEnt);
    w.H(4, handles.length > 0 ? handles[0] : 0);
    w.H(4, handles.length > 0 ? handles[handles.length - 1] : 0);
    w.H(3, b.endblk);
    for (const ins of b.inserts) w.H(4, ins);
    w.H(5, b.layout);
    this.finish(b.header, w);
  }

  private beginEntity(type: number, handle: number, sty: Sty, entmode: number, eed?: readonly EedBlock[]) {
    const own = sty.rgb && type !== T.BLOCK && type !== T.ENDBLK && type !== T.SEQEND;
    const ctx = this.begin(type, handle, own ? [...(eed ?? []), eedStrings(this.H_APPID_COLOR, [sty.rgb!])] : eed);
    const w = ctx.w;
    // Only the entity itself points to its GROUP, never the ATTRIBs and SEQEND that follow it.
    const reactors = this.pendingReactor && type !== T.BLOCK && type !== T.ENDBLK ? [this.pendingReactor] : [];
    const link = type !== T.BLOCK && type !== T.ENDBLK ? this.pendingDimAssoc : undefined;
    if (link) reactors.push(...link.reactors);
    this.pendingReactor = 0;
    this.pendingDimAssoc = undefined;
    w.B(0); // no graphic preview
    w.BB(entmode);
    w.BL(reactors.length); // reactors
    w.B(0); // nolinks = 0 -> explicit prev/next links follow
    w.CMC(sty.color);
    w.BD(sty.ltscale);
    w.BB(sty.ltFlag);
    w.BB(0); // plot style ByLayer
    w.BS(sty.invisible && type !== T.BLOCK && type !== T.ENDBLK && type !== T.SEQEND ? 1 : 0); // invisibility (DXF 60)
    w.RC(sty.lw);
    return { ...ctx, reactors, xdic: link?.xdic ?? 0 };
  }

  private entityHandles(
    ctx: { w: BitWriter; sizePos: number; reactors?: readonly number[]; xdic?: number },
    sty: Sty,
    entmode: number,
    owner: number,
    prev: number,
    next: number,
  ): void {
    const w = ctx.w;
    w.patchRL(ctx.sizePos, w.bit);
    if (entmode === 0) w.H(4, owner);
    for (const r of ctx.reactors ?? []) w.H(4, r);
    w.H(3, ctx.xdic ?? 0); // xdictionary
    w.H(4, prev);
    w.H(4, next);
    w.H(5, sty.layer);
    if (sty.ltFlag === 3) w.H(5, sty.ltype);
  }

  private writeTextBody(w: BitWriter, t: TextSpec): number {
    const hasAlign = t.align !== 0;
    let df = 1 | 32 | 128; // elevation, generation & vertical alignment use defaults
    if (!hasAlign) df |= 2 | 64;
    if (t.obl === 0) df |= 4;
    if (t.rot === 0) df |= 8;
    if (t.wf === 1) df |= 16;
    w.RC(df);
    w.P2RD(t.p);
    if (!(df & 2)) {
      w.DD(t.p.x, t.p.x);
      w.DD(t.p.y, t.p.y);
    }
    w.BE();
    w.BT(0);
    if (!(df & 4)) w.RD(t.obl);
    if (!(df & 8)) w.RD(t.rot);
    w.RD(t.h);
    if (!(df & 16)) w.RD(t.wf);
    w.TV(t.text);
    if (!(df & 64)) w.BS(t.align);
    return df;
  }

  private writeEntity(prim: Prim, handle: number, b: BlockOut, prev: number, next: number): void {
    this.pendingReactor = prim.group ? this.groupHandles.get(prim.group) ?? 0 : 0;
    this.pendingDimAssoc = this.dimAssocLinks.get(handle);
    const entmode = b.entmode;
    const owner = b.header;
    const sty = prim.sty;
    switch (prim.k) {
      case 'viewport': {
        const { width, height, view } = prim;
        const fit = this.bbox ? { center: bboxCenter(this.bbox), size: bboxSize(this.bbox) }
          : { center: { x: 0, y: 0 }, size: { width: 100, height: 100 } };
        const t = view && computeViewportModelTransform(view, this.doc.settings.units, fit);
        const center = { x: width / 2, y: height / 2 };
        const frozen = new Set<number>();
        const freeze = (name: string) => {
          const h = this.layerByKey.get(name.toLowerCase());
          if (h) frozen.add(h);
        };
        for (const name of view?.frozenLayers ?? []) freeze(name);
        for (const [name, settings] of Object.entries(view?.layerOverrides ?? {})) {
          if (settings?.visible === false || settings?.frozen) freeze(name);
        }
        const viewHeight = t ? height / t.paperMmPerModelUnit : height;
        const display = t ? viewportWcsToDcsCenter({ x: t.modelCx, y: t.modelCy }, t.twistRad) : center;
        // Put the editable settings on their own viewport. A large sheet no longer shares a single
        // 16 KB XDATA allowance. Keep enough of the native view to recognize edits in other programs.
        let eed: EedBlock[] | undefined;
        if (view) {
          this.layoutViewports.kept++;
          const native = { v: 1, display, viewHeight, layers: [...frozen].map(h => h.toString(16).toUpperCase()) };
          let chunks = jsonEedChunks({ ...native, viewport: view });
          if (!chunks) {
            const { layerOverrides, frozenLayers, ...lean } = view;
            chunks = jsonEedChunks({ ...native, viewport: lean });
            if (chunks) this.layoutViewports.trimmed++;
            else this.layoutViewports.dropped++;
          }
          if (chunks) eed = [eedStrings(this.H_APPID_DESK2D, chunks)];
        }
        const ctx = this.beginEntity(T.VIEWPORT, handle, sty, entmode, eed);
        const { w } = ctx;
        // Open Design Specification 20.4.38. Paper coordinates are mm, VIEWCTR is in DCS,
        // and VIEWSIZE is in model units. DXF 68/69 have no serialized slots in AC1015.
        w.P3BD(t?.paperCx ?? center.x, t?.paperCy ?? center.y, 0);
        w.BD(width);
        w.BD(height);
        w.P3BD(0, 0, 0); // target
        w.P3BD(0, 0, 1); // direction
        w.BD(t?.twistRad ?? 0);
        w.BD(viewHeight);
        w.BD(50); // lens
        w.BD(0); w.BD(0); w.BD(0); // clipping planes and snap angle
        w.P2RD(display);
        w.P2RD({ x: 0, y: 0 }); // snap base
        w.P2RD({ x: 10, y: 10 }); // snap spacing
        w.P2RD({ x: 10, y: 10 }); // grid spacing
        w.BS(100); // circle zoom
        w.BL(frozen.size);
        w.BL(32800 | (view?.locked ? 16384 : 0));
        w.TV(''); // style sheet
        w.RC(0); // 2D wireframe
        w.B(0); w.B(1); // UCS icon at origin, UCS per viewport
        w.P3BD(0, 0, 0);
        w.P3BD(1, 0, 0);
        w.P3BD(0, 1, 0);
        w.BD(0); w.BS(0); // elevation, ortho type
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        for (const h of frozen) w.H(5, h);
        w.H(4, 0); // clip boundary
        w.H(5, this.viewportHeaders.get(handle) ?? 0);
        w.H(5, 0); w.H(5, 0); // named and base UCS
        this.finish(handle, w);
        return;
      }
      case 'wipeout': {
        const ctx = this.beginEntity(CLASS_WIPEOUT, handle, sty, entmode, prim.eed);
        const { w } = ctx;
        const { x, y, size, clip } = prim.mask;
        w.BL(0);
        w.P3BD(x, y, 0); w.P3BD(size, 0, 0); w.P3BD(0, size, 0);
        w.RD(1); w.RD(1);
        w.BS(7); w.B(1); w.RC(50); w.RC(50); w.RC(0);
        // Binary WIPEOUT closes implicitly. DXF includes the repeated first vertex.
        w.BS(2); w.BL(clip.length - 1);
        for (let i = 0; i < clip.length - 1; i++) { w.RD(clip[i].x); w.RD(clip[i].y); }
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, 0); w.H(3, 0); // no picture file or image reactor
        this.finish(handle, w);
        return;
      }
      case 'mline': {
        const ctx = this.beginEntity(T.MLINE, handle, sty, entmode, prim.eed);
        const { w } = ctx;
        const { width, just, flags, vertices } = prim.wall;
        w.BD(width); w.RC(just);
        w.P3BD(vertices[0].point.x, vertices[0].point.y, 0); w.P3BD(0, 0, 1);
        w.BS(flags); w.RC(2); w.BS(vertices.length);
        for (const { point, dir, miter, offsets } of vertices) {
          w.P3BD(point.x, point.y, 0); w.P3BD(dir.x, dir.y, 0); w.P3BD(miter.x, miter.y, 0);
          for (const offset of offsets) {
            w.BS(2); w.BD(offset); w.BD(0); w.BS(0);
          }
        }
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, this.wallStyle);
        this.finish(handle, w);
        return;
      }
      case 'hatch': {
        const e = prim.entity;
        const { lines, scale, angle } = patternRecord(e, prim.custom);
        const ctx = this.beginEntity(T.HATCH, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.BD(0);
        w.P3BD(0, 0, 1);
        w.TV(prim.custom?.name.toUpperCase() ?? e.pattern);
        w.B(e.pattern === 'SOLID' ? 1 : 0);
        w.B(prim.refs ? 1 : 0);
        w.BL(e.loops.length);
        for (const [index, loop] of e.loops.entries()) {
          w.BL(2); // polyline
          w.B(0); // straight edges
          w.B(1); // closed
          w.BL(loop.length);
          for (const p of loop) {
            w.RD(p.x);
            w.RD(p.y);
          }
          w.BL(prim.refs?.[index].length ?? 0);
        }
        w.BS(e.islandMode === 'outer' ? 1 : e.islandMode === 'ignore' ? 2 : 0);
        w.BS(prim.custom || isMaterial(e.pattern) ? 2 : 1);
        if (e.pattern !== 'SOLID') {
          w.BD(angle * Math.PI / 180);
          w.BD(scale);
          w.B(0);
          w.BS(lines.length);
          for (const line of lines) {
            w.BD(line.radians);
            w.BD(line.x);
            w.BD(line.y);
            w.BD(line.dx);
            w.BD(line.dy);
            w.BS(line.dash.length);
            for (const d of line.dash) w.BD(d);
          }
        }
        w.BL(0); // seed points
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        if (prim.refs) for (const group of prim.refs) for (const ref of group) w.H(4, ref);
        this.finish(handle, w);
        return;
      }
      case 'line': {
        const ctx = this.beginEntity(T.LINE, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.B(1); // z is zero
        w.RD(prim.p1.x);
        w.DD(prim.p2.x, prim.p1.x);
        w.RD(prim.p1.y);
        w.DD(prim.p2.y, prim.p1.y);
        w.BT(0);
        w.BE();
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        this.finish(handle, w);
        return;
      }
      case 'circle':
      case 'arc': {
        const ctx = this.beginEntity(prim.k === 'arc' ? T.ARC : T.CIRCLE, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.P3BD(prim.c.x, prim.c.y, 0);
        w.BD(prim.r);
        w.BT(0);
        w.BE();
        if (prim.k === 'arc') {
          w.BD(prim.a0);
          w.BD(prim.a1);
        }
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        this.finish(handle, w);
        return;
      }
      case 'point': {
        const ctx = this.beginEntity(T.POINT, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.BD(prim.p.x);
        w.BD(prim.p.y);
        w.BD(0);
        w.BT(0);
        w.BE();
        w.BD(prim.ang);
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        this.finish(handle, w);
        return;
      }
      case 'lwpoly': {
        const ctx = this.beginEntity(T.LWPOLYLINE, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        const v = prim.v;
        const hasBulge = v.some((p) => p.bulge !== undefined && Math.abs(p.bulge) > 1e-12);
        // Start and end width per segment (flag 32) replace the constant width (flag 4), as AutoCAD writes them.
        const hasWidths = v.some((p) => p.startWidth !== undefined || p.endWidth !== undefined);
        const flag = (prim.closed ? 0x200 : 0) | (prim.width > 0 && !hasWidths ? 4 : 0) | (hasBulge ? 16 : 0) | (hasWidths ? 32 : 0);
        w.BS(flag);
        if (flag & 4) w.BD(prim.width);
        w.BL(v.length);
        if (flag & 16) w.BL(v.length);
        if (flag & 32) w.BL(v.length);
        w.RD(v[0].x);
        w.RD(v[0].y);
        for (let i = 1; i < v.length; i++) {
          w.DD(v[i].x, v[i - 1].x);
          w.DD(v[i].y, v[i - 1].y);
        }
        if (flag & 16) for (const p of v) w.BD(p.bulge ?? 0);
        if (flag & 32) {
          for (const p of v) {
            w.BD(p.startWidth ?? prim.width);
            w.BD(p.endWidth ?? prim.width);
          }
        }
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        this.finish(handle, w);
        return;
      }
      case 'text': {
        const ctx = this.beginEntity(T.TEXT, handle, sty, entmode, prim.eed);
        this.writeTextBody(ctx.w, prim.t);
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        ctx.w.H(5, prim.t.style);
        this.finish(handle, ctx.w);
        return;
      }
      case 'attdef': {
        const ctx = this.beginEntity(T.ATTDEF, handle, sty, entmode);
        const w = ctx.w;
        this.writeTextBody(w, prim.t);
        w.TV(prim.tag);
        w.BS(0); // field length
        w.RC(prim.flags);
        w.TV(prim.prompt);
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, prim.t.style);
        this.finish(handle, w);
        return;
      }
      case 'mtext': {
        const ctx = this.beginEntity(T.MTEXT, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.P3BD(prim.p.x, prim.p.y, 0);
        w.P3BD(0, 0, 1); // extrusion
        w.P3BD(Math.cos(prim.rot), Math.sin(prim.rot), 0); // x-axis direction
        w.BD(prim.w); // reference rectangle width
        w.BD(prim.h); // text height
        w.BS(1); // attachment: top left
        w.BS(1); // drawing direction: left to right
        w.BD(prim.lines * prim.h * prim.spacing * (5 / 3)); // extents height (approx.)
        w.BD(prim.w > 0 ? prim.w : prim.h * 10); // extents width (approx.)
        w.TV(prim.text);
        w.BS(1); // line spacing style: at least
        w.BD(prim.spacing);
        w.B(0); // unknown
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, prim.style);
        this.finish(handle, w);
        return;
      }
      case 'tolerance': {
        // Open Design Specification §20.4.70 (R2000): no height or gap fields (R13–R14 only); then the handles.
        const ctx = this.beginEntity(T.TOLERANCE, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.P3BD(prim.p.x, prim.p.y, 0); // insertion point (DXF 10)
        w.P3BD(prim.dir.x, prim.dir.y, 0); // x direction (DXF 11)
        w.P3BD(0, 0, 1); // extrusion (DXF 210)
        w.TV(prim.text); // frame text (DXF 1)
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, prim.dimstyle); // DIMSTYLE (DXF 3)
        this.finish(handle, w);
        return;
      }
      case 'ellipse': {
        const ctx = this.beginEntity(T.ELLIPSE, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.P3BD(prim.c.x, prim.c.y, 0);
        w.P3BD(prim.major.x, prim.major.y, 0);
        w.P3BD(0, 0, 1);
        w.BD(prim.ratio);
        w.BD(prim.s);
        w.BD(prim.e);
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        this.finish(handle, w);
        return;
      }
      case 'solid': {
        const ctx = this.beginEntity(T.SOLID, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.BT(0);
        w.BD(0); // elevation
        w.P2RD(prim.c1);
        w.P2RD(prim.c2);
        w.P2RD(prim.c3);
        w.P2RD(prim.c4);
        w.BE();
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        this.finish(handle, w);
        return;
      }
      case 'insert': {
        const attHandles = prim.attribs.map(() => this.alloc());
        const seqend = attHandles.length > 0 ? this.alloc() : 0;
        const ctx = this.beginEntity(T.INSERT, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.P3BD(prim.p.x, prim.p.y, 0);
        if (prim.sx === 1 && prim.sy === 1) {
          w.BB(3);
        } else {
          w.BB(0);
          w.RD(prim.sx);
          w.DD(prim.sy, prim.sx);
          w.DD(1, prim.sx);
        }
        w.BD(prim.rot);
        w.P3BD(0, 0, 1);
        w.B(attHandles.length > 0 ? 1 : 0);
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, prim.block);
        if (attHandles.length > 0) {
          w.H(4, attHandles[0]);
          w.H(4, attHandles[attHandles.length - 1]);
          w.H(3, seqend);
        }
        this.finish(handle, w);
        // ATTRIB entities (owned by the INSERT) + SEQEND
        for (let i = 0; i < prim.attribs.length; i++) {
          const a = prim.attribs[i];
          const actx = this.beginEntity(T.ATTRIB, attHandles[i], a.sty, 0);
          this.writeTextBody(actx.w, a.t);
          actx.w.TV(a.tag);
          actx.w.BS(0); // field length
          actx.w.RC(a.flags);
          this.entityHandles(
            actx,
            a.sty,
            0,
            handle,
            i > 0 ? attHandles[i - 1] : 0,
            i + 1 < attHandles.length ? attHandles[i + 1] : 0,
          );
          actx.w.H(5, a.t.style);
          this.finish(attHandles[i], actx.w);
        }
        if (seqend) {
          const sctx = this.beginEntity(T.SEQEND, seqend, sty, 0);
          this.entityHandles(sctx, sty, 0, handle, 0, 0);
          this.finish(seqend, sctx.w);
        }
        return;
      }
      case 'dimension': {
        // Open Design Specification §20.4.22–29 (R2000): common dimension data, then the type's fields.
        const ctx = this.beginEntity(prim.type, handle, sty, entmode, prim.eed);
        const w = ctx.w;
        w.BD(0); // extrusion
        w.BD(0);
        w.BD(1);
        w.P2RD(prim.textMid);
        w.BD(0); // elevation
        // flags 1: bit 0 = text at its default place (DXF 70 without 128), bit 1 = block used by this dimension only (32)
        w.RC(prim.userPlaced ? 2 : 3);
        w.TV(prim.userText);
        w.BD(0); // text rotation (0 = along the dimension line)
        w.BD(prim.horizDir ?? 0); // horizontal direction
        w.BD(1); // insertion scale x, y, z of the *D block
        w.BD(1);
        w.BD(1);
        w.BD(0); // insertion rotation
        w.BS(5); // attachment point: middle center
        w.BS(1); // line spacing style: at least
        w.BD(1); // line spacing factor
        w.BD(prim.measurement);
        w.P2RD({ x: 0, y: 0 }); // 12-pt: insertion point of the *D block
        for (const f of prim.tail) {
          if ('p' in f) w.P3BD(f.p.x, f.p.y, 0);
          else if ('bd' in f) w.BD(f.bd);
          else w.RC(f.rc);
        }
        this.entityHandles(ctx, sty, entmode, owner, prev, next);
        w.H(5, prim.dimstyle);
        w.H(5, prim.block);
        this.finish(handle, w);
        return;
      }
    }
  }

  // --------------------------------------------------------------------------
  // Header variables / classes / file assembly
  // --------------------------------------------------------------------------

  private headerVariables(handseed: number): Uint8Array {
    const doc = this.doc;
    const s = doc.settings;
    const w = new BitWriter(1024);
    const now = Date.now();
    const created = julianDate(parseDateMs(doc.createdAt, now));
    const updated = julianDate(parseDateMs(doc.modifiedAt, now));
    const bb = this.bbox;
    const units = s?.units ?? 'mm';
    // A drawing imported with units Desk2D cannot represent keeps its original code (never relabelled).
    const insUnits = s?.unsupportedSourceUnitsCode ?? (units === 'in' ? 1 : units === 'ft' ? 2 : units === 'cm' ? 5 : units === 'm' ? 6 : 4);
    const pos = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);

    w.BD(412148564080.0);
    w.BD(1);
    w.BD(1);
    w.BD(1);
    w.TV('m');
    w.TV('');
    w.TV('');
    w.TV('');
    w.BL(24);
    w.BL(0);
    w.H(5, this.viewportHeaders.get(this.paperSpace.handles[0]) ?? 0);
    w.B(1); // DIMASO
    w.B(1); // DIMSHO
    w.B(0); // PLINEGEN
    w.B(s?.ortho ? 1 : 0); // ORTHOMODE
    w.B(1); // REGENMODE
    w.B(1); // FILLMODE
    w.B(0); // QTEXTMODE
    w.B(s?.linetypeUnits === 'drawing' && s?.psltscale === false ? 0 : 1); // PSLTSCALE
    w.B(0); // LIMCHECK
    w.B(1); // USRTIMER
    w.B(0); // SKPOLY
    w.B(0); // ANGDIR
    w.B(0); // SPLFRAME
    w.B(0); // MIRRTEXT
    w.B(1); // WORLDVIEW
    w.B(1); // TILEMODE
    w.B(0); // PLIMCHECK
    w.B(1); // VISRETAIN
    w.B(0); // DISPSILH
    w.B(0); // PELLIPSE
    w.BS(1); // PROXYGRAPHICS
    w.BS(3020); // TREEDEPTH
    w.BS(s?.lengthFormat ?? 2); // LUNITS
    w.BS(Math.max(0, Math.min(8, Math.round(s?.precision ?? 4)))); // LUPREC
    w.BS(0); // AUNITS
    w.BS(0); // AUPREC
    w.BS(1); // ATTMODE
    w.BS(s?.pdmode ?? 0); // PDMODE
    for (let i = 0; i < 5; i++) w.BS(0); // USERI1-5
    w.BS(8); // SPLINESEGS
    w.BS(6); // SURFU
    w.BS(6); // SURFV
    w.BS(6); // SURFTYPE
    w.BS(6); // SURFTAB1
    w.BS(6); // SURFTAB2
    w.BS(6); // SPLINETYPE
    w.BS(3); // SHADEDGE
    w.BS(70); // SHADEDIF
    w.BS(0); // UNITMODE
    w.BS(64); // MAXACTVP
    w.BS(4); // ISOLINES
    w.BS(0); // CMLJUST
    w.BS(50); // TEXTQLTY
    w.BD(s ? exchangeLtscale(doc) : 1); // LTSCALE: the pattern Desk2D shows (linetypeScale.ts)
    w.BD(s?.textHeight > 0 ? s.textHeight : 2.5); // TEXTSIZE
    w.BD(1); // TRACEWID
    w.BD(1); // SKETCHINC
    w.BD(pos(s?.filletRadius, 0)); // FILLETRAD
    w.BD(0); // THICKNESS
    w.BD(0); // ANGBASE
    w.BD(pos(s?.pdsize, 0)); // PDSIZE
    w.BD(0); // PLINEWID
    for (let i = 0; i < 5; i++) w.BD(0); // USERR1-5
    w.BD(pos(s?.chamferDist1, 0)); // CHAMFERA
    w.BD(pos(s?.chamferDist2, 0)); // CHAMFERB
    w.BD(0); // CHAMFERC
    w.BD(0); // CHAMFERD
    w.BD(0.5); // FACETRES
    w.BD(this.isMetric ? 20 : 1); // CMLSCALE
    w.BD(1); // CELTSCALE
    w.TV('acad'); // MENUNAME
    w.BL(created[0]);
    w.BL(created[1]); // TDCREATE
    w.BL(updated[0]);
    w.BL(updated[1]); // TDUPDATE
    w.BL(0);
    w.BL(0); // TDINDWG
    w.BL(0);
    w.BL(0); // TDUSRTIMER
    w.CMC(256); // CECOLOR
    w.H(0, handseed); // HANDSEED
    w.H(5, this.layerByKey.get((doc.currentLayer || '0').toLowerCase()) ?? this.layer0); // CLAYER
    w.H(5, this.styleHandle(doc.currentTextStyle)); // TEXTSTYLE
    w.H(5, this.H_LT_BYLAYER); // CELTYPE
    w.H(5, this.H_DIMSTYLE_ACTIVE); // DIMSTYLE
    w.H(5, this.H_MLSTYLE); // CMLSTYLE
    w.BD(0); // PSVPSCALE
    // Paper space
    w.P3BD(0, 0, 0); // PINSBASE
    w.P3BD(1e20, 1e20, 1e20); // PEXTMIN
    w.P3BD(-1e20, -1e20, -1e20); // PEXTMAX
    w.P2RD({ x: 0, y: 0 }); // PLIMMIN
    w.P2RD(this.isMetric ? { x: 297, y: 210 } : { x: 279.4, y: 215.9 }); // PLIMMAX (paper space is in mm)
    w.BD(0); // PELEVATION
    w.P3BD(0, 0, 0); // PUCSORG
    w.P3BD(1, 0, 0); // PUCSXDIR
    w.P3BD(0, 1, 0); // PUCSYDIR
    w.H(5, 0); // PUCSNAME
    w.H(5, 0); // PUCSORTHOREF
    w.BS(0); // PUCSORTHOVIEW
    w.H(5, 0); // PUCSBASE
    for (let i = 0; i < 6; i++) w.P3BD(0, 0, 0); // PUCSORG TOP/BOTTOM/LEFT/RIGHT/FRONT/BACK
    // Model space
    w.P3BD(0, 0, 0); // INSBASE
    if (bb) {
      w.P3BD(bb.minX, bb.minY, 0); // EXTMIN
      w.P3BD(bb.maxX, bb.maxY, 0); // EXTMAX
    } else {
      w.P3BD(1e20, 1e20, 1e20);
      w.P3BD(-1e20, -1e20, -1e20);
    }
    w.P2RD({ x: 0, y: 0 }); // LIMMIN
    w.P2RD(this.isMetric ? { x: 420, y: 297 } : { x: 12, y: 9 }); // LIMMAX
    w.BD(0); // ELEVATION
    // tekst-i-drejet-ucs-01: a rotated or moved UCS is saved; the world UCS writes the same bytes as before.
    const fileUcs = ucsFileAxes(doc.ucs);
    w.P3BD(fileUcs?.origin.x ?? 0, fileUcs?.origin.y ?? 0, 0); // UCSORG
    w.P3BD(fileUcs?.xDir.x ?? 1, fileUcs?.xDir.y ?? 0, 0); // UCSXDIR
    w.P3BD(fileUcs?.yDir.x ?? 0, fileUcs?.yDir.y ?? 1, 0); // UCSYDIR
    w.H(5, 0); // UCSNAME
    w.H(5, 0); // UCSORTHOREF
    w.BS(0); // UCSORTHOVIEW
    w.H(5, 0); // UCSBASE
    for (let i = 0; i < 6; i++) w.P3BD(0, 0, 0); // UCSORG TOP/BOTTOM/LEFT/RIGHT/FRONT/BACK
    const ds = doc.dimStyle;
    w.TV(ds?.dimPost !== undefined ? encodeText(ds.dimPost) : ds?.unitSuffix ? encodeText(`<> ${ds.unitSuffix}`) : ''); // DIMPOST
    w.TV(ds?.altPost !== undefined ? encodeText(ds.altPost) : ds?.altSuffix ? encodeText(` ${ds.altSuffix}`) : ''); // DIMAPOST
    this.writeDimBody(w, ds, () => {
      w.H(5, this.H_STYLE_STANDARD); // DIMTXSTY
      w.H(5, 0); // DIMLDRBLK
      w.H(5, 0); // DIMBLK
      w.H(5, 0); // DIMBLK1
      w.H(5, 0); // DIMBLK2
    });
    w.H(3, this.H_BLOCK_CONTROL);
    w.H(3, this.H_LAYER_CONTROL);
    w.H(3, this.H_STYLE_CONTROL);
    w.H(3, this.H_LTYPE_CONTROL);
    w.H(3, this.H_VIEW_CONTROL);
    w.H(3, this.H_UCS_CONTROL);
    w.H(3, this.H_VPORT_CONTROL);
    w.H(3, this.H_APPID_CONTROL);
    w.H(3, this.H_DIMSTYLE_CONTROL);
    w.H(3, this.H_VX_CONTROL);
    w.H(5, this.H_GROUP_DICT); // DICTIONARY (ACAD_GROUP)
    w.H(5, this.H_MLSTYLE_DICT); // DICTIONARY (ACAD_MLINESTYLE)
    w.H(3, this.H_NOD); // DICTIONARY (NAMED OBJECTS)
    w.BS(1); // TSTACKALIGN
    w.BS(70); // TSTACKSIZE
    w.TV(''); // HYPERLINKBASE
    w.TV(''); // STYLESHEET
    w.H(5, this.H_LAYOUT_DICT);
    w.H(5, this.H_PLOTSETTINGS_DICT);
    w.H(5, this.H_PLOTSTYLE_DICT);
    // Flags: CELWEIGHT=ByLayer, LWDISPLAY off, EXTNAMES on, PSTYLEMODE = color-dependent
    w.BL(LW_BYLAYER | 0x200 | 0x800 | 0x2000);
    w.BS(insUnits); // INSUNITS
    w.BS(0); // CEPSNTYPE
    w.TV(guidFromSeed(`${doc.id}|fingerprint`)); // FINGERPRINTGUID
    w.TV(guidFromSeed(`${doc.id}|${doc.modifiedAt ?? ''}|version`)); // VERSIONGUID
    w.H(5, this.paperSpace.header); // BLOCK_RECORD (*PAPER_SPACE)
    w.H(5, this.modelSpace.header); // BLOCK_RECORD (*MODEL_SPACE)
    w.H(5, this.H_LT_BYLAYER);
    w.H(5, this.H_LT_BYBLOCK);
    w.H(5, this.H_LT_CONTINUOUS);
    for (let i = 0; i < 4; i++) w.BS(0); // R14+ unknown shorts
    return w.bytes();
  }

  private classesData(): Uint8Array {
    const w = new BitWriter(512);
    const classes = [
      ...R2000_CLASSES,
      // Class numbers follow their place in the list, so they stay consecutive: a used class also lists the ones
      // before it, used or not (DIMASSOC 503, DICTIONARYVAR 504, SPATIAL_FILTER 505).
      ...(this.dimAssocUsed || this.dictVarUsed || this.clipFilterUsed || this.maskVariables ? [{ num: CLASS_DIMASSOC, cpp: 'AcDbDimAssoc', dxf: 'DIMASSOC' }] : []),
      ...(this.dictVarUsed || this.clipFilterUsed || this.maskVariables ? [{ num: CLASS_DICTIONARYVAR, cpp: 'AcDbDictionaryVar', dxf: 'DICTIONARYVAR' }] : []),
      ...(this.clipFilterUsed || this.maskVariables ? [{ num: CLASS_SPATIAL_FILTER, cpp: 'AcDbSpatialFilter', dxf: 'SPATIAL_FILTER' }] : []),
      ...(this.maskVariables ? [
        { num: CLASS_WIPEOUT, cpp: 'AcDbWipeout', dxf: 'WIPEOUT' },
        { num: CLASS_WIPEOUT_VARS, cpp: 'AcDbWipeoutVariables', dxf: 'WIPEOUTVARIABLES' },
      ] : []),
    ];
    for (const c of classes) {
      w.BS(c.num);
      w.BS(c.num === CLASS_WIPEOUT ? 2175 : 0);
      w.TV(c.num >= CLASS_WIPEOUT ? 'WipeOut' : 'ObjectDBX Classes');
      w.TV(c.cpp);
      w.TV(c.dxf);
      w.B(0); // was a zombie
      w.BS(c.num === CLASS_WIPEOUT ? 0x1f2 : 0x1f3);
    }
    return w.bytes();
  }

  /** Wrap a bit-coded data block as `sentinel | RL size | data | RS CRC | end sentinel`. */
  private section(start: readonly number[], data: Uint8Array, end: readonly number[]): Uint8Array {
    const out = new Uint8Array(16 + 4 + data.length + 2 + 16);
    out.set(start, 0);
    out.set(u32le(data.length), 16);
    out.set(data, 20);
    const crc = crc16(out, 16, 20 + data.length, 0xc0c1);
    out[20 + data.length] = crc & 0xff;
    out[21 + data.length] = (crc >>> 8) & 0xff;
    out.set(end, 22 + data.length);
    return out;
  }

  private auxHeader(handseed: number): Uint8Array {
    const doc = this.doc;
    const now = Date.now();
    const created = julianDate(parseDateMs(doc.createdAt, now));
    const updated = julianDate(parseDateMs(doc.modifiedAt, now));
    const b: number[] = [0xff, 0x88, 0x01];
    b.push(...u16le(ACAD_DWG_VERSION_AC1015), ...u16le(0)); // dwg / maintenance version
    b.push(...u32le(1)); // number of saves
    b.push(...u32le(0xffffffff)); // -1
    b.push(...u16le(1), ...u16le(0)); // number of saves part 1 / 2
    b.push(...u32le(0));
    b.push(...u16le(ACAD_DWG_VERSION_AC1015), ...u16le(0)); // dwg version (created by)
    b.push(...u16le(ACAD_DWG_VERSION_AC1015), ...u16le(0)); // dwg version (saved by)
    for (const v of [0x0005, 0x0893, 0x0005, 0x0893, 0x0000, 0x0001]) b.push(...u16le(v));
    for (let i = 0; i < 5; i++) b.push(...u32le(0));
    b.push(...u32le(created[0]), ...u32le(created[1])); // TDCREATE
    b.push(...u32le(updated[0]), ...u32le(updated[1])); // TDUPDATE
    b.push(...u32le(handseed), ...u32le(0)); // HANDSEED (64-bit)
    b.push(...u16le(0), ...u16le(1)); // plot stamp, number of saves + 1
    b.push(...u32le(0), ...u32le(0), ...u32le(0)); // zeros
    b.push(...u32le(1)); // number of saves
    for (let i = 0; i < 4; i++) b.push(...u32le(0));
    return Uint8Array.from(b);
  }

  private assembleFile(): Uint8Array {
    const handseed = this.nextHandle;
    const sink = new ByteSink();

    // --- File header placeholder (patched at the end) ---
    const NUM_SECTIONS = 6;
    const FILE_HEADER_SIZE = 0x19 + NUM_SECTIONS * 9 + 2 + 16;
    sink.push(new Uint8Array(FILE_HEADER_SIZE));

    // --- AuxHeader (section 5) ---
    const auxAddr = sink.length;
    const aux = this.auxHeader(handseed);
    sink.push(aux);

    // --- Thumbnail / preview image (empty) ---
    const thumbAddr = sink.length;
    sink.push([...SENT_THUMB_START, ...u32le(1), 0, ...SENT_THUMB_END]);

    // --- Header variables (section 0) ---
    const hdrAddr = sink.length;
    const hdr = this.section(SENT_HEADER_START, this.headerVariables(handseed), SENT_HEADER_END);
    sink.push(hdr);

    // --- Classes (section 1) ---
    const clsAddr = sink.length;
    const cls = this.section(SENT_CLASSES_START, this.classesData(), SENT_CLASSES_END);
    sink.push(cls);

    // --- Objects (sorted by handle) ---
    const sortedHandles = [...this.objects.keys()].sort((a, b) => a - b);
    const locations = new Map<number, number>();
    for (const h of sortedHandles) {
      locations.set(h, sink.length);
      sink.push(this.objects.get(h)!);
    }

    // --- Object map (section 2) ---
    const mapAddr = sink.length;
    const mapBytes: number[] = [];
    const pushPage = (page: number[]) => {
      const size = page.length + 2;
      const bytes = [(size >>> 8) & 0xff, size & 0xff, ...page];
      const crc = crc16(Uint8Array.from(bytes), 0, bytes.length, 0xc0c1);
      mapBytes.push(...bytes, (crc >>> 8) & 0xff, crc & 0xff);
    };
    let idx = 0;
    while (idx < sortedHandles.length) {
      const page: number[] = [];
      let lastH = 0;
      let lastL = 0;
      while (idx < sortedHandles.length) {
        const h = sortedHandles[idx];
        const loc = locations.get(h)!;
        const enc = [...modularChar(h - lastH), ...modularChar(loc - lastL)];
        if (page.length + enc.length + 2 > 2030) break;
        page.push(...enc);
        lastH = h;
        lastL = loc;
        idx++;
      }
      pushPage(page);
    }
    pushPage([]);
    sink.push(Uint8Array.from(mapBytes));
    const mapSize = mapBytes.length;

    // --- Second header ---
    const tmplSize = 4;
    const secondAddr = sink.length;
    const secondPlaceholderLen = 0; // computed below
    void secondPlaceholderLen;
    const sections: Array<[number, number, number]> = [
      [0, hdrAddr, hdr.length],
      [1, clsAddr, cls.length],
      [2, mapAddr, mapSize],
      [3, 0, 0],
      [4, 0, tmplSize], // address patched once the second header length is known
      [5, auxAddr, aux.length],
    ];
    const buildSecond = (templateAddr: number): Uint8Array => {
      sections[4][1] = templateAddr;
      const w = new BitWriter(256);
      w.BL(secondAddr);
      for (const c of 'AC1015') w.RC(c.charCodeAt(0));
      for (let i = 0; i < 5; i++) w.RC(0);
      w.RC(0x0f); // maintenance release
      w.RC(1);
      w.BS((0 << 8) | ACAD_DWG_VERSION_AC1015);
      w.RS(CODEPAGE_ANSI_1252);
      w.BS(sections.length);
      for (const [nr, addr, size] of sections) {
        w.RC(nr);
        w.BL(addr);
        w.BL(size);
      }
      const hdlRecs: Array<[number, number]> = [
        [0, handseed],
        [1, this.H_BLOCK_CONTROL],
        [2, this.H_LAYER_CONTROL],
        [3, this.H_STYLE_CONTROL],
        [4, this.H_LTYPE_CONTROL],
        [5, this.H_VIEW_CONTROL],
        [6, this.H_UCS_CONTROL],
        [7, this.H_VPORT_CONTROL],
        [8, this.H_APPID_CONTROL],
        [9, this.H_DIMSTYLE_CONTROL],
        [10, this.H_VX_CONTROL],
        [11, this.H_NOD],
        [12, this.H_MLSTYLE_DICT],
        [13, this.H_GROUP_DICT],
      ];
      w.BS(hdlRecs.length);
      for (const [nr, h] of hdlRecs) {
        const hb: number[] = [];
        let tmp = h;
        while (tmp > 0) {
          hb.unshift(tmp & 0xff);
          tmp = Math.floor(tmp / 256);
        }
        if (hb.length === 0) hb.push(0);
        w.RC(hb.length);
        w.RC(nr);
        for (const x of hb) w.RC(x);
      }
      const data = w.bytes();
      const size = 4 + data.length + 2 + 8;
      const out = new Uint8Array(16 + size + 16);
      out.set(SENT_2NDHDR_START, 0);
      out.set(u32le(size), 16);
      out.set(data, 20);
      const crc = crc16(out, 16, 20 + data.length, 0xc0c1);
      out[20 + data.length] = crc & 0xff;
      out[21 + data.length] = (crc >>> 8) & 0xff;
      // 8 trailing bytes (unused) are left zero
      out.set(SENT_2NDHDR_END, 16 + size);
      return out;
    };
    let second = buildSecond(0);
    second = buildSecond(secondAddr + second.length);
    sink.push(second);

    // --- Template (section 4): empty description + MEASUREMENT ---
    const tmplAddr = sink.length;
    sink.push([...u16le(0), ...u16le(this.isMetric ? 1 : 0)]);

    const file = sink.concat();

    // --- Patch the file header ---
    const fh: number[] = [];
    for (const c of 'AC1015') fh.push(c.charCodeAt(0));
    fh.push(0, 0, 0, 0, 0, 0x0f, 0x01); // 5 zeros, maintenance release, 1
    fh.push(...u32le(thumbAddr)); // image seeker
    fh.push(ACAD_DWG_VERSION_AC1015, 0x00); // saved-by dwg / maintenance version
    fh.push(...u16le(CODEPAGE_ANSI_1252));
    fh.push(...u32le(NUM_SECTIONS));
    const fileSections: Array<[number, number, number]> = [
      [0, hdrAddr, hdr.length],
      [1, clsAddr, cls.length],
      [2, mapAddr, mapSize],
      [3, 0, 0],
      [4, tmplAddr, tmplSize],
      [5, auxAddr, aux.length],
    ];
    for (const [nr, addr, size] of fileSections) fh.push(nr, ...u32le(addr), ...u32le(size));
    const fhBytes = Uint8Array.from(fh);
    // CRC seeded with 0, then XOR-ed with the magic constant for 6 section records
    const crc = crc16(fhBytes, 0, fhBytes.length, 0) ^ 0x8461;
    file.set(fhBytes, 0);
    file[fhBytes.length] = crc & 0xff;
    file[fhBytes.length + 1] = (crc >>> 8) & 0xff;
    file.set(SENT_FILE_HEADER_END, fhBytes.length + 2);
    return file;
  }
}

function isConvexQuad(q: readonly Point2D[]): boolean {
  if (q.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(cross) < 1e-12) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

