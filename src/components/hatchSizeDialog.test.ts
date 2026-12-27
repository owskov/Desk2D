import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { PropertiesPanel } from './PropertiesPanel';
import { createBlankDocument, makeBaseProps } from '@core/index';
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
  it('exposes the document gap tolerance in drawing units even for solid hatches', () => {
    const html = render('mm', { hatchPattern: 'SOLID', hatchGapTolerance: 1.25 }, 'da');
    expect(html).toContain('Gabtolerance (mm)');
    expect(html).toMatch(/<input(?=[^>]*data-testid="hatch-gap-tolerance")(?=[^>]*value="1.25")/);
  });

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

function renderArea(units: CadUnit, patch: Partial<DrawingSettings>, area: { w: number; h: number } | null): string {
  const settings = { ...createDefaultSettings(units), ...patch };
  const modal = createElement(HatchModal, { settings, area, initialSizeMode: 'scale', onClose: () => {}, onSave: () => {} });
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang: 'en', children: modal }));
}
const suggestionText = (html: string): string | null =>
  /data-testid="hatch-scale-suggestion"><span>([^<]*)</.exec(html)?.[1] ?? null;

describe('a readable scale for the area just hatched (skravering-maal-i-mm-01)', () => {
  it('suggests one when the default scale is unreadable in a 4 × 3 m room in mm, without changing the field', () => {
    const html = renderArea('mm', {}, { w: 4000, h: 3000 });
    expect(suggestionText(html)).toBe('Suggested for the area you hatched (4000 × 3000 mm): Lines 125 mm apart · Pattern scale 25');
    expect(fieldValue(html)).toBe('1');
    expect(html).toContain('data-testid="hatch-scale-suggestion-use"');
  });

  it('keeps the default as today when no area has been hatched yet, or when the default already reads well', () => {
    expect(renderArea('mm', {}, null)).not.toContain('hatch-scale-suggestion');
    expect(renderArea('m', {}, { w: 4, h: 3 })).not.toContain('hatch-scale-suggestion');
  });

  it('never offers one when the drawing already has a scale someone chose', () => {
    expect(renderArea('mm', { hatchScale: 40 }, { w: 4000, h: 3000 })).not.toContain('hatch-scale-suggestion');
    expect(renderArea('mm', { hatchScale: 2 }, { w: 400000, h: 300000 })).not.toContain('hatch-scale-suggestion');
  });

  it('works in inch drawings and for patterns without one size', () => {
    // 20 × 12 ft room drawn in inches: default 0.25 gives 1.25" lines, 115 across 12 ft; 10" gives 14.
    expect(suggestionText(renderArea('in', {}, { w: 240, h: 144 }))).toBe(
      'Suggested for the area you hatched (240 × 144 in): Lines 10 in apart · Pattern scale 2',
    );
    expect(suggestionText(renderArea('mm', { hatchPattern: 'AR-CONC' }, { w: 4000, h: 3000 }))).toMatch(/: Pattern scale \d/);
    expect(renderArea('mm', { hatchPattern: 'SOLID' }, { w: 4000, h: 3000 })).not.toContain('hatch-scale-suggestion');
  });
});

it('offers a searchable gallery with every material and all existing names', async () => {
  await loadAppLanguage('da');
  const html = render('mm', {}, 'da');
  expect(html.match(/data-hatch-pattern=/g)).toHaveLength(24);
  for (const word of ['Byggematerialer', 'mineraluld', 'Træ på langs', 'Gips', '.PAT-filer i SECTIONSTYLE', 'ANSI31', 'AR-BRICK']) expect(html).toContain(word);
  expect(html).toContain('type="search"');
});

it('lets a builder enter the repeat directly, including on paper', () => {
  for (const [pattern, mm] of [['D2_WOOL', 100], ['D2_GRAIN', 60], ['D2_END', 80], ['D2_GYPSUM', 12]] as const) {
    const html = renderMode('mm', { hatchPattern: pattern, hatchScale: 1 }, 'paper', 20);
    expect(html).toContain('data-testid="hatch-paper-scale"');
    expect(Number(fieldValue(html))).toBeCloseTo(mm / 20);
  }
  expect(render('mm', {}, 'da')).toContain('Mursten');
});

it('shows editable drawing and paper sizes for selected material hatches', () => {
  const doc = createBlankDocument('wall', 'mm');
  doc.entities = [{ ...makeBaseProps(doc), type: 'hatch', pattern: 'D2_WOOL', angle: 0, scale: 1.45,
    loops: [[{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 145 }, { x: 0, y: 145 }]] }];
  const html = renderToStaticMarkup(createElement(PropertiesPanel, {
    doc, selectedIds: new Set([doc.entities[0].id]),
    onUpdateEntities() {}, onSelectIds() {}, onClose() {},
  }));
  expect(html.includes('data-shared-field="Size in the drawing"')).toBe(true);
  expect(html.includes('data-shared-field="Size on paper"')).toBe(true);
  expect(html.includes('value="145"')).toBe(true);
});
