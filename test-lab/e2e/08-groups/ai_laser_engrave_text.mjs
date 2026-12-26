// Suite 08 · 8.G[ai_laser_engrave_text] — ailaser-gravyrtekst-01: AI → Laser Studio keeps engraving text and never
// deletes what it does not name (finde-ux-20261225-0422 K1). Mouse-first on four synthetic plates:
// T1 text on SKYLT (left out → one click »Engrave« → ENGRAVE strokes in Before/After, 100 % only then, Apply, one Ctrl+Z),
// T2 dimensions + title block (named, »Show« zooms, Apply keeps them untouched), and all four plates at once.
import {
  makeBlockTextPlaqueDxf,
  makeDimTitlePlaqueDxf,
  makeNoTextPlaqueDxf,
  makeTextPlaqueDxf,
} from '../../fixtures/synthetic-laser-text-dxf.mjs';

// Strokes of the built-in Simplex font, as ENGRAVETEXT draws them: »PL-07« + »PUMPE« + »RUM 2« = 17,
// »AFDELING 3« = 15, »EXIT 2« + »A-12« = 16 (the unit tests compute the same numbers from the font).
const T1_STROKES = 17;
const T2_STROKES = 15;
const T3_STROKES = 16;

export default {
  id: 'ai_laser_engrave_text',
  title: 'AI -> Laser Studio: engraving text kept, left-out objects named and kept, 100 % only when nothing is left out',
  commands: ['AILASER'],
  async run(ctx) {
    const { context, page, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    const assert = ctx.assert;
    const perLayer = (doc) => {
      const out = {};
      for (const e of doc.entities) out[e.layer] = (out[e.layer] ?? 0) + 1;
      return out;
    };
    const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
    const openDxf = async (name, text, count) => {
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
      await page.waitForFunction(
        ([n, c]) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')) &&
          JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === c,
        [name, count],
        { timeout: 8000 },
      );
      await ctx.waitRaf(page);
    };
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const openStudio = async () => {
      await ctx.clickRibbonTab(page, 'Tools');
      await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
      await studio.waitFor({ state: 'visible', timeout: 5000 });
      // With Preview on (Laser-Heal) the open drawing is suggested, not loaded by itself (laser-heal-ux-01).
      await page.getByTestId('ailaser-suggest-load').click({ timeout: 15000 });
      await page.getByTestId('ailaser-ready-badge').waitFor({ state: 'visible', timeout: 10000 });
    };
    // With Preview on, the studio opens with the Laser-Heal plan, and its button is the one commit action.
    const applyToDrawing = async () => {
      const footer = page.getByTestId('bfs-apply-drawing');
      await ((await footer.count()) > 0 ? footer : page.getByTestId('ailaser-heal-apply')).click();
      // Laser-Heal steps aside after Apply, even for one file (laser-heal-ux-01): close it from the bar.
      await page.waitForFunction(() => !document.querySelector('[data-testid="batch-file-studio"]') || document.querySelector('[data-testid="bfs-peek-bar"]'), null, { timeout: 8000 });
      if (await page.getByTestId('bfs-peek-close').isVisible().catch(() => false)) await page.getByTestId('bfs-peek-close').click();
    };
    const scorebar = async () => (await page.getByTestId('ailaser-scorebar').innerText()).replace(/\s+/g, ' ');
    try {
      await ctx.startBlankViaRibbon(page);

      await ctx.recordStep('T1 · text on SKYLT is named, one click engraves it, Apply + one Ctrl+Z', 'File > Open T1 > Tools > AI -> Laser > Engrave > Apply > Ctrl+Z', 'AILASER', async () => {
        await openDxf('T1-skilt.dxf', makeTextPlaqueDxf(), 5);
        const before = await ctx.getActiveDoc(page);
        assert(same(perLayer(before), { KONTUR: 3, SKYLT: 2 }), `T1 before: ${JSON.stringify(perLayer(before))}`);
        await openStudio();
        // Auto: SKYLT holds only text, so it is not engraved — then it must be named, and the badge is not »100 %«.
        const badge = await page.getByTestId('ailaser-ready-badge').innerText();
        assert(!/✓ Laser-ready$/.test(badge.trim()), `Badge claims 100 % although 2 texts are left out: "${badge}"`);
        const row = page.getByTestId('ailaser-leftout-text');
        await row.waitFor({ state: 'visible', timeout: 4000 });
        const words = (await row.innerText()).replace(/\s+/g, ' ');
        assert(/2 texts/.test(words) && /SKYLT/.test(words), `Left-out line does not name the 2 texts on SKYLT: "${words}"`);
        // One click takes them along as engraving (SKYLT becomes ENGRAVE in the layer mapping).
        await page.getByTestId('ailaser-leftout-engrave').click();
        await page.waitForFunction(
          (n) => new RegExp(`\\b${n} ENGRAVE`).test(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent ?? ''),
          T1_STROKES,
          { timeout: 10000 },
        );
        assert(/\b3 CUT · 0 SCORE · 17 ENGRAVE/.test(await scorebar()), `T1 scorebar: ${await scorebar()}`);
        assert((await page.getByTestId('ailaser-layer-role-SKYLT').inputValue()) === 'engrave', 'SKYLT is not set to ENGRAVE after the click');
        assert((await page.getByTestId('ailaser-leftout').count()) === 0, 'Left-out panel still shown with nothing left out');
        assert((await page.getByTestId('ailaser-ready-badge').innerText()).trim() === '✓ Laser-ready', 'Badge is not ✓ Laser-ready with nothing left out');
        const engraveBefore = await page.locator('[data-testid="bfs-before"] svg path[data-role="engrave"]').count();
        const engraveAfter = await page.locator('[data-testid="bfs-after"] svg path[data-role="engrave"]').count();
        assert(engraveBefore >= T1_STROKES && engraveAfter >= T1_STROKES, `Engraving not shown in Before (${engraveBefore}) and After (${engraveAfter})`);
        await applyToDrawing();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        await ctx.waitRaf(page);
        const after = await ctx.getActiveDoc(page);
        assert(same(perLayer(after), { CUT: 3, ENGRAVE: T1_STROKES }), `T1 after Apply: ${JSON.stringify(perLayer(after))}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 5, null, { timeout: 5000 });
        const undone = await ctx.getActiveDoc(page);
        assert(same(perLayer(undone), { KONTUR: 3, SKYLT: 2 }), `One Ctrl+Z did not restore T1: ${JSON.stringify(perLayer(undone))}`);
        assert(before.entities.every((e) => undone.entities.some((x) => x.id === e.id)), 'Undo restored other ids');
        return `named "${words}" → 3 CUT · 17 ENGRAVE (Before ${engraveBefore}, After ${engraveAfter}) → Apply → Ctrl+Z → 5`;
      });

      await ctx.recordStep('T2 · dimensions and title block are named, »Show« zooms, Apply keeps them untouched', 'File > Open T2 > Tools > AI -> Laser > Show > Apply', 'AILASER', async () => {
        await openDxf('T2-skilt.dxf', makeDimTitlePlaqueDxf(), 6);
        const before = await ctx.getActiveDoc(page);
        await openStudio();
        assert(/\b2 CUT · 0 SCORE · 15 ENGRAVE/.test(await scorebar()), `T2 scorebar: ${await scorebar()}`);
        const panel = (await page.getByTestId('ailaser-leftout').innerText()).replace(/\s+/g, ' ');
        assert(/2 dimensions/.test(panel) && /DIM/.test(panel) && /1 block/.test(panel) && /TITEL/.test(panel), `Left-out panel: "${panel}"`);
        assert(/3 not included/.test(await page.getByTestId('ailaser-ready-badge').innerText()), 'Badge does not say 3 not included');
        await page.getByTestId('ailaser-leftout-show-dimension').click();
        await page.getByTestId('ailaser-chg-focus').first().waitFor({ state: 'visible', timeout: 4000 });
        await applyToDrawing();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        await ctx.waitRaf(page);
        const after = await ctx.getActiveDoc(page);
        assert(same(perLayer(after), { CUT: 2, ENGRAVE: T2_STROKES, DIM: 2, TITEL: 1 }), `T2 after Apply: ${JSON.stringify(perLayer(after))}`);
        for (const e of before.entities.filter((x) => x.layer === 'DIM' || x.layer === 'TITEL')) {
          assert(JSON.stringify(after.entities.find((x) => x.id === e.id)) === JSON.stringify(e), `Apply changed or deleted ${e.type} on ${e.layer}`);
        }
        const logs = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs || [])).join('\n');
        assert(/3 objects not included stay in the drawing/.test(logs), 'The Apply log does not say what stayed');
        return `"${panel.slice(0, 120)}" · after Apply ${JSON.stringify(perLayer(after))}`;
      });

      await ctx.recordStep('T1–T4 at once give the same counts as one by one', 'Tools > AI -> Laser > drop 4 DXF', 'AILASER batch', async () => {
        await ctx.startBlankViaRibbon(page);
        await ctx.clickRibbonTab(page, 'Tools');
        await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
        await studio.waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('bfs-file-input').setInputFiles([
          { name: 'T1.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeTextPlaqueDxf()) },
          { name: 'T2.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeDimTitlePlaqueDxf()) },
          { name: 'T3.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeBlockTextPlaqueDxf()) },
          { name: 'T4.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeNoTextPlaqueDxf()) },
        ]);
        await page.waitForFunction(
          () => [...document.querySelectorAll('[data-testid="bfs-row"] td[data-col="engrave"]')].filter((c) => c.textContent.trim() !== '').length === 4,
          null,
          { timeout: 20000 },
        );
        const eng = await page.$$eval('[data-testid="bfs-row"] td[data-col="engrave"]', (cells) => cells.map((c) => Number(c.textContent.trim())));
        const cut = await page.$$eval('[data-testid="bfs-row"] td[data-col="cut"]', (cells) => cells.map((c) => Number(c.textContent.trim())));
        // T1 in Auto: SKYLT holds only text and is ignored → 0 engraving, but named (checked above).
        assert(JSON.stringify(eng) === JSON.stringify([0, T2_STROKES, T3_STROKES, 1]), `ENG per file: ${JSON.stringify(eng)}`);
        assert(JSON.stringify(cut) === JSON.stringify([3, 2, 2, 3]), `CUT per file: ${JSON.stringify(cut)}`);
        await page.keyboard.press('Escape');
        const discard = page.getByRole('button', { name: 'Discard & Close' });
        if (await discard.count()) await discard.click();
        await studio.waitFor({ state: 'hidden', timeout: 4000 });
        return `ENG ${JSON.stringify(eng)} · CUT ${JSON.stringify(cut)}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Uncaught errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
