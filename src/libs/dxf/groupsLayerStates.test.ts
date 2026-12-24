import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  cloneEntitySetWithRemap,
  createBlankDocument,
  makeBaseProps,
  restoreLayerState,
  saveLayerState,
  type CadDocument,
  type CadEntity,
  type LineEntity,
} from '@core/index';
import { openReplacementsLine } from '@core/openReplacements';
import { parseDxfWithStats } from './parser';
import { inspectDxfExport, writeDxf } from './writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { serializeDrawingDwg } from '../export/drawingDwg';
import { copyWarning, dwgLossQuestion, saveDetail } from '../export/saveNotice';
import { parseDwg, writeDwgR2000 } from '@dwg/index';

// grupper-lagtilstande-gem-01 (facit): a group made with GROUP and a saved layer state survive saving as DXF, closing
// and opening again, twice; the file holds real GROUP objects and the ACAD_LAYERSTATES records other CAD programs read.

type Pair = { code: number; value: string };
function pairs(text: string): Pair[] {
  const rows = text.replace(/\r/g, '').split('\n');
  const out: Pair[] = [];
  for (let i = 0; i + 1 < rows.length; i += 2) out.push({ code: Number(rows[i].trim()), value: rows[i + 1].trim() });
  return out;
}
/** The records (from `0 X` to the next `0`) of one kind. */
function records(text: string, kind: string): Pair[][] {
  const all = pairs(text);
  const out: Pair[][] = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i].code !== 0 || all[i].value !== kind) continue;
    const rec: Pair[] = [];
    for (let j = i + 1; j < all.length && all[j].code !== 0; j++) rec.push(all[j]);
    out.push(rec);
  }
  return out;
}
const val = (rec: Pair[], code: number) => rec.find(p => p.code === code)?.value;
const vals = (rec: Pair[], code: number) => rec.filter(p => p.code === code).map(p => p.value);
/** The entries (name → handle) of the dictionary with this handle. */
function dictionary(text: string, handle: string): [string, string][] {
  const rec = records(text, 'DICTIONARY').find(r => val(r, 5) === handle);
  if (!rec) return [];
  const out: [string, string][] = [];
  for (let i = 0; i < rec.length; i++) if (rec[i].code === 3) out.push([rec[i].value, rec[i + 1].value]);
  return out;
}
function rootEntry(text: string, name: string): string | undefined {
  const root = records(text, 'DICTIONARY').find(r => val(r, 330) === '0');
  return root && dictionary(text, val(root, 5)!).find(([n]) => n === name)?.[1];
}

function line(doc: CadDocument, id: string, y: number, extra: Partial<LineEntity> = {}): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1: { x: 0, y }, p2: { x: 10, y }, ...extra } as LineEntity;
}
const reopen = (doc: CadDocument) => parseDxfWithStats(writeDxf(doc), doc.name).doc;
/** The objects of each group, by the order of the drawing, as sets of their end points. */
function groupShape(doc: CadDocument) {
  const byGroup = new Map<string, string[]>();
  for (const e of doc.entities) {
    if (!e.groupId) continue;
    const p = e.type === 'line' ? `${e.p1.y}` : e.type === 'circle' ? `c${e.center.x}` : e.type;
    byGroup.set(e.groupId, [...(byGroup.get(e.groupId) ?? []), p]);
  }
  return [...byGroup.entries()].map(([id, items]) => ({ ...(doc.groups?.[id] ?? {}), items: items.sort() }))
    .map(({ members: _m, ...g }) => g);
}

function grouped(): CadDocument {
  const doc = createBlankDocument('Grupper', 'mm');
  doc.entities = [line(doc, 'a', 0, { groupId: 'g1' }), line(doc, 'b', 5, { groupId: 'g1' }), line(doc, 'c', 10)];
  return doc;
}

describe('groups in DXF', () => {
  it('writes a group made with GROUP as an unnamed GROUP object with the handles of its objects', () => {
    const text = writeDxf(grouped());
    const dict = rootEntry(text, 'ACAD_GROUP');
    expect(dict).toBeTruthy();
    const entries = dictionary(text, dict!);
    expect(entries.map(([n]) => n)).toEqual(['*A1']);
    const group = records(text, 'GROUP').find(r => val(r, 5) === entries[0][1])!;
    expect(group).toBeTruthy();
    expect(val(group, 330)).toBe(dict);
    expect(val(group, 70)).toBe('1');
    expect(val(group, 71)).toBe('1');
    const lines = records(text, 'LINE');
    const members = lines.filter(r => vals(r, 330).includes(entries[0][1]));
    expect(members.length).toBe(2);
    expect(vals(group, 340).sort()).toEqual(members.map(r => val(r, 5)!).sort());
    // The objects point back to their group, as other CAD programs require.
    for (const r of members) expect(r.findIndex(p => p.code === 102 && p.value === '{ACAD_REACTORS')).toBeGreaterThan(-1);
  });

  it('keeps groups through save, close and open twice, with name, description, order and the selectable flag', () => {
    const doc = grouped();
    doc.entities.push(line(doc, 'd', 20, { groupId: 'g2' }), line(doc, 'e', 30, { groupId: 'g2' }));
    doc.groups = { g2: { name: 'Bolts', description: 'M8 bolts', selectable: false, members: ['e', 'd'] } };
    const once = reopen(doc);
    const twice = reopen(once);
    for (const d of [once, twice]) {
      expect(groupShape(d)).toEqual([
        { name: '*A1', unnamed: true, items: ['0', '5'] },
        { name: 'Bolts', description: 'M8 bolts', selectable: false, items: ['20', '30'] },
      ]);
      // The group with details comes first, as in the drawing it was saved from.
      expect(Object.values(d.groups ?? {}).map(g => g.name)).toEqual(['Bolts', '*A1']);
      const bolts = Object.entries(d.groups ?? {}).find(([, g]) => g.name === 'Bolts')!;
      const byId = new Map(d.entities.map(e => [e.id, e] as const));
      expect(bolts[1].members!.map(id => (byId.get(id) as LineEntity).p1.y)).toEqual([30, 20]);
      expect(d.entities.find(e => e.type === 'line' && e.p1.y === 10)?.groupId).toBeUndefined();
    }
    const text = writeDxf(twice);
    const bolts = records(text, 'GROUP').find(r => val(r, 300) === 'M8 bolts')!;
    expect(val(bolts, 71)).toBe('0');
    const handleOf = new Map(records(text, 'LINE').map(r => [Number(val(r, 20)), val(r, 5)]));
    expect(vals(bolts, 340)).toEqual([handleOf.get(30), handleOf.get(20)]);
  });

  it('never leaves handles of deleted objects in a group, and a copy gets a group of its own', () => {
    const doc = grouped();
    const copies = cloneEntitySetWithRemap(doc.entities.filter(e => e.groupId), e => ({ ...e, p1: { x: 100, y: (e as LineEntity).p1.y }, p2: { x: 110, y: (e as LineEntity).p2.y } } as CadEntity));
    const withCopy = { ...doc, entities: [...doc.entities, ...copies] };
    const deleted = { ...withCopy, entities: withCopy.entities.filter(e => e.id !== 'a') };
    for (const d of [withCopy, deleted]) {
      const text = writeDxf(d);
      const handles = new Set(records(text, 'LINE').map(r => val(r, 5)));
      const groups = records(text, 'GROUP');
      expect(groups.length).toBe(2);
      for (const g of groups) for (const h of vals(g, 340)) expect(handles.has(h)).toBe(true);
    }
    expect(groupShape(reopen(deleted)).map(g => g.items)).toEqual([['5'], ['0', '5']]);
    const none = { ...doc, entities: doc.entities.filter(e => !e.groupId) };
    const text = writeDxf(none);
    expect(records(text, 'GROUP')).toEqual([]);
    expect(dictionary(text, rootEntry(text, 'ACAD_GROUP')!)).toEqual([]);
  });

  it('reads groups from another program, keeps an object that is in two groups in the larger one and says so', () => {
    const { doc, replaced } = parseDxfWithStats(FOREIGN_DXF, 'foreign');
    expect(groupShape(doc).map(g => g.name).sort()).toEqual(['G1', 'G2']);
    expect(Object.values(doc.groups ?? {}).map(g => g.name)).toEqual(['G1', 'G2']);
    const g1 = groupShape(doc).find(g => g.name === 'G1')!;
    expect(g1).toEqual({ name: 'G1', description: 'First group', items: ['0', '5'] });
    const g2 = groupShape(doc).find(g => g.name === 'G2')!;
    expect(g2.selectable).toBe(false);
    expect(g2.items).toEqual(['30', 'c20']);
    expect(groupShape(doc).some(g => g.name === '*A1')).toBe(false);
    const said = openReplacementsLine('foreign.dxf', replaced)!;
    expect(said).toContain('"*A1"');
    expect(said).toMatch(/group/i);
  });

  it('says nothing about groups when saving as DXF', () => {
    expect(inspectDxfExport(grouped()).notes.join(' ')).not.toMatch(/group/i);
  });

  it('keeps groups in .f2d through save, close and open twice', () => {
    const doc = grouped();
    doc.groups = { g1: { name: 'Frame', description: 'Outer frame' } };
    const twice = deserializeProject(serializeProject(deserializeProject(serializeProject(doc))));
    expect(groupShape(twice)).toEqual([{ name: 'Frame', description: 'Outer frame', items: ['0', '5'] }]);
  });
});

function layered(): CadDocument {
  const doc = createBlankDocument('Lag', 'mm');
  doc.layers = [
    ...doc.layers,
    { name: 'Walls', color: '#ff0000', colorAci: 1, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    { name: 'Doors', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
  ];
  doc.entities = [line(doc, 'w', 0, { layer: 'Walls' }), line(doc, 'h', 5, { layer: 'Doors' })];
  return doc;
}
const layerProps = (doc: CadDocument, name: string) => {
  const l = doc.layers.find(x => x.name === name)!;
  return { visible: l.visible, frozen: l.frozen, locked: l.locked, printable: l.printable, color: l.color.toLowerCase(),
    linetype: l.linetype, lineweight: l.lineweight, transparency: l.transparency ?? 0 };
};

describe('layer states in DXF', () => {
  it('keeps a layer state through save, close and open twice, and restoring it gives the saved layers', () => {
    let doc = layered();
    doc.layers = doc.layers.map(l => l.name === 'Doors'
      ? { ...l, visible: false, locked: true, printable: false, color: '#ff8000', linetype: 'DASHED', lineweight: 0.5, transparency: 0.4 }
      : l.name === 'Walls' ? { ...l, frozen: true } : l);
    doc = saveLayerState(doc, 'Plan A');
    const saved = { walls: layerProps(doc, 'Walls'), hidden: layerProps(doc, 'Doors') };
    // Change everything back before saving the file.
    doc = { ...doc, layers: layered().layers };
    const twice = reopen(reopen(doc));
    expect(twice.layerStates?.map(s => s.name)).toEqual(['Plan A']);
    const restored = restoreLayerState(twice, 'Plan A');
    expect(layerProps(restored, 'Walls')).toEqual(saved.walls);
    expect(layerProps(restored, 'Doors')).toEqual(saved.hidden);
  });

  it('writes the layer state where other CAD programs look for it', () => {
    const text = writeDxf(saveLayerState(layered(), 'Plan A'));
    const table = pairs(text);
    const at = table.findIndex((p, i) => p.code === 2 && p.value === 'LAYER' && table[i - 1].value === 'TABLE');
    const head = table.slice(at, at + 8);
    expect(head.map(p => p.value)).toContain('{ACAD_XDICTIONARY');
    const xdict = head[head.findIndex(p => p.value === '{ACAD_XDICTIONARY') + 1].value;
    const states = dictionary(text, xdict).find(([n]) => n === 'ACAD_LAYERSTATES')?.[1];
    expect(states).toBeTruthy();
    const [[name, xrec]] = dictionary(text, states!);
    expect(name).toBe('Plan A');
    const rec = records(text, 'XRECORD').find(r => val(r, 5) === xrec)!;
    expect(val(rec, 91)).toBe('2047');
    const layerHandles = new Map(records(text, 'LAYER').map(r => [val(r, 2), val(r, 5)]));
    expect(vals(rec, 330)).toEqual(expect.arrayContaining([states, layerHandles.get('Walls'), layerHandles.get('Doors')]));
  });

  it('reads a layer state saved by another program, with only some properties restored', () => {
    const { doc } = parseDxfWithStats(FOREIGN_DXF, 'foreign');
    const state = doc.layerStates?.find(s => s.name === 'Partial');
    expect(state).toBeTruthy();
    expect(state!.mask).toBe(2041);
    // The state keeps Walls frozen-off but its mask leaves Frozen and Lock alone.
    const now = { ...doc, layers: doc.layers.map(l => (l.name === 'Walls' ? { ...l, color: '#00ff00', locked: true } : l)) };
    const restored = restoreLayerState(now, 'Partial');
    const walls = restored.layers.find(l => l.name === 'Walls')!;
    expect(walls.color.toLowerCase()).toBe(aciToHex(1).toLowerCase());
    expect(walls.locked).toBe(true);
    expect(walls.visible).toBe(false);
  });
});

/** A small drawing with groups and a layer state as another CAD program writes them (synthetic). */
const FOREIGN_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$HANDSEED', '5', '400', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LTYPE', '5', '5', '330', '0', '100', 'AcDbSymbolTable', '70', '1',
  '0', 'LTYPE', '5', '16', '330', '5', '100', 'AcDbSymbolTableRecord', '100', 'AcDbLinetypeTableRecord', '2', 'Continuous', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
  '0', 'ENDTAB',
  '0', 'TABLE', '2', 'LAYER', '5', '2', '102', '{ACAD_XDICTIONARY', '360', '1FF', '102', '}', '330', '0', '100', 'AcDbSymbolTable', '70', '2',
  '0', 'LAYER', '5', '10', '330', '2', '100', 'AcDbSymbolTableRecord', '100', 'AcDbLayerTableRecord', '2', '0', '70', '0', '62', '7', '6', 'Continuous', '370', '-3', '390', 'F',
  '0', 'LAYER', '5', '2DC', '330', '2', '100', 'AcDbSymbolTableRecord', '100', 'AcDbLayerTableRecord', '2', 'Walls', '70', '0', '62', '3', '6', 'Continuous', '370', '-3', '390', 'F',
  '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '5', '2D7', '102', '{ACAD_REACTORS', '330', '2D9', '102', '}', '330', '1F', '100', 'AcDbEntity', '8', '0', '100', 'AcDbLine', '10', '0.0', '20', '0.0', '30', '0.0', '11', '10.0', '21', '0.0', '31', '0.0',
  '0', 'LINE', '5', '2D8', '102', '{ACAD_REACTORS', '330', '2D9', '102', '}', '330', '1F', '100', 'AcDbEntity', '8', '0', '100', 'AcDbLine', '10', '0.0', '20', '5.0', '30', '0.0', '11', '10.0', '21', '5.0', '31', '0.0',
  '0', 'CIRCLE', '5', '2DA', '102', '{ACAD_REACTORS', '330', '2DB', '330', '2DE', '102', '}', '330', '1F', '100', 'AcDbEntity', '8', '0', '100', 'AcDbCircle', '10', '20.0', '20', '0.0', '30', '0.0', '40', '3.0',
  '0', 'LINE', '5', '2DD', '102', '{ACAD_REACTORS', '330', '2DE', '102', '}', '330', '1F', '100', 'AcDbEntity', '8', 'Walls', '100', 'AcDbLine', '10', '30.0', '20', '30.0', '30', '0.0', '11', '40.0', '21', '30.0', '31', '0.0',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'OBJECTS',
  '0', 'DICTIONARY', '5', 'C', '330', '0', '100', 'AcDbDictionary', '281', '1', '3', 'ACAD_GROUP', '350', 'D',
  '0', 'DICTIONARY', '5', 'D', '102', '{ACAD_REACTORS', '330', 'C', '102', '}', '330', 'C', '100', 'AcDbDictionary', '281', '1', '3', '*A1', '350', '2DB', '3', 'G1', '350', '2D9', '3', 'G2', '350', '2DE',
  '0', 'DICTIONARY', '5', '1FF', '330', '2', '100', 'AcDbDictionary', '280', '1', '281', '1', '3', 'ACAD_LAYERSTATES', '360', '200',
  '0', 'DICTIONARY', '5', '200', '102', '{ACAD_REACTORS', '330', '1FF', '102', '}', '330', '1FF', '100', 'AcDbDictionary', '281', '1', '3', 'Partial', '350', '2DF',
  '0', 'GROUP', '5', '2DB', '102', '{ACAD_REACTORS', '330', 'D', '102', '}', '330', 'D', '100', 'AcDbGroup', '300', 'anon desc', '70', '1', '71', '1', '340', '2DA',
  '0', 'GROUP', '5', '2D9', '102', '{ACAD_REACTORS', '330', 'D', '102', '}', '330', 'D', '100', 'AcDbGroup', '300', 'First group', '70', '0', '71', '1', '340', '2D8', '340', '2D7',
  '0', 'GROUP', '5', '2DE', '102', '{ACAD_REACTORS', '330', 'D', '102', '}', '330', 'D', '100', 'AcDbGroup', '300', '', '70', '0', '71', '0', '340', '2DA', '340', '2DD',
  '0', 'XRECORD', '5', '2DF', '102', '{ACAD_REACTORS', '330', '200', '102', '}', '330', '200', '100', 'AcDbXrecord', '280', '1', '91', '2041', '301', '', '290', '0', '302', '0',
  '330', '2DC', '90', '11', '62', '1', '370', '-3', '331', '16', '1', 'Color_1', '440', '0',
  '330', '10', '90', '8', '62', '7', '370', '-3', '331', '16', '1', 'Color_7', '440', '0',
  '0', 'ENDSEC',
  '0', 'EOF', '',
].join('\n');

describe('groups and layer states in DWG', () => {
  const reopenDwg = async (doc: CadDocument) => (await parseDwg(writeDwgR2000(doc), doc.name + '.dwg')).doc;

  it('keeps groups through save, close and open twice, with name, description, order and the selectable flag', async () => {
    const doc = grouped();
    doc.entities.push(line(doc, 'd', 20, { groupId: 'g2' }), line(doc, 'e', 30, { groupId: 'g2' }));
    doc.groups = { g2: { name: 'Bolts', description: 'M8 bolts', selectable: false, members: ['e', 'd'] } };
    const once = await reopenDwg(doc);
    const twice = await reopenDwg(once);
    for (const d of [once, twice]) {
      expect(groupShape(d)).toEqual([
        { name: '*A1', unnamed: true, items: ['0', '5'] },
        { name: 'Bolts', description: 'M8 bolts', selectable: false, items: ['20', '30'] },
      ]);
      const bolts = Object.entries(d.groups ?? {}).find(([, g]) => g.name === 'Bolts')!;
      const byId = new Map(d.entities.map(e => [e.id, e] as const));
      expect(bolts[1].members!.map(id => (byId.get(id) as LineEntity).p1.y)).toEqual([30, 20]);
    }
  });

  it('never keeps deleted objects in a group', async () => {
    const doc = grouped();
    const deleted = { ...doc, entities: doc.entities.filter(e => e.id !== 'a') };
    expect(groupShape(await reopenDwg(deleted)).map(g => g.items)).toEqual([['5']]);
  });

  it('says nothing about groups, and names the layer states before saving, in the UI language', () => {
    expect(serializeDrawingDwg(grouped()).notices).toEqual([]);
    expect(dwgLossQuestion(serializeDrawingDwg(grouped()).notices, 'en')).toBeNull();
    const one = saveLayerState(layered(), 'Plan A');
    const { notices } = serializeDrawingDwg(one);
    expect(notices).toEqual(['Layer states omitted ("Plan A")']);
    expect(dwgLossQuestion(notices, 'en')!.message).toBe('The layer state "Plan A" is not kept in the DWG file. DXF and .f2d keep it.');
    expect(dwgLossQuestion(notices, 'da')!.message).toBe('Lagtilstanden "Plan A" gemmes ikke i DWG-filen. DXF og .f2d bevarer den.');
    expect(saveDetail(notices[0], 'da')).toBe('Lagtilstande udeladt ("Plan A")');
    const two = saveLayerState(saveLayerState(layered(), 'Plan A'), 'Print, client');
    const many = serializeDrawingDwg(two).notices;
    expect(dwgLossQuestion(many, 'en')!.message).toBe('The layer states "Plan A" and "Print, client" are not kept in the DWG file. DXF and .f2d keep them.');
    expect(dwgLossQuestion(many, 'en')!.message).not.toMatch(/parameters/);
  });
});

describe('the notice after a DWG save', () => {
  it('names the layer states the DWG lacks instead of only pointing to the command history', () => {
    const { notices } = serializeDrawingDwg(saveLayerState(layered(), 'Plan A'));
    const shown = copyWarning([{ fileName: 'Plan.dwg', notices, pendingBlock: false }], 'en');
    expect(shown).toContain('The layer state "Plan A" is not kept in the DWG file. DXF and .f2d keep it.');
    expect(shown).not.toContain('See the command history');
    expect(copyWarning([{ fileName: 'Plan.dwg', notices, pendingBlock: false }], 'da'))
      .toContain('Lagtilstanden "Plan A" gemmes ikke i DWG-filen.');
  });
});
