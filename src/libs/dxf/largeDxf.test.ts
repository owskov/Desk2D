import { describe, expect, it } from 'vitest';
import { expectCheaperThan, expectGrowth } from '../../test-support/growth';
import { buildLargeDxf, encodeLatin1 } from '../../../test-lab/fixtures/synthetic-large-dxf.mjs';
import { DxfPairReader, detachString, type DxfPair } from './pairReader';
import {
  DxfImportCancelledError,
  DxfImportTooLargeError,
  decodeDxfBytes,
  parseDxfBytesAsync,
  parseDxfBytesWithStats,
  parseDxfWithStats,
  type DxfParseStats,
} from './parser';


/** The pre-streaming tokenizer (whole-text replace + split), kept here as the reference semantics. */
function legacyTokenize(text: string): DxfPair[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: DxfPair[] = [];
  let i = 0;
  while (i + 1 < lines.length) {
    const rawCode = lines[i].trim();
    if (!/^-?\d+$/.test(rawCode)) {
      i += 1;
      continue;
    }
    const code = parseInt(rawCode, 10);
    const prevPair = pairs.length > 0 ? pairs[pairs.length - 1] : null;
    if (
      (code === 1 || code === 2 || code === 3) &&
      prevPair?.code === 9 &&
      prevPair.value.startsWith('$') &&
      lines[i + 1].trim() === '9' &&
      i + 2 < lines.length &&
      lines[i + 2].trim().startsWith('$')
    ) {
      pairs.push({ code, value: '' });
      i += 1;
      continue;
    }
    const preserveSpaces = code === 1 || code === 3 || (code >= 300 && code <= 309);
    pairs.push({ code, value: preserveSpaces ? lines[i + 1] : lines[i + 1].trim() });
    i += 2;
  }
  return pairs;
}

function readAll(reader: DxfPairReader): DxfPair[] {
  const out: DxfPair[] = [];
  for (let p = reader.next(); p; p = reader.next()) out.push({ code: p.code, value: p.value });
  return out;
}

/** Reader fed in chunks of `size` characters (exercises line ends split across chunk borders). */
function chunkedReader(text: string, size: number): DxfPairReader {
  let off = 0;
  return new DxfPairReader('', {
    more: () => {
      if (off >= text.length) return null;
      const part = text.slice(off, off + size);
      off += size;
      return part;
    },
  });
}

/** Document as comparable JSON, without the random ids and timestamps. */
function docFingerprint(stats: DxfParseStats): string {
  const strip = (k: string, v: unknown) => (k === 'id' || k === 'createdAt' || k === 'modifiedAt' ? undefined : v);
  return JSON.stringify({ ...stats, doc: { ...stats.doc, layouts: undefined } }, strip);
}

const EDGE_CASES: Record<string, string> = {
  'stray lines resync by one line': '0\nSECTION\ngarbage\n2\nENTITIES\n  x y\n0\nLINE\n8\nA\n0\nENDSEC\n0\nEOF\n',
  'header empty string value is recovered': '0\nSECTION\n2\nHEADER\n9\n$MENU\n1\n9\n$ELEVATION\n40\n0.0\n9\n$X\n2\n9\nnot-dollar\n0\nENDSEC\n0\nEOF',
  'text codes keep surrounding spaces': '0\nTEXT\n1\n  padded text  \n3\n\tmore \n300\n x \n8\n  LAYER  \n7\n Style \n',
  'mixed line ends': '0\r\nSECTION\r2\nENTITIES\r\n0\n\rLINE\r\n0\r\nEOF\r\n',
  'no final line break': '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF',
  'blank and negative codes': '\n\n-5\nreactor\n  0  \n  LINE  \n1001\nACAD\n1000\n  keep? \n',
  'non-ASCII edge whitespace': '1\n value \n2\n　name　\n8\n Lag \n',
  'odd trailing code line': '0\nSECTION\n2\n',
  'long values (detached copies)': `0\nLAYER\n2\n${'VERY-LONG-LAYER-NAME-'.repeat(4)}\n1\n${'Long text value '.repeat(10)}\n`,
};

describe('DxfPairReader keeps the legacy tokenizer semantics', () => {
  for (const [name, text] of Object.entries(EDGE_CASES)) {
    it(name, () => {
      const expected = legacyTokenize(text);
      expect(readAll(new DxfPairReader(text))).toEqual(expected);
      for (const size of [1, 2, 3, 5, 8]) expect(readAll(chunkedReader(text, size))).toEqual(expected);
    });
  }

  it('matches on a synthetic drawing with CRLF, LF and CR-only line ends', () => {
    const { text } = buildLargeDxf({ targetBytes: 400_000, seed: 3 });
    const variants = [text, text.replace(/\r\n/g, '\n'), text.replace(/\r\n/g, '\r')];
    for (const v of variants) {
      const expected = legacyTokenize(v);
      expect(readAll(new DxfPairReader(v))).toEqual(expected);
      expect(readAll(chunkedReader(v, 4093))).toEqual(expected);
    }
  });

  it('CR-only files are read as fast as LF files (no rescan of the buffer per line)', () => {
    // One 4 MB buffer, as the streaming decoder hands over: a per-line search for the missing line ending
    // used to make this quadratic (about a minute for CR-only, blocking Cancel).
    const lf = buildLargeDxf({ targetBytes: 4_000_000, seed: 5 }).text.replace(/\r\n/g, '\n');
    const cr = lf.replace(/\n/g, '\r');
    const drain = (text: string): number => {
      const reader = new DxfPairReader(text);
      let n = 0;
      while (reader.next()) n++;
      return n;
    };
    expect(drain(cr)).toBe(drain(lf));
    // Timed in interleaved pairs under the same load: only the CR/LF ratio counts, never the absolute time.
    expectCheaperThan({
      label: 'CR-only vs LF line ends, 4 MB',
      cheap: { name: 'CR', prepare: () => cr, measure: drain },
      costly: { name: 'LF', prepare: () => lf, measure: drain },
      maxRatio: 4,
    });
  });

  it('counts sections and reports comments while streaming', () => {
    const reader = new DxfPairReader('999\nhello\n0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n');
    const comments: string[] = [];
    reader.onComment = (c) => comments.push(c);
    readAll(reader);
    expect(comments).toEqual(['hello']);
    expect([reader.sectionCount, reader.endsecCount, reader.hasEof]).toEqual([1, 1, true]);
  });

  it('detachString returns an equal standalone copy', () => {
    const parent = 'x'.repeat(1000) + 'LAYER-NAME-THAT-IS-LONG' + 'y'.repeat(1000);
    const slice = parent.slice(1000, 1023);
    expect(detachString(slice)).toBe(slice);
  });
});

describe('large DXF import (synthetic drawing, generated at test time)', () => {
  // ~6 MB: crosses the 4 MiB decode chunk and several 120k-pair section parts.
  const { text, counts } = buildLargeDxf({ targetBytes: 6_000_000, seed: 7 });
  const bytes = new TextEncoder().encode(text);

  it('string, byte-stream and async parses give the same document as the generator wrote', async () => {
    const fromText = parseDxfWithStats(text, 'synthetic.dxf');
    const fromBytes = parseDxfBytesWithStats(bytes, 'synthetic.dxf');
    const fromAsync = await parseDxfBytesAsync(bytes, 'synthetic.dxf', { sliceMs: 5 });
    const fp = docFingerprint(fromText);
    expect(docFingerprint(fromBytes)).toBe(fp);
    expect(docFingerprint(fromAsync)).toBe(fp);

    const doc = fromBytes.doc;
    expect(fromBytes.skippedCount).toBe(0);
    expect(Object.keys(doc.blocks)).toHaveLength(counts.blocks);
    const byType: Record<string, number> = {};
    for (const e of doc.entities) byType[e.type] = (byType[e.type] ?? 0) + 1;
    const t = counts.top;
    expect(byType).toEqual({
      line: t.line,
      polyline: t.lwpolyline + t.polyline,
      spline: t.spline,
      arc: t.arc,
      circle: t.circle,
      text: t.text,
      mtext: t.mtext,
      hatch: t.hatch,
      insert: t.insert,
    });
    // Old-style POLYLINE/VERTEX/SEQEND and INSERT/ATTRIB/SEQEND runs survive the section-part splits.
    const oldPolyVertices = doc.entities
      .filter((e) => e.type === 'polyline')
      .reduce((n, e) => n + (e as { vertices: unknown[] }).vertices.length, 0);
    expect(oldPolyVertices).toBeGreaterThanOrEqual(t.vertices);
    const withAttribs = doc.entities.filter(
      (e) => e.type === 'insert' && Object.keys((e as { attributes?: Record<string, string> }).attributes ?? {}).length > 0,
    );
    expect(withAttribs).toHaveLength(t.attribs);
    const blockEntities = Object.values(doc.blocks).reduce((n, b) => n + b.entities.length, 0);
    const b = counts.block;
    expect(blockEntities).toBe(b.line + b.lwpolyline + b.polyline + b.spline + b.arc + b.circle + b.text + b.mtext + b.hatch);
  });

  it('LF-only and CRLF files give the same document', () => {
    const lf = parseDxfBytesWithStats(new TextEncoder().encode(text.replace(/\r\n/g, '\n')), 'synthetic.dxf');
    expect(docFingerprint(lf)).toBe(docFingerprint(parseDxfBytesWithStats(bytes, 'synthetic.dxf')));
  });

  it('splitting sections (and very large blocks) into small parts never changes the document', async () => {
    // Reference: every section read as one part (no splitting at all), so a split bug in the default
    // part size cannot hide on both sides of the comparison.
    const whole = { sliceMs: 60_000, partPairs: Number.POSITIVE_INFINITY };
    const reference = docFingerprint(await parseDxfBytesAsync(bytes, 'synthetic.dxf', whole));
    expect(docFingerprint(parseDxfBytesWithStats(bytes, 'synthetic.dxf'))).toBe(reference);
    for (const partPairs of [1, 7, 5_000]) {
      // A long slice keeps this a pure split test (no event-loop round trip per part).
      const split = await parseDxfBytesAsync(bytes, 'synthetic.dxf', { sliceMs: 60_000, partPairs });
      expect(docFingerprint(split)).toBe(reference);
    }

    // Hand-written corner cases: old-style polyline, nested insert with attributes and ATTDEF inside a
    // block, a paper-space block, and a last block whose ENDBLK is missing at the end of the section.
    const rec = (...pairs: Array<string | number>) => pairs.join('\n');
    const corner = [
      rec(0, 'SECTION', 2, 'BLOCKS'),
      rec(0, 'BLOCK', 2, 'TAG', 10, 0, 20, 0),
      rec(0, 'ATTDEF', 8, '0', 10, 1, 20, 2, 40, 2.5, 1, 'v', 2, 'NO', 3, 'Number'),
      rec(0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 5, 21, 0),
      rec(0, 'ENDBLK'),
      rec(0, 'BLOCK', 2, 'BIG', 10, 1, 20, 1),
      rec(0, 'POLYLINE', 8, 'A', 66, 1, 70, 1),
      rec(0, 'VERTEX', 8, 'A', 10, 0, 20, 0),
      rec(0, 'VERTEX', 8, 'A', 10, 4, 20, 0),
      rec(0, 'VERTEX', 8, 'A', 10, 4, 20, 3),
      rec(0, 'SEQEND'),
      rec(0, 'INSERT', 8, 'A', 66, 1, 2, 'TAG', 10, 3, 20, 3),
      rec(0, 'ATTRIB', 8, 'A', 10, 3, 20, 3, 40, 2.5, 1, '42', 2, 'NO'),
      rec(0, 'SEQEND'),
      rec(0, 'CIRCLE', 8, 'A', 10, 2, 20, 2, 40, 1),
      rec(0, 'ENDBLK'),
      rec(0, 'BLOCK', 2, '*Paper_Space', 10, 0, 20, 0),
      rec(0, 'LINE', 8, '0', 5, 'A1', 10, 0, 20, 0, 11, 1, 21, 1),
      rec(0, 'ENDBLK'),
      rec(0, 'BLOCK', 2, 'OPEN', 10, 0, 20, 0),
      rec(0, 'ARC', 8, '0', 10, 0, 20, 0, 40, 1, 50, 0, 51, 90),
      rec(0, 'ENDSEC'),
      rec(0, 'SECTION', 2, 'ENTITIES'),
      rec(0, 'INSERT', 8, '0', 2, 'BIG', 10, 0, 20, 0),
      rec(0, 'ENDSEC'),
      rec(0, 'EOF'),
    ].join('\n');
    const cornerBytes = new TextEncoder().encode(`${corner}\n`);
    const cornerRef = parseDxfBytesWithStats(cornerBytes, 'corner.dxf');
    expect(Object.keys(cornerRef.doc.blocks).sort()).toEqual(['BIG', 'OPEN', 'TAG']);
    expect(cornerRef.doc.blocks.TAG.attDefs).toHaveLength(1);
    expect(cornerRef.doc.blocks.BIG.entities.map((e) => e.type)).toEqual(['polyline', 'insert', 'circle']);
    const cornerWhole = docFingerprint(await parseDxfBytesAsync(cornerBytes, 'corner.dxf', whole));
    for (let partPairs = 1; partPairs <= 9; partPairs++) {
      const split = await parseDxfBytesAsync(cornerBytes, 'corner.dxf', { sliceMs: 60_000, partPairs });
      expect(docFingerprint(split)).toBe(docFingerprint(cornerRef));
      expect(docFingerprint(split)).toBe(cornerWhole);
    }
  });

  it('a single very large block is read in several short steps (the UI stays responsive)', async () => {
    const lines = ['0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '2', 'HUGE', '10', '0', '20', '0'];
    for (let i = 0; i < 30_000; i++) lines.push('0', 'LINE', '8', '0', '10', String(i), '20', '0', '11', String(i + 1), '21', '1');
    lines.push('0', 'ENDBLK', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC', '0', 'EOF', '');
    const huge = new TextEncoder().encode(lines.join('\n'));
    let steps = 0;
    const res = await parseDxfBytesAsync(huge, 'huge-block.dxf', { sliceMs: 0, onProgress: () => steps++ });
    expect(res.doc.blocks.HUGE.entities).toHaveLength(30_000);
    // 180k pairs in one block: the parse pauses inside the block (two BLOCKS parts + ENTITIES) instead of
    // reading the whole block in one uninterrupted step.
    expect(steps).toBeGreaterThanOrEqual(3);
  });

  it('falls back to Windows-1252 when invalid UTF-8 first appears after the first decode chunk', () => {
    // No declared codepage, so the import tries strict UTF-8 first.
    const plain = text.replace('9\r\n$DWGCODEPAGE\r\n3\r\nANSI_1252\r\n', '');
    const at = plain.lastIndexOf('Building A-12');
    expect(at).toBeGreaterThan(5 * 1024 * 1024);
    const latin = encodeLatin1(`${plain.slice(0, at)}Bygning æøå${plain.slice(at + 'Building A-12'.length)}`);
    const streamed = parseDxfBytesWithStats(latin, 'latin.dxf');
    expect(docFingerprint(streamed)).toBe(docFingerprint(parseDxfWithStats(decodeDxfBytes(latin), 'latin.dxf')));
    expect(streamed.doc.entities.some((e) => e.type === 'text' && (e as { text: string }).text.startsWith('Bygning æøå'))).toBe(true);
  });

  it('declared ANSI_1252 codepage text decodes in the byte stream', () => {
    const { text: latinText } = buildLargeDxf({ targetBytes: 200_000, seed: 11, latin1Text: true });
    const latin = encodeLatin1(latinText);
    const streamed = parseDxfBytesWithStats(latin, 'latin.dxf');
    expect(docFingerprint(streamed)).toBe(docFingerprint(parseDxfWithStats(decodeDxfBytes(latin), 'latin.dxf')));
    expect(streamed.doc.entities.some((e) => e.type === 'text' && (e as { text: string }).text.includes('æøå'))).toBe(true);
  });

  it('reports progress, and stops cleanly on cancel or when memory runs out', async () => {
    const seen: number[] = [];
    await parseDxfBytesAsync(bytes, 'synthetic.dxf', { sliceMs: 0, onProgress: (f) => seen.push(f) });
    expect(seen.length).toBeGreaterThan(3);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen[seen.length - 1]).toBeLessThanOrEqual(1);

    const ctrl = new AbortController();
    const cancelled = parseDxfBytesAsync(bytes, 'synthetic.dxf', {
      sliceMs: 0,
      signal: ctrl.signal,
      onProgress: (f) => {
        if (f > 0.3) ctrl.abort();
      },
    });
    await expect(cancelled).rejects.toBeInstanceOf(DxfImportCancelledError);

    const already = new AbortController();
    already.abort();
    await expect(parseDxfBytesAsync(bytes, 'x.dxf', { signal: already.signal })).rejects.toBeInstanceOf(DxfImportCancelledError);

    let checks = 0;
    const tooLarge = parseDxfBytesAsync(bytes, 'huge.dxf', { sliceMs: 0, isMemoryExhausted: () => ++checks > 2 });
    await expect(tooLarge).rejects.toBeInstanceOf(DxfImportTooLargeError);
    await expect(parseDxfBytesAsync(bytes, 'huge.dxf', { sliceMs: 0, isMemoryExhausted: () => true })).rejects.toThrow(
      /"huge\.dxf" is too large to open on this device.*Nothing was changed/,
    );
  });

  it('frees memory once before giving up when the heap is full (e.g. of a just closed drawing)', async () => {
    const expected = await parseDxfBytesAsync(bytes, 'synthetic.dxf');
    // Heap "full" until the relief runs (garbage collected): the import continues and lands everything.
    let full = true;
    let reliefs = 0;
    const res = await parseDxfBytesAsync(bytes, 'synthetic.dxf', {
      sliceMs: 0,
      isMemoryExhausted: () => full,
      relieveMemory: async () => {
        reliefs++;
        full = false;
        return true;
      },
    });
    expect(reliefs).toBe(1);
    expect(res.doc.entities.length).toBe(expected.doc.entities.length);
    // Relief that frees nothing, or a second exhaustion after a relief, still stops with the clear message.
    await expect(
      parseDxfBytesAsync(bytes, 'huge.dxf', { sliceMs: 0, isMemoryExhausted: () => true, relieveMemory: async () => false }),
    ).rejects.toBeInstanceOf(DxfImportTooLargeError);
    let checks = 0;
    reliefs = 0;
    await expect(
      parseDxfBytesAsync(bytes, 'huge.dxf', {
        sliceMs: 0,
        isMemoryExhausted: () => ++checks === 1 || checks > 4,
        relieveMemory: async () => (++reliefs, true),
      }),
    ).rejects.toBeInstanceOf(DxfImportTooLargeError);
    expect(reliefs).toBe(1);
    // Cancel pressed while memory is being freed wins.
    const ctrl = new AbortController();
    await expect(
      parseDxfBytesAsync(bytes, 'synthetic.dxf', {
        sliceMs: 0,
        signal: ctrl.signal,
        isMemoryExhausted: () => true,
        relieveMemory: async () => (ctrl.abort(), true),
      }),
    ).rejects.toBeInstanceOf(DxfImportCancelledError);
  });

  it('keeps the existing error messages for empty and truncated files', () => {
    expect(() => parseDxfBytesWithStats(new TextEncoder().encode('  \r\n '), 'e.dxf')).toThrow(/file is empty/);
    const truncated = bytes.subarray(0, Math.floor(bytes.length / 2));
    expect(() => parseDxfBytesWithStats(truncated, 't.dxf')).toThrow();
    expect(() => parseDxfWithStats(decodeDxfBytes(truncated), 't.dxf')).toThrow();
  });
});

describe('large DXF import budgets (CI scale)', () => {
  it('parses a 32 MB drawing within time and memory budgets', async () => {
    // Node-only modules, loaded by name so the browser-typed project config needs no Node typings.
    const v8Name = 'node:v8';
    const vmName = 'node:vm';
    const v8 = await import(/* @vite-ignore */ v8Name);
    const vm = await import(/* @vite-ignore */ vmName);
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const proc = (globalThis as unknown as { process: { memoryUsage: () => { heapUsed: number; external: number } } }).process;
    const bytes = new TextEncoder().encode(buildLargeDxf({ targetBytes: 32_000_000, seed: 5 }).text);
    const size = bytes.length;
    // Node may keep large decoded strings outside the JS heap ("external"), so count both.
    const used = () => {
      const m = proc.memoryUsage();
      return m.heapUsed + m.external;
    };
    gc();
    const before = used();

    let stats: DxfParseStats | null = parseDxfBytesWithStats(bytes, 'budget.dxf');
    expect(stats.doc.entities.length).toBeGreaterThan(80_000);
    stats = null;
    gc();

    // Live heap sampled between work slices: the streaming import holds the growing document plus one
    // bounded section part, never the whole decoded text or one pair array for the whole file.
    let peakLive = 0;
    stats = await parseDxfBytesAsync(bytes, 'budget.dxf', {
      sliceMs: 0,
      onProgress: () => {
        gc();
        peakLive = Math.max(peakLive, used() - before);
      },
    });
    gc();
    const retained = used() - before;
    // Locally: ~0.9 s, retained ≈2–3× the file size (vertex-heavy synthetic drawing), peak live ≈ retained.
    // Holding the decoded text alone would add ≈1× the file size; the old tokenizer also held its line
    // array and every pair.
    expect(retained).toBeLessThan(size * 4);
    expect(peakLive).toBeLessThan(retained + size * 0.75);
    expect(stats.doc.entities.length).toBeGreaterThan(80_000);
    stats = null;
    gc();
    // Speed as growth, not as a time limit (it was "under 6 s", which a busy PC missed with unchanged code):
    // 8 MB and 32 MB timed in turn under the same load. Linear parsing gives about 4.
    const sized = new Map([[8_000_000, new TextEncoder().encode(buildLargeDxf({ targetBytes: 8_000_000, seed: 5 }).text)], [32_000_000, bytes]]);
    expectGrowth({
      label: 'parse a synthetic n-byte DXF',
      sizes: [8_000_000, 32_000_000],
      prepare: (n) => sized.get(n)!,
      measure: (b) => parseDxfBytesWithStats(b, 'budget.dxf').doc.entities.length,
      check: (count) => expect(count).toBeGreaterThan(0),
    });
  });
});
