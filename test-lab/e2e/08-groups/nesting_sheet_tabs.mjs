// Suite 08 · 8.G[nesting_sheet_tabs] — the sheet tab strip in 2D Nesting (nesting-tal-finpuds-01 B).
// Two materials on 9 sheets at 1280 × 720 (see ../nest-two-materials.mjs). Facit: a strip too narrow for all tabs shows
// › / ‹ arrows that scroll it, the active tab scrolls fully into view when an overview row is chosen, and clicking a
// row of identical sheets marks all of its sheets.

import { openTwoMaterialNest, readOverviewRows } from '../nest-two-materials.mjs';

export default {
  id: 'nesting_sheet_tabs',
  title: '2D Nesting tab strip: arrows when tabs are hidden, active tab scrolls into view, a grouped row marks all its sheets',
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

      await recordStep('Sheet tabs', 'Overview › click the last row', 'The active tab scrolls fully into view', async () => {
        await page.getByTestId('nest-overview-row').last().click();
        await page.waitForFunction(() => {
          const el = document.querySelector('.nest-sheet-tabs');
          const tab = el.querySelector('.nest-sheet-tab.active');
          const s = el.getBoundingClientRect();
          const t = tab.getBoundingClientRect();
          return t.left >= s.left - 1 && t.right <= s.right + 1;
        }, null, { timeout: 3000 });
        const active = await page.locator('.nest-sheet-tab.active').textContent();
        assert(/Sheet 9\b/.test(active), `the last row is sheet 9, active tab "${active}"`);
        return `active tab "${active.trim()}" in view`;
      });

      await recordStep('Sheet tabs', 'Overview › click a row of identical sheets', 'All sheets of the row are marked', async () => {
        const rows = await readOverviewRows(page);
        const gi = rows.findIndex((r) => r.count > 1);
        assert(gi >= 0, 'needs a grouped row');
        await page.getByTestId('nest-overview-row').nth(gi).click();
        await settle();
        const marked = await page.locator('.nest-sheet-tab[data-in-group="true"]').evaluateAll((els) => els.map((el) => Number(el.id.replace('nest-tab-', '')) + 1));
        marked.sort((a, b) => a - b);
        assert(JSON.stringify(marked) === JSON.stringify(rows[gi].numbers), `clicking "${rows[gi].label}" must mark sheets ${rows[gi].numbers}, marked ${marked}`);
        assert((await page.getByTestId('nest-overview-row').nth(gi).getAttribute('aria-selected')) === 'true', 'the grouped row stays selected');
        const single = rows.findIndex((r) => r.count === 1);
        await page.getByTestId('nest-overview-row').nth(single).click();
        await settle();
        const after = await page.locator('.nest-sheet-tab[data-in-group="true"]').count();
        assert(after === 0, `a single sheet marks no group, got ${after}`);
        return `"${rows[gi].label}" marks ${marked.join(', ')}`;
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
