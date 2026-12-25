const CACHE_PREFIX = 'free2dcad-offline-';
const SCOPE_MARKER = `${CACHE_PREFIX}scope:`;
const CACHE_VERSION = '__FREE2DCAD_SW_VERSION__';
// Stamped at Vite build time with the same build ID as the page bundle (`__DESK2D_BUILD_ID__` in vite.config.ts)
const BUILD_ID = '__DESK2D_BUILD_ID__';
// Stamped at Vite build time with every emitted `.js` & `.css` chunk under `./assets/`
const RAW_BUILD_ASSETS = '__FREE2DCAD_BUILD_ASSETS__';
const BUILD_PRECACHE_ASSETS = Array.isArray(RAW_BUILD_ASSETS) ? RAW_BUILD_ASSETS : [];
// Stamped at Vite build time with each language's own chunks (UI texts + F1 Help), e.g.
// { da: ['./assets/locale-help-da-….js', './assets/locale-ui-da-….js'], … }. English is in the main bundle.
// They are NOT all precached: this worker keeps the language in use (told by the page, or recorded by the build
// before it) and fetches another language only when the user picks it.
const RAW_LOCALE_ASSETS = '__DESK2D_LOCALE_ASSETS__';
const LOCALE_ASSETS =
  RAW_LOCALE_ASSETS && typeof RAW_LOCALE_ASSETS === 'object' && !Array.isArray(RAW_LOCALE_ASSETS) ? RAW_LOCALE_ASSETS : {};
// Cache entry (never fetched) in which each build records the language in use, so the next build stores it too.
const LANGUAGE_RECORD_PATH = './__desk2d-offline-language';
// Languages a page named while this worker was still installing.
const languagesNamedDuringInstall = new Set();

const REQUIRED_STATIC_ASSETS = [
  './wasm/libredwg-web.wasm',
];

const OPTIONAL_STATIC_ASSETS = [
  './favicon.svg',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
];

// Exact RFC / Fetch Standard JavaScript MIME essence set (rejects lookalikes like `text/notjavascript` or `application/javascript+json`)
const VALID_JS_MIMES = new Set([
  'application/javascript',
  'text/javascript',
  'application/ecmascript',
  'text/ecmascript',
  'application/x-javascript',
]);

function resolveSameOrigin(rawUrl, baseUrl) {
  try {
    const resolved = new URL(rawUrl, baseUrl);
    if (resolved.origin !== self.location.origin) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function getNormalizedScopePath(scopeUrl) {
  const p = new URL(scopeUrl).pathname;
  return p.endsWith('/') ? p : `${p}/`;
}

/**
 * Scope-qualified cache identity using `|` delimiter (never produced by `encodeURIComponent`)
 * so deployments at `/`, `/-x/`, and `/cad/` on the same origin NEVER collide or purge each other!
 */
function getScopeCacheIdentity() {
  const scopeUrl = self.registration?.scope || self.location.href;
  const scopePath = getNormalizedScopePath(scopeUrl);
  const scopePrefix = `${SCOPE_MARKER}${encodeURIComponent(scopePath)}|`;
  const cacheName = `${scopePrefix}${CACHE_VERSION}`;
  return { scopeUrl, scopePath, scopePrefix, cacheName };
}

function isFree2dCadAppShellPath(pathname, scopePath) {
  return pathname === scopePath || pathname === `${scopePath}index.html`;
}

function isFree2dCadAssetPath(pathname, scopePath) {
  if (isFree2dCadAppShellPath(pathname, scopePath)) return true;
  if (
    pathname === `${scopePath}favicon.svg` ||
    pathname === `${scopePath}manifest.webmanifest`
  ) {
    return true;
  }
  return (
    pathname.startsWith(`${scopePath}assets/`) ||
    pathname.startsWith(`${scopePath}wasm/`) ||
    pathname.startsWith(`${scopePath}icons/`)
  );
}

function getMimeEssence(res) {
  const raw = res.headers.get('content-type') || '';
  return raw.split(';')[0].trim().toLowerCase();
}

/**
 * Rebuild redirected responses as clean non-redirected Response objects so Chromium
 * never rejects a cached SW navigation or asset response with ERR_FAILED on clean-URL hosts.
 */
async function toCleanResponse(res, fallbackContentType) {
  if (!res.redirected) return res;
  const body = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  if (fallbackContentType && !headers.has('content-type')) {
    headers.set('content-type', fallbackContentType);
  }
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function extractAssetsFromHtml(html, baseUrl) {
  const required = new Set();
  const optional = new Set();
  const entryJs = new Set();

  const tagRe = /<(script|link)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const urlMatch = /\b(?:src|href)=["']([^"']+)["']/i.exec(attrs);
    if (!urlMatch) continue;
    const href = resolveSameOrigin(urlMatch[1], baseUrl);
    if (!href) continue;

    if (tag === 'script') {
      required.add(href);
      if (new URL(href).pathname.endsWith('.js')) entryJs.add(href);
    } else {
      const relMatch = /\brel=["']([^"']+)["']/i.exec(attrs);
      const rel = relMatch ? relMatch[1].toLowerCase() : '';
      const isCriticalLink =
        rel.includes('stylesheet') ||
        rel.includes('modulepreload') ||
        new URL(href).pathname.endsWith('.css');
      if (isCriticalLink) {
        required.add(href);
      } else {
        optional.add(href);
      }
    }
  }

  return {
    required: Array.from(required),
    optional: Array.from(optional),
    entryJs: Array.from(entryJs),
  };
}

function extractDynamicChunksFromJs(jsText, scriptUrl, scopeUrl) {
  const urls = new Set();
  const assetsRe = /["'](\.?\/?assets\/[A-Za-z0-9._-]+\.(?:js|css))["']/g;
  let m;
  while ((m = assetsRe.exec(jsText)) !== null) {
    const raw = m[1].startsWith('.') || m[1].startsWith('/') ? m[1] : `./${m[1]}`;
    const href = resolveSameOrigin(raw, scopeUrl);
    if (href) urls.add(href);
  }
  const relChunkRe = /["'](\.\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{6,}\.(?:js|css))["']/g;
  while ((m = relChunkRe.exec(jsText)) !== null) {
    const href = resolveSameOrigin(m[1], scriptUrl);
    if (href) urls.add(href);
  }
  return Array.from(urls);
}

async function fetchShellHtml(rootUrl, indexUrl) {
  let htmlRes = null;
  try {
    const res = await fetch(rootUrl, { cache: 'reload' });
    if (res && res.ok) htmlRes = res;
  } catch {
    // Fall back to explicit ./index.html
  }
  if (!htmlRes) {
    const res = await fetch(indexUrl, { cache: 'reload' });
    if (res && res.ok) htmlRes = res;
  }
  if (!htmlRes || !htmlRes.ok) {
    throw new Error('Free2dCad SW install aborted: unable to precache app shell HTML.');
  }
  const mime = getMimeEssence(htmlRes);
  if (mime && mime !== 'text/html') {
    throw new Error(`Free2dCad SW install aborted: unexpected shell content-type "${mime}".`);
  }
  const htmlText = await htmlRes.text();
  const cleanHeaders = new Headers({
    'content-type': htmlRes.headers.get('content-type') || 'text/html; charset=utf-8',
  });
  for (const hName of [
    'content-security-policy',
    'x-content-type-options',
    'x-frame-options',
    'referrer-policy',
    'permissions-policy',
    'cross-origin-opener-policy',
  ]) {
    const val = htmlRes.headers.get(hName);
    if (val) cleanHeaders.set(hName, val);
  }
  const cleanHtmlRes = new Response(htmlText, {
    status: 200,
    headers: cleanHeaders,
  });
  return { htmlText, cleanHtmlRes };
}

/**
 * Strictly validate required precached asset responses:
 * - `.wasm`: reject `text/html`, require exact WebAssembly magic bytes (`\0asm`), normalize MIME to `application/wasm`.
 * - `.js`: REQUIRE exact RFC JS MIME essence (rejecting lookalikes, `application/octet-stream`, `text/html`, etc.) and reject HTML bodies.
 * - `.css`: REQUIRE exact `text/css` MIME essence and reject HTML bodies.
 */
async function validateAndCleanAssetResponse(url, res, isRequired) {
  const pathname = new URL(url).pathname.toLowerCase();
  const mime = getMimeEssence(res);

  if (isRequired && pathname.endsWith('.wasm')) {
    if (mime === 'text/html') {
      throw new Error(`Free2dCad SW install aborted: WASM asset ${url} returned HTML.`);
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const hasWasmMagic =
      bytes.byteLength >= 4 &&
      bytes[0] === 0x00 &&
      bytes[1] === 0x61 &&
      bytes[2] === 0x73 &&
      bytes[3] === 0x6d;
    if (!hasWasmMagic) {
      throw new Error(`Free2dCad SW install aborted: WASM asset ${url} failed magic header check.`);
    }
    const headers = new Headers(res.headers);
    if (!mime || mime === 'application/octet-stream') {
      headers.set('content-type', 'application/wasm');
    }
    return new Response(buf, { status: 200, headers });
  }

  if (isRequired && pathname.endsWith('.js')) {
    if (!VALID_JS_MIMES.has(mime)) {
      throw new Error(`Free2dCad SW install aborted: JS asset ${url} has invalid MIME "${mime}".`);
    }
    const text = await res.text();
    const trimmed = text.trimStart().toLowerCase();
    if (trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')) {
      throw new Error(`Free2dCad SW install aborted: JS asset ${url} body is HTML fallback.`);
    }
    return new Response(text, { status: 200, headers: new Headers(res.headers) });
  }

  if (isRequired && pathname.endsWith('.css')) {
    if (mime !== 'text/css') {
      throw new Error(`Free2dCad SW install aborted: CSS asset ${url} has invalid MIME "${mime}".`);
    }
    const text = await res.text();
    const trimmed = text.trimStart().toLowerCase();
    if (trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')) {
      throw new Error(`Free2dCad SW install aborted: CSS asset ${url} body is HTML fallback.`);
    }
    return new Response(text, { status: 200, headers: new Headers(res.headers) });
  }

  return toCleanResponse(res);
}

function localeUrls(lang, scopeUrl) {
  const list = Object.prototype.hasOwnProperty.call(LOCALE_ASSETS, lang) && Array.isArray(LOCALE_ASSETS[lang]) ? LOCALE_ASSETS[lang] : [];
  return list.map((rel) => resolveSameOrigin(rel, scopeUrl)).filter(Boolean);
}

function isKnownLanguage(lang) {
  return lang === 'en' || Object.prototype.hasOwnProperty.call(LOCALE_ASSETS, lang);
}

/** True for one of THIS build's language chunks (`canonicalUrl` without query). */
function isOwnLocaleAsset(canonicalUrl, scopeUrl) {
  return Object.keys(LOCALE_ASSETS).some((lang) => localeUrls(lang, scopeUrl).includes(canonicalUrl));
}

async function readLanguageRecord(cache, scopeUrl) {
  try {
    const res = await cache.match(new URL(LANGUAGE_RECORD_PATH, scopeUrl).href);
    if (!res) return null;
    const data = await res.json();
    return Array.isArray(data?.languages) ? data.languages.filter((l) => typeof l === 'string') : null;
  } catch {
    return null;
  }
}

async function writeLanguageRecord(cache, scopeUrl, languages) {
  await cache.put(
    new URL(LANGUAGE_RECORD_PATH, scopeUrl).href,
    new Response(JSON.stringify({ languages }), { headers: { 'content-type': 'application/json' } }),
  );
}

/**
 * The languages a new build must store before it may take over: the one a page named during this install, else
 * the one the previous build recorded. A previous build without a record (beta.38 and older stored every language)
 * gives no answer, so this build stores every language once; the page names its language right after the reload.
 */
async function languagesForInstall(scopePrefix, cacheName, scopeUrl) {
  const keys = await caches.keys();
  const prior = keys.filter((k) => k !== cacheName && k.startsWith(scopePrefix));
  let recorded = null;
  for (const key of prior) {
    const rec = await readLanguageRecord(await caches.open(key), scopeUrl);
    if (rec) recorded = [...(recorded || []), ...rec];
  }
  const named = Array.from(languagesNamedDuringInstall);
  const known = named.length > 0 ? named.slice(-1) : recorded ? Array.from(new Set(recorded)) : null;
  const store = known ?? (prior.length > 0 ? Object.keys(LOCALE_ASSETS) : []);
  return { store: store.filter(isKnownLanguage), record: known ? known.filter(isKnownLanguage) : null };
}

async function precacheAppShell() {
  const { scopeUrl, cacheName } = getScopeCacheIdentity();
  const cache = await caches.open(cacheName);
  const indexUrl = new URL('./index.html', scopeUrl).href;
  const rootUrl = new URL('./', scopeUrl).href;

  try {
    // 1. Fetch & store clean non-redirected app shell HTML (fail-fast if unavailable!)
    const { htmlText, cleanHtmlRes } = await fetchShellHtml(rootUrl, indexUrl);
    const { required: htmlRequired, optional: htmlOptional, entryJs } = extractAssetsFromHtml(htmlText, scopeUrl);
    if (entryJs.length === 0) {
      throw new Error('Free2dCad SW install aborted: no entry script found in app shell HTML.');
    }

    // Verify fetched shell belongs to THIS stamped build (prevents mixed-build install during rolling deploys!)
    if (BUILD_PRECACHE_ASSETS.length > 0) {
      const stampedAssetUrls = new Set(
        BUILD_PRECACHE_ASSETS.map((rel) => resolveSameOrigin(rel, scopeUrl)).filter(Boolean),
      );
      for (const reqUrl of htmlRequired) {
        if (!stampedAssetUrls.has(reqUrl)) {
          throw new Error(
            `Free2dCad SW install aborted: shell HTML references "${reqUrl}" which is not in this worker's stamped build manifest.`,
          );
        }
      }
    }

    await cache.put(indexUrl, cleanHtmlRes.clone());
    await cache.put(rootUrl, cleanHtmlRes.clone());

    const requiredSet = new Set(htmlRequired);
    for (const rel of [...REQUIRED_STATIC_ASSETS, ...BUILD_PRECACHE_ASSETS]) {
      const u = resolveSameOrigin(rel, scopeUrl);
      if (u) requiredSet.add(u);
    }

    const optionalSet = new Set(htmlOptional);
    for (const rel of OPTIONAL_STATIC_ASSETS) {
      const u = resolveSameOrigin(rel, scopeUrl);
      if (u && !requiredSet.has(u)) optionalSet.add(u);
    }

    const fetched = new Set();
    const fetchAndCache = async (url, isRequired) => {
      if (fetched.has(url)) return null;
      fetched.add(url);
      let res;
      try {
        res = await fetch(url, { cache: 'reload' });
      } catch (err) {
        if (isRequired) {
          throw new Error(`Free2dCad SW install aborted: failed to fetch required asset ${url}: ${err?.message || err}`);
        }
        return null;
      }
      if (!res || !res.ok) {
        if (isRequired) {
          throw new Error(`Free2dCad SW install aborted: required asset ${url} returned HTTP ${res ? res.status : 'error'}`);
        }
        return null;
      }
      const cleanRes = await validateAndCleanAssetResponse(url, res, isRequired);
      await cache.put(url, cleanRes.clone());
      return cleanRes;
    };

    // 2. Cache ALL required entry assets + build-manifest chunks + DWG WASM (fail-fast on any failure)
    const dynamicChunks = new Set();
    await Promise.all(
      Array.from(requiredSet).map(async (url) => {
        const res = await fetchAndCache(url, true);
        if (BUILD_PRECACHE_ASSETS.length === 0 && res && entryJs.includes(url)) {
          const jsText = await res.text();
          for (const chunkUrl of extractDynamicChunksFromJs(jsText, url, scopeUrl)) {
            if (!requiredSet.has(chunkUrl)) dynamicChunks.add(chunkUrl);
          }
        }
      }),
    );

    // 3. Cache any discovered fallback dynamic chunks as required
    await Promise.all(Array.from(dynamicChunks).map((url) => fetchAndCache(url, true)));

    // 4. Cache optional icons/manifest best-effort
    await Promise.all(Array.from(optionalSet).map((url) => fetchAndCache(url, false)));

    // 5. The language in use (UI + F1 Help) is required too: an update never takes over without it, so the app
    //    still opens in the user's language offline right after the update.
    const { store, record } = await languagesForInstall(getScopeCacheIdentity().scopePrefix, cacheName, scopeUrl);
    await Promise.all(store.flatMap((lang) => localeUrls(lang, scopeUrl)).map((url) => fetchAndCache(url, true)));
    if (record) await writeLanguageRecord(cache, scopeUrl, record);
  } catch (err) {
    // Clean up any partial cache entries so a failed install leaves ZERO half-baked cache behind!
    await caches.delete(cacheName).catch(() => undefined);
    throw err;
  }
}

async function shouldSkipWaitingOnInstall() {
  // 1. First install (no existing active worker) -> activate immediately.
  if (!self.registration || !self.registration.active) {
    return true;
  }
  // 2. If no window clients are currently open in this scope, activating immediately is safe.
  try {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length === 0) return true;
  } catch {
    // Fall through to cache check
  }
  // 3. Legacy v1/v2/v3 workers had no client-side DESK2D_SKIP_WAITING handshake, so returning
  //    visitors on older beta builds would stay stuck across refreshes unless promoted once.
  try {
    const { scopePrefix, cacheName } = getScopeCacheIdentity();
    const keys = await caches.keys();
    const priorScopeCaches = keys.filter((k) => k !== cacheName && k.startsWith(scopePrefix));
    const hasOnlyLegacyPriorCaches =
      priorScopeCaches.length > 0 &&
      priorScopeCaches.every((k) => !k.slice(scopePrefix.length).startsWith('v4-'));
    if (hasOnlyLegacyPriorCaches) return true;
  } catch {
    // Ignore cache enumeration failures
  }
  return false;
}

/** Store `lang`'s chunks in this build's cache and record it as the language in use. True when all are stored. */
async function storeLanguage(lang) {
  const { scopeUrl, cacheName } = getScopeCacheIdentity();
  const cache = await caches.open(cacheName);
  await writeLanguageRecord(cache, scopeUrl, [lang]);
  let ok = true;
  for (const url of localeUrls(lang, scopeUrl)) {
    if (await cache.match(url)) continue;
    try {
      const res = await fetch(url);
      if (!res || !res.ok) {
        ok = false;
        continue;
      }
      await cache.put(url, (await validateAndCleanAssetResponse(url, res, true)).clone());
    } catch {
      ok = false;
    }
  }
  return ok;
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'DESK2D_SKIP_WAITING') {
    self.skipWaiting();
  }
  // A page names the language in use: keep it (UI + F1 Help) for use without an internet connection.
  if (event.data && event.data.type === 'DESK2D_CACHE_LOCALE') {
    const lang = typeof event.data.lang === 'string' ? event.data.lang : '';
    const port = event.ports && event.ports[0];
    const answer = (ok) => {
      try {
        port?.postMessage({ type: 'DESK2D_LOCALE_STORED', lang, ok });
      } catch {
        // The page is gone
      }
    };
    if (!isKnownLanguage(lang)) {
      answer(false);
      return;
    }
    // Read only by `install` (step 5), so a language named while this worker installs is the one it stores.
    languagesNamedDuringInstall.delete(lang);
    languagesNamedDuringInstall.add(lang);
    event.waitUntil(storeLanguage(lang).then(answer, () => answer(false)));
  }
  // A page asks which build this worker belongs to (client line in feedback reports). Fixed fields only.
  if (event.data && event.data.type === 'DESK2D_GET_BUILD_ID' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ type: 'DESK2D_BUILD_ID', buildId: BUILD_ID, cacheVersion: CACHE_VERSION });
  }
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheAppShell().then(async () => {
      // Activate immediately on first install, zero-window updates, or upgrades from legacy workers.
      // For v4+ updates with open tabs, wait gracefully until the client requests DESK2D_SKIP_WAITING
      // so open tabs' unsaved CAD work & lazy DWG chunks remain intact until safe reload.
      if (await shouldSkipWaitingOnInstall()) {
        return self.skipWaiting();
      }
      return undefined;
    }),
  );
});

self.addEventListener('activate', (event) => {
  const { scopePath, scopePrefix, cacheName } = getScopeCacheIdentity();
  // ONLY remove older Free2dCad caches belonging to THIS exact scope (plus legacy unscoped caches when at root `/`) —
  // NEVER delete caches belonging to other apps OR sibling subpath Free2dCad deployments on the same origin!
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => {
              if (k === cacheName) return false;
              if (k.startsWith(scopePrefix)) return true;
              // Clean legacy unscoped `free2dcad-offline-v*` caches ONLY at root `/`
              // (preserving pre-delimiter `free2dcad-offline-%*` caches that may belong to sibling subpaths)
              if (
                scopePath === '/' &&
                k.startsWith(CACHE_PREFIX) &&
                !k.startsWith(SCOPE_MARKER) &&
                !k.startsWith(`${CACHE_PREFIX}%`)
              ) {
                return true;
              }
              return false;
            })
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const { scopeUrl, scopePath, scopePrefix, cacheName } = getScopeCacheIdentity();
  const indexUrl = new URL('./index.html', scopeUrl).href;
  const rootUrl = new URL('./', scopeUrl).href;

  if (req.mode === 'navigate') {
    // ONLY intercept Free2dCad's own app shell paths — never hijack sibling apps on the same origin!
    if (!isFree2dCadAppShellPath(url.pathname, scopePath)) return;
    // Serve this active worker's verified, immutable cached app shell FIRST so every tab controlled
    // by this worker stays 100% consistent with its precached lazy chunks & WASM even while a newer
    // worker is installed and waiting. The browser still checks sw.js for updates on navigation and
    // activates the waiting worker as soon as existing controlled tabs close.
    event.respondWith(
      caches.open(cacheName).then(async (cache) => {
        const cached = (await cache.match(indexUrl)) || (await cache.match(rootUrl));
        if (cached) return cached;
        try {
          return await fetch(req);
        } catch {
          return Response.error();
        }
      }),
    );
    return;
  }

  // The CJK PDF font (~3 MB) and the SPELL English dictionary (~253 KB) are NOT precached: they are fetched
  // from this origin the first time PDF CJK export or SPELL is opened, then kept in THIS build's cache. A new
  // worker version uses a new cache, and `activate` deletes the old one, so no stale asset is left behind.
  if (url.pathname.startsWith(`${scopePath}fonts/`) || url.pathname.startsWith(`${scopePath}dictionaries/`)) {
    const assetKey = `${url.origin}${url.pathname}${url.search}`;
    event.respondWith(
      caches.open(cacheName).then(async (cache) => {
        const cached = await cache.match(assetKey);
        if (cached && req.cache !== 'reload') return cached;
        try {
          const res = await fetch(req);
          if (res && res.ok && res.type === 'basic') await cache.put(assetKey, res.clone());
          return res;
        } catch {
          return cached || Response.error();
        }
      }),
    );
    return;
  }

  // ONLY intercept Free2dCad's own static/chunk/wasm assets — leave sibling app routes & APIs untouched!
  if (!isFree2dCadAssetPath(url.pathname, scopePath)) return;

  const canonicalUrl = `${url.origin}${url.pathname}`;
  event.respondWith(
    caches.open(cacheName).then(async (cache) => {
      const cached =
        (await cache.match(req)) ||
        (await cache.match(url.href)) ||
        (await cache.match(canonicalUrl));
      if (cached) return cached;
      // Cache misses pass straight to network WITHOUT mutating the active build's immutable precache —
      // except this build's own language chunks: a language the user picks is kept for offline use.
      try {
        const res = await fetch(req);
        if (res && res.ok && res.type === 'basic' && VALID_JS_MIMES.has(getMimeEssence(res)) && isOwnLocaleAsset(canonicalUrl, scopeUrl)) {
          await cache.put(canonicalUrl, res.clone()).catch(() => undefined);
        }
        return res;
      } catch {
        // Offline defense-in-depth: if a newer build's waiting cache exists for THIS exact scope
        // (never sibling scopes or other apps), serve its verified precached chunk offline.
        const keys = await caches.keys();
        for (const key of keys) {
          if (key === cacheName || !key.startsWith(scopePrefix)) continue;
          const siblingCache = await caches.open(key);
          const siblingHit =
            (await siblingCache.match(req)) ||
            (await siblingCache.match(url.href)) ||
            (await siblingCache.match(canonicalUrl));
          if (siblingHit) return siblingHit;
        }
        return Response.error();
      }
    }),
  );
});
