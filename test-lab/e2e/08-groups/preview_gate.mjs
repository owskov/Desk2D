import { deepStrictEqual } from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Preview commands in the Command Line while Preview is off (default program).
 * Typed with the keyboard, clicked with the mouse:
 * - the suggestion list never offers a Preview command;
 * - a typed Preview command (or its alias) does not start: a short notice explains it and its
 *   "Turn on Preview" button turns Preview on and then starts the command with one click;
 * - Core commands and aliases still run, and Enter (repeat) cannot replay a Preview command after Preview was turned off;
 * - a drawing with a Preview object (a table) still shows, saves and reopens with Preview off.
 * Set PREVIEW_GATE_REVIEW_DIR to keep screenshots (1280 and 1920 px, English and Danish).
 */
const PREVIEW_ONLY = ['TABLE', 'GCODEOUT', 'SKETCHDIM', 'SPLITPARTS', 'QDIM', 'CUTLIST'];
// Moved from Preview to the standard workspace: offered with Preview off (Laser Clean, Nest on Remnant, Find Blocks, scripts, LISP, JS macro, aliases).
const GRADUATED = [['LASERC', 'LASERCLEAN'], ['NESTREM', 'NESTREMNANT'], ['FINDBL', 'FINDBLOCKS'], ['SCRIP', 'SCRIPT'], ['APPLO', 'APPLOAD'], ['JSR', 'JSRUN'], ['ALIASED', 'ALIASEDIT']];

export default {
  id: 'preview_gate',
  title: 'Preview off: Preview commands are not suggested, a typed one explains itself and starts after one click on "Turn on Preview"',
  commands: ['TABLE', 'GCODEOUT', 'OPTIONS'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const shotDir = process.env.PREVIEW_GATE_REVIEW_DIR || '';

    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const shot = async (name) => {
        if (!shotDir) return;
        fs.mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, `${viewport.width}-${name}.png`) });
      };
      const cli = page.getByTestId('cli-input');
      // Real keystrokes, as a user types them.
      const typeCommand = async (text, submit = true) => {
        await cli.click();
        await cli.fill('');
        await page.keyboard.type(text, { delay: 15 });
        if (submit) await page.keyboard.press('Enter');
        await waitRaf(page);
      };
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const previewOn = () => page.evaluate(() => window.localStorage.getItem('desk2d_show_preview_features_v1') === '1');
      const bar = page.getByTestId('command-outcome-bar');
      const enableBtn = page.getByTestId('preview-gate-enable-btn');
      const noticeFor = async (cmd) => {
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        assert((await bar.getAttribute('data-outcome-cmd')) === cmd, `Expected the Preview notice for ${cmd}, got ${await bar.getAttribute('data-outcome-cmd')}`);
        await enableBtn.waitFor({ state: 'visible', timeout: 2000 });
      };
      const noModal = async (what) => {
        await page.waitForTimeout(250);
        assert((await page.locator('.modal-card').count()) === 0, `${what}: no dialog may open while Preview is off`);
        assert(!(await state()).activeCommand, `${what}: no command may start while Preview is off: ${JSON.stringify((await state()).activeCommand)}`);
      };
      const setPreviewInSettings = async (on) => {
        await page.locator('[data-testid="ribbon-settings"]').click();
        const toggle = page.locator('[data-testid="settings-preview-features-toggle"]');
        await toggle.waitFor({ timeout: 4000 });
        if (on) await toggle.check(); else await toggle.uncheck();
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await waitRaf(page);
      };
      const clickWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const tables = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'table');

      try {
        await ctx.recordStep(`Preview gate ${viewport.width}`, 'Command Line suggestions (Preview off)', 'Keyboard', async () => {
          await ctx.startBlankViaRibbon(page);
          for (const query of ['TAB', 'GCOD', 'NESTREM', 'SKETCHD', 'LASERC', 'SPLITP', 'SCRIP', 'JSR', 'QDI', 'CUTL']) {
            await typeCommand(query, false);
            await page.waitForTimeout(150);
            const names = (await page.locator('.cli-auto-name').allInnerTexts()).map((t) => t.trim());
            const offered = names.filter((n) => PREVIEW_ONLY.includes(n));
            assert(offered.length === 0, `"${query}" suggested Preview commands with Preview off: ${offered.join(', ')}`);
          }
          for (const [query, name] of GRADUATED) {
            await typeCommand(query, false);
            await page.waitForTimeout(150);
            const names = (await page.locator('.cli-auto-name').allInnerTexts()).map((t) => t.trim());
            assert(names.includes(name), `"${query}" must offer the standard command ${name} with Preview off, got ${names.join(', ')}`);
          }
          // The exact name of a Preview command gets no list of look-alikes (User Test R2).
          for (const exact of ['TABLE', 'GCODE']) {
            await typeCommand(exact, false);
            await page.waitForTimeout(150);
            assert((await page.locator('.cli-auto-item').count()) === 0, `Typing "${exact}" with Preview off must not open a suggestion list`);
          }
          await typeCommand('LIN', false);
          await page.locator('.cli-auto-name', { hasText: /^LINE$/ }).first().waitFor({ timeout: 3000 });
          await page.keyboard.press('Escape');
          await cli.fill('');
          return 'No Preview command is suggested; LINE still is';
        });

        await ctx.recordStep(`Preview gate ${viewport.width}`, 'Typed TABLE and alias GCODE (Preview off)', 'Notice + button, nothing starts', async () => {
          await typeCommand('TABLE');
          await noticeFor('TABLE');
          await noModal('Typed TABLE');
          assert((await enableBtn.innerText()).trim() === 'Turn on Preview', `Button text: ${await enableBtn.innerText()}`);
          const text = await bar.innerText();
          assert(/Preview feature/i.test(text) && /Preview is turned off/i.test(text), `Notice text: ${text}`);
          const logs = (await state()).lastLogs.join('\n');
          assert(/TABLE is a Preview feature .*Turn on Preview.*Show Preview \/ Experimental Features/s.test(logs), `History line: ${logs}`);
          assert(!(await previewOn()), 'Typing a Preview command must not turn Preview on by itself');
          await shot('notice-TABLE-en');
          await typeCommand('GCODE');
          await noticeFor('GCODEOUT');
          await noModal('Typed alias GCODE');
          // Core commands and aliases keep working with the notice on screen.
          const before = (await getActiveDoc(page)).entities.length;
          await typeCommand('REC');
          // The next command replaces the notice, so it never stays under a running tool (User Test R1, finding 3).
          await enableBtn.waitFor({ state: 'detached', timeout: 2000 });
          for (const input of ['-60,-60', '-30,-40']) await typeCommand(input);
          assert((await getActiveDoc(page)).entities.length === before + 1, 'Core alias REC must still draw a rectangle');
          return 'TABLE and GCODE explained with a button; REC still draws';
        });

        await ctx.recordStep(`Preview gate ${viewport.width}`, 'TABLE typed while LINE waits (Preview off)', 'LINE keeps running, notice explains TABLE', async () => {
          await typeCommand('LINE');
          await clickWorld(-80, -80);
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'LINE', null, { timeout: 3000 });
          await typeCommand('TABLE');
          await noticeFor('TABLE');
          assert((await state()).activeCommand?.name === 'LINE', 'LINE must keep waiting for its next point');
          assert((await page.locator('.modal-card').count()) === 0, 'No dialog may open while Preview is off');
          await shot('line-waiting-TABLE');
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 3000 });
          return 'Notice shown, LINE kept its point';
        });

        await ctx.recordStep(`Preview gate ${viewport.width}`, 'Notice -> "Turn on Preview" (mouse)', 'One click turns Preview on and starts TABLE', async () => {
          await typeCommand('TABLE');
          await noticeFor('TABLE');
          await enableBtn.click();
          const dialog = page.locator('.modal-card');
          await dialog.waitFor({ state: 'visible', timeout: 4000 });
          assert(await previewOn(), 'The button must turn on Preview (saved setting)');
          await shot('after-turn-on-TABLE-dialog');
          await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEENTITIES', null, { timeout: 4000 });
          await clickWorld(0, 0);
          await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 4000 });
          assert((await tables()).length === 1, 'The table was not placed after turning Preview on');
          return 'Preview on, Table dialog opened and the table was placed with a click';
        });

        await ctx.recordStep(`Preview gate ${viewport.width}`, 'Preview off again in Settings, Enter on an empty Command Line', 'Repeat must not replay TABLE', async () => {
          await setPreviewInSettings(false);
          assert(!(await previewOn()), 'Settings did not turn Preview off');
          assert((await tables()).length === 1, 'Turning Preview off must keep the table in the drawing');
          await cli.click();
          await cli.fill('');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await noticeFor('TABLE');
          await noModal('Enter (repeat TABLE)');
          return 'Enter shows the notice instead of replaying TABLE';
        });

        await ctx.recordStep(`Preview gate ${viewport.width}`, 'Save As .f2d and reopen (Preview off)', 'Preview object opens, shows and saves', async () => {
          const expected = await tables();
          assert(expected.length === 1, 'Expected exactly one placed table before Save As');
          const tab = await page.locator('.doc-tab.active').elementHandle();
          const originalLabel = await tab.innerText();
          assert(originalLabel.includes('*'), 'The placed table must mark its drawing as modified');
          const verify = page.getByTestId('file-notice-download-verified');
          assert(!await verify.isVisible(), 'An earlier download is still awaiting verification');
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
          await cli.press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('PreviewTable');
          await page.getByTestId('save-as-fmt-f2d').click();
          const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByTestId('save-as-confirm-btn').click()]);
          assert(download.suggestedFilename() === 'PreviewTable.f2d', `Saved as ${download.suggestedFilename()}`);
          const buffer = fs.readFileSync(await download.path());
          const saved = JSON.parse(buffer.toString('utf8')).document;
          deepStrictEqual(saved.entities.filter(e => e.type === 'table'), expected, 'Saved table differs from the drawing');

          // A normal browser Save As asks in the file notice. The drawing stays dirty until verification.
          await verify.waitFor({ state: 'visible', timeout: 6000 });
          assert((await verify.innerText()).trim() === 'Download verified', 'Expected the Download verified action');
          assert(!await page.locator('.modal-card:visible, [data-testid="confirm-dialog"]:visible').count(), 'Save As must not block drawing');
          assert(await tab.evaluate((el, label) => el.matches('.doc-tab.active') && el.innerText === label, originalLabel),
            'The same modified drawing must stay active until verification');
          assert((await page.getByTestId('file-notice').innerText()).includes('PreviewTable.f2d'), 'Wrong download awaiting verification');
          await verify.click({ timeout: 6000 });
          await verify.waitFor({ state: 'hidden', timeout: 6000 });
          await page.waitForFunction(el => el.isConnected && el.matches('.doc-tab.active') &&
            el.querySelector('.doc-tab-btn')?.textContent === 'PreviewTable.f2d', tab, { timeout: 6000 });

          // A distinct name forces the downloaded bytes to open in a new tab.
          const tabCount = await page.locator('.doc-tab').count();
          await page.getByTestId('file-open-input').setInputFiles({ name: 'PreviewTable-copy.f2d', mimeType: 'application/octet-stream', buffer });
          await page.waitForFunction(() => document.querySelector('.doc-tab.active .doc-tab-btn')?.textContent === 'PreviewTable-copy.f2d', null, { timeout: 6000 });
          assert(await page.locator('.doc-tab').count() === tabCount + 1, 'Expected a separate tab for the downloaded file');
          assert(!(await previewOn()), 'Preview must stay off on reopen');
          const actual = await tables();
          deepStrictEqual(actual, expected, 'Reopened table differs from the drawing');
          const [reopened] = actual;
          // Shown: the table's frame is drawn on the canvas.
          await typeCommand('ZE');
          const drawn = await page.evaluate(([x, y]) => {
            const s = window.__DESK2D_TEST__.worldToScreen(x, y, 0);
            const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
            const rect = canvas.getBoundingClientRect();
            const ctx2 = canvas.getContext('2d');
            const sx = Math.round(s.x * canvas.width / rect.width);
            const sy = Math.round(s.y * canvas.height / rect.height);
            const bg = Array.from(ctx2.getImageData(2, 2, 1, 1).data);
            const px = Array.from(ctx2.getImageData(sx - 3, sy - 3, 7, 7).data);
            let differ = 0;
            for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) > 60) differ++;
            return differ;
          }, [reopened.position.x, reopened.position.y]);
          assert(drawn > 0, 'The reopened table is not drawn at its corner');
          await shot('reopened-table-preview-off');
          return 'Download verified, complete table preserved in the file and drawn after reopening with Preview off';
        });

        await ctx.recordStep(`Preview gate ${viewport.width}`, 'Danish UI', 'Notice and button in Danish', async () => {
          await typeCommand('LANGUAGE da');
          await typeCommand('TABLE');
          await noticeFor('TABLE');
          assert((await enableBtn.innerText()).trim() === 'Slå Preview til', `Danish button: ${await enableBtn.innerText()}`);
          const text = await bar.innerText();
          assert(/Preview-funktion/.test(text) && /slået fra/.test(text), `Danish notice: ${text}`);
          await shot('notice-TABLE-da');
          await typeCommand('LANGUAGE en');
          return 'Danish notice and button';
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
    return { ok: true };
  },
};
