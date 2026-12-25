const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;

export default {
  id: 'breakatpoint_layuniso',
  title: 'BREAKATPOINT two-step with OSNAP & preselection, BREAK First point with OSNAP',
  commands: ['BREAKATPOINT', 'BREAK'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, waitRaf, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });

    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const click = async (wx, wy, dxPx = 0, dyPx = 0) => {
      const pos = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(pos.x + dxPx, pos.y + dyPx, { steps: 4 });
      await waitRaf(page);
      await page.mouse.click(pos.x + dxPx, pos.y + dyPx);
      await waitRaf(page);
    };
    const hover = async (wx, wy, dxPx = 0, dyPx = 0) => {
      const pos = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(pos.x + dxPx, pos.y + dyPx, { steps: 4 });
      await waitRaf(page);
    };
    const makeCross = async () => {
      await ctx.startBlankViaRibbon(page);
      // Draw vertical wall FIRST so naive nearest-hit at crossing would steal it from the horizontal wall
      for (const cmd of ['LINE', '3000,0', '3000,4000', '', 'LINE', '0,2000', '6000,2000', '']) {
        await submitCli(page, cmd);
      }
      await submitCli(page, 'ZE');
      await waitRaf(page);
      const doc = await getActiveDoc(page);
      assert(doc.entities.length === 2, `Expected 2 crossing lines, got ${doc.entities.length}`);
      return doc;
    };

    try {
      await ctx.recordStep('BREAKATPOINT', 'Verb-first two-step + OSNAP at crossing', 'Real mouse', async () => {
        await makeCross();
        await submitCli(page, 'BREAKATPOINT');
        await waitRaf(page);
        // Step 0: object pick — OSNAP picker button must be hidden during object pick
        assert((await page.locator('.snap-picker').count()) === 0, 'OSNAP should be off while picking object');
        await click(1200, 2000);
        // Must NOT split on first click; must advance to split point step with OSNAP enabled
        let doc = await getActiveDoc(page);
        assert(doc.entities.length === 2, `First click must pick object without splitting (got ${doc.entities.length} entities)`);
        assert((await state()).activeCommand?.name === 'BREAKATPOINT', 'BREAKATPOINT must wait for split point');
        assert((await page.locator('.snap-picker').count()) === 1, 'OSNAP must be active on split point step');

        // Hover 3 px off the crossing (3000,2000) and click — OSNAP must snap exactly to (3000,2000)
        await hover(3000, 2000, 3, -3);
        await click(3000, 2000, 3, -3);
        doc = await getActiveDoc(page);
        assert(doc.entities.length === 3, `Expected 3 lines after split, got ${doc.entities.length}`);
        const vertical = doc.entities.filter((e) => e.type === 'line' && near(e.p1.x, 3000) && near(e.p2.x, 3000));
        const horizontal = doc.entities
          .filter((e) => e.type === 'line' && near(e.p1.y, 2000) && near(e.p2.y, 2000))
          .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
        assert(vertical.length === 1, 'Vertical line must stay intact');
        assert(horizontal.length === 2, 'Horizontal line must split in two');
        assert(near(Math.max(horizontal[0].p1.x, horizontal[0].p2.x), 3000, 1e-3), `Expected exact X=3000, got ${JSON.stringify(horizontal[0])}`);
        assert(near(Math.min(horizontal[1].p1.x, horizontal[1].p2.x), 3000, 1e-3), `Expected exact X=3000, got ${JSON.stringify(horizontal[1])}`);
        return 'Picked horizontal wall then snapped split to exact crossing (3000,2000)';
      });

      await ctx.recordStep('BREAKATPOINT', 'Noun-first preselected line + off-object rejection', 'Real mouse', async () => {
        await makeCross();
        // Preselect horizontal line with real mouse click
        await click(1200, 2000);
        await submitCli(page, 'BREAKATPOINT');
        await waitRaf(page);
        assert((await page.locator('.snap-picker').count()) === 1, 'Preselected BREAKATPOINT must enable OSNAP immediately');

        // Click far outside the horizontal line -> must refuse and keep command active
        await click(1200, 3500);
        let doc = await getActiveDoc(page);
        assert(doc.entities.length === 2, 'Off-object click must not split');
        assert((await state()).activeCommand?.name === 'BREAKATPOINT', 'Command must stay active after off-object click');

        // Now click 3 px from crossing -> exact split on preselected horizontal line
        await click(3000, 2000, 3, -3);
        doc = await getActiveDoc(page);
        const vertical = doc.entities.filter((e) => e.type === 'line' && near(e.p1.x, 3000) && near(e.p2.x, 3000));
        const horizontal = doc.entities
          .filter((e) => e.type === 'line' && near(e.p1.y, 2000) && near(e.p2.y, 2000))
          .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
        assert(vertical.length === 1 && horizontal.length === 2, 'Only preselected horizontal line must split');
        assert(near(Math.max(horizontal[0].p1.x, horizontal[0].p2.x), 3000, 1e-3), 'Preselected split must snap to exact crossing');
        return 'Preselected horizontal line rejected off-object click and snapped exact crossing';
      });

      await ctx.recordStep('BREAK', 'First point option uses OSNAP at crossing', 'Real mouse', async () => {
        await makeCross();
        await submitCli(page, 'BREAK');
        await waitRaf(page);
        await click(1200, 2000);
        // Click [First point] option chip so 1st break point uses OSNAP
        await page.locator('.cli-opt-chip', { hasText: /First point/i }).click();
        await waitRaf(page);
        assert((await page.locator('.snap-picker').count()) === 1, 'BREAK First point must enable OSNAP');
        await click(3000, 2000, 3, -3);
        await submitCli(page, '4000,2000');
        const doc = await getActiveDoc(page);
        const horizontal = doc.entities
          .filter((e) => e.type === 'line' && near(e.p1.y, 2000) && near(e.p2.y, 2000))
          .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
        assert(horizontal.length === 2, 'BREAK must split horizontal line into two segments');
        assert(near(Math.max(horizontal[0].p1.x, horizontal[0].p2.x), 3000, 1e-3), 'First break point must snap exactly to X=3000');
        assert(near(Math.min(horizontal[1].p1.x, horizontal[1].p2.x), 4000, 1e-3), 'Second break point must land at X=4000');
        return 'BREAK [First point] snapped exact crossing (3000,2000) to (4000,2000)';
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Zero page/console errors');
    } finally {
      await context.close();
    }
  },
};
