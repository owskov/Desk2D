/**
 * gns-maal-tekst-02: dimensions, text, tables and hatching in the real app, mouse-first.
 * - Every dimension type shows the expected number on the canvas; an attached dimension follows SCALE.
 * - HATCH in a closed polyline of two vertices (a "D") has the exact area and follows the polyline.
 * - TABLE goes on the current layer (L1), not TEXT, and stays there after save and reopen (.f2d).
 * - The "Gap" mark of a failed HATCH click goes away with Esc, and is not shown in a new drawing.
 * - Pre-Export Check › Space them out never moves a dimension text onto a note or into the title block, reports
 *   clear only when it is, and one Ctrl+Z puts every moved text back.
 */
import { makeDShapeDxf, makeOpenOutlineDxf, makeSpacingNoteDxf } from '../../fixtures/annotation-review-dxf.mjs';

async function waitForCommand(page, name) {
  await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name, { timeout: 4000 });
}

async function waitForNoCommand(page) {
  try {
    await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 4000 });
  } catch {
    const st = await page.evaluate(() => { const s = window.__DESK2D_TEST__.getStateSummary(); return { cmd: s.activeCommand, logs: s.lastLogs.slice(-4) }; });
    throw new Error(`Timed out waiting for the command to finish: ${JSON.stringify(st)}`);
  }
}

/** Approximate box of a text entity (left aligned, 0.6 × height per character). */
const textBox = (t) => ({ minX: t.position.x, maxX: t.position.x + t.text.length * t.height * 0.6, minY: t.position.y, maxY: t.position.y + t.height });
/** Box of a dimension's label, centred on its text point (0.72 × height per character, as Desk2D estimates it). */
const labelBox = (textPos, label, th) => {
  const w = th * Math.max(3.5, Math.max(3, label.length) * 0.72);
  return { minX: textPos.x - w / 2, maxX: textPos.x + w / 2, minY: textPos.y - th * 0.7, maxY: textPos.y + th * 0.7 };
};
const overlaps = (a, b) => a.maxX > b.minX && a.minX < b.maxX && a.maxY > b.minY && a.minY < b.maxY;

export default {
  id: 'annotation_review',
  title: 'Dimension facit on the canvas, table on the current layer, HATCH gap mark and D-shape area, Space them out keeps clear of notes and title block',
  commands: ['DIMLINEAR', 'DIMALIGNED', 'DIMANGULAR', 'DIMRADIUS', 'DIMDIAMETER', 'DIMARC', 'DIMORDINATE', 'DIMCONTINUE', 'TABLE', 'HATCH', 'PREEXPORTAUDIT'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const clickWorld = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
      };
      const cli = async (...inputs) => { for (const input of inputs) await ctx.submitCli(page, input); await key('Escape'); };
      const openDxf = async (name, text) => {
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
        await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')), name, { timeout: 8000 });
        await waitRaf(page);
      };
      const gapMarks = async () => ((await state()).uxMarkers ?? []).filter((m) => m.kind === 'gap');
      try {
        await ctx.startBlankViaRibbon(page);

        await recordStep('Dimension facit on the canvas', 'Command line DIM* > canvas clicks > SCALE', `Typed + mouse, ${viewport.width}`, async () => {
          const watch = () => page.evaluate(() => {
            window.reviewDrawnText = [];
            for (const canvas of document.querySelectorAll('[data-testid="cad-scene-canvas"]')) {
              const c2d = canvas.getContext('2d');
              if (c2d.__reviewWrapped) continue;
              const fillText = c2d.fillText.bind(c2d);
              c2d.fillText = (...args) => { window.reviewDrawnText.push(String(args[0])); window.reviewDrawnText = window.reviewDrawnText.slice(-400); fillText(...args); };
              c2d.__reviewWrapped = true;
            }
          });
          /** Text the canvas draws after a fresh view of the window (a zoom repaints everything). */
          const drawn = async (win) => {
            await watch();
            await page.evaluate(() => { window.reviewDrawnText = []; });
            await cli('ZOOM', 'W', ...win);
            await waitRaf(page);
            await waitRaf(page);
            return page.evaluate(() => window.reviewDrawnText.join(' | '));
          };
          await cli('DIMLINEAR', '0,0', '30,40', '15,-10');
          await cli('DIMLINEAR', '0,0', '30,40', '-10,20');
          await cli('DIMALIGNED', '0,0', '30,40', '0,10');
          await cli('DIMANGULAR', '200,0', '300,0', '300,100', '260,20');
          await cli('CIRCLE', '500,0', '25');
          await cli('ARC', 'C', '700,0', '750,0', '700,50');
          await cli('DIMLINEAR', '0,-200', '40,-200', '20,-210');
          await cli('DIMCONTINUE', '100,-200', '');
          await cli('DIMORDINATE', '120,45', '120,80');
          await cli('ZOOM', 'W', '-60,-260', '800,120');
          await ctx.submitCli(page, 'DIMRADIUS');
          await clickWorld(525, 0);
          await clickWorld(560, 20);
          await key('Escape');
          await ctx.submitCli(page, 'DIMDIAMETER');
          await clickWorld(500, 25);
          await clickWorld(540, 60);
          await key('Escape');
          await ctx.submitCli(page, 'DIMARC');
          await clickWorld(700 + 50 * Math.SQRT1_2, 50 * Math.SQRT1_2);
          await clickWorld(745, 45);
          await key('Escape');
          await waitForNoCommand(page);
          const text = await drawn(['-60,-260', '800,121']);
          for (const want of ['30.00', '40.00', '50.00', '45.00°', 'R25.00', 'Ø50.00', '78.54', '60.00', 'X=120.00']) {
            assert(text.includes(want), `The canvas does not show ${want}: ${text.slice(0, 400)}`);
          }
          // Geometry changes: a dimension placed by clicking a line's ends follows when the line is scaled.
          await cli('LINE', '0,-400', '100,-400', '');
          await cli('ZOOM', 'W', '-40,-460', '200,-360');
          await ctx.submitCli(page, 'DIMLINEAR');
          await clickWorld(0, -400);
          await clickWorld(100, -400);
          await clickWorld(50, -420);
          await key('Escape');
          let doc = await getActiveDoc(page);
          const line = doc.entities.find((e) => e.type === 'line' && e.p1.y === -400);
          const dim = doc.entities[doc.entities.length - 1];
          assert(dim.type === 'dimension' && dim.assocRef1?.entityId === line.id, 'The clicked dimension is not attached to the line');
          await clickWorld(70, -400);
          await ctx.submitCli(page, 'SCALE');
          await ctx.submitCli(page, '0,-400');
          await ctx.submitCli(page, '1.5');
          await key('Escape');
          const after = await drawn(['-40,-460', '200,-359']);
          assert(after.includes('150.00'), `The attached dimension did not follow SCALE 1.5 to 150.00: ${after.slice(0, 300)}`);
          return 'Canvas shows 30/40/50, 45°, R25, Ø50, ⌒78.54, chain 40+60, X=120; attached dimension 100 → 150 after SCALE 1.5';
        });

        await recordStep('Table on the current layer', 'Ribbon > Annotate > Table > Place on Canvas > click', `Canvas placement, ${viewport.width}`, async () => {
          await ctx.startBlankViaRibbon(page);
          await cli('-LAYER', 'M', 'L1');
          await key('Escape');
          assert((await state()).activeLayer === 'L1', `L1 should be the current layer (got ${(await state()).activeLayer})`);
          await clickRibbonTab(page, 'Annotate');
          await clickRibbonTool(page, /^Table$/i);
          await page.waitForSelector('.modal-card', { timeout: 3000 });
          await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
          await waitForCommand(page, 'PLACEENTITIES');
          await clickWorld(50, 50);
          await waitForNoCommand(page);
          const doc = await getActiveDoc(page);
          const tables = doc.entities.filter((e) => e.type === 'table');
          assert(tables.length === 1, `Expected one table (got ${tables.length})`);
          assert(tables[0].layer === 'L1', `The table must go on the current layer L1, not ${tables[0].layer}`);
          // Saved and opened again as .f2d: still on L1.
          const saved = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
          await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'table-layer.f2d', mimeType: 'application/json', buffer: Buffer.from(saved) });
          await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('table-layer'), null, { timeout: 8000 });
          const reopened = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table');
          assert(reopened.length === 1 && reopened[0].layer === 'L1', `After .f2d reopen the table is on ${reopened.map((t) => t.layer)}`);
          return 'Table placed with L1 current lands on L1, also after .f2d save and reopen';
        });

        await recordStep('HATCH gap mark goes with Esc', 'Command line HATCH > click in an open outline > Esc > New', `Verb-first, mouse, ${viewport.width}`, async () => {
          await openDxf('open-outline.dxf', makeOpenOutlineDxf());
          await cli('ZOOM', 'W', '-40,-40', '140,140');
          await ctx.submitCli(page, 'HATCH');
          await clickWorld(50, 50);
          const marks = await gapMarks();
          assert(marks.length > 0 && /Gap/.test(marks[0].label ?? ''), `A failed HATCH click should mark the gap (got ${JSON.stringify(marks)})`);
          assert((await state()).activeCommand?.name === 'HATCH', 'HATCH keeps running after the failed click');
          await key('Escape');
          await waitForNoCommand(page);
          assert((await gapMarks()).length === 0, `The Gap mark stayed after Esc: ${JSON.stringify(await gapMarks())}`);
          assert((await page.getByTestId('outcome-hatch-bridge-btn').count()) === 0, 'The gap warning and its Close gap button stayed after Esc');

          // Again, then a new drawing instead of Esc: nothing of it is shown there.
          await ctx.submitCli(page, 'HATCH');
          await clickWorld(50, 50);
          assert((await gapMarks()).length > 0, 'Second failed click should mark the gap again');
          await ctx.startBlankViaRibbon(page);
          assert((await gapMarks()).length === 0, `The Gap mark is shown in a new drawing: ${JSON.stringify(await gapMarks())}`);
          return 'Gap marked after the failed click; Esc removes mark and warning; a new drawing shows no mark';
        });

        await recordStep('HATCH in a closed "D" polyline', 'Command line HATCH > click inside > Properties › Area', `Verb-first, mouse, ${viewport.width}`, async () => {
          await openDxf('d-shape.dxf', makeDShapeDxf());
          await cli('ZOOM', 'W', '-20,-20', '120,70');
          const pl = (await getActiveDoc(page)).entities.find((e) => e.type === 'polyline');
          assert(pl?.vertices.length === 2 && pl.closed, 'The fixture should open as a closed polyline of two vertices');
          await ctx.submitCli(page, 'HATCH');
          await clickWorld(50, 10);
          await key('Enter');
          await key('Escape');
          const hatch = (await getActiveDoc(page)).entities.find((e) => e.type === 'hatch');
          assert(hatch, 'HATCH made no hatch in the D');
          assert(JSON.stringify(hatch.associativeIds) === JSON.stringify([pl.id]), `The hatch should follow the polyline (got ${JSON.stringify(hatch.associativeIds)})`);
          await clickWorld(50, 10);
          const row = page.locator('.prop-kv', { has: page.locator('span', { hasText: /^Area$/ }) }).first();
          if (!(await row.isVisible())) {
            const rail = page.locator('[data-testid="props-edge-rail"] button');
            if (await rail.isVisible()) await rail.click();
          }
          await row.waitFor({ state: 'visible', timeout: 5000 });
          const shown = (await row.locator('strong').innerText()).trim();
          assert(/^3926\.99\s*mm²$/.test(shown), `Properties › Area of the hatch must be π·50²/2 = 3926.99 mm² (got "${shown}")`);
          const flyoutClose = page.locator('aside.props-dock.dock-flyout > .dock-header button.dock-close').first();
          if (await flyoutClose.isVisible()) await flyoutClose.click();
          await key('Escape');
          return `Hatch in the D: Properties › Area ${shown}, associative with the polyline`;
        });

        for (const titleBlock of [false, true]) {
          await recordStep(`Space them out keeps clear of ${titleBlock ? 'the title block' : 'a note'}`, 'Ribbon > Tools > Pre-Export Check > Space them out > Ctrl+Z', `Visible outcome, ${viewport.width}`, async () => {
            const name = titleBlock ? 'spacing-title-block.dxf' : 'spacing-note.dxf';
            await openDxf(name, makeSpacingNoteDxf({ titleBlock }));
            await cli('ZOOM', 'E');
            const before = await getActiveDoc(page);
            const depth = (await state()).undoDepth;
            await clickRibbonTab(page, 'Tools');
            await clickRibbonTool(page, /^Pre-Export Check$/i);
            const row = page.getByTestId('preflight-dimOverlap');
            await row.waitFor({ state: 'visible', timeout: 4000 });
            assert((await row.locator('.preflight-badge').innerText()).trim() === '1', 'The two overlapping dimension texts are not reported');
            await row.getByRole('button', { name: 'Space them out' }).click();
            await waitRaf(page);
            const after = await getActiveDoc(page);
            const dims = after.entities.filter((e) => e.type === 'dimension');
            const note = after.entities.find((e) => e.type === 'text');
            const th = after.dimStyles?.find((s) => s.name === dims[0].styleName)?.textHeight ?? after.dimStyle.textHeight;
            const label = (d) => (d.p2.x === 90 ? '90.00' : '100.00');
            for (const d of dims) {
              assert(!overlaps(labelBox(d.textPos, label(d), th), textBox(note)), `${label(d)} was moved onto the note: ${JSON.stringify(d.textPos)}`);
              if (titleBlock) {
                const tb = after.entities.find((e) => e.type === 'insert');
                const box = { minX: tb.position.x, maxX: tb.position.x + 120, minY: tb.position.y, maxY: tb.position.y + 30 };
                assert(!overlaps(labelBox(d.textPos, label(d), th), box), `${label(d)} was moved into the title block: ${JSON.stringify(d.textPos)}`);
              }
            }
            const moved = dims.filter((d) => JSON.stringify(d.textPos) !== JSON.stringify(before.entities.find((b) => b.id === d.id)?.textPos));
            assert(moved.length === 1, `Exactly one dimension text should move (got ${moved.length})`);
            const badge = (await row.locator('.preflight-badge').innerText()).trim();
            assert(badge === '✓', `Pre-Export must show the overlap as solved once it is clear (badge "${badge}")`);
            assert((await state()).undoDepth === depth + 1, 'Space them out must be one undo step');
            await page.locator('canvas').first().hover();
            await key('Control+z');
            const undone = await getActiveDoc(page);
            for (const d of undone.entities.filter((e) => e.type === 'dimension')) {
              const orig = before.entities.find((b) => b.id === d.id);
              assert(JSON.stringify(d.textPos) === JSON.stringify(orig.textPos), `One Ctrl+Z did not put ${label(d)} back`);
            }
            await page.locator('[data-tool-panel="preflight"] .tool-dock-close').click();
            await page.waitForFunction(() => !document.querySelector('[data-tool-panel="preflight"]'), null, { timeout: 3000 });
            return `Moved text clear of the note${titleBlock ? ' and the title block' : ''} to y=${moved[0].textPos.y}; check clear; one Ctrl+Z restores`;
          });
        }
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
