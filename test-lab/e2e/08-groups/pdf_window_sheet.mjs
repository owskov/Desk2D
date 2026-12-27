import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-vindue-ark (pdf-ark-filnavn-01, part 3): a window picked in the PDF dialog becomes the sheet's viewport.
// 1) Tall, narrow window, A4 1:1 without title block: no false "cut off" warning (window 274.8 mm, room 274.2 mm, nothing cut),
//    and »Add Layout Sheet« gives one viewport at 1:1 on exactly that window; the sheet's PDF shows what the Model PDF shows.
// 2) Wide, low window in a rotated UCS with the title block, 3) an inch drawing on Letter.
// 4) A window larger than the sheet at 1:1: the dialog says so first, the sheet cuts exactly like the PDF; Fit picks a
//    standard scale at which the whole window shows. 5) Without a window the sheet is saved as before.

const PT_PER_MM = 72 / 25.4;

/** Stroked segments of the first drawing stream, in page mm, with their RGB stroke colour. */
function strokesMm(raw) {
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const hex = (rgb) => '#' + rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
  const out = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st = [];
  let path = [];
  let num = [];
  let stroke = [0, 0, 0];
  const P = (x, y) => ({ x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT_PER_MM, y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT_PER_MM });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], stroke }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.stroke; } break; }
      case 'cm': {
        const [a, b, c, d, e, f] = num.slice(-6);
        ctm = [a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3], c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3], e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5]];
        break;
      }
      case 'RG': stroke = num.slice(-3); break;
      case 'm': path.push([P(num[num.length - 2], num[num.length - 1])]); break;
      case 'l': case 'c': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 'S': case 's': case 'B': out.push(...path.filter((p) => p.length > 1).map((pts) => ({ color: hex(stroke), pts }))); path = []; break;
      case 'n': case 'f': case 'f*': case 're': path = []; break;
    }
    num = [];
  }
  return out;
}
const boxOf = (strokes, color) => {
  const pts = strokes.filter((s) => s.color === color).flatMap((s) => s.pts);
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { count: strokes.filter((s) => s.color === color).length, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a.toFixed(2)} vs ${b.toFixed(2)}`);
const sameBox = (a, b, what) => {
  assert.ok(a && b, `${what}: missing in one PDF`);
  for (const k of ['minX', 'maxX', 'minY', 'maxY']) near(a[k], b[k], 0.3, `${what} ${k}`);
};

export default {
  id: 'pdf_window_sheet',
  title: 'PDF window to sheet: Add Layout Sheet shows exactly the picked window at its scale (tall/wide, mm/inch, rotated UCS, too large, Fit); no false cut-off warning',
  commands: ['PLOT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    page.setDefaultTimeout(9000);

    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const rect = (id, color, x0, y0, x1, y1) => [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]]
      .map(([a, b, c, d], i) => ({ ...base, id: `${id}${i}`, color, type: 'line', p1: { x: a, y: b }, p2: { x: c, y: d } }));
    const PLATE = '#111111';
    const DETAIL = '#cc0000';
    let seq = 0;
    const open = async ({ units = 'mm', ucsRotation = 0, entities, camera }) => {
      const fx = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const name = `Window${++seq}`;
      Object.assign(fx.document, { name, layouts: [], activeSpace: 'model', entities, camera });
      fx.document.settings.units = units;
      fx.document.ucs = { origin: { x: 0, y: 0 }, rotation: ucsRotation };
      // Window corners are picked a little off the geometry: object snap would move them onto it.
      fx.document.settings.osnapEnabled = false;
      await page.getByTestId('file-open-input').setInputFiles({ name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fx)) });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
      await waitRaf(page);
    };
    const openPlot = async () => {
      await clickRibbonTab(page, 'Output');
      await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first().click();
      await page.getByRole('combobox', { name: /Paper Size/ }).waitFor();
      await waitRaf(page);
    };
    const setup = async ({ paper, orientation, preset, titleBlock }) => {
      await page.getByRole('combobox', { name: /Paper Size/ }).selectOption(paper);
      await page.getByRole('combobox', { name: /Orientation/ }).selectOption(orientation);
      await page.getByTestId(`plot-scale-preset-${preset}`).click();
      const tb = page.getByTestId('plot-title-block');
      if ((await tb.isChecked()) !== titleBlock) await tb.click();
    };
    const pickWindow = async (a, b) => {
      await page.getByTestId('plot-area-pick-window').click();
      await waitRaf(page);
      const p1 = await worldToPagePoint(page, a.x, a.y);
      const p2 = await worldToPagePoint(page, b.x, b.y);
      await page.mouse.click(p1.x, p1.y);
      await waitRaf(page);
      await page.mouse.move(p2.x, p2.y, { steps: 5 });
      await page.mouse.click(p2.x, p2.y);
      await page.getByTestId('plot-area-window-size').waitFor();
      await waitRaf(page);
    };
    const download = async () => {
      // A deliberately cropped viewport or oversize window needs explicit consent for this print.
      const consent = page.getByTestId('plot-crop-consent');
      if (await consent.isVisible()) await consent.check();
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
      return strokesMm(fs.readFileSync(await dl.path()).toString('latin1'));
    };
    const fitWarning = async () => (await page.getByTestId('plot-sheet-fit').count()) ? page.getByTestId('plot-sheet-fit').innerText() : null;
    const addSheet = async () => {
      await page.getByRole('button', { name: /^(Add|Update) Layout Sheet$/ }).click();
      await page.getByRole('combobox', { name: /Paper Size/ }).waitFor({ state: 'hidden' });
      await waitRaf(page);
      const doc = await getActiveDoc(page);
      assert.equal(doc.layouts.length, 1, 'One sheet expected');
      return doc.layouts[0];
    };
    const sheetPdf = async (id) => {
      await openPlot();
      await page.getByTestId(`plot-source-${id}`).click();
      await waitRaf(page);
      return download();
    };
    // The sheet's viewport in model units: centre, scale and the model area its frame shows.
    const viewArea = (vp, mmPerUnit) => {
      const k = mmPerUnit / vp.scale;
      return { minX: vp.camera.x - vp.width / k / 2, maxX: vp.camera.x + vp.width / k / 2, minY: vp.camera.y - vp.height / k / 2, maxY: vp.camera.y + vp.height / k / 2 };
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('1) Tall narrow window, A4 1:1 without title block: no false warning; the sheet shows exactly the window', 'Plot › A4 portrait 1:1 › no title block › Pick window 70 × 274.8 › Download › Add Layout Sheet › Plot the sheet', 'Dialog → sheet → PDF', async () => {
        await open({ entities: [...rect('plate', PLATE, 0, 0, 300, 120), ...rect('det', DETAIL, 340, 0, 370, 240)], camera: { x: 190, y: 120, zoom: 1.6 } });
        await openPlot();
        await setup({ paper: 'A4', orientation: 'portrait', preset: 1, titleBlock: false });
        await pickWindow({ x: 320, y: 257.4 }, { x: 390, y: -17.4 });
        assert.match(await page.getByTestId('plot-area-window-size').innerText(), /70 × 275/);
        assert.equal(await fitWarning(), null, `False cut-off warning although the PDF is complete: ${await fitWarning()}`);
        const model = await download();
        const modelDetail = boxOf(model, DETAIL);
        assert.equal(modelDetail?.count, 4, 'Model PDF misses an edge of the detail');
        near(modelDetail.maxY - modelDetail.minY, 240, 0.3, 'Detail height at 1:1');
        assert.equal(boxOf(model, PLATE), null, 'The base plate is outside the window');
        await openPlot();
        const sheet = await addSheet();
        assert.equal(sheet.viewports?.length, 1, `The new sheet has no viewport on the window: ${JSON.stringify(sheet.viewports)}`);
        const vp = sheet.viewports[0];
        assert.equal(vp.scale, 1, 'Viewport scale must be the chosen 1:1');
        near(vp.camera.x, 355, 0.5, 'Viewport centre x');
        near(vp.camera.y, 120, 0.5, 'Viewport centre y');
        near(vp.width, 70, 0.5, 'Viewport width (window 70 mm at 1:1)');
        const area = viewArea(vp, 1);
        assert.ok(area.minX <= 340 && area.maxX >= 370 && area.minY <= 0 && area.maxY >= 240, `Viewport does not show the detail: ${JSON.stringify(area)}`);
        assert.ok(area.maxX < 340 + 70 && area.minX > 300, `Viewport shows the base plate: ${JSON.stringify(area)}`);
        const onSheet = await sheetPdf(sheet.id);
        sameBox(boxOf(onSheet, DETAIL), modelDetail, 'Detail on the sheet PDF vs the Model PDF');
        assert.equal(boxOf(onSheet, PLATE), null, 'The sheet PDF prints the base plate');
        await page.keyboard.press('Escape');
        return `no warning; viewport 1:1 ${vp.width.toFixed(1)}×${vp.height.toFixed(1)} mm at (355, 120); sheet PDF = Model PDF`;
      });

      await recordStep('2) Wide, low window in a rotated UCS with the title block', 'UCS 30° › Plot › A4 landscape 1:2 › Pick window › Add Layout Sheet › Plot the sheet', 'Dialog → sheet → PDF', async () => {
        await open({ ucsRotation: Math.PI / 6, entities: [...rect('plate', PLATE, 0, 0, 120, 300), ...rect('det', DETAIL, 0, 340, 400, 380)], camera: { x: 200, y: 200, zoom: 1.2 } });
        // Opening the drawing fits the view. Pan the first corner clear of the OSNAP button.
        const center = await worldToPagePoint(page, 200, 190);
        await page.mouse.move(center.x, center.y);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(center.x, center.y + 100, { steps: 10 });
        await page.mouse.up({ button: 'middle' });
        await openPlot();
        await setup({ paper: 'A4', orientation: 'landscape', preset: 2, titleBlock: true });
        await pickWindow({ x: -10, y: 390 }, { x: 410, y: 330 });
        assert.equal(await fitWarning(), null);
        const modelDetail = boxOf(await download(), DETAIL);
        await openPlot();
        const vp = (await addSheet()).viewports?.[0];
        assert.ok(vp, 'No viewport on the window');
        assert.equal(vp.scale, 2);
        near(vp.camera.x, 200, 0.5, 'centre x');
        near(vp.camera.y, 360, 0.5, 'centre y');
        near(vp.width, 210, 0.5, 'width 420/2');
        near(vp.height, 30, 0.5, 'height 60/2');
        const doc = await getActiveDoc(page);
        const onSheet = boxOf(await sheetPdf(doc.layouts[0].id), DETAIL);
        sameBox(onSheet, modelDetail, 'Rotated UCS: sheet PDF vs Model PDF');
        await page.keyboard.press('Escape');
        return `viewport 1:2 ${vp.width}×${vp.height} mm; sheet PDF = Model PDF`;
      });

      await recordStep('3) Inch drawing on Letter 1:1', 'Units in › Plot › Letter landscape 1:1 › Pick window 7 × 3 in › Add Layout Sheet', 'Dialog → sheet → PDF', async () => {
        await open({ units: 'in', entities: [...rect('plate', PLATE, 0, 0, 4, 4), ...rect('det', DETAIL, 6, 0, 12, 2)], camera: { x: 6, y: 2, zoom: 60 } });
        await openPlot();
        await setup({ paper: 'Letter', orientation: 'landscape', preset: 1, titleBlock: true });
        await pickWindow({ x: 5.5, y: 2.5 }, { x: 12.5, y: -0.5 });
        const modelDetail = boxOf(await download(), DETAIL);
        near(modelDetail.maxX - modelDetail.minX, 6 * 25.4, 0.3, 'Inch detail width at 1:1');
        await openPlot();
        const sheet = await addSheet();
        const vp = sheet.viewports?.[0];
        assert.ok(vp, 'No viewport on the inch window');
        assert.equal(vp.scale, 1);
        near(vp.width, 7 * 25.4, 1.5, 'width 7 in');
        near(vp.height, 3 * 25.4, 1.5, 'height 3 in');
        sameBox(boxOf(await sheetPdf(sheet.id), DETAIL), modelDetail, 'Inch: sheet PDF vs Model PDF');
        await page.keyboard.press('Escape');
        return `viewport 1:1 ${(vp.width / 25.4).toFixed(2)}×${(vp.height / 25.4).toFixed(2)} in`;
      });

      await recordStep('4) Window larger than the sheet at 1:1: said first, cut like the PDF; Fit shows the whole window at a standard scale', 'Plot › A4 portrait 1:1 › Pick window 400 × 100 › warning › Add Layout Sheet; then Fit › Add Layout Sheet', 'Dialog → sheet → PDF', async () => {
        await open({ entities: [...rect('det', DETAIL, 0, 0, 380, 80)], camera: { x: 190, y: 40, zoom: 1.6 } });
        await openPlot();
        await setup({ paper: 'A4', orientation: 'portrait', preset: 1, titleBlock: true });
        await pickWindow({ x: -10, y: 90 }, { x: 390, y: -10 });
        const warn = await fitWarning();
        assert.ok(warn && /needs 38[01](\.\d)? × 8[01](\.\d)? mm/.test(warn), `The dialog must say the window is cut at 1:1 and by how much: ${warn}`);
        const modelDetail = boxOf(await download(), DETAIL);
        await openPlot();
        const cut = await addSheet();
        const vp = cut.viewports?.[0];
        assert.ok(vp && vp.scale === 1, 'Fixed 1:1 is kept');
        near(vp.camera.x, 190, 0.5, 'centre x');
        assert.ok(vp.width < 200 && vp.x >= 0 && vp.x + vp.width <= 210, `Viewport must stay on the sheet like the PDF: ${JSON.stringify(vp)}`);
        sameBox(boxOf(await sheetPdf(cut.id), DETAIL), modelDetail, 'Cut window: sheet PDF vs Model PDF');
        await page.keyboard.press('Escape');
        await open({ entities: [...rect('det', DETAIL, 0, 0, 380, 80)], camera: { x: 190, y: 40, zoom: 1.6 } });
        await openPlot();
        await setup({ paper: 'A4', orientation: 'portrait', preset: 0, titleBlock: true });
        await pickWindow({ x: -10, y: 90 }, { x: 390, y: -10 });
        const fit = (await addSheet()).viewports?.[0];
        assert.equal(fit?.scale, 2.5, `Fit must take the largest standard scale that shows the whole window: ${fit?.scale}`);
        near(fit.width, 160, 0.5, 'whole window width at 1:2.5');
        return `1:1 warned and cut to ${vp.width.toFixed(1)} mm like the PDF; Fit → 1:2.5 ${fit.width}×${fit.height} mm`;
      });

      await recordStep('5) Without a window the sheet is saved as before', 'Plot › Whole drawing › Add Layout Sheet', 'Dialog → sheet', async () => {
        await open({ entities: [...rect('det', DETAIL, 0, 0, 100, 50)], camera: { x: 50, y: 25, zoom: 2 } });
        await openPlot();
        await setup({ paper: 'A4', orientation: 'landscape', preset: 1, titleBlock: true });
        const sheet = await addSheet();
        assert.equal(sheet.viewports, undefined, 'A sheet without a window must not get a viewport');
        assert.equal(sheet.paperSize, 'A4');
        assert.equal(sheet.scale, 1);
        return 'A4 1:1, no viewport';
      });

      assert.deepEqual(guards.telemetry.pageErrors, []);
      assert.deepEqual(guards.telemetry.consoleErrors, []);
    } finally {
      await context.close();
    }
  },
};
