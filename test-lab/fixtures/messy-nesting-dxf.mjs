/**
 * Synthetic "messy workshop" DXF drawings for 2D Nesting (Vitest + Suite 08). 100 % generated here, no customer
 * files. License: same as Desk2D (GPL-3.0-or-later). Units: mm (INSUNITS 4).
 *
 * Expected results (written before the fix):
 *
 * 1. messyBracketDrawing()
 *    Plate 200 × 120 of loose lines: bottom edge drawn as 0→120 and 80→200 (40 mm overlap), top edge drawn twice.
 *    Holes 4 × Ø10 and Ø30, the Ø10 at (185,105) drawn twice. Slot 80 × 30 (R15) of 2 lines and 2 arcs, its right arc
 *    drawn twice. Title block 200 × 60 of lines with a divider and 3 texts on layer CARTOUCHE.
 *    Duplicates: 2 lines (1 identical, 1 overlapping 40 mm), 1 arc, 1 circle. One open outline (6 lines,
 *    200 × 120, overlap 40 mm) with 6 loose discs inside it. After removing the duplicates: plate 200 × 120 with
 *    5 holes and slot 80 × 30; the title block is left out. Cut length per set 640 + 219.91 + 194.25 = 1054.16 mm.
 *
 * 2. platesInFrameDrawing()
 *    Block A3-RAMME (420 × 297 frame, inner border, title box with text) around three plates:
 *    A 150 × 100 with a 0.05 mm gap (closes as before) and Ø20; B 150 × 100 with a 0.30 mm gap and 2 × Ø12;
 *    C 120 × 80 R10 of lines and arcs with one arc 2° short (gap 0.35 mm) and 2 × Ø16.
 *    The frame is left out. Two open outlines (B: 0.30 mm, C: 0.35 mm) with 4 loose discs inside them.
 *    After closing gaps up to 0.40 mm: A (1 hole), B (2 holes), C (2 holes).
 *
 * 3. joinOverlapLines()
 *    The plate outline of 1. without its holes: 5 lines, bottom edge overlapping 40 mm. JOIN gives one closed
 *    polyline of 640 mm (before the fix: open, 6 vertices, 680 mm).
 */

import { buildDxf } from './synthetic-laser-dxf.mjs';

const ln = (layer, a, b) => ({ t: 'LINE', layer, a, b });
const circle = (layer, c, r) => ({ t: 'CIRCLE', layer, c, r });
const arc = (layer, c, r, s, e) => ({ t: 'ARC', layer, c, r, s, e });
const text = (layer, p, value, h = 3.5) => ({ t: 'TEXT', layer, p, h, text: value });

/** The plate outline with a 40 mm overlap on the bottom edge (optionally with the top edge drawn twice). */
export function overlapPlateLines({ doubleTop = true, layer = 'KONTUR' } = {}) {
  const lines = [
    ln(layer, [0, 0], [120, 0]),
    ln(layer, [80, 0], [200, 0]),
    ln(layer, [200, 0], [200, 120]),
    ln(layer, [200, 120], [0, 120]),
    ln(layer, [0, 120], [0, 0]),
  ];
  if (doubleTop) lines.splice(4, 0, ln(layer, [0, 120], [200, 120]));
  return lines;
}

export const MESSY_BRACKET_EXPECT = {
  duplicates: { lines: 2, arcs: 1, circles: 1 },
  openOutline: { objects: 6, w: 200, h: 120, overlapMm: 40, discsInside: 6 },
  titleBlock: { w: 200, h: 60, layer: 'CARTOUCHE' },
  afterRemove: {
    parts: [
      { w: 200, h: 120, holes: 5 },
      { w: 80, h: 30, holes: 0 },
    ],
    removedObjects: 4,
    cutLengthPerSetMm: 1054.16,
  },
};

export function messyBracketDrawing() {
  const entities = [
    ...overlapPlateLines(),
    circle('HULLER', [15, 15], 5),
    circle('HULLER', [185, 15], 5),
    circle('HULLER', [15, 105], 5),
    circle('HULLER', [185, 105], 5),
    circle('HULLER', [185, 105], 5),
    circle('HULLER', [100, 60], 15),
    // Slot 80 × 30 (R15), right arc drawn twice
    ln('KONTUR', [15, 160], [65, 160]),
    arc('KONTUR', [65, 175], 15, 270, 90),
    ln('KONTUR', [65, 190], [15, 190]),
    arc('KONTUR', [15, 175], 15, 90, 270),
    arc('KONTUR', [65, 175], 15, 270, 90),
    // Title block of lines with a divider and texts
    ln('CARTOUCHE', [250, 0], [450, 0]),
    ln('CARTOUCHE', [450, 0], [450, 60]),
    ln('CARTOUCHE', [450, 60], [250, 60]),
    ln('CARTOUCHE', [250, 60], [250, 0]),
    ln('CARTOUCHE', [250, 30], [450, 30]),
    text('CARTOUCHE', [255, 45], 'BESLAG 200 X 120', 5),
    text('CARTOUCHE', [255, 35], 'S235 t=3'),
    text('CARTOUCHE', [255, 15], 'ANTAL 12'),
  ];
  return {
    dxf: buildDxf({ layers: [{ name: 'KONTUR' }, { name: 'HULLER', color: 1 }, { name: 'CARTOUCHE', color: 5 }], entities }),
    expect: MESSY_BRACKET_EXPECT,
  };
}

export const PLATES_IN_FRAME_EXPECT = {
  frame: { block: 'A3-RAMME', w: 420, h: 297 },
  closedParts: [{ w: 150, h: 100, holes: 1 }],
  open: [
    { objects: 4, w: 150, h: 100, gapMm: 0.3 },
    { objects: 8, w: 120, h: 80, gapMm: 0.35 },
  ],
  discsInside: 4,
  bridgeMm: 0.4,
  afterBridge: [
    { w: 150, h: 100, holes: 1 },
    { w: 150, h: 100, holes: 2 },
    { w: 120, h: 80, holes: 2 },
  ],
};

function looseRect(x, y, w, h, gap) {
  return [
    ln('KONTUR', [x, y], [x + w, y]),
    ln('KONTUR', [x + w, y], [x + w, y + h]),
    ln('KONTUR', [x + w, y + h], [x + gap, y + h]),
    ln('KONTUR', [x, y + h], [x, y]),
  ];
}

export function platesInFrameDrawing({ gapB = 0.3 } = {}) {
  const frame = {
    name: 'A3-RAMME',
    entities: [
      { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[0, 0], [420, 0], [420, 297], [0, 297]] },
      { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[20, 10], [410, 10], [410, 287], [20, 287]] },
      { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[230, 10], [410, 10], [410, 50], [230, 50]] },
      ln('0', [230, 30], [410, 30]),
      text('0', [235, 38], 'PLADER', 5),
      text('0', [235, 18], 'S235 t=2'),
    ],
  };
  const entities = [
    { t: 'INSERT', layer: '0', name: 'A3-RAMME', p: [0, 0] },
    ...looseRect(40, 160, 150, 100, 0.05),
    circle('KONTUR', [115, 210], 10),
    ...looseRect(220, 160, 150, 100, gapB),
    circle('KONTUR', [260, 210], 6),
    circle('KONTUR', [330, 210], 6),
    // Plate C 120 × 80 R10 at (40,60); the top-right arc stops 2° short of the top edge
    ln('KONTUR', [50, 60], [150, 60]),
    arc('KONTUR', [150, 70], 10, 270, 360),
    ln('KONTUR', [160, 70], [160, 130]),
    arc('KONTUR', [150, 130], 10, 0, 88),
    ln('KONTUR', [150, 140], [50, 140]),
    arc('KONTUR', [50, 130], 10, 90, 180),
    ln('KONTUR', [40, 130], [40, 70]),
    arc('KONTUR', [50, 70], 10, 180, 270),
    circle('KONTUR', [70, 100], 8),
    circle('KONTUR', [130, 100], 8),
  ];
  return {
    dxf: buildDxf({ layers: [{ name: 'KONTUR' }], blocks: [frame], entities }),
    expect: PLATES_IN_FRAME_EXPECT,
  };
}

export function joinOverlapLines({ doubleTop = false } = {}) {
  return { dxf: buildDxf({ layers: [{ name: 'KONTUR' }], entities: overlapPlateLines({ doubleTop }) }), perimeterMm: 640 };
}
