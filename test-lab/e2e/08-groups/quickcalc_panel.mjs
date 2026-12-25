import fs from 'node:fs';
import path from 'node:path';

/**
 * QuickCalc (Core): the Ribbon button, the panel's ✕ and Esc share one state (User Test R1 side finding,
 * academy-luk-tilstand-01). A click on Home → QuickCalc or View → QuickCalc opens the panel and the next click closes it.
 * One Esc in the panel closes it and does not cancel a running command. Esc in the drawing or on the command line
 * leaves it open, like Layers and Properties (bank-f-056-01, User Test R2 S1). After closing, no button looks pressed.
 * The calculator keeps what the user typed while it is closed. Set QUICKCALC_REVIEW_DIR to keep screenshots.
 */
export default {
  id: 'quickcalc_panel',
  title: 'QuickCalc: Ribbon button, ✕ and Esc open and close the panel together (mouse, 1280 and 1920)',
  commands: ['CAL'],
  async run(ctx) {
    const { assert, clickRibbonTab, waitRaf } = ctx;
    const shotDir = process.env.QUICKCALC_REVIEW_DIR || '';
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const panel = page.locator('[data-tool-panel="calc"]');
      const homeBtn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="CAL"]', { hasText: /^QuickCalc$/i }).first();
      const viewBtn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="CAL"]', { hasText: /^QuickCalc$/i }).first();
      const pressed = async (btn) => /(^|\s)active(\s|$)/.test((await btn.getAttribute('class')) ?? '');
      const expr = panel.locator('input[data-autofocus="true"]');
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const shot = async (name) => {
        if (!shotDir) return;
        fs.mkdirSync(shotDir, { recursive: true });
        await page.waitForTimeout(300); // let the 0.1 s button transition finish
        await page.screenshot({ path: path.join(shotDir, `${viewport.width}-${name}.png`) });
      };
      try {
        await ctx.startBlankViaRibbon(page);
        await clickRibbonTab(page, 'Home');

        await ctx.recordStep('QuickCalc', 'Ribbon > Home > Calc (twice)', `Second click closes (${viewport.width})`, async () => {
          assert((await panel.count()) === 0 && !(await pressed(homeBtn)), 'Start closed with QuickCalc not pressed');
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(homeBtn), 'QuickCalc must look pressed while QuickCalc is open');
          await expr.fill('1250/4');
          await shot('1-open');
          await homeBtn.click();
          await waitRaf(page);
          assert((await panel.count()) === 0, 'A second click on QuickCalc must close QuickCalc');
          assert(!(await pressed(homeBtn)), 'After closing with the button, QuickCalc must not look pressed');
          await page.mouse.move(5, viewport.height - 5);
          await shot('2-closed-by-button');
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(homeBtn), 'One click after closing must open QuickCalc again');
          assert((await expr.inputValue()) === '1250/4', 'QuickCalc must keep the typed expression while closed');
          return 'Click opens, next click closes and releases the button, one click opens again with the entry kept';
        });

        await ctx.recordStep('QuickCalc', 'Expression field > Esc', `One Esc closes (${viewport.width})`, async () => {
          await expr.click();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 0, 'One Esc in the expression field must close QuickCalc');
          assert(!(await pressed(homeBtn)), 'After Esc, QuickCalc must not look pressed');
          await shot('3-closed-by-esc');
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(homeBtn), 'One click after Esc must open QuickCalc again');
          // The unit converter's select closes it the same way.
          await panel.locator('select').first().focus();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 0 && !(await pressed(homeBtn)), 'Esc on a converter field must close QuickCalc too');
          return 'Esc in the expression field or on the converter closes QuickCalc and releases QuickCalc';
        });

        await ctx.recordStep('QuickCalc', 'Ribbon > Line > Calc > Esc', `Esc closes the panel, not the command (${viewport.width})`, async () => {
          await ctx.clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert((await state()).activeCommand?.name === 'LINE', 'LINE must be running');
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await expr.click();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 0 && !(await pressed(homeBtn)), 'Esc in QuickCalc must close it while LINE runs');
          assert((await state()).activeCommand?.name === 'LINE', 'Esc in QuickCalc must not cancel LINE');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert(!(await state()).activeCommand, 'The next Esc cancels LINE');
          return 'Esc closes QuickCalc first and keeps LINE; the next Esc cancels LINE';
        });

        // One Esc rule for every side panel (bank-f-056-01, User Test R2 S1): Esc in the drawing or on the command
        // line cancels the command and clears the selection, and never closes a panel; Esc in the panel closes it.
        await ctx.recordStep('QuickCalc', 'Calc > click drawing / command line > Esc', `Esc outside the panel leaves it open (${viewport.width})`, async () => {
          const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 1 && (await pressed(homeBtn)), 'Esc in the drawing must leave QuickCalc open');
          await page.getByTestId('cli-input').click();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 1, 'Esc on the empty command line must leave QuickCalc open');
          // A running command is cancelled by Esc in the drawing; Esc in the panel then closes QuickCalc.
          await ctx.clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert((await state()).activeCommand?.name === 'LINE', 'LINE must be running');
          await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert(!(await state()).activeCommand && (await panel.count()) === 1, 'Esc in the drawing cancels LINE and keeps QuickCalc');
          await panel.locator('input').first().click();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 0 && !(await pressed(homeBtn)), 'Esc in the panel closes QuickCalc');
          return 'Esc in the drawing or on the command line leaves QuickCalc open and cancels a command; Esc in the panel closes it';
        });

        await ctx.recordStep('QuickCalc', 'Panel ✕', `✕ closes and releases the button (${viewport.width})`, async () => {
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await panel.locator('.tool-dock-close').click();
          await waitRaf(page);
          assert((await panel.count()) === 0 && !(await pressed(homeBtn)), '✕ must close QuickCalc and release QuickCalc');
          await homeBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await homeBtn.click();
          await waitRaf(page);
          assert((await panel.count()) === 0, 'Calc must still close QuickCalc after ✕');
          return '✕ closes and releases QuickCalc; the button keeps toggling afterwards';
        });

        await ctx.recordStep('QuickCalc', 'Ribbon > View > QuickCalc (twice)', `View button toggles too (${viewport.width})`, async () => {
          await clickRibbonTab(page, 'View');
          assert(!(await pressed(viewBtn)), 'View → QuickCalc must not look pressed while closed');
          await viewBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(viewBtn), 'View → QuickQuickCalc must look pressed while open');
          await viewBtn.click();
          await waitRaf(page);
          assert((await panel.count()) === 0 && !(await pressed(viewBtn)), 'A second click on View → QuickCalc must close it');
          await clickRibbonTab(page, 'Home');
          return 'View → QuickCalc opens and closes QuickCalc like Home → QuickCalc';
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
