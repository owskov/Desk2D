#!/usr/bin/env node
// Tests for the cookie-free daily totals (lib/site-count.js, functions/_middleware.js, functions/start/).
// Hundreds of synthetic visits with fake IP addresses, browsers, cookies, referring addresses and Cloudflare
// location data go through the real middleware into a stand-in for D1. The test then reads back everything that
// would have been stored and proves that none of those details is in it: only the UTC day and fixed words.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  CLICK_SOURCES, COUNTED_DOWNLOADS, METRICS, SOURCES, VIA_VALUES, countsFor, resetSchemaFlagForTests, utcDay,
} from '../lib/site-count.js';
import { PAGE_HEADERS } from '../lib/page-headers.js';
import { countInBackground, onRequest as middleware, withPageHeaders } from '../functions/_middleware.js';
import { onRequest as startRequest, startLocation } from '../functions/start/index.js';
import { onRequest as goRequest } from '../functions/go/[slug].js';
import { onRequest as dlRequest } from '../functions/dl/[target].js';
import { onRequest as vRequest } from '../functions/v/[slug].js';
import { onRequestPost as trackPost } from '../functions/api/track.js';
import { createFakeD1 } from './fake-d1.mjs';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const FB_APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.40.107;FBBV/680000000]';
const BILI_APP = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 BiliApp/8020000';
const BROWSERS = [CHROME, SAFARI_IOS, FIREFOX, FB_APP, BILI_APP];
const BOTS = ['Googlebot/2.1 (+http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'curl/8.9.1', 'node', 'python-requests/2.32', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
  'facebookexternalhit/1.1', '', 'Mozilla/5.0 (compatible; Discordbot/2.0)'];

const html = (headers = {}) => new Response('<!doctype html><title>x</title>', {
  status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'", ...headers },
});
const req = (path, { ua = CHROME, ref, method = 'GET', headers = {}, cf } = {}) => {
  const r = new Request(`https://desk2d.com${path}`, {
    method, headers: { 'User-Agent': ua, 'Sec-Fetch-Dest': 'document', ...(ref ? { Referer: ref } : {}), ...headers },
  });
  if (cf) Object.defineProperty(r, 'cf', { value: cf });
  return r;
};
const counts = (path, opts = {}, response = html()) => countsFor(req(path, opts), response);

// Runs a request through the real middleware with the function (or static page) behind it.
async function visit(db, path, opts = {}) {
  const request = req(path, opts);
  const pending = [];
  const url = new URL(request.url);
  let next = async () => html();
  const go = /^\/go\/([^/]+)$/.exec(url.pathname);
  const dl = /^\/dl\/([^/]+)$/.exec(url.pathname);
  const v = /^\/v\/([^/]+)$/.exec(url.pathname);
  if (go) next = async () => goRequest({ request, params: { slug: go[1] } });
  else if (dl) next = async () => dlRequest({ request, params: { target: dl[1] } });
  else if (v) next = async () => vRequest({ request, params: { slug: v[1] } });
  else if (url.pathname === '/start/') next = async () => startRequest({ request });
  const res = await middleware({ request, env: { VISITS_DB: db }, next, waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return res;
}

// 1) Classification: page, source, clicks, bots, notrack, prefetch
{
  assert.deepEqual(counts('/'), [['view', '/'], ['src', 'direct']]);
  assert.deepEqual(counts('/da/', { ref: 'https://www.youtube.com/' }), [['view', '/da/'], ['src', 'youtube']]);
  assert.deepEqual(counts('/', { ref: 'https://m.youtube.com/watch?v=abc123&t=4' }), [['view', '/'], ['src', 'youtube']]);
  assert.deepEqual(counts('/zh/', { ref: 'https://www.bilibili.com/video/BV1xx411c7mD' }), [['view', '/zh/'], ['src', 'bilibili']]);
  assert.deepEqual(counts('/zh/', { ref: 'https://b23.tv/' }), [['view', '/zh/'], ['src', 'bilibili']]);
  assert.deepEqual(counts('/da/', { ref: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fdesk2d.com' }), [['view', '/da/'], ['src', 'facebook']]);
  assert.deepEqual(counts('/', { ref: 'https://www.google.dk/' }), [['view', '/'], ['src', 'google']]);
  assert.deepEqual(counts('/', { ref: 'https://www.google.co.uk/' }), [['view', '/'], ['src', 'google']]);
  assert.deepEqual(counts('/', { ref: 'android-app://com.google.android.googlequicksearchbox/' }), [['view', '/'], ['src', 'google']]);
  assert.deepEqual(counts('/', { ref: 'https://www.bing.com/search?q=desk2d' }), [['view', '/'], ['src', 'other']]);
  assert.deepEqual(counts('/', { ref: 'https://evil-youtube.com.example/' }), [['view', '/'], ['src', 'other']]);
  assert.deepEqual(counts('/', { ref: 'not a url' }), [['view', '/'], ['src', 'other']]);
  // Our own pages: a page view, but no new source
  assert.deepEqual(counts('/da/', { ref: 'https://desk2d.com/' }), [['view', '/da/']]);
  assert.deepEqual(counts('/features/', { ref: 'https://www.desk2d.com/?via=youtube' }), [['view', '/features/']]);
  // The ?via= label from our links (no referring address after /go/)
  for (const via of VIA_VALUES) assert.deepEqual(counts(`/?via=${via}`), [['view', '/'], ['src', via]]);
  assert.deepEqual(counts('/?via=YouTube'), [['view', '/'], ['src', 'youtube']]);
  assert.deepEqual(counts('/?via=tiktok'), [['view', '/'], ['src', 'other']], 'an unknown label is "other" and is not kept');
  assert.deepEqual(counts('/?via=a1b2c3d4e5'), [['view', '/'], ['src', 'other']]);
  // A real referring site wins over a copied label
  assert.deepEqual(counts('/?via=youtube', { ref: 'https://www.facebook.com/' }), [['view', '/'], ['src', 'facebook']]);
  // Not counted at all: ?notrack=1 (also on the page the click came from), prefetch, non-document fetches
  for (const q of ['?notrack=1', '?notrack', '?NoTrack=true', '?via=youtube&notrack=yes']) assert.deepEqual(counts(`/${q}`), [], q);
  assert.notDeepEqual(counts('/?notrack=0'), []);
  assert.deepEqual(counts('/da/', { ref: 'https://desk2d.com/?notrack=1' }), []);
  assert.deepEqual(counts('/start/', { ref: 'https://desk2d.com/da/?notrack=1' }, new Response(null, { status: 302, headers: { Location: '/app/' } })), []);
  assert.deepEqual(counts('/', { headers: { 'Sec-Purpose': 'prefetch' } }), []);
  assert.deepEqual(counts('/', { headers: { 'Sec-Purpose': 'prefetch;prerender' } }), []);
  assert.deepEqual(counts('/', { headers: { Purpose: 'prefetch' } }), []);
  assert.deepEqual(counts('/', { headers: { 'Sec-Fetch-Dest': 'empty' } }), []);
  assert.deepEqual(counts('/', { headers: { 'Sec-Fetch-Dest': 'iframe' } }), []);
  // Robots are counted for themselves only, with no page or source
  for (const ua of BOTS) assert.deepEqual(counts('/da/', { ua, ref: 'https://www.youtube.com/' }), [['bot', 'view']], ua || '(no User-Agent)');
  assert.deepEqual(counts('/', { cf: { verifiedBotCategory: 'Search Engine Crawler' } }), [['bot', 'view']]);
  assert.deepEqual(counts('/', { method: 'HEAD' }), [['bot', 'view']]);
  // Social in-app browsers are people
  assert.deepEqual(counts('/da/', { ua: FB_APP }), [['view', '/da/'], ['src', 'direct']]);
  assert.deepEqual(counts('/zh/', { ua: BILI_APP }), [['view', '/zh/'], ['src', 'direct']]);
  // Revalidated pages (304) count; errors, non-HTML and the app do not
  assert.deepEqual(counts('/', {}, new Response(null, { status: 304 })), [['view', '/'], ['src', 'direct']]);
  assert.deepEqual(counts('/', {}, new Response('x', { status: 500, headers: { 'Content-Type': 'text/html' } })), []);
  assert.deepEqual(counts('/', {}, new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })), []);
  assert.deepEqual(counts('/app/'), []);
  assert.deepEqual(counts('/app/assets/index-abc.js'), []);
  assert.deepEqual(counts('/api/track', { method: 'POST' }), []);
  assert.deepEqual(counts('/does-not-exist.php'), []);
  assert.deepEqual(counts(`/${'a'.repeat(80)}/`), []);
}

// 2) Clicks and links: /start/, /dl/, /go/, /v/bilibili
{
  const r302 = (location) => new Response(null, { status: 302, headers: { Location: location } });
  assert.deepEqual(counts('/start/', { ref: 'https://desk2d.com/da/?via=facebook' }, r302('/app/')), [['start', 'facebook']]);
  assert.deepEqual(counts('/start/', { ref: 'https://desk2d.com/da/' }, r302('/app/')), [['start', 'site']]);
  assert.deepEqual(counts('/start/', { ref: 'https://www.youtube.com/' }, r302('/app/')), [['start', 'youtube']]);
  assert.deepEqual(counts('/start/', {}, r302('/app/')), [['start', 'direct']]);
  assert.deepEqual(counts('/start/', { ua: 'curl/8' }, r302('/app/')), [['bot', 'start']]);
  assert.deepEqual(counts('/start/', { headers: { 'Sec-Purpose': 'prefetch' } }, r302('/app/')), [], 'a prefetched link is not a click');
  assert.deepEqual(counts('/dl/win-setup', { ref: 'https://desk2d.com/?via=youtube', headers: { 'Sec-Fetch-Dest': 'empty' } }, r302('https://github.com/x')), [['dl', 'win-setup'], ['dlsrc', 'youtube']]);
  assert.deepEqual(counts('/dl/win-setup-sha256', {}, r302('https://github.com/x')), [], 'checksum files are not downloads');
  assert.deepEqual(counts('/dl/nope', {}, new Response('x', { status: 404 })), []);
  assert.deepEqual(counts('/go/yt-tour', {}, r302('/?via=youtube')), [['go', 'youtube']]);
  assert.deepEqual(counts('/go/bili-profil', {}, r302('/zh/?via=bilibili')), [['go', 'bilibili'], ['bili', 'in']]);
  assert.deepEqual(counts('/go/yt-app', {}, r302('/app/')), [['go', 'youtube']]);
  assert.deepEqual(counts('/go/unknown-thing', {}, r302('/')), [], 'unknown links are not counted');
  assert.deepEqual(counts('/go/yt-test-probe', {}, r302('/')), [], 'the test probe (#60) is never counted');
  assert.deepEqual(counts('/go/yt-tour', { ua: 'Googlebot/2.1' }, r302('/?via=youtube')), [['bot', 'go']]);
  assert.deepEqual(counts('/v/bilibili', { ref: 'https://desk2d.com/zh/' }, r302('https://space.bilibili.com/3747599385365764')), [['bili', 'out']]);
  assert.deepEqual(counts('/v/tour', {}, r302('https://www.youtube.com/watch?v=x')), []);
  for (const t of COUNTED_DOWNLOADS) assert.match(t, /^[a-z0-9-]+$/);
  // A /dl/ address used as an image, script, frame or media file on another site is not a download click
  for (const dest of ['image', 'script', 'style', 'iframe', 'video', 'audio', 'object', 'embed', 'font']) {
    assert.deepEqual(counts('/dl/win-setup', { headers: { 'Sec-Fetch-Dest': dest } }, r302('https://github.com/x')), [], `Sec-Fetch-Dest ${dest}`);
  }
  assert.deepEqual(counts('/dl/win-setup', { headers: { 'Sec-Fetch-Dest': 'document' } }, r302('https://github.com/x')), [['dl', 'win-setup'], ['dlsrc', 'direct']]);
  // The test probe and unknown links land with ?notrack=1 when asked, so the landing page is not counted either
  const probeLanding = goRequest({ request: req('/go/yt-test-probe'), params: { slug: 'yt-test-probe' } }).headers.get('Location');
  assert.equal(probeLanding, '/?notrack=1');
  assert.deepEqual(counts(probeLanding), [], 'the probe never adds a page view');
  const unknownLanding = goRequest({ request: req('/go/typo?notrack=1'), params: { slug: 'typo' } }).headers.get('Location');
  assert.deepEqual(counts(unknownLanding), [], 'an unknown link keeps ?notrack=1');
}

// 2a) Google means Google search; Gmail, Docs and other Google sites are "other"
{
  for (const [ref, src] of [['https://www.google.com/', 'google'], ['https://www.google.de/', 'google'], ['https://google.co.uk/', 'google'],
    ['https://mail.google.com/mail/u/0/', 'other'], ['https://docs.google.com/document/d/x', 'other'],
    ['android-app://com.google.android.googlequicksearchbox/', 'google'], ['android-app://com.google.android.gm/', 'other']]) {
    assert.deepEqual(counts('/', { ref }), [['view', '/'], ['src', src]], ref);
  }
}

// 3) /start/ always sends the visitor to our own /app/, keeps the query, is never cached or indexed
{
  const call = (path, method = 'GET') => startRequest({ request: new Request(`https://desk2d.com${path}`, { method }) });
  for (const method of ['GET', 'HEAD']) {
    const res = call('/start/', method);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), '/app/');
    assert.match(res.headers.get('Cache-Control'), /no-store/);
    assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store');
    assert.match(res.headers.get('X-Robots-Tag'), /noindex/);
    assert.equal(res.headers.get('Set-Cookie'), null);
  }
  assert.equal(call('/start/?notrack=1').headers.get('Location'), '/app/?notrack=1');
  assert.equal(call('/start/?open=sample&notrack=1').headers.get('Location'), '/app/?open=sample&notrack=1');
  for (const evil of ['/start/?//evil.example', '/start/?next=https://evil.example/', '/start//evil.example', '/start/%2F%2Fevil.example']) {
    const loc = call(evil).headers.get('Location');
    assert.ok(loc.startsWith('/app/') && !loc.startsWith('/app//'), `${evil} -> ${loc} must stay on /app/`);
  }
  assert.equal(startLocation(`https://desk2d.com/start/?${'x'.repeat(600)}`), '/app/', 'an overlong query is dropped');
  assert.equal(startLocation(`https://desk2d.com/start/?notrack=1&${'x'.repeat(600)}`), '/app/?notrack=1', 'but notrack is kept');
  assert.equal(call('/start/', 'POST').status, 405);
}

// 4) Hundreds of visits with fake personal details: none of it is stored
{
  resetSchemaFlagForTests();
  const db = createFakeD1();
  const secrets = [];
  const secret = (prefix) => { const s = `${prefix}${Math.random().toString(36).slice(2, 10)}`; secrets.push(s); return s; };
  const pages = ['/', '/da/', '/zh/', '/de/', '/tr/', '/cookies/', '/da/cookies/', '/features/'];
  let n = 0;
  for (let i = 0; i < 400; i++) {
    const ip = `203.0.113.${i % 250}`; // TEST-NET-3 documentation addresses
    const ip6 = `2001:db8::${i.toString(16)}`;
    secrets.push(ip, ip6);
    const refs = [
      `https://www.youtube.com/watch?v=${secret('vid')}&si=${secret('si')}`,
      `https://www.google.com/search?q=${secret('query')}`,
      `https://www.facebook.com/groups/${secret('group')}/posts/${secret('post')}`,
      `https://forum.example/thread/${secret('thread')}`,
      `https://desk2d.com/?via=youtube&ref=${secret('own')}`,
      undefined,
    ];
    const ua = i % 9 === 0 ? `${BOTS[i % BOTS.length]} ${secret('botua')}` : `${BROWSERS[i % BROWSERS.length]} ${secret('ua')}`;
    const path = i % 7 === 0 ? `/go/yt-tour?id=${secret('id')}` : i % 11 === 0 ? '/start/' : i % 13 === 0 ? '/dl/win-setup' : `${pages[i % pages.length]}?via=${i % 2 ? 'youtube' : secret('via')}`;
    const cf = { country: 'DK', city: secret('city'), latitude: '55.67', longitude: '12.56', postalCode: secret('zip'), asn: 64500 + i, timezone: 'Europe/Copenhagen', clientTcpRtt: 12 };
    const res = await visit(db, path, {
      ua, ref: refs[i % refs.length], cf,
      headers: {
        'CF-Connecting-IP': ip, 'X-Forwarded-For': `${ip}, ${ip6}`, 'X-Real-IP': ip, 'True-Client-IP': ip,
        Cookie: `d2d_sid=${secret('sid')}; d2d_consent=analytics:1; other=${secret('cookie')}`,
        'Accept-Language': `da-DK,${secret('lang')}`, 'Sec-CH-UA': `"Chromium";v="${secret('ch')}"`,
        Authorization: `Bearer ${secret('token')}`,
      },
    });
    assert.ok(res.status === 200 || res.status === 302, `${path}: HTTP ${res.status}`);
    assert.equal(res.headers.get('Set-Cookie'), null, 'no cookie is ever set');
    n++;
  }
  const stored = db.dump();
  const leaked = secrets.filter((s) => stored.includes(s));
  assert.deepEqual(leaked, [], `stored data must not contain any request detail (found ${leaked.slice(0, 5).join(', ')})`);
  for (const bad of ['203.0.113', '2001:db8', 'Mozilla', 'Chrome', 'Safari', 'FBAN', 'Googlebot', 'curl', 'youtube.com', 'google.com',
    'facebook.com', 'forum.example', 'http', 'Copenhagen', 'DK', '55.67', 'd2d_sid', 'Bearer', 'da-DK', 'Chromium']) {
    assert.ok(!stored.includes(bad), `stored data must not contain "${bad}"`);
  }
  const day = utcDay();
  const keysByMetric = {
    view: (k) => /^\/(?:[a-z0-9-]+\/)*$/.test(k), src: (k) => SOURCES.includes(k), start: (k) => CLICK_SOURCES.includes(k),
    dl: (k) => COUNTED_DOWNLOADS.includes(k), dlsrc: (k) => CLICK_SOURCES.includes(k), go: (k) => VIA_VALUES.includes(k),
    bili: (k) => ['in', 'out'].includes(k), bot: (k) => ['view', 'go', 'start', 'dl', 'bili'].includes(k),
  };
  let total = 0;
  for (const [id, count] of db.rows) {
    const [d, metric, key, ...rest] = id.split('|');
    assert.equal(rest.length, 0);
    assert.equal(d, day, 'only the UTC day, never a time');
    assert.match(d, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(METRICS.includes(metric), metric);
    assert.ok(keysByMetric[metric](key), `${metric}: unexpected key ${key}`);
    assert.ok(Number.isInteger(count) && count > 0);
    total += count;
  }
  for (const st of db.statements) assert.ok(st.args.length === 0 || st.args.length === 3, 'only day, metric and key are ever sent');
  assert.ok(db.rows.size < 60, `few rows (${db.rows.size}) for ${n} visits: totals, not records`);
  assert.ok(total >= n, 'every visit added to a total');
  console.log(`✔ ${n} synthetic visits with fake IPs, browsers, cookies, referrers and locations: ${db.rows.size} daily totals stored, 0 of ${secrets.length} request details kept`);
}

// 5) A counting failure never delays or breaks the page
{
  resetSchemaFlagForTests();
  const page = html();
  const failing = createFakeD1({ fail: true });
  const pending = [];
  const res = await middleware({ request: req('/'), env: { VISITS_DB: failing }, next: async () => page, waitUntil: (p) => pending.push(p) });
  assert.equal(res, page, 'the page is returned unchanged');
  await assert.doesNotReject(Promise.all(pending), 'a failed write is swallowed');
  // A write that never finishes does not hold the response back (it runs in waitUntil)
  const hanging = { prepare: (sql) => ({ bind: () => ({ sql, args: [] }) }), batch: () => new Promise(() => {}) };
  const t0 = performance.now();
  const res2 = await middleware({ request: req('/'), env: { VISITS_DB: hanging }, next: async () => html(), waitUntil: () => {} });
  assert.equal(res2.status, 200);
  assert.ok(performance.now() - t0 < 1000, 'answered without waiting for the database');
  // No binding, no waitUntil, a broken binding or a throwing waitUntil: the page is still served
  for (const env of [{}, undefined, { VISITS_DB: {} }, { VISITS_DB: { prepare: () => { throw new Error('x'); }, batch: () => { throw new Error('y'); } } }]) {
    const r = await middleware({ request: req('/'), env, next: async () => html(), waitUntil: () => { throw new Error('no'); } });
    assert.equal(r.status, 200);
  }
  const r3 = await middleware({ request: req('/'), env: { VISITS_DB: createFakeD1() }, next: async () => html() });
  assert.equal(r3.status, 200, 'works without waitUntil');
  // countInBackground never throws, even for nonsense
  countInBackground({ request: { url: '::', method: 'GET', headers: new Headers() }, env: { VISITS_DB: createFakeD1() }, waitUntil: () => {} }, null);
  console.log('✔ Counting failures (database down, hanging, missing, broken) never change or delay the page');
}

// 6) Safety net for the security headers
{
  assert.ok(Object.keys(PAGE_HEADERS).length > 0, 'lib/page-headers.js is generated by the build');
  for (const [p, headers] of Object.entries(PAGE_HEADERS)) {
    assert.ok(headers && typeof headers === 'object' && !Array.isArray(headers), `${p}: headers are a {name: value} object`);
    for (const [k, v] of Object.entries(headers)) {
      assert.match(k, /^[a-z][a-z0-9-]*$/, `${p}: header name ${k}`);
      assert.equal(typeof v, 'string', `${p}: ${k} is text`);
    }
    assert.ok(headers['content-security-policy'], `${p} has a CSP`);
  }
  const csp = (PAGE_HEADERS['/'] || {})['content-security-policy'];
  assert.match(csp || '', /default-src 'none'/);
  const bare = new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
  const fixed = withPageHeaders(req('/'), bare);
  assert.match(fixed.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(fixed.headers.get('X-Frame-Options'), 'DENY');
  const fb = (PAGE_HEADERS['/feedback/'] || {})['content-security-policy'];
  assert.match(fb || '', /form-action 'self'/, 'the feedback page keeps its own policy');
  const already = html();
  assert.equal(withPageHeaders(req('/'), already), already, 'headers from _headers are left alone');
  const notHtml = new Response('x', { headers: { 'Content-Type': 'text/css' } });
  assert.equal(withPageHeaders(req('/'), notHtml), notHtml);
  for (const p of Object.keys(PAGE_HEADERS)) assert.ok(!p.startsWith('/app/'), 'the app is never behind the middleware');
}

// 7) Speed: the middleware's own work, measured against the page response it wraps (same run, so a busy PC
//    slows both). Cloudflare's free plan allows 10 ms CPU per request.
{
  const N = 20000;
  const db = { prepare: (sql) => ({ bind: (...args) => ({ sql, args }) }), batch: async () => [] };
  const page = '<!doctype html>'.repeat(2000);
  let t0 = performance.now();
  for (let i = 0; i < N; i++) await (async () => new Response(page, { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': 'x' } }))();
  const direct = (performance.now() - t0) / N;
  t0 = performance.now();
  for (let i = 0; i < N; i++) {
    await middleware({
      request: req('/da/?via=youtube', { ref: 'https://www.youtube.com/watch?v=abc' }), env: { VISITS_DB: db },
      next: async () => new Response(page, { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': 'x' } }), waitUntil: () => {},
    });
  }
  const wrapped = (performance.now() - t0) / N;
  const extra = Math.max(0, wrapped - direct);
  console.log(`✔ Speed: page alone ${(direct * 1000).toFixed(1)} µs, through the middleware ${(wrapped * 1000).toFixed(1)} µs (+${(extra * 1000).toFixed(1)} µs per request, incl. building the request)`);
  assert.ok(extra < 2, `the middleware adds ${extra.toFixed(3)} ms CPU per request; Cloudflare's free limit is 10 ms`);
}

// 8) The consent-based statistics are unchanged and never keep ?via= or a full address
{
  let rec = null;
  const request = new Request('https://desk2d.com/api/track', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://desk2d.com' },
    body: JSON.stringify({ event: 'pageview', path: '/da/?via=youtube&notrack=0', lang: 'da', referrer: 'https://desk2d.com/?via=facebook&x=1', sid: 'abcdef0123456789', vw: 1280 }),
  });
  const res = await trackPost({ request, env: { ANALYTICS_BUCKET: { put: async (_k, v) => { rec = JSON.parse(v); } } } });
  assert.equal(res.status, 202);
  assert.equal(rec.path, '/da/');
  assert.equal(rec.refHost, 'desk2d.com');
  assert.ok(!JSON.stringify(rec).includes('via'), 'the consent statistics do not store the label');
  const click = { event: 'cta_launch_app', path: '/', lang: 'en', label: 'hero', referrer: '', sid: 'abcdef0123456789', vw: 1280 };
  let rec2 = null;
  await trackPost({ request: new Request('https://desk2d.com/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://desk2d.com' }, body: JSON.stringify(click) }),
    env: { ANALYTICS_BUCKET: { put: async (_k, v) => { rec2 = JSON.parse(v); } } } });
  assert.equal(rec2.label, 'hero', 'start clicks after consent keep their button label (not the /start/ address)');
  // The middleware does not count the consent beacon itself
  assert.deepEqual(countsFor(new Request('https://desk2d.com/api/track', { method: 'POST' }), new Response(null, { status: 202 })), []);
}

console.log('✔ All cookie-free site counting tests passed');
