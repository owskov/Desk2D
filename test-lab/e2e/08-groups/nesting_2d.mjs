// Suite 08 · 8.G[nesting_2d] — Core 2D Nesting: a cutting file must never hold every part twice (AGENTS.md §7).
// NEST places the packed copies next to the originals. Mouse-first workflows on a synthetic drawing (a 100×60 and a
// 50×40 plate and a Ø30 disc, 2 copies each):
//   one click after Apply exports the sheets only; Export DXF on the ribbon asks (Sheets only / Whole drawing, Esc
//   cancels without a file); Whole drawing is for that file only, Sheets only is kept for the run, also after
//   Undo/Redo; Save .f2d never asks; the
//   reopened .f2d asks again; typed DXFOUT follows the kept answer; CNC / CAM Studio starts on the sheets.
// Every exported DXF is read back independently and each part is counted.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const PARTS = { 'rect 100x60': 1, 'rect 50x40': 1, 'circle r15': 1 };
const QTY = 2;

/** Counts closed outlines in the DXF ENTITIES section by size, without the Desk2D parser. */
function countDxfParts(dxf) {
  const lines = dxf.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const out = {};
  let cur = null;
  const flush = () => {
    if (!cur) return;
    let key = null;
    if (cur.type === 'LWPOLYLINE' && cur.xs.length >= 4) {
      const w = Math.max(...cur.xs) - Math.min(...cur.xs);
      const h = Math.max(...cur.ys) - Math.min(...cur.ys);
      key = `rect ${Math.round(Math.max(w, h))}x${Math.round(Math.min(w, h))}`;
    } else if (cur.type === 'CIRCLE' && cur.r !== undefined) key = `circle r${Math.round(cur.r)}`;
    if (key) out[key] = (out[key] ?? 0) + 1;
    cur = null;
  };
  for (let i = start + 1; start >= 0 && i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      cur = { type: v, xs: [], ys: [] };
    } else if (cur && c === '10') cur.xs.push(Number(v));
    else if (cur && c === '20') cur.ys.push(Number(v));
    else if (cur && c === '40' && cur.type === 'CIRCLE') cur.r = Number(v);
  }
  flush();
  return out;
}

const NOTICE = '[data-testid="file-notice"]';
/** The text of the file notice now, or '' when none is shown. */
export const noticeText = (page) => page.evaluate((sel) => document.querySelector(sel)?.innerText ?? '', NOTICE);

/**
 * The file notice after an action, once the app has replaced the one shown before it. Right after a click the notice
 * from the previous step can still show for a moment (Release 51652306433, windows), so checking it at once fails
 * by chance. A notice still left from before the action after `timeout` ms fails here, and so does a pending
 * "Checking and saving…" notice that never settles.
 */
export async function noticeAfter(page, before, timeout = 5000) {
  try {
    await page.waitForFunction(([sel, prev]) => {
      const now = document.querySelector(sel)?.innerText ?? '';
      return now !== prev && !/…$/.test(now.trim());
    }, [NOTICE, before], { timeout });
  } catch {
    throw new Error(`no new, settled notice ${timeout} ms after the action; before it: ${before.slice(0, 120)}`);
  }
  return noticeText(page);
}

export default {
  id: 'nesting_2d',
  title: '2D Nesting: export the sheets only in one click, Export DXF asks (Sheets only is kept, Whole drawing is for one file), Undo/Redo, Save .f2d + reopen, DXFOUT, CAM Studio scope',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const captureDir = process.env.NEST_EXPORT_SCREENSHOTS;
    const { page, context, guards } = await ctx.openWorkflowPage();

    const dialog = page.getByTestId('confirm-dialog');
    const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
    const entityCount = async () => (await getActiveDoc(page)).entities.length;
    const shot = async (name) => {
      if (!captureDir) return;
      await mkdir(captureDir, { recursive: true });
      await page.screenshot({ path: path.join(captureDir, `${name}-${page.viewportSize().width}.png`) });
    };
    const readDownload = async (download) => countDxfParts(await readFile(await download.path(), 'utf8'));
    const expectCounts = (counts, copies, label) => {
      for (const key of Object.keys(PARTS)) {
        assert(counts[key] === copies, `${label}: expected ${copies} × ${key}, got ${counts[key] ?? 0} (${JSON.stringify(counts)})`);
      }
    };
    const exportDxfButton = async () => {
      await clickRibbonTab(page, 'Output');
      return page.locator('[data-ribbon-cmd="DXFOUT"]:visible').first();
    };
    const dialogGone = () => dialog.waitFor({ state: 'hidden', timeout: 4000 });

    try {
      await recordStep('2D Nesting', 'Ribbon › Output › 2D Nesting › Apply', 'One click: Export sheets only (DXF)', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,0');
        await submitCli(page, '100,60');
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,100');
        await submitCli(page, '50,140');
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '200,50');
        await submitCli(page, '15');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await entityCount()) === 3, 'fixture: two plates and a disc');

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 5000 });
        const qty = page.locator('[data-testid="nest-part-qty"]');
        assert((await qty.count()) === 3, `3 parts detected, got ${await qty.count()}`);
        for (let i = 0; i < 3; i++) {
          await qty.nth(i).fill(String(QTY));
          await qty.nth(i).press('Tab');
        }
        await page.waitForFunction(
          (n) => {
            const btn = document.querySelector('[data-testid="nest-apply-btn"]');
            return btn && !btn.disabled && new RegExp(`Apply ${n} Part`, 'i').test(btn.textContent || '');
          },
          3 * QTY,
          { timeout: 15000 },
        );
        await page.locator('[data-testid="nest-apply-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);
        const nested = await entityCount();
        assert(nested > 3 + 3 * QTY - 1, `NEST must keep the 3 originals and add ${3 * QTY} copies, got ${nested} objects`);

        const notice = page.getByTestId('file-notice');
        await notice.waitFor({ state: 'visible', timeout: 4000 });
        assert(/originals are still in the drawing/i.test(await notice.innerText()), `notice after NEST: ${await notice.innerText()}`);
        await shot('nest-applied-notice');
        // The one-click offer stays (it does not time out like an ordinary notice).
        await page.waitForTimeout(7600);
        const button = page.getByTestId('file-notice-nest-sheets');
        assert(await button.isVisible(), 'the Export sheets only button vanished before the user could click it');
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), button.click()]);
        assert(/_sheets\.dxf$/.test(download.suggestedFilename()), `file name: ${download.suggestedFilename()}`);
        const counts = await readDownload(download);
        expectCounts(counts, QTY, 'Export sheets only');
        assert(!Object.keys(counts).some((k) => !(k in PARTS)), `only the parts, no sheet frame: ${JSON.stringify(counts)}`);
        assert((await entityCount()) === nested, 'exporting the sheets must not change the drawing');
        return `Apply kept the 3 originals; one click wrote ${download.suggestedFilename()} with exactly ${QTY} of each part and no frame`;
      });

      await recordStep('Export DXF', 'Ribbon › Output › Export DXF', 'Asks: Esc / Whole drawing (one file) / Sheets only (kept)', async () => {
        await (await exportDxfButton()).click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        const text = await dialog.innerText();
        assert(/cut every part twice/i.test(text), `question explains the double cut: ${text}`);
        assert(/Sheets only \(recommended\)/.test(await page.getByTestId('confirm-dialog-confirm').innerText()), 'primary choice is Sheets only (recommended)');
        assert(/Whole drawing/.test(await page.getByTestId('confirm-dialog-secondary').innerText()), 'second choice is Whole drawing');
        await shot('nest-export-question');
        let fileWritten = false;
        page.once('download', () => { fileWritten = true; });
        await page.keyboard.press('Escape');
        await dialogGone();
        await page.waitForTimeout(400);
        assert(!fileWritten, 'Esc must cancel without writing a file');

        await (await exportDxfButton()).click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        const [whole] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-secondary').click()]);
        const counts = await readDownload(whole);
        expectCounts(counts, QTY + 1, 'Whole drawing');
        assert(counts['rect 1250x2500'] === 1 || Object.keys(counts).some((k) => !(k in PARTS)), 'the whole drawing keeps the sheet frame');

        // nest-eksport-rest R1 B4: "Whole drawing" is for that one file, so the next export asks again.
        await (await exportDxfButton()).click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        const [sheets] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-confirm').click()]);
        expectCounts(await readDownload(sheets), QTY, 'Second export (Sheets only)');
        // "Sheets only" is kept for this nest: the third export does not ask.
        const [again] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), (await exportDxfButton()).click()]);
        assert(!(await dialog.isVisible()), 'Sheets only is kept for the same nest');
        expectCounts(await readDownload(again), QTY, 'Third export (kept: Sheets only)');
        return 'Esc wrote nothing; Whole drawing held 3 of each; the next export asked again, Sheets only held 2 of each and was kept';
      });

      await recordStep('DWG + DXF', 'Ribbon › Output › DWG + DXF', 'The package dialog starts on Sheets only', async () => {
        await clickRibbonTab(page, 'Output');
        await page.locator('[data-ribbon-cmd="DWGOUTMODERN"]:visible').first().click();
        await page.waitForSelector('[data-testid="package-export-dialog"]', { timeout: 4000 });
        await page.getByTestId('package-nest-choice').waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('package-nest-sheets').isChecked(), 'DWG + DXF must start on Sheets only after NEST');
        const files = [];
        page.on('download', (d) => files.push(d));
        await page.getByTestId('package-run').click();
        await page.getByTestId('package-result').waitFor({ state: 'visible', timeout: 10000 });
        for (let i = 0; i < 40 && files.length < 2; i++) await page.waitForTimeout(100);
        const names = files.map((d) => d.suggestedFilename());
        assert(names.some((n) => /_sheets\.dwg$/.test(n)) && names.some((n) => /_sheets_AC1015\.dxf$/.test(n)), `files: ${names.join(', ')}`);
        const dxf = files.find((d) => /\.dxf$/.test(d.suggestedFilename()));
        expectCounts(await readDownload(dxf), QTY, 'DWG + DXF (sheets only)');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="package-export-dialog"]'), null, { timeout: 4000 });
        return `DWG + DXF wrote ${names.join(' + ')}; the DXF held exactly ${QTY} of each part`;
      });

      await recordStep('Undo / Redo', 'Ctrl+Z › Export DXF › Ctrl+Y', 'No question without copies; same answer after Redo', async () => {
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await entityCount()) === 3, 'one Undo removes the whole nest');
        const [plain] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), (await exportDxfButton()).click()]);
        assert(!(await dialog.isVisible()), 'no question when the drawing has no packed copies');
        expectCounts(await readDownload(plain), 1, 'After Undo');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        assert((await entityCount()) > 3, 'Redo brings the nest back');
        const [redone] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), (await exportDxfButton()).click()]);
        assert(!(await dialog.isVisible()), 'after Redo the same nest keeps its answer');
        expectCounts(await readDownload(redone), QTY, 'After Redo (kept: Sheets only)');
        return 'After Undo: no question, 1 of each; after Redo: kept answer (Sheets only)';
      });

      let f2dBytes;
      await recordStep('Save .f2d + reopen', 'Ribbon › Output › Save .f2d › Open', 'Never asks on .f2d; the reopened drawing asks again', async () => {
        await clickRibbonTab(page, 'Output');
        const before = await noticeText(page);
        const [saved] = await Promise.all([
          page.waitForEvent('download', { timeout: 10000 }),
          page.locator('.cad-ribbon-strip').getByRole('button', { name: 'Save .f2d', exact: true }).click(),
        ]);
        assert(!(await dialog.isVisible()), 'Save .f2d must never ask');
        assert(!/sheets only/i.test(await noticeAfter(page, before)), 'Save .f2d must not show the sheets notice');
        f2dBytes = await readFile(await saved.path());
        await page.getByTestId('file-open-input').setInputFiles({ name: 'brackets-nested.f2d', mimeType: 'application/json', buffer: f2dBytes });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('brackets-nested'), null, { timeout: 8000 });
        await waitRaf(page);
        await (await exportDxfButton()).click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        const [cut] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-confirm').click()]);
        expectCounts(await readDownload(cut), QTY, 'Reopened .f2d › Sheets only');
        assert(/Sheets only/i.test(await lastLogs()), 'the log names the sheets-only file');
        return 'Save .f2d asked nothing; the reopened file asked once and Sheets only held exactly 2 of each';
      });

      await recordStep('Command line', 'DXFOUT', 'Typed DXFOUT follows the answer kept for this nest (Sheets only)', async () => {
        // nest-eksport-rest R1 B1: typed DXFOUT asks like the Ribbon; this nest already answered Sheets only.
        const [cli] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), submitCli(page, 'DXFOUT')]);
        assert(!(await dialog.isVisible()), 'DXFOUT uses the kept answer');
        assert(/_sheets\.dxf$/.test(cli.suggestedFilename()), `DXFOUT file name: ${cli.suggestedFilename()}`);
        expectCounts(await readDownload(cli), QTY, 'DXFOUT (kept: Sheets only)');
        assert(/Sheets only/i.test(await lastLogs()), 'the log names the sheets-only file');
        return 'DXFOUT wrote the sheets only (2 of each), as answered for this nest';
      });

      await recordStep('CNC / CAM Studio', 'Ribbon › Output › CNC / CAM', 'Starts on Sheets only; All parts warns with a 1-click way back', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-scope-sheets"]', { timeout: 4000 });
        assert(await page.getByTestId('cam-scope-sheets').isChecked(), 'CAM Studio must start on the packed parts');
        assert(/Sheets only \(packed parts\) \(6\)/.test(await page.getByTestId('cam-scope-status').innerText()), 'the Sheets only scope counts the 6 packed parts');
        await page.getByTestId('cam-scope-all').check();
        const warn = page.getByTestId('cam-nest-double-warning');
        await warn.waitFor({ state: 'visible', timeout: 3000 });
        assert(/cuts every part twice/i.test(await warn.innerText()), 'All parts explains the double cut');
        await shot('nest-cam-all-warning');
        await page.getByTestId('cam-nest-sheets-only').click();
        assert(await page.getByTestId('cam-scope-sheets').isChecked(), 'one click goes back to the sheets');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'Studio started on Sheets only (6); All parts showed the warning and one click went back';
      });

      await recordStep('Plot one packed sheet', 'NEST › Export DWG › Whole drawing › Open › Window selection › Plot PDF',
        'An earlier blank click must not extend the selection to the other sheet', async () => {
          await startBlankViaRibbon(page);
          for (const token of ['RECTANG', '0,0', '100,50']) await submitCli(page, token);
          await page.keyboard.press('Escape');
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^2D Nesting$/i);
          for (const [field, value] of [
            [page.getByTestId('nest-sheet-w'), '250'], [page.getByTestId('nest-sheet-h'), '200'],
            [page.getByTestId('nest-gap'), '5'], [page.locator('label[title="Border clearance around outer edges of sheet"] input'), '5'],
            [page.getByTestId('nest-part-qty'), '10'],
          ]) {
            await field.fill(value);
            await field.press('Tab');
          }
          await page.getByTestId('nest-apply-btn').filter({ hasText: /Apply 10 Part/i }).click();
          await page.getByTestId('file-notice-nest-sheets').waitFor();
          await page.keyboard.press('Escape');
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^Export DWG$/i);
          const [dwg] = await Promise.all([page.waitForEvent('download'), page.getByTestId('confirm-dialog-secondary').click()]);
          await page.getByTestId('file-open-input').setInputFiles({
            name: 'TwoPlates.dwg', mimeType: 'application/octet-stream', buffer: await readFile(await dwg.path()),
          });
          await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('TwoPlates'));
          await page.keyboard.press('Escape');
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'E');
          await waitRaf(page);
          const doc = await getActiveDoc(page);
          const parts = doc.entities.filter(e => e.nestCopy?.role === 'part');
          const first = parts.filter(e => e.nestCopy.sheet === 0);
          assert(parts.length === 10 && first.length === 6, 'Expected 6 + 4 parts across two sheets');
          const { x, y } = first[0].nestCopy.sheetBox;
          const at = (dx, dy) => ctx.worldToPagePoint(page, x + dx, y + dy);
          const blank = await at(360, -20);
          const start = await at(-12, 180);
          const end = await at(225, -12);
          await page.mouse.click(blank.x, blank.y);
          await page.mouse.move(start.x, start.y);
          await page.mouse.down();
          await page.mouse.move(end.x, end.y, { steps: 6 });
          await page.mouse.up();
          await waitRaf(page);
          const ids = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
          assert(ids.length === 6 && first.every(e => ids.includes(e.id)), `Expected just sheet 1, got ${ids.length} objects`);
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^Plot PDF$/i);
          await page.getByTestId('plot-area-selection').click();
          await page.getByTestId('plot-title-block').check();
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
          await page.getByRole('combobox', { name: /Orientation/ }).selectOption('landscape');
          const scale = page.getByRole('textbox', { name: /Plot Scale/ });
          await scale.fill('1:1');
          await scale.press('Tab');
          const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
          const raw = (await readFile(await pdf.path())).toString('latin1');
          assert(raw.includes('(TwoPlates)') && raw.includes('Sheet 1:') && !raw.includes('Sheet 2:'), 'Wrong title or sheets in PDF');
          return 'First sheet only, six parts at 1:1, original drawing title';
        });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
