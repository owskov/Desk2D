/**
 * Synthetic DXF drawings for 2D Nesting "Check before cutting" (nesting-titelblok-linjer-01). 100 % generated here,
 * no customer files. License: same as Desk2D (GPL-3.0-or-later). Units: mm (INSUNITS 4).
 *
 * Expected results (written before the fix):
 *  - Title blocks and frames drawn as LINEs inside a block are left out by the block name (TITLEBLOCK, TITELBLOK,
 *    FRAME, BORDER …), also nested in a block with an ordinary name and with attributes. Real parts in blocks with
 *    ordinary names stay parts, and a plate lying inside a frame is a part once the frame is left out.
 *  - A LINE, ARC or polyline lying on top of a polyline edge (whole, partly, the other way round, arc on arc) is
 *    counted as drawn twice and Remove duplicates removes or trims it without opening an outline. A shared edge
 *    between two neighbouring parts is not a duplicate.
 *  - A loop on a bend or marking layer outside every part is not a part (it was cut as a disc).
 */

import { buildDxf } from './synthetic-laser-dxf.mjs';

const ln = (layer, a, b) => ({ t: 'LINE', layer, a, b });
const text = (layer, p, value, h = 3.5) => ({ t: 'TEXT', layer, p, h, text: value });
const rectLines = (layer, x, y, w, h) => [
  ln(layer, [x, y], [x + w, y]),
  ln(layer, [x + w, y], [x + w, y + h]),
  ln(layer, [x + w, y + h], [x, y + h]),
  ln(layer, [x, y + h], [x, y]),
];
const rectPoly = (layer, x, y, w, h) => ({ t: 'LWPOLYLINE', layer, closed: true, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

const PLATE = rectPoly('KONTUR', 0, 0, 100, 60);
const LAYERS = [{ name: 'KONTUR' }, { name: 'BEND', color: 3 }, { name: 'FOLD', color: 4 }, { name: 'MAAL', color: 2 }];

/** A: block TITLEBLOCK of 4 lines with a text, next to a 100 × 60 plate. B: block TITELBLOK with attributes. */
export function titleBlockOfLines({ name = 'TITLEBLOCK', attributes = false } = {}) {
  const block = {
    name,
    entities: [...rectLines('0', 0, 0, 180, 40), ...(attributes ? [] : [text('0', [5, 25], 'TITLE', 5)])],
    attdefs: attributes ? [{ tag: 'TITLE', p: [5, 25], def: '' }, { tag: 'DWGNO', p: [5, 8], def: '' }] : undefined,
  };
  const insert = {
    t: 'INSERT', layer: '0', name, p: [300, 0],
    attribs: attributes ? [{ tag: 'TITLE', value: 'BRACKET A', p: [305, 25] }, { tag: 'DWGNO', value: 'D-101', p: [305, 8] }] : undefined,
  };
  return buildDxf({ layers: LAYERS, blocks: [block], entities: [PLATE, insert] });
}

/** C: a sheet block with a nested FRAME (two rectangles of lines) and a nested TITLEBLOCK, around two loose plates. */
export function nestedFrameAndTitleBlock() {
  const frame = { name: 'FRAME', entities: [...rectLines('0', 0, 0, 420, 297), ...rectLines('0', 10, 10, 400, 277)] };
  const title = { name: 'TITLEBLOCK', entities: [...rectLines('0', 0, 0, 180, 40), text('0', [5, 25], 'PLATES', 5), text('0', [5, 8], 'S235 t=2')] };
  const sheet = {
    name: 'SHEET',
    entities: [{ t: 'INSERT', layer: '0', name: 'FRAME', p: [0, 0] }, { t: 'INSERT', layer: '0', name: 'TITLEBLOCK', p: [230, 10] }],
  };
  return buildDxf({
    layers: LAYERS,
    blocks: [frame, title, sheet],
    entities: [{ t: 'INSERT', layer: '0', name: 'SHEET', p: [0, 0] }, rectPoly('KONTUR', 40, 100, 150, 100), ...rectLines('KONTUR', 230, 100, 120, 80)],
  });
}

/** D: a frame of one rectangle of lines with a text, and a plate inside it. */
export function plateInsideFrame() {
  const frame = { name: 'FRAME', entities: [...rectLines('0', 0, 0, 300, 200), text('0', [200, 10], 'DRAWING 12')] };
  return buildDxf({ layers: LAYERS, blocks: [frame], entities: [{ t: 'INSERT', layer: '0', name: 'FRAME', p: [0, 0] }, rectPoly('KONTUR', 50, 50, 100, 60)] });
}

/** E: real parts drawn as lines in blocks with ordinary names, one nested. */
export function partsInOrdinaryBlocks() {
  const bracket = { name: 'BRACKET', entities: [...rectLines('0', 0, 0, 120, 80), { t: 'CIRCLE', layer: '0', c: [60, 40], r: 10 }] };
  const plate = { name: 'PLATE_A', entities: rectLines('0', 0, 0, 90, 50) };
  const assy = { name: 'ASSY', entities: [{ t: 'INSERT', layer: '0', name: 'BRACKET', p: [0, 0] }] };
  return buildDxf({
    layers: LAYERS,
    blocks: [bracket, plate, assy],
    entities: [
      { t: 'INSERT', layer: '0', name: 'BRACKET', p: [0, 0] },
      { t: 'INSERT', layer: '0', name: 'PLATE_A', p: [200, 0] },
      { t: 'INSERT', layer: '0', name: 'ASSY', p: [400, 0] },
    ],
  });
}

/** F: one block with both a nested title block and a real part. */
export function titleBlockAndPartInOneBlock() {
  const title = { name: 'TITLEBLOCK', entities: [...rectLines('0', 0, 0, 180, 40), text('0', [5, 25], 'PART 7', 5), text('0', [5, 8], 'S235')] };
  const sheet = { name: 'SHEET1', entities: [{ t: 'INSERT', layer: '0', name: 'TITLEBLOCK', p: [200, 0] }, ...rectLines('0', 0, 0, 100, 60)] };
  return buildDxf({ layers: LAYERS, blocks: [title, sheet], entities: [{ t: 'INSERT', layer: '0', name: 'SHEET1', p: [0, 0] }] });
}

/** N2: the 100 × 60 plate polyline with extra objects (in DXF entity form). */
export function plateWith(extra = []) {
  return buildDxf({ layers: LAYERS, entities: [PLATE, ...extra] });
}

/** Slot 80 × 30 R15 as one closed polyline with two arc segments, at (0,100). */
export const SLOT_POLY = { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[15, 100, 0], [65, 100, 1], [65, 130, 0], [15, 130, 1]] };
/** The same slot as 2 lines and 2 arcs. */
export const SLOT_LINES = [
  ln('KONTUR', [15, 100], [65, 100]),
  { t: 'ARC', layer: 'KONTUR', c: [65, 115], r: 15, s: 270, e: 90 },
  ln('KONTUR', [65, 130], [15, 130]),
  { t: 'ARC', layer: 'KONTUR', c: [15, 115], r: 15, s: 90, e: 270 },
];

export function slotWith(slot, extra = []) {
  return buildDxf({ layers: LAYERS, entities: [...(Array.isArray(slot) ? slot : [slot]), ...extra] });
}

/** Bend layer: a plate with a marking circle inside and loose loops on bend layers outside it. */
export function bendLayerLoops() {
  return buildDxf({
    layers: LAYERS,
    entities: [
      rectPoly('KONTUR', 0, 0, 200, 100),
      { t: 'CIRCLE', layer: 'BEND', c: [50, 50], r: 5 },
      { t: 'CIRCLE', layer: 'BEND', c: [300, 50], r: 10 },
      rectPoly('FOLD', 400, 0, 50, 20),
    ],
  });
}

/** Speed: many plates (polylines and lines, each with 2 holes) and title blocks of lines in blocks. */
export function manyPartsDrawing({ plates = 2000, titleBlocks = 20 } = {}) {
  const entities = [];
  const cols = Math.ceil(Math.sqrt(plates));
  for (let i = 0; i < plates; i++) {
    const x = (i % cols) * 130, y = Math.floor(i / cols) * 90;
    if (i % 2) entities.push(rectPoly('KONTUR', x, y, 100, 60));
    else entities.push(...rectLines('KONTUR', x, y, 100, 60));
    entities.push({ t: 'CIRCLE', layer: 'KONTUR', c: [x + 20, y + 30], r: 5 }, { t: 'CIRCLE', layer: 'KONTUR', c: [x + 80, y + 30], r: 5 });
  }
  const block = { name: 'TITLEBLOCK', entities: [...rectLines('0', 0, 0, 180, 40), text('0', [5, 25], 'TITLE', 5)] };
  for (let i = 0; i < titleBlocks; i++) entities.push({ t: 'INSERT', layer: '0', name: 'TITLEBLOCK', p: [-400, i * 60] });
  return buildDxf({ layers: LAYERS, blocks: [block], entities });
}
