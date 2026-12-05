/**
 * Desk2D native DWG reader — R2007 (AC1021) container decoder.
 *
 * AC1021 is the only DWG generation with this container: the file header, the page map and the
 * section map are Reed-Solomon(255,239) coded, data pages are Reed-Solomon(255,251) coded, the RS
 * blocks of a page are byte-interleaved, and the payload is packed with the R2007-specific
 * literal/copy opcode scheme. This module undoes all of that and returns the raw section payloads.
 *
 * The layout follows the Open Design Specification for .dwg files (section 5) and the code is a
 * port of GNU LibreDWG (`src/decode_r2007.c`, GPL-3.0-or-later, Copyright (C) Free Software
 * Foundation, Inc.), of which this module is a derived work.
 */
import { DwgOverflowError, R2007 } from './bits';
import {
  DwgFormatError,
  SECTION_CLASSES,
  SECTION_HANDLES,
  SECTION_HEADER,
  SECTION_OBJECTS,
  type DwgRawSections,
} from './sections';

/** Offset of the RS-coded file header. */
const FILE_HEADER_OFFSET = 0x80;
/** Size of the RS-coded file header: 3 interleaved 255-byte blocks, padded to a multiple of 8. */
const FILE_HEADER_CODED_SIZE = 0x3d8;
/** Page offsets from the page map are relative to this address (header + 0x28 check bytes). */
const PAGES_BASE = 0x480;
/** Decompressed file header: 34 little-endian 64-bit fields. */
const FILE_HEADER_SIZE = 0x110;

/** Data bytes per RS(255,239) block (file header and system pages). */
const RS_SYSTEM_DATA = 239;
/** Data bytes per RS(255,251) block (data pages). */
const RS_PAGE_DATA = 251;
const RS_CODEWORD = 255;

/** Fixed part of a section map record: 8 64-bit fields. */
const SECTION_RECORD_SIZE = 64;
/** A page record inside a section map record: 7 64-bit fields. */
const SECTION_PAGE_RECORD_SIZE = 56;
/** Section names are short (`AcDb:…`); anything longer is a corrupt map. */
const MAX_SECTION_NAME_BYTES = 512;

/** `Encoding` field of a section map record. */
const ENCODING_RAW = 1;
const ENCODING_RS = 4;

/**
 * Upper bound for the summed size of all decoded sections. Real drawings decode to a small
 * multiple of their file size (verbatim pages are 1:1, compressed pages a few times), so this
 * leaves two orders of magnitude of headroom while still rejecting corrupt size fields before
 * anything is allocated.
 */
function decodeBudget(fileSize: number): number {
  return 0x1000000 + fileSize * 256;
}

function fail(message: string): never {
  throw new DwgFormatError(`R2007: ${message}`);
}

/** Little-endian signed 64-bit integer as a number (exact up to 2^53, which bounds checks need). */
function readInt64(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 8 > buf.length) fail('read past the end of a system page');
  const lo = (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0;
  const hi = buf[offset + 4] | (buf[offset + 5] << 8) | (buf[offset + 6] << 16) | (buf[offset + 7] << 24);
  return hi * 4294967296 + lo;
}

function isSize(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

/** Round up to a multiple (arithmetic, so it stays correct beyond 32 bits). */
function roundUp(value: number, multiple: number): number {
  return Math.ceil(value / multiple) * multiple;
}

/**
 * Source index for every destination byte of a literal run. The compressor stores literals
 * shuffled: full 32-byte chunks have their four 8-byte quarters reversed, and every shorter
 * tail length has its own fixed pattern (LibreDWG `copy_compressed_bytes`).
 */
const LITERAL_CHUNK = 32;
const LITERAL_ORDER: Uint8Array[] = (() => {
  // [count, sourceOffset] steps per tail length. Counts 2 and 3 copy reversed, 16 swaps its two
  // 8-byte halves, 1/4/8 copy straight.
  const steps: Record<number, number[][]> = {
    1: [[1, 0]],
    2: [[2, 0]],
    3: [[3, 0]],
    4: [[4, 0]],
    5: [[1, 4], [4, 0]],
    6: [[1, 5], [4, 1], [1, 0]],
    7: [[2, 5], [4, 1], [1, 0]],
    8: [[8, 0]],
    9: [[1, 8], [8, 0]],
    10: [[1, 9], [8, 1], [1, 0]],
    11: [[2, 9], [8, 1], [1, 0]],
    12: [[4, 8], [8, 0]],
    13: [[1, 12], [4, 8], [8, 0]],
    14: [[1, 13], [4, 9], [8, 1], [1, 0]],
    15: [[2, 13], [4, 9], [8, 1], [1, 0]],
    16: [[16, 0]],
    17: [[8, 9], [1, 8], [8, 0]],
    18: [[1, 17], [16, 1], [1, 0]],
    19: [[3, 16], [16, 0]],
    20: [[4, 16], [16, 0]],
    21: [[1, 20], [4, 16], [16, 0]],
    22: [[2, 20], [4, 16], [16, 0]],
    23: [[3, 20], [4, 16], [16, 0]],
    24: [[8, 16], [16, 0]],
    25: [[8, 17], [1, 16], [16, 0]],
    26: [[1, 25], [8, 17], [1, 16], [16, 0]],
    27: [[2, 25], [8, 17], [1, 16], [16, 0]],
    28: [[4, 24], [8, 16], [16, 0]],
    29: [[1, 28], [4, 24], [8, 16], [16, 0]],
    30: [[2, 28], [4, 24], [8, 16], [16, 0]],
    31: [[1, 30], [4, 26], [8, 18], [16, 2], [2, 0]],
    32: [[16, 16], [16, 0]],
  };
  const tables: Uint8Array[] = [new Uint8Array(0)];
  for (let length = 1; length <= LITERAL_CHUNK; length++) {
    const order = new Uint8Array(length);
    let d = 0;
    for (const [count, from] of steps[length]) {
      for (let k = 0; k < count; k++) {
        if (count === 2 || count === 3) order[d++] = from + count - 1 - k;
        else if (count === 16) order[d++] = from + ((k + 8) & 15);
        else order[d++] = from + k;
      }
    }
    tables.push(order);
  }
  return tables;
})();

function copyLiteral(dst: Uint8Array, dp: number, src: Uint8Array, sp: number, length: number): void {
  const chunk = LITERAL_ORDER[LITERAL_CHUNK];
  while (length >= LITERAL_CHUNK) {
    for (let k = 0; k < LITERAL_CHUNK; k++) dst[dp + k] = src[sp + chunk[k]];
    dp += LITERAL_CHUNK;
    sp += LITERAL_CHUNK;
    length -= LITERAL_CHUNK;
  }
  const order = LITERAL_ORDER[length];
  for (let k = 0; k < length; k++) dst[dp + k] = src[sp + order[k]];
}

/**
 * R2007 decompression of `src[srcStart, srcEnd)` into `dst[dstStart, dstEnd)`.
 * Returns the position just past the last byte written. Every loop iteration consumes source
 * bytes, so the run time is bounded by the source and destination sizes.
 */
function decompress(
  src: Uint8Array,
  srcStart: number,
  srcEnd: number,
  dst: Uint8Array,
  dstStart: number,
  dstEnd: number,
): number {
  if (srcEnd - srcStart < 2) fail('compressed stream is too short');
  let sp = srcStart;
  let dp = dstStart;
  let length = 0;
  let offset = 0;
  let opcode = src[sp++];

  if ((opcode & 0xf0) === 0x20) {
    if (srcEnd - sp < 3) fail('compressed stream is truncated');
    sp += 2;
    length = src[sp++] & 0x07;
    if (length === 0) fail('compressed stream starts with an empty literal');
  }

  // Decodes one copy instruction (LibreDWG `read_instructions`); updates opcode/offset/length.
  const readInstruction = (): void => {
    switch (opcode >> 4) {
      case 0:
        if (srcEnd - sp < 2) fail('compressed stream is truncated');
        length = (opcode & 0x0f) + 0x13;
        offset = src[sp++];
        opcode = src[sp++];
        length += (opcode >> 3) & 0x10;
        offset += ((opcode & 0x78) << 5) + 1;
        break;
      case 1:
        if (srcEnd - sp < 2) fail('compressed stream is truncated');
        length = (opcode & 0x0f) + 3;
        offset = src[sp++];
        opcode = src[sp++];
        offset += ((opcode & 0xf8) << 5) + 1;
        break;
      case 2:
        if (srcEnd - sp < 3) fail('compressed stream is truncated');
        offset = src[sp++];
        offset |= src[sp++] << 8;
        length = opcode & 7;
        if ((opcode & 8) === 0) {
          opcode = src[sp++];
          length += opcode & 0xf8;
        } else {
          if (srcEnd - sp < 2) fail('compressed stream is truncated');
          offset++;
          length += src[sp++] << 3;
          opcode = src[sp++];
          length += ((opcode & 0xf8) << 8) + 0x100;
        }
        break;
      default:
        if (srcEnd - sp < 1) fail('compressed stream is truncated');
        length = opcode >> 4;
        offset = opcode & 15;
        opcode = src[sp++];
        offset += ((opcode & 0xf8) << 1) + 1;
        break;
    }
  };

  while (sp < srcEnd) {
    if (length === 0) {
      // Literal run length: opcode + 8, extended by one byte and then 16-bit words.
      length = opcode + 8;
      if (length === 0x17) {
        if (sp >= srcEnd) fail('compressed stream is truncated');
        let n = src[sp++];
        length += n;
        if (n === 0xff) {
          do {
            if (srcEnd - sp < 2) fail('compressed stream is truncated');
            n = src[sp] | (src[sp + 1] << 8);
            sp += 2;
            length += n;
          } while (n === 0xffff);
        }
      }
    }
    if (length > dstEnd - dp || length > srcEnd - sp) fail('literal run overflows its page');
    copyLiteral(dst, dp, src, sp, length);
    dp += length;
    sp += length;
    length = 0;
    if (sp >= srcEnd) break;

    opcode = src[sp++];
    readInstruction();
    for (;;) {
      if (length > dstEnd - dp) fail('copy run overflows its page');
      if (offset > dp - dstStart) fail('copy run starts before its page');
      if (offset >= length) {
        dst.copyWithin(dp, dp - offset, dp - offset + length);
      } else {
        // Overlapping copy repeats the last `offset` bytes; must go byte by byte.
        for (let k = 0; k < length; k++) dst[dp + k] = dst[dp + k - offset];
      }
      dp += length;
      length = opcode & 7;
      if (length !== 0 || sp >= srcEnd) break;
      opcode = src[sp++];
      if (opcode >> 4 === 0) break;
      if (opcode >> 4 === 0x0f) opcode &= 0x0f;
      readInstruction();
    }
  }
  return dp;
}

/**
 * Undo the Reed-Solomon block interleaving: byte `j` of block `i` is stored at `i + j * blocks`.
 * Only the data bytes are extracted (no error correction, the parity bytes are skipped) and only
 * the first `wanted` of them, so the work is bounded by what the caller will actually use.
 */
function deinterleave(
  src: Uint8Array,
  start: number,
  available: number,
  blocks: number,
  dataSize: number,
  wanted: number,
): Uint8Array {
  if (blocks <= 0 || blocks * dataSize > available) fail('Reed-Solomon page exceeds its page size');
  const count = Math.min(wanted, blocks * dataSize);
  const out = new Uint8Array(count);
  let o = 0;
  for (let i = 0; i < blocks && o < count; i++) {
    const n = Math.min(dataSize, count - o);
    let s = start + i;
    for (let j = 0; j < n; j++) {
      out[o++] = src[s];
      s += blocks;
    }
  }
  return out;
}

/** The fields of the decoded file header (34 in all) that the container layer needs. */
interface FileHeader {
  pagesMapCorrection: number;
  /** Offset of the duplicate page map, relative to `PAGES_BASE`. */
  pagesMap2Offset: number;
  pagesMapOffset: number;
  pagesMapSizeComp: number;
  pagesMapSizeUncomp: number;
  sectionsMapSizeComp: number;
  /** Page id of the duplicate section map. */
  sectionsMap2Id: number;
  sectionsMapId: number;
  sectionsMapSizeUncomp: number;
  sectionsMapCorrection: number;
}

function readFileHeader(bytes: Uint8Array): FileHeader {
  if (bytes.length < PAGES_BASE) fail('file is too short for a file header');
  const coded = deinterleave(
    bytes,
    FILE_HEADER_OFFSET,
    FILE_HEADER_CODED_SIZE,
    3,
    RS_SYSTEM_DATA,
    3 * RS_SYSTEM_DATA,
  );
  // 0: sequence CRC, 8: sequence key, 16: compressed-data CRC, 24: compressed length, 28: length 2.
  const comprLen = coded[24] | (coded[25] << 8) | (coded[26] << 16) | (coded[27] << 24);
  const header = new Uint8Array(FILE_HEADER_SIZE);
  if (comprLen > 0) {
    const end = 32 + Math.min(comprLen, coded.length - 32);
    if (decompress(coded, 32, end, header, 0, FILE_HEADER_SIZE) !== FILE_HEADER_SIZE) {
      fail('file header is shorter than declared');
    }
  } else {
    // A non-positive length marks a header that is stored uncompressed.
    header.set(coded.subarray(32, 32 + FILE_HEADER_SIZE));
  }

  const field = (index: number): number => readInt64(header, index * 8);
  const size = bytes.length;
  const fh: FileHeader = {
    pagesMapCorrection: field(3),
    pagesMap2Offset: field(5),
    pagesMapOffset: field(7),
    pagesMapSizeComp: field(10),
    pagesMapSizeUncomp: field(11),
    sectionsMapSizeComp: field(22),
    sectionsMap2Id: field(23),
    sectionsMapId: field(24),
    sectionsMapSizeUncomp: field(25),
    sectionsMapCorrection: field(27),
  };
  if (
    !isSize(fh.pagesMapOffset, size) ||
    !isSize(fh.pagesMap2Offset, size) ||
    !isSize(fh.pagesMapSizeComp, size) ||
    !isSize(fh.pagesMapSizeUncomp, size) ||
    !isSize(fh.sectionsMapSizeComp, size) ||
    !isSize(fh.sectionsMapSizeUncomp, size) ||
    !isSize(fh.pagesMapCorrection, size) ||
    !isSize(fh.sectionsMapCorrection, size)
  ) {
    fail('file header holds out-of-range sizes');
  }
  return fh;
}

/**
 * Read a system page (page map or section map): RS(255,239) blocks, interleaved, holding the
 * compressed payload repeated `repeatCount` times. Returns exactly `sizeUncomp` bytes.
 */
function readSystemPage(
  bytes: Uint8Array,
  offset: number,
  sizeComp: number,
  sizeUncomp: number,
  repeatCount: number,
): Uint8Array {
  if (sizeComp <= 0 || sizeUncomp <= 0 || repeatCount <= 0) fail('empty system page');
  if (offset < 0 || offset >= bytes.length) fail('system page lies outside the file');
  // Pre-RS size: the compressed size rounded up to 8, times the repeat ("correction") factor.
  const preSize = roundUp(sizeComp, 8) * repeatCount;
  const blocks = Math.ceil(preSize / RS_SYSTEM_DATA);
  if (blocks * RS_SYSTEM_DATA > bytes.length - offset) fail('system page is truncated');
  const out = new Uint8Array(sizeUncomp);
  if (sizeComp < sizeUncomp) {
    const pre = deinterleave(bytes, offset, bytes.length - offset, blocks, RS_SYSTEM_DATA, sizeComp);
    const end = decompress(pre, 0, pre.length, out, 0, sizeUncomp);
    if (end !== sizeUncomp) fail('system page is shorter than declared');
  } else {
    const pre = deinterleave(bytes, offset, bytes.length - offset, blocks, RS_SYSTEM_DATA, sizeUncomp);
    if (pre.length < sizeUncomp) fail('system page is shorter than declared');
    out.set(pre);
  }
  return out;
}

/**
 * The page map and the section map are both stored twice. Read the primary copy and fall back to
 * the duplicate when the primary is damaged; `offsets` are absolute, `undefined` = no such copy.
 */
function readFromCopies<T>(offsets: (number | undefined)[], read: (offset: number) => T): T {
  let firstError: DwgFormatError | undefined;
  for (const offset of offsets) {
    if (offset === undefined) continue;
    try {
      return read(offset);
    } catch (err) {
      if (!(err instanceof DwgFormatError)) throw err;
      firstError ??= err;
    }
  }
  throw firstError ?? new DwgFormatError('R2007: system page is missing');
}

interface FilePage {
  /** Absolute file offset. */
  offset: number;
  /** Size on disk, including RS parity and padding. */
  size: number;
}

/** Page map: (size, id) pairs; pages follow each other on disk starting at `PAGES_BASE`. */
function readPagesMap(bytes: Uint8Array, fh: FileHeader, offset: number): Map<number, FilePage> {
  const data = readSystemPage(bytes, offset, fh.pagesMapSizeComp, fh.pagesMapSizeUncomp, fh.pagesMapCorrection);
  return parsePagesMap(data, bytes.length);
}

function parsePagesMap(data: Uint8Array, fileSize: number): Map<number, FilePage> {
  const pages = new Map<number, FilePage>();
  let offset = PAGES_BASE;
  for (let pos = 0; pos + 16 <= data.length; pos += 16) {
    const size = readInt64(data, pos);
    const id = readInt64(data, pos + 8);
    if (!isSize(size, fileSize)) fail('page map holds an out-of-range page size');
    // Negative ids are free pages; they still occupy space. The first page with an id wins.
    if (!pages.has(id)) pages.set(id, { offset, size });
    offset += size;
  }
  return pages;
}

interface SectionPage {
  /** Offset of this page's data inside the assembled section. */
  offset: number;
  id: number;
  uncompSize: number;
  compSize: number;
}

interface Section {
  name: string;
  dataSize: number;
  encoding: number;
  pages: SectionPage[];
}

function readSectionsMap(bytes: Uint8Array, fh: FileHeader, offset: number): Section[] {
  const data = readSystemPage(
    bytes,
    offset,
    fh.sectionsMapSizeComp,
    fh.sectionsMapSizeUncomp,
    fh.sectionsMapCorrection,
  );
  return parseSectionsMap(data, bytes.length);
}

function parseSectionsMap(data: Uint8Array, fileSize: number): Section[] {
  const budget = decodeBudget(fileSize);
  const sections: Section[] = [];
  let pos = 0;
  while (pos + SECTION_RECORD_SIZE <= data.length) {
    const dataSize = readInt64(data, pos);
    // +8 max page size, +16 encrypted, +24 hash code, +40 unknown
    const nameLength = readInt64(data, pos + 32);
    const encoding = readInt64(data, pos + 48);
    const numPages = readInt64(data, pos + 56);
    pos += SECTION_RECORD_SIZE;

    if (!isSize(dataSize, budget)) fail('section map holds an out-of-range section size');
    if (!isSize(nameLength, MAX_SECTION_NAME_BYTES) || nameLength > data.length - pos) {
      fail('section map holds an out-of-range name length');
    }
    // UTF-16LE, NUL terminated; the length is in bytes.
    let name = '';
    for (let k = 0; k + 1 < nameLength; k += 2) {
      const unit = data[pos + k] | (data[pos + k + 1] << 8);
      if (unit === 0) break;
      name += String.fromCharCode(unit);
    }
    pos += nameLength;

    if (!isSize(numPages, (data.length - pos) / SECTION_PAGE_RECORD_SIZE)) {
      fail('section map holds an out-of-range page count');
    }
    const sectionPages: SectionPage[] = [];
    let pagesTotal = 0;
    for (let i = 0; i < numPages; i++) {
      // +8 page size, +40 checksum, +48 CRC
      const page: SectionPage = {
        offset: readInt64(data, pos),
        id: readInt64(data, pos + 16),
        uncompSize: readInt64(data, pos + 24),
        compSize: readInt64(data, pos + 32),
      };
      pos += SECTION_PAGE_RECORD_SIZE;
      if (
        !isSize(page.offset, dataSize) ||
        !isSize(page.uncompSize, dataSize - page.offset) ||
        !isSize(page.compSize, fileSize)
      ) {
        fail(`section ${name || '(unnamed)'} holds an out-of-range page`);
      }
      // Pages never overlap, so together they cannot exceed the section; this also bounds the
      // decoding work for a corrupt map that lists the same range over and over.
      pagesTotal += page.uncompSize;
      if (pagesTotal > dataSize) fail(`section ${name || '(unnamed)'} pages exceed its size`);
      sectionPages.push(page);
    }
    sections.push({ name, dataSize, encoding, pages: sectionPages });
  }
  return sections;
}

/** Size on disk of an RS(255,251)-coded data page holding `compSize` payload bytes. */
function rsCodedPageSize(compSize: number): number {
  const blocks = Math.ceil(roundUp(compSize, 8) / RS_PAGE_DATA);
  return roundUp(blocks * RS_CODEWORD, 32);
}

/** Decode one data page into `out[page.offset, page.offset + page.uncompSize)`. */
function readDataPage(
  bytes: Uint8Array,
  section: Section,
  page: SectionPage,
  filePage: FilePage,
  out: Uint8Array,
): void {
  if (page.uncompSize === 0) return;
  if (page.compSize === 0) fail(`section ${section.name} has an empty page`);
  if (filePage.offset >= bytes.length) fail(`section ${section.name} has a page outside the file`);
  const available = Math.min(filePage.size, bytes.length - filePage.offset);
  const compressed = page.compSize < page.uncompSize;

  // RS coding is independent of compression. The section's Encoding field says which one applies
  // (4 = RS, 1 = stored verbatim); when it is neither, an uncompressed page counts as RS coded if
  // its size on disk is exactly the RS-coded size of its payload.
  let rsCoded: boolean;
  if (section.encoding === ENCODING_RS) rsCoded = true;
  else if (section.encoding === ENCODING_RAW) rsCoded = compressed;
  else rsCoded = compressed || filePage.size === rsCodedPageSize(page.compSize);

  if (!rsCoded) {
    if (page.uncompSize > available) fail(`section ${section.name} has a truncated page`);
    out.set(bytes.subarray(filePage.offset, filePage.offset + page.uncompSize), page.offset);
    return;
  }

  const blocks = Math.ceil(roundUp(page.compSize, 8) / RS_PAGE_DATA);
  if (blocks * RS_PAGE_DATA > available) fail(`section ${section.name} has a truncated page`);
  if (compressed) {
    const pre = deinterleave(bytes, filePage.offset, available, blocks, RS_PAGE_DATA, page.compSize);
    const end = decompress(pre, 0, pre.length, out, page.offset, page.offset + page.uncompSize);
    if (end !== page.offset + page.uncompSize) fail(`section ${section.name} has a short page`);
  } else {
    const pre = deinterleave(bytes, filePage.offset, available, blocks, RS_PAGE_DATA, page.uncompSize);
    if (pre.length < page.uncompSize) fail(`section ${section.name} has a short page`);
    out.set(pre, page.offset);
  }
}

/** Sections a drawing cannot be read without; any damage to them is fatal. */
const REQUIRED_SECTIONS: readonly string[] = [SECTION_HEADER, SECTION_CLASSES, SECTION_HANDLES, SECTION_OBJECTS];

/**
 * Decode the container of an AC1021 (AutoCAD 2007–2009) drawing into its named sections.
 *
 * Throws `DwgFormatError` for anything that is not a structurally valid AC1021 file, including
 * files whose header, classes, object map or objects section is missing or damaged. A damaged
 * auxiliary section (preview, summary info, …) is left out of the result instead, so a drawing
 * with, say, a broken thumbnail still opens.
 */
export function readR2007Sections(bytes: Uint8Array): DwgRawSections {
  if (bytes.length < 6) fail('file is too short');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  if (magic !== 'AC1021') fail(`not an AC1021 file (magic ${JSON.stringify(magic)})`);
  if (bytes.length < PAGES_BASE) fail('file is too short for a file header');

  try {
    const fh = readFileHeader(bytes);
    const pages = readFromCopies(
      [PAGES_BASE + fh.pagesMapOffset, fh.pagesMap2Offset > 0 ? PAGES_BASE + fh.pagesMap2Offset : undefined],
      (offset) => readPagesMap(bytes, fh, offset),
    );
    const sectionMap = readFromCopies(
      [pages.get(fh.sectionsMapId)?.offset, pages.get(fh.sectionsMap2Id)?.offset],
      (offset) => readSectionsMap(bytes, fh, offset),
    );

    let budget = decodeBudget(bytes.length);
    const sections = new Map<string, Uint8Array>();
    for (const section of sectionMap) {
      // Unnamed records are placeholders; for duplicate names the first record wins.
      if (!section.name || sections.has(section.name)) continue;
      budget -= section.dataSize;
      if (budget < 0) fail('sections are implausibly large for the file size');
      try {
        const out = new Uint8Array(section.dataSize);
        for (const page of section.pages) {
          const filePage = pages.get(page.id);
          if (!filePage) fail(`section ${section.name} refers to a missing page`);
          readDataPage(bytes, section, page, filePage, out);
        }
        sections.set(section.name, out);
      } catch (err) {
        if (!(err instanceof DwgFormatError)) throw err;
        if (REQUIRED_SECTIONS.includes(section.name)) {
          throw new DwgFormatError(`${err.message} (in section ${section.name})`);
        }
      }
    }
    for (const name of REQUIRED_SECTIONS) {
      if (!sections.has(name)) fail(`section ${name} is missing`);
    }

    return {
      version: R2007,
      maintVersion: bytes[0x12],
      codepage: bytes[0x13] | (bytes[0x14] << 8),
      sections,
    };
  } catch (err) {
    if (err instanceof DwgFormatError) throw err;
    if (err instanceof DwgOverflowError || err instanceof RangeError) {
      throw new DwgFormatError(`R2007: ${err.message}`);
    }
    throw err;
  }
}
