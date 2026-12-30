// papirrum-skriv trin 2: on a layout sheet a user writes and draws with the mouse: a line that snaps to the sheet's
// objects, a revision note at the bottom of the paper (3.5 mm high), a revision cloud, a rectangle, a circle, a block
// placed through INSERT and a note through the MTEXT dialog. Everything lands on the sheet in paper mm, Desk2D's
// title block stays, Ctrl+Z takes the last one back, the PDF and the DXF carry the objects, and the model never changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePaperDxf } from './paper_space_edit.mjs';

const NOTE = 'REV C: HOLE MOVED';

export default {
  id: 'paper_space_draw',
  title: 'Sheet: LINE with OSNAP, TEXT, REVCLOUD, RECTANG, CIRCLE, INSERT and MTEXT on the paper in mm; title block kept; Undo, PDF and DXF; the model never changes',
  commands: ['LINE', 'TEXT', 'REVCLOUD', 'RECTANG', 'CIRCLE', 'INSERT', 'MTEXT', 'PLOT', 'DXFOUT'],
  async run(ctx) {
    const { submitCli, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(8000);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-paper-draw-'));
    const dxf = path.join(tmpDir, 'Sheet notes.dxf');
    fs.writeFileSync(dxf, makePaperDxf());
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
    const newObjects = async (before, n = 1) => {
      const now = await sheet();
      const had = new Set(before.map((e) => e.id));
      const added = now.objs.filter((e) => !had.has(e.id));
      assert.equal(added.length, n, `Expected ${n} new sheet object(s), got ${JSON.stringify(added.map((e) => e.type))}`);
      assert.equal(JSON.stringify(now.doc.entities), model0, 'The model must not change from the sheet');
      return added;
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return fs.readFileSync(await dl.path());
    };
    let model0;
    try {
      await ctx.recordStep('Open a sheet', 'File > Open, sheet tab', 'The sheet is shown', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', dxf);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 10000 });
        if ((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeSpace)) === 'model') {
          await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        }
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await waitRaf(page);
        const s = await sheet();
        model0 = JSON.stringify(s.doc.entities);
        assert.equal(s.layout.showTitleBlock, true, 'The sheet starts with Desk2D\'s title block');
        return `${s.objs.length} sheet objects, 2 model lines`;
      });

      await ctx.recordStep('LINE with OSNAP', 'Ribbon Line, click near the end of the sheet line, click', 'The line starts exactly on the end point', async () => {
        const before = (await sheet()).objs;
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="LINE"]').first().click();
        await page.getByTestId('sheet-command-badge').waitFor({ state: 'visible' });
        await clickMm(160.8, 150.6);
        await clickMm(200, 150);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const [l] = await newObjects(before);
        assert.equal(l.type, 'line');
        assert.deepEqual([l.p1.x, l.p1.y], [160, 150], `OSNAP must put the start on the end point (got ${JSON.stringify(l.p1)})`);
        return `Line from (${l.p1.x}, ${l.p1.y}) to (${l.p2.x.toFixed(1)}, ${l.p2.y.toFixed(1)}) mm on the sheet`;
      });

      await ctx.recordStep('Revision note at the bottom', 'TEXT, click near the bottom of the paper, Enter, Enter, type the note, Enter', 'A 3.5 mm note; the title block stays', async () => {
        const before = (await sheet()).objs;
        await submitCli(page, 'TEXT');
        await clickMm(40, 20);
        await submitCli(page, '');
        await submitCli(page, '');
        await submitCli(page, NOTE);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
        const [t] = await newObjects(before);
        assert.equal(t.type, 'text');
        assert.equal(t.text, NOTE);
        assert.equal(t.height, 3.5, 'The note is 3.5 mm high on the paper');
        const s = await sheet();
        assert.equal(s.layout.showTitleBlock, true, 'Desk2D\'s title block must stay on');
        assert.equal(s.layout.keepTitleBlock, true, 'The sheet must remember that the strip holds the user\'s note');
        return 'Note 3.5 mm at (40, 20) mm; title block kept';
      });

      await ctx.recordStep('Revision cloud', 'REVCLOUD, four clicks around the circle, Enter', 'A closed cloud on the sheet', async () => {
        const before = (await sheet()).objs;
        await submitCli(page, 'REVCLOUD');
        for (const [x, y] of [[225, 175], [275, 175], [275, 225], [225, 225]]) await clickMm(x, y);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const [c] = await newObjects(before);
        assert.equal(c.type, 'polyline');
        assert(c.closed && c.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0), 'The cloud must be a closed polyline with arcs');
        return `Cloud with ${c.vertices.length} arcs`;
      });

      await ctx.recordStep('Rectangle and circle', 'RECTANG two clicks; CIRCLE click and type 12', 'Both on the sheet', async () => {
        const before = (await sheet()).objs;
        await submitCli(page, 'RECTANG');
        await clickMm(300, 120);
        await clickMm(360, 150);
        await submitCli(page, 'CIRCLE');
        await clickMm(330, 250);
        await submitCli(page, '12');
        const added = await newObjects(before, 2);
        const circle = added.find((e) => e.type === 'circle');
        assert(added.some((e) => e.type === 'polyline' && e.closed), 'The rectangle must be on the sheet');
        assert(circle && Math.abs(circle.radius - 12) < 1e-9, 'The circle must be 12 mm');
        return 'Rectangle and 12 mm circle';
      });

      await ctx.recordStep('INSERT a block', 'INSERT, choose REVTB, Place on Canvas, click, Esc', 'The block lands where clicked', async () => {
        const before = (await sheet()).objs;
        await submitCli(page, 'INSERT');
        const modal = page.locator('.modal-card').filter({ has: page.locator('select') }).first();
        await modal.locator('select').first().selectOption('REVTB');
        await modal.getByRole('button', { name: /Place on Canvas/ }).click();
        await waitRaf(page);
        await clickMm(150, 60);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const [b] = await newObjects(before);
        assert.equal(b.type, 'insert');
        assert.equal(b.blockName, 'REVTB');
        assert(Math.hypot(b.position.x - 150, b.position.y - 60) < 1.5, `The block must be where clicked (got ${JSON.stringify(b.position)})`);
        return `REVTB at (${b.position.x.toFixed(1)}, ${b.position.y.toFixed(1)}) mm`;
      });

      await ctx.recordStep('MTEXT', 'MTEXT, Pick Position on Canvas, click, Place MText', 'The note is on the sheet, 3.5 mm', async () => {
        const before = (await sheet()).objs;
        await submitCli(page, 'MTEXT');
        const editor = page.locator('.modal-card textarea');
        assert.equal(await editor.inputValue(), '');
        await editor.fill('SHEET NOTE');
        await page.getByTestId('mtext-pick-point-btn').click();
        await clickMm(60, 260);
        await page.getByRole('button', { name: /Place MText/ }).click();
        await waitRaf(page);
        const [m] = await newObjects(before);
        assert.equal(m.type, 'mtext');
        assert.equal(m.text, 'SHEET NOTE');
        assert.equal(m.height, 3.5);
        assert(Math.hypot(m.position.x - 60, m.position.y - 260) < 1.5, `MTEXT must be where clicked (got ${JSON.stringify(m.position)})`);
        return 'MTEXT 3.5 mm at the click';
      });

      await ctx.recordStep('Ctrl+Z', 'Ctrl+Z on the canvas', 'The last object goes, the rest stays', async () => {
        const before = (await sheet()).objs;
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const after = await sheet();
        assert.equal(after.objs.length, before.length - 1, 'One Ctrl+Z must take back one object');
        assert(!after.objs.some((e) => e.type === 'mtext'), 'The MTEXT must be the one taken back');
        assert.equal(JSON.stringify(after.doc.entities), model0);
        return `${after.objs.length} sheet objects`;
      });

      await ctx.recordStep('PDF', 'Output > PDF, Download Vector PDF', 'The note and Desk2D\'s title block are in the PDF', async () => {
        await submitCli(page, 'PLOT');
        const pdf = (await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click())).toString('latin1');
        assert(pdf.includes(`(${NOTE})`), 'The note must be in the PDF');
        assert(/\(DRAWING TITLE\)/.test(pdf), 'Desk2D\'s title block must be in the PDF');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'Note and title block in the PDF';
      });

      await ctx.recordStep('DXF', 'DXFOUT, open the file again', 'The objects come back on the sheet', async () => {
        const bytes = await download(() => submitCli(page, 'DXFOUT'));
        await page.setInputFiles('[data-testid="file-open-input"]', { name: 'Sheet again.dxf', buffer: bytes, mimeType: 'application/octet-stream' });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Sheet again', null, { timeout: 10000 });
        const d = await getActiveDoc(page);
        const s = d.layouts.find((l) => (l.paperEntities ?? []).some((e) => e.type === 'text' && e.text === NOTE));
        assert(s, 'The note must be on a sheet after opening the DXF');
        assert.equal(s.showTitleBlock, true, 'The title block must still be on after opening');
        assert(s.paperEntities.some((e) => e.type === 'polyline' && e.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0)), 'The cloud must come back');
        assert.equal(d.entities.length, 2, 'The model must still have its two lines');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        return `${s.paperEntities.length} sheet objects after reopening; model 2`;
      });
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
