import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { searchHelpContent } from './helpContent';
import { loadAppLanguage, loadHelpLocale, trUi, type AppLanguage } from './i18n';
import ribbonSource from '../../components/Ribbon.tsx?raw';

// The AILASER tool is shown as »Illustrator → Laser«: »AI« was read as artificial intelligence. The command name and
// its aliases stay, and F1 Help still finds the tool on the old name.
const LANGS: AppLanguage[] = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
const OLD_NAME = /(^|[^A-Za-z])(AI|IA|YZ)\s*(→|->)/;
const uiFiles = import.meta.glob('../../locales/ui/*.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const helpFiles = import.meta.glob('../../locales/help/*.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;

describe('Illustrator → Laser (AILASER) name', () => {
  beforeAll(async () => {
    for (const lang of LANGS) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it('no UI or help text in any of the 13 languages still calls the tool AI → Laser (or IA / YZ)', () => {
    expect(Object.keys(uiFiles)).toHaveLength(13);
    expect(Object.keys(helpFiles)).toHaveLength(13);
    for (const [file, raw] of Object.entries({ ...uiFiles, ...helpFiles })) {
      // The old name is kept only as a search keyword ("ai → laser"), so Help still finds the tool on it.
      const hits = raw.split('\n').filter((line) => OLD_NAME.test(line) && line.trim() !== '"ai → laser",');
      expect(hits, file).toEqual([]);
    }
  });

  it('the Ribbon button is labelled Illustrator → Laser and keeps the AILASER command', () => {
    expect(ribbonSource).toMatch(/cmd="AILASER"\s+label="Illustrator → Laser"/);
    expect(ribbonSource).not.toMatch(/label="AI → Laser"/);
  });

  it.each(LANGS)('%s: the button, studio title and command label say Illustrator', (lang) => {
    for (const text of [trUi('Illustrator → Laser', lang), trUi('Illustrator → Laser Studio (.ai files to laser cut)', lang), trUi('Illustrator → Laser Studio', lang, 'cmdLabel')]) {
      expect(text).toContain('Illustrator');
      expect(text).not.toMatch(OLD_NAME);
    }
  });

  it('the command name and its aliases are unchanged', () => {
    const cmd = COMMAND_CATALOG.find((c) => c.name === 'AILASER');
    expect(cmd?.aliases).toEqual(['AILASERSTUDIO', 'AITOLASER', 'LASERAI', 'AI2LASER']);
    expect(cmd?.label).toBe('Illustrator → Laser Studio');
  });

  it.each(LANGS)('%s: F1 Help still finds the guide on the old name "AI → Laser" and on the new name', (lang) => {
    for (const query of ['AI → Laser', 'Illustrator → Laser', 'AILASER']) {
      const result = searchHelpContent(query, COMMAND_CATALOG, false, lang);
      expect(result.articles[0]?.id, query).toBe('ai-to-laser-studio');
    }
    const title = searchHelpContent('AILASER', COMMAND_CATALOG, false, lang).articles[0]?.title ?? '';
    expect(title).toMatch(/^.{0,12}Illustrator → /);
    expect(title).toContain('(.ai)');
  });
});
