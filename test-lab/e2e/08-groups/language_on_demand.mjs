/**
 * Suite 08 · 8.G[language_on_demand] — only the chosen language is fetched (sprogfiler-efter-behov-01).
 *
 * The built app (dist-v1-test) with its real Service Worker, on its own origin whose server can deploy another
 * build or drop every connection (the page's and the worker's alike):
 *  1. First visit with a Danish browser: the first screen is already Danish (no English first), only the Danish
 *     chunks are fetched (no other language, by the page or the worker), and after that one visit the app opens
 *     again without a network in Danish, F1 Help included.
 *  2. Offline, picking a language that was never stored keeps Danish with a short notice; nothing is mixed.
 *  3. Online, picking German switches straight from Danish to German (no English in between), keeps German for
 *     offline use, and the history says so in German.
 *  4. Update with two open tabs: the connection drops while the new version downloads the language, so the tabs
 *     stay whole on the old version (also offline); back online the update completes in both tabs, it never takes
 *     over without the language, and it opens in German without a network. `sw.js` is served uncached.
 *  5. In the built app, every key of the full source catalog gives the same text in all 13 languages (key and phrase
 *     lookups, bilingual texts, command history lines) with the trimmed English catalog the build ships.
 *  6. With SUITE08_PREV_DIST set to a build of an older release (e.g. beta.38, which stored every language), the
 *     same update path from that release, with two tabs and a dropped connection midway; the deployment after it
 *     stores only the language in use.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachDesk2dPageGuards, waitForDesk2dReady, waitForPageCondition } from '../../harness/browser.mjs';
import { startStaticAppServer } from '../../harness/staticServer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
// The build under test (default: the lab's v1-test profile; SUITE08_LANGUAGE_DIST runs the same checks on another build).
const DIST = process.env.SUITE08_LANGUAGE_DIST ? path.resolve(process.env.SUITE08_LANGUAGE_DIST) : path.join(REPO_ROOT, 'test-lab', '.builds', 'dist-v1-test');
const LOCALES = path.join(REPO_ROOT, 'src', 'locales');
const LANG_KEY = 'desk2d_ui_language_v1';
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** Records the ribbon tabs and #root text of the very first rendered screen (before any later change). */
function firstScreenProbe() {
  window.__d2dFirst = null;
  window.__d2dTabStates = [];
  const tabs = () => Array.from(document.querySelectorAll('.ribbon-tab-btn')).map((b) => (b.textContent || '').trim());
  const watch = () => {
    const root = document.getElementById('root');
    if (!root) return void requestAnimationFrame(watch);
    new MutationObserver(() => {
      const now = tabs();
      if (!now.length) return;
      if (!window.__d2dFirst) window.__d2dFirst = { at: performance.now(), lang: document.documentElement.lang, tabs: now, text: root.textContent || '' };
      const last = window.__d2dTabStates[window.__d2dTabStates.length - 1];
      if (!last || last.join('|') !== now.join('|')) window.__d2dTabStates.push(now);
    }).observe(root, { childList: true, subtree: true, characterData: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
}

/** A copy of `src` that looks like the next deployment: new names for the entry and language chunks, new SW cache. */
function makeNextBuild(src, tag) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), `desk2d-next-${tag}-`));
  fs.cpSync(src, out, { recursive: true });
  const assets = path.join(out, 'assets');
  const renames = new Map();
  for (const f of fs.readdirSync(assets)) {
    const m = /^((?:index|locale-(?:ui|help)-[a-z]{2})-[A-Za-z0-9_-]+)\.js$/.exec(f);
    if (m) renames.set(f, `${m[1]}${tag}.js`);
  }
  for (const [from, to] of renames) fs.renameSync(path.join(assets, from), path.join(assets, to));
  const rewrite = (file) => {
    let text = fs.readFileSync(file, 'utf8');
    for (const [from, to] of renames) text = text.split(from).join(to);
    if (path.basename(file) === 'sw.js') text = text.replace(/const CACHE_VERSION = '([^']+)';/, `const CACHE_VERSION = '$1-${tag}';`);
    fs.writeFileSync(file, text);
  };
  for (const f of fs.readdirSync(assets)) if (f.endsWith('.js')) rewrite(path.join(assets, f));
  rewrite(path.join(out, 'index.html'));
  rewrite(path.join(out, 'sw.js'));
  const entry = [...renames.values()].find((n) => n.startsWith('index-'));
  return { dir: out, entry };
}

// Ask the server directly. A Playwright request shares the browser's cookie
// store, and a page fetch could be answered by the installed service worker.
export async function checkWorkerCache(base) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base) || new URL(base).origin !== base) {
    throw new Error('Expected the local test server');
  }
  const response = await fetch(base + '/sw.js', {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  await response.body?.cancel();
  const directives = (response.headers.get('cache-control') || '').toLowerCase().split(',').map((v) => v.trim());
  if (response.status !== 200 || !directives.includes('no-store') || !directives.includes('no-cache')) {
    throw new Error('sw.js must be served successfully with no-store and no-cache');
  }
}

export default {
  id: 'language_on_demand',
  title: 'Only the chosen language is fetched; offline after one visit, offline language switch, update with two tabs and a dropped connection',
  commands: ['LANGUAGE', 'HELP'],
  async run(ctx) {
    const { assert, recordStep, browser } = ctx;
    const en = readJson(path.join(LOCALES, 'ui', 'en.json'));
    const ui = (lang) => readJson(path.join(LOCALES, 'ui', `${lang}.json`));
    const help = (lang) => readJson(path.join(LOCALES, 'help', `${lang}.json`));
    const name = (lang, inLang) => ui(inLang)[`tekstfejl::${{ da: 'Danish', de: 'German', fr: 'French' }[lang]}`];
    const srv = await startStaticAppServer({ distDir: DIST });
    const temps = [];
    const contexts = [];
    const base = srv.baseUrl;

    const setOffline = async (context, down) => {
      srv.setNetworkDown(down);
      await context.setOffline(down);
    };
    const newContext = async (locale) => {
      const context = await browser.newContext({ locale, viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
      // Exercise the manual update button in both tabs. With empty start drawings the default
      // automatic mode can already have reloaded both pages before applyUpdate sees the button.
      await context.addInitScript((origin) => {
        if (location.origin === origin) localStorage.setItem('desk2d_app_update_mode_v2', 'notify');
      }, base);
      await context.addInitScript(firstScreenProbe);
      contexts.push(context);
      return context;
    };
    const openTab = async (context, { hooks = true } = {}) => {
      const page = await context.newPage();
      const guards = await attachDesk2dPageGuards(page);
      await page.goto(`${base}/`, { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: hooks, timeoutMs: 30000 });
      return { page, guards };
    };
    const reload = async (page, hooks = true) => {
      await page.reload({ waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: hooks, timeoutMs: 30000 });
    };
    const controlled = (page) =>
      waitForPageCondition(page, async () => {
        const reg = await navigator.serviceWorker.ready;
        return Boolean(reg.active && navigator.serviceWorker.controller);
      }, null, { timeout: 30000 });
    /** Paths of every Desk2D cache: { cacheName: ['/assets/…'] }. */
    const cachedPaths = (page) =>
      page.evaluate(async () => {
        const out = {};
        for (const key of await caches.keys()) {
          if (!key.startsWith('free2dcad-offline-scope:')) continue;
          const c = await caches.open(key);
          out[key] = (await c.keys()).map((r) => new URL(r.url).pathname).sort();
        }
        return out;
      });
    const localeIn = (paths) => paths.filter((p) => p.includes('/locale-')).map((p) => /locale-(ui|help)-([a-z]{2})-/.exec(p).slice(1).join(':')).sort();
    const waitStored = async (page, lang) => {
      const deadline = Date.now() + 20000;
      for (;;) {
        const all = Object.values(await cachedPaths(page)).flat();
        const got = localeIn(all);
        if (got.includes(`help:${lang}`) && got.includes(`ui:${lang}`)) return got;
        if (Date.now() > deadline) throw new Error(`Language ${lang} not stored for offline use: ${JSON.stringify(got)}`);
        await page.waitForTimeout(150);
      }
    };
    const screen = (page) =>
      page.evaluate((key) => ({
        lang: document.documentElement.lang,
        stored: localStorage.getItem(key),
        tabs: Array.from(document.querySelectorAll('.ribbon-tab-btn')).map((b) => (b.textContent || '').trim()),
        first: window.__d2dFirst,
        states: window.__d2dTabStates,
        rawKeys: (document.body.textContent || '').match(/\b(?:cmd\.history|app\.history|log|opened|option|prompt|cmdLabel|cmdDesc|tekstfejl)::\S+/g) || [],
        entry: Array.from(document.scripts).map((s) => s.src).find((s) => /\/assets\/index-/.test(s)) || '',
      }), LANG_KEY);
    const englishTabs = (tabs, lang) => {
      const dict = ui(lang);
      return tabs.filter((t) => Object.entries(en).some(([k, v]) => v === t && dict[k] && dict[k] !== t));
    };
    const assertScreen = (s, lang, label) => {
      assert(s.lang === lang, `${label}: <html lang> should be ${lang}, got ${s.lang}`);
      assert(s.tabs.length >= 5, `${label}: ribbon tabs missing`);
      assert(englishTabs(s.tabs, lang).length === 0, `${label}: English ribbon tabs shown in ${lang}: ${englishTabs(s.tabs, lang)}`);
      assert(s.first && s.first.tabs.join('|') === s.tabs.join('|'), `${label}: first screen was not already in ${lang}: ${JSON.stringify(s.first?.tabs)} vs ${JSON.stringify(s.tabs)}`);
      assert(s.rawKeys.length === 0, `${label}: raw catalog keys on screen: ${s.rawKeys.slice(0, 3)}`);
    };
    const openHelp = async (page, lang) => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('F1');
      // The quick topics come from the language's F1 Help chunk; without it they would be English.
      const topics = help(lang).quickTopics;
      const label = topics.Dimensions;
      await page.waitForFunction(([t, s]) => {
        const text = document.querySelector('.modal-help')?.textContent || '';
        return text.includes(t) && text.includes(s);
      }, [label, topics.Shortcuts], { timeout: 8000 });
      const text = await page.locator('.modal-help').first().textContent();
      assert(!/\bDimensions\b|\bShortcuts\b/.test(text || ''), `F1 Help in ${lang} shows English quick topics`);
      await page.keyboard.press('Escape');
      return label;
    };

    /** The user path with a drawing open: the update button, then Update in the dialog if it opens. */
    const applyUpdate = async (page, entry, hooks = true) => {
      const btn = page.getByTestId('ribbon-update-btn');
      await btn.waitFor({ state: 'visible', timeout: 45000 });
      await btn.click();
      const apply = page.getByTestId('update-apply-btn');
      await Promise.race([
        apply.waitFor({ state: 'visible', timeout: 5000 }).then(() => apply.click()).catch(() => undefined),
        page.waitForEvent('load', { timeout: 5000 }).catch(() => undefined),
      ]);
      await page.waitForFunction((e) => Array.from(document.scripts).some((s) => s.src.endsWith(`/assets/${e}`)), entry, { timeout: 30000 });
      await waitForDesk2dReady(page, { requireTestHooks: hooks, timeoutMs: 30000 });
    };

    try {
      let ctxA;
      let tab1;
      let danishTabs;
      await recordStep('Language on demand', 'First visit (Danish browser) → reload without network', 'Only Danish fetched; Danish offline', async () => {
        ctxA = await newContext('da-DK');
        tab1 = await openTab(ctxA);
        const s = await screen(tab1.page);
        assertScreen(s, 'da', 'First visit');
        danishTabs = s.tabs;
        await controlled(tab1.page);
        const stored = await waitStored(tab1.page, 'da');
        assert(stored.join() === 'help:da,ui:da', `Only Danish should be stored, got ${stored}`);
        const fetched = [...new Set(srv.requests.map((r) => r.pathname).filter((p) => p.includes('/locale-')))].map((p) => /locale-(ui|help)-([a-z]{2})-/.exec(p).slice(1).join(':')).sort();
        assert(fetched.every((x) => x.endsWith(':da')), `Only Danish chunks may be fetched, got ${fetched}`);
        await tab1.page.keyboard.press('Escape'); // Quick setup: keep the detected language
        await setOffline(ctxA, true);
        await reload(tab1.page);
        const off = await screen(tab1.page);
        assertScreen(off, 'da', 'Offline after one visit');
        assert(off.tabs.join('|') === danishTabs.join('|'), 'Offline tabs differ from the online Danish tabs');
        const helpLabel = await openHelp(tab1.page, 'da');
        return `first screen Danish (${s.first.tabs.slice(0, 3).join(', ')}…); fetched ${fetched.join(' ')}; offline reload Danish, F1 "${helpLabel}"`;
      });

      await recordStep('Language on demand', 'Status bar › language › Deutsch (offline, never stored)', 'Stays Danish with a notice', async () => {
        const { page } = tab1;
        await page.getByTestId('lang-toggle-btn').click();
        await page.getByTestId('lang-opt-de').click();
        const notice = ui('da')['Without an internet connection Desk2D could not download {language}. The language stays {current}. Try again when you are online.']
          .replace('{language}', name('de', 'da')).replace('{current}', name('da', 'da'));
        await page.waitForFunction((t) => Array.from(document.querySelectorAll('.sw-update-banner__text')).some((n) => n.textContent === t), notice, { timeout: 8000 });
        const s = await screen(page);
        // The browser-detected Danish may still be unsaved (null); it must never become German.
        assert(s.lang === 'da' && s.stored !== 'de', `Language must stay Danish, got ${s.lang}/${s.stored}`);
        assert(s.tabs.join('|') === danishTabs.join('|'), 'Tabs changed although German could not be fetched');
        assert(s.rawKeys.length === 0, 'Raw keys after the failed switch');
        return `notice "${notice}"`;
      });

      let germanTabs;
      await recordStep('Language on demand', 'Status bar › language › Deutsch (online)', 'Danish → German directly, kept offline', async () => {
        const { page } = tab1;
        await setOffline(ctxA, false);
        await page.evaluate(() => { window.__d2dTabStates = []; });
        await page.getByTestId('lang-toggle-btn').click();
        await page.getByTestId('lang-opt-de').click();
        await page.waitForFunction(() => document.documentElement.lang === 'de', null, { timeout: 10000 });
        const s = await screen(page);
        germanTabs = s.tabs;
        assert(englishTabs(s.tabs, 'de').length === 0, `English tabs in German: ${englishTabs(s.tabs, 'de')}`);
        assert(s.states.every((st) => st.join('|') === danishTabs.join('|') || st.join('|') === germanTabs.join('|')), `Tabs passed through another language: ${JSON.stringify(s.states)}`);
        await waitStored(page, 'de');
        await page.keyboard.press('F2');
        const line = ui('de')['tekstfejl::UI language switched to {language} (international CAD commands remain active).'].replace('{language}', name('de', 'de'));
        await page.waitForFunction((t) => (document.querySelector('[data-testid="cli-history-expanded"]')?.textContent || '').includes(t), line, { timeout: 5000 });
        await page.keyboard.press('F2');
        await setOffline(ctxA, true);
        await reload(page);
        const off = await screen(page);
        assertScreen(off, 'de', 'Offline German');
        const helpLabel = await openHelp(page, 'de');
        await setOffline(ctxA, false);
        return `tab states ${s.states.length}; history "${line}"; offline German, F1 "${helpLabel}"`;
      });

      await recordStep('Language on demand', 'Settings › Startup & defaults › Language › Nederlands › Save (online)', 'Dutch at once, no offline notice', async () => {
        const { page } = tab1;
        const pick = async (lang) => {
          await page.getByTestId('ribbon-settings').click();
          const select = page.getByTestId('settings-language-select');
          if (!(await select.isVisible())) await page.locator('details.startup-defaults > summary').click();
          await select.selectOption(lang);
          await page.locator('.modal-footer .btn-primary').last().click();
          await page.waitForFunction((l) => document.documentElement.lang === l, lang, { timeout: 10000 });
        };
        await pick('nl');
        const s = await screen(page);
        assert(englishTabs(s.tabs, 'nl').length === 0, `English tabs in Dutch: ${englishTabs(s.tabs, 'nl')}`);
        const banners = await page.locator('.sw-update-banner__text').allTextContents();
        assert(!banners.some((t) => /internet|Internetverbindung|internetverbinding/i.test(t)), `Offline notice although Dutch was fetched: ${banners.join(' | ')}`);
        // Back to German for the update steps below.
        await pick('de');
        await waitStored(page, 'de');
        return `Dutch shown without reload, ${banners.length} banner(s)`;
      });

      await recordStep('Language on demand', 'Two open tabs, new deployment, connection lost midway', 'Old version stays whole; update completes in German', async () => {
        const tab2 = await openTab(ctxA);
        const tabs = [tab1.page, tab2.page];
        const before = (await screen(tab1.page)).entry;
        const next = makeNextBuild(DIST, 'n1');
        temps.push(next.dir);
        await checkWorkerCache(base);
        const deLocale = fs.readdirSync(path.join(next.dir, 'assets')).find((f) => /^locale-ui-de-/.test(f));
        srv.setDistDir(next.dir);
        srv.failPaths.add(`/assets/${deLocale}`);
        const attempt = await tab1.page.evaluate(async () => {
          const reg = await navigator.serviceWorker.getRegistration();
          const found = new Promise((resolve) => reg.addEventListener('updatefound', () => resolve(reg.installing), { once: true }));
          await reg.update().catch(() => undefined);
          const worker = await Promise.race([found, new Promise((r) => setTimeout(() => r(null), 15000))]);
          if (!worker) return 'no-update';
          if (worker.state === 'redundant') return 'redundant';
          return new Promise((resolve) => worker.addEventListener('statechange', () => {
            if (worker.state === 'redundant' || worker.state === 'installed') resolve(worker.state);
          }));
        });
        assert(attempt === 'redundant', `With the language chunk unreachable the update must not install, got ${attempt}`);
        for (const p of tabs) {
          const s = await screen(p);
          assert(s.entry === before && s.lang === 'de', `A tab left the old version: ${s.entry} ${s.lang}`);
        }
        await setOffline(ctxA, true);
        await reload(tab2.page);
        assertScreen(await screen(tab2.page), 'de', 'Old version offline after the failed update');
        assert((await screen(tab2.page)).entry === before, 'Offline reload should stay on the old version');
        await setOffline(ctxA, false);
        srv.failPaths.clear();
        await tab1.page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
        for (const p of tabs) await applyUpdate(p, next.entry);
        const caches = await cachedPaths(tab1.page);
        const names = Object.keys(caches);
        assert(names.length === 1 && /-n1$/.test(names[0]), `Only the new version's cache should remain: ${names}`);
        const stored = localeIn(caches[names[0]]);
        assert(stored.join() === 'help:de,ui:de', `The update must store German (and only German) before it takes over: ${stored}`);
        await setOffline(ctxA, true);
        for (const p of tabs) {
          await reload(p);
          const s = await screen(p);
          assertScreen(s, 'de', 'Updated version offline');
          assert(s.entry.endsWith(next.entry), `Offline reload should open the new version, got ${s.entry}`);
        }
        await setOffline(ctxA, false);
        await tab2.page.close();
        return `failed install left ${before.split('/').pop()} whole (also offline); then both tabs on ${next.entry}, cache ${stored.join(' ')}, offline German`;
      });

      await recordStep('Language on demand', 'Built app: every key of the full catalog in all 13 languages', 'No text lost by the trimmed English catalog', async () => {
        const { page } = tab1;
        const langs = fs.readdirSync(path.join(LOCALES, 'ui')).filter((f) => /^[a-z]{2}\.json$/.test(f)).map((f) => f.slice(0, 2)).sort();
        assert(langs.length === 13, `Expected 13 UI languages, found ${langs.length}`);
        const results = [];
        for (const lang of langs) {
          const r = await page.evaluate(([l, full]) => window.__DESK2D_TEST__.probeUiCatalog(l, full), [lang, en]);
          assert(r.loaded, `${lang}: language did not load in the built app`);
          assert(r.keys === Object.keys(en).length, `${lang}: probed ${r.keys} keys`);
          assert(r.differences === 0, `${lang}: ${r.differences} texts differ from the full catalog: ${r.examples.join(' | ')}`);
          results.push(`${lang} ${r.texts}`);
          if (lang === 'en') assert(r.shippedEnglishEntries < Object.keys(en).length * 0.15, `The built English catalog is not trimmed: ${r.shippedEnglishEntries} entries`);
        }
        const r = await page.evaluate(([l, full]) => window.__DESK2D_TEST__.probeUiCatalog(l, full), ['de', en]);
        // Leave the tab in German as before (the probe loaded other languages but never switched the UI).
        assert((await screen(page)).lang === 'de', 'The probe must not switch the UI language');
        return `${Object.keys(en).length} keys; English ships ${r.shippedEnglishEntries} entries; texts per language: ${results.join(', ')}; 0 differences`;
      });

      const prev = process.env.SUITE08_PREV_DIST;
      if (prev) {
        await recordStep('Language on demand', `Update from an older release (${path.basename(prev)}) with two tabs`, 'Dropped connection midway, then Danish offline', async () => {
          srv.setDistDir(prev);
          const ctxB = await newContext('da-DK');
          const t1 = await openTab(ctxB, { hooks: false });
          await t1.page.keyboard.press('Escape');
          await controlled(t1.page);
          const t2 = await openTab(ctxB, { hooks: false });
          const old = (await screen(t1.page)).entry;
          const before = await cachedPaths(t1.page);
          // Older releases name language chunks "<lang>-<hash>.js" (UI and Help) and store all of them.
          const oldLocales = Object.values(before).flat().filter((p) => /^\/assets\/[a-z]{2}-[A-Za-z0-9_-]+\.js$/.test(p));
          assert(oldLocales.length >= 23, `The older release should have stored every language, got ${oldLocales.length}`);
          srv.setDistDir(DIST);
          const daLocale = fs.readdirSync(path.join(DIST, 'assets')).find((f) => /^locale-ui-da-/.test(f));
          srv.failPaths.add(`/assets/${daLocale}`);
          const attempt = await t1.page.evaluate(async () => {
            const reg = await navigator.serviceWorker.getRegistration();
            const found = new Promise((resolve) => reg.addEventListener('updatefound', () => resolve(reg.installing), { once: true }));
            await reg.update().catch(() => undefined);
            const worker = await Promise.race([found, new Promise((r) => setTimeout(() => r(null), 15000))]);
            if (!worker) return 'no-update';
            if (worker.state === 'redundant') return 'redundant';
            return new Promise((resolve) => worker.addEventListener('statechange', () => {
              if (worker.state === 'redundant' || worker.state === 'installed') resolve(worker.state);
            }));
          });
          assert(attempt === 'redundant', `Older release → this build must not install without the language, got ${attempt}`);
          await setOffline(ctxB, true);
          await reload(t2.page, false);
          const offOld = await screen(t2.page);
          assert(offOld.entry === old && offOld.lang === 'da', `Older release offline: ${offOld.entry} ${offOld.lang}`);
          await setOffline(ctxB, false);
          srv.failPaths.clear();
          await t1.page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
          const entry = fs.readdirSync(path.join(DIST, 'assets')).find((f) => /^index-.*\.js$/.test(f));
          for (const p of [t1.page, t2.page]) await applyUpdate(p, entry);
          const after = await cachedPaths(t1.page);
          const names = Object.keys(after);
          assert(names.length === 1, `Only this build's cache should remain: ${names}`);
          await setOffline(ctxB, true);
          for (const p of [t1.page, t2.page]) {
            await reload(p);
            assertScreen(await screen(p), 'da', 'This build offline after the update from the older release');
          }
          await setOffline(ctxB, false);
          // The next deployment stores only Danish: the page named its language after the update.
          const next = makeNextBuild(DIST, 'n2');
          temps.push(next.dir);
          srv.setDistDir(next.dir);
          await t1.page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
          for (const p of [t1.page, t2.page]) await applyUpdate(p, next.entry);
          const nextCaches = await cachedPaths(t1.page);
          const stored = localeIn(Object.values(nextCaches).flat());
          assert(stored.join() === 'help:da,ui:da', `The following update should store only Danish: ${stored}`);
          return `${old.split('/').pop()} → ${entry} (failed once midway, old version stayed whole offline) → ${next.entry} storing ${stored.join(' ')}`;
        });
      }
      for (const { guards } of [tab1]) {
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
      }
    } finally {
      for (const c of contexts) await c.close().catch(() => undefined);
      await srv.close();
      for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
    }
  },
};
