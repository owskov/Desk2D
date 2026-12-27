import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-fyld-visning-01: real-mouse L3 check that the Plot PDF dialog's Live Page Preview pixels
// match the exported vector PDF's fill colours and opacity (SOLID, Gradient, transparent fill,
// Block fill, Xref fill, colour & monochrome), while Model Space keeps its soft working fills.

function parsePdfFills(text) {
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  // The six samples do not overlap. Composite each PDF fill over the white page.
  const alphaByObject = new Map([...text.matchAll(/(\d+)\s+0\s+obj\s*<<[^>]*\/Type\s*\/ExtGState[^>]*\/ca\s+([\d.]+)/g)]
    .map((m) => [m[1], Number(m[2])]));
  const alphaByName = new Map([...text.matchAll(/\/(GS\d+)\s+(\d+)\s+0\s+R/g)]
    .map((m) => [m[1], alphaByObject.get(m[2])]));
  const fills = [];
  for (const stream of streams) {
    if (!/\bf\*?\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fillRgb = [0, 0, 0];
    let alpha = 1;
    let name = '';
    const stack = [];
    let nums = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { nums.push(Number(t)); continue; }
      if (t.startsWith('/')) { name = t.slice(1); continue; }
      if (t.startsWith('(') && t.endsWith(')')) continue;
      switch (t) {
        case 'gs': alpha = alphaByName.get(name) ?? alpha; break;
        case 'q': stack.push({ fillRgb, alpha }); break;
        case 'Q': { const p = stack.pop(); if (p) ({ fillRgb, alpha } = p); break; }
        case 'rg': if (nums.length >= 3) fillRgb = nums.slice(-3); break;
        case 'g': if (nums.length >= 1) fillRgb = [nums[nums.length - 1], nums[nums.length - 1], nums[nums.length - 1]]; break;
        case 'f': case 'f*':
          fills.push(fillRgb.map((v) => Math.round((alpha * v + 1 - alpha) * 255)));
          break;
      }
      nums = [];
    }
  }
  return fills;
}

const nearRgb = (a, b, tol = 6) =>
  Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

const rectLoop = (x, y, w, h) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
];

export default {
  id: 'pdf_fill_preview_parity',
  title: 'Plot PDF Live Preview pixels match the exported vector PDF for SOLID, Gradient, transparent, block and Xref fills',
  commands: ['PLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);

    const downloadPdf = async () => {
      const [dl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        page.getByRole('button', { name: /Download Vector PDF/i }).click(),
      ]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };

    const openPlotViaRibbon = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };

    const samplePreviewBoxes = () =>
      page.evaluate(() => {
        const modal = document.querySelector('.modal-card, .plot-modal-split');
        const canvas = modal?.querySelector('canvas');
        if (!canvas) return null;
        const c2d = canvas.getContext('2d');
        const { width, height } = canvas;
        const data = c2d.getImageData(0, 0, width, height).data;
        let minX = width, minY = height, maxX = 0, maxY = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            if (data[i] > 248 && data[i + 1] > 248 && data[i + 2] > 248) {
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
        }
        const pxPerMm = (maxX - minX) / 297;
        const paperCx = (minX + maxX) / 2;
        const paperCy = (minY + maxY) / 2;
        // Drawing bbox is [0..210] × [0..85] -> center (105, 42.5)
        const sample = (wx, wy) => {
          const px = Math.round(paperCx + (wx - 105) * pxPerMm);
          const py = Math.round(paperCy - (wy - 42.5) * pxPerMm);
          const i = (Math.max(0, Math.min(height - 1, py)) * width + Math.max(0, Math.min(width - 1, px))) * 4;
          return [data[i], data[i + 1], data[i + 2]];
        };
        return {
          color7: sample(22.5, 67.5),
          yellow: sample(77.5, 67.5),
          transGreen: sample(132.5, 67.5),
          gradientCenter: sample(187.5, 67.5),
          gradientLeft: sample(172, 67.5),
          blockBlue: sample(22.5, 17.5),
          xrefOrange: sample(77.5, 17.5),
        };
      });

    try {
      await ctx.startBlankViaRibbon(page);

      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      fixture.document.name = 'FillPreviewParity';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.layers.push(
        { name: 'YELLOW', color: '#facc15', colorTrueColor: true, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'GREEN_TR', color: '#22c55e', colorTrueColor: true, transparency: 0.6, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'BLUE', color: '#2563eb', colorTrueColor: true, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      );
      fixture.document.layouts = [{
        id: 'L1', name: 'A4 Sheet', paperSize: 'A4', orientation: 'landscape', scale: 1,
        monochrome: false, autoDarkenLightColors: true, showTitleBlock: false,
        title: 'FILLPREVIEWPARITY', author: '', drawingNumber: '', revision: '',
      }];
      fixture.document.blocks = {
        BLK_FILL: {
          name: 'BLK_FILL',
          basePoint: { x: 0, y: 0 },
          entities: [
            { ...base, id: 'bh', type: 'hatch', layer: 'BLUE', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 45, 35)] },
          ],
        },
      };
      fixture.document.entities = [
        { ...base, id: 'h-c7', type: 'hatch', layer: '0', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 50, 45, 35)] },
        { ...base, id: 'h-yel', type: 'hatch', layer: 'YELLOW', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(55, 50, 45, 35)] },
        { ...base, id: 'h-tr', type: 'hatch', layer: 'GREEN_TR', pattern: 'SOLID', angle: 0, scale: 1, solidOpacity: 0.3, transparency: 0.5, loops: [rectLoop(110, 50, 45, 35)] },
        { ...base, id: 'g-1', type: 'gradient', layer: '0', gradientStyle: 'linear', color1: '#ef4444', color2: '#3b82f6', opacity: 0.55, angle: 0, loops: [rectLoop(165, 50, 45, 35)] },
        { ...base, id: 'ins-1', type: 'insert', layer: '0', blockName: 'BLK_FILL', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        {
          ...base, id: 'xr-1', type: 'xref', layer: '0', name: 'XR_FILL', fileName: 'xr.dxf',
          position: { x: 55, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.5, loaded: true,
          layers: [{ name: 'XR_L', color: '#f97316', colorTrueColor: true, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true }],
          entities: [{ ...base, id: 'xh', type: 'hatch', layer: 'XR_L', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 45, 35)] }],
        },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'FillPreviewParity.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'FillPreviewParity');
      await ctx.submitCli(page, 'ZE');
      await waitRaf(page);

      await recordStep('Model Space canvas keeps soft translucent SOLID fill while editing', 'Model Space canvas', 'Pixel check', async () => {
        const pt = await ctx.worldToPagePoint(page, 77.5, 67.5);
        const px = await page.evaluate(({ x, y }) => {
          const c = document.querySelector('[data-testid="cad-scene-canvas"]');
          const r = c.getBoundingClientRect();
          const d = c.getContext('2d').getImageData(Math.round((x - r.left) * c.width / r.width), Math.round((y - r.top) * c.height / r.height), 1, 1).data;
          return [d[0], d[1], d[2]];
        }, pt);
        // Yellow (#facc15 = 250,204,21) at ~0.3 alpha on dark canvas must NOT be opaque bright yellow (R < 150)
        assert.ok(px[0] < 160 && px[1] < 140, `Expected soft translucent yellow on dark Model canvas, got rgb(${px.join(',')})`);
        return `Model Space yellow SOLID pixel: rgb(${px.join(',')}) (soft translucent)`;
      });

      await recordStep('Colour PDF Live Preview pixels match the downloaded Vector PDF for all 6 fill types', 'Output › Plot PDF › Download Vector PDF', 'Canvas pixels === PDF RGB', async () => {
        await openPlotViaRibbon();
        const px = await samplePreviewBoxes();
        assert.ok(px, 'Plot preview canvas must be rendered');
        const pdf = await downloadPdf();
        const pdfFills = parsePdfFills(pdf.text);
        const expected = [
          ['color7', px.color7, [17, 24, 39]],
          ['yellow', px.yellow, [250, 204, 21]],
          ['transGreen', px.transGreen, [145, 226, 175]],
          ['gradientCenter', px.gradientCenter, [149, 99, 157]],
          ['gradientLeft', px.gradientLeft, [149, 99, 157]],
          ['blockBlue', px.blockBlue, [37, 99, 235]],
          ['xrefOrange', px.xrefOrange, [249, 115, 22]],
        ];
        for (const [name, actual, want] of expected) {
          assert.ok(pdfFills.some((f) => nearRgb(f, want, 4)), `PDF missing expected ${name} fill rgb(${want.join(',')}); got ${JSON.stringify(pdfFills)}`);
          assert.ok(nearRgb(actual, want, 6), `Preview ${name} pixel rgb(${actual.join(',')}) must match PDF rgb(${want.join(',')})`);
        }
        return `All 6 fills matched PDF within ±6 RGB (Color 7=${px.color7.join(',')}, Xref=${px.xrefOrange.join(',')})`;
      });

      await recordStep('Monochrome PDF Live Preview pixels match the downloaded Monochrome PDF', 'Output › Plot PDF › Monochrome › Download Vector PDF', 'Canvas pixels === PDF RGB', async () => {
        await openPlotViaRibbon();
        await page.getByLabel(/Monochrome/i).check();
        await waitRaf(page);
        const px = await samplePreviewBoxes();
        assert.ok(px, 'Monochrome plot preview canvas must be rendered');
        const pdf = await downloadPdf();
        const pdfFills = parsePdfFills(pdf.text);
        // Color 7 fill must be pure black [0,0,0]; non-Color-7 fills must be luminance grayscale matching PDF
        assert.ok(nearRgb(px.color7, [0, 0, 0], 4), `Monochrome Color 7 preview must be black, got rgb(${px.color7.join(',')})`);
        assert.ok(pdfFills.some((f) => nearRgb(f, [0, 0, 0], 3)), 'Monochrome PDF must contain pure black Color 7 fill');
        for (const [name, actual] of [['yellow', px.yellow], ['transGreen', px.transGreen], ['blockBlue', px.blockBlue], ['xrefOrange', px.xrefOrange], ['gradientCenter', px.gradientCenter]]) {
          assert.ok(Math.abs(actual[0] - actual[1]) <= 3 && Math.abs(actual[1] - actual[2]) <= 3, `Monochrome ${name} must be neutral gray, got rgb(${actual.join(',')})`);
          assert.ok(pdfFills.some((f) => nearRgb(f, actual, 6)), `Monochrome preview ${name} rgb(${actual.join(',')}) must match a PDF fill in ${JSON.stringify(pdfFills)}`);
        }
        return `Monochrome preview pixels matched PDF (Color 7=${px.color7.join(',')}, Yellow gray=${px.yellow[0]}, Xref gray=${px.xrefOrange[0]})`;
      });

      await recordStep('HATCH -> P -> solid on CLI creates built-in SOLID fill (and rejects unknown pattern name)', 'CLI HATCH -> P -> NOPE / solid -> click inside box', 'Built-in SOLID created without customPatternName', async () => {
        // Add a closed empty box to hatch via CLI
        await ctx.submitCli(page, 'RECTANG');
        await ctx.submitCli(page, '165,0');
        await ctx.submitCli(page, '210,35');
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);

        await ctx.submitCli(page, 'HATCH');
        await ctx.submitCli(page, 'P');
        await ctx.submitCli(page, 'NOPE_PATTERN');
        await waitRaf(page);
        const histAfterUnknown = await page.locator('.cli-history').innerText();
        assert.ok(/NOPE_PATTERN/i.test(histAfterUnknown) && /SOLID/i.test(histAfterUnknown), `Expected unknown pattern message listing SOLID, got: ${histAfterUnknown}`);

        await ctx.submitCli(page, 'solid');
        await waitRaf(page);
        const pt = await ctx.worldToPagePoint(page, 187.5, 17.5);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        const docAfter = await ctx.getActiveDoc(page);
        const created = docAfter.entities.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID' && !e.customPatternName);
        assert.ok(created.length >= 4, `Expected new built-in SOLID hatch without customPatternName, found ${created.length}`);
        return `Rejected NOPE_PATTERN cleanly; HATCH -> P -> solid created built-in SOLID hatch`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in pdf_fill_preview_parity');
    } finally {
      await context.close();
    }
  },
};
