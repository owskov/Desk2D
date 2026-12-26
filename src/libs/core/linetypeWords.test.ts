import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import { getHelpFunctions, placeSteps, searchHelpFunctions, type HelpPlaceContext } from '@core/helpButtons';
import { searchCommands, resolveCommandName } from '@core/commands';
import { isLinetypeWord, LINETYPE_EVERYDAY_WORDS } from '@core/linetypeWords';
import { UNAVAILABLE_TEXT } from '@core/commandWords';
import { commandHistoryLine } from '@core/commandDisplay';
import { searchHelpContent } from '@core/helpContent';
import { COMMAND_CATALOG } from '@core/commands';

// stregtype-indgang-01 (4): the words for dashed, dotted, hidden edge, centerline and linetype lead to the Linetype
// choice in F1 Help and on the Command Line, in all 13 languages.

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

// One everyday word per meaning and language: linetype, dashed, dotted, hidden edge, centerline.
const WORDS: Record<AppLanguage, [string, string, string, string, string]> = {
  en: ['line type', 'dashed line', 'dotted', 'hidden edge', 'centerline'],
  da: ['stregtype', 'stiplet', 'prikket', 'skjult kant', 'centerlinje'],
  de: ['linientyp', 'gestrichelt', 'gepunktet', 'verdeckte kante', 'mittellinie'],
  es: ['tipo de línea', 'discontinua', 'punteada', 'arista oculta', 'línea de eje'],
  fr: ['type de ligne', 'pointillé', 'ligne pointillée', 'arête cachée', "trait d'axe"],
  it: ['tipo di linea', 'tratteggiata', 'punteggiata', 'spigolo nascosto', "linea d'asse"],
  nl: ['lijntype', 'gestreept', 'gestippeld', 'verborgen rand', 'hartlijn'],
  no: ['linjetype', 'stiplet', 'prikket', 'skjult kant', 'senterlinje'],
  pl: ['rodzaj linii', 'przerywana', 'kropkowa', 'krawędź niewidoczna', 'linia osiowa'],
  pt: ['tipo de linha', 'tracejada', 'pontilhada', 'aresta oculta', 'linha de centro'],
  sv: ['linjetyp', 'streckad', 'prickad', 'dold kant', 'centrumlinje'],
  tr: ['çizgi tipi', 'kesikli', 'noktalı', 'gizli kenar', 'eksen çizgisi'],
  zh: ['线型', '虚线', '点线', '隐藏线', '中心线'],
};

describe('linetype words', () => {
  it('has words for every language', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) expect(LINETYPE_EVERYDAY_WORDS[lang].length, lang).toBeGreaterThan(6);
  });

  for (const lang of SUPPORTED_APP_LANGUAGES) {
    it(`F1 Help (${lang}): each word finds Linetype first, and it sits on Home › Layers & Blocks`, () => {
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const fns = getHelpFunctions(ctx);
      WORDS[lang].forEach((word, i) => {
        const res = searchHelpFunctions(word, fns, ctx);
        // Where the centerline command is called exactly this word (en "Centerline", fr "Trait d'axe"), that tool stays
        // the best answer and Linetype is the first »Did you mean«.
        if (i === 4 && res.best?.fn.id === 'CENTERLINE') expect(res.alternatives[0]?.fn.id, `${lang}: ${word}`).toBe('LINETYPE');
        else expect(res.best?.fn.id, `${lang}: ${word}`).toBe('LINETYPE');
      });
      // The code other programs use is found in every language.
      expect(searchHelpFunctions('DASHED', fns, ctx).best?.fn.id, `${lang}: DASHED`).toBe('LINETYPE');
      const fn = fns.find((f) => f.id === 'LINETYPE')!;
      expect(fn.places[0]).toMatchObject({ at: 'ribbon', tab: 'home' });
      expect(placeSteps(fn.places[0], ctx, fn.name)).toHaveLength(3);
    });

    it(`Command Line (${lang}): each word offers Linetype in the suggestions, and never runs it by itself`, () => {
      for (const word of [...WORDS[lang], 'DASHED']) {
        expect(isLinetypeWord(word, lang), `${lang}: ${word}`).toBe(true);
        expect(searchCommands(word, 8, undefined, lang).map((c) => c.name), `${lang}: ${word}`).toContain('LINETYPE');
        if (word !== 'centerline') expect(resolveCommandName(word), `${lang}: ${word}`).toBeNull();
      }
    });
  }

  it('F1 Help: the Commands tab lists Linetype for a whole question in everyday words (User Test round 1)', () => {
    for (const [lang, q] of [['da', 'gør en streg stiplet'], ['en', 'make a line dashed'], ['de', 'Linie gestrichelt machen'], ['sv', 'göra en linje streckad']] as const) {
      expect(searchHelpContent(q, COMMAND_CATALOG, false, lang).commands.map((c) => c.name), `${lang}: ${q}`).toContain('LINETYPE');
    }
    expect(searchHelpContent('gør en cirkel', COMMAND_CATALOG, false, 'da').commands.map((c) => c.name)).not.toContain('LINETYPE');
  });

  it('offers the centerline command too, as »Did you mean«', () => {
    const ctx: HelpPlaceContext = { lang: 'da', showPreviewFeatures: false };
    const res = searchHelpFunctions('centerlinje', getHelpFunctions(ctx), ctx);
    expect(res.best?.fn.id).toBe('LINETYPE');
    expect(JSON.stringify(res)).toContain('CENTERLINE');
  });

  it('does not take ordinary words', () => {
    for (const word of ['li', 'lag', 'cirkel', 'hatch', 'skravér', 'tratteggio']) expect(isLinetypeWord(word, 'da'), word).toBe(false);
  });
  it('Enter on such a word names the Linetype choice in the history, in every language', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      const line = commandHistoryLine(UNAVAILABLE_TEXT.linetypeWord, lang);
      expect(line, lang).not.toBe(UNAVAILABLE_TEXT.linetypeWord);
      expect(line, lang).toContain('LINETYPE');
    }
  });
});
