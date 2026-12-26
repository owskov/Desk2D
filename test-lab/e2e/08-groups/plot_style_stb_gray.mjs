import assert from 'node:assert/strict';
import fs from 'node:fs';

// plotstil-stb-graatone-01: the PDF prints with the plot style the drawing is set to.
// A) Named plot styles (STB): layer 0 and objects without a named style keep their own colour and lineweight,
//    while the switched-off colour table (CTB) is never used, in the dialog's PDF and its 1:1 tiled PDF.
// B) A CTB pen marked grayscale prints gray (lines, solid hatch and text), also when it keeps the object's colour.
// Colours and widths are read from the downloaded PDF itself.

const PT_PER_MM = 72 / 25.4;

function parsePdfPaintOps(text) {
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out = [];
  for (const stream of streams) {
    if (!/\b(?:f\*?|S|Tj|TJ)\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fillRgb = [0, 0, 0];
    let strokeRgb = [0, 0, 0];
    let width = 1;
    const stack = [];
    let nums = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { nums.push(Number(t)); continue; }
      if (t.startsWith('(') && t.endsWith(')')) continue;
      switch (t) {
        case 'q': stack.push({ f: [...fillRgb], s: [...strokeRgb], w: width }); break;
        case 'Q': { const p = stack.pop(); if (p) { fillRgb = p.f; strokeRgb = p.s; width = p.w; } break; }
        case 'rg': if (nums.length >= 3) fillRgb = nums.slice(-3); break;
        case 'RG': if (nums.length >= 3) strokeRgb = nums.slice(-3); break;
        case 'w': if (nums.length) width = nums[nums.length - 1]; break;
        case 'f': case 'f*': out.push({ kind: 'fill', rgb: [...fillRgb] }); break;
        case 'S': case 's': out.push({ kind: 'stroke', rgb: [...strokeRgb], mm: width / PT_PER_MM }); break;
        case 'Tj': case 'TJ': out.push({ kind: 'text', rgb: [...fillRgb] }); break;
      }
      nums = [];
    }
  }
  return out;
}

const nearRgb = (a, b, tol = 0.01) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
const nearMm = (a, b) => Math.abs(a - b) < 0.02;
const RED = [1, 0, 0];
const RED_GRAY = [76 / 255, 76 / 255, 76 / 255];
const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const show = (ops) => JSON.stringify(ops.slice(0, 16).map((o) => [o.kind, o.rgb.map((v) => +v.toFixed(3)), o.mm && +o.mm.toFixed(2)]));

export default {
  id: 'plot_style_stb_gray',
  title: 'STB prints unstyled objects with their own colour and lineweight, and a CTB pen marked grayscale prints gray (read from the PDF)',
  commands: ['PLOT', 'PLOTSTYLE'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), ops: parsePdfPaintOps(fs.readFileSync(await dl.path()).toString('latin1')) };
    };
    const openPlot = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const downloadVector = () => download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
    const load = async (name, edit) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const doc = fixture.document;
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      const layer0 = doc.layers.find((l) => l.name === '0');
      doc.name = name;
      doc.activeSpace = 'model';
      doc.settings.units = 'mm';
      doc.layouts = [{
        id: 'L1', name: 'Sheet 1', paperSize: 'A4', orientation: 'landscape', scale: 1, monochrome: false,
        autoDarkenLightColors: true, showTitleBlock: false, title: name, author: '', drawingNumber: '', revision: '',
      }];
      doc.layers.push({ ...layer0, name: 'WALLS', color: '#008000', colorAci: 3, lineweight: 0.25, plotStyleName: 'Heavy' });
      doc.entities = [
        { ...base, id: 'red', type: 'line', layer: '0', color: '#ff0000', colorAci: 1, lineweight: 0.25, p1: { x: 0, y: 0 }, p2: { x: 150, y: 0 } },
        { ...base, id: 'fill', type: 'hatch', layer: '0', color: '#ff0000', colorAci: 1, pattern: 'SOLID', angle: 0, scale: 1, loops: [rect(0, 20, 40, 25)] },
        { ...base, id: 'txt', type: 'text', layer: '0', color: '#ff0000', colorAci: 1, position: { x: 60, y: 25 }, text: 'PUMP', height: 6, rotation: 0, align: 'left' },
        { ...base, id: 'wall', type: 'line', layer: 'WALLS', p1: { x: 0, y: 60 }, p2: { x: 150, y: 60 } },
      ];
      edit(doc);
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
    };
    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep(
        'STB: layer 0 without a named style prints red 0.25 mm in the PDF, the styled layer blue 0.50 mm, never the CTB pens',
        'Open drawing (STB, CTB pens off) › Output › Plot › Download Vector PDF / Grayscale / 1:1 Tiled',
        'Dialog → PDF stream',
        async () => {
          await load('StbUnstyled', (doc) => {
            doc.plotStyleMode = 'stb';
            doc.stbTable = [{ name: 'Heavy', outputColor: '#0000ff', lineweightMm: 0.5, screening: 100 }];
            doc.ctbTable = [{ sourceColor: '#ff0000', outputColor: '#ff00ff', lineweightMm: 0.7, screening: 100 }];
          });
          await openPlot();
          const caption = await page.getByTestId('plot-preview-style').innerText();
          assert.match(caption, /STB \(1\)/, `caption: ${caption}`);
          assert.doesNotMatch(caption, /CTB/, `caption: ${caption}`);
          const pdf = await downloadVector();
          const strokes = pdf.ops.filter((o) => o.kind === 'stroke');
          assert.ok(strokes.some((s) => nearRgb(s.rgb, RED) && nearMm(s.mm, 0.25)), `red 0.25 mm missing: ${show(strokes)}`);
          assert.ok(strokes.some((s) => nearRgb(s.rgb, [0, 0, 1]) && nearMm(s.mm, 0.5)), `blue 0.50 mm missing: ${show(strokes)}`);
          assert.ok(pdf.ops.every((o) => !nearRgb(o.rgb, [1, 0, 1])), `CTB magenta used: ${show(pdf.ops)}`);
          assert.ok(strokes.every((s) => !nearMm(s.mm, 0.7)), `CTB 0.70 mm used: ${show(strokes)}`);
          assert.ok(pdf.ops.some((o) => o.kind === 'fill' && nearRgb(o.rgb, RED)), `red fill missing: ${show(pdf.ops)}`);
          assert.ok(pdf.ops.some((o) => o.kind === 'text' && nearRgb(o.rgb, RED)), `red text missing: ${show(pdf.ops)}`);

          await openPlot();
          await page.getByTestId('plot-grayscale').check();
          await waitRaf(page);
          const gray = await downloadVector();
          const gStrokes = gray.ops.filter((o) => o.kind === 'stroke');
          assert.ok(gStrokes.some((s) => nearRgb(s.rgb, RED_GRAY) && nearMm(s.mm, 0.25)), `grayscale red 0.25 mm missing: ${show(gStrokes)}`);
          assert.ok(gStrokes.every((s) => !nearMm(s.mm, 0.7)), `CTB 0.70 mm used in grayscale: ${show(gStrokes)}`);

          await openPlot();
          await page.getByTestId('plot-grayscale').uncheck();
          await page.getByRole('checkbox', { name: /1:1 Tiled/ }).check();
          await waitRaf(page);
          const tiled = await download(() => page.getByRole('button', { name: /Download Tiled PDF/ }).click());
          const tStrokes = tiled.ops.filter((o) => o.kind === 'stroke');
          assert.ok(tStrokes.some((s) => nearRgb(s.rgb, RED) && nearMm(s.mm, 0.25)), `tiled red 0.25 mm missing: ${show(tStrokes)}`);
          assert.ok(tiled.ops.every((o) => !nearRgb(o.rgb, [1, 0, 1])), `tiled CTB magenta used: ${show(tiled.ops)}`);
          return `${pdf.name}: red 0.25 mm + blue 0.50 mm, no CTB pen; Grayscale gray 0.25 mm; tiled red 0.25 mm`;
        },
      );

      await recordStep(
        'CTB pen marked grayscale (keeps object colour, 0.35 mm): line, solid hatch and text print gray; Monochrome stays black',
        'Open drawing (CTB gray pen) › Output › Plot › Download Vector PDF / Monochrome',
        'Dialog → PDF stream',
        async () => {
          await load('CtbGrayPen', (doc) => {
            doc.plotStyleMode = 'ctb';
            doc.ctbTable = [{ sourceColor: '#ff0000', outputColor: 'OBJECT', lineweightMm: 0.35, screening: 100, grayscale: true }];
          });
          await openPlot();
          assert.match(await page.getByTestId('plot-preview-style').innerText(), /CTB \(1\)/);
          const pdf = await downloadVector();
          const strokes = pdf.ops.filter((o) => o.kind === 'stroke');
          assert.ok(strokes.some((s) => nearRgb(s.rgb, RED_GRAY) && nearMm(s.mm, 0.35)), `gray 0.35 mm missing: ${show(strokes)}`);
          assert.ok(pdf.ops.every((o) => !nearRgb(o.rgb, RED)), `red still printed: ${show(pdf.ops)}`);
          assert.ok(pdf.ops.some((o) => o.kind === 'fill' && nearRgb(o.rgb, RED_GRAY)), `gray fill missing: ${show(pdf.ops)}`);
          assert.ok(pdf.ops.some((o) => o.kind === 'text' && nearRgb(o.rgb, RED_GRAY)), `gray text missing: ${show(pdf.ops)}`);
          // The layer without the pen keeps its colour.
          assert.ok(strokes.some((s) => nearRgb(s.rgb, [0, 0.502, 0]) && nearMm(s.mm, 0.25)), `green wall changed: ${show(strokes)}`);

          await openPlot();
          await page.getByLabel(/Monochrome/i).check();
          await waitRaf(page);
          const mono = await downloadVector();
          const mStrokes = mono.ops.filter((o) => o.kind === 'stroke');
          assert.ok(mStrokes.some((s) => nearRgb(s.rgb, [0, 0, 0]) && nearMm(s.mm, 0.35)), `monochrome black 0.35 mm missing: ${show(mStrokes)}`);
          assert.ok(mono.ops.some((o) => o.kind === 'fill' && nearRgb(o.rgb, RED_GRAY)), `monochrome gray fill missing: ${show(mono.ops)}`);
          ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in plot_style_stb_gray');
          return `${pdf.name}: line gray 0.35 mm, fill & text gray, green wall unchanged; Monochrome black 0.35 mm, fill gray`;
        },
      );
    } finally {
      await context.close();
    }
  },
};
