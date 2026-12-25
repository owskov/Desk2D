import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
import { booleanLoops2D } from './boolean2d';
import { subtractEachLoops2D, type SubtractEachStats } from './booleanSequential';
import type { Point2D } from './types';

// Synthetic regions only: one hole outline with a field of smooth islands, cut by bridge-like rectangles.

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Region {
  loops: Point2D[][];
  cutters: Point2D[][];
}

function rectAlong(a: Point2D, b: Point2D, halfW: number, extA: number, extB: number): Point2D[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const nx = -uy * halfW, ny = ux * halfW;
  const p0 = { x: a.x - ux * extA, y: a.y - uy * extA };
  const p1 = { x: b.x + ux * extB, y: b.y + uy * extB };
  return [
    { x: p0.x + nx, y: p0.y + ny },
    { x: p1.x + nx, y: p1.y + ny },
    { x: p1.x - nx, y: p1.y - ny },
    { x: p0.x - nx, y: p0.y - ny },
  ];
}

/** A hole with cols × rows islands; bridges from edge islands to the wall, plus optional long/overlapping ones. */
function region(seed: number, cols: number, rows: number, verts: number, opts: { long?: number; overlap?: boolean; origin?: Point2D } = {}): Region {
  const rand = rng(seed);
  const pitch = 8;
  const gap = 1.4;
  const margin = 3;
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const W = cols * pitch + margin * 2;
  const H = rows * pitch + margin * 2;
  const hole: Point2D[] = [
    { x: ox, y: oy },
    { x: ox + W, y: oy },
    { x: ox + W, y: oy + H },
    { x: ox, y: oy + H },
  ];
  const loops: Point2D[][] = [hole];
  const cutters: Point2D[][] = [];
  const R = (pitch - gap) / 2;
  const centers: Point2D[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = ox + margin + (c + 0.5) * pitch;
      const cy = oy + margin + (r + 0.5) * pitch;
      centers.push({ x: cx, y: cy });
      const lobes = 2 + Math.floor(rand() * 4);
      const amp = 0.08 + rand() * 0.18;
      const ph = rand() * Math.PI * 2;
      const isl: Point2D[] = [];
      const radius = R;
      for (let i = 0; i < verts; i++) {
        const t = (i / verts) * Math.PI * 2;
        const rr = radius * (1 - amp * (1 + Math.sin(lobes * t + ph)) * 0.5);
        isl.push({ x: cx + rr * Math.cos(t), y: cy + rr * Math.sin(t) });
      }
      loops.push(isl);
      // Bridges to the nearest walls for islands on the field's edge.
      const edges: Array<[Point2D, Point2D]> = [];
      if (r === 0) edges.push([{ x: cx, y: cy }, { x: cx, y: oy }]);
      if (r === rows - 1) edges.push([{ x: cx, y: cy }, { x: cx, y: oy + H }]);
      if (c === 0) edges.push([{ x: cx, y: cy }, { x: ox, y: cy }]);
      if (c === cols - 1) edges.push([{ x: cx, y: cy }, { x: ox + W, y: cy }]);
      for (const [a, b] of edges) {
        const jitter = (rand() - 0.5) * 2;
        cutters.push(rectAlong({ x: a.x + jitter, y: a.y + jitter * 0.7 }, b, 1 + rand() * 0.4, R * 0.2, 0.6));
      }
    }
  }
  for (let k = 0; k < (opts.long ?? 0); k++) {
    const a = centers[Math.floor(rand() * centers.length)];
    const b = centers[Math.floor(rand() * centers.length)];
    if (a !== b) cutters.push(rectAlong(a, b, 0.6 + rand() * 0.5, 0.3, 0.3));
  }
  if (opts.overlap && cutters.length > 1) {
    const base = cutters[0];
    cutters.push(base.map((p) => ({ x: p.x + 0.35, y: p.y + 0.2 })));
  }
  // Shuffle so neighbouring steps touch different parts of the field.
  for (let i = cutters.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cutters[i], cutters[j]] = [cutters[j], cutters[i]];
  }
  return { loops, cutters };
}

function plain(loops: Point2D[][], cutters: Point2D[][]): Point2D[][] {
  let acc = loops;
  for (const c of cutters) {
    acc = booleanLoops2D(acc, [c], 'subtract');
    if (acc.length === 0) break;
  }
  return acc;
}

describe('subtractEachLoops2D (F-031: stencil bridges without re-tracing the whole hole)', () => {
  const cases: Array<[string, Region]> = [
    ['1 island', region(1, 1, 1, 40)],
    ['row of 6', region(2, 6, 1, 60)],
    ['3 × 3', region(3, 3, 3, 50)],
    ['5 × 4 + long bridges', region(4, 5, 4, 70, { long: 6 })],
    ['6 × 6 + long + overlapping', region(5, 6, 6, 48, { long: 10, overlap: true })],
    ['8 × 3 far from origin', region(6, 8, 3, 64, { origin: { x: 1.5e6, y: -2.25e6 } })],
    ['4 × 4 near origin', region(7, 4, 4, 90, { origin: { x: -1e-3, y: 2e-4 } })],
    ['10 × 10 dense', region(8, 10, 10, 36, { long: 4 })],
    // Seeded sweep of dense fields: the order of untouched and re-traced loops is what these check most.
    ...[21, 22, 23, 24, 25, 26].map((seed, i): [string, Region] => [
      `dense sweep seed ${seed}`,
      region(seed, 7 + i, 9 - (i % 3), 24 + 4 * i, { long: 2 + i, overlap: i % 2 === 0 }),
    ]),
  ];

  for (const [name, reg] of cases) {
    it(`replays the sequential subtraction exactly: ${name}`, () => {
      const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
      const got = subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local', stats });
      expect(stats.path).toBe('local');
      expect(got).toEqual(plain(reg.loops, reg.cutters));
    });
  }

  it('re-traces only the loops each bridge touches', () => {
    const reg = region(9, 10, 10, 36);
    const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
    subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local', stats });
    // 100 islands + the hole: a full re-trace per bridge would visit ~100 loops each time.
    expect(stats.retracedLoops / (reg.cutters.length - 1)).toBeLessThan(12);
  });

  it('re-traces touching islands together (hot points) and still matches the loop', () => {
    const reg = region(10, 4, 2, 40);
    // Island 2's left-most vertex moved exactly onto island 1's right-most vertex: a point contact.
    const left = reg.loops[1];
    const right = reg.loops[2];
    const iMax = left.reduce((best, p, i) => (p.x > left[best].x ? i : best), 0);
    const iMin = right.reduce((best, p, i) => (p.x < right[best].x ? i : best), 0);
    right[iMin] = { ...left[iMax] };
    const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
    const got = subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local', stats });
    expect(stats.path).toBe('local');
    expect(stats.hotPoints).toBeGreaterThan(0);
    expect(got).toEqual(plain(reg.loops, reg.cutters));
  });

  it('handles a vertex grazing a bridge side within a few snap tolerances', () => {
    const reg = region(13, 5, 3, 64);
    // Put one island vertex 3e-7 mm outside the side of the first bridge (a near-coincidence, not a touch).
    const br = reg.cutters[0];
    const isl = reg.loops[1];
    const a = br[0], b = br[1];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    const t = 0.5;
    const nxu = -dy / len, nyu = dx / len;
    isl[5] = { x: a.x + dx * t + nxu * 3e-7, y: a.y + dy * t + nyu * 3e-7 };
    const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
    const got = subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local', stats });
    expect(stats.path).toBe('local');
    expect(got).toEqual(plain(reg.loops, reg.cutters));
  });

  // Features just above the snap tolerance (a kink of 1.5 tol, two vertices 1.5 tol apart) make a loop "sticky": a
  // different tolerance could snap or clean them. They are re-traced only when the tolerance changes between steps.
  function withNearThresholdFeatures(reg: Region): Region {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const l of [...reg.loops, ...reg.cutters]) {
      for (const p of l) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    const tol = Math.hypot(maxX - minX, maxY - minY) * 1e-9;
    const loops = reg.loops.map((l, li) => {
      if (li === 0) return l;
      const out: Point2D[] = [];
      for (let i = 0; i < l.length; i++) {
        const p = l[i];
        const q = l[(i + 1) % l.length];
        out.push(p);
        if (i === 3) {
          // A kink: the edge midpoint pushed 1.5 tol outwards (left of p -> q for these CCW islands is inwards).
          const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
          out.push({ x: (p.x + q.x) / 2 + (dy / len) * tol * 1.5, y: (p.y + q.y) / 2 - (dx / len) * tol * 1.5 });
        }
        if (i === 9) {
          // A second vertex 1.5 tol along the edge from p.
          const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
          out.push({ x: p.x + (dx / len) * tol * 1.5, y: p.y + (dy / len) * tol * 1.5 });
        }
      }
      return out;
    });
    return { loops, cutters: reg.cutters };
  }

  it('re-traces loops with near-threshold features only when the snap tolerance changes', () => {
    const base = region(14, 8, 8, 40, { long: 3 });
    // A hole 5 mm wider on every side: the wall bridges then end inside it, so every step has the same box (tolerance).
    const [h0, , h2] = base.loops[0];
    base.loops[0] = [
      { x: h0.x - 5, y: h0.y - 5 },
      { x: h2.x + 5, y: h0.y - 5 },
      { x: h2.x + 5, y: h2.y + 5 },
      { x: h0.x - 5, y: h2.y + 5 },
    ];
    const reg = withNearThresholdFeatures(base);
    const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
    const got = subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local', stats });
    expect(stats.path).toBe('local');
    expect(got).toEqual(plain(reg.loops, reg.cutters));
    // 64 sticky islands re-traced at every step would be > 64 loops per bridge.
    expect(stats.retracedLoops / (reg.cutters.length - 1)).toBeLessThan(16);
  });

  it('near-threshold islands far from the bridges cost nothing per step at an unchanged tolerance (growth 16 -> 64)', () => {
    // Re-tracing every such island at every bridge grew with the square of the islands (bank-f-002-04).
    const field = (islands: number): Region => {
      const base = region(17, islands / 4, 4, 40);
      const [h0, , h2] = base.loops[0];
      base.loops[0] = [
        { x: h0.x - 5, y: h0.y - 5 },
        { x: h2.x + 5, y: h0.y - 5 },
        { x: h2.x + 5, y: h2.y + 5 },
        { x: h0.x - 5, y: h2.y + 5 },
      ];
      return withNearThresholdFeatures(base);
    };
    expectGrowth({
      label: 'subtractEachLoops2D, near-threshold islands',
      sizes: [16, 64],
      prepare: (islands) => field(islands),
      measure: (reg) => subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local' }),
      check: (got, islands) => expect(got.length).toBeGreaterThan(islands),
    });
  }, 60_000);

  it('re-traces near-threshold loops again after a cutter shrinks the region (new tolerance)', () => {
    const base = region(15, 6, 5, 44, { long: 2 });
    const reg = withNearThresholdFeatures(base);
    let maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of reg.loops[0]) {
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    // Trim strips off the hole's right side part-way through: the region's box (and so the tolerance) shrinks twice.
    const strip = (w: number): Point2D[] => [
      { x: maxX - w, y: minY - 1 },
      { x: maxX + 1, y: minY - 1 },
      { x: maxX + 1, y: maxY + 1 },
      { x: maxX - w, y: maxY + 1 },
    ];
    const cutters = [...reg.cutters];
    cutters.splice(Math.floor(cutters.length / 3), 0, strip(1.2));
    cutters.splice(Math.floor((cutters.length * 2) / 3), 0, strip(2.2));
    const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
    const got = subtractEachLoops2D(reg.loops, cutters, { mode: 'local', stats });
    expect(stats.path).toBe('local');
    expect(got).toEqual(plain(reg.loops, cutters));
  });

  it('re-traces a contact a bridge creates on a spike thinner than the snap tolerance', () => {
    // The bridge side crosses the spike where it is 0.5 tol wide: both crossings snap to one vertex shared by the
    // island and the bridge's outline, and cleaning drops it from the straight bridge side only. The next Boolean
    // splits that side again, whatever its cutter, so the two loops must be re-traced at every later step.
    const base = region(16, 4, 3, 60);
    const [h0, , h2] = base.loops[0];
    base.loops[0] = [
      { x: h0.x - 5, y: h0.y - 5 },
      { x: h2.x + 5, y: h0.y - 5 },
      { x: h2.x + 5, y: h2.y + 5 },
      { x: h0.x - 5, y: h2.y + 5 },
    ];
    const tol = Math.hypot(h2.x - h0.x + 10, h2.y - h0.y + 10) * 1e-9;
    // Island 1 sits in the bottom-left corner; its spike points diagonally into the free corner of the hole.
    const isl = base.loops[1];
    const iv = Math.round(isl.length * (5 / 8));
    const p = isl[iv];
    const q = isl[(iv + 1) % isl.length];
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
    const ux = dx / len, uy = dy / len;
    const out = { x: Math.SQRT1_2 * -1, y: Math.SQRT1_2 * -1 };
    const w = 20 * tol;
    const b0 = { x: p.x + ux * len * 0.3, y: p.y + uy * len * 0.3 };
    const b1 = { x: b0.x + ux * w, y: b0.y + uy * w };
    const mid = { x: (b0.x + b1.x) / 2, y: (b0.y + b1.y) / 2 };
    const tip = { x: mid.x + out.x, y: mid.y + out.y };
    isl.splice(iv + 1, 0, b0, tip, b1);
    const f = 1 - (0.5 * tol) / w;
    const m = { x: mid.x + out.x * f, y: mid.y + out.y * f };
    const hw = 0.05;
    const c0 = { x: m.x + out.x * hw, y: m.y + out.y * hw };
    const across = { x: -out.y, y: out.x };
    const band = rectAlong(
      { x: c0.x - across.x * 0.4, y: c0.y - across.y * 0.4 },
      { x: c0.x + across.x * 0.4, y: c0.y + across.y * 0.4 },
      hw,
      0,
      0,
    );
    const cutters = [base.cutters[0], band, ...base.cutters.slice(1)];
    const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
    const got = subtractEachLoops2D(base.loops, cutters, { mode: 'local', stats });
    expect(stats.path).toBe('local');
    expect(got).toEqual(plain(base.loops, cutters));
  });

  it('keeps the plain loop for small inputs (ordinary drawings) and on request', () => {
    const reg = region(11, 2, 1, 40);
    const s1: SubtractEachStats = { path: 'local', retracedLoops: 0 };
    expect(subtractEachLoops2D(reg.loops, reg.cutters, { stats: s1 })).toEqual(plain(reg.loops, reg.cutters));
    expect(s1).toMatchObject({ path: 'plain', reason: 'small' });
    const s2: SubtractEachStats = { path: 'local', retracedLoops: 0 };
    subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'plain', stats: s2 });
    expect(s2).toMatchObject({ path: 'plain', reason: 'forced' });
  });

  it('handles no cutter, one cutter and a cutter that removes everything', () => {
    const reg = region(12, 2, 2, 30);
    expect(subtractEachLoops2D(reg.loops, [])).toEqual(reg.loops);
    expect(subtractEachLoops2D(reg.loops, [reg.cutters[0]])).toEqual(booleanLoops2D(reg.loops, [reg.cutters[0]], 'subtract'));
    const all = [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }];
    expect(subtractEachLoops2D(reg.loops, [all, ...reg.cutters], { mode: 'local' })).toEqual([]);
    expect(subtractEachLoops2D(reg.loops, [...reg.cutters, all], { mode: 'local' })).toEqual([]);
  });
});
