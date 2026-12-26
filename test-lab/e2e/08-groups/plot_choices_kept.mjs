import assert from 'node:assert/strict';
import fs from 'node:fs';

// pdf-dialog-skriftfelt-02 (K2 and K3, finde-ux-20261225-0146). K3: A4 and 1:50 chosen, "Pre-Export Check →",
// and the PDF dialog came back with A3 and Fit without a word, so a PDF could go out at the wrong scale. Now every
// way out and back keeps the choices on the same drawing; another drawing never gets them without being told.
// K2: "Include Engineering Title Block" was ticked on a drawing that has its own title block, and the PDF got a
// second one (file name, today's date, FIT) that contradicts the customer's. Now it starts unticked and says why.
// Every PDF here is measured in mm: 1 mm = 72/25.4 pt.

const PT_PER_MM = 72 / 25.4;
const g = (...kv) => kv.map(String).join('\n') + '\n';
const hdr = g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC');
const line = (l, x1, y1, x2, y2) => g(0, 'LINE', 8, l, 10, x1, 20, y1, 30, 0, 11, x2, 21, y2, 31, 0);
const text = (l, x, y, h, s) => g(0, 'TEXT', 8, l, 10, x, 20, y, 30, 0, 40, h, 1, s);
const entities = (body) => g(0, 'SECTION', 2, 'ENTITIES') + body + g(0, 'ENDSEC', 0, 'EOF');

/** A 5 m plate in mm, no title block, one zero-length line for the Pre-Export Check. */
const PLATE = hdr + entities(line('0', 0, 0, 5000, 0) + line('0', 5000, 0, 5000, 2000) + line('0', 5000, 2000, 0, 2000) +
  line('0', 0, 2000, 0, 0) + line('0', 800, 800, 800, 800));

/** A received part with its own title block: block CARTOUCHE with 7 attributes (synthetic, own work). */
const TB = [['TITRE', 'Titre', 'PLATINE DE FIXATION', 5, 10, 30], ['NUMERO', 'Numero de plan', 'PL-2207', 3.5, 10, 20],
  ['MATIERE', 'Matiere', 'S235', 3.5, 10, 12], ['EPAISSEUR', 'Epaisseur', '5 mm', 3.5, 60, 12], ['DESSINE', 'Dessine par', 'J.D.', 2.5, 100, 20],
  ['DATE', 'Date', '2026-11-03', 2.5, 100, 12], ['INDICE', 'Indice', 'A', 5, 140, 20]];
const tbLines = [[0, 0, 160, 0], [160, 0, 160, 40], [160, 40, 0, 40], [0, 40, 0, 0], [0, 26, 160, 26], [95, 0, 95, 26], [135, 0, 135, 26]]
  .map(([a, b, c, d]) => line('CARTOUCHE', a, b, c, d)).join('');
const attdef = ([tag, prompt, val, h, x, y]) => g(0, 'ATTDEF', 8, 'CARTOUCHE', 10, x, 20, y, 30, 0, 40, h, 1, val, 3, prompt, 2, tag, 70, 0);
const CUSTOMER = hdr +
  g(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2, 0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS', 0, 'LAYER', 2, 'CARTOUCHE', 70, 0, 62, 4, 6, 'CONTINUOUS', 0, 'ENDTAB', 0, 'ENDSEC') +
  g(0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 8, 'CARTOUCHE', 2, 'CARTOUCHE', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'CARTOUCHE') + tbLines + TB.map(attdef).join('') +
  g(0, 'ENDBLK', 8, 'CARTOUCHE', 0, 'ENDSEC') +
  entities(line('0', 0, 0, 200, 0) + line('0', 200, 0, 200, 120) + line('0', 200, 120, 0, 120) + line('0', 0, 120, 0, 0) +
    g(0, 'INSERT', 8, 'CARTOUCHE', 66, 1, 2, 'CARTOUCHE', 10, 260, 20, -60, 30, 0) +
    TB.map(([tag, , val, h, x, y]) => g(0, 'ATTRIB', 8, 'CARTOUCHE', 10, 260 + x, 20, -60 + y, 30, 0, 40, h, 1, val, 2, tag, 70, 0)).join('') +
    g(0, 'SEQEND', 8, 'CARTOUCHE'));

/** A title block drawn as lines and text in the model (frame, grid and field labels), on a sheet with nothing on it. */
const DRAWN = hdr + entities(line('0', 0, 0, 120, 0) + line('0', 120, 0, 120, 60) + line('0', 120, 60, 0, 60) + line('0', 0, 60, 0, 0) +
  line('0', 150, -40, 330, -40) + line('0', 330, -40, 330, 0) + line('0', 330, 0, 150, 0) + line('0', 150, 0, 150, -40) +
  line('0', 150, -20, 330, -20) + line('0', 240, -40, 240, 0) +
  text('0', 152, -8, 2.5, 'TITLE') + text('0', 242, -8, 2.5, 'DRAWING NO.') + text('0', 152, -28, 2.5, 'DRAWN') + text('0', 242, -28, 2.5, 'SCALE') +
  text('0', 152, -36, 3, 'BRACKET') + text('0', 242, -36, 3, '1:2'));

const mediaMm = (pdf) => {
  const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(pdf);
  assert.ok(box, 'The PDF has no MediaBox');
  return [Number(box[1]) / PT_PER_MM, Number(box[2]) / PT_PER_MM];
};
/** Longest straight stroke in the page, in mm. */
const longestMm = (pdf) => Math.max(0, ...[...pdf.matchAll(/(-?[\d.]+) (-?[\d.]+) m (-?[\d.]+) (-?[\d.]+) l S/g)]
  .map((m) => Math.hypot(Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2])) / PT_PER_MM));

export default {
  id: 'plot_choices_kept',
  title: 'PDF dialog keeps paper, scale and every choice on every way out and back (same drawing only), and leaves Desk2D\'s title block off a drawing that has its own',
  commands: ['PLOT', 'PUBLISH', 'PREEXPORTAUDIT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const openCmd = async (cmd) => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const openPlot = async () => {
      await openCmd('PLOT');
      // Paper Size is always shown; Plot Scale is hidden while 1:1 Tiled is ticked (Tiled Scale replaces it, 2c0f3c3fa).
      await paper().waitFor({ state: 'visible', timeout: 4000 });
    };
    const paper = () => page.getByRole('combobox', { name: /Paper Size/ });
    const orientation = () => page.getByRole('combobox', { name: /Orientation/ });
    const scaleBox = () => page.getByRole('textbox', { name: /Plot Scale/ });
    const titleBox = () => page.getByRole('textbox', { name: /Drawing Title/ });
    const numberBox = () => page.getByRole('textbox', { name: /Drawing Number/ });
    const mono = () => page.getByRole('checkbox', { name: /Monochrome/ });
    const pdfLayers = () => page.getByRole('checkbox', { name: /Toggleable CAD Layers/ });
    const tbBox = () => page.getByTestId('plot-title-block');
    const tiledBox = () => page.getByRole('checkbox', { name: /1:1 Tiled \/ Poster Print/ });
    const tiledScaleBox = () => page.getByRole('textbox', { name: /Tiled Scale/ });
    const meta = () => page.getByTestId('plot-preview-meta');
    const choices = async () => ({
      paper: await paper().inputValue(), orientation: await orientation().inputValue(), scale: await scaleBox().inputValue(),
      title: await titleBox().inputValue(), number: await numberBox().inputValue(), mono: await mono().isChecked(),
      layers: await pdfLayers().isChecked(), titleBlock: await tbBox().isChecked(),
    });
    const CHOSEN = { paper: 'A4', orientation: 'portrait', scale: '1:50', title: 'PLATE K3', number: 'K3-050', mono: true, layers: true, titleBlock: false };
    const expectChosen = async (way) => {
      assert.deepEqual(await choices(), CHOSEN, `${way}: the PDF dialog lost choices`);
      assert.match(await meta().innerText(), /A4 Portrait · 1:50/, `${way}: the preview does not show A4 portrait 1:50`);
    };
    const openFile = async (name, body, tabName) => {
      await page.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(body) });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, tabName, { timeout: 8000 });
      await waitRaf(page);
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    const tab = (name) => page.locator('.doc-tab', { hasText: name }).first();
    try {
      await ctx.startBlankViaRibbon(page);
      await openFile('Plate K3.dxf', PLATE, 'Plate K3');

      await recordStep('Choices kept through the Pre-Export Check, Cancel, Esc and ✕', 'Output › Plot PDF › A4 portrait 1:50 › item / Pre-Export Check → / Cancel / Esc / ✕ › Plot PDF', 'Dialog → panel / canvas → dialog', async () => {
        await openPlot();
        // nybegynder-emne-01: a drawing without sheets starts on the smallest A sheet at a common scale (5 m plate: A4, 1:20).
        // The scale field shows 20 or, with the 1:N field of pdf-ark-filnavn-01, 1:20.
        assert.equal(await paper().inputValue(), 'A4', 'A drawing without sheets should start on A4 for the 5 m plate');
        assert.equal(await orientation().inputValue(), 'landscape', 'The 5 m plate should start on a landscape sheet');
        assert.match(await scaleBox().inputValue(), /^(1:)?20$/, 'The 5 m plate should start at 1:20');
        await paper().selectOption('A4');
        await orientation().selectOption('portrait');
        await scaleBox().fill('1:50');
        await titleBox().fill('PLATE K3');
        await numberBox().fill('K3-050');
        await mono().check();
        await pdfLayers().check();
        await tbBox().uncheck();
        // K3 exactly: open the check from the chip, then come back through the ribbon (not the check's own button).
        await page.getByTestId('plot-open-precheck-btn').click();
        await page.getByTestId('preflight-back-to-plot').waitFor({ state: 'visible', timeout: 4000 });
        await openPlot();
        await expectChosen('Pre-Export Check → and back by the ribbon');
        await page.getByTestId('plot-precheck-item-zeroLength').click();
        await page.getByTestId('preflight-back-to-plot').click();
        await scaleBox().waitFor({ state: 'visible', timeout: 4000 });
        await expectChosen('Item in the check and ‹ Back to PDF dialog');
        await page.locator('.modal-footer').getByRole('button', { name: 'Cancel', exact: true }).click();
        await waitRaf(page);
        await openPlot();
        await expectChosen('Cancel');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert.equal(await scaleBox().count(), 0, 'Esc did not close the PDF dialog');
        await openPlot();
        await expectChosen('Esc');
        await page.locator('.modal-header button[aria-label="Close dialog"]').click();
        await waitRaf(page);
        await openPlot();
        await expectChosen('✕');
        assert.equal(await page.getByTestId('plot-choices-recalled').count(), 0, 'The same drawing in the same tab needs no note');
        return 'A4 portrait 1:50, title, number, monochrome, PDF layers and title block off kept after the check (ribbon and back button), Cancel, Esc and ✕';
      });

      await recordStep('Another tab starts from its own drawing; back on this tab the choices are there', 'New tab › Plot PDF › Esc › tab Plate K3 › Plot PDF', 'Dialog → tab → dialog', async () => {
        await page.keyboard.press('Escape');
        await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName !== 'Plate K3', null, { timeout: 5000 });
        await openPlot();
        assert.equal(await paper().inputValue(), 'A3', 'The new drawing inherited A4');
        assert.notEqual(await scaleBox().inputValue(), '1:50', 'The new drawing inherited 1:50');
        assert.notEqual(await titleBox().inputValue(), 'PLATE K3', 'The new drawing inherited the title');
        assert.equal(await page.getByTestId('plot-choices-recalled').count(), 0, 'A new drawing was told it has old choices');
        await page.keyboard.press('Escape');
        await tab('Plate K3').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Plate K3', null, { timeout: 5000 });
        await openPlot();
        await expectChosen('Other tab and back');
        return 'New tab: A3, its own scale and title; back on Plate K3: A4 portrait 1:50 and all fields';
      });

      await recordStep('Download writes A4 portrait at 1:50 (measured), and the dialog keeps it afterwards', 'Plot PDF › Download Vector PDF', 'Dialog → file → dialog', async () => {
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const [w, h] = mediaMm(pdf.text);
        assert.ok(Math.abs(w - 210) < 0.5 && Math.abs(h - 297) < 0.5, `${pdf.name} is ${w.toFixed(1)} × ${h.toFixed(1)} mm, not A4 portrait`);
        // The 5000 mm edge at 1:50 is 100 mm on paper.
        const long = longestMm(pdf.text);
        assert.ok(Math.abs(long - 100) < 0.2, `The 5 m edge is ${long.toFixed(2)} mm on paper, not 100 mm at 1:50`);
        assert.doesNotMatch(pdf.text, /\(DRAWING TITLE\)/, 'Desk2D\'s title block is printed although it was switched off');
        await openPlot();
        await expectChosen('Download');
        // Tiling is a one-file choice: exporting a tiled PDF (or opening TILEDPLOT) must never leave 1:1 Tiled checked
        // on the next Plot PDF opening, and Plot Scale must stay at 1:50 (never overwritten by Tiled Scale).
        await tiledBox().check();
        await tiledScaleBox().fill('2');
        const tiledPdf = await download(() => page.getByRole('button', { name: /Download Tiled PDF/ }).click());
        assert.ok(tiledPdf.text.includes('/Type /Page'), 'Tiled PDF did not write pages');
        await openPlot();
        assert.equal(await tiledBox().isChecked(), false, '1:1 Tiled / Poster Print stayed ticked after Download Tiled PDF');
        await expectChosen('After Download Tiled PDF');
        await page.keyboard.press('Escape');
        await openCmd('TILEDPLOT');
        await tiledBox().waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await tiledBox().isChecked(), true, 'TILEDPLOT must start with 1:1 Tiled / Poster Print ticked');
        await page.keyboard.press('Escape');
        await openPlot();
        assert.equal(await tiledBox().isChecked(), false, 'Plot PDF stayed tiled after closing TILEDPLOT');
        await expectChosen('After TILEDPLOT');
        await page.keyboard.press('Escape');
        return `${pdf.name}: ${w.toFixed(1)} × ${h.toFixed(1)} mm, 5 m edge = ${long.toFixed(2)} mm, no Desk2D title block; dialog still A4 portrait 1:50, and 1:1 Tiled never sticks`;
      });

      await recordStep('Opened again, the same drawing gets its choices back and says so; another drawing gets none', 'Close tab › Open Plate K3.dxf › Plot PDF › Use the defaults; Open Other plate.dxf', 'Tab → file → dialog', async () => {
        await tab('Plate K3').locator('.doc-tab-close').click();
        await page.waitForFunction(() => !Array.from(document.querySelectorAll('.doc-tab')).some((t) => /Plate K3/.test(t.textContent ?? '')), null, { timeout: 5000 });
        await openFile('Plate K3.dxf', PLATE, 'Plate K3');
        await openPlot();
        await expectChosen('Closed and opened again');
        const note = page.getByTestId('plot-choices-recalled');
        assert.match(await note.innerText(), /last PDF of “Plate K3\.dxf” are back/, 'Opened again, the dialog does not say where the choices come from');
        await page.getByTestId('plot-choices-defaults').click();
        assert.equal(await paper().inputValue(), 'A4', 'Use the defaults did not go back to the suggested A4');
        assert.equal(await orientation().inputValue(), 'landscape', 'Use the defaults did not go back to landscape');
        assert.match(await scaleBox().inputValue(), /^(1:)?20$/, 'Use the defaults did not go back to the suggested 1:20');
        assert.equal(await note.count(), 0, 'The note stays after Use the defaults');
        await page.keyboard.press('Escape');
        await openPlot();
        assert.equal(await orientation().inputValue(), 'landscape', 'Use the defaults was not kept');
        assert.match(await scaleBox().inputValue(), /^(1:)?20$/, 'Use the defaults was not kept');
        await page.keyboard.press('Escape');
        await openFile('Other plate.dxf', PLATE, 'Other plate');
        await openPlot();
        assert.equal(await orientation().inputValue(), 'landscape', 'Another drawing inherited the orientation');
        assert.match(await scaleBox().inputValue(), /^(1:)?20$/, 'Another drawing inherited the scale');
        assert.equal(await page.getByTestId('plot-choices-recalled').count(), 0, 'Another drawing was told about old choices');
        await page.keyboard.press('Escape');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Reopened: A4 portrait 1:50 back with "The choices from your last PDF of “Plate K3.dxf” are back."; Use the defaults → A4/1:20; Other plate.dxf: A4/1:20, no note';
      });

      await recordStep('Each sheet keeps its own choices when switching sheets', 'Sheet 1 › Plot PDF › A2 1:20 › Esc › Sheet 2 › Plot PDF › Sheet 1 › Plot PDF', 'Sheet → dialog → sheet', async () => {
        await ctx.startBlankViaRibbon(page);
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        const sheet = (id, name, paperSize) => ({ id, name, paperSize, orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: true,
          title: name, author: '', drawingNumber: '', revision: '' });
        fixture.document.name = 'Two sheets';
        fixture.document.settings.units = 'mm';
        fixture.document.layouts = [sheet('s1', 'FRONT', 'A3'), sheet('s2', 'SIDE', 'A3')];
        fixture.document.activeSpace = 's1';
        fixture.document.entities = [{ ...base, id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 400, y: 0 } }];
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Two sheets.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Two sheets');
        await openPlot();
        await paper().selectOption('A2');
        await scaleBox().fill('1:20');
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="space-tab-SIDE"]').click();
        await waitRaf(page);
        await openPlot();
        assert.equal(await paper().inputValue(), 'A3', 'Sheet 2 got sheet 1\'s paper');
        assert.equal(await scaleBox().inputValue(), '0', 'Sheet 2 got sheet 1\'s scale');
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="space-tab-FRONT"]').click();
        await waitRaf(page);
        await openPlot();
        assert.equal(await paper().inputValue(), 'A2', 'Sheet 1 lost A2 after switching sheets');
        assert.equal(await scaleBox().inputValue(), '1:20', 'Sheet 1 lost 1:20 after switching sheets');
        await page.keyboard.press('Escape');
        const beforeDownload = await getActiveDoc(page);
        assert.equal(beforeDownload.layouts.find((l) => l.id === 's1').paperSize, 'A3', 'Closing the PDF dialog without Download changed the sheet');
        // On a sheet, Download Tiled PDF must not flip the sheet to tiled; explicit Update Layout Sheet does.
        await openPlot();
        await tiledBox().check();
        await download(() => page.getByRole('button', { name: /Download Tiled PDF/ }).click());
        await openPlot();
        assert.equal(await tiledBox().isChecked(), false, 'Download Tiled PDF on a sheet must not leave 1:1 Tiled ticked');
        assert.equal(await paper().inputValue(), 'A2', 'Sheet 1 lost A2 after Download Tiled PDF');
        assert.equal(await scaleBox().inputValue(), '1:20', 'Sheet 1 lost 1:20 after Download Tiled PDF');
        await tiledBox().check();
        await page.locator('.modal-footer').getByRole('button', { name: /Update Layout Sheet/ }).click();
        await waitRaf(page);
        await openPlot();
        assert.equal(await tiledBox().isChecked(), true, 'A sheet saved with 1:1 Tiled enabled must reopen tiled');
        await page.keyboard.press('Escape');
        const doc = await getActiveDoc(page);
        assert.equal(doc.layouts.find((l) => l.id === 's1').tiledPrint, true, 'Update Layout Sheet must persist tiledPrint on the sheet');
        return 'FRONT: A2 1:20 kept after visiting SIDE (A3, Fit); Download Tiled PDF never sticks tiledPrint on the sheet, while Update Layout Sheet persists it';
      });

      await recordStep('K2: a drawing with its own title block block starts without Desk2D\'s, says why, prints only the customer\'s', 'Open platine.dxf › Plot PDF › Download; tick › Publish PDF', 'File → dialog → file → dialog', async () => {
        await openFile('platine-PL-2207-indA.dxf', CUSTOMER, 'platine-PL-2207-indA');
        await openPlot();
        assert.equal(await tbBox().isChecked(), false, 'Desk2D\'s title block is ticked on a drawing with its own (CARTOUCHE)');
        const hint = page.getByTestId('plot-own-title-block');
        assert.match(await hint.innerText(), /has its own title block \(block “CARTOUCHE”\), so Desk2D's is off/, 'No reason given for the unticked box');
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        assert.ok(pdf.text.includes('(PL-2207)'), 'The customer\'s title block is missing from the PDF');
        assert.doesNotMatch(pdf.text, /\(DRAWING TITLE\)|\(FIT\)|Generated by Desk2D/, 'Desk2D\'s title block is printed next to the customer\'s');
        await openPlot();
        await tbBox().check();
        assert.match(await hint.innerText(), /printed in addition to the drawing's own/, 'Ticking it anyway does not warn');
        await page.keyboard.press('Escape');
        // Esc only changes the PLOT draft. Publish follows a completed model PDF.
        await openCmd('PUBLISH');
        const publishBox = page.getByTestId('sheets-publish-title-block');
        await publishBox.waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await publishBox.isChecked(), false, 'An abandoned draft changed Publish PDF');
        await page.keyboard.press('Escape');
        await openPlot();
        assert.equal(await tbBox().isChecked(), true, 'Esc lost the PLOT draft');
        const optedIn = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        assert.match(optedIn.text, /Generated by Desk2D/);
        await openCmd('PUBLISH');
        assert.equal(await publishBox.isChecked(), true, 'Publish PDF lost the downloaded title-block choice');
        await publishBox.uncheck();
        assert.match(await page.getByTestId('sheets-publish-own-title-block').innerText(), /block “CARTOUCHE”/, 'Publish PDF does not say why');
        const pub = await download(() => page.getByTestId('sheets-publish-btn').click());
        assert.ok(pub.text.includes('(PL-2207)'));
        assert.doesNotMatch(pub.text, /\(DRAWING TITLE\)|Generated by Desk2D/, 'Publish PDF printed Desk2D\'s title block next to the customer\'s');
        await page.keyboard.press('Escape');
        await openPlot();
        assert.equal(await tbBox().isChecked(), false, 'The PDF dialog does not show the choice made in Publish PDF');
        await page.keyboard.press('Escape');
        return `Unticked with "block “CARTOUCHE”"; ${pdf.name} has PL-2207 and no Desk2D labels; ticking warns; Publish shows and shares the choice; ${pub.name} clean`;
      });

      await recordStep('A title block drawn as lines and text is found; a plain drawing keeps Desk2D\'s', 'Open bracket.dxf › Plot PDF; Open Plate K3 › Plot PDF', 'File → dialog', async () => {
        await openFile('bracket-drawn.dxf', DRAWN, 'bracket-drawn');
        await openPlot();
        assert.equal(await tbBox().isChecked(), false, 'Desk2D\'s title block is ticked on a drawing with a title block drawn as lines and text');
        assert.match(await page.getByTestId('plot-own-title-block').innerText(), /drawn with lines and text/, 'No reason given');
        await tbBox().check();
        await page.keyboard.press('Escape');
        await openFile('Plain plate.dxf', PLATE, 'Plain plate');
        await openPlot();
        assert.equal(await tbBox().isChecked(), true, 'A drawing without a title block lost Desk2D\'s');
        assert.equal(await page.getByTestId('plot-own-title-block').count(), 0, 'A drawing without a title block shows a title-block note');
        await page.keyboard.press('Escape');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Drawn title block: unticked, "drawn with lines and text"; plain plate: ticked, no note';
      });
    } finally {
      await context.close();
    }
  },
};
