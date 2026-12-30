import assert from 'node:assert/strict';
import fs from 'node:fs';

const count = (svg, re) => (svg.match(re) ?? []).length;
const root = (svg) => {
  const m = /<svg [^>]*viewBox="([^"]+)" width="([^"]+)" height="([^"]+)"/.exec(svg);
  return { viewBox: m[1].split(/\s+/).map(Number), width: m[2], height: m[3] };
};

export default {
  id: 'svg_cutter_file',
  title: 'SVG viewing copies retain the full drawing and ignore old export preferences',
  commands: ['SVGOUT', 'SAVEAS', 'TXTEXP', 'EXPLODE'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf, worldToPagePoint, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: true });
    page.setDefaultTimeout(7500);
    const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const sign = [
      { ...base, id: 'kontur', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 80 }, { x: 0, y: 80 }] },
      { ...base, id: 'hul', type: 'circle', center: { x: 20, y: 40 }, radius: 10 },
      { ...base, id: 'tekst', type: 'text', text: 'SKILT', position: { x: 100, y: 30 }, height: 10, rotation: 0, align: 'center' },
      { ...base, id: 'bue', type: 'arctext', text: 'DESK', center: { x: 160, y: 40 }, radius: 25,
        startAngle: Math.PI / 6, endAngle: (5 * Math.PI) / 6, height: 8, side: 'convex' },
    ];
    const openSign = async (name) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = name;
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.entities = sign;
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitRaf(page);
    };
    const exportButton = async () => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="SVGOUT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      return btn;
    };
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), action()]);
      return fs.readFileSync(await dl.path()).toString('utf8');
    };
    const dialog = page.getByTestId('svg-export-dialog');
    const onE = [160 + 28 * Math.cos((105 * Math.PI) / 180), 40 + 28 * Math.sin((105 * Math.PI) / 180)];
    try {
      await ctx.startBlankViaRibbon(page);
      await page.evaluate(() => {
        localStorage.setItem('desk2d.svgPurpose', 'cut');
        localStorage.setItem('desk2d.svgTextToLines', '1');
      });
      await openSign('Skilt');

      await recordStep('Export SVG confirms the viewing copy and Escape cancels', 'Ribbon › Output › Export SVG', 'Dialog', async () => {
        await (await exportButton()).click();
        await dialog.waitFor({ state: 'visible' });
        assert.equal(await dialog.getByTestId('svg-viewing-notice').isVisible(), true);
        assert.equal(await dialog.getByRole('radio').count(), 0);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        return 'Viewing notice, Escape closes';
      });

      await recordStep('For viewing is as before: white page and a margin', 'Export SVG › For viewing › Export SVG', 'Dialog → file', async () => {
        const svg = await download(async () => {
          await (await exportButton()).click();
          await page.getByTestId('svg-viewing-notice').waitFor();
          await page.getByTestId('svg-export-confirm').click();
        });
        assert.equal(count(svg, /<rect [^>]*fill="#ffffff"/g), 1, 'one white page rectangle');
        assert.equal(count(svg, /<text /g), 5, 'SKILT + D E S K as text');
        assert.equal(root(svg).width, '220mm');
        return `viewing: 1 white rect, 5 <text>, ${root(svg).width} × ${root(svg).height}`;
      });

      await recordStep('Save As ignores obsolete SVG preferences', 'Ctrl+Shift+S › SVG', 'Dialog → file', async () => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Skilt-folie');
        const option = page.getByTestId('save-as-fmt-svg');
        await option.click();
        assert.equal(await option.getAttribute('aria-checked'), 'true');
        assert.match(await option.innerText(), /For viewing/i);
        assert.doesNotMatch(await option.innerText(), /laser/i);
        assert.equal(await page.getByTestId('svg-viewing-notice').isVisible(), true);
        assert.equal(await page.getByTestId('svg-text-to-lines').count(), 0);
        // Without a save picker the browser build gives the file as a download.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        const svg = await download(() => page.getByTestId('save-as-confirm-btn').click());
        assert.ok(svg, 'Save As wrote Skilt-folie.svg');
        assert.equal(count(svg, /<rect /g), 1);
        assert.equal(count(svg, /<text /g), 5);
        assert.equal(root(svg).width, '220mm');
        return 'Save As preserves the page, margin and text';
      });

      await recordStep('Text to Lines on the arc text: strokes on the arc, in the letters\' place', 'Ribbon › Power Edit › Text to Lines › click the arc text › Enter', 'Verb-First', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Power Edit');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="TXTEXP"]').first().click();
        await waitRaf(page);
        // The middle of the E: the letters sit at 135°, 105°, 75° and 45°, half a letter outside r = 25.
        const p = await worldToPagePoint(page, ...onE);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        await submitCli(page, '');
        await waitRaf(page);
        const ents = (await getActiveDoc(page)).entities;
        assert.ok(!ents.some((e) => e.type === 'arctext'), `arc text converted: ${await lastLogs()}`);
        const strokes = ents.filter((e) => e.type === 'polyline' && e.id !== 'kontur');
        assert.ok(strokes.length >= 4, `D E S K strokes: ${strokes.length}`);
        for (const pt of strokes.flatMap((s) => s.vertices)) {
          const r = Math.hypot(pt.x - 160, pt.y - 40);
          assert.ok(r > 25 - 4 && r < 25 + 8 * 1.3, `stroke point off the arc: r = ${r.toFixed(2)}`);
        }
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert.ok((await getActiveDoc(page)).entities.some((e) => e.type === 'arctext'), 'one Undo brings the arc text back');
        return `${strokes.length} strokes between r = 21 and r = 35.4; Undo restores the arc text`;
      });

      await recordStep('EXPLODE on arc text says what to do instead', 'Type EXPLODE › click the arc text', 'Actionable error', async () => {
        await submitCli(page, 'EXPLODE');
        const p = await worldToPagePoint(page, ...onE);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        const logs = await lastLogs();
        assert.match(logs, /Arc text cannot be exploded\. Use Text to Lines \(TXTEXP\) to turn it into lines\./);
        assert.ok((await getActiveDoc(page)).entities.some((e) => e.type === 'arctext'), 'the arc text is unchanged');
        await page.keyboard.press('Escape');
        return 'EXPLODE points to Text to Lines';
      });

      const layerDef = (name, extra = {}) => ({ name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: -1,
        visible: true, frozen: false, locked: false, printable: true, ...extra });
      const plate = (dimLayer, centreLayer) => [
        { ...base, id: 'plade', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 140, y: 0 }, { x: 140, y: 60 }, { x: 0, y: 60 }] },
        { ...base, id: 'hul', type: 'circle', center: { x: 50, y: 40 }, radius: 5 },
        { ...base, id: 'mx', layer: dimLayer, type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 50, y: 40 }, textPos: { x: 25, y: -15 } },
        { ...base, id: 'my', layer: dimLayer, type: 'dimension', dimType: 'linear', linearDir: 'vertical', p1: { x: 0, y: 0 }, p2: { x: 50, y: 40 }, textPos: { x: -15, y: 20 } },
        { ...base, id: 'md', layer: dimLayer, type: 'dimension', dimType: 'diameter', p1: { x: 50, y: 40 }, p2: { x: 53.54, y: 43.54 }, textPos: { x: 70, y: 50 } },
        { ...base, id: 'c1', layer: centreLayer, type: 'line', p1: { x: 42, y: 40 }, p2: { x: 58, y: 40 } },
        { ...base, id: 'c2', layer: centreLayer, type: 'line', p1: { x: 50, y: 32 }, p2: { x: 50, y: 48 } },
      ];
      const openPlate = async (name, entities) => {
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        fixture.document.name = name;
        fixture.document.activeSpace = 'model';
        fixture.document.settings.units = 'mm';
        const names = new Set(fixture.document.layers.map((l) => l.name));
        for (const l of [layerDef('MÅL'), layerDef('CENTER', { linetype: 'CENTER' })]) if (!names.has(l.name)) fixture.document.layers.push(l);
        fixture.document.entities = entities;
        await page.getByTestId('file-open-input').setInputFiles({
          name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
        });
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
      };
      for (const [name, dimLayer] of [['Plade-maal', 'MÅL'], ['Plade-lag0', '0']]) {
        await recordStep('Viewing copy retains dimensions on ' + dimLayer, 'SVGOUT › Export SVG', 'Dialog → file', async () => {
          await openPlate(name, plate(dimLayer, 'CENTER'));
          await submitCli(page, 'SVGOUT');
          await dialog.waitFor();
          assert.equal(await dialog.getByTestId('svg-purpose-cut').count(), 0);
          const svg = await download(() => page.getByTestId('svg-export-confirm').click());
          assert.equal(count(svg, /<rect [^>]*fill="#ffffff"/g), 1);
          assert.equal(count(svg, /<text /g), 3);
          assert.match(svg, /layer-CENTER/);
          return 'Dimensions and centre lines retained';
        });
      }

      assert.deepEqual(guards.telemetry.pageErrors, []);
      assert.deepEqual(guards.telemetry.consoleErrors, []);
    } finally {
      await context.close();
    }
  },
};
