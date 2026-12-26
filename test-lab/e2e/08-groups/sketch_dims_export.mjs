import assert from 'node:assert/strict';
import fs from 'node:fs';

// skitsemaal-eksport-01: what the sheet shows must reach the file. Sketch dimensions (dimensional constraints with
// no drawing dimension) only show on screen: Check Before Export counts them, and one click (»Show sketch dimensions
// as dimensions«) turns them into real dimensions from the check, the Parameters panel or the DXF save question.
// »Print border« per viewport leaves the frame out of the PDF while the view itself prints.

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
/** The PDF's viewport frame (grey 0.35 pt stroke around the viewport). */
const PDF_FRAME = /0\.55 0\.58 0\.62 RG \[\] 0 d 0\.35 w\s+[-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ re S/g;

function bracket() {
  const dc = (id, kind, entityIds, value, pointIndices) => ({
    id, category: 'dimensional', kind, entityIds, expression: String(value), targetValue: value, ...(pointIndices ? { pointIndices } : {}),
  });
  return {
    entities: [
      { ...base, id: 'L', type: 'polyline', closed: true, vertices: [
        { x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 100 }, { x: 0, y: 100 },
      ] },
      { ...base, id: 'hole', type: 'circle', center: { x: 15, y: 15 }, radius: 6 },
    ],
    constraints: [
      dc('w', 'horizontalDist', ['L'], 150, [0, 1]),
      dc('h', 'verticalDist', ['L'], 100, [5, 0]),
      dc('t1', 'verticalDist', ['L'], 30, [1, 2]),
      dc('t2', 'horizontalDist', ['L'], 30, [4, 5]),
      dc('d', 'diameter', ['hole'], 12),
    ],
  };
}

const pdfTexts = (raw) => [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) =>
  m[1].replace(/\\([0-7]{1,3}|.)/g, (_, e) => (/^[0-7]+$/.test(e) ? String.fromCharCode(parseInt(e, 8)) : e)));

export default {
  id: 'sketch_dims_export',
  title: 'Sketch dimensions reach PDF and DXF in one click (check, Parameters, DXF question), and Print border per viewport',
  commands: ['PREEXPORTAUDIT', 'PARAMETERS', 'DXFOUT', 'LAYOUT', 'PLOT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    page.setDefaultTimeout(7500);
    const clickCmd = async (cmd, tab) => {
      await clickRibbonTab(page, tab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
    const openBracket = async (name, layouts) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const b = bracket();
      fixture.document.name = name;
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.entities = b.entities;
      fixture.document.constraints = b.constraints;
      if (layouts) fixture.document.layouts = layouts;
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
    };
    try {
      await ctx.startBlankViaRibbon(page);
      await openBracket('Bracket S1');

      await recordStep('Check Before Export is not green: it counts the sketch dimensions and makes them dimensions in one click', 'Ribbon › Tools › Pre-Export Check › Show sketch dimensions as dimensions', 'Visible outcome + one Undo', async () => {
        await page.keyboard.press('Escape');
        await clickCmd('PREEXPORTAUDIT', 'Tools');
        await page.locator('[data-tool-panel="preflight"]').waitFor({ state: 'visible', timeout: 4000 });
        const row = page.getByTestId('preflight-unexportedSketchDims');
        await row.waitFor({ state: 'visible', timeout: 4000 });
        assert.equal((await row.locator('.preflight-badge').innerText()).trim(), '5');
        assert.match(await row.innerText(), /5 sketch dimensions only show on screen and are left out of PDF, DXF and DWG/);
        assert.doesNotMatch(await page.getByTestId('preflight-summary').innerText(), /ready|passed/i, 'The check still says the drawing is ready');
        // The long label wraps inside its button; it must not run out of it.
        const fits = await page.getByTestId('preflight-fix-unexportedSketchDims').evaluate((b) => b.scrollHeight <= b.clientHeight + 1 && b.scrollWidth <= b.clientWidth + 1);
        assert.ok(fits, 'The text of »Show sketch dimensions as dimensions« runs out of its button');
        await page.getByTestId('preflight-fix-unexportedSketchDims').click();
        await waitRaf(page);
        const made = await dims();
        assert.equal(made.length, 5, `Expected 5 dimensions, got ${made.length}`);
        const doc = await getActiveDoc(page);
        assert.ok(doc.constraints.filter((c) => c.category === 'dimensional').every((c) => made.some((d) => d.id === c.dimensionId)),
          'A sketch dimension is not linked to its new dimension');
        assert.equal((await page.getByTestId('preflight-unexportedSketchDims').locator('.preflight-badge').innerText()).trim(), '✓',
          'The check does not turn green after the conversion');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert.equal((await dims()).length, 0, 'One Ctrl+Z did not undo the whole conversion');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        assert.equal((await dims()).length, 5, 'Ctrl+Y did not bring the dimensions back');
        return '5 counted, 5 dimensions linked to their rules, one Ctrl+Z / Ctrl+Y';
      });

      await openBracket('Bracket S2');
      await recordStep('Parameters panel offers the same button', 'Ribbon › Parametric › Parameters › Show sketch dimensions as dimensions (5)', 'Panel → canvas', async () => {
        await clickCmd('PARAMETERS', 'Parametric');
        const box = page.getByTestId('param-sketch-dims');
        await box.waitFor({ state: 'visible', timeout: 4000 });
        const btn = page.getByTestId('param-show-sketch-dims');
        assert.match(await btn.innerText(), /Show sketch dimensions as dimensions \(5\)/);
        await btn.click();
        await waitRaf(page);
        assert.equal((await dims()).length, 5);
        assert.equal(await box.count(), 0, 'The warning stays after the conversion');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert.equal((await dims()).length, 0, 'One Ctrl+Z did not undo it');
        return '5 dimensions from the panel, one Ctrl+Z';
      });

      await recordStep('DXF save question: show them, and the DXF has every dimension', 'Ribbon › Output › Export DXF › Show sketch dimensions as dimensions', 'Dialog → file', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="DXFOUT"]').first();
        await btn.waitFor({ state: 'visible', timeout: 4000 });
        await btn.click();
        const dialog = page.getByTestId('confirm-dialog');
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        assert.match(await dialog.innerText(), /5 sketch dimensions/);
        assert.match(await dialog.innerText(), /Save DXF without them/);
        const file = await download(() => page.getByTestId('confirm-dialog-extra').click());
        const count = (file.text.match(/\r?\n\s*0\r?\nDIMENSION\r?\n/g) ?? []).length;
        assert.equal(count, 5, `${file.name}: ${count} DIMENSION, expected 5`);
        assert.equal((await dims()).length, 5, 'The drawing did not get the dimensions');
        return `${file.name}: 5 DIMENSION`;
      });

      await recordStep('Print border off: the PDF has the dimensions but no box around the drawing; the sheet still shows the frame', 'Ribbon › Output › Sheets › Print border ☐ › Plot › Download Vector PDF', 'Dialog → file', async () => {
        // The drawing with its 5 dimensions on a sheet as an older Desk2D left it: one viewport without the Print
        // border field, so its frame prints.
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        fixture.document.layouts = fixture.document.layouts.map((l, i) => (i === 0 ? { ...l, paperSize: 'A3', orientation: 'landscape', showTitleBlock: false,
          viewports: [{ id: 'vp-old', x: 40, y: 40, width: 320, height: 200, camera: { x: 75, y: 40, zoom: 1 }, scale: 1, locked: false, frozenLayers: [] }] } : l));
        fixture.document.activeSpace = fixture.document.layouts[0].id;
        fixture.document.name = 'Bracket S3';
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Bracket S3.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Bracket S3');
        assert.equal((await dims()).length, 5);
        const plotPdf = async () => {
          await clickCmd('PLOT', 'Output');
          const file = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
          await page.keyboard.press('Escape').catch(() => {});
          return file;
        };
        const before = await plotPdf();
        assert.equal((before.text.match(PDF_FRAME) ?? []).length, 1, `${before.name}: an old sheet lost its frame`);

        await clickCmd('LAYOUT', 'Output');
        const tick = page.getByTestId('sheets-vp-print-border').first();
        await tick.waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await tick.isChecked(), true, 'An old viewport should start with Print border on');
        await tick.uncheck();
        assert.equal((await getActiveDoc(page)).layouts[0].viewports[0].plotBorder, false);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        const after = await plotPdf();
        const texts = pdfTexts(after.text);
        assert.equal((after.text.match(PDF_FRAME) ?? []).length, 0, `${after.name}: the frame is still printed`);
        for (const v of ['150.00', '100.00', '30.00', 'Ø12.00']) assert.ok(texts.includes(v), `${after.name}: dimension ${v} missing (${JSON.stringify(texts)})`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert.notEqual((await getActiveDoc(page)).layouts[0].viewports[0].plotBorder, false, 'Ctrl+Z did not bring Print border back');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        return `${before.name}: frame 1 → ${after.name}: frame 0, dimensions ${texts.filter((t) => /\d/.test(t)).join(' ')}`;
      });

      assert.equal(guards.telemetry.pageErrors.length, 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      assert.equal(guards.telemetry.consoleErrors.length, 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
