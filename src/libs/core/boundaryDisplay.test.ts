import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveCommandName } from '@core/index';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { commandHistoryLine, commandPrompt } from './commandDisplay';
import { historyLine, historyPart } from './historyMessage';
import { isAppLanguageLoaded, loadAppLanguage, SUPPORTED_APP_LANGUAGES } from './i18n';

const prompt = 'BOUNDARY Pick internal point inside any enclosed region of lines/arcs/polylines:';
const miss = 'BOUNDARY: No enclosed region found at click point.';
const missDa = 'BOUNDARY: Intet lukket område ved klikpunktet.';
const hint = ' Open gap near (495.00, 81.00).';

describe.each(['BOUNDARY', 'BO'])('%s display', name => {
  it.each([false, true])('localizes a successful boundary (bridged: %s) without altering the log', bridged => {
    const doc = createBlankDocument();
    doc.settings.hatchGapTolerance = bridged ? 9 : 0;
    doc.entities = [
      [395, 30, 495, 30], [495, 30, 495, bridged ? 81 : 90], [495, 90, 395, 90], [395, 90, 395, 30],
    ].map(([x, y, x2, y2]) => ({
      ...makeBaseProps(doc), type: 'line', p1: { x, y }, p2: { x: x2, y: y2 },
    }));
    const state = startCommand(resolveCommandName(name)!, doc, new Set()).nextState!;
    const { logs } = handleCommandPoint(state, { x: 445, y: 60 }, doc, 0);
    const raw = logs![0];
    const expected = bridged ? 'BOUNDARY: Created closed polyline boundary (5 vertices, gap-bridged).'
      : 'BOUNDARY: Created closed polyline boundary (4 vertices).';
    expect(commandHistoryLine(raw, 'en')).toBe(expected);
    expect(commandHistoryLine(raw, 'da')).toBe(bridged
      ? 'BOUNDARY: Lukket polylinje med 5 punkter oprettet. Åbningen er lukket i den nye kontur.'
      : 'BOUNDARY: Lukket polylinje med 4 punkter oprettet.');
    expect(commandHistoryLine(raw, 'en')).toBe(expected);
    expect(logs).toEqual([expected]);
    for (const other of [raw.slice(0, -1), 'TEXT ' + raw, raw.replace('BOUNDARY', 'HATCH'), raw + ' extra', raw.replace(/[45] vertices/, '1 vertices')]) {
      expect(commandHistoryLine(other, 'da')).toBe(other);
    }
  });

  it.each([1, 2])('localizes the prompt and raw history with %i gaps', gaps => {
    const doc = createBlankDocument();
    doc.settings.hatchGapTolerance = 0;
    doc.entities = [
      [395, 30, 495, 30], [495, 30, 495, 81], [495, 90, 395, 90], [395, gaps === 1 ? 90 : 81, 395, 30],
    ].map(([x, y, x2, y2]) => ({
      ...makeBaseProps(doc), type: 'line', p1: { x, y }, p2: { x: x2, y: y2 },
    }));
    const state = startCommand(resolveCommandName(name)!, doc, new Set()).nextState!;
    expect(commandPrompt(state, 'en')).toBe(prompt);
    expect(commandPrompt(state, 'da')).toBe('BOUNDARY Klik inde i et lukket område af linjer, buer eller polylinjer:');
    expect(state.prompt).toBe(prompt);

    const { logs } = handleCommandPoint(state, { x: 445, y: 60 }, doc, 0);
    const raw = logs![0];
    const expected = gaps === 1 ? miss + hint : miss;
    expect(commandHistoryLine(raw, 'en')).toBe(expected);
    expect(commandHistoryLine(raw, 'da')).toBe(gaps === 1 ? missDa + ' Åbning nær (495.00, 81.00).' : missDa);
    expect(commandHistoryLine(raw, 'en')).toBe(expected);
    expect(logs).toEqual([expected]);
  });
});

it.each(['(-12.30, 0.00)', '(-0.00, -40.10)', '(0.00, 0.00)'])('preserves coordinate text %s', point => {
  expect(commandHistoryLine(miss + ' Open gap near ' + point + '.', 'da')).toBe(missDa + ' Åbning nær ' + point + '.');
});

it('keeps explicit prompts, HATCH and unrelated or incomplete text distinct', () => {
  expect(commandPrompt({ prompt, promptDa: 'Egen tekst' }, 'da')).toBe('Egen tekst');
  expect(commandPrompt({ prompt: 'HATCH Pick internal point (Pattern=SOLID)' }, 'da'))
    .toBe('HATCH Vælg indre punkt (Pattern=SOLID)');
  // The prompt.* catalog (oversaet-prompter-rest) translates this instruction after any command name, so HATCH is left out.
  for (const text of [prompt.slice(0, -1), prompt + ' more', prompt.replace('BOUNDARY', 'LINE')]) {
    expect(commandPrompt({ prompt: text }, 'da')).toBe(text);
  }
  for (const line of [miss.replace('BOUNDARY', 'HATCH') + hint, miss.replace('BOUNDARY', 'LINE'),
    'TEXT ' + miss, miss.slice(0, -1), miss + hint.slice(0, -1), miss + hint + ' more',
    miss + ' Open gap near (1.2, 0.00).', miss + ' Open gap near (1.00, ?).', 'BOUNDARY: Created polyline.']) {
    expect(commandHistoryLine(line, 'da')).toBe(line);
  }
});

// oversaet-rest-kommandoer-01 (UT R2): the runner writes the miss lines with historyLine, so the history shows them
// in every language. oversaet-prompter-rest: the prompt is shown in the UI language too.
it('shows the miss lines and the prompt in every other language', async () => {
  const missLine = historyLine('BOUNDARY: No enclosed region found at click point.{gap}', { gap: '' });
  const gapLine = historyLine('BOUNDARY: No enclosed region found at click point.{gap}', {
    gap: historyPart(' Open gap near ({x}, {y}).', { x: '495.00', y: '81.00' }),
  });
  expect([missLine, gapLine]).toEqual([miss, miss + hint]);
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    if (lang === 'da') continue;
    await loadAppLanguage(lang);
    expect(isAppLanguageLoaded(lang)).toBe(true);
    if (lang === 'en') expect(commandPrompt({ prompt }, lang)).toBe(prompt);
    else expect(commandPrompt({ prompt }, lang), lang).not.toContain('Pick internal point');
    if (lang === 'en') {
      expect(commandHistoryLine(missLine, lang)).toBe(miss);
      continue;
    }
    expect(commandHistoryLine(missLine, lang), lang).not.toBe(miss);
    const shown = commandHistoryLine(gapLine, lang);
    expect(shown, lang).toContain('495.00');
    expect(shown, lang).not.toContain('Open gap');
  }
});
