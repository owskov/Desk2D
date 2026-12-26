import type { Point2D } from './types';

/** Original section symbols. Coordinates are millimetres, relative to the centre of a repeat. */
export interface HatchLineFamily {
  angleDeg: number;
  spacing: number;
  offsetX?: number;
  offsetY?: number;
  shift?: number; // advance along the stroke from one parallel row to the next
  dash?: number[];
}

type Vertex = [number, number];

/** Turn a polyline repeated on a square lattice into ordinary dashed line families.
 * For primitive direction (u,v), a neighbour (i,j) satisfies u*j-v*i=1.
 * Its normal projection is the row spacing and the tangential one is the dash phase.
 * All construction coordinates are small integers. This runs once at module load.
 */
function motif(pitch: number, ...points: Vertex[]): HatchLineFamily[] {
  return points.slice(1).map(([x, y], n) => {
    const [a, b] = points[n];
    const dx = x - a, dy = y - b;
    let g = Math.abs(dx), r = Math.abs(dy);
    while (r) [g, r] = [r, g % r];
    const u = dx / g, v = dy / g;
    const length = Math.hypot(u, v);
    let i = u ? 0 : -v;
    while (u && (1 + v * i) % u) i++;
    const j = u ? (1 + v * i) / u : 0;
    const spacing = pitch / length;
    return {
      angleDeg: Math.atan2(v, u) * 180 / Math.PI,
      offsetX: (a * u + b * v) / length, offsetY: (b * u - a * v) / length,
      spacing, shift: spacing * (i * u + j * v),
      dash: [length * g, length * (pitch - g)],
    };
  });
}

const row = (angleDeg: number, spacing: number, offsetY = 0, dash?: number[]): HatchLineFamily =>
  ({ angleDeg, spacing, offsetY, dash });

export const MATERIAL_FAMILIES = {
  D2_WOOL: motif(100, [-20, 49], [20, 49], [30, 44], [34, 36], [34, 32], [16, -22],
    [16, -36], [20, -44], [30, -49], [70, -49], [80, -44], [84, -36], [84, -22],
    [66, 32], [66, 36], [70, 44], [80, 49]),
  D2_RIGID: [row(45, 28), row(135, 28), row(45, 28, 4)],
  D2_END: [
    ...motif(80, [-40, -40], [40, 40]), ...motif(80, [-40, 40], [40, -40]),
    ...[8, 18, 30].flatMap(r => motif(80, [-r, 0], [-r, -r / 2], [-r / 2, -r],
      [r / 2, -r], [r, -r / 2], [r, r / 2], [r / 2, r], [-r / 2, r], [-r, r / 2], [-r, 0])),
  ],
  D2_GRAIN: [row(0, 60), ...motif(60, [-30, 12], [-10, 12], [10, 16], [30, 12]),
    ...motif(60, [-30, -10], [-10, -14], [10, -14], [30, -10]),
    ...motif(60, [-20, -28], [0, -23], [20, -28], [0, -33], [-20, -28])],
  D2_PLY: [row(0, 12), row(0, 12, 6, [12, 4])],
  D2_GYPSUM: [row(0, 12, 0, [2, 10]), { ...row(0, 12, 6, [2, 10]), offsetX: 6 }],
  D2_PLASTER: [row(55, 10, 0, [5, 9]), row(55, 10, 5, [1, 13])],
  D2_SAND: [...motif(36, [-12, 6], [-8, 14], [-4, 6], [-12, 6]),
    ...motif(36, [4, -10], [8, -14], [14, -8], [10, -4], [4, -10]),
    row(0, 18, 0, [2, 16]), row(90, 36, 12, [2, 16])],
  D2_EARTH: [0, 90].flatMap(angle => [-6, 0, 6].map(y => ({
    ...row(angle, 20, y, [16, 24]), offsetX: angle ? 12 : -8, shift: 20,
  }))),
  D2_STEEL: [row(45, 16), row(45, 16, 4), row(45, 16, 8)],
  D2_TILE: [row(0, 100, -2), row(0, 100, 2), row(90, 100, -2), row(90, 100, 2)],
};
export type MaterialName = keyof typeof MATERIAL_FAMILIES;
export const isMaterial = (name: string): name is MaterialName =>
  Object.prototype.hasOwnProperty.call(MATERIAL_FAMILIES, name);

/** Enlarge the entire repeat, never just one family (which would tear apart the motif).
 * Bound row and dash work even in extreme aspect ratios, and the total over all families. */
export function materialRenderScale(name: MaterialName, w: number, h: number, scale: number, rows = 600): number {
  const diagonal = Math.hypot(w, h);
  let min = 0, density = 0;
  for (const f of MATERIAL_FAMILIES[name]) {
    min = Math.max(min, diagonal / (rows * f.spacing));
    if (f.dash) {
      const pitch = f.dash[0] + f.dash[1];
      min = Math.max(min, diagonal / (1998 * pitch));
      density += 1 / (pitch * f.spacing);
    }
  }
  return Math.max(scale > 0 && Number.isFinite(scale) ? scale : 1, min, Math.sqrt(w * h * density / 60000));
}

/** The centre of the clip box is also the origin written to exchange files. */
export function materialBounds(loops: readonly (readonly Point2D[])[]) {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const loop of loops) for (const p of loop) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    bottom = Math.min(bottom, p.y);
    top = Math.max(top, p.y);
  }
  return { x: (left + right) / 2, y: (bottom + top) / 2, w: right - left, h: top - bottom };
}

/** DXF and R2000 share world-space origins, world-space row vectors and signed dash lengths.
 * The stored scale/angle describe the entity. These explicit lines already include both. */
export function materialDefinition(name: MaterialName, loops: readonly (readonly Point2D[])[], angle: number, scale: number) {
  const box = materialBounds(loops);
  const s = materialRenderScale(name, box.w, box.h, scale);
  return MATERIAL_FAMILIES[name].map(f => {
    const degrees = ((f.angleDeg + angle) % 360 + 360) % 360;
    const radians = degrees * Math.PI / 180;
    const c = Math.cos(radians) * s, t = Math.sin(radians) * s;
    const x = f.offsetX ?? 0, y = f.offsetY ?? 0, shift = f.shift ?? 0;
    return {
      degrees, radians,
      x: box.x + c * x - t * y, y: box.y + t * x + c * y,
      dx: c * shift - t * f.spacing, dy: t * shift + c * f.spacing,
      dash: (f.dash ?? []).map((d, i) => (i % 2 ? -d : d) * s),
    };
  });
}
