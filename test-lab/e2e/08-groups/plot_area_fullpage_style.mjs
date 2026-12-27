import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-udsnit-01: real-mouse L3 verification for:
// A) Plot area (Whole drawing, Selection with blocks & dimensions, mouse-drawn Window with Esc cancelling only the pick)
//    and layout viewport scale clarity;
// B) Full page (0 mm margin) & 1-click SheetFit fix for 1:1 customer frames;
// C) Preview CTB/Grayscale indicator, PLOTSTYLE layer picker label, and TILEDPLOT single scale + footer clearance.

const PT_PER_MM = 72 / 25.4;

function pdfClipRectsMm(raw) {
  return [...raw.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re W n/g)].map((m) => ({
    x: Number(m[1]) / PT_PER_MM,
    y: Number(m[2]) / PT_PER_MM,
    w: Number(m[3]) / PT_PER_MM,
    h: Number(m[4]) / PT_PER_MM,
  }));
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
  let lwPt = 1;
  const P = (x, y) => ({
    x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT_PER_MM,
    y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT_PER_MM,
  });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: stroke, lw: lwPt }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.s; lwPt = s.lw; } break; }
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
      case 'w': lwPt = num[num.length - 1] ?? lwPt; break;
      case 'm': path.push({ rect: false, pts: [P(num[num.length - 2], num[num.length - 1])] }); break;
      case 'l': case 'c': path[path.length - 1]?.pts.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 're': { const [x, y, w, h] = num.slice(-4); path.push({ rect: true, pts: [P(x, y), P(x + w, y + h)] }); break; }
      case 'S': case 's': case 'B':
        out.push(...path.filter((p) => p.pts.length > 1).map((p) => ({ ...p, color: hexOf(stroke), widthMm: lwPt / PT_PER_MM })));
        path = [];
        break;
      case 'n': case 'f': case 'f*': path = []; break;
    }
    num = [];
  }
  return out;
}

export default {
  id: 'plot_area_fullpage_style',
  title: 'Plot area (Selection & mouse Window + Esc), Full page 0 mm 1:1, Viewport scales, CTB/Grayscale preview, PLOTSTYLE layer label & TILEDPLOT fixes',
  commands: ['PLOT', 'PLOTSTYLE', 'TILEDPLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(8000);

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

    const loadF2d = async (name, mutate) => {
      await ctx.startBlankViaRibbon(page);
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = name;
      fixture.document.settings.units = 'mm';
      mutate(fixture.document);
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`,
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name, { timeout: 8000 });
      await waitRaf(page);
    };

    const baseProps = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };

    try {
      await recordStep(
        'Commit A: Selection (with block & dim), mouse-drawn Window + Esc keeping choices, and viewport scale readout',
        'Select Part A › Plot › Selection 1:1 › Pick window + Esc › Pick window around Part B › Viewport sheet',
        'Canvas → Plot dialog → Canvas → Plot dialog → PDF',
        async () => {
          await loadF2d('TwoPartsArea', (doc) => {
            doc.blocks.BOSS = {
              name: 'BOSS',
              basePoint: { x: 0, y: 0 },
              entities: [
                { ...baseProps, id: 'bc1', color: '#0000cc', type: 'circle', center: { x: 0, y: 0 }, radius: 10 },
              ],
            };
            // Part A (blue #0000cc) at (0,0)-(100,60) + block + dimension
            // Part B (red #cc0000) at (300,0)-(400,60)
            doc.entities = [
              { ...baseProps, id: 'a1', color: '#0000cc', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
              { ...baseProps, id: 'a2', color: '#0000cc', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
              { ...baseProps, id: 'a3', color: '#0000cc', type: 'line', p1: { x: 100, y: 60 }, p2: { x: 0, y: 60 } },
              { ...baseProps, id: 'a4', color: '#0000cc', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } },
              { ...baseProps, id: 'ab', color: '#0000cc', type: 'insert', blockName: 'BOSS', position: { x: 50, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0 },
              { ...baseProps, id: 'ad', color: '#0000cc', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } },
              { ...baseProps, id: 'b1', color: '#cc0000', type: 'line', p1: { x: 300, y: 0 }, p2: { x: 400, y: 0 } },
              { ...baseProps, id: 'b2', color: '#cc0000', type: 'line', p1: { x: 400, y: 0 }, p2: { x: 400, y: 60 } },
              { ...baseProps, id: 'b3', color: '#cc0000', type: 'line', p1: { x: 400, y: 60 }, p2: { x: 300, y: 60 } },
              { ...baseProps, id: 'b4', color: '#cc0000', type: 'line', p1: { x: 300, y: 60 }, p2: { x: 300, y: 0 } },
            ];
            doc.camera = { x: 200, y: 20, zoom: 1.5 };
          });

          // Real mouse window-select around Part A (-20, 80) -> (120, -30)
          const sel1 = await worldToPagePoint(page, -20, 80);
          const sel2 = await worldToPagePoint(page, 120, -30);
          await page.mouse.move(sel1.x, sel1.y);
          await page.mouse.down();
          await page.mouse.move(sel2.x, sel2.y, { steps: 6 });
          await page.mouse.up();
          await waitRaf(page);

          await openCmd('PLOT');
          const selBtn = page.getByTestId('plot-area-selection');
          await selBtn.waitFor({ state: 'visible', timeout: 4000 });
          await selBtn.click();
          const scaleBox = page.getByRole('textbox', { name: /Plot Scale/ });
          await scaleBox.fill('1:1');
          await page.getByTestId('plot-title-block').uncheck();
          const selPdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const selStrokes = pdfStrokesMm(selPdf.text);
          assert.equal(selStrokes.filter((s) => s.color === '#cc0000').length, 0, 'Selection PDF included unselected Part B');
          const blueSel = selStrokes.filter((s) => s.color === '#0000cc');
          assert.ok(blueSel.length >= 4, 'Selection PDF missing Part A geometry');
          assert.ok(selPdf.text.includes('(100'), 'Selection PDF missing selected dimension text');

          // Reopen Plot, set A4 portrait 1:1, start Pick window, then press Esc -> returns to Plot with A4/portrait/1:1 kept!
          await openCmd('PLOT');
          await page.getByTestId('plot-area-extents').click();
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
          await page.getByRole('combobox', { name: /Orientation/ }).selectOption('portrait');
          await page.getByRole('textbox', { name: /Plot Scale/ }).fill('1:1');
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-area-pick-window').count(), 0, 'Plot modal did not close for window pick');
          await page.keyboard.press('Escape');
          await page.getByTestId('plot-area-pick-window').waitFor({ state: 'visible', timeout: 4000 });
          assert.equal(await page.getByRole('combobox', { name: /Paper Size/ }).inputValue(), 'A4', 'Esc lost paper size');
          assert.equal(await page.getByRole('combobox', { name: /Orientation/ }).inputValue(), 'portrait', 'Esc lost orientation');
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).inputValue(), '1:1', 'Esc lost scale');

          // Now pick real mouse window around Part B (280, 80) -> (420, -20)
          await page.getByTestId('plot-area-pick-window').click();
          await waitRaf(page);
          const w1 = await worldToPagePoint(page, 280, 80);
          const w2 = await worldToPagePoint(page, 420, -20);
          await page.mouse.click(w1.x, w1.y);
          await waitRaf(page);
          await page.mouse.move(w2.x, w2.y, { steps: 4 });
          await page.mouse.click(w2.x, w2.y);
          await page.getByTestId('plot-area-window-size').waitFor({ state: 'visible', timeout: 4000 });
          assert.equal(await page.getByRole('combobox', { name: /Paper Size/ }).inputValue(), 'A4', 'Window pick lost paper size');
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).inputValue(), '1:1', 'Window pick lost scale');

          const winPdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const winStrokes = pdfStrokesMm(winPdf.text);
          assert.equal(winStrokes.filter((s) => s.color === '#0000cc').length, 0, 'Window PDF included Part A outside window');
          const redWin = winStrokes.filter((s) => s.color === '#cc0000');
          assert.equal(redWin.length, 4, 'Window PDF missing Part B lines');
          const rxs = redWin.flatMap((s) => s.pts.map((p) => p.x));
          const rys = redWin.flatMap((s) => s.pts.map((p) => p.y));
          assert.ok(Math.abs((Math.max(...rxs) - Math.min(...rxs)) - 100) < 0.3, 'Part B width not 100 mm at 1:1');
          assert.ok(Math.abs((Math.max(...rys) - Math.min(...rys)) - 60) < 0.3, 'Part B height not 60 mm at 1:1');

          // Viewport sheet: Plot modal shows 1:20, 1:50 instead of 0 / Fit
          await loadF2d('ViewportSheet', (doc) => {
            doc.entities = [{ ...baseProps, id: 'l1', color: '#0000cc', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } }];
            doc.layouts = [
              {
                id: 'vp-sheet',
                name: 'Sheet 1',
                paperSize: 'A3',
                orientation: 'landscape',
                scale: 0,
                monochrome: false,
                showTitleBlock: false,
                title: 'VP Sheet',
                author: '',
                drawingNumber: '',
                revision: '',
                viewports: [
                  { id: 'v1', x: 20, y: 30, width: 160, height: 120, scale: 20, camera: { x: 500, y: 0, zoom: 1 }, frozenLayers: [], locked: false },
                  { id: 'v2', x: 200, y: 30, width: 160, height: 120, scale: 50, camera: { x: 500, y: 0, zoom: 1 }, frozenLayers: [], locked: false },
                ],
              },
            ];
            doc.activeSpace = 'vp-sheet';
          });
          await openCmd('PLOT');
          const vpScales = await page.getByTestId('plot-viewport-scales').innerText();
          assert.match(vpScales, /1:20, 1:50/, `Expected viewport scales 1:20, 1:50, got: ${vpScales}`);
          const vpMeta = await page.getByTestId('plot-preview-meta').innerText();
          assert.match(vpMeta, /1:20, 1:50/, `Preview meta should show viewport scales, got: ${vpMeta}`);
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).count(), 0, 'Misleading Plot Scale input still shown on viewport sheet');
          await page.keyboard.press('Escape');
          return 'Selection (with block+dim), Esc-safe Window pick (100×60 mm at 1:1), and viewport scale readout (1:20, 1:50) verified';
        },
      );

      await recordStep(
        'Commit B: Full page (0 mm margin) 1-click SheetFit fix on A3 400×277 mm customer frame at 1:1',
        'Open 400×277 frame › Plot A3 1:1 › Click Full page (0 mm margin) › Download PDF',
        'Dialog → 1-click fix → PDF',
        async () => {
          await loadF2d('CustomerA3Frame', (doc) => {
            doc.entities = [
              { ...baseProps, id: 'f1', color: '#0055aa', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 400, y: 0 } },
              { ...baseProps, id: 'f2', color: '#0055aa', type: 'line', p1: { x: 400, y: 0 }, p2: { x: 400, y: 277 } },
              { ...baseProps, id: 'f3', color: '#0055aa', type: 'line', p1: { x: 400, y: 277 }, p2: { x: 0, y: 277 } },
              { ...baseProps, id: 'f4', color: '#0055aa', type: 'line', p1: { x: 0, y: 277 }, p2: { x: 0, y: 0 } },
            ];
          });
          await openCmd('PLOT');
          // nybegynder-emne-01: the dialog suggests the smallest A sheet (A4 at 1:2 here); the customer's A3 frame is chosen.
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A3');
          await page.getByTestId('plot-title-block').uncheck();
          await page.getByRole('textbox', { name: /Plot Scale/ }).fill('1:1');
          const fitFix = page.getByTestId('plot-fit-full-page');
          await fitFix.waitFor({ state: 'visible', timeout: 4000 });
          // Regression guard (User Test R1 Bug 1): warning fix buttons must never clip wrapped text
          const fixOverflow = await page.locator('.plot-sheet-fit-fixes .mini-btn').evaluateAll((btns) =>
            btns.map((b) => ({ text: b.textContent?.trim(), overflowY: b.scrollHeight - b.clientHeight, overflowX: b.scrollWidth - b.clientWidth })),
          );
          for (const b of fixOverflow) {
            assert.ok(b.overflowY <= 2 && b.overflowX <= 2, `Warning button "${b.text}" clipped: overflowY=${b.overflowY}, overflowX=${b.overflowX}`);
          }
          await fitFix.click();
          await waitRaf(page);
          assert.equal(await page.getByTestId('plot-sheet-fit').count(), 0, 'Sheet fit warning stayed after clicking Full page');
          assert.equal(await page.getByTestId('plot-page-margin').inputValue(), 'full', 'Margins select did not switch to full');

          const pdf = await downloadPdf(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          const clips = pdfClipRectsMm(pdf.text);
          assert.ok(Math.abs(clips[0].w - 420) < 0.2 && Math.abs(clips[0].h - 297) < 0.2, `Full page clip is ${clips[0].w.toFixed(1)}×${clips[0].h.toFixed(1)} mm, not 420×297 mm`);
          const strokes = pdfStrokesMm(pdf.text);
          assert.equal(strokes.filter((s) => s.rect && s.color === '#1f242e').length, 0, 'Desk2D outer 10 mm border should be absent in Full page mode');
          const frame = strokes.filter((s) => s.color === '#0055aa');
          const xs = frame.flatMap((s) => s.pts.map((p) => p.x));
          const ys = frame.flatMap((s) => s.pts.map((p) => p.y));
          assert.ok(Math.abs((Math.max(...xs) - Math.min(...xs)) - 400) < 0.2, 'Customer frame width not 400 mm');
          assert.ok(Math.abs((Math.max(...ys) - Math.min(...ys)) - 277) < 0.2, 'Customer frame height not 277 mm');
          return 'A3 400×277 mm frame fits unclipped at 1:1 (420×297 mm clip, 0 Desk2D outer borders)';
        },
      );

      await recordStep(
        'Commit C: PLOTSTYLE layer dropdown label, Preview CTB/Grayscale indicator, and TILEDPLOT single scale + clean footer',
        'PLOTSTYLE › verify Pick from layer… & add CTB › Plot › verify CTB + Grayscale › Tiled Print › Download',
        'PLOTSTYLE → Plot → Tiled PDF',
        async () => {
          await loadF2d('WorkshopCTBTiled', (doc) => {
            doc.entities = [
              { ...baseProps, id: 'w1', color: '#ff3b30', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 600, y: 0 } },
              { ...baseProps, id: 'w2', color: '#ff3b30', type: 'line', p1: { x: 600, y: 0 }, p2: { x: 600, y: 290 } },
              { ...baseProps, id: 'w3', color: '#007aff', type: 'line', p1: { x: 600, y: 290 }, p2: { x: 0, y: 290 } },
              { ...baseProps, id: 'w4', color: '#007aff', type: 'line', p1: { x: 0, y: 290 }, p2: { x: 0, y: 0 } },
            ];
            doc.ctbTable = [
              { sourceColor: '#ff3b30', outputColor: '#000000', lineweightMm: 0.7, screening: 100 },
              { sourceColor: '#007aff', outputColor: '#1e40af', lineweightMm: 0.13, screening: 100 },
            ];
          });

          // Verify PLOTSTYLE layer picker is clearly labelled instead of "…"
          await openCmd('PLOTSTYLE');
          const layerSelect = page.locator('select[aria-label*="from layer"]').first();
          await layerSelect.waitFor({ state: 'visible', timeout: 4000 });
          const firstOptionText = await layerSelect.locator('option').first().innerText();
          assert.notEqual(firstOptionText.trim(), '…', 'PLOTSTYLE layer dropdown still shows bare ellipsis "…"');
          assert.match(firstOptionText, /Pick from layer/i, `Unexpected PLOTSTYLE layer picker label: ${firstOptionText}`);
          await page.keyboard.press('Escape');

          // Verify Plot dialog shows CTB (2) and Grayscale works
          await openCmd('PLOT');
          const styleCap = page.getByTestId('plot-preview-style');
          assert.match(await styleCap.innerText(), /CTB \(2\)/, 'Preview caption missing active CTB indicator');
          await page.getByTestId('plot-grayscale').check();
          assert.match(await styleCap.innerText(), /Grayscale · CTB \(2\)/, 'Preview caption missing Grayscale · CTB (2)');

          // Switch to 1:1 Tiled Print on A4 landscape -> ONLY ONE scale field visible (Plot Scale hidden)
          await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
          await page.getByRole('combobox', { name: /Orientation/ }).selectOption('landscape');
          await page.getByRole('checkbox', { name: /1:1 Tiled/ }).check();
          await waitRaf(page);
          assert.equal(await page.getByRole('textbox', { name: /Plot Scale/ }).count(), 0, 'TILEDPLOT still shows competing Plot Scale field');
          const tiledPdf = await downloadPdf(() => page.getByRole('button', { name: /Download Tiled PDF/ }).click());
          assert.ok(tiledPdf.text.includes('\\(3x2, Sheet 1/6\\)'), 'Tiled PDF footer did not use consistent cols×rows (3x2)');
          const fm = /1 0 0 1 ([\d.]+) ([\d.]+) Tm \(Desk2D Tiled Print/.exec(tiledPdf.text);
          assert.ok(fm, 'Tiled PDF missing footer');
          assert.ok(Number(fm[1]) >= (10 + 3.5) * PT_PER_MM + 2, `Footer X=${fm[1]} overlaps bottom-left registration mark`);
          assert.ok(Number(fm[2]) + 6.5 <= (10 - 3.5) * PT_PER_MM, `Footer Y=${fm[2]} overlaps bottom-left registration mark`);

          assert.deepEqual(guards.telemetry.pageErrors, []);
          assert.deepEqual(guards.telemetry.consoleErrors, []);
          return 'PLOTSTYLE layer picker labelled, Preview shows Grayscale · CTB (2), TILEDPLOT has 1 scale field and clean 3x2 footer';
        },
      );
    } finally {
      await context.close();
    }
  },
};
