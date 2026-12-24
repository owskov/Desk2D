import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// dwg-xref-tab-01: the same XREF attached twice, one copy moved, saved as DWG. The DWG question names the XREFs before
// anything is saved. Opened again, both copies are XREFs (not loose lines on layer 0), in the same places, with their own
// layer, listed in the Xref Manager, and visible without the source file. The source is then changed on disk and
// reloaded: the reloaded copy shows the new content and keeps its place. Only synthetic drawings; downloads go to a
// temporary folder.
const sourceDxf = (withCircle) => [
  '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'SLUP', '70', '0', '62', '1', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'SLUP', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'SLUP', '10', '100', '20', '0', '11', '100', '21', '100',
  '0', 'LINE', '8', 'SLUP', '10', '100', '20', '100', '11', '0', '21', '100',
  '0', 'LINE', '8', 'SLUP', '10', '0', '20', '100', '11', '0', '21', '0',
  ...(withCircle ? ['0', 'CIRCLE', '8', 'SLUP', '10', '50', '20', '50', '40', '20'] : []),
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'xref_dwg_roundtrip',
  title: 'Same XREF twice, one moved, saved as DWG: the question names the XREFs; reopened they are XREFs again and reload',
  commands: ['XATTACH', 'MOVE', 'SAVEAS', 'OPEN', 'XREF'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, worldToPagePoint, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-xrefdwg-'));
    const source = path.join(tmp, 'src', 'slup-S1.dxf');
    const changed = path.join(tmp, 'changed', 'slup-S1.dxf');
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.mkdirSync(path.dirname(changed), { recursive: true });
    fs.writeFileSync(source, sourceDxf(false));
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
        assert(downloads.length > from, 'Save as DWG must download a file');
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
      const reloadRow = async (i, file) => {
        const rows = await openManager();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }),
          rows.nth(i).getByRole('button', { name: 'Reload File', exact: true }).click()]);
        await chooser.setFiles(file);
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
        const xs = await xrefs();
        assert(xs.every((x) => x.fileName === 'slup-S1.dxf' && x.entities.length === 4 && x.entities.every((c) => c.layer === 'SLUP')),
          `Both copies must show slup-S1.dxf with 4 lines on SLUP, got ${JSON.stringify(xs.map((x) => [x.fileName, x.entities.length]))}`);
        return `XREFs at ${now.join(' and ')}`;
      });

      let saved = '';
      await recordStep('Save as DWG names the XREFs before saving', 'Ctrl+Shift+S > DWG > Save > Save as DWG', 'Question first', async () => {
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Hal');
        await page.getByTestId('save-as-fmt-dwg').click();
        await page.getByTestId('save-as-confirm-btn').click();
        const question = page.getByTestId('confirm-dialog');
        await question.waitFor({ timeout: 6000 });
        const text = await question.innerText();
        assert(/Save as DWG\?/.test(text) && /2 XREFs are saved as blocks/.test(text), `The question must name the 2 XREFs, got "${text.slice(0, 400)}"`);
        assert(/Also save a \.f2d/.test(await page.getByTestId('confirm-dialog-confirm').innerText()), 'The question must offer to also save a .f2d');
        assert(downloads.length === from, 'Nothing may be saved before the user answers');
        await page.getByTestId('confirm-dialog-secondary').click();
        saved = await takeDownload(from);
        const bytes = fs.readFileSync(saved);
        assert(path.basename(saved) === 'Hal.dwg' && bytes.subarray(0, 6).toString('latin1') === 'AC1015', `Expected Hal.dwg (AC1015), got ${path.basename(saved)}`);
        assert(bytes.includes(Buffer.from('slup-S1.dxf')), 'The DWG must name the source file');
        for (const p of [tmp, os.tmpdir(), os.homedir()]) assert(!bytes.includes(Buffer.from(p)), 'The DWG must not contain a full folder path');
        return `Asked "${text.split('\n').find((l) => /XREF/.test(l))?.slice(0, 140)}"; saved Hal.dwg without a folder path`;
      });

      await recordStep('Open the DWG again: two XREFs, not loose lines', 'Quick Access > Open > Hal.dwg; Insert > Xrefs', 'Round trip', async () => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(saved);
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('Hal.dwg'), null, { timeout: 15000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const now = await places();
        assert(JSON.stringify(now) === JSON.stringify(['0,0', '150,0']), `The reopened XREFs must be at 0,0 and 150,0, got ${now}`);
        const loose = doc.entities.filter((e) => e.type !== 'xref');
        assert(loose.length === 0, `No loose objects expected, got ${loose.map((e) => `${e.type}:${e.layer}`).join(', ')}`);
        const xs = await xrefs();
        assert(xs.every((x) => x.fileName === 'slup-S1.dxf' && x.loaded !== false && x.entities.length === 4 && x.entities.every((c) => c.layer === 'SLUP')),
          `Both XREFs must show slup-S1.dxf with 4 lines on SLUP, got ${JSON.stringify(xs.map((x) => [x.fileName, x.entities.length, [...new Set(x.entities.map((c) => c.layer))]]))}`);
        assert(!doc.layers.some((l) => l.name.includes('$0$')), `No helper layers expected, got ${doc.layers.map((l) => l.name).join(', ')}`);
        const rows = await openManager();
        const n = await rows.count();
        const first = await rows.first().innerText();
        assert(n === 2 && /slup-S1\.dxf/.test(first) && /4 objects/.test(first), `The Xref Manager must list 2 XREFs, got ${n}: "${first.slice(0, 120)}"`);
        await page.keyboard.press('Escape');
        return `XREFs at ${now.join(' and ')}, 4 lines on SLUP each; Xref Manager lists ${n}`;
      });

      await recordStep('Change the source and reload', 'Insert > Xrefs > Reload File > slup-S1.dxf (changed) ×2; Ctrl+Z', 'Reload after reopening', async () => {
        fs.writeFileSync(changed, sourceDxf(true));
        const before = await xrefs();
        const moved = before.findIndex((x) => Math.round(x.position.x) === 150);
        await reloadRow(moved, changed);
        let xs = await xrefs();
        const t0 = Date.now();
        while (xs.find((x) => x.id === before[moved].id)?.entities.length !== 5 && Date.now() - t0 < 6000) { await page.waitForTimeout(100); xs = await xrefs(); }
        const r = xs.find((x) => x.id === before[moved].id);
        assert(r?.entities.length === 5 && r.entities.some((c) => c.type === 'circle' && c.layer === 'SLUP'), `The reloaded XREF must show the new circle, got ${r?.entities.length}`);
        assert(Math.round(r.position.x) === 150 && Math.round(r.position.y) === 0, `Reload must keep the place, got ${JSON.stringify(r.position)}`);
        assert(xs.find((x) => x.id !== r.id)?.entities.length === 4, 'The other copy changes only when it is reloaded');
        const other = xs.findIndex((x) => x.id !== r.id);
        await reloadRow(other, changed);
        const t1 = Date.now();
        while ((await xrefs()).some((x) => x.entities.length !== 5) && Date.now() - t1 < 6000) await page.waitForTimeout(100);
        xs = await xrefs();
        assert(xs.every((x) => x.entities.length === 5), `Both XREFs must show the new circle, got ${xs.map((x) => x.entities.length)}`);
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        xs = await xrefs();
        assert(xs.map((x) => x.entities.length).sort().join() === '4,5', `One Ctrl+Z must undo the last reload, got ${xs.map((x) => x.entities.length)}`);
        return 'Reload File: 4 → 5 objects at 150,0, then the other copy; Ctrl+Z undoes one reload';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
