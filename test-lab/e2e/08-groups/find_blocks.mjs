/**
 * 8.G[find_blocks] — Insert › Find Blocks (FINDBLOCKS, standard since core-find-scripts-01), mouse-first (AGENTS.md §7, see ./README.md):
 * Ribbon reachable · verb-first (empty Enter stays in the pick step, picks by click) · noun-first (window
 * selection, then the Ribbon) · visible outcome (copies highlighted, outcome bar, inserts selected, no modal) ·
 * Tolerance chip round trip · actionable 0-found message · Esc leaves the drawing untouched · one Undo / Redo.
 *
 * Synthetic drawing: an asymmetric L-part (outline, hole, slot) plus a copy turned 90°, a copy turned 17° and a
 * mirrored copy that must not count.
 */

const SEED = {
  outline: [[0, 0], [30, 0], [30, 10], [10, 10], [10, 20], [0, 20]],
  hole: { c: [5, 5], r: 2 },
  slot: [[15, 3], [25, 3]],
};

function placed(map) {
  const f = ([x, y]) => map(x, y).map((v) => v.toFixed(6)).join(',');
  return [
    ['PLINE', ...SEED.outline.map(f), 'C'],
    ['CIRCLE', f(SEED.hole.c), String(SEED.hole.r)],
    ['LINE', f(SEED.slot[0]), f(SEED.slot[1]), ''],
  ];
}

const turned = (deg, dx, dy) => {
  const a = (deg * Math.PI) / 180;
  return (x, y) => [Math.cos(a) * x - Math.sin(a) * y + dx, Math.sin(a) * x + Math.cos(a) * y + dy];
};

export default {
  id: 'find_blocks',
  title: 'Find Blocks: repeated loose geometry becomes inserts of one block (verb/noun-first, 0 found, Esc, Undo)',
  commands: ['FINDBLOCKS'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli, recordStep } = ctx;
    const verified = [];
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      // Standard tool: the whole workflow runs with Preview off, as a new user has it.
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const at = (x, y) => worldToPagePoint(page, x, y);
      const click = async (x, y) => {
        const p = await at(x, y);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const windowSelect = async (x1, y1, x2, y2) => {
        const a = await at(x1, y1);
        const b = await at(x2, y2);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 8 });
        await page.mouse.up();
        await waitRaf(page);
      };
      const findBlocksButton = async () => {
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Find Blocks$/i);
      };
      const outcomeText = async () => {
        const bar = page.getByTestId('command-outcome-bar');
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        return bar.innerText();
      };
      const chip = (re) => page.locator('.cli-opt-chip', { hasText: re }).first();
      const w = String(viewport.width);
      try {
        await ctx.startBlankViaRibbon(page);
        const copies = [placed((x, y) => [x, y]), placed(turned(90, 100, 0)), placed(turned(17, 200, 50)), placed((x, y) => [30 - x, y + 100])];
        for (const part of copies) {
          for (const cmd of part) {
            for (const input of cmd) await submitCli(page, input);
            await key('Escape');
          }
        }
        for (const input of ['ZOOM', 'W', '-15,-15', '245,135']) await submitCli(page, input);
        await key('Escape');
        const original = (await getActiveDoc(page)).entities;
        assert(original.length === 12, `Expected 12 source objects, got ${original.length}`);
        const depth = (await state()).undoDepth;
        const unchanged = async (why) => {
          const s = await state();
          const doc = await getActiveDoc(page);
          assert(s.undoDepth === depth, `${why}: unexpected undo step`);
          assert(JSON.stringify(doc.entities) === JSON.stringify(original) && !doc.blocks.Block_1, `${why}: drawing changed`);
        };

        await recordStep('Find Blocks', 'Ribbon > Insert > Find Blocks', `Verb-First (0 selection) ${w}`, async () => {
          await findBlocksButton();
          let s = await state();
          assert(s.activeCommand?.name === 'FINDBLOCKS' && s.activeCommand.mode === 'SELECT', 'Find Blocks must ask for objects');
          assert(/one copy of the repeated geometry/i.test(await page.getByTestId('cli-prompt').innerText()), 'Missing pick prompt');
          assert(!s.openModal, 'Verb-first must not open a modal');
          await key('Enter');
          s = await state();
          assert(s.activeCommand?.mode === 'SELECT', 'Empty Enter must stay in the pick step');
          await unchanged('Empty Enter');
          await click(20, 0);
          await click(7, 5);
          await click(20, 3);
          await key('Enter');
          s = await state();
          assert(s.activeCommand?.mode === 'FINDBLOCKS_NAME', `Expected the name step, got ${s.activeCommand?.mode}`);
          assert(s.selectionIds.length === 9, `Seed + 2 copies (9 objects) must be highlighted, got ${s.selectionIds.length}`);
          const prompt = await page.getByTestId('cli-prompt').innerText();
          assert(/Copies found: 2/.test(prompt) && /Block_1/.test(prompt), `Name prompt must show the count: ${prompt}`);
          assert(await chip(/^Create Block$/i).isVisible() && await chip(/^Tolerance$/i).isVisible(), 'Missing option chips');
          await key('Escape');
          s = await state();
          assert(!s.activeCommand, 'Esc must end Find Blocks');
          await unchanged('Esc in the name step');
          return 'Ribbon start, empty Enter, click picks, 2 copies highlighted, Esc without change';
        });

        await recordStep('Find Blocks', 'Window selection, then Ribbon > Insert > Find Blocks', `Noun-First ${w}`, async () => {
          await key('Escape');
          await windowSelect(-3, -3, 33, 23);
          let s = await state();
          assert(s.selectionIds.length === 3, `Window must select the seed (3), got ${s.selectionIds.length}`);
          await findBlocksButton();
          s = await state();
          assert(s.activeCommand?.mode === 'FINDBLOCKS_NAME', 'Noun-first must search right away');
          await chip(/^Tolerance$/i).click();
          await waitRaf(page);
          s = await state();
          assert(s.activeCommand?.mode === 'FINDBLOCKS_TOL' && /tolerance/i.test(s.activeCommand.prompt), 'Tolerance chip must ask for a value');
          await key('Enter');
          s = await state();
          assert(s.activeCommand?.mode === 'FINDBLOCKS_NAME', 'Enter keeps the tolerance and returns to the name step');
          await unchanged('Tolerance round trip');
          await chip(/^Create Block$/i).click();
          await waitRaf(page);
          s = await state();
          const doc = await getActiveDoc(page);
          const inserts = doc.entities.filter((e) => e.type === 'insert');
          assert(!s.activeCommand && !s.openModal, 'Commit must end the command without a modal');
          assert(s.undoDepth === depth + 1, 'Commit must be one undo step');
          assert(inserts.length === 3 && inserts.every((e) => e.blockName === 'Block_1'), 'Expected 3 inserts of Block_1');
          assert(doc.blocks.Block_1?.entities.length === 3, 'Block_1 must hold the 3 seed objects');
          assert(doc.entities.length === 3 + 3, 'The mirrored copy (3 objects) must stay loose');
          const deg = inserts.map((e) => (((e.rotation ?? 0) * 180) / Math.PI + 360) % 360).sort((a, b) => a - b);
          assert(Math.abs(deg[0]) < 1e-6 && Math.abs(deg[1] - 17) < 1e-4 && Math.abs(deg[2] - 90) < 1e-6, `Insert angles must be 0/17/90°: ${deg}`);
          assert(JSON.stringify([...s.selectionIds].sort()) === JSON.stringify(inserts.map((e) => e.id).sort()), 'The new inserts must stay selected');
          const text = await outcomeText();
          assert(/Block_1/.test(text) && /copies found: 2/i.test(text) && /inserts: 3/i.test(text), `Outcome bar: ${text}`);
          const after = JSON.stringify(doc.entities);
          await key('Control+z');
          await unchanged('One Undo');
          await key('Control+y');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === after, 'Redo must restore the inserts');
          await key('Control+z');
          await unchanged('Second Undo');

          // User Test r1: Space in a typed block name must stay part of the name, not act as Enter.
          await key('Escape');
          await windowSelect(-3, -3, 33, 23);
          await findBlocksButton();
          await page.keyboard.type('Part A');
          await waitRaf(page);
          assert((await state()).activeCommand?.mode === 'FINDBLOCKS_NAME', 'Space must not end the name step');
          await key('Enter');
          const named = await getActiveDoc(page);
          assert(named.blocks['Part A']?.entities.length === 3 && !named.blocks.Part, `Typed name with a space: ${Object.keys(named.blocks)}`);
          assert(named.entities.filter((e) => e.type === 'insert' && e.blockName === 'Part A').length === 3, 'Expected 3 inserts of "Part A"');
          await key('Control+z');
          await unchanged('Undo after typed name');
          return 'Window pick, Tolerance chip, Create Block chip: 3 inserts, mirrored copy kept, outcome bar, one Undo/Redo; typed name with a space';
        });

        await recordStep('Find Blocks', 'Mirrored copy only', `Actionable 0 found ${w}`, async () => {
          await key('Escape');
          await key('Escape');
          await windowSelect(-3, 97, 33, 123);
          let s = await state();
          assert(s.selectionIds.length === 3, `Window must select the mirrored copy (3), got ${s.selectionIds.length}`);
          await findBlocksButton();
          const text = await outcomeText();
          assert(/No other exact copies found/i.test(text) && /mirrored copies do not count/i.test(text) && /larger tolerance/i.test(text),
            `0 found needs an actionable message: ${text}`);
          s = await state();
          assert(s.activeCommand?.mode === 'FINDBLOCKS_TOL' && /larger tolerance/i.test(s.activeCommand.prompt), 'Remedy: offer a larger tolerance');
          assert(!s.openModal, '0 found must not open a modal');
          await key('Escape');
          s = await state();
          assert(!s.activeCommand, 'Esc must end Find Blocks');
          await unchanged('Esc after 0 found');
          return 'Mirrored copy: actionable 0-found message, tolerance prompt, Esc without change';
        });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
        verified.push(w);
      } finally {
        await context.close();
      }
    }
    return `Find Blocks verified at ${verified.join(' and ')} px`;
  },
};
