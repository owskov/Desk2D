// papirrum-skriv trin 3: on a layout sheet a user changes what is on the paper with the mouse. A short hint says how
// the mouse works the first time. A left drag on empty paper selects with a box (left to right: wholly inside; right
// to left: touching), Delete and Ctrl+Z work on the box, MOVE, COPY and ROTATE run on the selection in paper mm,
// grips move an object by drag or by click-click, a locked note stays put, and the middle button or Space + drag
// pans the sheet. The model never changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePaperDxf } from './paper_space_edit.mjs';

export default {
  id: 'paper_space_modify',
  title: 'Sheet: box selection, MOVE, COPY, ROTATE and grips on the paper; locked stays; middle button and Space pan; one-time mouse hint; the model never changes',
  commands: ['MOVE', 'COPY', 'ROTATE', 'ERASE', 'UNDO', 'PAN'],
  async run(ctx) {
    const { submitCli, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(8000);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-paper-modify-'));
    const dxf = path.join(tmpDir, 'Sheet changes.dxf');
    fs.writeFileSync(dxf, makePaperDxf());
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
    const settle = async () => { await waitRaf(page); await waitRaf(page); };
    const clickMm = async (mx, my) => {
      const s = await at(mx, my);
      await page.mouse.move(s.x - 6, s.y - 4);
      await page.mouse.move(s.x, s.y);
      await waitRaf(page);
      await page.mouse.click(s.x, s.y);
      await settle();
    };
    const dragMm = async (from, to, { button = 'left' } = {}) => {
      const a = await at(from[0], from[1]);
      const b = await at(to[0], to[1]);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down({ button });
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await waitRaf(page);
      await page.mouse.up({ button });
      await settle();
    };
    const byText = (objs, text) => objs.find((e) => e.type === 'text' && e.text === text);
    let model0;
    const modelSame = async () => assert.equal(JSON.stringify((await sheet()).doc.entities), model0, 'The model must not change from the sheet');
    const clearSelection = async () => { await page.keyboard.press('Escape'); await settle(); };
    try {
      await ctx.recordStep('Open a sheet; the mouse hint shows once', 'File > Open, sheet tab', 'A short hint says how to select and pan', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', dxf);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 10000 });
        if ((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeSpace)) === 'model') {
          await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        }
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await settle();
        model0 = JSON.stringify((await sheet()).doc.entities);
        const hint = page.getByTestId('sheet-mouse-hint');
        await hint.waitFor({ state: 'visible' });
        const text = await hint.innerText();
        assert(/drag on empty paper/i.test(text) && /middle button/i.test(text) && /Space/.test(text), `The hint must explain box and pan (got "${text}")`);
        const banner = await page.locator('.canvas-command-banner').first().innerText();
        assert(/Drag to select/.test(banner) && /Middle button or Space/.test(banner), `The banner must say how the mouse works (got "${banner}")`);
        return 'Hint and banner explain box selection and pan';
      });

      await ctx.recordStep('Box selection, Delete, Ctrl+Z', 'Left drag around the note and the line, Delete, Ctrl+Z', 'Both selected and erased, then back', async () => {
        const before = (await sheet()).objs;
        const note = byText(before, 'SHEET NOTE');
        const line = before.find((e) => e.type === 'line');
        await dragMm([25, 225], [175, 140]);
        assert.equal(await page.getByTestId('sheet-mouse-hint').count(), 0, 'The hint goes away once the user works on the sheet');
        assert.deepEqual([...(await summary()).selectionIds].sort(), [note.id, line.id].sort(), 'A left-to-right box selects what is wholly inside');
        await page.keyboard.press('Delete');
        await settle();
        const gone = (await sheet()).objs;
        assert.equal(gone.length, before.length - 2, 'Delete must erase the two boxed objects');
        await modelSame();
        await page.keyboard.press('Control+z');
        await settle();
        assert.equal((await sheet()).objs.length, before.length, 'Ctrl+Z must bring both back');
        await clearSelection();
        return 'Window box picked the note and the line; Delete and Ctrl+Z worked; model unchanged';
      });

      await ctx.recordStep('Crossing box', 'Left drag from right to left across the circle', 'The circle is selected', async () => {
        const circle = (await sheet()).objs.find((e) => e.type === 'circle');
        await dragMm([275, 205], [255, 195]);
        assert.deepEqual((await summary()).selectionIds, [circle.id], 'A right-to-left box selects what it touches');
        await clearSelection();
        return 'Crossing box picked the circle';
      });

      await ctx.recordStep('MOVE the note', 'Click the note, MOVE, click base, click target', 'The note moves 30 mm up', async () => {
        await clickMm(42, 201);
        const note = byText((await sheet()).objs, 'SHEET NOTE');
        assert.deepEqual((await summary()).selectionIds, [note.id], 'The note must be selected');
        await submitCli(page, 'MOVE');
        await clickMm(40, 200);
        await clickMm(40, 230);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
        const moved = byText((await sheet()).objs, 'SHEET NOTE');
        assert(Math.hypot(moved.position.x - 40, moved.position.y - 230) < 0.6, `The note must be at (40, 230) mm (got ${JSON.stringify(moved.position)})`);
        await modelSame();
        await clearSelection();
        return `Note at (${moved.position.x.toFixed(1)}, ${moved.position.y.toFixed(1)}) mm`;
      });

      await ctx.recordStep('COPY the circle', 'Click the circle, COPY, base, target, Enter', 'A second circle 50 mm to the right', async () => {
        await clickMm(265, 200);
        await submitCli(page, 'COPY');
        await clickMm(250, 200);
        await clickMm(300, 200);
        await page.keyboard.press('Enter');
        await settle();
        const circles = (await sheet()).objs.filter((e) => e.type === 'circle');
        assert.equal(circles.length, 2, 'COPY must make a second circle and keep the first');
        assert(circles.some((c) => Math.hypot(c.center.x - 300, c.center.y - 200) < 0.6), 'The copy must be at (300, 200) mm');
        await modelSame();
        await clearSelection();
        return 'Two circles: (250, 200) and (300, 200) mm';
      });

      await ctx.recordStep('ROTATE the line', 'Click the line, ROTATE, click the start, type 90', 'The line points up', async () => {
        await clickMm(100, 150);
        await submitCli(page, 'ROTATE');
        await clickMm(40, 150);
        await submitCli(page, '90');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
        const l = (await sheet()).objs.find((e) => e.type === 'line');
        assert(Math.hypot(l.p2.x - 40, l.p2.y - 270) < 0.6, `The line must end at (40, 270) mm (got ${JSON.stringify(l.p2)})`);
        await modelSame();
        await clearSelection();
        return 'Line now from (40, 150) to (40, 270) mm';
      });

      await ctx.recordStep('MOVE first, then a box', 'Nothing selected, Ribbon Move, drag a box around the note, Enter, base, target', 'The boxed note moves', async () => {
        await clearSelection();
        assert.deepEqual((await summary()).selectionIds, [], 'Nothing is selected first');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MOVE"]').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'MOVE', null, { timeout: 3000 });
        await dragMm([30, 245], [100, 222]);
        await page.keyboard.press('Enter');
        await settle();
        await clickMm(40, 230);
        await clickMm(60, 240);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
        const moved = byText((await sheet()).objs, 'SHEET NOTE');
        assert(Math.hypot(moved.position.x - 60, moved.position.y - 240) < 0.6, `The boxed note must be at (60, 240) mm (got ${JSON.stringify(moved.position)})`);
        const l = (await sheet()).objs.find((e) => e.type === 'line');
        assert.deepEqual([l.p1.x, l.p1.y], [40, 150], 'The line was not wholly inside the box and must stay');
        await modelSame();
        await clearSelection();
        return `Verb-first MOVE with a window box moved the note to (${moved.position.x.toFixed(1)}, ${moved.position.y.toFixed(1)}) mm`;
      });

      await ctx.recordStep('Grips', 'Select the copied circle, drag its centre grip; select the line, click its end grip, click a new point', 'Both change on the sheet', async () => {
        await clickMm(315, 200);
        await dragMm([300, 200], [320, 180]);
        const circles = (await sheet()).objs.filter((e) => e.type === 'circle');
        assert(circles.some((c) => Math.hypot(c.center.x - 320, c.center.y - 180) < 0.6), `Dragging the centre grip must move the circle (got ${JSON.stringify(circles.map((c) => c.center))})`);
        await clearSelection();
        await clickMm(40, 210);
        await clickMm(40, 270);
        await clickMm(70, 270);
        const l = (await sheet()).objs.find((e) => e.type === 'line');
        assert(Math.hypot(l.p2.x - 70, l.p2.y - 270) < 0.6, `Click-click on the end grip must move the end (got ${JSON.stringify(l.p2)})`);
        assert.deepEqual([l.p1.x, l.p1.y], [40, 150], 'The other end must stay');
        await modelSame();
        await page.keyboard.press('Control+z');
        await settle();
        const back = (await sheet()).objs.find((e) => e.type === 'line');
        assert(Math.hypot(back.p2.x - 40, back.p2.y - 270) < 0.6, 'Ctrl+Z must undo the grip edit');
        await clearSelection();
        return 'Centre grip drag moved the copy to (320, 180); end grip click-click moved the line end; Ctrl+Z took it back';
      });

      await ctx.recordStep('Locked note stays', 'Click the locked note, MOVE, base, target', 'The locked note does not move', async () => {
        const before = byText((await sheet()).objs, 'LOCKED NOTE');
        await clickMm(42, 101);
        assert.deepEqual((await summary()).selectionIds, [before.id], 'The locked note can be selected');
        await submitCli(page, 'MOVE');
        await clickMm(40, 100);
        await clickMm(80, 100);
        await page.keyboard.press('Escape');
        await settle();
        assert.deepEqual(byText((await sheet()).objs, 'LOCKED NOTE').position, before.position, 'A locked object must not move');
        await clearSelection();
        return 'Locked note kept its place';
      });

      await ctx.recordStep('Pan', 'Middle-button drag; hold Space and left drag', 'The sheet moves; nothing is selected or changed', async () => {
        const rev = (await summary()).docRevision;
        const p0 = await at(0, 0);
        await dragMm([150, 120], [180, 100], { button: 'middle' });
        const p1 = await at(0, 0);
        assert(Math.hypot(p1.x - p0.x, p1.y - p0.y) > 10, 'The middle button must pan the sheet');
        const a = await at(150, 120);
        await page.mouse.move(a.x, a.y);
        await page.keyboard.down(' ');
        await page.mouse.down();
        await page.mouse.move(a.x + 15, a.y + 10, { steps: 3 });
        await page.mouse.move(a.x + 30, a.y + 20, { steps: 3 });
        await waitRaf(page);
        await page.mouse.up();
        await page.keyboard.up(' ');
        await settle();
        const p2 = await at(0, 0);
        assert(Math.hypot(p2.x - p1.x, p2.y - p1.y) > 10, 'Space + drag must pan the sheet');
        const s = await summary();
        assert.deepEqual(s.selectionIds, [], 'Panning must not select');
        assert.equal(s.activeCommand, null, 'A Space used for panning must not repeat a command');
        assert.equal(s.docRevision, rev, 'Panning must not change the drawing');
        await modelSame();
        assert.deepEqual(guards.telemetry.pageErrors, []);
        return 'Middle button and Space + drag both panned; no selection, no change';
      });
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
