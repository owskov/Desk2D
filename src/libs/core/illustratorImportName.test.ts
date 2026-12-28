import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG, resolveCommandName, searchCommands } from './commands';
import { getHelpFunctions, placeText, searchHelpFunctions } from './helpButtons';
import { searchHelpContent } from './helpContent';
import { loadAppLanguage, loadHelpLocale, trUi, SUPPORTED_APP_LANGUAGES } from './i18n';

const previous = {
  da: 'AI-import', de: 'AI-Import', en: 'AI Import', es: 'Importar AI', fr: 'Import AI',
  it: 'Importa AI', nl: 'AI importeren', no: 'AI-import', pl: 'Import AI', pt: 'Importar AI',
  sv: 'AI-import', tr: 'AI içe aktarma', zh: 'AI 导入',
};

describe('Illustrator import', () => {
  beforeAll(async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it('keeps the existing command and aliases', () => {
    for (const name of ['AIIMPORT', 'AIIN', 'ILLUSTRATOR']) expect(resolveCommandName(name)).toBe('AIIMPORT');
    expect(searchCommands('AI Import', 8, { 'AI IMPORT': 'LINE' })[0].name).toBe('LINE');
  });

  it.each(SUPPORTED_APP_LANGUAGES)('%s shows the same button on Insert and in the file guide', (lang) => {
    const label = trUi('Illustrator Import', lang);
    const fn = getHelpFunctions({ lang, showPreviewFeatures: false }).find(f => f.id === 'AIIMPORT')!;
    const place = fn.places.find(p => p.tab === 'insert')!;
    expect(placeText(place, 'label', lang)).toBe(label);
    expect(label).toContain('Illustrator');
    expect(fn.name).toContain(label);
    expect(fn.name).toContain('(.ai)');
    for (const preview of [false, true]) {
      const guide = searchHelpContent('AI Import', COMMAND_CATALOG, preview, lang).articles.find(a => a.id === 'new-open-save')!;
      expect(guide.title).toContain('Illustrator (.ai)');
      expect(guide.steps.some(step => step.includes(`${label} (AIIMPORT)`))).toBe(true);
      expect(guide.keywords).toContain(label.toLowerCase());
      expect(guide.keywords).toContain('ai import');
    }
  });

  it.each(SUPPORTED_APP_LANGUAGES)('%s finds the new button and both previous names in Help and command search', (lang) => {
    const ctx = { lang, showPreviewFeatures: false };
    const fns = getHelpFunctions(ctx);
    for (const query of new Set(['AI Import', previous[lang], '.ai', trUi('Illustrator Import', lang), 'AIIMPORT'])) {
      expect(searchCommands(query, 8, undefined, lang)[0]?.name, query).toBe('AIIMPORT');
      expect(searchHelpFunctions(query, fns, ctx).best?.fn.id, query).toBe('AIIMPORT');
      expect(searchHelpContent(query, COMMAND_CATALOG, false, lang).commands[0]?.name, query).toBe('AIIMPORT');
    }
  });
});
