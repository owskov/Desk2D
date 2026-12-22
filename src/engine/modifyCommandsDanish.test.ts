import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { commandHistoryLine, commandPrompt } from '../libs/core/commandDisplay';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// User Test integration-beta36-02 R3: MOVE, COPY, ROTATE, SCALE and MIRROR started without a selection showed English
// messages in the select step and English prompts/results after it in the Danish UI.
const ENGLISH = /\b(Specify|Select|selected|Click|click|press|Enter new|reference length|Cancelled|No object|object\(s\)|Displaced|Scaled|scaled|Mirrored|Rotated|Erase|source|Copy mode|opposite corner)\b/;

type Doc = ReturnType<typeof createBlankDocument>;
type Flow = (state: ActiveCommandState, doc: Doc, step: (r: CommandActionResult) => ActiveCommandState) => void;

const flows: Record<string, Flow> = {
  MOVE: (s, d, step) => { s = step(handleCommandPoint(s, { x: 0, y: 0 }, d, 0)); step(handleCommandPoint(s, { x: 10, y: 5 }, d, 0)); },
  COPY: (s, d, step) => { s = step(handleCommandPoint(s, { x: 0, y: 0 }, d, 0)); s = step(handleCommandPoint(s, { x: 10, y: 5 }, d, 0)); step(handleCommandInput(s, '', d, null, 0)); },
  ROTATE: (s, d, step) => { s = step(handleCommandPoint(s, { x: 0, y: 0 }, d, 0)); step(handleCommandInput(s, '30', d, null, 0)); },
  SCALE: (s, d, step) => {
    s = step(handleCommandPoint(s, { x: 0, y: 0 }, d, 0));
    s = step(handleCommandInput(s, 'C', d, null, 0));
    s = step(handleCommandInput(s, 'R', d, null, 0));
    s = step(handleCommandInput(s, '2', d, null, 0));
    step(handleCommandInput(s, '3', d, null, 0));
  },
  MIRROR: (s, d, step) => { s = step(handleCommandPoint(s, { x: 0, y: 0 }, d, 0)); s = step(handleCommandPoint(s, { x: 0, y: 10 }, d, 0)); step(handleCommandInput(s, 'Y', d, null, 0)); },
};

describe('MOVE/COPY/ROTATE/SCALE/MIRROR started without a selection in Danish', () => {
  for (const [name, flow] of Object.entries(flows)) {
    it(`${name}: select step, box select, misses, empty Enter and the whole command are Danish`, () => {
      const doc = createBlankDocument();
      const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 92, y: 39 } };
      doc.entities = [line];
      const prompts: ActiveCommandState[] = [];
      const logs: string[] = [];
      const step = (r: CommandActionResult) => {
        if (r.nextState) prompts.push(r.nextState);
        logs.push(...(r.logs ?? []));
        return r.nextState!;
      };
      const start = step(startCommand(name, doc, new Set()));
      step(handleCommandPoint(start, { x: 500, y: 500 }, doc, 0));
      step(handleCommandInput(start, '', doc, null, 0));
      expect(logs).toEqual([
        `${name}: No object at click point. Click object or press Enter when done.`,
        `${name}: Cancelled (select at least 1 object).`,
      ]);
      expect(logs.map((l) => commandHistoryLine(l, 'da'))).toEqual([
        `${name}: Intet objekt her. Klik på et objekt eller afslut med Enter.`,
        `${name}: Annulleret (vælg mindst 1 objekt).`,
      ]);
      for (const prompt of [`${name} (Window) Specify opposite corner:`, `${name} (Crossing) Specify opposite corner:`]) {
        expect(commandPrompt({ prompt }, 'da')).not.toMatch(ENGLISH);
      }
      let state = step(startCommand(name, doc, new Set()));
      state = step(handleCommandPoint(state, { x: 46, y: 19.5 }, doc, 0));
      expect(state.entityIds).toEqual([line.id]);
      state = step(handleCommandInput(state, '', doc, null, 0));
      flow(state, doc, step);
      expect(logs.length).toBeGreaterThan(2);
      for (const s of prompts) {
        expect(commandPrompt(s, 'da'), s.prompt).not.toMatch(ENGLISH);
        expect(commandPrompt(s, 'en')).toBe(s.prompt);
      }
      for (const log of logs) {
        expect(commandHistoryLine(log, 'da'), log).not.toMatch(ENGLISH);
        expect(commandHistoryLine(log, 'en')).toBe(log);
      }
    });
  }

  it('words the results like the ROTATE receipt', () => {
    expect(commandHistoryLine('MOVE: Displaced 1 object(s) by (10.00, 5.00).', 'da')).toBe('MOVE: Flyttede 1 objekt med (10.00, 5.00).');
    expect(commandHistoryLine('SCALE: Scaled 3 object(s) by 0.631x.', 'da')).toBe('SCALE: Skalerede 3 objekter med faktor 0.631.');
    expect(commandHistoryLine('SCALE: Copied & scaled 1 object(s) by 1.5000x.', 'da')).toBe('SCALE: Kopierede og skalerede 1 objekt med faktor 1.5000.');
    expect(commandHistoryLine('MIRROR: Mirrored 2 object(s) (source erased).', 'da')).toBe('MIRROR: Spejlede 2 objekter (originalerne er slettet).');
    expect(commandHistoryLine('MOVE: Cancelled (select at least 2 objects).', 'da')).toBe('MOVE: Annulleret (vælg mindst 2 objekter).');
  });
});
