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
import { pathToFileURL } from 'node:url';
import { buildDxf } from '../../fixtures/synthetic-laser-dxf.mjs';
import { BRACKET_FACIT, makeBracketCompareDxf, makeCrowdedDimensionsDxf, makeMeetingRoomDxf, makeNestedKitchenDxf, makeRenumberedLineDxf } from '../../fixtures/compareDataQaFixture.mjs';

export default {
  id: 'compare_data_qa',
  title: 'Compare revisions, count, parts list (BOM), pre-export check, audit, review trace, share & import markups',
  commands: ['DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'PREEXPORTAUDIT', 'AUDIT', 'TRACE', 'SHAREVIEWER', 'IMPORTREDLINES'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, worldToPagePoint, waitForMeasuredCanvas, clickRibbonTab, clickRibbonTool, waitRaf, submitCli } = ctx;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-8g-compare-'));
    const fileA = path.join(tmpDir, 'MeetingRoom_revA.dxf');
    const fileB = path.join(tmpDir, 'MeetingRoom_revB.dxf');
    fs.writeFileSync(fileA, makeMeetingRoomDxf('A'));
    fs.writeFileSync(fileB, makeMeetingRoomDxf('B'));
    const captureDir = process.env.COMPARE_QA_CAPTURE_DIR;
    const captureWidth = Number(process.env.COMPARE_QA_CAPTURE_WIDTH || 1280);
    const viewport = captureDir ? { width: captureWidth, height: captureWidth === 1920 ? 1080 : 720 } : undefined;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
    const capture = async (name, target = page) => {
      if (!captureDir) return;
      const dir = path.join(captureDir, String(captureWidth));
      fs.mkdirSync(dir, { recursive: true });
      await waitRaf(target);
      await target.screenshot({ path: path.join(dir, `${name}.png`) });
    };

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const noModal = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    // The results panel, Symbol Library and window resizes change the canvas size: map only once the app measured it.
    const waitForVisibleChanges = async () => { await waitForMeasuredCanvas(page); await page.waitForFunction((points) => {
      const viewport = document.querySelector('[data-testid="cad-viewport"]');
      if (!viewport) return false;
      const { left, top } = viewport.getBoundingClientRect();
      return points.every(([x, y]) => {
        const point = window.__DESK2D_TEST__.worldToScreen(x, y, 0);
        if (!point) return false;
        const target = document.elementFromPoint(left + point.x, top + point.y);
        return viewport.contains(target) && !target.closest('.compare-results-panel');
      });
    }, [[5450, 3450], [5450, 550], [3000, 3790], [4550, 3550], [5570, 550], [3000, 3830]], { timeout: 4000 }); };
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
    const canvasInkAt = async (wx, wy, color, radius = 4, layer = 'scene') => {
      const point = await worldToPagePoint(page, wx, wy);
      return page.getByTestId(`cad-${layer}-canvas`).evaluate((canvas, { point, color, radius }) => {
        const box = canvas.getBoundingClientRect();
        const x = Math.round((point.x - box.left) * canvas.width / box.width);
        const y = Math.round((point.y - box.top) * canvas.height / box.height);
        const size = radius * 2 + 1;
        const pixels = canvas.getContext('2d').getImageData(x - radius, y - radius, size, size).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] <= 30) continue;
          const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
          // A thin line can split across two pixel rows. Match its hue through
          // antialiasing while excluding the yellow/magenta revision clouds.
          if (!color ||
              (color === 'green' && g - r > 40 && g - b > 30) ||
              (color === 'red' && r - g > 55 && r - b > 45 && b >= g - 14) ||
              (color === 'blue' && b - r > 45 && b - g > 35) ||
              (color === 'orange' && r - b > 110 && g - b > 50 && r - g > 30)) count++;
        }
        return count;
      }, { point, color, radius });
    };
    const sceneSnapshot = () => page.locator('[data-testid="cad-scene-canvas"]').evaluate((canvas) => canvas.toDataURL());
    const zoomExtents = async () => { await submitCli(page, 'ZOOM'); await submitCli(page, 'E'); await waitRaf(page); };
    const readDownload = async (dl) => {
      const p = path.join(tmpDir, dl.suggestedFilename());
      await dl.saveAs(p);
      return fs.readFileSync(p, 'utf8');
    };
    /** Sample the ghost away from the OSNAP glyph, then compare the scene before and after the click. */
    const placeAtCorner = async (wx, wy, evidenceName) => {
      const p = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(p.x + 40, p.y + 40);
      await page.mouse.move(p.x + 3, p.y - 2, { steps: 5 });
      await waitRaf(page);
      const ink = await canvasInkAt(wx + 210, wy, null, 3, 'overlay');
      const before = await sceneSnapshot();
      await capture(`${evidenceName}-ghost`);
      await page.mouse.click(p.x + 3, p.y - 2);
      await waitRaf(page);
      assert(await sceneSnapshot() !== before, 'Placing the table did not change the rendered scene');
      await capture(evidenceName);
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
        // The title text "rev A" → "rev B" is the same text object, changed: not removed + added.
        assert((await n('removed')) === 1 && (await n('added')) === 6 && (await n('moved')) === 1 && (await n('changed')) === 1,
          `Unexpected counts removed=${await n('removed')} added=${await n('added')} moved=${await n('moved')} changed=${await n('changed')}`);
        // Auto-zoom is applied on the next canvas frames. Wait for its visible result.
        await waitForVisibleChanges();
        await waitRaf(page);
        await capture('01-dwgcompare');
        assert(await canvasInkAt(3000, 3830, 'green', 8) > 0, 'New whiteboard block outline is missing its green highlight');
        assert(await canvasInkAt(4550, 3550, 'red') > 0, 'Removed cabinet block outline is missing its red highlight');
        assert(await canvasInkAt(5570, 550, 'blue') > 0, 'New plant outline is missing its blue move highlight');
        assert(await canvasInkAt(2750, 2000, 'green') === 0, 'Hidden guide line is visible in the overlay');
        // Filter: Text shows only the title text change; Dimensions shows none.
        const panel = page.locator('[data-testid="compare-results-panel"]');
        await panel.locator('button', { hasText: /^Text$/ }).click();
        assert((await n('removed')) === 0 && (await n('added')) === 0 && (await n('moved')) === 0 && (await n('changed')) === 1, 'Text filter counts wrong');
        await panel.locator('button', { hasText: /^Dimensions$/ }).click();
        assert(/No differences found for this filter/.test(await panel.innerText()), 'Empty filter does not say so');
        await panel.locator('button', { hasText: /^All$/ }).click();
        // CSV with plain type names and the move.
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await panel.locator('button', { hasText: /^Export CSV$/ }).click();
        const csv = await readDownload(await dlP);
        // The app language's separator, as the other lists (sammenlign-panel-01): ',' in English, ';' where decimals use a comma.
        const cs = ',';
        const row = (...cells) => cells.join(cs);
        assert(csv.replace(/^﻿/, '').startsWith(row('Status', 'Type')) && csv.includes(row('MOVED', 'Block', 'PLANTE')) && csv.includes(row('ADDED', 'Block', 'TAVLE')) && csv.includes(row('REMOVED', 'Block', 'SKAB')) && csv.includes(row('CHANGED', 'Text', 'MEETING ROOM rev B')) && csv.includes('Text: MEETING ROOM rev A → MEETING ROOM rev B'), `Compare CSV content wrong: ${csv.slice(0, 300)}`);
        // Copy added objects: confirmation is bound to the list (a filter change resets it), duplicates/zero-length skipped.
        const copyAdded = panel.locator('button', { hasText: /^Copy 6 added objects from “#\d+ MeetingRoom_revB” into “#\d+ MeetingRoom_revA” \(this drawing\)/ });
        const confirmImport = panel.getByRole('alertdialog', { name: 'Confirm import' });
        for (const keys of [[], ['Tab'], ['Shift+Tab', 'Shift+Tab']]) {
          await copyAdded.click();
          await confirmImport.waitFor();
          const cancel = confirmImport.getByRole('button', { name: 'Cancel' });
          assert(await cancel.evaluate((button) => button === document.activeElement), 'Copy confirmation did not focus Cancel');
          for (const key of keys) await page.keyboard.press(key);
          if (keys.length) {
            assert(await confirmImport.evaluate((dialog) => !dialog.contains(document.activeElement)),
              'The test must move focus outside the Copy confirmation');
          }
          await page.keyboard.press('Escape');
          await confirmImport.waitFor({ state: 'hidden' });
          await page.waitForFunction(() => document.activeElement?.classList.contains('compare-import-btn'), null, { timeout: 3000 });
        }
        await copyAdded.click();
        const wall = await worldToPagePoint(page, 1500, 75);
        await page.mouse.click(wall.x, wall.y);
        const ltScale = page.getByLabel('LT Scale', { exact: true });
        if (!(await ltScale.isVisible())) await page.keyboard.press('Control+1');
        await ltScale.waitFor();
        const scaleBefore = await ltScale.inputValue();
        const entitiesBeforeEscape = (await getActiveDoc(page)).entities;
        await ltScale.fill('99999');
        await page.keyboard.press('Escape');
        assert(await ltScale.inputValue() === scaleBefore, 'Escape did not discard the Properties edit');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(entitiesBeforeEscape),
          'Escape in Properties changed the drawing');
        assert(await confirmImport.isVisible(), 'Escape in Properties closed the Copy confirmation');

        const cli = page.getByTestId('cli-input');
        const cancelCopyFromIdleCli = async () => {
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'cli-input', null, { timeout: 3000 });
          assert(await cli.inputValue() === '', 'Copy Escape test requires an empty command line');
          assert(await confirmImport.isVisible(), 'Copy confirmation was closed before Escape from the empty command line');
          await page.keyboard.press('Escape');
          await confirmImport.waitFor({ state: 'hidden' });
          await page.waitForFunction(() => document.activeElement?.classList.contains('compare-import-btn'), null, { timeout: 3000 });
          assert(await copyAdded.evaluate((button) => document.activeElement === button), 'Copy button did not regain focus');
        };
        await cli.fill('LINE');
        await page.keyboard.press('Escape');
        assert(await cli.inputValue() === '', 'Escape did not clear the command line');
        assert(await confirmImport.isVisible(), 'Escape in the command line closed the Copy confirmation');
        await cancelCopyFromIdleCli();
        await copyAdded.click();

        const canvasPoint = await worldToPagePoint(page, 3000, 500);
        await page.mouse.click(canvasPoint.x, canvasPoint.y, { button: 'right' });
        const contextMenu = page.locator('.cad-context-menu');
        await contextMenu.waitFor();
        await page.keyboard.press('Escape');
        await contextMenu.waitFor({ state: 'hidden' });
        assert(await confirmImport.isVisible(), 'Escape closed both the context menu and Copy confirmation');

        await page.keyboard.down('Shift');
        await page.mouse.click(canvasPoint.x, canvasPoint.y, { button: 'right' });
        await page.keyboard.up('Shift');
        const osnapMenu = contextMenu.filter({ hasText: /ONE-SHOT OSNAP OVERRIDE/i });
        await osnapMenu.waitFor();
        await page.keyboard.press('Escape');
        await osnapMenu.waitFor({ state: 'hidden' });
        assert(await confirmImport.isVisible(), 'Escape closed both the OSNAP menu and Copy confirmation');

        await submitCli(page, 'PARAMETERS');
        const parameters = page.locator('.modal-docked[role="dialog"]');
        await parameters.waitFor();
        assert(await confirmImport.isVisible(), 'Opening docked Parameters closed the Copy confirmation');
        await page.keyboard.down('Shift');
        await page.mouse.click(canvasPoint.x, canvasPoint.y, { button: 'right' });
        await page.keyboard.up('Shift');
        await osnapMenu.waitFor();
        await page.keyboard.press('Escape');
        await osnapMenu.waitFor({ state: 'hidden' });
        assert(await parameters.isVisible(), 'Escape from OSNAP closed docked Parameters');
        assert(await confirmImport.isVisible(), 'Escape from OSNAP closed Copy beside docked Parameters');
        await page.keyboard.press('Escape');
        await confirmImport.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.classList.contains('compare-import-btn'), null, { timeout: 3000 });
        assert(await parameters.isVisible(), 'Escape from Copy closed docked Parameters');
        await parameters.locator('.modal-header').getByRole('button', { name: 'Close', exact: true }).click();
        await parameters.waitFor({ state: 'hidden' });

        // Each dock configuration must leave the Compare controls reachable by a real pointer click.
        const changeFilters = panel.getByRole('group', { name: 'Show changes' });
        const allChanges = changeFilters.getByRole('button', { name: 'All', exact: true });
        const clickFilter = async (label) => {
          const filter = changeFilters.getByRole('button', { name: label, exact: true });
          await filter.click({ timeout: 3000 });
          assert(await filter.getAttribute('aria-pressed') === 'true', `${label} did not become the active Compare filter`);
        };
        const closeParameters = parameters.locator('.modal-header').getByRole('button', { name: 'Close', exact: true });
        const zoomToVisibleChanges = async () => {
          await panel.getByRole('button', { name: 'Zoom to changes', exact: true }).click();
          await waitRaf(page);
          await waitForVisibleChanges();
        };
        await submitCli(page, 'PARAMETERS');
        await parameters.waitFor();
        await clickFilter('Text');
        await clickFilter('All');
        assert(await parameters.isVisible(), 'A Compare filter click closed Parameters');
        await zoomToVisibleChanges();
        await closeParameters.click();

        await submitCli(page, 'TOOLPALETTES');
        const symbolPalette = page.getByTestId('symbol-palette');
        await symbolPalette.waitFor();
        await submitCli(page, 'PARAMETERS');
        await parameters.waitFor();
        await clickFilter('Geometry');
        await clickFilter('All');
        assert(await parameters.isVisible() && await symbolPalette.isVisible(), 'A Compare filter click closed a dock');
        await zoomToVisibleChanges();
        await copyAdded.click();
        assert(await confirmImport.isVisible(), 'Copy could not open with both docks visible');
        await confirmImport.getByRole('button', { name: 'Cancel' }).click();
        assert(await allChanges.getAttribute('aria-pressed') === 'true', 'Cancelling Copy changed the Compare filter');
        await capture('01-dwgcompare-with-docks');

        const originalViewport = page.viewportSize();
        try {
          for (const viewport of [{ width: 720, height: 540 }, { width: 800, height: 450 }]) {
            await page.setViewportSize(viewport);
            await clickFilter('Geometry');
            await clickFilter('All');
            assert(await parameters.isVisible() && await symbolPalette.isVisible(), 'A Compare click closed a dock after resizing');
          }
        } finally {
          await page.setViewportSize(originalViewport);
        }
        await closeParameters.click();
        try {
          await page.setViewportSize({ width: 720, height: 540 });
          await clickFilter('Geometry');
          await clickFilter('All');
          assert(await symbolPalette.isVisible(), 'A Compare click closed Symbol Library after resizing');
          await page.setViewportSize({ width: 1024, height: 600 });
          await zoomToVisibleChanges();
          await symbolPalette.getByRole('button', { name: 'Close Symbol Library' }).click();
          await symbolPalette.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: 720, height: 540 });
          await zoomToVisibleChanges();
          await page.setViewportSize({ width: 640, height: 480 });
          await zoomExtents();
          await panel.getByRole('button', { name: 'Compare again…', exact: true }).click();
          await page.getByTestId('compare-run-btn').click();
          await noModal();
          await waitForVisibleChanges();
        } finally {
          await page.setViewportSize(originalViewport);
        }
        await zoomToVisibleChanges();

        for (const command of ['PARAMETERS', 'UNITS']) {
          await copyAdded.click();
          await submitCli(page, command);
          const dialog = page.locator('.modal-card[role="dialog"]');
          await dialog.waitFor();
          if (command === 'PARAMETERS') await dialog.getByTestId('param-new-name').focus();
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          await cancelCopyFromIdleCli();
        }
        await copyAdded.click();
        await submitCli(page, 'LINE');
        await page.mouse.click(canvasPoint.x, canvasPoint.y);
        const prompt = page.getByTestId('cli-prompt');
        await prompt.filter({ hasText: /next point/i }).waitFor();
        assert(await cli.evaluate((input) => document.activeElement !== input),
          'Placing the first point should leave focus outside the command input');
        await page.keyboard.press('Escape');
        const activeCommandRow = page.locator('.cli-input-row-active');
        await activeCommandRow.waitFor({ state: 'hidden' });
        assert(await confirmImport.isVisible(), 'Escape after a canvas click closed Copy before cancelling LINE');
        await page.keyboard.press('Escape');
        await confirmImport.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.classList.contains('compare-import-btn'), null, { timeout: 3000 });

        await copyAdded.click();
        await submitCli(page, 'LINE');
        await activeCommandRow.waitFor();
        await confirmImport.getByRole('button', { name: 'Cancel' }).focus();
        await page.keyboard.press('Escape');
        await confirmImport.waitFor({ state: 'hidden' });
        assert(await activeCommandRow.isVisible(), 'Escape on the Copy Cancel button also cancelled LINE');
        await page.keyboard.press('Escape');
        await activeCommandRow.waitFor({ state: 'hidden' });
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(entitiesBeforeEscape),
          'Cancelling LINE or dismissing the context menus or Copy confirmation changed the drawing');
        await copyAdded.click();
        assert(await confirmImport.isVisible(), 'Copy did not reopen the confirmation after Escape');
        const wheelIsFree = await panel.evaluate((card) =>
          card.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 72 })));
        assert(wheelIsFree, 'Canvas intercepted mouse-wheel scrolling over the result card');
        const scrollable = await panel.evaluate((card) => card.scrollHeight > card.clientHeight);
        if (scrollable) {
          await panel.evaluate((card) => { card.scrollTop = 0; });
          const zoomBefore = (await getActiveDoc(page)).camera.zoom;
          await panel.hover();
          await page.mouse.wheel(0, 100);
          await page.waitForFunction(() => document.querySelector('.compare-results-panel')?.scrollTop > 0);
          assert((await getActiveDoc(page)).camera.zoom === zoomBefore, 'Scrolling the Compare card zoomed the canvas');
        }
        await panel.locator('button', { hasText: /^Geometry$/ }).click();
        assert((await panel.locator('[aria-label="Confirm import"]').count()) === 0, 'Confirmation survived a filter change');
        await panel.locator('button', { hasText: /^All$/ }).click();
        await copyAdded.click();
        const before = (await getActiveDoc(page)).entities.length;
        await panel.locator('[aria-label="Confirm import"] .btn-primary').click();
        await waitRaf(page);
        const after = await getActiveDoc(page);
        assert(after.entities.length === before + 4, `Expected 4 copied objects (dup chair + zero-length skipped, changed title kept), got ${after.entities.length - before}`);
        assert(Boolean(after.blocks.TAVLE), 'Block TAVLE (only in rev B) was not copied with the whiteboard');
        assert(after.layers.find((l) => l.name === 'HELPER')?.visible &&
          after.blocks.TAVLE.entities.some((e) => e.layer === 'HELPER' && e.visible === false),
          'The copied whiteboard made its ignored helper line visible on the target layer');
        await undo();
        assert((await getActiveDoc(page)).entities.length === before, 'Ctrl+Z did not undo the copy');
        return 'Auto-target, 1/6/1/1 counts (title text changed), visible red/green/blue block outlines, filters, CSV, bound confirm, 4 copied + TAVLE block, undo';
      });

      await recordStep('DWG Compare', 'Compare again… from the newer drawing', 'Direction', async () => {
        await switchTab(/revB/);
        await clickRibbonTool(page, /^DWG Compare$/i);
        assert(await page.locator('[data-testid="compare-current-newer"]').isChecked(), 'rev B should be guessed as the newer drawing');
        await page.locator('[data-testid="compare-run-btn"]').click();
        await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 4000 });
        const added = Number(await page.locator('[data-testid="compare-count-added"]').innerText());
        const removed = Number(await page.locator('[data-testid="compare-count-removed"]').innerText());
        assert(added === 6 && removed === 1, `Direction not followed from the newer drawing: added=${added} removed=${removed}`);
        await page.locator('[data-testid="compare-results-panel"] [aria-label="Clear compare result"]').click();
        await waitRaf(page);
        assert((await page.locator('[data-testid="compare-results-panel"]').count()) === 0, 'Clear did not remove the result card');
        return 'From rev B the same changes read as 6 added / 1 removed; ✕ clears the overlay';
      });

      // ------------------------------------------------------------------ AUDIT (rev B has a zero-length line)
      await recordStep('Audit & Fix', 'Ribbon > Tools > Audit & Fix', 'Confirm before delete', async () => {
        await zoomExtents();
        const before = (await getActiveDoc(page)).entities.length;
        await clickRibbonTool(page, /^Audit & Fix$/i);
        const st = await summary();
        assert(st.activeCommand?.name === 'AUDIT' && /Show\/Delete\/Keep/.test(st.activeCommand.prompt), `AUDIT did not ask: ${JSON.stringify(st.activeCommand)}`);
        assert(await page.locator('.cli-log-line', { hasText: /zero.length|degenerate|can.t be drawn/i }).count() > 0, 'AUDIT gives no visible explanation of the broken geometry');
        await capture('05-audit-confirm');
        await page.locator('[data-testid="cli-input"]').press('Enter');
        await waitRaf(page);
        const shown = await summary();
        assert(shown.selectionIds.length === 1 && shown.entityCount === before, 'Enter must only show (select) the broken object');
        assert(await canvasInkAt(4200, 600, null, 8, 'overlay') > 0, 'AUDIT Show did not visibly mark the broken line');
        const status = page.getByTestId('status-sel-badge');
        assert(await status.innerText() === '1 sel', 'AUDIT Show did not update the status bar');
        await clickRibbonTool(page, /^Audit & Fix$/i);
        await page.locator('.cli-opt-chip', { hasText: /^Delete$/ }).click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === before - 1, 'Delete did not remove exactly one object');
        await capture('05-audit-after-delete');
        assert(await status.innerText() === `${before - 1} obj`, 'AUDIT Delete left a stale selection in the status bar');
        await undo();
        assert((await getActiveDoc(page)).entities.length === before && await status.innerText() === `${before} obj`, 'Ctrl+Z did not restore the object count');
        return 'Asks Show/Delete/Keep; Enter selects only; Delete removes exactly the listed object; undo restores';
      });

      // ------------------------------------------------------------------ COUNT
      await recordStep('Count', 'Window-select 4 chairs > Ribbon > Count', 'Noun-First', async () => {
        await page.keyboard.press('Escape');
        await zoomExtents();
        await windowSelect(1680, 825, 4320, 1575);
        const sel = (await summary()).selectionIds.length;
        assert(sel === 4, `Window selection should hold the 4 lower chairs, got ${sel}`);
        await clickRibbonTool(page, /^Count$/i);
        const total = await page.locator('[data-testid="count-total"]').innerText();
        assert(/\b4\b/.test(total), `COUNT did not use the selection: "${total}"`);
        assert(await page.getByRole('cell', { name: 'STOL', exact: true }).isVisible(), 'Count row is missing');
        await capture('02-count');
        // Place the count table with ghost + OSNAP on the top-left wall endpoint.
        await page.locator('[data-testid="count-place-table"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="count"]'), null, { timeout: 3000 });
        await waitRaf(page);
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'PLACETABLE', 'Count table is not placed on the canvas');
        const ink = await placeAtCorner(0, 4000, '02-count-table');
        assert(ink > 4, `No ghost preview while placing the count table (ink=${ink})`);
        const table = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table').pop();
        assert(table && Math.abs(table.position.x) < 1e-6 && Math.abs(table.position.y - 4000) < 1e-6,
          `Count table not snapped to the corner: ${JSON.stringify(table?.position)}`);
        assert(table.cells.some((r) => r[0] === 'STOL' && r[2] === '4'), `Count table content wrong: ${JSON.stringify(table.cells)}`);
        await undo();
        assert(!(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Undo did not remove the count table');
        return 'Selection of 4 chairs counted; rendered table snapped to (0, 4000) with ghost, content checked, undo';
      });

      await recordStep('Count', 'Ribbon > Count > Select the extra copies > Delete (panel stays open); Esc while placing', 'Verb-First (0 selection)', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Count$/i);
        const countPanel = page.locator('[data-tool-panel="count"]');
        await countPanel.waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('count-total').innerText() === '21', 'Whole-drawing count must exclude the hidden guide');
        assert(/stacked|on top of each other/i.test(await countPanel.innerText()), 'COUNT does not warn about the stacked chair');
        await page.locator('[data-testid="count-select-duplicates"]').click();
        // Wave 1A modeless contract: Count panel stays open so user can inspect/delete directly on canvas without reopening!
        assert(await countPanel.isVisible(), 'Modeless Count panel unexpectedly closed on Select the extra copies');
        const before = (await getActiveDoc(page)).entities.length;
        assert((await summary()).selectionIds.length === 1, 'Extra copy not selected');
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === before - 1, 'Delete did not remove the extra copy');
        assert(await page.getByTestId('count-total').innerText() === '20', 'Open Count panel did not update live after Delete');
        await undo();
        assert(await page.getByTestId('count-total').innerText() === '21', 'Open Count panel did not update live after Undo');
        // Esc while placing: no table, no command left behind.
        await page.locator('[data-testid="count-place-table"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="count"]'), null, { timeout: 3000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await summary()).activeCommand === null && !(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Esc left a table or command behind');
        return 'Modeless Count kept panel open through Select, Delete (21->20), and Undo (20->21); Esc while placing left nothing';
      });

      // ------------------------------------------------------------------ DATAEXTRACTION
      await recordStep('Parts List (BOM)', 'Ribbon > Parts List > Pick objects on canvas > window > Enter', 'Verb-First pick', async () => {
        await page.keyboard.press('Escape');
        await zoomExtents(); // before the pick: a typed ZOOM would end the pick command
        await clickRibbonTool(page, /^Parts List/i);
        await page.locator('[data-testid="bom-pick-btn"]').click();
        await noModal();
        assert((await summary()).activeCommand?.name === 'DATAEXTRACTION', 'Pick did not start canvas picking');
        await windowSelect(1680, 825, 4320, 1575);
        assert((await summary()).activeCommand?.name === 'DATAEXTRACTION', 'Dragging a box ended the pick');
        await page.locator('[data-testid="cli-input"]').press('Enter');
        await page.waitForSelector('[data-testid="bom-summary"]', { timeout: 4000 });
        assert(await page.locator('[data-testid="bom-scope-selection"]').isChecked(), 'Parts list did not switch to the picked objects');
        const text = (await page.locator('[data-testid="bom-table"]').innerText()).replace(/\s+/g, ' ');
        assert(/STOL 4 ST-100/.test(text), `Picked parts list wrong: ${text}`);
        await capture('03-dataextraction-picked');
        await page.keyboard.press('Escape');
        await noModal();
        await clickRibbonTool(page, /^Parts List/i);
        assert(await page.getByTestId('bom-scope-selection').isChecked(), 'An existing selection was not used when reopening the parts list');
        assert((await page.getByTestId('bom-table').innerText()).replace(/\s+/g, ' ') === text,
          'A preselection produced a different list than picking the same chairs from the dialog');
        await page.keyboard.press('Escape');
        await noModal();
        return 'Pick from the dialog or preselect on the canvas: both show the same 4-chair list';
      });

      await recordStep('Parts List (BOM)', 'Ribbon > Parts List > CSV + Place Table (ghost + OSNAP)', 'Canvas placement', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Parts List/i);
        const text = (await page.locator('[data-testid="bom-table"]').innerText()).replace(/\s+/g, ' ');
        assert(/STOL 11 ST-100 Conference chair/.test(text) && /TAVLE 1 WB-180/.test(text), `Parts list rows wrong: ${text}`);
        assert(await page.locator('[data-testid="bom-stacked-warning"]').isVisible(), 'Parts list does not warn that Qty includes a stacked copy');
        await capture('03-dataextraction');
        const columns = page.getByRole('group', { name: 'Columns', exact: true });
        const description = columns.getByRole('checkbox', { name: 'BESKRIVELSE' });
        await description.uncheck();
        assert(await page.getByRole('columnheader', { name: 'BESKRIVELSE' }).count() === 0, 'Column choice did not change the visible table');
        await description.check();
        const whiteboard = page.getByRole('group', { name: 'Block types' }).getByRole('checkbox', { name: 'TAVLE' });
        await whiteboard.uncheck();
        assert(await page.getByRole('cell', { name: 'TAVLE', exact: true }).count() === 0, 'Block filter did not change the visible table');
        await whiteboard.check();
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await page.locator('.modal-card button', { hasText: /Download CSV/ }).click();
        const dl = await dlP;
        const csv = (await readDownload(dl)).replace(/^﻿/, '');
        const sep = csv.split('\r\n')[0].includes(';') ? ';' : ',';
        const lines = csv.split('\r\n');
        assert(lines[0] === ['Item', 'Block', 'Qty', 'VARENR', 'BESKRIVELSE'].join(sep), `CSV header wrong: ${lines[0]}`);
        assert(lines.includes(['3', 'STOL', '11', 'ST-100', 'Conference chair'].join(sep)), `CSV rows wrong: ${lines.join(' | ')}`);
        assert(/_parts_list\.csv$/.test(dl.suggestedFilename()), 'CSV file name');
        await page.locator('.bom-options select').selectOption('block');
        await page.locator('[data-testid="bom-place-table"]').click();
        await noModal();
        const ink = await placeAtCorner(0, 4000, '03-dataextraction-table');
        assert(ink > 4, `No ghost preview while placing the parts list (ink=${ink})`);
        const table = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table').pop();
        assert(table && Math.abs(table.position.x) < 1e-6 && Math.abs(table.position.y - 4000) < 1e-6, `Parts list not snapped to (0, 4000): ${JSON.stringify(table?.position)}`);
        assert(table.cells[0].join('|') === 'Item|Block|Qty|VARENR|BESKRIVELSE', 'Placed table columns wrong');
        await page.keyboard.press('Escape');
        const chair = await worldToPagePoint(page, 1850, 1200);
        await page.mouse.click(chair.x, chair.y);
        await submitCli(page, 'ATTEDIT');
        const part = page.locator('.modal-card [data-testid="attr-value-VARENR"]');
        await part.fill('ST-200');
        await part.press('Enter');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        const currentTable = async () => (await getActiveDoc(page)).entities.find(e => e.id === table.id);
        const variants = (await currentTable()).cells.filter(row => row[1] === 'STOL');
        assert(variants.length === 2 && variants.some(r => r[2] === '10' && r[3] === 'ST-100') &&
          variants.some(r => r[2] === '1' && r[3] === 'ST-200'), 'Placed table did not follow ATTEDIT');
        await undo();
        assert(JSON.stringify((await currentTable()).cells) === JSON.stringify(table.cells), 'One Undo must also restore the placed parts list');
        await undo();
        assert(!(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Undo did not remove the parts list table');
        return 'Grouped rows with Qty + attribute columns, stacked-copy warning, CSV content, table snapped to (0, 4000) with ghost, undo';
      });

      // ------------------------------------------------------------------ PREEXPORTAUDIT
      await recordStep('Pre-Export Check', 'Ribbon > Tools > Pre-Export Check > modeless Select & zoom + fixes + live Undo', 'Visible outcome', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Pre-Export Check$/i);
        const pfPanel = page.locator('[data-tool-panel="preflight"]');
        await pfPanel.waitFor({ state: 'visible', timeout: 4000 });
        const badge = async (k) => (await page.locator(`[data-testid="preflight-${k}"] .preflight-badge`).innerText()).trim();
        assert((await badge('zeroLength')) === '1' && (await badge('zDrift')) === '1' && (await badge('stackedBlocks')) === '1', 'Preflight findings wrong');
        assert((await badge('database')) === '✓', 'Zero-length line counted twice (also as drawing error)');
        assert(await page.locator('[data-testid="preflight-zDrift"]').isVisible(), 'Source DXF Z finding is missing from the check');
        await capture('04-preexportaudit');
        const before = (await getActiveDoc(page)).entities.length;
        const status = page.getByTestId('status-sel-badge');
        for (const [category, evidence] of [['zeroLength', 'zero-length'], ['stackedBlocks', 'stacked-copy']]) {
          const row = page.getByTestId(`preflight-${category}`);
          await row.getByRole('button', { name: 'Select & zoom', exact: true }).click();
          await waitRaf(page);
          // Wave 1A modeless contract: panel stays open during Select & zoom and live-updates on fix & Undo!
          assert(await pfPanel.isVisible(), `Modeless Pre-Export panel closed unexpectedly on ${evidence} Select & zoom`);
          assert(await status.innerText() === '1 sel', `Select & zoom did not visibly select the ${evidence} object`);
          if (category === 'stackedBlocks') {
            assert(await canvasInkAt(3300, 2800, null, 8, 'overlay') > 0, 'Pre-export Select & zoom did not visibly mark the stacked chair');
          }
          await row.locator('.mini-btn.accent').click();
          await waitRaf(page);
          assert((await badge(category)) === '✓', `The ${evidence} fix did not clear the finding`);
          assert(await status.innerText() === `${before - 1} obj`, `Pre-Export kept a stale selection after deleting the ${evidence} object`);
          await capture(`04-preexport-${evidence}-deleted`);
          assert((await getActiveDoc(page)).entities.length === before - 1 && await status.innerText() === `${before - 1} obj`,
            `The ${evidence} deletion did not leave the correct object count`);
          await undo();
          assert((await getActiveDoc(page)).entities.length === before && await status.innerText() === `${before} obj`,
            `Undo did not restore the ${evidence} object count`);
          assert((await badge(category)) === '1', `Open Pre-Export panel did not live-restore ${evidence} badge after Undo`);
        }
        const zFix = page.locator('[data-testid="preflight-zDrift"] .mini-btn.accent');
        assert(/Mark as checked/.test(await zFix.innerText()), 'Already-flat imported Z should offer "Mark as checked"');
        await zFix.click();
        await waitRaf(page);
        assert((await badge('zDrift')) === '✓', 'Z note not cleared');
        await pfPanel.locator('.tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="preflight"]'), null, { timeout: 3000 });
        await undo();
        await clickRibbonTool(page, /^Pre-Export Check$/i);
        await page.evaluate(() => {
          for (const key of ['zeroLength', 'stackedBlocks']) {
            document.querySelector(`[data-testid="preflight-${key}"] .mini-btn.accent`).click();
          }
        });
        await waitRaf(page);
        assert((await badge('zeroLength')) === '✓' && (await badge('stackedBlocks')) === '✓',
          'Two fixes issued together overwrote one another');
        assert(await status.innerText() === `${before - 2} obj`, 'Both Pre-Export fixes must apply');
        await pfPanel.locator('.tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="preflight"]'), null, { timeout: 3000 });
        await undo();
        assert(await status.innerText() === `${before - 1} obj`, 'First Undo must restore one Pre-Export fix');
        await undo();
        assert(await status.innerText() === `${before} obj`, 'Second Undo must restore both Pre-Export fixes');
        return 'Select and zoom, delete and undo; acknowledge imported Z; simultaneous fixes each keep their own Undo';
      });

      // ------------------------------------------------------------------ TRACE
      await recordStep('Review Trace', 'Ribbon > View > Review Trace > New & Start > draw > Exit', 'Verb-First (0 selection)', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await zoomExtents();
        const baseCount = (await getActiveDoc(page)).entities.length;
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Review Trace$/i);
        await capture('06-trace-dialog');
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
        assert(await canvasInkAt(1000, 700, 'red', 8) > 0, 'Review line is missing its visible markup colour');
        await capture('06-trace');
        const exitBtn = page.locator('[data-testid="trace-exit-btn"]');
        const eb = await exitBtn.boundingBox();
        await exitBtn.click();
        await page.mouse.move(eb.x + 220, eb.y + 220, { steps: 6 });
        await waitRaf(page);
        const st = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        assert(!(await getActiveDoc(page)).activeTraceId && st.activeCommand === null && st.selectionIds.length === 0, 'Exit Trace clicked through to the drawing');
        assert(!await exitBtn.isVisible() && await canvasInkAt(1000, 700, 'red', 8) > 0, 'Exiting the layer removed the marker or kept the banner');
        // The unfinished LINE was ended with the trace: the next click must not draw into the drawing itself.
        const p3 = await worldToPagePoint(page, 2500, 1500);
        await page.mouse.click(p3.x, p3.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        assert((await getActiveDoc(page)).entities.length === baseCount, 'A click after Exit Trace drew into the drawing (unfinished LINE kept running)');
        // Hidden → Draw On shows the layer again; × asks before deleting a layer with comments.
        await clickRibbonTool(page, /^Review Trace$/i);
        await page.locator('[data-tool-panel="trace"] button', { hasText: /^Shown$/ }).first().click();
        await page.locator('[data-tool-panel="trace"] button', { hasText: /^Draw On$/ }).first().click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="trace"]'), null, { timeout: 3000 });
        d = await getActiveDoc(page);
        assert(d.activeTraceId === traceId && d.traces.find((t) => t.id === traceId)?.visible === true, 'Draw On did not show the hidden layer');
        await clickRibbonTool(page, /^Review Trace$/i);
        const del = page.locator('[data-tool-panel="trace"] [aria-label^="Delete review trace"], [data-tool-panel="trace"] .trace-delete-confirm').first();
        await del.click();
        assert(/Delete 1 comment/.test(await del.innerText()) && (await getActiveDoc(page)).traces.length === 1, 'Deleting a layer with comments did not ask first');
        const fits = await del.evaluate((button) => {
          const label = document.createRange();
          label.selectNodeContents(button);
          const text = label.getBoundingClientRect();
          const frame = button.getBoundingClientRect();
          return text.left >= frame.left && text.right <= frame.right && text.top >= frame.top && text.bottom <= frame.bottom;
        });
        await capture('06-trace-delete-confirm');
        assert(fits, 'Review Trace confirmation text overflows its button');
        await del.click();
        await waitRaf(page);
        assert(((await getActiveDoc(page)).traces ?? []).length === 0, 'Layer not deleted after confirming');
        await page.locator('[data-tool-panel="trace"] .tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="trace"]'), null, { timeout: 3000 });
        await undo();
        assert(((await getActiveDoc(page)).traces ?? []).length === 1, 'Undo did not restore the review layer');
        return 'Comment drawn on the layer only; Exit without click-through; Draw On shows hidden layer; delete asks; undo';
      });

      // ------------------------------------------------------------------ SHAREVIEWER + IMPORTREDLINES
      let markupFile;
      let exportedMarkup;
      await recordStep('Share for Review', 'Ribbon > Tools > Share for Review', 'Offline file', async () => {
        await clickRibbonTab(page, 'Tools');
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await clickRibbonTool(page, /^Share for Review$/i);
        const choices = page.getByTestId('share-comments').getByRole('checkbox');
        assert(await choices.count() > 1, 'Expected a layer and a comment');
        for (let i = 0; i < await choices.count(); i++) {
          assert(!(await choices.nth(i).isChecked()), `Comment choice ${i} must start unchecked`);
        }
        await choices.first().check();
        await page.getByTestId('share-save').click();
        const dl = await dlP;
        const html = await readDownload(dl);
        assert(/_review\.html$/.test(dl.suggestedFilename()), 'Review page file name');
        assert(/MeetingRoom_revB/.test(html) && /default-src 'none'/.test(html) && !/<script[^>]+src=/i.test(html) && !/https?:\/\/(?!www\.w3\.org)/.test(html), 'Review page is not a self-contained offline page');
        assert((await summary()).lastLogs.some((l) => /nothing is uploaded/i.test(l)), 'No plain explanation of what happens next');
        const viewerContext = await ctx.browser.newContext({ viewport, locale: 'da-DK', offline: true, acceptDownloads: true });
        try {
          const viewer = await viewerContext.newPage();
          await viewer.goto(pathToFileURL(path.join(tmpDir, dl.suggestedFilename())).href);
          assert(await viewer.locator('#wrap svg').isVisible(), 'Offline review page did not render the drawing');
          // The page speaks the language of the app that saved it (English here), not the reviewer's Danish browser.
          assert(await viewer.locator('html').getAttribute('lang') === 'en', 'Review page is not in the app language');
          assert(await viewer.locator('#wrap svg [stroke="#f43f5e" i]').count() > 0, 'Visible review layer is missing from the offline drawing');
          await viewer.getByRole('textbox', { name: 'Your name' }).fill('Test Client');
          const point = (x, y) => viewer.locator('#wrap svg').evaluate((svg, { x, y }) => {
            const p = new DOMPoint(x, -y).matrixTransform(svg.getScreenCTM());
            return { x: p.x, y: p.y };
          }, { x, y });
          const start = await point(2500, 3300);
          const end = await point(3600, 3300);
          await viewer.getByRole('button', { name: 'Draw', exact: true }).click();
          await viewer.keyboard.press('Control+a');
          assert(await viewer.evaluate(() => getSelection()?.toString()),
            'The review page had no selection before the drag regression check');
          await viewer.mouse.move(start.x, start.y);
          await viewer.mouse.down();
          await viewer.mouse.move(end.x, end.y, { steps: 10 });
          assert(!(await viewer.evaluate(() => getSelection()?.toString())),
            'Drawing a review stroke selected text while dragging');
          await viewer.mouse.up();
          assert(!(await viewer.evaluate(() => getSelection()?.toString())),
            'Drawing a review stroke also selected text in the exported drawing');
          const note = await point(3100, 3150);
          await viewer.getByRole('button', { name: 'Add note' }).click();
          await viewer.mouse.click(note.x, note.y);
          const noteInput = viewer.getByPlaceholder('Write your note');
          assert(await noteInput.evaluate(el => document.activeElement === el),
            'Placing a note did not keep focus in the note field');
          await viewer.keyboard.type('Kladde');
          assert(await noteInput.inputValue() === 'Kladde', 'Typing immediately after placing a note lost the text');
          await viewer.keyboard.press('Control+a');
          assert(await noteInput.evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length),
            'Ctrl+A did not select the draft note');
          await viewer.keyboard.type('Flyt bordet');
          await viewer.getByRole('button', { name: 'Add', exact: true }).click();
          await noteInput.waitFor({ state: 'hidden' });
          const hasInk = await viewer.locator('#overlay').evaluate((canvas) => {
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            return data.some((value, i) => i % 4 === 3 && value > 100);
          });
          assert(hasInk, 'Review page did not render the client stroke');
          const saveComments = async (text) => {
            const [download] = await Promise.all([
              viewer.waitForEvent('download'),
              viewer.getByRole('button', { name: 'Save my comments' }).click(),
            ]);
            const name = download.suggestedFilename();
            assert(/^MeetingRoom_revB_redlines_Test_Client_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(name),
              `Expected drawing, reviewer and timestamp in ${name}`);
            const reply = JSON.parse(await readDownload(download));
            assert(reply.author === 'Test Client', `Wrong reviewer in ${name}`);
            assert(reply.notes.length === 1 && reply.notes[0].text === text &&
              Math.abs(reply.notes[0].x - 3100) < 10 && Math.abs(reply.notes[0].y - 3150) < 10,
              `Expected one "${text}" note at the clicked position in ${name}`);
            const points = reply.strokes[0]?.points;
            assert(reply.strokes.length === 1 && points?.length === 11 &&
              points.every((p, i) => Math.abs(p.x - (2500 + i * 110)) < 10 && Math.abs(p.y - 3300) < 10),
              `Missing or shifted review stroke in ${name}`);
            return { name, reply };
          };
          const committed = await saveComments('Flyt bordet');
          // Keep the stroke, undo just the note and save a different draft without clicking Add.
          await viewer.getByRole('button', { name: 'Undo', exact: true }).click();
          await viewer.getByRole('button', { name: 'Add note', exact: true }).click();
          await viewer.mouse.click(note.x, note.y);
          await noteInput.fill('Flyt bordet nu');
          assert(await noteInput.isVisible(), 'The draft editor closed before Save');
          const draft = await saveComments('Flyt bordet nu');
          exportedMarkup = draft.reply;
          assert(exportedMarkup.notes[0].x === committed.reply.notes[0].x &&
            exportedMarkup.notes[0].y === committed.reply.notes[0].y, 'Saving the draft moved the note');
          assert(JSON.stringify(exportedMarkup.strokes) === JSON.stringify(committed.reply.strokes),
            'Saving the draft changed the stroke');
          markupFile = path.join(tmpDir, draft.name);
          await capture('07-shareviewer', viewer);
          await viewer.getByRole('button', { name: 'Move / zoom', exact: true }).click();
          const beforePan = await viewer.locator('#wrap').evaluate(el => el.style.transform);
          await viewer.mouse.move(start.x, start.y);
          await viewer.mouse.down();
          await viewer.mouse.move(end.x, end.y, { steps: 10 });
          await viewer.mouse.up();
          assert(await viewer.locator('#wrap').evaluate(el => el.style.transform) !== beforePan,
            'Dragging in pan mode did not move the drawing');
          assert(!(await viewer.evaluate(() => getSelection()?.toString())),
            'Panning the exported drawing also selected its text');
        } finally {
          await viewerContext.close();
        }
        return 'Open offline in Danish; see existing trace, draw and add a note; save the reviewer-named file and show next steps';
      });

      await recordStep('Import Markups', 'Ribbon > Tools > Import Markups (own, foreign, junk file)', 'Actionable errors', async () => {
        const write = (name, obj) => { const p = path.join(tmpDir, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); return p; };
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
        await importFile(markupFile);
        const importMessage = page.locator('.cli-log-line', { hasText: /Imported 2 comments from Test Client/ });
        await importMessage.waitFor({ state: 'visible', timeout: 5000 });
        assert(await page.locator('.cli-log-line', { hasText: 'Nothing imported.' }).count() === 0, 'Import reported failure after adding the layer');
        const d = await getActiveDoc(page);
        const imported = d.traces[d.traces.length - 1];
        assert(d.traces.length === tracesBefore + 1 && imported.entities.length === 2 && !d.activeTraceId, 'Own markups not imported as an inactive layer');
        const expected = exportedMarkup.strokes[0].points;
        const actual = imported.entities.find((e) => e.type === 'polyline')?.vertices;
        assert(actual?.length === expected.length && actual.every((p, i) => p.x === expected[i].x && p.y === expected[i].y),
          'Imported stroke was shifted from its offline coordinates');
        const midpoint = expected[Math.floor(expected.length / 2)];
        await capture('08-importredlines');
        assert(await canvasInkAt(midpoint.x, midpoint.y, 'red', 8) > 0, 'Imported stroke did not visibly appear at the exported position');
        // Send the same drawing to client B. Neither the old note nor the ink
        // nor the reviewer's name may be in the downloaded file.
        await clickRibbonTool(page, /^Share for Review$/i);
        const box = page.getByTestId('share-comments');
        assert(await box.getByRole('checkbox').count() === 4 && (await box.innerText()).includes('Test Client'),
          'Missing author, original trace or imported comments');
        assert(await box.locator('input:checked').count() === 0, 'Previous choices persisted');
        const nextDownload = page.waitForEvent('download');
        await page.getByTestId('share-save').click();
        const secondFile = await nextDownload;
        const second = await readDownload(secondFile);
        assert(second.includes('MeetingRoom_revB') && second.includes("default-src 'none'") &&
          second.includes('<script>') && second.includes('btnExport') && !/<script[^>]+src=/i.test(second) &&
          !/https?:\/\/(?!www\.w3\.org)/.test(second), 'B needs an independent offline review document');
        assert(second.includes('x1="600" y1="0" x2="600" y2="-150"'), 'B lost the left door jamb');
        assert(!/Flyt bordet|Test Client|Test_Client|<metadata|stroke="#f43f5e"/i.test(second), 'A comment leaked into the second file');
        assert((await getActiveDoc(page)).traces.at(-1).entities.length === 2, 'Sharing removed original comments');
        const recipient = await ctx.browser.newContext({ viewport, offline: true });
        try {
          const reader = await recipient.newPage();
          await reader.goto(pathToFileURL(path.join(tmpDir, secondFile.suggestedFilename())).href);
          assert(await reader.locator('#wrap svg').isVisible(), 'B cannot see the drawing');
          const jamb = reader.locator('#wrap svg line[x1="600"][y1="0"][x2="600"][y2="-150"]').first();
          assert(await jamb.evaluate(line => line.getTotalLength()) === 150, 'Wrong wall geometry for B');
          await reader.getByRole('button', { name: 'Add note' }).click();
          assert(await reader.locator('#btnNote').evaluate(b => b.classList.contains('active')), 'B cannot annotate');
        } finally {
          await recipient.close();
        }
        // Another drawing: the Wave 1A in-app ConfirmDialog is cancelled → nothing imported, reason logged.
        await importFile(foreign);
        await page.locator('[data-testid="confirm-dialog"]').waitFor({ state: 'visible', timeout: 3000 });
        await page.locator('[data-testid="confirm-dialog-cancel"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="confirm-dialog"]'), null, { timeout: 3000 });
        assert(((await getActiveDoc(page)).traces ?? []).length === tracesBefore + 1, 'Foreign markups imported without confirmation');
        assert((await summary()).lastLogs.some((l) => /Not imported .*Kitchen/.test(l)), 'No reason logged for the refused foreign file');
        await importFile(junk);
        assert((await summary()).lastLogs.some((l) => /Could not import "junk\.json": This is not a Desk2D markup file/.test(l)), 'Junk file gives no actionable message');
        return 'Own file → inactive layer with 2 comments; foreign file needs confirmation; junk explained';
      });

      await recordStep('Pre-Export Check', 'Space them out with too many overlapping labels for automatic spacing', 'Visible outcome', async () => {
        const crowdedFile = path.join(tmpDir, 'CrowdedDimensions.dxf');
        fs.writeFileSync(crowdedFile, makeCrowdedDimensionsDxf());
        await page.locator('[data-testid="file-open-input"]').setInputFiles(crowdedFile);
        await page.waitForFunction(() => /CrowdedDimensions/.test(document.querySelector('.doc-tab.active')?.textContent ?? ''));
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^Pre-Export Check$/i);
        const row = page.getByTestId('preflight-dimOverlap');
        assert(await row.locator('.preflight-badge').innerText() === '33', 'Missing initial dimension overlaps');
        await row.getByRole('button', { name: 'Space them out' }).click();
        await waitRaf(page);
        assert(await row.locator('.preflight-badge').innerText() === '1', 'Remaining dimension overlap should stay in the report');
        assert(await row.getByRole('button', { name: 'Space them out' }).count() === 0, 'An already exhausted fix can still be clicked');
        assert(/1 item to check/.test(await page.getByTestId('preflight-summary').innerText()), 'Pre-Export falsely reports this drawing is ready');
        await capture('04-preexport-overlap-remains');
        await row.getByRole('button', { name: 'Select & zoom' }).click();
        await waitRaf(page);
        assert(await page.locator('[data-tool-panel="preflight"]').isVisible(), 'Modeless Pre-Export panel closed unexpectedly on Select & zoom');
        assert(await page.getByTestId('status-sel-badge').innerText() === '1 sel', 'The remaining overlapping label cannot be located');
        await undo();
        assert(await row.locator('.preflight-badge').innerText() === '33', 'Undo did not restore the original label placement');
        await page.locator('[data-tool-panel="preflight"] .tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="preflight"]'), null, { timeout: 3000 });
        return '32 labels moved, the last overlap stays visible and selectable, and one Undo restores all original labels';
      });

      await recordStep('Pre-Export Check', 'Try to fix findings on a locked layer', 'Actionable feedback', async () => {
        const locked = path.join(tmpDir, 'LockedMeetingRoom.dxf');
        fs.writeFileSync(locked, makeMeetingRoomDxf('B', { lockFurniture: true }));
        await page.locator('[data-testid="file-open-input"]').setInputFiles(locked);
        await page.waitForFunction(() => /LockedMeetingRoom/.test(document.querySelector('.doc-tab.active')?.textContent ?? ''));
        const before = (await getActiveDoc(page)).entities.length;
        await clickRibbonTool(page, /^Pre-Export Check$/i);
        for (const [category, label] of [['zeroLength', 'Delete them'], ['stackedBlocks', 'Delete the extra copies']]) {
          const row = page.getByTestId(`preflight-${category}`);
          await row.getByRole('button', { name: label, exact: true }).click();
          await waitRaf(page);
          const logs = (await summary()).lastLogs;
          assert(/Nothing changed.*unlock the layer first/.test(logs.at(-1)), `${label} was silent about the locked layer`);
          assert(await row.locator('.preflight-badge').innerText() === '1', `${label} cleared a locked finding`);
        }
        assert((await getActiveDoc(page)).entities.length === before, 'Pre-Export deleted locked geometry');
        await capture('04-preexport-locked-layer');
        await page.locator('[data-tool-panel="preflight"] .tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="preflight"]'), null, { timeout: 3000 });
        return 'Both no-op fixes explain how to unlock the layer and keep the findings and geometry';
      });

      await recordStep('DWG Compare', 'Copy a true addition after DXF export has renumbered handles', 'Visible outcome', async () => {
        for (const rev of ['B', 'A']) {
          const file = path.join(tmpDir, `RenumberedLines_rev${rev}.dxf`);
          fs.writeFileSync(file, makeRenumberedLineDxf(rev, { hiddenReference: true }));
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await page.waitForFunction((name) => document.querySelector('.doc-tab.active')?.textContent?.includes(name), `RenumberedLines_rev${rev}`);
        }
        await clickRibbonTool(page, /^DWG Compare$/i);
        assert(/RenumberedLines_revB/.test(await page.locator('[data-testid="compare-target-select"] option:checked').innerText()),
          'Compare did not choose the corresponding renumbered revision');
        await page.getByTestId('compare-run-btn').click();
        const panel = page.getByTestId('compare-results-panel');
        const identityChoice = panel.getByTestId('compare-dxf-identity-choice');
        if (await identityChoice.isVisible()) await identityChoice.getByRole('button', { name: 'Match positions' }).click();
        assert(await panel.getByTestId('compare-count-moved').innerText() === '0', 'Renumbered handles created false arrows');
        assert(await panel.getByTestId('compare-count-added').innerText() === '1', 'The added line did not show in the result');
        assert(/Unchanged: 3.*Ignored on hidden layers: 2/.test(await panel.innerText()), 'Existing visible lines did not remain fixed, or the hidden reference was included');
        await panel.getByRole('button', { name: /Copy 1 added object from “.+” into “.+” \(this drawing\)/ }).click();
        await capture('01-dwgcompare-renumbered-copy');
        await panel.getByRole('button', { name: 'Copy 1 object', exact: true }).click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 5 && doc.entities.some((e) => e.type === 'line' && e.p1.x === 300 && e.p2.x === 310),
          'Copy did not produce the fourth line at its real position');
        await undo();
        assert((await getActiveDoc(page)).entities.length === 4, 'Undo did not remove the copied line');
        return '3 unchanged, 2 hidden reference occurrences ignored, 1 added, no false moves; Copy adds the line at X=300 and Undo removes it';
      });

      await recordStep('DWG Compare', 'Copy to an off destination layer with a different spelling', 'Actionable feedback', async () => {
        for (const rev of ['B', 'A']) {
          const name = `LayerWarning_rev${rev}`;
          const file = path.join(tmpDir, `${name}.dxf`);
          fs.writeFileSync(file, makeRenumberedLineDxf(rev, { hiddenDestination: true }));
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await page.waitForFunction((label) => document.querySelector('.doc-tab.active')?.textContent?.includes(label), name);
        }
        await clickRibbonTool(page, /^DWG Compare$/i);
        await page.getByRole('checkbox', { name: /Ignore objects on hidden/ }).uncheck();
        await page.getByTestId('compare-run-btn').click();
        const panel = page.getByTestId('compare-results-panel');
        await panel.getByRole('button', { name: /Copy 1 added object from “.+” into “.+” \(this drawing\)/ }).click();
        const warning = await panel.getByTestId('compare-copy-offlayer').innerText();
        assert(warning.includes('(Helper)') && !warning.includes('HELPER'), 'Copy warning did not name the actual destination layer');
        await capture('01-dwgcompare-off-layer-warning');
        await panel.getByRole('button', { name: 'Copy 1 object', exact: true }).click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.some((e) => e.type === 'line' && e.p1.x === 300 && e.layer === 'Helper'), 'The copied line did not land on the warned layer');
        assert(doc.layers.filter((layer) => layer.name.toLowerCase() === 'helper').length === 1,
          'Copy created another spelling of the existing layer');
        return 'Warns about off destination Helper before copying; the copied object uses that exact layer';
      });

      await recordStep('DWG Compare', 'Choose how to match DXF objects before copying or exporting ambiguous results', 'Actionable feedback', async () => {
        for (const rev of ['B', 'A']) {
          const name = `IdentityChoice_rev${rev}`;
          const file = path.join(tmpDir, `${name}.dxf`);
          fs.writeFileSync(file, makeRenumberedLineDxf(rev, {
            linePositions: rev === 'B' ? [0, 200, 350] : [0, 100, 200],
            extraCircle: rev === 'B',
          }));
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await page.waitForFunction((label) => document.querySelector('.doc-tab.active')?.textContent?.includes(label), name);
        }
        await clickRibbonTool(page, /^DWG Compare$/i);
        await page.getByTestId('compare-run-btn').click();
        const panel = page.getByTestId('compare-results-panel');
        const choice = panel.getByTestId('compare-dxf-identity-choice');
        assert(await choice.isVisible(), 'The user was not asked how to match conflicting DXF evidence');
        assert(await panel.getByRole('button', { name: 'Export CSV' }).isDisabled(), 'The unconfirmed comparison can be exported');
        assert(await panel.getByRole('button', { name: /Copy 2 added objects from “.+” into “.+” \(this drawing\)/ }).isDisabled(),
          'The user can copy an unconfirmed addition');
        await capture('01-dwgcompare-identity-choice');
        const byHandle = choice.getByRole('button', { name: 'Use preserved handles' });
        await byHandle.click();
        assert(await byHandle.getAttribute('aria-pressed') === 'true', 'The card does not show the chosen match');
        assert(await panel.getByTestId('compare-count-moved').innerText() === '2', 'Preserved handles did not reproduce both moves');
        assert(await panel.getByTestId('compare-count-added').innerText() === '1', 'A moved line is counted as an addition');
        const download = page.waitForEvent('download', { timeout: 5000 });
        await panel.getByRole('button', { name: 'Export CSV' }).click();
        const csv = await readDownload(await download);
        assert(csv.includes('moved by X 100 / Y 0') && csv.includes('moved by X 150 / Y 0'),
          'Exported moves differ from the selected DXF handle match');
        await capture('01-dwgcompare-identity-handles');
        const byPosition = choice.getByRole('button', { name: 'Match positions' });
        await byPosition.click();
        assert(await byPosition.getAttribute('aria-pressed') === 'true', 'The user cannot switch to position matching from the card');
        await panel.getByRole('button', { name: /Copy 2 added objects from “.+” into “.+” \(this drawing\)/ }).click();
        await panel.getByRole('button', { name: 'Copy 2 objects', exact: true }).click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 5 && doc.entities.some((e) => e.type === 'line' && e.p1.x === 350) &&
          doc.entities.some((e) => e.type === 'circle' && e.center.x === 420), 'Position matching copied the wrong objects');
        await undo();
        assert((await getActiveDoc(page)).entities.length === 3, 'Undo did not remove both copied objects');
        await switchTab(/IdentityChoice_revB/);
        await clickRibbonTool(page, /^DWG Compare$/i);
        await page.getByTestId('compare-run-btn').click();
        assert(await choice.isVisible() && await panel.getByRole('button', { name: 'Export CSV' }).isDisabled(),
          'Comparing from the newer drawing skipped the identity choice');
        await switchTab(/IdentityChoice_revA/);
        await clickRibbonTool(page, /^DWG Compare$/i);
        await page.getByTestId('compare-run-btn').click();
        await page.locator('.doc-tab', { hasText: /IdentityChoice_revB/ }).locator('.doc-tab-close').click();
        assert((await choice.innerText()).includes('Reopen the compared drawing') &&
          await panel.getByRole('button', { name: 'Export CSV' }).isDisabled() &&
          await panel.getByRole('button', { name: /Copy 2 added objects from “.+” into “.+” \(this drawing\)/ }).isDisabled(),
          'Export remains disabled without recovery guidance after closing the other drawing');
        await capture('01-dwgcompare-identity-closed');
        return 'An independent circle leaves the match choice intact. Both moves are exported, the chosen copy adds the intended objects, and a closed drawing has recovery guidance';
      });

      await recordStep('DWG Compare', 'Identify the same line after it gained a handle during DXF export', 'Actionable feedback', async () => {
        const liveFile = path.join(tmpDir, 'HandleOnSave_revA.dxf');
        fs.writeFileSync(liveFile, makeRenumberedLineDxf('A'));
        await page.locator('[data-testid="file-open-input"]').setInputFiles(liveFile);
        await switchTab(/HandleOnSave_revA/);
        for (const arg of ['LINE', '5000,0', '5010,0']) await submitCli(page, arg);
        await page.keyboard.press('Escape');
        const [saved] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), submitCli(page, 'DXFOUT')]);
        const savedFile = path.join(tmpDir, 'HandleOnSave_revB.dxf');
        await saved.saveAs(savedFile);
        for (const arg of ['MOVE', 'W', '4999,-1', '5011,1', '', '5000,0', '5000,50']) await submitCli(page, arg);
        const liveDoc = await getActiveDoc(page);
        assert(liveDoc.entities.some((e) => e.type === 'line' && e.p1.x === 5000 && e.p1.y === 50 && !e.dxfHandle),
          'The local line was not moved to Y=50 without an assigned handle');
        await page.locator('[data-testid="file-open-input"]').setInputFiles(savedFile);
        await switchTab(/HandleOnSave_revB/);
        const savedDoc = await getActiveDoc(page);
        await switchTab(/HandleOnSave_revA/);

        await clickRibbonTool(page, /^DWG Compare$/i);
        assert((await page.locator('[data-testid="compare-target-select"] option:checked').innerText()).includes('HandleOnSave_revB'),
          'Compare did not choose the saved revision');
        await page.getByTestId('compare-run-btn').click();
        const panel = page.getByTestId('compare-results-panel');
        const question = panel.getByTestId('compare-dxf-save-choice');
        assert(await question.isVisible(),
          `Missing DXF save choice. Live handles: ${liveDoc.entities.map((e) => e.dxfHandle ?? '-').join(', ')}. Saved handles: ${savedDoc.entities.map((e) => e.dxfHandle ?? '-').join(', ')}. ${await panel.innerText()}`);
        const questionText = await question.innerText();
        assert(questionText.includes('(5005, 50)') && questionText.includes('(5005, 0)'),
          'The comparison does not locate both objects in the DXF question');
        assert(await panel.getByRole('button', { name: 'Export CSV' }).isDisabled(), 'The user can export before answering the DXF question');
        const copy = panel.getByRole('button', { name: /Copy 1 added object from “.+” into “.+” \(this drawing\)/ });
        assert(await copy.isDisabled(), 'The user can copy an unresolved DXF object');
        await capture('01-dwgcompare-save-choice');
        await question.getByRole('button', { name: 'Keep separate' }).click();
        assert(await copy.isEnabled(), 'Keeping the objects separate did not preserve the Copy candidate');

        await question.getByRole('button', { name: 'Match as a move' }).click();
        assert(await panel.getByTestId('compare-count-moved').innerText() === '1' && await copy.count() === 0,
          'Matching the same saved line should show one move and no copy');
        const download = page.waitForEvent('download', { timeout: 5000 });
        await panel.getByRole('button', { name: 'Export CSV' }).click();
        const csv = await readDownload(await download);
        assert(csv.includes('moved by X 0 / Y -50'), 'The exported CSV did not retain the chosen Y move');
        await capture('01-dwgcompare-save-move');
        await question.getByRole('button', { name: 'Keep separate' }).click();
        await copy.click();
        await panel.getByRole('button', { name: 'Copy 1 object', exact: true }).click();
        await waitRaf(page);
        const copied = await getActiveDoc(page);
        assert(copied.entities.length === liveDoc.entities.length + 1 &&
          copied.entities.some((e) => e.type === 'line' && e.p1.x === 5000 && e.p1.y === 0),
        'The explicitly separate object was not copied at its saved position');
        await undo();
        assert((await getActiveDoc(page)).entities.length === liveDoc.entities.length, 'Undo did not remove the copy');
        return 'The question locates both objects; matching gives one move in CSV, and keeping separate allows Copy and Undo';
      });

      const legacyLineDxf = (positions) => [
        0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$HANDLING', 70, 0, 0, 'ENDSEC',
        0, 'SECTION', 2, 'ENTITIES',
        ...positions.flatMap((x) => [0, 'LINE', 8, '0', 10, x, 20, 0, 11, x + 10, 21, 0]),
        0, 'ENDSEC', 0, 'EOF',
      ].join('\r\n') + '\r\n';

      await recordStep('DWG Compare', 'Keep a shared translation when matching two DXF objects without handles', 'Actionable feedback', async () => {
        const files = ['NoHandles_revA', 'NoHandles_revB'].map((name) => path.join(tmpDir, `${name}.dxf`));
        fs.writeFileSync(files[0], legacyLineDxf([0, 100, 200, 300, 400]));
        fs.writeFileSync(files[1], makeRenumberedLineDxf('B', { linePositions: [0, 100, 200, 480, 380] }));
        for (const [i, file] of files.entries()) {
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await switchTab(i === 0 ? /NoHandles_revA/ : /NoHandles_revB/);
        }
        for (const [tab, starts, dx] of [[/NoHandles_revA/, [305, 405], 80], [/NoHandles_revB/, [385, 485], -80]]) {
          await switchTab(tab);
          await clickRibbonTool(page, /^DWG Compare$/i);
          await page.getByTestId('compare-run-btn').click();
          const panel = page.getByTestId('compare-results-panel');
          const question = panel.getByTestId('compare-dxf-save-choice');
          const copy = panel.getByRole('button', { name: /Copy 2 (added|removed) objects/ });
          const exportCsv = panel.getByRole('button', { name: 'Export CSV' });
          await question.getByText('2 possible moves without matching DXF handles').click();
          const possible = await question.innerText();
          assert(starts.every((x) => possible.includes(`(${x}, 0) in this drawing → (${x + dx}, 0)`)),
            'Both suggestions should retain the same translation instead of pairing the closest objects first');
          assert(await exportCsv.isDisabled() && await copy.isDisabled(), 'Copy and CSV should wait for a match choice');
          if (dx > 0) await capture('01-dwgcompare-no-handles-choice');

          await question.getByRole('button', { name: 'Keep separate' }).click();
          assert(await copy.isEnabled(), 'Keeping the pairs separate did not preserve both additions');
          await question.getByRole('button', { name: 'Match 2 moves' }).click();
          assert(await panel.getByTestId('compare-count-moved').innerText() === '2' && await copy.count() === 0,
            'Position matching should show both moves and remove the extra Copy candidates');
          const download = page.waitForEvent('download', { timeout: 5000 });
          await exportCsv.click();
          // CSV is ordered older to newer, regardless of which drawing is active.
          const csv = await readDownload(await download);
          assert(csv.match(/moved by X 80 \/ Y 0/g)?.length === 2, 'CSV did not retain the shared translation');
          if (dx > 0) await capture('01-dwgcompare-shared-translation');
        }
        return 'Both drawing tabs show the same pairs, and the CSV keeps the shared 80 mm translation';
      });

      await recordStep('DWG Compare', 'Two drawings without handles agree on move directions from either tab', 'Visible outcome', async () => {
        const files = ['BothR12_revA', 'BothR12_revB'].map((name) => path.join(tmpDir, `${name}.dxf`));
        fs.writeFileSync(files[0], legacyLineDxf([0, 100, 200, 300, 400]));
        fs.writeFileSync(files[1], legacyLineDxf([0, 100, 200, 380, 480]));
        for (const file of files) {
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await switchTab(new RegExp(path.basename(file, '.dxf')));
        }
        for (const revision of ['A', 'B']) {
          await switchTab(new RegExp(`BothR12_rev${revision}`));
          await clickRibbonTool(page, /^DWG Compare$/i);
          await page.getByTestId('compare-run-btn').click();
          const panel = page.getByTestId('compare-results-panel');
          await panel.getByTestId('compare-count-moved').filter({ hasText: /^2$/ }).waitFor();
          assert(await panel.getByTestId('compare-dxf-save-choice').count() === 0, 'Two R12 files should use the geometric result');
          const download = page.waitForEvent('download', { timeout: 5000 });
          await panel.getByRole('button', { name: 'Export CSV' }).click();
          const csv = await readDownload(await download);
          assert(csv.match(/moved by X 80 \/ Y 0/g)?.length === 2, 'Both R12 tabs should export two 80 mm moves');
          if (revision === 'B') await capture('01-dwgcompare-two-r12');
        }
        const reference = path.join(tmpDir, 'BothR12_revA-reference.dxf');
        fs.copyFileSync(files[0], reference);
        await page.getByTestId('file-open-input').setInputFiles(reference);
        await switchTab(/BothR12_revA-reference/);
        await switchTab(/BothR12_revA\.dxf\b/);
        await clickRibbonTool(page, /^DWG Compare$/i);
        const target = page.getByTestId('compare-target-select');
        const newerRevision = await target.locator('option', { hasText: /BothR12_revB/ }).getAttribute('value');
        await target.selectOption(newerRevision);
        await page.getByTestId('compare-current-newer').check();
        const hidden = page.getByRole('checkbox', { name: 'Ignore objects on hidden (off/frozen) layers' });
        await hidden.uncheck();
        const run = page.getByTestId('compare-run-btn');
        await run.click();
        const panel = page.getByTestId('compare-results-panel');
        const again = panel.getByRole('button', { name: 'Compare again…' });
        await again.click();
        assert(await target.inputValue() === newerRevision && await page.getByTestId('compare-current-newer').isChecked() &&
          !await hidden.isChecked(), 'Compare again changed the revision, revision direction or layer filter');
        await run.click();
        const retryDownload = page.waitForEvent('download', { timeout: 5000 });
        await panel.getByRole('button', { name: 'Export CSV' }).click();
        const retryCsv = await readDownload(await retryDownload);
        assert(retryCsv.match(/moved by X -80 \/ Y 0/g)?.length === 2, 'Compare again did not retain the manually reversed direction');
        await page.locator('.doc-tab', { hasText: /BothR12_revB/ }).locator('.doc-tab-close').click();
        await again.click();
        assert(await run.isDisabled(), 'Compare again silently selected a replacement for the closed revision');
        await target.selectOption({ label: await target.locator('option', { hasText: /BothR12_revA-reference/ }).innerText() });
        // Same revision and opened moments apart: the order is asked (or suggested from the opening order), never kept from the closed tab.
        if (await page.getByTestId('compare-order-question').isVisible()) {
          assert(await run.isDisabled(), 'Compare ran without an order for the replacement revision');
          await page.getByTestId('compare-current-older').check();
        }
        assert(await run.isEnabled(), 'Compare again does not let the user select an open revision');
        await page.keyboard.press('Escape');
        await noModal();
        return 'Both tabs agree. Compare again preserves the chosen revision, direction and filter, and asks for a replacement if the revision was closed';
      });

      await recordStep('DWG Compare', 'Copy only distant additions after matching the two nearer moves', 'Visible outcome', async () => {
        const older = path.join(tmpDir, 'IndependentAdditions_revA.dxf');
        const newer = path.join(tmpDir, 'IndependentAdditions_revB.dxf');
        fs.writeFileSync(older, makeRenumberedLineDxf('A', { linePositions: [300, 400] }));
        fs.writeFileSync(newer, legacyLineDxf([800, 435, 900, 320]));
        for (const file of [older, newer]) {
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await switchTab(new RegExp(path.basename(file, '.dxf')));
        }
        await switchTab(/IndependentAdditions_revA/);
        await clickRibbonTool(page, /^DWG Compare$/i);
        await page.getByTestId('compare-run-btn').click();
        const panel = page.getByTestId('compare-results-panel');
        const question = panel.getByTestId('compare-dxf-save-choice');
        await question.getByText('2 possible moves without matching DXF handles').click();
        const suggested = await question.innerText();
        assert(suggested.includes('(305, 0) in this drawing → (325, 0)') && suggested.includes('(405, 0) in this drawing → (440, 0)'),
          'A shared distant displacement should not claim either nearer move');
        await capture('01-dwgcompare-independent-additions');
        await question.getByRole('button', { name: 'Match 2 moves' }).click();
        const download = page.waitForEvent('download', { timeout: 5000 });
        await panel.getByRole('button', { name: 'Export CSV' }).click();
        const csv = await readDownload(await download);
        assert(csv.includes('moved by X 20 / Y 0') && csv.includes('moved by X 35 / Y 0'), 'CSV should show both nearer moves');
        await panel.getByRole('button', { name: /Copy 2 added objects/ }).click();
        await panel.getByRole('button', { name: 'Copy 2 objects', exact: true }).click();
        await waitRaf(page);
        const xs = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line').map((e) => e.p1.x).sort((a, b) => a - b);
        assert(JSON.stringify(xs) === '[300,400,800,900]', 'Copy should add only the two new objects');
        await undo();
        assert((await getActiveDoc(page)).entities.length === 2, 'Undo should remove both copied objects');
        return 'Copy adds X=800 and X=900, and Undo restores the older drawing';
      });

      // sammenlign-retning-01: the file back from the supplier is the newer drawing; changed objects show before → after.
      await recordStep('DWG Compare', 'Open rev A + supplier file > Compare from the supplier tab > list click > swap > copy back > Ctrl+Z', 'Visible outcome', async () => {
        const revA = path.join(tmpDir, 'bracket-A-102-revA.dxf');
        const supplier = path.join(tmpDir, 'bracket-A-102-from-supplier.dxf');
        fs.writeFileSync(revA, makeBracketCompareDxf('A'));
        fs.writeFileSync(supplier, makeBracketCompareDxf('B'));
        for (const file of [revA, supplier]) {
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await switchTab(new RegExp(path.basename(file, '.dxf')));
        }
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^DWG Compare$/i);
        const target = page.getByTestId('compare-target-select');
        await target.selectOption(await target.locator('option', { hasText: /bracket-A-102-revA/ }).getAttribute('value'));
        // The order follows the revision in the drawings (REV A → REV B), not which tab is active.
        assert(await page.getByTestId('compare-current-newer').isChecked(), 'The supplier file (REV B) was not suggested as the newer drawing');
        assert(/bracket-A-102-revA/.test(await page.getByTestId('compare-flow-older').innerText()) &&
          /bracket-A-102-from-supplier/.test(await page.getByTestId('compare-flow-newer').innerText()), 'Older/newer names are not shown in the dialog');
        assert(/revision in the drawings \(A → B\)/.test(await page.getByTestId('compare-order-basis').innerText()), 'The dialog does not say why rev B is newer');
        await capture('01-dwgcompare-supplier-dialog');
        await page.getByTestId('compare-run-btn').click();
        const panel = page.getByTestId('compare-results-panel');
        await panel.waitFor();
        await noModal();
        const n = async (k) => Number(await panel.getByTestId(`compare-count-${k}`).innerText());
        const counts = async () => `${await n('removed')}/${await n('added')}/${await n('moved')}/${await n('changed')}`;
        const facit = `${BRACKET_FACIT.removed}/${BRACKET_FACIT.added}/${BRACKET_FACIT.moved}/${BRACKET_FACIT.changed}`;
        assert(await counts() === facit, `Supplier compare counts ${await counts()}, expected ${facit}`);
        assert(/from-supplier.*this drawing/.test(await panel.getByTestId('compare-newer-name').innerText()), 'The panel does not name the newer drawing');
        // The list in the app gives the same numbers, with the kind of each change.
        for (const [key, value] of [['removed', BRACKET_FACIT.removed], ['added', BRACKET_FACIT.added], ['moved', BRACKET_FACIT.moved], ['changed', BRACKET_FACIT.changed]]) {
          assert(Number(await panel.getByTestId(`compare-list-count-${key}`).innerText()) === value, `List count for ${key} is not ${value}`);
        }
        const changedGroup = panel.getByTestId('compare-list-changed');
        assert(/Diameter \/ radius 1 · Length 1 · Text 2 · Layer 1/.test(await changedGroup.innerText()), 'The changed list does not count each kind');
        // Colour is not the only cue: each group and legend line has its own sign.
        const glyphs = await panel.locator('.compare-legend .compare-glyph, .compare-change-group-head .compare-glyph').allInnerTexts();
        assert(['−', '+', '→', 'Δ'].every((glyph) => glyphs.filter((g) => g.trim() === glyph).length >= 2), `Legend and list signs are missing: ${glyphs.join(' ')}`);
        // Click the changed radius: zoom to it, select it, and mark it.
        // sammenlign-panel-01: a circle by its diameter, in the drawing's unit.
        const radiusRow = changedGroup.getByRole('button', { name: /Ø8 → Ø9 mm/ });
        await radiusRow.click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const hole = doc.entities.find((e) => e.type === 'circle' && Math.abs(e.radius - 4.5) < 1e-9);
        assert(hole && JSON.stringify((await summary()).selectionIds) === JSON.stringify([hole.id]), 'The list click did not select the changed hole');
        assert(await radiusRow.getAttribute('aria-pressed') === 'true', 'The list click did not mark the row');
        await page.waitForFunction(() => {
          const viewport = document.querySelector('[data-testid="cad-viewport"]');
          const point = window.__DESK2D_TEST__.worldToScreen(100, 20, 0);
          if (!viewport || !point) return false;
          const box = viewport.getBoundingClientRect();
          const target = document.elementFromPoint(box.left + point.x, box.top + point.y);
          return viewport.contains(target) && !target.closest('.compare-results-panel');
        }, null, { timeout: 4000 });
        assert(await canvasInkAt(100 - 4.5 * Math.SQRT1_2, 20 - 4.5 * Math.SQRT1_2, 'orange', 3) > 0,
          'The changed hole is not drawn in orange after the list click');
        await capture('01-dwgcompare-changed-row');
        // A removed hole is only in rev A: the click zooms and marks it, nothing in this drawing is selected.
        const removedRow = panel.getByTestId('compare-list-removed').getByRole('button').first();
        await removedRow.click();
        await waitRaf(page);
        assert(await removedRow.getAttribute('aria-pressed') === 'true' && (await summary()).selectionIds.length === 0,
          'Clicking a removed object should mark it without selecting anything');
        // One click swaps older and newer, and the result follows at once.
        await panel.getByTestId('compare-panel-swap').click();
        assert(await counts() === `${BRACKET_FACIT.added}/${BRACKET_FACIT.removed}/${BRACKET_FACIT.moved}/${BRACKET_FACIT.changed}`, `Swap did not reverse the result: ${await counts()}`);
        assert(/from-supplier.*this drawing/.test(await panel.getByTestId('compare-older-name').innerText()), 'Swap did not move this drawing to Older');
        await panel.getByTestId('compare-panel-swap').click();
        assert(await counts() === facit, 'Swapping back did not restore the result');
        // The copy button says what goes where; it brings the removed hole back in one step and one Ctrl+Z.
        const copy = panel.locator('.compare-import-btn');
        const label = await copy.innerText();
        assert(/^Copy 1 removed object from “#\d+ bracket-A-102-revA” back into “#\d+ bracket-A-102-from-supplier” \(this drawing\)/.test(label), `Copy label is not precise: ${label}`);
        await copy.click();
        const confirm = panel.getByRole('alertdialog', { name: 'Confirm import' });
        const confirmText = await confirm.innerText();
        assert(/1 × Circle/.test(confirmText) && /5 changed objects are not copied/.test(confirmText) && /One Ctrl\+Z undoes the whole copy/.test(confirmText),
          `Copy confirmation is not precise: ${confirmText}`);
        await capture('01-dwgcompare-copy-back');
        const before = (await getActiveDoc(page)).entities.length;
        await confirm.getByRole('button', { name: 'Copy 1 object', exact: true }).click();
        await waitRaf(page);
        const after = await getActiveDoc(page);
        assert(after.entities.length === before + 1 && after.entities.some((e) => e.type === 'circle' && e.center.x === 20 && e.center.y === 60),
          'Copy did not bring the removed hole back at (20, 60)');
        await undo();
        assert((await getActiveDoc(page)).entities.length === before, 'One Ctrl+Z did not undo the copy');
        return `Supplier tab suggested newer from REV A → B; ${facit} removed/added/moved/changed (radius 1, length 1, text 2, layer 1); list click selects + zooms; swap flips at once; copy-back label names both files; 1 Ctrl+Z`;
      });

      await recordStep('DWG Compare', 'Compare two drawings whose revision codes disagree, then two dated by their save date', 'Actionable feedback', async () => {
        // REV B inside a file called rev A (and the other way round): ask instead of guessing.
        const files = [['plate-revA', 'B'], ['plate-revB', 'A']].map(([name, rev]) => {
          const file = path.join(tmpDir, `${name}.dxf`);
          fs.writeFileSync(file, makeBracketCompareDxf(rev));
          return file;
        });
        for (const file of files) {
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await switchTab(new RegExp(path.basename(file, '.dxf')));
        }
        await clickRibbonTool(page, /^DWG Compare$/i);
        const target = page.getByTestId('compare-target-select');
        await target.selectOption(await target.locator('option', { hasText: /plate-revA/ }).getAttribute('value'));
        const question = page.getByTestId('compare-order-question');
        await question.waitFor();
        assert(/Which drawing is newer\?/.test(await question.innerText()) && /opposite directions/.test(await question.innerText()), 'The conflict is not explained');
        const run = page.getByTestId('compare-run-btn');
        assert(await run.isDisabled() && !await page.getByTestId('compare-current-older').isChecked() && !await page.getByTestId('compare-current-newer').isChecked(),
          'Compare guessed an order although the revisions disagree');
        await capture('01-dwgcompare-order-question');
        await page.getByTestId('compare-current-newer').check();
        assert(await run.isEnabled() && /Order chosen by you/.test(await page.getByTestId('compare-order-basis').innerText()), 'Choosing the order did not enable Compare');
        await page.keyboard.press('Escape');
        await noModal();
        // No revision anywhere: the date saved in the files decides, and both dates are shown.
        const dated = [['plate-x', 2461030.5], ['plate-y', 2461000.5]].map(([name, julian]) => {
          const file = path.join(tmpDir, `${name}.dxf`);
          fs.writeFileSync(file, makeBracketCompareDxf(name === 'plate-x' ? 'B' : 'A', { revisionText: false, savedJulian: julian }));
          return file;
        });
        for (const file of dated) {
          await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
          await switchTab(new RegExp(path.basename(file, '.dxf')));
        }
        await clickRibbonTool(page, /^DWG Compare$/i);
        await target.selectOption(await target.locator('option', { hasText: /plate-x/ }).getAttribute('value'));
        assert(await page.getByTestId('compare-current-older').isChecked(), 'plate-y (saved a month earlier) was not suggested as the older drawing');
        assert(/date saved in the files/.test(await page.getByTestId('compare-order-basis').innerText()), 'The dialog does not say the save date decided');
        assert(/saved /.test(await page.getByTestId('compare-flow-older').innerText()) && /saved /.test(await page.getByTestId('compare-flow-newer').innerText()),
          'The dialog does not show both save dates');
        await run.click();
        const panel = page.getByTestId('compare-results-panel');
        await panel.waitFor();
        assert(await panel.getByTestId('compare-count-changed').innerText() === String(BRACKET_FACIT.changed - 1), 'Changed count wrong without the revision text');
        assert(/saved /.test(await panel.getByTestId('compare-older-name').innerText()), 'The result card does not show the date of the older drawing');
        return 'Conflicting revisions: question, no radio checked, Compare disabled until chosen; save dates: older suggested and both dates shown';
      });

      // count-blokke-i-blokke-01: blocks inside blocks are counted, shown split, selectable, and the parts list agrees.
      await recordStep('Count', 'Open kitchen DXF > Ribbon > Count > Select on STOOL > Parts List > CSV', 'Visible outcome', async () => {
        await page.keyboard.press('Escape');
        const kitchen = path.join(tmpDir, 'NestedKitchen.dxf');
        fs.writeFileSync(kitchen, makeNestedKitchenDxf());
        await page.locator('[data-testid="file-open-input"]').setInputFiles(kitchen);
        await switchTab(/NestedKitchen/);
        await zoomExtents();
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^Count$/i);
        const countPanel = page.locator('[data-tool-panel="count"]');
        await countPanel.waitFor({ state: 'visible', timeout: 4000 });
        const row = page.getByTestId('count-row-STOOL');
        const rowText = (await row.innerText()).replace(/\s+/g, ' ');
        assert(/STOOL Block 4 \(1 in the drawing, 3 inside other blocks\)/.test(rowText), `COUNT row for nested stools wrong: ${rowText}`);
        assert(/\b3\b/.test(await page.getByTestId('count-nested-note').innerText()), 'COUNT does not say that Qty includes the nested blocks');
        await capture('02-count-nested');
        // Select on the row picks the loose stool and the island that holds the other three, and zooms to them.
        await row.getByRole('button', { name: 'Select', exact: true }).click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const idOf = (name) => doc.entities.find((e) => e.type === 'insert' && e.blockName === name)?.id;
        const sel = [...(await summary()).selectionIds].sort();
        assert(JSON.stringify(sel) === JSON.stringify([idOf('ISLAND'), idOf('STOOL')].sort()), `Select did not pick the loose stool and the island: ${JSON.stringify(sel)}`);
        assert(await countPanel.isVisible(), 'Modeless Count panel closed on Select');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Parts List/i);
        await page.waitForSelector('[data-testid="bom-summary"]', { timeout: 4000 });
        const scopeAll = page.getByRole('radiogroup', { name: 'Objects to list' }).getByRole('radio', { name: 'Whole drawing' });
        if (!(await scopeAll.isChecked())) await scopeAll.check();
        assert(await page.getByTestId('bom-count-nested').isChecked(), 'The parts list does not count nested blocks by default');
        assert(await page.getByTestId('bom-nested-note').isVisible(), 'The parts list does not explain how an assembly and its parts are counted');
        const text = (await page.getByTestId('bom-table').innerText()).replace(/\s+/g, ' ');
        assert(/ISLAND 1 0/.test(text) && /STOOL 4 3/.test(text), `Parts list with nested blocks wrong: ${text}`);
        await capture('03-dataextraction-nested');
        const dlP = page.waitForEvent('download', { timeout: 5000 });
        await page.getByRole('button', { name: 'Download CSV' }).click();
        const csv = (await readDownload(await dlP)).replace(/^\uFEFF/, '').split('\r\n');
        assert(csv.some((l) => /^2[;,]STOOL[;,]4[;,]3$/.test(l)), `CSV does not give the same numbers: ${JSON.stringify(csv)}`);
        await page.getByTestId('bom-count-nested').uncheck();
        const flat = (await page.getByTestId('bom-table').innerText()).replace(/\s+/g, ' ');
        assert(/STOOL 1\b/.test(flat) && !/Inside other blocks/.test(await page.getByTestId('bom-table').innerText()), `Turning nested off did not give the placed blocks only: ${flat}`);
        await page.keyboard.press('Escape');
        await noModal();
        return 'COUNT shows STOOL 4 (1 in the drawing, 3 inside other blocks); Select picks the loose stool + island; BOM, table preview and CSV give STOOL 4 / 3';
      });

      await recordStep('Audit & Fix', 'Open DXF > Tools > Audit & Fix > Laser Studio', 'Selection and whole drawing', async () => {
        const part = (x) => [
          [[x, 0], [x + 60, 0]], [[x + 60, 0], [x + 60, 40]], [[x + 60, 40], [x, 40]],
          [[x, 40], [x, 0.2]], [[x, 0], [x + 60, 0]],
        ].map(([a, b]) => ({ t: 'LINE', layer: 'CUT', a, b }));
        const file = path.join(tmpDir, 'TwoPlates.dxf');
        fs.writeFileSync(file, buildDxf({ layers: [{ name: 'CUT' }], entities: [...part(0), ...part(90)] }));
        await page.getByTestId('file-open-input').setInputFiles(file);
        await switchTab(/TwoPlates/);
        await zoomExtents();
        await clickRibbonTab(page, 'Tools');
        const original = JSON.stringify((await getActiveDoc(page)).entities);
        const cleanup = page.getByTestId('audit-cleanup');
        const audit = async () => {
          await clickRibbonTool(page, /^Audit & Fix$/i);
          await cleanup.waitFor({ state: 'visible', timeout: 10000 });
        };
        await audit();
        await switchTab(/NestedKitchen/);
        assert(!await cleanup.isVisible(), 'Audit followed a tab switch');
        await switchTab(/TwoPlates/);
        assert(!await cleanup.isVisible(), 'An old audit reappeared on return');
        for (const n of [2, 1]) {
          if (n === 1) {
            await waitForMeasuredCanvas(page);
            await windowSelect(-3, 43, 63, -3);
            assert((await summary()).selectionIds.length === 5, 'Expected one plate including both copies');
          }
          const selection = (await summary()).selectionIds.sort();
          await audit();
          const bar = page.getByTestId('command-outcome-bar');
          const msg = (await bar.innerText()).replace(/\s+/g, ' ');
          assert(msg.includes('File structure') && msg.includes(`Double paths: ${n} · Small gaps: ${n} · Open ends: 0`), msg);
          await cleanup.click();
          const rows = page.getByTestId('bfs-row');
          await rows.first().waitFor({ state: 'visible', timeout: 10000 });
          assert(await rows.count() === 1 && (await rows.innerText()).includes(n === 2 ? 'Current drawing' : 'Selection (5)'), 'Expected only the audited source');
          const check = (await page.getByTestId('ailaser-file-check').innerText({ timeout: 10000 })).replace(/\s+/g, ' ');
          assert(check === `In the file now: 0 loose line ends · ${n} small gaps · ${n} doubled lines`, check);
          await capture(`audit-laser-${n}`);
          await page.keyboard.press('Escape');
          await page.getByTestId('batch-file-studio').waitFor({ state: 'hidden', timeout: 4000 });
          assert(JSON.stringify((await getActiveDoc(page)).entities) === original, 'Preview changed the drawing');
          assert(JSON.stringify((await summary()).selectionIds.sort()) === JSON.stringify(selection), 'Preview changed the selection');
          if (n === 2) {
            await clickRibbonTool(page, /^Laser Studio$/i);
            await rows.first().waitFor({ state: 'visible', timeout: 10000 });
            assert(await rows.count() === 1 && (await rows.innerText()).includes('Current drawing'), 'An ordinary opening shows the open drawing once');
            await page.keyboard.press('Escape');
            await noModal();
          }
        }
        await audit();
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === 5, 'Expected one remaining plate');
        assert(!await cleanup.isVisible(), 'The edited drawing still offers a stale audit');
        return 'Two plates, then one selected plate. Matching counts, no change on Escape.';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
