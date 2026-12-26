export default {
  id: 'panel_history',
  title: 'Panel history belongs to its opening drawing, in both directions',
  commands: ['FIND', 'SPELL', 'GCODEOUT', 'PLOT', 'UNDO', 'REDO'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, getActiveDoc } = ctx;
    const failures = [];
    async function check(name, run) {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
        page.setDefaultTimeout(5000);
        await ctx.startBlankViaRibbon(page);
        const cli = async (...words) => {
          for (const word of words) await ctx.submitCli(page, word);
          await waitRaf(page);
        };
        const key = async keys => {
          await page.evaluate(() => document.activeElement?.blur());
          await page.keyboard.press(keys);
          await waitRaf(page);
        };
        const count = async () => (await getActiveDoc(page)).entities.filter(e => e.type === 'circle').length;
        await recordStep(name, 'Drawing history', 'Keyboard and ribbon', async () => {
          await cli('CIRCLE', '40,40', '10', 'CIRCLE', '80,40', '10');
          assert(await count() === 2, 'Expected two circles');
          await run({ page, cli, key, count });
          assert(!guards.telemetry.pageErrors.length, guards.telemetry.pageErrors.join(' | '));
        });
      } catch (error) {
        failures.push(name + ': ' + error.message.split('\n')[0]);
      } finally {
        await context.close();
      }
    }

    for (const cmd of ['FIND', 'SPELL']) {
      await check(cmd + ' on another tab', async ({ page, cli, key, count }) => {
        const tabs = page.locator('.cad-doc-tabs-scroll .doc-tab');
        await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
        await cli('CIRCLE', '10,10', '3', cmd);
        const panel = page.getByTestId('tool-panel-' + cmd.toLowerCase());
        await panel.waitFor();
        const whole = page.getByTestId('find-whole-word');
        const before = cmd === 'FIND' && await whole.isChecked();
        if (cmd === 'FIND') await whole.click();
        await tabs.nth(-2).click();
        await waitRaf(page);
        assert(await count() === 2 && await panel.isVisible(), 'Expected first drawing with panel open');
        await key('Control+z');
        assert(await count() === 1, 'Ctrl+Z blocked on first drawing');
        await page.getByTestId('ribbon-redo').click();
        await waitRaf(page);
        assert(await count() === 2, 'Redo blocked on first drawing');
        await tabs.last().click();
        await waitRaf(page);
        if (cmd === 'FIND') {
          await cli('U');
          assert(await whole.isChecked() === before, 'Lost panel change after tab switch');
          await page.getByTestId('ribbon-redo').click();
          await waitRaf(page);
          assert(await whole.isChecked() !== before, 'Redo did not restore the option');
          await cli('U');
        }
        await key('Control+z');
        assert(await count() === 1, 'Lost earlier work on return');
      });
    }
    for (const cmd of ['FIND', 'GCODEOUT']) {
      await check(cmd + ' earlier redo', async ({ page, cli, key, count }) => {
        await cli('U', cmd);
        await page.locator(cmd === 'FIND' ? '.tool-dock' : '.modal-card').first().waitFor();
        assert(await count() === 1, 'Expected one undo before opening');
        await key('Control+y');
        assert(await count() === 1, 'Ctrl+Y restored earlier circle');
        await key('Control+Shift+z');
        assert(await count() === 1 && await page.getByTestId('ribbon-redo').isDisabled(), 'Earlier redo available');
        if (cmd === 'FIND') await cli('REDO');
        assert(await count() === 1, 'REDO restored earlier circle');
        if (cmd === 'FIND') await page.getByTestId('find-query-input').press('Escape');
        else await key('Escape');
        await page.getByTestId('ribbon-redo').click();
        await waitRaf(page);
        assert(await count() === 2, 'Cannot redo after dismissal');
      });
    }
    await check('PLOT list', async ({ page, cli }) => {
      await cli('PLOT');
      const paper = page.locator('.modal-body select:has(option[value="A4"])').first();
      await paper.selectOption('A3');
      await paper.selectOption('A4');
      await paper.press('u');
      await waitRaf(page);
      assert(await paper.inputValue() === 'A4', 'U undid the paper choice');
      await paper.press('Control+z');
      await waitRaf(page);
      assert(await paper.inputValue() === 'A3', 'Ctrl+Z must restore A3');
      await paper.press('Control+y');
      await waitRaf(page);
      assert(await paper.inputValue() === 'A4', 'Ctrl+Y must restore A4');
    });
    await check('FIND drawing edits', async ({ page, cli, count }) => {
      await cli('FIND', 'CIRCLE', '120,40', '10');
      assert(await count() === 3 && await page.getByTestId('tool-panel-find').isVisible(), 'Missing in-panel edit');
      await page.getByTestId('ribbon-undo').click();
      await cli('U');
      assert(await count() === 2, 'U crossed the opening boundary');
      await cli('REDO');
      assert(await count() === 3, 'REDO lost the in-panel edit');
    });
    assert(!failures.length, failures.join(' | '));
  },
};
