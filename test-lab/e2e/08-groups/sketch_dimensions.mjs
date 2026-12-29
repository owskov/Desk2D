/**
 * Suite 08 · 8.G[sketch_dimensions] — Sketch dimensions (SKETCHDIM, Parametric Preview group).
 *
 * Mouse-first L3 workflow: draw a rough line and a rough closed polyline, put dimensions on them from
 * Ribbon > Parametric > Sketch Dim, type the length in the dimension and watch the geometry follow.
 * Covers verb-first and noun-first, OSNAP while placing, the actionable error for a bad value, Esc,
 * a driven (reference) dimension in parentheses, double-click editing, and Undo / Redo.
 * Phase 2: radius / diameter on a circle and an arc (R/Ø chips, 12,5 typed with a decimal comma), an angle
 * between two lines with the quadrant chosen by the mouse, a conflict named in plain words and outlined in red
 * with Add as driven in the box, Esc in the box back to picking, and double-click edits of a diameter and an angle.
 */

import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const lineDeg = (l) => (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
const lineLen = (l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
const lineMid = (l) => ({ x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 });
const edgeOf = (pl, i) => {
  const a = pl.vertices[i];
  const b = pl.vertices[(i + 1) % pl.vertices.length];
  return { p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } };
};
/** Same rule as the app's sketchDimensionTextPoint(): the middle of the dimension text. */
const dimTextPoint = (dim) => {
  if (dim.dimType === 'radius' || dim.dimType === 'diameter') return { ...dim.textPos };
  if (dim.dimType === 'angular') {
    const u = (p) => { const l = Math.hypot(p.x - dim.p1.x, p.y - dim.p1.y); return { x: (p.x - dim.p1.x) / l, y: (p.y - dim.p1.y) / l }; };
    const u1 = u(dim.p2);
    const u2 = u(dim.p3);
    const r = Math.hypot(dim.textPos.x - dim.p1.x, dim.textPos.y - dim.p1.y);
    const m = Math.hypot(u1.x + u2.x, u1.y + u2.y);
    return { x: dim.p1.x + ((u1.x + u2.x) / m) * r, y: dim.p1.y + ((u1.y + u2.y) / m) * r };
  }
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
  title: 'Sketch dimensions: rough sketch, mouse-placed driving lengths, radii, diameters and angles, value in the dimension, conflicts, driven, double-click edit, Esc & Undo',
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
        assert(await banner.isVisible() && /polyline edge, a circle or an arc/i.test(await banner.innerText()), 'Missing pick prompt');

        // A click in empty space explains what to do and keeps the tool running.
        await click(40, 120);
        const empty = await expectStep('PICK', 'Empty click');
        assert(empty.lastLogs.some((l) => /There is no line, circle or arc here/i.test(l)), 'Empty click must explain what to click');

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

      await recordStep('Sketch Dim', 'Esc', 'Esc in the box goes back to picking, Esc again ends', async () => {
        await expectStep('PICK', 'Still running');
        const depth = (await state()).undoDepth;
        const count = (await getActiveDoc(page)).entities.length;
        const bottom = lineMid(edgeOf(entity(await getActiveDoc(page), plId), 0));
        await click(bottom.x, bottom.y);
        await expectStep('PLACE', 'Pick edge');
        await click(bottom.x, bottom.y - 10);
        await expectStep('VALUE', 'Place');
        await key('Escape');
        const back = await expectStep('PICK', 'Esc in the value box');
        assert(back.lastLogs.some((l) => /not added/i.test(l)), 'Esc in the box must say the dimension was not added');
        assert(!(await placeBox.count()), 'Esc must close the value box');
        assert(back.undoDepth === depth && (await getActiveDoc(page)).entities.length === count, 'Esc must not add anything');
        await key('Escape');
        assert(!(await state()).activeCommand, 'Esc again must end the tool');
        return 'Esc went back to picking without the half-made dimension; Esc again ended the tool';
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
        await expectStep('PICK', 'Esc in the box');
        await key('Escape');
        assert(!(await state()).activeCommand, 'Esc again ends the tool');
        return 'box clamped inside the canvas with the full message';
      });

      // ---------------------------------------------------------------- phase 2: circles, arcs and angles
      const redPixels = () => page.evaluate(() => {
        const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
        const d = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 120 && d[i] > 200 && d[i + 1] < 110 && d[i + 2] < 110) n++;
        return n;
      });
      const boxLabel = (box) => box.locator('.constraint-inline-kind').innerText();
      let circleId;
      let arcId;
      await recordStep('Sketch Dim', 'Circle and arc', 'Diameter by default on a circle, Radius on an arc, R/Ø chips, decimal comma', async () => {
        await key('Escape');
        for (const input of ['ZOOM', 'W', '-60,-120', '220,160']) await submitCli(page, input);
        for (const input of ['CIRCLE', '140,100', '12']) await submitCli(page, input);
        await key('Escape');
        for (const input of ['ARC', '115,60', '125,70', '135,60']) await submitCli(page, input);
        await key('Escape');
        const doc0 = await getActiveDoc(page);
        circleId = doc0.entities.find((e) => e.type === 'circle')?.id;
        arcId = doc0.entities.find((e) => e.type === 'arc')?.id;
        assert(circleId && arcId, 'Expected a circle and an arc');
        const depth = (await state()).undoDepth;

        await startTool();
        await expectStep('PICK', 'Start');
        await click(140, 100); // Circle centre
        const placing = await expectStep('PLACE', 'Pick the circle');
        assert(/diameter dimension/i.test(placing.activeCommand.prompt), 'A circle must start as a diameter: ' + placing.activeCommand.prompt);
        assert(await page.locator('.cli-opt-chip', { hasText: /^Radius$/i }).isVisible() &&
          await page.locator('.cli-opt-chip', { hasText: /^Diameter$/i }).isVisible(), 'Radius and Diameter chips must be offered');
        await moveTo(168, 112);
        await capture('11-circle-ghost');
        await click(168, 112);
        await expectStep('VALUE', 'Place the diameter');
        assert(/^Diameter$/i.test((await boxLabel(placeBox)).trim()), 'The box must say Diameter');
        const input = page.getByTestId('sketch-dim-place-box-input');
        assert(near(Number(await input.inputValue()), 24, 0.01), 'The box must show the measured diameter');
        await input.fill('30');
        await key('Enter');
        await expectStep('PICK', 'After the diameter');
        let doc = await getActiveDoc(page);
        const circle = entity(doc, circleId);
        assert(near(circle.radius, 15) && near(circle.center.x, 140) && near(circle.center.y, 100), 'The circle must get diameter 30 around the same centre');
        const dRule = (doc.constraints ?? []).find((c) => c.kind === 'diameter' && c.entityIds[0] === circleId);
        assert(dRule?.dimensionId && entity(doc, dRule.dimensionId)?.dimType === 'diameter', 'The diameter dimension must own the existing diameter rule');
        assert((await state()).undoDepth === depth + 1, 'One dimension = one Undo step');
        await capture('12-circle-30');

        // The arc starts as a radius; 12,5 with a decimal comma is 12.5.
        await click(125, 70);
        const arcPlace = await expectStep('PLACE', 'Pick the arc');
        assert(/radius dimension/i.test(arcPlace.activeCommand.prompt), 'An arc must start as a radius');
        await page.locator('.cli-opt-chip', { hasText: /^Diameter$/i }).click();
        await waitRaf(page);
        assert(/diameter dimension/i.test((await state()).activeCommand.prompt), 'The Diameter chip must switch to Ø');
        await page.locator('.cli-opt-chip', { hasText: /^Radius$/i }).click();
        await waitRaf(page);
        await click(138, 82);
        await expectStep('VALUE', 'Place the radius');
        assert(/^Radius$/i.test((await boxLabel(placeBox)).trim()), 'The box must say Radius');
        const radiusInput = page.getByTestId('sketch-dim-place-box-input');
        const question = page.getByTestId('comma-choice-dialog');
        const decimal = page.getByTestId('comma-choice-decimal');
        const radiusBefore = entity(await getActiveDoc(page), arcId).radius;
        const arcDepth = (await state()).undoDepth;
        const stillTypingRadius = async (label) => {
          const s = await state();
          assert(s.activeCommand?.name === 'SKETCHDIM' && s.activeCommand.mode === 'VALUE', `${label}: the radius step must wait, got ${JSON.stringify(s.activeCommand)}`);
          assert(await placeBox.isVisible() && await radiusInput.inputValue() === '12,5', `${label}: the box must keep 12,5`);
          assert(near(entity(await getActiveDoc(page), arcId).radius, radiusBefore) && s.undoDepth === arcDepth, `${label}: nothing may change yet`);
        };
        await radiusInput.fill('12,5');
        await key('Enter');
        // The first number with a comma asks once whether it is a point or a number (#252); the dimension waits.
        // In English the default "Separates x and y" has the focus (#252, command_comma_number_default); Danish and
        // other decimal-comma languages focus Decimal mark.
        await question.waitFor();
        const separator = page.getByTestId('comma-choice-separator');
        assert(await separator.evaluate((el) => el === document.activeElement), 'The default "Separates x and y" must have the focus in the English comma question');
        await stillTypingRadius('Comma question open');
        // Esc closes only the question: the dimension, its box and the typed 12,5 stay.
        await key('Escape');
        await question.waitFor({ state: 'hidden' });
        await stillTypingRadius('Esc in the comma question');
        // Answer with the mouse: Enter in the box asks again, and Decimal mark applies 12,5 without typing it again.
        await radiusInput.focus();
        await key('Enter');
        await question.waitFor();
        await decimal.click();
        await waitRaf(page);
        await expectStep('PICK', 'After the radius');
        doc = await getActiveDoc(page);
        assert(near(entity(doc, arcId).radius, 12.5), 'The arc must get radius 12.5 from "12,5"');
        const rRule = (doc.constraints ?? []).find((c) => c.kind === 'radius' && c.entityIds[0] === arcId);
        assert(rRule?.dimensionId && rRule.expression === '12.5', 'The radius rule must store 12.5, got ' + JSON.stringify(rRule));
        assert((await state()).undoDepth === arcDepth + 1, 'The radius must be one Undo step');
        await capture('13-arc-12-5');
        return 'circle Ø30 and arc R12.5 (typed 12,5, comma question with the default focused: Esc kept everything, Decimal mark by mouse), one Undo step each';
      });

      await recordStep('Sketch Dim', 'Comma question by keyboard', 'First 12,5 in a new window: Tab to Decimal mark and Enter answer the question and place the dimension', async () => {
        const kb = await ctx.openWorkflowPage({ viewport });
        const p = kb.page;
        const kbState = () => p.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const clickAt = async (x, y) => {
          await waitForMeasuredCanvas(p);
          const pos = await worldToPagePoint(p, x, y);
          await p.mouse.move(pos.x, pos.y, { steps: 4 });
          await waitRaf(p);
          await p.mouse.click(pos.x, pos.y);
          await waitRaf(p);
        };
        try {
          await ctx.startBlankViaRibbon(p);
          for (const input of ['ZOOM', 'W', '-60,-120', '220,160']) await submitCli(p, input);
          for (const input of ['CIRCLE', '140,100', '12']) await submitCli(p, input);
          await p.keyboard.press('Escape');
          const id = (await getActiveDoc(p)).entities.find((e) => e.type === 'circle')?.id;
          await clickRibbonTab(p, 'Parametric');
          await clickRibbonTool(p, /^Sketch Dim/i);
          await clickAt(152, 100);
          await clickAt(168, 112);
          const before = await kbState();
          assert(before.activeCommand?.name === 'SKETCHDIM' && before.activeCommand.mode === 'VALUE', 'Expected the diameter box, got ' + JSON.stringify(before.activeCommand));
          const box = p.getByTestId('sketch-dim-place-box-input');
          assert(await box.evaluate((el) => el === document.activeElement), 'The diameter box must have the focus');
          await p.keyboard.press('Control+A');
          await p.keyboard.type('12,5');
          await p.keyboard.press('Enter');
          const q = p.getByTestId('comma-choice-dialog');
          await q.waitFor();
          // English focuses "Separates x and y" (#252); Tab moves to Decimal mark and Enter answers it.
          await p.keyboard.press('Tab');
          assert(await p.getByTestId('comma-choice-decimal').evaluate((el) => el === document.activeElement), 'Tab must move to Decimal mark');
          await p.keyboard.press('Enter');
          await q.waitFor({ state: 'hidden' });
          await waitRaf(p);
          const after = await kbState();
          assert(after.activeCommand?.name === 'SKETCHDIM' && after.activeCommand.mode === 'PICK', 'Enter in the question must place the dimension, got ' + JSON.stringify(after.activeCommand));
          const doc = await getActiveDoc(p);
          assert(near(entity(doc, id).radius, 6.25), 'The circle must get diameter 12.5 from "12,5"');
          const rule = (doc.constraints ?? []).find((c) => c.kind === 'diameter' && c.entityIds[0] === id);
          assert(rule?.dimensionId && rule.expression === '12.5', 'The diameter rule must store 12.5, got ' + JSON.stringify(rule));
          assert(after.undoDepth === before.undoDepth + 1, 'The diameter must be one Undo step');
          assert(await p.evaluate(() => localStorage.getItem('desk2d_command_comma_v1')) === 'decimal', 'The answer must be remembered');
          assert(!kb.guards.telemetry.pageErrors.length && !kb.guards.telemetry.consoleErrors.length, 'Console/page errors (keyboard window)');
        } finally {
          await kb.context.close();
        }
        return 'Ø12.5 from the keyboard alone: 12,5 Enter, Tab to Decimal mark, Enter, one Undo step, choice remembered';
      });

      await recordStep('Sketch Dim', 'Conflict', 'Names the dimension in the way, outlines it in red, Add as driven in the box', async () => {
        await expectStep('PICK', 'Still running');
        const depth = (await state()).undoDepth;
        await click(155, 100);
        await expectStep('PLACE', 'Pick the dimensioned circle again');
        await page.locator('.cli-opt-chip', { hasText: /^Radius$/i }).click();
        await waitRaf(page);
        await click(150, 128);
        await expectStep('VALUE', 'Place a radius');
        const before = await redPixels();
        await page.getByTestId('sketch-dim-place-box-input').fill('20');
        await key('Enter');
        await expectStep('VALUE', 'Conflict keeps the box open');
        const err = page.getByTestId('sketch-dim-place-box-error');
        const text = (await err.innerText()).trim();
        assert(/because of the dimension “.*30”/.test(text) && /marked in red/.test(text), 'The conflict must name the diameter dimension in plain words: ' + text);
        const after = await redPixels();
        assert(after > before + 40, `The dimension in the way must be outlined in red (${before} → ${after} red pixels)`);
        assert((await state()).undoDepth === depth && near(entity(await getActiveDoc(page), circleId).radius, 15), 'A conflict must not change the drawing');
        // The box moves aside so the outlined diameter dimension stays visible.
        const dDim = dims(await getActiveDoc(page)).find((d) => d.dimType === 'diameter');
        const dText = await worldToPagePoint(page, dDim.textPos.x, dDim.textPos.y);
        const bb = await placeBox.boundingBox();
        assert(!(dText.x >= bb.x && dText.x <= bb.x + bb.width && dText.y >= bb.y && dText.y <= bb.y + bb.height),
          `The value box must not cover the dimension in the way: box ${JSON.stringify(bb)}, dimension text ${JSON.stringify(dText)}`);
        const action = page.getByTestId('sketch-dim-place-box-action');
        assert(await action.isVisible() && /^Add as driven$/i.test((await action.innerText()).trim()), 'The box must offer Add as driven');
        await capture('14-conflict');
        await action.click();
        await waitRaf(page);
        await expectStep('PICK', 'After Add as driven');
        const doc = await getActiveDoc(page);
        const driven = dims(doc).filter((d) => d.dimType === 'radius' && d.textOverride === '(<>)');
        assert(driven.length === 1, 'Add as driven must place the radius in parentheses');
        assert(near(entity(doc, circleId).radius, 15) && (await state()).undoDepth === depth + 1, 'Driven: nothing moves, one Undo step');
        await key('Escape');
        return 'conflict named and outlined in red; Add as driven from the box';
      });

      let lineA;
      let lineB;
      await recordStep('Sketch Dim', 'Angle between two lines', 'Choose Angle, the mouse picks the quadrant, type the angle', async () => {
        await key('Escape');
        for (const input of ['LINE', '0,-90', '50,-90']) await submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '60,-100', '90,-60']) await submitCli(page, input);
        await key('Escape');
        const lines = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
        lineA = lines.at(-2).id;
        lineB = lines.at(-1).id;
        const depth = (await state()).undoDepth;
        await startTool();
        await click(25, -90);
        await expectStep('PLACE', 'Pick the first line');
        await page.locator('.cli-opt-chip', { hasText: /^Angle$/ }).click();
        await expectStep('PICK_ANGLE', 'Choose Angle');
        await click(75, -80);
        const anglePlace = await expectStep('PLACE', 'Pick the second line');
        assert(/into the angle/i.test(anglePlace.activeCommand.prompt), 'The second line must start an angle: ' + anglePlace.activeCommand.prompt);
        // The obtuse sector between the two drawn lines (between their bodies, left of the crossing point).
        await moveTo(55, -80);
        await capture('15-angle-ghost');
        await click(55, -80);
        await expectStep('VALUE', 'Place the angle');
        assert(/^Angle$/i.test((await boxLabel(placeBox)).trim()), 'The box must say Angle');
        const shown = Number(await page.getByTestId('sketch-dim-place-box-input').inputValue());
        assert(near(shown, 180 - (Math.atan2(4, 3) * 180) / Math.PI, 0.01), 'The box must show the angle of the chosen sector, got ' + shown);
        await page.getByTestId('sketch-dim-place-box-input').fill('120');
        await key('Enter');
        await expectStep('PICK', 'After the angle');
        const doc = await getActiveDoc(page);
        const theta = lineDeg(entity(doc, lineB)) - lineDeg(entity(doc, lineA));
        assert(near(theta, 60, 1e-4), `The chosen (obtuse) sector must be 120°, so the lines are 60° apart; got ${theta}`);
        const rule = (doc.constraints ?? []).find((c) => c.kind === 'angle' && c.dimensionId);
        assert(rule && rule.entityIds.join() === [lineA, lineB].join(), 'The angle dimension must own the existing angle rule on both lines');
        assert(dims(doc).some((d) => d.dimType === 'angular' && d.id === rule.dimensionId), 'Expected the angular dimension');
        assert((await state()).undoDepth === depth + 1, 'One dimension = one Undo step');
        await capture('16-angle-120');
        await key('Escape');
        return 'angle in the mouse-chosen sector driven to 120°';
      });

      await recordStep('Sketch Dim', 'Double-click a diameter and an angle', 'Type the number in the dimension, geometry follows, Undo', async () => {
        await key('Escape');
        const doc0 = await getActiveDoc(page);
        const dDim = dims(doc0).find((d) => d.dimType === 'diameter' && !d.textOverride);
        const tp = dimTextPoint(dDim);
        let pos = await worldToPagePoint(page, tp.x, tp.y);
        await page.mouse.dblclick(pos.x, pos.y);
        await waitRaf(page);
        assert(await editBox.isVisible() && /^Diameter$/i.test((await boxLabel(editBox)).trim()), 'Double-click must open the diameter box');
        assert((await page.getByTestId('sketch-dim-edit-box-input').inputValue()) === '30', 'The box must show 30');
        await page.getByTestId('sketch-dim-edit-box-input').fill('36');
        await key('Enter');
        assert(near(entity(await getActiveDoc(page), circleId).radius, 18), 'The circle must follow the new diameter');
        assert(!(await editBox.count()), 'The box closes after Enter');

        const aDim = dims(await getActiveDoc(page)).find((d) => d.dimType === 'angular' && !d.textOverride);
        const at = dimTextPoint(aDim);
        pos = await worldToPagePoint(page, at.x, at.y);
        await page.mouse.dblclick(pos.x, pos.y);
        await waitRaf(page);
        assert(await editBox.isVisible() && /^Angle$/i.test((await boxLabel(editBox)).trim()), 'Double-click must open the angle box');
        await page.getByTestId('sketch-dim-edit-box-input').fill('100');
        await key('Enter');
        let doc = await getActiveDoc(page);
        assert(near(lineDeg(entity(doc, lineB)) - lineDeg(entity(doc, lineA)), 80, 1e-4), 'The lines must follow the new angle (100° sector)');
        await capture('17-edit-angle-100');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(near(lineDeg(entity(doc, lineB)) - lineDeg(entity(doc, lineA)), 60, 1e-4), 'Undo must restore 120°');
        assert(near(entity(doc, circleId).radius, 18), 'Undo takes back one change at a time');
        return 'Ø30 → Ø36 and 120° → 100° in the dimension; Undo one step';
      });

      // skitsemaal-hjoerne-01: ends that meet keep meeting (finde-fejl-20261224-1445 K1).
      await recordStep('Sketch Dim', 'Corners stay together', 'Angle on LINE 0,0 → 50,0 → 50,40 → 90,40, radius on its fillet arc and a length on the corner, one Ctrl+Z each', async () => {
        await key('Escape');
        for (const input of ['ZOOM', 'W', '-30,-290', '110,-130']) await submitCli(page, input);
        for (const input of ['LINE', '0,-200', '50,-200', '50,-160', '90,-160']) await submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '0,-280', '40,-280']) await submitCli(page, input);
        await key('Escape');
        for (const input of ['LINE', '50,-270', '50,-240']) await submitCli(page, input);
        await key('Escape');
        const s45 = 10 * Math.SQRT1_2;
        for (const input of ['ARC', '40,-280', `${40 + s45},${-270 - s45}`, '50,-270']) await submitCli(page, input);
        await key('Escape');
        const doc0 = await getActiveDoc(page);
        const ls = doc0.entities.filter((e) => e.type === 'line');
        const [ca, cb, cc, fa, fb] = ls.slice(-5).map((e) => e.id);
        const arc = doc0.entities.filter((e) => e.type === 'arc').at(-1);
        const meets = (p, q) => near(p.x, q.x, 1e-5) && near(p.y, q.y, 1e-5);
        const arcEnd = (a, t) => ({ x: a.center.x + a.radius * Math.cos(t), y: a.center.y + a.radius * Math.sin(t) });
        const depth = (await state()).undoDepth;

        // Angle 60° on the corner: the second line turns about the corner (it used to turn about its middle).
        await startTool();
        await click(25, -200);
        await expectStep('PLACE', 'Pick the first corner line');
        await click(50, -180);
        await expectStep('VALUE', 'Place length on the adjacent edge');
        assert(/^Length$/i.test((await boxLabel(placeBox)).trim()), 'The adjacent edge must not change a length into an angle');
        await key('Escape');
        await expectStep('PICK', 'Leave the length uncommitted');
        await click(25, -200);
        await expectStep('PLACE', 'Pick the first corner line again');
        await page.locator('.cli-opt-chip', { hasText: /^Angle$/ }).click();
        await expectStep('PICK_ANGLE', 'Choose Angle');
        await click(50, -180);
        await expectStep('PLACE', 'Pick the second corner line');
        await moveTo(45, -195);
        await click(45, -195);
        await expectStep('VALUE', 'Place the corner angle');
        await page.getByTestId('sketch-dim-place-box-input').fill('60');
        await key('Enter');
        await expectStep('PICK', 'After the corner angle');
        let doc = await getActiveDoc(page);
        const a1 = entity(doc, ca);
        const b1 = entity(doc, cb);
        assert(meets(a1.p2, b1.p1), `The corner must stay closed, got ${JSON.stringify([a1.p2, b1.p1])}`);
        assert(meets(a1.p1, { x: 0, y: -200 }) && meets(a1.p2, { x: 50, y: -200 }), 'The first line must stay where it was');
        assert(near(lineLen(b1), 40, 1e-5), 'The second line must keep its length 40, got ' + lineLen(b1));
        assert(near(Math.abs(lineDeg(b1) - lineDeg(a1)), 120, 1e-4), 'The corner must be 60°');
        // The edge after the corner moves along, level and 40 long (User Test R3: it used to tilt by 7,67°).
        const c1 = entity(doc, cc);
        assert(meets(b1.p2, c1.p1) && near(c1.p1.y, c1.p2.y, 1e-5) && near(lineLen(c1), 40, 1e-5), 'The next edge must stay level and 40 long, got ' + JSON.stringify([c1.p1, c1.p2]));
        assert((await state()).undoDepth === depth + 1, 'One angle = one Undo step');
        await capture('18-corner-angle-60');

        // Radius 20 on the R10 fillet arc: it stays on both lines like a new fillet (it used to let go by 10).
        await click(40 + s45, -270 - s45);
        await expectStep('PLACE', 'Pick the fillet arc');
        await click(60, -290);
        await expectStep('VALUE', 'Place the fillet radius');
        await page.getByTestId('sketch-dim-place-box-input').fill('20');
        await key('Enter');
        await expectStep('PICK', 'After the fillet radius');
        doc = await getActiveDoc(page);
        const f2 = entity(doc, arc.id);
        const la = entity(doc, fa);
        const lb = entity(doc, fb);
        assert(near(f2.radius, 20, 1e-6), 'The arc must get radius 20');
        assert(meets(arcEnd(f2, f2.startAngle), la.p2) && meets(arcEnd(f2, f2.endAngle), lb.p1), 'The arc must stay on both lines');
        assert(meets(la.p1, { x: 0, y: -280 }) && meets(lb.p2, { x: 50, y: -240 }), 'The far ends of the lines must stay');
        assert(meets(la.p2, { x: 30, y: -280 }) && meets(lb.p1, { x: 50, y: -260 }), 'The lines must be trimmed to the new fillet');
        assert((await state()).undoDepth === depth + 2, 'One radius = one Undo step');
        await capture('19-fillet-r20');

        // Length 70 on the first corner line: it grows without turning and the turned second line moves along without
        // turning or changing length (User Test R2 B1: it used to tilt both).
        const b2 = entity(doc, cb);
        await click(25, -200);
        await expectStep('PLACE', 'Pick the first corner line for a length');
        await click(25, -215);
        await expectStep('VALUE', 'Place the corner length');
        await page.getByTestId('sketch-dim-place-box-input').fill('70');
        await key('Enter');
        await expectStep('PICK', 'After the corner length');
        doc = await getActiveDoc(page);
        const a3 = entity(doc, ca);
        const b3 = entity(doc, cb);
        assert(meets(a3.p1, { x: 0, y: -200 }) && meets(a3.p2, { x: 70, y: -200 }), `The first line must grow to 70 without turning, got ${JSON.stringify([a3.p1, a3.p2])}`);
        assert(meets(a3.p2, b3.p1), 'The corner must stay closed after the length');
        assert(near(lineLen(b3), 40, 1e-5) && near(lineDeg(b3), lineDeg(b2), 1e-4), 'The second line must move along without turning or stretching');
        assert((await state()).undoDepth === depth + 3, 'One length = one Undo step');
        await capture('19b-corner-length-70');
        await key('Escape');

        // One Ctrl+Z each takes the whole change back.
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(meets(entity(doc, ca).p2, { x: 50, y: -200 }) && meets(entity(doc, cb).p2, b2.p2), 'Ctrl+Z must restore the corner before the length');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(near(entity(doc, arc.id).radius, 10, 1e-9) && meets(entity(doc, fa).p2, { x: 40, y: -280 }), 'Ctrl+Z must restore the R10 fillet and its lines');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(meets(entity(doc, cb).p2, { x: 50, y: -160 }) && !(doc.constraints ?? []).some((c) => c.entityIds.includes(ca)), 'Ctrl+Z must restore the corner and remove its rules');
        assert((await state()).undoDepth === depth, 'Three Ctrl+Z, back to the start');
        return 'corner closed at 60° with the second line still 40 long; fillet R10 → R20 trimmed both lines; length 70 moved the corner without turning; one Ctrl+Z each';
      });

      await recordStep('Sketch Dim', 'Driving distances', 'Parallel gap, two points, Escape and Undo / Redo', async () => {
        await key('Escape');
        // The radius step selected decimal comma. Separate coordinates unambiguously.
        for (const input of ['ZOOM', 'W', '-30;350', '220;500']) await submitCli(page, input);
        const before = (await getActiveDoc(page)).entities.length;
        for (const [a, b] of [['0;400', '100;400'], ['10;430', '110;430'], ['130;400', '130;420'], ['160;460', '180;460']]) {
          for (const input of ['LINE', a, b]) await submitCli(page, input);
          await key('Escape');
        }
        const lines = (await getActiveDoc(page)).entities.slice(before);
        assert(lines.length === 4 && lines.every(e => e.type === 'line'), 'Expected four lines for the distance checks');
        const depth = (await state()).undoDepth;
        const field = page.getByTestId('sketch-dim-place-box-input');
        await startTool();
        await page.locator('.cli-opt-chip', { hasText: /^Parallel distance$/ }).click();
        await click(50, 400);
        await expectStep('PICK_GAP', 'First parallel edge');
        await click(130, 410);
        await expectStep('PICK_GAP', 'Non-parallel second pick');
        await click(50, 430);
        await expectStep('PLACE', 'Second parallel edge');
        await click(-12, 415);
        await expectStep('VALUE', 'Place gap');
        assert(Number(await field.inputValue()) === 30 && await placeBox.isVisible(), 'The gap is 30, not the distance between endpoints');
        await field.fill('45');
        await key('Enter');
        await expectStep('PICK', 'Gap applied');
        const gap = dims(await getActiveDoc(page)).at(-1);
        assert(near(lineLen(gap), 45) && gap.assocRef1.pointRole === 'edge', 'Gap dimension must follow both edges');
        await page.locator('.cli-opt-chip', { hasText: /^Point distance$/ }).click();
        await click(130, 420);
        await click(160, 460);
        await expectStep('PLACE', 'Second endpoint');
        await click(170, 425);
        await expectStep('VALUE', 'Place point distance');
        assert(Number(await field.inputValue()) === 50, 'Euclidean distance must be 50');
        await key('Escape');
        await expectStep('PICK', 'Esc cancels point dimension');
        assert((await state()).undoDepth === depth + 1, 'Esc must not commit');
        await page.locator('.cli-opt-chip', { hasText: /^Point distance$/ }).click();
        await click(130, 420);
        await click(160, 460);
        await click(170, 425);
        await field.fill('60');
        await key('Enter');
        await key('Escape');
        const points = dims(await getActiveDoc(page)).at(-1);
        assert(near(lineLen(points), 60) && points.sketchPoints, 'Point distance must drive geometry');
        await key('Control+z');
        assert(!entity(await getActiveDoc(page), points.id), 'Undo removes only the last dimension');
        await key('Control+y');
        assert(near(lineLen(entity(await getActiveDoc(page), points.id)), 60), 'Redo restores the point distance');
        await capture('distances');
        return 'Parallel gap 30 to 45, point distance 50 to 60, rejected skew, Escape, Undo and Redo';
      });

      await recordStep('Sketch Dim', 'Command line in all 13 languages at 1280 px', 'Every step fits on one row (User Test R1 bug 1)', async () => {
        const langs = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
        const lp = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
        const problems = [];
        try {
          let p = lp.page;
          const canvasH = async () => (await p.getByTestId('cad-scene-canvas').boundingBox()).height;
          const at = async (x, y) => {
            await waitForMeasuredCanvas(p);
            const pos = await worldToPagePoint(p, x, y);
            await p.mouse.move(pos.x, pos.y, { steps: 3 });
            await waitRaf(p);
            await p.mouse.click(pos.x, pos.y);
            await waitRaf(p);
          };
          const mode = async () => (await p.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).activeCommand?.mode ?? null;
          for (const lang of langs) {
            // A fresh tab per language (same profile, so Preview stays on), the language set before the app loads.
            await p.close();
            p = await lp.context.newPage();
            await p.addInitScript((l) => { try { localStorage.setItem('desk2d_ui_language_v1', l); } catch { /* ignore */ } }, lang);
            await p.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
            await p.waitForFunction(() => Boolean(window.__DESK2D_TEST__?.getStateSummary), null, { timeout: 15000 });
            await ctx.startBlankViaRibbon(p);
            for (const input of ['ZOOM', 'W', '-20,-40', '160,60', 'LINE', '0,0', '50,0']) await submitCli(p, input);
            await p.keyboard.press('Escape');
            for (const input of ['LINE', '60,-10', '90,30']) await submitCli(p, input);
            await p.keyboard.press('Escape');
            for (const input of ['CIRCLE', '140,0', '10']) await submitCli(p, input);
            await p.keyboard.press('Escape');
            await waitRaf(p);
            // Start from the Ribbon like a user (User Test R2): the Ribbon adds its "SketchDim · SDIM" chip to the row.
            await p.locator('.ribbon-tab-btn[data-ribbon-tab="parametric"]').first().click();
            await waitRaf(p);
            await p.locator('.cad-ribbon-strip [data-ribbon-cmd="SKETCHDIM"]').first().click();
            await waitRaf(p);
            const base = await canvasH();
            if (!(await p.getByTestId('cli-command-hint').isVisible())) problems.push(`${lang}: the Ribbon command chip is missing`);
            const check = async (label) => {
              const h = await canvasH();
              const prompt = (await p.getByTestId('cli-prompt').innerText()).trim();
              if (Math.abs(h - base) > 1) problems.push(`${lang} ${label}: canvas ${base}→${h}px, prompt "${prompt}"`);
              // The chip may get shorter to make room, but it still names the command.
              const chip = p.getByTestId('cli-command-hint');
              if (await chip.isVisible() && !/\bSDIM\b/.test(await chip.innerText())) problems.push(`${lang} ${label}: the command chip lost the command, "${await chip.innerText()}"`);
            };
            if ((await mode()) !== 'PICK') { problems.push(`${lang}: SKETCHDIM did not start`); continue; }
            await at(25, 0);
            await check('length placement');
            if (lang === 'en') {
              // Vertical on a flat line is never a silent no-op (User Test R2 bug 2).
              await p.locator('.cli-opt-chip', { hasText: /^Vertical$/ }).first().click();
              await waitRaf(p);
              const said = await p.getByTestId('cli-history').innerText();
              if (!/measures 0, so the dimension stays \(aligned\)/.test(said)) problems.push(`en: Vertical on a flat line gave no explanation`);
              if (!/\(aligned\)/.test(await p.getByTestId('cli-prompt').innerText())) problems.push('en: Vertical on a flat line must stay Aligned');
            }
            await at(25, 12);
            await check('length value');
            await p.keyboard.press('Escape');
            await waitRaf(p);
            await at(25, 0);
            await p.locator('.cli-opt-chip').nth(3).click();
            await check('second edge');
            await at(75, 10);
            await check('angle placement');
            await at(55, 8);
            await check('angle value');
            await p.keyboard.press('Escape');
            await waitRaf(p);
            await at(150, 0);
            await check('diameter placement');
            await at(156, 14);
            await check('diameter value');
            await p.keyboard.press('Escape');
            await waitRaf(p);
            await check('pick');
            await p.keyboard.press('Escape');
          }
          assert(!lp.guards.telemetry.pageErrors.length, 'Page errors (languages)');
        } finally {
          await lp.context.close();
        }
        assert(problems.length === 0, 'The command line must not wrap:\n' + problems.join('\n'));
        return `${langs.length} languages × 7 steps fit on one command-line row at 1280 px`;
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
      return 'SKETCHDIM mouse-first workflow';
    } finally {
      await context.close();
    }
  },
};
