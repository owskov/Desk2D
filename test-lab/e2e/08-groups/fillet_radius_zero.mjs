// FILLET with radius 0 on corners that are already rounded: loose lines and a polyline, mouse-driven from the Ribbon.
export default {
  id: 'fillet_radius_zero',
  title: 'FILLET R=0 makes rounded corners sharp again (lines and polyline) in one undo step',
  commands: ['FILLET'],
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
      const chip = async (label) => {
        await page.locator('.cli-opt-chip', { hasText: label }).first().click();
        await waitRaf(page);
      };
      const startFillet = async () => {
        await key('Escape');
        await key('Escape');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Fillet$/i);
        assert((await state()).activeCommand?.name === 'FILLET', 'Fillet button did not start FILLET');
      };
      const setRadius = async (r) => {
        await chip(/^Radius$/i);
        await page.keyboard.type(String(r));
        await key('Enter');
      };
      const near = (p, x, y) => Math.hypot(p.x - x, p.y - y) < 1e-6;
      const arcs = (d) => d.entities.filter((e) => e.type === 'arc');
      try {
        await ctx.startBlankViaRibbon(page);
        // Two loose lines with a gap at the corner (100,60), and a closed 100x60 rectangle polyline further right.
        for (const input of ['LINE', '0,60', '80,60']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '100,0', '100,40']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['RECTANG', '200,0', '300,60']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['ZOOM', 'W', '-20,-30', '320,90']) await ctx.submitCli(page, input);
        await waitRaf(page);

        await ctx.recordStep('FILLET R=0 on lines', 'Ribbon > Home > Fillet', `Verb-first, mouse, ${viewport.width}`, async () => {
          await startFillet();
          await setRadius(15);
          await click(40, 60);
          await click(100, 20);
          await key('Escape');
          const rounded = await getActiveDoc(page);
          assert(arcs(rounded).length === 1, 'R=15 should add one fillet arc');
          const depth = (await state()).undoDepth;

          await startFillet();
          await chip(/R=0/i);
          await click(40, 60);
          await click(100, 20);
          const logs = (await state()).lastLogs || [];
          await key('Escape');
          const sharp = await getActiveDoc(page);
          assert(arcs(sharp).length === 0, 'R=0 must remove the old fillet arc');
          const [h, v] = sharp.entities.filter((e) => e.type === 'line');
          assert(near(h.p2, 100, 60) && near(v.p2, 100, 60), 'Lines must meet at the sharp corner (100,60)');
          assert(logs.some((l) => /Sharp corner created/i.test(l)), 'Missing "Sharp corner created" message');
          assert((await state()).undoDepth === depth + 1, 'R=0 must be exactly one undo step');
          await key('Control+z');
          const undone = await getActiveDoc(page);
          assert(JSON.stringify(undone.entities) === JSON.stringify(rounded.entities), 'One Undo must restore the rounded corner');
          await key('Control+y');
          assert(arcs(await getActiveDoc(page)).length === 0, 'Redo must make the corner sharp again');
          // Re-round the same corner (R=15 -> R=25 keeps the R=15 arc: R>0 behaviour, unchanged), then R=0 removes both.
          await key('Control+z');
          await startFillet();
          await setRadius(25);
          await click(30, 60);
          await click(100, 10);
          await key('Escape');
          assert(arcs(await getActiveDoc(page)).length === 2, 'Re-round at R=25 should leave two arcs at the corner');
          await startFillet();
          await chip(/R=0/i);
          await click(30, 60);
          await click(100, 10);
          await key('Escape');
          const clean = await getActiveDoc(page);
          assert(arcs(clean).length === 0, 'R=0 after a re-round must remove every old arc of that corner');
          const [h2, v2] = clean.entities.filter((e) => e.type === 'line');
          assert(near(h2.p2, 100, 60) && near(v2.p2, 100, 60), 'Lines must meet at the sharp corner after the re-round');
          return 'Rounded at R=15, sharp again at R=0 with the old arc removed; one Undo restores the arc, Redo removes it; after a re-round to R=25, R=0 removes both arcs';
        });

        await ctx.recordStep('FILLET R=0 on polyline', 'Ribbon > Home > Fillet > Polyline', `Verb-first, mouse, ${viewport.width}`, async () => {
          const poly = () => getActiveDoc(page).then((d) => d.entities.find((e) => e.type === 'polyline'));
          await startFillet();
          await setRadius(10);
          await chip(/^Polyline$/i);
          await click(250, 0);
          const rounded = await poly();
          assert(rounded.vertices.length === 8, `R=10 should round 4 corners (got ${rounded.vertices.length} vertices)`);
          const depth = (await state()).undoDepth;

          await startFillet();
          await chip(/R=0/i);
          await chip(/^Polyline$/i);
          await click(250, 0);
          const logs = (await state()).lastLogs || [];
          const sharp = await poly();
          assert(!logs.some((l) => /too large/i.test(l)), 'R=0 must not report "too large"');
          assert(logs.some((l) => /Made 4 rounded corner\(s\) sharp/i.test(l)), 'Missing sharp-corner message');
          assert(sharp.vertices.length === 4 && sharp.vertices.every((p) => !(p.bulge ?? 0)), 'Polyline must have 4 sharp corners');
          for (const [x, y] of [[200, 0], [300, 0], [300, 60], [200, 60]]) {
            assert(sharp.vertices.some((p) => near(p, x, y)), `Missing sharp corner ${x},${y}`);
          }
          assert((await state()).undoDepth === depth + 1, 'Polyline R=0 must be exactly one undo step');
          await key('Control+z');
          assert((await poly()).vertices.length === 8, 'One Undo must restore the rounded polyline');

          await key('Control+y');
          await startFillet();
          await chip(/R=0/i);
          await chip(/^Polyline$/i);
          await click(250, 0);
          const again = (await state()).lastLogs || [];
          assert(again.some((l) => /No rounded corners to make sharp/i.test(l)), 'Sharp polyline needs a clear "nothing to do" message');
          assert((await state()).undoDepth === depth + 1, 'Nothing-to-do must not add an undo step');
          return 'Rounded at R=10, all 4 corners sharp at R=0, one Undo restores, a sharp polyline reports nothing to do';
        });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
