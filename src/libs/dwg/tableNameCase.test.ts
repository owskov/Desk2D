import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  renameNamedObject,
  upsertDimStyle,
  applyTextStyleToDoc,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
} from '@core/index';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { parseDwg, writeDwgR2000 } from './index';

/** Optional: `DESK2D_DWG_TEST_OUT=<dir>` keeps the files for a check in other CAD programs (AUDIT). */
const OUT_DIR = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DESK2D_DWG_TEST_OUT;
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

/** A synthetic drawing whose names use lower case, Nordic letters and spaces. */
function plant(): CadDocument {
  let doc = createBlankDocument('Navne', 'mm');
  const layer = (name: string) => ({ name, color: '#ffffff', linetype: 'CONTINUOUS' as const, lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.layers.push(layer('Walls'), layer('Säkring'), layer('Dør og vindue'));
  doc = applyTextStyleToDoc(doc, { name: 'Notat', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false });
  doc = upsertDimStyle(doc, { ...doc.dimStyle, name: 'Mål_ISO' }, true);
  const circle = (layerName: string): CadEntity =>
    ({ ...makeBaseProps(doc), type: 'circle', layer: layerName, center: { x: 5, y: 5 }, radius: 5 }) as unknown as CadEntity;
  doc.blocks.Manometr = {
    name: 'Manometr',
    basePoint: { x: 0, y: 0 },
    entities: [circle('Walls')],
    attDefs: [{ tag: 'TAG', prompt: 'Tag', defaultValue: 'P1', position: { x: 0, y: -3 }, height: 2.5, layer: 'Säkring', styleName: 'Notat' }],
  };
  doc.blocks['Skab Ø600'] = {
    name: 'Skab Ø600',
    basePoint: { x: 0, y: 0 },
    entities: [{ ...makeBaseProps(doc), type: 'insert', layer: 'Dør og vindue', blockName: 'Manometr', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { TAG: 'P2' } } as InsertEntity],
  };
  doc.entities = [
    { ...makeBaseProps(doc), type: 'insert', layer: 'Walls', blockName: 'Manometr', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { TAG: 'P1' } } as InsertEntity,
    { ...makeBaseProps(doc), type: 'insert', layer: 'Säkring', blockName: 'Skab Ø600', position: { x: 50, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity,
    { ...makeBaseProps(doc), type: 'text', layer: 'Walls', position: { x: 0, y: 20 }, text: 'Rum 1', height: 2.5, rotation: 0, styleName: 'Notat' } as unknown as CadEntity,
  ];
  doc.currentLayer = 'Walls';
  return doc;
}

function expectNamesKept(back: CadDocument): void {
  const layers = back.layers.map((l) => l.name);
  for (const n of ['Walls', 'Säkring', 'Dør og vindue']) expect(layers, n).toContain(n);
  expect(layers).not.toContain('WALLS');
  expect(Object.keys(back.blocks)).toEqual(expect.arrayContaining(['Manometr', 'Skab Ø600']));
  expect(Object.keys(back.blocks)).not.toContain('MANOMETR');
  const inserts = back.entities.filter((e): e is InsertEntity => e.type === 'insert');
  expect(inserts.map((i) => i.blockName).sort()).toEqual(['Manometr', 'Skab Ø600']);
  expect(inserts.find((i) => i.blockName === 'Manometr')?.layer).toBe('Walls');
  expect(inserts.find((i) => i.blockName === 'Manometr')?.attributes?.TAG).toBe('P1');
  const nested = back.blocks['Skab Ø600'].entities.find((e): e is InsertEntity => e.type === 'insert');
  expect(nested?.blockName).toBe('Manometr');
  expect(nested?.layer).toBe('Dør og vindue');
  expect(back.blocks.Manometr.attDefs?.[0]).toMatchObject({ tag: 'TAG', layer: 'Säkring', styleName: 'Notat' });
  expect((back.textStyles ?? []).map((s) => s.name)).toContain('Notat');
  expect([back.dimStyle.name, ...(back.dimStyles ?? []).map((s) => s.name)]).toContain('Mål_ISO');
  expect(back.entities.find((e) => e.type === 'text')).toMatchObject({ layer: 'Walls', styleName: 'Notat' });
}

describe('names keep their spelling through DXF, DWG and .f2d (F13, F14, F24)', () => {
  it('DXF out and in', async () => {
    const dxf = writeDxf(plant());
    await keep('navne-skrivemaade.dxf', dxf);
    expectNamesKept(parseDxf(dxf, 'navne.dxf'));
  });

  it('DWG (R2000) out and in', async () => {
    const bytes = writeDwgR2000(plant());
    await keep('navne-skrivemaade.dwg', bytes);
    const res = await parseDwg(bytes, 'navne.dwg');
    expectNamesKept(res.doc);
  });

  it('a block renamed with RENAME to a letter-case-only change travels through DXF and DWG', async () => {
    const res = renameNamedObject(plant(), 'block', 'Manometr', 'MANOMETR');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const dxf = writeDxf(res.doc);
    const dwg = writeDwgR2000(res.doc);
    await keep('omdoebt-kun-store-bogstaver.dxf', dxf);
    await keep('omdoebt-kun-store-bogstaver.dwg', dwg);
    const viaDxf = parseDxf(dxf, 'r.dxf');
    expect(Object.keys(viaDxf.blocks)).toContain('MANOMETR');
    expect(Object.keys(viaDxf.blocks)).not.toContain('Manometr');
    const viaDwg = (await parseDwg(dwg, 'r.dwg')).doc;
    expect(Object.keys(viaDwg.blocks)).toContain('MANOMETR');
    expect(viaDwg.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.blockName)).toContain('MANOMETR');
  });

  it('an older .f2d with upper-case names opens unchanged, and a new one keeps lower case', () => {
    const old = createBlankDocument('Gammel', 'mm');
    old.blocks.MANOMETR = { name: 'MANOMETR', basePoint: { x: 0, y: 0 }, entities: [] };
    old.layers.push({ name: 'WALLS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    old.entities = [{ ...makeBaseProps(old), type: 'insert', layer: 'WALLS', blockName: 'MANOMETR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity];
    const reopened = deserializeProject(serializeProject(old), 'gammel.f2d');
    expect(Object.keys(reopened.blocks)).toEqual(['MANOMETR']);
    expect(reopened.layers.map((l) => l.name)).toContain('WALLS');
    expect((reopened.entities[0] as InsertEntity).blockName).toBe('MANOMETR');

    const fresh = deserializeProject(serializeProject(plant()), 'ny.f2d');
    expectNamesKept(fresh);
  });
});
