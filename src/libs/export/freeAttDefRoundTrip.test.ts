import { describe, expect, it } from 'vitest';
import type { CadDocument, InsertEntity, TextEntity } from '@core/index';
import { newCopyValues, planAttributeSync, splitBlockSource, syncAllBlockAttributes } from '@core/index';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';

/**
 * insert-feltvaerdier-01: fields made before their block exists (ATTDEF on the drawing). AutoCAD LT 2027 keeps them as
 * ATTDEF records in model space, shows the field name and asks for every non-constant one (also a hidden one) when a
 * block made of them is inserted. The test drawing has the same records as the one AutoCAD LT wrote: a plain field
 * with a space in its default, a hidden one and a constant one without a question.
 */

const enc = new TextEncoder();
type Pair = [number, string | number];
const dxf = (...sections: Pair[][]) =>
  [...sections.flat(), [0, 'EOF'] as Pair].map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const header: Pair[] = [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1032'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']];
const attdef = (tag: string, prompt: string, value: string, x: number, y: number, flags: number): Pair[] => [
  [0, 'ATTDEF'], [5, `A${x}${y}`], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbText'], [10, x], [20, y], [30, 0], [40, 2.5],
  [1, value], [100, 'AcDbAttributeDefinition'], [280, 0], [3, prompt], [2, tag], [70, flags], [280, 1],
];
const freeFieldsDxf = () => dxf(header, [[0, 'SECTION'], [2, 'ENTITIES'],
  ...attdef('NR', 'Room number', 'Rum 101', 10, 20, 0),
  ...attdef('PART', 'Part number', 'P-7', 10, 10, 1),
  ...attdef('MAKER', '', 'ACME', 10, 0, 2),
  [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 40], [21, 0], [31, 0],
  [0, 'ENDSEC']]);

const open = (text: string) => parseDxfBytesWithStats(enc.encode(text), 'free.dxf').doc;
const fields = (doc: CadDocument) =>
  doc.entities
    .filter((e): e is TextEntity => e.type === 'text' && Boolean(e.attDef))
    .map((t) => ({
      text: t.text,
      tag: t.attDef!.tag,
      prompt: t.attDef!.prompt,
      value: t.attDef!.defaultValue,
      invisible: Boolean(t.attDef!.invisible),
      constant: Boolean(t.attDef!.constant),
      x: Number(t.position.x.toFixed(6)),
      y: Number(t.position.y.toFixed(6)),
      height: Number(t.height.toFixed(6)),
    }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
const expected = [
  { text: 'MAKER', tag: 'MAKER', prompt: 'MAKER', value: 'ACME', invisible: false, constant: true, x: 10, y: 0, height: 2.5 },
  { text: 'NR', tag: 'NR', prompt: 'Room number', value: 'Rum 101', invisible: false, constant: false, x: 10, y: 20, height: 2.5 },
  { text: 'PART', tag: 'PART', prompt: 'Part number', value: 'P-7', invisible: true, constant: false, x: 10, y: 10, height: 2.5 },
];
const viaDwg = async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'free.dwg')).doc;

describe('free ATTDEF (a field before its block exists)', () => {
  it('opening a DXF shows each free field as its name and keeps its question, default and flags', () => {
    const doc = open(freeFieldsDxf());
    expect(fields(doc)).toEqual(expected);
    expect(doc.entities.filter((e) => e.type === 'line')).toHaveLength(1);
  });

  it('DXF: saved as ATTDEF in ENTITIES (not as TEXT), open → save → open keeps them', () => {
    const doc = open(freeFieldsDxf());
    const text = writeDxf(doc);
    const entities = text.slice(text.indexOf('\nENTITIES\n'), text.indexOf('\nENDSEC\n', text.indexOf('\nENTITIES\n')));
    expect(entities.match(/\n0\nATTDEF\n/g)).toHaveLength(3);
    expect(entities).not.toMatch(/\n0\nTEXT\n/);
    expect(fields(open(text))).toEqual(expected);
    expect(fields(open(writeDxf(open(text))))).toEqual(expected);
  });

  it('DWG: saved as ATTDEF, open → save → open keeps them', async () => {
    const once = await viaDwg(open(freeFieldsDxf()));
    expect(fields(once)).toEqual(expected);
    expect(fields(await viaDwg(once))).toEqual(expected);
    // DWG → DXF too.
    expect(fields(open(writeDxf(once)))).toEqual(expected);
  }, 60000);

  it('.f2d keeps them', () => {
    const back = deserializeProject(serializeProject(open(freeFieldsDxf())));
    expect(fields(back)).toEqual(expected);
  });

  it('BLOCK with them makes them fields of the block; a new copy asks for every field but the constant one', () => {
    const doc = open(freeFieldsDxf());
    const { geometry, attDefs } = splitBlockSource(doc.entities, { x: 0, y: 0 });
    expect(geometry.map((e) => e.type)).toEqual(['line']);
    expect(attDefs.map((a) => [a.tag, a.prompt, a.defaultValue, Boolean(a.invisible), Boolean(a.constant)])).toEqual([
      ['NR', 'Room number', 'Rum 101', false, false],
      ['PART', 'Part number', 'P-7', true, false],
      ['MAKER', 'MAKER', 'ACME', false, true],
    ]);
    const blk = { name: 'SKILT', basePoint: { x: 0, y: 0 }, entities: geometry, attDefs };
    // Constant fields are not stored as per-copy attributes (their value comes from the block definition).
    expect(newCopyValues(blk, { NR: 'Rum 102', PART: 'P-8', MAKER: 'Other' })).toEqual({ NR: 'Rum 102', PART: 'P-8' });
    // The block and a copy with typed values survive DXF and DWG like a block made by AutoCAD.
    const withBlock: CadDocument = {
      ...doc,
      blocks: { ...doc.blocks, SKILT: blk },
      entities: [{ ...doc.entities[0], id: 'ins', type: 'insert', blockName: 'SKILT', position: { x: 100, y: 100 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: newCopyValues(blk, { NR: 'Rum 102' }) } as InsertEntity],
    };
    const written = writeDxf(withBlock);
    // Like AutoCAD LT (BLOCK 70 = 2): the block says it has fields to ask, or -INSERT there skips the questions.
    const lines = written.split(/\r?\n/).map((l) => l.trim());
    const at = lines.findIndex((l, i) => l === 'AcDbBlockBegin' && lines[i + 1] === '2' && lines[i + 2] === 'SKILT');
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 3]).toBe('70');
    expect(Number(lines[at + 4]) & 2).toBe(2);
    const back = open(written);
    expect(back.blocks.SKILT.attDefs?.map((a) => a.tag)).toEqual(['NR', 'PART', 'MAKER']);
    expect((back.entities.find((e) => e.type === 'insert') as InsertEntity).attributes).toMatchObject({ NR: 'Rum 102', PART: 'P-7' });
  });
});

/** insert-feltvaerdier-02: the fields next to what udvikling changed meanwhile (legacy DXF codepages, nested ATTSYNC). */
describe('free fields with the merged DXF codepage and ATTSYNC code', () => {
  it('a free field with æøå in an older ANSI_1252 DXF opens right and keeps its letters on save → open', () => {
    const legacyHeader: Pair[] = [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$DWGCODEPAGE'], [3, 'ANSI_1252'], [0, 'ENDSEC']];
    const text = dxf(legacyHeader, [[0, 'SECTION'], [2, 'ENTITIES'], ...attdef('RUM', 'Rummets nr. på døren', 'Kontor æø', 10, 20, 0), [0, 'ENDSEC']]);
    // Every character is below 256, so one byte each: Windows-1252 as an older program writes it.
    const doc = parseDxfBytesWithStats(Uint8Array.from(text, (c) => c.charCodeAt(0)), 'legacy.dxf').doc;
    const want = [{ text: 'RUM', tag: 'RUM', prompt: 'Rummets nr. på døren', value: 'Kontor æø', invisible: false, constant: false, x: 10, y: 20, height: 2.5 }];
    expect(fields(doc)).toEqual(want);
    expect(fields(open(writeDxf(doc)))).toEqual(want);
  });

  it('ATTSYNC brings a nested copy of a block made from free fields up to date and keeps its typed value', () => {
    const doc = open(freeFieldsDxf());
    const { geometry, attDefs } = splitBlockSource(doc.entities, { x: 0, y: 0 });
    const skilt = { name: 'SKILT', basePoint: { x: 0, y: 0 }, entities: geometry, attDefs };
    const copy = (id: string, attributes: Record<string, string>): InsertEntity =>
      ({ ...doc.entities[0], id, type: 'insert', blockName: 'SKILT', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes }) as InsertEntity;
    const withBlocks: CadDocument = {
      ...doc,
      // The nested copy was made before PART was added to SKILT.
      blocks: { ...doc.blocks, SKILT: skilt, DOOR: { name: 'DOOR', basePoint: { x: 0, y: 0 }, entities: [copy('nested', { NR: 'Rum 7' })] } },
      entities: [copy('top', newCopyValues(skilt, { NR: 'Rum 102' }) ?? {}), { ...copy('door', {}), blockName: 'DOOR', position: { x: 50, y: 0 } }],
    };
    // A copy also holds the constant MAKER, as every INSERT in udvikling does (attributeDefaultValues), so ATTSYNC lists it too.
    const [plan] = planAttributeSync(withBlocks);
    expect(plan).toMatchObject({ blockName: 'SKILT', missingTags: ['PART'] });
    expect(plan.outdatedInsertIds).toContain('nested');
    const synced = syncAllBlockAttributes(withBlocks);
    expect((synced.blocks.DOOR.entities[0] as InsertEntity).attributes).toMatchObject({ NR: 'Rum 7', PART: 'P-7' });
    expect((synced.entities[0] as InsertEntity).attributes).toMatchObject({ NR: 'Rum 102', PART: 'P-7' });
    expect(planAttributeSync(synced)).toEqual([]);
  });
});
