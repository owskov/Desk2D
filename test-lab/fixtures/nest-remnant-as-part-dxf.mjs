/**
 * Synthetic DXF for 2D Nesting: a remnant sheet drawn among the parts (nesting-pladerest K2, point 4). 100 % generated
 * here, no customer files. License: same as Desk2D (GPL-3.0-or-later). Units: mm (INSUNITS 4).
 *
 * An L-shaped remnant 520 × 360 (notch 220 × 150 top right, a rounded corner bottom right, a Ø40 hole at 150,180)
 * with the text "RESTPLADE 520x360 (L-FORM)" inside it, and two parts beside it (160 × 110 and 120 × 80, one with the
 * text "ARMREST", which is no remnant word).
 *
 * Expected (written before the fix): the remnant starts unticked with the reason and "Nest on this remnant →"; the
 * two parts stay ticked. On the remnant, both parts fit inside the L, outside the notch and clear of the hole.
 */

import { buildDxf } from './synthetic-laser-dxf.mjs';

export const REMNANT = {
  pts: [[0, 0, 0], [470, 0, 0.4142], [520, 50, 0], [520, 210, 0], [300, 210, 0], [300, 360, 0], [0, 360, 0]],
  notch: { minX: 300, minY: 210 },
  w: 520,
  h: 360,
  hole: { x: 150, y: 180, r: 20 },
};
export const PARTS = [
  { x: 700, y: 0, w: 160, h: 110 },
  { x: 900, y: 0, w: 120, h: 80 },
];

const rectPoly = (layer, { x, y, w, h }) => ({ t: 'LWPOLYLINE', layer, closed: true, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

export function remnantAmongParts() {
  return buildDxf({
    layers: [{ name: 'KONTUR' }, { name: 'TEKST', color: 2 }],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: REMNANT.pts },
      { t: 'CIRCLE', layer: 'KONTUR', c: [REMNANT.hole.x, REMNANT.hole.y], r: REMNANT.hole.r },
      { t: 'TEXT', layer: 'TEKST', p: [40, 300], h: 12, text: 'RESTPLADE 520x360 (L-FORM)' },
      ...PARTS.map((p) => rectPoly('KONTUR', p)),
      { t: 'TEXT', layer: 'TEKST', p: [910, 30], h: 8, text: 'ARMREST' },
    ],
  });
}
