// FILLET on corners that are already rounded or already sharp: loose lines, a line and its fillet arc, parallel
// lines and a polyline, mouse-driven from the Ribbon. A new radius replaces the old rounding, R=0 makes it sharp,
// and a FILLET that changes nothing says so without adding an undo step.
export default {
  id: 'fillet_radius_zero',
  title: 'FILLET re-rounds and makes rounded corners sharp again (lines, line + arc, polyline) in one undo step',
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
      /** One FILLET pick pair with the current radius; returns the history lines it wrote. */
      const pickPair = async (a, b) => {
        await click(a[0], a[1]);
        await click(b[0], b[1]);
        const logs = (await state()).lastLogs || [];
        await key('Escape');
        return logs;
      };
      const near = (p, x, y) => Math.hypot(p.x - x, p.y - y) < 1e-6;
      const arcs = (d) => d.entities.filter((e) => e.type === 'arc');
      // Lines are found by the end that never moves.
      const lineFrom = (d, x, y) => d.entities.find((e) => e.type === 'line' && (near(e.p1, x, y) || near(e.p2, x, y)));
      const otherEnd = (l, x, y) => (near(l.p1, x, y) ? l.p2 : l.p1);
      const depth = async () => (await state()).undoDepth;
      try {
        await ctx.startBlankViaRibbon(page);
        // Loose lines with a gap at the corner (100,60); a closed 100x60 rectangle polyline; loose lines with a
        // gap at the corner (500,0); and a line parallel to the last bottom line.
        for (const input of ['LINE', '0,60', '80,60']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '100,0', '100,40']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['RECTANG', '200,0', '300,60']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '400,0', '480,0']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '500,20', '500,80']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '400,60', '470,60']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['ZOOM', 'W', '-20,-30', '540,100']) await ctx.submitCli(page, input);
        await waitRaf(page);

        await ctx.recordStep('FILLET R=0 on lines', 'Ribbon > Home > Fillet', `Verb-first, mouse, ${viewport.width}`, async () => {
          await startFillet();
          await setRadius(15);
          await pickPair([40, 60], [100, 20]);
          const rounded = await getActiveDoc(page);
          assert(arcs(rounded).length === 1, 'R=15 should add one fillet arc');
          const before = await depth();

          await startFillet();
          await chip(/R=0/i);
          const logs = await pickPair([40, 60], [100, 20]);
          const sharp = await getActiveDoc(page);
          assert(arcs(sharp).length === 0, 'R=0 must remove the old fillet arc');
          assert(near(otherEnd(lineFrom(sharp, 0, 60), 0, 60), 100, 60) && near(otherEnd(lineFrom(sharp, 100, 0), 100, 0), 100, 60),
            'Lines must meet at the sharp corner (100,60)');
          assert(logs.some((l) => /Sharp corner created/i.test(l)), 'Missing "Sharp corner created" message');
          assert((await depth()) === before + 1, 'R=0 must be exactly one undo step');
          await key('Control+z');
          const undone = await getActiveDoc(page);
          assert(JSON.stringify(undone.entities) === JSON.stringify(rounded.entities), 'One Undo must restore the rounded corner');
          await key('Control+y');
          assert(arcs(await getActiveDoc(page)).length === 0, 'Redo must make the corner sharp again');

          // R=0 on the corner that is now sharp: nothing to do, no undo step.
          const sharpDepth = await depth();
          await startFillet();
          await chip(/R=0/i);
          const noop = await pickPair([40, 60], [100, 20]);
          assert(noop.some((l) => /already sharp — nothing changed/i.test(l)), `R=0 on a sharp corner needs an honest message (got ${noop.join(' | ')})`);
          assert((await depth()) === sharpDepth, 'R=0 on a sharp corner must not add an undo step');
          return 'Rounded at R=15, sharp again at R=0 with the old arc removed; one Undo restores the arc, Redo removes it; R=0 on the sharp corner says nothing changed without an undo step';
        });

        await ctx.recordStep('FILLET new radius on a rounded corner', 'Ribbon > Home > Fillet > Radius', `Verb-first, mouse, ${viewport.width}`, async () => {
          await key('Control+z'); // back to the R=15 rounding
          assert(arcs(await getActiveDoc(page)).length === 1, 'Undo should bring back the R=15 rounding');
          const before = await depth();
          await startFillet();
          await setRadius(25);
          const logs = await pickPair([30, 60], [100, 10]);
          const r25 = await getActiveDoc(page);
          assert(logs.some((l) => /Applied radius 25/i.test(l)), 'Missing "Applied radius 25" message');
          assert(arcs(r25).length === 1 && Math.abs(arcs(r25)[0].radius - 25) < 1e-6, `R=25 must replace the R=15 arc (got ${arcs(r25).map((a) => a.radius).join(', ')})`);
          assert(near(otherEnd(lineFrom(r25, 0, 60), 0, 60), 75, 60) && near(otherEnd(lineFrom(r25, 100, 0), 100, 0), 100, 35),
            'Lines must end at the R=25 tangent points');
          assert((await depth()) === before + 1, 'Re-round must be exactly one undo step');

          await startFillet();
          const same = await pickPair([30, 60], [100, 10]);
          assert(same.some((l) => /already has radius 25 — nothing changed/i.test(l)), `Same radius needs an honest message (got ${same.join(' | ')})`);
          assert((await depth()) === before + 1, 'Same radius must not add an undo step');

          await key('Control+z');
          const back = await getActiveDoc(page);
          assert(arcs(back).length === 1 && Math.abs(arcs(back)[0].radius - 15) < 1e-6, 'One Undo must restore the R=15 rounding');
          await key('Control+y');
          await startFillet();
          await chip(/R=0/i);
          await pickPair([30, 60], [100, 10]);
          const clean = await getActiveDoc(page);
          assert(arcs(clean).length === 0, 'R=0 after a re-round must leave no arc at that corner');
          assert(near(otherEnd(lineFrom(clean, 0, 60), 0, 60), 100, 60), 'Lines must meet at the sharp corner after the re-round');
          return 'R=15 then R=25 leaves one R=25 arc with the lines at its tangent points in one undo step; R=25 again changes nothing and adds no step; Undo gives R=15 back; R=0 leaves a clean sharp corner';
        });

        await ctx.recordStep('FILLET R=0 on a line and its fillet arc', 'Ribbon > Home > Fillet > R=0', `Verb-first, mouse, both pick orders, ${viewport.width}`, async () => {
          await startFillet();
          await setRadius(10);
          await pickPair([440, 0], [500, 50]);
          const rounded = await getActiveDoc(page);
          assert(arcs(rounded).length === 1, 'R=10 should add one fillet arc at (500,0)');
          const arcPt = [490 + 10 * Math.SQRT1_2, 10 - 10 * Math.SQRT1_2];
          const expectSharp = (d, label) => {
            assert(arcs(d).length === 0, `${label}: the fillet arc must be gone`);
            assert(near(otherEnd(lineFrom(d, 400, 0), 400, 0), 500, 0) && near(otherEnd(lineFrom(d, 500, 80), 500, 80), 500, 0),
              `${label}: both lines must meet at the sharp corner (500,0)`);
          };
          for (const [label, order] of [['Arc first', [arcPt, [440, 0]]], ['Line first', [[440, 0], arcPt]]]) {
            const before = await depth();
            await startFillet();
            await chip(/R=0/i);
            const logs = await pickPair(order[0], order[1]);
            assert(logs.some((l) => /Sharp corner created/i.test(l)), `${label}: missing "Sharp corner created" (got ${logs.join(' | ')})`);
            expectSharp(await getActiveDoc(page), label);
            assert((await depth()) === before + 1, `${label}: must be exactly one undo step`);
            await key('Control+z');
            assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(rounded.entities), `${label}: one Undo must restore the arc`);
          }
          // A new radius picked on the arc and one of its lines replaces the old rounding (User Test r1 F1).
          for (const [label, order] of [['Arc first', [arcPt, [440, 0]]], ['Line first', [[500, 50], arcPt]]]) {
            const before = await depth();
            await startFillet();
            await setRadius(5);
            const logs = await pickPair(order[0], order[1]);
            const d = await getActiveDoc(page);
            assert(logs.some((l) => /Applied radius 5/i.test(l)), `${label} R=5: missing "Applied radius 5" (got ${logs.join(' | ')})`);
            assert(arcs(d).length === 1 && Math.abs(arcs(d)[0].radius - 5) < 1e-6, `${label} R=5: must leave one R=5 arc (got ${arcs(d).map((a) => a.radius).join(', ')})`);
            assert(near(otherEnd(lineFrom(d, 400, 0), 400, 0), 495, 0) && near(otherEnd(lineFrom(d, 500, 80), 500, 80), 500, 5),
              `${label} R=5: lines must end at the R=5 tangent points`);
            assert((await depth()) === before + 1, `${label} R=5: must be exactly one undo step`);
            await key('Control+z');
            assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(rounded.entities), `${label} R=5: one Undo must restore the R=10 arc`);
          }
          return 'With R=0, arc then line and line then arc both remove the fillet arc and extend the lines to (500,0) in one undo step; R=5 on the arc and a line replaces the R=10 rounding in either order; Undo restores the arc';
        });

        await ctx.recordStep('FILLET R=0 on parallel lines', 'Ribbon > Home > Fillet > R=0', `Verb-first, mouse, ${viewport.width}`, async () => {
          const before = await depth();
          await startFillet();
          await chip(/R=0/i);
          const logs = await pickPair([440, 60], [440, 0]);
          assert(logs.some((l) => /lines are parallel/i.test(l)) && !logs.some((l) => /too large/i.test(l)),
            `Parallel lines need the parallel message, not "too large" (got ${logs.join(' | ')})`);
          assert((await depth()) === before, 'Parallel lines must not add an undo step');
          return 'R=0 on parallel lines says they are parallel and changes nothing';
        });

        await ctx.recordStep('FILLET R=0 on polyline', 'Ribbon > Home > Fillet > Polyline', `Verb-first, mouse, ${viewport.width}`, async () => {
          const poly = () => getActiveDoc(page).then((d) => d.entities.find((e) => e.type === 'polyline'));
          await startFillet();
          await setRadius(10);
          await chip(/^Polyline$/i);
          await click(250, 0);
          const rounded = await poly();
          assert(rounded.vertices.length === 8, `R=10 should round 4 corners (got ${rounded.vertices.length} vertices)`);
          const before = await depth();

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
          assert((await depth()) === before + 1, 'Polyline R=0 must be exactly one undo step');
          await key('Control+z');
          assert((await poly()).vertices.length === 8, 'One Undo must restore the rounded polyline');

          await key('Control+y');
          await startFillet();
          await chip(/R=0/i);
          await chip(/^Polyline$/i);
          await click(250, 0);
          const again = (await state()).lastLogs || [];
          assert(again.some((l) => /No rounded corners to make sharp/i.test(l)), 'Sharp polyline needs a clear "nothing to do" message');
          assert((await depth()) === before + 1, 'Nothing-to-do must not add an undo step');
          return 'Rounded at R=10, all 4 corners sharp at R=0, one Undo restores, a sharp polyline reports nothing to do';
        });

        await ctx.recordStep('FILLET new radius on a rounded polyline', 'Ribbon > Home > Fillet > Radius > Polyline', `Verb-first, mouse, ${viewport.width}`, async () => {
          const poly = () => getActiveDoc(page).then((d) => d.entities.find((e) => e.type === 'polyline'));
          await key('Escape'); // leave the previous 0-edit FILLET session before undoing an earlier command
          await key('Control+z'); // back to the R=10 polyline
          assert((await poly()).vertices.length === 8, 'Undo should bring back the R=10 polyline');
          const before = await depth();
          await startFillet();
          await setRadius(4);
          await chip(/^Polyline$/i);
          await click(250, 0);
          const logs = (await state()).lastLogs || [];
          assert(!logs.some((l) => /too large/i.test(l)), `R=4 on a rounded polyline must not report "too large" (got ${logs.join(' | ')})`);
          assert(logs.some((l) => /Rounded polyline corners with radius 4/i.test(l)), 'Missing "Rounded polyline corners with radius 4"');
          const r4 = await poly();
          assert(r4.vertices.length === 8, `R=4 should give 8 vertices (got ${r4.vertices.length})`);
          for (const [x, y] of [[204, 0], [296, 0], [300, 4], [300, 56], [296, 60], [204, 60], [200, 56], [200, 4]]) {
            assert(r4.vertices.some((p) => near(p, x, y)), `Missing R=4 tangent point ${x},${y}`);
          }
          assert((await depth()) === before + 1, 'Polyline re-round must be exactly one undo step');

          await startFillet();
          await chip(/^Polyline$/i);
          await click(250, 0);
          const same = (await state()).lastLogs || [];
          assert(same.some((l) => /already have radius 4 — polyline unchanged/i.test(l)), `Same radius needs an honest message (got ${same.join(' | ')})`);
          assert((await depth()) === before + 1, 'Same radius must not add an undo step');
          await key('Escape'); // leave the 0-edit FILLET session before undoing the previous re-round
          await key('Control+z');
          assert((await poly()).vertices.some((p) => near(p, 290, 0)), 'One Undo must restore the R=10 polyline');
          return 'R=10 then R=4 on the polyline re-rounds all 4 corners at R=4 in one undo step; R=4 again says the corners already have that radius without a step; Undo restores R=10';
        });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
