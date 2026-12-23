// The history line of every Undo must name the step it really undoes, also after Redo (Ctrl+Y or the
// Quick Access Redo button) and after a new change has cleared the redo history.
export default {
  id: 'undo_redo_labels',
  title: 'Undo history names the undone step after Redo, several steps and a new change',
  commands: ['U', 'REDO', 'OVERKILL', 'JOIN'],
  async run(ctx) {
    const { assert, submitCli, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      const OVERKILL = 'UNDO: Overkill (1)';
      const JOIN = 'UNDO: Join (2 → 1)';
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const historyLines = async () => (await summary()).lastLogs || [];
      // Wait for the next Undo/Redo history line and return it.
      const nextLine = async (act, why) => {
        const before = (await page.evaluate(() => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).join('\n')));
        await act();
        await page.waitForFunction(
          (prev) => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).join('\n') !== prev,
          before,
          { timeout: 4000 },
        ).catch(() => undefined);
        const lines = await historyLines();
        const line = [...lines].reverse().find((l) => /^(UNDO|REDO|Nothing to (undo|redo))/.test(l));
        assert(Boolean(line), `${why}: no Undo/Redo history line (${JSON.stringify(lines.slice(-4))})`);
        return line;
      };
      const ctrlZ = () => page.keyboard.press('Control+z');
      const ctrlY = () => page.keyboard.press('Control+y');
      const undoBtn = () => page.getByTestId('ribbon-undo').click();
      const redoBtn = () => page.getByTestId('ribbon-redo').click();
      const expectLine = async (act, want, why) => {
        const line = await nextLine(act, why);
        assert(line === want, `${why}: expected "${want}", got "${line}"`);
      };
      const focusCanvas = async () => {
        await page.keyboard.press('Escape');
        await page.locator('canvas').first().click({ position: { x: 640, y: 120 } });
        await page.keyboard.press('Escape');
      };
      // Two labelled steps in a row: Overkill removes the duplicate, Join merges the two touching lines.
      const drawTwoLabelledSteps = async () => {
        await ctx.startBlankViaRibbon(page);
        for (const [a, b] of [['0,0', '80,0'], ['0,0', '80,0'], ['200,0', '300,0'], ['300,0', '300,100']]) {
          for (const input of ['LINE', a, b, '']) await submitCli(page, input);
        }
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'OVERKILL');
        assert((await summary()).entityCount === 3, 'Overkill must remove the duplicate line');
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'JOIN');
        assert((await summary()).entityCount === 2, 'Join must merge the two touching lines');
        await focusCanvas();
      };

      await recordStep('Undo, Redo, Undo', 'Ctrl+Z / Ctrl+Y', 'The second Undo names the same step', async () => {
        await drawTwoLabelledSteps();
        await expectLine(ctrlZ, JOIN, 'First Ctrl+Z');
        await expectLine(ctrlY, 'REDO', 'Ctrl+Y');
        assert((await summary()).entityCount === 2, 'Redo must join the lines again');
        await expectLine(ctrlZ, JOIN, 'Ctrl+Z after Ctrl+Y');
        assert((await summary()).entityCount === 3, 'The Undo after Redo must undo Join');
        await expectLine(ctrlZ, OVERKILL, 'Next Ctrl+Z');
        return `${JOIN} → REDO → ${JOIN} → ${OVERKILL}`;
      });

      await recordStep('Two steps back and forth', 'Quick Access Undo/Redo + Ctrl+Z', 'Each Undo names its own step', async () => {
        await drawTwoLabelledSteps();
        await expectLine(undoBtn, JOIN, 'Undo button (1)');
        await expectLine(undoBtn, OVERKILL, 'Undo button (2)');
        await expectLine(redoBtn, 'REDO', 'Redo button (1)');
        await expectLine(redoBtn, 'REDO', 'Redo button (2)');
        assert((await summary()).entityCount === 2, 'Both Redo steps must be back');
        await focusCanvas();
        await expectLine(ctrlZ, JOIN, 'Ctrl+Z (1) after two Redo');
        await expectLine(ctrlY, 'REDO', 'Ctrl+Y between');
        await expectLine(ctrlZ, JOIN, 'Ctrl+Z (2) after Ctrl+Y');
        await expectLine(ctrlZ, OVERKILL, 'Ctrl+Z (3)');
        await expectLine(ctrlY, 'REDO', 'Ctrl+Y (1)');
        await expectLine(ctrlZ, OVERKILL, 'Ctrl+Z (4) after one Redo');
        return 'Join and Overkill named correctly through two Undo, two Redo and mixed Ctrl+Z/Ctrl+Y';
      });

      await recordStep('New change clears Redo', 'Ctrl+Z, LINE, Ctrl+Y', 'No old Redo name comes back', async () => {
        await drawTwoLabelledSteps();
        await expectLine(ctrlZ, JOIN, 'Ctrl+Z before the new change');
        for (const input of ['LINE', '0,50', '80,50', '']) await submitCli(page, input);
        assert((await summary()).redoDepth === 0, 'A new change must clear the redo history');
        await focusCanvas();
        await expectLine(ctrlY, 'Nothing to redo.', 'Ctrl+Y after the new change');
        await expectLine(ctrlZ, 'UNDO', 'Ctrl+Z of the new line (it has no name)');
        await expectLine(ctrlZ, OVERKILL, 'Ctrl+Z after the new line');
        await expectLine(ctrlY, 'REDO', 'Ctrl+Y of Overkill');
        await expectLine(ctrlY, 'REDO', 'Ctrl+Y of the new line');
        await expectLine(ctrlZ, 'UNDO', 'Ctrl+Z of the redone line');
        await expectLine(ctrlZ, OVERKILL, 'Ctrl+Z of the redone Overkill');
        return 'The cleared Join name never returned; the new line and Overkill kept their own names';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
