import { describe, expect, it } from 'vitest';
import { aciToHex, createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type InsertEntity, type Layer } from '@core/index';
import { openReplacementsLine } from '@core/openReplacements';
import { parseDxf, parseDxfWithStats } from './parser';
import { writeDxf } from './writer';
import { parseDwg, writeDwgR2000 } from '../dwg/index';

/**
 * lag-navne-store-smaa-01 (facit F1–F7, F13–F15) on real files. A DXF with the layers "Wall" (red) and "WALL" (green)
 * opened as one layer: both lines green, the red color lost, and saving wrote one layer. Now both layers stay, the
 * second as "WALL (2)", opening says so, and saving to DXF and DWG and opening again twice keeps them.
 *
 * Synthetic files only. `DESK2D_CASE_TEST_OUT=<dir>` keeps the saved files for a check in another CAD program.
 */
const OUT_DIR = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DESK2D_CASE_TEST_OUT;
async function keep(name: string, data: Uint8Array | string): Promise<void> {
  if (!OUT_DIR) return;
  const fsModName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModName)) as {
    mkdirSync: (p: string, o: { recursive: boolean }) => void;
    writeFileSync: (p: string, d: Uint8Array | string) => void;
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(`${OUT_DIR.replace(/[\\/]+$/, '')}/${name}`, data);
}

const P = (pairs: Array<[number, string | number]>) => pairs.map(([c, v]) => `${c}\n${v}`).join('\n');

/** Layer name, ACI color, linetype, flags (1 frozen, 4 locked), plot flag. */
const LAYERS: Array<[string, number, string, number, number]> = [
  ['0', 7, 'CONTINUOUS', 0, 1],
  ['Wall', 1, 'CONTINUOUS', 0, 1],
  ['WALL', 3, 'CONTINUOUS', 0, 1],
  ['Door', 2, 'DASHED', 0, 1],
  ['DOOR', 2, 'DASHED', 0, 1],
  ['dør', 1, 'CONTINUOUS', 0, 1],
  ['DØR', 5, 'CONTINUOUS', 4, 0],
  ['Straße', 4, 'CONTINUOUS', 0, 1],
  ['STRASSE', 4, 'CONTINUOUS', 0, 1],
  ['kılıf', 6, 'CONTINUOUS', 0, 1],
  ['KILIF', 6, 'CONTINUOUS', 1, 1],
];

/** The DXF another program could write: AC1021 (UTF-8), layers, two blocks, two text styles, two dimension styles. */
function twinsDxf(): string {
  const line = (layer: string, y: number) => P([[0, 'LINE'], [8, layer], [10, 0], [20, y], [11, 100], [21, y]]);
  return [
    P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1021'], [9, '$INSUNITS'], [70, 4], [9, '$CLAYER'], [8, 'WALL'], [0, 'ENDSEC']]),
    P([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, LAYERS.length]]),
    ...LAYERS.map(([n, aci, lt, flags, plot]) => P([[0, 'LAYER'], [2, n], [70, flags], [62, aci], [6, lt], [290, plot]])),
    P([[0, 'ENDTAB'], [0, 'TABLE'], [2, 'STYLE'], [70, 2]]),
    P([[0, 'STYLE'], [2, 'Notat'], [70, 0], [40, 0], [41, 1], [3, 'arial.ttf']]),
    P([[0, 'STYLE'], [2, 'NOTAT'], [70, 0], [40, 0], [41, 0.7], [3, 'arial.ttf']]),
    P([[0, 'ENDTAB'], [0, 'TABLE'], [2, 'DIMSTYLE'], [70, 2]]),
    P([[0, 'DIMSTYLE'], [2, 'Mål'], [70, 0], [140, 2.5], [41, 2.5]]),
    P([[0, 'DIMSTYLE'], [2, 'MÅL'], [70, 0], [140, 5], [41, 5]]),
    P([[0, 'ENDTAB'], [0, 'ENDSEC']]),
    P([[0, 'SECTION'], [2, 'BLOCKS']]),
    P([[0, 'BLOCK'], [8, '0'], [2, 'Pin'], [70, 0], [10, 0], [20, 0]]), P([[0, 'CIRCLE'], [8, '0'], [10, 0], [20, 0], [40, 5]]), P([[0, 'ENDBLK'], [8, '0']]),
    P([[0, 'BLOCK'], [8, '0'], [2, 'PIN'], [70, 0], [10, 0], [20, 0]]), P([[0, 'CIRCLE'], [8, '0'], [10, 0], [20, 0], [40, 9]]), P([[0, 'ENDBLK'], [8, '0']]),
    P([[0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]),
    ...LAYERS.slice(1).map(([n], i) => line(n, i * 10)),
    P([[0, 'INSERT'], [8, 'Wall'], [2, 'Pin'], [10, 200], [20, 0]]),
    P([[0, 'INSERT'], [8, 'WALL'], [2, 'PIN'], [10, 300], [20, 0]]),
    P([[0, 'TEXT'], [8, '0'], [7, 'NOTAT'], [10, 0], [20, 200], [40, 2.5], [1, 'Smal']]),
    P([[0, 'ENDSEC'], [0, 'EOF']]),
  ].join('\n');
}

const layerSummary = (doc: CadDocument) =>
  doc.layers.filter((l) => l.name !== '0' && !['DIMENSIONS', 'CENTER', 'HIDDEN', 'HATCH', 'TEXT', 'DEFPOINTS'].includes(l.name))
    .map((l) => ({ name: l.name, aci: l.colorAci, linetype: l.linetype, frozen: l.frozen, locked: l.locked, printable: l.printable }))
    .sort((a, b) => a.name.localeCompare(b.name));
const lineLayerByY = (doc: CadDocument) =>
  Object.fromEntries(doc.entities.filter((e) => e.type === 'line').map((e) => [(e as { p1: { y: number } }).p1.y, e.layer]));

function expectTwinsKept(doc: CadDocument): void {
  const byName = new Map(doc.layers.map((l) => [l.name, l]));
  expect(byName.get('Wall')).toMatchObject({ colorAci: 1 });
  expect(byName.get('WALL (2)')).toMatchObject({ colorAci: 3 });
  expect(byName.get('Door')).toMatchObject({ colorAci: 2, linetype: 'DASHED' });
  expect(byName.has('DOOR')).toBe(false);
  expect(byName.get('dør')).toMatchObject({ colorAci: 1, locked: false, printable: true });
  expect(byName.get('DØR (2)')).toMatchObject({ colorAci: 5, locked: true, printable: false });
  expect(byName.get('Straße')).toMatchObject({ colorAci: 4 });
  expect(byName.get('STRASSE (2)')).toMatchObject({ colorAci: 4 });
  expect(byName.get('kılıf')).toMatchObject({ colorAci: 6, frozen: false });
  expect(byName.get('KILIF (2)')).toMatchObject({ colorAci: 6, frozen: true });
  expect(lineLayerByY(doc)).toMatchObject({ 0: 'Wall', 10: 'WALL (2)', 20: 'Door', 30: 'Door', 40: 'dør', 50: 'DØR (2)' });
  expect(Object.keys(doc.blocks).filter((n) => !n.startsWith('*')).sort()).toEqual(['PIN (2)', 'Pin']);
  const inserts = doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
  expect(inserts.map((i) => [i.blockName, i.layer])).toEqual([['Pin', 'Wall'], ['PIN (2)', 'WALL (2)']]);
  expect((doc.blocks['PIN (2)'].entities[0] as { radius: number }).radius).toBeCloseTo(9);
  expect((doc.textStyles ?? []).filter((s) => /notat/i.test(s.name)).map((s) => [s.name, s.widthFactor])).toEqual([['Notat', 1], ['NOTAT (2)', 0.7]]);
  expect((doc.entities.find((e) => e.type === 'text') as { styleName?: string }).styleName).toBe('NOTAT (2)');
  const dims = (doc.dimStyles ?? []).filter((s) => /^m[åÅ]l/i.test(s.name)).map((s) => [s.name, s.textHeight]);
  expect(dims).toEqual([['Mål', 2.5], ['MÅL (2)', 5]]);
}

describe('opening a DXF with names that differ only in letter case (F1–F7)', () => {
  it('keeps every layer, block and style with its properties, and says what it renamed or joined', async () => {
    await keep('kilde-tvillinger.dxf', twinsDxf());
    const read = parseDxfWithStats(twinsDxf(), 'tvillinger.dxf');
    expectTwinsKept(read.doc);
    expect(read.doc.currentLayer).toBe('WALL (2)');
    const changes = (read.replaced.names ?? []).map((c) => `${c.kind} ${c.from}>${c.to}${c.merged ? ' joined' : ''}`);
    expect(changes).toEqual([
      'layer WALL>WALL (2)', 'layer DOOR>Door joined', 'layer DØR>DØR (2)', 'layer STRASSE>STRASSE (2)', 'layer KILIF>KILIF (2)',
      'block PIN>PIN (2)', 'textstyle NOTAT>NOTAT (2)', 'dimstyle MÅL>MÅL (2)',
    ]);
    const note = openReplacementsLine('tvillinger.dxf', read.replaced) ?? '';
    expect(note).toContain('kept apart with their own properties: layer WALL → WALL (2); layer DØR → DØR (2)');
    expect(note).toContain('joined: layer DOOR → Door');
  });

  it('linetypes: Desk2D has one set of named linetypes, so "Dashed" and "DASHED" are the same linetype (nothing to lose)', () => {
    const dxf = twinsDxf().replace(P([[0, 'LAYER'], [2, 'Door'], [70, 0], [62, 2], [6, 'DASHED']]), P([[0, 'LAYER'], [2, 'Door'], [70, 0], [62, 2], [6, 'Dashed']]));
    const doc = parseDxf(dxf, 'lt.dxf');
    expect(doc.layers.find((l) => l.name === 'Door')?.linetype).toBe('DASHED');
    expect(doc.layers.some((l) => l.name === 'DOOR')).toBe(false);
  });

  it('F15: an ordinary file without such names opens exactly as before and says nothing about names', () => {
    const plain = twinsDxf().split('\n').join('\n')
      .replace(/\n2\nWALL\n/g, '\n2\nWALL-B\n').replace(/\n8\nWALL\n/g, '\n8\nWALL-B\n');
    const read = parseDxfWithStats(plain, 'plain.dxf');
    expect(read.doc.layers.map((l) => l.name)).toContain('WALL-B');
    expect(read.doc.layers.map((l) => l.name)).not.toContain('WALL-B (2)');
    expect((read.replaced.names ?? []).some((c) => c.from.startsWith('WALL'))).toBe(false);
  });
});

describe('save to DXF and DWG, open again twice (F13)', () => {
  it('DXF: the same layers, colors, blocks and styles after two round trips', async () => {
    const first = parseDxf(twinsDxf(), 'tvillinger.dxf');
    const out1 = writeDxf(first);
    await keep('gemt-1.dxf', out1);
    const second = parseDxf(out1, 'gemt-1.dxf');
    const out2 = writeDxf(second);
    await keep('gemt-2.dxf', out2);
    const third = parseDxf(out2, 'gemt-2.dxf');
    for (const doc of [second, third]) {
      expectTwinsKept(doc);
      expect(layerSummary(doc)).toEqual(layerSummary(first));
    }
  });

  it('DWG: the same layers, colors, blocks and styles after two round trips', async () => {
    const first = parseDxf(twinsDxf(), 'tvillinger.dxf');
    const out1 = writeDwgR2000(first);
    await keep('gemt-1.dwg', out1);
    const second = (await parseDwg(out1, 'gemt-1.dwg')).doc;
    const out2 = writeDwgR2000(second);
    await keep('gemt-2.dwg', out2);
    const third = (await parseDwg(out2, 'gemt-2.dwg')).doc;
    for (const doc of [second, third]) {
      expect(layerSummary(doc)).toEqual(layerSummary(first));
      expect(lineLayerByY(doc)).toMatchObject({ 0: 'Wall', 10: 'WALL (2)', 50: 'DØR (2)' });
      expect(Object.keys(doc.blocks).filter((n) => !n.startsWith('*')).sort()).toEqual(['PIN (2)', 'Pin']);
    }
  });

  it('F14: a drawing that still holds two spellings is saved without dropping one (DXF and DWG)', async () => {
    const doc = createBlankDocument('Gem', 'mm');
    const layer = (name: string, colorAci: number): Layer => ({ name, color: aciToHex(colorAci), colorAci, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    doc.layers.push(layer('Wall', 1), layer('WALL', 3));
    doc.entities = [
      { ...makeBaseProps(doc), type: 'line', layer: 'Wall', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as unknown as CadEntity,
      { ...makeBaseProps(doc), type: 'line', layer: 'WALL', p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 } } as unknown as CadEntity,
    ];
    const viaDxf = parseDxf(writeDxf(doc), 'g.dxf');
    const viaDwg = (await parseDwg(writeDwgR2000(doc), 'g.dwg')).doc;
    for (const back of [viaDxf, viaDwg]) {
      expect(back.layers.find((l) => l.name === 'Wall')?.colorAci).toBe(1);
      expect(back.layers.find((l) => l.name === 'WALL (2)')?.colorAci).toBe(3);
      expect(lineLayerByY(back)).toMatchObject({ 0: 'Wall', 10: 'WALL (2)' });
    }
  });
});

// ─── A DWG with two spellings ──────────────────────────────────────────────────────────────────────────────────────
// Desk2D (and other programs) never write one, so the test writes "Wall" and "WALX" and changes the name in the file:
// an R2000 name is 8-bit characters at any bit position, and the object holding it carries a CRC-16 (seed 0xC0C1).

function crc16(data: Uint8Array, start: number, end: number): number {
  let crc = 0xc0c1;
  for (let i = start; i < end; i++) {
    crc ^= data[i];
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

function renameInDwg(bytes: Uint8Array, from: string, to: string): Uint8Array {
  expect(to.length).toBe(from.length);
  const out = bytes.slice();
  const bit = (pos: number) => (bytes[pos >> 3] >> (7 - (pos & 7))) & 1;
  const byteAt = (pos: number) => { let v = 0; for (let i = 0; i < 8; i++) v = (v << 1) | bit(pos + i); return v; };
  const put = (pos: number, v: number) => {
    for (let i = 0; i < 8; i++) {
      const p = pos + i, mask = 1 << (7 - (p & 7));
      out[p >> 3] = (v >> (7 - i)) & 1 ? out[p >> 3] | mask : out[p >> 3] & ~mask;
    }
  };
  const objects = new Set<number>();
  const total = bytes.length * 8 - from.length * 8;
  for (let pos = 0; pos <= total; pos++) {
    let hit = true;
    for (let i = 0; i < from.length && hit; i++) hit = byteAt(pos + i * 8) === from.charCodeAt(i);
    if (!hit) continue;
    for (let i = 0; i < to.length; i++) put(pos + i * 8, to.charCodeAt(i));
    // The object around it: MS size (two bytes, below 0x8000), the data, then its CRC over size and data.
    const at = pos >> 3;
    for (let o = at - 2; o >= Math.max(0, at - 8192); o--) {
      const size = bytes[o] | (bytes[o + 1] << 8);
      if (size & 0x8000 || o + 2 + size <= at || o + 4 + size > bytes.length) continue;
      if (crc16(bytes, o, o + 2 + size) === (bytes[o + 2 + size] | (bytes[o + 3 + size] << 8))) { objects.add(o); break; }
    }
  }
  expect(objects.size).toBeGreaterThan(0);
  for (const o of objects) {
    const size = out[o] | (out[o + 1] << 8);
    const crc = crc16(out, o, o + 2 + size);
    out[o + 2 + size] = crc & 0xff;
    out[o + 3 + size] = crc >> 8;
  }
  return out;
}

describe('opening a DWG with names that differ only in letter case (F5)', () => {
  it('keeps "Wall" (red) and "WALL" (green) as two layers and says so', async () => {
    const doc = createBlankDocument('Dwg', 'mm');
    const layer = (name: string, colorAci: number): Layer => ({ name, color: aciToHex(colorAci), colorAci, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    doc.layers.push(layer('Wall', 1), layer('WALX', 3));
    doc.blocks.Pin = { name: 'Pin', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 5 } as unknown as CadEntity] };
    doc.blocks.PIX = { name: 'PIX', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 9 } as unknown as CadEntity] };
    doc.entities = [
      { ...makeBaseProps(doc), type: 'line', layer: 'Wall', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as unknown as CadEntity,
      { ...makeBaseProps(doc), type: 'line', layer: 'WALX', p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 } } as unknown as CadEntity,
      { ...makeBaseProps(doc), type: 'insert', layer: 'Wall', blockName: 'Pin', position: { x: 200, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity,
      { ...makeBaseProps(doc), type: 'insert', layer: 'WALX', blockName: 'PIX', position: { x: 300, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity,
    ];
    const source = renameInDwg(renameInDwg(writeDwgR2000(doc), 'WALX', 'WALL'), 'PIX', 'PIN');
    await keep('kilde-tvillinger.dwg', source);
    const read = await parseDwg(source, 'tvillinger.dwg');
    const byName = new Map(read.doc.layers.map((l) => [l.name, l]));
    expect(byName.get('Wall')?.colorAci).toBe(1);
    expect(byName.get('WALL (2)')?.colorAci).toBe(3);
    expect(lineLayerByY(read.doc)).toEqual({ 0: 'Wall', 10: 'WALL (2)' });
    expect(Object.keys(read.doc.blocks).filter((n) => !n.startsWith('*')).sort()).toEqual(['PIN (2)', 'Pin']);
    const inserts = read.doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(inserts.map((i) => i.blockName)).toEqual(['Pin', 'PIN (2)']);
    expect(openReplacementsLine('tvillinger.dwg', read.replaced)).toContain('layer WALL → WALL (2); block PIN → PIN (2)');
    const saved = writeDwgR2000(read.doc);
    await keep('gemt-fra-dwg.dwg', saved);
    const again = (await parseDwg(saved, 'gemt-fra-dwg.dwg')).doc;
    expect(again.layers.find((l) => l.name === 'WALL (2)')?.colorAci).toBe(3);
  });
});
