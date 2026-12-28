import { describe, expect, it } from 'vitest';
import type { Point2D, PolylineVertex } from '@geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type HatchEntity } from './types';
import { getEntityMetrics, makeBaseProps, mirrorEntity, translateEntity } from './entityOps';
import { computeQuickMeasure } from './analysisOps';
import { syncAssociativeHatches } from '../parametric/associative';
import { extractNestableParts } from '../cam/nestingEngine';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import {
  BLOCK_AT, HATCH_TWO_ARC_FACIT, ISLAND_PICKS, PLATE, arcChord, twoArcCircle,
} from '../../../test-lab/fixtures/hatch-two-arc-facit.mjs';

// hatch-to-buer-01: a closed polyline of two vertices (a circle of two half arcs, or one arc and its chord) is a
// closed boundary for every boundary finder. Expected values: test-lab/fixtures/hatch-two-arc-facit.mjs.

const REL = 1e-9;
const close = (got: number | undefined, want: number, rel = REL) => {
  expect(got).toBeDefined();
  expect(Math.abs(got! - want) / Math.abs(want)).toBeLessThan(rel);
};

const pline = (vertices: readonly PolylineVertex[], id: string, closed = true): CadEntity => ({
  ...makeBaseProps(createBlankDocument()), id, type: 'polyline', closed, vertices: vertices.map((v) => ({ ...v })),
});
const plines = (loops: readonly (readonly PolylineVertex[])[]) => loops.map((l, i) => pline(l, `p${i}`));
function docWith(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('Two arcs', 'mm');
  doc.entities = entities;
  return doc;
}

function hatchAt(doc: CadDocument, pick: Point2D): { hatch: CadEntity; doc: CadDocument; logs: string } {
  const state = startCommand('HATCH', doc, new Set()).nextState!;
  const res = handleCommandPoint(state, pick, doc, 1);
  const next = res.docPatch?.(doc);
  const hatch = next?.entities.find((e) => e.type === 'hatch');
  if (!next || !hatch) throw new Error(`no hatch: ${res.logs?.join(' ')}`);
  return { hatch, doc: next, logs: res.logs?.join('\n') ?? '' };
}
function hatchSelected(doc: CadDocument, ids: readonly string[]): { hatch: CadEntity; doc: CadDocument; logs: string } {
  const res = startCommand('HATCH', doc, new Set(ids));
  const next = res.docPatch?.(doc);
  const hatch = next?.entities.find((e) => e.type === 'hatch');
  if (!next || !hatch) throw new Error(`no hatch: ${res.logs?.join(' ')}`);
  return { hatch, doc: next, logs: res.logs?.join('\n') ?? '' };
}
const area = (r: { hatch: CadEntity; doc: CadDocument }) => getEntityMetrics(r.hatch, r.doc).area;

const CASES = Object.entries(HATCH_TWO_ARC_FACIT);
const mirrorX = (e: CadEntity) => mirrorEntity(e, { x: 0, y: 0 }, { x: 0, y: 1 });
const mirrorPt = (p: Point2D) => ({ x: -p.x, y: p.y });

describe('HATCH › select the boundaries, then HATCH', () => {
  it.each(CASES)('%s', (_name, c) => {
    const ents = plines(c.loops);
    const r = hatchSelected(docWith(ents), ents.map((e) => e.id));
    close(area(r), c.area);
    expect(r.logs).toContain(c.loops.length === 1 ? 'Filled 1 selected boundary loop' : `Filled ${c.loops.length} selected boundary loops`);
    expect((r.hatch as { loops: Point2D[][] }).loops).toHaveLength(c.loops.length);
  });

  it.each(CASES)('%s after MIRROR (bulges change sign)', (_name, c) => {
    const ents = plines(c.loops).map(mirrorX);
    const r = hatchSelected(docWith(ents), ents.map((e) => e.id));
    close(area(r), c.area);
  });

  it('an open contour among the picked ones is named with its count', () => {
    const ents = [...plines(HATCH_TWO_ARC_FACIT.twoArcHole.loops), pline(twoArcCircle(300, 50, 10).slice(0, 2), 'open', false),
      pline([{ x: 300, y: 0 }, { x: 320, y: 0 }], 'line', false)];
    const r = hatchSelected(docWith(ents), ents.map((e) => e.id));
    close(area(r), HATCH_TWO_ARC_FACIT.twoArcHole.area);
    expect(r.logs).toContain('Filled 2 selected boundary loops');
    expect(r.logs).toContain('2 picked objects are not closed boundaries and were not filled');
  });
});

describe('HATCH › click inside', () => {
  it.each(CASES)('%s', (_name, c) => {
    close(area(hatchAt(docWith(plines(c.loops)), c.pick)), c.area);
  });

  it.each(CASES)('%s after MIRROR', (_name, c) => {
    close(area(hatchAt(docWith(plines(c.loops).map(mirrorX)), mirrorPt(c.pick))), c.area);
  });

  it.each(Object.entries(ISLAND_PICKS))('island in island, picked in the %s', (_name, p) => {
    close(area(hatchAt(docWith(plines(HATCH_TWO_ARC_FACIT.islandInIsland.loops)), p.pick)), p.area);
  });

  it.each(CASES)('%s inside a block', (_name, c) => {
    const doc = docWith([]);
    doc.blocks.PLATE2 = { name: 'PLATE2', basePoint: { x: 0, y: 0 }, entities: plines(c.loops) };
    doc.entities = [{ ...makeBaseProps(doc), id: 'ins', type: 'insert', blockName: 'PLATE2', position: { ...BLOCK_AT }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
    close(area(hatchAt(doc, { x: c.pick.x + BLOCK_AT.x, y: c.pick.y + BLOCK_AT.y })), c.area);
  });
});

describe('D shape: a line and a half arc R50 (PLINE with an arc, then Close)', () => {
  // Segment (0,0)→(100,0) straight, then (100,0)→(0,0) as a half arc above it: π·50²/2 = 3926.99 (was 3920.69).
  const dShape = () => docWith([pline([{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }], 'd')]);
  const want = (Math.PI * 50 * 50) / 2;

  it('HATCH by click: area 3926.99 and associative to the D', () => {
    const r = hatchAt(dShape(), { x: 50, y: 10 });
    close(area(r), want);
    expect(getEntityMetrics(r.hatch, r.doc).area!.toFixed(2)).toBe('3926.99');
    expect((r.hatch as { associativeIds?: (string | null)[] }).associativeIds).toEqual(['d']);
  });

  it('Quick Measure inside the D: 3926.99', () => {
    const q = computeQuickMeasure({ x: 50, y: 10 }, dShape());
    close(q.enclosedArea, want);
    expect(q.enclosedArea!.toFixed(2)).toBe('3926.99');
  });
});

describe('the fill follows its two-arc boundary (associative)', () => {
  it('moving the hole moves the hole in the fill, area unchanged', () => {
    const ents = plines(HATCH_TWO_ARC_FACIT.twoArcHole.loops);
    const r = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(r.logs).toContain('(associative)');
    const prev = r.doc;
    const moved = { ...prev, entities: prev.entities.map((e) => (e.id === 'p1' ? translateEntity(e, 40, 0) : e)) };
    const synced = syncAssociativeHatches(moved, prev);
    const h = synced.entities.find((e) => e.type === 'hatch') as CadEntity & { loops: Point2D[][] };
    const xs = h.loops[1].map((p) => p.x);
    close(Math.min(...xs), 110, 1e-6);
    close(Math.max(...xs), 170, 1e-6);
    close(getEntityMetrics(h, synced).area, HATCH_TWO_ARC_FACIT.twoArcHole.area);
  });
});

describe('BOUNDARY and REGION', () => {
  it('BOUNDARY inside a circle of two half arcs', () => {
    const doc = docWith(plines(HATCH_TWO_ARC_FACIT.twoArcOuter.loops));
    const state = startCommand('BOUNDARY', doc, new Set()).nextState!;
    const res = handleCommandPoint(state, { x: 0, y: 10 }, doc, 1);
    const next = res.docPatch!(doc);
    const pl = next.entities.find((e) => e.id !== 'p0')!;
    // A sampled outline: within the sampling error of the exact area.
    close(getEntityMetrics(pl, next).area, HATCH_TWO_ARC_FACIT.twoArcOuter.area, 5e-3);
  });

  it.each([['two half arcs', twoArcCircle(0, 0, 30), 900 * Math.PI], ['one arc and its chord', arcChord(0, 0, 30), 450 * Math.PI]] as const)(
    'REGION from %s', (_name, vertices, want) => {
      const doc = docWith([pline(vertices, 'c')]);
      const start = startCommand('REGION', doc, new Set(['c']));
      const res = handleCommandInput(start.nextState!, '', doc, null, 0);
      expect(res.logs?.join(' ')).toContain('Created 1 region');
      const next = res.docPatch!(doc);
      const region = next.entities.find((e) => e.type === 'region')!;
      close(getEntityMetrics(region, next).area, want);
    });
});

describe('nesting and laser', () => {
  it('a plate with a two-arc hole is one nesting part with one hole; a two-arc disc is a part', () => {
    const doc = docWith([...plines([PLATE, twoArcCircle(100, 50, 30)]), pline(twoArcCircle(400, 50, 40), 'disc')]);
    const { parts } = extractNestableParts(doc);
    const plate = parts.find((p) => p.sourceEntityIds.includes('p0'));
    expect(plate?.holes).toHaveLength(1);
    expect(plate?.sourceEntityIds).toContain('p1');
    expect(parts.some((p) => p.sourceEntityIds.includes('disc') && p.holes.length === 0)).toBe(true);
  });

  it('laser: a countersink in a disc of two half arcs is found as in a CIRCLE disc', () => {
    const run = (disc: CadEntity) => {
      const doc = docWith([]);
      const base = makeBaseProps(doc);
      doc.entities = [
        disc,
        { ...base, id: 'h', type: 'circle', center: { x: 40, y: 0 }, radius: 5 },
        { ...base, id: 'r', type: 'circle', center: { x: 40, y: 0 }, radius: 10 },
        { ...base, id: 't', type: 'text', position: { x: 52, y: 4 }, text: 'CSK 90°', height: 2.5, rotation: 0 } as CadEntity,
      ];
      return cleanDocumentForLaser(doc, getDefaultLaserProfile()).counts.countersink;
    };
    const circleDisc = run({ ...makeBaseProps(createBlankDocument()), id: 'd', type: 'circle', center: { x: 0, y: 0 }, radius: 100 });
    expect(circleDisc).toBe(1);
    expect(run(pline(twoArcCircle(0, 0, 100), 'd'))).toBe(circleDisc);
  });
});

describe('the fill on paper and in files (PDF, SVG, DXF, DWG, .f2d)', () => {
  const HOLE = { x: 100, y: 50, r: 30 };
  const filled = () => hatchAt(docWith(plines(HATCH_TWO_ARC_FACIT.twoArcHole.loops)), { x: 10, y: 10 }).doc;
  /** The same hatch as before the fix: the plate only, the hole drawn over. */
  const overHole = (doc: CadDocument): CadDocument => ({
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.type !== 'hatch') return e;
      const { exactLoops: _x, associativeIds: _a, ...rest } = e;
      void _x; void _a;
      return { ...rest, loops: [e.loops[0]] } as CadEntity;
    }),
  });
  const hatchOf = (doc: CadDocument) => doc.entities.find((e) => e.type === 'hatch') as CadEntity & { loops: Point2D[][] };
  const inHole = (p: Point2D) => Math.hypot(p.x - HOLE.x, p.y - HOLE.y) < HOLE.r - 0.5;

  /** Hatch strokes in the SVG (the path with the most moves), back in drawing coordinates (SVG y = −y). */
  function svgStrokes(svg: string): [Point2D, Point2D][] {
    const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    const d = paths.sort((a, b) => (b.match(/M /g)?.length ?? 0) - (a.match(/M /g)?.length ?? 0))[0];
    return [...d.matchAll(/M (-?[\d.]+) (-?[\d.]+) L (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [
      { x: Number(m[1]), y: -Number(m[2]) }, { x: Number(m[3]), y: -Number(m[4]) },
    ]);
  }

  it('SVG: no hatch stroke inside the hole (before the fix: strokes across it)', async () => {
    const { exportDocumentToSvg } = await import('../export/svgExporter');
    const mid = (s: [Point2D, Point2D]) => ({ x: (s[0].x + s[1].x) / 2, y: (s[0].y + s[1].y) / 2 });
    const now = svgStrokes(exportDocumentToSvg(filled()));
    const before = svgStrokes(exportDocumentToSvg(overHole(filled())));
    expect(now.length).toBeGreaterThan(20);
    expect(now.filter((s) => inHole(mid(s)))).toEqual([]);
    expect(before.filter((s) => inHole(mid(s))).length).toBeGreaterThan(0);
  });

  it('PDF: the strokes that crossed the hole are gone, the rest are the same', async () => {
    const { exportDocumentToPdf } = await import('../export/pdfExporter');
    const { generateHatchSegments } = await import('@geom/index');
    const lineOps = (doc: CadDocument) => new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0])).match(/-?[\d.]+ -?[\d.]+ l\b/g)?.length ?? 0;
    const segs = (doc: CadDocument) => { const h = hatchOf(doc) as HatchEntity; return generateHatchSegments(h.loops, h.pattern, h.angle, h.scale).length; };
    const doc = filled();
    const old = overHole(doc);
    expect(segs(doc)).not.toBe(segs(old));
    expect(lineOps(old) - lineOps(doc)).toBe(segs(old) - segs(doc));
  });

  /** The same plate with the hole as a CIRCLE: the reference that already worked. */
  const filledCircle = () => {
    const doc = docWith([pline(PLATE, 'p0')]);
    doc.entities.push({ ...makeBaseProps(doc), id: 'p1', type: 'circle', center: { x: HOLE.x, y: HOLE.y }, radius: HOLE.r });
    return hatchAt(doc, { x: 10, y: 10 }).doc;
  };

  it('DXF: saved and opened again, 2 loops and the same area as with a CIRCLE hole', async () => {
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const reopen = (doc: CadDocument) => { const back = parseDxf(writeDxf(doc), 'two-arc-hole.dxf'); return { back, h: hatchOf(back) }; };
    const arcs = reopen(filled());
    const circle = reopen(filledCircle());
    expect(arcs.h.loops).toHaveLength(2);
    // The file keeps the outline as points (known since area-polylinjebuer-01), so the hole is the sampled one,
    // exactly as with a CIRCLE hole: 17177.11 against 17172.57 exact.
    close(getEntityMetrics(arcs.h, arcs.back).area, getEntityMetrics(circle.h, circle.back).area!);
    close(getEntityMetrics(arcs.h, arcs.back).area, HATCH_TWO_ARC_FACIT.twoArcHole.area, 1e-3);
  });

  it('DWG: saved and opened again, the pattern lines stop at the hole, as with a CIRCLE hole', async () => {
    const { serializeDrawingDwg } = await import('../export/drawingDwg');
    const { parseDwg } = await import('@dwg/reader');
    const { generateHatchSegments } = await import('@geom/index');
    const lines = async (doc: CadDocument) => {
      const back = (await parseDwg(serializeDrawingDwg(doc).bytes, 'two-arc-hole.dwg')).doc;
      const h = hatchOf(back) as HatchEntity;
      expect(h.pattern).toBe((hatchOf(doc) as HatchEntity).pattern);
      return generateHatchSegments(h.loops, h.pattern, h.angle, h.scale);
    };
    const arcs = await lines(filled());
    const circle = await lines(filledCircle());
    // Rebuild the strokes from the native HATCH. None may cross the hole.
    expect(arcs.length).toBeGreaterThan(20);
    expect(arcs.length).toBe(circle.length);
    expect(arcs.filter((l) => inHole({ x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 }))).toEqual([]);
    const oldLines = await lines(overHole(filled()));
    expect(oldLines.filter((l) => inHole({ x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 })).length).toBeGreaterThan(0);
  });

  it('.f2d: saved and opened again, exact area and still associative', async () => {
    const { serializeProject, deserializeProject } = await import('../export/projectIO');
    const back = deserializeProject(serializeProject(filled()), 'two-arc-hole');
    const h = hatchOf(back) as CadEntity & { loops: Point2D[][]; associativeIds?: (string | null)[] };
    expect(h.loops).toHaveLength(2);
    expect(h.associativeIds).toEqual(['p0', 'p1']);
    close(getEntityMetrics(h, back).area, HATCH_TWO_ARC_FACIT.twoArcHole.area);
  });
});
