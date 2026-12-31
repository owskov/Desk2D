// Suite 08 · 8.G[nesting_sheet_tabs] — the sheet tab strip in 2D Nesting (nesting-tal-finpuds-01 B).
// Scroll the strip with its buttons and select physical sheets by mouse and keyboard.
import { openTwoMaterialNest } from '../nest-two-materials.mjs';
export default {
  id: 'nesting_sheet_tabs',
  title: '2D Nesting tab strip: arrows when tabs are hidden, active tab scrolls into view',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const settle = async () => { await waitRaf(page); await waitRaf(page); };
    const stripState = () => page.evaluate(() => {
      const el = document.querySelector('.nest-sheet-tabs');
      return { sw: el.scrollWidth, cw: el.clientWidth, left: el.scrollLeft };
    });

    try {
      await recordStep('2D Nesting', 'Open DXF › Ribbon › Output › 2D Nesting › 1000 × 600 at 1280 × 720', 'Two materials on 9 sheets', async () => {
        const n = await openTwoMaterialNest(ctx, page, 'tabs.dxf');
        assert(n === 9, `expected 9 sheets, got ${n}`);
        return `${n} sheets`;
      });

      await recordStep('Sheet tabs', 'Tab strip › › arrow › ‹ arrow', 'Hidden tabs are announced by an arrow and reachable with it', async () => {
        const s0 = await stripState();
        assert(s0.sw > s0.cw + 4, `test needs an overflowing tab strip at 1280 (${s0.sw} vs ${s0.cw})`);
        const next = page.getByTestId('nest-tabs-next');
        const prev = page.getByTestId('nest-tabs-prev');
        assert(await next.isVisible(), 'an overflowing tab strip must show a › arrow');
        assert(!(await prev.isVisible().catch(() => false)) || (await prev.isDisabled()), 'at the start the ‹ arrow is off');
        await next.click();
        await page.waitForFunction((l) => document.querySelector('.nest-sheet-tabs').scrollLeft > l + 20, s0.left, { timeout: 3000 });
        // The arrow follows the strip's scroll event, which the page handles a frame after scrollLeft changes.
        const prevOn = await page.waitForFunction(() => {
          const b = document.querySelector('[data-testid="nest-tabs-prev"]');
          return Boolean(b && !b.disabled);
        }, null, { timeout: 3000 }).then(() => true, () => false);
        assert(prevOn && (await prev.isVisible()), 'after scrolling the ‹ arrow works');
        await prev.click();
        await page.waitForFunction(() => document.querySelector('.nest-sheet-tabs').scrollLeft < 2, null, { timeout: 3000 });
        return `strip ${s0.cw}/${s0.sw} px, arrows scroll both ways`;
      });

      await recordStep('Sheet tabs', 'Select sheet 9', 'The active tab scrolls fully into view', async () => {
        await page.locator('#nest-tab-8').click();
        await page.waitForFunction(() => {
          const el = document.querySelector('.nest-sheet-tabs');
          const tab = el.querySelector('.nest-sheet-tab.active');
          const s = el.getBoundingClientRect();
          const t = tab.getBoundingClientRect();
          return t.left >= s.left - 1 && t.right <= s.right + 1;
        }, null, { timeout: 3000 });
        const active = await page.locator('.nest-sheet-tab.active').textContent();
        assert(/Sheet 9\b/.test(active), `the last physical tab is sheet 9, active tab "${active}"`);
        return `active tab "${active.trim()}" in view`;
      });

      await recordStep('Sheet tabs', 'Arrow to sheet 8', 'Only one physical sheet is selected', async () => {
        await page.locator('#nest-tab-8').press('ArrowLeft');
        await settle();
        assert(await page.locator('#nest-tab-7[aria-selected="true"]').count() === 1, 'Sheet 8 is selected');
        assert(await page.locator('.nest-sheet-tab[aria-selected="true"]').count() === 1, 'one selected tab');
        return 'Sheet 8';
      });

      await recordStep('Sheet tabs', 'At 1920 × 1080 select sheet 6', 'Only sheet 6 is active', async () => {
        const wide = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
        try {
          await wide.page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
          await openTwoMaterialNest(ctx, wide.page, 'tabs-wide.dxf');
          await wide.page.locator('#nest-tab-5').click();
          await waitRaf(wide.page);
          assert(await wide.page.locator('#nest-tab-5.active').count() === 1, 'Sheet 6 is active');
          assert(await wide.page.locator('.nest-sheet-tab[data-in-group]').count() === 0, 'No grouped tabs');
          return 'Sheet 6';
        } finally {
          await wide.context.close();
        }
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
