/**
 * ailaser-gravyrtekst-01: four synthetic plates for AI → Laser Studio and engraving text (Vitest + Suite 08).
 * 100 % generated here — no customer files. License: same as Desk2D (GPL-3.0-or-later).
 *
 * T1 plate with text on SKYLT, T2 plate with dimensions and a title block, T3 text and a field inside a block,
 * T4 plate without text (must not change).
 */
import { buildDxf } from './synthetic-laser-dxf.mjs';

/**
 * T1 (like plaque PL-07): outline + 2 holes on KONTUR, TEXT »PL-07« and MTEXT »PUMPE\PRUM 2« on `textLayer`.
 * SKYLT (a sign) does not say cut or engrave, so Auto leaves the texts out and names them. The plaque in K1 had
 * GRAVURE, which the shared layer word list now reads as engraving: `makeTextPlaqueDxf('GRAVURE')`.
 */
export function makeTextPlaqueDxf(textLayer = 'SKYLT') {
  return buildDxf({
    layers: [
      { name: 'KONTUR', color: 7 },
      { name: textLayer, color: 7 },
    ],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[0, 0], [200, 0], [200, 100], [0, 100]] },
      { t: 'CIRCLE', layer: 'KONTUR', c: [10, 50], r: 3 },
      { t: 'CIRCLE', layer: 'KONTUR', c: [190, 50], r: 3 },
      { t: 'TEXT', layer: textLayer, p: [30, 60], h: 20, text: 'PL-07' },
      { t: 'MTEXT', layer: textLayer, p: [30, 40], h: 6, w: 120, text: 'PUMPE\\PRUM 2' },
    ],
  });
}

/** T2: outline + hole on KONTUR, TEXT »AFDELING 3« on GRAVERING, 2 dimensions on DIM, a title block INSERT on TITEL. */
export function makeDimTitlePlaqueDxf() {
  return buildDxf({
    layers: [
      { name: 'KONTUR', color: 7 },
      { name: 'GRAVERING', color: 7 },
      { name: 'DIM', color: 4 },
      { name: 'TITEL', color: 7 },
    ],
    blocks: [
      {
        name: 'TITELFELT',
        entities: [
          { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[0, 0], [60, 0], [60, 30], [0, 30]] },
          { t: 'TEXT', layer: '0', p: [3, 18], h: 4, text: 'TEGN NR 4711' },
        ],
        attdefs: [{ tag: 'DATO', p: [3, 6], h: 3, def: '' }],
      },
    ],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[0, 0], [150, 0], [150, 80], [0, 80]] },
      { t: 'CIRCLE', layer: 'KONTUR', c: [75, 30], r: 5 },
      { t: 'TEXT', layer: 'GRAVERING', p: [20, 55], h: 8, text: 'AFDELING 3' },
      { t: 'DIMLINEAR', layer: 'DIM', a: [0, 0], b: [150, 0], dimLine: [75, -15], textPos: [75, -15] },
      { t: 'DIMLINEAR', layer: 'DIM', a: [150, 0], b: [150, 80], dimLine: [165, 40], textPos: [165, 40], angle: 90 },
      { t: 'INSERT', layer: 'TITEL', name: 'TITELFELT', p: [180, 0], attribs: [{ tag: 'DATO', p: [183, 6], h: 3, value: '2026-12-25' }] },
    ],
  });
}

/** T3: one INSERT on KONTUR of block SKILT (outline + hole on 0, TEXT »EXIT 2« and field NR = »A-12« on GRAVERING). */
export function makeBlockTextPlaqueDxf() {
  return buildDxf({
    layers: [
      { name: 'KONTUR', color: 7 },
      { name: 'GRAVERING', color: 7 },
    ],
    blocks: [
      {
        name: 'SKILT',
        entities: [
          { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[0, 0], [120, 0], [120, 60], [0, 60]] },
          { t: 'CIRCLE', layer: '0', c: [10, 30], r: 3 },
          { t: 'TEXT', layer: 'GRAVERING', p: [25, 30], h: 12, text: 'EXIT 2' },
        ],
        attdefs: [{ tag: 'NR', layer: 'GRAVERING', p: [25, 10], h: 6, def: '' }],
      },
    ],
    entities: [
      { t: 'INSERT', layer: 'KONTUR', name: 'SKILT', p: [0, 0], attribs: [{ tag: 'NR', layer: 'GRAVERING', p: [25, 10], h: 6, value: 'A-12' }] },
    ],
  });
}

/** T4: outline + 2 holes on KONTUR and a closed 10 × 10 logo on ENGRAVE. No text. */
export function makeNoTextPlaqueDxf() {
  return buildDxf({
    layers: [
      { name: 'KONTUR', color: 7 },
      { name: 'ENGRAVE', color: 3 },
    ],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
      { t: 'CIRCLE', layer: 'KONTUR', c: [8, 30], r: 2 },
      { t: 'CIRCLE', layer: 'KONTUR', c: [92, 30], r: 2 },
      { t: 'LWPOLYLINE', layer: 'ENGRAVE', closed: true, pts: [[45, 25], [55, 25], [55, 35], [45, 35]] },
    ],
  });
}
