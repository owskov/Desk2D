/**
 * Desk2D native DWG reader — entry point.
 *
 * Reads an R13–R2018 DWG file (AC1012–AC1032) straight from its bytes, without WebAssembly:
 * container → named sections → header variables, classes and objects → drawing database.
 *
 * The file-format knowledge in this directory was derived from GNU LibreDWG
 * (GPL-3.0-or-later, Copyright (C) Free Software Foundation, Inc.) and the Open Design
 * Alliance "Open Design Specification for .dwg files".
 */
import { R13, R14, R2000, R2004, R2007, R2010, R2013, R2018 } from './bits';
import { readR13Sections } from './containerR13';
import { readR2004Sections } from './containerR2004';
import { readR2007Sections } from './containerR2007';
import { buildNativeDatabase, type NativeBuildOptions, type NativeDwgBuild } from './database';
import { decodeClassesSection, decodeHeaderSection } from './header';
import { decodeObjects } from './objects';
import { DwgFormatError, type DwgRawSections } from './sections';

export { DwgFormatError } from './sections';
export type {
  NativeAng2Ln,
  NativeBuildOptions,
  NativeDwgBuild,
  NativeDwgDatabase,
  NativeLayoutPlotSettings,
  NativeStyleExtra,
} from './database';

export interface NativeDwgResult extends NativeDwgBuild {
  /** DWG release number from the magic, e.g. 1015 for AC1015. */
  version: number;
  /** Number of objects in the object map. */
  objectCount: number;
  /** Objects whose record could not be framed or decoded at all. */
  failedObjectCount: number;
  /** Objects whose data ended before all of their fields were read. */
  truncatedObjectCount: number;
}

const SUPPORTED = new Set([R13, R14, R2000, R2004, R2007, R2010, R2013, R2018]);

/** DWG release number from the 6-byte `AC10xx` magic, or 0 when the bytes are not a DWG file. */
export function sniffDwgVersion(bytes: Uint8Array): number {
  if (bytes.length < 6 || bytes[0] !== 0x41 || bytes[1] !== 0x43) return 0;
  let n = 0;
  for (let i = 2; i < 6; i++) {
    const d = bytes[i] - 0x30;
    if (d < 0 || d > 9) return 0;
    n = n * 10 + d;
  }
  return n;
}

/** True when {@link parseDwgNative} can read this release (R13 through R2018). */
export function isNativeDwgVersion(version: number): boolean {
  return SUPPORTED.has(version);
}

export function readDwgSections(bytes: Uint8Array): DwgRawSections {
  const version = sniffDwgVersion(bytes);
  if (!SUPPORTED.has(version)) {
    throw new DwgFormatError(`Unsupported DWG version AC${version || '????'}`);
  }
  if (version <= R2000) return readR13Sections(bytes);
  if (version === R2007) return readR2007Sections(bytes);
  return readR2004Sections(bytes);
}

export function parseDwgNative(bytes: Uint8Array, options: NativeBuildOptions = {}): NativeDwgResult {
  const raw = readDwgSections(bytes);
  const headerVars = decodeHeaderSection(raw);
  const classes = decodeClassesSection(raw);
  const decoded = decodeObjects(raw, classes);
  const build = buildNativeDatabase(decoded.objects, headerVars, raw.version, options);
  return {
    ...build,
    version: raw.version,
    objectCount: decoded.objects.length + decoded.failed,
    failedObjectCount: decoded.failed,
    truncatedObjectCount: decoded.objects.reduce((n, o) => n + (o.f.__truncated ? 1 : 0), 0),
  };
}
