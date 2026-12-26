// Cookie-free daily totals for desk2d.com, counted on the server (F-073).
//
// Each request is reduced on the spot to a few fixed words: the page, a coarse source, or the kind of click.
// The rest is never kept: no IP address, no ID, no browser details, no full referring address and no time
// finer than the UTC day. Nothing is stored in or read from the visitor's browser, and the page gets no script
// for this. Totals are kept per day in Cloudflare D1 (binding VISITS_DB). D1 always keeps a restore copy
// (Time Travel: 7 days on the Workers Free plan, 30 on Paid) that could show roughly when a total changed, never
// who visited; the privacy texts say so and it is only used to recover the database. A failure here never changes or
// delays the response: the caller hands recordCounts() to waitUntil() after the page has been answered.
//
// The privacy texts on every language page describe exactly this (data-site-count). build.mjs and
// tools/test-audit.mjs fail when the texts and this counting get out of step.


// Coarse sources. A referring address is turned into one of these words and then discarded.
export const SOURCES = Object.freeze(['youtube', 'bilibili', 'facebook', 'google', 'other', 'direct']);
// The only values the ?via= label in our own links may carry. Anything else counts as "other" and is not kept.
export const VIA_VALUES = Object.freeze(['youtube', 'bilibili', 'facebook', 'other']);
// Clicks that come from one of our own pages carry the source of that page (its ?via= label) or "site".
export const CLICK_SOURCES = Object.freeze([...VIA_VALUES, 'google', 'site', 'direct']);
// Download targets that are counted (checksum files are not a download of Desk2D).
export const COUNTED_DOWNLOADS = Object.freeze([
  'win-setup', 'win-msi', 'win-portable', 'win-store', 'macos-dmg', 'linux-appimage', 'linux-deb', 'source',
]);
export const METRICS = Object.freeze(['view', 'src', 'start', 'dl', 'dlsrc', 'go', 'bili', 'bot']);

const OWN_HOSTS = new Set(['desk2d.com', 'www.desk2d.com']);
const PAGE_RE = /^\/(?:[a-z0-9-]+\/)*$/;
const MAX_PAGE_LENGTH = 64;

const TRUE_WORDS = new Set(['', '1', 'true', 'yes', 'on']);

// Same rule as the consent script (assets/analytics.js): ?notrack, ?notrack=1/true/yes/on.
export function hasNoTrack(searchParams) {
  if (!searchParams) return false;
  for (const [k, v] of searchParams) {
    if (k.trim().toLowerCase() === 'notrack' && TRUE_WORDS.has(v.trim().toLowerCase())) return true;
  }
  return false;
}

export function viaValue(searchParams) {
  const raw = searchParams?.get('via');
  if (raw === null || raw === undefined) return null;
  const v = raw.trim().toLowerCase();
  return VIA_VALUES.includes(v) ? v : 'other';
}

function hostSource(host) {
  if (/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(host)) return 'youtube';
  if (/(^|\.)(bilibili\.com|b23\.tv)$/.test(host)) return 'bilibili';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/.test(host)) return 'facebook';
  // Google search only (www.google.com, google.de, …); Gmail, Docs and other Google sites are "other".
  if (/^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)) return 'google';
  return 'other';
}

// Reads the Referer header once and returns only a fixed word:
//   { kind: 'none' } | { kind: 'own', page, via, notrack } | { kind: 'external', source }
// The address itself is not returned, logged or kept.
export function readReferrer(request, ownHost) {
  const raw = request.headers.get('Referer');
  if (!raw) return { kind: 'none' };
  let u;
  try { u = new URL(raw); } catch { return { kind: 'external', source: 'other' }; }
  if (u.protocol === 'android-app:') return { kind: 'external', source: u.hostname === 'com.google.android.googlequicksearchbox' ? 'google' : 'other' };
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { kind: 'external', source: 'other' };
  const host = u.hostname.toLowerCase();
  if (OWN_HOSTS.has(host) || host === ownHost) {
    return { kind: 'own', page: pageKey(u.pathname), via: viaValue(u.searchParams), notrack: hasNoTrack(u.searchParams) };
  }
  return { kind: 'external', source: hostSource(host) };
}

export function pageKey(pathname) {
  const p = String(pathname || '').toLowerCase();
  return p.length <= MAX_PAGE_LENGTH && PAGE_RE.test(p) ? p : null;
}

// In-app browsers of social apps (Facebook, LinkedIn, Bilibili, …) are real visitors and do not match.
const BOT_UA_RE = /bot\b|bot\/|crawl|spider|slurp|scrap|preview|monitor|uptime|pingdom|headless|lighthouse|phantom|selenium|playwright|puppeteer|facebookexternalhit|embedly|curl|wget|python|node-fetch|undici|axios|go-http|java\/|okhttp|libwww|httpclient|powershell|postman|insomnia|scanner|validator/i;

export function isBot(request) {
  if (request.cf?.verifiedBotCategory) return true;
  const ua = request.headers.get('User-Agent') || '';
  if (!ua || !/^Mozilla\//.test(ua)) return true;
  return BOT_UA_RE.test(ua);
}

// Link prefetch, speculative prerender and preview fetches are not a visit or a click.
export function isPrefetch(request) {
  const purpose = `${request.headers.get('Sec-Purpose') || ''} ${request.headers.get('Purpose') || ''} ${request.headers.get('X-Purpose') || ''} ${request.headers.get('X-Moz') || ''}`.toLowerCase();
  return /prefetch|prerender|preview/.test(purpose);
}

// A page or link opened in the browser window is a document request. fetch(), images and frames are not.
export function isNotDocument(request) {
  const dest = request.headers.get('Sec-Fetch-Dest');
  return Boolean(dest) && dest !== 'document';
}

// Browsers label a download as "document" or "empty" (or send nothing). An image, script, frame or media
// request pointing at /dl/ from another site is not a download click.
export function isNotDownload(request) {
  const dest = request.headers.get('Sec-Fetch-Dest');
  return Boolean(dest) && dest !== 'document' && dest !== 'empty';
}

function clickSource(ref) {
  if (ref.kind === 'own') return ref.via || 'site';
  if (ref.kind === 'external') return ref.source;
  return 'direct';
}

function goSource(slug) {
  if (slug === 'bili' || slug.startsWith('bili-')) return 'bilibili';
  if (slug === 'yt' || slug.startsWith('yt-')) return 'youtube';
  if (slug === 'fb' || slug.startsWith('fb-')) return 'facebook';
  return 'other';
}
export { goSource };

// Decides what one request adds to today's totals: a list of [metric, key] pairs (empty = nothing).
// Pure: it only reads the method, the path, ?via/?notrack, the Referer, User-Agent and fetch headers, and the
// status/type/location of our own response, and returns fixed words.
export function countsFor(request, response) {
  let url;
  try { url = new URL(request.url); } catch { return []; }
  const method = String(request.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return [];
  const ref = readReferrer(request, url.hostname.toLowerCase());
  if (hasNoTrack(url.searchParams) || (ref.kind === 'own' && ref.notrack)) return [];
  if (isPrefetch(request)) return [];
  const bot = method === 'HEAD' || isBot(request);
  const status = response?.status || 0;
  const path = url.pathname;

  const go = /^\/go\/([a-z0-9-]+)\/?$/i.exec(path);
  if (go && isNotDocument(request)) return [];
  if (go) {
    const location = response?.headers?.get('Location') || '';
    // Only links that exist: an unknown slug is sent to the home page without a ?via= label. A link straight
    // into the app has no label either but still counts as an arrival through /go/. The test probe (#60) never counts.
    const slug = go[1].toLowerCase();
    if (status !== 302 || slug.startsWith('yt-test-probe') || !(/[?&]via=/.test(location) || location.startsWith('/app/'))) return [];
    if (bot) return [['bot', 'go']];
    const out = [['go', goSource(slug)]];
    if (slug === 'bili-profil') out.push(['bili', 'in']);
    return out;
  }
  const dl = /^\/dl\/([a-z0-9-]+)$/i.exec(path);
  if (!dl && isNotDocument(request)) return [];
  if (dl) {
    const target = dl[1].toLowerCase();
    if (status !== 302 || !COUNTED_DOWNLOADS.includes(target) || isNotDownload(request)) return [];
    if (bot) return [['bot', 'dl']];
    return [['dl', target], ['dlsrc', clickSource(ref)]];
  }
  if (path === '/start/' || path === '/start') {
    if (status !== 302) return [];
    if (bot) return [['bot', 'start']];
    return [['start', clickSource(ref)]];
  }
  if (/^\/v\/bilibili\/?$/i.test(path)) {
    if (status !== 302) return [];
    if (bot) return [['bot', 'bili']];
    return [['bili', 'out']];
  }
  if (path.startsWith('/api/') || path.startsWith('/v/') || path.startsWith('/app/')) return [];

  // A page of the site: our HTML answered with 200, or 304 when the browser revalidates its copy.
  const page = pageKey(path);
  if (!page || !(status === 200 || status === 304)) return [];
  if (status === 200 && !/^text\/html\b/i.test(response?.headers?.get('Content-Type') || '')) return [];
  if (bot) return [['bot', 'view']];
  const out = [['view', page]];
  if (ref.kind === 'none') out.push(['src', viaValue(url.searchParams) || 'direct']);
  else if (ref.kind === 'external') out.push(['src', ref.source]);
  return out;
}

export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

export const SCHEMA_SQL = 'CREATE TABLE IF NOT EXISTS site_counts (day TEXT NOT NULL, metric TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, metric, key)) WITHOUT ROWID';
export const UPSERT_SQL = 'INSERT INTO site_counts (day, metric, key, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, metric, key) DO UPDATE SET n = n + 1';

let schemaReady = false;

// Adds one to each pair for the given UTC day. Errors are thrown to the caller, which swallows them.
export async function recordCounts(db, day, pairs) {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function' || !pairs.length) return;
  const statements = pairs.map(([metric, key]) => db.prepare(UPSERT_SQL).bind(day, metric, key));
  if (!schemaReady) statements.unshift(db.prepare(SCHEMA_SQL));
  try {
    await db.batch(statements);
    schemaReady = true;
  } catch (err) {
    schemaReady = false; // the next request creates the table again if it went missing
    throw err;
  }
}

export function resetSchemaFlagForTests() {
  schemaReady = false;
}
