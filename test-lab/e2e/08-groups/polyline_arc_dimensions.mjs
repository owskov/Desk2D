// Suite 08 · 8.G[polyline_arc_dimensions] — DIMRADIUS, DIMDIAMETER and DIMARC on the rounded corner of a RECTANG
// (maal-polylinjebue-01). Mouse-first from the Ribbon: click the corner arc, place the dimension; a straight
// segment says so and keeps the command waiting; the dimensions follow MOVE and FILLET Polyline with a new radius;
// Undo brings the old radius back.
export default {
  id: 'polyline_arc_dimensions',
  title: 'Radius, diameter and arc length dimensions on polyline arcs follow the polyline',
  commands: ['DIMRADIUS', 'DIMDIAMETER', 'DIMARC'],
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
      const tool = async (tab, label, cmd) => {
        await key('Escape');
        await key('Escape');
        await clickRibbonTab(page, tab);
        await clickRibbonTool(page, label);
        assert((await state()).activeCommand?.name === cmd, `${label} did not start ${cmd}`);
      };
      const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
      const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      /** Arc length as the dimension reads it: counter-clockwise from p2 to p3 around p1. */
      const arcLen = (d) => {
        const a1 = Math.atan2(d.p2.y - d.p1.y, d.p2.x - d.p1.x);
        const a2 = Math.atan2(d.p3.y - d.p1.y, d.p3.x - d.p1.x);
        let sweep = a2 - a1;
        while (sweep < 0) sweep += 2 * Math.PI;
        return len(d.p1, d.p2) * sweep;
      };
      const close = (a, b, what) => assert(Math.abs(a - b) < 1e-6, `${what}: expected ${b}, got ${a}`);
      // The middle of the top right corner arc (center 92,52, R8) and of the bottom side.
      const corner = (dx = 0, r = 8) => [100 - r + dx + r * Math.SQRT1_2, 60 - r + r * Math.SQRT1_2];
      try {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['RECTANG', 'F', '8', '0,0', '100,60']) await ctx.submitCli(page, input);
        await key('Escape');
        for (const input of ['ZOOM', 'W', '-40,-40', '200,120']) await ctx.submitCli(page, input);
        await waitRaf(page);

        await ctx.recordStep('DIMRADIUS / DIMDIAMETER / DIMARC on a rounded RECTANG corner', 'Ribbon > Annotate > Radius, Diameter, Arc Len',
          `Verb-first, mouse, ${viewport.width}`, async () => {
            await tool('Annotate', /^Radius$/i, 'DIMRADIUS');
            await click(...corner());
            await click(115, 75);
            await tool('Annotate', /^Diameter$/i, 'DIMDIAMETER');
            await click(...corner());
            await click(125, 85);
            await tool('Annotate', /^Arc Len$/i, 'DIMARC');
            await click(...corner());
            await click(120, 80);
            await key('Escape');
            const [r, d, a] = await dims();
            assert(r?.dimType === 'radius' && d?.dimType === 'diameter' && a?.dimType === 'arcLength', 'Expected a radius, a diameter and an arc length dimension');
            close(len(r.p1, r.p2), 8, 'Radius');
            close(len(d.p1, d.p2), 8, 'Diameter radius');
            close(arcLen(a), 4 * Math.PI, 'Arc length');
            const poly = (await getActiveDoc(page)).entities.find((e) => e.type === 'polyline');
            for (const dim of [r, d, a]) assert(dim.assocRef1?.entityId === poly.id && Number.isInteger(dim.assocRef1?.vertexIndex), 'Dimension must be bound to the polyline segment');
            return 'Radius 8, diameter 16 and arc length 4π on the corner arc, each bound to that polyline segment';
          });

        await ctx.recordStep('Straight segment', 'Ribbon > Annotate > Radius', `Verb-first, mouse, ${viewport.width}`, async () => {
          await tool('Annotate', /^Radius$/i, 'DIMRADIUS');
          await click(50, 0);
          const s = await state();
          assert((s.lastLogs || []).some((l) => /polyline segment is straight/i.test(l)), `Straight segment needs a clear message (got ${(s.lastLogs || []).join(' | ')})`);
          assert(s.activeCommand?.name === 'DIMRADIUS', 'DIMRADIUS must keep waiting for a curve');
          assert((await dims()).length === 3, 'No dimension on a straight segment');
          await key('Escape');
          return 'Says the segment is straight; the command keeps waiting and adds nothing';
        });

        await ctx.recordStep('Dimensions follow MOVE and FILLET Polyline', 'Command line MOVE; Ribbon > Home > Fillet > Radius > Polyline',
          `Mouse picks, ${viewport.width}`, async () => {
            await key('Escape');
            for (const input of ['MOVE']) await ctx.submitCli(page, input);
            await click(50, 0);
            await key('Enter');
            for (const input of ['0,0', '30,0']) await ctx.submitCli(page, input);
            await key('Escape');
            let [r, , a] = await dims();
            close(r.p1.x, 122, 'Radius center after MOVE');
            close(len(r.p1, r.p2), 8, 'Radius after MOVE');
            close(arcLen(a), 4 * Math.PI, 'Arc length after MOVE');

            const depth = (await state()).undoDepth;
            await tool('Home', /^Fillet$/i, 'FILLET');
            await chip(/^Radius$/i);
            await page.keyboard.type('12');
            await key('Enter');
            await chip(/^Polyline$/i);
            await click(80, 0);
            await key('Escape');
            [r, , a] = await dims();
            close(len(r.p1, r.p2), 12, 'Radius after FILLET R=12');
            close(arcLen(a), 6 * Math.PI, 'Arc length after FILLET R=12');
            assert((await state()).undoDepth === depth + 1, 'FILLET Polyline must be one undo step');
            await key('Control+z');
            [r] = await dims();
            close(len(r.p1, r.p2), 8, 'Radius after Undo');
            return 'MOVE takes the dimensions along; FILLET Polyline R=12 updates them to R12 and 6π; one Undo gives R8 back';
          });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
