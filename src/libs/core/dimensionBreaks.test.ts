import { describe, expect, it } from 'vitest';
import { closestPointOnSegment, dist, type Point2D } from '@geom/index';
import { createBlankDocument, computeDimensionGeometry, type CadDocument, type DimensionEntity } from './index';
import { breakDimensionsAtCrossings, dimensionStrokeSegments } from './dimensionBreaks';
import { exportDocumentToSvg } from '../export/svgExporter';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const horizontal = (id = 'horizontal'): DimensionEntity => ({ ...base, id, type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -10 } });
const vertical = (id = 'vertical'): DimensionEntity => ({ ...base, id, type: 'dimension', dimType: 'linear', linearDir: 'vertical', p1: { x: 0, y: -50 }, p2: { x: 0, y: 50 }, textPos: { x: 50, y: 0 } });
const minStrokeDistance = (point: Point2D, strokes: Array<[Point2D, Point2D]>) => Math.min(...strokes.map(([p1, p2]) => closestPointOnSegment(point, p1, p2).dist));

function broken(doc: CadDocument, id: string): DimensionEntity {
  return doc.entities.find((e) => e.id === id) as DimensionEntity;
}

describe('automatic dimension crossings and physical stroke gaps', () => {
  it('finds circular and angled crossings, preserving measured geometry and existing manual gaps', () => {
    const doc = createBlankDocument();
    const dim = { ...horizontal(), breaks: [{ x: 20, y: -10 }] };
    doc.entities = [dim,
      { ...base, id: 'circle', type: 'circle', center: { x: 50, y: -10 }, radius: 5 },
      { ...base, id: 'diagonal', type: 'line', p1: { x: 70, y: -20 }, p2: { x: 90, y: 0 } },
    ];
    const result = breakDimensionsAtCrossings(doc);
    const after = broken(result.doc, dim.id);
    expect(result.addedCount).toBe(3);
    expect(after.breaks).toHaveLength(4);
    for (const point of [{ x: 20, y: -10 }, { x: 45, y: -10 }, { x: 55, y: -10 }, { x: 80, y: -10 }]) {
      expect(after.breaks!.some((p) => dist(p, point) < 1e-8)).toBe(true);
    }
    expect(after.p1).toBe(dim.p1);
    expect(after.p2).toBe(dim.p2);
    expect(after.textPos).toBe(dim.textPos);
    expect(computeDimensionGeometry(after, result.doc).label).toBe(computeDimensionGeometry(dim, doc).label);
    expect(breakDimensionsAtCrossings(result.doc)).toEqual({ doc: result.doc, addedCount: 0, dimensionIds: [] });
  });

  it('breaks one of two crossing dimension lines and lets explicit selection choose the target', () => {
    const doc = createBlankDocument();
    doc.entities = [horizontal('z'), vertical('a')];
    const both = breakDimensionsAtCrossings(doc);
    expect(broken(both.doc, 'a').breaks).toEqual([{ x: 50, y: -10 }]);
    expect(broken(both.doc, 'z').breaks).toBeUndefined();
    const selected = breakDimensionsAtCrossings(doc, new Set(['z']));
    expect(broken(selected.doc, 'z').breaks).toEqual([{ x: 50, y: -10 }]);
    expect(broken(selected.doc, 'a')).toBe(doc.entities[1]);
  });

  it('cuts the main dimension stroke at another dimension’s extension, without removing that extension', () => {
    const doc = createBlankDocument();
    doc.entities = [horizontal(), { ...horizontal('inner'), p1: { x: 20, y: 20 }, p2: { x: 80, y: 20 }, textPos: { x: 50, y: -20 } }];
    const result = breakDimensionsAtCrossings(doc, new Set(['horizontal']));
    const after = broken(result.doc, 'horizontal');
    expect(after.breaks).toEqual([{ x: 20, y: -10 }, { x: 80, y: -10 }]);
    const strokes = dimensionStrokeSegments(after, computeDimensionGeometry(after, result.doc), result.doc);
    expect(minStrokeDistance({ x: 20, y: -10 }, strokes)).toBeGreaterThan(0.5);
    expect(minStrokeDistance({ x: 80, y: -10 }, strokes)).toBeGreaterThan(0.5);
    expect(result.doc.entities[1]).toBe(doc.entities[1]);
  });

  it('keeps hidden obstacles out and excludes locked dimensions as targets', () => {
    const doc = createBlankDocument();
    doc.layers.push({ name: 'LOCKED', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true });
    doc.entities = [{ ...horizontal(), layer: 'LOCKED' },
      { ...base, id: 'crossing', type: 'line', p1: { x: 25, y: -20 }, p2: { x: 25, y: 20 } },
      { ...horizontal('hidden'), visible: false },
    ];
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc);
    doc.entities = [horizontal(), { ...doc.entities[1], visible: false }];
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc);
  });

  it('breaks the unlocked dimension when it crosses a locked dimension line', () => {
    const doc = createBlankDocument();
    doc.layers.push({ name: 'LOCKED', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true });
    doc.entities = [horizontal('z'), { ...vertical('a'), layer: 'LOCKED' }];
    const result = breakDimensionsAtCrossings(doc);
    expect(broken(result.doc, 'z').breaks).toEqual([{ x: 50, y: -10 }]);
    expect(result.doc.entities[1]).toBe(doc.entities[1]);
  });

  it('creates a true empty gap on the closest extension stroke, retaining the other strokes', () => {
    const doc = createBlankDocument();
    const dim = { ...horizontal(), breaks: [{ x: 0, y: -8 }] };
    const g = computeDimensionGeometry(dim, doc);
    const strokes = dimensionStrokeSegments(dim, g, doc);
    expect(minStrokeDistance({ x: 0, y: -8 }, strokes)).toBeGreaterThan(0.5);
    expect(minStrokeDistance({ x: 50, y: -10 }, strokes)).toBe(0);
    expect(minStrokeDistance({ x: 100, y: -5 }, strokes)).toBe(0);
    const originalLength = dist(g.dimLineStart, g.dimLineEnd) + dist(g.ext1Start!, g.ext1End!) + dist(g.ext2Start!, g.ext2End!);
    const remaining = strokes.reduce((sum, [a, b]) => sum + dist(a, b), 0);
    expect(originalLength - remaining).toBeCloseTo(doc.dimStyle.arrowSize * 0.75, 8);
  });

  it('finds and cuts an angular dimension arc at a straight crossing', () => {
    const doc = createBlankDocument();
    const dim: DimensionEntity = { ...base, id: 'angle', type: 'dimension', dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, p3: { x: 0, y: 10 }, textPos: { x: 10, y: 10 } };
    doc.entities = [dim, { ...base, id: 'crossing', type: 'line', p1: { x: 10, y: 5 }, p2: { x: 10, y: 20 } }];
    const result = breakDimensionsAtCrossings(doc);
    const after = broken(result.doc, 'angle');
    expect(result.addedCount).toBe(1);
    expect(after.breaks![0].x).toBeCloseTo(10);
    expect(after.breaks![0].y).toBeCloseTo(10);
    const strokes = dimensionStrokeSegments(after, computeDimensionGeometry(after, result.doc), result.doc);
    expect(minStrokeDistance({ x: 10, y: 10 }, strokes)).toBeGreaterThan(0.5);
    expect(strokes.flat().every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it('exports split SVG strokes while leaving crossing geometry intact', () => {
    const doc = createBlankDocument();
    doc.entities = [{ ...horizontal(), breaks: [{ x: 25, y: -10 }] }, { ...base, id: 'crossing', type: 'line', p1: { x: 25, y: -20 }, p2: { x: 25, y: 20 } }];
    const svg = exportDocumentToSvg(doc, { background: false });
    const horizontalLines = [...svg.matchAll(/<line x1="([^"]+)" y1="10" x2="([^"]+)" y2="10"/g)];
    expect(horizontalLines).toHaveLength(2);
    const ranges = horizontalLines.map((m) => [Number(m[1]), Number(m[2])]);
    expect(ranges.every(([x1, x2]) => !(x1 <= 25 && x2 >= 25))).toBe(true);
    expect(svg).toContain('<line x1="25" y1="20" x2="25" y2="-20"');
    expect(svg).not.toContain('<mask');
  });
});
