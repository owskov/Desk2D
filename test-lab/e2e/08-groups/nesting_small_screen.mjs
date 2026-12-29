// Suite 08 · 8.G[nesting_small_screen] — 2D Nesting on a small screen (nesting-tal-finpuds-01 D).
// Two materials on 9 sheets (see ../nest-two-materials.mjs). Facit: at 1280 × 720, after a ZIP export with a long file
// name, the status text stays inside its box and clear of the export note. At 200 % zoom on 1280 × 720 (640 × 360 CSS
// pixels) the work area keeps room, an overview row can be scrolled to and chosen, and Apply stays reachable.

import { openTwoMaterialNest } from '../nest-two-materials.mjs';

export default {
  id: 'nesting_small_screen',
  title: '2D Nesting on small screens: status clear of the export note at 1280 × 720, usable overview at 200 % zoom',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const settle = async () => { await waitRaf(page); await waitRaf(page); };

    try {
      await recordStep('2D Nesting', 'Open DXF › Ribbon › Output › 2D Nesting › 1000 × 600 at 1280 × 720', 'Two materials on 9 sheets', async () => {
        const n = await openTwoMaterialNest(ctx, page, 'workshoporder_2026_customer_steel_and_aluminium_parts.dxf');
        assert(n === 9, `expected 9 sheets, got ${n}`);
        return `${n} sheets`;
      });

      await recordStep('Small screen', '1280 × 720 › Export DXF (ZIP)', 'The status text stays inside its box and clear of the export note', async () => {
        await Promise.all([page.waitForEvent('download'), page.getByTestId('nest-export-dxf-btn').click()]);
        await settle();
        const m = await page.evaluate(() => {
          const s = document.querySelector('[data-testid="nest-status"]');
          const n = document.querySelector('[data-testid="nest-export-sheets-note"]');
          const sr = s.getBoundingClientRect();
          const nr = n.getBoundingClientRect();
          const ox = Math.max(0, Math.min(sr.right, nr.right) - Math.max(sr.left, nr.left));
          const oy = Math.max(0, Math.min(sr.bottom, nr.bottom) - Math.max(sr.top, nr.top));
          return { overlap: Math.round(ox * oy), sw: s.scrollWidth, cw: s.clientWidth, sh: s.scrollHeight, ch: s.clientHeight, text: s.textContent, title: s.getAttribute('title') ?? '' };
        });
        assert(/\.zip/.test(m.text), `status should name the ZIP, got "${m.text.slice(0, 120)}"`);
        assert(m.sw <= m.cw + 1, `status text overflows its box sideways (${m.sw} > ${m.cw})`);
        assert(m.overlap === 0, `status text overlaps the export note (${m.overlap} px²)`);
        assert(m.sh <= m.ch + 1 || m.title === m.text, 'a clipped status keeps the full text in its tooltip');
        return `overflow ${m.sw - m.cw} px, overlap 0`;
      });

      await recordStep('Small screen', '640 × 360 (1280 × 720 at 200 %) › scroll to the overview › click a row › scroll to Apply', 'The work area keeps room; the overview can be used; Apply stays reachable', async () => {
        await page.setViewportSize({ width: 640, height: 360 });
        await settle();
        const bodyH = await page.evaluate(() => Math.round(document.querySelector('.nest-studio-body').getBoundingClientRect().height));
        assert(bodyH >= 220, `the work area must keep room at 640 × 360, got ${bodyH} px`);
        const row = page.getByTestId('nest-overview-row').nth(1);
        await row.scrollIntoViewIfNeeded();
        const r = await row.boundingBox();
        assert(r && r.y >= 0 && r.y + r.height <= 360, `the row must come on screen: ${JSON.stringify(r)}`);
        await row.click();
        await settle();
        assert((await row.getAttribute('aria-selected')) === 'true', 'the overview row must be clickable at 640 × 360');
        const apply = page.getByTestId('nest-apply-btn');
        await apply.scrollIntoViewIfNeeded();
        const a = await apply.boundingBox();
        assert(a && a.y >= 0 && a.y + a.height <= 360 && a.x >= 0 && a.x + a.width <= 640, `Apply must be reachable: ${JSON.stringify(a)}`);
        const docScrollW = await page.evaluate(() => document.documentElement.scrollWidth);
        assert(docScrollW <= 642, `no sideways page scroll at 640 (${docScrollW})`);
        return `work area ${bodyH} px, row and Apply reachable`;
      });

      await recordStep('Small screen', 'Back to 1920 × 1080', 'The normal layout returns: no scrolling needed for Apply', async () => {
        await page.setViewportSize({ width: 1920, height: 1080 });
        await settle();
        const m = await page.evaluate(() => {
          const modal = document.querySelector('.nest-studio-modal');
          const a = document.querySelector('[data-testid="nest-apply-btn"]').getBoundingClientRect();
          return { scroll: modal.scrollHeight - modal.clientHeight, applyBottom: a.bottom };
        });
        assert(m.scroll <= 1 && m.applyBottom <= 1080, `1920 × 1080 must fit without scrolling: ${JSON.stringify(m)}`);
        await page.getByTestId('nest-cancel-btn').click();
        return 'fits';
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
