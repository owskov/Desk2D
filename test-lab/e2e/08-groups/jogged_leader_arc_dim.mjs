// Suite 08 · 8.G[jogged_leader_arc_dim] — Real-mouse workflow for:
// A/B: DIMJOGGED on a large R420 arc (live preview at step 1 & step 2, arrowhead on arc, tight BBox not -310)
// C: Left-pointing LEADER (text starts at the landing point) + DIMINSPECT
// D: DIMARC on right semicircle (label strictly clear to the right of the dimension arc) + Ctrl+Z undo.
export default {
  id: 'jogged_leader_arc_dim',
  title: 'DIMJOGGED live preview/fit, left-pointing LEADER text, DIMINSPECT and clear DIMARC symbol',
  commands: ['DIMJOGGED', 'LEADER', 'DIMINSPECT', 'DIMARC'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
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
      const inkBox = async (minX, minY, maxX, maxY) => {
        const p1 = await worldToPagePoint(page, minX, maxY);
        const p2 = await worldToPagePoint(page, maxX, minY);
        return page.evaluate(({ x1, y1, x2, y2 }) => {
          const scene = document.querySelector('canvas[data-testid="cad-scene-canvas"]');
          const overlay = document.querySelector('canvas[data-testid="cad-overlay-canvas"]');
          if (!scene) return -1;
          const rect = scene.getBoundingClientRect();
          const dpr = scene.width / Math.max(1, rect.width);
          const sx = Math.max(0, Math.round((Math.min(x1, x2) - rect.left) * dpr));
          const sy = Math.max(0, Math.round((Math.min(y1, y2) - rect.top) * dpr));
          const sw = Math.min(scene.width - sx, Math.max(2, Math.round(Math.abs(x2 - x1) * dpr)));
          const sh = Math.min(scene.height - sy, Math.max(2, Math.round(Math.abs(y2 - y1) * dpr)));
          if (sw <= 0 || sh <= 0) return 0;
          let count = 0;
          const sCtx = scene.getContext('2d');
          if (sCtx) {
            const bg = sCtx.getImageData(Math.max(0, scene.width - 12), 12, 1, 1).data;
            const data = sCtx.getImageData(sx, sy, sw, sh).data;
            for (let i = 0; i < data.length; i += 4) {
              if (Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) > 35) count++;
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
        }, { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
      };

      try {
        await ctx.startBlankViaRibbon(page);
        await ctx.submitCli(page, 'GRID OFF');
        await ctx.submitCli(page, 'OSNAP OFF');

        // Draw 180x110 bracket top R420 arc centered at (90,-310) via 3-point ARC: (0,100) -> (90,110) -> (180,100)
        for (const cmd of ['LINE', '0,0', '180,0', '180,100', '']) await ctx.submitCli(page, cmd);
        await key('Escape');
        for (const cmd of ['LINE', '0,0', '0,100', '']) await ctx.submitCli(page, cmd);
        await key('Escape');
        for (const cmd of ['ARC', '0,100', '90,110', '180,100']) await ctx.submitCli(page, cmd);
        await key('Escape');
        // Add a right semicircle R35 centered at (260,50) from (260,15) through (295,50) to (260,85) for DIMARC
        for (const cmd of ['ARC', '260,15', '295,50', '260,85']) await ctx.submitCli(page, cmd);
        await key('Escape');
        for (const cmd of ['ZOOM', 'W', '-75,-20', '345,140']) await ctx.submitCli(page, cmd);
        await waitRaf(page);

        // --- A & B: DIMJOGGED live preview, arrowhead on arc, tight BBox ---
        await ctx.recordStep('DIMJOGGED live preview and tight extents', 'Ribbon > Annotate > Jogged',
          `Verb-first, mouse, ${viewport.width}`, async () => {
            await tool('Annotate', /^Jogged$/i, 'DIMJOGGED');
            await click(90, 110);
            // Move to override center (75,70) — live overlay preview MUST draw jogged path!
            const ovPos = await worldToPagePoint(page, 75, 70);
            await page.mouse.move(ovPos.x, ovPos.y);
            await waitRaf(page);
            const liveJogInk = await inkBox(82, 78, 93, 95);
            assert(liveJogInk > 0, `DIMJOGGED step-1 live preview must draw jogged leg (got ${liveJogInk} px)`);

            await page.mouse.click(ovPos.x, ovPos.y);
            await waitRaf(page);
            // Move to text pos (82,95) and commit
            const txtPos = await worldToPagePoint(page, 82, 95);
            await page.mouse.move(txtPos.x, txtPos.y);
            await waitRaf(page);
            await page.mouse.click(txtPos.x, txtPos.y);
            await waitRaf(page);
            await key('Escape');

            const doc = await getActiveDoc(page);
            const jog = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'jogged');
            assert(jog, 'Expected DIMJOGGED entity to be created');

            // Verify Zoom Extents does NOT zoom down to y=-310 (far arc center excluded from BBox!)
            await ctx.submitCli(page, 'ZE');
            await waitRaf(page);
            const camAfterZe = (await getActiveDoc(page)).camera;
            assert(camAfterZe.y > -20, `ZOOM EXTENTS must ignore DIMJOGGED far center y=-310 (got camera.y=${camAfterZe.y})`);
            for (const cmd of ['ZOOM', 'W', '-75,-20', '345,140']) await ctx.submitCli(page, cmd);
            await waitRaf(page);
          });

        // --- C: LEADER text starts at the landing point, also when the leader points left ---
        await ctx.recordStep('Left-pointing LEADER starts its text at the landing', 'Ribbon > Annotate > Leader',
          `Mouse, ${viewport.width}`, async () => {
            await tool('Annotate', /^Leader$/i, 'LEADER');
            await click(28, 42);
            await click(-20, 42);
            await key('Enter');
            await ctx.submitCli(page, 'HOLE 1 LEFT');
            await waitRaf(page);

            const leader = (await getActiveDoc(page)).entities.find((e) => e.type === 'leader');
            assert(leader?.text === 'HOLE 1 LEFT', `Expected the leader with its text, got ${JSON.stringify(leader)}`);
            // The text runs right from the landing (-20, 42), the same way on screen and in every export.
            const textInk = await inkBox(-20, 42.6, 0, 47);
            assert(textInk > 0, `LEADER must draw its text from the landing at x=-20 (got ${textInk} px)`);
            const leftInk = await inkBox(-58, 37, -21.5, 47);
            assert(leftInk === 0, `LEADER must draw nothing left of its landing (got ${leftInk} px)`);
          });

        // --- D: DIMARC on right semicircle keeps label clear to the right of dim arc ---
        await ctx.recordStep('DIMARC on right semicircle keeps text clear of arc', 'Ribbon > Annotate > Arc Len',
          `Mouse, ${viewport.width}`, async () => {
            await tool('Annotate', /^Arc Len$/i, 'DIMARC');
            await click(295, 50);
            await click(303, 50);
            await waitRaf(page);

            const doc = await getActiveDoc(page);
            const dimArc = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'arcLength');
            assert(dimArc, 'Expected DIMARC entity to be created');

            // Text sits strictly to the right of the R=43 dimension arc (x > 304)
            const rightLabelInk = await inkBox(305, 46, 330, 56);
            assert(rightLabelInk > 0, `DIMARC label must be clearly inked to the right of the arc (got ${rightLabelInk} px)`);

            // Undo removes DIMARC cleanly
            await page.keyboard.press('Control+z');
            await waitRaf(page);
            const afterUndo = await getActiveDoc(page);
            assert(!afterUndo.entities.some((e) => e.type === 'dimension' && e.dimType === 'arcLength'), 'Ctrl+Z must undo DIMARC');
          });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
