import fs from 'node:fs/promises';

// Synthetic flange: Ø200 outline, Ø60 centre bore and 8 holes Ø14 on a Ø150 pitch circle, first hole at 22.5°.
const HOLES = Array.from({ length: 8 }, (_, i) => {
  const a = ((22.5 + 45 * i) * Math.PI) / 180;
  return { x: 75 * Math.cos(a), y: 75 * Math.sin(a) };
});
const circle = (x, y, r) => [0, 'CIRCLE', 8, '0', 10, x.toFixed(6), 20, y.toFixed(6), 40, r];
const fixture = ['0', 'SECTION', 2, 'ENTITIES',
  ...circle(0, 0, 100), ...circle(0, 0, 30), ...HOLES.flatMap((h) => circle(h.x, h.y, 7)),
  0, 'ENDSEC', 0, 'EOF', ''].join('\n');
// Two flanges side by side on one axis, both with a bore, like the reference (own check r2 bank-f-060):
// Ø220/Ø140 with 12 holes Ø14 on Ø180 (first at 15°) and Ø160/Ø60 with 6 holes Ø12 on Ø120 (first at 30°).
const ring = (cx, n, start, pr, r) => Array.from({ length: n }, (_, i) => {
  const a = ((start + (360 / n) * i) * Math.PI) / 180;
  return circle(cx + pr * Math.cos(a), pr * Math.sin(a), r);
}).flat();
const twoFlanges = ['0', 'SECTION', 2, 'ENTITIES',
  ...circle(0, 0, 110), ...circle(0, 0, 70), ...ring(0, 12, 15, 90, 7),
  ...circle(300, 0, 80), ...circle(300, 0, 30), ...ring(300, 6, 30, 60, 6),
  0, 'ENDSEC', 0, 'EOF', ''].join('\n');

/** Entities of a DXF text as {type, codes}. */
function dxfEntities(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let cur = null;
  let inEntities = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const value = lines[i + 1].trim();
    if (code === '2' && value === 'ENTITIES') inEntities = true;
    if (code === '0') {
      if (value === 'ENDSEC') inEntities = false;
      cur = inEntities ? { type: value, codes: {} } : null;
      if (cur) out.push(cur);
    } else if (cur) {
      (cur.codes[code] ??= []).push(value);
    }
  }
  return out;
}

export default {
  id: 'bolt_holes',
  title: 'Bolt Holes: own Ribbon icon, verb/noun-first, live preview of radial centerlines + main centerlines, Both/Center marks/Pitch circle, hole toggling, clear error, Esc, one-step Undo, no double lines on a second run, DXF',
  commands: ['BOLTHOLES'],
  async run(ctx) {
    const { assert, submitCli, recordStep, worldToPagePoint, waitRaf, clickRibbonTab, clickRibbonTool, getActiveDoc } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const tag = ' at ' + viewport.width;
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const prompt = () => page.getByTestId('cli-prompt').innerText();
      const logs = async () => (await summary()).lastLogs.join('\n');
      const chip = (name) => page.locator('.cli-opt-chip', { hasText: new RegExp('^' + name + '$') }).first();
      const clickWorld = async (x, y, opts) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y, opts);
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
      // Ink of the live preview on the overlay canvas at world points (7×7 device pixels around each).
      const overlayInk = async (world) => page.evaluate(async (pts) => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
        const rect = ov.getBoundingClientRect();
        const sx = ov.width / rect.width, sy = ov.height / rect.height;
        const g = ov.getContext('2d');
        let hits = 0;
        for (const p of pts) {
          const x = Math.round((p.x - rect.left) * sx) - 3, y = Math.round((p.y - rect.top) * sy) - 3;
          const d = g.getImageData(x, y, 7, 7).data;
          let ink = false;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 20) ink = true;
          if (ink) hits++;
        }
        return hits;
      }, await Promise.all(world.map((p) => worldToPagePoint(page, p.x, p.y))));
      const polar = (r, deg) => ({ x: r * Math.cos((deg * Math.PI) / 180), y: r * Math.sin((deg * Math.PI) / 180) });
      // On the pitch circle midway between holes.
      const pitchInk = () => overlayInk([0, 45, 90, 135, 180, 225, 270, 315].map((deg) => polar(75, deg)));
      // On each hole's radial centerline, just outside the hole (radius 7, line reaches 1.5 × 7 past the centre).
      const radialInk = () => overlayInk(HOLES.map((_, i) => polar(75 + 7.6, 22.5 + 45 * i)));
      // Where a horizontal cross arm of each hole would be (beside the hole, off the radial line and the pitch circle).
      const crossInk = () => overlayInk(HOLES.map((h) => ({ x: h.x + (h.x > 0 ? 7.6 : -7.6), y: h.y })));
      // On the main centerlines, between the pattern and the outline.
      const axisInk = () => overlayInk([{ x: 92, y: 0 }, { x: -92, y: 0 }, { x: 0, y: 92 }, { x: 0, y: -92 }]);
      /** The CENTER lines in the drawing, checked against the reference layout. */
      const checkLayout = (doc) => {
        const lines = doc.entities.filter((e) => e.type === 'line' && e.layer === 'CENTER');
        const axes = lines.filter((l) => (Math.abs(l.p1.y) < 1e-6 && Math.abs(l.p2.y) < 1e-6 && Math.min(l.p1.x, l.p2.x) < -100 && Math.max(l.p1.x, l.p2.x) > 100) ||
          (Math.abs(l.p1.x) < 1e-6 && Math.abs(l.p2.x) < 1e-6 && Math.min(l.p1.y, l.p2.y) < -100 && Math.max(l.p1.y, l.p2.y) > 100));
        assert(axes.length === 2, 'Expected a horizontal and a vertical main centerline past the Ø200 outline: ' + JSON.stringify(axes));
        for (const h of HOLES) {
          const ux = h.x / 75, uy = h.y / 75;
          const radial = lines.filter((l) => [l.p1, l.p2].every((p) => Math.abs(ux * p.y - uy * p.x) < 1e-6) &&
            Math.min(ux * l.p1.x + uy * l.p1.y, ux * l.p2.x + uy * l.p2.y) < 75 - 7 && Math.max(ux * l.p1.x + uy * l.p1.y, ux * l.p2.x + uy * l.p2.y) > 75 + 7);
          assert(radial.length === 1, `Hole at (${h.x.toFixed(2)}, ${h.y.toFixed(2)}) needs one radial centerline past its edge, got ${radial.length}`);
          const cross = lines.filter((l) => (Math.abs(l.p1.y - l.p2.y) < 1e-6 || Math.abs(l.p1.x - l.p2.x) < 1e-6) &&
            Math.hypot((l.p1.x + l.p2.x) / 2 - h.x, (l.p1.y + l.p2.y) / 2 - h.y) < 1e-6);
          assert(!cross.length, 'No horizontal/vertical cross on a hole of the pattern');
        }
        return lines.length;
      };
      const openRibbonTool = async () => {
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^Bolt Holes$/);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'BOLTHOLES', null, { timeout: 3000 });
      };
      const centerCount = async () => (await summary()).entityCountsByLayer.CENTER ?? 0;
      try {
        await recordStep('BOLTHOLES', 'Annotate > Bolt Holes', 'Own Ribbon icon: a pitch circle with small holes' + tag, async () => {
          await clickRibbonTab(page, 'Annotate');
          const btn = page.locator('.cad-tool-btn[data-ribbon-cmd="BOLTHOLES"]').first();
          await btn.waitFor();
          const icon = await btn.evaluate((b) => {
            const svg = b.querySelector('svg');
            const box = svg.getBoundingClientRect();
            return { circles: svg.querySelectorAll('circle').length, arcs: (svg.innerHTML.match(/A8 8/g) || []).length, w: box.width, h: box.height };
          });
          assert(icon.circles === 6 && icon.arcs === 6, 'Bolt Holes needs its own icon (6 holes on a pitch circle), not the Circle icon: ' + JSON.stringify(icon));
          assert(icon.w >= 14 && icon.w <= 21 && icon.h === icon.w, 'Icon size: ' + JSON.stringify(icon));
          return `icon: 6 holes on a pitch circle (${icon.w} px)`;
        });

        await page.setInputFiles('[data-testid="file-open-input"]', { name: 'Flange.dxf', buffer: Buffer.from(fixture), mimeType: 'application/octet-stream' });
        await page.locator('.doc-tab.active[title^="Flange.dxf"]').waitFor();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 10);
        await submitCli(page, 'ZE');
        await page.keyboard.press('Escape');
        const start = await summary();
        assert(!start.selectionIds.length && !start.activeCommand, 'Expected an idle drawing with nothing selected');

        await recordStep('BOLTHOLES', 'Annotate > Bolt Holes', 'Verb-first: box, preview, modes, toggle, Apply' + tag, async () => {
          await openRibbonTool();
          let s = await summary();
          assert(s.activeCommand.mode === 'SELECT', 'Verb-first must ask for the holes on the canvas');
          assert(/Click the edge of each hole or drag a box/.test(await prompt()), 'Missing pick instruction: ' + await prompt());
          await page.keyboard.press('Enter');
          await waitRaf(page);
          s = await summary();
          assert(s.activeCommand?.name === 'BOLTHOLES' && s.activeCommand.mode === 'SELECT', 'Enter with nothing must keep asking (no dead end)');
          assert((await pitchInk()) === 0, 'No preview before holes are picked');
          await dragBox({ x: -115, y: 115 }, { x: 115, y: -115 });
          assert((await summary()).selectionIds.length === 10, 'The box must pick all 10 circles');
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 3000 });
          const p = await prompt();
          // The count is the 8 holes of the pattern; the bore and outline in the middle get the main centerlines.
          assert(p.includes('· 8 holes ·') && p.includes('pitch circle Ø150 through 8 holes (8 × 45°)') &&
            p.includes('the circles in the middle get the main centerlines'), 'Preview prompt: ' + p);
          assert(await chip('Both').getAttribute('aria-pressed') === 'true', 'Both must be the default');
          assert((await pitchInk()) >= 7, 'Live preview must draw the pitch circle');
          assert((await radialInk()) >= 7, 'Live preview must draw a radial centerline through each hole: ' + await radialInk());
          assert((await axisInk()) === 4, 'Live preview must draw the main centerlines through the centre: ' + await axisInk());
          assert((await crossInk()) === 0, 'Both on a valid pattern must not draw a cross on each hole: ' + await crossInk());
          assert(p.includes('Radial centerlines + pitch circle'), 'Preview prompt must say radial centerlines: ' + p);
          assert((await summary()).entityCount === 10, 'The preview must not change the drawing');

          await chip('Center marks').click();
          await waitRaf(page);
          assert(await chip('Center marks').getAttribute('aria-pressed') === 'true', 'Center marks not selected');
          assert((await pitchInk()) <= 1, 'Center marks only must hide the pitch circle in the preview');
          assert((await crossInk()) >= 7, 'Center marks shows a plain cross on each hole: ' + await crossInk());
          await chip('Pitch circle').click();
          await waitRaf(page);
          assert((await pitchInk()) >= 7, 'Pitch circle must come back in the preview');
          await chip('Both').click();
          await waitRaf(page);

          // Click hole 4 (at 157.5°) on its rim to leave it out, then again to take it back.
          const h = HOLES[3];
          await clickWorld(h.x, h.y + 7);
          assert((await prompt()).includes('through 7 holes'), 'Clicking a hole must remove it: ' + await prompt());
          await clickWorld(h.x, h.y + 7);
          assert((await prompt()).includes('8 × 45°'), 'Clicking it again must add it back: ' + await prompt());

          await chip('Apply').click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
          s = await summary();
          assert(s.entityCount === 21 && (await centerCount()) === 11, `Expected 8 radial + 2 main centerlines and 1 pitch circle on CENTER, got ${s.entityCount} / ${await centerCount()}`);
          assert(s.undoDepth === start.undoDepth + 1, 'Apply must be one undo step');
          assert(!s.selectionIds.length, 'Nothing should stay selected');
          const doc = await getActiveDoc(page);
          const pcd = doc.entities.find((e) => e.type === 'circle' && e.layer === 'CENTER');
          assert(pcd && Math.abs(pcd.radius - 75) < 1e-6 && Math.abs(pcd.center.x) < 1e-6 && Math.abs(pcd.center.y) < 1e-6 && pcd.linetype === 'CENTER',
            'Pitch circle Ø150 at the centre on CENTER: ' + JSON.stringify(pcd));
          assert(checkLayout(doc) === 10, 'Expected 10 centerlines');
          assert(/Added radial centerlines on 8 holes, 2 main centerlines and pitch circle Ø150/.test(await logs()), 'Missing result message: ' + await logs());

          // Running it again on the same holes adds nothing: no double lines.
          await dragBox({ x: -115, y: 115 }, { x: 115, y: -115 });
          await openRibbonTool();
          assert((await prompt()).includes('Nothing to add: These centerlines and the pitch circle are already in the drawing.'), 'Second run: ' + await prompt());
          // The pitch circle drawn by the first run is not taken for a hole (User Test r1 bank-f-060).
          assert((await prompt()).includes('· 8 holes ·') && !(await prompt()).includes('same center'), 'Second run counts: ' + await prompt());
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
          s = await summary();
          assert(s.entityCount === 21 && s.undoDepth === start.undoDepth + 1, 'A second run must add nothing and no undo step');

          await page.keyboard.press('Control+Z');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 10, null, { timeout: 3000 });
          assert((await summary()).undoDepth === start.undoDepth && (await centerCount()) === 0, 'One Undo must remove everything');
          return '11 entities on CENTER (8 radial + 2 main centerlines + pitch circle), preview ink 8/8, second run adds nothing, Ctrl+Z back to 10 in one step';
        });

        await recordStep('BOLTHOLES', 'Annotate > Bolt Holes', 'Noun-first: preview at once, Esc leaves nothing, Enter applies' + tag, async () => {
          await dragBox({ x: -115, y: 115 }, { x: 115, y: -115 });
          assert((await summary()).selectionIds.length === 10, 'Select first');
          await openRibbonTool();
          const s = await summary();
          assert(s.activeCommand.step === 0 && (await prompt()).includes('8 × 45°'), 'Noun-first must open the preview directly');
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
          let after = await summary();
          assert(after.entityCount === 10 && after.undoDepth === start.undoDepth, 'Esc must leave the drawing unchanged');
          assert((await pitchInk()) === 0, 'Esc must remove the preview');
          await dragBox({ x: -115, y: 115 }, { x: 115, y: -115 });
          await openRibbonTool();
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
          after = await summary();
          assert(after.entityCount === 21 && after.undoDepth === start.undoDepth + 1, 'Enter must apply in one step');
          return 'Esc: 10 entities and no undo step; Enter: 21 entities, one undo step';
        });

        if (viewport.width === 1280) {
          await recordStep('BOLTHOLES', 'File > DXF', 'Result survives DXF export' + tag, async () => {
            const [download] = await Promise.all([page.waitForEvent('download'), submitCli(page, 'DXFOUT')]);
            const ents = dxfEntities(await fs.readFile(await download.path(), 'utf8'));
            const onCenter = ents.filter((e) => e.codes['8']?.[0] === 'CENTER');
            const pcd = onCenter.filter((e) => e.type === 'CIRCLE');
            assert(pcd.length === 1 && Math.abs(Number(pcd[0].codes['40'][0]) - 75) < 1e-6, 'DXF pitch circle: ' + JSON.stringify(pcd));
            assert(onCenter.filter((e) => e.type === 'LINE').length === 10, 'DXF must hold 10 centerlines on CENTER');
            // Reopen the exported DXF: the same centerlines come back.
            const bytes = await fs.readFile(await download.path());
            await page.setInputFiles('[data-testid="file-open-input"]', { name: 'Flange-out.dxf', buffer: bytes, mimeType: 'application/octet-stream' });
            await page.locator('.doc-tab.active[title^="Flange-out.dxf"]').waitFor();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 21);
            assert(checkLayout(await getActiveDoc(page)) === 10, 'Reopened DXF must hold the same 10 centerlines');
            await page.locator('.doc-tab[title^="Flange.dxf"]').first().click();
            await page.locator('.doc-tab.active[title^="Flange.dxf"]').waitFor();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 21);
            assert(ents.filter((e) => e.type === 'CIRCLE' && e.codes['8']?.[0] === '0').length === 10, 'The 10 original circles must be unchanged');
            return 'DXF: 1 CIRCLE R75 and 10 LINE on CENTER, 10 original circles on 0; reopened with the same layout';
          });

          await recordStep('BOLTHOLES', 'Annotate > Bolt Holes', 'Too few holes: clear message, nothing added, Center marks still works' + tag, async () => {
            await page.keyboard.press('Control+Z');
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 10, null, { timeout: 3000 });
            await page.keyboard.press('Escape');
            await openRibbonTool();
            for (const h of HOLES.slice(0, 2)) await clickWorld(h.x + 7, h.y);
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 3000 });
            // The reason is in the preview itself, not only in the history (User Test r1).
            assert((await prompt()).includes('Center marks · No pitch circle: A pitch circle needs at least 3 holes (2 selected)'), 'Missing reason: ' + await prompt());
            assert(await chip('Center marks').getAttribute('aria-pressed') === 'true', 'Without a pitch circle the default is Center marks');
            await chip('Pitch circle').click();
            await waitRaf(page);
            assert((await prompt()).includes('No pitch circle: A pitch circle needs at least 3 holes'), 'Prompt must explain: ' + await prompt());
            await chip('Apply').click();
            await waitRaf(page);
            let s = await summary();
            assert(s.entityCount === 10 && s.activeCommand?.name === 'BOLTHOLES', 'Nothing may be added and the tool stays open');
            assert(/Nothing added\. No pitch circle/.test(await logs()), 'Missing blocked message');
            await chip('Center marks').click();
            await chip('Apply').click();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
            s = await summary();
            assert(s.entityCount === 14 && (await centerCount()) === 4, 'Two crosses expected');
            await page.keyboard.press('Control+Z');
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 10, null, { timeout: 3000 });
            return '2 holes: reason shown, Apply blocked for the pitch circle, 2 crosses with Center marks, Undo';
          });

          await recordStep('BOLTHOLES', 'Annotate > Bolt Holes', 'Two flanges with bores in one selection: a pattern each, Center marks counts holes' + tag, async () => {
            await page.keyboard.press('Escape');
            await page.setInputFiles('[data-testid="file-open-input"]', { name: 'Flanges.dxf', buffer: Buffer.from(twoFlanges), mimeType: 'application/octet-stream' });
            await page.locator('.doc-tab.active[title^="Flanges.dxf"]').waitFor();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 22);
            await submitCli(page, 'ZE');
            await page.keyboard.press('Escape');
            await dragBox({ x: -125, y: 125 }, { x: 395, y: -125 });
            assert((await summary()).selectionIds.length === 22, 'The box must pick all 22 circles');
            await openRibbonTool();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 3000 });
            await chip('Center marks').click();
            await waitRaf(page);
            const marks = await prompt();
            assert(marks.includes('· 18 holes · Center marks · the circles in the middle also get center marks') && !marks.includes('same center'),
              'Center marks must count the 18 holes, not the bores and outlines: ' + marks);
            await chip('Both').click();
            await waitRaf(page);
            const both = await prompt();
            assert(both.includes('· 18 holes · Radial centerlines + 2 pitch circles Ø180 through 12 holes (12 × 30°) + Ø120 through 6 holes (6 × 60°)'),
              'Each flange needs its own pitch circle: ' + both);
            await chip('Apply').click();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
            const doc = await getActiveDoc(page);
            const pcds = doc.entities.filter((e) => e.type === 'circle' && e.layer === 'CENTER').map((e) => [Math.round(e.center.x), Math.round(e.radius)]).sort((x, y) => x[0] - y[0]);
            assert(JSON.stringify(pcds) === '[[0,90],[300,60]]', 'Pitch circles: ' + JSON.stringify(pcds));
            const crosses = doc.entities.filter((e) => e.type === 'line' && e.layer === 'CENTER' && Math.abs(e.p1.y - e.p2.y) < 1e-6 &&
              Math.abs(e.p1.y) > 1 && Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) < 40);
            assert(!crosses.length, 'No horizontal cross arm on a hole off the axis: ' + crosses.length);
            return 'Center marks: 18 holes; Both: Ø180 × 12 and Ø120 × 6 pitch circles, no crosses on the holes';
          });

          await recordStep('BOLTHOLES', 'Annotate > Bolt Holes', 'One hole off the circle: the bore and outline are not counted as a hole' + tag, async () => {
            // The 12-hole flange of the reference with its second hole moved 2 mm (User Test r3 bank-f-060).
            const holes = Array.from({ length: 12 }, (_, i) => {
              const a = ((15 + 30 * i) * Math.PI) / 180;
              return circle(90 * Math.cos(a) + (i === 1 ? 2 : 0), 90 * Math.sin(a), 7);
            }).flat();
            const off = ['0', 'SECTION', 2, 'ENTITIES', ...circle(0, 0, 110), ...circle(0, 0, 70), ...holes, 0, 'ENDSEC', 0, 'EOF', ''].join('\n');
            await page.setInputFiles('[data-testid="file-open-input"]', { name: 'Flange-off.dxf', buffer: Buffer.from(off), mimeType: 'application/octet-stream' });
            await page.locator('.doc-tab.active[title^="Flange-off.dxf"]').waitFor();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 14);
            await submitCli(page, 'ZE');
            await page.keyboard.press('Escape');
            await dragBox({ x: -125, y: 125 }, { x: 125, y: -125 });
            assert((await summary()).selectionIds.length === 14, 'The box must pick all 14 circles');
            await openRibbonTool();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 3000 });
            const p = await prompt();
            assert(p.includes('· 12 holes · Center marks · No pitch circle: The holes are not on one circle') &&
              p.includes('the circles in the middle also get a center mark') && !p.includes('same center'), 'Off-circle count: ' + p);
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout: 3000 });
            assert(/Added center marks on 12 holes and a center mark in the middle/.test(await logs()), 'Result message: ' + await logs());
            return '12 holes counted, the middle gets its mark, no counterbore note';
          });
        }
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
          'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
      } finally {
        await context.close();
      }
    }
  },
};
