import assert from 'node:assert/strict';
import fs from 'node:fs';

// A 120 × 60 mm bracket and one DEFPOINTS line 4 m away (left by a nest or an imported drawing). DEFPOINTS never
// prints, but before the fix it still framed the plot: at 1:1 the PDF was empty and the sheet warning asked for
// 4100 mm, and at Fit the part was a dot. A drawing whose layers all have Plot off gave an empty PDF without a word.

const PT_PER_MM = 72 / 25.4;
const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };

/** Bounds (pt) of the strokes inside the model window of the first page, and the window itself. */
function modelInk(text) {
  const clip = /(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+) re W n/.exec(text);
  assert.ok(clip, 'The PDF has no model window');
  const [x, y, w, h] = clip.slice(1, 5).map(Number);
  const start = clip.index + clip[0].length;
  const body = text.slice(start, text.indexOf('\nQ', start));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, points = 0;
  for (const m of body.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)) {
    const px = Number(m[1]);
    const py = Number(m[2]);
    points++;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  return { window: { x, y, w, h }, points, width: maxX - minX, height: maxY - minY, minX, minY, maxX, maxY };
}

export default {
  id: 'plot_non_plotting_layers',
  title: 'PDF: objects on DEFPOINTS or Plot-off layers no longer push or shrink the drawing; a sheet where nothing prints says why and leads to Layers',
  commands: ['PLOT', 'PUBLISH', 'LAYER', 'EXPORTALLPDF'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const clickCmd = async (cmd, tab = 'Output') => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    const paper = () => page.getByRole('combobox', { name: /Paper Size/ });
    const scaleBox = () => page.getByRole('textbox', { name: /Plot Scale/ });
    const pdfButton = () => page.getByRole('button', { name: /Download Vector PDF/ });
    const openDrawing = async (name, layers, entities) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = name;
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.layers = [...fixture.document.layers.filter((l) => !layers.some((n) => n.name === l.name)), ...layers];
      fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A3)', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false,
        showTitleBlock: true, title: name.toUpperCase(), author: '', drawingNumber: '', revision: '' }];
      fixture.document.entities = entities;
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
    };
    const layer = (name, patch) => ({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...patch });
    const part = (id, layerName, w = 120, h = 60) => ({ ...base, id, type: 'polyline', layer: layerName, closed: true, vertices: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] });
    try {
      await ctx.startBlankViaRibbon(page);
      await openDrawing('Bracket B7', [layer('DEFPOINTS', { printable: false })], [
        part('part', '0'),
        { ...base, id: 'far', type: 'line', layer: 'DEFPOINTS', p1: { x: 4000, y: 3000 }, p2: { x: 4100, y: 3000 } },
      ]);
      const cameraBefore = (await getActiveDoc(page)).camera;

      await recordStep('1:1 on A3: no false sheet warning, and the PDF prints the bracket full size on the sheet', 'Output › Plot PDF › A3, 1:1 › Download Vector PDF', 'Dialog → file', async () => {
        await clickCmd('PLOT');
        assert.equal(await paper().inputValue(), 'A3');
        await scaleBox().fill('1:1');
        await waitRaf(page);
        assert.equal(await page.getByTestId('plot-sheet-fit').count(), 0,
          `A DEFPOINTS line still triggers the sheet warning: ${await page.getByTestId('plot-sheet-fit').innerText().catch(() => '')}`);
        assert.equal(await page.getByTestId('plot-nothing-to-print').count(), 0, 'A drawing that prints is reported as empty');
        const pdf = await download(() => pdfButton().click());
        const ink = modelInk(pdf.text);
        assert.ok(ink.points > 0, `${pdf.name}: nothing printed in the model window (the bracket was pushed off the sheet)`);
        assert.ok(Math.abs(ink.width / PT_PER_MM - 120) < 0.5 && Math.abs(ink.height / PT_PER_MM - 60) < 0.5,
          `${pdf.name}: the bracket is ${(ink.width / PT_PER_MM).toFixed(1)} × ${(ink.height / PT_PER_MM).toFixed(1)} mm, not 120 × 60 mm at 1:1`);
        assert.ok(ink.minX >= ink.window.x && ink.maxX <= ink.window.x + ink.window.w && ink.minY >= ink.window.y && ink.maxY <= ink.window.y + ink.window.h,
          `${pdf.name}: the bracket is not inside the sheet's drawing area`);
        return `${pdf.name}: bracket 120 × 60 mm inside the window, no sheet warning`;
      });

      await recordStep('Fit to Paper fills the sheet with the bracket, and the zoom on screen is unchanged', 'Output › Plot PDF › Plot Scale 0 › Download Vector PDF', 'Dialog → file', async () => {
        await clickCmd('PLOT');
        await scaleBox().fill('0');
        await waitRaf(page);
        const pdf = await download(() => pdfButton().click());
        const ink = modelInk(pdf.text);
        const expected = Math.min(ink.window.w, ink.window.h * 2) * 0.9;
        assert.ok(Math.abs(ink.width - expected) < 2, `${pdf.name}: Fit draws the bracket ${ink.width.toFixed(0)} pt wide, expected about ${expected.toFixed(0)} pt`);
        assert.deepEqual((await getActiveDoc(page)).camera, cameraBefore, 'Plotting changed the zoom on screen');
        return `${pdf.name}: bracket ${ink.width.toFixed(0)} pt of ${ink.window.w.toFixed(0)} pt window; camera unchanged`;
      });

      await openDrawing('Frames only', [layer('PARTS', { printable: false })], [part('p1', 'PARTS'), part('p2', 'PARTS', 40, 40)]);

      await recordStep('Nothing prints: the PDF dialog says why, offers no empty PDF and leads to Layers', 'Output › Plot PDF › Open Layers › Plot ✓ › Plot PDF', 'Dialog → panel → dialog → file', async () => {
        await clickCmd('PLOT');
        const alert = page.getByTestId('plot-nothing-to-print');
        await alert.waitFor({ state: 'visible', timeout: 3000 });
        assert.match(await alert.innerText(), /Nothing on this sheet prints.*Plot turned off.*DEFPOINTS.*In Layers, turn on Plot/s, 'The reason or the next step is missing');
        assert.equal(await pdfButton().isDisabled(), true, 'An empty PDF can still be downloaded');
        assert.equal(await page.getByText('✓ Drawing passed pre-export check').count(), 0, 'Green pre-check while nothing prints');
        // User Test R1 F4: the button was squeezed to two lines and stuck out of the alert.
        const box = await alert.boundingBox();
        const btn = await page.getByTestId('plot-open-layers').boundingBox();
        assert.ok(btn.x >= box.x && btn.x + btn.width <= box.x + box.width + 0.5 && btn.y + btn.height <= box.y + box.height + 0.5,
          `Open Layers sticks out of the alert: button ${JSON.stringify(btn)}, alert ${JSON.stringify(box)}`);
        assert.ok(btn.height < 30, `Open Layers wraps to more than one line (${btn.height.toFixed(0)} px high)`);
        await page.getByTestId('plot-open-layers').click();
        await waitRaf(page);
        await page.getByTestId('layer-manager').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await scaleBox().count(), 0, 'The PDF dialog stays open over Layers');
        await page.getByTestId('layer-manager').locator('.layer-card', { hasText: 'PARTS' }).locator('.print-check input').check();
        assert.equal((await getActiveDoc(page)).layers.find((l) => l.name === 'PARTS').printable, true, 'Plot was not turned on for PARTS');
        await clickCmd('PLOT');
        assert.equal(await page.getByTestId('plot-nothing-to-print').count(), 0, 'Still reported as empty after Plot was turned on');
        const pdf = await download(() => pdfButton().click());
        assert.ok(modelInk(pdf.text).points > 0, `${pdf.name}: the parts are still not printed`);
        return 'Reason + next step shown, Download disabled; Open Layers → Plot ✓ → the PDF prints the parts';
      });

      await recordStep('Plot off again: Publish PDF says the same and writes no empty file', 'Layers › Plot ☐ › Output › Publish PDF', 'Panel → dialog', async () => {
        const layers = page.getByTestId('layer-manager');
        assert.equal(await layers.isVisible(), true, 'Layers closed by itself after the PDF');
        await layers.locator('.layer-card', { hasText: 'PARTS' }).locator('.print-check input').uncheck();
        assert.equal((await getActiveDoc(page)).layers.find((l) => l.name === 'PARTS').printable, false, 'Plot was not turned off for PARTS');
        await clickCmd('PUBLISH');
        const alert = page.getByTestId('sheets-publish-nothing');
        await alert.waitFor({ state: 'visible', timeout: 4000 });
        assert.match(await alert.innerText(), /Nothing on this sheet prints/);
        assert.equal(await page.getByTestId('sheets-publish-btn').isDisabled(), true, 'Publish can still write an empty PDF');
        assert.equal(await page.getByTestId('sheets-publish-open-layers').isEnabled(), true, 'No way on from Publish PDF');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Publish: reason shown, button disabled, Open Layers enabled; Esc closes';
      });

      // User Test R1 F1: after 2D Nesting the PDF holds the sheets only, but the sheet warning measured the originals
      // 4.4 m away as well and asked for a scale that the PDF never needed.
      const shift = (e, dx, patch) => ({ ...e, ...patch, vertices: e.vertices.map((v) => ({ x: v.x + dx, y: v.y })) });
      const original = part('orig', '0');
      await openDrawing('Nested brackets', [layer('DEFPOINTS', { printable: false })], [
        original,
        shift(original, 4400, { id: 'copy', nestCopy: { run: 'n1', role: 'part', sourceIds: ['orig'], place: 1 } }),
        shift(part('frame', 'DEFPOINTS', 300, 200), 4380, { id: 'frame', nestCopy: { run: 'n1', role: 'sheet' } }),
      ]);

      await recordStep('After nesting, the PDF dialog shows the choice, and the warning and preview follow it; Download writes it', 'Output › Plot PDF › A3, 1:1 › Whole drawing / Sheets only › Download Vector PDF', 'Dialog → file', async () => {
        await clickCmd('PLOT');
        await scaleBox().fill('1:1');
        await waitRaf(page);
        assert.equal(await page.getByTestId('plot-nest-sheets').isChecked(), true, 'The PDF dialog does not start on Sheets only');
        assert.equal(await page.getByTestId('plot-sheet-fit').count(), 0,
          `The nested originals still trigger the sheet warning: ${await page.getByTestId('plot-sheet-fit').innerText().catch(() => '')}`);
        // R2 N1: Whole drawing holds the original 4.4 m away: the warning must say so before the click.
        await page.getByTestId('plot-nest-whole').check();
        await waitRaf(page);
        const fit = page.getByTestId('plot-sheet-fit');
        await fit.waitFor({ state: 'visible', timeout: 3000 });
        assert.match(await fit.innerText(), /needs 4,520 × 60 mm.*nothing of the drawing falls on the sheet, so the page would be empty/s,
          'The warning does not measure the whole drawing, or does not say the page would be empty (R3 N7)');
        await page.getByTestId('plot-nest-sheets').check();
        await waitRaf(page);
        assert.equal(await fit.count(), 0, 'The warning stays after going back to Sheets only');
        const pdf = await download(() => pdfButton().click());
        assert.equal(await page.getByTestId('confirm-dialog').count(), 0, 'The dialog already holds the answer, but it is asked again');
        const ink = modelInk(pdf.text);
        assert.ok(/_sheets_/.test(pdf.name), `Sheets only file name: ${pdf.name}`);
        assert.ok(Math.abs(ink.width / PT_PER_MM - 120) < 0.5 && Math.abs(ink.height / PT_PER_MM - 60) < 0.5,
          `${pdf.name}: the packed part is ${(ink.width / PT_PER_MM).toFixed(1)} × ${(ink.height / PT_PER_MM).toFixed(1)} mm, not 120 × 60 mm at 1:1`);
        assert.ok(ink.minX >= ink.window.x && ink.maxX <= ink.window.x + ink.window.w, `${pdf.name}: the packed part is off the sheet`);
        return `${pdf.name}: Sheets only first, no warning; Whole drawing warns 4,520 × 60 mm; Download writes the chosen sheets without a question`;
      });

      await recordStep('Export All as PDF: nothing prints in the selected drawing; the alert names the drawings and leads to its Layers', 'Output › All to PDF › only Frames only › Open Layers', 'Dialog → panel', async () => {
        await page.locator('.doc-tab', { hasText: 'Frames only' }).first().click();
        await waitRaf(page);
        await clickCmd('EXPORTALLPDF');
        const dlg = page.locator('.modal-card').filter({ has: page.getByTestId('batch-export-confirm-btn') });
        await dlg.waitFor({ state: 'visible', timeout: 4000 });
        for (const row of await dlg.locator('.batch-tab-row').all()) {
          const box = row.locator('input[type="checkbox"]');
          if (/Frames only/.test(await row.innerText())) await box.check();
          else await box.uncheck();
        }
        const alert = page.getByTestId('batch-export-nothing-to-print');
        await alert.waitFor({ state: 'visible', timeout: 3000 });
        assert.match(await alert.innerText(), /^Nothing in the selected drawings prints: .*In Layers, turn on Plot/s, 'The alert names a sheet or lacks the next step');
        assert.equal(await page.getByTestId('batch-export-confirm-btn').isDisabled(), true, 'An empty PDF can still be exported');
        // R3 N9: the button was squeezed to two lines and stuck out of the alert.
        const box = await alert.boundingBox();
        const btn = await page.getByTestId('batch-export-open-layers').boundingBox();
        assert.ok(btn.x >= box.x && btn.x + btn.width <= box.x + box.width + 0.5 && btn.y + btn.height <= box.y + box.height + 0.5,
          `Open Layers sticks out of the alert: button ${JSON.stringify(btn)}, alert ${JSON.stringify(box)}`);
        assert.ok(btn.height < 30, `Open Layers wraps to more than one line (${btn.height.toFixed(0)} px high)`);
        await page.getByTestId('batch-export-open-layers').click();
        await page.getByTestId('layer-manager').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await dlg.count(), 0, 'Export All as PDF stays open over Layers');
        assert.equal((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeTabName)), 'Frames only', 'Layers opened for another drawing');
        assert.ok(await page.getByTestId('layer-manager').locator('.layer-card', { hasText: 'PARTS' }).count() > 0, 'The PARTS layer is not in the Layers panel');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Alert names the selected drawings, Export disabled; Open Layers → the drawing\'s Layers with PARTS';
      });

      await recordStep('XREF with Plot-off layer (no host Plot-off layer) does not shrink PDF Fit; unloaded-only XREF warns instead of empty PDF', 'Open XREF drawing › Plot PDF Fit › Open unloaded XREF › Plot PDF alert', 'Dialog → file & alert', async () => {
        const makeXrefFixture = async (name, entities) => {
          const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
          fixture.document.name = name;
          fixture.document.activeSpace = 'model';
          fixture.document.settings.units = 'mm';
          // Host has ONLY printable layer 0 (no DEFPOINTS).
          fixture.document.layers = [layer('0', { printable: true })];
          fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A3)', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false,
            showTitleBlock: false, title: name.toUpperCase(), author: '', drawingNumber: '', revision: '' }];
          fixture.document.entities = entities;
          await page.getByTestId('file-open-input').setInputFiles({
            name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
          });
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
          await waitRaf(page);
        };

        await makeXrefFixture('XREF Plot Off Only', [
          part('plate', '0', 200, 100),
          {
            ...base, id: 'xr_np', type: 'xref', layer: '0', name: 'XR_NP', fileName: 'xr_np.dxf',
            position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, loaded: true, opacity: 0.7,
            layers: [layer('XR_VIS', { printable: true }), layer('XR_NP', { printable: false })],
            entities: [
              { ...base, id: 'xv', type: 'line', layer: 'XR_VIS', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
              { ...base, id: 'xnp', type: 'line', layer: 'XR_NP', p1: { x: 9000, y: 9000 }, p2: { x: 9100, y: 9000 } },
            ],
          },
        ]);
        await clickCmd('PLOT');
        await scaleBox().fill('0');
        await waitRaf(page);
        const pdf = await download(() => pdfButton().click());
        const ink = modelInk(pdf.text);
        assert.ok(ink.width > ink.window.w * 0.6, `XREF Plot-off layer shrank plate to ${ink.width.toFixed(1)} pt of ${ink.window.w.toFixed(1)} pt`);

        await makeXrefFixture('Unloaded XREF Only', [
          {
            ...base, id: 'xr_unl', type: 'xref', layer: '0', name: 'XR_UNL', fileName: 'xr_unl.dxf',
            position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, loaded: false, opacity: 0.7,
            entities: [{ ...base, id: 'ul', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } }],
          },
        ]);
        await clickCmd('PLOT');
        const alert = page.getByTestId('plot-nothing-to-print');
        await alert.waitFor({ state: 'visible', timeout: 3000 });
        assert.equal(await pdfButton().isDisabled(), true, 'Unloaded-only XREF still allowed downloading an empty PDF');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return `XREF Plot-off Fit width=${ink.width.toFixed(0)} pt; unloaded-only XREF warned and blocked empty PDF`;
      });
    } finally {
      await context.close();
    }
  },
};
