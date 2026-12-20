import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { CommandBar } from '../../components/CommandBar';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { commandHistoryLine, commandPrompt } from './commandDisplay';

it('keeps FILLET input keywords and radius values when switching language', () => {
  const doc = createBlankDocument();
  doc.settings.filletRadius = 25;
  const start = startCommand('FILLET', doc, new Set()).nextState!;
  const radius = handleCommandInput(start, 'R', doc, null, 0.1).nextState!;
  const custom = handleCommandInput(radius, '12.5', doc, null, 0.1).nextState!;
  const zero = handleCommandInput(start, 'ZERO', doc, null, 0.1).nextState!;
  for (const [state, expected] of [
    [start, 'FILLET (Radius=25) Vælg første linje eller [Radius/Polyline/R=0]:'],
    [radius, 'FILLET Angiv afrundingsradius:'],
    [custom, 'FILLET (R=12.5) Vælg første linje:'],
    [zero, 'FILLET (R=0, skarpt hjørne) Vælg første linje:'],
  ] as const) {
    const original = state.prompt;
    expect.soft(commandPrompt(state, 'da')).toBe(expected);
    expect(commandPrompt(state, 'en')).toBe(original);
  }
  expect(commandPrompt({ ...start, promptDa: 'Egen vejledning' }, 'da')).toBe('Egen vejledning');
});

it.each([0, 1e-8, 25].flatMap(radius => [0, 1, 2].map(removed => ({ radius, removed }))))(
  'shows FILLET R=$radius with $removed removals in the prompt, log and F2 history',
  ({ radius, removed }) => {
    const doc = createBlankDocument();
    doc.settings.filletRadius = radius;
    doc.entities = [
      { ...makeBaseProps(doc), type: 'line', p1: { x: 500, y: 150 }, p2: { x: 600, y: 150 } },
      { ...makeBaseProps(doc), type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 120 } },
    ];
    doc.constraints = doc.entities.slice(0, removed).map(({ id }) => ({
      id: `length-${id}`, category: 'dimensional', kind: 'distance', entityIds: [id], targetValue: 100,
    }));
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const first = handleCommandPoint(start, { x: 535, y: 150 }, doc, 0.1).nextState!;
    const result = handleCommandPoint(first, { x: 630, y: 60 }, doc, 0.1);
    const activeCommand = result.nextState!;
    const logs = result.logs!;
    const original = [...logs];
    const render = (uiLang: 'da' | 'en') => renderToStaticMarkup(createElement(CommandBar, {
      uiLang, activeCommand, logs, historyExpanded: true, inputRef: { current: null },
      onSubmit() {}, onOptionClick() {}, onCancel() {},
    }));
    const en = render('en');
    const da = render('da');
    expect(render('en')).toBe(en);
    expect(logs).toEqual(original);
    expect(en).toContain(activeCommand.prompt);
    expect(en.split(original[0])).toHaveLength(3);
    expect.soft(commandPrompt(first, 'da')).toBe(`FILLET (R=${radius}) Vælg anden linje eller bue:`);
    expect.soft(da.includes(`FILLET (R=${radius}) Vælg første linje eller bue [Radius/Polyline]:`)).toBe(true);
    const count = ['', ' 1 binding fjernet.', ' 2 bindinger fjernet.'][removed];
    const expected = radius === 25
      ? `FILLET: Afrunding med radius 25 oprettet.${count} Brug RESTORECORNER til at genskabe den skarpe skæring.`
      : `FILLET: Skarpt hjørne oprettet.${count}`;
    const [drawer, log] = da.split('data-testid="cli-history"');
    for (const section of [drawer, log]) {
      expect.soft(section.match(/class="cli-log-line">([^<]+)</)?.[1]).toBe(expected);
    }
  },
);

it('does not infer corner memory from a positive radius or suggest Undo', () => {
  expect(commandHistoryLine('FILLET: Applied radius 12.5 (removed 12 invalidated constraint(s)).', 'da'))
    .toBe('FILLET: Afrunding med radius 12.5 oprettet. 12 bindinger fjernet.');
});

it('leaves adjacent messages, user input and filenames alone', () => {
  for (const line of [
    '> FILLET: Sharp corner created.', 'FILLET: Sharp corner created.f2d', 'FILLET: Applied radius text.',
    'FILLET: Sharp corner created. Use RESTORECORNER to restore the sharp intersection.',
    'FILLET: Applied radius 25 between line and arc.', 'FILLET (Polyline): Rounded polyline corners with radius 25.',
    'RESTORECORNER: Sharp corner created.', 'LIST: FILLET: Sharp corner created.', 'BOUNDARY: Applied radius 25.',
  ]) expect(commandHistoryLine(line, 'da')).toBe(line);
  for (const prompt of [
    'FILLET (Polyline R=25) Select polyline to round all corners:', 'FILLET (R=x) Select first line:',
    'FILLET (R=25) Select first line: sample', 'CHAMFER (R=25) Select first line:',
  ]) expect(commandPrompt({ prompt }, 'da')).toBe(prompt);
});
