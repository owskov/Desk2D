import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CircleEntity, type PolylineEntity } from '@core/index';
import { pt } from '@geom/index';
import { extractNestableParts } from './nestingEngine';
import { buildCompositeNestDocument } from './nestingBatch';

function addPlateWithHole(doc: CadDocument, ox: number): [string, string] {
  const plate: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [pt(ox, 0), pt(ox + 200, 0), pt(ox + 200, 120), pt(ox, 120)],
  };
  const hole: CircleEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'circle',
    center: pt(ox + 100, 60),
    radius: 20,
  };
  doc.entities.push(plate, hole);
  return [plate.id, hole.id];
}

describe('A.2 · Detached hole detection when Keep holes with part is off', () => {
  it('reports detachedHoleCount = 2 when groupHoles is false on 2 plates with Ø40 holes', () => {
    const doc = createBlankDocument('plader-med-huller', 'mm');
    const [p1, h1] = addPlateWithHole(doc, 0);
    const [p2, h2] = addPlateWithHole(doc, 300);
    const ids = [p1, h1, p2, h2];

    const grouped = extractNestableParts(doc, ids, { groupHoles: true });
    expect(grouped.parts).toHaveLength(2);
    expect(grouped.detachedHoleCount).toBe(0);
    for (const p of grouped.parts) {
      expect(p.holes).toHaveLength(1);
      expect(p.netArea).toBeCloseTo(24000 - Math.PI * 400, 2);
    }

    const detached = extractNestableParts(doc, ids, { groupHoles: false });
    expect(detached.parts).toHaveLength(4);
    expect(detached.parts.every((p) => p.holes.length === 0)).toBe(true);
    expect(detached.detachedHoleCount).toBe(2);

    const comp = buildCompositeNestDocument(doc, ids, true, [], { groupHoles: false });
    expect(comp.detachedHoleCount).toBe(2);
  });

  it('reports detachedHoleCount = 0 when plates have no interior holes', () => {
    const doc = createBlankDocument('plain-plates', 'mm');
    const plate: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(200, 0), pt(200, 120), pt(0, 120)],
    };
    doc.entities.push(plate);
    const res = extractNestableParts(doc, [plate.id], { groupHoles: false });
    expect(res.parts).toHaveLength(1);
    expect(res.detachedHoleCount).toBe(0);
  });
});
