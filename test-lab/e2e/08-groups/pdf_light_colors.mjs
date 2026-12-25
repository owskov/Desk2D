import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-lyse-farver-01: light strokes & text (cyan dimensions, green room tags, leaders, tables,
// block text & attributes, viewport layer color overrides) darken to >= 4.5:1 against white paper
// when Auto-darken is ON (matching Plot Preview), stay exact screen colors when OFF, and ROOMTAG
// uses the same readable paper text height across large and small rooms at the drawing's scale.

const linearChannel = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const contrastVsWhite = ([r, g, b]) => {
  const y = 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
  return 1.05 / (y + 0.05);
};
const nearRgb = (a, b, tol = 0.025) =>
  Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

function parsePdfPaintOps(text) {
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out = [];
  for (const stream of streams) {
    if (!/\b(?:f\*?|S|s|B\*?|Tj|TJ)\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fillRgb = [0, 0, 0];
    let strokeRgb = [0, 0, 0];
    const stack = [];
    let nums = [];
    let lastStr = '';
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { nums.push(Number(t)); continue; }
      if (t.startsWith('(') && t.endsWith(')')) { lastStr = t.slice(1, -1); continue; }
      switch (t) {
        case 'q': stack.push({ f: [...fillRgb], s: [...strokeRgb] }); break;
        case 'Q': { const p = stack.pop(); if (p) { fillRgb = p.f; strokeRgb = p.s; } break; }
        case 'rg': if (nums.length >= 3) fillRgb = nums.slice(-3); break;
        case 'RG': if (nums.length >= 3) strokeRgb = nums.slice(-3); break;
        case 'f': case 'f*': out.push({ kind: 'fill', rgb: [...fillRgb] }); break;
        case 'S': case 's': out.push({ kind: 'stroke', rgb: [...strokeRgb] }); break;
        case 'Tj': case 'TJ': out.push({ kind: 'text', rgb: [...fillRgb], text: lastStr }); break;
      }
      nums = [];
    }
  }
  return out;
}

export default {
  id: 'pdf_light_colors',
  title: 'Auto-darken keeps cyan dims, green room tags & annotations >= 4.5:1 in PDF + Preview; ROOMTAG keeps uniform paper height',
  commands: ['PLOT', 'ROOMTAG'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, submitCli, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    const clickPlot = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    try {
      await ctx.startBlankViaRibbon(page);

      // Load a 1:50 floor plan with a large room (4200x5600) and a small room (3300x2100), cyan dimension, green table & leader
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      fixture.document.name = 'ReadablePlan';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.dimStyle = {
        ...fixture.document.dimStyle,
        name: 'ARCH-TICK', textHeight: 3.2, arrowSize: 2.0, extOffset: 1.2, extExtend: 1.6,
        precision: 0, scale: 50, tickStyle: 'archtick',
      };
      fixture.document.layouts = [{
        id: 'L1', name: 'Sheet 1', paperSize: 'A3', orientation: 'landscape', scale: 50,
        monochrome: false, autoDarkenLightColors: true, showTitleBlock: false,
        title: 'READABLE PLAN', author: '', drawingNumber: '', revision: '',
      }];
      const rect = (x0, y0, x1, y1) => [
        { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
      ];
      fixture.document.entities = [
        { ...base, id: 'rm-big', type: 'polyline', layer: '0', closed: true, vertices: rect(0, 0, 4200, 5600) },
        { ...base, id: 'rm-small', type: 'polyline', layer: '0', closed: true, vertices: rect(4350, 0, 7650, 2100) },
        {
          ...base, id: 'dim-top', type: 'dimension', layer: 'DIMENSIONS', dimType: 'linear',
          p1: { x: 0, y: 5600 }, p2: { x: 4200, y: 5600 }, textPos: { x: 2100, y: 6300 }, linearDir: 'horizontal',
        },
        {
          ...base, id: 'ldr-1', type: 'leader', layer: 'DIMENSIONS',
          points: [{ x: 4200, y: 3000 }, { x: 4800, y: 3600 }, { x: 5600, y: 3600 }],
          text: 'WALL NOTE', textHeight: 160,
        },
        { ...base, id: 'laser-red', type: 'line', layer: '0', color: '#ff0000', p1: { x: 0, y: -500 }, p2: { x: 2000, y: -500 } },
        { ...base, id: 'laser-mag', type: 'line', layer: '0', color: '#ff00ff', p1: { x: 2200, y: -500 }, p2: { x: 4200, y: -500 } },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'ReadablePlan.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'ReadablePlan');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitRaf(page);

      await recordStep('ROOMTAG uses identical paper height in large (23.52 m²) and small (6.93 m²) rooms', 'Home › Floor Plan › Room Tag', 'Interactive canvas click', async () => {
        await clickRibbonTab(page, 'Home');
        await page.locator('[data-testid="ribbon-group-floor-plan"] [data-ribbon-cmd="ROOMTAG"]').click();
        await waitRaf(page);
        await submitCli(page, 'Living Room');
        const pBig = await worldToPagePoint(page, 2100, 2800);
        await page.mouse.click(pBig.x, pBig.y);
        await waitRaf(page);
        await submitCli(page, 'Hall / Office');
        const pSmall = await worldToPagePoint(page, 6000, 1050);
        await page.mouse.click(pSmall.x, pSmall.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const bigTag = doc.entities.find((e) => e.type === 'text' && e.text === 'Living Room');
        const smallTag = doc.entities.find((e) => e.type === 'text' && e.text === 'Hall / Office');
        assert.ok(bigTag && smallTag, 'Both room tags should exist');
        assert.ok(Math.abs(bigTag.height - 175) < 0.01, `Large room tag expected 175 mm, got ${bigTag.height}`);
        assert.ok(Math.abs(smallTag.height - 175) < 0.01, `Small room tag expected 175 mm, got ${smallTag.height}`);
        return `Both rooms tagged at identical ${bigTag.height} mm (3.5 mm on A3 1:50)`;
      });

      await recordStep('Auto-darken ON: cyan dim, leader & green room tags reach >= 4.5:1 while laser red/magenta stay exact', 'Output › Plot PDF › Download Vector PDF', 'Dialog → PDF stream', async () => {
        await clickPlot();
        const autoDarken = page.getByTestId('plot-auto-darken');
        assert.ok(await autoDarken.isChecked(), 'Auto-darken should be ON');
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const ops = parsePdfPaintOps(pdf.text);
        for (const label of ['4200', 'WALL NOTE', 'Living Room', 'Hall / Office']) {
          const hit = ops.find((o) => o.kind === 'text' && (o.text ?? '').includes(label));
          assert.ok(hit, `PDF text "${label}" missing`);
          const cr = contrastVsWhite(hit.rgb);
          assert.ok(cr >= 4.5, `PDF text "${label}" contrast ${cr.toFixed(2)} < 4.5 (${JSON.stringify(hit.rgb)})`);
        }
        assert.ok(ops.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, [1, 0, 0], 0.004)), 'Pure laser red #ff0000 must stay exact');
        assert.ok(ops.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, [1, 0, 1], 0.004)), 'Pure laser magenta #ff00ff must stay exact');
        return `${pdf.name}: dims, leader & room tags >= 4.5:1; #ff0000 & #ff00ff exact`;
      });

      await recordStep('Auto-darken OFF: cyan dim & green room tags keep exact screen colors', 'Output › Plot PDF › Uncheck Auto-darken › Download Vector PDF', 'Dialog → PDF stream', async () => {
        await clickPlot();
        const autoDarken = page.getByTestId('plot-auto-darken');
        await autoDarken.uncheck();
        await waitRaf(page);
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const ops = parsePdfPaintOps(pdf.text);
        const dimHit = ops.find((o) => o.kind === 'text' && (o.text ?? '').includes('4200'));
        const roomHit = ops.find((o) => o.kind === 'text' && (o.text ?? '').includes('Living Room'));
        assert.ok(dimHit && nearRgb(dimHit.rgb, [56 / 255, 189 / 255, 248 / 255]), `Raw cyan expected, got ${JSON.stringify(dimHit?.rgb)}`);
        assert.ok(roomHit && nearRgb(roomHit.rgb, [34 / 255, 197 / 255, 94 / 255]), `Raw green expected, got ${JSON.stringify(roomHit?.rgb)}`);
        return `${pdf.name}: raw screen cyan [0.220,0.741,0.973] and green [0.133,0.773,0.369] preserved`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in pdf_light_colors');
    } finally {
      await context.close();
    }
  },
};
