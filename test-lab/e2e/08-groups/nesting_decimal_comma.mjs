// Suite 08 · 8.G[nesting_decimal_comma] — numbers in 2D Nesting follow the language (nesting-tal-finpuds-01 C).
// Two materials on 9 sheets in Danish (see ../nest-two-materials.mjs). Facit: the utilization and scrap in the KPI bar,
// the preview's sheet title and its sheet sizes use a decimal comma, as the overview already did; English keeps points.

import { selectLanguage } from '../select-language.mjs';
import { openTwoMaterialNest } from '../nest-two-materials.mjs';

export default {
  id: 'nesting_decimal_comma',
  title: '2D Nesting: decimal comma in utilization, preview sheet title and sizes in Danish; points in English',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const readNumbers = () => page.evaluate(() => ({
      kpi: [...document.querySelectorAll('.nest-kpi-val')].slice(2, 4).map((e) => e.textContent).join(' | '),
      title: document.querySelector('.nest-svg-sheet-title')?.textContent ?? '',
      dims: [...document.querySelectorAll('.nest-svg-dim')].map((e) => e.textContent).join(' | '),
    }));

    try {
      await recordStep('Decimal comma', 'Language Dansk › Eksport › 2D Nesting', 'Utilization, sheet title and sizes use a decimal comma', async () => {
        await selectLanguage(page, 'da');
        const n = await openTwoMaterialNest(ctx, page, 'komma.dxf', 'Eksport');
        assert(n === 9, `expected 9 sheets, got ${n}`);
        await page.getByTestId('nest-overview-row').nth(1).click();
        await waitRaf(page);
        const t = await readNumbers();
        assert(/\d+,\d%.*\|.*\d+,\d%/.test(t.kpi) && !/\d\.\d/.test(t.kpi), `Danish utilization and scrap must use a decimal comma: ${t.kpi}`);
        assert(/\d+,\d%/.test(t.title) && !/\d\.\d/.test(t.title), `Danish sheet title must use a decimal comma: ${t.title}`);
        assert(/1000,0 mm/.test(t.dims) && !/\d\.\d/.test(t.dims), `Danish sheet sizes must use a decimal comma: ${t.dims}`);
        await page.getByTestId('nest-cancel-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 8000 });
        return `${t.kpi} · ${t.title} · ${t.dims}`;
      });

      await recordStep('Decimal point', 'Language English › 2D Nesting', 'English keeps decimal points', async () => {
        await selectLanguage(page, 'en');
        await ctx.clickRibbonTab(page, 'Output');
        await ctx.clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForFunction(() => document.querySelector('.nest-svg-sheet-title'), null, { timeout: 20000 });
        await waitRaf(page);
        const t = await readNumbers();
        assert(/\d+\.\d%/.test(t.kpi) && /\d+\.\d%/.test(t.title) && /1000\.0 mm/.test(t.dims), `English numbers: ${JSON.stringify(t)}`);
        await page.getByTestId('nest-cancel-btn').click();
        return `${t.kpi} · ${t.title}`;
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
