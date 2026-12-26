import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// titelblok-oplysninger-01: a workshop drawing's title block is filled in where you see it (double-click on the sheet),
// carries the material to the PDF and the sheet of the DXF (never Model), prints the revision once, and the text of a
// received title block (a block of plain texts and a field) is changed where it is, by double-click or Find & Replace,
// with one Undo. Mouse and keyboard only. Synthetic drawings only.

/** A received drawing: the customer's title block is a block in Model with plain texts, a nested logo and one field. */
export function makeReceivedDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  const text = (x, y, s, h = 3.5) => { p(0, 'TEXT'); p(8, '0'); p(10, x); p(20, y); p(30, 0); p(40, h); p(1, s); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES'); p(0, 'TABLE'); p(2, 'LAYER'); p(70, 1);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'KUNDE_TB'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'KUNDE_TB');
  line(0, 0, 180, 0); line(180, 0, 180, 40); line(180, 40, 0, 40); line(0, 40, 0, 0); line(90, 0, 90, 40);
  text(95, 25, 'DWG 22-0815 rev B', 5);
  text(95, 10, 'Beslag til konsol', 5);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 5); p(20, 25); p(30, 0); p(40, 5); p(1, '-'); p(3, 'Sag'); p(2, 'SAG'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'CIRCLE'); p(8, '0'); p(10, 90); p(20, 120); p(30, 0); p(40, 40);
  p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'KUNDE_TB'); p(10, 0); p(20, 0); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 5); p(20, 25); p(30, 0); p(40, 5); p(1, 'Sag 4711'); p(2, 'SAG'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

/** The DXF's ENTITIES section, split into Model and paper objects (group 67 = 1). */
function dxfSpaces(dxf) {
  const rows = dxf.split(/\r?\n/);
  const start = rows.findIndex((r, i) => r === 'ENTITIES' && rows[i - 1]?.trim() === '2');
  const out = { model: [], paper: [] };
  let cur = null;
  for (let i = start + 1; i + 1 < rows.length; i += 2) {
    const code = rows[i].trim(), value = rows[i + 1];
    if (code === '0') {
      if (value === 'ENDSEC') break;
      cur = { type: value, codes: {} };
      out.model.push(cur);
    } else if (cur) {
      cur.codes[code] = cur.codes[code] ?? value;
      if (code === '67' && value.trim() === '1') {
        out.model.splice(out.model.indexOf(cur), 1);
        out.paper.push(cur);
      }
    }
  }
  return out;
}

export default {
  id: 'titleblock_workshop_fields',
  title: 'Title block: double-click on the sheet fills it in (material, REV once) for PDF and DXF; a received title block is changed by double-click or Find & Replace with one Undo',
  commands: ['PAGESETUP', 'PLOT', 'PUBLISH', 'SAVEAS', 'BEDIT', 'BSAVE', 'FIND'],
  async run(ctx) {
    const { getActiveDoc, waitRaf, clickRibbonTab, worldToPagePoint } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-tb-workshop-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const downloads = [];
    page.on('download', (d) => downloads.push(d));
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    const clickCmd = async (tab, cmd) => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const paperPoint = async (mx, my) => {
      const s = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.paperToScreen(x, y), [mx, my]);
      const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
      assert(s && box, 'The sheet must be shown');
      return { x: box.x + s.x, y: box.y + s.y };
    };
    const sheet = async () => {
      const d = await getActiveDoc(page);
      return d.layouts.find((l) => l.id === d.activeSpace);
    };
    const closeModal = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
      await waitRaf(page);
    };
    const confirmFinished = async () => {
      const verified = page.getByTestId('file-notice-download-verified');
      if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
      const dialog = page.getByTestId('confirm-dialog');
      if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
        await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
      }
    };
    const blockText = async (starts) => {
      const d = await getActiveDoc(page);
      return (d.blocks.KUNDE_TB?.entities ?? []).find((e) => e.type === 'text' && e.text.startsWith(starts))?.text;
    };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      // The drawing that opens has its parts on the model; go to its first sheet.
      const modelCount = (await getActiveDoc(page)).entities.length;
      await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
      await waitRaf(page);

      await ctx.recordStep('Double-click the title block on the sheet', 'Sheet tab › double-click on the title block', 'Page Setup opens with the title selected', async () => {
        const at = await paperPoint(100, 20);
        await page.mouse.dblclick(at.x, at.y);
        await page.getByTestId('sheets-page-setup').waitFor({ state: 'visible', timeout: 4000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'sheets-title', null, { timeout: 3000 });
        await page.keyboard.type('Flange-160');
        const field = (label) => page.locator('[data-testid="sheets-page-setup"] label', { hasText: new RegExp(`^${label.replace('.', '\\.')}$`) }).locator('input');
        await field('Drawing no.').fill('FL-160');
        await field('Revision').fill('Rev A');
        await page.getByTestId('sheets-material').fill('S235JR, 3 mm');
        await page.getByTestId('sheets-material').press('Enter');
        await closeModal();
        const l = await sheet();
        assert.equal(l.title, 'Flange-160');
        assert.equal(l.drawingNumber, 'FL-160');
        assert.equal(l.revision, 'Rev A');
        assert.equal(l.material, 'S235JR, 3 mm');
        // An object of the sheet keeps its own double-click: none here, and a double-click above the title block does nothing.
        const above = await paperPoint(100, 120);
        await page.mouse.dblclick(above.x, above.y);
        await waitRaf(page);
        assert.equal(await page.locator('.modal-card').count(), 0, 'A double-click on empty paper must not open a dialog');
        return 'title typed straight away; material and revision saved on the sheet';
      });

      await ctx.recordStep('Publish and Plot', 'Output › Publish / Plot', 'Sheet named once; material in the PDF; REV A once', async () => {
        await clickCmd('Output', 'PUBLISH');
        const publish = await page.getByTestId('sheets-publish').innerText();
        assert(!/\((A3)\)\s*\(\1\)/.test(publish), `Publish names the paper twice: ${publish.slice(0, 200)}`);
        await closeModal();
        await clickCmd('Output', 'PLOT');
        assert.equal(await page.getByTestId('plot-material').inputValue(), 'S235JR, 3 mm', 'Plot does not show the material');
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        assert.match(pdf.text, /\(MATERIAL\)/, 'The PDF has no MATERIAL cell');
        assert.match(pdf.text, /\(S235JR, 3 mm\)/, 'The PDF has no material');
        assert.match(pdf.text, /\(A3 REV A\)/, 'The PDF does not say A3 REV A');
        assert(!/REV Rev/i.test(pdf.text), 'The PDF says the revision twice');
        await confirmFinished();
        if (await page.locator('.modal-card').count()) await closeModal();
        return pdf.name;
      });

      await ctx.recordStep('Save as DXF', 'Ctrl+Shift+S › DXF', 'Material on the sheet, never in Model', async () => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Flange-160');
        await page.getByTestId('save-as-fmt-dxf').click();
        const from = downloads.length;
        await page.getByTestId('save-as-confirm-btn').click();
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          await confirmFinished();
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, 'Save As DXF did not download');
        const file = path.join(tmp, 'Flange-160.dxf');
        await downloads[from].saveAs(file);
        await confirmFinished();
        const dxf = fs.readFileSync(file, 'utf8');
        const { model, paper } = dxfSpaces(dxf);
        assert(paper.some((e) => e.type === 'ATTRIB' && e.codes['2'] === 'MATERIAL' && e.codes['1'] === 'S235JR, 3 mm'), 'The sheet of the DXF has no MATERIAL field');
        assert(!model.some((e) => /S235JR/.test(JSON.stringify(e.codes))), 'The material is in Model space');
        assert(model.length >= Math.min(modelCount, 1), 'The parts on the model are missing from the DXF');
        return `${paper.length} sheet objects, ${model.length} model objects`;
      });

      await ctx.recordStep('Double-click a text in a received title block', 'Canvas › double-click on the text', 'Block Editor on that text; BSAVE; one Undo', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', { name: 'modtaget.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeReceivedDxf()) });
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('modtaget'), null, { timeout: 15000 });
        if ((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeSpace)) !== 'model') await page.click('[data-testid="space-tab-model"]');
        await page.getByTestId('cli-input').fill('ZOOM E');
        await page.getByTestId('cli-input').press('Enter');
        await waitRaf(page);
        // The field still opens its value.
        const fieldAt = await worldToPagePoint(page, 12, 26.5);
        await page.mouse.dblclick(fieldAt.x, fieldAt.y);
        await page.waitForSelector('.modal-card', { timeout: 4000 });
        await closeModal();
        const at = await worldToPagePoint(page, 110, 26.5);
        await page.mouse.dblclick(at.x, at.y);
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-dblclick-field') === 'content', null, { timeout: 4000 });
        assert.equal(await page.evaluate(() => document.activeElement.value), 'DWG 22-0815 rev B');
        await page.keyboard.type('DWG 22-0815 rev C');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.getByRole('button', { name: /Save Block \(BSAVE\)/ }).first().click();
        await waitRaf(page);
        assert.equal(await blockText('DWG'), 'DWG 22-0815 rev C', 'BSAVE did not save the new revision in the block');
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        assert.equal(await blockText('DWG'), 'DWG 22-0815 rev B', 'One Undo must take the block edit back');
        return 'field → its value; text → Block Editor on it; one Undo';
      });

      await ctx.recordStep('Find & Replace inside blocks', 'Ctrl+F', 'Says how many are in blocks; includes them; one Undo', async () => {
        await page.getByTestId('cli-input').press('Control+f');
        await page.getByTestId('find-query-input').fill('rev B');
        await page.getByTestId('find-blocks-note').waitFor({ state: 'visible', timeout: 3000 });
        assert.match(await page.getByTestId('find-blocks-note').innerText(), /1 more inside blocks/);
        await page.getByTestId('find-include-blocks').check();
        await page.getByTestId('find-replace-input').fill('rev D');
        await page.getByTestId('find-replace-all').click();
        await waitRaf(page);
        assert.equal(await blockText('DWG'), 'DWG 22-0815 rev D', 'Replace All did not change the text in the block');
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        assert.equal(await blockText('DWG'), 'DWG 22-0815 rev B', 'One Undo must take Replace All back');
        return 'found in the block; replaced; one Undo';
      });

      assert.deepEqual(guards.telemetry.pageErrors, [], 'Page errors');
    } finally {
      await context.close();
    }
  },
};
