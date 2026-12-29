// nybegynder-emne-01 (4): a new user with a 600 × 200 mm shelf, two holes and one dimension wants a laser file. In Core,
// Output › Parts, Laser & Nesting only had 2D Nesting, and Export DXF wrote the dimension and both sheets with their
// viewports without a word. Now Laser file (DXF) sits in that group and says what else the DXF would hold, with a clear
// choice. nybegynder-emne-02 (B): Leave them out is the first choice, also on Enter, the question names dimensions,
// the text on the sheet and the sheets in plain words, and Keep them is one click away. After Export DXF the result bar
// says the same and offers Save without them. The drawing itself never changes. Only synthetic geometry; downloads go to a
// temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default {
  id: 'laser_file_dxf',
  title: 'Laser file (DXF) in Core says when dimensions or sheet viewports go into the DXF and lets the user leave them out; Export DXF says it afterwards',
  commands: ['DXFOUT', 'RECTANG', 'CIRCLE', 'DIMLINEAR'],
  async run(ctx) {
    const { assert, recordStep, submitCli, waitRaf, clickRibbonTab, getActiveDoc } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laser-file-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    page.setDefaultTimeout(5000);
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const question = page.getByTestId('confirm-dialog');
      const bar = page.getByTestId('command-outcome-bar');
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        if (/Did the download finish\?/.test(await question.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const takeDownload = async (from) => {
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) { await confirmFinished(); await page.waitForTimeout(100); }
        assert(downloads.length > from, 'A file must be downloaded');
        const d = downloads[from];
        const file = path.join(tmp, String(from), d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return fs.readFileSync(file, 'utf8');
      };
      const asked = async (ms) => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          const text = await question.innerText({ timeout: 100 }).catch(() => '');
          if (text && !/Did the download finish\?/.test(text)) return text;
          await page.waitForTimeout(100);
        }
        return '';
      };
      const count = (dxf, name) => (dxf.match(new RegExp(`\\r?\\n\\s*0\\r?\\n${name}\\r?\\n`, 'g')) ?? []).length;
      const unchanged = async () => {
        const doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'dimension').length === 1 && doc.layouts.length === 2,
          'The drawing itself lost its dimension or its sheets');
      };
      const laserBtn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: 'Laser file (DXF)' }).first();

      await ctx.startBlankViaRibbon(page);
      for (const t of ['RECTANG', '0,0', '600,200', 'CIRCLE', '100,100', '4', 'CIRCLE', '500,100', '4', 'DIMLINEAR', '0,0', '600,0', '300,-30']) {
        await submitCli(page, t);
        await waitRaf(page);
      }
      await page.keyboard.press('Escape');
      const start = await getActiveDoc(page);
      assert(start.entities.filter((e) => e.type === 'circle').length === 2 && start.entities.filter((e) => e.type === 'dimension').length === 1,
        'The shelf should have two holes and one dimension');

      await recordStep('Find the laser file', 'Output › Parts, Laser & Nesting', 'Core, 1280 px', async () => {
        await clickRibbonTab(page, 'Output');
        await laserBtn.waitFor({ state: 'visible' }).catch(() => { throw new Error('No Laser file (DXF) on the Output tab in Core'); });
        const group = laserBtn.locator('xpath=ancestor::div[contains(concat(" ",@class," ")," ribbon-group ")][1]');
        const title = (await group.locator('.ribbon-group-title').innerText()).trim();
        assert(title === 'Parts, Laser & Nesting', `The group is called "${title}"`);
        assert(/Laser file \(DXF\)/.test(await laserBtn.innerText()), 'The button does not say Laser file (DXF)');
        assert(/layers/i.test(await laserBtn.getAttribute('title') ?? ''), 'The tooltip must explain layer selection');
        await laserBtn.scrollIntoViewIfNeeded();
        const box = await laserBtn.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= 1280, 'The button is cut off at 1280 px');
        return title;
      });

      await recordStep('Laser file: Enter leaves them out', 'Laser file (DXF) › Enter', 'Mouse + Enter', async () => {
        const from = downloads.length;
        await laserBtn.click();
        const text = await asked(4000);
        assert(/dimensions \(1\)/.test(text) && !/sheet/i.test(text),
          `The question does not say in plain words what comes along: "${text.slice(0, 300)}"`);
        assert(/cut them as lines/.test(text) && /drawing stays as it is/.test(text),
          `The question does not say what is left out and that the drawing stays: "${text.slice(0, 300)}"`);
        assert(!/viewport|paper space/i.test(text) && !/\bDIMENSION\b/.test(text), `The question uses technical words: "${text.slice(0, 300)}"`);
        const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(focused === 'confirm-dialog-confirm' && /Leave them out/.test(await page.getByTestId('confirm-dialog-confirm').innerText()),
          `The first choice must be Leave them out, focus is on "${focused}"`);
        assert(/Keep them/.test(await page.getByTestId('confirm-dialog-secondary').innerText()), 'Keep them is not one click away');
        await page.keyboard.press('Enter');
        const dxf = await takeDownload(from);
        assert(count(dxf, 'DIMENSION') === 0 && count(dxf, 'VIEWPORT') === 0, 'The laser file still holds a dimension or a viewport');
        assert(count(dxf, 'CIRCLE') === 2 && count(dxf, 'LWPOLYLINE') + count(dxf, 'POLYLINE') >= 1, 'The laser file lost the shelf or its holes');
        await bar.waitFor();
        assert(/without dimensions and sheets/.test(await bar.innerText()), 'No visible confirmation after the laser file');
        await unchanged();
        return 'Enter: no DIMENSION, no VIEWPORT, 2 holes kept';
      });

      await recordStep('Laser file: keep them is one click away', 'Laser file (DXF) › Keep them', 'Mouse', async () => {
        const from = downloads.length;
        await laserBtn.click();
        await asked(4000);
        await page.getByTestId('confirm-dialog-secondary').click();
        const dxf = await takeDownload(from);
        assert(count(dxf, 'DIMENSION') === 1 && count(dxf, 'VIEWPORT') > 0, 'Keep them did not keep the dimension and the sheets');
        await unchanged();
        return 'Keep them: DIMENSION and VIEWPORT written';
      });

      await recordStep('Laser file: cancel', 'Laser file (DXF) › Cancel', 'Mouse', async () => {
        const from = downloads.length;
        await laserBtn.click();
        await asked(4000);
        await page.getByTestId('confirm-dialog-cancel').click();
        await page.waitForTimeout(800);
        assert(downloads.length === from, 'Cancel saved a file');
        return 'nothing saved';
      });

      await recordStep('Export DXF says it afterwards', 'Output › Export DXF › Save without them', 'Mouse', async () => {
        const from = downloads.length;
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DXFOUT"]').first().click();
        const full = await takeDownload(from);
        assert(count(full, 'DIMENSION') === 1 && count(full, 'VIEWPORT') > 0, 'Export DXF changed what it writes');
        const offer = page.getByTestId('outcome-dxf-without-extras-btn');
        await offer.waitFor({ timeout: 3000 }).catch(() => { throw new Error('Export DXF did not say that dimensions and sheets came along'); });
        const text = await bar.innerText();
        assert(text.includes(downloads[from].suggestedFilename()) && /DXF AC10\d\d/.test(text), `Laser guidance hid the DXF receipt: "${text}"`);
        assert(/dimensions \(1\)/.test(text) && /viewports \(2\)/.test(text), `The result bar does not say what came along: "${text}"`);
        await offer.click();
        const laser = await takeDownload(from + 1);
        assert(count(laser, 'DIMENSION') === 0 && count(laser, 'VIEWPORT') === 0, 'Save without them still wrote them');
        await unchanged();
        return 'Export DXF unchanged; Save without them gives the laser file';
      });

      await recordStep('Shelf in a block', 'Select all › BLOCK › SHELF › Laser file (DXF)', 'Count the dimension and omit its graphics', async () => {
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'BLOCK');
        await page.locator('label:has-text("Block Name") input').fill('SHELF');
        await page.locator('.modal-card button.btn-primary').first().click();
        await page.locator('.modal-card').waitFor({ state: 'detached' });
        await clickRibbonTab(page, 'Output');
        const from = downloads.length;
        await laserBtn.click();
        assert(/dimensions \(1\)/.test(await asked(4000)), 'SHELF dimension missing from count');
        await page.getByTestId('confirm-dialog-confirm').click();
        const dxf = await takeDownload(from);
        for (const kind of ['DIMENSION', 'TEXT', 'LINE', 'VIEWPORT']) assert(!count(dxf, kind), kind + ' in laser file');
        assert(count(dxf, 'INSERT') === 1 && count(dxf, 'CIRCLE') === 2 && count(dxf, 'LWPOLYLINE') === 1, 'Shelf geometry changed');
        assert((await getActiveDoc(page)).blocks.SHELF.entities.some(e => e.type === 'dimension'), 'SHELF changed');
        return '1 insert, 1 shelf, 2 holes, no dimension graphics';
      });

      await recordStep('Automatic sheets only', 'Laser file (DXF)', 'Mouse', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const t of ['RECTANG', '0,0', '600,200']) await submitCli(page, t);
        await clickRibbonTab(page, 'Output');
        const from = downloads.length;
        await laserBtn.click();
        const dxf = await takeDownload(from);
        assert(count(dxf, 'VIEWPORT') === 0 && count(dxf, 'LWPOLYLINE') === 1, 'Expected only the part');
        assert((await getActiveDoc(page)).layouts.length === 2, 'The original lost its two sheets');
        return 'Automatic download without sheet viewports';
      });

      await recordStep('An open path beside a part', 'Laser file (DXF) > Cancel or Whole drawing', 'No implicit download', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const t of ['RECTANG', '0,0', '80,40', 'LINE', '0,50', '80,50']) await submitCli(page, t);
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        const from = downloads.length;
        await laserBtn.click();
        const text = await asked(4000);
        assert(text.includes('Nothing is selected') && text.includes('open paths') && text.includes('Whole drawing'), text);
        assert(await page.getByTestId('confirm-dialog-cancel').evaluate(b => b === document.activeElement), 'Cancel should be focused');
        await page.keyboard.press('Escape');
        await question.waitFor({ state: 'hidden' });
        assert(downloads.length === from, 'Dismissed laser export wrote a file');
        await laserBtn.click();
        await page.getByTestId('confirm-dialog-confirm').click();
        const file = await takeDownload(from);
        assert(count(file, 'LWPOLYLINE') === 1 && count(file, 'LINE') === 1, 'Whole drawing must keep the open path');
        await page.keyboard.press('Control+a');
        for (const [option, lines] of [['including', 1], ['without', 0]]) {
          const index = downloads.length;
          await laserBtn.click();
          const prompt = await asked(4000);
          const save = page.getByTestId('confirm-dialog-confirm');
          assert(prompt.includes('Open paths 1') && prompt.includes('Open paths 0'), prompt);
          assert(await save.isDisabled() && downloads.length === index, 'Must choose whether to include the line');
          await question.getByRole('radio', { name: new RegExp('Selection ' + option) }).check();
          await save.click();
          const selected = await takeDownload(index);
          assert(count(selected, 'LWPOLYLINE') === 1 && count(selected, 'LINE') === lines, 'Wrong open path choice');
        }
        return 'Escape cancelled, whole and both explicit selection choices verified';
      });

      await recordStep('One selected outline', 'Laser file (DXF) > Only the selected part', 'Scope and extras in one question', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const t of ['RECTANG', '0,0', '600,200', 'CIRCLE', '100,100', '4', 'CIRCLE', '500,100', '4',
          'DIMLINEAR', '0,0', '600,0', '300,-30', 'RECTANG', '700,0', '800,100', 'CIRCLE', '750,50', '12', 'ZOOM', 'E']) await submitCli(page, t);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        const pos = await page.evaluate(() => window.__DESK2D_TEST__.worldToScreen(300, 200, 0));
        await page.mouse.click(vp.x + pos.x, vp.y + pos.y);
        await waitRaf(page);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds)).length === 1, 'Select one edge');
        await clickRibbonTab(page, 'Output');
        const from = downloads.length;
        await laserBtn.click();
        const text = await asked(4000);
        assert(text.includes('Only the selected part (1)') && text.includes('Whole drawing (2)'), text);
        assert(text.includes('2 holes inside the selected parts') && text.includes('dimensions (1)'), text);
        const extras = question.getByRole('checkbox', { name: 'Keep them', exact: true });
        assert(await extras.isChecked() === false, 'Leave out extras by default');
        await page.keyboard.press('Enter');
        const file = await takeDownload(from);
        assert(count(file, 'LWPOLYLINE') === 1 && count(file, 'CIRCLE') === 2 && !count(file, 'DIMENSION'), 'Wrong contents');
        assert((await bar.innerText()).includes('Parts: 1. Holes: 2.'), 'The visible result must count parts and holes');
        await laserBtn.click();
        await extras.check();
        await page.getByTestId('confirm-dialog-secondary').click();
        const all = await takeDownload(from + 1);
        assert(count(all, 'LWPOLYLINE') === 2 && count(all, 'CIRCLE') === 3 && count(all, 'DIMENSION') === 1, 'Whole drawing with dimensions');
        await page.keyboard.press('Escape');
        return '1 of 2 parts, 2 of 3 holes, then both with dimensions';
      });

      await recordStep('Drawing layers', 'Laser file (DXF) > Whole drawing', 'Check actual paths and the saved message', async () => {
        const layer = (name, color, plot) => [0, 'LAYER', 2, name, 70, 0, 62, color, 290, plot];
        const line = (name, y) => [0, 'LINE', 8, name, 10, 0, 20, y, 11, 80, 21, y];
        const buffer = Buffer.from([0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER',
          ...layer('CUT', 1, 1), ...layer('SCORE', 5, 0), ...layer('GUIDE', -4, 1), 0, 'ENDTAB', 0, 'ENDSEC',
          0, 'SECTION', 2, 'ENTITIES', ...line('CUT', 0), ...line('SCORE', 20), ...line('GUIDE', 40),
          0, 'ENDSEC', 0, 'EOF', ''].join('\n'));
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Paths.dxf', mimeType: 'application/dxf', buffer });
        await page.locator('.doc-tab.active').filter({ hasText: 'Paths' }).waitFor();
        await clickRibbonTab(page, 'Output');
        const from = downloads.length;
        await laserBtn.click();
        const check = name => question.getByRole('checkbox', { name });
        assert(await check('CUT').isChecked() && !await check('SCORE').isChecked() && !await check('GUIDE').isChecked(),
          'Hidden and non-plotting layers must start unchecked');
        await page.getByTestId('confirm-dialog-confirm').click();
        const file = await takeDownload(from);
        assert(count(file, 'LINE') === 1 && /\n8\r?\nCUT\r?\n/.test(file), 'Expected only the CUT path');
        assert(!/prepared for laser|ordinary drawing file/i.test(await page.locator('body').innerText()), 'Incorrect laser status');
        await laserBtn.click();
        await check('CUT').uncheck();
        assert(await page.getByTestId('confirm-dialog-confirm').isDisabled(), 'Empty export must be blocked');
        const inactive = await page.getByTestId('confirm-dialog-confirm').evaluate(b => {
          const style = getComputedStyle(b);
          return style.cursor === 'not-allowed' && Number(style.opacity) < 1;
        });
        assert(inactive, 'Disabled laser export must look inactive');
        await check('SCORE').check();
        await page.getByTestId('confirm-dialog-confirm').click();
        const score = await takeDownload(from + 1);
        assert(count(score, 'LINE') === 1 && /\n8\r?\nSCORE\r?\n/.test(score), 'Expected only the chosen SCORE path');
        assert((await getActiveDoc(page)).entities.length === 3, 'Export mutated the original');
        return 'CUT by default, then SCORE only';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
