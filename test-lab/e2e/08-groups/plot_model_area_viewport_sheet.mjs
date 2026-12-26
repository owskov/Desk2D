import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-omraade-ark-01: real-mouse L3 verification at 1366x768 for:
// 1) Standing in Model with a 1:50 viewport sheet present opens Plot on Model with Whole/Selection/Window & scale
// 2) Measured PDF facit: Selection at 1:20 on A4 (150x100 mm) & Window at 1:50 on A3 (120x80 mm) without mutating Layout 1
// 3) Top source switcher moves between Model and sheets without closing dialog, keeping choices; standing on sheet opens sheet
// 4) Log reports viewport actual scale (1:50), never Fit
// 5) 1:1 Tiled Print shows sheet count, warns on >16 / blocks >200 sheets (no green pre-check!), and offers 1-click Fit on 1 sheet
// 6) CTB/STB pen table toggle in same dialog + 1-click jump to Plot Styles and back keeping choices, Download button visible at 1366x768

const PT_PER_MM = 72 / 25.4;

function pdfMediaMm(raw) {
  const m = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(raw);
  assert.ok(m, 'PDF missing MediaBox');
  return [Number(m[1]) / PT_PER_MM, Number(m[2]) / PT_PER_MM];
}

function pdfStrokesMm(raw) {
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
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
  id: 'plot_model_area_viewport_sheet',
  title: 'Plot PDF from Model with viewport sheet present: source switcher, Selection 1:20 & Window 1:50 facit, honest 1:50 log, 1:1 tiled guard & CTB round-trip at 1366x768',
  commands: ['PLOT', 'PLOTSTYLE', 'TILEDPLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1366, height: 768 },
      enablePreview: false,
    });
    page.setDefaultTimeout(9000);

    const openCmd = async (cmd) => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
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
      fixture.document.name = 'HallWithSheet';
      fixture.document.settings.units = 'mm';
      fixture.document.activeSpace = 'model';
      fixture.document.entities = [
        // Outer hall 12000 x 8000 (red)
        ...rectLines('h', '#cc0000', 0, 0, 12000, 8000),
        // Wing 6000 x 4000 (green)
        ...rectLines('w', '#008800', 0, 0, 6000, 4000),
        // Bathroom 3000 x 2000 (blue)
        ...rectLines('b', '#0000cc', 1000, 1000, 4000, 3000),
      ];
      fixture.document.layouts = [
        {
          id: 'layout-1',
          name: 'Layout 1 (A3)',
          paperSize: 'A3',
          orientation: 'landscape',
          scale: 0,
          monochrome: false,
          showTitleBlock: false,
          title: 'Hall Plan',
          author: '',
          drawingNumber: '',
          revision: '',
          viewports: [
            {
              id: 'vp-50',
              x: 20,
              y: 30,
              width: 380,
              height: 237,
              scale: 50,
              camera: { x: 6000, y: 4000, zoom: 1 },
              frozenLayers: [],
              locked: false,
            },
          ],
        },
      ];
      fixture.document.camera = { x: 6000, y: 4000, zoom: 0.055 };
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'HallWithSheet.f2d',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'HallWithSheet', null, { timeout: 8000 });
      await waitRaf(page);

      await recordStep(
        '1) Model with 1:50 viewport sheet present: opens on Model, Selection 1:20 on A4 & Window 1:50 on A3 measure true, Download visible at 1366x768',
        'Select bathroom › Plot › verify Model source + 1366x768 Download › Selection 1:20 A4 › Window 1:50 A3',
        'Canvas → Plot → PDF',
        async () => {
          // Window-select bathroom (800, 3200) -> (4200, 800) with real mouse
          const p1 = await worldToPagePoint(page, 800, 3200);
          const p2 = await worldToPagePoint(page, 4200, 800);
          await page.mouse.move(p1.x, p1.y);
          await page.mouse.down();
          await page.mouse.move(p2.x, p2.y, { steps: 6 });
          await page.mouse.up();
          await waitRaf(page);

          await openCmd('PLOT');
          assert.equal(await page.getByTestId('plot-source-model').getAttribute('aria-checked'), 'true', 'Plot from Model did not start on Model');
          assert.equal(await page.getByTestId('plot-area-extents').getAttribute('aria-checked'), 'true', 'Selection should not be silently active before click');

          // Download button must be fully on-screen at 1366x768
          const dlBtn = page.getByRole('button', { name: /Download Vector PDF/ });
          const box = await dlBtn.boundingBox();
          assert.ok(box && box.y + box.height <= 768, `Download button clipped below 768px: ${JSON.stringify(box)}`);

          const selBtn = page.getByTestId('plot-area-selection');
          assert.equal(await selBtn.isDisabled(), false, 'Selection button disabled although bathroom is selected');
          assert.match(await selBtn.innerText(), /Selection \(4\)/);
          await selBtn.click();
          assert.match(await page.getByTestId('plot-preview-meta').innerText(), /Selection \(4\)/, 'Preview header missing visible Selection badge');

          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
          await page.getByTestId('plot-scale-preset-20').click();
          await page.getByTestId('plot-title-block').uncheck();
          const selPdf = await downloadPdf(() => dlBtn.click());
          const [sw, sh] = pdfMediaMm(selPdf.text);
          assert.ok(Math.abs(sw - 297) < 0.5 && Math.abs(sh - 210) < 0.5, `Expected A4 landscape, got ${sw.toFixed(1)}x${sh.toFixed(1)}`);
          const selStrokes = pdfStrokesMm(selPdf.text);
          assert.equal(selStrokes.filter((s) => s.color === '#cc0000').length, 0, 'Selection PDF included hall walls');
          const bathStrokes = selStrokes.filter((s) => s.color === '#0000cc');
          assert.equal(bathStrokes.length, 4, 'Selection PDF missing bathroom walls');
          const bxs = bathStrokes.flatMap((s) => s.pts.map((p) => p.x));
          const bys = bathStrokes.flatMap((s) => s.pts.map((p) => p.y));
          assert.ok(Math.abs((Math.max(...bxs) - Math.min(...bxs)) - 150) < 0.3, 'Bathroom width not 150 mm at 1:20');
          assert.ok(Math.abs((Math.max(...bys) - Math.min(...bys)) - 100) < 0.3, 'Bathroom height not 100 mm at 1:20');

          // Layout 1's 1:50 viewport must remain untouched!
          const docAfterModel = await getActiveDoc(page);
          assert.equal(docAfterModel.layouts[0].viewports.length, 1, 'Model PDF mutated Layout 1 viewports');
          assert.equal(docAfterModel.layouts[0].viewports[0].scale, 50, 'Model PDF mutated Layout 1 viewport scale');

          // Window pick around wing (-200, 4200) -> (6200, -200) at 1:50 on A3
          await openCmd('PLOT');
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A3');
          await page.getByTestId('plot-scale-preset-50').click();
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          const w1 = await worldToPagePoint(page, -200, 4200);
          const w2 = await worldToPagePoint(page, 6200, -200);
          await page.mouse.click(w1.x, w1.y);
          await waitRaf(page);
          await page.mouse.move(w2.x, w2.y, { steps: 4 });
          await page.mouse.click(w2.x, w2.y);
          await page.getByTestId('plot-area-window-size').waitFor({ state: 'visible', timeout: 4000 });
          assert.equal(await page.getByTestId('plot-source-model').getAttribute('aria-checked'), 'true', 'Window pick did not return to Model source');
          const winPdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const [ww, wh] = pdfMediaMm(winPdf.text);
          assert.ok(Math.abs(ww - 420) < 0.5 && Math.abs(wh - 297) < 0.5, `Expected A3 landscape, got ${ww.toFixed(1)}x${wh.toFixed(1)}`);
          const green = pdfStrokesMm(winPdf.text).filter((s) => s.color === '#008800');
          assert.ok(green.length >= 4, 'Window PDF missing green wing');
          const gxs = green.flatMap((s) => s.pts.map((p) => p.x));
          const gys = green.flatMap((s) => s.pts.map((p) => p.y));
          assert.ok(Math.abs((Math.max(...gxs) - Math.min(...gxs)) - 120) < 0.3, 'Wing width not 120 mm at 1:50');
          assert.ok(Math.abs((Math.max(...gys) - Math.min(...gys)) - 80) < 0.3, 'Wing height not 80 mm at 1:50');
          return 'Selection 1:20 on A4 (150x100 mm) & Window 1:50 on A3 (120x80 mm) verified; Layout 1 untouched; Download visible at 1366x768';
        },
      );

      await recordStep(
        '2) Top source switcher keeps choices without closing, sheet log says 1:50 (not Fit), and standing on sheet opens sheet',
        'Plot › Model ↔ Layout 1 (A3) › Download › check CLI log › switch to Layout 1 tab › Plot',
        'Dialog → PDF → Tab → Dialog',
        async () => {
          await openCmd('PLOT');
          await page.getByRole('checkbox', { name: /Monochrome/ }).check();
          await page.getByTestId('plot-source-layout-1').click();
          await page.getByTestId('plot-viewport-scales').waitFor({ state: 'visible', timeout: 4000 });
          assert.match(await page.getByTestId('plot-viewport-scales').innerText(), /1:50/);
          assert.equal(await page.getByRole('checkbox', { name: /Monochrome/ }).isChecked(), true, 'Switching Model -> Sheet lost Monochrome');
          // Switch back to Model: Window + A3 + 1:50 + Monochrome still kept!
          await page.getByTestId('plot-source-model').click();
          await page.getByTestId('plot-area-window-size').waitFor({ state: 'visible', timeout: 4000 });
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).inputValue(), '1:50', 'Switching Sheet -> Model lost 1:50 scale');
          // Switch to Layout 1, uncheck Monochrome, download PDF -> hall wall measures 240 mm and log says 1:50 (never Fit!)
          await page.getByTestId('plot-source-layout-1').click();
          await page.getByRole('checkbox', { name: /Monochrome/ }).uncheck();
          const sheetPdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const redHall = pdfStrokesMm(sheetPdf.text).filter((s) => s.color === '#cc0000');
          const rxs = redHall.flatMap((s) => s.pts.map((p) => p.x));
          assert.ok(Math.abs((Math.max(...rxs) - Math.min(...rxs)) - 240) < 0.4, 'Sheet 1:50 hall wall not 240 mm');

          const histText = await page.getByTestId('cli-history').innerText();
          assert.match(histText, /1:50/, `History missing 1:50 scale: ${histText}`);
          assert.doesNotMatch(histText, /saved \(A3, Fit\)|\(A3 landscape, Fit\)/i, `History logged Fit for 1:50 viewport sheet: ${histText}`);

          // Standing on Layout 1 tab opens Plot on Layout 1
          await page.locator('.space-tab', { hasText: /Layout 1/ }).first().click();
          await waitRaf(page);
          await openCmd('PLOT');
          assert.equal(await page.getByTestId('plot-source-layout-1').getAttribute('aria-checked'), 'true', 'Plot from Layout 1 did not start on Layout 1');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await page.locator('.space-tab', { hasText: /Model/ }).first().click();
          await waitRaf(page);
          return 'Source switcher kept choices; Layout 1 printed 240 mm hall wall with 1:50 log; sheet tab opened on sheet';
        },
      );

      await recordStep(
        '3) 1:1 Tiled Print warns on huge sheet count (no green pre-check, blocks >200) with 1-click Fit on 1 sheet, and never sticks',
        'Plot › Whole drawing › check 1:1 Tiled › verify warning + no green chip + disabled Download › click Fit on 1 sheet (1:50)',
        'Dialog → 1-click fix',
        async () => {
          await openCmd('PLOT');
          await page.getByTestId('plot-area-extents').click();
          await page.getByRole('checkbox', { name: /1:1 Tiled/ }).check();
          await page.getByTestId('plot-tiled-warning').waitFor({ state: 'visible', timeout: 4000 });
          const warnText = await page.getByTestId('plot-tiled-warning').innerText();
          assert.match(warnText, /200/, `Tiled warning did not state 200 limit: ${warnText}`);
          assert.equal(await page.getByText('✓ Drawing passed pre-export check').count(), 0, 'Green pre-export check shown for huge tiled sheet count');
          assert.equal(await page.getByRole('button', { name: /Download Tiled PDF/ }).isDisabled(), true, 'Download Tiled PDF not disabled above 200 sheets');
          // Close with Esc and reopen: 1:1 Tiled must NOT stick!
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await openCmd('PLOT');
          assert.equal(await page.getByRole('checkbox', { name: /1:1 Tiled/ }).isChecked(), false, '1:1 Tiled stuck after closing dialog');
          // Check again and use 1-click Fit on 1 sheet (1:50)
          await page.getByRole('checkbox', { name: /1:1 Tiled/ }).check();
          const fitOneBtn = page.getByTestId('plot-tiled-fit-one-sheet');
          await fitOneBtn.waitFor({ state: 'visible', timeout: 4000 });
          assert.match(await fitOneBtn.innerText(), /1:50/);
          await fitOneBtn.click();
          assert.equal(await page.getByTestId('plot-tiled-warning').count(), 0, 'Tiled warning stayed after Fit on 1 sheet');
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).inputValue(), '1:50', 'Fit on 1 sheet did not set 1:50');
          assert.equal(await page.getByRole('button', { name: /Download Vector PDF/ }).isDisabled(), false, 'Download still disabled after Fit on 1 sheet');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Huge 1:1 tiled grid warned (no green chip, blocked >200), did not stick on reopen, and 1-click Fit on 1 sheet set 1:50';
        },
      );

      await recordStep(
        '4) CTB/STB pen table toggle in PlotModal + 1-click jump to Plot Styles and back without losing choices',
        'Plot (A4, 1:20) › Plot Styles (pen table) → › Add CTB rule › ‹ Back to PDF dialog › toggle CTB/None',
        'Dialog → PLOTSTYLE → Dialog',
        async () => {
          await openCmd('PLOT');
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
          await page.getByTestId('plot-scale-preset-20').click();
          await page.getByTestId('plot-open-plotstyle').click();
          await page.getByTestId('plotstyle-back-to-plot').waitFor({ state: 'visible', timeout: 4000 });
          await page.getByRole('button', { name: /\+ Add pen rule/i }).click();
          await waitRaf(page);
          await page.getByTestId('plotstyle-back-to-plot').click();
          await page.getByTestId('plot-pen-table-select').waitFor({ state: 'visible', timeout: 4000 });
          assert.equal(await page.getByTestId('plot-source-model').getAttribute('aria-checked'), 'true', 'Back from Plot Styles lost Model source');
          assert.equal(await page.getByRole('combobox', { name: /Paper Size/ }).inputValue(), 'A4', 'Back from Plot Styles lost A4');
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).inputValue(), '1:20', 'Back from Plot Styles lost 1:20');
          assert.equal(await page.getByTestId('plot-pen-table-select').inputValue(), 'active', 'CTB rule not active in pen table selector');
          assert.match(await page.getByTestId('plot-preview-style').innerText(), /CTB \(1\)/);
          await page.getByTestId('plot-pen-table-select').selectOption('none');
          assert.doesNotMatch(await page.getByTestId('plot-preview-style').innerText(), /CTB \(1\)/, 'Selecting None did not bypass CTB');
          await page.getByTestId('plot-pen-table-select').selectOption('active');
          assert.match(await page.getByTestId('plot-preview-style').innerText(), /CTB \(1\)/);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'CTB rule added via 1-click Plot Styles & back (A4 1:20 kept); in-dialog CTB/None toggle updates preview live';
        },
      );

      await recordStep(
        '5) In-dialog Undo/Redo across Model, sheet, Selection and Window never touches earlier drawing edits; dim check follows chosen area & scale',
        'Open 1:50-dim plan › draw circle › Plot › switch Selection / 1:10 / Layout 1 / Window › Ctrl+Z & Ctrl+Y › verify dim legibility & circle intact',
        'Dialog history & dim check',
        async () => {
          const dimFixture = structuredClone(fixture);
          dimFixture.document.name = 'HallWithDim50';
          dimFixture.document.dimStyle = { ...dimFixture.document.dimStyle, textHeight: 2.5, arrowSize: 2.5, scale: 50 };
          dimFixture.document.entities.push({
            ...baseProps,
            id: 'dim-bath-50',
            type: 'dimension',
            dimType: 'linear',
            p1: { x: 1000, y: 1000 },
            p2: { x: 4000, y: 1000 },
            textPos: { x: 2500, y: 1200 },
          });
          await page.getByTestId('file-open-input').setInputFiles({
            name: 'HallWithDim50.f2d',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(dimFixture)),
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'HallWithDim50', null, { timeout: 8000 });
          await waitRaf(page);

          // Draw an extra circle on the drawing so undoDepth > 0 before opening Plot
          await ctx.submitCli(page, 'CIRCLE');
          await ctx.submitCli(page, '9000,6000');
          await ctx.submitCli(page, '300');
          await waitRaf(page);
          const beforeUndoDepth = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
          const beforeCircles = (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle').length;
          assert.ok(beforeCircles >= 1, 'Expected extra circle before opening Plot');

          // Real mouse window-select bathroom + its 1:50 dimension
          const sp1 = await worldToPagePoint(page, 800, 3200);
          const sp2 = await worldToPagePoint(page, 4200, 800);
          await page.mouse.move(sp1.x, sp1.y);
          await page.mouse.down();
          await page.mouse.move(sp2.x, sp2.y, { steps: 6 });
          await page.mouse.up();
          await waitRaf(page);

          await openCmd('PLOT');
          // Start on Model, switch to Selection + 1:10 -> dimCheck must flag tooLarge (12.5 mm > 8 mm)
          await page.getByTestId('plot-area-selection').click();
          await page.getByTestId('plot-scale-preset-10').click();
          await waitRaf(page);
          const dimChip = page.getByTestId('plot-dim-legibility');
          await dimChip.waitFor({ state: 'visible', timeout: 4000 });
          assert.equal(await dimChip.getAttribute('data-dim-status'), 'tooLarge', 'Expected tooLarge dim warning at 1:10 for 1:50 dim');

          // Switch to Layout 1 (1:50 viewport) -> dimCheck clears because 1:50 is 2.5 mm!
          await page.getByTestId('plot-source-layout-1').click();
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-source-layout-1').getAttribute('aria-checked'), 'true');
          assert.equal(await dimChip.count(), 0, 'Dim warning should clear on 1:50 Layout 1');

          // Ctrl+Z undoes source switch back to Model (with Selection + 1:10 and tooLarge warning!)
          await page.evaluate(() => document.activeElement?.blur());
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-source-model').getAttribute('aria-checked'), 'true', 'Ctrl+Z did not restore Model source');
          assert.equal(await page.getByTestId('plot-area-selection').getAttribute('aria-checked'), 'true', 'Ctrl+Z lost Selection area');
          assert.equal(await dimChip.count(), 1, 'Ctrl+Z did not restore 1:10 dim check');

          // Ctrl+Y redoes switch back to Layout 1
          await page.keyboard.press('Control+y');
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-source-layout-1').getAttribute('aria-checked'), 'true', 'Ctrl+Y did not redo Layout 1 switch');

          // Undo back to Model, undo 1:10, undo Selection, and press Ctrl+Z past boundary -> circle must stay intact!
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press('Control+z');
            await waitRaf(page);
          }
          const afterUndoDepth = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
          const afterUndoCircles = (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle').length;
          assert.equal(afterUndoCircles, beforeCircles, 'Ctrl+Z inside Plot removed earlier drawing circle');
          assert.equal(afterUndoDepth, beforeUndoDepth, 'Ctrl+Z inside Plot modified drawing undo stack');

          // Pick a window on canvas -> returning to Plot allows Ctrl+Z to undo Window back to prior area without touching circle!
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          const wp1 = await worldToPagePoint(page, 900, 600);
          const wp2 = await worldToPagePoint(page, 4100, 3100);
          await page.mouse.click(wp1.x, wp1.y);
          await waitRaf(page);
          await page.mouse.click(wp2.x, wp2.y);
          await page.getByTestId('plot-area-window-size').waitFor({ state: 'visible', timeout: 5000 });
          await page.evaluate(() => document.activeElement?.blur());
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-area-pick-window').getAttribute('aria-checked'), 'false', 'Ctrl+Z did not undo picked Window');
          await page.keyboard.press('Control+y');
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-area-pick-window').getAttribute('aria-checked'), 'true', 'Ctrl+Y did not redo picked Window');
          await page.keyboard.press('Escape');
          await waitRaf(page);

          const finalCircles = (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle').length;
          assert.equal(finalCircles, beforeCircles, 'Earlier circle lost after Plot window undo/redo');
          return 'Plot Undo/Redo restored Model/Layout/Selection/Window without touching earlier circle; dim check followed chosen area & scale';
        },
      );

      await recordStep(
        '6) Combined flow: Model area -> sheet switch -> sheet cleanup -> Publish 1 & 2 sheets (Beslag_Forside / Beslag) -> Undo + dimlfac block number in PDF',
        'Open Beslag › Plot Model Selection -> Forside PDF › Cleanup from Forside › Publish 1 & 2 sheets › Undo',
        'Model + Sheet + Cleanup + Publish + PDF facit',
        async () => {
          const combo = structuredClone(fixture);
          combo.document.name = 'Beslag';
          combo.document.activeSpace = 'model';
          // Add one exact duplicate line in Model Space so Clean & prepare has 1 real issue to remove & undo
          combo.document.entities.push({
            ...baseProps,
            id: 'dup-hall-1',
            color: '#cc0000',
            type: 'line',
            p1: { x: 0, y: 0 },
            p2: { x: 12000, y: 0 },
          });
          // Paper-space block with negative DIMLFAC (-2) over a 40 mm span -> shows 80.00 on the sheet & in PDF
          combo.document.blocks = {
            ...(combo.document.blocks || {}),
            PaperDimBlk: {
              name: 'PaperDimBlk',
              basePoint: { x: 0, y: 0 },
              entities: [
                {
                  ...baseProps,
                  id: 'pdim-1',
                  type: 'dimension',
                  dimType: 'linear',
                  blockPaperSpace: true,
                  linearDir: 'horizontal',
                  p1: { x: 10, y: 30 },
                  p2: { x: 50, y: 30 },
                  textPos: { x: 30, y: 42 },
                  styleOverrides: { linearFactor: -2, precision: 2 },
                },
              ],
            },
          };
          combo.document.layouts = [
            {
              ...fixture.document.layouts[0],
              id: 'layout-1',
              name: 'Forside',
              paperEntities: [
                {
                  ...baseProps,
                  id: 'ins-pdim',
                  type: 'insert',
                  blockName: 'PaperDimBlk',
                  position: { x: 120, y: 20 },
                  scaleX: 1,
                  scaleY: 1,
                  rotation: 0,
                },
              ],
            },
            {
              ...fixture.document.layouts[0],
              id: 'layout-2',
              name: 'Detalje',
              paperSize: 'A4',
              orientation: 'landscape',
              viewports: [
                {
                  id: 'vp-20',
                  x: 15,
                  y: 20,
                  width: 267,
                  height: 170,
                  scale: 20,
                  camera: { x: 2500, y: 2000, zoom: 1 },
                  frozenLayers: [],
                  locked: false,
                },
              ],
            },
          ];
          await page.getByTestId('file-open-input').setInputFiles({
            name: 'Beslag.f2d',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(combo)),
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Beslag', null, { timeout: 8000 });
          await waitRaf(page);
          const countBeforeCleanup = (await getActiveDoc(page)).entities.length;
          const undoBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);

          // 1) From Model: select bathroom, open Plot, pick Selection 1:20, switch to Forside -> download PDF & verify 240 mm + (80.00)
          const sp1 = await worldToPagePoint(page, 800, 3200);
          const sp2 = await worldToPagePoint(page, 4200, 800);
          await page.mouse.move(sp1.x, sp1.y);
          await page.mouse.down();
          await page.mouse.move(sp2.x, sp2.y, { steps: 6 });
          await page.mouse.up();
          await waitRaf(page);
          await openCmd('PLOT');
          await page.getByTestId('plot-area-selection').click();
          await page.getByTestId('plot-scale-preset-20').click();
          await page.getByTestId('plot-source-layout-1').click();
          await waitRaf(page);
          const sheetPdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const redHall = pdfStrokesMm(sheetPdf.text).filter((s) => s.color === '#cc0000');
          const rxs = redHall.flatMap((s) => s.pts.map((p) => p.x));
          assert.ok(Math.abs((Math.max(...rxs) - Math.min(...rxs)) - 240) < 0.4, 'Forside 1:50 hall wall not 240 mm');
          assert.ok(sheetPdf.text.includes('(80.00)'), 'Negative-DIMLFAC block dimension (80.00) missing in Forside PLOT PDF');
          assert.equal(await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth), undoBefore, 'Download should not mutate undo depth');

          // 2) Switch to Forside sheet tab and run Clean & prepare from the sheet
          await page.getByTestId('space-tab-Forside').click();
          await waitRaf(page);
          assert.equal((await getActiveDoc(page)).activeSpace, 'layout-1');
          await clickRibbonTab(page, 'Tools');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PREEXPORTAUDIT"]').first().click();
          const preflight = page.locator('[data-tool-panel="preflight"]');
          await preflight.waitFor({ state: 'visible', timeout: 5000 });
          await preflight.getByRole('button', { name: /Clean & prepare/ }).click();
          await preflight.getByRole('button', { name: 'Apply cleanup' }).click();
          await waitRaf(page);
          const afterClean = await getActiveDoc(page);
          assert.equal(afterClean.activeSpace, 'layout-1', 'Cleanup from sheet must keep Forside open');
          assert.equal(afterClean.entities.length, countBeforeCleanup - 1, 'Cleanup should remove 1 duplicate line in Model');
          await preflight.locator('.tool-dock-close').click();
          await waitRaf(page);

          // 3) Publish PDF from Forside: 1 sheet -> Beslag_Forside.pdf (with 80.00 + 240 mm), 2 sheets -> Beslag.pdf (2 pages)
          await openCmd('PUBLISH');
          const pub = page.getByTestId('sheets-publish');
          await pub.waitFor({ state: 'visible', timeout: 5000 });
          assert.equal(await page.getByTestId('sheets-publish-name').inputValue(), 'Beslag');
          const twoPdf = await downloadPdf(() => page.getByTestId('sheets-publish-btn').click());
          assert.equal(twoPdf.name, 'Beslag.pdf');
          assert.match(twoPdf.text, /\/Count 2\b/, '2-sheet Publish PDF must have 2 pages');
          assert.ok(twoPdf.text.includes('(80.00)'), 'Negative-DIMLFAC block dimension (80.00) missing in 2-sheet Publish PDF');

          // Uncheck Detalje so only Forside is published -> automatic filename Beslag_Forside.pdf
          await pub.locator('label', { hasText: 'Detalje' }).locator('input[type="checkbox"]').uncheck();
          await waitRaf(page);
          assert.equal(await page.getByTestId('sheets-publish-name').inputValue(), 'Beslag_Forside');
          const onePdf = await downloadPdf(() => page.getByTestId('sheets-publish-btn').click());
          assert.equal(onePdf.name, 'Beslag_Forside.pdf');
          assert.ok(onePdf.text.includes('(80.00)'), 'Negative-DIMLFAC block dimension (80.00) missing in Beslag_Forside.pdf');
          const oneRed = pdfStrokesMm(onePdf.text).filter((s) => s.color === '#cc0000');
          const oneXs = oneRed.flatMap((s) => s.pts.map((p) => p.x));
          assert.ok(Math.abs((Math.max(...oneXs) - Math.min(...oneXs)) - 240) < 0.4, 'Beslag_Forside.pdf 1:50 hall wall not 240 mm');
          await page.keyboard.press('Escape');
          await waitRaf(page);

          // 4) Undo restores the duplicate line cleanly while staying on Forside
          await page.evaluate(() => document.activeElement?.blur());
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert.equal((await getActiveDoc(page)).entities.length, countBeforeCleanup, 'Undo did not restore cleaned duplicate line');
          assert.deepEqual(guards.telemetry.pageErrors, []);
          assert.deepEqual(guards.telemetry.consoleErrors, []);
          return 'Combined Model->Forside PDF, sheet cleanup, Publish 1 & 2 sheets (Beslag_Forside.pdf / Beslag.pdf), Undo, and (80.00) block dim verified';
        },
      );
    } finally {
      await context.close();
    }
  },
};
