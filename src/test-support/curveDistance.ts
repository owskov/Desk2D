// Test-only helper (never imported by app code): brute-force distance between two lines with arcs (simplify-tolerance-01).
import type { PolylineVertex } from '@geom/index';

/** Dense points along a polyline with bulges (arcs sampled every 0.5°). */
function densify(vs: readonly PolylineVertex[], closed: boolean, step: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const segs = closed ? vs.length : vs.length - 1;
  for (let s = 0; s < segs; s++) {
    const a = vs[s];
    const b = vs[(s + 1) % vs.length];
    const bulge = a.bulge ?? 0;
    if (!bulge) {
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const k = Math.max(1, Math.ceil(len / step));
      for (let i = 0; i < k; i++) out.push({ x: a.x + ((b.x - a.x) * i) / k, y: a.y + ((b.y - a.y) * i) / k });
      continue;
    }
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    const theta = 4 * Math.atan(bulge);
    const apothem = (chord / 2) * ((1 - bulge * bulge) / (2 * bulge));
    const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * apothem;
    const cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * apothem;
    const r = Math.hypot(a.x - cx, a.y - cy);
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    const k = Math.max(8, Math.ceil((Math.abs(theta) * r) / step), Math.ceil(Math.abs(theta) / (Math.PI / 360)));
    for (let i = 0; i < k; i++) out.push({ x: cx + r * Math.cos(a0 + (theta * i) / k), y: cy + r * Math.sin(a0 + (theta * i) / k) });
  }
  const last = closed ? vs[0] : vs[vs.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}

function distToPolyline(p: { x: number; y: number }, pts: { x: number; y: number }[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/** Two-sided distance between two lines, measured along both (brute force). */
export function hausdorff(a: readonly PolylineVertex[], b: readonly PolylineVertex[], closed: boolean, step: number): number {
  const da = densify(a, closed, step);
  const db = densify(b, closed, step);
  let worst = 0;
  for (const p of da) worst = Math.max(worst, distToPolyline(p, db));
  for (const p of db) worst = Math.max(worst, distToPolyline(p, da));
  return worst;
}
