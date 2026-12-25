import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// titelblok-dwg-felter-01: the title-block fields typed in Page Setup (title, drawing no., revision, drawn by) must
// survive Save As DWG / DXF → reopen, twice in a row, on two sheets with different values (æøå, 中文, long text).
// Page Setup shows them again after reopening, and the file carries one title block per filled-in sheet (a block with
// attributes in paper space) so other programs show the text; Desk2D never shows two after reopening.
// Mouse and keyboard only, through the browser's own control of its tab. Synthetic values only.
const LONG = 'Ombygning af kælder og 1. sal med nye bærende vægge, æøå ÆØÅ, 中文图纸说明 — '.repeat(3).trim();
const SHEETS = [
  { tab: 'Layout 1 (A3)', Title: 'Plan æøå 中文图纸', 'Drawing no.': 'TG-中-01', Revision: 'Å', 'Drawn by': 'Søren 李' },
  { tab: 'Layout 2 (A4)', Title: LONG, 'Drawing no.': 'D-0002', Revision: 'B2', 'Drawn by': 'Ann-Kathrin Æbelø' },
];
const FIELDS = ['Title', 'Drawing no.', 'Revision', 'Drawn by'];
const KEYS = { Title: 'title', 'Drawing no.': 'drawingNumber', Revision: 'revision', 'Drawn by': 'author' };

export default {
  id: 'titleblock_dwg_fields',
  title: 'Page Setup title-block fields survive DWG and DXF save → reopen twice; the file has one title block per sheet',
  commands: ['PAGESETUP', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, getActiveDoc, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-titleblock-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      // No file picker: Save As downloads the file (never a Windows dialog).
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const saveAs = async (name, format) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${format}`).click();
        const from = downloads.length;
        await page.getByTestId('save-as-confirm-btn').click();
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          // A save that loses nothing must not ask; answer only the browser's "did the download finish" check.
          const q = await page.getByTestId('confirm-dialog').innerText({ timeout: 100 }).catch(() => '');
          assert(!/Save as DWG\?/.test(q), `Saving the title block must not ask about losses: "${q.slice(0, 300)}"`);
          await confirmFinished();
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, `Save As ${format} did not download`);
        const d = downloads[from];
        const file = path.join(tmp, `${downloads.length}-${d.suggestedFilename()}`);
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return file;
      };
      const openFile = async (file, name) => {
        await page.setInputFiles('[data-testid="file-open-input"]', { name, mimeType: 'application/octet-stream', buffer: fs.readFileSync(file) });
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(n), name, { timeout: 15000 });
        await waitRaf(page);
      };
      const pageSetup = async (tab) => {
        await page.click(`[data-testid="space-tab-${tab}"]`);
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PAGESETUP"]').first().click();
        await page.waitForSelector('[data-testid="sheets-page-setup"]', { timeout: 4000 });
      };
      const input = (label) => page.locator('[data-testid="sheets-page-setup"] label', { hasText: new RegExp(`^${label.replace('.', '\\.')}$`) }).locator('input');
      const closeModal = async () => {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
      };
      const shownInPageSetup = async (sheet) => {
        await pageSetup(sheet.tab);
        const seen = {};
        for (const f of FIELDS) seen[f] = await input(f).inputValue();
        await page.screenshot({ path: path.join(tmp, `pagesetup-${sheet.tab.replace(/\W+/g, '_')}-${Date.now()}.png`) });
        await closeModal();
        return seen;
      };
      const expectSheets = async (label) => {
        const doc = await getActiveDoc(page);
        for (const sheet of SHEETS) {
          const seen = await shownInPageSetup(sheet);
          for (const f of FIELDS) assert(seen[f] === sheet[f], `${label}: Page Setup "${f}" on ${sheet.tab} shows "${seen[f]}", expected "${sheet[f]}"`);
          const layout = doc.layouts.find((l) => l.name === sheet.tab);
          assert(layout && (layout.paperEntities ?? []).length === 0, `${label}: ${sheet.tab} has ${(layout?.paperEntities ?? []).length} extra objects (a second title block?)`);
        }
        const extraBlocks = Object.keys(doc.blocks).filter((n) => /DESK2D_TITLEBLOCK/i.test(n));
        assert(extraBlocks.length === 0, `${label}: title-block blocks left in the drawing: ${extraBlocks.join(', ')}`);
      };

      await recordStep('Fill in the title block on two sheets', 'Sheet tab > Output > Page Setup > type', 'Fields on the sheet', async () => {
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        for (const sheet of SHEETS) {
          await pageSetup(sheet.tab);
          for (const f of FIELDS) {
            await input(f).fill(sheet[f]);
            await input(f).press('Tab');
          }
          await closeModal();
        }
        const doc = await getActiveDoc(page);
        for (const sheet of SHEETS) {
          const l = doc.layouts.find((x) => x.name === sheet.tab);
          for (const f of FIELDS) assert(l[KEYS[f]] === sheet[f], `Typed ${f} did not reach ${sheet.tab}: "${l[KEYS[f]]}"`);
        }
        return 'Both sheets have their own title, drawing no., revision and drawn by';
      });

      for (const [format, rounds] of [['dwg', 2], ['dxf', 2]]) {
        for (let round = 1; round <= rounds; round++) {
          await recordStep(`Save As ${format.toUpperCase()} → reopen, round ${round}`, `Ctrl+Shift+S > ${format.toUpperCase()} > Open the file`, 'Page Setup shows the fields again', async () => {
            const name = `Titelblok-${format}-${round}`;
            const file = await saveAs(name, format);
            const bytes = fs.readFileSync(file);
            const text = bytes.toString('latin1');
            const blocks = (text.match(/DESK2D_TITLEBLOCK_\d+/g) ?? []).filter((v, i, a) => a.indexOf(v) === i).sort();
            assert(JSON.stringify(blocks) === '["DESK2D_TITLEBLOCK_1","DESK2D_TITLEBLOCK_2"]', `The ${format} must hold one title block per sheet, found ${blocks.join(', ')}`);
            await openFile(file, `${name}.${format}`);
            await expectSheets(`${format} round ${round}`);
            return `${path.basename(file)} (${bytes.length} bytes): ${blocks.join(', ')}; Page Setup shows all fields on both sheets, no extra objects`;
          });
        }
      }

      await recordStep('Change a field after reopening and save again', 'Page Setup > Revision > Save As DWG > Open', 'New value, no copies', async () => {
        await pageSetup(SHEETS[0].tab);
        await input('Revision').fill('C');
        await input('Revision').press('Tab');
        await closeModal();
        SHEETS[0].Revision = 'C';
        const file = await saveAs('Titelblok-rettet', 'dwg');
        await openFile(file, 'Titelblok-rettet.dwg');
        await expectSheets('edited');
        return 'Revision C came back; both sheets still have exactly one title block';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
