import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLargeDxf } from '../../../test-lab/fixtures/synthetic-large-dxf.mjs';
import { parseDxfWithStats } from '../dxf/parser';
import { writeDxf, writeDxfBlob, writeDxfBlobAsync, writeDxfParts } from '../dxf/writer';
import {
  hasHeapRoomToApplyImport,
  IMPORT_APPLY_HEAP_FRACTION,
  isSaveTooLargeError,
  relieveJsHeap,
  SaveTooLargeError,
  SMALL_IMPORT_MAX_BYTES,
} from '../core/memoryGuard';
import { createBlankDocument, type CadDocument, type CadEntity, type SplineEntity } from '../core/types';
import {
  autosaveGeneration,
  deleteLargeAutosaveIdb,
  enqueueAutosaveIdbOp,
  readAutosaveRawText,
  releaseInstanceAutosave,
  runLargeAutosaveIdbWrite,
  scheduleLargeAutosaveIdbWrite,
  writeInstanceAutosave,
  writeLargeAutosaveIdb,
} from '../core/instanceAutosave';
import { getCachedSplineBBox, getCachedSplinePoints, MAX_BLOCK_RECURSION_DEPTH, resolveInsertEntities } from '../core/entityOps';
import { ESTIMATE_MAX_BLOCK_DEPTH, estimateExpandedLeaves } from '../core/spatialIndex';
import { autosaveRevisionsOf, recordAutosavedRevisions, tabStateAfterSave } from '../core/tabSaveState';
import {
  DESKTOP_SAVE_CHUNK_BYTES,
  downloadBlobFile,
  desktopSaveLimit,
  MAX_DESKTOP_SAVE_BYTES,
  RAW_DESKTOP_SAVE_THRESHOLD_BYTES,
} from '../core/fileDownload';
import {
  collectChunksToBlob,
  collectChunksToBlobNow,
  deserializeAutosaveProject,
  deserializeProject,
  isLargeProject,
  LARGE_PROJECT_SAVE_ENTITY_THRESHOLD,
  MAX_REOPENABLE_TEXT_CHARS,
  serializeAutosaveChunks,
  serializeProject,
  serializeProjectBlob,
  serializeProjectChunks,
} from './projectIO';
import { serializeDrawingBlobForFormat, serializeDrawingForFormat } from './batchFileOps';
import { cpuNow } from '../../test-support/cpuTime';

function syntheticDoc(seed: number): CadDocument {
  const doc = parseDxfWithStats(buildLargeDxf({ targetBytes: 300_000, seed }).text, `Synthetic ${seed}`).doc;
  // Block names that need JSON escaping, and an empty block.
  const [firstName] = Object.keys(doc.blocks);
  doc.blocks['Quote "A" \\ æøå ✓'] = { ...doc.blocks[firstName], name: 'Quote "A" \\ æøå ✓' };
  doc.blocks.EMPTY = { ...doc.blocks[firstName], name: 'EMPTY', entities: [] };
  return doc;
}

function manyLines(count: number): CadDocument {
  const doc = createBlankDocument('Many', 'mm');
  const entities: CadEntity[] = [];
  for (let i = 0; i < count; i++) {
    entities.push({
      id: `l${i}`,
      type: 'line',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      visible: true,
      p1: { x: i, y: 0 },
      p2: { x: i, y: 1 },
    } as unknown as CadEntity);
  }
  return { ...doc, entities };
}

describe('chunked project serialization (large drawings)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('serializeProjectChunks has the same content as the compact serializeProject', () => {
    for (const doc of [syntheticDoc(1), createBlankDocument('Blank', 'mm')]) {
      const chunked = Array.from(serializeProjectChunks(doc)).join('');
      expect(JSON.parse(chunked)).toEqual(JSON.parse(serializeProject(doc, true)));
      const back = deserializeProject(chunked, doc.name);
      expect(back.entities).toHaveLength(doc.entities.length);
      expect(Object.keys(back.blocks).sort()).toEqual(Object.keys(doc.blocks).sort());
    }
  });

  it('serializeAutosaveChunks writes the single-document and multi-tab autosave formats', () => {
    const a = syntheticDoc(2);
    const b = syntheticDoc(3);
    expect(Array.from(serializeAutosaveChunks([a])).join('')).toBe(Array.from(serializeProjectChunks(a)).join(''));
    const bundle = JSON.parse(Array.from(serializeAutosaveChunks([a, b])).join(''));
    expect(bundle.format).toBe('Free2dCadAutosaveMultiTab');
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.docs.map((d: string) => JSON.parse(d))).toEqual([a, b].map((d) => JSON.parse(serializeProject(d, true))));
  });

  it('autosave keeps each tab file name so a restored .dxf tab stays .dxf', () => {
    const a = syntheticDoc(6);
    const b = syntheticDoc(7);
    const names = new Map<CadDocument, string>([
      [a, 'Survey plan.dxf'],
      [b, 'Site.dwg'],
    ]);
    const single = deserializeAutosaveProject(serializeProject(a, true, 'Survey plan.dxf'), 'x');
    expect(single.sourceFileName).toBe('Survey plan.dxf');
    expect(single.doc.entities).toHaveLength(a.entities.length);
    const chunked = deserializeAutosaveProject(Array.from(serializeAutosaveChunks([a], (d) => names.get(d))).join(''), 'x');
    expect(chunked.sourceFileName).toBe('Survey plan.dxf');
    const bundle = JSON.parse(Array.from(serializeAutosaveChunks([a, b], (d) => names.get(d))).join(''));
    expect(bundle.docs.map((d: string) => deserializeAutosaveProject(d, 'x').sourceFileName)).toEqual(['Survey plan.dxf', 'Site.dwg']);
    // The extra member does not change how the document itself loads, and old autosaves have no name.
    expect(deserializeProject(serializeProject(a, true, 'Survey plan.dxf'), 'x').entities).toHaveLength(a.entities.length);
    expect(deserializeAutosaveProject(serializeProject(a, true), 'x').sourceFileName).toBeUndefined();
    // Anything that is not a plain file name is ignored.
    for (const bad of ['..\\evil.dxf', 'a/b.dxf', 'C:x.dxf', '', 'x'.repeat(300)]) {
      expect(deserializeAutosaveProject(serializeProject(a, true, bad), 'x').sourceFileName).toBeUndefined();
    }
  });

  it('refuses .f2d and autosave text the app could not open again (one string past the engine limit)', async () => {
    // Reading back takes the whole file as one string; the engine limit is 2^29 - 24 characters.
    expect(MAX_REOPENABLE_TEXT_CHARS).toBeLessThan(2 ** 29 - 24);
    const parts = Array.from(serializeProjectChunks(syntheticDoc(4)));
    const total = parts.join('').length;
    await expect(collectChunksToBlob(parts, { maxChars: total - 1 })).rejects.toBeInstanceOf(SaveTooLargeError);
    expect(await (await collectChunksToBlob(parts, { maxChars: total }))!.text()).toBe(parts.join(''));
    expect(() => collectChunksToBlobNow(parts, { maxChars: total - 1 })).toThrow(SaveTooLargeError);
    expect(await collectChunksToBlobNow(parts, { maxChars: total }).text()).toBe(parts.join(''));
    // A large drawing's .f2d past the limit is refused (the Save As dialog then says so; nothing is marked saved).
    const big = manyLines(LARGE_PROJECT_SAVE_ENTITY_THRESHOLD);
    expect(isLargeProject(big)).toBe(true);
    await expect(serializeProjectBlob(big, { maxChars: 1000 })).rejects.toBeInstanceOf(SaveTooLargeError);
    // An autosave past the limit is reported as too large: never "written", so nothing is marked as saved.
    expect(
      await runLargeAutosaveIdbWrite('too-large-test', 'Big', () => collectChunksToBlob(parts, { maxChars: total - 1 }), async () => true),
    ).toBe('too-large');
  });

  it('collectChunksToBlob joins the parts and gives up when a newer save supersedes it', async () => {
    vi.useRealTimers();
    const parts = Array.from(serializeProjectChunks(syntheticDoc(4)));
    const blob = await collectChunksToBlob(parts);
    expect(await blob!.text()).toBe(parts.join(''));
    let stale = false;
    const slow = function* () {
      for (const p of parts) {
        stale = true;
        yield p;
      }
    };
    expect(await collectChunksToBlob(slow(), { sliceMs: 0, isStale: () => stale })).toBeNull();
  });

  it('.f2d save stays indented for normal drawings and is compact and loadable for very large ones', async () => {
    const small = syntheticDoc(5);
    expect(isLargeProject(small)).toBe(false);
    expect(await (await serializeProjectBlob(small)).text()).toBe(serializeProject(small));
    vi.useRealTimers();

    const big = manyLines(LARGE_PROJECT_SAVE_ENTITY_THRESHOLD);
    expect(isLargeProject(big)).toBe(true);
    expect(isLargeProject(manyLines(LARGE_PROJECT_SAVE_ENTITY_THRESHOLD - 1))).toBe(false);
    const text = await (await serializeProjectBlob(big)).text();
    expect(text.includes('\n')).toBe(false);
    expect(deserializeProject(text, 'Many').entities).toHaveLength(LARGE_PROJECT_SAVE_ENTITY_THRESHOLD);

    const saveAs = serializeDrawingForFormat(big, 'f2d', 'Many');
    expect(saveAs.bytes[1]).not.toBe('\n'.charCodeAt(0));
    expect(deserializeProject(new TextDecoder().decode(saveAs.bytes), 'Many').entities).toHaveLength(big.entities.length);
  });

  it('autosave slots stored as Blobs read back as text', async () => {
    expect(await readAutosaveRawText('{"a":1}')).toBe('{"a":1}');
    expect(await readAutosaveRawText(new Blob(['{"a":', '1}']))).toBe('{"a":1}');
  });
});

describe('spline extents without cached point arrays', () => {
  it('matches the sampled points and returns independent copies', () => {
    const spline = {
      id: 's1',
      type: 'spline',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      visible: true,
      degree: 3,
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: 2, y: 5 },
        { x: 6, y: -3 },
        { x: 9, y: 4 },
        { x: 12, y: 0 },
      ],
    } as unknown as SplineEntity;
    const box = getCachedSplineBBox(spline);
    const pts = getCachedSplinePoints(spline);
    expect(box).toEqual({
      minX: Math.min(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxX: Math.max(...pts.map((p) => p.x)),
      maxY: Math.max(...pts.map((p) => p.y)),
    });
    box.minX = -999;
    expect(getCachedSplineBBox(spline).minX).not.toBe(-999);
    // Editing a control point in place invalidates the cached box.
    spline.points[4] = { x: 40, y: 0 };
    expect(getCachedSplineBBox(spline).maxX).toBeGreaterThan(30);
  });
});

describe('desktop save of large files', () => {
  it('streams large files to the host in raw binary chunks instead of base64', async () => {
    const size = RAW_DESKTOP_SAVE_THRESHOLD_BYTES + DESKTOP_SAVE_CHUNK_BYTES + 7;
    const source = new Uint8Array(size);
    for (let i = 0; i < size; i += 4099) source[i] = (i / 4099) & 0xff;
    const received: Uint8Array[] = [];
    const invoke = vi.fn(async (cmd: string, arg?: unknown, options?: { headers?: Record<string, string> }) => {
      if (cmd === 'begin_streamed_export_save') return { cancelled: false, token: '7' };
      if (cmd === 'append_streamed_export_save') {
        expect(options).toEqual({ headers: { 'x-desk2d-save-token': '7' } });
        received.push(arg as Uint8Array);
        return received.reduce((n, c) => n + c.length, 0);
      }
      if (cmd === 'finish_streamed_export_save') return { saved: true, cancelled: false, path: 'out/big.dxf', bytesWritten: size };
      throw new Error(`unexpected ${cmd}`);
    });
    const res = await downloadBlobFile(new Blob([source]), 'Tegning æ.dxf', { win: { __TAURI_INTERNALS__: { invoke } } });
    expect(res).toEqual({ saved: true, cancelled: false, via: 'tauri', path: 'out/big.dxf' });
    expect(invoke.mock.calls[0]).toEqual(['begin_streamed_export_save', { filename: 'Tegning æ.dxf', totalBytes: size }]);
    expect(invoke.mock.calls[invoke.mock.calls.length - 1]).toEqual(['finish_streamed_export_save', { token: '7', commit: true }]);
    expect(received.every((c) => c.length <= DESKTOP_SAVE_CHUNK_BYTES)).toBe(true);
    const joined = new Uint8Array(size);
    let at = 0;
    for (const c of received) {
      joined.set(c, at);
      at += c.length;
    }
    expect(at).toBe(size);
    let firstDiff = -1;
    for (let i = 0; i < size && firstDiff < 0; i++) if (joined[i] !== source[i]) firstDiff = i;
    expect(firstDiff).toBe(-1);
  });

  it('a cancelled destination writes nothing, and a failed chunk discards the partial file', async () => {
    const blob = new Blob([new Uint8Array(RAW_DESKTOP_SAVE_THRESHOLD_BYTES + 1)]);
    const cancelInvoke = vi.fn(async () => ({ cancelled: true }));
    expect(await downloadBlobFile(blob, 'a.dxf', { win: { __TAURI_INTERNALS__: { invoke: cancelInvoke } } })).toEqual({
      saved: false,
      cancelled: true,
      via: 'tauri',
    });
    expect(cancelInvoke).toHaveBeenCalledTimes(1);

    const calls: string[] = [];
    const failInvoke = vi.fn(async (cmd: string, arg?: unknown) => {
      calls.push(cmd === 'finish_streamed_export_save' ? `finish:${(arg as { commit: boolean }).commit}` : cmd);
      if (cmd === 'begin_streamed_export_save') return { cancelled: false, token: '9' };
      if (cmd === 'append_streamed_export_save') throw new Error('Failed to write export file: disk full');
      return { saved: false, cancelled: false };
    });
    const res = await downloadBlobFile(blob, 'b.dxf', { win: { __TAURI_INTERNALS__: { invoke: failInvoke } } });
    expect(res.saved).toBe(false);
    expect(res.error).toMatch(/disk full/);
    expect(calls).toEqual(['begin_streamed_export_save', 'append_streamed_export_save', 'finish:false']);
  });

  it('refuses files above the host limit with a clear message, without calling the host', async () => {
    const invoke = vi.fn();
    expect(desktopSaveLimit('part.DXF')).toBe(2 * 1024 ** 3 - 1);
    expect(desktopSaveLimit('part.dxf.f2d')).toBe(MAX_DESKTOP_SAVE_BYTES);
    const huge = { size: 2 * 1024 ** 3 } as Blob;
    const res = await downloadBlobFile(huge, 'huge.dxf', { win: { __TAURI_INTERNALS__: { invoke } } });
    expect(invoke).not.toHaveBeenCalled();
    expect(res.saved).toBe(false);
    expect(res.error).toMatch(/too large to save/);
  });
});

describe('DXF writing in parts (large drawings)', () => {
  it('writeDxfParts concatenates to writeDxf, with a real $HANDSEED past many flushed chunks', () => {
    const doc = manyLines(30_000); // > 64k lines, so the builder flushes several chunks
    const text = writeDxf(doc);
    const parts = writeDxfParts(doc);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.join('')).toBe(text);
    expect(text.includes('\u0000')).toBe(false);
    const seed = /\n\$HANDSEED\n5\n([0-9A-F]+)\n/.exec(text);
    expect(seed).not.toBeNull();
    // The seed is above every handle written in the file.
    let maxHandle = 0n;
    const handleRe = /\n5\n([0-9A-F]+)\n/g;
    for (let m = handleRe.exec(text); m; m = handleRe.exec(text)) {
      if (m.index === seed!.index + '\n$HANDSEED'.length) continue;
      const h = BigInt(`0x${m[1]}`);
      if (h > maxHandle) maxHandle = h;
    }
    expect(BigInt(`0x${seed![1]}`)).toBeGreaterThan(maxHandle);
    expect(parseDxfWithStats(text, 'Many').doc.entities).toHaveLength(30_000);
  });

  it.each(['AC1015', 'AC1024', 'AC1032'] as const)('writes solid fills without pattern-only groups in %s', async (version) => {
    const doc = manyLines(1);
    const loops = [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }]];
    const base = doc.entities[0];
    doc.entities = [
      { ...base, type: 'region', id: 'region', loops },
      { ...base, type: 'gradient', id: 'gradient', loops, gradientStyle: 'linear', color1: '#ff0000', color2: '#0000ff', angle: 0 },
      { ...base, type: 'hatch', id: 'solid', loops, pattern: 'SOLID', scale: 1, angle: 0 },
      { ...base, type: 'hatch', id: 'lines', loops, pattern: 'ANSI31', scale: 2, angle: 30 },
    ];
    const text = await (await writeDxfBlobAsync(doc, { version })).text();
    expect(text.match(/\n75\n0\n76\n1\n98\n0\n/g)).toHaveLength(3);
    if (version !== 'AC1015') expect(text).toContain('\n98\n0\n450\n1\n451\n0\n460\n0\n461\n0\n452\n0\n462\n1\n453\n2\n');
    expect(text).toContain('\n76\n1\n52\n30\n41\n2\n77\n0\n78\n1\n53\n');
  });

  it('always writes the non-plotting flag for Defpoints without changing other layers', () => {
    const doc = manyLines(1);
    doc.layers = ['0', 'Defpoints', 'Defpoints2'].map(name => ({ ...doc.layers[0], name, printable: true }));
    const text = writeDxf(doc);
    const flags = text.split('\n100\nAcDbLayerTableRecord\n').slice(1).map(s => s.match(/\n290\n([01])\n/)?.[1]);
    expect(flags).toEqual(['1', '0', '1']);
    expect(doc.layers.every(l => l.printable)).toBe(true);
  });

  it('keeps referenced anonymous blocks and flags them as anonymous on save', () => {
    const doc = manyLines(1);
    for (const name of ['*X12', '*U13', 'Named']) {
      doc.blocks[name] = { name, basePoint: { x: 0, y: 0 }, entities: [doc.entities[0]] };
      doc.entities.push({ ...doc.entities[0], type: 'insert', id: name, blockName: name, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    }
    const text = writeDxf(doc);
    const restored = parseDxfWithStats(text, 'Blocks').doc;
    for (const name of Object.keys(doc.blocks)) {
      expect(restored.entities.some(e => e.type === 'insert' && e.blockName === name)).toBe(true);
      expect(restored.blocks[name]?.entities).toHaveLength(1);
      expect(text).toContain(`AcDbBlockBegin\n2\n${name}\n70\n${name === 'Named' ? 0 : 1}\n`);
    }
  });

  it('yields during a DXF save and keeps gradient versions separate across overlapping exports', async () => {
    const doc = manyLines(2048);
    doc.entities.push({
      ...doc.entities[0], id: 'gradient', type: 'gradient', gradientStyle: 'linear',
      loops: [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }]],
      color1: '#ff0000', color2: '#0000ff', angle: 0,
    });
    const expected = writeDxf(doc, { version: 'AC1024' });
    expect(expected).toContain('470\nLINEAR');
    let time = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time += 15);
    const pause = vi.fn(async () => {});
    vi.stubGlobal('scheduler', { yield: pause });
    try {
      const pending = writeDxfBlobAsync(doc, { version: 'AC1024' });
      expect(pause).toHaveBeenCalled();
      expect(writeDxf(doc, { version: 'AC1015' })).not.toContain('470\nLINEAR');
      expect(await (await pending).text()).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
  });

  it('yields within a single long polyline and preserves bulges, closure and every vertex', async () => {
    const doc = manyLines(1);
    const vertices = Array.from({ length: 10_000 }, (_, i) => ({ x: i, y: i % 17, bulge: i % 100 ? 0 : 0.1 }));
    doc.entities = [{ ...doc.entities[0], type: 'polyline', vertices, closed: true }];
    const pause = vi.fn(async () => {});
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now += 20);
    vi.stubGlobal('scheduler', { yield: pause });
    try {
      const file = await writeDxfBlobAsync(doc);
      expect(pause.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(await file.text()).toEqual(writeDxf(doc));
    } finally {
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
  });

  it('keeps the DXF memory guard active across async batches', async () => {
    let checks = 0;
    await expect(writeDxfBlobAsync(manyLines(30_000), { isMemoryExhausted: () => ++checks > 1 }))
      .rejects.toBeInstanceOf(SaveTooLargeError);
  });

  it('writeDxfBlob writes the same bytes while moving finished parts out of the JS heap, and stops cleanly on low memory', async () => {
    for (const doc of [manyLines(30_000), syntheticDoc(8)]) {
      const blob = writeDxfBlob(doc);
      expect(blob.type).toBe('application/dxf');
      expect(await blob.text()).toBe(writeDxf(doc));
    }
    let checks = 0;
    expect(() => writeDxfBlob(manyLines(30_000), { isMemoryExhausted: () => ++checks > 1 })).toThrow(SaveTooLargeError);
    expect(checks).toBeGreaterThan(1);
  });

  it('Save As .dxf / .f2d write Blobs with the same content, and .f2d also stops cleanly on low memory', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
    try {
      const doc = syntheticDoc(9);
      for (const format of ['dxf', 'f2d', 'svg'] as const) {
        const asBytes = serializeDrawingForFormat(doc, format, 'Plan B');
        const asBlob = await serializeDrawingBlobForFormat(doc, format, 'Plan B');
        expect(asBlob.fileName).toBe(asBytes.fileName);
        expect(asBlob.notices).toEqual(asBytes.notices);
        expect(new Uint8Array(await asBlob.blob.arrayBuffer())).toEqual(asBytes.bytes);
      }
    } finally {
      vi.useRealTimers();
    }
    const big = manyLines(LARGE_PROJECT_SAVE_ENTITY_THRESHOLD);
    await expect(serializeDrawingBlobForFormat(big, 'f2d', 'Big', { isMemoryExhausted: () => true })).rejects.toBeInstanceOf(SaveTooLargeError);
    const f2d = await serializeDrawingBlobForFormat(big, 'f2d', 'Big');
    expect(deserializeProject(await f2d.blob.text(), 'Big').entities).toHaveLength(big.entities.length);
  });
});

describe('relieveJsHeap asks the desktop host for a garbage collection before an import gives up', () => {
  const noSleep = async () => {};
  it('waits for the collection to free the heap', async () => {
    const calls: string[] = [];
    let polls = 0;
    const ok = await relieveJsHeap(() => ++polls < 3, {
      invoke: async (cmd) => (calls.push(cmd), true),
      sleep: noSleep,
    });
    expect(ok).toBe(true);
    expect(calls).toEqual(['collect_garbage']);
  });
  it('reports false when the memory is really in use, or there is no host to ask', async () => {
    expect(await relieveJsHeap(() => true, { invoke: async () => true, sleep: noSleep, maxWaitMs: 500 })).toBe(false);
    expect(await relieveJsHeap(() => true, { invoke: null })).toBe(false);
    expect(await relieveJsHeap(() => false, { invoke: null })).toBe(true);
    // Older desktop host without the command.
    expect(
      await relieveJsHeap(() => true, {
        invoke: async () => {
          throw new Error('command collect_garbage not found');
        },
      }),
    ).toBe(false);
  });
});

/** A plain LINE for guard tests. */
function line(id: string, x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { id, type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } } as unknown as CadEntity;
}

describe('a just-read huge drawing is only shown when there is memory left to show it', () => {
  const noSleep = async () => {};
  const perfAt = (share: number) => ({ memory: { usedJSHeapSize: share * 4e9, jsHeapSizeLimit: 4e9 } });
  it('shows it below the threshold without asking the host for anything', async () => {
    const invoke = vi.fn(async () => true);
    expect(await hasHeapRoomToApplyImport({ perf: perfAt(IMPORT_APPLY_HEAP_FRACTION - 0.05), invoke })).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    // Runtimes without performance.memory (Firefox, WebKit) are never refused.
    expect(await hasHeapRoomToApplyImport({ perf: {}, invoke })).toBe(true);
  });
  it('above it: shows it only if a garbage collection frees enough, otherwise refuses', async () => {
    const perf = perfAt(IMPORT_APPLY_HEAP_FRACTION + 0.05);
    const freeing = async () => {
      perf.memory.usedJSHeapSize = 0.3 * 4e9;
      return true;
    };
    expect(await hasHeapRoomToApplyImport({ perf, invoke: freeing, sleep: noSleep })).toBe(true);
    const stillFull = perfAt(IMPORT_APPLY_HEAP_FRACTION + 0.05);
    expect(await hasHeapRoomToApplyImport({ perf: stillFull, invoke: async () => true, sleep: noSleep })).toBe(false);
    expect(await hasHeapRoomToApplyImport({ perf: stillFull, invoke: null })).toBe(false);
  });
  it('never refuses a small, simple drawing because other open drawings fill the heap', async () => {
    const invoke = vi.fn(async () => true);
    const full = perfAt(IMPORT_APPLY_HEAP_FRACTION + 0.05); // ~600 MB of a 4 GB heap still free
    const simple = createBlankDocument('Simple', 'mm');
    simple.entities = [line('a', 0, 0, 1, 1), line('b', 1, 1, 2, 2)];
    const simpleLeaves = estimateExpandedLeaves(simple);
    expect(simpleLeaves).toBe(2);
    expect(await hasHeapRoomToApplyImport({ fileBytes: 10_000, sceneLeaves: simpleLeaves, perf: full, invoke, sleep: noSleep })).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    // A real-world-sized file (hundreds of MB) is still refused.
    expect(await hasHeapRoomToApplyImport({ fileBytes: 340e6, sceneLeaves: 400_000, perf: full, invoke: null })).toBe(false);
    // The shortcut is for small files only: one byte past the cap goes through the normal check.
    expect(await hasHeapRoomToApplyImport({ fileBytes: SMALL_IMPORT_MAX_BYTES, sceneLeaves: 2, perf: full, invoke: null })).toBe(true);
    expect(await hasHeapRoomToApplyImport({ fileBytes: SMALL_IMPORT_MAX_BYTES + 1, sceneLeaves: 2, perf: full, invoke: null })).toBe(false);
    // Without the scene size the small-file shortcut is not taken.
    expect(await hasHeapRoomToApplyImport({ fileBytes: 10_000, perf: full, invoke: null })).toBe(false);
  });
  it('a small file whose nested block references expand to a huge scene is not waved through', async () => {
    // 100 inserts of a block holding 100 inserts of a block of 100 lines: a few KB of DXF, 1 M leaves.
    const compact = createBlankDocument('Compact', 'mm');
    const lines = Array.from({ length: 100 }, (_, i) => line(`l${i}`, i, 0, i, 1));
    const ins = (id: string, blockName: string) => ({ ...line(id, 0, 0, 0, 0), type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }) as unknown as CadEntity;
    compact.blocks = {
      ROW: { name: 'ROW', basePoint: { x: 0, y: 0 }, entities: lines },
      GRID: { name: 'GRID', basePoint: { x: 0, y: 0 }, entities: Array.from({ length: 100 }, (_, i) => ins(`r${i}`, 'ROW')) },
      LOOP: { name: 'LOOP', basePoint: { x: 0, y: 0 }, entities: [ins('self', 'LOOP'), line('x', 0, 0, 1, 1)] },
    } as unknown as CadDocument['blocks'];
    compact.entities = [...Array.from({ length: 100 }, (_, i) => ins(`g${i}`, 'GRID')), ins('cyc', 'LOOP'), ins('missing', 'NOPE')];
    expect(estimateExpandedLeaves(compact)).toBe(1_000_001); // a cyclic block counts its own objects once, a missing one none
    expect(estimateExpandedLeaves(compact, 50_000)).toBe(50_000);
    const full = perfAt(IMPORT_APPLY_HEAP_FRACTION + 0.05);
    const sceneLeaves = estimateExpandedLeaves(compact, 5_000_000);
    expect(await hasHeapRoomToApplyImport({ fileBytes: 20_000, sceneLeaves, perf: full, invoke: null })).toBe(false);
  });
  it('counts nested blocks only as deep as the renderer draws them, and stays fast on deep fan-out', () => {
    expect(ESTIMATE_MAX_BLOCK_DEPTH).toBe(MAX_BLOCK_RECURSION_DEPTH);
    const ins = (id: string, blockName: string) => ({ ...line(id, 0, 0, 0, 0), type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }) as unknown as CadEntity;
    // A chain of 60 blocks, each holding one line and the next block: only the first 33 levels are drawn.
    const chain = createBlankDocument('Chain', 'mm');
    const blocks: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      blocks[`B${i}`] = { name: `B${i}`, basePoint: { x: 0, y: 0 }, entities: i < 59 ? [line(`l${i}`, 0, 0, 1, 1), ins(`i${i}`, `B${i + 1}`)] : [line(`l${i}`, 0, 0, 1, 1)] };
    }
    chain.blocks = blocks as unknown as CadDocument['blocks'];
    chain.entities = [ins('top', 'B0')];
    const drawn = resolveInsertEntities(chain.entities[0] as never, chain).filter((e) => e.type !== 'insert').length;
    expect(estimateExpandedLeaves(chain)).toBe(drawn);
    expect(drawn).toBe(ESTIMATE_MAX_BLOCK_DEPTH + 1);
    // 60 levels, each inserting the next one twice: counted per level, not per path (2^60 paths).
    const fan = createBlankDocument('Fan', 'mm');
    const fanBlocks: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      fanBlocks[`F${i}`] = { name: `F${i}`, basePoint: { x: 0, y: 0 }, entities: i < 59 ? [ins(`a${i}`, `F${i + 1}`), ins(`b${i}`, `F${i + 1}`)] : [] };
    }
    fan.blocks = fanBlocks as unknown as CadDocument['blocks'];
    fan.entities = [ins('top', 'F0')];
    const t = cpuNow();
    expect(estimateExpandedLeaves(fan)).toBe(0);
    expect(cpuNow() - t).toBeLessThan(1000);
  });
  it('counts the attribute texts every insert of a block draws, even in a block with no other objects', async () => {
    const ins = (id: string, blockName: string) => ({ ...line(id, 0, 0, 0, 0), type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }) as unknown as CadEntity;
    const attDefs = Array.from({ length: 100 }, (_, i) => ({ tag: `T${i}`, prompt: '', defaultValue: `v${i}`, position: { x: 0, y: i }, height: 1, rotation: 0 }));
    const tags = createBlankDocument('Tags', 'mm');
    tags.blocks = {
      TAG: { name: 'TAG', basePoint: { x: 0, y: 0 }, entities: [], attDefs },
      PAIR: { name: 'PAIR', basePoint: { x: 0, y: 0 }, entities: [ins('p1', 'TAG'), ins('p2', 'TAG')] },
    } as unknown as CadDocument['blocks'];
    tags.entities = [ins('t1', 'TAG'), ins('t2', 'PAIR')];
    const drawn = tags.entities.reduce((n, e) => n + resolveInsertEntities(e as never, tags).filter((r) => r.type !== 'insert').length, 0);
    expect(drawn).toBe(300);
    expect(estimateExpandedLeaves(tags)).toBe(drawn);
    // 10 000 inserts of a 100-attribute block: a few hundred KB of DXF, 1 M texts to draw.
    tags.entities = Array.from({ length: 10_000 }, (_, i) => ins(`i${i}`, 'TAG'));
    expect(estimateExpandedLeaves(tags, 5_000_000)).toBe(1_000_000);
    const full = { memory: { usedJSHeapSize: (IMPORT_APPLY_HEAP_FRACTION + 0.05) * 4e9, jsHeapSizeLimit: 4e9 } };
    expect(await hasHeapRoomToApplyImport({ fileBytes: 424_166, sceneLeaves: estimateExpandedLeaves(tags, 5_000_000), perf: full, invoke: null })).toBe(false);
  });
});

/** A minimal in-memory localStorage stand-in. */
function memStore() {
  const mem = new Map<string, string>();
  return {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
}

describe('recovery copies of one window stay in order', () => {
  it('IndexedDB operations of a slot run in call order even when an earlier one is slower', async () => {
    const order: string[] = [];
    const later = (label: string, ms: number) => () =>
      new Promise<string>((resolve) => setTimeout(() => (order.push(label), resolve(label)), ms));
    const slow = enqueueAutosaveIdbOp('order-test', later('slow write', 30));
    const failing = enqueueAutosaveIdbOp('order-test', async () => {
      order.push('failing write');
      throw new Error('quota');
    });
    const fast = enqueueAutosaveIdbOp('order-test', later('delete', 0));
    const other = enqueueAutosaveIdbOp('other-window', later('other window', 0));
    await expect(failing).rejects.toThrow('quota');
    expect(await Promise.all([slow, fast, other])).toEqual(['slow write', 'delete', 'other window']);
    expect(order).toEqual(['other window', 'slow write', 'failing write', 'delete']);
  });
  it('a later operation only waits until the earlier one has created its transaction, not until it commits', async () => {
    const order: string[] = [];
    const bigWrite = enqueueAutosaveIdbOp('commit-test', async (txCreated) => {
      order.push('big write: transaction created');
      txCreated();
      await new Promise((resolve) => setTimeout(resolve, 30)); // a large put still committing
      order.push('big write: committed');
    });
    const lastWrite = enqueueAutosaveIdbOp('commit-test', async (txCreated) => {
      order.push('pagehide write: transaction created');
      txCreated();
    });
    await Promise.all([bigWrite, lastWrite]);
    expect(order).toEqual(['big write: transaction created', 'pagehide write: transaction created', 'big write: committed']);
  });
  it('every write, release or delete of the copy bumps its generation, so a slower save can see it is stale', async () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
      key: (i: number) => [...mem.keys()][i] ?? null,
      get length() {
        return mem.size;
      },
    };
    const id = 'generation-test';
    let gen = autosaveGeneration(id);
    const bumped = () => {
      const next = autosaveGeneration(id);
      const changed = next !== gen;
      gen = next;
      return changed;
    };
    writeInstanceAutosave(id, 'A', '{}', store);
    expect(bumped()).toBe(true);
    releaseInstanceAutosave(id, store);
    expect(bumped()).toBe(true);
    const write = writeLargeAutosaveIdb(id, 'A', '{}');
    expect(bumped()).toBe(true); // synchronously, before the write itself runs
    const del = deleteLargeAutosaveIdb(id);
    expect(bumped()).toBe(true);
    await Promise.all([write, del]);
    expect(bumped()).toBe(false);
  });
  it('a background autosave overtaken while it serializes is abandoned, and never reported as the newest copy', async () => {
    const id = 'overtake-test';
    const writes: string[] = [];
    const write = async (_id: string, _name: unknown, raw: string | Blob) => {
      writes.push(String(raw));
      return true;
    };
    // Nothing newer: written and reported as the newest copy (the caller may clear the small copy).
    expect(await runLargeAutosaveIdbWrite(id, 'A', async () => 'rev 1', write)).toBe('written');
    // A newer autosave lands while this one serializes in time slices: it stops and writes nothing.
    let sawStale = false;
    const overtaken = await runLargeAutosaveIdbWrite(
      id,
      'A',
      async (isStale) => {
        writeInstanceAutosave(id, 'A', '{"rev":3}', memStore());
        sawStale = isStale();
        return 'rev 2';
      },
      write,
    );
    expect([overtaken, sawStale]).toEqual(['abandoned', true]);
    // A save releases the copy meanwhile: same.
    expect(
      await runLargeAutosaveIdbWrite(id, 'A', async () => (releaseInstanceAutosave(id, memStore()), 'rev 4'), write),
    ).toBe('abandoned');
    // Written, but a newer write follows before it completes: it must not count as the newest copy.
    expect(
      await runLargeAutosaveIdbWrite(id, 'A', async () => 'rev 5', async (...args) => {
        await write(...args);
        void writeLargeAutosaveIdb(id, 'A', '{"rev":6}');
        return true;
      }),
    ).toBe('superseded');
    // Storing fails, or serializing throws.
    expect(await runLargeAutosaveIdbWrite(id, 'A', async () => 'rev 7', async () => false)).toBe('failed');
    expect(
      await runLargeAutosaveIdbWrite(id, 'A', async () => {
        throw new RangeError('Invalid string length');
      }, write),
    ).toBe('failed');
    expect(writes).toEqual(['rev 1', 'rev 5']);
  });
  it('a recovery copy scheduled after a save is skipped when a newer write or delete lands before it runs', async () => {
    vi.useFakeTimers();
    try {
      const id = 'scheduled-rewrite-test';
      const build = vi.fn(async () => '{"rev":1}');
      // Overtaken by a newer autosave write.
      scheduleLargeAutosaveIdbWrite(id, 'B', build);
      void writeLargeAutosaveIdb(id, 'B', '{"rev":2}');
      await vi.runAllTimersAsync();
      expect(build).not.toHaveBeenCalled();
      // Overtaken by a delete (e.g. every drawing was saved meanwhile).
      scheduleLargeAutosaveIdbWrite(id, 'B', build);
      void deleteLargeAutosaveIdb(id);
      await vi.runAllTimersAsync();
      expect(build).not.toHaveBeenCalled();
      // Nothing newer: it is prepared and written (scheduling and writing each bump the generation).
      const before = autosaveGeneration(id);
      scheduleLargeAutosaveIdbWrite(id, 'B', build);
      await vi.runAllTimersAsync();
      expect(build).toHaveBeenCalledTimes(1);
      expect(autosaveGeneration(id)).toBe(before + 2);
      // A background autosave that started before the save (its snapshot still has the saved drawing as
      // unsaved) does not survive the save: it is abandoned, not reported as the newest copy.
      let releaseRun: (raw: string) => void = () => {};
      const inFlight = runLargeAutosaveIdbWrite(id, 'A+B', () => new Promise<string>((resolve) => (releaseRun = resolve)), async () => true);
      scheduleLargeAutosaveIdbWrite(id, 'B', build);
      releaseRun('{"before save":true}');
      expect(await inFlight).toBe('abandoned');
      await vi.runAllTimersAsync();
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a scheduled recovery copy reports its outcome, and records the revisions it holds only once stored', async () => {
    vi.useFakeTimers();
    try {
      const id = 'scheduled-outcome-test';
      const saved = new Map<string, number>([['tabB', 2]]);
      const revs = autosaveRevisionsOf([
        { tabId: 'tabA', dirty: false, editRevision: 9 },
        { tabId: 'tabB', dirty: true, editRevision: 4 },
        { tabId: 'tabC', dirty: false, editRevision: 7, beditSession: { dirty: true } },
      ]);
      expect([...revs]).toEqual([['tabB', 4], ['tabC', 7]]);
      // Skipped (a newer write landed first): nothing is recorded.
      const skipped = scheduleLargeAutosaveIdbWrite(id, 'B', async () => '{"rev":1}', () => recordAutosavedRevisions(saved, revs));
      void writeLargeAutosaveIdb(id, 'B', '{"rev":2}');
      await vi.runAllTimersAsync();
      expect(await skipped).toBe('skipped');
      expect(saved.get('tabB')).toBe(2);
      // Stored: the revisions are recorded, so the next autosave does not write the same drawings again.
      const stored: Array<string | Blob> = [];
      const store = async (_id: string, _name: unknown, raw: string | Blob) => (stored.push(raw), true);
      const written = scheduleLargeAutosaveIdbWrite(id, 'B', async () => '{"rev":3}', () => recordAutosavedRevisions(saved, revs), store);
      await vi.runAllTimersAsync();
      expect(await written).toBe('written');
      expect(stored).toEqual(['{"rev":3}']);
      expect([...saved]).toEqual([['tabB', 4], ['tabC', 7]]);
      // A newer revision already recorded by a later copy is never lowered.
      recordAutosavedRevisions(saved, [['tabB', 3]]);
      expect(saved.get('tabB')).toBe(4);
      // Too large to store: reported as such, nothing recorded.
      const tooLarge = scheduleLargeAutosaveIdbWrite(id, 'B', async () => {
        throw new SaveTooLargeError();
      }, () => recordAutosavedRevisions(saved, [['tabB', 99]]));
      await vi.runAllTimersAsync();
      expect(await tooLarge).toBe('too-large');
      expect(saved.get('tabB')).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('which save errors mean "too large to save"', () => {
  it('engine allocation limits and SaveTooLargeError do; other RangeErrors and errors do not', () => {
    expect(isSaveTooLargeError(new SaveTooLargeError())).toBe(true);
    expect(isSaveTooLargeError(new RangeError('Invalid string length'))).toBe(true);
    expect(isSaveTooLargeError(new RangeError('Invalid array length'))).toBe(true);
    expect(isSaveTooLargeError(new RangeError('Invalid typed array length: 4294967296'))).toBe(true);
    expect(isSaveTooLargeError(new RangeError('Array buffer allocation failed'))).toBe(true);
    expect(isSaveTooLargeError(new RangeError('Maximum call stack size exceeded'))).toBe(false);
    expect(isSaveTooLargeError(new Error('Invalid string length'))).toBe(false);
    expect(isSaveTooLargeError(new Error('disk full'))).toBe(false);
  });
});

describe('what a save that finishes late may change on its tab', () => {
  const snapshot = { editRevision: 5, sourceFileName: 'Survey.dxf' };
  it('clears the unsaved mark and takes the saved name when nothing happened meanwhile', () => {
    expect(tabStateAfterSave({ dirty: true, editRevision: 5, sourceFileName: 'Survey.dxf' }, snapshot, 'Picked.dxf')).toEqual({
      dirty: false,
      sourceFileName: 'Picked.dxf',
    });
  });
  it('keeps the tab unsaved after an edit, and keeps a rename (RENAMEDWG bumps editRevision) made meanwhile', () => {
    expect(tabStateAfterSave({ dirty: true, editRevision: 6, sourceFileName: 'Survey.dxf' }, snapshot, 'Survey.dxf')).toEqual({
      dirty: true,
      sourceFileName: 'Survey.dxf',
    });
    expect(tabStateAfterSave({ dirty: true, editRevision: 6, sourceFileName: 'Renamed.dxf' }, snapshot, 'Survey.dxf')).toEqual({
      dirty: true,
      sourceFileName: 'Renamed.dxf',
    });
  });
  it('a zoom or pan meanwhile (no edit) does not keep the tab unsaved', () => {
    expect(tabStateAfterSave({ dirty: true, editRevision: 5, sourceFileName: 'Survey.dxf' }, snapshot, 'Survey.dxf').dirty).toBe(false);
  });
});
