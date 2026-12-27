import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectLanguage } from '../select-language.mjs';

// tabel-formler-01: Table formulas with decimal commas, unambiguous units & thousands,
// strict #VALUE! on unreadable/non-numeric cells, semicolon/comma args, and parity
// across screen, .f2d, DXF, DWG, PDF, and CSV in Danish (da), German (de), and English (en).

function pdfTextStrings(buf) {
  const raw = buf.toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out = [];
  for (const stream of streams) {
    if (!/\bTj\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let prev = '';
    for (const t of toks) {
      if (t === 'Tj' && prev.startsWith('(') && prev.endsWith(')')) {
        out.push(
          prev
            .slice(1, -1)
            .replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
            .replace(/\\([()\\])/g, '$1'),
        );
      }
      prev = t;
    }
  }
  return out;
}

export default {
  id: 'table_formulas_comma',
  title: 'Table formulas with decimal commas, units, thousands, #VALUE! errors, and export parity (da/de/en)',
  commands: ['TABLE', 'PROPERTIES', 'SAVEAS', 'PLOT'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf, recordStep } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-table-comma-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    page.setDefaultTimeout(12000);

    const waitModal = () => page.waitForFunction(() => Boolean(document.querySelector('.modal-card')), null, { timeout: 5000 });
    const waitNoModal = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 5000 });
    const waitNoCmd = () => page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 5000 });

    const confirmDownloadDialog = async () => {
      const verified = page.getByTestId('file-notice-download-verified');
      if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
      const confirm = page.getByTestId('confirm-dialog-confirm');
      if (await confirm.isVisible().catch(() => false)) await confirm.click().catch(() => {});
    };

    const fillAndPlaceTable = async ({ title, rowsData, worldX, worldY }) => {
      await submitCli(page, 'TABLE');
      await waitModal();
      const modal = page.locator('.modal-card');
      // Title input is the first plain text input in modal-body
      await modal.locator('.modal-body input[type="text"]').first().fill(title);
      const numInputs = modal.locator('.modal-body input[type="number"], .modal-body input[data-number-input]');
      const rowsInput = numInputs.nth(0);
      const colsInput = numInputs.nth(1);
      await rowsInput.fill(String(rowsData.length));
      await rowsInput.press('Enter');
      await colsInput.fill(String(rowsData[0].length));
      await colsInput.press('Enter');
      await waitRaf(page);
      const tableRows = modal.locator('.help-table tbody tr');
      for (let r = 0; r < rowsData.length; r++) {
        const cellInputs = tableRows.nth(r).locator('input');
        for (let c = 0; c < rowsData[r].length; c++) {
          await cellInputs.nth(c).fill(rowsData[r][c]);
        }
      }
      await modal.locator('.modal-footer .btn-primary').click();
      await waitNoModal();
      await waitRaf(page);
      const pt = await worldToPagePoint(page, worldX, worldY);
      await page.mouse.click(pt.x, pt.y);
      await waitNoCmd();
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));

      await recordStep('Danish TABLE with decimal commas, thousands, error recovery & exports', 'Language DA › TABLE › Properties › CSV/.f2d/DXF/DWG/PDF', 'L3 DA workflow', async () => {
        await selectLanguage(page, 'da');
        // Check the actual canvas text as well as the document and file contents.
        await page.evaluate(() => {
          const proto = CanvasRenderingContext2D.prototype;
          const draw = proto.fillText;
          window.tableText = new Set();
          proto.fillText = function (text, ...args) {
            if (this.canvas.isConnected) window.tableText.add(text);
            return draw.call(this, text, ...args);
          };
          window.restoreTableText = () => { proto.fillText = draw; };
        });
        await fillAndPlaceTable({
          title: 'Stykliste DA',
          rowsData: [
            ['Emne', 'Pris', 'Længde'],
            ['Plade A', '1.250,00', '12,5'],
            ['Plade B', '750,50', '4,5'],
            ['Sum', '=SUM(B2:B3)', '=SUM(C2:C3)'],
            ['120 mm', '2 cm', '=A5/B5'],
            ['1 MPa', '1 mPa', '=SUM(A6:B6)'],
            ['1 MW', '1 mW', '=A7+B7'],
            ['12 cm', '20 mm', '=A8*B8'],
            ['120 mm', '20 mm', '=A9/B9'],
          ],
          worldX: 0,
          worldY: 80,
        });

        let doc = await getActiveDoc(page);
        let tbl = doc.entities.find((e) => e.type === 'table' && e.title === 'Stykliste DA');
        assert(tbl, 'Danish table was not created');
        const checkUnits = (table) => {
          const values = table.cells.slice(4).map((row) => row[2]);
          assert(values.join('|') === '#VALUE!|#VALUE!|#VALUE!|#VALUE!|6', `Unit results: ${values}`);
        };
        checkUnits(tbl);
        const painted = await page.evaluate(() => {
          window.restoreTableText();
          return [...window.tableText];
        });
        assert(['120 mm', '#VALUE!', '6'].every((s) => painted.includes(s)), `Canvas missing unit results: ${painted}`);
        assert(tbl.cells[3][1] === '2000,50', `Expected Danish sum 2000,50, got "${tbl.cells[3][1]}"`);
        assert(tbl.cells[3][2] === '17', `Expected Fund 7 sum 17 (not 0), got "${tbl.cells[3][2]}"`);

        // Select the table and test Properties live editing: text -> #VALUE!, ambiguous 1,250 -> #VALUE!, 4,5 -> 17
        const clickPt = await worldToPagePoint(page, tbl.position.x + tbl.colWidths[0] * 0.5, tbl.position.y - tbl.textHeight);
        await page.mouse.click(clickPt.x, clickPt.y);
        await waitRaf(page);
        const props = page.locator('[data-side-panel="props"]');
        if (!(await props.isVisible().catch(() => false))) {
          await page.keyboard.press('Control+1');
          await props.waitFor({ state: 'visible', timeout: 4000 });
        }
        const cellC3 = props.locator('[data-dblclick-field="cell-2-2"]');
        assert(await cellC3.inputValue() === '4,5', 'C3 must start with the original 4,5');
        await cellC3.fill('TBD');
        await cellC3.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        tbl = doc.entities.find((e) => e.type === 'table' && e.title === 'Stykliste DA');
        assert(tbl.cells[3][2] === '#VALUE!', `Non-numeric cell "TBD" must give #VALUE!, got "${tbl.cells[3][2]}"`);

        await cellC3.fill('1,250');
        await cellC3.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        tbl = doc.entities.find((e) => e.type === 'table' && e.title === 'Stykliste DA');
        assert(tbl.cells[3][2] === '#VALUE!', `Ambiguous "1,250" must give #VALUE!, got "${tbl.cells[3][2]}"`);

        await cellC3.fill('4,5');
        await cellC3.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        tbl = doc.entities.find((e) => e.type === 'table' && e.title === 'Stykliste DA');
        assert(tbl.cells[3][2] === '17', `Restoring 4,5 must recover sum 17, got "${tbl.cells[3][2]}"`);

        // Export Table CSV and check RFC-4180 values match screen
        const [csvDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 10000 }),
          props.locator('.prop-table-fields > button').click(),
        ]);
        const csvText = fs.readFileSync(await csvDl.path(), 'utf8');
        assert(csvText.includes('"2000,50"') && /,17(?:\r?\n|$)/.test(csvText), `CSV mismatch: ${csvText}`);

        // Save As .f2d, DXF, and DWG via Save As dialog
        const saveAs = async (name, fmt) => {
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill(name);
          await page.getByTestId(`save-as-fmt-${fmt}`).click();
          const dlPromise = page.waitForEvent('download', { timeout: 15000 });
          await page.getByTestId('save-as-confirm-btn').click();
          // DWG may ask a loss-confirmation dialog because tables lower to lines+text in DWG
          const dl = await Promise.race([
            dlPromise,
            (async () => {
              await page.waitForTimeout(600);
              const confirmBtn = page.getByTestId('confirm-dialog-confirm');
              if (await confirmBtn.isVisible().catch(() => false)) {
                await confirmBtn.click();
              }
              return dlPromise;
            })(),
          ]);
          const outPath = path.join(tmp, `${name}.${fmt}`);
          await dl.saveAs(outPath);
          await page.waitForTimeout(250);
          await confirmDownloadDialog();
          return outPath;
        };

        const f2dPath = await saveAs('tabel_da', 'f2d');
        const dxfPath = await saveAs('tabel_da', 'dxf');
        const dwgPath = await saveAs('tabel_da', 'dwg');

        const dxfText = fs.readFileSync(dxfPath, 'utf8');
        assert(dxfText.split(/\r?\n/).filter((s) => s === '#VALUE!').length === 4, 'DXF lost unit errors');
        assert(dxfText.includes('2000,50') && (dxfText.includes('\n17\n') || dxfText.includes('\r\n17\r\n')), 'DXF missing evaluated Danish formula results');
        assert(fs.statSync(dwgPath).size > 200, 'DWG export produced empty file');

        // Plot PDF and check vector PDF text stream contains exact evaluated values
        await submitCli(page, 'PLOT');
        await waitModal();
        const [pdfDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.locator('.modal-card .modal-footer .btn-primary').click(),
        ]);
        const pdfRuns = pdfTextStrings(fs.readFileSync(await pdfDl.path()));
        assert(pdfRuns.filter((s) => s === '#VALUE!').length === 4, 'PDF lost unit errors');
        assert(pdfRuns.includes('2000,50') && pdfRuns.includes('17'), `PDF missing Danish formula results: ${JSON.stringify(pdfRuns)}`);
        await waitNoModal();
        await page.waitForTimeout(250);
        await confirmDownloadDialog();

        // Reopen .f2d and verify cells + formulas survived identically
        const tabsBefore = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', f2dPath);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 10000 }).catch(() => {});
        await waitRaf(page);
        const reopened = await getActiveDoc(page);
        const reopenedTbl = reopened.entities.find((e) => e.type === 'table' && e.title === 'Stykliste DA');
        assert(reopenedTbl && reopenedTbl.cells[3][1] === '2000,50' && reopenedTbl.cells[3][2] === '17', `Reopened .f2d mismatch: ${JSON.stringify(reopenedTbl?.cells)}`);
        assert(reopenedTbl.formulas?.['3,2'] === '=SUM(C2:C3)', 'Reopened .f2d lost stored formula');
        checkUnits(reopenedTbl);
        assert(reopenedTbl.formulas?.['4,2'] === '=A5/B5', 'Reopened .f2d lost division formula');

        // Reopen DWG and verify text entities carry the exact evaluated values
        const tabsBeforeDwg = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', dwgPath);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBeforeDwg, { timeout: 15000 }).catch(() => {});
        await waitRaf(page);
        const dwgDoc = await getActiveDoc(page);
        const dwgTexts = dwgDoc.entities.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => e.text);
        assert(dwgTexts.filter((s) => s === '#VALUE!').length === 4, 'DWG lost unit errors');
        assert(dwgTexts.includes('2000,50') && dwgTexts.includes('17'), `Reopened DWG missing results: ${JSON.stringify(dwgTexts)}`);

        return 'DA: 12,5+4,5=17, 1.250,00+750,50=2000,50, TBD & 1,250 -> #VALUE!, CSV/.f2d/DXF/DWG/PDF match screen';
      });

      await recordStep('Open a saved formula table', 'Open F2D', 'Refresh stale results before editing', async () => {
        // Synthetic GPL-3.0-or-later fixture saved by the beta.38 evaluator and F2D writer.
        const fixture = fileURLToPath(new URL('../../fixtures/table-units.f2d', import.meta.url));
        const original = JSON.parse(fs.readFileSync(fixture, 'utf8')).document.entities[0];
        await page.setInputFiles('[data-testid="file-open-input"]', fixture);
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.some(e => e.title === 'Unit check'));
        const table = (await getActiveDoc(page)).entities.find(e => e.title === 'Unit check');
        const error = '#VALUE!';
        const expected = [
          ...Array(4).fill([error, error, error, error, '2', error]),
          ['6', '2400', '140', '140', '2', '12'],
          ['0.4', '10', error, error, '2', '0.8'],
          ...original.cells.slice(7).map(row => row.slice(2)),
        ];
        const actual = table.cells.slice(1).map(row => row.slice(2));
        assert(JSON.stringify(actual) === JSON.stringify(expected), `Legacy formula results: ${JSON.stringify(actual)}`);
        return 'All 60 stored formulas checked immediately after opening the beta.38 drawing';
      });

      await recordStep('German TABLE with units, semicolon args, and unit mismatch error', 'Language DE › TABLE', 'L3 DE workflow', async () => {
        await ctx.startBlankViaRibbon(page);
        await selectLanguage(page, 'de');
        await fillAndPlaceTable({
          title: 'Stueckliste DE',
          rowsData: [
            ['Teil', 'Laenge', 'Menge', 'Preis', 'Summe'],
            ['Blech', '12,5 mm', '4 stk', '12,50 €', '=C2*D2'],
            ['Winkel', '4,25 mm', '2 stk', '8,25 €', '=C3*D3'],
            ['Meter', '4,5 m', '', '', '=B2+B4'],
            ['Gesamt', '=SUM(B2; B3)', '', '', '=SUM(E2:E3)'],
          ],
          worldX: 0,
          worldY: 80,
        });
        const doc = await getActiveDoc(page);
        const tbl = doc.entities.find((e) => e.type === 'table' && e.title === 'Stueckliste DE');
        assert(tbl, 'German table was not created');
        assert(tbl.cells[1][4] === '50,00', `Expected 50,00, got "${tbl.cells[1][4]}"`);
        assert(tbl.cells[2][4] === '16,50', `Expected 16,50, got "${tbl.cells[2][4]}"`);
        assert(tbl.cells[3][4] === '#VALUE!', `Mismatched units (mm + m) must give #VALUE!, got "${tbl.cells[3][4]}"`);
        assert(tbl.cells[4][1] === '16,75', `Semicolon SUM(B2; B3) expected 16,75, got "${tbl.cells[4][1]}"`);
        assert(tbl.cells[4][4] === '66,50', `Total expected 66,50, got "${tbl.cells[4][4]}"`);
        return 'DE: 12,5 mm + 4,25 mm = 16,75 (semicolon args), 50,00 + 16,50 = 66,50, mm + m -> #VALUE!';
      });

      await recordStep('English TABLE with dot decimals, US thousands, and comma args compatibility', 'Language EN › TABLE', 'L3 EN workflow', async () => {
        await ctx.startBlankViaRibbon(page);
        await selectLanguage(page, 'en');
        await fillAndPlaceTable({
          title: 'BOM EN',
          rowsData: [
            ['Item', 'Cost', 'Length'],
            ['Frame', '1,250.00', '2.5'],
            ['Door', '750.50', '1.5'],
            ['Total', '=SUM(B2,B3)', '=SUM(C2:C3)'],
            ['Compat', '=MAX(10,20)', '=(C2+C3)*1.25'],
          ],
          worldX: 0,
          worldY: 80,
        });
        const doc = await getActiveDoc(page);
        const tbl = doc.entities.find((e) => e.type === 'table' && e.title === 'BOM EN');
        assert(tbl, 'English table was not created');
        assert(tbl.cells[3][1] === '2000.50', `Expected 2000.50, got "${tbl.cells[3][1]}"`);
        assert(tbl.cells[3][2] === '4', `Expected 4, got "${tbl.cells[3][2]}"`);
        assert(tbl.cells[4][1] === '20', `MAX(10,20) compatibility expected 20, got "${tbl.cells[4][1]}"`);
        assert(tbl.cells[4][2] === '5', `Expected 5, got "${tbl.cells[4][2]}"`);
        return 'EN: 1,250.00 + 750.50 = 2000.50, MAX(10,20) = 20, dot formulas unchanged';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in table_formulas_comma');
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
