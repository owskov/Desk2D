const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;

export default {
  id: 'breakatpoint_layuniso',
  title: 'BREAKATPOINT/BREAK OSNAP, LAYISO/LAYUNISO active layer & status button, verb-first LAYMCUR/LAYFRZ/LAYOFF/LAYON/LAYTHW/LAYLCK/LAYULK',
  commands: ['BREAKATPOINT', 'BREAK', 'LAYISO', 'LAYUNISO', 'LAYMCUR', 'LAYFRZ', 'LAYOFF', 'LAYON', 'LAYTHW', 'LAYLCK', 'LAYULK'],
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

      await ctx.recordStep('LAYUNISO', 'Restore active layer, pre-off/locked/frozen layers, status button & Undo', 'Real mouse', async () => {
        await ctx.startBlankViaRibbon(page);
        // Set up layers via real commands: 0 (active), EL, VVS, SKJULT (off), LAAST (locked), FROSSET (frozen)
        for (const cmd of [
          '-LAYER', 'N', 'EL', 'N', 'VVS', 'N', 'SKJULT', 'N', 'LAAST', 'N', 'FROSSET',
          'OFF', 'SKJULT', 'LO', 'LAAST', 'F', 'FROSSET', '',
          'LINE', '0,0', '200,0', '',
          '-LAYER', 'S', 'EL', '',
          'LINE', '0,60', '200,60', '',
          '-LAYER', 'S', 'VVS', '',
          'LINE', '0,120', '200,120', '',
          '-LAYER', 'S', '0', '',
          'ZE',
        ]) {
          await submitCli(page, cmd);
        }
        await waitRaf(page);

        const restoreBtn = page.locator('[role="status"] button', { hasText: /Restore layers/i });
        assert((await restoreBtn.count()) === 0, 'Manually off layer must NOT show Restore layers button');

        // Select line on EL with real mouse and run LAYISO
        await click(100, 60);
        await submitCli(page, 'LAYISO');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'EL', `LAYISO must activate EL, got ${doc.currentLayer}`);
        assert((await restoreBtn.count()) === 1, 'Status bar must show Restore layers button after LAYISO');

        // Click Restore layers button with real mouse
        await restoreBtn.click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === '0', `LAYUNISO must restore active layer 0, got ${doc.currentLayer}`);
        assert(doc.layers.find((l) => l.name === 'SKJULT')?.visible === false, 'Pre-off layer SKJULT must stay off');
        assert(doc.layers.find((l) => l.name === 'LAAST')?.locked === true, 'Locked layer LAAST must stay locked');
        assert(doc.layers.find((l) => l.name === 'FROSSET')?.frozen === true, 'Frozen layer FROSSET must stay frozen');
        assert((await restoreBtn.count()) === 0, 'Restore layers button must disappear after LAYUNISO');

        // Undo LAYUNISO -> isolation and Restore layers button come back!
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'EL', 'Undo after LAYUNISO must restore isolated state on EL');
        assert((await restoreBtn.count()) === 1, 'Undo after LAYUNISO must bring Restore layers button back');

        // Undo LAYISO -> back to pre-isolation state, no Restore layers button
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === '0', 'Second Undo must restore pre-LAYISO active layer 0');
        assert((await restoreBtn.count()) === 0, 'Undo of LAYISO must remove Restore layers button');

        // Redo both layer operations and then turn on and thaw in a single undoable click.
        for (const expected of ['EL', '0']) {
          await page.keyboard.press('Control+y');
          await waitRaf(page);
          assert((await getActiveDoc(page)).currentLayer === expected, 'Redo must restore the correct active layer');
        }
        const showLayers = page.locator('[role="status"] button', { hasText: /^Show All$/i });
        await showLayers.click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.layers.every(l => l.visible && !l.frozen), 'Show All must turn on and thaw all layers');
        assert(doc.layers.find(l => l.name === 'LAAST')?.locked, 'Show All must preserve locks');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(!doc.layers.find(l => l.name === 'SKJULT').visible && doc.layers.find(l => l.name === 'FROSSET').frozen,
          'Undo must restore both flags together');

        // Two consecutive isolations (EL then VVS) -> LAYUNISO restores original active layer 0 & keeps SKJULT off
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await click(100, 60);
        await submitCli(page, 'LAYISO');
        await waitRaf(page);
        for (const cmd of ['-LAYER', 'ON', 'VVS', '']) await submitCli(page, cmd);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await click(100, 120);
        await submitCli(page, 'LAYISO');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'VVS', 'Second LAYISO must activate VVS');
        await restoreBtn.click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === '0', 'LAYUNISO after double LAYISO must still restore original active layer 0');
        assert(doc.layers.find((l) => l.name === 'SKJULT')?.visible === false, 'Pre-off SKJULT stays off after double LAYISO');

        // User switches active layer manually during isolation -> LAYUNISO keeps user choice
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await click(100, 60);
        await submitCli(page, 'LAYISO');
        await waitRaf(page);
        for (const cmd of ['-LAYER', 'S', 'VVS', '']) await submitCli(page, cmd);
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'VVS', `Expected manual switch to VVS, got ${doc.currentLayer}`);
        await restoreBtn.click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'VVS', `LAYUNISO must keep user-chosen active layer VVS, got ${doc.currentLayer}`);
        assert(doc.layers.find((l) => l.name === '0')?.visible === true, 'Layer 0 must be visible again');
        assert(doc.layers.find((l) => l.name === 'SKJULT')?.visible === false, 'SKJULT must stay off');
        return 'LAYUNISO restored active layer, kept manual choice, handled double LAYISO, undo & status button';
      });

      await ctx.recordStep('Layer commands verb-first', 'LAYMCUR, multi-pick LAYOFF/LAYFRZ, active-layer guard, LAYON/LAYTHW separation & single-step Undo', 'Real mouse', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const cmd of [
          '-LAYER', 'N', 'VAEG', 'N', 'EL', 'N', 'VVS', 'N', 'LAAST',
          'LO', 'LAAST', '',
          'LINE', '0,0', '200,0', '',
          '-LAYER', 'S', 'VAEG', '',
          'LINE', '0,50', '200,50', '',
          '-LAYER', 'S', 'EL', '',
          'LINE', '0,100', '200,100', '',
          '-LAYER', 'S', 'VVS', '',
          'LINE', '0,150', '200,150', '',
          '-LAYER', 'S', 'LAAST', '',
          'LINE', '0,200', '200,200', '',
          '-LAYER', 'S', '0', '',
          'ZE',
        ]) {
          await submitCli(page, cmd);
        }
        await waitRaf(page);

        // 1. LAYMCUR verb-first (nothing selected): click EL line -> EL becomes current; Undo restores 0
        await submitCli(page, 'LAYMCUR');
        await waitRaf(page);
        assert((await state()).activeCommand?.name === 'LAYMCUR', 'LAYMCUR must ask for an object when nothing is selected');
        await click(100, 100);
        let doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'EL', `LAYMCUR must set current layer to EL, got ${doc.currentLayer}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.currentLayer === '0', `Undo after LAYMCUR must restore layer 0, got ${doc.currentLayer}`);

        // 2. LAYOFF verb-first: click empty canvas -> stays in LAYOFF; click VAEG & LAAST (locked) -> both off;
        //    click active layer 0 -> asks [Yes/No], click No -> stays on; Enter exits; ONE Ctrl+Z restores both!
        await submitCli(page, 'LAYOFF');
        await waitRaf(page);
        assert((await state()).activeCommand?.name === 'LAYOFF', 'LAYOFF with nothing selected must ask for an object, not turn off current layer');
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === '0')?.visible === true, 'Current layer 0 must stay on at LAYOFF start');
        await click(100, 50); // VAEG
        await click(100, 200); // LAAST (locked layer can still be turned off!)
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'VAEG')?.visible === false, 'VAEG must be off');
        assert(doc.layers.find((l) => l.name === 'LAAST')?.visible === false, 'Locked layer LAAST must be off');
        assert(doc.layers.find((l) => l.name === 'LAAST')?.locked === true, 'LAAST must stay locked');
        await click(100, 0); // Current layer 0 -> asks [Yes/No]
        const noChip = page.locator('.cli-opt-chip', { hasText: /^No$|^Nej$/i }).first();
        await noChip.waitFor({ state: 'visible', timeout: 4000 });
        await noChip.click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === '0')?.visible === true, 'Declining must keep current layer 0 on');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await state()).activeCommand === null, 'Enter must finish LAYOFF');

        // Single Undo restores BOTH VAEG and LAAST in one step!
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'VAEG')?.visible === true && doc.layers.find((l) => l.name === 'LAAST')?.visible === true, 'One Undo must restore all layers turned off in the LAYOFF session');

        // 3. LAYFRZ verb-first: click active layer 0 -> refused, stays in LAYFRZ; click EL & VVS -> frozen; Enter finishes
        await submitCli(page, 'LAYFRZ');
        await waitRaf(page);
        await click(100, 0); // refused (current layer)
        assert((await state()).activeCommand?.name === 'LAYFRZ', 'LAYFRZ must stay active after current-layer refusal');
        await click(100, 100); // EL
        await click(100, 150); // VVS
        await page.keyboard.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'EL')?.frozen === true && doc.layers.find((l) => l.name === 'VVS')?.frozen === true, 'EL and VVS must be frozen');

        // Also turn off VAEG so we have 1 off + 2 frozen
        await submitCli(page, 'LAYOFF');
        await waitRaf(page);
        await click(100, 50);
        await page.keyboard.press('Enter');
        await waitRaf(page);

        // 4. LAYON turns on VAEG ONLY — EL & VVS MUST stay frozen!
        await submitCli(page, 'LAYON');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'VAEG')?.visible === true, 'LAYON must turn on VAEG');
        assert(doc.layers.find((l) => l.name === 'EL')?.frozen === true && doc.layers.find((l) => l.name === 'VVS')?.frozen === true, 'LAYON must NOT thaw frozen layers');

        // Turn VAEG off again, then LAYTHW thaws EL & VVS ONLY — VAEG MUST stay off!
        await submitCli(page, 'LAYOFF');
        await waitRaf(page);
        await click(100, 50);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await submitCli(page, 'LAYTHW');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'EL')?.frozen === false && doc.layers.find((l) => l.name === 'VVS')?.frozen === false, 'LAYTHW must thaw EL and VVS');
        assert(doc.layers.find((l) => l.name === 'VAEG')?.visible === false, 'LAYTHW must NOT turn on off layer VAEG');
        return 'Verb-first LAYMCUR, multi-pick LAYOFF/LAYFRZ, active-layer guard, single-step Undo, LAYON/LAYTHW verified';
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Zero page/console errors');
    } finally {
      await context.close();
    }
  },
};
