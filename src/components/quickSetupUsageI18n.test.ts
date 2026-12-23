import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { QuickSetup } from './QuickSetup';
import { decodeUiText, loadAppLanguage, type AppLanguage } from '@core/i18n';
import type { StartupPreferences } from '@core/startupPreferences';

const locales = import.meta.glob<Record<string, string>>('../locales/ui/*.json', { eager: true, import: 'default' });
const dict = (lang: AppLanguage) => locales[`../locales/ui/${lang}.json`];

// The anonymous usage statistics block a first-time user sees in Quick setup
// (Model 2A: on by default, no ID, off with one click).
const BLOCK = [
  'Anonymous usage statistics',
  'On by default. We count active time, return visits, feature use and errors. No cookies or drawings.',
  'What is shared?',
  'Purpose',
  'Industry',
  'Save answers',
  'Turn off statistics',
];
const OFF_LINE = 'Usage statistics are off. You can turn them on in Settings.';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
}

function quickSetup(lang: AppLanguage, usageCounterEnabled: boolean) {
  return renderToStaticMarkup(createElement(QuickSetup, {
    value: { drawing: 'sample', units: 'mm', theme: 'dark', language: lang, configured: false, welcomeConfirmed: false, hideWelcome: false } satisfies StartupPreferences,
    manual: false,
    onChange: () => {}, onAccept: () => {}, onDismiss: () => {}, onSkip: () => {},
    usageCounterEnabled, onDisableUsage: () => {},
  }));
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

describe('Quick setup statistics block follows the UI language', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it.each(['de', 'es', 'zh'] as const)('shows the %s catalog texts instead of English', async (lang) => {
    await loadAppLanguage(lang);
    const on = quickSetup(lang, true);
    const off = quickSetup(lang, false);
    for (const text of BLOCK) {
      const translated = dict(lang)[`usage::${text}`];
      expect(translated, `${lang}: ${text}`).toBeTruthy();
      expect(translated, `${lang}: ${text}`).not.toBe(text);
      expect(on, `${lang}: ${text}`).toContain(escape(decodeUiText(translated)));
      expect(on, `${lang}: ${text}`).not.toContain(escape(text));
    }
    const offText = dict(lang)[`usage::${OFF_LINE}`];
    expect(offText, lang).toBeTruthy();
    expect(off).toContain(escape(offText));
    expect(off).not.toContain(OFF_LINE);
  });

  it('keeps the Danish wording', () => {
    const on = quickSetup('da', true);
    for (const text of ['Anonym brugsstatistik', 'Slået til som standard.', 'Hvilke oplysninger deles?', 'Slå statistik fra', 'Gem svar']) {
      expect(on).toContain(text);
    }
    expect(quickSetup('da', false)).toContain('Brugsstatistik er slået fra. Du kan slå den til i Indstillinger.');
  });
});
