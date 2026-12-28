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

      assert.deepEqual(guards.telemetry.pageErrors, []);
      assert.deepEqual(guards.telemetry.consoleErrors, []);
    } finally {
      await context.close();
    }
  },
};
