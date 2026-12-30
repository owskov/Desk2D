/**
 * Suite 08 · 8.G[compare_panel] — DWG Compare used from start to end like a real user (sammenlign-panel-01):
 * the result card keeps its title and ✕ while the list scrolls, the list and CSV say what changed, the change
 * clouds can be kept as real revision clouds, "Open drawing to compare" keeps the tool open, and Share for Review
 * speaks the app language.
 *
 * Synthetic drawings only (test-lab/fixtures/comparePanelFixture.mjs), written to a temp folder at runtime.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeFlangeDxf, makeManyHolesDxf } from '../../fixtures/comparePanelFixture.mjs';

export default {
  id: 'compare_panel',
  title: 'Compare result panel: header stays, values in the list and CSV, revision clouds, open-to-compare, share for review',
  commands: ['DWGCOMPARE', 'SHAREVIEWER'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-8g-compare-panel-'));
    const write = (name, text) => { const p = path.join(tmpDir, name); fs.writeFileSync(p, text); return p; };
    const files = {
      rev1: write('flange-rev1.dxf', makeFlangeDxf(1)),
      rev2: write('flange-rev2.dxf', makeFlangeDxf(2)),
      rev2in: write('flange-rev2-in.dxf', makeFlangeDxf(2, { units: 'in' })),
      holes1: write('holes-rev1.dxf', makeManyHolesDxf(1)),
      holes2: write('holes-rev2.dxf', makeManyHolesDxf(2)),
    };
    const openFile = async (page, file, re) => {
      await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
      await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.doc-tab.active')?.textContent ?? ''), re.source, { timeout: 10000 });
      await waitRaf(page);
    };
    /** Ribbon › Tools › DWG Compare, rev 2 is the newer drawing (it is open), then Compare. */
    const compare = async (page) => {
      await clickRibbonTab(page, 'Tools');
      await clickRibbonTool(page, /^DWG Compare$/i);
      await page.getByTestId('compare-current-newer').check();
      await page.getByTestId('compare-run-btn').click();
      await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 5000 });
      await waitRaf(page);
    };

    // ------------------------------------------------------------------ 1) header and ✕ stay while the list scrolls
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 } });
      try {
        await openFile(page, files.holes1, /holes-rev1/);
        await openFile(page, files.holes2, /holes-rev2/);
        await recordStep('DWG Compare result', 'Ribbon > Tools > DWG Compare', '200 changes at 1366×768: scroll the list', async () => {
          await compare(page);
          const panel = page.getByTestId('compare-results-panel');
          assert(Number(await page.getByTestId('compare-count-changed').innerText()) === 200, 'Expected 200 changed holes');
          const box = await panel.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height - 30);
          for (let i = 0; i < 25; i++) await page.mouse.wheel(0, 500);
          await waitRaf(page);
          const scrolled = await panel.evaluate((el) => el.scrollTop);
          assert(scrolled > 20, `The panel did not scroll (scrollTop ${scrolled})`);
          const close = page.getByRole('button', { name: 'Clear compare result' });
          const [p, c, title] = [await panel.boundingBox(), await close.boundingBox(), await page.locator('.compare-results-head strong').boundingBox()];
          assert(c && title && c.y >= p.y - 1 && c.y + c.height <= p.y + p.height + 1 && title.y >= p.y - 1,
            `Title or ✕ left the card after scrolling: card ${JSON.stringify(p)} ✕ ${JSON.stringify(c)}`);
          // The ✕ is really on top (not covered by a list row) and closes the result.
          const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), { x: c.x + c.width / 2, y: c.y + c.height / 2 });
          assert(hit === 'Clear compare result', `The ✕ is covered after scrolling (hit: ${hit})`);
          await close.click();
          await page.getByTestId('compare-results-panel').waitFor({ state: 'detached', timeout: 3000 });
          return `scrollTop ${scrolled}: title and ✕ stay inside the card, ✕ closes it`;
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in compare panel header');
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------------------------ 2) the list and CSV say what changed
    {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
        await openFile(page, files.rev1, /flange-rev1/);
        await openFile(page, files.rev2, /flange-rev2/);
        await recordStep('DWG Compare list of changes', 'Result card > List of changes', 'Values before → after', async () => {
          await compare(page);
          const rows = await page.locator('.compare-change-row').allInnerTexts();
          const has = (re) => rows.some((r) => re.test(r));
          assert(!has(/Dimension[^·]*\(0, 0\)$/), `A dimension is still listed without its value: ${rows.join(' | ')}`);
          for (const re of [/Changed: Dimension .*Value: 200\.00 → 220\.00 mm/, /Changed: Circle \(100, 60\) · Diameter: Ø40 → Ø50 mm/,
            /Changed: Circle \(2100, 60\) · Diameter: Ø10 → Ø12 mm/,
            /Changed: Arc \(40, 90\) · Radius: R15 → R20 mm/, /Text: “FLANGE PLATE REV 1 STEEL S235 t=8” → “FLANGE PLATE REV 2 STEEL S355 t=8”/]) {
            assert(has(re), `List is missing ${re}: ${rows.join(' | ')}`);
          }
          // Every row is read in full: a long old → new text wraps instead of ending in "…".
          const cut = await page.locator('.compare-change-row').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
          assert(cut.length === 0, `Rows are cut off: ${cut.join(' | ')}`);
          // The title is solid, so the scrolled list never shows through it.
          const headBg = await page.locator('.compare-results-head').evaluate((el) => getComputedStyle(el).backgroundColor);
          assert(!/rgba\(.*,\s*0?\.\d+\)$/.test(headBg), `The title is see-through: ${headBg}`);
          // A click on the dimension row zooms to it.
          const before = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).camera;
          await page.locator('.compare-change-row', { hasText: /Dimension/ }).click();
          await page.waitForFunction((z) => window.__DESK2D_TEST__.getStateSummary().camera.zoom > z * 1.2, before.zoom, { timeout: 3000 });
          await waitRaf(page);
          const inView = await page.evaluate(() => {
            const vp = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
            const p = window.__DESK2D_TEST__.worldToScreen(110, -25, 0);
            return p && p.x > 0 && p.y > 0 && p.x < vp.width && p.y < vp.height;
          });
          assert(inView, 'The click on the dimension row did not bring the dimension into view');
          return `${rows.length} rows with values; click zooms ${before.zoom.toFixed(3)} → dimension in view`;
        });
        await recordStep('DWG Compare CSV', 'Result card > Export CSV', 'App language Danish', async () => {
          await page.getByTestId('lang-toggle-btn').click();
          await page.getByTestId('lang-opt-da').click();
          await page.waitForFunction(() => document.documentElement.lang === 'da', null, { timeout: 5000 });
          const panel = page.getByTestId('compare-results-panel');
          const download = page.waitForEvent('download', { timeout: 5000 });
          await panel.getByRole('button', { name: 'Eksportér CSV' }).click();
          const file = path.join(tmpDir, 'compare-da.csv');
          await (await download).saveAs(file);
          const csv = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
          const lines = csv.split(/\r?\n/);
          assert(lines[0] === 'Status;Type;Blok / tekst;Lag;X;Y;Handle;Detaljer', `CSV header is not Danish with ';': ${lines[0]}`);
          for (const want of ['Ændret;Mål;;DIM;0;0;;Værdi: 200,00 → 220,00 mm', 'Ændret;Cirkel;;PART;100;60;;Diameter: Ø40 → Ø50 mm', 'Flyttet;Linje;;PART;220;0;;flyttet X 20 / Y 0']) {
            assert(lines.includes(want), `CSV is missing "${want}": ${lines.slice(0, 10).join(' | ')}`);
          }
          assert(!/\b(REMOVED|ADDED|MOVED|CHANGED|UNCHANGED|only in)\b/.test(csv), 'CSV still has English words');
          await page.getByTestId('lang-toggle-btn').click();
          await page.getByTestId('lang-opt-en').click();
          await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
          return 'Danish header, statuses, types and decimal commas with ";"';
        });
        await recordStep('DWG Compare revision clouds', 'Result card > Save clouds in drawing', 'Own layer, one Ctrl+Z', async () => {
          const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
          const clouds = (s) => s.entityCountsByLayer?.REVISION_CLOUDS ?? 0;
          const before = await state();
          assert(clouds(before) === 0, 'The drawing has REVISION_CLOUDS before the clouds are saved');
          await page.getByRole('button', { name: 'Zoom to changes' }).click();
          await waitRaf(page);
          await page.getByTestId('compare-save-clouds-btn').click();
          await page.getByTestId('compare-clouds-saved').waitFor({ timeout: 3000 });
          const note = await page.getByTestId('compare-clouds-saved').innerText();
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByLayer?.REVISION_CLOUDS ?? 0) > 0, null, { timeout: 3000 });
          const saved = await state();
          // The bore, the arc, the right edge, the text with the dimension's value and the far detail: a cloud each.
          assert(clouds(saved) === 5, `Expected 5 separate clouds, got ${clouds(saved)}`);
          assert(saved.undoDepth === before.undoDepth + 1, `Saving the clouds is not one undo step (${before.undoDepth} → ${saved.undoDepth})`);
          assert(/5 clouds saved on layer REVISION_CLOUDS\. Ctrl\+Z removes them\./.test(note), `Unexpected note: ${note}`);
          await page.getByTestId('compare-save-clouds-btn').click();
          await page.waitForFunction(() => /already saved/.test(document.querySelector('[data-testid="compare-clouds-saved"]')?.textContent ?? ''), null, { timeout: 3000 });
          assert(clouds(await state()) === 5, 'A second click added the clouds again');
          // The note follows a language switch.
          await page.getByTestId('lang-toggle-btn').click();
          await page.getByTestId('lang-opt-da').click();
          await page.waitForFunction(() => /Skyerne er allerede gemt i tegningen/.test(document.querySelector('[data-testid="compare-clouds-saved"]')?.textContent ?? ''), null, { timeout: 5000 });
          await page.getByTestId('lang-toggle-btn').click();
          await page.getByTestId('lang-opt-en').click();
          await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
          await page.keyboard.press('Control+z');
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByLayer?.REVISION_CLOUDS ?? 0) === 0, null, { timeout: 3000 });
          // Once Ctrl+Z took the clouds out, the panel no longer says they are saved.
          await page.getByTestId('compare-clouds-saved').waitFor({ state: 'detached', timeout: 3000 });
          const undone = await state();
          const total = (s) => Object.values(s.entityCountsByLayer ?? {}).reduce((a, b) => a + b, 0);
          assert(total(undone) === total(before), `One Ctrl+Z did not restore the drawing (${total(before)} → ${total(undone)})`);
          await page.getByTestId('compare-save-clouds-btn').click();
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByLayer?.REVISION_CLOUDS ?? 0) === 5, null, { timeout: 3000 });
          await waitRaf(page);
          return `${clouds(saved)} clouds on REVISION_CLOUDS, one undo step, second click adds none, Ctrl+Z removes all`;
        });
        await recordStep('Compare to laser DXF', 'Output > Laser file (DXF)', 'Keep dimensions, never the five clouds', async () => {
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
          await page.getByRole('button', { name: 'Clear compare result' }).click();
          await clickRibbonTab(page, 'Output');
          await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: 'Laser file (DXF)' }).first().click();
          const keep = page.getByTestId('confirm-dialog-secondary');
          await keep.waitFor({ timeout: 5000 });
          assert(/Keep them/.test(await keep.innerText()), 'Expected the choice to keep dimensions and sheets');
          const download = page.waitForEvent('download', { timeout: 8000 });
          await keep.click();
          const file = path.join(tmpDir, 'plate-laser.dxf');
          await (await download).saveAs(file);
          const dxf = fs.readFileSync(file, 'utf8');
          assert(!dxf.includes('REVISION_CLOUDS') && /\nDIMENSION\r?\n/.test(dxf) && /\nCIRCLE\r?\n/.test(dxf),
            'The laser DXF contains clouds or lost the dimension or holes');
          const state = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
          assert(state.entityCountsByLayer?.REVISION_CLOUDS === 5, 'Laser export modified the drawing');
          return 'Dimension and holes in DXF, five clouds only in the drawing';
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in compare list/CSV');
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------------------------ 3) "Open drawing to compare →" keeps the tool open
    {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
        await openFile(page, files.rev1, /flange-rev1/);
        const activeTab = () => page.evaluate(() => document.querySelector('.doc-tab.active')?.textContent ?? '');
        const tabCount = () => page.locator('.doc-tab').count();
        await recordStep('DWG Compare open to compare', 'DWG Compare > Open drawing to compare →', 'Cancel, then pick rev 2', async () => {
          await clickRibbonTab(page, 'Tools');
          await clickRibbonTool(page, /^DWG Compare$/i);
          const openBtn = page.getByTestId('compare-open-first-btn');
          await openBtn.waitFor({ timeout: 3000 });
          // A cancelled picker: Compare stays open, no tab, nothing else changes.
          const tabsBefore = await tabCount();
          const chooser1 = page.waitForEvent('filechooser', { timeout: 3000 });
          await openBtn.click();
          await chooser1;
          await page.getByTestId('file-open-input').dispatchEvent('cancel');
          await waitRaf(page);
          assert(await openBtn.isVisible(), 'Compare closed when the file picker was cancelled');
          assert(await tabCount() === tabsBefore && /flange-rev1/.test(await activeTab()), 'A cancelled picker changed the tabs');
          // Pick rev 2: Compare stays on rev 1, takes rev 2 as the other revision and shows the result at once.
          const chooser2 = page.waitForEvent('filechooser', { timeout: 3000 });
          await openBtn.click();
          await (await chooser2).setFiles(files.rev2);
          await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 10000 });
          await waitRaf(page);
          assert(/flange-rev1/.test(await activeTab()), `The open drawing changed to ${await activeTab()}`);
          assert(await tabCount() === tabsBefore + 1, 'rev 2 did not get its own tab');
          const changed = Number(await page.getByTestId('compare-count-changed').innerText());
          assert(changed === 7, `Expected 7 changes in the result, got ${changed}`);
          const panelText = await page.getByTestId('compare-results-panel').innerText();
          assert(/Older: #1 flange-rev1/.test(panelText) && /Newer: #2 flange-rev2/.test(panelText), `Order is not rev 1 → rev 2: ${panelText.slice(0, 200)}`);
          return 'cancel keeps Compare open with no new tab; picking rev 2 compares rev 1 → rev 2 at once (7 changes)';
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in open to compare');
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------------------------ 4) mm against inches at real size
    {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
        await openFile(page, files.rev1, /flange-rev1/);
        await openFile(page, files.rev2in, /flange-rev2-in/);
        await recordStep('DWG Compare across units', 'Ribbon > Tools > DWG Compare', 'rev 2 in inches against rev 1 in mm', async () => {
          await clickRibbonTab(page, 'Tools');
          await clickRibbonTool(page, /^DWG Compare$/i);
          const note = await page.getByTestId('compare-units-note').innerText();
          assert(/is drawn in mm\. It is compared at its real size in in/.test(note), `Unit note missing or wrong: ${note}`);
          await page.getByTestId('compare-current-newer').check();
          await page.getByTestId('compare-run-btn').click();
          await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 5000 });
          const n = async (id) => Number(await page.getByTestId(id).innerText());
          const counts = { removed: await n('compare-count-removed'), added: await n('compare-count-added'), moved: await n('compare-count-moved'), changed: await n('compare-count-changed') };
          assert(counts.removed === 0 && counts.added === 0 && counts.moved === 1 && counts.changed === 7, `Not the real changes: ${JSON.stringify(counts)}`);
          return `inch vs mm: ${JSON.stringify(counts)} (same as mm vs mm)`;
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in compare across units');
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------------------------ 5) Share for Review in the app language
    {
      const { page, context, guards } = await ctx.openWorkflowPage();
      try {
        await openFile(page, files.rev2, /flange-rev2/);
        await clickRibbonTab(page, 'Tools');
        await page.getByTestId('lang-toggle-btn').click();
        await page.getByTestId('lang-opt-sv').click();
        await page.waitForFunction(() => document.documentElement.lang === 'sv', null, { timeout: 5000 });
        const reviewFile = path.join(tmpDir, 'flange-rev2_review.html');
        await recordStep('Share for Review', 'Ribbon > Tools > Share for Review', 'App language Swedish', async () => {
          const download = page.waitForEvent('download', { timeout: 8000 });
          await page.locator('[data-ribbon-cmd="SHAREVIEWER"]').click();
          const dl = await download;
          await dl.saveAs(reviewFile);
          const notice = page.getByTestId('file-notice');
          await notice.waitFor({ state: 'visible', timeout: 5000 });
          const text = await notice.innerText();
          assert(/flange-rev2_review\.html/.test(text) && /bara sparad på den här datorn/.test(text) && /Inget har skickats/.test(text),
            `No visible Swedish notice with the file name: ${text}`);
          return `notice: ${text.slice(0, 120)}`;
        });
        const commentsFile = path.join(tmpDir, 'flange-rev2_redlines.json');
        await recordStep('Offline review page', 'Review page in a browser', 'Swedish page, add a note, save comments', async () => {
          // A reviewer whose browser is English still gets the page in the language it was saved in.
          const vctx = await page.context().browser().newContext({ locale: 'en-US' });
          try {
            const vp = await vctx.newPage();
            await vp.setContent(fs.readFileSync(reviewFile, 'utf8'));
            const lang = await vp.locator('html').getAttribute('lang');
            const buttons = await vp.locator('header button').allInnerTexts();
            assert(lang === 'sv' && buttons.includes('Spara mina kommentarer') && buttons.includes('Rita'), `Review page is not Swedish: ${lang} ${buttons.join(', ')}`);
            assert(/Desk2D Granskning/.test(await vp.title()), `Title: ${await vp.title()}`);
            await vp.locator('#btnNote').click();
            const stage = await vp.locator('#stage').boundingBox();
            await vp.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2);
            await vp.locator('#noteText').fill('Är 220 rätt?');
            await vp.locator('#noteOk').click();
            await vp.locator('#author').fill('Granskare');
            const saved = vp.waitForEvent('download', { timeout: 5000 });
            await vp.locator('#btnExport').click();
            await (await saved).saveAs(commentsFile);
          } finally {
            await vctx.close();
          }
          const json = JSON.parse(fs.readFileSync(commentsFile, 'utf8'));
          assert(json.format === 'Desk2D-Redlines' && json.notes.length === 1, `Saved comments: ${JSON.stringify(json).slice(0, 200)}`);
          return 'Swedish page for an English browser; one note saved';
        });
        await recordStep('Import Markups', 'Ribbon > Tools > Import Markups', 'The reviewer\'s comments come back', async () => {
          const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
          await page.locator('[data-ribbon-cmd="IMPORTREDLINES"]').click();
          await (await chooser).setFiles(commentsFile);
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.some((l) => /IMPORTREDLINES: Imported 1 comment/.test(l)), null, { timeout: 5000 });
          return 'IMPORTREDLINES imported 1 comment';
        });
        await page.getByTestId('lang-toggle-btn').click();
        await page.getByTestId('lang-opt-en').click();
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in Share for Review');
      } finally {
        await context.close();
      }
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { ok: true };
  },
};
