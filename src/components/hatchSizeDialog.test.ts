import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { HatchModal } from './Dialogs';
import { UiLanguageProvider } from './UiLanguageContext';
import { createDefaultSettings, type CadUnit, type DrawingSettings } from '@core/types';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import type { HatchPatternName } from '@geom/index';

// skravering-maal-i-mm-01: the hatch dialog shows the real size of the pattern next to the scale, in the drawing unit.
function render(units: CadUnit, patch: Partial<DrawingSettings> = {}, lang: AppLanguage = 'en'): string {
  const settings = { ...createDefaultSettings(units), ...patch };
  const modal = createElement(HatchModal, { settings, onClose: () => {}, onSave: () => {} });
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang, children: modal }));
}
const readout = (html: string): string | null => {
  const m = /data-testid="hatch-size-readout"[^>]*>([^<]*)</.exec(html);
  return m ? m[1].replace(/&#x27;/g, "'") : null;
};

beforeAll(async () => {
  await loadAppLanguage('da');
});

describe('hatch dialog size readout (skravering-maal-i-mm-01)', () => {
  it('shows the line spacing of the default hatch in mm, m and inch drawings', () => {
    expect(readout(render('mm'))).toBe('Lines 5 mm apart');
    expect(readout(render('m'))).toBe('Lines 0.25 m apart');
    expect(readout(render('in'))).toBe('Lines 1.25 in apart');
    expect(readout(render('ft'))).toBe('Lines 0.5 ft apart');
    expect(readout(render('cm'))).toBe('Lines 0.5 cm apart');
  });

  it('shows tiles, brick and repeating pairs as the user sees them', () => {
    expect(readout(render('mm', { hatchPattern: 'CROSS', hatchScale: 200 / 6 }))).toBe('Squares 200 × 200 mm');
    expect(readout(render('m', { hatchPattern: 'AR-BRICK', hatchScale: 0.024 }))).toBe('Bricks 0.24 × 0.12 m');
    expect(readout(render('mm', { hatchPattern: 'ANSI32', hatchScale: 2 }))).toBe('Line pairs every 20 mm');
    expect(readout(render('mm', { hatchPattern: 'DOTS', hatchScale: 2 }))).toBe('Dots 8 mm apart');
  });

  it('writes no number for patterns without one size, and nothing for solid fill', () => {
    for (const p of ['AR-CONC', 'HEX', 'ZIGZAG', 'GRASS'] as HatchPatternName[]) {
      expect(readout(render('mm', { hatchPattern: p }))).toBe('This pattern has no single size. Use the scale.');
    }
    expect(readout(render('mm', { hatchPattern: 'SOLID' }))).toBeNull();
  });

  it('leaves out the unit when the file declared units Desk2D cannot show', () => {
    expect(readout(render('mm', { unsupportedSourceUnits: 'Yards' }))).toBe('Lines 5 apart');
  });

  it('is translated', () => {
    expect(readout(render('mm', {}, 'da'))).toBe('Linjeafstand 5 mm');
    expect(readout(render('mm', { hatchPattern: 'CROSS', hatchScale: 200 / 6 }, 'da'))).toBe('Felter på 200 × 200 mm');
  });
});
