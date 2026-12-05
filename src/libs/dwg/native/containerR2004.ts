/**
 * Desk2D native DWG reader — R2004-family container (AC1018, AC1024, AC1027, AC1032).
 *
 * R2004, R2010, R2013 and R2018 share one container: a plain 0x80-byte file header, an
 * XOR-"encrypted" 0x6C-byte header block at 0x80, a system section page map, a data section map
 * (section info) and data pages whose 32-byte headers are masked with their own file offset.
 * System pages and (usually) data pages are compressed with an LZ77 variant.
 *
 * The layout follows the Open Design Specification for .dwg files (section 4) and this module is
 * a derived work of GNU LibreDWG (`src/decode.c`: `decode_R2004_header`,
 * `read_R2004_section_map`, `read_R2004_section_info`, `read_2004_compressed_section`,
 * `decompress_R2004_section`; GPL-3.0-or-later, Copyright (C) Free Software Foundation, Inc.).
 */
import { R2004, R2010, R2013, R2018 } from './bits';
import {
  DwgFormatError,
  SECTION_CLASSES,
  SECTION_HANDLES,
  SECTION_HEADER,
  SECTION_OBJECTS,
  type DwgRawSections,
} from './sections';

/** Offset and size of the XOR-masked file header block. */
const ENCRYPTED_HEADER_OFFSET = 0x80;
const ENCRYPTED_HEADER_SIZE = 0x6c;
const FILE_ID = 'AcFssFcAJMB';

/** Page addresses in the page map are relative to the end of the 0x100-byte file header. */
const FIRST_PAGE_ADDRESS = 0x100;
const SYSTEM_PAGE_HEADER_SIZE = 20;
const DATA_PAGE_HEADER_SIZE = 32;

const PAGE_TYPE_PAGE_MAP = 0x41630e3b;
const PAGE_TYPE_SECTION_INFO = 0x4163003b;
const PAGE_TYPE_DATA = 0x4163043b;
const DATA_PAGE_MASK = 0x4164536b;

/** Section info "compressed" flag: 1 = stored, 2 = LZ77-compressed. */
const COMPRESSED = 2;

/** Hard cap for one assembled section (and for all sections together). */
const MAX_SECTION_SIZE = 0x7fffffff;
/**
 * Upper bound of the LZ77 expansion: a long back-reference adds at most 0xFF output bytes per
 * input byte, so `n` compressed bytes can never legitimately expand beyond this.
 */
const MAX_EXPANSION = 256;
const EXPANSION_SLACK = 0x400;

/** Sections without which a drawing cannot be decoded at all. */
const ESSENTIAL_SECTIONS: readonly string[] = [SECTION_HEADER, SECTION_CLASSES, SECTION_HANDLES, SECTION_OBJECTS];

const SUPPORTED_VERSIONS: readonly number[] = [R2004, R2010, R2013, R2018];

function u32(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function i32(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24);
}

/** 64-bit LE unsigned as a number; values above 2^53 lose precision but still compare as "huge". */
function u64(buf: Uint8Array, off: number): number {
  return u32(buf, off + 4) * 4294967296 + u32(buf, off);
}

/** Largest output a compressed run of `compressedSize` bytes can produce. */
function maxExpandedSize(compressedSize: number): number {
  return compressedSize * MAX_EXPANSION + EXPANSION_SLACK;
}

/** Allocate an output buffer; an allocation failure is reported as a format error. */
function allocate(size: number, what: string): Uint8Array {
  try {
    return new Uint8Array(size);
  } catch {
    throw new DwgFormatError(`DWG ${what} is too large to load`);
  }
}

/**
 * Undo the fixed XOR pad of the header block at 0x80. The pad is the byte stream of the classic
 * `seed = seed * 0x343fd + 0x269ec3` linear congruential generator, starting from seed 1.
 */
function decryptFileHeader(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(ENCRYPTED_HEADER_SIZE);
  let seed = 1;
  for (let i = 0; i < ENCRYPTED_HEADER_SIZE; i++) {
    seed = (Math.imul(seed, 0x343fd) + 0x269ec3) >>> 0;
    out[i] = bytes[ENCRYPTED_HEADER_OFFSET + i] ^ ((seed >>> 16) & 0xff);
  }
  return out;
}

/**
 * Decompress one R2004 LZ77 stream from `src[srcPos, srcEnd)` into `dst[dstStart, dstEnd)`.
 *
 * Returns the output position after the last byte written. The stream normally ends with opcode
 * 0x11; it also ends when the output window is full (a final literal or back-reference may be
 * padding that runs past the declared size, which is clamped). Back-references may only reach
 * back to `dstStart`, and every loop iteration consumes input, so corrupt data cannot read or
 * write out of bounds, nor loop forever.
 */
function decompress(
  src: Uint8Array,
  srcPos: number,
  srcEnd: number,
  dst: Uint8Array,
  dstStart: number,
  dstEnd: number,
): number {
  let ip = srcPos;
  let op = dstStart;

  const next = (): number => {
    if (ip >= srcEnd) throw new DwgFormatError('Truncated DWG compressed stream');
    return src[ip++];
  };
  /** Run length continuation: every 0x00 byte adds 0xFF, the first non-zero byte ends it. */
  const longLength = (): number => {
    let total = 0;
    let byte = next();
    while (byte === 0) {
      total += 0xff;
      byte = next();
    }
    return total + byte;
  };
  const literalLength = (opcode: number): number => {
    let length = opcode & 0x0f;
    if (length === 0) length = 0x0f + longLength();
    return length + 3;
  };
  const compressedBytes = (opcode: number, mask: number): number => {
    let length = opcode & mask;
    if (length === 0) length = mask + longLength();
    return length + 2;
  };
  /** Copy literal bytes; returns false when the output window filled up before the end. */
  const copyLiteral = (length: number): boolean => {
    if (length > srcEnd - ip) throw new DwgFormatError('Truncated DWG compressed stream');
    const n = Math.min(length, dstEnd - op);
    dst.set(src.subarray(ip, ip + n), op);
    ip += length;
    op += n;
    return n === length;
  };

  let opcode = next();
  if ((opcode & 0xf0) === 0) {
    if (!copyLiteral(literalLength(opcode))) return op;
    opcode = next();
  }

  while (opcode !== 0x11 && op < dstEnd) {
    let length: number;
    let offset: number;
    if (opcode >= 0x40) {
      length = (opcode >> 4) - 1;
      offset = (((opcode >> 2) & 3) | (next() << 2)) + 1;
    } else if (opcode >= 0x20) {
      length = compressedBytes(opcode, 0x1f);
      opcode = next();
      offset = ((opcode >> 2) | (next() << 6)) + 1;
    } else if (opcode >= 0x10) {
      length = compressedBytes(opcode, 7);
      offset = (opcode & 8) << 11;
      opcode = next();
      offset = (offset | (opcode >> 2) | (next() << 6)) + 0x4000;
    } else {
      throw new DwgFormatError(`Invalid DWG compression opcode 0x${opcode.toString(16)}`);
    }

    if (offset > op - dstStart) {
      throw new DwgFormatError('Invalid DWG compression back-reference');
    }
    const end = Math.min(op + length, dstEnd);
    if (offset >= end - op) {
      dst.copyWithin(op, op - offset, end - offset);
      op = end;
    } else {
      // Overlapping copy: freshly written bytes are read back (run-length extension).
      for (; op < end; op++) dst[op] = dst[op - offset];
    }

    // Trailing literal run: 1–3 bytes encoded in the low bits, or a separate literal opcode.
    let literal = opcode & 3;
    if (literal === 0) {
      if (ip >= srcEnd) break;
      opcode = next();
      if ((opcode & 0xf0) !== 0) continue;
      literal = literalLength(opcode);
    }
    if (!copyLiteral(literal)) break;
    if (ip >= srcEnd) break;
    opcode = next();
  }
  return op;
}

interface FileHeader {
  sectionMapId: number;
  /** File offset of the system section page map (already including the 0x100 base). */
  sectionMapAddress: number;
  sectionInfoId: number;
  sectionArraySize: number;
}

function readFileHeader(bytes: Uint8Array): FileHeader {
  const hdr = decryptFileHeader(bytes);
  for (let i = 0; i < FILE_ID.length; i++) {
    if (hdr[i] !== FILE_ID.charCodeAt(i)) {
      throw new DwgFormatError('Invalid DWG R2004 file header (bad file ID string)');
    }
  }
  return {
    sectionMapId: i32(hdr, 0x50),
    sectionMapAddress: u64(hdr, 0x54) + FIRST_PAGE_ADDRESS,
    sectionInfoId: i32(hdr, 0x5c),
    sectionArraySize: i32(hdr, 0x60),
  };
}

/** Read and decompress a system page (page map or section info) at `address`. */
function readSystemPage(bytes: Uint8Array, address: number, pageType: number, what: string): Uint8Array {
  if (address < 0 || address + SYSTEM_PAGE_HEADER_SIZE > bytes.length) {
    throw new DwgFormatError(`DWG ${what} lies outside the file`);
  }
  if (u32(bytes, address) !== pageType) {
    throw new DwgFormatError(`Invalid DWG ${what} page type`);
  }
  const decompressedSize = u32(bytes, address + 4);
  const compressedSize = u32(bytes, address + 8);
  const dataStart = address + SYSTEM_PAGE_HEADER_SIZE;
  if (compressedSize > bytes.length - dataStart) {
    throw new DwgFormatError(`Truncated DWG ${what}`);
  }
  if (decompressedSize > MAX_SECTION_SIZE || decompressedSize > maxExpandedSize(compressedSize)) {
    throw new DwgFormatError(`Implausible DWG ${what} size ${decompressedSize}`);
  }
  const out = allocate(decompressedSize, what);
  if (decompressedSize > 0) decompress(bytes, dataStart, dataStart + compressedSize, out, 0, decompressedSize);
  return out;
}

/**
 * Locate the page map. Some files store an address past the end of the file; like LibreDWG we
 * then search backwards on the 0x20-byte page grid for the page map type marker.
 */
function findPageMapAddress(bytes: Uint8Array, declared: number): number {
  if (declared + SYSTEM_PAGE_HEADER_SIZE <= bytes.length && u32(bytes, declared) === PAGE_TYPE_PAGE_MAP) {
    return declared;
  }
  for (let pos = (bytes.length & ~0x1f) - 0x20; pos >= FIRST_PAGE_ADDRESS; pos -= 0x20) {
    if (pos + SYSTEM_PAGE_HEADER_SIZE <= bytes.length && u32(bytes, pos) === PAGE_TYPE_PAGE_MAP) return pos;
  }
  throw new DwgFormatError('DWG section page map not found');
}

/**
 * Decode the system section page map: (page number, size) pairs whose file addresses accumulate
 * from 0x100. Negative page numbers are gaps and carry 16 more bytes (parent/left/right/0).
 * Returns the absolute file offset of every page, keyed by page number.
 */
function readPageMap(bytes: Uint8Array, header: FileHeader): Map<number, number> {
  const address = findPageMapAddress(bytes, header.sectionMapAddress);
  const map = readSystemPage(bytes, address, PAGE_TYPE_PAGE_MAP, 'section page map');
  const pages = new Map<number, number>();
  // Every page occupies at least 0x20 bytes of the file, which bounds the number of entries.
  const maxEntries = Math.floor(bytes.length / 0x20) + 0x400;
  let entries = 0;
  let pageAddress = FIRST_PAGE_ADDRESS;
  let pos = 0;
  while (pos + 8 <= map.length) {
    if (++entries > maxEntries) {
      throw new DwgFormatError('DWG section page map has more pages than the file can hold');
    }
    const number = i32(map, pos);
    const size = u32(map, pos + 4);
    pos += 8;
    if (number > 0 && !pages.has(number)) pages.set(number, pageAddress);
    // Page numbers beyond the declared array size are stale entries that occupy no file space.
    if (number <= header.sectionArraySize) pageAddress += size;
    if (number < 0 && pos + 16 <= map.length) pos += 16;
  }
  // The page map lists itself; trust the address the header (or the search) gave us.
  if (pages.has(header.sectionMapId)) pages.set(header.sectionMapId, address);
  return pages;
}

interface SectionDescription {
  name: string;
  size: number;
  maxDecompressedSize: number;
  /** 1 = pages are stored verbatim, 2 = pages are LZ77-compressed. */
  compressed: number;
  /** Page numbers of the section's data pages (gaps removed), in file order. */
  pages: number[];
}

function readFixedName(buf: Uint8Array, off: number, length: number): string {
  let name = '';
  for (let i = 0; i < length; i++) {
    const c = buf[off + i];
    if (c === 0) break;
    name += String.fromCharCode(c);
  }
  return name;
}

/** Decode the data section map ("section info"): one description plus page list per section. */
function readSectionInfo(bytes: Uint8Array, header: FileHeader, pages: Map<number, number>): SectionDescription[] {
  const hasMarker = (address: number | undefined): address is number =>
    address !== undefined && address + 4 <= bytes.length && u32(bytes, address) === PAGE_TYPE_SECTION_INFO;
  let address = pages.get(header.sectionInfoId);
  if (!hasMarker(address)) {
    // Repair a wrong section info id by looking for the page that carries the type marker.
    address = undefined;
    for (const candidate of pages.values()) {
      if (hasMarker(candidate)) {
        address = candidate;
        break;
      }
    }
    if (address === undefined) throw new DwgFormatError('DWG data section map not found');
  }
  const info = readSystemPage(bytes, address, PAGE_TYPE_SECTION_INFO, 'data section map');
  if (info.length < 20) throw new DwgFormatError('Truncated DWG data section map');

  const count = u32(info, 0);
  const sections: SectionDescription[] = [];
  let pos = 20;
  for (let i = 0; i < count; i++) {
    if (pos + 96 > info.length) throw new DwgFormatError('Truncated DWG data section map');
    const section: SectionDescription = {
      size: u64(info, pos),
      maxDecompressedSize: u32(info, pos + 12),
      compressed: u32(info, pos + 20),
      name: readFixedName(info, pos + 32, 64),
      pages: [],
    };
    let pageCount = u32(info, pos + 8);
    pos += 96;
    for (let j = 0; j < pageCount; j++) {
      if (pos + 16 > info.length) throw new DwgFormatError('Truncated DWG data section map');
      // Page entry: number, data size, 64-bit start offset (repeated in the page's own header).
      const number = i32(info, pos);
      pos += 16;
      if (number < 0) {
        pageCount++; // gap entry, not counted in the page count
        continue;
      }
      section.pages.push(number);
    }
    sections.push(section);
  }
  return sections;
}

interface DataPage {
  /** File offset of the page payload (just past the 32-byte header). */
  dataOffset: number;
  /** Size of the payload in the file (the compressed size for compressed sections). */
  dataSize: number;
  /** Start offset of the page's data inside the assembled section. */
  startOffset: number;
  /** Number of section bytes this page may fill, starting at `startOffset`. */
  capacity: number;
}

interface AssemblyState {
  /** Page numbers already consumed by a section; a page can belong to one section only. */
  usedPages: Set<number>;
  /** Remaining number of bytes all assembled sections together may still allocate. */
  budget: number;
}

/** Unmask and validate the 32-byte header of a data page. */
function readDataPageHeader(bytes: Uint8Array, address: number, section: SectionDescription): DataPage {
  if (address + DATA_PAGE_HEADER_SIZE > bytes.length) {
    throw new DwgFormatError(`DWG section ${section.name}: page lies outside the file`);
  }
  const mask = (DATA_PAGE_MASK ^ address) >>> 0;
  if ((u32(bytes, address) ^ mask) >>> 0 !== PAGE_TYPE_DATA) {
    throw new DwgFormatError(`DWG section ${section.name}: invalid data page header`);
  }
  // Header words: page type, section number, data size, size of the page in the file, start
  // offset, then checksums. The size at +12 is NOT the decompressed size: a compressed page
  // expands to (at most) one "max decompressed size" block of its section.
  const dataSize = (u32(bytes, address + 8) ^ mask) >>> 0;
  const startOffset = (u32(bytes, address + 16) ^ mask) >>> 0;
  const dataOffset = address + DATA_PAGE_HEADER_SIZE;
  if (dataSize > bytes.length - dataOffset) {
    throw new DwgFormatError(`DWG section ${section.name}: truncated data page`);
  }
  return { dataOffset, dataSize, startOffset, capacity: 0 };
}

/** Decompress/copy all pages of one section to their start offsets and return the payload. */
function assembleSection(
  bytes: Uint8Array,
  section: SectionDescription,
  pages: Map<number, number>,
  state: AssemblyState,
): Uint8Array {
  if (section.size > MAX_SECTION_SIZE) {
    throw new DwgFormatError(`DWG section ${section.name}: implausible size`);
  }
  if (section.pages.length === 0) {
    if (section.size === 0) return new Uint8Array(0);
    throw new DwgFormatError(`DWG section ${section.name}: no data pages`);
  }

  const compressed = section.compressed === COMPRESSED;
  const dataPages: DataPage[] = [];
  for (const number of section.pages) {
    const address = pages.get(number);
    if (address === undefined) {
      throw new DwgFormatError(`DWG section ${section.name}: page ${number} is not in the page map`);
    }
    if (state.usedPages.has(number)) {
      throw new DwgFormatError(`DWG section ${section.name}: page ${number} is used twice`);
    }
    state.usedPages.add(number);
    dataPages.push(readDataPageHeader(bytes, address, section));
  }
  // Pages are listed in arbitrary order; their start offsets define where the data goes.
  dataPages.sort((a, b) => a.startOffset - b.startOffset);

  let allocSize = section.size;
  let producible = 0;
  for (let i = 0; i < dataPages.length; i++) {
    const page = dataPages[i];
    if (compressed) {
      // A compressed page fills the room up to the next page: normally exactly one "max
      // decompressed size" block, the last one being padded beyond the section size.
      const room =
        i + 1 < dataPages.length
          ? dataPages[i + 1].startOffset - page.startOffset
          : Math.max(section.size - page.startOffset, section.maxDecompressedSize);
      page.capacity = Math.min(room, maxExpandedSize(page.dataSize));
    } else {
      page.capacity = page.dataSize;
    }
    producible += page.capacity;
    allocSize = Math.max(allocSize, page.startOffset + page.capacity);
  }
  // The buffer may not be larger than what the pages can actually produce (plus slack), so a
  // tiny corrupt file cannot request a huge zero-filled allocation.
  if (allocSize > MAX_SECTION_SIZE || allocSize > state.budget || allocSize > producible + 0x8000) {
    throw new DwgFormatError(`DWG section ${section.name}: implausible size`);
  }
  state.budget -= allocSize;

  const out = allocate(allocSize, `section ${section.name}`);
  for (const page of dataPages) {
    if (compressed) {
      decompress(
        bytes,
        page.dataOffset,
        page.dataOffset + page.dataSize,
        out,
        page.startOffset,
        page.startOffset + page.capacity,
      );
    } else {
      out.set(bytes.subarray(page.dataOffset, page.dataOffset + page.dataSize), page.startOffset);
    }
  }
  return allocSize === section.size ? out : out.subarray(0, section.size);
}

function parseVersion(bytes: Uint8Array): number {
  if (bytes.length < 6 || bytes[0] !== 0x41 || bytes[1] !== 0x43) {
    throw new DwgFormatError('Not a DWG file');
  }
  let version = 0;
  for (let i = 2; i < 6; i++) {
    const digit = bytes[i] - 0x30;
    if (digit < 0 || digit > 9) throw new DwgFormatError('Not a DWG file');
    version = version * 10 + digit;
  }
  if (!SUPPORTED_VERSIONS.includes(version)) {
    throw new DwgFormatError(`DWG version AC${version} does not use the R2004 container`);
  }
  return version;
}

/**
 * Decode the container of an R2004, R2010, R2013 or R2018 DWG file into its named sections.
 *
 * Every named section of the data section map is returned fully assembled. A damaged or
 * unsupported optional section (preview, summary info, …) is left out; a damaged or missing
 * essential section (`AcDb:Header`, `AcDb:Classes`, `AcDb:Handles`, `AcDb:AcDbObjects`) throws.
 *
 * @throws DwgFormatError when the file is not an R2004-family DWG or is structurally invalid.
 */
export function readR2004Sections(bytes: Uint8Array): DwgRawSections {
  const version = parseVersion(bytes);
  if (bytes.length < FIRST_PAGE_ADDRESS + SYSTEM_PAGE_HEADER_SIZE) {
    throw new DwgFormatError('Truncated DWG file header');
  }
  const maintVersion = bytes[0x0b];
  const codepage = bytes[0x13] | (bytes[0x14] << 8);

  const header = readFileHeader(bytes);
  const pages = readPageMap(bytes, header);
  const descriptions = readSectionInfo(bytes, header, pages);

  const state: AssemblyState = {
    usedPages: new Set<number>(),
    budget: Math.min(MAX_SECTION_SIZE, maxExpandedSize(bytes.length)),
  };
  const sections = new Map<string, Uint8Array>();
  for (const description of descriptions) {
    if (description.name === '' || sections.has(description.name)) continue;
    try {
      sections.set(description.name, assembleSection(bytes, description, pages, state));
    } catch (err) {
      if (!(err instanceof DwgFormatError) || ESSENTIAL_SECTIONS.includes(description.name)) throw err;
    }
  }
  for (const name of ESSENTIAL_SECTIONS) {
    if (!sections.has(name)) throw new DwgFormatError(`DWG section ${name} is missing`);
  }
  return { version, maintVersion, codepage, sections };
}
