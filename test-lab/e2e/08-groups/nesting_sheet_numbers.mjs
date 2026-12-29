// Suite 08 · 8.G[nesting_sheet_numbers] — one number per physical sheet in 2D Nesting (nesting-tal-finpuds-01 A).
// Two materials on 9 sheets (see ../nest-two-materials.mjs). Facit: the overview rows, tabs, PDF pages, CSV rows, DXF
// file names and the drawn sheet titles use the same global numbers 1..9 (aluminium continues after steel, never a
// second "Sheet 1"), identical sheets show their numbers ("Sheet 1–4 (identical)"), and reopening gives the same numbers.

import { readFile } from 'node:fs/promises';
import { openTwoMaterialNest, readOverviewRows, waitNestFresh } from '../nest-two-materials.mjs';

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
/** Facit for a list of sheet numbers: 1–4, 6. */
const listText = (nums) => {
  const s = [...nums].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j > i ? `${s[i]}–${s[j]}` : String(s[i]));
    i = j + 1;
  }
  return parts.join(', ');
};

export default {
  id: 'nesting_sheet_numbers',
  title: '2D Nesting: one number per sheet in overview, tabs, drawing, PDF, CSV and DXF file names, also after reopening',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const bytesOf = async (download) => readFile(await download.path());
    let sheetCount = 0;
    let rowsBefore = [];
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

      await recordStep('Sheet numbers', 'Overview rows and tabs', 'One global number per sheet; identical sheets show their numbers', async () => {
        const rows = await readOverviewRows(page);
        rowsBefore = rows;
        const all = rows.flatMap((r) => r.numbers).sort((a, b) => a - b);
        assert(JSON.stringify(all) === JSON.stringify(range(sheetCount)), `overview numbers must be 1..${sheetCount} once each, got ${JSON.stringify(rows)}`);
        assert(rows.some((r) => r.count > 1), 'the job must have identical sheets');
        for (const r of rows) {
          assert(r.numbers.length === r.count, `row ${r.label}: ${r.numbers.length} numbers for ${r.count} sheets`);
          const want = r.count > 1 ? `Sheet ${listText(r.numbers)} (identical)` : `Sheet ${r.numbers[0]}`;
          assert(r.label === want, `row label "${r.label}", facit "${want}"`);
        }
        const steelMax = Math.max(...rows.filter((r) => r.material.startsWith('STEEL')).flatMap((r) => r.numbers));
        const aluMin = Math.min(...rows.filter((r) => r.material.startsWith('ALU')).flatMap((r) => r.numbers));
        assert(aluMin === steelMax + 1, `aluminium must continue after steel (steel ..${steelMax}, aluminium ${aluMin}..)`);
        const tabs = await readTabNames();
        tabsBefore = tabs;
        tabs.forEach((t, i) => assert(new RegExp(`Sheet ${i + 1}$`).test(t), `tab ${i + 1} reads "${t}"`));
        return rows.map((r) => r.label).join(' | ');
      });

      await recordStep('Exports', 'Export PDF › Export CSV › Export DXF (ZIP)', 'Same numbers in PDF pages, CSV rows and DXF file names', async () => {
        const [pdfDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('nest-export-pdf-btn').click()]);
        const pdf = (await bytesOf(pdfDl)).toString('latin1');
        for (const n of range(sheetCount)) assert(pdf.includes(`Sheet ${n} / ${sheetCount}`), `PDF page header "Sheet ${n} / ${sheetCount}" missing`);
        const [csvDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('nest-export-csv-btn').click()]);
        const csvFirst = (await bytesOf(csvDl)).toString('utf8').replace(/^\uFEFF/, '').split('\r\n').slice(1, 1 + rowsBefore.length)
          .map((l) => (l.startsWith('"') ? l.slice(1, l.indexOf('"', 1)) : l.split(',')[0]));
        assert(JSON.stringify(csvFirst) === JSON.stringify(rowsBefore.map((r) => r.label)), `CSV sheet column ${JSON.stringify(csvFirst)} vs window ${JSON.stringify(rowsBefore.map((r) => r.label))}`);
        const [zipDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('nest-export-dxf-btn').click()]);
        const names = zipNames(await bytesOf(zipDl));
        const nums = names.map((n) => Number(/sheet_(\d+)\.dxf$/.exec(n)?.[1])).sort((a, b) => a - b);
        assert(JSON.stringify(nums) === JSON.stringify(range(sheetCount)), `DXF names must be sheet_1..sheet_${sheetCount}: ${names.join(', ')}`);
        const aluNums = names.filter((n) => n.includes('ALU_5MM')).map((n) => Number(/sheet_(\d+)\.dxf$/.exec(n)[1])).sort((a, b) => a - b);
        const aluRows = rowsBefore.filter((r) => r.material.startsWith('ALU')).flatMap((r) => r.numbers).sort((a, b) => a - b);
        assert(JSON.stringify(aluNums) === JSON.stringify(aluRows), `aluminium DXF files ${aluNums} vs overview ${aluRows}`);
        const status = await page.getByTestId('nest-status').textContent();
        for (const n of aluRows) assert(new RegExp(`sheet ${n}: \\d`).test(status), `export message must count sheet ${n}: ${status}`);
        return names.join(', ');
      });

      await recordStep('Drawing', 'Apply to drawing › reopen 2D Nesting', 'Drawn sheet titles and the reopened overview keep the numbers', async () => {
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
        // Reopened on the laid-out copies, every sheet keeps its material and number (the copies are separate parts
        // now, so identical sheets may be listed one by one).
        const again = await readOverviewRows(page);
        const byNumber = (rows) => rows.flatMap((r) => r.numbers.map((n) => `${n}:${r.material}`)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
        assert(JSON.stringify(byNumber(again)) === JSON.stringify(byNumber(rowsBefore)),
          `reopened overview ${JSON.stringify(byNumber(again))} vs ${JSON.stringify(byNumber(rowsBefore))}`);
        const tabsAgain = await readTabNames();
        assert(JSON.stringify(tabsAgain) === JSON.stringify(tabsBefore), `reopened tabs ${JSON.stringify(tabsAgain)} vs ${JSON.stringify(tabsBefore)}`);
        await page.getByTestId('nest-cancel-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 8000 });
        return `titles ${titles.join(',')}; reopened ${again.map((r) => r.label).join(' | ')}`;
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
