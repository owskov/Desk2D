/**
 * graveringsramme-konflikt-01: a synthetic name plate for Engrave Name on a drawing prepared for laser (Vitest + Suite 08).
 * 100 % generated here — no customer files. License: same as Desk2D (GPL-3.0-or-later).
 *
 * Plate 120 × 60 mm with a Ø5 hole on PLADE and an engraved frame 98 × 48 mm on GRAVERING (finde-ux-20261225-1855 K7).
 * `units: 'in'` draws the same plate in inches.
 */
import { buildDxf } from './synthetic-laser-dxf.mjs';

export function makeEngraveFramePlateDxf(units = 'mm') {
  const k = units === 'in' ? 1 / 25.4 : 1;
  const s = (v) => Number((v * k).toFixed(6));
  return buildDxf({
    units: units === 'in' ? 1 : 4,
    layers: [
      { name: 'PLADE', color: 7 },
      { name: 'GRAVERING', color: 7 },
    ],
    entities: [
      { t: 'LWPOLYLINE', layer: 'PLADE', closed: true, pts: [[0, 0], [s(120), 0], [s(120), s(60)], [0, s(60)]] },
      { t: 'CIRCLE', layer: 'PLADE', c: [s(8), s(30)], r: s(2.5) },
      { t: 'LWPOLYLINE', layer: 'GRAVERING', closed: true, pts: [[s(16), s(6)], [s(114), s(6)], [s(114), s(54)], [s(16), s(54)]] },
    ],
  });
}
