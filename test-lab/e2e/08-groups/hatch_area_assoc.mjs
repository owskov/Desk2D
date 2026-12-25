// Hatch area and associative holes, mouse-first in the real app (Core): Properties › Area of a ring with an island
// is the area that is drawn (6800, not 6000), AREA › Object accepts the hatch with the same number, and a hatch
// moved with Select All while its hole's circle sits on a locked layer keeps its hole and says it is no longer
// associative. One Undo restores the associative hatch.
export default {
  id: 'hatch_area_assoc',
  title: 'Hatch net area as drawn (Properties, AREA) and holes kept when a boundary stays on a locked layer',
  commands: ['HATCH', 'AREA', 'MOVE'],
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
      const cli = async (...inputs) => { for (const input of inputs) await ctx.submitCli(page, input); await key('Escape'); };
      const hatches = (d) => d.entities.filter((e) => e.type === 'hatch');
      const propsArea = async () => {
        const row = page.locator('.prop-kv', { has: page.locator('span', { hasText: /^Area$/ }) }).first();
        if (!(await row.isVisible())) {
          // Properties may sit collapsed on the left edge rail: open it as a user would.
          const rail = page.locator('[data-testid="props-edge-rail"] button');
          if (await rail.isVisible()) await rail.click();
        }
        await row.waitFor({ state: 'visible', timeout: 5000 });
        const value = (await row.locator('strong').innerText()).trim();
        const flyoutClose = page.locator('aside.props-dock.dock-flyout > .dock-header button.dock-close').first();
        if (await flyoutClose.isVisible()) {
          await flyoutClose.click();
          await waitRaf(page);
        }
        return value;
      };
      try {
        await ctx.startBlankViaRibbon(page);

        await ctx.recordStep('Hatch area as drawn', 'Canvas click > Properties › Area', `Noun-first, mouse, ${viewport.width}`, async () => {
          // Ring 100x100 with a 60x60 hole and a 20x20 island in the hole: drawn area 10000 − 3600 + 400 = 6800.
          await cli('RECTANG', '0,0', '100,100');
          await cli('RECTANG', '20,20', '80,80');
          await cli('RECTANG', '40,40', '60,60');
          await cli('ZOOM', 'W', '-40,-40', '360,340');
          await ctx.submitCli(page, 'HATCH');
          await click(10, 10);
          await key('Enter');
          await key('Escape');
          const doc = await getActiveDoc(page);
          assert(hatches(doc).length === 1 && hatches(doc)[0].loops.length === 3, `HATCH should make one hatch with 3 loops (got ${hatches(doc).map((h) => h.loops.length)})`);
          await click(10, 10); // inside the filled ring, away from every edge: picks the hatch
          const sel = (await state()).selectionIds;
          assert(sel.length === 1 && sel[0] === hatches(doc)[0].id, `Click in the ring should select the hatch (got ${sel})`);
          const shown = await propsArea();
          assert(/^6800\.00\s*mm²$/.test(shown), `Properties › Area must show the drawn area 6800.00 mm² (got "${shown}")`);
          await key('Escape');
          return `Properties › Area = ${shown} for ring + island`;
        });

        await ctx.recordStep('AREA › Object on a hatch', 'Command line AREA > Object > canvas click', `Verb-first, mouse, ${viewport.width}`, async () => {
          await ctx.submitCli(page, 'AREA');
          await page.locator('.cli-opt-chip', { hasText: /^Object$/i }).first().click();
          await waitRaf(page);
          await click(10, 10);
          const logs = (await state()).lastLogs || [];
          await key('Escape');
          assert(!logs.some((l) => /not a closed boundary/i.test(l)), `AREA rejected the hatch: ${logs.join(' | ')}`);
          assert(logs.some((l) => /AREA \(Object\): Area = 6800\.00 mm²/.test(l)), `AREA › Object must give 6800.00 mm² (got ${logs.join(' | ')})`);
          return 'AREA › Object = 6800.00 mm², same as Properties';
        });

        await ctx.recordStep('Hole kept when its boundary is locked', 'Ctrl+A > Ribbon > Home > Move', `Noun-first, mouse, ${viewport.width}`, async () => {
          await key('Escape');
          await page.locator('canvas').first().hover();
          await key('Control+a');
          await key('Delete');
          assert((await state()).entityCount === 0, 'Ctrl+A, Delete should clear the drawing');
          // Outer square on layer 0, hole circle on layer L.
          await cli('RECTANG', '0,0', '100,100');
          await ctx.submitCli(page, '-LAYER');
          await ctx.submitCli(page, 'M');
          await ctx.submitCli(page, 'L');
          await key('Escape');
          await key('Escape');
          await cli('CIRCLE', '50,50', '20');
          await ctx.submitCli(page, '-LAYER');
          await ctx.submitCli(page, 'S');
          await ctx.submitCli(page, '0');
          await key('Escape');
          await key('Escape');
          await ctx.submitCli(page, 'HATCH');
          await click(10, 10);
          await key('Enter');
          await key('Escape');
          let doc = await getActiveDoc(page);
          const hatch = hatches(doc)[0];
          assert(hatch && hatch.loops.length === 2 && hatch.associativeIds?.length === 2, 'Expected an associative hatch with a hole');
          const circle = doc.entities.find((e) => e.type === 'circle');
          assert(circle?.layer === 'L', `Hole circle must be on layer L (got ${circle?.layer})`);
          await ctx.submitCli(page, '-LAYER');
          await ctx.submitCli(page, 'LO');
          await ctx.submitCli(page, 'L');
          await key('Escape');
          await key('Escape');
          doc = await getActiveDoc(page);
          assert(doc.layers.find((l) => l.name === 'L')?.locked === true, 'Layer L should be locked');
          const depth = (await state()).undoDepth;

          await page.locator('canvas').first().hover();
          await key('Control+a');
          const picked = (await state()).selectionIds;
          assert(picked.length === 2 && !picked.includes(circle.id), `Ctrl+A should pick the square and the hatch, not the locked circle (got ${picked.length})`);
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Move$/i);
          assert((await state()).activeCommand?.name === 'MOVE', 'Move button did not start MOVE');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '0,200');
          // submitCli does not wait for the command to finish: wait for MOVE's own history line before reading it.
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).some((l) => /^MOVE: Displaced/.test(l)),
            null, { timeout: 8000 }).catch(() => {});
          const logs = (await state()).lastLogs || [];
          doc = await getActiveDoc(page);
          const moved = hatches(doc)[0];
          assert(moved.loops.length === 2, `The moved hatch lost its hole (loops: ${moved.loops.length})`);
          const ys = moved.loops[1].map((p) => p.y);
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          assert(Math.abs(cy - 250) < 1e-6, `The hole must move with the hatch to y=250 (got ${cy})`);
          assert(!moved.associativeIds, 'The moved hatch should no longer be associative');
          assert(logs.some((l) => /MOVE: Displaced 2 object\(s\) by \(0\.00, 200\.00\)/.test(l)), `Missing MOVE line: ${logs.join(' | ')}`);
          assert(logs.some((l) => /HATCH: 1 hatch\(es\) kept their new shape and are no longer associative/.test(l)), `Missing associativity notice: ${logs.join(' | ')}`);
          assert((await state()).undoDepth === depth + 1, 'MOVE must be one undo step');

          await key('Escape');
          await key('Control+z');
          doc = await getActiveDoc(page);
          const back = hatches(doc)[0];
          assert(back.loops.length === 2 && back.associativeIds?.length === 2 && Math.max(...back.loops[0].map((p) => p.y)) === 100,
            'One Undo must restore the associative hatch in place');
          return 'Select All + MOVE with the hole on a locked layer: hatch keeps its hole at y=250, notice shown, one Undo restores it';
        });
        ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
