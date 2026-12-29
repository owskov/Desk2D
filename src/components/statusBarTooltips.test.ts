import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/index';
import { StatusBar } from './StatusBar';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

const REQUIRED_KEYS: Array<[cmd: string, shortcut: string]> = [
  ['GRID', 'F7'],
  ['SNAP', 'F9'],
  ['ORTHO', 'F8'],
  ['POLAR', 'F10'],
  ['OSNAP', 'F3'],
  ['OTRACK', 'F11'],
  ['DYNMODE', 'F12'],
  ['CONSTRAINTINFER', 'F6'],
  ['LWT', 'LWT'],
  ['ISOPLANE', 'F5'],
  ['CANNOSCALE', 'CANNOSCALE'],
  ['UCS', 'UCS'],
  ['UNITS', 'UN'],
];

function renderTitles(uiLang: AppLanguage): Record<string, string> {
  const doc = createBlankDocument();
  const html = renderToStaticMarkup(
    createElement(StatusBar, {
      doc,
      selectedCount: 0,
      uiLang,
      showPreviewFeatures: true,
      onUpdateSettings: () => {},
      onUpdateOsnap: () => {},
      onSwitchSpace: () => {},
      onOpenUnits: () => {},
      onResetUcs: () => {},
      onAddSheet: () => {},
      onSheetAction: () => {},
      onZoomExtents: () => {},
    }),
  );
  const out: Record<string, string> = {};
  for (const [cmd] of REQUIRED_KEYS) {
    const re = new RegExp(`<button[^>]*data-help-cmd="${cmd}"[^>]*title="([^"]*)"`, 'i');
    const reAlt = new RegExp(`<button[^>]*title="([^"]*)"[^>]*data-help-cmd="${cmd}"`, 'i');
    const m = re.exec(html) ?? reAlt.exec(html);
    out[cmd] = m ? m[1] : '';
  }
  return out;
}

describe('StatusBar tooltips across all 13 languages (requirement D)', () => {
  it('explains every status bar abbreviation and its toggle key/command in English and all 12 translations', () => {
    const enTitles = renderTitles('en');
    for (const [cmd, shortcut] of REQUIRED_KEYS) {
      expect(enTitles[cmd], `en:${cmd}`).toContain(shortcut);
      expect(enTitles[cmd].length, `en:${cmd} too terse`).toBeGreaterThanOrEqual(20);
      expect(enTitles[cmd], `en:${cmd} should avoid HUD jargon`).not.toMatch(/\bHUD\b/);
    }

    for (const lang of OTHER_LANGS) {
      const titles = renderTitles(lang);
      for (const [cmd, shortcut] of REQUIRED_KEYS) {
        expect(titles[cmd], `${lang}:${cmd} must include ${shortcut}`).toContain(shortcut);
        expect(titles[cmd], `${lang}:${cmd} must be localized (not raw English)`).not.toBe(enTitles[cmd]);
      }
    }
  });
});
