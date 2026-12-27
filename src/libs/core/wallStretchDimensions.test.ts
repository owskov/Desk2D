import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  makeBaseProps,
  stretchEntityMulti,
  type CadDocument,
  type DimensionEntity,
  type MLineEntity,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '../parametric/associative';

/**
 * vaeg-doer-maal-01, point 2: STRETCH of a wall whose dimensions have all their measured points inside the crossing
 * window moves the dimension line and the value with them, so they keep their distance to the wall. A dimension that
 * is only stretched in its length keeps its dimension line.
 */

const P = (p: Point2D) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000];

/** A 4000 x 3000 room drawn as one closed 150 mm wall (centre line), outer faces -75..4075 x -75..3075. */
function room(): CadDocument {
  const doc = createBlankDocument('room', 'mm');
  doc.entities.push({
    ...makeBaseProps(doc),
    id: 'wall',
    type: 'mline',
    points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],
    width: 150,
    justification: 'zero',
    closed: true,
    caps: true,
  } as MLineEntity);
  return doc;
}

function dimLinear(doc: CadDocument, a: Point2D, b: Point2D, place: Point2D): { doc: CadDocument; id: string } {
  let st = startCommand('DIMLINEAR', doc, new Set()).nextState!;
  st = handleCommandPoint(st, a, doc, 1).nextState!;
  st = handleCommandPoint(st, b, doc, 1).nextState!;
  const next = handleCommandPoint(st, place, doc, 1).docPatch!(doc);
  return { doc: next, id: next.entities.at(-1)!.id };
}

function dimAligned(doc: CadDocument, a: Point2D, b: Point2D, place: Point2D): { doc: CadDocument; id: string } {
  let st = startCommand('DIMALIGNED', doc, new Set()).nextState!;
  st = handleCommandPoint(st, a, doc, 1).nextState!;
  st = handleCommandPoint(st, b, doc, 1).nextState!;
  const next = handleCommandPoint(st, place, doc, 1).docPatch!(doc);
  return { doc: next, id: next.entities.at(-1)!.id };
}

function stretch(doc: CadDocument, c1: Point2D, c2: Point2D, base: Point2D, to: Point2D): CadDocument {
  let st = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st, c1, doc, 1).nextState!;
  st = handleCommandPoint(st, c2, doc, 1).nextState!;
  st = handleCommandPoint(st, base, doc, 1).nextState!;
  const res = handleCommandPoint(st, to, doc, 1);
  expect(res.pushUndo).toBe(true);
  return syncAssociativeDimensions(repairDimensionVertexRefs(doc, res.docPatch!(doc)));
}

const dimOf = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as DimensionEntity;
const geo = (doc: CadDocument, id: string) => computeDimensionGeometry(dimOf(doc, id), doc);
const val = (doc: CadDocument, id: string) => parseFloat(geo(doc, id).label);

describe('STRETCH of a wall moves the dimension line with its dimension (vaeg-doer-maal-01)', () => {
  it('a vertical dimension whose two points are in the window keeps its distance to the wall', () => {
    let doc = room();
    const v = dimLinear(doc, { x: -75, y: -75 }, { x: -75, y: 3075 }, { x: -600, y: 1500 });
    doc = v.doc;
    const before = geo(doc, v.id);
    expect(parseFloat(before.label)).toBe(3150);
    // Window over the left wall and the dimension's points, not over its dimension line (as in finde-ux fund 4).
    const after = stretch(doc, { x: -150, y: -200 }, { x: 100, y: 3200 }, { x: 0, y: 0 }, { x: -500, y: 0 });
    const g = geo(after, v.id);
    expect(parseFloat(g.label)).toBe(3150);
    expect(P(g.dimLineStart)).toEqual([before.dimLineStart.x - 500, before.dimLineStart.y].map((n) => Math.round(n * 1000) / 1000));
    expect(P(dimOf(after, v.id).textPos)).toEqual([-1100, 1500]);
    // The dimension line stays outside the wall (outer face now at x = -575).
    expect(g.dimLineStart.x).toBeLessThan(-575 - 100);
  });

  it('a horizontal dimension stretched only in its length keeps its dimension line', () => {
    let doc = room();
    const h = dimLinear(doc, { x: -75, y: -75 }, { x: 4075, y: -75 }, { x: 2000, y: -600 });
    doc = h.doc;
    const before = geo(doc, h.id);
    expect(parseFloat(before.label)).toBe(4150);
    const after = stretch(doc, { x: -150, y: -200 }, { x: 100, y: 3200 }, { x: 0, y: 0 }, { x: -500, y: 0 });
    const g = geo(after, h.id);
    expect(parseFloat(g.label)).toBe(4650);
    expect(g.dimLineStart.y).toBeCloseTo(before.dimLineStart.y, 6);
    expect(g.dimLineEnd.y).toBeCloseTo(before.dimLineEnd.y, 6);
    expect(dimOf(after, h.id).textPos.y).toBeCloseTo(-600, 6);
  });

  it('a horizontal dimension whose two points are in the window follows a stretch across the wall', () => {
    let doc = room();
    const h = dimLinear(doc, { x: -75, y: -75 }, { x: 4075, y: -75 }, { x: 2000, y: -600 });
    doc = h.doc;
    // Pull the bottom wall 400 down: both points of the 4150 are in the window, its line is not.
    const after = stretch(doc, { x: -200, y: -150 }, { x: 4200, y: 100 }, { x: 0, y: 0 }, { x: 0, y: -400 });
    const g = geo(after, h.id);
    expect(parseFloat(g.label)).toBe(4150);
    expect(dimOf(after, h.id).textPos.y).toBeCloseTo(-1000, 6);
    expect(g.dimLineStart.y).toBeCloseTo(-1000, 6);
  });

  it('an aligned (sloped) dimension whose two points are in the windows keeps its offset', () => {
    const doc = room();
    const a = dimAligned(doc, { x: 0, y: 0 }, { x: 4000, y: 3000 }, { x: 1700, y: 1900 });
    const dim = dimOf(a.doc, a.id);
    const before = computeDimensionGeometry(dim, a.doc);
    // MSTRETCH-style: one window around each end point, the dimension line in neither.
    const boxes = [{ minX: -10, minY: -10, maxX: 10, maxY: 10 }, { minX: 3990, minY: 2990, maxX: 4010, maxY: 3010 }];
    const moved = stretchEntityMulti(dim, boxes, { x: 300, y: -200 });
    const g = computeDimensionGeometry(moved, a.doc);
    expect(parseFloat(g.label)).toBe(parseFloat(before.label));
    expect(P(g.dimLineStart)).toEqual(P({ x: before.dimLineStart.x + 300, y: before.dimLineStart.y - 200 }));
    expect(P(g.dimLineEnd)).toEqual(P({ x: before.dimLineEnd.x + 300, y: before.dimLineEnd.y - 200 }));
    // Only one end in a window: the sloped dimension grows, its line stays parallel at the same distance.
    const one = computeDimensionGeometry(stretchEntityMulti(dim, [boxes[1]], { x: 400, y: 300 }), a.doc);
    expect(parseFloat(one.label)).toBe(5500);
    expect(P(one.dimLineStart)).toEqual(P(before.dimLineStart));
  });

  it('a chain of dimensions along the wall follows the wall, each part only in what it measures', () => {
    let doc = room();
    const d1 = dimLinear(doc, { x: -75, y: -75 }, { x: 1000, y: -75 }, { x: 500, y: -600 });
    doc = d1.doc;
    let st = startCommand('DIMCONTINUE', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 2500, y: -75 }, doc, 1).docPatch!(doc);
    const d2 = doc.entities.at(-1)!.id;
    st = startCommand('DIMCONTINUE', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 4075, y: -75 }, doc, 1).docPatch!(doc);
    const d3 = doc.entities.at(-1)!.id;
    expect([val(doc, d1.id), val(doc, d2), val(doc, d3)]).toEqual([1075, 1500, 1575]);
    // The whole bottom wall moves 400 down with the chain points; the chain line comes along.
    const down = stretch(doc, { x: -200, y: -150 }, { x: 4200, y: 100 }, { x: 0, y: 0 }, { x: 0, y: -400 });
    for (const id of [d1.id, d2, d3]) expect(geo(down, id).dimLineStart.y).toBeCloseTo(-1000, 6);
    expect([val(down, d1.id), val(down, d2), val(down, d3)]).toEqual([1075, 1500, 1575]);
    // Only the right wall moves 500 to the right: the last part grows, the chain line stays where it was.
    const right = stretch(doc, { x: 3900, y: -200 }, { x: 4200, y: 3200 }, { x: 0, y: 0 }, { x: 500, y: 0 });
    expect([val(right, d1.id), val(right, d2), val(right, d3)]).toEqual([1075, 1500, 2075]);
    for (const id of [d1.id, d2, d3]) expect(geo(right, id).dimLineStart.y).toBeCloseTo(-600, 6);
  });

  it('a vertical dimension that is only stretched sideways at one end keeps measuring vertically', () => {
    let doc = room();
    const v = dimLinear(doc, { x: -75, y: -75 }, { x: -75, y: 3075 }, { x: -600, y: 1500 });
    doc = v.doc;
    // Only the top-left corner area is in the window: one point moves 500 to the left.
    const after = stretch(doc, { x: -150, y: 2900 }, { x: 100, y: 3200 }, { x: 0, y: 0 }, { x: -500, y: 0 });
    const g = geo(after, v.id);
    expect(parseFloat(g.label)).toBe(3150);
    expect(dimOf(after, v.id).textPos.x).toBeCloseTo(-600, 6);
  });

  it('an older automatic linear dimension does not turn to the other axis when one end is pulled sideways', () => {
    const doc = room();
    const dim = {
      ...makeBaseProps(doc), id: 'auto', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 0, y: 1000 }, textPos: { x: -100, y: 1200 },
    } as DimensionEntity;
    expect(parseFloat(computeDimensionGeometry(dim, doc).label)).toBe(1000);
    const moved = stretchEntityMulti(dim, [{ minX: -10, minY: 990, maxX: 10, maxY: 1010 }], { x: -500, y: 0 });
    expect(parseFloat(computeDimensionGeometry(moved, doc).label)).toBe(1000);
    expect(P(moved.textPos)).toEqual([-100, 1200]);
  });
});
