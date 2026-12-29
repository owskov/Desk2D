import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { getHelpFunctions, searchHelpFunctions, type HelpPlaceContext } from './helpButtons';
import { searchHelpContent } from './helpContent';
import { loadAppLanguage, loadHelpLocale, SUPPORTED_APP_LANGUAGES, type AppLanguage } from './i18n';
import benchmarkData from './helpSearchBenchmark.fixture.json';

interface BenchmarkCase {
  query: string;
  expected: string;
  acceptable: string[];
  kind: string;
}

const LANGUAGES = benchmarkData.languages as Record<AppLanguage, BenchmarkCase[]>;

describe('F1 Help 13-language search benchmark (390 queries)', () => {
  beforeAll(async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it('hits >= 95% #1 and >= 98% top-3 across all 13 languages in Core mode', () => {
    let total = 0;
    let top1 = 0;
    let top3 = 0;
    let empty = 0;
    const misses: string[] = [];

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const fns = getHelpFunctions(ctx);
      for (const item of LANGUAGES[lang]) {
        total++;
        const res = searchHelpFunctions(item.query, fns, ctx);
        const ranked = [res.best, ...res.alternatives, ...res.more]
          .filter((h): h is NonNullable<typeof h> => Boolean(h))
          .map((h) => h.fn.id);
        if (ranked.length === 0) empty++;
        const hit1 = ranked.length > 0 && item.acceptable.includes(ranked[0]);
        const hit3 = ranked.slice(0, 3).some((id) => item.acceptable.includes(id));
        if (hit1) top1++;
        if (hit3) top3++;
        if (!hit1) {
          misses.push(`${lang} "${item.query}" -> [${ranked.slice(0, 3).join(', ') || 'EMPTY'}] (want ${item.acceptable.join('/')})`);
        }
      }
    }

    const top1Pct = (top1 / total) * 100;
    const top3Pct = (top3 / total) * 100;
    expect(total).toBe(390);
    expect(top1Pct, `Top-1 ${top1}/${total} (${top1Pct.toFixed(1)}%), Top-3 ${top3}/${total} (${top3Pct.toFixed(1)}%), Empty ${empty}. Sample misses:\n${misses.slice(0, 25).join('\n')}`).toBeGreaterThanOrEqual(95);
    expect(top3Pct, `Top-3 ${top3}/${total} (${top3Pct.toFixed(1)}%)`).toBeGreaterThanOrEqual(98);
  });

  it.each([
    ['sv', 'skraffera', ['HATCH']],
    ['sv', 'PDF skala A4 liggande', ['PLOT', 'EXPORTALLPDF']],
    ['de', 'Ebene', ['LAYER']],
    ['de', 'Folie', ['LAYER']],
    ['de', 'Trimmen', ['TRIM']],
    ['fr', 'congé', ['FILLET']],
    ['fr', 'conge', ['FILLET']],
    ['fr', 'cotation', ['DIMLINEAR', 'SMARTDIM']],
    ['fr', 'rayon', ['DIMRADIUS']],
    ['fr', 'diametre', ['DIMDIAMETER']],
    ['fr', 'marque de centre', ['CENTERMARK']],
    ['pl', 'zaokraglenie', ['FILLET']],
    ['pl', 'warstwa', ['LAYER']],
    ['pl', 'promien', ['DIMRADIUS']],
    ['pl', 'srednica', ['DIMDIAMETER']],
    ['da', 'malsatning', ['DIMLINEAR', 'SMARTDIM']],
    ['no', 'beskjare', ['TRIM']],
  ] as const)('regression: %s "%s" ranks expected tool #1', (lang, query, acceptable) => {
    const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
    const fns = getHelpFunctions(ctx);
    const res = searchHelpFunctions(query, fns, ctx);
    expect(acceptable).toContain(res.best?.fn.id);
  });

  it('folds diacritics in searchHelpContent across European languages (not only Turkish)', () => {
    expect(searchHelpContent('zaokraglenie', COMMAND_CATALOG, false, 'pl').commands.map((c) => c.name)).toContain('FILLET');
    expect(searchHelpContent('loschen', COMMAND_CATALOG, false, 'de').commands.map((c) => c.name)).toContain('ERASE');
    expect(searchHelpContent('diametre', COMMAND_CATALOG, false, 'fr').commands.map((c) => c.name)).toContain('DIMDIAMETER');
    expect(searchHelpContent('angra', COMMAND_CATALOG, false, 'sv').commands.map((c) => c.name)).toContain('UNDO');
  });

  it('contains no internal (FR-NNN) or (GAP-NN) requirement codes or competing CAD names in COMMAND_CATALOG', () => {
    const withInternal = COMMAND_CATALOG.filter((c) => /\((?:FR|GAP)-\d+/i.test(c.description)).map((c) => `${c.name}: ${c.description}`);
    expect(withInternal).toEqual([]);
    const withRhino = COMMAND_CATALOG.filter((c) => /\brhino\b/i.test(c.description) || /\brhino\b/i.test(c.label)).map((c) => c.name);
    expect(withRhino).toEqual([]);
  });

  it('Round 1 User Test regressions: UNDO card, German ae/oe/ue umlaut digraphs, DE Objektfang, PL łuk/luk', () => {
    for (const [lang, q, wantTitle] of [
      ['de', 'rückgängig', 'Rückgängig'],
      ['de', 'rueckgaengig', 'Rückgängig'],
      ['fr', 'annuler', 'Annuler'],
      ['pl', 'cofnij', 'Cofnij'],
    ] as const) {
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const fns = getHelpFunctions(ctx);
      const best = searchHelpFunctions(q, fns, ctx).best?.fn;
      expect(best?.id, `${lang} "${q}"`).toBe('UNDO');
      expect(best?.name, `${lang} "${q}" name`).toBe(wantTitle);
      expect(best?.description.length, `${lang} "${q}" desc`).toBeGreaterThan(0);
      expect(best?.places.length, `${lang} "${q}" QAT place`).toBeGreaterThan(0);
    }

    const deCtx: HelpPlaceContext = { lang: 'de', showPreviewFeatures: false };
    const deFns = getHelpFunctions(deCtx);
    expect(searchHelpFunctions('Objektfang', deFns, deCtx).best?.fn.id).toBe('OSNAP');
    expect(searchHelpFunctions('loeschen', deFns, deCtx).best?.fn.id).toBe('ERASE');
    expect(searchHelpFunctions('Flaeche messen', deFns, deCtx).best?.fn.id).toBe('AREA');
    expect(searchHelpFunctions('Flaeche fuellen', deFns, deCtx).best?.fn.id).toBe('HATCH');
    expect(searchHelpFunctions('abschraegen', deFns, deCtx).best?.fn.id).toBe('CHAMFER');
    expect(searchHelpFunctions('Groesse aendern', deFns, deCtx).best?.fn.id).toBe('SCALE');
    expect(searchHelpFunctions('oeffnen', deFns, deCtx).best?.fn.id).toBe('OPEN');

    const plCtx: HelpPlaceContext = { lang: 'pl', showPreviewFeatures: false };
    const plFns = getHelpFunctions(plCtx);
    expect(searchHelpFunctions('łuk', plFns, plCtx).best?.fn.id).toBe('ARC');
    // LUK is an exact layer alias. Keep the unaccented Polish word immediately accessible too.
    const luk = searchHelpFunctions('luk', plFns, plCtx);
    expect(luk.best?.fn.id).toBe('LAYULK');
    expect(luk.alternatives[0]?.fn.id).toBe('ARC');
  });
});
