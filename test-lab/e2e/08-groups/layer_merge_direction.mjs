/**
 * 8.G[layer_merge_direction] — laymrg-retning-01 (K3): LAYMRG merged the picked object's layer into the current layer
 * at once, without saying which layer disappears (a tester merged the walls into the text layer). Mouse-first
 * (AGENTS.md §7, see ./README.md): noun-first asks which layer stays and says what disappears before anything
 * changes · click the layer that stays · Yes chip merges in one Undo step · verb-first click → Enter → layer chip ·
 * Esc leaves the drawing untouched · layer 0 is refused with a reason · Italian names the layer that disappears and
 * the layer that stays (the old text called the picked layer the "destination").
 *
 * Synthetic drawing: lines drawn on the command line on the layers Doors, WALLS and TEXT.
 */
import { selectLanguage } from '../select-language.mjs';

export default {
  id: 'layer_merge_direction',
  title: 'LAYMRG says which layer disappears and which stays, lets the user pick the layer that stays, one Undo (noun/verb-first, Esc, layer 0, Italian)',
  commands: ['LAYMRG'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, waitRaf, submitCli, recordStep } = ctx;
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
    const promptText = () => page.evaluate(() => (document.querySelector('[data-testid="cli-prompt"], .cli-prompt')?.textContent ?? ''));
    const layerNames = async () => (await getActiveDoc(page)).layers.map((l) => l.name);
    const layerOf = async (y) => (await getActiveDoc(page)).entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - y) < 1e-6)?.layer;
    const drawOn = async (layer, y) => {
      for (const input of ['-LAYER', 'M', layer, '']) await submitCli(page, input);
      await escAll();
      for (const input of ['LINE', `0,${y}`, `100,${y}`, '']) await submitCli(page, input);
      await escAll();
    };
    try {
      await ctx.startBlankViaRibbon(page);
      await drawOn('Doors', 0);
      await drawOn('WALLS', 40);
      await drawOn('TEXT', 80);
      for (const input of ['-LAYER', 'S', '0', '']) await submitCli(page, input);
      await escAll();
      for (const input of ['ZOOM', 'W', '-20,-20', '120,100']) await submitCli(page, input);
      await escAll();
      const setupLayers = await layerNames();
      assert(['0', 'Doors', 'WALLS', 'TEXT'].every((n) => setupLayers.includes(n)) && await layerOf(0) === 'Doors'
        && await layerOf(40) === 'WALLS' && await layerOf(80) === 'TEXT', `Setup layers: ${setupLayers}`);

      await recordStep('Layer Merge (LAYMRG)', 'Click door line > LAYMRG > click wall line > Yes chip', 'Noun-First', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await click(50, 0);
        assert((await state()).selectionIds.length === 1, 'Clicking the door line must select it');
        await submitCli(page, 'LAYMRG');
        await waitRaf(page);
        let s = await state();
        assert(s.activeCommand?.name === 'LAYMRG' && s.activeCommand.mode === 'LAYMRG_TARGET',
          `LAYMRG must ask which layer stays before it changes anything (mode ${s.activeCommand?.mode}, layers ${await layerNames()})`);
        assert((await layerNames()).includes('Doors') && s.undoDepth === depth, 'Nothing may change before the user confirms');
        assert(/Merge "Doors" into which layer\? Click an object on the layer that stays, or type its name <0>:/.test(s.activeCommand.prompt),
          `The question must name the layer that disappears and offer the current layer: ${s.activeCommand.prompt}`);
        await click(50, 40);
        s = await state();
        assert(s.activeCommand?.mode === 'LAYMRG_CONFIRM'
          && s.activeCommand.prompt.startsWith('LAYMRG: Layer "Doors" disappears and "WALLS" stays. Objects that move: 1 in the drawing.'),
        `The confirmation must say what disappears and what stays: ${s.activeCommand?.prompt}`);
        assert(/Doors/.test(await promptText()) && /WALLS/.test(await promptText()), 'The command line must show both layer names');
        assert(s.selectionIds.length === 1, 'The object that moves must be highlighted');
        await chip(/^Yes/).click();
        await waitRaf(page);
        s = await state();
        assert(!s.activeCommand && s.undoDepth === depth + 1, 'Yes must merge in one undo step');
        assert(!(await layerNames()).includes('Doors') && (await layerNames()).includes('WALLS') && await layerOf(0) === 'WALLS',
          `Doors must be gone and the door line on WALLS: ${await layerNames()} / ${await layerOf(0)}`);
        await key('Control+z');
        assert((await layerNames()).includes('Doors') && await layerOf(0) === 'Doors' && (await state()).undoDepth === depth,
          'One Undo must bring Doors and its line back');
        return 'Asked which layer stays (<0>), clicked WALLS, confirmation named both, Yes merged, one Undo restored';
      });

      await recordStep('Layer Merge (LAYMRG)', 'LAYMRG > click text line > Enter > chip "0" > Esc', 'Verb-First (0 selection) + Esc', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await submitCli(page, 'LAYMRG');
        await waitRaf(page);
        let s = await state();
        assert(s.activeCommand?.mode === 'LAYMRG_SOURCE' && /layer to merge away/.test(s.activeCommand.prompt),
          `Verb-first must ask for the layer that disappears: ${s.activeCommand?.mode} ${s.activeCommand?.prompt}`);
        await click(50, 80);
        s = await state();
        assert(/Merging away "TEXT"/.test(s.activeCommand?.prompt ?? ''), `The pick must name TEXT: ${s.activeCommand?.prompt}`);
        await key('Enter');
        s = await state();
        assert(s.activeCommand?.mode === 'LAYMRG_TARGET', 'Enter must go on to the layer that stays');
        await chip(/^0$/).click();
        await waitRaf(page);
        s = await state();
        assert(s.activeCommand?.mode === 'LAYMRG_CONFIRM' && /Layer "TEXT" disappears and "0" stays/.test(s.activeCommand.prompt),
          `The layer chip must choose 0: ${s.activeCommand?.prompt}`);
        await key('Escape');
        s = await state();
        assert(!s.activeCommand && s.undoDepth === depth && (await layerNames()).includes('TEXT') && await layerOf(80) === 'TEXT',
          'Esc must leave the drawing untouched');
        return 'Click picked TEXT, Enter, chip 0, confirmation named both, Esc changed nothing';
      });

      await recordStep('Layer Merge (LAYMRG)', 'LAYMRG > type 0', 'Layer 0 is refused with a reason', async () => {
        await escAll();
        await submitCli(page, 'LAYMRG');
        await submitCli(page, '0');
        await waitRaf(page);
        const s = await state();
        assert(s.activeCommand?.mode === 'LAYMRG_SOURCE', 'Layer 0 must not be accepted as the layer that disappears');
        const history = await page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
        assert(history.includes('Layer "0" always stays and cannot be merged away'), 'The refusal must give the reason');
        await escAll();
        return 'Layer 0 refused with a reason; the command keeps asking';
      });

      await recordStep('Layer Merge (LAYMRG)', 'Status bar language IT > click door line > LAYMRG > Enter', 'Italian names both layers', async () => {
        await escAll();
        await selectLanguage(page, 'it');
        await waitRaf(page);
        await click(50, 0);
        await submitCli(page, 'LAYMRG');
        await key('Enter');
        await page.waitForFunction(() => /sparisce/.test(document.querySelector('[data-testid="cli-prompt"]')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => {});
        const shown = await promptText();
        assert(/Il layer "Doors" sparisce e "0" resta/.test(shown) && !/destinazione/.test(shown),
          `Italian must say that Doors disappears and 0 stays: ${shown}`);
        await escAll();
        await selectLanguage(page, 'en');
        await waitRaf(page);
        return `Italian: ${shown.slice(0, 120)}`;
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
