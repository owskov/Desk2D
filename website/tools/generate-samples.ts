/**
 * Generates the three self-made, fully synthetic sample drawings used for the website
 * screenshots and demo videos. Nothing here is derived from any real customer/user file.
 *
 *   1. arch-residence  — architectural ground-floor plan (walls, openings, doors, windows,
 *                        furniture blocks, floor hatches, structural grid, dimension chains)
 *   2. mech-housing    — mechanical bearing housing (front view + section A-A, centerlines,
 *                        hidden lines, ANSI31 hatching, dimensions, GD&T frames, title block)
 *   3. stress-campus   — synthetic 150,000+ leaf-entity logistics campus built from nested
 *                        blocks, used to show pan/zoom performance on very heavy drawings
 *   4. elec-starter    — IEC-style motor starter schematic (main + 24 V control circuit)
 *   5. sheet-nest      — 32-part laser-cutting nest with cut / bend / etch layers
 *   6. civil-site      — site & landscape plan with contours, levels, drainage and planting
 *
 * Run from the repository root:  npx.cmd vite-node website/tools/generate-samples.ts
 * Output (git-ignored):           website/_capture/samples/*.dxf + *.f2d
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEG2RAD, Point2D, polarPoint } from '@geom/index';
import type {
  BlockDefinition,
  CadDocument,
  CadEntity,
  HatchEntity,
  Layer,
  LinetypeName,
} from '@core/types';
import { createBlankDocument } from '@core/types';
import { createId } from '@core/entityOps';
import { writeDxf } from '@dxf/index';
import { serializeProject } from '@export/projectIO';

const OUT_DIR = path.resolve(process.cwd(), 'website/_capture/samples');

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
type Base = Pick<CadEntity, 'id' | 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'>;
const base = (layer: string, color = 'BYLAYER', linetype: LinetypeName = 'BYLAYER'): Base => ({
  id: createId(),
  layer,
  color,
  linetype,
  lineweight: -1,
  ltscale: 1,
});

const layer = (name: string, color: string, lineweight: number, description: string, linetype: LinetypeName = 'CONTINUOUS'): Layer => ({
  name,
  color,
  linetype,
  lineweight,
  visible: true,
  frozen: false,
  locked: false,
  printable: true,
  description,
});

const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];

const line = (l: string, x1: number, y1: number, x2: number, y2: number, color = 'BYLAYER', lt: LinetypeName = 'BYLAYER'): CadEntity => ({
  ...base(l, color, lt),
  type: 'line',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

const pline = (l: string, vertices: Point2D[], closed = true, color = 'BYLAYER'): CadEntity => ({
  ...base(l, color),
  type: 'polyline',
  vertices,
  closed,
});

const circle = (l: string, x: number, y: number, r: number, color = 'BYLAYER', lt: LinetypeName = 'BYLAYER'): CadEntity => ({
  ...base(l, color, lt),
  type: 'circle',
  center: { x, y },
  radius: r,
});

const arc = (l: string, x: number, y: number, r: number, a0deg: number, a1deg: number, color = 'BYLAYER', lt: LinetypeName = 'BYLAYER'): CadEntity => ({
  ...base(l, color, lt),
  type: 'arc',
  center: { x, y },
  radius: r,
  startAngle: a0deg * DEG2RAD,
  endAngle: a1deg * DEG2RAD,
});

const text = (l: string, x: number, y: number, s: string, h: number, align: 'left' | 'center' | 'right' = 'center', rotDeg = 0, bold = false): CadEntity => ({
  ...base(l),
  type: 'text',
  position: { x, y },
  text: s,
  height: h,
  rotation: rotDeg * DEG2RAD,
  align,
  ...(bold ? { bold: true } : {}),
});

const hatch = (l: string, loops: Point2D[][], pattern: HatchEntity['pattern'], scale: number, angle = 0, color = 'BYLAYER'): CadEntity => ({
  ...base(l, color),
  type: 'hatch',
  loops,
  pattern,
  scale,
  angle,
});

const insert = (l: string, blockName: string, x: number, y: number, rotDeg = 0, sx = 1, sy = 1): CadEntity => ({
  ...base(l),
  type: 'insert',
  blockName,
  position: { x, y },
  scaleX: sx,
  scaleY: sy,
  rotation: rotDeg * DEG2RAD,
});

const dimLinear = (l: string, x1: number, y1: number, x2: number, y2: number, tx: number, ty: number, dir: 'horizontal' | 'vertical', override?: string): CadEntity => ({
  ...base(l),
  type: 'dimension',
  dimType: 'linear',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
  textPos: { x: tx, y: ty },
  linearDir: dir,
  ...(override ? { textOverride: override } : {}),
});

/** Split a span [a,b] by openings [[o0,o1], ...] and return the solid sub-spans. */
function solidSpans(a: number, b: number, openings: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...openings].sort((p, q) => p[0] - q[0]);
  const out: Array<[number, number]> = [];
  let cur = a;
  for (const [o0, o1] of sorted) {
    if (o0 > cur) out.push([cur, o0]);
    cur = Math.max(cur, o1);
  }
  if (cur < b) out.push([cur, b]);
  return out;
}

function writeSample(doc: CadDocument, slug: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dxf = writeDxf(doc);
  // Prefix a UTF-8 BOM so readers decode non-ASCII annotation text (em dash, ², Ø, ·) as UTF-8
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  fs.writeFileSync(path.join(OUT_DIR, `${slug}.dxf`), Buffer.concat([bom, Buffer.from(dxf, 'utf8')]));
  fs.writeFileSync(path.join(OUT_DIR, `${slug}.f2d`), serializeProject(doc, true), 'utf8');
  const kb = (Buffer.byteLength(dxf) / 1024).toFixed(0);
  console.log(`${slug}: ${doc.entities.length} top-level entities, ${Object.keys(doc.blocks).length} blocks, DXF ${kb} kB`);
}

// ---------------------------------------------------------------------------
// 1) Architectural residence ground-floor plan (mm)
// ---------------------------------------------------------------------------
function createResidencePlan(): CadDocument {
  const doc = createBlankDocument('Residence_TypeB_GroundFloor', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 600;
  doc.settings.snapSpacing = 50;
  doc.settings.textHeight = 200;
  doc.settings.ltscale = 60;
  doc.dimStyle = {
    ...doc.dimStyle,
    tickStyle: 'archtick',
    textHeight: 170,
    arrowSize: 110,
    extOffset: 120,
    extExtend: 140,
    precision: 0,
  };
  doc.layers = [
    ...doc.layers,
    layer('A-WALL', '#f1f5f9', 0.5, 'Walls (cut)'),
    layer('A-WALL-PATT', '#64748b', 0.09, 'Wall poché hatch'),
    layer('A-DOOR', '#fbbf24', 0.25, 'Doors & swings'),
    layer('A-GLAZ', '#38bdf8', 0.25, 'Windows & glazing'),
    layer('A-FURN', '#a78bfa', 0.18, 'Furniture & equipment'),
    layer('A-FLOR-PATT', '#334155', 0.09, 'Floor finish hatches'),
    layer('A-SITE', '#4ade80', 0.18, 'Terrace & site'),
    layer('S-GRID', '#f87171', 0.13, 'Structural grid', 'CENTER'),
    layer('A-ANNO-DIMS', '#22d3ee', 0.18, 'Dimensions'),
    layer('A-ANNO-TEXT', '#e2e8f0', 0.25, 'Room names & notes'),
  ];
  doc.currentLayer = 'A-WALL';

  // ---- Blocks -------------------------------------------------------------
  const blocks: Record<string, BlockDefinition> = {};
  const def = (name: string, description: string, entities: CadEntity[]) => {
    blocks[name] = { name, basePoint: { x: 0, y: 0 }, description, entities };
  };
  // Door: hinge at origin, leaf along +Y, swing arc into +X/+Y quadrant (900 mm)
  def('DOOR-900', 'Single swing door 900', [
    pline('A-DOOR', rect(0, 0, 40, 900)),
    arc('A-DOOR', 0, 0, 900, 0, 90),
  ]);
  def('SOFA-3', '3-seat sofa 2200x900', [
    pline('A-FURN', rect(0, 0, 2200, 900)),
    pline('A-FURN', rect(0, 0, 200, 750)),
    pline('A-FURN', rect(2000, 0, 2200, 750)),
    pline('A-FURN', rect(200, 650, 2000, 900)),
    line('A-FURN', 800, 0, 800, 650),
    line('A-FURN', 1400, 0, 1400, 650),
  ]);
  def('ARMCHAIR', 'Armchair 850', [
    pline('A-FURN', rect(0, 0, 850, 850)),
    pline('A-FURN', rect(0, 650, 850, 850)),
    pline('A-FURN', rect(0, 0, 150, 650)),
    pline('A-FURN', rect(700, 0, 850, 650)),
  ]);
  const chair = (cx: number, cy: number, rot: number): CadEntity[] => {
    const c = Math.cos(rot * DEG2RAD);
    const s = Math.sin(rot * DEG2RAD);
    const tp = (x: number, y: number) => ({ x: cx + x * c - y * s, y: cy + x * s + y * c });
    return [
      pline('A-FURN', [tp(-220, -220), tp(220, -220), tp(220, 200), tp(-220, 200)]),
      pline('A-FURN', [tp(-220, 200), tp(220, 200), tp(220, 260), tp(-220, 260)]),
    ];
  };
  def('DINING-6', 'Dining table 1800x900 + 6 chairs', [
    pline('A-FURN', rect(-900, -450, 900, 450)),
    ...chair(-500, -700, 180), ...chair(0, -700, 180), ...chair(500, -700, 180),
    ...chair(-500, 700, 0), ...chair(0, 700, 0), ...chair(500, 700, 0),
  ]);
  def('BED-1600', 'Double bed 1600x2000', [
    pline('A-FURN', rect(0, 0, 1600, 2000)),
    pline('A-FURN', rect(0, 1900, 1600, 2050)),
    pline('A-FURN', rect(120, 1500, 740, 1850)),
    pline('A-FURN', rect(860, 1500, 1480, 1850)),
    line('A-FURN', 0, 1300, 1600, 1300),
    line('A-FURN', 0, 1300, 300, 1450),
    pline('A-FURN', rect(-520, 1550, -40, 2050)),
    pline('A-FURN', rect(1640, 1550, 2120, 2050)),
    circle('A-FURN', -280, 1800, 120),
    circle('A-FURN', 1880, 1800, 120),
  ]);
  def('BED-900', 'Single bed 900x2000', [
    pline('A-FURN', rect(0, 0, 900, 2000)),
    pline('A-FURN', rect(0, 1900, 900, 2050)),
    pline('A-FURN', rect(130, 1500, 770, 1850)),
    line('A-FURN', 0, 1300, 900, 1300),
    line('A-FURN', 0, 1300, 260, 1450),
  ]);
  def('WARDROBE-1800', 'Wardrobe 1800x600', [
    pline('A-FURN', rect(0, 0, 1800, 600)),
    line('A-FURN', 900, 0, 900, 600),
    line('A-FURN', 60, 300, 1740, 300, 'BYLAYER', 'DASHED'),
  ]);
  def('DESK-1400', 'Desk 1400x700 + chair', [
    pline('A-FURN', rect(0, 0, 1400, 700)),
    pline('A-FURN', rect(450, 520, 950, 560)),
    circle('A-FURN', 700, -250, 230),
    arc('A-FURN', 700, -250, 290, 200, 340),
  ]);
  def('WC', 'Wall-hung WC', [
    pline('A-FURN', rect(-250, 0, 250, 180)),
    { ...base('A-FURN'), type: 'ellipse', center: { x: 0, y: 450 }, rx: 190, ry: 280, rotation: 0 },
    { ...base('A-FURN'), type: 'ellipse', center: { x: 0, y: 470 }, rx: 130, ry: 200, rotation: 0 },
  ]);
  def('BASIN', 'Basin 600', [
    pline('A-FURN', rect(-300, 0, 300, 480)),
    { ...base('A-FURN'), type: 'ellipse', center: { x: 0, y: 250 }, rx: 220, ry: 160, rotation: 0 },
    circle('A-FURN', 0, 250, 25),
    circle('A-FURN', 0, 420, 30),
  ]);
  def('SHOWER-900', 'Shower tray 900x900', [
    pline('A-FURN', rect(0, 0, 900, 900)),
    pline('A-FURN', rect(40, 40, 860, 860)),
    line('A-FURN', 40, 40, 860, 860),
    line('A-FURN', 860, 40, 40, 860),
    circle('A-FURN', 450, 450, 45),
  ]);
  def('BATH-1700', 'Bathtub 1700x750', [
    pline('A-FURN', rect(0, 0, 1700, 750)),
    { ...base('A-FURN'), type: 'ellipse', center: { x: 850, y: 375 }, rx: 740, ry: 290, rotation: 0 },
    circle('A-FURN', 250, 375, 30),
  ]);
  def('HOB-600', 'Induction hob', [
    pline('A-FURN', rect(0, 0, 600, 520)),
    circle('A-FURN', 160, 150, 105), circle('A-FURN', 440, 150, 85),
    circle('A-FURN', 160, 380, 85), circle('A-FURN', 440, 380, 105),
  ]);
  def('SINK-800', 'Double sink', [
    pline('A-FURN', rect(0, 0, 800, 500)),
    pline('A-FURN', rect(40, 60, 380, 440)),
    pline('A-FURN', rect(420, 60, 760, 440)),
    circle('A-FURN', 210, 250, 30), circle('A-FURN', 590, 250, 30),
  ]);
  def('FRIDGE-600', 'Fridge 600x650', [
    pline('A-FURN', rect(0, 0, 600, 650)),
    line('A-FURN', 0, 0, 600, 650),
    text('A-FURN', 300, 280, 'REF', 110),
  ]);
  def('PLANT', 'Plant', [
    circle('A-FURN', 0, 0, 260),
    ...[0, 45, 90, 135].map((a) => {
      const p = polarPoint({ x: 0, y: 0 }, 240, a * DEG2RAD);
      return line('A-FURN', -p.x, -p.y, p.x, p.y);
    }),
  ]);
  def('TV-UNIT', 'Media unit 2000x450', [
    pline('A-FURN', rect(0, 0, 2000, 450)),
    pline('A-FURN', rect(400, 300, 1600, 360)),
  ]);
  def('GRID-BUBBLE', 'Grid bubble', [circle('S-GRID', 0, 0, 360, 'BYLAYER', 'CONTINUOUS')]);
  doc.blocks = blocks;

  const E: CadEntity[] = [];
  const W = 14000;
  const H = 9600;
  const T = 300; // exterior wall
  const t = 120; // interior wall

  // ---- Floor finishes (drawn first so walls/furniture sit on top) ----------
  E.push(
    hatch('A-FLOR-PATT', [rect(5120, 5320, 7400, H - T)], 'NET', 300, 0),
    hatch('A-FLOR-PATT', [rect(7520, T, W - T, 4000)], 'NET', 300, 0),
    hatch('A-SITE', [rect(600, -3100, 7100, -1100)], 'AR-CONC', 40, 0, '#3f6f52'),
  );
  E.push(pline('A-SITE', rect(600, -3100, 7100, -1100)));
  for (let x = 600 + 650; x < 7100; x += 650) E.push(line('A-SITE', x, -3100, x, -1100));
  E.push(text('A-ANNO-TEXT', 3850, -2200, 'TERRACE', 220, 'center', 0, true));

  // ---- Walls --------------------------------------------------------------
  const wallH = (x1: number, x2: number, y1: number, y2: number, openings: Array<[number, number]>) => {
    for (const [a, b] of solidSpans(x1, x2, openings)) {
      const r = rect(a, y1, b, y2);
      E.push(hatch('A-WALL-PATT', [r], 'ANSI31', y2 - y1 > 200 ? 90 : 60, 0));
      E.push(pline('A-WALL', r));
    }
  };
  const wallV = (y1: number, y2: number, x1: number, x2: number, openings: Array<[number, number]>) => {
    for (const [a, b] of solidSpans(y1, y2, openings)) {
      const r = rect(x1, a, x2, b);
      E.push(hatch('A-WALL-PATT', [r], 'ANSI31', x2 - x1 > 200 ? 90 : 60, 0));
      E.push(pline('A-WALL', r));
    }
  };
  // Exterior
  const winBottom: Array<[number, number]> = [[1400, 3400], [9600, 12400]];
  const winTop: Array<[number, number]> = [[1300, 3500], [11000, 13000]];
  const doorTop: Array<[number, number]> = [[8450, 9350]];
  const winRight: Array<[number, number]> = [[1200, 2800], [6800, 8600]];
  const winLeft: Array<[number, number]> = [[2000, 3800]];
  const terraceDoor: Array<[number, number]> = [[4400, 6400]];
  wallH(0, W, 0, T, [...winBottom, ...terraceDoor]);
  wallH(0, W, H - T, H, [...winTop, ...doorTop]);
  wallV(T, H - T, 0, T, winLeft);
  wallV(T, H - T, W - T, W, winRight);
  // Interior
  wallH(T, 7400, 5200, 5200 + t, [[3700, 4600]]);
  wallV(T, H - T, 7400, 7400 + t, [[1100, 3700], [6300, 7100]]);
  wallH(7400 + t, W - T, 4000, 4000 + t, [[8000, 8900]]);
  wallV(4000 + t, H - T, 10000, 10000 + t, [[5000, 5900]]);
  wallV(5200 + t, H - T, 5000, 5000 + t, []);

  // ---- Windows (frame + double glass line) --------------------------------
  const windowH = (x1: number, x2: number, y1: number, y2: number, sillBelow: boolean) => {
    const m = (y1 + y2) / 2;
    E.push(pline('A-GLAZ', rect(x1, y1, x2, y2)));
    E.push(line('A-GLAZ', x1, m - 25, x2, m - 25), line('A-GLAZ', x1, m + 25, x2, m + 25));
    E.push(pline('A-GLAZ', sillBelow ? rect(x1 - 40, y1 - 60, x2 + 40, y1) : rect(x1 - 40, y2, x2 + 40, y2 + 60)));
  };
  const windowV = (y1: number, y2: number, x1: number, x2: number) => {
    const m = (x1 + x2) / 2;
    E.push(pline('A-GLAZ', rect(x1, y1, x2, y2)));
    E.push(line('A-GLAZ', m - 25, y1, m - 25, y2), line('A-GLAZ', m + 25, y1, m + 25, y2));
  };
  for (const [a, b] of winBottom) windowH(a, b, 0, T, true);
  for (const [a, b] of winTop) windowH(a, b, H - T, H, false);
  for (const [a, b] of winRight) windowV(a, b, W - T, W);
  for (const [a, b] of winLeft) windowV(a, b, 0, T);
  // Terrace glass door (sliding)
  E.push(pline('A-GLAZ', rect(4400, 0, 6400, T)));
  E.push(line('A-GLAZ', 4400, 110, 5450, 110), line('A-GLAZ', 5350, 190, 6400, 190));
  E.push(line('A-GLAZ', 5450, 70, 5450, 150), line('A-GLAZ', 5350, 150, 5350, 230));

  // ---- Doors --------------------------------------------------------------
  E.push(
    insert('A-DOOR', 'DOOR-900', 9350, H - T, 180, 1, 1), // entry, swing inward-left
    insert('A-DOOR', 'DOOR-900', 3700, 5200 + t, 0, 1, 1), // bedroom 1 from living
    insert('A-DOOR', 'DOOR-900', 7400 + t, 7100, 270, 0.889, 0.889), // hall to bath (bath side)
    insert('A-DOOR', 'DOOR-900', 8900, 4000 + t, 180, 1, -1), // kitchen-hall
    insert('A-DOOR', 'DOOR-900', 10000 + t, 5000, 90, 1, -1), // bedroom 2
  );

  // ---- Furniture ----------------------------------------------------------
  E.push(
    insert('A-FURN', 'SOFA-3', 1100, 1700, 0),
    insert('A-FURN', 'ARMCHAIR', 3700, 1700, 90),
    insert('A-FURN', 'TV-UNIT', 1200, 4600, 0),
    pline('A-FURN', rect(1500, 2900, 2900, 3600)),
    insert('A-FURN', 'DINING-6', 5300, 3000, 90),
    insert('A-FURN', 'PLANT', 700, 700),
    insert('A-FURN', 'PLANT', 6900, 4700),
    insert('A-FURN', 'BED-1600', 1700, 6600, 0),
    insert('A-FURN', 'WARDROBE-1800', 1000, 5320, 0),
    insert('A-FURN', 'DESK-1400', 4300, 7600, 270),
    insert('A-FURN', 'BATH-1700', 5120, 8550, 0),
    insert('A-FURN', 'WC', 7400, 6000, 90),
    insert('A-FURN', 'BASIN', 7400, 7700, 90),
    insert('A-FURN', 'SHOWER-900', 5120, 5320, 0),
    insert('A-FURN', 'BED-900', 11300, 6700, 0),
    insert('A-FURN', 'BED-900', 12500, 6700, 0),
    insert('A-FURN', 'WARDROBE-1800', 13700, 4600, 90),
    insert('A-FURN', 'DESK-1400', 10820, 6000, 90),
  );
  // Kitchen run along bottom-right
  E.push(pline('A-FURN', [{ x: W - T, y: T }, { x: 7520, y: T }, { x: 7520, y: 900 }, { x: W - T - 600, y: 900 }, { x: W - T - 600, y: 3200 }, { x: W - T, y: 3200 }], false));
  E.push(
    insert('A-FURN', 'SINK-800', 10500, 350, 0),
    insert('A-FURN', 'HOB-600', 8400, 360, 0),
    insert('A-FURN', 'FRIDGE-600', W - T - 650, 3200, 0),
    pline('A-FURN', rect(9300, 2000, 11700, 2900)),
  );
  for (const x of [9600, 10200, 10800, 11400]) E.push(circle('A-FURN', x, 3200, 200));

  // ---- Structural grid ----------------------------------------------------
  const gx: Array<[string, number]> = [['A', 150], ['B', 7460], ['C', 10060], ['D', W - 150]];
  const gy: Array<[string, number]> = [['1', 150], ['2', 5260], ['3', H - 150]];
  for (const [n, x] of gx) {
    E.push(line('S-GRID', x, -4200, x, H + 1100));
    E.push(insert('S-GRID', 'GRID-BUBBLE', x, H + 1460), text('S-GRID', x, H + 1380, n, 260, 'center', 0, true));
  }
  for (const [n, y] of gy) {
    E.push(line('S-GRID', -3300, y, W + 1100, y));
    E.push(insert('S-GRID', 'GRID-BUBBLE', W + 1460, y), text('S-GRID', W + 1460, y - 90, n, 260, 'center', 0, true));
  }

  // ---- Dimensions ---------------------------------------------------------
  const D = 'A-ANNO-DIMS';
  E.push(
    dimLinear(D, 0, H, 7400, H, 3700, H + 600, 'horizontal'),
    dimLinear(D, 7400, H, 10000, H, 8700, H + 600, 'horizontal'),
    dimLinear(D, 10000, H, W, H, 12000, H + 600, 'horizontal'),
    dimLinear(D, 0, 0, W, 0, 7000, -3900, 'horizontal'),
    dimLinear(D, 0, 0, 1400, 0, 700, -700, 'horizontal'),
    dimLinear(D, 1400, 0, 3400, 0, 2400, -700, 'horizontal'),
    dimLinear(D, 3400, 0, 4400, 0, 3900, -700, 'horizontal'),
    dimLinear(D, 4400, 0, 6400, 0, 5400, -700, 'horizontal'),
    dimLinear(D, 9600, 0, 12400, 0, 11000, -700, 'horizontal'),
    dimLinear(D, W, 0, W, 4000, W + 700, 2000, 'vertical'),
    dimLinear(D, W, 4000, W, H, W + 700, 6800, 'vertical'),
    dimLinear(D, 0, 0, 0, H, -1500, H / 2, 'vertical'),
    dimLinear(D, 0, 0, 0, 5200, -700, 2600, 'vertical'),
    dimLinear(D, 0, 5200, 0, H, -700, 7400, 'vertical'),
  );

  // ---- Room labels --------------------------------------------------------
  const room = (x: number, y: number, name: string, area: string) => {
    E.push(text('A-ANNO-TEXT', x, y, name, 230, 'center', 0, true));
    E.push(text('A-ANNO-TEXT', x, y - 330, area, 160, 'center'));
  };
  // Net floor areas computed from the drawn interior wall faces (x1, y1, x2, y2 in mm)
  const area = (x1: number, y1: number, x2: number, y2: number) => `${(((x2 - x1) * (y2 - y1)) / 1e6).toFixed(1)} m²`;
  room(3000, 4150, 'LIVING / DINING', area(T, T, 7400, 5200));
  room(10600, 1500, 'KITCHEN', area(7400 + t, T, W - T, 4000));
  room(2400, 6290, 'BEDROOM 1', area(T, 5200 + t, 5000, H - T));
  room(6250, 7400, 'BATH', area(5000 + t, 5200 + t, 7400, H - T));
  room(8760, 5700, 'HALL', area(7400 + t, 4000 + t, 10000, H - T));
  room(11900, 5900, 'BEDROOM 2', area(10000 + t, 4000 + t, W - T, H - T));

  // ---- North arrow + title strip -----------------------------------------
  const nx = -2200;
  const ny = H + 600;
  E.push(circle('A-ANNO-TEXT', nx, ny, 600));
  E.push(hatch('A-ANNO-TEXT', [[{ x: nx, y: ny + 560 }, { x: nx + 220, y: ny - 380 }, { x: nx, y: ny - 200 }]], 'SOLID', 1, 0));
  E.push(pline('A-ANNO-TEXT', [{ x: nx, y: ny + 560 }, { x: nx + 220, y: ny - 380 }, { x: nx, y: ny - 200 }, { x: nx - 220, y: ny - 380 }]));
  E.push(text('A-ANNO-TEXT', nx, ny + 800, 'N', 300, 'center', 0, true));
  E.push(text('A-ANNO-TEXT', 7000, -5000, 'RESIDENCE TYPE B — GROUND FLOOR PLAN  1:100', 300, 'center', 0, true));
  E.push(text('A-ANNO-TEXT', 7000, -5450, 'Synthetic Desk2D sample drawing · all dimensions in mm', 170, 'center'));

  doc.entities = E;
  doc.camera = { x: 6000, y: 3000, zoom: 0.06 };
  doc.layouts[0].title = 'RESIDENCE TYPE B — GROUND FLOOR';
  doc.layouts[0].drawingNumber = 'A-101';
  doc.layouts[0].revision = 'B';
  doc.layouts[0].scale = 100; // true 1:100 on A3, as the drawing title says
  doc.layouts[0].author = 'Desk2D Sample';
  doc.layouts[1].author = 'Desk2D Sample';
  return doc;
}

// ---------------------------------------------------------------------------
// 2) Mechanical bearing housing with GD&T (mm)
// ---------------------------------------------------------------------------
function createBearingHousing(): CadDocument {
  const doc = createBlankDocument('Bearing_Housing_BH-62', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 10;
  doc.settings.snapSpacing = 1;
  doc.settings.ltscale = 0.6;
  doc.dimStyle = { ...doc.dimStyle, textHeight: 3.5, arrowSize: 3, extOffset: 1.5, extExtend: 2, precision: 1, tickStyle: 'arrow' };
  doc.layers = [
    ...doc.layers,
    layer('M-OBJ', '#f1f5f9', 0.5, 'Visible object lines'),
    layer('M-HID', '#fbbf24', 0.25, 'Hidden lines', 'HIDDEN'),
    layer('M-CEN', '#f87171', 0.18, 'Centerlines', 'CENTER'),
    layer('M-HATCH', '#64748b', 0.13, 'Section hatching'),
    layer('M-DIMS', '#22d3ee', 0.18, 'Dimensions'),
    layer('M-GDT', '#4ade80', 0.18, 'Geometric tolerances & datums'),
    layer('M-TITLE', '#94a3b8', 0.35, 'Border & title block'),
  ];
  doc.currentLayer = 'M-OBJ';
  const E: CadEntity[] = [];
  const O = 'M-OBJ';

  // ---- FRONT VIEW (center 0,0) — 180 x 140 flange, R12 corners -----------
  const fw = 90;
  const fh = 70;
  const r = 12;
  const b = Math.tan((90 * DEG2RAD) / 4); // 90° fillet bulge
  E.push({
    ...base(O),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: -fw + r, y: -fh }, { x: fw - r, y: -fh, bulge: b },
      { x: fw, y: -fh + r }, { x: fw, y: fh - r, bulge: b },
      { x: fw - r, y: fh }, { x: -fw + r, y: fh, bulge: b },
      { x: -fw, y: fh - r }, { x: -fw, y: -fh + r, bulge: b },
    ],
  });
  E.push(circle(O, 0, 0, 45), circle(O, 0, 0, 31), circle(O, 0, 0, 27));
  // Bolt holes 4x Ø11 with Ø18 counterbore (hidden from front face? shown as visible c'bore)
  for (const [x, y] of [[-70, -50], [70, -50], [70, 50], [-70, 50]]) {
    E.push(circle(O, x, y, 5.5), circle(O, x, y, 9));
    E.push(line('M-CEN', x - 13, y, x + 13, y), line('M-CEN', x, y - 13, x, y + 13));
  }
  // Dowel holes Ø6 H7 on diagonal
  for (const [x, y] of [[-55, 0], [55, 0]]) {
    E.push(circle(O, x, y, 3));
    E.push(line('M-CEN', x - 7, y, x + 7, y), line('M-CEN', x, y - 7, x, y + 7));
  }
  // Grease nipple tapped hole M8 at 315°
  const g = polarPoint({ x: 0, y: 0 }, 38, 315 * DEG2RAD);
  E.push(circle(O, g.x, g.y, 3.4), arc(O, g.x, g.y, 4, 0, 270));
  // Centerlines & PCD
  E.push(line('M-CEN', -102, 0, 102, 0), line('M-CEN', 0, -82, 0, 82), circle('M-CEN', 0, 0, 38, 'BYLAYER'));
  // Section cut line A-A
  for (const sy of [1, -1]) {
    const y0 = sy * 99;
    const y1 = sy * 104;
    E.push(line(O, 0, y0, 0, y1), line(O, 0, y1, 6, y1));
    E.push(hatch(O, [[{ x: 6, y: y1 + 2.2 }, { x: 6, y: y1 - 2.2 }, { x: 12.5, y: y1 }]], 'SOLID', 1, 0));
    E.push(text('M-DIMS', 15, y1 - 2.5, 'A', 5, 'left', 0, true));
  }

  // ---- SECTION A-A (to the right) -----------------------------------------
  const sx = 150;
  const top: Point2D[] = [
    { x: sx, y: 70 }, { x: sx + 20, y: 70 }, { x: sx + 20, y: 45 }, { x: sx + 45, y: 45 },
    { x: sx + 45, y: 27 }, { x: sx + 40, y: 27 }, { x: sx + 40, y: 31 }, { x: sx + 2, y: 31 },
    { x: sx, y: 33 },
  ];
  const bottom = top.map((p) => ({ x: p.x, y: -p.y })).reverse();
  E.push(hatch('M-HATCH', [top], 'ANSI31', 0.6, 0), hatch('M-HATCH', [bottom], 'ANSI31', 0.6, 0));
  E.push(pline(O, top), pline(O, bottom));
  // Bore visible lines through
  E.push(line(O, sx + 2, 31, sx + 2, -31), line(O, sx + 40, 31, sx + 40, -31), line(O, sx + 40, 27, sx + 45, 27), line(O, sx + 45, 27, sx + 45, -27));
  E.push(line('M-CEN', sx - 12, 0, sx + 57, 0));
  // Hidden bolt hole silhouette (projected)
  E.push(line('M-HID', sx, 55.5, sx + 20, 55.5), line('M-HID', sx, 44.5, sx + 20, 44.5));
  E.push(line('M-HID', sx, -55.5, sx + 20, -55.5), line('M-HID', sx, -44.5, sx + 20, -44.5));
  E.push(text('M-DIMS', sx + 22, -114, 'SECTION A-A', 5, 'center', 0, true));
  E.push(text('M-DIMS', 0, -114, 'FRONT VIEW', 5, 'center', 0, true));

  // ---- Dimensions ---------------------------------------------------------
  const D = 'M-DIMS';
  E.push(
    dimLinear(D, -fw, -fh, fw, -fh, 0, -96, 'horizontal'),
    dimLinear(D, -70, -50, 70, -50, 0, -84, 'horizontal'),
    dimLinear(D, -fw, -fh, -fw, fh, -118, 0, 'vertical'),
    dimLinear(D, -70, -50, -70, 50, -106, 0, 'vertical'),
    { ...base(D), type: 'dimension', dimType: 'diameter', p1: { x: 0, y: 0 }, p2: polarPoint({ x: 0, y: 0 }, 31, 300 * DEG2RAD), textPos: polarPoint({ x: 0, y: 0 }, 55, 300 * DEG2RAD), textOverride: 'Ø62 H7' },
    { ...base(D), type: 'dimension', dimType: 'diameter', p1: { x: 0, y: 0 }, p2: polarPoint({ x: 0, y: 0 }, 45, 160 * DEG2RAD), textPos: polarPoint({ x: 0, y: 0 }, 55, 160 * DEG2RAD), textOverride: 'Ø90' },
    { ...base(D), type: 'dimension', dimType: 'radius', p1: { x: fw - r, y: fh - r }, p2: polarPoint({ x: fw - r, y: fh - r }, r, 45 * DEG2RAD), textPos: polarPoint({ x: fw - r, y: fh - r }, 24, 45 * DEG2RAD) },
    { ...base(D), type: 'leader', points: [polarPoint({ x: 70, y: 50 }, 9, 135 * DEG2RAD), { x: 40, y: 82 }], text: "4x Ø11 THRU, C'BORE Ø18 x 6 DP", textHeight: 3.5 },
    { ...base(D), type: 'leader', points: [polarPoint(g, 4, 315 * DEG2RAD), { x: 96, y: -40 }, { x: 100, y: -40 }], text: 'M8x1 - 12 DP', textHeight: 3.5 },
    dimLinear(D, sx, 70, sx + 20, 70, sx + 10, 80, 'horizontal'),
    dimLinear(D, sx, 70, sx + 45, 70, sx + 22, 90, 'horizontal'),
    dimLinear(D, sx + 45, 45, sx + 45, -45, sx + 62, 0, 'vertical', 'Ø90'),
    dimLinear(D, sx + 45, 27, sx + 45, -27, sx + 54, 0, 'vertical', 'Ø54'),
    dimLinear(D, sx, -33, sx + 40, -31, sx + 20, -84, 'horizontal'),
  );

  // ---- GD&T ---------------------------------------------------------------
  const tol = (x: number, y: number, symbol: any, value: string, dia: boolean, mc: '' | 'M', d1?: string, d2?: string): CadEntity => ({
    ...base('M-GDT'),
    type: 'tolerance',
    position: { x, y },
    height: 3.5,
    symbol,
    diameterSymbol: dia,
    toleranceValue: value,
    materialCondition: mc,
    ...(d1 ? { datum1: d1 } : {}),
    ...(d2 ? { datum2: d2 } : {}),
  });
  E.push(
    tol(-88, 100, 'position', '0.1', true, '', 'A', 'B'),
    tol(22, -66, 'perpendicularity', '0.02', true, '', 'A'),
    tol(sx - 8, 96, 'flatness', '0.01', false, ''),
    tol(sx + 58, -60, 'circularity', '0.005', false, ''),
  );
  E.push({ ...base('M-GDT'), type: 'leader', points: [{ x: -70 + 6, y: 50 + 6 }, { x: -78, y: 96 }], text: '', textHeight: 3.5 });
  E.push({ ...base('M-GDT'), type: 'leader', points: [{ x: sx, y: 64 }, { x: sx - 4, y: 94 }], text: '', textHeight: 3.5 });
  E.push({ ...base('M-GDT'), type: 'leader', points: [polarPoint({ x: 0, y: 0 }, 31, 290 * DEG2RAD), { x: 20, y: -60 }, { x: 22, y: -60 }], text: '', textHeight: 3.5 });
  E.push({ ...base('M-GDT'), type: 'leader', points: [{ x: sx + 30, y: -31 }, { x: sx + 56, y: -55 }, { x: sx + 58, y: -55 }], text: '', textHeight: 3.5 });
  // Datum feature symbol: boxed letter connected to a filled triangle sitting on the feature
  const datum = (x: number, y: number, label: string, ax: number, ay: number) => {
    E.push(pline('M-GDT', rect(x - 4, y - 4, x + 4, y + 4)));
    E.push(text('M-GDT', x, y - 1.75, label, 3.5, 'center', 0, true));
    const len = Math.hypot(x - ax, y - ay);
    const ux = (x - ax) / len;
    const uy = (y - ay) / len;
    const tip = { x: ax + ux * 4, y: ay + uy * 4 };
    E.push(line('M-GDT', x - ux * 4, y - uy * 4, tip.x, tip.y));
    E.push(hatch('M-GDT', [[{ x: ax - uy * 2.5, y: ay + ux * 2.5 }, { x: ax + uy * 2.5, y: ay - ux * 2.5 }, tip]], 'SOLID', 1, 0));
  };
  datum(sx - 16, 52, 'A', sx, 52);
  datum(-34, -48, 'B', polarPoint({ x: 0, y: 0 }, 31, 235 * DEG2RAD).x, polarPoint({ x: 0, y: 0 }, 31, 235 * DEG2RAD).y);

  // ---- General notes (the title block lives in the Paper Space layout) ----
  const N = 'M-TITLE';
  E.push(
    text(N, -118, -124, 'NOTES: 1. MATERIAL EN-GJL-250.  2. GENERAL TOLERANCES ISO 2768-mK.  3. BREAK SHARP EDGES 0.5x45°.', 3, 'left'),
    text(N, -118, -130, '4. DIMENSIONS IN mm.  5. SYNTHETIC DESK2D SAMPLE DRAWING.', 3, 'left'),
  );

  doc.entities = E;
  doc.camera = { x: 70, y: -20, zoom: 2.2 };
  doc.layouts[0].title = 'BEARING HOUSING BH-62';
  doc.layouts[0].drawingNumber = 'M-310';
  doc.layouts[0].revision = 'B';
  doc.layouts[0].scale = 1;
  doc.layouts[0].author = 'Desk2D Sample';
  doc.layouts[1].author = 'Desk2D Sample';
  return doc;
}

// ---------------------------------------------------------------------------
// 3) Synthetic 150k+ leaf-entity logistics campus (mm) built from nested blocks
// ---------------------------------------------------------------------------
function createStressCampus(): CadDocument {
  const doc = createBlankDocument('Synthetic_Campus_StressTest', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridVisible = false;
  doc.settings.ltscale = 200;
  doc.layers = [
    ...doc.layers,
    layer('C-ROAD', '#475569', 0.35, 'Roads & kerbs'),
    layer('C-PARK', '#64748b', 0.13, 'Parking stalls'),
    layer('A-HALL', '#e2e8f0', 0.5, 'Hall envelopes'),
    layer('S-COL', '#f87171', 0.25, 'Columns'),
    layer('S-GRID', '#7f1d1d', 0.09, 'Column grid', 'CENTER'),
    layer('E-RACK', '#38bdf8', 0.13, 'Pallet racking'),
    layer('E-EQPT', '#a78bfa', 0.13, 'Conveyors & equipment'),
    layer('A-DOCK', '#fbbf24', 0.25, 'Loading docks'),
    layer('A-ANNO', '#4ade80', 0.18, 'Labels'),
    layer('L-TREE', '#22c55e', 0.13, 'Landscape'),
    layer('C-SURV', '#64748b', 0.09, 'Survey grid points'),
  ];
  const blocks: Record<string, BlockDefinition> = {};
  // Rack bay: 2700 x 1100 with 3 pallet positions and beams — 12 leaf entities
  blocks['RACK-BAY'] = {
    name: 'RACK-BAY',
    basePoint: { x: 0, y: 0 },
    entities: [
      pline('E-RACK', rect(0, 0, 2700, 1100)),
      pline('E-RACK', rect(0, 0, 90, 90)), pline('E-RACK', rect(2610, 0, 2700, 90)),
      pline('E-RACK', rect(0, 1010, 90, 1100)), pline('E-RACK', rect(2610, 1010, 2700, 1100)),
      line('E-RACK', 900, 0, 900, 1100), line('E-RACK', 1800, 0, 1800, 1100),
      line('E-RACK', 90, 550, 2610, 550, 'BYLAYER', 'DASHED'),
      circle('E-RACK', 1350, 550, 120),
      pline('E-RACK', rect(140, 120, 860, 980)),
      pline('E-RACK', rect(1940, 120, 2660, 980)),
      pline('E-RACK', rect(1040, 120, 1760, 980)),
    ],
  };
  // Double rack row: 10 bays x 2 sides = 20 nested inserts → 220 leaf entities (+aisle line)
  const rowEnts: CadEntity[] = [];
  for (let i = 0; i < 10; i++) {
    rowEnts.push(insert('E-RACK', 'RACK-BAY', i * 2700, 0));
    rowEnts.push(insert('E-RACK', 'RACK-BAY', i * 2700, 1200));
  }
  rowEnts.push(pline('E-RACK', rect(0, -100, 27000, 2400)));
  blocks['RACK-ROW'] = { name: 'RACK-ROW', basePoint: { x: 0, y: 0 }, entities: rowEnts };
  // Column 400x400 with cross
  blocks['COL-400'] = {
    name: 'COL-400',
    basePoint: { x: 0, y: 0 },
    entities: [pline('S-COL', rect(-200, -200, 200, 200)), line('S-COL', -200, -200, 200, 200), line('S-COL', 200, -200, -200, 200)],
  };
  // Dock door with leveller
  blocks['DOCK'] = {
    name: 'DOCK',
    basePoint: { x: 0, y: 0 },
    entities: [
      pline('A-DOCK', rect(0, 0, 3000, 400)),
      pline('A-DOCK', rect(300, -3000, 2700, 0)),
      line('A-DOCK', 300, -3000, 2700, 0), line('A-DOCK', 2700, -3000, 300, 0),
      pline('A-DOCK', rect(-200, -400, 0, 0)), pline('A-DOCK', rect(3000, -400, 3200, 0)),
    ],
  };
  // Tree
  blocks['TREE'] = {
    name: 'TREE',
    basePoint: { x: 0, y: 0 },
    entities: [
      circle('L-TREE', 0, 0, 2200),
      ...Array.from({ length: 8 }, (_, k) => {
        const a = (k * 45) * DEG2RAD;
        const p = polarPoint({ x: 0, y: 0 }, 2200, a);
        const q = polarPoint({ x: 0, y: 0 }, 1300, a + 22.5 * DEG2RAD);
        return line('L-TREE', p.x, p.y, q.x, q.y);
      }),
      circle('L-TREE', 0, 0, 250),
    ],
  };
  // Parking stall pair (double-loaded)
  blocks['PARK-2'] = {
    name: 'PARK-2',
    basePoint: { x: 0, y: 0 },
    entities: [line('C-PARK', 0, 0, 0, 5000), line('C-PARK', 0, 5000, 2500, 5000), line('C-PARK', 2500, 0, 2500, 5000), line('C-PARK', 0, -6000, 0, -11000), line('C-PARK', 2500, -6000, 2500, -11000)],
  };
  doc.blocks = blocks;

  const E: CadEntity[] = [];
  const hallW = 92000;
  const hallH = 58000;
  const hallsX = 5;
  const hallsY = 3;
  const gapX = 12000;
  const gapY = 30000;
  const x0 = 0;
  const y0 = 0;
  let hallNo = 1;
  for (let hy = 0; hy < hallsY; hy++) {
    for (let hx = 0; hx < hallsX; hx++) {
      const ox = x0 + hx * (hallW + gapX);
      const oy = y0 + hy * (hallH + gapY);
      E.push(pline('A-HALL', rect(ox, oy, ox + hallW, oy + hallH)));
      E.push(pline('A-HALL', rect(ox + 300, oy + 300, ox + hallW - 300, oy + hallH - 300)));
      // Column grid: columns stand in the cross-aisles between rack blocks (x) and in the aisles
      // between rack rows (y, 12 m apart), so no column lands inside a rack
      const colXs = [1250, 30750, 60250, 90100].map((v) => ox + v);
      const colYs = [9200, 21200, 33200, 45200].map((v) => oy + v);
      for (const cx of colXs) {
        E.push(line('S-GRID', cx, oy - 1500, cx, oy + hallH + 1500));
        for (const cy of colYs) E.push(insert('S-COL', 'COL-400', cx, cy));
      }
      for (const cy of colYs) E.push(line('S-GRID', ox - 1500, cy, ox + hallW + 1500, cy));
      // Racking: 3 blocks of 27m rows, rows every 3.6m (2.4m rack + 1.2m.. use 3.6m aisle pitch)
      for (let bx = 0; bx < 3; bx++) {
        for (let ry = 0; ry < 12; ry++) {
          E.push(insert('E-RACK', 'RACK-ROW', ox + 2500 + bx * 29500, oy + 6000 + ry * 4000));
        }
      }
      // Conveyor spine with rollers
      const cyc = oy + 3000;
      E.push(pline('E-EQPT', rect(ox + 1500, cyc - 400, ox + hallW - 1500, cyc + 400)));
      for (let x = ox + 1500; x < ox + hallW - 1500; x += 600) E.push(line('E-EQPT', x, cyc - 400, x, cyc + 400));
      // Docks along the bottom (or top) façade
      const dockY = hy === 0 ? oy : oy + hallH;
      for (let k = 0; k < 18; k++) E.push(insert('A-DOCK', 'DOCK', ox + 4000 + k * 4800, dockY, hy === 0 ? 0 : 180));
      E.push(text('A-ANNO', ox + hallW / 2, oy + hallH / 2, `HALL ${String(hallNo).padStart(2, '0')}`, 2500, 'center', 0, true));
      // Bay labels
      for (let bx = 0; bx < 3; bx++) {
        for (let ry = 0; ry < 12; ry++) {
          E.push(text('A-ANNO', ox + 1600 + bx * 29500, oy + 6800 + ry * 4000, `${String.fromCharCode(65 + bx)}${ry + 1}`, 500, 'center'));
        }
      }
      hallNo++;
    }
  }
  const campusW = hallsX * hallW + (hallsX - 1) * gapX;
  const campusH = hallsY * hallH + (hallsY - 1) * gapY;
  // Ring road + internal road
  E.push(pline('C-ROAD', rect(-14000, -24000, campusW + 14000, campusH + 24000)));
  E.push(pline('C-ROAD', rect(-6000, -16000, campusW + 6000, campusH + 16000)));
  const midYs = Array.from({ length: hallsY - 1 }, (_, k) => (k + 1) * (hallH + gapY) - gapY / 2);
  for (const midY of midYs) {
    E.push(line('C-ROAD', -6000, midY - 4000, campusW + 6000, midY - 4000), line('C-ROAD', -6000, midY + 4000, campusW + 6000, midY + 4000));
    for (let x = -6000; x < campusW + 6000; x += 6000) E.push(line('C-ROAD', x, midY, x + 3000, midY, '#94a3b8'));
  }
  // Parking field along the south
  for (let x = 0; x < campusW; x += 2500) E.push(insert('C-PARK', 'PARK-2', x, -19000 + 6000));
  // Trees along the perimeter
  for (let x = -10000; x < campusW + 10000; x += 7000) {
    E.push(insert('L-TREE', 'TREE', x, -28000), insert('L-TREE', 'TREE', x, campusH + 28000));
  }
  for (let y = -20000; y < campusH + 20000; y += 7000) {
    E.push(insert('L-TREE', 'TREE', -18000, y), insert('L-TREE', 'TREE', campusW + 18000, y));
  }
  // Bollards / light poles (lots of small top-level entities)
  for (let x = -6000; x < campusW + 6000; x += 1200) {
    E.push(circle('C-ROAD', x, -16800, 150), circle('C-ROAD', x, campusH + 16800, 150));
    for (const midY of midYs) E.push(circle('C-ROAD', x, midY - 4800, 150), circle('C-ROAD', x, midY + 4800, 150));
  }
  // Survey points grid (tiny crosses) to push the top-level count toward a realistic heavy plan
  for (let x = -12000; x <= campusW + 12000; x += 3000) {
    for (let y = -22000; y <= campusH + 22000; y += 9000) {
      E.push(line('C-SURV', x - 150, y, x + 150, y), line('C-SURV', x, y - 150, x, y + 150));
    }
  }
  E.push(text('A-ANNO', campusW / 2, campusH + 36000, 'SYNTHETIC LOGISTICS CAMPUS — STRESS TEST', 5000, 'center', 0, true));

  doc.entities = E;
  doc.camera = { x: campusW / 2, y: campusH / 2, zoom: 0.002 };
  doc.layouts[0].title = 'SYNTHETIC CAMPUS STRESS TEST';
  doc.layouts[0].author = 'Desk2D Sample';
  return doc;
}

// ---------------------------------------------------------------------------
// Shared helpers for the industry samples
// ---------------------------------------------------------------------------
const B90 = Math.tan((90 * DEG2RAD) / 4); // bulge for a 90° fillet arc

/** Rounded rectangle as a closed polyline vertex list (corner radius r). */
const rrect = (x0: number, y0: number, x1: number, y1: number, r: number): Point2D[] => [
  { x: x0 + r, y: y0 }, { x: x1 - r, y: y0, bulge: B90 } as Point2D,
  { x: x1, y: y0 + r }, { x: x1, y: y1 - r, bulge: B90 } as Point2D,
  { x: x1 - r, y: y1 }, { x: x0 + r, y: y1, bulge: B90 } as Point2D,
  { x: x0, y: y1 - r }, { x: x0, y: y0 + r, bulge: B90 } as Point2D,
];

/** Horizontal obround slot centred on (cx, cy) with overall length len and width w. */
const slotH = (l: string, cx: number, cy: number, len: number, w: number): CadEntity =>
  pline(l, [
    { x: cx - (len - w) / 2, y: cy - w / 2 },
    { x: cx + (len - w) / 2, y: cy - w / 2, bulge: 1 } as Point2D,
    { x: cx + (len - w) / 2, y: cy + w / 2 },
    { x: cx - (len - w) / 2, y: cy + w / 2, bulge: 1 } as Point2D,
  ]);

/** Filled junction dot (SOLID hatch on a 16-gon). */
const dot = (l: string, x: number, y: number, r: number): CadEntity =>
  hatch(l, [Array.from({ length: 16 }, (_, k) => polarPoint({ x, y }, r, (k * 22.5) * DEG2RAD))], 'SOLID', 1, 0);

// ---------------------------------------------------------------------------
// 4) Electrical — IEC motor starter schematic on an A3 sheet (mm)
// ---------------------------------------------------------------------------
function createMotorStarterSchematic(): CadDocument {
  const doc = createBlankDocument('E-203_Conveyor_M1_DOL_Starter', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 5;
  doc.settings.snapSpacing = 2.5;
  doc.settings.ltscale = 0.35;
  doc.dimStyle = { ...doc.dimStyle, textHeight: 2.5, arrowSize: 2, precision: 0 };
  doc.layers = [
    ...doc.layers,
    layer('E-POWER', '#f1f5f9', 0.35, 'Main circuit conductors 400 V AC'),
    layer('E-CTRL', '#38bdf8', 0.25, 'Control circuit 24 V DC'),
    layer('E-PE', '#4ade80', 0.25, 'Protective earth'),
    layer('E-SYMB', '#fbbf24', 0.25, 'Device symbols (IEC 60617)'),
    layer('E-TAG', '#e2e8f0', 0.18, 'Device tags & functions'),
    layer('E-WIRENO', '#94a3b8', 0.13, 'Wire numbers & cross references'),
    layer('E-FRAME', '#64748b', 0.35, 'Sheet frame & title block'),
  ];
  doc.currentLayer = 'E-CTRL';
  const S = 'E-SYMB';
  const blocks: Record<string, BlockDefinition> = {};
  const def = (name: string, description: string, entities: CadEntity[]) => {
    blocks[name] = { name, basePoint: { x: 0, y: 0 }, description, entities };
  };
  // All contact symbols span 12 mm vertically from the insertion point (bottom terminal) upwards
  def('NO', 'Normally open contact', [line(S, 0, 0, 0, 4), line(S, 0, 4, -3.5, 9.8), line(S, 0, 8.5, 0, 12), line(S, -1.6, 8.5, 0, 8.5)]);
  def('NC', 'Normally closed contact', [line(S, 0, 0, 0, 4), line(S, 0, 4, 3.2, 9.6), line(S, 0, 8.5, 0, 12), line(S, 0, 8.5, 3.4, 8.5)]);
  def('NO-K', 'Contactor main contact', [line(S, 0, 0, 0, 4), line(S, 0, 4, -3.5, 9.8), line(S, 0, 8.5, 0, 12), arc(S, 0, 9.7, 1.2, 180, 360)]);
  def('NO-Q', 'Circuit-breaker contact', [line(S, 0, 0, 0, 4), line(S, 0, 4, -3.5, 9.8), line(S, 0, 8.5, 0, 12), line(S, -1, 7.5, 1, 9.5), line(S, -1, 9.5, 1, 7.5)]);
  def('PB-NO', 'Push-button, normally open', [
    line(S, 0, 0, 0, 4), line(S, 0, 4, -3.5, 9.8), line(S, 0, 8.5, 0, 12), line(S, -1.6, 8.5, 0, 8.5),
    line(S, -1.8, 6.9, -9, 6.9, 'BYLAYER', 'DASHED'), line(S, -9, 4.4, -9, 9.4), line(S, -9, 9.4, -7.6, 9.4), line(S, -9, 4.4, -7.6, 4.4),
  ]);
  def('PB-NC', 'Push-button, normally closed', [
    line(S, 0, 0, 0, 4), line(S, 0, 4, 3.2, 9.6), line(S, 0, 8.5, 0, 12), line(S, 0, 8.5, 3.4, 8.5),
    line(S, 1.6, 6.8, -9, 6.8, 'BYLAYER', 'DASHED'), line(S, -9, 4.3, -9, 9.3), line(S, -9, 9.3, -7.6, 9.3), line(S, -9, 4.3, -7.6, 4.3),
  ]);
  def('COIL', 'Contactor coil', [line(S, 0, 0, 0, 4), pline(S, rect(-6, 4, 6, 10)), line(S, 0, 10, 0, 14), text(S, -7.5, 4.6, 'A2', 2, 'right'), text(S, -7.5, 8, 'A1', 2, 'right')]);
  def('LAMP', 'Indicator lamp', [line(S, 0, 0, 0, 2), circle(S, 0, 6, 4), line(S, -2.83, 3.17, 2.83, 8.83), line(S, -2.83, 8.83, 2.83, 3.17), line(S, 0, 10, 0, 12)]);
  def('TERM', 'Terminal', [circle(S, 0, 0, 1.1), line(S, -0.8, -0.8, 0.8, 0.8)]);
  doc.blocks = blocks;

  const E: CadEntity[] = [];
  const P = 'E-POWER';
  const C = 'E-CTRL';
  const T = 'E-TAG';
  const W = 'E-WIRENO';
  const tag = (x: number, y: number, id: string, fn: string) => {
    E.push(text(T, x, y, id, 3.4, 'left', 0, true));
    if (fn) E.push(text(T, x, y - 4.4, fn, 2.6, 'left'));
  };

  // ---- Sheet frame with IEC column/row references ----------------------------
  const F = 'E-FRAME';
  E.push(pline(F, rect(0, 0, 420, 297)), pline(F, rect(10, 10, 410, 287)));
  for (let i = 0; i < 8; i++) {
    const x = 10 + i * 50;
    if (i > 0) E.push(line(F, x, 287, x, 297), line(F, x, 0, x, 10));
    E.push(text(F, x + 25, 290.5, String(i + 1), 3.5), text(F, x + 25, 3.5, String(i + 1), 3.5));
  }
  const rowH = 277 / 6;
  for (let j = 0; j < 6; j++) {
    const y = 287 - j * rowH;
    if (j > 0) E.push(line(F, 0, y, 10, y), line(F, 410, y, 420, y));
    const ch = String.fromCharCode(65 + j);
    E.push(text(F, 5, y - rowH / 2 - 1.75, ch, 3.5), text(F, 415, y - rowH / 2 - 1.75, ch, 3.5));
  }
  // Title block
  E.push(pline(F, rect(10, 10, 410, 40)), line(F, 170, 10, 170, 40), line(F, 300, 10, 300, 40), line(F, 360, 10, 360, 40), line(F, 300, 25, 410, 25));
  E.push(
    text(F, 14, 31, 'DESK2D SAMPLE PLANT · LINE 2', 3.5, 'left', 0, true),
    text(F, 14, 24, 'Synthetic sample drawing — not for construction', 2.5, 'left'),
    text(F, 14, 15, 'Drawn with Desk2D · IEC 60617 symbols', 2.5, 'left'),
    text(F, 174, 29, 'CONVEYOR M1', 5, 'left', 0, true),
    text(F, 174, 19, 'DIRECT-ON-LINE MOTOR STARTER', 3.5, 'left'),
    text(F, 174, 13.5, 'Main circuit 400 V AC · control 24 V DC', 2.5, 'left'),
    text(F, 304, 30, 'DWG E-203', 3.5, 'left', 0, true), text(F, 364, 30, 'REV C', 3.5, 'left', 0, true),
    text(F, 304, 15, '=LINE2+MCC1', 3, 'left'), text(F, 364, 15, 'SHEET 3 / 12', 3, 'left', 0, true),
  );

  // ---- Main circuit (columns 1–3) ------------------------------------------
  const busY = { L1: 270, L2: 264, L3: 258 } as const;
  const peY = 250;
  for (const [k, y] of Object.entries(busY)) {
    E.push(line(P, 20, y, 170, y), text(T, 18, y - 1.2, k, 2.8, 'right'));
  }
  E.push(line('E-PE', 20, peY, 170, peY), text(T, 18, peY - 1.2, 'PE', 2.8, 'right'));
  E.push(text(T, 172, 266, '/4.1', 2.5, 'left'), text(T, 20, 274.5, '400 V AC · 50 Hz · from -Q0 (sheet 2)', 2.6, 'left'));
  const ph = [60, 70, 80];
  const yQ = 218;
  const yK = 178;
  ph.forEach((x, i) => {
    const by = [busY.L1, busY.L2, busY.L3][i];
    E.push(dot(P, x, by, 0.9));
    E.push(line(P, x, by, x, yQ + 12), insert(S, 'NO-Q', x, yQ));
    E.push(line(P, x, yQ, x, yK + 12), insert(S, 'NO-K', x, yK));
    E.push(line(P, x, yK, x, 150));
    // Thermal overload element
    E.push(pline(S, [{ x, y: 150 }, { x, y: 147.5 }, { x: x - 2.2, y: 147.5 }, { x: x - 2.2, y: 142.5 }, { x, y: 142.5 }, { x, y: 140 }], false));
    E.push(line(P, x, 140, x, 116.1), insert(S, 'TERM', x, 115));
    E.push(text(W, x + 2.2, 110.5, String(i + 1), 2.2, 'left'));
  });
  // Mechanical linkages
  E.push(line(S, 56.5, yQ + 6.9, 78.25, yQ + 6.9, 'BYLAYER', 'DASHED'), line(S, 56.5, yK + 6.9, 78.25, yK + 6.9, 'BYLAYER', 'DASHED'));
  E.push(pline(S, rect(54, 138.5, 86, 151.5)));
  tag(90, 226, '-Q1', 'Circuit breaker, magnetic 16 A');
  tag(90, 186, '-K1', 'Contactor 4 kW AC-3');
  tag(90, 147, '-F1', 'Overload relay 7–10 A, set 8.2 A');
  tag(90, 117, '-X1', 'Terminals 1–3, PE');
  // Wire numbers (rotated along the conductors)
  ph.forEach((x, i) => {
    E.push(text(W, x + 2.4, 204, ['1L1', '1L2', '1L3'][i], 2.2, 'left', 90));
    E.push(text(W, x + 2.4, 160, ['2T1', '2T2', '2T3'][i], 2.2, 'left', 90));
  });
  // Motor
  E.push(line(P, 60, 113.9, 60, 90.3), line(P, 70, 113.9, 70, 95), line(P, 80, 113.9, 80, 90.3));
  E.push(circle(S, 70, 82, 13), text(S, 70, 82.5, 'M', 5.5, 'center', 0, true), text(S, 70, 75.5, '3~', 3.2));
  E.push(text(W, 57.5, 100, 'U1', 2.2, 'right'), text(W, 67.5, 102, 'V1', 2.2, 'right'), text(W, 82.5, 100, 'W1', 2.2, 'left'));
  tag(90, 86, '-M1', 'Belt conveyor drive');
  E.push(text(T, 90, 77, '4.0 kW · 400 V · 8.2 A · 1450 min⁻¹', 2.2, 'left'));
  // PE
  E.push(dot('E-PE', 145, peY, 0.9), line('E-PE', 145, peY, 145, 116.1), insert('E-PE', 'TERM', 145, 115), line('E-PE', 145, 113.9, 145, 66), line('E-PE', 145, 66, 76, 66), line('E-PE', 76, 66, 76, 71.6));
  E.push(text(W, 147.5, 109.5, 'PE', 2.2, 'left'));

  // ---- Control circuit 24 V DC (columns 4–8) --------------------------------
  const top = 255;
  const bot = 62;
  E.push(line(C, 190, top, 400, top), line(C, 190, bot, 400, bot));
  E.push(text(T, 188, top - 1.2, '+24 V', 2.8, 'right'), text(T, 188, bot - 1.2, '0 V', 2.8, 'right'));
  E.push(text(T, 190, top + 3, 'from -T1 power supply (sheet 2)', 2.2, 'left'));
  // Rung 1 — start/stop with self-holding
  const r1 = 220;
  E.push(dot(C, r1, top, 0.9), line(C, r1, top, r1, 239), insert(S, 'NC', r1, 227));
  E.push(line(C, r1, 227, r1, 207), insert(S, 'PB-NC', r1, 195));
  E.push(line(C, r1, 195, r1, 180), insert(S, 'PB-NO', r1, 164), line(C, r1, 176, r1, 180), line(C, r1, 164, r1, 160));
  E.push(dot(C, r1, 180, 0.9), dot(C, r1, 160, 0.9), line(C, r1, 180, 240, 180), line(C, 240, 180, 240, 176), insert(S, 'NO', 240, 164), line(C, 240, 164, 240, 160), line(C, 240, 160, r1, 160));
  E.push(line(C, r1, 160, r1, 114), insert(S, 'COIL', r1, 100), line(C, r1, 100, r1, bot), dot(C, r1, bot, 0.9));
  tag(r1 + 6, 236, '-F1', '95–96  trip');
  tag(r1 - 26, 205, '-S0', 'STOP');
  tag(r1 - 26, 173, '-S1', 'START');
  tag(244, 173, '-K1', '13–14');
  tag(r1 + 9, 110, '-K1', 'Conveyor M1 ON');
  // Contact mirror under the coil
  const mirror = ['1–2   /3.2', '3–4   /3.2', '5–6   /3.2', '13–14 /3.5', '23–24 /3.6', '43–44 /3.8'];
  mirror.forEach((m, k) => E.push(text(W, r1 + 9, 96 - k * 3.6, m, 2.2, 'left')));
  // Rung 2 — running lamp
  const r2 = 290;
  E.push(dot(C, r2, top, 0.9), line(C, r2, top, r2, 182), insert(S, 'NO', r2, 170), line(C, r2, 170, r2, 122), insert(S, 'LAMP', r2, 110), line(C, r2, 110, r2, bot), dot(C, r2, bot, 0.9));
  tag(r2 + 5, 178, '-K1', '23–24');
  tag(r2 + 7, 119, '-H1', 'RUNNING (green)');
  // Rung 3 — overload trip lamp
  const r3 = 340;
  E.push(dot(C, r3, top, 0.9), line(C, r3, top, r3, 182), insert(S, 'NO', r3, 170), line(C, r3, 170, r3, 122), insert(S, 'LAMP', r3, 110), line(C, r3, 110, r3, bot), dot(C, r3, bot, 0.9));
  tag(r3 + 5, 178, '-F1', '97–98');
  tag(r3 + 7, 119, '-H2', 'OVERLOAD (red)');
  // Rung 4 — feedback to PLC input
  const r4 = 385;
  E.push(dot(C, r4, top, 0.9), line(C, r4, top, r4, 182), insert(S, 'NO', r4, 170), line(C, r4, 170, r4, 141.1), insert(S, 'TERM', r4, 140));
  E.push(text(T, r4 + 3, 139, '-X2:5', 2.6, 'left', 0, true), text(T, r4 - 1, 132, 'PLC %I0.3', 2.4, 'right'), text(T, r4 - 1, 128, '→ sheet 7.3', 2.2, 'right'));
  tag(r4 + 5, 178, '-K1', '43–44');
  // Wire numbers in the control circuit
  for (const [x, y, s] of [[r1, 246, '101'], [r1, 216, '102'], [r1, 186, '103'], [r1, 140, '104'], [r2, 150, '105'], [r3, 150, '106'], [r4, 156, '107']] as const) {
    E.push(text(W, x + 2.4, y, s, 2.2, 'left', 90));
  }

  doc.entities = E;
  doc.camera = { x: 210, y: 150, zoom: 2.4 };
  doc.layouts[0].title = 'CONVEYOR M1 — DOL MOTOR STARTER';
  doc.layouts[0].drawingNumber = 'E-203';
  doc.layouts[0].author = 'Desk2D Sample';
  doc.layouts[1].author = 'Desk2D Sample';
  return doc;
}

// ---------------------------------------------------------------------------
// 5) Sheet metal — laser-cutting nest on a 2000 x 1000 mm sheet
// ---------------------------------------------------------------------------
function createLaserNest(): CadDocument {
  const doc = createBlankDocument('NEST-07_S235_3mm', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 50;
  doc.settings.snapSpacing = 5;
  doc.settings.ltscale = 4;
  doc.dimStyle = { ...doc.dimStyle, textHeight: 16, arrowSize: 12, extOffset: 6, extExtend: 8, precision: 0, tickStyle: 'arrow' };
  doc.layers = [
    ...doc.layers,
    layer('CUT-OUTER', '#f1f5f9', 0.35, 'Outer contours (cut last)'),
    layer('CUT-INNER', '#38bdf8', 0.25, 'Inner contours / holes (cut first)'),
    layer('BEND', '#fbbf24', 0.18, 'Bend lines — do not cut', 'DASHED'),
    layer('ETCH', '#4ade80', 0.13, 'Part-number marking — etch only'),
    layer('SHEET', '#64748b', 0.25, 'Sheet outline & remnant'),
    layer('DIMS', '#22d3ee', 0.18, 'Check dimensions'),
    layer('NOTES', '#e2e8f0', 0.18, 'Nest notes & part list'),
  ];
  doc.currentLayer = 'CUT-OUTER';
  const E: CadEntity[] = [];
  const O = 'CUT-OUTER';
  const I = 'CUT-INNER';
  const etch = (x: number, y: number, s: string, h = 14) => E.push(text('ETCH', x, y - h / 2, s, h));
  let parts = 0;

  E.push(pline('SHEET', rect(0, 0, 2000, 1000)));
  // P01 — mounting bracket flat pattern (2 bends)
  const bracket = (ox: number, oy: number) => {
    parts++;
    E.push(pline(O, rrect(ox, oy, ox + 300, oy + 180, 6)));
    E.push(line('BEND', ox, oy + 60, ox + 300, oy + 60), line('BEND', ox, oy + 120, ox + 300, oy + 120));
    for (const x of [40, 110, 190, 260]) E.push(circle(I, ox + x, oy + 90, 4.5));
    for (const x of [75, 225]) E.push(slotH(I, ox + x, oy + 30, 25, 9), slotH(I, ox + x, oy + 150, 25, 9));
    etch(ox + 150, oy + 104, 'P01', 11);
  };
  for (const [x, y] of [[780, 40], [1100, 40], [780, 240], [1100, 240], [780, 780], [1100, 780]]) bracket(x, y);
  // P02 — motor flange plate
  const flange = (ox: number, oy: number) => {
    parts++;
    const c = { x: ox + 130, y: oy + 130 };
    E.push(pline(O, rrect(ox, oy, ox + 260, oy + 260, 20)), circle(I, c.x, c.y, 55));
    for (let k = 0; k < 4; k++) {
      const p = polarPoint(c, 100, (45 + k * 90) * DEG2RAD);
      const q = polarPoint(c, 75, (k * 90) * DEG2RAD);
      E.push(circle(I, p.x, p.y, 5.5), circle(I, q.x, q.y, 3.4));
    }
    etch(c.x, oy + 24, 'P02', 12);
  };
  flange(1440, 40);
  flange(1720, 40);
  // P03 — louvred cover panel with 20 mm flanges and corner reliefs
  {
    parts++;
    const ox = 40;
    const oy = 40;
    E.push(pline(O, [
      { x: ox + 20, y: oy }, { x: ox + 680, y: oy }, { x: ox + 680, y: oy + 20 }, { x: ox + 700, y: oy + 20 },
      { x: ox + 700, y: oy + 380 }, { x: ox + 680, y: oy + 380 }, { x: ox + 680, y: oy + 400 }, { x: ox + 20, y: oy + 400 },
      { x: ox + 20, y: oy + 380 }, { x: ox, y: oy + 380 }, { x: ox, y: oy + 20 }, { x: ox + 20, y: oy + 20 },
    ]));
    E.push(
      line('BEND', ox + 20, oy + 20, ox + 680, oy + 20), line('BEND', ox + 20, oy + 380, ox + 680, oy + 380),
      line('BEND', ox + 20, oy + 20, ox + 20, oy + 380), line('BEND', ox + 680, oy + 20, ox + 680, oy + 380),
    );
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) E.push(slotH(I, ox + 120 + c * 92, oy + 150 + r * 50, 80, 8));
    for (const [x, y] of [[45, 45], [655, 45], [45, 355], [655, 355]]) E.push(circle(I, ox + x, oy + y, 3.25));
    E.push(pline(I, rrect(ox + 270, oy + 50, ox + 430, oy + 110, 6)));
    etch(ox + 350, oy + 125, 'P03', 12);
  }
  // P04 — gussets, nested in rotated pairs with a 10 mm web between the hypotenuses
  // (lower part: x + y <= 168, upper part: x + y >= 182 in local pair coordinates)
  for (let k = 0; k < 4; k++) {
    const ox = 40 + k * 182;
    const oy = 480;
    parts += 2;
    E.push(pline(O, [{ x: ox, y: oy }, { x: ox + 150, y: oy }, { x: ox + 150, y: oy + 18 }, { x: ox + 18, y: oy + 150 }, { x: ox, y: oy + 150 }]));
    E.push(pline(O, [{ x: ox + 175, y: oy + 175 }, { x: ox + 25, y: oy + 175 }, { x: ox + 25, y: oy + 157 }, { x: ox + 157, y: oy + 25 }, { x: ox + 175, y: oy + 25 }]));
    E.push(circle(I, ox + 40, oy + 40, 6.5), circle(I, ox + 135, oy + 135, 6.5));
  }
  // P05 — rings
  const ring = (x: number, y: number) => {
    parts++;
    E.push(circle(O, x, y, 60), circle(I, x, y, 32));
  };
  for (const [x, y] of [[100, 730], [240, 730], [380, 730], [100, 870], [240, 870], [380, 870], [1480, 870], [1620, 870], [1760, 870], [1900, 870]]) ring(x, y);
  // P06 — cable gland plate
  {
    parts++;
    const ox = 460;
    const oy = 680;
    E.push(pline(O, rrect(ox, oy, ox + 260, oy + 260, 10)));
    for (const x of [70, 130, 190]) E.push(circle(I, ox + x, oy + 170, 10.25));
    for (const x of [95, 165]) E.push(circle(I, ox + x, oy + 95, 12.75));
    for (const [x, y] of [[20, 20], [240, 20], [20, 240], [240, 240]]) E.push(circle(I, ox + x, oy + y, 3.5));
    etch(ox + 130, oy + 40, 'P06', 12);
  }
  // P07 — base strips
  for (let k = 0; k < 4; k++) {
    parts++;
    const ox = 780;
    const oy = 460 + k * 80;
    E.push(pline(O, rrect(ox, oy, ox + 1150, oy + 60, 4)));
    for (let x = 125; x <= 1025; x += 100) E.push(circle(I, ox + x, oy + 30, 6.5));
    E.push(slotH(I, ox + 45, oy + 30, 30, 13), slotH(I, ox + 1105, oy + 30, 30, 13));
    etch(ox + 575, oy + 30, `P07-${k + 1}`, 11);
  }
  // Check dimensions
  const D = 'DIMS';
  E.push(
    dimLinear(D, 0, 0, 2000, 0, 1000, -70, 'horizontal'),
    dimLinear(D, 0, 0, 0, 1000, -80, 500, 'vertical'),
    dimLinear(D, 780, 960, 1080, 960, 930, 976, 'horizontal'),
    { ...base(D), type: 'dimension', dimType: 'diameter', p1: { x: 1570, y: 170 }, p2: polarPoint({ x: 1570, y: 170 }, 55, 210 * DEG2RAD), textPos: polarPoint({ x: 1570, y: 170 }, 30, 210 * DEG2RAD), textOverride: 'Ø110' },
  );
  // Part list & notes (right of the sheet)
  const N = 'NOTES';
  const lx = 2100;
  const rows: Array<[string, string, string, string]> = [
    ['POS', 'PART', 'QTY', 'OPERATIONS'],
    ['P01', 'Mounting bracket', '6', 'Cut · 2 bends 90° R3'],
    ['P02', 'Motor flange plate', '2', 'Cut · tap 4x M8'],
    ['P03', 'Cover panel, louvred', '1', 'Cut · 4 bends 90°'],
    ['P04', 'Gusset 150', '8', 'Cut · deburr'],
    ['P05', 'Ring Ø120 / Ø64', '10', 'Cut'],
    ['P06', 'Cable gland plate', '1', 'Cut'],
    ['P07', 'Base strip 1150', '4', 'Cut'],
  ];
  const rh = 46;
  const cols = [0, 110, 520, 620, 1000];
  const ty = 960;
  E.push(text(N, lx, ty + 40, 'NEST 07 · S235JR · t = 3 mm · SHEET 2000 x 1000', 26, 'left', 0, true));
  rows.forEach((row, k) => {
    const y = ty - k * rh;
    E.push(line(N, lx, y, lx + cols[4], y));
    row.forEach((cell, c) => E.push(text(N, lx + cols[c] + 14, y - rh + 14, cell, 18, 'left', 0, k === 0)));
  });
  const yEnd = ty - rows.length * rh;
  E.push(line(N, lx, yEnd, lx + cols[4], yEnd));
  for (const c of cols) E.push(line(N, lx + c, ty, lx + c, yEnd));
  E.push(text(N, lx, yEnd - 50, `${parts} parts · inner contours cut before outer contours`, 18, 'left'));
  E.push(text(N, lx, yEnd - 84, 'BEND and ETCH layers are not cut · Synthetic Desk2D sample', 18, 'left'));

  doc.entities = E;
  doc.camera = { x: 1550, y: 500, zoom: 0.42 };
  doc.layouts[0].title = 'NEST 07 — S235JR 3 mm';
  doc.layouts[0].drawingNumber = 'N-07';
  doc.layouts[0].author = 'Desk2D Sample';
  doc.layouts[1].author = 'Desk2D Sample';
  return doc;
}

// ---------------------------------------------------------------------------
// 6) Civil & landscape — site plan with contours, drainage and planting (mm)
// ---------------------------------------------------------------------------
function createSitePlan(): CadDocument {
  const doc = createBlankDocument('Plot14_Birch_Lane_Site_Plan', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridVisible = false;
  doc.settings.gridSpacing = 1000;
  doc.settings.snapSpacing = 100;
  doc.settings.ltscale = 120;
  doc.dimStyle = { ...doc.dimStyle, tickStyle: 'archtick', textHeight: 380, arrowSize: 260, extOffset: 250, extExtend: 300, precision: 0 };
  doc.layers = [
    ...doc.layers,
    layer('C-PROP-BNDY', '#f87171', 0.35, 'Property boundary', 'PHANTOM'),
    layer('C-TOPO', '#7c4a12', 0.09, 'Existing contours 0.25 m', 'DASHED'),
    layer('C-TOPO-MAJR', '#b45309', 0.18, 'Existing contours 1.0 m'),
    layer('C-ROAD', '#94a3b8', 0.25, 'Road, kerbs & footway'),
    layer('C-PAVE', '#64748b', 0.13, 'Paving & driveway hatches'),
    layer('A-BLDG', '#f1f5f9', 0.5, 'Proposed buildings'),
    layer('A-BLDG-PATT', '#475569', 0.09, 'Building hatch'),
    layer('L-PLNT', '#4ade80', 0.18, 'Trees & hedges'),
    layer('L-LAWN', '#166534', 0.09, 'Lawn'),
    layer('C-SSWR', '#38bdf8', 0.25, 'Foul & surface water drainage', 'DASHED'),
    layer('C-LEVL', '#fbbf24', 0.13, 'Spot levels'),
    layer('C-ANNO', '#e2e8f0', 0.18, 'Labels & notes'),
    layer('C-DIMS', '#22d3ee', 0.18, 'Dimensions'),
  ];
  doc.currentLayer = 'C-ANNO';
  const blocks: Record<string, BlockDefinition> = {};
  const lobes = (r: number, n: number) => Array.from({ length: n }, (_, k) => {
    const a0 = (k * 360) / n;
    const c = polarPoint({ x: 0, y: 0 }, r * 0.86, ((a0 + 180 / n) * DEG2RAD));
    return arc('L-PLNT', c.x, c.y, r * 0.3, a0 - 20, a0 + 360 / n + 20);
  });
  blocks['TREE-EXIST'] = { name: 'TREE-EXIST', basePoint: { x: 0, y: 0 }, description: 'Existing tree to be retained (canopy 1 m radius, scale to size)', entities: [...lobes(1000, 11), circle('L-PLNT', 0, 0, 90), line('L-PLNT', -250, 0, 250, 0), line('L-PLNT', 0, -250, 0, 250)] };
  blocks['TREE-NEW'] = { name: 'TREE-NEW', basePoint: { x: 0, y: 0 }, description: 'Proposed tree (canopy 1 m radius, scale to size)', entities: [circle('L-PLNT', 0, 0, 1000), circle('L-PLNT', 0, 0, 700), ...Array.from({ length: 6 }, (_, k) => { const p = polarPoint({ x: 0, y: 0 }, 1000, (k * 60) * DEG2RAD); return line('L-PLNT', 0, 0, p.x, p.y); })] };
  blocks['MH'] = { name: 'MH', basePoint: { x: 0, y: 0 }, description: 'Inspection chamber 600x600', entities: [pline('C-SSWR', rect(-450, -450, 450, 450)), circle('C-SSWR', 0, 0, 300)] };
  blocks['LEVEL'] = { name: 'LEVEL', basePoint: { x: 0, y: 0 }, description: 'Spot level cross', entities: [line('C-LEVL', -200, -200, 200, 200), line('C-LEVL', -200, 200, 200, -200)] };
  doc.blocks = blocks;
  const E: CadEntity[] = [];
  const A = 'C-ANNO';

  // ---- Terrain contours (synthetic slope rising to the north) --------------
  const zAt = (x: number, y: number) => 12.15 + 0.0001 * y + 0.28 * Math.sin(x / 7000) + 0.12 * Math.cos(x / 3100 + 0.8);
  for (let z = 12.5; z <= 15.26; z += 0.25) {
    const pts: Point2D[] = [];
    for (let x = -3000; x <= 47500; x += 750) {
      const y = (z - zAt(x, 0)) / 0.0001;
      if (y <= 32300) pts.push({ x, y });
    }
    const major = Math.abs(z - Math.round(z)) < 1e-6;
    E.push({ ...pline(major ? 'C-TOPO-MAJR' : 'C-TOPO', pts, false) });
    if (major) {
      for (const lx of [5250, 33750]) {
        const i = pts.findIndex((p) => p.x >= lx);
        const a = Math.atan2(pts[i + 1].y - pts[i - 1].y, pts[i + 1].x - pts[i - 1].x) / DEG2RAD;
        E.push(text('C-TOPO-MAJR', pts[i].x, pts[i].y + 150, `${z.toFixed(2)}`, 360, 'center', a));
      }
    }
  }

  // ---- Road & boundary ------------------------------------------------------
  const R = 'C-ROAD';
  E.push(line(R, -5000, -2000, 50000, -2000), line(R, -5000, -9000, 50000, -9000), line(R, -5000, 0, 50000, 0));
  E.push(line(R, -5000, -5500, 50000, -5500, '#64748b', 'DASHED'));
  E.push(text(A, 21000, -7300, 'BIRCH LANE', 700, 'center', 0, true));
  E.push(hatch('C-PAVE', [rect(-5000, -2000, 50000, 0)], 'DOTS', 60));
  const bnd: Point2D[] = [{ x: 0, y: 0 }, { x: 42000, y: 0 }, { x: 44500, y: 29000 }, { x: 2500, y: 31500 }];
  E.push(pline('C-PROP-BNDY', bnd));
  bnd.forEach((p, k) => {
    E.push(circle('C-PROP-BNDY', p.x, p.y, 300), line('C-PROP-BNDY', p.x - 450, p.y, p.x + 450, p.y), line('C-PROP-BNDY', p.x, p.y - 450, p.x, p.y + 450));
    const q = bnd[(k + 1) % bnd.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y) / 1000;
    let ang = Math.atan2(q.y - p.y, q.x - p.x) / DEG2RAD;
    // Surveyor bearing from north, clockwise
    const brg = (90 - ang + 360) % 360;
    const d = Math.floor(brg);
    const m = Math.round((brg - d) * 60);
    if (ang > 90 || ang < -90) ang += 180;
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const n = polarPoint(mid, 700, (Math.atan2(q.y - p.y, q.x - p.x) / DEG2RAD + (k === 0 ? 90 : -90)) * DEG2RAD);
    E.push(text('C-PROP-BNDY', n.x, n.y, `${len.toFixed(2)} m  ·  ${String(d).padStart(3, '0')}°${String(m).padStart(2, '0')}'`, 380, 'center', ang));
  });
  E.push(text('C-PROP-BNDY', 2400, 31700 + 500, 'B4', 380, 'left'), text('C-PROP-BNDY', 44900, 29300, 'B3', 380, 'left'), text('C-PROP-BNDY', 42500, 400, 'B2', 380, 'left'), text('C-PROP-BNDY', -900, 400, 'B1', 380, 'right'));
  E.push(text(A, 23000, 25200, 'PLOT 14 · 1,274 m²', 600, 'center', 0, true));

  // ---- Buildings -------------------------------------------------------------
  const house: Point2D[] = [{ x: 12000, y: 11000 }, { x: 26000, y: 11000 }, { x: 26000, y: 19000 }, { x: 20000, y: 19000 }, { x: 20000, y: 22000 }, { x: 12000, y: 22000 }];
  const garage = rect(27000, 11000, 33000, 17000);
  E.push(hatch('A-BLDG-PATT', [house], 'ANSI31', 70), hatch('A-BLDG-PATT', [garage], 'ANSI31', 70));
  E.push(pline('A-BLDG', house), pline('A-BLDG', garage));
  E.push(text(A, 16500, 16700, 'PROPOSED DWELLING', 520, 'center', 0, true), text(A, 16500, 15800, '2 storeys · FFL +13.85', 380));
  E.push(text(A, 30000, 14300, 'GARAGE', 480, 'center', 0, true), text(A, 30000, 13500, 'FFL +13.70', 360));

  // ---- Hard landscaping ------------------------------------------------------
  const terrace = rect(14000, 8000, 22000, 11000);
  const drive: Point2D[] = [{ x: 27000, y: 0 }, { x: 34000, y: 0 }, { x: 33000, y: 11000 }, { x: 27000, y: 11000 }];
  const path: Point2D[] = [{ x: 15000, y: 0 }, { x: 16400, y: 0 }, { x: 16400, y: 8000 }, { x: 15000, y: 8000 }];
  E.push(hatch('C-PAVE', [terrace], 'NET', 220, 45), pline(R, terrace));
  E.push(hatch('C-PAVE', [drive], 'AR-CONC', 30), pline(R, drive));
  E.push(hatch('C-PAVE', [path], 'NET', 160), pline(R, path));
  for (let k = 0; k < 2; k++) E.push(pline(R, rect(35000 + k * 2600, 1500, 37500 + k * 2600, 6500)));
  E.push(text(A, 18000, 9200, 'TERRACE · porcelain paving', 340), text(A, 30400, 5000, 'DRIVEWAY', 420, 'center', 0, true), text(A, 30400, 4300, 'permeable block paving', 320));
  E.push(text(A, 37600, 7000, '2 visitor spaces', 320));
  E.push(pline(R, [{ x: 2900, y: 24300 }, { x: 42600, y: 23700 }], false), pline(R, [{ x: 2900, y: 24600 }, { x: 42600, y: 24000 }], false));
  E.push(text(A, 35000, 24250, 'RETAINING WALL  h 0.6 m', 300, 'center', -0.87));

  // ---- Soft landscaping --------------------------------------------------------
  E.push(hatch('L-LAWN', [[{ x: 4000, y: 25200 }, { x: 42700, y: 24600 }, { x: 43400, y: 28000 }, { x: 4500, y: 30300 }]], 'GRASS', 90));
  E.push(hatch('L-LAWN', [rect(1500, 1500, 13000, 10000)], 'GRASS', 90));
  E.push(insert('L-PLNT', 'TREE-EXIST', 7000, 27600, 0, 3.4, 3.4), circle('L-PLNT', 7000, 27600, 5400, 'BYLAYER', 'DASHED'));
  E.push(text(A, 7000, 26300, 'EXISTING OAK — RETAIN', 340, 'center', 0, true), text(A, 7000, 25750, 'root protection area r 5.4 m', 280));
  for (const [x, y, s] of [[16500, 28400, 2.2], [23000, 28000, 1.9], [29500, 27600, 2.4], [36200, 27100, 2.1]] as const) E.push(insert('L-PLNT', 'TREE-NEW', x, y, 0, s, s));
  for (const [x, y, s] of [[3800, 4200, 2.2], [9000, 6200, 2.8], [38200, 11500, 2.3], [40600, 16500, 2.0]] as const) E.push(insert('L-PLNT', 'TREE-NEW', x, y, 0, s, s));
  // Hedge along the east boundary (scalloped)
  {
    const p = { x: 42000, y: 0 };
    const q = { x: 44500, y: 29000 };
    const L = Math.hypot(q.x - p.x, q.y - p.y);
    const ux = (q.x - p.x) / L;
    const uy = (q.y - p.y) / L;
    const ang = Math.atan2(uy, ux) / DEG2RAD;
    for (let s = 1500; s + 1200 < L - 1500; s += 1200) {
      const c = { x: p.x + ux * (s + 600) - uy * 900, y: p.y + uy * (s + 600) + ux * 900 };
      E.push(arc('L-PLNT', c.x, c.y, 600, ang, ang + 180));
    }
    E.push(text(A, 40700, 9000, 'NATIVE HEDGE', 320, 'center', ang));
  }

  // ---- Drainage ---------------------------------------------------------------
  const DR = 'C-SSWR';
  E.push(insert(DR, 'MH', 18500, 6500), insert(DR, 'MH', 18500, -5500));
  E.push(line(DR, 18500, 11000, 18500, 6950), line(DR, 18500, 6050, 18500, -5050));
  E.push(text(A, 19300, 6200, 'IC1  CL 12.74  IL 11.90', 300, 'left'), text(A, 19300, -4700, 'Ex. sewer MH  IL 10.85', 300, 'left'));
  E.push(text(DR, 18200, 3200, '100 Ø uPVC 1:60', 300, 'left', 90));
  E.push(circle(DR, 36500, 20500, 1500), line(DR, 26000, 18000, 35000, 20200));
  E.push(text(A, 38400, 20300, 'SOAKAWAY SW1', 320, 'left', 0, true), text(A, 38400, 19700, 'roof water', 280, 'left'));

  // ---- Spot levels -----------------------------------------------------------
  for (const [x, y, s] of [[1200, 600, '+12.32'], [41200, 700, '+12.41'], [30500, 900, '+12.48'], [22400, 7700, '+12.90'], [43300, 27600, '+15.18'], [3700, 30600, '+15.06'], [26500, 20500, '+14.10']] as const) {
    E.push(insert('C-LEVL', 'LEVEL', x, y), text('C-LEVL', x + 300, y + 150, s, 320, 'left'));
  }

  // ---- Setbacks & dimensions ---------------------------------------------------
  E.push(line('C-PROP-BNDY', 300, 6000, 41700, 6000, '#fca5a5', 'DASHED'), text(A, 23800, 5350, 'BUILDING LINE 6.0 m', 300));
  const D = 'C-DIMS';
  E.push(
    dimLinear(D, 12000, 22000, 26000, 22000, 19000, 23000, 'horizontal'),
    dimLinear(D, 13200, 0, 13200, 11000, 12600, 3000, 'vertical'),
  );

  // ---- North arrow, scale bar, legend, title -----------------------------------
  const nx = 52000;
  const ny = 27500;
  E.push(circle(A, nx, ny, 1600), pline(A, [{ x: nx, y: ny + 1900 }, { x: nx + 700, y: ny - 1100 }, { x: nx, y: ny - 500 }, { x: nx - 700, y: ny - 1100 }]));
  E.push(hatch(A, [[{ x: nx, y: ny + 1900 }, { x: nx + 700, y: ny - 1100 }, { x: nx, y: ny - 500 }]], 'SOLID', 1));
  E.push(text(A, nx, ny + 2300, 'N', 650, 'center', 0, true));
  for (let k = 0; k < 5; k++) {
    const x0 = 48000 + k * 2000;
    const cell = rect(x0, -10000, x0 + 2000, -9500);
    E.push(pline(A, cell));
    if (k % 2 === 0) E.push(hatch(A, [cell], 'SOLID', 1));
    E.push(text(A, x0, -10800, `${k * 2}`, 300));
  }
  E.push(text(A, 58000, -10800, '10 m', 300), text(A, 53000, -8900, 'SCALE 1:200 (A3)', 320));
  const lgx = 48000;
  let lgy = 21000;
  E.push(text(A, lgx, lgy + 900, 'LEGEND', 450, 'left', 0, true));
  const legend: Array<[string, (y: number) => CadEntity[]]> = [
    ['Property boundary', (y) => [line('C-PROP-BNDY', lgx, y, lgx + 2400, y)]],
    ['Existing contour 0.25 m', (y) => [line('C-TOPO', lgx, y, lgx + 2400, y)]],
    ['Existing contour 1.0 m', (y) => [line('C-TOPO-MAJR', lgx, y, lgx + 2400, y)]],
    ['Foul / surface water drain', (y) => [line('C-SSWR', lgx, y, lgx + 2400, y)]],
    ['Existing tree retained', (y) => [insert('L-PLNT', 'TREE-EXIST', lgx + 1200, y, 0, 0.6, 0.6)]],
    ['Proposed tree', (y) => [insert('L-PLNT', 'TREE-NEW', lgx + 1200, y, 0, 0.6, 0.6)]],
    ['Spot level', (y) => [insert('C-LEVL', 'LEVEL', lgx + 1200, y)]],
  ];
  for (const [label, sym] of legend) {
    lgy -= 1700;
    E.push(...sym(lgy), text(A, lgx + 3000, lgy - 160, label, 330, 'left'));
  }
  E.push(text(A, 22000, 34500, 'PLOT 14 · BIRCH LANE — SITE & LANDSCAPE PLAN', 900, 'center', 0, true));
  E.push(text(A, 22000, 33400, 'Synthetic Desk2D sample · levels in m above datum · dimensions in mm', 380));

  doc.entities = E;
  doc.camera = { x: 27000, y: 12000, zoom: 0.024 };
  doc.layouts[0].title = 'PLOT 14 — SITE & LANDSCAPE PLAN';
  doc.layouts[0].drawingNumber = 'C-101';
  doc.layouts[0].author = 'Desk2D Sample';
  doc.layouts[1].author = 'Desk2D Sample';
  return doc;
}

/** Count leaf entities after recursively expanding all block inserts. */
function countLeaves(doc: CadDocument): number {
  const memo = new Map<string, number>();
  const blockLeaves = (name: string): number => {
    if (memo.has(name)) return memo.get(name)!;
    const def = doc.blocks[name];
    let n = 0;
    for (const e of def?.entities ?? []) n += e.type === 'insert' ? blockLeaves(e.blockName) : 1;
    memo.set(name, n);
    return n;
  };
  let total = 0;
  for (const e of doc.entities) total += e.type === 'insert' ? blockLeaves(e.blockName) : 1;
  return total;
}

const arch = createResidencePlan();
const mech = createBearingHousing();
const stress = createStressCampus();
writeSample(arch, 'arch-residence');
writeSample(mech, 'mech-housing');
writeSample(stress, 'stress-campus');
writeSample(createMotorStarterSchematic(), 'elec-starter');
writeSample(createLaserNest(), 'sheet-nest');
writeSample(createSitePlan(), 'civil-site');
console.log(`stress-campus expanded leaf entities: ${countLeaves(stress).toLocaleString('en-US')}`);
