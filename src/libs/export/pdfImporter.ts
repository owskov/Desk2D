import {
  bboxCenter,
  bboxSize,
  isBBoxValid,
  Matrix2D,
  matApply,
  matIdentity,
  matMultiply,
  Point2D,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  createBlankDocument,
  createId,
  documentBBox,
  hexToRgb,
  Layer,
  LinetypeName,
} from '@core/index';

/**
 * Pure TypeScript PDFIMPORT — ZERO external dependencies!
 * Reads vector geometry and text from PDF content streams into editable CAD entities.
 * Geometry is imported at paper size in millimetres; multiple pages are laid out left to right.
 * Raster images, shadings and clipping paths are not imported; encrypted files are rejected.
 */

const PT_TO_MM = 25.4 / 72;
const BEZIER_STEPS = 8;
const MAX_FORM_DEPTH = 8;
const MAX_TOTAL_DECODED_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_CONTENT_OPS = 2_000_000;
const MAX_TOTAL_IMPORT_ENTITIES = 100_000;
const MAX_FONT_MAP_ENTRIES = 262_144;
const MAX_FONT_MAP_CHARS = 1_000_000;
const MAX_CMAP_DEST_BYTES = 512;
const MAX_TOTAL_DECODED_TEXT_CHARS = 2_000_000;
const MAX_PDF_FONTS = 512;
const GEOMETRY_LAYER = 'PDF_Geometry';
const TEXT_LAYER = 'PDF_Text';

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

function bytesToLatin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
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
const MAX_PDF_INPUT_BYTES = 50 * 1024 * 1024;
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

function decodeAscii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let group: number[] = [];
  const flush = (count: number) => {
    let v = 0;
    for (let i = 0; i < 5; i++) v = v * 85 + (group[i] ?? 84);
    const bytes = [(v / 0x1000000) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, count));
    group = [];
  };
  let start = 0;
  if (data[0] === 0x3c && data[1] === 0x7e) start = 2; // "<~"
  for (let i = start; i < data.length; i++) {
    const c = data[i];
    if (c === 0x7e) break; // "~>"
    if (c === 0x7a && group.length === 0) {
      out.push(0, 0, 0, 0);
    } else if (c >= 33 && c <= 117) {
      group.push(c - 33);
      if (group.length === 5) flush(4);
    }
  }
  if (group.length > 1) flush(group.length - 1);
  return Uint8Array.from(out);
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
  remainingEntities = MAX_TOTAL_IMPORT_ENTITIES;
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

  private constructor() {}

  static async load(bytes: Uint8Array): Promise<PdfFile> {
    const file = new PdfFile();
    const src = bytesToLatin1(bytes);
    const header = /(\d+)[\0\t\n\f\r ]+(\d+)[\0\t\n\f\r ]+obj(?![A-Za-z])/g;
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
          const hex = bytesToLatin1(data).split('>')[0];
          const str = new PdfLexer(`<${hex}>`).next() as PdfString;
          data = Uint8Array.from(str.value, (c) => c.charCodeAt(0));
        } else {
          data = null;
        }
      }
    } catch {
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

  /** Page dictionaries in reading order, with inheritable attributes applied */
  pages(): PdfDict[] {
    const out: PdfDict[] = [];
    const seen = new Set<PdfDict>();
    const inheritable = ['Resources', 'MediaBox', 'Rotate'];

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
    let root: PdfDict | undefined;
    for (const obj of this.objects.values()) {
      if (obj.value instanceof Map && this.nameOf(obj.value.get('Type')) === 'Catalog') {
        root = this.dictOf(obj.value.get('Pages')) ?? root;
      }
    }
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
}

const DEFAULT_FONT: PdfFont = {
  codeBytes: 1,
  decode: (c) => String.fromCharCode(c),
  width: () => 500,
  bold: false,
  italic: false,
  family: 'sans',
};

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
  const family = /courier|mono/i.test(baseName) ? 'mono' : /times|(?<!sans-?)serif/i.test(baseName) ? 'serif' : 'sans';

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
      // Composite glyph IDs are meaningless without a ToUnicode map
      if (composite) return '';
      return WIN_ANSI_HIGH[code] ?? String.fromCharCode(code);
    },
    width: (code) => widths.get(code) ?? defaultWidth,
    bold: /bold|black|heavy/i.test(baseName),
    italic: /italic|oblique/i.test(baseName),
    family,
  };
}

// ---------- CONTENT STREAM INTERPRETER ----------

interface GraphicsState {
  ctm: Matrix2D;
  strokeColor: string;
  fillColor: string;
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
}

interface SubPath {
  points: Point2D[];
  closed: boolean;
  hasLines: boolean;
  hasCurves: boolean;
}

function componentsToHex(values: number[]): string | null {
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
function cadColor(hex: string): string {
  // Brightest channel, not luma, so saturated dark hues such as pure blue keep their color
  return Math.max(...hexToRgb(hex)) < 60 ? '#e6edf3' : hex;
}

function linetypeFromDash(dash: number[]): LinetypeName {
  if (dash.length === 0 || dash.every((d) => d === 0)) return 'CONTINUOUS';
  if (dash.length >= 6) return 'PHANTOM';
  if (dash.length >= 4) return 'CENTER';
  return 'DASHED';
}

function cubicPoint(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

const samePoint = (a: Point2D, b: Point2D) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

function skipInlineImage(lexer: PdfLexer): void {
  const end = /[\0\t\n\f\r ]EI(?![^\0\t\n\f\r ])/g;
  end.lastIndex = lexer.pos;
  lexer.pos = end.exec(lexer.src) ? end.lastIndex : lexer.src.length;
}

class ContentInterpreter {
  readonly entities: CadEntity[] = [];
  private fonts = new Map<PdfDict, PdfFont>();

  constructor(private file: PdfFile) {}

  private pushEntity(ent: CadEntity): void {
    this.file.remainingEntities--;
    if (this.file.remainingEntities < 0) {
      throw new Error(`PDF geometry exceeds total entity budget (${MAX_TOTAL_IMPORT_ENTITIES}).`);
    }
    this.entities.push(ent);
  }

  private baseProps(layer: string, color: string) {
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

  private paint(paths: SubPath[], gs: GraphicsState, stroke: boolean, fill: boolean, closeAll: boolean): void {
    const color = stroke ? gs.strokeColor : gs.fillColor;
    // White fill-only shapes are page backgrounds / masks, not drawing geometry
    if (!stroke && color === '#ffffff') return;

    const widthPt = gs.lineWidth * Math.sqrt(Math.abs(gs.ctm.a * gs.ctm.d - gs.ctm.b * gs.ctm.c));
    const widthMm = stroke ? Math.round(widthPt * PT_TO_MM * 100) / 100 : 0;

    for (const path of paths) {
      let closed = path.closed || closeAll || (fill && path.points.length > 2);
      const pts: Point2D[] = [];
      for (const p of path.points) {
        if (pts.length === 0 || !samePoint(pts[pts.length - 1], p)) pts.push(p);
      }
      if (pts.length > 2 && samePoint(pts[0], pts[pts.length - 1])) {
        pts.pop();
        closed = true;
      }
      if (pts.length < 2) continue;

      const base = {
        ...this.baseProps(GEOMETRY_LAYER, color),
        linetype: stroke ? linetypeFromDash(gs.dash) : ('CONTINUOUS' as LinetypeName),
        lineweight: widthMm > 0 ? widthMm : -1,
      };

      if (path.hasCurves && !path.hasLines && pts.length > 2) {
        this.pushEntity({ ...base, type: 'spline', points: pts, closed });
      } else if (pts.length === 2) {
        this.pushEntity({ ...base, type: 'line', p1: pts[0], p2: pts[1] });
      } else {
        this.pushEntity({ ...base, type: 'polyline', vertices: pts.map((p) => ({ x: p.x, y: p.y })), closed });
      }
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

  async run(content: string, resources: PdfDict | undefined, initial: GraphicsState, depth = 0): Promise<void> {
    let gs: GraphicsState = { ...initial };
    const stack: GraphicsState[] = [];
    const lexer = new PdfLexer(content);
    let operands: PdfValue[] = [];

    let paths: SubPath[] = [];
    let current: SubPath | null = null;
    let cursor: Point2D = { x: 0, y: 0 }; // user space
    let start: Point2D = { x: 0, y: 0 };

    let textMatrix = matIdentity();
    let lineMatrix = matIdentity();

    const nums = () => operands.filter((v): v is number => typeof v === 'number');
    const world = (p: Point2D) => matApply(gs.ctm, p);

    const moveTo = (p: Point2D) => {
      cursor = p;
      start = p;
      current = { points: [world(p)], closed: false, hasLines: false, hasCurves: false };
      paths.push(current);
    };
    const ensurePath = (): SubPath => {
      if (!current) moveTo(cursor);
      return current!;
    };
    const lineTo = (p: Point2D) => {
      const path = ensurePath();
      path.points.push(world(p));
      path.hasLines = true;
      cursor = p;
    };
    const curveTo = (c1: Point2D, c2: Point2D, end: Point2D) => {
      const path = ensurePath();
      for (let i = 1; i <= BEZIER_STEPS; i++) {
        path.points.push(world(cubicPoint(cursor, c1, c2, end, i / BEZIER_STEPS)));
      }
      path.hasCurves = true;
      cursor = end;
    };
    const closePath = () => {
      if (current) {
        current.closed = true;
        current = null;
        cursor = start;
      }
    };
    const endPath = (stroke: boolean, fill: boolean, close = false) => {
      if (stroke || fill) this.paint(paths, gs, stroke, fill, close);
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
      for (const item of items) {
        if (typeof item === 'number') {
          advance((-item / 1000) * gs.fontSize * gs.horizScale);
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
          advance(((gs.font.width(code) / 1000) * gs.fontSize + spacing) * gs.horizScale);
        }
      }

      const clean = text.replace(/[\x00-\x1f]/g, ' ').trimEnd();
      // Render mode 3 is invisible text (e.g. OCR layers)
      if (!origin || !clean.trim() || gs.renderMode === 3) return;

      const xScale = Math.hypot(origin.a, origin.b);
      if (xScale < 1e-9) return;
      const yScale = Math.abs(origin.a * origin.d - origin.b * origin.c) / xScale;
      const size = Math.abs(gs.fontSize) * yScale;
      if (size < 1e-9) return;
      const position = matApply(origin, { x: 0, y: gs.rise });
      const widthFactor = (xScale * gs.horizScale) / Math.max(1e-9, yScale);

      this.pushEntity({
        ...this.baseProps(TEXT_LAYER, gs.renderMode === 1 ? gs.strokeColor : gs.fillColor),
        type: 'text',
        position,
        text: clean,
        // Matches the cap-height ratio used by exportDocumentToPdf
        height: size / 1.15,
        rotation: Math.atan2(origin.b, origin.a),
        align: 'left',
        fontFamily: gs.font.family,
        bold: gs.font.bold,
        italic: gs.font.italic,
        ...(Math.abs(widthFactor - 1) > 0.02 ? { widthFactor } : {}),
      });
    };

    let token: PdfValue | undefined;
    while ((token = lexer.next()) !== undefined) {
      this.file.remainingOps--;
      if (this.file.remainingOps < 0) {
        throw new Error(`PDF content stream exceeds operator safety budget (${MAX_TOTAL_CONTENT_OPS} ops).`);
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
        case 'f*':
          endPath(false, true);
          break;
        case 'B':
        case 'B*':
          endPath(true, true);
          break;
        case 'b':
        case 'b*':
          endPath(true, true, true);
          break;
        case 'n':
          endPath(false, false);
          break;

        // Colors
        case 'RG':
        case 'G':
        case 'K':
        case 'SC':
        case 'SCN':
          gs.strokeColor = componentsToHex(v) ?? gs.strokeColor;
          break;
        case 'rg':
        case 'g':
        case 'k':
        case 'sc':
        case 'scn':
          gs.fillColor = componentsToHex(v) ?? gs.fillColor;
          break;

        // Text
        case 'BT':
          textMatrix = matIdentity();
          lineMatrix = matIdentity();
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
          break;
        case 'Td':
          nextLine(v[0] ?? 0, v[1] ?? 0);
          break;
        case 'TD':
          gs.leading = -(v[1] ?? 0);
          nextLine(v[0] ?? 0, v[1] ?? 0);
          break;
        case 'T*':
          nextLine(0, -gs.leading);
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
          showText(operands);
          break;
        case '"':
          gs.wordSpacing = v[0] ?? 0;
          gs.charSpacing = v[1] ?? 0;
          nextLine(0, -gs.leading);
          showText(operands.slice(2));
          break;

        // External objects & inline images
        case 'Do': {
          const name = operands[0];
          if (!(name instanceof PdfName) || depth >= MAX_FORM_DEPTH) break;
          const obj = this.file.object(this.file.dictOf(resources?.get('XObject'))?.get(name.name));
          if (!obj || !(obj.value instanceof Map) || this.file.nameOf(obj.value.get('Subtype')) !== 'Form') break;
          const data = await this.file.streamData(obj);
          if (!data) break;
          const m = this.file.arrayOf(obj.value.get('Matrix'))?.map((x) => this.file.numberOf(x) ?? 0);
          const ctm = m && m.length >= 6 ? matMultiply(gs.ctm, { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }) : gs.ctm;
          const formResources = this.file.dictOf(obj.value.get('Resources')) ?? resources;
          await this.run(bytesToLatin1(data), formResources, { ...gs, ctm }, depth + 1);
          break;
        }
        case 'ID':
          skipInlineImage(lexer);
          break;
      }
      operands = [];
    }
  }
}

// ---------- IMPORT ENTRY POINT ----------

function initialState(ctm: Matrix2D): GraphicsState {
  return {
    ctm,
    strokeColor: '#000000',
    fillColor: '#000000',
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
  };
}

/** Page space (points, any MediaBox origin, /Rotate) to CAD millimetres with the page's lower-left at (offsetX, 0) */
function pageTransform(file: PdfFile, page: PdfDict, offsetX: number): { ctm: Matrix2D; width: number } {
  const box = file.arrayOf(page.get('MediaBox'))?.map((v) => file.numberOf(v) ?? 0) ?? [0, 0, 612, 792];
  const x0 = Math.min(box[0], box[2]);
  const y0 = Math.min(box[1], box[3]);
  const w = Math.abs(box[2] - box[0]) * PT_TO_MM;
  const h = Math.abs(box[3] - box[1]) * PT_TO_MM;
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
  ctm = matMultiply(ctm, { a: PT_TO_MM, b: 0, c: 0, d: PT_TO_MM, e: -x0 * PT_TO_MM, f: -y0 * PT_TO_MM });
  return { ctm, width: rotate === 90 || rotate === 270 ? h : w };
}

export async function importPdfToCadDocument(
  pdfData: ArrayBuffer | Uint8Array,
  fileName = 'Imported.pdf',
): Promise<{ doc: CadDocument; pageCount: number; vectorCount: number; textCount: number }> {
  const bytes = pdfData instanceof Uint8Array ? pdfData : new Uint8Array(pdfData);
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

  const interpreter = new ContentInterpreter(file);
  let offsetX = 0;

  for (const page of pages) {
    const { ctm, width } = pageTransform(file, page, offsetX);
    const contents = page.get('Contents');
    const refs = file.arrayOf(contents) ?? (contents !== undefined ? [contents] : []);
    const chunks: string[] = [];
    for (const ref of refs) {
      const data = await file.streamData(file.object(ref));
      if (data) chunks.push(bytesToLatin1(data));
      else console.warn('PDFIMPORT: skipped an unreadable page content stream.');
    }
    // Content arrays form one logical stream
    await interpreter.run(chunks.join('\n'), file.dictOf(page.get('Resources')), initialState(ctm));
    offsetX += width * 1.1;
  }

  const entities = interpreter.entities;
  const doc = createBlankDocument(fileName.replace(/\.pdf$/i, '') || 'Imported', 'mm');
  const layer = (name: string, description: string): Layer => ({
    name,
    color: '#e6edf3',
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
    description,
  });
  doc.layers.push(layer(GEOMETRY_LAYER, 'Imported PDF vector geometry'), layer(TEXT_LAYER, 'Imported PDF text'));
  doc.currentLayer = '0';
  doc.entities = entities;

  const bb = documentBBox(doc);
  if (isBBoxValid(bb)) {
    const center = bboxCenter(bb);
    const size = bboxSize(bb);
    doc.camera = { x: center.x, y: center.y, zoom: Math.min(900 / Math.max(1, size.width), 600 / Math.max(1, size.height)) };
  }

  const textCount = entities.filter((e) => e.type === 'text').length;
  return { doc, pageCount: pages.length, vectorCount: entities.length - textCount, textCount };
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
  if (bytes.byteLength > MAX_PDF_INPUT_BYTES) {
    throw new Error(`PDF file exceeds safety size limit (${Math.round(MAX_PDF_INPUT_BYTES / (1024 * 1024))} MiB).`);
  }
  if (!bytesToLatin1(bytes.subarray(0, 1024)).includes('%PDF-')) {
    throw new Error('Not a PDF file (missing %PDF header).');
  }
  const file = await PdfFile.load(bytes);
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
    const box = file.arrayOf(page.get('MediaBox'))?.map((v) => file.numberOf(v) ?? 0) ?? [0, 0, 612, 792];
    const wMm = Math.max(1, Math.abs(box[2] - box[0]) * PT_TO_MM);
    const hMm = Math.max(1, Math.abs(box[3] - box[1]) * PT_TO_MM);
    const rotate = (((file.numberOf(page.get('Rotate')) ?? 0) % 360) + 360) % 360;
    const pageW = rotate === 90 || rotate === 270 ? hMm : wMm;
    const pageH = rotate === 90 || rotate === 270 ? wMm : hMm;
    pageDimensions.push({ width: pageW, height: pageH });
    if (i === 0) {
      widthMm = pageW;
      heightMm = pageH;
    }

    const { ctm } = pageTransform(file, page, 0);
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
    const interpreter = new ContentInterpreter(file);
    await interpreter.run(chunks.join('\n'), file.dictOf(page.get('Resources')), initialState(ctm));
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
