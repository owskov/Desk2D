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
        await ctx.recordStep('Rotate Reference', 'Two points', String(viewport.width), async () => {
          const initial = await getActiveDoc(page);
          const depth = (await state()).undoDepth;
          await page.keyboard.press('Escape');
          await move(0, 35);
          await click();
          await clickRibbonTool(page, /^Rotate$/i);
          await move(0, 0);
          await click();
          await page.locator('.cli-opt-chip', { hasText: /Reference/i }).click();
          // Measure downwards, starting away from the rotation pivot.
          await move(0, 100);
          await click();
          await click();
          assert((await state()).activeCommand?.mode === 'REF_SECOND', 'Repeated point defined a direction');
          assert(!await page.getByTestId('cli-input').getAttribute('placeholder'), 'Unexpected coordinate hint');
          await move(0, 0);
          await click();
          assert((await state()).activeCommand?.mode === 'REF_NEW' && (await state()).undoDepth === depth,
            'Measuring the reference must still await a target');
          const target = page.getByTestId('dyn-input-hud').locator('input').last();
          assert(await target.inputValue() === '', 'The pivot alone cannot define a target direction');
          await move(60, 0);
          await click();
          const line = (await getActiveDoc(page)).entities[0];
          assert(Math.hypot(line.p1.x, line.p1.y, line.p2.x + 100, line.p2.y) < 1e-7,
            'The directed reference must rotate about the original pivot');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          const restored = await getActiveDoc(page);
          assert(JSON.stringify(restored.entities) === JSON.stringify(initial.entities) &&
            JSON.stringify(restored.camera) === JSON.stringify(initial.camera), 'Undo must restore the original in place');
          return 'Directed measurement, repeated point, pivot and undo';
        });
        for (const dyn of [true, false]) {
          await ctx.recordStep('Rotate Reference', 'Copy 90° to 120°, DYN ' + dyn, String(viewport.width), async () => {
            const key = async k => { await page.keyboard.press(k); await waitRaf(page); };
            if ((await getActiveDoc(page)).settings.dynInput !== dyn) {
              await page.locator('button.st-btn[title*="Dynamic Input"]').click();
              await waitRaf(page);
            }
            const initial = await getActiveDoc(page);
            assert(initial.settings.dynInput === dyn && initial.settings.polar, 'Expected requested DYN and polar tracking');
            const depth = (await state()).undoDepth;
            const tip = { x: -50, y: Math.sqrt(7500) };
            const unchanged = async () => {
              const doc = await getActiveDoc(page);
              assert(JSON.stringify(doc.entities) === JSON.stringify(initial.entities) &&
                JSON.stringify(doc.camera) === JSON.stringify(initial.camera) &&
                (await state()).undoDepth === depth, 'Original, history or view changed');
            };
            for (const finish of ['Escape', 'Enter']) {
              await key('Escape');
              await move(0, 35);
              await click();
              await clickRibbonTool(page, /^Rotate$/i);
              await move(0, 0);
              await click();
              for (const label of [/^Copy$/i, /Reference/i, /^Use line 90°$/]) {
                await page.locator('.cli-opt-chip', { hasText: label }).click();
              }
              const field = dyn ? page.getByTestId('dyn-input-hud').locator('input').last() : page.getByTestId('cli-input');
              await field.focus();
              await move(60, 0); // Keep the cursor on a different polar ray.
              await page.keyboard.type('120');
              await waitRaf(page);
              assert(Number(await field.inputValue()) === 120, 'Missing typed angle');
              await unchanged();
              const a = await worldToPagePoint(page, 0, 0);
              const b = await worldToPagePoint(page, tip.x, tip.y);
              const ink = await page.locator('canvas.cad-canvas-overlay').evaluate((canvas, { a, b }) => {
                const rect = canvas.getBoundingClientRect();
                const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                let edge = 0, guide = 0;
                // Sample beyond the rubber band, then beyond the end of the copy.
                for (let i = 65; i < 140; i++) {
                  const x = Math.round((a.x + (b.x - a.x) * i / 100 - rect.left) * canvas.width / rect.width);
                  const y = Math.round((a.y + (b.y - a.y) * i / 100 - rect.top) * canvas.height / rect.height);
                  for (let dx = -3; dx <= 3; dx++) {
                    const k = (y * canvas.width + x + dx) * 4;
                    if (data[k + 3] <= 35) continue;
                    if (i < 98 && data[k] < 85 && data[k + 1] > 170 && data[k + 2] > 215) { edge++; break; }
                    if (i > 103 && data[k + 1] > 165 && data[k + 1] - data[k + 2] > 45) { guide++; break; }
                  }
                }
                return { edge, guide };
              }, { a, b });
              assert(ink.edge > 15 && ink.guide > 8, 'Missing 120° copy or guide: ' + JSON.stringify(ink));
              await key(finish);
              assert(!(await state()).activeCommand, 'ROTATE still active');
              if (finish === 'Enter') {
                const doc = await getActiveDoc(page);
                assert(doc.entities.length === 2 && JSON.stringify(doc.entities[0]) === JSON.stringify(initial.entities[0]) &&
                  JSON.stringify(doc.camera) === JSON.stringify(initial.camera) && (await state()).undoDepth === depth + 1,
                  'Copy must preserve original and view and add one undo step');
                const { p1, p2 } = doc.entities[1];
                assert(Math.hypot(p1.x, p1.y, p2.x - tip.x, p2.y - tip.y) < 1e-7, 'Copy differs from preview');
                await key('Control+z');
              }
              await unchanged();
            }
            return 'Typed reference copy, polar guide, cancellation and undo';
          });
        }
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
