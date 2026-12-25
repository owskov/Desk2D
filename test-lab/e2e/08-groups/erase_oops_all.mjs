// erase-oops-alt + erase-shift-01: ERASE without a selection selects objects first and erases them together on Enter
// (one undo step), OOPS gives back everything the latest ERASE took away and leaves them unselected so the next ERASE
// does not take them away again. In a .scr, ERASE L followed by OOPS brings the object back, and OOPS with nothing
// erased in the script says why. Synthetic lines drawn in the test; all clicks go to this browser page only.
const summary = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
const doc = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
const waitFor = async (page, pred, what, timeout = 8000) => {
  const t0 = Date.now();
  for (;;) {
    const s = await summary(page);
    if (pred(s)) return s;
    if (Date.now() - t0 > timeout) throw new Error(`${what} (objects ${s.entityCount}, selected ${s.selectionIds.length}, command ${s.activeCommand?.name ?? '-'})`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

export default {
  id: 'erase_oops_all',
  title: 'OOPS restores every object of the latest ERASE, clicked one at a time, unselected; OOPS works in a .scr',
  commands: ['ERASE', 'OOPS', 'SCRIPT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, startBlankViaRibbon, worldToPagePoint, clickRibbonTab, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const noErrors = () => assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
      'Unexpected browser errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 300));
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    try {
      await startBlankViaRibbon(page);
      for (const y of [0, 40, 80]) {
        for (const input of ['LINE', `0,${y}`, `200,${y}`, '']) await submitCli(page, input);
      }
      await page.keyboard.press('Escape');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitFor(page, (s) => s.entityCount === 3 && !s.activeCommand, 'Three lines were not drawn');

      await recordStep('ERASE selects first, Enter deletes together, then OOPS', 'Home > Erase (mouse) > click 2 lines > Enter > OOPS', 'Selected first, deleted together on Enter, both back on OOPS, none selected', async () => {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Erase$/);
        await waitFor(page, (s) => s.activeCommand?.name === 'ERASE' && s.activeCommand?.mode === 'SELECT', 'Erase on the Ribbon did not start SELECT mode');
        await clickWorld(100, 0);
        await waitFor(page, (s) => s.entityCount === 3 && s.selectionIds.length === 1, 'The first click must select without erasing yet');
        await clickWorld(100, 40);
        await waitFor(page, (s) => s.entityCount === 3 && s.selectionIds.length === 2, 'The second click must add to selection without erasing yet');
        await page.getByTestId('cli-input').press('Enter');
        await waitFor(page, (s) => !s.activeCommand && s.entityCount === 1, 'Enter did not erase both selected lines together');
        await submitCli(page, 'OOPS');
        const s = await waitFor(
          page,
          (st) => st.entityCount === 3 && st.lastLogs.some((l) => /^OOPS: Restored/.test(l)),
          'OOPS did not bring both erased lines back and log it',
        );
        assert(s.selectionIds.length === 0, `OOPS left ${s.selectionIds.length} restored object(s) selected`);
        const ys = (await doc(page)).entities.map((e) => e.p1.y).sort((a, b) => a - b);
        assert(JSON.stringify(ys) === '[0,40,80]', `Lines after OOPS at y=${ys.join(',')}`);
        const said = s.lastLogs.find((l) => /^OOPS: Restored/.test(l)) ?? '';
        assert(/Restored 2 erased object/.test(said), `OOPS history line: "${said}"`);
        return `3 → select 2 → Enter → 1 → OOPS → 3 objects; ${said}; 0 selected`;
      });

      await recordStep('The next ERASE after OOPS', 'Type ERASE after OOPS', 'Asks for objects, erases nothing by itself', async () => {
        await submitCli(page, 'ERASE');
        const s = await waitFor(page, (st) => st.activeCommand?.name === 'ERASE' || st.entityCount < 3, 'ERASE did not start');
        assert(s.entityCount === 3, `ERASE after OOPS erased ${3 - s.entityCount} object(s) straight away`);
        await page.keyboard.press('Escape');
        await waitFor(page, (st) => !st.activeCommand, 'Esc did not end ERASE');
        return `ERASE asks "${s.activeCommand.prompt}" with all 3 objects kept`;
      });

      await recordStep('OOPS in a .scr', 'Ribbon Tools > Run Script > ERASE L then OOPS', 'The last line comes back; OOPS with nothing erased explains', async () => {
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^Run Script$/);
        await page.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
        const out = () => page.locator('[data-testid="script-output"]').textContent().then((t) => t ?? '');
        const runScr = async (name, text) => {
          await page.locator('[data-testid="script-file-input"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
          await page.waitForFunction((n) => (document.querySelector('[data-testid="script-output"]')?.textContent ?? '').includes(n), name, { timeout: 8000 });
          await page.locator('[data-testid="script-run"]').click();
          await page.waitForFunction(() => /Script finished|Script stopped|Error/i.test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''), null, { timeout: 8000 });
          await waitRaf(page);
        };
        await runScr('oops-last.scr', 'ERASE L \nOOPS\n');
        const s = await waitFor(page, (st) => st.entityCount === 3, 'ERASE L, OOPS in the script did not keep the last line');
        const shown = await out(page);
        assert(/OOPS: Restored 1 erased object|OOPS: Gendannede 1/.test(shown), `Script output says nothing about OOPS: "${shown.slice(0, 300)}"`);
        await runScr('oops-nothing.scr', 'OOPS\n');
        const said = await out(page);
        assert(/Nothing erased earlier in this script/.test(said), `OOPS with nothing erased in the script said: "${said.slice(0, 300)}"`);
        assert((await summary(page)).entityCount === 3, 'OOPS with nothing to restore changed the drawing');
        noErrors();
        return `3 objects kept by ERASE L + OOPS; nothing-to-restore explained (${s.entityCount} objects)`;
      });
    } finally {
      await context.close();
    }
  },
};
