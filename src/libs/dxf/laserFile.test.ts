import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { makeBaseProps } from '@core/entityOps';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { laserFileDocument, laserFileExtras, withoutLaserFileExtras } from './laserFile';

const base = { layer: '0', color: 'BYLAYER', lineType: 'BYLAYER', lineWeight: -1 } as const;
const shelf = (): CadDocument => {
  const doc = createBlankDocument('Shelf', 'mm');
  doc.entities.push(
    { ...base, id: 'r', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 200 }, { x: 0, y: 200 }] } as unknown as CadEntity,
    { ...base, id: 'h1', type: 'circle', center: { x: 100, y: 100 }, radius: 4 } as unknown as CadEntity,
    { ...base, id: 'h2', type: 'circle', center: { x: 500, y: 100 }, radius: 4 } as unknown as CadEntity,
  );
  return doc;
};
const dim = (id: string): CadEntity => ({ ...base, id, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 600, y: 0 },
  textPos: { x: 300, y: -20 } } as unknown as CadEntity);
const count = (dxf: string, name: string) => (dxf.match(new RegExp(`\\r?\\n\\s*0\\r?\\n${name}\\r?\\n`, 'g')) ?? []).length;

describe('laser file (nybegynder-emne-01)', () => {
  it('says what a DXF of a new drawing holds besides the part: dimensions and the sheets with their viewports', () => {
    const doc = shelf();
    expect(laserFileExtras(doc)).toEqual({ dimensions: 0, sheets: 2 });
    doc.entities.push(dim('d1'), dim('d2'));
    expect(laserFileExtras(doc)).toEqual({ dimensions: 2, sheets: 2 });
    expect(laserFileExtras({ ...doc, layouts: [] })).toEqual({ dimensions: 2, sheets: 0 });
  });

  it('leaves them out of a copy only: the part, its holes and its layers stay, and the drawing itself is unchanged', () => {
    const doc = shelf();
    doc.entities.push(dim('d1'));
    doc.activeSpace = doc.layouts[0].id;
    const out = withoutLaserFileExtras(doc);
    expect(out.entities.map((e) => e.id)).toEqual(['r', 'h1', 'h2']);
    expect(out.layouts).toEqual([]);
    expect(out.activeSpace).toBe('model');
    expect(out.layers).toBe(doc.layers);
    expect(laserFileExtras(out)).toEqual({ dimensions: 0, sheets: 0 });
    expect(doc.entities).toHaveLength(4);
    expect(doc.layouts).toHaveLength(2);

    const full = writeDxf(doc, { xrefsAsBlocks: true });
    const laser = writeDxf(out, { xrefsAsBlocks: true });
    expect(count(full, 'VIEWPORT')).toBeGreaterThan(0);
    expect(count(full, 'DIMENSION')).toBe(1);
    expect(count(laser, 'VIEWPORT')).toBe(0);
    expect(count(laser, 'DIMENSION')).toBe(0);
    const back = parseDxf(laser);
    expect(back.entities.filter((e) => e.type === 'circle')).toHaveLength(2);
    expect(back.entities.some((e) => e.type === 'polyline')).toBe(true);
  });
});

function blockedShelf() {
  const doc = shelf();
  const basePoint = { x: 0, y: 0 };
  const insert = { ...makeBaseProps(doc), type: 'insert' as const, blockName: 'SHELF', position: basePoint,
    scaleX: 1, scaleY: 1, rotation: 0 };
  doc.blocks.SHELF = { name: 'SHELF', basePoint, entities: [dim('width'), ...doc.entities] };
  doc.entities = [insert];
  return { doc, insert, basePoint };
}

it('keeps bends, drawing notes and linked views out of laser blocks even when dimensions are kept', () => {
  const { doc } = blockedShelf();
  const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 1 }, p2: { x: 10, y: 1 } };
  doc.blocks.SHELF.entities.push(
    { ...line, id: 'fold', layer: 'bend' },
    { ...line, id: 'note', layer: 'CUTLIST-NOTES' },
    { ...line, id: 'cloud', layer: 'REVISION_CLOUDS' },
    { ...line, id: 'view', isoLinkId: 'iso' },
  );
  const original = structuredClone(doc);
  const kept = laserFileDocument(doc, true);
  expect(kept.blocks.SHELF.entities.map(e => e.id)).toEqual(['width', 'r', 'h1', 'h2']);
  expect(withoutLaserFileExtras(doc).blocks.SHELF.entities.map(e => e.id)).toEqual(['r', 'h1', 'h2']);
  expect(doc).toEqual(original);
});

// Independent ASCII DXF group reader. Inspect the records inside BLOCKS too, including anonymous dimension graphics.
function records(text: string) {
  const lines = text.split(/\r?\n/);
  const out: { kind: string; fields: Map<number, string[]> }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]), value = lines[i + 1].trim();
    if (code === 0) out.push({ kind: value, fields: new Map() });
    else if (out.length) {
      const fields = out[out.length - 1].fields;
      fields.set(code, [...(fields.get(code) ?? []), value]);
    }
  }
  return out;
}

it('writes only the shelf and two Ø8 holes in the block, keeping the drawing intact', () => {
  const { doc } = blockedShelf();
  const original = structuredClone(doc);
  const full = writeDxf(doc, { xrefsAsBlocks: true });
  const laser = writeDxf(withoutLaserFileExtras(doc), { xrefsAsBlocks: true });
  expect(count(full, 'DIMENSION')).toBe(1);
  const raw = records(laser);
  expect(raw.filter(r => ['DIMENSION', 'TEXT', 'LINE', 'MTEXT', 'VIEWPORT'].includes(r.kind))).toEqual([]);
  const outlines = raw.filter(r => r.kind === 'LWPOLYLINE');
  expect(outlines).toHaveLength(1);
  expect(outlines[0].fields.get(10)?.map(Number)).toEqual([0, 600, 600, 0]);
  expect(outlines[0].fields.get(20)?.map(Number)).toEqual([0, 0, 200, 200]);
  expect(raw.filter(r => r.kind === 'CIRCLE').map(r => [10, 20, 40].map(c => Number(r.fields.get(c)?.[0]))))
    .toEqual([[100, 100, 4], [500, 100, 4]]);
  const back = parseDxf(laser);
  expect(back.entities.map(e => e.type)).toEqual(['insert']);
  expect(back.blocks.SHELF.entities.map(e => e.type)).toEqual(['polyline', 'circle', 'circle']);
  const [outline, ...holes] = back.blocks.SHELF.entities;
  expect(outline.type === 'polyline' && outline.vertices.map(v => [v.x, v.y])).toEqual([[0, 0], [600, 0], [600, 200], [0, 200]]);
  expect(holes.map(e => e.type === 'circle' && [e.center.x, e.center.y, e.radius])).toEqual([[100, 100, 4], [500, 100, 4]]);
  expect(laserFileExtras(doc)).toEqual({ dimensions: 1, sheets: 2 });
  expect(doc).toEqual(original);
  expect(writeDxf(doc, { xrefsAsBlocks: true })).toBe(full);
});

it('filters each definition once through nested, repeated, mirrored, scaled and dynamic inserts', () => {
  const { doc, insert, basePoint } = blockedShelf();
  doc.blocks.SHELF.dynamicParams = [{ id: 'v', kind: 'visibility', position: basePoint, name: 'View',
    states: { drilled: [0, 1, 2, 3], plain: [0, 1] } }];
  doc.blocks.PAIR = { name: 'PAIR', basePoint, entities: [dim('pair'), { ...insert, id: 'a', scaleX: -1 },
    { ...insert, id: 'b', scaleX: 2, scaleY: 2 }] };
  doc.entities = [{ ...insert, blockName: 'PAIR', id: 'pair' },
    { ...insert, id: 'dyn', dynamicValues: { visibilityState: 'drilled', flipX: true } }];
  const original = structuredClone(doc);
  expect(laserFileExtras({ ...doc, layouts: [] }).dimensions).toBe(2);
  const copy = withoutLaserFileExtras(doc);
  expect(copy.blocks.SHELF.dynamicParams?.[0].states).toEqual({ drilled: [0, 1, 2], plain: [0] });
  expect(laserFileExtras(copy).dimensions).toBe(0);
  const laser = writeDxf(copy);
  expect(count(laser, 'DIMENSION') + count(laser, 'LINE') + count(laser, 'TEXT')).toBe(0);
  const back = parseDxf(laser);
  expect(back.entities.filter(e => e.type === 'circle')).toHaveLength(2);
  expect(back.blocks.PAIR.entities.map(e => e.type === 'insert' && e.scaleX)).toEqual([-1, 2]);
  expect(doc).toEqual(original);
});
