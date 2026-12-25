// erase-shift-01: ERASE without a selection selects first (shared SELECT mode with click, window, crossing,
// Shift+click, Shift+box, ALL, L, P), shows selected count + "Enter to erase" near the cursor and on the command
// line, deletes all in one undo step on Enter / right-click / Erase chip (Esc deletes nothing; one Ctrl+Z and OOPS
// restore all), refuses locked layers with reason, and keeps Delete key & noun-first ERASE unchanged.
export default {
  id: 'erase_shift_select',
  title: 'ERASE verb-first selects first (click/box/Shift-remove/ALL/L/P), shows cursor & CLI hint, deletes together on Enter/right-click/Erase chip',
  commands: ['ERASE', 'OOPS', 'UNDO', 'SELECT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const ids = async () => (await getActiveDoc(page)).entities.map((e) => e.id).sort();
    const sel = async () => [...(await summary()).selectionIds].sort();
    const clickWorld = async (x, y, shift = false) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.click(p.x, p.y);
      if (shift) await page.keyboard.up('Shift');
      await waitRaf(page);
    };
    const dragWorld = async (x1, y1, x2, y2, shift = false) => {
      const a = await worldToPagePoint(page, x1, y1);
      const b = await worldToPagePoint(page, x2, y2);
      await page.mouse.move(a.x, a.y);
      await waitRaf(page);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 6 });
      await waitRaf(page);
      await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
      await waitRaf(page);
    };
    try {
      await startBlankViaRibbon(page);
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      project.document.layers = [
        ...project.document.layers,
        { ...project.document.layers[0], name: 'LOCKED_LAYER', locked: true },
      ];
      project.document.entities = [
        { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...base, id: 'l2', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
        { ...base, id: 'l3', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 100, y: 80 } },
        { ...base, id: 'l4', type: 'line', p1: { x: 150, y: 0 }, p2: { x: 250, y: 0 } },
        { ...base, id: 'l5', type: 'line', p1: { x: 150, y: 40 }, p2: { x: 250, y: 40 } },
        { ...base, id: 'lk', layer: 'LOCKED_LAYER', type: 'line', p1: { x: 0, y: 130 }, p2: { x: 100, y: 130 } },
      ];
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({
        name: 'erase-shift.f2d',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(JSON.stringify(project)),
      });
      await page.waitForFunction(({ tabs }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes('erase-shift')) && s.entityCount === 6;
      }, { tabs }, { timeout: 15000 });
      for (const input of ['ZOOM', 'W', '-40,-40', '290,170']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      const depth0 = (await summary()).undoDepth;

      await recordStep('Click, Window, Crossing add; Shift+click & Shift+box remove; cursor & CLI hint; Enter deletes in 1 Undo', 'Home > Erase > click/box/Shift-remove > Enter > Ctrl+Z', 'Cursor & CLI show count + Enter to erase; 1 Ctrl+Z restores all', async () => {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Erase$/);
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'ERASE', 'ERASE did not start');
        // Move cursor into viewport so cursor hint renders
        const mid = await worldToPagePoint(page, 125, 40);
        await page.mouse.move(mid.x, mid.y);
        await waitRaf(page);
        const hint0 = await page.getByTestId('erase-cursor-hint').textContent();
        assert(hint0 && /0 .*Enter/i.test(hint0), `Cursor hint at 0 selected: "${hint0}"`);

        // Click l1 -> selected, NOT erased yet
        await clickWorld(50, 0);
        assert((await ids()).length === 6, 'Click must not erase immediately');
        assert((await sel()).join() === 'l1', `Expected l1 selected, got ${await sel()}`);
        const hint1 = await page.getByTestId('erase-cursor-hint').textContent();
        assert(hint1 && /1 .*Enter/i.test(hint1), `Cursor hint at 1 selected: "${hint1}"`);
        const prompt1 = await page.getByTestId('cli-prompt').textContent();
        assert(prompt1 && /1 .*Enter/i.test(prompt1), `CLI prompt at 1 selected: "${prompt1}"`);

        // Drag Window L->R around l2 & l3
        await dragWorld(-15, 25, 115, 95, false);
        assert((await sel()).join() === 'l1,l2,l3', `Window drag expected l1,l2,l3, got ${await sel()}`);

        // Drag Crossing R->L touching l4 & l5
        await dragWorld(220, 55, 180, -10, false);
        assert((await sel()).join() === 'l1,l2,l3,l4,l5', `Crossing drag expected l1..l5, got ${await sel()}`);

        // Shift+click l2 removes l2
        await clickWorld(50, 40, true);
        assert((await sel()).join() === 'l1,l3,l4,l5', `Shift+click expected l1,l3,l4,l5, got ${await sel()}`);

        // Shift+drag Crossing removes l4 & l5
        await dragWorld(220, 55, 180, -10, true);
        assert((await sel()).join() === 'l1,l3', `Shift+box expected l1,l3, got ${await sel()}`);

        // Enter deletes l1 & l3 in ONE undo step
        await page.getByTestId('cli-input').press('Enter');
        await waitRaf(page);
        assert(!(await summary()).activeCommand, 'ERASE did not end on Enter');
        assert((await ids()).join() === 'l2,l4,l5,lk', `Expected l2,l4,l5,lk remaining, got ${await ids()}`);
        assert((await summary()).undoDepth === depth0 + 1, 'Collective ERASE must add exactly 1 Undo step');

        // One Ctrl+Z restores both l1 and l3
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await ids()).length === 6, 'One Ctrl+Z did not restore all erased objects');
        assert((await summary()).undoDepth === depth0, 'Undo depth did not return to depth0');
        return `Cursor hint "${hint1}", CLI "${prompt1?.trim()}", 1 Undo restored all`;
      });

      await recordStep('Right-click, Erase button, Esc, OOPS, ALL/L/P', 'ERASE + right-click, Erase chip, Esc, ALL/L/P', 'Right-click & Erase chip delete; Esc deletes nothing; OOPS restores', async () => {
        // Right-click deletes selected objects
        await submitCli(page, 'ERASE');
        await clickWorld(50, 0);
        await clickWorld(50, 40);
        const blank = await worldToPagePoint(page, 260, 120);
        await page.mouse.click(blank.x, blank.y, { button: 'right' });
        await waitRaf(page);
        assert(!(await summary()).activeCommand && (await ids()).length === 4, 'Right-click did not finish ERASE');
        await submitCli(page, 'OOPS');
        await waitRaf(page);
        assert((await ids()).length === 6 && (await sel()).length === 0, 'OOPS did not restore all unselected');

        // Erase button chip deletes selected objects
        await submitCli(page, 'ERASE');
        await clickWorld(50, 80);
        await page.locator('.cli-opt-chip', { hasText: /^Erase$/ }).click();
        await waitRaf(page);
        assert(!(await summary()).activeCommand && (await ids()).length === 5, 'Erase chip did not delete');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await ids()).length === 6, 'Ctrl+Z after Erase chip did not restore');

        // Esc deletes nothing and clears selection
        await submitCli(page, 'ERASE');
        await clickWorld(50, 0);
        await clickWorld(50, 40);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(!(await summary()).activeCommand && (await ids()).length === 6 && (await sel()).length === 0, 'Esc must cancel ERASE without deleting and clear selection');

        // ALL selects unlocked only, stays in SELECT, Shift+click removes l1, Enter deletes rest
        await submitCli(page, 'ERASE');
        await submitCli(page, 'ALL');
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'ERASE' && (await sel()).join() === 'l1,l2,l3,l4,l5', `ERASE ALL must select unlocked only, got ${await sel()}`);
        await clickWorld(50, 0, true);
        await submitCli(page, '');
        await waitRaf(page);
        assert((await ids()).join() === 'l1,lk', `After ALL - l1 + Enter expected l1,lk, got ${await ids()}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await ids()).length === 6, 'Ctrl+Z after ALL did not restore');

        // Click-click Window box (no drag) adds l1, then Shift + click-click Window box removes l1
        await submitCli(page, 'ERASE');
        await clickWorld(-15, -15);
        await clickWorld(115, 15);
        assert((await sel()).join() === 'l1', `Click-click window expected l1, got ${await sel()}`);
        await clickWorld(-15, -15, true);
        await clickWorld(115, 15, true);
        assert((await sel()).length === 0, `Shift+click-click window expected empty selection, got ${await sel()}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // L selects the last unlocked entity (after OOPS restored l1, l2 at the end of entities -> l2)
        await submitCli(page, 'ERASE');
        await submitCli(page, 'L');
        assert((await sel()).join() === 'l2', `ERASE L expected l2 (last unlocked after OOPS, skipping locked lk), got ${await sel()}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // P selects the previous selection (l1 and l3)
        await clickWorld(50, 0);
        await clickWorld(50, 80, true);
        assert((await sel()).join() === 'l1,l3', `Setup for P expected l1,l3, got ${await sel()}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await submitCli(page, 'ERASE');
        await submitCli(page, 'P');
        assert((await sel()).join() === 'l1,l3', `ERASE P expected l1,l3, got ${await sel()}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'Right-click, Erase chip, Esc, OOPS, ALL, click-click box, L, and P all verified';
      });

      await recordStep('Locked layer refusal, Delete key, and noun-first ERASE unchanged', 'Click locked in ERASE; preselect + Delete; preselect + ERASE', 'Locked refused with layer name; Delete & noun-first ERASE unchanged', async () => {
        // Locked layer click inside ERASE
        await submitCli(page, 'ERASE');
        await clickWorld(50, 130);
        const sLocked = await summary();
        assert(sLocked.selectionIds.length === 0, 'Locked object must not be selectable in ERASE');
        assert(sLocked.lastLogs.some((l) => l.includes('LOCKED_LAYER')), `Locked reason missing from logs: ${JSON.stringify(sLocked.lastLogs)}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Noun-first Delete key unchanged
        await clickWorld(50, 0);
        assert((await sel()).join() === 'l1', 'Idle click did not select l1');
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert((await ids()).length === 5 && !(await ids()).includes('l1'), 'Delete key did not erase pre-selected l1');
        await page.keyboard.press('Control+z');
        await waitRaf(page);

        // Noun-first ERASE unchanged
        await clickWorld(50, 40);
        await submitCli(page, 'ERASE');
        await waitRaf(page);
        assert(!(await summary()).activeCommand && (await ids()).length === 5 && !(await ids()).includes('l2'), 'Noun-first ERASE did not erase immediately');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await ids()).length === 6, 'Ctrl+Z did not restore after noun-first ERASE');
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
          'Browser errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 300));
        return 'Locked refused with LOCKED_LAYER; Delete & noun-first ERASE unchanged';
      });
    } finally {
      await context.close();
    }
  },
};
