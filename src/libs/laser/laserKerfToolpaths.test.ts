import { describe, expect, it } from 'vitest';
import { createBlankDocument, entityBBox, makeBaseProps, translateEntity, type CadDocument, type CadEntity } from '@core/index';
import { pt } from '@geom/index';
import { CAM_KERF_LAYER, applyKerfToolpathPlan, planKerfToolpaths } from '../cam/camOps';
import { substituteKerfToolpaths } from '../cam/kerfCutFile';
import { nestParts2D } from '../cam/nestingEngine';
import { prepareAiForLaser, writeAiLaserDxf } from './aiToLaser';

// ailaser-kerfbaner (point 3 of kerf-foraeldet-skaerefil-01): Laser Studio cuts a current kerf toolpath INSTEAD of
// its outline (never both), refuses out-of-date toolpaths, and leaves drawings without toolpaths as they were.
function plate(): CadDocument {
  const d = createBlankDocument('Plate', 'mm');
  const b = makeBaseProps(d);
  d.entities.push(
    { ...b, id: 'P', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)] },
    { ...b, id: 'H', type: 'circle', center: pt(50, 25), radius: 10 },
  );
  return d;
}
const kerfed = (d: CadDocument, ids: string[]) => applyKerfToolpathPlan(d, planKerfToolpaths(d, ids, 3));

const laser = (doc: CadDocument, scope: readonly string[] | null) => {
  const sub = substituteKerfToolpaths(doc, scope);
  return { sub, res: prepareAiForLaser(sub.doc, undefined, sub.scopeIds ? new Set(sub.scopeIds) : null) };
};

/** The cut shapes, measured in the result itself: width × height for closed outlines, radius for circles. */
function shapes(cut: readonly CadEntity[]) {
  const host = createBlankDocument('Bbox', 'mm');
  return cut.map((e) => {
    const b = entityBBox(e, host);
    return e.type === 'circle' ? `r${e.radius.toFixed(3)}` : `${(b.maxX - b.minX).toFixed(3)}x${(b.maxY - b.minY).toFixed(3)}`;
  }).sort();
}

describe('Laser Studio uses the shared outline → current kerf toolpath rule', () => {
  it('100×50 with Ø20 and 3 mm kerf: outer path 103×53 and hole r 8.5, once each, no bridges', () => {
    const d = kerfed(plate(), ['P', 'H']);
    // Before: the outline was cut as well, inside the toolpath, held by 2 bridges as a "floating island".
    const before = prepareAiForLaser(d);
    expect(before.cutEntities.length).toBeGreaterThan(2);
    const { sub, res } = laser(d, null);
    expect(sub.used).toBe(2);
    expect(sub.stale).toEqual([]);
    expect(shapes(res.cutEntities)).toEqual(['103.000x53.000', 'r8.500']);
    expect(res.stats.cutCount).toBe(2);
    expect(res.notes.some((n) => /bridge/i.test(n))).toBe(false);
    expect(/CAM_KERF/.test(writeAiLaserDxf(res, 'dxf-r12'))).toBe(false);
  });

  it('selecting only the outline, only the toolpath, or both gives the same cut', () => {
    const d = kerfed(plate(), ['P', 'H']);
    const pathOf = (id: string) => d.entities.find((e) => e.camKerf?.sourceId === id)!.id;
    const all = shapes(laser(d, null).res.cutEntities);
    expect(shapes(laser(d, ['P', 'H']).res.cutEntities)).toEqual(all);
    expect(shapes(laser(d, [pathOf('P'), pathOf('H')]).res.cutEntities)).toEqual(all);
    expect(shapes(laser(d, ['P', 'H', pathOf('P'), pathOf('H')]).res.cutEntities)).toEqual(all);
    // Only the hole's toolpath selected: only that is cut.
    expect(shapes(laser(d, [pathOf('H')]).res.cutEntities)).toEqual(['r8.500']);
  });

  it('an outline without a toolpath is still cut on its line', () => {
    const d = kerfed(plate(), ['P']);
    const { sub, res } = laser(d, null);
    expect(sub.used).toBe(1);
    expect(shapes(res.cutEntities)).toEqual(['103.000x53.000', 'r10.000']);
  });

  it('an out-of-date toolpath (hole moved 0.01 mm) is never cut: it is reported as stale', () => {
    const d = kerfed(plate(), ['P', 'H']);
    const moved: CadDocument = { ...d, entities: d.entities.map((e) => (e.id === 'H' ? translateEntity(e, 0.01, 0) : e)) };
    const sub = substituteKerfToolpaths(moved, null);
    expect(sub.stale.map((s) => s.sourceId)).toEqual(['H']);
    expect(sub.doc.entities.some((e) => e.camKerf?.sourceId === 'H')).toBe(false);
    // Selecting only the outer outline does not see the hole's stale toolpath.
    expect(substituteKerfToolpaths(moved, ['P']).stale).toEqual([]);
  });

  it('after NEST: the packed parts cut their toolpaths, once each', () => {
    const src = plate();
    const n = nestParts2D(src, ['P', 'H'], { sheetWidth: 300, sheetHeight: 200, sheetMargin: 10, spacing: 5 }).doc;
    const packed = n.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const d = kerfed(n, packed);
    const { sub, res } = laser(d, packed);
    expect(sub.used).toBe(2);
    expect(shapes(res.cutEntities)).toEqual(['103.000x53.000', 'r8.500']);
  });

  it('no kerf toolpaths: the same drawing and scope are used, so the file is byte for byte as before', () => {
    const d = plate();
    const sub = substituteKerfToolpaths(d, ['P']);
    expect(sub.doc).toBe(d);
    expect(sub.used).toBe(0);
    expect(writeAiLaserDxf(prepareAiForLaser(sub.doc), 'dxf-r12')).toBe(writeAiLaserDxf(prepareAiForLaser(d), 'dxf-r12'));
  });

  it('the simple way round still works: with CAM_KERF hidden the outlines are cut on their line, as before', () => {
    const d = kerfed(plate(), ['P', 'H']);
    const hidden: CadDocument = { ...d, layers: d.layers.map((l) => (l.name === CAM_KERF_LAYER ? { ...l, visible: false } : l)) };
    const { sub, res } = laser(hidden, null);
    expect(sub.used).toBe(0);
    expect(sub.stale).toEqual([]);
    expect(shapes(res.cutEntities)).toEqual(['100.000x50.000', 'r10.000']);
  });
});
