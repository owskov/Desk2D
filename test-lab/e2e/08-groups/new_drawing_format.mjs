import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A new drawing is a lossless Desk2D file (.f2d) by default, so its dimensions survive the first Ctrl+S.
// DWG and DXF stay deliberate choices: Save As still offers them, an opened DWG still saves as DWG and keeps its
// dimensions as dimensions, and a default type chosen in Settings is kept. Only synthetic drawings are used.
export default {
  id: 'new_drawing_format',
  title: 'New drawing saves as .f2d by default; opened DWG stays DWG; a Settings choice is kept',
  commands: ['NEW', 'DIMLINEAR', 'SAVE', 'SAVEAS', 'OPTIONS'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-newfmt-'));
    try {
      // Download-only browser: Save is a plain download, so the suggested file name is the format the user gets.
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const activeTitle = () => page.locator('.doc-tab.active').getAttribute('title');
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const dimensions = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
      const checkDimensions = (actual, expected) => {
        assert(actual.length === expected.length && actual.every(d => d.dimType === 'linear'), 'Wrong linear dimension count');
        for (const dim of expected) {
          const matches = actual.filter(other => ['p1', 'p2'].every(k =>
            Math.hypot(dim[k].x - other[k].x, dim[k].y - other[k].y) < 1e-6));
          assert(matches.length === 1, 'Expected one linear dimension at each original pair of endpoints');
        }
      };
      let firstDimension;
      const drawDimensionWithMouse = async (length = 60) => {
        const before = (await dimensions()).length;
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Dim$/i);
        await clickWorld(0, 0);
        await clickWorld(length, 0);
        await clickWorld(length / 2, -12);
        await page.keyboard.press('Escape');
        const dims = await dimensions();
        assert(dims.length === before + 1, `Expected one more dimension after three clicks, found ${dims.length - before}`);
        return dims[dims.length - 1];
      };
      // A browser download is no proof that the file reached the disk, so after a lossless save (.f2d) the app asks
      // "Download verified" and only then binds the tab to the file. It asks once it has fingerprinted the bytes,
      // which on a busy PC comes well after the download event. Wait for that question, as the user sees it, instead
      // of looking once: a missed question leaves the tab unbound, and reopening the file then adds a new tab
      // instead of offering "Open a copy".
      const saveWith = async (trigger, { verify = false } = {}) => {
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), trigger()]);
        const name = download.suggestedFilename();
        const file = path.join(tmp, name);
        await download.saveAs(file);
        if (verify) {
          await page.getByTestId('file-notice-download-verified').click({ timeout: 15000 });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().dirty === false, null, { timeout: 15000 });
        }
        return { name, file };
      };
      const ctrlS = () => page.getByTestId('cli-input').press('Control+s');

      await recordStep('New drawing saves as .f2d', 'Ribbon + New > Home > Dim > Ctrl+S', 'Mouse-first, fresh browser profile', async () => {
        await page.getByTestId('ribbon-new').click();
        assert(/^Drawing\d+\.f2d/.test(await activeTitle()), `New tab should be .f2d, got "${await activeTitle()}"`);
        const dim = await drawDimensionWithMouse();
        const saved = await saveWith(ctrlS, { verify: true });
        assert(/^Drawing\d+\.f2d$/.test(saved.name), `Ctrl+S on a new drawing downloaded "${saved.name}" instead of an .f2d file`);
        assert(!/loose lines/i.test(await page.getByTestId('file-notice').innerText().catch(() => '')), 'An .f2d save must not show the DWG loss notice');

        // Reopen the downloaded file as a user would, then edit the dimension in Properties.
        const tabsBefore = await page.locator('.doc-tab').count();
        await page.setInputFiles('[data-testid="file-open-input"]', saved.file);
        // The verified download is this tab's own file, so opening it switches to the tab. Open a second copy on
        // purpose, so the dimension below is read from the downloaded file and not from the tab still in memory.
        const openCopy = page.getByTestId('file-notice').getByTestId('file-notice-open-copy');
        await openCopy.waitFor({ timeout: 15000 });
        assert(await page.locator('.doc-tab').count() === tabsBefore, 'Opening the file just downloaded must switch to its tab, not add one');
        await openCopy.click();
        // Two tabs with the same name are numbered ("3. Drawing1.f2d"), so wait for the new tab itself.
        await page.waitForFunction(([n, name]) => document.querySelectorAll('.doc-tab').length === n + 1 &&
          (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(name), [tabsBefore, saved.name], { timeout: 15000 });
        const reopened = await dimensions();
        assert(reopened.length === 1, `The reopened .f2d must still hold one dimension object, found ${reopened.length}`);
        assert(Math.abs(reopened[0].p2.x - reopened[0].p1.x - (dim.p2.x - dim.p1.x)) < 1e-6, 'The reopened dimension changed its measured points');
        // Pick the dimension on its dimension line, beside the text, as a user would.
        const midX = (reopened[0].p1.x + reopened[0].p2.x) / 2;
        await clickWorld(midX - 15, reopened[0].textPos.y);
        await page.waitForFunction((id) => {
          const sel = window.__DESK2D_TEST__.getStateSummary().selectionIds;
          return sel.length === 1 && sel[0] === id;
        }, reopened[0].id, { timeout: 4000 });
        // The Properties dock may be collapsed to its edge tab; open it the way a user would.
        if (await page.getByTestId('dock-tab-props').getAttribute('aria-expanded') !== 'true') await page.getByTestId('dock-tab-props').click();
        const override = page.locator('input[placeholder="Auto value"]').first();
        await override.waitFor({ timeout: 4000 });
        await override.fill('60 EDIT');
        await page.keyboard.press('Tab');
        await page.waitForFunction(() => {
          const doc = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return doc.entities.some((e) => e.type === 'dimension' && e.textOverride === '60 EDIT');
        }, null, { timeout: 4000 });
        return `Ctrl+S downloaded ${saved.name}; after reopening, the dimension was still a dimension and its text was edited in Properties`;
      });

      await recordStep('Save As still offers DWG and DXF', 'Ctrl+Shift+S', 'Deliberate DWG choice', async () => {
        await page.keyboard.press('Escape');
        await page.getByTestId('ribbon-new').click();
        firstDimension = await drawDimensionWithMouse();
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-fmt-f2d').waitFor({ timeout: 4000 });
        assert(await page.getByTestId('save-as-fmt-f2d').getAttribute('aria-checked') === 'true', 'Save As on a new drawing must preselect .f2d');
        assert(await page.getByTestId('save-as-fmt-dwg').isVisible() && await page.getByTestId('save-as-fmt-dxf').isVisible(), 'Save As must still offer DWG and DXF');
        const tabBefore = (await activeTitle()).split(' ')[0];
        await page.getByTestId('save-as-filename-input').fill('Bracket');
        await page.getByTestId('save-as-fmt-dwg').click();
        // DWG can lose other content, so the dialog must not promise to switch this tab to the DWG.
        const rename = await page.locator('.check-row', { hasText: 'Bracket.dwg' }).innerText();
        assert(/if nothing is lost/i.test(rename), `The rename option must say it only applies without loss, got "${rename}"`);
        const saved = await saveWith(() => page.getByTestId('save-as-confirm-btn').click(), { verify: true });
        assert(saved.name === 'Bracket.dwg', `Save As DWG downloaded "${saved.name}"`);
        const notice = await page.getByTestId('file-notice').innerText().catch(() => '');
        assert(!/loose lines/i.test(notice), `A linear dimension stays a dimension in DWG, got "${notice.slice(0, 300)}"`);
        return 'Save As preselected .f2d, offered DWG and DXF and wrote Bracket.dwg without loose lines';
      });

      await recordStep('Opened DWG keeps its dimensions', 'Open file > Dim > Ctrl+S > reopen', 'DWG round trip', async () => {
        const dwgFile = path.join(tmp, 'Bracket.dwg');
        const tabsOpen = await page.locator('.doc-tab').count();
        await page.setInputFiles('[data-testid="file-open-input"]', dwgFile);
        await page.getByTestId('file-notice-open-copy').click();
        // Open a second copy explicitly to read the bytes back from disk.
        await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length === n + 1 &&
          (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('Bracket.dwg'), tabsOpen, { timeout: 15000 });
        const opened = await dimensions();
        assert(opened.length === 1 && opened[0].dimType === 'linear', `The DWG must open with its linear dimension, found ${JSON.stringify(opened.map(d => d.dimType))}`);
        checkDimensions(opened, [firstDimension]);
        const secondDimension = await drawDimensionWithMouse(30);
        assert(Math.abs(secondDimension.p2.x - firstDimension.p2.x) > 20, 'Expected two distinct measurements');
        const saved = await saveWith(ctrlS, { verify: false });
        assert(saved.name === 'Bracket.dwg', `Ctrl+S on an opened DWG saved "${saved.name}"`);
        const notice = await page.getByTestId('file-notice').innerText().catch(() => '');
        assert(!/loose lines/i.test(notice), `Linear dimensions stay dimensions in DWG, got "${notice.slice(0, 200)}"`);
        const tabsBefore = await page.locator('.doc-tab').count();
        await page.setInputFiles('[data-testid="file-open-input"]', saved.file);
        await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length === n + 1 &&
          (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('Bracket'), tabsBefore, { timeout: 15000 });
        const back = await dimensions();
        assert(back.length === 2 && back.every(d => d.dimType === 'linear'), `Reopened DWG must hold 2 linear dimensions, found ${JSON.stringify(back.map(d => d.dimType))}`);
        checkDimensions(back, [firstDimension, secondDimension]);
        return 'The opened DWG kept its dimension, Ctrl+S saved Bracket.dwg, and reopening it gave both dimensions back as dimensions';
      });

      await recordStep('A default chosen in Settings is kept', 'Ribbon Settings > Default New Drawing File Type', 'User picked DWG', async () => {
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="ribbon-settings"]').click();
        const select = page.locator('label', { hasText: 'Default New Drawing File Type' }).locator('select');
        await select.waitFor({ timeout: 4000 });
        assert(await select.inputValue() === 'f2d', 'Settings must show .f2d as the default for a fresh profile');
        await select.selectOption('dwg');
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        // Start Desk2D again in the same browser profile, as after a restart.
        const again = await context.newPage();
        await again.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
        await again.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 30000 });
        await again.getByTestId('ribbon-new').click();
        const title = await again.locator('.doc-tab.active').getAttribute('title');
        assert(/^Drawing\d+\.dwg/.test(title), `After choosing DWG and restarting, a new tab should be .dwg, got "${title}"`);
        await again.close();
        assert(!guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
        return 'The DWG choice survived a restart and new tabs used it';
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      await context.close();
    }
  },
};
