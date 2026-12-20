export default {
  id: 'rotate_direction',
  title: 'ROTATE Reference shows the committed direction before the click',
  commands: ['ROTATE'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTool, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const move = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
      };
      const click = async () => { await page.mouse.down(); await page.mouse.up(); await waitRaf(page); };
      try {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '@100<23']) await ctx.submitCli(page, input);
        await page.keyboard.press('Escape');
        for (const input of ['ZOOM', 'W', '-150,-185', '315,190']) await ctx.submitCli(page, input);
        await waitRaf(page);
        await ctx.recordStep('Rotate Reference', 'Preview and commit', String(viewport.width), async () => {
          const original = (await getActiveDoc(page)).entities;
          const depth = (await state()).undoDepth;
          await move(original[0].p2.x / 3, original[0].p2.y / 3);
          await click();
          await clickRibbonTool(page, /^Rotate$/i);
          await move(0, 0);
          await click();
          await page.locator('.cli-opt-chip', { hasText: /Reference/i }).click();
          await page.locator('.cli-opt-chip', { hasText: /^Use line 23°$/ }).click();
          await waitRaf(page);
          assert((await state()).activeCommand?.mode === 'REF_NEW', 'Line angle must still await a target');
          await move(0, 60);
          assert((await state()).activeCommand?.mode === 'REF_NEW', 'Expected direction step');
          // Check the outer part of the ghost beyond the cursor and rubber band.
          const a = await worldToPagePoint(page, 0, 75);
          const b = await worldToPagePoint(page, 0, 99);
          const ink = await page.locator('canvas.cad-canvas-overlay').evaluate((canvas, { a, b }) => {
            const rect = canvas.getBoundingClientRect();
            const x = Math.round((a.x - rect.left) * canvas.width / rect.width);
            const y = Math.round((b.y - rect.top) * canvas.height / rect.height);
            const h = Math.round((a.y - b.y) * canvas.height / rect.height);
            const pixels = canvas.getContext('2d').getImageData(x - 2, y, 5, h).data;
            let rows = 0, guideRows = 0;
            for (let j = 0; j < h; j++) {
              let edge = false, guide = false;
              for (let i = 20 * j; i < 20 * j + 20; i += 4) {
                if (pixels[i + 3] <= 35) continue;
                if (pixels[i] < 85 && pixels[i + 1] > 170 && pixels[i + 2] > 215) edge = true;
                if (pixels[i + 1] > 165 && pixels[i + 1] - pixels[i + 2] > 45) guide = true;
              }
              if (edge) rows++;
              if (guide) guideRows++;
            }
            return { edge: rows / h, guide: guideRows / h };
          }, { a, b });
          assert(ink.edge > 0.85, 'Missing vertical ghost beyond cursor: ' + ink.edge);
          assert(ink.guide > 0.25 && ink.guide < 0.85, 'Expected visible polar dashes: ' + ink.guide);
          assert((await state()).undoDepth === depth, 'Preview created history');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(original), 'Preview edited drawing');
          await click();
          const line = (await getActiveDoc(page)).entities[0];
          assert(Math.hypot(line.p1.x, line.p1.y) < 1e-7 && Math.hypot(line.p2.x, line.p2.y - 100) < 1e-7,
            'Click differs from vertical preview');
          assert((await state()).undoDepth === depth + 1, 'Expected one edit');
          return 'Vertical preview, pivot and endpoint match';
        });
        await ctx.recordStep('Rotate Reference', 'Keyboard angle', String(viewport.width), async () => {
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          const original = (await getActiveDoc(page)).entities;
          await move(original[0].p2.x / 3, original[0].p2.y / 3);
          await click();
          await clickRibbonTool(page, /^Rotate$/i);
          await move(0, 0);
          await click();
          await page.locator('.cli-opt-chip', { hasText: /Reference/i }).click();
          const cli = page.getByTestId('cli-input');
          const hud = page.getByTestId('dyn-input-hud').locator('input').last();
          const history = page.getByTestId('cli-history-toggle');
          const focused = field => field.evaluate(el => el === document.activeElement);
          const key = async k => { await page.keyboard.press(k); await waitRaf(page); };
          await page.keyboard.type('23');
          await key('Enter');
          await key('Tab');
          assert(await focused(hud), 'Tab before pointer movement must reach angle');
          await key('Tab');
          assert(await focused(history), 'Tab must allow leaving the editor');
          await key('Shift+Tab');
          assert(await focused(cli), 'History lost keyboard access to command line');
          await move(64, 31);
          await key('Tab');
          assert(await focused(hud), 'Tab after mouse movement must reach angle');
          await key('Shift+Tab');
          assert(await focused(cli), 'Shift+Tab must return to the command line');
          await key('Tab');
          await page.keyboard.type('90');
          await waitRaf(page);
          assert(Number(await hud.inputValue()) === 90, 'Missing absolute angle');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(original), 'Draft edited geometry');
          await key('Enter');
          const line = (await getActiveDoc(page)).entities[0];
          assert(Math.hypot(line.p2.x, line.p2.y - 100) < 1e-7 && await history.getAttribute('aria-expanded') === 'false',
            'Keyboard target must be 90 degrees without opening history');
          return 'Tab, Shift+Tab, DYN and keyboard exit';
        });
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
