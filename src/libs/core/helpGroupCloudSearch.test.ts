import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { searchHelpContent } from './helpContent';
import { getHelpFunctions, searchHelpFunctionsWithPreview } from './helpButtons';
import { loadAppLanguage, loadHelpLocale, type AppLanguage } from './i18n';

// gruppe-navn-01: search and F1 on the everyday word for "group" find GROUP in all 13 languages (K4).

const WORDS: Record<AppLanguage, { group: string }> = {
  da: { group: 'gruppe' },
  de: { group: 'Gruppe' },
  en: { group: 'group' },
  es: { group: 'grupo' },
  fr: { group: 'groupe' },
  it: { group: 'gruppo' },
  nl: { group: 'groep' },
  no: { group: 'gruppe' },
  pl: { group: 'grupa' },
  pt: { group: 'grupo' },
  sv: { group: 'grupp' },
  tr: { group: 'grup' },
  zh: { group: '组' },
};
const LANGS = Object.keys(WORDS) as AppLanguage[];

const find = (query: string, lang: AppLanguage) => {
  const ctx = { lang, showPreviewFeatures: false };
  return searchHelpFunctionsWithPreview(query, getHelpFunctions(ctx), ctx).top?.fn.id;
};
const f1 = (query: string, lang: AppLanguage) => searchHelpContent(query, COMMAND_CATALOG, false, lang);

describe('search finds groups in all 13 languages', () => {
  beforeAll(async () => {
    for (const lang of LANGS) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it.each(LANGS)('%s: the word for "group" finds GROUP first, in Search and in F1', (lang) => {
    const word = WORDS[lang].group;
    expect(find(word, lang)).toBe('GROUP');
    const res = f1(word, lang);
    expect(res.commands.map((c) => c.name)).toContain('GROUP');
    expect(res.articles.map((a) => a.id)).toContain('selection-modes');
  });
});
