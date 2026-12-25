import { describe, expect, it } from 'vitest';
import {
  blockEntitiesInUcs,
  computeDimensionGeometry,
  type DimensionEntity,
  createBlankDocument,
  createRectangularArray,
  dialogPointFromWorld,
  dialogPointToWorld,
  dialogRotationToWorld,
  leaderTextPlacement,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type HatchEntity,
  type InsertEntity,
  type LeaderEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { runCadScript } from '@scripting/index';
import {
  computeCommandPreview,
  createPlaceBlockCommandState,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  TEXT_HEIGHT_STEP,
  TEXT_ROTATION_STEP,
  type ActiveCommandState,
} from './commandRunner';
import { pointStyleAfterHistoryStep } from './pointStyleCommand';
import { classifyActiveCommandCtrlZ } from './commandUndoGuard';
import { commandStepCommaRole } from './commandStepComma';

/**
 * tekst-i-drejet-ucs-01 (K3 of finde-fejl-20261225-0220, K2 of -0133, K1/K2 of -0319).
 *
 * Answer key measured in the AutoCAD LT 2027 console (acadltiso.dwt, synthetic drawings). Scenarios: r30 = UCS Z 30,
 * moved = UCS O 100,50, mr30 = both. Every number is world coordinates. Without a UCS every result is as before.
 */

const DEG = Math.PI / 180;
const TOL = 5;
type Ucs = CadDocument['ucs'];
const R30: Ucs = { origin: { x: 0, y: 0 }, rotation: 30 * DEG };
const MOVED: Ucs = { origin: { x: 100, y: 50 }, rotation: 0 };
const MR30: Ucs = { origin: { x: 100, y: 50 }, rotation: 30 * DEG };
const WORLD: Ucs = { origin: { x: 0, y: 0 }, rotation: 0 };

function docIn(ucs: Ucs): CadDocument {
  const doc = createBlankDocument();
  doc.ucs = { origin: { ...ucs.origin }, rotation: ucs.rotation };
  return doc;
}
const shift = (p: Point2D, ucs: Ucs): Point2D => ({ x: p.x + ucs.origin.x, y: p.y + ucs.origin.y });

type Step = string | Point2D;
interface Run {
  doc: CadDocument;
  state: ActiveCommandState | null;
  previews: CadEntity[][];
  logs: string[];
  undoSteps: number;
}
function run(doc: CadDocument, name: string | ActiveCommandState, steps: Step[], selection = new Set<string>()): Run {
  const logs: string[] = [];
  let undoSteps = 0;
  let state: ActiveCommandState | null;
  if (typeof name === 'string') {
    const st = startCommand(name, doc, selection);
    state = st.nextState;
    if (st.docPatch) doc = st.docPatch(doc);
    logs.push(...(st.logs ?? []));
  } else state = name;
  const previews: CadEntity[][] = [];
  for (const step of steps) {
    if (!state) break;
    if (typeof step !== 'string') previews.push(computeCommandPreview(state, step, doc).entities);
    const res = typeof step === 'string' ? handleCommandInput(state, step, doc, null, TOL) : handleCommandPoint(state, step, doc, TOL);
    if (res.docPatch) doc = res.docPatch(doc);
    if (res.pushUndo) undoSteps++;
    logs.push(...(res.logs ?? []));
    state = res.nextState;
  }
  return { doc, state, previews, logs, undoSteps };
}
const added = (before: CadDocument, after: CadDocument) => after.entities.slice(before.entities.length);
const last = <T extends CadEntity>(doc: CadDocument) => doc.entities.at(-1) as T;
const near = (p: Point2D, q: Point2D, digits = 3) => {
  expect(p.x).toBeCloseTo(q.x, digits);
  expect(p.y).toBeCloseTo(q.y, digits);
};
const degOf = (rad: number) => ((((rad / DEG) % 360) + 360) % 360);

describe('TEXT in a rotated UCS (K3 of 0220, card tekst-hoejde-foerst)', () => {
  it('TEXT 10,10 5 0 TXT0 in UCS 30 → point (3.6603, 13.6603), rotation 30° (was 0°)', () => {
    const out = run(docIn(R30), 'TEXT', ['10,10', '5', '0', 'TXT0']);
    const t = last<TextEntity>(out.doc);
    expect(t.text).toBe('TXT0');
    expect(t.height).toBe(5);
    near(t.position, { x: 3.66025, y: 13.66025 });
    expect(degOf(t.rotation)).toBeCloseTo(30, 6);
  });

  it('a typed rotation counts from the UCS X axis: 15 → 45°', () => {
    const t = last<TextEntity>(run(docIn(R30), 'TEXT', ['10,20', '5', '15', 'TXT15']).doc);
    expect(degOf(t.rotation)).toBeCloseTo(45, 6);
  });

  it('asks height, then rotation; Enter keeps both proposals (height of the drawing, 0° in the UCS)', () => {
    const doc = docIn(R30);
    const s1 = run(doc, 'TEXT', ['10,10']);
    expect(s1.state?.prompt).toBe(`TEXT Specify height <${doc.settings.textHeight}>:`);
    const s2 = run(doc, 'TEXT', ['10,10', '']);
    expect(s2.state?.prompt).toBe('TEXT Specify rotation angle of text <0>:');
    const t = last<TextEntity>(run(doc, 'TEXT', ['10,10', '', '', 'Hi']).doc);
    expect(t.height).toBe(doc.settings.textHeight);
    expect(degOf(t.rotation)).toBeCloseTo(30, 6);
  });

  it('text typed at the height question is the text at once (no slower everyday use)', () => {
    const t = last<TextEntity>(run(docIn(R30), 'TEXT', ['10,10', 'Hello world']).doc);
    expect(t.text).toBe('Hello world');
    expect(degOf(t.rotation)).toBeCloseTo(30, 6);
  });

  it('mouse: a click at the height and rotation questions gives the distance and the angle in the UCS', () => {
    const doc = docIn(R30);
    const start = { x: 0, y: 0 };
    // height 8 along any direction; rotation: a click 45° from the UCS X axis = 75° world
    const out = run(doc, 'TEXT', [start, { x: 8, y: 0 }, { x: Math.cos(75 * DEG) * 20, y: Math.sin(75 * DEG) * 20 }, 'Click']);
    const t = last<TextEntity>(out.doc);
    expect(t.height).toBeCloseTo(8, 9);
    expect(degOf(t.rotation)).toBeCloseTo(75, 6);
  });

  it('a height of 0 is refused with a clear message, the question stays', () => {
    const out = run(docIn(WORLD), 'TEXT', ['10,10', '0']);
    expect(out.logs.join('\n')).toContain('TEXT: The height must be greater than 0.');
    expect(out.state?.step).toBe(2);
  });

  it('moved UCS: (110, 60) at 0°; mr30: (103.6603, 63.6603) at 30°', () => {
    const a = last<TextEntity>(run(docIn(MOVED), 'TEXT', ['10,10', '5', '0', 'A']).doc);
    near(a.position, { x: 110, y: 60 });
    expect(a.rotation).toBe(0);
    const b = last<TextEntity>(run(docIn(MR30), 'TEXT', ['10,10', '5', '0', 'B']).doc);
    near(b.position, { x: 103.66025, y: 63.66025 });
    expect(degOf(b.rotation)).toBeCloseTo(30, 6);
  });

  it('World: unchanged — 0°, typed rotation as typed, one undo step', () => {
    const out = run(docIn(WORLD), 'TEXT', ['10,10', '5', '20', 'W']);
    const t = last<TextEntity>(out.doc);
    near(t.position, { x: 10, y: 10 });
    expect(degOf(t.rotation)).toBeCloseTo(20, 9);
    expect(out.undoSteps).toBe(1);
  });

  it('scripts keep working: TEXT pt h rot text, TEXT pt "text", TEXT pt number before the next command', () => {
    const doc = docIn(WORLD);
    const res = runCadScript('TEXT 0,0 5 0 Hello World\nTEXT 10,10 "Part A"\nTEXT 20,20 2500\nLINE 0,0 10,0\n\n', doc);
    const texts = res.doc.entities.filter((e): e is TextEntity => e.type === 'text');
    expect(texts.map((t) => t.text)).toEqual(['Hello World', 'Part A', '2500']);
    expect(texts[0].height).toBe(5);
    expect(res.doc.entities.some((e) => e.type === 'line')).toBe(true);
    const lisp = runCadScript('(command "TEXT" "30,30" 5 0 "Lisp four")\n(command "TEXT" "40,40" "Lisp two")\n', docIn(R30));
    const lt = lisp.doc.entities.filter((e): e is TextEntity => e.type === 'text');
    expect(lt.map((t) => t.text)).toEqual(['Lisp four', 'Lisp two']);
    expect(degOf(lt[0].rotation)).toBeCloseTo(30, 6);
  });
});

describe('RECTANG follows the UCS (K1 of 0319, #176)', () => {
  const RECT_AT = [
    { x: 866.0254, y: 500 },
    { x: 952.6279, y: 550 },
    { x: 922.6279, y: 601.9615 },
    { x: 836.0254, y: 551.9615 },
  ];
  it('RECTANG 1000,0 @100,60 in UCS 30 → 100×60 turned 30° (was 56.603 × 101.962 along the world axes)', () => {
    const out = run(docIn(R30), 'RECTANG', ['1000,0', '@100,60']);
    const v = last<PolylineEntity>(out.doc).vertices;
    v.forEach((p, i) => near(p, RECT_AT[i]));
  });

  it('two corners (0,0 → 100,60 in UCS): 100×60 turned 30°, and the mouse preview shows the same', () => {
    const doc = docIn(R30);
    const a = { x: 0, y: 0 };
    const b = { x: 100 * Math.cos(30 * DEG) - 60 * Math.sin(30 * DEG), y: 100 * Math.sin(30 * DEG) + 60 * Math.cos(30 * DEG) };
    const out = run(doc, 'RECTANG', [a, b]);
    const v = last<PolylineEntity>(out.doc).vertices;
    expect(Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y)).toBeCloseTo(100, 6);
    expect(Math.hypot(v[2].x - v[1].x, v[2].y - v[1].y)).toBeCloseTo(60, 6);
    expect(Math.atan2(v[1].y - v[0].y, v[1].x - v[0].x) / DEG).toBeCloseTo(30, 6);
    const ghost = out.previews.at(-1)!.find((e) => e.type === 'polyline') as PolylineEntity;
    ghost.vertices.forEach((p, i) => near(p, v[i], 6));
  });

  it('typed corners 1000,200 1100,260 → 100×60 turned 30° from (766.0254, 673.2051)', () => {
    const v = last<PolylineEntity>(run(docIn(R30), 'RECTANG', ['1000,200', '1100,260']).doc).vertices;
    near(v[0], { x: 766.0254, y: 673.2051 });
    expect(Math.atan2(v[1].y - v[0].y, v[1].x - v[0].x) / DEG).toBeCloseTo(30, 6);
  });

  it('RECTANG D 100 60 → right size and turned 30° from (666.0254, 846.4102)', () => {
    const v = last<PolylineEntity>(run(docIn(R30), 'RECTANG', ['1000,400', 'D', '100', '60']).doc).vertices;
    near(v[0], { x: 666.0254, y: 846.4102 });
    expect(Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y)).toBeCloseTo(100, 6);
    expect(Math.atan2(v[1].y - v[0].y, v[1].x - v[0].x) / DEG).toBeCloseTo(30, 6);
  });

  it('moved and World: along the axes, from (1100, 50) and (1000, 0)', () => {
    const m = last<PolylineEntity>(run(docIn(MOVED), 'RECTANG', ['1000,0', '@100,60']).doc).vertices;
    near(m[0], { x: 1100, y: 50 });
    near(m[2], { x: 1200, y: 110 });
    const w = last<PolylineEntity>(run(docIn(WORLD), 'RECTANG', ['1000,0', '@100,60']).doc).vertices;
    expect(w.map((p) => [p.x, p.y])).toEqual([[1000, 0], [1100, 0], [1100, 60], [1000, 60]]);
  });

  it('mr30: RECTANG @100,60 from (966.0254, 550)', () => {
    const v = last<PolylineEntity>(run(docIn(MR30), 'RECTANG', ['1000,0', '@100,60']).doc).vertices;
    near(v[0], shift(RECT_AT[0], MR30));
    near(v[2], shift(RECT_AT[2], MR30));
  });
});

describe('Other drawing commands in UCS 30 (K2 of 0319)', () => {
  it('POLYGON 4 1000,800 I 50: edges along the UCS axes', () => {
    const v = last<PolylineEntity>(run(docIn(R30), 'POLYGON', ['4', '1000,800', 'I', '50']).doc).vertices;
    const edge = Math.atan2(v[1].y - v[0].y, v[1].x - v[0].x) / DEG;
    expect(((edge % 90) + 90) % 90).toBeCloseTo(30, 6);
  });

  it('POLYGON 6 0,60 I 10: first corner (-38.6603, 56.9615)', () => {
    const v = last<PolylineEntity>(run(docIn(R30), 'POLYGON', ['6', '0,60', 'I', '10']).doc).vertices;
    expect(v.some((p) => Math.hypot(p.x + 38.6603, p.y - 56.9615) < 1e-3)).toBe(true);
  });

  it('XLINE H / V: directions (0.866, 0.5) and (-0.5, 0.866)', () => {
    const h = last<CadEntity & { dir: Point2D }>(run(docIn(R30), 'XLINE', ['H', '1000,600']).doc);
    near(h.dir, { x: Math.cos(30 * DEG), y: 0.5 }, 6);
    const v = last<CadEntity & { dir: Point2D }>(run(docIn(R30), 'XLINE', ['V', '1000,700']).doc);
    expect(Math.abs(v.dir.x * Math.cos(30 * DEG) + v.dir.y * 0.5)).toBeLessThan(1e-9);
  });

  it('HATCH ANSI31 inside a rectangle: the pattern turns with the UCS (lines at 75° = 45° + 30°); World as before', () => {
    // The ANSI31 lines are at 45° in the pattern itself; the hatch angle is the turn of the pattern.
    for (const [ucs, want] of [[R30, 30], [WORLD, 0]] as const) {
      let doc = docIn(ucs);
      doc.settings = { ...doc.settings, hatchAngle: 0 };
      doc = run(doc, 'RECTANG', ['0,0', '40,20']).doc;
      const inside = dialogPointToWorld({ x: 20, y: 10 }, doc.ucs);
      const out = run(doc, 'HATCH', [inside, '']);
      const h = out.doc.entities.find((e): e is HatchEntity => e.type === 'hatch');
      expect(h, `hatch in ${want}`).toBeTruthy();
      expect(h!.angle).toBeCloseTo(want, 9);
    }
  });

  it('LINE 200,0 @50<45 → 75° in the world; LINE 400,0 *400,0 → world (400, 0)', () => {
    const a = run(docIn(R30), 'LINE', ['200,0', '@50<45', '']).doc;
    const l = a.entities.at(-1) as CadEntity & { p1: Point2D; p2: Point2D };
    near(l.p1, { x: 173.2051, y: 100 });
    near(l.p2, { x: 186.146, y: 148.2963 });
    const b = run(docIn(R30), 'LINE', ['400,0', '*400,0', '']).doc;
    const m = b.entities.at(-1) as CadEntity & { p1: Point2D; p2: Point2D };
    near(m.p1, { x: 346.4102, y: 200 });
    near(m.p2, { x: 400, y: 0 });
  });

  it('ARC 1000,900 1010,910 1020,900 → centre (424.6857, 1284.4229), 30° → 210°', () => {
    const arc = last<CadEntity & { center: Point2D; radius: number; startAngle: number; endAngle: number }>(
      run(docIn(R30), 'ARC', ['1000,900', '1010,910', '1020,900']).doc,
    );
    near(arc.center, { x: 424.6857, y: 1284.4229 });
    expect(arc.radius).toBeCloseTo(10, 6);
    const ends = [degOf(arc.startAngle), degOf(arc.endAngle)].sort((x, y) => x - y);
    expect(ends[0]).toBeCloseTo(30, 4);
    expect(ends[1]).toBeCloseTo(210, 4);
  });

  it('ELLIPSE 50,80 70,80 5 (centre first): centre (3.3013, 94.282), major axis at 30°, ratio 0.25', () => {
    const e = last<CadEntity & { center: Point2D; rx: number; ry: number; rotation: number }>(run(docIn(R30), 'ELLIPSE', ['50,80', '70,80', '5']).doc);
    near(e.center, { x: 3.3013, y: 94.282 });
    expect(degOf(e.rotation)).toBeCloseTo(30, 6);
    expect(e.ry / e.rx).toBeCloseTo(0.25, 9);
  });

  it('ARC centre, start, angle 90 (CSA): 30° → 120°, as ARC C … A 90 in the answer key', () => {
    const a = last<CadEntity & { startAngle: number; endAngle: number; radius: number }>(run(docIn(R30), 'ARC', ['CSA', '1000,1000', '1010,1000', '90']).doc);
    expect(a.radius).toBeCloseTo(10, 6);
    expect(degOf(a.startAngle)).toBeCloseTo(30, 4);
    expect(degOf(a.endAngle)).toBeCloseTo(120, 4);
  });

  it('DIMLINEAR with an edited text in UCS 30 and in the moved UCS: measures 100 along the UCS X axis, shows the text, text at 30°', () => {
    for (const ucs of [R30, MR30, MOVED]) {
      const out = run(docIn(ucs), 'DIMLINEAR', ['1000,1000', '1100,1000', '1050,1090']);
      const d = { ...(last<DimensionEntity>(out.doc)), textOverride: 'ABC' } as DimensionEntity;
      const g = computeDimensionGeometry(d, out.doc);
      expect(g.value).toBeCloseTo(100, 6);
      expect(g.label).toBe('ABC');
      const want = ucs.rotation / DEG;
      expect(Math.min(Math.abs(degOf(g.textAngle) - want), Math.abs(degOf(g.textAngle) - want - 180) % 360)).toBeLessThan(1e-6);
    }
  });

  it('PLACEBLOCK (INSERT on canvas): rotation 30°, typed 20 → 50°, the ghost shows the same', () => {
    const doc = docIn(R30);
    doc.blocks = { ...doc.blocks, B1: { name: 'B1', basePoint: { x: 0, y: 0 }, entities: [] } as never };
    const pos = dialogPointToWorld({ x: 50, y: 50 }, doc.ucs);
    const out = run(doc, createPlaceBlockCommandState('B1'), [pos]);
    const ins = out.doc.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    near(ins.position, { x: 18.3013, y: 68.3013 });
    expect(degOf(ins.rotation)).toBeCloseTo(30, 6);
    const ghost = out.previews[0].find((e): e is InsertEntity => e.type === 'insert');
    if (ghost) expect(degOf(ghost.rotation)).toBeCloseTo(30, 6);
    expect(degOf(dialogRotationToWorld(20, doc.ucs))).toBeCloseTo(50, 9);
  });

  it('dialogs (MTEXT, INSERT, BLOCK): positions shown and typed in UCS coordinates', () => {
    const w = dialogPointToWorld({ x: 50, y: 50 }, MR30);
    near(w, { x: 118.3013, y: 118.3013 });
    near(dialogPointFromWorld(w, MR30), { x: 50, y: 50 }, 9);
    near(dialogPointToWorld({ x: 7, y: 9 }, WORLD), { x: 7, y: 9 }, 12);
  });

  it('BLOCK in UCS 30: the definition holds a UCS-X line along its own X axis (0,0 → 10,0)', () => {
    const doc = docIn(R30);
    const p2 = dialogPointToWorld({ x: 10, y: 0 }, doc.ucs);
    const line = { id: 'L', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2 } as CadEntity;
    const [def] = blockEntitiesInUcs([line], { x: 0, y: 0 }, doc.ucs) as Array<CadEntity & { p2: Point2D }>;
    near(def.p2, { x: 10, y: 0 }, 9);
    expect(blockEntitiesInUcs([line], { x: 0, y: 0 }, WORLD)[0]).toBe(line);
  });

  it('ARRAYRECT 3 columns of 20 and 2 rows of 10: columns along (0.866, 0.5), rows along (-0.5, 0.866)', () => {
    const src = { id: 'P', type: 'point', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 0, y: 0 } } as CadEntity;
    const copies = createRectangularArray([src], 2, 3, 10, 20, 30 * DEG) as Array<CadEntity & { position: Point2D }>;
    near(copies[0].position, { x: 17.3205, y: 10 });
    near(copies[2].position, { x: -5, y: 8.6603 });
    const world = createRectangularArray([src], 2, 3, 10, 20) as Array<CadEntity & { position: Point2D }>;
    expect(world.map((c) => [c.position.x, c.position.y])).toEqual([[20, 0], [40, 0], [0, 10], [20, 10], [40, 10]]);
  });

  it('LEADER: the text runs along the UCS X axis (0.866, 0.5); a World leader is unchanged', () => {
    const doc = docIn(R30);
    const out = run(doc, 'LEADER', ['0,-10', '20,-20', '', 'NOTE']);
    const l = out.doc.entities.find((e): e is LeaderEntity => e.type === 'leader');
    expect(l).toBeTruthy();
    near(l!.points[0], { x: 5, y: -8.6603 });
    expect(degOf(l!.textRotation ?? 0)).toBeCloseTo(30, 6);
    expect(leaderTextPlacement(l!)?.rotation).toBeCloseTo(30 * DEG, 9);
    const w = run(docIn(WORLD), 'LEADER', ['0,-10', '20,-20', '', 'NOTE']).doc.entities.find((e): e is LeaderEntity => e.type === 'leader')!;
    expect(w.textRotation).toBeUndefined();
  });
});

describe('UCS options and PDMODE/PDSIZE on the command line (K2 of 0133)', () => {
  it('UCS Z 30 turns the UCS (as UCS A 30 did); a second Z 30 adds up to 60; P goes back', () => {
    let doc = run(docIn(WORLD), 'UCS', ['Z', '30']).doc;
    expect(doc.ucs.rotation / DEG).toBeCloseTo(30, 9);
    doc = run(doc, 'UCS', ['Z', '30']).doc;
    expect(doc.ucs.rotation / DEG).toBeCloseTo(60, 9);
    doc = run(doc, 'UCS', ['P']).doc;
    expect(doc.ucs.rotation / DEG).toBeCloseTo(30, 9);
    doc = run(doc, 'UCS', ['P']).doc;
    expect(doc.ucs.rotation).toBe(0);
    const none = run(doc, 'UCS', ['P']);
    expect(none.logs.join('\n')).toContain('UCS: There is no previous UCS.');
  });

  it('UCS O 100,50 moves the origin and keeps the rotation; UCS W goes back to World', () => {
    let doc = run(docIn(WORLD), 'UCS', ['O', '100,50']).doc;
    expect(doc.ucs.origin).toEqual({ x: 100, y: 50 });
    doc = run(doc, 'UCS', ['Z', '30']).doc;
    expect(doc.ucs.origin).toEqual({ x: 100, y: 50 });
    expect(doc.ucs.rotation / DEG).toBeCloseTo(30, 9);
    // As in AutoCAD LT, a typed origin is in the current UCS: 10,0 along the turned X axis
    doc = run(doc, 'UCS', ['O', '10,0']).doc;
    near(doc.ucs.origin, { x: 100 + 10 * Math.cos(30 * DEG), y: 55 }, 9);
    expect(doc.ucs.rotation / DEG).toBeCloseTo(30, 9);
    doc = run(doc, 'UCS', ['W']).doc;
    expect(doc.ucs).toEqual({ origin: { x: 0, y: 0 }, rotation: 0 });
  });

  it('a 3D option (X, Y, ZA, 3) gives a clear message and the question stays', () => {
    for (const opt of ['X', 'Y', 'ZA', '3']) {
      const out = run(docIn(WORLD), 'UCS', [opt]);
      expect(out.logs.join('\n')).toContain(`UCS: "${opt}" is not available, because Desk2D draws in 2D.`);
      expect(out.state?.name).toBe('UCS');
      expect(out.doc.ucs.rotation).toBe(0);
    }
  });

  it('PDMODE 3 and PDSIZE 2 set the same numbers as Units & Styles, each as one undo step', () => {
    const a = run(docIn(WORLD), 'PDMODE', ['3']);
    expect(a.doc.settings.pdmode).toBe(3);
    expect(a.undoSteps).toBe(1);
    const b = run(a.doc, 'PDSIZE', ['-5']);
    expect(b.doc.settings.pdsize).toBe(-5);
    expect(b.undoSteps).toBe(1);
    const bad = run(docIn(WORLD), 'PDMODE', ['7.5']);
    expect(bad.doc.settings.pdmode).toBe(docIn(WORLD).settings.pdmode);
    expect(bad.logs.join('\n')).toContain('PDMODE: Type a whole number from 0 to 100');
  });
});

describe('PDMODE and PDSIZE undo', () => {
  it('one Ctrl+Z gives the previous point style back and Ctrl+Y the new one; a drawing step keeps the current style', () => {
    const before = docIn(WORLD);
    const after = run(before, 'PDMODE', ['3']).doc;
    // Undo: the step before PDMODE 3 is `before` (same drawing objects, other settings)
    expect(pointStyleAfterHistoryStep(after, before, after.settings).pdmode).toBe(before.settings.pdmode);
    // Redo: back to 3
    expect(pointStyleAfterHistoryStep(before, after, before.settings).pdmode).toBe(3);
    // A step that also changed the drawing leaves the current settings alone (granular undo, as before)
    const drawn = run(after, 'LINE', ['0,0', '10,0', '']).doc;
    expect(pointStyleAfterHistoryStep(drawn, before, drawn.settings)).toBe(drawn.settings);
  });
});

describe('A rotated or moved UCS is saved and read in DXF and DWG', () => {
  for (const [name, ucs] of [['r30', R30], ['moved', MOVED], ['mr30', MR30]] as const) {
    it(`${name}: DXF and DWG round trip keep origin and rotation`, async () => {
      const doc = docIn(ucs);
      const dxf = parseDxf(writeDxf(doc), 'u.dxf');
      const dwg = (await parseDwg(writeDwgR2000(doc), 'u.dwg')).doc;
      for (const back of [dxf, dwg]) {
        near(back.ucs.origin, ucs.origin, 9);
        expect(back.ucs.rotation).toBeCloseTo(ucs.rotation, 9);
      }
    });
  }

  it('the DXF header holds $UCSORG/$UCSXDIR/$UCSYDIR only when the UCS is not World', () => {
    const lines = writeDxf(docIn(MR30)).split(/\r?\n/).map((l) => l.trim());
    const at = (name: string) => lines.indexOf(name);
    expect(at('$UCSORG')).toBeGreaterThan(0);
    expect(lines.slice(at('$UCSORG') + 1, at('$UCSORG') + 5).map(Number)).toEqual([10, 100, 20, 50]);
    expect(Number(lines[at('$UCSXDIR') + 2])).toBeCloseTo(Math.cos(30 * DEG), 6);
    expect(Number(lines[at('$UCSYDIR') + 2])).toBeCloseTo(-0.5, 9);
    const w = writeDxf(docIn(WORLD));
    expect(w).not.toContain('$UCSORG');
  });
});

describe('World (0°) does not change', () => {
  it('RECTANG, POLYGON, XLINE, TEXT, LINE give the world results', () => {
    const doc = docIn(WORLD);
    expect(last<PolylineEntity>(run(doc, 'RECTANG', ['0,0', '40,20']).doc).vertices.map((p) => [p.x, p.y])).toEqual([[0, 0], [40, 0], [40, 20], [0, 20]]);
    const x = last<CadEntity & { dir: Point2D }>(run(doc, 'XLINE', ['H', '1000,600']).doc);
    expect(x.dir).toEqual({ x: 1, y: 0 });
    const t = last<TextEntity>(run(doc, 'TEXT', ['10,10', 'abc']).doc);
    expect(t.rotation).toBe(0);
    const l = run(doc, 'LINE', ['200,0', '@50<45', '']).doc.entities.at(-1) as CadEntity & { p2: Point2D };
    near(l.p2, { x: 235.3553, y: 35.3553 });
    expect(added(doc, run(doc, 'POLYGON', ['4', '0,0', 'I', '50']).doc)).toHaveLength(1);
  });
});

describe('UCS together with what came from udvikling (tekst-i-drejet-ucs-02)', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';
  /** A drawing in UCS mr30 with PDMODE 3, PDSIZE 5, DIMLAYER, a point, a dimension drawn in the UCS and a turned picture. */
  function mixed(): CadDocument {
    const doc = docIn(MR30);
    doc.settings = { ...doc.settings, pdmode: 3, pdsize: 5, dimLayer: 'MAAL10' };
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'MAAL10' }];
    let d = run(doc, 'POINT', ['10,10']).doc;
    d = run(d, 'DIMLINEAR', ['0,0', '100,0', '50,-20']).doc;
    d.entities.push({ ...makeBaseProps(d), id: 'img', type: 'image', layer: '0', name: 'scan.png', position: { x: 300, y: 0 },
      width: 100, height: 50, rotation: 30 * DEG, opacity: 1, dataUrl: PNG } as unknown as CadEntity);
    return d;
  }

  it('-ARRAY on the command line makes rows and columns along the UCS axes', () => {
    let doc = run(docIn(MR30), 'CIRCLE', ['0,0', '5']).doc;
    const before = doc.entities.length;
    doc = run(doc, '-ARRAY', ['L', '', 'R', '2', '3', '40', '60']).doc;
    const centers = doc.entities.slice(before - 1).filter((e) => e.type === 'circle').map((e) => (e as CadEntity & { center: Point2D }).center);
    expect(centers).toHaveLength(6);
    // Column 2, row 1 lies 120 along the UCS X axis from the first circle, which was typed at the UCS origin.
    expect(centers.some((c) => Math.abs(c.x - (100 + 120 * Math.cos(30 * DEG))) < 1e-6 && Math.abs(c.y - (50 + 120 * Math.sin(30 * DEG))) < 1e-6)).toBe(true);
    expect(centers.some((c) => Math.abs(c.x - (100 - 40 * Math.sin(30 * DEG))) < 1e-6 && Math.abs(c.y - (50 + 40 * Math.cos(30 * DEG))) < 1e-6)).toBe(true);
  });

  it('a dimension drawn in the UCS goes on the DIMLAYER layer and keeps the UCS measurement', () => {
    const d = mixed();
    const dim = d.entities.find((e) => e.type === 'dimension') as DimensionEntity;
    expect(dim.layer).toBe('MAAL10');
    expect(computeDimensionGeometry(dim, d).value).toBeCloseTo(100, 9);
  });

  it('DXF keeps UCS, PDMODE, PDSIZE, DIMLAYER and the turned picture; DWG keeps all but the picture', async () => {
    const doc = mixed();
    const dxfText = writeDxf(doc);
    const dxf = parseDxf(dxfText, 'mixed.dxf');
    expect(dxf.ucs?.rotation).toBeCloseTo(30 * DEG, 9);
    near(dxf.ucs!.origin, MR30.origin);
    expect([dxf.settings.pdmode, dxf.settings.pdsize, dxf.settings.dimLayer]).toEqual([3, 5, 'MAAL10']);
    const img = dxf.entities.find((e) => e.type === 'image') as CadEntity & { position: Point2D; rotation: number };
    near(img.position, { x: 300, y: 0 });
    expect(img.rotation).toBeCloseTo(30 * DEG, 9);
    // Unique handles, read as code/value pairs; the root dictionary holds both the variables and the pictures.
    const lines = dxfText.split(/\r?\n/).map((l) => l.trim());
    const handles: string[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) if (lines[i] === '5' && lines[i + 1]) handles.push(lines[i + 1]);
    expect(lines).toEqual(expect.arrayContaining(['AcDbVariableDictionary', 'ACAD_IMAGE_DICT', 'DICTIONARYVAR', 'IMAGEDEF']));
    expect(new Set(handles).size).toBe(handles.length);
    const dwg = (await parseDwg(writeDwgR2000(doc), 'mixed.dwg')).doc;
    expect(dwg.ucs?.rotation).toBeCloseTo(30 * DEG, 9);
    near(dwg.ucs!.origin, MR30.origin);
    expect([dwg.settings.pdmode, dwg.settings.pdsize, dwg.settings.dimLayer]).toEqual([3, 5, 'MAAL10']);
    expect(dwg.entities.some((e) => e.type === 'dimension' && e.layer === 'MAAL10')).toBe(true);
  });
});

describe('Ctrl+Z inside the new prompts (udvikling f5d0ca754 with tekst-i-drejet-ucs)', () => {
  it('Ctrl+Z at a PDMODE, PDSIZE, UCS or TEXT question only closes it and never undoes earlier drawing', () => {
    const doc = docIn(R30);
    for (const name of ['PDMODE', 'PDSIZE', 'UCS']) {
      const s = startCommand(name, doc, new Set()).nextState!;
      expect([name, classifyActiveCommandCtrlZ(s)]).toEqual([name, 'cancel_only']);
    }
    const ucsZ = handleCommandInput(startCommand('UCS', doc, new Set()).nextState!, 'Z', doc, { x: 0, y: 0 }, 1).nextState!;
    expect(classifyActiveCommandCtrlZ(ucsZ)).toBe('cancel_only');
    let t = startCommand('TEXT', doc, new Set()).nextState!;
    t = handleCommandPoint(t, { x: 10, y: 10 }, doc, 1).nextState!;
    expect(t.step).toBe(TEXT_HEIGHT_STEP);
    expect(classifyActiveCommandCtrlZ(t)).toBe('cancel_only');
    t = handleCommandInput(t, '', doc, { x: 0, y: 0 }, 1).nextState!;
    expect(t.step).toBe(TEXT_ROTATION_STEP);
    expect(classifyActiveCommandCtrlZ(t)).toBe('cancel_only');
  });
});

describe('Comma on the command line in the new prompts (udvikling f681fbd58 with tekst-i-drejet-ucs)', () => {
  it('TEXT height and rotation take one number or a click; UCS Z, PDMODE and PDSIZE take only one number', () => {
    const doc = docIn(WORLD);
    let t = startCommand('TEXT', doc, new Set()).nextState!;
    t = handleCommandPoint(t, { x: 0, y: 0 }, doc, 1).nextState!;
    expect(commandStepCommaRole(t)).toBe('number-or-point');
    t = handleCommandInput(t, '', doc, { x: 0, y: 0 }, 1).nextState!;
    expect(commandStepCommaRole(t)).toBe('number-or-point');
    const z = handleCommandInput(startCommand('UCS', doc, new Set()).nextState!, 'Z', doc, { x: 0, y: 0 }, 1).nextState!;
    expect(commandStepCommaRole(z)).toBe('number-only');
    for (const n of ['PDMODE', 'PDSIZE']) expect(commandStepCommaRole(startCommand(n, doc, new Set()).nextState!)).toBe('number-only');
  });
});
