/**
 * 8.G[layer_delete_ask] — slet-lag-spoerg-01 (K1, K2). × in the Layers panel deleted a layer with objects at once and
 * moved them to layer 0, so text from a layer that was off showed up on 0 and went into the file. An off layer looked
 * almost like an on layer (grey instead of orange sun, about 10 px).
 *
 * Mouse-first (AGENTS.md §7, see ./README.md):
 *   · the off, frozen and locked layers show by shape (struck-through sun, framed buttons, dashed card, italic name),
 *     in dark and light theme, and the cards keep their height
 *   · × on a layer with objects asks: count, "off, so hidden now", Cancel has the focus; Esc and Cancel change nothing
 *   · Move: chooses WALLS, says hidden objects become visible there, moves, deletes the layer; one Ctrl+Z restores
 *   · Delete layer and objects: both gone; one Ctrl+Z restores, the layer is still off
 *   · × on an empty layer deletes it at once as before
 *   · LAYDEL on the command line asks the same with chips: Cancel keeps everything, Delete deletes, one Ctrl+Z
 *
 * Synthetic drawing: lines drawn on the command line on the layers OLD (turned off) and WALLS.
 */

export default {
  id: 'layer_delete_ask',
  title: 'Deleting a layer with objects asks Move / Delete / Cancel, says hidden and locked, one Undo; off, frozen and locked layers show by shape',
  commands: ['LAYER', 'LAYDEL'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, waitRaf, submitCli, recordStep, clickRibbonTab, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const escAll = async () => { await key('Escape'); await key('Escape'); };
    const layers = async () => (await getActiveDoc(page)).layers;
    const layerOf = async (y) => (await getActiveDoc(page)).entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - y) < 1e-6)?.layer;
    const history = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const panel = page.getByTestId('layer-manager');
    const card = (name) => panel.locator('.layer-card').filter({ has: page.locator('.layer-name', { hasText: new RegExp(`^${name}$`) }) });
    const dialog = page.getByTestId('layer-delete-dialog');
    const chip = (re) => page.locator('.cli-opt-chip', { hasText: re }).first();
    const drawOn = async (layer, y) => {
      for (const input of ['-LAYER', 'M', layer, '']) await submitCli(page, input);
      await escAll();
      for (const input of ['LINE', `0,${y}`, `100,${y}`, '']) await submitCli(page, input);
      await escAll();
    };
    const openPanel = async () => {
      if (!(await panel.isVisible().catch(() => false))) {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Layers?$/i);
      }
      await panel.waitFor({ timeout: 5000 });
    };
    const setTheme = async (theme) => {
      for (let i = 0; i < 2; i++) {
        if ((await page.evaluate(() => document.querySelector('[data-theme]')?.getAttribute('data-theme'))) === theme) return;
        await page.locator('button[title="Toggle Dark/Light Canvas Theme"]').first().click();
        await waitRaf(page);
      }
      assert((await page.evaluate(() => document.querySelector('[data-theme]')?.getAttribute('data-theme'))) === theme, `Theme must be ${theme}`);
    };
    const look = (name) => card(name).evaluate((el) => {
      const sun = el.querySelector('.ltog.off, .ltog.on');
      const strike = sun ? getComputedStyle(sun, '::after') : null;
      const [, freeze, lock] = Array.from(el.querySelectorAll('.layer-toggles .ltog'));
      const nameEl = el.querySelector('.layer-name');
      return {
        off: sun?.classList.contains('off') ?? false,
        strike: Boolean(strike && strike.content !== 'none' && strike.content !== 'normal' && parseFloat(strike.width) > 4),
        card: getComputedStyle(el).borderTopStyle,
        italic: getComputedStyle(nameEl).fontStyle,
        freezeFrame: getComputedStyle(freeze).borderTopColor !== 'rgba(0, 0, 0, 0)',
        lockFrame: getComputedStyle(lock).borderTopColor !== 'rgba(0, 0, 0, 0)',
        height: Math.round(el.getBoundingClientRect().height),
      };
    });
    try {
      await ctx.startBlankViaRibbon(page);
      await drawOn('OLD', 0);
      await drawOn('WALLS', 40);
      await drawOn('ICE', 80);
      for (const input of ['-LAYER', 'S', '0', 'OFF', 'OLD', 'F', 'ICE', 'LO', 'ICE', '']) await submitCli(page, input);
      await escAll();
      for (const input of ['ZOOM', 'W', '-20,-20', '120,100']) await submitCli(page, input);
      await escAll();
      const setup = await layers();
      assert(setup.find((l) => l.name === 'OLD')?.visible === false && setup.find((l) => l.name === 'ICE')?.frozen === true
        && setup.find((l) => l.name === 'ICE')?.locked === true && await layerOf(0) === 'OLD',
      `Setup: ${JSON.stringify(setup.map((l) => [l.name, l.visible, l.frozen, l.locked]))}`);
      await openPanel();

      await recordStep('Layers panel', 'Home > Layers: off OLD, frozen+locked ICE, on WALLS', 'Shape, not only colour (dark + light)', async () => {
        const seen = [];
        for (const theme of ['dark', 'light']) {
          await setTheme(theme);
          await openPanel();
          const old = await look('OLD');
          const ice = await look('ICE');
          const walls = await look('WALLS');
          assert(old.off && old.strike && old.card === 'dashed' && old.italic === 'italic',
            `${theme}: an off layer must have a struck-through sun, a dashed card and an italic name: ${JSON.stringify(old)}`);
          assert(ice.freezeFrame && ice.lockFrame && ice.card === 'dashed' && ice.italic === 'italic',
            `${theme}: a frozen and locked layer must have framed buttons, a dashed card and an italic name: ${JSON.stringify(ice)}`);
          assert(!walls.off && !walls.strike && walls.card === 'solid' && walls.italic === 'normal' && !walls.freezeFrame && !walls.lockFrame,
            `${theme}: an on layer must look plain: ${JSON.stringify(walls)}`);
          assert(old.height === walls.height && ice.height === walls.height, `${theme}: the cards must keep one height: ${old.height}/${ice.height}/${walls.height}`);
          seen.push(`${theme} ${walls.height}px`);
        }
        await setTheme('dark');
        return `OLD struck sun + dashed + italic, ICE framed ❄ and 🔒, WALLS plain; same card height (${seen.join(', ')})`;
      });

      await recordStep('Delete Layer (×)', 'Layers > × on OLD > Esc, then × > Cancel', 'Asks first, names count and hidden; Esc/Cancel keep all', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await openPanel();
        await card('OLD').locator('.ltog.danger').click();
        await dialog.waitFor({ timeout: 3000 });
        const text = await dialog.innerText();
        assert(/Delete layer "OLD"\?/.test(text) && /The layer has 1 object\./.test(text) && /The layer is off, so its objects are hidden now\./.test(text),
          `The question must name the layer, the count and that the objects are hidden: ${text}`);
        assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) === 'layer-delete-cancel', 'Cancel must have the focus');
        assert((await layers()).some((l) => l.name === 'OLD') && (await state()).undoDepth === depth, 'Nothing may change before the user chooses');
        await key('Escape');
        assert(!(await dialog.isVisible().catch(() => false)), 'Esc must close the question');
        await card('OLD').locator('.ltog.danger').click();
        await dialog.waitFor({ timeout: 3000 });
        await page.getByTestId('layer-delete-cancel').click();
        await waitRaf(page);
        assert((await layers()).some((l) => l.name === 'OLD') && await layerOf(0) === 'OLD' && (await state()).undoDepth === depth,
          'Cancel must keep the layer and its line');
        return 'Question named OLD, 1 object, off so hidden; Cancel focused; Esc and Cancel changed nothing';
      });

      await recordStep('Delete Layer (×)', 'Layers > × on OLD > layer WALLS > Move and delete layer > Ctrl+Z', 'Move, with a visible warning; one Undo', async () => {
        const depth = (await state()).undoDepth;
        await card('OLD').locator('.ltog.danger').click();
        await dialog.waitFor({ timeout: 3000 });
        await page.getByTestId('layer-delete-target').selectOption('WALLS');
        const note = await page.getByTestId('layer-delete-note').innerText();
        assert(/Hidden objects become visible on "WALLS"\./.test(note), `Moving to an on layer must say the objects become visible: ${note}`);
        await page.getByTestId('layer-delete-move').click();
        await waitRaf(page);
        assert(!(await layers()).some((l) => l.name === 'OLD') && await layerOf(0) === 'WALLS' && (await state()).undoDepth === depth + 1,
          `OLD must be gone and its line on WALLS in one step: ${await layerOf(0)}`);
        assert(/Moved 1 object to "WALLS" and deleted layer "OLD"\./.test(await history())
          && /The objects were hidden\. They are visible now on "WALLS"\./.test(await history()), 'The history must say what moved and that it is visible now');
        await key('Control+z');
        const back = (await layers()).find((l) => l.name === 'OLD');
        assert(back && back.visible === false && await layerOf(0) === 'OLD' && (await state()).undoDepth === depth,
          'One Ctrl+Z must bring OLD back, still off, with its line');
        return 'Chose WALLS, warning shown, moved + deleted in one step, Ctrl+Z restored OLD (still off)';
      });

      await recordStep('Delete Layer (×)', 'Layers > × on OLD > Delete layer and objects > Ctrl+Z', 'Delete with content; one Undo', async () => {
        const depth = (await state()).undoDepth;
        await openPanel();
        await card('OLD').locator('.ltog.danger').click();
        await dialog.waitFor({ timeout: 3000 });
        await page.getByTestId('layer-delete-confirm').click();
        await waitRaf(page);
        assert(!(await layers()).some((l) => l.name === 'OLD') && await layerOf(0) === undefined && (await state()).undoDepth === depth + 1,
          'The layer and its line must be gone in one step, and nothing may appear on layer 0');
        await key('Control+z');
        assert((await layers()).find((l) => l.name === 'OLD')?.visible === false && await layerOf(0) === 'OLD', 'Ctrl+Z must restore both, still off');
        return 'Deleted OLD and its line (nothing on 0), Ctrl+Z restored both';
      });

      await recordStep('Delete Layer (×)', 'Layers > + Add EMPTY > × on EMPTY', 'Empty layer: no question, as before', async () => {
        await openPanel();
        await page.getByTestId('layer-add-input').fill('EMPTY');
        await page.getByTestId('layer-add-btn').click();
        await waitRaf(page);
        assert((await layers()).some((l) => l.name === 'EMPTY'), 'EMPTY must be added');
        for (const input of ['-LAYER', 'S', '0', '']) await submitCli(page, input);
        await escAll();
        await card('EMPTY').locator('.ltog.danger').click();
        await waitRaf(page);
        assert(!(await dialog.isVisible().catch(() => false)) && !(await layers()).some((l) => l.name === 'EMPTY'), 'An empty layer is deleted at once');
        return 'EMPTY deleted without a question';
      });

      await recordStep('Layer Delete (LAYDEL)', 'Click WALLS line > LAYDEL > Cancel chip, then LAYDEL > Delete chip > Ctrl+Z', 'Command line asks the same', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        const p = await worldToPagePoint(page, 50, 40);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        assert((await state()).selectionIds.length === 1, 'Clicking the WALLS line must select it');
        await submitCli(page, 'LAYDEL');
        let s = await state();
        assert(s.activeCommand?.mode === 'LAYDEL_CHOICE' && /\[Delete\/Move\/Cancel\] <Cancel>:/.test(s.activeCommand.prompt),
          `LAYDEL must ask: ${s.activeCommand?.prompt}`);
        assert(/Layer "WALLS" has 1 object/.test(await history()), 'LAYDEL must say how many objects');
        await chip(/^Cancel/).click();
        await waitRaf(page);
        s = await state();
        assert(!s.activeCommand && (await layers()).some((l) => l.name === 'WALLS') && s.undoDepth === depth, 'Cancel must keep WALLS');
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        await submitCli(page, 'LAYDEL');
        await chip(/^Delete/).click();
        await waitRaf(page);
        s = await state();
        assert(!s.activeCommand && !(await layers()).some((l) => l.name === 'WALLS') && await layerOf(40) === undefined && s.undoDepth === depth + 1,
          'Delete must remove WALLS and its line in one step');
        await key('Control+z');
        assert((await layers()).some((l) => l.name === 'WALLS') && await layerOf(40) === 'WALLS', 'Ctrl+Z must restore WALLS');
        return 'LAYDEL said 1 object and asked; Cancel kept WALLS; Delete removed it; Ctrl+Z restored';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
