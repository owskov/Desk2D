import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { joinEntities, overkillDocument, type CadDocument, type PolylineEntity } from '@core/index';
import { decomposePolyline, dist, type Point2D } from '@geom/index';
import { extractNestableParts, type ExtractedNestPart } from './nestingEngine';
import { countNestDuplicates, diagnoseOpenOutlines, findNonPartSuspects, removeNestDuplicates, removePolylineSpikes } from './nestPrep';
import { joinOverlapLines, messyBracketDrawing, platesInFrameDrawing } from '../../../test-lab/fixtures/messy-nesting-dxf.mjs';
import { cpuNow } from '../../test-support/cpuTime';

// nesting-rodet-fil-01: a messy workshop drawing (doubles, an outline that does not close, a title block) in the
// Nesting Studio. Expected values: test-lab/fixtures/messy-nesting-dxf.mjs (written before the fix).

const UI = { groupHoles: true, attachMarkings: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true } as const;
const extract = (doc: CadDocument, ids?: readonly string[], chainTolerance?: number) =>
  extractNestableParts(doc, ids ?? doc.entities.map((e) => e.id), { ...UI, chainTolerance });
const size = (p: ExtractedNestPart) => `${Math.round(p.width)}x${Math.round(p.height)}`;
const ringLength = (pts: readonly Point2D[]) => pts.reduce((s, p, i) => s + dist(p, pts[(i + 1) % pts.length]), 0);
const cutLength = (p: ExtractedNestPart) =>
  (p.exactCircle ? 2 * Math.PI * p.exactCircle.radius : ringLength(p.outerPolygon)) +
  p.holes.reduce((s, h) => s + ringLength(h.polygon), 0);
const plineLength = (e: PolylineEntity) =>
  decomposePolyline(e.vertices, e.closed).reduce((s, pc) => s + (pc.kind === 'arc' ? Math.abs(pc.arc.endAngle - pc.arc.startAngle) * pc.arc.radius : dist(pc.p1, pc.p2)), 0);

describe('messy bracket: doubles, an overlapping edge and a title block (K1, K2)', () => {
  const { dxf, expect: facit } = messyBracketDrawing();
  const doc = parseDxf(dxf, 'BESLAG-RODET.dxf');
  const cutIds = doc.entities.filter((e) => e.type !== 'text').map((e) => e.id);

  it('counts the doubled lines, arcs and circles', () => {
    const c = countNestDuplicates(doc, cutIds);
    expect({ lines: c.lines, arcs: c.arcs, circles: c.circles }).toEqual(facit.duplicates);
  });

  it('names the open plate outline with its overlap and the loose discs inside it', () => {
    const ex = extract(doc);
    expect(ex.parts.some((p) => size(p) === '200x120')).toBe(false);
    const open = diagnoseOpenOutlines(doc, ex.skipped, ex.parts, { scopeIds: cutIds });
    expect(open).toHaveLength(1);
    const o = open[0];
    expect(o.objects).toBe(facit.openOutline.objects);
    expect(Math.round(o.bbox.maxX - o.bbox.minX)).toBe(facit.openOutline.w);
    expect(Math.round(o.bbox.maxY - o.bbox.minY)).toBe(facit.openOutline.h);
    expect(o.overlap).toBeCloseTo(facit.openOutline.overlapMm, 6);
    expect(o.identical).toBe(1);
    expect(o.fix).toBe('remove-duplicates');
    expect(o.discPartIds).toHaveLength(facit.openOutline.discsInside);
  });

  it('recognises the title block by its layer name and never as an unflagged part', () => {
    const ex = extract(doc);
    const tb = ex.parts.find((p) => size(p) === '200x60')!;
    expect(tb).toBeTruthy();
    const sus = findNonPartSuspects(doc, ex.parts);
    expect(sus).toHaveLength(1);
    expect(sus[0]).toMatchObject({ partId: tb.id, kind: 'title-block', certain: true, name: facit.titleBlock.layer });
    expect(sus[0].outerIds).toHaveLength(4);
    expect(sus[0].texts).toBe(3);
  });

  it('after Remove duplicates: the plate with its 5 holes and the slot, cut once (1054.16 mm per set)', () => {
    const { doc: fixed, count } = removeNestDuplicates(doc, cutIds);
    expect(count.total).toBe(facit.afterRemove.removedObjects);
    expect(doc.entities.length - fixed.entities.length).toBe(facit.afterRemove.removedObjects);
    const ex = extract(fixed);
    const sus = new Set(findNonPartSuspects(fixed, ex.parts).map((s) => s.partId));
    const parts = ex.parts.filter((p) => !sus.has(p.id));
    expect(parts.map((p) => ({ w: Math.round(p.width), h: Math.round(p.height), holes: p.holes.length }))).toEqual(facit.afterRemove.parts);
    expect(diagnoseOpenOutlines(fixed, ex.skipped, ex.parts)).toHaveLength(0);
    expect(countNestDuplicates(fixed, fixed.entities.filter((e) => e.type !== 'text').map((e) => e.id)).total).toBe(0);
    const total = parts.reduce((s, p) => s + cutLength(p), 0);
    expect(Math.abs(total - facit.afterRemove.cutLengthPerSetMm)).toBeLessThan(0.5);
  });

  it('keeps a duplicate line that a dimension is linked to, and the count, reason and button agree', () => {
    // The second top edge (0,120)-(200,120) is the copy Overkill would remove; an associative dimension measures it.
    const top2 = doc.entities.find((e) => e.type === 'line' && e.p1.x === 0 && e.p1.y === 120 && e.p2.x === 200)!;
    const dim = {
      ...(top2 as unknown as Record<string, unknown>), id: 'dim-top', type: 'dimension', dimType: 'aligned',
      p1: { x: 0, y: 120 }, p2: { x: 200, y: 120 }, textPos: { x: 100, y: 135 },
      assocRef1: { entityId: top2.id, pointRole: 'p1' }, assocRef2: { entityId: top2.id, pointRole: 'p2' },
    } as unknown as CadDocument['entities'][number];
    const linkedDoc: CadDocument = { ...doc, entities: [...doc.entities, dim] };
    const c = countNestDuplicates(linkedDoc, cutIds);
    expect({ lines: c.lines, arcs: c.arcs, circles: c.circles, linked: c.linked }).toEqual({ lines: 1, arcs: 1, circles: 1, linked: 1 });
    const { doc: fixed, count } = removeNestDuplicates(linkedDoc, cutIds);
    expect(count.total).toBe(3);
    expect(fixed.entities.some((e) => e.id === top2.id)).toBe(true);
    const kept = fixed.entities.find((e) => e.id === 'dim-top') as unknown as { assocRef1: { entityId: string } };
    expect(fixed.entities.some((e) => e.id === kept.assocRef1.entityId)).toBe(true);
    // Before: the open outline counts the linked copy apart, and does not promise that Remove duplicates closes it.
    const ex0 = extract(linkedDoc, cutIds);
    const plate = diagnoseOpenOutlines(linkedDoc, ex0.skipped, ex0.parts, { scopeIds: cutIds }).find((o) => o.objects === 6)!;
    expect({ duplicates: plate.duplicates, linked: plate.linkedDuplicates, identical: plate.identical }).toEqual({ duplicates: 1, linked: 1, identical: 1 });
    expect(plate.fix).not.toBe('remove-duplicates');
    // After: the plate is a part with its 5 holes, and the linked copy is still reported.
    const ex = extract(fixed, cutIds.filter((id) => fixed.entities.some((e) => e.id === id)));
    expect(ex.parts.some((p) => Math.round(p.width) === 200 && Math.round(p.height) === 120 && p.holes.length === 5)).toBe(true);
    expect(countNestDuplicates(fixed, cutIds)).toMatchObject({ total: 0, linked: 1 });
  });

  it('never treats an empty scope as the whole drawing', () => {
    expect(countNestDuplicates(doc, [])).toMatchObject({ total: 0, linked: 0 });
    expect(removeNestDuplicates(doc, []).doc).toBe(doc);
  });
});

describe('duplicate check speed and parity', () => {
  it('finds the same duplicates as a full Overkill, quickly', () => {
    const doc = parseDxf(messyBracketDrawing().dxf, 'p.dxf');
    const base = doc.entities.find((e) => e.type === 'line')!;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const ents: CadDocument['entities'] = [];
    const add = (o: Record<string, unknown>) => ents.push({ ...(base as unknown as Record<string, unknown>), id: `r${ents.length}`, ...o } as unknown as CadDocument['entities'][number]);
    for (let i = 0; i < 4000; i++) {
      const x = rnd() * 2000, y = rnd() * 1000, a = Math.floor(rnd() * 8) * Math.PI / 4, l = 5 + rnd() * 80;
      const p1 = { x, y }, p2 = { x: x + Math.cos(a) * l, y: y + Math.sin(a) * l };
      add({ type: 'line', p1, p2 });
      const k = rnd();
      if (k < 0.03) add({ type: 'line', p1: p2, p2: p1 });
      else if (k < 0.06) add({ type: 'line', p1: { x: p1.x + 4e-4, y: p1.y - 4e-4 }, p2: { x: p2.x + 4e-4, y: p2.y } });
      else if (k < 0.09) add({ type: 'line', p1: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, p2: { x: p2.x + Math.cos(a) * 10, y: p2.y + Math.sin(a) * 10 } });
      if (i % 4 === 0) {
        const c = { x: rnd() * 2000, y: rnd() * 1000 }, r = 1 + rnd() * 20;
        add({ type: 'circle', center: c, radius: r });
        if (rnd() < 0.1) add({ type: 'circle', center: { x: c.x + 5e-4, y: c.y }, radius: r + 3e-4 });
        add({ type: 'arc', center: c, radius: r + 30, startAngle: 0, endAngle: 1.5 });
        if (rnd() < 0.1) add({ type: 'arc', center: c, radius: r + 30, startAngle: 0, endAngle: 1.5 });
      }
    }
    const d: CadDocument = { ...doc, constraints: [], entities: ents };
    const ids = ents.map((e) => e.id);
    const full = overkillDocument(d, 1e-3, undefined, true).removedEntities.length;
    const t0 = cpuNow();
    const c = countNestDuplicates(d, ids);
    const ms = cpuNow() - t0;
    expect(full).toBeGreaterThan(300);
    expect(c.total).toBe(full);
    console.log(`[nest-timing] duplicate check on ${ids.length} objects: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1500);
  });
});

describe('title block words that are also part names', () => {
  const plate = (layer: string) => {
    const d = parseDxf(messyBracketDrawing().dxf, 'p.dxf');
    const base = d.entities.find((e) => e.type === 'line')!;
    const rect: PolylineEntity = { ...(base as unknown as PolylineEntity), id: `pl-${layer}`, type: 'polyline', layer, closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 50 }, { x: 0, y: 50 }] };
    return { ...d, layers: [...d.layers, { ...d.layers[0], name: layer }], entities: [rect] } as CadDocument;
  };
  for (const layer of ['ROTULO', 'STEMPEL', 'CAJETIN', 'BASLIK', 'TITEL']) {
    it(`nests a sign on layer ${layer}: not left out on the name alone`, () => {
      const d = plate(layer);
      const ex = extract(d);
      expect(ex.parts).toHaveLength(1);
      const sus = findNonPartSuspects(d, ex.parts);
      expect(sus.filter((s) => s.certain)).toHaveLength(0);
    });
  }
  for (const layer of ['CARTOUCHE', 'TITLE_BLOCK', 'SCHRIFTFELD', 'TITELBLOK']) {
    it(`still leaves a plain outline on layer ${layer} out`, () => {
      const d = plate(layer);
      const sus = findNonPartSuspects(d, extract(d).parts);
      expect(sus.map((s) => [s.kind, s.certain])).toEqual([['title-block', true]]);
    });
  }
});

describe('plates in an A3 frame block, with small gaps and a short arc', () => {
  const { dxf, expect: facit } = platesInFrameDrawing();
  const doc = parseDxf(dxf, 'PLADER-RAMME.dxf');

  it('leaves the frame block out with its name, and keeps the 0.05 mm gap closing as before', () => {
    const ex = extract(doc);
    const sus = findNonPartSuspects(doc, ex.parts);
    const frame = sus.find((s) => s.kind === 'frame')!;
    expect(frame).toMatchObject({ certain: true, name: facit.frame.block });
    expect(Math.round(frame.width)).toBe(facit.frame.w);
    expect(frame.outerIds).toHaveLength(1);
    const left = new Set(frame.outerIds);
    const ex2 = extract(doc, doc.entities.filter((e) => !left.has(e.id)).map((e) => e.id));
    expect(findNonPartSuspects(doc, ex2.parts)).toHaveLength(0);
    expect(ex2.parts.filter((p) => p.holes.length > 0).map((p) => ({ w: Math.round(p.width), h: Math.round(p.height), holes: p.holes.length })))
      .toEqual(facit.closedParts);
  });

  it('says how far apart the open ends are and closes both outlines with their holes at 0.40 mm', () => {
    const ids = doc.entities.filter((e) => e.type !== 'insert').map((e) => e.id);
    const ex = extract(doc, ids);
    const open = diagnoseOpenOutlines(doc, ex.skipped, ex.parts);
    expect(open.map((o) => ({ objects: o.objects, w: Math.round(o.bbox.maxX - o.bbox.minX), h: Math.round(o.bbox.maxY - o.bbox.minY) })))
      .toEqual(facit.open.map(({ objects, w, h }) => ({ objects, w, h })));
    open.forEach((o, i) => {
      expect(o.fix).toBe('bridge-gap');
      expect(o.gap!.distance).toBeCloseTo(facit.open[i].gapMm, 2);
    });
    expect(open.reduce((s, o) => s + o.discPartIds.length, 0)).toBe(facit.discsInside);
    const tol = Math.max(...open.map((o) => o.bridgeTolerance!));
    expect(tol).toBeLessThanOrEqual(facit.bridgeMm);
    const ex2 = extract(doc, ids, tol);
    expect(diagnoseOpenOutlines(doc, ex2.skipped, ex2.parts, { chainTolerance: tol })).toHaveLength(0);
    expect(ex2.parts.filter((p) => p.holes.length > 0).map((p) => ({ w: Math.round(p.width), h: Math.round(p.height), holes: p.holes.length })))
      .toEqual(facit.afterBridge);
  });

  it('does not offer to close a 2 mm gap, and says how wide it is', () => {
    const wide = parseDxf(platesInFrameDrawing({ gapB: 2 }).dxf, 'wide.dxf');
    const ids = wide.entities.filter((e) => e.type !== 'insert').map((e) => e.id);
    const ex = extract(wide, ids);
    const b = diagnoseOpenOutlines(wide, ex.skipped, ex.parts).find((o) => o.objects === 4)!;
    expect(b.fix).toBe('none');
    expect(b.gap!.distance).toBeCloseTo(2, 6);
  });

  it('still warns after JOIN made the 2 mm outline one open polyline (User Test R2)', () => {
    const wide = parseDxf(platesInFrameDrawing({ gapB: 2 }).dxf, 'wide.dxf');
    const ex0 = extract(wide, wide.entities.filter((e) => e.type !== 'insert').map((e) => e.id));
    const b = diagnoseOpenOutlines(wide, ex0.skipped, ex0.parts).find((o) => o.objects === 4)!;
    const src = new Set(b.entityIds);
    const { joined, consumedIds } = joinEntities(wide.entities.filter((e) => src.has(e.id)));
    const pl = joined.filter((e) => !e.closed);
    expect(pl).toHaveLength(1);
    expect(consumedIds.size).toBe(4);
    const doc2 = { ...wide, entities: [...wide.entities.filter((e) => !consumedIds.has(e.id)), ...joined] };
    const ex = extract(doc2, doc2.entities.filter((e) => e.type !== 'insert').map((e) => e.id));
    const after = diagnoseOpenOutlines(doc2, ex.skipped, ex.parts).find((o) => o.entityIds[0] === pl[0].id);
    expect(after).toBeDefined();
    expect(after!.objects).toBe(1);
    expect(after!.gap!.distance).toBeCloseTo(2, 6);
    expect(after!.fix).toBe('none');
    expect(after!.discPartIds).toHaveLength(2);
  });

  it('does not call an open L-shaped polyline an outline', () => {
    const doc = parseDxf(messyBracketDrawing().dxf, 'l.dxf');
    const l = { ...(doc.entities[0] as unknown as PolylineEntity), id: 'L', type: 'polyline', closed: false,
      vertices: [{ x: 0, y: 300 }, { x: 100, y: 300 }, { x: 100, y: 360 }] } as PolylineEntity;
    const d = { ...doc, entities: [l] };
    const ex = extract(d);
    expect(diagnoseOpenOutlines(d, ex.skipped, ex.parts)).toHaveLength(0);
  });
});

describe('JOIN over an overlapping edge (K4)', () => {
  for (const doubleTop of [false, true]) {
    it(`gives one closed outline of 640 mm${doubleTop ? ' (top edge drawn twice)' : ''}`, () => {
      const { dxf, perimeterMm } = joinOverlapLines({ doubleTop });
      const doc = parseDxf(dxf, 'join.dxf');
      const { joined, consumedIds } = joinEntities(doc.entities);
      expect(joined).toHaveLength(1);
      expect(joined[0].closed).toBe(true);
      expect(plineLength(joined[0])).toBeCloseTo(perimeterMm, 6);
      expect(consumedIds.size).toBe(doc.entities.length);
      const ex = extract({ ...doc, entities: joined });
      expect(ex.parts.map(size)).toEqual(['200x120']);
    });
  }

  it('an old doubled polyline set to Closed nests as the 200 × 120 plate, cut once', () => {
    const verts = [[80, 0], [200, 0], [200, 120], [0, 120], [0, 0], [120, 0]].map(([x, y]) => ({ x, y }));
    const doc = parseDxf(joinOverlapLines().dxf, 'old.dxf');
    const old: PolylineEntity = { ...(doc.entities[0] as unknown as PolylineEntity), type: 'polyline', vertices: verts, closed: true };
    const ex = extract({ ...doc, entities: [old] });
    expect(ex.parts.map(size)).toEqual(['200x120']);
    expect(ringLength(ex.parts[0].outerPolygon)).toBeCloseTo(640, 6);
    expect(removePolylineSpikes(verts, true, 1e-3)?.length).toBe(5);
    expect(removePolylineSpikes(verts.slice(0, 5), true, 1e-3)).toBeNull();
  });
});
