import { describe, expect, it } from 'vitest';
import { loadAppLanguage, trUi, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { CAD_SWATCH_PALETTE } from '@core/index';
import { entityTypeLabel } from './entityTypeLabel';

// The object types offered in Quick Select (and shown in the Properties header / type filter).
const TYPES = [
  'line', 'polyline', 'circle', 'arc', 'ellipse', 'spline', 'mline', 'wipeout', 'table', 'image', 'pdfunderlay',
  'hatch', 'gradient', 'region', 'dimension', 'tolerance', 'arctext', 'text', 'mtext', 'leader', 'insert', 'xref',
  'point', 'xline', 'ray', 'donut',
];

describe('entityTypeLabel', () => {
  it('names object types in English words, not DXF names', () => {
    expect(entityTypeLabel('circle', 'en')).toBe('Circle');
    expect(entityTypeLabel('insert', 'en')).toBe('Block');
    expect(entityTypeLabel('mtext', 'en')).toBe('Multiline Text');
    expect(entityTypeLabel('xline', 'en')).toBe('Construction Line');
    expect(entityTypeLabel('somethingnew', 'en')).toBe('SOMETHINGNEW');
  });

  it('translates every Quick Select type in German and French', async () => {
    for (const lang of ['de', 'fr'] as const) {
      await loadAppLanguage(lang);
      // "XREF" is the German term itself.
      for (const t of TYPES) if (t !== 'xref') expect(entityTypeLabel(t, lang), `${lang} ${t}`).not.toBe(t.toUpperCase());
    }
    expect(entityTypeLabel('circle', 'de')).toBe('Kreis');
    expect(entityTypeLabel('mtext', 'fr')).toBe('Texte multiligne');
  });

  it('has a color:: translation for every Properties color in every language', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const sw of CAD_SWATCH_PALETTE) {
        const key = `color::${sw.name}`;
        expect(trUi(sw.name, lang, 'color'), `${lang} ${key}`).toBeTruthy();
      }
    }
    await loadAppLanguage('de');
    expect(trUi('Red', 'de', 'color')).toBe('Rot');
    expect(trUi('White/Default', 'fr', 'color')).toBe('Blanc/par défaut');
  });
});
