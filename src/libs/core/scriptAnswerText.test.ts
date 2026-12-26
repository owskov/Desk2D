// script-svar-01: the messages of a script whose answers stand on their own lines are shown in all 13 languages.
import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, type AppLanguage } from './i18n';
import { SCRIPT_ANSWER_TEXTS, scriptNoticeText } from './scriptAnswerText';
import { scriptErrorText } from './scriptConsoleText';
import { SCRIPT_DIALOG_HINTS, SCRIPT_DIALOG_STOP_NAMELESS, scriptDialogStopText } from './scriptDialogStop';
import { createBlankDocument } from './index';
import { runCadScript } from '../scripting/scriptRunner';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => {
  await Promise.all(OTHER.map((l) => loadAppLanguage(l)));
});

const KEYS = [...SCRIPT_ANSWER_TEXTS, SCRIPT_DIALOG_STOP_NAMELESS, SCRIPT_DIALOG_HINTS.filePicker];
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe('script answer messages in every language', () => {
  it('has every key, with the same placeholders, in all 13 languages', () => {
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    for (const lang of OTHER) {
      for (const key of KEYS) {
        const v = UI_TRANSLATIONS[lang]?.[`tekstfejl::${key}`];
        expect(v, `${lang}: ${key}`).toBeTruthy();
        expect(v).not.toBe(key);
        expect(placeholders(v!)).toEqual(placeholders(key));
        for (const word of ['-GROUP', 'DWG To PDF.pc3', 'Create (C)', 'A0']) if (key.includes(word)) expect(v, `${lang}: ${word}`).toContain(word);
      }
    }
  });

  it('a missing answer, in Danish, with its line, command and question', () => {
    const res = runCadScript('-PURGE\nCIRCLE 0,0 5\n', createBlankDocument('T'));
    expect(scriptErrorText(res.error!, 'da')).toBe(
      'Linje 2: -PURGE venter stadig på et svar på "Enter type of unused objects to purge [Blocks/Dimstyles/Groups/LAyers/LTypes/textSTyles/Zero-length geometry/Empty text objects/All]". "CIRCLE" starter en ny kommando, så svaret mangler. Skriv svaret på linjen før.',
    );
  });

  it('a refused answer, in German, with the reason translated', () => {
    const res = runCadScript('-INSERT\nNOPE\n', createBlankDocument('T'));
    expect(scriptErrorText(res.error!, 'de')).toBe('Zeile 2: Ungültige Antwort "NOPE" für -INSERT: Block "NOPE" ist nicht in dieser Zeichnung.');
  });

  it('the IMAGEATTACH notice, in Spanish', () => {
    const res = runCadScript('IMAGEATTACH\nCIRCLE 0,0 5\n', createBlankDocument('T'));
    expect(res.notices).toHaveLength(1);
    expect(scriptNoticeText(res.notices![0], 'es')).toBe(
      'Línea 1: IMAGEATTACH se omitió: abre un selector de archivos que un script no puede rellenar. Adjunte el archivo después con IMAGEATTACH en la línea de comandos.',
    );
  });
});

describe('point 4: "This command" and the stop after the last line', () => {
  it('the nameless stop is in the app language', () => {
    const text = scriptDialogStopText('', 'unknown');
    expect(text).toBe(SCRIPT_DIALOG_STOP_NAMELESS);
    expect(scriptErrorText(text, 'da')).toBe('Denne kommando åbner en dialog, som et script ikke kan udfylde. Scriptet stoppede her, så de næste linjer ikke køres som kommandoer.');
    expect(scriptErrorText(`Line 4: ${text}`, 'fr')).toMatch(/^Ligne 4 ?: Cette commande ouvre une boîte de dialogue/);
  });

  it('a stop after the last line keeps its "Line N:" in the app language', () => {
    expect(scriptErrorText(`Line 7: ${scriptDialogStopText('COUNT', 'count')}`, 'da')).toBe(
      'Linje 7: COUNT åbner en dialog, som et script ikke kan udfylde. Scriptet stoppede her, så de næste linjer ikke køres som kommandoer.',
    );
  });

  it('a prompt still waiting at the end of the script names the last line, in the app language', () => {
    const res = runCadScript('CIRCLE 0,0 5\n\n-VIEW\nS\n\n', createBlankDocument('T'));
    expect(res.error).toBe('Line 4: -VIEW is still waiting for an answer to "Enter view name to save", but the script ended. Write the answer on a new line at the end.');
    expect(scriptErrorText(res.error!, 'sv')).toBe('Rad 4: -VIEW väntar fortfarande på ett svar på "Enter view name to save", men skriptet tog slut. Skriv svaret på en ny rad i slutet.');
  });
});
