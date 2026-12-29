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
      const history = async () => {
        const drawer = page.getByTestId('cli-history-expanded');
        if (!(await drawer.isVisible())) await page.getByTestId('cli-history-toggle').click();
        await drawer.waitFor({ state: 'visible' });
        return drawer.locator('.cli-log-line').allTextContents();
      };
      const state = () => page.evaluate(() => {
        const { activeTabId, tabCount, dirty } = window.__DESK2D_TEST__.getStateSummary();
        return { activeTabId, tabCount, dirty };
      });
      const checkGeometry = async (label) => {
        const { entities, layers } = await getActiveDoc(page);
        assert(layers.length === 2 && layers.some(l => l.name === '0') && layers.some(l => l.name === 'WALLS'),
          `${label}: expected exactly 0 and WALLS, got ${layers.map(l => l.name).join(', ')}`);
        const ring = entities.find(e => e.type === 'circle');
        assert(entities.length === 3 && ring?.layer === '0' && ring.center.x === 50 && ring.center.y === 50 &&
          ring.radius === 10 && ring.visible === false, `${label}: hidden circle changed`);
        for (const y of [0, 20]) {
          const line = entities.find(e => e.type === 'line' && e.p1.y === y);
          assert(line?.layer === 'WALLS' && line.p1.x === 0 && line.p2.x === 100 && line.p2.y === y &&
            (line.visible === false) === (y === 20), `${label}: line at y=${y} changed`);
        }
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

      const freshOpen = (before, after, name, count) => {
        if (!before.every((line, i) => line === after[i])) return false;
        const added = after.slice(before.length);
        const opened = added.filter(line => line.startsWith('Opened "'));
        if (name.endsWith('.dwg')) {
          const decode = added.indexOf(`Decoding binary DWG "${name}"...`);
          if (decode < 0 || decode >= added.indexOf(opened[0])) return false;
        }
        return opened.length === 1 && opened[0].startsWith(`Opened "${name}" (3 entities, ${count} layers)`);
      };
      // A matching old row, switching tabs or reporting the wrong layer count cannot prove a read.
      const old = 'Opened "walls-1.dwg" (3 entities, 2 layers).';
      const switched = 'Already open: "walls-1.dwg". Switched to its tab.';
      assert(!freshOpen([], [switched], 'walls-1.dwg', 2), 'A switch is not an import');
      assert(!freshOpen([old], [old, 'Decoding binary DWG "walls-1.dwg"...'], 'walls-1.dwg', 2), 'A stale import cannot count');
      assert(!freshOpen([], ['Decoding binary DWG "walls-1.dwg"...', old], 'walls-1.dwg', 3), 'A layer-count mismatch cannot count');

      await recordStep('Opened DXF keeps its own layers', 'Quick Access > Open > walls.dxf', 'Layers panel = open message', async () => {
        await openWithMouse(fixture);
        const s = await summary();
        assert(JSON.stringify(s.layers) === JSON.stringify(['0', 'WALLS']), `Layers: ${s.layers.join(', ')}`);
        assert(s.hidden === 1 && s.total === 3, `Hidden ${s.hidden} of ${s.total}`);
        const inPanel = await panelLayers();
        assert(inPanel === 2 && freshOpen([], await history(), 'walls.dxf', inPanel), 'DXF history must match both layers');
        return 'Layers 0, WALLS; panel and history both show 2';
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
          const name = `walls-${pass}.dwg`;
          assert(path.basename(file) === name, `Unexpected download: ${path.basename(file)}`);
          const original = await state();
          const source = await getActiveDoc(page);
          await checkGeometry(name);
          assert(!original.dirty, `${name} must be saved before switching tabs`);
          const away = path.join(tmp, `other-${pass}.dxf`);
          fs.writeFileSync(away, WALLS_DXF);
          await openWithMouse(away);
          const other = await state();
          assert(other.activeTabId !== original.activeTabId && other.tabCount === original.tabCount + 1,
            'Open must start on another drawing');
          const beforeSwitch = await history();
          await openWithMouse(file);
          const copy = page.getByTestId('file-notice-open-copy');
          await copy.waitFor({ state: 'visible' });
          const returned = await state();
          assert(returned.activeTabId === original.activeTabId && returned.tabCount === other.tabCount && !returned.dirty,
            `${name} must switch back to the clean original without adding a tab`);
          const beforeCopy = await history();
          assert(!beforeCopy.slice(beforeSwitch.length).some(line => line.startsWith('Opened "') || line.startsWith('Decoding binary DWG')),
            'Switching to the already open file should not import it');
          assert(beforeCopy.slice(beforeSwitch.length).includes(`Already open: "${name}". Switched to its tab.`),
            `Expected a new Already open line for ${name}`);
          const compareOriginal = async () => {
            const doc = await getActiveDoc(page);
            assert(JSON.stringify([doc.name, doc.layers, doc.entities]) === JSON.stringify([source.name, source.layers, source.entities]),
              `${name}: original drawing changed`);
          };
          await compareOriginal();
          const tabs = page.locator('.cad-doc-tabs-scroll .doc-tab');
          const originalIndex = await tabs.evaluateAll(items => items.findIndex(el => el.classList.contains('active')));
          await copy.click();
          await page.waitForFunction(count => window.__DESK2D_TEST__.getStateSummary().tabCount === count,
            other.tabCount + 1, { timeout: 15000 });
          await waitRaf(page);
          const imported = await state();
          assert(imported.activeTabId !== original.activeTabId && imported.activeTabId !== other.activeTabId,
            `${name} must be read into a fresh tab`);
          const afterCopy = await history();
          s = await summary();
          assert(s.total === 3 && s.hidden === 2, `Pass ${pass}: ${s.hidden} of ${s.total} hidden after reopening`);
          assert(!s.layers.some((l) => STARTER.includes(l)), `Pass ${pass}: starter layers came back: ${s.layers.join(', ')}`);
          await checkGeometry(name);
          const inPanel = await panelLayers();
          assert(inPanel === s.layers.length && inPanel === 2 && freshOpen(beforeCopy, afterCopy, name, inPanel),
            `${name}: expected a fresh Opened line for ${inPanel} layers, got ${afterCopy.slice(beforeCopy.length).join(' | ')}`);
          assert(originalIndex >= 0, 'Original tab was not active before opening a copy');
          await tabs.nth(originalIndex).click();
          await waitRaf(page);
          const kept = await state();
          assert(kept.activeTabId === original.activeTabId && !kept.dirty, `${name} original was replaced or changed`);
          await compareOriginal();
          await tabs.last().click();
          await waitRaf(page);
          assert((await state()).activeTabId === imported.activeTabId, 'Continue on the newly read copy');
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
        await checkGeometry('Undo');
        return 'Show All shows 3 of 3; Undo hides 2 again';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
