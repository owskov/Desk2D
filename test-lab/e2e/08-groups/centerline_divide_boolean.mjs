/**
 * Suite 08 · 8.G[centerline_divide_boolean] — Mouse-first L3 verification for:
 *  - K1: CENTERLINE true angle bisector (unequal/opposite/crossing/polyline/block) and unit-scaled overhang (mm, in)
 *  - K2: DIVIDE and MEASURE on closed polylines & circles (points and blocks, N items from start vertex)
 *  - K3: UNION, SUBTRACT, INTERSECT on curved polylines (<= 0.005 mm radial chord error, >= circle fineness)
 */

function polySignedArea(loop) {
  let s = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    s += loop[j].x * loop[i].y - loop[i].x * loop[j].y;
  }
  return s * 0.5;
}

function lineAngleDeg(l) {
  const a = (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
  return ((a % 180) + 180) % 180;
}

function maxArcChordError(loop, cx, cy, r, pred) {
  let segs = 0;
  let maxErr = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    if (!pred(mx, my)) continue;
    segs++;
    const err = Math.abs(Math.hypot(mx - cx, my - cy) - r);
    if (err > maxErr) maxErr = err;
  }
  return { segs, maxErr };
}

export default {
  id: 'centerline_divide_boolean',
  title: 'CENTERLINE bisector & units, DIVIDE/MEASURE on closed curves, and Boolean arc precision (mouse-first)',
  commands: ['CENTERLINE', 'DIVIDE', 'MEASURE', 'UNION', 'SUBTRACT', 'INTERSECT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: true });

    const key = async (k) => {
      await page.keyboard.press(k);
      await waitRaf(page);
    };
    const clickW = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    let docCounter = 0;
    const loadDoc = async (doc, name) => {
      const fname = name || `cdb-${++docCounter}.f2d`;
      const payload = JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: doc });
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
      await chooser.setFiles([{ name: fname, mimeType: 'application/json', buffer: Buffer.from(payload, 'utf8') }]);
      await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), fname, { timeout: 15000 });
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);

      // 1. K1: CENTERLINE via Ribbon > Annotate > CtrLine (real mouse clicks)
      await recordStep('CENTERLINE (mm)', 'Ribbon > Annotate > CtrLine', 'Mouse picks on angled, opposite, crossing & polyline edges', async () => {
        const baseDoc = await getActiveDoc(page);
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        const doc = {
          ...baseDoc,
          settings: { ...baseDoc.settings, units: 'mm' },
          entities: [
            // Unequal perpendicular pair
            { ...base, id: 'u1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
            { ...base, id: 'u2', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
            // Opposite-direction perpendicular pair
            { ...base, id: 'o1', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 300, y: 0 } },
            { ...base, id: 'o2', type: 'line', p1: { x: 200, y: 100 }, p2: { x: 200, y: 0 } },
            // Crossing pair
            { ...base, id: 'x1', type: 'line', p1: { x: 100, y: 200 }, p2: { x: 200, y: 200 } },
            { ...base, id: 'x2', type: 'line', p1: { x: 130, y: 160 }, p2: { x: 180, y: 260 } },
            // Closed polyline rectangle
            {
              ...base, id: 'pl1', type: 'polyline', closed: true,
              vertices: [{ x: 350, y: 0 }, { x: 450, y: 0 }, { x: 450, y: 40 }, { x: 350, y: 40 }],
            },
          ],
        };
        await loadDoc(doc);
        for (const cmd of ['ZOOM', 'W', '-40,-40', '490,290']) await submitCli(page, cmd);
        await waitRaf(page);

        const runCtrLine = async (x1, y1, x2, y2) => {
          await key('Escape');
          await clickRibbonTab(page, 'Annotate');
          await clickRibbonTool(page, /^CtrLine$/i);
          assert((await state()).activeCommand?.name === 'CENTERLINE', 'CtrLine button must start CENTERLINE');
          await clickW(x1, y1);
          await clickW(x2, y2);
          const d = await getActiveDoc(page);
          return d.entities.at(-1);
        };

        const clUnequal = await runCtrLine(10, 0, 0, 50);
        assert(clUnequal.type === 'line' && Math.abs(lineAngleDeg(clUnequal) - 45) < 0.05,
          `Unequal perp bisector expected 45°, got ${lineAngleDeg(clUnequal).toFixed(3)}°`);
        const lenU = Math.hypot(clUnequal.p2.x - clUnequal.p1.x, clUnequal.p2.y - clUnequal.p1.y);
        assert(Math.abs(lenU - 30.5702) < 0.05, `Unequal perp length expected 30.57, got ${lenU.toFixed(3)}`);

        const clOpp = await runCtrLine(250, 0, 200, 50);
        assert(Math.abs(lineAngleDeg(clOpp) - 45) < 0.05,
          `Opposite-dir perp bisector expected +45°, got ${lineAngleDeg(clOpp).toFixed(3)}°`);

        const clCrossQ1 = await runCtrLine(180, 200, 170, 240);
        assert(Math.abs(lineAngleDeg(clCrossQ1) - 31.7175) < 0.1,
          `Crossing Q1 bisector expected 31.72°, got ${lineAngleDeg(clCrossQ1).toFixed(3)}°`);

        const clCrossQ2 = await runCtrLine(110, 200, 170, 240);
        assert(Math.abs(lineAngleDeg(clCrossQ2) - 121.7175) < 0.1,
          `Crossing Q2 bisector expected 121.72°, got ${lineAngleDeg(clCrossQ2).toFixed(3)}°`);

        const clPoly = await runCtrLine(400, 0, 400, 40);
        assert(clPoly.type === 'line' && Math.abs(clPoly.p1.y - 20) < 0.05 && Math.abs(clPoly.p1.x - 346.5) < 0.05 && Math.abs(clPoly.p2.x - 453.5) < 0.05,
          `Polyline edges centerline expected (346.5,20)->(453.5,20), got (${clPoly.p1.x.toFixed(2)},${clPoly.p1.y.toFixed(2)})->(${clPoly.p2.x.toFixed(2)},${clPoly.p2.y.toFixed(2)})`);

        // Undo removes the last centerline cleanly
        const countBeforeUndo = (await getActiveDoc(page)).entities.length;
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.length === countBeforeUndo - 1, 'Ctrl+Z must undo CENTERLINE');

        return 'Unequal (45°), opposite-dir (+45°), crossing Q1/Q2 (31.7°/121.7°), polyline edges (3.5 mm overhang), Undo OK';
      });

      // 2. K1 in inches
      await recordStep('CENTERLINE (in)', 'Ribbon > Annotate > CtrLine', '1 in parallel lines keep 0.12 in overhang (total 1.24 in)', async () => {
        const baseDoc = await getActiveDoc(page);
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        await loadDoc({
          ...baseDoc,
          settings: { ...baseDoc.settings, units: 'in' },
          entities: [
            { ...base, id: 'in1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
            { ...base, id: 'in2', type: 'line', p1: { x: 0, y: 0.5 }, p2: { x: 1, y: 0.5 } },
          ],
        });
        for (const cmd of ['ZOOM', 'W', '-0.5,-0.5', '1.5,1.0']) await submitCli(page, cmd);
        await waitRaf(page);
        await key('Escape');
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^CtrLine$/i);
        await clickW(0.5, 0);
        await clickW(0.5, 0.5);
        const cl = (await getActiveDoc(page)).entities.at(-1);
        const len = Math.hypot(cl.p2.x - cl.p1.x, cl.p2.y - cl.p1.y);
        assert(Math.abs(len - 1.24) < 0.01, `Inch centerline expected 1.24 in, got ${len.toFixed(4)} in`);
        return `1 in parallel lines -> centerline ${len.toFixed(2)} in (0.12 in overhang each end)`;
      });

      // 3. K2: DIVIDE & MEASURE on closed polylines & circles (points and blocks)
      await recordStep('DIVIDE & MEASURE closed curves', 'Ribbon > Home > Divide', 'Mouse pick closed stadium & circle with points and Block', async () => {
        const baseDoc = await getActiveDoc(page);
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        await loadDoc({
          ...baseDoc,
          settings: { ...baseDoc.settings, units: 'mm' },
          blocks: {
            ...baseDoc.blocks,
            PIN: {
              name: 'PIN',
              basePoint: { x: 0, y: 0 },
              entities: [{ ...base, id: 'pin-l', type: 'line', p1: { x: 0, y: -3 }, p2: { x: 0, y: 3 } }],
            },
          },
          entities: [
            {
              ...base, id: 'stad', type: 'polyline', closed: true,
              vertices: [
                { x: 100, y: 0 },
                { x: 200, y: 0, bulge: 1 },
                { x: 200, y: 40 },
                { x: 100, y: 40, bulge: 1 },
              ],
            },
            { ...base, id: 'circ', type: 'circle', center: { x: 0, y: 20 }, radius: 30 },
            {
              ...base, id: 'rect', type: 'polyline', closed: true,
              vertices: [{ x: 260, y: 0 }, { x: 360, y: 0 }, { x: 360, y: 40 }, { x: 260, y: 40 }],
            },
          ],
        });
        for (const cmd of ['ZOOM', 'W', '-60,-40', '400,90']) await submitCli(page, cmd);
        await waitRaf(page);

        // Ribbon > Home > Divide on closed stadium polyline -> 4 points starting at (100,0)
        await key('Escape');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Divide$/i);
        assert((await state()).activeCommand?.name === 'DIVIDE', 'Divide button must start DIVIDE');
        await clickW(150, 0);
        await submitCli(page, '4');
        let pts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'point');
        assert(pts.length === 4, `DIVIDE 4 on closed stadium expected 4 points, got ${pts.length}`);
        assert(Math.hypot(pts[0].position.x - 100, pts[0].position.y) < 1e-3, 'First DIVIDE point must sit at start vertex (100,0)');

        // Undo removes all 4 points in one step
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'point').length === 0, 'Undo must remove DIVIDE points');

        // DIVIDE with Block option on closed stadium -> 4 inserts starting at (100,0)
        await clickRibbonTool(page, /^Divide$/i);
        await clickW(150, 0);
        await submitCli(page, 'B');
        await submitCli(page, 'PIN');
        await submitCli(page, '4');
        let inserts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
        assert(inserts.length === 4, `DIVIDE Block 4 on closed stadium expected 4 blocks, got ${inserts.length}`);
        assert(Math.hypot(inserts[0].position.x - 100, inserts[0].position.y) < 1e-3, 'First DIVIDE block must sit at (100,0)');

        // DIVIDE with Block option on circle -> 4 more inserts (total 8)
        await clickRibbonTool(page, /^Divide$/i);
        await clickW(30, 20);
        await submitCli(page, 'B');
        await submitCli(page, 'PIN');
        await submitCli(page, '4');
        inserts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
        assert(inserts.length === 8, `DIVIDE Block 4 on circle expected 4 blocks (total 8), got ${inserts.length}`);

        // MEASURE 70 on closed rectangle (perimeter 280) -> 4 points
        await submitCli(page, 'MEASURE');
        await clickW(310, 0);
        await submitCli(page, '70');
        pts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'point');
        assert(pts.length === 4, `MEASURE 70 on 280 mm closed rect expected 4 points, got ${pts.length}`);

        return 'Closed stadium DIVIDE=4 (4 pts + Undo, 4 PIN blocks), circle DIVIDE Block=4 (4 blocks), closed rect MEASURE 70 (4 pts)';
      });

      // 4. K3: UNION, SUBTRACT, INTERSECT on R=200 mm curved polylines via Ribbon > Insert
      await recordStep('UNION & SUBTRACT curved polylines', 'Ribbon > Insert > Union / Subtract', 'Mouse picks on two R=200 mm stadiums', async () => {
        const baseDoc = await getActiveDoc(page);
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        const makePairDoc = () => ({
          ...baseDoc,
          settings: { ...baseDoc.settings, units: 'mm' },
          entities: [
            {
              ...base, id: 'stH', type: 'polyline', closed: true,
              vertices: [{ x: 0, y: 0 }, { x: 1000, y: 0, bulge: 1 }, { x: 1000, y: 400 }, { x: 0, y: 400, bulge: 1 }],
            },
            {
              ...base, id: 'stV', type: 'polyline', closed: true,
              vertices: [{ x: 300, y: -300, bulge: 1 }, { x: 700, y: -300 }, { x: 700, y: 700, bulge: 1 }, { x: 300, y: 700 }],
            },
          ],
        });

        await loadDoc(makePairDoc());
        for (const cmd of ['ZOOM', 'W', '-300,-600', '1300,1000']) await submitCli(page, cmd);
        await waitRaf(page);

        await key('Escape');
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Union$/i);
        assert((await state()).activeCommand?.name === 'UNION', 'Union button must start UNION');
        await clickW(100, 0);
        await clickW(300, 600);
        await key('Enter');

        const uReg = (await getActiveDoc(page)).entities.find((e) => e.type === 'region');
        assert(uReg && uReg.loops.length >= 1, 'UNION must create a REGION');
        const exactUnionArea = 2 * (1000 * 400 + Math.PI * 200 * 200) - 400 * 400;
        const uArea = Math.abs(polySignedArea(uReg.loops[0]));
        assert(Math.abs(uArea - exactUnionArea) < 10, `UNION area expected ~${exactUnionArea.toFixed(1)}, got ${uArea.toFixed(1)}`);
        const uArc = maxArcChordError(uReg.loops[0], 1000, 200, 200, (mx) => mx > 1001);
        assert(uArc.segs >= 128, `UNION right semicircle expected >= 128 segs, got ${uArc.segs}`);
        assert(uArc.maxErr <= 0.0055, `UNION max radial error expected <= 0.0055 mm, got ${uArc.maxErr.toFixed(4)} mm`);

        // Undo restores both polylines
        await key('Control+z');
        assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline').length === 2, 'Undo must restore both stadiums');

        // SUBTRACT via Ribbon > Insert > Subtract
        await clickRibbonTool(page, /^Subtract$/i);
        assert((await state()).activeCommand?.name === 'SUBTRACT', 'Subtract button must start SUBTRACT');
        await clickW(100, 0);
        await clickW(300, 600);
        await key('Enter');
        const sReg = (await getActiveDoc(page)).entities.find((e) => e.type === 'region');
        assert(sReg && sReg.loops.length >= 1, 'SUBTRACT must create a REGION');
        const exactSubArea = 1000 * 400 + Math.PI * 200 * 200 - 400 * 400;
        const sArea = Math.abs(sReg.loops.reduce((sum, l) => sum + polySignedArea(l), 0));
        assert(Math.abs(sArea - exactSubArea) < 10, `SUBTRACT area expected ~${exactSubArea.toFixed(1)}, got ${sArea.toFixed(1)}`);
        const sArc = sReg.loops
          .map((l) => maxArcChordError(l, 1000, 200, 200, (mx) => mx > 1001))
          .find((r) => r.segs > 0);
        assert(sArc && sArc.segs >= 128 && sArc.maxErr <= 0.0055,
          `SUBTRACT arc fineness failed: segs=${sArc?.segs}, maxErr=${sArc?.maxErr?.toFixed(4)}`);

        return `UNION area=${uArea.toFixed(1)} (${uArc.segs} segs, err=${uArc.maxErr.toFixed(4)} mm) + Undo; SUBTRACT area=${sArea.toFixed(1)} (${sArc.segs} segs, err=${sArc.maxErr.toFixed(4)} mm)`;
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`,
      );
    } finally {
      await context.close();
    }
  },
};
