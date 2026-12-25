import { describe, expect, it } from 'vitest';
import { pointInPolygon, type Point2D } from '@geom/index';
import { expectGrowth } from '../../test-support/growth';
import { NearestLoopEdge, PolygonBands, type SegDist } from './nearestLoopEdge';

function segDist(p: Point2D, a: Point2D, b: Point2D): SegDist {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { d: Math.hypot(p.x - a.x, p.y - a.y), closest: a };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  return { d: Math.hypot(p.x - closest.x, p.y - closest.y), closest };
}

/** The plain scan `findBestBridgeSpans` used before: strictly nearer accepted edge wins, in index order. */
function scan(loop: Point2D[], p: Point2D, minD: number, accept: (r: SegDist) => boolean) {
  let bestD = Infinity;
  let best: { h: number; res: SegDist } | null = null;
  for (let h = 0; h < loop.length; h++) {
    const res = segDist(p, loop[h], loop[(h + 1) % loop.length]);
    if (res.d <= minD || res.d >= bestD) continue;
    if (!accept(res)) continue;
    bestD = res.d;
    best = { h, res };
  }
  return best;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('NearestLoopEdge (bank-f-002-04): same edge as the plain scan', () => {
  it('random loops, points inside and outside, filters that reject edges', () => {
    const rand = rng(7);
    let checked = 0;
    for (let trial = 0; trial < 60; trial++) {
      const n = 3 + Math.floor(rand() * (trial % 3 === 0 ? 4000 : 300));
      const loop: Point2D[] = [];
      for (let i = 0; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        const r = 50 * (1 + 0.4 * Math.sin(5 * t + trial) + 0.2 * (rand() - 0.5));
        // Some loops snap to a coarse lattice, so equal distances (ties) occur.
        const q = trial % 4 === 1 ? 1 : 0;
        const x = 100 + r * Math.cos(t), y = 100 + r * Math.sin(t);
        loop.push(q ? { x: Math.round(x), y: Math.round(y) } : { x, y });
      }
      // A few long edges and repeated points.
      if (trial % 5 === 2) loop.splice(1, 0, { x: -400, y: 900 }, { x: -400, y: 900 });
      const index = new NearestLoopEdge(loop);
      for (let k = 0; k < 120; k++) {
        const p = { x: -60 + rand() * 320, y: -60 + rand() * 320 };
        const cut = rand();
        const accept = (r: SegDist) => ((r.closest.x * 7.3 + r.closest.y * 3.1) % 1 + 1) % 1 > cut * 0.6;
        const minD = k % 7 === 0 ? 1e-3 : 0;
        const want = scan(loop, p, minD, accept);
        const got = index.nearest(p, minD, segDist, accept);
        expect(got?.h ?? -1).toBe(want?.h ?? -1);
        if (want && got) {
          expect(got.res.d).toBe(want.res.d);
          expect(got.res.closest).toEqual(want.res.closest);
        }
        checked++;
      }
    }
    expect(checked).toBe(7200);
  });

  it('a point on the outline is skipped below minD, as in the plain scan', () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const index = new NearestLoopEdge(sq);
    const got = index.nearest({ x: 5, y: 0 }, 1e-3, segDist, () => true);
    expect(got?.h).toBe(scan(sq, { x: 5, y: 0 }, 1e-3, () => true)?.h);
    expect(index.nearest({ x: 5, y: 5 }, 0, segDist, () => false)).toBeNull();
  });

  it('index and queries grow near-linearly with the outline (4 000 -> 16 000 edges, one query per 10 edges)', () => {
    // A wavy hole outline that grows with the drawing (same point density, 0.1 mm apart), queried from bridge anchors
    // 1 mm inside it: the plain scan grew with the square of this.
    const outline = (n: number): Point2D[] => {
      const loop: Point2D[] = [];
      const R = (n * 0.1) / (Math.PI * 2);
      for (let i = 0; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        const r = R + 0.5 * Math.sin((n / 50) * t);
        loop.push({ x: r * Math.cos(t), y: r * Math.sin(t) });
      }
      return loop;
    };
    expectGrowth({
      label: 'NearestLoopEdge build + queries',
      sizes: [4000, 16000],
      prepare: (n) => outline(n),
      measure: (loop) => {
        const index = new NearestLoopEdge(loop);
        let sum = 0;
        for (let k = 0; k < loop.length; k += 10) {
          const p = loop[k];
          const len = Math.hypot(p.x, p.y);
          const hit = index.nearest({ x: p.x - (p.x / len) * 1, y: p.y - (p.y / len) * 1 }, 1e-3, segDist, () => true);
          sum += hit ? hit.h : -1;
        }
        return sum;
      },
      check: (sum) => expect(sum).toBeGreaterThan(0),
    });
  }, 60_000);
});

describe('PolygonBands (bank-f-002-04): same answer as pointInPolygon', () => {
  it('random outlines, points on vertices, edges and band borders, flat and vertical edges', () => {
    const rand = rng(11);
    let checked = 0;
    for (let trial = 0; trial < 50; trial++) {
      const n = 3 + Math.floor(rand() * (trial % 4 === 0 ? 5000 : 200));
      const poly: Point2D[] = [];
      for (let i = 0; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        const r = 20 * (1 + 0.5 * Math.sin(7 * t + trial) + 0.3 * (rand() - 0.5));
        const x = r * Math.cos(t), y = r * Math.sin(t);
        poly.push(trial % 3 === 1 ? { x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2 } : { x, y });
      }
      if (trial % 5 === 0) poly.push({ x: 40, y: -40 }, { x: 40, y: 40 }, { x: -40, y: 40 });
      const bands = new PolygonBands(poly);
      const probes: Point2D[] = [];
      for (let k = 0; k < 150; k++) probes.push({ x: -45 + rand() * 90, y: -45 + rand() * 90 });
      for (let k = 0; k < 40; k++) {
        const v = poly[Math.floor(rand() * poly.length)];
        const w = poly[Math.floor(rand() * poly.length)];
        probes.push(v, { x: (v.x + w.x) / 2, y: v.y }, { x: v.x + 1e-9, y: v.y - 1e-12 });
      }
      for (const p of probes) {
        expect(bands.contains(p)).toBe(pointInPolygon(p, poly));
        checked++;
      }
    }
    expect(checked).toBe(50 * 270);
  });
});
