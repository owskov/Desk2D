import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// maal-paa-valgt-lag-01 (K6, finde-ux-20261225-0321): a drawing with one dimension layer per scale. MAAL2 holds the
// dimensions of the 1:2 detail and is frozen on the 1:10 sheet; MAAL10 is empty and current. Before the fix every new
// dimension went to MAAL2, so it was missing on the 1:10 sheet and the app only said so in the history. Now an empty
// current layer is used; a layer chosen in Dim Styles is used and said on screen with one click to move it; the
// choice is saved as DIMLAYER in the DXF; both sheets print with their own dimensions. Synthetic drawing only;
// downloads go to a temporary folder.

const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
const layer = (name, patch) => ({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...patch });
const SHEET_10 = 'Plan 1-10';
const SHEET_2 = 'Detail 1-2';
const viewport = (id, scale, frozenLayers) => ({ id, x: 40, y: 40, width: 300, height: 200, camera: { x: 68, y: 30, zoom: 1 }, scale, locked: false, frozenLayers });
const sheet = (id, name, vp) => ({ id, name, paperSize: 'A3', orientation: 'landscape', scale: 1, monochrome: false,
  showTitleBlock: false, title: name.toUpperCase(), author: '', drawingNumber: '', revision: '', viewports: [vp] });

/** Dimension texts written in a PDF content stream (`Tm (text) Tj`), numbers only, without trailing zeros. */
const pdfNumbers = (text) => new Set([...text.matchAll(/Tm \(([^)]*)\) Tj/g)]
  .map((m) => m[1].replace(/^R/, '').replace(',', '.'))
  .filter((s) => /^\d+(?:\.\d+)?$/.test(s))
  .map((s) => String(Number(s))));

/** Pairs of group code and value in a DXF text. */
const dxfPairs = (text) => {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1]]);
  return pairs;
};

export default {
  id: 'dim_layer_choice',
  title: 'New dimensions go on the empty current dimension layer; a layer chosen in Dim Styles is said on screen with one-click move; DIMLAYER is saved; two sheets at 1:10 and 1:2 print their own dimensions',
  commands: ['DIMLINEAR', 'DIMRADIUS', 'DIMSTYLE', 'SAVEAS', 'PLOT', 'PUBLISH'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, getActiveDoc, waitRaf, worldToPagePoint } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-maallag-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    try {
      await ctx.startBlankViaRibbon(page);
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const clickCmd = async (cmd, tab) => {
        await clickRibbonTab(page, tab);
        const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
        await btn.waitFor({ state: 'visible', timeout: 4000 });
        await btn.click();
        await waitRaf(page);
      };
      const clickWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y, { steps: 3 });
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const download = async (action) => {
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
        const bytes = fs.readFileSync(await dl.path());
        return { name: dl.suggestedFilename(), bytes, text: bytes.toString('latin1') };
      };
      const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
      const moveBtn = () => page.getByTestId('outcome-dim-layer-move-btn');
      const bar = () => page.getByTestId('command-outcome-bar');

      // The drawing: a 137 × 60 plate with a Ø15 hole on GEO, the 1:2 detail dimension (61) on MAAL2, MAAL10 empty and
      // current. Sheet 1:10 freezes MAAL2, sheet 1:2 freezes MAAL10.
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = 'Bracket two scales';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      delete fixture.document.settings.dimLayer;
      fixture.document.layers = [...fixture.document.layers.filter((l) => !['GEO', 'MAAL2', 'MAAL10'].includes(l.name)),
        layer('GEO'), layer('MAAL2', { color: '#ff3b30' }), layer('MAAL10', { color: '#30d158' })];
      fixture.document.currentLayer = 'MAAL10';
      fixture.document.layouts = [sheet('layout-10', SHEET_10, viewport('vp10', 10, ['MAAL2'])), sheet('layout-2', SHEET_2, viewport('vp2', 2, ['MAAL10']))];
      fixture.document.entities = [
        { ...base, id: 'plate', type: 'polyline', layer: 'GEO', closed: true, vertices: [{ x: 0, y: 0 }, { x: 137, y: 0 }, { x: 137, y: 60 }, { x: 0, y: 60 }] },
        { ...base, id: 'hole', type: 'circle', layer: 'GEO', center: { x: 100, y: 30 }, radius: 7.5 },
        { ...base, id: 'old61', type: 'dimension', layer: 'MAAL2', dimType: 'linear', p1: { x: 0, y: 60 }, p2: { x: 61, y: 60 }, textPos: { x: 30, y: 72 } },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'Bracket two scales.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Bracket two scales');
      await ctx.submitCli(page, 'ZOOM');
      await ctx.submitCli(page, 'E');
      await waitRaf(page);

      await recordStep('A new dimension goes on the empty current dimension layer', 'Annotate › Linear › click 0,0 › 137,0 › below', 'Mouse on canvas', async () => {
        const doc = await getActiveDoc(page);
        assert(doc.currentLayer === 'MAAL10', `Current layer ${doc.currentLayer}`);
        await clickCmd('DIMLINEAR', 'Annotate');
        await clickWorld(0, 0);
        await clickWorld(137, 0);
        await clickWorld(68, -8);
        const all = await dims();
        const added = all.find((d) => d.id !== 'old61');
        assert(all.length === 2 && added, `Dimensions after DIMLINEAR: ${all.length}`);
        assert(added.layer === 'MAAL10', `The new dimension went on "${added.layer}", not the current layer MAAL10`);
        assert(Math.abs(Math.hypot(added.p2.x - added.p1.x, added.p2.y - added.p1.y) - 137) < 1e-6, `Measured ${JSON.stringify([added.p1, added.p2])}`);
        assert((await moveBtn().count()) === 0, 'A move button is offered for a dimension already on the current layer');
        assert(all.find((d) => d.id === 'old61').layer === 'MAAL2', 'The existing dimension changed layer');
        await page.keyboard.press('Escape');
        return 'DIMLINEAR 137 on MAAL10 (current); old 61 stays on MAAL2; no move button';
      });

      await recordStep('Dim Styles: choose the layer for new dimensions', 'Annotate › Dim Style › Layer for new dimensions = MAAL2', 'Mouse', async () => {
        await clickCmd('DIMSTYLE', 'Annotate');
        const panel = page.locator('[data-tool-panel="styles"]');
        await panel.waitFor({ timeout: 4000 });
        const choice = panel.getByTestId('dim-layer-choice');
        await choice.scrollIntoViewIfNeeded();
        assert((await choice.inputValue()) === '', `The choice does not start on Automatic: "${await choice.inputValue()}"`);
        const options = await choice.locator('option').allInnerTexts();
        assert(options[0] === 'Automatic' && options[1] === 'Current layer' && options.includes('MAAL2') && options.includes('MAAL10'), `Options: ${options.join(' | ')}`);
        await choice.selectOption('MAAL2');
        await waitRaf(page);
        assert((await getActiveDoc(page)).settings.dimLayer === 'MAAL2', 'The choice is not saved in the drawing');
        const hint = await panel.getByTestId('dim-layer-choice-hint').innerText();
        assert(/whichever layer is current/.test(hint), `Hint: ${hint}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `Options: ${options.slice(0, 4).join(', ')}…; saved MAAL2; hint "${hint}"`;
      });

      await recordStep('A dimension on the chosen layer is said on screen and moves to the current layer in one click', 'Annotate › Radius › hole › Move to current layer › Ctrl+Z', 'Mouse + keyboard', async () => {
        await clickCmd('DIMRADIUS', 'Annotate');
        await clickWorld(107.5, 30);
        await clickWorld(122, 45);
        await waitRaf(page);
        const radius = (await dims()).find((d) => d.dimType === 'radius');
        assert(radius, 'No radius dimension was placed');
        assert(radius.layer === 'MAAL2', `The radius went on "${radius.layer}", not the chosen MAAL2`);
        await bar().waitFor({ state: 'visible', timeout: 4000 });
        const said = await bar().innerText();
        assert(/Placed on layer "MAAL2", chosen for new dimensions in Dim Styles \(current layer: "MAAL10"\)/.test(said), `Outcome bar: ${said}`);
        await moveBtn().waitFor({ state: 'visible', timeout: 3000 });
        await moveBtn().click();
        await waitRaf(page);
        const moved = (await dims()).find((d) => d.id === radius.id);
        assert(moved.layer === 'MAAL10', `After Move to current layer: ${moved.layer}`);
        assert(/Moved 1 dimension to the current layer "MAAL10"/.test(await bar().innerText()), `Outcome after move: ${await bar().innerText()}`);
        assert((await dims()).find((d) => d.id === 'old61').layer === 'MAAL2', 'The move touched the old dimension');
        await page.mouse.move(10, 10);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = (await dims()).find((d) => d.id === radius.id);
        assert(undone && undone.layer === 'MAAL2', `One Ctrl+Z did not undo only the move: ${undone?.layer}`);
        return 'R7.5 on MAAL2 with note + button on screen; click → MAAL10; Ctrl+Z → MAAL2 (detail dimension kept)';
      });

      await recordStep('The choice is saved as DIMLAYER in the DXF', 'Ctrl+Shift+S › DXF', 'Keyboard + mouse', async () => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Bracket two scales');
        await page.getByTestId('save-as-fmt-dxf').click();
        const dxf = await download(async () => {
          await page.getByTestId('save-as-confirm-btn').click();
          const dialog = page.getByTestId('confirm-dialog');
          if (await dialog.waitFor({ timeout: 1500 }).then(() => true, () => false)) await page.getByTestId('confirm-dialog-confirm').click();
        });
        const pairs = dxfPairs(dxf.text);
        const at = pairs.findIndex(([c, v]) => c === '3' && v === 'DIMLAYER');
        const varAt = pairs.findIndex(([c, v]) => c === '0' && v === 'DICTIONARYVAR');
        assert(at > 0 && varAt > 0, `${dxf.name}: no DIMLAYER variable`);
        const value = pairs.slice(varAt + 1).find(([c]) => c === '1')?.[1];
        assert(value === 'MAAL2', `${dxf.name}: DIMLAYER = ${value}`);
        assert(pairs.some(([c, v]) => c === '3' && v === 'AcDbVariableDictionary'), `${dxf.name}: no AcDbVariableDictionary`);
        return `${dxf.name}: AcDbVariableDictionary › DIMLAYER = ${value}`;
      });

      const plotSheet = async (name) => {
        await page.getByTestId(`space-tab-${name}`).click();
        await page.waitForFunction((n) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return s.activeSpace !== 'model';
        }, name);
        await waitRaf(page);
        await clickCmd('PLOT', 'Output');
        await page.getByRole('button', { name: /Download Vector PDF/ }).waitFor({ state: 'visible' });
        return download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
      };

      await recordStep('Sheet 1:10 prints the new MAAL10 dimension, not the 1:2 detail dimensions', `${SHEET_10} › Output › Plot PDF`, 'Mouse → file', async () => {
        const pdf = await plotSheet(SHEET_10);
        const numbers = pdfNumbers(pdf.text);
        assert(numbers.has('137'), `${pdf.name}: the 137 dimension is missing on the 1:10 sheet (texts ${[...numbers].join(', ')})`);
        assert(!numbers.has('61') && !numbers.has('7.5'), `${pdf.name}: the MAAL2 dimensions print on the 1:10 sheet (texts ${[...numbers].join(', ')})`);
        return `${pdf.name}: ${[...numbers].join(', ')}`;
      });

      await recordStep('Sheet 1:2 prints the MAAL2 detail dimensions, not the 1:10 dimension', `${SHEET_2} › Output › Plot PDF`, 'Mouse → file', async () => {
        const pdf = await plotSheet(SHEET_2);
        const numbers = pdfNumbers(pdf.text);
        assert(numbers.has('61') && numbers.has('7.5'), `${pdf.name}: the detail dimensions are missing on the 1:2 sheet (texts ${[...numbers].join(', ')})`);
        assert(!numbers.has('137'), `${pdf.name}: the MAAL10 dimension prints on the 1:2 sheet (texts ${[...numbers].join(', ')})`);
        return `${pdf.name}: ${[...numbers].join(', ')}`;
      });

      await recordStep('Publish PDF of both sheets: two pages', 'Output › Publish PDF › both sheets', 'Mouse → file', async () => {
        await clickCmd('PUBLISH', 'Output');
        const dlg = page.getByTestId('sheets-publish');
        await dlg.waitFor({ timeout: 4000 });
        for (const box of await dlg.locator('input[type="checkbox"]').all()) {
          const label = await box.evaluate((el) => el.closest('label, tr, li, div')?.textContent ?? '');
          if (label.includes(SHEET_10) || label.includes(SHEET_2)) await box.check();
        }
        const pdf = await download(() => page.getByTestId('sheets-publish-btn').click());
        const pages = (pdf.text.match(/\/Type\s*\/Page[^s]/g) || []).length;
        assert(pages === 2, `${pdf.name}: ${pages} pages, expected 2`);
        const numbers = pdfNumbers(pdf.text);
        assert(['137', '61', '7.5'].every((n) => numbers.has(n)), `${pdf.name}: texts ${[...numbers].join(', ')}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `${pdf.name}: ${pages} pages with ${[...numbers].join(', ')}`;
      });

      await recordStep('Automatic again: the next dimension follows the rule, no move button', 'Model › Dim Style › Automatic › Linear', 'Mouse', async () => {
        await page.getByTestId('space-tab-model').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model');
        await clickCmd('DIMSTYLE', 'Annotate');
        const choice = page.locator('[data-tool-panel="styles"]').getByTestId('dim-layer-choice');
        await choice.scrollIntoViewIfNeeded();
        await choice.selectOption('');
        await waitRaf(page);
        assert((await getActiveDoc(page)).settings.dimLayer === undefined, 'Automatic left a layer in the drawing');
        await page.keyboard.press('Escape');
        await clickCmd('DIMLINEAR', 'Annotate');
        await clickWorld(137, 0);
        await clickWorld(137, 60);
        await clickWorld(145, 30);
        const latest = (await dims()).at(-1);
        assert(latest.layer === 'MAAL10', `With Automatic the dimension went on "${latest.layer}"`);
        assert((await moveBtn().count()) === 0, 'A move button is offered for a dimension on the current layer');
        await page.keyboard.press('Escape');
        return 'Automatic saved (no dimLayer); DIMLINEAR 60 on MAAL10';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
