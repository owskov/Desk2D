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

function renderMode(units: CadUnit, patch: Partial<DrawingSettings>, initialSizeMode: 'scale' | 'drawing' | 'paper', sheetScale?: number): string {
  const settings = { ...createDefaultSettings(units), ...patch };
  const modal = createElement(HatchModal, { settings, initialSizeMode, sheetScale, onClose: () => {}, onSave: () => {} });
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang: 'en', children: modal }));
}
const fieldValue = (html: string): string | null => /<input[^>]*data-testid="hatch-size-input"[^>]*>/.exec(html)?.[0].match(/value="([^"]*)"/)?.[1] ?? null;
const unitAfterField = (html: string): string | null => /class="hatch-size-unit">([^<]*)</.exec(html)?.[1] ?? null;

describe('typing the hatch size in the drawing or on paper (skravering-maal-i-mm-01)', () => {
  it('shows CROSS tiles of 200 mm as 200 mm in the drawing, with the scale it gives', () => {
    const html = renderMode('mm', { hatchPattern: 'CROSS', hatchScale: 200 / 6 }, 'drawing');
    expect(fieldValue(html)).toBe('200');
    expect(unitAfterField(html)).toBe('mm');
    expect(readout(html)).toBe('Squares 200 × 200 mm · Pattern scale 33.33');
  });

  it('shows 0.1 in a metre drawing at 1:200 as 2.5 mm on paper', () => {
    const html = renderMode('m', { hatchScale: 0.1 }, 'paper', 200);
    expect(fieldValue(html)).toBe('2.5');
    expect(unitAfterField(html)).toBe('mm');
    expect(html).toContain('data-testid="hatch-paper-scale"');
    expect(/<option value="200" selected="">1:200<\/option>/.test(html)).toBe(true);
    expect(readout(html)).toBe('Lines 0.5 m apart · Pattern scale 0.1');
  });

  it('measures paper in inches in a foot drawing', () => {
    const html = renderMode('ft', { hatchScale: 0.1 }, 'paper', 48);
    expect(unitAfterField(html)).toBe('in');
    expect(fieldValue(html)).toBe('0.125'); // 0.5 ft at 1:48 = 1/8"
  });

  it('falls back to the scale for patterns without one size and without known units on paper', () => {
    const hex = renderMode('mm', { hatchPattern: 'HEX', hatchScale: 2 }, 'drawing');
    expect(fieldValue(hex)).toBe('2');
    expect(unitAfterField(hex)).toBeNull();
    expect(/<select[^>]*data-testid="hatch-size-mode"[^>]*disabled=""/.test(hex)).toBe(true);
    const yards = renderMode('mm', { unsupportedSourceUnits: 'Yards' }, 'paper', 50);
    expect(fieldValue(yards)).toBe('1');
    expect(yards).not.toContain('data-testid="hatch-paper-scale"');
  });

  it('keeps the plain scale field as before', () => {
    const html = renderMode('mm', { hatchScale: 40 }, 'scale');
    expect(fieldValue(html)).toBe('40');
    expect(unitAfterField(html)).toBeNull();
    expect(readout(html)).toBe('Lines 200 mm apart');
  });
});
