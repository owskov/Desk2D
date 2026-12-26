/**
 * sprogfiler-efter-behov-01: only English is in the main bundle. Danish is a chunk like the other 11 languages,
 * a language counts as shown only once it is loaded, a chunk that cannot be fetched (offline) reports `false`,
 * and the page tells the Service Worker which language to keep for offline use.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { languageUnavailableNotice, postLanguageToWorkers, startupLanguageUnavailableNotice, SW_CACHE_LOCALE_MESSAGE_TYPE } from './localeOffline';
import { loadAppLanguage } from './i18n';

async function freshI18n() {
  vi.resetModules();
  return import('./i18n');
}

afterEach(() => {
  vi.doUnmock('../../locales/ui/de.json');
  vi.resetModules();
});

describe('languages load on demand (sprogfiler-efter-behov-01)', () => {
  it('starts with only English; Danish loads as its own chunk and resolves true', async () => {
    const i18n = await freshI18n();
    expect(i18n.isAppLanguageLoaded('en')).toBe(true);
    expect(i18n.isAppLanguageLoaded('da')).toBe(false);
    expect(Object.keys(i18n.UI_TRANSLATIONS.da)).toHaveLength(0);
    // Until Danish is loaded nothing shows the inline Danish of a bilingual helper: no Danish/English mix.
    expect(i18n.trBi('Zoom Extents', 'Zoom til alt', 'da')).toBe('Zoom Extents');
    expect(await i18n.loadAppLanguage('da')).toBe(true);
    expect(i18n.isAppLanguageLoaded('da')).toBe(true);
    expect(i18n.trUi('Save', 'da')).toBe('Gem');
    expect(await i18n.loadAppLanguage('da')).toBe(true);
  });

  it('a language chunk that cannot be fetched resolves false and stays unloaded, so the app keeps its language', async () => {
    vi.doMock('../../locales/ui/de.json', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    const i18n = await freshI18n();
    expect(await i18n.loadAppLanguage('de')).toBe(false);
    expect(i18n.isAppLanguageLoaded('de')).toBe(false);
    expect(i18n.trUi('Save', 'de')).toBe('Save');
  });

  it('the notices name both languages in the language on screen', async () => {
    expect(await loadAppLanguage('da')).toBe(true);
    expect(languageUnavailableNotice('de', 'da')).toBe('Uden internetforbindelse kunne Desk2D ikke hente sproget tysk. Sproget forbliver dansk. Prøv igen, når du er online.');
    expect(languageUnavailableNotice('zh', 'en')).toBe('Without an internet connection Desk2D could not download Chinese. The language stays English. Try again when you are online.');
    expect(startupLanguageUnavailableNotice('da')).toBe('The language Danish is not stored for use without an internet connection yet, so Desk2D is shown in English. Reload when you are online to use it.');
  });
});

describe('postLanguageToWorkers', () => {
  const worker = (answer: { ok: boolean } | null) => {
    const posted: unknown[] = [];
    return {
      posted,
      postMessage: (data: unknown, transfer: Transferable[]) => {
        const ports = transfer as MessagePort[];
        posted.push(data);
        if (answer && ports[0]) ports[0].postMessage({ type: 'DESK2D_LOCALE_STORED', ok: answer.ok });
      },
    };
  };

  it('names the language to the active worker and to a waiting update, and reports the active answer', async () => {
    const active = worker({ ok: true });
    const waiting = worker({ ok: true });
    expect(await postLanguageToWorkers({ active, waiting, installing: null }, 'da')).toBe(true);
    expect(active.posted).toEqual([{ type: SW_CACHE_LOCALE_MESSAGE_TYPE, lang: 'da' }]);
    expect(waiting.posted).toEqual([{ type: SW_CACHE_LOCALE_MESSAGE_TYPE, lang: 'da' }]);
  });

  it('is false when the worker could not store it, or never answers', async () => {
    expect(await postLanguageToWorkers({ active: worker({ ok: false }), waiting: null, installing: null }, 'fr')).toBe(false);
    expect(await postLanguageToWorkers({ active: worker(null), waiting: null, installing: null }, 'fr', 20)).toBe(false);
    expect(await postLanguageToWorkers({ active: null, waiting: null, installing: null }, 'fr')).toBe(false);
  });
});
