// Suite 08 · 8.G[array_path_closed] — arraypath-lukket-sti-02. ARRAYPATH on a closed path gave one copy too few,
// and the last copy lay hidden on top of the original (a double contour, cut twice on a laser): a circle with Item
// Count 6 gave 5 copies 72° apart, the 5th exactly on the original. With the mouse, as a user does it: a circle path
// with 6 items gives 6 places 60° apart, the preview, the log and the drawing say the same, Measure on a closed
// rectangle makes no double at the closing point, ARRAYEDIT changes the count up and down, one Ctrl+Z undoes one
// edit, and the array survives .f2d save and reopen. A drawing saved by the older code (the hidden double) opens
// unchanged, and ARRAYEDIT rebuilds it with the right spacing. The drawings are drawn here (synthetic).
import fs from 'node:fs';
import path from 'node:path';
import { RUNS_DIR } from '../../harness/runner.mjs';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const deg = (c) => Math.round((((Math.atan2(c.y, c.x) * 180) / Math.PI) % 360 + 360) % 360);

export default {
  id: 'array_path_closed',
  title: 'ARRAYPATH on closed paths: n items in n places (no hidden double), preview = log = drawing, Measure, ARRAYEDIT up/down, one Ctrl+Z, .f2d reopen, older arrays; counted from the source (circle, rectangle, open line, DWG/DXF)',
  commands: ['ARRAY', 'ARRAYEDIT', 'CIRCLE', 'PLINE', 'LINE', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    const shots = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_array-path-closed`);
    const capture = async (name) => {
      fs.mkdirSync(shots, { recursive: true });
      await waitRaf(page);
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
    };
    try {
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
      const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      const logsHave = async (needle) => (await summary()).lastLogs.some((l) => l.includes(needle)) || (await logText()).includes(needle);
      const ents = async () => (await getActiveDoc(page)).entities;
      /** The array's small circles (the path is the big one). */
      const items = async () => (await ents()).filter((e) => e.type === 'circle' && e.radius < 20 && e.arrayMeta);
      const clickWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const esc = async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };
      const panel = page.locator('[data-tool-panel="array"]');
      const previewText = () => page.getByTestId('array-preview-status').innerText();
      const distinct = (cs) => cs.every((a, i) => cs.every((b, j) => i === j || Math.hypot(a.x - b.x, a.y - b.y) > 1e-3));
      const angles = async () => (await items()).map((e) => deg(e.center)).sort((a, b) => a - b);
      const typeField = async (field, text) => {
        await field.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type(text);
        await waitRaf(page);
      };
      /** Mouse: Home > Array > Path Array, click the path, choose the mode and value; returns the preview text. */
      const pathArray = async (sourceClick, pathClick, mode, value) => {
        await esc();
        await clickWorld(...sourceClick);
        assert((await summary()).selectionIds.length === 1, 'One click must select only the source object');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Array$/);
        await panel.waitFor({ timeout: 4000 });
        await panel.getByRole('button', { name: 'Path Array', exact: true }).click();
        await waitRaf(page);
        await clickWorld(...pathClick);
        if (mode === 'distance') await panel.locator('label:has-text("Distribution Mode") select').selectOption('distance');
        await typeField(panel.locator(mode === 'distance' ? 'label:has-text("Spacing Distance") input' : 'label:has-text("Item Count") input'), String(value));
        return previewText();
      };
      const editArray = async (memberClick, value) => {
        await esc();
        await submitCli(page, 'AE');
        await clickWorld(...memberClick);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 4000 });
        if (value !== undefined) await typeField(panel.locator('label:has-text("Items per object") input'), String(value));
        const shown = await previewText();
        await panel.locator('.btn-primary', { hasText: /Update Array/ }).click();
        await waitRaf(page);
        return shown;
      };
      const saveAs = async (name, fmt = 'f2d') => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${fmt}`).click();
        await page.getByTestId('save-as-confirm-btn').click();
        if (fmt === 'f2d') {
          await page.locator(`.doc-tab.active[title^="${name}.f2d"]:not([title*="*"])`).waitFor({ timeout: 10000 });
          return;
        }
        // DWG/DXF: the file is in the browser's private folder when it has its full size twice in a row.
        let last = -1;
        for (let t0 = Date.now(); Date.now() - t0 < 15000; await page.waitForTimeout(150)) {
          const size = await page.evaluate(async (n) => {
            try {
              const root = await navigator.storage.getDirectory();
              return (await (await root.getFileHandle(n)).getFile()).size;
            } catch { return 0; }
          }, `${name}.${fmt}`);
          if (size > 0 && size === last) return;
          last = size;
        }
        throw new Error(`${name}.${fmt} was not saved`);
      };
      const storedBytes = (file) => page.evaluate(async (n) => {
        const root = await navigator.storage.getDirectory();
        return Array.from(new Uint8Array(await (await (await root.getFileHandle(n)).getFile()).arrayBuffer()));
      }, file);
      const storedText = (file) => page.evaluate(async (n) => {
        const root = await navigator.storage.getDirectory();
        return (await (await root.getFileHandle(n)).getFile()).text();
      }, file);
      const openFile = async (text, name, count) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: typeof text === 'string' ? Buffer.from(text, 'utf8') : Buffer.from(text) }]);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), name, { timeout: 15000 });
        await page.waitForFunction((c) => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === c, count, { timeout: 8000 })
          .catch(async () => { throw new Error(`${name}: ${count} objects expected, ${(await summary()).entityCount} opened: ${JSON.stringify((await ents()).map((e) => [e.type, e.arrayMeta?.kind ?? null]))}`); });
        await waitRaf(page);
      };
      const view = async () => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-160,-130');
        await submitCli(page, '160,130');
        await waitRaf(page);
      };

      await ctx.startBlankViaRibbon(page);
      for (const c of ['CIRCLE', '0,0', '100', 'CIRCLE', '100,0', '8']) await submitCli(page, c);
      await esc();
      await view();

      await recordStep('Circle path, 6 items', 'Home > Array > Path Array > click the circle > Item Count 6 (mouse)', 'K2: 6 places 60° apart, none on the original; preview = log = drawing', async () => {
        const shown = await pathArray([108, 0], [0, 100], 'count', 6);
        assert(/Live preview: 5 copies/.test(shown), `Preview must say 5 copies, says "${shown}"`);
        await capture('circle-preview');
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        assert(await logsHave('ARRAYPATH: Created 5 associative copies along CIRCLE.'), 'The log must say 5 copies');
        const it = await items();
        assert(it.length === 6, `6 items expected (original + 5), got ${it.length}`);
        assert(distinct(it.map((e) => e.center)), 'A copy lies on top of another or on the original (hidden double contour)');
        const got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 60, 120, 180, 240, 300]), `Items must sit 60° apart, got ${got.join(', ')}`);
        await capture('circle-6');
        return `Preview "${shown}", log 5 copies, drawing at ${got.join('/')}°`;
      });

      await recordStep('ARRAYEDIT up and down, one Ctrl+Z', 'AE > click a copy > Items per object 8, then 4 > Update Array; Ctrl+Z', 'Even spacing each time; one undo undoes one edit', async () => {
        const up = await editArray([54, 93.5], 8);
        assert(/Live preview: 7 copies/.test(up), `Preview must say 7 copies, says "${up}"`);
        assert(await logsHave('ARRAYEDIT: Updated the array (8 items).'), 'The log must say 8 items');
        let got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 45, 90, 135, 180, 225, 270, 315]), `8 items must sit 45° apart, got ${got.join(', ')}`);
        const down = await editArray([0, 108], 4);
        assert(/Live preview: 3 copies/.test(down), `Preview must say 3 copies, says "${down}"`);
        got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 90, 180, 270]), `4 items must sit 90° apart, got ${got.join(', ')}`);
        await esc();
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 45, 90, 135, 180, 225, 270, 315]), `One Ctrl+Z must bring back the 8 items, got ${got.join(', ')}`);
        return '6 → 8 (45°) → 4 (90°) → Ctrl+Z → 8';
      });

      let saved = '';
      await recordStep('.f2d save and reopen', 'Ctrl+Shift+S > .f2d > Open (mouse)', 'Same places after reopening; ARRAYEDIT still works', async () => {
        await saveAs('path-array-closed');
        saved = await storedText('path-array-closed.f2d');
        await openFile(saved, 'path-array-reopened.f2d', 9);
        let got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 45, 90, 135, 180, 225, 270, 315]), `Reopened array changed: ${got.join(', ')}`);
        await view();
        await editArray([0, 108], 6);
        got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 60, 120, 180, 240, 300]), `ARRAYEDIT after reopen: ${got.join(', ')}`);
        return `Reopened 8 items at 45°, then ARRAYEDIT 6 → ${got.join('/')}°`;
      });

      await recordStep('Older saved array', 'Open an .f2d saved by the older code > AE > Update Array', 'Opens unchanged; ARRAYEDIT rebuilds it with the right spacing; Ctrl+Z gives it back', async () => {
        // The older code saved count 6 on a circle as 5 copies at 72° steps, the 5th on the original.
        const file = JSON.parse(saved);
        const all = file.document.entities;
        const src = all.find((e) => e.type === 'circle' && e.radius < 20 && e.arrayMeta && e.arrayMeta.sourceIds?.includes(e.id));
        const meta = { ...src.arrayMeta, count: 6 };
        const old = [];
        for (let i = 1; i <= 5; i++) {
          const a = (Math.PI * 2 * i) / 5;
          old.push({ ...src, id: `old-${i}`, center: { x: 100 * Math.cos(a), y: 100 * Math.sin(a) }, arrayMeta: meta });
        }
        file.document.entities = [...all.filter((e) => !e.arrayMeta), { ...src, arrayMeta: meta }, ...old];
        await openFile(JSON.stringify(file, null, 2), 'older-path-array.f2d', 7);
        const opened = (await items()).map((e) => e.center);
        const want = [src.center, ...old.map((e) => e.center)];
        assert(opened.length === 6 && want.every((w) => opened.some((o) => near(o.x, w.x, 1e-9) && near(o.y, w.y, 1e-9))), 'Opening the older drawing changed it');
        assert((await summary()).docRevision === 0 || !(await page.locator('.doc-tab.active').getAttribute('title')).includes('*'), 'Opening must not mark the drawing changed');
        await view();
        await capture('older-opened');
        const shown = await editArray([108 * Math.cos((2 * Math.PI) / 5), 108 * Math.sin((2 * Math.PI) / 5)]);
        assert(/Live preview: 5 copies/.test(shown), `Preview must say 5 copies, says "${shown}"`);
        const got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 60, 120, 180, 240, 300]), `ARRAYEDIT must rebuild 60° spacing, got ${got.join(', ')}`);
        assert(distinct((await items()).map((e) => e.center)), 'Still a hidden double after ARRAYEDIT');
        await esc();
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        const back = await angles();
        assert(JSON.stringify(back) === JSON.stringify([0, 0, 72, 144, 216, 288]), `One Ctrl+Z must give the drawing as opened, got ${back.join(', ')}`);
        return `Opened unchanged (0/0/72/…); ARRAYEDIT → ${got.join('/')}°; Ctrl+Z → as opened`;
      });

      await recordStep('Measure on a closed rectangle', 'PLINE closed 200×100 > Array > Path Array > Measure 150 (mouse)', 'No double at the closing point: 4 places', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['PLINE', '0,0', '200,0', '200,100', '0,100', 'C', 'CIRCLE', '0,0', '5']) await submitCli(page, c);
        await esc();
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-40,-60');
        await submitCli(page, '240,160');
        await waitRaf(page);
        const shown = await pathArray([-3.5, -3.5], [100, 100], 'distance', 150);
        assert(/Live preview: 3 copies/.test(shown), `Preview must say 3 copies, says "${shown}"`);
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        assert(await logsHave('ARRAYPATH: Created 3 associative copies along POLYLINE.'), 'The log must say 3 copies');
        const cs = (await items()).map((e) => e.center);
        assert(cs.length === 4 && distinct(cs), `4 different places expected, got ${JSON.stringify(cs)}`);
        for (const [x, y] of [[0, 0], [150, 0], [200, 100], [50, 100]]) assert(cs.some((c) => near(c.x, x) && near(c.y, y)), `No item at (${x},${y})`);
        await capture('rectangle-measure');
        return `Preview "${shown}", 4 places, none twice`;
      });

      // arraypath-kilde-paa-sti-01 (K1): the places are counted from the source's own place on the path. A source at
      // 90° with count 6 gave 60/90/120/180/240/300°, and ARRAYEDIT 8 or 4 put a second circle exactly on the source.
      const zoomTo = async (x1, y1, x2, y2) => {
        for (const c of ['ZOOM', 'W', `${x1},${y1}`, `${x2},${y2}`]) await submitCli(page, c);
        await waitRaf(page);
      };
      const hasAll = (cs, want) => want.every(([x, y]) => cs.some((c) => near(c.x, x, 1e-6) && near(c.y, y, 1e-6)));

      await recordStep('Source at 90° on a circle (K1)', 'CIRCLE r100 + CIRCLE r8 at 0,100; click it > Home > Array > Path Array > click the circle > Item Count 6 (mouse)', '90 + i·60: no copy on the source, preview = log = drawing', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['CIRCLE', '0,0', '100', 'CIRCLE', '0,100', '8']) await submitCli(page, c);
        await esc();
        await view();
        const shown = await pathArray([0, 108], [100, 0], 'count', 6);
        assert(/Live preview: 5 copies/.test(shown), `Preview must say 5 copies, says "${shown}"`);
        await capture('k1-circle-90-preview');
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        assert(await logsHave('ARRAYPATH: Created 5 associative copies along CIRCLE.'), 'The log must say 5 copies');
        const got = await angles();
        assert(distinct((await items()).map((e) => e.center)), 'A copy lies on top of the source or another copy');
        assert(JSON.stringify(got) === JSON.stringify([30, 90, 150, 210, 270, 330]), `Items must sit at 90 + i·60, got ${got.join(', ')}`);
        await capture('k1-circle-90');
        return `Preview "${shown}", drawing at ${got.join('/')}°`;
      });

      await recordStep('ARRAYEDIT 8 and 4 from the source (K1)', 'AE > click the source > Items per object 8, then 4 > Update Array', 'Never two circles at 90°', async () => {
        const up = await editArray([0, 108], 8);
        assert(/Live preview: 7 copies/.test(up), `Preview must say 7 copies, says "${up}"`);
        let got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 45, 90, 135, 180, 225, 270, 315]), `8 items: ${got.join(', ')}`);
        assert(distinct((await items()).map((e) => e.center)), 'ARRAYEDIT 8 made a double');
        const down = await editArray([0, 108], 4);
        assert(/Live preview: 3 copies/.test(down), `Preview must say 3 copies, says "${down}"`);
        got = await angles();
        assert(JSON.stringify(got) === JSON.stringify([0, 90, 180, 270]), `4 items: ${got.join(', ')}`);
        assert(distinct((await items()).map((e) => e.center)), 'ARRAYEDIT 4 made a double');
        await capture('k1-arrayedit-4');
        return '6 → 8 (90 + i·45) → 4 (90 + i·90), no double';
      });

      const spread = { 4: [0, 90, 180, 270], 6: [30, 90, 150, 210, 270, 330] };
      for (const [fmt, next] of [['dwg', 6], ['dxf', 4]]) {
        await recordStep(`${fmt.toUpperCase()} save and reopen (K1)`, `Ctrl+Shift+S > ${fmt.toUpperCase()} > Open; AE > Items per object ${next}`, 'Same places after reopening; ARRAYEDIT still counts from the source', async () => {
          await esc();
          const before = await angles();
          await saveAs(`k1-path-array-${fmt}`, fmt);
          const bytes = await storedBytes(`k1-path-array-${fmt}.${fmt}`);
          await openFile(bytes, `k1-reopened.${fmt}`, before.length + 1);
          let got = await angles();
          assert(JSON.stringify(got) === JSON.stringify(before), `Reopened ${fmt}: ${got.join(', ')} instead of ${before.join(', ')} (array members: ${(await items()).length})`);
          await view();
          await editArray([0, 108], next);
          got = await angles();
          assert(JSON.stringify(got) === JSON.stringify(spread[next]), `ARRAYEDIT ${next} after ${fmt}: ${got.join(', ')}`);
          assert(distinct((await items()).map((e) => e.center)), `ARRAYEDIT after ${fmt} made a double`);
          return `Reopened at ${before.join('/')}°; ARRAYEDIT ${next} → ${got.join('/')}°`;
        });
      }

      await recordStep('Rectangle, source in the middle of the top edge (K1)', 'PLINE closed 100×60 + CIRCLE r4 at 50,60 > Path Array > Item Count 4 (mouse)', 'Copies at (0,30), (50,0), (100,30): L/4 steps from the source', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['PLINE', '0,0', '100,0', '100,60', '0,60', 'C', 'CIRCLE', '50,60', '4']) await submitCli(page, c);
        await esc();
        await zoomTo(-40, -40, 140, 100);
        const shown = await pathArray([50, 64], [0, 30], 'count', 4);
        assert(/Live preview: 3 copies/.test(shown), `Preview must say 3 copies, says "${shown}"`);
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        const cs = (await items()).map((e) => e.center);
        assert(cs.length === 4 && distinct(cs) && hasAll(cs, [[50, 60], [0, 30], [50, 0], [100, 30]]), `Places: ${JSON.stringify(cs)}`);
        await capture('k1-rectangle');
        return '(50,60) source + (0,30), (50,0), (100,30)';
      });

      await recordStep('Open line, source in the middle (K1)', 'LINE 0,0–100,0 + CIRCLE r4 at 50,0 > Path Array > Item Count 5 (mouse)', 'From the source to the end: 62.5, 75, 87.5, 100; none on the source', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['LINE', '0,0', '100,0', '', 'CIRCLE', '50,0', '4']) await submitCli(page, c);
        await esc();
        await zoomTo(-20, -60, 120, 60);
        const shown = await pathArray([50, 4], [20, 0], 'count', 5);
        assert(/Live preview: 4 copies/.test(shown), `Preview must say 4 copies, says "${shown}"`);
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        const cs = (await items()).map((e) => e.center);
        assert(cs.length === 5 && distinct(cs) && hasAll(cs, [[50, 0], [62.5, 0], [75, 0], [87.5, 0], [100, 0]]), `Places: ${JSON.stringify(cs)}`);
        await capture('k1-open-line');
        return 'x = 50 (source), 62.5, 75, 87.5, 100';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
