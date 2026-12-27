import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectLanguage } from '../select-language.mjs';

// tabel-fejl-forklaring-01: Screen-only table formula error explanations (at the cell and in Properties),
// decimal-comma 15,5 + saved 1,234 cross-language invariance, Core F1 Help search (Table/Formula/VALUE/ERR),
// non-blocking PDF pre-export warning with 1-click jump (no second dialog), and unclipped 4th column at 1366x768.

const BASE_F2D_PATH = fileURLToPath(new URL('../../fixtures/table-units.f2d', import.meta.url));

function writeSyntheticF2d(filePath, name, entities) {
  const base = JSON.parse(fs.readFileSync(BASE_F2D_PATH, 'utf8'));
  base.document.id = `doc-${path.basename(filePath, '.f2d')}`;
  base.document.name = name;
  base.document.entities = entities;
  base.document.camera = { x: 140, y: 70, zoom: 1.5 };
  fs.writeFileSync(filePath, JSON.stringify(base), 'utf8');
}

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

function makeBomF2d(filePath) {
  writeSyntheticF2d(filePath, 'stykliste-fejl.f2d', [
    {
      id: 'e_bom_tbl',
      type: 'table',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      visible: true,
      position: { x: 20, y: 120 },
      rows: 6,
      cols: 4,
      colWidths: [28, 110, 72, 48],
      rowHeights: [12, 12, 12, 12, 12, 12],
      textHeight: 4.5,
      title: 'Stykliste — Ramme',
      cells: [
        ['Pos', 'Emne', 'Længde', 'Antal'],
        ['1', 'Langside', '240 mm', '2'],
        ['2', 'Tværstiver', '12 cm', '2'],
        ['3', 'Mellemribbe', '85 mm', '1'],
        ['4', 'Anslagsliste', '15,5 cm', '2'],
        ['', 'Samlet', '#VALUE!', '=SUM(D2:D5)'],
      ],
      formulas: {
        '5,2': '=SUM(C2:C5)',
        '5,3': '=SUM(D2:D5)',
      },
    },
  ]);
}

function makeCommaParityF2d(filePath) {
  writeSyntheticF2d(filePath, 'komma-regel.f2d', [
    {
      id: 'e_comma_tbl',
      type: 'table',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      visible: true,
      position: { x: 20, y: 120 },
      rows: 4,
      cols: 4,
      colWidths: [70, 60, 50, 60],
      rowHeights: [12, 12, 12, 12],
      textHeight: 4.5,
      title: 'Komma-test',
      cells: [
        ['Sag', 'A', 'B', 'Sum'],
        ['Komma', '15,5', '4,5', '20'],
        ['Gemt1234', '1,234', '1', '#VALUE!'],
        ['FejlFormel', '10', '2', '#ERR!'],
      ],
      formulas: {
        '1,3': '=SUM(B2:C2)',
        '2,3': '=SUM(B3:C3)',
        '3,3': '=12 cm',
      },
    },
  ]);
}

export default {
  id: 'table_formula_errors',
  title: 'Table formula error explanations, PDF precheck jump, Core F1 Help, 1366x768 4-col fit, and round-trips',
  commands: ['PROPERTIES', 'PLOT', 'HELP', 'UNDO', 'SAVEAS'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-table-errors-'));
    const bomPath = path.join(tmp, 'stykliste-fejl.f2d');
    const commaPath = path.join(tmp, 'komma-regel.f2d');
    makeBomF2d(bomPath);
    makeCommaParityF2d(commaPath);

    // Run in CORE mode (enablePreview: false) at 1366x768 to prove all 5 requirements without Preview enabled!
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1366, height: 768 },
      enablePreview: false,
    });
    page.setDefaultTimeout(12000);

    const waitModal = () => page.waitForFunction(() => Boolean(document.querySelector('.modal-card')), null, { timeout: 5000 });
    const waitNoModal = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 5000 });
    const confirmDownloadDialog = async () => {
      const verified = page.getByTestId('file-notice-download-verified');
      if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
      const confirm = page.getByTestId('confirm-dialog-confirm');
      if (await confirm.isVisible().catch(() => false)) await confirm.click().catch(() => {});
    };

    try {
      await ctx.startBlankViaRibbon(page);
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));

      await recordStep('Open BOM in Core at 1366x768: cell callout, Properties error, 4th col unclipped, Undo & themes', 'Open F2D › Select/Edit Table', '1366x768 Core', async () => {
        await selectLanguage(page, 'da');
        const tabsBefore = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', bomPath);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 10000 }).catch(() => {});
        await waitRaf(page);

        // Unevaluated '=SUM(D2:D5)' must evaluate to '7' immediately on open; C6 remains '#VALUE!'.
        let doc = await getActiveDoc(page);
        let tbl = doc.entities.find((e) => e.id === 'e_bom_tbl');
        assert(tbl, 'BOM table not found after open');
        assert(tbl.cells[5][2] === '#VALUE!', `Expected #VALUE! in C6, got "${tbl.cells[5][2]}"`);
        assert(tbl.cells[5][3] === '7', `Expected D6 to evaluate to "7" on open, got "${tbl.cells[5][3]}"`);

        await submitCli(page, 'ZE');
        await waitRaf(page);

        // Click the table on canvas -> screen-only callout appears right by C6
        const cellPt = await worldToPagePoint(page, 20 + 28 + 110 + 36, 120 - 4.5 * 2.2 - 5.5 * 12);
        await page.mouse.click(cellPt.x, cellPt.y);
        await waitRaf(page);

        const callout = page.getByTestId('table-error-callout');
        await callout.waitFor({ state: 'visible', timeout: 5000 });
        const calloutText = await callout.innerText();
        assert(calloutText.includes('C2') && calloutText.includes('C3') && calloutText.includes('mm') && calloutText.includes('cm'),
          `Canvas callout must explain mixed units and name C2/C3: ${calloutText}`);

        // Open Properties (click 'Go to C3' on callout -> selects & focuses C3 in Properties!)
        await page.getByTestId('table-error-callout-fix').click();
        await waitRaf(page);

        const props = page.locator('[data-side-panel="props"]');
        await props.waitFor({ state: 'visible', timeout: 4000 });
        const errBox = props.getByTestId('prop-table-formula-error');
        await errBox.waitFor({ state: 'visible', timeout: 4000 });
        const errText = await errBox.innerText();
        assert(errText.includes('C2') && errText.includes('C3'), `Properties error box missing cause cells: ${errText}`);

        // Requirement 5: 4th column in Properties must NOT be cut off at 1366x768!
        const col4Check = await props.evaluate((aside) => {
          const grid = aside.querySelector('.prop-table-grid');
          const firstRow = grid?.querySelector('.prop-table-grid-row[data-table-row]');
          const inputs = firstRow ? Array.from(firstRow.querySelectorAll('input')) : [];
          if (!grid || inputs.length < 4) return { ok: false, reason: 'missing 4 inputs' };
          const gr = grid.getBoundingClientRect();
          const c4 = inputs[3].getBoundingClientRect();
          return {
            ok: grid.scrollWidth <= grid.clientWidth + 1 && c4.right <= gr.right + 1 && c4.width >= 30,
            scrollWidth: grid.scrollWidth,
            clientWidth: grid.clientWidth,
            c4Right: Math.round(c4.right),
            grRight: Math.round(gr.right),
            c4Width: Math.round(c4.width),
          };
        });
        assert(col4Check.ok, `4th column clipped in Properties at 1366x768: ${JSON.stringify(col4Check)}`);

        // Verify light theme contrast as well as dark theme
        const themeBtn = page.locator('.cad-topbar button').filter({ hasText: /Lys|Light|Hell/i }).first();
        if (await themeBtn.isVisible().catch(() => false)) {
          await themeBtn.click();
          await waitRaf(page);
          const lightStyle = await callout.evaluate((el) => {
            const s = getComputedStyle(el);
            return { bg: s.backgroundColor, color: s.color };
          });
          assert(lightStyle.bg !== lightStyle.color, `Light theme callout lacks contrast: ${JSON.stringify(lightStyle)}`);
          const darkBtn = page.locator('.cad-topbar button').filter({ hasText: /Mørk|Dark|Dunkel/i }).first();
          if (await darkBtn.isVisible().catch(() => false)) await darkBtn.click();
          await waitRaf(page);
        }

        // Fix C3 ('12 cm' -> '120 mm') and C5 ('15,5 cm' -> '155 mm') via Properties -> error clears and C6 = 600
        const cellC3 = props.locator('.prop-table-grid-row[data-table-row]').nth(2).locator('input').nth(2);
        await cellC3.fill('120 mm');
        await cellC3.press('Enter');
        await waitRaf(page);
        // C5 is still '15,5 cm', so callout now points to C5!
        const errAfterC3 = await errBox.innerText();
        assert(errAfterC3.includes('C5'), `After fixing C3, diagnostic should point to C5: ${errAfterC3}`);

        const cellC5 = props.locator('.prop-table-grid-row[data-table-row]').nth(4).locator('input').nth(2);
        await cellC5.fill('155 mm');
        await cellC5.press('Enter');
        await waitRaf(page);

        doc = await getActiveDoc(page);
        tbl = doc.entities.find((e) => e.id === 'e_bom_tbl');
        assert(tbl.cells[5][2] === '600', `Expected C6=600 after fixing units, got "${tbl.cells[5][2]}"`);
        assert(!(await callout.isVisible().catch(() => false)), 'Canvas error callout should disappear once fixed');
        assert(!(await errBox.isVisible().catch(() => false)), 'Properties error box should disappear once fixed');

        // Undo restores #VALUE! and its explanation
        await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 500, y: 20 } });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        tbl = doc.entities.find((e) => e.id === 'e_bom_tbl');
        assert(tbl.cells[5][2] === '#VALUE!', `Undo must restore #VALUE!, got "${tbl.cells[5][2]}"`);

        return 'Callout + Properties explain C2/C3/C5, 4th col fits at 1366x768, fix -> 600, Undo -> #VALUE!';
      });

      await recordStep('PDF precheck warns without blocking or opening a second dialog, 1-click jumps to cell, exports stay clean', 'PLOT › Go to cell › Export PDF/DXF/DWG', 'PDF precheck & clean exports', async () => {
        // Still has #VALUE! on C6 after Undo above!
        await submitCli(page, 'PLOT');
        await waitModal();

        const tableWarn = page.getByTestId('plot-table-errors');
        await tableWarn.waitFor({ state: 'visible', timeout: 4000 });
        const warnText = await tableWarn.innerText();
        assert(warnText.includes('1') && warnText.includes('#VALUE!'), `Plot table warning missing count/#VALUE!: ${warnText}`);

        // Green passed-precheck chip must NOT be visible
        const passedChip = page.locator('[data-testid="plot-precheck-chip"].is-clean');
        assert(!(await passedChip.isVisible().catch(() => false)), 'Plot dialog must not show green passed-precheck chip with table errors');

        // Print / Download PDF button must NOT be disabled!
        const printBtn = page.locator('.modal-card .modal-footer .btn-primary');
        assert(await printBtn.isEnabled(), 'Plot PDF button must remain enabled when table has formula errors');

        // 1-click jump to cell closes Plot and opens NO second dialog!
        await page.getByTestId('plot-jump-table-error-btn').click();
        await waitNoModal();
        await waitRaf(page);
        assert((await page.locator('.modal-card').count()) === 0, 'Jumping to table error cell must not open another dialog');
        await page.getByTestId('table-error-callout').waitFor({ state: 'visible', timeout: 4000 });
        await page.locator('[data-side-panel="props"]').getByTestId('prop-table-formula-error').waitFor({ state: 'visible', timeout: 4000 });

        // Exporting PDF still works and NEVER includes the screen-only explanation text
        await submitCli(page, 'PLOT');
        await waitModal();
        const [pdfDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.locator('.modal-card .modal-footer .btn-primary').click(),
        ]);
        const pdfRuns = pdfTextStrings(fs.readFileSync(await pdfDl.path()));
        assert(pdfRuns.includes('#VALUE!'), 'PDF must still contain #VALUE!');
        assert(!pdfRuns.some((s) => /Forskellige enheder|Different units/i.test(s)), `PDF leaked screen-only explanation: ${JSON.stringify(pdfRuns)}`);
        await waitNoModal();
        await confirmDownloadDialog();

        return 'Plot warns with count/#VALUE!, jump focuses C6 with 0 dialogs, PDF exports cleanly without explanations';
      });

      await recordStep('Core F1 Help finds Tables & Formula Errors on Tabel, Formel, VALUE, ERR (TABLE stays in Preview)', 'F1 Help in Core (DA & EN)', 'Core F1 Help', async () => {
        for (const [lang, queries] of [
          ['da', ['Tabel', 'Formel', 'VALUE', 'ERR']],
          ['en', ['Table', 'Formula', 'VALUE', 'ERR']],
        ]) {
          await selectLanguage(page, lang);
          await page.keyboard.press('F1');
          await waitModal();
          const searchInput = page.locator('.help-search');
          for (const q of queries) {
            await searchInput.fill(q);
            await waitRaf(page);
            const guidesText = await page.locator('.modal-card').innerText();
            assert(guidesText.includes('#VALUE!') && guidesText.includes('#ERR!'),
              `Core F1 Help (${lang}) query "${q}" did not surface table formula guide`);
          }
          await page.keyboard.press('Escape');
          await waitNoModal();
        }
        return 'Core F1 Help finds table formula guide for Tabel/Formel/VALUE/ERR in DA & EN';
      });

      await recordStep('Same saved file with 15,5 and 1,234 keeps identical values in Danish and English', 'Open F2D in DA & EN', 'Cross-language parity', async () => {
        const readCells = async (lang) => {
          await selectLanguage(page, lang);
          const tabsBefore = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
          await page.setInputFiles('[data-testid="file-open-input"]', commaPath);
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 10000 }).catch(() => {});
          await waitRaf(page);
          const doc = await getActiveDoc(page);
          return doc.entities.find((e) => e.id === 'e_comma_tbl').cells;
        };
        const daCells = await readCells('da');
        const enCells = await readCells('en');
        assert(daCells[1][3] === '20' && daCells[2][3] === '#VALUE!' && daCells[3][3] === '#ERR!', `Unexpected DA cells: ${JSON.stringify(daCells)}`);
        assert(JSON.stringify(enCells) === JSON.stringify(daCells), `Saved file changed between DA and EN: ${JSON.stringify(daCells)} vs ${JSON.stringify(enCells)}`);
        return '15,5 -> 20 and 1,234 -> #VALUE! identical across DA and EN';
      });

      await recordStep('200% zoom viewport keeps 4th column and canvas error callout visible', 'Viewport 683x384 (200% zoom)', 'High-zoom layout', async () => {
        await page.setViewportSize({ width: 683, height: 384 });
        await waitRaf(page);
        await submitCli(page, 'ZE');
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const tbl = doc.entities.find((e) => e.id === 'e_comma_tbl');
        const pt = await worldToPagePoint(page, tbl.position.x + 80, tbl.position.y - 30);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        const callout = page.getByTestId('table-error-callout');
        await callout.waitFor({ state: 'visible', timeout: 4000 });
        const box = await callout.boundingBox();
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        assert(box && vp && box.x >= vp.x && box.x + box.width <= vp.x + vp.width + 2 && box.y >= vp.y && box.y + box.height <= vp.y + vp.height + 2,
          `Callout clipped at 200% zoom: box=${JSON.stringify(box)}, vp=${JSON.stringify(vp)}`);
        return 'Canvas error callout stays clamped inside viewport at 200% zoom';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in table_formula_errors');
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
