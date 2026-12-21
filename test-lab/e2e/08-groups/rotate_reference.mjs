export default {
  id: 'rotate_reference',
  title: 'Numeric ROTATE reference waits for an explicit angle and direction',
  commands: ['ROTATE'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTool, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async k => { await page.keyboard.press(k); await waitRaf(page); };
      const click = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
      };
      try {
        await ctx.startBlankViaRibbon(page);
        for (const end of ['@100<23', '150,0']) {
          for (const input of ['LINE', '0,0', end]) await ctx.submitCli(page, input);
          await key('Escape');
        }
        for (const input of ['ZOOM', 'W', '-25,-30', '175,75']) await ctx.submitCli(page, input);
        await waitRaf(page);
        const original = (await getActiveDoc(page)).entities;
        const { x, y } = original[0].p2;
        const depth = (await state()).undoDepth;
        const unchanged = async mode => {
          const s = await state();
          assert(mode ? s.activeCommand?.mode === mode : !s.activeCommand, 'Unexpected step, expected ' + mode);
          assert(s.undoDepth === depth, 'Unexpected undo step');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(original), 'Unexpected edit');
        };
        for (const dyn of [true, false]) {
          if ((await getActiveDoc(page)).settings.dynInput !== dyn) {
            await page.locator('button.st-btn[title*="Dynamic Input"]').click();
            await waitRaf(page);
          }
          assert((await getActiveDoc(page)).settings.dynInput === dyn, 'Wrong DYN state');
          for (const first of ['object', 'tool']) {
            await ctx.recordStep('Rotate Reference', first + ' first, DYN ' + dyn, String(viewport.width), async () => {
              for (const finish of ['mouse', 'number', 'cancel', 'cancel-after']) {
                await key('Escape');
                if (first === 'tool') await clickRibbonTool(page, /^Rotate$/i);
                await click(x / 3, y / 3);
                if (first === 'object') await clickRibbonTool(page, /^Rotate$/i);
                else await key('Enter');
                await click(0, 0);
                await page.locator('.cli-opt-chip', { hasText: /Reference/i }).click();
                await waitRaf(page);
                await unchanged('REF_BASE');
                await click(x, y);
                await unchanged('REF_SECOND');
                await key('Enter');
                await unchanged('REF_SECOND');
                const banner = page.locator('.drafting-prompt');
                assert(await banner.isVisible() && /degrees.*Enter/i.test(await banner.innerText()), 'Missing degree prompt');
                assert(!await page.getByTestId('dyn-input-hud').count() && await banner.locator('.snap-picker').isVisible(),
                  'The second point needs snaps and no competing DYN editor');
                if (finish !== 'cancel') {
                  await page.keyboard.type('23');
                  await click(0, 0);
                  await unchanged('REF_SECOND');
                  assert(await page.locator('.cli-input').inputValue() === '23', 'Draft lost after click');
                  await key('Enter');
                  await unchanged('REF_NEW');
                }
                if (finish.startsWith('cancel')) {
                  await key('Escape');
                  await unchanged(null);
                  continue;
                }
                if (finish === 'mouse') await click(150, 0);
                else { await page.keyboard.type('0'); await key('Enter'); }
                const result = (await getActiveDoc(page)).entities;
                const line = result[0];
                assert(!(await state()).activeCommand && (await state()).undoDepth === depth + 1, 'Expected one edit');
                assert(result.length === 2 && JSON.stringify(result[1]) === JSON.stringify(original[1]), 'Guide changed');
                assert(Math.hypot(line.p1.x, line.p1.y) < 1e-7 &&
                  Math.hypot(line.p2.x - 100, line.p2.y) < 1e-7, 'Wrong rotation or pivot');
                await key('Control+z');
                await unchanged(null);
                await key('Control+y');
                assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(result), 'Redo differs');
                await key('Control+z');
                await unchanged(null);
              }
              return 'Reference, empty Enter, cancellation, direction, undo and redo';
            });
          }
        }
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
