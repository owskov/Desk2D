/**
 * Exact areas and perimeters of polylines with arcs (bulges): the answer list for area-polylinjebuer-01, written
 * before the fix. 100 % synthetic, no customer files. License: same as Desk2D (GPL-3.0-or-later). Units: mm.
 *
 * Every value is a closed formula, evaluated in double precision (relative accuracy about 1e-16):
 *
 * | Case | Shape | Area | Perimeter |
 * |---|---|---|---|
 * | halfCircles | circle R1000 of two half arcs (bulge 1) | π·10⁶ = 3 141 592.653589793 | 2π·1000 = 6 283.185307179586 |
 * | slot | slot 2000 straight, R500 ends | 2·500·2000 + π·500² = 2 785 398.163397448 | 2·2000 + 2π·500 = 7 141.592653589793 |
 * | roundedRect | 4000 × 3000, corners R300 (bulge tan 22.5°) | 12·10⁶ − (4 − π)·300² = 11 922 743.338823082 | 14 000 − 8·300 + 2π·300 = 13 484.955592153876 |
 * | inwardArc | 2000 × 2000, top side a half arc into the square (bulge −1) | 4·10⁶ − π·10⁶/2 = 2 429 203.673205104 | 6000 + π·1000 = 9 141.592653589793 |
 * | clockwise | roundedRect drawn clockwise (bulges negative) | same as roundedRect (signed: negative) | same |
 * | tinyCircle | circle R0.001 of two half arcs | π·10⁻⁶ | 2π·10⁻³ |
 * | hugeCircle | circle R10 000 000 of two half arcs, centre (10⁸, 10⁸) | π·10¹⁴ | 2π·10⁷ |
 * | tinyBulge | chord 1000, bulge 10⁻⁶ closed by the chord | c²·b/3 = 0.3333333333333 (next term 10⁻¹² relative) | 1000 + 1000·(1 + b²)·atan(b)/b |
 * | nearlyFull | circle R1000 as an arc of 359° (bulge tan 89.75°) and one of 1° | π·10⁶ | 2π·1000 |
 * | mirroredSlot | slot mirrored in the Y axis (x → −x, bulges negated) | same as slot (signed: negative) | same |
 * | ellipse | ELLIPSE 2000 × 1000 (half axes) | 2π·10⁶ = 6 283 185.307179586 | 4a·E(e) = 9 688.448220547676 |
 * | nurbsCircle | rational quadratic NURBS circle R1000 (9 control points, weights √2/2) | π·10⁶ | 2π·1000 |
 *
 * Before the fix, sampling the arcs into chords gave about 0.16 % less (halfCircles: 3 136 548 instead of
 * 3 141 593; slot: 2 784 137 instead of 2 785 398, AREA perimeter 7 140.33 instead of 7 141.59).
 */

const PI = Math.PI;
const T = Math.tan(PI / 8);

export const ARC_AREA_FACIT = {
  halfCircles: {
    vertices: [{ x: -1000, y: 0, bulge: 1 }, { x: 1000, y: 0, bulge: 1 }],
    area: PI * 1e6,
    perimeter: 2 * PI * 1000,
    signed: 1,
  },
  slot: {
    vertices: [{ x: 0, y: 0 }, { x: 2000, y: 0, bulge: 1 }, { x: 2000, y: 1000 }, { x: 0, y: 1000, bulge: 1 }],
    area: 2 * 500 * 2000 + PI * 500 * 500,
    perimeter: 2 * 2000 + 2 * PI * 500,
    signed: 1,
  },
  roundedRect: {
    vertices: [
      { x: 300, y: 0 }, { x: 3700, y: 0, bulge: T }, { x: 4000, y: 300 }, { x: 4000, y: 2700, bulge: T },
      { x: 3700, y: 3000 }, { x: 300, y: 3000, bulge: T }, { x: 0, y: 2700 }, { x: 0, y: 300, bulge: T },
    ],
    area: 4000 * 3000 - (4 - PI) * 300 * 300,
    perimeter: 2 * (4000 + 3000) - 8 * 300 + 2 * PI * 300,
    signed: 1,
  },
  inwardArc: {
    vertices: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000, bulge: -1 }, { x: 0, y: 2000 }],
    area: 4e6 - (PI * 1e6) / 2,
    perimeter: 6000 + PI * 1000,
    signed: 1,
  },
  clockwise: {
    // roundedRect reversed: each bulge moves to the vertex before it and changes sign.
    vertices: [
      { x: 300, y: 0, bulge: -T }, { x: 0, y: 300 }, { x: 0, y: 2700, bulge: -T }, { x: 300, y: 3000 },
      { x: 3700, y: 3000, bulge: -T }, { x: 4000, y: 2700 }, { x: 4000, y: 300, bulge: -T }, { x: 3700, y: 0 },
    ],
    area: 4000 * 3000 - (4 - PI) * 300 * 300,
    perimeter: 2 * (4000 + 3000) - 8 * 300 + 2 * PI * 300,
    signed: -1,
  },
  tinyCircle: {
    vertices: [{ x: -0.001, y: 0, bulge: 1 }, { x: 0.001, y: 0, bulge: 1 }],
    area: PI * 1e-6,
    perimeter: 2 * PI * 1e-3,
    signed: 1,
  },
  hugeCircle: {
    vertices: [{ x: 1e8 - 1e7, y: 1e8, bulge: 1 }, { x: 1e8 + 1e7, y: 1e8, bulge: 1 }],
    area: PI * 1e14,
    perimeter: 2 * PI * 1e7,
    signed: 1,
  },
  tinyBulge: {
    vertices: [{ x: 0, y: 0, bulge: 1e-6 }, { x: 1000, y: 0 }],
    area: (1000 * 1000 * 1e-6) / 3,
    perimeter: 1000 + (1000 * (1 + 1e-12) * Math.atan(1e-6)) / 1e-6,
    signed: 1,
  },
  nearlyFull: {
    vertices: [
      { x: 1000, y: 0, bulge: Math.tan(((359 / 4) * PI) / 180) },
      { x: 1000 * Math.cos((359 * PI) / 180), y: 1000 * Math.sin((359 * PI) / 180), bulge: Math.tan(((1 / 4) * PI) / 180) },
    ],
    area: PI * 1e6,
    perimeter: 2 * PI * 1000,
    signed: 1,
  },
  mirroredSlot: {
    vertices: [{ x: 0, y: 0 }, { x: -2000, y: 0, bulge: -1 }, { x: -2000, y: 1000 }, { x: 0, y: 1000, bulge: -1 }],
    area: 2 * 500 * 2000 + PI * 500 * 500,
    perimeter: 2 * 2000 + 2 * PI * 500,
    signed: -1,
  },
};

/** ELLIPSE with half axes 2000 and 1000: P = 4a·E(e), e² = 3/4 (reference value to 16 digits). */
export const ELLIPSE_FACIT = { rx: 2000, ry: 1000, area: 2 * PI * 1e6, perimeter: 9688.448220547676 };

/** Rational quadratic NURBS circle of radius R (exact circle). */
export function nurbsCircle(R = 1000) {
  const w = Math.SQRT1_2;
  return {
    points: [
      { x: R, y: 0 }, { x: R, y: R }, { x: 0, y: R }, { x: -R, y: R }, { x: -R, y: 0 },
      { x: -R, y: -R }, { x: 0, y: -R }, { x: R, y: -R }, { x: R, y: 0 },
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    degree: 2,
    area: PI * R * R,
    perimeter: 2 * PI * R,
  };
}

/**
 * A DXF (AC1015) with the same shapes, and a hatch whose boundary is the slot as a polyline loop with bulges plus
 * a hole bounded by two arc edges (a circle R200 at (1000, 500)). Hatch area: slot − π·200².
 * For a check in another CAD program: AREA / LIST on each object.
 */
export function arcAreaDxf() {
  const out = [];
  const pair = (code, value) => out.push(String(code), String(value));
  pair(0, 'SECTION'); pair(2, 'HEADER'); pair(9, '$ACADVER'); pair(1, 'AC1015'); pair(9, '$INSUNITS'); pair(70, 4); pair(0, 'ENDSEC');
  pair(0, 'SECTION'); pair(2, 'ENTITIES');
  let handle = 0x100;
  const lw = (layer, vertices, dx = 0, dy = 0) => {
    pair(0, 'LWPOLYLINE'); pair(5, (handle++).toString(16).toUpperCase()); pair(100, 'AcDbEntity'); pair(8, layer);
    pair(100, 'AcDbPolyline'); pair(90, vertices.length); pair(70, 1);
    for (const v of vertices) {
      pair(10, v.x + dx); pair(20, v.y + dy);
      if (v.bulge) pair(42, v.bulge);
    }
  };
  lw('HALF', ARC_AREA_FACIT.halfCircles.vertices, 0, 5000);
  lw('SLOT', ARC_AREA_FACIT.slot.vertices, 3000, 5000);
  lw('ROUND', ARC_AREA_FACIT.roundedRect.vertices, 7000, 5000);
  lw('INWARD', ARC_AREA_FACIT.inwardArc.vertices, 12000, 5000);
  // Hatch: slot outline (polyline loop with bulges) and a circular hole of two arc edges.
  pair(0, 'HATCH'); pair(5, (handle++).toString(16).toUpperCase()); pair(100, 'AcDbEntity'); pair(8, 'FILL');
  pair(100, 'AcDbHatch'); pair(10, 0); pair(20, 0); pair(30, 0); pair(210, 0); pair(220, 0); pair(230, 1);
  pair(2, 'SOLID'); pair(70, 1); pair(71, 0); pair(91, 2);
  const slot = ARC_AREA_FACIT.slot.vertices;
  pair(92, 3); pair(72, 1); pair(73, 1); pair(93, slot.length);
  for (const v of slot) { pair(10, v.x); pair(20, v.y); pair(42, v.bulge ?? 0); }
  pair(97, 0);
  pair(92, 16); pair(93, 2);
  for (const [s, e] of [[0, 180], [180, 360]]) {
    pair(72, 2); pair(10, 1000); pair(20, 500); pair(40, 200); pair(50, s); pair(51, e); pair(73, 1);
  }
  pair(97, 0);
  pair(75, 1); pair(76, 1); pair(98, 0);
  pair(0, 'ENDSEC'); pair(0, 'EOF');
  return { dxf: out.join('\n') + '\n', hatchArea: ARC_AREA_FACIT.slot.area - PI * 200 * 200 };
}
