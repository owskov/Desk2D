import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { searchHelpContent } from './helpContent';
import { loadAppLanguage, loadHelpLocale, trUi, type AppLanguage } from './i18n';
import ribbonSource from '../../components/Ribbon.tsx?raw';

// The AILASER tool was renamed from »AI → Laser« to »Illustrator → Laser« (»AI« was read as artificial intelligence) and
// then to »Laser Studio« (ailaser-ukendt-lag-01: the name must not say .ai files only, it prepares DXF files too). The
// command name and its aliases stay, and F1 Help still finds the tool on both old names.
const LANGS: AppLanguage[] = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
const OLD_NAME = /(^|[^A-Za-z])(AI|IA|YZ)\s*(→|->)/;
const uiFiles = import.meta.glob('../../locales/ui/*.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const helpFiles = import.meta.glob('../../locales/help/*.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;

describe('Laser Studio (AILASER) name', () => {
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

  it('both Ribbon buttons (Tools and Output) are labelled Laser Studio and keep the AILASER command', () => {
    expect(ribbonSource.match(/cmd="AILASER"\s+label=\{tr\("Laser Studio"\)\}/g)?.length).toBe(2);
    expect(ribbonSource).not.toMatch(/label="(AI|Illustrator) → Laser"/);
  });

  it.each(LANGS)('%s: the button, studio title and command label are the same name, never only about .ai files', (lang) => {
    const name = trUi('Laser Studio', lang);
    expect(trUi('Laser Studio', lang, 'cmdLabel')).toBe(name);
    // The name the Pre-Export Check already used for this tool in every language.
    expect(trUi('Clean up in Laser Studio…', lang)).toContain(name);
    for (const text of [name, trUi('Prepare DXF, DWG, .ai, SVG or PDF files as laser-ready CUT / SCORE / ENGRAVE files without losing detail.', lang)]) {
      expect(text).not.toMatch(OLD_NAME);
      expect(text).not.toMatch(/Illustrator →/);
    }
  });

  it('the command name and its aliases are unchanged', () => {
    const cmd = COMMAND_CATALOG.find((c) => c.name === 'AILASER');
    expect(cmd?.aliases).toEqual(['AILASERSTUDIO', 'AITOLASER', 'LASERAI', 'AI2LASER']);
    expect(cmd?.label).toBe('Laser Studio');
  });

  it.each(LANGS)('%s: F1 Help still finds the guide on the old name "AI → Laser" and on the new name', (lang) => {
    for (const query of ['AI → Laser', 'Illustrator → Laser', 'AILASER', 'Laser Studio']) {
      const result = searchHelpContent(query, COMMAND_CATALOG, false, lang);
      expect(result.articles[0]?.id, query).toBe('ai-to-laser-studio');
    }
    const title = searchHelpContent('AILASER', COMMAND_CATALOG, false, lang).articles[0]?.title ?? '';
    expect(title).toContain(trUi('Laser Studio', lang));
    expect(title).toContain('DXF');
    expect(title).toContain('(.ai)');
  });
});
