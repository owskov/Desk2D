/**
 * Curved polyline segments (bulge) as seen by the dimensional rules: a `radius` / `diameter` rule on a polyline names
 * the segment by its two vertices (`pointIndices: [i, j]`). The segment keeps its included angle (the bulge), so the
 * radius follows the chord: r = chord · (1 + b²) / (4 |b|). Only plain numbers here, so the solver, the DOF analysis
 * and the associative dimensions can share it without import cycles.
 */
import type { CadEntity } from '../core/types';

const BULGE_EPS = 1e-9;

/**
 * The vertex that holds the bulge of the segment between neighbouring vertices `i` and `j` of `e` (the segment's
 * start in drawing order), or -1 when they are not neighbours. Without `j` the segment starting at `i` is meant.
 */
export function polylineSegmentStart(e: CadEntity, i: number | undefined, j?: number): number {
  if (e.type !== 'polyline' || i === undefined || !Number.isInteger(i)) return -1;
  const n = e.vertices.length;
  if (i < 0 || i >= n) return -1;
  if (j === undefined) return e.closed || i < n - 1 ? i : -1;
  if (!Number.isInteger(j) || j < 0 || j >= n) return -1;
  if (j === i + 1 || (e.closed && n > 2 && i === n - 1 && j === 0)) return i;
  if (i === j + 1 || (e.closed && n > 2 && j === n - 1 && i === 0)) return j;
  return -1;
}

/** The far vertex of the segment that starts at `start`. */
export function polylineSegmentEnd(e: Extract<CadEntity, { type: 'polyline' }>, start: number): number {
  return (start + 1) % e.vertices.length;
}

/** The bulge of a curved segment between `i` and `j`, or 0 for a straight one / no segment. */
export function polylineSegmentBulge(e: CadEntity, i: number | undefined, j?: number): number {
  const start = polylineSegmentStart(e, i, j);
  if (start < 0 || e.type !== 'polyline') return 0;
  const b = e.vertices[start].bulge ?? 0;
  return Math.abs(b) > BULGE_EPS && Number.isFinite(b) ? b : 0;
}

/** r / chord for a segment with bulge `b` (b ≠ 0). */
export function bulgeRadiusPerChord(b: number): number {
  return (1 + b * b) / (4 * Math.abs(b));
}
