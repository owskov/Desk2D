// dxf-besked-erstattet-01: opening a DXF or DWG says in one line what reading it replaced (linetypes Desk2D does not
// have, SOLID/TRACE/3DFACE as solid-fill hatches, polyface meshes, hatch patterns), in the UI language, without a dialog,
// and says nothing for a file where nothing was replaced. XATTACH, pasting DXF text, the sheet set, Split Parts and opening several files at once say it too.
// All files are synthetic.
import { selectLanguage } from '../select-language.mjs';

const dxf = (...items) => items.map(String).join('\n') + '\n';
const SITE = dxf(
  0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER',
  0, 'LAYER', 2, 'PIPES', 70, 0, 62, 1, 6, 'GAS_LINE',
  0, 'ENDTAB', 0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, 'PIPES', 10, 0, 20, 0, 11, 100, 21, 0,
  0, 'LINE', 8, '0', 6, 'ACAD_ISO02W100', 10, 0, 20, 20, 11, 100, 21, 20,
  0, 'SOLID', 8, '0', 10, 0, 20, 40, 11, 20, 21, 40, 12, 0, 22, 60, 13, 20, 23, 60,
  0, 'ENDSEC', 0, 'EOF',
);
const CLEAN = dxf(
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, '0', 6, 'DASHED', 10, 0, 20, 0, 11, 100, 21, 0,
  0, 'CIRCLE', 8, '0', 10, 50, 20, 40, 40, 20,
  0, 'ENDSEC', 0, 'EOF',
);
const file = (name, text) => ({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
const SITE_EN = 'Replaced when reading "site.dxf": linetypes GAS_LINE → CONTINUOUS (1 layer); ACAD_ISO02W100 → DASHED (1 object);'
  + ' 1 SOLID object → solid-fill hatch. Save writes them this way.';
const SITE_DA = 'Erstattet ved indlæsning af "site.dxf": stregtyper GAS_LINE → CONTINUOUS (1 lag); ACAD_ISO02W100 → DASHED (1 objekt);'
  + ' 1 SOLID-objekt → udfyldt skravering. Når du gemmer, skrives de sådan.';

export default {
  id: 'open_replacements',
  title: 'Opening a DXF says in one line what was replaced, in the UI language; nothing for a clean file; XATTACH, paste, Sheet Set and Split Parts too',
  commands: ['OPEN', 'XATTACH', 'PASTECLIP', 'SHEETSET', 'SPLITPARTS'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    try {
      const history = () => page.getByTestId('cli-history').locator('.cli-log-line').allInnerTexts();
      const pick = async (button, files) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), button.click()]);
        await chooser.setFiles(files);
      };
      const waitLine = (pattern) => page.getByTestId('cli-history').locator('.cli-log-line').filter({ hasText: pattern }).last()
        .waitFor({ timeout: 8000 });

      await recordStep('Open a DXF with linetypes and a SOLID Desk2D does not have', 'Ribbon > Open', 'One line in the history, no dialog', async () => {
        await pick(page.getByTestId('ribbon-open'), [file('site.dxf', SITE)]);
        await waitLine('Replaced when reading "site.dxf"');
        await waitRaf(page);
        const lines = await history();
        const at = lines.findIndex((l) => l.startsWith('Opened "site.dxf"'));
        assert(at >= 0 && lines[at + 1] === SITE_EN, `The line after "Opened" must say what was replaced: ${JSON.stringify(lines.slice(-3))}`);
        assert(lines.filter((l) => l.startsWith('Replaced when reading')).length === 1, 'One line, not one per object');
        assert(await page.locator('.modal-card, [role="dialog"]').count() === 0, 'The note must not open a dialog that blocks the work');
        const doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'PIPES')?.linetype === 'CONTINUOUS', 'The note must match the drawing (PIPES is CONTINUOUS)');
        assert(doc.entities.some((e) => e.type === 'hatch'), 'The SOLID must be a hatch, as the note says');
        // The drawing can be worked on right away: a command typed now runs.
        await page.getByTestId('cli-input').fill('LINE');
        await page.getByTestId('cli-input').press('Enter');
        await page.keyboard.press('Escape');
        return lines[at + 1];
      });

      await recordStep('The same line in Danish', 'Status bar > Language > Dansk', 'History in the UI language', async () => {
        await selectLanguage(page, 'da');
        await waitRaf(page);
        const lines = await history();
        assert(lines.includes(SITE_DA), `The line must be shown in Danish: ${JSON.stringify(lines.filter((l) => l.includes('site.dxf')))}`);
        await selectLanguage(page, 'en');
        return SITE_DA;
      });

      await recordStep('Open a DXF where nothing is replaced', 'Ribbon > Open', 'No note', async () => {
        await pick(page.getByTestId('ribbon-open'), [file('clean.dxf', CLEAN)]);
        await waitLine('Opened "clean.dxf"');
        await waitRaf(page);
        const lines = await history();
        assert(!lines.some((l) => l.includes('Replaced when reading "clean.dxf"')), 'Nothing replaced: no note');
        return 'Opened "clean.dxf" with no note';
      });

      await recordStep('Open two files at once', 'Ribbon > Open (2 files)', 'Each file says its own', async () => {
        await pick(page.getByTestId('ribbon-open'), [file('a-site.dxf', SITE), file('b-clean.dxf', CLEAN)]);
        await waitLine('Opened "b-clean.dxf"');
        const lines = await history();
        assert(lines.some((l) => l.startsWith('Replaced when reading "a-site.dxf"')), 'The first file must say what was replaced');
        assert(!lines.some((l) => l.includes('"b-clean.dxf":')), 'The clean file must say nothing');
        return 'a-site.dxf: note · b-clean.dxf: none';
      });

      await recordStep('Attach the DXF as an xref', 'Insert > Attach Xref > file', 'XATTACH says it too', async () => {
        await clickRibbonTab(page, 'Insert');
        const chooserP = page.waitForEvent('filechooser', { timeout: 5000 });
        await clickRibbonTool(page, /^Attach Xref$/i);
        await (await chooserP).setFiles([file('site.dxf', SITE)]);
        await waitLine('XATTACH: Loaded "site.dxf"');
        const lines = await history();
        const at = lines.findIndex((l) => l.startsWith('XATTACH: Loaded "site.dxf"'));
        assert(lines[at - 1] === SITE_EN, `XATTACH must say what was replaced, before its prompt: ${JSON.stringify(lines.slice(-3))}`);
        await page.keyboard.press('Escape');
        return lines[at - 1];
      });

      await recordStep('Paste the DXF text', 'Ctrl+V on the canvas with DXF text copied in another program', 'Paste says it too', async () => {
        // Browser events only: never the Windows clipboard. Ctrl+V lets the page take the paste event that follows.
        await page.evaluate((text) => {
          document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, bubbles: true, cancelable: true }));
          const dt = new DataTransfer();
          dt.setData('text/plain', text);
          document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }, SITE);
        const pasteEn = 'Replaced when reading: linetypes GAS_LINE → CONTINUOUS (1 layer); ACAD_ISO02W100 → DASHED (1 object); 1 SOLID object → solid-fill hatch.'
          + ' Save writes them this way.';
        await waitLine('Replaced when reading: linetypes GAS_LINE');
        const lines = await history();
        assert(lines.includes(pasteEn), `Paste must say what was replaced and how it is saved: ${JSON.stringify(lines.slice(-2))}`);
        // The paste notice says it too, under "Pasted …".
        const notice = page.getByTestId('file-notice');
        await notice.waitFor({ state: 'visible', timeout: 4000 });
        const noticeText = await notice.innerText();
        assert(noticeText.includes(pasteEn), `The paste notice must say what was replaced: ${JSON.stringify(noticeText)}`);
        await notice.getByRole('button', { name: 'OK' }).click();
        return pasteEn;
      });

      await recordStep('Add the DXF to a sheet set', 'Output > Sheet Set > Add more drawings', 'The sheet set says it too', async () => {
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="SHEETSET"]').first().click();
        const add = page.locator('.modal-card label', { hasText: /Add more drawings/ }).locator('input[type="file"]');
        await add.setInputFiles([file('site.dxf', SITE)]);
        const status = page.locator('.modal-card [role="status"]').filter({ hasText: 'Added 1 drawing file' });
        await status.waitFor({ timeout: 8000 });
        const text = await status.innerText();
        assert(text.includes(SITE_EN), `The sheet set must say what reading the DXF replaced: ${JSON.stringify(text)}`);
        await page.keyboard.press('Escape');
        return text;
      });

      await recordStep('Load the DXF into Split Parts', 'SPLITPARTS > Load File…', 'Split Parts says it too', async () => {
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await ctx.submitCli(page, 'SPLITPARTS');
        const dialog = page.getByTestId('split-parts-dialog');
        await dialog.waitFor({ timeout: 5000 });
        await pick(dialog.getByRole('button', { name: /Load (CAD )?File/ }).first(), [file('site.dxf', SITE)]);
        const notice = dialog.locator('.split-notice[role="status"]').filter({ hasText: 'site.dxf' });
        await notice.waitFor({ timeout: 8000 });
        const text = await notice.innerText();
        const expected = 'site.dxf: Replaced when reading: linetypes GAS_LINE → CONTINUOUS (1 layer); ACAD_ISO02W100 → DASHED (1 object);'
          + ' 1 SOLID object → solid-fill hatch';
        assert(text.includes(expected), `Split Parts must say what reading the DXF replaced: ${JSON.stringify(text)}`);
        await page.keyboard.press('Escape');
        return text;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3))}`);
    } finally {
      await context.close();
    }
  },
};
