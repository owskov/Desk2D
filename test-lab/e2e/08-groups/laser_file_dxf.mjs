// The Laser file (DXF) shortcut is held back: Core must not offer it on the ribbon or the command line. Export DXF stays
// the one way to a DXF and writes the whole drawing, dimension and sheets included, without asking and without changing
// the drawing. Only synthetic geometry; downloads go to a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default {
  id: 'laser_file_dxf',
  title: 'Core offers no Laser file (DXF) shortcut; Export DXF writes the part, its dimension and its sheets and leaves the drawing alone',
  commands: ['DXFOUT', 'RECTANG', 'CIRCLE', 'DIMLINEAR'],
  async run(ctx) {
    const { assert, recordStep, submitCli, waitRaf, clickRibbonTab, getActiveDoc } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laser-file-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    page.setDefaultTimeout(5000);
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const question = page.getByTestId('confirm-dialog');
      const bar = page.getByTestId('command-outcome-bar');
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        if (/Did the download finish\?/.test(await question.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const takeDownload = async (from) => {
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) { await confirmFinished(); await page.waitForTimeout(100); }
        assert(downloads.length > from, 'A file must be downloaded');
        const d = downloads[from];
        const file = path.join(tmp, String(from), d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return fs.readFileSync(file, 'utf8');
      };
      const count = (dxf, name) => (dxf.match(new RegExp(`\\r?\\n\\s*0\\r?\\n${name}\\r?\\n`, 'g')) ?? []).length;
      const unchanged = async () => {
        const doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'dimension').length === 1 && doc.layouts.length === 2,
          'The drawing itself lost its dimension or its sheets');
      };
      await ctx.startBlankViaRibbon(page);
      for (const t of ['RECTANG', '0,0', '600,200', 'CIRCLE', '100,100', '4', 'CIRCLE', '500,100', '4', 'DIMLINEAR', '0,0', '600,0', '300,-30']) {
        await submitCli(page, t);
        await waitRaf(page);
      }
      await page.keyboard.press('Escape');
      const start = await getActiveDoc(page);
      assert(start.entities.filter((e) => e.type === 'circle').length === 2 && start.entities.filter((e) => e.type === 'dimension').length === 1,
        'The shelf should have two holes and one dimension');

      await recordStep('No laser file shortcut', 'Output › LASERFILE', 'Core, 1280 px', async () => {
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DXFOUT"]').first().waitFor({ state: 'visible' });
        assert(await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: 'Laser file (DXF)' }).count() === 0, 'Output offers Laser file (DXF)');
        const from = downloads.length;
        await submitCli(page, 'LASERFILE');
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().lastLogs || [])
          .some((l) => /unknown command/i.test(l) && /LASERFILE/.test(l)), null, { timeout: 5000 });
        assert(!(await question.isVisible()) && downloads.length === from, 'LASERFILE did something');
        await unchanged();
        return 'no button, unknown command';
      });

      await recordStep('Export DXF', 'Output › Export DXF', 'Mouse', async () => {
        const from = downloads.length;
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DXFOUT"]').first().click();
        const dxf = await takeDownload(from);
        assert(count(dxf, 'DIMENSION') === 1 && count(dxf, 'VIEWPORT') > 0, 'Export DXF lost the dimension or the sheets');
        assert(count(dxf, 'CIRCLE') === 2 && count(dxf, 'LWPOLYLINE') + count(dxf, 'POLYLINE') >= 1, 'Export DXF lost the shelf or its holes');
        const text = await bar.innerText();
        assert(text.includes(downloads[from].suggestedFilename()) && /DXF AC10\d\d/.test(text), `No receipt for the DXF: "${text}"`);
        assert(await page.getByTestId('outcome-dxf-without-extras-btn').count() === 0, 'The result bar offers the laser shortcut');
        await unchanged();
        return 'shelf, 2 holes, dimension and sheets written';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
