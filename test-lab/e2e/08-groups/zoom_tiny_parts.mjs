// zoom-meget-smaa-dele-01: a part of 0.05 and of 0.001 drawing units can be zoomed up to fill the view with ZOOM E,
// ZOOM W (typed and with the mouse), ZOOM O, a double click on the wheel, the wheel and the Ribbon, and then drawn on
// (OFFSET, END snap, window selection, grips, DIMLINEAR, grid). Two clicks on the same point still never zoom.
// At 6e9 from 0,0 the view stops at the closest steady zoom and says so. ZOOM P goes back. A 5 km frame fits too.
const BASE = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const rect = (id, x, y, w, h) => ({
  ...BASE, id, type: 'polyline', closed: true,
  vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});

export default {
  id: 'zoom_tiny_parts',
  title: 'Tiny parts (0.05 and 0.001) zoom up with every zoom entry and stay drawable; far coordinates stop at a steady zoom',
  commands: ['ZOOM', 'ZE', 'ZW', 'OFFSET', 'LINE', 'DIMLINEAR'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    // Every step runs, so one red result does not hide the others; the group fails at the end with all of them.
    const failures = [];
    const recordStep = (...args) => ctx.recordStep(...args).catch(async (err) => {
      failures.push(`${args[0]}: ${String(err?.message || err).split('\n')[0]}`);
      await page.keyboard.press('Escape').catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
    });
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const cam = async () => (await summary()).camera;
    const pane = async () => (await page.evaluate(() => window.__DESK2D_TEST__.getPaneRects()))[0];
    const logs = async () => (await summary()).lastLogs.join('\n');
    const cli = async (...inputs) => { for (const t of inputs) { await submitCli(page, t); await waitRaf(page); } };
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const settle = async () => { await waitRaf(page); await page.waitForTimeout(120); await waitRaf(page); };
    const fitZoom = (p, w, h, f) => Math.min(p.w / w, p.h / h) * f;
    const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol * Math.abs(b);
    /** Screen box of a world box in pane 0, and whether it lies fully inside the pane. */
    const onScreen = async (x0, y0, x1, y1) => {
      const p = await pane();
      const [a, b] = await page.evaluate(([x0, y0, x1, y1]) => [
        window.__DESK2D_TEST__.worldToScreen(x0, y0, 0), window.__DESK2D_TEST__.worldToScreen(x1, y1, 0)], [x0, y0, x1, y1]);
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      const inside = Math.min(a.x, b.x) >= -0.5 && Math.max(a.x, b.x) <= p.w + 0.5 && Math.min(a.y, b.y) >= -0.5 && Math.max(a.y, b.y) <= p.h + 0.5;
      return { w, h, inside };
    };
    const openDrawing = async (name, entities) => {
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      project.document.entities = entities;
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(project)) });
      await page.waitForFunction(({ tabs, name, count }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(name.replace(/\.f2d$/, ''))) && s.entityCount === count;
      }, { tabs, name, count: entities.length }, { timeout: 15000 });
      await settle();
    };
    const pagePt = (x, y) => worldToPagePoint(page, x, y);
    const zoomOut = async () => { await cli('ZOOM', 'W', '-100,-100', '100,100'); await settle(); };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await ctx.startBlankViaRibbon(page);

      // ---------------------------------------------------------------- A: a 0.05 × 0.02 part at 0,0
      await openDrawing('tiny-005.f2d', [rect('a', 0, 0, 0.05, 0.02)]);

      await recordStep('ZOOM E on a 0.05 part', 'Ribbon > View > Zoom Extents', 'Mouse', async () => {
        await zoomOut();
        await ctx.clickRibbonTab(page, 'View');
        await ctx.clickRibbonTool(page, /^Zoom Extents$/);
        await settle();
        const p = await pane(), c = await cam(), s = await onScreen(0, 0, 0.05, 0.02);
        const want = fitZoom(p, 0.05, 0.02, 0.85);
        assert(s.inside && c.zoom >= want * 0.6 && c.zoom <= want * 1.01, `Zoom Extents must fill the view with the 0.05 part: zoom ${c.zoom.toFixed(1)} (want ≈${want.toFixed(1)}), part ${s.w.toFixed(1)}×${s.h.toFixed(1)} px`);
        return `zoom ${c.zoom.toFixed(0)}, part ${s.w.toFixed(0)}×${s.h.toFixed(0)} px of ${p.w}×${p.h}`;
      });

      await recordStep('Typed ZOOM W around a 0.05 part from a wide view', 'Command line ZOOM W -0.03,-0.03 0.08,0.05', 'Keyboard', async () => {
        await zoomOut();
        const before = await cam();
        await cli('ZOOM', 'W', '-0.03,-0.03', '0.08,0.05');
        await settle();
        const p = await pane(), c = await cam(), s = await onScreen(0, 0, 0.05, 0.02);
        const want = fitZoom(p, 0.11, 0.08, 0.92);
        assert(near(c.zoom, want) && s.inside, `Typed ZOOM W must zoom to the window: zoom ${c.zoom.toFixed(2)} (from ${before.zoom.toFixed(2)}, want ${want.toFixed(1)}). Log: ${await logs()}`);
        return `zoom ${before.zoom.toFixed(2)} → ${c.zoom.toFixed(0)} (facit ${want.toFixed(0)})`;
      });

      await recordStep('ZOOM P goes back to the view before', 'Command line ZOOM, P', 'Keyboard', async () => {
        const windowed = await cam();
        await cli('ZOOM', 'W', '-0.001,-0.001', '0.01,0.01');
        await settle();
        const deeper = await cam();
        await cli('ZOOM', 'P');
        await settle();
        const back = await cam();
        assert(near(back.zoom, windowed.zoom, 1e-6) && Math.abs(back.x - windowed.x) < 1e-9 && deeper.zoom > windowed.zoom * 2,
          `ZOOM P must restore zoom ${windowed.zoom} (got ${back.zoom}, deeper ${deeper.zoom}). Log: ${await logs()}`);
        return `zoom ${deeper.zoom.toFixed(0)} → P → ${back.zoom.toFixed(0)}`;
      });

      await recordStep('Mouse ZOOM W reaches the 0.05 part from a wide view', 'Ribbon > View > Zoom Window, two clicks', 'Mouse', async () => {
        await zoomOut();
        let rounds = 0;
        for (; rounds < 4; rounds++) {
          const s = await onScreen(0, 0, 0.05, 0.02);
          if (s.inside && s.w >= (await pane()).w * 0.5) break;
          const c = await pagePt(0.025, 0.01);
          const half = Math.max(12, s.w * 0.6);
          await ctx.clickRibbonTab(page, 'View');
          await ctx.clickRibbonTool(page, /^Zoom Window$/);
          await page.mouse.click(c.x - half, c.y + half);
          await waitRaf(page);
          await page.mouse.click(c.x + half, c.y - half);
          await settle();
        }
        const s = await onScreen(0, 0, 0.05, 0.02);
        assert(s.inside && s.w >= (await pane()).w * 0.5, `Mouse zoom windows must bring the part up to half the view: ${s.w.toFixed(1)} px after ${rounds} windows`);
        return `${rounds} mouse windows → part ${s.w.toFixed(0)} px wide`;
      });

      await recordStep('Two clicks on the same point never zoom', 'Ribbon > View > Zoom Window, same point twice', 'Mouse', async () => {
        await zoomOut();
        const before = await cam();
        await ctx.clickRibbonTab(page, 'View');
        await ctx.clickRibbonTool(page, /^Zoom Window$/);
        const c = await pagePt(40, 40);
        await page.mouse.click(c.x, c.y);
        await waitRaf(page);
        await page.mouse.click(c.x, c.y);
        await settle();
        const after = await cam();
        const text = await logs();
        await key('Escape');
        assert(after.zoom === before.zoom && after.x === before.x && /too small/i.test(text), `Same-point window must be refused: zoom ${before.zoom} → ${after.zoom}. Log: ${text}`);
        return 'refused with the "too small" line, view unchanged';
      });

      await recordStep('ZOOM O frames the picked part', 'Command line ZOOM, O, click part, Enter', 'Mouse + keyboard', async () => {
        await zoomOut();
        await cli('ZOOM', 'O');
        const c = await pagePt(0.05, 0.01);
        await page.mouse.click(c.x, c.y);
        await waitRaf(page);
        await key('Enter');
        await settle();
        const p = await pane(), z = (await cam()).zoom, s = await onScreen(0, 0, 0.05, 0.02);
        const want = fitZoom(p, 0.05, 0.02, 0.92);
        assert(near(z, want) && s.inside, `ZOOM O must frame the part: zoom ${z} (want ${want}). Log: ${await logs()}`);
        return `zoom ${z.toFixed(0)} (facit ${want.toFixed(0)})`;
      });

      await recordStep('Double click on the wheel fits the 0.05 part', 'Middle button double click', 'Mouse', async () => {
        await zoomOut();
        const c = await pagePt(0, 0);
        await page.mouse.click(c.x, c.y, { button: 'middle' });
        await page.mouse.click(c.x, c.y, { button: 'middle' });
        await settle();
        const p = await pane(), z = (await cam()).zoom, s = await onScreen(0, 0, 0.05, 0.02);
        const want = fitZoom(p, 0.05, 0.02, 0.85);
        assert(s.inside && z >= want * 0.6 && z <= want * 1.01, `Middle double click must fit the part: zoom ${z} (want ≈${want})`);
        return `zoom ${z.toFixed(0)}, part ${s.w.toFixed(0)} px`;
      });

      await recordStep('Wheel in and out over the part', 'Mouse wheel ×6 in, ×6 out', 'Mouse', async () => {
        const z0 = (await cam()).zoom;
        const c = await pagePt(0.025, 0.01);
        await page.mouse.move(c.x, c.y);
        for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await waitRaf(page); }
        await settle();
        const zin = (await cam()).zoom;
        for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 100); await waitRaf(page); }
        await settle();
        const zout = (await cam()).zoom;
        assert(zin > z0 * 2 && near(zout, z0, 0.02), `Wheel must zoom in and back: ${z0} → ${zin} → ${zout}`);
        return `zoom ${z0.toFixed(0)} → ${zin.toFixed(0)} → ${zout.toFixed(0)}`;
      });

      // Work on the part at the new zoom (ZOOM E view).
      await cli('ZE');
      await settle();
      await recordStep('OFFSET 0.005 at the new zoom', 'Command line OFFSET 0.005, click edge, click inside', 'Mouse + keyboard', async () => {
        await cli('OFFSET', '0.005');
        const edge = await pagePt(0.025, 0);
        await page.mouse.click(edge.x, edge.y);
        await waitRaf(page);
        const inside = await pagePt(0.025, 0.01);
        await page.mouse.click(inside.x, inside.y);
        await settle();
        await key('Escape');
        const doc = await getActiveDoc(page);
        const made = doc.entities.find((e) => e.id !== 'a' && e.type === 'polyline');
        const xs = made?.vertices.map((v) => v.x) ?? [], ys = made?.vertices.map((v) => v.y) ?? [];
        const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
        assert(made && Math.abs(w - 0.04) < 1e-9 && Math.abs(h - 0.01) < 1e-9, `OFFSET must make a 0.04×0.01 inner outline: ${made ? `${w}×${h}` : 'nothing'}. Log: ${await logs()}`);
        return `inner outline ${w.toFixed(4)}×${h.toFixed(4)}`;
      });

      await recordStep('END snap starts a line exactly on the corner', 'Command line LINE, hover 4 px off the corner, click', 'Mouse + keyboard', async () => {
        await cli('LINE');
        const c = await pagePt(0.05, 0.02);
        await page.mouse.move(c.x + 4, c.y - 3);
        await waitRaf(page);
        await page.mouse.click(c.x + 4, c.y - 3);
        await waitRaf(page);
        await cli('@0.01,0.005');
        await key('Escape');
        const doc = await getActiveDoc(page);
        const ln = doc.entities.find((e) => e.type === 'line');
        assert(ln && ln.p1.x === 0.05 && ln.p1.y === 0.02 && Math.abs(ln.p2.x - 0.06) < 1e-12, `LINE must start on the corner: ${JSON.stringify(ln)}`);
        return `line ${JSON.stringify(ln.p1)} → ${ln.p2.x.toFixed(4)},${ln.p2.y.toFixed(4)}`;
      });

      await recordStep('Window selection picks only the inner outline', 'Drag left → right around the inner outline', 'Mouse', async () => {
        await key('Escape');
        const a = await pagePt(0.003, 0.003), b = await pagePt(0.047, 0.017);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 6 });
        await page.mouse.up();
        await settle();
        const doc = await getActiveDoc(page);
        const inner = doc.entities.find((e) => e.id !== 'a' && e.type === 'polyline');
        const sel = [...(await summary()).selectionIds];
        assert(sel.length === 1 && sel[0] === inner.id, `Window must select only the inner outline: ${sel.join(',')}`);
        return '1 object selected';
      });

      await recordStep('A grip moves the inner corner onto the outer corner with END snap', 'Click grip, click corner', 'Mouse', async () => {
        const g = await pagePt(0.005, 0.005);
        await page.mouse.click(g.x, g.y);
        await waitRaf(page);
        const t = await pagePt(0, 0);
        await page.mouse.move(t.x + 3, t.y - 3, { steps: 4 });
        await waitRaf(page);
        await page.mouse.click(t.x + 3, t.y - 3);
        await settle();
        await key('Escape');
        const doc = await getActiveDoc(page);
        const inner = doc.entities.find((e) => e.id !== 'a' && e.type === 'polyline');
        const moved = inner.vertices.some((v) => v.x === 0 && v.y === 0);
        assert(moved, `Grip must land on 0,0: ${JSON.stringify(inner.vertices)}`);
        return 'vertex on 0,0';
      });

      await recordStep('DIMLINEAR measures 0.05', 'Command line DIMLINEAR, two END snaps, place', 'Mouse + keyboard', async () => {
        await cli('DIMLINEAR');
        for (const [x, y] of [[0.05, 0.02], [0, 0.02]]) {
          const p = await pagePt(x, y);
          await page.mouse.move(p.x - 2, p.y + 2);
          await waitRaf(page);
          await page.mouse.click(p.x - 2, p.y + 2);
          await waitRaf(page);
        }
        const at = await pagePt(0.025, 0.028);
        await page.mouse.move(at.x, at.y);
        await waitRaf(page);
        await page.mouse.click(at.x, at.y);
        await settle();
        await key('Escape');
        const dim = (await getActiveDoc(page)).entities.find((e) => e.type === 'dimension');
        const len = dim ? Math.abs(dim.p2.x - dim.p1.x) : NaN;
        assert(dim && Math.abs(len - 0.05) < 1e-12, `DIMLINEAR must measure 0.05: ${JSON.stringify(dim)}`);
        return `measured ${len}`;
      });

      await recordStep('Grid on at the new zoom draws without freezing', 'F7', 'Keyboard', async () => {
        const t0 = Date.now();
        await key('F7');
        await settle();
        await key('F7');
        await settle();
        const ms = Date.now() - t0;
        assert(ms < 3000, `Grid toggle took ${ms} ms`);
        return `${ms} ms for grid on/off`;
      });

      // ---------------------------------------------------------------- B: a 0.001 × 0.0004 part
      await openDrawing('tiny-0001.f2d', [rect('b', 0, 0, 0.001, 0.0004)]);
      await recordStep('ZOOM E, typed ZOOM W and ZOOM O on a 0.001 part', 'Command line ZE / ZOOM W / ZOOM O', 'Mouse + keyboard', async () => {
        await zoomOut();
        await cli('ZE');
        await settle();
        let p = await pane(), z = (await cam()).zoom, s = await onScreen(0, 0, 0.001, 0.0004);
        const wantE = fitZoom(p, 0.001, 0.0004, 0.85);
        assert(s.inside && z >= wantE * 0.6 && z <= wantE * 1.01, `ZE must fit the 0.001 part: ${z} (want ≈${wantE})`);
        await zoomOut();
        await cli('ZOOM', 'W', '-0.0005,-0.0005', '0.0015,0.0009');
        await settle();
        z = (await cam()).zoom;
        const wantW = fitZoom(p, 0.002, 0.0014, 0.92);
        assert(near(z, wantW), `Typed ZOOM W must fit: ${z} (want ${wantW}). Log: ${await logs()}`);
        await zoomOut();
        await cli('ZOOM', 'O');
        const c = await pagePt(0.001, 0.0002);
        await page.mouse.click(c.x, c.y);
        await waitRaf(page);
        await key('Enter');
        await settle();
        z = (await cam()).zoom;
        const wantO = fitZoom(p, 0.001, 0.0004, 0.92);
        assert(near(z, wantO), `ZOOM O must fit: ${z} (want ${wantO})`);
        return `ZE ${wantE.toFixed(0)}, ZW ${wantW.toFixed(0)}, ZO ${wantO.toFixed(0)}`;
      });

      await recordStep('OFFSET 0.0001 and END snap on the 0.001 part', 'OFFSET, LINE', 'Mouse + keyboard', async () => {
        await cli('ZE');
        await settle();
        await cli('OFFSET', '0.0001');
        const edge = await pagePt(0.0005, 0);
        await page.mouse.click(edge.x, edge.y);
        await waitRaf(page);
        const inside = await pagePt(0.0005, 0.0002);
        await page.mouse.click(inside.x, inside.y);
        await settle();
        await key('Escape');
        await cli('LINE');
        const c = await pagePt(0.001, 0.0004);
        await page.mouse.move(c.x + 4, c.y - 3);
        await waitRaf(page);
        await page.mouse.click(c.x + 4, c.y - 3);
        await cli('@0.0002,0');
        await key('Escape');
        const doc = await getActiveDoc(page);
        const made = doc.entities.find((e) => e.id !== 'b' && e.type === 'polyline');
        const xs = made?.vertices.map((v) => v.x) ?? [];
        const ln = doc.entities.find((e) => e.type === 'line');
        assert(made && Math.abs(Math.max(...xs) - Math.min(...xs) - 0.0008) < 1e-12, `OFFSET 0.0001 must make a 0.0008 wide outline: ${JSON.stringify(made?.vertices)}`);
        assert(ln && ln.p1.x === 0.001 && ln.p1.y === 0.0004, `END snap must hit 0.001,0.0004: ${JSON.stringify(ln)}`);
        return 'inner outline 0.0008 wide, line on the corner';
      });

      // ---------------------------------------------------------------- C: far from 0,0
      const FX = 500000, FY = 6e9;
      await openDrawing('far-part.f2d', [rect('f', FX, FY, 0.001, 0.0004)]);
      await recordStep('A 0.001 part at 6e9 from 0,0 stops at a steady zoom and says so', 'Command line ZE, wheel in, pan 1 px', 'Mouse + keyboard', async () => {
        await cli('ZE');
        await settle();
        const z = (await cam()).zoom;
        const text = await logs();
        const step = 2 ** (Math.floor(Math.log2(FY)) - 52);
        const zmax = 0.25 / step;
        assert(near(z, zmax, 0.02), `ZE far from 0,0 must stop at the steady zoom ${zmax.toFixed(0)}: ${z}`);
        assert(/as close as the coordinates allow/.test(text), `The history must say why the zoom stopped: ${text}`);
        const c = await pagePt(FX + 0.0005, FY + 0.0002);
        await page.mouse.move(c.x, c.y);
        for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await waitRaf(page); }
        await settle();
        const zWheel = (await cam()).zoom;
        assert(zWheel <= zmax * 1.0001, `Wheel must not pass the steady zoom: ${zWheel} > ${zmax}`);
        // Pan with the middle button one pixel at a time: the corner moves exactly one pixel each step (no shaking).
        const xs = [];
        const start = await pagePt(FX, FY);
        await page.mouse.move(start.x, start.y);
        await page.mouse.down({ button: 'middle' });
        for (let i = 1; i <= 6; i++) {
          await page.mouse.move(start.x + i, start.y);
          await waitRaf(page);
          xs.push((await pagePt(FX, FY)).x - start.x);
        }
        await page.mouse.up({ button: 'middle' });
        await settle();
        const worst = Math.max(...xs.map((x, i) => Math.abs(x - (i + 1))));
        assert(worst <= 0.3, `Panning far from 0,0 must move the corner with the mouse: offsets ${xs.map((x) => x.toFixed(2)).join(', ')}`);
        return `steady zoom ${z.toExponential(3)} (u=${step.toExponential(2)}), pan error ≤ ${worst.toFixed(2)} px`;
      });

      // ---------------------------------------------------------------- D: several kilometres
      await openDrawing('five-km.f2d', [rect('k', 0, 0, 5e6, 3e6), rect('t', 2.5e6, 1.5e6, 0.05, 0.02)]);
      await recordStep('ZOOM E shows a 5 km × 3 km frame, then ZOOM W finds the 0.05 part inside', 'Command line ZE, ZOOM W', 'Keyboard', async () => {
        await cli('ZE');
        await settle();
        const p = await pane(), z = (await cam()).zoom, s = await onScreen(0, 0, 5e6, 3e6);
        assert(s.inside && s.w >= p.w * 0.5, `ZE must show the whole 5 km frame: ${s.w}×${s.h} px at ${z}`);
        await cli('ZOOM', 'W', '2499999.99,1499999.99', '2500000.06,1500000.03');
        await settle();
        const t = await onScreen(2.5e6, 1.5e6, 2.5e6 + 0.05, 1.5e6 + 0.02);
        assert(t.inside && t.w >= p.w * 0.5, `ZOOM W must bring up the 0.05 part 2.5 km from 0,0: ${t.w.toFixed(1)} px. Log: ${await logs()}`);
        await cli('ZOOM', 'P');
        await settle();
        assert(near((await cam()).zoom, z, 1e-6), 'ZOOM P must return to the 5 km view');
        return `5 km view at ${z.toExponential(2)}, part ${t.w.toFixed(0)} px after ZOOM W, ZOOM P back`;
      });

      assert(failures.length === 0, `${failures.length} step(s) failed:\n${failures.join('\n')}`);
      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      return 'Tiny parts zoom up with every entry, stay drawable, and far coordinates stop at a steady zoom';
    } finally {
      await context.close();
    }
  },
};
