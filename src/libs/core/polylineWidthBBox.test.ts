import { describe, expect, it } from 'vitest';
import { createBlankDocument, documentBBox, entityBBox, makeBaseProps, type PolylineEntity } from '@core/index';

// tegn-pline-ellipse-01, User Test r1: Zoom Extents cut off the wide head of an arrow drawn with PLINE Width,
// because the extents only counted one shared width and not the start and end width of each segment.

const arrow = (): PolylineEntity => ({
  ...makeBaseProps(createBlankDocument()),
  id: 'arrow',
  type: 'polyline',
  closed: false,
  vertices: [
    { x: 100, y: 0, startWidth: 10, endWidth: 10 },
    { x: 140, y: 0, startWidth: 30, endWidth: 0 },
    { x: 160, y: 0 },
  ],
});

describe('extents of a polyline with segment widths', () => {
  it('include half the widest segment on every side', () => {
    const doc = createBlankDocument();
    const box = entityBBox(arrow(), doc);
    expect(box.minY).toBeCloseTo(-15, 9);
    expect(box.maxY).toBeCloseTo(15, 9);
    expect(box.minX).toBeCloseTo(85, 9);
    expect(box.maxX).toBeCloseTo(175, 9);
  });

  it('make Zoom Extents frame the whole arrow head', () => {
    const doc = { ...createBlankDocument(), entities: [arrow()] };
    const box = documentBBox(doc);
    expect(box.minY).toBeLessThanOrEqual(-15);
    expect(box.maxY).toBeGreaterThanOrEqual(15);
  });

  it('keep a polyline with one shared width as before', () => {
    const doc = createBlankDocument();
    const p: PolylineEntity = { ...arrow(), width: 4, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }] };
    expect(entityBBox(p, doc)).toEqual({ minX: -2, minY: -2, maxX: 12, maxY: 2 });
  });
});
