import { describe, expect, it } from 'vitest';
import {
  applyInsertAttributeValues, attributeKey, createBlankDocument, enterBlockEditorSession, freeFieldText,
  makeBaseProps, newCopyValues, planAttributeSync, resolveBlockAttributeTexts, saveBlockEditorSession, syncAllBlockAttributes,
  type CadDocument, type InsertEntity, type TextEntity,
} from '@core/index';
import { clipboardUnitsOf, scalePayloadForUnits } from '@core/pasteUnits';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';

const second = attributeKey('ID', 2);
const field = { tag: 'ID', prompt: 'Number', defaultValue: '?', height: 3, position: { x: 1, y: 4 } };
function drawing() {
  const d = createBlankDocument('Valves', 'mm');
  const copy = (id: string): InsertEntity => ({
    ...makeBaseProps(d), type: 'insert', blockName: 'VALVE', id, scaleX: 1, scaleY: 1, rotation: 0,
    position: { x: 5, y: 7 }, exactAttributes: true,
    attributes: { ID: 'A', [second]: 'B', EXTRA: 'keep' }, attributeTags: { [second]: 'ID' },
    attributeOverrides: {
      ID: { position: { x: 6, y: 11 } }, [second]: { position: { x: 6, y: 21 }, height: 4, color: '#ff0000' },
      EXTRA: { position: { x: 50, y: 50 }, height: 3 },
    },
  });
  const basePoint = { x: 10, y: 20 };
  d.blocks.VALVE = { name: 'VALVE', basePoint, entities: [
    { ...makeBaseProps(d), type: 'circle', center: basePoint, radius: 5 },
  ], attDefs: [field, { ...field, position: { x: 1, y: 14 } }] };
  d.blocks.PAIR = { name: 'PAIR', basePoint: { x: 0, y: 0 }, entities: [copy('nested')] };
  d.entities = [copy('loose'), { ...copy('pair'), blockName: 'PAIR', attributes: {}, attributeOverrides: {} }];
  d.layouts[0].paperEntities = [copy('paper')];
  return d;
}
function copies(d: CadDocument) {
  return [d.entities, d.blocks.PAIR.entities, d.layouts[0].paperEntities ?? []].flat()
    .filter((e): e is InsertEntity => e.type === 'insert' && e.blockName === 'VALVE');
}
function edit(d: CadDocument, change: (labels: TextEntity[]) => void) {
  const { editingEntities, fields, basePoint } = enterBlockEditorSession(d, 'VALVE')!;
  change(editingEntities as TextEntity[]);
  return saveBlockEditorSession(d, 'VALVE', editingEntities, basePoint, undefined, undefined, fields);
}
const add = (d: CadDocument) => edit(d, labels => labels.push(freeFieldText(makeBaseProps(d),
  { ...field, tag: 'PN', defaultValue: '16', position: { x: 12, y: 16 } })));

describe('block editor fields', () => {
  it('creates the first field at a nonzero base point without writing text or touching old data', () => {
    const d = drawing();
    delete d.blocks.VALVE.attDefs;
    const saved = add(d);
    expect(saved.blocks.VALVE.entities).toHaveLength(1);
    expect(saved.blocks.VALVE.attDefs).toMatchObject([{ tag: 'PN', position: { x: 2, y: -4 } }]);
    expect(copies(saved)).toHaveLength(3);
    for (const copy of copies(saved)) expect(copy.attributes).toEqual({ ID: 'A', [second]: 'B', EXTRA: 'keep', PN: '16' });
    expect(copies(d)[0].attributes).not.toHaveProperty('PN');
  });

  it('edits just the second field and retains custom values, including an empty one', () => {
    const d = drawing();
    copies(d)[0].attributes![second] = '';
    const format = { layer: 'Labels', color: '#00ff00', styleName: 'Thin', widthFactor: 0.8, obliqueDeg: 8, align: 'center' };
    const saved = edit(d, labels => Object.assign(labels[2], format, {
      attDef: { ...labels[2].attDef, defaultValue: '42', prompt: 'Size' },
    }));
    expect(saved.blocks.VALVE.attDefs![1]).toMatchObject({ ...format, prompt: 'Size', defaultValue: '42' });
    expect(saved.blocks.VALVE.attDefs![0]).toMatchObject(field);
    for (const [i, copy] of copies(saved).entries()) {
      expect(copy.attributes).toEqual(copies(d)[i].attributes);
      expect(resolveBlockAttributeTexts(copy, saved.blocks.VALVE)[1]).toMatchObject(format);
    }
  });

  it('adds defaults only for editable fields, even when a constant shares an imported value’s tag', async () => {
    const d = drawing();
    d.blocks.VALVE.attDefs!.push({ ...field, tag: 'EXTRA', constant: true, defaultValue: 'fixed' });
    const saved = add(d);
    expect(newCopyValues(saved.blocks.VALVE)).toEqual({ ID: '?', [second]: '?', PN: '16' });
    const synced = syncAllBlockAttributes(saved, ['VALVE']);
    expect(planAttributeSync(synced, ['VALVE'])).toEqual([]);
    for (const opened of [
      deserializeProject(serializeProject(synced)),
      parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(synced)), 'valves.dxf').doc,
      (await parseDwg(serializeDrawingDwg(synced).bytes, 'valves.dwg')).doc,
    ]) {
      expect(copies(opened).length).toBeGreaterThanOrEqual(2);
      for (const c of copies(opened)) {
        expect(c.attributes).toEqual({ ID: 'A', [second]: 'B', EXTRA: 'keep', PN: '16' });
        expect(c.attributeOverrides?.EXTRA?.position).toEqual({ x: 50, y: 50 });
        const values = resolveBlockAttributeTexts(c, opened.blocks.VALVE).map(t => t.text);
        expect(values.sort()).toEqual(['16', 'A', 'B', 'fixed', 'keep']);
      }
    }
  }, 30000);

  for (const [ext, reopen] of Object.entries({
    f2d: (d: CadDocument) => deserializeProject(serializeProject(d)),
    dxf: (d: CadDocument) => parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(d)), 'valves.dxf').doc,
    dwg: async (d: CadDocument) => (await parseDwg(serializeDrawingDwg(d).bytes, 'valves.dwg')).doc,
  })) it(`adds a field, refreshes imported formatting on request and reopens ${ext}`, async () => {
    const opened = await reopen(drawing());
    const saved = add(opened);
    expect(copies(saved).length).toBeGreaterThanOrEqual(2);
    for (const c of copies(saved)) {
      expect(c.attributes).toMatchObject({ ID: 'A', [second]: 'B', EXTRA: 'keep', PN: '16' });
      expect(c.attributeOverrides?.[second]?.height).toBeCloseTo(4);
    }
    expect(planAttributeSync(saved, ['VALVE'])[0]?.outdatedInsertIds).toHaveLength(copies(saved).length);
    const synced = syncAllBlockAttributes(saved, ['VALVE']);
    expect(planAttributeSync(synced, ['VALVE'])).toEqual([]);
    const reopened = await reopen(synced);
    expect(copies(reopened)).toHaveLength(copies(opened).length);
    for (const c of copies(reopened)) {
      expect(c.attributes).toMatchObject({ ID: 'A', [second]: 'B', EXTRA: 'keep', PN: '16' });
      expect(c.attributeOverrides?.EXTRA?.position).toEqual({ x: 50, y: 50 });
      expect(resolveBlockAttributeTexts(c, reopened.blocks.VALVE).find(t => t.text === 'B')?.height).toBeCloseTo(3);
    }
  }, 30000);

  it('keeps linked lengths in the definition unit when only the insert scale changes', () => {
    const d = drawing();
    d.blocks.VALVE.units = 'mm';
    d.blocks.VALVE.attrParamLinks = [{ tag: 'ID', paramId: 'w', prop: 'stretchX', baseValue: 100 }];
    for (const c of copies(d)) {
      c.attributes!.ID = '150.00';
      c.dynamicValues = { stretchX: 50 };
      c.ltscale = 2;
    }
    const p = scalePayloadForUnits({
      entities: d.entities, blocks: d.blocks, dimStyles: [], textStyles: [], units: clipboardUnitsOf(d.settings, 'src'),
    }, 1 / 25.4);
    for (const c of [p.entities[0], p.blocks.PAIR.entities[0]] as InsertEntity[]) {
      expect(c.scaleX).toBeCloseTo(1 / 25.4, 10);
      expect(c.ltscale).toBe(2);
      expect(c.attributes!.ID).toBe('150.00');
      expect(applyInsertAttributeValues(c, p.blocks.VALVE, { EXTRA: 'edited' }).dynamicValues!.stretchX).toBe(50);
    }
  });

  it('converts only linked lengths on definitions and all copies, including a later attribute edit', () => {
    const d = drawing();
    d.blocks.VALVE.attrParamLinks = [{ tag: 'ID', paramId: 'w', prop: 'stretchX', baseValue: 100 }];
    d.blocks.VALVE.attDefs![0] = { ...field, defaultValue: '100' };
    for (const c of copies(d)) {
      c.attributes!.ID = '150';
      c.attributes![second] = '150';
      c.dynamicValues = { stretchX: 50 };
    }
    const p = scalePayloadForUnits({ entities: d.entities, blocks: d.blocks, dimStyles: [], textStyles: [] }, 1 / 25.4);
    expect(Number(p.blocks.VALVE.attDefs![0].defaultValue)).toBeCloseTo(100 / 25.4, 10);
    for (const c of [p.entities[0], p.blocks.PAIR.entities[0]] as InsertEntity[]) {
      expect(Number(c.attributes!.ID)).toBeCloseTo(150 / 25.4, 10);
      expect(c.attributes![second]).toBe('150');
      expect(applyInsertAttributeValues(c, p.blocks.VALVE, { EXTRA: 'edited' }).dynamicValues!.stretchX).toBeCloseTo(50 / 25.4, 10);
      expect(applyInsertAttributeValues(c, p.blocks.VALVE, { ID: '6' }).dynamicValues!.stretchX).toBeCloseTo(6 - 100 / 25.4, 10);
    }
    const mm = scalePayloadForUnits(p, 25.4);
    expect(Number((mm.entities[0] as InsertEntity).attributes!.ID)).toBeCloseTo(150);
  });
});
