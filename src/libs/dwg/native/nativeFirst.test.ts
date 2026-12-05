import { beforeEach, describe, expect, it, vi } from 'vitest';

// The WebAssembly reader is replaced by a tripwire: any attempt to load it is counted and fails.
const wasm = vi.hoisted(() => ({ loads: 0 }));
vi.mock('@mlightcad/libredwg-web', () => ({
  LibreDwg: {
    create: async () => {
      wasm.loads++;
      throw new Error('LibreDWG WebAssembly was requested');
    },
  },
}));

import { parseDwg } from '../index';

interface NodeFs {
  readFileSync(path: string): Uint8Array;
}

// The app has no Node typings, so `node:fs` is loaded through a non-literal specifier.
const fsModuleName = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsModuleName)) as NodeFs;

const FIXTURE_DIR = 'test-lab/corpus/public/dwg';
const NATIVE_FIXTURES = [
  ['r13-ac1012-example.dwg', 'AC1012', 101],
  ['r14-ac1014-example.dwg', 'AC1014', 101],
  ['r2000-ac1015-example.dwg', 'AC1015', 101],
  ['r2004-ac1018-example.dwg', 'AC1018', 101],
  ['r2007-ac1021-example.dwg', 'AC1021', 101],
  ['r2010-ac1024-example.dwg', 'AC1024', 101],
  ['r2013-ac1027-example.dwg', 'AC1027', 101],
  ['r2018-ac1032-sample.dwg', 'AC1032', 205],
] as const;

function loadFixture(file: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(`${FIXTURE_DIR}/${file}`));
}

describe('parseDwg — native first, LibreDWG WebAssembly only as the fallback', () => {
  beforeEach(() => {
    wasm.loads = 0;
  });

  it('imports R13–R2018 drawings without ever loading the WebAssembly module', async () => {
    for (const [file, version, entities] of NATIVE_FIXTURES) {
      const result = await parseDwg(loadFixture(file), file);
      expect(result.version).toBe(version);
      expect(result.doc.name).toBe(file.replace(/\.dwg$/, ''));
      expect(result.doc.entities.length).toBe(entities);
      expect(result.recoveredWithError).toBeUndefined();
    }
    expect(wasm.loads).toBe(0);
  });

  it('accepts an ArrayBuffer as well as a byte view', async () => {
    const bytes = loadFixture('r2000-ac1015-example.dwg');
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    expect((await parseDwg(buffer, 'buffer.dwg')).doc.entities.length).toBe(101);
    expect(wasm.loads).toBe(0);
  });

  it('hands pre-R13 drawings to LibreDWG', async () => {
    await expect(parseDwg(loadFixture('r11-ac1009-entities-2d.dwg'), 'legacy.dwg')).rejects.toThrow();
    expect(wasm.loads).toBe(1);
  });

  it('hands a drawing it cannot vouch for to LibreDWG instead of importing it partially', async () => {
    for (const file of ['r2000-ac1015-example.dwg', 'r2007-ac1021-example.dwg', 'r2018-ac1032-sample.dwg']) {
      const bytes = loadFixture(file);
      wasm.loads = 0;
      await expect(parseDwg(bytes.subarray(0, Math.floor(bytes.length / 2)), 'truncated.dwg')).rejects.toThrow();
      expect(wasm.loads, file).toBe(1);
    }
  });

  it('rejects non-DWG input before any reader runs', async () => {
    const garbage = new TextEncoder().encode('NOT_A_REAL_DWG_BINARY_FILE_AT_ALL_REALLY');
    await expect(parseDwg(garbage, 'broken.dwg')).rejects.toThrow(/unrecognized DWG signature/i);
    expect(wasm.loads).toBe(0);
  });
});
