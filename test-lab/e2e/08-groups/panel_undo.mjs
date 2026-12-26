import { selectLanguage } from '../select-language.mjs';

export default {
  id: 'panel_undo',
  title: 'Undo in a panel or a text draft never reaches an earlier drawing edit',
  commands: ['ARRAY', 'TEXT', 'MTEXT', 'UNDO'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;
    for (const lang of ['en', 'da', 'de']) {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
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
          await cli('MTEXT');
          const body = page.locator('.modal-body').filter({ has: page.getByTestId('mtext-pick-point-btn') });
          const text = body.locator('textarea');
          await text.selectText();
          await text.pressSequentially('ABCU');
          await text.press('Control+z');
          assert(await text.inputValue() === 'ABC', 'Keep the earlier letters in MTEXT');
          const height = body.locator('[data-number-input]').nth(2);
          const before = await height.inputValue();
          await height.fill('27');
          await height.press('u');
          await waitRaf(page);
          assert(await height.inputValue() === before, 'U restores MTEXT height');
          await page.keyboard.press('Escape');
          await intact();
          return 'MTEXT draft retained';
        });
        await cli('SELECTALL', 'ARRAY');
        await rows.fill('7');
        await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
        await panel.waitFor({ state: 'hidden', timeout: 3000 });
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
