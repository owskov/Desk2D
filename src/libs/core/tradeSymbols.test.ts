import { describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from './i18n';
import { getAllBuiltInSymbols, searchSymbolLibrary } from './v4SymbolLibrary';

describe('trade symbols', () => {
  it('finds the missing terms in the active language', async () => {
    await Promise.all([loadAppLanguage('da'), loadAppLanguage('fr'), loadAppLanguage('no')]);
    for (const [q, lang, id] of [
      ['svejs', 'da', 'WELD-FILLET'], ['kuglehane', 'da', 'PIPE-BALL'],
      ['alarm', 'da', 'FIRE-ALARM'], ['extincteur', 'fr', 'FIRE-EXTINGUISHER'],
      ['sortie', 'fr', 'EXIT-LEFT'], ['varmepumpe', 'no', 'PIPE-HEAT-PUMP'],
    ] as const) {
      expect.soft(searchSymbolLibrary(q, 'All', [], [], lang).map(s => s.id), q).toContain(id);
    }
  });

  it('indexes the local names and trade terms in all app languages', async () => {
    const symbols = getAllBuiltInSymbols().filter(s => /^(PIPE-|PLUMB-PUMP|WELD-|FIRE-|EXIT-)/.test(s.id));
    expect(symbols).toHaveLength(25);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const item of symbols) {
        expect(item.nativeUnit).toBe('mm');
        expect(item.block.entities.every(e => e.layer === '0')).toBe(true);
        const family = item.id === 'PLUMB-PUMP' ? 'PIPE' : item.id.split('-')[0];
        for (const q of [tUi('symbol::' + item.name, lang), tUi('symbolSearch::' + family, lang).split(' ')[0]]) {
          expect(searchSymbolLibrary(q, 'All', [], [], lang).some(hit => hit.id === item.id), lang + ' ' + q).toBe(true);
        }
      }
    }
  });

  it('keeps the existing fillet identifier and provides two blank fields at insertion', () => {
    const weld = getAllBuiltInSymbols().find(s => s.id === 'WELD-FILLET')!;
    expect(weld.block.attDefs?.map(a => [a.tag, a.defaultValue])).toEqual([['A', ''], ['LENGTH', '']]);
  });
});
