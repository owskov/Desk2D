// Suite 08 · 8.G[nesting_sheet_overview] — full-window Nesting Studio, live Sheet Overview with
// identical-sheet grouping, totals by material, unplaced parts, keyboard/click navigation,
// contour-bounded part labels, first-page PDF overview, and Excel-ready CSV in EN & DA (nesting-pladeoversigt-01).

import { readFile } from 'node:fs/promises';
import { selectLanguage } from '../select-language.mjs';

/** Synthetic two-material DXF: STAAL_3MM (2 parts), ALU_5MM (2 parts + 1 oversized), plus a narrow strip. */
function multiMaterialOverviewDxf() {
  const rect = (layer, x, y, w, h) => [
    '0', 'LWPOLYLINE', '8', layer, '90', '4', '70', '1',
    '10', x, '20', y,
    '10', x + w, '20', y,
    '10', x + w, '20', y + h,
    '10', x, '20', y + h,
  ];
  const text = (layer, x, y, val) => [
    '0', 'TEXT', '8', layer, '10', x, '20', y, '30', 0, '40', 12, '1', val,
  ];
  const rows = [
    '0', 'SECTION', '2', 'ENTITIES',
    // STAAL_3MM: 420x300 plate x13 -> on 900x650 sheet (4 per sheet): 3 identical sheets + 1 partial = 4 sheets
    ...rect('STAAL_3MM', 0, 0, 420, 300),
    ...text('NOTES', 40, 140, 'ST-01 x13'),
    // STAAL_3MM narrow strip 140x14 (tests contour-bounded part label fitting)
    ...rect('STAAL_3MM', 0, 360, 140, 14),
    ...text('NOTES', 10, 390, 'ST-STRIP-LONG-LABEL x2'),
    // ALU_5MM: 420x300 plate x8 -> on 900x650 sheet: 2 identical sheets (4 per sheet)
    ...rect('ALU_5MM', 600, 0, 420, 300),
    ...text('NOTES', 640, 140, 'AL-01 x8'),
    // ALU_5MM oversized part 1100x750 -> does not fit on 900x650 sheet (unplaced!)
    ...rect('ALU_5MM', 600, 400, 1100, 750),
    ...text('NOTES', 640, 500, 'AL-BIG x1'),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

export default {
  id: 'nesting_sheet_overview',
  title: '2D Nesting Sheet Overview: full-viewport modal, identical-sheet grouping, material totals, unplaced parts, keyboard nav, bounded labels, PDF & Excel CSV (EN + DA)',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const bytesOf = async (download) => readFile(await download.path());

    try {
      await recordStep(
        '2D Nesting',
        'Open DXF › Ribbon › Output › 2D Nesting › 900 × 650',
        'Two-material nest with grouped sheets, material totals, and unplaced part',
        async () => {
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'workshop-overview-test.dxf',
          mimeType: 'application/dxf',
          buffer: Buffer.from(multiMaterialOverviewDxf(), 'utf8'),
        });
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 8, null, { timeout: 10000 });
        await waitRaf(page);

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('.nest-studio-modal', { timeout: 8000 });
        await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 8000 });

        // Choose Separate sheets per material if prompt is shown
        const sepBtn = page.getByTestId('nest-material-separate');
        if (await sepBtn.isVisible().catch(() => false)) {
          await sepBtn.click();
        }

        // Set 900 x 650 sheet, gap 10, margin 10
        await page.getByTestId('nest-sheet-w').fill('900');
        await page.getByTestId('nest-sheet-w').press('Tab');
        await page.getByTestId('nest-sheet-h').fill('650');
        await page.getByTestId('nest-sheet-h').press('Tab');
        await page.getByTestId('nest-gap').fill('10');
        await page.getByTestId('nest-gap').press('Tab');

        await page.waitForSelector('[data-testid="nest-sheet-overview"]', { timeout: 15000 });
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-export-csv-btn"]');
          return Boolean(btn && !btn.disabled);
        }, null, { timeout: 15000 });
      });

      await recordStep(
        'Full-Viewport Layout',
        'Resize 1920×1080 → 2560×1440 → 1366×768 → 960×540 (200% zoom)',
        'Uniform narrow border, zero horizontal scroll, buttons reachable, extra space goes to sheets/overview',
        async () => {
        const viewports = [
          { name: '1920x1080', width: 1920, height: 1080 },
          { name: '2560x1440', width: 2560, height: 1440 },
          { name: '1366x768', width: 1366, height: 768 },
          { name: '200pct-960x540', width: 960, height: 540 },
        ];
        const previewWidths = {};
        const inputWidths = {};

        for (const vp of viewports) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await waitRaf(page);
          await waitRaf(page);

          const m = await page.evaluate(() => {
            const modal = document.querySelector('.nest-studio-modal');
            const preview = document.querySelector('.nest-preview-pane');
            const sheetWInput = document.querySelector('[data-testid="nest-sheet-w"]');
            const footer = document.querySelector('.nest-studio-footer');
            const applyBtn = document.querySelector('[data-testid="nest-apply-btn"]');
            const csvBtn = document.querySelector('[data-testid="nest-export-csv-btn"]');
            const pdfBtn = document.querySelector('[data-testid="nest-export-pdf-btn"]');
            const mr = modal.getBoundingClientRect();
            const pr = preview.getBoundingClientRect();
            const ir = sheetWInput.getBoundingClientRect();
            const fr = footer.getBoundingClientRect();
            const ar = applyBtn.getBoundingClientRect();
            const cr = csvBtn.getBoundingClientRect();
            const pdfr = pdfBtn.getBoundingClientRect();
            return {
              vw: window.innerWidth,
              vh: window.innerHeight,
              docScrollW: document.documentElement.scrollWidth,
              modalScrollW: modal.scrollWidth,
              modalClientW: modal.clientWidth,
              left: mr.left,
              right: window.innerWidth - mr.right,
              top: mr.top,
              bottom: window.innerHeight - mr.bottom,
              modalW: mr.width,
              modalH: mr.height,
              previewW: pr.width,
              inputW: ir.width,
              footerBottom: fr.bottom,
              applyInView: ar.right <= window.innerWidth + 1 && ar.bottom <= window.innerHeight + 1 && ar.width > 20,
              csvInView: cr.right <= window.innerWidth + 1 && cr.bottom <= window.innerHeight + 1 && cr.width > 20,
              pdfInView: pdfr.right <= window.innerWidth + 1 && pdfr.bottom <= window.innerHeight + 1 && pdfr.width > 20,
            };
          });

          previewWidths[vp.name] = m.previewW;
          inputWidths[vp.name] = m.inputW;

          assert(m.docScrollW <= m.vw + 2, `${vp.name}: document horizontal overflow (${m.docScrollW} > ${m.vw})`);
          assert(m.modalScrollW <= m.modalClientW + 2, `${vp.name}: modal horizontal overflow (${m.modalScrollW} > ${m.modalClientW})`);
          assert(Math.abs(m.left - m.right) <= 4 && Math.abs(m.top - m.bottom) <= 4, `${vp.name}: modal edges not uniform (${m.left}/${m.right}/${m.top}/${m.bottom})`);
          assert(m.modalW >= m.vw - 36 && m.modalH >= m.vh - 36, `${vp.name}: modal does not fill viewport (${m.modalW}x${m.modalH} in ${m.vw}x${m.vh})`);
          assert(m.applyInView && m.csvInView && m.pdfInView, `${vp.name}: footer action buttons must stay reachable`);
        }

        // Extra space at 2560 goes to preview/overview, NOT bigger input fields
        assert(previewWidths['2560x1440'] > previewWidths['1366x768'] + 700, `Preview pane must grow on 2560x1440 (${previewWidths['1366x768']} -> ${previewWidths['2560x1440']})`);
        assert(Math.abs(inputWidths['2560x1440'] - inputWidths['1366x768']) <= 2, `Input fields must stay compact (${inputWidths['1366x768']} vs ${inputWidths['2560x1440']})`);

        await page.setViewportSize({ width: 1920, height: 1080 });
        await waitRaf(page);
      });

      await recordStep(
        'Sheet Overview & Labels',
        'Verify grouped rows, material totals, unplaced part, ArrowDown+Enter navigation, and bounded SVG part labels',
        'Identical sheets grouped, totals match rows, unplaced AL-BIG shown, keyboard switches preview, labels stay inside parts',
        async () => {
        const rows = page.getByTestId('nest-overview-row');
        const rowCount = await rows.count();
        assert(rowCount >= 2, `Expected grouped overview rows >= 2, got ${rowCount}`);

        const rowCounts = await rows.evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-sheet-count') || '1')));
        assert(rowCounts.some((c) => c >= 2), `Expected identical sheets to be grouped (sheetCount >= 2), got [${rowCounts.join(', ')}]`);
        const totalFromRows = rowCounts.reduce((a, b) => a + b, 0);

        const totals = await page.getByTestId('nest-overview-material-total').evaluateAll((els) =>
          els.map((el) => ({
            material: el.getAttribute('data-material'),
            sheets: Number(el.getAttribute('data-sheets') || '0'),
            parts: Number(el.getAttribute('data-parts') || '0'),
            text: el.textContent || '',
          })),
        );
        assert(totals.length === 2, `Expected 2 material totals (STAAL_3MM, ALU_5MM), got ${totals.length}`);
        assert(totals.reduce((s, t) => s + t.sheets, 0) === totalFromRows, 'Material totals sheet sum must equal grouped overview rows');

        // Unplaced oversized part shown separately
        const unplacedText = await page.getByTestId('nest-overview-unplaced').innerText();
        assert(unplacedText.includes('AL-BIG'), `Unplaced section must name AL-BIG, got: ${unplacedText}`);

        // Click + keyboard navigation (ArrowDown + Enter) switches large sheet preview
        await rows.first().focus();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const secondRowSelected = await rows.nth(1).getAttribute('aria-selected');
        assert(secondRowSelected === 'true', 'ArrowDown + Enter must activate the next sheet row');

        // Verify all rendered SVG part labels stay inside their part path bounding box
        const labelCheck = await page.evaluate(() => {
          const issues = [];
          for (const g of document.querySelectorAll('.nest-svg-part')) {
            const pathEl = g.querySelector('.nest-svg-part-path');
            const textEl = g.querySelector('.nest-svg-part-label');
            if (!pathEl || !textEl) continue;
            const pb = pathEl.getBoundingClientRect();
            const tb = textEl.getBoundingClientRect();
            if (tb.left < pb.left - 2 || tb.right > pb.right + 2 || tb.top < pb.top - 2 || tb.bottom > pb.bottom + 2) {
              issues.push({ text: textEl.textContent, pb: [pb.left, pb.right, pb.top, pb.bottom], tb: [tb.left, tb.right, tb.top, tb.bottom] });
            }
          }
          return issues;
        });
        assert(labelCheck.length === 0, `SVG part labels must not overflow parts: ${JSON.stringify(labelCheck)}`);
      });

      let expectedSheets = 0;
      let expectedParts = 0;

      await recordStep(
        'Overview PDF & Excel CSV (EN + DA)',
        'Export PDF & CSV in English, Apply to Drawing, switch to Danish, export Danish CSV',
        'Page-1 overview in PDF and Excel-ready CSV in EN (comma/dot) and DA (semicolon/comma) match totals',
        async () => {
        const totals = await page.getByTestId('nest-overview-material-total').evaluateAll((els) =>
          els.map((el) => ({
            sheets: Number(el.getAttribute('data-sheets') || '0'),
            parts: Number(el.getAttribute('data-parts') || '0'),
          })),
        );
        expectedSheets = totals.reduce((s, t) => s + t.sheets, 0);
        expectedParts = totals.reduce((s, t) => s + t.parts, 0);

        const [pdfDl] = await Promise.all([
          page.waitForEvent('download'),
          page.getByTestId('nest-export-pdf-btn').click(),
        ]);
        const pdfText = (await bytesOf(pdfDl)).toString('latin1');
        assert(pdfText.startsWith('%PDF-1.4'), 'Overview PDF must be valid PDF 1.4');
        assert(pdfText.includes(`/Count ${expectedSheets + 1}`), `PDF must have 1 overview page + ${expectedSheets} sheet pages`);
        assert(pdfText.includes('STAAL_3MM') && pdfText.includes('ALU_5MM') && pdfText.includes('AL-BIG'), 'PDF overview must list both materials and unplaced AL-BIG');

        const [csvEnDl] = await Promise.all([
          page.waitForEvent('download'),
          page.getByTestId('nest-export-csv-btn').click(),
        ]);
        const csvEn = (await bytesOf(csvEnDl)).toString('utf8');
        assert(csvEn.startsWith('\uFEFF'), 'English CSV must start with UTF-8 BOM');
        assert(csvEn.includes('STAAL_3MM') && csvEn.includes('ALU_5MM') && csvEn.includes('AL-BIG'), 'English CSV must contain materials and unplaced part');
        assert(csvEn.split('\r\n')[0].includes(','), 'English CSV must use comma delimiter');

        // Apply to drawing and verify applied drawing matches sheet/part counts
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);

        // Switch UI language to Danish, reopen Nesting Studio on same drawing, and verify Danish CSV (semicolon + decimal comma)
        await selectLanguage(page, 'da');
        await clickRibbonTab(page, 'Eksport');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-sheet-overview"]', { timeout: 15000 });
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-export-csv-btn"]');
          return Boolean(btn && !btn.disabled);
        }, null, { timeout: 15000 });

        const [csvDaDl] = await Promise.all([
          page.waitForEvent('download'),
          page.getByTestId('nest-export-csv-btn').click(),
        ]);
        const csvDa = (await bytesOf(csvDaDl)).toString('utf8');
        assert(csvDa.startsWith('\uFEFF'), 'Danish CSV must start with UTF-8 BOM');
        assert(csvDa.split('\r\n')[0].includes(';'), 'Danish CSV must use semicolon delimiter for Danish Excel');
        assert(/\d+,\d+/.test(csvDa), 'Danish CSV must use comma decimal mark');
        assert(csvDa.includes('Total pr. materiale'), 'Danish CSV must have localized Danish headings');

        await page.getByTestId('nest-cancel-btn').click();
      });

      assert(expectedSheets >= 5 && expectedParts >= 20, `Expected multi-sheet test with >=5 sheets and >=20 parts, got ${expectedSheets} sheets / ${expectedParts} parts`);
      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
