// superhatch-dxf-gruppe-01: a SUPERHATCH fill with whole and cut edge tiles stays ONE selectable group after
// saving as DXF (twice) and as DWG and reopening — clicking a cut edge tile with the real mouse selects the whole fill.
// Also verifies GRADIENT comes back intact from DXF without a false loss warning.
import { waitForPageCondition } from '../../harness/browser.mjs';

export default {
  id: 'superhatch_dxf_group',
  title: 'SuperHatch cut edge tiles stay in SUPERHATCH_1 after DXF/DWG save & reopen (mouse click)',
  commands: ['SUPERHATCH', 'GRADIENT', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: true });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: async ({ suggestedName }) => {
            const root = await navigator.storage.getDirectory();
            return root.getFileHandle(suggestedName, { create: true });
          },
        });
      });

      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const clearSelection = async () => {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
      };
      const saveAs = async (name, fmt) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${fmt}`).click();
        await page.getByTestId('save-as-confirm-btn').click();
      };
      const savedTab = (file) => page.locator(`.doc-tab.active[title^="${file}"]:not([title*="*"])`).waitFor({ timeout: 10000 });
      const storedBytes = (file) => page.evaluate(async (n) => {
        const root = await navigator.storage.getDirectory();
        return Array.from(new Uint8Array(await (await (await root.getFileHandle(n)).getFile()).arrayBuffer()));
      }, file);
      const reopen = async (bytes, name) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n),
          name, { timeout: 15000 }).catch(async (err) => {
          // Say which step waited and what the app said instead (the 8.G evidence keeps a screenshot).
          const notice = await page.getByTestId('file-open-notice').innerText({ timeout: 1000 }).catch(() => '');
          throw new Error(`Reopen "${name}" (${bytes.length} bytes): the tab did not open within 15 s.` +
            `${notice ? ` App: ${notice.replace(/\s+/g, ' ').slice(0, 200)}` : ''} (${String(err.message).split('\n')[0]})`);
        });
        await waitRaf(page);
      };
      const recentLogs = async () => ((await summary()).lastLogs ?? []).join('\n');

      /** Click a cut edge primitive (or cut insert) with the real mouse and verify the ENTIRE SUPERHATCH_1 fill selects. */
      const clickCutTileSelectsAll = async (where, expectPrimitives) => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        // Exclude the separate GRADIENT area at x=70..110 (which stays a gradient in DXF and lowers to a polyline on HATCH in DWG).
        const isGradientArea = (e) => e.type === 'gradient' || (e.type === 'polyline' && e.vertices?.every((v) => v.x >= 65));
        const fill = doc.entities.filter((e) => e.layer === 'HATCH' && !isGradientArea(e));
        assert(fill.length > 0, `${where}: expected SUPERHATCH entities on HATCH layer`);
        const groups = Object.entries(doc.groups ?? {}).filter(([, g]) => g.name === 'SUPERHATCH_1');
        assert(groups.length === 1, `${where}: expected SUPERHATCH_1 group, found ${JSON.stringify(Object.values(doc.groups ?? {}).map((g) => g.name))}`);
        const [gid] = groups[0];
        const ungrouped = fill.filter((e) => e.groupId !== gid);
        assert(ungrouped.length === 0, `${where}: found ${ungrouped.length} loose HATCH entities outside SUPERHATCH_1`);

        // Pick a point on a cut edge entity: a clipped insert, also after DXF/DWG reopen (a non-insert primitive only if asked).
        let pickPt = null;
        if (expectPrimitives) {
          const line = fill.find((e) => e.type === 'line' && Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) > 2);
          assert(line, `${where}: expected clipped LINE primitives from cut edge tiles`);
          pickPt = { x: (line.p1.x + line.p2.x) / 2, y: (line.p1.y + line.p2.y) / 2 };
        } else {
          const cutIns = fill.find((e) => e.type === 'insert' && Array.isArray(e.clipPolygon) && e.clipPolygon.length >= 3);
          assert(cutIns, `${where}: expected cut edge INSERT before saving`);
          const xs = cutIns.clipPolygon.map((p) => p.x);
          const ys = cutIns.clipPolygon.map((p) => p.y);
          pickPt = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ys) };
        }
        await clearSelection();
        await clickWorld(pickPt.x, pickPt.y);
        const selected = (await summary()).selectionIds;
        assert(selected.length === fill.length && fill.every((e) => selected.includes(e.id)),
          `${where}: clicking a cut edge tile must select all ${fill.length} SUPERHATCH_1 entities, got ${selected.length}`);
        await clearSelection();
        return `${fill.length} entities (${fill.filter((e) => e.type === 'insert').length} inserts + ${fill.filter((e) => e.type !== 'insert').length} cut primitives)`;
      };

      await recordStep('Draw tile item, SuperHatch fill, and Gradient', 'Draw 20x20 tile + 2 areas -> Insert > SuperHatch (mouse) + GRADIENT',
        'Whole + cut edge tiles form SUPERHATCH_1 and Undo/Redo works', async () => {
          await ctx.startBlankViaRibbon(page);
          // Draw the 20x20 tile item off to the left (-40..-20, 0..20) with border + circle, plus 52x33 fill area and 40x33 gradient area.
          for (const cmd of [
            'RECTANG', '-40,0', '-20,20',
            'CIRCLE', '-30,10', '6',
            'RECTANG', '0,0', '52,33',
            'RECTANG', '70,0', '110,33',
          ]) await submitCli(page, cmd);
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 4, null, { timeout: 5000 });
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'E');
          await waitRaf(page);

          // Select the 2 tile shapes with real mouse clicks, open Insert > SuperHatch, turn them into the item, and click inside (0..52, 0..33).
          await clickWorld(-30, 0);
          await clickWorld(-24, 10);
          assert((await summary()).selectionIds.length === 2, 'Two clicks must select the tile border and circle');
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /SuperHatch/i);
          await page.locator('.modal-superhatch').waitFor({ timeout: 5000 });
          await page.getByTestId('sh-tab-own').click();
          await page.locator('.modal-superhatch button.btn-primary', { hasText: /Use the 2 selected/i }).click();
          await page.getByTestId('sh-spacing-x').fill('0');
          await page.getByTestId('sh-fill-canvas').click();
          await page.locator('.modal-superhatch').waitFor({ state: 'detached', timeout: 5000 });
          await clickWorld(25, 16);
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => {
            const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
            return d.entities.some((e) => e.layer === 'HATCH' && e.type === 'insert');
          }, null, { timeout: 8000 });

          // Verify single-step Undo removes the fill and Redo restores it.
          const countAfterFill = (await summary()).entityCount;
          await page.keyboard.press('Control+z');
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount < n, countAfterFill, { timeout: 5000 });
          await page.keyboard.press('Control+y');
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, countAfterFill, { timeout: 5000 });

          // Add a GRADIENT fill inside the second rectangle (70..110, 0..33).
          await submitCli(page, 'GRADIENT');
          await clickWorld(90, 16);
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => {
            const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
            return d.entities.some((e) => e.type === 'gradient');
          }, null, { timeout: 8000 });

          return `Before save: ${await clickCutTileSelectsAll('Before save', false)}`;
        });

      const originalAt = await page.locator('.doc-tab').evaluateAll((tabs) => tabs.findIndex((t) => t.classList.contains('active')));
      const originalTab = () => page.locator('.doc-tab').nth(originalAt);

      await recordStep('DXF save & reopen twice keeps cut tiles in SUPERHATCH_1 and keeps GRADIENT cleanly',
        'Save As DXF > Open > click cut edge tile (twice)', 'One mouse click on a cut edge tile selects all SUPERHATCH_1 entities', async () => {
          await originalTab().click();
          const seen = [];
          for (const round of [1, 2]) {
            const file = `superhatch-round-${round}.dxf`;
            await saveAs(`superhatch-round-${round}`, 'dxf');
            await savedTab(file);
            const saveLogs = await recentLogs();
            assert(!saveLogs.includes('gradients/regions exported as solid hatch + outline'),
              `Round ${round}: DXF save must not log stale "gradients/regions exported as solid hatch + outline" warning`);
            assert(saveLogs.includes('Gradients are kept in Desk2D; other programs show a solid fill'),
              `Round ${round}: DXF save must log the truthful GRADIENT info note, got: ${saveLogs}`);
            const bytes = await storedBytes(file);
            const text = Buffer.from(bytes).toString('utf8');
            assert(/\nACAD_GROUP\r?\n/.test(text) && /\nSUPERHATCH_1\r?\n/.test(text), `Round ${round}: DXF must contain SUPERHATCH_1 group`);
            await reopen(bytes, `reopened-dxf-${round}.dxf`);
            const doc = await getActiveDoc(page);
            assert(doc.entities.some((e) => e.type === 'gradient'), `Round ${round}: GRADIENT must survive DXF round-trip`);
            // A cut tile is saved as a clipped INSERT (SPATIAL_FILTER), so it comes back as one.
            seen.push(await clickCutTileSelectsAll(`DXF reopen ${round}`, false));
          }
          return seen.join(' | ');
        });

      await recordStep('DWG save & reopen keeps cut tiles in SUPERHATCH_1',
        'Save As DWG > Open > click cut edge tile', 'One mouse click on a cut edge tile selects all SUPERHATCH_1 entities', async () => {
          await originalTab().click();
          const question = page.getByTestId('confirm-dialog');
          await saveAs('superhatch-dwg', 'dwg');
          if (await question.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
            await page.getByTestId('confirm-dialog-secondary').click();
          }
          // The save picker makes the file at once and empty; the DWG is in it when the write closes. Read it only then.
          await waitForPageCondition(page, async () => {
            const root = await navigator.storage.getDirectory();
            try { return (await (await root.getFileHandle('superhatch-dwg.dwg')).getFile()).size > 0; } catch { return false; }
          }, null, { timeout: 10000, label: 'superhatch-dwg.dwg to be written (Save As DWG)' });
          const bytes = await storedBytes('superhatch-dwg.dwg');
          await reopen(bytes, 'reopened-superhatch.dwg');
          return await clickCutTileSelectsAll('DWG reopen', false);
        });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
