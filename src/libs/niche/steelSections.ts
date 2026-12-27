import type { PolylineVertex } from '@geom/index';

export const steelFamilies = ['HEA', 'HEB', 'IPE', 'UPN', 'SHS', 'RHS', 'CHS'] as const;
export type SteelFamily = typeof steelFamilies[number];
export type HollowStandard = 'EN 10210' | 'EN 10219';
export function isSteelFamily(kind: string): kind is SteelFamily {
  return steelFamilies.some(family => family === kind);
}

// EN 10365:2017, mm. Nominal fillets and UPN taper per ArcelorMittal
// European sections catalogue (PL/EN/CZ, HE, IPE and UPN dimension tables).
// Each row gives the designation, actual height, width, web, flange and radius.
type Rolled = [size: number, h: number, b: number, tw: number, tf: number, r: number, toe?: number];
const rolled: Record<'HEA' | 'HEB' | 'IPE' | 'UPN', Rolled[]> = {
  HEA: [
    [100, 96, 100, 5, 8, 12], [120, 114, 120, 5, 8, 12], [140, 133, 140, 5.5, 8.5, 12],
    [160, 152, 160, 6, 9, 15], [180, 171, 180, 6, 9.5, 15], [200, 190, 200, 6.5, 10, 18],
    [220, 210, 220, 7, 11, 18], [240, 230, 240, 7.5, 12, 21], [260, 250, 260, 7.5, 12.5, 24],
    [280, 270, 280, 8, 13, 24], [300, 290, 300, 8.5, 14, 27], [320, 310, 300, 9, 15.5, 27],
    [340, 330, 300, 9.5, 16.5, 27], [360, 350, 300, 10, 17.5, 27], [400, 390, 300, 11, 19, 27],
  ],
  HEB: [
    [100, 100, 100, 6, 10, 12], [120, 120, 120, 6.5, 11, 12], [140, 140, 140, 7, 12, 12],
    [160, 160, 160, 8, 13, 15], [180, 180, 180, 8.5, 14, 15], [200, 200, 200, 9, 15, 18],
    [220, 220, 220, 9.5, 16, 18], [240, 240, 240, 10, 17, 21], [260, 260, 260, 10, 17.5, 24],
    [280, 280, 280, 10.5, 18, 24], [300, 300, 300, 11, 19, 27], [320, 320, 300, 11.5, 20.5, 27],
    [340, 340, 300, 12, 21.5, 27], [360, 360, 300, 12.5, 22.5, 27], [400, 400, 300, 13.5, 24, 27],
  ],
  IPE: [
    [80, 80, 46, 3.8, 5.2, 5], [100, 100, 55, 4.1, 5.7, 7], [120, 120, 64, 4.4, 6.3, 7],
    [140, 140, 73, 4.7, 6.9, 7], [160, 160, 82, 5, 7.4, 9], [180, 180, 91, 5.3, 8, 9],
    [200, 200, 100, 5.6, 8.5, 12], [220, 220, 110, 5.9, 9.2, 12], [240, 240, 120, 6.2, 9.8, 15],
    [270, 270, 135, 6.6, 10.2, 15], [300, 300, 150, 7.1, 10.7, 15], [330, 330, 160, 7.5, 11.5, 18],
    [360, 360, 170, 8, 12.7, 18], [400, 400, 180, 8.6, 13.5, 21],
  ],
  UPN: [
    [50, 50, 38, 5, 7, 7, 3.5], [65, 65, 42, 5.5, 7.5, 7.5, 4], [80, 80, 45, 6, 8, 8, 4],
    [100, 100, 50, 6, 8.5, 8.5, 4.5], [120, 120, 55, 7, 9, 9, 4.5], [140, 140, 60, 7, 10, 10, 5],
    [160, 160, 65, 7.5, 10.5, 10.5, 5.5], [180, 180, 70, 8, 11, 11, 5.5], [200, 200, 75, 8.5, 11.5, 11.5, 6],
    [220, 220, 80, 9, 12.5, 12.5, 6.5], [240, 240, 85, 9.5, 13, 13, 6.5], [260, 260, 90, 10, 14, 14, 7],
    [280, 280, 95, 10, 15, 15, 7.5], [300, 300, 100, 10, 16, 16, 8], [320, 320, 100, 14, 17.5, 17.5, 8.8],
    [350, 350, 100, 14, 16, 16, 8], [380, 380, 102, 13.5, 16, 16, 8], [400, 400, 110, 14, 18, 18, 9],
  ],
};

// Selected nominal sizes. Height, width (diameter for CHS), then available wall thicknesses.
const tubes: Record<'SHS' | 'RHS' | 'CHS', number[][]> = {
  SHS: [
    [40, 40, 3.2, 4], [50, 50, 3.2, 4, 5], [60, 60, 4, 5], [80, 80, 4, 5, 6.3],
    [100, 100, 4, 5, 6.3, 8], [120, 120, 5, 6.3, 8], [150, 150, 6.3, 8, 10], [200, 200, 8, 10, 12.5],
  ],
  RHS: [
    [60, 40, 3.2, 4], [80, 40, 3.2, 4, 5], [100, 50, 4, 5, 6.3], [100, 60, 4, 5],
    [120, 60, 4, 5, 6.3], [120, 80, 5, 6.3, 8], [150, 100, 5, 6.3, 8], [200, 100, 6.3, 8, 10],
  ],
  CHS: [
    [33.7, 33.7, 3.2], [42.4, 42.4, 3.2, 4], [48.3, 48.3, 3.2, 4],
    [60.3, 60.3, 3.2, 4, 5], [76.1, 76.1, 4, 5], [88.9, 88.9, 4, 5, 6.3],
    [114.3, 114.3, 5, 6.3], [139.7, 139.7, 5, 6.3], [168.3, 168.3, 6.3, 8], [219.1, 219.1, 8, 10],
  ],
};

export function steelSizes(family: SteelFamily): string[] {
  if (family === 'SHS' || family === 'RHS' || family === 'CHS') {
    return tubes[family].flatMap(([h, b, ...walls]) =>
      walls.map(t => (family === 'CHS' ? [h, t] : [h, b, t]).join('x')));
  }
  return rolled[family].map(([size]) => String(size));
}

// Each corner is the intersection of two straight faces, optionally with a
// tangent fillet. The signed turn distinguishes root fillets from convex toes.
type Corner = [x: number, y: number, radius?: number];
function contour(corners: Corner[]): PolylineVertex[] {
  const vertices: PolylineVertex[] = [];
  corners.forEach(([x, y, radius], i) => {
    if (!radius) {
      vertices.push({ x, y });
      return;
    }
    const [ax, ay] = corners[(i + corners.length - 1) % corners.length];
    const [bx, by] = corners[(i + 1) % corners.length];
    const a = Math.atan2(y - ay, x - ax);
    const b = Math.atan2(by - y, bx - x);
    const turn = Math.atan2(Math.sin(b - a), Math.cos(b - a));
    const offset = radius * Math.tan(Math.abs(turn) / 2);
    vertices.push({ x: x - offset * Math.cos(a), y: y - offset * Math.sin(a), bulge: Math.tan(turn / 4) });
    vertices.push({ x: x + offset * Math.cos(b), y: y + offset * Math.sin(b) });
  });
  return vertices;
}

function rectangle(x: number, y: number, r: number): Corner[] {
  return [[-x, -y, r], [x, -y, r], [x, y, r], [-x, y, r]];
}

export interface SteelSection {
  name: string;
  size: string;
  standard: HollowStandard | 'EN 10365';
  dimensions: string;
  contours: PolylineVertex[][];
  circles: number[];
}

export function steelSection(family: SteelFamily, size = steelSizes(family)[0], standard: HollowStandard = 'EN 10210'): SteelSection {
  const name = family + ' ' + size;
  if (family === 'SHS' || family === 'RHS' || family === 'CHS') {
    if (!steelSizes(family).includes(size)) throw new RangeError(name);
    const values = size.split('x').map(Number);
    const [h, b] = values;
    const t = values[values.length - 1];
    if (family === 'CHS') {
      return { name, size, standard, dimensions: `Ø${h} · t=${t} mm`, contours: [], circles: [h / 2, h / 2 - t] };
    }
    // Calculation radii, EN 10210-2 and EN 10219-2 Annex A. Hot-finished
    // corners do not have concentric inner and outer arcs.
    const hot = standard === 'EN 10210';
    const ro = t * (hot ? 1.5 : t <= 6 ? 2 : t <= 10 ? 2.5 : 3);
    const ri = hot ? t : ro - t;
    return {
      name, size, standard, dimensions: `h=${h} · b=${b} · t=${t} · rₒ=${+ro.toFixed(3)} · rᵢ=${+ri.toFixed(3)} mm`,
      contours: [contour(rectangle(b / 2, h / 2, ro)), contour(rectangle(b / 2 - t, h / 2 - t, ri).reverse())],
      circles: [],
    };
  }
  const row = rolled[family].find(([n]) => String(n) === size);
  if (!row) throw new RangeError(name);
  const [, h, b, tw, tf, r, toe] = row;
  const x = b / 2, y = h / 2, w = tw / 2, f = y - tf;
  let corners: Corner[];
  let dimensions = `h=${h} · b=${b} · tw=${tw} · tf=${tf} · r=${r}`;
  if (toe) {
    // tf is measured u from the free end, not at the root or at the toe.
    const slope = h <= 300 ? 0.08 : 0.05;
    const u = h <= 300 ? b / 2 : (b - tw) / 2;
    const tip = f + u * slope, root = tip - (b - tw) * slope;
    corners = [[-x, -y], [x, -y], [x, -tip, toe], [tw - x, -root, r],
      [tw - x, root, r], [x, tip, toe], [x, y], [-x, y]];
    dimensions += ` · r₂=${toe} mm · ${slope * 100}%`;
  } else {
    dimensions += ' mm';
    corners = [[-x, -y], [x, -y], [x, -f], [w, -f, r], [w, f, r], [x, f],
      [x, y], [-x, y], [-x, f], [-w, f, r], [-w, -f, r], [-x, -f]];
  }
  return { name, size, standard: 'EN 10365', dimensions, contours: [contour(corners)], circles: [] };
}
