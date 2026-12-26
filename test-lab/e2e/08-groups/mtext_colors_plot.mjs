import assert from 'node:assert/strict';
import fs from 'node:fs';

// mtext-farver-udskrift-01: a coloured run inside MTEXT ({\C1;...}) prints through the pen table like any object of
// that colour, and the Plot dialog's preview shows it the way the PDF prints it.
// A) A CTB pen for the run's colour (red -> green) recolours the run in the PDF, also in the 1:1 tiled PDF.
// B) A Grayscale sheet prints the run gray, and the live preview shows no coloured pixels either.
// Colours are read from the downloaded PDF itself and from the preview canvas.

function pdfTextColors(text) {
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out = [];
  for (const stream of streams) {
    if (!/\b(?:Tj|TJ)\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fill = [0, 0, 0];
    const stack = [];
    let nums = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { nums.push(Number(t)); continue; }
      if (t.startsWith('(') && t.endsWith(')')) continue;
      if (t === 'q') stack.push([...fill]);
      else if (t === 'Q') fill = stack.pop() ?? fill;
      else if (t === 'rg' && nums.length >= 3) fill = nums.slice(-3);
      else if (t === 'Tj' || t === 'TJ') out.push([...fill]);
      nums = [];
    }
  }
  return out;
}

const near = (a, b, tol = 0.01) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
const isGray = (c) => Math.abs(c[0] - c[1]) < 0.01 && Math.abs(c[1] - c[2]) < 0.01;
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
// ACI 1 as Desk2D shows it, the pen's output colour and the text's own blue (ACI 5).
const RUN = hex('#ff3b30');
const GREEN = hex('#00aa00');
const BLUE = hex('#3b82f6');
const show = (cs) => JSON.stringify(cs.map((c) => c.map((v) => +v.toFixed(3))));

export default {
  id: 'mtext_colors_plot',
  title: 'Coloured words inside MTEXT print through the CTB pen and Grayscale, and the Plot preview shows them as the PDF does',
  commands: ['PLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), texts: pdfTextColors(fs.readFileSync(await dl.path()).toString('latin1')) };
    };
    const openPlot = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const downloadVector = () => download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
    /** Pixels of the live preview whose channels differ by more than 60 (clearly coloured, not gray). */
    const colouredPreviewPixels = () =>
      page.getByTestId('plot-live-preview').evaluate((canvas) => {
        const c = /** @type {HTMLCanvasElement} */ (canvas);
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 60) n++;
        return n;
      });
    const load = async (name, edit) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const doc = fixture.document;
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      doc.name = name;
      doc.activeSpace = 'model';
      doc.settings.units = 'mm';
      doc.layouts = [{
        id: 'L1', name: 'Sheet 1', paperSize: 'A4', orientation: 'landscape', scale: 1, monochrome: false,
        autoDarkenLightColors: true, showTitleBlock: false, title: name, author: '', drawingNumber: '', revision: '',
      }];
      doc.entities = [
        { ...base, id: 'note', type: 'mtext', layer: '0', color: '#3b82f6', colorAci: 5, position: { x: 0, y: 60 }, text: '{\\C1;PUMP} ROOM', height: 18, width: 220, rotation: 0, lineSpacing: 1 },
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
        'CTB pen red -> green: the red word inside the MTEXT prints green in the PDF and the 1:1 tiled PDF',
        'Open drawing (CTB pen for red) › Output › Plot › Download Vector PDF / 1:1 Tiled',
        'Dialog → PDF stream',
        async () => {
          await load('MtextPen', (doc) => {
            doc.plotStyleMode = 'ctb';
            doc.ctbTable = [{ sourceColor: '#ff3b30', outputColor: '#00aa00', lineweightMm: 0.35, screening: 100 }];
          });
          await openPlot();
          assert.match(await page.getByTestId('plot-preview-style').innerText(), /CTB \(1\)/);
          const pdf = await downloadVector();
          assert.ok(pdf.texts.some((c) => near(c, GREEN)), `green word missing: ${show(pdf.texts)}`);
          assert.ok(pdf.texts.some((c) => near(c, BLUE)), `blue text missing: ${show(pdf.texts)}`);
          assert.ok(pdf.texts.every((c) => !near(c, RUN)), `red word bypassed the pen: ${show(pdf.texts)}`);

          await openPlot();
          await page.getByRole('checkbox', { name: /1:1 Tiled/ }).check();
          await waitRaf(page);
          const tiled = await download(() => page.getByRole('button', { name: /Download Tiled PDF/ }).click());
          assert.ok(tiled.texts.some((c) => near(c, GREEN)), `tiled green word missing: ${show(tiled.texts)}`);
          assert.ok(tiled.texts.every((c) => !near(c, RUN)), `tiled red word bypassed the pen: ${show(tiled.texts)}`);
          await page.getByRole('checkbox', { name: /1:1 Tiled/ }).uncheck();
          return `${pdf.name}: word green, text blue, no red; tiled word green`;
        },
      );

      await recordStep(
        'Grayscale sheet: the PDF prints the red word gray, and the live preview shows no coloured pixels',
        'Open drawing (no plot style) › Output › Plot › Grayscale › Download Vector PDF',
        'Dialog → preview canvas + PDF stream',
        async () => {
          await load('MtextGray', () => {});
          await openPlot();
          const before = await colouredPreviewPixels();
          assert.ok(before > 0, 'the colour preview shows the red and blue words');
          await page.getByTestId('plot-grayscale').check();
          await waitRaf(page);
          await waitRaf(page);
          const after = await colouredPreviewPixels();
          assert.equal(after, 0, `coloured pixels left in the Grayscale preview: ${after} (colour: ${before})`);
          const pdf = await downloadVector();
          assert.ok(pdf.texts.length >= 2, `texts: ${show(pdf.texts)}`);
          assert.ok(pdf.texts.every(isGray), `coloured text in the Grayscale PDF: ${show(pdf.texts)}`);
          ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in mtext_colors_plot');
          return `${pdf.name}: all text gray; preview ${before} coloured pixels in colour, 0 in Grayscale`;
        },
      );
    } finally {
      await context.close();
    }
  },
};
