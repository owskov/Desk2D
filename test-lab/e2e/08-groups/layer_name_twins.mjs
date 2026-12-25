import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 8.G[layer_name_twins] — lag-navne-store-smaa-01: a DXF with the layers "Wall" (red) and "WALL" (green) opened as
 * one green layer, without a word. Opened with the mouse now, both layers are in the Layers panel ("WALL (2)" keeps
 * its green and its line) and the history says so. -LAYER New "DØR" after "dør" says the layer exists instead of
 * "Created"; Paste of DXF text puts "WALL" on the drawing's "Wall" and "DØR" on its "dør", three times without adding
 * a layer (lag-navne-store-smaa-02); Save As DXF writes every name once, and opening the saved file gives the same
 * layers and colors.
 *
 * Synthetic DXF only, written to a temporary folder; downloads go there too.
 */
const P = (pairs) => pairs.map(([c, v]) => `${c}\n${v}`).join('\n');
const layerRec = (name, aci) => P([[0, 'LAYER'], [2, name], [70, 0], [62, aci], [6, 'CONTINUOUS']]);
const lineRec = (layer, y) => P([[0, 'LINE'], [8, layer], [10, 0], [20, y], [11, 100], [21, y]]);
const TWINS_DXF = [
  P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1021'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']]),
  P([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, 4]]),
  layerRec('0', 7), layerRec('Wall', 1), layerRec('WALL', 3), layerRec('dør', 1),
  P([[0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]),
  lineRec('Wall', 0), lineRec('WALL', 10), lineRec('dør', 20),
  P([[0, 'ENDSEC'], [0, 'EOF']]),
].join('\n') + '\n';
/** Copied in another program: "WALL" like this drawing's "Wall" (red), "DØR" blue unlike its "dør" (red). */
const PASTE_DXF = [
  P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1021'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']]),
  P([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, 2]]),
  layerRec('WALL', 1), layerRec('DØR', 5),
  P([[0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]),
  lineRec('WALL', 40), lineRec('DØR', 50),
  P([[0, 'ENDSEC'], [0, 'EOF']]),
].join('\r\n') + '\r\n';

/** LAYER table names of a DXF text, with \U+XXXX escapes decoded. */
function dxfLayerNames(text) {
  const lines = text.split(/\r?\n/).map((s) => s.trim());
  const names = [];
  let inTable = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const [code, value] = [lines[i], lines[i + 1]];
    if (code === '2' && value === 'LAYER' && lines[i - 1] === 'TABLE') inTable = true;
    else if (code === '0' && value === 'ENDTAB') inTable = false;
    else if (inTable && code === '0' && value === 'LAYER') {
      for (let k = i + 2; k + 1 < lines.length && lines[k] !== '0'; k += 2) if (lines[k] === '2') { names.push(lines[k + 1]); break; }
    }
  }
  return names.map((n) => n.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
}

export default {
  id: 'layer_name_twins',
  title: 'Layers that differ only in letter case: both kept on Open with a message, -LAYER New says it exists, Paste and Save As keep every color',
  commands: ['OPEN', 'LAYER', '-LAYER', 'PASTECLIP', 'SAVEAS'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-lagtvilling-'));
    const fixture = path.join(tmp, 'tvillinger.dxf');
    fs.writeFileSync(fixture, TWINS_DXF);
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const historyText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      const panel = page.getByTestId('layer-manager');
      const openPanel = async () => {
        if (!(await panel.isVisible().catch(() => false))) {
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Layers?$/i);
        }
        await panel.waitFor({ timeout: 5000 });
      };
      const layers = async () => (await getActiveDoc(page)).layers;
      const lineLayer = async (y) => (await getActiveDoc(page)).entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - y) < 1e-9)?.layer;
      const openFile = async (file, title) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        await page.waitForFunction((t) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(t), title, { timeout: 15000 });
        await waitRaf(page);
      };

      await recordStep('Open keeps both layers', 'Quick Access > Open > tvillinger.dxf, Layers panel', 'Mouse', async () => {
        await openFile(fixture, 'tvillinger');
        const ls = await layers();
        const wall = ls.find((l) => l.name === 'Wall');
        const twin = ls.find((l) => l.name === 'WALL (2)');
        assert(wall?.colorAci === 1 && twin?.colorAci === 3, `Wall must stay red (1) and WALL (2) green (3): ${JSON.stringify(ls.map((l) => [l.name, l.colorAci]))}`);
        assert(await lineLayer(0) === 'Wall' && await lineLayer(10) === 'WALL (2)', 'Each line must stay on its own layer');
        assert((await historyText()).includes('kept apart with their own properties: layer WALL → WALL (2)'), 'Opening must say that WALL was renamed');
        await openPanel();
        const names = await panel.locator('.layer-list .layer-card').allInnerTexts();
        assert(names.some((t) => t.includes('WALL (2)')) && names.some((t) => /\bWall\b/.test(t)), `Layers panel: ${names.join(' | ')}`);
        return 'Wall (red) and WALL (2) (green) in the panel; the history names the change';
      });

      await recordStep('-LAYER New "DØR" after "dør"', 'Command line: -LAYER, N, DØR', 'Keyboard', async () => {
        const before = (await layers()).length;
        for (const input of ['-LAYER', 'N', 'DØR']) await submitCli(page, input);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const text = await historyText();
        assert(text.includes('Layer "dør" already exists. No layer created.'), 'The history must say that dør exists');
        assert(!/Created layer\(s\) DØR/.test(text), 'It must not say "Created"');
        assert((await layers()).length === before, 'No layer may be added');
        return 'Said that "dør" exists; no layer added';
      });

      await recordStep('Paste from another program three times', 'Ctrl+V with DXF text (WALL red, DØR blue), three times', 'Keyboard', async () => {
        await page.evaluate((t) => navigator.clipboard.writeText(t), PASTE_DXF);
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        const before = (await layers()).map((l) => l.name);
        const counts = [];
        for (let n = 1; n <= 3; n++) {
          await page.mouse.click(box.x + box.width - 40, box.y + box.height / 2);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Control+V');
          await page.waitForFunction((want) => window.__DESK2D_TEST__.getStateSummary().entityCount >= want, 3 + 2 * n, { timeout: 8000 });
          const notice = page.getByTestId('file-notice');
          if (await notice.isVisible().catch(() => false)) await notice.getByRole('button', { name: 'OK' }).click();
          counts.push((await layers()).length);
        }
        const ls = await layers();
        // lag-navne-store-smaa-02: a name the drawing has in another letter case is the drawing's, as the same spelling is.
        assert(counts.every((c) => c === before.length), `Pasting three times must not add layers: ${before.length} → ${counts.join(', ')} (${ls.map((l) => l.name).join(', ')})`);
        const pastedOn = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line' && e.p1.y >= 39).map((e) => `${e.p1.y}:${e.layer}`);
        assert(pastedOn.length === 6 && pastedOn.every((t) => t === '40:Wall' || t === '50:dør'), `The pasted lines must land on Wall and dør: ${pastedOn.join(', ')}`);
        assert(ls.find((l) => l.name === 'dør')?.colorAci === 1, 'The drawing\'s dør keeps its own red');
        const text = await historyText();
        assert(text.includes("PASTE: names in another letter case use this drawing's: layer WALL → Wall; layer DØR → dør."), 'Paste must say in one line which names it used');
        return `Layers stayed at ${before.length} after three pastes; WALL → Wall, DØR → dør; one line in the history`;
      });

      let saved = '';
      await recordStep('Save As DXF and open it again', 'Ctrl+Shift+S > DXF, then Open the saved file', 'Keyboard + mouse', async () => {
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('tvillinger gemt');
        await page.getByTestId('save-as-fmt-dxf').click();
        await page.getByTestId('save-as-confirm-btn').click();
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          const dialog = page.getByTestId('confirm-dialog');
          if (await dialog.isVisible().catch(() => false)) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, 'Save As DXF must download a file');
        saved = path.join(tmp, 'tvillinger gemt.dxf');
        await downloads[from].saveAs(saved);
        const names = dxfLayerNames(fs.readFileSync(saved, 'utf8'));
        for (const n of ['Wall', 'WALL (2)', 'dør']) assert(names.includes(n), `Saved DXF must have ${n}: ${names.join(', ')}`);
        const keys = names.map((n) => n.toUpperCase());
        assert(new Set(keys).size === keys.length, `Every name once in any letter case: ${names.join(', ')}`);
        const colorsBefore = JSON.stringify((await layers()).map((l) => [l.name, l.colorAci]).sort());
        // A browser download asks the user to confirm that it finished; this one did.
        const t1 = Date.now();
        while (Date.now() - t1 < 4000) {
          const verified = page.getByTestId('file-notice-download-verified');
          if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
          const dialog = page.getByTestId('confirm-dialog');
          if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
            await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
          }
          if (!(await dialog.isVisible().catch(() => false))) break;
          await page.waitForTimeout(100);
        }
        await openFile(saved, 'tvillinger gemt');
        const colorsAfter = JSON.stringify((await layers()).map((l) => [l.name, l.colorAci]).sort());
        assert(colorsAfter === colorsBefore, `Reopened layers/colors ${colorsAfter} must equal ${colorsBefore}`);
        return `Saved and reopened: ${names.length} layers, same colors`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
