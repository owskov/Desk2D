// Suite 08 · 8.G[paste_units] — kopi-enheder-01 (G1 of finde-fejl-20261224-1044). Objects copied from a mm drawing
// came out 25.4 times too large in an inch drawing. Copy, Paste, DXF text from the system clipboard and XATTACH now
// keep the real size, say so in the history with the factor, and leave drawings without declared units unscaled.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MM = 25.4;
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

function dxf(withUnits, body) {
  const head = withUnits ? ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC'] : [];
  return [...head, '0', 'SECTION', '2', 'ENTITIES', ...body, '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n');
}
const LINE_200 = ['0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '200', '21', '0', '31', '0'];

export default {
  id: 'paste_units',
  title: 'Copy between drawings with other units: same real size, factor in the history, one Undo, no-units drawings unscaled',
  commands: ['COPYCLIP', 'PASTECLIP', 'XATTACH'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-paste-units-'));
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
      const count = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount ?? -1);
      const waitCount = (n) => page.waitForFunction((want) => window.__DESK2D_TEST__.getStateSummary().entityCount === want, n, { timeout: 8000 });
      const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      // Desk2D's own copy sits on the cursor after Ctrl+V and is placed with one click (indsaet-med-punkt-01);
      // DXF text from another program keeps its coordinates and is pasted at once.
      const pressPaste = async ({ place = true } = {}) => {
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + box.width - 40, box.y + box.height / 2);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+V');
        if (!place) return;
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PASTECLIP', null, { timeout: 8000 });
        await page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2 - 20);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      };
      // A user starts a drawing in the units they want from the top bar (Drawings… > Blank Metric / Imperial).
      const newDrawing = async (unit) => {
        await page.keyboard.press('Escape');
        await page.locator('select.sample-select').selectOption(unit === 'in' ? 'blank-in' : 'blank-mm');
        await waitCount(0);
        const doc = await ctx.getActiveDoc(page);
        assert(doc.settings.units === unit, `The new drawing must use ${unit}, got ${doc.settings.units}`);
      };
      const shapes = (doc) => ({
        line: doc.entities.find((e) => e.type === 'line'),
        circle: doc.entities.find((e) => e.type === 'circle'),
        dim: doc.entities.find((e) => e.type === 'dimension'),
      });

      await recordStep('Copy from a mm drawing', 'LINE, CIRCLE, DIMALIGNED, Ctrl+A, Ctrl+C', 'Source drawing in millimeters', async () => {
        await newDrawing('mm');
        await submitCli(page, 'LINE');
        await submitCli(page, '1000,0');
        await submitCli(page, '1100,0');
        await submitCli(page, '');
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '1050,50');
        await submitCli(page, '10');
        await submitCli(page, 'DIMALIGNED');
        await submitCli(page, '1000,0');
        await submitCli(page, '1100,0');
        await submitCli(page, '1050,-20');
        await waitCount(3);
        await page.getByTestId('cli-input').press('Control+A');
        await page.getByTestId('cli-input').press('Control+C');
        for (let i = 0; i < 40; i++) {
          if (/^Desk2D objects \(3\)\./.test(await page.evaluate(() => navigator.clipboard.readText()))) break;
          await page.waitForTimeout(100);
        }
        return 'A 100 mm line, a 10 mm circle and a 100 mm dimension copied';
      });

      await recordStep('Paste into an inch drawing', 'New, UNITS = in, Ctrl+V', 'Other units: converted to the same real size', async () => {
        await newDrawing('in');
        await pressPaste();
        await waitCount(3);
        const doc = await ctx.getActiveDoc(page);
        const { line, circle, dim } = shapes(doc);
        const len = line.p2.x - line.p1.x;
        assert(close(len, 100 / MM), `The 100 mm line must be ${100 / MM} in long, got ${len} (25.4 times too large was the bug)`);
        assert(close(circle.radius, 10 / MM), `The 10 mm circle must have radius ${10 / MM} in, got ${circle.radius}`);
        assert(close(circle.center.x - line.p1.x, 50 / MM), 'Positions relative to each other must keep their real distance');
        assert(close(Math.hypot(dim.p2.x - dim.p1.x, dim.p2.y - dim.p1.y), 100 / MM), 'The dimension must measure the inch length');
        const style = (doc.dimStyles ?? []).find((s) => s.name === dim.styleName);
        assert(style && close(style.textHeight * MM, 2.5, 1e-9) && close(style.arrowSize * MM, 2.5, 1e-9),
          `The mm dimension style (text 2.5, arrows 2.5 mm) must come along at its real size in inches, got ${JSON.stringify(style)}`);
        const log = await logText();
        assert(log.includes('PASTE: Scaled 1/25.4: millimeters to inches.'), `The history must say the conversion, got:\n${log.slice(-600)}`);
        return `Line ${len.toFixed(6)} in, circle r ${circle.radius.toFixed(6)} in; history: "PASTE: Scaled 1/25.4: millimeters to inches."`;
      });

      await recordStep('One Undo removes the whole paste', 'Ribbon Undo', 'After a converted paste', async () => {
        await page.getByTestId('ribbon-undo').click();
        await waitCount(0);
        const doc = await ctx.getActiveDoc(page);
        assert(doc.settings.units === 'in', 'Undo must not change the drawing units');
        return 'All 3 pasted objects removed with one Undo';
      });

      await recordStep('Same units stay exact', 'New (mm), Ctrl+V', 'Same units: unchanged to the last decimal', async () => {
        await newDrawing('mm');
        const before = (await logText()).length;
        await pressPaste();
        await waitCount(3);
        const { line, circle, dim } = shapes(await ctx.getActiveDoc(page));
        const dx = line.p1.x - 1000;
        assert(close(line.p2.x - line.p1.x, 100, 1e-9) && circle.radius === 10 && close(circle.center.x, 1050 + dx, 1e-9) && close(dim.p2.x, 1100 + dx, 1e-9),
          `Same-unit paste must be exact, got line ${JSON.stringify(line.p1)}-${JSON.stringify(line.p2)}, r ${circle.radius}`);
        assert(!(await logText()).slice(before).includes('Scaled'), 'No conversion line for the same units');
        return `Exact: line 100, radius 10, moved only to where it was clicked (${dx.toFixed(3)})`;
      });

      await recordStep('No units declared: not converted, said in the history', 'Open DXF without $INSUNITS, Ctrl+V', 'Target drawing has no declared units', async () => {
        const file = path.join(tmpDir, 'NoUnits.dxf');
        fs.writeFileSync(file, dxf(false, LINE_200));
        await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
        await waitCount(1);
        await pressPaste();
        await waitCount(4);
        const lines = (await ctx.getActiveDoc(page)).entities.filter((e) => e.type === 'line');
        const pasted = lines.find((l) => l.p2.x - l.p1.x === 100);
        assert(pasted, `The pasted line must keep its numbers (100), got ${JSON.stringify(lines.map((l) => [l.p1, l.p2]))}`);
        const log = await logText();
        assert(log.includes('PASTE: Not scaled: this drawing does not declare its units.'), `The history must say why nothing was converted, got:\n${log.slice(-600)}`);
        return 'Pasted unchanged; history: "PASTE: Not scaled: this drawing does not declare its units."';
      });

      await recordStep('DXF text from another program', 'Copy DXF text ($INSUNITS mm) elsewhere, Ctrl+V in an inch drawing', 'System clipboard', async () => {
        await newDrawing('in');
        await page.evaluate((t) => navigator.clipboard.writeText(t), dxf(true, LINE_200));
        await pressPaste({ place: false });
        await waitCount(1);
        const { line } = shapes(await ctx.getActiveDoc(page));
        assert(close(line.p2.x - line.p1.x, 200 / MM), `The 200 mm DXF line must be ${200 / MM} in, got ${line.p2.x - line.p1.x}`);
        const notice = page.getByTestId('file-notice');
        const text = (await notice.isVisible()) ? await notice.innerText() : '';
        assert(!/other units/i.test(text), `A converted paste must not ask to check the size, got "${text}"`);
        assert((await logText()).includes('PASTE: Scaled 1/25.4: millimeters to inches.'), 'The history must say the conversion');
        if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click();
        await page.getByTestId('ribbon-undo').click();
        await waitCount(0);
        return 'DXF text in mm pasted at its inch size; one Undo removes it';
      });

      await recordStep('XATTACH of a mm drawing', 'Insert > Attach Xref > file > Enter', 'Inch host drawing', async () => {
        const file = path.join(tmpDir, 'Plan-mm.dxf');
        fs.writeFileSync(file, dxf(true, LINE_200));
        const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
        await ctx.clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Attach Xref$/i);
        await (await chooser).setFiles(file);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'XATTACH', null, { timeout: 8000 });
        await page.keyboard.press('Enter');
        await waitCount(1);
        const xr = (await ctx.getActiveDoc(page)).entities.find((e) => e.type === 'xref');
        assert(xr && close(xr.scaleX, 1 / MM) && close(xr.scaleY, 1 / MM), `The mm xref must be attached at scale 1/25.4, got ${xr?.scaleX}`);
        assert((await logText()).includes('XATTACH: Scaled 1/25.4: millimeters to inches.'), 'The history must say the conversion');
        await page.getByTestId('ribbon-undo').click();
        await waitCount(0);
        return 'Xref attached at scale 1/25.4 and removed with one Undo';
      });

      assert(await count() === 0, 'The last drawing must be empty again');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
