/**
 * Suite 08 · 8.G[automation_scripting] — Scripts & Macros (APPLOAD / SCRIPT / JSRUN / ALIASEDIT).
 *
 * Mouse-first L3 workflow for every command of the group against the 7 points in ./README.md, using the
 * internal review's test cases (holes .scr, LISP NUMMERER on a preselection, JS cover plate, aliases):
 *   1 Ribbon reachable · 2 verb-first · 3 noun-first · 4 canvas placement (n/a: code places by coordinates,
 *   results are revealed instead) · 5 visible + correct outcome (scene pixels and document data) ·
 *   6 actionable errors · 7 Esc / one Undo.
 * Plus the JS sandbox boundary (opaque origin + strict CSP) and the council round-1 regressions.
 *
 * All fixtures are synthetic and defined inline (no customer drawings).
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const FIX = {
  holesScr: '; 6 holes Ø12, 50 mm apart\nCIRCLE 35,60 6\nCIRCLE 85,60 6\nCIRCLE 135,60 6\nCIRCLE 185,60 6\nCIRCLE 235,60 6\nCIRCLE 285,60 6\n',
  numberLsp:
    '(defun c:NUMMERER (/ ss i pt)\n  (setq ss (ssget "I" \'((0 . "CIRCLE"))))\n  (if (null ss)\n    (princ "Select some circles first, then run NUMMERER.")\n    (progn\n      (setq i 0)\n      (repeat (sslength ss)\n        (setq pt (cdr (assoc 10 (entget (ssname ss i)))))\n        (entmake (list \'(0 . "TEXT") (cons 10 (list (- (car pt) 3) (+ (cadr pt) 12))) \'(40 . 8) (cons 1 (itoa (1+ i)))))\n        (setq i (1+ i)))\n      (princ (strcat "NUMMERER: " (itoa i) " holes numbered."))))\n  (princ))\n',
  coverJs:
    '// cover 200 x 120 with 3 x 5 vent holes\nconst x0 = 360, y0 = 0;\ncad.addRect(x0, y0, 200, 120);\nlet n = 0;\nfor (let r = 0; r < 3; r++) {\n  for (let c = 0; c < 5; c++) {\n    cad.addCircle(x0 + 40 + c * 30, y0 + 30 + r * 30, 4);\n    n++;\n  }\n}\ncad.addText(x0, y0 - 30, `COVER D-12 (${n} holes)`, 10);\ncad.log(`Cover drawn with ${n} holes.`, JSON.stringify({ n }));\n',
  numberJs:
    '// Select circles first, then Run.\nconst holes = cad.getSelection().filter((e) => e.type === "circle");\nif (holes.length === 0) cad.log("Select some circles first.");\nholes.forEach((h, i) => cad.addText(h.cx - 3, h.cy + 12, `${i + 1}`, 8));\n',
};

const raf = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const doc = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
const out = async (page) => (await page.locator('[data-testid="script-output"]').textContent().catch(() => '')) ?? '';
const waitOut = (page, re, timeout = 10000) =>
  page.waitForFunction(
    ([src, flags]) => new RegExp(src, flags).test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''),
    [re.source, re.flags],
    { timeout },
  );
/** Poll the active drawing from Node until `pred(doc, arg)` holds (no eval inside the CSP-protected page). */
const waitEntities = async (page, pred, arg, timeout = 8000) => {
  const t0 = Date.now();
  for (;;) {
    const d = await doc(page);
    if (pred(d, arg)) return d;
    if (Date.now() - t0 > timeout) {
      const st = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const circles = d.entities.filter((e) => e.type === 'circle').map((e) => `${e.center.x},${e.center.y}`).join(' ');
      throw new Error(`Timed out waiting for drawing state: ${pred.toString().slice(0, 140)} [undo=${st.undoDepth} redo=${st.redoDepth} n=${d.entities.length} circles=${circles} logs=${(st.lastLogs || []).slice(-3).join(' / ')}]`);
    }
    await page.waitForTimeout(40);
  }
};

export default {
  id: 'automation_scripting',
  title: 'Scripts & Macros: .scr, LISP on a selection, isolated JavaScript, validated aliases',
  commands: ['APPLOAD', 'SCRIPT', 'JSRUN', 'ALIASEDIT'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, startBlankViaRibbon, worldToPagePoint, submitCli } = ctx;
    const width = Number(process.env.DESK2D_SCRIPT_REVIEW_WIDTH);
    const viewport = width === 1280 ? { width, height: 720 } : width === 1920 ? { width, height: 1080 } : undefined;
    // Scripts & Macros is a standard tool (core-find-scripts-01): the whole flow runs with Preview off.
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
    // Real network traffic from the sandbox probes (a CSP-blocked request is attempted but never answered).
    const leakTraffic = { responses: [], failures: [] };
    context.on('response', (r) => { if (/leak/.test(r.url())) leakTraffic.responses.push(r.url()); });
    context.on('requestfailed', (r) => { if (/leak/.test(r.url())) leakTraffic.failures.push(`${r.url()} → ${r.failure()?.errorText ?? '?'}`); });
    const clicks = {};
    const editor = page.locator('[data-testid="script-editor"]');
    const run = () => page.locator('[data-testid="script-run"]').click();
    const canvasEsc = async () => {
      await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 12, y: 12 } });
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    };
    const undo = async () => {
      await canvasEsc();
      await page.keyboard.press('Control+z');
    };
    const visibleAndUncovered = async (wx, wy, label) => {
      const p = await worldToPagePoint(page, wx, wy);
      const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
      assert(p.x >= vp.x && p.x <= vp.x + vp.width && p.y >= vp.y && p.y <= vp.y + vp.height, `${label} (${wx},${wy}) is outside the visible canvas`);
      const panel = await page.locator('[data-testid="script-console"]').boundingBox().catch(() => null);
      if (panel) assert(!(p.x >= panel.x && p.x <= panel.x + panel.width && p.y >= panel.y && p.y <= panel.y + panel.height), `${label} is covered by the Script Console`);
      return p;
    };
    const scenePixels = async (points, label) => {
      await raf(page);
      const positions = await Promise.all(points.map(([x, y]) => visibleAndUncovered(x, y, label)));
      return page.getByTestId('cad-scene-canvas').evaluate((canvas, positions) => {
        const bounds = canvas.getBoundingClientRect();
        const context = canvas.getContext('2d');
        return positions.map(({ x, y }) => {
          const cx = Math.round((x - bounds.left) * canvas.width / bounds.width);
          const cy = Math.round((y - bounds.top) * canvas.height / bounds.height);
          return Array.from(context.getImageData(cx - 8, cy - 8, 17, 17).data);
        });
      }, positions);
    };
    const assertVisibleResult = async (points, drawn, label) => {
      const undone = await scenePixels(points, label);
      drawn.forEach((patch, i) => {
        let changed = 0;
        for (let p = 0; p < patch.length; p += 4) {
          if (patch.slice(p, p + 3).some((v, k) => Math.abs(v - undone[i][p + k]) > 25)) changed++;
        }
        assert(changed >= 3, `${label} at ${points[i]} did not leave visible pixels (${changed} changed after Undo)`);
      });
    };
    const capture = async (command) => {
      const dir = process.env.DESK2D_SCRIPT_REVIEW_DIR;
      if (!dir || !viewport) return;
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `${viewport.width}-${command}.png`) });
    };
    const assertReadableOutput = async ({ allLines = false } = {}) => {
      const { visible, clippedHeight } = await page.getByTestId('script-output').evaluate((node, allLines) => {
        const output = node.getBoundingClientRect();
        const dock = node.closest('.script-dock-body').getBoundingClientRect();
        const innerTop = output.top + node.clientTop;
        const top = Math.max(innerTop, dock.top);
        const bottom = Math.min(innerTop + node.clientHeight, dock.bottom);
        const lines = Array.from(node.children);
        const visible = (allLines ? lines : lines.slice(0, 2)).every((line) => {
          const box = line.getBoundingClientRect();
          return box.top >= top - 1 && box.bottom <= bottom + 1;
        });
        return { visible, clippedHeight: node.scrollHeight - node.clientHeight };
      }, allLines);
      assert(visible && (!allLines || clippedHeight <= 1), allLines
        ? `Short output must be visible without scrolling (${clippedHeight}px overflow)`
        : 'The first two output messages must be visible inside the script dock');
    };
    const selectAt = async (points) => {
      await canvasEsc();
      // Wait for each state change instead of assuming one frame is enough (heavy machine load).
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? 0) === 0, null, { timeout: 3000 }).catch(() => undefined);
      for (let i = 0; i < points.length; i++) {
        const p = await worldToPagePoint(page, points[i][0], points[i][1]);
        await page.mouse.click(p.x, p.y, i === 0 ? {} : { modifiers: ['Shift'] });
        await page.waitForFunction((want) => (window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? -1) === want, i + 1, { timeout: 3000 }).catch(() => undefined);
        await raf(page);
      }
      const n = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? -1);
      assert(n === points.length, `Expected ${points.length} selected, got ${n}`);
    };

    try {
      await startBlankViaRibbon(page);

      // ── SCRIPT ───────────────────────────────────────────────────────────────────────────────
      await recordStep('SCRIPT (.scr)', 'Ribbon Tools > Run Script', 'Ribbon + docked console + correct holes + 1 Undo', async () => {
        let n = 0;
        await clickRibbonTab(page, 'Tools'); n++;
        await clickRibbonTool(page, /^Run Script$/); n++;
        await page.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
        assert((await page.locator('.modal-card').count()) === 0, 'Script Console must dock, not open a blocking modal');
        assert((await page.locator('[data-testid="script-lang-scr"]').getAttribute('aria-selected')) === 'true', 'Run Script must open the .scr tab');
        await page.locator('[data-testid="script-file-input"]').setInputFiles({ name: 'huller.scr', mimeType: 'text/plain', buffer: Buffer.from(FIX.holesScr) });
        n += 2; // Load… + pick the file
        await waitOut(page, /Loaded "huller\.scr"/);
        await run(); n++;
        await waitEntities(page, (d) => d.entities.length === 6);
        const d = await doc(page);
        const centers = d.entities.filter((e) => e.type === 'circle').map((e) => `${e.center.x},${e.center.y},${e.radius}`);
        assert(centers.join(' ') === '35,60,6 85,60,6 135,60,6 185,60,6 235,60,6 285,60,6', `Wrong holes: ${centers.join(' ')}`);
        assert(/Script finished: 6 commands, 6 new objects/.test(await out(page)), `Unexpected output: ${await out(page)}`);
        await assertReadableOutput();
        const points = [35, 85, 135, 185, 235, 285].map((x) => [x + 6, 60]);
        const pixels = await scenePixels(points, 'Script hole');
        await capture('SCRIPT');
        await undo();
        await waitEntities(page, (d) => d.entities.length === 0);
        await assertVisibleResult(points, pixels, 'Script hole');
        await page.keyboard.press('Control+y');
        await waitEntities(page, (d) => d.entities.length === 6);
        clicks.scr = n;
        return `6 holes at the right coordinates in ${n} clicks; one Undo removes all six`;
      });

      await recordStep('SCRIPT (.scr)', 'Script Console', 'Actionable error (line + suggestion + caret)', async () => {
        await editor.fill('CIRCLE 10,10 5\nCIRCEL 20,20 5\n');
        await run();
        await waitOut(page, /Line 2: Unknown command "CIRCEL"\. Did you mean CIRCLE/);
        await assertReadableOutput({ allLines: true });
        await capture('SCRIPT-error');
        const caret = await editor.evaluate((ta) => ta.value.slice(0, ta.selectionStart).split('\n').length);
        assert(caret === 2, `Cursor must jump to line 2, got ${caret}`);
        await undo(); // the CIRCLE before the error is one undo step
        await waitEntities(page, (d) => d.entities.length === 6);
        return 'Line 2 + "Did you mean CIRCLE", cursor on the line, partial run undoable';
      });

      // ── script-lang-koersel-01: a long .scr runs to its end in slices, with progress and Stop ───────────
      await recordStep('SCRIPT (.scr)', 'Script Console > Run (long script) > Stop / Esc', 'Runs to the end, line n of m, drawing locked, Stop and Esc keep the run as 1 Undo, closing asks', async () => {
        // A fresh, saved-looking drawing: closing it would not ask, so the question below comes from the running script.
        const { page: lp, context: lctx } = await ctx.openWorkflowPage({ viewport });
        try {
          const ledit = lp.locator('[data-testid="script-editor"]');
          const lout = async () => (await lp.locator('[data-testid="script-output"]').textContent().catch(() => '')) ?? '';
          const lwaitOut = (re, timeout = 15000) =>
            lp.waitForFunction(
              ([src, flags]) => new RegExp(src, flags).test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''),
              [re.source, re.flags],
              { timeout },
            );
          const ldoc = async () => JSON.parse(await lp.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
          const waitCount = async (n, timeout = 10000) => {
            const t0 = Date.now();
            for (;;) {
              const got = (await ldoc()).entities.length;
              if (got === n) return;
              if (Date.now() - t0 > timeout) throw new Error(`Expected ${n} objects, the drawing has ${got}`);
              await lp.waitForTimeout(100);
            }
          };
          const summary = () => lp.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
          const overlay = lp.getByTestId('script-run-overlay');
          const progressText = async () => (await lp.getByTestId('script-run-progress').textContent()) ?? '';
          const holes = (n, x0) => Array.from({ length: n }, (_, k) => `CIRCLE ${x0 + (k % 200) * 2},${Math.floor(k / 200) * 2} 0.5`).join('\n') + '\n';
          await clickRibbonTab(lp, 'Tools');
          await clickRibbonTool(lp, /^Run Script$/);
          await lp.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
          // Long scripts come from a file (Load…), as a user would bring them.
          const loadTimes = [];
          const loadScr = async (name, text) => {
            const t0 = Date.now();
            await lp.locator('[data-testid="script-file-input"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
            await lwaitOut(new RegExp(`Loaded "${name.replace('.', '\\.')}"`), 60000);
            loadTimes.push(((Date.now() - t0) / 1000).toFixed(1));
          };

          // 1) Stop button: progress moves, nothing reaches the drawing while it runs, what ran is kept as 1 Undo.
          await loadScr('lang-40000.scr', holes(40000, 0));
          const before = (await ldoc()).entities.length;
          const undo0 = (await summary()).undoDepth;
          await lp.locator('[data-testid="script-run"]').click();
          await overlay.waitFor({ timeout: 15000 });
          const seen = [await progressText()];
          for (let k = 0; k < 2; k++) {
            await lp.waitForFunction((t) => (document.querySelector('[data-testid="script-run-progress"]')?.textContent ?? t) !== t, seen[seen.length - 1], { timeout: 15000 });
            seen.push(await progressText());
          }
          assert(seen.every((t) => /^Line \d+ of 40001$/.test(t)), `Progress must read "Line n of m": ${seen.join(' | ')}`);
          const hint = await overlay.innerText();
          assert(hint.includes('Esc or Stop ends the script between two commands. What has run is kept as one undo step.'), `The run window must say how to stop: ${hint}`);
          // Locked: clicks on the drawing, the Ribbon and the tabs and typed commands, Save, Undo and a 2nd run do nothing.
          const vp = await lp.locator('[data-testid="cad-viewport"]').boundingBox();
          await lp.mouse.click(vp.x + vp.width / 2, vp.y + vp.height / 2);
          await lp.mouse.click(vp.x + 40, Math.max(4, vp.y - 60));
          await lp.keyboard.type('LINE');
          await lp.keyboard.press('Enter');
          for (const key of ['Control+z', 'Control+s', 'Control+Enter', 'Control+Tab', 'Delete']) await lp.keyboard.press(key);
          const mid = await summary();
          const midDoc = await ldoc();
          assert(!mid.activeCommand, `No command may start during the run, got ${mid.activeCommand?.name}`);
          assert(midDoc.entities.length === before && mid.undoDepth === undo0, `The drawing must not change before the run ends (n=${midDoc.entities.length}, undo=${mid.undoDepth})`);
          assert((await lp.locator('.modal-card').count()) === 0, 'No dialog (Save…) may open during the run');
          assert(await overlay.isVisible(), 'The run must still be going');
          // Closing the page asks, as with unsaved work (the drawing itself has no unsaved edits yet).
          let asked = null;
          // The workflow harness dismisses every native dialog (Stay on the page); only note which one came.
          lp.once('dialog', (dlg) => {
            asked = dlg.type();
          });
          await lp.close({ runBeforeUnload: true });
          for (let k = 0; k < 50 && asked === null; k++) await new Promise((r) => setTimeout(r, 100));
          assert(asked === 'beforeunload' && !lp.isClosed(), `Closing during a run must ask first (dialog: ${asked})`);
          await lp.getByTestId('script-run-stop').click();
          await overlay.waitFor({ state: 'detached', timeout: 15000 });
          await lwaitOut(/Line (\d+): Stopped by the user before this line\. \((\d+) command\(s\) ran and are kept as one undo step\)/);
          const [, stopLine, keptRaw] = /Line (\d+): Stopped by the user before this line\. \((\d+) command/.exec(await lout());
          const kept = Number(keptRaw);
          assert(kept > 0 && kept < 40000 && Number(stopLine) === kept + 1, `Stop must keep the commands before line ${stopLine}, kept ${kept}`);
          assert((await ldoc()).entities.length === before + kept, 'What ran before Stop must be in the drawing');
          const caret = await ledit.evaluate((ta) => ta.value.slice(0, ta.selectionStart).split('\n').length);
          assert(caret === Number(stopLine), `The cursor must be on the stop line ${stopLine}, got ${caret}`);
          await lp.locator('[data-testid="cad-viewport"]').click({ position: { x: 12, y: 12 } });
          await lp.keyboard.press('Escape');
          await lp.keyboard.press('Control+z');
          await waitCount(before);
          assert((await ldoc()).entities.length === before && (await summary()).undoDepth === undo0, 'One Undo must remove the whole stopped run');

          // 2) Esc stops it too.
          await lp.locator('[data-testid="script-run"]').click();
          await overlay.waitFor({ timeout: 15000 });
          await lp.waitForFunction((t) => (document.querySelector('[data-testid="script-run-progress"]')?.textContent ?? t) !== t, await progressText(), { timeout: 15000 });
          await lp.keyboard.press('Escape');
          await overlay.waitFor({ state: 'detached', timeout: 15000 });
          await lwaitOut(/Stopped by the user before this line/);
          const escKept = Number(/\((\d+) command\(s\) ran and are kept/.exec(await lout())[1]);
          assert((await ldoc()).entities.length === before + escKept, 'Esc must keep what ran');
          await lp.locator('[data-testid="cad-viewport"]').click({ position: { x: 12, y: 12 } });
          await lp.keyboard.press('Escape');
          await lp.keyboard.press('Control+z');
          await waitCount(before);
          assert((await ldoc()).entities.length === before, 'One Undo must remove the run stopped with Esc');

          // 3) A long script that used to stop after 10 s runs to its end; one Undo removes it all.
          await loadScr('lang-30000.scr', holes(30000, 1000));
          const t0 = Date.now();
          await lp.locator('[data-testid="script-run"]').click();
          await lwaitOut(/Script finished: 30000 commands, 30000 new objects/, 300000);
          const secs = (Date.now() - t0) / 1000;
          assert((await overlay.count()) === 0, 'The run window must close when the script ends');
          assert((await ldoc()).entities.length === before + 30000, 'All 30 000 circles must be drawn');
          await lp.locator('[data-testid="cad-viewport"]').click({ position: { x: 12, y: 12 } });
          await lp.keyboard.press('Escape');
          await lp.keyboard.press('Control+z');
          await waitCount(before, 30000);
          assert((await ldoc()).entities.length === before, 'One Undo must remove the whole 30 000-line run');

          // 4) F1 says the same as the app.
          await lp.keyboard.press('F1');
          await lp.locator('.help-search').fill('Command scripts');
          const guides = lp.locator('details.help-fold').filter({ has: lp.locator('summary', { hasText: /^Guides \(/ }) });
          if ((await guides.count()) && !(await guides.evaluate((d) => d.open))) await guides.locator('summary').click();
          await lp.getByText('Command scripts (.scr): syntax and example', { exact: true }).first().click();
          const help = await lp.locator('.modal-card').innerText();
          assert(help.includes('A script runs to its end, however long.') && help.includes('Esc or Stop ends it between two commands') && help.includes('10 seconds per expression'), 'F1 must describe long runs, Stop and the LISP limit');
          await lp.keyboard.press('Escape');
          return `Loaded in ${loadTimes.join(' and ')} s; progress ${seen.join(' → ')}; locked (no command, no Save, Undo unchanged, 0 objects mid-run); closing asked (${asked}); Stop kept ${kept} at line ${stopLine}, Esc kept ${escKept}, each 1 Undo; 30 000 lines finished in ${secs.toFixed(1)} s, 1 Undo; F1 matches`;
        } finally {
          await lctx.close();
        }
      });

      // ── APPLOAD (LISP) ───────────────────────────────────────────────────────────────────────
      await recordStep('APPLOAD (LISP)', 'Ribbon Tools > LISP', 'Ribbon + load command + verb-first guidance', async () => {
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^LISP$/);
        await page.waitForFunction(() => document.querySelector('[data-testid="script-lang-lisp"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
        await page.locator('[data-testid="script-file-input"]').setInputFiles({
          name: 'automation_scripting_nummerer.lsp',
          mimeType: 'text/plain',
          buffer: Buffer.from(FIX.numberLsp),
        });
        await waitOut(page, /Loaded "automation_scripting_nummerer\.lsp"/);
        await run();
        await page.waitForSelector('[data-testid="script-run-cmd-NUMMERER"]', { timeout: 3000 });
        assert(/New command ready: NUMMERER — type it in the command line or click Run below/.test(await out(page)), 'LISP must explain the new command');
        await assertReadableOutput({ allLines: true });
        const startupOverflow = await page.getByTestId('script-startup-toggle').evaluate((checkbox) => {
          const label = checkbox.closest('label').getBoundingClientRect();
          const dock = checkbox.closest('.script-dock-body').getBoundingClientRect();
          return Math.max(dock.top - label.top, label.bottom - dock.bottom, 0);
        });
        assert(startupOverflow <= 1, `LISP startup label must fit in the dock without scrolling (${startupOverflow}px clipped)`);
        await capture('APPLOAD-registered');
        await canvasEsc();
        const before = (await doc(page)).entities.length;
        await page.locator('[data-testid="script-run-cmd-NUMMERER"]').click();
        await waitOut(page, /Select some circles first, then run NUMMERER\./);
        assert(/NUMMERER finished: no drawing changes/.test(await out(page)), `Verb-first run must report no changes in the console: ${await out(page)}`);
        assert((await doc(page)).entities.length === before, 'Verb-first run must not change the drawing');
        return 'NUMMERER registered; with 0 selected it explains what to select (in the console) and changes nothing';
      });

      await recordStep('APPLOAD (LISP)', 'Canvas selection > Run NUMMERER', 'Noun-first + correct texts + 1 Undo', async () => {
        let n = 0;
        await selectAt([[35 + 6, 60], [135 + 6, 60]]);
        n += 2;
        assert(/2 selected objects/.test((await page.locator('[data-testid="script-selection-info"]').textContent()) ?? ''), 'Console must show the selection');
        await page.locator('[data-testid="script-run-cmd-NUMMERER"]').click(); n++;
        await waitEntities(page, (d) => d.entities.filter((e) => e.type === 'text').length === 2);
        const texts = (await doc(page)).entities.filter((e) => e.type === 'text').map((e) => `${e.text}@${e.position.x},${e.position.y}`).sort();
        assert(texts.join(' ') === '1@32,72 2@132,72', `Wrong numbering: ${texts.join(' ')}`);
        assert(/NUMMERER: 2 holes numbered\./.test(await out(page)) && /NUMMERER finished: 2 new objects/.test(await out(page)), `Console output: ${await out(page)}`);
        await assertReadableOutput();
        const points = [[35, 75], [135, 75]];
        const pixels = await scenePixels(points, 'LISP label');
        await capture('APPLOAD');
        await undo();
        await waitEntities(page, (d) => d.entities.filter((e) => e.type === 'text').length === 0);
        await assertVisibleResult(points, pixels, 'LISP label');
        await page.keyboard.press('Control+y');
        await waitEntities(page, (d) => d.entities.filter((e) => e.type === 'text').length === 2);
        clicks.lispOnSelection = n + 4; // + tab, Load, pick file, Run (previous step)
        return 'Only the 2 selected holes numbered at (cx-3, cy+12); one Undo removes both';
      });

      await recordStep('APPLOAD (LISP)', 'Script Console', 'Actionable LISP error with line', async () => {
        await editor.fill('(setq a 1)\n(setq b 2)\n(princ "abc)\n');
        await run();
        await waitOut(page, /^Line 3:/);
        return 'Unterminated string reported on line 3';
      });

      await recordStep('Scripts & Macros', 'Script Console > Load… (other language)', 'Tab follows the file; each tab keeps its own result', async () => {
        await page.locator('[data-testid="script-file-input"]').setInputFiles({ name: 'cross.scr', mimeType: 'text/plain', buffer: Buffer.from('CIRCLE 0,0 1\n') });
        await page.waitForFunction(() => document.querySelector('[data-testid="script-lang-scr"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
        await waitOut(page, /Loaded "cross\.scr"/);
        await page.locator('[data-testid="script-lang-lisp"]').click();
        await waitOut(page, /^Line 3:/);
        assert(!/cross\.scr/.test(await out(page)), 'The .scr load message must not show under the LISP tab');
        return 'Loading a .scr from the LISP tab shows "Loaded" on the .scr tab; the LISP error is still there';
      });

      await recordStep('APPLOAD (LISP)', 'Script Console > layer picker', 'Outcome on the chosen layer', async () => {
        await page.locator('[data-testid="script-lang-scr"]').click();
        await editor.fill('-LAYER\nM\nHULLER\n\n');
        await run();
        await waitEntities(page, (d) => d.layers.some((l) => l.name === 'HULLER'));
        await page.locator('[data-testid="script-layer"]').selectOption('0');
        await page.locator('[data-testid="script-lang-lisp"]').click();
        await page.locator('[data-testid="script-layer"]').selectOption('HULLER');
        await editor.fill('(command "CIRCLE" \'(400 300) 5)\n');
        await run();
        await waitEntities(page, (d) => d.entities.some((e) => e.type === 'circle' && e.center.x === 400 && e.layer === 'HULLER'));
        await editor.fill('(entmake (list \'(0 . "TEXT") \'(10 400 312) \'(40 . 8) \'(1 . "Layer check")))');
        await run();
        await waitEntities(page, (d) => d.entities.some((e) => e.type === 'text' && e.text === 'Layer check' && e.layer === 'HULLER'));
        await page.locator('[data-testid="script-layer"]').selectOption('0');
        return 'CIRCLE and entmake TEXT land on the layer picked in the console';
      });

      // ── JSRUN ────────────────────────────────────────────────────────────────────────────────
      await recordStep('JSRUN (JavaScript)', 'Ribbon Tools > JS Macro', 'Ribbon + real JS + exact geometry revealed + 1 Undo', async () => {
        let n = 0;
        await canvasEsc();
        await clickRibbonTab(page, 'Tools'); n++;
        await clickRibbonTool(page, /^JS Macro$/); n++;
        await page.waitForFunction(() => document.querySelector('[data-testid="script-lang-js"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'JS Macro must not open Desk2D Studio');
        await editor.fill((`// ${'Long line '.repeat(20)}\n`).repeat(40));
        await editor.evaluate((node) => { node.scrollTop = 300; node.scrollLeft = 200; });
        await page.locator('[data-testid="script-file-input"]').setInputFiles({ name: 'cover.js', mimeType: 'text/javascript', buffer: Buffer.from(FIX.coverJs) });
        n += 2;
        await waitOut(page, /Loaded "cover\.js"/);
        await raf(page);
        assert(await editor.evaluate((node) => node.scrollTop === 0 && node.scrollLeft === 0 && node.selectionStart === 0), 'The loaded file must be shown from its first character');
        const before = (await doc(page)).entities.length;
        await run(); n++;
        await waitEntities(page, (d, b) => d.entities.length === b + 17, before, 12000);
        await waitOut(page, /Cover drawn with 15 holes\. \{"n":15\}/);
        const d = await doc(page);
        const rect = d.entities.find((e) => e.type === 'polyline' && e.closed && e.vertices.length === 4 && e.vertices[0].x === 360);
        assert(rect && rect.vertices.map((v) => `${v.x},${v.y}`).join(' ') === '360,0 560,0 560,120 360,120', 'Cover rectangle has wrong corners');
        const vents = d.entities.filter((e) => e.type === 'circle' && e.radius === 4 && e.center.x >= 400);
        assert(vents.length === 15 && vents.every((c) => (c.center.x - 400) % 30 === 0 && [30, 60, 90].includes(c.center.y)), 'Vent holes misplaced');
        assert(d.entities.some((e) => e.type === 'text' && e.text === 'COVER D-12 (15 holes)'), 'Title text missing');
        assert(/JavaScript finished: 17 new objects/.test(await out(page)), `Summary: ${await out(page)}`);
        await assertReadableOutput();
        const points = [[460, 120], [404, 30], [524, 90]];
        const pixels = await scenePixels(points, 'JavaScript cover');
        await capture('JSRUN');
        await undo();
        await waitEntities(page, (d2, b) => d2.entities.length === b, before);
        await assertVisibleResult(points, pixels, 'JavaScript cover');
        await page.keyboard.press('Control+y');
        await waitEntities(page, (d2, b) => d2.entities.length === b + 17, before);
        clicks.js = n;
        return `17 objects with exact geometry, revealed beside the console, in ${n} clicks; one Undo`;
      });

      await recordStep('JSRUN (JavaScript)', 'Script Console > Save…', 'Save the loaded file without changing it', async () => {
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('script-save').click()]);
        assert(download.suggestedFilename() === 'cover.js', 'JS file must keep its name and extension');
        assert(await readFile(await download.path(), 'utf8') === FIX.coverJs, 'The downloaded macro must match the editor');
        return 'Save… downloads the JavaScript source as cover.js';
      });

      await recordStep('JSRUN (JavaScript)', 'Script Console', 'Verb-first (no selection) → guidance, no undo step', async () => {
        await canvasEsc();
        await editor.fill(FIX.numberJs);
        const before = await doc(page);
        const undo0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        await run();
        await waitOut(page, /Select some circles first\.[\s\S]*JavaScript finished: no drawing changes/);
        const after = await doc(page);
        const undo1 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        assert(JSON.stringify(after.entities) === JSON.stringify(before.entities) && JSON.stringify(after.layers) === JSON.stringify(before.layers), 'A read-only macro must not change the drawing');
        assert(undo1 === undo0, `A read-only macro must not add an undo step (${undo0} → ${undo1})`);
        return 'Explains what to select; drawing untouched';
      });

      await recordStep('JSRUN (JavaScript)', 'Canvas selection > Run', 'Noun-first: getSelection() + move/delete summary', async () => {
        await selectAt([[85 + 6, 60], [185 + 6, 60], [285 + 6, 60]]);
        const texts0 = (await doc(page)).entities.filter((e) => e.type === 'text').length;
        await run();
        await waitEntities(page, (d, t) => d.entities.filter((e) => e.type === 'text').length === t + 3, texts0);
        await editor.fill('const s = cad.getSelection();\ncad.move(s.map((e) => e.id), 0, -200);\ncad.deleteEntities(s[0].id);\ncad.log(cad.getEntities({ selected: true }).length, cad.getSelection()[0].cy);\n');
        await run();
        await waitOut(page, /2 -140[\s\S]*JavaScript finished: 2 changed, 1 deleted/);
        await undo();
        await waitEntities(page, (d) => d.entities.filter((e) => e.type === 'circle' && e.center.y === 60 && e.center.x <= 285).length === 6);
        return 'Macro works on the 3 selected holes; read model follows its own move/delete; summary counts changes and deletes';
      });

      await recordStep('JSRUN (JavaScript)', 'Script Console', 'Actionable errors with line numbers', async () => {
        await editor.fill('cad.addLine(0, 0, 10, 0);\nconst a = ;\n');
        await run();
        await waitOut(page, /Line 2/);
        await editor.fill('cad.addLine(0, 0, 10, 0);\n\ncad.addCircle(0, 0, "abc");\n');
        await run();
        await waitOut(page, /Line 3: TypeError: radius must be a finite number/);
        const caret = await editor.evaluate((ta) => ta.value.slice(0, ta.selectionStart).split('\n').length);
        assert(caret === 3, `Cursor must jump to error line 3, got ${caret}`);
        await editor.fill('cad.setColor("rgb(1,2,3)");\n');
        await run();
        await waitOut(page, /Line 1: TypeError: setColor: use "#rrggbb"/);
        return 'Syntax, runtime and API errors point at the line with a fix hint';
      });

      await recordStep('JSRUN (JavaScript)', 'Script Console', 'Sandbox boundary: opaque origin + no network/import/eval/storage', async () => {
        const appScript = await page.evaluate(() => document.querySelector('script[type="module"][src]')?.src ?? '');
        assert(appScript, 'App module script not found');
        const probe = [
          'const r = {};',
          'r.origin = /blob:null\\//.test(String(new Error().stack)) ? "opaque" : "APP-ORIGIN";',
          'for (const n of ["fetch","XMLHttpRequest","WebSocket","indexedDB","caches","importScripts","localStorage","document","window","postMessage","navigator"]) if (typeof globalThis[n] !== "undefined") r[n] = typeof globalThis[n];',
          `try { await import(${JSON.stringify(appScript + '?leak-same')}); r.same = "LOADED"; } catch (e) { r.same = "blocked"; }`,
          'try { await import("https://example.com/leak.js"); r.cross = "LOADED"; } catch (e) { r.cross = "blocked"; }',
          'try { (function () {}).constructor("return 1")(); r.eval = "ALLOWED"; } catch (e) { r.eval = "blocked"; }',
          'cad.log("PROBE " + JSON.stringify(r));',
        ].join('\n');
        await editor.fill(probe);
        await run();
        await waitOut(page, /PROBE \{/, 12000);
        const res = JSON.parse(/PROBE (\{.*?\})/.exec(await out(page))[1]);
        assert(JSON.stringify(res) === JSON.stringify({ origin: 'opaque', same: 'blocked', cross: 'blocked', eval: 'blocked' }), `Sandbox boundary broken: ${JSON.stringify(res)}`);
        // Breaking out of the wrapper and hoisting a fake built-in (council R1/R2 finding) must not give more
        // power: the prelude never calls it before stripping, so the run is just an empty macro; the drawing
        // stays unchanged and nothing reaches the network.
        const before = await doc(page);
        await editor.fill('});\nfunction Set() { return { has() { return true; } }; }\nfunction Map() { return {}; }\n(function () {\n');
        await run();
        await waitOut(page, /JavaScript finished|Line \d+|Error|could not isolate|Macro/);
        assert(/JavaScript finished: no drawing changes|Line \d+|Error|could not isolate/.test(await out(page)), `Breakout attempt gave an unexpected result: ${await out(page)}`);
        const after = await doc(page);
        assert(after.entities.length === before.entities.length && after.layers.length === before.layers.length, 'Breakout attempt changed the drawing');
        await page.waitForTimeout(300);
        assert(leakTraffic.responses.length === 0, `Sandbox reached the network: ${leakTraffic.responses.join(', ')}`);
        const notCsp = leakTraffic.failures.filter((f) => !/BLOCKED_BY_CSP|csp/i.test(f));
        assert(notCsp.length === 0, `Sandbox requests failed for a reason other than CSP: ${notCsp.join(', ')}`);
        return 'Opaque origin; same-origin, cross-origin and frame-script import(), eval and all storage/network globals blocked; breakout refused; 0 requests';
      });

      await recordStep('JSRUN (JavaScript)', 'Script Console', 'Run with the browser offline', async () => {
        await context.setOffline(true);
        try {
          await editor.fill('cad.log("Offline macro ran");');
          await run();
          await waitOut(page, /Offline macro ran[\s\S]*JavaScript finished: no drawing changes/);
        } finally {
          await context.setOffline(false);
        }
        return 'The bundled bootstrap starts an isolated worker without requesting a script';
      });

      await recordStep('JSRUN (JavaScript)', 'Script Console', 'Esc cancels a runaway macro; 20 runs in a row', async () => {
        await editor.fill('while (true) {}\n');
        await run(); // mouse click: the Run button is disabled while busy, so focus is not in the editor
        await page.waitForSelector('[data-testid="script-console"] .btn-secondary', { timeout: 3000 });
        await page.keyboard.press('Escape');
        await waitOut(page, /Macro cancelled/);
        assert((await page.locator('[data-testid="script-console"]').count()) === 1, 'First Esc cancels the macro, it does not close the console');
        assert((await page.locator('iframe[data-desk2d-macro-sandbox]').count()) === 0, 'Sandbox frame must be destroyed after cancel');
        await editor.fill('cad.log(cad.getInfo().entityCount);\n');
        for (let i = 0; i < 20; i++) {
          await run();
          await waitOut(page, /JavaScript finished/);
        }
        assert((await page.locator('iframe[data-desk2d-macro-sandbox]').count()) === 0, 'Sandbox frames leaked');
        return 'Esc (after a mouse click on Run) stops an endless loop at once; 20 consecutive runs without leaks';
      });

      await recordStep('JSRUN (JavaScript)', 'Command line JSRUN + Esc', 'Opens JS tab without Studio; Esc closes console, code kept', async () => {
        await page.locator('[data-testid="script-lang-lisp"]').click();
        await submitCli(page, 'JSRUN');
        await page.waitForFunction(() => document.querySelector('[data-testid="script-lang-js"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'JSRUN must not open Desk2D Studio');
        await editor.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="script-console"]'), null, { timeout: 3000 });
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^JS Macro$/);
        await page.waitForSelector('[data-testid="script-console"]', { timeout: 3000 });
        assert((await editor.inputValue()).includes('cad.getInfo'), 'Code must survive closing the console');
        return 'JSRUN → JS tab; Esc closes; code kept';
      });

      // ── gns-scripts-01: file encodings, typed = scripted, runaway LISP ──────────────────────
      await recordStep('Scripts & Macros', 'Script Console > Load… (ANSI, UTF-8 BOM, UTF-16)', 'Danish letters survive the usual file encodings', async () => {
        await page.locator('[data-testid="script-lang-scr"]').click();
        const words = 'Rør Ø12 æøå ÆØÅ';
        const text = `; plade med huller, æøå\r\nTEXT 100,-60 5 0 "${words}"\r\n`;
        const files = [
          ['ansi.scr', Buffer.from(text, 'latin1')], // Windows-1252, as older editors save it
          ['utf8bom.scr', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])],
          ['utf16.scr', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])], // Notepad "Unicode"
        ];
        for (const [name, buffer] of files) {
          await page.locator('[data-testid="script-file-input"]').setInputFiles({ name, mimeType: 'text/plain', buffer });
          await waitOut(page, new RegExp(`Loaded "${name.replace('.', '\\.')}"`));
          const code = await editor.inputValue();
          assert(code.includes(words) && !code.includes('\ufffd') && !code.startsWith('\ufeff'), `${name} was read wrongly: ${JSON.stringify(code.slice(0, 60))}`);
        }
        const before = (await doc(page)).entities.length;
        await run();
        const d = await waitEntities(page, (dd, b) => dd.entities.length === b + 1, before);
        assert(d.entities.at(-1).type === 'text' && d.entities.at(-1).text === words, `Text drawn as ${JSON.stringify(d.entities.at(-1).text)}`);
        await undo();
        await waitEntities(page, (dd, b) => dd.entities.length === b, before);
        return `ANSI, UTF-8 with BOM and UTF-16 files all load as "${words}"; the text is drawn with the same letters`;
      });

      await recordStep('SCRIPT (.scr)', 'Command line vs Script Console', 'Same objects as typed by hand (UCS, OSNAP on and off, layer and colour)', async () => {
        await canvasEsc();
        const strip = (e) => { const { id, ...rest } = e; return JSON.stringify(rest); };
        const ids0 = new Set((await doc(page)).entities.map((e) => e.id));
        const typed = ['-LAYER', 'M', 'RØR', 'C', '1', 'RØR', '', 'UCS', '200,-120', '', 'LINE', '0,0', '30,0', '30,20', '', 'CIRCLE', '0,0', '5', 'UCS', 'W'];
        for (const t of typed) {
          await submitCli(page, t);
          await raf(page);
        }
        const dTyped = await waitEntities(page, (d) => d.entities.filter((e) => !ids0.has(e.id)).length === 3);
        assert(dTyped.settings.osnapEnabled === true, 'OSNAP must be on for the first comparison');
        const byHand = dTyped.entities.filter((e) => !ids0.has(e.id));
        assert(byHand.every((e) => e.layer === 'RØR'), 'Typed objects must be on RØR');
        assert(byHand[0].p1.x === 200 && byHand[0].p1.y === -120 && byHand[2].type === 'circle' && byHand[2].center.x === 200, `UCS not applied by hand: ${strip(byHand[0])}`);
        const scr = '-LAYER M RØR C 1 RØR\n\nUCS 200,-120\n\nLINE 0,0 30,0 30,20\n\nCIRCLE 0,0 5\nUCS W\n';
        await page.locator('[data-testid="script-lang-scr"]').click();
        await page.locator('[data-testid="script-layer"]').selectOption('0');
        await editor.fill(scr);
        const scripted = async (label) => {
          const known = new Set((await doc(page)).entities.map((e) => e.id));
          await run();
          const d = await waitEntities(page, (dd) => dd.entities.filter((e) => !known.has(e.id)).length === 3);
          const made = d.entities.filter((e) => !known.has(e.id));
          assert(made.map(strip).join('\n') === byHand.map(strip).join('\n'), `${label}: script objects differ from the typed ones:\n${made.map(strip).join('\n')}\nvs\n${byHand.map(strip).join('\n')}`);
          assert(!d.ucs || (d.ucs.origin.x === 0 && d.ucs.origin.y === 0 && !d.ucs.rotation), `${label}: UCS W must reset the UCS`);
          const layer = d.layers.find((l) => l.name === 'RØR');
          assert(layer && layer.color === dTyped.layers.find((l) => l.name === 'RØR').color, `${label}: layer colour differs`);
          return d;
        };
        await scripted('OSNAP on');
        await canvasEsc();
        await submitCli(page, 'OSNAP');
        const off = await waitEntities(page, (d) => d.settings.osnapEnabled === false);
        assert(off.settings.osnapEnabled === false, 'OSNAP did not turn off');
        const undo0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        await scripted('OSNAP off');
        const undo1 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        assert(undo1 === undo0 + 1, `The whole script must be one undo step (${undo0} → ${undo1})`);
        await canvasEsc();
        await submitCli(page, 'OSNAP');
        await waitEntities(page, (d) => d.settings.osnapEnabled === true);
        const n = (await doc(page)).entities.length;
        await undo();
        await waitEntities(page, (d, want) => d.entities.length === want - 3, n);
        return 'LINE + CIRCLE in a moved UCS on layer RØR (red): identical objects typed and scripted, with OSNAP on and off; one Ctrl+Z removes one script run';
      });

      await recordStep('APPLOAD (LISP)', 'Script Console', 'Endless drawing loop stops after 10 s, nothing changed, app keeps working', async () => {
        await page.locator('[data-testid="script-lang-lisp"]').click();
        // Few LISP steps per object, so the drawing grows until the clock (not the step count) stops the loop.
        await editor.fill('(setq n 0)\n(while T (entmake \'((0 . "LINE") (10 0.0 0.0) (11 1.0 1.0))))\n');
        const before = await doc(page);
        const undo0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        const t0 = Date.now();
        await run();
        await waitOut(page, /Line 2: Time limit \(10 s\) exceeded/, 90000);
        const secs = (Date.now() - t0) / 1000;
        assert(secs < 30, `The loop must stop at the time limit, took ${secs.toFixed(1)} s`);
        const after = await doc(page);
        const undo1 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        assert(after.entities.length === before.entities.length && undo1 === undo0, 'A stopped LISP run must leave the drawing and Undo as they were');
        await canvasEsc();
        await submitCli(page, 'CIRCLE');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CIRCLE', null, { timeout: 3000 });
        await canvasEsc();
        await editor.fill('(command "CIRCLE" \'(0 0) 5)\n(getenv "PATH")\n');
        await run();
        await waitOut(page, /Line 2: no function definition: GETENV[\s\S]*Nothing in the drawing was changed\./);
        assert((await doc(page)).entities.length === before.entities.length, 'A LISP error must not keep the half-finished result');
        return `Stopped after ${secs.toFixed(1)} s with "Time limit (10 s)", 0 objects added, Undo unchanged, command line answers at once; an unknown function is named on its line`;
      });

      // ── ALIASEDIT ────────────────────────────────────────────────────────────────────────────
      await recordStep('ALIASEDIT', 'Ribbon Tools > Aliases', 'Validation + suggestion + override guard', async () => {
        let n = 0;
        await canvasEsc();
        await clickRibbonTab(page, 'Tools'); n++;
        await clickRibbonTool(page, /^Aliases$/); n++;
        await page.waitForSelector('[data-testid="alias-input"]', { timeout: 3000 });
        assert(await page.getByTestId('alias-target').inputValue() === '', 'Alias target must start empty');
        assert(await page.locator('#alias-command-list option[value="CIRCLE"]').count() === 1, 'Alias command list must offer built-in commands');
        assert(await page.locator('#alias-command-list option[value="C:NUMMERER"]').count() === 1, 'Alias command list must offer loaded LISP commands');
        await page.locator('[data-testid="alias-input"]').fill('HUL'); n++;
        await page.locator('[data-testid="alias-target"]').fill('CIRCEL'); n++;
        await page.locator('[data-testid="alias-bind"]').click(); n++;
        await page.waitForSelector('[data-testid="alias-error"]', { timeout: 2000 });
        assert(/did you mean CIRCLE/i.test((await page.locator('[data-testid="alias-error"]').textContent()) ?? ''), 'Unknown target must be rejected with a suggestion');
        await page.locator('[data-testid="alias-error"] button', { hasText: 'Use CIRCLE' }).click(); n++;
        await page.locator('[data-testid="alias-bind"]').click(); n++;
        clicks.aliasWithTypo = n;
        await page.getByTestId('alias-input').fill('TESTLONG');
        await page.getByTestId('alias-target').fill('A'.repeat(70));
        await page.getByTestId('alias-bind').click();
        const longTargetError = page.getByTestId('alias-error');
        await longTargetError.waitFor({ timeout: 2000 });
        assert(await longTargetError.evaluate((message) => message.scrollWidth <= message.clientWidth),
          'Long shortcut errors must wrap within the dialog');
        await page.locator('[data-testid="alias-input"]').fill('L');
        assert(/already runs LINE/.test((await page.locator('[data-testid="alias-live-warning"]').textContent()) ?? ''), 'Built-in L must be flagged while typing');
        await page.locator('[data-testid="alias-target"]').fill('CIRCLE');
        await page.locator('[data-testid="alias-bind"]').click();
        await page.waitForSelector('[data-testid="alias-override-confirm"]', { timeout: 2000 });
        await page.locator('[data-testid="alias-override-confirm"] button', { hasText: 'Cancel' }).click();
        await page.locator('[data-testid="alias-input"]').fill('NR');
        await page.locator('[data-testid="alias-target"]').fill('NUMMERER');
        await page.locator('[data-testid="alias-bind"]').click();
        await page.waitForFunction(() => /type NR/.test(document.querySelector('.modal-card')?.textContent ?? ''), null, { timeout: 2000 });
        return `Typo rejected with 1-click fix (${n} clicks), built-in override needs confirmation, alias to a LISP command accepted`;
      });

      await recordStep('ALIASEDIT', 'Import .pgp', 'Import never silently overrides built-ins', async () => {
        await page.locator('.modal-card summary', { hasText: 'Built-in shortcuts' }).click();
        const searchMatchesTheme = await page.locator('.modal-card input[type="search"]').evaluate((filter) => {
          const alias = filter.closest('.modal-card').querySelector('[data-testid="alias-input"]');
          return getComputedStyle(filter).backgroundColor === getComputedStyle(alias).backgroundColor;
        });
        assert(searchMatchesTheme, 'Built-in shortcut filter must use the same theme as other alias fields');
        await page.locator('.modal-card summary', { hasText: 'Built-in shortcuts' }).click();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.modal-card button', { hasText: 'Import .pgp…' }).click()]);
        await chooser.setFiles({ name: 'acad.pgp', mimeType: 'text/plain', buffer: Buffer.from('; test\nL, *CIRCLE\nRR, *RECTANG\nC, *CIRCLE\nZZ, *NOPE\n') });
        await page.waitForSelector('[data-testid="alias-import-confirm"]', { timeout: 3000 });
        assert(/L \(LINE → CIRCLE\)/.test((await page.locator('[data-testid="alias-import-confirm"]').textContent()) ?? ''), 'Confirmation must name the overridden shortcut');
        await page.locator('[data-testid="alias-import-skip"]').click();
        await page.waitForFunction(() => /Imported 1 shortcut\(s\) from acad\.pgp/.test(document.querySelector('.modal-card')?.textContent ?? ''), null, { timeout: 2000 });
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export .pgp…' }).click()]);
        const pgp = await readFile(await download.path(), 'utf8');
        assert(/HUL,\s*\*CIRCLE/.test(pgp) && /RR,\s*\*RECTANG/.test(pgp), 'Export must include both user shortcuts');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'L→CIRCLE asked for confirmation and was kept as LINE; RR imported; C (same) and ZZ (unknown) skipped';
      });

      await recordStep('ALIASEDIT', 'Command line', 'Aliases work: HUL, L, RR, NR on a preselection', async () => {
        const before = (await doc(page)).entities.length;
        await submitCli(page, 'HUL');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CIRCLE', null, { timeout: 3000 });
        const center = await worldToPagePoint(page, 85, 100);
        const edge = await worldToPagePoint(page, 85, 110);
        await page.mouse.click(center.x, center.y);
        await page.mouse.click(edge.x, edge.y);
        const drawn = await waitEntities(page, (d, n) => d.entities.length === n + 1, before);
        const hole = drawn.entities.at(-1);
        assert(hole.type === 'circle' && Math.hypot(hole.center.x - 85, hole.center.y - 100) <= 3 && Math.abs(hole.radius - 10) <= 2, 'HUL must draw a circle at the clicked center and radius');
        const points = [[hole.center.x, hole.center.y + hole.radius]];
        await page.mouse.move(1, 1);
        const pixels = await scenePixels(points, 'Circle drawn by HUL');
        await capture('ALIASEDIT');
        await undo();
        await waitEntities(page, (d, n) => d.entities.length === n, before);
        await assertVisibleResult(points, pixels, 'Circle drawn by HUL');
        await canvasEsc();
        await submitCli(page, 'L');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'LINE', null, { timeout: 3000 });
        await canvasEsc();
        await submitCli(page, 'RR');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'RECTANG', null, { timeout: 3000 });
        await canvasEsc();
        const texts0 = (await doc(page)).entities.filter((e) => e.type === 'text').length;
        await selectAt([[235 + 6, 60]]);
        await submitCli(page, 'NR');
        await waitEntities(page, (d, t) => d.entities.filter((e) => e.type === 'text').length === t + 1, texts0);
        return 'HUL→CIRCLE, L still LINE, RR→RECTANG, NR runs NUMMERER on the selection';
      });

      await recordStep('APPLOAD (LISP)', 'Load in every drawing', 'Startup suite survives a new drawing', async () => {
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^LISP$/);
        await page.waitForSelector('[data-testid="script-console"]', { timeout: 3000 });
        const name = `${'number'.repeat(22)}.lsp`;
        const panel = page.getByTestId('script-console');
        await page.getByTestId('script-file-input').setInputFiles({
          name, mimeType: 'text/plain', buffer: Buffer.from(FIX.numberLsp),
        });
        await run();
        const startup = panel.getByTestId('script-startup-toggle');
        const status = panel.locator('.script-startup-status');
        const startupList = panel.getByText('Loaded in every drawing (1)', { exact: true });
        await startup.check();
        await startupList.click();
        assert((await status.innerText()).includes(`"${name}" now loads in every drawing`), 'Startup status must confirm the complete filename');
        assert(await status.evaluate((message) => message.scrollWidth <= message.clientWidth), 'Long startup filenames must wrap in the confirmation');
        await panel.getByRole('button', { name: `Stop loading ${name}` }).click();
        assert(!(await startup.isChecked()) && !(await startupList.isVisible()), 'Removing a startup file must clear the checkbox and list');
        assert((await status.innerText()).includes(`"${name}" removed from startup`), 'Removing from the list must replace the old confirmation');
        assert(await status.evaluate((message) => message.scrollWidth <= message.clientWidth), 'Long startup filenames must wrap in the removal status');
        await capture('APPLOAD-startup-removed');
        await startup.check();
        await startBlankViaRibbon(page);
        await submitCli(page, 'NUMMERER');
        await page.waitForFunction(() => /Select some circles first, then run NUMMERER/.test(document.body.textContent ?? ''), null, { timeout: 4000 });
        await submitCli(page, 'HUL');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CIRCLE', null, { timeout: 3000 });
        await canvasEsc();
        return 'NUMMERER and the HUL user alias are available in a brand-new drawing';
      });

      await recordStep('Scripts & Macros', 'F1 Help', 'Syntax, examples and the JSRUN API are discoverable', async () => {
        await page.keyboard.press('F1');
        await page.locator('.help-search').fill('JSRUN');
        // Help answers with the JSRUN button first; the guides that match are folded underneath.
        const guides = page.locator('details.help-fold').filter({ has: page.locator('summary', { hasText: /^Guides \(/ }) });
        if (!(await guides.evaluate((d) => d.open))) await guides.locator('summary').click();
        await page.getByText('JavaScript macros (JSRUN): the cad API', { exact: true }).click();
        const help = await page.locator('.modal-card').innerText();
        assert(help.includes('cad.getSelection()') && help.includes('Example – number the selected holes'), 'F1 Help must show the JavaScript API and a usable example');
        await page.keyboard.press('Escape');
        return 'F1 → JSRUN → API, syntax and selection example';
      });

      await recordStep('APPLOAD (LISP)', 'Command line with Preview off', 'Opens directly, startup available, Direct Help opens the LISP guide', async () => {
        // Standard tool (core-find-scripts-01): typed with Preview off, APPLOAD opens the console with no Preview notice.
        const { page: corePage, context: coreContext } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
        try {
          await submitCli(corePage, 'APPLOAD');
          const consolePanel = corePage.getByTestId('script-console');
          await consolePanel.waitFor({ timeout: 3000 });
          assert((await corePage.getByTestId('preview-gate-enable-btn').count()) === 0, 'APPLOAD with Preview off must not ask to turn on Preview');
          await consolePanel.getByTestId('script-editor').fill(FIX.numberLsp);
          await consolePanel.getByTestId('script-run').click();
          const startup = consolePanel.getByTestId('script-startup-toggle');
          await startup.waitFor({ timeout: 3000 });
          assert(!(await startup.isDisabled()), 'Startup must be available with Preview off');
          assert(!/enable Preview features in Settings first/i.test(await startup.locator('..').innerText()), 'Startup must not ask for Preview');
          await consolePanel.getByRole('button', { name: 'Help' }).click();
          const help = corePage.locator('.modal-card');
          await help.getByText('CAD LISP (.lsp): syntax and examples', { exact: true }).waitFor({ timeout: 3000 });
          assert((await help.innerText()).includes('New command: (defun c:HULLER'), 'Direct Help must open the LISP guide');
          return 'APPLOAD opens the console with Preview off; startup is available and direct Help opens the LISP guide';
        } finally {
          await coreContext.close();
        }
      });

      await recordStep('Scripts & Macros', 'File › Open with Preview off', 'An opened file never runs code by itself', async () => {
        // Now that everyone has scripts, a file from someone else must not run anything: not a DXF whose texts hold
        // LISP or JavaScript, and not a .lsp, .scr or .js passed to Open. Synthetic files, written here.
        const { page: corePage, context: coreContext } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
        try {
          const cdoc = async () => JSON.parse(await corePage.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
          const state = () => corePage.evaluate(() => ({
            startup: localStorage.getItem('desk2d_lisp_startup_suite_v1'),
            frames: document.querySelectorAll('iframe').length,
            console: document.querySelectorAll('[data-testid="script-console"]').length,
          }));
          const before = await state();
          const text = (y, value) => ['0', 'TEXT', '8', '0', '10', '0', '20', String(y), '30', '0', '40', '5', '1', value];
          const dxf = ['0', 'SECTION', '2', 'ENTITIES',
            ...text(0, '(command "CIRCLE" \'(0 0) 5)'),
            ...text(10, 'cad.addCircle(0, 0, 5);'),
            ...text(20, 'CIRCLE 0,0 5'),
            '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
          const input = corePage.locator('[data-testid="file-open-input"]');
          await input.setInputFiles({ name: 'Code-in-texts.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
          await corePage.waitForFunction(
            () => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.filter((e) => e.type === 'text').length === 3,
            null,
            { timeout: 8000 },
          );
          const opened = await cdoc();
          const ids = opened.entities.map((e) => e.id).sort().join(',');
          for (const [name, body] of [
            ['Circle.lsp', '(command "CIRCLE" \'(0 0) 5)\n'],
            ['Circle.scr', 'CIRCLE 0,0 5\n'],
            ['Circle.js', 'cad.addCircle(0, 0, 5);\n'],
          ]) {
            await input.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
            await corePage.waitForTimeout(600);
          }
          await corePage.waitForTimeout(400);
          const after = await cdoc();
          const now = await state();
          assert(after.entities.every((e) => e.type !== 'circle'), 'No file may draw a circle by itself');
          assert(after.entities.map((e) => e.id).sort().join(',') === ids, 'The .lsp, .scr and .js files must not change the open drawing');
          assert(now.console === 0, 'Opening files must never open the Script Console');
          assert(now.frames === before.frames, `Opening files must never start the JavaScript sandbox (iframes ${before.frames} → ${now.frames})`);
          assert(now.startup === before.startup, 'Opening files must never add anything to "Load in every drawing"');
          return 'DXF texts with LISP/JS/.scr code stay text; .lsp, .scr and .js through Open run nothing, open no console or sandbox and leave startup empty';
        } finally {
          await coreContext.close();
        }
      });

      await recordStep('Scripts & Macros', 'All commands', 'Canvas placement (README point 4)', async () => {
        // Scripts place geometry at the coordinates written in the code (that is their purpose); there is no
        // interactive placement to ghost. The equivalent guarantee — the result is revealed and never covered —
        // is asserted in the SCRIPT and JSRUN steps above.
        return 'n/a by design: code-driven coordinates; result reveal asserted instead';
      });

      await guards.collectCspViolations();
      const appViolations = guards.telemetry.cspViolations.filter((v) => !/^blob:|^about:|example\.com|leak/.test(String(v.blockedURI || '')) && v.effectiveDirective !== 'script-src');
      assert(appViolations.length === 0, `Unexpected CSP violations in the app: ${JSON.stringify(appViolations).slice(0, 400)}`);
      const consoleErrors = guards.telemetry.consoleErrors.filter((m) => !/Content Security Policy|leak|example\.com|dynamically imported module|Failed to load resource/i.test(m));
      assert(guards.telemetry.pageErrors.length === 0 && consoleErrors.length === 0, `Console/page errors: ${[...guards.telemetry.pageErrors, ...consoleErrors].join(' | ').slice(0, 600)}`);
      console.log(`    8.G[automation_scripting] clicks: ${JSON.stringify(clicks)}`);
      return clicks;
    } finally {
      await context.close();
    }
  },
};
