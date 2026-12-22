import { commandHistoryLine, commandPrompt } from './commandDisplay';
import { describe, expect, it } from 'vitest';
import glossary from '../../locales/glossary.json';
import enUi from '../../locales/ui/en.json';
import enHelp from '../../locales/help/en.json';
import {
  APP_LANGUAGES,
  SUPPORTED_APP_LANGUAGES,
  appLanguageTag,
  UI_TRANSLATIONS,
  detectBrowserAppLanguage,
  formatUi,
  getAppLanguageInfo,
  getLoadedHelpLocale,
  loadAppLanguage,
  loadHelpLocale,
  normalizeAppLanguage,
  readAppLanguage,
  trBi,
  trFmt,
  trUi,
  tryParseAppLanguage,
  tUi,
  writeAppLanguage,
  type AppLanguage,
} from './i18n';
import { COMMAND_CATALOG } from './commands';
import { searchHelpContent } from './helpContent';

function extractPlaceholders(s: string): string[] {
  return [...new Set(s.match(/\{[a-zA-Z0-9_]+\}/g) ?? [])].sort();
}

describe('Desk2D 13-language i18n engine & CAD glossary', () => {
  it('uses the Danish sheet placement button name in the empty sheet instructions', async () => {
    await loadAppLanguage('da');
    const button = trUi('Place viewport on sheet →', 'da');
    const help = trUi('This sheet shows the whole model automatically (no viewport yet). Click "Place viewport on sheet" and click two corners on the paper to show a part of the model at a fixed scale.', 'da');
    expect(button).toBe('Placér visningsvindue på arket →');
    expect(help).toContain(button.replace(' →', ''));
    expect(trUi('Sheets & Viewports', 'da')).toBe('Ark og visningsvinduer');
    expect(trUi('Sheets & viewports', 'da')).toBe('Ark og visningsvinduer');
    expect(trUi('Landscape', 'da')).toBe('Liggende');
    expect(trUi('Portrait', 'da')).toBe('Stående');
  });

  it('localizes both polar center actions, preview fallback, and snap center label across all supported languages', async () => {
    const active = 'Click the center on the canvas (Esc to cancel)';
    const idle = 'Pick center on canvas';
    const previewEmpty = 'Adjust values to preview copies on canvas';
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const phrase of [active, idle, previewEmpty]) {
        expect(UI_TRANSLATIONS[lang][phrase]?.trim()).toBeTruthy();
        if (lang !== 'en') expect(trUi(phrase, lang)).not.toBe(phrase);
      }
      expect(trUi(active, lang)).toMatch(/Esc|Échap/);
      expect(trUi('Center', lang, 'snap').trim().length).toBeGreaterThan(0);
      if (lang !== 'en') expect(trUi('Center', lang, 'snap')).not.toBe('Center');
    }
    expect(trUi('Center', 'da', 'snap')).toBe('Centrum');
  });

  it('registers all 13 supported languages cleanly', () => {
    expect(SUPPORTED_APP_LANGUAGES).toEqual(['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'sv', 'no', 'tr', 'zh']);
    expect(APP_LANGUAGES).toHaveLength(13);
    expect(glossary.languages.map((l) => l.code)).toEqual([...SUPPORTED_APP_LANGUAGES]);
    expect(getAppLanguageInfo('tr').nativeName).toBe('Türkçe');
    expect(getAppLanguageInfo('zh').nativeName).toBe('简体中文');
    expect(appLanguageTag('zh')).toBe('zh-Hans');
    expect(appLanguageTag('tr')).toBe('tr');
    expect(appLanguageTag('da')).toBe('da');
    for (const code of SUPPORTED_APP_LANGUAGES) {
      const info = getAppLanguageInfo(code);
      expect(info.code).toBe(code);
      expect(info.nativeName.length).toBeGreaterThan(0);
      expect(info.shortCode).toBe(code.toUpperCase());
    }
  });

  it('normalizes ISO codes, BCP-47 tags, native names, and English names across all 13 languages', () => {
    expect(normalizeAppLanguage('de-AT')).toBe('de');
    expect(normalizeAppLanguage('tr-TR')).toBe('tr');
    expect(normalizeAppLanguage('Türkçe')).toBe('tr');
    expect(normalizeAppLanguage('turkish')).toBe('tr');
    expect(normalizeAppLanguage('zh-CN')).toBe('zh');
    expect(normalizeAppLanguage('zh-Hans-CN')).toBe('zh');
    expect(normalizeAppLanguage('zh_SG')).toBe('zh');
    expect(normalizeAppLanguage('简体中文')).toBe('zh');
    expect(normalizeAppLanguage('Chinese')).toBe('zh');
    expect(tryParseAppLanguage('zh-TW')).toBeNull();
    expect(tryParseAppLanguage('zh-Hant-HK')).toBeNull();
    expect(normalizeAppLanguage('Deutsch')).toBe('de');
    expect(normalizeAppLanguage('nb-NO')).toBe('no');
    expect(normalizeAppLanguage('nn')).toBe('no');
    expect(normalizeAppLanguage('Norsk')).toBe('no');
    expect(normalizeAppLanguage('sv-SE')).toBe('sv');
    expect(normalizeAppLanguage('Svenska')).toBe('sv');
    expect(normalizeAppLanguage('pt-BR')).toBe('pt');
    expect(normalizeAppLanguage('Português')).toBe('pt');
    expect(normalizeAppLanguage('Español')).toBe('es');
    expect(normalizeAppLanguage('Français')).toBe('fr');
    expect(normalizeAppLanguage('Italiano')).toBe('it');
    expect(normalizeAppLanguage('Nederlands')).toBe('nl');
    expect(normalizeAppLanguage('Polski')).toBe('pl');
    expect(normalizeAppLanguage('Dansk')).toBe('da');
    expect(tryParseAppLanguage('klingon')).toBeNull();
    expect(normalizeAppLanguage('klingon')).toBe('en');
  });

  it('auto-detects browser language from navigator.languages preference list', () => {
    expect(detectBrowserAppLanguage(['ja-JP', 'de-DE', 'en-US'])).toBe('de');
    expect(detectBrowserAppLanguage(['nb-NO'])).toBe('no');
    expect(detectBrowserAppLanguage(['sv-SE'])).toBe('sv');
    expect(detectBrowserAppLanguage(['pt-BR'])).toBe('pt');
    expect(detectBrowserAppLanguage(['tr-TR', 'en-US'])).toBe('tr');
    expect(detectBrowserAppLanguage(['zh-CN', 'en-US'])).toBe('zh');
    // Traditional Chinese is not silently replaced by Simplified Chinese.
    expect(detectBrowserAppLanguage(['zh-TW', 'en-US'])).toBe('en');
    expect(detectBrowserAppLanguage(['xx-YY'])).toBe('en');
  });

  it('persists and reads any of the 13 languages via storage', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      expect(writeAppLanguage(lang, storage)).toBe(lang);
      expect(readAppLanguage(storage)).toBe(lang);
    }
  });

  it('loads all 13 UI and Help locales lazily and keeps bilingual F1 Help search working', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      expect(tUi('tab.home', lang).length).toBeGreaterThan(0);
      expect(tUi('lang.switched', lang).length).toBeGreaterThan(0);
      if (lang !== 'en') {
        for (const phrase of ['View image', 'Back to chat', 'Your AI provider may receive messages, images and drawing data through your account.']) {
          expect(trUi(phrase, lang)).not.toBe(phrase);
        }
      }
      if (lang !== 'en') {
        expect(trUi('Endpoint', lang, 'snap')).not.toBe('Endpoint');
        expect(trUi('Midpoint', lang, 'snap')).not.toBe('Midpoint');
      }
      if (lang === 'de') {
        expect(trUi('Point', lang, 'guide')).toBe('Zeigen');
        expect(trUi('Point', lang, 'cmdLabel')).toBe('Punkt');
        expect(trUi('Prepare', lang)).toBe('Vorbereiten');
        expect(commandPrompt({ prompt: 'DIMLINEAR Specify first extension line origin:' }, lang)).toBe('DIMLINEAR Ersten Maßpunkt angeben:');
        expect(commandHistoryLine('*Cancel*', lang)).toBe('*Abgebrochen*');
        expect(commandHistoryLine('Settings: Preview / Experimental Features ENABLED.', lang)).toContain('aktiviert');
        expect(commandHistoryLine('DIMLINEAR created (associative).', lang)).toBe('DIMLINEAR erstellt (assoziativ).');
        expect(trUi('Explode', lang)).toBe('Auflösen');
        expect(trUi('Boundary', lang)).toBe('Umgrenzung');
        expect(trUi('Properties', lang)).toBe('Eigenschaften');
      }
      if (lang === 'da') expect(trUi('Drawings…', lang)).toBe('Tegninger…');
      if (lang === 'tr') {
        expect(trUi('Fillet', lang)).toBe('Köşe yuvarlatma');
        expect(trUi('Layer', lang)).toBe('Katman');
        expect(trUi('Hatch', lang)).toBe('Tarama');
        expect(trUi('en-US', lang)).toBe('tr-TR');
        expect(tUi('lang.switched', lang)).toContain('Türkçe');
        expect(commandHistoryLine('*Cancel*', lang)).not.toBe('*Cancel*');
      }
      if (lang === 'zh') {
        expect(trUi('Fillet', lang)).toBe('圆角');
        expect(trUi('Layer', lang)).toBe('图层');
        expect(trUi('Hatch', lang)).toBe('图案填充');
        expect(trUi('Endpoint', lang, 'snap')).toBe('端点');
        expect(trUi('en-US', lang)).toBe('zh-CN');
        expect(tUi('lang.switched', lang)).toContain('简体中文');
        expect(commandHistoryLine('*Cancel*', lang)).not.toBe('*Cancel*');
      }
      expect(trUi('Apply', lang).length).toBeGreaterThan(0);
      expect(trFmt('{count} obj', { count: 4 }, lang)).toContain('4');
      expect(trBi('Cancel', 'Annuller', lang).length).toBeGreaterThan(0);
      expect(formatUi('v{ver}', { ver: '1.0' })).toBe('v1.0');

      const help = await loadHelpLocale(lang);
      if (lang !== 'en') {
        expect(help).not.toBeNull();
        expect(getLoadedHelpLocale(lang)).not.toBeNull();
      }
      // Searching an international CAD command still finds articles & commands in every language
      const res = searchHelpContent('FILLET', COMMAND_CATALOG, true, lang);
      expect(res.commands.some((c) => c.name === 'FILLET')).toBe(true);
    }
  });

  it('enforces 100% UI key parity, placeholder parity, and locked CAD glossary across all 13 languages', async () => {
    const enRecord = enUi as Record<string, string>;
    const enKeys = Object.keys(enRecord);
    expect(enKeys.length).toBeGreaterThan(1000);
    const forbiddenMap = glossary.forbiddenByLang as Record<string, Array<{ pattern: string; reason: string }>>;

    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en')) {
      await loadAppLanguage(lang);
      const dict = UI_TRANSLATIONS[lang];
      const forbidden = (forbiddenMap[lang] ?? []).map((r) => new RegExp(r.pattern, 'i'));

      const missing: string[] = [];
      const badPlaceholders: string[] = [];
      const forbiddenHits: string[] = [];

      for (const k of enKeys) {
        const val = dict[k];
        if (typeof val !== 'string' || val.trim().length === 0) {
          missing.push(k);
          continue;
        }
        if (extractPlaceholders(enRecord[k]).join(',') !== extractPlaceholders(val).join(',')) {
          badPlaceholders.push(`${k}: expected [${extractPlaceholders(enRecord[k])}] got [${extractPlaceholders(val)}]`);
        }
        for (const re of forbidden) {
          if (re.test(val)) forbiddenHits.push(`${k} => ${val}`);
        }
      }

      expect(missing, `[${lang}] missing UI keys`).toEqual([]);
      expect(badPlaceholders, `[${lang}] placeholder mismatches`).toEqual([]);
      expect(forbiddenHits, `[${lang}] forbidden CAD mistranslations`).toEqual([]);
    }
  });

  it('enforces 100% F1 Help parity and locked CAD glossary across all 12 non-English Help bundles', async () => {
    const enHelpTyped = enHelp as {
      categoryLabels: Record<string, string>;
      quickTopics: Record<string, string>;
      articles: Record<string, { title: string; summary: string; steps?: string[]; tips?: string[] }>;
      shortcuts: Record<string, { action: string; context: string }>;
      videos: Record<string, { title: string; summary: string }>;
    };
    const forbiddenMap = glossary.forbiddenByLang as Record<string, Array<{ pattern: string; reason: string }>>;

    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en')) {
      const help = await loadHelpLocale(lang);
      expect(help, `[${lang}] help bundle`).not.toBeNull();
      if (!help) continue;
      const forbidden = (forbiddenMap[lang] ?? []).map((r) => new RegExp(r.pattern, 'i'));

      expect(Object.keys(help.categoryLabels ?? {}).sort(), `[${lang}] help categories`).toEqual(Object.keys(enHelpTyped.categoryLabels).sort());
      expect(Object.keys(help.quickTopics ?? {}).sort(), `[${lang}] help quickTopics`).toEqual(Object.keys(enHelpTyped.quickTopics).sort());
      expect(Object.keys(help.articles ?? {}).sort(), `[${lang}] help articles`).toEqual(Object.keys(enHelpTyped.articles).sort());
      expect(Object.keys(help.shortcuts ?? {}).sort(), `[${lang}] help shortcuts`).toEqual(Object.keys(enHelpTyped.shortcuts).sort());
      expect(Object.keys(help.videos ?? {}).sort(), `[${lang}] help videos`).toEqual(Object.keys(enHelpTyped.videos).sort());

      for (const [id, art] of Object.entries(enHelpTyped.articles)) {
        const loc = help.articles?.[id];
        expect(loc?.title?.trim().length, `[${lang}] help article ${id} title`).toBeGreaterThan(0);
        expect(loc?.summary?.trim().length, `[${lang}] help article ${id} summary`).toBeGreaterThan(0);
        if (art.steps) expect(loc?.steps?.length, `[${lang}] help article ${id} steps`).toBe(art.steps.length);
        if (art.tips) expect(loc?.tips?.length, `[${lang}] help article ${id} tips`).toBe(art.tips.length);
        const combined = [loc?.title ?? '', loc?.summary ?? '', ...(loc?.steps ?? []), ...(loc?.tips ?? [])].join(' ');
        for (const re of forbidden) {
          expect(re.test(combined), `[${lang}] forbidden term in help article ${id}`).toBe(false);
        }
      }
    }
  });
});

describe('Wire List (WIREREPORT) Danish wording', () => {
  it('translates the open list, its column headers and the selected-wire banner', () => {
    const da = (s: string) => trUi(s, 'da');
    expect(['Wire', 'From', 'Pin', 'To', 'Signal'].map(da)).toEqual(['Ledning', 'Fra', 'Klemme', 'Til', 'Signal']);
    expect(da('wires')).toBe('ledninger');
    expect(da('Polyline')).toBe('Polylinje');
    expect(da('Hover to highlight a wire. Click a row to replace the selection.')).toMatch(/^Hold musen over en række/);
    expect(da('Wire List')).toBe('Ledningsliste');
    expect(da('Selected')).toBe('Valgt');
  });
});
