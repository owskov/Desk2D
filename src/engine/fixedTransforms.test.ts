import { describe, it, expect } from 'vitest';
import { createBlankDocument, makeBaseProps, computeDimensionGeometry, type CadDocument, type DimensionEntity, type LineEntity, type Point2D } from '@core/index';
import { bindDimensionAssociations, syncAssociativeDimensions } from '@parametric/index';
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
  it.each([['edge'], ['edge', 'dim']].map(ids => ({ ids })))('keeps the original frame for MIRROR $ids', ({ ids }) => {
    const d = plate();
    const result = edit(d, ids, 'MIRROR', origin, p(50, 50), 'Y');
    expect(result.label).toBe(100);
    expect(result.doc.entities).toEqual(d.entities);
    expect(result.doc.constraints).toEqual(d.constraints);
    expect(result.logs).toContain(String(ids.length));
    expect(result.logs).toContain('Fix');
  });
});
