// papirrum-skriv trin 1: on a layout sheet a user selects, erases and edits the sheet's own objects with the mouse,
// sees that the work happens on the sheet (bar at the top, status bar in mm) and the model is never changed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Synthetic public drawing: two model lines, a sheet with a note, a line, a circle, a title block and a locked note. */
export function makePaperDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2, paper = false, layer = '0') => {
    p(0, 'LINE'); p(8, layer); if (paper) p(67, 1); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0);
  };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'LOCKED'); p(70, 4); p(62, 3); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'REVTB'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'REVTB');
  line(0, 0, 120, 0); line(120, 0, 120, 30); line(120, 30, 0, 30); line(0, 30, 0, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  line(0, 0, 1000, 0);
  line(0, 0, 0, 1000);
  p(0, 'TEXT'); p(8, '0'); p(67, 1); p(10, 40); p(20, 200); p(30, 0); p(40, 5); p(1, 'SHEET NOTE');
  line(40, 150, 160, 150, true);
  p(0, 'CIRCLE'); p(8, '0'); p(67, 1); p(10, 250); p(20, 200); p(30, 0); p(40, 15);
  p(0, 'INSERT'); p(8, '0'); p(67, 1); p(2, 'REVTB'); p(10, 260); p(20, 40); p(30, 0);
  p(0, 'TEXT'); p(8, 'LOCKED'); p(67, 1); p(10, 40); p(20, 100); p(30, 0); p(40, 5); p(1, 'LOCKED NOTE');
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

export default {
  id: 'paper_space_edit',
  title: 'Sheet: click, Shift+click, Delete, ERASE, double-click and LIST on the sheet objects; the model never changes',
  commands: ['ERASE', 'LIST', 'PROPERTIES', 'PSPACE'],
  async run(ctx) {
    const { submitCli, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-paper-edit-'));
    const dxf = path.join(tmpDir, 'Sheet notes.dxf');
    fs.writeFileSync(dxf, makePaperDxf());
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const sheet = async () => {
      const d = await getActiveDoc(page);
      return { doc: d, objs: d.layouts.find((l) => l.id === d.activeSpace)?.paperEntities ?? [] };
    };
    const at = async (mx, my) => {
      const s = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.paperToScreen(x, y), [mx, my]);
      const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
      assert(s && box, 'The sheet must be shown');
      return { x: box.x + s.x, y: box.y + s.y };
    };
    const clickMm = async (mx, my, shift = false) => {
      const s = await at(mx, my);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.click(s.x, s.y);
      if (shift) await page.keyboard.up('Shift');
      await waitRaf(page);
      await waitRaf(page);
    };
    try {
      let model0;
      let ids;
      await ctx.recordStep('Open a sheet', 'Status bar > sheet tab', 'The bar says you draw on the sheet', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', dxf);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 10000 });
        if ((await summary()).activeSpace === 'model') {
          await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        }
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await waitRaf(page);
        const d = await sheet();
        model0 = JSON.stringify(d.doc.entities);
        const find = (pred) => d.objs.find(pred)?.id;
        ids = {
          note: find((e) => e.type === 'text' && e.text === 'SHEET NOTE'),
          line: find((e) => e.type === 'line'),
          circle: find((e) => e.type === 'circle'),
          block: find((e) => e.type === 'insert'),
          locked: find((e) => e.type === 'text' && e.layer === 'LOCKED'),
        };
        assert(Object.values(ids).every(Boolean), `Sheet objects missing: ${JSON.stringify(ids)}`);
        const banner = await page.getByTestId('sheet-banner').innerText();
        assert(/You are drawing on the sheet/.test(banner) && /mm/.test(banner), `The bar must say the sheet and mm (got ${banner})`);
        const badge = await page.getByTestId('status-sel-badge').innerText();
        assert(badge.includes(String(d.objs.length)), `The status bar must count the ${d.objs.length} sheet objects (got ${badge})`);
        const s = await at(120, 60);
        await page.mouse.move(s.x, s.y);
        await waitRaf(page);
        const coords = await page.locator('.status-coords').innerText();
        const m = /X:\s*(-?[\d.]+)[\s\S]*Y:\s*(-?[\d.]+)\s*mm/.exec(coords);
        assert(m && Math.abs(Number(m[1]) - 120) < 1.5 && Math.abs(Number(m[2]) - 60) < 1.5, `The status bar must show the cursor in sheet mm (got ${coords})`);
        return `Banner "${banner.split('\n')[0]}", ${badge}, ${coords.replace(/\s+/g, ' ')}`;
      });

      await ctx.recordStep('Click and Shift+click', 'Canvas click on the note, Shift+click on the circle', 'Both selected', async () => {
        await clickMm(60, 201.5);
        assert.deepEqual((await summary()).selectionIds, [ids.note], 'A click on the note must select it');
        await clickMm(265, 200, true);
        const sel = (await summary()).selectionIds.sort();
        assert.deepEqual(sel, [ids.note, ids.circle].sort(), `Shift+click must add the circle (got ${sel})`);
        await clickMm(265, 200, true);
        assert.deepEqual((await summary()).selectionIds, [ids.note], 'Shift+click again must remove the circle');
        await clickMm(380, 280);
        assert.deepEqual((await summary()).selectionIds, [], 'A click on empty paper must clear the selection');
        await clickMm(300, 50);
        assert.deepEqual((await summary()).selectionIds, [ids.block], 'A click inside the title block must select it');
        await clickMm(380, 280);
        return 'note → note+circle → note → none → title block';
      });

      await ctx.recordStep('Delete and Ctrl+Z', 'Click note and circle, Delete key, Ctrl+Z', 'Removed from the sheet only, then back', async () => {
        await clickMm(60, 201.5);
        await clickMm(265, 200);
        const before = (await sheet()).objs.length;
        await page.keyboard.press('Delete');
        await waitRaf(page);
        const after = await sheet();
        assert.equal(after.objs.length, before - 2, 'Delete must remove the two objects from the sheet');
        assert.equal(JSON.stringify(after.doc.entities), model0, 'The model must not change');
        assert.equal(after.doc.activeSpace !== 'model', true, 'The sheet must stay open');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const back = await sheet();
        assert.equal(back.objs.length, before, 'Ctrl+Z must bring them back');
        assert.equal(JSON.stringify(back.doc.entities), model0, 'The model must not change on Undo');
        return `${before} → ${after.objs.length} → ${back.objs.length} sheet objects; model unchanged`;
      });

      await ctx.recordStep('Locked layer', 'Click the locked note, Delete', 'It stays, with a message', async () => {
        await clickMm(380, 280);
        await clickMm(60, 101.5);
        assert.deepEqual((await summary()).selectionIds, [ids.locked], 'The locked note can be selected');
        const before = (await sheet()).objs.length;
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert.equal((await sheet()).objs.length, before, 'An object on a locked layer must not be erased');
        const logs = (await summary()).lastLogs.join('\n');
        assert(/locked/i.test(logs), `A locked-layer message must be shown (got ${logs.slice(-200)})`);
        await page.keyboard.press('Escape');
        return 'Kept, with the locked-layer message';
      });

      await ctx.recordStep('ERASE verb-first', 'Command Line ERASE, click the line on the sheet, Enter', 'The line goes, the model stays', async () => {
        await clickMm(380, 280);
        await submitCli(page, 'ERASE');
        assert.equal((await summary()).activeCommand?.name, 'ERASE', 'ERASE must start on the sheet (not be refused)');
        assert(await page.getByTestId('sheet-command-badge').isVisible(), 'The command bar must say it works on the sheet');
        await clickMm(100, 150);
        if ((await summary()).activeCommand) await submitCli(page, '');
        const d = await sheet();
        assert(!d.objs.some((e) => e.id === ids.line), 'The line must be erased from the sheet');
        assert.equal(JSON.stringify(d.doc.entities), model0, 'The model must not change');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await sheet()).objs.some((e) => e.id === ids.line), 'Ctrl+Z must bring the line back');
        return 'Line erased from the sheet and restored';
      });

      await ctx.recordStep('Double-click and LIST', 'Double-click the note, then LIST', 'Properties edits the text; LIST reports it', async () => {
        const s = await at(60, 201.5);
        await page.mouse.dblclick(s.x, s.y);
        await waitRaf(page);
        await waitRaf(page);
        const focused = await page.evaluate(() => {
          const a = document.activeElement;
          return a?.closest('[data-side-panel="props"]') ? (a.getAttribute('data-dblclick-field') || a.tagName) : null;
        });
        assert(focused, 'The double-click must put the cursor in the text of the note in Properties');
        await page.evaluate(() => document.activeElement?.blur?.());
        await clickMm(380, 280);
        await clickMm(60, 201.5);
        await submitCli(page, 'LIST');
        const logs = (await summary()).lastLogs.join('\n');
        assert(logs.includes('SHEET NOTE'), `LIST must report the note (got ${logs.slice(-300)})`);
        return `Properties field ${focused}; LIST shows the note`;
      });

      await ctx.recordStep('Model command on the sheet', 'Command Line HATCH on the sheet', 'Clear message with one click to Model', async () => {
        await page.keyboard.press('Escape');
        await submitCli(page, 'HATCH');
        const btn = page.getByTestId('outcome-switch-model-btn');
        await btn.waitFor({ state: 'visible', timeout: 3000 });
        await btn.click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 3000 });
        // Back on Model the app must keep running (the sheet's " mm" coordinate once broke the status bar on the way back).
        await page.mouse.move(500, 400);
        await waitRaf(page);
        await page.locator('[data-testid="cli-input"]').waitFor({ state: 'visible', timeout: 3000 });
        assert.equal(await page.getByText('Desk2D encountered an unexpected error').count(), 0, 'Going back to Model must not crash the app');
        assert.equal(JSON.stringify((await getActiveDoc(page)).entities), model0, 'The model must not change');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        return 'Refused with "Switch to Model"; one click opened the Model tab';
      });
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
