import assert from 'node:assert/strict';
import fs from 'node:fs';

// nybegynder-emne-01 (2): a first-time user draws a 600 × 200 mm shelf with two holes and opens Plot. The dialog used
// to start on Desk2D's automatic A3 sheet at Fit, and the title block said FIT. Now it starts on the smallest A sheet
// the shelf fits on at a common scale (A4 at 1:5), and the title block in the PDF says 1:5. A sheet or scale the user
// picks in the dialog is kept when the dialog opens again. A suggestion the user did not touch is not kept: it follows
// the drawing the next time, and the app does not offer to update the sheet with it.

const PT_PER_MM = 72 / 25.4;
const mediaMm = (text) => {
  const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
  assert.ok(box, 'The PDF has no MediaBox');
  return [Number(box[1]) / PT_PER_MM, Number(box[2]) / PT_PER_MM];
};
const pdfTexts = (text) => [...text.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1]);

export default {
  id: 'pdf_first_sheet',
  title: 'A new mm part opens Plot on the smallest A sheet at a common scale, the title block says the scale, and the user’s own choice is kept',
  commands: ['PLOT', 'RECTANG', 'CIRCLE'],
  async run(ctx) {
    const { clickRibbonTab, submitCli, waitRaf } = ctx;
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
    const paper = () => page.getByRole('combobox', { name: /Paper Size/ });
    const orientation = () => page.getByRole('combobox', { name: /Orientation/ });
    const scaleBox = () => page.getByRole('textbox', { name: /Plot Scale/ });
    const download = async () => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
      const bytes = fs.readFileSync(await dl.path());
      return { name: dl.suggestedFilename(), text: bytes.toString('latin1') };
    };
    const scaleOf = async () => {
      const raw = (await scaleBox().inputValue()).trim();
      const m = /^(?:1\s*:\s*)?([\d.]+)$/.exec(raw);
      return m ? Number(m[1]) : raw;
    };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await ctx.startBlankViaRibbon(page);
      await cli('RECTANG', '0,0', '600,200');
      await cli('CIRCLE', '80,100', '5');
      await cli('CIRCLE', '520,100', '5');

      await ctx.recordStep('First PDF of a new part', 'Output › Plot PDF', 'Mouse', async () => {
        await openPlot();
        assert.equal(await paper().inputValue(), 'A4', 'The PDF dialog does not start on A4 for a 600 × 200 mm shelf');
        assert.equal(await orientation().inputValue(), 'landscape', 'The shelf should lie on a landscape A4');
        assert.equal(await scaleOf(), 5, 'The PDF dialog does not start at 1:5');
        const pdf = await download();
        const [w, h] = mediaMm(pdf.text);
        assert.ok(Math.abs(w - 297) < 0.1 && Math.abs(h - 210) < 0.1, `${pdf.name}: the sheet is ${w.toFixed(1)} × ${h.toFixed(1)} mm, not A4`);
        const texts = pdfTexts(pdf.text);
        assert.ok(texts.includes('1:5'), `${pdf.name}: the title block does not say 1:5 (${texts.slice(0, 20).join(' | ')})`);
        assert.ok(!texts.includes('FIT'), `${pdf.name}: the title block still says FIT`);
        return `${pdf.name}: A4 landscape, 1:5 in the title block`;
      });

      await ctx.recordStep('A larger part gets a new suggestion', 'Plot PDF (untouched) › Download › RECTANG 2000 × 800 › Plot PDF', 'Mouse', async () => {
        // The first PDF used the suggestion untouched: it is not remembered as a choice, and the sheet is not offered an update.
        await page.waitForTimeout(600);
        assert.equal(await page.getByText('This PDF uses different settings from the sheet.').count(), 0,
          'An untouched suggestion made the app offer to update the sheet');
        if (await page.locator('.modal-overlay').count()) await page.keyboard.press('Escape');
        await cli('RECTANG', '0,300', '2000,1100');
        await openPlot();
        assert.equal(await paper().inputValue(), 'A4', 'The larger part should still start on A4');
        assert.equal(await scaleOf(), 10, 'The suggestion did not follow the larger part (expected 1:10)');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'A4 at 1:10 after the part grew; no sheet update offered';
      });

      await ctx.recordStep('The user’s own choice is kept', 'Plot PDF › A3, 1:2 › Download › Plot PDF again', 'Mouse', async () => {
        await openPlot();
        await paper().selectOption('A3');
        // The enlarged part is 2000 mm wide. Neither 1:1 nor 1:2 fits on A3.
        const consent = page.getByTestId('plot-crop-consent');
        const button = page.getByRole('button', { name: /Download Vector PDF/ });
        await scaleBox().fill('1:1');
        await waitRaf(page);
        assert.ok(await button.isDisabled(), 'A cropped PDF was offered without consent');
        await consent.check();
        assert.ok(await button.isEnabled(), 'Accepting the crop did not enable the download');
        await scaleBox().fill('1:2');
        await waitRaf(page);
        assert.ok(!await consent.isChecked() && await button.isDisabled(), 'Changing scale reused consent for a different crop');
        await consent.check();
        const pdf = await download();
        const [w] = mediaMm(pdf.text);
        assert.ok(Math.abs(w - 420) < 0.1, `${pdf.name}: the chosen A3 was not used (${w.toFixed(1)} mm wide)`);
        assert.ok(pdfTexts(pdf.text).includes('1:2'), `${pdf.name}: the chosen 1:2 is not in the title block`);
        if (await page.locator('.modal-overlay').count()) await page.keyboard.press('Escape');
        await waitRaf(page);
        await openPlot();
        assert.equal(await paper().inputValue(), 'A3', 'Reopening the PDF dialog replaced the chosen A3');
        assert.equal(await scaleOf(), 2, 'Reopening the PDF dialog replaced the chosen 1:2');
        assert.ok(!await consent.isChecked() && await button.isDisabled(), 'Reopening Plot reused the previous crop approval');
        await page.keyboard.press('Escape');
        return 'A3 and 1:2 kept on the next opening';
      });

      assert.ok(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
