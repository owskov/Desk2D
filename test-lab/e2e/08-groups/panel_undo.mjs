import { selectLanguage } from '../select-language.mjs';

export default {
  id: 'panel_undo',
  title: 'Undo in a panel or a text draft never reaches an earlier drawing edit',
  commands: ['ARRAY', 'ARRAYEDIT', 'HATCH', 'TEXT', 'MTEXT', 'ARCTEXT', 'PLOT', 'UNDO'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;
    for (const lang of ['en', 'da', 'de']) {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
        page.setDefaultTimeout(5000);
        await ctx.startBlankViaRibbon(page);
        await selectLanguage(page, lang);
        const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const cli = async (...words) => {
          for (const word of words) await submitCli(page, word);
          await waitRaf(page);
        };
        const panel = page.getByTestId('tool-panel-array');
        const rows = panel.locator('[data-number-input]').first();
        const undo = page.getByTestId('ribbon-undo');
        const input = page.getByTestId('cli-input');
        await cli('CIRCLE', '40,40', '10', 'SELECTALL', 'ARRAY');
        await panel.waitFor({ timeout: 5000 });
        const depth = (await summary()).undoDepth;
        const intact = async () => {
          const s = await summary();
          assert(s.undoDepth === depth && s.redoDepth === 0 && (await getActiveDoc(page)).entities.some(e => e.type === 'circle'),
            lang + ': lost the completed circle or changed its history');
        };
        await recordStep(lang + ' ARRAY', 'Change rows, Undo, Ctrl+Z, U, Esc', 'Undo fields then selection, keep circle', async () => {
          const before = await rows.inputValue();
          await rows.fill('9');
          await undo.click();
          await waitRaf(page);
          await intact();
          assert(await rows.inputValue() === before && (await summary()).selectionIds.length === 1, 'Restore rows only');
          await panel.locator('.modal-tabs button').nth(1).click();
          await cli('U');
          assert(!(await summary()).activeCommand && await panel.isVisible(), 'Leave the center pick in ARRAY');
          await panel.getByTestId('array-pick-center-btn').click();
          await cli('123,45', 'U');
          assert(await rows.inputValue() !== '123', 'Undo the picked center as a pair');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert(await rows.inputValue() === before, 'Return from polar to rectangular');
          await cli('U');
          assert(!(await summary()).selectionIds.length, 'Undo selection');
          await undo.click();
          await intact();
          await page.keyboard.press('Escape');
          await panel.waitFor({ state: 'hidden', timeout: 3000 });
          return 'Circle retained, empty panel guarded';
        });
        await recordStep(lang + ' TEXT', 'U at angle and height, type ABCU, Ctrl+Z', 'Back to first point, then ABC', async () => {
          await cli('TEXT', '5,5', '20', 'U', 'U');
          assert((await summary()).activeCommand?.step === 0, 'Return to TEXT start');
          await cli('5,5', '', '');
          await input.pressSequentially('ABCU');
          await input.press('Control+z');
          assert(await input.inputValue() === 'ABC', 'Keep the earlier letters in TEXT');
          await input.press('Escape');
          await intact();
          return 'TEXT draft retained';
        });
        await recordStep(lang + ' MTEXT', 'Type ABCU, Ctrl+Z, edit height, U', 'Keep ABC and undo height', async () => {
          await cli('MTEXT', '0,0');
          const body = page.locator('.modal-body').filter({ has: page.getByTestId('mtext-pick-point-btn') });
          const text = body.locator('textarea');
          assert((await text.inputValue()) === '', 'MTEXT opens empty');
          await text.pressSequentially('ABCU');
          await text.press('Control+z');
          assert(await text.inputValue() === 'ABC', 'Keep the earlier letters in MTEXT');
          const height = body.locator('[data-number-input]').nth(2);
          const before = await height.inputValue();
          await height.fill('27');
          await height.press('u');
          await waitRaf(page);
          assert(await height.inputValue() === before, 'U restores MTEXT height');
          const angle = body.locator('[data-number-input]').last();
          await angle.fill('45');
          await angle.press('u');
          await waitRaf(page);
          assert(Number(await angle.inputValue()) === 0 && await text.inputValue() === 'ABC', 'Undo just MTEXT rotation');
          await page.keyboard.press('Escape');
          await intact();
          return 'MTEXT draft retained';
        });
        await recordStep(lang + ' HATCH', 'Change scale, Ctrl+Z', 'Stay in settings and keep the circle', async () => {
          await cli('HATCH', 'S');
          const scale = page.locator('.modal-body [data-number-input]').first();
          const before = await scale.inputValue({ timeout: 3500 });
          await scale.fill('37');
          await scale.press('Control+z');
          await waitRaf(page);
          assert(await scale.inputValue() === before, 'HATCH scale must be restored');
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await intact();
          return 'HATCH settings restored';
        });
        await recordStep(lang + ' PLOT', 'Toggle the title block, Ctrl+Z, Esc, reopen', 'Keep the earlier title block choice', async () => {
          await cli('PLOT');
          const box = page.getByTestId('plot-title-block');
          const before = await box.isChecked();
          await box.click();
          await box.press('Control+z');
          await waitRaf(page);
          assert(await box.isChecked() === before, 'Restore title block in Plot');
          await page.keyboard.press('Escape');
          await cli('PLOT');
          assert(await box.isChecked() === before, 'Reopening must not bring back the undone title block');
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          const first = await ctx.worldToPagePoint(page, 40, 40);
          await page.mouse.click(first.x, first.y);
          await waitRaf(page);
          assert((await summary()).activeCommand?.step === 1, 'Expected first plot corner');
          await cli('U');
          assert((await summary()).activeCommand?.step === 0, 'Undo only first plot corner');
          await undo.click();
          await box.waitFor();
          await page.keyboard.press('Escape');
          await intact();
          await page.locator('.space-tabs .space-tab').nth(1).click();
          await waitRaf(page);
          const sheet = (await getActiveDoc(page)).activeSpace;
          assert(sheet !== 'model', 'Expected a paper tab');
          await cli('PLOT');
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          assert((await getActiveDoc(page)).activeSpace === 'model', 'Pick the window in Model');
          await cli('U');
          await box.waitFor();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await getActiveDoc(page)).activeSpace === sheet, 'U returns to the original sheet');
          await cli('PLOT');
          await page.getByTestId('plot-area-pick-window').click();
          const sourceTab = await page.locator('.doc-tab.active').elementHandle();
          await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
          await sourceTab.click();
          await waitRaf(page);
          assert(!(await summary()).activeCommand && (await getActiveDoc(page)).activeSpace === sheet,
            'No unfinished window pick or Model view after changing drawings');
          await page.getByTestId('space-tab-model').click();
          await waitRaf(page);
          return 'Plot title choice and corner restored';
        });
        await recordStep(lang + ' ARRAYEDIT', 'Create, edit, U, Undo, Escape, Undo', 'Only the last Undo removes copies', async () => {
          await cli('SELECTALL', 'ARRAY');
          await page.getByTestId('array-submit-btn').click();
          await waitRaf(page);
          const copies = (await getActiveDoc(page)).entities.length;
          assert(copies > 1, 'Expected array members');
          await cli('SELECTALL', 'ARRAYEDIT');
          const before = await rows.inputValue();
          await rows.fill('8');
          await cli('U');
          assert(await rows.inputValue() === before, 'Restore ARRAYEDIT rows');
          await undo.click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.name === 'ARRAYEDIT', 'Return to the array pick');
          await page.keyboard.press('Escape');
          assert((await getActiveDoc(page)).entities.length === copies, 'Copies lost before closing ARRAYEDIT');
          await undo.click();
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === 1, 'Normal drawing undo after Escape');
          return 'Updated draft undone separately from drawing';
        });
        await recordStep(lang + ' ARCTEXT', 'Type ABCU, Ctrl+Z, height, U', 'Keep ABC, then undo just the height', async () => {
          await cli('ARC', '130,0', '160,30', '190,0', 'SELECTALL', 'ARCTEXT');
          await input.pressSequentially('ABCU');
          await input.press('Control+z');
          assert(await input.inputValue() === 'ABC', 'Keep earlier letters in ARCTEXT');
          await input.press('Enter');
          await cli('4', 'U');
          assert((await summary()).activeCommand?.step === 1, 'Keep ARCTEXT options after undoing height');
          await cli('U', 'U', '4', '');
          assert((await getActiveDoc(page)).entities.some(e => e.type === 'arctext' && e.text === 'U'), 'Place literal U');
          await undo.click();
          await undo.click();
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === 1, 'Keep original circle after undoing text and arc');
          return 'ARCTEXT distinguishes a letter from a command option';
        });
        await cli('SELECTALL', 'ARRAY');
        await rows.fill('7');
        const originalTab = await page.locator('.cad-doc-tabs-scroll .doc-tab.active').elementHandle();
        await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
        await panel.waitFor({ state: 'hidden', timeout: 3000 });
        await originalTab.click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === 1 && (await summary()).undoDepth === depth, 'Original tab changed');
        await cli('SELECTALL', 'ARRAY');
        await rows.fill('8');
        await undo.click();
        guards.setNextNativeDialogDecision('accept');
        await page.reload();
        await input.waitFor();
        assert(!await panel.isVisible(), 'A panel must not survive reload');
        assert(!guards.telemetry.pageErrors.length, guards.telemetry.pageErrors.join(' | '));
      } finally {
        await context.close();
      }
    }
  },
};
