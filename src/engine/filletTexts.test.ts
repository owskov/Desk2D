import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { CadDocument } from '@core/index';
import { CommandBar } from '../components/CommandBar';
import { UiLanguageProvider } from '../components/UiLanguageContext';
import { commandHistoryLine, commandPrompt } from '../libs/core/commandDisplay';
import { loadAppLanguage, trUi } from '../libs/core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

const FIRST = (r: number | string) => `FILLET (R=${r}) Select first line, arc, or circle [Radius/Polyline/R=0]:`;
const OPTIONS = ['R', 'P', 'ZERO'];
const HINT = 'FILLET: Enter a radius of 0 or more, e.g. 25.';

function corner(radius = 25): CadDocument {
  const doc = createBlankDocument();
  doc.settings.filletRadius = radius;
  doc.entities = [
    { ...makeBaseProps(doc), id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...makeBaseProps(doc), id: 'b', type: 'line', p1: { x: 120, y: 20 }, p2: { x: 120, y: 120 } },
  ];
  return doc;
}

function expectFirstPick(state: ActiveCommandState | null | undefined, radius: number | string) {
  expect(state?.name).toBe('FILLET');
  expect(state?.prompt).toBe(FIRST(radius));
  expect(state?.options?.map(o => o.keyword)).toEqual(OPTIONS);
  expect(state?.step).toBe(0);
  expect(state?.mode).toBeUndefined();
  expect(state?.entityIds).toEqual([]);
}

beforeAll(async () => {
  await Promise.all((['da', 'tr', 'zh'] as const).map(lang => loadAppLanguage(lang)));
});

describe('FILLET asks for the first pick in the same words every time', () => {
  it('at the start, after a radius, after Enter, after R=0, after a corner and after a failed pair', () => {
    const doc = corner();
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    expectFirstPick(start, 25);

    const radius = handleCommandInput(start, 'R', doc, null, 0.1).nextState!;
    expectFirstPick(handleCommandInput(radius, '12.5', doc, null, 0.1).nextState, 12.5);
    expectFirstPick(handleCommandInput(radius, '', doc, null, 0.1).nextState, 25);
    expectFirstPick(handleCommandInput(start, 'ZERO', doc, null, 0.1).nextState, 0);

    const first = handleCommandPoint(start, { x: 50, y: 0 }, doc, 0.5).nextState!;
    expect(first.prompt).toBe('FILLET (R=25) Select second line, arc, or circle:');
    const done = handleCommandPoint(first, { x: 120, y: 70 }, doc, 0.5);
    expect(done.pushUndo).toBe(true);
    expectFirstPick(done.nextState, 25);

    const tooBig = { ...doc, settings: { ...doc.settings, filletRadius: 999 } };
    const big = startCommand('FILLET', tooBig, new Set()).nextState!;
    const bigFirst = handleCommandPoint(big, { x: 50, y: 0 }, tooBig, 0.5).nextState!;
    const failed = handleCommandPoint(bigFirst, { x: 120, y: 70 }, tooBig, 0.5);
    expect(failed.logs?.[0]).toMatch(/^FILLET: Cannot apply radius 999/);
    expectFirstPick(failed.nextState, 999); // the prompt no longer asks for a "second" line after the reset
  });

  it('starts again from the first pick when R=0 is chosen after the first line', () => {
    const doc = corner();
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const first = handleCommandPoint(start, { x: 50, y: 0 }, doc, 0.5).nextState!;
    expectFirstPick(handleCommandInput(first, 'ZERO', doc, null, 0.5).nextState, 0);
  });

  it('shows the uniform prompt in Danish and keeps English unchanged', () => {
    const start = startCommand('FILLET', corner(), new Set()).nextState!;
    expect(commandPrompt(start, 'en')).toBe(FIRST(25));
    expect(commandPrompt(start, 'da')).toBe('FILLET (R=25) Vælg første linje, bue eller cirkel [Radius/Polylinje/R=0]:');
    expect(commandPrompt({ prompt: FIRST(0) }, 'tr')).toBe('FILLET (R=0) İlk çizgiyi, yayı veya daireyi seçin [Radius/Polyline/R=0]:');
    expect(commandPrompt({ prompt: FIRST(12.5) }, 'zh')).toBe('FILLET (R=12.5) 选择第一条直线、圆弧或圆 [Radius/Polyline/R=0]：');
  });
});

describe('FILLET radius prompt', () => {
  const doc = corner();
  // A line through (25,5) proves that "25,5" is never taken as a pick point at the radius prompt.
  doc.entities.push({ ...makeBaseProps(doc), id: 'c', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 50, y: 5 } });
  const start = startCommand('FILLET', doc, new Set()).nextState!;
  const radius = handleCommandInput(start, 'R', doc, null, 0.5).nextState!;

  it('says what is valid and shows the current radius', () => {
    expect(radius.prompt).toBe('FILLET Enter fillet radius (0 or more) <25>:');
    expect(commandPrompt(radius, 'da')).toBe('FILLET Angiv afrundingsradius (0 eller mere) <25>:');
    expect(commandPrompt(radius, 'tr')).not.toBe(radius.prompt);
    expect(commandPrompt(radius, 'zh')).not.toBe(radius.prompt);
  });

  it.each([['25,5', 25.5], ['0,5', 0.5], ['+7,25', 7.25], ['1234,567', 1234.567], ['25.5', 25.5], ['0', 0], ['40', 40]])(
    'takes %s as radius %d',
    (input, value) => {
      const res = handleCommandInput(radius, input, doc, null, 0.5);
      expectFirstPick(res.nextState, value);
      expect(res.nextState?.numbers).toEqual([value]);
      expect(res.docPatch!(doc).settings.filletRadius).toBe(value);
      expect(res.logs).toBeUndefined();
    },
  );

  it.each(['abc', '-5', '-2,5', '1,000', '25,5,1', '25, 5', '@10,0', 'LINE'])('explains a valid radius after %s', input => {
    const res = handleCommandInput(radius, input, doc, null, 0.5);
    // The step is unchanged; bank-f-049 #3 also shows the hint on the canvas instruction.
    expect(res.nextState).toEqual({ ...radius, notice: HINT });
    expect(res.docPatch).toBeUndefined();
    expect(res.logs).toEqual([HINT]);
  });

  it('shows the radius hint in Danish, Turkish and Chinese', () => {
    expect(commandHistoryLine(HINT, 'en')).toBe(HINT);
    expect(commandHistoryLine(HINT, 'da')).toBe('FILLET: Angiv en radius på 0 eller mere, f.eks. 25.');
    expect(commandHistoryLine(HINT, 'tr')).toBe('FILLET: 0 veya daha büyük bir yarıçap girin, örn. 25.');
    expect(commandHistoryLine(HINT, 'zh')).toBe('FILLET: 请输入 0 或更大的半径，例如 25。');
  });

  it('gives the input field a radius placeholder instead of the point text', () => {
    const render = (uiLang: 'da' | 'en', activeCommand: ActiveCommandState) => renderToStaticMarkup(createElement(
      UiLanguageProvider, {
        lang: uiLang,
        children: createElement(CommandBar, {
          uiLang, activeCommand, logs: [], logIds: [], logReset: 0, historyExpanded: false, inputRef: { current: null },
          onSubmit() {}, onOptionClick() {}, onCancel() {},
        }),
      },
    ));
    expect(render('en', radius)).toContain('placeholder="Type the radius and press Enter, e.g. 25 or 12.5..."');
    expect(render('da', radius)).toContain('placeholder="Skriv radius og tryk Enter, f.eks. 25 eller 12,5..."');
    expect(render('en', radius)).not.toContain('Enter coordinate, M2P');
    expect(render('en', { ...radius, name: 'CHAMFER', mode: 'D1' })).toContain('Enter coordinate, M2P');
  });
});

describe('RESTORECORNER speaks of the same sharp corner as FILLET', () => {
  it('explains a wrong pick, restores the corner and says so in English and Danish', () => {
    const doc = corner();
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const first = handleCommandPoint(start, { x: 50, y: 0 }, doc, 0.5).nextState!;
    const done = handleCommandPoint(first, { x: 120, y: 70 }, doc, 0.5);
    expect(done.logs).toEqual(['FILLET: Applied radius 25. Use RESTORECORNER to restore the sharp corner.']);
    expect(commandHistoryLine(done.logs![0], 'da'))
      .toBe('FILLET: Afrunding med radius 25 oprettet. Brug RESTORECORNER til at genskabe det skarpe hjørne.');
    const filleted = done.docPatch!(doc);

    const restore = startCommand('RESTORECORNER', filleted, new Set()).nextState!;
    expect(restore.prompt).toBe('RESTORECORNER: Pick a fillet arc or chamfer line to restore its sharp corner:');
    expect(commandPrompt(restore, 'da')).toBe('RESTORECORNER: Vælg en afrundingsbue eller affasningslinje for at genskabe det skarpe hjørne:');

    const arc = filleted.entities.find(e => e.type === 'arc');
    expect(arc?.type).toBe('arc');
    const miss = handleCommandPoint(restore, { x: 120, y: 110 }, filleted, 0.5);
    expect(miss.nextState).toBe(restore);
    expect(miss.logs).toEqual(['RESTORECORNER: Pick a fillet arc or chamfer line that can be restored.']);
    expect(commandHistoryLine(miss.logs![0], 'da')).toBe('RESTORECORNER: Vælg en afrundingsbue eller affasningslinje, der kan genskabes.');
    for (const old of ['smart', 'intersect']) expect(miss.logs![0]).not.toContain(old);

    const a = arc as Extract<typeof arc, { type: 'arc' }>;
    const ends = [a.startAngle, a.endAngle].map(t => ({ x: Math.cos(t), y: Math.sin(t) }));
    const dir = { x: ends[0].x + ends[1].x, y: ends[0].y + ends[1].y };
    const len = Math.hypot(dir.x, dir.y);
    const onArc = { x: a.center.x + (a.radius * dir.x) / len, y: a.center.y + (a.radius * dir.y) / len };
    const restored = handleCommandPoint(restore, onArc, filleted, 0.5);
    expect(restored.logs).toEqual(['RESTORECORNER: Sharp corner restored.']);
    expect(restored.pushUndo).toBe(true);
    expect(restored.logs).toEqual(['RESTORECORNER: Sharp corner restored.']);
    expect(commandHistoryLine(restored.logs![0], 'da')).toBe('RESTORECORNER: Det skarpe hjørne er genskabt.');
    expect(restored.docPatch!(filleted).entities.some(e => e.type === 'arc')).toBe(false);
  });

  it('has a translation for every new FILLET and RESTORECORNER text in Danish, Turkish and Chinese', () => {
    const keys = [
      'prompt::FILLET (R={v0}) Select first line, arc, or circle [Radius/Polyline/R=0]:',
      'prompt::FILLET Enter fillet radius ({v0} or more) <{v1}>:',
      'log::FILLET: Applied radius {v0}. Use RESTORECORNER to restore the sharp corner.',
      'log::FILLET: Applied radius {v0} (removed {v1} invalidated constraint(s)). Use RESTORECORNER to restore the sharp corner.',
      'log::FILLET: Enter a radius of {v0} or more, e.g. {v1}.',
      'prompt::RESTORECORNER: Pick a fillet arc or chamfer line to restore its sharp corner:',
      'log::RESTORECORNER: Pick a fillet arc or chamfer line that can be restored.',
      'log::RESTORECORNER: Sharp corner restored.',
      'log::RESTORECORNER: Fillet or chamfer removed and sharp corner restored.',
    ];
    for (const lang of ['da', 'tr', 'zh'] as const) {
      for (const key of keys) expect(trUi(key, lang), `${lang}: ${key}`).not.toBe(key);
    }
  });
});

it('dims the command banner under the cursor instead of leaving only the ✕', async () => {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string, enc: string) => string };
  const css = readFileSync('src/styles.css', 'utf8');
  const rule = /\.drafting-prompt\.clear-target:not\(:hover\):not\(:focus-within\) > :not\(button\) \{([^}]*)\}/.exec(css);
  expect(rule).not.toBeNull();
  const opacity = Number(/opacity:\s*([\d.]+)/.exec(rule![1])?.[1]);
  expect(opacity).toBeGreaterThanOrEqual(0.4);
});
