import { expect, it } from 'vitest';
import { booleanLocalSignedArea, booleanLoops2D, booleanLoopsWithCurves2D, snapToleranceForBounds } from './boolean2d';
import { subtractEachLoops2D, type SubtractEachStats } from './booleanSequential';
import type { Point2D } from './types';
import { rectAlong, rng, type Region } from './booleanFixtures';

/**
 * Hole (widened so the tolerance stays constant unless `trim`), cols × rows islands with tolerance-scale features:
 * kinks of k·tol, vertex pairs k·tol apart, and thin spikes whose tip gap is a few tol; bridges cross the spikes
 * where their gap is 0.5–3 tol, plus random bridges and long bridges.
 */
function region(seed: number, cols: number, rows: number, verts: number, trim: boolean): Region {
  const rand = rng(seed);
  const pitch = 8, gap = 1.4, margin = 3;
  const W = cols * pitch + margin * 2, H = rows * pitch + margin * 2;
  const pad = trim ? 0 : 5;
  const hole: Point2D[] = [
    { x: -pad, y: -pad }, { x: W + pad, y: -pad }, { x: W + pad, y: H + pad }, { x: -pad, y: H + pad },
  ];
  const tol = snapToleranceForBounds(-pad - 2, -pad - 2, W + pad + 2, H + pad + 2);
  const loops: Point2D[][] = [hole];
  const cutters: Point2D[][] = [];
  const R = (pitch - gap) / 2;
  const centers: Point2D[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = margin + (c + 0.5) * pitch, cy = margin + (r + 0.5) * pitch;
      centers.push({ x: cx, y: cy });
      const lobes = 2 + Math.floor(rand() * 4);
      const amp = 0.08 + rand() * 0.18;
      const ph = rand() * Math.PI * 2;
      const isl: Point2D[] = [];
      const radiusAt = (t: number) => R * 0.8 * (1 - amp * (1 + Math.sin(lobes * t + ph)) * 0.5);
      for (let i = 0; i < verts; i++) {
        const t = (i / verts) * Math.PI * 2;
        const rr = radiusAt(t);
        const p = { x: cx + rr * Math.cos(t), y: cy + rr * Math.sin(t) };
        isl.push(p);
        const u = rand();
        const tn = ((i + 1) / verts) * Math.PI * 2;
        const q = { x: cx + radiusAt(tn) * Math.cos(tn), y: cy + radiusAt(tn) * Math.sin(tn) };
        const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
        if (u < 0.05) {
          // kink of k tol (either side)
          const k = (0.6 + rand() * 2.6) * (rand() < 0.5 ? -1 : 1);
          isl.push({ x: (p.x + q.x) / 2 + (dy / len) * tol * k, y: (p.y + q.y) / 2 - (dx / len) * tol * k });
        } else if (u < 0.09) {
          // second vertex k tol along the edge (plus a sideways nudge)
          const k = 0.6 + rand() * 2.6;
          const s = (rand() - 0.5) * tol * 2;
          isl.push({ x: p.x + (dx / len) * tol * k + (dy / len) * s, y: p.y + (dy / len) * tol * k - (dx / len) * s });
        } else if (u < 0.115) {
          // thin outward spike: base width w (not hot), length Ls, then a bridge across it where its gap is g
          const Ls = 0.3 + rand() * 1.2;
          const w = tol * (3 + rand() * 60);
          const ox = Math.cos((t + tn) / 2), oy = Math.sin((t + tn) / 2);
          const b0 = { x: p.x + (dx / len) * len * 0.3, y: p.y + (dy / len) * len * 0.3 };
          const b1 = { x: b0.x + (dx / len) * w, y: b0.y + (dy / len) * w };
          const tip = { x: (b0.x + b1.x) / 2 + ox * Ls, y: (b0.y + b1.y) / 2 + oy * Ls };
          isl.push(b0, tip, b1);
          const g = tol * (0.5 + rand() * 2.5);
          const f = 1 - g / w; // fraction of the way from base to tip where the gap is g
          const m = { x: (b0.x + b1.x) / 2 + ox * Ls * f, y: (b0.y + b1.y) / 2 + oy * Ls * f };
          const ang = (rand() - 0.5) * 1.2;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const dirx = -oy * ca - ox * sa, diry = ox * ca - oy * sa; // across the spike, tilted
          const hw = 0.02 + rand() * 0.2;
          // band whose near side passes through m
          const c0 = { x: m.x + ox * hw, y: m.y + oy * hw };
          cutters.push(rectAlong({ x: c0.x - dirx * 0.4, y: c0.y - diry * 0.4 }, { x: c0.x + dirx * 0.4, y: c0.y + diry * 0.4 }, hw, 0, 0));
        }
      }
      loops.push(isl);
      const edges: Array<[Point2D, Point2D]> = [];
      if (r === 0) edges.push([{ x: cx, y: cy }, { x: cx, y: 0 }]);
      if (r === rows - 1) edges.push([{ x: cx, y: cy }, { x: cx, y: H }]);
      if (c === 0) edges.push([{ x: cx, y: cy }, { x: 0, y: cy }]);
      if (c === cols - 1) edges.push([{ x: cx, y: cy }, { x: W, y: cy }]);
      for (const [a, b] of edges) {
        const jitter = (rand() - 0.5) * 2;
        cutters.push(rectAlong({ x: a.x + jitter, y: a.y + jitter * 0.7 }, b, 1 + rand() * 0.4, R * 0.2, trim ? 0.6 : 0.2));
      }
    }
  }
  for (let k = 0; k < 6; k++) {
    const a = centers[Math.floor(rand() * centers.length)];
    const b = centers[Math.floor(rand() * centers.length)];
    if (a !== b) cutters.push(rectAlong(a, b, 0.6 + rand() * 0.5, 0.3, 0.3));
  }
  for (let i = cutters.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cutters[i], cutters[j]] = [cutters[j], cutters[i]];
  }
  return { loops, cutters };
}

// Independent sweep: check both self-crossings and crossings between separate contours.
// Touching at a common vertex is allowed.
function crossing(loops: Point2D[][]) {
  const edges = loops.flatMap((loop, li) => loop.map((a, i) => {
    const b = loop[(i + 1) % loop.length];
    return { a, b, li, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) };
  })).sort((a, b) => a.minX - b.minX);
  function side(a: Point2D, b: Point2D, p: Point2D) {
    return Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
  }
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    for (let j = i + 1; j < edges.length && edges[j].minX <= e.maxX; j++) {
      const f = edges[j];
      if (e.maxY < f.minY || f.maxY < e.minY) continue;
      if (side(e.a, e.b, f.a) * side(e.a, e.b, f.b) < 0 &&
          side(f.a, f.b, e.a) * side(f.a, f.b, e.b) < 0) return [e, f];
    }
  }
  return null;
}

it('keeps the common tip when a nearly straight boundary would cross a hole', () => {
  const box = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const tip = { x: 5, y: -5e-9 };
  const spike = [tip, { x: 6, y: 8 }, { x: 4, y: 8 }];
  const result = booleanLoops2D([box], [spike], 'subtract');
  expect(result).toHaveLength(2);
  for (const loop of result) expect(loop).toContainEqual(tip);
  expect(crossing(result)).toBeNull();
  const tagged = booleanLoopsWithCurves2D([box], [[-1, 7, -1, -1]], [spike], [], 'subtract');
  expect(tagged.loops).toEqual(result);
  expect(tagged.edgeCurves[0]).toEqual([-1, -1, 7, -1, -1]);
});

// Keep the two failing seeds in the ordinary suite. D2D_HEAVY=1 exercises the full matrix.
const heavy =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.D2D_HEAVY === '1';
const seeds = heavy ? Array.from({ length: 200 }, (_, i) => i) : [74, 139];
for (const s of seeds) {
  for (const trim of heavy ? [false, true] : [true]) {
    it(`keeps cut spikes planar and matches sequential subtraction (seed ${s}, trim=${trim})`, () => {
      const reg = region(1000 + s, 4 + (s % 4), 3 + (s % 3), 60 + (s % 5) * 20, trim);
      const stats: SubtractEachStats = { path: 'plain', retracedLoops: 0 };
      const got = subtractEachLoops2D(reg.loops, reg.cutters, { mode: 'local', stats });
      let acc = reg.loops;
      let area = Infinity;
      for (const [i, c] of reg.cutters.entries()) {
        acc = booleanLoops2D(acc, [c], 'subtract');
        expect(crossing(acc), `cut ${i + 1}`).toBeNull();
        // Losing a hole on a remote cut must not turn it into filled material.
        const nextArea = acc.reduce((sum, loop) => sum + booleanLocalSignedArea(loop), 0);
        expect(nextArea, `area after cut ${i + 1}`).toBeLessThanOrEqual(area + 1e-4);
        area = nextArea;
        if (acc.length === 0) break;
      }
      expect(stats.path).toBe('local');
      expect(got).toEqual(acc);
    }, 120_000);
  }
}
