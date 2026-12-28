import { describe, expect, it } from 'vitest';
import { measureDeviation, simplifyPathWithinTolerance } from './simplifyTolerance';
import type { PolylineVertex } from './types';
import { hausdorff } from '../../test-support/curveDistance';

/** K7: 41 points over 90 mm with ±0.35 mm zigzag. */
const zigzag = (): PolylineVertex[] => Array.from({ length: 41 }, (_, i) => ({ x: (i * 90) / 40, y: i % 2 ? 0.35 : -0.35 }));

describe('simplifyPathWithinTolerance (simplify-tolerance-01)', () => {
  it('leaves the K7 zigzag alone at 0.05 and straightens it at 0.7 without moving the ends', () => {
    const v = zigzag();
    expect(simplifyPathWithinTolerance({ vertices: v, closed: false }, { tolerance: 0.05 }).removed).toBe(0);
    // Both ends lie on the low side, so a straight line between them is 0.7 from the high points.
    const res = simplifyPathWithinTolerance({ vertices: v, closed: false }, { tolerance: 0.7 });
    expect(res.vertices.length).toBe(2);
    expect(res.vertices[0]).toMatchObject({ x: 0, y: -0.35 });
    expect(res.vertices[1]).toMatchObject({ x: 90, y: -0.35 });
    expect(res.maxDeviation).toBeLessThanOrEqual(0.7);
    expect(hausdorff(v, res.vertices, false, 0.01)).toBeLessThanOrEqual(0.7 + 1e-9);
  });

  it('keeps the sharp corners of a noisy closed bracket and stays closed', () => {
    // 60 × 40 rectangle, each edge sampled every 1 mm with ±0.2 mm noise (deterministic)
    const v: PolylineVertex[] = [];
    let seed = 7;
    const noise = () => {
      seed = (seed * 16807) % 2147483647;
      return ((seed / 2147483647) * 2 - 1) * 0.2;
    };
    const edge = (x0: number, y0: number, x1: number, y1: number, steps: number) => {
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const nx = -(y1 - y0), ny = x1 - x0;
        const l = Math.hypot(nx, ny);
        const e = i === 0 ? 0 : noise();
        v.push({ x: x0 + (x1 - x0) * t + (nx / l) * e, y: y0 + (y1 - y0) * t + (ny / l) * e });
      }
    };
    edge(0, 0, 60, 0, 60);
    edge(60, 0, 60, 40, 40);
    edge(60, 40, 0, 40, 60);
    edge(0, 40, 0, 0, 40);
    const res = simplifyPathWithinTolerance({ vertices: v, closed: true }, { tolerance: 0.3 });
    expect(res.vertices.length).toBeLessThan(v.length / 4);
    for (const c of [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 0, y: 40 }]) {
      expect(res.vertices.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < 1e-9)).toBe(true);
    }
    expect(hausdorff(v, res.vertices, true, 0.02)).toBeLessThanOrEqual(0.3 + 1e-9);
  });

  it('turns a finely tessellated circle into true arcs within the tolerance', () => {
    const v: PolylineVertex[] = Array.from({ length: 180 }, (_, i) => ({ x: 25 * Math.cos((i * Math.PI) / 90), y: 25 * Math.sin((i * Math.PI) / 90) }));
    const res = simplifyPathWithinTolerance({ vertices: v, closed: true }, { tolerance: 0.05 });
    expect(res.vertices.length).toBe(3);
    expect(res.vertices.some((p) => p.bulge)).toBe(true);
    expect(hausdorff(v, res.vertices, true, 0.05)).toBeLessThanOrEqual(0.05 + 1e-6);
  });

  it('never fits an arc that would sag further than the tolerance (coarse tessellation)', () => {
    // 10° steps on r = 100: the chords lie 0.38 inside the circle, so at 0.05 no arc may replace them
    const v: PolylineVertex[] = Array.from({ length: 10 }, (_, i) => ({ x: 100 * Math.cos((i * Math.PI) / 18), y: 100 * Math.sin((i * Math.PI) / 18) }));
    const res = simplifyPathWithinTolerance({ vertices: v, closed: false }, { tolerance: 0.05 });
    expect(res.vertices.every((p) => !p.bulge)).toBe(true);
    expect(hausdorff(v, res.vertices, false, 0.05)).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  it('keeps true arcs (bulges) and fixed points exactly', () => {
    const v: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 10, y: 0.01 }, { x: 20, y: 0, bulge: 0.5 }, { x: 30, y: 0 }, { x: 40, y: 0.02 }, { x: 50, y: 0 }, { x: 60, y: 0 },
    ];
    const res = simplifyPathWithinTolerance({ vertices: v, closed: false, fixed: new Set([5]) }, { tolerance: 0.1 });
    expect(res.vertices).toEqual([{ x: 0, y: 0 }, { x: 20, y: 0, bulge: 0.5 }, { x: 30, y: 0 }, { x: 50, y: 0 }, { x: 60, y: 0 }]);
  });

  it('stays within the tolerance on random noisy lines (measured along the whole line)', () => {
    let seed = 99;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let trial = 0; trial < 25; trial++) {
      const v: PolylineVertex[] = [];
      let x = 0, y = 0, a = 0;
      const n = 20 + Math.floor(rnd() * 80);
      for (let i = 0; i < n; i++) {
        a += (rnd() - 0.5) * (trial % 3 === 0 ? 2.5 : 0.4);
        x += Math.cos(a) * (0.5 + rnd() * 3);
        y += Math.sin(a) * (0.5 + rnd() * 3);
        v.push({ x, y });
      }
      const tol = 0.05 + rnd() * 1.5;
      const closed = trial % 2 === 0;
      const res = simplifyPathWithinTolerance({ vertices: v, closed }, { tolerance: tol });
      expect(measureDeviation(v, closed, res.vertices, res.kept)).toBeLessThanOrEqual(tol * (1 + 1e-9));
      expect(hausdorff(v, res.vertices, closed, tol / 20)).toBeLessThanOrEqual(tol * 1.001 + 1e-9);
    }
  });
});
