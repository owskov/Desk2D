import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { laserFileExtras, withoutLaserFileExtras } from './laserFile';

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
