/**
 * Suite 08 · 8.G[sketch_dimensions] — Sketch dimensions (SKETCHDIM, Parametric Preview group).
 *
 * Mouse-first L3 workflow: draw a rough line and a rough closed polyline, put dimensions on them from
 * Ribbon > Parametric > Sketch Dim, type the length in the dimension and watch the geometry follow.
 * Covers verb-first and noun-first, OSNAP while placing, the actionable error for a bad value, Esc,
 * a driven (reference) dimension in parentheses, double-click editing, and Undo / Redo.
 */

import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const lineLen = (l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
const lineMid = (l) => ({ x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 });
const edgeOf = (pl, i) => {
  const a = pl.vertices[i];
  const b = pl.vertices[(i + 1) % pl.vertices.length];
  return { p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } };
};
/** Same rule as the app's sketchDimensionTextPoint(): the middle of the dimension text. */
const dimTextPoint = (dim) => {
  const mx = (dim.p1.x + dim.p2.x) / 2;
  const my = (dim.p1.y + dim.p2.y) / 2;
  if (dim.dimType === 'linear' && dim.linearDir === 'horizontal') return { x: mx, y: dim.textPos.y };
  if (dim.dimType === 'linear' && dim.linearDir === 'vertical') return { x: dim.textPos.x, y: my };
  const dx = dim.p2.x - dim.p1.x;
  const dy = dim.p2.y - dim.p1.y;
  const l = Math.hypot(dx, dy);
  const nx = -dy / l;
  const ny = dx / l;
  const off = (dim.textPos.x - dim.p1.x) * nx + (dim.textPos.y - dim.p1.y) * ny;
  return { x: mx + nx * off, y: my + ny * off };
};

export default {
  id: 'sketch_dimensions',
  title: 'Sketch dimensions: rough sketch, mouse-placed driving dimensions, value in the dimension, driven, double-click edit, Esc & Undo',
  commands: ['SKETCHDIM'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, waitForMeasuredCanvas, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    // Optional review screenshots: SKETCHDIM_REVIEW_DIR=<ignored dir> SKETCHDIM_REVIEW_WIDTH=1280|1920.
    const reviewWidth = Number(process.env.SKETCHDIM_REVIEW_WIDTH) === 1920 ? 1920 : 1280;
    const viewport = reviewWidth === 1920 ? { width: 1920, height: 1080 } : { width: 1280, height: 800 };
    const evidenceDir = process.env.SKETCHDIM_REVIEW_DIR ? path.join(process.env.SKETCHDIM_REVIEW_DIR, String(reviewWidth)) : null;
    if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
    const capture = async (label) => {
      if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, `${label}.png`), animations: 'disabled' });
    };
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const moveTo = async (x, y) => {
      await waitForMeasuredCanvas(page);
      const pos = await worldToPagePoint(page, x, y);
      await page.mouse.move(pos.x, pos.y, { steps: 4 });
      await waitRaf(page);
      return pos;
    };
    const click = async (x, y) => {
      const pos = await moveTo(x, y);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
    };
    const scenePixels = () => page.getByTestId('cad-scene-canvas').evaluate((c) => c.toDataURL());
    const startTool = async () => {
      await clickRibbonTab(page, 'Parametric');
      await clickRibbonTool(page, /^Sketch Dim/i);
    };
    const expectStep = async (mode, label) => {
      const s = await state();
      assert(s.activeCommand?.name === 'SKETCHDIM' && s.activeCommand.mode === mode,
        `${label}: expected SKETCHDIM ${mode}, got ${JSON.stringify(s.activeCommand)}`);
      const modal = await inspectOpenModalForDeadEnd(page);
      assert(!modal.open, `${label}: SKETCHDIM must not open a modal (${modal.title})`);
      return s;
    };
    const entity = (doc, id) => doc.entities.find((e) => e.id === id);
    const dims = (doc) => doc.entities.filter((e) => e.type === 'dimension');
    const placeBox = page.getByTestId('sketch-dim-place-box');
    const editBox = page.getByTestId('sketch-dim-edit-box');

    try {
      await recordStep('Sketch Dim', 'Default program (Preview off)', 'No button, typed command refused with a way forward', async () => {
        const core = await ctx.openWorkflowPage({ viewport, enablePreview: false });
        try {
          await ctx.startBlankViaRibbon(core.page);
          await clickRibbonTab(core.page, 'Parametric');
          const btn = core.page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Sketch Dim/i });
          assert((await btn.count()) === 0, 'Sketch Dim must not be on the Parametric tab with Preview off');
          assert(await core.page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /Length \/ distance/i }).first().isVisible(),
            'The core Parametric tools must stay');
          await submitCli(core.page, 'SKETCHDIM');
          const s = await core.page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
          assert(!s.activeCommand, 'Typed SKETCHDIM must not start with Preview off');
          assert(s.lastLogs.some((l) => /Preview feature.*Show Preview/i.test(l)), 'Typed SKETCHDIM must say how to turn it on');
          assert(!core.guards.telemetry.pageErrors.length && !core.guards.telemetry.consoleErrors.length, 'Console/page errors (core)');
        } finally {
          await core.context.close();
        }
        return 'hidden and refused in the default program';
      });

      let lineId;
      let plId;
      await recordStep('Sketch Dim', 'Rough sketch with the mouse', 'LINE + closed PLINE', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['ZOOM', 'W', '-40,-50', '170,130']) await submitCli(page, input);
        await submitCli(page, 'LINE');
        await click(10, 90);
        await click(72, 93);
        await key('Escape');
        await submitCli(page, 'PLINE');
        for (const [x, y] of [[0, 0], [97, 4], [102, 61], [-3, 57]]) await click(x, y);
        await submitCli(page, 'C');
        await key('Escape');
        const doc = await getActiveDoc(page);
        const line = doc.entities.find((e) => e.type === 'line');
        const pl = doc.entities.find((e) => e.type === 'polyline');
        assert(line && pl && pl.closed && pl.vertices.length === 4, 'Expected one rough line and one closed 4-vertex polyline');
        lineId = line.id;
        plId = pl.id;
        return `line ${lineLen(line).toFixed(2)} long, closed polyline with 4 edges`;
      });

      let lineDimId;
      await recordStep('Sketch Dim', 'Ribbon > Parametric > Sketch Dim', 'Verb-first: pick, place, actionable error, value', async () => {
        await key('Escape');
        assert((await state()).selectionIds.length === 0, 'Verb-first needs an empty selection');
        await startTool();
        await expectStep('PICK', 'Start');
        const banner = page.locator('.drafting-prompt');
        assert(await banner.isVisible() && /line or a polyline edge/i.test(await banner.innerText()), 'Missing pick prompt');

        // A click in empty space explains what to do and keeps the tool running.
        await click(40, 120);
        const empty = await expectStep('PICK', 'Empty click');
        assert(empty.lastLogs.some((l) => /There is no line here/i.test(l)), 'Empty click must explain what to click');

        const line = entity(await getActiveDoc(page), lineId);
        const mid = lineMid(line);
        await click(mid.x, mid.y);
        await expectStep('PLACE', 'Pick line');
        const before = await scenePixels();
        const depth = (await state()).undoDepth;
        await click(mid.x - 0.5, mid.y + 12);
        await expectStep('VALUE', 'Place');
        const input = page.getByTestId('sketch-dim-place-box-input');
        assert(await placeBox.isVisible(), 'The value box must sit in the dimension');
        assert(near(Number(await input.inputValue()), lineLen(line), 0.01), 'The box must show the measured length');
        assert(await input.evaluate((el) => el === document.activeElement), 'The value box must have focus');
        await capture('01-value-box');

        await input.fill('0');
        await key('Enter');
        await expectStep('VALUE', 'Zero value');
        const error = page.getByTestId('sketch-dim-place-box-error');
        assert(await error.isVisible() && /greater than 0/i.test(await error.innerText()), 'A zero length must explain the fix');
        assert((await state()).undoDepth === depth && dims(await getActiveDoc(page)).length === 0, 'A refused value must not change the drawing');
        await capture('02-zero-error');

        await input.fill('60');
        await key('Enter');
        await expectStep('PICK', 'After value');
        const doc = await getActiveDoc(page);
        const after = entity(doc, lineId);
        const placed = dims(doc);
        assert(near(lineLen(after), 60), `Line must be 60 long, got ${lineLen(after)}`);
        assert(placed.length === 1, 'Expected one dimension');
        const rule = (doc.constraints ?? []).find((c) => c.dimensionId === placed[0].id);
        assert(rule && rule.kind === 'distance' && rule.entityIds[0] === lineId, 'The dimension must own a distance rule on the line');
        assert((await state()).undoDepth === depth + 1, 'One dimension = one Undo step');
        assert(await scenePixels() !== before, 'The canvas must show the changed geometry');
        assert(!(await placeBox.count()), 'The value box must close after Enter');
        lineDimId = placed[0].id;
        await capture('03-line-60');
        return 'line driven to 60; zero value refused with a fix';
      });

      await recordStep('Sketch Dim', 'Esc', 'Cancel a dimension in progress', async () => {
        await expectStep('PICK', 'Still running');
        const depth = (await state()).undoDepth;
        const count = (await getActiveDoc(page)).entities.length;
        const bottom = lineMid(edgeOf(entity(await getActiveDoc(page), plId), 0));
        await click(bottom.x, bottom.y);
        await expectStep('PLACE', 'Pick edge');
        await click(bottom.x, bottom.y - 10);
        await expectStep('VALUE', 'Place');
        await key('Escape');
        const s = await state();
        assert(!s.activeCommand, 'Esc in the value box must end the tool');
        assert(s.undoDepth === depth && (await getActiveDoc(page)).entities.length === count, 'Esc must not add anything');
        return 'Esc removed the half-made dimension';
      });

      await recordStep('Sketch Dim', 'Noun-first polyline', 'Horizontal chip, OSNAP while placing', async () => {
        const pl = entity(await getActiveDoc(page), plId);
        const right = lineMid(edgeOf(pl, 1));
        await click(right.x, right.y);
        assert(JSON.stringify((await state()).selectionIds) === JSON.stringify([plId]), 'Clicking the polyline must select it');
        await startTool();
        const s = await expectStep('PICK', 'Noun-first');
        assert(/selected polyline/i.test(s.activeCommand.prompt), 'Noun-first must ask for an edge of the selected polyline');

        // Only the selected polyline's edges can be picked.
        const line = entity(await getActiveDoc(page), lineId);
        const lm = lineMid(line);
        await click(lm.x, lm.y);
        const other = await expectStep('PICK', 'Other object');
        assert(other.lastLogs.some((l) => /Only the selected polyline/i.test(l)), 'Clicking another line must explain the selection limit');

        const bottom = lineMid(edgeOf(pl, 0));
        await click(bottom.x, bottom.y);
        await expectStep('PLACE', 'Pick bottom edge');
        await page.locator('.cli-opt-chip', { hasText: /^Horizontal$/i }).click();
        await waitRaf(page);
        const placing = await expectStep('PLACE', 'Horizontal chip');
        assert(/horizontal/i.test(placing.activeCommand.prompt), 'The prompt must name the horizontal direction');

        // OSNAP is live while placing: hovering near the line's end snaps to it.
        await moveTo(line.p1.x + 0.6, line.p1.y + 0.4);
        const snap = (await state()).overlayState.snap;
        assert(snap && near(snap.point.x, line.p1.x, 1e-6) && near(snap.point.y, line.p1.y, 1e-6),
          `Placement must use OSNAP, got ${JSON.stringify(snap)}`);
        await click(bottom.x, bottom.y - 12);
        await expectStep('VALUE', 'Place horizontal');
        await capture('04-horizontal-value');
        await page.getByTestId('sketch-dim-place-box-input').fill('100');
        await key('Enter');
        await expectStep('PICK', 'After value');
        const after = entity(await getActiveDoc(page), plId);
        const dx = after.vertices[1].x - after.vertices[0].x;
        assert(near(Math.abs(dx), 100), `Bottom edge must span 100 horizontally, got ${dx}`);
        assert(after.closed && after.vertices.length === 4, 'The polyline must stay closed');
        await key('Escape');
        assert(!(await state()).activeCommand, 'Esc ends the tool');
        return 'polyline bottom edge driven to 100 horizontally; OSNAP endpoint while placing';
      });

      await recordStep('Sketch Dim', 'Driven dimension', 'Already determined length → in parentheses', async () => {
        await key('Escape');
        const doc0 = await getActiveDoc(page);
        const rules = (doc0.constraints ?? []).length;
        await startTool();
        const bottom = lineMid(edgeOf(entity(doc0, plId), 0));
        await click(bottom.x, bottom.y);
        await expectStep('PLACE', 'Pick bottom edge again');
        await page.locator('.cli-opt-chip', { hasText: /^Horizontal$/i }).click();
        await waitRaf(page);
        await click(bottom.x, bottom.y - 24);
        await expectStep('VALUE', 'Place');
        await key('Enter');
        await expectStep('PICK', 'After driven');
        const doc = await getActiveDoc(page);
        const driven = dims(doc).find((d) => d.textOverride === '(<>)');
        assert(driven, 'A second dimension on a determined length must become driven (in parentheses)');
        assert((doc.constraints ?? []).length === rules, 'A driven dimension adds no rule');
        assert((await state()).lastLogs.some((l) => /driven/i.test(l)), 'The log must say it was added as driven');
        await capture('05-driven');
        await key('Escape');
        return 'redundant dimension added as driven "(<>)"';
      });

      await recordStep('Sketch Dim', 'Double-click a dimension', 'Change the value in the dimension, Undo / Redo', async () => {
        await key('Escape');
        const doc0 = await getActiveDoc(page);
        const dim = entity(doc0, lineDimId);
        const t = dimTextPoint(dim);
        const pos = await worldToPagePoint(page, t.x, t.y);
        await page.mouse.dblclick(pos.x, pos.y);
        await waitRaf(page);
        assert(await editBox.isVisible(), 'Double-click on the dimension must open its value box');
        const input = page.getByTestId('sketch-dim-edit-box-input');
        assert((await input.inputValue()) === '60', 'The box must show the driving value');
        await capture('06-edit-box');
        const depth = (await state()).undoDepth;

        await key('Escape');
        assert(!(await editBox.count()) && (await state()).undoDepth === depth, 'Esc closes the box without a change');
        assert((await state()).selectionIds.length === 0, 'Closing the box ends the selection the double-click made');

        await page.mouse.dblclick(pos.x, pos.y);
        await waitRaf(page);
        await page.getByTestId('sketch-dim-edit-box-input').fill('75');
        await key('Enter');
        const changed = await getActiveDoc(page);
        assert(near(lineLen(entity(changed, lineId)), 75), 'The line must follow the new value');
        assert((await state()).undoDepth === depth + 1 && !(await editBox.count()), 'One Undo step, box closed');
        assert((await state()).selectionIds.length === 0, 'After the edit a plain click must not add to an old selection');
        await capture('07-line-75');

        await key('Control+z');
        assert(near(lineLen(entity(await getActiveDoc(page), lineId)), 60), 'Undo must restore 60');
        await key('Control+y');
        assert(near(lineLen(entity(await getActiveDoc(page), lineId)), 75), 'Redo must restore 75');
        return 'double-click edit 60 → 75, Esc, Undo and Redo';
      });

      await recordStep('Sketch Dim', 'Undo a placed dimension', 'Dimension and rule leave together', async () => {
        // Back past: edit, driven, polyline dimension, line dimension.
        for (let i = 0; i < 4; i++) await key('Control+z');
        const doc = await getActiveDoc(page);
        assert(dims(doc).length === 0 && !(doc.constraints ?? []).some((c) => c.dimensionId), 'Undo must remove dimensions and their rules');
        const line = entity(doc, lineId);
        assert(!near(lineLen(line), 60, 0.01), 'Undo must restore the rough length');
        for (let i = 0; i < 4; i++) await key('Control+y');
        const redone = await getActiveDoc(page);
        assert(dims(redone).length === 3 && near(lineLen(entity(redone, lineId)), 75), 'Redo must bring everything back');
        return 'Undo/Redo of all four steps';
      });

      await recordStep('Sketch Dim', 'Horizontal line: Length, then Horizontal', 'Tilts instead of a false conflict; grip drag slides the line', async () => {
        await key('Escape');
        await submitCli(page, 'LINE');
        for (const input of ['115,10', '160,10']) await submitCli(page, input);
        await key('Escape');
        const flat = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line').at(-1);
        assert(flat && near(flat.p1.y, flat.p2.y, 1e-9), 'Expected an exactly horizontal line');
        const put = async (orient, offset, value) => {
          const cur = entity(await getActiveDoc(page), flat.id);
          const m = lineMid(cur);
          await click(m.x, m.y);
          await expectStep('PLACE', 'Pick flat line');
          if (orient) {
            await page.locator('.cli-opt-chip', { hasText: new RegExp('^' + orient + '$', 'i') }).click();
            await waitRaf(page);
          }
          await click(m.x + offset[0], m.y + offset[1]);
          await expectStep('VALUE', 'Place on flat line');
          await page.getByTestId('sketch-dim-place-box-input').fill(value);
          await key('Enter');
        };
        await startTool();
        await put(null, [0, 8], '60');
        await expectStep('PICK', 'Length 60');
        await put('Horizontal', [0, -14], '30');
        const after = await expectStep('PICK', 'Horizontal 30');
        assert(!(await placeBox.count()), 'No false conflict expected: ' + after.lastLogs.at(-1));
        let cur = entity(await getActiveDoc(page), flat.id);
        assert(near(lineLen(cur), 60, 1e-5) && near(Math.abs(cur.p2.x - cur.p1.x), 30, 1e-5), 'Length 60 and horizontal 30 must both hold');
        await key('Escape');

        // Select the line, then drag its end grip (click-click) to a new place: that end follows the mouse.
        // Click 85 % along the line: the two dimension texts sit over its middle (text drawn on top wins there).
        await click(cur.p1.x + (cur.p2.x - cur.p1.x) * 0.85, cur.p1.y + (cur.p2.y - cur.p1.y) * 0.85);
        assert(JSON.stringify((await state()).selectionIds) === JSON.stringify([flat.id]), 'The line must be selected');
        const end = cur.p2;
        await click(end.x, end.y);
        const target = { x: end.x, y: end.y - 88 };
        await moveTo(target.x, target.y);
        await click(target.x, target.y);
        cur = entity(await getActiveDoc(page), flat.id);
        const tol = 0.6; // grid/OSNAP may round the clicked point slightly
        assert(Math.hypot(cur.p2.x - target.x, cur.p2.y - target.y) <= tol,
          'The dragged end must follow the mouse: ' + JSON.stringify(cur.p2) + ' vs ' + JSON.stringify(target));
        assert(near(lineLen(cur), 60, 1e-5) && near(Math.abs(cur.p2.x - cur.p1.x), 30, 1e-5), 'The dimensions must still hold after the drag');
        await capture('09-flat-line-grip');
        await key('Escape');

        // The dimension's own end grip drags the line end it measures (dimension and line are one object).
        const alignedDim = (await getActiveDoc(page)).entities.find((e) => e.type === 'dimension' && e.dimType === 'aligned' && e.assocRef1?.entityId === flat.id);
        assert(alignedDim, 'Expected the aligned sketch dimension of the flat line');
        const tp = dimTextPoint(alignedDim);
        await click(tp.x, tp.y);
        assert(JSON.stringify((await state()).selectionIds) === JSON.stringify([alignedDim.id]), 'The dimension must be selected');
        const start = entity(await getActiveDoc(page), flat.id).p1;
        await click(start.x, start.y);
        // Square to the line, away from the plate and from the line's own extension, so no object snap catches it.
        const target2 = { x: start.x + 8.66, y: start.y + 5 };
        await moveTo(target2.x, target2.y);
        await click(target2.x, target2.y);
        cur = entity(await getActiveDoc(page), flat.id);
        assert(Math.hypot(cur.p1.x - target2.x, cur.p1.y - target2.y) <= tol,
          'Dragging the dimension end grip must move the line end: ' + JSON.stringify(cur.p1) + ' vs ' + JSON.stringify(target2));
        assert(near(lineLen(cur), 60, 1e-5) && near(Math.abs(cur.p2.x - cur.p1.x), 30, 1e-5), 'The dimensions must still hold after the dimension grip drag');
        await capture('10-dim-grip');
        await key('Escape');
        return 'flat line tilted to 60/30; grip drag kept the dimensions and followed the mouse';
      });

      await recordStep('Sketch Dim', 'Value box at the top of the canvas', 'Error text stays fully visible', async () => {
        await key('Escape');
        await waitForMeasuredCanvas(page);
        const rect = await page.getByTestId('cad-scene-canvas').boundingBox();
        await startTool();
        const line = entity(await getActiveDoc(page), lineId);
        const lm = lineMid(line);
        await click(lm.x, lm.y);
        await expectStep('PLACE', 'Pick line');
        // Place the dimension line just under the top edge of the canvas, above the line.
        const lp = await worldToPagePoint(page, lm.x, lm.y);
        await page.mouse.move(lp.x, rect.y + 22, { steps: 4 });
        await waitRaf(page);
        await page.mouse.click(lp.x, rect.y + 22);
        await waitRaf(page);
        await expectStep('VALUE', 'Place at the top');
        await page.getByTestId('sketch-dim-place-box-input').fill('0');
        await key('Enter');
        const box = await placeBox.boundingBox();
        const err = page.getByTestId('sketch-dim-place-box-error');
        const eb = await err.boundingBox();
        assert(box && eb && box.y >= rect.y - 0.5 && box.y + box.height <= rect.y + rect.height + 0.5 && eb.y >= rect.y - 0.5,
          `Value box must stay inside the canvas: box ${JSON.stringify(box)} canvas ${JSON.stringify(rect)}`);
        assert(/^A length must be greater than 0/.test((await err.innerText()).trim()), 'The whole error text must be readable');
        await capture('08-top-error');
        await key('Escape');
        assert(!(await state()).activeCommand, 'Esc ends the tool');
        return 'box clamped inside the canvas with the full message';
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
      return 'SKETCHDIM mouse-first workflow';
    } finally {
      await context.close();
    }
  },
};
