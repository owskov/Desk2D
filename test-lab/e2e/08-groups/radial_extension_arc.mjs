// Suite 08 · 8.G[radial_extension_arc] — DIMRADIUS and DIMDIAMETER on an internal fillet arc
// (radiusmaal-fri-luft-01). Mouse-first from the Ribbon: place DIMRADIUS in the open corner of an
// L-bracket internal fillet R12 and verify visible canvas ink on the extension arc (not floating in air),
// drag the textPos grip into the arc span and back out, verify DIMDIAMETER on the same arc, and verify
// Undo restores the drawing cleanly.
export default {
  id: 'radial_extension_arc',
  title: 'Radial and diameter dimensions on arcs draw visible extension arcs when text is outside the arc span',
  commands: ['DIMRADIUS', 'DIMDIAMETER'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const click = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
      };
      const tool = async (tab, label, cmd) => {
        await key('Escape');
        await key('Escape');
        await clickRibbonTab(page, tab);
        await clickRibbonTool(page, label);
        assert((await state()).activeCommand?.name === cmd, `${label} did not start ${cmd}`);
      };
      /** Count non-background pixels across both scene and overlay CAD canvases around a world coordinate. */
      const inkAround = async (wx, wy, halfPx = 5) => {
        const pt = await worldToPagePoint(page, wx, wy);
        return page.evaluate(({ x, y, r }) => {
          const scene = document.querySelector('canvas[data-testid="cad-scene-canvas"]');
          const overlay = document.querySelector('canvas[data-testid="cad-overlay-canvas"]');
          if (!scene) return -1;
          const rect = scene.getBoundingClientRect();
          const dpr = scene.width / Math.max(1, rect.width);
          const cx = Math.round((x - rect.left) * dpr);
          const cy = Math.round((y - rect.top) * dpr);
          const rad = Math.max(2, Math.round(r * dpr));
          const sx = Math.max(0, cx - rad);
          const sy = Math.max(0, cy - rad);
          const sw = Math.min(scene.width - sx, rad * 2 + 1);
          const sh = Math.min(scene.height - sy, rad * 2 + 1);
          if (sw <= 0 || sh <= 0) return 0;
          let count = 0;
          const sCtx = scene.getContext('2d');
          if (sCtx) {
            const bg = sCtx.getImageData(Math.max(0, scene.width - 12), 12, 1, 1).data;
            const data = sCtx.getImageData(sx, sy, sw, sh).data;
            for (let i = 0; i < data.length; i += 4) {
              const diff = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
              if (diff > 35) count++;
            }
          }
          const oCtx = overlay ? overlay.getContext('2d') : null;
          if (oCtx) {
            const data = oCtx.getImageData(sx, sy, sw, sh).data;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 35) count++;
            }
          }
          return count;
        }, { x: pt.x, y: pt.y, r: halfPx });
      };

      const DEG = Math.PI / 180;
      // L-bracket with internal fillet R12 at center (42,42), arc 180°..270° from (30,42) to (42,30)
      const filletPick = [42 - 12 * Math.SQRT1_2, 42 - 12 * Math.SQRT1_2];
      // Midpoint along the extension arc (around 110°, well clear of the bracket edges and the radial line at 45°)
      const extArcSample = [42 + 12 * Math.cos(110 * DEG), 42 + 12 * Math.sin(110 * DEG)];
      // Outside arrow tip at 45° on the R12 circle
      const oppRim = [42 + 12 * Math.SQRT1_2, 42 + 12 * Math.SQRT1_2];

      try {
        await ctx.startBlankViaRibbon(page);
        // Turn grid off so canvas pixel checks only see drawing + dimension ink
        await ctx.submitCli(page, 'GRID OFF');
        await ctx.submitCli(page, 'OSNAP OFF');
        // Draw L-bracket polyline and fillet the inner corner (30,30) with R12
        for (const cmd of ['PLINE', '0,0', '0,70', '30,70', '30,30', '90,30', '90,0', 'C']) {
          await ctx.submitCli(page, cmd);
        }
        await key('Escape');
        await ctx.submitCli(page, 'FILLET');
        await ctx.submitCli(page, 'R');
        await ctx.submitCli(page, '12');
        await click(30, 50);
        await click(60, 30);
        await key('Escape');
        for (const cmd of ['ZOOM', 'W', '-15,-15', '105,85']) await ctx.submitCli(page, cmd);
        await waitRaf(page);

        const beforeInk = await inkAround(...extArcSample, 5);
        assert(beforeInk === 0, `Expected empty canvas at extension arc sample before DIMRADIUS, got ${beforeInk} ink pixels`);

        await ctx.recordStep('DIMRADIUS on internal fillet with text in open corner', 'Ribbon > Annotate > Radius',
          `Verb-first, mouse, ${viewport.width}`, async () => {
            await tool('Annotate', /^Radius$/i, 'DIMRADIUS');
            await click(...filletPick);
            // Move mouse into open corner (live preview must already draw the extension arc!)
            const previewPos = await worldToPagePoint(page, 65, 65);
            await page.mouse.move(previewPos.x, previewPos.y);
            await waitRaf(page);
            const previewInk = await inkAround(...extArcSample, 6);
            assert(previewInk > 0, `Live DIMRADIUS preview must draw the extension arc in open corner (got ${previewInk} px)`);

            await page.mouse.click(previewPos.x, previewPos.y);
            await waitRaf(page);
            await key('Escape');

            const doc = await getActiveDoc(page);
            const rDim = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'radius');
            assert(rDim, 'Expected radius dimension to be created');
            assert(Math.abs(Math.hypot(rDim.p2.x - rDim.p1.x, rDim.p2.y - rDim.p1.y) - 12) < 1e-4, 'Radius must stay 12');

            const afterExtInk = await inkAround(...extArcSample, 6);
            const afterTipInk = await inkAround(...oppRim, 5);
            assert(afterExtInk > 0, `Committed DIMRADIUS must show visible extension arc ink at 110° (got ${afterExtInk} px)`);
            assert(afterTipInk > 0, `Committed DIMRADIUS must show visible arrowhead ink at 45° rim (got ${afterTipInk} px)`);
            return `R12.00 created with visible extension arc (${afterExtInk} px) meeting the arrowhead (${afterTipInk} px)`;
          });

        await ctx.recordStep('Drag textPos grip into arc span removes extension arc; dragging back restores it', 'Mouse grip drag',
          `Grip edit, ${viewport.width}`, async () => {
            // Select the dimension by clicking directly on its extension arc at 110°!
            await click(...extArcSample);
            assert((await state()).selectionIds?.length === 1, 'Expected radius dimension to be selected by clicking extension arc');
            const beforeDrag = (await getActiveDoc(page)).entities.find((e) => e.type === 'dimension' && e.dimType === 'radius');
            // Click textPos grip and move it into the arc span at (20, 20)
            await click(beforeDrag.textPos.x, beforeDrag.textPos.y);
            await click(20, 20);
            await key('Escape');

            const inkInsideSpan = await inkAround(...extArcSample, 5);
            assert(inkInsideSpan === 0, `Extension arc must disappear when textPos is inside the arc span (got ${inkInsideSpan} px)`);

            // Drag back to open corner (65, 65)
            const afterIn = (await getActiveDoc(page)).entities.find((e) => e.type === 'dimension' && e.dimType === 'radius');
            await click(afterIn.textPos.x, afterIn.textPos.y);
            await click(afterIn.textPos.x, afterIn.textPos.y);
            await click(65, 65);
            await key('Escape');

            const inkRestored = await inkAround(...extArcSample, 6);
            assert(inkRestored > 0, `Extension arc must reappear when textPos moves back to open corner (got ${inkRestored} px)`);
            return 'Extension arc hides inside arc span and reappears outside on grip drag';
          });

        await ctx.recordStep('DIMDIAMETER on same fillet and Undo', 'Ribbon > Annotate > Diameter; Ctrl+Z',
          `Verb-first, mouse, ${viewport.width}`, async () => {
            await tool('Annotate', /^Diameter$/i, 'DIMDIAMETER');
            await click(...filletPick);
            await click(72, 52);
            await key('Escape');

            const doc = await getActiveDoc(page);
            const dDim = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'diameter');
            assert(dDim, 'Expected diameter dimension to be created');
            assert(Math.abs(Math.hypot(dDim.p2.x - dDim.p1.x, dDim.p2.y - dDim.p1.y) - 12) < 1e-4, 'Diameter radius must stay 12');

            await key('Control+z');
            const afterUndo = await getActiveDoc(page);
            assert(!afterUndo.entities.some((e) => e.type === 'dimension' && e.dimType === 'diameter'), 'Undo must remove DIMDIAMETER');
            return 'DIMDIAMETER created with Ø24.00 and undone cleanly';
          });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
