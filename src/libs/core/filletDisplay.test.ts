import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { CommandBar } from '../../components/CommandBar';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { resolveInterruptingCommand } from '../../engine/symbolDomainCommands';
import { commandHistoryLine, commandPrompt } from './commandDisplay';
import { trUi } from './i18n';

it('keeps FILLET input keywords and radius values when switching language', () => {
  const doc = createBlankDocument();
  doc.settings.filletRadius = 25;
  const start = startCommand('FILLET', doc, new Set()).nextState!;
  expect(start.options?.find(o => o.keyword === 'ZERO')?.labelDa).toBeUndefined();
  expect(trUi('R=0 (Sharp)', 'da', 'option')).toBe('R=0 (skarpt)');
  expect(trUi('Polyline', 'da', 'option')).toBe('Polylinje');
  const restore = startCommand('RESTORECORNER', doc, new Set()).nextState!;
  expect(commandPrompt(restore, 'da')).toContain('det skarpe hjørne');
  expect(commandPrompt(restore, 'en')).toBe(restore.prompt);
  const radius = handleCommandInput(start, 'R', doc, null, 0.1).nextState!;
  const custom = handleCommandInput(radius, '12.5', doc, null, 0.1).nextState!;
  const zero = handleCommandInput(start, 'ZERO', doc, null, 0.1).nextState!;
  for (const [state, expected] of [
    [start, 'FILLET (R=25) Vælg første linje, bue eller cirkel [Radius/Polylinje/R=0]:'],
    [radius, 'FILLET Angiv afrundingsradius (0 eller mere) <25>:'],
    [custom, 'FILLET (R=12.5) Vælg første linje, bue eller cirkel [Radius/Polylinje/R=0]:'],
    [zero, 'FILLET (R=0) Vælg første linje, bue eller cirkel [Radius/Polylinje/R=0]:'],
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
      uiLang, activeCommand, logs, logIds: logs.map((_, i) => i), logReset: 0, historyExpanded: true, inputRef: { current: null },
      onSubmit() {}, onOptionClick() {}, onEscape() {}, onCancelCommand() {},
    }));
    const en = render('en');
    const da = render('da');
    expect(render('en')).toBe(en);
    expect(logs).toEqual(original);
    expect(en).toContain(activeCommand.prompt);
    expect(en.split(original[0])).toHaveLength(3);
    expect.soft(commandPrompt(first, 'da')).toBe(`FILLET (R=${radius}) Vælg anden linje, bue eller cirkel:`);
    expect.soft(da.includes(`FILLET (R=${radius}) Vælg første linje, bue eller cirkel [Radius/Polylinje/R=0]:`)).toBe(true);
    const count = ['', ' Fjernede bindinger: 1.', ' Fjernede bindinger: 2.'][removed];
    const expected = radius === 25
      ? `FILLET: Afrunding med radius 25 oprettet.${count} Brug RESTORECORNER til at genskabe det skarpe hjørne.`
      : `FILLET: Skarpt hjørne oprettet.${count}`;
    const [drawer, log] = da.split('data-testid="cli-history"');
    for (const section of [drawer, log]) {
      expect.soft(section.match(/class="cli-log-line">([^<]+)</)?.[1]).toBe(expected);
    }
  },
);

it('does not infer corner memory from a positive radius or suggest Undo', () => {
  expect(commandHistoryLine('FILLET: Applied radius 12.5 (removed 12 invalidated constraint(s)).', 'da'))
    .toBe('FILLET: Afrunding med radius 12.5 oprettet. Fjernede bindinger: 12.');
});

it.each([0, 25])('explains a repeated FILLET pick at R=%i and keeps the original side', radius => {
  const doc = createBlankDocument();
  doc.settings.filletRadius = radius;
  doc.entities = [
    { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 } },
    { ...makeBaseProps(doc), type: 'line', p1: { x: 150, y: 30 }, p2: { x: 150, y: 150 } },
  ];
  const start = startCommand('FILLET', doc, new Set()).nextState!;
  const first = handleCommandPoint(start, { x: 60, y: 0 }, doc, 0.1).nextState!;
  const repeat = handleCommandPoint(first, { x: 90, y: 0 }, doc, 0.1);
  const raw = 'FILLET: Already selected. Pick a different line, arc, or circle.';
  // The step is unchanged; bank-f-049 #3 also shows the line on the canvas instruction.
  expect(repeat.nextState).toEqual({ ...first, notice: raw });
  expect(first.clickPoints).toEqual([{ x: 60, y: 0 }]);
  expect(repeat.docPatch).toBeUndefined();
  expect(repeat.pushUndo).toBeUndefined();
  expect(repeat.logs).toEqual([raw]);
  expect(commandHistoryLine(raw, 'da')).toBe('FILLET: Allerede valgt. Vælg en anden linje, bue eller cirkel.');
  expect(commandHistoryLine(raw, 'en')).toBe(raw);
  const result = handleCommandPoint(repeat.nextState!, { x: 150, y: 90 }, doc, 0.1);
  expect(result.pushUndo).toBe(true);
  expect(result.docPatch!(doc).entities).toHaveLength(radius ? 3 : 2);
});

it('explains a missed FILLET pick in both Danish histories without changing the command or its log', () => {
  const doc = createBlankDocument();
  const activeCommand = startCommand('FILLET', doc, new Set()).nextState!;
  const miss = handleCommandPoint(activeCommand, { x: 535, y: 150 }, doc, 0.1);
  const logs = miss.logs!;
  const raw = 'FILLET: Click a Line, Arc, or Circle entity (or choose Polyline option).';
  // The step is unchanged; bank-f-049 #3 also shows the line on the canvas instruction.
  expect(miss.nextState).toEqual({ ...activeCommand, notice: raw });
  const da = 'FILLET: Klik på en linje, bue eller cirkel, eller vælg Polylinje [P].';
  const render = (uiLang: 'da' | 'en') => renderToStaticMarkup(createElement(CommandBar, {
    uiLang, activeCommand, logs, logIds: logs.map((_, i) => i), logReset: 0, historyExpanded: true, inputRef: { current: null },
    onSubmit() {}, onOptionClick() {}, onEscape() {}, onCancelCommand() {},
  }));
  expect(render('en').split(raw)).toHaveLength(3);
  expect(render('da').split(da)).toHaveLength(3);
  expect(render('en').split(raw)).toHaveLength(3);
  expect(logs).toEqual([raw]);
  expect(handleCommandInput(activeCommand, 'P', doc, null, 0.1).nextState?.mode).toBe('P');
  for (const other of ['> ' + raw, raw + '.f2d', raw.replace('FILLET', 'CHAMFER')]) {
    expect(commandHistoryLine(other, 'da')).toBe(other);
  }
});

it.each([
  ['Object is on a locked layer.', 'Objektet ligger på et låst lag.'],
  ['Parametric FIX constraint prevents filleting anchored line.', 'Bindingen FIX forhindrer afrunding af den fastlåste linje.'],
  ['Rejected because retained parametric constraints could not be satisfied.', 'Afrundingen kan ikke udføres med de resterende bindinger.'],
  ['Cannot apply radius 12.5 (radius too large for segments or lines are parallel).', 'Radius 12.5 er for stor til linjestykkerne, eller linjerne er parallelle.'],
])('translates a FILLET line error: %s', (message, expected) => {
  const raw = 'FILLET: ' + message;
  expect(commandHistoryLine(raw, 'da')).toBe('FILLET: ' + expected);
  expect(commandHistoryLine(raw, 'en')).toBe(raw);
});

it('leaves adjacent messages, user input and filenames alone', () => {
  for (const line of [
    '> FILLET: Sharp corner created.', 'FILLET: Sharp corner created.f2d', 'FILLET: Applied radius text.',
    'FILLET: Sharp corner created. Use RESTORECORNER to restore the sharp corner.',
    'RESTORECORNER: Sharp corner created.', 'LIST: FILLET: Sharp corner created.', 'BOUNDARY: Applied radius 25.',
  ]) expect(commandHistoryLine(line, 'da')).toBe(line);
  for (const prompt of [
    'FILLET (R=x) Select first line:',
    'FILLET (R=25) Select first line: sample', 'CHAMFER (R=25) Select first line:',
  ]) expect(commandPrompt({ prompt }, 'da')).toBe(prompt);
});

it('shows the line-and-arc and polyline FILLET texts in Danish from the same locale keys', () => {
  for (const [raw, da] of [
    ['FILLET: Applied radius 25 between line and arc.', 'FILLET: Afrunding med radius 25 oprettet mellem linje og bue.'],
    ['FILLET (Polyline): Rounded polyline corners with radius 25.', 'FILLET (Polylinje): Polylinjens hjørner er afrundet med radius 25.'],
    ['RESTORECORNER: Sharp corner restored.', 'RESTORECORNER: Det skarpe hjørne er genskabt.'],
    ['RESTORECORNER: Original source lines missing.', 'RESTORECORNER: De oprindelige linjer findes ikke længere.'],
  ]) {
    expect(commandHistoryLine(raw, 'da')).toBe(da);
    expect(commandHistoryLine(raw, 'en')).toBe(raw);
  }
  const prompt = 'FILLET (Polyline R=25) Select polyline to round all corners:';
  expect(commandPrompt({ prompt }, 'da')).toBe('FILLET (Polylinje R=25) Vælg den polylinje, hvis hjørner skal afrundes:');
  expect(commandPrompt({ prompt }, 'en')).toBe(prompt);
});

it('keeps the English FILLET texts byte for byte', () => {
  const raw = 'FILLET: Applied radius 1e-8 (removed 2 invalidated constraint(s)). Use RESTORECORNER to restore the sharp corner.';
  expect(commandHistoryLine(raw, 'en')).toBe(raw);
  expect(commandHistoryLine(raw, 'da')).toBe('FILLET: Afrunding med radius 1e-8 oprettet. Fjernede bindinger: 2. Brug RESTORECORNER til at genskabe det skarpe hjørne.');
});

it('lets a typed RESTORECORNER end the repeating FILLET, and says so in the chosen language', () => {
  const doc = createBlankDocument();
  doc.entities.push(
    { ...makeBaseProps(doc), id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...makeBaseProps(doc), id: 'b', type: 'line', p1: { x: 120, y: 20 }, p2: { x: 120, y: 120 } },
  );
  const start = startCommand('FILLET', doc, new Set()).nextState!;
  const first = handleCommandPoint(start, { x: 50, y: 0 }, doc, 2).nextState!;
  const done = handleCommandPoint(first, { x: 120, y: 70 }, doc, 2);
  const again = done.nextState!;
  expect(again.name).toBe('FILLET'); // FILLET repeats after the corner …
  for (const s of [start, first, again]) {
    expect(resolveInterruptingCommand(s, 'RESTORECORNER')).toBe('RESTORECORNER'); // … so the advised command must start
    expect(resolveInterruptingCommand(s, 'restorecorner')).toBe('RESTORECORNER');
    for (const keyword of ['R', 'radius', 'P', 'Polyline', 'ZERO', '25', '-5', '10,20', '']) {
      expect(resolveInterruptingCommand(s, keyword)).toBeNull();
    }
  }
  const radius = handleCommandInput(start, 'R', doc, null, 2).nextState!;
  expect(resolveInterruptingCommand(radius, 'RESTORECORNER')).toBeNull(); // the radius prompt keeps its own answer
  const notice = 'FILLET: Finished — starting RESTORECORNER.';
  expect(commandHistoryLine(notice, 'en')).toBe(notice);
  expect(commandHistoryLine(notice, 'da')).toBe('FILLET: Afsluttet — starter RESTORECORNER.');
  // oversaet-rest-app-01: the same notice from any pick tool (App.tsx) now reads like FILLET's.
  expect(commandHistoryLine('WIRECONNECT: Finished — starting LINE.', 'da')).toBe('WIRECONNECT: Afsluttet — starter LINE.');
  const missed = 'RESTORECORNER: Pick a fillet arc or chamfer line that can be restored.';
  expect(commandHistoryLine(missed, 'en')).toBe(missed);
  expect(commandHistoryLine(missed, 'da')).toBe('RESTORECORNER: Vælg en afrundingsbue eller affasningslinje, der kan genskabes.');
});
