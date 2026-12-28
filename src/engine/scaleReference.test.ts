import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  withTypedCommaMode,
  type CadDocument,
  type LineEntity,
} from '@core/index';
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(b.x - a.x, b.y - a.y);
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { runAutoLisp } from '../libs/scripting/lisp';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  undoActiveCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { classifyActiveCommandCtrlZ, hasInCommandUndoWork } from './commandUndoGuard';
import { commandStepCommaRole } from './commandStepComma';
import { resolveCursorEntry } from './cursorEntry';

function docWithLine(p1 = { x: 100, y: 50 }, p2 = { x: 190, y: 50 }) {
  const doc = createBlankDocument();
  const line: LineEntity = { ...makeBaseProps(doc), id: 'l1', type: 'line', p1, p2 };
  doc.entities = [line];
  return { doc, line };
}

function lineOf(doc: CadDocument, idx = 0): LineEntity {
  const ent = doc.entities[idx];
  if (!ent || ent.type !== 'line') throw new Error(`Expected line at index ${idx}`);
  return ent;
}

describe('SCALE Reference (2-point reference, Points, preview, undo, commas/fractions, scripts, LISP)', () => {
  // AutoCAD LT 2027 accoreconsole facit #1:
  // _LINE 100,50 190,50 -> _SCALE _L "" 0,0 _R 100,50 190,50 200
  // Result: from (222.2222, 111.1111) to (422.2222, 111.1111), Length = 200.0000
  it('facit #1: measures old length between two points away from base point, then scales to typed new length', () => {
    const { doc, line } = docWithLine({ x: 100, y: 50 }, { x: 190, y: 50 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;
    expect(s.mode).toBe('REF_BASE');
    expect(s.basePoint).toBeNull();

    // First click picks first reference point, does NOT finish reference measurement or scale anything!
    const r1 = handleCommandPoint(s, { x: 100, y: 50 }, doc, 0);
    expect(r1.docPatch).toBeUndefined();
    expect(r1.nextState?.mode).toBe('REF_SECOND');
    expect(r1.nextState?.basePoint).toEqual({ x: 100, y: 50 });

    // Preview during REF_SECOND only draws rubber-band from p1 to cursor, never scales entities yet
    const prevSecond = computeCommandPreview(r1.nextState!, { x: 190, y: 50 }, doc);
    expect(prevSecond.entities).toEqual([]);
    expect(prevSecond.rubberBands).toEqual([{ p1: { x: 100, y: 50 }, p2: { x: 190, y: 50 } }]);

    // Second click completes reference measurement (90 mm) and asks for new length
    const r2 = handleCommandPoint(r1.nextState!, { x: 190, y: 50 }, doc, 0);
    expect(r2.docPatch).toBeUndefined();
    expect(r2.nextState?.mode).toBe('REF_NEW');
    expect(r2.nextState?.basePoint).toEqual({ x: 0, y: 0 });
    expect(r2.nextState?.numbers?.[0]).toBeCloseTo(90, 9);
    expect(r2.nextState?.prompt).toContain('Ref=90');
    expect(r2.nextState?.options.some((o) => o.keyword === 'P')).toBe(true);

    // Preview during REF_NEW shows the exact scaled geometry before clicking/confirming
    const prevNewTyped = computeCommandPreview(r2.nextState!, { x: 10, y: 0 }, doc, undefined, { newLength: 200 });
    expect(prevNewTyped.entities).toHaveLength(1);
    const ghost = prevNewTyped.entities[0] as LineEntity;
    expect(dist(ghost.p1, ghost.p2)).toBeCloseTo(200, 6);
    expect(ghost.p1.x).toBeCloseTo(2000 / 9, 4);
    expect(ghost.p1.y).toBeCloseTo(1000 / 9, 4);

    // Typed new length 200 finishes scaling
    const done = handleCommandInput(r2.nextState!, '200', doc, null, 0);
    expect(done.nextState).toBeNull();
    expect(done.pushUndo).toBe(true);
    const out = lineOf(done.docPatch!(doc));
    expect(out.p1.x).toBeCloseTo(222.222222, 4);
    expect(out.p1.y).toBeCloseTo(111.111111, 4);
    expect(out.p2.x).toBeCloseTo(422.222222, 4);
    expect(out.p2.y).toBeCloseTo(111.111111, 4);
    expect(dist(out.p1, out.p2)).toBeCloseTo(200, 6);
  });

  // AutoCAD LT 2027 accoreconsole facit #2:
  // _LINE 10,20 100,20 -> _SCALE _L "" 10,20 _R 10,20 100,20 _P 300,10 300,210
  // Result: (10,20) to (210,20), Length = 200.0000
  it('facit #2: allows clicking base point as 1st ref point, and supports 2-point new length via Points (P)', () => {
    const { doc, line } = docWithLine({ x: 10, y: 20 }, { x: 100, y: 20 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 10, y: 20 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;

    // Clicking the base point itself as the 1st reference point MUST be allowed
    const r1 = handleCommandPoint(s, { x: 10, y: 20 }, doc, 0);
    expect(r1.nextState?.mode).toBe('REF_SECOND');
    expect(r1.nextState?.basePoint).toEqual({ x: 10, y: 20 });

    const r2 = handleCommandPoint(r1.nextState!, { x: 100, y: 20 }, doc, 0);
    expect(r2.nextState?.mode).toBe('REF_NEW');
    expect(r2.nextState?.numbers?.[0]).toBeCloseTo(90, 9);

    // Choose Points (P) for 2-point new length
    const pMode = handleCommandInput(r2.nextState!, 'P', doc, null, 0);
    expect(pMode.nextState?.mode).toBe('REF_NEW_FIRST');
    expect(pMode.nextState?.basePoint).toBeNull();
    expect(pMode.nextState?.prompt).toContain('Ref=90');

    // Preview at REF_NEW_FIRST draws nothing yet
    expect(computeCommandPreview(pMode.nextState!, { x: 300, y: 10 }, doc).entities).toEqual([]);

    // Pick 1st new-length point
    const np1 = handleCommandPoint(pMode.nextState!, { x: 300, y: 10 }, doc, 0);
    expect(np1.nextState?.mode).toBe('REF_NEW_SECOND');
    expect(np1.nextState?.basePoint).toEqual({ x: 300, y: 10 });

    // Preview at REF_NEW_SECOND scales around base point (10,20) by dist(n1, cursor) / 90
    const prevPts = computeCommandPreview(np1.nextState!, { x: 300, y: 210 }, doc);
    expect(prevPts.entities).toHaveLength(1);
    const ghost = prevPts.entities[0] as LineEntity;
    expect(ghost.p1).toEqual({ x: 10, y: 20 });
    expect(ghost.p2.x).toBeCloseTo(210, 6);
    expect(ghost.p2.y).toBeCloseTo(20, 6);
    expect(prevPts.rubberBands).toEqual([{ p1: { x: 300, y: 10 }, p2: { x: 300, y: 210 } }]);

    // Pick 2nd new-length point (distance 200)
    const done = handleCommandPoint(np1.nextState!, { x: 300, y: 210 }, doc, 0);
    expect(done.nextState).toBeNull();
    const out = lineOf(done.docPatch!(doc));
    expect(out.p1.x).toBeCloseTo(10, 6);
    expect(out.p1.y).toBeCloseTo(20, 6);
    expect(out.p2.x).toBeCloseTo(210, 6);
    expect(out.p2.y).toBeCloseTo(20, 6);
    expect(dist(out.p1, out.p2)).toBeCloseTo(200, 6);
  });

  // AutoCAD LT 2027 accoreconsole facit #3:
  // _LINE 0,0 50,0 -> _SCALE _L "" 0,0 _R 50 125 -> (0,0)-(125,0)
  it('facit #3: numeric old length and numeric new length work unchanged', () => {
    const { doc, line } = docWithLine({ x: 0, y: 0 }, { x: 50, y: 0 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;
    s = handleCommandInput(s, '50', doc, null, 0).nextState!;
    expect(s.mode).toBe('REF_NEW');
    const done = handleCommandInput(s, '125', doc, null, 0);
    const out = lineOf(done.docPatch!(doc));
    expect(out.p2.x).toBeCloseTo(125, 6);
  });

  // AutoCAD LT 2027 accoreconsole facit #4:
  // _LINE 20,0 80,0 -> _SCALE _L "" 20,0 _R 20,0 80,0 140,0 -> (20,0)-(140,0), Length=120
  it('facit #4: 2-point old length followed by single click from base point scales to distance from base point', () => {
    const { doc, line } = docWithLine({ x: 20, y: 0 }, { x: 80, y: 0 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 20, y: 0 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;
    s = handleCommandPoint(s, { x: 20, y: 0 }, doc, 0).nextState!;
    s = handleCommandPoint(s, { x: 80, y: 0 }, doc, 0).nextState!;
    expect(s.mode).toBe('REF_NEW');
    const done = handleCommandPoint(s, { x: 140, y: 0 }, doc, 0);
    const out = lineOf(done.docPatch!(doc));
    expect(out.p1.x).toBeCloseTo(20, 6);
    expect(out.p2.x).toBeCloseTo(140, 6);
    expect(dist(out.p1, out.p2)).toBeCloseTo(120, 6);
  });

  // AutoCAD LT 2027 accoreconsole facit #5:
  // _LINE 0,0 40,30 -> _SCALE _L "" 0,0 _C _R 0,0 40,30 _P 100,0 200,0 -> original (len 50) + copy (len 100)
  it('facit #5: Copy (C) + Reference 2-point + Points (P) preserves original and scales copy', () => {
    const { doc, line } = docWithLine({ x: 0, y: 0 }, { x: 40, y: 30 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'C', doc, null, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    s = handleCommandPoint(s, { x: 40, y: 30 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'P', doc, null, 0).nextState!;
    s = handleCommandPoint(s, { x: 100, y: 0 }, doc, 0).nextState!;
    const done = handleCommandPoint(s, { x: 200, y: 0 }, doc, 0);
    const nextDoc = done.docPatch!(doc);
    expect(nextDoc.entities).toHaveLength(2);
    expect(dist(lineOf(nextDoc, 0).p1, lineOf(nextDoc, 0).p2)).toBeCloseTo(50, 6);
    expect(lineOf(nextDoc, 1).p2.x).toBeCloseTo(80, 6);
    expect(lineOf(nextDoc, 1).p2.y).toBeCloseTo(60, 6);
    expect(dist(lineOf(nextDoc, 1).p1, lineOf(nextDoc, 1).p2)).toBeCloseTo(100, 6);
  });

  it('rejects two identical points in REF_SECOND and REF_NEW_SECOND with a short message and keeps the command active', () => {
    const { doc, line } = docWithLine({ x: 10, y: 10 }, { x: 60, y: 10 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 10, y: 10 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;
    s = handleCommandPoint(s, { x: 10, y: 10 }, doc, 0).nextState!;
    expect(s.mode).toBe('REF_SECOND');

    const dupRef = handleCommandPoint(s, { x: 10, y: 10 }, doc, 0);
    expect(dupRef.nextState).toBe(s);
    expect(dupRef.docPatch).toBeUndefined();
    expect(dupRef.logs).toEqual(['SCALE: Pick two different points.']);

    // Continue cleanly with valid 2nd point -> REF_NEW -> P -> 1st point -> identical 2nd point rejected
    s = handleCommandPoint(s, { x: 60, y: 10 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'P', doc, null, 0).nextState!;
    s = handleCommandPoint(s, { x: 50, y: 50 }, doc, 0).nextState!;
    expect(s.mode).toBe('REF_NEW_SECOND');

    const dupNew = handleCommandPoint(s, { x: 50, y: 50 }, doc, 0);
    expect(dupNew.nextState).toBe(s);
    expect(dupNew.docPatch).toBeUndefined();
    expect(dupNew.logs).toEqual(['SCALE: Pick two different points.']);

    // Valid 2nd point finishes
    const done = handleCommandPoint(s, { x: 150, y: 50 }, doc, 0);
    expect(dist(lineOf(done.docPatch!(doc)).p1, lineOf(done.docPatch!(doc)).p2)).toBeCloseTo(100, 6);
  });

  it('supports in-command Undo (U and Ctrl+Z classification) across every SCALE Reference sub-step', () => {
    const { doc, line } = docWithLine({ x: 0, y: 0 }, { x: 90, y: 0 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    const base = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    const refBase = handleCommandInput(base, 'R', doc, null, 0).nextState!;
    const refSecond = handleCommandPoint(refBase, { x: 0, y: 0 }, doc, 0).nextState!;
    const refNew = handleCommandPoint(refSecond, { x: 90, y: 0 }, doc, 0).nextState!;
    const refNewFirst = handleCommandInput(refNew, 'P', doc, null, 0).nextState!;
    const refNewSecond = handleCommandPoint(refNewFirst, { x: 10, y: 10 }, doc, 0).nextState!;

    for (const st of [base, refBase, refSecond, refNew, refNewFirst, refNewSecond]) {
      expect(classifyActiveCommandCtrlZ(st), `Ctrl+Z in mode=${st.mode}`).toBe('step_undo');
      expect(hasInCommandUndoWork(st), `hasInCommandUndoWork in mode=${st.mode}`).toBe(true);
    }

    // undoActiveCommand (Ctrl+Z / Undo button path from team/713) steps back cleanly
    expect(undoActiveCommand(refNewSecond, doc, null, 0).nextState?.mode).toBe('REF_NEW_FIRST');
    expect(undoActiveCommand(refSecond, doc, null, 0).nextState?.mode).toBe('REF_BASE');

    // Walk backwards step by step with U
    const u1 = handleCommandInput(refNewSecond, 'U', doc, null, 0);
    expect(u1.nextState?.mode).toBe('REF_NEW_FIRST');
    expect(u1.nextState?.numbers?.[0]).toBeCloseTo(90, 9);

    const u2 = handleCommandInput(u1.nextState!, 'U', doc, null, 0);
    expect(u2.nextState?.mode).toBe('REF_NEW');
    expect(u2.nextState?.numbers?.[0]).toBeCloseTo(90, 9);
    expect(u2.nextState?.basePoint).toEqual({ x: 0, y: 0 });

    const u3 = handleCommandInput(u2.nextState!, 'U', doc, null, 0);
    expect(u3.nextState?.mode).toBe('REF_BASE');
    expect(u3.nextState?.basePoint).toBeNull();

    // Also test U from REF_SECOND -> REF_BASE
    const uSecond = handleCommandInput(refSecond, 'U', doc, null, 0);
    expect(uSecond.nextState?.mode).toBe('REF_BASE');
    expect(uSecond.nextState?.basePoint).toBeNull();

    // U from REF_BASE -> factor mode
    const u4 = handleCommandInput(u3.nextState!, 'U', doc, null, 0);
    expect(u4.nextState?.mode).toBeUndefined();
    expect(u4.nextState?.step).toBe(1);
    expect(u4.nextState?.basePoint).toEqual({ x: 0, y: 0 });

    // U from factor mode -> base point step 0
    const u5 = handleCommandInput(u4.nextState!, 'U', doc, null, 0);
    expect(u5.nextState?.step).toBe(0);
    expect(u5.nextState?.points).toEqual([]);
  });

  it('supports decimal comma and fractions in reference length and new length', () => {
    const { doc, line } = docWithLine({ x: 0, y: 0 }, { x: 90, y: 0 });
    let s = startCommand('SCALE', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;

    // Decimal comma in decimal mode: old = 12,5 -> new = 37,5 (factor 3)
    const rComma = withTypedCommaMode('decimal', () => {
      const a = handleCommandInput(s, '12,5', doc, null, 0).nextState!;
      expect(a.mode).toBe('REF_NEW');
      expect(a.numbers?.[0]).toBeCloseTo(12.5, 9);
      return handleCommandInput(a, '37,5', doc, null, 0);
    }).result;
    expect(dist(lineOf(rComma.docPatch!(doc)).p1, lineOf(rComma.docPatch!(doc)).p2)).toBeCloseTo(270, 6);

    // Fractions: old = 3/4, new = 3/2 (factor 2)
    const aFrac = handleCommandInput(s, '3/4', doc, null, 0).nextState!;
    expect(aFrac.numbers?.[0]).toBeCloseTo(0.75, 9);
    const doneFrac = handleCommandInput(aFrac, '3/2', doc, null, 0);
    expect(dist(lineOf(doneFrac.docPatch!(doc)).p1, lineOf(doneFrac.docPatch!(doc)).p2)).toBeCloseTo(180, 6);

    // Comma step role classification
    const refSecond = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0).nextState!;
    const refNew = handleCommandPoint(refSecond, { x: 90, y: 0 }, doc, 0).nextState!;
    const refNewFirst = handleCommandInput(refNew, 'P', doc, null, 0).nextState!;
    const refNewSecond = handleCommandPoint(refNewFirst, { x: 0, y: 0 }, doc, 0).nextState!;
    expect(commandStepCommaRole(s)).toBe('number-or-point');
    expect(commandStepCommaRole(refSecond)).toBe('number-or-point');
    expect(commandStepCommaRole(refNew)).toBe('number-or-point');
    expect(commandStepCommaRole(refNewFirst)).toBe('point');
    expect(commandStepCommaRole(refNewSecond)).toBe('point');

    // Cursor entry sends bare numbers directly in REF_SECOND, REF_NEW, REF_NEW_SECOND
    const ctx = { liveDist: 50, liveAngleUcs: 30, inferConstraints: false };
    expect(resolveCursorEntry(refSecond, '90', '', ctx)).toMatchObject({ kind: 'text', input: '90', meta: 'direct' });
    expect(resolveCursorEntry(refNew, '200', '', ctx)).toMatchObject({ kind: 'text', input: '200', meta: 'direct' });
    expect(resolveCursorEntry(refNewSecond, '200', '', ctx)).toMatchObject({ kind: 'text', input: '200', meta: 'direct' });
  });

  it('works in .scr scripts (both numeric and 2-point / Points) and AutoLISP', () => {
    // Script 1: numeric old & new length (backward compatibility)
    const s1 = runCadScript('LINE 0,0 50,0\n\nSCALE L\n\n0,0 R 50 125\n', createBlankDocument());
    expect(s1.error).toBeUndefined();
    expect(dist(lineOf(s1.doc).p1, lineOf(s1.doc).p2)).toBeCloseTo(125, 6);

    // Script 2: 2-point old length + Points (P) 2-point new length with underscore keywords
    const s2 = runCadScript(
      'LINE 10,20 100,20\n\nSCALE L\n\n10,20 _R 10,20 100,20 _P 300,10 300,210\n',
      createBlankDocument(),
    );
    expect(s2.error).toBeUndefined();
    const l2 = lineOf(s2.doc);
    expect(l2.p1.x).toBeCloseTo(10, 6);
    expect(l2.p2.x).toBeCloseTo(210, 6);
    expect(dist(l2.p1, l2.p2)).toBeCloseTo(200, 6);

    // AutoLISP: (command "SCALE" ss "" '(100 50) "R" '(100 50) '(190 50) 200)
    const { doc } = docWithLine({ x: 100, y: 50 }, { x: 190, y: 50 });
    const lisp = runAutoLisp(
      '(command "SCALE" (ssget "X") "" \'(0 0) "R" \'(100 50) \'(190 50) 200)',
      doc,
    );
    expect(lisp.error).toBeUndefined();
    const l3 = lineOf(lisp.doc);
    expect(l3.p1.x).toBeCloseTo(222.222222, 4);
    expect(l3.p2.x).toBeCloseTo(422.222222, 4);
    expect(dist(l3.p1, l3.p2)).toBeCloseTo(200, 6);
  });

  it('localizes all SCALE Reference prompts and messages across all 13 UI languages without English leakage', async () => {
    const { doc, line } = docWithLine({ x: 0, y: 0 }, { x: 90, y: 0 });
    const states: ActiveCommandState[] = [];
    const logs: string[] = [];
    const push = (r: CommandActionResult) => {
      if (r.nextState) states.push(r.nextState);
      if (r.logs) logs.push(...r.logs);
      return r.nextState!;
    };
    let s = push(startCommand('SCALE', doc, new Set([line.id])));
    s = push(handleCommandPoint(s, { x: 0, y: 0 }, doc, 0));
    s = push(handleCommandInput(s, 'R', doc, null, 0));
    push(handleCommandInput(s, '', doc, null, 0));
    s = push(handleCommandPoint(s, { x: 0, y: 0 }, doc, 0));
    push(handleCommandPoint(s, { x: 0, y: 0 }, doc, 0));
    push(handleCommandInput(s, '', doc, null, 0));
    s = push(handleCommandPoint(s, { x: 90, y: 0 }, doc, 0));
    push(handleCommandInput(s, '', doc, null, 0));
    s = push(handleCommandInput(s, 'P', doc, null, 0));
    push(handleCommandInput(s, '', doc, null, 0));
    s = push(handleCommandPoint(s, { x: 10, y: 10 }, doc, 0));
    push(handleCommandPoint(s, { x: 10, y: 10 }, doc, 0));
    push(handleCommandInput(s, '', doc, null, 0));
    // Undo messages
    let u = s;
    for (let i = 0; i < 6; i++) u = push(handleCommandInput(u, 'U', doc, null, 0));

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const st of states) {
        const shown = commandPrompt(st, lang);
        expect(shown, `${lang}: ${st.prompt}`).toBeTruthy();
        if (lang !== 'en') {
          expect(shown, `${lang}: ${st.prompt}`).not.toBe(st.prompt);
        }
      }
      for (const log of logs) {
        const shown = commandHistoryLine(log, lang);
        expect(shown, `${lang}: ${log}`).toBeTruthy();
        if (lang !== 'en') {
          expect(shown, `${lang}: ${log}`).not.toBe(log);
        }
      }
    }
  });
});
