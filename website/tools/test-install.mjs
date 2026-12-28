// Run after the site build with the repository's test-lab dependencies.
// Serve only local files through Playwright routing. Never launch Store or download a package.
import { chromium } from '../../test-lab/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { onRequest as startRequest } from '../functions/start/index.js';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const { demo } = JSON.parse(readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));

// Check the configured route independently of the page renderer. The Store panel
// also has a browser link outside its help section, which cannot stand in for this one.
async function checkBrowserLink(help, { url, startUrl }) {
  assert.match(url, /^\/[\w-]+\/$/);
  const expected = startUrl || url;
  const link = help.locator('a[data-track-label="win-store-fallback-browser"]');
  assert.equal(await link.count(), 1);
  assert.ok(await link.isVisible());
  assert.equal(await link.getAttribute('href'), expected);
  assert.equal(await link.evaluate(a => a.href), `https://localhost${expected}`);

  if (startUrl) {
    assert.equal(startUrl, '/start/');
    assert.equal(url, '/app/');
    // Exercise the local Pages Function without opening the app or sending a request.
    const response = startRequest({ request: new Request(`https://localhost${startUrl}`) });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), url);
  }
}

const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
try {
  for (const [platform, expected, bits, arch] of [
    ['Windows', 'windows'], ['Windows', 'browser', '32', 'x86'],
    ['Windows', 'browser', '64', 'arm'], ['macOS', 'macos'], ['Linux', 'linux'],
    ['Android', 'browser'], ['CrOS', 'browser'], ['unknown', 'browser'],
  ]) {
    for (const lang of ['en', 'da']) {
      const page = await browser.newPage({ viewport: { width: lang === 'da' ? 360 : 1280, height: 800 } });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const path = resolve(root, '.' + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : ''));
        if (url.origin !== 'https://localhost' || !path.startsWith(root) || !existsSync(path)) return route.abort();
        return route.fulfill({ path });
      });
      await page.addInitScript(({platform, bits, arch}) => {
        Object.defineProperty(navigator, 'userAgent', {value: platform + (platform === 'Windows' ? (location.search.includes('chrome') ? ' Chrome/130' : ' Chrome/130 Edg/130') : '')});
        Object.defineProperty(navigator, 'userAgentData', {value: {
          platform, getHighEntropyValues: async () => ({architecture: arch, bitness: bits})
        }});
        document.addEventListener('click', event => {
          if (event.target.closest('a')) event.preventDefault();
        }, true);
      }, {platform, bits, arch});
      await page.goto('https://localhost/' + (lang === 'da' ? 'da/' : '') + '?notrack=1#download');
      const decline = page.locator('[data-consent-decline]');
      if (await decline.isVisible()) await decline.click();
      const panel = page.locator('[data-os-panel]:visible');
      assert.equal(await panel.count(), 1);
      assert.equal(await panel.getAttribute('data-os-panel'), expected);
      if (expected === 'windows') {
        const help = panel.locator('[data-store-fallback]');
        const store = panel.locator('[data-store-cta]');
        assert.match(await store.getAttribute('href'), /^ms-windows-store:.*9PDX50LBDZB5$/);
        const open = () => help.evaluate(el => el.open);
        await page.clock.install();
        await store.dispatchEvent('click');
        assert.equal(await open(), false);
        await page.clock.fastForward(3000);
        assert.equal(await open(), true);
        assert.equal(await help.locator('a[download]').getAttribute('href'), '/dl/win-setup');
        const exe = help.locator('a[download]');
        const warning = help.locator('.install-notice');
        assert.ok(await warning.isVisible());
        assert.match(await warning.innerText(), /Edge/);
        // Read both positions in one frame while the download anchor may still be scrolling.
        assert.ok(await help.evaluate(el =>
          el.querySelector('.install-notice').getBoundingClientRect().bottom <=
          el.querySelector('a[download]').getBoundingClientRect().top
        ));
        assert.equal(await exe.evaluate(el => getComputedStyle(el).backgroundColor), await store.evaluate(el => getComputedStyle(el).backgroundColor));
        assert.match(await help.locator('.download-rec__fallback-body').innerText(), /åbn filen|open it/);
        await checkBrowserLink(help, demo);
        await help.locator('[data-store-fallback-close]').dispatchEvent('click');
        assert.equal(await open(), false);
        await store.dispatchEvent('click');
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await page.clock.fastForward(3000);
        assert.equal(await open(), false);
        await page.locator('a[data-track-label="win-setup-more"]').dispatchEvent('click');
        await page.clock.fastForward(3000);
        assert.equal(await open(), false);
        await help.locator('summary').first().evaluate(el => el.click());
        assert.equal(await open(), true);
        await page.locator('.download-guide > summary').evaluate(el => el.click());
        assert.ok(await page.locator('.install-guide a[href="/dl/win-msi"]').isVisible());
        await page.locator('.install-safety').evaluateAll(nodes => nodes.forEach(el => {el.open = true;}));
        if (process.env.INSTALL_EVIDENCE) {
          await page.locator('[data-os-rec]').screenshot({path: resolve(process.env.INSTALL_EVIDENCE, lang + '.png')});
        }
      }
      if (expected === 'windows') {
        await page.goto(page.url().replace('?notrack=1', '?notrack=1&chrome'));
        assert.match(await panel.locator('.install-notice').first().textContent(), /Chrome/);
      }
      assert.ok(await page.locator('.download-grid').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      assert.deepEqual(errors, []);
      console.log('PASS', lang, platform, bits || '', arch || '', expected);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
