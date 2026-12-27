import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// gns-lag-blokke-01: a received drawing with 9 layers opens and saves with 9 (no DEFPOINTS or other starter layer
// added), the current layer cannot be frozen in the Layers panel (clear message), drawing on a current layer that is
// turned off is said on screen, and a new dimension lands on the customer's own dimension layer. Synthetic DXF only;
// downloads go to a temporary folder.
const P = (pairs) => pairs.map(([c, v]) => `${c}\n${v}`).join('\n');
const LAYERS = ['0', 'VAEG', 'DOER', 'VINDUE', 'MAAL-KUNDE', 'TEKST-KUNDE', 'AKSE', 'MOEBEL', 'SKJULT'];
const T9_DXF = [
  P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$CLAYER'], [8, 'VAEG'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']]),
  P([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, LAYERS.length]]),
  ...LAYERS.map((n, i) => P([[0, 'LAYER'], [2, n], [70, 0], [62, (i % 7) + 1], [6, 'CONTINUOUS']])),
  P([[0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]),
  ...LAYERS.slice(1).filter((l) => l !== 'MAAL-KUNDE').map((l, i) => P([[0, 'LINE'], [8, l], [10, 0], [20, i * 10], [11, 100], [21, i * 10]])),
  ...[200, 300].map((y) => P([[0, 'DIMENSION'], [8, 'MAAL-KUNDE'], [2, '*D' + y], [10, 50], [20, y + 10], [11, 50], [21, y + 12],
    [70, 0], [13, 0], [23, y], [14, 100], [24, y]])),
  P([[0, 'ENDSEC'], [0, 'EOF']]),
].join('\n') + '\n';

/** LAYER table names in a DXF text. */
function dxfLayerNames(text) {
  const lines = text.split(/\r?\n/).map((s) => s.trim());
  const names = [];
  let inTable = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const [code, value] = [lines[i], lines[i + 1]];
    if (code === '2' && value === 'LAYER' && lines[i - 1] === 'TABLE') inTable = true;
    else if (code === '0' && value === 'ENDTAB') inTable = false;
    else if (inTable && code === '0' && value === 'LAYER' && lines[i + 2] !== undefined) {
      for (let k = i + 2; k + 1 < lines.length && lines[k] !== '0'; k += 2) if (lines[k] === '2') { names.push(lines[k + 1]); break; }
    }
  }
  return names;
}

export default {
  id: 'layers_current_dims',
  title: 'Received 9-layer DXF keeps 9 layers; current layer cannot be frozen; drawing on an off layer is said; new dimension follows the customer layer',
  commands: ['OPEN', 'LAYER', 'LINE', 'DIST', 'DIMLINEAR', 'SAVEAS'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-lagdim-'));
    const fixture = path.join(tmp, 'T9 kunde.dxf');
    fs.writeFileSync(fixture, T9_DXF);
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      // Reads the command history and closes it again, so it does not cover the Layers panel.
      const historyText = async () => {
        const expanded = page.getByTestId('cli-history-expanded');
        if (!(await expanded.isVisible().catch(() => false))) await page.getByTestId('cli-history-toggle').click().catch(() => {});
        const text = await expanded.innerText().catch(() => '');
        if (await expanded.isVisible().catch(() => false)) await page.getByTestId('cli-history-toggle').click().catch(() => {});
        return text;
      };
      const notice = () => page.locator('.sw-update-banner__text');
      const panel = page.getByTestId('layer-manager');
      const openPanel = async () => {
        if (!(await panel.isVisible().catch(() => false))) {
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Layers?$/i);
        }
        await panel.waitFor({ timeout: 5000 });
      };
      const layerOf = async (name) => (await getActiveDoc(page)).layers.find((l) => l.name === name);

      await recordStep('Received drawing keeps its layers', 'Quick Access > Open > T9 kunde.dxf', 'Layers panel = file = 9', async () => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(fixture);
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('T9 kunde'), null, { timeout: 15000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.layers.map((l) => l.name)) === JSON.stringify(LAYERS), `Layers: ${doc.layers.map((l) => l.name).join(', ')}`);
        assert(doc.currentLayer === 'VAEG', `Current layer ${doc.currentLayer}`);
        assert(/Opened "T9 kunde\.dxf" \(\d+ entit(?:y|ies), 9 layers\)/.test(await historyText()), 'The open message must count 9 layers');
        await openPanel();
        const cards = await panel.locator('.layer-list .layer-card').count();
        assert(cards === 9, `Layers panel lists ${cards}`);
        const row = panel.locator('.layer-card.current');
        await row.locator('button[title="Lock Layer"] svg').click();
        await row.locator('button[title="Unlock Layer"] svg').waitFor({ state: 'visible' });
        const label = await page.locator('.layer-dropdown option:checked').textContent();
        assert(/VAEG.*\(Locked\)/.test(label), `Expected locked VAEG in ribbon, got ${label}`);
        await row.getByTitle('Unlock Layer', { exact: true }).click();
        await row.locator('button[title="Lock Layer"] svg').waitFor({ state: 'visible' });
        return 'Opened with 9 layers in file order; panel 9, message 9';
      });

      await recordStep('Current layer cannot be frozen', 'Layers panel > ❄ on the current layer', 'Mouse', async () => {
        await openPanel();
        const current = panel.locator('.layer-card.current .ltog[title="Freeze Layer"]');
        await current.scrollIntoViewIfNeeded();
        await current.click();
        await notice().filter({ hasText: /The current layer "VAEG" cannot be frozen/ }).waitFor({ timeout: 4000 });
        assert((await layerOf('VAEG')).frozen === false, 'The current layer must stay thawed');
        // Another layer still freezes.
        const moebel = panel.locator('.layer-card', { hasText: 'MOEBEL' }).locator('.ltog[title="Freeze Layer"]');
        await moebel.scrollIntoViewIfNeeded();
        await moebel.click();
        await waitRaf(page);
        assert((await layerOf('MOEBEL')).frozen === true, 'MOEBEL must freeze');
        return 'Refused with a message on screen; MOEBEL froze';
      });

      await recordStep('Drawing on an off current layer is said', 'Layers panel ☀ off > LINE', 'CLI', async () => {
        await openPanel();
        await panel.locator('.layer-card.current .ltog.on').scrollIntoViewIfNeeded();
        await panel.locator('.layer-card.current .ltog.on').click();
        await waitRaf(page);
        assert((await layerOf('VAEG')).visible === false, 'VAEG must be off');
        const reveal = panel.getByRole('button', { name: 'Show layer', exact: true });
        await reveal.waitFor({ state: 'visible', timeout: 4000 });
        assert((await panel.getByRole('status').innerText()).includes('New objects'), 'Warn before drawing');
        const before = (await getActiveDoc(page)).entities.length;
        for (const input of ['LINE', '500,500', '600,600', '']) await submitCli(page, input);
        await notice().filter({ hasText: /The current layer "VAEG" is turned off or frozen/ }).waitFor({ timeout: 4000 });
        const after = (await getActiveDoc(page)).entities;
        assert(after.length === before + 1 && after.at(-1).layer === 'VAEG', `Line count ${before} → ${after.length}`);
        await reveal.click();
        await waitRaf(page);
        assert((await layerOf('VAEG')).visible && !(await reveal.isVisible()), 'Restore the current layer in one click');
        assert((await layerOf('MOEBEL')).frozen, 'Restoring VAEG must not thaw MOEBEL');
        await notice().filter({ hasText: /The current layer "VAEG" is turned off or frozen/ }).waitFor({ state: 'hidden', timeout: 4000 });
        return 'Line drawn on the off layer and the screen says so';
      });

      await recordStep('Distance stays readable outside the log', 'DIST > two points > Esc', 'CLI', async () => {
        for (const input of ['DIST', '0,0', '30,40']) await submitCli(page, input);
        const reading = page.getByTestId('command-outcome-bar').filter({ hasText: /50(?:\.0+)? mm/ });
        await reading.waitFor({ state: 'visible', timeout: 4000 });
        await page.keyboard.press('Escape');
        await reading.waitFor({ state: 'hidden', timeout: 4000 });
        return '50 mm shown and cleared';
      });

      await recordStep('New dimension follows the customer dimension layer', 'DIMLINEAR 0,0 100,0 50,-20', 'CLI', async () => {
        for (const input of ['DIMLINEAR', '0,0', '100,0', '50,-20']) await submitCli(page, input);
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const dims = doc.entities.filter((e) => e.type === 'dimension');
        assert(dims.length === 3 && dims.at(-1).layer === 'MAAL-KUNDE', `New dimension on ${dims.at(-1)?.layer}`);
        assert(doc.layers.length === 9, `Layers after the dimension: ${doc.layers.length}`);
        assert(/Placed on layer "MAAL-KUNDE"/.test(await historyText()), 'The history must name the dimension layer');
        return 'Dimension on MAAL-KUNDE; still 9 layers; history names the layer';
      });

      await recordStep('Saved DXF has the same 9 layers', 'Ctrl+Shift+S > DXF', 'Keyboard + mouse', async () => {
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('T9 gemt');
        await page.getByTestId('save-as-fmt-dxf').click();
        await page.getByTestId('save-as-confirm-btn').click();
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          const dialog = page.getByTestId('confirm-dialog');
          if (await dialog.isVisible().catch(() => false)) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, 'Save As DXF must download a file');
        const file = path.join(tmp, 'out.dxf');
        await downloads[from].saveAs(file);
        const names = dxfLayerNames(fs.readFileSync(file, 'utf8'));
        assert(names.length === 9 && LAYERS.every((n) => names.includes(n)), `Saved layers: ${names.join(', ')}`);
        return `Saved DXF layers: ${names.length}`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
