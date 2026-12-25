import { describe, expect, it } from 'vitest';
import type { CadDocument, InsertEntity } from '@core/index';
import { resolveBlockAttributeTexts } from '@core/index';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { inspectDxfExport, writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';

/**
 * An INSERT can carry an attribute whose field is not (or no longer) in its block: AutoCAD keeps the ATTRIB on
 * existing copies when the block is redefined without ATTSYNC, and writes a multi-line attribute in older formats
 * under a new tag (`MULTI_LINE_ATT_001`). Its text must survive open → save → open in DXF and DWG, without a new
 * field being invented in the block.
 */

const enc = new TextEncoder();
type Pair = [number, string | number];
const dxf = (...sections: Pair[][]) =>
  [...sections.flat(), [0, 'EOF'] as Pair].map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const header: Pair[] = [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1027'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, 2],
  [0, 'LAYER'], [2, '0'], [70, 0], [62, 7], [6, 'CONTINUOUS'],
  [0, 'LAYER'], [2, 'NOTES'], [70, 0], [62, 3], [6, 'CONTINUOUS'], [0, 'ENDTAB'],
  [0, 'TABLE'], [2, 'STYLE'], [70, 2],
  [0, 'STYLE'], [2, 'Standard'], [70, 0], [40, 0], [41, 1], [50, 0], [71, 0], [42, 2.5], [3, 'arial.ttf'],
  [0, 'STYLE'], [2, 'Notes'], [70, 0], [40, 0], [41, 1], [50, 0], [71, 0], [42, 2.5], [3, 'arial.ttf'], [0, 'ENDTAB'], [0, 'ENDSEC']];
const block = (name: string, withField: boolean, ...body: Pair[][]): Pair[] => [
  [0, 'BLOCK'], [8, '0'], [2, name], [70, withField ? 2 : 0], [10, 0], [20, 0], [30, 0], [3, name],
  [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 10], [21, 0], [31, 0],
  ...(withField ? [[0, 'ATTDEF'], [8, '0'], [10, 0], [20, 2], [30, 0], [40, 2.5], [1, '?'], [3, 'Nr'], [2, 'NR'], [70, 0]] as Pair[] : []),
  ...body.flat(),
  [0, 'ENDBLK'], [8, '0'],
];
const attrib = (tag: string, text: string, x: number, y: number, extra: Pair[] = []): Pair[] => [
  [0, 'ATTRIB'], [8, 'NOTES'], [10, x], [20, y], [30, 0], [40, 1.75], [1, text], [50, 30], [7, 'Notes'], ...extra, [2, tag], [70, 0],
];
const insert = (name: string, x: number, y: number, attribs: Pair[][], ins: Pair[] = []): Pair[] => [
  [0, 'INSERT'], [8, '0'], [66, 1], [2, name], [10, x], [20, y], [30, 0], ...ins,
  ...attribs.flat(), [0, 'SEQEND'], [8, '0'],
];

function drawing(): string {
  return dxf(
    header,
    [[0, 'SECTION'], [2, 'BLOCKS'],
      ...block('B', true),
      ...block('PLAIN', false),
      // A block holding a copy of B with an extra attribute (block in block).
      ...block('OUTER', false, insert('B', 5, 5, [attrib('NR', 'inner', 5, 7), attrib('INNER_NOTE', 'Indre note', 5, 3)])),
      [0, 'ENDSEC']],
    [[0, 'SECTION'], [2, 'ENTITIES'],
      // Several extra fields, one hidden.
      ...insert('B', 100, 50, [
        attrib('NR', 'A-17', 100, 52),
        attrib('NOTE', 'Kontrolleret 24-12', 100, 46),
        attrib('NOTE2', 'Æble ØØ ±0,1', 100, 43),
        attrib('SECRET', 'skjult', 100, 40).slice(0, -1).concat([[70, 1]] as Pair[]),
      ]),
      // Mirrored and scaled copy.
      ...insert('B', 200, 50, [attrib('NR', 'B-2', 196, 54), attrib('NOTE', 'Spejlet', 190, 44)], [[41, -2], [42, 2], [43, 2]]),
      // A block without any field definition.
      ...insert('PLAIN', 300, 50, [attrib('LOOSE', 'Uden ATTDEF', 300, 46)]),
      [0, 'INSERT'], [8, '0'], [2, 'OUTER'], [10, 400], [20, 50], [30, 0],
      [0, 'ENDSEC']],
  );
}

type Att = { value: string; layer?: string; styleName?: string; invisible?: boolean; height?: number; rotation?: number; x?: number; y?: number };
function attributes(doc: CadDocument) {
  const out: Record<string, Record<string, Att>> = {};
  const list = (owner: string, ents: readonly unknown[]) => {
    const seen: Record<string, number> = {};
    (ents as InsertEntity[]).filter(e => e.type === 'insert' && e.attributes).forEach(e => {
      const i = (seen[e.blockName] = (seen[e.blockName] ?? -1) + 1);
      const rec: Record<string, Att> = {};
      for (const [tag, value] of Object.entries(e.attributes!)) {
        const ov = e.attributeOverrides?.[tag];
        rec[tag] = {
          value,
          layer: ov?.layer,
          styleName: ov?.styleName,
          invisible: ov?.invisible,
          height: ov?.height !== undefined ? Number(ov.height.toFixed(6)) : undefined,
          rotation: ov?.rotation !== undefined ? Number(ov.rotation.toFixed(6)) : undefined,
          x: ov?.position ? Number(ov.position.x.toFixed(6)) : undefined,
          y: ov?.position ? Number(ov.position.y.toFixed(6)) : undefined,
        };
      }
      out[`${owner}:${e.blockName}#${i}`] = rec;
    });
  };
  list('model', doc.entities);
  for (const [name, b] of Object.entries(doc.blocks)) list(name, b.entities);
  return out;
}
const openDxf = (text: string) => parseDxfBytesWithStats(enc.encode(text), 'extra.dxf').doc;
const viaDxf = (doc: CadDocument) => openDxf(writeDxf(doc));
const viaDwg = async (doc: CadDocument) => {
  const { bytes, notices } = serializeDrawingDwg(doc);
  return { doc: (await parseDwg(bytes, 'extra.dwg')).doc, notices };
};

describe('attributes without a field in the block survive a save', () => {
  const opened = openDxf(drawing());
  const before = attributes(opened);

  it('the test drawing holds the extra attributes and no invented field', () => {
    expect(Object.keys(before['model:B#0'])).toEqual(['NR', 'NOTE', 'NOTE2', 'SECRET']);
    expect(before['model:B#0'].NOTE).toMatchObject({ value: 'Kontrolleret 24-12', layer: 'NOTES', styleName: 'Notes', height: 1.75 });
    expect(before['model:B#0'].SECRET.invisible).toBe(true);
    expect(before['model:PLAIN#0'].LOOSE.value).toBe('Uden ATTDEF');
    expect(before['OUTER:B#0'].INNER_NOTE.value).toBe('Indre note');
    expect(opened.blocks.B.attDefs?.map(a => a.tag)).toEqual(['NR']);
    expect(opened.blocks.PLAIN.attDefs ?? []).toEqual([]);
  });

  it('the writers place them where the file put them', () => {
    const ins = opened.entities.find(e => e.type === 'insert' && e.blockName === 'B') as InsertEntity;
    const texts = resolveBlockAttributeTexts(ins, opened.blocks.B, undefined, { includeExtraAttributes: true });
    expect(texts.map(t => t.text)).toEqual(['A-17', 'Kontrolleret 24-12', 'Æble ØØ ±0,1', 'skjult']);
    expect(texts[1]).toMatchObject({ position: { x: 100, y: 46 }, height: 1.75, layer: 'NOTES', styleName: 'Notes' });
    expect(texts[3].visible).toBe(false);
  });

  it('DXF: open, save, open and save again keeps every attribute with its text, place, size, angle, layer, style and visibility', () => {
    const once = viaDxf(opened);
    expect(attributes(once)).toEqual(before);
    expect(attributes(viaDxf(once))).toEqual(before);
    // The block definitions are written unchanged.
    expect(once.blocks.B.attDefs?.map(a => a.tag)).toEqual(['NR']);
    expect(once.blocks.PLAIN.attDefs ?? []).toEqual([]);
  });

  it('DWG: open, save, open and save again keeps every attribute, and nothing is reported lost', async () => {
    const once = await viaDwg(opened);
    expect(attributes(once.doc)).toEqual(before);
    const twice = await viaDwg(once.doc);
    expect(attributes(twice.doc)).toEqual(before);
    expect([...once.notices, ...twice.notices].join(' ')).not.toMatch(/attribut/i);
    expect(twice.doc.blocks.B.attDefs?.map(a => a.tag)).toEqual(['NR']);
  });

  it('DXF → DWG → DXF keeps them', async () => {
    const back = viaDxf((await viaDwg(viaDxf(opened))).doc);
    expect(attributes(back)).toEqual(before);
  });

  it('a multi-line attribute AutoCAD wrote under a new tag (public sample file) keeps its text', async () => {
    const fsModName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModName)) as { readFileSync: (p: string) => Uint8Array };
    const bytes = new Uint8Array(fs.readFileSync('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf'));
    const doc = parseDxfBytesWithStats(bytes, 'r12-ac1009-sample.dxf').doc;
    const value = (d: CadDocument) =>
      (d.entities.find(e => e.type === 'insert' && e.attributes?.MULTI_LINE_ATT_001) as InsertEntity | undefined)?.attributes?.MULTI_LINE_ATT_001;
    expect(value(doc)).toBe('my multi line text for the attrrib');
    expect(value(viaDxf(doc))).toBe('my multi line text for the attrrib');
    expect(value(viaDxf(viaDxf(doc)))).toBe('my multi line text for the attrrib');
    expect(value((await viaDwg(doc)).doc)).toBe('my multi line text for the attrrib');
  }, 60000);
});

describe('a multi-line attribute value', () => {
  // DXF and DWG ATTRIBs hold one line. Before, DXF kept only the first line, and neither format said so.
  const withLines = (): CadDocument => {
    const doc = openDxf(drawing());
    const ins = doc.entities.find(e => e.type === 'insert' && e.blockName === 'B') as InsertEntity;
    ins.attributes = { ...ins.attributes, NR: 'Linje 1\nLinje 2', NOTE: 'Note 1\nNote 2\nNote 3' };
    return doc;
  };
  const values = (d: CadDocument) => {
    const ins = d.entities.find(e => e.type === 'insert' && e.blockName === 'B') as InsertEntity;
    return [ins.attributes?.NR, ins.attributes?.NOTE];
  };

  it('DXF keeps every line, on one line, and the save says so', () => {
    const doc = withLines();
    expect(inspectDxfExport(doc).notes.join(' ')).toMatch(/Multi-line attribute values saved on one line/);
    const once = viaDxf(doc);
    expect(values(once)).toEqual(['Linje 1 Linje 2', 'Note 1 Note 2 Note 3']);
    expect(values(viaDxf(once))).toEqual(values(once));
    expect(inspectDxfExport(openDxf(drawing())).notes.join(' ')).not.toMatch(/multi-line/);
  });

  it('DWG keeps every line, on one line, and says so before the save', async () => {
    const once = await viaDwg(withLines());
    expect(once.notices.join(' ')).toMatch(/Multi-line attribute values saved on one line/);
    expect(values(once.doc)).toEqual(['Linje 1 Linje 2', 'Note 1 Note 2 Note 3']);
    const twice = await viaDwg(once.doc);
    expect(values(twice.doc)).toEqual(values(once.doc));
    expect(twice.notices.join(' ')).not.toMatch(/Multi-line/);
  });
});
