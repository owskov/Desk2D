import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 8.G[layer_name_case] — laymrg-retning-01 (K3): a DXF names a line's layer "Walls" while its LAYER table has WALLS.
 * The line was drawn and frozen with WALLS, but Properties showed "Layer 0". Opened with the mouse, the line now lies
 * on WALLS: Properties shows WALLS, LAYISO isolates WALLS, and Save As DXF writes WALLS.
 *
 * Synthetic DXF only, written to a temporary folder; downloads go there too.
 */
const MIXED_CASE_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$CLAYER', '8', '0', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '3',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'WALLS', '70', '0', '62', '1', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'TEXT', '70', '0', '62', '2', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'Walls', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'TEXT', '10', '0', '20', '40', '11', '100', '21', '40',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'layer_name_case',
  title: 'Layer names in another letter case: a DXF line on "Walls" lies on WALLS in Properties, LAYISO and Save As DXF',
  commands: ['OPEN', 'PROPERTIES', 'LAYISO', 'SAVEAS'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, waitRaf, worldToPagePoint, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laycase-'));
    const fixture = path.join(tmp, 'mixed-case.dxf');
    fs.writeFileSync(fixture, MIXED_CASE_DXF);
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const click = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const propsLayer = async () => {
      // The row label also finds the field in builds from before data-testid="props-layer" (red run before the fix).
      const select = page.getByTestId('props-layer').or(page.locator('.prop-row:has(> label:text-is("Layer")) select')).first();
      if (!(await select.isVisible().catch(() => false))) {
        const rail = page.locator('[data-testid="props-edge-rail"] button');
        if (await rail.isVisible().catch(() => false)) await rail.click();
        else await page.locator('[data-dock-toggle="props"]').first().click();
      }
      await select.waitFor({ state: 'visible', timeout: 4000 });
      return select;
    };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));

      await recordStep('Layer names', 'Open > mixed-case.dxf, click the wall line', 'Properties shows the layer', async () => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(fixture);
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('mixed-case'), null, { timeout: 15000 });
        await waitRaf(page);
        for (const input of ['ZOOM', 'W', '-20,-20', '120,60']) await submitCli(page, input);
        await key('Escape');
        await click(50, 0);
        const s = await state();
        assert(s.selectionIds.length === 1, `Clicking the wall line must select it (${s.selectionIds.length})`);
        const select = await propsLayer();
        const shown = await select.inputValue();
        assert(shown === 'WALLS', `Properties must show the layer WALLS for the line saved on "Walls", got "${shown}"`);
        const wall = (await getActiveDoc(page)).entities.find((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-9);
        assert(wall?.layer === 'WALLS', `The line must lie on WALLS, got "${wall?.layer}"`);
        return 'Opened with the mouse; the "Walls" line lies on WALLS and Properties shows WALLS';
      });

      await recordStep('Layer names', 'Click the wall line > LAYISO, then LAYUNISO', 'Isolate finds the layer', async () => {
        await key('Escape');
        await click(50, 0);
        await submitCli(page, 'LAYISO');
        await waitRaf(page);
        let layers = (await getActiveDoc(page)).layers;
        const walls = layers.find((l) => l.name === 'WALLS');
        const text = layers.find((l) => l.name === 'TEXT');
        assert(walls?.visible === true && text?.visible === false, `LAYISO must keep WALLS on and turn TEXT off: ${JSON.stringify(layers.map((l) => [l.name, l.visible]))}`);
        await submitCli(page, 'LAYUNISO');
        await waitRaf(page);
        layers = (await getActiveDoc(page)).layers;
        assert(layers.every((l) => l.visible), 'LAYUNISO must turn every layer on again');
        return 'LAYISO isolates WALLS; LAYUNISO restores';
      });

      await recordStep('Layer names', 'Save As DXF', 'Export writes the layer name', async () => {
        await key('Escape');
        const download = page.waitForEvent('download', { timeout: 15000 });
        await submitCli(page, 'DXFOUT');
        const d = await download;
        const file = path.join(tmp, 'out', d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim());
        const entities = lines.indexOf('ENTITIES');
        const layerRefs = [];
        for (let i = entities; i > 0 && i < lines.length - 1; i++) {
          if (lines[i] === 'ENDSEC') break;
          if (lines[i] === '8' && (i - entities) % 2 === 1) layerRefs.push(lines[i + 1]);
        }
        assert(layerRefs.includes('WALLS') && !layerRefs.includes('Walls'), `DXF entities must name WALLS: ${layerRefs.join(', ')}`);
        return `Saved DXF names the layers ${[...new Set(layerRefs)].join(', ')}`;
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
