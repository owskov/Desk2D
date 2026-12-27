#!/usr/bin/env node
// Browser privacy regression check — zero dependencies. Requires Node 22+ (built-in WebSocket).
// Drives a real headless Edge/Chrome over the DevTools protocol against the served dist/ folder:
//   1. the marketing page: scrolls through everything, opens every Industries tab, waits for lazy
//      media and videos, then requires: only same-origin requests, 0 cookies, 0 web storage
//      (local/session/IndexedDB/Cache Storage) and 0 Content-Security-Policy violations;
//   2. the 404 page: same rules;
//   3. the online app (/app/, if published): same-origin requests only, 0 cookies, 0 CSP violations.
//      Its own browser storage (autosave, offline copy) is allowed and reported.
//
//   npm run serve            (in another terminal)  ->  npm run check:privacy [-- http://127.0.0.1:8788]
// Set CHROME_PATH to use a specific Chromium-based browser.
// The browser runs with its own new, empty profile and the normal sandbox. Its DevTools endpoint is read from
// <profile>/DevToolsActivePort (stderr as fallback), and afterwards every process using that profile is stopped.
import { localTestOrigin, watchLocalCookies } from './local-cookie-check.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processesUsingProfile, stopPids, waitForDevToolsEndpoint, waitForSocketOpen } from './devtools-endpoint.mjs';
import { INTRO_LANGUAGES } from './intro-languages.mjs';
import { SITE_COUNT_TEXT_NEEDS } from './site-count-build.mjs';

if (typeof WebSocket === 'undefined') {
  console.error(`✖ check-privacy needs Node 22 or newer (built-in WebSocket); this is Node ${process.versions.node}`);
  process.exit(2);
}
const BASE = (process.argv[2] || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ORIGIN = localTestOrigin(BASE);
const config = JSON.parse(fs.readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));
// F-073: the server counts cookie-free daily totals exactly when functions/_middleware.js exists, and then every
// page language must say so (an element with data-site-count that names ?via= and ?notrack=1).
const COUNTING = fs.existsSync(new URL('../functions/_middleware.js', import.meta.url));
const DEMO = config.demo?.url || '';

const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const browserPath = candidates.find((p) => fs.existsSync(p));
if (!browserPath) {
  console.error('✖ No Chromium-based browser found — set CHROME_PATH');
  process.exit(2);
}

const DIST_DIR = new URL('../dist/', import.meta.url);
if (!fs.existsSync(DIST_DIR)) {
  console.error('✖ website/dist is missing — build first (npm run build:all), then serve that dist/');
  process.exit(2);
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-privacy-'));
const startBrowser = () => spawn(browserPath, [
  '--disable-sync', '--disable-background-networking', '--disable-extensions', '--disable-features=msEdgeSignIn',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  '--proxy-server=http://blocked.invalid:80', `--proxy-bypass-list=<-loopback>;${ORIGIN}`,
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--window-size=1440,900', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Stops only the browser this check started. Browser.close is sent first (by the caller); then every process
// that still uses this check's own profile directory is stopped by PID, and the result is printed.
const stopBrowser = async (graceMs = 5000) => {
  let left = processesUsingProfile(profile);
  for (let waited = 0; left?.length && waited < graceMs; waited += 250) {
    await sleep(250);
    left = processesUsingProfile(profile);
  }
  if (left?.length) {
    console.log(`  browser still running after Browser.close (PIDs ${left.join(', ')}) — stopping those PIDs`);
    stopPids(left);
    await sleep(500);
    left = processesUsingProfile(profile);
  }
  const gone = Array.isArray(left) && left.length === 0;
  console.log(`  browser ${gone ? 'stopped: no process uses the check profile any more' : `NOT confirmed stopped (${left ? `PIDs ${left.join(', ')}` : 'process list unavailable'})`}`);
  if (gone) {
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { return false; }
  }
  return gone;
};

let ws;
let nextId = 1;
const pending = new Map();
const listeners = [];
async function connect() {
  const browser = startBrowser();
  console.log('  started test browser as PID', browser.pid, '(own empty profile, normal sandbox)');
  const endpoint = await waitForDevToolsEndpoint({ profile, child: browser, timeoutMs: 30000 });
  console.log('  DevTools endpoint from', endpoint.source);
  ws = new WebSocket(endpoint.url);
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) listeners.forEach((fn) => fn(msg));
  });
  ws.addEventListener('close', () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('DevTools connection closed'));
    }
    pending.clear();
  });
  await waitForSocketOpen(ws);
}

const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error('DevTools timeout: ' + method));
  }, 15000);
  timer.unref();
  pending.set(id, { resolve, reject, timer });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

const failures = [];
const report = (name, ok) => {
  console.log(`${ok ? '✔' : '✖'} ${name}`);
  if (!ok) failures.push(name);
};

async function checkPrivacy() {
  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await send('Target.createTarget', { browserContextId, url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (method, params) => send(method, params, sessionId);

  // Requests and Set-Cookie headers are recorded from EVERY target: the page, its dedicated workers and
  // any service worker (attached automatically below), not just the page itself.
  // Only targets that belong to the site are watched: our page, its own workers, and service workers whose
  // script lives on this origin. (Browser extensions installed on the machine are not part of the site.)
  let requests = [];
  const cookieCheck = await watchLocalCookies(BASE, s);
  let loaded = false;
  let lastDocument = null; // headers of the last top-level document response (also when a service worker served it)
  const ours = new Set([sessionId]);
  const isOurs = (url) => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };
  listeners.push(async (m) => {
    if (m.method === 'Target.attachedToTarget') {
      const { sessionId: child, targetInfo } = m.params;
      const workerSend = (method, params) => send(method, params, child);
      const worker = targetInfo.type === 'service_worker';
      const own = ours.has(m.sessionId) ||
        (targetInfo.browserContextId === browserContextId && isOurs(targetInfo.url));
      try {
        if (own) {
          ours.add(child);
          // Enable wire observation first, including install-time fetches.
          // Evaluating script on a worker paused at startup can stall the
          // entire renderer. Send the resume before evaluating in that realm.
          const network = workerSend('Network.enable');
          const resume = workerSend('Runtime.runIfWaitingForDebugger');
          await Promise.all([network, resume]);
          if (worker) await cookieCheck.watchWorker(workerSend);
        } else {
          await workerSend('Runtime.runIfWaitingForDebugger');
        }
      } catch {
        report(worker ? 'Service worker observation' : 'Dedicated worker observation', false);
      }
      return;
    }
    if (!ours.has(m.sessionId)) return;
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    cookieCheck.onEvent(m.method, m.params);
    if (m.method === 'Network.responseReceived' && m.params.type === 'Document' && m.sessionId === sessionId) {
      const h = Object.fromEntries(Object.entries(m.params.response.headers || {})
        .filter(([k]) => ['x-frame-options', 'content-security-policy'].includes(k.toLowerCase())).map(([k, v]) => [k.toLowerCase(), v]));
      lastDocument = { url: m.params.response.url, status: m.params.response.status, fromServiceWorker: !!m.params.response.fromServiceWorker, headers: h };
    }
    if (m.method === 'Page.loadEventFired' && m.sessionId === sessionId) loaded = true;
  });
  // Pause new workers before their first script, including install-time fetches.
  const attach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  await send('Target.setAutoAttach', { ...attach, filter: [{ type: 'service_worker' }] });
  await s('Target.setAutoAttach', { ...attach, filter: [{ type: 'worker' }, { type: 'shared_worker' }] });
  await s('Network.setCacheDisabled', { cacheDisabled: true });
  await s('Page.addScriptToEvaluateOnNewDocument', {
    source: "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective+' '+(e.blockedURI||'inline')));",
  });

  const evaluate = async (expression) => {
    const guarded = `location.origin === ${JSON.stringify(ORIGIN)} ? (\n${expression}\n) : (() => { throw Error('Wrong origin') })()`;
    const r = await s('Runtime.evaluate', { expression: guarded, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('Local page evaluation failed');
    return r.result.value;
  };
  const open = async (url) => {
    requests = [];
    if (!isOurs(url)) throw new Error('Unexpected navigation origin');
    loaded = false;
    lastDocument = null; // never judge a page by the previous navigation's response
    await s('Page.navigate', { url });
    for (let i = 0; i < 200 && !loaded; i++) await sleep(50);
    if (!loaded) throw new Error(`${url} did not finish loading within 10 s`);
  };
  const pageStorageCounts = () => evaluate(`(async () => ({
    csp: window.__csp,
    cookie: document.cookie.length !== 0,
    local: localStorage.length,
    session: sessionStorage.length,
    idb: indexedDB.databases ? (await indexedDB.databases()).length : 0,
    caches: self.caches ? (await caches.keys()).length : 0,
    opfs: await (async () => { // Origin Private File System entries
      if (!navigator.storage || !navigator.storage.getDirectory) return 0;
      let n = 0;
      for await (const k of (await navigator.storage.getDirectory()).keys()) { void k; n++; }
      return n;
    })(),
  }))()`);

  const siteCountText = () => evaluate(`(() => {
    const el = document.querySelector('[data-site-count]');
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null;
  })()`);
  const expectSiteCountText = async (label) => {
    const text = await siteCountText();
    const ok = COUNTING ? Boolean(text && SITE_COUNT_TEXT_NEEDS.every((need) => text.includes(need))) : text === null;
    report(`${label}: privacy text ${COUNTING ? 'describes' : 'does not claim'} the cookie-free counting`, ok, text ? text.slice(0, 90) : 'no data-site-count text');
  };
  const foreign = () => [...new Set(requests.filter((u) => !/^(data|blob|about):/.test(u) && new URL(u).origin !== ORIGIN))];
  // The marketing pages may only request files that the build published (dist/), never with a query string:
  // an unlisted same-origin path or ?id=… would work as a first-party tracking beacon.
  const walkDist = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkDist(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const published = new Set(walkDist(fileURLToPath(DIST_DIR)).flatMap((f) => {
    const u = `/${path.relative(fileURLToPath(DIST_DIR), f).replace(/\\/g, '/')}`;
    return u.endsWith('/index.html') ? [u, u.slice(0, -'index.html'.length)] : [u];
  }));
  const unlisted = (pageUrl) => [...new Set(requests.filter((u) => {
    if (/^(data|blob|about):/.test(u) || u === pageUrl) return false;
    const x = new URL(u);
    return x.origin === ORIGIN && (x.search !== '' || !published.has(decodeURI(x.pathname)));
  }))];
  // Proves the check ran against the intended page: the document's HTTP status and a page-specific marker
  const expectPage = async (label, url, status, marker) => {
    const text = await evaluate('document.title + "\\n" + document.body.innerText');
    const doc = lastDocument || {};
    const ok = doc.url === url && doc.status === status && text.includes(marker);
    report(`${label}: is the expected page (${url} → HTTP ${status}, "${marker}")`, ok, `got ${doc.url || 'no document'} → HTTP ${doc.status}`);
  };
  // The app's page marker (src/App.tsx, src/libs/core/windowTitle.ts): the tab title is "Desk2D v<release.version>",
  // optionally after the active drawing's file name, and the CAD view (data-testid="cad-viewport") is visible.
  const APP_PRODUCT = `Desk2D v${config.release?.version}`;
  const isAppTitle = (title) => title === APP_PRODUCT || (title.endsWith(` — ${APP_PRODUCT}`) && title.length > APP_PRODUCT.length + 3);
  const CAD_VIEW_VISIBLE = `(() => {
    const v = document.querySelector('[data-testid="cad-viewport"]');
    if (!v) return false;
    const r = v.getBoundingClientRect();
    const cs = getComputedStyle(v);
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
      && cs.display !== 'none' && cs.visibility !== 'hidden';
  })()`;
  const expectApp = async (url) => {
    const title = String(await evaluate('document.title'));
    const view = (await evaluate(CAD_VIEW_VISIBLE)) === true;
    const doc = lastDocument || {};
    const ok = doc.url === url && doc.status === 200 && isAppTitle(title) && view;
    report(`App: is the expected page (${url} → HTTP 200, title "${APP_PRODUCT}", visible CAD view)`, ok, `got ${doc.url || 'no document'} → HTTP ${doc.status}, title "${title}", CAD view ${view ? 'visible' : 'not visible'}`);
  };

  // 1) Marketing page — walk the whole page so every lazy image, poster and video is requested
  await open(`${BASE}/`);
  await evaluate(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const tab of document.querySelectorAll('[role="tab"]')) {
      tab.click();
      const panel = document.getElementById(tab.getAttribute('aria-controls'));
      if (panel) panel.scrollIntoView({ block: 'center' });
      await wait(400);
    }
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) { window.scrollTo(0, y); await wait(120); }
    document.querySelectorAll('video').forEach((v) => { v.preload = 'auto'; v.play().catch(() => {}); });
    await wait(2500);
    window.scrollTo(0, 0);
  })()`);
  await expectPage('Site', `${BASE}/`, 200, 'Free 2D CAD in Browser & Desktop (DWG & DXF)');
  // Every lightbox opens and shows its full-size image (its requests are part of the checks below)
  const boxes = await evaluate(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const d = document.querySelector('dialog.lightbox');
    const bad = [];
    const all = [...document.querySelectorAll('[data-full]')];
    for (const b of all) {
      b.click();
      const img = d.querySelector('.lightbox__view img');
      if (!img) { bad.push(b.dataset.full); d.close(); continue; }
      try { await img.decode(); } catch { /* reported below */ }
      if (!d.open || !img.naturalWidth || !img.currentSrc.endsWith(b.dataset.full)) bad.push(b.dataset.full);
      d.close();
      await wait(50);
    }
    return { total: all.length, bad };
  })()`);
  report('Site: every lightbox opens its full-size image', boxes.total > 0 && boxes.bad.length === 0, boxes.bad.join(', ') || `${boxes.total} lightboxes`);
  let st = await pageStorageCounts();
  const pageRequests = requests.length;
  report('Site: only same-origin requests', foreign().length === 0, foreign().join(', ') || `${pageRequests} requests checked`);
  report('Site: same-origin requests only to published files, no query strings', unlisted(`${BASE}/`).length === 0, unlisted(`${BASE}/`).join(', '));
  report('Site: no cookies', await cookieCheck.clean() && !st.cookie);
  report('Site: no web storage (local, session, IndexedDB, Cache Storage, OPFS)', !st.local && !st.session && !st.idb && !st.caches && !st.opfs, JSON.stringify({ local: st.local, session: st.session, idb: st.idb, caches: st.caches, opfs: st.opfs }));
  report('Site: no CSP violations', st.csp.length === 0, st.csp.join('; '));
  await expectSiteCountText('Site');

  // Load every introduction page (/tr/, /zh/, …) and all its local posters without consenting or following outbound
  // links: local files only, nothing stored before consent, no CSP violations.
  const missingImages = () => evaluate('Array.from(document.images).filter(img => !img.complete || !img.naturalWidth).map(img => img.src)');
  for (const intro of INTRO_LANGUAGES) {
    const name = intro.path.toUpperCase();
    const url = `${BASE}/${intro.path}/`;
    await open(url);
    await expectPage(name, url, 200, intro.hero.heading.replace(/<[^>]+>/g, ''));
    await s('Page.bringToFront');
    await evaluate(`(() => {
      for (const img of document.images) img.loading = 'eager';
      document.getElementById(${JSON.stringify(intro.ids.videos)})?.scrollIntoView({ behavior: 'instant' });
    })()`);
    for (let i = 0; i < 100 && (await missingImages()).length; i++) await sleep(100);
    const missing = await missingImages();
    report(`${name}: local images loaded`, !missing.length, missing.join(', '));
    st = await pageStorageCounts();
    const unexpected = [...foreign(), ...unlisted(url)];
    report(`${name}: only published same-origin files before consent`, !unexpected.length, unexpected.join(', '));
    report(`${name}: no cookies or web storage before consent`, await cookieCheck.clean() && !st.cookie &&
      !st.local && !st.session && !st.idb && !st.caches && !st.opfs);
    report(`${name}: no CSP violations`, !st.csp.length, st.csp.join('; '));
    await expectSiteCountText(name);
  }

  // Both cookie policies and the Danish home page describe the cookie-free counting too
  for (const [label, p, marker] of [['Cookie policy', '/cookies/', 'Cookie & Privacy Policy'], ['Danish cookie policy', '/da/cookies/', 'Cookie- & privatlivspolitik'], ['DA', '/da/', 'Desk2D']]) {
    await open(`${BASE}${p}`);
    await expectPage(label, `${BASE}${p}`, 200, marker);
    await expectSiteCountText(label);
    st = await pageStorageCounts();
    report(`${label}: no cookies or web storage before consent`, await cookieCheck.clean() && !st.cookie && !st.local && !st.session && !st.idb && !st.caches && !st.opfs);
  }

  // English-only /nesting/ landing page: same rules as the introduction pages.
  {
    const url = `${BASE}/nesting/`;
    await open(url);
    await expectPage('Nesting page', url, 200, 'Free 2D nesting in your browser');
    await s('Page.bringToFront');
    await evaluate(`(() => {
      for (const img of document.images) img.loading = 'eager';
      document.getElementById('video')?.scrollIntoView({ behavior: 'instant' });
    })()`);
    for (let i = 0; i < 100 && (await missingImages()).length; i++) await sleep(100);
    const missing = await missingImages();
    report('Nesting page: local images loaded', !missing.length, missing.join(', '));
    st = await pageStorageCounts();
    const unexpected = [...foreign(), ...unlisted(url)];
    report('Nesting page: only published same-origin files before consent', !unexpected.length, unexpected.join(', '));
    report('Nesting page: no cookies or web storage before consent', await cookieCheck.clean() && !st.cookie &&
      !st.local && !st.session && !st.idb && !st.caches && !st.opfs);
    report('Nesting page: no CSP violations', !st.csp.length, st.csp.join('; '));
  }

  // 2) 404 page
  await open(`${BASE}/this-page-does-not-exist`);
  await sleep(500);
  await expectPage('404', `${BASE}/this-page-does-not-exist`, 404, 'This point has no geometry');
  st = await pageStorageCounts();
  report('404: only same-origin requests, no cookies, no CSP violations', foreign().length === 0 && await cookieCheck.clean() && st.csp.length === 0, foreign().concat(st.csp).join(', '));
  report('404: no web storage', !st.local && !st.session && !st.idb && !st.caches && !st.opfs, JSON.stringify({ local: st.local, session: st.session, idb: st.idb, caches: st.caches, opfs: st.opfs }));
  if (DEMO) {
    await open(`${BASE}${DEMO}no-such-file`);
    await sleep(500);
    await expectPage('404 under the app path', `${BASE}${DEMO}no-such-file`, 404, 'This point has no geometry');
    st = await pageStorageCounts();
    report('404 under the app path: no cookies, no storage, no CSP violations', foreign().length === 0 && await cookieCheck.clean() && st.csp.length === 0 && !st.local && !st.session && !st.idb && !st.caches && !st.opfs);
  }

  // 3) GPL source listing — a site page, checked before the app's service worker exists
  if (DEMO) {
    await open(`${BASE}${DEMO}source/`);
    await sleep(500);
    await expectPage('Source page', `${BASE}${DEMO}source/`, 200, 'complete source of the online app');
    st = await pageStorageCounts();
    report('Source page: only same-origin requests, no cookies, no CSP violations', foreign().length === 0 && await cookieCheck.clean() && st.csp.length === 0, foreign().concat(st.csp).join(', '));
    report('Source page: no web storage', !st.local && !st.session && !st.idb && !st.caches && !st.opfs, JSON.stringify({ local: st.local, session: st.session, idb: st.idb, caches: st.caches, opfs: st.opfs }));
  }

  if (DEMO) {
    const expected = fs.readFileSync(new URL('app/sw.js', DIST_DIR));
    report('App: served worker matches the cookie-free build', await cookieCheck.checkWorkerScript(DEMO + 'sw.js', expected));
  }

  // 4a) The start button goes through /start/ to the app, without a cookie
  if (DEMO && config.demo?.startUrl) {
    await open(`${BASE}${config.demo.startUrl}`);
    await sleep(1500);
    const doc = lastDocument || {};
    report('Start link: /start/ leads to the app without a cookie', doc.url === `${BASE}${DEMO}` && doc.status === 200 && await cookieCheck.clean(), `got ${doc.url} → HTTP ${doc.status}`);
  }

  // 4) Online app
  if (DEMO) {
    await open(`${BASE}${DEMO}`);
    await sleep(6000);
    await expectApp(`${BASE}${DEMO}`); // let the service worker install and precache (its traffic is recorded too)
    st = await pageStorageCounts();
    report('App: only same-origin requests', foreign().length === 0, foreign().join(', ') || `${requests.length} requests checked`);
    report('App: no cookies', await cookieCheck.clean() && !st.cookie);
    report('App: no CSP violations', st.csp.length === 0, st.csp.join('; '));
    console.log(`  (app storage in the visitor's own browser: local=${st.local}, IndexedDB=${st.idb}, Cache Storage=${st.caches})`);

    // 5) Reload under the service worker: the app shell now comes from its cache (without the server's
    //    headers), so the CSP must still be enforced — probe it with a request it has to block.
    await open(`${BASE}${DEMO}`);
    await sleep(3000);
    st = await pageStorageCounts();
    report('App after service-worker reload: only same-origin requests, no cookies', foreign().length === 0 && await cookieCheck.clean(), foreign().join(', '));
    const probe = await evaluate(`(async () => {
      const controlled = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
      const blocked = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 3000);
        document.addEventListener('securitypolicyviolation', (e) => { if (/csp-probe/.test(e.blockedURI)) { clearTimeout(t); resolve(true); } });
        const img = new Image();
        img.src = 'https://csp-probe.invalid/p.png';
      });
      return { controlled, blocked };
    })()`);
    const doc = lastDocument || { headers: {} };
    report('App after service-worker reload: page came from the service worker', doc.fromServiceWorker === true && doc.status === 200, JSON.stringify({ fromServiceWorker: doc.fromServiceWorker, status: doc.status }));
    report('App after service-worker reload: CSP still enforced', probe.controlled && probe.blocked, JSON.stringify(probe));
    const framing = doc.fromServiceWorker === true && doc.headers['x-frame-options'] === 'DENY' && /frame-ancestors 'none'/.test(doc.headers['content-security-policy'] || '');
    report('App after service-worker reload: framing protection kept (X-Frame-Options DENY + frame-ancestors)', framing, JSON.stringify({ fromServiceWorker: doc.fromServiceWorker, xfo: doc.headers['x-frame-options'] || null, csp: !!doc.headers['content-security-policy'] }));

    // 6) Fully offline: the GPL "Source code" link must still be added (its script is precached with the shell)
    await s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    try {
      await open(`${BASE}${DEMO}`);
      await sleep(3000);
      const link = await evaluate(`(() => { const a = document.getElementById('d2d-source-link'); return a ? a.getAttribute('href') : null; })()`);
      report('App offline: no cookies', await cookieCheck.clean());
      const off = lastDocument || {};
      report('App offline (service worker only): "Source code" link shown', off.fromServiceWorker === true && link === 'source/', JSON.stringify({ fromServiceWorker: off.fromServiceWorker, href: link }));
    } finally {
      await s('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
  }
}

let connected = false;
try {
  await connect();
  connected = true;
  await checkPrivacy();
} catch (error) {
  if (connected && /^DevTools timeout: [A-Za-z.]+$/.test(error.message)) console.error(error.message);
  report(connected ? 'Check ran to completion' : 'Browser startup failed', false);
} finally {
  if (ws?.readyState === WebSocket.OPEN) {
    try { await Promise.race([send('Browser.close'), sleep(3000)]); } catch { /* already gone */ }
  }
  try { ws?.close(); } catch { /* still connecting */ }
  if (!(await stopBrowser(connected ? 5000 : 0))) report('Browser cleanup failed', false);
}

if (!connected) process.exit(2);
if (failures.length) {
  console.error(`\n✖ Privacy check failed (${failures.length})`);
  process.exit(1);
}
console.log('\n✔ Privacy check passed');
