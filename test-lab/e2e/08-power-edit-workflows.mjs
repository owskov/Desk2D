/**
 * Suite 08 › 8.6 Power Edit & CAD Utilities (`power_edit_tools`, preview) — L3 mouse-first workflows.
 * Kept in its own module so parallel preview-group branches do not collide inside 08-cad-workflows-e2e.mjs.
 *
 * Each workflow counts the user's clicks (mouse clicks + chip clicks + Enter) so the friction audit can
 * compare against the pre-fix flows recorded in the internal review.
 */

const POWER_GROUPS = ['pe-select', 'pe-modify', 'pe-draw', 'pe-text-blocks', 'pe-cleanup'];

export async function runPowerEditWorkflows(ctx) {
  const {
    runner,
    browser,
    srv,
    recordStep,
    openWorkflowPage,
    startBlankViaRibbon,
    getActiveDoc,
    worldToPagePoint,
    clickRibbonTab,
    clickRibbonTool,
    waitRaf,
    submitCli,
    assert,
  } = ctx;

  await runner.test('8.6 Power Edit workflows: Ribbon groups, CALIBRATE confirm, ISOPROJECT/NCOPY ghost placement, SPLINEDIT shape, verb-first picks', async () => {
    const { context, page, guards } = await openWorkflowPage(browser, srv.baseUrl);
    await startBlankViaRibbon(page);
    const clicks = {};
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const chip = async (label) => {
      await page.locator('.cli-opt-chip', { hasText: label }).first().click();
      await waitRaf(page);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };

    // Fixture geometry (setup via CLI, not counted as user clicks)
    for (const c of ['LINE', '0,0', '100,0', '']) await submitCli(page, c);
    for (const c of ['LINE', '100,0', '100,50', '']) await submitCli(page, c);
    for (const c of ['CIRCLE', '50,25', '5']) await submitCli(page, c);
    for (const c of ['SPLINE', '0,80', '30,120', '70,70', '120,110', '160,80', '']) await submitCli(page, c);
    for (const c of ['ZOOM', 'W', '-60,-60', '420,200']) await submitCli(page, c);
    await waitRaf(page);

    await recordStep('Power Edit Ribbon groups', 'Ribbon Tools', 'Discoverability', async () => {
      await clickRibbonTab(page, 'Tools');
      const strip = await page.locator('.cad-ribbon-strip').boundingBox();
      let buttons = 0;
      for (const id of POWER_GROUPS) {
        const grp = page.locator(`[data-ribbon-group="${id}"]`);
        assert((await grp.count()) === 1, `Power Edit group ${id} missing on Tools tab`);
        buttons += await grp.locator('.cad-tool-btn').count();
        const title = await grp.locator('.ribbon-group-title').boundingBox();
        assert(title && strip && title.y + title.height <= strip.y + strip.height + 0.5, `Group title of ${id} is pushed outside the Ribbon`);
      }
      assert(buttons === 30, `Expected 30 Power Edit buttons, found ${buttons}`);
      const tip = await page.locator('[data-ribbon-group="pe-modify"] .cad-tool-btn', { hasText: /^Break at Point$/ }).getAttribute('title');
      assert(/Type BREAKATPOINT/.test(tip ?? '') && !/\bBRP\b/.test(tip ?? ''), `Tooltip should explain the tool without cryptic aliases: ${tip}`);
      return '5 groups, 30 buttons, all group titles inside the Ribbon, plain-language tooltips';
    });

    await recordStep('CALIBRATE verb-first + confirm', 'Ribbon Tools › Calibrate Scale', 'Verb-First, Whole drawing explicit', async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      const rev0 = (await summary()).docRevision;
      let n = 0;
      await clickRibbonTool(page, /^Calibrate Scale$/); n++;
      let s = await summary();
      assert(s.activeCommand?.mode === 'SELECT', `CALIBRATE must ask for objects first, got ${JSON.stringify(s.activeCommand)}`);
      await chip(/^Whole drawing$/); n++;
      await chip(/^Done$/); n++;
      await clickWorld(0, 0); n++;
      await clickWorld(100, 0); n++;
      await submitCli(page, '200'); n++;
      s = await summary();
      assert(s.docRevision === rev0, 'CALIBRATE scaled before the user confirmed');
      assert(/WHOLE drawing/i.test(s.activeCommand?.prompt ?? ''), `Confirm prompt must name the whole drawing: ${s.activeCommand?.prompt}`);
      await chip(/^Apply$/); n++;
      const doc = await getActiveDoc(page);
      const l1 = doc.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-6 && Math.abs(e.p2.y) < 1e-6);
      assert(l1 && Math.abs(Math.abs(l1.p2.x - l1.p1.x) - 200) < 1e-6, 'CALIBRATE did not scale the reference line to 200');
      clicks.CALIBRATE = n;
      await page.keyboard.press('Control+z');
      await waitRaf(page);
      return `${n} actions (select Whole drawing explicitly, 2 points, distance, Apply)`;
    });

    await recordStep('ISOPROJECT ghost placement', 'Ribbon Tools › Iso Projection', 'Verb-First + ghost', async () => {
      await page.keyboard.press('Escape');
      const before = (await getActiveDoc(page)).entities.length;
      let n = 0;
      await clickRibbonTool(page, /^Iso Projection$/); n++;
      assert((await page.locator('.modal-card').count()) === 0, 'ISOPROJECT must not open a studio modal');
      await clickWorld(55, 25); n++; // circle rim
      await page.keyboard.press('Enter'); n++;
      await chip(/^Iso Top$/); n++;
      const s = await summary();
      assert(s.activeCommand?.mode === 'PLACE', `ISOPROJECT should be placing with a ghost, got ${s.activeCommand?.mode}`);
      await clickWorld(300, 25); n++;
      const doc = await getActiveDoc(page);
      const ell = doc.entities.find((e) => e.type === 'ellipse');
      assert(doc.entities.length === before + 1 && ell && Math.abs(ell.center.x - 300) < 1, 'Projection was not placed at the clicked point');
      clicks.ISOPROJECT = n;
      return `${n} actions; projection placed at the clicked point, original untouched`;
    });

    await recordStep('SPLINEDIT keeps the curve', 'Ribbon Tools › Edit Spline', 'Verb-First', async () => {
      await page.keyboard.press('Escape');
      let n = 0;
      await clickRibbonTool(page, /^Edit Spline$/); n++;
      await clickWorld(0, 80); n++;
      await chip(/^Edit as Control points$/); n++;
      const doc = await getActiveDoc(page);
      const sp = doc.entities.find((e) => e.type === 'spline');
      assert(sp?.mode === 'cv' && sp.points.length === 13 && Array.isArray(sp.knots), 'Fit -> Control points should convert exactly (13 CVs with knots)');
      assert(Math.abs(sp.points[0].x) < 1e-9 && Math.abs(sp.points[12].x - 160) < 1e-9, 'End points must stay in place');
      clicks.SPLINEDIT = n;
      return `${n} actions; exact Bezier conversion, end points unchanged`;
    });

    await recordStep('NCOPY ghost placement', 'Ribbon Tools › Copy Nested', 'Verb-First + ghost', async () => {
      await page.keyboard.press('Escape');
      // Make a block of the circle (setup)
      await clickRibbonTab(page, 'Insert');
      await clickRibbonTool(page, /^Create Block$/i);
      await page.waitForSelector('[data-testid="block-pick-objects-btn"]', { timeout: 3000 });
      await page.locator('.modal-card input[type="text"]').first().fill('HOLE');
      await page.locator('[data-testid="block-pick-objects-btn"]').click();
      await clickWorld(55, 25);
      await chip(/^Done$/);
      await page.locator('.modal-card button.btn-primary', { hasText: /Create Block/i }).click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
      await clickRibbonTab(page, 'Tools');
      let n = 0;
      await clickRibbonTool(page, /^Copy Nested$/); n++;
      await clickWorld(55, 25); n++;
      await clickWorld(50, 25); n++; // base point
      await clickWorld(250, 120); n++; // destination
      const doc = await getActiveDoc(page);
      const circles = doc.entities.filter((e) => e.type === 'circle');
      assert(doc.entities.some((e) => e.type === 'insert'), 'The block must stay');
      assert(circles.some((c) => Math.abs(c.center.x - 250) < 1 && Math.abs(c.center.y - 120) < 1), 'Nested copy was not placed at the destination');
      clicks.NCOPY = n;
      return `${n} actions; copy placed away from the block`;
    });

    await recordStep('Verb-first picks (no dead-ends)', 'Ribbon Tools', 'Verb-First', async () => {
      const labels = [/^Similar$/, /^Reverse Direction$/, /^Text Case$/, /^Text to Lines$/, /^Burst Block$/, /^Hyperlink$/, /^Equal Slots$/, /^By Layer$/];
      for (const lbl of labels) {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, lbl);
        const s = await summary();
        assert(s.activeCommand, `${lbl} ended immediately (dead-end) instead of asking for a pick`);
      }
      await page.keyboard.press('Escape');
      return `${labels.length} tools ask for objects on the canvas`;
    });

    assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in Power Edit workflows');
    await context.close();
    return { clicks };
  });
}
