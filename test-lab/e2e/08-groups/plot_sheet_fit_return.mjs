import assert from 'node:assert/strict';

// A 300 × 160 mm flange plotted at 1:1 on A4 does not fit: before the fix the PDF simply cut it off at the
// border and under the title block. The PDF dialog now says so and offers one-click fixes. Its pre-export
// chip names each item, opens the check on that item, and the way back restores every choice in the dialog.

export default {
  id: 'plot_sheet_fit_return',
  title: 'PDF dialog: a drawing that falls off the sheet is flagged with one-click fixes; the Pre-Export Check names the item and returns with the same choices',
  commands: ['PLOT', 'PREEXPORTAUDIT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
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
    const titleBox = () => page.getByRole('textbox', { name: /Drawing Title/ });
    const warning = () => page.getByTestId('plot-sheet-fit');
    try {
      await ctx.startBlankViaRibbon(page);
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
      fixture.document.name = 'Flange K3';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A4)', paperSize: 'A4', orientation: 'landscape', scale: 0, monochrome: false,
        showTitleBlock: true, title: 'FLANGE', author: '', drawingNumber: '', revision: '' }];
      fixture.document.entities = [
        { ...base, id: 'outline', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 160 }, { x: 0, y: 160 }] },
        // One item for the Pre-Export Check.
        { ...base, id: 'zero', type: 'line', p1: { x: 40, y: 40 }, p2: { x: 40, y: 40 } },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'Flange K3.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Flange K3');

      await recordStep('1:1 on A4 is flagged before export; each fix is one click', 'Output › Plot PDF › A4, 1:1 › Larger sheet / Smaller scale', 'Dialog → sheet', async () => {
        await openPlot();
        await scaleBox().fill('1:1');
        await warning().waitFor({ state: 'visible', timeout: 3000 });
        const text = await warning().innerText();
        assert.match(text, /needs 300 × 160 mm/, `Warning does not give the size the flange needs: ${text}`);
        assert.match(text, /title block/, `Warning does not mention the title block: ${text}`);
        assert.equal(await page.getByTestId('plot-fit-turn').count(), 0, 'Portrait is offered although 300 mm cannot fit a portrait A4');
        assert.equal(await page.getByText('✓ Drawing passed pre-export check').count(), 0, 'Green pre-check while the drawing falls off the sheet');
        await page.getByTestId('plot-fit-larger').click();
        assert.equal(await paper().inputValue(), 'A3', 'Larger sheet did not choose A3');
        assert.equal(await warning().count(), 0, 'Warning still shown on A3 at 1:1');
        await paper().selectOption('A4');
        await warning().waitFor({ state: 'visible', timeout: 3000 });
        await page.getByTestId('plot-fit-scale').click();
        assert.equal(await scaleBox().inputValue(), '2', 'Smaller scale did not set 1:2');
        assert.equal(await warning().count(), 0, 'Warning still shown at 1:2');
        // A tall part on a landscape sheet: the fix turns the sheet.
        await scaleBox().fill('1:1');
        await paper().selectOption('A3');
        await orientation().selectOption('portrait');
        await warning().waitFor({ state: 'visible', timeout: 3000 });
        await page.getByTestId('plot-fit-turn').click();
        assert.equal(await orientation().inputValue(), 'landscape', 'The turn fix did not turn the sheet back to landscape');
        assert.equal(await warning().count(), 0, 'Warning still shown after turning the sheet');
        return 'A4 1:1 flagged (needs 300 × 160 mm, title block named); A3, 1:2 and landscape each fix it in one click';
      });

      await recordStep('The pre-export chip names the item and comes back with the same choices', 'Plot PDF › Zero-length objects › ‹ Back to PDF dialog', 'Dialog → tool panel → dialog', async () => {
        await paper().selectOption('A4');
        await scaleBox().fill('1:2');
        await titleBox().fill('FLANGE K3 REV B');
        const item = page.getByTestId('plot-precheck-item-zeroLength');
        assert.match(await item.innerText(), /Zero-length objects \(1\)/, 'The chip does not name the zero-length item');
        await item.click();
        await waitRaf(page);
        assert.equal(await page.getByTestId('plot-sheet-fit').count() + await scaleBox().count(), 0, 'The PDF dialog is still open over the check');
        const banner = page.getByTestId('preflight-from-plot');
        await banner.waitFor({ state: 'visible', timeout: 4000 });
        assert.match(await banner.innerText(), /From the PDF dialog: Zero-length objects \(1\)/, 'The check does not say which item it was opened for');
        assert.match(await page.getByTestId('preflight-zeroLength').getAttribute('class'), /is-focused/, 'The item is not highlighted');
        await page.getByTestId('preflight-back-to-plot').click();
        await waitRaf(page);
        await scaleBox().waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await page.getByTestId('tool-panel-preflight').count(), 0, 'The check stays open behind the PDF dialog');
        assert.equal(await paper().inputValue(), 'A4', 'Paper not kept');
        assert.equal(await scaleBox().inputValue(), '1:2', 'Scale not kept');
        assert.equal(await titleBox().inputValue(), 'FLANGE K3 REV B', 'Title not kept');
        // Opening the PDF dialog again later on the same drawing keeps the choices too (pdf-dialog-skriftfelt-02).
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await openPlot();
        assert.equal(await titleBox().inputValue(), 'FLANGE K3 REV B', 'A later PDF dialog on the same drawing lost the title');
        assert.equal(await scaleBox().inputValue(), '1:2', 'A later PDF dialog on the same drawing lost the scale');
        await page.keyboard.press('Escape');
        assert.equal((await getActiveDoc(page)).entities.length, 2, 'The round trip changed the drawing');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Chip names "Zero-length objects (1)"; the check says so and highlights it; back restores A4, 1:2 and the edited title, also when the dialog is opened again';
      });

      await recordStep('Back on another drawing never brings this drawing\'s choices', 'Plot PDF › item › new tab › ‹ Back to PDF dialog', 'Dialog → tool panel → other tab → dialog', async () => {
        await openPlot();
        await scaleBox().fill('1:2');
        await titleBox().fill('FLANGE K3 REV C');
        await page.getByTestId('plot-precheck-item-zeroLength').click();
        await page.getByTestId('preflight-back-to-plot').waitFor({ state: 'visible', timeout: 4000 });
        await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName !== 'Flange K3', null, { timeout: 5000 });
        await waitRaf(page);
        const back = page.getByTestId('preflight-back-to-plot');
        assert.ok(await back.isVisible(), 'The check closed when another drawing became active');
        await back.click();
        await waitRaf(page);
        await scaleBox().waitFor({ state: 'visible', timeout: 4000 });
        assert.notEqual(await titleBox().inputValue(), 'FLANGE K3 REV C', 'Back on the new drawing restored the flange drawing\'s title');
        assert.notEqual(await scaleBox().inputValue(), '1:2', 'Back on the new drawing restored the flange drawing\'s scale');
        assert.notEqual((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).activeTabName, 'Flange K3', 'The PDF dialog switched back to the flange drawing');
        await page.keyboard.press('Escape');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Check opened on Flange K3, new tab, back: the PDF dialog opens fresh for the new drawing (no REV C title, no 1:2)';
      });
    } finally {
      await context.close();
    }
  },
};
