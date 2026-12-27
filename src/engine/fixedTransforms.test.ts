import { describe, it, expect } from 'vitest';
import { applyEntityGripMove, updateAssociativeArray, createBlankDocument, makeBaseProps, computeDimensionGeometry, type CadDocument, type DimensionEntity, type LineEntity } from '@core/index';
import type { Point2D } from '@geom/index';
import { buildArrayCreation, type ArrayCreateSpec } from '@core/arrayCreate';
import { applyUnlinkedDimensionLinks, getLastUnlinkedDimEdit } from '@core/unlinkedDimensionGuard';
import { movesPinnedPoint, restoreFixedEntityGeometry, bindDimensionAssociations, syncAssociativeDimensions } from '@parametric/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const p = (x: number, y: number) => ({ x, y });
const origin = p(0, 0);
function plate() {
  const d = createBlankDocument('Plate', 'mm');
  const edge: LineEntity = { ...makeBaseProps(d), type: 'line', id: 'edge', p1: p(10, 20), p2: p(110, 20) };
  d.entities = [edge];
  const dim: DimensionEntity = { ...makeBaseProps(d), id: 'dim', type: 'dimension', dimType: 'linear',
    p1: edge.p1, p2: edge.p2, linearDir: 'horizontal', textPos: p(60, 0) };
  d.entities.push(bindDimensionAssociations(dim, d));
  d.constraints = [{ id: 'lock', category: 'geometric', kind: 'fix', entityIds: ['edge'] }];
  return d;
}

function edit(d: CadDocument, ids: string[], name: string, ...args: (Point2D | string)[]) {
  let res = startCommand(name, d, new Set(ids));
  for (const arg of args) {
    res = typeof arg === 'string' ? handleCommandInput(res.nextState!, arg, d, null, 0.05)
      : handleCommandPoint(res.nextState!, arg, d, 0.05);
  }
  const doc = syncAssociativeDimensions(res.docPatch?.(d) ?? d);
  return { doc, logs: res.logs?.join(' '), label: computeDimensionGeometry(doc.entities[1] as DimensionEntity, doc).value };
}

describe('Fix and attached dimensions', () => {
  it.each([
    { input: 'length', args: ['15'] },
    { input: 'points', args: ['P', p(40, 50), p(40, 65)] },
  ])('SCALE Reference by $input only offers to link the free hole dimension', ({ args }) => {
    const d = plate();
    d.entities.push(
      { ...makeBaseProps(d), type: 'circle', id: 'hole', center: p(30, 45), radius: 8 },
      { ...makeBaseProps(d), type: 'dimension', id: 'offset', dimType: 'linear',
        p1: origin, p2: p(30, 45), linearDir: 'horizontal', textPos: p(15, 80) },
    );
    const { doc, label } = edit(d, ['edge', 'dim', 'hole'], 'SCALE', origin, 'R', p(5, 5), p(15, 5), ...args);
    expect(doc.entities.slice(0, 2)).toEqual(d.entities.slice(0, 2));
    expect(label).toBe(100);
    expect(doc.entities[2]).toMatchObject({ center: p(45, 67.5), radius: 12 });
    expect(doc.entities[3]).toEqual(d.entities[3]);
    const analysis = getLastUnlinkedDimEdit(doc)!;
    expect(analysis.dimIds).toEqual(['offset']);
    const linked = applyUnlinkedDimensionLinks(doc, analysis, syncAssociativeDimensions).doc;
    expect(computeDimensionGeometry(linked.entities[3] as DimensionEntity, linked).value).toBe(45);
    expect(linked.constraints).toEqual(d.constraints);
  });

  it.each([['edge'], ['edge', 'dim']].map(ids => ({ ids })))('keeps the original frame for MIRROR $ids', ({ ids }) => {
    const d = plate();
    const result = edit(d, ids, 'MIRROR', origin, p(50, 50), 'Y');
    expect(result.label).toBe(100);
    expect(result.doc.entities).toEqual(d.entities);
    expect(result.doc.constraints).toEqual(d.constraints);
    expect(result.logs).toContain(String(ids.length));
    expect(result.logs).toContain('Fix');
  });

  it.each([
    { name: 'ROTATE', args: [origin, '90'] },
    { name: 'ALIGN', args: [origin, p(5, 0), p(100, 0), p(5, 100), 'Y'] },
    { name: 'SCALE', args: [origin, '2'] },
    { name: 'MOVE', args: [origin, p(10, 10)] },
    { name: 'STRETCH', args: [p(125, 30), p(5, -5), origin, p(5, 10)] },
  ])('$name leaves the dimension frame and binding on the original', ({ name, args }) => {
    const d = plate();
    const result = edit(d, ['edge', 'dim'], name, ...args);
    expect(result.doc.entities).toEqual(d.entities);
    expect(result.label).toBe(100);
    expect(result.logs).toContain('Fix');
  });

  it('lets a free end turn about a pin but prevents displacing the pin', () => {
    const d = plate();
    d.constraints![0] = { ...d.constraints![0], pointIndices: [0], anchorPoints: [p(10, 20)] };
    const rotated = edit(d, ['edge', 'dim'], 'ROTATE', p(10, 20), '90');
    expect(rotated.label).toBeCloseTo(100);
    expect((rotated.doc.entities[0] as LineEntity).p2.y).toBeCloseTo(120);
    expect(edit(d, ['edge', 'dim'], 'ROTATE', origin, '90').doc.entities).toEqual(d.entities);
    expect(edit(d, ['edge', 'dim'], 'MIRROR', origin, p(1, 1), 'Y').doc.constraints).toEqual(d.constraints);
    expect(edit(d, [], 'STRETCH', p(115, 25), p(105, 15), origin, p(20, 0)).label).toBeCloseTo(120);
  });

  it('only moves free geometry and keeps the fixed end of a shared dimension', () => {
    const d = plate();
    const free: LineEntity = { ...makeBaseProps(d), type: 'line', id: 'free', p1: p(110, 20), p2: p(110, 60) };
    d.entities.push(free);
    (d.entities[1] as DimensionEntity).assocRef2 = { entityId: free.id, pointRole: 'p1' };
    const result = edit(d, ['edge', 'dim', 'free'], 'MOVE', origin, p(20, 0));
    expect(result.label).toBeCloseTo(120);
    expect(result.doc.entities[0]).toEqual(d.entities[0]);
    expect(result.logs).toContain('Displaced 1');
    expect(result.logs).toContain('Fix: 2');
  });

  it.each([{ name: 'COPY', args: [origin, p(50, 50)] }, { name: 'MIRROR', args: [origin, p(1, 1), 'N'] }])(
    '$name leaves the fixed source and attaches the new dimension to its copy', ({ name, args }) => {
      const d = plate();
      const { doc } = edit(d, ['edge', 'dim'], name, ...args);
      expect(doc.entities.slice(0, 2)).toEqual(d.entities);
      expect(doc.entities).toHaveLength(4);
      const dim = doc.entities[3] as DimensionEntity;
      expect(dim.assocRef1?.entityId).toBe(doc.entities[2].id);
      expect(computeDimensionGeometry(dim, doc).value).toBeCloseTo(100);
    });

  it('refuses a grip on a locked end and updates the measurement on the free end', () => {
    const d = plate();
    const edge = d.entities[0];
    const moved = applyEntityGripMove(edge, 'p2', p(130, 20), d);
    expect(restoreFixedEntityGeometry(edge, moved)).toEqual(edge);
    const pins = [{ ...d.constraints![0], pointIndices: [0], anchorPoints: [p(10, 20)] }];
    expect(movesPinnedPoint(pins, moved)).toBe(false);
    expect(movesPinnedPoint(pins, applyEntityGripMove(edge, 'p1', origin, d))).toBe(true);
    const doc = syncAssociativeDimensions({ ...d, constraints: pins, entities: [moved, d.entities[1]] });
    expect(computeDimensionGeometry(doc.entities[1] as DimensionEntity, doc).value).toBe(120);
  });

  const specs: ArrayCreateSpec[] = [
    { kind: 'rect', rows: 1, cols: 3, rowSp: 20, colSp: 150 },
    { kind: 'polar', center: origin, count: 3, fillDeg: 360, rotateItems: true },
    { kind: 'path', pathEntityId: 'path', mode: 'count', value: 3, align: true },
  ];
  it.each(specs)('edits a $kind array from 3 to 4 without moving the fixed source', spec => {
    const d = plate();
    const edge = d.entities[0] as LineEntity;
    d.entities = [edge, { ...edge, id: 'path', p1: p(60, 20), p2: p(510, 20) }];
    const created = buildArrayCreation(d, new Set(['edge']), spec, 'a');
    if ('error' in created) throw new Error(created.error);
    const before = created.docPatch(d);
    before.entities[0] = restoreFixedEntityGeometry(edge, before.entities[0]);
    expect(before.entities.filter(e => e.arrayMeta)).toHaveLength(3);
    const edit = updateAssociativeArray(before, 'a', spec.kind === 'rect' ? { cols: 4 } : { count: 4 });
    expect(edit.error).toBeUndefined();
    const members = edit.doc.entities.filter(e => e.arrayMeta) as LineEntity[];
    expect(members).toHaveLength(4);
    expect(restoreFixedEntityGeometry(edge, members[0])).toEqual(members[0]);
    expect(edit.doc.constraints).toEqual(d.constraints);
    const points = spec.kind === 'polar' ? [edge.p1, p(-20, 10), p(-10, -20), p(20, -10)]
      : [10, 160, 310, 460].map(x => p(x, 20));
    members.forEach((e, i) => {
      expect(e.p1.x).toBeCloseTo(points[i].x);
      expect(e.p1.y).toBeCloseTo(points[i].y);
    });
  });
});
