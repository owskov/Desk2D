// OVERKILL never deletes the visible object and keeps the hidden one (overkill-skjulte-01).
// A hidden twin (HIDEOBJECTS) is skipped: the visible line stays, an overlapping visible line is not merged into the
// hidden one, the outcome bar says how many hidden objects were skipped, and Ctrl+Z gives the original drawing back.
export default {
  id: 'overkill_hidden',
  title: 'OVERKILL skips hidden objects: the visible line stays, the message counts the hidden ones, Undo restores',
  commands: ['OVERKILL', 'HIDEOBJECTS'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, clickRibbonTab, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      const line = async (a, b) => { for (const input of ['LINE', a, b, '']) await submitCli(page, input); };
      // HIDEOBJECTS on the last drawn object, as typed by a user (verb-first, then L for Last).
      const hideLast = async () => {
        for (const input of ['HIDEOBJECTS', 'L', '']) await submitCli(page, input);
      };
      const lines = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
      const visible = (es) => es.filter((e) => e.visible !== false);
      const outcome = async () => (await page.getByTestId('command-outcome-bar').first().innerText()).replace(/\s+/g, ' ');
      const overkillViaRibbon = async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Overkill$/);
        await page.getByTestId('command-outcome-bar').first().waitFor({ state: 'visible', timeout: 4000 });
      };

      await recordStep('Hidden twin', 'Home > Overkill', 'The visible line stays and the hidden one is counted', async () => {
        await ctx.startBlankViaRibbon(page);
        await line('0,0', '100,0');
        await line('0,0', '100,0');
        await hideLast();
        const before = await lines();
        assert(before.length === 2 && visible(before).length === 1, `Setup: expected 1 visible and 1 hidden line, got ${JSON.stringify(before.map((e) => e.visible))}`);
        await overkillViaRibbon();
        const after = await lines();
        assert(after.length === 2, `OVERKILL must not delete a line with a hidden twin (${after.length} left)`);
        assert(visible(after).length === 1 && visible(after)[0].id === visible(before)[0].id, 'The visible line must stay visible');
        const text = await outcome();
        assert(text.includes('No duplicates or overlaps found (1 object checked). 1 hidden object was skipped.'), `Outcome bar: "${text}"`);
        return text;
      });

      await recordStep('Visible duplicate next to a hidden copy', 'Home > Overkill, Ctrl+Z', 'Only the visible copy goes; Undo restores', async () => {
        await line('0,0', '100,0');
        const before = await getActiveDoc(page);
        await overkillViaRibbon();
        const text = await outcome();
        assert(text.includes('Removed 1 duplicate. 1 hidden object was skipped.'), `Outcome bar: "${text}"`);
        const after = await lines();
        assert(after.length === 2 && visible(after).length === 1, `Expected one visible and one hidden line after OVERKILL, got ${JSON.stringify(after.map((e) => e.visible))}`);
        await page.keyboard.press('Escape');
        await page.locator('canvas').first().click({ position: { x: 640, y: 120 } });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 3, null, { timeout: 4000 }).catch(() => undefined);
        const undone = await getActiveDoc(page);
        assert(JSON.stringify(undone.entities) === JSON.stringify(before.entities), 'Ctrl+Z must give the original three lines back unchanged');
        return `${text} → Ctrl+Z restored ${undone.entities.length} lines`;
      });

      await recordStep('Hidden 0–100, visible 50–150', 'Home > Overkill', 'No merge into the hidden line', async () => {
        await ctx.startBlankViaRibbon(page);
        await line('0,0', '100,0');
        await hideLast();
        await line('50,0', '150,0');
        const before = await getActiveDoc(page);
        await overkillViaRibbon();
        const after = await getActiveDoc(page);
        assert(JSON.stringify(after.entities) === JSON.stringify(before.entities), 'OVERKILL must leave both lines unchanged');
        const text = await outcome();
        assert(text.includes('1 hidden object was skipped.'), `Outcome bar: "${text}"`);
        return text;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
