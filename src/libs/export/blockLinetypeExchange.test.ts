import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  entityLinetypeDashes,
  entityLinetypeFactor,
  getAllBuiltInSymbols,
  linetypeUnitLength,
  MODEL_LINETYPE_SPACE,
  resolveEntityLinetype,
  resolveInsertEntities,
  type BlockDefinition,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type InsertEntity,
} from '@core/index';
import { createEmptyFloorPlanSheetMm } from '@core/drawingTemplates';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { createPlaceBlockCommandState, handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from './projectIO';

// dxf-doerbue-stiplet-01: other CAD programs draw a dash inside a block at LTSCALE × the object's own scale, whatever
// the block's scale (measured in the AutoCAD LT console: DOOR-SINGLE-90 at scale 10 in the 1:50 plan gives 95.25 mm
// dashes from our DXF). Desk2D must draw a DXF/DWG drawing the same way, so the door swing it saves at 1:50 opens again
// with 95.25 / 47.6 mm dashes, not 952 / 476 mm.

const BLUE = '#0000ff';
const base = { layer: '0', color: BLUE, lineweight: 0.25, ltscale: 1 };
const arc = (id: string, linetype: string, r = 90): CadEntity =>
  ({ ...base, id, linetype, type: 'arc', center: { x: 0, y: 0 }, radius: r, startAngle: 0, endAngle: Math.PI / 2 }) as CadEntity;
const line = (id: string, linetype = 'DASHED', len = 5000): CadEntity =>
  ({ ...base, id, linetype, type: 'line', p1: { x: 0, y: 0 }, p2: { x: len, y: 0 } }) as CadEntity;
const insert = (id: string, blockName: string, sx: number, sy = sx, extra: Partial<InsertEntity> = {}): CadEntity =>
  ({ ...base, linetype: 'BYLAYER', id, type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: sx, scaleY: sy, rotation: 0, ...extra }) as CadEntity;

function desk2dDoc(units: CadUnit = 'mm', scale = 50): CadDocument {
  const doc = createBlankDocument('blokstreg', units);
  doc.entities = [];
  doc.settings.annotativeScale = scale;
  return doc;
}

/** First dash length (drawing units) of every dashed object on screen, as the canvas, PDF and SVG draw it. */
function dashes(doc: CadDocument): number[] {
  const unit = linetypeUnitLength(doc, MODEL_LINETYPE_SPACE);
  const out: number[] = [];
  const visit = (e: CadEntity, parentLt?: Exclude<CadEntity['linetype'], 'BYLAYER'>) => {
    if (e.type === 'insert') {
      for (const c of resolveInsertEntities(e as InsertEntity, doc)) visit(c);
      return;
    }
    const lt = resolveEntityLinetype(e, doc, parentLt);
    if (lt === 'CONTINUOUS') return;
    const pattern = entityLinetypeDashes(e, doc, lt as never);
    if (pattern.length > 0) out.push(pattern[0] * unit * entityLinetypeFactor(e, doc.settings));
  };
  for (const e of doc.entities) visit(e);
  return out.sort((a, b) => a - b);
}

const dxfRoundTrip = (doc: CadDocument) => parseDxf(writeDxf(doc), 'again.dxf');
const dwgRoundTrip = async (doc: CadDocument) => (await parseDwg(writeDwgR2000(doc), 'again.dwg')).doc;

function expectSame(actual: number[], want: number[]): void {
  expect(actual.length, `${JSON.stringify(actual)} vs ${JSON.stringify(want)}`).toBe(want.length);
  actual.forEach((v, i) => expect(Math.abs(v / want[i] - 1), `${v} vs ${want[i]}`).toBeLessThan(1e-6));
}

async function expectExchangeKeeps(doc: CadDocument): Promise<void> {
  const want = dashes(doc);
  expect(want.length).toBeGreaterThan(0);
  expectSame(dashes(dxfRoundTrip(doc)), want);
  expectSame(dashes(await dwgRoundTrip(doc)), want);
}

function wall(doc: CadDocument, ...points: Array<{ x: number; y: number }>): CadDocument {
  let st = startCommand('MLINE', doc, new Set()).nextState!;
  for (const pt of points) st = handleCommandPoint(st, pt, doc, 2).nextState!;
  return handleCommandInput(st, '', doc, null, 2).docPatch!(doc);
}

/** The standard 1:50 floor plan with a wall and DOOR-SINGLE-90 placed from the symbol library (scale 10). */
function planWithDoor(): CadDocument {
  const doc = wall(createEmptyFloorPlanSheetMm('Plan'), { x: 0, y: 0 }, { x: 0, y: 6000 });
  const block = getAllBuiltInSymbols().find((x) => x.id === 'DOOR-SINGLE-90')!.block;
  const st = { ...createPlaceBlockCommandState('DOOR-SINGLE-90', 10, 10, 0, block), fromSymbolLibrary: true };
  return handleCommandPoint(st, { x: 75, y: 3000 }, doc, 2).docPatch!(doc);
}

function doorBlock(name = 'B'): BlockDefinition {
  return { name, basePoint: { x: 0, y: 0 }, entities: [arc(`${name}-arc`, 'DASHED')] };
}

describe('dxf-doerbue-stiplet-01 · a dashed line in a scaled block keeps its length in DXF and DWG', () => {
  it('the standard 1:50 plan with DOOR-SINGLE-90: 95.25 mm dashes on screen, in DXF and in DWG', async () => {
    const doc = planWithDoor();
    const want = dashes(doc);
    expect(want.length).toBeGreaterThan(0);
    for (const d of want) expect(d).toBeCloseTo(12 * 0.15875 * 50, 6);
    await expectExchangeKeeps(doc);
  });

  it('a symbol at scale 1 and at scale 10', async () => {
    for (const s of [1, 10]) {
      const doc = desk2dDoc();
      doc.blocks.B = doorBlock();
      doc.entities = [insert('i', 'B', s)];
      await expectExchangeKeeps(doc);
    }
  });

  it('one block at several scales: every copy keeps its length (no extra blocks or names)', async () => {
    for (const scales of [[10, 10, 10, 1], [1, 10], [8, 10, 0.5]]) {
      const doc = desk2dDoc();
      doc.blocks.B = doorBlock();
      doc.entities = scales.map((s, i) => insert(`i${i}`, 'B', s, s, { position: { x: i * 2000, y: 0 } }));
      await expectExchangeKeeps(doc);
      expect(Object.keys(dxfRoundTrip(doc).blocks)).toContain('B');
    }
    const nested = desk2dDoc();
    nested.blocks.IN = doorBlock('IN');
    nested.blocks.OUT = { name: 'OUT', basePoint: { x: 0, y: 0 }, entities: [insert('n', 'IN', 10)] };
    nested.entities = [insert('o1', 'OUT', 1), insert('o2', 'OUT', 3), insert('i', 'IN', 1)];
    await expectExchangeKeeps(nested);
  });

  it('a block in a block, different X and Y scale, and mirrored', async () => {
    const nested = desk2dDoc();
    nested.blocks.IN = doorBlock('IN');
    nested.blocks.OUT = { name: 'OUT', basePoint: { x: 0, y: 0 }, entities: [insert('n', 'IN', 2), arc('o-arc', 'DASHED', 40)] };
    nested.entities = [insert('i', 'OUT', 5)];
    await expectExchangeKeeps(nested);
    const stretched = desk2dDoc();
    stretched.blocks.B = doorBlock();
    stretched.entities = [insert('i', 'B', 10, 5)];
    await expectExchangeKeeps(stretched);
    const mirrored = desk2dDoc();
    mirrored.blocks.B = doorBlock();
    mirrored.entities = [insert('i', 'B', -10, 10)];
    await expectExchangeKeeps(mirrored);
  });

  it('linetype from the layer (ByLayer) and from the block (ByBlock)', async () => {
    const doc = desk2dDoc();
    doc.layers.push({ ...doc.layers[0], name: 'STIPLET', linetype: 'DASHED' });
    doc.blocks.L = { name: 'L', basePoint: { x: 0, y: 0 }, entities: [{ ...arc('l-arc', 'BYLAYER'), layer: 'STIPLET' } as CadEntity] };
    doc.blocks.K = { name: 'K', basePoint: { x: 0, y: 0 }, entities: [arc('k-arc', 'BYBLOCK')] };
    doc.entities = [insert('l', 'L', 10), insert('k', 'K', 10, 10, { linetype: 'DASHED' } as Partial<InsertEntity>)];
    const want = dashes(doc);
    expect(want.length).toBe(2);
    expectSame(dashes(dxfRoundTrip(doc)), want);
    // Opening a DWG reads no ByBlock linetype (LibreDWG gives only linetype handles; older than this fix, own card):
    // the ByLayer arc is measured here, the ByBlock one in the AutoCAD LT console.
    expectSame(dashes(await dwgRoundTrip(doc)), want.slice(0, 1));
  });

  it('print scale 1:1, 1:50 and 1:100, and an inch drawing', async () => {
    for (const [units, scale] of [['mm', 1], ['mm', 50], ['mm', 100], ['in', 48]] as const) {
      const doc = desk2dDoc(units, scale);
      doc.blocks.B = doorBlock();
      doc.entities = [insert('i', 'B', 10), line('plain')];
      await expectExchangeKeeps(doc);
    }
  });

  it('a dashed line outside blocks and the file are written as before (linjetype-skala-02)', () => {
    const doc = desk2dDoc();
    doc.blocks.B = doorBlock();
    doc.entities = [insert('i', 'B', 10), line('plain')];
    const back = dxfRoundTrip(doc);
    expect(back.entities.find((e) => e.type === 'line')!.ltscale).toBe(1);
    expect(back.blocks.B.entities[0].ltscale).toBe(1);
    expect(back.settings.ltscale).toBeCloseTo(0.15875 * 50, 9);
  });

  it('a DXF drawing draws a dash in a scaled, mirrored or nested block at LTSCALE × its own scale', () => {
    const doc = dxfRoundTrip(desk2dDoc());
    doc.settings.ltscale = 50;
    doc.blocks.IN = doorBlock('IN');
    doc.blocks.OUT = { name: 'OUT', basePoint: { x: 0, y: 0 }, entities: [insert('n', 'IN', 2)] };
    doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [{ ...arc('b', 'DASHED'), ltscale: 0.5 } as CadEntity] };
    doc.entities = [insert('a', 'IN', 10), insert('b', 'IN', -10, 5), insert('c', 'OUT', 5), insert('d', 'B', 2), line('plain')];
    expectSame(dashes(doc), [300, 600, 600, 600, 600]);
    const saved = writeDxf(doc);
    expect(parseDxf(saved, 'again.dxf').blocks.B.entities[0].ltscale).toBe(0.5);
    expect(writeDxf(parseDxf(saved, 'again.dxf'))).toBe(saved);
  });

  it('our own file opened again looks the same after saving and opening three times (DXF, DWG and .f2d)', async () => {
    const doc = planWithDoor();
    const want = dashes(doc);
    let dxf = doc;
    let dwg = doc;
    for (let i = 0; i < 3; i++) {
      dxf = deserializeProject(serializeProject(dxfRoundTrip(dxf)));
      expectSame(dashes(dxf), want);
      dwg = await dwgRoundTrip(dwg);
      expectSame(dashes(dwg), want);
    }
    expect(doc.blocks['DOOR-SINGLE-90'].entities.every((e) => e.ltscale === 1)).toBe(true);
  });
});
