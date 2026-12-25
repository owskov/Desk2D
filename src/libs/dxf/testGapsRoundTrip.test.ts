import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '../core/types';
import type { ArcEntity, CircleEntity, DimensionEntity, LineEntity, PolylineEntity, TextEntity } from '../core/types';
import { computeDimensionGeometry } from '../core/entityOps';
import { parseDxf } from './parser';
import { writeDxf } from './writer';

// gns-testhuller-01: linear dimensions and DXF save + open checked against the facit list written before the code
// was read (F9, F10 in the team report).

const style = { color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const dim = (dimType: DimensionEntity['dimType'], linearDir?: DimensionEntity['linearDir']): DimensionEntity =>
  ({ ...style, layer: '0', id: `d-${dimType}-${linearDir}`, type: 'dimension', dimType, linearDir, p1: { x: 0, y: 0 }, p2: { x: 30, y: 40 }, textPos: { x: 40, y: 10 } }) as DimensionEntity;

describe('F9 linear dimensions between (0,0) and (30,40)', () => {
  const doc = createBlankDocument();
  it('horizontal measures 30, vertical 40 and aligned 50', () => {
    expect(computeDimensionGeometry(dim('linear', 'horizontal'), doc).value).toBeCloseTo(30, 9);
    expect(computeDimensionGeometry(dim('linear', 'vertical'), doc).value).toBeCloseTo(40, 9);
    expect(computeDimensionGeometry(dim('aligned'), doc).value).toBeCloseTo(50, 9);
  });
  it('the aligned dimension line runs parallel to the measured points and is 50 long', () => {
    const g = computeDimensionGeometry(dim('aligned'), doc);
    const dx = g.dimLineEnd.x - g.dimLineStart.x, dy = g.dimLineEnd.y - g.dimLineStart.y;
    expect(Math.hypot(dx, dy)).toBeCloseTo(50, 9);
    expect(Math.abs(dx * 40 - dy * 30)).toBeLessThan(1e-9);
  });
  it('a saved aligned dimension opens with the same definition points and value 50', () => {
    // Desk2D writes the definition points but not the optional, read-only group 42 (measured value); readers measure
    // from the points, so those must come back exactly.
    const d = { ...createBlankDocument(), entities: [dim('aligned') as CadEntity] };
    const text = writeDxf(d);
    const back = parseDxf(text).entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect([back.p1.x, back.p1.y, back.p2.x, back.p2.y]).toEqual([0, 0, 30, 40].map((v) => expect.closeTo(v, 9)));
    expect(back.dimType).toBe('aligned');
    expect(computeDimensionGeometry(back, createBlankDocument()).value).toBeCloseTo(50, 9);
  });
});

describe('F10 DXF save and open keeps geometry, layers and colours', () => {
  const source = (): CadDocument => {
    const doc = createBlankDocument();
    doc.layers.push({ name: 'CUT', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.35, visible: true, frozen: false, locked: false, printable: true });
    doc.entities = [
      { ...style, layer: 'CUT', id: 'l', type: 'line', p1: { x: 1.25, y: -2.5 }, p2: { x: 1001.125, y: 333.333333333 } } as LineEntity,
      { ...style, layer: 'CUT', id: 'c', type: 'circle', center: { x: 10, y: 20 }, radius: 5 } as CircleEntity,
      { ...style, layer: '0', id: 'a', type: 'arc', center: { x: -5, y: 7 }, radius: 12.5, startAngle: Math.PI / 6, endAngle: (4 * Math.PI) / 3, clockwise: false } as ArcEntity,
      {
        ...style, layer: 'CUT', id: 'p', type: 'polyline', closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 30, y: 0, bulge: Math.tan(Math.PI / 8) }, { x: 40, y: 10 }, { x: 40, y: 20 }, { x: 0, y: 20 }],
      } as PolylineEntity,
      { ...style, layer: '0', id: 't', type: 'text', position: { x: 3, y: 4 }, text: 'Hul Ø10', height: 2.5, rotation: 0 } as TextEntity,
    ];
    return doc;
  };
  const roundTrip = () => parseDxf(writeDxf(source()), 'facit.dxf');
  const byType = <T extends CadEntity['type']>(doc: CadDocument, t: T) => doc.entities.filter((e) => e.type === t) as Extract<CadEntity, { type: T }>[];

  it('the same number of objects of each type comes back', () => {
    const back = roundTrip();
    const count = (d: CadDocument) => Object.fromEntries(['line', 'circle', 'arc', 'polyline', 'text'].map((t) => [t, d.entities.filter((e) => e.type === t).length]));
    expect(count(back)).toEqual({ line: 1, circle: 1, arc: 1, polyline: 1, text: 1 });
  });
  it('coordinates, radii and angles are kept to 1e-9', () => {
    const back = roundTrip();
    const [l] = byType(back, 'line');
    expect([l.p1.x, l.p1.y, l.p2.x, l.p2.y]).toEqual([1.25, -2.5, 1001.125, 333.333333333].map((v) => expect.closeTo(v, 9)));
    const [c] = byType(back, 'circle');
    expect([c.center.x, c.center.y, c.radius]).toEqual([10, 20, 5].map((v) => expect.closeTo(v, 9)));
    const [a] = byType(back, 'arc');
    expect([a.center.x, a.center.y, a.radius]).toEqual([-5, 7, 12.5].map((v) => expect.closeTo(v, 9)));
    expect(a.startAngle).toBeCloseTo(Math.PI / 6, 9);
    expect(a.endAngle).toBeCloseTo((4 * Math.PI) / 3, 9);
  });
  it('the polyline stays closed with its bulge on the same vertex', () => {
    const [p] = byType(roundTrip(), 'polyline');
    expect(p.closed).toBe(true);
    expect(p.vertices.map((v) => [v.x, v.y])).toEqual([[0, 0], [30, 0], [40, 10], [40, 20], [0, 20]]);
    expect(p.vertices.map((v) => v.bulge ?? 0)).toEqual([0, expect.closeTo(Math.tan(Math.PI / 8), 9), 0, 0, 0]);
  });
  it('layers keep their names and colour, and objects keep their layer; text keeps its characters', () => {
    const back = roundTrip();
    const cut = back.layers.find((l) => l.name === 'CUT');
    expect(cut?.color.toLowerCase()).toBe('#ff0000');
    expect(Object.fromEntries(back.entities.map((e) => [e.type, e.layer]))).toEqual({ line: 'CUT', circle: 'CUT', arc: '0', polyline: 'CUT', text: '0' });
    const [t] = byType(back, 'text');
    expect(t.text).toBe('Hul Ø10');
    expect(t.height).toBeCloseTo(2.5, 9);
  });
});
