import assert from 'node:assert/strict';

// pdf-tommer-papir (pdf-ark-filnavn-01, part 2): in an inch drawing the PDF dialog speaks inches.
// 1) Paper sizes, the sheet size and the fit warning are in inches; the first suggestion is Letter or Tabloid
//    (ANSI B) by the size of the drawing at the template's 1:1, not the large ArchD sheet.
// 2) A paper size the user chose is kept the next time (it wins over the suggestion).
// 3) Millimetre drawings are unchanged (automatic A4 for this part, mm).

export default {
  id: 'pdf_inch_paper',
  title: 'PDF dialog in inch drawings: inch paper sizes and warnings, Letter/Tabloid first, chosen paper kept, mm unchanged',
  commands: ['PLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, submitCli, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    page.setDefaultTimeout(9000);

    const openPlot = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await page.getByRole('combobox', { name: /Paper Size/ }).waitFor({ state: 'visible', timeout: 5000 });
      await waitRaf(page);
    };
    const paper = () => page.getByRole('combobox', { name: /Paper Size/ });
    const closePlot = async () => {
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const newDrawing = async (template, w, h) => {
      await page.keyboard.press('Escape');
      await page.locator('select.sample-select').selectOption(template);
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, `${w},${h}`);
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitRaf(page);
    };

    try {
      await recordStep('1) Small inch part: Letter first, paper and sheet in inches', 'Blank Imperial (in) › RECTANG 8x5 › Output › Plot', 'Dialog', async () => {
        await newDrawing('blank-in', 8, 5);
        assert.equal((await getActiveDoc(page)).settings.units, 'in');
        await openPlot();
        assert.equal(await paper().inputValue(), 'Letter', 'Inch drawing must suggest Letter for an 8 x 5 in part');
        const options = await paper().locator('option').allInnerTexts();
        assert.ok(options.includes('Letter (8.5 × 11 in)'), `Letter option not in inches: ${options.join(' | ')}`);
        assert.ok(options.every((o) => !/\bmm\b/.test(o)), `mm left in inch paper list: ${options.join(' | ')}`);
        const meta = await page.getByTestId('plot-preview-size').innerText();
        assert.match(meta, /11 × 8\.5 in/, `Sheet size not in inches: ${meta}`);
        assert.ok(!/\bmm\b/.test(await page.getByTestId('plot-page-margin').innerText()), 'Margins still in mm');
        await closePlot();
        return `Letter suggested; ${options.find((o) => o.startsWith('Letter'))}; ${meta.replace(/\s+/g, ' ').slice(0, 80)}`;
      });

      await recordStep('2) Larger inch part: Tabloid first; at 1:1 on Letter the warning speaks inches', 'Blank Imperial (in) › RECTANG 14x9 › Plot › Letter › 1:1', 'Dialog', async () => {
        await newDrawing('blank-in', 14, 9);
        await openPlot();
        assert.equal(await paper().inputValue(), 'ANSI B', 'A 14 x 9 in part must suggest Tabloid (ANSI B), not ArchD');
        assert.ok((await paper().locator('option:checked').innerText()).includes('Tabloid'), 'ANSI B should say Tabloid');
        await paper().selectOption('Letter');
        await page.getByTestId('plot-scale-preset-1').click();
        const warn = await page.getByTestId('plot-sheet-fit').innerText();
        assert.match(warn, /14 × 9 in/, `Fit warning not in inches: ${warn}`);
        assert.ok(!/\bmm\b/.test(warn.replace(/0 mm margin/, '')), `mm left in fit warning: ${warn}`);
        await closePlot();
        return warn.replace(/\s+/g, ' ').slice(0, 160);
      });

      await recordStep('3) Chosen paper wins over the suggestion', 'Plot › ArchD › Download › Plot again', 'Dialog → PDF → Dialog', async () => {
        await openPlot();
        await paper().selectOption('ArchD');
        await page.getByTestId('plot-scale-preset-0').click();
        await Promise.all([page.waitForEvent('download', { timeout: 12000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
        await waitRaf(page);
        await openPlot();
        assert.equal(await paper().inputValue(), 'ArchD', 'A chosen paper size must be kept next time');
        await closePlot();
        return 'ArchD kept after download';
      });

      await recordStep('4) Millimetre drawing unchanged', 'Blank Metric (mm) › RECTANG › Plot', 'Dialog', async () => {
        await newDrawing('blank-mm', 200, 120);
        await openPlot();
        assert.equal(await paper().inputValue(), 'A4', 'A 200 × 120 mm part must still get the metric A4 suggestion');
        const options = await paper().locator('option').allInnerTexts();
        assert.ok(options.includes('A4 (210 × 297 mm)'), `mm paper list changed: ${options.join(' | ')}`);
        assert.match(await page.getByTestId('plot-preview-size').innerText(), /297 × 210 mm/);
        await closePlot();
        return 'A4, mm labels unchanged';
      });

      assert.equal(guards.telemetry.pageErrors.length, 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
