import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type XrefEntity } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { getLibreDwg, parseDwg } from '@dwg/reader';
import { xrefFileForDwg } from '@dwg/r2000Writer';
import { serializeDrawingDwg } from './drawingDwg';
import { buildBatchFormatZip } from './batchFileOps';
import { dwgLossQuestion, dwgLossQuestionFiles, saveDetail } from './saveNotice';

/**
 * dwg-xref-tab-01: Save as DWG turned XREFs into loose lines on layer 0 (the layer SLUP was gone, the XREF manager
 * empty after reopening) and named the lost constraints only afterwards. An XREF is now a block on `FILE$0$LAYER`
 * layers that Desk2D opens again as an XREF; what the DWG cannot keep is named with its count before saving.
 */

const SLUP_COLOR = '#ff0000';

/** A column drawing `slup-S1.dxf` attached four times: plain, moved/rotated/scaled, clipped, and unloaded. */
function host(): CadDocument {
  const doc = createBlankDocument('Hal', 'mm');
  doc.layers.push({ name: 'SLUP', color: SLUP_COLOR, linetype: 'CONTINUOUS', lineweight: 0.35, visible: true, frozen: false, locked: false, printable: true });
  const base = makeBaseProps(doc);
  const content = (id: string): CadEntity[] => [
    { ...base, id: id + '-a', layer: 'SLUP', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: id + '-b', layer: 'SLUP', type: 'circle', center: { x: 50, y: 50 }, radius: 40 },
    { ...base, id: id + '-c', layer: 'AKSE', type: 'line', p1: { x: 50, y: -20 }, p2: { x: 50, y: 120 } },
  ] as CadEntity[];
  const xref = (id: string, name: string, extra: Partial<XrefEntity> = {}): XrefEntity => ({
    ...base, id, type: 'xref', name, fileName: 'slup-S1.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    opacity: 0.75, loaded: true, entities: content(id), ...extra,
  });
  doc.entities = [
    xref('x1', 'slup-S1'),
    // A copy of the same XREF (new object ids), moved, rotated and scaled.
    xref('x2', 'slup-S1', { position: { x: 1000, y: 500 }, rotation: Math.PI / 6, scaleX: 2, scaleY: 2 }),
    xref('x3', 'slup-S1_1', {
      position: { x: 3000, y: 0 }, layerOverrides: { AKSE: { visible: false } },
      clipPolygon: [{ x: 2990, y: -10 }, { x: 3060, y: -10 }, { x: 3060, y: 60 }, { x: 2990, y: 60 }],
    }),
    xref('x4', 'slup-S1_2', { position: { x: 5000, y: 0 }, loaded: false }),
  ];
  return doc;
}

/** What other programs read: the raw block table, layers and model space of the file. */
async function raw(bytes: Uint8Array) {
  const libredwg = await getLibreDwg();
  const ptr = libredwg.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
  const { database } = libredwg.convertEx(ptr!);
  libredwg.dwg_free(ptr!);
  type Ent = { type: string; layer?: string; name?: string; insertionPoint?: { x: number; y: number }; xScale?: number; rotation?: number };
  const blocks = database.tables.BLOCK_RECORD.entries as unknown as Array<{ name: string; entities?: Ent[] }>;
  const layers = database.tables.LAYER.entries as unknown as Array<{ name: string; colorIndex?: number }>;
  return { database, blocks, layers, model: blocks.find((b) => b.name.toUpperCase() === '*MODEL_SPACE')?.entities ?? [] };
}

describe('Save as DWG keeps XREFs', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  it('opens again as the same XREFs: copies, placement, scale, rotation, clip, layer settings and the source layers', async () => {
    const doc = host();
    const { bytes, notices } = serializeDrawingDwg(doc);
    expect(notices).toContain('XREFs saved as blocks (4)');
    expect(notices.some((n) => n.startsWith('Converted to plain geometry'))).toBe(false);
    const back = (await parseDwg(bytes, 'Hal.dwg')).doc;
    const xrefs = back.entities.filter((e): e is XrefEntity => e.type === 'xref');
    expect(back.entities).toHaveLength(4);
    expect(xrefs.map((x) => [x.name, x.fileName, x.loaded])).toEqual([
      ['slup-S1', 'slup-S1.dxf', true], ['slup-S1', 'slup-S1.dxf', true], ['slup-S1_1', 'slup-S1.dxf', true], ['slup-S1_2', 'slup-S1.dxf', false],
    ]);
    doc.entities.forEach((src, i) => {
      const x = src as XrefEntity;
      expect(xrefs[i].position.x).toBeCloseTo(x.position.x, 6);
      expect(xrefs[i].position.y).toBeCloseTo(x.position.y, 6);
      expect(xrefs[i].scaleX).toBeCloseTo(x.scaleX, 9);
      expect(xrefs[i].rotation).toBeCloseTo(x.rotation, 9);
      expect(xrefs[i].opacity).toBeCloseTo(0.75, 9);
      expect(xrefs[i].visible).not.toBe(false);
      // The objects keep their source layers and drawing-local coordinates.
      expect(xrefs[i].entities.map((c) => [c.type, c.layer])).toEqual([['line', 'SLUP'], ['circle', 'SLUP'], ['line', 'AKSE']]);
      expect(xrefs[i].entities[1]).toMatchObject({ center: { x: 50, y: 50 }, radius: 40 });
    });
    expect(xrefs[2].clipPolygon).toEqual((doc.entities[2] as XrefEntity).clipPolygon);
    expect(xrefs[2].layerOverrides).toEqual({ AKSE: { visible: false } });
    // The helper layers and blocks are not left in the drawing.
    expect(back.layers.map((l) => l.name).filter((n) => n.includes('$0$'))).toEqual([]);
    expect(back.layers.find((l) => l.name === 'SLUP')?.color).toBe(SLUP_COLOR);
    expect(Object.keys(back.blocks)).toEqual([]);
  });

  it('other programs get one block per XREF on FILE$0$LAYER layers, never loose lines on layer 0', async () => {
    const { blocks, layers, model } = await raw(serializeDrawingDwg(host()).bytes);
    expect(model.filter((e) => e.type !== 'INSERT')).toEqual([]);
    const inserts = model.map((e) => e.name);
    // Both copies of slup-S1 share its block; the clipped copy is its clipped picture in an anonymous block.
    expect(inserts.filter((n) => n === 'slup-S1')).toHaveLength(2);
    expect(inserts.filter((n) => /^\*U\d+$/.test(n ?? ''))).toHaveLength(1);
    expect(inserts).toContain('slup-S1_2');
    const block = blocks.find((b) => b.name === 'slup-S1');
    expect(block?.entities?.map((e) => [e.type, e.layer])).toEqual([['LINE', 'slup-S1$0$SLUP'], ['CIRCLE', 'slup-S1$0$SLUP'], ['LINE', 'slup-S1$0$AKSE']]);
    const names = layers.map((l) => l.name);
    expect(names).toEqual(expect.arrayContaining(['SLUP', 'slup-S1$0$SLUP', 'slup-S1$0$AKSE', 'slup-S1_1$0$AKSE']));
    // The XREF layer looks like the layer the objects are drawn on in Desk2D.
    expect(layers.find((l) => l.name === 'slup-S1$0$SLUP')?.colorIndex).toBe(layers.find((l) => l.name === 'SLUP')?.colorIndex);
    expect(names.some((n) => n.includes('|'))).toBe(false);
  });

  it('writes the file name or relative path of the source, never a full path', async () => {
    expect(xrefFileForDwg({ fileName: 'C:\\Projekter\\Hal\\slup-S1.dxf' })).toBe('slup-S1.dxf');
    expect(xrefFileForDwg({ fileName: '/home/tegner/hal/slup-S1.dwg' })).toBe('slup-S1.dwg');
    expect(xrefFileForDwg({ fileName: '\\\\server\\share\\slup-S1.dxf' })).toBe('slup-S1.dxf');
    expect(xrefFileForDwg({ fileName: './slup-S1.dxf', relativePath: './grund/slup-S1.dxf' })).toBe('grund/slup-S1.dxf');
    const doc = host();
    for (const e of doc.entities) (e as XrefEntity).fileName = 'C:\\Projekter\\Hal\\slup-S1.dxf';
    const { bytes } = serializeDrawingDwg(doc);
    // A DWG is a bit stream: search every decoded string of the file (names, descriptions and XDATA), not the bytes.
    const text = JSON.stringify((await raw(bytes)).database);
    expect(text).toContain('slup-S1.dxf');
    expect(text).not.toContain('Projekter');
    const back = (await parseDwg(bytes, 'Hal.dwg')).doc;
    expect(back.entities.map((e) => (e as XrefEntity).fileName)).toEqual(Array(4).fill('slup-S1.dxf'));
  });
});

describe('The DWG question names what is lost before saving', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  /** K1: XREFs, 10 constraints, 2 variables and a table in one drawing. */
  function k1(): CadDocument {
    const doc = host();
    doc.constraints = Array.from({ length: 10 }, (_, i) => ({ id: 'c' + i, type: 'horizontal', entityIds: ['x1'] })) as never;
    doc.parameters = [{ name: 'b', expression: '100', value: 100 }, { name: 'h', expression: '50', value: 50 }] as never;
    doc.entities.push({ ...makeBaseProps(doc), id: 't', type: 'table', position: { x: 0, y: -500 }, rows: 2, cols: 2,
      rowHeights: [10, 10], colWidths: [30, 30], cells: [['a', 'b'], ['c', 'd']] } as unknown as CadEntity);
    return doc;
  }

  it('names the XREFs, constraints, variables and the table with their counts in a few short sentences', () => {
    const { notices } = serializeDrawingDwg(k1());
    expect(notices).toContain('Parametric data omitted (constraints × 10, variables × 2)');
    const en = dwgLossQuestion(notices, 'en')!;
    expect(en.message).toBe('1 table becomes loose lines in the DWG file and can no longer be edited there. '
      + '4 XREFs are saved as blocks. Desk2D opens them again as XREFs; other CAD programs show blocks without the link to the source file. '
      + 'Not kept in the DWG file: 10 constraints and 2 variables.');
    expect(en.alsoF2d).toBe('Also save a .f2d (recommended)');
    const da = dwgLossQuestion(notices, 'da')!;
    expect(da.message).toContain("4 XREF'er gemmes som blokke.");
    expect(da.message).toContain('Gemmes ikke i DWG-filen: 10 bindinger og 2 variabler.');
    // The command history says the same, with the counts.
    expect(saveDetail('Parametric data omitted (constraints × 10, variables × 2)', 'da')).toBe('Gemmes ikke i DWG-filen: 10 bindinger og 2 variabler.');
    expect(saveDetail('XREFs saved as blocks (1)', 'de')).toContain('1 XREF wird als Block gespeichert.');
  });

  it('is in every UI language', () => {
    const keys = ['dwgAsk.xrefs.one', 'dwgAsk.xrefs.many', 'dwgAsk.notKept', 'dwgAsk.constraints.many', 'dwgAsk.variables.many',
      'dwgAsk.files', 'dwgAsk.part.xrefs.many', 'dwgAsk.part.lowered', 'dwgAsk.alsoF2dFiles', 'dwgAsk.detailFiles', 'dwgAsk.inZip'];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of keys) {
        const text = tUi(key, lang);
        expect(text, lang + ' ' + key).not.toBe(key);
        if (lang !== 'en' && ['dwgAsk.xrefs.many', 'dwgAsk.files', 'dwgAsk.inZip'].includes(key)) expect(text, lang + ' ' + key).not.toBe(tUi(key, 'en'));
      }
      expect(dwgLossQuestion(serializeDrawingDwg(k1()).notices, lang)!.message).toMatch(/4/);
    }
  });

  it('Batch export names each file in one sentence and can add the .f2d files to the ZIP', () => {
    const plain = createBlankDocument('Plan', 'mm');
    const tabs = [{ doc: k1() }, { doc: plain }, { doc: { ...k1(), name: 'Hal2' } }];
    const result = buildBatchFormatZip(tabs, 'dwg', 'Alle', 'en');
    expect(result.files?.map((f) => f.fileName)).toEqual(['Hal.dwg', 'Plan.dwg', 'Hal2.dwg']);
    const q = dwgLossQuestionFiles(result.files ?? [], 'en')!;
    expect(q.message).toBe('Not everything is kept in the DWG files: Hal.dwg (4 XREFs as blocks, 1 table as loose lines, 10 constraints, and 2 variables); '
      + 'Hal2.dwg (4 XREFs as blocks, 1 table as loose lines, 10 constraints, and 2 variables).');
    expect(q.alsoF2d).toBe('Also add .f2d files (recommended)');
    expect(dwgLossQuestionFiles([{ fileName: 'Plan.dwg', notices: [] }], 'en')).toBeNull();
    const withF2d = buildBatchFormatZip(tabs, 'dwg', 'Alle', 'en', { alsoF2d: true });
    const names = new TextDecoder('latin1').decode(withF2d.bytes);
    for (const name of ['Hal.dwg', 'Hal.f2d', 'Plan.f2d', 'Hal2.f2d']) expect(names).toContain(name);
  });
});
