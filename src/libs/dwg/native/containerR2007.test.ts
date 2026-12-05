import { describe, expect, it } from 'vitest';
import { readR2007Sections } from './containerR2007';
import {
  DwgFormatError,
  SECTION_APPINFO,
  SECTION_AUXHEADER,
  SECTION_CLASSES,
  SECTION_HANDLES,
  SECTION_HEADER,
  SECTION_OBJECTS,
  SECTION_PREVIEW,
  SECTION_SUMMARY,
  parseObjectMap,
  peekObjectRecord,
  type DwgRawSections,
} from './sections';

interface NodeDirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}
interface NodeFs {
  readFileSync(path: string): Uint8Array;
  readdirSync(path: string, options: { withFileTypes: true }): NodeDirent[];
}
const fsModuleName = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsModuleName)) as NodeFs;

const FIXTURE = 'test-lab/corpus/public/dwg/r2007-ac1021-example.dwg';

/**
 * Optional local-only validation: `;`-separated directories that are scanned recursively for
 * `.dwg` files. Files that are not AC1021 are skipped. Nothing about them is ever committed.
 */
const EXTRA_CORPUS = (
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DWG_EXTRA_CORPUS ?? ''
)
  .split(';')
  .map((dir) => dir.trim())
  .filter(Boolean);

const HEADER_SENTINEL = [
  0xcf, 0x7b, 0x1f, 0x23, 0xfd, 0xde, 0x38, 0xa9, 0x5f, 0x7c, 0x68, 0xb8, 0x4e, 0x6d, 0x33, 0x5f,
];
const CLASSES_SENTINEL = [
  0x8d, 0xa1, 0xc4, 0xb8, 0xc4, 0xa9, 0xf8, 0xc5, 0xc0, 0xdc, 0xf4, 0x5f, 0xe7, 0xcf, 0xb6, 0x8a,
];

const REQUIRED = [SECTION_HEADER, SECTION_CLASSES, SECTION_HANDLES, SECTION_OBJECTS];

function loadFixture(): Uint8Array {
  return new Uint8Array(fs.readFileSync(FIXTURE));
}

function isAc1021(bytes: Uint8Array): boolean {
  return bytes.length >= 6 && String.fromCharCode(...bytes.subarray(0, 6)) === 'AC1021';
}

/** Fast byte-wise equality (vitest's deep equality is slow on large typed arrays). */
function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Every object-map entry must point at an object record that declares the very same handle. */
function checkObjectMap(raw: DwgRawSections): { entries: number; mismatches: number } {
  const objects = raw.sections.get(SECTION_OBJECTS)!;
  const entries = parseObjectMap(raw.sections.get(SECTION_HANDLES)!);
  let mismatches = 0;
  for (const entry of entries) {
    let handle = -1;
    try {
      handle = peekObjectRecord(objects, entry.offset, raw.version).handle;
    } catch {
      // counted as a mismatch below
    }
    if (handle !== entry.handle) mismatches++;
  }
  return { entries: entries.length, mismatches };
}

/** Small deterministic PRNG (xorshift32) so corruption tests are reproducible. */
function prng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
}

/** Runs the decoder and returns the sections, or `null` when it rejected the input cleanly. */
function decodeOrReject(bytes: Uint8Array): DwgRawSections | null {
  try {
    return readR2007Sections(bytes);
  } catch (err) {
    expect(err).toBeInstanceOf(DwgFormatError);
    return null;
  }
}

function listDwgFiles(dir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) listDwgFiles(path, out);
    else if (entry.isFile() && /\.dwg$/i.test(entry.name)) out.push(path);
  }
}

describe('native DWG reader — R2007 (AC1021) container', () => {
  it('decodes the file header fields and every named section', () => {
    const bytes = loadFixture();
    const raw = readR2007Sections(bytes);
    expect(raw.version).toBe(1021);
    expect(raw.maintVersion).toBe(bytes[0x12]);
    expect(raw.codepage).toBe(30);

    for (const name of [
      ...REQUIRED,
      SECTION_PREVIEW,
      SECTION_SUMMARY,
      SECTION_AUXHEADER,
      SECTION_APPINFO,
      'AcDb:AppInfoHistory',
      'AcDb:RevHistory',
      'AcDb:ObjFreeSpace',
      'AcDb:Template',
    ]) {
      expect(raw.sections.has(name), name).toBe(true);
    }
    // Sections come back at exactly their declared data size.
    expect(raw.sections.get(SECTION_HEADER)!.length).toBe(852);
    expect(raw.sections.get(SECTION_CLASSES)!.length).toBe(4538);
    expect(raw.sections.get(SECTION_HANDLES)!.length).toBe(1739);
    expect(raw.sections.get(SECTION_OBJECTS)!.length).toBe(417109);
    expect(raw.sections.get(SECTION_PREVIEW)!.length).toBe(302255);
  });

  it('yields header and class sections that start with their begin sentinels', () => {
    const raw = readR2007Sections(loadFixture());
    expect(Array.from(raw.sections.get(SECTION_HEADER)!.subarray(0, 16))).toEqual(HEADER_SENTINEL);
    expect(Array.from(raw.sections.get(SECTION_CLASSES)!.subarray(0, 16))).toEqual(CLASSES_SENTINEL);
  });

  it('yields an object map whose every entry points at the object with that handle', () => {
    const { entries, mismatches } = checkObjectMap(readR2007Sections(loadFixture()));
    expect(entries).toBe(540);
    expect(mismatches).toBe(0);
  });

  it('falls back to the duplicate page map when the primary copy is damaged', () => {
    const bytes = loadFixture();
    const clean = readR2007Sections(bytes);
    // The primary page map of this fixture is the first page, right after the file header.
    bytes.fill(0, 0x480, 0x880);
    const recovered = readR2007Sections(bytes);
    expect([...recovered.sections.keys()]).toEqual([...clean.sections.keys()]);
    for (const [name, data] of clean.sections) {
      expect(sameBytes(recovered.sections.get(name), data), name).toBe(true);
    }
  });

  it('rejects input that is not an AC1021 container', () => {
    expect(() => readR2007Sections(new Uint8Array(0))).toThrow(DwgFormatError);
    expect(() => readR2007Sections(new TextEncoder().encode('AC1021'))).toThrow(DwgFormatError);
    const other = loadFixture();
    other.set(new TextEncoder().encode('AC1018'), 0);
    expect(() => readR2007Sections(other)).toThrow(DwgFormatError);
  });

  it('rejects garbage behind a valid magic quickly', () => {
    const started = performance.now();
    for (let seed = 1; seed <= 24; seed++) {
      const next = prng(seed);
      const bytes = new Uint8Array(0x480 + (next() % 0x20000));
      for (let i = 0; i < bytes.length; i++) bytes[i] = next() & 0xff;
      bytes.set(new TextEncoder().encode('AC1021'), 0);
      expect(() => readR2007Sections(bytes)).toThrow(DwgFormatError);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('rejects truncated files, or reads them completely when only trailing duplicates are lost', () => {
    const bytes = loadFixture();
    const clean = readR2007Sections(bytes);
    const started = performance.now();
    let rejected = 0;
    for (const cut of [1, 6, 0x7f, 0x80, 0x200, 0x457, 0x480, 0x500, 0x880, 0x1000]) {
      expect(() => readR2007Sections(bytes.subarray(0, cut))).toThrow(DwgFormatError);
      rejected++;
    }
    for (let step = 1; step < 48; step++) {
      const raw = decodeOrReject(bytes.subarray(0, Math.floor((bytes.length * step) / 48)));
      if (!raw) {
        rejected++;
        continue;
      }
      // Whatever survives is intact: required sections are byte-identical to the full read.
      for (const name of REQUIRED) {
        expect(sameBytes(raw.sections.get(name), clean.sections.get(name)), name).toBe(true);
      }
    }
    expect(rejected).toBeGreaterThan(10);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('never fails with anything but DwgFormatError on corrupted files', () => {
    const original = loadFixture();
    const next = prng(0x2007);
    const started = performance.now();
    let rejected = 0;
    for (let round = 0; round < 160; round++) {
      const bytes = original.slice();
      // Half of the rounds hit the RS-coded header and page map, the rest anywhere in the file.
      const span = round % 2 === 0 ? 0x880 - 0x80 : bytes.length - 6;
      const base = round % 2 === 0 ? 0x80 : 6;
      const start = base + (next() % span);
      const length = 1 + (next() % 64);
      for (let i = start; i < Math.min(bytes.length, start + length); i++) bytes[i] = next() & 0xff;
      const raw = decodeOrReject(bytes);
      if (!raw) rejected++;
      else for (const name of REQUIRED) expect(raw.sections.has(name), name).toBe(true);
    }
    expect(rejected).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(10000);
  });

  it.skipIf(EXTRA_CORPUS.length === 0)(
    'decodes every AC1021 drawing of the optional DWG_EXTRA_CORPUS directories',
    () => {
      const files: string[] = [];
      for (const dir of EXTRA_CORPUS) listDwgFiles(dir.replace(/[\\/]+$/, ''), files);
      // Failures are reported by ordinal and size only: corpus file names may be private.
      const failures: string[] = [];
      let decoded = 0;
      let skipped = 0;
      files.forEach((file, index) => {
        const bytes = new Uint8Array(fs.readFileSync(file));
        if (!isAc1021(bytes)) {
          skipped++;
          return;
        }
        const label = `file #${index + 1} (${bytes.length} bytes)`;
        try {
          const raw = readR2007Sections(bytes);
          const { entries, mismatches } = checkObjectMap(raw);
          if (entries === 0 || mismatches > 0) failures.push(`${label}: ${mismatches}/${entries} handle mismatches`);
          else decoded++;
        } catch (err) {
          failures.push(`${label}: ${(err as Error).message}`);
        }
      });
      console.info(
        `DWG_EXTRA_CORPUS: ${decoded + failures.length} AC1021 files, ${decoded} passed, ` +
          `${failures.length} failed, ${skipped} skipped (other DWG versions)`,
      );
      expect(failures).toEqual([]);
      expect(decoded).toBeGreaterThan(0);
    },
    300000,
  );
});
