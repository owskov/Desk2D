/**
 * The file studio's Save/Close texts, its Feedback button and the readers' unit messages in other UI languages,
 * through paths that existed before the translation: ContextFeedbackButton, laserCleanMessage (Laser Clean's
 * warnings), commandHistoryLine (the history after opening a drawing) and the studio source itself.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { ContextFeedbackButton } from '../ContextFeedback';
import { UiLanguageProvider } from '../UiLanguageContext';
import { commandHistoryLine } from '../../libs/core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '../../libs/core/i18n';
import { unsupportedInsunitsReason } from '../../libs/dxf/declaredUnits';
import { laserCleanMessage } from '../../libs/laser/laserCleanText';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER.map((l) => loadAppLanguage(l))));

const feedbackButton = (lang: AppLanguage) => {
  const html = renderToStaticMarkup(
    React.createElement(UiLanguageProvider, {
      lang,
      children: React.createElement(ContextFeedbackButton, { toolId: 'batch:laser-clean', toolLabel: 'Studio X' }),
    }),
  );
  const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1] ?? '';
  return { label: attr('aria-label'), title: attr('title') };
};

describe('Feedback button in the studios', () => {
  it('names the tool and says the work stays open in the UI language', () => {
    expect(feedbackButton('en')).toEqual({ label: 'Feedback on Studio X', title: 'Feedback on Studio X — your work here stays open' });
    expect(feedbackButton('da')).toEqual({ label: 'Feedback om Studio X', title: 'Feedback om Studio X — dit arbejde her forbliver åbent' });
    expect(feedbackButton('de')).toEqual({ label: 'Feedback zu Studio X', title: 'Feedback zu Studio X — Ihre Arbeit hier bleibt geöffnet' });
    for (const lang of OTHER) {
      const { label, title } = feedbackButton(lang);
      expect(label, lang).toContain('Studio X');
      expect(label, lang).not.toMatch(/^Feedback on /);
      expect(title, lang).not.toContain('your work here stays open');
    }
  });
});

async function readSource(file: string): Promise<string> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string, enc: string) => string };
  return readFileSync(file, 'utf8');
}

describe('BatchFileStudio source', () => {
  it('has no Danish-only branches and no "(s)" wording left', async () => {
    const src = await readSource('src/components/batch/BatchFileStudio.tsx');
    expect(src).not.toMatch(/uiLang === 'da'/);
    expect(src).not.toMatch(/Gemte |findes allerede|er ikke gemt endnu|Gemning fejlede|Den åbne tegning|Dine noter/);
    expect(src).not.toMatch(/file\(s\)/);
    expect(src).not.toMatch(/`Write the \$\{itemVerb\} files`/);
  });
});

// Every unit code unsupportedInsunitsReason names, plus an unknown one ("code 99").
const CODES = [3, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 99];
const NOTES = [
  'Units not declared by INSUNITS — read as inches from LUNITS; check the size before cutting.',
  'The DWG does not declare units — read as millimetres; check the size before cutting.',
  'The DXF does not declare units — read as mm; check the size before cutting.',
  'units not declared by $INSUNITS — read as in from $MEASUREMENT/$LUNITS; check the size before cutting',
];

describe('Reader unit messages', () => {
  it('shows the unsupported-units reason and the unit notes in every language (Laser Clean warnings)', () => {
    for (const lang of OTHER) {
      for (const code of CODES) {
        for (const format of ['DXF', 'DWG']) {
          const en = unsupportedInsunitsReason(code, format)!;
          const shown = laserCleanMessage(en, lang);
          expect(shown, `${lang} ${format} ${code}`).not.toBe(en);
          expect(shown, `${lang} ${format} ${code}`).toContain(`$INSUNITS ${code}`);
          expect(shown, `${lang} ${format} ${code}`).toContain(format);
          expect(shown, `${lang} ${format} ${code}`).not.toContain('declares its units');
        }
      }
      for (const note of NOTES) expect(laserCleanMessage(note, lang), `${lang}: ${note}`).not.toBe(note);
    }
    expect(laserCleanMessage(unsupportedInsunitsReason(10, 'DXF')!, 'da')).toBe(
      'DXF-filen angiver sine enheder som yard ($INSUNITS 10), som Desk2D ikke kan omregne — eksportér den igen i mm, cm, m, tommer eller fod. Intet blev ændret.',
    );
    expect(laserCleanMessage(NOTES[2], 'de')).toBe('Die DXF-Datei gibt keine Einheiten an — als mm gelesen; prüfen Sie die Größe vor dem Schneiden.');
    expect(laserCleanMessage(unsupportedInsunitsReason(99, 'DWG')!, 'de')).toContain('Code 99');
  });

  it('shows the warning after opening such a drawing in the history language', () => {
    const reason = unsupportedInsunitsReason(14, 'DXF')!.replace(' Nothing was changed.', '');
    const line = `Warning: "part 7.dxf" — ${reason} Laser Cleanup asks you to resolve the unit declaration.`;
    expect(commandHistoryLine(line, 'en')).toBe(line);
    expect(commandHistoryLine(line, 'da')).toBe(
      'Advarsel: "part 7.dxf" — DXF-filen angiver sine enheder som decimeter ($INSUNITS 14), som Desk2D ikke kan omregne — eksportér den igen i mm, cm, m, tommer eller fod. DXF-laserrensning beder dig afklare enhedsangivelsen.',
    );
    for (const lang of OTHER) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toBe(line);
      expect(shown, lang).toContain('"part 7.dxf"');
      expect(shown, lang).not.toContain('Laser Cleanup asks');
    }
  });
});
