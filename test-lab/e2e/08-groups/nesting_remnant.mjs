// Suite 08 · 8.G[nesting_remnant] — Preview group: nest parts inside a leftover plate (AGENTS.md §7).
// Real mouse-first workflows on a synthetic L-shaped remnant with a round cut-out:
//   verb-first (Ribbon → click the outline) and noun-first (window selection → Ribbon),
//   parts land inside the outline, outside the notch and clear of the cut-out, one Ctrl+Z undoes the whole nest,
//   an open outline is explained with a 1-click "Close Outline" fix, Esc during a pick returns to the Studio,
//   and with Preview OFF the Core NEST Studio shows no remnant switch at all.

import { readFile } from 'node:fs/promises';

const PROMPT = '[data-testid="cli-prompt"]';

// Synthetic fixture (mm): L-shaped remnant 300 × 200 with a 160 × 80 notch top-right and a Ø40 hole at (60, 60).
const REMNANT = ['0,0', '300,0', '300,120', '140,120', '140,200', '0,200'];
const HOLE = { x: 60, y: 60, r: 20 };
const MARGIN_TOL = 1e-6;

async function waitNoCommand(page, timeout = 4000) {
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout });
}

async function waitPrompt(page, re, timeout = 4000) {
  try {
    await page.waitForFunction(
      (src) => new RegExp(src, 'i').test(document.querySelector('[data-testid="cli-prompt"]')?.textContent || ''),
      re.source,
      { timeout },
    );
  } catch {
    const prompt = (await page.locator(PROMPT).count()) > 0 ? await page.locator(PROMPT).innerText() : '';
    const s = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    throw new Error(`prompt ${re} not shown; prompt="${prompt.trim()}", logs=${s.lastLogs.slice(-2).join(' | ')}`);
  }
}

function vertsBox(vs) {
  const xs = vs.map((v) => v.x);
  const ys = vs.map((v) => v.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

export default {
  id: 'nesting_remnant',
  title: 'Remnant Nesting: nest inside an L-shaped leftover plate with a cut-out (verb/noun-first, open-outline fix, Esc, Undo, Core unchanged)',
  commands: ['NESTREMNANT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();

    const cli = async (...steps) => {
      for (const s of steps) await submitCli(page, s);
      await waitNoCommand(page).catch(() => {});
      await waitRaf(page);
    };
    const rect = (x1, y1, x2, y2) => cli('RECTANG', `${x1},${y1}`, `${x2},${y2}`);
    const zoomExtents = () => cli('ZOOM', 'E');
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const selectionCount = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
    const clearSelection = async () => {
      for (let i = 0; i < 3 && (await selectionCount()) > 0; i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
      }
    };
    const studioOpen = async () => (await page.getByTestId('nest-apply-btn').count()) > 0;
    const waitStudio = () => page.getByTestId('nest-apply-btn').waitFor({ state: 'visible', timeout: 5000 });
    const closeStudio = async () => {
      for (let i = 0; i < 3 && (await studioOpen()); i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        if ((await page.getByTestId('nest-discard-close-btn').count()) > 0) await page.getByTestId('nest-discard-close-btn').click();
      }
      assert(!(await studioOpen()), 'Nesting Studio did not close with Esc');
    };
    const openRemnantTool = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Nest on Remnant$/i);
    };
    const waitRemnantStatus = async () => {
      await page.waitForFunction(
        () => /on the remnant/i.test(document.querySelector('[data-testid="nest-status"]')?.textContent || ''),
        null,
        { timeout: 15000 },
      ).catch(async () => {
        throw new Error(`remnant preview status not shown: "${(await page.getByTestId('nest-status').innerText().catch(() => '')).slice(0, 200)}"`);
      });
    };

    try {
      await startBlankViaRibbon(page);
      await cli('PLINE', ...REMNANT, 'C');
      await cli('CIRCLE', `${HOLE.x},${HOLE.y}`, String(HOLE.r));
      for (let i = 0; i < 5; i++) await rect(400 + i * 60, 0, 440 + i * 60, 30);
      await zoomExtents();
      const base = await getActiveDoc(page);
      assert(base.entities.length === 7, `fixture should hold 7 entities, got ${base.entities.length}`);
      const remnantId = base.entities.find((e) => e.type === 'polyline' && e.vertices?.length === 6)?.id;
      assert(remnantId, 'fixture remnant polyline not found');

      // 1. Verb-first: Ribbon button with 0 selection asks for the outline, a click on the edge opens the Studio on it.
      await recordStep('Remnant Nesting', 'Ribbon > Output > Nest on Remnant', 'Verb-First (0 selection)', async () => {
        await clearSelection();
        await openRemnantTool();
        await waitPrompt(page, /Click the outline of the remnant/);
        assert(!(await studioOpen()), 'verb-first must ask for the outline on the canvas, not open a modal first');
        await clickWorld(150, 0);
        await waitStudio();
        await inspectOpenModalForDeadEnd(page, 'Nest on Remnant (verb-first)');
        const info = await page.getByTestId('nest-remnant-info').innerText();
        assert(/300(\.0+)?\s*×\s*200(\.0+)?/.test(info) && /1 cut-out/i.test(info), `remnant info should show 300 × 200 with 1 cut-out, got "${info}"`);
        assert((await page.getByTestId('nest-source-remnant').getAttribute('aria-pressed')) === 'true', 'Nest on: Remnant must be active');
        const rows = await page.getByTestId('nest-part-row').count();
        assert(rows === 5, `the 5 loose rectangles are the parts (remnant and its cut-out excluded), got ${rows} rows`);
        await waitRemnantStatus();
        assert((await page.getByTestId('nest-remnant-outline').count()) > 0, 'the preview must draw the remnant outline');
        return 'Ribbon → prompt → edge click → Studio on a 300 × 200 remnant, 1 cut-out kept free, 5 parts';
      });

      // 2. Visible outcome: Apply places every part inside the L, outside the notch, clear of the hole; Studio closes.
      let afterApply;
      await recordStep('Remnant Nesting', 'Nesting Studio > Apply to Drawing', 'Commit + visible outcome', async () => {
        const status = await page.getByTestId('nest-status').innerText();
        assert(/5 part\(s\) on the remnant/i.test(status) && /of the remnant used/i.test(status), `status should report 5 parts and remnant use, got "${status}"`);
        await page.getByTestId('nest-apply-btn').click();
        await page.getByTestId('nest-apply-btn').waitFor({ state: 'detached', timeout: 5000 });
        await waitRaf(page);
        afterApply = await getActiveDoc(page);
        const newEnts = afterApply.entities.filter((e) => !base.entities.some((b) => b.id === e.id));
        const added = newEnts.filter((e) => e.type !== 'text');
        const labels = newEnts.filter((e) => e.type === 'text');
        assert(added.length === 5, `Apply should add 5 nested parts, added ${added.length} (${newEnts.map((e) => e.type).join(',')})`);
        assert(labels.length === 1 && /REMNANT — 5 parts/.test(labels[0].text) && labels[0].position.y > 200, `one remnant label above the outline expected, got ${JSON.stringify(labels.map((l) => [l.text, l.position]))}`);
        for (const e of added) {
          assert(e.type === 'polyline' && Array.isArray(e.vertices), `nested part should be a polyline, got ${e.type}`);
          const b = vertsBox(e.vertices);
          assert(b.minX >= -MARGIN_TOL && b.minY >= -MARGIN_TOL && b.maxX <= 300 + MARGIN_TOL && b.maxY <= 200 + MARGIN_TOL, `part outside the remnant: ${JSON.stringify(b)}`);
          assert(!(b.maxX > 140 + MARGIN_TOL && b.maxY > 120 + MARGIN_TOL), `part overlaps the notch: ${JSON.stringify(b)}`);
          const cx = Math.max(b.minX, Math.min(HOLE.x, b.maxX));
          const cy = Math.max(b.minY, Math.min(HOLE.y, b.maxY));
          assert(Math.hypot(cx - HOLE.x, cy - HOLE.y) >= HOLE.r - MARGIN_TOL, `part overlaps the cut-out: ${JSON.stringify(b)}`);
        }
        for (const id of base.entities.map((e) => e.id)) assert(afterApply.entities.some((e) => e.id === id), 'originals must stay');
        const logs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join(' '));
        assert(/NEST \(remnant\): Packed 5 part\(s\) on the remnant/i.test(logs), `apply log missing: ${logs.slice(-240)}`);
        return '5 parts inside the L, outside the notch and the Ø40 cut-out; originals kept; Studio closed';
      });

      // 3. Undo: one Ctrl+Z removes the whole nest.
      await recordStep('Remnant Nesting', 'Ctrl+Z', 'Undo', async () => {
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await page.waitForFunction((n) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === n, base.entities.length, { timeout: 4000 });
        return `one Undo: ${afterApply.entities.length} → ${base.entities.length} entities`;
      });

      // 4. Noun-first: window-select the remnant, its cut-out and two parts, then the Ribbon opens the Studio directly.
      await recordStep('Remnant Nesting', 'Window selection → Ribbon > Nest on Remnant', 'Noun-First', async () => {
        await clearSelection();
        const a = await worldToPagePoint(page, -10, -10);
        const b = await worldToPagePoint(page, 515, 215);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 10 });
        await page.mouse.up();
        await waitRaf(page);
        const sel = await selectionCount();
        assert(sel === 4, `window should select remnant + cut-out + 2 parts, got ${sel}`);
        await openRemnantTool();
        await waitStudio();
        const info = await page.getByTestId('nest-remnant-info').innerText();
        assert(/300(\.0+)?\s*×\s*200(\.0+)?/.test(info), `noun-first should take the largest selected outline as the remnant, got "${info}"`);
        const rows = await page.getByTestId('nest-part-row').count();
        assert(rows === 2, `the 2 selected rectangles are the parts, got ${rows}`);
        await waitRemnantStatus();
        // The remnant's cutting file holds the parts the Studio shows, and the message says so (nesting-alle-plader-01).
        assert((await page.getByTestId('nest-export-scope').count()) === 0, 'a remnant is one sheet: no choice of sheets');
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('nest-export-dxf-btn').click()]);
        const dxf = (await readFile(await download.path(), 'utf8')).split(/\r?\n/).map((l) => l.trim());
        let outlines = 0;
        for (let i = 0; i + 1 < dxf.length; i += 2) if (dxf[i] === '0' && dxf[i + 1] === 'LWPOLYLINE') outlines++;
        assert(outlines === 2, `${download.suggestedFilename()} holds ${outlines} outlines, the Studio shows 2 parts`);
        const msg = await page.getByTestId('nest-status').innerText();
        assert(/^Exported the remnant as DXF file/.test(msg) && /Parts in the file: 2\./.test(msg), `the message names the remnant and its 2 parts: "${msg}"`);
        return `largest selected outline = remnant, the 2 selected rectangles = parts; ${download.suggestedFilename()}: ${outlines} outlines — "${msg}"`;
      });

      // 5. Pick another remnant from the Studio, then Esc returns to the Studio with the settings kept.
      await recordStep('Remnant Nesting', 'Studio > Pick Objects on Canvas → > Esc', 'Esc during pick', async () => {
        const margin = page.locator('label.nest-inline-field', { has: page.locator('span', { hasText: /^Margin$/ }) }).locator('input').first();
        assert((await margin.count()) === 1, 'Margin field not found in the Studio');
        await margin.fill('7');
        await margin.press('Tab');
        const marginBefore = await margin.inputValue();
        assert(marginBefore === '7', `Margin should read 7 before the pick, got ${marginBefore}`);
        await page.getByTestId('nest-remnant-pick').click();
        await page.getByTestId('nest-apply-btn').waitFor({ state: 'detached', timeout: 4000 });
        await waitPrompt(page, /Click the outline of the remnant/);
        await page.keyboard.press('Escape');
        await waitStudio();
        assert((await margin.inputValue()) === marginBefore, 'the Studio settings must survive the canvas pick');
        await closeStudio();
        await waitNoCommand(page);
        return 'Studio closes for the pick, Esc brings it back with the settings kept';
      });

      // 5b. Only the remnant selected (User Test R1 bug 1): "Selected" counts parts, not the remnant, and says why it is off.
      await recordStep('Remnant Nesting', 'Click remnant only → Ribbon > Nest on Remnant > Selected', 'Noun-First (remnant only)', async () => {
        await clearSelection();
        await clickWorld(150, 0);
        assert((await selectionCount()) === 1, 'clicking the remnant edge should select only the remnant');
        await openRemnantTool();
        await waitStudio();
        const selBtn = page.locator('.nest-seg-btn', { hasText: /^Selected \(/ }).first();
        const label = (await selBtn.innerText()).trim();
        assert(/^Selected \(0\)$/.test(label), `Selected must count parts only (remnant excluded), got "${label}"`);
        assert(await selBtn.isDisabled(), 'Selected must be visibly disabled when only the remnant is selected');
        const why = (await selBtn.getAttribute('title')) || '';
        assert(/Only the remnant is selected/.test(why), `disabled Selected must explain why, got "${why}"`);
        assert((await page.locator('.nest-seg-btn[aria-pressed="true"]', { hasText: /^Whole Drawing/ }).count()) === 1, 'Whole Drawing stays the active scope');
        assert((await page.getByTestId('nest-part-row').count()) === 5, 'the 5 loose rectangles are still the parts');
        await closeStudio();
        await waitNoCommand(page);
        return 'remnant-only selection: "Selected (0)" disabled with an explanation, Whole Drawing nests the 5 parts';
      });

      // 6. Open outline: explained in the Studio with a 1-click Close Outline fix (undoable), never a silent 0.
      await recordStep('Remnant Nesting', 'Ribbon > Nest on Remnant on an open polyline', 'Actionable error + 1-click fix', async () => {
        await clearSelection();
        await cli('PLINE', '0,-300', '200,-300', '200,-180', '0,-180', '');
        await zoomExtents();
        const before = await getActiveDoc(page);
        await openRemnantTool();
        await waitPrompt(page, /Click the outline of the remnant/);
        await clickWorld(100, -300);
        await waitStudio();
        const problem = await page.getByTestId('nest-remnant-problem').innerText();
        assert(/open/i.test(problem) && /Close it/i.test(problem), `open outline should be explained, got "${problem}"`);
        assert(await page.getByTestId('nest-apply-btn').isDisabled(), 'Apply must stay disabled on an open outline');
        await page.getByTestId('nest-remnant-fix').click();
        await page.getByTestId('nest-remnant-problem').waitFor({ state: 'detached', timeout: 4000 });
        const info = await page.getByTestId('nest-remnant-info').innerText();
        assert(/200(\.0+)?\s*×\s*120(\.0+)?/.test(info), `closed outline should now be the remnant, got "${info}"`);
        const fixed = await getActiveDoc(page);
        const pl = fixed.entities.find((e) => e.type === 'polyline' && e.vertices?.length === 4 && e.vertices.some((v) => v.y === -300));
        assert(pl?.closed === true, 'Close Outline must close the picked polyline');
        await waitRemnantStatus();
        await closeStudio();
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        const pl2 = undone.entities.find((e) => e.id === pl.id);
        assert(pl2 && !pl2.closed && undone.entities.length === before.entities.length, 'one Undo reopens the polyline');
        return 'open-outline message names the gap, Close Outline fixes it in one click, Undo reverts the fix';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 300)}`);
    } finally {
      await context.close();
    }

    // 7. Core unchanged: with Preview OFF there is no remnant button and no remnant switch in NEST.
    const core = await ctx.openWorkflowPage({ enablePreview: false });
    try {
      await recordStep('Remnant Nesting', 'Preview OFF > Output > 2D Nesting', 'Core unchanged', async () => {
        const p = core.page;
        await startBlankViaRibbon(p);
        await submitCli(p, 'RECTANG');
        await submitCli(p, '0,0');
        await submitCli(p, '40,30');
        await clickRibbonTab(p, 'Output');
        assert((await p.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Nest on Remnant$/i }).count()) === 0, 'Nest on Remnant must be hidden in Core');
        await clickRibbonTool(p, /^2D Nesting$/i);
        await p.getByTestId('nest-apply-btn').waitFor({ state: 'visible', timeout: 5000 });
        assert((await p.getByTestId('nest-source-remnant').count()) === 0, 'Core NEST must not show the remnant switch');
        assert((await p.getByTestId('nest-sheet-w').count()) === 1, 'Core NEST keeps the stock-sheet width field');
        await p.keyboard.press('Escape');
        await p.getByTestId('nest-apply-btn').waitFor({ state: 'detached', timeout: 4000 });
        // Typed NESTREMNANT with Preview OFF (User Test R1 bug 2): explained and blocked, never a silent stock-sheet nest.
        await submitCli(p, 'NESTREMNANT');
        await p.waitForFunction(() => /NESTREMNANT is a Preview feature/.test(window.__DESK2D_TEST__.getStateSummary().lastLogs.join(' ')), null, { timeout: 4000 });
        await p.waitForTimeout(300);
        assert((await p.getByTestId('nest-apply-btn').count()) === 0, 'typed NESTREMNANT with Preview OFF must not open the Studio');
        assert((await p.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'typed NESTREMNANT with Preview OFF must not start a canvas pick');
        return 'Preview OFF: no remnant button, Core NEST Studio unchanged, typed NESTREMNANT explains how to turn Preview on';
      });
      ctx.assert(core.guards.telemetry.pageErrors.length === 0 && core.guards.telemetry.consoleErrors.length === 0, 'Console/page errors (Core)');
    } finally {
      await core.context.close();
    }
    return { ok: true };
  },
};
