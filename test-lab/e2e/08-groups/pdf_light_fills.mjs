import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-lyse-fyld-01: light room fills (ACI 254, pastel TrueColor, light gradients) stay light in colour PDFs
// and become readable luminance grayscale in Monochrome PDFs, while yellow lines, text, ANSI31 patterns and
// Color 7 fills stay dark on paper.

function parsePdfPaintOps(text) {
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out = [];
  for (const stream of streams) {
    if (!/\b(?:f\*?|S|Tj|TJ)\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fillRgb = [0, 0, 0];
    let strokeRgb = [0, 0, 0];
    const stack = [];
    let nums = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { nums.push(Number(t)); continue; }
      if (t.startsWith('(') && t.endsWith(')')) continue;
      switch (t) {
        case 'q': stack.push({ f: [...fillRgb], s: [...strokeRgb] }); break;
        case 'Q': { const p = stack.pop(); if (p) { fillRgb = p.f; strokeRgb = p.s; } break; }
        case 'rg': if (nums.length >= 3) fillRgb = nums.slice(-3); break;
        case 'RG': if (nums.length >= 3) strokeRgb = nums.slice(-3); break;
        case 'f': case 'f*': out.push({ kind: 'fill', rgb: [...fillRgb] }); break;
        case 'S': case 's': out.push({ kind: 'stroke', rgb: [...strokeRgb] }); break;
        case 'Tj': case 'TJ': out.push({ kind: 'text', rgb: [...fillRgb] }); break;
      }
      nums = [];
    }
  }
  return out;
}

const nearRgb = (a, b, tol = 0.03) =>
  Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

const rectLoop = (x, y, w, h) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
];

export default {
  id: 'pdf_light_fills',
  title: 'Light room fills & gradients stay legible in colour and monochrome PDFs while lines, text and Color 7 fills darken',
  commands: ['PLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf } = ctx;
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

      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      fixture.document.name = 'RoomFills';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.layers.push({
        name: 'ROOMS', color: '#bebebe', colorAci: 254, linetype: 'CONTINUOUS', lineweight: 0.25,
        visible: true, frozen: false, locked: false, printable: true,
      });
      fixture.document.layouts = [{
        id: 'L1', name: 'Sheet 1', paperSize: 'A4', orientation: 'landscape', scale: 1,
        monochrome: false, autoDarkenLightColors: true, showTitleBlock: false,
        title: 'ROOMFILLS', author: '', drawingNumber: '', revision: '',
      }];
      fixture.document.entities = [
        { ...base, id: 'r1', type: 'hatch', layer: 'ROOMS', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 50, 30)] },
        { ...base, id: 'r2', type: 'hatch', layer: '0', color: '#d4edda', colorTrueColor: true, pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(60, 0, 50, 30)] },
        { ...base, id: 'c7', type: 'hatch', layer: '0', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(120, 0, 20, 20)] },
        { ...base, id: 'w1', type: 'line', layer: '0', color: '#ffcc00', colorAci: 2, p1: { x: 0, y: 0 }, p2: { x: 110, y: 0 } },
        { ...base, id: 't1', type: 'text', layer: '0', position: { x: 10, y: 12 }, text: 'OFFICE 254', height: 4, rotation: 0, align: 'left' },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'RoomFills.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'RoomFills');

      await recordStep('Colour PDF (Auto-darken ON): ACI 254 and pastel fills stay light, yellow line & Color 7 fill & text stay dark', 'Output › Plot PDF › Download Vector PDF', 'Dialog → PDF stream', async () => {
        await clickPlot();
        const autoDarken = page.getByTestId('plot-auto-darken');
        assert.ok(await autoDarken.isChecked(), 'Auto-darken should be checked by default');
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const ops = parsePdfPaintOps(pdf.text);
        const fills = ops.filter((o) => o.kind === 'fill');
        const strokes = ops.filter((o) => o.kind === 'stroke');
        const texts = ops.filter((o) => o.kind === 'text');
        assert.ok(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745])), `ACI 254 fill missing light gray: ${JSON.stringify(fills.map((f) => f.rgb))}`);
        assert.ok(fills.some((f) => nearRgb(f.rgb, [0.831, 0.929, 0.855])), `Pastel green fill missing: ${JSON.stringify(fills.map((f) => f.rgb))}`);
        assert.ok(fills.some((f) => f.rgb[0] <= 0.16 && f.rgb[1] <= 0.16 && f.rgb[2] <= 0.2), 'Color 7 solid fill should stay dark on paper');
        assert.ok(strokes.some((s) => nearRgb(s.rgb, [0.573, 0.459, 0])), `Yellow wall should darken to ochre: ${JSON.stringify(strokes.map((s) => s.rgb))}`);
        assert.ok(texts.some((t) => t.rgb[0] <= 0.16 && t.rgb[1] <= 0.16 && t.rgb[2] <= 0.16), 'Room text should stay dark');
        return `${pdf.name}: ACI 254 [0.745], pastel [0.831,0.929,0.855], Color 7 dark, yellow darkened to ochre`;
      });

      await recordStep('Monochrome PDF: light fills become readable light grayscale while text and Color 7 fill stay black', 'Output › Plot PDF › Monochrome › Download Vector PDF', 'Dialog → PDF stream', async () => {
        await clickPlot();
        const mono = page.getByLabel(/Monochrome/i);
        await mono.check();
        await waitRaf(page);
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const ops = parsePdfPaintOps(pdf.text);
        const fills = ops.filter((o) => o.kind === 'fill');
        const texts = ops.filter((o) => o.kind === 'text');
        assert.ok(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745])), `Monochrome ACI 254 should be ~0.745 gray: ${JSON.stringify(fills.map((f) => f.rgb))}`);
        assert.ok(fills.some((f) => nearRgb(f.rgb, [0.89, 0.89, 0.89])), `Monochrome pastel should be ~0.89 gray: ${JSON.stringify(fills.map((f) => f.rgb))}`);
        assert.ok(fills.some((f) => nearRgb(f.rgb, [0, 0, 0], 0.01)), 'Monochrome Color 7 fill should be black');
        assert.ok(texts.length > 0 && texts.every((t) => nearRgb(t.rgb, [0, 0, 0], 0.01)), 'Monochrome text should be black');
        return `${pdf.name}: fills grayscale [0.745, 0.89], Color 7 & text [0,0,0]`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in pdf_light_fills');
    } finally {
      await context.close();
    }
  },
};
