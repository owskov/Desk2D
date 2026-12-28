// Suite 08 · 8.G[nesting_all_sheets] — a nest on more than one sheet gives cutting files for every sheet, or says
// plainly what is missing (nesting-alle-plader-01, UX finding K2, tester-nl/025).
// Synthetic drawing, opened as DXF: plate A 300×200 with a Ø40 hole and the engraving text "K-042", plate B 200×150
// with an open bend line on layer BEND, disc C Ø120. 4 of each on 1000×500 (spacing and margin 5) gives
// sheet 1: 4 A + 3 B + 4 C = 11 parts (15 contours: 11 outlines, 4 holes) and sheet 2: 1 B (1 contour).
// Mouse-first: Export Sheet DXF starts on all sheets (one file per sheet, in a ZIP), "one file" and a single sheet
// are chosen on purpose, the message counts sheets, files and parts and names what is not in the files, also in
// Dutch. After Apply, the notice says the same, and Export sheets only (DXF), SVGOUT and Plot PDF hold all 12 parts.
// Every file is read back without the Desk2D parser: outlines, holes and outer size per sheet. The bend line travels
// with plate B as marking on its own layer BEND (nesting-bukkelinjer-02); the text on layer 0 is left out and named.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { selectLanguage } from '../select-language.mjs';

const SHEET = { w: 1000, h: 500 };
const FACIT = [
  { sheet: 1, parts: 11, outlines: { 'rect 300x200': 4, 'rect 200x150': 3, 'circle r60': 4 }, holes: 4 },
  { sheet: 2, parts: 1, outlines: { 'rect 200x150': 1 }, holes: 0 },
];
const TOTAL = 12;

/** The drawing: ENTITIES only, R12 group codes (LWPOLYLINE, CIRCLE, TEXT, LINE). */
function fixtureDxf() {
  const rect = (x, y, w, h) =>
    ['0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1', '10', x, '20', y, '10', x + w, '20', y, '10', x + w, '20', y + h, '10', x, '20', y + h];
  const circle = (x, y, r) => ['0', 'CIRCLE', '8', '0', '10', x, '20', y, '30', 0, '40', r];
  const rows = [
    '0', 'SECTION', '2', 'ENTITIES',
    ...rect(0, 0, 300, 200),
    ...circle(150, 100, 20),
    '0', 'TEXT', '8', '0', '10', 20, '20', 20, '30', 0, '40', 10, '1', 'K-042',
    ...rect(0, 400, 200, 150),
    '0', 'LINE', '8', 'BEND', '10', 100, '20', 400, '30', 0, '11', 100, '21', 550, '31', 0,
    ...circle(600, 100, 60),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Closed contours in the DXF ENTITIES section (LWPOLYLINE/POLYLINE closed, CIRCLE) and what else is there. */
function readDxf(dxf) {
  const lines = dxf.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const contours = [];
  const other = {};
  /** The other objects by type and layer: "LINE@BEND". */
  const otherAt = {};
  const frames = [];
  const labels = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.layer === 'NEST_SHEET' && cur.type === 'LWPOLYLINE' && (cur.flags & 1)) {
      frames.push(cur);
    } else if (cur.layer === 'NEST_LABELS' && cur.type === 'TEXT') {
      labels.push(cur.text);
    } else if (cur.type === 'LWPOLYLINE' && (cur.flags & 1) && cur.xs.length >= 3) {
      contours.push({ kind: 'poly', minX: Math.min(...cur.xs), maxX: Math.max(...cur.xs), minY: Math.min(...cur.ys), maxY: Math.max(...cur.ys) });
    } else if (cur.type === 'CIRCLE' && cur.r !== undefined) {
      const [x] = cur.xs;
      const [y] = cur.ys;
      contours.push({ kind: 'circle', r: cur.r, minX: x - cur.r, maxX: x + cur.r, minY: y - cur.r, maxY: y + cur.r });
    } else {
      other[cur.type] = (other[cur.type] ?? 0) + 1;
      const at = `${cur.type}@${cur.layer ?? '0'}`;
      otherAt[at] = (otherAt[at] ?? 0) + 1;
    }
    cur = null;
  };
  for (let i = start + 1; start >= 0 && i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      cur = { type: v, xs: [], ys: [], flags: 0 };
    } else if (cur && c === '10') cur.xs.push(Number(v));
    else if (cur && c === '20') cur.ys.push(Number(v));
    else if (cur && c === '40' && cur.type === 'CIRCLE') cur.r = Number(v);
    else if (cur && c === '70') cur.flags = Number(v);
    else if (cur && c === '8') cur.layer = v;
    else if (cur && c === '1') cur.text = v;
  }
  flush();
  return { contours, other, otherAt, frames, labels };
}

const inside = (a, b) => a !== b && a.minX >= b.minX - 1e-6 && a.maxX <= b.maxX + 1e-6 && a.minY >= b.minY - 1e-6 && a.maxY <= b.maxY + 1e-6;
const sizeKey = (c) => {
  if (c.kind === 'circle') return `circle r${Math.round(c.r)}`;
  const w = c.maxX - c.minX;
  const h = c.maxY - c.minY;
  return `rect ${Math.round(Math.max(w, h))}x${Math.round(Math.min(w, h))}`;
};

/** Outlines (by size), holes and the outer size of one sheet's contours. */
function sheetFacts(contours) {
  const outlines = {};
  let holes = 0;
  for (const c of contours) {
    if (contours.some((o) => inside(c, o))) holes++;
    else outlines[sizeKey(c)] = (outlines[sizeKey(c)] ?? 0) + 1;
  }
  const box = contours.length
    ? {
        minX: Math.min(...contours.map((c) => c.minX)),
        minY: Math.min(...contours.map((c) => c.minY)),
        maxX: Math.max(...contours.map((c) => c.maxX)),
        maxY: Math.max(...contours.map((c) => c.maxY)),
      }
    : null;
  const parts = Object.values(outlines).reduce((a, b) => a + b, 0);
  return { outlines, holes, parts, contours: contours.length, box };
}

/** Sheets placed side by side in one file: split the contours where the gap between sheets is. */
function splitSheets(contours) {
  const sorted = [...contours].sort((a, b) => a.minX - b.minX);
  const groups = [];
  let reach = -Infinity;
  for (const c of sorted) {
    if (c.minX > reach + 50) groups.push([]);
    groups[groups.length - 1].push(c);
    reach = Math.max(reach, c.maxX);
  }
  return groups;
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

export default {
  id: 'nesting_all_sheets',
  title: '2D Nesting on 2 sheets: the sheet export holds every sheet by default, one sheet only on purpose, and every message counts sheets, files and parts and names what is left out',
  commands: ['NEST', 'DXFOUT', 'SVGOUT', 'PLOT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const status = () => page.getByTestId('nest-status').innerText();
    const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
    const bytesOf = async (download) => readFile(await download.path());
    const exportBtn = page.getByTestId('nest-export-dxf-btn');
    const dialog = page.getByTestId('confirm-dialog');
    // NEST_ALL_SHEETS_SCREENSHOTS=<dir>: the footer with the sheet note at 1280 and 1920 px (review only).
    const shots = async (name) => {
      const dir = process.env.NEST_ALL_SHEETS_SCREENSHOTS;
      if (!dir) return;
      await mkdir(dir, { recursive: true });
      const size = page.viewportSize();
      for (const width of [1280, 1920]) {
        await page.setViewportSize({ width, height: width === 1280 ? 800 : 1080 });
        await waitRaf(page);
        await page.screenshot({ path: path.join(dir, `${name}-${width}.png`) });
      }
      await page.setViewportSize(size);
      await waitRaf(page);
    };

    const expectSheet = (facts, want, label) => {
      assert(facts.parts === want.parts, `${label}: ${facts.parts} parts, facit ${want.parts} (${JSON.stringify(facts.outlines)})`);
      for (const [k, n] of Object.entries(want.outlines)) {
        assert(facts.outlines[k] === n, `${label}: ${facts.outlines[k] ?? 0} × ${k}, facit ${n} (${JSON.stringify(facts.outlines)})`);
      }
      assert(facts.holes === want.holes, `${label}: ${facts.holes} holes, facit ${want.holes}`);
    };
    const expectZeroed = (facts, label) => {
      const b = facts.box;
      assert(b && b.minX >= -1e-6 && b.minY >= -1e-6 && b.maxX <= SHEET.w + 1e-6 && b.maxY <= SHEET.h + 1e-6,
        `${label}: contours must lie on the ${SHEET.w} × ${SHEET.h} sheet at (0, 0): ${JSON.stringify(b)}`);
    };
    const boxText = (b) => `${(b.maxX - b.minX).toFixed(0)} × ${(b.maxY - b.minY).toFixed(0)}`;
    const openStudio = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
    };
    const order = async () => {
      const qty = page.locator('[data-testid="nest-part-qty"]');
      assert((await qty.count()) === 3, `3 parts detected, got ${await qty.count()}`);
      for (let i = 0; i < 3; i++) {
        await qty.nth(i).fill('4');
        await qty.nth(i).press('Tab');
      }
      await page.getByTestId('nest-sheet-w').fill(String(SHEET.w));
      await page.getByTestId('nest-sheet-w').press('Tab');
      await page.getByTestId('nest-sheet-h').fill(String(SHEET.h));
      await page.getByTestId('nest-sheet-h').press('Tab');
      await page.waitForFunction(
        (n) => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && /\d/.test(btn.textContent || '') && (btn.textContent || '').includes(String(n));
        },
        TOTAL,
        { timeout: 20000 },
      );
      await waitRaf(page);
    };

    try {
      await recordStep('2D Nesting', 'Open DXF › Ribbon › Output › 2D Nesting › Qty 4 · 1000 × 500', 'Fixture: 12 parts on 2 sheets', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'k2-two-sheets.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtureDxf()) });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('k2-two-sheets'), null, { timeout: 10000 });
        await waitRaf(page);
        await openStudio();
        await order();
        const tabs = await page.locator('.nest-sheet-tab').allInnerTexts();
        assert(tabs.length === 3, `2 sheet tabs and All, got ${JSON.stringify(tabs)}`);
        return `tabs ${tabs.join(' | ')}`;
      });

      await recordStep('Export Sheet DXF', 'Nesting Studio › Export Sheet DXF (as it starts)', 'Every sheet in the files; the button says 2 sheets', async () => {
        await page.locator('#nest-tab-1').click();
        const label = await exportBtn.innerText();
        assert(/ZIP.*all 2 sheets/i.test(label), `sheet 2 preview still exports the full ZIP: ${label}`);
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), exportBtn.click()]);
        const name = download.suggestedFilename();
        const bytes = await bytesOf(download);
        if (!/\.zip$/i.test(name)) {
          const facts = sheetFacts(readDxf(bytes.toString('utf8')).contours);
          assert(false, `"${label}" wrote one DXF "${name}" with ${facts.parts} of ${TOTAL} parts (${facts.contours} contours); status "${await status()}"`);
        }
        assert(/\b2\b/.test(label), `the export button names the 2 sheets: "${label}"`);
        const entries = [...unzipStored(bytes)].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
        assert(entries.length === 2 && entries.every(([n]) => /\.dxf$/i.test(n)), `2 DXF files: ${entries.map(([n]) => n).join(', ')}`);
        const seen = [];
        let bendLines = 0;
        for (const [i, [entry, data]] of entries.entries()) {
          const read = readDxf(data.toString('utf8'));
          const facts = sheetFacts(read.contours);
          assert(new RegExp(`sheet_${i + 1}\\.dxf$`).test(entry), `file ${i + 1} is named after its sheet: ${entry}`);
          expectSheet(facts, FACIT[i], entry);
          expectZeroed(facts, entry);
          assert(read.frames.length === 1 && read.labels.length === 1 && read.labels[0] === `Sheet ${i + 1}`, `${entry}: numbered reference frame`);
          // Apart from the sheet number, no text. The bend line travels as marking on its own layer.
          assert(!read.other.TEXT && Object.keys(read.otherAt).every((k) => k === 'LINE@BEND'), `${entry}: no text, lines only on BEND: ${JSON.stringify(read.otherAt)}`);
          bendLines += read.otherAt['LINE@BEND'] ?? 0;
          seen.push(`${entry}: ${facts.parts} parts, ${facts.contours} contours (${facts.holes} holes), ${boxText(facts.box)}`);
        }
        assert(bendLines === 4, `the 4 bend lines travel with plate B, got ${bendLines}`);
        const msg = await status();
        for (const want of [/2 sheets/, /2 DXF files/, /sheet 1: 11/, /sheet 2: 1\b/, /texts on layer 0: 4/]) {
          assert(want.test(msg), `the message says ${want}: "${msg}"`);
        }
        assert(!/BEND|bend/.test(msg), `the bend lines are in the files, so the message does not call them left out: "${msg}"`);
        assert(!/unplaced/i.test(msg), `nothing is unplaced, so the message does not mention it: "${msg}"`);
        await shots('all-sheets');
        return `${name} → ${seen.join(' · ')} — "${msg}"`;
      });

      await recordStep('Export Sheet DXF', 'Nesting Studio › Export › All sheets in one file', 'One file, 12 parts, sheets side by side', async () => {
        await page.getByTestId('nest-export-scope').selectOption('combined');
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), exportBtn.click()]);
        const name = download.suggestedFilename();
        assert(/all_sheets\.dxf$/.test(name), `one DXF of all sheets: ${name}`);
        const read = readDxf((await bytesOf(download)).toString('utf8'));
        assert(read.frames.length === 2 && read.labels.join(',') === 'Sheet 1,Sheet 2', 'both numbered reference frames');
        const groups = splitSheets(read.contours);
        assert(groups.length === 2, `the 2 sheets lie side by side in the file, got ${groups.length} groups`);
        groups.forEach((g, i) => expectSheet(sheetFacts(g), FACIT[i], `${name} sheet ${i + 1}`));
        const msg = await status();
        assert(/2 sheets/.test(msg) && /1 DXF file\b/.test(msg) && /12/.test(msg), `the message says 2 sheets in 1 file with 12 parts: "${msg}"`);
        return `${name}: ${groups.map((g, i) => `sheet ${i + 1} ${sheetFacts(g).parts} parts`).join(', ')} — "${msg}"`;
      });

      await recordStep('Export Sheet DXF', 'Nesting Studio › Export › Only sheet 2', 'A single sheet is chosen on purpose and the rest is named', async () => {
        await page.getByTestId('nest-export-scope').selectOption('sheet-2');
        const note = page.getByTestId('nest-export-sheets-note');
        assert(/sheet 2 of 2/i.test(await note.innerText()) && /11/.test(await note.innerText()), `the note warns that 11 parts are not in the file: "${await note.innerText()}"`);
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), exportBtn.click()]);
        const name = download.suggestedFilename();
        assert(/sheet_2\.dxf$/.test(name), `sheet 2 only: ${name}`);
        const read = readDxf((await bytesOf(download)).toString('utf8'));
        assert(read.frames.length === 1 && read.labels.join(',') === 'Sheet 2', 'only the sheet 2 reference frame');
        const facts = sheetFacts(read.contours);
        expectSheet(facts, FACIT[1], name);
        expectZeroed(facts, name);
        const msg = await status();
        assert(/sheet 2 of 2/i.test(msg) && /sheet 1: 11/.test(msg), `the message names the sheet that is not in the file: "${msg}"`);
        await shots('only-sheet-2');
        // Back to the start: every sheet.
        await page.getByTestId('nest-export-scope').selectOption('each');
        return `${name}: ${facts.parts} part, ${boxText(facts.box)} — "${msg}"`;
      });

      await recordStep('Dutch app', 'Taal NL › 2D Nesting › Exporteren', 'The message is Dutch', async () => {
        await page.getByRole('button', { name: /^Cancel$/ }).click();
        const discard = page.getByTestId('nest-discard-close-btn');
        if (await discard.isVisible().catch(() => false)) await discard.click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 5000 });
        await selectLanguage(page, 'nl');
        await page.locator('[data-ribbon-tab="output"]').click();
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="NEST"]').first().click();
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        await order();
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), exportBtn.click()]);
        const msg = await status();
        // The file name is the same in every language; the words around it must be Dutch.
        const words = msg.split(download.suggestedFilename()).join('');
        assert(/2 platen/.test(words) && /2 DXF-bestanden/.test(words) && !/Exported|sheets?\b|engraving|parts/i.test(words), `Dutch message: "${msg}"`);
        const btn = await exportBtn.innerText();
        assert(/2 platen/.test(btn), `Dutch button: "${btn}"`);
        return `${download.suggestedFilename()} — "${msg}" · button "${btn}"`;
      });

      await recordStep('2D Nesting', 'Nesting Studio › Apply (NL)', 'The notice counts the sheets and names what is not on them', async () => {
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        const notice = await page.getByTestId('file-notice').innerText();
        assert(/2 platen/.test(notice) && /11/.test(notice) && /teksten op laag 0: 4/.test(notice), `Dutch notice after Apply: "${notice}"`);
        await selectLanguage(page, 'en');
        return `"${notice.replace(/\s+/g, ' ').slice(0, 300)}"`;
      });

      await recordStep('Export sheets only', 'Notice › Export sheets only (DXF) · SVGOUT · Plot PDF', 'All 12 parts in each file; the log counts the sheets', async () => {
        const btn = page.getByTestId('file-notice-nest-sheets');
        await btn.waitFor({ state: 'visible', timeout: 5000 });
        const [dxf] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), btn.click()]);
        const read = readDxf((await bytesOf(dxf)).toString('utf8'));
        const groups = splitSheets(read.contours);
        assert(groups.length === 2, `${dxf.suggestedFilename()}: 2 sheets, got ${groups.length}`);
        groups.forEach((g, i) => expectSheet(sheetFacts(g), FACIT[i], `${dxf.suggestedFilename()} sheet ${i + 1}`));
        const log = await lastLogs();
        assert(/2 sheets/.test(log) && /sheet 1: 11/.test(log) && /sheet 2: 1\b/.test(log), `the log counts the sheets: ${log.slice(-500)}`);
        assert(/texts on layer 0: 4/.test(log), `the log names the text that is not in the file, with its layer: ${log.slice(-500)}`);

        const [svg] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), (async () => {
          await submitCli(page, 'SVGOUT');
          if (await dialog.isVisible().catch(() => false)) await page.getByTestId('confirm-dialog-confirm').click();
        })()]);
        const svgText = (await bytesOf(svg)).toString('utf8');
        const circles = (svgText.match(/<circle\b/g) ?? []).length;
        const shapes = (svgText.match(/<(?:path|polyline|polygon|rect)\b/g) ?? []).length;
        assert(circles + shapes === 16, `${svg.suggestedFilename()}: 16 contours (12 outlines + 4 holes), got ${circles} circles + ${shapes} paths`);

        assert((await ctx.getActiveDoc(page)).activeSpace === 'model', 'First PDF must start in Model');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Plot PDF$/i);
        const download = page.locator('.modal-card').getByRole('button', { name: /^Download Vector PDF$/ });
        await download.waitFor({ state: 'visible', timeout: 5000 });
        assert(await page.getByTestId('plot-nest-sheets').isChecked(), 'Plot PDF starts on Sheets only');
        // For the laser: no title block, so every subpath in the PDF is a contour of a part or its bend line.
        if (await page.getByTestId('plot-title-block').isChecked()) await page.getByTestId('plot-title-block').uncheck();
        const [pdf] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), download.click()]);
        const subpaths = countPdfSubpaths(await bytesOf(pdf));
        // 16 contours of the parts and the 4 bend lines that travel with plate B as marking (nesting-bukkelinjer-02).
        assert(subpaths === 16 + 4, `${pdf.suggestedFilename()}: 16 contours + 4 bend lines, got ${subpaths}`);
        // Plot the same nested job from an actual paper layout. Neither stock frames nor originals belong in it.
        const project = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        project.document.name = 'Nested parts';
        project.document.layouts = [{ id: 'layout-1', name: 'Parts', paperSize: 'A3', orientation: 'landscape',
          scale: 0, monochrome: false, showTitleBlock: false, title: '', author: '', drawingNumber: '', revision: '' }];
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Nested parts.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.getByTestId('space-tab-Parts').click();
        await waitRaf(page);
        assert((await ctx.getActiveDoc(page)).activeSpace === 'layout-1', 'Second PDF must start on the sheet');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Plot PDF$/i);
        assert(await page.getByTestId('plot-nest-sheets').isChecked(), 'Sheets only must also be selected on the layout');
        const [sheetPdf] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), download.click()]);
        const sheetPaths = countPdfSubpaths(await bytesOf(sheetPdf));
        assert(sheetPaths === subpaths, `Sheet PDF: expected the same 20 paths as Model, got ${sheetPaths}`);
        return `${dxf.suggestedFilename()} ${groups.map((g) => sheetFacts(g).parts).join(' + ')} parts; ${svg.suggestedFilename()} ${circles + shapes} contours; ${pdf.suggestedFilename()} ${subpaths} subpaths`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
