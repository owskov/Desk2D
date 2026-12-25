import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// dxf-xref-tab-01: the same XREF attached twice, one copy moved, saved as DXF. The DXF question (the DWG question's
// words and choices) names the XREFs before anything is saved. The file has the XREFs as blocks on FILE$0$LAYER layers,
// every layer in its layer table, and only the file name of the source. Opened again, both copies are XREFs in the same
// places on their own layer, listed in the Xref Manager as one Xref with two insertions (the same file is one Xref, one
// block). A block changed in another program opens with that change in both insertions. A
// drawing without loss is saved without a question. Only synthetic drawings; downloads go to a temporary folder.
const sourceDxf = () => [
  '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'SLUP', '70', '0', '62', '1', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'SLUP', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'SLUP', '10', '100', '20', '0', '11', '100', '21', '100',
  '0', 'LINE', '8', 'SLUP', '10', '100', '20', '100', '11', '0', '21', '100',
  '0', 'LINE', '8', 'SLUP', '10', '0', '20', '100', '11', '0', '21', '0',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

/** The DXF as group-code pairs. */
const pairsOf = (text) => {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i], lines[i + 1]]);
  return pairs;
};

export default {
  id: 'xref_dxf_roundtrip',
  title: 'Same XREF twice, one moved, saved as DXF: the question names the XREFs; reopened they are XREFs again',
  commands: ['XATTACH', 'MOVE', 'SAVEAS', 'OPEN', 'XREF'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, worldToPagePoint, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-xrefdxf-'));
    const source = path.join(tmp, 'kilde', 'slup-S1.dxf');
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, sourceDxf());
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      // No system Save dialog: the browser downloads into the temporary folder.
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const waitFor = async (what, fn, arg) => {
        try {
          await page.waitForFunction(fn, arg, { timeout: 6000 });
        } catch {
          const s = await state();
          throw new Error(`Timed out waiting for ${what}: ${JSON.stringify({ cmd: s.activeCommand?.name ?? null, prompt: s.activeCommand?.prompt ?? null, sel: s.selectionIds?.length ?? 0 })}`);
        }
      };
      const waitCmd = (name) => waitFor(`command ${name}`, (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name);
      const waitNoCmd = () => waitFor('no active command', () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null);
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const xrefs = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'xref');
      const places = async () => (await xrefs()).map((x) => `${Math.round(x.position.x)},${Math.round(x.position.y)}`).sort();
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const takeDownload = async (from) => {
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) { await confirmFinished(); await page.waitForTimeout(100); }
        assert(downloads.length > from, 'Save as DXF must download a file');
        const d = downloads[from];
        const file = path.join(tmp, 'out', String(from), d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return file;
      };
      const attach = async () => {
        await clickRibbonTab(page, 'Insert');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), clickRibbonTool(page, /^Attach Xref$/i)]);
        await chooser.setFiles(source);
        await waitCmd('XATTACH');
        await page.keyboard.press('Enter'); // Enter = 0,0
        await waitNoCmd();
      };
      const openManager = async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Xrefs$/i);
        await page.locator('.xref-manager-row').first().waitFor({ timeout: 5000 });
        return page.locator('.xref-manager-row');
      };
      const saveAsDxf = async (name) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId('save-as-fmt-dxf').click();
        await page.getByTestId('save-as-confirm-btn').click();
      };
      const openFile = async (file) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(n), path.basename(file), { timeout: 15000 });
        await waitRaf(page);
      };

      await recordStep('Attach the same XREF twice and move one', 'Insert > Attach Xref ×2 > Enter; click > Home > Move > 0,0 > 150,0', 'Canvas placement + noun-first Move', async () => {
        await page.getByTestId('ribbon-new').click();
        await attach();
        await attach();
        assert(JSON.stringify(await places()) === JSON.stringify(['0,0', '0,0']), `Both copies must be at 0,0, got ${await places()}`);
        await submitCli(page, 'ZE');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await clickWorld(100, 50);
        const sel = (await state()).selectionIds ?? [];
        assert(sel.length === 1, `One click must select one copy, got ${sel.length}`);
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Move$/i);
        await submitCli(page, '0,0');
        await submitCli(page, '150,0');
        await waitNoCmd();
        const now = await places();
        assert(JSON.stringify(now) === JSON.stringify(['0,0', '150,0']), `One copy must be at 150,0, got ${now}`);
        return `XREFs at ${now.join(' and ')}`;
      });

      let saved = '';
      await recordStep('Save as DXF names the XREFs before saving', 'Ctrl+Shift+S > DXF > Save > Save as DXF', 'Question first', async () => {
        const from = downloads.length;
        await saveAsDxf('Hal');
        const question = page.getByTestId('confirm-dialog');
        await question.waitFor({ timeout: 6000 });
        const text = await question.innerText();
        assert(/Save as DXF\?/.test(text) && /2 XREFs are saved as blocks/.test(text), `The question must name the 2 XREFs, got "${text.slice(0, 400)}"`);
        assert(/Also save a \.f2d/.test(await page.getByTestId('confirm-dialog-confirm').innerText()), 'The question must offer to also save a .f2d');
        assert(/Save as DXF/.test(await page.getByTestId('confirm-dialog-secondary').innerText()), 'The question must offer Save as DXF');
        assert(downloads.length === from, 'Nothing may be saved before the user answers');
        await page.getByTestId('confirm-dialog-secondary').click();
        saved = await takeDownload(from);
        assert(path.basename(saved) === 'Hal.dxf', `Expected Hal.dxf, got ${path.basename(saved)}`);
        const text2 = fs.readFileSync(saved, 'utf8');
        const pairs = pairsOf(text2);
        const layerTable = new Set(pairs.filter(([c], i) => c === '2' && pairs[i - 1]?.[1] === 'AcDbLayerTableRecord').map(([, v]) => v));
        const used = new Set(pairs.filter(([c]) => c === '8').map(([, v]) => v));
        const missing = [...used].filter((n) => !layerTable.has(n));
        assert(layerTable.has('slup-S1$0$SLUP') && missing.length === 0, `Every layer must be in the layer table, missing ${missing.join(', ')}; table ${[...layerTable].join(', ')}`);
        assert(text2.includes('slup-S1.dxf') && !text2.includes('kilde') && !text2.includes(path.basename(tmp)), 'The DXF must name only the source file, never its folder');
        return `Asked "${text.split('\n').find((l) => /XREF/.test(l))?.slice(0, 140)}"; saved Hal.dxf, layers ${[...layerTable].filter((n) => n.includes('$0$')).join(', ')}`;
      });

      await recordStep('Open the DXF again: two XREFs, not loose objects', 'Quick Access > Open > Hal.dxf; Insert > Xrefs', 'Round trip', async () => {
        await openFile(saved);
        const doc = await getActiveDoc(page);
        const now = await places();
        assert(JSON.stringify(now) === JSON.stringify(['0,0', '150,0']), `The reopened XREFs must be at 0,0 and 150,0, got ${now}`);
        const loose = doc.entities.filter((e) => e.type !== 'xref');
        assert(loose.length === 0, `No loose objects expected, got ${loose.map((e) => `${e.type}:${e.layer}`).join(', ')}`);
        const xs = await xrefs();
        assert(xs.every((x) => x.fileName === 'slup-S1.dxf' && x.loaded !== false && x.entities.length === 4 && x.entities.every((c) => c.layer === 'SLUP')),
          `Both XREFs must show slup-S1.dxf with 4 lines on SLUP, got ${JSON.stringify(xs.map((x) => [x.fileName, x.entities.length]))}`);
        assert(!doc.layers.some((l) => l.name.includes('$0$')), `No helper layers expected, got ${doc.layers.map((l) => l.name).join(', ')}`);
        const rows = await openManager();
        const n = await rows.count();
        const first = await rows.first().innerText();
        assert(n === 1 && /slup-S1\.dxf/.test(first) && /2 insertions/.test(first), `The Xref Manager must list the same file once with 2 insertions, got ${n}: "${first.slice(0, 160)}"`);
        await page.keyboard.press('Escape');
        return `XREFs at ${now.join(' and ')}, 4 lines on SLUP each; Xref Manager lists ${n} row with 2 insertions`;
      });

      await recordStep('A block changed in another program opens with the change', 'Add a circle to the block in the file; Open', 'Never older Desk2D data', async () => {
        const pairs = pairsOf(fs.readFileSync(saved, 'utf8'));
        const block = pairs.findIndex(([c, v], i) => c === '2' && v === 'slup-S1' && pairs[i - 1]?.[1] === 'AcDbBlockBegin');
        assert(block > 0, 'The DXF must hold the block slup-S1');
        const end = pairs.findIndex(([c, v], i) => i > block && c === '0' && v === 'ENDBLK');
        pairs.splice(end, 0, ['0', 'CIRCLE'], ['8', 'slup-S1$0$SLUP'], ['10', '50'], ['20', '50'], ['30', '0'], ['40', '20']);
        const edited = path.join(tmp, 'edited', 'Hal-edited.dxf');
        fs.mkdirSync(path.dirname(edited), { recursive: true });
        fs.writeFileSync(edited, pairs.flat().join('\n') + '\n');
        await openFile(edited);
        // The same file attached twice is one XREF (one block slup-S1, two inserts), so the change shows in both.
        const xs = await xrefs();
        assert(xs.length === 2 && xs.every((x) => x.name === 'slup-S1'), `Expected two insertions of the XREF slup-S1, got ${xs.map((x) => x.name)}`);
        assert(xs.every((x) => x.entities.length === 5 && x.entities.some((c) => c.type === 'circle' && c.layer === 'SLUP')),
          `Both insertions must show the circle added elsewhere, got ${xs.map((x) => x.entities.map((c) => c.type).join('+'))}`);
        return `Both insertions of slup-S1 show ${xs[0].entities.length} objects (the added circle on SLUP)`;
      });

      await recordStep('A drawing without loss saves as DXF without a question', 'New; LINE 0,0 100,0; Ctrl+Shift+S > DXF > Save', 'No question without loss', async () => {
        await page.getByTestId('ribbon-new').click();
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '100,0');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        const from = downloads.length;
        await saveAsDxf('Plan');
        const file = await takeDownload(from);
        const asked = await page.getByTestId('confirm-dialog').innerText({ timeout: 300 }).catch(() => '');
        assert(!/Save as DXF\?/.test(asked), `No question expected, got "${asked.slice(0, 200)}"`);
        assert(path.basename(file) === 'Plan.dxf', `Expected Plan.dxf, got ${path.basename(file)}`);
        return 'Plan.dxf saved without a question';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
