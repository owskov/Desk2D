import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// dwg-moenster-advarsel-01: a polar array saved as DWG saved without a word and opened as loose circles, so ARRAYEDIT
// could not change it, and Save All saved DWG tabs without asking. Now the array is kept in the DWG as Desk2D data on
// its circles: saving asks nothing, the history says other programs show the circles one by one, and the reopened
// array changes with ARRAYEDIT. Save All asks one question for the DWG tabs that lose something, before anything is
// written; Cancel saves nothing. Only synthetic drawings; downloads go to a temporary folder.
export default {
  id: 'array_dwg_saveall',
  title: 'Polar array kept through DWG and edited with ARRAYEDIT; Save All asks once for the DWG tabs that lose something',
  commands: ['CIRCLE', 'ARRAY', 'ARRAYEDIT', 'SAVEAS', 'OPEN', 'SPLINE', 'SAVEALL'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, waitRaf, worldToPagePoint } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-arraydwg-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      // No system Save dialog: the browser downloads into the temporary folder.
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const tool = async (cmd) => {
        const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await waitRaf(page);
      };
      const esc = async () => {
        for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await waitRaf(page); }
      };
      const circles = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle');
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const takeDownload = async (from) => {
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) { await confirmFinished(); await page.waitForTimeout(100); }
        assert(downloads.length > from, 'A file must be downloaded');
        const d = downloads[from];
        const file = path.join(tmp, 'out', String(from), d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return file;
      };
      const question = page.getByTestId('confirm-dialog');
      const asked = async (ms) => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          const text = await question.innerText({ timeout: 100 }).catch(() => '');
          if (text && !/Did the download finish\?/.test(text)) return text;
          await page.waitForTimeout(100);
        }
        return '';
      };
      const history = async () => {
        const expanded = page.getByTestId('cli-history-expanded');
        if (!await expanded.isVisible().catch(() => false)) await page.getByTestId('cli-history-toggle').click();
        await expanded.waitFor({ timeout: 3000 });
        const text = await expanded.innerText();
        await page.getByTestId('cli-history-toggle').click();
        return text;
      };
      // Opens the file in a new tab. The same file already open asks first; the steps here want another tab, so they
      // click "Open a second copy" as a user would.
      const openFile = async (file) => {
        const tabs = await page.locator('.doc-tab').count();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        const copy = page.getByTestId('file-notice-open-copy');
        await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length > n
          || !!document.querySelector('[data-testid="file-notice-open-copy"]'), tabs, { timeout: 15000 });
        if (await copy.isVisible().catch(() => false)) await copy.click();
        await page.waitForFunction(([n, name]) => document.querySelectorAll('.doc-tab').length > n
          && (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(name), [tabs, path.basename(file)], { timeout: 15000 });
        await waitRaf(page);
      };
      const saveAll = async () => {
        await page.getByTestId('ribbon-file-menu').click();
        await page.getByTestId('file-menu-save-all').click();
      };

      await recordStep('Polar array of a circle', 'Home > Circle (2 clicks); click circle > Home > Array > Polar > click center > Total Items 6 > Generate',
        'Noun-first ARRAY with canvas center pick', async () => {
          await page.getByTestId('ribbon-new').click();
          await page.getByTestId('cli-input').click();
          await tool('CIRCLE');
          await clickWorld(40, 0);
          await clickWorld(48, 0);
          await esc();
          assert((await circles()).length === 1, 'Two clicks with Circle must draw one circle');
          await clickWorld(48, 0);
          assert((await state()).selectionIds?.length === 1, 'Clicking the circle must select it');
          await tool('ARRAY');
          const panel = page.locator('[data-tool-panel="array"]');
          await panel.getByRole('button', { name: 'Polar', exact: true }).click();
          await waitRaf(page);
          await clickWorld(0, 0);
          await panel.getByLabel('Total Items').fill('6');
          await waitRaf(page);
          await page.getByTestId('array-submit-btn').click();
          await waitRaf(page);
          await esc();
          const cs = await circles();
          assert(cs.length === 6 && cs.every((c) => c.arrayMeta?.kind === 'polar' && c.arrayMeta.count === 6),
            `Expected 6 circles in one polar array, got ${cs.length}: ${JSON.stringify(cs.map((c) => c.arrayMeta?.kind ?? null))}`);
          return `6 circles in a polar array around ${Math.round(cs[0].arrayMeta.center.x)},${Math.round(cs[0].arrayMeta.center.y)}`;
        });

      let saved = '';
      await recordStep('Save as DWG keeps the array and asks nothing', 'Ctrl+Shift+S > DWG > Save; F2 history', 'No question when nothing is lost', async () => {
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Flange');
        await page.getByTestId('save-as-fmt-dwg').click();
        await page.getByTestId('save-as-confirm-btn').click();
        const text = await asked(1500);
        assert(!text, `Saving a kept array must not ask, got "${text.slice(0, 300)}"`);
        saved = await takeDownload(from);
        assert(path.basename(saved) === 'Flange.dwg' && fs.readFileSync(saved).subarray(0, 6).toString('latin1') === 'AC1015',
          `Expected Flange.dwg (AC1015), got ${path.basename(saved)}`);
        const log = await history();
        assert(/1 array stays editable in Desk2D\. Other CAD programs show its objects one by one\./.test(log),
          `The history must say the array is kept, got "${log.slice(-600)}"`);
        return 'No question; Flange.dwg; history: "1 array stays editable in Desk2D. Other CAD programs show its objects one by one."';
      });

      await recordStep('Open the DWG again and change the array with ARRAYEDIT', 'Open > Flange.dwg; type AE > click a circle > Total Items 8 > Update',
        'Round trip', async () => {
          await openFile(saved);
          let cs = await circles();
          assert(cs.length === 6 && new Set(cs.map((c) => c.arrayMeta?.arrayId)).size === 1 && cs.every((c) => c.arrayMeta?.kind === 'polar'),
            `The reopened circles must be one polar array, got ${JSON.stringify(cs.map((c) => c.arrayMeta?.kind ?? null))}`);
          await page.getByTestId('cli-input').fill('AE');
          await page.getByTestId('cli-input').press('Enter');
          const c = cs[1];
          await clickWorld(c.center.x + c.radius, c.center.y);
          const panel = page.locator('[data-tool-panel="array"]');
          await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 5000 });
          await panel.getByLabel('Total Items').fill('8');
          await waitRaf(page);
          await page.getByTestId('array-submit-btn').click();
          await waitRaf(page);
          await esc();
          cs = await circles();
          assert(cs.length === 8 && cs.every((x) => x.arrayMeta?.count === 8), `ARRAYEDIT must give 8 circles, got ${cs.length}`);
          const r = cs.map((x) => Math.round(Math.hypot(x.center.x, x.center.y))).filter((d) => d === 40);
          assert(r.length === 8, `All 8 circles must stay on the circle of radius 40, got ${cs.map((x) => Math.round(Math.hypot(x.center.x, x.center.y)))}`);
          return 'Reopened as 1 polar array of 6; ARRAYEDIT Total Items 8 → 8 circles on radius 40';
        });

      await recordStep('Save All asks once for the DWG tabs that lose something', 'Open > Flange.dwg (second copy) ×2, Home > Spline in each; File > Save All > Cancel; Save All > Also add .f2d files',
        'One question before anything is written', async () => {
          for (let i = 0; i < 2; i++) {
            await openFile(saved);
            await page.getByTestId('cli-input').click();
            await tool('SPLINE');
            // Inside the ring of circles, which the opened drawing is zoomed to.
            await clickWorld(-12, -10);
            await clickWorld(0, -4);
            await clickWorld(12, -10);
            await page.keyboard.press('Enter');
            await esc();
            const doc = await getActiveDoc(page);
            assert(doc.entities.some((e) => e.type === 'spline'), 'Three clicks and Enter with Spline must draw a spline');
          }
          const from = downloads.length;
          await saveAll();
          const text = await asked(6000);
          assert(/Save as DWG\?/.test(text) && /Not everything is kept in the DWG files:/.test(text),
            `Save All must ask one question first, got "${text.slice(0, 400)}"`);
          const named = text.match(/Flange[^\s(]*\.dwg \(/g) ?? [];
          assert(named.length === 2 && /spline/.test(text) && !/array/.test(text),
            `The question must name the two tabs with a spline and not the array tab, got "${text.slice(0, 400)}"`);
          assert(/Also add \.f2d files/.test(await page.getByTestId('confirm-dialog-confirm').innerText()), 'The question must offer the .f2d files');
          assert(downloads.length === from, 'Nothing may be saved before the user answers');
          await page.getByTestId('confirm-dialog-cancel').click();
          await page.waitForTimeout(800);
          assert(downloads.length === from, 'Cancel must save nothing');
          await saveAll();
          const again = await asked(6000);
          assert(/Not everything is kept in the DWG files:/.test(again), 'After Cancel, Save All asks again');
          await page.getByTestId('confirm-dialog-confirm').click();
          const zip = await takeDownload(from);
          const bytes = fs.readFileSync(zip);
          const names = [...bytes.toString('latin1').matchAll(/Flange[^\u0000-\u001f/]*?\.(?:dwg|f2d)/g)].map((m) => m[0]);
          const unique = [...new Set(names)].sort();
          // Four Flange tabs (saved, reopened and two copies) give four DWG files; the .f2d files are those of the two named.
          const asks = named.map((n) => n.replace(/ \($/, '').replace(/\.dwg$/, '.f2d')).sort();
          assert(unique.filter((n) => n.endsWith('.dwg')).length === 4 && JSON.stringify(unique.filter((n) => n.endsWith('.f2d'))) === JSON.stringify(asks),
            `The ZIP must hold 4 DWG files and the .f2d files of ${asks.join(', ')}, got ${unique.join(', ')}`);
          // The same drawings, answered once: the next Save All asks nothing.
          const next = downloads.length;
          await saveAll();
          const third = await asked(1500);
          assert(!third, `Save All must not ask again for answered drawings, got "${third.slice(0, 200)}"`);
          await takeDownload(next);
          return `Asked once: "${text.split('\n').find((l) => /Not everything/.test(l))?.slice(0, 200)}"; Cancel saved nothing; ZIP: ${unique.join(', ')}; next Save All asked nothing`;
        });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
