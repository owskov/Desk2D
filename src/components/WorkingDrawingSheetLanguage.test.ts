import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi, type AppLanguage } from '@core/i18n';
import { parseDxf } from '../libs/dxf';
import { readSheetProfiles, storeSheetProfile } from '@core/sheetProfiles';
import { defaultSheet } from '@core/workingDrawing';
import { WorkingDrawingDialog } from './WorkingDrawingDialog';
import { UiLanguageProvider } from './UiLanguageContext';

const plate = () => parseDxf([0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
  0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 0, 20, 0, 10, 160, 20, 0, 10, 160, 20, 80, 10, 0, 20, 80,
  0, 'CIRCLE', 8, '0', 10, 20, 20, 20, 40, 3, 0, 'ENDSEC', 0, 'EOF', ''].join('\n'));

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
}

function renderPlate(lang: AppLanguage) {
  const dialog = createElement(WorkingDrawingDialog, {
    doc: plate(), otherDocs: [], selectedIds: new Set<string>(), onClose: () => {}, onLog: () => {}, onCommitDoc: () => {},
  });
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang, children: dialog }));
}

it.each(SUPPORTED_APP_LANGUAGES)('uses the singular for the one hole in the plate in %s', async lang => {
  await loadAppLanguage(lang);
  const html = renderPlate(lang);
  expect(html).toContain(trUi('1 hole ·', lang));
  if (lang === 'da') expect(html).toContain('1 hul ·');
});

// The language select is the only one with the values en and da.
function sheetLanguage(lang: AppLanguage) {
  const html = renderPlate(lang);
  const chosen = /<option value="(en|da)" selected="">/.exec(html);
  return chosen?.[1];
}

describe('Working drawing sheet language at start', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('starts in Danish in a Danish app and in English in every other app language', () => {
    expect(sheetLanguage('da')).toBe('da');
    for (const lang of ['en', 'de', 'sv', 'no', 'zh'] as const) expect(sheetLanguage(lang)).toBe('en');
  });

  it('keeps a deliberate choice of sheet language over the app language', async () => {
    const { rememberSheetLanguage } = await import('@core/sheetProfiles');
    rememberSheetLanguage('en');
    expect(sheetLanguage('da')).toBe('en');
    rememberSheetLanguage('da');
    expect(sheetLanguage('de')).toBe('da');
    // Only the two sheet languages can be remembered.
    rememberSheetLanguage('de');
    expect(sheetLanguage('en')).toBe('da');
  });

  it('leaves saved profiles and the engine default unchanged', async () => {
    const { rememberSheetLanguage } = await import('@core/sheetProfiles');
    storeSheetProfile('Workshop EN', { ...defaultSheet, language: 'en', company: 'Example' });
    rememberSheetLanguage('da');
    expect(readSheetProfiles()).toEqual([{ name: 'Workshop EN', settings: { ...defaultSheet, language: 'en', company: 'Example' } }]);
    expect(defaultSheet.language).toBe('en');
  });
});
