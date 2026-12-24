/**
 * 8.G[rename_names] — names keep the letters the user types, and Insert › Rename (RENAME, Core) gives a block or
 * layer a new name, mouse-first (AGENTS.md §7, see ./README.md):
 * Create Block dialog keeps "Manometr" · a second spelling ("MANOMETR") is recognised as the same name · Layer
 * Manager keeps "Walls" and explains "WALLS" · Ribbon reachable · verb-first (kind chip, name chip, typed name) ·
 * noun-first (selected insert, name with a space) · taken, invalid and protected names refused with a reason ·
 * Esc leaves the drawing untouched · one Undo / Redo · Block Editor (Preview) rename keeps the letters and refuses
 * another spelling of a taken name.
 *
 * Synthetic drawing: two circles drawn on the command line.
 */

export default {
  id: 'rename_names',
  title: 'Names as typed: Create Block and Layer Manager keep the letters; RENAME renames blocks and layers (verb/noun-first, refusals, Esc, Undo)',
  commands: ['RENAME', 'BLOCK', 'LAYER'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const escAll = async () => { await key('Escape'); await key('Escape'); };
    const click = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const chip = (re) => page.locator('.cli-opt-chip', { hasText: re }).first();
    // The visible command-line log lines (reading them does not move the keyboard focus).
    const historyText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const renameButton = async () => {
      await clickRibbonTab(page, 'Insert');
      await clickRibbonTool(page, /^Rename$/i);
    };
    const blockNames = async () => Object.keys((await getActiveDoc(page)).blocks).filter((n) => !n.startsWith('*')).sort();
    const insertsOf = async (name) => (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert' && e.blockName === name).length;
    const createBlock = async (x, y, name) => {
      await escAll();
      await click(x, y);
      assert((await state()).selectionIds.length === 1, `Clicking the circle at ${x},${y} must select it`);
      await clickRibbonTab(page, 'Insert');
      await clickRibbonTool(page, /^Create Block$/i);
      const dialog = page.locator('.modal-card');
      await dialog.getByLabel('Block Name').fill(name);
      return dialog;
    };
    try {
      await ctx.startBlankViaRibbon(page);
      for (const input of ['CIRCLE', '0,0', '5']) await submitCli(page, input);
      await key('Escape');
      for (const input of ['CIRCLE', '40,0', '3']) await submitCli(page, input);
      await key('Escape');
      for (const input of ['ZOOM', 'W', '-20,-20', '60,20']) await submitCli(page, input);
      await key('Escape');

      await recordStep('Names as typed', 'Click circle > Insert > Create Block > "Manometr"', 'Dialog keeps the letters', async () => {
        const dialog = await createBlock(5, 0, 'Manometr');
        await dialog.getByRole('button', { name: /^Create Block \(/ }).click();
        await waitRaf(page);
        assert(!(await state()).openModal, 'Create Block must close the dialog');
        assert(JSON.stringify(await blockNames()) === '["Manometr"]', `Expected the block "Manometr" as typed, got ${await blockNames()}`);
        assert(await insertsOf('Manometr') === 1, 'The picked circle must become an insert of "Manometr"');

        const again = await createBlock(43, 0, 'MANOMETR');
        assert(await again.getByText('Block "Manometr" already exists', { exact: false }).isVisible(),
          'A second spelling must be recognised as the existing block "Manometr"');
        await key('Escape');
        assert(!(await state()).openModal && JSON.stringify(await blockNames()) === '["Manometr"]', 'Esc must leave the blocks unchanged');

        const ventil = await createBlock(43, 0, 'Ventil');
        await ventil.getByRole('button', { name: /^Create Block \(/ }).click();
        await waitRaf(page);
        assert(JSON.stringify(await blockNames()) === '["Manometr","Ventil"]', `Expected Manometr and Ventil, got ${await blockNames()}`);
        return 'Create Block keeps "Manometr" and "Ventil"; "MANOMETR" is shown as the existing "Manometr"; Esc without change';
      });

      await recordStep('Names as typed', 'Home > Layers > type "Walls" > + Add, then "WALLS"', 'Layer Manager keeps the letters', async () => {
        await escAll();
        const panel = page.getByTestId('layer-manager');
        if (!(await panel.isVisible().catch(() => false))) {
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Layers?$/i);
        }
        await panel.waitFor({ timeout: 5000 });
        const layers = async () => (await getActiveDoc(page)).layers.map((l) => l.name);
        const before = (await layers()).length;
        await panel.getByTestId('layer-add-input').fill('Walls');
        await panel.getByTestId('layer-add-btn').click();
        await waitRaf(page);
        let names = await layers();
        assert(names.includes('Walls') && !names.includes('WALLS') && names.length === before + 1, `Expected the layer "Walls" as typed: ${names}`);
        await panel.getByTestId('layer-add-input').fill('WALLS');
        await panel.getByTestId('layer-add-btn').click();
        await waitRaf(page);
        const error = panel.getByTestId('layer-add-error');
        assert(await error.isVisible() && /Layer "Walls" already exists/.test(await error.innerText()), 'A second spelling must say that "Walls" exists');
        names = await layers();
        assert(names.length === before + 1, 'No second layer may be added');
        return 'Layer Manager keeps "Walls"; "WALLS" explains that "Walls" exists and adds nothing';
      });

      await recordStep('Rename (RENAME)', 'Ribbon > Insert > Rename > Block chip > Manometr chip > type MANOMETR', 'Verb-First (0 selection)', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await renameButton();
        let s = await state();
        assert(s.activeCommand?.name === 'RENAME' && s.activeCommand.mode === 'RENAME_KIND' && !s.openModal, 'Rename must ask what to rename, without a modal');
        await chip(/^Block$/).click();
        await waitRaf(page);
        s = await state();
        assert(s.activeCommand?.mode === 'RENAME_OLD' && await chip(/^Manometr$/).isVisible() && await chip(/^Ventil$/).isVisible(), 'The block names must be offered as chips');
        await chip(/^Manometr$/).click();
        await waitRaf(page);
        s = await state();
        assert(s.activeCommand?.mode === 'RENAME_NEW' && /Manometr/.test(s.activeCommand.prompt), `Expected the new-name step for Manometr: ${s.activeCommand?.prompt}`);
        await page.keyboard.type('MANOMETR');
        await key('Enter');
        s = await state();
        assert(!s.activeCommand && !s.openModal, 'Rename must end after the new name');
        assert(s.undoDepth === depth + 1, 'Rename must be one undo step');
        assert(JSON.stringify(await blockNames()) === '["MANOMETR","Ventil"]', `A case-only rename must be allowed: ${await blockNames()}`);
        assert(await insertsOf('MANOMETR') === 1 && await insertsOf('Manometr') === 0, 'The insert must follow the new name');
        assert((await historyText()).includes('Renamed block "Manometr" to "MANOMETR"'), 'History must say what was renamed');
        await key('Control+z');
        assert(JSON.stringify(await blockNames()) === '["Manometr","Ventil"]' && await insertsOf('Manometr') === 1, 'One Undo must restore "Manometr"');
        await key('Control+y');
        assert(JSON.stringify(await blockNames()) === '["MANOMETR","Ventil"]', 'Redo must rename again');
        await key('Control+z');
        assert((await state()).undoDepth === depth, 'Undo must return to the start');
        return 'Ribbon start, Block chip, name chips, case-only rename, insert follows, history line, one Undo/Redo';
      });

      await recordStep('Rename (RENAME)', 'Rename > Block > Ventil > "manometr", "a*b", then Esc', 'Refused names are explained', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await renameButton();
        await chip(/^Block$/).click();
        await waitRaf(page);
        await chip(/^Ventil$/).click();
        await waitRaf(page);
        await page.keyboard.type('manometr');
        await key('Enter');
        let s = await state();
        assert(s.activeCommand?.mode === 'RENAME_NEW', 'A taken name must ask again');
        assert((await historyText()).includes('The name "manometr" is already used by "Manometr"'), 'A taken name must name the block that has it');
        await page.keyboard.type('a*b');
        await key('Enter');
        s = await state();
        assert(s.activeCommand?.mode === 'RENAME_NEW' && (await historyText()).includes('A name cannot be empty, start with *'), 'An invalid name must be explained');
        await key('Escape');
        s = await state();
        assert(!s.activeCommand && s.undoDepth === depth && JSON.stringify(await blockNames()) === '["Manometr","Ventil"]', 'Esc must leave the drawing untouched');
        return 'Taken name (other spelling) and invalid name refused with a reason; Esc without change';
      });

      await recordStep('Rename (RENAME)', 'Click insert > Insert > Rename > type "Manometer 2"', 'Noun-First', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await click(5, 0);
        assert((await state()).selectionIds.length === 1, 'Clicking the insert must select it');
        await renameButton();
        let s = await state();
        assert(s.activeCommand?.mode === 'RENAME_OLD' && /Manometr/.test(s.activeCommand.prompt), `Noun-first must start at the selected block: ${s.activeCommand?.prompt}`);
        await key('Enter');
        await page.keyboard.type('Manometer 2');
        await waitRaf(page);
        assert((await state()).activeCommand?.mode === 'RENAME_NEW', 'Space must stay part of the name');
        await key('Enter');
        s = await state();
        assert(!s.activeCommand && s.undoDepth === depth + 1, 'Rename must end with one undo step');
        assert(JSON.stringify(await blockNames()) === '["Manometer 2","Ventil"]' && await insertsOf('Manometer 2') === 1, `Expected "Manometer 2": ${await blockNames()}`);
        await key('Control+z');
        assert(JSON.stringify(await blockNames()) === '["Manometr","Ventil"]', 'One Undo must restore "Manometr"');
        return 'Selected insert starts at its block, Enter takes it, a name with a space, one Undo';
      });

      await recordStep('Rename (RENAME)', 'Rename > Layer > Walls > "Vægge"; layer 0 refused', 'Layers follow', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await renameButton();
        await chip(/^Layer$/).click();
        await waitRaf(page);
        await page.keyboard.type('walls');
        await key('Enter');
        let s = await state();
        assert(s.activeCommand?.mode === 'RENAME_NEW' && /Walls/.test(s.activeCommand.prompt), 'The old name is found in any spelling');
        await page.keyboard.type('Vægge');
        await key('Enter');
        const names = (await getActiveDoc(page)).layers.map((l) => l.name);
        assert(names.includes('Vægge') && !names.includes('Walls') && (await state()).undoDepth === depth + 1, `Expected the layer "Vægge": ${names}`);
        await renameButton();
        await chip(/^Layer$/).click();
        await waitRaf(page);
        await page.keyboard.type('0');
        await key('Enter');
        await page.keyboard.type('Base');
        await key('Enter');
        s = await state();
        assert((await historyText()).includes('"0" keeps its name'), 'Layer 0 must keep its name, with a reason');
        await key('Escape');
        assert(!(await state()).activeCommand && (await state()).undoDepth === depth + 1, 'Refusing layer 0 must not add an undo step');
        await key('Control+z');
        assert((await getActiveDoc(page)).layers.some((l) => l.name === 'Walls'), 'One Undo must restore "Walls"');
        return 'Layer found in any spelling and renamed to "Vægge" in one Undo step; layer 0 refused with a reason';
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
    // Block Editor (Preview): renaming a block in its dialog keeps the letters (F4) and refuses another spelling of a
    // taken name (F11) and an invalid name. Own page with Preview on; the Core page above is already closed.
    const preview = await ctx.openWorkflowPage({ enablePreview: true });
    try {
      const pg = preview.page;
      const st = () => pg.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const names = async () => Object.keys((await getActiveDoc(pg)).blocks).filter((n) => !n.startsWith('*')).sort();
      const at = async (x, y) => {
        const p = await worldToPagePoint(pg, x, y);
        await pg.mouse.move(p.x, p.y);
        await waitRaf(pg);
        await pg.mouse.click(p.x, p.y);
        await waitRaf(pg);
      };
      await ctx.startBlankViaRibbon(pg);
      for (const input of ['CIRCLE', '0,0', '5']) await submitCli(pg, input);
      await pg.keyboard.press('Escape');
      for (const input of ['CIRCLE', '40,0', '3']) await submitCli(pg, input);
      await pg.keyboard.press('Escape');
      for (const input of ['ZOOM', 'W', '-20,-20', '60,20']) await submitCli(pg, input);
      await pg.keyboard.press('Escape');
      for (const [x, n] of [[5, 'Manometr'], [43, 'Ventil']]) {
        await pg.keyboard.press('Escape');
        await at(x, 0);
        await clickRibbonTab(pg, 'Insert');
        await clickRibbonTool(pg, /^Create Block$/i);
        const dialog = pg.locator('.modal-card');
        await dialog.getByLabel('Block Name').fill(n);
        await dialog.getByRole('button', { name: /^Create Block \(/ }).click();
        await waitRaf(pg);
      }
      assert(JSON.stringify(await names()) === '["Manometr","Ventil"]', `Preview page: expected Manometr and Ventil, got ${await names()}`);

      await recordStep('Names as typed', 'Click insert > Insert > Block Editor > Rename Block', 'Block Editor keeps the letters', async () => {
        await pg.keyboard.press('Escape');
        const depth = (await st()).undoDepth;
        await at(5, 0);
        await clickRibbonTab(pg, 'Insert');
        await clickRibbonTool(pg, /^Block Editor$/i);
        const dialog = pg.locator('.modal-card');
        const field = dialog.getByLabel('Rename Block');
        const save = pg.getByTestId('bedit-save-props-btn');
        assert(await field.inputValue() === 'Manometr', `The Block Editor must open on the selected block: ${await field.inputValue()}`);
        await field.fill('ventil');
        assert(await dialog.getByText('A block named "ventil" already exists', { exact: false }).isVisible() && await save.isDisabled(),
          'Another spelling of a taken name must be refused before saving');
        await field.fill('a*b');
        assert(await dialog.getByText('A name cannot start with *', { exact: false }).isVisible() && await save.isDisabled(),
          'An invalid name must be explained before saving');
        await field.fill('Manometr_v2');
        assert(await save.isEnabled(), 'A free name must be accepted');
        await save.click();
        await waitRaf(pg);
        const doc = await getActiveDoc(pg);
        assert(!(await st()).openModal, 'Saving must close the Block Editor');
        assert(JSON.stringify(await names()) === '["Manometr_v2","Ventil"]', `Expected "Manometr_v2" as typed, got ${await names()}`);
        assert(doc.entities.some((e) => e.type === 'insert' && e.blockName === 'Manometr_v2'), 'The insert must follow the new name');
        assert((await st()).undoDepth === depth + 1, 'The rename must be one undo step');
        await pg.keyboard.press('Control+z');
        await waitRaf(pg);
        assert(JSON.stringify(await names()) === '["Manometr","Ventil"]', 'One Undo must restore "Manometr"');
        return 'Block Editor rename keeps "Manometr_v2"; "ventil" (taken as "Ventil") and "a*b" refused before saving; one Undo';
      });
      assert(!preview.guards.telemetry.pageErrors.length && !preview.guards.telemetry.consoleErrors.length,
        `Console/page errors (Preview page): ${[...preview.guards.telemetry.pageErrors, ...preview.guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await preview.context.close();
    }
    return 'Names kept as typed in Create Block and Layer Manager; Block Editor rename and RENAME verified for blocks and layers';
  },
};
