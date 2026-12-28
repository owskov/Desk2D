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

// User Test integration-beta36-02 R4.
describe('modify commands after User Test R4', () => {
  const setup = () => {
    const doc = createBlankDocument();
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    doc.entities = [line];
    return { doc, line };
  };
  const mirrorAnswer = (answer: string) => {
    const { doc, line } = setup();
    let s = startCommand('MIRROR', doc, new Set([line.id])).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 10 }, doc, 0).nextState!;
    s = handleCommandPoint(s, { x: 100, y: 10 }, doc, 0).nextState!;
    return { s, r: handleCommandInput(s, answer, doc, null, 0), doc };
  };

  it('MIRROR takes Danish and English answers, reports unknown text and shows Danish choices', () => {
    for (const yes of ['Y', 'yes', 'J', 'ja']) expect(mirrorAnswer(yes).r.logs, yes).toEqual(['MIRROR: Mirrored 1 object(s) (source erased).']);
    for (const no of ['', 'N', 'no', 'nej']) expect(mirrorAnswer(no).r.logs, no).toEqual(['MIRROR: Mirrored 1 object(s).']);
    const { s, r } = mirrorAnswer('xyz');
    expect(r.nextState).toBe(s);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs).toEqual(['Invalid input "xyz" for MIRROR.']);
    expect(commandPrompt(s, 'da')).toBe('MIRROR Slet originalerne? [Ja/Nej] <Nej>:');
    expect(s.options?.map((o) => o.labelDa)).toEqual(['Nej (behold)', 'Ja (slet)']);
  });

  it('ROTATE and SCALE show and accept the Danish Copy keyword', () => {
    for (const name of ['ROTATE', 'SCALE']) {
      const { doc, line } = setup();
      const s = handleCommandPoint(startCommand(name, doc, new Set([line.id])).nextState!, { x: 0, y: 0 }, doc, 0).nextState!;
      expect(commandPrompt(s, 'da')).toBe(`${name} ${name === 'ROTATE' ? 'Angiv drejevinkel' : 'Angiv skalafaktor'} eller [Kopi/Reference]:`);
      for (const k of ['K', 'kopi', 'C']) expect(handleCommandInput(s, k, doc, null, 0).nextState?.pendingText, k).toBe('COPY');
    }
  });

  it('SCALE Reference: two clicks measure the reference length (including starting on the base point)', () => {
    const { doc, line } = setup();
    let s = handleCommandPoint(startCommand('SCALE', doc, new Set([line.id])).nextState!, { x: 0, y: 0 }, doc, 0).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 0).nextState!;
    const p1 = handleCommandPoint(s, { x: 0, y: 0 }, doc, 0);
    expect(p1.docPatch).toBeUndefined();
    expect(p1.nextState?.mode).toBe('REF_SECOND');
    const same = handleCommandPoint(p1.nextState!, { x: 0, y: 0 }, doc, 0);
    expect(same.nextState).toBe(p1.nextState);
    expect(same.logs).toEqual(['SCALE: Pick two different points.']);
    const ref = handleCommandPoint(p1.nextState!, { x: 100, y: 0 }, doc, 0);
    expect(ref.docPatch).toBeUndefined();
    expect(ref.nextState?.mode).toBe('REF_NEW');
    expect(commandPrompt(ref.nextState!, 'da')).toBe('SCALE (Ref=100) Skriv ny længde, klik fra basispunkt, eller [Punkter (P)]:');
    const done = handleCommandPoint(ref.nextState!, { x: 200, y: 0 }, doc, 0);
    expect(done.logs).toEqual(['SCALE: Scaled 1 object(s) by 2.000x.']);
    expect(handleCommandInput(ref.nextState!, '50', doc, null, 0).logs).toEqual(['SCALE: Scaled 1 object(s) by 0.5000x.']);
  });

  it('shows the selection count and the select-step help in Danish', () => {
    for (const name of ['MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR']) {
      expect(commandHistoryLine(`${name}: 1 object(s) selected.`, 'da')).toBe(`${name}: 1 objekt valgt.`);
      expect(commandHistoryLine(`${name}: 3 object(s) selected.`, 'da')).toBe(`${name}: 3 objekter valgt.`);
      expect(commandHistoryLine(`${name}: Click objects, type x,y / ALL / L / P / W / C, then press Enter.`, 'da'))
        .toBe(`${name}: Klik på objekter, eller skriv x,y / ALL / L / P / W / C, og tryk Enter.`);
    }
    const { doc } = setup();
    const start = startCommand('SCALE', doc, new Set()).nextState!;
    const typed = handleCommandInput(start, 'abc', doc, null, 0);
    expect(typed.logs?.map((l) => commandHistoryLine(l, 'da'))).toEqual(['SCALE: Klik på objekter, eller skriv x,y / ALL / L / P / W / C, og tryk Enter.']);
  });
});
