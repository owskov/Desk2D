import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { commandOptionLabel, commandPrompt } from '../libs/core/commandDisplay';
import { getRibbonTabLabel, type RibbonTabId } from '../libs/core/featureRegistry';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi, tUi, type AppLanguage } from '../libs/core/i18n';
import daHelp from '../locales/help/da.json';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandOptionChip } from './commandRunner';

// User Test bank-f-019-01 R1 B3: Danish PLINE showed "Luk [C]", the chip said "Luk", and a typed L did nothing.
// C stays the key (L is the Line toggle and AutoCAD's Length). Every language must name the key that works.
const TRANSLATED = SUPPORTED_APP_LANGUAGES.filter((lang) => lang !== 'en');

beforeAll(async () => {
  await Promise.all(TRANSLATED.map((lang) => loadAppLanguage(lang)));
});

/** The chip text CommandBar shows for a choice. */
function chipLabel(opt: CommandOptionChip, lang: AppLanguage): string {
  return lang === 'da' ? opt.labelDa ?? trUi(opt.label, lang, 'option') : commandOptionLabel(opt.label, 'PLINE', lang);
}

/** PLINE after 1, 2 and 3 points in line mode, and after 3 points in arc mode. */
function plineSteps() {
  const doc = createBlankDocument();
  let state = startCommand('PLINE', doc, new Set()).nextState!;
  const steps: ActiveCommandState[] = [];
  for (const point of [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }]) {
    state = handleCommandPoint(state, point, doc, 0).nextState!;
    steps.push(state);
  }
  steps.push(handleCommandInput(state, 'A', doc, null, 0).nextState!);
  return { doc, steps, three: state };
}

describe('PLINE choices name the key that works', () => {
  it.each(TRANSLATED)('%s: every choice reads "<chip> (<key>)" in the prompt', (lang) => {
    const { steps } = plineSteps();
    // Width (W) and Halfwidth (H) always; the arc choices Radius, Center, Angle and Second pt in arc mode (tegn-pline-ellipse-01).
    expect(steps.map((s) => s.options.map((o) => o.keyword).join())).toEqual(['A,W,H,U', 'A,W,H,U', 'A,W,H,C,U', 'L,R,CE,AN,S,W,H,C,U']);
    for (const state of steps) {
      const prompt = commandPrompt(state, lang);
      for (const opt of state.options) expect(prompt).toContain(`${chipLabel(opt, lang)} (${opt.keyword})`);
      expect(prompt).not.toMatch(/\[[A-Z]\]|\[(Arc|Line)\b|Specify|Enter to finish/);
      expect(prompt.includes('Enter')).toBe(state.step >= 2);
    }
  });

  it('Danish shows Luk (C); C closes and L only keeps drawing lines', () => {
    const { doc, three } = plineSteps();
    expect(commandPrompt(three, 'da')).toBe('PLINE Angiv næste punkt · Bue (A), Bredde (W), Halv bredde (H), Luk (C), Fortryd (U) · Enter afslutter');
    expect(handleCommandInput(three, 'C', doc, null, 0).docPatch!(doc).entities[0]).toMatchObject({ type: 'polyline', closed: true });
    const l = handleCommandInput(three, 'L', doc, null, 0);
    expect(l.docPatch).toBeUndefined();
    expect(l.nextState).toMatchObject({ name: 'PLINE', mode: 'line' });
  });

  it('English keeps the AutoCAD option list', () => {
    const { steps } = plineSteps();
    expect(steps.map((s) => commandPrompt(s, 'en'))).toEqual([
      'PLINE Specify next point [Arc/Width/Halfwidth/Undo]:',
      'PLINE Specify next point [Arc/Width/Halfwidth/Undo] (Enter to finish):',
      'PLINE Specify next point [Arc/Width/Halfwidth/Close/Undo] (Enter to finish):',
      'PLINE Specify arc endpoint [Line/Radius/Center/Angle/Second pt/Width/Halfwidth/Close/Undo] (Enter to finish):',
    ]);
  });
});

// User Test bank-f-019-01 R2: the Danish ribbon tab "Annotation" was not translated (the other tabs were).
describe('Annotate ribbon tab', () => {
  it.each(TRANSLATED)('%s: the tab is translated, and both catalog keys agree', (lang) => {
    const label = getRibbonTabLabel('annotate', lang);
    expect(label).not.toMatch(/^Annotat(e|ion)$/);
    expect(tUi('tab.annotate', lang)).toBe(label);
  });

  it('Danish uses the same tab names as the Danish help', () => {
    expect(getRibbonTabLabel('annotate', 'da')).toBe('Noter');
    const step = daHelp.articles['getting-started-overview'].steps[1];
    const tabs: RibbonTabId[] = ['home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'output'];
    for (const tab of tabs) expect(step).toContain(getRibbonTabLabel(tab, 'da'));
  });
});
