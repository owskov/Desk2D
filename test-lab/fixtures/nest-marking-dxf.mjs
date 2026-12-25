/**
 * Synthetic 2D Nesting drawing with engraving, bend lines, notes, centre lines, dimensions and several cutting
 * layers (Vitest + Suite 08). 100 % generated here, no customer files. License: same as Desk2D (GPL-3.0-or-later).
 * Units: mm (INSUNITS 4). Every part lies on its own spot; nothing touches another part.
 *
 * Expected results (written before the fix). "Cut" goes on NESTED (the dedicated cutting layer, default) or keeps
 * its own layer when that box is off. "Marking" travels with its part (same move and turn), keeps its own layer,
 * colour and linetype, and is never cut. "Left out" is named with count and layer in Nesting Studio before export.
 *
 * A  Sign 120 × 60 (layer 0) with Ø6 holes at (10,30) and (110,30). A closed frame 90 × 40 and the texts DESK2D and
 *    SK-450 on layer GRAVYR (the name does not say cut or engrave). Nesting Studio asks about layer GRAVYR and does
 *    not cut it before the user has chosen.
 *    - "Engrave, do not cut": cut = outline + 2 holes (2H, net 7200 − 18π = 7143.45 mm²); marking = frame + 2 texts
 *      on GRAVYR.
 *    - "Cut": the frame is a 3rd hole (3H); the 2 texts are left out ("2 texts on layer GRAVYR"), never on a
 *      cutting layer.
 * A2 The same sign at x = 150 with the frame and texts on layer ENGRAVE: marking without a question (2H, 7143.45).
 * B  Bend part 200 × 100 (layer 0) with a Ø10 hole; bend lines x = 360 and x = 440 edge to edge and the note
 *    "BUK OP 90" on layer BEND; the note "RAA KANT" on layer NOTES. Cut = outline + hole (1H, 20000 − 25π =
 *    19921.46); marking = 2 bend lines + 1 text on BEND; left out = 1 text on NOTES.
 * C  Part 150 × 80 (layer 0) with 2 × Ø20; 2 centre lines on layer CENTER and a linear dimension between the hole
 *    centres on layer DIM. Cut = outline + 2 holes (2H, 12000 − 200π = 11371.68); left out = 2 lines on CENTER and
 *    1 dimension on DIM.
 * D  Everything on layer 0: 100 × 100 with Ø30, a scribe line and the text P4. Cut = outline + hole (1H, 10000 −
 *    225π = 9293.14); left out = 1 line and 1 text on layer 0 (a cutting layer: never marked there).
 * E  Several cutting layers: outline 120 × 80 on CUT_OUTER, 2 × Ø16 on CUT_INNER. Cut = all (2H, 9600 − 128π =
 *    9197.88), no question; with the NESTED box off they keep CUT_OUTER and CUT_INNER.
 *
 * Every export path follows the same list: the preview on screen (marking dashed), the sheet DXF, SVG and DXF of
 * "Sheets only", G-code from CNC / CAM Studio (no toolpath of a marking) and Apply to Drawing (marking copies on their
 * own layer). Area, hole count and packing come from the cut lines only.
 */

import { buildDxf } from './synthetic-laser-dxf.mjs';

const rect = (layer, x, y, w, h) => ({ t: 'LWPOLYLINE', layer, closed: true, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const circle = (layer, c, r) => ({ t: 'CIRCLE', layer, c, r });
const line = (layer, a, b, ltype) => ({ t: 'LINE', layer, a, b, ...(ltype ? { ltype } : {}) });
const text = (layer, p, h, value) => ({ t: 'TEXT', layer, p, h, text: value });

function sign(x, layer) {
  return [
    rect('0', x, 0, 120, 60),
    circle('0', [x + 10, 30], 3),
    circle('0', [x + 110, 30], 3),
    rect(layer, x + 15, 10, 90, 40),
    text(layer, [x + 30, 33], 6, 'DESK2D'),
    text(layer, [x + 30, 18], 5, 'SK-450'),
  ];
}

export const NEST_MARKING_EXPECT = {
  parts: [
    { key: 'A', w: 120, h: 60, holes: 2, holesIfCut: 3, net: 7143.45, mark: { layer: 'GRAVYR', closed: 1, texts: 2 }, ask: 'GRAVYR' },
    { key: 'A2', w: 120, h: 60, holes: 2, net: 7143.45, mark: { layer: 'ENGRAVE', closed: 1, texts: 2 } },
    { key: 'B', w: 200, h: 100, holes: 1, net: 19921.46, mark: { layer: 'BEND', lines: 2, texts: 1 }, left: [{ layer: 'NOTES', texts: 1 }] },
    { key: 'C', w: 150, h: 80, holes: 2, net: 11371.68, left: [{ layer: 'CENTER', lines: 2 }, { layer: 'DIM', other: 1 }] },
    { key: 'D', w: 100, h: 100, holes: 1, net: 9293.14, left: [{ layer: '0', lines: 1, texts: 1 }] },
    { key: 'E', w: 120, h: 80, holes: 2, net: 9197.88, cutLayers: ['CUT_OUTER', 'CUT_INNER'] },
  ],
  /** Layers Nesting Studio asks about (closed shapes inside a part, on a layer whose name says neither cut nor mark). */
  ask: ['GRAVYR'],
  /** Marking objects per placed set when GRAVYR is engraved: A 1+2, A2 1+2, B 2+1. */
  marks: { closed: 2, lines: 2, texts: 5 },
  /** Left out per set: B 1 text (NOTES), C 2 lines (CENTER) + 1 dimension (DIM), D 1 line + 1 text (0). */
  leftOut: { texts: 2, lines: 3, other: 1 },
};

export function nestMarkingDrawing() {
  const entities = [
    ...sign(0, 'GRAVYR'),
    ...sign(150, 'ENGRAVE'),
    // B · bend part
    rect('0', 300, 0, 200, 100),
    circle('0', [330, 50], 5),
    line('BEND', [360, 0], [360, 100], 'DASHED'),
    line('BEND', [440, 0], [440, 100], 'DASHED'),
    text('BEND', [365, 80], 4, 'BUK OP 90'),
    text('NOTES', [450, 10], 3, 'RAA KANT'),
    // C · centre lines and a dimension
    rect('0', 550, 0, 150, 80),
    circle('0', [590, 40], 10),
    circle('0', [660, 40], 10),
    line('CENTER', [575, 40], [675, 40], 'CENTER'),
    line('CENTER', [590, 25], [590, 55], 'CENTER'),
    { t: 'DIMLINEAR', layer: 'DIM', a: [590, 40], b: [660, 40], dimLine: [590, 62], textPos: [625, 62] },
    // D · everything on layer 0
    rect('0', 750, 0, 100, 100),
    circle('0', [800, 50], 15),
    line('0', [760, 90], [790, 90]),
    text('0', [760, 10], 5, 'P4'),
    // E · several cutting layers
    rect('CUT_OUTER', 900, 0, 120, 80),
    circle('CUT_INNER', [930, 40], 8),
    circle('CUT_INNER', [990, 40], 8),
  ];
  const layers = [
    { name: 'GRAVYR', color: 3 },
    { name: 'ENGRAVE', color: 5 },
    { name: 'BEND', color: 1, ltype: 'DASHED' },
    { name: 'NOTES', color: 2 },
    { name: 'CENTER', color: 4, ltype: 'CENTER' },
    { name: 'DIM', color: 8 },
    { name: 'CUT_OUTER', color: 7 },
    { name: 'CUT_INNER', color: 6 },
  ];
  return { dxf: buildDxf({ units: 4, layers, ltypes: ['DASHED', 'CENTER'], entities }), expect: NEST_MARKING_EXPECT };
}
