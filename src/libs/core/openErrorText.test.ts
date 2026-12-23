import { beforeAll, describe, expect, it } from 'vitest';
import { DxfImportTooLargeError } from '../dxf/parser';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, type AppLanguage } from './i18n';
import type { DiagnosticErrorSource } from './diagnostics';
import { dxfTooLargeText, errorReportOfferText } from './openErrorText';

// F-032: the error-report banner after a failed open was English for every UI language but Danish.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en' | 'da'> => l !== 'en' && l !== 'da');
const SOURCES: DiagnosticErrorSource[] = ['import', 'export', 'app'];

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => loadAppLanguage(l)));
});

describe('F-032 error-report banner after a failed open', () => {
  it('keeps the English and Danish wording', () => {
    expect(errorReportOfferText('import', 'en')).toBe('Error while opening a file. Send an error report? You can review it before sending.');
    expect(errorReportOfferText('export', 'en')).toBe('Error while saving/exporting. Send an error report? You can review it before sending.');
    expect(errorReportOfferText('app', 'en')).toBe('Error. Send an error report? You can review it before sending.');
    expect(errorReportOfferText('import', 'da')).toBe('Fejl ved åbning af en fil. Send en fejlrapport? Du kan gennemgå den, før du sender.');
    expect(errorReportOfferText('export', 'da')).toBe('Fejl ved gem/eksport. Send en fejlrapport? Du kan gennemgå den, før du sender.');
    expect(errorReportOfferText('app', 'da')).toBe('Fejl. Send en fejlrapport? Du kan gennemgå den, før du sender.');
  });

  it('shows the banner sentence in every other UI language', () => {
    expect(errorReportOfferText('import', 'de')).toBe('Fehler beim Öffnen einer Datei. Fehlerbericht senden? Sie können ihn vor dem Senden prüfen.');
    for (const lang of OTHER_LANGS) {
      const seen = new Set<string>();
      for (const source of SOURCES) {
        const text = errorReportOfferText(source, lang);
        expect(text, `[${lang}] ${source}`).not.toBe(errorReportOfferText(source, 'en'));
        seen.add(text);
      }
      expect(seen.size, `[${lang}] open, save and other errors read differently`).toBe(SOURCES.length);
    }
  });

  it('labels the banner buttons in every UI language', () => {
    for (const lang of OTHER_LANGS) {
      for (const label of ['Review & send…', 'Not now', "Don't ask again"]) {
        expect(trUi(label, lang), `[${lang}] ${label}`).not.toBe(label);
      }
    }
  });

  it('explains a DXF that is too large to open in every UI language', () => {
    const name = 'plan.dxf';
    const english = new DxfImportTooLargeError(name).message;
    expect(dxfTooLargeText(name, english, 'en')).toBe(english);
    // The catalog key must stay identical to the engine's English message, or English and the key drift apart.
    expect(trUi('"{v0}" is too large to open on this device: it needs more memory than the app can use. Nothing was changed. Close other open drawings (or restart Desk2D) and try again. If it still does not open, split the drawing, purge unused blocks/layers (PURGE) or export only the needed area/layers.', 'en').replace('{v0}', name)).toBe(english);
    expect(dxfTooLargeText(name, english, 'da')).toMatch(/^"plan\.dxf" er for stor til at åbne på denne enhed/);
    for (const lang of OTHER_LANGS) {
      const text = dxfTooLargeText(name, english, lang);
      expect(text, `[${lang}]`).not.toBe(english);
      expect(text, `[${lang}] names the file`).toContain('plan.dxf');
      expect(text, `[${lang}] keeps the command name`).toContain('PURGE');
    }
  });
});
