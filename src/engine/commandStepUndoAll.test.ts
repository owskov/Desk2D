import { describe, expect, it } from 'vitest';
import {
  COMMAND_CATALOG,
  createBlankDocument,
  makeBaseProps,
  type ArcEntity,
  type CadDocument,
  type CircleEntity,
  type DimensionEntity,
  type LineEntity,
  type PolylineEntity,
  type SplineEntity,
  type TextEntity,
} from '@core/index';
import {
  commandEscapeSummary,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  undoActiveCommand,
  type ActiveCommandState,
} from './commandRunner';
import {
  classifyActiveCommandCtrlZ,
  hasInCommandUndoWork,
  isFreeTextUndoStep,
  isOpenCliQuestionPrompt,
} from './commandUndoGuard';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { runAutoLisp } from '../libs/scripting/lisp';
import { historyRestLine } from '@core/historyRestText';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';

function makeLine(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}

function makeCircle(doc: CadDocument, id: string, cx: number, cy: number, r: number): CircleEntity {
  return { ...makeBaseProps(doc), id, type: 'circle', center: { x: cx, y: cy }, radius: r };
}

function makeArc(doc: CadDocument, id: string, cx: number, cy: number, r: number, a1 = 0, a2 = Math.PI / 2): ArcEntity {
  return { ...makeBaseProps(doc), id, type: 'arc', center: { x: cx, y: cy }, radius: r, startAngle: a1, endAngle: a2 };
}

function makeRectPoly(doc: CadDocument, id: string, x: number, y: number, w: number, h: number): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'polyline',
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
    closed: true,
  };
}

function baseWorkbenchDoc(): CadDocument {
  const doc = createBlankDocument();
  const dim: DimensionEntity = {
    ...makeBaseProps(doc),
    id: 'dim1',
    type: 'dimension',
    dimType: 'linear',
    p1: { x: 0, y: -40 },
    p2: { x: 50, y: -40 },
    textPos: { x: 25, y: -60 },
    linearDir: 'horizontal',
  };
  const txt: TextEntity = {
    ...makeBaseProps(doc),
    id: 'txt1',
    type: 'text',
    position: { x: 250, y: 20 },
    text: 'Hello',
    height: 10,
    rotation: 0,
    align: 'left',
  };
  const sp: SplineEntity = {
    ...makeBaseProps(doc),
    id: 'sp1',
    type: 'spline',
    points: [
      { x: 0, y: 180 },
      { x: 40, y: 200 },
      { x: 80, y: 180 },
    ],
    closed: false,
  };
  return {
    ...doc,
    entities: [
      // L-corner reserved for the prerequisite FILLET
      makeLine(doc, 'fillet_h', 0, 0, 100, 0),
      makeLine(doc, 'fillet_v', 100, 0, 100, 100),
      // Extra geometry for target commands
      makeLine(doc, 'l1', 200, 0, 300, 0),
      makeLine(doc, 'l2', 300, 0, 300, 100),
      makeLine(doc, 'cross', 250, -40, 250, 40),
      makeLine(doc, 'short', 200, 60, 230, 60),
      makeCircle(doc, 'c1', 400, 50, 30),
      makeArc(doc, 'a1', 500, 50, 30, 0, Math.PI),
      makeRectPoly(doc, 'box1', 0, 250, 60, 40),
      dim,
      txt,
      sp,
    ],
  };
}

/** Pure engine harness mirroring App.tsx Ctrl+Z / Undo button / U / selection behavior. */
function createHarness(initialDoc = baseWorkbenchDoc()) {
  let doc = initialDoc;
  const undoStack: CadDocument[] = [];
  const redoStack: CadDocument[] = [];
  let state: ActiveCommandState | null = null;
  let selection = new Set<string>();

  const apply = (res: ReturnType<typeof handleCommandInput>) => {
    if (res.undoRedo === 'undo') {
      if (undoStack.length > 0) {
        redoStack.push(doc);
        doc = undoStack.pop()!;
      }
    } else if (res.docPatch) {
      const next = res.docPatch(doc);
      if (next !== doc) {
        if (res.pushUndo) {
          undoStack.push(doc);
          redoStack.length = 0;
        }
        doc = next;
      }
    }
    if (res.selection !== undefined) {
      selection = new Set(res.selection);
    }
    state = res.nextState;
    return res;
  };

  /** Seed a real committed FILLET arc on the L-corner (fillet_h + fillet_v) before testing any command. */
  const seedFillet = () => {
    apply(startCommand('FILLET', doc, new Set()));
    apply(handleCommandInput(state!, 'R', doc, null, 5));
    apply(handleCommandInput(state!, '10', doc, null, 5));
    apply(handleCommandPoint(state!, { x: 50, y: 0 }, doc, 5));
    apply(handleCommandPoint(state!, { x: 100, y: 50 }, doc, 5));
    // Exit FILLET
    state = null;
    selection = new Set();
    const filletArcs = doc.entities.filter((e) => e.type === 'arc' && e.id !== 'a1');
    expect(filletArcs).toHaveLength(1);
    return { filletArcId: filletArcs[0].id, depth: undoStack.length };
  };

  /** Mirror App.tsx handleUndo(false) for Ctrl+Z and the Undo button. */
  const ctrlZ = () => {
    if (!state) {
      if (undoStack.length > 0) {
        redoStack.push(doc);
        doc = undoStack.pop()!;
      }
      return { action: 'doc_undo' as const, logs: ['UNDO'] };
    }
    const action = classifyActiveCommandCtrlZ(state);
    if (action === 'step_undo') {
      const res = apply(undoActiveCommand(state, doc, null, 5));
      return { action, res, logs: res.logs ?? [] };
    }
    if (action === 'cancel_only') {
      state = null;
      return { action, logs: ['*Cancel*'] };
    }
    // cancel_and_undo — the bug we must eliminate!
    state = null;
    if (undoStack.length > 0) {
      redoStack.push(doc);
      doc = undoStack.pop()!;
    }
    return { action, logs: ['*Cancel*', 'UNDO'] };
  };

  return {
    get doc() { return doc; },
    get state() { return state; },
    get selection() { return selection; },
    get undoDepth() { return undoStack.length; },
    get redoDepth() { return redoStack.length; },
    hasFilletArc: (id: string) => doc.entities.some((e) => e.id === id),
    seedFillet,
    start: (cmd: string, sel: Set<string> = new Set()) => {
      selection = new Set(sel);
      return apply(startCommand(cmd, doc, sel));
    },
    click: (x: number, y: number, tol = 5) => apply(handleCommandPoint(state!, { x, y }, doc, tol)),
    input: (text: string, tol = 5) => apply(handleCommandInput(state!, text, doc, null, tol)),
    ctrlZ,
    exit: () => { state = null; },
  };
}

describe('fortryd-alle-01: Priority 10 modify commands — Ctrl+Z and U step back without removing prior FILLET', () => {
  it('MIRROR: verb-first SELECT and noun-first mirror-line steps undo one by one, keeping prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    // Verb-first: start MIRROR, pick l1, Ctrl+Z removes l1, next Ctrl+Z stays in MIRROR
    h.start('MIRROR');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    h.click(220, 0); // pick l1
    expect(h.state?.entityIds).toContain('l1');
    expect(hasInCommandUndoWork(h.state!)).toBe(true);

    const zSel = h.ctrlZ();
    expect(zSel.action).toBe('step_undo');
    expect(h.state?.name).toBe('MIRROR');
    expect(h.state?.mode).toBe('SELECT');
    expect(h.state?.entityIds ?? []).toHaveLength(0);
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
    expect(zSel.logs.join(' ')).toMatch(/MIRROR:/);

    // Ctrl+Z at step 0 with nothing to undo: stays in MIRROR, FILLET untouched
    const zEmpty = h.ctrlZ();
    expect(zEmpty.action).toBe('step_undo');
    expect(h.state?.name).toBe('MIRROR');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);

    // Noun-first: pick 1st point, pick 2nd point (Yes/No prompt), then U -> 2nd point, Ctrl+Z -> 1st point, U -> step 0 notice
    h.start('MIRROR', new Set(['l1']));
    h.click(200, 0); // 1st point
    expect(h.state?.step).toBe(1);
    h.click(200, 100); // 2nd point -> Yes/No prompt
    expect(h.state?.step).toBe(2);

    const u2 = h.input('U');
    expect(h.state?.name).toBe('MIRROR');
    expect(h.state?.step).toBe(1);
    expect(h.state?.points).toHaveLength(1);
    expect(u2.logs?.join(' ')).not.toMatch(/Invalid input/i);
    expect(h.hasFilletArc(filletArcId)).toBe(true);

    const z1 = h.ctrlZ();
    expect(z1.action).toBe('step_undo');
    expect(h.state?.name).toBe('MIRROR');
    expect(h.state?.step).toBe(0);
    expect(h.state?.points).toHaveLength(0);
    expect(h.state?.entityIds).toEqual(['l1']);
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);

    const u0 = h.input('U');
    expect(h.state?.name).toBe('MIRROR');
    expect(h.state?.entityIds).toEqual(['l1']);
    expect(u0.logs?.join(' ')).not.toMatch(/Invalid input/i);
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('ROTATE: SELECT, base point, Copy, and Reference sub-steps undo one by one, keeping prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('ROTATE', new Set(['l1']));
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    h.click(200, 0); // base point
    expect(h.state?.step).toBe(1);
    h.input('R'); // Reference -> REF_BASE
    expect(h.state?.mode).toBe('REF_BASE');
    h.click(200, 0); // 1st ref point -> REF_SECOND
    expect(h.state?.mode).toBe('REF_SECOND');

    // U from REF_SECOND -> REF_BASE
    const uRef2 = h.input('U');
    expect(h.state?.name).toBe('ROTATE');
    expect(h.state?.mode).toBe('REF_BASE');
    expect(uRef2.logs?.join(' ')).not.toMatch(/Invalid input/i);

    // Ctrl+Z from REF_BASE -> angle prompt
    const zRefBase = h.ctrlZ();
    expect(zRefBase.action).toBe('step_undo');
    expect(h.state?.name).toBe('ROTATE');
    expect(h.state?.step).toBe(1);
    expect(h.state?.mode).toBeUndefined();

    // U from angle prompt -> base point step 0 (selection kept!)
    const uBase = h.input('U');
    expect(h.state?.name).toBe('ROTATE');
    expect(h.state?.step).toBe(0);
    expect(h.state?.points).toHaveLength(0);
    expect(h.state?.entityIds).toEqual(['l1']);
    expect(uBase.logs?.join(' ')).not.toMatch(/Invalid input/i);

    // Ctrl+Z at step 0 -> stays in ROTATE, FILLET still intact!
    h.ctrlZ();
    expect(h.state?.name).toBe('ROTATE');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('MOVE: SELECT -> base point -> Ctrl+Z & U walk back cleanly without touching prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('MOVE');
    h.click(220, 0); // pick l1
    h.input(''); // confirm selection -> step 0 base point
    expect(h.state?.step).toBe(0);
    h.click(200, 0); // base point -> step 1
    expect(h.state?.step).toBe(1);

    // Ctrl+Z clears base point -> step 0
    h.ctrlZ();
    expect(h.state?.name).toBe('MOVE');
    expect(h.state?.step).toBe(0);
    expect(h.state?.points).toHaveLength(0);
    expect(h.state?.entityIds).toEqual(['l1']);

    // U returns to SELECT with l1 still picked
    const uBack = h.input('U');
    expect(h.state?.name).toBe('MOVE');
    expect(h.state?.mode).toBe('SELECT');
    expect(uBack.logs?.join(' ')).not.toMatch(/Invalid input/i);

    // Ctrl+Z unpicks l1
    h.ctrlZ();
    expect(h.state?.name).toBe('MOVE');
    expect(h.state?.entityIds ?? []).toHaveLength(0);

    // Ctrl+Z at 0 steps stays in MOVE, FILLET still intact!
    h.ctrlZ();
    expect(h.state?.name).toBe('MOVE');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('COPY: SELECT -> base point -> placed copy -> Ctrl+Z & U walk all the way back, keeping prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('COPY');
    h.click(220, 0); // pick l1
    h.input(''); // confirm
    h.click(200, 0); // base point
    h.click(200, 20); // place copy 1
    expect(h.undoDepth).toBe(depth + 1);

    // Ctrl+Z undoes copy 1
    h.ctrlZ();
    expect(h.state?.name).toBe('COPY');
    expect(h.undoDepth).toBe(depth);

    // U clears base point
    h.input('U');
    expect(h.state?.name).toBe('COPY');
    expect(h.state?.points).toHaveLength(0);

    // Ctrl+Z returns to SELECT
    h.ctrlZ();
    expect(h.state?.name).toBe('COPY');
    expect(h.state?.mode).toBe('SELECT');

    // Ctrl+Z removes picked object
    h.ctrlZ();
    expect(h.state?.entityIds ?? []).toHaveLength(0);

    // Ctrl+Z at empty SELECT does not touch FILLET
    h.ctrlZ();
    expect(h.state?.name).toBe('COPY');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('STRETCH: 1st corner -> 2nd corner -> base point -> Ctrl+Z & U walk back step by step, keeping FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('STRETCH');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    h.click(280, -20); // 1st corner
    expect(h.state?.step).toBe(1);
    h.click(320, 20); // 2nd corner -> encloses (300,0) of l1 & l2
    expect(h.state?.step).toBe(2);
    h.click(300, 0); // base point
    expect(h.state?.step).toBe(3);

    // Ctrl+Z clears base point -> step 2
    h.ctrlZ();
    expect(h.state?.name).toBe('STRETCH');
    expect(h.state?.step).toBe(2);

    // U clears stretch window -> step 1
    h.input('U');
    expect(h.state?.name).toBe('STRETCH');
    expect(h.state?.step).toBe(1);

    // Ctrl+Z clears 1st corner -> step 0
    h.ctrlZ();
    expect(h.state?.name).toBe('STRETCH');
    expect(h.state?.step).toBe(0);

    // Ctrl+Z at step 0 stays in STRETCH, FILLET untouched!
    h.ctrlZ();
    expect(h.state?.name).toBe('STRETCH');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('CHAMFER: D1/D2 sub-prompts, 1st pick, and committed chamfer all undo via Ctrl+Z and U, keeping FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('CHAMFER');
    h.input('D');
    expect(h.state?.mode).toBe('D1');
    h.input('8');
    expect(h.state?.mode).toBe('D2');

    // U at D2 steps back (NOT Invalid input!)
    const uD2 = h.input('U');
    expect(uD2.logs?.join(' ')).not.toMatch(/Invalid input/i);
    expect(h.state?.name).toBe('CHAMFER');

    // Pick 1st line of l1/l2 corner, then Ctrl+Z clears 1st pick
    h.start('CHAMFER');
    h.click(220, 0);
    expect(h.state?.step).toBe(1);
    h.ctrlZ();
    expect(h.state?.name).toBe('CHAMFER');
    expect(h.state?.step).toBe(0);

    // Step 0 Ctrl+Z leaves prior FILLET intact
    h.ctrlZ();
    expect(h.state?.name).toBe('CHAMFER');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('ARRAY and -ARRAY: SELECT and multi-step -ARRAY prompts undo via Ctrl+Z and U, keeping prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    // ARRAY (verb-first SELECT)
    h.start('ARRAY');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    h.click(220, 0);
    expect(h.state?.entityIds).toContain('l1');
    h.ctrlZ();
    expect(h.state?.name).toBe('ARRAY');
    expect(h.state?.entityIds ?? []).toHaveLength(0);
    h.ctrlZ();
    expect(h.state?.name).toBe('ARRAY');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);

    // -ARRAY (rectangular chain: SELECT -> TYPE -> R_ROWS -> R_COLS -> R_ROWSP -> R_COLSP)
    h.start('-ARRAY', new Set(['l1']));
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    expect(h.state?.mode).toBe('TYPE');
    h.input('R');
    expect(h.state?.mode).toBe('R_ROWS');
    h.input('3');
    expect(h.state?.mode).toBe('R_COLS');
    h.input('4');
    expect(h.state?.mode).toBe('R_ROWSP');

    // U from R_ROWSP -> R_COLS (not Invalid input!)
    const uCols = h.input('U');
    expect(uCols.logs?.join(' ')).not.toMatch(/Invalid input/i);
    expect(h.state?.name).toBe('-ARRAY');
    expect(h.state?.mode).toBe('R_COLS');

    // Ctrl+Z from R_COLS -> R_ROWS
    h.ctrlZ();
    expect(h.state?.mode).toBe('R_ROWS');

    // U from R_ROWS -> TYPE
    h.input('U');
    expect(h.state?.mode).toBe('TYPE');

    // Ctrl+Z at TYPE (start of noun-first -ARRAY) -> stays in -ARRAY, FILLET intact!
    h.ctrlZ();
    expect(h.state?.name).toBe('-ARRAY');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('TRIM and EXTEND: mid-command Ctrl+Z and U undo only within command, keeping prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    // TRIM: Boundary mode -> Ctrl+Z returns -> trim -> U undoes -> 0-step Ctrl+Z keeps FILLET
    h.start('TRIM');
    h.input('B');
    expect(h.state?.mode).toBe('BOUNDARY');
    h.ctrlZ();
    expect(h.state?.name).toBe('TRIM');
    expect(h.state?.mode).toBeUndefined();
    h.click(280, 0); // trim right half of l1 at cross
    expect(h.undoDepth).toBe(depth + 1);
    h.input('U');
    expect(h.undoDepth).toBe(depth);
    h.ctrlZ();
    expect(h.state?.name).toBe('TRIM');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);

    // EXTEND: extend short -> Ctrl+Z undoes -> 0-step U keeps FILLET
    h.start('EXTEND');
    h.click(228, 60);
    expect(h.undoDepth).toBe(depth + 1);
    h.ctrlZ();
    expect(h.state?.name).toBe('EXTEND');
    expect(h.undoDepth).toBe(depth);
    h.input('U');
    expect(h.state?.name).toBe('EXTEND');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });

  it('BREAK and BREAKATPOINT: mid-command Ctrl+Z and U step back without removing prior FILLET', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('BREAK');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    h.click(220, 0); // select l1 + 1st break point
    expect(h.state?.step).toBe(1);
    expect(h.state?.entityIds).toEqual(['l1']);

    // Ctrl+Z clears 1st pick and stays in BREAK step 0
    h.ctrlZ();
    expect(h.state?.name).toBe('BREAK');
    expect(h.state?.step).toBe(0);
    expect(h.state?.entityIds ?? []).toHaveLength(0);

    // U after picking again also clears 1st pick
    h.click(220, 0);
    const uBrk = h.input('U');
    expect(uBrk.logs?.join(' ')).not.toMatch(/Invalid input/i);
    expect(h.state?.name).toBe('BREAK');
    expect(h.state?.step).toBe(0);

    // Ctrl+Z at step 0 stays in BREAK, FILLET untouched!
    h.ctrlZ();
    expect(h.state?.name).toBe('BREAK');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);

    // BREAKATPOINT
    h.start('BREAKATPOINT');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    h.ctrlZ();
    expect(h.state?.name).toBe('BREAKATPOINT');
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBe(depth);
  });
});

describe('fortryd-alle-01: Drawing and Dimension commands — Ctrl+Z and U step back without removing prior FILLET', () => {
  const drawAndDimScenarios: Array<{
    name: string;
    runMid: (h: ReturnType<typeof createHarness>) => void;
    checkU?: boolean;
  }> = [
    { name: 'LINE', runMid: (h) => { h.start('LINE'); h.click(0, 120); h.click(40, 120); } },
    { name: 'PLINE', runMid: (h) => { h.start('PLINE'); h.click(0, 120); h.click(40, 120); } },
    { name: 'CIRCLE', runMid: (h) => { h.start('CIRCLE'); h.click(150, 150); } },
    { name: 'ARC', runMid: (h) => { h.start('ARC'); h.click(150, 150); h.click(170, 170); } },
    { name: 'RECTANG', runMid: (h) => { h.start('RECTANG'); h.click(150, 150); } },
    { name: 'POLYGON', runMid: (h) => { h.start('POLYGON'); h.input('6'); h.click(150, 150); } },
    { name: 'ELLIPSE', runMid: (h) => { h.start('ELLIPSE'); h.click(150, 150); h.click(200, 150); } },
    { name: 'ELLIPSEARC', runMid: (h) => { h.start('ELLIPSEARC'); h.click(150, 150); h.click(200, 150); } },
    { name: 'SPLINE', runMid: (h) => { h.start('SPLINE'); h.click(150, 150); h.click(180, 170); } },
    { name: 'SPLINECV', runMid: (h) => { h.start('SPLINECV'); h.click(150, 150); h.click(180, 170); } },
    { name: 'XLINE', runMid: (h) => { h.start('XLINE'); h.click(150, 150); } },
    { name: 'RAY', runMid: (h) => { h.start('RAY'); h.click(150, 150); } },
    { name: 'POINT', runMid: (h) => { h.start('POINT'); } },
    { name: 'DONUT', runMid: (h) => { h.start('DONUT'); h.input('10'); } },
    { name: 'HATCH', runMid: (h) => { h.start('HATCH'); } },
    { name: 'GRADIENT', runMid: (h) => { h.start('GRADIENT'); } },
    { name: 'BOUNDARY', runMid: (h) => { h.start('BOUNDARY'); } },
    { name: 'MLINE', runMid: (h) => { h.start('MLINE'); h.click(150, 150); } },
    { name: 'WIPEOUT', runMid: (h) => { h.start('WIPEOUT'); h.click(150, 150); } },
    { name: 'REVCLOUD', runMid: (h) => { h.start('REVCLOUD'); h.click(150, 150); } },
    { name: 'SLOT', runMid: (h) => { h.start('SLOT'); h.click(150, 150); } },
    { name: 'SPIRAL', runMid: (h) => { h.start('SPIRAL'); h.click(150, 150); } },
    { name: 'MIDLINE', runMid: (h) => { h.start('MIDLINE'); h.click(150, 150); } },
    { name: 'SYMOFFSET', runMid: (h) => { h.start('SYMOFFSET'); h.input('10'); } },
    { name: 'TEXT', runMid: (h) => { h.start('TEXT'); h.click(150, 150); }, checkU: false },
    { name: 'DIMLINEAR', runMid: (h) => { h.start('DIMLINEAR'); h.click(200, 0); h.click(300, 0); } },
    { name: 'DIMALIGNED', runMid: (h) => { h.start('DIMALIGNED'); h.click(200, 0); h.click(300, 0); } },
    { name: 'DIMANGULAR', runMid: (h) => { h.start('DIMANGULAR'); h.click(200, 0); h.click(300, 0); } },
    { name: 'DIMRADIUS', runMid: (h) => { h.start('DIMRADIUS'); h.click(430, 50); } },
    { name: 'DIMDIAMETER', runMid: (h) => { h.start('DIMDIAMETER'); h.click(430, 50); } },
    { name: 'DIMARC', runMid: (h) => { h.start('DIMARC'); h.click(500, 80); } },
    { name: 'DIMORDINATE', runMid: (h) => { h.start('DIMORDINATE'); h.click(200, 0); } },
    { name: 'DIMCONTINUE', runMid: (h) => { h.start('DIMCONTINUE'); } },
    { name: 'DIMBASELINE', runMid: (h) => { h.start('DIMBASELINE'); } },
    { name: 'DIMJOGGED', runMid: (h) => { h.start('DIMJOGGED'); h.click(430, 50); } },
    { name: 'CENTERMARK', runMid: (h) => { h.start('CENTERMARK'); } },
    { name: 'CENTERLINE', runMid: (h) => { h.start('CENTERLINE'); h.click(250, 0); } },
    { name: 'LEADER', runMid: (h) => { h.start('LEADER'); h.click(150, 150); h.click(180, 180); } },
    { name: 'SKETCHDIM', runMid: (h) => { h.start('SKETCHDIM'); } },
    { name: 'ALIGN', runMid: (h) => { h.start('ALIGN', new Set(['l1'])); h.click(200, 0); } },
    { name: 'DIVIDE', runMid: (h) => { h.start('DIVIDE'); h.click(250, 0); } },
    { name: 'MEASURE', runMid: (h) => { h.start('MEASURE'); h.click(250, 0); } },
    { name: 'DIST', runMid: (h) => { h.start('DIST'); h.click(200, 0); } },
    { name: 'AREA', runMid: (h) => { h.start('AREA'); h.click(200, 0); } },
    { name: 'ID', runMid: (h) => { h.start('ID'); } },
  ];

  for (const sc of drawAndDimScenarios) {
    it(`${sc.name}: Ctrl+Z${sc.checkU === false ? '' : ' and U'} mid-command step back and keep prior FILLET`, () => {
      const h = createHarness();
      const { filletArcId, depth } = h.seedFillet();
      sc.runMid(h);
      expect(h.state, `${sc.name} should be active`).not.toBeNull();
      expect(classifyActiveCommandCtrlZ(h.state!), `${sc.name} must use step_undo`).toBe('step_undo');

      // Press Ctrl+Z enough times to reach step 0 and once more at step 0
      for (let i = 0; i < 4; i++) {
        const res = h.ctrlZ();
        expect(res.action, `${sc.name} Ctrl+Z #${i + 1}`).toBe('step_undo');
        expect(h.state?.name, `${sc.name} stays active after Ctrl+Z #${i + 1}`).toBe(sc.name);
        expect(h.hasFilletArc(filletArcId), `${sc.name} must keep FILLET arc after Ctrl+Z #${i + 1}`).toBe(true);
        expect(h.undoDepth, `${sc.name} must not pop prior undo after Ctrl+Z #${i + 1}`).toBe(depth);
      }

      if (sc.checkU !== false) {
        const h2 = createHarness();
        const f2 = h2.seedFillet();
        sc.runMid(h2);
        const uRes = h2.input('U');
        expect(uRes.logs?.join(' ') ?? '', `${sc.name} U must not say Invalid input`).not.toMatch(/Invalid input/i);
        expect(h2.state?.name, `${sc.name} stays active after U`).toBe(sc.name);
        expect(h2.hasFilletArc(f2.filletArcId), `${sc.name} must keep FILLET arc after U`).toBe(true);
        expect(h2.undoDepth, `${sc.name} must not pop prior undo after U`).toBe(f2.depth);
      }
    });
  }
});

describe('fortryd-alle-01: Guard test — no interactive command may ever fall out of the rule', () => {
  it('every interactive command in COMMAND_CATALOG (+ CLI variants) never returns cancel_and_undo and never undoes prior FILLET', () => {
    const doc = baseWorkbenchDoc();
    const extraCmds = ['-ARRAY', '-LAYER', 'BREAKATPOINT'];
    const allNames = Array.from(new Set([...COMMAND_CATALOG.map((c) => c.name), ...extraCmds]));
    const preSel = new Set(['l1']);

    for (const cmdName of allNames) {
      if (cmdName === 'SCALE') continue; // Owned by team/726-scale-reference-01
      for (const sel of [new Set<string>(), preSel]) {
        const started = startCommand(cmdName, doc, sel);
        const st = started.nextState;
        if (!st) continue;

        const action = classifyActiveCommandCtrlZ(st);
        expect(
          action,
          `Command ${cmdName} (sel=${sel.size}, mode=${st.mode ?? ''}, step=${st.step}) must NEVER return cancel_and_undo`,
        ).not.toBe('cancel_and_undo');

        if (!isOpenCliQuestionPrompt(st)) {
          expect(
            action,
            `Multi-step command ${cmdName} (sel=${sel.size}) must use step_undo`,
          ).toBe('step_undo');

          const uRes = undoActiveCommand(st, doc, null, 5);
          expect(
            uRes.undoRedo,
            `0-step Ctrl+Z in ${cmdName} must NEVER pop document undo stack`,
          ).toBeUndefined();
          expect(uRes.nextState?.name, `0-step Ctrl+Z in ${cmdName} stays in command`).toBe(st.name);

          if (!isFreeTextUndoStep(st) && st.name !== '-LAYER' && st.name !== 'TCASE') {
            const typedU = handleCommandInput(st, 'U', doc, null, 5);
            expect(
              typedU.logs?.join(' ') ?? '',
              `Typed U in ${cmdName} (sel=${sel.size}) must not be rejected as Invalid input`,
            ).not.toMatch(/Invalid input/i);
            expect(typedU.undoRedo, `0-step typed U in ${cmdName} must not pop document undo stack`).toBeUndefined();
          }
        }
      }
    }
  });
});

describe('fortryd-alle-01: Free-text U exemption, -LAYER/TCASE compatibility, Esc done summary, scripts/LISP', () => {
  it('U steps back at TEXT rotation and height without placing a U or changing drawing history', () => {
    const h = createHarness();
    h.start('TEXT');
    h.click(150, 150);
    const height = h.state?.prompt;
    const previousHeight = h.doc.settings.textHeight;
    h.input('37');
    expect(h.input('U').inCommandStepUndo).toBe(true);
    expect(h.state?.prompt).toBe(height);
    expect(h.doc.settings.textHeight).toBe(previousHeight);
    expect(h.input('u').inCommandStepUndo).toBe(true);
    expect(h.state?.step).toBe(0);
    expect(h.doc.entities.some((e) => e.type === 'text' && e.text === 'U')).toBe(false);
  });

  it('ARCTEXT accepts a literal U, then undoes just the new height and then the text step', () => {
    const h = createHarness();
    h.start('ARCTEXT', new Set(['a1']));
    h.input('U');
    expect(h.state?.pendingText).toBe('U');
    const before = h.state?.numbers;
    h.input('4');
    expect(h.input('U').inCommandStepUndo).toBe(true);
    expect(h.state?.numbers).toEqual(before);
    expect(h.state?.pendingText).toBe('U');
    h.input('U');
    expect(h.state?.step).toBe(0);
    expect(isFreeTextUndoStep(h.state!)).toBe(true);
  });

  it('TEXT and LEADER TEXT mode treat typed U as literal text while Ctrl+Z steps back safely', () => {
    const h = createHarness();
    const { filletArcId, depth } = h.seedFillet();

    h.start('TEXT');
    h.click(150, 150);
    h.input('');
    h.input('');
    expect(isFreeTextUndoStep(h.state!)).toBe(true);
    const placedU = h.input('U');
    expect(placedU.pushUndo).toBe(true);
    expect(h.doc.entities.some((e) => e.type === 'text' && e.text === 'U')).toBe(true);

    // TEXT height step: Ctrl+Z steps back to start point without touching FILLET
    h.start('TEXT');
    h.click(150, 150);
    const zText = h.ctrlZ();
    expect(zText.action).toBe('step_undo');
    expect(h.state?.name).toBe('TEXT');
    expect(h.state?.step).toBe(0);
    expect(h.hasFilletArc(filletArcId)).toBe(true);

    // LEADER TEXT mode: typing U creates leader with text "U"
    h.start('LEADER');
    h.click(150, 150);
    h.click(180, 180);
    h.input(''); // enter TEXT mode
    expect(h.state?.mode).toBe('TEXT');
    expect(isFreeTextUndoStep(h.state!)).toBe(true);
    const ldrU = h.input('U');
    expect(ldrU.pushUndo).toBe(true);

    // LEADER TEXT mode: Ctrl+Z steps back to point picking without touching FILLET
    h.start('LEADER');
    h.click(150, 150);
    h.click(180, 180);
    h.input(''); // enter TEXT mode
    expect(h.state?.mode).toBe('TEXT');
    const zLdr = h.ctrlZ();
    expect(zLdr.action).toBe('step_undo');
    expect(h.state?.name).toBe('LEADER');
    expect(h.state?.mode).toBeUndefined();
    expect(h.hasFilletArc(filletArcId)).toBe(true);
    expect(h.undoDepth).toBeGreaterThanOrEqual(depth);
  });

  it('-LAYER MENU keeps U = UNLOCK and TCASE keeps U = UPPER', () => {
    const doc = baseWorkbenchDoc();
    const lay = startCommand('-LAYER', doc, new Set()).nextState!;
    const layU = handleCommandInput(lay, 'U', doc, null, 5);
    expect(layU.nextState?.mode).toBe('UNLOCK');

    const tc = startCommand('TCASE', doc, new Set(['txt1'])).nextState!;
    const tcU = handleCommandInput(tc, 'U', doc, null, 5);
    expect(tcU.pushUndo).toBe(true);
    const nextDoc = tcU.docPatch!(doc);
    expect((nextDoc.entities.find((e) => e.id === 'txt1') as TextEntity).text).toBe('HELLO');
  });

  it('Esc after completed work reports Done + what was made instead of *Cancel*', () => {
    const h = createHarness();
    // FILLET with 0 corners -> null (*Cancel*)
    h.start('FILLET');
    expect(commandEscapeSummary(h.state)).toBeNull();
    // FILLET with 1 corner -> Done summary
    h.click(50, 0);
    h.click(100, 50);
    const filletDone = commandEscapeSummary(h.state);
    expect(filletDone).toBeTruthy();
    expect(filletDone).not.toContain('*Cancel*');
    expect(filletDone).toMatch(/^FILLET: Done/i);
    // After undoing that corner -> back to 0 completed -> null (*Cancel*)
    h.ctrlZ();
    expect(commandEscapeSummary(h.state)).toBeNull();

    // COPY with 2 copies -> Done summary
    h.start('COPY', new Set(['l1']));
    h.click(200, 0);
    h.click(200, 20);
    h.click(200, 40);
    const copyDone = commandEscapeSummary(h.state);
    expect(copyDone).toMatch(/^COPY: Done/i);
    expect(copyDone).toContain('2');

    // LINE with 2 segments -> Done summary
    h.start('LINE');
    h.click(0, 120);
    h.click(20, 120);
    h.click(20, 140);
    const lineDone = commandEscapeSummary(h.state);
    expect(lineDone).toMatch(/^LINE: Done/i);
    expect(lineDone).toContain('2');
  });

  it('Finished commands still produce 1 undo step, and scripts + AutoLISP work identically', () => {
    const h = createHarness();
    const { depth } = h.seedFillet();
    h.start('MOVE', new Set(['l1']));
    h.click(200, 0);
    h.click(210, 10);
    expect(h.state).toBeNull();
    expect(h.undoDepth).toBe(depth + 1);

    // Script with MIRROR, ROTATE, -LAYER U
    const scr = runCadScript('LINE 0,0 100,0\n\nROTATE L\n\n0,0 90\nMIRROR L\n\n0,0 0,100 N\n', createBlankDocument());
    expect(scr.error).toBeUndefined();
    expect(scr.doc.entities.filter((e) => e.type === 'line')).toHaveLength(2);

    // AutoLISP with MOVE
    const lisp = runAutoLisp('(command "LINE" \'(0 0) \'(50 0) "") (command "MOVE" (ssget "X") "" \'(0 0) \'(10 20))', createBlankDocument());
    expect(lisp.error).toBeUndefined();
    const moved = lisp.doc.entities.find((e) => e.type === 'line') as LineEntity;
    expect(moved.p1.x).toBeCloseTo(10, 6);
    expect(moved.p1.y).toBeCloseTo(20, 6);
  });

  it('All new step-undo and Esc done messages translate across all 13 languages (formal Sie/usted)', async () => {
    const sampleLines = [
      'MIRROR: Last picked object removed.',
      'MIRROR: First mirror point cleared.',
      'MIRROR: Second mirror point cleared.',
      'ROTATE: Reference angle cleared.',
      'ROTATE: Returned to rotation angle.',
      'STRETCH: First corner cleared.',
      'STRETCH: Stretch window cleared.',
      'BREAK: First break point cleared.',
      'CIRCLE: Center point cleared.',
      'DIMLINEAR: First point cleared.',
      'FILLET: Undid last fillet.',
      'FILLET: Done (1 corner rounded).',
      'FILLET: Done (2 corners rounded).',
      'COPY: Done (1 copy placed).',
      'COPY: Done (2 copies placed).',
      'OFFSET: Done (1 offset created).',
      'TRIM: Done (2 cuts made).',
      'EXTEND: Done (1 object extended).',
      'LINE: Done (3 segments drawn).',
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      if (lang === 'en') continue;
      for (const line of sampleLines) {
        const translated = historyRestLine(line, lang);
        expect(translated, `${lang}: ${line}`).toBeTruthy();
        expect(translated, `${lang} must differ from English: ${line}`).not.toBe(line);
      }
    }
  });
});
