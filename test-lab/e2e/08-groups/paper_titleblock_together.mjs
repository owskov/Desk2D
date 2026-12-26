import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// papirrum-skriv-03: writing on the sheet and Desk2D's title block with its fields work together. A double-click on the
// title block opens its fields, a double-click on a note lying on the title block's strip edits the note, a box over the
// title block picks only objects, the material stays when a note is written in the strip, and the note and the material
// go through PDF, F2D, DXF and DWG. Model Space never changes from the sheet. Mouse and keyboard only; synthetic drawing.

const NOTE = 'REV B: HOLE MOVED';
const MATERIAL = 'S235JR, 3 mm';

export default {
  id: 'paper_titleblock_together',
  title: 'Sheet + title block: double-click opens the fields, double-click on a note in the strip edits the note, a box picks only objects, material kept; PDF, F2D, DXF, DWG; the model never changes',
  commands: ['PAGESETUP', 'TEXT', 'PLOT', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { submitCli, getActiveDoc, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-paper-tb-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(8000);
    const downloads = [];
    page.on('download', (d) => downloads.push(d));
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const sheet = async () => {
      const d = await getActiveDoc(page);
      const l = d.layouts.find((x) => x.id === d.activeSpace);
      return { doc: d, layout: l, objs: l?.paperEntities ?? [] };
    };
    const at = async (mx, my) => {
      const s = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.paperToScreen(x, y), [mx, my]);
      const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
      assert(s && box, 'The sheet must be shown');
      return { x: box.x + s.x, y: box.y + s.y };
    };
    const clickMm = async (mx, my) => {
      const s = await at(mx, my);
      await page.mouse.move(s.x - 6, s.y - 4);
      await page.mouse.move(s.x, s.y);
      await waitRaf(page);
      await page.mouse.click(s.x, s.y);
      await waitRaf(page);
    };
    const dblMm = async (mx, my) => {
      const s = await at(mx, my);
      await page.mouse.dblclick(s.x, s.y);
      await waitRaf(page);
      await waitRaf(page);
    };
    const dragMm = async (from, to) => {
      const a = await at(...from);
      const b = await at(...to);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
      await page.mouse.up();
      await waitRaf(page);
      await waitRaf(page);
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
    const saveAs = async (name, format) => {
      await page.getByTestId('cli-input').press('Control+Shift+s');
      await page.getByTestId('save-as-filename-input').fill(name);
      await page.getByTestId(`save-as-fmt-${format}`).click();
      const from = downloads.length;
      await page.getByTestId('save-as-confirm-btn').click();
      const t0 = Date.now();
      while (downloads.length <= from && Date.now() - t0 < 15000) {
        await confirmFinished();
        // A DWG save may ask about what DWG cannot carry; this drawing loses nothing, so go on.
        const q = await page.getByTestId('confirm-dialog').innerText({ timeout: 100 }).catch(() => '');
        if (/Save as DWG\?/.test(q)) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        await page.waitForTimeout(100);
      }
      assert(downloads.length > from, `Save As ${format} did not download`);
      const file = path.join(tmp, `${name}.${format}`);
      await downloads[from].saveAs(file);
      await page.waitForTimeout(300);
      await confirmFinished();
      return file;
    };
    const openFile = async (file) => {
      const name = path.basename(file);
      await page.setInputFiles('[data-testid="file-open-input"]', { name, mimeType: 'application/octet-stream', buffer: fs.readFileSync(file) });
      await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(n.replace(/\.\w+$/, '')), name, { timeout: 15000 });
      await waitRaf(page);
      return getActiveDoc(page);
    };
    let model0;
    let sheetName;
    let noteId;
    const modelUnchanged = async (what) => assert.equal(JSON.stringify((await getActiveDoc(page)).entities), model0, `The model must not change (${what})`);
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      // No file picker: Save As downloads the file (never a Windows dialog).
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));

      await ctx.recordStep('Open a sheet of a new drawing', 'New, CIRCLE in Model, sheet tab', 'The sheet is shown with Desk2D\'s title block', async () => {
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '0,0');
        await submitCli(page, '80');
        await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await waitRaf(page);
        const s = await sheet();
        model0 = JSON.stringify(s.doc.entities);
        sheetName = s.layout.name;
        assert.equal(s.doc.entities.filter((e) => e.type === 'circle').length, 1, 'The model has its circle');
        assert.equal(s.layout.showTitleBlock, true, 'The sheet shows Desk2D\'s title block');
        return `${sheetName}: title block on, model 1 circle`;
      });

      await ctx.recordStep('Double-click the title block', 'Double-click on the title block', 'Page Setup opens with the title ready; material saved', async () => {
        await dblMm(200, 20);
        await page.getByTestId('sheets-page-setup').waitFor({ state: 'visible', timeout: 4000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'sheets-title', null, { timeout: 3000 });
        await page.keyboard.type('Flange-160');
        await page.getByTestId('sheets-material').fill(MATERIAL);
        await page.getByTestId('sheets-material').press('Enter');
        await closeModal();
        const { layout } = await sheet();
        assert.equal(layout.title, 'Flange-160');
        assert.equal(layout.material, MATERIAL);
        assert.equal((await summary()).selectionIds.length, 0, 'The title block is not an object of the sheet');
        await modelUnchanged('title block fields');
        return 'Page Setup with the title in focus; title and material on the sheet';
      });

      await ctx.recordStep('A note in the title block strip', 'TEXT, click in the strip, Enter, Enter, type the note, Enter', 'Note on the sheet; title block and material stay', async () => {
        const before = (await sheet()).objs.length;
        await submitCli(page, 'TEXT');
        await clickMm(40, 20);
        await submitCli(page, '');
        await submitCli(page, '');
        await submitCli(page, NOTE);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
        const s = await sheet();
        assert.equal(s.objs.length, before + 1, 'One new object on the sheet');
        const note = s.objs.find((e) => e.type === 'text' && e.text === NOTE);
        assert(note, 'The note is on the sheet');
        noteId = note.id;
        assert.equal(note.height, 3.5, 'The note is 3.5 mm on the paper');
        assert.equal(s.layout.showTitleBlock, true, 'Desk2D\'s title block stays on');
        assert.equal(s.layout.keepTitleBlock, true, 'The sheet remembers that the strip holds a note');
        assert.equal(s.layout.material, MATERIAL, 'The material stays');
        assert.equal(s.layout.title, 'Flange-160', 'The title stays');
        await modelUnchanged('note');
        return `Note at (${note.position.x.toFixed(1)}, ${note.position.y.toFixed(1)}) mm, 3.5 mm; title block and material kept`;
      });

      await ctx.recordStep('Double-click the note on the strip', 'Click empty paper, double-click the note', 'Properties edits the note; Page Setup does not open', async () => {
        await clickMm(300, 200);
        await dblMm(45, 21.5);
        const focused = await page.evaluate(() => {
          const a = document.activeElement;
          return a?.closest('[data-side-panel="props"]') ? (a.getAttribute('data-dblclick-field') || a.tagName) : null;
        });
        assert(focused, 'A double-click on the note must put the cursor in its text in Properties');
        assert.equal(await page.getByTestId('sheets-page-setup').count(), 0, 'A double-click on the note must not open Page Setup');
        assert.deepEqual((await summary()).selectionIds, [noteId], 'The note is selected');
        await page.evaluate(() => document.activeElement?.blur?.());
        await clickMm(300, 200);
        await modelUnchanged('double-click note');
        return `Properties field ${focused}`;
      });

      await ctx.recordStep('Box over the title block', 'Drag a window, then a crossing box over the whole title block', 'Only the note is picked; no dialog', async () => {
        await dragMm([12, 30], [408, 11]);
        assert.deepEqual((await summary()).selectionIds, [noteId], 'A window over the title block must pick only the note');
        await clickMm(300, 200);
        assert.deepEqual((await summary()).selectionIds, [], 'Empty paper clears');
        await dragMm([408, 30], [12, 11]);
        assert.deepEqual((await summary()).selectionIds, [noteId], 'A crossing box over the title block must pick only the note');
        assert.equal(await page.locator('.modal-card').count(), 0, 'A box must not open a dialog');
        await clickMm(300, 200);
        const { layout } = await sheet();
        assert.equal(layout.material, MATERIAL);
        await modelUnchanged('box');
        return 'window → note; crossing → note';
      });

      await ctx.recordStep('Double-click the title block next to the note', 'Double-click on the title block away from the note', 'Page Setup again, with the material', async () => {
        await dblMm(300, 20);
        await page.getByTestId('sheets-page-setup').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await page.getByTestId('sheets-material').inputValue(), MATERIAL, 'Page Setup shows the material');
        await closeModal();
        return 'Page Setup with the material';
      });

      await ctx.recordStep('PDF', 'PLOT, Download Vector PDF', 'The note, the material and the title are in the PDF', async () => {
        await submitCli(page, 'PLOT');
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
        const pdf = fs.readFileSync(await dl.path()).toString('latin1');
        assert(pdf.includes(`(${NOTE})`), 'The note must be in the PDF');
        assert(/\(MATERIAL\)/.test(pdf), 'The PDF must have the MATERIAL cell');
        assert(pdf.includes(`(${MATERIAL})`), 'The material must be in the PDF');
        assert(pdf.includes('(Flange-160)'), 'The title must be in the PDF');
        await confirmFinished();
        if (await page.locator('.modal-card').count()) await closeModal();
        await modelUnchanged('PDF');
        return dl.suggestedFilename();
      });

      const files = {};
      await ctx.recordStep('Save F2D, DXF and DWG', 'Ctrl+Shift+S three times', 'Three files', async () => {
        for (const f of ['f2d', 'dxf', 'dwg']) files[f] = await saveAs(`Flange-160-${f}`, f);
        return Object.values(files).map((f) => path.basename(f)).join(', ');
      });

      await ctx.recordStep('Open the three files again', 'Open each file', 'Note on the sheet, material, title block on; model has its circle', async () => {
        const seen = [];
        for (const [f, file] of Object.entries(files)) {
          const d = await openFile(file);
          const l = d.layouts.find((x) => x.name === sheetName);
          assert(l, `${f}: the sheet ${sheetName} is there`);
          assert((l.paperEntities ?? []).some((e) => e.type === 'text' && e.text === NOTE), `${f}: the note is on the sheet`);
          assert(!d.entities.some((e) => e.type === 'text' && e.text === NOTE), `${f}: the note is not in the model`);
          assert.equal(d.entities.filter((e) => e.type === 'circle').length, 1, `${f}: the model has its one circle`);
          assert.equal(l.showTitleBlock, true, `${f}: Desk2D's title block is on`);
          assert.equal(l.material, MATERIAL, `${f}: the material is kept`);
          assert.equal(l.title, 'Flange-160', `${f}: the title is kept`);
          seen.push(`${f} ok`);
        }
        assert.deepEqual(guards.telemetry.pageErrors, [], 'Page errors');
        return seen.join(', ');
      });
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
