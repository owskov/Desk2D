import { polygonSignedArea, tagExactLoop, type Point2D } from '@geom/index';
import type { HatchEntity } from '@core/index';

export interface FillCounts {
  imported: number;
  backgrounds: number;
  glyphs: number;
  gradients: number;
  skipped: number;
}

export const fillCounts = (): FillCounts => ({ imported: 0, backgrounds: 0, glyphs: 0, gradients: 0, skipped: 0 });

/**
 * The PDF writer uses 64 equally spaced points and rounds to 0.001 pt. Check the
 * entire ordered ring, including phase, against that sampling (not just a bbox).
 * The mean removes the translation; the first Fourier coefficient removes the
 * phase without using any single rounded vertex as the radius.
 */
export function sampledCircle(points: Point2D[], tolerance = 0.0004) {
  const n = points.length;
  if (n < 32 || n > 4096) return null;
  let x = 0, y = 0;
  for (const p of points) { x += p.x; y += p.y; }
  x /= n;
  y /= n;
  const step = Math.sign(polygonSignedArea(points)) * 2 * Math.PI / n;
  if (!step) return null;
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const c = Math.cos(i * step), s = Math.sin(i * step);
    a += (points[i].x - x) * c + (points[i].y - y) * s;
    b += (points[i].y - y) * c - (points[i].x - x) * s;
  }
  a /= n;
  b /= n;
  const radius = Math.hypot(a, b);
  if (!(radius > 1000 * tolerance)) return null;
  for (let i = 0; i < n; i++) {
    const c = Math.cos(i * step), s = Math.sin(i * step);
    if (Math.hypot(points[i].x - x - a * c + b * s, points[i].y - y - a * s - b * c) > tolerance) return null;
  }
  return { center: { x, y }, radius };
}

/** A hole is a hatch boundary, never an extra stroked (and cuttable) object. */
export function solid(loops: Point2D[][], color: string, solidOpacity: number, tolerance = 1e-8) {
  const fields: Pick<HatchEntity, 'type' | 'pattern' | 'loops' | 'color' | 'solidOpacity' | 'scale' | 'angle' | 'exactLoops'> =
    { type: 'hatch', pattern: 'SOLID', loops, color, solidOpacity, scale: 1, angle: 0 };
  if (loops.some(loop => loop.length >= 32)) {
    const tags = loops.map(loop => {
      const circle = sampledCircle(loop, tolerance);
      if (!circle) return null;
      const r = circle.radius;
      return tagExactLoop(loop, Math.sign(polygonSignedArea(loop)) * Math.PI * r * r, 2 * Math.PI * r);
    });
    if (tags.some(Boolean)) fields.exactLoops = tags;
  }
  return fields;
}
