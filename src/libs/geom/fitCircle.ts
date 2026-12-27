import type { Point2D } from './types';
import { dist } from './vec';

/** Least-squares circle through points (Kåsa), exact for three points. Null for a straight row. */
export function fitCircle(points: readonly Point2D[]): { center: Point2D; radius: number } | null {
  const n = points.length;
  if (n < 3) return null;
  // Work relative to the centroid for numerical stability.
  let mx = 0, my = 0;
  for (const p of points) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of points) {
    const u = p.x - mx, v = p.y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  const scale = Math.max(suu, svv);
  if (!(scale > 0) || Math.abs(det) <= scale * scale * 1e-12) return null;
  const a = 0.5 * (suuu + suvv), b = 0.5 * (svvv + svuu);
  const uc = (a * svv - b * suv) / det;
  const vc = (b * suu - a * suv) / det;
  const center = { x: uc + mx, y: vc + my };
  let r = 0;
  for (const p of points) r += dist(p, center);
  return { center, radius: r / n };
}
