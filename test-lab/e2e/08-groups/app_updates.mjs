/**
 * Suite 08 · 8.G[app_updates] — automatic updates by default + version in the window title.
 *
 * Mouse-first real-user path:
 *  1. The window / tab title shows the active drawing, an unsaved marker after an edit, and the Desk2D version.
 *  2. Settings → Updates: "Automatic (recommended)" is the default and does not need update statistics;
 *     switching to "Ask me first" and saving persists it, and the statistics checkbox never changes the mode.
 *  3. Update dialog (Settings → Check for Updates…): two cards (Automatic / Ask me first) plus a separate,
 *     optional statistics checkbox — no "statistics trace" coupling, no dead end.
 *  4. One-time migration of the v1 preference: "notify" without statistics consent becomes Automatic;
 *     "notify" with consent (an explicit 1-click choice) is kept.
 * The update manifest request is answered locally (same version → "up to date"); nothing leaves the machine.
 */

const MODE_V2 = 'desk2d_app_update_mode_v2';
const MODE_V1 = 'desk2d_app_update_mode_v1';
const CONSENT = 'desk2d_update_telemetry_consent_v1';

async function readStore(page) {
  return page.evaluate(
    ([m2, m1, c]) => ({ mode: localStorage.getItem(m2), legacy: localStorage.getItem(m1), consent: localStorage.getItem(c) }),
    [MODE_V2, MODE_V1, CONSENT],
  );
}

export default {
  id: 'app_updates',
  title: 'Automatic updates by default (independent of statistics) + file and version in the window title',
  commands: ['OPTIONS', 'CHECKUPDATE'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    let version = '';
    try {
      // Answer the update manifest locally with the running version, so the check ends "up to date".
      await page.route('**/version.json', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            schemaVersion: 1,
            version: version || '0.0.1',
            date: '2026-12-12',
            status: 'released',
            headlineEn: 'Test',
            headlineDa: 'Test',
            summaryEn: '',
            summaryDa: '',
            changelogUrl: 'https://desk2d.com/changelog/',
            changelogUrlDa: 'https://desk2d.com/da/changelog/',
            highlights: [],
            downloads: { releasesPage: 'https://desk2d.com/changelog/' },
          }),
        });
      });

      await recordStep('Window title', 'Title bar / browser tab', 'Active file, unsaved marker and version', async () => {
        await ctx.startSampleViaQuickSetup(page);
        const title0 = await page.title();
        const m = /^(.+?) — Desk2D v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(title0);
        assert(m, `Title should be "<file> — Desk2D v<version>", got "${title0}"`);
        version = m[2];
        assert(!m[1].endsWith(' *'), `Fresh sample drawing must not be marked unsaved: "${title0}"`);

        // Draw one line with the mouse (Ribbon › Line, two clicks, Esc) → unsaved marker appears. The sample is a 9 m
        // plan in millimetres, so the line is 2 m long inside the studio (a 40 mm line is only 2 px at the opening view).
        await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Line$/i }).first().click();
        const p1 = await worldToPagePoint(page, 1000, 1000);
        const p2 = await worldToPagePoint(page, 3000, 2250);
        await page.mouse.click(p1.x, p1.y);
        await page.mouse.click(p2.x, p2.y);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => / \* — Desk2D v/.test(document.title), null, { timeout: 4000 });

        // A new drawing tab switches the title to that drawing.
        await page.click('[data-testid="ribbon-new"]');
        await page.waitForFunction((v) => document.title.endsWith(` — Desk2D v${v}`) && !document.title.startsWith('Studio_FloorPlan'), version, {
          timeout: 4000,
        });
        const title2 = await page.title();
        assert(!title2.includes(' * '), `New drawing must not be marked unsaved: "${title2}"`);
        return `"${title0}" → edit adds " *" → new tab "${title2}"`;
      });

      await recordStep('Update mode default', 'Ribbon › Settings › App Updates', 'Automatic is default without statistics', async () => {
        const before = await readStore(page);
        assert(before.consent !== '1', 'Update statistics must be off by default');
        await page.click('[data-testid="ribbon-settings"]');
        const select = page.locator('[data-testid="settings-update-mode"]');
        await select.waitFor({ timeout: 4000 });
        await select.scrollIntoViewIfNeeded();
        assert((await select.inputValue()) === 'auto', `Default update mode should be auto, got ${await select.inputValue()}`);
        await page.getByText('Only the desktop version of Desk2D can set which CAD files open in Desk2D by default.', { exact: true }).waitFor();
        assert(await page.getByText('Ask on startup until the chosen CAD file types open in Desk2D').count() === 0,
          'Browser settings must not offer a Windows startup prompt');
        const firstOption = (await select.locator('option').first().textContent())?.trim() ?? '';
        assert(/Automatic \(recommended\)|Automatisk \(anbefalet\)/.test(firstOption), `First option should be Automatic (recommended), got "${firstOption}"`);
        assert(!(await page.locator('[data-testid="settings-update-telemetry-toggle"]').isChecked()), 'Statistics checkbox should start unchecked');
        assert((await page.locator('[data-testid="settings-auto-consent-card"]').count()) === 0, 'No statistics prompt for Automatic');

        await select.selectOption('notify');
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const after = await readStore(page);
        assert(after.mode === 'notify', `Saving "Ask me first" should persist notify, got ${after.mode}`);
        return `default auto (statistics ${before.consent ?? 'unset'}), saved notify`;
      });

      await recordStep('Update dialog', 'Ribbon › Settings › Check for Updates…', 'Two modes + separate statistics opt-in', async () => {
        await page.click('[data-testid="ribbon-settings"]');
        await page.locator('[data-testid="settings-check-updates-btn"]').click();
        await page.waitForSelector('[data-testid="update-dialog"]', { timeout: 4000 });
        await page.waitForFunction(
          () => !document.querySelector('[data-testid="update-dialog"] .update-status-card')?.textContent?.match(/Checking|Søger|Tjekker/i),
          null,
          { timeout: 8000 },
        );
        assert((await page.locator('[data-testid="update-mode-manual"]').count()) === 0, 'No third "manual" card');
        assert((await page.locator('[data-testid="update-trace-box"]').count()) === 0, 'No statistics trace legend');
        assert((await page.getByTestId('update-mode-oneclick').getAttribute('aria-checked')) === 'true', 'Saved "Ask me first" should be selected');
        assert(await page.getByTestId('update-manual-download-link').isVisible(), 'Manual download link should stay visible');

        await page.getByTestId('update-mode-auto').click();
        await page.getByTestId('update-save-pref-btn').click();
        await page.getByTestId('update-active-pref-badge').waitFor({ timeout: 3000 });
        let st = await readStore(page);
        assert(st.mode === 'auto' && st.consent !== '1', `Choosing Automatic must not turn on statistics: ${JSON.stringify(st)}`);

        const stats = page.getByTestId('update-telemetry-toggle');
        await stats.check();
        st = await readStore(page);
        assert(st.consent === '1' && st.mode === 'auto', `Statistics on keeps Automatic: ${JSON.stringify(st)}`);
        await stats.uncheck();
        st = await readStore(page);
        assert(st.consent !== '1' && st.mode === 'auto', `Statistics off keeps Automatic: ${JSON.stringify(st)}`);

        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'notify → Automatic saved; statistics on/off leaves the mode at auto';
      });

      await recordStep('Browser file types and failed update check', 'DEFAULTAPPS / CHECKUPDATE', 'Actionable and honest', async () => {
        await ctx.submitCli(page, 'DEFAULTAPPS');
        const dialog = page.locator('.modal-card');
        await dialog.getByRole('button', { name: 'Open file…' }).waitFor();
        const text = await dialog.innerText();
        assert(/desktop version/i.test(text) && !/Not now|\.ps1/i.test(text), text);
        const [picker] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 5000 }),
          dialog.getByRole('button', { name: 'Open file…' }).click(),
        ]);
        await picker.setFiles([]);
        await dialog.waitFor({ state: 'hidden' });
        // An invalid manifest simulates a failed check without producing a transport error in the console.
        await page.route('**/version.json', (route) => route.fulfill({ json: {} }), { times: 1 });
        await ctx.submitCli(page, 'CHECKUPDATE');
        await page.getByTestId('update-error-card').waitFor();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().lastLogs
          .some((line) => line === 'CHECKUPDATE: Could not check for updates'), null, { timeout: 5000 });
        const logs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs);
        assert(!logs.some((line) => line.includes('and checked for updates')), logs.join(' '));
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        return 'Web offers Open file and the failed update check is shown in both dialog and history';
      });

      await recordStep('Preference migration', 'App start with a v1 preference', 'notify w/o consent → auto; with consent kept', async () => {
        const seed = async (legacy, consent) => {
          await page.evaluate(
            ([m2, m1, c, l, cv]) => {
              localStorage.removeItem(m2);
              localStorage.setItem(m1, l);
              if (cv === null) localStorage.removeItem(c);
              else localStorage.setItem(c, cv);
            },
            [MODE_V2, MODE_V1, CONSENT, legacy, consent],
          );
          // The drawing edited above is unsaved: accept the browser's "leave page?" prompt for this reload.
          guards.setNextNativeDialogDecision('accept');
          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__), null, { timeout: 20000 });
          await waitRaf(page);
          return readStore(page);
        };
        const a = await seed('notify', null);
        assert(a.mode === 'auto', `v1 notify without consent should migrate to auto, got ${a.mode}`);
        const b = await seed('notify', '1');
        assert(b.mode === 'notify', `v1 notify with consent should stay notify, got ${b.mode}`);
        const c = await seed('off', null);
        assert(c.mode === 'off', `v1 off should stay off, got ${c.mode}`);
        return `notify→${a.mode}, notify+consent→${b.mode}, off→${c.mode}`;
      });

      await recordStep('Store app', 'Settings › Updates › install and retry', 'Store IPC only, error report preview, no EXE', async () => {
        // Emulate the native boundary only. The actual Store and its rollout cannot run in a browser.
        await page.evaluate(() => localStorage.setItem('desk2d_store_install_from_v1', '1.0.0-beta.15'));
        await page.addInitScript(() => {
          window.storeCalls = [];
          window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
            if (cmd === 'get_updater_capabilities') return {
              bundleKind: 'msix', currentVersion: '1.0.0-beta.16', platform: 'windows',
              windowsBuild: 26100, runningInstanceCount: 1, telemetryDisabledByEnv: true,
            };
            if (cmd === 'get_running_instance_count') return { totalCount: 1, sameSessionCount: 1 };
            if (cmd === 'store_install_on_close') { window.storeArmed = args.armed; return null; }
            if (cmd === 'store_update') {
              window.storeCalls.push(args.action);
              if (args.action === 'install' || args.action === 'installOnClose') {
                if (window.storeAllow) return 'submitted';
                throw '0x80070005';
              }
              return args.action === 'check' ? 'available' : 'ready';
            }
            if (cmd.endsWith('_desktop_update')) throw new Error('Unexpected non-Store update');
            return null;
          } };
        });
        guards.setNextNativeDialogDecision('accept');
        await page.reload({ waitUntil: 'load' });
        await page.getByTestId('update-whats-new').waitFor({ timeout: 5000 });
        await page.getByTestId('ribbon-settings').click({ timeout: 10000 });
        await page.getByTestId('settings-store-managed-hint').waitFor({ timeout: 4000 });
        assert(!await page.getByTestId('settings-open-store-btn').count(), 'No redundant Store link in Settings');
        const mode = page.getByTestId('settings-update-mode');
        assert(await mode.locator('option').count() === 3, 'Store mode should support auto, notify and manual');
        await mode.selectOption('notify');
        await page.getByTestId('settings-check-updates-btn').click();
        const install = page.getByTestId('store-install');
        await install.waitFor({ timeout: 5000 });
        assert(await install.isEnabled(), 'Clean Store app should offer direct install');
        assert(await page.getByTestId('update-manual-download-link').count() === 0, 'No EXE offered');
        await install.click();
        await page.getByTestId('update-error-card').waitFor({ timeout: 4000 });
        await page.getByTestId('update-ms-store-link').waitFor({ timeout: 4000 });
        const calls = await page.evaluate(() => window.storeCalls);
        assert(calls.join(',') === 'check,download,install', 'Store sequence: ' + calls.join(','));
        await page.locator('[data-testid="update-support"] summary').click();
        await page.getByTestId('update-report').click();
        const report = await page.getByTestId('feedback-description').inputValue({ timeout: 4000 });
        assert(!(await page.getByTestId('feedback-opt-diagnostics').isChecked()), 'Update reports must not default to CAD diagnostics');
        assert(report.includes('0x80070005') && report.includes('Microsoft Store') && report.includes('26100'), 'Missing Store diagnostics');
        await page.keyboard.press('Escape');
        await page.getByTestId('feedback-description').waitFor({ state: 'hidden', timeout: 3000 });
        await page.evaluate(() => { window.storeAllow = true; window.storeCalls = []; });
        await page.getByTestId('ribbon-settings').click();
        await mode.selectOption('auto');
        await page.getByTestId('settings-check-updates-btn').click();
        await page.waitForFunction(() => window.storeArmed === true, null, { timeout: 5000 });
        await install.waitFor({ timeout: 4000 });
        for (const id of ['store-arm', 'update-ms-store-link', 'update-check-again-btn']) {
          assert(await page.getByTestId(id).count() === 0, 'Unnecessary Store control: ' + id);
        }
        await page.getByTestId('update-close-btn').click();
        const ribbon = page.getByTestId('ribbon-update-btn');
        assert(/update and restart|opdatér og genstart/i.test(await ribbon.innerText()), 'Direct restart must remain visible');
        await page.evaluate(() => window.dispatchEvent(new Event('desk2d-store-close')));
        await page.waitForFunction(() => window.storeCalls.includes('installOnClose'), null, { timeout: 4000 });
        assert(!await page.getByTestId('update-close-btn').isVisible(), 'Normal close should not open a second dialog');
        const retry = await page.evaluate(() => window.storeCalls);
        assert(retry.join(',') === 'check,prefetch,installOnClose', 'Store close sequence: ' + retry.join(','));
        await page.reload({ waitUntil: 'load' });
        await page.evaluate(() => { window.storeAllow = true; });
        await page.getByTestId('ribbon-settings').click({ timeout: 10000 });
        await page.getByTestId('settings-check-updates-btn').click();
        await page.waitForFunction(() => window.storeArmed === true, null, { timeout: 5000 });
        await page.getByTestId('update-close-btn').click();
        await ribbon.click();
        await page.waitForFunction(() => window.storeCalls.includes('install'), null, { timeout: 4000 });
        assert(!await page.getByTestId('update-close-btn').isVisible(), 'Direct action must not ask twice');
        assert(await page.evaluate(() => !window.storeArmed && window.storeCalls.join(',') === 'check,prefetch,install'),
          'A single ribbon click should cancel the close hook and request restart once');
        return 'Verified receipt, error report, retry, automatic install on close and single-click restart';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      assert(guards.telemetry.consoleErrors.length === 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
