import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { commandHistoryLine, commandPrompt } from '../libs/core/commandDisplay';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// User Test integration-beta36-02 R1: F1 (typed text in the reference pick steps was silently ignored) and
// F2 (Danish UI mixed English ROTATE prompts and results into the translated Reference steps).
const ENGLISH = /\b(Specify|Rotated|Copied|rotated|object\(s\)|Pick|Click|Invalid|cancels|preserved|direction|angle|enter|Copy mode)\b/;

function setup() {
  const doc = createBlankDocument();
  const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 92, y: 39 } };
  doc.entities = [line];
  return { doc, line };
}

describe('ROTATE Reference feedback', () => {
  it('reports typed text that is not degrees in both reference pick steps, and Enter only repeats the step', () => {
    const { doc, line } = setup();
    const start = startCommand('ROTATE', doc, new Set([line.id])).nextState!;
    const base = handleCommandPoint(start, { x: 0, y: 0 }, doc, 0).nextState!;
    const refBase = handleCommandInput(base, 'R', doc, null, 0).nextState!;
    const refSecond = handleCommandPoint(refBase, { x: 0, y: 0 }, doc, 0).nextState!;
    expect([refBase.mode, refSecond.mode]).toEqual(['REF_BASE', 'REF_SECOND']);
    for (const state of [refBase, refSecond]) {
      const bad = handleCommandInput(state, 'abc', doc, null, 0);
      expect(bad.nextState).toBe(state);
      expect(bad.docPatch).toBeUndefined();
      expect(bad.logs).toEqual(['Invalid input "abc" for ROTATE.']);
      expect(commandHistoryLine(bad.logs![0], 'da')).toBe('Ugyldig indtastning til ROTATE: "abc".');
      const enter = handleCommandInput(state, '', doc, null, 0);
      expect(enter.nextState).toBe(state);
      // R4: Enter logs a hint that is translated, not the English prompt.
      expect(enter.logs).toEqual([state.mode === 'REF_BASE'
        ? 'ROTATE: Pick the first reference point, or type the reference angle in degrees.'
        : 'ROTATE: Pick the second reference point, or type the reference angle in degrees.']);
      expect(commandHistoryLine(enter.logs![0], 'da')).not.toMatch(ENGLISH);
      expect(handleCommandInput(state, '30', doc, null, 0).nextState?.mode).toBe('REF_NEW');
    }
  });

  it('shows every prompt and result of the Reference and Copy flow in Danish', () => {
    const { doc, line } = setup();
    const seen: { prompts: ActiveCommandState[]; logs: string[] } = { prompts: [], logs: [] };
    const step = (r: CommandActionResult) => {
      if (r.nextState) seen.prompts.push(r.nextState);
      seen.logs.push(...(r.logs ?? []));
      return r.nextState!;
    };
    for (const copy of [false, true]) {
      let state = step(startCommand('ROTATE', doc, new Set([line.id])));
      state = step(handleCommandPoint(state, { x: 0, y: 0 }, doc, 0));
      step(handleCommandInput(state, '', doc, null, 0));
      if (copy) state = step(handleCommandInput(state, 'C', doc, null, 0));
      state = step(handleCommandInput(state, 'R', doc, null, 0));
      state = step(handleCommandPoint(state, { x: 0, y: 0 }, doc, 0));
      step(handleCommandPoint(state, { x: 0, y: 0 }, doc, 0));
      state = step(handleCommandPoint(state, { x: 92, y: 39 }, doc, 0));
      step(handleCommandPoint(state, { x: 0, y: 0 }, doc, 0));
      step(handleCommandInput(state, '', doc, null, 0));
      const done = handleCommandPoint(state, { x: 0, y: 50 }, doc, 0);
      expect(done.pushUndo).toBe(true);
      step(done);
    }
    expect(seen.logs).toEqual(expect.arrayContaining([
      'ROTATE: Rotated 1 object(s) by 67.03°.', 'ROTATE: Copied & rotated 1 object(s) by 67.03°.',
      'ROTATE: Copy mode active (originals will be preserved).',
    ]));
    for (const state of seen.prompts) {
      const da = commandPrompt(state, 'da');
      expect(da, state.prompt).not.toMatch(ENGLISH);
      expect(commandPrompt(state, 'en')).toBe(state.prompt);
    }
    for (const log of seen.logs) expect(commandHistoryLine(log, 'da'), log).not.toMatch(ENGLISH);
    expect(commandHistoryLine('ROTATE: Rotated 1 object(s) by 67.03°.', 'da')).toBe('ROTATE: Drejede 1 objekt 67.03°.');
    expect(commandHistoryLine('ROTATE: Copied & rotated 3 object(s) by -12.50°.', 'da')).toBe('ROTATE: Kopierede og drejede 3 objekter -12.50°.');
    expect(commandHistoryLine('ROTATE: Rotated 1 object(s) by 67.03°.', 'en')).toBe('ROTATE: Rotated 1 object(s) by 67.03°.');
  });

  // User Test integration-beta36-02 R2: Rotate with nothing selected still asked "Select objects (click to pick, Enter when done):" in Danish.
  it('shows the select step of Rotate-first in Danish, for the shared modify commands too', () => {
    const { doc, line } = setup();
    const SELECT_EN = /\b(Select|selected|Specify|Click|click|press|when done|object\(s\))\b/;
    for (const name of ['ROTATE', 'MOVE', 'COPY', 'SCALE', 'MIRROR']) {
      const start = startCommand(name, doc, new Set()).nextState!;
      expect(start.mode).toBe('SELECT');
      expect(commandPrompt(start, 'en')).toBe(`${name} Select objects (click to pick, Enter when done):`);
      expect(commandPrompt(start, 'da')).toBe(`${name} Vælg objekter med klik. Afslut med Enter.`);
      const picked = handleCommandPoint(start, { x: 46, y: 19.5 }, doc, 0).nextState!;
      expect(picked.entityIds).toEqual([line.id]);
      expect(commandPrompt(picked, 'da'), picked.prompt).not.toMatch(SELECT_EN);
    }
    const start = startCommand('ROTATE', doc, new Set()).nextState!;
    const picked = handleCommandPoint(start, { x: 46, y: 19.5 }, doc, 0).nextState!;
    const base = handleCommandInput(picked, '', doc, null, 0).nextState!;
    expect(commandPrompt(base, 'da'), base.prompt).not.toMatch(ENGLISH);
  });
});
