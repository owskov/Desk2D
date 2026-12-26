/**
 * Synthetic "customer" drawings for a laser workshop (core-laserrens-01). 100 % generated here — no customer data.
 * License: same as Desk2D (GPL-3.0-or-later).
 *
 * Each drawing is what a workshop gets sent: a part in mm or inches with a title block (as loose geometry, on its own
 * layer or as a block with attributes), dimensions, bend lines with their notes, general notes in Danish, German or
 * Spanish, a line drawn twice, a line lying on part of an edge, and small gaps in the outline. Every 10th file has a
 * hole on a layer whose name says nothing, which the user must be shown.
 *
 * `expect` is the exact cut in file units, so a test can measure the saved file against it.
 */
import { buildDxf } from './synthetic-laser-dxf.mjs';

const WORDS = {
  da: {
    cut: 'KONTUR', bend: 'BUK', dim: 'MÅL', text: 'TEKST', title: 'TEGNINGSHOVED',
    bendNote: 'BUK 90° OP R2', note: 'Alle kanter afgrates', material: 'Materiale: rustfri 1.4301 t=2', name: 'Beslag', drawing: 'Tegning nr.', labels: ['Tegnet', 'Dato', 'Målestok'],
  },
  de: {
    cut: 'KONTUR', bend: 'BIEGELINIE', dim: 'BEMASSUNG', text: 'TEXT', title: 'SCHRIFTFELD',
    bendNote: '90° NACH OBEN BIEGEN R2', note: 'Alle Kanten entgraten', material: 'Werkstoff: Edelstahl 1.4301 t=2', name: 'Halter', drawing: 'Zeichnungsnr.', labels: ['Gezeichnet', 'Datum', 'Maßstab'],
  },
  es: {
    cut: 'CONTORNO', bend: 'PLEGADO', dim: 'COTAS', text: 'TEXTO', title: 'CAJETIN',
    bendNote: 'DOBLAR 90° HACIA ARRIBA R2', note: 'Desbarbar todos los bordes', material: 'Material: acero inoxidable t=2', name: 'Soporte', drawing: 'Plano n.º', labels: ['Dibujado', 'Fecha', 'Escala'],
  },
};

/** The hole on a layer whose name says nothing about cutting (it must be shown, never silently guessed). */
export const UNKNOWN_LAYER = 'LAG_X17';

/**
 * One drawing. `i` varies the language, units, title block, gap and part size.
 * @returns {{ name: string, text: string, encoding: 'latin1'|'utf8', units: 'mm'|'in', lang: 'da'|'de'|'es', expect: object }}
 */
export function makeWorkshopDrawing(i) {
  const lang = ['da', 'de', 'es'][i % 3];
  const w = WORDS[lang];
  const inch = i % 2 === 1;
  // Part size in file units.
  const W = inch ? 8 + (i % 3) : 200 + (i % 7) * 10;
  const H = inch ? 5 : 120 + (i % 4) * 5;
  const u = inch ? 1 / 25.4 : 1; // 1 mm in file units
  const r = inch ? 0.25 : 6; // hole radius
  // Small gaps in the outline: none, one that the default tolerance closes, or one the user must close.
  const gapKind = ['none', 'tiny', 'small'][i % 3];
  const gap = gapKind === 'none' ? 0 : gapKind === 'tiny' ? 0.0005 * u : 0.05 * u;
  const frame = ['geometry', 'layer', 'block', 'none'][i % 4];
  const unknown = i % 10 === 7;

  const cut = w.cut;
  const entities = [
    // Outline as four loose lines, the last one stopping `gap` short of the start.
    { t: 'LINE', layer: cut, a: [0, 0], b: [W, 0] },
    { t: 'LINE', layer: cut, a: [W, 0], b: [W, H] },
    { t: 'LINE', layer: cut, a: [W, H], b: [0, H] },
    { t: 'LINE', layer: cut, a: [0, H], b: [0, gap] },
    // The top edge drawn twice, and a line on part of the bottom edge.
    { t: 'LINE', layer: cut, a: [W, H], b: [0, H] },
    { t: 'LINE', layer: cut, a: [W * 0.2, 0], b: [W * 0.6, 0] },
    // Holes and a slot.
    { t: 'CIRCLE', layer: cut, c: [W * 0.15, H * 0.75], r },
    { t: 'CIRCLE', layer: cut, c: [W * 0.85, H * 0.75], r },
    { t: 'LWPOLYLINE', layer: cut, closed: true, pts: [[W * 0.4, H * 0.7, 0], [W * 0.6, H * 0.7, 1], [W * 0.6, H * 0.7 + 2 * r, 0], [W * 0.4, H * 0.7 + 2 * r, 1]] },
  ];
  const holes = [r, r];
  if (unknown) {
    entities.push({ t: 'CIRCLE', layer: UNKNOWN_LAYER, c: [W * 0.5, H * 0.45], r: r / 2 });
    holes.push(r / 2);
  }
  // Bend line edge to edge on the bend layer (dashed by layer) with its note next to it.
  const bendY = H * 0.3;
  entities.push({ t: 'LINE', layer: w.bend, a: [0, bendY], b: [W, bendY] });
  entities.push({ t: 'TEXT', layer: w.text, p: [W * 0.05, bendY + 2 * u], h: 3.5 * u, text: w.bendNote });
  // Dimensions and general notes.
  entities.push({ t: 'DIMLINEAR', layer: w.dim, a: [0, 0], b: [W, 0], dimLine: [0, -15 * u], textPos: [W / 2, -15 * u] });
  entities.push({ t: 'DIMLINEAR', layer: w.dim, a: [W, 0], b: [W, H], dimLine: [W + 15 * u, 0], textPos: [W + 15 * u, H / 2], angle: 90 });
  entities.push({ t: 'DIMDIAMETER', layer: w.dim, a: [W * 0.85 - r, H * 0.75], b: [W * 0.85 + r, H * 0.75], textPos: [W * 0.9, H + 10 * u] });
  entities.push({ t: 'MTEXT', layer: w.text, p: [0, H + 25 * u], h: 3.5 * u, w: 120 * u, text: w.note });
  entities.push({ t: 'TEXT', layer: w.text, p: [0, H + 15 * u], h: 3.5 * u, text: w.material });

  // Title block: an A3 frame around the part, 420 × 297 mm (same paper in an inch drawing).
  const ox = -40 * u;
  const oy = -70 * u;
  const FW = 420 * u;
  const FH = 297 * u;
  const frameGeometry = (layer) => [
    { t: 'LWPOLYLINE', layer, closed: true, pts: [[ox, oy], [ox + FW, oy], [ox + FW, oy + FH], [ox, oy + FH]] },
    { t: 'LWPOLYLINE', layer, closed: true, pts: [[ox + 20 * u, oy + 10 * u], [ox + FW - 10 * u, oy + 10 * u], [ox + FW - 10 * u, oy + FH - 10 * u], [ox + 20 * u, oy + FH - 10 * u]] },
    { t: 'LINE', layer, a: [ox + FW - 190 * u, oy + 10 * u], b: [ox + FW - 190 * u, oy + 50 * u] },
    { t: 'LINE', layer, a: [ox + FW - 190 * u, oy + 50 * u], b: [ox + FW - 10 * u, oy + 50 * u] },
    { t: 'LINE', layer, a: [ox + FW - 190 * u, oy + 30 * u], b: [ox + FW - 10 * u, oy + 30 * u] },
    { t: 'LINE', layer, a: [ox + FW - 100 * u, oy + 10 * u], b: [ox + FW - 100 * u, oy + 50 * u] },
  ];
  const titleTexts = (layer) => [
    { t: 'TEXT', layer, p: [ox + FW - 185 * u, oy + 38 * u], h: 5 * u, text: `${w.name} ${String(i + 1).padStart(3, '0')}` },
    { t: 'TEXT', layer, p: [ox + FW - 95 * u, oy + 38 * u], h: 3.5 * u, text: `${w.drawing} ${4000 + i}` },
    { t: 'TEXT', layer, p: [ox + FW - 185 * u, oy + 18 * u], h: 3.5 * u, text: w.material },
    { t: 'TEXT', layer, p: [ox + FW - 95 * u, oy + 18 * u], h: 3.5 * u, text: inch ? 'SCALE 1:1 · in' : 'M 1:1 · mm' },
  ];
  // The printed labels of the title block (part of the block when the title block is one).
  const labels = (layer) => w.labels.map((text, k) => ({ t: 'TEXT', layer, p: [ox + FW - 185 * u + k * 60 * u, oy + 44 * u], h: 2 * u, text }));
  const blocks = [];
  if (frame === 'geometry') entities.push(...frameGeometry('0'), ...titleTexts('0'), ...labels('0'));
  if (frame === 'layer') entities.push(...frameGeometry(w.title), ...titleTexts(w.title), ...labels(w.title));
  if (frame === 'block') {
    blocks.push({
      name: `${w.title}_A3`,
      entities: [...frameGeometry('0'), ...labels('0')].map((e) => shift(e, -ox, -oy)),
      attdefs: [{ tag: 'TITEL', p: [FW - 185 * u, 38 * u], h: 5 * u, def: '' }, { tag: 'NR', p: [FW - 95 * u, 38 * u], h: 3.5 * u, def: '' }],
    });
    entities.push({
      t: 'INSERT', name: `${w.title}_A3`, layer: '0', p: [ox, oy],
      attribs: [{ tag: 'TITEL', value: `${w.name} ${i + 1}`, p: [ox + FW - 185 * u, oy + 38 * u], h: 5 * u }, { tag: 'NR', value: String(4000 + i), p: [ox + FW - 95 * u, oy + 38 * u], h: 3.5 * u }],
    });
  }

  const layers = [
    { name: cut, color: 7 },
    { name: w.bend, color: 1, ltype: 'DASHED' },
    { name: w.dim, color: 3 },
    { name: w.text, color: 2 },
    { name: w.title, color: 7 },
    ...(unknown ? [{ name: UNKNOWN_LAYER, color: 5 }] : []),
  ];
  let text = buildDxf({ units: inch ? 1 : 4, layers, ltypes: [{ name: 'DASHED', pattern: [10 * u, -5 * u] }], blocks, entities });
  // Half the files are written the way older CAD programs do it: Windows-1252 with a code page in the header.
  const latin = i % 4 < 2;
  if (latin) text = text.replace('9\n$ACADVER\n1\nAC1015\n', '9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\nANSI_1252\n');
  const slotLength = 2 * (W * 0.2) + 2 * Math.PI * r;
  const expect = {
    W, H, units: inch ? 'in' : 'mm', gap, gapKind, frame, unknown, lang,
    bendLayer: w.bend, cutLayer: cut, bendY,
    holes,
    // One outline, two holes, a slot, and the hole on the unknown layer.
    closedContours: 2 + holes.length,
    cutLength: 2 * (W + H) + holes.reduce((s, rr) => s + 2 * Math.PI * rr, 0) + slotLength,
    bends: 1,
    texts: [w.bendNote, w.note, w.material],
  };
  const ext = '.dxf';
  const name = `${lang}_${inch ? 'in' : 'mm'}_${String(i + 1).padStart(3, '0')}_${w.name.toLowerCase()}${ext}`;
  return { name, text, encoding: latin ? 'latin1' : 'utf8', units: expect.units, lang, expect };
}

function shift(e, dx, dy) {
  const p = (v) => [v[0] + dx, v[1] + dy, ...(v.length > 2 ? [v[2]] : [])];
  if (e.t === 'LINE') return { ...e, a: p(e.a), b: p(e.b) };
  if (e.t === 'LWPOLYLINE') return { ...e, pts: e.pts.map(p) };
  if (e.t === 'TEXT') return { ...e, p: p(e.p) };
  return e;
}

/** `n` drawings (1, 10 or 100 in the workshop test). */
export function makeWorkshopCorpus(n = 100) {
  return Array.from({ length: n }, (_, i) => makeWorkshopDrawing(i));
}

/** The bytes of a drawing as the customer sent it. */
export function workshopBytes(d) {
  return d.encoding === 'latin1' ? Uint8Array.from(Buffer.from(d.text, 'latin1')) : new TextEncoder().encode(d.text);
}
