// skravering-maal-i-mm-01, mouse-first in the real app (Core): the hatch settings show the real pattern size in the
// drawing unit, let the user type it in the drawing or on paper at 1:N, and suggest a readable scale for the area
// just hatched. Three synthetic drawings: a blank mm plan (CROSS tiles of 200 mm), a metre plan opened from DXF
// (2.5 mm on paper at 1:200, written to DXF as pattern scale 0.1) and an inch drawing (1/8" on paper at 1:48).
// The hatches themselves are made by HATCH exactly as before; only the settings dialog is new.
import fs from 'node:fs/promises';

/** Two closed rooms side by side; `u` sets the drawing unit through $INSUNITS (1 = in, 6 = m). */
function roomsDxf(insunits, a, b) {
  const rect = (x, y, w, h) => ['0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
    '10', `${x}`, '20', `${y}`, '10', `${x + w}`, '20', `${y}`, '10', `${x + w}`, '20', `${y + h}`, '10', `${x}`, '20', `${y + h}`];
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', `${insunits}`, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...rect(...a), ...rect(...b),
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
}

export default {
  id: 'hatch_size_mm',
  title: 'Hatch settings: real pattern size, size typed in the drawing or on paper, readable scale suggested for the hatched area (mm, m, in)',
  commands: ['HATCH', 'DXFOUT'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const tag = ` (${viewport.width})`;
      const wide = viewport.width === 1920;
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const click = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
      };
      const hatches = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'hatch');
      const dialog = page.locator('.modal-card', { has: page.getByTestId('hatch-pattern-grid') });
      const readout = () => page.getByTestId('hatch-size-readout').innerText();
      const startHatch = async () => {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Hatch$/i);
        await page.locator('.cli-opt-chip', { hasText: /^Settings$/ }).first().waitFor({ timeout: 5000 });
      };
      const openSettings = async () => {
        await page.locator('.cli-opt-chip', { hasText: /^Settings$/ }).first().click();
        await dialog.waitFor({ state: 'visible', timeout: 5000 });
      };
      const apply = async () => {
        await dialog.locator('.modal-footer .btn-primary').click();
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
      };
      const zoomExtents = async () => {
        await ctx.submitCli(page, 'ZOOM');
        await ctx.submitCli(page, 'E');
        await waitRaf(page);
      };
      const openDxf = async (name, text, count) => {
        await page.setInputFiles('[data-testid="file-open-input"]', { name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
        await page.locator(`.doc-tab.active[title^="${name}"]`).waitFor();
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, count, { timeout: 10000 });
        await zoomExtents();
      };
      try {
        await recordStep('mm plan: suggestion for the hatched room, then CROSS tiles typed as 200 mm', 'Ribbon › Home › Hatch > click in room > Settings > CROSS > Size in the drawing 200 > Apply > click in next room', `Verb-first, mouse${tag}`, async () => {
          await ctx.startBlankViaRibbon(page);
          assert((await getActiveDoc(page)).settings.units === 'mm', 'The blank drawing must be in mm');
          for (const [a, b] of [['0,0', '4000,3000'], ['5000,0', '7000,1500']]) {
            await ctx.submitCli(page, 'RECTANG');
            await ctx.submitCli(page, a);
            await ctx.submitCli(page, b);
          }
          await zoomExtents();
          await startHatch();
          await click(2000, 1500);
          const first = await hatches();
          assert(first.length === 1 && first[0].scale === 1 && first[0].pattern === 'ANSI31', `HATCH must fill the room with the default ANSI31 at scale 1 as before (got ${JSON.stringify(first.map((h) => [h.pattern, h.scale]))})`);

          await openSettings();
          const search = dialog.getByRole('searchbox');
          await search.fill('insulation');
          assert(await dialog.locator('[data-hatch-pattern] svg').count() === 2, 'Both insulation previews must be visible');
          await dialog.getByRole('button', { name: /mineral wool/i }).click();
          assert(await dialog.locator('.hatch-live-preview').innerText().then(s => s.includes('mineral wool')), 'Show the chosen material');
          await search.fill('');
          await dialog.locator('[data-hatch-pattern="ANSI31"]').click();
          const before = await readout();
          assert(before === 'Lines 5 mm apart', `The scale must show its real line spacing (got "${before}")`);
          const suggestion = await page.getByTestId('hatch-scale-suggestion').innerText();
          assert(/4000 × 3000 mm/.test(suggestion) && /Lines 125 mm apart · Pattern scale 25/.test(suggestion), `A readable scale must be suggested for the 4 × 3 m room (got "${suggestion}")`);
          assert(await page.getByTestId('hatch-size-input').inputValue() === '1', 'The suggestion must not change the field by itself');

          await dialog.locator('[data-hatch-pattern="CROSS"]').click();
          assert((await readout()) === 'Squares 6 × 6 mm', `CROSS at scale 1 must read as 6 × 6 mm squares (got "${await readout()}")`);
          await page.getByTestId('hatch-size-mode').selectOption('drawing');
          await page.getByTestId('hatch-size-input').fill('200');
          await waitRaf(page);
          const typed = await readout();
          assert(typed === 'Squares 200 × 200 mm · Pattern scale 33.33', `Typing 200 mm must give 200 mm tiles and their scale (got "${typed}")`);
          assert(!(await page.getByTestId('hatch-scale-suggestion').count()), 'The suggestion must go once the user has set the size');

          // User Test r1 F1: 0, a negative number or an empty field must never become the scale (it ended as 0.001,
          // an almost solid fill). The last valid size stays, the field says so, and it shows that size again when left.
          const input = page.getByTestId('hatch-size-input');
          const problem = page.getByTestId('hatch-size-problem');
          for (const bad of ['0', '-5', '']) {
            await input.fill(bad);
            await waitRaf(page);
            assert(await problem.isVisible(), `Typing "${bad}" must say that the size is not used`);
            const said = await problem.innerText();
            assert(said === 'Type a number above 0. 200 mm is kept.', `"${bad}" must keep 200 mm and say so (got "${said}")`);
            await dialog.locator('[data-hatch-pattern="CROSS"]').click(); // leave the field as a user would
            await waitRaf(page);
            assert(await input.inputValue() === '200', `Leaving the field after "${bad}" must show 200 again (got "${await input.inputValue()}")`);
            assert(!(await problem.count()) && (await readout()) === typed, `After "${bad}" the size must still read "${typed}" (got "${await readout()}")`);
          }
          // A size larger than the room just hatched is allowed, with a warning that few or no lines may show.
          await input.fill('100000');
          await waitRaf(page);
          const large = await page.getByTestId('hatch-size-large').innerText();
          assert(large === 'Very large: the hatch may show few or no lines.', `100 m tiles in a 4 × 3 m room must warn (got "${large}")`);
          await input.fill('200');
          await waitRaf(page);
          assert(!(await page.getByTestId('hatch-size-large').count()), '200 mm tiles must not warn');
          await apply();
          await click(6000, 700);
          await key('Escape');
          const all = await hatches();
          const tiles = all.find((h) => h.pattern === 'CROSS');
          assert(tiles && Math.abs(tiles.scale * 6 - 200) < 1e-9, `The next hatch must be CROSS with 200 mm squares (got ${JSON.stringify(all.map((h) => [h.pattern, h.scale]))})`);
          assert(all.find((h) => h.pattern === 'ANSI31')?.scale === 1, 'The hatch made before must keep its scale');
          return `Suggested "${suggestion.split('\n')[0]}"; typed 200 mm → CROSS scale ${tiles.scale.toFixed(4)}`;
        });

        await recordStep('Esc closes the hatch settings and the size choice stays for the next time', 'HATCH > Settings > Esc', `Keyboard${tag}`, async () => {
          await startHatch();
          await openSettings();
          assert(await page.getByTestId('hatch-size-mode').inputValue() === 'drawing', 'The size choice must be kept for the next time');
          assert(await page.getByTestId('hatch-size-input').inputValue() === '200', 'The field must show the saved tiles as 200 mm');
          await key('Escape');
          await dialog.waitFor({ state: 'hidden', timeout: 3000 });
          await key('Escape');
          return 'Esc closes; Size in the drawing 200 mm kept';
        });

        if (!wide) {
          await recordStep('metre plan: 2.5 mm on paper at 1:200 is written to DXF as scale 0.1', 'File open DXF (m) > Hatch > Settings > Size on paper 1:200 2.5 > Apply > click > DXFOUT', `Verb-first, mouse${tag}`, async () => {
            await openDxf('Plan-m.dxf', roomsDxf(6, [0, 0, 10, 8], [12, 0, 6, 4]), 2);
            await startHatch();
            await openSettings();
            assert((await readout()) === 'Lines 0.25 m apart' || /apart/.test(await readout()), `The metre plan must show a size in m (got "${await readout()}")`);
            await dialog.locator('[data-hatch-pattern="ANSI31"]').click();
            await page.getByTestId('hatch-size-mode').selectOption('paper');
            await page.getByTestId('hatch-paper-scale').selectOption('200');
            await page.getByTestId('hatch-size-input').fill('2.5');
            await waitRaf(page);
            const shown = await readout();
            assert(shown === 'Lines 0.5 m apart · Pattern scale 0.1', `2.5 mm at 1:200 must be 0.5 m in the drawing, scale 0.1 (got "${shown}")`);
            assert((await dialog.locator('.hatch-size-unit').innerText()) === 'mm', 'Paper size must be in mm');
            await apply();
            await click(5, 4);
            await key('Escape');
            const h = (await hatches())[0];
            assert(h && Math.abs(h.scale - 0.1) < 1e-12, `The hatch must have scale 0.1 (got ${h?.scale})`);
            const [download] = await Promise.all([page.waitForEvent('download'), ctx.submitCli(page, 'DXFOUT')]);
            const dxf = (await fs.readFile(await download.path())).toString('latin1');
            const at = dxf.indexOf('\nHATCH');
            const scale41 = /\n\s*41\r?\n\s*([-\d.eE]+)/.exec(dxf.slice(at))?.[1];
            assert(at > 0 && Math.abs(Number(scale41) - 0.1) < 1e-9, `DXF must keep pattern scale 0.1 (group 41 = ${scale41})`);
            return `Lines 0.5 m apart, scale ${h.scale}; DXF group 41 = ${scale41}`;
          });

          await recordStep('inch drawing: 1/8" on paper at 1:48', 'File open DXF (in) > Hatch > Settings > Size on paper 1:48 0.125 in > Apply > click', `Verb-first, mouse${tag}`, async () => {
            await openDxf('Shop-in.dxf', roomsDxf(1, [0, 0, 240, 144], [300, 0, 120, 96]), 2);
            await startHatch();
            await openSettings();
            const start = await readout();
            assert(/ in apart/.test(start), `An inch drawing must show the size in inches (got "${start}")`);
            // User Test r2 B1: "Size on paper" was still chosen from the metre plan and 1:200 was remembered, but inch
            // drawings do not offer 1:200, so the list showed 1:1 while the field was worked out at 1:200.
            // The field must use the sheet scale the list shows.
            assert(await page.getByTestId('hatch-size-mode').inputValue() === 'paper', 'The way of typing the size is kept between drawings');
            const shownScale = Number(await page.getByTestId('hatch-paper-scale').inputValue());
            const inDrawing = Number(/([\d.]+) in apart/.exec(start)?.[1]);
            const onPaper = Number(await page.getByTestId('hatch-size-input').inputValue());
            assert(shownScale === 1 && Math.abs(onPaper * shownScale - inDrawing) < 1e-3,
              `On paper at the shown 1:${shownScale}, ${onPaper} in must be ${inDrawing} in in the drawing ("${start}")`);
            await page.getByTestId('hatch-size-mode').selectOption('paper');
            await page.getByTestId('hatch-paper-scale').selectOption('48');
            assert((await dialog.locator('.hatch-size-unit').innerText()) === 'in', 'Paper size must be in inches in an inch drawing');
            await page.getByTestId('hatch-size-input').fill('0.125');
            await waitRaf(page);
            assert((await readout()) === 'Lines 6 in apart · Pattern scale 1.2', `1/8" at 1:48 must be 6" in the drawing (got "${await readout()}")`);
            await apply();
            await click(120, 72);
            await key('Escape');
            const h = (await hatches())[0];
            assert(h && h.scale === 1.2, `The hatch must be saved with scale 1.2, not a rounding tail (got ${h?.scale})`);
            return `scale ${h.scale}`;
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
