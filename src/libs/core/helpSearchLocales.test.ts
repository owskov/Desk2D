import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { searchHelpContent } from './helpContent';
import { loadAppLanguage, loadHelpLocale, type AppLanguage } from './i18n';

const search = (query: string, lang: AppLanguage) => searchHelpContent(query, COMMAND_CATALOG, false, lang);

describe('F1 Help search in Turkish and Simplified Chinese', () => {
  beforeAll(async () => {
    for (const lang of ['tr', 'zh'] as const) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it.each([
    ['tr', 'yakalama', 'osnap-precision', 'OSNAP'],
    ['tr', 'nesne yakalama', 'osnap-precision', 'OSNAP'],
    ['tr', 'köşe yuvarlatma', 'editing-modifying', 'FILLET'],
    ['tr', 'katman', 'layers-properties', 'LAYER'],
    ['tr', 'yazdır', 'layouts-plotting-pdf', 'PLOT'],
    ['zh', '捕捉', 'osnap-precision', 'OSNAP'],
    ['zh', '对象捕捉', 'osnap-precision', 'OSNAP'],
    ['zh', '圆角', 'editing-modifying', 'FILLET'],
    ['zh', '图层', 'layers-properties', 'LAYER'],
    ['zh', '打印', 'layouts-plotting-pdf', 'PLOT'],
  ] as const)('%s: "%s" finds the guide and the command', (lang, query, article, command) => {
    const result = search(query, lang);
    expect(result.articles[0]?.id).toBe(article);
    expect(result.commands.map((c) => c.name)).toContain(command);
  });

  it.each(['tr', 'zh'] as const)('%s still finds guides and commands by CAD command name', (lang) => {
    for (const [query, article, command] of [['OSNAP', 'osnap-precision', 'OSNAP'], ['FILLET', 'editing-modifying', 'FILLET'], ['fillet', 'editing-modifying', 'FILLET']]) {
      const result = search(query, lang);
      expect(result.articles[0]?.id).toBe(article);
      expect(result.commands[0]?.name).toBe(command);
    }
  });

  it('matches Turkish dotted and dotless i in either case', () => {
    for (const query of ['ızgara', 'Izgara', 'IZGARA']) expect(search(query, 'tr').commands.map((c) => c.name)).toContain('GRID');
    for (const query of ['İzometrik', 'izometrik']) expect(search(query, 'tr').commands[0]?.name).toBe('ISOPLANE');
  });

  it('keeps English search unchanged', () => {
    expect(search('grid', 'en').commands[0]?.name).toBe('GRID');
    expect(search('fillet', 'en').commands[0]?.name).toBe('FILLET');
  });
});

describe('F1 Help finds the Box Maker guide by its Ribbon name (User Test r1)', () => {
  beforeAll(async () => {
    await loadAppLanguage('da');
    await loadHelpLocale('da');
  });

  it.each([
    ['en', 'Box Maker'],
    ['en', 'box maker'],
    ['da', 'Æskegenerator'],
    ['da', 'box maker'],
  ] as const)('%s: "%s" finds the finger-joint box guide with Preview on', (lang, query) => {
    const result = searchHelpContent(query, COMMAND_CATALOG, true, lang);
    expect(result.articles.map((a) => a.id).slice(0, 3)).toContain('finger-joint-box');
  });

  it('describes stamping, R and one Undo per copy (User Test r3 F1)', () => {
    const guide = (lang: 'en' | 'da') => searchHelpContent('Box Maker', COMMAND_CATALOG, true, lang).articles.find((a) => a.id === 'finger-joint-box')!;
    const en = guide('en').steps.join(' ');
    expect(en).toMatch(/Press R \(or Rotate 90°\)/);
    expect(en).toMatch(/Enter, Esc or Done/);
    expect(en).toMatch(/Each copy is one Undo step/);
    expect(en).not.toMatch(/removes all plates/);
    const da = guide('da').steps.join(' ');
    expect(da).toMatch(/Tryk R \(eller Rotér 90°\)/);
    expect(da).toMatch(/Hver kopi er ét Fortryd-trin/);
  });

  it('keeps the guide hidden while Preview is off', () => {
    expect(searchHelpContent('Box Maker', COMMAND_CATALOG, false, 'en').articles.map((a) => a.id)).not.toContain('finger-joint-box');
  });
});
