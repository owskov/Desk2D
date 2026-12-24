// Suite 08 · 8.G[nesting_2d_export_rest] — after 2D Nesting no export may hold both the originals and the packed
// copies, or a laser cuts every part twice (nest-eksport-rest-01; Export DXF itself is covered by nesting_2d).
// Mouse-first on a synthetic drawing (a 100×60 and a 50×40 plate and a Ø30 disc, 2 copies each):
//   Batch ZIP (DXF) asks like Export DXF and writes "<name>_sheets.dxf"; a drawing without nest is never asked about;
//   Plot PDF asks (Whole drawing / remembered / Sheets only); WBLOCK of the whole drawing asks and writes
//   "<name>_sheets.dwg"; Split Parts finds every part once; Save As DXF still saves the whole drawing.
// Every written file is read back (ZIP entries and DXF group codes without the Desk2D parser, PDF path operators, the
// WBLOCK DWG reopened in Desk2D) and the parts are counted.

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

/** Entries of a stored (method 0) PKZIP archive, read without the Desk2D zip code. */
function unzipStored(buf) {
  const out = new Map();
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const start = p + 30 + nameLen + extraLen;
    if (method !== 0) throw new Error(`${name}: compressed ZIP entry`);
    out.set(name, buf.subarray(start, start + size));
    p = start + size;
  }
  return out;
}

/** PDF content streams (uncompressed): the subpaths a cutter would trace (`m` operators). */
function countPdfSubpaths(buf) {
  const text = buf.toString('latin1');
  let n = 0;
  for (const m of text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) n += (m[1].match(/(^|\s)-?[\d.]+ -?[\d.]+ m(?=\s)/g) ?? []).length;
  return n;
}

/** Parts in a drawing opened in Desk2D, counted by outline size. */
function countDocParts(doc) {
  const out = {};
  for (const e of doc.entities) {
    let key = null;
    if ((e.type === 'polyline' || e.type === 'lwpolyline') && e.closed && e.vertices?.length >= 4) {
      const xs = e.vertices.map((v) => v.x);
      const ys = e.vertices.map((v) => v.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      key = `rect ${Math.round(Math.max(w, h))}x${Math.round(Math.min(w, h))}`;
    } else if (e.type === 'circle') key = `circle r${Math.round(e.radius)}`;
    if (key) out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

export default {
  id: 'nesting_2d_export_rest',
  title: '2D Nesting: Batch ZIP, Plot PDF, WBLOCK and Split Parts never cut a part twice; Save As DXF keeps the whole drawing',
  commands: ['NEST', 'BATCHEXPORT', 'PLOT', 'WBLOCK', 'SPLITPARTS', 'SAVEAS'],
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
    const bytesOf = async (download) => readFile(await download.path());
    const expectCounts = (counts, copies, label) => {
      for (const key of Object.keys(PARTS)) {
        assert(counts[key] === copies, `${label}: expected ${copies} × ${key}, got ${counts[key] ?? 0} (${JSON.stringify(counts)})`);
      }
    };
    const onlyParts = (counts, label) =>
      assert(!Object.keys(counts).some((k) => !(k in PARTS)), `${label}: only the parts, no sheet frame (${JSON.stringify(counts)})`);
    const modalGone = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 8000 });
    const dismissNotice = async () => {
      // The one-click "Export sheets only" notice after NEST stays until OK or Esc.
      const ok = page.getByTestId('file-notice').getByRole('button', { name: /^OK$/ });
      if (await ok.isVisible().catch(() => false)) await ok.click();
    };
    const batchDxfZip = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Batch ZIP$/i);
      await page.getByTestId('batch-export-dialog').waitFor({ state: 'visible', timeout: 4000 });
      await page.getByTestId('batch-format-dxf-zip').click();
      // Only the drawing on screen (the start page may have opened a sample drawing in another tab).
      const active = await page.evaluate(() => [...document.querySelectorAll('.doc-tab')].findIndex((t) => t.classList.contains('active')));
      await page.getByTestId('batch-export-dialog').getByRole('button', { name: /^None$/ }).click();
      await page.locator('.batch-tab-row input[type="checkbox"]').nth(active).check();
      return page.getByTestId('batch-export-confirm-btn');
    };
    const openF2d = async (bytes, name) => {
      await page.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/json', buffer: bytes });
      const stem = name.replace(/\.f2d$/, '');
      await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n), stem, { timeout: 8000 });
      await waitRaf(page);
    };
    const plotPdf = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Plot PDF$/i);
      const download = page.locator('.modal-card').getByRole('button', { name: /^Download Vector PDF$/ });
      await download.waitFor({ state: 'visible', timeout: 5000 });
      return download;
    };

    try {
      await recordStep('Batch ZIP without nest', 'Ribbon › Output › Batch ZIP › DXF', 'A drawing without nest is never asked about', async () => {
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
        const confirm = await batchDxfZip();
        const [zip] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), confirm.click()]);
        assert(!(await dialog.isVisible()), 'no question for a drawing without nest');
        const entries = unzipStored(await bytesOf(zip));
        assert(entries.size === 1, `one drawing in the ZIP, got ${[...entries.keys()].join(', ')}`);
        const [[name, dxf]] = [...entries];
        assert(!/_sheets/.test(name), `a plain drawing keeps its name: ${name}`);
        expectCounts(countDxfParts(dxf.toString('utf8')), 1, 'Batch ZIP without nest');
        await modalGone();
        return `${name} held 1 of each part; no question`;
      });

      let f2dBytes;
      await recordStep('2D Nesting', 'Ribbon › Output › 2D Nesting › Apply › Save .f2d', 'Fixture: originals + 2 copies of each', async () => {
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
        await modalGone();
        await waitRaf(page);
        assert((await entityCount()) > 3 + 3 * QTY - 1, 'NEST keeps the 3 originals and adds the copies');
        await dismissNotice();
        const [saved] = await Promise.all([
          page.waitForEvent('download', { timeout: 10000 }),
          page.locator('.cad-ribbon-strip').getByRole('button', { name: 'Save .f2d', exact: true }).click(),
        ]);
        f2dBytes = await bytesOf(saved);
        return `nested drawing with ${await entityCount()} objects saved as .f2d for fresh tabs`;
      });

      await recordStep('Batch ZIP', 'Ribbon › Output › Batch ZIP › DXF › Export ZIP', 'Asks like Export DXF; Sheets only writes <name>_sheets.dxf', async () => {
        const confirm = await batchDxfZip();
        await confirm.click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        const text = await dialog.innerText();
        assert(/cut every part twice/i.test(text), `the batch question explains the double cut: ${text}`);
        assert(/Sheets only \(recommended\)/.test(await page.getByTestId('confirm-dialog-confirm').innerText()), 'same choice as Export DXF');
        assert(/Whole drawing/.test(await page.getByTestId('confirm-dialog-secondary').innerText()), 'Whole drawing is offered');
        await shot('batch-zip-question');
        const [zip] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-confirm').click()]);
        const entries = unzipStored(await bytesOf(zip));
        const names = [...entries.keys()];
        assert(names.length === 1 && /_sheets\.dxf$/.test(names[0]), `ZIP entries: ${names.join(', ')}`);
        const counts = countDxfParts(entries.get(names[0]).toString('utf8'));
        expectCounts(counts, QTY, 'Batch ZIP › Sheets only');
        onlyParts(counts, 'Batch ZIP › Sheets only');
        assert(/Sheets only: “[^”]+_sheets\.dxf”/.test(await lastLogs()), 'the log names the sheets-only file');
        await modalGone();
        return `${names[0]} held exactly ${QTY} of each part and no sheet frame`;
      });

      let wholeSubpaths;
      await recordStep('Plot PDF', 'Open .f2d › Ribbon › Output › Plot PDF › Download Vector PDF', 'Whole drawing / remembered (never silent) / Sheets only', async () => {
        await openF2d(f2dBytes, 'brackets-plot.f2d');
        await (await plotPdf()).click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        assert(/cut every part twice/i.test(await dialog.innerText()), 'Plot PDF asks like Export DXF');
        await shot('plot-pdf-question');
        const [whole] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-secondary').click()]);
        assert(!/_sheets/.test(whole.suggestedFilename()), `whole drawing keeps its name: ${whole.suggestedFilename()}`);
        wholeSubpaths = countPdfSubpaths(await bytesOf(whole));

        // The answer is kept for this nest, but a remembered whole drawing is never silent.
        const [again] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), (await plotPdf()).click()]);
        assert(!(await dialog.isVisible()), 'the question does not come again for the same nest');
        assert(countPdfSubpaths(await bytesOf(again)) === wholeSubpaths, 'remembered: the same whole drawing');
        await page.getByTestId('file-notice-nest-sheets').waitFor({ state: 'visible', timeout: 5000 });
        await dismissNotice();

        await openF2d(f2dBytes, 'brackets-plot-sheets.f2d');
        await (await plotPdf()).click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        const [sheets] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-confirm').click()]);
        assert(/_sheets_.*\.pdf$/.test(sheets.suggestedFilename()), `file name: ${sheets.suggestedFilename()}`);
        const sheetSubpaths = countPdfSubpaths(await bytesOf(sheets));
        // Same page, same plot settings: the sheets-only PDF lacks exactly the 3 originals.
        assert(wholeSubpaths - sheetSubpaths === 3, `whole ${wholeSubpaths} vs sheets ${sheetSubpaths} outlines: the 3 originals must be gone`);
        return `Whole drawing ${wholeSubpaths} outlines, remembered without question + notice, Sheets only ${sheetSubpaths} (${sheets.suggestedFilename()})`;
      });

      let wblockDwg;
      await recordStep('WBLOCK', 'Open .f2d › Ribbon › Insert › WBlock › The whole drawing › Save at 0,0', 'Asks; Sheets only writes <name>_sheets.dwg', async () => {
        await openF2d(f2dBytes, 'brackets-wblock.f2d');
        await clickRibbonTab(page, 'Insert');
        await page.locator('[data-ribbon-cmd="WBLOCK"]:visible').first().click();
        const panel = page.locator('.modal-card').filter({ hasText: 'WBLOCK' });
        await panel.waitFor({ state: 'visible', timeout: 5000 });
        await panel.getByRole('radio', { name: /The whole drawing/ }).check();
        await page.getByTestId('wblock-save-btn').click();
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        assert(/cut every part twice/i.test(await dialog.innerText()), 'WBLOCK of the whole drawing asks like Export DXF');
        const [dwg] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('confirm-dialog-confirm').click()]);
        assert(/_sheets\.dwg$/.test(dwg.suggestedFilename()), `file name: ${dwg.suggestedFilename()}`);
        wblockDwg = { name: dwg.suggestedFilename(), bytes: await bytesOf(dwg) };
        assert(/Sheets only: “[^”]+_sheets\.dwg”/.test(await lastLogs()), 'the log names the sheets-only DWG');
        await dismissNotice();
        await page.getByTestId('file-open-input').setInputFiles({ name: wblockDwg.name, mimeType: 'application/octet-stream', buffer: wblockDwg.bytes });
        await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n), wblockDwg.name.replace(/\.dwg$/, ''), { timeout: 15000 });
        await waitRaf(page);
        const counts = countDocParts(await getActiveDoc(page));
        expectCounts(counts, QTY, 'WBLOCK › Sheets only (reopened DWG)');
        onlyParts(counts, 'WBLOCK › Sheets only (reopened DWG)');
        return `${wblockDwg.name} reopened with exactly ${QTY} of each part and no sheet frame`;
      });

      await recordStep('Split Parts', 'Open .f2d › Ribbon › Output › Split Parts', 'Every part once: no packed copies, no sheet frame', async () => {
        await openF2d(f2dBytes, 'brackets-split.f2d');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'visible', timeout: 8000 });
        const pill = page.getByTestId('split-part-count-pill');
        await page.waitForFunction(() => /\d/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent || ''), null, { timeout: 8000 });
        const text = await pill.innerText();
        assert(/^3 parts?$/.test(text.trim()), `Split Parts after NEST finds each part once: "${text}"`);
        const note = page.getByTestId('split-nest-scope');
        assert(await note.isVisible(), 'Split Parts says why the copies and frames are left out');
        await shot('split-parts-nest');
        await page.keyboard.press('Escape');
        await modalGone();
        return `Split Parts: "${text.trim()}" with the note "${(await note.innerText().catch(() => '')).slice(0, 60)}…"`;
      });

      await recordStep('Save As DXF', 'Ctrl+Shift+S › DXF › Save', 'Saving keeps the whole drawing', async () => {
        await openF2d(f2dBytes, 'brackets-save.f2d');
        // A plain download, as in browsers without the file system API (never a Windows dialog).
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('brackets-saved');
        await page.getByTestId('save-as-fmt-dxf').click();
        const [saved] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.getByTestId('save-as-confirm-btn').click()]);
        assert(!/_sheets/.test(saved.suggestedFilename()), `Save As keeps the chosen name: ${saved.suggestedFilename()}`);
        expectCounts(countDxfParts((await bytesOf(saved)).toString('utf8')), QTY + 1, 'Save As DXF (whole drawing)');
        if (await dialog.isVisible().catch(() => false)) await page.getByTestId('confirm-dialog-confirm').click();
        return `${saved.suggestedFilename()} holds the whole drawing (${QTY + 1} of each), as before`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
