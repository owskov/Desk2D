import assert from 'node:assert/strict';
import fs from 'node:fs';

// svg-folie-uden-ark-01. A sign maker draws a 200 × 80 mm sign with a hole, a label and an arc text and wants an SVG
// for a vinyl cutter. Before, the SVG had a white rectangle over the whole page (the cutter cuts it), a margin and the
// text as <text> with a font. Now Export SVG and Save As ask what the file is for. "For a cutter or plotter" writes
// no page, no margin and the true size; the dialog names the text first, and one click turns it into lines in the
// file while the drawing keeps its text. The choice is remembered. Text to Lines works on arc text, EXPLODE says why not.

const count = (svg, re) => (svg.match(re) ?? []).length;
const root = (svg) => {
  const m = /<svg [^>]*viewBox="([^"]+)" width="([^"]+)" height="([^"]+)"/.exec(svg);
  return { viewBox: m[1].split(/\s+/).map(Number), width: m[2], height: m[3] };
};

export default {
  id: 'svg_cutter_file',
  title: 'SVG for a cutter or plotter: no page or margin, true size, text named and turned into lines on request',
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
      await openSign('Skilt');

      await recordStep('Export SVG asks what the file is for; Esc cancels without a file', 'Ribbon › Output › Export SVG', 'Dialog', async () => {
        await (await exportButton()).click();
        await dialog.waitFor({ state: 'visible' });
        assert.equal(await page.getByTestId('svg-purpose-view').getAttribute('aria-checked'), 'true', 'for viewing is the first choice');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        return 'two choices, viewing preselected; Esc closes';
      });

      await recordStep('For viewing is as before: white page and a margin', 'Export SVG › For viewing › Export SVG', 'Dialog → file', async () => {
        const svg = await download(async () => {
          await (await exportButton()).click();
          await page.getByTestId('svg-purpose-view').click();
          await page.getByTestId('svg-export-confirm').click();
        });
        assert.equal(count(svg, /<rect [^>]*fill="#ffffff"/g), 1, 'one white page rectangle');
        assert.equal(count(svg, /<text /g), 5, 'SKILT + D E S K as text');
        assert.equal(root(svg).width, '220mm');
        return `viewing: 1 white rect, 5 <text>, ${root(svg).width} × ${root(svg).height}`;
      });

      await recordStep('For a cutter: the dialog names the text before the export', 'Export SVG › For a cutter or plotter', 'Dialog', async () => {
        await (await exportButton()).click();
        await page.getByTestId('svg-purpose-cut').click();
        const note = await page.getByTestId('svg-cut-text').innerText();
        assert.match(note, /A cutter does not cut text as letters/);
        assert.match(note, /2 text objects stay text in the file/);
        assert.equal(await page.getByTestId('svg-text-to-lines').isChecked(), false);
        return note.replace(/\s+/g, ' ').slice(0, 160);
      });

      await recordStep('One click turns the text into lines in the file; the drawing keeps its text', 'Tick › Export SVG', 'Dialog → file', async () => {
        const before = (await getActiveDoc(page)).entities.map((e) => e.type).sort().join(',');
        const svg = await download(async () => {
          await page.getByTestId('svg-text-to-lines').check();
          assert.doesNotMatch(await page.getByTestId('svg-cut-text').innerText(), /stay text/);
          await page.getByTestId('svg-export-confirm').click();
        });
        assert.equal(count(svg, /<rect /g), 0, 'no page rectangle');
        assert.equal(count(svg, /<text /g), 0, 'no <text> left');
        assert.equal(count(svg, /stroke-dasharray/g), 0, 'no dashes');
        assert.ok(count(svg, /<path /g) >= 10, `contour + strokes of 9 letters, got ${count(svg, /<path /g)} paths`);
        const r = root(svg);
        assert.equal(r.width, '200mm');
        assert.equal(r.height, '80mm');
        assert.deepEqual(r.viewBox, [0, -80, 200, 80]);
        const after = (await getActiveDoc(page)).entities.map((e) => e.type).sort().join(',');
        assert.equal(after, before, 'the drawing is not changed');
        assert.ok(!(await dialog.isVisible()), 'the dialog closes after the export');
        return `cutter: 0 rect, 0 <text>, ${count(svg, /<path /g)} <path>, 1 <circle>, ${r.width} × ${r.height}, viewBox ${r.viewBox.join(' ')}`;
      });

      await recordStep('The choice is remembered, also in Save As › SVG', 'Ctrl+Shift+S › SVG', 'Dialog → file', async () => {
        await (await exportButton()).click();
        assert.equal(await page.getByTestId('svg-purpose-cut').getAttribute('aria-checked'), 'true', 'Export SVG remembers the cutter');
        assert.equal(await page.getByTestId('svg-text-to-lines').isChecked(), true, 'and text to lines');
        await page.keyboard.press('Escape');
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Skilt-folie');
        await page.getByTestId('save-as-fmt-svg').click();
        assert.equal(await page.getByTestId('svg-purpose-cut').getAttribute('aria-checked'), 'true', 'Save As remembers it too');
        // Without a save picker the browser build gives the file as a download.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        const svg = await download(() => page.getByTestId('save-as-confirm-btn').click());
        assert.ok(svg, 'Save As wrote Skilt-folie.svg');
        assert.equal(count(svg, /<rect /g), 0);
        assert.equal(count(svg, /<text /g), 0);
        assert.equal(root(svg).width, '200mm');
        return `Save As: ${root(svg).width} × ${root(svg).height}, 0 rect, 0 <text>`;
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

      // svg-skaerefil-maal-01 (V3): a plate with X/Y and Ø dimensions and centre lines, on their own layers and on 0.
      // The file for a cutter leaves out the dimensions with arrows and text, leaders and helper layers by the shared
      // rule of 2D Nesting, says so before and after, and never writes an empty file without a word.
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
      const notice = page.getByTestId('file-notice');
      for (const [name, dimLayer] of [['Plade-maal', 'MÅL'], ['Plade-lag0', '0']]) {
        await recordStep(`For a cutter leaves out the dimensions and centre lines (${dimLayer})`, 'Export SVG › For a cutter or plotter › Export SVG', 'Dialog → file', async () => {
          await openPlate(name, plate(dimLayer, 'CENTER'));
          await (await exportButton()).click();
          await page.getByTestId('svg-purpose-cut').click();
          const before = await page.getByTestId('svg-cut-left-out-count').innerText();
          assert.equal(before, 'Left out of the file because a cutter would cut them: 3 dimensions, 2 helper lines.');
          const svg = await download(() => page.getByTestId('svg-export-confirm').click());
          assert.equal(count(svg, /<text /g), 0, 'no dimension text');
          assert.equal(count(svg, /<polygon /g), 0, 'no arrowheads');
          assert.equal(count(svg, /<line /g), 0, 'no dimension or centre lines');
          assert.equal(count(svg, /<circle /g), 1, 'the hole stays');
          assert.equal(count(svg, /<path /g), 1, 'the outline stays');
          assert.equal(root(svg).width, '140mm');
          await notice.waitFor({ state: 'visible' });
          assert.match(await notice.innerText(), /Left out of the file because a cutter would cut them: 3 dimensions, 2 helper lines\./);
          const ok = notice.getByRole('button', { name: /^OK$/ });
          if (await ok.isVisible().catch(() => false)) await ok.click();
          const ents = (await getActiveDoc(page)).entities;
          assert.equal(ents.filter((e) => e.type === 'dimension').length, 3, 'the drawing keeps its dimensions');
          return `${before} → 1 <path>, 1 <circle>, 0 <line>/<polygon>/<text>, ${root(svg).width}`;
        });
      }

      await recordStep('Nothing left to cut: Export is held back, For viewing still exports', 'Export SVG › For a cutter or plotter', 'Actionable error', async () => {
        await openPlate('Kun-maal', plate('MÅL', 'CENTER').filter((e) => e.type === 'dimension'));
        await (await exportButton()).click();
        await page.getByTestId('svg-purpose-cut').click();
        const why = await page.getByTestId('svg-cut-nothing').innerText();
        assert.match(why, /Nothing is left to cut: the drawing holds only dimensions and helper lines\. Choose For viewing/);
        assert.equal(await page.getByTestId('svg-export-confirm').isDisabled(), true, 'no empty file for a cutter');
        await page.getByTestId('svg-purpose-view').click();
        assert.equal(await page.getByTestId('svg-export-confirm').isDisabled(), false, 'For viewing is the way out');
        const svg = await download(() => page.getByTestId('svg-export-confirm').click());
        assert.equal(count(svg, /<rect [^>]*fill="#ffffff"/g), 1, 'viewing file as before');
        assert.equal(count(svg, /<text /g), 3, 'the dimensions are in the viewing file');
        return why.replace(/\s+/g, ' ').slice(0, 120);
      });

      assert.deepEqual(guards.telemetry.pageErrors, []);
      assert.deepEqual(guards.telemetry.consoleErrors, []);
    } finally {
      await context.close();
    }
  },
};
