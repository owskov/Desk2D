/**
 * Languages for use without an internet connection (web app and PWA).
 *
 * Only English is in the main bundle; every other language is a chunk of its own (`assets/locale-ui-<lang>-*.js` and
 * its F1 Help `assets/locale-help-<lang>-*.js`). The Service Worker does not store all 13 languages any more. The
 * page tells it which language is in use, and it keeps that language (UI and Help) in the cache of its build, so the
 * app opens offline in that language, also right after the very first visit. A new worker stores the same language
 * before it can take over (`public/sw.js`), so an update never leaves the user with a version lacking its language.
 * The desktop app and the portable ZIP load the chunks from local files, so all 13 languages work offline there.
 */
import { APP_LANGUAGES, trFmt, trUi, type AppLanguage } from './i18n';

/** Message to the Service Worker: keep this language's chunks in your cache and remember it for the next build. */
export const SW_CACHE_LOCALE_MESSAGE_TYPE = 'DESK2D_CACHE_LOCALE';
/** The worker's answer on the message port: whether the language's chunks are now in its cache. */
export const SW_LOCALE_STORED_MESSAGE_TYPE = 'DESK2D_LOCALE_STORED';

const STORE_ANSWER_TIMEOUT_MS = 30_000;

function languageName(lang: AppLanguage, inLang: AppLanguage): string {
  // The catalog names languages by their English name ("tekstfejl::Danish"); Simplified Chinese is "Chinese" there.
  const english = lang === 'zh' ? 'Chinese' : APP_LANGUAGES.find((l) => l.code === lang)?.englishName ?? lang;
  return trUi(english, inLang, 'tekstfejl');
}

/** Shown in the current language when the user picks a language that cannot be fetched now (offline, never stored). */
export function languageUnavailableNotice(target: AppLanguage, current: AppLanguage): string {
  return trFmt(
    'Without an internet connection Desk2D could not download {language}. The language stays {current}. Try again when you are online.',
    { language: languageName(target, current), current: languageName(current, current) },
    current,
  );
}

/** Shown (in English) when the chosen language could not be fetched at start, so the window is in English. */
export function startupLanguageUnavailableNotice(chosen: AppLanguage): string {
  return trFmt(
    'The language {language} is not stored for use without an internet connection yet, so Desk2D is shown in English. Reload when you are online to use it.',
    { language: languageName(chosen, 'en') },
    'en',
  );
}

interface WorkerLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
}
interface RegistrationLike {
  active: WorkerLike | null;
  waiting: WorkerLike | null;
  installing: WorkerLike | null;
}

/**
 * Tell every worker of the registration (active, and a waiting or installing update) which language is in use.
 * Resolves with the active worker's answer: true once the language is in its cache (false offline or on timeout).
 */
export function postLanguageToWorkers(reg: RegistrationLike, lang: AppLanguage, timeoutMs = STORE_ANSWER_TIMEOUT_MS): Promise<boolean> {
  const ask = (worker: WorkerLike | null): Promise<boolean> => {
    if (!worker || typeof MessageChannel === 'undefined') return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        channel.port1.close();
        resolve(false);
      }, timeoutMs);
      channel.port1.onmessage = (event: MessageEvent) => {
        clearTimeout(timer);
        channel.port1.close();
        const data = event.data as { type?: unknown; ok?: unknown } | null;
        resolve(Boolean(data && data.type === SW_LOCALE_STORED_MESSAGE_TYPE && data.ok === true));
      };
      try {
        worker.postMessage({ type: SW_CACHE_LOCALE_MESSAGE_TYPE, lang }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        channel.port1.close();
        resolve(false);
      }
    });
  };
  const seen = new Set<WorkerLike>();
  const others = [reg.waiting, reg.installing].filter((w): w is WorkerLike => !!w && w !== reg.active);
  for (const worker of others) {
    if (seen.has(worker)) continue;
    seen.add(worker);
    void ask(worker);
  }
  return ask(reg.active);
}

/**
 * Web app only: once a Service Worker is active, have it keep `lang` for offline use. A no-op in development, in the
 * desktop app (no Service Worker) and where registration failed (the promise then simply never settles).
 */
export function rememberLanguageForOffline(lang: AppLanguage): Promise<boolean> {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return Promise.resolve(false);
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return Promise.resolve(false);
  return navigator.serviceWorker.ready.then((reg) => postLanguageToWorkers(reg, lang)).catch(() => false);
}
