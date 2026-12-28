import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { searchHelpContent } from './helpContent';
import { getHelpFunctions, searchHelpFunctionsWithPreview } from './helpButtons';
import { loadAppLanguage, loadHelpLocale, type AppLanguage } from './i18n';

// gruppe-navn-01: search and F1 on the everyday word for "group" find GROUP in all 13 languages (K4), and the words
// for "cloud" and "revision" find the revision cloud (K3, finde-ux-20261224-2242), which now sits on the Annotate tab.

const WORDS: Record<AppLanguage, { group: string; cloud: string; revision: string }> = {
  da: { group: 'gruppe', cloud: 'sky', revision: 'revision' },
  de: { group: 'Gruppe', cloud: 'Wolke', revision: 'Revision' },
  en: { group: 'group', cloud: 'cloud', revision: 'revision' },
  es: { group: 'grupo', cloud: 'nube', revision: 'revisión' },
  fr: { group: 'groupe', cloud: 'nuage', revision: 'révision' },
  it: { group: 'gruppo', cloud: 'nuvola', revision: 'revisione' },
  nl: { group: 'groep', cloud: 'wolk', revision: 'revisie' },
  no: { group: 'gruppe', cloud: 'sky', revision: 'revisjon' },
  pl: { group: 'grupa', cloud: 'chmurka', revision: 'rewizja' },
  pt: { group: 'grupo', cloud: 'nuvem', revision: 'revisão' },
  sv: { group: 'grupp', cloud: 'moln', revision: 'revision' },
  tr: { group: 'grup', cloud: 'bulut', revision: 'revizyon' },
  zh: { group: '组', cloud: '云线', revision: '修订' },
};
const LANGS = Object.keys(WORDS) as AppLanguage[];

const find = (query: string, lang: AppLanguage) => {
  const ctx = { lang, showPreviewFeatures: false };
  return searchHelpFunctionsWithPreview(query, getHelpFunctions(ctx), ctx).top?.fn.id;
};
const f1 = (query: string, lang: AppLanguage) => searchHelpContent(query, COMMAND_CATALOG, false, lang);

describe('search finds groups and the revision cloud in all 13 languages', () => {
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

  it.each(LANGS)('%s: the words for "cloud" and "revision" find the revision cloud first', (lang) => {
    expect(find(WORDS[lang].cloud, lang)).toBe('REVCLOUD');
    expect(find(WORDS[lang].revision, lang)).toBe('REVCLOUD');
    expect(f1(WORDS[lang].cloud, lang).commands.map((c) => c.name)).toContain('REVCLOUD');
  });

  it('shows the revision cloud on the Annotate tab only, in Core and Preview', () => {
    for (const preview of [false, true]) {
      const fn = getHelpFunctions({ lang: 'da', showPreviewFeatures: preview }).find((f) => f.id === 'REVCLOUD')!;
      expect(fn.places.filter((p) => p.at === 'ribbon').map((p) => p.tab)).toEqual(['annotate']);
    }
  });
});
