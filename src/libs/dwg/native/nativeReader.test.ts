import { describe, expect, it } from 'vitest';
import {
  parseDwgNativeToCadDocument,
  parseDwgViaLibreDwg,
  validateNativeDwgBudgets,
  type NativeDwgDocument,
} from '../reader';
import { DwgFormatError, isNativeDwgVersion, parseDwgNative, sniffDwgVersion } from './index';

interface DirEntry {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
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

/** Public, redistributable fixtures: one per DWG release the native reader supports. */
const FIXTURES = [
  { file: 'r13-ac1012-example.dwg', entities: 101, layers: 10, blocks: 5, layouts: 2, unknown: 4 },
  { file: 'r14-ac1014-example.dwg', entities: 101, layers: 10, blocks: 3, layouts: 2, unknown: 4 },
  { file: 'r2000-ac1015-example.dwg', entities: 101, layers: 10, blocks: 3, layouts: 2, unknown: 4 },
  { file: 'r2004-ac1018-example.dwg', entities: 101, layers: 10, blocks: 3, layouts: 2, unknown: 4 },
  { file: 'r2007-ac1021-example.dwg', entities: 101, layers: 10, blocks: 3, layouts: 2, unknown: 4 },
  { file: 'r2010-ac1024-example.dwg', entities: 101, layers: 10, blocks: 3, layouts: 2, unknown: 4 },
  { file: 'r2013-ac1027-example.dwg', entities: 101, layers: 10, blocks: 3, layouts: 2, unknown: 4 },
  { file: 'r2018-ac1032-sample.dwg', entities: 205, layers: 24, blocks: 12, layouts: 3, unknown: 8 },
] as const;

/** The same drawing saved by one CAD system as R14, R2000, R2004, R2007, R2010 and R2013. */
const SAME_DRAWING = FIXTURES.slice(1, 7).map((f) => f.file);

/**
 * Optional local-only validation: `;`-separated directories that are scanned recursively for
 * `.dwg` files. Nothing about them is ever committed, and failures are reported by ordinal only.
 */
const EXTRA_CORPUS = (env.DWG_EXTRA_CORPUS ?? '')
  .split(';')
  .map((dir) => dir.trim())
  .filter(Boolean);
/** Number of extra-corpus drawings allowed to differ (files the LibreDWG path itself misreads). */
const EXTRA_CORPUS_ALLOWED_DIFFS = Number(env.DWG_EXTRA_CORPUS_ALLOW_DIFFS ?? 0) || 0;

function loadFixture(file: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(`${FIXTURE_DIR}/${file}`));
}

function listDwgFiles(dir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) listDwgFiles(path, out);
    else if (entry.isFile() && /\.dwg$/i.test(entry.name)) out.push(path);
  }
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

/**
 * Replace generated ids by their order of first appearance (and drop timestamps) so two imports
 * of one drawing compare structurally.
 */
function normalizeDoc(doc: unknown): unknown {
  const ids = new Map<string, string>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.id === 'string' && !ids.has(record.id)) ids.set(record.id, `#${ids.size}`);
      for (const key of Object.keys(record)) collect(record[key]);
    }
  };
  collect(doc);
  const map = (value: unknown): unknown => {
    if (typeof value === 'string') return ids.get(value) ?? value;
    if (Array.isArray(value)) return value.map(map);
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(record)) {
        if (key === 'createdAt' || key === 'updatedAt' || key === 'modifiedAt') continue;
        out[ids.get(key) ?? key] = map(record[key]);
      }
      return out;
    }
    return value;
  };
  return map(doc);
}

/** Paths at which two normalized documents differ (numbers compare to 1e-9 relative). */
function diffValues(a: unknown, b: unknown, path = 'doc', out: string[] = [], limit = 12): string[] {
  if (out.length >= limit) return out;
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return out;
    if (Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) return out;
    out.push(`${path}: ${a} != ${b}`);
    return out;
  }
  if (a === b) return out;
  if (typeof a !== typeof b || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    out.push(`${path}: ${typeof a} != ${typeof b}`);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}.length: ${a.length} != ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diffValues(a[i], b[i], `${path}[${i}]`, out, limit);
    return out;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    for (const key of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
      diffValues(ra[key], rb[key], `${path}.${key}`, out, limit);
    }
    return out;
  }
  out.push(`${path}: values differ`);
  return out;
}

function histogram(result: NativeDwgDocument, key: (entity: Record<string, unknown>) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entity of result.doc.entities as unknown as Record<string, unknown>[]) {
    const k = key(entity);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([x], [y]) => (x < y ? -1 : 1)));
}

const entityKind = (entity: Record<string, unknown>): string =>
  entity.type === 'dimension' ? `dimension:${String(entity.dimType)}` : String(entity.type);

describe('native DWG reader — R13–R2018 drawings without WebAssembly', () => {
  it('recognises exactly the releases it can decode', () => {
    for (const fixture of FIXTURES) {
      expect(isNativeDwgVersion(sniffDwgVersion(loadFixture(fixture.file))), fixture.file).toBe(true);
    }
    for (const file of ['r09-ac1004-entities.dwg', 'r10-ac1006-entities.dwg', 'r11-ac1009-entities-2d.dwg']) {
      const bytes = loadFixture(file);
      expect(isNativeDwgVersion(sniffDwgVersion(bytes)), file).toBe(false);
      expect(() => parseDwgNative(bytes)).toThrow(DwgFormatError);
    }
    expect(sniffDwgVersion(new TextEncoder().encode('NOT_A_REAL_DWG'))).toBe(0);
    expect(sniffDwgVersion(new Uint8Array(3))).toBe(0);
  });

  for (const fixture of FIXTURES) {
    describe(fixture.file, () => {
      const bytes = loadFixture(fixture.file);

      it('decodes every object and produces the expected drawing', () => {
        const native = parseDwgNative(bytes);
        expect(native.objectCount).toBeGreaterThan(400);
        expect(native.failedObjectCount).toBe(0);
        expect(native.truncatedObjectCount).toBe(0);

        const result = parseDwgNativeToCadDocument(bytes, 'fixture');
        expect(result.incompleteObjectCount).toBe(0);
        expect(result.unknownEntityCount).toBe(fixture.unknown);
        expect(result.doc.name).toBe('fixture');
        expect(result.doc.entities.length).toBe(fixture.entities);
        expect(result.doc.layers.length).toBe(fixture.layers);
        expect(Object.keys(result.doc.blocks).length).toBe(fixture.blocks);
        expect(result.doc.layouts.length).toBe(fixture.layouts);

        // Every entity sits on a layer that exists: handle references were resolved, not defaulted.
        const layerNames = new Set(result.doc.layers.map((layer) => layer.name));
        for (const entity of result.doc.entities) expect(layerNames.has(entity.layer), entity.layer).toBe(true);
        expect(new Set(result.doc.entities.map((entity) => entity.layer)).size).toBeGreaterThan(3);
      });

      it('matches the LibreDWG WebAssembly import record for record', async () => {
        const wasm = await parseDwgViaLibreDwg(bytes, 'fixture.dwg');
        const native = parseDwgNativeToCadDocument(bytes, 'fixture', undefined, { legacyQuirks: true });
        expect(native.unknownEntityCount).toBe(wasm.unknownEntityCount);
        expect(diffValues(normalizeDoc(wasm.doc), normalizeDoc(native.doc))).toEqual([]);
      }, 60000);
    });
  }

  it('imports one drawing identically from every release it was saved as', () => {
    const imports = SAME_DRAWING.map((file) => parseDwgNativeToCadDocument(loadFixture(file), 'same'));
    const kinds = imports.map((result) => histogram(result, entityKind));
    const linetypes = imports.map((result) => histogram(result, (entity) => String(entity.linetype)));
    for (let i = 1; i < imports.length; i++) {
      expect(kinds[i], SAME_DRAWING[i]).toEqual(kinds[0]);
      expect(linetypes[i], SAME_DRAWING[i]).toEqual(linetypes[0]);
    }
    // BYBLOCK linetypes survive in every release (LibreDWG loses them from R2000 on).
    expect(linetypes[0].BYBLOCK).toBe(31);
    expect(linetypes[0].BYLAYER).toBe(70);
  });

  it('imports arc-length dimensions, which the LibreDWG path drops silently', () => {
    for (const file of SAME_DRAWING) {
      const bytes = loadFixture(file);
      const arcLength = (result: NativeDwgDocument) =>
        result.doc.entities.filter((entity) => entity.type === 'dimension' && entity.dimType === 'arcLength');
      const found = arcLength(parseDwgNativeToCadDocument(bytes, 'arc'));
      expect(found.length, file).toBe(1);
      const dim = found[0] as unknown as Record<string, { x: number; y: number }>;
      for (const point of [dim.p1, dim.p2, dim.p3, dim.textPos]) {
        expect(Number.isFinite(point.x) && Number.isFinite(point.y), file).toBe(true);
      }
      // The arc's centre is equidistant from both extension-line origins.
      const r1 = Math.hypot(dim.p2.x - dim.p1.x, dim.p2.y - dim.p1.y);
      const r2 = Math.hypot(dim.p3.x - dim.p1.x, dim.p3.y - dim.p1.y);
      expect(r1).toBeGreaterThan(0);
      expect(Math.abs(r1 - r2) / r1, file).toBeLessThan(1e-6);
      expect(arcLength(parseDwgNativeToCadDocument(bytes, 'arc', undefined, { legacyQuirks: true })).length).toBe(0);
    }
  });

  it('never hangs, and fails only with DwgFormatError, on corrupted or truncated drawings', () => {
    const started = performance.now();
    let rejected = 0;
    let survived = 0;
    for (const [index, fixture] of FIXTURES.entries()) {
      const original = loadFixture(fixture.file);
      const next = prng(0x13 + index);
      for (let round = 0; round < 60; round++) {
        let bytes = original.slice();
        const mode = round % 4;
        if (mode === 0) {
          for (let k = 1 + (next() % 8); k > 0; k--) bytes[6 + (next() % (bytes.length - 6))] = next() & 0xff;
        } else if (mode === 1) {
          const start = 6 + (next() % (bytes.length - 6));
          for (let i = start; i < Math.min(bytes.length, start + (next() % 512)); i++) bytes[i] = next() & 0xff;
        } else if (mode === 2) {
          const start = 6 + (next() % (bytes.length - 6));
          bytes.fill(0xff, start, Math.min(bytes.length, start + 64));
        } else {
          bytes = bytes.subarray(0, next() % bytes.length);
        }
        try {
          parseDwgNativeToCadDocument(bytes, 'fuzz');
          survived++;
        } catch (err) {
          expect(err, `${fixture.file} round ${round}`).toBeInstanceOf(DwgFormatError);
          rejected++;
        }
      }
    }
    expect(rejected).toBeGreaterThan(40);
    expect(survived).toBeGreaterThan(40);
    expect(performance.now() - started).toBeLessThan(30000);
  }, 60000);

  it('applies the table and MINSERT safety budgets before any expansion', () => {
    const database = (entities: unknown[]) => ({
      header: {},
      tables: { BLOCK_RECORD: { entries: [{ name: '*MODEL_SPACE', entities }] } },
      objects: {},
      entities: [],
    });
    expect(() =>
      validateNativeDwgBudgets(database([{ type: 'INSERT', rowCount: 3, columnCount: 4 }, { type: 'ACAD_TABLE', rowCount: 20, columnCount: 10 }])),
    ).not.toThrow();
    expect(() => validateNativeDwgBudgets(database([{ type: 'INSERT', rowCount: 1000, columnCount: 1000 }]))).toThrow(
      /ERR_DWG_MINSERT_BUDGET/,
    );
    // The budget is per document, not per entity.
    const grid = { type: 'INSERT', rowCount: 200, columnCount: 200 };
    expect(() => validateNativeDwgBudgets(database([grid]))).not.toThrow();
    expect(() => validateNativeDwgBudgets(database([grid, grid]))).toThrow(/ERR_DWG_MINSERT_BUDGET/);
    expect(() => validateNativeDwgBudgets(database([{ type: 'ACAD_TABLE', rowCount: 4000, columnCount: 400 }]))).toThrow(
      /ERR_DWG_TABLE_BUDGET/,
    );
    expect(() => validateNativeDwgBudgets(database([{ type: 'ACAD_TABLE', rowCount: 2, columnCount: 5000 }]))).toThrow(
      /ERR_DWG_TABLE_BUDGET/,
    );
  });

  it.skipIf(EXTRA_CORPUS.length === 0)(
    'matches LibreDWG on every R13+ drawing of the optional DWG_EXTRA_CORPUS directories',
    async () => {
      const files: string[] = [];
      for (const dir of EXTRA_CORPUS) listDwgFiles(dir.replace(/[\\/]+$/, ''), files);
      // Failures are reported by ordinal and size only: corpus file names may be private.
      const differing: string[] = [];
      const incomplete: string[] = [];
      let compared = 0;
      let identical = 0;
      for (const [index, file] of files.entries()) {
        const bytes = new Uint8Array(fs.readFileSync(file));
        if (!isNativeDwgVersion(sniffDwgVersion(bytes))) continue;
        const label = `file #${index + 1} (${bytes.length} bytes)`;
        let wasm: Awaited<ReturnType<typeof parseDwgViaLibreDwg>> | null = null;
        try {
          wasm = await parseDwgViaLibreDwg(bytes, 'extra.dwg');
        } catch {
          // LibreDWG rejects the drawing: there is nothing to compare against.
        }
        let native: NativeDwgDocument | null = null;
        try {
          native = parseDwgNativeToCadDocument(bytes, 'extra', undefined, { legacyQuirks: true });
        } catch (err) {
          if (wasm) differing.push(`${label}: native reader failed (${(err as Error).message})`);
          continue;
        }
        if (native.incompleteObjectCount > 0 && wasm && wasm.recoveredWithError === undefined) {
          incomplete.push(`${label}: ${native.incompleteObjectCount} incomplete objects`);
        }
        if (!wasm) continue;
        compared++;
        const diffs = diffValues(normalizeDoc(wasm.doc), normalizeDoc(native.doc), 'doc', [], 3);
        if (native.unknownEntityCount !== wasm.unknownEntityCount) diffs.push('unknownEntityCount');
        if (diffs.length === 0) identical++;
        else differing.push(`${label}: ${diffs.join('; ')}`);
      }
      console.info(`DWG_EXTRA_CORPUS: ${compared} drawings compared, ${identical} identical, ${differing.length} differing`);
      expect(compared).toBeGreaterThan(0);
      expect(incomplete).toEqual([]);
      expect(differing.slice(EXTRA_CORPUS_ALLOWED_DIFFS)).toEqual([]);
    },
    1_800_000,
  );
});
