// Suite 08 · 8.G[large_dxf_import] — opening very large DXF drawings without running out of memory.
// Real mouse/keyboard workflows on a synthetic ~80 MB DXF (test-lab/fixtures/synthetic-large-dxf.mjs, no customer data):
// progress banner with percentage, Cancel button and Esc both stop the import with nothing changed, a full
// open lands every object, then zoom/pan, Ctrl+A, Delete + one Undo (no unsaved mark), a new rectangle, Ctrl+S writes a DXF that opens again, and
// closing the large drawings gives their memory back (repeated open/close must not run out of memory).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { largeDxfParts, newCounts } from '../../fixtures/synthetic-large-dxf.mjs';

async function writeSyntheticDxf(file, targetBytes) {
  const counts = newCounts();
  const fd = fs.openSync(file, 'w');
  try {
    for (const part of largeDxfParts({ targetBytes, seed: 42, partChars: 4 << 20 }, counts)) fs.writeSync(fd, part);
  } finally {
    fs.closeSync(fd);
  }
  const t = counts.top;
  const expected = t.line + t.lwpolyline + t.polyline + t.spline + t.arc + t.circle + t.text + t.mtext + t.hatch + t.insert;
  return { expected, counts };
}

export default {
  id: 'large_dxf_import',
  title: 'Large DXF import: progress banner, Cancel/Esc with nothing changed, full open, Ctrl+A/Delete/Undo, Ctrl+S re-open, close frees memory',
  commands: ['OPEN', 'SAVE', 'CLOSE'],
  async run(ctx) {
    const { assert, recordStep, submitCli, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-large-dxf-'));
    const dxfPath = path.join(tmp, 'Synthetic large survey.dxf');
    const { expected } = await writeSyntheticDxf(dxfPath, 80_000_000);
    const secondPath = path.join(tmp, 'Second survey.dxf');
    fs.copyFileSync(dxfPath, secondPath);
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    const banner = page.locator('[data-testid="import-progress"]');
    const summary = () => page.evaluate(() => {
      const s = window.__DESK2D_TEST__.getStateSummary();
      return { entityCount: s.entityCount, tabCount: s.tabCount, selected: s.selectionIds.length, undo: s.undoDepth, logs: s.lastLogs };
    });
    const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const startOpen = async () => {
      await page.setInputFiles('[data-testid="file-open-input"]', dxfPath);
      await banner.waitFor({ state: 'visible', timeout: 15000 });
    };
    const cdp = await context.newCDPSession(page);
    let originalEntity;
    const collect = async () => {
      for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage');
    };
    const heapAfterGcMb = async () => {
      await collect();
      return Math.round((await page.evaluate(() => performance.memory.usedJSHeapSize)) / 1048576);
    };
    const selectedEntityRef = () => page.evaluateHandle(() => {
      const api = window.__DESK2D_TEST__;
      return new WeakRef(api.getEntityGeometry(api.getStateSummary().selectionIds[0]));
    });
    try {
      // The tab counts below assume the start drawing stays open. An untouched start drawing gives way to the first
      // opened file (8.G[open_start_drawing]), so work in a new drawing next to it, as a user who started drawing would.
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.getByTestId('ribbon-new').click();
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().tabCount === 2, null, { timeout: 4000 });
      const before = await summary();
      const baselineHeapMb = await heapAfterGcMb();

      await recordStep('Large DXF import', 'File > Open and drop above 1 GiB', 'Confirm before reading, safe cancel and size limit', async () => {
        const huge = path.join(tmp, 'Very large.dxf');
        const question = page.getByTestId('dxf-open-dialog');
        const input = page.getByTestId('file-open-input');
        // Only file metadata is needed. Never allocate a GiB in the test runner.
        fs.writeFileSync(huge, '');
        fs.truncateSync(huge, 1024 ** 3 + 1);
        await input.setInputFiles(huge);
        await question.waitFor({ state: 'visible', timeout: 5000 });
        assert((await question.innerText()).includes('Very large.dxf') && !await banner.isVisible(), 'Read started before confirmation');
        assert(await question.evaluate(q => q.querySelector('button') === document.activeElement), 'Cancel should be focused');
        await page.keyboard.press('Escape');
        await question.waitFor({ state: 'hidden', timeout: 5000 });
        await page.evaluate(() => {
          const input = document.createElement('input');
          input.type = 'file';
          input.id = 'drop-source';
          input.hidden = true;
          document.body.append(input);
        });
        await page.locator('#drop-source').setInputFiles(huge);
        await page.evaluate(() => {
          const source = document.querySelector('#drop-source');
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(source.files[0]);
          source.remove();
          document.querySelector('.cad-app').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
        });
        await question.waitFor({ state: 'visible', timeout: 5000 });
        assert(!await banner.isVisible(), 'Dropped drawing started loading before consent');
        await question.getByRole('button', { name: 'Cancel' }).click();
        await question.waitFor({ state: 'hidden', timeout: 5000 });
        fs.truncateSync(huge, 2 * 1024 ** 3);
        await input.setInputFiles(huge);
        await question.waitFor({ state: 'visible', timeout: 5000 });
        assert((await question.innerText()).includes('2 GiB') && await question.locator('button').count() === 1,
          'Oversized drawing must explain the limit without offering to continue');
        await question.getByRole('button', { name: 'Close' }).click();
        const after = await summary();
        assert(!await banner.isVisible() && after.tabCount === before.tabCount && after.entityCount === before.entityCount
          && after.undo === before.undo, 'Preflight changed the drawing or started a read');
        return 'File picker and drop ask first, Esc and Cancel leave the drawing intact, 2 GiB is blocked';
      });

      await recordStep('Large DXF import', 'File > Open (synthetic 80 MB DXF)', 'Progress banner + Cancel button', async () => {
        const canvasBefore = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        // The parse is only cancellable for about a second on a fast machine: slow the page down so the
        // click reliably lands before the banner switches to "Preparing … for display", and read
        // everything in one round trip.
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
        let during;
        try {
          await startOpen();
          await page.waitForFunction(() => {
            const timer = document.querySelector('[data-testid="import-elapsed"]');
            return timer && timer.textContent !== '00:00';
          }, null, {timeout: 5000});
          during = await page.evaluate(() => {
            const b = document.querySelector('[data-testid="import-progress"]');
            const r = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
            const box = b.getBoundingClientRect();
            if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) throw Error('Import status off screen');
            return { w: r.width, h: r.height, role: b?.getAttribute('role'), text: b?.textContent ?? '', bars: b?.querySelectorAll('[role="progressbar"]').length ?? 0 };
          });
          await page.locator('[data-testid="import-progress-cancel"]').click({ timeout: 5000 });
        } finally {
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        }
        assert(during.h === canvasBefore.height && during.w === canvasBefore.width, 'The import banner resized the canvas (layout shift)');
        assert(during.role === 'status', 'Import banner is not announced as a status region');
        assert(/Opening "Synthetic large survey\.dxf"/.test(during.text) && /\d+ %/.test(during.text), `Banner does not name the file with a percentage: ${during.text}`);
        assert(during.bars === 1, 'Banner has no progressbar');
        assert(/\d+:\d{2}/.test(during.text), 'Missing elapsed time');
        await banner.waitFor({ state: 'hidden', timeout: 10000 });
        const after = await summary();
        assert(after.entityCount === before.entityCount && after.tabCount === before.tabCount, `Cancel changed the drawing (${JSON.stringify(after)})`);
        assert(/Opening "Synthetic large survey\.dxf" cancelled — nothing was changed\./.test(await logText()), 'No "cancelled — nothing was changed" message after Cancel');
        return 'banner floats without resizing the canvas, names the file with %, has a progressbar; Cancel leaves the drawing and tabs unchanged with a clear message';
      });

      await recordStep('Large DXF import', 'File > Open, then Esc', 'Esc cancels the import', async () => {
        await startOpen();
        await page.keyboard.press('Escape');
        const bannerAtEsc = (await banner.textContent().catch(() => '')) ?? '';
        await banner.waitFor({ state: 'hidden', timeout: 10000 });
        const after = await summary();
        assert(after.entityCount === before.entityCount && after.tabCount === before.tabCount, `Esc changed the drawing (banner at Esc: ${bannerAtEsc}; after: ${JSON.stringify(after)})`);
        return 'Esc stops the import, nothing changed';
      });

      await recordStep('Large DXF import', 'File > Open, Esc at once', 'Esc right after choosing the file cancels', async () => {
        const cancelledBefore = ((await logText()).match(/cancelled — nothing was changed/g) ?? []).length;
        await page.setInputFiles('[data-testid="file-open-input"]', dxfPath);
        await page.keyboard.press('Escape');
        await page.waitForFunction(
          (n) => (Array.from(document.querySelectorAll('.cli-log-line')).map((e) => e.textContent).join('\n').match(/cancelled — nothing was changed/g) ?? []).length > n,
          cancelledBefore,
          { timeout: 15000 },
        );
        await banner.waitFor({ state: 'hidden', timeout: 10000 });
        const after = await summary();
        assert(after.entityCount === before.entityCount && after.tabCount === before.tabCount, 'Early Esc changed the drawing');
        return 'Esc pressed before the banner appears still cancels, nothing changed';
      });

      await recordStep('Large DXF import', 'Open a second large DXF while the first is read, Cancel the second', 'Each import keeps its own banner and Cancel', async () => {
        // The first import finishing (its "Preparing" banner, then its clean-up) used to take the banner, and with
        // it the only Cancel button, away from the second import that was still being read.
        // Both 80 MB files can finish before Playwright can click Cancel on a
        // busy runner. Hold delivery of the two real FileReader results, then
        // release the first while the second is guaranteed to be pending.
        await page.evaluate(() => {
          const read = FileReader.prototype.readAsArrayBuffer;
          const ready = new Map();
          FileReader.prototype.readAsArrayBuffer = function (file) {
            if (file.name === 'Synthetic large survey.dxf' || file.name === 'Second survey.dxf') {
              const deliver = this.onload;
              this.onload = event => ready.set(file.name, () => deliver.call(this, event));
            }
            return read.call(this, file);
          };
          window.pendingReads = {
            ready,
            restore() {
              FileReader.prototype.readAsArrayBuffer = read;
              for (const deliver of ready.values()) deliver();
              delete window.pendingReads;
            },
          };
        });
        let secondBannerText = '';
        try {
          await startOpen();
          await page.setInputFiles('[data-testid="file-open-input"]', secondPath);
          await page.waitForFunction(() => window.pendingReads.ready.size === 2, null, { timeout: 60000 });
          await page.evaluate(() => {
            const { ready } = window.pendingReads;
            ready.get('Synthetic large survey.dxf')();
            ready.delete('Synthetic large survey.dxf');
          });
          await page.waitForFunction(() => /Opened "Synthetic large survey\.dxf"/.test(Array.from(document.querySelectorAll('.cli-log-line')).map((e) => e.textContent).join('\n')), null, { timeout: 120000 });
          const secondBanner = page.locator('[data-testid="import-progress"]', { hasText: 'Opening "Second survey.dxf"' });
          await secondBanner.waitFor({ state: 'visible', timeout: 30000 });
          secondBannerText = (await secondBanner.textContent()) ?? '';
          await secondBanner.locator('[data-testid="import-progress-cancel"]').click({ timeout: 5000 });
        } finally {
          await page.evaluate(() => window.pendingReads.restore());
        }
        await page.waitForFunction(() => /Opening "Second survey\.dxf" cancelled — nothing was changed\./.test(Array.from(document.querySelectorAll('.cli-log-line')).map((e) => e.textContent).join('\n')), null, { timeout: 30000 });
        await banner.waitFor({ state: 'hidden', timeout: 10000 });
        const after = await summary();
        assert(after.tabCount === before.tabCount + 1, `Expected only the first drawing to open (tabs ${before.tabCount} → ${after.tabCount})`);
        // Close the first drawing again so the next steps start from the same state.
        await page.keyboard.press('Alt+w');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n, before.tabCount, { timeout: 30000 });
        return `after the first import opened, the second one's banner came back (${secondBannerText.trim()}) and its Cancel cancelled only the second import`;
      });

      await recordStep('Large DXF import', 'File > Open, wait', 'Full open lands every object', async () => {
        // Record when "Preparing" (no Cancel) is committed and when the long first-render task starts:
        // "Preparing" must be on screen before that freeze, or the frozen screen keeps showing a
        // Cancel button that no longer works.
        await page.evaluate(() => {
          const w = window;
          w.__largeDxfPrep = { prepAt: null, longTasks: [] };
          w.__largeDxfPrepObs?.disconnect();
          w.__largeDxfPrepObs = new MutationObserver(() => {
            const b = document.querySelector('[data-testid="import-progress"]');
            if (w.__largeDxfPrep.prepAt === null && b && /Preparing/.test(b.textContent || '')) w.__largeDxfPrep.prepAt = performance.now();
          });
          w.__largeDxfPrepObs.observe(document.body, { subtree: true, childList: true, characterData: true });
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) w.__largeDxfPrep.longTasks.push([e.startTime, e.duration]);
          }).observe({ type: 'longtask' });
        });
        const t0 = Date.now();
        await startOpen();
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, expected, { timeout: 120000 });
        const tLoaded = Date.now();
        // The banner switches to "Preparing" and closes once the drawing has painted.
        await banner.waitFor({ state: 'hidden', timeout: 60000 });
        await waitRaf(page);
        const s = await summary();
        assert(s.tabCount === before.tabCount + 1, 'Opened drawing did not get its own tab');
        const prep = await page.evaluate(() => { window.__largeDxfPrepObs.disconnect(); return window.__largeDxfPrep; });
        assert(prep.prepAt !== null, 'The banner never showed "Preparing … for display"');
        const freeze = prep.longTasks.find(([start, dur]) => dur >= 300 && start + dur > prep.prepAt);
        assert(!freeze || prep.prepAt < freeze[0], `"Preparing" was committed inside the ${Math.round(freeze?.[1] ?? 0)} ms first-render task, so the frozen screen showed a dead Cancel button`);
        return `${expected} objects loaded in ${((tLoaded - t0) / 1000).toFixed(1)} s, banner gone ${((Date.now() - tLoaded) / 1000).toFixed(1)} s later; "Preparing" shown at ${Math.round(prep.prepAt)} ms before the ${freeze ? `${Math.round(freeze[1])} ms first-render task at ${Math.round(freeze[0])} ms` : 'first render (no long task)'} [${prep.longTasks.filter(([, d]) => d >= 300).map(([st, d]) => `${Math.round(st)}+${Math.round(d)}`).join(', ')}]`;
      });

      await recordStep('Large DXF import', 'Canvas: wheel zoom, middle-drag pan, Ctrl+A, Delete, Ctrl+Z', 'Responsive editing', async () => {
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        await page.mouse.move(cx, cy);
        for (let k = 0; k < 3; k++) await page.mouse.wheel(0, -300);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(cx + 120, cy + 60, { steps: 4 });
        await page.mouse.up({ button: 'middle' });
        await waitRaf(page);
        let t = Date.now();
        await page.keyboard.press('Control+a');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === n, expected, { timeout: 30000 });
        await waitRaf(page);
        const selectMs = Date.now() - t;
        assert(selectMs < 10000, `Ctrl+A on ${expected} objects took ${selectMs} ms`);
        // Track the original object without keeping it alive. A stale Ribbon callback can retain
        // the first drawing (including its undo history) even after the second one is released.
        originalEntity = await selectedEntityRef();
        t = Date.now();
        await page.keyboard.press('Delete');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 30000 });
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, expected, { timeout: 30000 });
        await waitRaf(page);
        const undoMs = Date.now() - t;
        // Undo brought back exactly the drawing that was opened, so it has no unsaved changes.
        assert(!(await page.locator('.doc-tab.active').getAttribute('title')).includes('*'), 'Undo back to the opened drawing kept the unsaved mark');
        return `Ctrl+A ${selectMs} ms; Delete + one Undo restored ${expected} objects in ${undoMs} ms`;
      });

      await recordStep('Large DXF import', 'Ctrl+S', 'Save writes a DXF that opens again', async () => {
        // A slow export can outlive Chromium's transient activation. Cancel the request for a
        // new click and verify the edited drawing stays dirty before trying the download path.
        for (const input of ['REC', '0,0', '30,12']) await submitCli(page, input);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, expected + 1, { timeout: 30000 });
        assert((await page.locator('.doc-tab.active').getAttribute('title')).includes('*'), 'A new rectangle did not mark the drawing as changed');
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true, value: async () => { throw new DOMException('Gesture expired', 'SecurityError'); },
        }));
        await page.keyboard.press('Control+s');
        await page.getByTestId('confirm-dialog-confirm').waitFor({ timeout: 120000 });
        await page.keyboard.press('Escape');
        await page.getByTestId('confirm-dialog').waitFor({ state: 'hidden' });
        assert((await page.locator('.doc-tab.active').getAttribute('title')).includes('*'), 'Picker cancellation lost edits');
        // This scenario reads the download back from disk. Exercise the no-picker branch explicitly,
        // since a supported Chromium picker now handles the first lossless Ctrl+S.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        const beforeSave = await page.getByTestId('cad-viewport').boundingBox();
        const savedPath = path.join(tmp, 'saved.dxf');
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.keyboard.press('Control+s')]);
        await download.saveAs(savedPath);
        const size = fs.statSync(savedPath).size;
        assert(size > 10_000_000, `Saved DXF is suspiciously small (${size} bytes)`);
        assert(/Download started for “Synthetic large survey\.dxf”/.test(await logText()), 'Missing browser download status');
        assert(!/Saved ASCII DXF/.test(await logText()), 'A download alone cannot confirm a write');
        assert((await page.locator('.doc-tab.active').getAttribute('title')).includes('*'), 'Browser download discarded recovery');
        const afterSave = await page.getByTestId('cad-viewport').boundingBox();
        assert(beforeSave.width === afterSave.width && beforeSave.height === afterSave.height, 'Save notice resized the drawing');
        const tabsBefore = (await summary()).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', savedPath);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n, tabsBefore + 1, { timeout: 120000 });
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount >= n, expected, { timeout: 120000 });
        return `saved ${(size / 1e6).toFixed(0)} MB DXF re-opened with all ${expected} objects`;
      });

      await recordStep('Large DXF import', 'Resize the window, Alt+W on one large tab, CLOSEALL', 'Closing large drawings frees their memory', async () => {
        const openHeapMb = await heapAfterGcMb();
        // Resize the canvas while both large drawings are open (as a window resize, a docked panel or an error
        // message does). A canvas callback memoized on its size used to keep that render alive, and with it
        // every drawing open at that moment, after they were all closed.
        const viewport = page.viewportSize();
        await page.setViewportSize({ width: viewport.width - 120, height: viewport.height - 60 });
        await waitRaf(page);
        await waitRaf(page);
        const tabs = (await summary()).tabCount;
        await page.keyboard.press('Alt+w');
        const confirm = page.locator('[data-testid="confirm-dialog-confirm"]');
        if (await confirm.isVisible().catch(() => false)) await confirm.click();
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n, tabs - 1, { timeout: 30000 });
        // Close the rest from the command line: CLOSEALL leaves one new blank drawing with the units of the closed
        // one, so nothing that depends on the drawing's units changes (a callback keyed on them used to keep the
        // first opened large drawing alive).
        await page.locator('[data-testid="cli-input"]').click();
        await page.keyboard.type('CLOSEALL');
        await page.keyboard.press('Enter');
        const discard = page.locator('[data-testid="close-all-discard-btn"]');
        await discard.waitFor({ state: 'visible', timeout: 1500 }).then(() => discard.click(), () => {});
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().tabCount === 1, null, { timeout: 30000 });
        assert(/CLOSEALL: Closed \d+ drawing tabs?\./.test(await logText()), 'No CLOSEALL confirmation in the log');
        await waitRaf(page);
        await waitRaf(page);
        const closedHeapMb = await heapAfterGcMb();
        const released = await originalEntity.evaluate((ref) => ref.deref() === undefined);
        await originalEntity.dispose();
        await page.setViewportSize(viewport);
        // Two large drawings were open; after closing them the heap must fall back close to where it started.
        assert(
          closedHeapMb < baselineHeapMb + (openHeapMb - baselineHeapMb) * 0.25,
          `Closed drawings were not released: heap ${baselineHeapMb} MB at start, ${openHeapMb} MB open, ${closedHeapMb} MB after closing, original entity released: ${released}`,
        );
        assert(released, 'An object from the first drawing is still reachable after CLOSEALL');
        return `heap ${baselineHeapMb} MB at start, ${openHeapMb} MB with two large drawings, ${closedHeapMb} MB after resizing the window and closing them (Alt+W, CLOSEALL)`;
      });

      await recordStep('Close drawings', 'Alt+W twice', 'Release each tab without further input', async () => {
        // Small files suffice for an identity check. The last close replaces tab zero in place.
        const refs = [];
        for (const radius of [10, 20]) {
          const dxf = `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n${radius}\n0\nENDSEC\n0\nEOF\n`;
          await page.getByTestId('file-open-input').setInputFiles({
            name: `Circle-${radius}.dxf`, mimeType: 'application/dxf', buffer: Buffer.from(dxf),
          });
          await page.waitForFunction((n) => {
            const s = window.__DESK2D_TEST__.getStateSummary();
            return s.tabCount === n && s.entityCount === 1;
          }, refs.length + 1);
          await page.keyboard.press('Control+a');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 1);
          refs.push(await selectedEntityRef());
          await page.keyboard.press('Escape');
        }
        while (refs.length) {
          const ref = refs.pop();
          await page.keyboard.press('Alt+w');
          await page.waitForFunction((remaining) => {
            const s = window.__DESK2D_TEST__.getStateSummary();
            return s.tabCount === 1 && s.entityCount === remaining;
          }, refs.length);
          await waitRaf(page);
          await collect();
          assert(await ref.evaluate((r) => !r.deref()), 'Alt+W kept the closed circle alive');
          await ref.dispose();
        }
        assert((await summary()).entityCount === 0, 'Closing the last tab did not leave a blank drawing');
        return 'Both closed circles released, including the last tab';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught page/console errors in the large DXF import workflow');
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
