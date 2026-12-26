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

  it('finds an internal polyline node crossing, but does not break a free line endpoint touch', () => {
    const doc = createBlankDocument();
    doc.entities = [horizontal(), { ...base, id: 'polyline', type: 'polyline', closed: false,
      vertices: [{ x: 25, y: -20 }, { x: 25, y: -10 }, { x: 25, y: 0 }] }];
    const result = breakDimensionsAtCrossings(doc);
    expect(result.addedCount).toBe(1);
    expect(broken(result.doc, 'horizontal').breaks).toEqual([{ x: 25, y: -10 }]);
    doc.entities = [horizontal(), { ...base, id: 'free-line', type: 'line', p1: { x: 25, y: -20 }, p2: { x: 25, y: -10 } }];
    expect(breakDimensionsAtCrossings(doc)).toEqual({ doc, addedCount: 0, dimensionIds: [] });
  });

  it('finds both intersections at ellipse tessellation nodes', () => {
    const doc = createBlankDocument();
    doc.entities = [horizontal(), { ...base, id: 'ellipse', type: 'ellipse', center: { x: 50, y: -10 }, rx: 5, ry: 10, rotation: 0 }];
    const result = breakDimensionsAtCrossings(doc);
    const gaps = broken(result.doc, 'horizontal').breaks!;
    expect(result.addedCount).toBe(2);
    expect(gaps).toHaveLength(2);
    for (const point of [{ x: 45, y: -10 }, { x: 55, y: -10 }]) {
      expect(gaps.some((p) => dist(p, point) < 1e-6)).toBe(true);
    }
  });

  it.each([undefined, new Set(['horizontal'])])('also automatically breaks the target’s own extension line (selection %s)', (selection) => {
    const doc = createBlankDocument();
    doc.entities = [horizontal(), { ...base, id: 'crossing', type: 'line', p1: { x: -5, y: -5 }, p2: { x: 5, y: -5 } }];
    const result = breakDimensionsAtCrossings(doc, selection);
    const dim = broken(result.doc, 'horizontal');
    expect(result.addedCount).toBe(1);
    expect(dim.breaks).toEqual([{ x: 0, y: -5 }]);
    const strokes = dimensionStrokeSegments(dim, computeDimensionGeometry(dim, result.doc), result.doc);
    expect(minStrokeDistance({ x: 0, y: -5 }, strokes)).toBeGreaterThan(0.5);
    expect(minStrokeDistance({ x: 50, y: -10 }, strokes)).toBe(0);
    expect(result.doc.entities[1]).toBe(doc.entities[1]);
  });

  it.each([{ x: 50, y: 0 }, { x: 50, y: -1e-8 }])('keeps an angular start break %s inside its original quarter arc', (point) => {
    const doc = createBlankDocument();
    const dim: DimensionEntity = { ...base, id: 'angle-start', type: 'dimension', dimType: 'angular',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, p3: { x: 0, y: 100 }, textPos: { x: 50, y: 0 }, breaks: [point] };
    const g = computeDimensionGeometry(dim, doc);
    const strokes = dimensionStrokeSegments(dim, g, doc);
    const originalLength = Math.PI * 50 / 2 + dist(g.ext1Start!, g.ext1End!) + dist(g.ext2Start!, g.ext2End!);
    const remaining = strokes.reduce((sum, [a, b]) => sum + dist(a, b), 0);
    expect(strokes.length).toBeLessThan(50);
    expect(remaining).toBeLessThan(originalLength);
    const gap = doc.dimStyle.arrowSize * doc.dimStyle.scale * 0.75;
    // At the shared arc/extension start both incident strokes may be shortened.
    expect(remaining).toBeGreaterThan(originalLength - 2 * gap - 0.1);
    for (const p of strokes.flat()) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(-1e-6);
      expect(p.y).toBeGreaterThanOrEqual(-1e-6);
      const arcDistance = Math.abs(Math.hypot(p.x, p.y) - 50);
      const extDistance = Math.min(closestPointOnSegment(p, g.ext1Start!, g.ext1End!).dist, closestPointOnSegment(p, g.ext2Start!, g.ext2End!).dist);
      expect(Math.min(arcDistance, extDistance)).toBeLessThan(1e-6);
    }
  });

  it('breaks a jogged radius crossing only once and honors an explicit other target', () => {
    const doc = createBlankDocument();
    const jogged: DimensionEntity = { ...base, id: 'a', type: 'dimension', dimType: 'jogged',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, jogPoint: { x: 20, y: 30 }, textPos: { x: 60, y: 10 } };
    const upright: DimensionEntity = { ...vertical('z'), p1: { x: 80, y: -20 }, p2: { x: 80, y: 20 }, textPos: { x: 85, y: 0 } };
    doc.entities = [jogged, upright];
    const result = breakDimensionsAtCrossings(doc);
    expect(result.addedCount).toBe(1);
    expect(broken(result.doc, 'a').breaks).toEqual([{ x: 85, y: 0 }]);
    expect(broken(result.doc, 'z').breaks).toBeUndefined();
    const selected = breakDimensionsAtCrossings(doc, new Set(['z']));
    expect(selected.addedCount).toBe(1);
    expect(broken(selected.doc, 'a')).toBe(jogged);
    expect(broken(selected.doc, 'z').breaks).toEqual([{ x: 85, y: 0 }]);
    const manual = { ...doc, entities: [jogged, { ...upright, breaks: [{ x: 85, y: 0 }] }] };
    expect(breakDimensionsAtCrossings(manual)).toEqual({ doc: manual, addedCount: 0, dimensionIds: [] });
    expect(breakDimensionsAtCrossings(manual, new Set(['a'])).addedCount).toBe(0); // Unselected manual gap already resolves the crossing.
  });

  it('prefers the main stroke over an extension regardless of entity order', () => {
    const doc = createBlankDocument();
    const main = horizontal('z');
    const inner: DimensionEntity = { ...horizontal('a'), p1: { x: 20, y: 20 }, p2: { x: 80, y: 20 }, textPos: { x: 50, y: -20 } };
    for (const entities of [[main, inner], [inner, main]]) {
      const result = breakDimensionsAtCrossings({ ...doc, entities });
      expect(result.addedCount).toBe(2);
      expect(broken(result.doc, 'z').breaks).toEqual([{ x: 20, y: -10 }, { x: 80, y: -10 }]);
      expect(broken(result.doc, 'a').breaks).toBeUndefined();
    }
    const withManual = { ...doc, entities: [{ ...main, breaks: [{ x: 50, y: -10 }] }, { ...inner, breaks: [{ x: 20, y: -10 }] }] };
    const result = breakDimensionsAtCrossings(withManual);
    expect(result.addedCount).toBe(1);
    expect(broken(result.doc, 'z').breaks).toEqual([{ x: 50, y: -10 }, { x: 80, y: -10 }]);
    expect(broken(result.doc, 'a').breaks).toEqual([{ x: 20, y: -10 }]);
    expect(breakDimensionsAtCrossings(result.doc).addedCount).toBe(0);
  });

  it('resolves extension/extension crossings deterministically with selection precedence', () => {
    const doc = createBlankDocument();
    const h = horizontal('z');
    const v: DimensionEntity = { ...vertical('a'), p1: { x: -10, y: -5 }, p2: { x: -10, y: 50 }, textPos: { x: 10, y: 20 } };
    for (const entities of [[h, v], [v, h]]) {
      const result = breakDimensionsAtCrossings({ ...doc, entities });
      expect(result.addedCount).toBe(1);
      expect(broken(result.doc, 'a').breaks).toHaveLength(1);
      expect(dist(broken(result.doc, 'a').breaks![0], { x: 0, y: -5 })).toBeLessThan(1e-9);
      expect(broken(result.doc, 'z').breaks).toBeUndefined();
    }
    const selected = breakDimensionsAtCrossings({ ...doc, entities: [h, v] }, new Set(['z']));
    expect(selected.addedCount).toBe(1);
    expect(broken(selected.doc, 'z').breaks).toHaveLength(1);
    expect(dist(broken(selected.doc, 'z').breaks![0], { x: 0, y: -5 })).toBeLessThan(1e-9);
    expect(broken(selected.doc, 'a')).toBe(v);
  });

  it.each([0.25, 1, 3])('uses the rendered gap interval, including off-stroke manual points, at scale %s', (scale) => {
    const doc = createBlankDocument();
    const gap = doc.dimStyle.arrowSize * scale * 0.75;
    const h = horizontal('a');
    const v = { ...vertical('z'), dimScale: scale, breaks: [{ x: 50 + scale * 0.4, y: -10 + gap * 0.25 }] };
    doc.entities = [h, v];
    const crossing = { x: 50, y: -10 };
    expect(minStrokeDistance(crossing, dimensionStrokeSegments(v, computeDimensionGeometry(v, doc), doc))).toBeGreaterThan(gap * 0.2);
    for (const selection of [undefined, new Set(['a']), new Set(['z'])]) {
      const result = breakDimensionsAtCrossings(doc, selection);
      expect(result.doc).toBe(doc);
      expect(result.addedCount).toBe(0);
      expect(minStrokeDistance(crossing, dimensionStrokeSegments(h, computeDimensionGeometry(h, doc), doc))).toBe(0);
    }
    doc.layers.push({ name: 'LOCKED', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true });
    doc.entities = [h, { ...v, layer: 'LOCKED' }];
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc); // A locked neighbour's visible gap still resolves the crossing.
  });

  it('does not suppress a real crossing outside the existing gap interval', () => {
    const doc = createBlankDocument();
    doc.entities = [horizontal('a'), { ...vertical('z'), breaks: [{ x: 50, y: -7 }] }];
    const result = breakDimensionsAtCrossings(doc);
    expect(result.addedCount).toBe(1);
    expect(broken(result.doc, 'a').breaks).toEqual([{ x: 50, y: -10 }]);
    const v = broken(result.doc, 'z');
    expect(minStrokeDistance({ x: 50, y: -10 }, dimensionStrokeSegments(v, computeDimensionGeometry(v, result.doc), result.doc))).toBe(0);
  });

  it('also recognizes its own projected manual gap and a dimension-style scale fallback', () => {
    const doc = createBlankDocument();
    doc.dimStyle = { ...doc.dimStyle, textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4 };
    const h = { ...horizontal(), breaks: [{ x: 25.5, y: -9.7 }] };
    doc.entities = [h, { ...base, id: 'crossing', type: 'line', p1: { x: 25, y: -20 }, p2: { x: 25, y: 0 } }];
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc);
    doc.dimStyle = { ...doc.dimStyle, scale: 2 };
    doc.entities = [horizontal('a'), { ...vertical('z'), breaks: [{ x: 50.5, y: -8 }] }];
    expect(minStrokeDistance({ x: 50, y: -10 }, dimensionStrokeSegments(doc.entities[1] as DimensionEntity, computeDimensionGeometry(doc.entities[1] as DimensionEntity, doc), doc))).toBeGreaterThan(2);
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc);
  });

  it('projects offset manual gaps on arcs and extension lines with the same intervals as rendering', () => {
    const doc = createBlankDocument();
    doc.dimStyle = { ...doc.dimStyle, textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4 };
    const radius = Math.sqrt(200), angle = Math.PI / 4 + 0.025;
    const angular: DimensionEntity = { ...base, id: 'arc', type: 'dimension', dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, p3: { x: 0, y: 10 }, textPos: { x: 10, y: 10 },
      breaks: [{ x: (radius + 0.2) * Math.cos(angle), y: (radius + 0.2) * Math.sin(angle) }] };
    const h = { ...horizontal('h'), p2: { x: 20, y: 0 }, textPos: { x: 10, y: 10 } };
    doc.entities = [angular, h];
    expect(minStrokeDistance({ x: 10, y: 10 }, dimensionStrokeSegments(angular, computeDimensionGeometry(angular, doc), doc))).toBeGreaterThan(1);
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc);
    expect(breakDimensionsAtCrossings(doc, new Set(['h'])).doc).toBe(doc);

    const ext = { ...horizontal('h'), breaks: [{ x: 0.2, y: -4.5 }] };
    const v: DimensionEntity = { ...vertical('v'), p1: { x: -10, y: -5 }, p2: { x: -10, y: 50 }, textPos: { x: 10, y: 20 } };
    doc.entities = [ext, v];
    expect(minStrokeDistance({ x: 0, y: -5 }, dimensionStrokeSegments(ext, computeDimensionGeometry(ext, doc), doc))).toBeGreaterThan(1);
    expect(breakDimensionsAtCrossings(doc).doc).toBe(doc);
    expect(breakDimensionsAtCrossings(doc, new Set(['v'])).doc).toBe(doc);
  });

  it('keeps a sub-micrometre point just before a small-radius arc at the start, not its far end', () => {
    const doc = createBlankDocument();
    const dim: DimensionEntity = { ...base, id: 'small-arc', type: 'dimension', dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, p3: { x: 0, y: 10 }, textPos: { x: 5, y: 0 }, breaks: [{ x: 5, y: -2.5e-7 }] };
    const strokes = dimensionStrokeSegments(dim, computeDimensionGeometry(dim, doc), doc);
    const nearEnd = { x: 5 * Math.cos(Math.PI / 2 - 0.03), y: 5 * Math.sin(Math.PI / 2 - 0.03) };
    expect(minStrokeDistance(nearEnd, strokes)).toBeLessThan(0.01);
  });
});
