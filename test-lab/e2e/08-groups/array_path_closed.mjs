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
  title: 'ARRAYPATH on closed paths: n items in n places (no hidden double), preview = log = drawing, Measure, ARRAYEDIT up/down, one Ctrl+Z, .f2d reopen, older arrays',
  commands: ['ARRAY', 'ARRAYEDIT', 'CIRCLE', 'PLINE', 'SAVEAS', 'OPEN'],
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
      const saveAs = async (name) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId('save-as-fmt-f2d').click();
        await page.getByTestId('save-as-confirm-btn').click();
        await page.locator(`.doc-tab.active[title^="${name}.f2d"]:not([title*="*"])`).waitFor({ timeout: 10000 });
      };
      const storedText = (file) => page.evaluate(async (n) => {
        const root = await navigator.storage.getDirectory();
        return (await (await root.getFileHandle(n)).getFile()).text();
      }, file);
      const openFile = async (text, name, count) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text, 'utf8') }]);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), name, { timeout: 15000 });
        await page.waitForFunction((c) => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === c, count, { timeout: 8000 });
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

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
