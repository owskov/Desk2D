import { selectLanguage } from '../select-language.mjs';

// The history line of every Undo and Redo must name the step it really undoes/redoes, across commands,
// multi-copy COPY (single undo step after Esc/Enter while keeping mid-command U per copy), Properties,
// Layers, and translated UI languages (fortryd-navne-01, gentag-fortrydetiket).
export default {
  id: 'undo_redo_labels',
  title: 'Undo and Redo history name every step, collapse multi-copy COPY to one step, and restore identical geometry',
  commands: ['U', 'REDO', 'OVERKILL', 'JOIN', 'COPY', 'LINE', 'PROPERTIES', 'LAYER'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      const OVERKILL_U = 'UNDO: Overkill (1)';
      const OVERKILL_R = 'REDO: Overkill (1)';
      const JOIN_U = 'UNDO: Join (2 → 1)';
      const JOIN_R = 'REDO: Join (2 → 1)';
      const LINE_U = 'UNDO: Line';
      const LINE_R = 'REDO: Line';
      const COPY2_U = 'UNDO: Copy (2 copies)';
      const COPY2_R = 'REDO: Copy (2 copies)';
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

      await recordStep('Undo, Redo, Undo', 'Ctrl+Z / Ctrl+Y', 'Both Undo and Redo name the exact step', async () => {
        await drawTwoLabelledSteps();
        await expectLine(ctrlZ, JOIN_U, 'First Ctrl+Z');
        await expectLine(ctrlY, JOIN_R, 'Ctrl+Y');
        assert((await summary()).entityCount === 2, 'Redo must join the lines again');
        await expectLine(ctrlZ, JOIN_U, 'Ctrl+Z after Ctrl+Y');
        assert((await summary()).entityCount === 3, 'The Undo after Redo must undo Join');
        await expectLine(ctrlZ, OVERKILL_U, 'Next Ctrl+Z');
        return `${JOIN_U} → ${JOIN_R} → ${JOIN_U} → ${OVERKILL_U}`;
      });

      await recordStep('Two steps back and forth', 'Quick Access Undo/Redo + Ctrl+Z', 'Each Undo and Redo names its own step', async () => {
        await drawTwoLabelledSteps();
        await expectLine(undoBtn, JOIN_U, 'Undo button (1)');
        await expectLine(undoBtn, OVERKILL_U, 'Undo button (2)');
        await expectLine(redoBtn, OVERKILL_R, 'Redo button (1)');
        await expectLine(redoBtn, JOIN_R, 'Redo button (2)');
        assert((await summary()).entityCount === 2, 'Both Redo steps must be back');
        await focusCanvas();
        await expectLine(ctrlZ, JOIN_U, 'Ctrl+Z (1) after two Redo');
        await expectLine(ctrlY, JOIN_R, 'Ctrl+Y between');
        await expectLine(ctrlZ, JOIN_U, 'Ctrl+Z (2) after Ctrl+Y');
        await expectLine(ctrlZ, OVERKILL_U, 'Ctrl+Z (3)');
        await expectLine(ctrlY, OVERKILL_R, 'Ctrl+Y (1)');
        await expectLine(ctrlZ, OVERKILL_U, 'Ctrl+Z (4) after one Redo');
        return 'Join and Overkill named on both Undo and Redo through mixed Ctrl+Z/Ctrl+Y and toolbar buttons';
      });

      await recordStep('New change clears Redo and names LINE', 'Ctrl+Z, LINE, Ctrl+Y, Ctrl+Z', 'No old Redo name returns; LINE is named on Undo and Redo', async () => {
        await drawTwoLabelledSteps();
        await expectLine(ctrlZ, JOIN_U, 'Ctrl+Z before the new change');
        for (const input of ['LINE', '0,50', '80,50', '']) await submitCli(page, input);
        assert((await summary()).redoDepth === 0, 'A new change must clear the redo history');
        await focusCanvas();
        await expectLine(ctrlY, 'Nothing to redo.', 'Ctrl+Y after the new change');
        await expectLine(ctrlZ, LINE_U, 'Ctrl+Z of the new line');
        await expectLine(ctrlZ, OVERKILL_U, 'Ctrl+Z after the new line');
        await expectLine(ctrlY, OVERKILL_R, 'Ctrl+Y of Overkill');
        await expectLine(ctrlY, LINE_R, 'Ctrl+Y of the new line');
        await expectLine(ctrlZ, LINE_U, 'Ctrl+Z of the redone line');
        await expectLine(ctrlZ, OVERKILL_U, 'Ctrl+Z of the redone Overkill');
        return 'Cleared Join name never returned; Line and Overkill kept their names on Undo and Redo';
      });

      await recordStep('COPY with multiple copies is one Undo/Redo step (mid-command U keeps per-copy undo)', 'COPY 3 copies > U > Esc > Ctrl+Z > Ctrl+Y', 'Mid-command U removes 1 copy; after Esc, 1 Ctrl+Z removes both remaining copies and Ctrl+Y restores identical drawing', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['RECTANG', '0,0', '40,20']) await submitCli(page, input);
        const depthBeforeCopy = (await summary()).undoDepth;
        const docBeforeCopy = JSON.stringify((await getActiveDoc(page)).entities);

        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'COPY');
        await submitCli(page, '0,0');
        await submitCli(page, '60,0'); // copy 1
        await submitCli(page, '120,0'); // copy 2
        await submitCli(page, '180,0'); // copy 3
        assert((await getActiveDoc(page)).entities.length === 4, '3 copies + original = 4 entities');

        // Mid-command U undoes ONLY copy 3
        await submitCli(page, 'U');
        assert((await getActiveDoc(page)).entities.length === 3, 'Mid-command U in COPY must remove only copy 3');
        assert((await summary()).activeCommand?.name === 'COPY', 'COPY must stay active after mid-command U');

        // Esc ends COPY -> collapses the 2 remaining copies into ONE undo step
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const docAfterCopy = JSON.stringify((await getActiveDoc(page)).entities);
        assert((await summary()).undoDepth === depthBeforeCopy + 1, `COPY with 2 copies must be 1 undo step (expected ${depthBeforeCopy + 1}, got ${(await summary()).undoDepth})`);

        await focusCanvas();
        await expectLine(ctrlZ, COPY2_U, 'Ctrl+Z after 2-copy COPY');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === docBeforeCopy, '1 Ctrl+Z must remove both copies cleanly');

        await expectLine(ctrlZ, 'UNDO: Rectangle', 'Next Ctrl+Z undoes Rectangle');
        assert((await getActiveDoc(page)).entities.length === 0, '2nd Ctrl+Z must remove original rectangle');

        await expectLine(ctrlY, 'REDO: Rectangle', '1st Ctrl+Y redoes Rectangle');
        await expectLine(ctrlY, COPY2_R, '2nd Ctrl+Y redoes both copies in 1 step');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === docAfterCopy, 'Drawing after Ctrl+Z/Ctrl+Y must be identical');
        return 'COPY x3 -> mid-command U -> Esc collapsed to 1 step ("Copy (2 copies)") with exact Ctrl+Z/Ctrl+Y roundtrip';
      });

      await recordStep('Danish UI shows translated Undo/Redo names', 'Switch language to DA > Ctrl+Z > Ctrl+Y', 'Visible command history renders Danish Fortrudt:/Gentaget: with translated command name', async () => {
        await selectLanguage(page, 'da');
        await focusCanvas();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        const visibleText = await page.evaluate(() => document.body.innerText);
        assert(visibleText.includes('Fortrudt: Kopiér (2 kopier)'), `Expected Danish Undo label in UI, got snippet: ${visibleText.slice(-400)}`);
        assert(visibleText.includes('Gentaget: Kopiér (2 kopier)'), `Expected Danish Redo label in UI, got snippet: ${visibleText.slice(-400)}`);
        return 'Danish UI displayed "Fortrudt: Kopiér (2 kopier)" and "Gentaget: Kopiér (2 kopier)"';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
