/**
 * Desk2D native DWG reader — bit-level primitives.
 *
 * Pure-TypeScript decoder for the bit-packed AutoCAD DWG encoding (R13–R2018). The field
 * encodings follow the Open Design Specification for .dwg files and were cross-checked against
 * GNU LibreDWG (`src/bits.c`, GPL-3.0-or-later, Copyright (C) Free Software Foundation, Inc.),
 * of which this module is a derived work.
 */

/** DWG release numbers, taken from the `AC10xx` magic (so they order chronologically). */
export const R13 = 1012;
export const R14 = 1014;
export const R2000 = 1015;
export const R2004 = 1018;
export const R2007 = 1021;
export const R2010 = 1024;
export const R2013 = 1027;
export const R2018 = 1032;

/** Thrown when a read runs past the end of the current bit window (truncated or corrupt data). */
export class DwgOverflowError extends Error {
  constructor(message = 'DWG bit stream overflow') {
    super(message);
    this.name = 'DwgOverflowError';
  }
}

/** Thrown for text whose codepage cannot be decoded; unlike a short read it is never recoverable. */
export class DwgCodepageError extends DwgOverflowError {
  constructor(message: string) {
    super(message);
    this.name = 'DwgCodepageError';
  }
}

/** A decoded DWG handle reference: `code` is the ownership/offset kind, `value` the raw handle. */
export interface DwgHandle {
  code: number;
  size: number;
  value: number;
}

/** A decoded DWG colour (CMC or ENC). */
export interface DwgColor {
  index: number;
  rgb: number;
  flag: number;
  method: number;
  name?: string;
  bookName?: string;
  /** Raw DBCOLOR handle reference when the colour comes from a colour book. */
  handle?: DwgHandle;
  alphaRaw?: number;
}

const SCRATCH = new DataView(new ArrayBuffer(8));

const DECODERS = new Map<string, TextDecoder | null>();

/** DWG header codepage number -> WHATWG encoding label. */
const CODEPAGE_LABELS: Record<number, string> = {
  0: 'utf-8',
  1: 'windows-1252', // US-ASCII
  2: 'iso-8859-1',
  3: 'iso-8859-2',
  4: 'iso-8859-3',
  5: 'iso-8859-4',
  6: 'iso-8859-5',
  7: 'iso-8859-6',
  8: 'iso-8859-7',
  9: 'iso-8859-8',
  10: 'iso-8859-9',
  11: 'ibm437',
  12: 'ibm850',
  13: 'ibm852',
  14: 'ibm855',
  15: 'ibm857',
  16: 'ibm860',
  17: 'ibm861',
  18: 'ibm863',
  19: 'ibm864',
  20: 'ibm865',
  21: 'ibm869',
  22: 'shift_jis', // CP932
  23: 'macintosh',
  24: 'big5',
  25: 'euc-kr', // CP949
  26: 'iso-2022-kr', // JOHAB (closest label)
  27: 'ibm866',
  28: 'windows-1250',
  29: 'windows-1251',
  30: 'windows-1252',
  31: 'gbk', // GB2312
  32: 'windows-1253',
  33: 'windows-1254',
  34: 'windows-1255',
  35: 'windows-1256',
  36: 'windows-1257',
  37: 'windows-874',
  38: 'shift_jis', // CP932
  39: 'gbk', // CP936
  40: 'euc-kr', // CP949
  41: 'big5', // CP950
  42: 'euc-kr', // CP1361 JOHAB (closest label)
  43: 'utf-16le',
  44: 'windows-1258',
};

function latin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * Decode an 8-bit DWG string (`TV`) using the drawing's codepage. Non-ASCII text in a codepage
 * the platform has no decoder for (the DOS OEM pages) is refused rather than guessed.
 */
export function decodeCodepageBytes(bytes: Uint8Array, codepage: number): string {
  let ascii = true;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) return latin1(bytes);
  const label = CODEPAGE_LABELS[codepage] ?? 'windows-1252';
  let dec = DECODERS.get(label);
  if (dec === undefined) {
    try {
      dec = new TextDecoder(label);
    } catch {
      dec = null;
    }
    DECODERS.set(label, dec);
  }
  if (!dec) throw new DwgCodepageError(`No decoder for DWG codepage ${codepage} (${label})`);
  try {
    return dec.decode(bytes);
  } catch {
    return latin1(bytes);
  }
}

/**
 * Sequential bit reader over a byte buffer. `pos` and `end` are absolute bit offsets into `buf`.
 * Multi-byte values are little-endian and may start at any bit offset.
 */
export class BitReader {
  buf: Uint8Array;
  /** Current absolute bit position. */
  pos: number;
  /** Exclusive absolute bit limit. */
  end: number;
  /** DWG release of the data being read (`R13` … `R2018`). */
  ver: number;
  /** Drawing codepage used to decode 8-bit strings. */
  codepage: number;

  constructor(buf: Uint8Array, ver: number, bitPos = 0, bitEnd = buf.length * 8, codepage = 30) {
    this.buf = buf;
    this.ver = ver;
    this.pos = bitPos;
    this.end = Math.min(bitEnd, buf.length * 8);
    this.codepage = codepage;
  }

  /** New reader sharing the buffer, with its own position/window. */
  fork(bitPos = this.pos, bitEnd = this.end): BitReader {
    return new BitReader(this.buf, this.ver, bitPos, bitEnd, this.codepage);
  }

  get bytePos(): number {
    return this.pos >>> 3;
  }

  /** Bits left in the window. */
  get remaining(): number {
    return this.end - this.pos;
  }

  seekByte(byte: number): void {
    this.pos = byte * 8;
  }

  /** Advance to the next byte boundary (no-op when already aligned). */
  alignByte(): void {
    this.pos = (this.pos + 7) & ~7;
  }

  private need(bits: number): void {
    if (this.pos + bits > this.end || this.pos < 0) {
      throw new DwgOverflowError();
    }
  }

  /** 1 bit. */
  B(): number {
    this.need(1);
    const v = (this.buf[this.pos >>> 3] >>> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return v;
  }

  /** 2 bits. */
  BB(): number {
    this.need(2);
    const p = this.pos;
    const v =
      (((this.buf[p >>> 3] >>> (7 - (p & 7))) & 1) << 1) |
      ((this.buf[(p + 1) >>> 3] >>> (7 - ((p + 1) & 7))) & 1);
    this.pos += 2;
    return v;
  }

  /** 1–3 bits: read until the first 0 bit (values 0, 2, 6, 7). */
  B3(): number {
    if (!this.B()) return 0;
    if (!this.B()) return 2;
    return this.B() ? 7 : 6;
  }

  /** 4 bits. */
  bits4(): number {
    return (this.BB() << 2) | this.BB();
  }

  /** Raw char (8 bits, unsigned). */
  RC(): number {
    this.need(8);
    const byte = this.pos >>> 3;
    const bit = this.pos & 7;
    this.pos += 8;
    if (bit === 0) return this.buf[byte];
    return ((this.buf[byte] << bit) | (this.buf[byte + 1] >>> (8 - bit))) & 0xff;
  }

  /** Raw char, signed. */
  RCd(): number {
    const v = this.RC();
    return v > 127 ? v - 256 : v;
  }

  /** Raw short (16 bits LE, unsigned). */
  RS(): number {
    const lo = this.RC();
    return lo | (this.RC() << 8);
  }

  /** Raw short, signed. */
  RSd(): number {
    const v = this.RS();
    return v > 32767 ? v - 65536 : v;
  }

  /** Raw short, big-endian (object-map section sizes and CRCs). */
  RS_BE(): number {
    const hi = this.RC();
    return (hi << 8) | this.RC();
  }

  /** Raw long (32 bits LE, unsigned). */
  RL(): number {
    const b0 = this.RC();
    const b1 = this.RC();
    const b2 = this.RC();
    const b3 = this.RC();
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  /** Raw long, signed. */
  RLd(): number {
    return this.RL() | 0;
  }

  /** Raw 64-bit LE unsigned, as a (possibly imprecise above 2^53) number. */
  RLL(): number {
    const lo = this.RL();
    const hi = this.RL();
    return hi * 4294967296 + lo;
  }

  /** Raw IEEE double (64 bits LE). */
  RD(): number {
    for (let i = 0; i < 8; i++) SCRATCH.setUint8(i, this.RC());
    return SCRATCH.getFloat64(0, true);
  }

  /** `n` raw bytes. */
  bytes(n: number): Uint8Array {
    if (n < 0) throw new DwgOverflowError();
    this.need(n * 8);
    const out = new Uint8Array(n);
    if ((this.pos & 7) === 0) {
      const start = this.pos >>> 3;
      out.set(this.buf.subarray(start, start + n));
      this.pos += n * 8;
    } else {
      for (let i = 0; i < n; i++) out[i] = this.RC();
    }
    return out;
  }

  /** Bit short (unsigned). */
  BS(): number {
    switch (this.BB()) {
      case 0:
        return this.RS();
      case 1:
        return this.RC();
      case 2:
        return 0;
      default:
        return 256;
    }
  }

  /** Bit short, signed. */
  BSd(): number {
    const v = this.BS();
    return v > 32767 ? v - 65536 : v;
  }

  /** Bit long (unsigned). */
  BL(): number {
    switch (this.BB()) {
      case 0:
        return this.RL();
      case 1:
        return this.RC();
      case 2:
        return 0;
      default:
        return 256;
    }
  }

  /** Bit long, signed. */
  BLd(): number {
    return this.BL() | 0;
  }

  /** Bit long long (3-bit byte count, then that many LE bytes). */
  BLL(): number {
    const len = (this.BB() << 1) | this.B();
    let result = 0;
    let mul = 1;
    for (let i = 0; i < len && i < 8; i++) {
      result += this.RC() * mul;
      mul *= 256;
    }
    return result;
  }

  /** Bit double. */
  BD(): number {
    switch (this.BB()) {
      case 0:
        return this.RD();
      case 1:
        return 1.0;
      case 2:
        return 0.0;
      default:
        // Code 3 is unused/invalid; LibreDWG yields NaN. Treat as 0 so geometry stays finite.
        return 0.0;
    }
  }

  /** Object type, R2010+ (2-bit selector + 1 or 2 bytes). */
  BOT(): number {
    switch (this.BB()) {
      case 0:
        return this.RC();
      case 1:
        return this.RC() + 0x1f0;
      default:
        return this.RS();
    }
  }

  /** Modular char (signed, 7 bits per byte, little-endian groups). */
  MC(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 5; i++) {
      let byte = this.RC();
      if (!(byte & 0x80)) {
        let negative = false;
        if (byte & 0x40) {
          negative = true;
          byte &= 0xbf;
        }
        result += byte * mul;
        return negative ? -result : result;
      }
      result += (byte & 0x7f) * mul;
      mul *= 128;
    }
    throw new DwgOverflowError('Invalid modular char');
  }

  /** Unsigned modular char. */
  UMC(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      const byte = this.RC();
      result += (byte & 0x7f) * mul;
      if (!(byte & 0x80)) return result;
      mul *= 128;
    }
    throw new DwgOverflowError('Invalid unsigned modular char');
  }

  /** Modular short (15 bits per word). */
  MS(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 2; i++) {
      const word = this.RS();
      result += (word & 0x7fff) * mul;
      if (!(word & 0x8000)) return result;
      mul *= 32768;
    }
    return result;
  }

  /** Bit double with default (`DD`). */
  DD(defaultValue: number): number {
    const code = this.BB();
    if (code === 0) return defaultValue;
    if (code === 3) return this.RD();
    SCRATCH.setFloat64(0, defaultValue, true);
    if (code === 2) {
      SCRATCH.setUint8(4, this.RC());
      SCRATCH.setUint8(5, this.RC());
      SCRATCH.setUint8(0, this.RC());
      SCRATCH.setUint8(1, this.RC());
      SCRATCH.setUint8(2, this.RC());
      SCRATCH.setUint8(3, this.RC());
    } else {
      SCRATCH.setUint8(0, this.RC());
      SCRATCH.setUint8(1, this.RC());
      SCRATCH.setUint8(2, this.RC());
      SCRATCH.setUint8(3, this.RC());
    }
    return SCRATCH.getFloat64(0, true);
  }

  /** Bit thickness. */
  BT(): number {
    if (this.ver >= R2000 && this.B()) return 0.0;
    return this.BD();
  }

  /** Bit extrusion. */
  BE(): { x: number; y: number; z: number } {
    if (this.ver >= R2000 && this.B()) return { x: 0, y: 0, z: 1 };
    const x = this.BD();
    const y = this.BD();
    let z = this.BD();
    if (x === 0 && y === 0) z = z <= 0 ? -1 : 1;
    return { x, y, z };
  }

  pt2RD(): { x: number; y: number } {
    const x = this.RD();
    return { x, y: this.RD() };
  }

  pt2BD(): { x: number; y: number } {
    const x = this.BD();
    return { x, y: this.BD() };
  }

  pt3RD(): { x: number; y: number; z: number } {
    const x = this.RD();
    const y = this.RD();
    return { x, y, z: this.RD() };
  }

  pt3BD(): { x: number; y: number; z: number } {
    const x = this.BD();
    const y = this.BD();
    return { x, y, z: this.BD() };
  }

  /** 2 bit doubles with defaults. */
  pt2DD(dx: number, dy: number): { x: number; y: number } {
    const x = this.DD(dx);
    return { x, y: this.DD(dy) };
  }

  /** Raw handle: code/size byte, then `size` big-endian bytes. */
  H(): DwgHandle {
    const first = this.RC();
    const size = first & 0x0f;
    const code = (first >>> 4) & 0x0f;
    if (size > 8) throw new DwgOverflowError('Invalid handle size');
    let value = 0;
    for (let i = 0; i < size; i++) value = value * 256 + this.RC();
    return { code, size, value };
  }

  /** 8-bit text (`TV`): bit-short length + bytes, decoded with the drawing codepage. */
  TV(): string {
    return decodeCodepageBytes(this.TVbytes(), this.codepage);
  }

  /** Raw bytes of an 8-bit text (`TV`), with trailing NULs stripped. */
  TVbytes(): Uint8Array {
    const len = this.BS();
    const raw = this.bytes(len);
    let n = raw.length;
    const nul = raw.indexOf(0);
    if (nul >= 0) n = nul;
    return n === raw.length ? raw : raw.subarray(0, n);
  }

  /** UTF-16LE text (`TU`): bit-short length (in code units) + units. */
  TU(): string {
    const len = this.BS();
    this.need(len * 16);
    let out = '';
    for (let i = 0; i < len; i++) {
      const cu = this.RS();
      if (cu === 0) {
        // Embedded terminator: consume the rest but stop appending.
        for (let j = i + 1; j < len; j++) this.RS();
        break;
      }
      out += String.fromCharCode(cu);
    }
    return out;
  }

  /** Variable text: UTF-16 from R2007 on, codepage text before. */
  T(): string {
    return this.ver >= R2007 ? this.TU() : this.TV();
  }

  /**
   * CMC colour. From R2004 the colour/book names are read from the string stream `str`
   * (which is this reader itself before R2007).
   */
  CMC(str: { T(): string } = this): DwgColor {
    const color: DwgColor = { index: this.BS(), rgb: 0, flag: 0, method: 0 };
    if (color.index > 32767) color.index -= 65536;
    if (this.ver >= R2004) {
      color.rgb = this.BL();
      color.method = color.rgb >>> 24;
      color.flag = this.RC();
      if (color.flag < 4) {
        if (color.flag & 1) color.name = str.T();
        if (color.flag & 2) color.bookName = str.T();
      } else {
        color.flag = 0;
      }
      if (color.method < 0xc0 || color.method > 0xc8) {
        color.method = 0xc2;
        color.rgb = (0xc2000000 | (color.rgb & 0xffffff)) >>> 0;
      }
    }
    return color;
  }
}

/** CRC-16 as used by DWG sections and the object map (seed is caller-supplied, usually 0xC0C1). */
const CRC16_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
    table[i] = c;
  }
  return table;
})();

export function crc16(seed: number, buf: Uint8Array, start: number, length: number): number {
  let crc = seed & 0xffff;
  const end = Math.min(buf.length, start + length);
  for (let i = start; i < end; i++) {
    crc = ((crc >>> 8) ^ CRC16_TABLE[(crc ^ buf[i]) & 0xff]) & 0xffff;
  }
  return crc;
}

/** Find a 16-byte sentinel at or after `from`; returns the offset just past it, or -1. */
export function findSentinel(buf: Uint8Array, sentinel: readonly number[], from = 0): number {
  const last = buf.length - sentinel.length;
  outer: for (let i = Math.max(0, from); i <= last; i++) {
    for (let j = 0; j < sentinel.length; j++) {
      if (buf[i + j] !== sentinel[j]) continue outer;
    }
    return i + sentinel.length;
  }
  return -1;
}
