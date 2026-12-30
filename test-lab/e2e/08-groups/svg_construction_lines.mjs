import assert from 'node:assert/strict';
import fs from 'node:fs';

// A sign maker sets out a 200 × 100 mm plate with a horizontal construction line (XLINE) through its middle and a
// RAY from its corner, then exports SVG. Before, the SVG silently had neither. Now both are drawn trimmed to the
// SVG frame, the frame is the plate's own, and the history says so. After NEST the SVG is a cutting file: then the
// construction lines are left out, so the cutter never cuts them, and the history says that too.

const MARK = '#ff00ff';

/** The frame in drawing coordinates (Y up) and the magenta <line> elements. */
function readSvg(svg) {
  const [x, y, w, h] = /<svg [^>]*viewBox="([^"]+)"/.exec(svg)[1].split(/\s+/).map(Number);
  const frame = { minX: x, maxX: x + w, minY: -(y + h), maxY: -y };
  const lines = [...svg.matchAll(/<line ([^>]*)\/>/g)]
    .map((m) => m[1])
    .filter((a) => a.includes(`stroke="${MARK}"`))
    .map((a) => {
      const n = (k) => Number(new RegExp(`\\b${k}="([^"]+)"`).exec(a)[1]);
      return { x1: n('x1'), y1: -n('y1'), x2: n('x2'), y2: -n('y2') };
    });
  return { frame, lines };
}

export default {
  id: 'svg_construction_lines',
  title: 'XLINE and RAY reach the SVG export trimmed to its frame; a cutting file after NEST leaves them out',
  commands: ['XLINE', 'RAY', 'SVGOUT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf, worldToPagePoint, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(7500);
    const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
    const clickAt = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    // `ask`: the drawing has no packed parts, so Export SVG first asks what the file is for (svg-folie-uden-ark-01).
    const exportSvg = async (ask = false) => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="SVGOUT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), (async () => {
        await btn.click();
        if (!ask) return;
        await page.getByTestId('svg-viewing-notice').waitFor();
        await page.getByTestId('svg-export-confirm').click();
      })()]);
      return fs.readFileSync(await dl.path()).toString('utf8');
    };
    const openFixture = async (name, entities) => {
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = name;
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.layers = fixture.document.layers.map((l) => (l.name === '0' ? { ...l, color: MARK } : l));
      fixture.document.entities = entities;
      await page.getByTestId('file-open-input').setInputFiles({
        name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitRaf(page);
    };
    const base = { layer: '0', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const plate = { ...base, id: 'plate', type: 'polyline', color: '#00aa00', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }] };
    try {
      await ctx.startBlankViaRibbon(page);
      await openFixture('Sign plate', [plate]);

      await recordStep('Draw an XLINE and a RAY with the mouse', 'Ribbon › Home › Draw · More curves › XLine / Ray › click, click', 'Verb-First (0 selection)', async () => {
        await clickRibbonTab(page, 'Home');
        await page.getByTestId('ribbon-draw-more').click();
        await waitRaf(page);
        await page.locator('[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="XLINE"]').first().click();
        await clickAt(20, 50);
        await clickAt(180, 50);
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Home');
        await page.getByTestId('ribbon-draw-more').click();
        await waitRaf(page);
        await page.locator('[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="RAY"]').first().click();
        await clickAt(0, 0);
        await clickAt(100, 100);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const types = (await getActiveDoc(page)).entities.map((e) => e.type).sort();
        assert.deepEqual(types, ['polyline', 'ray', 'xline'], `drawing holds ${types.join(', ')}`);
        return 'plate + XLINE through the middle + RAY from the corner';
      });

      await recordStep('Export SVG: both drawn trimmed to the plate\'s frame', 'Ribbon › Output › Export SVG', 'Download → file', async () => {
        const { frame, lines } = readSvg(await exportSvg(true));
        // The plate's own frame: 200 × 100 plus 5 % of the span on every side; the construction lines never make it larger.
        assert.ok(Math.abs(frame.minX + 10) < 1e-6 && Math.abs(frame.maxX - 210) < 1e-6 && Math.abs(frame.minY + 10) < 1e-6 && Math.abs(frame.maxY - 110) < 1e-6,
          `SVG frame ${JSON.stringify(frame)} is not the plate's`);
        assert.equal(lines.length, 2, `the SVG has ${lines.length} construction lines instead of 2`);
        const onEdge = (x, y) => Math.abs(x - frame.minX) < 1e-3 || Math.abs(x - frame.maxX) < 1e-3 || Math.abs(y - frame.minY) < 1e-3 || Math.abs(y - frame.maxY) < 1e-3;
        const xl = lines.find((l) => Math.abs(l.y1 - 50) < 1e-3 && Math.abs(l.y2 - 50) < 1e-3);
        assert.ok(xl && onEdge(xl.x1, xl.y1) && onEdge(xl.x2, xl.y2), 'the XLINE runs from frame edge to frame edge at y = 50');
        const ry = lines.find((l) => l !== xl);
        const ends = [[ry.x1, ry.y1], [ry.x2, ry.y2]];
        assert.ok(ends.some(([x, y]) => Math.abs(x) < 1e-3 && Math.abs(y) < 1e-3), 'the RAY starts at the plate corner');
        assert.ok(ends.some(([x, y]) => onEdge(x, y) && x > 0 && y > 0), 'the RAY ends on the frame, up and to the right');
        const logs = await lastLogs();
        assert.match(logs, /2 construction lines \(XLINE\/RAY\) are drawn trimmed to the SVG frame/);
        return `frame ${(frame.maxX - frame.minX).toFixed(0)} × ${(frame.maxY - frame.minY).toFixed(0)} mm, 2 trimmed lines, history note shown`;
      });

      await recordStep('After NEST the SVG is a cutting file: no construction lines, with a note', 'Open nested .f2d › Ribbon › Output › Export SVG', 'Download → file', async () => {
        const nested = { ...plate, nestCopy: { role: 'part', run: 'run-1', place: 0, sheet: 0 } };
        const xline = { ...base, id: 'xl', type: 'xline', color: 'BYLAYER', origin: { x: 0, y: 50 }, dir: { x: 1, y: 0 } };
        await openFixture('Nested plate', [nested, xline]);
        const svg = await exportSvg();
        const { lines } = readSvg(svg);
        assert.equal(lines.length, 0, 'a cutting file must not hold a construction line');
        assert.ok(!/<rect /.test(svg), 'no page rectangle in a cutting file');
        assert.match(await lastLogs(), /1 construction line \(XLINE\/RAY\) is left out of the cutting file, so it is never cut/);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'nested SVG: 0 construction lines, no page rectangle, history explains why';
      });
    } finally {
      await context.close();
    }
  },
};
