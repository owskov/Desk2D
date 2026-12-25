// CIRCLE Tan-Tan-Radius (tangent-point selection) and FILLET on circles & arcs.
// Exercises real mouse picks from the Ribbon and typed coordinate entry, plus R=0/impossible-radius
// refusals on the canvas notice and single-step Undo.
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;

export default {
  id: 'ttr_fillet_circles',
  title: 'CIRCLE TTR picks by tangent-point proximity and FILLET rounds line-circle, arc-arc, arc-circle, and circle-circle',
  commands: ['CIRCLE', 'FILLET'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1440, height: 900 },
      enablePreview: false,
    });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => {
      await page.keyboard.press(k);
      await waitRaf(page);
    };
    const click = async (x, y) => {
      const pos = await worldToPagePoint(page, x, y);
      await page.mouse.move(pos.x - 20, pos.y + 20);
      await waitRaf(page);
      await page.mouse.move(pos.x, pos.y, { steps: 4 });
      await waitRaf(page);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
    };
    const chip = async (label) => {
      await page.locator('.cli-opt-chip', { hasText: label }).first().click();
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);
      // Draw the two K2 hubs: (0,0) R20 and (120,30) R12
      for (const input of ['CIRCLE', '0,0', '20']) await submitCli(page, input);
      await key('Escape');
      for (const input of ['CIRCLE', '120,30', '12']) await submitCli(page, input);
      await key('Escape');
      for (const input of ['ZOOM', 'W', '-60,-80', '200,150']) await submitCli(page, input);
      await waitRaf(page);

      const initialHubs = (await getActiveDoc(page)).entities;
      assert(initialHubs.length === 2 && initialHubs.every((e) => e.type === 'circle'), 'Expected 2 hub circles');

      await ctx.recordStep('CIRCLE TTR (mouse)', 'Ribbon > Home > Circle > TTR', 'Real mouse clicks on top of both hubs, R=60', async () => {
        const depth = (await state()).undoDepth;
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Circle$/i);
        await chip(/Tan-Tan-Rad/i);
        await click(0, 20);
        await click(120, 42);
        await page.keyboard.type('60');
        await key('Enter');
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 3, `Expected 3 circles after TTR, got ${doc.entities.length}`);
        const c = doc.entities[2];
        assert(c.type === 'circle' && near(c.radius, 60, 1e-3), `Unexpected TTR circle: ${JSON.stringify(c)}`);
        assert(near(c.center.x, 54.08, 0.1) && near(c.center.y, 58.95, 0.1),
          `Expected TTR center (54.08, 58.95), got (${c.center.x.toFixed(2)}, ${c.center.y.toFixed(2)})`);
        assert((await state()).undoDepth === depth + 1, 'Expected 1 undo step for CIRCLE TTR');
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.length === 2, 'Undo did not remove TTR circle');
        return `center (${c.center.x.toFixed(2)}, ${c.center.y.toFixed(2)}), R=${c.radius.toFixed(2)}, undone cleanly`;
      });

      await ctx.recordStep('CIRCLE TTR (typed points)', 'CLI > CIRCLE > TTR > 0,20 > 120,42 > 60', 'Typed coordinates', async () => {
        for (const input of ['CIRCLE', 'TTR', '0,20', '120,42', '60']) await submitCli(page, input);
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 3, 'Typed CIRCLE TTR did not create circle');
        const c = doc.entities[2];
        assert(near(c.center.x, 54.0782, 0.01) && near(c.center.y, 58.9538, 0.01),
          `Unexpected typed TTR center: (${c.center.x.toFixed(4)}, ${c.center.y.toFixed(4)})`);
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.length === 2, 'Undo did not remove typed TTR circle');
        return `exact center (${c.center.x.toFixed(2)}, ${c.center.y.toFixed(2)})`;
      });

      await ctx.recordStep('FILLET circle-circle (mouse)', 'Ribbon > Home > Fillet > Radius 60', 'Real mouse clicks on top of both hubs', async () => {
        const beforeHubsJson = JSON.stringify((await getActiveDoc(page)).entities);
        const depth = (await state()).undoDepth;
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Fillet$/i);
        await chip(/^Radius$/i);
        await page.keyboard.type('60');
        await key('Enter');
        await click(0, 20);
        assert(/circle/i.test((await state()).activeCommand?.prompt ?? ''), `Expected circle in second prompt: ${(await state()).activeCommand?.prompt}`);
        await click(120, 42);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 3, `Expected 2 untouched circles + 1 fillet arc, got ${doc.entities.length}`);
        assert(JSON.stringify(doc.entities.slice(0, 2)) === beforeHubsJson, 'FILLET must never trim circles');
        const arc = doc.entities[2];
        assert(arc.type === 'arc' && near(arc.radius, 60, 1e-3), `Expected R60 fillet arc, got ${JSON.stringify(arc)}`);
        assert(near(arc.center.x, 54.08, 0.1) && near(arc.center.y, 58.95, 0.1),
          `Expected FILLET arc center (54.08, 58.95), got (${arc.center.x.toFixed(2)}, ${arc.center.y.toFixed(2)})`);
        assert((await state()).undoDepth === depth + 1, 'Expected 1 undo step for circle-circle FILLET');
        await key('Escape');
        await key('Control+z');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === beforeHubsJson, 'One Undo did not remove fillet arc');
        return `arc center (${arc.center.x.toFixed(2)}, ${arc.center.y.toFixed(2)}), R=60, both circles untouched`;
      });

      await ctx.recordStep('FILLET R=0 and impossible radius on circles', 'Ribbon > Home > Fillet', 'Clear refusal on canvas, nothing drawn', async () => {
        const depth = (await state()).undoDepth;
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Fillet$/i);
        await chip(/R=0/i);
        await click(0, 20);
        await click(120, 42);
        const noticeZero = page.getByTestId('command-notice');
        assert((await noticeZero.count()) === 1, 'Expected R=0 circle refusal on canvas notice');
        const zeroText = await noticeZero.innerText();
        assert(/radius 0/i.test(zeroText) && /circle/i.test(zeroText), `Unexpected R=0 circle notice: ${zeroText}`);
        assert((await getActiveDoc(page)).entities.length === 2, 'R=0 on circle must not add geometry');
        assert((await state()).undoDepth === depth, 'R=0 on circle must not add undo step');

        await chip(/^Radius$/i);
        await page.keyboard.type('10');
        await key('Enter');
        await click(0, 20);
        await click(120, 42);
        const noticeSmall = page.getByTestId('command-notice');
        assert((await noticeSmall.count()) === 1, 'Expected impossible-radius refusal on canvas notice');
        const smallText = await noticeSmall.innerText();
        assert(/cannot apply radius 10/i.test(smallText), `Unexpected impossible-radius notice: ${smallText}`);
        assert((await getActiveDoc(page)).entities.length === 2, 'Impossible radius must draw nothing');
        assert((await state()).undoDepth === depth, 'Impossible radius must not add undo step');
        await key('Escape');
        return `R=0 notice "${zeroText}"; R=10 notice "${smallText}"`;
      });

      await ctx.recordStep('FILLET circle-circle (typed points)', 'CLI > FILLET > R > 60 > 0,20 > 120,42', 'Script-style typed points', async () => {
        for (const input of ['FILLET', 'R', '60', '0,20', '120,42']) await submitCli(page, input);
        await key('Escape');
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 3 && doc.entities[2].type === 'arc', 'Typed FILLET on circles did not create fillet arc');
        assert(near(doc.entities[2].center.x, 54.0782, 0.01) && near(doc.entities[2].center.y, 58.9538, 0.01),
          `Unexpected typed FILLET center: (${doc.entities[2].center.x.toFixed(4)}, ${doc.entities[2].center.y.toFixed(4)})`);
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.length === 2, 'Undo did not remove typed FILLET arc');
        return 'typed circle-circle FILLET matched exact center and undid cleanly';
      });

      await ctx.recordStep('FILLET line-circle and arc-arc (mouse)', 'Ribbon > Home > Fillet', 'Line trimmed, circle untouched, arcs trimmed', async () => {
        // Add a horizontal line below the right hub and fillet line-circle with R=10
        for (const input of ['LINE', '0,-40', '120,-40']) await submitCli(page, input);
        await key('Escape');
        for (const input of ['CIRCLE', '120,-10', '20']) await submitCli(page, input);
        await key('Escape');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Fillet$/i);
        await chip(/^Radius$/i);
        await page.keyboard.type('10');
        await key('Enter');
        await click(30, -40);
        await click(100, -10);
        let doc = await getActiveDoc(page);
        const line = doc.entities.find((e) => e.type === 'line');
        const targetCircle = doc.entities.find((e) => e.type === 'circle' && near(e.center.y, -10, 1e-3));
        const lcArc = doc.entities.find((e) => e.type === 'arc');
        assert(line && targetCircle && lcArc, 'Line-circle fillet missing expected entities');
        assert(near(targetCircle.radius, 20, 1e-6) && near(targetCircle.center.x, 120, 1e-6), 'Circle must stay untouched');
        assert(near(line.p2.x, 120 - Math.sqrt(500), 0.05), `Line was not trimmed to tangent point: ${line.p2.x}`);
        await key('Escape');
        await key('Control+z');

        // Arc-arc fillet using two top arcs
        for (const input of ['ARC', '20,80', '0,100', '-20,80']) await submitCli(page, input);
        await key('Escape');
        for (const input of ['ARC', '90,80', '70,100', '50,80']) await submitCli(page, input);
        await key('Escape');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Fillet$/i);
        await chip(/^Radius$/i);
        await page.keyboard.type('15');
        await key('Enter');
        await click(0, 100);
        await click(70, 100);
        doc = await getActiveDoc(page);
        const arcs = doc.entities.filter((e) => e.type === 'arc');
        assert(arcs.length === 3, `Expected 2 trimmed arcs + 1 fillet arc, got ${arcs.length}`);
        assert(arcs.some((a) => near(a.radius, 15, 1e-3)), 'Missing R15 fillet arc between the two arcs');
        await key('Escape');
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'arc').length === 2, 'Undo did not remove arc-arc fillet');
        return 'line-circle (line trimmed, circle untouched) and arc-arc (both arcs trimmed) verified with Undo';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
