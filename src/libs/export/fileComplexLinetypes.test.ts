import { describe, expect, it } from 'vitest';
import {
  clipboardLinetypesOf,
  collectLinetypeKeys,
  explodeEntity,
  purgeDocument,
  linetypeDefinitionKey,
  planPasteLinetypes,
  withPastedLinetypes,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
} from '@core/index';
import { openReplacementsLine, openReplacementsWarning } from '@core/openReplacements';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxfBytesWithStats, parseDxfWithStats, withRoundtripLinetypeFlags } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';
import { dwgLossQuestion } from './saveNotice';

// linjetyper-bevares-01 (3): a DXF linetype with text or shapes keeps its name and its definition as the file wrote
// it, with the STYLE it points to, and a DXF save writes it back word for word. On screen it is drawn as before
// (without the text or shapes), and opening says so. A DWG save writes it as before.

const GAS = [
  [49, '12.7'], [74, '0'],
  [49, '-5.08'], [74, '2'], [75, '0'], [340, '11'], [46, '2.54'], [50, '0.0'], [44, '-2.54'], [45, '-1.27'], [9, 'GAS'],
  [49, '-6.35'], [74, '0'],
] as const;
const ZIG = [
  [49, '0.0001'], [74, '0'],
  [49, '-5.08'], [74, '4'], [75, '131'], [340, '12'], [46, '5.08'], [50, '0.0'], [44, '-5.08'], [45, '0.0'],
  [49, '-10.16'], [74, '4'], [75, '131'], [340, '12'], [46, '5.08'], [50, '180.0'], [44, '0.0'], [45, '0.0'],
  [49, '-0.0001'], [74, '0'],
] as const;

type Pairs = ReadonlyArray<readonly [number, string]>;
interface Opts { gasStyle?: string; extraLine?: string }

/** A synthetic DXF (R2000): GAS_LINE (text in style STANDARD) and ZIGZAG (shapes of a shape file), a line in each. */
function dxfText(o: Opts = {}): string {
  const gas = GAS.map(([c, v]) => [c, c === 340 && o.gasStyle ? o.gasStyle : v] as const);
  const lt = (handle: string, name: string, desc: string, pairs: Pairs, count: number, total: string) => [
    '0', 'LTYPE', '5', handle, '100', 'AcDbSymbolTableRecord', '100', 'AcDbLinetypeTableRecord',
    '2', name, '70', '0', '3', desc, '72', '65', '73', String(count), '40', total, ...pairs.flatMap(([c, v]) => [String(c), v]),
  ];
  const out = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LTYPE', '5', '5', '70', '3',
    '0', 'LTYPE', '5', '14', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0',
    ...lt('20', 'GAS_LINE', 'Gas line ----GAS----GAS----', gas, 3, '24.13'),
    ...lt('21', 'ZIGZAG', 'Zig zag /\\/\\/\\/\\/', ZIG, 4, '15.2402'),
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'LAYER', '5', '2', '70', '2',
    '0', 'LAYER', '5', '10', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
    '0', 'LAYER', '5', '13', '2', 'GAS_L', '70', '0', '62', '5', '6', 'GAS_LINE', '0', 'ENDTAB',
    '0', 'TABLE', '2', 'STYLE', '5', '3', '70', '2',
    '0', 'STYLE', '5', '11', '100', 'AcDbSymbolTableRecord', '100', 'AcDbTextStyleTableRecord', '2', 'STANDARD',
    '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', '2.5', '3', 'txt', '4', '',
    '0', 'STYLE', '5', '12', '100', 'AcDbSymbolTableRecord', '100', 'AcDbTextStyleTableRecord', '2', '',
    '70', '1', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', '2.5', '3', 'ltypeshp.shx', '4', '',
    '0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '5', '30', '8', '0', '6', 'GAS_LINE', '10', '0', '20', '0', '30', '0', '11', '200', '21', '0', '31', '0',
    '0', 'LINE', '5', '31', '8', '0', '6', 'ZIGZAG', '10', '0', '20', '10', '30', '0', '11', '200', '21', '10', '31', '0',
    '0', 'LINE', '5', '32', '8', 'GAS_L', '10', '0', '20', '20', '30', '0', '11', '200', '21', '20', '31', '0'];
  if (o.extraLine) {
    out.push('0', 'LINE', '5', '33', '8', '0', '6', o.extraLine, '10', '0', '20', '30', '30', '0', '11', '200', '21', '30', '31', '0');
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string) => Uint8Array };
const read = (text: string) => parseDxfWithStats(text, 'received.dxf');
const lineAt = (doc: CadDocument, y: number) => doc.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - y) < 1e-9)!;

/** Group pairs of a DXF text. */
function pairsOf(text: string): Array<[number, string]> {
  const lines = text.split(/\r?\n/);
  const out: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([Number(lines[i].trim()), lines[i + 1].trim()]);
  return out;
}

/** Records of one kind (`LTYPE`, `STYLE`): their pairs after the `0` line. */
function records(text: string, kind: string): Array<Array<[number, string]>> {
  const all = pairsOf(text);
  const out: Array<Array<[number, string]>> = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i][0] !== 0 || all[i][1] !== kind) continue;
    const rec: Array<[number, string]> = [];
    for (let k = i + 1; k < all.length && all[k][0] !== 0; k++) rec.push(all[k]);
    out.push(rec);
  }
  return out;
}

/**
 * A linetype's element groups (from 72 on) with each 340 replaced by what the STYLE it points to says: its name, or
 * for a shape file its flags and file. Equal across files when the definition was written back word for word.
 */
function linetypeDefinition(text: string, name: string): Array<[number, string]> | undefined {
  const styles = new Map(records(text, 'STYLE').map((r) => {
    const get = (c: number) => r.find(([code]) => code === c)?.[1] ?? '';
    return [get(5), get(2) ? `style ${get(2).toUpperCase()}` : `shapes ${get(70)} ${get(3)}`] as const;
  }));
  const rec = records(text, 'LTYPE').find((r) => r.some(([c, v]) => c === 2 && v === name));
  if (!rec) return undefined;
  const from = rec.findIndex(([c]) => c === 72);
  return rec.slice(from).map(([c, v]) => [c, c === 340 ? styles.get(v) ?? `missing ${v}` : v]);
}

const lineLinetypes = (text: string) => records(text, 'LINE').map((r) => r.find(([c]) => c === 6)?.[1] ?? '');
const layerLinetype = (text: string, name: string) =>
  records(text, 'LAYER').find((r) => r.some(([c, v]) => c === 2 && v === name))?.find(([c]) => c === 6)?.[1];

describe('file linetypes with text or shapes (DXF)', () => {
  it('keeps name and definition with the styles it points to, draws it as before and says so', () => {
    const { doc, replaced } = read(dxfText());
    expect(lineAt(doc, 0)).toMatchObject({ linetype: 'CONTINUOUS', linetypeName: 'GAS_LINE' });
    expect(lineAt(doc, 10)).toMatchObject({ linetype: 'CONTINUOUS', linetypeName: 'ZIGZAG' });
    expect(doc.layers.find((l) => l.name === 'GAS_L')).toMatchObject({ linetype: 'CONTINUOUS', linetypeName: 'GAS_LINE' });
    const gas = doc.settings.linetypeDefinitions?.GAS_LINE?.complex;
    expect(gas?.pairs?.find(([c]) => c === 340)?.[1]).toBe('@0');
    expect(gas?.styles?.[0].name).toBe('STANDARD');
    const zig = doc.settings.linetypeDefinitions?.ZIGZAG?.complex;
    expect(zig?.styles).toHaveLength(1);
    expect(zig?.styles?.[0]).toMatchObject({ name: '' });
    expect(zig?.styles?.[0].pairs).toEqual(expect.arrayContaining([[70, '1'], [3, 'ltypeshp.shx']]));
    // Not replaced any more; opening names them apart, honestly: shown without text or shapes.
    expect(Object.keys(replaced.linetypes)).toEqual([]);
    expect(replaced.drawnPlain).toEqual(['GAS_LINE', 'ZIGZAG']);
    expect(openReplacementsLine('received.dxf', replaced)).toBe(
      'Linetypes GAS_LINE, ZIGZAG in "received.dxf" are shown without their text or shapes; saved as DXF they stay as in the file.',
    );
  });

  it('writes the definitions back word for word, three times over', () => {
    const original = dxfText();
    const want = { GAS_LINE: linetypeDefinition(original, 'GAS_LINE'), ZIGZAG: linetypeDefinition(original, 'ZIGZAG') };
    expect(want.GAS_LINE?.find(([c]) => c === 340)?.[1]).toBe('style STANDARD');
    expect(want.ZIGZAG?.find(([c]) => c === 340)?.[1]).toBe('shapes 1 ltypeshp.shx');
    let text = original;
    for (let round = 1; round <= 3; round++) {
      const { doc, replaced } = read(text);
      expect(replaced.drawnPlain, `round ${round}`).toEqual(['GAS_LINE', 'ZIGZAG']);
      text = writeDxf(doc);
      expect(linetypeDefinition(text, 'GAS_LINE'), `GAS_LINE round ${round}`).toEqual(want.GAS_LINE);
      expect(linetypeDefinition(text, 'ZIGZAG'), `ZIGZAG round ${round}`).toEqual(want.ZIGZAG);
      expect(lineLinetypes(text)).toEqual(expect.arrayContaining(['GAS_LINE', 'ZIGZAG']));
      expect(layerLinetype(text, 'GAS_L')).toBe('GAS_LINE');
      // One shape-file STYLE, every pointer to a STYLE that is written, and the table count right.
      const styles = records(text, 'STYLE');
      expect(styles.filter((r) => r.some(([c, v]) => c === 3 && v === 'ltypeshp.shx'))).toHaveLength(1);
      const declared = (() => {
        const all = pairsOf(text);
        const at = all.findIndex(([c, v], i) => c === 2 && v === 'STYLE' && all[i - 1]?.[1] === 'TABLE');
        return Number(all.slice(at).find(([c]) => c === 70)?.[1]);
      })();
      expect(declared).toBe(styles.length);
    }
  });

  it('the user\'s own choice wins, and a DXF without them is as before', () => {
    const { doc } = read(dxfText());
    const gas = lineAt(doc, 0);
    const { linetypeName: _n, ...chosen } = { ...gas, linetype: 'DASHED' } as CadEntity;
    const text = writeDxf({ ...doc, entities: doc.entities.map((e) => (e.id === gas.id ? chosen as CadEntity : e)) });
    expect(lineLinetypes(text)).toContain('DASHED');
    expect(lineLinetypes(text).filter((n) => n === 'GAS_LINE')).toHaveLength(0);
    // Still in the table (the layer uses it), and ZIGZAG still on its line.
    expect(layerLinetype(text, 'GAS_L')).toBe('GAS_LINE');
    expect(lineLinetypes(text)).toContain('ZIGZAG');
  });

  it('a style the file does not have: not kept, replaced as before', () => {
    const { doc, replaced } = read(dxfText({ gasStyle: '99' }));
    expect(doc.settings.linetypeDefinitions?.GAS_LINE?.complex?.pairs).toBeUndefined();
    expect(lineAt(doc, 0).linetypeName).toBeUndefined();
    expect(Object.keys(replaced.linetypes)).toEqual(['GAS_LINE']);
    expect(replaced.drawnPlain).toEqual(['ZIGZAG']);
    const line = openReplacementsLine('received.dxf', replaced)!;
    expect(line).toMatch(/^Replaced when reading "received\.dxf": linetypes? GAS_LINE → CONTINUOUS \(1 layer, 1 object\)\. Save writes them this way\. Linetype ZIGZAG is shown without its text or shapes; saved as DXF it stays as in the file\.$/);
    expect(openReplacementsWarning(replaced)).toMatch(/^Replaced when reading: .*GAS_LINE.*\. Linetype ZIGZAG is shown/);
    expect(linetypeDefinition(writeDxf(doc), 'GAS_LINE')).toBeUndefined();
    expect(linetypeDefinition(writeDxf(doc), 'ZIGZAG')).toEqual(linetypeDefinition(dxfText(), 'ZIGZAG'));
  });

  it('DWG writes them as before (as a full line), and reads back without error', async () => {
    const { doc } = read(dxfText());
    const back = (await parseDwg(writeDwgR2000(doc), 'saved.dwg')).doc;
    expect(back.entities.filter((e) => e.type === 'line')).toHaveLength(3);
    expect(lineAt(back, 0).linetype).toBe('CONTINUOUS');
    expect(lineAt(back, 0).linetypeName).toBeUndefined();
    expect(back.settings.linetypeDefinitions?.GAS_LINE).toBeUndefined();
  });

  it('.f2d keeps them, and a reopened drawing writes them word for word', () => {
    const doc = deserializeProject(serializeProject(read(dxfText()).doc));
    expect(lineAt(doc, 0).linetypeName).toBe('GAS_LINE');
    expect(linetypeDefinition(writeDxf(doc), 'ZIGZAG')).toEqual(linetypeDefinition(dxfText(), 'ZIGZAG'));
  });

  it('copying between drawings carries them; another GAS_LINE in the target is never mixed in silently', () => {
    const source = read(dxfText()).doc;
    const names = collectLinetypeKeys([lineAt(source, 0), lineAt(source, 10)], source.layers, {});
    // Into an empty DXF drawing: both definitions come along, and the target writes them word for word.
    const blank = read(dxfText().replace(/0\nLINE\n5\n3[0-2][\s\S]*?(?=0\nLINE|0\nENDSEC)/g, '')).doc;
    const empty = { ...blank.settings, linetypeDefinitions: {}, linetypePatterns: {} };
    const into = planPasteLinetypes(clipboardLinetypesOf(source.settings), empty, 1, names);
    expect(into.note).toBeUndefined();
    expect(into.definitions?.ZIGZAG?.complex?.pairs).toBeTruthy();
    const merged = withPastedLinetypes(empty, into);
    const target = { ...blank, settings: merged, entities: [lineAt(source, 10)] };
    expect(linetypeDefinition(writeDxf(target), 'ZIGZAG')).toEqual(linetypeDefinition(dxfText(), 'ZIGZAG'));
    // A target with its own, different GAS_LINE: the copy says so, and the target keeps its own.
    const other = read(dxfText().replace("9\nGAS\n", "9\nGAZ\n")).doc;
    const plan = planPasteLinetypes(clipboardLinetypesOf(source.settings), other.settings, 1, names);
    expect(plan.note).toBe('conflict');
    expect(plan.definitions?.GAS_LINE).toBeUndefined();
    // Copied into a drawing in other units, the lengths follow.
    const scaled = planPasteLinetypes(clipboardLinetypesOf(source.settings), empty, 2, names);
    expect(scaled.definitions?.GAS_LINE?.complex?.pairs?.find(([c]) => c === 46)?.[1]).toBe('5.08');
  });

  it('the public R2018 sample keeps GAS_LINE, TRACKS, ZIGZAG and BATTING word for word, three times over', () => {
    const bytes = new Uint8Array(readFileSync('test-lab/corpus/public/dxf-binary/r2018-ac1032-binary.dxf'));
    const first = parseDxfBytesWithStats(bytes, 'r2018.dxf').doc;
    const NAMES = ['GAS_LINE', 'TRACKS', 'ZIGZAG', 'BATTING'];
    for (const n of NAMES) expect(first.settings.linetypeDefinitions?.[n]?.complex?.pairs?.length, n).toBeGreaterThan(0);
    let text = writeDxf(first);
    const want = Object.fromEntries(NAMES.map((n) => [n, linetypeDefinition(text, n)]));
    for (const n of NAMES) expect(want[n]?.some(([c, v]) => c === 340 && v.startsWith('missing')), n).toBe(false);
    for (let round = 2; round <= 3; round++) {
      const doc = read(text).doc;
      for (const n of NAMES) {
        expect(linetypeDefinitionKey(doc.settings.linetypeDefinitions?.[n]), `${n} round ${round}`).toBe(linetypeDefinitionKey(first.settings.linetypeDefinitions?.[n]));
      }
      text = writeDxf(doc);
      for (const n of NAMES) expect(linetypeDefinition(text, n), `${n} round ${round}`).toEqual(want[n]);
    }
  });

  it('a block, EXPLODE and PURGE carry them', () => {
    const { doc } = read(dxfText());
    const zig = lineAt(doc, 10);
    const block = { name: 'BZ', basePoint: { x: 0, y: 0 }, entities: [{ ...zig, id: 'child' }] };
    const ins = { ...zig, id: 'ins', type: 'insert', blockName: 'BZ', position: { x: 0, y: 100 }, scale: { x: 1, y: 1 }, rotation: 0, linetype: 'BYLAYER' } as unknown as InsertEntity;
    delete (ins as Partial<CadEntity>).linetypeName;
    const withBlock: CadDocument = { ...doc, blocks: { ...doc.blocks, BZ: block as CadDocument['blocks'][string] }, entities: [...doc.entities.filter((e) => e.id !== zig.id), ins] };
    const exploded = explodeEntity(ins, withBlock)!;
    expect(exploded[0]).toMatchObject({ linetype: 'CONTINUOUS', linetypeName: 'ZIGZAG' });
    const after = purgeDocument({ ...withBlock, entities: [...withBlock.entities.filter((e) => e.id !== 'ins'), ...exploded] }).doc;
    expect(after.blocks.BZ).toBeUndefined();
    const text = writeDxf(after);
    expect(lineLinetypes(text)).toContain('ZIGZAG');
    expect(linetypeDefinition(text, 'ZIGZAG')).toEqual(linetypeDefinition(dxfText(), 'ZIGZAG'));
  });

  it('a DWG save says which of them it writes without their text or shapes (point 4)', () => {
    const { doc } = read(dxfText());
    const { notices } = serializeDrawingDwg(doc);
    expect(notices).toContain('Linetypes saved without their text or shapes (2: GAS_LINE, ZIGZAG)');
    expect(dwgLossQuestion(notices, 'en')?.message).toContain(
      '2 linetypes with text or shapes (GAS_LINE, ZIGZAG) are saved as lines without them. DXF and .f2d keep them.',
    );
    expect(dwgLossQuestion(notices, 'da')?.message).toContain('2 stregtyper med tekst eller figurer (GAS_LINE, ZIGZAG) gemmes som streger uden dem.');
    // Only what is used: ZIGZAG on its own line once the GAS_LINE line and layer use another linetype.
    const plain = {
      ...doc,
      layers: doc.layers.map((l) => (l.linetypeName === 'GAS_LINE' ? { ...l, linetypeName: undefined } : l)),
      entities: doc.entities.filter((e) => e.linetypeName !== 'GAS_LINE'),
    };
    expect(serializeDrawingDwg(plain).notices).toContain('Linetypes saved without their text or shapes (1: ZIGZAG)');
    expect(dwgLossQuestion(serializeDrawingDwg(plain).notices, 'en')?.message).toContain('1 linetype with text or shapes (ZIGZAG) is saved as a line without them.');
    // A drawing whose linetypes are all simple asks nothing about linetypes.
    const simple = { ...plain, entities: plain.entities.filter((e) => e.linetypeName !== 'ZIGZAG') };
    expect(serializeDrawingDwg(simple).notices.some((n) => n.startsWith('Linetypes saved'))).toBe(false);
  });

  it('an R2000 DXF keeps upright text in a round-trip record: a save keeps it upright', () => {
    // As AutoCAD LT writes them (seen in its own R2000 DXF files): count + 1, then each element's full 74 flags.
    const pairs = (flags: number[]) => flags.flatMap((f, i): Array<[number, string]> => [[49, String(i)], [74, String(f)]]);
    expect(withRoundtripLinetypeFlags(pairs([0, 2, 0]), '04000000000000000A00000000000000')).toEqual(pairs([0, 10, 0]));
    expect(withRoundtripLinetypeFlags(pairs([0, 2, 2, 0]), '05000000000000000A0000000200000000000000')).toEqual(pairs([0, 10, 2, 0]));
    expect(withRoundtripLinetypeFlags(pairs([0, 4, 0]), '04000000000000000C00000000000000')).toEqual(pairs([0, 12, 0]));
    // Anything that does not fit the elements leaves them as the file has them.
    expect(withRoundtripLinetypeFlags(pairs([0, 2, 0, 0]), '04000000000000000A00000000000000')).toEqual(pairs([0, 2, 0, 0]));
    expect(withRoundtripLinetypeFlags(pairs([0, 4, 0]), '04000000000000000A00000000000000')).toEqual(pairs([0, 4, 0]));
    expect(withRoundtripLinetypeFlags(pairs([0, 2, 0]), 'zz')).toEqual(pairs([0, 2, 0]));
    // In a file: the LTYPE's extension dictionary points to the record; the save writes 74 = 10, which every version reads.
    const r2000 = dxfText()
      .replace("0\nLTYPE\n5\n20\n", "0\nLTYPE\n5\n20\n102\n{ACAD_XDICTIONARY\n360\n40\n102\n}\n")
      .replace("0\nENDSEC\n0\nEOF", "0\nENDSEC\n0\nSECTION\n2\nOBJECTS\n0\nDICTIONARY\n5\n40\n330\n20\n100\nAcDbDictionary\n280\n1\n281\n1\n3\nACAD_XREC_ROUNDTRIP\n360\n41\n"
        + "0\nXRECORD\n5\n41\n102\n{ACAD_REACTORS\n330\n40\n102\n}\n330\n40\n100\nAcDbXrecord\n280\n1\n102\nACAD_ROUNDTRIP_2011_LINETYPE\n310\n04000000000000000A00000000000000\n0\nENDSEC\n0\nEOF");
    expect(r2000).toContain('ACAD_ROUNDTRIP_2011_LINETYPE');
    expect(linetypeDefinition(r2000, 'GAS_LINE')?.filter(([c]) => c === 74).map(([, v]) => v)).toEqual(['0', '2', '0']);
    const saved = writeDxf(read(r2000).doc);
    expect(linetypeDefinition(saved, 'GAS_LINE')?.filter(([c]) => c === 74).map(([, v]) => v)).toEqual(['0', '10', '0']);
  });
});
