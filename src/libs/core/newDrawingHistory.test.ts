import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';

// ny-fane-navne-dubletfil-01: history lines stay English in the saved log, but are shown in the user's language.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

describe('the "+ New" history line in every language', () => {
  const line = 'NEW: Opened blank F2D drawing "Tegning1.f2d" (mm).';

  it('keeps the stored English line unchanged in English', () => {
    expect(commandHistoryLine(line, 'en')).toBe(line);
  });

  it('shows the line without the English "NEW:" prefix in the 12 other languages', () => {
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toMatch(/^NEW\s*[:：]/);
      expect(shown, lang).not.toContain('Opened blank');
      expect(shown, lang).toContain('"Tegning1.f2d" (mm)');
      expect(shown, lang).toContain('F2D');
    }
    expect(commandHistoryLine(line, 'da')).toBe('Åbnede en tom F2D-tegning "Tegning1.f2d" (mm).');
  });
});

describe('the "already open" history line in every language', () => {
  const line = 'Already open: "Bracket.dxf". Switched to its tab.';

  it('is shown in the user\'s language and keeps the file name unchanged', () => {
    expect(commandHistoryLine(line, 'en')).toBe(line);
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toBe(line);
      expect(shown, lang).not.toContain('Already open');
      expect(shown, lang).toContain('"Bracket.dxf"');
    }
    expect(commandHistoryLine(line, 'da')).toBe('Allerede åben: "Bracket.dxf". Skiftede til fanen.');
  });
});
