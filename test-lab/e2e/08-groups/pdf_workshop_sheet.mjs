import assert from 'node:assert/strict';
import fs from 'node:fs';

// nybegynder-emne-02 (C): a user starts from the Parts & Workshop template (A3 at 1:1) and draws a 600 × 200 mm shelf.
// It does not fit A3 at 1:1, and the PDF dialog used to start on A3 at 1:1 with the shelf off the paper. Now the
// template's untouched sheet gets the same suggestion as a blank drawing: A4 at 1:5, and the title block says 1:5.
// A part that fits keeps the template's A3 at 1:1. A sheet the user touched is never changed (unit test in
// metricPaper.test.ts). Only synthetic geometry.

const PT_PER_MM = 72 / 25.4;
const pdfTexts = (text) => [...text.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1]);

export default {
  id: 'pdf_workshop_sheet',
  title: 'The untouched sheet of the Parts & Workshop template gets the metric sheet suggestion when the part does not fit at 1:1',
  commands: ['PLOT', 'RECTANG'],
  async run(ctx) {
    const { clickRibbonTab, submitCli, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    const cli = async (...inputs) => { for (const t of inputs) { await submitCli(page, t); await waitRaf(page); } };
    const openPlot = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const newWorkshop = async () => {
      await page.getByTestId('tabs-new-template-menu').click();
      await page.getByTestId('new-template-workshop-part-mm').click();
      await waitRaf(page);
      const doc = await getActiveDoc(page);
      assert.equal(doc.layouts[0].scale, 1, 'The Parts & Workshop template should start its sheet at 1:1');
    };
    const paper = () => page.getByRole('combobox', { name: /Paper Size/ });
    const scaleOf = async () => {
      const raw = (await page.getByRole('textbox', { name: /Plot Scale/ }).inputValue()).trim();
      const m = /^(?:1\s*:\s*)?([\d.]+)$/.exec(raw);
      return m ? Number(m[1]) : raw;
    };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }

      await ctx.recordStep('A shelf too large for 1:1', 'New from Template › Parts & Workshop › RECTANG › Plot PDF', 'Mouse', async () => {
        await newWorkshop();
        await cli('RECTANG', '0,0', '600,200');
        await openPlot();
        assert.equal(await paper().inputValue(), 'A4', 'The template sheet should get A4 for a 600 × 200 mm shelf');
        assert.equal(await scaleOf(), 5, 'The template sheet should get 1:5 for a 600 × 200 mm shelf');
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
        const text = fs.readFileSync(await dl.path()).toString('latin1');
        const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
        assert.ok(box && Math.abs(Number(box[1]) / PT_PER_MM - 297) < 0.1, 'The PDF is not on A4');
        assert.ok(pdfTexts(text).includes('1:5'), 'The title block does not say 1:5');
        await page.waitForTimeout(600);
        assert.equal(await page.getByText('This PDF uses different settings from the sheet.').count(), 0,
          'An untouched suggestion made the app offer to update the sheet');
        const doc = await getActiveDoc(page);
        assert.ok(doc.layouts[0].paperSize === 'A3' && doc.layouts[0].scale === 1, 'The PDF changed the template sheet itself');
        if (await page.locator('.modal-overlay').count()) await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'A4 at 1:5 in the PDF; the sheet itself stays A3 at 1:1';
      });

      await ctx.recordStep('A plate that fits keeps 1:1', 'New from Template › Parts & Workshop › RECTANG 180 × 100 › Plot PDF', 'Mouse', async () => {
        await newWorkshop();
        await cli('RECTANG', '0,0', '180,100');
        await openPlot();
        assert.equal(await paper().inputValue(), 'A3', 'A plate that fits at 1:1 should keep the template A3');
        assert.equal(await scaleOf(), 1, 'A plate that fits at 1:1 should keep the template 1:1');
        await page.keyboard.press('Escape');
        return 'A3 at 1:1 kept';
      });

      assert.ok(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
