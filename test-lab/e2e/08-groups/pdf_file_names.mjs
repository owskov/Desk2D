import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-ark-filnavn-01: every PDF gets its own telling file name, and 1:2 and 1:5 are one click away.
// 1) Two named A4 sheets of one drawing give two names (Drawing_Sheet_A4.pdf), black and white adds _mono.
// 2) From Model: the whole drawing fitted keeps Drawing_A4.pdf, a fixed scale adds 1-2, a Window adds the area word.
// 3) Quick scales include 1:2 and 1:5, and the field shows the same ratio as the buttons (1:2, never 2).
// 4) PUBLISH keeps its names (Drawing_Sheet.pdf / Drawing.pdf) from the same rule.

export default {
  id: 'pdf_file_names',
  title: 'PDF file names: sheet name, area and scale in the name, _mono, and 1:2 / 1:5 quick scales shown as ratios',
  commands: ['PLOT', 'PUBLISH'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    page.setDefaultTimeout(9000);

    const openCmd = async (cmd) => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const downloadName = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), action()]);
      const bytes = fs.readFileSync(await dl.path());
      if (dl.suggestedFilename() === 'Beslag_Ramme_A4.pdf') {
        const pdf = bytes.toString('latin1');
        assert.match(pdf, /\/Title \(Ramme\) \/Parent/, 'The bookmark must use the sheet name');
        assert.match(pdf, /\/Title \(Nordfacade\) >>/, 'The PDF properties must use the typed title');
      }
      const head = bytes.subarray(0, 5).toString('latin1');
      assert.equal(head, '%PDF-', `${dl.suggestedFilename()} is not a PDF`);
      return dl.suggestedFilename();
    };
    const download = async () => {
      // The fixed Flange viewport deliberately excludes part of the plate.
      const consent = page.getByTestId('plot-crop-consent');
      if (await consent.isVisible()) await consent.check();
      return downloadName(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
    };
    const scaleField = () => page.getByRole('textbox', { name: /Plot Scale/ });

    const baseProps = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const rect = (prefix, x0, y0, x1, y1) => [
      { ...baseProps, id: `${prefix}1`, type: 'line', p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { ...baseProps, id: `${prefix}2`, type: 'line', p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { ...baseProps, id: `${prefix}3`, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { ...baseProps, id: `${prefix}4`, type: 'line', p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ];
    const sheet = (id, name, scale, camera) => ({
      id, name, paperSize: 'A4', orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: false,
      title: name === 'Ramme' ? 'Nordfacade' : '', author: '', drawingNumber: '', revision: '',
      viewports: [{ id: `vp-${id}`, x: 15, y: 15, width: 267, height: 180, scale, camera: { ...camera, zoom: 1 }, frozenLayers: [], locked: false }],
    });

    try {
      await ctx.startBlankViaRibbon(page);
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = 'Beslag';
      fixture.document.settings.units = 'mm';
      fixture.document.activeSpace = 'layout-flange';
      // A 360 x 220 mm plate with a 120 x 80 mm flange on it (synthetic).
      fixture.document.entities = [...rect('p', 0, 0, 360, 220), ...rect('f', 20, 20, 140, 100)];
      fixture.document.layouts = [
        sheet('layout-flange', 'Flange', 1, { x: 80, y: 60 }),
        sheet('layout-frame', 'Ramme', 2, { x: 180, y: 110 }),
      ];
      fixture.document.camera = { x: 180, y: 110, zoom: 2 };
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'Beslag.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Beslag', null, { timeout: 8000 });
      await waitRaf(page);

      await recordStep('1) Two named A4 sheets: own names, black and white adds _mono', 'Sheet Flange › Output › Plot › Download › Ramme › Download › Monochrome › Download', 'Dialog → PDF', async () => {
        await openCmd('PLOT');
        assert.equal(await page.getByTestId('plot-source-layout-flange').getAttribute('aria-checked'), 'true', 'Plot did not open on the sheet');
        const flange = await download();
        await openCmd('PLOT');
        await page.getByTestId('plot-source-layout-frame').click();
        await waitRaf(page);
        const frame = await download();
        await openCmd('PLOT');
        await page.getByTestId('plot-source-layout-frame').click();
        await page.getByRole('checkbox', { name: /Monochrome/ }).check();
        const mono = await download();
        assert.deepEqual([flange, frame, mono], ['Beslag_Flange_A4.pdf', 'Beslag_Ramme_A4.pdf', 'Beslag_Ramme_A4_mono.pdf']);
        return `${flange}, ${frame}, ${mono}`;
      });

      await recordStep('2) Model: whole drawing fitted keeps its name; fixed scale and Window are in the name; 1:2 shown as a ratio', 'Model › Plot › Fit › Download › 1:2 › Download › Window › Download › type 5', 'Dialog → Canvas → PDF', async () => {
        await page.getByTestId('space-tab-model').click();
        await waitRaf(page);
        await openCmd('PLOT');
        assert.equal(await page.getByTestId('plot-source-model').getAttribute('aria-checked'), 'true', 'Plot did not open on Model');
        await page.getByRole('checkbox', { name: /Monochrome/ }).uncheck();
        await page.getByTestId('plot-scale-preset-0').click();
        const whole = await download();

        await openCmd('PLOT');
        for (const p of [0, 1, 2, 5, 10, 20, 50, 100]) {
          assert.equal(await page.getByTestId(`plot-scale-preset-${p}`).count(), 1, `Missing quick scale ${p}`);
        }
        await page.getByTestId('plot-scale-preset-2').click();
        assert.equal(await scaleField().inputValue(), '1:2', 'Field must show the ratio the button shows');
        assert.equal(await page.getByTestId('plot-scale-preset-2').innerText(), '1:2');
        assert.equal(await page.getByTestId('plot-scale-preset-2').getAttribute('aria-pressed'), 'true');
        const scaled = await download();

        // The remembered scale is shown as a ratio when the dialog opens again, never as a bare number.
        await openCmd('PLOT');
        assert.equal(await scaleField().inputValue(), '1:2', 'Reopened Plot shows the scale as 2 instead of 1:2');
        await page.getByTestId('plot-area-pick-window').click();
        await waitRaf(page);
        const w1 = await worldToPagePoint(page, 10, 110);
        const w2 = await worldToPagePoint(page, 150, 10);
        await page.mouse.click(w1.x, w1.y);
        await waitRaf(page);
        await page.mouse.move(w2.x, w2.y, { steps: 4 });
        await page.mouse.click(w2.x, w2.y);
        await page.getByTestId('plot-area-window-size').waitFor({ state: 'visible', timeout: 4000 });
        const area = await download();

        // Typing 5 reads as 1:5 in the field and lights the 1:5 button.
        await openCmd('PLOT');
        await scaleField().fill('5');
        await scaleField().press('Tab');
        assert.equal(await scaleField().inputValue(), '1:5', 'Typed 5 must read 1:5 like the button');
        assert.equal(await page.getByTestId('plot-scale-preset-5').getAttribute('aria-pressed'), 'true');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        assert.deepEqual([whole, scaled, area], ['Beslag_A4.pdf', 'Beslag_1-2_A4.pdf', 'Beslag_area_1-2_A4.pdf']);
        return `${whole}, ${scaled}, ${area}; 1:2 and 1:5 shown as ratios`;
      });

      await recordStep('3) PUBLISH keeps Drawing_Sheet.pdf and Drawing.pdf', 'Output › Publish › 2 sheets › Download › 1 sheet › Download', 'Dialog → PDF', async () => {
        await page.getByTestId('space-tab-Flange').click();
        await waitRaf(page);
        await openCmd('PUBLISH');
        const pub = page.getByTestId('sheets-publish');
        await pub.waitFor({ state: 'visible', timeout: 5000 });
        const both = await downloadName(() => page.getByTestId('sheets-publish-btn').click());
        await pub.locator('label', { hasText: 'Ramme' }).locator('input[type="checkbox"]').uncheck();
        await waitRaf(page);
        const one = await downloadName(() => page.getByTestId('sheets-publish-btn').click());
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert.deepEqual([both, one], ['Beslag.pdf', 'Beslag_Flange.pdf']);
        return `${both}, ${one}`;
      });

      assert.equal(guards.telemetry.pageErrors.length, 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
