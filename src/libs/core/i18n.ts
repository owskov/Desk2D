import type { PreferenceStorageLike } from './appPreferences';
import enUiRaw from '../../locales/ui/en.json';
import { identityUiText } from './uiCatalogTrim';

export const SUPPORTED_APP_LANGUAGES = [
  'en',
  'da',
  'de',
  'es',
  'fr',
  'it',
  'nl',
  'pl',
  'pt',
  'sv',
  'no',
  'tr',
  'zh',
] as const;

export type AppLanguage = (typeof SUPPORTED_APP_LANGUAGES)[number];

export interface AppLanguageInfo {
  readonly code: AppLanguage;
  readonly nativeName: string;
  readonly englishName: string;
  readonly shortCode: string;
}

export const APP_LANGUAGES: readonly AppLanguageInfo[] = [
  { code: 'en', nativeName: 'English', englishName: 'English', shortCode: 'EN' },
  { code: 'da', nativeName: 'Dansk', englishName: 'Danish', shortCode: 'DA' },
  { code: 'de', nativeName: 'Deutsch', englishName: 'German', shortCode: 'DE' },
  { code: 'es', nativeName: 'Español', englishName: 'Spanish', shortCode: 'ES' },
  { code: 'fr', nativeName: 'Français', englishName: 'French', shortCode: 'FR' },
  { code: 'it', nativeName: 'Italiano', englishName: 'Italian', shortCode: 'IT' },
  { code: 'nl', nativeName: 'Nederlands', englishName: 'Dutch', shortCode: 'NL' },
  { code: 'pl', nativeName: 'Polski', englishName: 'Polish', shortCode: 'PL' },
  { code: 'pt', nativeName: 'Português', englishName: 'Portuguese', shortCode: 'PT' },
  { code: 'sv', nativeName: 'Svenska', englishName: 'Swedish', shortCode: 'SV' },
  { code: 'no', nativeName: 'Norsk', englishName: 'Norwegian', shortCode: 'NO' },
  { code: 'tr', nativeName: 'Türkçe', englishName: 'Turkish', shortCode: 'TR' },
  { code: 'zh', nativeName: '简体中文', englishName: 'Chinese (Simplified)', shortCode: 'ZH' },
];

export const APP_LANGUAGE_STORAGE_KEY = 'desk2d_ui_language_v1';
export const DEFAULT_APP_LANGUAGE: AppLanguage = 'en';

export interface HelpArticleTranslation {
  categoryLabel?: string;
  title?: string;
  summary?: string;
  keywords?: readonly string[];
  steps?: readonly string[];
  tips?: readonly string[];
  coreTitle?: string;
  coreSummary?: string;
}

export interface HelpShortcutTranslation {
  /** Key label in the UI language, when it holds words (for example "Esc (in a side panel)"). */
  keys?: string;
  action?: string;
  context?: string;
  keywords?: readonly string[];
}

export interface HelpVideoTranslation {
  categoryLabel?: string;
  title?: string;
  summary?: string;
  langNote?: string;
  keywords?: readonly string[];
}

export interface HelpLocaleBundle {
  categoryLabels?: Record<string, string>;
  quickTopics?: Record<string, string>;
  articles?: Record<string, HelpArticleTranslation>;
  shortcuts?: Record<string, HelpShortcutTranslation>;
  videos?: Record<string, HelpVideoTranslation>;
}

// The production build leaves out the English entries that only repeat their key (see `uiCatalogTrim.ts`).
const enDict: Record<string, string> = { ...(enUiRaw as Record<string, string>) };

export const UI_TRANSLATIONS: Record<AppLanguage, Record<string, string>> = {
  en: enDict,
  da: {},
  de: {},
  es: {},
  fr: {},
  it: {},
  nl: {},
  pl: {},
  pt: {},
  sv: {},
  no: {},
  tr: {},
  zh: {},
};

// Only English is in the main bundle. Every other language is its own chunk, fetched when the user chooses it.
const loadedUiLangs = new Set<AppLanguage>(['en']);
const pendingUiLoads = new Map<AppLanguage, Promise<boolean>>();

const helpBundles: Partial<Record<AppLanguage, HelpLocaleBundle>> = {};
const loadedHelpLangs = new Set<AppLanguage>(['en']);
const pendingHelpLoads = new Map<AppLanguage, Promise<HelpLocaleBundle | null>>();

let localeRevision = 0;
const localeListeners = new Set<() => void>();

function notifyLocaleListeners(): void {
  localeRevision += 1;
  for (const fn of localeListeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getAppLocaleRevision(): number {
  return localeRevision;
}

export function subscribeAppLocale(listener: () => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

type JsonModule = { default: Record<string, string> };
type HelpJsonModule = { default: HelpLocaleBundle };

const UI_LOCALE_LOADERS: Partial<Record<AppLanguage, () => Promise<JsonModule>>> = {
  da: () => import('../../locales/ui/da.json'),
  de: () => import('../../locales/ui/de.json'),
  es: () => import('../../locales/ui/es.json'),
  fr: () => import('../../locales/ui/fr.json'),
  it: () => import('../../locales/ui/it.json'),
  nl: () => import('../../locales/ui/nl.json'),
  pl: () => import('../../locales/ui/pl.json'),
  pt: () => import('../../locales/ui/pt.json'),
  sv: () => import('../../locales/ui/sv.json'),
  no: () => import('../../locales/ui/no.json'),
  tr: () => import('../../locales/ui/tr.json'),
  zh: () => import('../../locales/ui/zh.json'),
};

const HELP_LOCALE_LOADERS: Partial<Record<AppLanguage, () => Promise<HelpJsonModule>>> = {
  da: () => import('../../locales/help/da.json'),
  de: () => import('../../locales/help/de.json'),
  es: () => import('../../locales/help/es.json'),
  fr: () => import('../../locales/help/fr.json'),
  it: () => import('../../locales/help/it.json'),
  nl: () => import('../../locales/help/nl.json'),
  pl: () => import('../../locales/help/pl.json'),
  pt: () => import('../../locales/help/pt.json'),
  sv: () => import('../../locales/help/sv.json'),
  no: () => import('../../locales/help/no.json'),
  tr: () => import('../../locales/help/tr.json'),
  zh: () => import('../../locales/help/zh.json'),
};

export function isAppLanguageLoaded(lang: AppLanguage): boolean {
  return loadedUiLangs.has(lang);
}

export type UiCatalogs = Partial<Record<AppLanguage, Record<string, string>>>;

/**
 * The loaded UI strings for English and `lang`, for a CAD Worker job that writes messages in `lang`.
 * Production worker bundles carry no catalog of their own (see `vite.config.ts`), so the job brings these along.
 */
export function uiCatalogsFor(lang: AppLanguage): UiCatalogs {
  return lang === 'en' ? { en: UI_TRANSLATIONS.en } : { en: UI_TRANSLATIONS.en, [lang]: UI_TRANSLATIONS[lang] };
}

/** Install catalogs from `uiCatalogsFor` (in a CAD Worker), so `trUi`/`trBi`/`trFmt` match the sending thread. */
export function installUiCatalogs(catalogs: UiCatalogs | null | undefined): void {
  if (!catalogs) return;
  for (const [lang, dict] of Object.entries(catalogs)) {
    if (!isAppLanguage(lang) || !dict || typeof dict !== 'object') continue;
    Object.assign(UI_TRANSLATIONS[lang], dict);
    loadedUiLangs.add(lang);
  }
}

/**
 * Lazy-load UI strings for a supported language and notify subscribed React trees.
 * Resolves `true` once the language can be shown, `false` when its chunk could not be fetched (offline and never
 * stored). Callers switch to a language only after `true`, so the screen never mixes two languages.
 */
export function loadAppLanguage(lang: AppLanguage): Promise<boolean> {
  if (loadedUiLangs.has(lang)) return Promise.resolve(true);
  const existing = pendingUiLoads.get(lang);
  if (existing) return existing;
  const loader = UI_LOCALE_LOADERS[lang];
  if (!loader) {
    loadedUiLangs.add(lang);
    return Promise.resolve(true);
  }
  const p = loader()
    .then((mod) => {
      const data = mod?.default ?? (mod as unknown as Record<string, string>);
      if (!data || typeof data !== 'object') return false;
      Object.assign(UI_TRANSLATIONS[lang], data);
      loadedUiLangs.add(lang);
      notifyLocaleListeners();
      return true;
    })
    .catch(() => false)
    .finally(() => {
      pendingUiLoads.delete(lang);
    });
  pendingUiLoads.set(lang, p);
  return p;
}

/**
 * True when `lang`'s catalog (or the English one) has `key`. Code that turns an English line into the UI language
 * uses this to tell a known line from free text. Every loaded catalog holds all keys (`npm run check-i18n`), while
 * the built English catalog leaves out the entries that only repeat their key.
 */
export function hasUiKey(key: string, lang: AppLanguage): boolean {
  return Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS[lang], key) ||
    Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS.en, key);
}

export function getLoadedHelpLocale(lang: AppLanguage): HelpLocaleBundle | null {
  return helpBundles[lang] ?? null;
}

/** Lazy-load localized F1 Help articles, shortcuts, and tutorial descriptions for a language. */
export function loadHelpLocale(lang: AppLanguage): Promise<HelpLocaleBundle | null> {
  if (lang === 'en') return Promise.resolve(null);
  if (loadedHelpLangs.has(lang)) return Promise.resolve(helpBundles[lang] ?? null);
  const existing = pendingHelpLoads.get(lang);
  if (existing) return existing;
  const loader = HELP_LOCALE_LOADERS[lang];
  if (!loader) {
    loadedHelpLangs.add(lang);
    return Promise.resolve(null);
  }
  const p = loader()
    .then((mod) => {
      const data = mod?.default ?? (mod as unknown as HelpLocaleBundle);
      if (data && typeof data === 'object') {
        helpBundles[lang] = data;
      }
      loadedHelpLangs.add(lang);
      notifyLocaleListeners();
      return helpBundles[lang] ?? null;
    })
    .catch(() => null)
    .finally(() => {
      pendingHelpLoads.delete(lang);
    });
  pendingHelpLoads.set(lang, p);
  return p;
}

const LANGUAGE_ALIASES: Readonly<Record<string, AppLanguage>> = {
  en: 'en',
  eng: 'en',
  english: 'en',
  engelsk: 'en',
  da: 'da',
  dk: 'da',
  dan: 'da',
  dansk: 'da',
  danish: 'da',
  de: 'de',
  deu: 'de',
  ger: 'de',
  deutsch: 'de',
  german: 'de',
  tysk: 'de',
  es: 'es',
  spa: 'es',
  espanol: 'es',
  'español': 'es',
  spanish: 'es',
  spansk: 'es',
  fr: 'fr',
  fra: 'fr',
  fre: 'fr',
  francais: 'fr',
  'français': 'fr',
  french: 'fr',
  fransk: 'fr',
  it: 'it',
  ita: 'it',
  italiano: 'it',
  italian: 'it',
  italiensk: 'it',
  nl: 'nl',
  nld: 'nl',
  dut: 'nl',
  nederlands: 'nl',
  dutch: 'nl',
  hollandsk: 'nl',
  pl: 'pl',
  pol: 'pl',
  polski: 'pl',
  polish: 'pl',
  polsk: 'pl',
  pt: 'pt',
  por: 'pt',
  portugues: 'pt',
  'português': 'pt',
  portuguese: 'pt',
  portugisisk: 'pt',
  sv: 'sv',
  se: 'sv',
  swe: 'sv',
  svenska: 'sv',
  swedish: 'sv',
  svensk: 'sv',
  no: 'no',
  nb: 'no',
  nn: 'no',
  nor: 'no',
  nob: 'no',
  nno: 'no',
  norsk: 'no',
  norwegian: 'no',
  bokmal: 'no',
  'bokmål': 'no',
  nynorsk: 'no',
  tr: 'tr',
  tur: 'tr',
  turkish: 'tr',
  turkce: 'tr',
  'türkçe': 'tr',
  tyrkisk: 'tr',
  zh: 'zh',
  zho: 'zh',
  chi: 'zh',
  chinese: 'zh',
  kinesisk: 'zh',
  'zh-cn': 'zh',
  'zh-sg': 'zh',
  'zh-my': 'zh',
  'zh-hans': 'zh',
  中文: 'zh',
  简体中文: 'zh',
  简体: 'zh',
};

// Traditional Chinese regions and scripts are not mapped to Simplified Chinese automatically.
const TRADITIONAL_CHINESE = /^zh-(hant|tw|hk|mo)(-|$)/;

export function isAppLanguage(value: unknown): value is AppLanguage {
  return typeof value === 'string' && (SUPPORTED_APP_LANGUAGES as readonly string[]).includes(value);
}

/** Parse any user/CLI/BCP-47 language token into a supported AppLanguage, or null if unrecognized. */
export function tryParseAppLanguage(raw: unknown): AppLanguage | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!clean) return null;
  const direct = LANGUAGE_ALIASES[clean];
  if (direct) return direct;
  if (clean.startsWith('zh-')) return TRADITIONAL_CHINESE.test(clean) ? null : 'zh';
  const primary = clean.split('-')[0];
  return LANGUAGE_ALIASES[primary] ?? null;
}

export function normalizeAppLanguage(raw: unknown): AppLanguage {
  return tryParseAppLanguage(raw) ?? DEFAULT_APP_LANGUAGE;
}

/** Pick the first supported Desk2D UI language from browser/OS `navigator.languages` (or `navigator.language`). */
export function detectBrowserAppLanguage(
  languages?: readonly string[] | string | null,
): AppLanguage {
  const candidates: string[] = [];
  if (typeof languages === 'string') {
    candidates.push(languages);
  } else if (Array.isArray(languages)) {
    for (const item of languages) {
      if (typeof item === 'string') candidates.push(item);
    }
  } else if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) {
      for (const item of navigator.languages) {
        if (typeof item === 'string') candidates.push(item);
      }
    }
    if (typeof navigator.language === 'string') {
      candidates.push(navigator.language);
    }
  }
  for (const tag of candidates) {
    const matched = tryParseAppLanguage(tag);
    if (matched) return matched;
  }
  return DEFAULT_APP_LANGUAGE;
}

/** BCP-47 tag for `<html lang>` so browsers pick Simplified Chinese glyphs for `zh`. */
export function appLanguageTag(lang: AppLanguage): string {
  return lang === 'zh' ? 'zh-Hans' : lang;
}

export function getAppLanguageInfo(lang: AppLanguage): AppLanguageInfo {
  return APP_LANGUAGES.find((entry) => entry.code === lang) ?? APP_LANGUAGES[0];
}

/** Replace `{name}` placeholders in a translated UI string. Unknown placeholders are left as-is. */
export function formatUi(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (all, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : all,
  );
}

/**
 * Named HTML entities that legacy JSX extraction left in phrase keys and some
 * locale values (JSX decodes them in text nodes, JS string literals do not).
 * Keys keep the entity so lookups stay stable; only the displayed text is decoded.
 */
const UI_TEXT_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  quot: '"',
  lt: '<',
  gt: '>',
  nbsp: '\u00a0',
  ldquo: '\u201c',
  rdquo: '\u201d',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
};
const UI_TEXT_ENTITY_RE = /&([a-z]+);/g;

/** Decode the known named entities in display text (single pass, so `&amp;lt;` → `&lt;`). */
export function decodeUiText(text: string): string {
  if (!text || !text.includes('&')) return text;
  return text.replace(UI_TEXT_ENTITY_RE, (all, name: string) =>
    Object.prototype.hasOwnProperty.call(UI_TEXT_ENTITIES, name) ? UI_TEXT_ENTITIES[name] : all,
  );
}

/** Key-based translation lookup with English fallback. */
export function tUi(key: string, lang: AppLanguage = 'en', fallback?: string): string {
  const dict = UI_TRANSLATIONS[lang];
  if (dict && Object.prototype.hasOwnProperty.call(dict, key)) {
    return decodeUiText(dict[key]);
  }
  if (Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS.en, key)) {
    return decodeUiText(UI_TRANSLATIONS.en[key]);
  }
  // A key whose English entry only repeated it ("ctx::Text" → "Text") is not in the built catalog.
  return fallback ?? decodeUiText(identityUiText(key));
}

/**
 * Phrase-based translation lookup (Qt `tr()` / gettext style).
 * Returns the exact English source verbatim when `lang === 'en'` or if a key is not yet loaded.
 * Pass `ctx` to disambiguate short CAD homonyms (e.g. `trUi('Close', lang, 'polyline')`).
 */
export function trUi(text: string, lang: AppLanguage = 'en', ctx?: string): string {
  // Legacy JSX extraction left HTML entities (&amp;, &apos;, &ldquo; …) in phrase
  // keys and some locale values. Preserve the lookup key, but React text nodes
  // need the literal characters, both for the fallback and for the translation.
  const fallback = decodeUiText(text);
  if (lang === 'en' || !text) return fallback;
  const dict = UI_TRANSLATIONS[lang];
  if (!dict) return fallback;
  if (ctx) {
    const ctxKey = `${ctx}::${text}`;
    if (Object.prototype.hasOwnProperty.call(dict, ctxKey)) {
      return decodeUiText(dict[ctxKey]);
    }
  }
  if (Object.prototype.hasOwnProperty.call(dict, text)) {
    return decodeUiText(dict[text]);
  }
  return fallback;
}

/** Phrase-based translation + `{var}` interpolation. */
export function trFmt(
  template: string,
  vars: Record<string, string | number>,
  lang: AppLanguage = 'en',
  ctx?: string,
): string {
  return formatUi(trUi(template, lang, ctx), vars);
}

/**
 * Bridge for existing `(en, da)` bilingual helpers: resolves `en` in all 11 languages via `trUi`
 * while preserving the inline Danish wording as a fallback if not yet overridden in `da.json`.
 */
export function trBi(en: string, da: string, lang: AppLanguage = 'en'): string {
  const source = decodeUiText(en);
  if (lang === 'en') return source;
  const hit = trUi(en, lang);
  // The inline Danish only while the Danish catalog is loaded, so a screen never mixes Danish and English.
  return hit !== source ? hit : (lang === 'da' && loadedUiLangs.has('da') ? da : source);
}

export function readAppLanguage(storage?: PreferenceStorageLike | null): AppLanguage {
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    if (!store) return DEFAULT_APP_LANGUAGE;
    return normalizeAppLanguage(store.getItem(APP_LANGUAGE_STORAGE_KEY));
  } catch {
    return DEFAULT_APP_LANGUAGE;
  }
}

export function writeAppLanguage(lang: AppLanguage, storage?: PreferenceStorageLike | null): AppLanguage {
  const norm = normalizeAppLanguage(lang);
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    store?.setItem(APP_LANGUAGE_STORAGE_KEY, norm);
  } catch {
    // ignore storage errors
  }
  return norm;
}
