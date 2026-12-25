// vinkel-broek-og-valg-01: the lines about <45 (no angle lock) and the 44.5 reading are shown in all 13 languages.
import { beforeAll, describe, expect, it } from 'vitest';
import { historyRestLine } from '@core/historyRestText';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, type AppLanguage } from '@core/i18n';
import { scriptErrorText } from '@core/scriptConsoleText';
import { createBlankDocument } from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => {
  await Promise.all(OTHER.map((l) => loadAppLanguage(l)));
});

const KEYS = [
  'Invalid input {input}: there is no angle lock with <. Type the length and the angle together, for example @10<{angle}.',
  '{value} was not used as a length toward the cursor, because there is no angle lock with <{angle}. Type @{value}<{angle}.',
];

function engineLines(): string[] {
  const doc = createBlankDocument('Drawing1', 'in');
  const at = handleCommandPoint(startCommand('LINE', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0).nextState!;
  const lock = handleCommandInput(at, '<45-1/2', doc, null, 0);
  const next = handleCommandInput(lock.nextState!, '10', doc, null, 0);
  return [...lock.logs!, ...next.logs!];
}

describe('angle lock lines in every language', () => {
  it('translates them in Danish, keeping what was typed', () => {
    expect(engineLines().map((l) => historyRestLine(l, 'da'))).toEqual([
      'Ugyldigt input "<45-1/2": der findes ingen vinkellås med <. Skriv længden og vinklen sammen, for eksempel @10<45-1/2.',
      '10 blev ikke brugt som længde mod markøren, fordi der ikke findes nogen vinkellås med <45-1/2. Skriv @10<45-1/2.',
    ]);
    expect(historyRestLine('45-1/2 was calculated as 45 minus 1/2 = 44.5. For 45 and 1/2, type 45+1/2.', 'da'))
      .toBe('45-1/2 blev regnet som 45 minus 1/2 = 44.5. Skriv 45+1/2 for 45 og 1/2.');
    expect(scriptErrorText('Line 1: Invalid input "<45": there is no angle lock with <. Type the length and the angle together, for example @10<45.', 'de'))
      .toBe('Zeile 1: Ungültige Eingabe "<45": Mit < gibt es keine Winkelsperre. Geben Sie Länge und Winkel zusammen ein, zum Beispiel @10<45.');
  });

  it('has every key, with the same placeholders, in all 13 languages', () => {
    const lines = engineLines();
    for (const lang of OTHER) {
      for (const key of KEYS) {
        const v = UI_TRANSLATIONS[lang]?.[key];
        expect(v, `${lang}: ${key}`).toBeTruthy();
        expect(v).not.toBe(key);
        expect((v!.match(/\{\w+\}/g) ?? []).sort()).toEqual((key.match(/\{\w+\}/g) ?? []).sort());
        expect(v).toContain('<');
      }
      for (const line of lines) expect(historyRestLine(line, lang), `${lang}: ${line}`).not.toBeNull();
    }
  });
});
