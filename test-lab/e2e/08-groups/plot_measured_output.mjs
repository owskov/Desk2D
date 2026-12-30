import assert from 'node:assert/strict';
import fs from 'node:fs';

// gns-pdf-plot-01: the plotted file must match the drawing. Every check measures the downloaded file, not the code.
// Facit (1 mm = 72/25.4 pt): a 100 mm line at 1:1, a 5000 mm line at 1:50 and a 4 in line at 1:1 are 100, 100 and
// 101.6 mm on paper; 0.5 mm lineweight is 1.417 pt at any scale; layers that are off or frozen do not print; the
// sheet has the chosen paper size; Cyrillic and Chinese text keep their characters; importing the PDF again gives
// the same 100 mm and the same text. Loose line ends in a wiring diagram are not a reason to check the drawing
// before a PDF (K3, finde-ux-20261224-1626); on a laser sheet they are, and the check shows where they are.
// The Pre-Export Check and Clean & prepare prepare for cutting, so they list them even on layer 0 (gns-pdf-plot-02).
// A drawing that is not cut work (most of its ends free, no cut layer) gets one short note with Select & zoom instead
// of an item to check (kontrol-foer-eksport-laser-01).
// maalestok-forstoerret-01: a detail at 5:1 is picked with the mouse (MVIEW's scale list on the sheet and the PDF
// dialog's list); the 10 mm pin prints 50 mm long, its dimension still says 10 and the title block says 5:1.

const PT_PER_MM = 72 / 25.4;
const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };

/** Straight strokes (pt) of the model window with their line width: `x1 y1 m x2 y2 l S` after `<w> w`. */
function strokes(text) {
  const out = [];
  let width = 1;
  for (const m of text.matchAll(/([\d.]+) w\b|(-?[\d.]+) (-?[\d.]+) m (-?[\d.]+) (-?[\d.]+) l S/g)) {
    if (m[1]) { width = Number(m[1]); continue; }
    const [x1, y1, x2, y2] = m.slice(2, 6).map(Number);
    out.push({ len: Math.hypot(x2 - x1, y2 - y1), y: y1, width });
  }
  return out;
}
const longest = (text) => strokes(text).sort((a, b) => b.len - a.len)[0];
/** Every dash pattern `[a b ..] 0 d` set in the page, in mm (full lines left out). */
const dashesMm = (text) => [...text.matchAll(/\[([\d. ]+)\] 0 d/g)].map((m) => m[1].trim().split(/\s+/).map((v) => Number(v) / PT_PER_MM));
/** A plan from DXF: header LTSCALE and one 5 m DASHED line (linjetype-skala-02). */
const dxfPlan = (ltscale) => ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '9', '$LTSCALE', '40', String(ltscale),
  '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '5', 'A1', '8', '0', '6', 'DASHED', '62', '7', '10', '0', '20', '0', '30', '0', '11', '5000', '21', '0', '31', '0',
  '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n');
const mediaMm = (text) => {
  const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
  assert.ok(box, 'The PDF has no MediaBox');
  return [Number(box[1]) / PT_PER_MM, Number(box[2]) / PT_PER_MM];
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

export default {
  id: 'plot_measured_output',
  title: 'PDF, SVG and PDF import measure true: scale, paper, inches, lineweight, layers and all scripts; loose line ends only warn for laser work',
  commands: ['PLOT', 'PDFIMPORT', 'SVGOUT', 'PNG', 'PREEXPORTAUDIT', 'MVIEW'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf } = ctx;
    const { page, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const clickCmd = async (cmd, tab = 'Output') => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      const bytes = fs.readFileSync(await dl.path());
      return { name: dl.suggestedFilename(), bytes, text: bytes.toString('latin1') };
    };
    const paper = () => page.getByRole('combobox', { name: /Paper Size/ });
    const orientation = () => page.getByRole('combobox', { name: /Orientation/ });
    const scaleBox = () => page.getByRole('textbox', { name: /Plot Scale/ });
    const pdfButton = () => page.getByRole('button', { name: /Download Vector PDF/ });
    const openDrawing = async (name, { units = 'mm', layers = [], entities, viewports, titleBlock = false, dimStyles }) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = name;
      fixture.document.activeSpace = viewports ? 'layout-1' : 'model';
      fixture.document.settings.units = units;
      fixture.document.layers = [...fixture.document.layers.filter((l) => !layers.some((n) => n.name === l.name)), ...layers];
      fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A3)', paperSize: 'A3', orientation: 'landscape', scale: 1, monochrome: false,
        showTitleBlock: titleBlock, title: name.toUpperCase(), author: '', drawingNumber: '', revision: '', ...(viewports ? { viewports } : {}) }];
      fixture.document.entities = entities;
      if (dimStyles) { fixture.document.dimStyles = dimStyles; fixture.document.dimStyle = dimStyles[0]; }
      // A Desk2D drawing, even when the tab before was opened from DXF (linjetype-skala-02).
      delete fixture.document.settings.linetypeUnits;
      delete fixture.document.settings.psltscale;
      delete fixture.document.settings.linetypeModelScale;
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
    };
    const plot = async ({ size, orient, scale }) => {
      await clickCmd('PLOT');
      if (size) await paper().selectOption(size);
      if (orient) await orientation().selectOption(orient);
      if (scale !== undefined) await scaleBox().fill(scale);
      await waitRaf(page);
      return download(() => pdfButton().click());
    };
    const layer = (name, patch) => ({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...patch });
    const line = (id, x1, y1, x2, y2, extra = {}) => ({ ...base, id, type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra });
    const text = (id, x, y, value, height) => ({ ...base, id, type: 'text', layer: '0', position: { x, y }, text: value, height, rotation: 0, align: 'left' });
    let roundTripPdf = null;
    try {
      await ctx.startBlankViaRibbon(page);

      await openDrawing('Scale bar', {
        layers: [layer('OFF', { visible: false }), layer('FROZEN', { frozen: true })],
        entities: [
          line('bar', 0, 0, 100, 0, { lineweight: 0.5 }),
          line('off', 0, 20, 100, 20, { layer: 'OFF' }),
          line('frozen', 0, 40, 100, 40, { layer: 'FROZEN' }),
          text('ru', 0, 10, 'Привет мир', 2.5),
          text('zh', 0, 15, '中文测试', 2.5),
          text('pl', 0, 25, 'Zażółć gęślą jaźń', 2.5),
          text('tr', 0, 30, 'Kırmızı ağ ŐŰ', 2.5),
        ],
      });

      await recordStep('1:1 on A4 landscape: the 100 mm line is 100 mm, 0.5 mm stays 0.5 mm and the sheet is 297 × 210 mm', 'Output › Plot PDF › A4, Landscape, 1:1 › Download Vector PDF', 'Dialog → file', async () => {
        const pdf = await plot({ size: 'A4', orient: 'landscape', scale: '1:1' });
        roundTripPdf = pdf;
        const [w, h] = mediaMm(pdf.text);
        assert.ok(near(w, 297, 0.05) && near(h, 210, 0.05), `${pdf.name}: sheet is ${w.toFixed(2)} × ${h.toFixed(2)} mm`);
        const bar = longest(pdf.text);
        assert.ok(near(bar.len / PT_PER_MM, 100, 0.1), `${pdf.name}: the 100 mm line is ${(bar.len / PT_PER_MM).toFixed(2)} mm on paper`);
        assert.ok(near(bar.width / PT_PER_MM, 0.5, 0.01), `${pdf.name}: 0.5 mm lineweight is ${(bar.width / PT_PER_MM).toFixed(3)} mm`);
        const full = strokes(pdf.text).filter((s) => near(s.len / PT_PER_MM, 100, 0.1));
        assert.equal(full.length, 1, `${pdf.name}: ${full.length} lines of 100 mm printed; the lines on the layers that are off or frozen must not print`);
        assert.match(pdf.text, /\/ActualText <FEFF041F04400438043204350442/i, `${pdf.name}: the Cyrillic text cannot be searched or copied`);
        assert.match(pdf.text, /<4E2D65876D4B8BD5>|CIDToGIDMap|\/FontFile/, `${pdf.name}: the Chinese text is missing`);
        return `${pdf.name}: 297 × 210 mm, line ${(bar.len / PT_PER_MM).toFixed(2)} mm, ${(bar.width / PT_PER_MM).toFixed(3)} mm wide, 1 of 3 lines printed, Cyrillic and Chinese text present`;
      });

      await recordStep('Import the PDF again: the line is still 100 mm, and the Cyrillic, Chinese, Polish and Turkish text come back as text, one per line', 'Insert › PDF Import › the plotted PDF', 'File → drawing', async () => {
        assert.ok(roundTripPdf, 'No PDF from the step before');
        await page.getByTestId('pdf-import-input').setInputFiles({ name: 'scale-bar-roundtrip.pdf', mimeType: 'application/pdf', buffer: roundTripPdf.bytes });
        // The import asks for the page and the scale (pdf-import-side-01): the sheet is plotted at 1:1.
        await page.getByTestId('pdf-import-dialog').waitFor({ state: 'visible', timeout: 15000 });
        await page.getByTestId('pdf-import-scale').selectOption('1');
        await page.getByTestId('pdf-import-ok').click();
        // Some font profiles draw glyphs with filled paths. Confirm the drawing default when offered.
        await page.waitForFunction(() => document.querySelector('[data-testid="fill-import-dialog"]')
          || window.__DESK2D_TEST__.getStateSummary().activeTabName.startsWith('scale-bar-roundtrip'));
        const fill = page.getByTestId('fill-import-dialog');
        if (await fill.isVisible()) await fill.getByTestId('fill-import-ok').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.startsWith('scale-bar-roundtrip'));
        const doc = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document);
        const lines = doc.entities.filter((e) => e.type === 'line').map((e) => Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y));
        assert.ok(lines.some((v) => near(v, 100, 0.1)), `Imported lines: ${lines.map((v) => v.toFixed(2)).slice(0, 8).join(', ')} mm, no 100 mm line`);
        const texts = doc.entities.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => e.text);
        assert.ok(texts.some((t) => t.includes('Привет')), `The Cyrillic text did not come back as text: ${JSON.stringify(texts)}`);
        assert.ok(texts.some((t) => t.includes('中文测试')), `The Chinese text did not come back as text: ${JSON.stringify(texts)}`);
        // Desk2D draws the accents of ą, ł, ő … and the Turkish ı as strokes: the line must come back whole.
        for (const value of ['Zażółć gęślą jaźń', 'Kırmızı ağ ŐŰ']) {
          assert.ok(texts.includes(value), `"${value}" did not come back as one text: ${JSON.stringify(texts)}`);
        }
        const shortLines = lines.filter((v) => v < 3).length;
        assert.ok(shortLines === 0, `${shortLines} short lines came back: letters or accents were imported as loose strokes as well`);
        const shortPolylines = doc.entities.filter((e) => e.type === 'polyline').filter((e) => {
          const xs = e.vertices.map((v) => v.x);
          const ys = e.vertices.map((v) => v.y);
          return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 3;
        }).length;
        assert.ok(shortPolylines === 0, `${shortPolylines} short polylines came back: accents were imported as loose strokes`);
        return `Line ${lines.find((v) => near(v, 100, 0.1)).toFixed(2)} mm; texts ${JSON.stringify(texts)}`;
      });

      await openDrawing('Site plan', { entities: [line('wall', 0, 0, 5000, 0, { lineweight: 0.5 })] });
      await recordStep('1:50 on A3 portrait: the 5000 mm wall is 100 mm, lineweight unchanged, sheet 297 × 420 mm', 'Output › Plot PDF › A3, Portrait, 1:50', 'Dialog → file', async () => {
        const pdf = await plot({ size: 'A3', orient: 'portrait', scale: '1:50' });
        const [w, h] = mediaMm(pdf.text);
        assert.ok(near(w, 297, 0.05) && near(h, 420, 0.05), `${pdf.name}: sheet is ${w.toFixed(2)} × ${h.toFixed(2)} mm`);
        const bar = longest(pdf.text);
        assert.ok(near(bar.len / PT_PER_MM, 100, 0.1), `${pdf.name}: 5000 mm at 1:50 is ${(bar.len / PT_PER_MM).toFixed(2)} mm`);
        assert.ok(near(bar.width / PT_PER_MM, 0.5, 0.01), `${pdf.name}: lineweight ${(bar.width / PT_PER_MM).toFixed(3)} mm at 1:50`);
        return `${pdf.name}: ${w.toFixed(1)} × ${h.toFixed(1)} mm, wall ${(bar.len / PT_PER_MM).toFixed(2)} mm`;
      });

      // linjetype-skala-02 (F5): a Desk2D plan keeps its readable pattern at 1:50; a DXF plan follows LTSCALE as in DXF.
      await openDrawing('Dashed plan', { entities: [line('hidden', 0, 0, 5000, 0, { linetype: 'DASHED' })] });
      await recordStep('Desk2D plan, LTSCALE 1, at 1:50: DASHED stays 1.905 / 0.953 mm on paper (readable, as before)', 'Output › Plot PDF › A3, Landscape, 1:50', 'Dialog → file', async () => {
        const pdf = await plot({ size: 'A3', orient: 'landscape', scale: '1:50' });
        const d = dashesMm(pdf.text)[0];
        assert.ok(d && near(d[0], 1.905, 0.01) && near(d[1], 0.953, 0.01), `${pdf.name}: DASHED is ${d?.map((v) => v.toFixed(3)).join(' / ')} mm, expected 1.905 / 0.953 mm`);
        return `${pdf.name}: DASHED ${d.map((v) => v.toFixed(3)).join(' / ')} mm`;
      });
      await page.getByTestId('file-open-input').setInputFiles({ name: 'dxf-plan-ltscale50.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxfPlan(50), 'latin1') });
      await page.waitForFunction(() => /dxf-plan-ltscale50/i.test(window.__DESK2D_TEST__.getStateSummary().activeTabName));
      await recordStep('DXF plan with LTSCALE 50 at 1:50: DASHED is 12 / 6 mm on paper, as in other CAD programs (was 95 mm)', 'File › Open DXF › Output › Plot PDF › 1:50', 'File → dialog → file', async () => {
        const pdf = await plot({ size: 'A3', orient: 'landscape', scale: '1:50' });
        const d = dashesMm(pdf.text)[0];
        assert.ok(d && near(d[0], 12, 0.02) && near(d[1], 6, 0.02), `${pdf.name}: DASHED is ${d?.map((v) => v.toFixed(3)).join(' / ')} mm, expected 12 / 6 mm`);
        const wall = longest(pdf.text);
        return `${pdf.name}: DASHED ${d.map((v) => v.toFixed(2)).join(' / ')} mm, line ${(wall?.len / PT_PER_MM).toFixed(1)} mm`;
      });

      await recordStep('A0 landscape and ANSI D: the sheet has the paper size chosen', 'Output › Plot PDF › A0 / ANSI D', 'Dialog → file', async () => {
        const a0 = await plot({ size: 'A0', orient: 'landscape', scale: '1:50' });
        const [w0, h0] = mediaMm(a0.text);
        assert.ok(near(w0, 1189, 0.05) && near(h0, 841, 0.05), `${a0.name}: A0 is ${w0.toFixed(2)} × ${h0.toFixed(2)} mm`);
        const d = await plot({ size: 'ANSI D', orient: 'portrait', scale: '1:50' });
        const [wd, hd] = mediaMm(d.text);
        assert.ok(near(wd, 558.8, 0.05) && near(hd, 863.6, 0.05), `${d.name}: ANSI D is ${wd.toFixed(2)} × ${hd.toFixed(2)} mm`);
        return `A0 ${w0.toFixed(1)} × ${h0.toFixed(1)} mm; ANSI D ${wd.toFixed(1)} × ${hd.toFixed(1)} mm`;
      });

      const vp = (id, x, scale) => ({ id, x, y: 40, width: 180, height: 120, camera: { x: 2500, y: 0, zoom: 1 }, scale, locked: false, frozenLayers: [] });
      await openDrawing('Two views', { entities: [line('wall', 0, 0, 5000, 0, { lineweight: 0.5 })], viewports: [vp('v50', 15, 50), vp('v100', 215, 100)] });
      await recordStep('Sheet with two viewports at 1:50 and 1:100: the 5000 mm wall is 100 mm and 50 mm', 'Layout 1 › Output › Plot PDF', 'Dialog → file', async () => {
        const pdf = await plot({});
        const walls = strokes(pdf.text).filter((s) => near(s.width / PT_PER_MM, 0.5, 0.01)).map((s) => s.len / PT_PER_MM).sort((a, b) => b - a);
        assert.ok(walls.length === 2 && near(walls[0], 100, 0.1) && near(walls[1], 50, 0.1), `${pdf.name}: walls ${walls.map((v) => v.toFixed(2)).join(', ')} mm, expected 100 and 50 mm`);
        return `${pdf.name}: ${walls.map((v) => v.toFixed(2)).join(' mm and ')} mm`;
      });

      // maalestok-forstoerret-01: an enlarged detail, set with the mouse only.
      const pin = [line('pin', 0, 0, 10, 0, { lineweight: 0.5 }),
        { ...base, id: 'pin-dim', type: 'dimension', layer: '0', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 5, y: 6 } }];
      // A machine drawing: ISO-25 at 2.5 mm, not the 1:50 plan text the tab before left behind.
      const iso25 = [{ name: 'ISO-25', textHeight: 2.5, arrowSize: 2.5, extOffset: 0.625, extExtend: 1.25, precision: 2, unitSuffix: '', scale: 1, tickStyle: 'arrow', textColor: 'BYLAYER', lineColor: 'BYLAYER' }];
      await openDrawing('Pin detail', { entities: pin, viewports: [], titleBlock: true, dimStyles: iso25 });
      await recordStep('MVIEW at 5:1 from the scale list on the sheet: the viewport is 5:1 and is named Viewport 1 · 5:1, the title block says 5:1', 'Output › + Viewport › Scale 5:1 › two corners', 'Canvas placement', async () => {
        await page.evaluate(() => {
          const own = CanvasRenderingContext2D.prototype.fillText;
          window.scaleTextsOwn = own;
          window.scaleTexts = [];
          CanvasRenderingContext2D.prototype.fillText = function (text, ...args) { window.scaleTexts.push(String(text)); return own.call(this, text, ...args); };
        });
        await clickCmd('MVIEW');
        const picker = page.locator('label', { hasText: /^Scale/ }).locator('select').first();
        await picker.waitFor({ state: 'visible' });
        const labels = await picker.locator('option').allInnerTexts();
        for (const want of ['50:1', '20:1', '10:1', '5:1', '2:1', '1:1', '1:50']) assert.ok(labels.includes(want), `The scale list on the sheet has no ${want}: ${labels.join(', ')}`);
        await picker.selectOption({ label: '5:1' });
        await waitRaf(page);
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
        await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.62);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const doc = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document);
        const vps = doc.layouts[0].viewports ?? [];
        assert.equal(vps.length, 1, `${vps.length} viewports placed`);
        assert.equal(vps[0].scale, 0.2, `The viewport scale is ${vps[0].scale}, expected 0.2 (5:1)`);
        const shown = await page.evaluate(() => {
          CanvasRenderingContext2D.prototype.fillText = window.scaleTextsOwn;
          return window.scaleTexts;
        });
        assert.ok(shown.includes('Viewport 1 · 5:1'), `The viewport is not named Viewport 1 · 5:1 on the sheet: ${shown.filter((t) => /Viewport/.test(t)).slice(0, 4).join(', ')}`);
        assert.ok(shown.includes('5:1'), 'The title block on the sheet does not say 5:1');
        assert.ok(!shown.some((t) => /1:0\.2/.test(t)), 'The sheet still shows 1:0.2');
        return `Viewport ${vps[0].width}×${vps[0].height} mm at scale ${vps[0].scale}; shown: Viewport 1 · 5:1 and 5:1`;
      });
      await recordStep('PDF of the 5:1 sheet: the 10 mm pin is 50 mm on paper, the dimension says 10.00 and the title block 5:1', 'Layout 1 › Output › Plot PDF', 'Dialog → file', async () => {
        const pdf = await plot({});
        const lines = strokes(pdf.text).filter((s) => near(s.width / PT_PER_MM, 0.5, 0.01)).map((s) => s.len / PT_PER_MM);
        assert.ok(lines.some((v) => near(v, 50, 0.1)), `${pdf.name}: the 10 mm pin is ${lines.map((v) => v.toFixed(2)).join(', ')} mm on paper, expected 50 mm`);
        assert.match(pdf.text, /\(10\.00\) Tj/, `${pdf.name}: the dimension does not say 10.00`);
        assert.match(pdf.text, /\(5:1\) Tj/, `${pdf.name}: the title block does not say 5:1`);
        assert.doesNotMatch(pdf.text, /\(1:0\.2\) Tj/, `${pdf.name}: the title block says 1:0.2`);
        return `${pdf.name}: pin ${lines.find((v) => near(v, 50, 0.1)).toFixed(2)} mm, dimension 10.00, title block 5:1`;
      });
      await openDrawing('Pin model', { entities: pin, dimStyles: iso25 });
      await recordStep('PDF dialog: 5:1 from the Scale list prints the pin 50 mm long; typed 0,2 shows 5:1, typed 2:50 gets a message', 'Output › Plot PDF › Scale 5:1', 'Dialog → file', async () => {
        await clickCmd('PLOT');
        await paper().selectOption('A4');
        const list = page.getByTestId('plot-scale-preset');
        const labels = await list.locator('option').allInnerTexts();
        for (const want of ['50:1', '20:1', '10:1', '5:1', '2:1']) assert.ok(labels.includes(want), `The PDF dialog's Scale list has no ${want}: ${labels.join(', ')}`);
        await list.selectOption({ label: '5:1' });
        await waitRaf(page);
        assert.equal(await scaleBox().inputValue(), '5:1', 'Picking 5:1 does not show 5:1 in the scale field');
        await scaleBox().fill('0,2');
        await waitRaf(page);
        const picked = await list.evaluate((el) => el.options[el.selectedIndex].text);
        assert.equal(picked, '5:1', `Typed 0,2 shows ${picked}, expected 5:1`);
        await scaleBox().fill('2:50');
        await page.getByTestId('plot-scale-invalid').waitFor({ state: 'visible', timeout: 3000 });
        const message = await page.getByTestId('plot-scale-invalid').innerText();
        assert.match(message, /5:1/, `The message does not show how to type an enlargement: ${message}`);
        await scaleBox().fill('5:1');
        await waitRaf(page);
        assert.equal(await page.getByTestId('plot-scale-invalid').count(), 0, '5:1 is flagged as an invalid scale');
        const pdf = await download(() => pdfButton().click());
        const bar = longest(pdf.text);
        assert.ok(near(bar.len / PT_PER_MM, 50, 0.1), `${pdf.name}: the 10 mm pin at 5:1 is ${(bar.len / PT_PER_MM).toFixed(2)} mm on paper`);
        return `${pdf.name}: pin ${(bar.len / PT_PER_MM).toFixed(2)} mm; 0,2 → 5:1; 2:50 → "${message.trim()}"`;
      });

      await openDrawing('Bracket inch', { units: 'in', entities: [line('edge', 0, 0, 4, 0, { lineweight: 0.5 })] });
      await recordStep('Drawing in inches at 1:1 on Letter: the 4 in edge is 101.6 mm and the sheet is 8.5 × 11 in', 'Output › Plot PDF › Letter, Portrait, 1:1', 'Dialog → file', async () => {
        const pdf = await plot({ size: 'Letter', orient: 'portrait', scale: '1:1' });
        const [w, h] = mediaMm(pdf.text);
        assert.ok(near(w, 215.9, 0.05) && near(h, 279.4, 0.05), `${pdf.name}: Letter is ${w.toFixed(2)} × ${h.toFixed(2)} mm`);
        const edge = longest(pdf.text);
        assert.ok(near(edge.len / PT_PER_MM, 101.6, 0.1), `${pdf.name}: 4 in is ${(edge.len / PT_PER_MM).toFixed(2)} mm on paper`);
        return `${pdf.name}: 4 in = ${(edge.len / PT_PER_MM).toFixed(2)} mm`;
      });

      await recordStep('SVG of the inch drawing keeps inches: width in in and the 4 in edge 4 units long', 'Output › Export SVG', 'Ribbon → file', async () => {
        // Export SVG first asks what the file is for (svg-folie-uden-ark-01): for viewing keeps the page as before.
        const svg = await download(async () => {
          await clickCmd('SVGOUT');
          await page.getByTestId('svg-viewing-notice').waitFor();
          await page.getByTestId('svg-export-confirm').click();
        });
        const head = /<svg[^>]*>/.exec(svg.text)?.[0] ?? '';
        assert.match(head, /width="4\.4in"/, `${svg.name}: ${head}`);
        assert.match(svg.text, /M ?0[ ,]-?0 ?L ?4[ ,]-?0|d="M0 0L4 0"|x2="4"/, `${svg.name}: no 4 in edge found`);
        return `${svg.name}: ${head.slice(0, 120)}`;
      });

      await recordStep('Export PNG writes a picture of the view on screen (no paper size or scale)', 'Output › Export PNG', 'Ribbon → file', async () => {
        await clickRibbonTab(page, 'Output');
        const pngBtn = page.locator('.cad-ribbon-strip button', { hasText: /^Export PNG$/ }).first();
        const png = await download(() => pngBtn.click());
        assert.equal(png.bytes.subarray(1, 4).toString('latin1'), 'PNG', `${png.name} is not a PNG`);
        const w = png.bytes.readUInt32BE(16);
        const h = png.bytes.readUInt32BE(20);
        assert.ok(w > 100 && h > 100, `${png.name}: ${w} × ${h} px`);
        return `${png.name}: ${w} × ${h} px, pHYs ${png.bytes.includes(Buffer.from('pHYs')) ? 'yes' : 'no'}`;
      });

      const wiring = Array.from({ length: 6 }, (_, i) => line(`w${i}`, 0, i * 20, 120, i * 20));
      await openDrawing('Wiring W1', { entities: [...wiring, line('drop', 60, 0, 60, 100)] });
      await recordStep('Wiring diagram with open wires: the PDF dialog does not ask to check loose line ends', 'Output › Plot PDF', 'Dialog', async () => {
        await clickCmd('PLOT');
        await scaleBox().waitFor({ state: 'visible' });
        assert.equal(await page.getByTestId('plot-precheck-item-openEnds').count(), 0,
          `The PDF dialog still asks to check loose line ends in a wiring diagram: ${await page.getByTestId('plot-precheck-chip').innerText().catch(() => '')}`);
        const chip = await page.getByTestId('plot-precheck-chip').innerText();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `Chip: ${chip.trim()}`;
      });

      await recordStep('Pre-Export Check of the wiring diagram: loose line ends are one short note for laser/CNC, not an error list, and shown on the drawing', 'Command PREEXPORTAUDIT › Select & zoom', 'Dialog → canvas', async () => {
        await ctx.submitCli(page, 'PREEXPORTAUDIT');
        await waitRaf(page);
        const note = page.getByTestId('preflight-laser-note');
        await note.waitFor({ state: 'visible', timeout: 4000 });
        const words = await note.innerText();
        assert.match(words, /laser\/CNC cutting: Loose line ends \(12\)/, `The note does not name the open ends for laser/CNC: ${words}`);
        assert.match(words, /normal in plans and diagrams/, `The note does not say this is normal in diagrams: ${words}`);
        assert.equal(await page.getByTestId('preflight-openEnds').count(), 0, 'The open ends of a wiring diagram are still listed as an item to check');
        assert.doesNotMatch(await page.getByTestId('preflight-summary').innerText(), /item.? to check/, 'The wiring diagram is reported with items to check');
        await note.getByRole('button', { name: /Select & zoom/ }).click();
        await waitRaf(page);
        const sel = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).selectionIds;
        assert.ok(sel.length > 0, 'Select & zoom did not show where the ends are');
        return `${words.replace(/\s+/g, ' ').slice(0, 160)} · ${sel.length} objects selected`;
      });

      await openDrawing('Laser plate', {
        layers: [layer('CUT')],
        entities: [{ ...base, id: 'open', type: 'polyline', layer: 'CUT', closed: false, vertices: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 2 }] }],
      });
      await recordStep('Laser plate with an open cut contour: the PDF dialog names loose line ends and leads to them', 'Output › Plot PDF › Loose line ends (2)', 'Dialog → check', async () => {
        await clickCmd('PLOT');
        const btn = page.getByTestId('plot-precheck-item-openEnds');
        await btn.waitFor({ state: 'visible', timeout: 3000 });
        const label = await btn.innerText();
        await btn.click();
        await waitRaf(page);
        const item = page.getByTestId('preflight-openEnds');
        await item.waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await item.evaluate((el) => el.classList.contains('has-issue')), true, 'On a laser plate loose line ends are not flagged');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `Chip item: ${label}`;
      });

      // Many laser drawings have no cut layer: the whole plate is on layer 0.
      await openDrawing('Plate on layer 0', {
        entities: [{ ...base, id: 'open', type: 'polyline', layer: '0', closed: false, vertices: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 2 }] }],
      });
      await recordStep('Laser plate on layer 0: the Pre-Export Check flags the open contour, offers no direct DXF export, and Clean & prepare lists it under Still to review', 'Command PREEXPORTAUDIT › Clean & prepare…', 'Dialog', async () => {
        await ctx.submitCli(page, 'PREEXPORTAUDIT');
        await waitRaf(page);
        const item = page.getByTestId('preflight-openEnds');
        await item.waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await item.evaluate((el) => el.classList.contains('has-issue')), true, 'The open contour of a plate on layer 0 is not flagged before DXF export');
        // One click on to the cleanup (kontrol-foer-eksport-laser-01): Laser Studio is in Core, so the button is there
        assert.equal(await page.getByTestId('preflight-action-openEnds').isVisible(), true, 'The open ends have no button to Laser Studio');
        const panel = page.locator('.export-cleanup');
        assert.equal(await panel.getByRole('button', { name: 'Export DXF' }).count(), 0, 'The check offers DXF export with an open contour');
        await panel.getByRole('button', { name: /Clean & prepare/ }).click();
        await waitRaf(page);
        const words = (await panel.innerText()).replace(/\s+/g, ' ');
        assert.match(words, /Still to review: [^.]*Loose line ends \(2\)/, `Clean & prepare does not list the open ends: ${words}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return words.slice(words.indexOf('Still to review'), words.indexOf('Still to review') + 80);
      });
    } finally {
      await page.close().catch(() => {});
    }
  },
};
