import { messyBracketDrawing } from '../../fixtures/messy-nesting-dxf.mjs';

export default {
  id: 'panel_history',
  title: 'Panel history belongs to its opening drawing, in both directions',
  commands: ['FIND', 'SPELL', 'GCODEOUT', 'PLOT', 'PUBLISH', 'NEST', 'ARRAY', 'BEDIT', 'UNDO', 'REDO'],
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
    await check('Close the opening tab', async ({ page, cli, count }) => {
      await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
      await cli('FIND');
      await page.getByTestId('tool-panel-find').waitFor();
      await page.locator('.doc-tab.active .doc-tab-close').click();
      await waitRaf(page);
      assert(await count() === 2, 'Expected original tab');
      await cli('U');
      assert(await count() === 1, 'Closing a tab left its undo guard behind');
      await cli('REDO');
      assert(await count() === 2, 'Closing a tab left its redo guard behind');
    });
    await check('Paper space', async ({ page, cli, key, count }) => {
      await cli('U');
      await page.locator('.space-tabs .space-tab').nth(1).click();
      await waitRaf(page);
      const sheet = (await getActiveDoc(page)).activeSpace;
      assert(sheet !== 'model', 'Expected a paper tab');
      await cli('PLOT');
      await page.getByTestId('plot-title-block').waitFor();
      for (const keys of ['Control+z', 'Control+y', 'Escape']) {
        await key(keys);
        assert(await count() === 1 && (await getActiveDoc(page)).activeSpace === sheet, 'Paper history changed');
      }
    });
    await check('Block editor', async ({ page, cli, key }) => {
      await cli('SELECTALL', 'BLOCK');
      await page.locator('.modal-body input[type=text]').first().fill('Holes');
      await page.locator('.modal-card .btn-primary').first().click();
      await cli('BEDIT');
      await page.getByTestId('bedit-edit-geometry-btn').click();
      await page.locator('.bedit-banner').waitFor();
      // The serialized project still contains the original definition until BSAVE.
      const blockCount = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCountsByType.circle);
      assert(await blockCount() === 2, 'Expected two circles in the editor');
      await cli('CIRCLE', '120,40', '10', 'CIRCLE', '160,40', '10', 'U', 'FIND');
      await page.getByTestId('tool-panel-find').waitFor();
      assert(await blockCount() === 3, 'Expected one block undo before FIND');
      for (const keys of ['Control+z', 'Control+y']) {
        await key(keys);
        assert(await blockCount() === 3, keys + ' changed block history');
      }
      await page.getByTestId('find-query-input').press('Escape');
      await cli('REDO');
      assert(await blockCount() === 4, 'Block redo did not resume');
      await cli('BSAVE');
      const saved = (await getActiveDoc(page)).blocks;
      assert(Object.values(saved).some(b => b.name.toLowerCase() === 'holes' && b.entities.length === 4), 'Wrong saved block');
    });
    await check('PUBLISH fields', async ({ page, cli }) => {
      await cli('PUBLISH');
      const box = page.getByTestId('sheets-publish').locator('input[type=checkbox]').first();
      const name = page.getByTestId('sheets-publish-name');
      const before = await box.isChecked();
      await box.click();
      await box.press('u');
      assert(await box.isChecked() !== before, 'U changed checkbox');
      await name.fill('Drawing');
      await name.press('End');
      await name.press('u');
      assert(await name.inputValue() === 'Drawingu', 'Lost U in file name');
      await name.press('Control+z');
      assert(await name.inputValue() === 'Drawing', 'Lost local text undo');
      await box.press('Control+z');
      await waitRaf(page);
      assert(await box.isChecked() === before, 'Did not undo checkbox');
      await box.press('Control+y');
      await waitRaf(page);
      assert(await box.isChecked() !== before, 'Did not redo checkbox');
    });
    for (const cmd of ['ARRAY', 'NEST']) {
      await check(cmd + ' number field', async ({ page, cli, count }) => {
        await cli('SELECTALL', cmd);
        const field = cmd === 'ARRAY' ? page.getByTestId('tool-panel-array').locator('[data-number-input]').first()
          : page.getByTestId('nest-sheet-w');
        const before = await field.inputValue();
        const value = cmd === 'ARRAY' ? '9' : '1750';
        await field.fill(value);
        await field.press('u');
        await waitRaf(page);
        assert(await field.inputValue() === before, 'U did not restore number');
        await field.press('Control+y');
        await waitRaf(page);
        assert(await field.inputValue() === value && await count() === 2, 'Number redo failed');
        if (cmd === 'ARRAY') {
          const selection = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
          await cli('U', 'U');
          assert(await selection() === 0, 'ARRAY selection not undone');
          await cli('REDO');
          assert(await selection() === 2, 'ARRAY selection not restored');
          await page.getByTestId('ribbon-redo').click();
          await waitRaf(page);
          assert(await field.inputValue() === value, 'Expected number after selection redo');
        }
      });
    }
    await check('NEST drawing repair', async ({ page, cli, key }) => {
      const { dxf, expect } = messyBracketDrawing();
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'Repair.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf),
      });
      await page.locator('.doc-tab.active[title^="Repair.dxf"]').waitFor({ timeout: 15000 });
      await key('Escape');
      await cli('CIRCLE', '1200,1200', '10');
      const geometry = async () => (await getActiveDoc(page)).entities;
      const before = await geometry();
      await cli('NEST');
      await page.getByTestId('nest-prep-remove-duplicates').click({ timeout: 15000 });
      await page.getByTestId('nest-prep-duplicates').waitFor({ state: 'hidden' });
      const repaired = await geometry();
      assert(before.length - repaired.length === expect.afterRemove.removedObjects, 'Expected one drawing repair');
      for (const [keys, expected] of [['Control+z', before], ['Control+z', before], ['Control+y', repaired]]) {
        await key(keys);
        assert(await page.getByTestId('nest-prep-panel').isVisible(), 'NEST closed during history traversal');
        assert(JSON.stringify(await geometry()) === JSON.stringify(expected), keys + ' changed the wrong geometry');
      }
      await key('Escape');
      const discard = page.getByTestId('nest-discard-close-btn');
      if (await discard.isVisible()) await discard.click();
      await page.locator('.modal-card').waitFor({ state: 'hidden' });
      await key('Control+z');
      assert(JSON.stringify(await geometry()) === JSON.stringify(before), 'Undo after closing NEST lost earlier geometry');
    });
    await check('Dock boundaries', async ({ page, cli, key, count }) => {
      await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
      await cli('LAYER');
      await page.getByTestId('layer-add-input').fill('Spare');
      await page.getByTestId('layer-add-btn').click();
      await cli('CIRCLE', '40,40', '10', 'CIRCLE', '80,40', '10', 'U');
      const tabs = page.locator('.cad-doc-tabs-scroll .doc-tab');
      for (const cmd of ['VIEW', 'COUNT', 'QSELECT', 'TRACE', 'STYLE', 'PREEXPORTAUDIT', 'PURGE']) {
        if (cmd === 'PURGE') {
          await ctx.clickRibbonTab(page, 'Output');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PURGE"]').first().click();
        } else await cli(cmd);
        const dock = page.locator('.tool-dock').first();
        assert(await dock.isVisible(), cmd + ' did not open');
        await cli('U');
        assert(await count() === 1, cmd + ' let U undo earlier work');
        await cli('REDO');
        assert(await count() === 1 && await page.getByTestId('ribbon-redo').isDisabled(), cmd + ' let earlier work through');
        await tabs.nth(-2).click();
        await page.getByTestId('ribbon-undo').click();
        await waitRaf(page);
        assert(await count() === 1, cmd + ' blocked other tab');
        await cli('REDO');
        assert(await count() === 2, cmd + ' blocked other tab redo');
        await tabs.last().click();
        await key('Control+z');
        assert(await count() === 1, cmd + ' lost boundary on return');
        await key('Control+y');
        assert(await count() === 1, cmd + ' lost redo boundary on return');
        await dock.press('Escape');
        await dock.waitFor({ state: 'hidden' });
      }
    });
    await check('Modal boundaries', async ({ page, cli, key, count }) => {
      await cli('U');
      for (const cmd of [
        'PLOT', 'PUBLISH', 'PLOTSTYLE', 'NEST', 'MTEXT', 'HATCH', 'BLOCK', 'BEDIT', 'INSERT', 'TABLE',
        'DATAEXTRACTION', 'DWGCOMPARE', 'TOLERANCE', 'XREF', 'ALIASEDIT', 'FIELD', 'ATTDEF', 'WBLOCK',
        'ETRANSMIT', 'SHEETSET', 'DATALINK', 'ENGRAVETEXT', 'FINGERBOX', 'LASERCLEAN', 'SPLITPARTS',
        'AILASER', 'SUPERHATCH', 'WIREREPORT', 'WORKINGDRAWING',
      ]) {
        if (cmd === 'WORKINGDRAWING') {
          await ctx.clickRibbonTab(page, 'Annotate');
          await ctx.clickRibbonTool(page, /^Working Drawing$/i);
          await waitRaf(page);
        } else if (cmd === 'HATCH') await cli(cmd, 'S');
        else if (cmd === 'BLOCK') await cli('SELECTALL', cmd);
        else if (cmd === 'MTEXT') await cli(cmd, '0,0');
        else await cli(cmd);
        const modal = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().openModal);
        if (!await modal()) {
          failures.push(cmd + ' did not open');
          await key('Escape');
          continue;
        }
        for (const keys of ['Control+z', 'Control+y', 'Control+Shift+z']) {
          await key(keys);
          assert(await count() === 1 && await modal(), cmd + ' crossed boundary with ' + keys);
        }
        assert(await page.getByTestId('ribbon-redo').isDisabled(), cmd + ' enabled earlier redo');
        await key('Escape');
        assert(!await modal(), cmd + ' did not close');
        // HATCH settings return to the point prompt. BLOCK can leave a selection.
        await key('Escape');
      }
      await cli('REDO');
      assert(await count() === 2, 'Redo did not resume after closing dialogs');
    });
    assert(!failures.length, failures.join(' | '));
  },
};
