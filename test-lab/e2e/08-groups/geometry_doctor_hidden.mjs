// Geometry Doctor never changes objects the user cannot see (geometry-doctor-skjulte-01).
// A nearly-closed outline and a noisy polyline hidden with HIDEOBJECTS, and one on a layer turned off, stay exactly as
// they were; the visible nearly-closed outline next to them is closed. The preview and the result say how many hidden
// objects were skipped, and Ctrl+Z gives the original drawing back.
const PROMPT = '[data-testid="cli-prompt"]';

export default {
  id: 'geometry_doctor_hidden',
  title: 'Geometry Doctor skips hidden objects: only the visible outline is healed, the message counts the hidden ones, Ctrl+Z restores',
  commands: ['GEOMDOCTOR', 'HIDEOBJECTS'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      const pline = async (pts) => { for (const input of ['PLINE', ...pts, '']) await submitCli(page, input); };
      const hideLast = async () => { for (const input of ['HIDEOBJECTS', 'L', '']) await submitCli(page, input); };
      const promptText = async () => ((await page.locator(PROMPT).count()) > 0 ? await page.locator(PROMPT).innerText() : '').replace(/\s+/g, ' ').trim();
      const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
      const waitNoCommand = () => page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 4000 });
      const nearlyClosed = (x) => [`${x},0`, `${x + 100},0`, `${x + 100},50`, `${x},50`, `${x},0.02`];
      const byId = (doc, id) => JSON.stringify(doc.entities.find((e) => e.id === id));

      let original;
      await recordStep('Hidden outlines', 'Output > Geometry Doctor > Apply fixes', 'Only the visible outline is closed; the hidden ones are counted', async () => {
        await ctx.startBlankViaRibbon(page);
        await pline(nearlyClosed(0));
        await pline(nearlyClosed(200));
        await hideLast();
        await pline(['400,0', '410,0.001', '420,-0.001', '430,0.001', '440,0', '450,60']);
        await hideLast();
        const layer = async (...inputs) => {
          for (const input of ['-LAYER', ...inputs]) await submitCli(page, input);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await waitNoCommand();
        };
        await layer('M', 'OFFLAYER');
        await pline(nearlyClosed(600));
        await layer('S', '0');
        await layer('OFF', 'OFFLAYER');
        original = await getActiveDoc(page);
        const polys = original.entities.filter((e) => e.type === 'polyline');
        assert(polys.length === 4, `Setup: expected 4 polylines, got ${polys.length}`);
        const visible = polys.filter((e) => e.visible !== false && e.layer !== 'OFFLAYER');
        assert(visible.length === 1 && !visible[0].closed, `Setup: expected 1 visible open outline, got ${JSON.stringify(polys.map((e) => [e.visible, e.layer]))}`);
        const offLayer = original.layers.find((l) => l.name === 'OFFLAYER');
        assert(offLayer && offLayer.visible === false, 'Setup: layer OFFLAYER must be off');

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Geometry Doctor$/i);
        await page.waitForFunction((sel) => /will fix/i.test(document.querySelector(sel)?.textContent || ''), PROMPT, { timeout: 4000 });
        const plan = await promptText();
        assert(plan.includes('close 1 nearly-closed outline. 3 hidden objects were skipped.'), `Preview prompt: "${plan}"`);
        const chip = page.locator('.cli-opt-chip', { hasText: /^Apply fixes$/i }).first();
        await chip.waitFor({ state: 'visible', timeout: 4000 });
        await chip.click();
        await waitNoCommand();
        const after = await getActiveDoc(page);
        assert(after.entities.length === original.entities.length, `Geometry Doctor deleted objects (${original.entities.length} → ${after.entities.length})`);
        assert(after.entities.find((e) => e.id === visible[0].id)?.closed === true, 'The visible outline was not closed');
        for (const p of polys.filter((e) => e.id !== visible[0].id)) {
          assert(byId(after, p.id) === byId(original, p.id), `A hidden polyline was changed: ${p.id} (${p.layer}, visible=${p.visible})`);
        }
        const logs = await lastLogs();
        assert(/GEOMDOCTOR: closed 1 nearly-closed outline\. .*3 hidden objects were skipped\. \(Ctrl\+Z to undo\)/.test(logs), `Result line: ${logs.slice(-400)}`);
        return `${plan.slice(0, 120)} → only the visible outline closed`;
      });

      await recordStep('Undo', 'Ctrl+Z', 'Ctrl+Z gives the original drawing back exactly', async () => {
        await page.locator('canvas').first().click({ position: { x: 640, y: 120 } });
        await page.keyboard.press('Escape');
        const rev = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((r) => window.__DESK2D_TEST__.getStateSummary().docRevision > r, rev, { timeout: 4000 }).catch(() => undefined);
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(JSON.stringify(undone.entities) === JSON.stringify(original.entities), 'Ctrl+Z must give the original four polylines back unchanged');
        return `Ctrl+Z restored ${undone.entities.length} objects exactly`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
