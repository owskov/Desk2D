import { pdfCircleSteps } from './pdfSampling';
import { checkVectorImportSize, VECTOR_COUNT_ERROR, VECTOR_IMPORT_ENTITIES, VECTOR_TOKENS_PER_ENTITY } from './vectorImportLimits';
import { fillCounts, sampledCircle, solid, type FillCounts } from './solidImport';
import { CJK_PDF_FACE_EM, CJK_TEXT_RE, HELVETICA_CAP_EM, SYMBOL_CAP_EM } from '@core/textMetrics';
import {
  bboxCenter,
  bboxSize,
  booleanLoops2D,
  isBBoxValid,
  Matrix2D,
  matApply,
  matIdentity,
  matInvert,
  matMultiply,
  Point2D,
  pointInsideOrOnPolygon,
  pointInPolygon,
  polygonSignedArea,
  PolylineVertex,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  createBlankDocument,
  createId,
  documentBBox,
  hexToRgb,
  Layer,
  LinetypeName,
  PAPER_SIZES_MM,
} from '@core/index';
import { decomposeAccentedGreek, decomposeLatinDiacritic, helveticaAdvanceEm, PDF_SYMBOL_MAP, standardPdfFontMetrics } from './pdfUnicodeAndImages';
import { joinPdfTextRuns, type PdfDividerSegment, type PdfTextRun } from './pdfTextJoin';
import { scaleEntityForUnits } from '@core/pasteUnits';

/**
 * Pure TypeScript PDFIMPORT — ZERO external dependencies!
 * Reads vector geometry, OCG layers, and text from PDF content streams into editable CAD entities.
 * Geometry is imported at paper size in millimetres; multiple pages are laid out left to right.
 * Curves are preserved as native CAD circles, arcs, bulged polylines, exact degree-3 NURBS splines,
 * or adaptively subdivided contours (default <= 0.05 mm chord error) for laser-cutting fidelity.
 * Raster images, shadings and clipping paths are not imported; encrypted files are rejected.
 */

export const PT_TO_MM = 25.4 / 72;
export const DEFAULT_CURVE_TOLERANCE_MM = 0.05;
const MAX_BEZIER_SUBDIV_DEPTH = 7;
const MAX_PATH_VERTICES = 10_000;
const MAX_FORM_DEPTH = 8;
const MAX_TOTAL_DECODED_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_CONTENT_OPS = 2_000_000;
const MAX_FONT_MAP_ENTRIES = 262_144;
const MAX_FONT_MAP_CHARS = 1_000_000;
const MAX_CMAP_DEST_BYTES = 512;
const MAX_TOTAL_DECODED_TEXT_CHARS = 2_000_000;
const MAX_PDF_FONTS = 512;
const MAX_PDF_OCGS = 512;
/** A TJ adjustment wider than this (thousandths of an em) is a gap between fields, not a word space. */
const TJ_FIELD_GAP = 1000;
const GEOMETRY_LAYER = 'PDF_Geometry';
const TEXT_LAYER = 'PDF_Text';

export interface PdfImportOptions {
  /** Cutting and underlay consumers need the original vector contours. */
  outlinesOnly?: boolean;
  /** Editable Illustrator artwork retains hidden layers for later selection. */
  retainHiddenLayers?: boolean;
  /** Max chordal error in mm when adaptively flattening non-circular curves inside mixed paths (default 0.05 mm). */
  curveToleranceMm?: number;
  /** Detect circular Bezier curves and emit native CAD Circle / Arc / bulged Polyline entities (default true). */
  recognizeArcsAndCircles?: boolean;
  /** Fallback layer name for geometry outside PDF OCG layers (default 'PDF_Geometry'). */
  defaultGeometryLayer?: string;
  /** Fallback layer name for text outside PDF OCG layers (default 'PDF_Text'). */
  defaultTextLayer?: string;
  /** Strip this extension when naming the created CAD document (default '.pdf'). */
  stripExtensionRe?: RegExp;
  /**
   * Pages to import, numbered from 1, laid out left to right from x = 0 (default: every page). pdf-import-side-01.
   */
  pages?: number[];
  /**
   * Drawing scale 1:N: N times paper size (default 1). Applied last, to the finished objects, so text joining and
   * curve recognition work on paper millimetres exactly as without a scale. Dash patterns scale with the objects.
   */
  scaleFactor?: number;
  /** Units of the created drawing (default 'mm'); the geometry is converted so that real sizes stay true. */
  targetUnits?: CadUnit;
}

export interface PdfImportResult {
  fills: FillCounts;
  doc: CadDocument;
  pageCount: number;
  vectorCount: number;
  textCount: number;
  /** Text pieces (often single letters) joined into words and lines: `pieces` became `texts`. */
  joinedTexts: { pieces: number; texts: number };
  layers: string[];
  rawTexts: string[];
  /** The pages that were imported, numbered from 1. */
  pagesImported: number[];
  /** The drawing scale 1:N that was applied. */
  scaleFactor: number;
}

export type PathSegment =
  | { kind: 'line'; p0: Point2D; p1: Point2D }
  | { kind: 'cubic'; p0: Point2D; p1: Point2D; p2: Point2D; p3: Point2D };

export interface VectorSubPath {
  segments: PathSegment[];
  closed: boolean;
}

export interface DiscoveredLayerInfo {
  name: string;
  visible: boolean;
  color?: string;
}

// ---------- PDF OBJECT MODEL ----------

class PdfName {
  constructor(public name: string) {}
}

class PdfRef {
  constructor(public num: number) {}
}

/** Literal or hex string — `value` holds one char per raw byte */
class PdfString {
  constructor(public value: string) {}
}

/** Bare keyword: content stream operator, or structural keyword such as `endobj` */
class PdfKeyword {
  constructor(public op: string) {}
}

type PdfDict = Map<string, PdfValue>;
type PdfValue = number | boolean | null | PdfName | PdfRef | PdfString | PdfKeyword | PdfValue[] | PdfDict;

interface PdfObject {
  value: PdfValue;
  stream?: Uint8Array;
}

const WHITESPACE = new Set(['\0', '\t', '\n', '\f', '\r', ' ']);
const DELIMITERS = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

class PdfLexer {
  constructor(
    public src: string,
    public pos = 0,
  ) {}

  skipSpace(): void {
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (WHITESPACE.has(ch)) {
        this.pos++;
      } else if (ch === '%') {
        while (this.pos < this.src.length && this.src[this.pos] !== '\n' && this.src[this.pos] !== '\r') this.pos++;
      } else {
        break;
      }
    }
  }

  private readRegular(): string {
    const start = this.pos;
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (WHITESPACE.has(ch) || DELIMITERS.has(ch)) break;
      this.pos++;
    }
    return this.src.slice(start, this.pos);
  }

  private readLiteralString(): PdfString {
    let out = '';
    let depth = 1;
    this.pos++; // '('
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos++];
      if (ch === '\\') {
        const next = this.src[this.pos++] ?? '';
        if (next >= '0' && next <= '7') {
          let oct = next;
          while (oct.length < 3 && this.src[this.pos] >= '0' && this.src[this.pos] <= '7') oct += this.src[this.pos++];
          out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        } else if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === 'b') out += '\b';
        else if (next === 'f') out += '\f';
        else if (next === '\r') {
          if (this.src[this.pos] === '\n') this.pos++; // line continuation
        } else if (next !== '\n') out += next;
      } else if (ch === '(') {
        depth++;
        out += ch;
      } else if (ch === ')') {
        if (--depth === 0) break;
        out += ch;
      } else {
        out += ch;
      }
    }
    return new PdfString(out);
  }

  private readHexString(): PdfString {
    const end = this.src.indexOf('>', this.pos + 1);
    const stop = end < 0 ? this.src.length : end;
    let hex = this.src.slice(this.pos + 1, stop).replace(/[^0-9a-fA-F]/g, '');
    if (hex.length % 2 === 1) hex += '0';
    let out = '';
    for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    this.pos = stop + 1;
    return new PdfString(out);
  }

  /** Returns the next value or keyword, or `undefined` at end of input */
  next(depth = 0): PdfValue | undefined {
    this.skipSpace();
    if (this.pos >= this.src.length) return undefined;
    const ch = this.src[this.pos];

    if (ch === '/') {
      this.pos++;
      const raw = this.readRegular();
      return new PdfName(raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
    }
    if (ch === '(') return this.readLiteralString();
    if (ch === '<') {
      if (this.src[this.pos + 1] !== '<') return this.readHexString();
      this.pos += 2;
      const dict: PdfDict = new Map();
      while (depth < 64) {
        this.skipSpace();
        if (this.pos >= this.src.length) break;
        if (this.src.startsWith('>>', this.pos)) {
          this.pos += 2;
          break;
        }
        const key = this.next(depth + 1);
        if (!(key instanceof PdfName)) continue;
        const val = this.next(depth + 1);
        if (val !== undefined) dict.set(key.name, val);
      }
      return dict;
    }
    if (ch === '[') {
      this.pos++;
      const arr: PdfValue[] = [];
      while (depth < 64) {
        this.skipSpace();
        if (this.pos >= this.src.length) break;
        if (this.src[this.pos] === ']') {
          this.pos++;
          break;
        }
        const v = this.next(depth + 1);
        if (v === undefined) break;
        arr.push(v);
      }
      return arr;
    }
    if (DELIMITERS.has(ch)) {
      this.pos++; // stray delimiter
      return new PdfKeyword(ch);
    }

    const word = this.readRegular();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const num = Number(word);
      // Lookahead for indirect reference "N G R"
      if (/^\d+$/.test(word)) {
        const ref = /[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R(?![^\0\t\n\f\r ()<>[\]{}/%])/y;
        ref.lastIndex = this.pos;
        if (ref.test(this.src)) {
          this.pos = ref.lastIndex;
          return new PdfRef(num);
        }
      }
      return num;
    }
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return new PdfKeyword(word);
  }
}

// ---------- STREAM FILTERS ----------

// PDF offsets and PostScript literals require exactly one code unit per byte.
// Browser "latin1" decoders can map 0x80..0x9f to Windows-1252 characters.
// Fall back for those chunks only, without spreading the whole input at once.
const latin1 = new TextDecoder('latin1');
export function bytesToLatin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    const chunk = bytes.subarray(i, i + 0x8000);
    const text = latin1.decode(chunk);
    parts.push(/[^\x00-\xff]/.test(text) ? String.fromCharCode(...chunk) : text);
  }
  return parts.join('');
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((acc, c) => acc + c.length, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

const MAX_PDF_STREAM_BYTES = 16 * 1024 * 1024;
const MAX_UNDERLAY_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_UNDERLAY_PAGES = 200;
const MAX_UNDERLAY_TOTAL_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_UNDERLAY_TOTAL_ENTITIES = 100_000;

async function inflateWithStreamApi(data: Uint8Array, maxBytes = MAX_PDF_STREAM_BYTES): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  // Errors surface through the reader below
  writer.write(new Uint8Array(data)).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value as Uint8Array;
    total += chunk.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`PDF stream exceeds safety limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
    }
    chunks.push(chunk);
  }
  return concatBytes(chunks);
}

async function inflate(data: Uint8Array, maxBytes = MAX_PDF_STREAM_BYTES): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      return await inflateWithStreamApi(data, maxBytes);
    } catch (err) {
      if (err instanceof Error && err.message.includes('safety limit')) throw err;
      // Browsers reject trailing junk; Node's zlib is lenient, so try it before giving up
      if (typeof (globalThis as { process?: unknown }).process === 'undefined') throw err;
    }
  }
  const moduleName = 'node:zlib';
  const zlib = await import(/* @vite-ignore */ moduleName);
  const out = new Uint8Array(zlib.inflateSync(data, { maxOutputLength: maxBytes }));
  if (out.length > maxBytes) {
    throw new Error(`PDF stream exceeds safety limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
  }
  return out;
}

function decodeAsciiHex(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.min(Math.ceil(data.length / 2), MAX_TOTAL_DECODED_STREAM_BYTES));
  let written = 0;
  let high = -1;
  for (const byte of data) {
    if (byte === 0x3e) break;
    const lower = byte | 0x20;
    const digit = byte >= 0x30 && byte <= 0x39 ? byte - 0x30
      : lower >= 0x61 && lower <= 0x66 ? lower - 0x61 + 10 : -1;
    if (digit < 0) continue;
    if (written === out.length) throw new Error('PDF decoded stream exceeds safety limit. Split the drawing.');
    if (high < 0) high = digit;
    else {
      out[written++] = (high << 4) | digit;
      high = -1;
    }
  }
  if (high >= 0) out[written++] = high << 4;
  return out.slice(0, written);
}

function decodeAscii85(data: Uint8Array): Uint8Array {
  // A single "z" can expand to four bytes. Bound the allocation before decoding.
  const out = new Uint8Array(Math.min(data.length * 4, MAX_TOTAL_DECODED_STREAM_BYTES));
  let written = 0;
  const reserve = (count: number) => {
    if (written + count > out.length) throw new Error('PDF decoded stream exceeds safety limit. Split the drawing.');
  };
  let group: number[] = [];
  const flush = (count: number) => {
    reserve(count);
    let v = 0;
    for (let i = 0; i < 5; i++) v = v * 85 + (group[i] ?? 84);
    for (let i = 0; i < count; i++) out[written++] = v >>> (24 - 8 * i);
    group = [];
  };
  let start = 0;
  if (data[0] === 0x3c && data[1] === 0x7e) start = 2; // "<~"
  for (let i = start; i < data.length; i++) {
    const c = data[i];
    if (c === 0x7e) break; // "~>"
    if (c === 0x7a && group.length === 0) {
      reserve(4);
      written += 4;
    } else if (c >= 33 && c <= 117) {
      group.push(c - 33);
      if (group.length === 5) flush(4);
    }
  }
  if (group.length > 1) flush(group.length - 1);
  return out.slice(0, written);
}

function undoPngPredictor(data: Uint8Array, columns: number, bytesPerPixel: number): Uint8Array {
  const rows = Math.floor(data.length / (columns + 1));
  const out = new Uint8Array(rows * columns);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (columns + 1)];
    for (let c = 0; c < columns; c++) {
      const raw = data[r * (columns + 1) + 1 + c];
      const left = c >= bytesPerPixel ? out[r * columns + c - bytesPerPixel] : 0;
      const up = r > 0 ? out[(r - 1) * columns + c] : 0;
      const upLeft = r > 0 && c >= bytesPerPixel ? out[(r - 1) * columns + c - bytesPerPixel] : 0;
      let pred = 0;
      if (type === 1) pred = left;
      else if (type === 2) pred = up;
      else if (type === 3) pred = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[r * columns + c] = (raw + pred) & 255;
    }
  }
  return out;
}

// ---------- DOCUMENT STRUCTURE ----------

class PdfFile {
  private objects = new Map<number, PdfObject>();
  private decoded = new Map<PdfObject, Uint8Array | null>();
  encrypted = false;
  remainingStreamBytes = MAX_TOTAL_DECODED_STREAM_BYTES;
  remainingOps = MAX_TOTAL_CONTENT_OPS;
  remainingEntities = VECTOR_IMPORT_ENTITIES;
  remainingFontMapEntries = MAX_FONT_MAP_ENTRIES;
  remainingFontMapChars = MAX_FONT_MAP_CHARS;
  remainingTextChars = MAX_TOTAL_DECODED_TEXT_CHARS;
  loadedFontCount = 0;
  parsedWidthsCache = new WeakMap<object, Map<number, number>>();
  parsedCmapCache = new WeakMap<PdfObject, Map<number, string>>();

  chargeFontEntries(count = 1, chars = 0): void {
    this.remainingFontMapEntries -= count;
    if (this.remainingFontMapEntries < 0) {
      throw new Error(`PDF font tables exceed aggregate entry budget (${MAX_FONT_MAP_ENTRIES}).`);
    }
    if (chars > 0) {
      this.remainingFontMapChars -= chars;
      if (this.remainingFontMapChars < 0) {
        throw new Error(`PDF font ToUnicode tables exceed aggregate character budget (${MAX_FONT_MAP_CHARS}).`);
      }
    }
  }

  chargeTextChars(count: number): void {
    if (count <= 0) return;
    this.remainingTextChars -= count;
    if (this.remainingTextChars < 0) {
      throw new Error(`PDF expanded text exceeds aggregate character budget (${MAX_TOTAL_DECODED_TEXT_CHARS}).`);
    }
  }

  private constructor(readonly underlay: boolean) {
    if (underlay) this.remainingEntities = MAX_UNDERLAY_TOTAL_ENTITIES;
  }

  static async load(bytes: Uint8Array, underlay = false): Promise<PdfFile> {
    const file = new PdfFile(underlay);
    const src = bytesToLatin1(bytes);
    const header = /(?<!\d)(\d+)[\0\t\n\f\r ]+(\d+)[\0\t\n\f\r ]+obj(?![A-Za-z])/g;
    let match: RegExpExecArray | null;

    while ((match = header.exec(src))) {
      const lexer = new PdfLexer(src, header.lastIndex);
      const value = lexer.next();
      if (value === undefined) continue;
      const obj: PdfObject = { value };
      lexer.skipSpace();
      if (value instanceof Map && src.startsWith('stream', lexer.pos)) {
        let start = lexer.pos + 6;
        if (src[start] === '\r') start++;
        if (src[start] === '\n') start++;
        let end = -1;
        const len = value.get('Length');
        if (typeof len === 'number' && /^[\0\t\n\f\r ]*endstream/.test(src.slice(start + len, start + len + 32))) {
          end = start + len;
        }
        if (end < 0) {
          // Indirect or wrong /Length: search for the terminator and trim the trailing EOL
          end = src.indexOf('endstream', start);
          if (end < 0) end = src.length;
          if (src[end - 1] === '\n') end--;
          if (src[end - 1] === '\r') end--;
        }
        obj.stream = bytes.subarray(start, end);
        header.lastIndex = end;
      } else {
        header.lastIndex = lexer.pos;
      }
      file.objects.set(Number(match[1]), obj); // later (incremental) definitions win
    }

    file.encrypted = /trailer[\s\S]{0,2048}?\/Encrypt[\0\t\n\f\r ]/.test(src);
    for (const obj of file.objects.values()) {
      if (obj.value instanceof Map && file.nameOf(obj.value.get('Type')) === 'XRef' && obj.value.has('Encrypt')) {
        file.encrypted = true;
      }
    }
    if (!file.encrypted) await file.expandObjectStreams();
    return file;
  }

  /** PDF 1.5+ compressed object streams */
  private async expandObjectStreams(): Promise<void> {
    for (const obj of [...this.objects.values()]) {
      if (!(obj.value instanceof Map) || this.nameOf(obj.value.get('Type')) !== 'ObjStm') continue;
      const data = await this.streamData(obj);
      if (!data) continue;
      const text = bytesToLatin1(data);
      const count = this.numberOf(obj.value.get('N')) ?? 0;
      const first = this.numberOf(obj.value.get('First')) ?? 0;
      const index = new PdfLexer(text);
      for (let i = 0; i < count; i++) {
        const num = index.next();
        const offset = index.next();
        if (typeof num !== 'number' || typeof offset !== 'number') break;
        const value = new PdfLexer(text, first + offset).next();
        if (value !== undefined && !this.objects.has(num)) this.objects.set(num, { value });
      }
    }
  }

  object(ref: PdfValue | undefined): PdfObject | undefined {
    return ref instanceof PdfRef ? this.objects.get(ref.num) : undefined;
  }

  resolve(value: PdfValue | undefined): PdfValue | undefined {
    let v = value;
    for (let i = 0; i < 16 && v instanceof PdfRef; i++) v = this.objects.get(v.num)?.value;
    return v;
  }

  dictOf(value: PdfValue | undefined): PdfDict | undefined {
    const v = this.resolve(value);
    return v instanceof Map ? v : undefined;
  }

  arrayOf(value: PdfValue | undefined): PdfValue[] | undefined {
    const v = this.resolve(value);
    return Array.isArray(v) ? v : undefined;
  }

  nameOf(value: PdfValue | undefined): string | undefined {
    const v = this.resolve(value);
    return v instanceof PdfName ? v.name : undefined;
  }

  numberOf(value: PdfValue | undefined): number | undefined {
    const v = this.resolve(value);
    return typeof v === 'number' ? v : undefined;
  }

  /** Decoded stream bytes, or null for unsupported filters / corrupt data */
  async streamData(obj: PdfObject | undefined): Promise<Uint8Array | null> {
    if (!obj?.stream || !(obj.value instanceof Map)) return null;
    const cached = this.decoded.get(obj);
    if (cached !== undefined) {
      if (cached) {
        // Charge shared budget on EVERY stream consumption (including cache hits!) to block repeated-reference amplification!
        this.remainingStreamBytes -= cached.byteLength;
        if (this.remainingStreamBytes < 0) {
          throw new Error(
            `PDF decoded stream content exceeds total safety budget (${Math.round(MAX_TOTAL_DECODED_STREAM_BYTES / (1024 * 1024))} MiB).`,
          );
        }
      }
      return cached;
    }

    const dict = obj.value;
    const filterVal = this.resolve(dict.get('Filter'));
    const filters = Array.isArray(filterVal) ? filterVal : filterVal ? [filterVal] : [];
    const parmsVal = this.resolve(dict.get('DecodeParms'));
    const parms = Array.isArray(parmsVal) ? parmsVal : [parmsVal];

    let data: Uint8Array | null = obj.stream;
    try {
      for (let i = 0; i < filters.length && data; i++) {
        const filter = this.nameOf(filters[i]);
        if (filter === 'FlateDecode' || filter === 'Fl') {
          data = await inflate(data);
          const p = this.dictOf(parms[i]);
          if (p && (this.numberOf(p.get('Predictor')) ?? 1) >= 10) {
            const colors = this.numberOf(p.get('Colors')) ?? 1;
            const bits = this.numberOf(p.get('BitsPerComponent')) ?? 8;
            const cols = this.numberOf(p.get('Columns')) ?? 1;
            data = undoPngPredictor(data, Math.ceil((cols * colors * bits) / 8), Math.max(1, (colors * bits) >> 3));
          }
        } else if (filter === 'ASCII85Decode' || filter === 'A85') {
          data = decodeAscii85(data);
        } else if (filter === 'ASCIIHexDecode' || filter === 'AHx') {
          data = decodeAsciiHex(data);
        } else {
          data = null;
        }
      }
    } catch (error) {
      // A safety refusal must not turn a drawing with several streams into a partial import.
      if (error instanceof Error && error.message.includes('safety limit')) throw error;
      data = null;
    }
    if (data) {
      this.remainingStreamBytes -= data.byteLength;
      if (this.remainingStreamBytes < 0) {
        throw new Error(
          `PDF decoded stream content exceeds total safety budget (${Math.round(MAX_TOTAL_DECODED_STREAM_BYTES / (1024 * 1024))} MiB).`,
        );
      }
    }
    this.decoded.set(obj, data);
    return data;
  }

  /** Latest PDF /Catalog dictionary, if present */
  catalog(): PdfDict | undefined {
    let cat: PdfDict | undefined;
    for (const obj of this.objects.values()) {
      if (obj.value instanceof Map && this.nameOf(obj.value.get('Type')) === 'Catalog') {
        cat = obj.value;
      }
    }
    return cat;
  }

  /** Optional Content Group (layer) visibility & name catalog from /OCProperties */
  ocgCatalog(): {
    byDict: Map<PdfDict, DiscoveredLayerInfo>;
    ordered: DiscoveredLayerInfo[];
    isHidden: (value: PdfValue | undefined) => boolean;
  } {
    const byDict = new Map<PdfDict, DiscoveredLayerInfo>();
    const ordered: DiscoveredLayerInfo[] = [];
    const cat = this.catalog();
    const ocProps = this.dictOf(cat?.get('OCProperties'));
    if (!ocProps) return { byDict, ordered, isHidden: () => false };

    const defaultCfg = this.dictOf(ocProps.get('D'));
    const baseOn = this.nameOf(defaultCfg?.get('BaseState')) !== 'OFF';
    const overrides = new Map<PdfDict, boolean>();
    for (const key of ['ON', 'OFF']) {
      for (const item of this.arrayOf(defaultCfg?.get(key)) ?? []) {
        const d = this.dictOf(item);
        if (d) overrides.set(d, key === 'ON');
      }
    }
    const visible = (d: PdfDict) => overrides.get(d) ?? baseOn;
    // PDF 1.6, 4.10.1: /VE takes precedence over the approximate /OCGs + /P policy.
    // Charge indirect expression trees to the file budget and bound cycles independently.
    const expressions = new WeakMap<PdfValue[], boolean>();
    const evaluate = (args: PdfValue[], depth = 0): boolean => {
      const known = expressions.get(args);
      if (known !== undefined) return known;
      const op = this.nameOf(args[0]);
      if (depth >= 64 || args.length < 2 || (op === 'Not' ? args.length !== 2 : op !== 'And' && op !== 'Or')) {
        throw new Error('Invalid or excessively nested PDF layer visibility expression.');
      }
      let result = op === 'And';
      for (let i = 1; i < args.length; i++) {
        if (--this.remainingOps < 0) throw new Error('PDF layer visibility expression exceeds the operator budget.');
        const item = this.resolve(args[i]);
        if (!Array.isArray(item) && (!(item instanceof Map) || this.nameOf(item.get('Type')) !== 'OCG')) {
          throw new Error('Invalid group in PDF layer visibility expression.');
        }
        const on = Array.isArray(item) ? evaluate(item, depth + 1) : visible(item);
        result = op === 'Not' ? !on : op === 'And' ? result && on : result || on;
      }
      expressions.set(args, result);
      return result;
    };
    // An OCMD controls painting, not layer ownership. Evaluate its policy once
    // against the same group identities and default configuration as direct OCGs.
    const membership = new WeakMap<PdfDict, boolean>();
    const membershipVisible = (dict: PdfDict) => {
      const cached = membership.get(dict);
      if (cached !== undefined) return cached;
      const expression = this.resolve(dict.get('VE'));
      if (expression != null) {
        if (!Array.isArray(expression)) throw new Error('Invalid PDF layer visibility expression.');
        const show = evaluate(expression);
        membership.set(dict, show);
        return show;
      }
      const members = this.resolve(dict.get('OCGs'));
      let anyOn = false;
      let anyOff = false;
      for (const entry of Array.isArray(members) ? members : [members]) {
        const group = this.dictOf(entry);
        if (!group || (!byDict.has(group) && this.nameOf(group.get('Type')) !== 'OCG')) continue;
        if (visible(group)) anyOn = true;
        else anyOff = true;
        if (anyOn && anyOff) break;
      }
      // Empty or deleted groups impose no restriction. /P defaults to /AnyOn.
      let show = true;
      if (anyOn || anyOff) {
        switch (this.nameOf(dict.get('P'))) {
          case 'AllOn': show = !anyOff; break;
          case 'AnyOff': show = anyOff; break;
          case 'AllOff': show = !anyOn; break;
          default: show = anyOn;
        }
      }
      membership.set(dict, show);
      return show;
    };
    const isHidden = (value: PdfValue | undefined) => {
      const d = this.dictOf(value);
      if (!d) return false;
      const type = this.nameOf(d.get('Type'));
      if (type === 'OCMD') return !membershipVisible(d);
      return (byDict.has(d) || type === 'OCG') && !visible(d);
    };

    const ocgs = this.arrayOf(ocProps.get('OCGs'));
    if (ocgs) {
      const limit = Math.min(ocgs.length, MAX_PDF_OCGS);
      for (let i = 0; i < limit; i++) {
        const d = this.dictOf(ocgs[i]);
        if (!d || byDict.has(d)) continue;
        const rawName = this.resolve(d.get('Name'));
        const decoded =
          rawName instanceof PdfString
            ? decodePdfTextString(rawName.value)
            : rawName instanceof PdfName
              ? rawName.name
              : '';
        const name = sanitizeCadLayerName(decoded);
        if (!name) continue;
        const info: DiscoveredLayerInfo = { name, visible: visible(d) };
        byDict.set(d, info);
        ordered.push(info);
      }
    }
    return { byDict, ordered, isHidden };
  }

  /** Only a direct group supplies a layer. Membership inherits the enclosing layer. */
  resolveOcg(
    value: PdfValue | undefined,
    catalogMap: Map<PdfDict, DiscoveredLayerInfo>,
  ): DiscoveredLayerInfo | null {
    const dict = this.dictOf(value);
    if (!dict) return null;
    const known = catalogMap.get(dict);
    if (known) return known;

    if (this.nameOf(dict.get('Type')) === 'OCMD') return null;

    const rawName = this.resolve(dict.get('Name'));
    if (rawName instanceof PdfString || rawName instanceof PdfName) {
      const decoded = rawName instanceof PdfString ? decodePdfTextString(rawName.value) : rawName.name;
      const name = sanitizeCadLayerName(decoded);
      if (!name) return null;
      if (catalogMap.size >= MAX_PDF_OCGS) return null;
      const info: DiscoveredLayerInfo = { name, visible: true };
      catalogMap.set(dict, info);
      return info;
    }
    return null;
  }

  /** Page dictionaries in reading order, with inheritable attributes applied */
  pages(): PdfDict[] {
    const out: PdfDict[] = [];
    const seen = new Set<PdfDict>();
    const inheritable = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

    const walk = (node: PdfDict, inherited: Map<string, PdfValue>) => {
      if (seen.has(node)) return;
      seen.add(node);
      const attrs = new Map(inherited);
      for (const key of inheritable) {
        const v = node.get(key);
        if (v !== undefined) attrs.set(key, v);
      }
      const kids = this.arrayOf(node.get('Kids'));
      if (kids) {
        for (const kid of kids) {
          const child = this.dictOf(kid);
          if (child) walk(child, attrs);
        }
      } else {
        out.push(new Map([...attrs, ...node]));
      }
    };

    // Prefer the page tree referenced by the (latest) catalog
    const root = this.dictOf(this.catalog()?.get('Pages'));
    if (root) walk(root, new Map());
    if (out.length === 0) {
      for (const obj of this.objects.values()) {
        if (obj.value instanceof Map && this.nameOf(obj.value.get('Type')) === 'Page') out.push(obj.value);
      }
    }
    return out;
  }
}

// ---------- FONTS ----------

interface PdfFont {
  /** Bytes per character code */
  codeBytes: number;
  decode: (code: number) => string;
  /** Glyph advance in 1/1000 text space units */
  width: (code: number) => number;
  bold: boolean;
  italic: boolean;
  family: 'sans' | 'mono' | 'serif';
  /** Capital height in em: an imported text's height is the height of its capitals. */
  capEm: number;
  /** The standard Helvetica or Helvetica-Bold without /Widths or ToUnicode, as Desk2D's PDF writer refers to it. */
  standardHelvetica?: boolean;
  /** BaseFont without a subset prefix. */
  name?: string;
  /** The glyph widths come from the PDF (so where a piece ends is known), and the font writes horizontally. */
  widthsKnown?: boolean;
}

const DEFAULT_FONT: PdfFont = {
  codeBytes: 1,
  decode: (c) => String.fromCharCode(c),
  width: () => 500,
  bold: false,
  italic: false,
  family: 'sans',
  capEm: HELVETICA_CAP_EM,
};

/** Capital height of a PDF font in em: its FontDescriptor's /CapHeight, else that of the standard font it names. */
function fontCapEm(file: PdfFile, dict: PdfDict, symbolFont: boolean, family: PdfFont['family']): number {
  if (symbolFont) return SYMBOL_CAP_EM;
  const descendant = file.dictOf(file.arrayOf(dict.get('DescendantFonts'))?.[0]);
  const descriptor = file.dictOf(dict.get('FontDescriptor')) ?? file.dictOf(descendant?.get('FontDescriptor'));
  const cap = (file.numberOf(descriptor?.get('CapHeight')) ?? 0) / 1000;
  if (cap >= 0.5 && cap <= 0.85) return cap;
  return family === 'mono' ? 0.562 : family === 'serif' ? 0.662 : HELVETICA_CAP_EM;
}

/** WinAnsi codes 0x80..0x9F that differ from Latin-1 */
const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰',
  0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•',
  0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

function utf16Hex(raw: string): string {
  let out = '';
  for (let i = 0; i + 1 < raw.length; i += 2) out += String.fromCharCode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1));
  return out || raw;
}

function stringCode(raw: string): number {
  let code = 0;
  for (let i = 0; i < raw.length; i++) code = code * 256 + raw.charCodeAt(i);
  return code;
}

function parseToUnicode(cmap: string, file: PdfFile): Map<number, string> {
  const map = new Map<number, string>();
  const lexer = new PdfLexer(cmap);
  let operands: PdfValue[] = [];
  let token: PdfValue | undefined;
  while ((token = lexer.next()) !== undefined) {
    if (!(token instanceof PdfKeyword)) {
      operands.push(token);
      continue;
    }
    if (token.op === 'endbfchar') {
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const src = operands[i];
        const dst = operands[i + 1];
        if (src instanceof PdfString && dst instanceof PdfString) {
          if (src.value.length === 0 || src.value.length > 4) continue;
          if (dst.value.length > MAX_CMAP_DEST_BYTES) {
            throw new Error(`PDF ToUnicode CMap destination exceeds ISO 32000-1 limit (${MAX_CMAP_DEST_BYTES} bytes).`);
          }
          const code = stringCode(src.value);
          if (!Number.isSafeInteger(code) || code < 0 || code > 0x10ffff) continue;
          const mapped = utf16Hex(dst.value);
          file.chargeFontEntries(1, mapped.length);
          map.set(code, mapped);
        }
      }
    } else if (token.op === 'endbfrange') {
      for (let i = 0; i + 2 < operands.length; i += 3) {
        const lo = operands[i];
        const hi = operands[i + 1];
        const dst = operands[i + 2];
        if (!(lo instanceof PdfString && hi instanceof PdfString)) continue;
        if (lo.value.length === 0 || lo.value.length > 4 || hi.value.length === 0 || hi.value.length > 4) continue;
        const first = stringCode(lo.value);
        const hiCode = stringCode(hi.value);
        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(hiCode) || first < 0 || hiCode < first || hiCode > 0x10ffff) continue;
        const effectiveLast = Array.isArray(dst) ? Math.min(hiCode, first + dst.length - 1) : hiCode;
        if (effectiveLast < first) continue;
        const span = effectiveLast - first + 1;
        if (dst instanceof PdfString) {
          if (dst.value.length > MAX_CMAP_DEST_BYTES) {
            throw new Error(`PDF ToUnicode CMap destination exceeds ISO 32000-1 limit (${MAX_CMAP_DEST_BYTES} bytes).`);
          }
          // Hoist UTF-16BE decoding ONCE per range (not per entry!) and charge both entries + total stored characters upfront in O(1)
          const base = utf16Hex(dst.value);
          file.chargeFontEntries(span, span * base.length);
          const prefix = base.slice(0, -1);
          const baseTail = base.length > 0 ? base.charCodeAt(base.length - 1) : 0;
          for (let code = first; code <= effectiveLast; code++) {
            map.set(code, base.length > 0 ? prefix + String.fromCharCode((baseTail + (code - first)) & 0xffff) : '');
          }
        } else if (Array.isArray(dst)) {
          file.chargeFontEntries(span, 0);
          for (let code = first; code <= effectiveLast; code++) {
            const item = dst[code - first];
            if (item instanceof PdfString) {
              if (item.value.length > MAX_CMAP_DEST_BYTES) {
                throw new Error(`PDF ToUnicode CMap destination exceeds ISO 32000-1 limit (${MAX_CMAP_DEST_BYTES} bytes).`);
              }
              const mapped = utf16Hex(item.value);
              file.chargeFontEntries(0, mapped.length);
              map.set(code, mapped);
            }
          }
        }
      }
    }
    operands = [];
  }
  return map;
}

async function loadFont(file: PdfFile, dict: PdfDict | undefined): Promise<PdfFont> {
  if (!dict) return DEFAULT_FONT;
  file.loadedFontCount++;
  if (file.loadedFontCount > MAX_PDF_FONTS) {
    throw new Error(`PDF exceeds maximum font dictionary budget (${MAX_PDF_FONTS}).`);
  }
  const baseName = file.nameOf(dict.get('BaseFont')) ?? '';
  const composite = file.nameOf(dict.get('Subtype')) === 'Type0';
  const cmapObj = file.object(dict.get('ToUnicode'));
  let toUnicode: Map<number, string> | null = null;
  if (cmapObj) {
    const cachedCmap = file.parsedCmapCache.get(cmapObj);
    if (cachedCmap) {
      toUnicode = cachedCmap;
    } else {
      const cmapData = await file.streamData(cmapObj);
      if (cmapData) {
        toUnicode = parseToUnicode(bytesToLatin1(cmapData), file);
        file.parsedCmapCache.set(cmapObj, toUnicode);
      }
    }
  }
  const standard14Meta = !composite && file.nameOf(dict.get('Subtype')) !== 'Type3'
    ? standardPdfFontMetrics(baseName)
    : null;
  const standard14 = dict.get('Widths') === undefined ? standard14Meta : null;
  const family = standard14Meta?.family ?? (/courier|mono/i.test(baseName) ? 'mono' : /times|(?<!sans-?)serif/i.test(baseName) ? 'serif' : 'sans');
  // A composite font in a predefined Unicode CMap (UniGB-UTF16-H, UniJIS-UCS2-H …) carries UTF-16 code units.
  const encodingName = file.nameOf(dict.get('Encoding')) ?? '';
  const unicodeCodes = composite && /^Uni[A-Za-z]+-(?:UTF16|UCS2)-[HV]$/.test(encodingName);
  // The standard Symbol font without ToUnicode: Desk2D writes Greek and maths signs in it.
  const symbolFont = !composite && /^(?:[A-Z]{6}\+)?Symbol$/.test(baseName);

  let widths: Map<number, number>;
  let defaultWidth = family === 'mono' ? 600 : 500;

  if (composite) {
    const descendant = file.dictOf(file.arrayOf(dict.get('DescendantFonts'))?.[0]);
    defaultWidth = file.numberOf(descendant?.get('DW')) ?? 1000;
    const w = file.arrayOf(descendant?.get('W'));
    const cachedW = w ? file.parsedWidthsCache.get(w) : undefined;
    if (cachedW) {
      widths = cachedW;
    } else {
      widths = new Map<number, number>();
      if (w) {
        for (let i = 0; i + 1 < w.length; ) {
          const first = file.numberOf(w[i]) ?? 0;
          const second = file.resolve(w[i + 1]);
          if (Array.isArray(second)) {
            if (Number.isSafeInteger(first) && first >= 0 && first <= 0xffff) {
              const usableCount = Math.min(second.length, 0x10000 - first);
              file.chargeFontEntries(usableCount);
              for (let k = 0; k < usableCount; k++) {
                widths.set(first + k, file.numberOf(second[k]) ?? defaultWidth);
              }
            }
            i += 2;
          } else {
            const value = file.numberOf(w[i + 2]) ?? defaultWidth;
            const rawLast = typeof second === 'number' ? second : first;
            if (
              Number.isSafeInteger(first) &&
              Number.isSafeInteger(rawLast) &&
              first >= 0 &&
              rawLast >= first &&
              first <= 0xffff
            ) {
              const cappedLast = Math.min(rawLast, 0xffff);
              // Charge full usable 16-bit CID range upfront (counts overwrites & blocks oversized ranges in O(1) without silent truncation)
              file.chargeFontEntries(cappedLast - first + 1);
              for (let c = first; c <= cappedLast; c++) {
                widths.set(c, value);
              }
            }
            i += 3;
          }
        }
        file.parsedWidthsCache.set(w, widths);
      }
    }
  } else {
    const firstChar = file.numberOf(dict.get('FirstChar')) ?? 0;
    const rawWidths = file.arrayOf(dict.get('Widths'));
    const cachedW = rawWidths ? file.parsedWidthsCache.get(rawWidths) : undefined;
    if (cachedW && firstChar === 0) {
      widths = cachedW;
    } else {
      widths = new Map<number, number>();
      // Simple fonts only address 1-byte character codes (0..255); ignore unreachable entries past 255 so they cannot waste budget.
      if (rawWidths && Number.isSafeInteger(firstChar) && firstChar >= 0 && firstChar <= 255) {
        const usableCount = Math.min(rawWidths.length, 256 - firstChar);
        file.chargeFontEntries(usableCount);
        for (let k = 0; k < usableCount; k++) {
          widths.set(firstChar + k, file.numberOf(rawWidths[k]) ?? defaultWidth);
        }
        if (firstChar === 0) file.parsedWidthsCache.set(rawWidths, widths);
      }
    }
  }

  return {
    codeBytes: composite ? 2 : 1,
    decode: (code) => {
      const mapped = toUnicode?.get(code);
      if (mapped !== undefined) return mapped;
      if (unicodeCodes) return String.fromCharCode(code);
      // Composite glyph IDs are meaningless without a ToUnicode map
      if (composite) return '';
      if (symbolFont) return symbolCodeToUnicode().get(code) ?? String.fromCharCode(code);
      return WIN_ANSI_HIGH[code] ?? String.fromCharCode(code);
    },
    width: (code) => widths.get(code) ?? (standard14 ? standard14.width(code) : defaultWidth),
    bold: standard14?.bold ?? /bold|black|heavy/i.test(baseName),
    italic: standard14?.italic ?? /italic|oblique/i.test(baseName),
    family,
    capEm: standard14Meta && !file.numberOf(file.dictOf(dict.get('FontDescriptor'))?.get('CapHeight'))
      ? standard14Meta.capEm
      : fontCapEm(file, dict, symbolFont, family),
    standardHelvetica: !composite && !cmapObj && dict.get('Widths') === undefined && /^Helvetica(?:-Bold)?$/.test(baseName),
    name: baseName.replace(/^[A-Z]{6}\+/, ''),
    widthsKnown: composite
      ? !/-V$/.test(encodingName)
      : file.nameOf(dict.get('Subtype')) !== 'Type3' && (dict.get('Widths') !== undefined || standard14 !== null),
  };
}

let symbolCodes: Map<number, string> | null = null;
/** Character for each code of the standard Symbol font (the first Unicode character that Desk2D's PDF maps to it). */
function symbolCodeToUnicode(): Map<number, string> {
  if (!symbolCodes) {
    symbolCodes = new Map();
    for (const [char, { code }] of Object.entries(PDF_SYMBOL_MAP)) if (!symbolCodes.has(code)) symbolCodes.set(code, char);
  }
  return symbolCodes;
}

/** The letters Desk2D's PDF writer shows for a text whose accents or strokes it draws as lines (έ → ε, Ł → L). */
function writerBaseLetters(text: string): string {
  let out = '';
  for (const ch of text) out += decomposeAccentedGreek(ch)?.base ?? decomposeLatinDiacritic(ch, (c) => helveticaAdvanceEm(c))?.base ?? ch;
  return out;
}

/** A soft hyphen in /ActualText marks a word broken at the line end: keep it as a visible hyphen there, drop it elsewhere. */
function visibleSoftHyphens(text: string): string {
  return text.replace(/\u00AD(?=\s|$)/g, '-').replace(/\u00AD/g, '');
}

// ---------- TEXT & LAYER UTILITIES ----------

/** Decode a PDF text string (UTF-16BE with BOM or PDFDocEncoding / WinAnsi) */
export function decodePdfTextString(raw: string): string {
  if (raw.length >= 2 && raw.charCodeAt(0) === 0xfe && raw.charCodeAt(1) === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < raw.length; i += 2) {
      out += String.fromCharCode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1));
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    out += WIN_ANSI_HIGH[c] ?? raw[i];
  }
  return out;
}

/** Sanitize an imported PDF/Illustrator layer name for safe CAD layer use */
export function sanitizeCadLayerName(raw: string): string {
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[<>\/\\":;?*|=,`]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 128);
}

// ---------- LASER-GRADE CURVE & ARC RECOGNITION ENGINE ----------

export interface BaseEntityStyle {
  id: string;
  layer: string;
  color: string;
  linetype: LinetypeName;
  lineweight: number;
  ltscale: number;
  visible: boolean;
}

export function componentsToHex(values: number[]): string | null {
  let rgb: number[];
  if (values.length === 1) {
    rgb = [values[0], values[0], values[0]];
  } else if (values.length === 3) {
    rgb = values;
  } else if (values.length === 4) {
    const [c, m, y, k] = values;
    rgb = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  } else {
    return null;
  }
  return (
    '#' +
    rgb
      .map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0'))
      .join('')
  );
}

/** Like AutoCAD ACI 7: near-black PDF ink becomes the adaptive white/black CAD color */
export function cadColor(hex: string): string {
  // Brightest channel, not luma, so saturated dark hues such as pure blue keep their color
  return Math.max(...hexToRgb(hex)) < 60 ? '#e6edf3' : hex;
}

export function linetypeFromDash(dash: number[]): LinetypeName {
  if (dash.length === 0 || dash.every((d) => d === 0)) return 'CONTINUOUS';
  if (dash.length >= 6) return 'PHANTOM';
  if (dash.length >= 4) return 'CENTER';
  return 'DASHED';
}

export function cubicPoint(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

function cubicDerivative(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return {
    x: a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
    y: a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y),
  };
}

const samePoint = (a: Point2D, b: Point2D, eps = 1e-6) =>
  Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

const dist2D = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);

function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

function normalizeAngle0To2Pi(a: number): number {
  const t = Math.PI * 2;
  return ((a % t) + t) % t;
}

/** Exact Sederberg/Hain upper bound on squared chordal deviation of a cubic Bezier from segment p0->p3. */
function cubicFlatnessErrorSq(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): number {
  const ux = 3 * p1.x - 2 * p0.x - p3.x;
  const uy = 3 * p1.y - 2 * p0.y - p3.y;
  const vx = 3 * p2.x - p0.x - 2 * p3.x;
  const vy = 3 * p2.y - p0.y - 2 * p3.y;
  return (Math.max(ux * ux, vx * vx) + Math.max(uy * uy, vy * vy)) / 16;
}

/** True when a cubic Bezier is geometrically a monotonic straight line segment p0 -> p3. */
function isStraightCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): boolean {
  if (cubicFlatnessErrorSq(p0, p1, p2, p3) > 1e-10) return false;
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return true;
  const t1 = ((p1.x - p0.x) * dx + (p1.y - p0.y) * dy) / lenSq;
  const t2 = ((p2.x - p0.x) * dx + (p2.y - p0.y) * dy) / lenSq;
  return t1 >= -1e-4 && t1 <= 1 + 1e-4 && t2 >= -1e-4 && t2 <= 1 + 1e-4;
}

/**
 * Adaptively subdivide a cubic Bezier via de Casteljau until chordal error <= toleranceMm
 * (or MAX_BEZIER_SUBDIV_DEPTH / maxPoints is reached). Returns points excluding p0, ending at p3.
 */
export function subdivideCubicAdaptive(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  toleranceMm = DEFAULT_CURVE_TOLERANCE_MM,
  maxPoints = MAX_PATH_VERTICES,
): Point2D[] {
  const tolSq = Math.max(1e-8, toleranceMm * toleranceMm);
  const out: Point2D[] = [];
  const recurse = (a: Point2D, b: Point2D, c: Point2D, d: Point2D, depth: number) => {
    if (out.length >= maxPoints || depth >= MAX_BEZIER_SUBDIV_DEPTH || cubicFlatnessErrorSq(a, b, c, d) <= tolSq) {
      out.push(d);
      return;
    }
    const ab = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    const bc = { x: (b.x + c.x) * 0.5, y: (b.y + c.y) * 0.5 };
    const cd = { x: (c.x + d.x) * 0.5, y: (c.y + d.y) * 0.5 };
    const abc = { x: (ab.x + bc.x) * 0.5, y: (ab.y + bc.y) * 0.5 };
    const bcd = { x: (bc.x + cd.x) * 0.5, y: (bc.y + cd.y) * 0.5 };
    const mid = { x: (abc.x + bcd.x) * 0.5, y: (abc.y + bcd.y) * 0.5 };
    recurse(a, ab, abc, mid, depth + 1);
    recurse(mid, bcd, cd, d, depth + 1);
  };
  recurse(p0, p1, p2, p3, 0);
  return out;
}

export interface FittedCircle {
  center: Point2D;
  radius: number;
}

export interface FittedCircularArc {
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
  /** Signed sweep in radians (>0 CCW, <0 CW) */
  sweep: number;
}

/** Fit an exact circle to a closed loop of 2..24 cubic Bezier segments (e.g. standard 4-bezier Illustrator circles). */
export function tryFitCircleFromCubics(
  cubics: ReadonlyArray<Extract<PathSegment, { kind: 'cubic' }>>,
): FittedCircle | null {
  if (cubics.length < 2 || cubics.length > 24) return null;
  for (let i = 0; i < cubics.length; i++) {
    const next = cubics[(i + 1) % cubics.length];
    if (dist2D(cubics[i].p3, next.p0) > 1e-2) return null;
  }

  // Sample 4 points per segment for Kasa centroid-shifted least-squares circle fit
  const fitPts: Point2D[] = [];
  for (const seg of cubics) {
    fitPts.push(
      seg.p0,
      cubicPoint(seg.p0, seg.p1, seg.p2, seg.p3, 0.25),
      cubicPoint(seg.p0, seg.p1, seg.p2, seg.p3, 0.5),
      cubicPoint(seg.p0, seg.p1, seg.p2, seg.p3, 0.75),
    );
  }
  const n = fitPts.length;
  let mx = 0;
  let my = 0;
  for (const p of fitPts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxz = 0;
  let syz = 0;
  let sz = 0;
  for (const p of fitPts) {
    const x = p.x - mx;
    const y = p.y - my;
    const z = x * x + y * y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  const det = 4 * (sxx * syy - sxy * sxy);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const a = (2 * syy * sxz - 2 * sxy * syz) / det;
  const b = (2 * sxx * syz - 2 * sxy * sxz) / det;
  const c = sz / n;
  const rSq = a * a + b * b + c;
  if (!Number.isFinite(rSq) || rSq <= 1e-6) return null;
  const cx = mx + a;
  const cy = my + b;
  const r = Math.sqrt(rSq);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r < 1e-3 || r > 1e6) return null;

  // Validate dense samples: standard 4-cubic kappa circle has max radial error ~0.000273*r,
  // while even a 1% eccentric ellipse has peak radial error ~0.005*r.
  // Four quarter cubics of a true circle also have identical opposite
  // diameters. Their approximation error between the ends must not give
  // a slightly eccentric ellipse the same allowance at the ends.
  if (cubics.length === 4) {
    const d0 = dist2D(cubics[0].p0, cubics[2].p0);
    const d1 = dist2D(cubics[1].p0, cubics[3].p0);
    if (Math.abs(d0 - d1) > 0.001) return null;
  }
  const radialTol = Math.max(0.0004, r * 0.00035);
  let prevAngle: number | null = null;
  let sign = 0;
  let totalSweep = 0;
  const stepsPerSeg = 8;

  for (const seg of cubics) {
    for (let s = 0; s < stepsPerSeg; s++) {
      const p = s === 0 ? seg.p0 : cubicPoint(seg.p0, seg.p1, seg.p2, seg.p3, s / stepsPerSeg);
      const dx = p.x - cx;
      const dy = p.y - cy;
      if (Math.abs(Math.hypot(dx, dy) - r) > radialTol) return null;
      const ang = Math.atan2(dy, dx);
      if (prevAngle !== null) {
        const d = wrapAngleDelta(ang - prevAngle);
        if (Math.abs(d) < 1e-6) return null;
        if (sign === 0) sign = d > 0 ? 1 : -1;
        else if ((d > 0 ? 1 : -1) !== sign) return null;
        totalSweep += d;
      }
      prevAngle = ang;
    }
  }
  // Close angular loop back to first point
  const firstAngle = Math.atan2(cubics[0].p0.y - cy, cubics[0].p0.x - cx);
  if (prevAngle !== null) {
    const dClose = wrapAngleDelta(firstAngle - prevAngle);
    if (Math.abs(dClose) < 1e-6 || (sign !== 0 && (dClose > 0 ? 1 : -1) !== sign)) return null;
    totalSweep += dClose;
  }
  if (Math.abs(Math.abs(totalSweep) - Math.PI * 2) > 0.025) return null;

  return { center: { x: cx, y: cy }, radius: r };
}

/** Fit a single cubic Bezier segment to an exact circular arc (for native CAD Arc or polyline bulge). */
export function tryFitCircularArcFromCubic(
  seg: Extract<PathSegment, { kind: 'cubic' }>,
): FittedCircularArc | null {
  const { p0, p1, p2, p3 } = seg;
  if (dist2D(p0, p3) < 1e-3) return null;
  const pMid = cubicPoint(p0, p1, p2, p3, 0.5);

  // Shifted circumcircle of (p0, pMid, p3) around pMid for numerical stability
  const ax = p0.x - pMid.x;
  const ay = p0.y - pMid.y;
  const bx = p3.x - pMid.x;
  const by = p3.y - pMid.y;
  const denom = 2 * (ax * by - ay * bx);
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const ux = (by * a2 - ay * b2) / denom;
  const uy = (ax * b2 - bx * a2) / denom;
  const cx = pMid.x + ux;
  const cy = pMid.y + uy;
  const r = Math.hypot(ux, uy);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r < 1e-3 || r > 1e5) return null;

  const radialTol = Math.max(0.005, r * 0.0012);
  let prevAngle = Math.atan2(p0.y - cy, p0.x - cx);
  let sign = 0;
  let totalSweep = 0;

  for (let s = 1; s <= 8; s++) {
    const p = s === 8 ? p3 : cubicPoint(p0, p1, p2, p3, s / 8);
    const dx = p.x - cx;
    const dy = p.y - cy;
    if (Math.abs(Math.hypot(dx, dy) - r) > radialTol) return null;
    const ang = Math.atan2(dy, dx);
    const d = wrapAngleDelta(ang - prevAngle);
    if (Math.abs(d) < 1e-6) return null;
    if (sign === 0) sign = d > 0 ? 1 : -1;
    else if ((d > 0 ? 1 : -1) !== sign) return null;
    totalSweep += d;
    prevAngle = ang;
  }

  const absSweep = Math.abs(totalSweep);
  if (absSweep < 0.02 || absSweep > Math.PI * 1.95) return null;
  // Require meaningful sagitta so nearly straight curves stay lines/polylines
  const sagitta = r * (1 - Math.cos(Math.min(Math.PI, absSweep) * 0.5));
  if (sagitta < 0.005) return null;

  // Verify endpoint tangents are perpendicular to radii (within ~2 degrees)
  const checkTangent = (t: number, ptOnArc: Point2D): boolean => {
    let tan = cubicDerivative(p0, p1, p2, p3, t);
    let len = Math.hypot(tan.x, tan.y);
    if (len < 1e-6) {
      tan = cubicDerivative(p0, p1, p2, p3, t === 0 ? 0.01 : 0.99);
      len = Math.hypot(tan.x, tan.y);
    }
    if (len < 1e-6) return false;
    const rx = ptOnArc.x - cx;
    const ry = ptOnArc.y - cy;
    const rLen = Math.hypot(rx, ry);
    if (rLen < 1e-6) return false;
    const cosErr = Math.abs((tan.x * rx + tan.y * ry) / (len * rLen));
    return cosErr < 0.035;
  };
  if (!checkTangent(0, p0) || !checkTangent(1, p3)) return null;

  const startAngle = normalizeAngle0To2Pi(Math.atan2(p0.y - cy, p0.x - cx));
  const endAngle = normalizeAngle0To2Pi(Math.atan2(p3.y - cy, p3.x - cx));
  return { center: { x: cx, y: cy }, radius: r, startAngle, endAngle, sweep: totalSweep };
}

/** Merge consecutive circular cubic segments on the same circle into one open CAD arc. */
export function tryFitArcFromCubics(
  cubics: ReadonlyArray<Extract<PathSegment, { kind: 'cubic' }>>,
): FittedCircularArc | null {
  if (cubics.length === 0 || cubics.length > 16) return null;
  const first = tryFitCircularArcFromCubic(cubics[0]);
  if (!first) return null;
  if (cubics.length === 1) return first;

  const tol = Math.max(0.02, first.radius * 0.005);
  const sign = first.sweep > 0 ? 1 : -1;
  let totalSweep = first.sweep;
  let lastEndAngle = first.endAngle;

  for (let i = 1; i < cubics.length; i++) {
    if (dist2D(cubics[i - 1].p3, cubics[i].p0) > 1e-2) return null;
    const next = tryFitCircularArcFromCubic(cubics[i]);
    if (!next) return null;
    if ((next.sweep > 0 ? 1 : -1) !== sign) return null;
    if (dist2D(next.center, first.center) > tol || Math.abs(next.radius - first.radius) > tol) return null;
    totalSweep += next.sweep;
    lastEndAngle = next.endAngle;
  }
  if (Math.abs(totalSweep) >= Math.PI * 1.98) return null;
  return {
    center: first.center,
    radius: first.radius,
    startAngle: first.startAngle,
    endAngle: lastEndAngle,
    sweep: totalSweep,
  };
}

/**
 * Convert a structured world-space (mm) subpath into the cleanest editable CAD entity:
 * - CircleEntity for closed circular Bezier loops (standard 4-bezier Illustrator circles)
 * - ArcEntity for pure circular Bezier arcs (normalized CCW)
 * - Exact degree-3 NURBS SplineEntity (`mode: 'cv'`) for pure non-circular cubic curves
 * - LineEntity for single straight segments
 * - PolylineEntity with true arc bulges + adaptive flatness subdivision (<= toleranceMm) for polygons & mixed line/curve shapes
 */
export function convertSubPathToCadEntity(
  path: VectorSubPath,
  base: BaseEntityStyle,
  closePath: boolean,
  options?: { curveToleranceMm?: number; recognizeArcsAndCircles?: boolean },
): CadEntity | null {
  const tol = Math.max(1e-3, options?.curveToleranceMm ?? DEFAULT_CURVE_TOLERANCE_MM);
  const recognize = options?.recognizeArcsAndCircles ?? true;

  // Normalize segments: drop zero-length segments and flatten straight degenerate cubics into lines
  const segs: PathSegment[] = [];
  for (const s of path.segments) {
    if (s.kind === 'line') {
      if (!samePoint(s.p0, s.p1, 1e-6)) segs.push(s);
    } else {
      if (samePoint(s.p0, s.p3, 1e-6) && samePoint(s.p0, s.p1, 1e-6) && samePoint(s.p0, s.p2, 1e-6)) continue;
      if (isStraightCubic(s.p0, s.p1, s.p2, s.p3)) {
        if (!samePoint(s.p0, s.p3, 1e-6)) segs.push({ kind: 'line', p0: s.p0, p1: s.p3 });
      } else {
        segs.push(s);
      }
    }
  }
  if (segs.length === 0) return null;

  const firstPt = segs[0].p0;
  const lastSeg = segs[segs.length - 1];
  const lastPt = lastSeg.kind === 'line' ? lastSeg.p1 : lastSeg.p3;
  const endpointsMeet = samePoint(firstPt, lastPt, 1e-3);
  const closed = path.closed || closePath || endpointsMeet;

  // If closed with an open geometric gap, add the explicit straight closing segment
  if (closed && !endpointsMeet) {
    segs.push({ kind: 'line', p0: lastPt, p1: firstPt });
  }

  const hasLines = segs.some((s) => s.kind === 'line');
  const hasCurves = segs.some((s) => s.kind === 'cubic');

  // 1. Pure line paths -> Line or Polyline
  if (!hasCurves) {
    const pts: Point2D[] = [segs[0].p0];
    for (const s of segs) {
      const end = (s as Extract<PathSegment, { kind: 'line' }>).p1;
      if (!samePoint(pts[pts.length - 1], end, 1e-6)) pts.push(end);
    }
    let isClosed = closed;
    if (pts.length > 2 && samePoint(pts[0], pts[pts.length - 1], 1e-4)) {
      pts.pop();
      isClosed = true;
    }
    if (pts.length < 2) return null;
    if (recognize && isClosed && pts.length >= 64 && pts.length <= 512 && pts.length % 4 === 0) {
      // Older PDFs always used 64 vertices. For denser rings require the writer's
      // count at the printed radius, allowing for rounding to 0.001 pt at a step boundary.
      const roundingMm = 0.0004;
      const fitted = sampledCircle(pts, roundingMm);
      if (fitted && (pts.length === 64 ||
        (pts.length >= pdfCircleSteps(fitted.radius - roundingMm, 1 / PT_TO_MM) &&
         pts.length <= pdfCircleSteps(fitted.radius + roundingMm, 1 / PT_TO_MM)))) {
        return { ...base, type: 'circle', ...fitted };
      }
    }
    if (pts.length === 2 && !isClosed) {
      return { ...base, type: 'line', p1: pts[0], p2: pts[1] };
    }
    return {
      ...base,
      type: 'polyline',
      vertices: pts.map((p) => ({ x: p.x, y: p.y })),
      closed: isClosed && pts.length >= 3,
    };
  }

  // 2. Pure cubic Bezier paths -> Circle, Arc, or exact degree-3 piecewise cubic NURBS Spline
  if (!hasLines) {
    const cubics = segs as Array<Extract<PathSegment, { kind: 'cubic' }>>;
    if (recognize && closed) {
      const circle = tryFitCircleFromCubics(cubics);
      if (circle) {
        return { ...base, type: 'circle', center: circle.center, radius: circle.radius };
      }
    }
    if (recognize && !closed) {
      const arc = tryFitArcFromCubics(cubics);
      if (arc) {
        // Normalize to standard CAD CCW arc (swap start/end when sweep < 0)
        const startAngle = arc.sweep < 0 ? arc.endAngle : arc.startAngle;
        const endAngle = arc.sweep < 0 ? arc.startAngle : arc.endAngle;
        return {
          ...base,
          type: 'arc',
          center: arc.center,
          radius: arc.radius,
          startAngle,
          endAngle,
          clockwise: false,
        };
      }
    }

    // Exact clamped piecewise cubic Bezier B-spline:
    // N segments -> 3N+1 control points, multiplicity-3 interior knots [0,0,0,0, 1,1,1, ..., N,N,N,N]
    const nSegs = Math.min(cubics.length, 3000);
    const cvs: Point2D[] = [cubics[0].p0];
    const knots: number[] = [0, 0, 0, 0];
    for (let i = 0; i < nSegs; i++) {
      const c = cubics[i];
      cvs.push(c.p1, c.p2, c.p3);
      if (i < nSegs - 1) {
        knots.push(i + 1, i + 1, i + 1);
      } else {
        knots.push(nSegs, nSegs, nSegs, nSegs);
      }
    }
    return {
      ...base,
      type: 'spline',
      points: cvs,
      closed,
      mode: 'cv',
      degree: 3,
      knots,
    };
  }

  // 3. Mixed line + curve paths (e.g. rounded rectangles, slots, brackets) -> Polyline with exact arc bulges + adaptive curves
  const vertices: PolylineVertex[] = [];
  for (const s of segs) {
    if (vertices.length >= MAX_PATH_VERTICES) break;
    if (s.kind === 'line') {
      vertices.push({ x: s.p0.x, y: s.p0.y });
    } else {
      const arc = recognize ? tryFitCircularArcFromCubic(s) : null;
      if (arc) {
        vertices.push({ x: s.p0.x, y: s.p0.y, bulge: Math.tan(arc.sweep / 4) });
      } else {
        vertices.push({ x: s.p0.x, y: s.p0.y });
        const budget = Math.max(2, MAX_PATH_VERTICES - vertices.length);
        const sub = subdivideCubicAdaptive(s.p0, s.p1, s.p2, s.p3, tol, budget);
        // Append all interior points except the final endpoint (which is the next segment's p0, or added below if open)
        for (let i = 0; i < sub.length - 1 && vertices.length < MAX_PATH_VERTICES; i++) {
          const p = sub[i];
          const prev = vertices[vertices.length - 1];
          if (!prev || !samePoint(prev, p, 1e-6)) {
            vertices.push({ x: p.x, y: p.y });
          }
        }
      }
    }
  }
  if (!closed) {
    const end = lastSeg.kind === 'line' ? lastSeg.p1 : lastSeg.p3;
    const prev = vertices[vertices.length - 1];
    if (!prev || !samePoint(prev, end, 1e-6)) {
      vertices.push({ x: end.x, y: end.y });
    }
  }
  if (vertices.length < 2) return null;
  if (vertices.length === 2 && !closed && !vertices[0].bulge) {
    return { ...base, type: 'line', p1: { x: vertices[0].x, y: vertices[0].y }, p2: { x: vertices[1].x, y: vertices[1].y } };
  }
  return {
    ...base,
    type: 'polyline',
    vertices,
    closed,
  };
}

// ---------- COLOR SPACE & CLIPPING MASK HELPERS ----------

interface PdfColorSpaceInfo {
  kind: 'device' | 'icc' | 'separation' | 'indexed' | 'lab';
  /** Number of components for device/icc spaces (1, 3, or 4). */
  components?: number;
  /** Spot color name for /Separation (e.g. CutContour, Pantone 185 C). */
  spotName?: string;
  /** Alternate color space category for /Separation so /Lab is never fed into RGB [0..1]. */
  altKind?: 'device' | 'lab' | 'other';
  /** Type-2 tint transform parameters C0, C1, N when available. */
  c0?: number[];
  c1?: number[];
  exponent?: number;
}

const MAX_CLIP_VERTICES = 2000;

/** Convert CIE L*a*b* (D65) to sRGB hex for Illustrator CC Pantone+ /Separation [/Lab ...] spot colors. */
function labToHex(L: number, a: number, b: number): string {
  const lClamped = Math.max(0, Math.min(100, L));
  const aClamped = Math.max(-128, Math.min(127, a));
  const bClamped = Math.max(-128, Math.min(127, b));
  const fy = (lClamped + 16) / 116;
  const fx = aClamped / 500 + fy;
  const fz = fy - bClamped / 200;
  const inv = (t: number) => (t > 6 / 29 ? t * t * t : 3 * (6 / 29) * (6 / 29) * (t - 4 / 29));
  // D65 reference white
  const X = 0.95047 * inv(fx);
  const Y = 1.0 * inv(fy);
  const Z = 1.08883 * inv(fz);
  const linToSrgb = (c: number) => {
    const cl = Math.max(0, Math.min(1, c));
    return cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
  };
  const r = linToSrgb(3.2406 * X - 1.5372 * Y - 0.4986 * Z);
  const g = linToSrgb(-0.9689 * X + 1.8758 * Y + 0.0415 * Z);
  const bl = linToSrgb(0.0557 * X - 0.204 * Y + 1.057 * Z);
  return componentsToHex([r, g, bl]) ?? '#000000';
}

function spotFallbackColor(spotName: string, tint: number): string {
  if (tint <= 0.02) return '#ffffff';
  const lower = spotName.toLowerCase();
  if (/cut|thru|through|die|kiss|red|skær|skaer/.test(lower)) return '#ff0000';
  if (/score|fold|crease|bend|blue|buk/.test(lower)) return '#0066ff';
  if (/engrav|etch|raster|green|graver/.test(lower)) return '#00aa00';
  if (/magenta|pink/.test(lower)) return '#ff00ff';
  if (/cyan/.test(lower)) return '#00aaff';
  // Never map a full-tint spot color to white (#ffffff) which gets skipped as background
  const g = Math.max(0, Math.min(0.85, 1 - tint));
  return componentsToHex([g]) ?? '#000000';
}

function resolveColorWithSpace(values: number[], cs: PdfColorSpaceInfo | null): string | null {
  if (values.length === 0) return null;
  if (cs?.kind === 'lab' && values.length >= 3) {
    return labToHex(values[0], values[1], values[2]);
  }
  if (cs?.kind === 'indexed') {
    // Palette index (e.g. `1 scn`) must never fall through to DeviceGray 1.0 (#ffffff) and vanish.
    return '#1e293b';
  }
  if (cs?.kind === 'separation') {
    const tint = Math.max(0, Math.min(1, values[values.length - 1]));
    if (cs.c0 && cs.c1 && cs.c0.length === cs.c1.length) {
      const n = cs.exponent && Number.isFinite(cs.exponent) && cs.exponent > 0 ? cs.exponent : 1;
      const tn = Math.pow(tint, n);
      const out = cs.c0.map((a, i) => a + tn * (cs.c1![i] - a));
      if (cs.altKind === 'lab' && out.length === 3) {
        return labToHex(out[0], out[1], out[2]);
      }
      if (cs.altKind === 'device' && (out.length === 1 || out.length === 3 || out.length === 4)) {
        return componentsToHex(out);
      }
    }
    return spotFallbackColor(cs.spotName ?? '', tint);
  }
  return componentsToHex(values);
}

function classifyAlternateColorSpace(file: PdfFile, altOperand: PdfValue | undefined): 'device' | 'lab' | 'other' {
  const resolved = file.resolve(altOperand);
  if (resolved instanceof PdfName) {
    const n = resolved.name;
    if (n === 'DeviceGray' || n === 'DeviceRGB' || n === 'DeviceCMYK' || n === 'G' || n === 'RGB' || n === 'CMYK') return 'device';
    if (n === 'Lab') return 'lab';
    return 'other';
  }
  if (Array.isArray(resolved) && resolved.length > 0) {
    const fam = file.nameOf(resolved[0]);
    if (fam === 'Lab') return 'lab';
    if (fam === 'CalGray' || fam === 'CalRGB') return 'device';
    if (fam === 'ICCBased' && resolved.length >= 2) {
      const iccDict = file.dictOf(resolved[1]);
      const n = file.numberOf(iccDict?.get('N'));
      if (n === 1 || n === 3 || n === 4) return 'device';
    }
  }
  return 'other';
}

function resolvePdfColorSpace(file: PdfFile, resources: PdfDict | undefined, csOperand: PdfValue | undefined): PdfColorSpaceInfo | null {
  let csVal = csOperand;
  if (csVal instanceof PdfName) {
    const n = csVal.name;
    if (n === 'DeviceGray' || n === 'G') return { kind: 'device', components: 1 };
    if (n === 'DeviceRGB' || n === 'RGB') return { kind: 'device', components: 3 };
    if (n === 'DeviceCMYK' || n === 'CMYK') return { kind: 'device', components: 4 };
    const csMap = file.dictOf(resources?.get('ColorSpace'));
    csVal = csMap?.get(n);
  }
  const resolved = file.resolve(csVal);
  if (resolved instanceof PdfName) {
    if (resolved.name === 'DeviceGray') return { kind: 'device', components: 1 };
    if (resolved.name === 'DeviceRGB') return { kind: 'device', components: 3 };
    if (resolved.name === 'DeviceCMYK') return { kind: 'device', components: 4 };
    return null;
  }
  if (!Array.isArray(resolved) || resolved.length === 0) return null;
  const family = file.nameOf(resolved[0]);
  if (family === 'ICCBased' && resolved.length >= 2) {
    const iccDict = file.dictOf(resolved[1]);
    const n = file.numberOf(iccDict?.get('N'));
    if (n === 1 || n === 3 || n === 4) return { kind: 'icc', components: n };
    return null;
  }
  if (family === 'Lab') {
    return { kind: 'lab' };
  }
  if (family === 'Indexed') {
    return { kind: 'indexed' };
  }
  if (family === 'Separation' && resolved.length >= 4) {
    const spotName = file.nameOf(resolved[1]) ?? '';
    const altKind = classifyAlternateColorSpace(file, resolved[2]);
    const fnDict = file.dictOf(resolved[3]);
    let c0: number[] | undefined;
    let c1: number[] | undefined;
    let exponent: number | undefined;
    if (fnDict && file.numberOf(fnDict.get('FunctionType')) === 2) {
      const rawC0 = file.arrayOf(fnDict.get('C0'))?.map((x) => file.numberOf(x) ?? 0) ?? [0];
      const rawC1 = file.arrayOf(fnDict.get('C1'))?.map((x) => file.numberOf(x) ?? 0) ?? [1];
      const rawN = file.numberOf(fnDict.get('N')) ?? 1;
      if (rawC0.length > 0 && rawC0.length === rawC1.length) {
        c0 = rawC0;
        c1 = rawC1;
        exponent = Number.isFinite(rawN) && rawN > 0 ? rawN : 1;
      }
    }
    return { kind: 'separation', spotName, altKind, c0, c1, exponent };
  }
  return null;
}

interface SimpleBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function ptsBBox(pts: readonly Point2D[]): SimpleBBox | null {
  if (pts.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function loopsBBox(loops: readonly Point2D[][]): SimpleBBox | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of loops) {
    for (const p of l) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function pointInLoopsEvenOdd(p: Point2D, loops: readonly Point2D[][]): boolean {
  let inside = false;
  for (const l of loops) {
    if (l.length >= 3 && pointInPolygon(p, l)) inside = !inside;
  }
  return inside;
}

// Match the stroke recognizer before adaptive tessellation loses the circle's phase.
// Use the opposite endpoints for the radius: a cubic quarter bows slightly outward.
function fillBoundary(path: VectorSubPath, tolerance: number): Point2D[] {
  const segs = path.segments;
  if (segs.length === 4 && segs.every(s => s.kind === 'cubic') && tryFitCircleFromCubics(segs)) {
    const [a, b, c] = segs.map(s => s.p0);
    const x = (a.x + c.x) / 2, y = (a.y + c.y) / 2;
    const dx = a.x - x, dy = a.y - y;
    const step = Math.sign(dx * (b.y - y) - dy * (b.x - x)) * Math.PI / 96;
    return Array.from({ length: 192 }, (_, i) => ({
      x: x + dx * Math.cos(i * step) - dy * Math.sin(i * step),
      y: y + dy * Math.cos(i * step) + dx * Math.sin(i * step),
    }));
  }
  return subPathToSampledPoints(path, tolerance);
}

function subPathToSampledPoints(path: VectorSubPath, toleranceMm: number, limit = MAX_CLIP_VERTICES): Point2D[] {
  const pts: Point2D[] = [];
  for (const s of path.segments) {
    if (pts.length >= limit) break;
    if (pts.length === 0 || !samePoint(pts[pts.length - 1], s.p0, 1e-6)) {
      pts.push(s.p0);
    }
    if (s.kind === 'line') {
      if (!samePoint(pts[pts.length - 1], s.p1, 1e-6)) pts.push(s.p1);
    } else {
      const sub = subdivideCubicAdaptive(s.p0, s.p1, s.p2, s.p3, toleranceMm, Math.max(4, limit - pts.length));
      for (const q of sub) {
        if (pts.length >= limit) break;
        if (!samePoint(pts[pts.length - 1], q, 1e-6)) pts.push(q);
      }
    }
  }
  if (pts.length > 2 && samePoint(pts[0], pts[pts.length - 1], 1e-4)) {
    pts.pop();
  }
  return pts;
}

function isAxisAlignedRectLoop(loops: readonly Point2D[][]): boolean {
  if (loops.length !== 1) return false;
  const loop = loops[0];
  if (loop.length < 4 || loop.length > 5) return false;
  const bb = ptsBBox(loop);
  if (!bb) return false;
  for (const p of loop) {
    const onX = Math.abs(p.x - bb.minX) <= 0.1 || Math.abs(p.x - bb.maxX) <= 0.1;
    const onY = Math.abs(p.y - bb.minY) <= 0.1 || Math.abs(p.y - bb.maxY) <= 0.1;
    if (!onX || !onY) return false;
  }
  return true;
}

// A Bézier stays in the convex hull of its controls. A whole paint operation
// inside the initial page rectangle needs no sampling or polygon intersection.
function pathsInsidePage(paths: readonly VectorSubPath[], page: SimpleBBox): boolean {
  const inside = (p: Point2D) => p.x >= page.minX && p.x <= page.maxX && p.y >= page.minY && p.y <= page.maxY;
  for (const path of paths) {
    for (const s of path.segments) {
      if (!inside(s.p0) || !inside(s.p1) || (s.kind === 'cubic' && (!inside(s.p2) || !inside(s.p3)))) return false;
    }
  }
  return true;
}

function isTrivialArtboardClip(loops: readonly Point2D[][], artboard: SimpleBBox | null): boolean {
  if (!artboard || !isAxisAlignedRectLoop(loops)) return false;
  const bb = ptsBBox(loops[0]);
  if (!bb) return false;
  const artW = artboard.maxX - artboard.minX;
  const artH = artboard.maxY - artboard.minY;
  if (artW <= 1e-3 || artH <= 1e-3) return false;
  const margin = Math.max(1.0, Math.min(artW, artH) * 0.01);
  return (
    bb.minX <= artboard.minX + margin &&
    bb.minY <= artboard.minY + margin &&
    bb.maxX >= artboard.maxX - margin &&
    bb.maxY >= artboard.maxY - margin
  );
}

function segCrossesAnyClipEdge(a: Point2D, b: Point2D, clipLoops: readonly Point2D[][]): boolean {
  const minX = Math.min(a.x, b.x) - 1e-6;
  const maxX = Math.max(a.x, b.x) + 1e-6;
  const minY = Math.min(a.y, b.y) - 1e-6;
  const maxY = Math.max(a.y, b.y) + 1e-6;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const loop of clipLoops) {
    for (let i = 0; i < loop.length; i++) {
      const c = loop[i];
      const d = loop[(i + 1) % loop.length];
      if (Math.max(c.x, d.x) < minX || Math.min(c.x, d.x) > maxX || Math.max(c.y, d.y) < minY || Math.min(c.y, d.y) > maxY) {
        continue;
      }
      const ex = d.x - c.x;
      const ey = d.y - c.y;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-12) continue;
      const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / denom;
      const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / denom;
      if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) return true;
    }
  }
  return false;
}

function subPathClosesByEndpoint(path: VectorSubPath): boolean {
  if (path.segments.length < 2) return false;
  const first = path.segments[0];
  const last = path.segments[path.segments.length - 1];
  const endPt = last.kind === 'line' ? last.p1 : last.p3;
  return samePoint(first.p0, endPt, 1e-4);
}

/** Exact topological winding number of point `p` with respect to an array of raw (possibly self-intersecting) loops. */
function windingNumberOfLoops(p: Point2D, loops: readonly Point2D[][]): number {
  let wn = 0;
  for (const loop of loops) {
    const n = loop.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      if (a.y <= p.y) {
        if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) wn++;
      } else {
        if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) wn--;
      }
    }
  }
  return wn;
}

function pointToSegmentDistSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-16) {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  const px = p.x - (a.x + t * dx);
  const py = p.y - (a.y + t * dy);
  return px * px + py * py;
}

/** Remove redundant collinear interior vertices from a closed loop (exact zero geometric change). */
function simplifyCollinearLoop(pts: readonly Point2D[]): Point2D[] {
  const n = pts.length;
  if (n < 4) return pts.slice();
  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (out.length > 0 && Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) < 1e-7) continue;
    out.push(p);
  }
  if (out.length >= 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < 1e-7) {
    out.pop();
  }
  let changed = true;
  let cur = out;
  while (changed && cur.length >= 4) {
    changed = false;
    const next: Point2D[] = [];
    const m = cur.length;
    for (let i = 0; i < m; i++) {
      const prev = cur[(i - 1 + m) % m];
      const p = cur[i];
      const nxt = cur[(i + 1) % m];
      const dx1 = p.x - prev.x, dy1 = p.y - prev.y;
      const dx2 = nxt.x - p.x, dy2 = nxt.y - p.y;
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      if (l1 < 1e-7 || l2 < 1e-7) {
        changed = true;
        continue;
      }
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
      const dot = dx1 * dx2 + dy1 * dy2;
      // Only drop true forward collinear continuation (keep 180-deg foldbacks so self-overlap is detected!)
      if (dot > 0 && cross <= l1 * l2 * 1e-6) {
        changed = true;
        continue;
      }
      next.push(p);
    }
    cur = next;
  }
  return cur;
}

function loopHasSelfIntersection(rawPts: readonly Point2D[]): boolean {
  const pts = simplifyCollinearLoop(rawPts);
  const n = pts.length;
  if (n < 4) return false;
  // Detect 180-degree collinear foldbacks on adjacent edges (retraced connectors / zero-width spikes)
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const p = pts[i];
    const nxt = pts[(i + 1) % n];
    const dx1 = p.x - prev.x, dy1 = p.y - prev.y;
    const dx2 = nxt.x - p.x, dy2 = nxt.y - p.y;
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);
    if (l1 > 1e-7 && l2 > 1e-7 && dx1 * dx2 + dy1 * dy2 < 0 && Math.abs(dx1 * dy2 - dy1 * dx2) <= l1 * l2 * 1e-5) {
      return true;
    }
  }
  // Detect duplicate non-adjacent vertices (figure-8 / explicit center-vertex bowtie)
  const vTolSq = 1e-8;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    const minAx = Math.min(a1.x, a2.x) - 1e-4, maxAx = Math.max(a1.x, a2.x) + 1e-4;
    const minAy = Math.min(a1.y, a2.y) - 1e-4, maxAy = Math.max(a1.y, a2.y) + 1e-4;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (Math.max(b1.x, b2.x) < minAx || Math.min(b1.x, b2.x) > maxAx || Math.max(b1.y, b2.y) < minAy || Math.min(b1.y, b2.y) > maxAy) {
        continue;
      }
      // Vertex touching a non-adjacent edge or coinciding with a non-adjacent vertex
      if (
        pointToSegmentDistSq(a1, b1, b2) <= vTolSq ||
        pointToSegmentDistSq(a2, b1, b2) <= vTolSq ||
        pointToSegmentDistSq(b1, a1, a2) <= vTolSq ||
        pointToSegmentDistSq(b2, a1, a2) <= vTolSq
      ) {
        return true;
      }
      const dx1 = a2.x - a1.x, dy1 = a2.y - a1.y;
      const dx2 = b2.x - b1.x, dy2 = b2.y - b1.y;
      const denom = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(denom) < 1e-11) continue;
      const t = ((b1.x - a1.x) * dy2 - (b1.y - a1.y) * dx2) / denom;
      const u = ((b1.x - a1.x) * dy1 - (b1.y - a1.y) * dx1) / denom;
      if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) return true;
    }
  }
  return false;
}

function loopHasNonDegenerateSpan(pts: readonly Point2D[]): boolean {
  if (pts.length < 3) return false;
  const p0 = pts[0];
  let farIdx = -1;
  let farDistSq = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - p0.x;
    const dy = pts[i].y - p0.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > farDistSq) {
      farDistSq = d2;
      farIdx = i;
    }
  }
  if (farIdx < 0 || farDistSq < 1e-14) return false;
  const fx = pts[farIdx].x - p0.x;
  const fy = pts[farIdx].y - p0.y;
  const farDist = Math.sqrt(farDistSq);
  for (let i = 1; i < pts.length; i++) {
    if (i === farIdx) continue;
    const cross = Math.abs((pts[i].x - p0.x) * fy - (pts[i].y - p0.y) * fx);
    if (cross > 1e-7 * farDist) return true;
  }
  return false;
}

/** Sample a PDF subpath with uniform cubic subdivision fallback so even sub-micron curves keep >= 3 points. */
function subPathToNonFlatSampledPoints(path: VectorSubPath, tolMm: number): Point2D[] {
  const coarse = subPathToSampledPoints(path, tolMm);
  if (coarse.length >= 3 && loopHasNonDegenerateSpan(coarse)) return coarse;
  const out: Point2D[] = [];
  const push = (p: Point2D) => {
    if (out.length === 0 || !samePoint(out[out.length - 1], p, 1e-9)) out.push(p);
  };
  for (const seg of path.segments) {
    push(seg.p0);
    if (seg.kind === 'cubic') {
      const steps = 8;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const mt = 1 - t;
        push({
          x: mt * mt * mt * seg.p0.x + 3 * mt * mt * t * seg.p1.x + 3 * mt * t * t * seg.p2.x + t * t * t * seg.p3.x,
          y: mt * mt * mt * seg.p0.y + 3 * mt * mt * t * seg.p1.y + 3 * mt * t * t * seg.p2.y + t * t * t * seg.p3.y,
        });
      }
    } else {
      push(seg.p1);
    }
  }
  if (out.length >= 2 && samePoint(out[0], out[out.length - 1], 1e-9)) out.pop();
  return out;
}

/**
 * Exact tolerance-independent check for whether a PDF subpath encloses nonzero 2D area when filled.
 * - For curved subpaths: checks all endpoints + cubic control points using the farthest-point baseline
 *   (handles `p2 === p0` curves cleanly!) and verifies sampled enclosed area / non-retracing geometry.
 * - For straight-line subpaths: rejects retraced zero-area L/tree paths (like `A->B->C->B->A`) via
 *   signed area + DCEL arrangement check while preserving valid self-intersecting bowties.
 */
function subPathHasNonDegenerateArea(path: VectorSubPath, rule: 'nonzero' | 'evenodd' = 'nonzero'): boolean {
  if (path.segments.length === 0) return false;
  const hasCubic = path.segments.some((s) => s.kind === 'cubic');
  const rawPts: Point2D[] = [path.segments[0].p0];
  for (const seg of path.segments) {
    if (seg.kind === 'cubic') rawPts.push(seg.p1, seg.p2, seg.p3);
    else rawPts.push(seg.p1);
  }
  if (!loopHasNonDegenerateSpan(rawPts)) return false;
  if (hasCubic) {
    // Verify the curve isn't an exact self-retracing back-and-forth spline
    const sampled = subPathToNonFlatSampledPoints(path, 1e-3);
    if (sampled.length < 3) return false;
    if (Math.abs(polygonSignedArea(sampled)) > 1e-12) return true;
    return loopHasSelfIntersection(sampled) && normalizeSelfIntersectingLoops([sampled], rule).length > 0;
  }
  // Pure straight-line subpath: strip duplicate closing point
  const poly = rawPts.slice();
  if (poly.length >= 2 && samePoint(poly[0], poly[poly.length - 1], 1e-7)) poly.pop();
  if (poly.length < 3) return false;
  if (Math.abs(polygonSignedArea(poly)) > 1e-9) return true;
  // Zero algebraic signed area: only nonempty if self-intersection arrangement yields at least one bounded filled face
  return loopHasSelfIntersection(poly) && normalizeSelfIntersectingLoops([poly], rule).length > 0;
}

/**
 * Find an interior point strictly inside a simple polygon (guaranteed even for concave/sliver faces
 * and when avoiding smaller disconnected inner hole loops).
 */
function interiorPointOfSimpleFace(
  face: readonly Point2D[],
  excludedLoops: readonly (readonly Point2D[])[] = [],
): Point2D | null {
  const n = face.length;
  if (n < 3) return null;
  const area = polygonSignedArea(face);
  if (Math.abs(area) < 1e-7) return null;
  const sign = area > 0 ? 1 : -1;
  const bb = ptsBBox(face);
  const scale = bb ? Math.max(1e-4, Math.min(bb.maxX - bb.minX, bb.maxY - bb.minY)) : 1;
  const edgeOrder = Array.from({ length: n }, (_, i) => {
    const a = face[i];
    const b = face[(i + 1) % n];
    return { i, len: Math.hypot(b.x - a.x, b.y - a.y) };
  }).sort((u, v) => v.len - u.len);

  const isExcluded = (p: Point2D) => excludedLoops.some((ex) => ex.length >= 3 && pointInPolygon(p, ex));

  for (let k = 0; k < edgeOrder.length; k++) {
    const i = edgeOrder[k].i;
    const l = edgeOrder[k].len;
    if (l < 1e-7) continue;
    const a = face[i];
    const b = face[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const nx = (-dy / l) * sign;
    const ny = (dx / l) * sign;
    for (const frac of [0.5, 0.25, 0.75]) {
      const mx = a.x + dx * frac;
      const my = a.y + dy * frac;
      for (const eps of [scale * 0.05, scale * 0.01, scale * 0.002, 1e-4, 1e-5]) {
        const cand = { x: mx + nx * eps, y: my + ny * eps };
        if (pointInPolygon(cand, face) && !isExcluded(cand)) return cand;
      }
    }
  }
  return null;
}

/**
 * Exact planar arrangement for self-intersecting / compound polygons (bowties, pentagrams,
 * collinear-retraced subpaths, nested holes):
 * 1. Simplifies redundant collinear straight-run subdivisions before arrangement.
 * 2. Splits segments at all proper, vertex-touching, and collinear-overlap intersections using a 2D spatial grid.
 * 3. Extracts all elementary bounded CCW faces via minimal-left-turn DCEL traversal.
 * 4. Classifies each face by exact topological winding (`nonzero` vs `evenodd`) using a probe point
 *    guaranteed outside smaller disconnected inner faces, then combines faces in descending-area order
 *    (`union` for kept faces, `subtract` for discarded holes) so disconnected nested holes are preserved!
 */
function normalizeSelfIntersectingLoops(rawLoops: readonly Point2D[][], rule: 'nonzero' | 'evenodd'): Point2D[][] {
  const simplifiedLoops = rawLoops.map((l) => simplifyCollinearLoop(l)).filter((l) => l.length >= 3);
  const segs: Array<{ a: Point2D; b: Point2D; minX: number; maxX: number; minY: number; maxY: number; ts: number[] }> = [];
  for (const loop of simplifiedLoops) {
    const n = loop.length;
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-7) {
        segs.push({
          a,
          b,
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          minY: Math.min(a.y, b.y),
          maxY: Math.max(a.y, b.y),
          ts: [0, 1],
        });
      }
    }
  }
  if (segs.length < 3 || segs.length > 12000) {
    return booleanLoops2D([...rawLoops], [], 'union');
  }

  // Pairwise segment intersection discovery (exact for proper crossings, endpoint touches, and collinear overlaps),
  // accelerated by a 2D spatial grid when segment count > 128 so subdivided contours stay fast without falling back.
  const intersectPair = (i: number, j: number) => {
    const s1 = segs[i];
    const s2 = segs[j];
    if (
      s2.maxX < s1.minX - 1e-5 ||
      s2.minX > s1.maxX + 1e-5 ||
      s2.maxY < s1.minY - 1e-5 ||
      s2.minY > s1.maxY + 1e-5
    ) {
      return;
    }
    const dx1 = s1.b.x - s1.a.x, dy1 = s1.b.y - s1.a.y;
    const dx2 = s2.b.x - s2.a.x, dy2 = s2.b.y - s2.a.y;
    const denom = dx1 * dy2 - dy1 * dx2;
    const l1Sq = dx1 * dx1 + dy1 * dy1;
    const l2Sq = dx2 * dx2 + dy2 * dy2;
    if (Math.abs(denom) <= Math.sqrt(l1Sq * l2Sq) * 1e-8) {
      // Parallel/collinear: split each segment at any strictly interior endpoint projection of the other
      const perpSq = pointToSegmentDistSq(s2.a, s1.a, s1.b);
      const perpSqB = pointToSegmentDistSq(s2.b, s1.a, s1.b);
      const perpSq1 = pointToSegmentDistSq(s1.a, s2.a, s2.b);
      const perpSq2 = pointToSegmentDistSq(s1.b, s2.a, s2.b);
      if (Math.min(perpSq, perpSqB, perpSq1, perpSq2) <= 1e-8) {
        for (const pt of [s2.a, s2.b]) {
          if (pointToSegmentDistSq(pt, s1.a, s1.b) <= 1e-8) {
            const t = ((pt.x - s1.a.x) * dx1 + (pt.y - s1.a.y) * dy1) / l1Sq;
            if (t > 1e-6 && t < 1 - 1e-6) s1.ts.push(t);
          }
        }
        for (const pt of [s1.a, s1.b]) {
          if (pointToSegmentDistSq(pt, s2.a, s2.b) <= 1e-8) {
            const u = ((pt.x - s2.a.x) * dx2 + (pt.y - s2.a.y) * dy2) / l2Sq;
            if (u > 1e-6 && u < 1 - 1e-6) s2.ts.push(u);
          }
        }
      }
      return;
    }
    const t = ((s2.a.x - s1.a.x) * dy2 - (s2.a.y - s1.a.y) * dx2) / denom;
    const u = ((s2.a.x - s1.a.x) * dy1 - (s2.a.y - s1.a.y) * dx1) / denom;
    if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      if (t > 1e-6 && t < 1 - 1e-6) s1.ts.push(t);
      if (u > 1e-6 && u < 1 - 1e-6) s2.ts.push(u);
    }
  };

  if (segs.length <= 128) {
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) intersectPair(i, j);
    }
  } else {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of segs) {
      if (s.minX < minX) minX = s.minX;
      if (s.minY < minY) minY = s.minY;
      if (s.maxX > maxX) maxX = s.maxX;
      if (s.maxY > maxY) maxY = s.maxY;
    }
    const cellSize = Math.max(1e-2, Math.max(maxX - minX, maxY - minY) / Math.min(64, Math.ceil(Math.sqrt(segs.length))));
    const cells = new Map<string, number[]>();
    const large: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const gx0 = Math.floor((s.minX - 1e-5) / cellSize);
      const gx1 = Math.floor((s.maxX + 1e-5) / cellSize);
      const gy0 = Math.floor((s.minY - 1e-5) / cellSize);
      const gy1 = Math.floor((s.maxY + 1e-5) / cellSize);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 64) {
        large.push(i);
        continue;
      }
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const key = `${gx},${gy}`;
          let arr = cells.get(key);
          if (!arr) { arr = []; cells.set(key, arr); }
          arr.push(i);
        }
      }
    }
    const tested = new Set<number>();
    const stride = segs.length;
    const testOnce = (a: number, b: number) => {
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const pairKey = lo * stride + hi;
      if (tested.has(pairKey)) return;
      tested.add(pairKey);
      intersectPair(lo, hi);
    };
    for (const bucket of cells.values()) {
      for (let a = 0; a < bucket.length; a++) {
        for (let b = a + 1; b < bucket.length; b++) testOnce(bucket[a], bucket[b]);
      }
    }
    for (const li of large) {
      for (let j = 0; j < segs.length; j++) {
        if (li !== j) testOnce(li, j);
      }
    }
  }

  // Build deduplicated planar vertex graph & undirected elementary edges
  const verts: Point2D[] = [];
  const vertKeyMap = new Map<string, number>();
  const getVert = (p: Point2D): number => {
    const qx = Math.round(p.x * 1e4);
    const qy = Math.round(p.y * 1e4);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const idx = vertKeyMap.get(`${qx + dx},${qy + dy}`);
        if (idx !== undefined && Math.hypot(verts[idx].x - p.x, verts[idx].y - p.y) < 1e-3) return idx;
      }
    }
    const id = verts.length;
    verts.push({ x: p.x, y: p.y });
    vertKeyMap.set(`${qx},${qy}`, id);
    return id;
  };
  const edgeSet = new Set<string>();
  const halfEdges: Array<{ from: number; to: number; angle: number; twin: number }> = [];
  const outgoing: number[][] = [];
  const addUndirectedEdge = (u: number, v: number) => {
    if (u === v) return;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    while (outgoing.length <= Math.max(u, v)) outgoing.push([]);
    const e1 = halfEdges.length;
    const e2 = e1 + 1;
    halfEdges.push({ from: u, to: v, angle: Math.atan2(verts[v].y - verts[u].y, verts[v].x - verts[u].x), twin: e2 });
    halfEdges.push({ from: v, to: u, angle: Math.atan2(verts[u].y - verts[v].y, verts[u].x - verts[v].x), twin: e1 });
    outgoing[u].push(e1);
    outgoing[v].push(e2);
  };
  for (const s of segs) {
    s.ts.sort((a, b) => a - b);
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
    let prevV = getVert(s.a);
    for (let k = 1; k < s.ts.length; k++) {
      if (s.ts[k] - s.ts[k - 1] < 1e-6) continue;
      const curV = getVert({ x: s.a.x + dx * s.ts[k], y: s.a.y + dy * s.ts[k] });
      addUndirectedEdge(prevV, curV);
      prevV = curV;
    }
  }
  for (const list of outgoing) {
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }
  // Traverse all minimal bounded CCW faces (at vertex `to`, take edge immediately clockwise from `twin` -> minimal left turn!)
  const used = new Uint8Array(halfEdges.length);
  const allFaces: Array<{ face: Point2D[]; area: number }> = [];
  for (let start = 0; start < halfEdges.length; start++) {
    if (used[start]) continue;
    const face: Point2D[] = [];
    let cur = start;
    let guard = 0;
    let closedOk = false;
    while (guard++ <= halfEdges.length) {
      if (used[cur]) break;
      used[cur] = 1;
      const he = halfEdges[cur];
      face.push(verts[he.from]);
      const adj = outgoing[he.to];
      const twinPos = adj.indexOf(he.twin);
      if (twinPos < 0) break;
      const next = adj[(twinPos - 1 + adj.length) % adj.length];
      if (next === start) {
        closedOk = true;
        break;
      }
      cur = next;
    }
    if (!closedOk || face.length < 3) continue;
    const area = polygonSignedArea(face);
    if (area <= 1e-7) continue; // skip outer unbounded CW face
    allFaces.push({ face, area });
  }
  if (allFaces.length === 0) return [];
  // Process largest faces first: probe outside any smaller nested face so disconnected inner holes
  // are accurately classified and subtracted after their enclosing outer face!
  allFaces.sort((a, b) => b.area - a.area);
  let acc: Point2D[][] = [];
  for (let i = 0; i < allFaces.length; i++) {
    const item = allFaces[i];
    const smallerFaces = allFaces.slice(i + 1).map((f) => f.face);
    const probe = interiorPointOfSimpleFace(item.face, smallerFaces);
    if (!probe) continue;
    const wn = windingNumberOfLoops(probe, simplifiedLoops);
    const keep = rule === 'nonzero' ? wn !== 0 : (Math.abs(wn) & 1) === 1;
    if (keep) {
      acc = acc.length === 0 ? [item.face] : booleanLoops2D(acc, [item.face], 'union');
    } else if (acc.length > 0) {
      acc = booleanLoops2D(acc, [item.face], 'subtract');
    }
  }
  return acc;
}

/**
 * Normalize compound or self-intersecting loops into an equivalent even-odd loop set for `W`/`f`
 * (nonzero winding) or `W*`/`f*` (even-odd). Handles single-loop self-intersections (bowties,
 * pentagrams) via exact planar face winding, and multi-loop simple paths via signed-winding buckets.
 */
function normalizeClipLoops(loops: Point2D[][], rule: 'nonzero' | 'evenodd'): Point2D[][] {
  if (loops.length === 0) return [];
  const anySelfX = loops.some((l) => loopHasSelfIntersection(l));
  if (anySelfX) {
    return normalizeSelfIntersectingLoops(loops, rule);
  }
  if (loops.length <= 1 || rule === 'evenodd') {
    return loops.filter((l) => l.length >= 3 && Math.abs(polygonSignedArea(l)) > 1e-9);
  }
  let buckets = new Map<number, Point2D[][]>();
  const addToBucket = (map: Map<number, Point2D[][]>, w: number, poly: Point2D[][]) => {
    if (w === 0 || poly.length === 0) return;
    const prev = map.get(w);
    map.set(w, prev ? [...prev, ...poly] : poly);
  };

  for (const loop of loops) {
    if (loop.length < 3) continue;
    const area = polygonSignedArea(loop);
    if (Math.abs(area) < 1e-9) continue;
    const s = area > 0 ? 1 : -1;
    const next = new Map<number, Point2D[][]>();
    let rem: Point2D[][] = [loop];
    for (const [w, region] of buckets.entries()) {
      const stay = booleanLoops2D(region, [loop], 'subtract');
      if (stay.length > 0) addToBucket(next, w, stay);
      const overlap = booleanLoops2D(region, [loop], 'intersect');
      if (overlap.length > 0) addToBucket(next, w + s, overlap);
      if (rem.length > 0) rem = booleanLoops2D(rem, region, 'subtract');
    }
    if (rem.length > 0) addToBucket(next, s, rem);
    buckets = next;
  }

  let result: Point2D[][] = [];
  for (const region of buckets.values()) {
    if (region.length === 0) continue;
    result = result.length === 0 ? region : booleanLoops2D(result, region, 'union');
  }
  return result;
}

function totalLoopVertices(loops: readonly Point2D[][]): number {
  let n = 0;
  for (const l of loops) n += l.length;
  return n;
}

/** Keep strokes on either edge of a rectangular mask, independent of winding. */
function strokeInside(p: Point2D, loops: readonly Point2D[][]): boolean {
  return loops.length === 1 ? pointInsideOrOnPolygon(p, loops[0], 1e-9) : pointInLoopsEvenOdd(p, loops);
}

/** Clip an open polyline against even-odd clip loops, returning surviving open chains. */
export function clipOpenPolylineToLoops(pts: readonly Point2D[], clipLoops: readonly Point2D[][]): Point2D[][] {
  const chains: Point2D[][] = [];
  let activeChain: Point2D[] | null = null;
  const loopBoxes = clipLoops.map((l) => ptsBBox(l));

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const sMinX = Math.min(a.x, b.x) - 1e-6;
    const sMaxX = Math.max(a.x, b.x) + 1e-6;
    const sMinY = Math.min(a.y, b.y) - 1e-6;
    const sMaxY = Math.max(a.y, b.y) + 1e-6;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const ts: number[] = [0, 1];
    for (let li = 0; li < clipLoops.length; li++) {
      const lb = loopBoxes[li];
      if (!lb || sMaxX < lb.minX || sMinX > lb.maxX || sMaxY < lb.minY || sMinY > lb.maxY) continue;
      const loop = clipLoops[li];
      for (let k = 0; k < loop.length; k++) {
        const c = loop[k];
        const d = loop[(k + 1) % loop.length];
        if (Math.max(c.x, d.x) < sMinX || Math.min(c.x, d.x) > sMaxX || Math.max(c.y, d.y) < sMinY || Math.min(c.y, d.y) > sMaxY) {
          continue;
        }
        const ex = d.x - c.x;
        const ey = d.y - c.y;
        const denom = dx * ey - dy * ex;
        if (Math.abs(denom) < 1e-12) continue;
        const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / denom;
        const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / denom;
        if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
      }
    }
    ts.sort((p, q) => p - q);
    for (let s = 0; s < ts.length - 1; s++) {
      const t0 = ts[s];
      const t1 = ts[s + 1];
      // Measure in drawing units. A tiny fraction of a long line can span the whole page.
      if ((t1 - t0) * Math.max(Math.abs(dx), Math.abs(dy)) < 1e-9) continue;
      const tm = (t0 + t1) * 0.5;
      const mid = { x: a.x + dx * tm, y: a.y + dy * tm };
      if (strokeInside(mid, clipLoops)) {
        const p0 = { x: a.x + dx * t0, y: a.y + dy * t0 };
        const p1 = { x: a.x + dx * t1, y: a.y + dy * t1 };
        if (activeChain && samePoint(activeChain[activeChain.length - 1], p0, 1e-4)) {
          activeChain.push(p1);
        } else {
          if (activeChain && activeChain.length >= 2) chains.push(activeChain);
          activeChain = [p0, p1];
        }
      } else {
        if (activeChain && activeChain.length >= 2) chains.push(activeChain);
        activeChain = null;
      }
    }
  }
  if (activeChain && activeChain.length >= 2) chains.push(activeChain);
  return chains;
}

// ---------- CONTENT STREAM INTERPRETER ----------

/** Convert painted contours to the even-odd loops used by CAD hatches. */
export function paintedLoops(raw: Point2D[][], rule: 'nonzero' | 'evenodd', clip?: Point2D[][] | null): Point2D[][] | null {
  // Bound quadratic intersections. Never close an incomplete contour.
  if (raw.length > 256 || totalLoopVertices(raw) > MAX_CLIP_VERTICES) return null;
  raw = raw.filter(loop => loop.length >= 3);
  const loops = raw.length === 1 && raw[0].length <= 4 && Math.abs(polygonSignedArea(raw[0])) > 1e-9 &&
    (raw[0].length === 3 || isAxisAlignedRectLoop(raw)) ? raw : normalizeClipLoops(raw, rule);
  return clip && loops.length ? booleanLoops2D(loops, clip, 'intersect') : loops;
}

interface GraphicsState {
  patternFill?: boolean;
  ctm: Matrix2D;
  strokeColor: string;
  fillColor: string;
  strokeColorSpace: PdfColorSpaceInfo | null;
  fillColorSpace: PdfColorSpaceInfo | null;
  strokeAlpha: number;
  fillAlpha: number;
  lineWidth: number;
  dash: number[];
  font: PdfFont;
  fontSize: number;
  charSpacing: number;
  wordSpacing: number;
  horizScale: number;
  leading: number;
  rise: number;
  renderMode: number;
  activeLayer: string | null;
  clipPolygons: Point2D[][] | null;
  clipBBox: SimpleBBox | null;
  hasFormClip?: boolean;
}

// A Bézier whose controls lie inside every edge's half-plane cannot leave
// the frame. For a concave inherited mask this is a conservative test.
function insideFormClip(path: VectorSubPath, loops: readonly Point2D[][]): boolean {
  if (loops.length !== 1) return false;
  const loop = loops[0];
  const sign = Math.sign(polygonSignedArea(loop));
  if (!sign) return false;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const tolerance = 1e-9 * Math.hypot(dx, dy);
    const outside = (p: Point2D) => sign * (dx * (p.y - a.y) - dy * (p.x - a.x)) < -tolerance;
    for (const s of path.segments) {
      if (outside(s.p0) || outside(s.p1) || (s.kind === 'cubic' && (outside(s.p2) || outside(s.p3)))) return false;
    }
  }
  return true;
}

function skipInlineImage(lexer: PdfLexer): void {
  const end = /[\0\t\n\f\r ]EI(?![^\0\t\n\f\r ])/g;
  end.lastIndex = lexer.pos;
  lexer.pos = end.exec(lexer.src) ? end.lastIndex : lexer.src.length;
}

/**
 * The last text pushed, while it may still continue. Desk2D's PDF writer splits one line into several text pieces:
 * a Polish, Czech, Hungarian or Turkish letter is a visible base letter in its own /ActualText span (ą shown as a),
 * and a letter without a WinAnsi base (Turkish ı) is invisible text in a span of its own BT. Only pieces in the
 * standard Helvetica that continue exactly where the previous one ended, and that include such a letter, are joined.
 */
interface WriterTextTail {
  entity: { text: string; height: number; widthFactor?: number; bold?: boolean };
  /** Recorded textRun for `entity`; marked blocker if Desk2D's accent joiner extends it. */
  run: PdfTextRun;
  raw: string;
  /** Holds a letter Desk2D drew with strokes (an accent or a whole letter). */
  span: boolean;
  layer: string;
  color: string;
  size: number;
  rotation: number;
  /** Bold of the visible pieces, and the font of the last piece (a piece in the same BT must use it too). */
  bold: boolean;
  font: PdfFont;
  /**
   * False while every piece is an invisible span: its anchors are always the regular Helvetica, and their Tz is
   * stretched to the drawn letters, so they say nothing about bold or the width factor.
   */
  widthKnown: boolean;
  widthFactor: number;
  /** Text matrix of the piece's own BT origin, the text-space advance since it, and the BT's sequence number. */
  origin: Matrix2D;
  advance: number;
  btSeq: number;
  btCursor: number;
  rise: number;
  /** How far before its computed end the next piece may start (an anchor run stretched to its 20 % minimum). */
  slack: number;
}

/** Accent strokes that Desk2D's writer draws right after a BT, in the text's own em space. */
interface WriterAccentOverlay {
  /** Expected user space of the strokes: the BT's text matrix scaled by font size and Tz. */
  space: Matrix2D;
  /** Em ranges of the letters whose accents were drawn, from the BT's origin. */
  zones: Array<readonly [number, number]>;
}

const ACCENT_ZONE_X_EM = 0.2;
const ACCENT_ZONE_Y_EM: readonly [number, number] = [-0.3, 1.3];

/** True when every stroke lies on one accented letter of the BT, in exactly the space the writer uses. */
function isWriterAccentOverlay(paths: VectorSubPath[], ctm: Matrix2D, overlay: WriterAccentOverlay): boolean {
  const e = overlay.space;
  const scale = Math.hypot(e.a, e.b);
  if (!(scale > 1e-9) || paths.length === 0) return false;
  const lin = 2e-3 * scale;
  const pos = 1e-3 * scale + 1e-6;
  if (
    Math.abs(ctm.a - e.a) > lin || Math.abs(ctm.b - e.b) > lin || Math.abs(ctm.c - e.c) > lin || Math.abs(ctm.d - e.d) > lin ||
    Math.abs(ctm.e - e.e) > pos || Math.abs(ctm.f - e.f) > pos
  ) return false;
  const inv = matInvert(ctm);
  if (!inv) return false;
  return paths.every((path) => {
    if (path.segments.length === 0 || path.segments.some((sg) => sg.kind !== 'line')) return false;
    const pts = path.segments.flatMap((sg) => [matApply(inv, sg.p0), matApply(inv, sg.p1)]);
    return overlay.zones.some(([x0, x1]) =>
      pts.every((p) => p.x >= x0 - ACCENT_ZONE_X_EM && p.x <= x1 + ACCENT_ZONE_X_EM && p.y >= ACCENT_ZONE_Y_EM[0] && p.y <= ACCENT_ZONE_Y_EM[1]),
    );
  });
}

class ContentInterpreter {
  readonly fills = fillCounts();
  private readonly outlinesOnly: boolean;
  artboard: SimpleBBox | null = null;
  readonly entities: CadEntity[] = [];
  readonly rawTexts: string[] = [];
  /** Plain text pieces whose glyph widths are known, to be joined into words and lines after the import. */
  readonly textRuns: PdfTextRun[] = [];
  /** Straight geometry segments per page, used to keep table cells separated by a divider rule apart. */
  readonly dividerSegments: PdfDividerSegment[] = [];
  /** Index of the page being read. */
  page = 0;
  readonly discoveredLayers = new Map<string, DiscoveredLayerInfo>();
  private fonts = new Map<PdfDict, PdfFont>();
  private ocgByDict: Map<PdfDict, DiscoveredLayerInfo>;
  private readonly hiddenGroup: (value: PdfValue | undefined) => boolean;
  private readonly retainHiddenLayers: boolean;
  private hiddenMembershipLayer?: string;
  private readonly usedLayerNames = new Set<string>();
  readonly defaultGeometryLayer: string;
  readonly defaultTextLayer: string;
  private curveToleranceMm: number;
  private recognizeArcsAndCircles: boolean;
  private lineTail: WriterTextTail | null = null;

  constructor(
    private file: PdfFile,
    options?: PdfImportOptions,
    existingLayers: Layer[] = [],
  ) {
    this.outlinesOnly = options?.outlinesOnly ?? false;
    const cat = file.ocgCatalog();
    this.ocgByDict = cat.byDict;
    this.hiddenGroup = cat.isHidden;
    this.retainHiddenLayers = options?.retainHiddenLayers ?? false;
    // DXF layer names are case-insensitive. Assign names once by PDF object
    // identity, before painting, so a hidden layer cannot own visible fallback art.
    for (const layer of existingLayers) this.usedLayerNames.add(layer.name.toUpperCase());
    const originals = new Set(cat.ordered.map(info => info.name.toUpperCase()));
    // Preserve the unsuffixed visible name when a hidden group has the same name.
    for (const visible of [true, false]) {
      for (const info of cat.ordered) {
        if (info.visible === visible) info.name = this.claimLayerName(info.name, originals);
      }
    }
    for (const info of cat.ordered) this.discoveredLayers.set(info.name, info);
    const geometry = sanitizeCadLayerName(options?.defaultGeometryLayer ?? '') || GEOMETRY_LAYER;
    const text = sanitizeCadLayerName(options?.defaultTextLayer ?? '') || TEXT_LAYER;
    this.defaultGeometryLayer = this.claimLayerName(geometry);
    this.defaultTextLayer = text === geometry ? this.defaultGeometryLayer : this.claimLayerName(text);
    this.curveToleranceMm = options?.curveToleranceMm ?? DEFAULT_CURVE_TOLERANCE_MM;
    this.recognizeArcsAndCircles = options?.recognizeArcsAndCircles ?? true;
  }

  private claimLayerName(base: string, reserved?: Set<string>): string {
    let name = base;
    let n = 2;
    while (this.usedLayerNames.has(name.toUpperCase()) || (name !== base && reserved?.has(name.toUpperCase()))) {
      const suffix = '_' + n++;
      name = base.slice(0, 128 - suffix.length) + suffix;
    }
    this.usedLayerNames.add(name.toUpperCase());
    return name;
  }

  /** false suppresses painting, null inherits the current layer. */
  private optionalLayer(value: PdfValue | undefined, parent: string | null): string | null | false {
    if (!value) return null;
    if (parent && this.discoveredLayers.get(parent)?.visible === false) return parent;
    const hidden = this.hiddenGroup(value);
    if (hidden && !this.retainHiddenLayers) return false;
    const group = this.file.resolveOcg(value, this.ocgByDict);
    if (group) {
      if (this.discoveredLayers.get(group.name) !== group) {
        group.name = this.claimLayerName(group.name);
        group.visible = !hidden;
        this.discoveredLayers.set(group.name, group);
      }
      return group.name;
    }
    if (!hidden) return null;
    // Editable Illustrator imports retain hidden paths without switching off a member layer.
    if (!this.hiddenMembershipLayer) {
      const name = this.claimLayerName('PDF_Hidden');
      this.discoveredLayers.set(name, { name, visible: false });
      this.hiddenMembershipLayer = name;
    }
    return this.hiddenMembershipLayer;
  }

  private pushEntity(ent: CadEntity): void {
    this.file.remainingEntities--;
    if (this.file.remainingEntities < 0) {
      if (this.file.underlay) throw new Error(`PDF underlay geometry exceeds entity budget (${MAX_UNDERLAY_TOTAL_ENTITIES}).`);
      throw new Error(VECTOR_COUNT_ERROR);
    }
    if (!this.file.underlay) this.file.remainingOps += VECTOR_TOKENS_PER_ENTITY;
    // Geometry between two text pieces ends the line they could have formed.
    if (ent.type !== 'text') {
      this.lineTail = null;
      if (ent.type === 'line') {
        this.dividerSegments.push({ page: this.page, p1: ent.p1, p2: ent.p2 });
      } else if (ent.type === 'polyline' && ent.vertices.length >= 2) {
        const vs = ent.vertices;
        const count = ent.closed ? vs.length : vs.length - 1;
        for (let i = 0; i < count; i++) {
          if (vs[i].bulge) continue;
          this.dividerSegments.push({ page: this.page, p1: vs[i], p2: vs[(i + 1) % vs.length] });
        }
      }
    }
    // Keep white components unless the next paint is text inside a white box.
    const last = this.entities[this.entities.length - 1];
    if (ent.type === 'text' && last?.type === 'hatch' && last.color === '#ffffff' &&
        isAxisAlignedRectLoop(last.loops) && pointInPolygon(ent.position, last.loops[0])) {
      this.entities.pop();
      this.fills.backgrounds++;
      this.fills.imported--;
    }
    this.entities.push(ent);
  }

  /**
   * Remembers a text piece for joining pieces into words and lines: with where its last glyph ends, or, when that is
   * unknown (no glyph widths, /ActualText, Desk2D's own pieces), as a text that nothing joins across.
   */
  private recordTextRun(
    entity: PdfTextRun['entity'],
    glyphEnd: Matrix2D | null,
    gs: GraphicsState,
    size: number,
    rotation: number,
    widthFactor: number,
  ): PdfTextRun {
    const run: PdfTextRun = {
      entity,
      page: this.page,
      ...(glyphEnd ? {} : { blocker: true }),
      end: glyphEnd ? matApply(matMultiply(gs.ctm, glyphEnd), { x: 0, y: gs.rise }) : entity.position,
      size,
      capEm: gs.font.capEm,
      rotation,
      widthFactor,
      font: gs.font.name ?? '',
    };
    this.textRuns.push(run);
    return run;
  }

  /** A piece of a TJ that a field gap cut off: a text of its own, in the current state. */
  private showPlainText(text: string, origin: Matrix2D, glyphEnd: Matrix2D | null, gs: GraphicsState, layer: string | null): void {
    const clean = text.replace(/[\x00-\x1f]/g, ' ').trimEnd();
    if (clean.trim() && this.rawTexts.length < 4096) this.rawTexts.push(clean.trim());
    if (!clean.trim() || gs.renderMode === 3) return;
    if ((gs.renderMode === 1 ? gs.strokeAlpha : gs.fillAlpha) <= 1e-3) return;
    const xScale = Math.hypot(origin.a, origin.b);
    if (xScale < 1e-9) return;
    const yScale = Math.abs(origin.a * origin.d - origin.b * origin.c) / xScale;
    const size = Math.abs(gs.fontSize) * yScale;
    if (size < 1e-9) return;
    const widthFactor = (xScale * gs.horizScale) / Math.max(1e-9, yScale);
    const textLayer = layer ?? this.defaultTextLayer;
    const textColor = gs.renderMode === 1 ? gs.strokeColor : gs.fillColor;
    if (layer) this.recordLayerColor(textLayer, textColor);
    const rotation = Math.atan2(origin.b, origin.a);
    const entity = {
      ...this.baseProps(textLayer, textColor),
      type: 'text' as const,
      position: matApply(origin, { x: 0, y: gs.rise }),
      text: clean,
      // The height of the capitals; Chinese, Japanese and Korean: of the characters (as Desk2D draws them).
      height: size * (CJK_TEXT_RE.test(clean) ? CJK_PDF_FACE_EM : gs.font.capEm),
      rotation,
      align: 'left' as const,
      fontFamily: gs.font.family,
      bold: gs.font.bold,
      italic: gs.font.italic,
      ...(Math.abs(widthFactor - 1) > 0.02 ? { widthFactor } : {}),
    };
    this.pushEntity(entity);
    this.recordTextRun(entity, glyphEnd, gs, size, rotation, widthFactor);
    this.lineTail = null;
  }

  private recordLayerColor(layerName: string, hexColor: string): void {
    const info = this.discoveredLayers.get(layerName);
    if (info && !info.color) {
      info.color = cadColor(hexColor);
    }
  }

  private baseProps(layer: string, color: string): BaseEntityStyle {
    return {
      id: createId(),
      layer,
      color: cadColor(color),
      linetype: 'CONTINUOUS' as LinetypeName,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };
  }

  private paint(
    paths: VectorSubPath[],
    gs: GraphicsState,
    stroke: boolean,
    fill: boolean,
    closeAll: boolean,
    layerOverride: string | null,
    fillRule: 'nonzero' | 'evenodd' = 'nonzero',
  ): void {
    // Explicit masks get their own bbox, even when it has the same extents.
    const clipBB = gs.clipBBox;
    const clipPolys = clipBB && clipBB === this.artboard && pathsInsidePage(paths, clipBB) ? null : gs.clipPolygons;
    if (fill && !this.outlinesOnly) {
      if (gs.fillAlpha <= 1e-3) this.fills.skipped++;
      else if (gs.patternFill) this.fills.gradients++;
      else if (clipPolys?.length !== 0) {
        const raw: Point2D[][] = [];
        let count = 0;
        for (const path of paths) {
          const points = fillBoundary(path, Math.min(0.005, this.curveToleranceMm));
          if (points.length < 3) continue;
          count += points.length;
          if (count >= MAX_CLIP_VERTICES || raw.length >= 256) break;
          raw.push(points);
        }
        const loops = count >= MAX_CLIP_VERTICES || raw.length >= 256 ? null : paintedLoops(raw, fillRule, clipPolys);
        if (!loops) this.fills.skipped++;
        else if (loops.length) {
          if (!stroke && gs.fillColor === '#ffffff' && isTrivialArtboardClip(loops, this.artboard)) {
            this.fills.backgrounds++;
          } else {
            const layer = layerOverride ?? this.defaultGeometryLayer;
            if (layerOverride) this.recordLayerColor(layer, gs.fillColor);
            this.pushEntity({ ...this.baseProps(layer, gs.fillColor), ...solid(loops, gs.fillColor, gs.fillAlpha, 0.0004),
              ...(stroke && gs.strokeAlpha > 1e-3 ? { importedWithStroke: true } : {}) });
            this.fills.imported++;
          }
        }
      }
      // Only B/B*/b/b* also stroke. f never draws a line, and B never
      // strokes the implicit closing edge or the boundary of the clip.
      fill = false;
    }
    const effStroke = stroke && gs.strokeAlpha > 1e-3;
    // White fill-only (or Illustrator's default white fill + colored stroke) is background/opaque fill, not cut area
    const effFill = fill && gs.fillAlpha > 1e-3 && gs.fillColor !== '#ffffff';
    if (!effStroke && !effFill) return;

    const color = effStroke ? gs.strokeColor : gs.fillColor;

    // gs.ctm already includes PT_TO_MM * userUnit, so det-scale converts PDF user units directly to mm
    const scaleMm = Math.sqrt(Math.abs(gs.ctm.a * gs.ctm.d - gs.ctm.b * gs.ctm.c));
    const widthMm = effStroke ? Math.round(gs.lineWidth * scaleMm * 100) / 100 : 0;
    const targetLayer = layerOverride ?? this.defaultGeometryLayer;
    if (layerOverride) this.recordLayerColor(layerOverride, color);

    // Empty active clip (e.g. disjoint nested clipping masks): suppress all painting until Q restores state.
    if (clipPolys !== null && (clipPolys.length === 0 || !clipBB)) return;

    const makeBase = (): BaseEntityStyle => ({
      ...this.baseProps(targetLayer, color),
      ...(effStroke && gs.strokeAlpha < 1 ? { transparency: Math.min(0.9, 1 - gs.strokeAlpha) } : {}),
      linetype: effStroke ? linetypeFromDash(gs.dash) : ('CONTINUOUS' as LinetypeName),
      lineweight: widthMm > 0 ? widthMm : -1,
    });

    // Filled (or fill+stroke) compound path under an active clip: normalize with the operator's fillRule (`f` nonzero vs `f*` even-odd)
    // and clip as a unified region so holes, winding multiplicity, and enclosed clip holes are exact.
    const filledHandled = new Set<number>();
    const filledVerifiedInside = new Set<number>();
    const strokeFallbackIndices = new Set<number>();
    const pathHasArea = effFill ? paths.map((p) => subPathHasNonDegenerateArea(p, fillRule)) : [];
    if (clipPolys && clipPolys.length > 0 && clipBB && effFill) {
      const rawLoops: Point2D[][] = [];
      const filledPathIndices: number[] = [];
      let allInsideAndDisjoint = true;
      let anyBBoxHit = false;
      for (let pi = 0; pi < paths.length; pi++) {
        if (!pathHasArea[pi]) continue;
        const path = paths[pi];
        const sampled = subPathToNonFlatSampledPoints(path, this.curveToleranceMm);
        const sbb = ptsBBox(sampled);
        if (!sbb || sampled.length < 3 || !loopHasNonDegenerateSpan(sampled)) continue;
        rawLoops.push(sampled);
        filledPathIndices.push(pi);
        if (sbb.maxX < clipBB.minX - 1e-4 || sbb.minX > clipBB.maxX + 1e-4 || sbb.maxY < clipBB.minY - 1e-4 || sbb.minY > clipBB.maxY + 1e-4) {
          allInsideAndDisjoint = false;
          continue;
        }
        anyBBoxHit = true;
      }
      if (rawLoops.length > 0) {
        if (!anyBBoxHit) {
          for (const pi of filledPathIndices) filledHandled.add(pi);
          if (!effStroke || filledHandled.size === paths.length) return;
        } else {
          const subjectLoops = normalizeClipLoops(rawLoops, fillRule);
          if (subjectLoops.length === 0) {
            // For fill+stroke (`B`), if opposing windings cancelled the fill to empty, route those subpaths
            // to the stroke-clipping pass WITHOUT inventing closing edges on open strokes!
            if (effStroke) {
              for (const pi of filledPathIndices) strokeFallbackIndices.add(pi);
            } else {
              for (const pi of filledPathIndices) filledHandled.add(pi);
              if (filledHandled.size === paths.length) return;
            }
          } else {
            // Compare sorted per-loop signatures (area + bbox) instead of sum of areas so colliding
            // area sums (e.g. overlapping C-shapes forming an O-ring) never bypass normalization!
            const loopsMatchExact = (a: readonly Point2D[][], b: readonly Point2D[][]): boolean => {
              if (a.length !== b.length) return false;
              const sig = (ls: readonly Point2D[][]) =>
                ls
                  .map((l) => {
                    const bb = ptsBBox(l);
                    return [Math.abs(polygonSignedArea(l)), bb?.minX ?? 0, bb?.minY ?? 0, bb?.maxX ?? 0, bb?.maxY ?? 0];
                  })
                  .sort((u, v) => u[0] - v[0] || u[1] - v[1] || u[2] - v[2]);
              const sa = sig(a);
              const sb = sig(b);
              for (let k = 0; k < sa.length; k++) {
                for (let c = 0; c < 5; c++) {
                  if (Math.abs(sa[k][c] - sb[k][c]) > 1e-3) return false;
                }
              }
              return true;
            };
            if (!loopsMatchExact(subjectLoops, rawLoops) || rawLoops.some((l) => loopHasSelfIntersection(l))) {
              allInsideAndDisjoint = false;
            }
            if (allInsideAndDisjoint) {
              for (const sampled of subjectLoops) {
                for (let i = 0; i < sampled.length; i++) {
                  if (!pointInLoopsEvenOdd(sampled[i], clipPolys)) {
                    allInsideAndDisjoint = false;
                    break;
                  }
                }
                if (!allInsideAndDisjoint) break;
                for (let i = 0; i < sampled.length; i++) {
                  if (segCrossesAnyClipEdge(sampled[i], sampled[(i + 1) % sampled.length], clipPolys)) {
                    allInsideAndDisjoint = false;
                    break;
                  }
                }
                if (!allInsideAndDisjoint) break;
              }
            }
            // Also verify no clip boundary loop (e.g. inner hole of an even-odd mask) lies enclosed inside the filled subject!
            if (allInsideAndDisjoint && subjectLoops.length > 0) {
              for (const cp of clipPolys) {
                if (cp.length > 0 && pointInLoopsEvenOdd(cp[0], subjectLoops)) {
                  allInsideAndDisjoint = false;
                  break;
                }
              }
            }
            if (!allInsideAndDisjoint) {
              const clippedLoops = booleanLoops2D(subjectLoops, clipPolys, 'intersect');
              const emittedLoops: Point2D[][] = [];
              for (const loop of clippedLoops) {
                if (loop.length < 3) continue;
                emittedLoops.push(loop);
                this.pushEntity({
                  ...makeBase(),
                  type: 'polyline',
                  vertices: loop.map((p) => ({ x: p.x, y: p.y })),
                  closed: true,
                });
              }
              // For fill+stroke (`B`/`B*`), check EACH filled subpath individually using exact 1D interval coverage:
              // if ANY inside-clip stroked span is NOT fully covered by `emittedLoops` (e.g. partial fill
              // cancellation, midpoint touching an emitted edge, or sub-micron curve), route it to the
              // stroke-clipping pass as a stroke fallback (without inventing closing edges)!
              const isSegCoveredByLoops = (p: Point2D, q: Point2D, loops: readonly Point2D[][], tol = 1e-3): boolean => {
                const segLen = Math.hypot(q.x - p.x, q.y - p.y);
                if (segLen <= 1e-5) {
                  for (const loop of loops) {
                    for (let i = 0; i < loop.length; i++) {
                      if (pointToSegmentDistSq(p, loop[i], loop[(i + 1) % loop.length]) <= tol * tol) return true;
                    }
                  }
                  return false;
                }
                const ux = (q.x - p.x) / segLen;
                const uy = (q.y - p.y) / segLen;
                const intervals: Array<[number, number]> = [];
                for (const loop of loops) {
                  for (let i = 0; i < loop.length; i++) {
                    const e1 = loop[i];
                    const e2 = loop[(i + 1) % loop.length];
                    const d1x = e1.x - p.x;
                    const d1y = e1.y - p.y;
                    const d2x = e2.x - p.x;
                    const d2y = e2.y - p.y;
                    const s1 = d1x * ux + d1y * uy;
                    const perp1 = -d1x * uy + d1y * ux;
                    const s2 = d2x * ux + d2y * uy;
                    const perp2 = -d2x * uy + d2y * ux;
                    if ((perp1 > tol && perp2 > tol) || (perp1 < -tol && perp2 < -tol)) continue;
                    let tMin = 0;
                    let tMax = 1;
                    const dPerp = perp2 - perp1;
                    if (Math.abs(dPerp) > 1e-12) {
                      let ta = (-tol - perp1) / dPerp;
                      let tb = (tol - perp1) / dPerp;
                      if (ta > tb) {
                        const tmp = ta;
                        ta = tb;
                        tb = tmp;
                      }
                      tMin = Math.max(tMin, ta);
                      tMax = Math.min(tMax, tb);
                      if (tMin > tMax + 1e-12) continue;
                    }
                    const sA = s1 + (s2 - s1) * tMin;
                    const sB = s1 + (s2 - s1) * tMax;
                    const lo = Math.max(0, Math.min(sA, sB) - tol);
                    const hi = Math.min(segLen, Math.max(sA, sB) + tol);
                    if (hi > lo) intervals.push([lo, hi]);
                  }
                }
                if (intervals.length === 0) return false;
                intervals.sort((a, b) => a[0] - b[0]);
                let covered = 0;
                for (const [lo, hi] of intervals) {
                  if (lo > covered + 1e-4) return false;
                  if (hi > covered) covered = hi;
                  if (covered >= segLen - 1e-4) return true;
                }
                return covered >= segLen - 1e-4;
              };
              for (let idx = 0; idx < filledPathIndices.length; idx++) {
                const pi = filledPathIndices[idx];
                if (!effStroke) {
                  filledHandled.add(pi);
                  continue;
                }
                if (emittedLoops.length === 0) {
                  strokeFallbackIndices.add(pi);
                  continue;
                }
                const pts = rawLoops[idx];
                const sp = paths[pi];
                const spClosed = sp.closed || closeAll || subPathClosesByEndpoint(sp);
                const spChain =
                  spClosed && pts.length >= 2 && !samePoint(pts[0], pts[pts.length - 1], 1e-5)
                    ? [...pts, pts[0]]
                    : pts;
                const clippedStrokeChains = spChain.length >= 2 ? clipOpenPolylineToLoops(spChain, clipPolys) : [];
                let hasUncoveredInClip = false;
                for (const chain of clippedStrokeChains) {
                  for (let k = 0; k < chain.length - 1; k++) {
                    if (!isSegCoveredByLoops(chain[k], chain[k + 1], emittedLoops)) {
                      hasUncoveredInClip = true;
                      break;
                    }
                  }
                  if (hasUncoveredInClip) break;
                }
                if (hasUncoveredInClip) strokeFallbackIndices.add(pi);
                else filledHandled.add(pi);
              }
              if (!effStroke || filledHandled.size === paths.length) return;
            } else {
              for (const pi of filledPathIndices) filledVerifiedInside.add(pi);
            }
          }
        }
      } else if (!effStroke) {
        return;
      }
      // Strictly inside clip with no enclosed clip holes (or remaining open/fallback `B` stroke subpaths): fall through!
    }

    for (let pi = 0; pi < paths.length; pi++) {
      if (filledHandled.has(pi)) continue;
      const path = paths[pi];
      const hasArea = pathHasArea[pi];
      // Invisible zero-area fill-only subpath (`f`/`f*` with no stroke): contributes no geometry!
      if (effFill && !effStroke && !hasArea) continue;
      if (clipPolys && clipPolys.length > 0 && clipBB) {
        if (filledVerifiedInside.has(pi) || (gs.hasFormClip && effStroke && insideFormClip(path, clipPolys))) {
          // The fill or the complete stroke is inside the clip. Keep its native curves.
        } else if (!effStroke) {
          // Unverified fill-only subpath under an active clip must never bypass clipping!
          continue;
        } else {
          // Stroke-only (or open/unverified `B` subpath) under active clip: clip centerline as open chain(s)
          // (with wraparound when closed, including explicit `l`-closed paths whose duplicate end vertex was stripped!),
          // NEVER area-intersecting with the clip mask (which would invent fake strokes along the mask border).
          // A stroke can be longer than a mask. Never clip a truncated prefix or
          // let the unseen tail pass through as part of a supposedly inside path.
          const sampled = subPathToSampledPoints(path, this.curveToleranceMm, MAX_PATH_VERTICES + 2);
          if (sampled.length > MAX_PATH_VERTICES) throw new Error('PDF stroke exceeds the clipping vertex limit.');
          const sbb = ptsBBox(sampled);
          if (!sbb) continue;
          if (sbb.maxX < clipBB.minX - 1e-4 || sbb.minX > clipBB.maxX + 1e-4 || sbb.maxY < clipBB.minY - 1e-4 || sbb.minY > clipBB.maxY + 1e-4) {
            continue;
          }
          const isClosed =
            path.closed ||
            closeAll ||
            subPathClosesByEndpoint(path) ||
            (sampled.length >= 3 && samePoint(sampled[0], sampled[sampled.length - 1], 1e-3));
          const chainPts =
            isClosed && sampled.length >= 2 && !samePoint(sampled[0], sampled[sampled.length - 1], 1e-5)
              ? [...sampled, sampled[0]]
              : sampled;
          let needsClip = false;
          for (let i = 0; i < chainPts.length; i++) {
            if (!strokeInside(chainPts[i], clipPolys)) {
              needsClip = true;
              break;
            }
          }
          // The initial page rectangle is convex. A chord between two visible
          // points stays visible, even when it touches the edge at an endpoint.
          if (!needsClip && clipBB !== this.artboard) {
            for (let i = 0; i < chainPts.length - 1; i++) {
              if (segCrossesAnyClipEdge(chainPts[i], chainPts[i + 1], clipPolys)) {
                needsClip = true;
                break;
              }
            }
          }
          if (needsClip) {
            if (chainPts.length >= 2) {
              const clippedChains = clipOpenPolylineToLoops(chainPts, clipPolys);
              // If a closed stroked path starts inside the clip mask, stitch wraparound tail + head into 1 continuous chain!
              if (isClosed && clippedChains.length >= 2) {
                const first = clippedChains[0];
                const last = clippedChains[clippedChains.length - 1];
                if (samePoint(last[last.length - 1], first[0], 1e-4)) {
                  clippedChains[0] = [...last.slice(0, -1), ...first];
                  clippedChains.pop();
                }
              }
              for (const chain of clippedChains) {
                if (chain.length === 2) {
                  this.pushEntity({ ...makeBase(), type: 'line', p1: chain[0], p2: chain[1] });
                } else if (chain.length > 2) {
                  const chainClosed = chain.length >= 4 && samePoint(chain[0], chain[chain.length - 1], 1e-4);
                  const verts = chainClosed ? chain.slice(0, -1) : chain;
                  this.pushEntity({
                    ...makeBase(),
                    type: 'polyline',
                    vertices: verts.map((p) => ({ x: p.x, y: p.y })),
                    closed: chainClosed,
                  });
                }
              }
            }
            continue;
          }
        }
      }

      // Never let a degenerate zero-area fill or a cancelled-fill stroke fallback force `closed: true`
      // on an open stroke — while preserving real shallow filled curves (`hasArea === true`)!
      const closeForFill = effFill && hasArea && !strokeFallbackIndices.has(pi);
      const ent = convertSubPathToCadEntity(path, makeBase(), closeAll || closeForFill, {
        curveToleranceMm: this.curveToleranceMm,
        recognizeArcsAndCircles: this.recognizeArcsAndCircles,
      });
      if (ent) this.pushEntity(ent);
    }
  }

  private async font(resources: PdfDict | undefined, name: string): Promise<PdfFont> {
    const dict = this.file.dictOf(this.file.dictOf(resources?.get('Font'))?.get(name));
    if (!dict) return DEFAULT_FONT;
    let font = this.fonts.get(dict);
    if (!font) {
      font = await loadFont(this.file, dict);
      this.fonts.set(dict, font);
    }
    return font;
  }

  async run(
    content: string,
    resources: PdfDict | undefined,
    initial: GraphicsState,
    depth = 0,
    artboardBBox: SimpleBBox | null = null,
  ): Promise<void> {
    let gs: GraphicsState = { ...initial };
    const stack: GraphicsState[] = [];
    const mcStack: Array<string | null> = [];
    // Depth of the outermost hidden group. Nested visible groups cannot unhide it.
    let hiddenDepth = 0;
    // Marked content with /ActualText (one entry per BMC/BDC). Desk2D's PDF writes scripts without a PDF font
    // (Cyrillic, Arabic, Hebrew, Indic, Thai) as invisible text in such a span and draws the letters as strokes,
    // and accented Greek as a visible base letter with the accent drawn as a stroke. Only those strokes are letters.
    // Paths painted before the span's text is known wait in `held`; every other path in a span is real geometry.
    type HeldPaint = { paths: VectorSubPath[]; gs: GraphicsState; stroke: boolean; fill: boolean; close: boolean; layer: string | null; fillRule: 'nonzero' | 'evenodd' };
    type ActualSpan = { text: string; emitted: boolean; strokes: 'unknown' | 'letters' | 'geometry'; held: HeldPaint[] };
    const spanStack: Array<ActualSpan | null> = [];
    const actualSpan = () => {
      for (let i = spanStack.length - 1; i >= 0; i--) if (spanStack[i]) return spanStack[i];
      return null;
    };
    const settleSpan = (span: ActualSpan, strokes: 'letters' | 'geometry') => {
      if (span.strokes !== 'unknown') return;
      span.strokes = strokes;
      if (strokes === 'letters') this.fills.glyphs += span.held.filter(h => h.fill).length;
      if (strokes === 'geometry') for (const h of span.held) this.paint(h.paths, h.gs, h.stroke, h.fill, h.close, h.layer, h.fillRule);
      span.held = [];
    };
    // The current BT object, for Desk2D's accent strokes drawn right after its ET. `cursor` is the text-space
    // advance from the BT's first piece by the standard Helvetica widths; `broken` once anything repositions it.
    type BtState = { seq: number; origin: Matrix2D | null; font: PdfFont | null; fontSize: number; horizScale: number; cursor: number; zones: Array<readonly [number, number]>; moved: boolean; broken: boolean };
    let btSeq = 0;
    const newBt = (): BtState => ({ seq: ++btSeq, origin: null, font: null, fontSize: 0, horizScale: 1, cursor: 0, zones: [], moved: false, broken: false });
    let bt = newBt();
    let pendingOverlay: WriterAccentOverlay | null = null;
    this.lineTail = null;
    const lexer = new PdfLexer(content);
    let operands: PdfValue[] = [];

    let paths: VectorSubPath[] = [];
    let current: VectorSubPath | null = null;
    let cursor: Point2D = { x: 0, y: 0 }; // user space
    let start: Point2D = { x: 0, y: 0 };
    let pendingClip: 'nonzero' | 'evenodd' | null = null;

    let textMatrix = matIdentity();
    let lineMatrix = matIdentity();

    const activeLayer = (): string | null => {
      for (let i = mcStack.length - 1; i >= 0; i--) {
        if (mcStack[i]) return mcStack[i];
      }
      return gs.activeLayer;
    };

    const nums = () => operands.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const world = (p: Point2D) => matApply(gs.ctm, p);

    const moveTo = (p: Point2D) => {
      cursor = p;
      start = p;
      current = { segments: [], closed: false };
      paths.push(current);
    };
    const ensurePath = (): VectorSubPath => {
      if (!current) moveTo(cursor);
      return current!;
    };
    const lineTo = (p: Point2D) => {
      const path = ensurePath();
      const w0 = world(cursor);
      const w1 = world(p);
      path.segments.push({ kind: 'line', p0: w0, p1: w1 });
      cursor = p;
    };
    const curveTo = (c1: Point2D, c2: Point2D, end: Point2D) => {
      const path = ensurePath();
      path.segments.push({
        kind: 'cubic',
        p0: world(cursor),
        p1: world(c1),
        p2: world(c2),
        p3: world(end),
      });
      cursor = end;
    };
    const closePath = () => {
      if (current) {
        current.closed = true;
        current = null;
        cursor = start;
      }
    };
    const endPath = (stroke: boolean, fill: boolean, close = false, fillRule: 'nonzero' | 'evenodd' = 'nonzero') => {
      // Suppress paint only. Graphics-state changes, including clipping, still apply.
      if (hiddenDepth) stroke = fill = false;
      // Accent strokes Desk2D drew after the ET of a BT with accented letters, each on its own letter: part of the text.
      const overlay = pendingOverlay;
      pendingOverlay = null;
      if (overlay && stroke && !fill && pendingClip === null && gs.dash.length === 0 && isWriterAccentOverlay(paths, gs.ctm, overlay)) {
        paths = [];
        current = null;
        return;
      }
      // The drawn letters and accents of a span whose text was imported from its /ActualText are not geometry.
      const span = pendingClip === null ? actualSpan() : null;
      if (span && span.strokes !== 'geometry') {
        if (span.strokes === 'letters' && fill) this.fills.glyphs++;
        if (span.strokes === 'unknown' && (stroke || fill)) span.held.push({ paths, gs: { ...gs }, stroke, fill, close, layer: activeLayer(), fillRule });
        paths = [];
        current = null;
        return;
      }
      if (stroke || fill) this.paint(paths, gs, stroke, fill, close, activeLayer(), fillRule);
      if (pendingClip !== null && paths.length > 0) {
        const nextLoops: Point2D[][] = [];
        for (const p of paths) {
          const pts = subPathToSampledPoints(p, Math.max(this.curveToleranceMm, 0.05));
          // Use non-collinear span check (NOT algebraic signed area!) so self-intersecting bowties (signed area = 0) survive!
          if (loopHasNonDegenerateSpan(pts)) nextLoops.push(pts);
        }
        // Real Illustrator clipping masks are either inside a `q ... Q` graphics group (`stack.length > 0`),
        // inside a Form XObject (`depth > 0`), or non-rectangular shapes; top-level rectangular `re W n` are page/bleed boxes.
        const isScopedMask = !this.outlinesOnly || stack.length > 0 || depth > 0 || (nextLoops.length > 0 && !isAxisAlignedRectLoop(nextLoops));
        if (isScopedMask) {
          if (nextLoops.length === 0) {
            // Explicitly applied degenerate clip with zero filled area (e.g. single line or zero-width rect) -> empty clip!
            gs.clipPolygons = [];
            gs.clipBBox = null;
          } else if (!this.outlinesOnly || !isTrivialArtboardClip(nextLoops, artboardBBox)) {
            if (gs.clipPolygons !== null && gs.clipPolygons.length === 0) {
              // Already empty clip intersection: stays empty until Q restores graphics state.
              gs.clipPolygons = [];
              gs.clipBBox = null;
            } else {
              const normalized = normalizeClipLoops(nextLoops, pendingClip);
              const combined =
                gs.clipPolygons !== null
                  ? booleanLoops2D(gs.clipPolygons, normalized, 'intersect')
                  : normalized;
              if (totalLoopVertices(combined) <= MAX_CLIP_VERTICES * 4) {
                gs.clipPolygons = combined;
                gs.clipBBox = loopsBBox(combined);
              }
            }
          }
        }
      }
      pendingClip = null;
      paths = [];
      current = null;
    };

    const nextLine = (tx: number, ty: number) => {
      lineMatrix = matMultiply(lineMatrix, { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty });
      textMatrix = lineMatrix;
    };

    const advance = (tx: number) => {
      textMatrix = matMultiply(textMatrix, { a: 1, b: 0, c: 0, d: 1, e: tx, f: 0 });
    };

    const showText = (items: PdfValue[]) => {
      let text = '';
      let origin: Matrix2D | null = null;
      const span = actualSpan();
      pendingOverlay = null;
      // Advance by the standard Helvetica widths (Desk2D's writer measures with them; the font has no /Widths).
      const helvetica = gs.font.standardHelvetica === true;
      // Plain text in a font with known widths (including PDF Standard-14 fonts): where its last glyph ends is known.
      const plain = !span && gs.font.widthsKnown === true;
      /** Text matrix at the end of the last visible glyph. */
      let glyphEnd: Matrix2D | null = null;
      /** Pieces of one TJ cut at a field gap, shown as texts of their own. */
      const splits: Array<{ text: string; origin: Matrix2D; end: Matrix2D | null }> = [];
      let writerAdvance = 0;
      for (const item of items) {
        if (typeof item === 'number') {
          writerAdvance += (-item / 1000) * gs.fontSize * gs.horizScale;
          advance((-item / 1000) * gs.fontSize * gs.horizScale);
          // A gap of more than an em inside one TJ is the next column or field, not a word space.
          if (plain && item < -TJ_FIELD_GAP && origin && text.trim()) {
            splits.push({ text, origin, end: glyphEnd });
            text = '';
            origin = null;
            glyphEnd = null;
            continue;
          }
          // A wide kerning gap stands in for a word space
          if (item < -180 && text && !text.endsWith(' ')) {
            this.file.chargeTextChars(1);
            text += ' ';
          }
          continue;
        }
        if (!(item instanceof PdfString)) continue;
        if (!origin) origin = matMultiply(gs.ctm, textMatrix);
        const step = gs.font.codeBytes;
        for (let i = 0; i + step <= item.value.length; i += step) {
          const code = stringCode(item.value.slice(i, i + step));
          const decodedChar = gs.font.decode(code);
          this.file.chargeTextChars(decodedChar.length);
          text += decodedChar;
          const spacing = gs.charSpacing + (step === 1 && code === 32 ? gs.wordSpacing : 0);
          if (helvetica) writerAdvance += (helveticaAdvanceEm(decodedChar, gs.font.bold) * gs.fontSize + spacing) * gs.horizScale;
          if (plain && decodedChar.trim()) {
            glyphEnd = matMultiply(textMatrix, { a: 1, b: 0, c: 0, d: 1, e: (gs.font.width(code) / 1000) * gs.fontSize * gs.horizScale, f: 0 });
          }
          advance(((gs.font.width(code) / 1000) * gs.fontSize + spacing) * gs.horizScale);
        }
      }

      // Hidden text still advances the text matrix, but cannot supply labels or scale hints.
      if (hiddenDepth) {
        this.lineTail = null;
        bt.broken = true;
        return;
      }
      for (const piece of splits) this.showPlainText(piece.text, piece.origin, piece.end, gs, activeLayer());

      let fromSpan = false;
      let spanLetters = false;
      let repeated = false;
      if (span) {
        const shown = text.replace(/[\x00-\x1f\uFFFD]/g, '').trim();
        // Invisible text (Desk2D's scripts drawn as strokes) and a visible base letter whose accent Desk2D drew
        // (έ shown as ε) take the span's /ActualText, once. So does a visible run the font cannot decode.
        // Any other visible text keeps its own decoding, and the span's paths stay geometry.
        const letters = gs.renderMode === 3 || (shown !== '' && text !== span.text && writerBaseLetters(span.text) === text);
        settleSpan(span, letters ? 'letters' : 'geometry');
        spanLetters = letters && shown !== '';
        if (letters || shown === '') {
          if (span.emitted) repeated = true;
          else {
            span.emitted = true;
            this.file.chargeTextChars(span.text.length);
            text = span.text;
            fromSpan = gs.renderMode === 3;
          }
        }
      }

      // Desk2D's writer pieces in the standard Helvetica: where this one starts in its BT, and the accented letters.
      const writerPiece = helvetica && origin !== null;
      let btCursorBefore = Number.NaN;
      if (writerPiece) {
        if (bt.origin === null && !bt.moved) {
          bt.origin = origin;
          bt.font = gs.font;
          bt.fontSize = gs.fontSize;
          bt.horizScale = gs.horizScale;
        } else if (bt.origin === null || bt.moved || bt.font !== gs.font || bt.fontSize !== gs.fontSize || bt.horizScale !== gs.horizScale) {
          bt.broken = true;
        }
        if (gs.charSpacing !== 0 || gs.wordSpacing !== 0 || gs.rise !== 0) bt.broken = true;
        btCursorBefore = bt.cursor;
        const em = Math.abs(bt.fontSize * bt.horizScale);
        if (spanLetters && gs.renderMode !== 3 && !bt.broken && em > 1e-9) bt.zones.push([bt.cursor / em, (bt.cursor + writerAdvance) / em]);
        bt.cursor += writerAdvance;
      } else if (bt.origin !== null) {
        bt.broken = true;
      }
      if (repeated) return;

      const raw = text.replace(/[\x00-\x1f]/g, ' ');
      const clean = raw.trimEnd();
      if (clean.trim() && this.rawTexts.length < 4096) {
        this.rawTexts.push(clean.trim());
      }
      const tail = this.lineTail;
      // A Desk2D piece that continues the previous one in the same BT, with nothing shown in between.
      const sameBt = writerPiece && !bt.broken && tail !== null && tail.btSeq === bt.seq && tail.btCursor === btCursorBefore && tail.font === gs.font;
      if (!clean.trim() && origin && sameBt && tail && raw) {
        // The spaces between the letters of a Desk2D line keep their place.
        tail.raw += raw;
        tail.advance += writerAdvance;
        tail.btCursor = bt.cursor;
        return;
      }
      // Render mode 3 is invisible text (e.g. OCR layers)
      if (!origin || !clean.trim() || (gs.renderMode === 3 && !fromSpan)) return;
      const textAlpha = gs.renderMode === 1 ? gs.strokeAlpha : gs.fillAlpha;
      if (textAlpha <= 1e-3) return;

      const xScale = Math.hypot(origin.a, origin.b);
      if (xScale < 1e-9) return;
      const yScale = Math.abs(origin.a * origin.d - origin.b * origin.c) / xScale;
      const size = Math.abs(gs.fontSize) * yScale;
      if (size < 1e-9) return;
      const position = matApply(origin, { x: 0, y: gs.rise });
      // A span's invisible run is stretched to the drawn letters; the text itself is not.
      const widthFactor = (xScale * (fromSpan ? 1 : gs.horizScale)) / Math.max(1e-9, yScale);

      const textLayer = activeLayer() ?? this.defaultTextLayer;
      const textColor = gs.renderMode === 1 || (fromSpan && gs.renderMode === 3) ? gs.strokeColor : gs.fillColor;
      if (activeLayer()) this.recordLayerColor(textLayer, textColor);
      const rotation = Math.atan2(origin.b, origin.a);
      const widthKnown = !fromSpan;
      // An anchor run at Desk2D's 20 % Tz minimum is wider than its drawn letters: the next piece may start inside it.
      const slack = fromSpan && Math.abs(gs.horizScale - 0.2) < 1e-3 ? Math.abs(writerAdvance) * xScale : 0;

      if (writerPiece && tail && (tail.span || spanLetters) && tail.layer === textLayer && tail.color === textColor &&
        (!tail.widthKnown || !widthKnown || tail.bold === gs.font.bold) &&
        Math.abs(tail.size - size) <= 1e-4 * size && Math.abs(Math.atan2(Math.sin(tail.rotation - rotation), Math.cos(tail.rotation - rotation))) <= 1e-3 &&
        (!tail.widthKnown || !widthKnown || Math.abs(tail.widthFactor - widthFactor) <= 0.01)) {
        let joins = sameBt;
        if (!joins && tail.btSeq !== bt.seq) {
          // The next BT of the same line starts exactly where the previous piece ended.
          const end = matApply(tail.origin, { x: tail.advance, y: tail.rise });
          const ux = Math.cos(rotation);
          const uy = Math.sin(rotation);
          const dx = position.x - end.x;
          const dy = position.y - end.y;
          const along = dx * ux + dy * uy;
          const across = -dx * uy + dy * ux;
          const tol = Math.max(0.01, 0.005 * size);
          joins = Math.abs(across) <= tol && along <= tol && along >= -(tail.slack + tol);
        }
        if (joins) {
          tail.run.blocker = true;
          tail.raw += raw;
          tail.entity.text = tail.raw.replace(/[\x00-\x1f]/g, ' ').trimEnd();
          // A Chinese, Japanese or Korean piece makes it a CJK text, drawn at the height of its characters.
          if (CJK_TEXT_RE.test(tail.entity.text)) tail.entity.height = tail.size * CJK_PDF_FACE_EM;
          tail.span = tail.span || spanLetters;
          if (!tail.widthKnown && widthKnown) {
            tail.widthKnown = true;
            tail.widthFactor = widthFactor;
            tail.bold = gs.font.bold;
            tail.entity.bold = gs.font.bold;
            if (Math.abs(widthFactor - 1) > 0.02) tail.entity.widthFactor = widthFactor;
          }
          if (!sameBt) {
            tail.origin = origin;
            tail.advance = 0;
            tail.rise = gs.rise;
            tail.btSeq = bt.seq;
          }
          tail.advance += writerAdvance;
          tail.btCursor = bt.cursor;
          tail.font = gs.font;
          tail.slack = slack;
          return;
        }
      }

      const entity = {
        ...this.baseProps(textLayer, textColor),
        type: 'text' as const,
        position,
        text: clean,
        // The height of the capitals; Chinese, Japanese and Korean: of the characters (as Desk2D draws them).
        height: size * (CJK_TEXT_RE.test(clean) ? CJK_PDF_FACE_EM : gs.font.capEm),
        rotation,
        align: 'left' as const,
        fontFamily: gs.font.family,
        bold: gs.font.bold,
        italic: gs.font.italic,
        ...(Math.abs(widthFactor - 1) > 0.02 ? { widthFactor } : {}),
      };
      this.pushEntity(entity);
      const run = this.recordTextRun(entity, plain ? glyphEnd : null, gs, size, rotation, widthFactor);
      this.lineTail = writerPiece
        ? {
            entity, run, raw, span: spanLetters, layer: textLayer, color: textColor, size, rotation, bold: gs.font.bold, font: gs.font,
            widthKnown, widthFactor, origin, advance: writerAdvance, btSeq: bt.seq, btCursor: bt.cursor, rise: gs.rise, slack,
          }
        : null;
    };

    let token: PdfValue | undefined;
    while ((token = lexer.next()) !== undefined) {
      this.file.remainingOps--;
      if (this.file.remainingOps < 0) {
        throw new Error('PDF content stream exceeds operator safety budget. Export fewer layers or split the drawing.');
      }
      if (!(token instanceof PdfKeyword)) {
        operands.push(token);
        continue;
      }
      const v = nums();
      switch (token.op) {
        case 'q':
          stack.push({ ...gs });
          break;
        case 'Q':
          gs = stack.pop() ?? gs;
          break;
        case 'cm':
          if (v.length >= 6) {
            gs.ctm = matMultiply(gs.ctm, { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] });
          }
          break;
        case 'w':
          gs.lineWidth = v[0] ?? gs.lineWidth;
          break;
        case 'd':
          gs.dash = Array.isArray(operands[0]) ? operands[0].filter((d): d is number => typeof d === 'number') : [];
          break;
        case 'gs': {
          const name = operands[0];
          if (name instanceof PdfName) {
            const gsDict = this.file.dictOf(this.file.dictOf(resources?.get('ExtGState'))?.get(name.name));
            if (gsDict) {
              const ca = this.file.numberOf(gsDict.get('ca'));
              const CA = this.file.numberOf(gsDict.get('CA'));
              const lw = this.file.numberOf(gsDict.get('LW'));
              if (ca !== undefined) gs.fillAlpha = Math.max(0, Math.min(1, ca));
              if (CA !== undefined) gs.strokeAlpha = Math.max(0, Math.min(1, CA));
              if (lw !== undefined && lw >= 0) gs.lineWidth = lw;
            }
          }
          break;
        }

        // Marked content / Optional Content Groups (Illustrator & CAD PDF layers)
        case 'BMC':
          mcStack.push(null);
          spanStack.push(null);
          break;
        case 'BDC': {
          const tag = operands[0];
          const prop = operands[1];
          let pushedLayer: string | null = null;
          if (tag instanceof PdfName && tag.name === 'OC') {
            const propVal =
              prop instanceof PdfName
                ? this.file.dictOf(resources?.get('Properties'))?.get(prop.name)
                : prop;
            const layer = this.optionalLayer(propVal, this.retainHiddenLayers ? activeLayer() : null);
            if (layer === false) {
              if (!hiddenDepth) hiddenDepth = mcStack.length + 1;
            } else pushedLayer = layer;
          }
          mcStack.push(pushedLayer);
          const propDict = prop instanceof PdfName ? this.file.dictOf(this.file.dictOf(resources?.get('Properties'))?.get(prop.name)) : this.file.dictOf(prop);
          const actual = propDict?.get('ActualText');
          spanStack.push(actual instanceof PdfString ? { text: visibleSoftHyphens(decodePdfTextString(actual.value)), emitted: false, strokes: 'unknown', held: [] } : null);
          break;
        }
        case 'EMC':
          if (mcStack.length === hiddenDepth) hiddenDepth = 0;
          if (mcStack.length > 0) mcStack.pop();
          if (spanStack.length > 0) {
            const ended = spanStack.pop();
            if (ended) settleSpan(ended, 'geometry');
          }
          break;

        // Clipping path operators — applied at path termination (`n`, `S`, `f`, etc.); never emit cut lines on `n`
        case 'W':
          pendingClip = 'nonzero';
          break;
        case 'W*':
          pendingClip = 'evenodd';
          break;

        // Path construction
        case 'm':
          if (v.length >= 2) moveTo({ x: v[0], y: v[1] });
          break;
        case 'l':
          if (v.length >= 2) lineTo({ x: v[0], y: v[1] });
          break;
        case 'c':
          if (v.length >= 6) curveTo({ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] });
          break;
        case 'v':
          if (v.length >= 4) curveTo(cursor, { x: v[0], y: v[1] }, { x: v[2], y: v[3] });
          break;
        case 'y':
          if (v.length >= 4) curveTo({ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[2], y: v[3] });
          break;
        case 're':
          if (v.length >= 4) {
            const [x, y, w, h] = v;
            moveTo({ x, y });
            lineTo({ x: x + w, y });
            lineTo({ x: x + w, y: y + h });
            lineTo({ x, y: y + h });
            closePath();
          }
          break;
        case 'h':
          closePath();
          break;

        // Path painting
        case 'S':
          endPath(true, false);
          break;
        case 's':
          endPath(true, false, true);
          break;
        case 'f':
        case 'F':
          endPath(false, true, false, 'nonzero');
          break;
        case 'f*':
          endPath(false, true, false, 'evenodd');
          break;
        case 'B':
          endPath(true, true, false, 'nonzero');
          break;
        case 'B*':
          endPath(true, true, false, 'evenodd');
          break;
        case 'b':
          endPath(true, true, true, 'nonzero');
          break;
        case 'b*':
          endPath(true, true, true, 'evenodd');
          break;
        case 'n':
          endPath(false, false);
          break;

        // Colors & Color Spaces
        case 'CS':
          gs.strokeColorSpace = resolvePdfColorSpace(this.file, resources, operands[0]);
          break;
        case 'sh':
          this.fills.gradients++;
          break;
        case 'cs':
          gs.patternFill = operands[0] instanceof PdfName && operands[0].name === 'Pattern';
          gs.fillColorSpace = resolvePdfColorSpace(this.file, resources, operands[0]);
          break;
        case 'RG':
        case 'G':
        case 'K':
          gs.strokeColorSpace = null;
          gs.strokeColor = componentsToHex(v) ?? gs.strokeColor;
          break;
        case 'SC':
        case 'SCN':
          gs.strokeColor = resolveColorWithSpace(v, gs.strokeColorSpace) ?? gs.strokeColor;
          break;
        case 'rg':
        case 'g':
        case 'k':
          gs.patternFill = false;
          gs.fillColorSpace = null;
          gs.fillColor = componentsToHex(v) ?? gs.fillColor;
          break;
        case 'sc':
        case 'scn':
          if (operands.some(o => o instanceof PdfName)) gs.patternFill = true;
          gs.fillColor = resolveColorWithSpace(v, gs.fillColorSpace) ?? gs.fillColor;
          break;

        // Text
        case 'BT':
          textMatrix = matIdentity();
          lineMatrix = matIdentity();
          bt = newBt();
          pendingOverlay = null;
          break;
        case 'ET':
          pendingOverlay =
            bt.origin && bt.zones.length > 0 && !bt.broken
              ? { space: matMultiply(bt.origin, { a: bt.fontSize * bt.horizScale, b: 0, c: 0, d: bt.fontSize, e: 0, f: 0 }), zones: bt.zones }
              : null;
          break;
        case 'Tf': {
          const name = operands[0];
          if (name instanceof PdfName) gs.font = await this.font(resources, name.name);
          gs.fontSize = v[0] ?? gs.fontSize;
          break;
        }
        case 'Tm':
          if (v.length >= 6) {
            lineMatrix = { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] };
            textMatrix = lineMatrix;
          }
          if (bt.origin) bt.moved = true;
          break;
        case 'Td':
          nextLine(v[0] ?? 0, v[1] ?? 0);
          if (bt.origin) bt.moved = true;
          break;
        case 'TD':
          gs.leading = -(v[1] ?? 0);
          nextLine(v[0] ?? 0, v[1] ?? 0);
          if (bt.origin) bt.moved = true;
          break;
        case 'T*':
          nextLine(0, -gs.leading);
          if (bt.origin) bt.moved = true;
          break;
        case 'TL':
          gs.leading = v[0] ?? 0;
          break;
        case 'Tc':
          gs.charSpacing = v[0] ?? 0;
          break;
        case 'Tw':
          gs.wordSpacing = v[0] ?? 0;
          break;
        case 'Tz':
          gs.horizScale = (v[0] ?? 100) / 100;
          break;
        case 'Ts':
          gs.rise = v[0] ?? 0;
          break;
        case 'Tr':
          gs.renderMode = v[0] ?? 0;
          break;
        case 'Tj':
          showText(operands);
          break;
        case 'TJ':
          if (Array.isArray(operands[0])) showText(operands[0]);
          break;
        case "'":
          nextLine(0, -gs.leading);
          if (bt.origin) bt.moved = true;
          showText(operands);
          break;
        case '"':
          gs.wordSpacing = v[0] ?? 0;
          gs.charSpacing = v[1] ?? 0;
          nextLine(0, -gs.leading);
          if (bt.origin) bt.moved = true;
          showText(operands.slice(2));
          break;

        // External objects & inline images
        case 'Do': {
          const name = operands[0];
          if (hiddenDepth || !(name instanceof PdfName) || depth >= MAX_FORM_DEPTH) break;
          const obj = this.file.object(this.file.dictOf(resources?.get('XObject'))?.get(name.name));
          if (!obj || !(obj.value instanceof Map) || this.file.nameOf(obj.value.get('Subtype')) !== 'Form') break;
          const formLayer = this.optionalLayer(obj.value.get('OC'), activeLayer());
          if (formLayer === false) break;
          const data = await this.file.streamData(obj);
          if (!data) break;
          const m = this.file.arrayOf(obj.value.get('Matrix'))?.map((x) => this.file.numberOf(x) ?? 0);
          const ctm = m && m.length >= 6 ? matMultiply(gs.ctm, { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }) : gs.ctm;
          const formResources = this.file.dictOf(obj.value.get('Resources')) ?? resources;
          const inheritedLayer = formLayer ?? activeLayer();
          pendingOverlay = null;
          const formState = { ...gs, ctm, activeLayer: inheritedLayer };
          // The implicit clip is fixed at invocation, before any cm inside the form.
          // Transform all four corners: a rotated or sheared box is not its axis-aligned bounds.
          const box = this.file.arrayOf(obj.value.get('BBox'))?.map(v => this.file.numberOf(v));
          if (box?.length === 4 && box.every((n): n is number => n !== undefined && Number.isFinite(n))) {
            const [x0, y0, x1, y1] = box;
            const frame = [
              matApply(ctm, { x: x0, y: y0 }), matApply(ctm, { x: x1, y: y0 }),
              matApply(ctm, { x: x1, y: y1 }), matApply(ctm, { x: x0, y: y1 }),
            ];
            if (!loopHasNonDegenerateSpan(frame) || gs.clipPolygons?.length === 0) break;
            const clip = gs.clipPolygons ? booleanLoops2D(gs.clipPolygons, [frame], 'intersect') : [frame];
            if (!clip.length) break;
            formState.clipPolygons = clip;
            formState.clipBBox = loopsBBox(clip);
            formState.hasFormClip = true;
          }
          await this.run(bytesToLatin1(data), formResources, formState, depth + 1, artboardBBox);
          this.lineTail = null;
          break;
        }
        case 'ID':
          skipInlineImage(lexer);
          break;
      }
      operands = [];
    }
    // A span left open at the end of the stream: its held paths are geometry.
    for (const span of spanStack) if (span) settleSpan(span, 'geometry');
  }
}

// ---------- IMPORT ENTRY POINT ----------

function initialState(ctm: Matrix2D, crop: SimpleBBox | null = null): GraphicsState {
  return {
    ctm,
    strokeColor: '#000000',
    fillColor: '#000000',
    strokeColorSpace: null,
    fillColorSpace: null,
    strokeAlpha: 1,
    fillAlpha: 1,
    lineWidth: 1,
    dash: [],
    font: DEFAULT_FONT,
    fontSize: 12,
    charSpacing: 0,
    wordSpacing: 0,
    horizScale: 1,
    leading: 0,
    rise: 0,
    renderMode: 0,
    activeLayer: null,
    clipPolygons: crop ? [[
      { x: crop.minX, y: crop.minY }, { x: crop.maxX, y: crop.minY },
      { x: crop.maxX, y: crop.maxY }, { x: crop.minX, y: crop.maxY },
    ]] : null,
    clipBBox: crop,
  };
}

function readPageBox(file: PdfFile, page: PdfDict) {
  const parseBox = (key: string): SimpleBBox | null => {
    const raw = file.arrayOf(page.get(key));
    if (!raw || raw.length < 4) return null;
    const nums = raw.slice(0, 4).map((v) => file.numberOf(v));
    if (nums.some((n) => n === undefined || !Number.isFinite(n))) return null;
    const [a, b, c, d] = nums as [number, number, number, number];
    if (Math.abs(c - a) < 1e-6 || Math.abs(d - b) < 1e-6) return null;
    return { minX: Math.min(a, c), minY: Math.min(b, d), maxX: Math.max(a, c), maxY: Math.max(b, d) };
  };
  const media = parseBox('MediaBox');
  const crop = parseBox('CropBox');
  if (!crop && page.get('CropBox') != null) throw new Error('Invalid PDF CropBox.');
  if (!crop) return media ?? { minX: 0, minY: 0, maxX: 612, maxY: 792 };
  if (!media) return crop;
  const box = {
    minX: Math.max(media.minX, crop.minX), minY: Math.max(media.minY, crop.minY),
    maxX: Math.min(media.maxX, crop.maxX), maxY: Math.min(media.maxY, crop.maxY),
  };
  if (box.maxX <= box.minX || box.maxY <= box.minY) throw new Error('PDF CropBox does not overlap the MediaBox.');
  return box;
}

/** Page space (points * UserUnit, any CropBox/MediaBox origin, /Rotate) to CAD millimetres with lower-left at (offsetX, 0) */
function pageTransform(file: PdfFile, page: PdfDict, offsetX: number) {
  const box = readPageBox(file, page);
  const rawUserUnit = file.numberOf(page.get('UserUnit'));
  const userUnit = rawUserUnit !== undefined && Number.isFinite(rawUserUnit) && rawUserUnit > 0 ? rawUserUnit : 1;
  const scaleToMm = PT_TO_MM * userUnit;
  const { minX: x0, minY: y0 } = box;
  const w = (box.maxX - x0) * scaleToMm;
  const h = (box.maxY - y0) * scaleToMm;
  const rotate = (((file.numberOf(page.get('Rotate')) ?? 0) % 360) + 360) % 360;

  // /Rotate turns the displayed page clockwise
  const turns: Record<number, Matrix2D> = {
    0: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    90: { a: 0, b: -1, c: 1, d: 0, e: 0, f: w },
    180: { a: -1, b: 0, c: 0, d: -1, e: w, f: h },
    270: { a: 0, b: 1, c: -1, d: 0, e: h, f: 0 },
  };
  let ctm: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: offsetX, f: 0 };
  ctm = matMultiply(ctm, turns[rotate] ?? turns[0]);
  ctm = matMultiply(ctm, { a: scaleToMm, b: 0, c: 0, d: scaleToMm, e: -x0 * scaleToMm, f: -y0 * scaleToMm });
  const isRotated = rotate === 90 || rotate === 270;
  return { ctm, width: isRotated ? h : w, height: isRotated ? w : h };
}

export async function importPdfToCadDocument(
  pdfData: ArrayBuffer | Uint8Array,
  fileName = 'Imported.pdf',
  options?: PdfImportOptions,
): Promise<PdfImportResult> {
  return readPdfDrawing(pdfData, fileName, options);
}

async function readPdfDrawing(
  pdfData: ArrayBuffer | Uint8Array,
  fileName: string,
  options?: PdfImportOptions,
  scalePages?: Map<number, ScalePage>,
): Promise<PdfImportResult> {
  const { file, pages } = await loadPdfForImport(pdfData);

  const targetUnits: CadUnit = options?.targetUnits ?? 'mm';
  const stripRe = options?.stripExtensionRe ?? /\.pdf$/i;
  const doc = createBlankDocument(fileName.replace(stripRe, '') || 'Imported', targetUnits);
  const interpreter = new ContentInterpreter(file, options, doc.layers);
  const { defaultGeometryLayer: defaultGeomLayer, defaultTextLayer } = interpreter;
  let offsetX = 0;
  const pageNumbers = options?.pages?.length ? options.pages : pages.map((_, i) => i + 1);
  for (const n of pageNumbers) {
    if (!Number.isInteger(n) || n < 1 || n > pages.length) {
      throw new Error(`The PDF has no page ${n} (it has ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}).`);
    }
  }
  const scale = options?.scaleFactor ?? 1;
  if (!(Number.isFinite(scale) && scale > 0)) throw new Error(`Drawing scale 1:${scale} is not a scale greater than 0.`);
  for (const pageNumber of pageNumbers) {
    const pageIndex = pageNumber - 1;
    const page = pages[pageIndex];
    interpreter.page = pageIndex;
    const { ctm, width, height } = pageTransform(file, page, offsetX);
    scalePages?.set(pageIndex, { width, height, runs: [] });
    const contents = page.get('Contents');
    const refs = file.arrayOf(contents) ?? (contents !== undefined ? [contents] : []);
    const chunks: string[] = [];
    for (const ref of refs) {
      const data = await file.streamData(file.object(ref));
      if (data) chunks.push(bytesToLatin1(data));
      else console.warn('PDFIMPORT: skipped an unreadable page content stream.');
    }
    const artboardBBox: SimpleBBox = { minX: offsetX, minY: 0, maxX: offsetX + width, maxY: height };
    interpreter.artboard = artboardBBox;
    // The MediaBox bounds the paper even without a smaller CropBox. Install
    // the displayed rectangle after rotation and offset so Q restores it too.
    const state = initialState(ctm, artboardBBox);
    await interpreter.run(chunks.join('\n'), file.dictOf(page.get('Resources')), state, 0, artboardBBox);
    offsetX += width * 1.1;
  }

  // Letters and pieces that a writer placed one by one become words and lines again.
  const joined = joinPdfTextRuns(interpreter.textRuns, interpreter.dividerSegments);
  if (scalePages) {
    for (const run of interpreter.textRuns) if (!joined.removed.has(run.entity)) scalePages.get(run.page)!.runs.push(run);
  }
  const joinedEntities = joined.removed.size > 0 ? interpreter.entities.filter((e) => !joined.removed.has(e)) : interpreter.entities;
  // The scale and the drawing's units are applied last, to finished objects (pdf-import-side-01).
  const factor = scale / PDF_UNIT_MM[targetUnits];
  const entities = factor === 1 ? joinedEntities : joinedEntities.map((e) => {
    const out = scaleEntityForUnits(e, factor);
    // Dashes are paper lengths: at 1:N they follow the objects, as on the printed sheet.
    if (scale !== 1) out.ltscale = (out.ltscale ?? 1) * scale;
    return out;
  });
  const makeLayer = (name: string, description: string, color = '#e6edf3', visible = true): Layer => ({
    name,
    color,
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    visible,
    frozen: false,
    locked: false,
    printable: true,
    description,
  });

  const existingLayerNames = new Set(doc.layers.map((l) => l.name));
  const usedEntityLayers = new Set(entities.map((e) => e.layer));
  const createdLayerNames: string[] = [];

  // Register discovered OCG layers (e.g. Illustrator Cut / Engrave / Score / Guides)
  for (const info of interpreter.discoveredLayers.values()) {
    if (!existingLayerNames.has(info.name)) {
      doc.layers.push(makeLayer(info.name, 'Imported layer (PDF OCG)', info.color ?? '#e6edf3', info.visible));
      existingLayerNames.add(info.name);
      createdLayerNames.push(info.name);
    }
  }

  // Register default fallback layers when used or when no OCG layers existed
  const needDefaultGeom = usedEntityLayers.has(defaultGeomLayer) || createdLayerNames.length === 0;
  const needDefaultText = usedEntityLayers.has(defaultTextLayer) || createdLayerNames.length === 0;
  if (needDefaultGeom && !existingLayerNames.has(defaultGeomLayer)) {
    doc.layers.push(makeLayer(defaultGeomLayer, 'Imported vector geometry'));
    existingLayerNames.add(defaultGeomLayer);
    createdLayerNames.push(defaultGeomLayer);
  }
  if (needDefaultText && !existingLayerNames.has(defaultTextLayer)) {
    doc.layers.push(makeLayer(defaultTextLayer, 'Imported text'));
    existingLayerNames.add(defaultTextLayer);
    createdLayerNames.push(defaultTextLayer);
  }

  doc.currentLayer = '0';
  doc.entities = entities;

  const bb = documentBBox(doc);
  if (isBBoxValid(bb)) {
    const center = bboxCenter(bb);
    const size = bboxSize(bb);
    doc.camera = { x: center.x, y: center.y, zoom: Math.min(900 / Math.max(1, size.width), 600 / Math.max(1, size.height)) };
  }

  const textCount = entities.filter((e) => e.type === 'text').length;
  return {
    doc,
    fills: interpreter.fills,
    pageCount: pages.length,
    vectorCount: entities.length - textCount,
    textCount,
    joinedTexts: { pieces: joined.pieces, texts: joined.texts },
    layers: createdLayerNames,
    rawTexts: interpreter.rawTexts,
    pagesImported: [...pageNumbers],
    scaleFactor: scale,
  };
}

const PDF_UNIT_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** "All pages side by side" is offered up to this many pages; a longer PDF is imported one page at a time. */
export const PDF_IMPORT_ALL_PAGES_LIMIT = 20;

export interface PdfImportInspection {
  pageCount: number;
  /** Each page's size in mm, as it is shown (after /Rotate). */
  pages: Array<{ width: number; height: number }>;
}

async function loadPdfForImport(pdfData: ArrayBuffer | Uint8Array): Promise<{ file: PdfFile; pages: PdfDict[] }> {
  const bytes = pdfData instanceof Uint8Array ? pdfData : new Uint8Array(pdfData);
  checkVectorImportSize(bytes.byteLength);
  if (!bytesToLatin1(bytes.subarray(0, 1024)).includes('%PDF-')) {
    throw new Error('Not a PDF file (missing %PDF header).');
  }
  const file = await PdfFile.load(bytes);
  if (file.encrypted) {
    throw new Error('Encrypted / password protected PDF files cannot be imported.');
  }
  const pages = file.pages();
  if (pages.length === 0) {
    throw new Error('No pages found in PDF file.');
  }
  return { file, pages };
}

/**
 * pdf-import-side-01: what the import window needs before anything is drawn: the number of pages and their sizes.
 * Reads the page tree only, so a PDF with hundreds of pages answers at once. Throws the same clear errors as the import.
 */
export async function inspectPdfForImport(pdfData: ArrayBuffer | Uint8Array): Promise<PdfImportInspection> {
  const { file, pages } = await loadPdfForImport(pdfData);
  return {
    pageCount: pages.length,
    pages: pages.map((page) => {
      const { width, height } = pageTransform(file, page, 0);
      return { width, height };
    }),
  };
}

export interface PdfScaleGuess {
  /** Only a single, explicitly labelled drawing scale can be accepted without a manual choice. */
  status: 'found' | 'none' | 'several' | 'uncertain';
  suggestion: number;
  found: number[];
}

// 1:N, or a fractional inch on paper for one foot on the drawing. Exclude times and chained ratios.
const SCALE_RATIO_RE = /(?<![\d.,])(?<!\d:)(?:1\s*:\s*(\d{1,3}(?:[ .,]\d{3})+|\d+(?:[.,]\d+)?)(?![\d:.,]*\d)|(\d+)\s*\/\s*(\d+)\s*["″]\s*=\s*1\s*['′]\s*-?\s*0\s*["″])/gu;
// NFKC maps non-breaking spaces to spaces. Only whole groups of three are thousands.
function scaleDenominator(value: string): number {
  return /^\d{1,3}(?:[ .,]\d{3})+$/.test(value) ? Number(value.replace(/[ .,]/g, '')) : Number(value.replace(',', '.'));
}

type PageSize = PdfImportInspection['pages'][number];
type ScalePage = PageSize & { runs: PdfTextRun[] };
const SCALE_PAPERS: Record<string, PageSize> = {
  A0: PAPER_SIZES_MM.A0, A1: PAPER_SIZES_MM.A1, A2: PAPER_SIZES_MM.A2, A3: PAPER_SIZES_MM.A3, A4: PAPER_SIZES_MM.A4,
  LETTER: PAPER_SIZES_MM.Letter, LEGAL: { width: 215.9, height: 355.6 }, TABLOID: PAPER_SIZES_MM['ANSI B'],
  ARCHA: { width: 228.6, height: 304.8 }, ARCHB: { width: 304.8, height: 457.2 }, ARCHC: { width: 457.2, height: 609.6 },
  ARCHD: PAPER_SIZES_MM.ArchD, ARCHE: { width: 914.4, height: 1219.2 },
};
const PAPER_AFTER_RE = /^\s*(?:(?:@|on\b|at\b)\s*)?(?:\(\s*)?(A\d+|Letter|Legal|Tabloid|Arch[\s-]*[A-E])\b(?:\s*\))?/i;

function matchesPaper(page: PageSize, paper: PageSize): boolean {
  // Allow for rounding to whole PDF points and small differences in plotter presets.
  return Math.abs(Math.min(page.width, page.height) - paper.width) <= 2 &&
    Math.abs(Math.max(page.width, page.height) - paper.height) <= 2;
}

const SCALE_WORD_BEFORE_RE =
  /(?:(?<![\p{L}\d])(?:scale|målestokk?|maalestokk?|mål|massstab|maßstab|masstab|maszstab|mst|échelle|echelle|éch|ech|escala|esc|scala|skala|skal|schaal|ölçek|olcek|m)|比例尺?)\s*\.?\s*[:=]?\s*$/iu;
const CLOCK_BEFORE_RE = /(?:\bkl|\bklo|\bklokken|\bat|\bum|\bà|\btime|\btid|\bhora|\bore|\bsaat)\.?\s*$/iu;
const CLOCK_AFTER_RE = /^\s*(?:[ap]\.?\s?m\b\.?|uhr\b|h(?!\p{L})|o'clock\b|timer?\b)/iu;
// These labels explain a ratio, but do not describe the sheet. Unrecognised labels can never establish a scale.
const GRADE_RE =
  /(?<!\p{L})(?:fall|slope|grade|gradient|rise|ramp[ae]?|incline|fald|hældning|stigning|gefälle|gefaelle|steigung|neigung|pendiente|inclinación|pente|inclinaison|montée|pendenza|inclinazione|helling|afschot|stijging|helning|spadek|nachylenie|wzniesienie|inclinação|declive|aclive|lutning|eğim|yokuş)(?!\p{L})|坡度|斜坡|坡道|倾斜|升高|坡比|坡降/iu;
const LOCAL_RATIO_RE =
  /(?<!\p{L})(?:details?|detalje?|détail|detalle|dettaglio|detalhe|detal|detay|mix|mixture|mortar|mørtel|mörtel|mortier|mortero|malta|mortel|zaprawa|argamassa|bruk|harç)(?!\p{L})|详图|细节|砂浆|配合比/iu;

function scaleGuess(values: Set<number>, labelled: boolean): PdfScaleGuess {
  const found = [...values];
  const status = found.length === 0 ? 'none' : found.length > 1 ? 'several' : labelled ? 'found' : 'uncertain';
  return { status, suggestion: status === 'found' ? found[0] : 1, found };
}

/** A named scale wins over other ratios. A paper-specific list must resolve to one scale on this sheet. */
export function detectDrawingScale(lines: readonly string[], page?: PageSize): PdfScaleGuess {
  const labelled = new Set<number>();
  const unlabelled = new Set<number>();
  const matching = new Set<number>();
  let hasUnqualifiedScale = false;
  let hasScaleLabel = false;
  // Separate a trailing dimension or print percentage before reading thousands:
  // "1:2 500 200 mm" means 1:2500, and "1:50 200 mm" means 1:50.
  const text = lines.map((s) => s.replaceAll('″', '"').normalize('NFKC')
    .replace(/(?<=\d)\s+\d+(?:[.,]\d+)?\s*(?:%|(?:mm|cm|dm|m|km|in|ft)(?![\p{L}\d]))/giu, ' ').trim());
  for (const [i, line] of text.entries()) {
    let end = 0;
    let inScaleList = false;
    for (const m of line.matchAll(SCALE_RATIO_RE)) {
      const before = line.slice(end, m.index);
      end = m.index + m[0].length;
      const after = line.slice(end, end + 96);
      const n = m[1] ? scaleDenominator(m[1]) : 12 * Number(m[3]) / Number(m[2]);
      if (!(n > 0 && n <= 1e6) || CLOCK_BEFORE_RE.test(before) || CLOCK_AFTER_RE.test(after)) continue;

      const label = before.match(SCALE_WORD_BEFORE_RE);
      const previous = text[i - 1] ?? '';
      const next = text[i + 1] ?? '';
      const splitLabel = !before && previous.match(SCALE_WORD_BEFORE_RE)?.index === 0;
      const suffix = after.match(PAPER_AFTER_RE);
      if (suffix) end += suffix[0].length; // The suffix belongs to this ratio, not the next list separator.
      const continuation = inScaleList && /^(?:[,;/|&–-]|and|or)?$/i.test(before.trim());
      inScaleList = false;
      if (label || splitLabel || continuation) {
        const prefix = label ? before.slice(0, label.index) : '';
        if (LOCAL_RATIO_RE.test(prefix) || GRADE_RE.test(prefix)) continue;
        const caption = splitLabel ? text[i - 2] : previous;
        if (!prefix && caption && LOCAL_RATIO_RE.test(caption) && !/1\s*:/.test(caption)) continue;
        // A separate caption can belong to the next value instead (SCALE / 1:40 / FALL / 1:50).
        const following = after.trim() || (/1\s*:/.test(next) || /^1\s*:/.test(text[i + 2] ?? '') ? '' : next);
        const nextRatio = suffix && /1\s*:/.test(following);
        if ((splitLabel || continuation) && !nextRatio && (GRADE_RE.test(following) || LOCAL_RATIO_RE.test(following))) continue;
        if (label || splitLabel) hasScaleLabel = true;
      } else {
        const left = before || (/1\s*:/.test(previous) ? '' : previous);
        const right = after || (/1\s*:/.test(next) ? '' : next);
        const context = left + ' ' + right;
        if (GRADE_RE.test(context) || LOCAL_RATIO_RE.test(context)) continue;
        if (!suffix || !page) {
          unlabelled.add(n);
          continue;
        }
      }
      labelled.add(n);
      inScaleList = true;
      if (!suffix) hasUnqualifiedScale = true;
      else {
        const paper = SCALE_PAPERS[suffix[1].toUpperCase().replace(/[\s-]/g, '')];
        if (page && paper && matchesPaper(page, paper)) matching.add(n);
      }
    }
  }
  // A single bare ratio still needs confirmation. A list can identify the scale by paper alone.
  if (matching.size === 1 && !hasUnqualifiedScale && (hasScaleLabel || labelled.size > 1)) return scaleGuess(matching, true);
  if (!labelled.size) return scaleGuess(unlabelled, false);
  return scaleGuess(labelled, hasUnqualifiedScale || !page);
}

/**
 * Some title blocks paint all captions first, then all values. Pair a detached scale
 * caption only with a nearby value below or to its right, in the caption's own axes.
 * Limit the search to neighbouring fields even on sheets containing thousands of texts.
 */
function pageScale(page: ScalePage): PdfScaleGuess {
  const { runs } = page;
  const lines = runs.map((r) => r.entity.text.trim());
  for (const [i, label] of runs.entries()) {
    if (lines[i].match(SCALE_WORD_BEFORE_RE)?.index !== 0) continue;
    const caption = lines[i];
    lines[i] = ''; // Do not pair distant fields merely because the stream puts them together.
    const cos = Math.cos(label.rotation);
    const sin = Math.sin(label.rotation);
    let best = Infinity;
    let value = -1;
    for (let j = Math.max(0, i - 16); j <= Math.min(runs.length - 1, i + 16); j++) {
      if (!/^1\s*[:：]/.test(lines[j])) continue;
      const run = runs[j];
      if (Math.cos(run.rotation - label.rotation) < 0.99) continue;
      const dx = run.entity.position.x - label.entity.position.x;
      const dy = run.entity.position.y - label.entity.position.y;
      const size = Math.max(label.size, run.size);
      const along = (dx * cos + dy * sin) / size;
      const below = (dx * sin - dy * cos) / size;
      if (along < -1 || along > 6 || below < -0.5 || below > 3) continue;
      const distance = Math.hypot(along, below);
      if (distance < best) {
        best = distance;
        value = j;
      }
    }
    if (value < 0) continue;
    const selected = runs[value];
    // A neighbouring slope or detail caption may be closer than the scale field.
    const competing = runs.slice(Math.max(0, value - 16), value + 17).some((r) => {
      const t = r.entity.text;
      if (/1\s*[:：]/.test(t) || !(GRADE_RE.test(t) || LOCAL_RATIO_RE.test(t))) return false;
      const dx = r.entity.position.x - selected.entity.position.x;
      const dy = r.entity.position.y - selected.entity.position.y;
      return Math.hypot(dx, dy) <= best * Math.max(label.size, selected.size);
    });
    if (!competing && !GRADE_RE.test(lines[value]) && !LOCAL_RATIO_RE.test(lines[value])) {
      lines[value] = caption + ' ' + lines[value];
    }
  }
  return detectDrawingScale(lines, page);
}

/** Keep title blocks and ambiguous ratios on their own pages, even when importing all pages together. */
export async function detectPdfPageScale(
  pdfData: ArrayBuffer | Uint8Array,
  pageOrPages: number | number[],
): Promise<PdfScaleGuess & { vectorCount: number; textCount: number }> {
  const pages = Array.isArray(pageOrPages) ? pageOrPages : [pageOrPages];
  const byPage = new Map<number, ScalePage>();
  const res = await readPdfDrawing(pdfData, 'scale.pdf', { pages }, byPage);
  const guesses = [...byPage.values()].map(pageScale);
  const values = new Set(guesses.flatMap((g) => g.found));
  const certain = guesses.every((g) => g.status === 'found');
  return { ...scaleGuess(values, certain), vectorCount: res.vectorCount, textCount: res.textCount };
}

/**
 * GAP-07: Extract per-page vector geometry and physical page dimensions (mm) for a live `PdfUnderlayEntity`
 * without exploding the PDF into thousands of top-level CAD entities.
 */
export async function parsePdfPagesForUnderlay(
  pdfData: ArrayBuffer | Uint8Array,
): Promise<{
  pages: CadEntity[][];
  pageCount: number;
  widthMm: number;
  heightMm: number;
  pageDimensions: Array<{ width: number; height: number }>;
}> {
  const bytes = pdfData instanceof Uint8Array ? pdfData : new Uint8Array(pdfData);
  if (bytes.byteLength > MAX_UNDERLAY_INPUT_BYTES) {
    throw new Error(`PDF file exceeds safety size limit (${Math.round(MAX_UNDERLAY_INPUT_BYTES / (1024 * 1024))} MiB).`);
  }
  if (!bytesToLatin1(bytes.subarray(0, 1024)).includes('%PDF-')) {
    throw new Error('Not a PDF file (missing %PDF header).');
  }
  const file = await PdfFile.load(bytes, true);
  if (file.encrypted) {
    throw new Error('Encrypted / password protected PDF files cannot be attached.');
  }
  const pdfPages = file.pages();
  if (pdfPages.length === 0) {
    throw new Error('No pages found in PDF file.');
  }
  if (pdfPages.length > MAX_UNDERLAY_PAGES) {
    throw new Error(`PDF underlay exceeds page limit (${pdfPages.length} > ${MAX_UNDERLAY_PAGES}).`);
  }

  const perPage: CadEntity[][] = [];
  const pageDimensions: Array<{ width: number; height: number }> = [];
  let widthMm = 210;
  let heightMm = 297;
  let totalDecodedBytes = 0;
  let totalEntities = 0;

  for (let i = 0; i < pdfPages.length; i++) {
    const page = pdfPages[i];
    const { ctm, width, height } = pageTransform(file, page, 0);
    const pageW = Math.max(1, width);
    const pageH = Math.max(1, height);
    pageDimensions.push({ width: pageW, height: pageH });
    if (i === 0) {
      widthMm = pageW;
      heightMm = pageH;
    }

    const contents = page.get('Contents');
    const refs = file.arrayOf(contents) ?? (contents !== undefined ? [contents] : []);
    const chunks: string[] = [];
    for (const ref of refs) {
      const data = await file.streamData(file.object(ref));
      if (data) {
        totalDecodedBytes += data.byteLength;
        if (totalDecodedBytes > MAX_UNDERLAY_TOTAL_STREAM_BYTES) {
          throw new Error(
            `PDF underlay decoded stream content exceeds safety budget (${Math.round(MAX_UNDERLAY_TOTAL_STREAM_BYTES / (1024 * 1024))} MiB).`,
          );
        }
        chunks.push(bytesToLatin1(data));
      }
    }
    const interpreter = new ContentInterpreter(file, { outlinesOnly: true });
    await interpreter.run(chunks.join('\n'), file.dictOf(page.get('Resources')), initialState(ctm), 0, {
      minX: 0,
      minY: 0,
      maxX: pageW,
      maxY: pageH,
    });
    totalEntities += interpreter.entities.length;
    if (totalEntities > MAX_UNDERLAY_TOTAL_ENTITIES) {
      throw new Error(
        `PDF underlay geometry exceeds entity budget (${totalEntities} > ${MAX_UNDERLAY_TOTAL_ENTITIES}).`,
      );
    }
    perPage.push(interpreter.entities);
  }

  return { pages: perPage, pageCount: pdfPages.length, widthMm, heightMm, pageDimensions };
}
