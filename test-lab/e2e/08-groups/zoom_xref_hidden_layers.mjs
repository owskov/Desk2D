import assert from 'node:assert/strict';
import fs from 'node:fs';

// zoom-xref-skjult-02: a layer that is off or frozen inside an XREF never counts in Zoom Extents, PDF Fit or Window
// selection, also in a large drawing (more than 128 objects, the scene index) with every host layer on. Before, the
// index box counted the XREF's hidden layers: Zoom Extents zoomed out to a hidden line at 9000,9000 and the 200 × 100
// plate became tiny. Covered: a plain XREF, a rotated and scaled one, and one inside a block. Facit: Zoom Extents
// centres on the plate (100, 50) and fills the view with it; PDF Fit draws it about as wide as the window; a window
// around the XREF's visible part selects it. With the hidden layer turned on (a second drawing) Zoom Extents does
// reach the far line, and back on the first drawing it frames the plate again (no old extents kept).

const PT_PER_MM = 72 / 25.4;
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const lay = (name, extra = {}) => ({ name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra });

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
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
  }
  return { window: { x, y, w, h }, minX, maxX };
}

/** An XREF with its own layers: XR_VIS shows `visible`; XR_HIDE (off) holds a line at 9000,9000; XR_FRZ (frozen) a circle at -9000,-9000. */
const xref = (id, position, visible, extra = {}, hideOn = false) => ({
  ...base, id, type: 'xref', name: `XR_${id}`, fileName: `${id}.dxf`, position, scaleX: 1, scaleY: 1, rotation: 0, loaded: true, opacity: 0.8,
  layers: [lay('XR_VIS', { color: '#00aaff' }), lay('XR_HIDE', { visible: hideOn }), lay('XR_FRZ', { frozen: true })],
  entities: [
    ...visible.map((e, i) => ({ ...base, id: `${id}_v${i}`, layer: 'XR_VIS', ...e })),
    { ...base, id: `${id}_h`, layer: 'XR_HIDE', type: 'line', p1: { x: 9000, y: 9000 }, p2: { x: 9010, y: 9000 } },
    { ...base, id: `${id}_f`, layer: 'XR_FRZ', type: 'circle', center: { x: -9000, y: -9000 }, radius: 5 },
  ],
  ...extra,
});
const square = (s) => [{ type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: s, y: 0 }, { x: s, y: s }, { x: 0, y: s }] }];

export default {
  id: 'zoom_xref_hidden_layers',
  title: 'Off and frozen layers inside an XREF (plain, rotated, in a block) never count in Zoom Extents, PDF Fit or Window selection of a large drawing',
  commands: ['ZE', 'PLOT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf, worldToPagePoint, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const clickCmd = async (cmd, tab) => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const escape = async () => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await waitRaf(page); };
    const canvasSize = () => page.getByTestId('cad-scene-canvas').evaluate((c) => {
      const r = c.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });

    const plate = { ...base, id: 'plate', type: 'polyline', color: '#00aa00', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }] };
    // 150 short marks on the plate: more than 128 objects, so the drawing uses its scene index (the fast path).
    const marks = Array.from({ length: 150 }, (_, i) => ({ ...base, id: `m${i}`, type: 'line', color: '#00aa00',
      p1: { x: 10 + (i % 15) * 12, y: 10 + Math.floor(i / 15) * 8 }, p2: { x: 12 + (i % 15) * 12, y: 10 + Math.floor(i / 15) * 8 } }));
    const blocks = {
      // A block whose only content is an XREF with hidden layers.
      XRB: { name: 'XRB', basePoint: { x: 0, y: 0 }, entities: [xref('inblock', { x: 0, y: 0 }, [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } }])] },
    };
    const drawing = (hideOn) => [
      plate,
      ...marks,
      // Top right corner of the plate, clear of the marks (they end at x 182, y 82).
      xref('xr', { x: 184, y: 85 }, square(12), {}, hideOn),
      // Turned 90 degrees and scaled 2: its 5 long line runs from (20, 86) up to (20, 96).
      xref('turned', { x: 20, y: 86 }, [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } }], { rotation: Math.PI / 2, scaleX: 2, scaleY: 2 }),
      { ...base, id: 'blk', type: 'insert', blockName: 'XRB', position: { x: 90, y: 90 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];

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
      await waitRaf(page);
    };
    const zoomExtentsFramesPlate = async () => {
      await clickCmd('ZE', 'View');
      const doc = await getActiveDoc(page);
      assert.ok(doc.layers.every((l) => l.visible && !l.frozen), 'a host layer is off or frozen: the case under test is every host layer on');
      const cam = doc.camera;
      const { w, h } = await canvasSize();
      assert.ok(Math.abs(cam.x - 100) < 2 && Math.abs(cam.y - 50) < 2, `Zoom Extents centres on (${cam.x.toFixed(1)}, ${cam.y.toFixed(1)}), not on the plate (100, 50): a hidden XREF layer counted`);
      const fill = Math.max((200 * cam.zoom) / w, (100 * cam.zoom) / h);
      assert.ok(fill > 0.5, `the plate fills only ${(fill * 100).toFixed(1)} % of the view (zoom ${cam.zoom.toFixed(4)})`);
      return `camera (${cam.x.toFixed(1)}, ${cam.y.toFixed(1)}), zoom ${cam.zoom.toFixed(3)}, plate fills ${(fill * 100).toFixed(0)} % of the view`;
    };

    try {
      await ctx.startBlankViaRibbon(page);
      await openDrawing('Plate with hidden XREF layers', drawing(false));
      assert.ok((await summary()).entityCount > 128, 'the drawing must be large enough for the scene index');

      await recordStep('Large drawing, every host layer on: Zoom Extents frames the plate, not the hidden XREF layers 9000 away', 'Ribbon › View › Zoom Extents', 'Verb-First (0 selection)', zoomExtentsFramesPlate);

      await recordStep('A window around the visible part of the XREF selects it', 'Drag a window left to right around the XREF', 'Noun-First', async () => {
        const a = await worldToPagePoint(page, 182, 83);
        const b = await worldToPagePoint(page, 198, 99);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
        const ids = [...(await summary()).selectionIds].sort();
        await escape();
        assert.deepEqual(ids, ['xr'], `a window around the XREF's visible square selected ${JSON.stringify(ids)}`);
        return 'window selected the XREF';
      });

      await recordStep('PDF Fit fills the sheet with the plate (XREF in a block with hidden layers)', 'Output › Plot PDF › Plot Scale 0 › Download Vector PDF', 'Dialog → file', async () => {
        await clickCmd('PLOT', 'Output');
        await page.getByRole('textbox', { name: /Plot Scale/ }).fill('0');
        await waitRaf(page);
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
        const ink = modelInk(fs.readFileSync(await dl.path()).toString('latin1'));
        const plateMm = (ink.maxX - ink.minX) / PT_PER_MM;
        const windowMm = ink.window.w / PT_PER_MM;
        assert.ok(plateMm > windowMm * 0.6, `${dl.suggestedFilename()}: the plate is ${plateMm.toFixed(1)} mm wide in a ${windowMm.toFixed(1)} mm window`);
        await escape();
        return `${dl.suggestedFilename()}: plate ${plateMm.toFixed(0)} mm of a ${windowMm.toFixed(0)} mm window`;
      });

      await recordStep('With the XREF layer on, Zoom Extents reaches its far line; back on the first drawing it frames the plate again', 'Open the drawing with XR_HIDE on › Zoom Extents › first tab › Zoom Extents', 'Verb-First (0 selection)', async () => {
        await openDrawing('Plate with XREF layer on', drawing(true));
        await clickCmd('ZE', 'View');
        const far = (await getActiveDoc(page)).camera;
        // Plate and the line at 184 + 9000 = 9184: the centre lies near x 4600.
        assert.ok(far.x > 4000 && far.y > 4000, `with XR_HIDE on, Zoom Extents centres on (${far.x.toFixed(0)}, ${far.y.toFixed(0)}): the far line does not count`);
        await page.locator('.doc-tab', { hasText: 'Plate with hidden XREF layers' }).first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Plate with hidden XREF layers');
        await waitRaf(page);
        const back = await zoomExtentsFramesPlate();
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return `layer on: centre (${far.x.toFixed(0)}, ${far.y.toFixed(0)}); first drawing again: ${back}`;
      });

      await recordStep('Block inside an XREF on a layer turned on later (LAYON) is found by Zoom Extents and box selection (>128 objects)', 'Open drawing with hidden layer › LAYON › Zoom Extents › Crossing box', 'Command → canvas', async () => {
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        fixture.document.name = 'XREF block layer turned on';
        fixture.document.activeSpace = 'model';
        fixture.document.settings.units = 'mm';
        fixture.document.layers = [
          ...fixture.document.layers.filter((l) => l.name !== 'LATER_ON'),
          lay('LATER_ON', { visible: false }),
        ];
        fixture.document.blocks = {
          ...fixture.document.blocks,
          FAR_BLK: {
            name: 'FAR_BLK',
            basePoint: { x: 0, y: 0 },
            entities: [{ ...base, id: 'fb_l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 20 } }],
          },
        };
        fixture.document.entities = [
          plate,
          ...marks,
          {
            ...base,
            id: 'xr_blk',
            type: 'xref',
            name: 'XR_BLK',
            fileName: 'xr_blk.dxf',
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            loaded: true,
            opacity: 0.8,
            entities: [
              { ...base, id: 'xr_ins', type: 'insert', layer: 'LATER_ON', blockName: 'FAR_BLK', position: { x: 2500, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
            ],
          },
        ];
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'xref_block_later_on.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(fixture)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'XREF block layer turned on');
        await waitRaf(page);
        await clickCmd('ZE', 'View');
        const camBefore = (await getActiveDoc(page)).camera;
        assert.ok(Math.abs(camBefore.x - 100) < 5, `Before LAYON, expected centre near x=100, got ${camBefore.x.toFixed(1)}`);

        await submitCli(page, 'LAYON');
        await waitRaf(page);
        await clickCmd('ZE', 'View');
        const camAfter = (await getActiveDoc(page)).camera;
        assert.ok(camAfter.x > 1200, `After LAYON, expected Zoom Extents to include block at x=2550 (centre ~1275), got ${camAfter.x.toFixed(1)}`);

        const a = await worldToPagePoint(page, 2560, 30);
        const b = await worldToPagePoint(page, 2490, -10);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
        const ids = [...(await summary()).selectionIds];
        await escape();
        assert.ok(ids.includes('xr_blk'), `Crossing selection around newly visible XREF block selected ${JSON.stringify(ids)}`);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return `before LAYON x=${camBefore.x.toFixed(0)} → after LAYON x=${camAfter.x.toFixed(0)}, crossing selected xr_blk`;
      });

      await recordStep('Paper Space FIT viewport updates immediately after BSAVE expands a block', 'Open layout with FIT viewport › BEDIT › draw line to 5000 › BSAVE › back on layout', 'Block edit → Paper Space', async () => {
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        fixture.document.name = 'FIT viewport BSAVE';
        fixture.document.activeSpace = 'layout-fit';
        fixture.document.settings.units = 'mm';
        fixture.document.blocks = {
          FRAME: {
            name: 'FRAME',
            basePoint: { x: 0, y: 0 },
            entities: [{ ...base, id: 'f_red', type: 'line', color: '#ff0000', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
          },
        };
        fixture.document.entities = [
          { ...base, id: 'ins_frame', type: 'insert', blockName: 'FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        ];
        fixture.document.layouts = [{
          id: 'layout-fit',
          name: 'Sheet FIT',
          paperSize: 'A3',
          orientation: 'landscape',
          scale: 0,
          monochrome: false,
          showTitleBlock: false,
          title: 'FIT',
          author: '',
          drawingNumber: '',
          revision: '',
          viewports: [{ id: 'vp-fit', x: 20, y: 20, width: 380, height: 250, scale: 0, camera: { x: 50, y: 0, zoom: 1 }, locked: false, frozenLayers: [] }],
        }];
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'fit_viewport_bsave.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(fixture)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'FIT viewport BSAVE');
        await waitRaf(page);
        await waitRaf(page);

        const redSpanPx = () => page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          const ctx2d = canvas.getContext('2d');
          const { width, height } = canvas;
          const data = ctx2d.getImageData(0, 0, width, height).data;
          let minX = width, maxX = -1;
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const i = (y * width + x) * 4;
              if (data[i] > 180 && data[i + 1] < 80 && data[i + 2] < 80) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
              }
            }
          }
          return maxX >= minX ? maxX - minX : 0;
        });

        const beforePx = await redSpanPx();
        assert.ok(beforePx > 100, `Expected red 100 mm line to fill FIT viewport before BSAVE, got ${beforePx} px`);

        // Switch to Model Space, edit FRAME with BEDIT, add a line to x=5000, Save Block (BSAVE), and return to Sheet FIT.
        await page.locator('[data-testid="space-tab-model"]').click();
        await waitRaf(page);
        await submitCli(page, 'BEDIT');
        const editGeomBtn = page.getByTestId('bedit-edit-geometry-btn');
        await editGeomBtn.waitFor({ state: 'visible', timeout: 4000 });
        await editGeomBtn.click();
        await page.locator('.bedit-banner').first().waitFor({ state: 'visible', timeout: 4000 });
        await waitRaf(page);
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '5000,0');
        await submitCli(page, '');
        await waitRaf(page);
        await page.locator('button', { hasText: /^Save Block \(BSAVE\)$/ }).first().click();
        await page.locator('.bedit-banner').first().waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);

        await page.locator('[data-testid="space-tab-Sheet FIT"]').click();
        await waitRaf(page);
        await waitRaf(page);
        const afterPx = await redSpanPx();
        assert.ok(afterPx < beforePx * 0.25, `After BSAVE extended block to 5000 mm, red 100 mm line stayed ${afterPx} px (before ${beforePx} px)`);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return `red 100 mm line shrank from ${beforePx} px to ${afterPx} px after BSAVE`;
      });
    } finally {
      await context.close();
    }
  },
};
