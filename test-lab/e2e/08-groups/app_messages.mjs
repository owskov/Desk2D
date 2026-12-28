/**
 * Suite 08 · 8.G[app_messages] — a message from Desk2D to selected app versions.
 *
 * Real user path on the portable (local launcher) build: the launcher is answered locally and serves the update
 * manifest with the one synthetic test message from test-lab/fixtures/app-messages/test-message.json. Nothing
 * leaves the machine.
 *  1. On a normal start the message appears by itself, floating over the lower left corner of the drawing just above
 *     the command line, without taking focus and without moving or shrinking the drawing.
 *  2. It never blocks the drawing: a line is drawn with the mouse while it is shown, and Esc ends the command
 *     without closing the message.
 *  3. Keyboard: Shift+Tab from the command line reaches it, Esc closes it and focus returns to the command line;
 *     Alt+M (shown on the card) moves into it from the drawing, and Enter on "Not now" closes it.
 *  4. "Not now" lasts until the next start; "Read more" opens only the allowlisted link and says so in the history.
 *  5. "Don't show again" stores only the message id (no cookie), confirms it in the history, and the message stays
 *     away after a restart.
 *  6. Danish texts; a version outside the target gets nothing; update checks Off means no request and no message.
 */
import fs from 'node:fs';
import { attachDesk2dPageGuards, waitForDesk2dReady } from '../../harness/browser.mjs';
import { selectLanguage } from '../select-language.mjs';

const FIXTURE = JSON.parse(fs.readFileSync(new URL('../../fixtures/app-messages/test-message.json', import.meta.url), 'utf8'));
const MESSAGE = FIXTURE.messages[0];
const DISMISSED_KEY = 'desk2d_app_messages_dismissed_v1';

/** One browser profile with a local portable launcher that serves the given messages. */
async function openPortable(ctx, { viewport = { width: 1280, height: 800 }, messages = () => FIXTURE.messages, prepare } = {}) {
  const context = await ctx.browser.newContext({ viewport });
  const page = await context.newPage();
  const guards = await attachDesk2dPageGuards(page);
  // A restart with unsaved work asks before leaving; the test restarts on purpose.
  page.on('dialog', (d) => void d.accept().catch(() => {}));
  const requests = { launcher: 0, check: 0 };
  let version = '0.0.1';
  await page.addInitScript(() => {
    window.__openedLinks = [];
    window.open = (url) => { window.__openedLinks.push(String(url)); return null; };
  });
  await page.route('**/__file-associations', async (route) => {
    requests.launcher++;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ supported: false, updateCheckSupported: true, items: [] }) });
  });
  await page.route('**/__check-update', async (route) => {
    requests.check++;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 1, version, date: '2026-12-22', status: 'released', headlineEn: 'Test', headlineDa: 'Test',
        summaryEn: '', summaryDa: '', changelogUrl: 'https://desk2d.com/changelog/', changelogUrlDa: 'https://desk2d.com/da/changelog/',
        highlights: [], downloads: {}, messages: messages(version),
      }),
    });
  });
  if (prepare) await prepare(page);
  await page.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true });
  version = /Desk2D v(\S+)$/.exec(await page.title())?.[1] ?? version;
  return { context, page, guards, requests, version: () => version };
}

/** First start: confirm Quick setup. Every later start: the launcher is asked once the welcome screen closes. */
async function startDesk2d(page, { restart = true } = {}) {
  const start = page.locator('.quick-setup').getByRole('button', { name: /^(Start drawing|Begynd at tegne|Start tegning)$/ });
  if (restart) {
    await start.waitFor({ timeout: 6000 });
    await start.click();
    await page.reload({ waitUntil: 'load' });
    await waitForDesk2dReady(page, { requireTestHooks: true });
  }
  await start.waitFor({ timeout: 6000 });
  await start.click();
  await page.locator('.quick-setup').waitFor({ state: 'hidden', timeout: 3000 });
}

async function restartDesk2d(page) {
  await page.reload({ waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true });
  await startDesk2d(page, { restart: false });
}

const message = (page) => page.getByTestId('app-message');
const focusInMessage = (page) => page.evaluate(() => !!document.activeElement?.closest('[data-testid="app-message"]'));

export default {
  id: 'app_messages',
  title: 'Message to selected app versions: floats over the drawing by itself, never blocks drawing, Esc/Alt+M/focus, Not now, Don\'t show again, Danish, targeting and update checks Off',
  commands: [],
  async run(ctx) {
    const { assert, recordStep, waitRaf, waitForMeasuredCanvas } = ctx;

    {
      const { context, page, guards, requests, version } = await openPortable(ctx);
      try {
        await recordStep('Message appears', 'Start Desk2D (portable)', 'Shown by itself above the command line, focus untouched', async () => {
          await startDesk2d(page);
          const t0 = Date.now();
          await message(page).waitFor({ timeout: 10000 });
          const ms = Date.now() - t0;
          assert(requests.launcher >= 1 && requests.check >= 1, `Expected the existing launcher update check (${JSON.stringify(requests)})`);
          const text = await message(page).innerText();
          assert(text.includes('Message from Desk2D') && text.includes(MESSAGE.titleEn) && text.includes(MESSAGE.bodyEn), `Message text: ${text}`);
          assert(!(await focusInMessage(page)), 'The message must not take focus');
          const name = await message(page).evaluate((el) => document.getElementById(el.getAttribute('aria-labelledby'))?.textContent);
          assert(name === MESSAGE.titleEn, `Accessible name should be the title, got ${name}`);
          const box = await message(page).boundingBox();
          const view = page.viewportSize();
          assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, `Message must fit the window: ${JSON.stringify(box)}`);
          const cli = await page.getByTestId('cli-input').boundingBox();
          assert(cli && box.y + box.height <= cli.y, 'Message must sit above the command line, not over it');
          const area = await page.getByTestId('cad-viewport').boundingBox();
          assert(area && box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height + 0.5,
            `Message must float over the drawing area: ${JSON.stringify({ box, area })}`);
          return `appeared ${ms} ms after Quick setup closed on v${version()} without any click, ${requests.check} update check(s)`;
        });

        await recordStep('Drawing continues', 'Ribbon › Line + two clicks + Esc', 'Message never blocks the drawing', async () => {
          const before = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
          await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Line$/i }).first().click();
          await waitForMeasuredCanvas(page);
          // Click where the user sees drawing area: on the canvas, outside the floating message.
          const area = await page.getByTestId('cad-viewport').boundingBox();
          const p1 = { x: area.x + area.width * 0.55, y: area.y + area.height * 0.3 };
          const p2 = { x: area.x + area.width * 0.75, y: area.y + area.height * 0.55 };
          const card = await message(page).boundingBox();
          const onCard = (p) => p.x >= card.x && p.x <= card.x + card.width && p.y >= card.y && p.y <= card.y + card.height;
          assert(!onCard(p1) && !onCard(p2), 'Test points must be on the canvas, outside the message');
          await page.mouse.click(p1.x, p1.y);
          await page.mouse.click(p2.x, p2.y);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          const after = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
          assert(after === before + 1, `One line should be drawn with the message shown (${before} → ${after})`);
          assert(await message(page).isVisible(), 'Esc for the drawing command must not close the message');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          const undone = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
          assert(undone === before, `Undo should remove the line (${after} → ${undone})`);
          return `entities ${before} → ${after}, Undo → ${undone}, message still shown`;
        });

        await recordStep('Keyboard', 'Command line › Shift+Tab › Esc', 'Esc closes, focus returns', async () => {
          const input = page.getByTestId('cli-input');
          await input.click();
          let steps = 0;
          const trail = [];
          while (!(await focusInMessage(page)) && steps < 12) {
            await page.keyboard.press('Shift+Tab');
            steps++;
            trail.push(await page.evaluate(() => { const a = document.activeElement; return (a?.getAttribute('data-testid') || a?.tagName) + ':' + (a?.textContent || '').trim().slice(0, 20); }));
          }
          assert(await focusInMessage(page), 'Shift+Tab from the command line should reach the message');
          const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
          await page.keyboard.press('Escape');
          await message(page).waitFor({ state: 'hidden', timeout: 2000 });
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'cli-input', null, { timeout: 2000 });
          assert((await page.evaluate((k) => localStorage.getItem(k), DISMISSED_KEY)) === null, 'Esc must not store "Don\'t show again"');
          return `Shift+Tab path ${trail.join(' → ')}; Esc closed it, focus back in the command line`;
        });

        await recordStep('Not now', 'Restart Desk2D › click the drawing › Alt+M › Tab › Enter on Not now', '"Not now" lasts until the next start; Alt+M reaches it from the drawing', async () => {
          await restartDesk2d(page);
          await message(page).waitFor({ timeout: 10000 });
          const area = await page.getByTestId('cad-viewport').boundingBox();
          await page.mouse.click(area.x + area.width * 0.6, area.y + area.height * 0.25);
          await page.keyboard.press('Alt+M');
          assert(await focusInMessage(page), 'Alt+M should move focus into the message');
          for (let i = 0; i < 4 && (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) !== 'app-message-not-now'; i++) {
            await page.keyboard.press('Tab');
          }
          assert((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'app-message-not-now', 'Tab inside the message should reach Not now');
          await page.keyboard.press('Enter');
          await message(page).waitFor({ state: 'hidden', timeout: 2000 });
          // Focus goes back in the next animation frame.
          const back = await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 2000 }).catch(() => null);
          assert(back, 'Focus must not be lost after closing with the keyboard');
          const after = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') || document.activeElement?.tagName);
          return `shown again after restart; Alt+M from the drawing, Enter on Not now; focus on ${after}`;
        });

        await recordStep('Read more + Don\'t show again', 'Message buttons', 'Allowlisted link; only the id is stored; gone after restart', async () => {
          await restartDesk2d(page);
          await message(page).waitFor({ timeout: 10000 });
          await page.getByTestId('app-message-link').click();
          const opened = await page.evaluate(() => window.__openedLinks);
          assert(opened.length === 1 && opened[0] === MESSAGE.link.url, `Read more should open ${MESSAGE.link.url}, got ${opened}`);
          assert(await message(page).isVisible(), 'Read more keeps the message');
          const history = () => page.getByTestId('cli-history').innerText();
          assert((await history()).includes('Opening in your browser: ' + MESSAGE.link.url), 'Read more should say in the history that the browser opens');
          await page.getByTestId('app-message-dismiss').click();
          await message(page).waitFor({ state: 'hidden', timeout: 2000 });
          assert((await history()).includes('This message will not be shown again on this device.'), "Don't show again should be confirmed in the history");
          const stored = await page.evaluate(({ key, id }) => {
            // Keep raw values and any read errors inside the page, including on failure.
            try {
              return {
                onlyMessageId: localStorage.getItem(key) === JSON.stringify([id]),
                noCookies: document.cookie === '',
              };
            } catch {
              throw new Error('Could not verify message storage');
            }
          }, { key: DISMISSED_KEY, id: MESSAGE.id });
          assert(stored.onlyMessageId, 'Only the message id should be stored');
          assert(stored.noCookies, 'No cookies should be set');
          const checks = requests.check;
          await restartDesk2d(page);
          await page.waitForTimeout(6000);
          assert(requests.check > checks, 'The update check ran again after restart');
          assert(!(await message(page).isVisible()), 'A message the user chose not to see must stay away');
          return `opened ${opened[0]}; stored only the message id; not shown after restart (${requests.check - checks} new check)`;
        });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
        assert(guards.telemetry.consoleErrors.length === 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }

    {
      const { context, page, guards } = await openPortable(ctx, { viewport: { width: 1920, height: 1080 } });
      try {
        await recordStep('Danish', 'Status bar › Language DA', 'Danish message and buttons at 1920×1080', async () => {
          await startDesk2d(page);
          await message(page).waitFor({ timeout: 10000 });
          await selectLanguage(page, 'da');
          const text = await message(page).innerText();
          await page.keyboard.press('F2');
          await page.locator('.cli-history-drawer').waitFor();
          await page.getByTestId('ribbon-settings').click();
          await page.locator('.modal-card').first().waitFor();
          await page.keyboard.press('Escape');
          await page.locator('.modal-card').first().waitFor({ state: 'hidden' });
          await page.keyboard.press('F2');
          await message(page).waitFor();
          const card = await message(page).boundingBox();
          const panel = await page.locator('[data-side-panel="props"]').boundingBox();
          assert(card && panel && card.x >= panel.x + panel.width, 'Remounting after F2 must respect docked Properties');
          for (const s of ['Besked fra Desk2D', MESSAGE.titleDa, MESSAGE.bodyDa, MESSAGE.link.labelDa, 'Ikke nu', 'Vis ikke igen']) {
            assert(text.includes(s), `Danish message should contain "${s}": ${text}`);
          }
          return 'all Danish texts shown';
        });
        assert(guards.telemetry.consoleErrors.length === 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }

    {
      const { context, page, requests } = await openPortable(ctx, {
        prepare: (p) => p.clock.install({ time: new Date(2099, 11, 31, 23, 58) }),
      });
      try {
        await recordStep('Local expiry', 'Leave the drawing open overnight', 'Remove the expired card without a network check', async () => {
          await startDesk2d(page);
          await message(page).waitFor({ timeout: 10000 });
          const before = requests.check;
          await page.clock.fastForward(140000);
          await message(page).waitFor({ state: 'hidden', timeout: 4000 });
          assert(requests.check === before, 'Expiry must not trigger an update check');
          return 'Expired at local midnight';
        });
      } finally {
        await context.close();
      }
    }

    {
      const { context, page } = await openPortable(ctx, {
        messages: () => [MESSAGE, { ...MESSAGE, id: 'test-fixture-second' }],
        prepare: (p) => p.addInitScript((key) => {
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (k, value) {
            if (k === key) throw new DOMException('Full', 'QuotaExceededError');
            return set.call(this, k, value);
          };
        }, DISMISSED_KEY),
      });
      try {
        await recordStep('Storage full', 'Dismiss two messages', 'Neither message returns in the session', async () => {
          await startDesk2d(page);
          await message(page).waitFor({ timeout: 10000 });
          for (const id of [MESSAGE.id, 'test-fixture-second']) {
            assert(await message(page).getAttribute('data-message-id') === id, 'Unexpected message order');
            await page.getByTestId('app-message-dismiss').click();
          }
          await message(page).waitFor({ state: 'hidden', timeout: 4000 });
          return 'Session dismissals survive failed writes';
        });
      } finally {
        await context.close();
      }
    }

    {
      const outside = (v) => [{ ...MESSAGE, id: 'test-fixture-other-versions', target: { all: true, except: [v] } }];
      const { context, page, requests, version } = await openPortable(ctx, { messages: outside });
      try {
        await recordStep('Targeting', 'Start Desk2D', 'A version outside the target gets no message', async () => {
          await startDesk2d(page);
          const t0 = Date.now();
          while (requests.check === 0 && Date.now() - t0 < 10000) await page.waitForTimeout(200);
          assert(requests.check >= 1, 'The update check should run');
          await page.waitForTimeout(1000);
          assert(!(await message(page).isVisible()), `"All except v${version()}" must not reach v${version()}`);
          return `checked, nothing shown on v${version()}`;
        });
      } finally {
        await context.close();
      }
    }

    {
      const { context, page, requests } = await openPortable(ctx);
      try {
        await recordStep('Update checks Off', 'Settings › App updates › Off', 'No request and no message', async () => {
          await startDesk2d(page, { restart: false });
          await page.getByTestId('ribbon-settings').click();
          const select = page.getByTestId('settings-update-mode');
          await select.waitFor({ timeout: 4000 });
          await select.selectOption('off');
          await page.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          const before = requests.check;
          await restartDesk2d(page);
          await page.waitForTimeout(7000);
          assert(requests.check === before, `No update request with checks Off (${before} → ${requests.check})`);
          assert(!(await message(page).isVisible()), 'No message with checks Off');
          return `launcher asked ${requests.launcher}×, update check ${before} → ${requests.check}, no message`;
        });
      } finally {
        await context.close();
      }
    }
  },
};
