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
        const title0 = await page.title();
        const m = /^(.+?) — Desk2D v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(title0);
        assert(m, `Title should be "<file> — Desk2D v<version>", got "${title0}"`);
        version = m[2];
        assert(!m[1].endsWith(' *'), `Fresh sample drawing must not be marked unsaved: "${title0}"`);

        // Draw one line with the mouse (Ribbon › Line, two clicks, Esc) → unsaved marker appears.
        await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Line$/i }).first().click();
        const p1 = await worldToPagePoint(page, 0, 0);
        const p2 = await worldToPagePoint(page, 40, 25);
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

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      assert(guards.telemetry.consoleErrors.length === 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
