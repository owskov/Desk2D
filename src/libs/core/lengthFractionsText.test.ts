// broek-indtastning-01: the lines that say which number 6-3/4 became are shown in all 13 languages.
import { beforeAll, describe, expect, it } from 'vitest';
import { historyRestLine } from './historyRestText';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, trFmt, type AppLanguage } from './i18n';
import { lengthReadingLine } from './lengthFractions';
import { scriptErrorText } from './scriptConsoleText';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => {
  await Promise.all(OTHER.map((l) => loadAppLanguage(l)));
});

const LINES = [
  lengthReadingLine({ raw: '6-3/4', as: 'fraction', value: 6.75 }),
  lengthReadingLine({ raw: '6 3/4', as: 'fraction', value: 6.75 }),
  lengthReadingLine({ raw: '100-3/4', as: 'subtraction', value: 99.25 }),
];
const KEYS = [
  '{v0} was not used: a space ends the input like Enter, so {v1} was entered on its own. Type {v2} without a space. Ctrl+Z undoes a point that was placed.',
  '{raw} was read as {whole} and {frac} = {value}. For {whole} minus {frac}, type ({whole})-{frac}.',
  '{raw} was read as {whole} and {frac} = {value}.',
  '{raw} was calculated as {whole} minus {frac} = {value}. For {whole} and {frac}, type {whole}+{frac}.',
  'Invalid input "{input}" after "{whole}": a space ends the input like Enter. Type {suggestion} without a space.',
];

describe('fraction lines in every language', () => {
  it('writes the engine lines in English', () => {
    expect(LINES).toEqual([
      '6-3/4 was read as 6 and 3/4 = 6.75. For 6 minus 3/4, type (6)-3/4.',
      '6 3/4 was read as 6 and 3/4 = 6.75.',
      '100-3/4 was calculated as 100 minus 3/4 = 99.25. For 100 and 3/4, type 100+3/4.',
    ]);
  });

  it('translates them in Danish, keeping the numbers as typed', () => {
    expect(LINES.map((l) => historyRestLine(l, 'da'))).toEqual([
      '6-3/4 blev læst som 6 og 3/4 = 6.75. Skriv (6)-3/4 for 6 minus 3/4.',
      '6 3/4 blev læst som 6 og 3/4 = 6.75.',
      '100-3/4 blev regnet som 100 minus 3/4 = 99.25. Skriv 100+3/4 for 100 og 3/4.',
    ]);
    expect(scriptErrorText('Line 1: Invalid input "3/4" after "6": a space ends the input like Enter. Type 6-3/4 without a space.', 'da'))
      .toBe('Linje 1: Ugyldig indtastning "3/4" efter "6": et mellemrum afslutter indtastningen ligesom Enter. Skriv 6-3/4 uden mellemrum.');
  });

  it('has every key, with the same placeholders, in all 13 languages', () => {
    for (const lang of OTHER) {
      for (const key of KEYS) {
        const v = UI_TRANSLATIONS[lang]?.[key];
        expect(v, `${lang}: ${key}`).toBeTruthy();
        expect(v).not.toBe(key);
        expect((v!.match(/\{\w+\}/g) ?? []).sort()).toEqual((key.match(/\{\w+\}/g) ?? []).sort());
        for (const keyName of ['Ctrl+Z', 'Enter']) if (key.includes(keyName)) expect(v).toContain(keyName);
      }
      for (const line of LINES) expect(historyRestLine(line, lang), `${lang}: ${line}`).not.toBeNull();
    }
    expect(trFmt(KEYS[0], { v0: '3/4', v1: '6', v2: '6-3/4' }, 'de')).toContain('Geben Sie 6-3/4 ohne Leerzeichen ein');
  });
});
