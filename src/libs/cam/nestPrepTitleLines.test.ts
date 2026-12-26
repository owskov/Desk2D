import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import type { CadDocument, CadEntity } from '@core/index';
import { extractNestableParts, type ExtractedNestPart } from './nestingEngine';
import { countNestDuplicates, diagnoseOpenOutlines, findNonPartSuspects, removeNestDuplicates, type NestNonPartSuspect } from './nestPrep';
import {
  SLOT_LINES,
  SLOT_POLY,
  bendLayerLoops,
  manyPartsDrawing,
  nestedFrameAndTitleBlock,
  partsInOrdinaryBlocks,
  plateInsideFrame,
  plateWith,
  slotWith,
  titleBlockAndPartInOneBlock,
  titleBlockOfLines,
} from '../../../test-lab/fixtures/nest-titleblock-lines-dxf.mjs';
import { cpuNow } from '../../test-support/cpuTime';

// nesting-titelblok-linjer-01: a title block or frame drawn as a block's lines, a line on top of a polyline edge and
// a loop on a bend layer. Expected values: private FACIT and the header of the fixture (written before the fix).

const UI = { groupHoles: true, attachMarkings: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true } as const;
const extract = (doc: CadDocument, ids?: readonly string[]) => extractNestableParts(doc, ids ?? doc.entities.map((e) => e.id), UI);
const size = (p: ExtractedNestPart) => `${Math.round(p.width)}x${Math.round(p.height)}${p.holes.length ? ` ${p.holes.length}H` : ''}`;

/** What the Nesting Studio offers: sure suspects with ids are dropped and the drawing is read again (NestingDialog). */
function studio(doc: CadDocument): { parts: ExtractedNestPart[]; suspects: NestNonPartSuspect[] } {
  let ids = doc.entities.map((e) => e.id);
  let ex = extract(doc, ids);
  const found: NestNonPartSuspect[] = [];
  const seen = new Set<string>();
  for (let round = 0; round < 4; round++) {
    const fresh = findNonPartSuspects(doc, ex.parts).filter((s) => !seen.has(s.key));
    if (!fresh.length) break;
    for (const s of fresh) { seen.add(s.key); found.push(s); }
    const drop = new Set(fresh.filter((s) => s.certain && s.outerIds.length).flatMap((s) => s.outerIds));
    if (!drop.size) break;
    ids = ids.filter((id) => !drop.has(id));
    ex = extract(doc, ids);
  }
  const off = new Set(found.filter((s) => s.certain && !s.outerIds.length).map((s) => s.partId));
  return { parts: ex.parts.filter((p) => !off.has(p.id)), suspects: found };
}
const load = (dxf: string) => parseDxf(dxf, 'synthetic.dxf');

describe('title block and frame drawn as lines in a block (N1)', () => {
  it('A: leaves block TITLEBLOCK of 4 lines out by its name, with Nest it as a part', () => {
    const doc = load(titleBlockOfLines());
    const insert = doc.entities.find((e) => e.type === 'insert')!;
    const { parts, suspects } = studio(doc);
    expect(suspects).toHaveLength(1);
    expect(suspects[0]).toMatchObject({ kind: 'title-block', certain: true, name: 'TITLEBLOCK', outerIds: [insert.id] });
    expect(Math.round(suspects[0].width)).toBe(180);
    expect(parts.map(size)).toEqual(['100x60']);
  });

  it('B: with attributes and the Danish name TITELBLOK', () => {
    const doc = load(titleBlockOfLines({ name: 'TITELBLOK', attributes: true }));
    const { parts, suspects } = studio(doc);
    expect(suspects).toHaveLength(1);
    expect(suspects[0]).toMatchObject({ kind: 'title-block', certain: true, name: 'TITELBLOK' });
    expect(suspects[0].texts).toBeGreaterThanOrEqual(2);
    expect(parts.map(size)).toEqual(['100x60']);
  });

  it('C: nested FRAME and TITLEBLOCK inside an ordinary block, around two loose plates', () => {
    const doc = load(nestedFrameAndTitleBlock());
    const { parts, suspects } = studio(doc);
    // The sheet insert holds both; leaving its frame out (by the nested name FRAME) leaves the title block out too.
    expect(suspects.map((s) => [s.kind, s.certain, s.name])).toEqual([['frame', true, 'FRAME']]);
    expect(parts.map(size).sort()).toEqual(['120x80', '150x100']);
    // On its own inside an ordinary block the nested title block is found by its name.
    const solo = load(titleBlockAndPartInOneBlock());
    expect(findNonPartSuspects(solo, extract(solo).parts).map((s) => s.name)).toEqual(['TITLEBLOCK']);
  });

  it('D: a plate inside a frame of lines is a part once the frame is left out', () => {
    const doc = load(plateInsideFrame());
    const before = extract(doc);
    expect(before.parts.map(size)).toEqual(['300x200 1H']);
    const { parts, suspects } = studio(doc);
    expect(suspects).toHaveLength(1);
    expect(suspects[0]).toMatchObject({ kind: 'frame', certain: true, name: 'FRAME' });
    expect(parts.map(size)).toEqual(['100x60']);
  });

  it('E: real parts of lines in blocks with ordinary names stay parts, also nested', () => {
    const doc = load(partsInOrdinaryBlocks());
    const { parts, suspects } = studio(doc);
    expect(suspects).toHaveLength(0);
    expect(parts.map(size).sort()).toEqual(['120x80 1H', '120x80 1H', '90x50']);
  });

  it('F: a block with a title block and a real part: the title block row starts unticked, the part stays', () => {
    const doc = load(titleBlockAndPartInOneBlock());
    const { parts, suspects } = studio(doc);
    expect(suspects).toHaveLength(1);
    expect(suspects[0]).toMatchObject({ kind: 'title-block', certain: true, name: 'TITLEBLOCK', outerIds: [] });
    expect(parts.map(size)).toEqual(['100x60']);
  });
});

// The DXF builder entity forms used below.
const L = (a: [number, number], b: [number, number], layer = 'KONTUR') => ({ t: 'LINE', layer, a, b });
const A = (c: [number, number], r: number, s: number, e: number) => ({ t: 'ARC', layer: 'KONTUR', c, r, s, e });

function cleanupKeepsParts(doc: CadDocument, after?: string[]) {
  const ids = doc.entities.map((e) => e.id);
  const before = extract(doc).parts.map(size).sort();
  const res = removeNestDuplicates(doc, ids);
  const ex = extract(res.doc);
  expect(ex.parts.map(size).sort()).toEqual(after ?? before);
  expect(diagnoseOpenOutlines(res.doc, ex.skipped, ex.parts, { scopeIds: res.doc.entities.map((e) => e.id) })).toHaveLength(0);
  expect(countNestDuplicates(res.doc, res.doc.entities.map((e) => e.id)).total).toBe(0);
  return res;
}
const ids = (doc: CadDocument) => doc.entities.map((e) => e.id);
const lines = (doc: CadDocument) => doc.entities.filter((e): e is Extract<CadEntity, { type: 'line' }> => e.type === 'line');

describe('a line or arc on top of a polyline edge (N2)', () => {
  const cases: Array<[string, Record<string, unknown>[]]> = [
    ['1 the whole bottom edge', [L([0, 0], [100, 0])]],
    ['2 part of the bottom edge', [L([20, 0], [60, 0])]],
    ['3 the other way round', [L([100, 0], [0, 0])]],
  ];
  for (const [name, extra] of cases) {
    it(`${name}: counted and removed, the plate stays closed`, () => {
      const doc = load(plateWith(extra));
      expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 1, lines: 1 });
      const res = cleanupKeepsParts(doc);
      expect(res.count.total).toBe(1);
      expect(lines(res.doc)).toHaveLength(0);
      expect(res.doc.entities.filter((e) => e.type === 'polyline')).toHaveLength(1);
    });
  }

  it('4 a line that runs 50 mm past the corner is trimmed to the part that is not on the edge', () => {
    const doc = load(plateWith([L([50, 0], [150, 0])]));
    expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 1, lines: 1 });
    const res = cleanupKeepsParts(doc);
    const left = lines(res.doc);
    expect(left).toHaveLength(1);
    expect(Math.min(left[0].p1.x, left[0].p2.x)).toBeCloseTo(100, 6);
    expect(Math.max(left[0].p1.x, left[0].p2.x)).toBeCloseTo(150, 6);
  });

  it('5 an arc on the arc of a slot polyline', () => {
    const doc = load(slotWith(SLOT_POLY, [A([65, 115], 15, 270, 90)]));
    expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 1, arcs: 1 });
    const res = cleanupKeepsParts(doc);
    expect(res.doc.entities.some((e) => e.type === 'arc')).toBe(false);
  });

  it('6 part of that arc, drawn clockwise', () => {
    const doc = load(slotWith(SLOT_POLY, [A([65, 115], 15, 300, 60)]));
    const arc = doc.entities.find((e) => e.type === 'arc')!;
    const cw = { ...doc, entities: doc.entities.map((e) => (e.id === arc.id && e.type === 'arc' ? { ...e, clockwise: true, startAngle: e.endAngle, endAngle: e.startAngle } : e)) };
    expect(countNestDuplicates(cw, ids(cw))).toMatchObject({ total: 1, arcs: 1 });
    cleanupKeepsParts(cw);
  });

  it('7 arc on arc: a slot of lines and arcs with an extra arc on its right end', () => {
    const doc = load(slotWith(SLOT_LINES, [A([65, 115], 15, 300, 60)]));
    expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 1, arcs: 1 });
    const res = cleanupKeepsParts(doc);
    expect(res.doc.entities.filter((e) => e.type === 'arc')).toHaveLength(2);
    expect(extract(res.doc).parts.map(size)).toEqual(['80x30']);
  });

  it('8 two polylines on top of each other (other start, one extra vertex)', () => {
    const doc = load(plateWith([{ t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[100, 60], [0, 60], [0, 0], [50, 0], [100, 0]] }]));
    expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 1, lines: 1 });
    const res = cleanupKeepsParts(doc, ['100x60']);
    expect(res.doc.entities.filter((e) => e.type === 'polyline')).toHaveLength(1);
  });

  it('9 an open polyline along two edges', () => {
    const doc = load(plateWith([{ t: 'LWPOLYLINE', layer: 'KONTUR', closed: false, pts: [[0, 0], [100, 0], [100, 60]] }]));
    expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 1, lines: 1 });
    const res = cleanupKeepsParts(doc);
    expect(res.doc.entities).toHaveLength(1);
  });

  it('10 neighbouring polylines that share an edge are not duplicates', () => {
    const doc = load(plateWith([{ t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[100, 0], [200, 0], [200, 60], [100, 60]] }]));
    expect(countNestDuplicates(doc, ids(doc)).total).toBe(0);
    expect(removeNestDuplicates(doc, ids(doc)).doc).toBe(doc);
    expect(extract(doc).parts).toHaveLength(2);
  });

  it('11 a neighbour drawn with lines against the polyline edge is not a duplicate', () => {
    const doc = load(plateWith([L([100, 0], [200, 0]), L([200, 0], [200, 60]), L([200, 60], [100, 60]), L([100, 60], [100, 0])]));
    expect(extract(doc).parts.map(size)).toEqual(['100x60', '100x60']);
    expect(countNestDuplicates(doc, ids(doc)).total).toBe(0);
    expect(removeNestDuplicates(doc, ids(doc)).doc).toBe(doc);
  });

  it('12 a line on the edge with an associative dimension is kept and reported as linked', () => {
    const doc = load(plateWith([L([0, 0], [100, 0])]));
    const line = lines(doc)[0];
    const dim = {
      ...(line as unknown as Record<string, unknown>), id: 'dim-bottom', type: 'dimension', dimType: 'aligned',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -10 },
      assocRef1: { entityId: line.id, pointRole: 'p1' }, assocRef2: { entityId: line.id, pointRole: 'p2' },
    } as unknown as CadEntity;
    const d = { ...doc, entities: [...doc.entities, dim] };
    const scope = ids(doc);
    expect(countNestDuplicates(d, scope)).toMatchObject({ total: 0, linked: 1 });
    expect(removeNestDuplicates(d, scope).doc.entities.some((e) => e.id === line.id)).toBe(true);
  });

  it('13 a line on the edge on a locked layer is left alone, as OVERKILL does', () => {
    const base = load(plateWith([L([0, 0], [100, 0], 'LOCKED')]));
    const doc = { ...base, layers: base.layers.map((l) => (l.name === 'LOCKED' ? { ...l, locked: true } : l)) };
    expect(doc.layers.some((l) => l.name === 'LOCKED' && l.locked)).toBe(true);
    expect(countNestDuplicates(doc, ids(doc))).toMatchObject({ total: 0, linked: 0 });
    expect(removeNestDuplicates(doc, ids(doc)).doc).toBe(doc);
  });
});

describe('loops on a bend or marking layer outside every part', () => {
  it('are left out with the layer name, the marking inside the plate stays with the plate', () => {
    const doc = load(bendLayerLoops());
    const { parts, suspects } = studio(doc);
    expect(suspects.map((s) => [s.kind, s.certain, s.name]).sort()).toEqual([['marking', true, 'BEND'], ['marking', true, 'FOLD']]);
    expect(parts.map(size)).toEqual(['200x100']);
    expect(parts[0].markingEntities?.length).toBe(1);
  });
});

describe('speed on a drawing with many parts', () => {
  it('checks 2000 plates and 20 title blocks quickly', () => {
    const doc = load(manyPartsDrawing());
    const scope = doc.entities.filter((e) => e.type !== 'insert' && e.type !== 'text').map((e) => e.id);
    const te = cpuNow();
    const ex = extract(doc);
    const t0 = cpuNow();
    const dup = countNestDuplicates(doc, scope);
    const t1 = cpuNow();
    const sus = findNonPartSuspects(doc, ex.parts);
    const t2 = cpuNow();
    console.log(`[nest-timing] ${scope.length} objects, ${ex.parts.length} parts: extract ${(t0 - te).toFixed(0)} ms, duplicates ${(t1 - t0).toFixed(0)} ms, title blocks ${(t2 - t1).toFixed(0)} ms`);
    expect(dup.total).toBe(0);
    expect(sus.filter((s) => s.certain)).toHaveLength(20);
    expect(t2 - t0).toBeLessThan(1500);
  });
});
