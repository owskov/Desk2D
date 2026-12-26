import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectLanguage } from '../select-language.mjs';

// A customer DXF with two sheets that each carry their own title block (CARIMBO) at the bottom. Before the
// fix the PDF dialog and Publish PDF both printed Desk2D's English title block on top of it, and the PDF
// dialog never said that the other sheet needs Publish PDF. Now Desk2D's block starts off on such sheets,
// both dialogs say why and can turn it on, the choice is kept with the drawing, and the labels follow the app.

const CUSTOMER_DXF = [
  0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
  0, 'SECTION', 2, 'BLOCKS',
  0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
  0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 300, 20, 12, 10, 410, 20, 12, 10, 410, 20, 40, 10, 300, 20, 40,
  0, 'TEXT', 8, '0', 10, 305, 20, 30, 40, 4, 1, 'CARIMBO FOLHA 1/2',
  0, 'TEXT', 8, '0', 10, 305, 20, 18, 40, 3, 1, 'REV B',
  0, 'ENDBLK',
  0, 'BLOCK', 8, '0', 2, '*Paper_Space0', 70, 0, 10, 0, 20, 0, 30, 0,
  0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 300, 20, 12, 10, 410, 20, 12, 10, 410, 20, 40, 10, 300, 20, 40,
  0, 'TEXT', 8, '0', 10, 305, 20, 30, 40, 4, 1, 'CARIMBO FOLHA 2/2',
  0, 'ENDBLK',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 0, 20, 0, 10, 120, 20, 0, 10, 120, 20, 60, 10, 0, 20, 60,
  0, 'CIRCLE', 8, '0', 10, 60, 20, 30, 30, 0, 40, 16,
  0, 'ENDSEC', 0, 'EOF',
].join('\n') + '\n';

const pageCount = (pdf) => (pdf.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;

export default {
  id: 'plot_own_title_block',
  title: 'PDF dialog & Publish PDF: no Desk2D title block on top of the sheet\'s own; one choice in both places; one click to all sheets; labels in the app language',
  commands: ['PLOT', 'PUBLISH'],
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
    const plotBox = () => page.getByTestId('plot-title-block');
    const publishBox = () => page.getByTestId('sheets-publish-title-block');
    const sheetChoices = async () => (await getActiveDoc(page)).layouts.map((l) => l.showTitleBlock);
    try {
      await ctx.startBlankViaRibbon(page);
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'SF-2041_revA.dxf', mimeType: 'application/dxf', buffer: Buffer.from(CUSTOMER_DXF),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'SF-2041_revA');
      assert.deepEqual(await sheetChoices(), [false, false], 'The customer sheets were opened with Desk2D\'s title block on');

      await recordStep('The PDF dialog starts without Desk2D\'s title block on a sheet with its own, says why, and leads to Publish PDF', 'Output › Plot PDF › All sheets in one PDF →', 'Dialog → dialog', async () => {
        await clickCmd('PLOT');
        assert.equal(await plotBox().isChecked(), false, 'Desk2D\'s title block is ticked on a sheet with its own');
        const hint = page.getByTestId('plot-own-title-block');
        assert.match(await hint.innerText(), /already has its own content/, 'No reason given for the unticked box');
        await plotBox().check();
        assert.match(await hint.innerText(), /printed over the sheet's own content/, 'No warning when ticking it anyway');
        await plotBox().uncheck();
        const link = page.getByTestId('plot-publish-all');
        assert.match(await link.innerText(), /has 2 sheets/, 'The PDF dialog does not say the drawing has 2 sheets');
        await page.getByTestId('plot-publish-all-btn').click();
        await waitRaf(page);
        await page.getByTestId('sheets-publish').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await plotBox().count(), 0, 'The PDF dialog stays open behind Publish PDF');
        return 'Box unticked with the reason; ticking warns; "All sheets in one PDF →" opens Publish PDF';
      });

      await recordStep('Publish PDF: 2 pages, the customer\'s title blocks once each and no Desk2D block', 'Publish PDF › Publish 2 sheets', 'Dialog → file', async () => {
        assert.equal(await publishBox().isChecked(), false, 'Publish ticks Desk2D\'s title block on sheets with their own');
        assert.match(await page.getByTestId('sheets-publish-own-title-block').innerText(), /printed without Desk2D's/);
        const pdf = await download(() => page.getByTestId('sheets-publish-btn').click());
        assert.equal(pageCount(pdf.text), 2, `Expected 2 pages in ${pdf.name}`);
        assert.equal(pdf.text.split('(CARIMBO FOLHA 1/2)').length - 1, 1, 'Sheet 1\'s own title block is not there exactly once');
        assert.equal(pdf.text.split('(CARIMBO FOLHA 2/2)').length - 1, 1, 'Sheet 2\'s own title block is not there exactly once');
        assert.doesNotMatch(pdf.text, /\(DRAWING TITLE\)|Generated by Desk2D/, 'Desk2D\'s title block is printed on top of the customer\'s');
        return `${pdf.name}: 2 pages, CARIMBO 1/2 and 2/2 once each, no Desk2D labels`;
      });

      await recordStep('Batch PDF with shared settings keeps the customer sheets on their own paper and without Desk2D\'s block', 'Output › All to PDF › Export', 'Dialog → file', async () => {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickCmd('EXPORTALLPDF');
        await page.getByTestId('batch-export-dialog').waitFor({ state: 'visible', timeout: 6000 });
        await page.getByTestId('batch-format-pdf-merged').click();
        // Only the customer drawing (the other open tabs are plain drawings that rightly get Desk2D's block).
        const rows = page.getByTestId('batch-tab-checklist').locator('label.batch-tab-row');
        for (let i = 0; i < await rows.count(); i++) {
          const row = rows.nth(i);
          const want = /SF-2041_revA/.test(await row.innerText());
          if ((await row.locator('input').isChecked()) !== want) await row.locator('input').click();
        }
        assert.match(await page.getByTestId('batch-own-paper-hint').innerText(), /keep their own paper size/, 'The batch dialog does not say that sheets keep their own paper');
        const pdf = await download(() => page.getByTestId('batch-export-confirm-btn').click());
        assert.ok(pdf.text.includes('(CARIMBO FOLHA 1/2)'), 'The customer title block is missing from the batch PDF');
        assert.doesNotMatch(pdf.text, /\(DRAWING TITLE\)/, 'Batch printed Desk2D\'s title block on the customer sheet');
        await page.keyboard.press('Escape');
        return `${pdf.name}: customer title block kept, no Desk2D block`;
      });

      await recordStep('Turned on in Publish PDF, it is on in the PDF dialog too; Undo turns it off again', 'Publish PDF › Include title block › Plot PDF › Ctrl+Z › Plot PDF tick › Download', 'Dialog → dialog → canvas', async () => {
        await clickCmd('PUBLISH');
        await publishBox().check();
        assert.deepEqual(await sheetChoices(), [true, true], 'Publish did not save the choice on the sheets');
        assert.match(await page.getByTestId('sheets-publish-own-title-block').innerText(), /printed over the sheet's own content/);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickCmd('PLOT');
        assert.equal(await plotBox().isChecked(), true, 'The PDF dialog does not show the choice made in Publish PDF');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await page.getByTestId('cad-scene-canvas').click({ position: { x: 400, y: 300 } });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert.deepEqual(await sheetChoices(), [false, false], 'Undo did not restore the sheets without Desk2D\'s title block');
        await clickCmd('PLOT');
        assert.equal(await plotBox().isChecked(), false, 'The PDF dialog still shows the undone choice');
        // Ticked in the PDF dialog, the downloaded sheet has Desk2D's block but Publish still uses the saved sheets.
        await plotBox().check();
        const plotPdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        assert.match(plotPdf.text, /\(DRAWING TITLE\)/, 'Plot with the box ticked has no Desk2D title block');
        assert.equal(plotPdf.text.split('(CARIMBO FOLHA 1/2)').length - 1, 1);
        assert.deepEqual(await sheetChoices(), [false, false], 'Downloading a PDF changed the saved sheets');
        await page.getByTestId('file-notice-update-layout').waitFor();
        await clickCmd('PUBLISH');
        assert.equal(await publishBox().evaluate(el => el.checked || el.indeterminate), false);
        const saved = await download(() => page.getByTestId('sheets-publish-btn').click());
        assert.doesNotMatch(saved.text, /Generated by Desk2D/);
        await page.keyboard.press('Escape');
        await clickCmd('PLOT');
        await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        await page.getByTestId('file-notice-update-layout').click();
        await waitRaf(page);
        assert.deepEqual(await sheetChoices(), [true, false]);
        await clickCmd('PUBLISH');
        assert.equal(await publishBox().evaluate(el => el.indeterminate), true);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert.deepEqual(await sheetChoices(), [false, false]);
        return 'Publish follows the sheets. Only Update Layout Sheet changes the first sheet, in one undo step';
      });

      await recordStep('Labels follow the app language', 'Sprog DA › Eksport › Publicér PDF › Medtag teknisk tegnehoved › Publicér', 'Dialog → file', async () => {
        await selectLanguage(page, 'da');
        await clickCmd('PUBLISH', 'Eksport');
        await publishBox().check();
        const pdf = await download(() => page.getByTestId('sheets-publish-btn').click());
        assert.match(pdf.text, /\(TEGNINGSTITEL\)/, 'The title block is not in Danish');
        assert.doesNotMatch(pdf.text, /\(DRAWING TITLE\)/, 'English title block in a Danish app');
        await page.keyboard.press('Escape');
        await selectLanguage(page, 'en');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Danish app: TEGNINGSTITEL in the PDF, no DRAWING TITLE';
      });

      await recordStep('Chinese labels on a Latin drawing embed the font', '语言 ZH › 输出 › PDF › 下载矢量 PDF', 'Dialog → file', async () => {
        // The drawing has no Chinese text, so only Desk2D's Chinese title block needs the bundled CJK font.
        await page.getByTestId('lang-toggle-btn').click();
        await page.getByTestId('lang-opt-zh').click();
        await page.waitForFunction(() => document.documentElement.lang.startsWith('zh'), null, { timeout: 3000 });
        await page.locator('[data-ribbon-tab="output"]').click();
        await waitRaf(page);
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
        await btn.click();
        await waitRaf(page);
        assert.equal(await plotBox().isChecked(), true, 'Sheet 1 should still print Desk2D\'s title block');
        const pdf = await download(() => page.getByRole('button', { name: /下载矢量 PDF/ }).click());
        assert.match(pdf.text, /\/CIDFontType0C/, 'The Chinese title block labels were not embedded (the CJK font was not loaded)');
        assert.doesNotMatch(pdf.text, /\/F5 [\d.]+ Tf/, 'A label depends on the reader\'s own Chinese font');
        assert.doesNotMatch(pdf.text, /\(DRAWING TITLE\)/, 'English title block in a Chinese app');
        await selectLanguage(page, 'en');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Chinese app, Latin drawing: the PDF embeds the CJK font subset for the title block, no /F5 reference';
      });
    } finally {
      await context.close();
    }
  },
};
