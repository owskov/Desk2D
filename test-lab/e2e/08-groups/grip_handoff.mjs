// A pending midpoint placement must never consume the next command's first point.
export default {
  id: 'grip_handoff',
  title: 'Leave a grip when repeating or starting a drawing command',
  commands: ['LINE', 'CIRCLE', 'ROTATE', 'LIST'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, clickRibbonTool } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const grip = () => page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
      const key = async (k) => {
        await page.keyboard.press(k);
        await waitRaf(page);
      };
      const click = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      try {
        await ctx.startBlankViaRibbon(page);
        for (const token of ['LINE', '0,0', '100,40', '']) await submitCli(page, token);
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await key('Escape');
        const initial = await state();
        const unchanged = async () => {
          const { entities } = await getActiveDoc(page);
          const [line] = entities;
          assert(entities.length === 1 && line.p1.x === 0 && line.p1.y === 0 &&
            line.p2.x === 100 && line.p2.y === 40, 'Unexpected change to the original line');
          assert((await state()).undoDepth === initial.undoDepth, 'Unexpected edit in history');
        };
        for (const name of ['LINE', 'CIRCLE', 'ROTATE']) {
          for (const repeat of name === 'ROTATE' ? [false] : [true, false]) {
            await ctx.recordStep(name, repeat ? 'Space' : 'Home', 'Midpoint grip at ' + viewport.width, async () => {
              await key('Escape');
              if (repeat) {
                await submitCli(page, name);
                await key('Escape');
              }
              await click(30, 12);
              await click(50, 20);
              const active = await grip();
              assert(active && active.point.x === 50 && active.point.y === 20, 'Expected a live midpoint grip');
              if (repeat) await key('Space');
              else await clickRibbonTool(page, new RegExp('^' + name + '$', 'i'));
              assert((await state()).activeCommand?.name === name && !await grip(), 'Command and grip conflict');
              await click(65, 12);
              const cmd = (await state()).activeCommand;
              assert(cmd?.name === name && cmd.step === 1, name + ' did not receive the first click');
              await unchanged();
              await key('Escape');
              assert(!(await state()).activeCommand && !await grip(), 'Placement remained active after Esc');
              await unchanged();
              return 'First point accepted with original endpoints and history intact';
            });
          }
        }
        await ctx.recordStep('LIST', 'CLI', 'End grip at ' + viewport.width, async () => {
          for (const token of ['CIRCLE', '40,30', '8']) await submitCli(page, token);
          const depth = (await state()).undoDepth;
          await click(30, 12);
          await click(100, 40);
          assert(await grip(), 'Expected an active endpoint before LIST');
          await submitCli(page, 'LIST');
          assert(!await grip(), 'LIST left a pending endpoint placement');
          await click(48, 30);
          const { entities } = await getActiveDoc(page);
          assert(entities.length === 2 && entities[0].p2.x === 100 && entities[0].p2.y === 40,
            'Selecting the circle moved the line');
          assert((await state()).undoDepth === depth, 'LIST or selection added history');
          await submitCli(page, 'LIST');
          const log = (await page.locator('.cli-log-line').allTextContents()).join('\n');
          assert(log.split('--- LIST REPORT ---').at(-1).includes('CIRCLE'), 'Circle was not selected');
          return 'Endpoint unchanged after LIST and circle selection';
        });
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
