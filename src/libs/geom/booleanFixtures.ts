import type { Point2D } from './types';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Region {
  loops: Point2D[][];
  cutters: Point2D[][];
}

export function rectAlong(a: Point2D, b: Point2D, halfW: number, extA: number, extB: number): Point2D[] {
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
