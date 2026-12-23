import { describe, expect, it } from 'vitest';
import { pointInPolygon, type Point2D } from '@geom/index';
import { LoopEdgeGrid } from './loopEdgeGrid';

/** Deterministic PRNG (mulberry32). */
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

/** Star-shaped blob, optionally snapped to a coarse lattice so it has axis-parallel and repeated coordinates. */
function blob(r: () => number, cx: number, cy: number, rad: number, n: number, snap: number): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = rad * (0.6 + 0.4 * r());
    let x = cx + Math.cos(a) * rr;
    let y = cy + Math.sin(a) * rr;
    if (snap > 0) {
      x = Math.round(x / snap) * snap;
      y = Math.round(y / snap) * snap;
    }
    const last = pts[pts.length - 1];
    if (!last || last.x !== x || last.y !== y) pts.push({ x, y });
  }
  return pts;
}

function scene(seed: number): Point2D[][] {
  const r = rng(seed);
  const loops: Point2D[][] = [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }]];
  for (let k = 0; k < 40; k++) {
    const snap = k % 3 === 0 ? 0.5 : 0;
    loops.push(blob(r, 5 + r() * 90, 5 + r() * 50, 1 + r() * 4, 6 + Math.floor(r() * 60), snap));
  }
  loops.push([{ x: 20, y: 30 }]); // fewer than 3 points: ignored by every query
  loops.push([{ x: -50, y: 30 }, { x: 150, y: 30.25 }, { x: 150, y: 30.5 }]); // long edges (the `large` list)
  return loops;
}

function rayFirstHitDist(origin: Point2D, dir: Point2D, loops: readonly (readonly Point2D[])[], minT: number): number {
  let bestT = Infinity;
  for (const loop of loops) {
    const n = loop.length;
    for (let i = 0; i < n; i++) {
      const c = loop[i];
      const d = loop[(i + 1) % n];
      const ex = d.x - c.x;
      const ey = d.y - c.y;
      const denom = dir.x * ey - dir.y * ex;
      if (Math.abs(denom) < 1e-11) continue;
      const t = ((c.x - origin.x) * ey - (c.y - origin.y) * ex) / denom;
      const u = ((c.x - origin.x) * dir.y - (c.y - origin.y) * dir.x) / denom;
      if (t > minT && u >= -1e-6 && u <= 1 + 1e-6 && t < bestT) bestT = t;
    }
  }
  return bestT;
}

const orient = (a: Point2D, b: Point2D, c: Point2D) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
/** Strict crossing; returns a point only when the segments share one. */
function cross(a: Point2D, b: Point2D, c: Point2D, d: Point2D): Point2D | null {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  if (o1 === 0 || o2 === 0 || o3 === 0 || o4 === 0 || o1 > 0 === o2 > 0 || o3 > 0 === o4 > 0) return null;
  const t = o3 / (o3 - o4);
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/** Query points: random, on vertices, on edges and just beside them. */
function probes(r: () => number, loops: Point2D[][], count: number): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 4;
    if (kind === 0) {
      out.push({ x: -10 + r() * 120, y: -10 + r() * 80 });
      continue;
    }
    const l = loops[1 + Math.floor(r() * (loops.length - 3))];
    const j = Math.floor(r() * l.length);
    const p = l[j];
    const q = l[(j + 1) % l.length];
    if (kind === 1) out.push({ x: p.x, y: p.y });
    else if (kind === 2) out.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
    else out.push({ x: p.x + (r() - 0.5) * 1e-9, y: p.y + (r() - 0.5) * 1e-9 });
  }
  return out;
}

describe('LoopEdgeGrid (F-031) answers exactly like the full loop scans', () => {
  for (const seed of [1, 2, 3]) {
    const loops = scene(seed);
    const grid = new LoopEdgeGrid(loops);
    const valid = loops.map((l) => l.length >= 3);

    it(`point queries, seed ${seed}`, () => {
      const r = rng(100 + seed);
      for (const p of probes(r, loops, 1500)) {
        let parity = false;
        loops.forEach((l, i) => {
          if (valid[i] && pointInPolygon(p, l)) parity = !parity;
        });
        expect(grid.insideEvenOdd(p)).toBe(parity);
        const skip = Math.floor(r() * loops.length);
        expect(grid.pointInAnyLoop(p, skip)).toBe(loops.some((l, i) => i !== skip && valid[i] && pointInPolygon(p, l)));
      }
    });

    it(`ray queries, seed ${seed}`, () => {
      const r = rng(200 + seed);
      const pts = probes(r, loops, 1200);
      for (let i = 0; i < pts.length; i++) {
        const o = pts[i];
        let dir: Point2D;
        if (i % 3 === 0) {
          // Along an edge direction (grazing) or axis-parallel.
          const l = loops[1 + Math.floor(r() * (loops.length - 3))];
          const j = Math.floor(r() * l.length);
          const q = l[(j + 1) % l.length];
          const dx = q.x - l[j].x, dy = q.y - l[j].y;
          const len = Math.hypot(dx, dy) || 1;
          dir = i % 2 === 0 ? { x: dx / len, y: dy / len } : { x: 0, y: r() < 0.5 ? 1 : -1 };
        } else {
          const a = r() * Math.PI * 2;
          dir = { x: Math.cos(a), y: Math.sin(a) };
        }
        const minT = i % 5 === 0 ? 1e-3 : 1e-6;
        expect(grid.rayFirstHit(o, dir, minT)).toBe(rayFirstHitDist(o, dir, loops, minT));
      }
    });

    it(`segment queries, seed ${seed}`, () => {
      const r = rng(300 + seed);
      const pts = probes(r, loops, 1200);
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const p0 = pts[i];
        const p1 = i % 6 === 0 ? { x: p0.x + (r() - 0.5) * 2, y: p0.y + (r() - 0.5) * 2 } : pts[i + 1];
        const skip = Math.floor(r() * loops.length);
        let want = false;
        loops.forEach((l, li) => {
          if (want || li === skip || !valid[li]) return;
          for (let k = 0; k < l.length && !want; k++) if (cross(p0, p1, l[k], l[(k + 1) % l.length])) want = true;
        });
        expect(grid.segmentCrossesAny(p0, p1, cross, skip)).toBe(want);
      }
    });

    it(`ray queries that also name the loop hit (laser-broer-indre-oeer), seed ${seed}`, () => {
      const r = rng(400 + seed);
      const pts = probes(r, loops, 900);
      let hits = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = r() * Math.PI * 2;
        const dir = { x: Math.cos(a), y: Math.sin(a) };
        const t = grid.rayFirstHitLoop(pts[i], dir, 1e-6);
        expect(t).toBe(rayFirstHitDist(pts[i], dir, loops, 1e-6));
        if (t === Infinity) {
          expect(grid.hitLoop).toBe(-1);
          continue;
        }
        hits++;
        // The named loop has an edge at exactly that distance (on a tie any of the tied loops is a right answer).
        expect(grid.hitLoop).toBeGreaterThanOrEqual(0);
        expect(rayFirstHitDist(pts[i], dir, [loops[grid.hitLoop]], 1e-6)).toBe(t);
      }
      expect(hits).toBeGreaterThan(100);
    });

    it(`segment queries with two loops left out, seed ${seed}`, () => {
      const r = rng(500 + seed);
      const pts = probes(r, loops, 800);
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        const skip = Math.floor(r() * loops.length);
        const skip2 = Math.floor(r() * loops.length);
        let want = false;
        loops.forEach((l, li) => {
          if (want || li === skip || li === skip2 || !valid[li]) return;
          for (let k = 0; k < l.length && !want; k++) if (cross(p0, p1, l[k], l[(k + 1) % l.length])) want = true;
        });
        expect(grid.segmentCrossesAny(p0, p1, cross, skip, skip2)).toBe(want);
      }
    });
  }

  it('short segments across dense small edges (crossings in a neighbouring cell)', () => {
    const r = rng(77);
    const ring: Point2D[] = [];
    for (let i = 0; i < 4000; i++) {
      const a = (i / 4000) * Math.PI * 2;
      const rr = 40 + Math.sin(i * 0.7) * 0.5;
      ring.push({ x: 50 + Math.cos(a) * rr, y: 50 + Math.sin(a) * rr });
    }
    const loops = [ring, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]];
    const grid = new LoopEdgeGrid(loops);
    let hits = 0;
    for (let k = 0; k < 4000; k++) {
      const j = Math.floor(r() * ring.length);
      const p = ring[j];
      const q = ring[(j + 1) % ring.length];
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const a = r() * Math.PI * 2;
      const h = 0.05 + r() * 0.4;
      const p0 = { x: m.x - Math.cos(a) * h, y: m.y - Math.sin(a) * h };
      const p1 = { x: m.x + Math.cos(a) * h, y: m.y + Math.sin(a) * h };
      let want = false;
      for (let i = 0; i < ring.length && !want; i++) if (cross(p0, p1, ring[i], ring[(i + 1) % ring.length])) want = true;
      if (want) hits++;
      expect(grid.segmentCrossesAny(p0, p1, cross, 1)).toBe(want);
    }
    expect(hits).toBeGreaterThan(1000);
  });

  it('handles an empty loop set and loops without area', () => {
    const empty = new LoopEdgeGrid([]);
    expect(empty.insideEvenOdd({ x: 0, y: 0 })).toBe(false);
    expect(empty.rayFirstHit({ x: 0, y: 0 }, { x: 1, y: 0 }, 1e-6)).toBe(Infinity);
    const line = new LoopEdgeGrid([[{ x: 0, y: 0 }, { x: 1, y: 0 }]]);
    expect(line.rayFirstHit({ x: 0.5, y: -1 }, { x: 0, y: 1 }, 1e-6)).toBe(
      rayFirstHitDist({ x: 0.5, y: -1 }, { x: 0, y: 1 }, [[{ x: 0, y: 0 }, { x: 1, y: 0 }]], 1e-6),
    );
  });

  it('finds a ray hit from far outside the grid', () => {
    const loops = scene(9);
    const grid = new LoopEdgeGrid(loops);
    const o = { x: -500, y: 31 };
    expect(grid.rayFirstHit(o, { x: 1, y: 0 }, 1e-6)).toBe(rayFirstHitDist(o, { x: 1, y: 0 }, loops, 1e-6));
    expect(grid.rayFirstHit(o, { x: -1, y: 0 }, 1e-6)).toBe(Infinity);
  });
});
