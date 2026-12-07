/**
 * Suite 08 · 8.G[compare_data_qa] — DWG Compare, Count, Parts List (BOM), Pre-Export Check, Audit & Fix,
 * Review Trace, Share for Review and Import Markups, driven with the mouse like a real user.
 *
 * Uses a synthetic two-revision meeting room (test-lab/fixtures/compareDataQaFixture.mjs) written to a temp
 * folder at runtime — no private or customer drawings.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeMeetingRoomDxf } from '../../fixtures/compareDataQaFixture.mjs';

export default {
  id: 'compare_data_qa',
  title: 'Compare revisions, count, parts list (BOM), pre-export check, audit, review trace, share & import markups',
  commands: ['DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'PREEXPORTAUDIT', 'AUDIT', 'TRACE', 'SHAREVIEWER', 'IMPORTREDLINES'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli } = ctx;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-8g-compare-'));
    const fileA = path.join(tmpDir, 'MeetingRoom_revA.dxf');
    const fileB = path.join(tmpDir, 'MeetingRoom_revB.dxf');
    fs.writeFileSync(fileA, makeMeetingRoomDxf('A'));
    fs.writeFileSync(fileB, makeMeetingRoomDxf('B'));
    const { page, context, guards } = await ctx.openWorkflowPage();

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const noModal = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    const undo = async () => { await page.keyboard.press('Control+z'); await waitRaf(page); };
    const switchTab = async (re) => {
      await page.locator('.doc-tab', { hasText: re }).first().click();
      await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.doc-tab.active')?.textContent ?? ''), re.source, { timeout: 4000 });
      await waitRaf(page);
    };
    const windowSelect = async (x1, y1, x2, y2) => {
      const a = await worldToPagePoint(page, x1, y1);
      const b = await worldToPagePoint(page, x2, y2);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await page.mouse.up();
      await waitRaf(page);
    };
    const overlayInk = () => page.evaluate(() => {
      const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
      if (!ov) return 0;
      const d = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 16) if (d[i] > 20) n++;
      return n;
    });
    const zoomExtents = async () => { await submitCli(page, 'ZOOM'); await submitCli(page, 'E'); await waitRaf(page); };
    const readDownload = async (dl) => {
      const p = path.join(tmpDir, dl.suggestedFilename());
      await dl.saveAs(p);
      return fs.readFileSync(p, 'utf8');
    };
    /** Move the cursor next to a corner (OSNAP endpoint), wait for the ghost, click — returns overlay ink before the click. */
    const placeAtCorner = async (wx, wy) => {
      const p = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(p.x + 40, p.y + 40);
      await page.mouse.move(p.x + 3, p.y - 2, { steps: 5 });
      await waitRaf(page);
      const ink = await overlayInk();
      await page.mouse.click(p.x + 3, p.y - 2);
      await waitRaf(page);
      return ink;
    };

    try {
      await page.locator('[data-testid="file-open-input"]').setInputFiles(fileB);
      await page.waitForFunction(() => /revB/.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), null, { timeout: 10000 });
      await page.locator('[data-testid="file-open-input"]').setInputFiles(fileA);
      await page.waitForFunction(() => /revA/.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), null, { timeout: 10000 });
      await waitRaf(page);

      // ------------------------------------------------------------------ DWGCOMPARE
      await recordStep('DWG Compare', 'Ribbon > Tools > DWG Compare', 'Verb-First (0 selection)', async () => {
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^DWG Compare$/i);
        assert(/revB/.test(await page.locator('[data-testid="compare-target-select"] option:checked').innerText()), 'Compare did not pre-select the other revision');
        assert(await page.locator('[data-testid="compare-current-older"]').isChecked(), 'rev A should be guessed as the older drawing');
        await page.locator('[data-testid="compare-run-btn"]').click();
        await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 4000 });
        await noModal();
        const n = async (k) => Number(await page.locator(`[data-testid="compare-count-${k}"]`).innerText());
        assert((await n('removed')) === 1 && (await n('added')) === 7 && (await n('moved')) === 1,
          `Unexpected counts removed=${await n('removed')} added=${await n('added')} moved=${await n('moved')}`);
        const card = await page.locator('[data-testid="compare-results-panel"]').boundingBox();
        for (const [x, y] of [[5450, 3450], [5450, 550], [3000, 3790]]) {
          const p = await worldToPagePoint(page, x, y);
          assert(p.x < card.x - 4 || p.y > card.y + card.height + 4, `Result card covers the change at (${x}, ${y})`);
        }
        // Filter: Text shows only the title text change; Dimensions shows none.
        const panel = page.locator('[data-testid="compare-results-panel"]');
        await panel.locator('button', { hasText: /^Text$/ }).click();
        assert((await n('removed')) === 1 && (await n('added')) === 1 && (await n('moved')) === 0, 'Text filter counts wrong');
        await panel.locator('button', { hasText: /^Dimensions$/ }).click();
        assert(/No differences found for this filter/.test(await panel.innerText()), 'Empty filter does not say so');
        await panel.locator('button', { hasText: /^All$/ }).click();
        // CSV with plain type names and the move.
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await panel.locator('button', { hasText: /^Export CSV$/ }).click();
        const csv = await readDownload(await dlP);
        // Same separator as Excel on this computer expects (';' where decimals use a comma).
        const cs = await page.evaluate(() => ((1.5).toLocaleString().includes(',') ? ';' : ','));
        const row = (...cells) => cells.join(cs);
        assert(csv.replace(/^﻿/, '').startsWith(row('Status', 'Type')) && csv.includes(row('MOVED', 'Block', 'PLANTE')) && csv.includes(row('ADDED', 'Block', 'TAVLE')) && csv.includes(row('REMOVED', 'Text', 'MEETING ROOM rev A')), `Compare CSV content wrong: ${csv.slice(0, 300)}`);
        // Copy added objects: confirmation is bound to the list (a filter change resets it), duplicates/zero-length skipped.
        await panel.locator('button', { hasText: /^Copy 7 added object/ }).click();
        assert(await panel.locator('[aria-label="Confirm import"]').isVisible(), 'No confirmation before copying');
        await panel.locator('button', { hasText: /^Geometry$/ }).click();
        assert((await panel.locator('[aria-label="Confirm import"]').count()) === 0, 'Confirmation survived a filter change');
        await panel.locator('button', { hasText: /^All$/ }).click();
        await panel.locator('button', { hasText: /^Copy 7 added object/ }).click();
        const before = (await getActiveDoc(page)).entities.length;
        await panel.locator('[aria-label="Confirm import"] .btn-primary').click();
        await waitRaf(page);
        const after = await getActiveDoc(page);
        assert(after.entities.length === before + 5, `Expected 5 copied objects (dup chair + zero-length skipped), got ${after.entities.length - before}`);
        assert(Boolean(after.blocks.TAVLE), 'Block TAVLE (only in rev B) was not copied with the whiteboard');
        await undo();
        assert((await getActiveDoc(page)).entities.length === before, 'Ctrl+Z did not undo the copy');
        return 'Auto-target + older guess, 1/7/1 counts, card beside changes, Text/Dimensions filters, CSV, bound confirm, 5 copied + TAVLE block, undo';
      });

      await recordStep('DWG Compare', 'Compare again… from the newer drawing', 'Direction', async () => {
        await switchTab(/revB/);
        await clickRibbonTool(page, /^DWG Compare$/i);
        assert(await page.locator('[data-testid="compare-current-newer"]').isChecked(), 'rev B should be guessed as the newer drawing');
        await page.locator('[data-testid="compare-run-btn"]').click();
        await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 4000 });
        const added = Number(await page.locator('[data-testid="compare-count-added"]').innerText());
        const removed = Number(await page.locator('[data-testid="compare-count-removed"]').innerText());
        assert(added === 7 && removed === 1, `Direction not followed from the newer drawing: added=${added} removed=${removed}`);
        await page.locator('[data-testid="compare-results-panel"] [aria-label="Clear compare result"]').click();
        await waitRaf(page);
        assert((await page.locator('[data-testid="compare-results-panel"]').count()) === 0, 'Clear did not remove the result card');
        return 'From rev B the same changes read as 7 added / 1 removed; ✕ clears the overlay';
      });

      // ------------------------------------------------------------------ AUDIT (rev B has a zero-length line)
      await recordStep('Audit & Fix', 'Ribbon > Tools > Audit & Fix', 'Confirm before delete', async () => {
        await zoomExtents();
        const before = (await getActiveDoc(page)).entities.length;
        await clickRibbonTool(page, /^Audit & Fix$/i);
        const st = await summary();
        assert(st.activeCommand?.name === 'AUDIT' && /Show\/Delete\/Keep/.test(st.activeCommand.prompt), `AUDIT did not ask: ${JSON.stringify(st.activeCommand)}`);
        await page.locator('[data-testid="cli-input"]').press('Enter');
        await waitRaf(page);
        const shown = await summary();
        assert(shown.selectionIds.length === 1 && shown.entityCount === before, 'Enter must only show (select) the broken object');
        await clickRibbonTool(page, /^Audit & Fix$/i);
        await submitCli(page, 'Delete');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === before - 1, 'Delete did not remove exactly one object');
        await undo();
        assert((await getActiveDoc(page)).entities.length === before, 'Ctrl+Z did not bring the object back');
        return 'Asks Show/Delete/Keep; Enter selects only; Delete removes exactly the listed object; undo restores';
      });

      // ------------------------------------------------------------------ COUNT
      await recordStep('Count', 'Window-select 4 chairs > Ribbon > Count', 'Noun-First', async () => {
        await page.keyboard.press('Escape');
        await zoomExtents();
        await windowSelect(1800, 900, 4200, 1480);
        const sel = (await summary()).selectionIds.length;
        assert(sel === 4, `Window selection should hold the 4 lower chairs, got ${sel}`);
        await clickRibbonTool(page, /^Count$/i);
        const total = await page.locator('[data-testid="count-total"]').innerText();
        assert(/\b4\b/.test(total), `COUNT did not use the selection: "${total}"`);
        // Place the count table with ghost + OSNAP on the wall corner (6000, 0).
        await page.locator('[data-testid="count-place-table"]').click();
        await noModal();
        assert((await summary()).activeCommand?.name === 'PLACETABLE', 'Count table is not placed on the canvas');
        const ink = await placeAtCorner(6000, 0);
        assert(ink > 25, `No ghost preview while placing the count table (ink=${ink})`);
        const table = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table').pop();
        assert(table && Math.abs(table.position.x - 6000) < 1e-6 && Math.abs(table.position.y) < 1e-6,
          `Count table not snapped to the corner: ${JSON.stringify(table?.position)}`);
        assert(table.cells.some((r) => r[0] === 'STOL' && r[2] === '4'), `Count table content wrong: ${JSON.stringify(table.cells)}`);
        await undo();
        assert(!(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Undo did not remove the count table');
        return 'Selection of 4 chairs counted; table placed with ghost, snapped to (6000, 0), content checked, undo';
      });

      await recordStep('Count', 'Ribbon > Count > Select the extra copies > Delete; Esc while placing', 'Verb-First (0 selection)', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Count$/i);
        assert(/stacked|on top of each other/i.test(await page.locator('.modal-card').innerText()), 'COUNT does not warn about the stacked chair');
        await page.locator('[data-testid="count-select-duplicates"]').click();
        await noModal();
        const before = (await getActiveDoc(page)).entities.length;
        assert((await summary()).selectionIds.length === 1, 'Extra copy not selected');
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === before - 1, 'Delete did not remove the extra copy');
        await undo();
        // Esc while placing: no table, no command left behind.
        await clickRibbonTool(page, /^Count$/i);
        await page.locator('[data-testid="count-place-table"]').click();
        await noModal();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await summary()).activeCommand === null && !(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Esc left a table or command behind');
        return 'Stacked copy found, selected and deleted (undo restores); Esc while placing leaves nothing';
      });

      // ------------------------------------------------------------------ DATAEXTRACTION
      await recordStep('Parts List (BOM)', 'Ribbon > Parts List > Pick objects on canvas > window > Enter', 'Verb-First pick', async () => {
        await page.keyboard.press('Escape');
        await zoomExtents(); // before the pick: a typed ZOOM would end the pick command
        await clickRibbonTool(page, /^Parts List/i);
        await page.locator('[data-testid="bom-pick-btn"]').click();
        await noModal();
        assert((await summary()).activeCommand?.name === 'DATAEXTRACTION', 'Pick did not start canvas picking');
        await windowSelect(1800, 900, 4200, 1480);
        assert((await summary()).activeCommand?.name === 'DATAEXTRACTION', 'Dragging a box ended the pick');
        await page.locator('[data-testid="cli-input"]').press('Enter');
        await page.waitForSelector('[data-testid="bom-summary"]', { timeout: 4000 });
        assert(await page.locator('[data-testid="bom-scope-selection"]').isChecked(), 'Parts list did not switch to the picked objects');
        const text = (await page.locator('[data-testid="bom-table"]').innerText()).replace(/\s+/g, ' ');
        assert(/STOL 4 ST-100/.test(text), `Picked parts list wrong: ${text}`);
        await page.keyboard.press('Escape');
        await noModal();
        return 'Pick on canvas → window → Enter reopens the parts list with the 4 picked chairs';
      });

      await recordStep('Parts List (BOM)', 'Ribbon > Parts List > CSV + Place Table (ghost + OSNAP)', 'Canvas placement', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Parts List/i);
        const text = (await page.locator('[data-testid="bom-table"]').innerText()).replace(/\s+/g, ' ');
        assert(/STOL 11 ST-100 Conference chair/.test(text) && /TAVLE 1 WB-180/.test(text), `Parts list rows wrong: ${text}`);
        assert(await page.locator('[data-testid="bom-stacked-warning"]').isVisible(), 'Parts list does not warn that Qty includes a stacked copy');
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await page.locator('.modal-card button', { hasText: /Download CSV/ }).click();
        const dl = await dlP;
        const csv = (await readDownload(dl)).replace(/^﻿/, '');
        const sep = csv.split('\r\n')[0].includes(';') ? ';' : ',';
        const lines = csv.split('\r\n');
        assert(lines[0] === ['Item', 'Block', 'Qty', 'VARENR', 'BESKRIVELSE'].join(sep), `CSV header wrong: ${lines[0]}`);
        assert(lines.includes(['3', 'STOL', '11', 'ST-100', 'Conference chair'].join(sep)), `CSV rows wrong: ${lines.join(' | ')}`);
        assert(/_parts_list\.csv$/.test(dl.suggestedFilename()), 'CSV file name');
        await page.locator('[data-testid="bom-place-table"]').click();
        await noModal();
        const ink = await placeAtCorner(0, 4000);
        assert(ink > 25, `No ghost preview while placing the parts list (ink=${ink})`);
        const table = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table').pop();
        assert(table && Math.abs(table.position.x) < 1e-6 && Math.abs(table.position.y - 4000) < 1e-6, `Parts list not snapped to (0, 4000): ${JSON.stringify(table?.position)}`);
        assert(table.cells[0].join('|') === 'Item|Block|Qty|VARENR|BESKRIVELSE', 'Placed table columns wrong');
        await undo();
        assert(!(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Undo did not remove the parts list table');
        return 'Grouped rows with Qty + attribute columns, stacked-copy warning, CSV content, table snapped to (0, 4000) with ghost, undo';
      });

      // ------------------------------------------------------------------ PREEXPORTAUDIT
      await recordStep('Pre-Export Check', 'Ribbon > Tools > Pre-Export Check > fixes + Select & zoom', 'Visible outcome', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Pre-Export Check$/i);
        const badge = async (k) => (await page.locator(`[data-testid="preflight-${k}"] .preflight-badge`).innerText()).trim();
        assert((await badge('zeroLength')) === '1' && (await badge('zDrift')) === '1' && (await badge('stackedBlocks')) === '1', 'Preflight findings wrong');
        assert((await badge('database')) === '✓', 'Zero-length line counted twice (also as drawing error)');
        const before = (await getActiveDoc(page)).entities.length;
        await page.locator('[data-testid="preflight-zeroLength"] .mini-btn.accent').click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === before - 1 && (await badge('zeroLength')) === '✓', 'Zero-length fix');
        const zFix = page.locator('[data-testid="preflight-zDrift"] .mini-btn.accent');
        assert(/Mark as checked/.test(await zFix.innerText()), 'Already-flat imported Z should offer "Mark as checked"');
        await zFix.click();
        await waitRaf(page);
        assert((await badge('zDrift')) === '✓', 'Z note not cleared');
        await page.locator('[data-testid="preflight-stackedBlocks"] button', { hasText: /Select & zoom/ }).click();
        await noModal();
        assert((await summary()).selectionIds.length === 1, 'Select & zoom did not select the stacked copy');
        await undo();
        await undo();
        assert((await getActiveDoc(page)).entities.length === before, 'Undo did not restore the deleted zero-length line');
        return 'Findings counted once; delete zero-length; Mark as checked; Select & zoom closes and selects; undo';
      });

      // ------------------------------------------------------------------ TRACE
      await recordStep('Review Trace', 'Ribbon > View > Review Trace > New & Start > draw > Exit', 'Verb-First (0 selection)', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await zoomExtents();
        const baseCount = (await getActiveDoc(page)).entities.length;
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Review Trace$/i);
        await page.locator('[data-testid="trace-new-btn"]').click();
        await noModal();
        const traceId = (await getActiveDoc(page)).activeTraceId;
        assert(traceId, 'Trace not active after New & Start');
        await submitCli(page, 'LINE');
        const p1 = await worldToPagePoint(page, 500, 500);
        const p2 = await worldToPagePoint(page, 1500, 900);
        await page.mouse.click(p1.x, p1.y);
        await page.mouse.click(p2.x, p2.y);
        await waitRaf(page);
        // LINE is still running (waiting for its next point) when the user clicks Exit Trace.
        assert((await summary()).activeCommand?.name === 'LINE', 'LINE should still wait for its next point');
        let d = await getActiveDoc(page);
        assert(d.entities.length === baseCount, 'Drawing on the review layer changed the drawing itself');
        assert(d.traces.find((t) => t.id === traceId)?.entities.length === 1, 'Comment line not stored on the review layer');
        const exitBtn = page.locator('[data-testid="trace-exit-btn"]');
        const eb = await exitBtn.boundingBox();
        await exitBtn.click();
        await page.mouse.move(eb.x + 220, eb.y + 220, { steps: 6 });
        await waitRaf(page);
        const st = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        assert(!(await getActiveDoc(page)).activeTraceId && st.activeCommand === null && st.selectionIds.length === 0, 'Exit Trace clicked through to the drawing');
        // The unfinished LINE was ended with the trace: the next click must not draw into the drawing itself.
        const p3 = await worldToPagePoint(page, 2500, 1500);
        await page.mouse.click(p3.x, p3.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        assert((await getActiveDoc(page)).entities.length === baseCount, 'A click after Exit Trace drew into the drawing (unfinished LINE kept running)');
        // Hidden → Draw On shows the layer again; × asks before deleting a layer with comments.
        await clickRibbonTool(page, /^Review Trace$/i);
        await page.locator('.modal-card button', { hasText: /^Shown$/ }).first().click();
        await page.locator('.modal-card button', { hasText: /^Draw On$/ }).first().click();
        await noModal();
        d = await getActiveDoc(page);
        assert(d.activeTraceId === traceId && d.traces.find((t) => t.id === traceId)?.visible === true, 'Draw On did not show the hidden layer');
        await clickRibbonTool(page, /^Review Trace$/i);
        const del = page.locator(`.modal-card [aria-label^="Delete review trace"]`).first();
        await del.click();
        assert(/Delete 1 comment/.test(await del.innerText()) && (await getActiveDoc(page)).traces.length === 1, 'Deleting a layer with comments did not ask first');
        await del.click();
        await waitRaf(page);
        assert(((await getActiveDoc(page)).traces ?? []).length === 0, 'Layer not deleted after confirming');
        await page.keyboard.press('Escape');
        await noModal();
        await undo();
        assert(((await getActiveDoc(page)).traces ?? []).length === 1, 'Undo did not restore the review layer');
        return 'Comment drawn on the layer only; Exit without click-through; Draw On shows hidden layer; delete asks; undo';
      });

      // ------------------------------------------------------------------ SHAREVIEWER + IMPORTREDLINES
      await recordStep('Share for Review', 'Ribbon > Tools > Share for Review', 'Offline file', async () => {
        await clickRibbonTab(page, 'Tools');
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await clickRibbonTool(page, /^Share for Review$/i);
        const dl = await dlP;
        const html = await readDownload(dl);
        assert(/_review\.html$/.test(dl.suggestedFilename()), 'Review page file name');
        assert(/MeetingRoom_revB/.test(html) && /default-src 'none'/.test(html) && !/<script[^>]+src=/i.test(html) && !/https?:\/\/(?!www\.w3\.org)/.test(html), 'Review page is not a self-contained offline page');
        assert((await summary()).lastLogs.some((l) => /nothing is uploaded/i.test(l)), 'No plain explanation of what happens next');
        return 'Offline self-contained HTML (strict CSP, no external scripts) + next-step log';
      });

      await recordStep('Import Markups', 'Ribbon > Tools > Import Markups (own, foreign, junk file)', 'Actionable errors', async () => {
        const doc = await getActiveDoc(page);
        const myId = doc.id.replace(/[^a-zA-Z0-9_-]/g, '');
        const write = (name, obj) => { const p = path.join(tmpDir, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); return p; };
        const good = write('good.json', { format: 'Desk2D-Redlines', version: 1, drawingId: myId, drawingName: doc.name, author: 'Client', createdAt: '2026-01-01T00:00:00Z', notes: [{ x: 3000, y: 2000, text: 'Move the table' }], strokes: [{ points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] }] });
        const foreign = write('foreign.json', { format: 'Desk2D-Redlines', version: 1, drawingId: 'otherDrawing', drawingName: 'Kitchen', author: 'Client', notes: [{ x: 0, y: 0, text: 'x' }], strokes: [] });
        const junk = write('junk.json', '{"hello": 1}');
        const importFile = async (file) => {
          const fcP = page.waitForEvent('filechooser', { timeout: 5000 });
          await clickRibbonTool(page, /^Import Markups$/i);
          await (await fcP).setFiles(file);
          await page.waitForTimeout(150);
          await waitRaf(page);
        };
        const tracesBefore = ((await getActiveDoc(page)).traces ?? []).length;
        await importFile(good);
        let d = await getActiveDoc(page);
        const imported = d.traces[d.traces.length - 1];
        assert(d.traces.length === tracesBefore + 1 && imported.entities.length === 2 && !d.activeTraceId, 'Own markups not imported as an inactive layer');
        // Another drawing: the native confirm is dismissed by the harness → nothing imported, reason logged.
        await importFile(foreign);
        assert(((await getActiveDoc(page)).traces ?? []).length === tracesBefore + 1, 'Foreign markups imported without confirmation');
        assert((await summary()).lastLogs.some((l) => /Not imported .*Kitchen/.test(l)), 'No reason logged for the refused foreign file');
        await importFile(junk);
        assert((await summary()).lastLogs.some((l) => /Could not import "junk\.json": This is not a Desk2D markup file/.test(l)), 'Junk file gives no actionable message');
        return 'Own file → inactive layer with 2 comments; foreign file needs confirmation; junk explained';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
