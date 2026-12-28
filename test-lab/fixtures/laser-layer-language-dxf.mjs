/**
 * ailaser-ukendt-lag-01: synthetic plates with layer names in Polish and Spanish for Laser Studio (AILASER).
 * 100 % generated here — no customer files. License: same as Desk2D (GPL-3.0-or-later).
 *
 * The hole layer has a marking colour (green = engrave, blue = score), so only its name says the holes are cut. The
 * QC layer has a name no word list knows: it must never be cut or engraved under a green status without a choice.
 */
import { buildDxf } from './synthetic-laser-dxf.mjs';

/** Five hole centres inside the 200 × 120 plate. */
export const PLATE_HOLES = [[20, 20], [180, 20], [20, 100], [180, 100], [100, 60]];

/**
 * A 200 × 120 plate: outline on `outline` (white), five Ø8 holes on `holes` (`holeColor`, ACI), a QC rectangle on
 * `qc` (white, inside the plate) and a bend line on `bend` (blue).
 */
export function makeLanguagePlateDxf({
  outline = 'KONTUR',
  holes = 'OTWORY',
  holeColor = 3,
  qc = 'KONTROLA_QC',
  bend = 'GIECIE',
} = {}) {
  return buildDxf({
    layers: [
      { name: outline, color: 7 },
      { name: holes, color: holeColor },
      { name: qc, color: 7 },
      { name: bend, color: 5 },
    ],
    entities: [
      { t: 'LWPOLYLINE', layer: outline, closed: true, pts: [[0, 0], [200, 0], [200, 120], [0, 120]] },
      ...PLATE_HOLES.map(([x, y]) => ({ t: 'CIRCLE', layer: holes, c: [x, y], r: 4 })),
      { t: 'LWPOLYLINE', layer: qc, closed: true, pts: [[60, 30], [90, 30], [90, 45], [60, 45]] },
      { t: 'LINE', layer: bend, a: [0, 80], b: [200, 80] },
    ],
  });
}

/** The Polish plate from the UX test: green OTWORY holes, KONTROLA_QC, GIĘCIE written without the accent. */
export function makePolishPlateDxf() {
  return makeLanguagePlateDxf();
}

/** The Spanish plate: blue AGUJEROS holes on CONTORNO, CONTROL_QC and PLEGADO. */
export function makeSpanishPlateDxf() {
  return makeLanguagePlateDxf({ outline: 'CONTORNO', holes: 'AGUJEROS', holeColor: 5, qc: 'CONTROL_QC', bend: 'PLEGADO' });
}
