// tastatur-valg-01: a keyboard user can recall every earlier command with Up/Down (the half-typed text comes back
// at the bottom), and Up never touches the cursor fields of dynamic input.
export default {
  id: 'keyboard_selection',
  title: 'Keyboard: Up/Down walk the whole command history and restore the draft; dynamic input keeps its own Up',
  commands: ['LINE', 'CIRCLE', 'RECTANG'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, startBlankViaRibbon, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const cli = page.getByTestId('cli-input');
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    try {
      await startBlankViaRibbon(page);

      await recordStep('Up/Down walk the whole command history', 'Command line > LINE, CIRCLE, RECTANG > type draft > Up x4 > Down x4',
        'Up reaches RECTANG, CIRCLE, LINE in turn; Down returns to the draft', async () => {
          for (const input of ['LINE', '0,0', '50,0', '', 'CIRCLE', '100,0', '10', 'RECTANG', '200,0', '250,50']) await submitCli(page, input);
          assert(!(await summary()).activeCommand, 'Commands must be finished before recalling');
          await cli.click();
          await page.keyboard.type('qqz');
          await waitRaf(page);
          const seen = [];
          for (let i = 0; i < 4; i++) { await key('ArrowUp'); seen.push(await cli.inputValue()); }
          assert(JSON.stringify(seen) === JSON.stringify(['RECTANG', 'CIRCLE', 'LINE', 'LINE']),
            `Up must walk RECTANG, CIRCLE, LINE and stop at the oldest: ${JSON.stringify(seen)}`);
          const back = [];
          for (let i = 0; i < 3; i++) { await key('ArrowDown'); back.push(await cli.inputValue()); }
          assert(JSON.stringify(back) === JSON.stringify(['CIRCLE', 'RECTANG', 'qqz']),
            `Down must come back to the draft: ${JSON.stringify(back)}`);
          await key('ArrowDown');
          assert((await cli.inputValue()) === 'qqz', `Down at the bottom keeps the draft, got "${await cli.inputValue()}"`);
          // A recalled older command runs with Enter.
          await key('ArrowUp'); await key('ArrowUp');
          assert((await cli.inputValue()) === 'CIRCLE', `Second Up must be CIRCLE, got "${await cli.inputValue()}"`);
          await key('Enter');
          assert((await summary()).activeCommand?.name === 'CIRCLE', 'Enter on the recalled CIRCLE must start CIRCLE');
          await key('Escape'); await key('Escape');
          return `Up: ${seen.join(' → ')}; Down: ${back.join(' → ')}; Enter ran CIRCLE`;
        });

      await recordStep('Up in dynamic input stays in the field', 'LINE > click start > type 40 in the cursor field > Up',
        'The cursor field keeps 40 and the command line stays empty', async () => {
          await submitCli(page, 'ZOOM'); await submitCli(page, 'W'); await submitCli(page, '-50,-50'); await submitCli(page, '300,200');
          await submitCli(page, 'LINE');
          const a = await worldToPagePoint(page, 20, 20);
          await page.mouse.move(a.x, a.y); await waitRaf(page);
          await page.mouse.click(a.x, a.y); await waitRaf(page);
          const b = await worldToPagePoint(page, 80, 30);
          await page.mouse.move(b.x, b.y); await waitRaf(page);
          const hud = page.getByTestId('dyn-input-hud');
          await hud.waitFor({ state: 'visible', timeout: 4000 });
          await page.locator('body').evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
          await page.keyboard.type('40');
          await waitRaf(page);
          const field = hud.locator('input:focus');
          assert((await field.count()) === 1, 'Typing must go to a focused dynamic input field');
          const before = await field.inputValue();
          await key('ArrowUp');
          const after = await hud.locator('input').first().inputValue();
          assert(before === '40' && after === '40', `Dynamic field must keep 40 after Up (before "${before}", after "${after}")`);
          assert((await cli.inputValue()) === '', `Up in a dynamic field must not recall history into the command line: "${await cli.inputValue()}"`);
          await key('Escape'); await key('Escape');
          return 'Dynamic input kept 40; command line stayed empty';
        });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
