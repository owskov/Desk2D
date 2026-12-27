// Suite 08 · 8.G[nesting_reopen_qty] — reopening 2D Nesting on parts it already laid out never multiplies the
// quantity from drawing text again (nest-genaabn-antal-01). Mouse-first on a synthetic DXF (no customer files):
//   1. Two parts marked "BRACKET-A x6" and "PLATE-B x4" on ENGRAVE: the window starts at 6 + 4 = 10, Apply to Drawing.
//   2. 2D Nesting again on the 10 packed copies (still selected): 10 rows of 1, no "from text", 10 placed, and the
//      CSV, the overview PDF and the cutting DXF (ZIP) hold 10 parts, read without the Desk2D code.
//   3. COPY the laid-out parts on purpose to make twice as many, then 2D Nesting on both sets: 20.

import { readFile } from 'node:fs/promises';

function qtyReopenDxf(workshop = false, copies = false) {
  const rect = (layer, x, y, w, h) => ['0', 'LWPOLYLINE', '8', layer, '90', '4', '70', '1', '10', x, '20', y, '10', x + w, '20', y, '10', x + w, '20', y + h, '10', x, '20', y + h];
  const text = (layer, x, y, val) => ['0', 'TEXT', '8', layer, '10', x, '20', y, '30', 0, '40', 10, '1', val];
  const rows = [
    '0', 'SECTION', '2', 'ENTITIES',
    ...rect('0', 0, 0, 200, 150),
    ...text('ENGRAVE', 20, 60, workshop ? 'A-01 beslag, 5 stk., buk 90 grader' : 'BRACKET-A x6'),
    ...(copies ? [300, 600, 900].flatMap(x => [
      ...rect('0', x, 0, 200, 150), ...text('ENGRAVE', x + 20, 60, 'BRACKET-A x6'),
    ]) : [
      ...rect('0', 300, 0, 160, 120),
      ...text('ENGRAVE', 320, 50, workshop ? 'B-02 plade, 3 stk.' : 'PLATE-B x4'),
    ]),
    ...(workshop ? [...rect('0', 0, 300, 100, 80), ...rect('0', 0, 420, 100, 80), ...text('0', 20, 395, '7 pcs')] : []),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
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

/** Closed outlines a cutter would follow in one DXF (entities on layer 0, the parts' own cutting layer). */
function cutOutlines(text) {
  const lines = text.split(/\r?\n/);
  let inEntities = false;
  let cur = null;
  let n = 0;
  const flush = () => {
    if (cur && cur.layer === '0' && ((cur.type === 'LWPOLYLINE' && (cur.flags & 1) === 1) || cur.type === 'CIRCLE')) n++;
    cur = null;
  };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = lines[i].trim();
    const v = lines[i + 1].trim();
    if (c === '0') {
      flush();
      if (v === 'SECTION') inEntities = lines[i + 3]?.trim() === 'ENTITIES';
      else if (v === 'ENDSEC') inEntities = false;
      else if (inEntities) cur = { type: v, layer: '0', flags: 0 };
      continue;
    }
    if (!cur) continue;
    if (c === '8') cur.layer = v;
    else if (c === '70') cur.flags = Number(v);
  }
  flush();
  return n;
}

export default {
  id: 'nesting_reopen_qty',
  title: '2D Nesting reopened on laid-out parts keeps the count: window, CSV, PDF and cutting DXF agree; copies made on purpose count as they are',
  commands: ['NEST', 'COPY'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, clickRibbonTab, clickRibbonTool, waitRaf, submitCli, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1600, height: 1000 } });
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const bytesOf = async (download) => readFile(await download.path());

    const openNesting = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
      await waitRaf(page);
    };
    const closeNesting = async () => {
      await page.keyboard.press('Escape');
      const discard = page.getByTestId('nest-discard-close-btn');
      await page.waitForTimeout(150);
      if (await discard.isVisible().catch(() => false)) await discard.click();
      await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 10000 });
      await waitRaf(page);
    };
    const waitEnabled = (testId) =>
      page.waitForFunction((id) => {
        const b = document.querySelector(`[data-testid="${id}"]`);
        return b && !b.disabled;
      }, testId, { timeout: 30000 });
    const setSheet = async () => {
      for (const [id, v] of [['nest-sheet-w', '600'], ['nest-sheet-h', '500']]) {
        await page.getByTestId(id).fill(v);
        await page.getByTestId(id).press('Tab');
      }
      await waitEnabled('nest-export-csv-btn');
      await waitEnabled('nest-apply-btn');
    };
    /** What the window says: rows, the sum of the quantity cells, "from text" marks and the Parts Placed figure. */
    const windowCount = async () => {
      await page.waitForFunction(() => /\d+\s*\/\s*\d+/.test(document.querySelectorAll('.nest-kpi')[1]?.textContent ?? ''), null, { timeout: 20000 });
      return page.evaluate(() => {
        const qty = [...document.querySelectorAll('[data-testid="nest-part-qty"]')].map((el) => Number(el.value));
        const placed = (document.querySelectorAll('.nest-kpi')[1]?.textContent ?? '').match(/(\d+)\s*\/\s*(\d+)/);
        return {
          rows: document.querySelectorAll('[data-testid="nest-part-row"]').length,
          qty: qty.reduce((a, b) => a + b, 0),
          fromText: document.querySelectorAll('[data-testid="nest-part-suggested-qty"]').length,
          placed: placed ? Number(placed[1]) : -1,
          wanted: placed ? Number(placed[2]) : -1,
        };
      });
    };
    /** CSV, overview PDF and cutting DXF (one file or a ZIP), read without the Desk2D code. */
    const exportedCounts = async () => {
      const [csvDl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByTestId('nest-export-csv-btn').click()]);
      // The sheet rows come first, under a header with "Total parts" (sheets × parts per sheet); a blank line ends them.
      const csv = (await bytesOf(csvDl)).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
      const col = csv[0].split(',').indexOf('Total parts');
      const end = csv.findIndex((l, i) => i > 0 && !l.trim());
      const csvParts = col < 0 ? NaN : csv.slice(1, end < 0 ? csv.length : end).reduce((s, l) => s + Number(l.split(',')[col]), 0);
      await waitEnabled('nest-export-pdf-btn');
      const [pdfDl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByTestId('nest-export-pdf-btn').click()]);
      const pdf = (await bytesOf(pdfDl)).toString('latin1');
      const pdfParts = pdf.match(/(\d+) parts/)?.[1];
      await waitEnabled('nest-export-dxf-btn');
      const [dxfDl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByTestId('nest-export-dxf-btn').click()]);
      const bytes = await bytesOf(dxfDl);
      const files = /\.zip$/i.test(dxfDl.suggestedFilename()) ? [...unzipStored(bytes).values()] : [bytes];
      const cuts = files.reduce((s, b) => s + cutOutlines(b.toString('utf8')), 0);
      return { csv: csvParts, pdf: Number(pdfParts), dxf: cuts, dxfFiles: files.length };
    };
    const packedCopies = async () => (await getActiveDoc(page)).entities.filter((e) => e.nestCopy?.role === 'part' && !e.nestCopy.mark && e.type === 'polyline');

    try {
      await recordStep('First nest', 'File › Open › Ribbon › Output › 2D Nesting › 600 × 500 › Apply', 'x6 + x4 read once: 10 parts', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'qty-reopen.dxf', mimeType: 'application/dxf', buffer: Buffer.from(qtyReopenDxf(), 'utf8') });
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 4, null, { timeout: 15000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await openNesting();
        await setSheet();
        const w = await windowCount();
        assert(w.rows === 2 && w.qty === 10 && w.fromText === 2 && w.placed === 10 && w.wanted === 10, `first nest: ${JSON.stringify(w)}`);
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        const copies = await packedCopies();
        assert(copies.length === 10, `10 packed copies in the drawing, got ${copies.length}`);
        return `window ${JSON.stringify(w)}; ${copies.length} copies applied`;
      });

      await recordStep('Reopen on the laid-out parts', 'Ribbon › Output › 2D Nesting (copies still selected) › Export CSV, PDF, Sheet DXF', 'Still 10 in window, CSV, PDF and cutting DXF', async () => {
        const sel = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds)).length;
        assert(sel > 0, 'Apply leaves the packed copies selected');
        await openNesting();
        await setSheet();
        const w = await windowCount();
        assert(w.rows === 10 && w.qty === 10 && w.fromText === 0 && w.placed === 10 && w.wanted === 10, `reopened: ${JSON.stringify(w)} (52 before the fix)`);
        const out = await exportedCounts();
        assert(out.csv === 10 && out.pdf === 10 && out.dxf === 10, `files agree with the window: ${JSON.stringify(out)}`);
        await closeNesting();
        return `window ${JSON.stringify(w)}; files ${JSON.stringify(out)}`;
      });

      await recordStep('Copies made on purpose', 'Select the laid-out parts › COPY › 2D Nesting on both sets', 'The user doubled them: 20', async () => {
        const doc = await getActiveDoc(page);
        const ids = new Set(doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id));
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        assert(sel.length > 0 && sel.every((id) => ids.has(id) || doc.entities.find((e) => e.id === id)?.nestCopy), `the laid-out parts are still selected (${sel.length})`);
        await submitCli(page, 'COPY');
        await submitCli(page, '0,0');
        await submitCli(page, '0,-2000');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const copies = await packedCopies();
        assert(copies.length === 20, `COPY doubled the laid-out parts, got ${copies.length}`);
        // Select both laid-out sets (with their sheet frames) by a window drag over them, as a user does.
        const all = (await getActiveDoc(page)).entities.filter((e) => e.nestCopy && e.type === 'polyline');
        const box = all.reduce((b, e) => {
          for (const v of e.vertices) {
            b.minX = Math.min(b.minX, v.x); b.minY = Math.min(b.minY, v.y); b.maxX = Math.max(b.maxX, v.x); b.maxY = Math.max(b.maxY, v.y);
          }
          return b;
        }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const a = await worldToPagePoint(page, box.minX - 40, box.maxY + 40);
        const b = await worldToPagePoint(page, box.maxX + 40, box.minY - 40);
        await page.mouse.move(a.x, a.y);
        await waitRaf(page);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 6 });
        await waitRaf(page);
        await page.mouse.up();
        const picked = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds)).length;
        assert(picked >= 20, `the window drag picked both sets (${picked})`);
        await waitRaf(page);
        await openNesting();
        await setSheet();
        const w = await windowCount();
        assert(w.rows === 20 && w.qty === 20 && w.fromText === 0 && w.placed === 20, `both sets: ${JSON.stringify(w)}`);
        const out = await exportedCounts();
        assert(out.csv === 20 && out.pdf === 20 && out.dxf === 20, `files agree with the window: ${JSON.stringify(out)}`);
        await closeNesting();
        return `window ${JSON.stringify(w)}; files ${JSON.stringify(out)}`;
      });

      await recordStep('Repeated text without placement tags', 'Open DXF › 2D Nesting › Use ×6 for each', '4 parts, then 24 by choice', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'four.dxf', mimeType: 'application/dxf', buffer: Buffer.from(qtyReopenDxf(false, true)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 8);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await openNesting();
        await setSheet();
        const before = await windowCount();
        assert(before.qty === 4 && before.placed === 4 && before.fromText === 0, JSON.stringify(before));
        const button = page.getByRole('button', { name: 'Use ×6 for each', exact: true });
        assert(await button.count() === 1, 'one button for the whole group');
        await button.click();
        await page.waitForFunction(() => /24\s*\/\s*24/.test(document.querySelectorAll('.nest-kpi')[1]?.textContent ?? ''), null, { timeout: 30000 });
        const after = await windowCount();
        assert(after.qty === 24 && after.rows === 4 && await button.count() === 0, JSON.stringify(after));
        const files = await exportedCounts();
        assert(files.csv === 24 && files.pdf === 24 && files.dxf === 24, JSON.stringify(files));
        await closeNesting();
        return JSON.stringify({ before, after, files });
      });

      await recordStep('Workshop notes', 'Open DXF › 2D Nesting', '5 + 3, two ambiguous rows stay at 1', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'workshop.dxf', mimeType: 'application/dxf', buffer: Buffer.from(qtyReopenDxf(true)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 7);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await openNesting();
        const values = await page.getByTestId('nest-part-qty').evaluateAll(cells => cells.map(c => c.value));
        assert(values.join() === '5,3,1,1', 'quantities: ' + values);
        assert(await page.getByTestId('nest-part-check-qty').count() === 2, 'both uncertain rows are marked');
        await page.getByTestId('nest-file-input').setInputFiles({ name: 'cutoff.dwg', mimeType: 'application/octet-stream', buffer: Buffer.from('AC1015 truncated') });
        await page.getByText('cutoff.dwg: The file is not a readable drawing. Save it again as DWG or DXF in the program that created it.', { exact: true }).waitFor({ timeout: 5000 });
        await closeNesting();
        return values.join();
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
