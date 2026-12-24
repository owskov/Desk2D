import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type InsertEntity } from './types';
import { makeBaseProps } from './entityOps';
import { renameAnonymousBlocks } from './v4BlockAndDataOps';
import { saveLayerState } from './precisionOps';
import {
  findTableName,
  isValidTableName,
  renameNamedObject,
  resolveNewTableName,
  sameTableName,
  tableNameKey,
} from './tableNames';

const line = (doc: CadDocument, layer: string, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...makeBaseProps(doc), type: 'line', layer, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, ...extra }) as unknown as CadEntity;

const insert = (doc: CadDocument, blockName: string, extra: Partial<InsertEntity> = {}): InsertEntity =>
  ({ ...makeBaseProps(doc), type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, ...extra }) as InsertEntity;

function plant(): CadDocument {
  const doc = createBlankDocument('Plant', 'mm');
  doc.layers.push({ name: 'WALLS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.blocks.MANOMETR = {
    name: 'MANOMETR',
    basePoint: { x: 0, y: 0 },
    entities: [line(doc, 'WALLS')],
    attDefs: [{ tag: 'TAG', prompt: 'Tag', defaultValue: 'P1', position: { x: 0, y: 0 }, height: 2.5, layer: 'walls', styleName: 'NOTAT' }],
  };
  doc.blocks.SKAB = { name: 'SKAB', basePoint: { x: 0, y: 0 }, entities: [insert(doc, 'MANOMETR', { layer: 'WALLS' })] };
  doc.blocks['DØR'] = { name: 'DØR', basePoint: { x: 0, y: 0 }, entities: [line(doc, '0')] };
  doc.textStyles = [...(doc.textStyles ?? []), { name: 'NOTAT', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false }];
  doc.entities = [
    insert(doc, 'MANOMETR', { id: 'i1', attributes: { TAG: 'P1' }, attributeOverrides: { TAG: { layer: 'WALLS', styleName: 'notat' } } }),
    line(doc, 'Walls', { id: 'l1' }),
    { ...makeBaseProps(doc), id: 't1', type: 'text', layer: 'WALLS', position: { x: 0, y: 0 }, text: 'A', height: 2.5, rotation: 0, styleName: 'NOTAT' } as CadEntity,
    { ...makeBaseProps(doc), id: 'm1', type: 'leader', layer: '0', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }], text: '', textHeight: 2.5, blockName: 'MANOMETR' } as CadEntity,
  ];
  doc.currentLayer = 'WALLS';
  doc.currentTextStyle = 'NOTAT';
  doc.layouts[0] = {
    ...doc.layouts[0],
    paperEntities: [insert(doc, 'MANOMETR', { id: 'p1', layer: 'WALLS' })],
    viewports: [{ id: 'vp', x: 0, y: 0, width: 100, height: 100, camera: { x: 0, y: 0, zoom: 1 }, scale: 1, locked: false, frozenLayers: ['WALLS'], layerOverrides: { WALLS: { color: '#ff0000' } } }],
  };
  doc.traces = [{ id: 'tr', name: 'Trace', entities: [insert(doc, 'MANOMETR', { id: 'tr1', layer: 'WALLS' })] } as unknown as NonNullable<CadDocument['traces']>[number]];
  doc.layerStates = [{ id: 'ls', name: 'Alt', layers: doc.layers.map((l) => ({ ...l })), createdAt: '2026-01-01T00:00:00.000Z' }];
  return doc;
}

const allEntities = (doc: CadDocument): CadEntity[] => [
  ...doc.entities,
  ...Object.values(doc.blocks).flatMap((b) => b.entities),
  ...doc.layouts.flatMap((l) => l.paperEntities ?? []),
  ...(doc.traces ?? []).flatMap((t) => t.entities),
];

describe('name keys: same name regardless of letter case, on every language setting (F7, F8)', () => {
  it('Danish, Swedish, German and French letters', () => {
    expect(sameTableName('Dør', 'DØR')).toBe(true);
    expect(sameTableName('dør', 'DØR')).toBe(true);
    expect(sameTableName('Æble', 'æble')).toBe(true);
    expect(sameTableName('Å', 'å')).toBe(true);
    expect(sameTableName('Säkring', 'SÄKRING')).toBe(true);
    expect(sameTableName('é', 'É')).toBe(true);
    // Decomposed é (e + combining accent) is the same letter as the composed one.
    expect(sameTableName('Caf\u0065\u0301', 'CAFÉ')).toBe(true);
    expect(sameTableName('Dør', 'Dor')).toBe(false);
  });

  it('Turkish i, I, İ and ı are one letter', () => {
    for (const a of ['i', 'I', 'İ', 'ı']) for (const b of ['i', 'I', 'İ', 'ı']) expect(sameTableName(`D${a}ş`, `d${b}Ş`)).toBe(true);
  });

  it('never uses the locale-dependent case functions', async () => {
    const fsName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: URL, e: string) => string };
    const src = fs.readFileSync(new URL('./tableNames.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/toLocale(Upper|Lower)Case/);
    expect(tableNameKey('  Manometr ')).toBe('MANOMETR');
  });
});

describe('new names keep their spelling (F1–F3, F9, F10)', () => {
  it('a new name is kept as typed', () => {
    expect(resolveNewTableName(['BLOK_1'], 'Manometr')).toEqual({ name: 'Manometr', existing: false });
    expect(resolveNewTableName([], ' Säkring ')).toEqual({ name: 'Säkring', existing: false });
    expect(resolveNewTableName(['0'], 'Walls')).toEqual({ name: 'Walls', existing: false });
  });

  it('a name that exists in another spelling uses the existing one', () => {
    expect(resolveNewTableName(['DØR'], 'dør')).toEqual({ name: 'DØR', existing: true });
    expect(findTableName(['Walls'], 'WALLS')).toBe('Walls');
    expect(findTableName(['Walls'], 'Wall')).toBeUndefined();
  });

  it('names with characters DXF and DWG cannot hold are refused', () => {
    expect(isValidTableName('Manometr')).toBe(true);
    expect(isValidTableName('Dør 1')).toBe(true);
    for (const bad of ['', '  ', 'a<b', 'a/b', 'a:b', 'a,b', 'a=b', 'a`b', '*U1']) expect(isValidTableName(bad)).toBe(false);
  });

  it('naming an unnamed block keeps the spelling (F5)', () => {
    const doc = createBlankDocument('A', 'mm');
    doc.blocks['*U1'] = { name: '*U1', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.entities = [insert(doc, '*U1', { id: 'u' })];
    const out = renameAnonymousBlocks(doc, 'BLOCK_', { '*U1': 'Reol' });
    expect(out.renamedMap['*U1']).toBe('Reol');
    expect(Object.keys(out.doc.blocks)).toContain('Reol');
    expect((out.doc.entities[0] as InsertEntity).blockName).toBe('Reol');
  });

  it('naming an unnamed block after an existing block in another spelling gets a free name', () => {
    const doc = createBlankDocument('A', 'mm');
    doc.blocks.REOL = { name: 'REOL', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.blocks['*U1'] = { name: '*U1', basePoint: { x: 0, y: 0 }, entities: [] };
    const out = renameAnonymousBlocks(doc, 'BLOCK_', { '*U1': 'Reol' });
    expect(out.renamedMap['*U1']).toBe('Reol_2');
  });

  it('saving a layer state under an existing name in another spelling updates it and keeps its name (F12)', () => {
    let doc = createBlankDocument('A', 'mm');
    doc = saveLayerState(doc, 'State_1');
    const id = doc.layerStates![0].id;
    doc = saveLayerState(doc, 'STATE_1');
    expect(doc.layerStates).toHaveLength(1);
    expect(doc.layerStates![0]).toMatchObject({ id, name: 'State_1' });
  });
});

describe('RENAME (F16–F22)', () => {
  it('a block: only the letter case changes, every reference follows', () => {
    const doc = plant();
    const res = renameNamedObject(doc, 'block', 'MANOMETR', 'Manometr');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const next = res.doc;
    expect(Object.keys(next.blocks)).toEqual(['Manometr', 'SKAB', 'DØR']);
    expect(next.blocks.Manometr.name).toBe('Manometr');
    const refs = allEntities(next).filter((e) => (e.type === 'insert' || e.type === 'leader') && e.blockName);
    // Model space, the leader, the block inside SKAB, paper space and the trace overlay.
    expect(refs.map((e) => (e as InsertEntity).blockName)).toEqual(['Manometr', 'Manometr', 'Manometr', 'Manometr', 'Manometr']);
    expect(allEntities(next).some((e) => (e as InsertEntity).blockName === 'MANOMETR')).toBe(false);
    // The original drawing is untouched (Undo restores it in one step).
    expect(Object.keys(doc.blocks)).toContain('MANOMETR');
  });

  it('a block: a taken name in another spelling, an invalid name and a missing block are refused', () => {
    const doc = plant();
    expect(renameNamedObject(doc, 'block', 'MANOMETR', 'dør')).toMatchObject({ ok: false, reason: 'taken', existing: 'DØR' });
    expect(renameNamedObject(doc, 'block', 'MANOMETR', 'a/b')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(renameNamedObject(doc, 'block', 'MANOMETR', '  ')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(renameNamedObject(doc, 'block', 'Nope', 'X')).toMatchObject({ ok: false, reason: 'missing' });
    expect(renameNamedObject(doc, 'block', 'MANOMETR', 'MANOMETR')).toMatchObject({ ok: false, reason: 'unchanged' });
  });

  it('a block is found whatever letter case the old name is typed in', () => {
    const res = renameNamedObject(plant(), 'block', 'manometr', 'Manometer');
    expect(res).toMatchObject({ ok: true, from: 'MANOMETR', to: 'Manometer' });
  });

  it('a layer: objects, attribute definitions and overrides, viewports, layer states and the current layer follow', () => {
    const res = renameNamedObject(plant(), 'layer', 'WALLS', 'Walls');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const next = res.doc;
    expect(next.layers.map((l) => l.name)).toContain('Walls');
    expect(next.layers.map((l) => l.name)).not.toContain('WALLS');
    for (const e of allEntities(next)) expect(e.layer === '0' || e.layer === 'Walls').toBe(true);
    expect(next.blocks.MANOMETR.attDefs![0].layer).toBe('Walls');
    expect((next.entities[0] as InsertEntity).attributeOverrides!.TAG.layer).toBe('Walls');
    expect(next.layouts[0].viewports![0].frozenLayers).toEqual(['Walls']);
    expect(Object.keys(next.layouts[0].viewports![0].layerOverrides!)).toEqual(['Walls']);
    expect(next.layerStates![0].layers.map((l) => l.name)).toContain('Walls');
    expect(next.currentLayer).toBe('Walls');
  });

  it('layer 0 and DEFPOINTS keep their names; a layer cannot take a taken name', () => {
    const doc = plant();
    expect(doc.layers.map((l) => l.name)).toContain('DEFPOINTS');
    expect(renameNamedObject(doc, 'layer', '0', 'Base')).toMatchObject({ ok: false, reason: 'protected' });
    expect(renameNamedObject(doc, 'layer', 'Defpoints', 'X')).toMatchObject({ ok: false, reason: 'protected', from: 'DEFPOINTS' });
    expect(renameNamedObject(doc, 'layer', 'WALLS', 'defpoints')).toMatchObject({ ok: false, reason: 'taken', existing: 'DEFPOINTS' });
  });

  it('a text style: text, attribute definitions and overrides and the current style follow; Standard keeps its name', () => {
    const doc = plant();
    const res = renameNamedObject(doc, 'textstyle', 'NOTAT', 'Notat');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.doc.textStyles!.map((s) => s.name)).toContain('Notat');
    expect(res.doc.entities.find((e) => e.id === 't1')).toMatchObject({ styleName: 'Notat' });
    expect((res.doc.entities[0] as InsertEntity).attributeOverrides!.TAG.styleName).toBe('Notat');
    expect(res.doc.blocks.MANOMETR.attDefs![0].styleName).toBe('Notat');
    expect(res.doc.currentTextStyle).toBe('Notat');
    expect(renameNamedObject(doc, 'textstyle', 'Standard', 'Basis')).toMatchObject({ ok: false, reason: 'protected' });
  });

  it('a dimension style: dimensions and the current style follow', () => {
    const doc = plant();
    const cur = doc.dimStyle.name;
    doc.entities.push({ ...makeBaseProps(doc), id: 'd1', type: 'dimension', styleName: cur } as unknown as CadEntity);
    const res = renameNamedObject(doc, 'dimstyle', cur, 'Mål_ISO');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.doc.dimStyle.name).toBe('Mål_ISO');
    expect(res.doc.entities.find((e) => e.id === 'd1')).toMatchObject({ styleName: 'Mål_ISO' });
  });
});
