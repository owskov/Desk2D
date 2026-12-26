import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-vindue-polar-01: real-mouse L3 regression test verifying that two-corner box commands
// (Plot Window, RECTANG) follow the mouse freely when POLAR 45° (default) or ORTHO is ON,
// never squaring or collapsing a taller-than-wide PDF window, while OSNAP on corners and
// POLAR/ORTHO on LINE keep working as before.

const PT_PER_MM = 72 / 25.4;

function pdfMediaMm(raw) {
  const m = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(raw);
  assert.ok(m, 'PDF missing MediaBox');
  return [Number(m[1]) / PT_PER_MM, Number(m[2]) / PT_PER_MM];
}

function pdfStrokesMm(raw) {
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map((s) => s[1])
    .find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const hexOf = (rgb) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  const out = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st = [];
  let path = [];
  let num = [];
  let stroke = '0,0,0';
  const P = (x, y) => ({
    x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT_PER_MM,
    y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT_PER_MM,
  });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: stroke }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.s; } break; }
      case 'cm': {
        const [a, b, c, d, e, f] = num.slice(-6);
        ctm = [
          a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3],
          c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3],
          e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5],
        ];
        break;
      }
      case 'RG': stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(','); break;
      case 'm': path.push([P(num[num.length - 2], num[num.length - 1])]); break;
      case 'l': case 'c': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 're': { const [x, y, w, h] = num.slice(-4); path.push([P(x, y), P(x + w, y + h)]); break; }
      case 'S': case 's': case 'B':
        out.push(...path.filter((p) => p.length > 1).map((pts) => ({ color: hexOf(stroke), pts })));
        path = [];
        break;
      case 'n': case 'f': case 'f*': path = []; break;
    }
    num = [];
  }
  return out;
}

export default {
  id: 'plot_window_polar',
  title: 'Plot PDF window (taller than wide) & RECTANG ignore POLAR 45° / ORTHO while keeping OSNAP & LINE POLAR/ORTHO',
  commands: ['PLOT', 'RECTANG', 'LINE'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, worldToPagePoint, getActiveDoc, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1366, height: 768 },
      enablePreview: false,
    });
    page.setDefaultTimeout(9000);

    const openPlot = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };

    const downloadPdf = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };

    const baseProps = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const rectLines = (prefix, color, x0, y0, x1, y1) => [
      { ...baseProps, id: `${prefix}1`, color, type: 'line', p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { ...baseProps, id: `${prefix}2`, color, type: 'line', p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { ...baseProps, id: `${prefix}3`, color, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { ...baseProps, id: `${prefix}4`, color, type: 'line', p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ];

    try {
      await ctx.startBlankViaRibbon(page);
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = 'TallDetailPolar';
      fixture.document.settings.units = 'mm';
      fixture.document.settings.polar = true;
      fixture.document.settings.polarAngleDeg = 45;
      fixture.document.settings.ortho = false;
      fixture.document.activeSpace = 'model';
      fixture.document.entities = [
        // Outer plate 360 x 240 (black)
        ...rectLines('plate', '#111111', 0, 0, 360, 240),
        // Detail A: 120 x 134 mm (red) — nearly square but taller than wide (window 126 x 138 => ~47.6°, inside 45°±4.5°!)
        ...rectLines('detA', '#cc0000', 20, 20, 140, 154),
        // Detail B: 60 x 160 mm (blue) — clearly tall and narrow
        ...rectLines('detB', '#0000cc', 220, 20, 280, 180),
      ];
      fixture.document.camera = { x: 180, y: 120, zoom: 2.2 };

      await page.getByTestId('file-open-input').setInputFiles({
        name: 'TallDetailPolar.f2d',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'TallDetailPolar', null, { timeout: 8000 });
      await waitRaf(page);

      await recordStep(
        '1) Taller-than-wide near-45° PDF window with POLAR 45° ON exports complete 120x134 mm detail in 1:1 A4 PDF',
        'POLAR 45° ON › Plot › Pick window (17, 156) → (143, 18) [126x138 mm, ~47.6°] › A4 Portrait 1:1 › Download PDF',
        'No 45° square-lock; all 4 red edges present at exact 120x134 mm',
        async () => {
          const docBefore = await getActiveDoc(page);
          assert.equal(docBefore.settings.polar, true, 'POLAR must be ON');
          assert.equal(docBefore.settings.polarAngleDeg, 45, 'POLAR angle must be 45°');

          await openPlot();
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
          await page.getByRole('combobox', { name: /Orientation/ }).selectOption('portrait');
          await page.getByTestId('plot-scale-preset-1').click();
          await page.getByTestId('plot-title-block').uncheck();

          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);

          // Drag from (17, 156) to (143, 18) -> 126 x 138 mm (angle -47.6°, inside 45° ± 4.5° polar snap zone!)
          const c1 = await worldToPagePoint(page, 17, 156);
          const c2 = await worldToPagePoint(page, 143, 18);
          await page.mouse.click(c1.x, c1.y);
          await waitRaf(page);
          await page.mouse.move(c2.x, c2.y, { steps: 6 });
          await waitRaf(page);

          // HUD shows Width/Height rect mode (not polar angle)
          const hud = page.getByTestId('dyn-input-hud');
          if (await hud.isVisible()) {
            assert.equal(await hud.getAttribute('data-dyn-mode'), 'rect', 'PLOT WINDOW HUD must be in rect Width/Height mode');
          }

          await page.mouse.click(c2.x, c2.y);
          const sizeBadge = page.getByTestId('plot-area-window-size');
          await sizeBadge.waitFor({ state: 'visible', timeout: 5000 });
          const sizeText = await sizeBadge.innerText();
          const dims = sizeText.match(/([\d.]+)\s*[×x]\s*([\d.]+)/);
          assert.ok(dims, `Unexpected window size badge: ${sizeText}`);
          const winW = Number(dims[1]);
          const winH = Number(dims[2]);
          assert.ok(winH - winW >= 8, `Window was squared by POLAR (${winW} x ${winH} mm); expected ~126 x 138 mm`);

          const pdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const [pw, ph] = pdfMediaMm(pdf.text);
          assert.ok(Math.abs(pw - 210) < 0.5 && Math.abs(ph - 297) < 0.5, `Expected A4 portrait, got ${pw.toFixed(1)}x${ph.toFixed(1)}`);

          const redStrokes = pdfStrokesMm(pdf.text).filter((s) => s.color === '#cc0000');
          assert.equal(redStrokes.length, 4, `Expected all 4 edges of red 120x134 detail in PDF, got ${redStrokes.length}`);
          const rxs = redStrokes.flatMap((s) => s.pts.map((p) => p.x));
          const rys = redStrokes.flatMap((s) => s.pts.map((p) => p.y));
          const measuredW = Math.max(...rxs) - Math.min(...rxs);
          const measuredH = Math.max(...rys) - Math.min(...rys);
          assert.ok(Math.abs(measuredW - 120) < 0.4, `Expected detail width 120 mm in 1:1 PDF, got ${measuredW.toFixed(2)}`);
          assert.ok(Math.abs(measuredH - 134) < 0.4, `Expected detail height 134 mm in 1:1 PDF, got ${measuredH.toFixed(2)}`);
          return `POLAR 45° window ${winW.toFixed(1)}×${winH.toFixed(1)} mm; saved A4 1:1 PDF has all 4 edges (${measuredW.toFixed(2)}×${measuredH.toFixed(2)} mm)`;
        },
      );

      await recordStep(
        '2) Tall narrow 60x160 mm detail PDF window works with POLAR 45° ON and with ORTHO ON',
        'ORTHO ON › Plot › Pick window around 60x160 blue detail (215, 185) → (285, 15) › Download A4 1:1 PDF',
        'ORTHO does not collapse window; full 60x160 mm detail is in PDF',
        async () => {
          await submitCli(page, 'ORTHO ON');
          await waitRaf(page);
          const docOrtho = await getActiveDoc(page);
          assert.equal(docOrtho.settings.ortho, true, 'ORTHO must be ON');

          await openPlot();
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);

          const b1 = await worldToPagePoint(page, 208, 192);
          const b2 = await worldToPagePoint(page, 292, 8);
          await page.mouse.click(b1.x, b1.y);
          await waitRaf(page);
          await page.mouse.move(b2.x, b2.y, { steps: 6 });
          await page.mouse.click(b2.x, b2.y);

          const sizeBadge = page.getByTestId('plot-area-window-size');
          await sizeBadge.waitFor({ state: 'visible', timeout: 5000 });
          const sizeText = await sizeBadge.innerText();
          const dims = sizeText.match(/([\d.]+)\s*[×x]\s*([\d.]+)/);
          assert.ok(dims, `Unexpected window size badge under ORTHO: ${sizeText}`);
          const winW = Number(dims[1]);
          const winH = Number(dims[2]);
          assert.ok(winW > 75 && winW < 95 && winH > 175 && winH < 195, `Expected ~84x184 mm under ORTHO, got ${winW}x${winH}`);

          const pdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const blueStrokes = pdfStrokesMm(pdf.text).filter((s) => s.color === '#0000cc');
          assert.equal(blueStrokes.length, 4, `Expected all 4 edges of blue 60x160 detail in PDF, got ${blueStrokes.length}`);
          const bxs = blueStrokes.flatMap((s) => s.pts.map((p) => p.x));
          const bys = blueStrokes.flatMap((s) => s.pts.map((p) => p.y));
          const measuredW = Math.max(...bxs) - Math.min(...bxs);
          const measuredH = Math.max(...bys) - Math.min(...bys);
          assert.ok(Math.abs(measuredW - 60) < 0.4, `Expected blue width 60 mm, got ${measuredW.toFixed(2)}`);
          assert.ok(Math.abs(measuredH - 160) < 0.4, `Expected blue height 160 mm, got ${measuredH.toFixed(2)}`);

          // Also verify OSNAP on corners snaps cleanly to exact 60.0 x 160.0 mm
          await openPlot();
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          const s1 = await worldToPagePoint(page, 221, 179);
          const s2 = await worldToPagePoint(page, 279, 21);
          await page.mouse.click(s1.x, s1.y);
          await waitRaf(page);
          await page.mouse.move(s2.x, s2.y, { steps: 4 });
          await page.mouse.click(s2.x, s2.y);
          await sizeBadge.waitFor({ state: 'visible', timeout: 5000 });
          const snapText = await sizeBadge.innerText();
          const snapDims = snapText.match(/([\d.]+)\s*[×x]\s*([\d.]+)/);
          assert.ok(snapDims && Math.abs(Number(snapDims[1]) - 60) < 0.2 && Math.abs(Number(snapDims[2]) - 160) < 0.2,
            `Expected OSNAP corner pick to measure 60x160 mm, got ${snapText}`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return `ORTHO ON window ${winW.toFixed(1)}×${winH.toFixed(1)} mm; saved A4 1:1 PDF has all 4 edges (${measuredW.toFixed(2)}×${measuredH.toFixed(2)} mm); OSNAP corner pick = ${snapDims[1]}×${snapDims[2]} mm`;
        },
      );

      await recordStep(
        '3) RECTANG ignores POLAR 45° / ORTHO while LINE keeps POLAR 45° and ORTHO',
        'Draw RECTANG with ORTHO ON & POLAR 45° ON (near 45°); draw LINE with ORTHO ON & POLAR 45° ON',
        'RECTANG stays non-square; LINE snaps to 0°/90° and 45°',
        async () => {
          // ORTHO is currently ON: RECTANG clicked at (300, 30) -> (345, 95) must NOT collapse!
          await clickRibbonTab(page, 'Home');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="RECTANG"]').first().click();
          await waitRaf(page);
          const r1 = await worldToPagePoint(page, 300, 30);
          const r2 = await worldToPagePoint(page, 345, 95);
          await page.mouse.click(r1.x, r1.y);
          await waitRaf(page);
          await page.mouse.move(r2.x, r2.y, { steps: 4 });
          await page.mouse.click(r2.x, r2.y);
          await waitRaf(page);

          let doc = await getActiveDoc(page);
          const polys1 = doc.entities.filter((e) => e.type === 'polyline' && e.closed);
          assert.equal(polys1.length, 1, 'RECTANG with ORTHO ON failed to create rectangle');
          const xs1 = polys1[0].vertices.map((v) => v.x);
          const ys1 = polys1[0].vertices.map((v) => v.y);
          assert.ok(Math.max(...xs1) - Math.min(...xs1) > 35, 'RECTANG width collapsed under ORTHO');
          assert.ok(Math.max(...ys1) - Math.min(...ys1) > 55, 'RECTANG height collapsed under ORTHO');

          // LINE with ORTHO ON (OSNAP OFF so extension snaps from other geometry don't override ORTHO) still snaps strictly horizontally/vertically!
          await submitCli(page, 'OSNAP OFF');
          await waitRaf(page);
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="LINE"]').first().click();
          await waitRaf(page);
          const l1 = await worldToPagePoint(page, 300, 140);
          const l2 = await worldToPagePoint(page, 350, 148);
          await page.mouse.click(l1.x, l1.y);
          await waitRaf(page);
          await page.mouse.move(l2.x, l2.y, { steps: 4 });
          await page.mouse.click(l2.x, l2.y);
          await page.keyboard.press('Escape');
          await waitRaf(page);

          doc = await getActiveDoc(page);
          const addedLine = doc.entities.filter((e) => e.type === 'line').at(-1);
          assert.ok(addedLine && Math.abs(addedLine.p2.y - addedLine.p1.y) < 1e-4, `LINE lost ORTHO horizontal snap: dy=${Math.abs(addedLine.p2.y - addedLine.p1.y)}`);

          // Switch back to POLAR 45° ON: LINE near 45° still snaps to 45°
          await submitCli(page, 'POLAR ON');
          await waitRaf(page);
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="LINE"]').first().click();
          await waitRaf(page);
          const p1 = await worldToPagePoint(page, 300, 170);
          const p2 = await worldToPagePoint(page, 338, 211); // dx=38, dy=41 -> ~47.2°
          await page.mouse.click(p1.x, p1.y);
          await waitRaf(page);
          await page.mouse.move(p2.x, p2.y, { steps: 4 });
          await page.mouse.click(p2.x, p2.y);
          await page.keyboard.press('Escape');
          await waitRaf(page);

          doc = await getActiveDoc(page);
          const polarLine = doc.entities.filter((e) => e.type === 'line').at(-1);
          const dx = Math.abs(polarLine.p2.x - polarLine.p1.x);
          const dy = Math.abs(polarLine.p2.y - polarLine.p1.y);
          assert.ok(Math.abs(dx - dy) < 0.2, `LINE lost POLAR 45° snap: dx=${dx.toFixed(2)}, dy=${dy.toFixed(2)}`);
          return 'RECTANG works under ORTHO/POLAR; LINE keeps ORTHO 0° and POLAR 45° snap';
        },
      );

      assert.deepEqual(guards.telemetry.pageErrors, []);
      assert.deepEqual(guards.telemetry.consoleErrors, []);
    } finally {
      await context.close();
    }
  },
};
