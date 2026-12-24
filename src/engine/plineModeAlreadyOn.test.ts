import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import { handleCommandInput, startCommand } from './commandRunner';

// Typing the mode PLINE is already in (L in line mode, A in arc mode) used to change nothing and say nothing.
// It now keeps every point and names the key that does something, in the user's language.
const LINE_CLOSE = 'PLINE: Line mode is already on. Type C to close.';
const LINE_NEXT = 'PLINE: Line mode is already on. Click the next point.';
const ARC_CLOSE = 'PLINE: Arc mode is already on. Type L for lines or C to close.';
const ARC_NEXT = 'PLINE: Arc mode is already on. Type L for lines.';
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

function plineWith(points: string[]) {
  const doc = createBlankDocument();
  let state = startCommand('PLINE', doc, new Set()).nextState!;
  const input = (value: string) => handleCommandInput(state, value, doc, null, 0);
  for (const p of points) state = input(p).nextState!;
  return { doc, get state() { return state; }, set state(s) { state = s; }, input: (v: string) => handleCommandInput(state, v, doc, null, 0) };
}

describe('PLINE says so when the chosen mode is already on', () => {
  it('L in line mode keeps the points and says to type C once the polyline can close', () => {
    const p = plineWith(['0,0', '20,0']);
    const early = p.input('L');
    expect(early.logs).toEqual([LINE_NEXT]);
    expect(early.nextState).toBe(p.state);
    p.state = p.input('20,10').nextState!;
    for (const typed of ['L', 'line']) {
      const res = p.input(typed);
      expect(res.logs).toEqual([LINE_CLOSE]);
      expect(res.nextState?.polyVerts).toHaveLength(3);
      expect(res.docPatch).toBeUndefined();
    }
    expect(p.input('C').docPatch!(p.doc).entities[0]).toMatchObject({ type: 'polyline', closed: true });
  });

  it('A in arc mode says to type L or C, and switching modes stays silent', () => {
    const p = plineWith(['0,0']);
    const toArc = p.input('A');
    expect(toArc.logs).toBeUndefined();
    p.state = toArc.nextState!;
    expect(p.state.mode).toBe('arc');
    expect(p.input('A').logs).toEqual([ARC_NEXT]);
    p.state = p.input('20,0').nextState!;
    p.state = p.input('20,10').nextState!;
    expect(p.input('ARC').logs).toEqual([ARC_CLOSE]);
    const back = p.input('L');
    expect(back.logs).toBeUndefined();
    expect(back.nextState?.mode).toBe('line');
  });

  it('shows the four lines in all 13 languages', () => {
    for (const line of [LINE_CLOSE, LINE_NEXT, ARC_CLOSE, ARC_NEXT]) {
      expect(commandHistoryLine(line, 'en')).toBe(line);
      for (const lang of OTHER_LANGS) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown, `${lang}: ${line}`).toMatch(/^PLINE\s?[:：]/);
        // The keys the user types stay the keys PLINE takes.
        if (line.includes('Type C')) expect(shown, lang).toMatch(/\bC\b/);
        if (line.includes('Type L')) expect(shown, lang).toMatch(/\bL\b/);
      }
    }
    expect(commandHistoryLine(LINE_CLOSE, 'da')).toBe('PLINE: Linjetilstand er allerede valgt. Skriv C for at lukke.');
    expect(commandHistoryLine(LINE_CLOSE, 'de')).toBe('PLINE: Der Linienmodus ist bereits aktiv. Geben Sie C ein, um zu schließen.');
  });
});
