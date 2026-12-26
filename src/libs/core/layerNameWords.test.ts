import { describe, expect, it } from 'vitest';
import { LAYER_NAME_WORDS, LAYER_WORD_LANGS, LEFT_OUT_LAYER_WORDS, canonicalCadToken, layerWordsOf, type LayerWordRole } from './layerNameWords';
import { tokenizeCadName } from './cutLayerNames';

const ROLES = Object.keys(LAYER_NAME_WORDS) as LayerWordRole[];
const ALL_KINDS = ['words', 'whole', 'inside', 'weak'] as const;

describe('shared layer-name word list', () => {
  it('has all eight roles and lists words for all 13 app languages', () => {
    expect(ROLES.sort()).toEqual(['bend', 'centerline', 'construction', 'cut', 'dimension', 'engrave', 'hole', 'text']);
    expect(LAYER_WORD_LANGS).toHaveLength(13);
    for (const lang of LAYER_WORD_LANGS) {
      const roles = ROLES.filter((role) => LAYER_NAME_WORDS[role][lang]);
      expect(roles.length, lang).toBeGreaterThanOrEqual(6);
    }
  });

  it('never gives one word two roles', () => {
    const seen = new Map<string, LayerWordRole>();
    const twice: string[] = [];
    for (const role of ROLES) {
      for (const w of layerWordsOf(role, [...ALL_KINDS])) {
        const other = seen.get(w);
        if (other && other !== role) twice.push(`${w}: ${other} / ${role}`);
        seen.set(w, role);
      }
    }
    expect(twice).toEqual([]);
  });

  it('keeps out the words that mean something else in another app language', () => {
    const listed = new Set(ROLES.flatMap((role) => layerWordsOf(role, [...ALL_KINDS])));
    expect(LEFT_OUT_LAYER_WORDS.filter((w) => listed.has(canonicalCadToken(w)))).toEqual([]);
  });

  it('every listed word is one token of its own name', () => {
    const split = ROLES.flatMap((role) => layerWordsOf(role, ['words', 'whole', 'weak'])).filter((w) => tokenizeCadName(w).join('|') !== w || (!w.includes('ß') && tokenizeCadName(w.toUpperCase()).join('|') !== w));
    expect(split).toEqual([]);
  });

  it('reads names without accents the same way', () => {
    expect(canonicalCadToken('GRAVAÇÃO')).toBe('gravacao');
    expect(canonicalCadToken('KESİM')).toBe('kesim');
    expect(canonicalCadToken('CIĘCIE')).toBe('ciecie');
    expect(canonicalCadToken('YARDIMCI')).toBe('yardimci');
    expect(canonicalCadToken('Yardımcı')).toBe('yardimci');
    expect(canonicalCadToken('PERÇAGE')).toBe('percage');
    // Nordic and German letters are kept: MÅL is not MAL, BEMAßUNG keeps ß.
    expect(canonicalCadToken('MÅL')).toBe('mål');
    expect(canonicalCadToken('BØJNING')).toBe('bøjning');
    expect(canonicalCadToken('Bemaßung')).toBe('bemaßung');
    expect(canonicalCadToken('ÖLÇÜ')).toBe('ölcü');
  });

  it('splits Chinese names into the listed words', () => {
    expect(tokenizeCadName('切割层')).toEqual(['切割', '层']);
    expect(tokenizeCadName('尺寸标注2')).toEqual(['尺寸标注', '2']);
    expect(tokenizeCadName('图层1雕刻')).toEqual(['图层', '1', '雕刻']);
  });

  it('splits camelCase with accented letters too', () => {
    expect(tokenizeCadName('lineaDeCorte')).toEqual(['linea', 'de', 'corte']);
    expect(tokenizeCadName('grabadoÉtape')).toEqual(['grabado', 'etape']);
  });
});
