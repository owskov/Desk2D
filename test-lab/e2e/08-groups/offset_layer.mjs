// offset-lag-01: real-browser L3 verification for OFFSET default source layer,
// remembering Current layer across reloads, visible prompt choice before clicking,
// locked source layer refusal, off-layer visibility warning, and localized UI (DA/DE).
import { waitForDesk2dReady } from '../../harness/browser.mjs';
import { selectLanguage } from '../select-language.mjs';

export default {
  id: 'offset_layer',
  title: 'OFFSET defaults to source layer, remembers Current layer across restart, shows choice before click, and guards locked/off layers',
  commands: ['OFFSET'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const promptEl = page.getByTestId('cli-prompt');

    const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    const openLayeredDrawing = async (name, currentLayer = 'ACTIVE') => {
      await ctx.startBlankViaRibbon(page);
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      const l0 = project.document.layers[0];
      project.document.layers = [
        l0,
        { ...l0, name: 'WALLS', color: '#ff3b30', locked: false, visible: true, frozen: false },
        { ...l0, name: 'ACTIVE', color: '#3b82f6', locked: false, visible: true, frozen: false },
        { ...l0, name: 'LOCKED_SRC', color: '#4ade80', locked: true, visible: true, frozen: false },
        { ...l0, name: 'OFF_CUR', color: '#e879f9', locked: false, visible: false, frozen: false },
      ];
      project.document.currentLayer = currentLayer;
      project.document.entities = [
        { ...base, id: 'wall_line', type: 'line', layer: 'WALLS', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...base, id: 'locked_line', type: 'line', layer: 'LOCKED_SRC', p1: { x: 0, y: 60 }, p2: { x: 100, y: 60 } },
      ];
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(JSON.stringify(project)),
      });
      await page.waitForFunction(({ tabs, stem }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(stem)) && s.entityCount === 2;
      }, { tabs, stem: name.replace(/\.[^.]+$/, '') }, { timeout: 15000 });
      for (const input of ['ZOOM', 'W', '-30,-40', '130,100']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };

    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };

    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }

      // 1. Ribbon OFFSET defaults to Source layer, shows Layer: Source before clicking, places copy on WALLS
      await recordStep(
        'Ribbon OFFSET defaults to Source layer',
        'Home > Offset -> type 10 -> click WALLS line -> click above -> Ctrl+Z',
        'Prompt shows Layer: Source, Source chip pressed, copy lands on WALLS, 1 Undo removes it',
        async () => {
          await openLayeredDrawing('offset-source-default.f2d', 'ACTIVE');
          const d0 = (await summary()).undoDepth;
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="OFFSET"]').first().click();
          await waitRaf(page);
          const promptText = await promptEl.textContent();
          assert(promptText.includes('Layer: Source'), `Initial prompt must show Layer: Source, got "${promptText}"`);
          const srcChip = page.locator('.cli-opt-chip', { hasText: 'Source layer' });
          assert((await srcChip.getAttribute('aria-pressed')) === 'true', 'Source layer chip must be pressed by default');

          await submitCli(page, '10');
          assert((await promptEl.textContent()).includes('Layer: Source'), 'Prompt after distance must keep Layer: Source');
          await clickWorld(50, 0);
          await clickWorld(50, 20);
          const docAfter = await getActiveDoc(page);
          assert(docAfter.entities.length === 3, `Expected 3 entities after offset, got ${docAfter.entities.length}`);
          assert(docAfter.entities[2].layer === 'WALLS', `Offset copy must land on source layer WALLS, got ${docAfter.entities[2].layer}`);
          assert((await summary()).undoDepth === d0 + 1, 'Offset must push 1 Undo step');

          await page.keyboard.press('Escape');
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === 2, 'Ctrl+Z must undo the offset copy');
          return 'Ribbon OFFSET defaulted to Source (WALLS) and undid cleanly';
        },
      );

      // 2. Switching to Current layer via chip persists across page reload (restart)
      await recordStep(
        'Current layer choice persists across restart',
        'Start OFFSET -> click Current layer chip -> offset -> reload page -> start OFFSET again',
        'After reload, OFFSET starts with Layer: Current and places copy on ACTIVE',
        async () => {
          await submitCli(page, 'OFFSET');
          await page.locator('.cli-opt-chip', { hasText: 'Current layer' }).click();
          await waitRaf(page);
          assert((await promptEl.textContent()).includes('Layer: Current'), 'Prompt must switch to Layer: Current');
          await submitCli(page, '10');
          await clickWorld(50, 0);
          await clickWorld(50, 20);
          let doc = await getActiveDoc(page);
          assert(doc.entities.length === 3 && doc.entities[2].layer === 'ACTIVE', `Expected copy on ACTIVE, got ${doc.entities[2]?.layer}`);

          // Reload page to simulate app restart (drawing has unsaved offset, so allow beforeunload)
          guards.setNextNativeDialogDecision('accept');
          try {
            await page.reload({ waitUntil: 'load' });
          } finally {
            guards.setNextNativeDialogDecision(null);
          }
          await waitForDesk2dReady(page, { requireTestHooks: true });
          const setupAgain = page.locator('.quick-setup');
          if (await setupAgain.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
            await setupAgain.locator('.btn-secondary').click();
            await setupAgain.waitFor({ state: 'detached', timeout: 4000 });
          }

          await openLayeredDrawing('offset-after-reload.f2d', 'ACTIVE');
          await submitCli(page, 'O');
          const afterReloadPrompt = await promptEl.textContent();
          assert(afterReloadPrompt.includes('Layer: Current'), `Reloaded OFFSET must remember Layer: Current, got "${afterReloadPrompt}"`);
          const curChip = page.locator('.cli-opt-chip', { hasText: 'Current layer' });
          assert((await curChip.getAttribute('aria-pressed')) === 'true', 'Current layer chip must be pressed after reload');
          await submitCli(page, '10');
          await clickWorld(50, 0);
          await clickWorld(50, 20);
          doc = await getActiveDoc(page);
          assert(doc.entities.length === 3 && doc.entities[2].layer === 'ACTIVE', `Reloaded OFFSET must copy to ACTIVE, got ${doc.entities[2]?.layer}`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Current layer choice persisted across full page reload';
        },
      );

      // 3. Locked source layer refused without unlocking; off current layer warns clearly without turning it on
      await recordStep(
        'Locked source refused and off target warns clearly',
        'OFFSET on LOCKED_SRC line (refused) and OFFSET in Current mode onto OFF_CUR layer (warned)',
        'Locked layer stays locked with Unlock bar; OFF_CUR stays hidden with visible warning',
        async () => {
          await openLayeredDrawing('offset-guards.f2d', 'OFF_CUR');
          // Locked source refusal
          await submitCli(page, 'OFFSET');
          await submitCli(page, '10');
          await clickWorld(50, 60);
          const bar = page.getByTestId('command-outcome-bar');
          await bar.waitFor({ state: 'visible', timeout: 4000 });
          assert((await bar.innerText()).includes('LOCKED_SRC'), 'Outcome bar must name locked layer LOCKED_SRC');
          assert((await getActiveDoc(page)).layers.find((l) => l.name === 'LOCKED_SRC')?.locked === true, 'LOCKED_SRC must stay locked');
          assert((await getActiveDoc(page)).entities.length === 2, 'No copy may be created from locked layer');

          // Off current layer (mode is still Current from previous step)
          await clickWorld(50, 0);
          await clickWorld(50, 20);
          const doc = await getActiveDoc(page);
          assert(doc.entities.length === 3 && doc.entities[2].layer === 'OFF_CUR', 'Copy must still land on OFF_CUR without changing layer');
          assert(doc.layers.find((l) => l.name === 'OFF_CUR')?.visible === false, 'OFF_CUR must stay turned off');
          await bar.waitFor({ state: 'visible', timeout: 4000 });
          const warnText = await bar.innerText();
          assert(warnText.includes('OFF_CUR') && /not visible|off or frozen/i.test(warnText), `Warning must explain OFF_CUR is not visible, got "${warnText}"`);

          // Reset preference back to Source and verify localized labels in DA & DE
          await page.locator('.cli-opt-chip', { hasText: 'Source layer' }).click();
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Locked layer refused and off layer warned cleanly';
        },
      );

      // 4. Localized prompts & option chips in Danish and German
      await recordStep(
        'Localized OFFSET prompt and chips (DA & DE)',
        'Switch to Danish and German, start OFFSET',
        'Prompt shows Lag: Kildelag / Layer: Quelllayer and localized chips',
        async () => {
          await selectLanguage(page, 'da');
          await submitCli(page, 'OFFSET');
          const daPrompt = await promptEl.textContent();
          assert(daPrompt.includes('Kildelag'), `DA prompt must show Kildelag, got "${daPrompt}"`);
          assert(await page.locator('.cli-opt-chip', { hasText: 'Kildelag' }).isVisible(), 'DA Kildelag chip must be visible');
          await page.keyboard.press('Escape');
          await waitRaf(page);

          await selectLanguage(page, 'de');
          await submitCli(page, 'OFFSET');
          const dePrompt = await promptEl.textContent();
          assert(dePrompt.includes('Quelllayer'), `DE prompt must show Quelllayer, got "${dePrompt}"`);
          assert(await page.locator('.cli-opt-chip', { hasText: 'Quelllayer' }).isVisible(), 'DE Quelllayer chip must be visible');
          await page.locator('.cli-opt-chip', { hasText: 'Aktueller Layer' }).click();
          await page.keyboard.press('Escape');
          await waitRaf(page);

          for (const width of [1280, 1366, 1920]) {
            await page.setViewportSize({ width, height: 800 });
            await waitRaf(page);
            const viewport = page.getByTestId('cad-viewport');
            const before = await viewport.boundingBox();
            await page.locator('.cad-ribbon-strip [data-ribbon-cmd="OFFSET"]').first().click();
            await waitRaf(page);
            const after = await viewport.boundingBox();
            assert(after.height === before.height, `DE OFFSET at ${width}: canvas changed from ${before.height} to ${after.height}`);
            const choices = page.locator('.cli-opt-chip');
            assert(await choices.count() === 6, 'All distance and layer choices must remain available');
            assert(await choices.evaluateAll(buttons => buttons.every(b => {
              const rect = b.getBoundingClientRect();
              return rect.width && rect.left >= 0 && rect.right <= innerWidth && b.scrollWidth <= b.clientWidth;
            })), 'OFFSET choices must fit without scrolling');
            await page.keyboard.press('Escape');
            await waitRaf(page);
          }

          await selectLanguage(page, 'en');
          return 'DA (Kildelag) and DE (Quelllayer) prompts and chips verified';
        },
      );

      assert(
        !guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
