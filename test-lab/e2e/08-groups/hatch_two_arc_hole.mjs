// hatch-to-buer-01, mouse-first in the real app (Core): a DXF whose round hole is a closed LWPOLYLINE of two half
// arcs (how many DXF files bring circles in). HATCH by click inside the plate leaves the hole empty on the canvas and
// Properties › Area shows 17172.57 mm² (was 20000.00); a D shape (line + half arc) gives 3926.99 and stays
// associative. Noun-first window selection + Ribbon › Hatch fills 2 loops and names the 1 open line it skipped.
// Saved as DXF and opened again, the hole is still empty. Synthetic drawing, no customer files.
import fs from 'node:fs/promises';
import path from 'node:path';

const PLATE_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  // Plate 200 × 100
  '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '200', '20', '0', '10', '200', '20', '100', '10', '0', '20', '100',
  // Hole Ø60 at (100, 50): two half arcs
  '0', 'LWPOLYLINE', '8', '0', '90', '2', '70', '1',
  '10', '70', '20', '50', '42', '1', '10', '130', '20', '50', '42', '1',
  // D shape at (300, 0): line, then a half arc R50 back
  '0', 'LWPOLYLINE', '8', '0', '90', '2', '70', '1',
  '10', '300', '20', '0', '10', '400', '20', '0', '42', '1',
  // An open line below the plate
  '0', 'LINE', '8', '0', '10', '0', '20', '-20', '11', '200', '21', '-20',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'hatch_two_arc_hole',
  title: 'HATCH respects a round hole drawn as a closed polyline of two arcs (DXF circles), area, canvas and DXF round trip',
  commands: ['HATCH', 'DXFOUT'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep } = ctx;
    const shots = process.env.HATCH_TWO_ARC_SHOTS || '';
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const tag = ` (${viewport.width})`;
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const click = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
      };
      const dragBox = async (from, to) => {
        const a = await worldToPagePoint(page, from.x, from.y);
        const b = await worldToPagePoint(page, to.x, to.y);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
      };
      // Bright (drawn) device pixels in a world-space box of the scene canvas.
      const ink = async (x1, y1, x2, y2) => {
        await waitRaf(page);
        const a = await worldToPagePoint(page, x1, y1);
        const b = await worldToPagePoint(page, x2, y2);
        return page.getByTestId('cad-scene-canvas').evaluate((canvas, { a, b }) => {
          const r = canvas.getBoundingClientRect();
          const sx = canvas.width / r.width;
          const sy = canvas.height / r.height;
          const data = canvas.getContext('2d').getImageData(
            Math.floor((Math.min(a.x, b.x) - r.x) * sx), Math.floor((Math.min(a.y, b.y) - r.y) * sy),
            Math.max(1, Math.floor(Math.abs(b.x - a.x) * sx)), Math.max(1, Math.floor(Math.abs(b.y - a.y) * sy)),
          ).data;
          let n = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i] > 140 && data[i + 1] > 140 && data[i + 2] > 140 && data[i + 3] > 140) n++;
          return n;
        }, { a, b });
      };
      const hatches = (d) => d.entities.filter((e) => e.type === 'hatch');
      const propsArea = async () => {
        const row = page.locator('.prop-kv', { has: page.locator('span', { hasText: /^Area$/ }) }).first();
        if (!(await row.isVisible())) {
          const rail = page.locator('[data-testid="props-edge-rail"] button');
          if (await rail.isVisible()) await rail.click();
        }
        await row.waitFor({ state: 'visible', timeout: 5000 });
        const value = (await row.locator('strong').innerText()).trim();
        const flyoutClose = page.locator('aside.props-dock.dock-flyout > .dock-header button.dock-close').first();
        if (await flyoutClose.isVisible()) {
          await flyoutClose.click();
          await waitRaf(page);
        }
        return value;
      };
      const zoom = async () => {
        await ctx.submitCli(page, 'ZOOM');
        await ctx.submitCli(page, 'W');
        await ctx.submitCli(page, '-20,-60');
        await ctx.submitCli(page, '420,140');
        await key('Escape');
      };
      const shot = async (name) => {
        if (!shots) return;
        await fs.mkdir(shots, { recursive: true });
        await page.screenshot({ path: path.join(shots, `${name}-${viewport.width}.png`) });
      };
      // The hole's inside (well clear of its outline) against a patch of plate of the same size.
      const holeInk = () => ink(88, 38, 112, 62);
      const plateInk = () => ink(20, 38, 44, 62);
      try {
        await page.setInputFiles('[data-testid="file-open-input"]', { name: 'TwoArcHole.dxf', mimeType: 'application/octet-stream', buffer: Buffer.from(PLATE_DXF) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 4, null, { timeout: 10000 });
        await zoom();
        const opened = await getActiveDoc(page);
        const hole = opened.entities.find((e) => e.type === 'polyline' && e.vertices.length === 2 && e.vertices.every((v) => v.bulge === 1));
        assert(hole && hole.closed, `The DXF hole must open as a closed polyline of two half arcs (got ${opened.entities.map((e) => `${e.type}/${e.vertices?.length}`).join(',')})`);

        await recordStep('HATCH by click around a two-arc hole', 'Command line HATCH > canvas click > Properties › Area', `Verb-first, mouse${tag}`, async () => {
          await ctx.submitCli(page, 'HATCH');
          await click(10, 10);
          await key('Enter');
          await key('Escape');
          const doc = await getActiveDoc(page);
          const h = hatches(doc);
          assert(h.length === 1 && h[0].loops.length === 2, `HATCH must fill the plate with the hole as an island (loops: ${h.map((x) => x.loops.length)})`);
          assert(JSON.stringify(h[0].associativeIds) === JSON.stringify([opened.entities[0].id, hole.id]), `The hatch must follow plate and hole (got ${JSON.stringify(h[0].associativeIds)})`);
          const inHole = await holeInk();
          const inPlate = await plateInk();
          assert(inPlate > 40 && inHole === 0, `The canvas must show hatch lines on the plate and none in the hole (plate ${inPlate}, hole ${inHole} pixels)`);
          await shot('hatch-two-arc-hole');
          await click(10, 10);
          const shown = await propsArea();
          await key('Escape');
          assert(/^17172\.57\s*mm²$/.test(shown), `Properties › Area must show 17172.57 mm² (got "${shown}")`);
          return `2 loops, associative, canvas plate ${inPlate} / hole ${inHole} bright pixels, Properties › Area = ${shown}`;
        });

        await recordStep('HATCH by click in a D shape (line + half arc)', 'Command line HATCH > canvas click > Properties › Area', `Verb-first, mouse${tag}`, async () => {
          await ctx.submitCli(page, 'HATCH');
          await click(350, 10);
          await key('Enter');
          await key('Escape');
          const doc = await getActiveDoc(page);
          const d = hatches(doc).find((x) => x.loops[0].every((p) => p.x >= 299));
          const dShape = doc.entities.find((e) => e.type === 'polyline' && e.vertices[0].x === 300);
          assert(d && JSON.stringify(d.associativeIds) === JSON.stringify([dShape.id]), `The D hatch must be associative to the D (got ${JSON.stringify(d?.associativeIds)})`);
          await click(350, 10);
          const shown = await propsArea();
          await key('Escape');
          assert(/^3926\.99\s*mm²$/.test(shown), `Properties › Area must show 3926.99 mm² (got "${shown}")`);
          return `D shape: associative, Properties › Area = ${shown}`;
        });

        await recordStep('Noun-first: window, Ribbon › Hatch, open line named', 'Window select > Ribbon > Home > Hatch', `Noun-first, mouse${tag}`, async () => {
          // Remove both hatches (two Undo steps), then select plate, hole and the open line with a window.
          await key('Control+z');
          await key('Control+z');
          assert(hatches(await getActiveDoc(page)).length === 0, 'Two Undo steps must remove both hatches');
          // Properties is docked open now (it showed the area): zoom again so the window lies in the visible canvas.
          await zoom();
          await dragBox({ x: -10, y: 110 }, { x: 210, y: -30 });
          const picked = (await state()).selectionIds;
          assert(picked.length === 3, `The window must pick plate, hole and line (got ${picked.length})`);
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Hatch$/i);
          const logs = (await state()).lastLogs || [];
          const doc = await getActiveDoc(page);
          const h = hatches(doc);
          await key('Escape');
          assert(h.length === 1 && h[0].loops.length === 2, `Ribbon › Hatch on the selection must fill 2 loops (got ${h.map((x) => x.loops.length)})`);
          assert(logs.some((l) => /HATCH: Filled 2 selected boundary loops/.test(l)), `History must say 2 loops (got ${logs.join(' | ')})`);
          assert(logs.some((l) => /HATCH: 1 picked object is not a closed boundary and was not filled\./.test(l)), `History must name the open line (got ${logs.join(' | ')})`);
          assert((await holeInk()) === 0, 'The hole must stay empty on the canvas');
          return `Filled 2 loops; "${logs.find((l) => /not a closed boundary/.test(l))}"`;
        });

        if (viewport.width === 1280) {
          await recordStep('Saved as DXF and opened again', 'DXFOUT > File > Open', `Round trip${tag}`, async () => {
            const [download] = await Promise.all([page.waitForEvent('download'), ctx.submitCli(page, 'DXFOUT')]);
            const bytes = await fs.readFile(await download.path());
            await page.setInputFiles('[data-testid="file-open-input"]', { name: 'TwoArcHole-out.dxf', buffer: bytes, mimeType: 'application/octet-stream' });
            await page.locator('.doc-tab.active[title^="TwoArcHole-out.dxf"]').waitFor();
            await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.hatch ?? 0) === 1, null, { timeout: 10000 });
            await zoom();
            const doc = await getActiveDoc(page);
            const h = hatches(doc);
            assert(h.length === 1 && h[0].loops.length === 2, `The reopened hatch must keep its hole (loops: ${h.map((x) => x.loops.length)})`);
            const inHole = await holeInk();
            const inPlate = await plateInk();
            assert(inPlate > 40 && inHole === 0, `Reopened: hatch lines on the plate, none in the hole (plate ${inPlate}, hole ${inHole})`);
            await shot('reopened-dxf');
            return `Reopened DXF: 2 loops, canvas plate ${inPlate} / hole ${inHole} bright pixels`;
          });
        }
        ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
