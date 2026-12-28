import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { selectLanguage } from '../select-language.mjs';

// publicer-maaltjek-01: whoever prints several sheets is told when dimensions become unreadable, and one click in
// Plot never ruins another sheet. Facit from the synthetic fixtures in test-lab/fixtures/sheet-dim-check/: one
// dimension style (text 3.5) prints 3.5 mm at 1:1 and 0.7 mm at 1:5. Publish to PDF warns per sheet and still
// saves; Plot says before the click which other sheets a fix changes; where one shared dimension scale cannot suit
// 1:1 and 1:5, Plot offers the frame sheet's own dimensions only, as one Undo step. Heights are read from the PDF.

const PT_PER_MM = 72 / 25.4;
/** Printed text height (mm) of each dimension label in a PDF: Desk2D sets the font size so capitals are the height. */
function labelHeights(pdfText) {
  const out = {};
  for (const m of pdfText.matchAll(/\/F\d+ ([\d.]+) Tf [^\n]*?\((\d+\.\d+)\) Tj/g)) {
    (out[m[2]] ??= []).push(Number(((Number(m[1]) / PT_PER_MM) * 0.718).toFixed(2)));
  }
  return out;
}
const fixture = (name) => path.resolve(process.cwd(), 'test-lab/fixtures/sheet-dim-check', name);

export default {
  id: 'pdf_sheet_dim_check',
  title: 'Publish to PDF checks dimensions per sheet; Plot names the other sheets a dimension fix changes and fixes one sheet only when no shared scale fits',
  commands: ['PUBLISH', 'PLOT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(9000);

    // `as` opens the same fixture once more as a new, unfixed drawing.
    const openDxf = async (file, name = file) => {
      await page.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/dxf', buffer: fs.readFileSync(fixture(file)) });
      await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent?.includes(n), name, { timeout: 12000 });
      await waitRaf(page);
    };
    const toSheet = async (name) => {
      await page.getByTestId(`space-tab-${name}`).click();
      await page.waitForFunction((n) => document.querySelector('.space-tab.active')?.textContent?.includes(n), name, { timeout: 4000 });
      await waitRaf(page);
    };
    const openPlot = async () => {
      // The Output tab by its id, so the step works in every language.
      await page.locator('.ribbon-tab-btn[data-ribbon-tab="output"]').first().click();
      await waitRaf(page);
      await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first().click();
      await page.getByTestId('plot-live-preview').waitFor({ state: 'visible', timeout: 6000 });
      await waitRaf(page);
    };
    const closeModal = async () => {
      await page.keyboard.press('Escape');
      await page.locator('.modal-card').first().waitFor({ state: 'detached', timeout: 4000 }).catch(() => {});
      await waitRaf(page);
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return fs.readFileSync(await dl.path()).toString('latin1');
    };
    const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');

    try {
      await recordStep('Publish to PDF', 'Plot > All sheets in one PDF →', 'Warns per sheet, still saves (0.7 mm measured)', async () => {
        await openDxf('two-sheets-1-1-and-1-5.dxf');
        await toSheet('Flange A4 1-1');
        await openPlot();
        assert.equal(await page.getByTestId('plot-dim-legibility').count(), 0, 'Sheet 1 (1:1) prints its dimensions legibly');
        await page.getByTestId('plot-publish-all-btn').click();
        const check = page.getByTestId('sheets-publish-dim-check');
        await check.waitFor({ state: 'visible', timeout: 4000 });
        const items = await page.getByTestId('sheets-publish-dim-item').allInnerTexts();
        assert.equal(items.length, 1, `One sheet is named: ${items.join(' | ')}`);
        assert.match(items[0], /Frame A3 1-5 \(A3\), 1:5: text 0\.7 mm \(minimum 1\.8 mm\)/);
        assert.match(await check.innerText(), /on 1 of 2 sheets/);
        const btn = page.getByTestId('sheets-publish-btn');
        assert.ok(await btn.isEnabled(), 'The warning never blocks the export');
        const pdf = labelHeights(await download(() => btn.click()));
        assert.deepEqual(pdf['1500.00'], [0.7], `Frame dimension printed as warned: ${JSON.stringify(pdf)}`);
        assert.deepEqual(pdf['120.00'], [3.5], `Flange dimension printed 3.5 mm: ${JSON.stringify(pdf)}`);
        return `Publish named "${items[0]}" and saved the PDF (frame 0.7 mm, flange 3.5 mm)`;
      });

      await recordStep('Publish → Plot', 'Fix in Plot →', 'Says why one scale cannot suit both sheets, fixes this sheet only', async () => {
        await page.getByTestId('sheets-publish-dim-plot').first().click();
        await page.getByTestId('plot-dim-legibility').waitFor({ state: 'visible', timeout: 6000 });
        const conflict = await page.getByTestId('plot-dim-conflict').innerText();
        assert.match(conflict, /Flange A4 1-1.*\(1:1\).*17\.5 mm/, conflict);
        const fix = page.getByTestId('plot-dim-fix-btn');
        assert.equal(await fix.getAttribute('data-dim-fix'), 'sheetOnly');
        assert.equal((await fix.innerText()).trim(), 'Only the 3 dimensions on this sheet: dimension scale 5');
        const before = await dims();
        await fix.click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 4000 });
        assert.match(await page.getByTestId('plot-dim-fixed').innerText(), /Dimension scale 5 set on 3 dimensions on this sheet/);
        assert.equal(await page.getByTestId('plot-dim-legibility').count(), 0, 'Sheet 2 is legible after the fix');
        const after = await dims();
        const byId = new Map(before.map((d) => [d.id, d]));
        const changed = after.filter((d) => d.dimScale !== byId.get(d.id)?.dimScale);
        assert.equal(changed.length, 3, 'Exactly the three frame dimensions changed');
        assert.ok(changed.every((d) => d.dimScale === 5), 'Each got dimension scale 5');
        // One Undo step restores all three; the dialog shows the warning again.
        await page.getByTestId('plot-dim-undo-btn').click();
        await page.getByTestId('plot-dim-legibility').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal((await dims()).filter((d) => d.dimScale !== undefined).length, 0, 'One Undo removes all three');
        await page.getByTestId('plot-dim-fix-btn').click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 4000 });
        // The confirmation and its Undo stay with sheet 2: picking sheet 1 as print source does not show them there.
        const flangeId = (await getActiveDoc(page)).layouts.find((l) => l.name === 'Flange A4 1-1').id;
        await page.getByTestId(`plot-source-${flangeId}`).click();
        await page.waitForTimeout(300);
        assert.equal(await page.getByTestId('plot-dim-fixed').count(), 0, 'No fix confirmation on sheet 1, where nothing changed');
        assert.equal(await page.getByTestId('plot-dim-undo-btn').count(), 0, 'No Undo for sheet 2 on sheet 1');
        // Back on sheet 2 the note is there, but its Undo would now undo the sheet choice first: it is not offered.
        const frameId = (await getActiveDoc(page)).layouts.find((l) => l.name === 'Frame A3 1-5').id;
        await page.getByTestId(`plot-source-${frameId}`).click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await page.getByTestId('plot-dim-undo-btn').count(), 0, 'No inline Undo once another step came after the fix');
        assert.equal((await dims()).filter((d) => d.dimScale === 5).length, 3, 'The fix is still in the drawing');
        await closeModal();
        // Sheet 1 is untouched: its Plot shows no dimension warning.
        await toSheet('Flange A4 1-1');
        await openPlot();
        assert.equal(await page.getByTestId('plot-dim-legibility').count(), 0, 'Sheet 1 still prints 3.5 mm');
        return 'Conflict named (sheet 1 would get 17.5 mm); 3 frame dimensions got scale 5; one Undo; sheet 1 unchanged';
      });

      await recordStep('Publish to PDF', 'Plot > All sheets in one PDF →', 'After the fix: no warning, both sheets 3.5 mm in the PDF', async () => {
        await page.getByTestId('plot-publish-all-btn').click();
        await page.getByTestId('sheets-publish').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await page.getByTestId('sheets-publish-dim-check').count(), 0, 'No sheet is named any more');
        const pdf = labelHeights(await download(() => page.getByTestId('sheets-publish-btn').click()));
        for (const label of ['120.00', '80.00', '1500.00', '1000.00', '1300.00']) {
          assert.deepEqual(pdf[label], [3.5], `${label} printed at 3.5 mm: ${JSON.stringify(pdf)}`);
        }
        await closeModal();
        return 'Measured in the saved PDF: all five dimension texts 3.5 mm on both sheets';
      });

      await recordStep('Publish to PDF', 'Plot > All sheets in one PDF →', 'Six sheets: three lines, the rest folded', async () => {
        await openDxf('six-sheets-1-4-and-1-5.dxf');
        await toSheet('Frame 1');
        await openPlot();
        // The style fix (5) prints every sheet legibly: Plot names the other sheets it changes before the click.
        const fix = page.getByTestId('plot-dim-fix-btn');
        assert.equal(await fix.getAttribute('data-dim-fix'), 'style');
        const effects = await page.getByTestId('plot-dim-effects').innerText();
        assert.match(effects, /Also changes 5 other sheets: Detail 1-4 \(1:4\): text 0\.88 → 4\.4 mm/, effects);
        assert.match(effects, /\+2 more sheets/, effects);
        // The two sheets after the first three open under "+2 more sheets".
        const moreOthers = page.getByTestId('plot-dim-effects-more');
        await moreOthers.locator('summary').click();
        assert.equal(await moreOthers.locator('li').filter({ visible: true }).count(), 2, 'The other two sheets open under +2 more sheets');
        await page.getByTestId('plot-publish-all-btn').click();
        await page.getByTestId('sheets-publish-dim-check').waitFor({ state: 'visible', timeout: 4000 });
        assert.match(await page.getByTestId('sheets-publish-dim-check').innerText(), /on 6 of 6 sheets/);
        assert.equal(await page.getByTestId('sheets-publish-dim-item').filter({ visible: true }).count(), 3, 'Three sheets named in full');
        const more = page.getByTestId('sheets-publish-dim-more');
        assert.match(await more.locator('summary').innerText(), /\+3 more sheets/);
        await more.locator('summary').click();
        assert.equal(await page.getByTestId('sheets-publish-dim-item').filter({ visible: true }).count(), 6, 'All six after opening');
        await closeModal();
        return 'Publish: "on 6 of 6 sheets", 3 lines + "+3 more sheets"; Plot named the 5 other sheets before the click';
      });

      await recordStep('Sheets', 'Plot › Edit viewports… › viewport 1 to 1:50', 'The sheet card shows the scale that prints (1:50)', async () => {
        await openPlot();
        await page.getByTestId('plot-edit-viewports').click();
        await page.getByTestId('sheets-overview-grid').waitFor({ state: 'visible', timeout: 4000 });
        const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('sheets-overview-grid') });
        const lock = dialog.getByRole('checkbox', { name: 'Lock', exact: true }).first();
        if (await lock.isChecked()) await lock.uncheck();
        await dialog.getByRole('combobox', { name: 'Viewport 1 scale', exact: true }).selectOption('50');
        const pills = dialog.locator('.sheet-overview-card.active [data-testid="sheet-overview-scale"]');
        await pills.filter({ hasText: /^1:50$/ }).waitFor({ state: 'visible', timeout: 4000 });
        const labels = await pills.allInnerTexts();
        assert.deepEqual(labels, ['1:50'], `Sheet card scale: ${labels.join(', ')}`);
        await closeModal();
        return `sheet card shows ${labels.join(', ')}`;
      });

      await recordStep('Plot', 'Plot banner at 1280 px in Danish and German', 'Nothing cut off', async () => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await openDxf('two-sheets-1-1-and-1-5.dxf', 'two-sheets-again.dxf');
        for (const lang of ['da', 'de']) {
          await selectLanguage(page, lang);
          await toSheet('Frame A3 1-5');
          await openPlot();
          const card = await page.locator('.modal-card').first().boundingBox();
          for (const tid of ['plot-dim-conflict', 'plot-dim-fix-btn']) {
            const box = await page.getByTestId(tid).boundingBox();
            assert.ok(box && card && box.x >= card.x && box.x + box.width <= card.x + card.width + 0.5, `${tid} inside the dialog in ${lang}`);
          }
          if (lang === 'da') assert.match(await page.getByTestId('plot-dim-fix-btn').innerText(), /Kun de 3 mål på dette ark: målskala 5/);
          await closeModal();
        }
        await selectLanguage(page, 'en');
        return 'DA and DE at 1280 px: conflict line and button inside the dialog';
      });

      assert.equal(guards.telemetry.pageErrors.length, 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      assert.equal(guards.telemetry.consoleErrors.length, 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
