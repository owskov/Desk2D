import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { Dialogs } from './Dialogs';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import { createBlankDocument } from '@core/types';
import type { StartupPreferences } from '@core/startupPreferences';

const locales = import.meta.glob<Record<string, string>>('../locales/ui/*.json', { eager: true, import: 'default' });
const dict = (lang: AppLanguage) => locales[`../locales/ui/${lang}.json`];

// The one explanation Settings shows under "What is shared?" (privatliv-dobbelttekst).
const MERGED = 'usage::On by default, effective immediately. At most once per UTC day, an ID-free active-day ping sends platform, desktop app or browser, package type, CPU architecture, version and language. Country is server-derived without IP storage. We also count active minutes, starting week, return visits, outcomes, saves, errors, window size ranges and use of features like Preview, help, AI and MCP, plus aggregated, allowlisted counts of features, file formats, workflows, F1 Help, friction and error types, and coarse workspace settings (units, theme, Preview toggle, drawing size range). This helps us prioritize development and guides. Never cookies, user or device IDs, IP addresses, drawings, filenames, search text or messages. We do not store IP addresses. Turn off anytime with one click: this immediately clears local counters and unsent reports. Previously received counts remain.';
// The shorter explanation Quick setup keeps showing.
const QUICK = 'usage::We count active minutes, starting week, return visits, outcomes, saves, errors and use of features like Preview, help, AI and MCP. We also count window size ranges, platform, package type and country. No cookies, user or device IDs, drawings or messages. We do not store IP addresses. Turning statistics off immediately clears local counters and unsent reports. Previously received counts remain.';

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

const noop = () => {};
function renderSettings(lang: AppLanguage): string {
  const props = new Proxy({
    dialog: 'units',
    doc: createBlankDocument('Settings', 'mm'),
    selectedIds: [],
    cursorWorld: { x: 0, y: 0 },
    startup: { drawing: 'sample', units: 'mm', theme: 'dark', language: lang, configured: true, welcomeConfirmed: true, hideWelcome: false } satisfies StartupPreferences,
    defaultDrawingFormat: 'dwg',
    showPreviewFeatures: false,
    hiddenRibbonTabs: [],
    commandLearningHints: true,
    updateTelemetryConsent: false,
    usageCounterEnabled: true,
    uiLang: lang,
    fileAssocStatus: null,
    fileAssocLoading: false,
    fileAssocBusy: false,
    fileAssocMessage: null,
    suppressDefaultAppPrompt: false,
  } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : typeof k === 'string' && k.startsWith('on') ? noop : undefined) });
  return renderToStaticMarkup(createElement(Dialogs, props as never));
}

/** Text paragraphs inside the "What is shared?" disclosure. */
function sharedParagraphs(html: string, lang: AppLanguage): string[] {
  const summary = lang === 'en' ? 'What is shared?' : dict(lang)['usage::What is shared?'];
  const blocks = [...html.matchAll(/<details>([\s\S]*?)<\/details>/g)].map(m => m[1]).filter(b => b.includes(`<summary>${summary}</summary>`));
  expect(blocks, lang).toHaveLength(1);
  return [...blocks[0].matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(m => m[1]);
}
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

describe('Settings shows one explanation under "What is shared?"', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it.each(SUPPORTED_APP_LANGUAGES)('shows exactly one text in %s', async lang => {
    await loadAppLanguage(lang);
    const paragraphs = sharedParagraphs(renderSettings(lang), lang);
    const merged = lang === 'en' ? MERGED.slice('usage::'.length) : dict(lang)[MERGED];
    const quick = lang === 'en' ? QUICK.slice('usage::'.length) : dict(lang)[QUICK];
    expect(paragraphs.map(decode)).toEqual([merged]);
    expect(paragraphs.join('')).not.toContain(decode(quick).slice(0, 40));
  });

  it('removes the older text from every UI language file', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      expect(dict(lang)['settings.updates.usageCounterDesc'], lang).toBeUndefined();
      expect(dict(lang)[MERGED]?.trim(), lang).toBeTruthy();
    }
  });

  // The app never sends country: the server derives it without storing the IP address, as desk2d.com says (privatliv-dobbelttekst-02).
  it.each(SUPPORTED_APP_LANGUAGES)('says the server derives country without storing the IP address in %s', async lang => {
    const COUNTRY: Record<AppLanguage, [derived: string, notSent: string]> = {
      en: ['version and language. Country is server-derived without IP storage.', 'language and country'],
      da: ['version og sprog. Land udledes af serveren uden at gemme IP-adressen.', 'sprog og land'],
      de: ['Version und Sprache. Das Land wird vom Server ermittelt, ohne die IP-Adresse zu speichern.', 'Sprache und Land'],
      es: ['versión e idioma. El país lo determina el servidor sin guardar la dirección IP.', 'idioma y país'],
      fr: ['la version et la langue. Le pays est déterminé par le serveur sans enregistrer l’adresse IP.', 'la langue et le pays'],
      it: ['versione e lingua. Il paese viene ricavato dal server senza salvare l’indirizzo IP.', 'lingua e paese'],
      nl: ['versie en taal. Het land wordt door de server bepaald zonder het IP-adres op te slaan.', 'taal en land'],
      no: ['versjon og språk. Landet utledes av serveren uten å lagre IP-adressen.', 'språk og land'],
      pl: ['wersję i język. Kraj ustala serwer bez zapisywania adresu IP.', 'język i kraj'],
      pt: ['versão e idioma. O país é determinado pelo servidor sem armazenar o endereço IP.', 'idioma e país'],
      sv: ['version och språk. Landet härleds av servern utan att IP-adressen sparas.', 'språk och land'],
      tr: ['sürümü ve dili gönderir. Ülke, IP adresi saklanmadan sunucu tarafından belirlenir.', 'dili ve ülkeyi'],
      zh: ['版本和语言）。国家/地区由服务器判定，不存储 IP 地址。', '语言和国家/地区'],
    };
    // Read what Settings actually renders, so the check does not depend on the catalog key.
    await loadAppLanguage(lang);
    const text = sharedParagraphs(renderSettings(lang), lang).map(decode).join('\n');
    expect(text, lang).toContain(COUNTRY[lang][0]);
    expect(text, lang).not.toContain(COUNTRY[lang][1]);
  });

  // Every promise of the two earlier texts must stay in the merged one (#199, Model 2A).
  it('keeps every earlier promise in English and Danish', () => {
    const en = dict('en')[MERGED];
    for (const p of ['On by default', 'effective immediately', 'At most once per UTC day', 'ID-free', 'platform', 'desktop app or browser',
      'package type', 'CPU architecture', 'version', 'language', 'Country is server-derived', 'active minutes', 'starting week', 'return visits', 'outcomes', 'saves',
      'errors', 'window size ranges', 'Preview, help, AI and MCP', 'aggregated', 'allowlisted', 'file formats', 'workflows', 'F1 Help',
      'friction and error types', 'units, theme, Preview toggle, drawing size range', 'prioritize development and guides', 'Never cookies',
      'user or device IDs', 'IP addresses', 'drawings', 'filenames', 'search text', 'messages', 'We do not store IP addresses', 'one click',
      'immediately clears local counters and unsent reports', 'Previously received counts remain']) expect(en, p).toContain(p);
    const da = dict('da')[MERGED];
    for (const p of ['Slået til som standard', 'med det samme', 'Højst én gang pr. UTC-dag', 'ID-frit', 'OS/platform', 'desktop-app eller browser',
      'pakketype', 'CPU-arkitektur', 'version', 'sprog', 'Land udledes af serveren', 'aktive minutter', 'startuge', 'tilbagevenden', 'resultater', 'gemninger',
      'fejl', 'vinduesstørrelse i intervaller', 'Preview, hjælp, AI og MCP', 'samlede, tilladte tællere', 'filformater', 'arbejdsgange', 'F1-guides',
      'friktions- og fejlkategorier', 'enheder, tema, Preview-tilstand, tegningsstørrelse', 'prioritere udvikling og vejledninger', 'Aldrig cookies',
      'bruger- eller enheds-id', 'IP-adresser', 'tegninger', 'filnavne', 'søgetekst', 'beskeder', 'Vi gemmer ikke IP-adresser', 'ét klik',
      'straks sletter lokale tællere og usendte rapporter', 'Allerede modtagne tal bevares']) expect(da, p).toContain(p);
  });
});
