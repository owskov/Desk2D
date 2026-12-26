import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-alle-ark-01: "Export All as PDF" with nothing ticked. Before the fix a drawing with two sheets gave "1 page" in
// A3 landscape; only ticking "Include all layouts" and "Use each drawing's own layout & paper settings" gave the two
// sheets on their own paper. Now: every sheet the user set up is a page on its own paper and orientation, untouched
// default sheets are left out and the dialog says how many, the dialog's page count is the PDF's, and a new drawing's
// Layout 1 and Layout 2 print the same way. Publish PDF says the same about left-out and mixed-colour sheets.

const MM = 25.4 / 72;
/** [width, height] in mm of every page, in order. */
const pagesMm = (pdf) => [...pdf.matchAll(/\/Type\s*\/Page\b[^s][\s\S]*?\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)]
  .map((m) => [Math.round(Number(m[1]) * MM * 10) / 10, Math.round(Number(m[2]) * MM * 10) / 10]);

const part = (id, w, h) => ({
  id, type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, closed: true,
  vertices: [{ x: 0, y: 0, bulge: 0 }, { x: w, y: 0, bulge: 0 }, { x: w, y: h, bulge: 0 }, { x: 0, y: h, bulge: 0 }],
});

export default {
  id: 'pdf_all_sheets',
  title: 'Export All as PDF: every sheet on its own paper, untouched default sheets left out and said, page count = PDF; Publish says the same',
  commands: ['EXPORTALLPDF', 'PUBLISH'],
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
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    const open = async (name, document) => {
      await page.getByTestId('file-open-input').setInputFiles({
        name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document })),
      });
      await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n), name, { timeout: 8000 });
    };
    try {
      await ctx.startBlankViaRibbon(page);
      const blank = await getActiveDoc(page);

      await recordStep('A new drawing: Layout 1 and Layout 2 both print in colour', 'New drawing', 'Canvas', async () => {
        const mono = blank.layouts.map((l) => l.monochrome);
        assert.deepEqual(mono, [false, false], `Layout 1 / Layout 2 monochrome: ${JSON.stringify(mono)}`);
        return 'Layout 1 colour, Layout 2 colour';
      });

      // Saved drawings, opened like any file: two sheets (K4), a new drawing with a part, and a drawing without sheets.
      const [l1, l2] = blank.layouts;
      const twoSheets = {
        ...blank, name: 'Bracket', entities: [part('p1', 120, 60)], activeSpace: 'S1',
        layouts: [
          { ...l1, id: 'S1', name: 'Front', paperSize: 'A3', orientation: 'landscape', viewports: [], paperEntities: [] },
          { ...l1, id: 'S2', name: 'Detail', paperSize: 'A4', orientation: 'portrait', viewports: [], paperEntities: [] },
          { ...l2 },
        ],
      };
      const fresh = { ...blank, name: 'Washer', entities: [part('p2', 40, 40)], layouts: [l1, l2], activeSpace: 'model' };
      const modelOnly = { ...blank, name: 'Plate', entities: [part('p3', 300, 200)], layouts: [], activeSpace: 'model' };
      await open('Bracket.f2d', twoSheets);
      await open('Washer.f2d', fresh);
      await open('Plate.f2d', modelOnly);

      await recordStep('Export All as PDF, nothing ticked: 4 pages, 2 untouched sheets left out and said, the PDF matches', 'Output › All to PDF › PDF (Merged) › Export Merged PDF', 'Dialog → file', async () => {
        await clickCmd('EXPORTALLPDF');
        await page.getByTestId('batch-export-dialog').waitFor({ state: 'visible', timeout: 6000 });
        await page.getByTestId('batch-format-pdf-merged').click();
        // Only the three opened drawings (the blank start drawing is not one of them).
        const rows = page.getByTestId('batch-tab-checklist').locator('label.batch-tab-row');
        for (let i = 0; i < await rows.count(); i++) {
          const row = rows.nth(i);
          const want = /Bracket|Washer|Plate/.test(await row.innerText());
          if ((await row.locator('input').isChecked()) !== want) await row.locator('input').click();
        }
        const pill = await page.locator('.file-action-preview-pill').innerText();
        assert.match(pill, /^4 pages/, `The dialog says "${pill}"`);
        const untouched = await page.getByTestId('batch-pdf-untouched').innerText();
        assert.match(untouched, /2 untouched default sheets are left out/, `The dialog says "${untouched}"`);
        assert.match(await page.getByTestId('batch-own-paper-hint').innerText(), /keep their own paper size and orientation/);
        assert.equal(await page.getByTestId('batch-pdf-mixed-colour').count(), 0, 'Mixed colour said with one setting for all');
        const pdf = await download(() => page.getByTestId('batch-export-confirm-btn').click());
        const pages = pagesMm(pdf.text);
        assert.deepEqual(pages, [[420, 297], [210, 297], [420, 297], [420, 297]], `${pdf.name}: pages ${JSON.stringify(pages)}`);
        return `"${pill}", "${untouched}"; ${pdf.name}: ${pages.map((p) => p.join('×')).join(', ')} mm`;
      });

      await recordStep('With each drawing\'s own settings: the dialog says that 1 of the pages prints in black and white', 'All to PDF › Also use each sheet\'s own colour and title block', 'Dialog → file', async () => {
        // Bracket's "Detail" sheet saved in black and white.
        await page.keyboard.press('Escape');
        await open('Bracket BW.f2d', { ...twoSheets, name: 'Bracket BW', layouts: [twoSheets.layouts[0], { ...twoSheets.layouts[1], monochrome: true }] });
        await clickCmd('EXPORTALLPDF');
        await page.getByTestId('batch-export-dialog').waitFor({ state: 'visible', timeout: 6000 });
        await page.getByTestId('batch-format-pdf-merged').click();
        const rows = page.getByTestId('batch-tab-checklist').locator('label.batch-tab-row');
        for (let i = 0; i < await rows.count(); i++) {
          const row = rows.nth(i);
          const want = /Bracket BW/.test(await row.innerText());
          if ((await row.locator('input').isChecked()) !== want) await row.locator('input').click();
        }
        await page.getByText("Also use each sheet's own colour and title block").click();
        const mixed = await page.getByTestId('batch-pdf-mixed-colour').innerText();
        assert.match(mixed, /1 of 2 pages print in black and white/, `The dialog says "${mixed}"`);
        const pdf = await download(() => page.getByTestId('batch-export-confirm-btn').click());
        assert.deepEqual(pagesMm(pdf.text), [[420, 297], [210, 297]]);
        return `"${mixed}"; ${pdf.name}: 2 pages`;
      });

      await recordStep('The PDF dialog says before the export that the drawing\'s other sheet prints in black and white', 'Bracket BW › Output › Plot PDF', 'Dialog', async () => {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickCmd('PLOT');
        const said = await page.getByTestId('plot-mixed-colour').innerText();
        assert.match(said, /Other sheets in this drawing print in black and white \(Detail\)/, `The PDF dialog says "${said}"`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `"${said}"`;
      });

      await recordStep('Publish PDF says the same: 1 untouched default sheet is not printed', 'Bracket › Output › Publish PDF', 'Dialog → file', async () => {
        await page.keyboard.press('Escape');
        await page.locator('.doc-tab', { hasText: 'Bracket.f2d' }).first().click();
        await waitRaf(page);
        await clickCmd('PUBLISH');
        await page.getByTestId('sheets-publish').waitFor({ state: 'visible', timeout: 4000 });
        const said = await page.getByTestId('sheets-publish-untouched').innerText();
        assert.match(said, /1 untouched default sheet is left out/, `Publish says "${said}"`);
        const btn = await page.getByTestId('sheets-publish-btn').innerText();
        assert.match(btn, /Publish 2 sheets/);
        assert.equal(await page.getByTestId('sheets-publish-name').inputValue(), 'Bracket');
        const pdf = await download(() => page.getByTestId('sheets-publish-btn').click());
        assert.equal(pdf.name, 'Bracket.pdf');
        assert.deepEqual(pagesMm(pdf.text), [[420, 297], [210, 297]]);
        await page.keyboard.press('Escape');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return `"${said}"; "${btn}"; ${pdf.name}: 420×297, 210×297 mm`;
      });
      await recordStep('Publish suggests a safe filename for a single sheet', 'Open drawing › Publish PDF › Download', 'Dialog → file', async () => {
        const files = [];
        for (const [drawing, name, expected] of [
          ['Unnamed', '', 'Unnamed'],
          ['Beslag', 'Forside', 'Beslag_Forside'],
          ['Panel', 'A/B:C?D*E', 'Panel_A_B_C_D_E'],
        ]) {
          await open(drawing + '.f2d', { ...twoSheets, name: drawing, layouts: [{ ...twoSheets.layouts[0], name }] });
          await clickCmd('PUBLISH');
          assert.equal(await page.getByTestId('sheets-publish-name').inputValue(), expected);
          const pdf = await download(() => page.getByTestId('sheets-publish-btn').click());
          assert.equal(pdf.name, expected + '.pdf');
          assert.deepEqual(pagesMm(pdf.text), [[420, 297]]);
          files.push(pdf.name);
          await page.keyboard.press('Escape');
          await waitRaf(page);
        }
        assert.deepEqual(guards.telemetry.pageErrors, []);
        return files.join(', ');
      });
    } finally {
      await context.close();
    }
  },
};
