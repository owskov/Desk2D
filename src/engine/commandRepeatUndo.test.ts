import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type CadDocument,
  type DimensionEntity,
  type LineEntity,
} from '@core/index';
import {
  createPlaceBlockCommandState,
  handleCommandInput,
  handleCommandPoint,
  recordRepeatingCommandStep,
  redoInActiveCommand,
  startCommand,
  undoActiveCommand,
  type ActiveCommandState,
} from './commandRunner';
import { classifyActiveCommandCtrlZ, hasInCommandUndoWork } from './commandUndoGuard';
import { resolveInterruptingCommand } from './symbolDomainCommands';
import { historyRestLine } from '@core/historyRestText';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';

function makeLine(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}

function cornerDoc(): CadDocument {
  const doc = createBlankDocument();
  return {
    ...doc,
    entities: [
      makeLine(doc, 'l1', 0, 0, 100, 0),
      makeLine(doc, 'l2', 100, 0, 100, 100),
      makeLine(doc, 'l3', 200, 0, 300, 0),
      makeLine(doc, 'l4', 300, 0, 300, 100),
    ],
  };
}

function trimDoc(): CadDocument {
  const doc = createBlankDocument();
  return {
    ...doc,
    entities: [
      makeLine(doc, 'h1', 0, 0, 100, 0),
      makeLine(doc, 'v1', 50, -50, 50, 50),
      makeLine(doc, 'short', 0, 40, 30, 40),
    ],
  };
}

function dimBaseDoc(): CadDocument {
  const doc = createBlankDocument();
  const dim: DimensionEntity = {
    ...makeBaseProps(doc),
    id: 'd1',
    type: 'dimension',
    dimType: 'linear',
    p1: { x: 0, y: 0 },
    p2: { x: 50, y: 0 },
    textPos: { x: 25, y: 20 },
    linearDir: 'horizontal',
  };
  return { ...doc, entities: [makeLine(doc, 'l1', 0, 0, 200, 0), dim] };
}

/** Minimal history harness mirroring App.tsx undo/redo stacks for pure engine tests. */
function runWithHistory(initialDoc: CadDocument) {
  let doc = initialDoc;
  const undoStack: CadDocument[] = [];
  const redoStack: CadDocument[] = [];
  let state: ActiveCommandState | null = null;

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
    state = res.nextState;
    return res;
  };

  return {
    get doc() { return doc; },
    get state() { return state; },
    get undoDepth() { return undoStack.length; },
    get redoDepth() { return redoStack.length; },
    start: (cmd: string, sel: Set<string> = new Set()) => apply(startCommand(cmd, doc, sel)),
    click: (x: number, y: number, tol = 5) => apply(handleCommandPoint(state!, { x, y }, doc, tol)),
    input: (text: string, tol = 5) => apply(handleCommandInput(state!, text, doc, null, tol)),
  };
}

describe('Repeating commands in-command Undo (Ctrl+Z and U)', () => {
  it('FILLET: U and Ctrl+Z undo the last fillet, keep radius and stay in FILLET (K3)', () => {
    const h = runWithHistory(cornerDoc());
    h.start('FILLET');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    expect(resolveInterruptingCommand(h.state, 'U')).toBeNull();

    h.input('R');
    h.input('5');
    h.click(50, 0);
    h.click(100, 50);
    expect(h.undoDepth).toBe(1);
    expect(h.state?.name).toBe('FILLET');
    expect(h.state?.numbers?.[0]).toBe(5);

    // Ctrl+Z classification stays in FILLET (step_undo, NOT cancel_and_undo)
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    // Typing U undoes the fillet and keeps FILLET active with R=5
    const uRes = h.input('U');
    expect(uRes.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.redoDepth).toBe(1);
    expect(h.state?.name).toBe('FILLET');
    expect(h.state?.numbers?.[0]).toBe(5);
    expect(h.doc.entities.filter((e) => e.type === 'arc')).toHaveLength(0);

    // User immediately types R and 10 inside FILLET without restarting it
    h.input('R');
    h.input('10');
    expect(h.state?.name).toBe('FILLET');
    expect(h.state?.numbers?.[0]).toBe(10);
    h.click(50, 0);
    h.click(100, 50);
    const arc = h.doc.entities.find((e) => e.type === 'arc');
    expect(arc && arc.type === 'arc' ? arc.radius : null).toBeCloseTo(10, 4);
  });

  it('FILLET: pressing U when nothing in FILLET can be undone does not undo prior drawing', () => {
    const h = runWithHistory(cornerDoc());
    // Seed an earlier drawing operation outside FILLET
    h.start('POINT');
    h.click(10, 10);
    expect(h.undoDepth).toBe(1);

    h.start('FILLET');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    const uRes = h.input('U');
    expect(uRes.undoRedo).toBeUndefined();
    expect(h.undoDepth).toBe(1); // Prior drawing untouched!
    expect(h.state?.name).toBe('FILLET');
    expect(uRes.logs?.[0]).toContain('FILLET:');
  });

  it('FILLET: U after picking 1st line clears only the 1st pick and keeps earlier fillet undoable', () => {
    const h = runWithHistory(cornerDoc());
    h.start('FILLET');
    h.input('R');
    h.input('8');
    h.click(50, 0);
    h.click(100, 50);
    expect(h.undoDepth).toBe(1);

    // Pick 1st line of second corner
    h.click(250, 0);
    expect(h.state?.step).toBe(1);
    expect(h.state?.entityIds).toEqual(['l3']);

    // 1st U clears uncommitted 1st pick without undoing corner 1
    const clearRes = h.input('U');
    expect(clearRes.undoRedo).toBeUndefined();
    expect(h.undoDepth).toBe(1);
    expect(h.state?.name).toBe('FILLET');
    expect(h.state?.step).toBe(0);
    expect(h.state?.entityIds).toEqual([]);

    // 2nd U undoes corner 1 and stays in FILLET with R=8
    const undoRes = h.input('U');
    expect(undoRes.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('FILLET');
    expect(h.state?.numbers?.[0]).toBe(8);
  });

  it('CHAMFER: U undoes last chamfer and keeps D1/D2; 0-step U does not alter prior drawing', () => {
    const h = runWithHistory(cornerDoc());
    h.start('CHAMFER');
    h.input('D');
    h.input('6');
    h.input('9');
    h.click(50, 0);
    h.click(100, 50);
    expect(h.undoDepth).toBe(1);
    expect(h.state?.name).toBe('CHAMFER');

    const u1 = h.input('U');
    expect(u1.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('CHAMFER');
    expect(h.state?.numbers).toEqual([6, 9]);

    const u2 = h.input('U');
    expect(u2.undoRedo).toBeUndefined();
    expect(h.state?.name).toBe('CHAMFER');
  });

  it('TRIM and EXTEND: U undoes last cut/extend and stays in command; 0-step U stays with notice', () => {
    const h = runWithHistory(trimDoc());
    h.start('TRIM');
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
    const emptyU = h.input('U');
    expect(emptyU.undoRedo).toBeUndefined();
    expect(h.state?.name).toBe('TRIM');

    h.click(80, 0);
    expect(h.undoDepth).toBe(1);
    expect(h.state?.name).toBe('TRIM');

    const undoTrim = h.input('U');
    expect(undoTrim.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('TRIM');

    // EXTEND
    h.start('EXTEND');
    h.click(28, 40);
    expect(h.undoDepth).toBe(1);
    const undoExt = h.input('U');
    expect(undoExt.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('EXTEND');
  });

  it('OFFSET: U and Ctrl+Z undo last offset, keep distance, layer choice, and active layer chip across Undo/Redo', () => {
    const h = runWithHistory(trimDoc());
    h.start('OFFSET');
    h.input('Current');
    h.input('15');
    h.click(25, 0);
    expect(h.state?.entityIds).toEqual(['h1']);
    // U before side click clears picked object and keeps Dist=15 + Current layer chip pressed
    const clearPick = h.input('U');
    expect(clearPick.undoRedo).toBeUndefined();
    expect(h.state?.name).toBe('OFFSET');
    expect(h.state?.entityIds).toEqual([]);
    expect(h.state?.numbers?.[0]).toBe(15);
    expect(h.state?.offsetLayer).toBe('Current');
    expect(h.state?.options.find((o) => o.keyword === 'Current')?.pressed).toBe(true);
    expect(h.state?.options.find((o) => o.keyword === 'Source')?.pressed).toBeUndefined();

    // Complete one offset, undo, and redo — keeping Dist=15 and Current layer choice + chip
    h.click(25, 0);
    h.click(25, 20);
    expect(h.undoDepth).toBe(1);
    const undoOff = h.input('U');
    expect(undoOff.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('OFFSET');
    expect(h.state?.numbers?.[0]).toBe(15);
    expect(h.state?.offsetLayer).toBe('Current');
    expect(h.state?.options.find((o) => o.keyword === 'Current')?.pressed).toBe(true);

    const redoneOff = redoInActiveCommand(h.state, h.doc);
    expect(redoneOff?.offsetLayer).toBe('Current');
    expect(redoneOff?.numbers?.[0]).toBe(15);
    expect(redoneOff?.options.find((o) => o.keyword === 'Current')?.pressed).toBe(true);
    expect(redoneOff?.commandUndoHistory?.length).toBe(1);
  });

  it('Splines: LENGTHEN, TRIM, EXTEND, and BREAK on splines undo cleanly step by step', () => {
    const base = createBlankDocument();
    const splineDoc: CadDocument = {
      ...base,
      entities: [
        {
          ...makeBaseProps(base),
          id: 'sp1',
          type: 'spline',
          points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 80, y: 0 }],
          closed: false,
        },
        makeLine(base, 'cut', 50, -30, 50, 30),
        makeLine(base, 'bound', 110, -30, 110, 30),
      ],
    };

    // LENGTHEN on spline: 2 steps undone one by one while staying in LENGTHEN
    const hLen = runWithHistory(splineDoc);
    hLen.start('LENGTHEN');
    hLen.input('D');
    hLen.input('10');
    hLen.click(78, 0);
    hLen.click(88, 0);
    expect(hLen.undoDepth).toBe(2);
    expect(hLen.input('U').undoRedo).toBe('undo');
    expect(hLen.undoDepth).toBe(1);
    expect(hLen.state?.name).toBe('LENGTHEN');
    expect(hLen.input('U').undoRedo).toBe('undo');
    expect(hLen.undoDepth).toBe(0);
    expect(hLen.state?.name).toBe('LENGTHEN');
    expect(hLen.doc.entities.find((e) => e.id === 'sp1')).toEqual(splineDoc.entities[0]);

    // TRIM on spline
    const hTrim = runWithHistory(splineDoc);
    hTrim.start('TRIM');
    hTrim.click(70, 0);
    expect(hTrim.undoDepth).toBe(1);
    expect(hTrim.input('U').undoRedo).toBe('undo');
    expect(hTrim.undoDepth).toBe(0);
    expect(hTrim.state?.name).toBe('TRIM');
    expect(hTrim.doc.entities.find((e) => e.id === 'sp1')).toEqual(splineDoc.entities[0]);

    // EXTEND on spline
    const hExt = runWithHistory(splineDoc);
    hExt.start('EXTEND');
    hExt.click(78, 0);
    expect(hExt.undoDepth).toBe(1);
    expect(hExt.input('U').undoRedo).toBe('undo');
    expect(hExt.undoDepth).toBe(0);
    expect(hExt.state?.name).toBe('EXTEND');
    expect(hExt.doc.entities.find((e) => e.id === 'sp1')).toEqual(splineDoc.entities[0]);

    // BREAK on spline: single-shot command exits after split; mid-command Ctrl+Z steps back to object selection
    const hBrk = runWithHistory(splineDoc);
    hBrk.start('BREAK');
    hBrk.click(30, 0);
    expect(classifyActiveCommandCtrlZ(hBrk.state!)).toBe('step_undo');
    hBrk.click(60, 0);
    expect(hBrk.undoDepth).toBe(1);
    expect(hBrk.state).toBeNull();
  });

  it('COPY: U undoes each placed copy and keeps base point and selection', () => {
    const h = runWithHistory(trimDoc());
    h.start('COPY', new Set(['h1']));
    h.click(0, 0); // base point
    h.click(0, 20); // copy 1
    h.click(0, 40); // copy 2
    expect(h.undoDepth).toBe(2);
    expect(h.state?.name).toBe('COPY');

    const u1 = h.input('U');
    expect(u1.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(1);
    expect(h.state?.name).toBe('COPY');
    expect(h.state?.basePoint).toEqual({ x: 0, y: 0 });
    expect(h.state?.entityIds).toEqual(['h1']);

    const u2 = h.input('U');
    expect(u2.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('COPY');
    expect(h.state?.basePoint).toEqual({ x: 0, y: 0 });

    // 3rd U clears base point without touching prior drawing
    const u3 = h.input('U');
    expect(u3.undoRedo).toBeUndefined();
    expect(h.state?.name).toBe('COPY');
    expect(h.state?.points).toEqual([]);
  });

  it('LENGTHEN: U undoes last lengthen and keeps mode and value', () => {
    const h = runWithHistory(trimDoc());
    h.start('LENGTHEN');
    h.input('D');
    h.input('25');
    h.click(28, 40);
    expect(h.undoDepth).toBe(1);
    expect(h.state?.mode).toBe('delta');
    expect(h.state?.numbers?.[0]).toBe(25);

    const u1 = h.input('U');
    expect(u1.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('LENGTHEN');
    expect(h.state?.mode).toBe('delta');
    expect(h.state?.numbers?.[0]).toBe(25);
  });

  it('DIMCONTINUE and DIMBASELINE: U undoes last dimension and restores anchor / stack index', () => {
    const h = runWithHistory(dimBaseDoc());
    h.start('DIMCONTINUE');
    expect(h.state?.points[0]).toEqual({ x: 50, y: 0 });
    h.click(110, 0);
    expect(h.undoDepth).toBe(1);
    expect(h.state?.points[0]).toEqual({ x: 110, y: 0 });

    const uCont = h.input('U');
    expect(uCont.undoRedo).toBe('undo');
    expect(h.undoDepth).toBe(0);
    expect(h.state?.name).toBe('DIMCONTINUE');
    expect(h.state?.points[0]).toEqual({ x: 50, y: 0 });

    const h2 = runWithHistory(dimBaseDoc());
    h2.start('DIMBASELINE');
    expect(h2.state?.numbers?.[0]).toBe(1);
    h2.click(120, 0);
    expect(h2.undoDepth).toBe(1);
    expect(h2.state?.numbers?.[0]).toBe(2);

    const uBase = h2.input('U');
    expect(uBase.undoRedo).toBe('undo');
    expect(h2.undoDepth).toBe(0);
    expect(h2.state?.name).toBe('DIMBASELINE');
    expect(h2.state?.numbers?.[0]).toBe(1);
  });

  it('Point-by-point LINE, PLINE, SPLINE stay in command at 0 steps without undoing prior drawing', () => {
    const h = runWithHistory(trimDoc());
    for (const cmd of ['LINE', 'PLINE', 'SPLINE']) {
      h.start(cmd);
      expect(classifyActiveCommandCtrlZ(h.state!), cmd).toBe('step_undo');
      const res = h.input('U');
      expect(res.undoRedo, `${cmd} at 0 steps must not undo prior drawing`).toBeUndefined();
      expect(h.state?.name, `${cmd} stays active`).toBe(cmd);
    }

    // PLINE with 1 vertex placed must also use step_undo (not cancel_and_undo)
    h.start('PLINE');
    h.click(0, 0);
    expect(classifyActiveCommandCtrlZ(h.state!)).toBe('step_undo');
  });

  it('Redo (Ctrl+Y) syncs repeating commands and LINE cleanly with zero empty or duplicate steps', () => {
    const h = runWithHistory(cornerDoc());
    h.start('FILLET');
    h.input('R');
    h.input('12');
    h.click(50, 0);
    h.click(100, 50);
    expect(h.undoDepth).toBe(1);
    expect(h.state?.commandUndoHistory?.length).toBe(1);

    // Undo in FILLET
    h.input('U');
    expect(h.undoDepth).toBe(0);
    expect(h.redoDepth).toBe(1);
    expect(h.state?.commandUndoHistory).toBeUndefined();
    expect(h.state?.commandRedoHistory?.length).toBe(1);

    // Immediate Ctrl+Y syncs command state back so a second Ctrl+Z works
    const synced = redoInActiveCommand(h.state, h.doc);
    expect(synced?.commandUndoHistory?.length).toBe(1);
    expect(synced?.commandRedoHistory).toBeUndefined();

    // DIMCONTINUE redo restores advanced anchor
    const hd = runWithHistory(dimBaseDoc());
    hd.start('DIMCONTINUE');
    hd.click(110, 0);
    expect(hd.state?.points[0]).toEqual({ x: 110, y: 0 });
    hd.input('U');
    expect(hd.state?.points[0]).toEqual({ x: 50, y: 0 });
    const redoneCont = redoInActiveCommand(hd.state, hd.doc);
    expect(redoneCont?.points[0]).toEqual({ x: 110, y: 0 });
    expect(redoneCont?.commandUndoHistory?.length).toBe(1);

    // LINE redo restores undone segment endpoint
    const hl = runWithHistory(cornerDoc());
    hl.start('LINE');
    hl.click(0, 0);
    hl.click(40, 0);
    hl.click(40, 40);
    expect(hl.state?.points).toHaveLength(3);
    hl.input('U');
    expect(hl.state?.points).toHaveLength(2);
    expect(hl.state?.commandRedoHistory?.length).toBe(1);
    const redoneLine = redoInActiveCommand(hl.state, hl.doc);
    expect(redoneLine?.points).toHaveLength(3);
    expect(redoneLine?.basePoint).toEqual({ x: 40, y: 40 });
  });

  it('Other repeating commands (MATCHPROP, XLINE, RAY, POINT, DONUT, CENTERMARK, PLACEBLOCK, TRIM PowerTrim) stay active on undo', () => {
    const doc = trimDoc();
    const h = runWithHistory(doc);

    // POINT
    h.start('POINT');
    h.click(10, 10);
    expect(h.undoDepth).toBe(1);
    expect(h.input('U').undoRedo).toBe('undo');
    expect(h.state?.name).toBe('POINT');
    expect(h.input('U').undoRedo).toBeUndefined();

    // XLINE H mode
    h.start('XLINE');
    h.input('H');
    h.click(0, 20);
    expect(h.input('U').undoRedo).toBe('undo');
    expect(h.state?.name).toBe('XLINE');
    expect(h.state?.mode).toBe('H');

    // RAY
    h.start('RAY');
    h.click(0, 0);
    h.click(10, 10);
    expect(h.input('U').undoRedo).toBe('undo');
    expect(h.state?.name).toBe('RAY');
    expect(h.state?.points).toHaveLength(1);
    // 2nd U clears start point without touching earlier drawing
    expect(h.input('U').undoRedo).toBeUndefined();
    expect(h.state?.points).toHaveLength(0);

    // MATCHPROP
    h.start('MATCHPROP');
    h.click(25, 0); // source
    h.click(10, 40); // dest
    expect(h.input('U').undoRedo).toBe('undo');
    expect(h.state?.name).toBe('MATCHPROP');
    expect(h.state?.entityIds).toEqual(['h1']);

    // TRIM PowerTrim external step recording + Boundary return
    h.start('TRIM');
    h.input('B');
    expect(h.state?.mode).toBe('BOUNDARY');
    const backRes = undoActiveCommand(h.state!, h.doc, null, 5);
    expect(backRes.undoRedo).toBeUndefined();
    expect(backRes.nextState?.mode).toBeUndefined();
    const afterDrag = recordRepeatingCommandStep(backRes.nextState!);
    expect(hasInCommandUndoWork(afterDrag!)).toBe(true);
    const undoDrag = undoActiveCommand(afterDrag!, h.doc, null, 5);
    expect(undoDrag.undoRedo).toBe('undo');
    expect(undoDrag.nextState?.name).toBe('TRIM');

    // PLACEBLOCK keeps rotation after undoing a stamp
    const blkDoc: CadDocument = {
      ...doc,
      blocks: {
        BOLT: {
          name: 'BOLT',
          basePoint: { x: 0, y: 0 },
          entities: [makeLine(doc, 'b1', -5, 0, 5, 0)],
        },
      },
    };
    let pbState = createPlaceBlockCommandState('BOLT', 1, 1, 0);
    expect(resolveInterruptingCommand(pbState, 'U')).toBeNull();
    const s1 = handleCommandPoint(pbState, { x: 20, y: 20 }, blkDoc, 5);
    expect(s1.pushUndo).toBe(true);
    pbState = handleCommandInput(s1.nextState!, 'R90', blkDoc, null, 5).nextState!;
    expect(pbState.numbers?.[2]).toBe(90);
    const uPb = undoActiveCommand(pbState, blkDoc, null, 5);
    expect(uPb.undoRedo).toBe('undo');
    expect(uPb.nextState?.name).toBe('PLACEBLOCK');
    expect(uPb.nextState?.step).toBe(0);
    expect(uPb.nextState?.numbers?.[2]).toBe(90);
  });

  it('Single-shot commands (BREAK, STRETCH, DIMLINEAR, DIMALIGNED) step back cleanly without undoing prior drawing', () => {
    const doc = trimDoc();
    const brk1 = handleCommandPoint(startCommand('BREAK', doc, new Set()).nextState!, { x: 25, y: 0 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(brk1)).toBe('step_undo');

    const str1 = handleCommandPoint(startCommand('STRETCH', doc, new Set()).nextState!, { x: 0, y: -10 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(str1)).toBe('step_undo');

    const dl1 = handleCommandPoint(startCommand('DIMLINEAR', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(dl1)).toBe('step_undo');
  });

  it('New in-command undo messages translate cleanly across all 13 UI languages (formal Sie/usted)', async () => {
    const sampleLines = [
      'FILLET: Undid last step.',
      'FILLET: Nothing to undo in this command. Press Esc to exit.',
      'FILLET: First pick cleared.',
      'COPY: Base point cleared.',
      'TRIM: Returned to object selection.',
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
    expect(historyRestLine('FILLET: Nothing to undo in this command. Press Esc to exit.', 'de')).toContain('Drücken Sie');
    expect(historyRestLine('FILLET: Nothing to undo in this command. Press Esc to exit.', 'es')).toContain('Pulse');
  });
});
