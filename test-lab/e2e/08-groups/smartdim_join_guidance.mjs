/**
 * Suite 08 · 8.G[smartdim_join_guidance] — SMARTDIM & JOIN accurate guidance, dim-style scaling,
 * no unwanted centerlines/auto-zoom, and honest JOIN gap/closed reporting (smartdim-join-02).
 */

import { selectLanguage } from '../select-language.mjs';

async function readState(page) {
  return page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
}

async function readDocDetail(page) {
  return page.evaluate(() => {
    const doc = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
    return {
      zoom: doc.camera.zoom,
      dimStyle: doc.dimStyle,
      dimStyleNames: (doc.dimStyles || []).map((s) => s.name),
      centerEntities: doc.entities.filter((e) => e.layer === 'CENTER').length,
      dims: doc.entities
        .filter((e) => e.type === 'dimension')
        .map((d) => ({ id: d.id, styleName: d.styleName || '' })),
      polylines: doc.entities
        .filter((e) => e.type === 'polyline')
        .map((p) => ({ id: p.id, closed: !!p.closed, count: p.vertices.length })),
    };
  });
}

async function readOutcomeBar(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="command-outcome-bar"]');
    if (!bar) return null;
    const btns = [...bar.querySelectorAll('button')].map((b) => ({
      testId: b.getAttribute('data-testid') || '',
      text: (b.textContent || '').trim(),
    }));
    return {
      cmd: bar.getAttribute('data-outcome-cmd') || '',
      text: (bar.textContent || '').trim(),
      buttons: btns,
    };
  });
}

export default {
  id: 'smartdim_join_guidance',
  title: 'SMARTDIM clean start/dimStyle/no-autozoom/no-centerlines & JOIN real-gap/closed-status/non-joinable separation',
  commands: ['SMARTDIM', 'JOIN'],
  async run(ctx) {
    const { assert, recordStep } = ctx;

    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1280, height: 800 },
      enablePreview: false,
    });
    try {
      await ctx.startBlankViaRibbon(page);

      // 1. SMARTDIM without selection on a multi-part / overlapping-circles drawing: no premature warning
      await recordStep(
        'SMARTDIM clean start',
        'Multi-part + overlapping circles -> SMARTDIM with 0 selected -> clean pick prompt (no hole/contour warning)',
        'Enters SELECT mode with short guidance and no warning before picking',
        async () => {
          await ctx.submitCli(page, 'RECTANG');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '120,80');
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '30,40');
          await ctx.submitCli(page, '10');
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '35,40');
          await ctx.submitCli(page, '10');
          await ctx.submitCli(page, 'RECTANG');
          await ctx.submitCli(page, '200,0');
          await ctx.submitCli(page, '260,40');

          await ctx.submitCli(page, 'SMARTDIM');
          const st = await readState(page);
          assert(st.activeCommand?.name === 'SMARTDIM' && st.activeCommand?.mode === 'SELECT', `Expected SMARTDIM SELECT mode, got ${JSON.stringify(st.activeCommand)}`);
          const prompt = st.activeCommand.prompt || '';
          assert(/outline/i.test(prompt) && /preview/i.test(prompt), `Expected short pick+preview guidance, got: ${prompt}`);
          assert(!/overlapping|nested|cannot verify|separate outlines|gaps/i.test(prompt), `Premature warning before picking: ${prompt}`);
          await page.keyboard.press('Escape');

          return 'SMARTDIM without selection enters clean SELECT guidance with zero premature hole/contour warnings';
        },
      );

      await recordStep(
        'SMARTDIM on three closed parts',
        'Open Smart Dimension from Annotate, window one plate and preview',
        'Guide a single pick without offering All or reporting a gap',
        async () => {
          await ctx.startBlankViaRibbon(page);
          for (const x of [0, 155, 310]) {
            for (const input of ['RECTANG', `${x},0`, `${x + 100},70`, 'CIRCLE', `${x + 23},35`, '8']) {
              await ctx.submitCli(page, input);
            }
          }
          await ctx.submitCli(page, 'ZE');
          await page.locator('[data-ribbon-tab="annotate"]').click();
          await page.locator('[data-ribbon-cmd="SMARTDIM"]').first().click();
          const prompt = await page.getByTestId('cli-prompt').innerText();
          assert(/one part.*holes/i.test(prompt) && !/gaps/i.test(prompt), prompt);
          const chip = text => page.locator('.cli-opt-chip').filter({ hasText: text });
          assert(await chip(/^All$/).count() === 0, 'All cannot produce a single-part layout');
          const box = await page.getByTestId('cad-viewport').boundingBox();
          const move = async (x, y) => {
            const pos = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.worldToScreen(x, y, 0), [x, y]);
            await page.mouse.move(box.x + pos.x, box.y + pos.y, { steps: 6 });
          };
          await move(142, 82);
          await page.mouse.down();
          await move(268, -12);
          await page.mouse.up();
          await chip(/^Done$/).click();
          assert((await readDocDetail(page)).dims.length === 0, 'Preview should not change the drawing');
          await chip(/^Apply$/).click();
          const count = (await readDocDetail(page)).dims.length;
          assert(count >= 3, 'Expected dimensions for the middle plate');
          await page.keyboard.press('Control+z');
          assert((await readDocDetail(page)).dims.length === 0, 'Undo must remove the entire set');
          await page.keyboard.press('Control+y');
          assert((await readDocDetail(page)).dims.length === count, 'Redo must restore the set');
          return 'One window pick, preview, apply, undo and redo';
        },
      );

      // 2. SMARTDIM on a small cutout: follows dimStyle, adds 0 centerlines, never auto-zooms
      await recordStep(
        'SMARTDIM style/zoom/centerlines',
        '50x30 cutout + hole -> SMARTDIM -> APPLY -> zoom unchanged, 0 centerlines, active dimStyle kept',
        'No auto-zoom, no SmartDim-* shrunk style, no unwanted CENTER lines',
        async () => {
          await ctx.startBlankViaRibbon(page);
          await ctx.submitCli(page, 'RECTANG');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '50,30');
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '25,15');
          await ctx.submitCli(page, '5');

          const before = await readDocDetail(page);
          await ctx.submitCli(page, 'SMARTDIM');
          const duringPreview = await readDocDetail(page);
          assert(
            Math.abs(duringPreview.zoom - before.zoom) <= before.zoom * 0.01 + 1e-6,
            `SMARTDIM preview auto-zoomed: before=${before.zoom} during=${duringPreview.zoom}`,
          );

          await ctx.submitCli(page, 'APPLY');
          const after = await readDocDetail(page);
          assert(
            Math.abs(after.zoom - before.zoom) <= before.zoom * 0.01 + 1e-6,
            `SMARTDIM APPLY auto-zoomed: before=${before.zoom} after=${after.zoom}`,
          );
          assert(after.centerEntities === 0, `SMARTDIM added unwanted CENTER lines: ${after.centerEntities}`);
          assert(!after.dimStyleNames.some((n) => /^SmartDim-/i.test(n)), `SMARTDIM created shrunk style: ${JSON.stringify(after.dimStyleNames)}`);
          assert(after.dimStyle.textHeight === before.dimStyle.textHeight, `SMARTDIM mutated dimStyle.textHeight: ${before.dimStyle.textHeight} -> ${after.dimStyle.textHeight}`);
          assert(after.dims.length >= 3, `Expected SMARTDIM dimensions created, got ${after.dims.length}`);
          for (const d of after.dims) {
            assert(d.styleName === before.dimStyle.name, `Dimension styleName mismatch: expected ${before.dimStyle.name}, got ${d.styleName}`);
          }

          return 'SMARTDIM preserved camera zoom, followed active dimStyle, and added 0 unwanted centerlines';
        },
      );

      // 3. JOIN mixed selection (4-line closed rect + 2 circles): reports closed polyline + circles separately, never "gap"
      await recordStep(
        'JOIN mixed closed + circles',
        'Closed 4-line rect + 2 circles -> SELECTALL -> JOIN (EN & DA)',
        'Says 1 closed polyline, separates 2 circles, never mentions gap, 0 gap markers',
        async () => {
          await ctx.startBlankViaRibbon(page);
          for (const [a, b] of [
            ['0,0', '100,0'],
            ['100,0', '100,60'],
            ['100,60', '0,60'],
            ['0,60', '0,0'],
          ]) {
            await ctx.submitCli(page, 'LINE');
            await ctx.submitCli(page, a);
            await ctx.submitCli(page, b);
            await page.keyboard.press('Escape');
          }
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '25,30');
          await ctx.submitCli(page, '5');
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '75,30');
          await ctx.submitCli(page, '5');

          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');
          const st = await readState(page);
          const bar = await readOutcomeBar(page);
          assert(bar && bar.cmd === 'JOIN', `Expected JOIN outcome bar, got ${JSON.stringify(bar)}`);
          assert(/1 closed polyline/i.test(bar.text), `Expected closed polyline status: ${bar.text}`);
          assert(/2 circles cannot be joined/i.test(bar.text), `Expected separate circle note: ${bar.text}`);
          assert(!/gap/i.test(bar.text), `Must NOT say gap for circles: ${bar.text}`);
          assert(st.uxMarkers.length === 0, `Expected 0 gap markers, got ${st.uxMarkers.length}`);

          // Undo and verify Danish wording too
          await page.keyboard.press('Control+z');
          await selectLanguage(page, 'da');
          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');
          const barDa = await readOutcomeBar(page);
          assert(barDa && /1 lukket polylinje/i.test(barDa.text), `Expected Danish closed polyline text: ${barDa?.text}`);
          assert(/2 cirkler kan ikke samles/i.test(barDa.text), `Expected Danish circle note: ${barDa?.text}`);
          assert(!/mellemrum|gab/i.test(barDa.text), `Danish message must NOT say gap for circles: ${barDa?.text}`);
          await selectLanguage(page, 'en');

          return 'JOIN reported closed polyline and listed circles separately in EN and DA with zero false gap claims';
        },
      );

      // 4. JOIN real 0.4 mm self-gap in contour + circle -> marks gap -> 1-click close -> Ctrl+Z restores
      await recordStep(
        'JOIN 0.4 mm self-gap + 1-click close',
        '4 lines with 0.4 mm opening + circle -> JOIN -> click Close 0.4 mm gap -> closed=true -> Ctrl+Z',
        'Marks 0.4 mm gap, separates circle, 1-click closes polyline, single Undo reopens',
        async () => {
          await ctx.startBlankViaRibbon(page);
          for (const [a, b] of [
            ['0,0', '100,0'],
            ['100,0', '100,60'],
            ['100,60', '0,60'],
            ['0,60', '0,0.4'],
          ]) {
            await ctx.submitCli(page, 'LINE');
            await ctx.submitCli(page, a);
            await ctx.submitCli(page, b);
            await page.keyboard.press('Escape');
          }
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '50,30');
          await ctx.submitCli(page, '6');

          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');
          const st1 = await readState(page);
          const bar1 = await readOutcomeBar(page);
          assert(bar1 && /1 open polyline/i.test(bar1.text), `Expected open polyline status: ${bar1?.text}`);
          assert(/0\.4 mm/i.test(bar1.text), `Expected 0.4 mm gap in summary: ${bar1?.text}`);
          assert(/1 circle cannot be joined/i.test(bar1.text), `Expected circle note: ${bar1?.text}`);
          assert(st1.uxMarkers.length === 2, `Expected 2 gap markers on 0.4 mm opening, got ${st1.uxMarkers.length}`);
          assert(bar1.buttons.some((b) => b.testId === 'outcome-join-gap-btn'), `Expected 1-click close button: ${JSON.stringify(bar1.buttons)}`);

          await page.getByTestId('outcome-join-gap-btn').click();
          const detailAfter = await readDocDetail(page);
          const stAfter = await readState(page);
          assert(detailAfter.polylines.length === 1 && detailAfter.polylines[0].closed === true, `Expected closed polyline after 1-click close, got ${JSON.stringify(detailAfter.polylines)}`);
          assert(stAfter.uxMarkers.length === 0, `Gap markers must clear after closing, got ${stAfter.uxMarkers.length}`);

          await page.keyboard.press('Control+z');
          const detailUndo = await readDocDetail(page);
          assert(detailUndo.polylines.length === 1 && detailUndo.polylines[0].closed === false, `Expected single Ctrl+Z to reopen polyline, got ${JSON.stringify(detailUndo.polylines)}`);

          return 'JOIN detected 0.4 mm contour opening, marked gap, closed in 1 click, and restored on single Ctrl+Z';
        },
      );

      // 5. JOIN with only non-joinable objects (2 circles): no gap wording, no dead end
      await recordStep(
        'JOIN circles only (no dead end)',
        '2 circles -> SELECTALL -> JOIN -> click Select objects -> enters JOIN SELECT',
        'Explains circles cannot be joined and offers 1-click recovery into JOIN SELECT',
        async () => {
          await ctx.startBlankViaRibbon(page);
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '20,20');
          await ctx.submitCli(page, '5');
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '60,20');
          await ctx.submitCli(page, '5');

          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');
          const bar = await readOutcomeBar(page);
          assert(bar && /circles cannot be joined/i.test(bar.text), `Expected circles cannot be joined, got: ${bar?.text}`);
          assert(!/gap|touching endpoints/i.test(bar.text), `Must not claim gap for circles: ${bar.text}`);
          assert(bar.buttons.some((b) => b.testId === 'outcome-join-pick-btn'), `Expected Select objects button: ${JSON.stringify(bar.buttons)}`);

          await page.getByTestId('outcome-join-pick-btn').click();
          const pickState = await readState(page);
          assert(pickState.activeCommand?.name === 'JOIN' && pickState.activeCommand?.mode === 'SELECT', `Expected JOIN SELECT mode, got ${JSON.stringify(pickState.activeCommand)}`);
          await page.keyboard.press('Escape');

          return 'JOIN on circles explains clearly with zero gap claims and recovers cleanly via Select objects';
        },
      );

      // 6. JOIN on 100x40x100 U-shape alone or with circles continues to SELECT so user can pick the closing line
      await recordStep(
        'JOIN U-shape continues picking (alone & with circles)',
        '100x40x100 U-shape (+ circle) -> click U -> JOIN -> stays in SELECT -> click closing line -> Enter -> closed polyline',
        'No false 40 mm gap error; U-shape stays selected (alone & with circle); picking closing line yields 1 closed polyline',
        async () => {
          await ctx.startBlankViaRibbon(page);
          await ctx.submitCli(page, 'PLINE');
          await ctx.submitCli(page, '0,100');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '40,0');
          await ctx.submitCli(page, '40,100');
          await page.keyboard.press('Enter');

          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '40,100');
          await ctx.submitCli(page, '0,100');
          await page.keyboard.press('Escape');

          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '20,50');
          await ctx.submitCli(page, '6');

          await ctx.submitCli(page, 'ZOOM');
          await ctx.submitCli(page, 'E');
          await ctx.waitRaf(page);

          const clickWorld = async (wx, wy, opts = {}) => {
            const pt = await ctx.worldToPagePoint(page, wx, wy);
            await page.mouse.move(pt.x, pt.y);
            await ctx.waitRaf(page);
            await page.mouse.click(pt.x, pt.y, opts);
            await ctx.waitRaf(page);
          };

          // A) Click U-shape left leg alone -> JOIN -> stays in SELECT (not stopped with "40 mm gap")
          await clickWorld(0, 50);
          const sel1 = await readState(page);
          assert(sel1.selectionIds.length === 1, `Expected 1 U-shape selected, got ${sel1.selectionIds.length}`);

          await ctx.submitCli(page, 'JOIN');
          const stU = await readState(page);
          assert(
            stU.activeCommand?.name === 'JOIN' && stU.activeCommand?.mode === 'SELECT',
            `Expected JOIN SELECT on U-shape, got ${JSON.stringify(stU.activeCommand)}`,
          );
          assert(stU.uxMarkers.length === 0, `Expected 0 gap markers on U-shape, got ${stU.uxMarkers.length}`);
          const barU = await readOutcomeBar(page);
          assert(!barU || !/40 mm gap/i.test(barU.text), `U-shape must not be flagged as 40 mm gap: ${JSON.stringify(barU)}`);

          // Click the closing top line inside JOIN SELECT and confirm with Enter -> 1 closed polyline
          await clickWorld(20, 100);
          await page.keyboard.press('Enter');
          await ctx.waitRaf(page);
          const barClosed = await readOutcomeBar(page);
          assert(barClosed && /1 closed polyline/i.test(barClosed.text), `Expected 1 closed polyline, got ${JSON.stringify(barClosed)}`);

          // Undo and test B) U-shape + circle -> JOIN -> stays in SELECT keeping U-shape selected -> click top line -> closed
          await page.keyboard.press('Control+z');
          await ctx.waitRaf(page);
          await page.keyboard.press('Escape');
          await clickWorld(0, 50);
          await clickWorld(26, 50);
          const selMixed = await readState(page);
          assert(selMixed.selectionIds.length === 2, `Expected U-shape + circle selected (2), got ${selMixed.selectionIds.length}`);

          await ctx.submitCli(page, 'JOIN');
          const stMixed = await readState(page);
          assert(
            stMixed.activeCommand?.name === 'JOIN' && stMixed.activeCommand?.mode === 'SELECT',
            `Expected JOIN SELECT on U-shape + circle, got ${JSON.stringify(stMixed.activeCommand)}`,
          );
          assert(
            stMixed.selectionIds.length === 1,
            `Expected U-shape kept selected (1 object), got selectionIds=${JSON.stringify(stMixed.selectionIds)}`,
          );
          await clickWorld(20, 100);
          await page.keyboard.press('Enter');
          await ctx.waitRaf(page);
          const barClosed2 = await readOutcomeBar(page);
          assert(barClosed2 && /1 closed polyline/i.test(barClosed2.text), `Expected 1 closed polyline after mixed pick, got ${JSON.stringify(barClosed2)}`);

          return 'JOIN kept U-shape in SELECT mode (alone and with circle) and closed cleanly when closing line was clicked';
        },
      );

      // 7. JOIN on 0.4 mm near-closed single contour offers both 1-click close and Select more objects
      await recordStep(
        'JOIN 0.4 mm single contour offers close or pick more',
        'Single polyline with 0.4 mm opening -> JOIN -> shows Close 0.4 mm gap + Select more objects -> click Select more objects',
        'Offers 1-click close AND Select more objects keeping the contour selected in JOIN SELECT',
        async () => {
          await ctx.startBlankViaRibbon(page);
          await ctx.submitCli(page, 'PLINE');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '100,0');
          await ctx.submitCli(page, '100,60');
          await ctx.submitCli(page, '0,60');
          await ctx.submitCli(page, '0,0.4');
          await page.keyboard.press('Enter');

          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');
          const bar = await readOutcomeBar(page);
          assert(bar && /0\.4 mm/i.test(bar.text), `Expected 0.4 mm gap message, got ${JSON.stringify(bar)}`);
          assert(bar.buttons.some((b) => b.testId === 'outcome-join-gap-btn'), `Missing Close gap button: ${JSON.stringify(bar.buttons)}`);
          assert(bar.buttons.some((b) => b.testId === 'outcome-join-pick-btn'), `Missing Select more objects button: ${JSON.stringify(bar.buttons)}`);

          await page.getByTestId('outcome-join-pick-btn').click();
          const st = await readState(page);
          assert(st.activeCommand?.name === 'JOIN' && st.activeCommand?.mode === 'SELECT', `Expected JOIN SELECT after Select more objects, got ${JSON.stringify(st.activeCommand)}`);
          assert(st.selectionIds.length === 1, `Expected contour to remain selected (1), got ${st.selectionIds.length}`);
          assert(st.uxMarkers.length === 0, `Expected gap markers cleared when picking more, got ${st.uxMarkers.length}`);
          await page.keyboard.press('Escape');

          return 'JOIN offered both 1-click close and Select more objects on 0.4 mm contour while preserving selection';
        },
      );

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }

    return 'SMARTDIM and JOIN guidance, scaling, closure, and gap workflows passed';
  },
};
