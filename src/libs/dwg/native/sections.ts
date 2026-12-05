/**
 * Desk2D native DWG reader — container-independent section model and object map.
 *
 * Every DWG container generation (R13–R2000 flat file, R2004/R2010+ encrypted page map,
 * R2007 Reed-Solomon pages) is reduced to the same set of named, fully decompressed section
 * payloads. Layout knowledge was cross-checked against GNU LibreDWG (`src/decode.c`,
 * GPL-3.0-or-later, Copyright (C) Free Software Foundation, Inc.), of which this is a derived work.
 */
import { BitReader, crc16, DwgOverflowError, R2000, R2007, R2010 } from './bits';

export const SECTION_HEADER = 'AcDb:Header';
export const SECTION_CLASSES = 'AcDb:Classes';
export const SECTION_HANDLES = 'AcDb:Handles';
export const SECTION_OBJECTS = 'AcDb:AcDbObjects';
export const SECTION_PREVIEW = 'AcDb:Preview';
export const SECTION_SUMMARY = 'AcDb:SummaryInfo';
export const SECTION_AUXHEADER = 'AcDb:AuxHeader';
export const SECTION_APPINFO = 'AcDb:AppInfo';
export const SECTION_TEMPLATE = 'AcDb:Template';

/**
 * Named, fully decompressed/decoded section payloads of one DWG file.
 *
 * Object offsets in the object map are relative to the start of `SECTION_OBJECTS`
 * (for R13–R2000 that section is the whole file, so the offsets are file offsets).
 */
export interface DwgRawSections {
  /** DWG release from the `AC10xx` magic, e.g. 1015, 1018, 1021, 1024, 1027, 1032. */
  version: number;
  /** Maintenance release byte from the file header (offset 0x12; selects some section layouts). */
  maintVersion: number;
  /** Drawing codepage number from the file header (30 = ANSI_1252). */
  codepage: number;
  sections: Map<string, Uint8Array>;
}

export class DwgFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DwgFormatError';
  }
}

export interface ObjectMapEntry {
  handle: number;
  /** Byte offset of the object record inside `SECTION_OBJECTS`. */
  offset: number;
}

/**
 * Decode the object map ("handles" section): a sequence of pages, each a big-endian RS size,
 * (handle delta UMC, offset delta MC) pairs, and a big-endian CRC. Deltas restart on every page,
 * and an empty page ends the map. A map that is cut short or fails a page CRC is rejected: its
 * missing entries would otherwise be objects that silently vanish from the drawing.
 */
export function parseObjectMap(buf: Uint8Array, start = 0, end = buf.length): ObjectMapEntry[] {
  const entries: ObjectMapEntry[] = [];
  let pos = start;
  for (;;) {
    if (pos + 2 > end) throw new DwgFormatError('Object map ends without its closing page');
    // The size counts its own two bytes but not the CRC that follows the page.
    const pageSize = (buf[pos] << 8) | buf[pos + 1];
    if (pageSize < 2 || pageSize > 2040) throw new DwgFormatError(`Object map page size ${pageSize} out of range`);
    const pageEnd = pos + pageSize;
    if (pageEnd + 2 > end) throw new DwgFormatError('Object map page is truncated');
    if (crc16(0xc0c1, buf, pos, pageSize) !== ((buf[pageEnd] << 8) | buf[pageEnd + 1])) {
      throw new DwgFormatError('Object map page fails its CRC');
    }
    if (pageSize === 2) break;
    const dat = new BitReader(buf, R2000, (pos + 2) * 8, pageEnd * 8);
    let handle = 0;
    let offset = 0;
    try {
      while (dat.bytePos < pageEnd) {
        handle += dat.UMC();
        offset += dat.MC();
        entries.push({ handle, offset });
      }
    } catch (err) {
      if (!(err instanceof DwgOverflowError)) throw err;
      throw new DwgFormatError('Object map entry runs past its page');
    }
    pos = pageEnd + 2;
  }
  return entries;
}

export interface ObjectRecordHead {
  /** Object data size in bytes (excludes the size prefix and the trailing CRC). */
  size: number;
  /** Object type number (fixed type < 500, class index + 500 otherwise). */
  type: number;
  /** Handle the object declares for itself (0 when it could not be read). */
  handle: number;
  /** Bit offset of the first byte of object data inside the objects buffer. */
  dataBitPos: number;
}

/**
 * Read just the record head of the object at `offset` (size, type and own handle).
 * Used to validate container decoding: the handle must equal the object-map handle.
 */
export function peekObjectRecord(objects: Uint8Array, offset: number, ver: number): ObjectRecordHead {
  const dat = new BitReader(objects, ver, offset * 8);
  const size = dat.MS();
  let handleStreamBits = 0;
  if (ver >= R2010) handleStreamBits = dat.UMC();
  const dataBitPos = dat.pos;
  const type = ver >= R2010 ? dat.BOT() : dat.BS();
  let handle = 0;
  try {
    if (ver >= R2000 && ver <= R2007) dat.RL(); // bitsize
    void handleStreamBits;
    handle = dat.H().value;
  } catch (err) {
    if (!(err instanceof DwgOverflowError)) throw err;
  }
  return { size, type, handle, dataBitPos };
}

/** True from R2007 on, where strings live in a separate per-object string stream. */
export function hasStringStream(ver: number): boolean {
  return ver >= R2007;
}
