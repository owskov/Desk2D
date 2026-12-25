// vinkel-broek-og-valg-01 (K1): the same angle text gives the same angle everywhere. Degrees are read as in beta.38,
// in inch and millimetre drawings alike: 45-1/2 is 45 minus 1/2 = 44.5, and the history says that 45+1/2 gives 45.5.
// Lengths with a fraction (6-3/4 = 6.75 in inches) are unchanged.
import { describe, expect, it } from 'vitest';
import { DEFAULT_ENGRAVE_PROFILE } from '@cam/engraveText';
import { createBlankDocument, makeBaseProps, spaceSplitFraction, type CadDocument, type CadUnit } from '@core/index';
import { runAutoLisp } from '../libs/scripting/lisp';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { isAngleInputStep } from './angleInput';
import {
  createPlaceBlockCommandState,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { createEngravePlaceState } from './engraveCommands';

const LINE_44_5 = '45-1/2 was calculated as 45 minus 1/2 = 44.5. For 45 and 1/2, type 45+1/2.';
const UNITS: CadUnit[] = ['in', 'mm'];
const RAD = 180 / Math.PI;

type Doc = CadDocument;
type Step = { pt: { x: number; y: number } } | { text: string };

function run(doc: Doc, first: CommandActionResult, steps: Step[]) {
  let st: ActiveCommandState | null = first.nextState ?? null;
  if (first.docPatch) doc = first.docPatch(doc);
  const logs: string[] = [];
  for (const s of steps) {
    const res = 'pt' in s ? handleCommandPoint(st!, s.pt, doc, 0) : handleCommandInput(st!, s.text, doc, null, 0);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = res.docPatch(doc);
    st = res.nextState ?? null;
  }
  return { doc, st, logs };
}

/** A drawing with one line from 0,0 to 10,0, selected for ROTATE. */
function withLine(units: CadUnit) {
  const doc = createBlankDocument('Drawing1', units);
  const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
  doc.entities = [line];
  return { doc, id: line.id };
}

function lineAngle(doc: Doc, index = 0): number {
  const e = doc.entities[index] as { p1: { x: number; y: number }; p2: { x: number; y: number } };
  return Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x) * RAD;
}

function rotate(units: CadUnit, steps: Step[]) {
  const { doc, id } = withLine(units);
  return run(doc, startCommand('ROTATE', doc, new Set([id])), [{ pt: { x: 0, y: 0 } }, ...steps]);
}

describe('polar points', () => {
  it.each(UNITS)('@10<45-1/2 is a 10 long line at 44.5° in %s, with the history line', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const r = run(doc, startCommand('LINE', doc, new Set()), [{ pt: { x: 0, y: 0 } }, { text: '@10<45-1/2' }]);
    expect(lineAngle(r.doc)).toBeCloseTo(44.5, 9);
    const e = r.doc.entities[0] as { p2: { x: number; y: number } };
    expect(Math.hypot(e.p2.x, e.p2.y)).toBeCloseTo(10, 9);
    expect(r.logs).toContain(LINE_44_5);
  });

  it('@6-3/4<45-1/2: the length follows the units, the angle does not', () => {
    const inch = createBlankDocument('Drawing1', 'in');
    const r = run(inch, startCommand('LINE', inch, new Set()), [{ pt: { x: 0, y: 0 } }, { text: '@6-3/4<45-1/2' }]);
    const e = r.doc.entities[0] as { p2: { x: number; y: number } };
    expect(Math.hypot(e.p2.x, e.p2.y)).toBeCloseTo(6.75, 9);
    expect(lineAngle(r.doc)).toBeCloseTo(44.5, 9);
    expect(r.logs).toContain('6-3/4 was read as 6 and 3/4 = 6.75. For 6 minus 3/4, type (6)-3/4.');
    expect(r.logs).toContain(LINE_44_5);
  });
});

describe('ROTATE', () => {
  it.each(UNITS)('45-1/2 turns 44.5° in %s and says how to type 45.5', (units) => {
    const r = rotate(units, [{ text: '45-1/2' }]);
    expect(r.st).toBeNull();
    expect(lineAngle(r.doc)).toBeCloseTo(44.5, 9);
    expect(r.logs).toContain(LINE_44_5);
    expect(r.logs.some((l) => l.includes('was read as 45 and'))).toBe(false);
  });

  it.each(UNITS)('45+1/2 turns 45.5° in %s, with no extra line', (units) => {
    const r = rotate(units, [{ text: '45+1/2' }]);
    expect(lineAngle(r.doc)).toBeCloseTo(45.5, 9);
    expect(r.logs.some((l) => / was (read|calculated) as /.test(l))).toBe(false);
  });

  it.each(UNITS)('Copy, and Reference with typed angles, read degrees the same way in %s', (units) => {
    const copy = rotate(units, [{ text: 'C' }, { text: '45-1/2' }]);
    expect(copy.doc.entities).toHaveLength(2);
    expect(lineAngle(copy.doc, 1)).toBeCloseTo(44.5, 9);
    // Reference 10-1/2 (= 9.5), new angle 45-1/2 (= 44.5): the line turns 35°.
    const ref = rotate(units, [{ text: 'R' }, { text: '10-1/2' }, { text: '45-1/2' }]);
    expect(lineAngle(ref.doc)).toBeCloseTo(35, 9);
    expect(ref.logs).toContain('10-1/2 was calculated as 10 minus 1/2 = 9.5. For 10 and 1/2, type 10+1/2.');
    expect(ref.logs).toContain(LINE_44_5);
  });

  it('45 1/2 as one input (field at the cursor) is no angle, as in beta.38', () => {
    const r = rotate('in', [{ text: '45 1/2' }]);
    expect(r.st?.name).toBe('ROTATE');
    expect(lineAngle(r.doc)).toBeCloseTo(0, 9);
    expect(r.logs.join(' ')).toContain('Invalid input "45 1/2"');
  });
});

describe('other steps that ask for an angle', () => {
  it.each(UNITS)('RECTANG rotation, UCS angle and XLINE angle take 44.5 in %s', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const rect = run(doc, startCommand('RECTANG', doc, new Set()), [{ text: 'R' }, { text: '45-1/2' }]);
    expect(rect.st?.numbers?.[2]).toBeCloseTo(44.5, 9);
    expect(rect.logs).toContain(LINE_44_5);
    const ucs = run(doc, startCommand('UCS', doc, new Set()), [{ text: 'A' }, { text: '45-1/2' }]);
    expect(ucs.doc.ucs.rotation * RAD).toBeCloseTo(44.5, 9);
    const xl = run(doc, startCommand('XLINE', doc, new Set()), [{ text: 'A' }, { text: '45-1/2' }]);
    expect(xl.st?.numbers?.[0]).toBeCloseTo(44.5, 9);
  });

  it.each(UNITS)('ARC included angle 90-1/2 sweeps 89.5° in %s', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const r = run(doc, startCommand('ARC', doc, new Set()), [{ text: 'SEA' }, { pt: { x: 0, y: 0 } }, { pt: { x: 10, y: 0 } }, { text: '90-1/2' }]);
    const arc = r.doc.entities[0] as { startAngle: number; endAngle: number };
    const sweep = (((arc.endAngle - arc.startAngle) * RAD) % 360 + 360) % 360;
    expect(sweep).toBeCloseTo(89.5, 6);
  });

  it.each(UNITS)('ARC radius and chord length in the same step stay lengths in %s', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const r = run(doc, startCommand('ARC', doc, new Set()), [{ text: 'SER' }, { pt: { x: 0, y: 0 } }, { pt: { x: 10, y: 0 } }, { text: '6-3/4' }]);
    expect((r.doc.entities[0] as { radius: number }).radius).toBeCloseTo(units === 'in' ? 6.75 : 5.25, 9);
  });

  it.each(UNITS)('a block rotation typed after A is 44.5°, not parseFloat’s 45, in %s', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const block = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [] };
    const st = createPlaceBlockCommandState('B', 1, 1, 0, block as never);
    const r = run(doc, { nextState: st }, [{ text: 'A' }, { text: '45-1/2' }]);
    expect(r.st?.numbers?.[2]).toBeCloseTo(44.5, 9);
    expect(r.logs).toContain(LINE_44_5);
  });

  it('an engraving angle typed as 45-1/2 is 44.5°', () => {
    const doc = createBlankDocument('Drawing1', 'in');
    const st = createEngravePlaceState({ fileName: 'P.dxf', text: 'P', subText: '', profile: { ...DEFAULT_ENGRAVE_PROFILE } });
    expect(handleCommandInput(st, '45-1/2', doc, null, 0).nextState?.numbers?.[0]).toBeCloseTo(44.5, 9);
  });

  it('lengths with a fraction are unchanged in an inch drawing', () => {
    const doc = createBlankDocument('Drawing1', 'in');
    const c = run(doc, startCommand('CIRCLE', doc, new Set()), [{ pt: { x: 0, y: 0 } }, { text: '6-3/4' }]);
    expect((c.doc.entities[0] as { radius: number }).radius).toBeCloseTo(6.75, 9);
    // ROTATE's base point step is not an angle step: a typed distance there is still a length.
    expect(isAngleInputStep(startCommand('ROTATE', doc, new Set(['x'])).nextState)).toBe(false);
  });
});

describe('a space inside 45 1/2 in an angle step', () => {
  it('suggests 45+1/2, which is 45.5 as an angle', () => {
    expect(spaceSplitFraction('45', '1/2', null)?.suggestion).toBe('45+1/2');
    const r = runCadScript('UCS A 45 1/2\n', createBlankDocument('Drawing1', 'in'));
    expect(r.error).toBe('Line 1: Invalid input "1/2" after "45": a space ends the input like Enter. Type 45+1/2 without a space.');
  });
});

describe('scripts and LISP', () => {
  it.each(UNITS)('SCR ROTATE 45-1/2 turns 44.5° in %s', (units) => {
    const { doc } = withLine(units);
    const r = runCadScript('ROTATE L  0,0 45-1/2\n', doc);
    expect(r.error).toBeUndefined();
    expect(lineAngle(r.doc)).toBeCloseTo(44.5, 9);
    expect(r.logs).toContain(LINE_44_5);
  });

  it.each(UNITS)('SCR and LISP TEXT pt height 45-1/2 text set a 44.5° rotation in %s', (units) => {
    const scr = runCadScript('TEXT 0,0 2.5 45-1/2 Label\n', createBlankDocument('Drawing1', units));
    expect(scr.error).toBeUndefined();
    const t = scr.doc.entities.find((e) => e.type === 'text') as { rotation: number; text: string };
    expect(t.text).toBe('Label');
    expect(t.rotation * RAD).toBeCloseTo(44.5, 9);
    const lisp = runAutoLisp('(command "TEXT" "0,0" 2.5 "45-1/2" "Label")', createBlankDocument('Drawing1', units));
    const lt = lisp.doc.entities.find((e) => e.type === 'text') as { rotation: number };
    expect(lt.rotation * RAD).toBeCloseTo(44.5, 9);
  });

  it('LISP (command "ROTATE" …) reads 45-1/2 as 44.5 in an inch drawing', () => {
    const { doc, id } = withLine('in');
    const r = runAutoLisp('(command "ROTATE" "L" "" "0,0" "45-1/2")', doc);
    expect(r.doc.entities.find((e) => e.id === id)).toBeDefined();
    expect(lineAngle(r.doc)).toBeCloseTo(44.5, 9);
  });
});

describe('<45 typed as an angle lock in LINE', () => {
  it.each(UNITS)('is refused clearly in %s, and the next bare number is not drawn toward the cursor', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const start = startCommand('LINE', doc, new Set());
    let { st, logs } = run(doc, start, [{ pt: { x: 0, y: 0 } }, { text: '<45-1/2' }]);
    expect(logs).toEqual(['Invalid input "<45-1/2": there is no angle lock with <. Type the length and the angle together, for example @10<45-1/2.']);
    const next = handleCommandInput(st!, '10', doc, { x: 0, y: 50 }, 0);
    expect(next.docPatch).toBeUndefined();
    expect(next.logs).toEqual(['10 was not used as a length toward the cursor, because there is no angle lock with <45-1/2. Type @10<45-1/2.']);
    // Only that one number is refused; the form shown works, and so does a number typed after it.
    const ok = run(doc, { nextState: next.nextState }, [{ text: '@10<45-1/2' }]);
    expect(lineAngle(ok.doc)).toBeCloseTo(44.5, 9);
    st = next.nextState!;
    const again = handleCommandInput(st, '10', doc, { x: 0, y: 50 }, 0);
    expect(again.docPatch).toBeDefined();
  });

  it('a point or another input after <45 is used as before', () => {
    const doc = createBlankDocument('Drawing1', 'in');
    const r = run(doc, startCommand('LINE', doc, new Set()), [{ pt: { x: 0, y: 0 } }, { text: '<45' }, { text: '10,5' }]);
    expect(r.doc.entities).toHaveLength(1);
  });

  it('stops a script', () => {
    const r = runCadScript('LINE 0,0 <45 10 \n', createBlankDocument('Drawing1', 'in'));
    expect(r.error).toMatch(/^Line 1: Invalid input "<45": there is no angle lock with </);
    expect(r.doc.entities).toHaveLength(0);
  });
});

describe('LENGTHEN Percent vs Delta/Total fractions', () => {
  it.each(['in', 'ft', 'mm'] as const)('Percent reads 100-1/2 as 99.5 in %s (never 100.5)', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const line = { ...makeBaseProps(doc), id: 'l1', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    doc.entities = [line];

    let st = startCommand('LENGTHEN', doc, new Set()).nextState!;
    expect(isAngleInputStep(st)).toBe(false);
    st = handleCommandInput(st, 'P', doc, null, 2).nextState!;
    expect(isAngleInputStep(st)).toBe(true);
    const entered = handleCommandInput(st, '100-1/2', doc, null, 2);
    expect(entered.nextState?.mode).toBe('percent');
    expect(entered.nextState?.numbers?.[0]).toBeCloseTo(99.5, 9);
    expect(entered.logs).toContain('100-1/2 was calculated as 100 minus 1/2 = 99.5. For 100 and 1/2, type 100+1/2.');

    const clicked = handleCommandPoint(entered.nextState!, { x: 98, y: 0 }, doc, 5);
    expect(clicked.docPatch).toBeDefined();
    const after = clicked.docPatch!(doc).entities[0] as { p1: { x: number; y: number }; p2: { x: number; y: number } };
    expect(Math.hypot(after.p2.x - after.p1.x, after.p2.y - after.p1.y)).toBeCloseTo(99.5, 9);
  });

  it.each(['in', 'ft'] as const)('Delta and Total remain unit-aware lengths (6-3/4 = 6.75) in %s', (units) => {
    const doc = createBlankDocument('Drawing1', units);
    const base = startCommand('LENGTHEN', doc, new Set()).nextState!;

    const stDe = handleCommandInput(base, 'DE', doc, null, 2).nextState!;
    expect(isAngleInputStep(stDe)).toBe(false);
    const rDe = handleCommandInput(stDe, '6-3/4', doc, null, 2);
    expect(rDe.nextState?.numbers?.[0]).toBeCloseTo(6.75, 9);

    const stTot = handleCommandInput(base, 'T', doc, null, 2).nextState!;
    expect(isAngleInputStep(stTot)).toBe(false);
    const rTot = handleCommandInput(stTot, '6-3/4', doc, null, 2);
    expect(rTot.nextState?.numbers?.[0]).toBeCloseTo(6.75, 9);
  });
});
