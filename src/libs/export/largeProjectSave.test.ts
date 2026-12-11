import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLargeDxf } from '../../../test-lab/fixtures/synthetic-large-dxf.mjs';
import { parseDxfWithStats } from '../dxf/parser';
import { writeDxf, writeDxfParts } from '../dxf/writer';
import { createBlankDocument, type CadDocument, type CadEntity, type SplineEntity } from '../core/types';
import { readAutosaveRawText } from '../core/instanceAutosave';
import { getCachedSplineBBox, getCachedSplinePoints } from '../core/entityOps';
import { downloadBlobFile, MAX_DESKTOP_SAVE_BYTES, RAW_DESKTOP_SAVE_THRESHOLD_BYTES } from '../core/fileDownload';
import {
  collectChunksToBlob,
  deserializeProject,
  isLargeProject,
  LARGE_PROJECT_SAVE_ENTITY_THRESHOLD,
  serializeAutosaveChunks,
  serializeProject,
  serializeProjectBlob,
  serializeProjectChunks,
} from './projectIO';
import { serializeDrawingForFormat } from './batchFileOps';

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
  it('sends large files as a raw binary body instead of base64', async () => {
    const invoke = vi.fn().mockResolvedValue({ saved: true, cancelled: false, path: 'out/big.dxf' });
    const blob = new Blob([new Uint8Array(RAW_DESKTOP_SAVE_THRESHOLD_BYTES + 1)]);
    const res = await downloadBlobFile(blob, 'Tegning æ.dxf', { win: { __TAURI_INTERNALS__: { invoke } } });
    expect(res).toEqual({ saved: true, cancelled: false, via: 'tauri', path: 'out/big.dxf' });
    expect(invoke).toHaveBeenCalledTimes(1);
    const [cmd, body, options] = invoke.mock.calls[0];
    expect(cmd).toBe('save_exported_file_raw');
    expect(body).toBeInstanceOf(Uint8Array);
    expect((body as Uint8Array).length).toBe(RAW_DESKTOP_SAVE_THRESHOLD_BYTES + 1);
    expect(options).toEqual({ headers: { 'x-desk2d-filename': encodeURIComponent('Tegning æ.dxf') } });
  });

  it('refuses files above the host limit with a clear message, without calling the host', async () => {
    const invoke = vi.fn();
    const huge = { size: MAX_DESKTOP_SAVE_BYTES + 1 } as Blob;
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
});
