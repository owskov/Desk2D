import assert from 'node:assert/strict';
import fs from 'node:fs';

// xline-i-blok-udstraekning-01: a construction line (XLINE/RAY) inside a block no longer counts in the block's
// extents. Before, a block with a vertical XLINE 5000 mm to the side pulled Zoom Extents and PDF Fit out to it, and
// the 200 × 100 mm plate filled only about 1/25 of the sheet. Facit: Zoom Extents centres on the plate (100, 50),
// PDF Fit draws the plate about as wide as the window allows, and the construction lines still draw, pick, move,
// delete and box-select, also far from the block's own geometry (no culling by the block's box). The drawing has
// more than 128 objects, so the large-drawing index (culling, picking, box selection) is the one under test.

const PT_PER_MM = 72 / 25.4;
const MARK = '#ff00ff';
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };

/** Bounds (pt) of the strokes inside the model window of the first page, and the window itself. */
function modelInk(text) {
  const clip = /(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+) re W n/.exec(text);
  assert.ok(clip, 'The PDF has no model window');
  const [x, y, w, h] = clip.slice(1, 5).map(Number);
  const start = clip.index + clip[0].length;
  const body = text.slice(start, text.indexOf('\nQ', start));
  let minX = Infinity, maxX = -Infinity;
  for (const m of body.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)) {
    const px = Number(m[1]);
    if (px < x - 1 || px > x + w + 1) continue; // a construction line runs to the window edge and beyond
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
  }
  return { window: { x, y, w, h }, body, minX, maxX };
}

export default {
  id: 'xline_block_extents',
  title: 'XLINE/RAY inside a block does not stretch Zoom Extents or PDF Fit; it still draws, picks, moves, deletes and box-selects',
  commands: ['ZE', 'PLOT', 'MOVE', 'ERASE', 'XLINE'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf, worldToPagePoint, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const selected = async () => [...(await summary()).selectionIds].sort();
    const clickCmd = async (cmd, tab) => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const clickAt = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y, { steps: 2 });
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const dragBox = async (from, to) => {
      const a = await worldToPagePoint(page, from.x, from.y);
      const b = await worldToPagePoint(page, to.x, to.y);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await page.mouse.up();
      await waitRaf(page);
    };
    const escape = async () => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await waitRaf(page); };
    /** Magenta pixels on the scene canvas in a thin band around the world point (x, y). */
    const magentaNear = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      return page.getByTestId('cad-scene-canvas').evaluate((canvas, p) => {
        const r = canvas.getBoundingClientRect();
        const sx = canvas.width / r.width;
        const sy = canvas.height / r.height;
        const data = canvas.getContext('2d').getImageData(Math.floor((p.x - 6 - r.x) * sx), Math.floor((p.y - 40 - r.y) * sy),
          Math.ceil(12 * sx), Math.ceil(80 * sy)).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] > 180) n++;
        return n;
      }, p);
    };
    const canvasSize = () => page.getByTestId('cad-scene-canvas').evaluate((c) => {
      const r = c.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });

    const xline = (id, x, y, extra = {}) => ({ ...base, id, type: 'xline', color: MARK, origin: { x, y }, dir: { x: 0, y: 1 }, ...extra });
    const plate = { ...base, id: 'plate', type: 'polyline', color: '#00aa00', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }] };
    // A field of 150 short marks on the plate: more than 128 objects, so the drawing uses its spatial index.
    const marks = Array.from({ length: 150 }, (_, i) => ({ ...base, id: `m${i}`, type: 'line', color: '#00aa00',
      p1: { x: 10 + (i % 15) * 12, y: 10 + Math.floor(i / 15) * 8 }, p2: { x: 12 + (i % 15) * 12, y: 10 + Math.floor(i / 15) * 8 } }));
    const blocks = {
      // A 20 mm frame with a construction line 5000 mm to the side (the evidence case).
      FRAMEX: { name: 'FRAMEX', basePoint: { x: 0, y: 0 }, entities: [
        { ...base, id: 'fx', type: 'polyline', color: '#00aa00', closed: true, vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] },
        xline('fxl', 5000, 0),
      ] },
      // Only a construction line.
      GUIDE: { name: 'GUIDE', basePoint: { x: 0, y: 0 }, entities: [xline('gl', 0, 0)] },
    };
    const insert = (id, blockName, x, y) => ({ ...base, id, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 });

    const openDrawing = async (name, entities) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = name;
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.blocks = { ...fixture.document.blocks, ...blocks };
      fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A3)', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false,
        showTitleBlock: false, title: 'PLATE', author: '', drawingNumber: '', revision: '' }];
      fixture.document.entities = entities;
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
    };
    const zoomExtentsFramesPlate = async () => {
      await clickCmd('ZE', 'View');
      const cam = (await getActiveDoc(page)).camera;
      const { w, h } = await canvasSize();
      assert.ok(Math.abs(cam.x - 100) < 2 && Math.abs(cam.y - 50) < 2, `Zoom Extents centres on (${cam.x.toFixed(1)}, ${cam.y.toFixed(1)}), not on the plate (100, 50)`);
      const fill = Math.max((200 * cam.zoom) / w, (100 * cam.zoom) / h);
      assert.ok(fill > 0.5, `the plate fills only ${(fill * 100).toFixed(1)} % of the view`);
      assert.ok(await magentaNear(150, 50) > 0, 'the construction line of the GUIDE block at x = 150 is not drawn');
      return `camera (${cam.x.toFixed(1)}, ${cam.y.toFixed(1)}), plate fills ${(fill * 100).toFixed(0)} % of the view, construction line drawn`;
    };

    try {
      await ctx.startBlankViaRibbon(page);
      // First a small drawing (the evidence case): the plate and the two blocks.
      await openDrawing('Plate with guides', [plate, insert('mix', 'FRAMEX', 20, 20), insert('guide', 'GUIDE', 150, 0)]);

      await recordStep('Zoom Extents frames the plate, not the block\'s construction line 5000 mm away', 'Ribbon › View › Zoom Extents', 'Verb-First (0 selection)', zoomExtentsFramesPlate);

      await recordStep('PDF Fit fills the sheet with the plate and prints the block\'s construction line across it', 'Output › Plot PDF › Plot Scale 0 › Download Vector PDF', 'Dialog → file', async () => {
        await clickCmd('PLOT', 'Output');
        await page.getByRole('textbox', { name: /Plot Scale/ }).fill('0');
        await waitRaf(page);
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
        const text = fs.readFileSync(await dl.path()).toString('latin1');
        const ink = modelInk(text);
        const plateMm = (ink.maxX - ink.minX) / PT_PER_MM;
        const windowMm = ink.window.w / PT_PER_MM;
        // 200 × 100 mm in a window about 2:1: Fit leaves a margin of about 10 %. Before, the plate was 1/25 of it.
        assert.ok(plateMm > windowMm * 0.6, `${dl.suggestedFilename()}: the plate is ${plateMm.toFixed(1)} mm wide in a ${windowMm.toFixed(1)} mm window`);
        assert.match(ink.body, /(^|\s)1 0 1 RG/m, `${dl.suggestedFilename()}: the construction line of the GUIDE block is not printed`);
        await escape();
        return `${dl.suggestedFilename()}: plate ${plateMm.toFixed(0)} mm of a ${windowMm.toFixed(0)} mm window, construction line printed`;
      });

      // Now the same with a field of marks: more than 128 objects, so the drawing uses its spatial index.
      await openDrawing('Plate with guides and marks', [plate, ...marks, insert('mix', 'FRAMEX', 20, 20), insert('guide', 'GUIDE', 150, 0)]);
      await recordStep('Large drawing: Zoom Extents frames the plate and the block of only a construction line is drawn', 'Ribbon › View › Zoom Extents', 'Verb-First (0 selection)', zoomExtentsFramesPlate);

      await recordStep('A block of only a construction line: click selects it, Move moves it, Delete deletes it', 'Click on the line › Home › Move › base, target › Delete', 'Noun-First', async () => {
        // Clear of the marks (they end at y = 82), so no point snaps to one of them.
        await clickAt(150, 92);
        assert.deepEqual(await selected(), ['guide'], `clicking the construction line selected ${JSON.stringify(await selected())}`);
        await clickCmd('MOVE', 'Home');
        await clickAt(150, 92);
        await clickAt(170, 92);
        await escape();
        const moved = (await getActiveDoc(page)).entities.find((e) => e.id === 'guide');
        assert.ok(moved && Math.abs(moved.position.x - 170) < 0.5 && Math.abs(moved.position.y) < 0.5, `the block is at ${JSON.stringify(moved?.position)} after Move`);
        await clickAt(170, 95);
        assert.deepEqual(await selected(), ['guide'], 'the moved construction line cannot be clicked');
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert.equal((await getActiveDoc(page)).entities.some((e) => e.id === 'guide'), false, 'Delete left the block');
        await clickCmd('ZE', 'View');
        const cam = (await getActiveDoc(page)).camera;
        assert.ok(Math.abs(cam.x - 100) < 2 && Math.abs(cam.y - 50) < 2, `Zoom Extents after Delete centres on (${cam.x.toFixed(1)}, ${cam.y.toFixed(1)})`);
        return 'selected, moved 20 mm, clicked again, deleted; Zoom Extents still frames the plate';
      });

      await recordStep('Far from the block\'s geometry its construction line is still drawn, picked and box-selected', 'Zoom to x = 5020 › click on the line › crossing box over it', 'Noun-First', async () => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, '4900,-100');
        await submitCli(page, '5140,200');
        await waitRaf(page);
        await escape();
        assert.ok(await magentaNear(5020, 50) > 0, 'the construction line at x = 5020 is not drawn: the block was culled by its box');
        await clickAt(5020, 120);
        assert.deepEqual(await selected(), ['mix'], `clicking the construction line far from the block selected ${JSON.stringify(await selected())}`);
        await escape();
        assert.deepEqual(await selected(), [], 'Escape kept the selection');
        // Right to left: a crossing box over the line only.
        await dragBox({ x: 5040, y: 140 }, { x: 5000, y: 100 });
        assert.deepEqual(await selected(), ['mix'], `a crossing box over the construction line selected ${JSON.stringify(await selected())}`);
        await escape();
        // Left to right: a window around the line only never selects the block (the line is endless).
        await dragBox({ x: 5000, y: 100 }, { x: 5040, y: 140 });
        assert.deepEqual(await selected(), [], `a window selected ${JSON.stringify(await selected())}`);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'drawn at x = 5020, click and crossing select the block, a window does not';
      });
    } finally {
      await context.close();
    }
  },
};
