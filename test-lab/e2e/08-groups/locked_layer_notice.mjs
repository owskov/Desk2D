// laast-lag-besked-01 (UX finde-ux-20261224-2111 K1 and K2), driven with the mouse like the tester:
// K1: MOVE on an object on a locked layer asked to "select at least 1 object" while the status bar said "1 selected".
//     Now the message names the layer, one button unlocks it (one Undo step), and a partly locked choice runs on the
//     rest with the count. The same for the Delete key, Ctrl+X, Ctrl+A and double-click.
// K2: the layer filter "E-" also showed VE- and XREF-GRANNE- layers, and "E-*" showed nothing.
// Synthetic drawing only. LOCKED_LAYER_REVIEW_DIR=<ignored folder> saves review screenshots of the note and the filter.
import path from 'node:path';

const LOCKED = 'A-RUMSNAMN';

export default {
  id: 'locked_layer_notice',
  title: 'Objects on locked layers: the edit says so, names the layer and unlocks in one click; the layer filter understands * and ?',
  commands: ['MOVE', 'ERASE', 'CUTCLIP', 'SELECTALL', 'LAYER'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, getActiveDoc, worldToPagePoint, submitCli, clickRibbonTab } = ctx;
    const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    const filterLayers = [
      'E-BELYSNING', 'E-STIK', 'E-KABEL', 'VE-KANAL', 'VE-ARMATUR', 'XREF-GRANNE-E-SKEL', 'Ø-DØRE', 'ø-vinduer', 'Å-TAG',
    ];
    const entities = [
      { id: 'kok', type: 'text', layer: LOCKED, position: { x: 20, y: 60 }, text: 'KÖK', height: 10, rotation: 0 },
      { id: 'wall', type: 'line', layer: LOCKED, p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
      { id: 'free', type: 'line', layer: 'B-VAEG', p1: { x: 0, y: -40 }, p2: { x: 200, y: -40 } },
      { id: 'free2', type: 'line', layer: 'B-VAEG', p1: { x: 0, y: -80 }, p2: { x: 200, y: -80 } },
    ];

    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const click = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const shotDir = process.env.LOCKED_LAYER_REVIEW_DIR;
    const shot = async (name) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    const bar = page.getByTestId('command-outcome-bar');
    const unlockBtn = page.getByTestId('outcome-unlock-layers-btn');
    const layerLocked = async (name) => (await getActiveDoc(page)).layers.find((l) => l.name === name)?.locked;
    const logs = async () => (await state()).lastLogs.join('\n');
    const refusal = (cmd) => `${cmd ? `${cmd}: ` : ''}The object is on the locked layer "${LOCKED}" (read-only). Unlock the layer to edit it.`;
    const expectRefusal = async (cmd, what) => {
      await bar.waitFor({ state: 'visible', timeout: 4000 });
      const text = (await bar.innerText()).replace(/\s+/g, ' ');
      assert(text.includes(`locked layer "${LOCKED}"`), `${what}: the note must name the layer, got "${text}"`);
      assert(!/select at least/i.test(text), `${what}: the note must not ask to select again: "${text}"`);
      assert((await logs()).includes(refusal(cmd)), `${what}: the history must say ${refusal(cmd)}, got ${await logs()}`);
      assert(await unlockBtn.isVisible(), `${what}: the note must have the unlock button`);
      assert((await unlockBtn.innerText()).includes(LOCKED), `${what}: the button must name the layer`);
    };
    const closeBar = async () => {
      if (await bar.isVisible().catch(() => false)) await page.getByTestId('outcome-dismiss-btn').click().catch(() => {});
      await key('Escape');
      await key('Escape');
    };

    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await ctx.startBlankViaRibbon(page);
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      const layer0 = project.document.layers[0];
      project.document.layers = [
        layer0,
        { ...layer0, name: LOCKED, locked: true },
        { ...layer0, name: 'B-VAEG', locked: false },
        ...filterLayers.map((name) => ({ ...layer0, name, locked: false })),
      ];
      project.document.entities = entities.map((e) => ({ ...base, ...e }));
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'laast-lag.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(project)) });
      await page.waitForFunction(({ tabs, count }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes('laast-lag')) && s.entityCount === count;
      }, { tabs, count: entities.length }, { timeout: 15000 });
      for (const input of ['ZOOM', 'W', '-30,-110', '230,90']) await submitCli(page, input);
      await key('Escape');

      await recordStep('Locked layer', 'Click the locked wall, Ribbon › Home › Move', 'Noun-first, all locked: names the layer', async () => {
        await click(100, 0);
        assert((await state()).selectionIds.join() === 'wall', `Clicking the wall must select it, got ${(await state()).selectionIds}`);
        await clickRibbonTab(page, 'Home');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MOVE"]').first().click();
        await waitRaf(page);
        assert((await state()).activeCommand === null, `MOVE must not ask to select again: ${JSON.stringify((await state()).activeCommand)}`);
        await expectRefusal('MOVE', 'MOVE on the locked wall');
        await shot('01-move-locked');
        return 'MOVE says the wall is on the locked layer A-RUMSNAMN and offers the unlock';
      });

      await recordStep('Locked layer', 'Click "Unlock layer", then Ctrl+Z', 'One click unlocks, one Undo locks again', async () => {
        const depth = (await state()).undoDepth;
        await unlockBtn.click();
        const unlockedMsg = `Unlocked layer "${LOCKED}" — Ctrl+Z locks it again.`;
        for (let i = 0; i < 25 && ((await layerLocked(LOCKED)) !== false || !(await logs()).includes(unlockedMsg)); i++) await waitRaf(page);
        assert((await layerLocked(LOCKED)) === false, 'The button must unlock the layer');
        assert((await state()).undoDepth === depth + 1, 'Unlocking must be one Undo step');
        assert((await logs()).includes(unlockedMsg), `The history must say the layer was unlocked: ${await logs()}`);
        assert((await state()).selectionIds.join() === 'wall', 'The wall must stay selected so MOVE can run again');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MOVE"]').first().click();
        await waitRaf(page);
        assert((await state()).activeCommand?.name === 'MOVE' && (await state()).activeCommand?.step === 0, 'After unlocking, MOVE must go straight to the base point');
        await key('Escape');
        await key('Escape');
        await key('Control+z');
        assert((await layerLocked(LOCKED)) === true, 'Ctrl+Z must lock the layer again');
        return 'Unlocked in one step, MOVE then asks for the base point; Ctrl+Z locks the layer again';
      });

      await recordStep('Locked layer', 'Click a locked and an unlocked line, press Delete', 'Some locked: runs on the rest with the count', async () => {
        await closeBar();
        await click(100, 0);
        await click(100, -40);
        assert((await state()).selectionIds.sort().join() === 'free,wall', `Both lines must be selected, got ${(await state()).selectionIds}`);
        await key('Delete');
        const ids = (await getActiveDoc(page)).entities.map((e) => e.id).sort().join();
        assert(ids === 'free2,kok,wall', `Delete must remove only the unlocked line, left ${ids}`);
        assert((await logs()).includes('ERASE: 1 object on a locked layer was skipped.'), `The history must give the count: ${await logs()}`);
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.length === entities.length, 'Ctrl+Z must bring the line back');
        return 'The unlocked line was deleted, the wall stayed, and the history says 1 object was skipped';
      });

      await recordStep('Locked layer', 'Click the locked wall, press Delete, then Ctrl+X', 'Keys on locked objects say so', async () => {
        await closeBar();
        await click(100, 0);
        await key('Delete');
        await expectRefusal('ERASE', 'Delete on the locked wall');
        assert((await getActiveDoc(page)).entities.length === entities.length, 'Delete must not remove the locked wall');
        await closeBar();
        await click(100, 0);
        await key('Control+x');
        await expectRefusal('CUTCLIP', 'Ctrl+X on the locked wall');
        assert((await getActiveDoc(page)).entities.length === entities.length, 'Ctrl+X must not remove the locked wall');
        return 'Delete and Ctrl+X name the layer and offer the unlock; nothing is removed';
      });

      await recordStep('Locked layer', 'Ribbon › Home › Move with nothing selected, click the locked wall', 'Verb-first pick names the layer', async () => {
        await closeBar();
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MOVE"]').first().click();
        await waitRaf(page);
        await click(100, 0);
        await expectRefusal('MOVE', 'Clicking the locked wall in MOVE');
        assert((await state()).activeCommand?.name === 'MOVE', 'MOVE must keep waiting for objects');
        await click(100, -40);
        await key('Enter');
        assert((await state()).activeCommand?.step === 0, 'MOVE must continue with the unlocked line');
        await key('Escape');
        await key('Escape');
        return 'The pick names the layer; MOVE goes on with the next, unlocked line';
      });

      await recordStep('Locked layer', 'Click the locked wall, drag its end point', 'No grips on a locked object, nothing moves', async () => {
        await closeBar();
        await click(100, 0);
        const before = JSON.stringify((await getActiveDoc(page)).entities.find((e) => e.id === 'wall'));
        const from = await worldToPagePoint(page, 200, 0);
        const to = await worldToPagePoint(page, 200, 60);
        await page.mouse.move(from.x, from.y);
        await waitRaf(page);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        const live = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
        assert(!live, 'A grip on the locked wall must never become live');
        await page.mouse.click(to.x, to.y);
        await waitRaf(page);
        const after = JSON.stringify((await getActiveDoc(page)).entities.find((e) => e.id === 'wall'));
        assert(after === before, 'Dragging the end of the locked wall must not change it');
        await key('Escape');
        return 'The locked wall shows no grips; dragging its end point changes nothing';
      });

      await recordStep('Locked layer', 'Ctrl+A', 'Select all says how many were skipped', async () => {
        await closeBar();
        await key('Control+a');
        assert((await state()).selectionIds.sort().join() === 'free,free2', `Ctrl+A must select the unlocked lines, got ${(await state()).selectionIds}`);
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const text = (await bar.innerText()).replace(/\s+/g, ' ');
        assert(text.includes('2 objects on locked layers were skipped'), `Ctrl+A must say 2 were skipped, got "${text}"`);
        await shot('02-ctrl-a');
        return 'Ctrl+A selects 2 and says 2 objects on locked layers were skipped';
      });

      await recordStep('Locked layer', 'Double-click the locked text KÖK', 'Double-click names the layer', async () => {
        await closeBar();
        const p = await worldToPagePoint(page, 35, 65);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.mouse.dblclick(p.x, p.y);
        await waitRaf(page);
        await expectRefusal('', 'Double-click on the locked text');
        return 'Double-click on KÖK names the layer and offers the unlock';
      });

      await recordStep('Layer filter', 'Layers panel › filter "E-", "E-*", "*KA*", "ø-"', 'Begins with, * and ? as wildcards, letter case', async () => {
        await closeBar();
        if (!(await page.getByTestId('layer-filter').isVisible().catch(() => false))) {
          await clickRibbonTab(page, 'Home');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="LAYER"]').first().click();
        }
        const filter = page.getByTestId('layer-filter');
        await filter.waitFor({ state: 'visible', timeout: 4000 });
        /** Type the filter with the keyboard and read the layer names the list shows. */
        const shown = async (text) => {
          await filter.click();
          await filter.fill('');
          await page.keyboard.type(text);
          await waitRaf(page);
          return (await page.locator('.layer-list .layer-card .layer-name').allInnerTexts()).map((s) => s.trim());
        };
        const expect = async (text, want) => {
          const got = await shown(text);
          assert(got.join('|') === want.join('|'), `Filter "${text}" must show ${want.join(', ')}, got ${got.join(', ')}`);
        };
        await expect('E-', ['E-BELYSNING', 'E-STIK', 'E-KABEL']);
        await shot('03-filter-e');
        await expect('E-*', ['E-BELYSNING', 'E-STIK', 'E-KABEL']);
        await expect('e-st?k', ['E-STIK']);
        await expect('*KA*', ['E-KABEL', 'VE-KANAL']);
        await expect('ø-', ['Ø-DØRE', 'ø-vinduer']);
        await expect('å-*', ['Å-TAG']);
        await expect('granne', ['XREF-GRANNE-E-SKEL']);
        await filter.fill('');
        return '"E-" and "E-*" show 3 rows (not VE- or XREF-), * and ? work, æøå and letter case work';
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
