import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ProgressSettings } from './ProgressSettings';
import { QuickSetup } from './QuickSetup';
import progressSrc from './ProgressSettings.tsx?raw';
import quickSrc from './QuickSetup.tsx?raw';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import type { StartupPreferences } from '@core/startupPreferences';

const locales = import.meta.glob<Record<string, string>>('../locales/ui/*.json', { eager: true, import: 'default' });
const dict = (lang: AppLanguage) => locales[`../locales/ui/${lang}.json`];

// Texts a German user reported in English (User Test r3) plus the rest of the
// Quick setup and Settings statistics block.
const ENGLISH = [
  'Anonymous usage statistics',
  'Purpose',
  'Industry',
  'Turn off statistics',
  'Save answers',
  'What is shared?',
  'On by default.',
  'Optional.',
  'Select purpose first',
  'Changes are saved immediately',
  'Basic usage statistics',
  'Extended usage statistics',
  'Turning off basic statistics',
  'Optional purpose and industry questions',
  'Usage statistics are off.',
];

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

function render(lang: AppLanguage) {
  const quick = (usageCounterEnabled: boolean) => renderToStaticMarkup(createElement(QuickSetup, {
    value: { drawing: 'sample', units: 'mm', theme: 'dark', language: lang, configured: false, welcomeConfirmed: false, hideWelcome: false } satisfies StartupPreferences,
    manual: false,
    onChange: () => {}, onAccept: () => {}, onDismiss: () => {}, onSkip: () => {},
    usageCounterEnabled, onDisableUsage: () => {},
  }));
  const settings = renderToStaticMarkup(createElement('details', { open: true }, createElement(ProgressSettings, { lang, basic: true, onChangeBasic: () => {} })));
  return [quick(true), quick(false), settings].join('\n');
}

describe('Quick setup and usage statistics texts', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('chooses texts with the UI language, not a Danish/English switch', () => {
    expect(progressSrc).not.toMatch(/\bda\s*\?/);
    expect(quickSrc).not.toMatch(/lang\s*===\s*'da'\s*\?/);
  });

  it('has every statistics text in every UI language file', () => {
    const keys = [...(progressSrc + quickSrc).matchAll(/\bt\(\s*(['"])((?:(?!\1).)+)\1/g)].map(m => `usage::${m[2]}`);
    expect(keys.length).toBeGreaterThan(30);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      expect(keys.filter(k => !dict(lang)[k]?.trim()), lang).toEqual([]);
    }
  });

  it.each(SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en'))('shows no English statistics text in %s', async lang => {
    await loadAppLanguage(lang);
    const html = render(lang);
    expect(ENGLISH.filter(text => html.includes(text))).toEqual([]);
    // The button the hint refers to keeps the same name as the button itself.
    const save = dict(lang)['usage::Save answers'];
    expect(html).toContain(save);
    expect(dict(lang)['usage::Optional. Answers are sent once, only with “Save answers”.']).toContain(save);
  });

  it('keeps the English and Danish wording', () => {
    const en = render('en');
    for (const text of ENGLISH) expect(en).toContain(text);
    const da = render('da');
    for (const text of ['Anonym brugsstatistik', 'Formål', 'Branche', 'Slå statistik fra', 'Gem svar', 'Aldrig cookies, bruger- eller enheds-id',
      'Brugsstatistik er slået fra. Du kan slå den til i Indstillinger.', 'Grundlæggende brugsstatistik · aktive dage og funktioner']) {
      expect(da).toContain(text);
    }
  });
});
