import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// dxf-lag-og-skjulte-01: an opened DXF keeps the layers it came with (no DIMENSIONS, TEXT, HATCH, CENTER or HIDDEN
// added), the open message counts the layers the Layers panel lists, and a drawing with hidden objects saves as DWG
// without a stop or a Show All question. Opened again, the hidden objects are still there, still hidden, and Show All
// brings them back. Two rounds of save and reopen. Only a synthetic DXF; downloads go to a temporary folder.
const WALLS_DXF = [
  '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'WALLS', '70', '0', '62', '1', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'WALLS', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'WALLS', '60', '1', '10', '0', '20', '20', '11', '100', '21', '20',
  '0', 'CIRCLE', '8', '0', '10', '50', '20', '50', '40', '10',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');
// gns-lag-blokke-01: also no DEFPOINTS the file did not have.
const STARTER = ['DIMENSIONS', 'TEXT', 'HATCH', 'CENTER', 'HIDDEN', 'DEFPOINTS'];

export default {
  id: 'hidden_dwg_layers',
  title: 'Opened DXF keeps its own layers; hidden objects save to DWG hidden and come back with Show All',
  commands: ['OPEN', 'SAVEAS', 'HIDEOBJECTS', 'UNISOLATEOBJECTS', 'LAYER'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, worldToPagePoint } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-hidlay-'));
    const fixture = path.join(tmp, 'walls.dxf');
    fs.writeFileSync(fixture, WALLS_DXF);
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
        assert(downloads.length > from, 'Save As DWG must download a file');
        const d = downloads[from];
        const file = path.join(tmp, String(from), d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return file;
      };
      const openWithMouse = async (file) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        await page.waitForFunction((name) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(name),
          path.basename(file), { timeout: 15000 });
        await waitRaf(page);
      };
      const historyText = async () => {
        const toggle = page.getByTestId('cli-history-toggle');
        if (!(await page.getByTestId('cli-history-expanded').isVisible().catch(() => false))) await toggle.click().catch(() => {});
        return page.getByTestId('cli-history-expanded').innerText().catch(() => '');
      };
      const openedLayers = async (name) => {
        const all = [...(await historyText()).matchAll(new RegExp(`Opened "${name.replace('.', '\\.')}" \\((\\d+) entit(?:y|ies), (\\d+) layers?\\)`, 'g'))];
        assert(all.length > 0, `History must say how many layers "${name}" has`);
        return Number(all.at(-1)[2]);
      };
      const panelLayers = async () => {
        const panel = page.getByTestId('layer-manager');
        if (!(await panel.isVisible().catch(() => false))) {
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Layers?$/i);
        }
        await panel.waitFor({ timeout: 5000 });
        return (await panel.locator('.layer-list .layer-card').count());
      };
      const summary = async () => {
        const doc = await getActiveDoc(page);
        return {
          layers: doc.layers.map((l) => l.name).sort(),
          hidden: doc.entities.filter((e) => e.visible === false).length,
          total: doc.entities.length,
        };
      };
      const saveAsDwg = async (base) => {
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(base);
        await page.getByTestId('save-as-fmt-dwg').click();
        const confirm = page.getByTestId('save-as-confirm-btn');
        assert(await confirm.isEnabled(), 'Save As DWG must not be blocked by hidden objects');
        await confirm.click();
        // No question about hidden objects or Show All.
        const question = await page.getByTestId('confirm-dialog').innerText({ timeout: 800 }).catch(() => '');
        assert(!/hidden|Show All/i.test(question), `No hidden-object question expected, got: ${question.slice(0, 160)}`);
        return takeDownload(from);
      };

      await recordStep('Opened DXF keeps its own layers', 'Quick Access > Open > walls.dxf', 'Layers panel = open message', async () => {
        await openWithMouse(fixture);
        const s = await summary();
        assert(JSON.stringify(s.layers) === JSON.stringify(['0', 'WALLS']), `Layers: ${s.layers.join(', ')}`);
        assert(s.hidden === 1 && s.total === 3, `Hidden ${s.hidden} of ${s.total}`);
        const inPanel = await panelLayers();
        const inMessage = await openedLayers('walls.dxf');
        assert(inPanel === inMessage && inPanel === 2, `Layers panel ${inPanel}, open message ${inMessage}`);
        return `Layers 0, WALLS; panel ${inPanel} = message ${inMessage}`;
      });

      await recordStep('Hide one more object and save as DWG twice', 'View > Hide Obj > Ctrl+Shift+S > DWG > reopen ×2', 'Noun-first', async () => {
        await page.keyboard.press('Escape');
        const pt = await worldToPagePoint(page, 60, 50);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Hide Obj$/i);
        await waitRaf(page);
        let s = await summary();
        assert(s.hidden === 2, `Hide Obj on the circle must hide it (hidden ${s.hidden})`);
        let file = '';
        for (const pass of [1, 2]) {
          file = await saveAsDwg(`walls-${pass}`);
          const bytes = fs.readFileSync(file);
          assert(/^AC10\d\d/.test(bytes.subarray(0, 6).toString('latin1')), `${path.basename(file)} must be a DWG`);
          await openWithMouse(file);
          s = await summary();
          assert(s.total === 3 && s.hidden === 2, `Pass ${pass}: ${s.hidden} of ${s.total} hidden after reopening`);
          assert(!s.layers.some((l) => STARTER.includes(l)), `Pass ${pass}: starter layers came back: ${s.layers.join(', ')}`);
          const inPanel = await panelLayers();
          const inMessage = await openedLayers(path.basename(file));
          assert(inPanel === inMessage, `Pass ${pass}: layers panel ${inPanel}, open message ${inMessage}`);
        }
        return `Two DWG rounds: 2 of 3 hidden, layers ${s.layers.join(', ')}`;
      });

      await recordStep('Show All brings the hidden objects back', 'View > Show All', 'Undo restores', async () => {
        await clickRibbonTab(page, 'View');
        await clickRibbonTool(page, /^Show All$/i);
        await waitRaf(page);
        let s = await summary();
        assert(s.hidden === 0 && s.total === 3, `Show All: ${s.hidden} of ${s.total} still hidden`);
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        s = await summary();
        assert(s.hidden === 2, `Undo after Show All: ${s.hidden} hidden`);
        return 'Show All shows 3 of 3; Undo hides 2 again';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
