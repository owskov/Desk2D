/**
 * Answer list for hatch-to-buer-01: closed polylines of only two vertices (a circle of two half arcs, a half
 * circle of one arc and its chord) must count as closed boundaries wherever a boundary is found: HATCH (selection
 * and click), BOUNDARY, REGION, associative fills, nesting parts and laser. Many DXF files bring circles in as
 * exactly such polylines. Written before the fix. 100 % synthetic, no customer files.
 * License: same as Desk2D (GPL-3.0-or-later). Units: mm.
 *
 * Plate: rectangle 200 × 100 (0,0)–(200,100), area 20 000.
 *
 * | Case | Holes / shape | Net hatch area |
 * |---|---|---|
 * | twoArcHole | Ø60 at (100,50) as 2 half arcs | 20 000 − 900π = 17 172.566 |
 * | arcChordHole | half circle R30 at (100,50) below its chord: 1 arc + 1 chord | 20 000 − 450π = 18 586.283 |
 * | twoArcOuter | the outline itself: Ø100 at (0,0) as 2 half arcs (no plate) | 2 500π = 7 853.982 |
 * | slotHole | slot 80 straight, R15 ends, at (60..140, 35..65), 4 vertices | 20 000 − 2 400 − 225π = 16 893.142 |
 * | twoIslands | Ø30 at (50,50) and at (150,50), each 2 half arcs | 20 000 − 450π = 18 586.283 |
 * | islandInIsland | R40 and R20 at (100,50), both 2 half arcs; pick in the plate | 20 000 − 1 600π + 400π = 16 230.088 |
 *
 * `islandInIsland` picked in the ring between R40 and R20: 1 600π − 400π = 3 769.911. Picked inside R20: 400π.
 * The same plates inside a block (inserted at (500, 0)) and after MIRROR in the line x = 0 (bulges change sign)
 * give the same areas.
 */

const PI = Math.PI;

/** A circle of two half arcs (bulge 1 = 180° counter-clockwise), as DXF LWPOLYLINE circles come in. */
export const twoArcCircle = (cx, cy, r) => [
  { x: cx - r, y: cy, bulge: 1 },
  { x: cx + r, y: cy, bulge: 1 },
];
/** A half circle below its chord: one arc (bulge 1) and the closing chord. */
export const arcChord = (cx, cy, r) => [
  { x: cx - r, y: cy, bulge: 1 },
  { x: cx + r, y: cy },
];
export const PLATE = [
  { x: 0, y: 0 },
  { x: 200, y: 0 },
  { x: 200, y: 100 },
  { x: 0, y: 100 },
];
const SLOT = [
  { x: 60, y: 35 },
  { x: 140, y: 35, bulge: 1 },
  { x: 140, y: 65 },
  { x: 60, y: 65, bulge: 1 },
];

/** Each case: the closed polylines (first = plate or outline), a pick point inside the material, the net area. */
export const HATCH_TWO_ARC_FACIT = {
  twoArcHole: { loops: [PLATE, twoArcCircle(100, 50, 30)], pick: { x: 10, y: 10 }, area: 20000 - 900 * PI },
  arcChordHole: { loops: [PLATE, arcChord(100, 50, 30)], pick: { x: 10, y: 10 }, area: 20000 - 450 * PI },
  twoArcOuter: { loops: [twoArcCircle(0, 0, 50)], pick: { x: 0, y: 10 }, area: 2500 * PI },
  slotHole: { loops: [PLATE, SLOT], pick: { x: 10, y: 10 }, area: 20000 - 2400 - 225 * PI },
  twoIslands: { loops: [PLATE, twoArcCircle(50, 50, 15), twoArcCircle(150, 50, 15)], pick: { x: 100, y: 10 }, area: 20000 - 450 * PI },
  islandInIsland: { loops: [PLATE, twoArcCircle(100, 50, 40), twoArcCircle(100, 50, 20)], pick: { x: 10, y: 10 }, area: 20000 - 1200 * PI },
};

/** islandInIsland picked elsewhere. */
export const ISLAND_PICKS = {
  ring: { pick: { x: 100, y: 15 }, area: 1200 * PI },
  core: { pick: { x: 100, y: 50 }, area: 400 * PI },
};

/** Where the block cases are inserted. */
export const BLOCK_AT = { x: 500, y: 0 };
