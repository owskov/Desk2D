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
  title: 'Bolt Holes: Annotate Ribbon, verb/noun-first, live preview, Both/Center marks/Pitch circle, hole toggling, clear error, Esc, one-step Undo, DXF',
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
      // Ink of the live preview on the overlay canvas, sampled on the pitch circle midway between holes.
      const pitchInk = async () => page.evaluate(async (pts) => {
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
      }, await Promise.all([0, 45, 90, 135, 180, 225, 270, 315].map((deg) =>
        worldToPagePoint(page, 75 * Math.cos((deg * Math.PI) / 180), 75 * Math.sin((deg * Math.PI) / 180)))));
      const openRibbonTool = async () => {
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^Bolt Holes$/);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'BOLTHOLES', null, { timeout: 3000 });
      };
      const centerCount = async () => (await summary()).entityCountsByLayer.CENTER ?? 0;
      try {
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
          assert(p.includes('9 holes') && p.includes('pitch circle Ø150 through 8 holes (8 × 45°)') &&
            p.includes('the center bore is left out'), 'Preview prompt: ' + p);
          assert(await chip('Both').getAttribute('aria-pressed') === 'true', 'Both must be the default');
          assert((await pitchInk()) >= 7, 'Live preview must draw the pitch circle');
          assert((await summary()).entityCount === 10, 'The preview must not change the drawing');

          await chip('Center marks').click();
          await waitRaf(page);
          assert(await chip('Center marks').getAttribute('aria-pressed') === 'true', 'Center marks not selected');
          assert((await pitchInk()) <= 1, 'Center marks only must hide the pitch circle in the preview');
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
          assert(s.entityCount === 29 && (await centerCount()) === 19, `Expected 9 crosses and 1 pitch circle on CENTER, got ${s.entityCount} / ${await centerCount()}`);
          assert(s.undoDepth === start.undoDepth + 1, 'Apply must be one undo step');
          assert(!s.selectionIds.length, 'Nothing should stay selected');
          const doc = await getActiveDoc(page);
          const pcd = doc.entities.find((e) => e.type === 'circle' && e.layer === 'CENTER');
          assert(pcd && Math.abs(pcd.radius - 75) < 1e-6 && Math.abs(pcd.center.x) < 1e-6 && Math.abs(pcd.center.y) < 1e-6 && pcd.linetype === 'CENTER',
            'Pitch circle Ø150 at the centre on CENTER: ' + JSON.stringify(pcd));
          assert(/Added center marks on 9 holes and pitch circle Ø150/.test(await logs()), 'Missing result message');

          await page.keyboard.press('Control+Z');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 10, null, { timeout: 3000 });
          assert((await summary()).undoDepth === start.undoDepth && (await centerCount()) === 0, 'One Undo must remove everything');
          return '19 entities on CENTER, preview ink 8/8, Ctrl+Z back to 10 in one step';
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
          assert(after.entityCount === 29 && after.undoDepth === start.undoDepth + 1, 'Enter must apply in one step');
          return 'Esc: 10 entities and no undo step; Enter: 29 entities, one undo step';
        });

        if (viewport.width === 1280) {
          await recordStep('BOLTHOLES', 'File > DXF', 'Result survives DXF export' + tag, async () => {
            const [download] = await Promise.all([page.waitForEvent('download'), submitCli(page, 'DXFOUT')]);
            const ents = dxfEntities(await fs.readFile(await download.path(), 'utf8'));
            const onCenter = ents.filter((e) => e.codes['8']?.[0] === 'CENTER');
            const pcd = onCenter.filter((e) => e.type === 'CIRCLE');
            assert(pcd.length === 1 && Math.abs(Number(pcd[0].codes['40'][0]) - 75) < 1e-6, 'DXF pitch circle: ' + JSON.stringify(pcd));
            assert(onCenter.filter((e) => e.type === 'LINE').length === 18, 'DXF must hold 18 center-mark lines on CENTER');
            assert(ents.filter((e) => e.type === 'CIRCLE' && e.codes['8']?.[0] === '0').length === 10, 'The 10 original circles must be unchanged');
            return 'DXF: 1 CIRCLE R75 and 18 LINE on CENTER, 10 original circles on 0';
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
        }
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
          'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
      } finally {
        await context.close();
      }
    }
  },
};
