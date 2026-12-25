import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, createRectangularArray, entityBBox, hexToClosestAci, makeBaseProps, type AssociativeArrayMeta, type CadDocument, type CadEntity, type XrefEntity } from '@core/index';
import { parseDwg } from '@dwg/reader';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { dxfLosses, inspectDxfExport, parseDxf, writeDxf } from '@dxf/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { extractNestableParts } from '@cam/nestingEngine';
import { buildBatchFormatZip, serializeDrawingForFormat } from './batchFileOps';
import { createETransmitPackageWithListing } from './zipPackager';
import { serializeDrawingDwg } from './drawingDwg';
import { dwgLossQuestion, dxfLossQuestion, dxfLossQuestionFiles, dxfExportNotes, saveDetail, withDxfLossText } from './saveNotice';
import { packageLossNotice } from '../../components/PackageExportDialog';

/**
 * dxf-xref-tab-01: Save as DXF bound XREFs inline as loose objects on the source layers (missing from the layer table),
 * left unloaded XREFs out, and named what was lost only after saving. A Desk2D XREF is now written to DXF as it is to
 * DWG (xrefExchange.ts): a block on `FILE$0$LAYER` layers with Desk2D data on the INSERT, opened again as an XREF; what
 * the DXF cannot keep is asked before saving, with the DWG question's words and choices.
 */

const SLUP_COLOR = '#ff0000';

/** A column drawing `slup-S1.dxf` attached four times: plain, moved/rotated/scaled, clipped, and unloaded. */
function host(fileName = 'slup-S1.dxf'): CadDocument {
  const doc = createBlankDocument('Hal', 'mm');
  doc.layers.push({ name: 'SLUP', color: SLUP_COLOR, linetype: 'CONTINUOUS', lineweight: 0.35, visible: true, frozen: false, locked: false, printable: true });
  const base = makeBaseProps(doc);
  const content = (id: string): CadEntity[] => [
    { ...base, id: id + '-a', layer: 'SLUP', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: id + '-b', layer: 'SLUP', type: 'circle', center: { x: 50, y: 50 }, radius: 40 },
    { ...base, id: id + '-c', layer: 'AKSE', type: 'line', p1: { x: 50, y: -20 }, p2: { x: 50, y: 120 } },
  ] as CadEntity[];
  const xref = (id: string, name: string, extra: Partial<XrefEntity> = {}): XrefEntity => ({
    ...base, id, type: 'xref', name, fileName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    opacity: 0.75, loaded: true, entities: content(id), ...extra,
  });
  doc.entities = [
    xref('x1', 'slup-S1'),
    xref('x2', 'slup-S1', { position: { x: 1000, y: 500 }, rotation: Math.PI / 6, scaleX: 2, scaleY: 2 }),
    xref('x3', 'slup-S1_1', {
      position: { x: 3000, y: 0 }, layerOverrides: { AKSE: { visible: false }, SLUP: { color: '#00ff00' } },
      clipPolygon: [{ x: 2990, y: -10 }, { x: 3060, y: -10 }, { x: 3060, y: 60 }, { x: 2990, y: 60 }],
    }),
    xref('x4', 'slup-S1_2', { position: { x: 5000, y: 0 }, loaded: false }),
  ];
  return doc;
}

/** K1: the XREFs plus 10 constraints and 2 variables. */
function k1(): CadDocument {
  const doc = host();
  doc.constraints = Array.from({ length: 10 }, (_, i) => ({ id: 'c' + i, type: 'horizontal', entityIds: ['x1'] })) as never;
  doc.parameters = [{ name: 'b', expression: '100', value: 100 }, { name: 'h', expression: '50', value: 50 }] as never;
  return doc;
}

const saveAsDxf = (doc: CadDocument) => new TextDecoder().decode(serializeDrawingForFormat(doc, 'dxf').bytes);

/** The records of one DXF section, as other programs read them: `{ type, codes }`. */
function records(dxf: string, section: string) {
  const lines = dxf.split(/\r?\n/);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i].trim()), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === 2 && v === section && pairs[i - 1]?.[1] === 'SECTION');
  const out: Array<{ type: string; codes: Array<[number, string]> }> = [];
  for (let i = start + 1; i < pairs.length && pairs[i][1] !== 'ENDSEC'; i++) {
    if (pairs[i][0] === 0) out.push({ type: pairs[i][1], codes: [] });
    else out.at(-1)?.codes.push(pairs[i]);
  }
  return out;
}
const code = (r: { codes: Array<[number, string]> }, c: number) => r.codes.find(([k]) => k === c)?.[1];

describe('Save as DXF keeps XREFs', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  it('opens again as the same XREFs: source, placement, scale, rotation, layer settings, clip and picture', () => {
    const doc = host();
    const back = parseDxf(saveAsDxf(doc), 'Hal.dxf');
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
      expect(xrefs[i].scaleY).toBeCloseTo(x.scaleY, 9);
      expect(xrefs[i].rotation).toBeCloseTo(x.rotation, 9);
      expect(xrefs[i].opacity).toBeCloseTo(0.75, 9);
      expect(xrefs[i].visible).not.toBe(false);
      expect(xrefs[i].entities.map((c) => [c.type, c.layer])).toEqual([['line', 'SLUP'], ['circle', 'SLUP'], ['line', 'AKSE']]);
      expect(xrefs[i].entities[1]).toMatchObject({ center: { x: 50, y: 50 }, radius: 40 });
      // The same picture: the same outline on screen.
      if (x.loaded) {
        const a = entityBBox(x, doc);
        const b = entityBBox(xrefs[i], back);
        for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(b[k]).toBeCloseTo(a[k], 6);
      }
    });
    expect(xrefs[2].clipPolygon).toEqual((doc.entities[2] as XrefEntity).clipPolygon);
    expect(xrefs[2].layerOverrides).toEqual({ AKSE: { visible: false }, SLUP: { color: '#00ff00' } });
    // The helper layers and blocks are not left in the drawing; the drawing's own layer keeps its look.
    expect(back.layers.map((l) => l.name).filter((n) => n.includes('$0$'))).toEqual([]);
    expect(back.layers.find((l) => l.name === 'SLUP')?.color).toBe(SLUP_COLOR);
    expect(Object.keys(back.blocks)).toEqual([]);
    // Saved again, it is the same file (nothing is added on each round trip).
    expect(saveAsDxf(back).split('\n').filter((l) => l.trim() === 'INSERT')).toHaveLength(4);
  });

  it('other programs get one block per XREF on FILE$0$LAYER layers, every layer in the layer table', () => {
    const dxf = saveAsDxf(host());
    const model = records(dxf, 'ENTITIES').filter((r) => code(r, 67) !== '1');
    expect(model.map((r) => r.type)).toEqual(['INSERT', 'INSERT', 'INSERT', 'INSERT']);
    const inserts = model.map((r) => code(r, 2));
    expect(inserts.filter((n) => n === 'slup-S1')).toHaveLength(2);
    expect(inserts.filter((n) => /^\*U\d+$/.test(n ?? ''))).toHaveLength(1);
    expect(inserts).toContain('slup-S1_2');
    // The unloaded copy is invisible in other programs.
    expect(code(model[3], 60)).toBe('1');
    expect(code(model[1], 41)).toBe('2');
    const blocks = records(dxf, 'BLOCKS');
    const blockOf = (name: string) => {
      const i = blocks.findIndex((r) => r.type === 'BLOCK' && code(r, 2) === name);
      const end = blocks.findIndex((r, k) => k > i && r.type === 'ENDBLK');
      return blocks.slice(i + 1, end);
    };
    expect(blockOf('slup-S1').map((r) => [r.type, code(r, 8)])).toEqual([['LINE', 'slup-S1$0$SLUP'], ['CIRCLE', 'slup-S1$0$SLUP'], ['LINE', 'slup-S1$0$AKSE']]);
    // An ordinary block, never the external-reference flag: Desk2D's XREF is not a received external reference.
    expect(code(blocks.find((r) => r.type === 'BLOCK' && code(r, 2) === 'slup-S1')!, 70)).toBe('0');
    // The clipped copy is its clipped picture: nothing outside the clip outline.
    const clipped = blockOf(inserts.find((n) => n?.startsWith('*U'))!);
    expect(clipped.length).toBeGreaterThan(0);
    for (const r of clipped.filter((x) => x.type === 'LINE')) {
      for (const c of [10, 11]) expect(Number(code(r, c))).toBeGreaterThanOrEqual(2990 - 1e-6);
      for (const c of [10, 11]) expect(Number(code(r, c))).toBeLessThanOrEqual(3060 + 1e-6);
    }
    const tables = records(dxf, 'TABLES');
    const layers = tables.filter((r) => r.type === 'LAYER').map((r) => ({ name: code(r, 2)!, aci: code(r, 62) }));
    const names = new Set(layers.map((l) => l.name));
    const used = [...model, ...blocks].map((r) => code(r, 8)).filter((n): n is string => !!n);
    for (const n of used) expect(names, n).toContain(n);
    expect([...names]).toEqual(expect.arrayContaining(['SLUP', 'slup-S1$0$SLUP', 'slup-S1$0$AKSE', 'slup-S1_1$0$SLUP', 'slup-S1_1$0$AKSE']));
    // The XREF layer looks like the layer the objects are drawn on in Desk2D, with this copy's settings.
    const aci = (n: string) => layers.find((l) => l.name === n)?.aci;
    expect(aci('slup-S1$0$SLUP')).toBe(aci('SLUP'));
    expect(Number(aci('slup-S1_1$0$AKSE'))).toBeLessThan(0);
    expect(aci('slup-S1_1$0$SLUP')).toBe(String(hexToClosestAci('#00ff00')));
    expect(aci('slup-S1_1$0$SLUP')).not.toBe(aci('SLUP'));
    expect([...names].some((n) => n.includes('|'))).toBe(false);
  });

  it('a block changed in another program opens with that change, never with older Desk2D data', () => {
    const dxf = saveAsDxf(host());
    // Another program adds a circle to the block and moves the first copy.
    const lines = dxf.split('\n').map((l) => l.trim());
    const pairs: Array<[string, string]> = [];
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i], lines[i + 1]]);
    const block = pairs.findIndex(([c, v], i) => c === '2' && v === 'slup-S1' && pairs[i - 1]?.[1] === 'AcDbBlockBegin');
    const endblk = pairs.findIndex(([c, v], i) => i > block && c === '0' && v === 'ENDBLK');
    pairs.splice(endblk, 0, ['0', 'CIRCLE'], ['8', 'slup-S1$0$SLUP'], ['10', '50'], ['20', '50'], ['30', '0'], ['40', '10']);
    const entities = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
    const firstInsert = pairs.findIndex(([c, v], i) => i > entities && c === '0' && v === 'INSERT');
    const x10 = pairs.findIndex(([c], i) => i > firstInsert && c === '10');
    pairs[x10][1] = '200';
    const back = parseDxf(pairs.flat().join('\n') + '\n', 'Hal.dxf');
    const xrefs = back.entities.filter((e): e is XrefEntity => e.type === 'xref');
    expect(xrefs.slice(0, 2).map((x) => x.entities.map((c) => c.type))).toEqual([['line', 'circle', 'line', 'circle'], ['line', 'circle', 'line', 'circle']]);
    expect(xrefs[0].entities[3]).toMatchObject({ layer: 'SLUP', radius: 10 });
    expect(xrefs[0].position.x).toBeCloseTo(200, 6);
    // A copy whose block another program removed (or exploded) stays what that program left.
    const gone = dxf.replace(/\n2\nslup-S1_2\n/g, '\n2\nOTHER\n');
    expect(() => parseDxf(gone, 'Hal.dxf')).not.toThrow();
  });

  it('writes the file name or relative path of the source, never a full path', () => {
    for (const full of ['C:\\Projekter\\Hal\\slup-S1.dxf', '/home/tegner/hal/slup-S1.dxf', '\\\\server\\share\\slup-S1.dxf']) {
      const dxf = saveAsDxf(host(full));
      expect(dxf).toContain('slup-S1.dxf');
      for (const part of ['Projekter', 'tegner', 'server', 'share']) expect(dxf).not.toContain(part);
      expect(parseDxf(dxf, 'Hal.dxf').entities.map((e) => (e as XrefEntity).fileName)).toEqual(Array(4).fill('slup-S1.dxf'));
    }
    const rel = host('./slup-S1.dxf');
    for (const e of rel.entities) Object.assign(e, { relativePath: './grund/slup-S1.dxf', pathMode: 'relative' });
    const back = parseDxf(saveAsDxf(rel), 'Hal.dxf').entities as XrefEntity[];
    expect(back.map((x) => x.relativePath)).toEqual(Array(4).fill('./grund/slup-S1.dxf'));
  });

  it('keeps a received external reference and Desk2D\'s XREF apart', () => {
    const doc = host();
    doc.blocks.grund = { name: 'grund', basePoint: { x: 0, y: 0 }, entities: [], xref: { path: 'grund.dwg' } };
    doc.entities.push({ ...makeBaseProps(doc), id: 'g', type: 'insert', blockName: 'grund', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    const dxf = saveAsDxf(doc);
    const blocks = records(dxf, 'BLOCKS').filter((r) => r.type === 'BLOCK');
    expect(code(blocks.find((r) => code(r, 2) === 'grund')!, 70)).toBe('4');
    expect(code(blocks.find((r) => code(r, 2) === 'slup-S1')!, 70)).toBe('0');
    const back = parseDxf(dxf, 'Hal.dxf');
    expect(back.blocks.grund?.xref?.path).toBe('grund.dwg');
    expect(back.entities.map((e) => e.type)).toEqual(['xref', 'xref', 'xref', 'xref', 'insert']);
  });
});

describe('The DXF question names what is lost before saving', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  it('names the XREFs, constraints and variables with the DWG question\'s words and choices', () => {
    const notes = inspectDxfExport(k1(), 'en').notes;
    expect(notes).toContain('XREFs saved as blocks (4)');
    expect(notes.join(' ')).not.toMatch(/bound inline|omitted/);
    const en = dxfLossQuestion(dxfLosses(k1()), 'en')!;
    expect(en.title).toBe('Save as DXF?');
    expect(en.message).toBe('4 XREFs are saved as blocks. Desk2D opens them again as XREFs; other CAD programs show blocks without the link to the source file. '
      + 'Not kept in the DXF file: 10 constraints and 2 variables.');
    expect(en.saveDxf).toBe('Save as DXF');
    expect(en.alsoF2d).toBe('Also save a .f2d (recommended)');
    expect(en.cancel).toBe('Cancel');
    const da = dxfLossQuestion(dxfLosses(k1()), 'da')!;
    expect(da.message).toBe("4 XREF'er gemmes som blokke. Desk2D åbner dem igen som XREF'er; andre CAD-programmer viser blokke uden forbindelse til kildefilen. "
      + 'Gemmes ikke i DXF-filen: 10 bindinger og 2 variabler.');
    expect(da.alsoF2d).toBe('Gem også en .f2d (anbefalet)');
    // The log line after saving says the same.
    expect(saveDetail('XREFs saved as blocks (4)', 'da')).toContain("4 XREF'er gemmes som blokke.");
    expect(dxfExportNotes(['XREFs saved as blocks (4)'], 'da')).toBe("4 XREF'er som blokke");
  });

  it('a drawing without loss is not asked, and arrays keep today\'s question', () => {
    const plain = createBlankDocument('Plan', 'mm');
    plain.entities.push({ ...makeBaseProps(plain), id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity);
    expect(dxfLossQuestion(dxfLosses(plain), 'en')).toBeNull();
    const array = createBlankDocument('Array', 'mm');
    array.entities.push({ ...makeBaseProps(array), id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, arrayMeta: { id: 'arr' } } as unknown as CadEntity);
    expect(dxfLossQuestion(dxfLosses(array), 'en')).toBeNull();
    expect(inspectDxfExport(array, 'en').arrayNotice).toBeTruthy();
  });

  it('is in every UI language', () => {
    const keys = ['dxfAsk.title', 'dxfAsk.saveDxf', 'dxfAsk.notKept', 'dxfAsk.files'];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of keys) {
        const text = tUi(key, lang);
        expect(text, lang + ' ' + key).not.toBe(key);
        if (lang !== 'en') expect(text, lang + ' ' + key).not.toBe(tUi(key, 'en'));
      }
      expect(dxfLossQuestion(dxfLosses(k1()), lang)!.message).toMatch(/4/);
      expect(dxfLossQuestion(dxfLosses(k1()), lang)!.message).toMatch(/10/);
    }
  });

  it('Batch export names each file in one sentence and can add the .f2d files to the ZIP', () => {
    const plain = createBlankDocument('Plan', 'mm');
    const tabs = [{ doc: k1() }, { doc: plain }, { doc: { ...k1(), name: 'Hal2' } }];
    const q = dxfLossQuestionFiles(tabs.map((t, i) => ({ fileName: ['Hal.dxf', 'Plan.dxf', 'Hal2.dxf'][i], losses: dxfLosses(t.doc) })), 'en')!;
    expect(q.message).toBe('Not everything is kept in the DXF files: Hal.dxf (4 XREFs as blocks, 10 constraints, and 2 variables); '
      + 'Hal2.dxf (4 XREFs as blocks, 10 constraints, and 2 variables).');
    expect(q.alsoF2d).toBe('Also add .f2d files (recommended)');
    expect(dxfLossQuestionFiles([{ fileName: 'Plan.dxf', losses: dxfLosses(plain) }], 'en')).toBeNull();
    const zip = buildBatchFormatZip(tabs, 'dxf', 'Alle', 'en', { alsoF2d: true });
    const names = new TextDecoder('latin1').decode(zip.bytes);
    for (const name of ['Hal.dxf', 'Hal.f2d', 'Plan.f2d', 'Hal2.f2d']) expect(names).toContain(name);
    // The DXF in the archive keeps the XREFs as blocks too.
    expect(names).toContain('slup-S1$0$SLUP');
  });

  it('the package (eTransmit) keeps the XREFs in its DXF and says before saving what the files lose', () => {
    const { zip } = createETransmitPackageWithListing(k1());
    expect(new TextDecoder('latin1').decode(zip)).toContain('slup-S1$0$SLUP');
    const note = packageLossNotice(k1(), 'etransmit', true, 'en');
    expect(note).toContain('4 XREFs are saved as blocks.');
    expect(note).toContain('Not kept in the DXF file: 10 constraints and 2 variables.');
    expect(note).toContain('The .f2d file in the ZIP keeps everything.');
    expect(packageLossNotice(createBlankDocument('Plan', 'mm'), 'etransmit', true, 'en')).toBe('');
  });
});

describe('An array and an XREF in the same drawing (dxf-xref-tab-02)', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  /** The four XREFs plus a 2×3 rectangular array of circles. */
  function both(): CadDocument {
    const doc = host();
    const c0 = { ...makeBaseProps(doc), id: 'c0', type: 'circle', center: { x: 0, y: -500 }, radius: 5 } as CadEntity;
    const meta: AssociativeArrayMeta = { arrayId: 'arr_rect', kind: 'rect', rows: 2, cols: 3, rowSpacing: 40, colSpacing: 50, sourceIds: ['c0'] };
    doc.entities.push(...[c0, ...createRectangularArray([c0], 2, 3, 40, 50)].map((e) => ({ ...e, arrayMeta: meta }) as CadEntity));
    return doc;
  }
  const check = (doc: CadDocument) => {
    const xs = doc.entities.filter((e): e is XrefEntity => e.type === 'xref');
    expect(xs.map((x) => [x.name, x.loaded, x.entities.length])).toEqual([
      ['slup-S1', true, 3], ['slup-S1', true, 3], ['slup-S1_1', true, 3], ['slup-S1_2', false, 3]]);
    const members = doc.entities.filter((e) => e.arrayMeta);
    expect(members).toHaveLength(6);
    expect(members.every((e) => e.type === 'circle' && e.arrayMeta?.kind === 'rect' && e.arrayMeta.rows === 2 && e.arrayMeta.cols === 3)).toBe(true);
    expect(doc.entities.filter((e) => e.type !== 'xref' && !e.arrayMeta)).toEqual([]);
  };

  it('saved as DXF and as DWG, both open again with the array and the XREFs intact', async () => {
    check(parseDxf(saveAsDxf(both()), 'Hal.dxf'));
    check((await parseDwg(serializeDrawingDwg(both()).bytes, 'Hal.dwg')).doc);
  });

  it('asks one question: the XREFs are named, the kept array is not', () => {
    const doc = both();
    expect(inspectDxfExport(doc, 'en').arrayNotice).toBeUndefined();
    expect(dxfLossQuestion(dxfLosses(doc), 'en')!.message).toBe(
      '4 XREFs are saved as blocks. Desk2D opens them again as XREFs; other CAD programs show blocks without the link to the source file.');
    const dwg = dwgLossQuestion(serializeDrawingDwg(doc).notices, 'en')!;
    expect(dwg.message).toContain('4 XREFs are saved as blocks.');
    expect(dwg.message).not.toMatch(/array/i);
  });

  it('an array the DXF cannot keep and the XREFs are named in the same question', () => {
    const doc = host();
    doc.entities.push({ ...makeBaseProps(doc), id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, arrayMeta: { id: 'arr' } } as unknown as CadEntity);
    const arrayNotice = inspectDxfExport(doc, 'en').arrayNotice!;
    expect(arrayNotice).toBeTruthy();
    const text = withDxfLossText(arrayNotice, dxfLossQuestion(dxfLosses(doc), 'en'));
    expect(text.startsWith(arrayNotice + ' ')).toBe(true);
    expect(text).toContain('4 XREFs are saved as blocks.');
    expect(withDxfLossText(arrayNotice, null)).toBe(arrayNotice);
  });
});

describe('Laser export and nesting of a drawing with an XREF cut the same contours as before', () => {
  /** A plate (100×50 rectangle) with a hole, attached as an XREF next to a drawn plate. */
  function plates(): CadDocument {
    const doc = createBlankDocument('Plader', 'mm');
    const base = makeBaseProps(doc);
    const rect = (id: string, x: number): CadEntity => ({ ...base, id, type: 'polyline', closed: true,
      vertices: [{ x, y: 0 }, { x: x + 100, y: 0 }, { x: x + 100, y: 50 }, { x, y: 50 }] } as CadEntity);
    const hole = (id: string, x: number): CadEntity => ({ ...base, id, type: 'circle', center: { x: x + 50, y: 25 }, radius: 10 } as CadEntity);
    doc.entities = [rect('p', 0), hole('h', 0), {
      ...base, id: 'x', type: 'xref', name: 'plade', fileName: 'plade.dxf', position: { x: 200, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
      opacity: 0.75, loaded: true, entities: [rect('xp', 0), hole('xh', 0)],
    } as XrefEntity];
    return doc;
  }

  it('the machine files hold loose cut lines, never a block', () => {
    const doc = plates();
    // The DXF written for machines (nesting, CAM, engraving, AI to laser) binds the XREF as before.
    const machine = records(writeDxf(doc), 'ENTITIES').map((r) => r.type);
    expect(machine).not.toContain('INSERT');
    expect(machine.filter((t) => t === 'LWPOLYLINE')).toHaveLength(2);
    expect(machine.filter((t) => t === 'CIRCLE')).toHaveLength(2);
    const laser = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    const { text } = writeLaserDxf(laser, { format: 'R2000', layerName: 'CUT', colorAci: 7 });
    expect(records(text, 'ENTITIES').map((r) => r.type)).not.toContain('INSERT');
    // Today's laser result for this drawing: the drawn plate is cut, the XREF is reported (bind it to cut it).
    expect(laser.kept.map((e) => e.type).sort()).toEqual(['circle', 'polyline']);
    expect(laser.counts.unsupported).toBe(1);
    const parts = extractNestableParts(doc);
    expect(parts.parts).toHaveLength(1);
  });
});
