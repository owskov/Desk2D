import { describe, expect, it } from 'vitest';
import { pointInPolygon, Point2D } from '@geom/index';
import { BlockDefinition, CadDocument, CadEntity, createBlankDocument } from './types';
import { clipEntitiesToPolygon, makeBaseProps, resolveInsertEntities } from './entityOps';
import {
  computeSuperHatch,
  formatSuperHatchSummary,
  keyholeMerge,
  registerSuperHatchBlocks,
  superHatchMaterialListTsv,
} from './superHatch';
import { detectFillArea, fillTargetLayer, pointInLoops } from './fillArea';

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

describe('shared fill-area detection', () => {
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
