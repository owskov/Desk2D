import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import {
  computeCommandPreview,
  createPlaceBlockCommandState,
  cursorValueKind,
  handleCommandInput,
  handleCommandPoint,
  isPickingRotationReference,
  isRotateAngleStep,
  scaleFactorFromDrag,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { resolveCursorEntry } from './cursorEntry';

// scale-dyn-faktor-01: a number typed in the field at the cursor (Dynamic Input) must give exactly what the same number
// gives on the command line. SCALE read "2" as a point 2 units away and scaled by 2/100 = 0.020x.
//
// Every prompt in the engine that asks for a number is listed below. The source scan at the end fails when a new one
// appears, so a new step cannot be forgotten: add a row with a flow that reaches it.

type Act = ['p', number, number] | ['i', string];
type Kind = 'factor' | 'angle' | 'width' | 'count' | 'length' | 'point' | 'rect' | 'none';
interface Row {
  /** The prompt as written in the source; `*` stands for a `${…}` part. */
  prompt: string;
  /** What a typed number means in this step. `none`: there is no field at the cursor (no base point). */
  kind: Kind;
  start?: string | ((doc: CadDocument, ids: Ids) => ActiveCommandState);
  select?: 'rect' | 'line' | 'arc';
  flow?: Act[];
  /** Typed into the angle field (ROTATE has its own degree editor). */
  field?: 'ang';
  /** Why the row has no flow. */
  untested?: string;
}
interface Ids { rect: string; line: string; arc: string }

const P = (x: number, y: number): Act => ['p', x, y];
const I = (t: string): Act => ['i', t];

function startIsoEllipse(doc: CadDocument) {
  doc.settings.isometricSnap = true;
  return startCommand('ELLIPSE', doc, new Set()).nextState!;
}

const rows: Row[] = [
  // Factor, angle, width and count steps. The field takes the bare number.
  { prompt: 'SCALE Specify scale factor or [Copy/Reference]:', kind: 'factor', start: 'SCALE', select: 'rect', flow: [P(0, 0)] },
  { prompt: 'SCALE (Copy) Specify scale factor or [Reference]:', kind: 'factor', start: 'SCALE', select: 'rect', flow: [P(0, 0), I('C')] },
  { prompt: 'ROTATE Specify rotation angle or [Copy/Reference]:', kind: 'angle', start: 'ROTATE', select: 'rect', flow: [P(0, 0)], field: 'ang' },
  { prompt: 'ROTATE (Copy) Specify rotation angle or [Reference]:', kind: 'angle', start: 'ROTATE', select: 'rect', flow: [P(0, 0), I('C')], field: 'ang' },
  { prompt: 'ROTATE 2/2 · Ref *° · Click direction or type absolute angle + Enter', kind: 'angle', start: 'ROTATE', select: 'rect', flow: [P(0, 0), I('R'), I('10')], field: 'ang' },
  { prompt: 'ROTATE 1/2 · Pick second reference point or type degrees + Enter', kind: 'none', start: 'ROTATE', select: 'rect', flow: [P(0, 0), I('R'), P(5, 5)] },
  { prompt: 'RECTANG Specify rotation angle (degrees):', kind: 'angle', start: 'RECTANG', flow: [P(0, 0), I('R')] },
  { prompt: 'MLINE Enter wall width (scale):', kind: 'width', start: 'MLINE', flow: [P(0, 0), I('W')] },
  { prompt: 'SLOT: Enter slot width:', kind: 'width', start: 'SLOT', flow: [P(0, 0), I('W')] },
  { prompt: 'SPIRAL: Number of turns <*>:', kind: 'count', start: 'SPIRAL', flow: [P(0, 0), I('T')] },
  // Sizes measured from the base point. The bare number and a point that far away give the same result.
  { prompt: 'SCALE (Reference) Pick first reference point or enter reference length:', kind: 'none', start: 'SCALE', select: 'rect', flow: [P(0, 0), I('R')] },
  { prompt: 'SCALE (Reference) Pick second reference point or enter reference length:', kind: 'length', start: 'SCALE', select: 'rect', flow: [P(0, 0), I('R'), P(0, 0)] },
  { prompt: 'SCALE (Ref=*) Enter new length, click from base point, or [Points]:', kind: 'length', start: 'SCALE', select: 'rect', flow: [P(0, 0), I('R'), I('10')] },
  { prompt: 'CIRCLE Specify radius or [Diameter]:', kind: 'length', start: 'CIRCLE', flow: [P(0, 0)] },
  { prompt: 'CIRCLE Specify diameter of circle:', kind: 'length', start: 'CIRCLE', flow: [P(0, 0), I('D')] },
  { prompt: 'CIRCLE (2P) Specify second endpoint of diameter:', kind: 'length', start: 'CIRCLE', flow: [I('2P'), P(0, 0)] },
  { prompt: 'POLYGON (* sides, *', kind: 'length', start: 'POLYGON', flow: [I('6'), P(0, 0)] },
  { prompt: 'RECTANG Specify length (width X):', kind: 'length', start: 'RECTANG', flow: [P(0, 0), I('D')] },
  { prompt: 'RECTANG (Width=*) Specify height (Y):', kind: 'length', start: 'RECTANG', flow: [P(0, 0), I('D'), I('10')] },
  { prompt: 'ELLIPSE (ISO) Specify radius or [Diameter]:', kind: 'length', start: startIsoEllipse, flow: [I('I'), P(0, 0)] },
  { prompt: 'ELLIPSE (ISO) Specify diameter of circle:', kind: 'length', start: startIsoEllipse, flow: [I('I'), P(0, 0), I('D')] },
  { prompt: 'ELLIPSE Specify distance to other axis:', kind: 'length', start: 'ELLIPSE', flow: [P(0, 0), P(10, 0)] },
  { prompt: 'ELLIPSE Specify start angle:', kind: 'angle', start: 'ELLIPSE', flow: [I('A'), P(0, 0), P(10, 0), P(0, 5)] },
  { prompt: 'ELLIPSE Specify end angle:', kind: 'angle', start: 'ELLIPSE', flow: [I('A'), P(0, 0), P(10, 0), P(0, 5), I('30')] },
  // Rectangular box steps: the two fields are Width and Height (rektangel-dyn-felter-01).
  { prompt: 'RECTANG Specify opposite corner or [Dimensions/Rotation]:', kind: 'rect', start: 'RECTANG', flow: [P(0, 0)] },
  // Point steps: a typed number is a distance along the cursor direction, as before.
  { prompt: 'POLYGON (* sides, Edge) Specify second endpoint of edge:', kind: 'point', start: 'POLYGON', flow: [I('6'), I('E'), P(0, 0)] },
  { prompt: 'MEASUREGEOM (Angle) Specify first angle endpoint:', kind: 'point', start: 'MEASUREGEOM', flow: [I('A'), I('V'), P(0, 0)] },
  { prompt: 'MEASUREGEOM (Angle) Specify second angle endpoint:', kind: 'point', start: 'MEASUREGEOM', flow: [I('A'), I('V'), P(0, 0), P(10, 0)] },
  { prompt: 'CALIBRATE (measured *): Enter true target distance:', kind: 'none', untested: 'v4 CALIBRATE is shadowed: startCommand runs the power-edit CALIBRATE first.' },
  // Steps without a base point have no field at the cursor. The number is typed on the command line.
  { prompt: 'MEASUREGEOM (Distance) Specify first point or [Distance/Radius/Angle/ARea/Quick/eXit]:', kind: 'none', start: 'MEASUREGEOM', flow: [I('D')] },
  { prompt: 'MEASUREGEOM (Angle) Specify angle vertex or [Distance/Radius/Angle/ARea/Quick/eXit]:', kind: 'none', start: 'MEASUREGEOM', flow: [I('A'), I('V')] },
  { prompt: 'MEASUREGEOM (Area) Specify first corner point or [Object/Distance/Radius/Angle/ARea/Quick/eXit]:', kind: 'none', start: 'MEASUREGEOM', flow: [I('AR')] },
  { prompt: 'UCS Specify new origin point or [World/Previous/Origin/Z/Angle]:', kind: 'none', start: 'UCS' },
  { prompt: 'UCS Specify rotation angle about Z axis <*>:', kind: 'none', start: 'UCS', flow: [I('Z')] },
  { prompt: 'UCS Enter Z-axis rotation angle in degrees:', kind: 'none', start: 'UCS', flow: [I('A')] },
  { prompt: 'DIMLINEAR Specify angle of dimension line <0>:', kind: 'none', start: 'DIMLINEAR', flow: [P(0, 0), P(10, 0), I('R')] },
  { prompt: 'HATCH Specify an angle for the pattern <*>:', kind: 'none', start: 'HATCH', flow: [I('P'), I('ANSI31'), I('2')] },
  { prompt: 'RECTANG Specify first corner point or [Chamfer/Fillet/Rotation]:', kind: 'none', start: 'RECTANG' },
  { prompt: 'RECTANG Specify chamfer distance for rectangles:', kind: 'none', start: 'RECTANG', flow: [I('C')] },
  { prompt: 'RECTANG Specify fillet radius for rectangles:', kind: 'none', start: 'RECTANG', flow: [I('F')] },
  { prompt: 'POLYGON Enter number of sides <*>, [Edge], or click center:', kind: 'none', start: 'POLYGON' },
  { prompt: 'DONUT Specify center point (Inner Ø=*, Outer Ø=*) or [Diameters]:', kind: 'none', start: 'DONUT' },
  { prompt: 'DONUT Enter inside diameter:', kind: 'none', start: 'DONUT', flow: [I('D')] },
  { prompt: 'DONUT Enter outside diameter (current *):', kind: 'none', start: 'DONUT', flow: [I('5')] },
  { prompt: 'DONUT Enter outside diameter:', kind: 'none', start: 'DONUT', flow: [I('D'), I('5')] },
  { prompt: 'OFFSET Specify distance <*> or click object · Layer: Source [Source/Current]:', kind: 'none', start: 'OFFSET' },
  { prompt: 'OFFSET (Dist=*) Select object or enter distance · Layer: * [Source/Current]:', kind: 'none', start: 'OFFSET', flow: [I('S')] },
  { prompt: 'OFFSET (Dist=*) Select next object to offset or type new distance · Layer: *', kind: 'none', start: 'OFFSET', flow: [P(0, 25), P(0, 40)] },
  { prompt: 'TEXT Specify start point (Height=*) or [Height/Center]:', kind: 'none', start: 'TEXT' },
  { prompt: 'TEXT Specify center point or [Height]:', kind: 'none', start: 'TEXT', flow: [I('C')] },
  { prompt: 'TEXT Enter text height:', kind: 'none', start: 'TEXT', flow: [I('H')] },
  { prompt: 'TEXT Specify height <*>:', kind: 'length', start: 'TEXT', flow: [P(0, 0)] },
  { prompt: 'TEXT Specify rotation angle of text <*>:', kind: 'angle', start: 'TEXT', flow: [P(0, 0), I('')] },
  { prompt: 'WORKSHEET: Specify text height <*>:', kind: 'none', start: 'WORKSHEET', flow: [I('HEIGHT')] },
  { prompt: 'DIMANGULAR Select arc, line, or specify vertex [Vertex]:', kind: 'none', start: 'DIMANGULAR' },
  { prompt: 'DIMANGULAR Specify angle vertex point:', kind: 'none', start: 'DIMANGULAR', flow: [I('V')] },
  { prompt: 'CIRCLE (TTR) Enter radius and press Enter:', kind: 'none', start: 'CIRCLE', flow: [I('TTR'), P(0, 25), P(0, 0)] },
  { prompt: 'DIMARC Specify arc length dimension location:', kind: 'point', start: 'DIMARC', flow: [P(70, 0)] },
  { prompt: 'PLACEBLOCK: Enter rotation angle in degrees <*>:', kind: 'none', start: (d) => placeBlock(d), flow: [I('A')] },
  { prompt: 'PLACEBLOCK: Enter uniform scale factor <*>:', kind: 'none', start: (d) => placeBlock(d), flow: [I('S')] },
  { prompt: 'CHAMFER Enter first chamfer distance:', kind: 'none', start: 'CHAMFER', flow: [I('D')] },
  { prompt: 'CHAMFER Enter second chamfer distance <*>:', kind: 'none', start: 'CHAMFER', flow: [I('D'), I('5')] },
  { prompt: 'FILLET Enter fillet radius (0 or more) <*>:', kind: 'none', start: 'FILLET', flow: [I('R')] },
  { prompt: 'LENGTHEN Enter delta length (positive or negative):', kind: 'none', start: 'LENGTHEN', flow: [I('DE')] },
  { prompt: 'LENGTHEN Enter desired total length:', kind: 'none', start: 'LENGTHEN', flow: [I('T')] },
  { prompt: 'XLINE Enter angle in degrees:', kind: 'none', start: 'XLINE', flow: [I('A')] },
  { prompt: 'PEDIT Specify new global width (0 = default):', kind: 'none', start: 'PEDIT', select: 'rect', flow: [I('W')] },
  { prompt: 'SYMOFFSET (distance * to each side, open ends): Type a new distance, choose ends, or click the line to offset:', kind: 'none', start: 'SYMOFFSET' },
  { prompt: 'FILLETRAD: Type a radius for the next FILLET <*>, or pick a fillet arc to change its radius:', kind: 'none', start: 'FILLETRAD' },
  { prompt: 'FILLETRAD: Enter new fillet radius:', kind: 'none', untested: 'Needs a remembered smart fillet arc; its state has no base point (v4Commands FILLETRAD).' },
  { prompt: 'SLOTEQUAL (* slots): Enter target slot width:', kind: 'none', untested: 'Needs SLOT polylines; its state has no base point (v4Commands SLOTEQUAL).' },
  { prompt: 'CALIBRATE (measured *', kind: 'none', start: 'CALIBRATE', select: 'line', flow: [P(0, 0), P(10, 0)] },
  { prompt: 'XATTACH: Enter scale factor <*>:', kind: 'none', untested: 'Needs an attached xref; XATTACH states never carry a base point (blockXrefCommands).' },
  { prompt: 'XATTACH: Enter rotation angle in degrees <*>:', kind: 'none', untested: 'Needs an attached xref; XATTACH states never carry a base point (blockXrefCommands).' },
  { prompt: 'DIMSCALE: Enter overall dimension scale factor (current *):', kind: 'none', start: 'DIMSCALE' },
];

function placeBlock(doc: CadDocument): ActiveCommandState {
  doc.blocks = { ...doc.blocks, B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [] } as never };
  return createPlaceBlockCommandState('B');
}

function makeDoc() {
  const doc = createBlankDocument();
  const rect = { ...makeBaseProps(doc), type: 'polyline' as const, closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }] };
  const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: -50, y: 25 }, p2: { x: 50, y: 25 } };
  const arc = { ...makeBaseProps(doc), type: 'arc' as const, center: { x: 60, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 };
  doc.entities = [rect, line, arc] as CadDocument['entities'];
  return { doc, ids: { rect: rect.id, line: line.id, arc: arc.id } };
}

function reach(row: Row) {
  const { doc, ids } = makeDoc();
  const sel = new Set<string>(row.select ? [ids[row.select]] : []);
  let state = typeof row.start === 'function' ? row.start(doc, ids) : startCommand(row.start!, doc, sel).nextState;
  for (const a of row.flow ?? []) {
    if (!state) break;
    state = (a[0] === 'p' ? handleCommandPoint(state, { x: a[1], y: a[2] }, doc, 0.5) : handleCommandInput(state, a[1], doc, null, 0.5)).nextState;
  }
  return { doc, state };
}

const hasCursorField = (s: ActiveCommandState) => Boolean(s.basePoint) && !isPickingRotationReference(s);

const patternOf = (prompt: string) =>
  new RegExp('^' + prompt.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'));

/** What the drawing and the command look like after the input. Ids are new for copies, so they are left out. */
function outcome(doc: CadDocument, res: CommandActionResult) {
  const after = res.docPatch ? res.docPatch(doc) : doc;
  const round = (_k: string, v: unknown) => (_k === 'id' ? undefined : typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
  return { entities: JSON.stringify(after.entities, round), prompt: res.nextState?.prompt ?? null, numbers: JSON.stringify(res.nextState?.numbers ?? null, round) };
}

/** Enter in the field at the cursor, through the same routing the canvas uses. */
function atCursor(state: ActiveCommandState, doc: CadDocument, typed: string, field: 'dist' | 'ang' = 'dist') {
  const base = state.basePoint!;
  const cursor = { x: base.x + 77 * Math.cos(Math.PI / 6), y: base.y + 77 * Math.sin(Math.PI / 6) };
  const entry = resolveCursorEntry(state, field === 'dist' ? typed : '', field === 'ang' ? typed : '', {
    liveDist: 77, liveAngleUcs: 30, inferConstraints: false,
  });
  if (entry.kind === 'none') return null;
  return { cursor, res: entry.kind === 'click' ? handleCommandPoint(state, cursor, doc, 0.5) : handleCommandInput(state, entry.input, doc, cursor, 0.5) };
}

// Ole's answer on the decimal comma on the command line is pending; the command line keeps its own rule, so it gets ".".
const TYPED = [['2', '2'], ['0.6', '0.6'], ['0,6', '0.6'], ['12.5', '12.5'], ['12,5', '12.5']] as const;

describe('a number typed at the cursor gives what the command line gives', () => {
  for (const row of rows.filter((r) => !r.untested)) {
    it(`${row.prompt} (${row.kind})`, () => {
      const { doc, state } = reach(row);
      expect(state, 'the flow reaches the step').toBeTruthy();
      expect(state!.prompt).toMatch(patternOf(row.prompt));
      // The field at the cursor is only shown with a base point, and not while ROTATE measures its reference.
      expect(hasCursorField(state!)).toBe(row.kind !== 'none');
      if (row.kind === 'none') return;
      const expectedKind = row.kind === 'factor' || row.kind === 'width' || row.kind === 'count' || (row.kind === 'angle' && !row.field)
        ? row.kind : null;
      expect.soft(cursorValueKind(state)).toBe(expectedKind);
      expect.soft(isRotateAngleStep(state)).toBe(row.field === 'ang');
      if (row.kind === 'rect') {
        // RECTANG opposite corner: typing Width alone uses cursor Height; Width + Tab + Height gives exact W x H.
        const cursor = { x: 77 * Math.cos(Math.PI / 6), y: 77 * Math.sin(Math.PI / 6) };
        const entry = resolveCursorEntry(state!, '500', '200', {
          liveDist: 77, liveAngleUcs: 30, liveDx: cursor.x, liveDy: cursor.y, inferConstraints: false, units: doc.settings.units,
        });
        expect(entry).toMatchObject({ kind: 'text', meta: 'rect' });
        const viaCursor = handleCommandInput(state!, (entry as { input: string }).input, doc, cursor, 0.5);
        expect(viaCursor.logs).toEqual(['RECTANG created (500.00 x 200.00).']);
        return;
      }
      for (const [typed, cli] of TYPED) {
        // The canvas shows the degree editor exactly when isRotateAngleStep holds, otherwise the single field.
        const viaCursor = atCursor(state!, doc, typed, isRotateAngleStep(state) ? 'ang' : 'dist');
        expect(viaCursor, typed).not.toBeNull();
        const viaCli = handleCommandInput(state!, cli, doc, viaCursor!.cursor, 0.5);
        expect(outcome(doc, viaCursor!.res), `typed ${typed}`).toEqual(outcome(doc, viaCli));
      }
    });
  }

  it('SCALE: 2 and 0,6 at the cursor scale by 2 and 0.6, not 0.020x and 0.010x', () => {
    const row = rows[0];
    const { doc, state } = reach(row);
    for (const [typed, factor] of [['2', '2.0000'], ['0,6', '0.6000']]) {
      const { res } = atCursor(state!, doc, typed)!;
      expect(res.logs).toEqual([`SCALE: Scaled 1 object(s) by ${factor}x.`]);
    }
  });

  it('SCALE: the preview shows the factor a click or Enter applies', () => {
    const { doc, state } = reach(rows[0]);
    const near = { x: 3, y: 0 };
    const width = (r: ReturnType<typeof computeCommandPreview>) => {
      const p = r.entities[0] as { vertices: { x: number }[] };
      return Math.max(...p.vertices.map((v) => v.x));
    };
    expect(scaleFactorFromDrag(state!.basePoint!, near)).toBe(0.03);
    // Dragging: the same factor as the click (it used to preview 0.05 below 5 units).
    expect(width(computeCommandPreview(state, near, doc))).toBeCloseTo(20 * 0.03, 9);
    const click = handleCommandPoint(state!, near, doc, 0.5);
    expect(click.logs).toEqual(['SCALE: Scaled 1 object(s) by 0.030x.']);
    // Typing: the typed factor, wherever the cursor is.
    expect(width(computeCommandPreview(state, near, doc, undefined, { scaleFactor: 2 }))).toBeCloseTo(40, 9);
    // Reference: the new length over the reference length, as the click applies it.
    const ref = reach(rows.find((r) => r.prompt.startsWith('SCALE (Ref='))!);
    expect(width(computeCommandPreview(ref.state, { x: 30, y: 0 }, ref.doc))).toBeCloseTo(20 * 3, 9);
    const refPick = reach(rows.find((r) => r.prompt.startsWith('SCALE (Reference) Pick first'))!);
    expect(computeCommandPreview(refPick.state, { x: 30, y: 0 }, refPick.doc).entities).toEqual([]);
    const refSecond = reach(rows.find((r) => r.prompt.startsWith('SCALE (Reference) Pick second'))!);
    expect(computeCommandPreview(refSecond.state, { x: 30, y: 0 }, refSecond.doc).entities).toEqual([]);
  });

  it('Enter on an empty field: SCALE applies the shown factor like a click; width and count keep the default like Enter', () => {
    const scale = reach(rows[0]).state!;
    expect(resolveCursorEntry(scale, '', '', { liveDist: 200, liveAngleUcs: 0, inferConstraints: false })).toEqual({ kind: 'click' });
    const mline = reach(rows.find((r) => r.prompt.startsWith('MLINE'))!).state!;
    expect(resolveCursorEntry(mline, '', '', { liveDist: 200, liveAngleUcs: 0, inferConstraints: false }))
      .toMatchObject({ kind: 'text', input: '' });
  });

  it('point steps keep distance, angle and @ entries as before', () => {
    const { doc } = makeDoc();
    let line = startCommand('LINE', doc, new Set()).nextState!;
    line = handleCommandPoint(line, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const ctx = { liveDist: 77, liveAngleUcs: 30, inferConstraints: false };
    expect(resolveCursorEntry(line, '50', '', ctx)).toMatchObject({ kind: 'text', input: '@50<30', meta: 'polar' });
    expect(resolveCursorEntry(line, '12,5', '90', ctx)).toMatchObject({ kind: 'text', input: '@12.5<90' });
    expect(resolveCursorEntry(line, '', '45', ctx)).toMatchObject({ kind: 'text', input: '@77<45' });
    expect(resolveCursorEntry(line, '2*5', '', ctx)).toMatchObject({ kind: 'text', input: '2*5', meta: 'expression' });
    expect(resolveCursorEntry(line, '2*5', '90', ctx)).toMatchObject({ kind: 'text', input: '@2*5<90', meta: 'polar' });
    expect(resolveCursorEntry(line, 'C', '', ctx)).toMatchObject({ kind: 'text', input: 'C' });
    expect(resolveCursorEntry(line, '', '', ctx)).toEqual({ kind: 'click' });
    expect(resolveCursorEntry(line, '50', '', { ...ctx, inferConstraints: true })).toMatchObject({ input: '50', meta: 'directional' });
    let move = startCommand('MOVE', doc, new Set([doc.entities[0].id])).nextState!;
    move = handleCommandPoint(move, { x: 0, y: 0 }, doc, 0.5).nextState!;
    expect(resolveCursorEntry(move, '0,6', '', ctx)).toMatchObject({ input: '@0.6<30' });
  });

  it('every prompt in the engine that asks for a number has a row', async () => {
    const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
    const { readFileSync, readdirSync } = (await import(/* @vite-ignore */ fsModule)) as {
      readFileSync: (p: string, enc: string) => string; readdirSync: (p: string) => string[];
    };
    const dir = 'src/engine';
    const asks = /\b(enter|specify|type|number of)\b[^:]*\b(factor|angle|degrees?|rotation|width|turns|sides|radius|diameter|height|length|distance|spacing|count|rows|columns)\b/i;
    const missing: string[] = [];
    for (const file of readdirSync(dir).filter((f: string) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const src = readFileSync(dir + '/' + file, 'utf8');
      for (const m of src.matchAll(/prompt:\s*[`'"]([^`'"]*)/g)) {
        if (!asks.test(m[1])) continue;
        const text = m[1].replace(/\$\{[^}]*\}?/g, '*');
        if (!rows.some((r) => patternOf(r.prompt).test(text) || patternOf(text.replace(/\*$/, '')).test(r.prompt))) {
          missing.push(`${file}: ${text}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
