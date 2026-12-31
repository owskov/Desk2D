// Suite 08 · 8.G[nesting_sheet_numbers] — one number per physical sheet in 2D Nesting (nesting-tal-finpuds-01 A).
// Sheet tabs, titles and DXF names use global numbers across materials.

import { readFile } from 'node:fs/promises';
import { openTwoMaterialNest, waitNestFresh } from '../nest-two-materials.mjs';

/** Entry names of a stored (method 0) PKZIP archive, read without the Desk2D zip code. */
function zipNames(buf) {
  const names = [];
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    names.push(buf.subarray(p + 30, p + 30 + nameLen).toString('utf8'));
    p += 30 + nameLen + extraLen + size;
  }
  return names;
}

const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

export default {
  id: 'nesting_sheet_numbers',
  title: '2D Nesting: one number per sheet in tabs, drawing and DXF file names, also after reopening',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const bytesOf = async (download) => readFile(await download.path());
    let sheetCount = 0;
    let tabsBefore = [];
    /** Tab texts without the utilization, e.g. "ALU_5MM · Sheet 6". */
    const readTabNames = () => page.locator('.nest-sheet-tab[id^="nest-tab-"]:not(#nest-tab-all)').evaluateAll((els) =>
      els.map((el) => (el.textContent ?? '').replace(/\(\d+%\)/, '').trim()));

    try {
      await recordStep('2D Nesting', 'Open DXF › Ribbon › Output › 2D Nesting › Separate sheets › 1000 × 600', 'Two materials on 9 sheets', async () => {
        sheetCount = await openTwoMaterialNest(ctx, page);
        assert(sheetCount === 9, `expected 9 sheets, got ${sheetCount}`);
        return `${sheetCount} sheets`;
      });

      await recordStep('Sheet numbers', 'Read the tabs', 'One global number per sheet across both materials', async () => {
        const tabs = await readTabNames();
        tabsBefore = tabs;
        tabs.forEach((t, i) => assert(new RegExp(`Sheet ${i + 1}$`).test(t), `tab ${i + 1} reads "${t}"`));
        assert(tabs.slice(0, 5).every(t => t.startsWith('STEEL_3MM')) && tabs.slice(5).every(t => t.startsWith('ALU_5MM')), JSON.stringify(tabs));
        return tabs.join(' | ');
      });

      await recordStep('Exports', 'Export DXF (ZIP)', 'Same numbers in tabs and DXF file names', async () => {
        const [zipDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('nest-export-dxf-btn').click()]);
        const names = zipNames(await bytesOf(zipDl));
        const nums = names.map((n) => Number(/sheet_(\d+)\.dxf$/.exec(n)?.[1])).sort((a, b) => a - b);
        assert(JSON.stringify(nums) === JSON.stringify(range(sheetCount)), `DXF names must be sheet_1..sheet_${sheetCount}: ${names.join(', ')}`);
        const aluNums = names.filter((n) => n.includes('ALU_5MM')).map((n) => Number(/sheet_(\d+)\.dxf$/.exec(n)[1])).sort((a, b) => a - b);
        const aluRows = tabsBefore.flatMap((t, i) => t.startsWith('ALU') ? [i + 1] : []);
        assert(JSON.stringify(aluNums) === JSON.stringify(aluRows), `aluminium DXF files ${aluNums} vs tabs ${aluRows}`);
        const status = await page.getByTestId('nest-status').textContent();
        for (const n of aluRows) assert(new RegExp(`sheet ${n}: \\d`).test(status), `export message must count sheet ${n}: ${status}`);
        return names.join(', ');
      });

      await recordStep('Drawing', 'Apply to drawing › reopen 2D Nesting', 'Drawn sheet titles and the reopened tabs keep the numbers', async () => {
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        const titles = (await getActiveDoc(page)).entities
          .filter((e) => e.type === 'text' && /SHEET \d+/.test(e.text ?? ''))
          .map((e) => Number(/SHEET (\d+)/.exec(e.text)[1]))
          .sort((a, b) => a - b);
        assert(JSON.stringify(titles) === JSON.stringify(range(sheetCount)), `drawn titles must be SHEET 1..${sheetCount}, got ${titles}`);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await waitNestFresh(page);
        await waitRaf(page);
        // Compare both number and material after reopening.
        const tabsAgain = await readTabNames();
        assert(JSON.stringify(tabsAgain) === JSON.stringify(tabsBefore), `reopened tabs ${JSON.stringify(tabsAgain)} vs ${JSON.stringify(tabsBefore)}`);
        await page.getByTestId('nest-cancel-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 8000 });
        return `titles ${titles.join(',')}; reopened ${tabsAgain.join(' | ')}`;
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
