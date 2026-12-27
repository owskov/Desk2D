import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { selectLanguage } from '../select-language.mjs';

// fokus-pdf-01: real-browser verification of all four Plot/PDF fixes:
// 1) Imported DXF with tiny viewport previews Model space without mutating the sheet, warns with 1-click "Fit view to sheet" + Undo, suppresses bogus dim-scale, and Pre-Export Check flags it too.
// 2) Legible dimension text with tiny arrows enlarges only arrows (never blows up text), shows inline Undo, and warning buttons never clip at 1280px in DE/PL/DA.
// 3) Quick scale presets (Fit, 1:1, 1:10, 1:20, 1:50, 1:100) + free text entry right in Plot (no new modal).
// 4) Multi-sheet Publish drops double "(A3) (A3)", Export All as PDF removes contradictory text and defaults single-drawing filename to the drawing's name.

export default {
  id: 'fokus_pdf_fixes',
  title: 'Plot PDF: Model preview on tiny DXF viewport + Fit view to sheet, arrow-only dim fix + Undo + 1280px no-clip, scale presets, and multi-sheet labels/filename',
  commands: ['PLOT', 'PREEXPORTAUDIT', 'PUBLISH', 'EXPORTALLPDF'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    page.setDefaultTimeout(9000);

    const clickCmd = async (cmd, tab = 'Output') => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };

    const openDxf = async (relPath) => {
      const full = path.resolve(process.cwd(), relPath);
      await page.getByTestId('file-open-input').setInputFiles({
        name: path.basename(relPath),
        mimeType: 'application/dxf',
        buffer: fs.readFileSync(full),
      });
      await page.waitForFunction(
        (n) => document.querySelector('.doc-tab.active')?.textContent?.includes(n),
        path.basename(relPath),
        { timeout: 12000 },
      );
      await waitRaf(page);
    };

    const previewHasInkInsideSheet = async () => page.evaluate(() => {
      const c = document.querySelector('[data-testid="plot-live-preview"]');
      if (!(c instanceof HTMLCanvasElement)) return 0;
      const ctx2d = c.getContext('2d');
      if (!ctx2d) return 0;
      const { width, height } = c;
      const x0 = Math.round(width * 0.2);
      const y0 = Math.round(height * 0.15);
      const w = Math.round(width * 0.6);
      const h = Math.round(height * 0.55);
      const data = ctx2d.getImageData(x0, y0, w, h).data;
      let darkPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 210 || data[i + 1] < 210 || data[i + 2] < 210) darkPixels++;
      }
      return darkPixels;
    });

    try {
      await recordStep('1) Tiny DXF viewport: Plot from Model previews drawing without mutating sheet, Fit view to sheet + Undo, and Pre-Export Check flags it', 'Open r12-ac1009-sample.dxf › Output › Plot PDF', 'Dialog + Canvas', async () => {
        await openDxf('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf');
        const beforeDoc = await getActiveDoc(page);
        const origW = beforeDoc.layouts[0].viewports[0].width;
        assert.ok(origW < 15, `Expected tiny imported viewport (<15 mm), got ${origW}`);

        await clickCmd('PLOT');
        await page.getByTestId('plot-viewport-issue').waitFor({ state: 'visible', timeout: 5000 });
        const ink = await previewHasInkInsideSheet();
        assert.ok(ink > 150, `Expected visible drawing in Model preview, got only ${ink} non-white pixels`);

        // Opening Plot must NOT mutate the sheet without user click.
        const stillUnchanged = await getActiveDoc(page);
        assert.equal(stillUnchanged.layouts[0].viewports[0].width, origW, 'Opening Plot mutated Layout 1 without user click');

        // Clicking Fit view to sheet fixes Layout 1 in one step; Undo restores it cleanly.
        await page.getByTestId('plot-fit-viewport-btn').click();
        await page.getByTestId('plot-viewport-fixed').waitFor({ state: 'visible', timeout: 4000 });
        const afterFit = await getActiveDoc(page);
        assert.ok(afterFit.layouts[0].viewports[0].width > 200, `Expected fitted viewport >200 mm, got ${afterFit.layouts[0].viewports[0].width}`);

        await page.getByTestId('plot-viewport-undo-btn').click();
        await page.getByTestId('plot-viewport-issue').waitFor({ state: 'visible', timeout: 4000 });
        const afterUndo = await getActiveDoc(page);
        assert.equal(afterUndo.layouts[0].viewports[0].width, origW, 'Undo button did not restore original viewport');

        // Ctrl+Z while the Plot dialog stays open also restores the viewport in one step (User Test R1 bug #1).
        await page.getByTestId('plot-fit-viewport-btn').click();
        await page.getByTestId('plot-viewport-fixed').waitFor({ state: 'visible', timeout: 4000 });
        await page.keyboard.press('Control+z');
        await page.getByTestId('plot-viewport-issue').waitFor({ state: 'visible', timeout: 4000 });
        const afterCtrlZ = await getActiveDoc(page);
        assert.equal(afterCtrlZ.layouts[0].viewports[0].width, origW, 'Ctrl+Z in open Plot dialog did not restore original viewport');

        // Pre-Export Check also mentions the viewport issue and offers Fit view to sheet.
        await page.getByTestId('plot-open-precheck-btn').click();
        await page.getByTestId('preflight-sheetViewports').waitFor({ state: 'visible', timeout: 5000 });
        const vpText = await page.getByTestId('preflight-sheetViewports').innerText();
        assert.match(vpText, /Fit view to sheet/, `Pre-Export Check missing viewport fix: ${vpText}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Tools -> Pre-Export Check also works directly from a Paper Space sheet tab (User Test R2 bug #1).
        await page.locator('.space-tab:not(.active)').first().click();
        await waitRaf(page);
        await clickCmd('PREEXPORTAUDIT', 'Tools');
        await page.getByTestId('preflight-sheetViewports').waitFor({ state: 'visible', timeout: 5000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await page.locator('.space-tab').first().click();
        await waitRaf(page);
        return `Model preview ink=${ink}px, Fit -> ${Math.round(afterFit.layouts[0].viewports[0].width)}mm, Undo restored ${origW.toFixed(1)}mm, Pre-Export Check listed in Model & Paper Space`;
      });

      await recordStep('2 & 3) Scale presets + arrow-only dim fix + inline Undo + zero clipped buttons at 1280px (EN/DE/PL/DA)', 'Open r2000-ac1015-apartment.dxf › Output › Plot PDF', 'Dialog', async () => {
        await openDxf('test-lab/corpus/public/dxf/r2000-ac1015-apartment.dxf');
        await clickCmd('PLOT');
        await page.getByTestId('plot-scale-presets').waitFor({ state: 'visible', timeout: 5000 });

        // Quick scale presets: Fit, 1:1, 1:2, 1:5, 1:10, 1:20, 1:50, 1:100 + free custom scale (no new modal).
        for (const p of [0, 1, 2, 5, 10, 20, 50, 100]) {
          assert.equal(await page.getByTestId(`plot-scale-preset-${p}`).count(), 1, `Missing preset ${p}`);
        }
        await page.locator('.modal-plot select').first().selectOption('A3');
        await page.getByTestId('plot-scale-preset-20').click();
        assert.match(await page.getByTestId('plot-preview-meta').innerText(), /1:20/);
        await page.getByTestId('plot-scale-preset-0').click();
        assert.match(await page.getByTestId('plot-preview-meta').innerText(), /Fit/);
        const scaleInput = page.getByRole('textbox', { name: /Plot Scale/ });
        await scaleInput.fill('1:25');
        assert.match(await page.getByTestId('plot-preview-meta').innerText(), /1:25/);
        await page.getByTestId('plot-scale-preset-50').click();
        assert.match(await page.getByTestId('plot-preview-meta').innerText(), /1:50/);

        // Arrow-only fix: legible 2.8 mm text stays untouched while arrows enlarge; inline Undo restores it.
        const dimBanner = await page.getByTestId('plot-dim-legibility').innerText();
        assert.match(dimBanner, /arrows/i);
        assert.equal(await page.getByTestId('plot-dim-overlap-note').count(), 0, 'Arrow-only fix must not warn about overlapping texts');
        const beforeDim = await getActiveDoc(page);
        const origScale = beforeDim.dimStyle.scale;
        const origText = beforeDim.dimStyle.textHeight;
        const origArrow = beforeDim.dimStyle.arrowSize;

        await page.getByTestId('plot-dim-fix-btn').click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 4000 });
        const afterFix = await getActiveDoc(page);
        assert.equal(afterFix.dimStyle.scale, origScale, 'Arrow-only fix must NOT change overall dim scale');
        assert.equal(afterFix.dimStyle.textHeight, origText, 'Arrow-only fix must NOT enlarge readable text');
        assert.ok(afterFix.dimStyle.arrowSize > origArrow, 'Arrow-only fix must enlarge arrowSize');

        await page.getByTestId('plot-dim-undo-btn').click();
        await page.getByTestId('plot-dim-legibility').waitFor({ state: 'visible', timeout: 4000 });
        const afterUndo = await getActiveDoc(page);
        assert.equal(afterUndo.dimStyle.arrowSize, origArrow, 'Inline Undo did not restore arrowSize');

        // Ctrl+Z in open Plot dialog also undoes Enlarge arrows cleanly.
        await page.getByTestId('plot-dim-fix-btn').click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 4000 });
        await page.keyboard.press('Control+z');
        await page.getByTestId('plot-dim-legibility').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal((await getActiveDoc(page)).dimStyle.arrowSize, origArrow, 'Ctrl+Z in open Plot dialog did not restore arrowSize');

        // Verify zero clipped warning buttons at 1280px in German, Polish and Danish.
        const checkNoClipping = async (lang) => {
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await selectLanguage(page, lang);
          await page.locator('[data-ribbon-cmd="PLOT"], .qam-btn[title*="PDF"]').first().click();
          await page.locator('.modal-plot').waitFor({ state: 'visible', timeout: 5000 });
          await page.locator('.modal-plot select').first().selectOption('A3');
          await page.getByTestId('plot-scale-preset-50').click();
          await waitRaf(page);
          const clipped = await page.evaluate(() => {
            const out = [];
            for (const btn of document.querySelectorAll('.modal-plot .plot-precheck-chip .mini-btn')) {
              const r = btn.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) continue;
              if (btn.scrollWidth > btn.clientWidth + 2 || btn.scrollHeight > btn.clientHeight + 2) {
                out.push({ text: btn.textContent?.trim(), sw: btn.scrollWidth, cw: btn.clientWidth, sh: btn.scrollHeight, ch: btn.clientHeight });
              }
            }
            return out;
          });
          assert.deepEqual(clipped, [], `Clipped Plot warning buttons in ${lang} at 1280px: ${JSON.stringify(clipped)}`);
        };
        for (const lang of ['de', 'pl', 'da']) await checkNoClipping(lang);
        await page.keyboard.press('Escape');
        await selectLanguage(page, 'en');
        return `Presets 0/1/10/20/50/100 + 1:25 OK; arrowSize ${origArrow}->${afterFix.dimStyle.arrowSize} (text ${origText} unchanged, scale ${origScale} unchanged); 0 clipped buttons at 1280px (de/pl/da)`;
      });

      await recordStep('4) Multi-sheet Publish drops double "(A3) (A3)" and Export All as PDF fixes wording + single-drawing filename', '2-sheet drawing › Plot › Publish & Export All as PDF', 'Dialog', async () => {
        // Open a 2-sheet drawing whose sheets keep default names "Layout 1 (A3)" and "Layout 2 (A4)".
        await ctx.startBlankViaRibbon(page);
        const blank = await getActiveDoc(page);
        const twoSheetDoc = {
          ...blank,
          name: 'Workshop_Plan',
          entities: [
            { id: 'w1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
            { id: 'w2', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, p1: { x: 200, y: 0 }, p2: { x: 200, y: 120 } },
          ],
          layouts: [
            { ...blank.layouts[0], name: 'Layout 1 (A3)', paperSize: 'A3', title: 'Overview' },
            { ...blank.layouts[1], name: 'Layout 2 (A4)', paperSize: 'A4', title: 'Detail' },
          ],
        };
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Workshop_Plan.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: twoSheetDoc })),
        });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent?.includes('Workshop_Plan'), null, { timeout: 8000 });
        await waitRaf(page);

        await clickCmd('PLOT');
        await page.getByTestId('plot-publish-all-btn').click();
        await page.getByTestId('sheets-publish-name').waitFor({ state: 'visible', timeout: 5000 });
        const pubText = await page.locator('.modal-card').innerText();
        assert.match(pubText, /Layout 1 \(A3\)/);
        assert.match(pubText, /Layout 2 \(A4\)/);
        assert.doesNotMatch(pubText, /\(A3\)\s*\(A3\)|\(A4\)\s*\(A4\)/, `Double paper size still shown in Publish: ${pubText}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Open Export All as PDF and select only Workshop_Plan -> default filename is Workshop_Plan.
        await clickCmd('EXPORTALLPDF');
        await page.getByTestId('batch-export-dialog').waitFor({ state: 'visible', timeout: 5000 });
        const rows = page.getByTestId('batch-tab-checklist').locator('label.batch-tab-row');
        const rowCount = await rows.count();
        for (let i = 0; i < rowCount; i++) {
          const row = rows.nth(i);
          const want = /Workshop_Plan/.test(await row.innerText());
          if ((await row.locator('input').isChecked()) !== want) await row.locator('input').click();
        }
        await waitRaf(page);
        const fileNameVal = await page.getByTestId('batch-export-filename').inputValue();
        assert.equal(fileNameVal, 'Workshop_Plan', `Single selected drawing should use its own name, got "${fileNameVal}"`);
        const dialogText = await page.getByTestId('batch-export-dialog').innerText();
        assert.match(dialogText, /Also use each sheet's own colour and title block/);
        assert.match(await page.getByTestId('batch-own-paper-hint').innerText(), /always keep their own paper size and orientation/);
        await page.keyboard.press('Escape');
        return `Publish clean (no double paper size); Export All single-drawing filename="${fileNameVal}"`;
      });

      assert.deepEqual(guards.telemetry.consoleErrors, [], `Console errors: ${JSON.stringify(guards.telemetry.consoleErrors)}`);
      assert.deepEqual(guards.telemetry.pageErrors, [], `Page errors: ${JSON.stringify(guards.telemetry.pageErrors)}`);
    } finally {
      await context.close();
    }
  },
};
