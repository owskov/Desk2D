/**
 * Suite 08 · 8.G[regions_boolean_curves] — Regions, 2D Booleans & Specialty Curves (L3, mouse-first).
 *
 * Covers every command of the group (REGION, UNION, SUBTRACT, INTERSECT, GRADIENT, SUPERHATCH, HELIX,
 * SKETCH, SPLINECV, ELLIPSEARC, BLEND) along the 7 points of README.md and the owner checklist in the
 * group's internal review (terrace + tree hole, bed ∩ sprinkler, pool gradient, path blend …).
 * Synthetic geometry only (no customer drawings).
 */

const GROUP_CMDS = [
  ['insert', 'REGION'],
  ['insert', 'UNION'],
  ['insert', 'SUBTRACT'],
  ['insert', 'INTERSECT'],
  ['insert', 'GRADIENT'],
  ['insert', 'SUPERHATCH'],
  ['draw', 'HELIX'],
  ['draw', 'SKETCH'],
  ['draw', 'SPLINECV'],
  ['draw', 'ELLIPSEARC'],
  ['draw', 'BLEND'],
];

function polyArea(loop) {
  let s = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) s += loop[j].x * loop[i].y - loop[i].x * loop[j].y;
  return s / 2;
}
/** Region/fill area: outer minus holes (loops are CCW outers + CW holes, or mixed — use even-odd by size). */
function loopsArea(loops) {
  const abs = loops.map((l) => Math.abs(polyArea(l))).sort((a, b) => b - a);
  return abs.length ? abs[0] - abs.slice(1).reduce((a, b) => a + b, 0) : 0;
}

export default {
  id: 'regions_boolean_curves',
  title: 'Regions, booleans, fills & curves: Ribbon reach, verb/noun-first, ghosts, correct geometry, errors, Esc/Undo',
  commands: GROUP_CMDS.map(([, c]) => c),
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const active = async () => (await summary()).activeCommand;
    const lastLogs = async () => (await summary()).lastLogs.join('\n');
    const ents = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);
    const clickW = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const hoverW = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x - 4, p.y - 4);
      await waitRaf(page);
      await page.mouse.move(p.x, p.y);
      await page.waitForTimeout(140); // fill-area hover detection is time-throttled (90 ms)
      await page.mouse.move(p.x + 1, p.y + 1);
      await waitRaf(page);
    };
    /** Non-empty overlay (ghost) pixels inside a world-space box. */
    const ghostPixels = async (x0, y0, x1, y1) => {
      const a = await worldToPagePoint(page, x0, y0);
      const b = await worldToPagePoint(page, x1, y1);
      return page.evaluate(({ a, b }) => {
        const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
        if (!ov) return 0;
        const r = ov.getBoundingClientRect();
        const k = ov.width / r.width;
        const x = Math.round((Math.min(a.x, b.x) - r.left) * k);
        const y = Math.round((Math.min(a.y, b.y) - r.top) * k);
        const w = Math.max(1, Math.round(Math.abs(b.x - a.x) * k));
        const h = Math.max(1, Math.round(Math.abs(b.y - a.y) * k));
        const d = ov.getContext('2d').getImageData(x, y, w, h).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++;
        return n;
      }, { a, b });
    };
    const fresh = async (zoom) => {
      await ctx.startBlankViaRibbon(page);
      if (zoom) {
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, `${zoom[0]},${zoom[1]}`);
        await submitCli(page, `${zoom[2]},${zoom[3]}`);
      }
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const rect = async (x0, y0, x1, y1) => {
      await submitCli(page, 'RECTANG');
      await submitCli(page, `${x0},${y0}`);
      await submitCli(page, `${x1},${y1}`);
    };
    const circle = async (cx, cy, r) => {
      await submitCli(page, 'CIRCLE');
      await submitCli(page, `${cx},${cy}`);
      await submitCli(page, String(r));
    };
    const line = async (x0, y0, x1, y1) => {
      await submitCli(page, 'LINE');
      await submitCli(page, `${x0},${y0}`);
      await submitCli(page, `${x1},${y1}`);
      await submitCli(page, '');
    };
    /** Click the group's Ribbon button: Insert › Fills & Regions, or Home › Draw ▾ slide-out. */
    const ribbon = async (where, cmd) => {
      // Esc only ends a running command; it would also clear a noun-first selection, which a user keeps.
      if ((await active()) !== null) await page.keyboard.press('Escape');
      if (where === 'draw') {
        await clickRibbonTab(page, 'Home');
        await page.locator('[data-testid="ribbon-draw-more"]').click();
        const btn = page.locator(`[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="${cmd}"]`);
        await btn.waitFor({ state: 'visible', timeout: 3000 });
        await btn.click();
      } else {
        await clickRibbonTab(page, 'Insert');
        const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
        await btn.waitFor({ state: 'visible', timeout: 3000 });
        await btn.click();
      }
      await waitRaf(page);
    };
    const chip = async (re) => {
      await page.locator('.cli-opt-chip', { hasText: re }).first().click();
      await waitRaf(page);
    };
    const enter = async () => {
      await submitCli(page, '');
      await waitRaf(page);
    };
    /** One Ctrl+Z, exactly as the result messages tell the user (typed UNDO is AutoCAD's multi-step prompt). */
    const undo = async () => {
      await page.keyboard.press('Escape');
      await page.locator('[data-testid="cad-overlay-canvas"]').focus().catch(() => {});
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };

    try {
      // 1. Every command has a visible Ribbon button that starts it (Preview ON); Esc leaves nothing behind.
      await recordStep('Regions & Curves', 'Home › Draw ▾ / Insert › Fills & Regions', 'Ribbon reach (all 11)', async () => {
        await fresh();
        for (const [where, cmd] of GROUP_CMDS) {
          await ribbon(where, cmd);
          if (cmd === 'SUPERHATCH') {
            await page.waitForSelector('[data-testid="sh-fill-canvas"]', { timeout: 3000 });
            const m = await inspectOpenModalForDeadEnd(page);
            assert(!m.isDeadEnd, `SuperHatch dialog is a dead end: ${JSON.stringify(m)}`);
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          } else {
            const a = await active();
            assert(a?.name === cmd, `Ribbon ${cmd} did not start ${cmd} (active: ${JSON.stringify(a)})`);
            assert(a.prompt && a.prompt.length > 10, `${cmd} gives no prompt`);
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            assert((await active()) === null, `Esc did not cancel ${cmd}`);
          }
        }
        assert((await ents()).length === 0, 'Starting and cancelling the tools left objects behind');
        return `11/11 commands start from the Ribbon; Esc cancels each with 0 orphans`;
      });

      // 2. REGION: verb-first asks for shapes (explains what a region is), Enter converts; one Undo reverts;
      //    noun-first converts the selection at once.
      await recordStep('REGION', 'Insert › Region', 'Verb-first + Noun-first + Undo', async () => {
        await fresh([-50, -150, 450, 250]);
        await rect(0, 0, 100, 100);
        await circle(300, 50, 40);
        await ribbon('insert', 'REGION');
        const a = await active();
        assert(a?.name === 'REGION' && /region/i.test(a.prompt), `REGION did not ask for shapes: ${JSON.stringify(a)}`);
        await clickW(100, 50);
        await clickW(340, 50);
        await enter();
        let regions = await ents('region');
        assert(regions.length === 2, `REGION made ${regions.length} regions (expected 2)`);
        assert((await ents('polyline')).length === 0 && (await ents('circle')).length === 0, 'REGION left the source shapes');
        const areas = regions.map((r) => loopsArea(r.loops)).sort((x, y) => x - y);
        const depthBefore = (await summary()).undoDepth;
        assert(Math.abs(areas[1] - 10000) < 1 && Math.abs(areas[0] - Math.PI * 1600) / (Math.PI * 1600) < 0.01, `Wrong region areas ${areas}`);
        await undo();
        {
          const types = (await ents()).map((e) => e.type).join(',');
          assert((await ents('region')).length === 0 && (await ents('polyline')).length === 1 && (await ents('circle')).length === 1, `One Undo did not revert REGION (now: ${types}; undoDepth ${depthBefore}→${(await summary()).undoDepth}; logs: ${JSON.stringify((await summary()).lastLogs.slice(-3))})`);
        }
        // Noun-first: click the square (no command), then the Ribbon button.
        await clickW(100, 50);
        assert((await summary()).selectionIds.length === 1, 'Could not select the square');
        await ribbon('insert', 'REGION');
        regions = await ents('region');
        assert(regions.length === 1 && (await active()) === null, 'Noun-first REGION did not convert the selection directly');
        return 'verb-first 2 shapes → 2 regions (10000 / π·40²); Undo restores; noun-first converts at once';
      });

      // 3. UNION: terrace parts (overlapping) with "Keep originals"; separate shapes become one region in 2 pieces.
      await recordStep('UNION', 'Insert › Union', 'Verb-first + Keep originals + separate shapes', async () => {
        await fresh([-50, -50, 950, 400]);
        await rect(0, 0, 400, 300);
        await rect(300, 0, 650, 180);
        await ribbon('insert', 'UNION');
        await chip(/Keep originals: Off/);
        assert((await page.locator('.cli-opt-chip', { hasText: /Keep originals: On/ }).count()) === 1, 'Keep originals chip did not switch on');
        await clickW(0, 150);
        await clickW(650, 90);
        await enter();
        const reg = await ents('region');
        assert(reg.length === 1 && Math.abs(loopsArea(reg[0].loops) - 165000) < 1, `UNION area wrong: ${reg.map((r) => loopsArea(r.loops))}`);
        assert((await ents('polyline')).length === 2, 'Keep originals: the two terrace parts were deleted');
        assert(/kept/i.test(await lastLogs()), 'UNION log does not say the originals were kept');
        // Separate shapes: one region with two pieces, and the log says so.
        await rect(800, 0, 900, 100);
        await ribbon('insert', 'UNION');
        await clickW(400, 250);
        await clickW(900, 50);
        await enter();
        assert(/2 separate pieces/.test(await lastLogs()), `UNION of separate shapes not explained: ${await lastLogs()}`);
        return 'L-terrace 165000 (16.5 m² in cm), originals kept; separate shapes → "2 separate pieces"';
      });

      // 4. SUBTRACT: wrong order is explained and changes nothing; base → hole cuts the tree hole; Undo.
      await recordStep('SUBTRACT', 'Insert › Subtract', 'Verb-first base→hole + wrong order + Undo', async () => {
        await fresh([-50, -50, 450, 350]);
        await rect(0, 0, 400, 300);
        await circle(150, 200, 40);
        await ribbon('insert', 'SUBTRACT');
        assert(/step 1 of 2/.test((await active())?.prompt ?? ''), 'SUBTRACT does not ask for the base first');
        await clickW(190, 200); // tree as base = wrong order
        await clickW(0, 150);
        await enter();
        assert(/Wrong order|Nothing would be left/i.test(await lastLogs()), `Wrong order not explained: ${await lastLogs()}`);
        assert((await ents('region')).length === 0 && (await ents()).length === 2, 'Wrong-order SUBTRACT changed the drawing');
        await ribbon('insert', 'SUBTRACT');
        await clickW(0, 150);
        await clickW(190, 200);
        await clickW(0, 150); // clicking the base again keeps it as the base
        await enter();
        const reg = await ents('region');
        const expected = 120000 - Math.PI * 1600;
        assert(reg.length === 1 && reg[0].loops.length === 2 && Math.abs(loopsArea(reg[0].loops) - expected) / expected < 0.002, `SUBTRACT did not cut the tree hole (regions ${reg.length}, loops ${reg[0]?.loops.length}, area ${reg[0] && loopsArea(reg[0].loops)}, all ${(await ents()).map((e) => e.type)}; logs: ${(await summary()).lastLogs.slice(-6).join(' | ')})`);
        await undo();
        assert((await ents('region')).length === 0 && (await ents()).length === 2, 'One Undo did not revert SUBTRACT');
        return `wrong order explained, nothing changed; terrace − tree = ${expected.toFixed(0)}; Undo restores`;
      });

      // 5. INTERSECT: noun-first on bed ∩ sprinkler (two circles here: exact lens area); no overlap explained.
      await recordStep('INTERSECT', 'Insert › Intersect', 'Noun-first + no-overlap error', async () => {
        await fresh([-150, -150, 450, 150]);
        await circle(0, 0, 100);
        await circle(100, 0, 100);
        await circle(350, 0, 30);
        await clickW(-100, 0);
        await clickW(200, 0);
        assert((await summary()).selectionIds.length === 2, 'Could not select the two circles');
        await ribbon('insert', 'INTERSECT');
        const reg = await ents('region');
        const lens = 2 * 10000 * Math.acos(0.5) - 50 * Math.sqrt(30000);
        assert(reg.length === 1 && Math.abs(loopsArea(reg[0].loops) - lens) / lens < 0.01, `INTERSECT area ${reg.map((r) => loopsArea(r.loops))} ≠ ${lens}`);
        assert((await ents('circle')).length === 1 && /replaced/.test(await lastLogs()), 'INTERSECT did not say the originals were replaced');
        // The result stays selected (so the user sees it); Esc clears it before a fresh verb-first pick.
        await page.keyboard.press('Escape');
        assert((await summary()).selectionIds.length === 0, 'Esc did not clear the selection');
        await ribbon('insert', 'INTERSECT');
        await clickW(50, 0);
        await clickW(380, 0);
        await enter();
        assert(/do not overlap/.test(await lastLogs()) && (await ents('region')).length === 1, `No-overlap INTERSECT not explained (regions ${(await ents('region')).length}; logs: ${(await summary()).lastLogs.slice(-6).join(' | ')})`);
        return `lens area ${lens.toFixed(0)} ±1%; originals replaced (said so); no overlap explained`;
      });

      // 6. GRADIENT: area outline + ghost before the click, Radial chip, sensible layer, associative (follows MOVE), Undo.
      await recordStep('GRADIENT', 'Insert › Gradient', 'Ghost before click + associative + error', async () => {
        await fresh([-50, -50, 450, 250]);
        await rect(0, 0, 300, 140);
        const poolId = (await ents('polyline'))[0].id;
        await ribbon('insert', 'GRADIENT');
        await hoverW(150, 70);
        assert((await ghostPixels(100, 40, 200, 100)) > 50, 'GRADIENT shows no fill preview before the click');
        await chip(/^Radial$/);
        await clickW(400, 200); // outside every closed area
        assert(/No closed|closed area/i.test(await lastLogs()) && (await ents('gradient')).length === 0, 'Click outside gave no guidance');
        await clickW(150, 70);
        await enter();
        const g = await ents('gradient');
        assert(g.length === 1 && g[0].gradientStyle === 'radial' && g[0].layer !== '0', `Gradient wrong: ${JSON.stringify(g[0] && { s: g[0].gradientStyle, l: g[0].layer })}`);
        assert((g[0].associativeIds ?? []).includes(poolId), 'Gradient is not associative to the pool outline');
        await clickW(300, 70);
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '50,0');
        const moved = (await ents('gradient'))[0];
        assert(Math.min(...moved.loops[0].map((p) => p.x)) > 49, 'Gradient did not follow the moved outline');
        return 'outline + ghost before click; Radial; layer ≠ 0; follows MOVE (associative); outside click explained';
      });

      // 7. SUPERHATCH: terrace with a tree hole — verb-first SUBTRACT, library item with live material list,
      //    fill selected, canvas fill with a NEW library symbol (ghost before click), own geometry as item, Undo.
      await recordStep('SUPERHATCH', 'Insert › SuperHatch', 'Library + own item + hole + Undo', async () => {
        await fresh([-40, -40, 700, 340]);
        await rect(0, 0, 400, 300);
        await circle(200, 150, 40);
        await circle(600, 150, 10); // the item we will draw ourselves
        await ribbon('insert', 'SUBTRACT');
        await clickW(400, 100);
        await clickW(240, 150);
        await enter();
        const region = (await ents('region'))[0];
        assert(region?.loops.length === 2, 'SUBTRACT did not make the terrace region with a hole');
        // Library item, fill the selected region.
        await clickW(400, 100);
        await ribbon('insert', 'SUPERHATCH');
        await page.waitForSelector('[data-testid="sh-tab-library"]', { timeout: 3000 });
        await page.locator('[data-testid="sh-tab-library"]').click();
        await page.locator('[data-testid="sh-search"]').fill('plant');
        await waitRaf(page);
        await page.locator('[data-testid="sh-card"]').first().click();
        await page.locator('[data-testid="sh-spacing-x"]').fill('20');
        await waitRaf(page);
        const result = await page.locator('[data-testid="sh-result"]').innerText();
        const m = /(\d+) × (\S+) \((\d+) whole \+ (\d+) cut\)/.exec(result);
        assert(m, `No live material list: "${result}"`);
        await page.locator('[data-testid="sh-fill-selected"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const first = (await ents('insert'));
        assert(first.length === Number(m[1]), `Dialog promised ${m[1]} items, the fill placed ${first.length}`);
        assert(first.every((e) => e.layer !== '0') && first.filter((e) => !e.clipPolygon && Math.hypot(e.position.x - 200, e.position.y - 150) < 30).length === 0, 'Items on layer 0 or inside the tree hole');
        // One Undo removes the whole fill, Redo-free re-fill via canvas with a new library symbol.
        await undo();
        assert((await ents('insert')).length === 0, 'One Undo did not remove the whole SuperHatch fill');
        await page.keyboard.press('Escape');
        await ribbon('insert', 'SUPERHATCH');
        await page.locator('[data-testid="sh-tab-library"]').click();
        await page.locator('[data-testid="sh-search"]').fill('column');
        await waitRaf(page);
        await page.locator('[data-testid="sh-card"]').first().click();
        await page.locator('[data-testid="sh-fill-canvas"]').click();
        await page.waitForFunction(() => /Click inside an area/.test(window.__DESK2D_TEST__.getStateSummary().activeCommand?.prompt || ''), null, { timeout: 3000 });
        await hoverW(30, 30);
        const ghost = await ghostPixels(80, 200, 140, 260);
        assert(ghost > 20, `No ghost items before the click for a new library symbol (${ghost} px)`);
        await clickW(30, 30);
        await enter();
        const second = await ents('insert');
        assert(second.length > 10 && second.filter((e) => !e.clipPolygon && Math.hypot(e.position.x - 200, e.position.y - 150) < 30).length === 0, 'Canvas fill put items in the hole');
        // Own geometry: select the small circle, use it as the item, fill on canvas.
        await page.keyboard.press('Escape');
        await clickW(610, 150);
        await ribbon('insert', 'SUPERHATCH');
        await page.locator('[data-testid="sh-tab-own"]').click();
        await page.locator('button', { hasText: /Use the 1 selected object/ }).click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const own = Object.keys(doc.blocks).find((n) => /^SH_ITEM_/.test(n));
        assert(own && doc.entities.some((e) => e.type === 'circle' && e.radius === 10), 'Own geometry did not become an item (or the original vanished)');
        await page.locator('[data-testid="sh-fill-canvas"]').click();
        await hoverW(30, 280);
        await clickW(30, 280);
        await enter();
        assert((await ents('insert')).some((e) => e.blockName === own), 'Own item was not placed');
        return `material list ${m[1]} × ${m[2]} = placed; hole empty; 1 Undo removes the fill; new library ghost ${ghost} px; own item ${own} placed`;
      });

      // 8. HELIX (2D spiral): turns + direction chips, typed radii, exact geometry.
      await recordStep('HELIX', 'Home › Draw ▾ › Spiral', 'Turns/direction + radii', async () => {
        await fresh([-150, -150, 150, 150]);
        await ribbon('draw', 'HELIX');
        assert(/SPIRAL/.test((await active())?.prompt ?? ''), 'HELIX prompt is not in 2D spiral language');
        await chip(/Turns:/);
        await submitCli(page, '2');
        await chip(/Direction/);
        await submitCli(page, '0,0');
        await submitCli(page, '20');
        await submitCli(page, '100');
        const sp = (await ents('polyline'))[0];
        assert(sp, 'No spiral polyline');
        const v = sp.vertices;
        const r0 = Math.hypot(v[0].x, v[0].y);
        const r1 = Math.hypot(v[v.length - 1].x, v[v.length - 1].y);
        let sweep = 0;
        for (let i = 1; i < v.length; i++) {
          let d = Math.atan2(v[i].y, v[i].x) - Math.atan2(v[i - 1].y, v[i - 1].x);
          if (d > Math.PI) d -= 2 * Math.PI;
          if (d < -Math.PI) d += 2 * Math.PI;
          sweep += d;
        }
        assert(Math.abs(r0 - 20) < 0.01 && Math.abs(r1 - 100) < 0.01, `Spiral radii ${r0}/${r1}`);
        assert(Math.abs(Math.abs(sweep) - 4 * Math.PI) < 0.05 && sweep < 0, `Spiral sweep ${sweep} (expected 2 clockwise turns)`);
        return `R 20→100, 2 turns clockwise (sweep ${(sweep / Math.PI).toFixed(2)}π)`;
      });

      // 9. SKETCH: real freehand — drag with the mouse, smoothed into a polyline.
      await recordStep('SKETCH', 'Home › Draw ▾ › Freehand', 'Mouse drag', async () => {
        await fresh([-20, -100, 420, 100]);
        await ribbon('draw', 'SKETCH');
        const s = await worldToPagePoint(page, 0, 0);
        await page.mouse.move(s.x, s.y);
        await page.mouse.down();
        for (let i = 1; i <= 80; i++) {
          const p = await worldToPagePoint(page, i * 5, Math.sin(i / 8) * 60);
          await page.mouse.move(p.x, p.y);
        }
        await page.mouse.up();
        await waitRaf(page);
        await enter();
        const pl = await ents('polyline');
        assert(pl.length === 1, `Freehand drag made ${pl.length} polylines`);
        const n = pl[0].vertices.length;
        const end = pl[0].vertices[n - 1];
        assert(n >= 6 && n < 80 && Math.abs(end.x - 400) < 6, `Freehand stroke not smoothed/complete (${n} vertices, end ${end.x})`);
        return `drag of 80 samples → polyline with ${n} vertices`;
      });

      // 10. SPLINECV: control-point spline from clicks; Undo.
      await recordStep('SPLINECV', 'Home › Draw ▾ › CV Spline', 'Clicks + Enter + Undo', async () => {
        await fresh([-50, -50, 350, 150]);
        await ribbon('draw', 'SPLINECV');
        for (const p of ['0,0', '100,100', '200,0', '300,100']) await submitCli(page, p);
        await enter();
        const sp = await ents('spline');
        assert(sp.length === 1 && sp[0].points.length === 4 && sp[0].mode === 'cv', `CV spline wrong: ${JSON.stringify(sp[0] && { n: sp[0].points.length, m: sp[0].mode })}`);
        await undo();
        assert((await ents('spline')).length === 0, 'Undo did not remove the CV spline');
        return 'cv spline with 4 control points; Undo removes it';
      });

      // 11. ELLIPSEARC: ghost in the steps, exact arc, Esc mid-way leaves nothing.
      await recordStep('ELLIPSEARC', 'Home › Draw ▾ › Ellip Arc', 'Ghost every step + Esc', async () => {
        await fresh([-150, -150, 150, 150]);
        await ribbon('draw', 'ELLIPSEARC');
        await clickW(0, 0);
        await hoverW(100, 0);
        assert((await ghostPixels(-5, -5, 105, 5)) > 10, 'No axis ghost in step 2');
        await clickW(100, 0);
        await hoverW(0, 50);
        assert((await ghostPixels(-105, -55, 105, 55)) > 50, 'No ellipse ghost in step 3');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        assert((await ents()).length === 0 && (await active()) === null, 'Esc mid-ELLIPSEARC left something behind');
        await ribbon('draw', 'ELLIPSEARC');
        await clickW(0, 0);
        await clickW(100, 0);
        await clickW(0, 50);
        await clickW(100, 0);
        await hoverW(0, 50);
        assert((await ghostPixels(-5, 5, 105, 55)) > 20, 'No arc ghost in step 5');
        await clickW(0, 50);
        const e = (await ents('ellipse'))[0];
        assert(e && Math.abs(e.rx - 100) < 0.5 && Math.abs(e.ry - 50) < 0.5, `Ellipse arc axes wrong ${JSON.stringify(e && [e.rx, e.ry])}`);
        const sweep = ((e.endAngle - e.startAngle) + 2 * Math.PI) % (2 * Math.PI);
        assert(Math.abs(sweep - Math.PI / 2) < 0.02, `Ellipse arc sweep ${sweep}`);
        return 'ghost in steps 2/3/5; rx 100 ry 50, quarter arc; Esc leaves nothing';
      });

      // 12. BLEND: ghost before the 2nd click, exact end points, closed/same-end picks explained.
      await recordStep('BLEND', 'Home › Draw ▾ › Blend', 'Ghost + exact ends + errors', async () => {
        await fresh([-50, -100, 400, 250]);
        await line(0, 0, 100, 0);
        await line(200, 100, 300, 100);
        await rect(0, -80, 60, -40);
        await ribbon('draw', 'BLEND');
        await clickW(60, -60); // closed rectangle
        assert(/closed|not an open curve/i.test(await lastLogs()), 'Closed pick not explained');
        await clickW(99, 0);
        await clickW(98, 0); // same end again
        assert(/same end/i.test(await lastLogs()), 'Same-end pick not explained');
        await hoverW(201, 100);
        assert((await ghostPixels(110, 10, 190, 90)) > 10, 'No blend ghost before the 2nd click');
        await clickW(201, 100);
        const sp = (await ents('spline'))[0];
        const pts = sp?.points ?? [];
        assert(pts.length >= 2 && Math.hypot(pts[0].x - 100, pts[0].y) < 1e-6 && Math.hypot(pts[pts.length - 1].x - 200, pts[pts.length - 1].y - 100) < 1e-6, 'Blend ends are not the curve ends');
        return 'ghost before 2nd click; blend (100,0)→(200,100); closed and same-end picks explained';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
