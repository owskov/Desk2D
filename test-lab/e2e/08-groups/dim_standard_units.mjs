// Suite 08 · 8.G[dim_standard_units] — 2.5 mm ISO defaults for blank mm drawings,
// Quick setup m/cm choices, unit-switch adaptation vs one-click notice when dims exist,
// DIMSCALE command, and PDF too-large dimension warning + one-click fix.
export default {
  id: 'dim_standard_units',
  title: '2.5 mm dim defaults, m/cm Quick setup, unit switch notice, DIMSCALE & PDF too-large fix',
  commands: ['DIMLINEAR', 'TEXT', 'LEADER', 'DIMSCALE', 'UNITS', 'PLOT'],

  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, waitRaf } = ctx;

    await recordStep('Blank mm drawing starts with 2.5 mm dims, 3.5 mm TEXT and 0 PDF warnings at 1:1', 'Quick setup › Blank Metric (mm) › RECTANG + DIMLINEAR + TEXT + LEADER + PLOT', '1280x720 desktop', async () => {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      try {
        const setup = page.locator('#quick-setup');
        await setup.waitFor({ state: 'visible', timeout: 8000 });
        const unitOpts = await setup.getByTestId('startup-units-select').locator('option').evaluateAll((els) => els.map((e) => e.value));
        assert(unitOpts.includes('m') && unitOpts.includes('cm'), `Quick setup must offer m and cm, got ${unitOpts.join(',')}`);

        await setup.getByTestId('welcome-template-blank-mm').click();
        await setup.waitFor({ state: 'detached', timeout: 5000 });

        let doc = await getActiveDoc(page);
        assert(doc.dimStyle.textHeight === 2.5 && doc.dimStyle.arrowSize === 2.5, `Expected 2.5 mm dim defaults, got ${JSON.stringify(doc.dimStyle)}`);
        assert(doc.settings.textHeight === 3.5, `Expected 3.5 mm default text height, got ${doc.settings.textHeight}`);

        for (const inp of ['RECTANG', '0,0', '90,60']) await submitCli(page, inp);
        for (const inp of ['DIMLINEAR', '0,0', '90,0', '45,-12']) await submitCli(page, inp);
        for (const inp of ['TEXT', '10,30', 'PLATE']) await submitCli(page, inp);
        await submitCli(page, 'PLOT');
        await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 5000 });
        const scaleBox = page.getByRole('textbox', { name: /Plot Scale/ });
        await scaleBox.fill('1:1');
        await waitRaf(page);
        assert(await page.getByTestId('plot-dim-legibility').count() === 0, '2.5 mm dims should pass 1:1 PDF legibility without warning');
        await scaleBox.fill('1:10');
        const warning = page.getByTestId('plot-dim-legibility');
        await warning.waitFor({ state: 'visible' });
        assert((await warning.innerText()).includes('Text on paper'), 'The same warning must cover notes');
        await page.getByTestId('plot-dim-fix-btn').click();
        await warning.waitFor({ state: 'hidden' });
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.scale === 10 && doc.settings.textHeight === 35 && doc.entities.find(e => e.type === 'text')?.height === 35, 'Fix both the note and the next suggestion');
        await page.keyboard.press('Control+z');
        await warning.waitFor({ state: 'visible' });
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.scale === 1 && doc.settings.textHeight === 3.5 && doc.entities.find(e => e.type === 'text')?.height === 3.5, `One undo restores all sizes, got scale ${doc.dimStyle.scale}, next ${doc.settings.textHeight}, note ${doc.entities.find(e => e.type === 'text')?.height}`);
        // Redo is a canvas shortcut. Only Undo is available inside the PDF dialog.
        await page.keyboard.press('Escape');
        await page.locator('.modal-card').waitFor({ state: 'hidden', timeout: 5000 });
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.scale === 10 && doc.settings.textHeight === 35 && doc.entities.find(e => e.type === 'text')?.height === 35, 'One redo restores all sizes');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const checkRestored = async () => {
          const { settings, dimStyle, entities } = await getActiveDoc(page);
          const note = entities.find(e => e.type === 'text' && e.text === 'PLATE');
          const dimension = entities.find(e => e.type === 'dimension');
          assert(settings.units === 'mm' && settings.textHeight === 3.5 && note?.height === 3.5 &&
            dimStyle.scale === 1 && dimStyle.textHeight === 2.5 && dimStyle.arrowSize === 2.5 &&
            dimension?.p2.x === 90 && (dimension.dimScale ?? dimStyle.scale) === 1,
            'Undo must restore the 90 mm dimension, DIMSCALE 1, 2.5 mm text/arrows and 3.5 mm note/default');
          return { dim: dimStyle.textHeight, note: note.height };
        };
        const heights = await checkRestored();
        await submitCli(page, 'PLOT');
        const paper = page.getByRole('combobox', { name: /Paper Size/ });
        const orientation = page.getByRole('combobox', { name: /Orientation/ });
        const readFit = async (sheet) => {
          const preview = await page.getByTestId('plot-preview-meta').innerText();
          const factor = Number(preview.match(/≈(\d+(?:\.\d+)?):1/)?.[1]);
          assert(await paper.inputValue() === sheet && await orientation.inputValue() === 'landscape' &&
            await page.getByTestId('plot-scale-preset').inputValue() === '0' &&
            preview.includes(`${sheet} Landscape`) && preview.includes('Fit') && factor > 1,
            `Expected landscape ${sheet} with Fit enlargement, got ${preview}`);
          return factor;
        };

        // The automatic sheet fits this part without making its lettering too large.
        await scaleBox.fill('0');
        await waitRaf(page);
        const a4 = await readFit('A4');
        assert(heights.dim * a4 >= 1.8 && heights.note * a4 <= 8 && await warning.count() === 0 &&
          (await page.getByTestId('plot-precheck-chip').innerText()).includes('Drawing passed pre-export check'),
          `Expected legible dimensions and note at A4 Fit ≈${a4}:1`);

        // Enlarge both the dimension and the note past 8 mm before testing the fix.
        await paper.selectOption('A2');
        await orientation.selectOption('landscape');
        await page.getByTestId('plot-scale-preset').selectOption('0');
        await waitRaf(page);
        const a2 = await readFit('A2');
        assert(heights.dim * a2 > 8 && heights.note * a2 > 8, `Expected both heights above 8 mm at A2 Fit ≈${a2}:1`);
        const message = await warning.innerText();
        assert(await warning.getAttribute('data-dim-status') === 'tooLarge' && message.includes('Dimensions print too large') &&
          message.includes(`Text on paper at ≈${a2}:1`) && message.includes('too small: 0, too large: 1'),
          `Expected oversized dimension and one oversized note at the preview scale, got ${message}`);
        await page.getByTestId('plot-dim-fix-btn').click();
        const adjusted = await page.getByTestId('plot-dim-fixed').innerText();
        const finalFit = await readFit('A2');
        assert(adjusted.includes(`≈${finalFit}:1`), 'Success message must use the final fitted scale');
        const fixed = await getActiveDoc(page);
        const fixedNote = fixed.entities.find(e => e.type === 'text' && e.text === 'PLATE')?.height;
        const fixedDimension = fixed.entities.find(e => e.type === 'dimension');
        const fixedDim = fixed.dimStyle.textHeight * (fixedDimension.dimScale ?? fixed.dimStyle.scale);
        assert(fixedDim * finalFit >= 1.8 && fixedDim * finalFit <= 8 && fixedNote * finalFit >= 1.8 &&
          fixedNote * finalFit <= 8 && await warning.count() === 0, 'One click must make both heights legible');
        await page.keyboard.press('Control+z');
        await warning.waitFor({ state: 'visible' });
        await checkRestored();
        const fitSummary = `A4 Fit ≈${a4}:1 clean, A2 Fit ≈${a2}:1 too large, fixed ≈${finalFit}:1 (DIMSCALE ${fixed.dimStyle.scale}, note ${fixedNote} mm)`;
        console.log(`    [dim_standard_units] ${fitSummary}`);
        await page.keyboard.press('Escape');
        await page.locator('.modal-card').waitFor({ state: 'hidden', timeout: 5000 });

        // Unit switch on drawing with existing dimensions keeps dimStyle unchanged and shows one-click banner
        await submitCli(page, 'UNITS');
        await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('settings-units-select').selectOption('m');
        await page.locator('.modal-card .btn-primary').click();
        await page.locator('.modal-card').waitFor({ state: 'hidden', timeout: 5000 });

        doc = await getActiveDoc(page);
        assert(doc.settings.units === 'm', `Expected units=m, got ${doc.settings.units}`);
        assert(doc.dimStyle.textHeight === 2.5, `Existing dimStyle must stay unchanged without click, got ${doc.dimStyle.textHeight}`);

        const adaptBtn = page.getByTestId('file-notice-adapt-unit-sizes');
        await adaptBtn.waitFor({ state: 'visible', timeout: 4000 });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await getActiveDoc(page)).settings.units === 'mm' && !(await adaptBtn.isVisible()), 'Undo must dismiss the old unit offer');

        const mmView = (await getActiveDoc(page)).camera;
        await submitCli(page, 'UNITS');
        await page.getByTestId('settings-units-select').selectOption('in');
        await page.getByTestId('settings-convert-drawing').check();
        await page.locator('.modal-card .btn-primary').click();
        await page.locator('.modal-card').waitFor({ state: 'hidden' });
        doc = await getActiveDoc(page);
        const dim = doc.entities.find(e => e.type === 'dimension');
        assert(doc.settings.units === 'in' && Math.abs(dim.p2.x * 25.4 - 90) < 1e-6 &&
          Math.abs(doc.dimStyle.textHeight * 25.4 - 2.5) < 1e-6, 'Conversion scales coordinates and style together');
        const inchView = doc.camera;
        assert(Math.abs(inchView.zoom / mmView.zoom - 25.4) < 1e-8, 'Keep the same framing in inches');
        for (const [key, unit, view] of [['z', 'mm', mmView], ['y', 'in', inchView], ['z', 'mm', mmView]]) {
          await page.keyboard.press('Control+' + key);
          await waitRaf(page);
          const restored = await getActiveDoc(page);
          assert(restored.settings.units === unit &&
            ['x', 'y', 'zoom'].every(k => Math.abs(restored.camera[k] - view[k]) < 1e-8),
            'Undo and Redo must restore the view in ' + unit);
        }

        await submitCli(page, 'UNITS');
        await page.getByTestId('settings-units-select').selectOption('m');
        await page.locator('.modal-card .btn-primary').click();
        await adaptBtn.waitFor({ state: 'visible', timeout: 4000 });
        await adaptBtn.click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.name === 'ISO-M' && doc.dimStyle.textHeight === 0.25, `Expected ISO-M 0.25 after one-click adapt, got ${JSON.stringify(doc.dimStyle)}`);

        // Undo restores previous style
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.textHeight === 2.5, `Undo did not restore previous dimStyle, got ${doc.dimStyle.textHeight}`);

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
        return `Blank mm used ${heights.dim}/${heights.note} mm, passed 1:1 PDF, ${fitSummary}, preserved dims on mm->m until one-click adapt, and Undo restored`;
      } finally {
        await context.close();
      }
    });

    await recordStep('Quick setup in meters, DIMSCALE CLI, and PDF too-large warning + one-click fix', 'Quick setup › m › DIMSCALE › PLOT 1:10 too-large fix', '1280x800 desktop', async () => {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        const setup = page.locator('#quick-setup');
        await setup.waitFor({ state: 'visible', timeout: 8000 });
        await setup.getByTestId('settings-language-select').selectOption('sv');
        await setup.getByTestId('startup-units-select').selectOption('m');
        await waitRaf(page);
        // Verify Quick setup stays unclipped at 1280x800 even when the custom Blank drawing (m) chip wraps.
        const bodyBox = await setup.locator('.quick-setup-body').boundingBox();
        const usageBtns = await setup.locator('.usage-actions button').all();
        assert(bodyBox && usageBtns.length === 2, 'Expected both usage action buttons inside Quick setup');
        for (const btn of usageBtns) {
          const bb = await btn.boundingBox();
          assert(bb && bb.y >= bodyBox.y - 1 && bb.y + bb.height <= bodyBox.y + bodyBox.height + 1,
            `Quick setup button clipped at 1280x800 when meters chosen: btn=${JSON.stringify(bb)} body=${JSON.stringify(bodyBox)}`);
        }
        await setup.getByTestId('settings-language-select').selectOption('en');
        await waitRaf(page);
        await setup.locator('.btn-primary').click();
        await setup.waitFor({ state: 'detached', timeout: 5000 });

        let doc = await getActiveDoc(page);
        assert(doc.settings.units === 'm', `Expected meter drawing, got ${doc.settings.units}`);
        assert(doc.dimStyle.name === 'ISO-M' && doc.dimStyle.textHeight === 0.25, `Expected ISO-M 0.25, got ${JSON.stringify(doc.dimStyle)}`);
        assert(doc.settings.textHeight === 0.35, `Expected 0.35 m textHeight, got ${doc.settings.textHeight}`);

        // DIMSCALE command on CLI
        await submitCli(page, 'DIMSCALE');
        await submitCli(page, '2');
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.scale === 2 && doc.settings.textHeight === 0.7, `DIMSCALE 2 did not apply, got ${doc.dimStyle.scale}`);
        await submitCli(page, 'DIMSCALE');
        await submitCli(page, '1');
        doc = await getActiveDoc(page);
        assert(doc.dimStyle.scale === 1 && doc.settings.textHeight === 0.35, `DIMSCALE 1 did not apply, got ${doc.dimStyle.scale}`);

        // Draw 20 x 15 m site plan + dimension, check PDF at 1:100 (clean) and 1:20 (tooLarge -> 1-click fix)
        for (const inp of ['RECTANG', '0,0', '20,15']) await submitCli(page, inp);
        for (const inp of ['DIMLINEAR', '0,0', '20,0', '10,-2']) await submitCli(page, inp);

        await submitCli(page, 'PLOT');
        await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 5000 });
        const scaleBox = page.getByRole('textbox', { name: /Plot Scale/ });
        await scaleBox.fill('1:100');
        await waitRaf(page);
        assert(await page.getByTestId('plot-dim-legibility').count() === 0, 'Meter site plan should pass 1:100 without warning');

        await scaleBox.fill('1:20');
        const warn = page.getByTestId('plot-dim-legibility');
        await warn.waitFor({ state: 'visible', timeout: 4000 });
        assert((await warn.getAttribute('data-dim-status')) === 'tooLarge', 'Expected tooLarge status at 1:20 for 0.25 m text');
        await page.getByTestId('plot-dim-fix-btn').click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('plot-dim-legibility').count() === 0, 'Too-large warning must clear after one-click fix');
        await page.keyboard.press('Escape');
        await page.locator('.modal-card').waitFor({ state: 'hidden', timeout: 5000 });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
        return 'Meter Quick setup, DIMSCALE CLI, 1:100 pass, and 1:20 too-large one-click fix verified';
      } finally {
        await context.close();
      }
    });
  },
};
