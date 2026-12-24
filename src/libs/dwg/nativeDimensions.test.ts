import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry, createBlankDocument, makeBaseProps,
  type CadDocument, type CadEntity, type DimensionEntity,
} from '@core/index';
import { parseDwg } from './reader';
import { writeDwgR2000WithReport } from './r2000Writer';

/**
 * DWG R2000 keeps dimensions editable: linear (also rotated), aligned, 3-point angular, radius, diameter and ordinate
 * dimensions are written as native DIMENSION objects with their `*D` geometry block. Facit: every measured value,
 * label, text point and dimension line is the same after save and reopen, with the dimension's style, overrides,
 * layer and color. (The same file was checked by hand in AutoCAD LT 2027: AUDIT finds no errors, and after AutoCAD
 * regenerates the dimensions their text is the same as in Desk2D.)
 */
function facitDoc(): CadDocument {
  const doc = createBlankDocument('Facit');
  const b = makeBaseProps(doc);
  const D = { ...b, layer: 'DIMENSIONS', type: 'dimension' } as const;
  doc.entities = [
    { ...D, id: 'lin', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } },
    { ...D, id: 'ver', dimType: 'linear', linearDir: 'vertical', p1: { x: 100, y: 0 }, p2: { x: 100, y: 40 }, textPos: { x: 115, y: 20 } },
    { ...D, id: 'rot', dimType: 'linear', rotation: Math.PI / 6, p1: { x: 0, y: 50 }, p2: { x: 80, y: 90 }, textPos: { x: 30, y: 100 } },
    { ...D, id: 'ali', dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: 30, y: 40 }, textPos: { x: 5, y: 30 } },
    { ...D, id: 'rad', dimType: 'radius', p1: { x: 200, y: 50 }, p2: { x: 225, y: 50 }, textPos: { x: 240, y: 60 } },
    { ...D, id: 'dia', dimType: 'diameter', p1: { x: 200, y: 50 }, p2: { x: 200, y: 75 }, textPos: { x: 230, y: 90 } },
    { ...D, id: 'ang', dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, p3: { x: 30, y: 40 }, textPos: { x: 40, y: 15 } },
    { ...D, id: 'ordx', dimType: 'ordinate', ordinateAxis: 'x', p1: { x: 100, y: 0 }, p2: { x: 100, y: -40 }, textPos: { x: 100, y: -40 } },
    { ...D, id: 'ordy', dimType: 'ordinate', ordinateAxis: 'y', p1: { x: 100, y: 40 }, p2: { x: 140, y: 40 }, textPos: { x: 140, y: 40 } },
    { ...D, id: 'ovr', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 120 }, p2: { x: 60, y: 120 }, textPos: { x: 30, y: 135 }, textOverride: '<> MAX' },
    { ...D, id: 'sty', dimType: 'aligned', styleName: 'ARCH-TICK', p1: { x: 300, y: 0 }, p2: { x: 400, y: 0 }, textPos: { x: 350, y: 20 } },
    { ...D, id: 'tol', dimType: 'linear', linearDir: 'horizontal', styleName: 'MECH-TOL', p1: { x: 300, y: 50 }, p2: { x: 360, y: 50 }, textPos: { x: 330, y: 70 } },
    { ...D, id: 'ovs', dimType: 'linear', linearDir: 'horizontal', dimScale: 2, styleOverrides: { textHeight: 5, precision: 1 },
      p1: { x: 300, y: 120 }, p2: { x: 375.25, y: 120 }, textPos: { x: 330, y: 140 } },
    { ...D, id: 'col', dimType: 'linear', linearDir: 'horizontal', layer: '0', color: '#ff0000', p1: { x: 0, y: 200 }, p2: { x: 42.5, y: 200 }, textPos: { x: 20, y: 215 } },
  ] as CadEntity[];
  return doc;
}

const R = (n: number) => Math.round(n * 1e6) / 1e6;
const pt = (p?: { x: number; y: number }) => (p ? `${R(p.x)},${R(p.y)}` : '-');
function facit(doc: CadDocument, list: readonly CadEntity[] = doc.entities) {
  return list.filter((e): e is DimensionEntity => e.type === 'dimension').map(e => {
    const g = computeDimensionGeometry(e, doc);
    return {
      kind: e.dimType, value: R(g.value), label: g.label, text: pt(g.textPoint), line: pt(g.dimLineStart) + '>' + pt(g.dimLineEnd),
      style: e.styleName ?? doc.dimStyle.name, layer: e.layer, color: e.color, over: e.textOverride ?? '',
    };
  });
}

describe('DWG R2000 native dimensions', () => {
  it('writes every editable dimension kind as a DIMENSION and reads it back unchanged (facit)', async () => {
    const doc = facitDoc();
    const report = writeDwgR2000WithReport(doc);
    expect(report.simplified).toEqual({});
    expect(report.skipped).toBe(0);
    const back = (await parseDwg(report.bytes, 'Facit.dwg')).doc;
    expect(facit(back)).toEqual(facit(doc));
    expect(facit(doc).map(f => f.label)).toEqual([
      '100.00', '40.00', '89.28', '50.00', 'R25.00', 'Ø50.00', '53.13°', 'X=100.00', 'Y=40.00', '60.00 MAX',
      '100.00', '60.000 ±0.050', '75.3', '42.50',
    ]);
    // Only the dimensions: the *D geometry blocks are not imported as extra objects.
    expect(back.entities).toHaveLength(14);
    expect(Object.keys(back.blocks).some(name => name.toUpperCase().startsWith('*D'))).toBe(false);
  });

  it('keeps the origin and turned axes of an ordinate (def_pt, horiz_dir)', async () => {
    const doc = createBlankDocument('Ordinate');
    const D = { ...makeBaseProps(doc), layer: 'DIMENSIONS', type: 'dimension', dimType: 'ordinate' } as const;
    const frame = { ordinateOrigin: { x: 50, y: 20 }, ordinateRotation: Math.PI / 6 };
    doc.entities = [
      { ...D, id: 'ox', ...frame, ordinateAxis: 'x', p1: { x: 100, y: 60 }, p2: { x: 90, y: 20 }, textPos: { x: 90, y: 20 } },
      { ...D, id: 'oy', ...frame, ordinateAxis: 'y', p1: { x: 100, y: 60 }, p2: { x: 140, y: 80 }, textPos: { x: 140, y: 80 } },
      { ...D, id: 'oo', ordinateOrigin: { x: -10, y: 5 }, ordinateAxis: 'x', p1: { x: 30, y: 0 }, p2: { x: 30, y: -30 }, textPos: { x: 30, y: -30 } },
    ] as CadEntity[];
    const report = writeDwgR2000WithReport(doc);
    expect(report.simplified).toEqual({});
    const back = (await parseDwg(report.bytes, 'Ordinate.dwg')).doc;
    expect(facit(back)).toEqual(facit(doc));
    expect(facit(doc).map(f => f.label)).toEqual(['X=63.30', 'Y=9.64', 'X=40.00']);
    const dims = back.entities as DimensionEntity[];
    expect(dims.map(d => [d.ordinateAxis, pt(d.ordinateOrigin), R(d.ordinateRotation ?? 0)])).toEqual([
      ['x', '50,20', R(Math.PI / 6)], ['y', '50,20', R(Math.PI / 6)], ['x', '-10,5', 0],
    ]);
  });

  it('keeps dimensions inside a block and on a layout', async () => {
    const doc = createBlankDocument('Blocks');
    const b = makeBaseProps(doc);
    const dim = (id: string, y: number) => ({ ...b, id, type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y }, p2: { x: 25, y }, textPos: { x: 12, y: y - 8 } }) as CadEntity;
    doc.blocks.PLATE = { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [dim('inBlock', 0)] };
    doc.entities = [{ ...b, id: 'ins', type: 'insert', blockName: 'PLATE', position: { x: 50, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
    doc.layouts[0].paperEntities = [dim('onSheet', 100)];
    const report = writeDwgR2000WithReport(doc);
    expect(report.simplified).toEqual({});
    const back = (await parseDwg(report.bytes, 'Blocks.dwg')).doc;
    expect(facit(back, back.blocks.PLATE?.entities ?? [])).toEqual(facit(doc, doc.blocks.PLATE.entities));
    const sheet = back.layouts.flatMap(l => l.paperEntities ?? []);
    expect(facit(back, sheet)).toEqual(facit(doc, doc.layouts[0].paperEntities));
  });

  it('still counts the dimensions DWG has no field for, and writes them as lines', () => {
    const doc = createBlankDocument();
    const b = makeBaseProps(doc);
    doc.entities = [
      { ...b, id: 'arc', type: 'dimension', dimType: 'arcLength', p1: { x: 0, y: 0 }, p2: { x: 25, y: 0 }, p3: { x: 0, y: 25 }, textPos: { x: 30, y: 30 } },
      { ...b, id: 'brk', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 },
        textPos: { x: 25, y: -10 }, breaks: [{ x: 10, y: -10 }] },
      { ...b, id: 'jog', type: 'dimension', dimType: 'radius', p1: { x: 100, y: 0 }, p2: { x: 125, y: 0 },
        textPos: { x: 140, y: 20 }, jogPoint: { x: 130, y: 10 } },
      { ...b, id: 'ins', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 50 }, p2: { x: 50, y: 50 },
        textPos: { x: 25, y: 60 }, inspection: { shape: 'round', label: 'A', rate: '100%' } },
    ] as CadEntity[];
    // Each kind is named, so the save notice can say which dimensions lose their editability.
    expect(writeDwgR2000WithReport(doc).simplified).toEqual({
      arcLengthDimension: 1, brokenDimension: 1, joggedDimension: 1, inspectionDimension: 1,
    });
  });
});
