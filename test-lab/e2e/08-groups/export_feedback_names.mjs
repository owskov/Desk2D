import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eksport-besked-01: mouse-first L3 verification of:
// 1) Concise export summary (filename, format/version, hidden layers / tiled sheet count) LAST in log + Details list;
// 2) Top-bar / File-menu quick export suggests `_export` for opened external drawings (and protects existing files on desktop),
//    without renaming user-named / .f2d drawings or adding extra browser dialogs;
// 3) Distinct PDF filenames per tiled / window / scale / second window print from the same sheet;
// 4) Save As DXF from .f2d clearly states tab binding and DXF limitations, and regular Save never silently changes format;
// G-code filename, format and path/pass counts are covered in exportFeedback.test.ts.

const CUSTOMER_DXF = [
  '0', 'SECTION', '2', 'HEADER',
  '9', '$ACADVER', '1', 'AC1015',
  '9', '$INSUNITS', '70', '4',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER', '70', '5',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'WALLS', '70', '0', '62', '4', '420', '3718648', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'ELECTRIC', '70', '0', '62', '-1', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'HVAC', '70', '0', '62', '-3', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'NOTES', '70', '0', '62', '-5', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'WALLS', '10', '0', '20', '0', '11', '620', '21', '0',
  '0', 'LINE', '8', 'WALLS', '10', '620', '20', '0', '11', '620', '21', '420',
  '0', 'LINE', '8', 'WALLS', '10', '620', '20', '420', '11', '0', '21', '420',
  '0', 'LINE', '8', 'WALLS', '10', '0', '20', '420', '11', '0', '21', '0',
  // Distinct model strokes inside the two plot windows, each measured in the downloaded PDF.
  '0', 'LINE', '8', 'WALLS', '10', '80', '20', '95', '11', '117', '21', '95',
  '0', 'LINE', '8', 'WALLS', '10', '480', '20', '335', '11', '533', '21', '335',
  '0', 'LINE', '8', 'ELECTRIC', '10', '50', '20', '50', '11', '150', '21', '50',
  '0', 'LINE', '8', 'HVAC', '10', '50', '100', '11', '150', '21', '100',
  '0', 'LINE', '8', 'NOTES', '10', '50', '20', '150', '11', '150', '21', '150',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'export_feedback_names',
  title: 'Export summary with details list, safer quick-export names, distinct PDF names, and clear Save As DXF binding',
  commands: ['DWGOUT', 'DXFOUT', 'SVGOUT', 'PLOT', 'TILEDPLOT', 'SAVEAS', 'SAVE'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf, worldToPagePoint, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-expmsg-'));
    const customerDxfPath = path.join(tmp, 'customer-plan.dxf');
    fs.writeFileSync(customerDxfPath, CUSTOMER_DXF);

    try {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      page.setDefaultTimeout(10000);

      try {
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        // Standard download-only browser so quick export never pops an OS picker.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));

        await recordStep(
          'Opened customer file: quick export DWG suggests _export, reports 3 hidden layers, and keeps summary last',
          'Open customer-plan.dxf › Top-bar DWG › Expand Details',
          'Filename _export.dwg + outcome bar + Details list + CLI last line',
          async () => {
            await page.setInputFiles('[data-testid="file-open-input"]', customerDxfPath);
            await page.waitForFunction(
              () => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('customer-plan.dxf'),
              null,
              { timeout: 12000 },
            );
            await waitRaf(page);

            const [dl] = await Promise.all([
              page.waitForEvent('download', { timeout: 12000 }),
              page.locator('.cad-quick-access [data-help-cmd="DWGOUT"], .cad-topbar [data-help-cmd="DWGOUT"], [data-ribbon-cmd="DWGOUT"]').first().click(),
            ]);
            const name = dl.suggestedFilename();
            assert.equal(name, 'customer-plan_export.dwg', `Expected customer-plan_export.dwg, got ${name}`);

            const bar = page.getByTestId('command-outcome-bar');
            await bar.waitFor({ state: 'visible', timeout: 6000 });
            const barText = await bar.innerText();
            assert.ok(barText.includes('customer-plan_export.dwg'), `Outcome bar missing filename: ${barText}`);
            assert.ok(/AC1015|R2000/.test(barText), `Outcome bar missing version: ${barText}`);
            assert.ok(/3 hidden layers included as off/i.test(barText), `Outcome bar missing hidden-layers fact: ${barText}`);

            const detailsBtn = page.getByTestId('outcome-details-btn');
            await detailsBtn.waitFor({ state: 'visible', timeout: 4000 });
            await detailsBtn.click();
            const detailsText = await page.getByTestId('outcome-details-list').innerText();
            assert.ok(detailsText.includes('ELECTRIC') && detailsText.includes('HVAC') && detailsText.includes('NOTES'),
              `Details list missing hidden layer names: ${detailsText}`);

            const lastLog = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.at(-1) ?? '');
            assert.ok(lastLog.includes('customer-plan_export.dwg'), `Last CLI log line must name the file, got: ${lastLog}`);

            return `${name} · bar: "${barText.split('\n')[0].slice(0, 120)}"`;
          },
        );

        await recordStep(
          'PDF prints from the same sheet get distinct names and report 9 sheets at 1:1',
          'Output › Plot › 1:1 Tiled A4 › Plot › Pick window 1 › Plot › Pick window 2',
          '3 distinct PDF filenames + tiled sheet count in summary',
          async () => {
            const openPlot = async () => {
              await clickRibbonTab(page, 'Output');
              await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first().click();
              await waitRaf(page);
            };
            const downloadPdf = async (pages) => {
              const [dl] = await Promise.all([
                page.waitForEvent('download', { timeout: 12000 }),
                page.getByRole('button', { name: /Download (Tiled|Vector) PDF/ }).click(),
              ]);
              const name = dl.suggestedFilename();
              const pdf = fs.readFileSync(await dl.path(), 'latin1');
              assert.ok(/^%PDF-/.test(pdf) && /%%EOF\s*$/.test(pdf), 'Missing PDF header or trailer');
              assert.equal(pdf.match(/\/Type\s*\/Page\b/g)?.length, pages, 'Wrong PDF page count');
              if (pages === 1) {
                const last = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.at(-1));
                assert.ok(last.includes(name) && last.includes('A4 landscape, 1:1, window'), `Unexpected final log: ${last}`);
              }
              return { name, pdf };
            };
            const checkWindow = ({ name, pdf }, marker, other) => {
              const strokes = [...pdf.matchAll(/(-?[\d.]+)\s+(-?[\d.]+)\s+m\s+(-?[\d.]+)\s+(-?[\d.]+)\s+l\s+S\b/g)];
              const hasLine = mm => strokes.some(([, x, y, x2, y2]) =>
                Number(y) === Number(y2) && Math.abs((x2 - x) * 25.4 / 72 - mm) < 0.01);
              assert.ok(hasLine(marker), `Missing ${marker} mm model line from ${name}`);
              assert.ok(!hasLine(other) && !hasLine(-other), `Found the other window's ${other} mm model line in ${name}`);
            };

            // 1) Tiled 1:1 A4 (620x420 mm -> 3x3 = 9 sheets)
            await openPlot();
            await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
            await page.getByRole('combobox', { name: /Orientation/ }).selectOption('landscape');
            const tiledLabel = page.locator('label', { hasText: /1:1 Tiled|Poster Print/i }).locator('input[type="checkbox"]').first();
            if (!(await tiledLabel.isChecked())) await tiledLabel.check();
            await waitRaf(page);
            const { name: tiledName } = await downloadPdf(9);
            assert.ok(tiledName.includes('tiled') && tiledName.includes('3x3') && tiledName.includes('1-1'), `Tiled PDF name unexpected: ${tiledName}`);

            const tiledBar = await page.getByTestId('command-outcome-bar').innerText();
            assert.ok(/9 sheets at 1:1/i.test(tiledBar) && tiledBar.includes(tiledName), `Tiled PDF summary missing 9 sheets at 1:1: ${tiledBar}`);

            // 2) Window print #1 (turn off tiled print, pick window around left half)
            await openPlot();
            if (await tiledLabel.isChecked()) await tiledLabel.uncheck();
            await page.getByRole('textbox', { name: /Plot Scale/ }).fill('1:1');
            await page.getByTestId('plot-area-pick-window').click();
            await waitRaf(page);
            const p1 = await worldToPagePoint(page, 0, 0);
            const p2 = await worldToPagePoint(page, 200, 190);
            await page.mouse.click(p1.x, p1.y);
            await waitRaf(page);
            await page.mouse.click(p2.x, p2.y);
            await waitRaf(page);
            const approveCrop = async () => {
              const consent = page.getByTestId('plot-crop-consent');
              await consent.waitFor({ state: 'visible' });
              assert.ok(!(await consent.isChecked()), 'A new window must not inherit crop consent');
              const download = page.getByRole('button', { name: 'Download Vector PDF' });
              assert.ok(await download.isDisabled(), 'A cropped print must wait for explicit consent');
              await consent.check();
              assert.ok(await download.isEnabled(), 'Crop consent must enable download');
            };
            await approveCrop();
            const first = await downloadPdf(1);
            assert.match(first.name, /^customer-plan_area_1-1_A4(?:_mono)?\.pdf$/);

            // 3) Window print #2 (different window box -> distinct _2 suffix)
            await openPlot();
            await page.getByTestId('plot-area-pick-window').click();
            await waitRaf(page);
            const p3 = await worldToPagePoint(page, 400, 250);
            const p4 = await worldToPagePoint(page, 620, 420);
            await page.mouse.click(p3.x, p3.y);
            await waitRaf(page);
            await page.mouse.click(p4.x, p4.y);
            await waitRaf(page);
            await approveCrop();
            const second = await downloadPdf(1);
            assert.equal(second.name, first.name.replace(/\.pdf$/, '_2.pdf'), 'Second window needs its own numbered PDF');
            assert.ok(first.pdf !== second.pdf, 'Different plot windows produced identical PDF bytes');
            checkWindow(first, 37, 53);
            checkWindow(second, 53, 37);

            return `Tiled=${tiledName}, Win1=${first.name}, Win2=${second.name}`;
          },
        );

        await recordStep(
          'Save As DXF from .f2d states tab binding and DXF limitations; user-named drawing keeps its own name',
          '+ New › Save As MyPlate.f2d › Quick Export DXF › Save As DXF (copy) › Ctrl+S',
          'MyPlate.dxf unchanged, save-as-dxf-notice shown, Ctrl+S stays .f2d',
          async () => {
            await page.getByTestId('ribbon-new').click();
            await waitRaf(page);
            for (const input of ['REC', '0,0', '80,40']) await submitCli(page, input);
            await page.keyboard.press('Escape');

            // Name as MyPlate.f2d via Save As
            await page.getByTestId('cli-input').press('Control+Shift+s');
            await page.getByTestId('save-as-filename-input').fill('MyPlate');
            await page.getByTestId('save-as-fmt-f2d').click();
            const [f2dDl] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.getByTestId('save-as-confirm-btn').click(),
            ]);
            assert.equal(f2dDl.suggestedFilename(), 'MyPlate.f2d');
            await page.getByTestId('file-notice-download-verified').click();
            await page.waitForFunction(
              () => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith('MyPlate.f2d'),
              null,
              { timeout: 8000 },
            );

            // Quick export DXF on user-named .f2d must NOT add _export
            await page.getByTestId('ribbon-file-menu').click();
            const [dxfDl] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.locator('.cad-file-menu [data-help-cmd="DXFOUT"]').click(),
            ]);
            assert.equal(dxfDl.suggestedFilename(), 'MyPlate.dxf', 'User-named .f2d quick export must keep MyPlate.dxf');

            // Save As -> DXF from MyPlate.f2d: notice explains tab binding and DXF limits
            await page.getByTestId('cli-input').press('Control+Shift+s');
            await page.getByTestId('save-as-fmt-dxf').click();
            const dxfNotice = page.getByTestId('save-as-dxf-notice');
            await dxfNotice.waitFor({ state: 'visible', timeout: 4000 });
            const noticeText = await dxfNotice.innerText();
            assert.ok(noticeText.includes('MyPlate.dxf') && /constraint|variable|trace/i.test(noticeText),
              `Save As DXF notice incomplete: ${noticeText}`);

            // Uncheck "Update this tab" -> save copy -> tab stays MyPlate.f2d and Ctrl+S still saves .f2d
            const renameCheckbox = page.locator('[data-testid="save-as-dialog"] input[type="checkbox"]').last();
            await renameCheckbox.uncheck();
            await page.getByTestId('save-as-filename-input').fill('MyPlate-copy');
            const [copyDl] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.getByTestId('save-as-confirm-btn').click(),
            ]);
            assert.equal(copyDl.suggestedFilename(), 'MyPlate-copy.dxf');
            const outcome = await page.getByTestId('command-outcome-bar').innerText();
            assert.ok(outcome.includes('MyPlate-copy.dxf') && outcome.includes('MyPlate.f2d'),
              `Outcome must state tab stayed MyPlate.f2d: ${outcome}`);

            // Regular Ctrl+S must still save .f2d (never silently switch to DXF)
            const [ctrlSDl] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.getByTestId('cli-input').press('Control+s'),
            ]);
            assert.equal(ctrlSDl.suggestedFilename(), 'MyPlate.f2d', `Regular Save must stay .f2d, got ${ctrlSDl.suggestedFilename()}`);

            return 'MyPlate.dxf kept user name; Save As DXF notice + copy left Ctrl+S on MyPlate.f2d';
          },
        );

        await recordStep(
          'Desktop quick export suggests _export and refuses replacing an existing drawing',
          'Desktop stand-in › Open customer-plan.dxf › Top-bar DWG › Keep original path',
          'Suggested customer-plan_export.dwg with saveCopy+newFileOnly; original untouched',
          async () => {
            const desk = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
            try {
              const dp = desk.page;
              const dSetup = dp.locator('.quick-setup');
              if (await dSetup.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
                await dSetup.locator('.btn-secondary').click();
                await dSetup.waitFor({ state: 'detached', timeout: 3000 });
              }
              const original = 'existing target contents';
              await dp.evaluate(original => {
                window.__deskCalls = [];
                window.__deskFiles = { 'customer-plan_export.dwg': original };
                window.__TAURI_INTERNALS__ = {
                  invoke: async (cmd, args = {}) => {
                    if (cmd === 'bind_open_drawing') return false;
                    if (cmd !== 'save_exported_file') return null;
                    const refused = args.newFileOnly === true && Object.hasOwn(window.__deskFiles, args.filename);
                    window.__deskCalls.push({ filename: args.filename, saveCopy: args.saveCopy, newFileOnly: args.newFileOnly, refused });
                    if (refused) throw new Error('Choose a new file name');
                    window.__deskFiles[args.filename] = args.dataBase64;
                    return { saved: true, path: args.filename };
                  },
                };
              }, original);
              await dp.setInputFiles('[data-testid="file-open-input"]', customerDxfPath);
              await dp.waitForFunction(
                () => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('customer-plan.dxf'),
                null,
                { timeout: 12000 },
              );
              await waitRaf(dp);
              await dp.locator('.cad-quick-access [data-help-cmd="DWGOUT"], .cad-topbar [data-help-cmd="DWGOUT"], [data-ribbon-cmd="DWGOUT"]').first().click();
              await dp.waitForFunction(() => (window.__deskCalls?.length ?? 0) === 1, null, { timeout: 8000 });
              await dp.getByTestId('file-notice').filter({ hasText: 'Existing drawings are protected' }).waitFor();
              const [call] = await dp.evaluate(() => window.__deskCalls);
              const existing = await dp.evaluate(() => window.__deskFiles['customer-plan_export.dwg']);
              assert.equal(call.filename, 'customer-plan_export.dwg', `Desktop suggested ${call.filename}`);
              assert.equal(call.saveCopy, true, 'Desktop quick export must pass saveCopy=true');
              assert.equal(call.newFileOnly, true, 'Desktop quick export must pass newFileOnly=true');
              assert.equal(call.refused, true, 'An occupied target must be refused');
              assert.equal(existing, original, 'The occupied file changed');
              assert.equal(desk.guards.telemetry.pageErrors.length, 0, 'Desktop page errors');
              return `Desktop suggested ${call.filename} (saveCopy=${call.saveCopy}, newFileOnly=${call.newFileOnly})`;
            } finally {
              await desk.context.close();
            }
          },
        );

        assert.equal(guards.telemetry.pageErrors.length, 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
