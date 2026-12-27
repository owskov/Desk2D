import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, scaleEntity, type PolylineEntity } from '@core/index';
import { pt } from '@geom/index';
import { syncAssociativeDimensions } from '@parametric/index';
import { prepareContourTransfer } from './contourTransfer';

it('transfers a reversed source onto an open contour from the segment map alone', () => {
  const d = createBlankDocument('Corner', 'mm');
  const [a, b, c] = [pt(0, 0), pt(30, 0), pt(30, 25)];
  const bottom = { ...makeBaseProps(d), type: 'line' as const, p1: a, p2: b, groupId: 'side' };
  const wall = { ...makeBaseProps(d), type: 'line' as const, p1: c, p2: b, groupId: 'side',
    url: 'https://example.org/part', cutListMeta: { partName: 'Plate' } };
  d.entities = [bottom, wall, {
    ...makeBaseProps(d), type: 'dimension', dimType: 'aligned', p1: c, p2: b, textPos: pt(38, 12),
    assocRef1: { entityId: wall.id, pointRole: 'p1' }, assocRef2: { entityId: wall.id, pointRole: 'p2' },
  }];
  d.constraints = [{ id: 'height', category: 'dimensional', kind: 'distance', targetValue: 25, entityIds: [wall.id] }];
  const outline: PolylineEntity = { ...makeBaseProps(d), type: 'polyline', vertices: [a, b, c], closed: false };
  const transfer = prepareContourTransfer(d, [{ outline, sourceVertices: [a, b, c], wallStarts: [0, 1],
    spans: [{ id: bottom.id, first: 0, count: 1, forward: true }, { id: wall.id, first: 1, count: 1, forward: false }] }]);
  expect(transfer.lost).toEqual([]);
  const out = transfer.patch(d);
  expect(out.entities[0]).toMatchObject({ groupId: 'side', url: wall.url, cutListMeta: wall.cutListMeta });
  expect(out.constraints?.[0]).toMatchObject({ entityIds: [outline.id], pointIndices: [2, 1] });
  const changed = syncAssociativeDimensions({ ...out, entities: [scaleEntity(out.entities[0], a, 2), out.entities[1]] });
  expect(changed.entities[1]).toMatchObject({ p1: pt(60, 50), p2: pt(60, 0) });
  expect(d.entities).toHaveLength(3);
  expect(d.constraints[0].entityIds).toEqual([wall.id]);
});
