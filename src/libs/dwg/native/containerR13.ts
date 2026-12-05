/**
 * Desk2D native DWG reader — R13/R14/R2000 container (AC1012, AC1014, AC1015).
 *
 * These releases store everything in one flat file: a small file header with a section locator
 * table, followed by the header variables, the class table, the object map and the objects
 * themselves. Object-map offsets are absolute file offsets, so the whole file doubles as the
 * objects section. Layout per the Open Design Specification for .dwg files (section 3) and
 * GNU LibreDWG (`src/decode.c`: `decode_R13_R2000`; GPL-3.0-or-later, Copyright (C) Free
 * Software Foundation, Inc.), of which this module is a derived work.
 */
import { R13, R14, R2000 } from './bits';
import {
  DwgFormatError,
  SECTION_AUXHEADER,
  SECTION_CLASSES,
  SECTION_HANDLES,
  SECTION_HEADER,
  SECTION_OBJECTS,
  SECTION_TEMPLATE,
  type DwgRawSections,
} from './sections';

const SUPPORTED: Record<string, number> = { AC1012: R13, AC1014: R14, AC1015: R2000 };

/** Section locator record numbers. */
const LOCATOR_NAMES: Record<number, string> = {
  0: SECTION_HEADER,
  1: SECTION_CLASSES,
  2: SECTION_HANDLES,
  4: SECTION_TEMPLATE,
  5: SECTION_AUXHEADER,
};

function u32(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

/** Split an R13–R2000 DWG file into its named sections. */
export function readR13Sections(bytes: Uint8Array): DwgRawSections {
  if (bytes.length < 0x19 + 3 * 9) throw new DwgFormatError('DWG file is too short');
  const magic = String.fromCharCode(...bytes.subarray(0, 6));
  const version = SUPPORTED[magic];
  if (!version) throw new DwgFormatError(`Not an R13–R2000 DWG file ("${magic}")`);
  const maintVersion = bytes[0x12];
  const codepage = bytes[0x13] | (bytes[0x14] << 8);
  const count = u32(bytes, 0x15);
  if (count < 3 || count > 16 || 0x19 + count * 9 > bytes.length) {
    throw new DwgFormatError(`DWG section locator count ${count} out of range`);
  }
  const sections = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const rec = 0x19 + i * 9;
    const name = LOCATOR_NAMES[bytes[rec]];
    const address = u32(bytes, rec + 1);
    const size = u32(bytes, rec + 5);
    if (!name || sections.has(name)) continue;
    if (address === 0 || size === 0) continue;
    if (address > bytes.length || size > bytes.length - address) {
      if (name === SECTION_TEMPLATE || name === SECTION_AUXHEADER) continue;
      throw new DwgFormatError(`DWG section "${name}" lies outside the file`);
    }
    sections.set(name, bytes.subarray(address, address + size));
  }
  for (const required of [SECTION_HEADER, SECTION_CLASSES, SECTION_HANDLES]) {
    if (!sections.has(required)) throw new DwgFormatError(`DWG section "${required}" is missing`);
  }
  sections.set(SECTION_OBJECTS, bytes);
  return { version, maintVersion, codepage, sections };
}
