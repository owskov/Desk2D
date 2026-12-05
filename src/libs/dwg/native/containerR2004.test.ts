import { describe, expect, it } from 'vitest';
import { readR2004Sections } from './containerR2004';
import {
  DwgFormatError,
  SECTION_AUXHEADER,
  SECTION_CLASSES,
  SECTION_HANDLES,
  SECTION_HEADER,
  SECTION_OBJECTS,
  SECTION_PREVIEW,
  SECTION_SUMMARY,
  parseObjectMap,
  peekObjectRecord,
} from './sections';

interface DirEntry {
  name: string;
  isDirectory(): boolean;
}
interface NodeFs {
  readFileSync(path: string): Uint8Array;
  readdirSync(path: string, options: { withFileTypes: true }): DirEntry[];
}

// The app has no Node typings, so `node:fs` is loaded through a non-literal specifier.
const fsModuleName = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsModuleName)) as NodeFs;
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

const FIXTURE_DIR = 'test-lab/corpus/public/dwg';

/** Public, redistributable fixtures: one per container version of the R2004 family. */
const FIXTURES = [
  { file: 'r2004-ac1018-example.dwg', version: 1018, objects: 735 },
  { file: 'r2010-ac1024-example.dwg', version: 1024, objects: 536 },
  { file: 'r2013-ac1027-example.dwg', version: 1027, objects: 481 },
  { file: 'r2018-ac1032-sample.dwg', version: 1032, objects: 842 },
] as const;

const HEADER_BEGIN_SENTINEL = [
  0xcf, 0x7b, 0x1f, 0x23, 0xfd, 0xde, 0x38, 0xa9, 0x5f, 0x7c, 0x68, 0xb8, 0x4e, 0x6d, 0x33, 0x5f,
];
const CLASS_BEGIN_SENTINEL = [
  0x8d, 0xa1, 0xc4, 0xb8, 0xc4, 0xa9, 0xf8, 0xc5, 0xc0, 0xdc, 0xf4, 0x5f, 0xe7, 0xcf, 0xb6, 0x8a,
];

const PAGE_MAP_MARKER = 0x41630e3b;
const SECTION_INFO_MARKER = 0x4163003b;

function loadFixture(file: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(`${FIXTURE_DIR}/${file}`));
}

function u32(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

/** File offset of the system page carrying `marker` (system pages sit on the 0x20-byte grid). */
function findSystemPage(bytes: Uint8Array, marker: number): number {
  for (let pos = 0x100; pos + 4 <= bytes.length; pos += 0x20) {
    if (u32(bytes, pos) === marker) return pos;
  }
  throw new Error('system page marker not found in fixture');
}

interface ContainerCheck {
  version: number;
  objects: number;
  mismatches: number;
}

/**
 * Decode the container and cross-check it: every object-map entry must point at an object
 * record that declares the very same handle. That only holds when the page map, section map,
 * page order and decompression are all correct.
 */
function checkContainer(bytes: Uint8Array): ContainerCheck {
  const raw = readR2004Sections(bytes);
  const header = raw.sections.get(SECTION_HEADER);
  const classes = raw.sections.get(SECTION_CLASSES);
  const handles = raw.sections.get(SECTION_HANDLES);
  const objects = raw.sections.get(SECTION_OBJECTS);
  if (!header || !classes || !handles || !objects) throw new Error('required section missing');
  expect(Array.from(header.subarray(0, 16))).toEqual(HEADER_BEGIN_SENTINEL);
  expect(Array.from(classes.subarray(0, 16))).toEqual(CLASS_BEGIN_SENTINEL);

  const entries = parseObjectMap(handles);
  let mismatches = 0;
  for (const entry of entries) {
    if (entry.offset < 0 || entry.offset >= objects.length) {
      mismatches++;
    } else if (peekObjectRecord(objects, entry.offset, raw.version).handle !== entry.handle) {
      mismatches++;
    }
  }
  return { version: raw.version, objects: entries.length, mismatches };
}

function expectFormatError(run: () => unknown): void {
  let thrown: unknown;
  try {
    run();
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(DwgFormatError);
}

/** Deterministic pseudo-random generator so the corruption tests are reproducible. */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

describe('@free2dcad/dwg — native R2004/R2010/R2013/R2018 container decoder', () => {
  for (const fixture of FIXTURES) {
    describe(fixture.file, () => {
      const bytes = loadFixture(fixture.file);

      it('reads the plain file header fields', () => {
        const raw = readR2004Sections(bytes);
        expect(raw.version).toBe(fixture.version);
        expect(raw.maintVersion).toBe(bytes[0x12]);
        expect(raw.codepage).toBe(30); // ANSI_1252
      });

      it('assembles every named section', () => {
        const raw = readR2004Sections(bytes);
        for (const name of [
          SECTION_HEADER,
          SECTION_CLASSES,
          SECTION_HANDLES,
          SECTION_OBJECTS,
          SECTION_AUXHEADER,
          SECTION_PREVIEW,
          SECTION_SUMMARY,
        ]) {
          expect(raw.sections.get(name)?.length, name).toBeGreaterThan(0);
        }
        for (const name of raw.sections.keys()) expect(name.startsWith('AcDb:')).toBe(true);
      });

      it('yields sections whose object map resolves every handle to its own object record', () => {
        const result = checkContainer(bytes);
        expect(result.version).toBe(fixture.version);
        expect(result.objects).toBe(fixture.objects);
        expect(result.mismatches).toBe(0);
      });

      it('rejects a truncated file with DwgFormatError', () => {
        for (const length of [bytes.length >> 1, bytes.length >> 2, 0x180, 0x100, 0x80, 6, 0]) {
          expectFormatError(() => readR2004Sections(bytes.subarray(0, length)));
        }
      });

      it('rejects a zeroed section page map or data section map with DwgFormatError', () => {
        for (const marker of [PAGE_MAP_MARKER, SECTION_INFO_MARKER]) {
          const damaged = bytes.slice();
          const start = findSystemPage(damaged, marker);
          damaged.fill(0, start, Math.min(damaged.length, start + 0x400));
          expectFormatError(() => readR2004Sections(damaged));
        }
      });

      it('rejects a corrupted encrypted file header with DwgFormatError', () => {
        const damaged = bytes.slice();
        damaged.fill(0, 0x80, 0x80 + 0x6c);
        expectFormatError(() => readR2004Sections(damaged));
      });

      it('never hangs or throws anything but DwgFormatError on corrupted input', () => {
        const random = makeRandom(fixture.version);
        const pageMap = findSystemPage(bytes, PAGE_MAP_MARKER);
        const sectionInfo = findSystemPage(bytes, SECTION_INFO_MARKER);
        // Regions that steer the decoder: file header, both system pages, and the whole file.
        const regions: Array<[number, number]> = [
          [0x80, 0x6c],
          [pageMap, 0x200],
          [sectionInfo, 0x400],
          [0x100, bytes.length - 0x100],
        ];
        const started = Date.now();
        let decoded = 0;
        let rejected = 0;
        for (let round = 0; round < 400; round++) {
          const damaged = bytes.slice();
          const [start, length] = regions[round % regions.length];
          const flips = 1 + (random() % 8);
          for (let i = 0; i < flips; i++) {
            const pos = start + (random() % length);
            if (pos < damaged.length) damaged[pos] = random() & 0xff;
          }
          try {
            readR2004Sections(damaged);
            decoded++;
          } catch (err) {
            expect(err).toBeInstanceOf(DwgFormatError);
            rejected++;
          }
        }
        expect(decoded + rejected).toBe(400);
        expect(rejected).toBeGreaterThan(0);
        expect(Date.now() - started).toBeLessThan(20_000);
      });
    });
  }

  it('rejects files that do not use the R2004 container', () => {
    expectFormatError(() => readR2004Sections(new Uint8Array(0)));
    expectFormatError(() => readR2004Sections(new TextEncoder().encode('not a drawing at all')));
    expectFormatError(() => readR2004Sections(loadFixture('r2000-ac1015-example.dwg')));
    expectFormatError(() => readR2004Sections(loadFixture('r2007-ac1021-example.dwg')));
  });

  it('rejects pseudo-random garbage behind a valid magic with DwgFormatError', () => {
    for (const magic of ['AC1018', 'AC1024', 'AC1027', 'AC1032']) {
      const random = makeRandom(magic.charCodeAt(5) + 7);
      const garbage = new Uint8Array(0x4000);
      for (let i = 0; i < garbage.length; i++) garbage[i] = random() >>> 24;
      garbage.set(new TextEncoder().encode(magic), 0);
      expectFormatError(() => readR2004Sections(garbage));
    }
  });

  /**
   * Optional local validation over extra corpora. `DWG_EXTRA_CORPUS` is a `;`-separated list of
   * directories that are scanned recursively for R2004-family `.dwg` files. File names are only
   * printed when `DWG_EXTRA_CORPUS_NAMES=1`, so private drawings stay anonymous in test output.
   */
  const extraDirs = (env.DWG_EXTRA_CORPUS ?? '')
    .split(';')
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);

  it.runIf(extraDirs.length > 0)(
    'decodes every R2004-family DWG found in DWG_EXTRA_CORPUS',
    () => {
      const showNames = env.DWG_EXTRA_CORPUS_NAMES === '1';
      const files: string[] = [];
      const scan = (dir: string): void => {
        let entries: DirEntry[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const path = `${dir}/${entry.name}`;
          if (entry.isDirectory()) scan(path);
          else if (entry.name.toLowerCase().endsWith('.dwg')) files.push(path);
        }
      };
      for (const dir of extraDirs) scan(dir);

      const tally = new Map<string, { pass: number; fail: number; objects: number }>();
      const failures: string[] = [];
      let index = 0;
      for (const file of files) {
        const bytes = new Uint8Array(fs.readFileSync(file));
        const magic = String.fromCharCode(...bytes.subarray(0, 6));
        if (!['AC1018', 'AC1024', 'AC1027', 'AC1032'].includes(magic)) continue;
        index++;
        const label = showNames ? file : `file #${index}`;
        const counts = tally.get(magic) ?? { pass: 0, fail: 0, objects: 0 };
        tally.set(magic, counts);
        let problem = '';
        try {
          const result = checkContainer(bytes);
          counts.objects += result.objects;
          if (result.objects === 0) problem = 'empty object map';
          else if (result.mismatches > 0) problem = `${result.mismatches}/${result.objects} handles mismatch`;
        } catch (err) {
          problem = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        }
        if (problem) {
          counts.fail++;
          failures.push(`${label} (${magic}, ${bytes.length} bytes): ${problem}`);
        } else {
          counts.pass++;
        }
      }
      for (const [magic, counts] of [...tally.entries()].sort()) {
        console.info(`DWG_EXTRA_CORPUS ${magic}: ${counts.pass} passed, ${counts.fail} failed, ${counts.objects} objects`);
      }
      expect(index).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    },
    600_000,
  );
});
