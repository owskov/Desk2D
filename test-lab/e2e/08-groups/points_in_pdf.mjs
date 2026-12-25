import assert from 'node:assert/strict';
import fs from 'node:fs';

// K2: a landscape gardener divides a 14.7 m path into 6 (DIVIDE) to place 5 lamp posts. The posts show
// on screen, but the A3 PDF fitted to the sheet had no trace of them: each mark shrank to 0.15 mm.
// Now every point prints as a mark of at least 2 mm across, in the layer colour.

const MM = 72 / 25.4;
const isPostInk = (rgbStr) => {
  if (!rgbStr) return false;
  const [r, g, b] = rgbStr.split(',').map(Number);
  return r >= 150 && g <= 25 && b >= 150 && Math.abs(r - b) <= 6;
};

/** Paths stroked or filled in the posts' colour, in page points, from the first page's content stream. */
function inkOf(pdfLatin1) {
  const stream = [...pdfLatin1.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const paths = [];
  let path = [];
  let num = [];
  let stroke = '';
  let fill = '';
  const stack = [];
  const rgb = (a) => a.slice(-3).map((v) => Math.round(v * 255)).join(',');
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    if (t === 'q') stack.push([stroke, fill]);
    else if (t === 'Q') [stroke, fill] = stack.pop() ?? [stroke, fill];
    else if (t === 'RG') stroke = rgb(num);
    else if (t === 'rg') fill = rgb(num);
    else if (t === 'm') path.push([{ x: num.at(-2), y: num.at(-1) }]);
    else if (t === 'l' || t === 'c') path.at(-1)?.push({ x: num.at(-2), y: num.at(-1) });
    else if (t === 'S' || t === 's') { if (isPostInk(stroke)) paths.push(...path); path = []; }
    else if (t === 'f' || t === 'f*' || t === 'B') { if (isPostInk(fill) || isPostInk(stroke)) paths.push(...path); path = []; }
    else if (t === 'n') path = [];
    num = [];
  }
  return paths;
}

/** Group touching paths into marks; size in mm. */
function marksOf(paths) {
  const boxes = [];
  for (const p of paths) {
    const b = { x0: Math.min(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), x1: Math.max(...p.map((q) => q.x)), y1: Math.max(...p.map((q) => q.y)) };
    const hit = boxes.find((o) => o.x0 <= b.x1 + 0.01 && b.x0 <= o.x1 + 0.01 && o.y0 <= b.y1 + 0.01 && b.y0 <= o.y1 + 0.01);
    if (hit) Object.assign(hit, { x0: Math.min(hit.x0, b.x0), y0: Math.min(hit.y0, b.y0), x1: Math.max(hit.x1, b.x1), y1: Math.max(hit.y1, b.y1) });
    else boxes.push(b);
  }
  return boxes.map((b) => ({ w: (b.x1 - b.x0) / MM, h: (b.y1 - b.y0) / MM }));
}

export default {
  id: 'points_in_pdf',
  title: 'DIVIDE points on a long path print as visible marks in the PDF (K2)',
  commands: ['DIVIDE', 'PLOT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf, worldToPagePoint, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    try {
      await ctx.startBlankViaRibbon(page);
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { layer: '0', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
      fixture.document.name = 'Garden path';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.layers = fixture.document.layers.map((l) => (l.name === '0' ? { ...l, color: '#ff00ff' } : l));
      fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A3)', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false,
        showTitleBlock: true, title: 'GARDEN PATH', author: '', drawingNumber: '', revision: '' }];
      fixture.document.entities = [
        { ...base, id: 'path', type: 'polyline', color: '#00aa00', closed: false,
          vertices: [{ x: 0, y: 0 }, { x: 6000, y: 1500 }, { x: 10000, y: 0 }, { x: 14000, y: 2500 }] },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'Garden path.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Garden path');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitRaf(page);

      await recordStep('DIVIDE the path in 6: five posts on screen', 'Command line › DIVIDE › click the path › 6', 'Verb-First (0 selection)', async () => {
        await submitCli(page, 'DIVIDE');
        const on = await worldToPagePoint(page, 3000, 750);
        await page.mouse.click(on.x, on.y);
        await waitRaf(page);
        await submitCli(page, '6');
        await waitRaf(page);
        const points = (await getActiveDoc(page)).entities.filter((e) => e.type === 'point');
        assert.equal(points.length, 5, `DIVIDE made ${points.length} points instead of 5`);
        return '5 points placed on the 14.7 m path';
      });

      await recordStep('The A3 PDF fitted to the sheet shows the five posts', 'Output › Plot PDF › A3, Fit › Download Vector PDF', 'Dialog → file', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
        await btn.waitFor({ state: 'visible', timeout: 4000 });
        await btn.click();
        await waitRaf(page);
        const [dl] = await Promise.all([
          page.waitForEvent('download', { timeout: 12000 }),
          page.getByRole('button', { name: /Download Vector PDF/ }).click(),
        ]);
        const pdf = fs.readFileSync(await dl.path()).toString('latin1');
        const marks = marksOf(inkOf(pdf));
        assert.equal(marks.length, 5, `The PDF has ${marks.length} post marks instead of 5`);
        for (const m of marks) assert.ok(Math.min(m.w, m.h) >= 1.9, `A post is only ${Math.min(m.w, m.h).toFixed(2)} mm across in the PDF`);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return `5 marks in the PDF, ${marks.map((m) => m.w.toFixed(1)).join(' / ')} mm across`;
      });
    } finally {
      await context.close();
    }
  },
};
