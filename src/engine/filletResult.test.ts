import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { handleCommandPoint, startCommand } from './commandRunner';

it.each([
  { radius: 0, removed: 0 },
  { radius: 0, removed: 2 },
  { radius: 1e-8, removed: 0 },
  { radius: 25, removed: 0 },
  { radius: 25, removed: 1 },
])('reports the two-line FILLET result at R=$radius with $removed constraints removed', ({ radius, removed }) => {
  const doc = createBlankDocument();
  doc.settings.filletRadius = radius;
  doc.entities = [
    { ...makeBaseProps(doc), type: 'line', p1: { x: 500, y: 150 }, p2: { x: 600, y: 150 } },
    { ...makeBaseProps(doc), type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 120 } },
  ];
  doc.constraints = doc.entities.slice(0, removed).map(({ id }) => ({
    id: `length-${id}`, category: 'dimensional', kind: 'distance', entityIds: [id], targetValue: 100,
  }));

  const start = startCommand('FILLET', doc, new Set()).nextState!;
  const first = handleCommandPoint(start, { x: 535, y: 150 }, doc, 0.1);
  const result = handleCommandPoint(first.nextState!, { x: 630, y: 60 }, doc, 0.1);
  const updated = result.docPatch!(doc);
  expect(updated.constraints).toHaveLength(0);
  if (removed) expect(result.outcome).toMatchObject({ tone: 'warn', persistent: true, summary: expect.stringMatching(/Undo/) });
  const arc = updated.entities.find(e => e.type === 'arc');
  const suffix = removed ? ` (removed ${removed} invalidated constraint(s))` : '';
  if (radius === 25) {
    expect(arc?.filletMemory?.corner).toEqual({ x: 630, y: 150 });
    expect(result.logs).toEqual([`FILLET: Applied radius 25${suffix}. Use RESTORECORNER to restore the sharp corner.`]);
  } else {
    expect(arc).toBeUndefined();
    expect(result.logs).toEqual([`FILLET: Sharp corner created${suffix}.`]);
  }
});
