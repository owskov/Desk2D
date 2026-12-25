import { describe, expect, it } from 'vitest';
import { pointInPolygon, Point2D, polygonBooleanArea } from '@geom/index';
import { BlockDefinition, CadDocument, CadEntity, createBlankDocument } from './types';
import { clipEntitiesToPolygon, makeBaseProps, resolveInsertEntities } from './entityOps';
import {
  computeSuperHatch,
  computeSuperHatchAreas,
  formatSuperHatchSummary,
  getLastSuperHatchWorkSteps,
  keyholeMerge,
  libraryItemForUnits,
  libraryItemInDrawing,
  registerSuperHatchBlocks,
  superHatchItemSize,
  superHatchMaterialListTsv,
} from './superHatch';
import {
  detectFillArea,
  FILL_HOVER_MAX_ENTITIES,
  fillAreaOfShape,
  countSelectedHoles,
  getFillAreaWorkSteps,
  normalizeFillLoops,
  boundaryCrossingEstimate,
  fillTargetLayer,
  groupSelectedFillAreas,
  hoverFillArea,
  pointInLoops,
  resetFillAreaHoverCache,
  resetFillAreaWorkSteps,
} from './fillArea';
import { expectWorkCheaperThan, expectWorkGrowth } from '../../test-support/workCount';

function rectLoop(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function circleLoop(cx: number, cy: number, r: number, n = 48): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

function tileBlock(name: string, w: number, h: number): BlockDefinition {
  const doc = createBlankDocument('t');
  return {
    name,
    basePoint: { x: 0, y: 0 },
    entities: [
      {
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: true,
        vertices: rectLoop(0, 0, w, h),
      } as CadEntity,
    ],
  };
}

function docWithBlocks(...blocks: BlockDefinition[]): CadDocument {
  const doc = createBlankDocument('sh');
  return { ...doc, settings: { ...doc.settings, units: 'cm' }, blocks: Object.fromEntries(blocks.map((b) => [b.name, b])) };
}

describe('SUPERHATCH engine', () => {
  it('never places items inside a hole (terrace with a tree)', () => {
    const doc = docWithBlocks(tileBlock('FLISE', 50, 50));
    const outer = rectLoop(0, 0, 400, 300);
    const hole = circleLoop(200, 150, 40);
    const res = computeSuperHatch(doc, [outer, hole], {
      items: ['FLISE'], mix: 'alternate', spacingMode: 'joint', spacingX: 0, spacingY: 0,
      pattern: 'grid', angleDeg: 0, edge: 'cut', align: 'corner',
    });
    expect(res.error).toBeUndefined();
    expect(res.stats.total).toBeGreaterThan(40);
    // Every resolved piece of geometry must stay outside the hole and inside the terrace.
    for (const ins of res.inserts) {
      let children = resolveInsertEntities(ins, doc);
      if (ins.clipPolygon) children = clipEntitiesToPolygon(children, ins.clipPolygon, doc);
      for (const ch of children) {
        const pts: Point2D[] =
          ch.type === 'polyline' ? ch.vertices : ch.type === 'line' ? [ch.p1, ch.p2] : [];
        // A clipped edge may run along the hole boundary; test its midpoints too.
        for (let k = 0; k + 1 < pts.length; k++) {
          const m = { x: (pts[k].x + pts[k + 1].x) / 2, y: (pts[k].y + pts[k + 1].y) / 2 };
          expect(Math.hypot(m.x - 200, m.y - 150)).toBeGreaterThan(40 - 1.5);
        }
        for (const p of pts) {
          const r = Math.hypot(p.x - 200, p.y - 150);
          expect(r).toBeGreaterThan(40 - 1.5);
          expect(p.x).toBeGreaterThanOrEqual(-1e-6);
          expect(p.x).toBeLessThanOrEqual(400 + 1e-6);
        }
      }
    }
    // Area bookkeeping: 400×300 minus the circle; covered area equals the filled area for a 0 joint.
    const expected = 400 * 300 - Math.PI * 40 * 40;
    expect(res.stats.fillArea).toBeGreaterThan(expected * 0.99);
    expect(res.stats.fillArea).toBeLessThan(expected * 1.01);
    expect(Math.abs(res.stats.coveredArea - res.stats.fillArea) / res.stats.fillArea).toBeLessThan(0.01);
    // Tiles touching the tree are cut (clipped), tiles fully clear are whole.
    expect(res.stats.cut).toBeGreaterThan(0);
    expect(res.stats.whole).toBeGreaterThan(0);
  });

  it('a tile surrounding a small hole gets one keyhole clip polygon', () => {
    const doc = docWithBlocks(tileBlock('T', 100, 100));
    const res = computeSuperHatch(doc, [rectLoop(0, 0, 100, 100), circleLoop(50, 50, 10, 24)], {
      items: ['T'], mix: 'alternate', spacingMode: 'joint', spacingX: 0, spacingY: 0,
      pattern: 'grid', angleDeg: 0, edge: 'cut', align: 'corner',
    });
    expect(res.stats.total).toBe(1);
    expect(res.stats.cut).toBe(1);
    const clip = res.inserts[0].clipPolygon!;
    expect(pointInPolygon({ x: 50, y: 50 }, clip)).toBe(false);
    expect(pointInPolygon({ x: 5, y: 5 }, clip)).toBe(true);
  });

  it('joint vs centre-to-centre spacing', () => {
    const doc = docWithBlocks(tileBlock('FLISE', 50, 50));
    const area = [rectLoop(0, 0, 300, 300)];
    const joint = computeSuperHatch(doc, area, {
      items: ['FLISE'], mix: 'alternate', spacingMode: 'joint', spacingX: 10, spacingY: 10,
      pattern: 'grid', angleDeg: 0, edge: 'whole', align: 'corner',
    });
    expect(joint.stats.pitchX).toBe(60);
    expect(joint.stats.whole).toBe(25); // 0,60,…,240 → 5 × 5 whole tiles
    const cc = computeSuperHatch(doc, area, {
      items: ['FLISE'], mix: 'alternate', spacingMode: 'center', spacingX: 60, spacingY: 60,
      pattern: 'grid', angleDeg: 0, edge: 'whole', align: 'corner',
    });
    expect(cc.stats.pitchX).toBe(60);
    expect(cc.stats.whole).toBe(joint.stats.whole);
  });

  it('running bond offsets every other row by half an item', () => {
    const doc = docWithBlocks(tileBlock('STEN', 20, 10));
    const res = computeSuperHatch(doc, [rectLoop(0, 0, 100, 40)], {
      items: ['STEN'], mix: 'alternate', spacingMode: 'joint', spacingX: 0, spacingY: 0,
      pattern: 'running', angleDeg: 0, edge: 'cut', align: 'corner',
    });
    const rowXs = (y: number) =>
      res.inserts
        .filter((i) => Math.abs(i.position.y - y) < 1e-6)
        .map((i) => i.position.x)
        .sort((a, b) => a - b);
    expect(rowXs(0)[0]).toBeCloseTo(0, 6);
    expect(rowXs(10).some((x) => Math.abs(x - 10) < 1e-6)).toBe(true);
    // 5 per even row + 6 (2 cut halves) per odd row
    expect(res.stats.total).toBe(5 + 6 + 5 + 6);
    expect(res.stats.cut).toBe(4);
  });

  it('custom item (any block) and mixed items are counted per item', () => {
    const plant = docWithBlocks(tileBlock('A', 30, 30), tileBlock('B', 30, 30));
    const res = computeSuperHatch(plant, [rectLoop(0, 0, 300, 200)], {
      items: ['A', 'B'], mix: 'alternate', spacingMode: 'center', spacingX: 50, spacingY: 50,
      pattern: 'grid', angleDeg: 0, edge: 'center', align: 'center',
    });
    const a = res.stats.perItem.find((s) => s.name === 'A')!;
    const b = res.stats.perItem.find((s) => s.name === 'B')!;
    expect(a.whole + b.whole).toBe(res.stats.total);
    expect(Math.abs(a.whole - b.whole)).toBeLessThanOrEqual(1);
    expect(res.inserts.every((i) => !i.clipPolygon)).toBe(true);
    const summary = formatSuperHatchSummary(res.stats, 'cm');
    expect(summary).toContain('× A');
    expect(summary).toContain('6.00 m²');
    expect(superHatchMaterialListTsv(res.stats, 'cm')).toContain('Total\t');
  });

  it('rotated pattern still keeps all item centres inside', () => {
    const doc = docWithBlocks(tileBlock('FLISE', 40, 40));
    const loops = [rectLoop(0, 0, 400, 300)];
    const res = computeSuperHatch(doc, loops, {
      items: ['FLISE'], mix: 'alternate', spacingMode: 'joint', spacingX: 2, spacingY: 2,
      pattern: 'grid', angleDeg: 45, edge: 'cut', align: 'center',
    });
    expect(res.stats.total).toBeGreaterThan(50);
    expect(res.inserts.every((i) => Math.abs(i.rotation - Math.PI / 4) < 1e-9)).toBe(true);
  });

  it('registers library symbols used as items, and reports clear errors', () => {
    const doc = docWithBlocks();
    const lib = tileBlock('LIB_PLANT', 20, 20);
    const next = registerSuperHatchBlocks(doc, ['LIB_PLANT'], { LIB_PLANT: lib });
    expect(next.blocks.LIB_PLANT).toBeDefined();
    expect(next.blocks.LIB_PLANT).not.toBe(lib);
    const none = computeSuperHatch(doc, [rectLoop(0, 0, 10, 10)], {
      items: ['MISSING'], mix: 'alternate', spacingMode: 'joint', spacingX: 0, spacingY: 0,
      pattern: 'grid', angleDeg: 0, edge: 'cut', align: 'corner',
    });
    expect(none.error).toMatch(/Choose at least one item/);
    const tooMany = computeSuperHatch(next, [rectLoop(0, 0, 1e6, 1e6)], {
      items: ['LIB_PLANT'], mix: 'alternate', spacingMode: 'joint', spacingX: 0, spacingY: 0,
      pattern: 'grid', angleDeg: 0, edge: 'cut', align: 'corner',
    });
    expect(tooMany.error).toMatch(/Too many items/);
  });

  it('keyhole merge keeps the hole outside', () => {
    const merged = keyholeMerge(rectLoop(0, 0, 10, 10), [rectLoop(4, 4, 2, 2).reverse()]);
    expect(pointInPolygon({ x: 5, y: 5 }, merged)).toBe(false);
    expect(pointInPolygon({ x: 1, y: 1 }, merged)).toBe(true);
  });
});

const cutOpts = {
  mix: 'alternate' as const, spacingMode: 'joint' as const, spacingX: 0, spacingY: 0,
  pattern: 'grid' as const, angleDeg: 0, edge: 'cut' as const, align: 'corner' as const,
};

/** A square plate drawn as a closed polyline with a k x k grid of separate circle holes (the original case k = 30). */
function circleHolePlate(k: number): CadEntity[] {
  const d = createBlankDocument('p');
  const ents: CadEntity[] = [{ ...makeBaseProps(d), type: 'polyline', closed: true, vertices: rectLoop(0, 0, 20 * k + 10, 20 * k + 10) } as CadEntity];
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
    ents.push({ ...makeBaseProps(d), type: 'circle', center: { x: 15 + i * 20, y: 15 + j * 20 }, radius: 4 } as CadEntity);
  }
  return ents;
}
/** Plate side for a number of holes (225 -> 15, 900 -> 30). */
const plateSide = (holes: number) => Math.round(Math.sqrt(holes));

/** Every placed item, after clipping, stays inside the area (outer minus holes). */
function expectInside(doc: CadDocument, inserts: ReturnType<typeof computeSuperHatch>['inserts'], loops: Point2D[][]) {
  for (const ins of inserts) {
    let kids = resolveInsertEntities(ins, doc);
    if (ins.clipPolygon) kids = clipEntitiesToPolygon(kids, ins.clipPolygon, doc);
    for (const k of kids) {
      const pts: Point2D[] = k.type === 'polyline' ? k.vertices : k.type === 'line' ? [k.p1, k.p2] : [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const m = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 };
        // Midpoints on the boundary are fine; nudge towards the item centre-free test with a tolerance.
        const onEdge = loops.some((l) => l.some((a, j) => {
          const b = l[(j + 1) % l.length];
          const t = Math.max(0, Math.min(1, ((m.x - a.x) * (b.x - a.x) + (m.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1)));
          return Math.hypot(a.x + t * (b.x - a.x) - m.x, a.y + t * (b.y - a.y) - m.y) < 1e-6;
        }));
        if (!onEdge) expect(pointInLoops(m, loops)).toBe(true);
      }
    }
  }
}

describe('SUPERHATCH edge cases (council round 1)', () => {
  it('a tile touching the boundary only at a corner or along a side is measured, not guessed', () => {
    const doc = docWithBlocks(tileBlock('T', 50, 50));
    const area = [rectLoop(0, 0, 80, 50)];
    const res = computeSuperHatch(doc, area, { items: ['T'], ...cutOpts });
    expect(res.stats.whole).toBe(1);
    expect(res.stats.cut).toBe(1);
    expect(res.stats.coveredArea).toBeCloseTo(4000, 6);
    expectInside(doc, res.inserts, area);
  });

  it('diagonal edge through tile corners cuts the tile (45° triangle)', () => {
    const doc = docWithBlocks(tileBlock('T', 50, 50));
    const tri = [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]];
    const res = computeSuperHatch(doc, tri, { items: ['T'], ...cutOpts });
    expect(res.stats.coveredArea).toBeCloseTo(5000, 6);
    expectInside(doc, res.inserts, tri);
  });

  it('a hole whose corners lie on tile edges is left empty', () => {
    const doc = docWithBlocks(tileBlock('T', 50, 50));
    const loops = [rectLoop(0, 0, 100, 100), [{ x: 0, y: 50 }, { x: 50, y: 50 }, { x: 25, y: 0 }]];
    const res = computeSuperHatch(doc, loops, { items: ['T'], ...cutOpts });
    expect(res.stats.coveredArea).toBeCloseTo(10000 - 1250, 6);
    expectInside(doc, res.inserts, loops);
  });

  it('exact fit with "only whole items" keeps the touching tiles', () => {
    const doc = docWithBlocks(tileBlock('T', 50, 50));
    const res = computeSuperHatch(doc, [rectLoop(0, 0, 100, 100)], { items: ['T'], ...cutOpts, edge: 'whole' });
    expect(res.stats.whole).toBe(4);
  });

  it('mixed sizes: each item is judged by its own footprint, covered area never exceeds the area', () => {
    const doc = docWithBlocks(tileBlock('BIG', 50, 50), tileBlock('SMALL', 10, 10));
    const area = [rectLoop(0, 0, 55, 45)];
    const res = computeSuperHatch(doc, area, { items: ['BIG', 'SMALL'], ...cutOpts });
    expect(res.stats.coveredArea).toBeLessThanOrEqual(55 * 45 + 1e-6);
    for (const ins of res.inserts) {
      if (!ins.clipPolygon) continue;
      const kids = clipEntitiesToPolygon(resolveInsertEntities(ins, doc), ins.clipPolygon, doc);
      expect(kids.length).toBeGreaterThan(0); // never a counted item that is invisible after clipping
    }
  });

  it('random rotation with whole items never sticks out', () => {
    const doc = docWithBlocks(tileBlock('BAR', 100, 20));
    const res = computeSuperHatch(doc, [rectLoop(0, 0, 100, 20)], {
      items: ['BAR'], ...cutOpts, edge: 'whole', randomRotation: true,
    });
    expect(res.stats.total).toBe(0);
  });

  it('nested blocks are measured at their true size', () => {
    const bar = tileBlock('BAR', 100, 20);
    const outer: BlockDefinition = {
      name: 'OUTER',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(createBlankDocument('n')), type: 'insert', blockName: 'BAR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
    };
    const doc = docWithBlocks(bar, outer);
    const size = superHatchItemSize(doc, doc.blocks, 'OUTER');
    expect(size.width).toBeCloseTo(100, 6);
    expect(size.height).toBeCloseTo(20, 6);
  });

  it('library symbols (mm) are scaled to the drawing units', () => {
    const plant = tileBlock('PLANT', 600, 600);
    const inM = libraryItemForUnits(plant, 'm');
    const doc = { ...createBlankDocument('m'), settings: { ...createBlankDocument('m').settings, units: 'm' as const } };
    const size = superHatchItemSize(doc, { PLANT: inM }, 'PLANT');
    expect(size.width).toBeCloseTo(0.6, 9);
    const res = computeSuperHatch(doc, [rectLoop(0, 0, 3, 2)], { items: ['PLANT'], ...cutOpts, edge: 'center' }, { PLANT: inM });
    expect(res.error).toBeUndefined();
    expect(res.stats.total).toBe(15);
    expect(libraryItemForUnits(plant, 'mm')).toBe(plant);
  });
});

describe('fill selected shapes = the dialog count', () => {
  const d0 = createBlankDocument('g');
  const terrace = { ...makeBaseProps(d0), type: 'polyline', closed: true, vertices: rectLoop(0, 0, 400, 300) } as CadEntity;
  const tree = { ...makeBaseProps(d0), type: 'circle', center: { x: 200, y: 150 }, radius: 40 } as CadEntity;

  it('a selected shape inside another selected shape is its hole', () => {
    const areas = groupSelectedFillAreas([terrace, tree]);
    expect(areas).toHaveLength(1);
    expect(areas[0]).toHaveLength(2);
    const doc = docWithBlocks(tileBlock('FLISE', 50, 50));
    const multi = computeSuperHatchAreas(doc, areas, { items: ['FLISE'], ...cutOpts });
    const single = computeSuperHatch(doc, areas[0], { items: ['FLISE'], ...cutOpts });
    expect(multi.stats.total).toBe(single.stats.total);
    expect(Math.abs(multi.stats.fillArea - (400 * 300 - Math.PI * 1600))).toBeLessThan(40); // circle is polygonised
  });

  it('shapes side by side are separate areas; the sum is reported', () => {
    const a = { ...terrace, id: 'a', vertices: rectLoop(0, 0, 80, 80) } as CadEntity;
    const b = { ...terrace, id: 'b', vertices: rectLoop(200, 0, 80, 80) } as CadEntity;
    const areas = groupSelectedFillAreas([a, b]);
    expect(areas).toHaveLength(2);
    const doc = docWithBlocks(tileBlock('T', 50, 50));
    const multi = computeSuperHatchAreas(doc, areas, { items: ['T'], ...cutOpts });
    expect(multi.inserts.length).toBeGreaterThanOrEqual(multi.stats.total);
    expect(multi.stats.total).toBe(8);
  });

  it('overlapping selected shapes are joined into one area: the overlap is tiled once, not twice', () => {
    const a = { ...terrace, id: 'a', vertices: rectLoop(0, 0, 80, 80) } as CadEntity;
    const b = { ...terrace, id: 'b', vertices: rectLoop(40, 40, 80, 80) } as CadEntity;
    const areas = groupSelectedFillAreas([a, b]);
    expect(areas).toHaveLength(1);
    expect(polygonBooleanArea(areas[0])).toBeCloseTo(11200, 3);
    const doc = docWithBlocks(tileBlock('T', 10, 10));
    const res = computeSuperHatchAreas(doc, areas, { items: ['T'], ...cutOpts, spacingX: 0, spacingY: 0 });
    const keys = res.inserts.map((e) => `${e.position.x.toFixed(3)},${e.position.y.toFixed(3)}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(res.stats.total).toBe(112);
  });

  it('core HATCH area detection on a plate with 900 holes stays fast', () => {
    const base = createBlankDocument('p');
    const res = detectFillArea({ ...base, entities: circleHolePlate(30) }, { x: 2, y: 2 });
    expect(res.loops).toHaveLength(901);
    // Deterministic work-count growth in the holes (225 -> 900), 100% independent of CPU load; an O(n^2)
    // hole-against-hole geometry test multiplies work by ~16 and fails the default limit of 8.
    expectWorkGrowth({
      label: 'HATCH area detection on a plate with n circle holes',
      sizes: [225, 900],
      prepare: (holes) => ({ ...base, entities: circleHolePlate(plateSide(holes)) }),
      measure: (doc) => {
        resetFillAreaWorkSteps();
        return detectFillArea(doc, { x: 2, y: 2 });
      },
      readExtraSteps: getFillAreaWorkSteps,
      check: (r, holes) => expect(r.loops).toHaveLength(holes + 1),
    });
  });

  it('existing hatches in the selection are ignored', () => {
    const hatch = { ...makeBaseProps(d0), type: 'hatch', loops: [rectLoop(0, 0, 400, 300)], pattern: 'SOLID', scale: 1, angle: 0 } as CadEntity;
    expect(groupSelectedFillAreas([terrace, hatch])).toHaveLength(1);
  });
});

describe('shared fill-area detection', () => {
  it('a click inside a region with a hole finds the region (HATCH / GRADIENT / SUPERHATCH)', () => {
    const doc0 = createBlankDocument('r');
    const region = { ...makeBaseProps(doc0), type: 'region', loops: [rectLoop(0, 0, 400, 300), circleLoop(200, 150, 40).reverse()] } as CadEntity;
    const doc = { ...doc0, entities: [region] };
    const res = detectFillArea(doc, { x: 30, y: 30 });
    expect(res.loops).not.toBeNull();
    expect(res.loops!.length).toBe(2);
    expect(detectFillArea(doc, { x: 200, y: 150 }).loops).toBeNull();
    resetFillAreaHoverCache();
    expect(hoverFillArea(doc, { x: 30, y: 30 })?.length).toBe(2);
  });

  it('SuperHatch items never act as boundaries', () => {
    let doc = docWithBlocks(tileBlock('T', 50, 50));
    const terrace = { ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: rectLoop(0, 0, 400, 300) } as CadEntity;
    doc = { ...doc, entities: [terrace] };
    const fill = computeSuperHatch(doc, [terrace.type === 'polyline' ? terrace.vertices : []], { items: ['T'], ...cutOpts, spacingX: 5, spacingY: 5, groupId: 'g1' });
    doc = { ...doc, groups: { g1: { id: 'g1', name: 'SUPERHATCH_1', entityIds: fill.inserts.map((i) => i.id) } } as CadDocument['groups'], entities: [terrace, ...fill.inserts] };
    const res = detectFillArea(doc, { x: 20, y: 20 }); // inside a tile
    expect(res.loops).not.toBeNull();
    expect(Math.abs(res.loops![0][0].x) + Math.abs(res.loops![0][0].y)).toBeLessThan(1e6);
    const xs = res.loops!.flat().map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(400, 6); // the terrace, not a tile
  });

  it('hover outline is skipped on very large drawings', () => {
    const doc0 = createBlankDocument('big');
    const many = Array.from({ length: FILL_HOVER_MAX_ENTITIES + 1 }, (_, i) => ({ ...makeBaseProps(doc0), type: 'line', p1: { x: i, y: 0 }, p2: { x: i, y: 1 } }) as CadEntity);
    resetFillAreaHoverCache();
    expect(hoverFillArea({ ...doc0, entities: many }, { x: 0.5, y: 0.5 })).toBeNull();
  });

  it('finds outer boundary and island for a click inside a terrace with a tree circle', () => {
    const doc0 = createBlankDocument('fa');
    const terrace: CadEntity = { ...makeBaseProps(doc0), type: 'polyline', closed: true, vertices: rectLoop(0, 0, 400, 300) } as CadEntity;
    const tree: CadEntity = { ...makeBaseProps(doc0), type: 'circle', center: { x: 200, y: 150 }, radius: 40 } as CadEntity;
    const doc = { ...doc0, entities: [terrace, tree] };
    const res = detectFillArea(doc, { x: 50, y: 50 });
    expect(res.loops).not.toBeNull();
    expect(res.loops!.length).toBe(2);
    expect(pointInLoops({ x: 200, y: 150 }, res.loops!)).toBe(false);
    expect(pointInLoops({ x: 50, y: 50 }, res.loops!)).toBe(true);
    if ('associativeIds' in res) expect(res.associativeIds).toEqual([terrace.id, tree.id]);
  });

  it('fills never land on layer 0', () => {
    const doc = createBlankDocument('l');
    expect(doc.currentLayer).toBe('0');
    expect(fillTargetLayer(doc).layer).not.toBe('0');
    expect(fillTargetLayer({ ...doc, currentLayer: 'HAVE' }).layer).toBe('HAVE');
  });
});

describe('council round 2 regressions', () => {
  const d0 = createBlankDocument('r2');
  const poly = (id: string, l: Point2D[]) => ({ ...makeBaseProps(d0), id, type: 'polyline', closed: true, vertices: l }) as CadEntity;
  const circ = (id: string, x: number, y: number, r: number) => ({ ...makeBaseProps(d0), id, type: 'circle', center: { x, y }, radius: r }) as CadEntity;
  const region = (id: string, loops: Point2D[][]) => ({ ...makeBaseProps(d0), id, type: 'region', loops }) as CadEntity;

  it('library item baked for cm gets its own name, so the mm library block is never overwritten', () => {
    const plant = tileBlock('FURN-PLANT', 600, 600);
    const cm = libraryItemForUnits(plant, 'cm');
    expect(cm.name).toBe('FURN-PLANT_CM');
    const doc = { ...docWithBlocks(plant), settings: { ...d0.settings, units: 'cm' as const } };
    const next = registerSuperHatchBlocks(doc, [cm.name], { [cm.name]: cm });
    expect(superHatchItemSize(next, next.blocks, 'FURN-PLANT').width).toBeCloseTo(600, 6);
    expect(superHatchItemSize(next, next.blocks, 'FURN-PLANT_CM').width).toBeCloseTo(60, 6);
  });

  it('SUBTRACT with Keep originals: region + its kept cutter selected → the hole stays a hole', () => {
    const reg = region('reg', [rectLoop(0, 0, 400, 300), circleLoop(200, 150, 40).reverse()]);
    const kept = circ('tree', 200, 150, 40);
    const areas = groupSelectedFillAreas([reg, kept]);
    expect(areas).toHaveLength(1);
    expect(areas[0]).toHaveLength(2);
    expect(pointInLoops({ x: 200, y: 150 }, areas[0])).toBe(false);
  });

  it('round 7: a click inside a large circle drawn on a region fills the circle, not the band around it', () => {
    const doc = { ...d0, entities: [region('reg', [rectLoop(0, 0, 100, 100)]), circ('c', 50, 50, 45)] };
    const res = detectFillArea(doc, { x: 50, y: 50 });
    expect(res.loops).not.toBeNull();
    expect(pointInLoops({ x: 50, y: 50 }, res.loops!)).toBe(true);
    expect(Math.abs(polygonBooleanArea(res.loops!) / (Math.PI * 45 * 45) - 1)).toBeLessThan(0.005); // tessellated circle
    // Next to the circle the region band (with the circle as island) is filled.
    const band = detectFillArea(doc, { x: 2, y: 2 });
    expect(pointInLoops({ x: 50, y: 50 }, band.loops!)).toBe(false);
  });

  it('round 7: shapes selected inside a region cutout are islands, filled once (no double fill)', () => {
    const reg = region('reg', [rectLoop(0, 0, 100, 100), rectLoop(30, 30, 40, 40).reverse()]);
    const c = circ('c', 50, 50, 15);
    const d = circ('d', 50, 50, 5);
    const areas = groupSelectedFillAreas([reg, c, d]);
    const total = areas.reduce((n, a) => n + polygonBooleanArea(a), 0);
    expect(total).toBeCloseTo(8400 + Math.PI * (15 * 15 - 5 * 5), -1);
    expect(areas.filter((a) => pointInLoops({ x: 50, y: 50 }, a))).toHaveLength(0); // D is a hole of C
    expect(areas.filter((a) => pointInLoops({ x: 50, y: 60 }, a))).toHaveLength(1); // C filled once
    expect(countSelectedHoles([reg, c, d], areas)).toBe(1); // only D is a hole
    const island = groupSelectedFillAreas([reg, c]);
    expect(countSelectedHoles([reg, c], island)).toBe(0);
  });

  it('round 7: island mode Outer inside a region does not fill an island in the region cutout', () => {
    const reg = region('reg', [rectLoop(0, 0, 100, 100), rectLoop(30, 30, 40, 40).reverse()]);
    const doc = { ...d0, settings: { ...d0.settings, hatchIslandMode: 'outer' as const }, entities: [reg, circ('c', 50, 50, 10)] };
    const res = detectFillArea(doc, { x: 5, y: 5 });
    expect(polygonBooleanArea(res.loops!)).toBeCloseTo(8400, 0);
  });

  it('a region and the kept outline under it count once', () => {
    const reg = region('reg', [rectLoop(0, 0, 100, 100)]);
    expect(groupSelectedFillAreas([reg, poly('p', rectLoop(0, 0, 100, 100))])).toHaveLength(1);
  });

  it('a shape inside the second piece of a two-piece region is a hole of that piece', () => {
    const reg = region('reg', [rectLoop(0, 0, 100, 100), rectLoop(300, 0, 100, 100)]);
    const areas = groupSelectedFillAreas([reg, circ('c', 350, 50, 10)]);
    expect(areas).toHaveLength(2);
    const second = areas.find((a) => pointInLoops({ x: 320, y: 20 }, a))!;
    expect(pointInLoops({ x: 350, y: 50 }, second)).toBe(false);
  });

  it('a kept outline under its region: the click keeps the traced islands (tie goes to the trace)', () => {
    const terrace = poly('terrace', rectLoop(0, 0, 400, 300));
    const tree = circ('tree', 200, 150, 40);
    const doc = { ...d0, entities: [region('reg', [rectLoop(0, 0, 400, 300)]), terrace, tree] };
    const res = detectFillArea(doc, { x: 30, y: 30 });
    expect(res.loops?.length).toBe(2);
    if (res.loops) expect((res as { associativeIds: (string | null)[] }).associativeIds).toEqual(['terrace', 'tree']);
  });

  it('hover shows exactly what a click fills, also with island mode "ignore"', () => {
    const doc = { ...d0, settings: { ...d0.settings, hatchIslandMode: 'ignore' as const }, entities: [poly('t', rectLoop(0, 0, 400, 300)), circ('c', 200, 150, 40)] };
    resetFillAreaHoverCache();
    expect(hoverFillArea(doc, { x: 30, y: 30 })?.length).toBe(detectFillArea(doc, { x: 30, y: 30 }).loops?.length);
  });

  it('many holes stay fast (12 holes, 4800 cells)', () => {
    const loops = [rectLoop(0, 0, 400, 300)];
    for (let i = 0; i < 12; i++) loops.push(circleLoop(40 + (i % 4) * 100, 60 + Math.floor(i / 4) * 90, 20).reverse());
    const res = computeSuperHatch(docWithBlocks(tileBlock('T', 5, 5)), loops, { items: ['T'], ...cutOpts });
    expect(res.stats.total).toBeGreaterThan(4000);
    // Deterministic work-count growth in the cells (10 mm tiles: 1,200 cells; 5 mm tiles: 4,800 cells) with the
    // same 12 holes; a per-cell test against every other cell or unprefiltered boolean per cell grows faster and fails.
    expectWorkGrowth({
      label: 'SuperHatch with 12 holes and n cells',
      sizes: [1200, 4800],
      prepare: (cells) => docWithBlocks(tileBlock('T', cells === 4800 ? 5 : 10, cells === 4800 ? 5 : 10)),
      measure: (doc) => computeSuperHatch(doc, loops, { items: ['T'], ...cutOpts }),
      readExtraSteps: getLastSuperHatchWorkSteps,
      check: (r, cells) => expect(r.stats.total).toBeGreaterThan(cells * 0.85),
      maxRatio: 4 ** 1.25,
    });
  });
});

describe('council round 3 regressions', () => {
  it('two different cutouts with the same area and box are both holes (not one duplicate)', () => {
    const doc = createBlankDocument('t');
    const poly = (vs: Point2D[]) => ({ ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: vs }) as CadEntity;
    const square = poly(rectLoop(0, 0, 100, 100));
    const triA = poly([{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 10, y: 50 }]);
    const triB = poly([{ x: 50, y: 10 }, { x: 50, y: 50 }, { x: 10, y: 50 }]);
    const areas = groupSelectedFillAreas([square, triA, triB]);
    expect(areas).toHaveLength(1);
    expect(areas[0]).toHaveLength(3);
    expect(polygonBooleanArea(areas[0])).toBeCloseTo(8400, 3);
  });

  it('a two-piece region: click inside or next to the small piece fills only that piece', () => {
    const doc0 = createBlankDocument('r');
    const region = { ...makeBaseProps(doc0), type: 'region', loops: [rectLoop(0, 0, 400, 300), rectLoop(800, 0, 100, 100)] } as CadEntity;
    const doc = { ...doc0, entities: [region] };
    const inside = detectFillArea(doc, { x: 850, y: 50 });
    expect(inside.loops).toHaveLength(1);
    expect(polygonBooleanArea(inside.loops!)).toBeCloseTo(10000, 3);
    const big = detectFillArea(doc, { x: 50, y: 50 });
    expect(polygonBooleanArea(big.loops!)).toBeCloseTo(120000, 3);
    const edge = fillAreaOfShape(doc, region, { x: 901, y: 50 });
    expect(edge && polygonBooleanArea(edge)).toBeCloseTo(10000, 3);
    resetFillAreaHoverCache();
    expect(polygonBooleanArea(hoverFillArea(doc, { x: 850, y: 50 })!)).toBeCloseTo(10000, 3);
  });

  it('hover returns the same array while the cursor stays in the same area (layout cache keeps hitting)', () => {
    const doc0 = createBlankDocument('h');
    const terrace = { ...makeBaseProps(doc0), type: 'polyline', closed: true, vertices: rectLoop(0, 0, 400, 300) } as CadEntity;
    const tree = { ...makeBaseProps(doc0), type: 'circle', center: { x: 200, y: 150 }, radius: 40 } as CadEntity;
    const doc = { ...doc0, entities: [terrace, tree] };
    resetFillAreaHoverCache();
    const a = hoverFillArea(doc, { x: 30, y: 30 });
    const b = hoverFillArea({ ...doc }, { x: 350, y: 250 }); // new doc object (pan/zoom), same geometry
    expect(a).not.toBeNull();
    expect(b).toBe(a);
  });

  it('the dialog counts only selected shapes that really became holes (a duplicate outline is not a hole)', () => {
    const doc = createBlankDocument('c');
    const poly = (vs: Point2D[]) => ({ ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: vs }) as CadEntity;
    const terrace = poly(rectLoop(0, 0, 400, 300));
    const dup = poly(rectLoop(0, 0, 400, 300));
    const tree = { ...makeBaseProps(doc), type: 'circle', center: { x: 200, y: 150 }, radius: 40 } as CadEntity;
    const ents = [terrace, dup, tree];
    expect(countSelectedHoles(ents, groupSelectedFillAreas(ents))).toBe(1);
  });

  it('a library symbol baked to a unit is the same object on every search (card cache hits)', () => {
    const def = tileBlock('LIB', 40, 40);
    expect(libraryItemForUnits(def, 'cm')).toBe(libraryItemForUnits(def, 'cm'));
  });

  it('hover honours the HATCH gap tolerance like the click', () => {
    const doc0 = createBlankDocument('g');
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      ({ ...makeBaseProps(doc0), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
    // Square with a 1-unit gap in the top edge.
    const ents = [line(0, 0, 100, 0), line(100, 0, 100, 100), line(100, 100, 51, 100), line(50, 100, 0, 100), line(0, 100, 0, 0)];
    const doc = { ...doc0, entities: ents, settings: { ...doc0.settings, hatchGapTolerance: 2 } };
    expect(detectFillArea(doc, { x: 50, y: 50 }).loops).not.toBeNull();
    resetFillAreaHoverCache();
    expect(hoverFillArea(doc, { x: 50, y: 50 })).not.toBeNull();
  });
});

describe('council round 4 regressions', () => {
  const poly = (doc: CadDocument, vs: Point2D[]) => ({ ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: vs }) as CadEntity;

  it('overlapping selected cutouts are one hole: their overlap is not filled', () => {
    const doc = docWithBlocks(tileBlock('T', 10, 10));
    const ents = [poly(doc, rectLoop(0, 0, 100, 100)), poly(doc, rectLoop(10, 10, 40, 40)), poly(doc, rectLoop(30, 10, 40, 40))];
    const areas = groupSelectedFillAreas(ents);
    expect(areas).toHaveLength(1);
    expect(polygonBooleanArea(areas[0])).toBeCloseTo(10000 - 2400, 3);
    const res = computeSuperHatch(doc, areas[0], { items: ['T'], ...cutOpts, spacingX: 0, spacingY: 0 });
    // Nothing at the centre of the overlap (40, 30).
    expect(res.inserts.some((e) => !e.clipPolygon && e.position.x <= 40 && e.position.x + 10 >= 40 && e.position.y <= 30 && e.position.y + 10 >= 30)).toBe(false);
    expect(res.inserts.some((e) => e.clipPolygon && pointInPolygon({ x: 40, y: 30 }, e.clipPolygon))).toBe(false);
    expect(res.stats.total).toBe(76);
  });

  it('two identical cutouts do not cancel each other', () => {
    const outer = rectLoop(0, 0, 100, 100);
    const hole = rectLoop(20, 20, 30, 30);
    const n = normalizeFillLoops([outer, hole, hole.map((p) => ({ ...p }))]);
    expect(n).toHaveLength(2);
    expect(polygonBooleanArea(n)).toBeCloseTo(9100, 3);
    const same = [outer, hole];
    expect(normalizeFillLoops(same)).toBe(same);
  });

  it('edge click and inside click fill the same area (island inside a hole is filled again)', () => {
    const doc0 = createBlankDocument('e');
    const square = poly(doc0, rectLoop(0, 0, 100, 100));
    const doc = { ...doc0, entities: [square, poly(doc0, rectLoop(20, 20, 60, 60)), poly(doc0, rectLoop(40, 40, 20, 20))] };
    const inside = detectFillArea(doc, { x: 10, y: 10 });
    const edge = fillAreaOfShape(doc, square, { x: 0.5, y: 50 });
    expect(polygonBooleanArea(inside.loops!)).toBeCloseTo(6800, 3);
    expect(polygonBooleanArea(edge!)).toBeCloseTo(6800, 3);
  });

  it('hover is skipped before tracing on dense crossing grids (the click still works)', () => {
    const doc0 = createBlankDocument('g');
    // An m x m grid of 10 mm cells drawn as 2m crossing lines (the original case had m = 200)
    const grid = (m: number) => {
      const ents: CadEntity[] = [];
      for (let i = 0; i < m; i++) {
        ents.push({ ...makeBaseProps(doc0), type: 'line', p1: { x: 0, y: i * 10 }, p2: { x: m * 10, y: i * 10 } } as CadEntity);
        ents.push({ ...makeBaseProps(doc0), type: 'line', p1: { x: i * 10, y: 0 }, p2: { x: i * 10, y: m * 10 } } as CadEntity);
      }
      return { ...doc0, entities: ents };
    };
    const doc = grid(200);
    resetFillAreaHoverCache();
    expect(boundaryCrossingEstimate(doc)).toBeGreaterThan(12000);
    expect(hoverFillArea(doc, { x: 15, y: 15 })).toBeNull();
    expect(detectFillArea(doc, { x: 15, y: 15 }).loops).not.toBeNull();
    // Skipping happens before tracing, so on the same grid the hover does a tiny fraction of the work of the click.
    expectWorkCheaperThan({
      label: 'dense-grid hover skip vs click on a 120 x 120 grid (14,400 crossings)',
      cheap: {
        name: 'hover',
        prepare: () => {
          resetFillAreaHoverCache();
          return grid(120);
        },
        measure: (d) => {
          resetFillAreaWorkSteps();
          return hoverFillArea(d, { x: 15, y: 15 });
        },
      },
      costly: {
        name: 'click',
        prepare: () => grid(120),
        measure: (d) => {
          resetFillAreaWorkSteps();
          return detectFillArea(d, { x: 15, y: 15 });
        },
      },
      readExtraSteps: getFillAreaWorkSteps,
      maxRatio: 0.2,
    });
  });
});

describe('council round 5: hover estimate and hole count', () => {
  it('a zig-zag grid drawn as two long polylines counts as dense (one box per segment)', () => {
    const d = createBlankDocument('z');
    const h: Point2D[] = [];
    const v: Point2D[] = [];
    for (let i = 0; i < 200; i++) {
      h.push({ x: i % 2 ? 2000 : 0, y: i * 10 }, { x: i % 2 ? 0 : 2000, y: i * 10 });
      v.push({ x: i * 10, y: i % 2 ? 2000 : 0 }, { x: i * 10, y: i % 2 ? 0 : 2000 });
    }
    const doc = {
      ...d,
      entities: [
        { ...makeBaseProps(d), type: 'polyline', closed: false, vertices: h } as CadEntity,
        { ...makeBaseProps(d), type: 'polyline', closed: false, vertices: v } as CadEntity,
      ],
    };
    expect(boundaryCrossingEstimate(doc)).toBeGreaterThan(12000);
  });

  it('the estimate follows layer visibility (same entities, new layer table)', () => {
    const d = createBlankDocument('l');
    const ents: CadEntity[] = [];
    for (let i = 0; i < 150; i++) {
      ents.push({ ...makeBaseProps(d), layer: 'GRID', type: 'line', p1: { x: 0, y: i * 10 }, p2: { x: 1500, y: i * 10 } } as CadEntity);
      ents.push({ ...makeBaseProps(d), layer: 'GRID', type: 'line', p1: { x: i * 10, y: 0 }, p2: { x: i * 10, y: 1500 } } as CadEntity);
    }
    const grid = { ...d.layers[0], name: 'GRID' };
    const shown = { ...d, layers: [...d.layers, grid], entities: ents };
    expect(boundaryCrossingEstimate(shown)).toBeGreaterThan(12000);
    const hidden = { ...shown, layers: [...d.layers, { ...grid, visible: false }] };
    expect(boundaryCrossingEstimate(hidden)).toBe(0);
  });

  it('two overlapping selected cutouts merged into one hole are both counted as holes', () => {
    const d = createBlankDocument('h');
    const poly = (vs: Point2D[]) => ({ ...makeBaseProps(d), type: 'polyline', closed: true, vertices: vs }) as CadEntity;
    const ents = [poly(rectLoop(0, 0, 100, 100)), poly(rectLoop(10, 10, 40, 40)), poly(rectLoop(30, 10, 40, 40))];
    expect(countSelectedHoles(ents, groupSelectedFillAreas(ents))).toBe(2);
  });
});

describe('council round 6: grouping order and speed', () => {
  it('two overlapping slabs + a cutout in their overlap: one area with one hole, nothing tiled in the cutout', () => {
    const d = docWithBlocks(tileBlock('T', 10, 10));
    const poly = (vs: Point2D[]) => ({ ...makeBaseProps(d), type: 'polyline', closed: true, vertices: vs }) as CadEntity;
    const hole = { ...makeBaseProps(d), type: 'circle', center: { x: 80, y: 25 }, radius: 10 } as CadEntity;
    const ents = [poly(rectLoop(0, 0, 100, 50)), poly(rectLoop(60, 0, 100, 50)), hole];
    const areas = groupSelectedFillAreas(ents);
    expect(areas).toHaveLength(1);
    expect(areas[0]).toHaveLength(2);
    expect(Math.abs(polygonBooleanArea(areas[0]) - (8000 - Math.PI * 100))).toBeLessThan(5);
    expect(countSelectedHoles(ents, areas)).toBe(1);
    const res = computeSuperHatchAreas(d, areas, { items: ['T'], ...cutOpts, spacingX: 0, spacingY: 0 });
    expect(res.inserts.some((e) => !e.clipPolygon && Math.hypot(e.position.x + 5 - 80, e.position.y + 5 - 25) < 8)).toBe(false);
  });

  it('a selected plate with 900 selected holes is grouped and counted quickly (dialog stays responsive)', () => {
    const groupAndCount = (ents: CadEntity[]) => {
      const areas = groupSelectedFillAreas(ents);
      return { areas, holes: countSelectedHoles(ents, areas) };
    };
    const r = groupAndCount(circleHolePlate(30));
    expect(r.areas).toHaveLength(1);
    expect(r.holes).toBe(900);
    // Deterministic work-count growth in the holes (225 -> 900): grouping and counting separate circle holes
    // stay within O(n^2) (ratio <= 16-20); a regression to cubic or unprefiltered booleans fails 4^2.5 (32).
    expectWorkGrowth({
      label: 'grouping and counting a plate with n selected circle holes',
      sizes: [225, 900],
      prepare: (holes) => circleHolePlate(plateSide(holes)),
      measure: (ents) => {
        resetFillAreaWorkSteps();
        return groupAndCount(ents);
      },
      readExtraSteps: getFillAreaWorkSteps,
      check: (g, holes) => expect(g.holes).toBe(holes),
      maxRatio: 4 ** 2.5,
    });
  });
});

describe('council round 7 (Sol): seams, partial region overlap, regions with many holes', () => {
  const d0 = createBlankDocument('r7');
  const poly = (id: string, l: Point2D[]) => ({ ...makeBaseProps(d0), id, type: 'polyline', closed: true, vertices: l }) as CadEntity;
  const region = (id: string, loops: Point2D[][]) => ({ ...makeBaseProps(d0), id, type: 'region', loops }) as CadEntity;

  it('a selected cutout inside one slab that crosses the seam of an overlapping slab stays a hole', () => {
    const a = poly('a', rectLoop(0, 0, 100, 100));
    const b = poly('b', rectLoop(60, 0, 100, 100));
    const h = poly('h', rectLoop(50, 40, 20, 20)); // inside a, crosses b's left edge
    const areas = groupSelectedFillAreas([a, b, h]);
    expect(areas).toHaveLength(1);
    expect(polygonBooleanArea(areas[0])).toBeCloseTo(16000 - 400, 3);
    expect(pointInLoops({ x: 60, y: 50 }, areas[0])).toBe(false);
    expect(countSelectedHoles([a, b, h], areas)).toBe(1);
  });

  it('a click in a rectangle that overlaps the frame of a hollow region fills the rectangle, not the region', () => {
    const frame = region('f', [rectLoop(0, 0, 100, 100), rectLoop(1, 1, 98, 98).reverse()]);
    const doc = { ...d0, entities: [frame, poly('r', rectLoop(80, 30, 40, 40))] };
    const res = detectFillArea(doc, { x: 99.5, y: 50 });
    expect(res.loops).not.toBeNull();
    expect('fromRegion' in res && res.fromRegion).toBe(false);
    expect(pointInLoops({ x: 5, y: 50 }, res.loops!)).toBe(false); // the far side of the frame is not filled
  });

  it('first hover and grouping over one region with 900 existing holes stay fast', () => {
    // A plate region with a k x k grid of small round holes (the original case had k = 30)
    const holePlate = (k: number) => {
      const holes: Point2D[][] = [];
      for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) holes.push(circleLoop(15 + i * 20, 15 + j * 20, 4, 24).reverse());
      return region('plate', [rectLoop(0, 0, 20 * k + 10, 20 * k + 10), ...holes]);
    };
    const reg = holePlate(30);
    resetFillAreaHoverCache();
    expect(hoverFillArea({ ...d0, entities: [reg] }, { x: 2, y: 2 })).toHaveLength(901);
    const areas = groupSelectedFillAreas([reg]);
    expect(areas).toHaveLength(1);
    expect(areas[0]).toHaveLength(901);
    // Sizes are holes (15 x 15 and 30 x 30). Box prefiltering keeps geometry work near-linear (~4.5x for 4x holes);
    // removing box prefiltering tests every hole loop against every other (~15.1x) and fails the limit of 8.
    const side = (holes: number) => Math.round(Math.sqrt(holes));
    expectWorkGrowth({
      label: 'first hover over a region with many holes',
      sizes: [225, 900],
      prepare: (holes) => {
        resetFillAreaHoverCache();
        return { ...d0, entities: [holePlate(side(holes))] };
      },
      measure: (doc) => {
        resetFillAreaWorkSteps();
        return hoverFillArea(doc, { x: 2, y: 2 });
      },
      readExtraSteps: getFillAreaWorkSteps,
      check: (loops, holes) => expect(loops).toHaveLength(holes + 1),
      maxRatio: 8,
    });
    expectWorkGrowth({
      label: 'grouping a region with many holes',
      sizes: [225, 900],
      prepare: (holes) => [holePlate(side(holes))],
      measure: (regs) => {
        resetFillAreaWorkSteps();
        return groupSelectedFillAreas(regs);
      },
      readExtraSteps: getFillAreaWorkSteps,
      check: (groups, holes) => expect(groups[0]).toHaveLength(holes + 1),
      maxRatio: 8,
    });
  });
});

describe('council round 8 (Neon): Keep-originals SUBTRACT + island in the cutout', () => {
  const d0 = createBlankDocument('r8');
  const poly = (id: string, l: Point2D[]) => ({ ...makeBaseProps(d0), id, type: 'polyline', closed: true, vertices: l }) as CadEntity;
  const circ = (id: string, x: number, y: number, r: number) => ({ ...makeBaseProps(d0), id, type: 'circle', center: { x, y }, radius: r }) as CadEntity;
  const reg = { ...makeBaseProps(d0), id: 'reg', type: 'region', loops: [rectLoop(0, 0, 100, 100), rectLoop(30, 30, 40, 40).reverse()] } as CadEntity;
  const S = poly('S', rectLoop(0, 0, 100, 100));
  const K = poly('K', rectLoop(30, 30, 40, 40));
  const I = circ('I', 50, 50, 10);
  const island = (a: Point2D[][]) => pointInLoops({ x: 50, y: 50 }, a);

  it('select all: the island is filled, the cutout is one hole', () => {
    const ents = [reg, S, K, I];
    const areas = groupSelectedFillAreas(ents);
    const total = areas.reduce((n, a) => n + polygonBooleanArea(a), 0);
    expect(Math.abs(total - (8400 + Math.PI * 100))).toBeLessThan(5);
    expect(areas.filter(island)).toHaveLength(1);
    expect(countSelectedHoles(ents, areas)).toBe(1);
  });

  it('a click inside the region keeps the island (and the region does not override the trace)', () => {
    const doc = { ...d0, entities: [reg, S, K, I] };
    const res = detectFillArea(doc, { x: 5, y: 5 });
    expect(island(res.loops!)).toBe(true);
    expect(Math.abs(polygonBooleanArea(res.loops!) - (8400 + Math.PI * 100))).toBeLessThan(5);
  });
});

describe('council round 9: a shape inside a selected ring cutter', () => {
  const d0 = createBlankDocument('r9');
  it('plate + ring region + bolt in the ring hole: ring empty, ring hole filled, bolt empty (2 holes)', () => {
    const plate = { ...makeBaseProps(d0), id: 'p', type: 'polyline', closed: true, vertices: rectLoop(0, 0, 100, 100) } as CadEntity;
    const ring = { ...makeBaseProps(d0), id: 'ring', type: 'region', loops: [circleLoop(50, 50, 30, 96), circleLoop(50, 50, 15, 96).reverse()] } as CadEntity;
    const bolt = { ...makeBaseProps(d0), id: 'b', type: 'circle', center: { x: 50, y: 50 }, radius: 5 } as CadEntity;
    const ents = [plate, ring, bolt];
    const areas = groupSelectedFillAreas(ents);
    const total = areas.reduce((n, a) => n + polygonBooleanArea(a), 0);
    const expected = 10000 - polygonBooleanArea([circleLoop(50, 50, 30, 96)]) + polygonBooleanArea([circleLoop(50, 50, 15, 96)]) - Math.PI * 25;
    expect(Math.abs(total - expected)).toBeLessThan(2);
    expect(areas.some((a) => pointInLoops({ x: 50, y: 50 }, a))).toBe(false); // bolt empty
    expect(areas.some((a) => pointInLoops({ x: 50, y: 60 }, a))).toBe(true); // ring hole filled
    expect(countSelectedHoles(ents, areas)).toBe(2);
  });
});

describe('council round 9 (Sol): concave outlines and library name clashes', () => {
  const d0 = createBlankDocument('r9s');
  const U: Point2D[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 70, y: 100 }, { x: 70, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 100 }, { x: 0, y: 100 }];
  const across = rectLoop(10, 60, 80, 20); // corners in both arms, middle over the opening

  it('a rectangle across the opening of a U region is not a hole of it (click and preselect)', () => {
    const reg = { ...makeBaseProps(d0), id: 'u', type: 'region', loops: [U] } as CadEntity;
    const r = { ...makeBaseProps(d0), id: 'r', type: 'polyline', closed: true, vertices: across } as CadEntity;
    const doc = { ...d0, entities: [reg, r] };
    const click = detectFillArea(doc, { x: 50, y: 10 });
    expect(click.loops).not.toBeNull();
    expect(pointInLoops({ x: 50, y: 70 }, click.loops!)).toBe(false); // the opening is not filled
    expect(pointInLoops({ x: 15, y: 70 }, click.loops!)).toBe(true); // the arms are not cut away
    const areas = groupSelectedFillAreas([reg, r]);
    expect(areas).toHaveLength(1); // overlapping, not nested: one joined area
    expect(pointInLoops({ x: 15, y: 70 }, areas[0])).toBe(true);
    expect(countSelectedHoles([reg, r], areas)).toBe(0);
  });

  it('a library symbol whose name is taken by a different drawing block gets its own name', () => {
    const userPlant = tileBlock('FURN-PLANT', 200, 200);
    const lib = tileBlock('FURN-PLANT', 40, 40);
    const blocks = { 'FURN-PLANT': userPlant };
    const item = libraryItemInDrawing(blocks, lib);
    expect(item.name).toBe('FURN-PLANT_LIB');
    expect(libraryItemInDrawing(blocks, lib)).toBe(item); // stable for the card cache
    const doc = registerSuperHatchBlocks({ ...d0, blocks }, [item.name], { [item.name]: item });
    expect(superHatchItemSize(doc, doc.blocks, item.name).width).toBeCloseTo(40, 6);
    expect(superHatchItemSize(doc, doc.blocks, 'FURN-PLANT').width).toBeCloseTo(200, 6);
    // Next time the library block is already in the drawing under its new name: reused, not _LIB2.
    expect(libraryItemInDrawing(doc.blocks, lib).name).toBe('FURN-PLANT_LIB');
    // The same library block under its own name is reused as is.
    expect(libraryItemInDrawing({ 'FURN-PLANT': lib }, lib)).toBe(lib);
  });
});

describe('council round 9 (Neon): multi-piece region as an island', () => {
  it('piece 2 of a region lying inside the clicked shape is an island even when piece 1 is outside', () => {
    const d0 = createBlankDocument('r9n');
    const plate = { ...makeBaseProps(d0), id: 'p', type: 'polyline', closed: true, vertices: rectLoop(0, 0, 100, 100) } as CadEntity;
    const reg = { ...makeBaseProps(d0), id: 'reg', type: 'region', loops: [rectLoop(200, 0, 50, 50), rectLoop(40, 40, 20, 20)] } as CadEntity;
    const doc = { ...d0, entities: [plate, reg] };
    const loops = fillAreaOfShape(doc, plate, { x: 0, y: 50 });
    expect(loops).not.toBeNull();
    expect(pointInLoops({ x: 50, y: 50 }, loops!)).toBe(false);
    expect(pointInLoops({ x: 10, y: 10 }, loops!)).toBe(true);
  });
});

describe('council round 10: a region hole is never taken for an island', () => {
  const d0 = createBlankDocument('r10');
  const rectE = { ...makeBaseProps(d0), id: 'r', type: 'polyline', closed: true, vertices: rectLoop(0, 0, 100, 100) } as CadEntity;
  it('a ring region overlapping the rectangle: an edge click still fills the rectangle', () => {
    const ring = { ...makeBaseProps(d0), id: 'ring', type: 'region', loops: [rectLoop(50, 20, 150, 60), rectLoop(60, 30, 30, 40).reverse()] } as CadEntity;
    const doc = { ...d0, entities: [rectE, ring] };
    const loops = fillAreaOfShape(doc, rectE, { x: -0.5, y: 50 });
    expect(loops).not.toBeNull();
    expect(pointInLoops({ x: 10, y: 50 }, loops!)).toBe(true);
  });
  it('a rectangle drawn on a region plate around the plate hole: the edge click fills the rectangle', () => {
    const plate = { ...makeBaseProps(d0), id: 'plate', type: 'region', loops: [rectLoop(-100, -100, 300, 300), circleLoop(50, 50, 5).reverse()] } as CadEntity;
    const doc = { ...d0, entities: [plate, rectE] };
    const loops = fillAreaOfShape(doc, rectE, { x: 0, y: 50 });
    expect(loops).not.toBeNull();
    expect(pointInLoops({ x: 10, y: 50 }, loops!)).toBe(true);
  });
});

describe('council round 10 (Sol): crossings through vertices, straddling sibling pieces, long outlines', () => {
  const d0 = createBlankDocument('r10s');
  it('a rectangle across a U whose notch walls have vertices exactly at the crossings: no spill into the notch', () => {
    // Notch walls x=30 and x=70 carry extra (collinear) vertices at y=60 and y=80, where the rectangle crosses.
    const U: Point2D[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 70, y: 100 }, { x: 70, y: 80 }, { x: 70, y: 60 }, { x: 70, y: 30 },
      { x: 30, y: 30 }, { x: 30, y: 60 }, { x: 30, y: 80 }, { x: 30, y: 100 }, { x: 0, y: 100 },
    ];
    const reg = { ...makeBaseProps(d0), id: 'u', type: 'region', loops: [U] } as CadEntity;
    const r = { ...makeBaseProps(d0), id: 'r', type: 'polyline', closed: true, vertices: rectLoop(10, 60, 80, 20) } as CadEntity;
    const doc = { ...d0, entities: [reg, r] };
    const res = detectFillArea(doc, { x: 50, y: 10 });
    expect(res.loops).not.toBeNull();
    expect(pointInLoops({ x: 50, y: 70 }, res.loops!)).toBe(false); // notch empty
    expect(pointInLoops({ x: 15, y: 70 }, res.loops!)).toBe(true); // left arm filled
    expect(pointInLoops({ x: 85, y: 70 }, res.loops!)).toBe(true); // right arm filled
    const areas = groupSelectedFillAreas([reg, r]);
    expect(areas).toHaveLength(1);
    expect(pointInLoops({ x: 15, y: 70 }, areas[0])).toBe(true);
    expect(pointInLoops({ x: 85, y: 70 }, areas[0])).toBe(true);
  });

  it('a region with one piece straddling the outline and one piece inside: the inside piece stays an island', () => {
    const base = { ...makeBaseProps(d0), id: 'base', type: 'region', loops: [rectLoop(0, 0, 100, 100)] } as CadEntity;
    const other = { ...makeBaseProps(d0), id: 'o', type: 'region', loops: [rectLoop(90, 40, 30, 20), rectLoop(20, 20, 10, 10)] } as CadEntity;
    const doc = { ...d0, entities: [base, other] };
    const res = detectFillArea(doc, { x: 50, y: 80 });
    expect(res.loops).not.toBeNull();
    expect(pointInLoops({ x: 25, y: 25 }, res.loops!)).toBe(false); // the 10 × 10 island is not filled
    const plain = { ...makeBaseProps(d0), id: 'p', type: 'polyline', closed: true, vertices: rectLoop(0, 0, 100, 100) } as CadEntity;
    const edge = fillAreaOfShape({ ...d0, entities: [plain, other] }, plain, { x: 0, y: 50 });
    expect(edge).not.toBeNull();
    expect(pointInLoops({ x: 25, y: 25 }, edge!)).toBe(false);
    expect(pointInLoops({ x: 50, y: 80 }, edge!)).toBe(true);
  });

  it('first hover and click over one region with a 6000-vertex outline stay fast', () => {
    const bigRegion = (vertices: number) => ({ ...d0, entities: [{ ...makeBaseProps(d0), id: 'big', type: 'region', loops: [circleLoop(0, 0, 1000, vertices)] } as CadEntity] });
    const doc = bigRegion(6000);
    resetFillAreaHoverCache();
    expect(hoverFillArea(doc, { x: 1, y: 1 })).not.toBeNull();
    expect(detectFillArea(doc, { x: 2, y: 2 }).loops).not.toBeNull();
    // Deterministic work-count growth in the outline (6,000 -> 24,000 vertices) for first hover and click;
    // a pass over every vertex pair (e.g. losing sameLoop fast path) grows with the square (ratio ~16) and fails 8.
    expectWorkGrowth({
      label: 'first hover over a region with an n-vertex outline',
      sizes: [6000, 24000],
      prepare: (n) => {
        resetFillAreaHoverCache();
        return bigRegion(n);
      },
      measure: (d) => {
        resetFillAreaWorkSteps();
        return hoverFillArea(d, { x: 1, y: 1 });
      },
      readExtraSteps: getFillAreaWorkSteps,
      check: (loops) => expect(loops).not.toBeNull(),
    });
    expectWorkGrowth({
      label: 'click in a region with an n-vertex outline',
      sizes: [6000, 24000],
      prepare: bigRegion,
      measure: (d) => {
        resetFillAreaWorkSteps();
        return detectFillArea(d, { x: 2, y: 2 });
      },
      readExtraSteps: getFillAreaWorkSteps,
      check: (r) => expect(r.loops).not.toBeNull(),
    });
  });
});

describe('council round 10 (Neon): a courtyard snapped into the notch of a U', () => {
  it('a rectangle that only touches the U (shares its notch corners) is not inside it', () => {
    const d0 = createBlankDocument('r10n');
    const U: Point2D[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 70, y: 100 }, { x: 70, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 100 }, { x: 0, y: 100 }];
    const reg = { ...makeBaseProps(d0), id: 'u', type: 'region', loops: [U] } as CadEntity;
    const court = { ...makeBaseProps(d0), id: 'c', type: 'polyline', closed: true, vertices: rectLoop(30, 30, 40, 70) } as CadEntity;
    const res = detectFillArea({ ...d0, entities: [reg, court] }, { x: 50, y: 10 });
    expect(Math.abs(polygonBooleanArea(res.loops!) - 7200)).toBeLessThan(1);
    expect(pointInLoops({ x: 50, y: 70 }, res.loops!)).toBe(false);
    const areas = groupSelectedFillAreas([reg, court]);
    expect(countSelectedHoles([reg, court], areas)).toBe(0);
  });
});

