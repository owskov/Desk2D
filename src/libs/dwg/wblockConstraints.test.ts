import { expect, it } from 'vitest';
import { createBlankDocument, createWBlockDocument, makeBaseProps, type LineEntity } from '@core/index';
import { wblockLossCount } from '@core/wblockRules';
import { dwgLossQuestion, parametricLossNote } from '@export/saveNotice';
import { movesPinnedPoint, solveConstraints } from '@parametric/solver';
import { parseDwg } from './reader';
import { writeDwgR2000WithReport } from './r2000Writer';

function frame() {
  const d = createBlankDocument('Frame', 'mm');
  d.entities = [10, 70, 120].map((y, i): LineEntity => ({
    ...makeBaseProps(d), type: 'line', id: 'bar' + i, p1: { x: 10, y }, p2: { x: 110, y },
  }));
  d.parameters = [{ name: 'pitch', expression: '50', value: 50 }, { name: 'length', expression: '2*pitch', value: 100 },
    { name: 'unused', expression: '42', value: 42 }];
  d.constraints = [
    { id: 'fixed', category: 'geometric', kind: 'fix', entityIds: ['bar0'] },
    { id: 'span', category: 'dimensional', kind: 'distance', entityIds: ['bar1'], expression: 'length', targetValue: 100 },
    { id: 'gap', category: 'dimensional', kind: 'distance', entityIds: ['bar0', 'bar1'], pointIndices: [0, 0], targetValue: 60 },
    { id: 'pin', category: 'geometric', kind: 'fix', entityIds: ['bar2'], pointIndices: [0], anchorPoints: [{ x: 10, y: 120 }] },
  ];
  return d;
}

it.each(['selection', 'drawing'])('WBLOCK %s restores complete rules against the reopened objects', async source => {
  const original = frame();
  const doc = source === 'drawing' ? original : createWBlockDocument(original, {
    kind: 'selection', name: 'Bars', entityIds: new Set(['bar0', 'bar1', 'bar2']), basePoint: { x: 10, y: 10 },
  });
  const result = writeDwgR2000WithReport(doc, { wblock: true });
  const back = (await parseDwg(result.bytes)).doc;
  expect(back.constraints).toHaveLength(4);
  expect(result.wblockRulesKept).toBe(4);
  expect(back.constraints!.map(c => c.entityIds)).toEqual([[0], [1], [0, 1], [2]].map(a => a.map(i => back.entities[i].id)));
  expect(back.parameters?.map(v => v.name)).toEqual(['pitch', 'length']);
  expect(back.constraints![3].anchorPoints).toEqual([(back.entities[2] as LineEntity).p1]);
  expect(movesPinnedPoint(back.constraints!, back.entities[2])).toBe(false);
  expect(solveConstraints(back, 0).converged).toBe(true);
  const resized = solveConstraints({ ...back, parameters: [{ name: 'pitch', expression: '65', value: 65 }, back.parameters![1]] });
  const line = resized.doc.entities[1] as LineEntity;
  expect(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y)).toBeCloseTo(130);
  expect(resized.doc.entities[0]).toEqual(back.entities[0]);
});

it('does not save partial constraints, unrelated objects or variables', async () => {
  const d = frame();
  const doc = createWBlockDocument(d, { kind: 'selection', name: 'Bar', entityIds: new Set(['bar0']), basePoint: { x: 0, y: 0 } });
  expect(doc.constraints?.map(c => c.kind)).toEqual(['fix']);
  const result = writeDwgR2000WithReport(doc, { wblock: true });
  const back = (await parseDwg(result.bytes)).doc;
  const lost = wblockLossCount(d, doc, result.wblockRulesKept);
  expect(lost).toBe(1);
  expect(dwgLossQuestion([parametricLossNote(lost, 0)], 'da')?.message).toContain('1 binding');
  expect(back.entities).toHaveLength(1);
  expect(back.parameters ?? []).toHaveLength(0);
  expect(back.constraints?.map(c => c.kind)).toEqual(['fix']);
});

it('reports when metadata does not fit and leaves ordinary DWG unchanged', async () => {
  const d = frame();
  d.constraints = Array.from({ length: 500 }, (_, i) => ({ ...d.constraints![0], id: String(i) }));
  for (const wblock of [true, false]) {
    const result = writeDwgR2000WithReport(d, { wblock });
    expect(result.wblockRulesKept).toBe(0);
    expect((await parseDwg(result.bytes)).doc.constraints ?? []).toHaveLength(0);
  }
});

it('counts unsupported and stale rules as losses and retains valid independent ones', async () => {
  const d = frame();
  d.constraints![2].targetValue = 80;
  d.constraints!.push({ id: 'horizontal', category: 'geometric', kind: 'horizontal', entityIds: ['bar0'] });
  const result = writeDwgR2000WithReport(d, { wblock: true });
  expect(wblockLossCount(d, d, result.wblockRulesKept)).toBe(2);
  expect((await parseDwg(result.bytes)).doc.constraints?.map(c => c.kind)).toEqual(['fix', 'distance', 'fix']);
});
