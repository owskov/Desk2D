// Suite 08 · 8.G[nesting_fill_sheet] — 2D Nesting "Fill Sheet" fills the whole sheet (AGENTS.md §7).
// Mouse-first on a synthetic 50 × 30 mm rectangle: noun-first selection → Ribbon → 2D Nesting, sheet 1250 × 2500,
// Fill Sheet. The sheet must be full (well past the old fixed 500 copies), every part inside the margin and clear of
// the others, the sheet DXF must hold exactly the parts shown, Apply must add them and one Ctrl+Z must remove them.
// The Parts sheet quantity keeps 4 digits (1500 stays 1500) and says so when it lowers a larger number.
// In Danish, a fill that reaches its copy limit says how many it placed, why it stopped, and offers "Continue filling";
// the studio stays responsive while it fills and Stop cancels a running fill.

import { readFile } from 'node:fs/promises';
import { selectLanguage } from '../select-language.mjs';

const SPACING = 5; // mm, the studio default for a mm drawing (margin defaults to the spacing)
const GRID_50x30_ON_1250x2500 = 22 * 71; // a plain grid at 5 mm spacing; the old limit stopped at 501
const FILL_TIMEOUT = 90000;

async function waitNoCommand(page, timeout = 4000) {
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout });
}

function bbox(vs) {
  const xs = vs.map((v) => v.x);
  const ys = vs.map((v) => v.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

/** Answer key for axis-aligned rectangles: inside the frame by the margin, and every pair at least `gap` apart. */
function auditRects(boxes, frame, margin, gap) {
  const tol = 1e-3;
  let outside = 0;
  for (const b of boxes) {
    if (b.minX < frame.minX + margin - tol || b.minY < frame.minY + margin - tol || b.maxX > frame.maxX - margin + tol || b.maxY > frame.maxY - margin + tol) outside++;
  }
  const s = [...boxes].sort((a, b) => a.minX - b.minX);
  let tooClose = 0;
  for (let i = 0; i < s.length; i++) {
    for (let j = i + 1; j < s.length && s[j].minX < s[i].maxX + gap - tol; j++) {
      const a = s[i];
      const b = s[j];
      const dx = Math.max(0, b.minX - a.maxX, a.minX - b.maxX);
      const dy = Math.max(0, b.minY - a.maxY, a.minY - b.maxY);
      if (Math.hypot(dx, dy) < gap - tol) tooClose++;
    }
  }
  return { outside, tooClose };
}

/** Closed LWPOLYLINEs per layer group in a DXF text (frames live on DEFPOINTS in the drawing and NEST_SHEET in sheet files). */
function countDxfPolylines(text) {
  const lines = text.split(/\r?\n/);
  let parts = 0;
  let frames = 0;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i].trim() !== '0' || lines[i + 1].trim() !== 'LWPOLYLINE') continue;
    let layer = '';
    for (let j = i + 2; j + 1 < lines.length; j += 2) {
      const code = lines[j].trim();
      if (code === '0') break;
      if (code === '8') {
        layer = lines[j + 1].trim();
        break;
      }
    }
    if (layer === 'DEFPOINTS' || layer === 'NEST_SHEET') frames++;
    else parts++;
  }
  return { parts, frames };
}

export default {
  id: 'nesting_fill_sheet',
  title: 'Fill Sheet fills a 1250 × 2500 sheet with 50 × 30 parts (no 500 limit), exact DXF count, Undo, 4-digit quantity, Danish stop notice + Continue + Stop',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();

    const cli = async (...steps) => {
      for (const s of steps) await submitCli(page, s);
      await waitNoCommand(page).catch(() => {});
      await waitRaf(page);
    };
    const selectionCount = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
    const clearSelection = async () => {
      for (let i = 0; i < 3 && (await selectionCount()) > 0; i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
      }
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const studioOpen = async () => (await page.getByTestId('nest-apply-btn').count()) > 0;
    const openStudio = async (tab = 'Output') => {
      await clickRibbonTab(page, tab);
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.getByTestId('nest-sheet-w').waitFor({ state: 'visible', timeout: 5000 });
    };
    const closeStudio = async () => {
      for (let i = 0; i < 4 && (await studioOpen()); i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        if ((await page.getByTestId('nest-discard-close-btn').count()) > 0) await page.getByTestId('nest-discard-close-btn').click();
      }
      assert(!(await studioOpen()), 'Nesting Studio did not close with Esc');
    };
    const setSheet = async (w, h) => {
      for (const [id, v] of [['nest-sheet-w', w], ['nest-sheet-h', h]]) {
        const input = page.getByTestId(id);
        await input.click();
        await input.fill(String(v));
        await input.press('Tab');
      }
    };
    const fillToggle = () => page.locator('.nest-view-controls button', { hasText: /Fill Sheet|Udfyld plade/ }).first();
    /** Wait until the preview is fresh (Apply enabled) and return the placed count it offers to apply. */
    const waitFreshPreview = async (timeout = FILL_TIMEOUT) => {
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && /\d/.test(btn.textContent || '');
        },
        null,
        { timeout },
      ).catch(async () => {
        throw new Error(`preview never became ready: "${(await page.getByTestId('nest-status').innerText().catch(() => '')).slice(0, 240)}"`);
      });
      const label = await page.getByTestId('nest-apply-btn').innerText();
      const n = Number((label.match(/(\d+)/) || [])[1]);
      assert(Number.isFinite(n) && n > 0, `Apply button shows no part count: "${label}"`);
      return n;
    };

    try {
      await startBlankViaRibbon(page);
      await cli('RECTANG', '0,0', '50,30');
      await cli('RECTANG', '200,0', '210,10');
      await cli('ZOOM', 'E');
      const base = await getActiveDoc(page);
      assert(base.entities.length === 2, `fixture should hold 2 rectangles, got ${base.entities.length}`);

      // 1. Noun-first: select the 50 × 30 part, Ribbon → 2D Nesting, sheet 1250 × 2500, Fill Sheet.
      let placed = 0;
      await recordStep('2D Nesting', 'Select part > Ribbon > Output > 2D Nesting > Fill Sheet', 'Noun-First + whole sheet filled', async () => {
        await clearSelection();
        await clickWorld(25, 0);
        assert((await selectionCount()) === 1, 'clicking the rectangle edge should select it');
        await openStudio();
        await inspectOpenModalForDeadEnd(page, '2D Nesting (noun-first)');
        assert((await page.getByTestId('nest-part-row').count()) === 1, 'only the selected rectangle is a part');
        await setSheet(1250, 2500);
        await waitFreshPreview();
        await fillToggle().click();
        assert((await fillToggle().getAttribute('aria-pressed')) === 'true', 'Fill Sheet should be pressed');
        placed = await waitFreshPreview();
        const status = await page.getByTestId('nest-status').innerText();
        assert(placed >= GRID_50x30_ON_1250x2500, `Fill Sheet must fill the sheet: ${placed} parts placed, a plain grid holds ${GRID_50x30_ON_1250x2500} (status "${status.slice(0, 200)}")`);
        assert(!/cap reached|stopped at time budget/i.test(status), `status still reports an early stop: "${status}"`);
        assert((await page.getByTestId('nest-fill-stop').count()) === 0, 'a full sheet must not show a stop notice');
        return `${placed} parts on 1250 × 2500 (grid ${GRID_50x30_ON_1250x2500}, old limit 501), sheet full`;
      });

      // 2. The sheet DXF holds exactly the parts the studio shows.
      await recordStep('2D Nesting', 'Nesting Studio > Export Sheet DXF', 'Exported count = shown count', async () => {
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('nest-export-dxf-btn').click(),
        ]);
        const dxf = await readFile(await download.path(), 'utf8');
        const counts = countDxfPolylines(dxf);
        assert(counts.frames === 0, 'no sheet frame in the file unless it is chosen');
        assert(counts.parts === placed, `sheet DXF holds ${counts.parts} parts, the studio shows ${placed}`);
        // One sheet: no sheet choice beside the button, and the message counts the parts in the file (nesting-alle-plader-01).
        assert((await page.getByTestId('nest-export-scope').count()) === 0, 'one sheet needs no choice of sheets');
        const msg = await page.getByTestId('nest-status').innerText();
        assert(msg.startsWith('Exported 1 sheet as DXF file') && msg.includes(`Parts in the file: ${placed}.`) && msg.includes('Nothing else was left out.'),
          `the message counts the ${placed} parts of the one sheet: "${msg}"`);
        return `${download.suggestedFilename()}: ${counts.parts} part outlines = ${placed} shown — "${msg}"`;
      });

      // 3. Apply: every part lands in the drawing inside the frame and clear of the others; one Ctrl+Z removes the nest.
      await recordStep('2D Nesting', 'Nesting Studio > Apply to Drawing', 'Commit + answer key + Undo', async () => {
        await page.getByTestId('nest-apply-btn').click();
        await page.getByTestId('nest-apply-btn').waitFor({ state: 'detached', timeout: 20000 });
        await waitRaf(page);
        const after = await getActiveDoc(page);
        const parts = after.entities.filter((e) => e.type === 'polyline' && e.closed && e.nestedOutput);
        const frames = after.entities.filter((e) => e.type === 'polyline' && e.closed && e.layer === 'DEFPOINTS');
        assert(parts.length === placed, `Apply added ${parts.length} parts, the studio showed ${placed}`);
        assert(frames.length === 1, `one sheet frame expected, got ${frames.length}`);
        const frame = bbox(frames[0].vertices);
        assert(Math.abs(frame.maxX - frame.minX - 1250) < 1e-6 && Math.abs(frame.maxY - frame.minY - 2500) < 1e-6, `frame is not 1250 × 2500: ${JSON.stringify(frame)}`);
        const audit = auditRects(parts.map((p) => bbox(p.vertices)), frame, SPACING, SPACING);
        assert(audit.outside === 0 && audit.tooClose === 0, `answer key failed: ${JSON.stringify(audit)}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(undone.entities.filter((e) => e.nestedOutput).length === 0 && undone.entities.length === base.entities.length, 'one Ctrl+Z must remove the whole nest');
        return `${parts.length} parts inside the frame with ≥ ${SPACING} mm gap and margin; Ctrl+Z restored ${undone.entities.length} entities`;
      });

      // 4. Quantity cell: 1500 stays 1500; 25000 is lowered to the limit with a visible note.
      await recordStep('2D Nesting', 'Nesting Studio > Parts sheet > Qty', 'No silent change of a typed number', async () => {
        await clearSelection();
        await cli('ZOOM', 'E');
        await clickWorld(25, 0);
        await openStudio();
        const qty = page.getByTestId('nest-part-qty').first();
        await qty.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('1500');
        assert((await qty.inputValue()) === '1500', `typing 1500 shows "${await qty.inputValue()}"`);
        assert((await page.getByTestId('nest-qty-notice').count()) === 0, 'a valid quantity needs no note');
        await page.keyboard.press('Control+a');
        await page.keyboard.type('25000');
        const shown = await qty.inputValue();
        const note = page.getByTestId('nest-qty-notice');
        assert((await note.count()) === 1, `typing 25000 (shows "${shown}") must explain the limit`);
        const noteText = await note.innerText();
        assert(/25000/.test(noteText) && noteText.includes(shown), `the note must name the typed and the used number: "${noteText}" (cell "${shown}")`);
        await closeStudio();
        return `1500 kept; 25000 → ${shown} with note "${noteText}"`;
      });

      // 5. Danish: the copy limit is reached on a 1500 × 3000 sheet of 10 × 10 parts. The notice says how many and why,
      //    "Continue filling" goes on (studio responsive while it fills), and Stop cancels a running fill.
      await recordStep('2D Nesting', 'Danish > 2D Nesting > Udfyld plade > Fortsæt udfyldning', 'Stop notice in the user language + 1-click continue', async () => {
        await selectLanguage(page, 'da');
        await clearSelection();
        await cli('ZOOM', 'E');
        await clickWorld(205, 0);
        assert((await selectionCount()) === 1, 'clicking the 10 × 10 edge should select it');
        await openStudio('Eksport'); // the Output tab in Danish
        await setSheet(1500, 3000);
        await waitFreshPreview();
        await fillToggle().click();
        const first = await waitFreshPreview();
        const notice = page.getByTestId('nest-fill-stop');
        assert((await notice.count()) === 1, `a fill that stops early must say so (placed ${first}); status "${(await page.getByTestId('nest-status').innerText()).slice(0, 200)}"`);
        const text = await notice.innerText();
        assert(/Udfyld plade stoppede/.test(text) && text.includes(String(first)) && /grænsen/.test(text), `Danish notice must give the count and the reason: "${text}"`);
        assert(!/Auto-fill|cap reached/i.test(text + (await page.getByTestId('nest-status').innerText())), 'no English stop text in a Danish studio');
        // The result a Danish user reads (status line, tiles, sheet label, parts table, Apply button) is Danish too.
        const studioText = await page.locator('.nest-studio-modal').innerText();
        const english = ['Preview only', 'Scrap / Waste', 'Total Utilization', 'Part / File', 'Add Files', '(Fill)', 'parts ·', 'Part(s) to Drawing', 'Yield'];
        const leftovers = english.filter((t) => studioText.includes(t));
        assert(leftovers.length === 0, `English text left in the Danish studio: ${leftovers.join(', ')}`);
        assert(/Kun forhåndsvisning/.test(await page.getByTestId('nest-status').innerText()), 'Danish status line expected');
        const more = page.getByTestId('nest-fill-continue');
        assert((await more.count()) === 1 && /Fortsæt udfyldning/.test(await more.innerText()), 'one Danish "Continue filling" button expected');
        await more.click();
        // While it fills, the studio answers and offers Stop.
        await page.locator('.nest-view-controls button', { hasText: /^Stop$/ }).first().waitFor({ state: 'visible', timeout: 5000 });
        const frameMs = await page.evaluate(() => new Promise((r) => { const t = performance.now(); requestAnimationFrame(() => r(performance.now() - t)); }));
        assert(frameMs < 1000, `the studio froze while filling (${Math.round(frameMs)} ms for one frame)`);
        const second = await waitFreshPreview();
        assert(second > first, `Continue filling should place more: ${first} → ${second}`);
        assert((await notice.count()) === 0, `the sheet should now be full: "${(await notice.innerText().catch(() => '')).slice(0, 200)}"`);
        // Stop: re-run the fill and cancel it at once.
        await page.locator('.nest-view-controls button', { hasText: /Gen-nest|Re-Nest/ }).first().click();
        await page.locator('.nest-view-controls button', { hasText: /^Stop$/ }).first().click();
        // The Danish studio says the run was cancelled in Danish.
        await page.waitForFunction(() => /afbrudt/i.test(document.querySelector('[data-testid="nest-status"]')?.textContent || ''), null, { timeout: 5000 });
        assert(await page.getByTestId('nest-apply-btn').isDisabled(), 'a cancelled fill must not offer a stale Apply');
        // After Stop the Fill Sheet button must not look active, and one click on it fills the sheet again.
        assert((await fillToggle().getAttribute('aria-pressed')) === 'false', 'after Stop, Fill Sheet must not look active');
        await fillToggle().click();
        const again = await waitFreshPreview();
        assert((await fillToggle().getAttribute('aria-pressed')) === 'true', 'Fill Sheet should be pressed again after refilling');
        assert(again >= second, `one click on Fill Sheet after Stop must fill the sheet again: ${again} (before ${second})`);
        await closeStudio();
        return `limit notice "${text}"; Continue: ${first} → ${second}, sheet full; frame ${Math.round(frameMs)} ms while filling; Stop cancels; Fill Sheet after Stop refills ${again}`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
