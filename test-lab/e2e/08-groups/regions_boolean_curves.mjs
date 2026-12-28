/**
 * Suite 08 · 8.G[regions_boolean_curves] — Regions, 2D Booleans & Specialty Curves (L3, mouse-first).
 *
 * Covers every command of the group (REGION, UNION, SUBTRACT, INTERSECT, GRADIENT, SUPERHATCH, SPIRAL,
 * SKETCH, SPLINECV, ELLIPSEARC, BLEND) along the 7 points of README.md and the owner checklist in the
 * group's internal review (terrace + tree hole, bed ∩ sprinkler, pool gradient, path blend …).
 * Synthetic geometry only (no customer drawings).
 */

import { join } from 'node:path';

const GROUP_CMDS = [
  ['insert', 'REGION'],
  ['insert', 'UNION'],
  ['insert', 'SUBTRACT'],
  ['insert', 'INTERSECT'],
  ['insert', 'GRADIENT'],
  ['insert', 'SUPERHATCH'],
  ['draw', 'SPIRAL'],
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
function pointInPoly(p, loop) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i];
    const b = loop[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
/** Nesting depth of each loop (how many other loops contain it): even = filled piece, odd = hole. */
function loopDepths(loops) {
  return loops.map((l, i) => loops.filter((o, j) => j !== i && Math.abs(polyArea(o)) > Math.abs(polyArea(l)) && pointInPoly(l[0], o)).length);
}
/** Region/fill net area by even-odd nesting (pieces added, holes subtracted). */
function loopsArea(loops) {
  const d = loopDepths(loops);
  return loops.reduce((sum, l, i) => sum + (d[i] % 2 === 0 ? 1 : -1) * Math.abs(polyArea(l)), 0);
}
/** World bounding box of a block (lines, circles, arcs, polylines, ellipses, splines, nested inserts). */
function blockBox(doc, name, seen = new Set()) {
  const b = doc.blocks[name];
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  if (!b || seen.has(name)) return box;
  seen.add(name);
  const add = (x, y) => {
    box.x0 = Math.min(box.x0, x - b.basePoint.x);
    box.y0 = Math.min(box.y0, y - b.basePoint.y);
    box.x1 = Math.max(box.x1, x - b.basePoint.x);
    box.y1 = Math.max(box.y1, y - b.basePoint.y);
  };
  for (const e of b.entities) {
    if (e.type === 'line') { add(e.p1.x, e.p1.y); add(e.p2.x, e.p2.y); }
    else if (e.type === 'circle' || e.type === 'arc') { add(e.center.x - e.radius, e.center.y - e.radius); add(e.center.x + e.radius, e.center.y + e.radius); }
    else if (e.type === 'ellipse') { const r = Math.max(e.rx, e.ry); add(e.center.x - r, e.center.y - r); add(e.center.x + r, e.center.y + r); }
    else if (e.type === 'polyline') e.vertices.forEach((v) => add(v.x, v.y));
    else if (e.type === 'spline') (e.points ?? e.controlPoints ?? []).forEach((v) => add(v.x, v.y));
    else if (e.type === 'insert') {
      const k = blockBox(doc, e.blockName, seen);
      if (Number.isFinite(k.x0)) {
        const r = Math.max(Math.abs(k.x0), Math.abs(k.x1), Math.abs(k.y0), Math.abs(k.y1)) * Math.max(Math.abs(e.scaleX ?? 1), Math.abs(e.scaleY ?? 1));
        add(e.position.x - r, e.position.y - r); add(e.position.x + r, e.position.y + r);
      }
    }
  }
  return box;
}
/**
 * SuperHatch items that reach into a circular hole: a whole item whose footprint box overlaps the circle,
 * or a cut item whose clip outline covers the circle's centre or has a corner inside it.
 */
function itemsInHole(doc, inserts, c, r) {
  const tol = 0.5;
  return inserts.filter((e) => {
    if (e.clipPolygon) {
      // Inside if it covers the centre or any clip EDGE (not only a corner) passes through the circle.
      const cp = e.clipPolygon;
      const segDist = (a, b) => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / l2)) : 0;
        return Math.hypot(c.x - (a.x + t * dx), c.y - (a.y + t * dy));
      };
      return pointInPoly(c, cp) || cp.some((v, i) => segDist(v, cp[(i + 1) % cp.length]) < r - tol);
    }
    const k = blockBox(doc, e.blockName);
    if (!Number.isFinite(k.x0)) return false;
    const sx = Math.abs(e.scaleX ?? 1);
    const sy = Math.abs(e.scaleY ?? 1);
    let x0 = e.position.x + k.x0 * sx, x1 = e.position.x + k.x1 * sx, y0 = e.position.y + k.y0 * sy, y1 = e.position.y + k.y1 * sy;
    if (Math.abs(e.rotation ?? 0) > 1e-9) {
      const rr = Math.max(Math.hypot(k.x0 * sx, k.y0 * sy), Math.hypot(k.x1 * sx, k.y1 * sy), Math.hypot(k.x0 * sx, k.y1 * sy), Math.hypot(k.x1 * sx, k.y0 * sy));
      x0 = e.position.x - rr; x1 = e.position.x + rr; y0 = e.position.y - rr; y1 = e.position.y + rr;
    }
    const nx = Math.max(x0, Math.min(c.x, x1));
    const ny = Math.max(y0, Math.min(c.y, y1));
    return Math.hypot(nx - c.x, ny - c.y) < r - tol;
  });
}

export default {
  id: 'regions_boolean_curves',
  title: 'Regions, booleans, fills & curves: Ribbon reach, verb/noun-first, ghosts, correct geometry, errors, Esc/Undo',
  commands: GROUP_CMDS.map(([, c]) => c),
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const captureDir = process.env.REGIONS_REVIEW_STILLS;
    const width = Number(process.env.REGIONS_REVIEW_WIDTH);
    const viewport = width ? { width, height: Math.round(width * 9 / 16) } : undefined;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
    const still = async (name) => {
      if (captureDir) await page.screenshot({ path: join(captureDir, String(page.viewportSize().width), name + '.png') });
    };
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const active = async () => (await summary()).activeCommand;
    const lastLogs = async () => (await summary()).lastLogs.join('\n');
    const ents = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);
    /** Last pointer position (page px) — ghost checks ignore the crosshair drawn there. */
    let mouse = null;
    const clickW = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      mouse = p;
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
      mouse = { x: p.x + 1, y: p.y + 1 };
      await waitRaf(page);
    };
    /** Pixels in a world-space box. Overlay counts ghosts, scene mode compares committed geometry. */
    const ghostPixels = async (x0, y0, x1, y1, mode = 'count', sample = '') => {
      const a = await worldToPagePoint(page, x0, y0);
      const b = await worldToPagePoint(page, x1, y1);
      return page.evaluate(({ a, b, m, mode, sample }) => {
        const scene = mode.startsWith('scene-');
        const ov = document.querySelector(scene ? '[data-testid="cad-scene-canvas"]' : '[data-testid="cad-overlay-canvas"]');
        if (!ov) return 0;
        const r = ov.getBoundingClientRect();
        const k = ov.width / r.width;
        const x = Math.round((Math.min(a.x, b.x) - r.left) * k);
        const y = Math.round((Math.min(a.y, b.y) - r.top) * k);
        const w = Math.max(1, Math.round(Math.abs(b.x - a.x) * k));
        const h = Math.max(1, Math.round(Math.abs(b.y - a.y) * k));
        const d = ov.getContext('2d').getImageData(x, y, w, h).data;
        if (mode === 'solid-arc') {
          // The bright active stroke must span the box without the gaps of the reference ellipse.
          let columns = 0;
          for (let px = 0; px < w; px++) {
            for (let py = 0; py < h; py++) {
              const i = (py * w + px) * 4;
              if (d[i] >= 95 && d[i + 1] >= 190 && d[i + 2] >= 230 && d[i + 3] >= 190) {
                columns++;
                break;
              }
            }
          }
          return columns / w;
        }
        // The full-width crosshair (and pick box/snap marker) is not a ghost: skip the cursor's row and
        // column bands and a box around the pointer.
        const cx = m ? (m.x - r.left) * k - x : -1e9;
        const cy = m ? (m.y - r.top) * k - y : -1e9;
        const band = 4 * k;
        const box = 16 * k;
        // mode 'snap' remembers the box; 'diff' counts pixels that changed since the snap (e.g. a solid arc
        // drawn over a reference ellipse changes their colour even where it adds no new pixels).
        const snapKey = (scene ? '__regionsSceneSnap' : '__regionsGhostSnap') + sample;
        const prev = mode.endsWith('diff') ? window[snapKey] : null;
        if (mode.endsWith('snap')) window[snapKey] = d;
        let n = 0;
        for (let py = 0; py < h; py++) {
          if (!scene && Math.abs(py - cy) <= band) continue;
          for (let px = 0; px < w; px++) {
            if (!scene && Math.abs(px - cx) <= band) continue;
            if (!scene && Math.abs(px - cx) <= box && Math.abs(py - cy) <= box) continue;
            const i = (py * w + px) * 4;
            if (prev) {
              if (Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]) + Math.abs(d[i + 3] - prev[i + 3]) > 60) n++;
            } else if (mode === 'cv-guide') {
              if (d[i] >= 180 && d[i + 1] >= 105 && d[i] - d[i + 1] >= 30 && d[i + 2] < 90 && d[i + 3] > 60) n++;
            } else if (mode === 'grip') {
              if (d[i] < 40 && d[i + 1] >= 145 && d[i + 1] < 185 && d[i + 2] >= 215 && d[i + 3] >= 220) n++;
            } else if (d[i + 3] > 20) n++;
          }
        }
        return n;
      }, { a, b, m: mouse, mode, sample });
    };
    const crosshairPixels = (p) => page.getByTestId('cad-overlay-canvas').evaluate((canvas, at) => {
      const box = canvas.getBoundingClientRect();
      const scale = canvas.width / box.width;
      const x = Math.round((at.x - box.left + 12) * scale);
      const y = Math.round((at.y - box.top - 2) * scale);
      const pixels = canvas.getContext('2d').getImageData(x, y, Math.ceil(18 * scale), Math.ceil(5 * scale)).data;
      let total = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] >= 210 && pixels[i + 1] >= 220 && pixels[i + 2] >= 230 && pixels[i + 3] >= 115) total++;
      }
      return total;
    }, p);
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
        const more = page.getByRole('button', { name: /Draw · More curves/ });
        const bounds = await more.boundingBox();
        assert(bounds && bounds.height >= 20, 'More curves is not visible as a Draw button');
        await more.click();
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
      //    noun-first confirms the effect on the existing selection without re-picking.
      await recordStep('REGION', 'Insert › Region', 'Verb-first + Noun-first + Undo', async () => {
        await fresh([-50, -150, 450, 250]);
        await rect(0, 0, 100, 100);
        await circle(300, 50, 40);
        await ghostPixels(20, 20, 80, 80, 'scene-snap');
        await ribbon('insert', 'REGION');
        const a = await active();
        assert(a?.name === 'REGION' && /region/i.test(a.prompt), `REGION did not ask for shapes: ${JSON.stringify(a)}`);
        await clickW(100, 50);
        await clickW(340, 50);
        await enter();
        let regions = await ents('region');
        assert(/A region is a filled, closed 2D area/.test(await lastLogs()), 'The REGION result does not explain a region');
        assert((await ghostPixels(20, 20, 80, 80, 'scene-diff')) > 50, 'The region was not visibly filled');
        await still('01-region');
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
        await chip(/Done · Replace originals/);
        regions = await ents('region');
        assert(regions.length === 1 && (await active()) === null, 'Noun-first REGION did not convert the selection');
        // A large circle drawn on the region: a click inside it fills the circle, a click beside it the
        // region band around it (the region must not win just because its net area is smaller).
        await page.keyboard.press('Escape');
        await circle(50, 50, 40);
        await ribbon('insert', 'GRADIENT');
        await hoverW(50, 50);
        await clickW(50, 50);
        await hoverW(3, 3);
        await clickW(3, 3);
        await enter();
        // One fill is the disk (centre filled, corner empty), the other the band (corner filled, centre
        // empty) — never two disks or two bands. New fills go behind existing geometry, so the entity order
        // is not the click order: match by content.
        const gs = await ents('gradient');
        const disk = Math.PI * 1600;
        const filledAt = (g, p) => g.loops.filter((l) => pointInPoly(p, l)).length % 2 === 1;
        const diskFill = gs.find((g) => filledAt(g, { x: 50, y: 50 }) && !filledAt(g, { x: 3, y: 3 }));
        const bandFill = gs.find((g) => filledAt(g, { x: 3, y: 3 }) && !filledAt(g, { x: 50, y: 50 }));
        assert(
          gs.length === 2 && diskFill && bandFill &&
            Math.abs(loopsArea(diskFill.loops) - disk) / disk < 0.01 && Math.abs(loopsArea(bandFill.loops) - (10000 - disk)) / (10000 - disk) < 0.01,
          `Fills in/around a circle on a region wrong: areas ${gs.map((g) => loopsArea(g.loops).toFixed(0))}, centre ${gs.map((g) => filledAt(g, { x: 50, y: 50 }))}, corner ${gs.map((g) => filledAt(g, { x: 3, y: 3 }))}`,
        );
        return 'verb-first 2 shapes → 2 regions (10000 / π·40²); Undo restores; noun-first confirms using the existing selection; circle on a region: fill inside = disk, beside = band';
      });

      // 3. UNION: terrace parts (overlapping) with "Keep originals"; separate shapes become one region in 2 pieces.
      await recordStep('UNION', 'Insert › Union', 'Verb-first + Keep originals + separate shapes', async () => {
        await fresh([-50, -50, 950, 400]);
        await rect(0, 0, 400, 300);
        await rect(300, 0, 650, 180);
        await ghostPixels(30, 30, 260, 145, 'scene-snap');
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
        assert((await ghostPixels(30, 30, 260, 145, 'scene-diff')) > 50, 'UNION did not visibly fill the interior');
        await still('02-union');
        // Separate shapes: one region with two pieces, and the log says so.
        await rect(800, 0, 900, 100);
        await ribbon('insert', 'UNION');
        assert(await page.getByRole('button', { name: 'Keep originals: Off' }).isVisible(), 'A new boolean inherited Keep originals');
        assert(await page.getByRole('button', { name: 'Done · Replace originals' }).isVisible(), 'The boolean does not warn that originals will be replaced');
        await clickW(400, 250);
        await clickW(900, 50);
        await enter();
        assert(/2 separate pieces/.test(await lastLogs()), `UNION of separate shapes not explained: ${await lastLogs()}`);
        {
          const two = (await ents('region')).at(-1);
          const depths = loopDepths(two.loops);
          const pieces = two.loops.filter((_, i) => depths[i] === 0).map((l) => Math.abs(polyArea(l))).sort((x, y) => x - y);
          assert(
            pieces.length === 2 && Math.abs(pieces[0] - 10000) < 1 && [120000, 165000].some((a) => Math.abs(pieces[1] - a) < 1),
            `UNION of separate shapes: expected 2 pieces (10000 + terrace), got ${pieces}`,
          );
        }
        await undo();
        assert((await ents('region')).length === 1, 'One Ctrl+Z did not remove the separate-shapes UNION');
        return 'L-terrace 165000 (16.5 m² in cm), originals kept; separate shapes → "2 separate pieces"; Ctrl+Z reverts';
      });

      // 4. SUBTRACT: wrong order is explained and changes nothing; base → hole cuts the tree hole; Undo.
      await recordStep('SUBTRACT', 'Insert › Subtract', 'Verb-first base→hole + wrong order + Undo', async () => {
        await fresh([-50, -50, 450, 350]);
        await rect(0, 0, 400, 300);
        await circle(150, 200, 40);
        await ghostPixels(125, 180, 170, 220, 'scene-snap');
        await ghostPixels(40, 40, 120, 110, 'scene-snap', 'subtractMaterial');
        await ribbon('insert', 'SUBTRACT');
        assert(/step 1 of 2/.test((await active())?.prompt ?? ''), 'SUBTRACT does not ask for the base first');
        await clickW(190, 200); // tree as base = wrong order
        await clickW(0, 150);
        await enter();
        assert(/Wrong order|Nothing would be left/i.test(await lastLogs()), `Wrong order not explained: ${await lastLogs()}`);
        assert((await ents('region')).length === 0 && (await ents()).length === 2, 'Wrong-order SUBTRACT changed the drawing');
        assert((await active())?.name === 'SUBTRACT' && /step 1 of 2/.test((await active()).prompt), 'SUBTRACT did not return to the base-pick prompt');
        await still('03-subtract-retry');
        await clickW(0, 150);
        await clickW(190, 200);
        await chip(/Done · Replace originals/);
        const reg = await ents('region');
        const holeArea = Math.PI * 1600;
        const expected = 120000 - holeArea;
        assert(reg.length === 1 && reg[0].loops.length === 2 && Math.abs(loopsArea(reg[0].loops) - expected) / holeArea < 0.0002, `SUBTRACT circle area is too coarse: ${reg[0] && loopsArea(reg[0].loops)}`);
        assert(/area ≈114970 \S+²/.test(await lastLogs()), 'The visible SUBTRACT result implies false area precision');
        assert((await ghostPixels(125, 180, 170, 220, 'scene-diff')) < 5, 'The tree hole was visibly filled');
        assert((await ghostPixels(40, 40, 120, 110, 'scene-diff', 'subtractMaterial')) > 50, 'The material around the hole was not visibly filled');
        await still('03-subtract');
        await undo();
        assert((await ents('region')).length === 0 && (await ents()).length === 2, 'One Undo did not revert SUBTRACT');
        // Noun-first: base first, Shift+click the hole, then the Ribbon button and confirm the effect.
        await page.keyboard.press('Escape');
        await clickW(0, 150);
        await page.keyboard.down('Shift');
        await clickW(190, 200);
        await page.keyboard.up('Shift');
        assert((await summary()).selectionIds.length === 2, `Noun-first: could not select base + hole (${(await summary()).selectionIds.length})`);
        await ribbon('insert', 'SUBTRACT');
        await chip(/Done · Replace originals/);
        const nf = await ents('region');
        assert(nf.length === 1 && nf[0].loops.length === 2 && Math.abs(loopsArea(nf[0].loops) - expected) / holeArea < 0.0002, 'Noun-first SUBTRACT did not cut the hole');
        await undo();
        assert((await ents('region')).length === 0 && (await ents()).length === 2, 'One Ctrl+Z did not revert the noun-first SUBTRACT');
        return `wrong order explained, nothing changed; terrace − tree = ${expected.toFixed(0)} verb-first and noun-first; Ctrl+Z restores`;
      });

      // 5. INTERSECT: noun-first on bed ∩ sprinkler (two circles here: exact lens area); no overlap explained.
      await recordStep('INTERSECT', 'Insert › Intersect', 'Noun-first + no-overlap error', async () => {
        await fresh([-150, -150, 450, 150]);
        await circle(0, 0, 100);
        await circle(100, 0, 100);
        await circle(350, 0, 30);
        await ghostPixels(25, -25, 75, 25, 'scene-snap');
        await clickW(-100, 0);
        await clickW(200, 0);
        assert((await summary()).selectionIds.length === 2, 'Could not select the two circles');
        await ribbon('insert', 'INTERSECT');
        await chip(/Done · Replace originals/);
        const reg = await ents('region');
        const lens = 2 * 10000 * Math.acos(0.5) - 50 * Math.sqrt(30000);
        assert(reg.length === 1 && Math.abs(loopsArea(reg[0].loops) - lens) / lens < 0.00035, `INTERSECT area ${reg.map((r) => loopsArea(r.loops))} ≠ ${lens}`);
        assert(/area ≈\d+(?:\.\d)? \S+²/.test(await lastLogs()), 'The visible INTERSECT result implies false area precision');
        assert((await ents('circle')).length === 1 && /replaced/.test(await lastLogs()), 'INTERSECT did not say the originals were replaced');
        assert((await ghostPixels(25, -25, 75, 25, 'scene-diff')) > 50, 'The intersected lens was not visibly filled');
        await still('04-intersect');
        // The result stays selected (so the user sees it); Esc clears it before a fresh verb-first pick.
        await page.keyboard.press('Escape');
        assert((await summary()).selectionIds.length === 0, 'Esc did not clear the selection');
        await ribbon('insert', 'INTERSECT');
        await clickW(50, 0);
        await clickW(380, 0);
        await enter();
        assert(/do not overlap/.test(await lastLogs()) && (await ents('region')).length === 1, `No-overlap INTERSECT not explained (regions ${(await ents('region')).length}; logs: ${(await summary()).lastLogs.slice(-6).join(' | ')})`);
        await undo();
        assert((await ents('region')).length === 0 && (await ents('circle')).length === 3, 'One Ctrl+Z did not restore the intersected circles');
        return `lens area ${lens.toFixed(0)} ±0.035%, labelled approximate; originals replaced; no overlap explained; Ctrl+Z restores`;
      });

      // Core HATCH uses the same REGION boundaries for the preselected and click-inside workflows.
      await recordStep('HATCH', 'Insert › Hatch', 'Preselected REGION, cutout and separate circle', async () => {
        await fresh([-40, -60, 440, 240]);
        await rect(0, 0, 240, 180);
        await clickW(0, 90);
        await ribbon('insert', 'REGION');
        await chip(/Done · Replace originals/);
        assert((await ents('region')).length === 1, 'HATCH fixture REGION was not created');

        const samples = [
          [25, 30, 75, 120, 'hatchPlate'],
          [110, 75, 150, 115, 'hatchCutout'],
          [325, 75, 355, 105, 'hatchCircle'],
        ];
        const pixels = (mode) => Promise.all(samples.map(([x0, y0, x1, y1, key]) => ghostPixels(x0, y0, x1, y1, mode, key)));
        const checkVisibleFill = async (label, hasHole, hasCircle) => {
          const [platePixels, cutoutPixels, circlePixels] = await pixels('scene-diff');
          assert(platePixels > 50, `HATCH left the ${label} plate unfilled (${platePixels} changed pixels)`);
          assert(hasHole ? cutoutPixels === 0 : cutoutPixels > 50, `HATCH filled the wrong side of the ${label} cutout (${cutoutPixels} changed pixels)`);
          assert(hasCircle ? circlePixels > 50 : circlePixels === 0, `Unexpected HATCH result at the separate circle (${circlePixels} changed pixels)`);
        };
        const compareHatch = async (label, hasHole, hasCircle) => {
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await pixels('scene-snap');
          const sources = (await ents()).map((e) => e.id).sort().join(',');
          const verifyUndo = async (description) => {
            await undo();
            assert((await ents()).map((e) => e.id).sort().join(',') === sources, `One Undo did not restore the ${description} sources`);
            assert((await pixels('scene-diff')).every((n) => n === 0), `One Undo did not restore the drawing after ${description}`);
          };

          await clickW(0, 90);
          if (hasCircle) {
            await page.keyboard.down('Shift');
            await clickW(380, 90);
            await page.keyboard.up('Shift');
          }
          assert((await summary()).selectionIds.length === (hasCircle ? 2 : 1), `Could not preselect ${label} on the canvas`);
          await ribbon('insert', 'HATCH');
          const [noun] = await ents('hatch');
          const loopCount = 1 + Number(hasHole) + Number(hasCircle);
          assert(noun?.loops.length === loopCount && (await active()) === null, `HATCH did not immediately fill ${label} with ${loopCount} loops`);
          assert((await ents()).length === (hasCircle ? 3 : 2), 'Noun-first HATCH changed the sources');
          if (hasCircle) {
            const [source] = await ents('circle');
            const circleLoop = noun.loops.findIndex((l) => pointInPoly(source.center, l));
            assert(circleLoop >= 0 && noun.associativeIds?.[circleLoop] === source.id, 'The selected circle is linked to the wrong HATCH loop');
          }
          await checkVisibleFill(`noun-first ${label}`, hasHole, hasCircle);
          await still(`04-hatch-${label}-noun-first`);
          await verifyUndo(`noun-first ${label}`);

          await ribbon('insert', 'HATCH');
          await clickW(60, 90);
          if (hasCircle) await clickW(340, 90);
          const verb = (await ents('hatch')).flatMap((e) => e.loops);
          assert(verb.length === loopCount && Math.abs(loopsArea(verb) - loopsArea(noun.loops)) < 0.01, `Verb-first HATCH filled a different area for ${label}`);
          await checkVisibleFill(`verb-first ${label}`, hasHole, hasCircle);
          await still(`04-hatch-${label}-verb-first`);
          if (hasCircle) await undo(); // each verb-first point creates its own hatch
          await verifyUndo(`verb-first ${label}`);
        };

        await compareHatch('plain-region', false, false);
        await circle(130, 95, 34);
        await ribbon('insert', 'SUBTRACT');
        await clickW(0, 90);
        await clickW(164, 95);
        await chip(/Done · Replace originals/);
        await compareHatch('region-with-hole', true, false);
        await circle(340, 90, 40);
        await compareHatch('region-and-circle', true, true);
        return 'Mouse-first preselection matches click-inside filling; cutout stays empty, separate circle remains linked, one Undo restores all selected sources';
      });

      // 6. GRADIENT: area outline + ghost before the click, Radial chip, sensible layer, associative (follows MOVE), Undo.
      await recordStep('GRADIENT', 'Insert › Gradient', 'Ghost before click + associative + error', async () => {
        await fresh([-50, -50, 450, 250]);
        await rect(0, 0, 300, 140);
        const poolId = (await ents('polyline'))[0].id;
        await ghostPixels(100, 40, 200, 100, 'scene-snap');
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
        assert((await ghostPixels(100, 40, 200, 100, 'scene-diff')) > 50, 'Committed gradient is missing on the scene canvas');
        await still('05-gradient');
        await clickW(300, 70);
        {
          const sel = (await summary()).selectionIds;
          assert(sel.length === 1 && sel[0] === poolId, `The edge click did not select the pool outline (${JSON.stringify(sel)})`);
        }
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '50,0');
        const moved = (await ents('gradient'))[0];
        assert(Math.min(...moved.loops[0].map((p) => p.x)) > 49, 'Gradient did not follow the moved outline');
        await undo(); // the MOVE
        await undo(); // the gradient
        assert((await ents('gradient')).length === 0 && (await ents('polyline')).length === 1, 'Ctrl+Z did not remove the gradient');
        // Noun-first: select the pool outline, then the Ribbon button → filled at once, associative.
        await clickW(300, 70);
        await ribbon('insert', 'GRADIENT');
        const nf = await ents('gradient');
        assert(nf.length === 1 && (nf[0].associativeIds ?? []).includes(poolId), 'Noun-first GRADIENT missing or not associative');
        await page.keyboard.press('Escape');
        await undo();
        assert((await ents('gradient')).length === 0, 'One Ctrl+Z did not remove the noun-first gradient');
        // Keep originals + select everything (region over its kept outlines) → the gradient is a real area,
        // not an even-odd cancel-out.
        await circle(150, 70, 20);
        await ribbon('insert', 'SUBTRACT');
        await chip(/Keep originals: Off/);
        await clickW(300, 70);
        await clickW(170, 70);
        await enter();
        assert((await ents('region')).length === 1 && (await ents('polyline')).length === 1, 'Keep-originals SUBTRACT did not keep the outlines');
        await page.locator('[data-testid="cad-overlay-canvas"]').focus().catch(() => {});
        await page.keyboard.press('Control+a');
        await waitRaf(page);
        assert((await summary()).selectionIds.length === 3, `Select all did not pick region + 2 outlines (${(await summary()).selectionIds.length})`);
        await ribbon('insert', 'GRADIENT');
        const all = await ents('gradient');
        const expectedPool = 300 * 140 - Math.PI * 400;
        assert(all.length === 1 && Math.abs(loopsArea(all[0].loops) - expectedPool) / expectedPool < 0.01, `Select-all GRADIENT area ${all[0] && loopsArea(all[0].loops)} ≠ ${expectedPool.toFixed(0)}`);
        return 'outline + ghost before click; Radial; layer ≠ 0; follows MOVE (associative); outside click explained; noun-first associative; Ctrl+Z; keep-originals select-all gives the real area';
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
        await still('06-superhatch-dialog');
        const m = /(\d+) × (\S+) \((\d+) whole \+ (\d+) cut\)/.exec(result);
        assert(m, `No live material list: "${result}"`);
        await ghostPixels(50, 50, 150, 100, 'scene-snap');
        await page.locator('[data-testid="sh-fill-selected"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await waitRaf(page);
        const first = (await ents('insert'));
        assert(first.length === Number(m[1]), `Dialog promised ${m[1]} items, the fill placed ${first.length}`);
        assert(first.every((e) => e.layer !== '0'), 'SuperHatch items on layer 0');
        assert((await ghostPixels(50, 50, 150, 100, 'scene-diff')) > 20, 'The SuperHatch items were not drawn on the canvas');
        await still('06-superhatch');
        {
          const bad = itemsInHole(await getActiveDoc(page), first, { x: 200, y: 150 }, 40);
          assert(bad.length === 0, `${bad.length} item(s) (whole or cut) reach into the tree hole`);
        }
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
        assert(second.length > 10, `Canvas fill placed only ${second.length} items`);
        {
          const bad = itemsInHole(await getActiveDoc(page), second, { x: 200, y: 150 }, 40);
          assert(bad.length === 0, `Canvas fill: ${bad.length} item(s) (whole or cut) reach into the tree hole`);
        }
        await undo();
        assert((await ents('insert')).length === 0, 'One Ctrl+Z did not remove the canvas SuperHatch fill');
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
        const ownFill = (await ents('insert')).filter((e) => e.blockName === own);
        assert(ownFill.length > 0, 'Own item was not placed');
        {
          const bad = itemsInHole(await getActiveDoc(page), ownFill, { x: 200, y: 150 }, 40);
          assert(bad.length === 0, `Own-item fill: ${bad.length} item(s) reach into the tree hole`);
        }
        await undo();
        assert(!(await ents('insert')).some((e) => e.blockName === own), 'One Ctrl+Z did not remove the own-item fill');
        return `material list ${m[1]} × ${m[2]} = placed; hole empty; 1 Undo removes the fill; new library ghost ${ghost} px; own item ${own} placed`;
      });

      // 7b. SUPERHATCH verb-first item pick (nothing selected → Pick Objects on Canvas), the item then found
      //     under "Blocks in drawing" by search, joint ⇄ centre-to-centre spacing measured on the result.
      await recordStep('SUPERHATCH', 'Insert › SuperHatch', 'Pick item on canvas + drawing blocks + spacing modes', async () => {
        await fresh([-40, -40, 700, 340]);
        await rect(0, 0, 400, 300);
        await circle(600, 150, 10);
        await page.keyboard.press('Escape');
        await ribbon('insert', 'SUPERHATCH');
        await page.locator('[data-testid="sh-tab-own"]').click();
        await page.locator('.sh-own button', { hasText: /Pick Objects on Canvas/ }).click();
        await page.waitForFunction(() => /ONE item/.test(window.__DESK2D_TEST__.getStateSummary().activeCommand?.prompt || ''), null, { timeout: 3000 });
        await clickW(610, 150);
        await enter();
        await page.waitForSelector('[data-testid="sh-fill-canvas"]', { timeout: 3000 });
        let doc = await getActiveDoc(page);
        const item = Object.keys(doc.blocks).find((n) => /^SH_ITEM_/.test(n));
        assert(item && doc.entities.some((e) => e.type === 'circle'), 'Canvas pick did not make an item block (or removed the original)');
        // Close and reopen: the item is a drawing block now — find it by search.
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await ribbon('insert', 'SUPERHATCH');
        await page.locator('[role="tab"]', { hasText: /Blocks in drawing/ }).click();
        const cards = page.locator('[data-testid="sh-card"]');
        assert((await cards.count()) === 1 && (await cards.first().getAttribute('aria-pressed')) === 'false', 'The single block was chosen automatically');
        assert(await page.getByRole('button', { name: /Pick Objects on Canvas/ }).isEnabled(), 'No active route to pick own geometry');
        assert(await page.locator('[data-testid="sh-fill-canvas"]').isDisabled(), 'The canvas fill can start without choosing an item');
        const layout = await page.locator('.modal-superhatch').evaluate((modal) => {
          const body = modal.querySelector('.sh-body');
          const right = body.getBoundingClientRect().right;
          const fields = [...modal.querySelectorAll('.sh-layout select, .sh-layout input[data-number-input]')];
          return {
            overflow: body.scrollWidth - body.clientWidth,
            clips: fields.filter((el) => el.getBoundingClientRect().right > right - 1).map((el) => el.parentElement.innerText),
          };
        });
        assert(layout.overflow <= 1 && layout.clips.length === 0, 'SuperHatch right column is clipped: ' + JSON.stringify(layout));
        await still('06-superhatch-single-block');
        await page.locator('[data-testid="sh-search"]').fill('zz-no-such-block');
        await waitRaf(page);
        assert((await cards.count()) === 0, 'Search for a name that does not exist still shows blocks');
        assert(await page.locator('.sh-grid', { hasText: /No blocks match/ }).isVisible(), 'An empty block search shows no "No blocks match" hint');
        await page.locator('[data-testid="sh-search"]').fill(item.toLowerCase());
        await waitRaf(page);
        assert((await cards.count()) === 1, `Search for ${item} did not show exactly that block (${await cards.count()} cards)`);
        await cards.first().click();
        // Joint 5 → Centre-to-centre shows 25 (5 + 20 item); type 30 c/c; fill; neighbours 30 apart.
        await page.locator('[data-testid="sh-spacing-x"]').fill('5');
        await page.locator('label', { hasText: /Centre-to-centre/ }).locator('input').check();
        await waitRaf(page);
        const cc = Number(await page.locator('[data-testid="sh-spacing-x"]').inputValue());
        assert(Math.abs(cc - 25) < 0.01, `Joint 5 did not convert to centre-to-centre 25 (got ${cc})`);
        await page.locator('[data-testid="sh-spacing-x"]').fill('30');
        await page.locator('[data-testid="sh-fill-canvas"]').click();
        await hoverW(30, 30);
        await clickW(30, 30);
        await enter();
        doc = await getActiveDoc(page);
        const xs = [...new Set(doc.entities.filter((e) => e.type === 'insert' && e.blockName === item && !e.clipPolygon).map((e) => Math.round(e.position.x * 1000) / 1000))].sort((a, b) => a - b);
        const steps = xs.slice(1).map((x, i) => x - xs[i]);
        assert(xs.length > 5 && steps.every((d) => Math.abs(d - 30) < 0.01), `Centre-to-centre 30 not kept: ${steps.slice(0, 5)}`);
        await undo();
        assert(!(await ents('insert')).length, 'One Ctrl+Z did not remove the fill');
        return `canvas pick → ${item}; found under Blocks in drawing; joint 5 ⇄ c/c 25; fill at c/c 30 (${xs.length} columns)`;
      });

      // 7c. GRADIENT shares the Hatch & Gradient dialog: colours set there are used by the next fill.
      await recordStep('GRADIENT', 'Insert › Gradient › Colours & angle…', 'Shared settings dialog', async () => {
        await fresh([-50, -50, 450, 250]);
        await rect(0, 0, 300, 140);
        await ribbon('insert', 'GRADIENT');
        await chip(/Colours & angle/);
        await page.waitForSelector('.modal-card', { timeout: 3000 });
        const color1 = page.locator('.modal-card label', { hasText: /Colour 1/ }).locator('input');
        await color1.fill('#ff0000');
        await page.locator('.modal-card button', { hasText: /^Apply$/ }).click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const swatches = page.getByRole('button', { name: /Colours & angle/ }).locator('.cli-color-swatch');
        assert((await swatches.count()) === 2 && await swatches.first().isVisible(), 'Gradient colour swatches are not visible');
        assert(await swatches.first().evaluate((el) => getComputedStyle(el).backgroundColor) === 'rgb(255, 0, 0)', 'Gradient swatch did not follow the colour setting');
        assert(!(await active())?.prompt.includes('#'), 'The gradient prompt still exposes hex codes');
        await still('05-gradient-swatches');
        await clickW(150, 70);
        await enter();
        const g = (await ents('gradient'))[0];
        assert(g && /^#ff0000$/i.test(g.color1), `The fill did not use the dialog colour (${g && g.color1})`);
        return 'Colours & angle… opens the shared settings; the swatch and fill use the selected colour';
      });

      // 8. SPIRAL: turns + direction chips, typed radii, exact geometry.
      await recordStep('SPIRAL', 'Home › Draw · More curves › Spiral', 'Turns/direction + radii', async () => {
        await fresh([-150, -150, 150, 150]);
        await submitCli(page, 'HELIX');
        assert((await active())?.name === 'SPIRAL', 'The historical HELIX alias did not start SPIRAL');
        await page.keyboard.press('Escape');
        await ribbon('draw', 'SPIRAL');
        assert((await active())?.name === 'SPIRAL' && /SPIRAL/.test((await active()).prompt), 'Spiral does not have a canonical 2D command name');
        await ghostPixels(-100, -100, 100, 100, 'scene-snap');
        await chip(/Turns:/);
        await submitCli(page, '2');
        await chip(/Direction/);
        await submitCli(page, '0,0');
        await submitCli(page, '20');
        await hoverW(94, 32);
        assert((await ghostPixels(-80, -70, 65, 65)) > 60, 'No visible spiral while choosing the outer radius');
        assert((await ents()).length === 0, 'Spiral ghost was committed before the outer radius');
        await still('07-spiral-outer-radius-preview');
        await submitCli(page, '100');
        const sp = (await ents('polyline'))[0];
        assert(sp?.layer === 'CURVES', 'Spiral did not use the default CURVES layer');
        assert((await ghostPixels(-100, -100, 100, 100, 'scene-diff')) > 50, 'Spiral is missing on the scene canvas');
        await still('07-spiral');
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
        await undo();
        assert((await ents()).length === 0, 'One Ctrl+Z did not remove the spiral');
        return `R 20→100, 2 turns clockwise (sweep ${(sweep / Math.PI).toFixed(2)}π); Ctrl+Z removes it`;
      });

      await recordStep('SPIRAL', 'Home › Draw · More curves › Spiral', 'Visible layer when CURVES is off', async () => {
        await fresh([-150, -150, 150, 150]);
        const layerDock = page.getByTestId('layer-manager');
        await layerDock.getByTestId('layer-add-input').fill('CURVES');
        await layerDock.getByTestId('layer-add-btn').click();
        const curves = layerDock.locator('.layer-card').filter({ has: page.locator('.layer-name', { hasText: /^CURVES$/ }) });
        const zero = layerDock.locator('.layer-card').filter({ has: page.locator('.layer-name', { hasText: /^0$/ }) });
        await zero.getByTitle('Set as Current Layer').click();
        await curves.getByTitle('Hide Layer (On)').click();
        await waitRaf(page);
        assert(await curves.getByTitle('Show Layer (Off)').isVisible(), 'The source CURVES layer did not turn off');
        await ghostPixels(-100, -100, 100, 100, 'scene-snap');
        await ribbon('draw', 'SPIRAL');
        await submitCli(page, '0,0');
        await submitCli(page, '20');
        await submitCli(page, '100');
        const [spiral] = await ents('polyline');
        assert(spiral?.layer === 'CURVES-2' && await curves.getByTitle('Show Layer (Off)').isVisible(), 'The spiral did not find an available CURVES layer');
        assert((await ghostPixels(-100, -100, 100, 100, 'scene-diff')) > 50, 'The spiral is invisible with CURVES turned off');
        await still('07-spiral-layer-fallback');
        return 'The spiral appears on CURVES-2 while CURVES remains off';
      });

      // 9. SKETCH: real freehand — drag with the mouse, smoothed into a polyline.
      await recordStep('SKETCH', 'Home › Draw ▾ › Freehand', 'Mouse drag', async () => {
        await fresh([-20, -100, 420, 100]);
        await ribbon('draw', 'SKETCH');
        await ghostPixels(0, -70, 400, 70, 'scene-snap');
        const s = await worldToPagePoint(page, 0, 0);
        await page.mouse.move(s.x, s.y);
        await waitRaf(page);
        assert((await crosshairPixels(s)) > 8, 'No initial crosshair to test freehand cursor tracking');
        await page.mouse.down();
        for (let i = 1; i <= 80; i++) {
          const p = await worldToPagePoint(page, i * 5, Math.sin(i / 8) * 60);
          await page.mouse.move(p.x, p.y);
          if (i === 40) {
            await waitRaf(page);
            assert((await crosshairPixels(p)) > 8 && (await crosshairPixels(s)) < 4, 'Freehand crosshair is still at the starting snap point');
            await still('08-freehand-crosshair');
          }
        }
        await page.mouse.up();
        await waitRaf(page);
        await enter();
        const pl = await ents('polyline');
        assert(pl.length === 1 && pl[0].layer === 'CURVES', 'Freehand did not make one polyline on CURVES');
        assert((await ghostPixels(0, -70, 400, 70, 'scene-diff')) > 50, 'Freehand is missing on the scene canvas');
        await still('08-freehand');
        const n = pl[0].vertices.length;
        const end = pl[0].vertices[n - 1];
        assert(n >= 6 && n < 80 && Math.abs(end.x - 400) < 6, `Freehand stroke not smoothed/complete (${n} vertices, end ${end.x})`);
        await undo();
        assert((await ents()).length === 0, 'One Ctrl+Z did not remove the freehand stroke');
        return `drag of 80 samples → polyline with ${n} vertices; Ctrl+Z removes it`;
      });

      // 10. SPLINECV: control-point spline from clicks; Undo.
      await recordStep('SPLINECV', 'Home › Draw ▾ › CV Spline', 'Clicks + Enter + Undo', async () => {
        await fresh([-50, -50, 350, 150]);
        await ribbon('draw', 'SPLINECV');
        await ghostPixels(0, 0, 300, 100, 'scene-snap');
        const cvs = [[0, 0], [100, 100], [200, 0], [300, 100]];
        for (const [x, y] of cvs) {
          await hoverW(x, y);
          await clickW(x, y);
        }
        await hoverW(335, 65);
        for (const [x, y] of cvs) {
          assert((await ghostPixels(x - 4, y - 4, x + 4, y + 4, 'cv-guide')) > 6, `No placed CV marker at ${x},${y}`);
        }
        assert((await ghostPixels(35, 35, 65, 65, 'cv-guide')) > 8, 'No visible dashed control polygon between the placed CV markers');
        await still('09-cv-spline-control-polygon');
        await enter();
        const sp = await ents('spline');
        assert(sp.length === 1 && sp[0].points.length === 4 && sp[0].mode === 'cv', `CV spline wrong: ${JSON.stringify(sp[0] && { n: sp[0].points.length, m: sp[0].mode })}`);
        assert(sp[0].points.every((p, i) => Math.hypot(p.x - cvs[i][0], p.y - cvs[i][1]) < 2), `CV spline vertices are not where the mouse clicked: ${JSON.stringify(sp[0].points)}`);
        assert(sp[0].layer === 'CURVES', 'CV Spline did not use CURVES');
        assert((await ghostPixels(0, 0, 300, 100, 'scene-diff')) > 50, 'CV Spline is missing on the scene canvas');
        await still('09-cv-spline');
        await undo();
        assert((await ents('spline')).length === 0, 'Undo did not remove the CV spline');
        return 'cv spline with 4 mouse-clicked control points; Undo removes it';
      });

      // 11. ELLIPSEARC: ghost in the steps, exact arc, Esc mid-way leaves nothing.
      await recordStep('ELLIPSEARC', 'Home › Draw ▾ › Ellip Arc', 'Ghost every step + Esc', async () => {
        await fresh([-150, -150, 150, 150]);
        await ribbon('draw', 'ELLIPSEARC');
        await ghostPixels(-5, 5, 105, 55, 'scene-snap');
        await clickW(0, 0);
        await hoverW(100, 30); // off the axis, so the crosshair band does not cover the ghost
        assert((await ghostPixels(-5, -5, 105, 35)) > 10, 'No axis ghost in step 2');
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
        // Hover along the final radial direction beyond the ellipse so the dynamic input box
        // cannot cover the active stroke that this test measures.
        await hoverW(0, 100);
        const refOnly = await ghostPixels(-5, 5, 105, 55, 'snap');
        await clickW(100, 0);
        await hoverW(0, 100);
        const changed = await ghostPixels(-5, 5, 105, 55, 'diff');
        await still('10-ellipse-arc-ghost');
        assert(changed > 40, `No arc ghost over the reference ellipse (${changed} px changed of ${refOnly})`);
        const solidCoverage = await ghostPixels(40, 22, 87, 51, 'solid-arc');
        assert(solidCoverage >= 0.95, `Active arc is broken or missing over the dashed reference (coverage ${solidCoverage})`);
        await clickW(0, 50);
        const e = (await ents('ellipse'))[0];
        const centrePx = await worldToPagePoint(page, 0, 0);
        const majorPx = await worldToPagePoint(page, 100, 0);
        const axisTolerance = 150 / Math.abs(majorPx.x - centrePx.x); // 1.5 px allows for both mouse-pick coordinates.
        assert(e && Math.abs(e.rx - 100) < axisTolerance && Math.abs(e.ry - 50) < axisTolerance, `Ellipse arc axes wrong ${JSON.stringify(e && [e.rx, e.ry])}`);
        assert(e.layer === 'CURVES', 'Ellip Arc did not use CURVES');
        assert((await ghostPixels(-5, 5, 105, 55, 'scene-diff')) > 30, 'Ellipse arc is missing from the scene canvas');
        await still('10-ellipse-arc');
        const sweep = ((e.endAngle - e.startAngle) + 2 * Math.PI) % (2 * Math.PI);
        assert(Math.abs(sweep - Math.PI / 2) < 0.02, `Ellipse arc sweep ${sweep}`);
        await undo();
        assert((await ents()).length === 0, 'One Ctrl+Z did not remove the ellipse arc');
        return 'ghost in steps 2/3/5 (arc over the reference ellipse); rx 100 ry 50, quarter arc; Esc leaves nothing; Ctrl+Z removes it';
      });

      // 12. BLEND: ghost before the 2nd click, exact end points, closed/same-end picks explained.
      await recordStep('BLEND', 'Home › Draw ▾ › Blend', 'Ghost + exact ends + errors', async () => {
        await fresh([-50, -100, 400, 250]);
        await line(0, 0, 100, 0);
        await line(200, 100, 300, 100);
        await rect(0, -80, 60, -40);
        await ghostPixels(110, 10, 190, 90, 'scene-snap');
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
        assert((await ghostPixels(110, 10, 190, 90, 'scene-diff')) > 20, 'The blend spline is missing on the scene canvas');
        await undo();
        assert((await ents('spline')).length === 0 && (await ents('line')).length === 2, 'One Ctrl+Z did not remove the blend');
        await ribbon('draw', 'BLEND');
        await chip(/Result: Blend spline only/);
        assert(await page.getByRole('button', { name: 'Result: Joined polyline' }).isVisible(), 'Joined polyline mode is not visible');
        assert((await active()).prompt.includes('Replaces curves of equal width'), 'Join mode does not warn it replaces the two curves');
        await ghostPixels(110, 10, 190, 90, 'scene-snap');
        await clickW(99, 0);
        await hoverW(201, 100);
        await still('11-blend-join-ghost');
        await clickW(201, 100);
        const joined = (await ents('polyline')).find((e) => !e.closed);
        assert(joined?.vertices.some((p) => Math.hypot(p.x - 100, p.y) < 1e-6) &&
          joined.vertices.some((p) => Math.hypot(p.x - 200, p.y - 100) < 1e-6) &&
          (await ents('spline')).length === 0 && (await ents('line')).length === 0, 'Join did not replace both source lines with one continuous path');
        assert((await ghostPixels(110, 10, 190, 90, 'scene-diff')) > 20, 'The joined path is missing on the scene canvas');
        const gripPixels = await ghostPixels(102, 3, 198, 97, 'grip');
        assert(joined.vertices.length <= 32 && gripPixels > 20 && gripPixels < 900, `The selected blend grip band is too dense (${joined.vertices.length} points, ${gripPixels} grip pixels)`);
        await still('11-blend');
        await undo();
        assert((await ents('line')).length === 2 && (await ents('polyline')).length === 1, 'One Ctrl+Z did not restore the source curves');
        return 'Tangent spline mode with ghost and exact ends. Join mode visibly produces one polyline. Ctrl+Z restores both sources.';
      });

      await recordStep('BLEND', 'Home › Draw · More curves › Blend', 'Retains polyline width and Undo', async () => {
        await fresh([-50, -100, 400, 250]);
        await ghostPixels(20, 3, 80, 5, 'scene-snap');
        for (const [x, y] of [[0, 0], [200, 100]]) {
          await submitCli(page, 'PLINE');
          await submitCli(page, `${x},${y}`);
          await submitCli(page, `${x + 100},${y}`);
          await enter();
          await page.keyboard.press('Escape');
          await clickW(x + 50, y);
          await submitCli(page, 'PEDIT');
          await submitCli(page, 'W');
          await submitCli(page, '12');
          await page.keyboard.press('Escape');
        }
        assert((await ents('polyline')).every((e) => e.width === 12), 'The two source paths must have width 12');
        await ribbon('draw', 'BLEND');
        await chip(/Result: Blend spline only/);
        await clickW(99, 0);
        await clickW(201, 100);
        const paths = await ents('polyline');
        assert(paths.length === 1 && paths[0].width === 12, 'Blend Join did not retain the polyline width');
        assert((await ghostPixels(20, 3, 80, 5, 'scene-diff')) > 10, 'Joined path no longer has visible width away from its centreline');
        await still('11-blend-join-width');
        await undo();
        const restored = await ents('polyline');
        assert(restored.length === 2 && restored.every((e) => e.width === 12), 'Undo did not restore both wide polylines');
        return 'One continuous path stays 12 units wide. Undo restores both wide sources.';
      });

      await recordStep('BLEND', 'Home › Draw · More curves › Blend', 'Join follows picked ends at a shared vertex', async () => {
        await fresh([-100, -90, 200, 150]);
        await line(0, 0, 100, 0);
        await line(100, 0, 100, 100);
        await ghostPixels(20, -25, 80, -3, 'scene-snap');
        await ribbon('draw', 'BLEND');
        await chip(/Result: Blend spline only/);
        await clickW(5, 0);
        await clickW(100, 10);
        const [path] = await ents('polyline');
        assert(path && !path.closed && (await ents('line')).length === 0, 'Shared endpoint prevented BLEND from joining the picked ends');
        const startsAtShared = Math.hypot(path.vertices[0].x - 100, path.vertices[0].y) < 1e-8;
        const last = path.vertices.at(-1);
        assert(startsAtShared && Math.hypot(last.x - 100, last.y - 100) < 1e-8, 'Joined path did not follow the picked orientation');
        assert((await ghostPixels(20, -25, 80, -3, 'scene-diff')) > 20, 'The join omitted the visible blend between the picked ends');
        await still('11-blend-join-shared-endpoint');
        await undo();
        assert((await ents('line')).length === 2, 'Undo did not restore the two paths sharing an endpoint');
        return 'The joined path follows the selected ends even when the source paths already meet.';
      });

      await recordStep('OSNAP & DIMLINEAR on Boolean Region (K4)', 'UNION + mouse DIMLINEAR + MOVE', 'Mouse clicks ~5 px off region corners snap to exact 100 and 80 dims and follow MOVE', async () => {
        await fresh([-40, -50, 180, 160]);
        await rect(0, 0, 100, 80);
        await rect(30, 60, 80, 120);
        await ribbon('insert', 'UNION');
        await clickW(50, 0);
        await clickW(55, 120);
        await enter();
        const regions = await ents('region');
        assert(regions.length === 1, `Expected 1 UNION region, got ${regions.length}`);

        // Click ~5 px away from corners (0,0) -> (100,0) with DIMLINEAR
        const clickNear = async (wx, wy, dxPx, dyPx) => {
          const p = await worldToPagePoint(page, wx, wy);
          await page.mouse.move(p.x + dxPx, p.y + dyPx);
          await waitRaf(page);
          await page.mouse.click(p.x + dxPx, p.y + dyPx);
          await waitRaf(page);
        };

        await submitCli(page, 'DIMLINEAR');
        await clickNear(0, 0, 5, -5);
        await clickNear(100, 0, -5, -5);
        await clickW(50, -22);

        await submitCli(page, 'DIMLINEAR');
        await clickNear(100, 0, -5, -5);
        await clickNear(100, 80, -5, 5);
        await clickW(128, 40);

        const dims = await ents('dimension');
        assert(dims.length === 2, `Expected 2 linear dimensions on region, got ${dims.length}`);
        const dWidth = Math.abs(dims[0].p2.x - dims[0].p1.x);
        const dHeight = Math.abs(dims[1].p2.y - dims[1].p1.y);
        assert(Math.abs(dWidth - 100) < 1e-4, `Expected exact 100 width on region, got ${dWidth}`);
        assert(Math.abs(dHeight - 80) < 1e-4, `Expected exact 80 height on region, got ${dHeight}`);

        // Associative MOVE of region keeps both dimensions locked at exact 100 and 80
        await clickW(10, 40);
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '25,15');
        const movedDims = await ents('dimension');
        assert(Math.abs(movedDims[0].p1.x - 25) < 1e-3 && Math.abs(movedDims[0].p2.x - 125) < 1e-3,
          `Associative width dim did not follow region MOVE: (${movedDims[0].p1.x},${movedDims[0].p2.x})`);
        assert(Math.abs(movedDims[1].p1.y - 15) < 1e-3 && Math.abs(movedDims[1].p2.y - 95) < 1e-3,
          `Associative height dim did not follow region MOVE: (${movedDims[1].p1.y},${movedDims[1].p2.y})`);
        return `Mouse DIMLINEAR ~5 px from UNION corners snapped to exact ${dWidth.toFixed(2)} and ${dHeight.toFixed(2)} and followed associative MOVE`;
      });

      await recordStep('STRETCH curved region dims & dynamic block XY stretch (region-maal-straek-01)', 'SUBTRACT + DIMLINEAR + STRETCH + Undo/Redo + Dynamic Block OSNAP', 'Each dim follows its own corner/hole, deformed hole detaches once keeping value & place, and dynamic block X-only hole keeps exact Center/Quadrant OSNAP', async () => {
        await fresh([-40, -100, 300, 160]);
        // Stepped plate where corner (160,20) + 40 lands on old corner (200,20)
        await submitCli(page, 'PLINE');
        for (const pt of ['0,0', '200,0', '200,20', '160,20', '160,100', '0,100', 'C']) {
          await submitCli(page, pt);
        }
        await circle(40, 50, 10);  // intact hole 1
        await circle(130, 60, 12); // straddles stretch window minX=130 -> deforms
        await ribbon('insert', 'SUBTRACT');
        await clickW(0, 50);
        await clickW(50, 50);
        await clickW(142, 60);
        await enter();
        const plates = await ents('region');
        assert(plates.length === 1 && plates[0].loops.length === 3, `Expected 1 plate region with 2 holes, got ${plates.length} / ${plates[0]?.loops.length}`);

        // Place 3 linear dimensions: stepped corner (0,20)->(200,20), intact hole (0,0)->(40,50), deformed hole (0,0)->(130,60)
        await submitCli(page, 'DIMLINEAR');
        await submitCli(page, '0,20');
        await submitCli(page, '200,20');
        await submitCli(page, '100,-25');

        await submitCli(page, 'DIMLINEAR');
        await submitCli(page, '0,0');
        await submitCli(page, '40,50');
        await submitCli(page, '20,-45');

        await submitCli(page, 'DIMLINEAR');
        await submitCli(page, '0,0');
        await submitCli(page, '130,60');
        await submitCli(page, '65,-65');

        const beforeDims = await ents('dimension');
        assert(beforeDims.length === 3, `Expected 3 dims, got ${beforeDims.length}`);
        const stepId = beforeDims[0].id;
        const h1Id = beforeDims[1].id;
        const h2Id = beforeDims[2].id;
        const stepRef2Before = beforeDims[0].assocRef2;
        assert(stepRef2Before?.pointRole === 'vertex', `Expected stepped corner vertex ref, got ${JSON.stringify(stepRef2Before)}`);
        assert(beforeDims[1].assocRef2?.pointRole === 'center' && beforeDims[2].assocRef2?.pointRole === 'center', 'Hole dims did not bind to circle centers');

        // Stretch crossing x in [130, 210], y in [-5, 110] by (+40, 0)
        await submitCli(page, 'STRETCH');
        await submitCli(page, '130,-5');
        await submitCli(page, '210,110');
        await submitCli(page, '0,0');
        await submitCli(page, '40,0');

        const afterStretchDims = await ents('dimension');
        const byId = (list, id) => list.find((d) => d.id === id);
        const sDim = byId(afterStretchDims, stepId);
        const h1Dim = byId(afterStretchDims, h1Id);
        const h2Dim = byId(afterStretchDims, h2Id);
        assert(Math.abs(sDim.p2.x - 240) < 1e-3 && Math.abs(sDim.p2.y - 20) < 1e-3, `Stepped corner dim jumped instead of following to (240,20): ${JSON.stringify(sDim.p2)}`);
        assert(sDim.assocRef2?.vertexIndex === stepRef2Before.vertexIndex, `Stepped corner ref changed vertexIndex ${stepRef2Before.vertexIndex} -> ${sDim.assocRef2?.vertexIndex}`);
        assert(h1Dim.assocRef2?.pointRole === 'center' && Math.abs(h1Dim.p2.x - 40) < 1e-3, 'Intact hole dim lost center link');
        assert(!h2Dim.assocRef1 && !h2Dim.assocRef2, `Deformed hole dim should be detached: ${JSON.stringify({ r1: h2Dim.assocRef1, r2: h2Dim.assocRef2 })}`);
        assert(Math.abs(h2Dim.p2.x - 130) < 1e-3 && Math.abs(h2Dim.p2.y - 60) < 1e-3, `Deformed hole dim did not keep its old value & place: ${JSON.stringify(h2Dim.p2)}`);
        await page.waitForFunction(
          () => window.__DESK2D_TEST__.getStateSummary().lastLogs.some((l) => /no longer linked|ikke længere koblet/i.test(l)),
          null,
          { timeout: 5000 },
        );
        const logsAfterStretch = (await summary()).lastLogs;
        const noticeCount1 = logsAfterStretch.filter((l) => /no longer linked|ikke længere koblet/i.test(l)).length;
        assert(noticeCount1 === 1, `Expected 1 detached-dimension notice after STRETCH, got ${noticeCount1}: ${JSON.stringify(logsAfterStretch.slice(-5))}`);

        // Follow-up MOVE of region moves linked dims, keeps detached dim fixed, and does NOT emit a second notice
        await clickW(0, 50);
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '10,5');
        await page.waitForFunction(
          () => window.__DESK2D_TEST__.getStateSummary().lastLogs.some((l) => /^MOVE: Displaced/.test(l)),
          null,
          { timeout: 5000 },
        );
        await waitRaf(page);
        const afterMoveDims = await ents('dimension');
        assert(Math.abs(byId(afterMoveDims, stepId).p2.x - 250) < 1e-3, 'Stepped corner dim did not follow subsequent MOVE');
        assert(Math.abs(byId(afterMoveDims, h1Id).p2.x - 50) < 1e-3, 'Intact hole dim did not follow subsequent MOVE');
        assert(Math.abs(byId(afterMoveDims, h2Id).p2.x - 130) < 1e-3, 'Detached hole dim moved unexpectedly');
        const noticeCount2 = (await summary()).lastLogs.filter((l) => /no longer linked|ikke længere koblet/i.test(l)).length;
        assert(noticeCount2 === 1, `Detached-dimension notice repeated on later edit (${noticeCount2})`);

        // Undo MOVE + Undo STRETCH restores 200 & associative hole2; Redo re-applies 240 & detached hole2
        await undo();
        await undo();
        const undoneDims = await ents('dimension');
        assert(Math.abs(byId(undoneDims, stepId).p2.x - 200) < 1e-3 && byId(undoneDims, h2Id).assocRef2?.pointRole === 'center', 'Undo did not restore pre-stretch dims & associativity');
        await page.locator('[data-testid="cad-overlay-canvas"]').focus().catch(() => {});
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        const redoneDims = await ents('dimension');
        assert(Math.abs(byId(redoneDims, stepId).p2.x - 240) < 1e-3 && !byId(redoneDims, h2Id).assocRef2, 'Redo did not reapply stretched corner dim & detached hole dim');

        // Dynamic block with X & Y stretch grips + curved region: X-only hole snaps exact Center (180,50) & Quadrant (190,50)
        await fresh();
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        const circleUnit = [];
        for (let i = 0; i < 48; i++) {
          const a = -(Math.PI * 2 * i) / 48;
          circleUnit.push({ x: Math.cos(a), y: Math.sin(a) });
        }
        const holePts = (cx, cy, r) => circleUnit.map((p) => ({ x: cx + p.x * r, y: cy + p.y * r }));
        const dynPlate = {
          id: 'dyn_reg_1',
          type: 'region',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          visible: true,
          loops: [
            [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }],
            holePts(50, 50, 10),
            holePts(150, 50, 10),
          ],
          curves: [
            { kind: 'circle', loopIndex: 1, center: { x: 50, y: 50 }, radius: 10 },
            { kind: 'circle', loopIndex: 2, center: { x: 150, y: 50 }, radius: 10 },
          ],
        };
        project.document.blocks = {
          ...(project.document.blocks || {}),
          DYN_PLATE_E2E: {
            name: 'DYN_PLATE_E2E',
            basePoint: { x: 0, y: 0 },
            entities: [dynPlate],
            dynamicParams: [
              { id: 'dp_w', name: 'W', kind: 'stretch', axis: 'x', position: { x: 100, y: 0 } },
              { id: 'dp_h', name: 'H', kind: 'stretch', axis: 'y', position: { x: 0, y: 100 } },
            ],
          },
        };
        project.document.entities = [
          {
            id: 'ins_dyn_e2e',
            type: 'insert',
            layer: '0',
            color: 'BYLAYER',
            linetype: 'BYLAYER',
            lineweight: -1,
            ltscale: 1,
            visible: true,
            blockName: 'DYN_PLATE_E2E',
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            dynamicValues: { stretchX: 30, stretchY: 25 },
          },
        ];
        const tabCount = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'dyn-region-xy.f2d',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(
          ({ tabs }) => {
            const s = window.__DESK2D_TEST__.getStateSummary();
            return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes('dyn-region-xy')) && s.entityCount === 1;
          },
          { tabs: tabCount },
          { timeout: 15000 },
        );
        for (const cmd of ['ZOOM', 'W', '-20,-20', '260,240']) await submitCli(page, cmd);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        // Mouse LINE from Center of X-only hole (180,50) to its East Quadrant (190,50)
        const clickNearDyn = async (wx, wy, dxPx, dyPx) => {
          const p = await worldToPagePoint(page, wx, wy);
          await page.mouse.move(p.x + dxPx, p.y + dyPx);
          await waitRaf(page);
          await page.mouse.click(p.x + dxPx, p.y + dyPx);
          await waitRaf(page);
        };
        await submitCli(page, 'LINE');
        await clickNearDyn(180, 50, 2, -2);
        await clickNearDyn(190, 50, 2, -2);
        await submitCli(page, '');
        const snapLines = await ents('line');
        assert(snapLines.length === 1, `Expected 1 snapped line on dynamic block hole, got ${snapLines.length}`);
        assert(
          Math.abs(snapLines[0].p1.x - 180) < 1e-3 && Math.abs(snapLines[0].p1.y - 50) < 1e-3,
          `Dynamic block X-only hole Center OSNAP missed (180,50): got ${JSON.stringify(snapLines[0].p1)}`,
        );
        assert(
          Math.abs(snapLines[0].p2.x - 190) < 1e-3 && Math.abs(snapLines[0].p2.y - 50) < 1e-3,
          `Dynamic block X-only hole Quadrant OSNAP missed (190,50): got ${JSON.stringify(snapLines[0].p2)}`,
        );
        return 'Stepped corner followed 200->240 (no jump), intact hole followed, deformed hole detached once & kept (130,60), Undo/Redo verified, dynamic block X-only hole snapped Center (180,50) & Quadrant (190,50)';
      });

      await recordStep('Region hole diameter/radius, SMARTDIM, error guidance & associativity (regionhul-diameter-01)', 'Ribbon Annotate > Diameter, Radius, Smart Dimension', 'Mouse picks on SUBTRACT hole & rounded corner', async () => {
        await fresh([-30, -30, 170, 110]);
        for (const cmd of ['RECTANG', 'F', '8', '0,0', '120,80']) await submitCli(page, cmd);
        await circle(60, 40, 15);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await submitCli(page, 'SUBTRACT');
        await clickW(60, 0);
        await clickW(75, 40);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const regs = await ents('region');
        assert(regs.length === 1 && regs[0].loops.length === 2, `Expected 1 region with 2 loops after SUBTRACT, got ${regs.length}`);

        // Ribbon Annotate > Diameter on round hole rim (60 + 15*cos45, 40 + 15*sin45)
        await clickRibbonTab(page, 'Annotate');
        await ctx.clickRibbonTool(page, /^Diameter$/i);
        assert((await active())?.name === 'DIMDIAMETER', 'Ribbon Diameter did not start DIMDIAMETER');
        await clickW(60 + 15 * Math.SQRT1_2, 40 + 15 * Math.SQRT1_2);
        await clickW(95, 72);

        // Ribbon Annotate > Radius on top-right rounded corner (center 112,72 R=8)
        await ctx.clickRibbonTool(page, /^Radius$/i);
        assert((await active())?.name === 'DIMRADIUS', 'Ribbon Radius did not start DIMRADIUS');
        await clickW(112 + 8 * Math.SQRT1_2, 72 + 8 * Math.SQRT1_2);
        await clickW(138, 92);

        const placed = await ents('dimension');
        assert(placed.length === 2, `Expected 2 dimensions (diameter + radius), got ${placed.length}`);
        const diaDim = placed.find((d) => d.dimType === 'diameter');
        const radDim = placed.find((d) => d.dimType === 'radius');
        assert(diaDim && radDim, 'Missing diameter or radius dimension');
        const diaR = Math.hypot(diaDim.p2.x - diaDim.p1.x, diaDim.p2.y - diaDim.p1.y);
        const radR = Math.hypot(radDim.p2.x - radDim.p1.x, radDim.p2.y - radDim.p1.y);
        assert(Math.abs(diaR * 2 - 30) < 1e-4, `Expected hole Ø30, got ${diaR * 2}`);
        assert(Math.abs(radR - 8) < 1e-4, `Expected corner R8, got ${radR}`);
        assert(diaDim.assocRef1?.entityId === regs[0].id && radDim.assocRef1?.entityId === regs[0].id, 'Dimensions must bind associatively to region');

        // Unmeasurable clicks explain WHY and WHAT TO DO and keep command waiting
        await ctx.clickRibbonTool(page, /^Diameter$/i);
        await clickW(60, 0); // straight bottom edge
        assert(/region edge is straight/i.test(await lastLogs()), `Expected straight region edge guidance, got: ${await lastLogs()}`);
        assert((await active())?.name === 'DIMDIAMETER', 'DIMDIAMETER should stay active after straight edge click');
        await clickW(20, 20); // interior of region
        assert(/inside the region/i.test(await lastLogs()), `Expected region interior guidance, got: ${await lastLogs()}`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // MOVE region by (+25, +10) -> hole diameter and corner radius follow
        await clickW(60, 0);
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '25,10');
        await waitRaf(page);
        const afterMove = await ents('dimension');
        const movedDia = afterMove.find((d) => d.dimType === 'diameter');
        const movedRad = afterMove.find((d) => d.dimType === 'radius');
        assert(Math.abs(movedDia.p1.x - 85) < 1e-3 && Math.abs(movedDia.p1.y - 50) < 1e-3, `Hole diameter center did not follow MOVE: ${JSON.stringify(movedDia.p1)}`);
        assert(Math.abs(movedRad.p1.x - 137) < 1e-3 && Math.abs(movedRad.p1.y - 82) < 1e-3, `Corner radius center did not follow MOVE: ${JSON.stringify(movedRad.p1)}`);

        // SMARTDIM on a fresh plate+hole region adds overall + Ø30 hole callout
        await fresh([-30, -30, 170, 110]);
        await rect(0, 0, 120, 80);
        await circle(60, 40, 15);
        await submitCli(page, 'SUBTRACT');
        await clickW(60, 0);
        await clickW(75, 40);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await clickRibbonTab(page, 'Annotate');
        await ctx.clickRibbonTool(page, /Smart Dim/i);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'SMARTDIM', null, { timeout: 5000 });
        await page.locator('.cli-opt-chip', { hasText: /^Apply$/i }).first().click();
        await waitRaf(page);
        const smartDims = await ents('dimension');
        const smartDia = smartDims.find((d) => d.dimType === 'diameter');
        assert(smartDia && Math.abs(Math.hypot(smartDia.p2.x - smartDia.p1.x, smartDia.p2.y - smartDia.p1.y) * 2 - 30) < 1e-3, 'SMARTDIM did not add Ø30 diameter for region hole');
        return 'DIMDIAMETER Ø30 on SUBTRACT hole, DIMRADIUS R8 on rounded corner, straight/interior guidance, associative MOVE follow, and SMARTDIM Ø30 verified';
      });

      await recordStep('Boolean aliases', 'Command line', 'Explicit abbreviations', async () => {
        await fresh();
        for (const [alias, name] of [['SUB', 'SUBTRACT'], ['ISECT', 'INTERSECT']]) {
          await submitCli(page, alias);
          assert((await active())?.name === name && (await active()).prompt.includes('Click'), alias + ' did not visibly start ' + name);
          await page.keyboard.press('Escape');
        }
        return 'SUB starts Subtract and ISECT starts Intersect with visible prompts';
      });
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
