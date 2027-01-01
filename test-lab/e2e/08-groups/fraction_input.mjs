// Suite 08 · 8.G[fraction_input] — broek-indtastning-01. A user who types 6-3/4 in an inch drawing means 6.75, but
// Desk2D drew 5.25 (6 minus 3/4) without a word, and 6 3/4 typed with a space became two inputs. With the keyboard,
// as a user types: in an inch drawing 6-3/4, 3/4 and 6 3/4 are lengths on the command line, at the cursor and in
// Properties, also relative, polar and negative; the history says which number was used. A space inside an imperial
// length stays in the field until Enter. In a millimetre drawing 100-3/4 stays 100 minus 3/4 and is reported; a Properties field does not
// change the value. Clear arithmetic is unchanged.
import fs from 'node:fs';
import path from 'node:path';
import { RUNS_DIR } from '../../harness/runner.mjs';

const close = (a, b, eps = 1e-6) => typeof a === 'number' && Math.abs(a - b) < eps;
const len = (l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);

export default {
  id: 'fraction_input',
  title: 'Fractions typed as lengths: 6-3/4 = 6.75 in inch drawings (command line, cursor, Properties), 100-3/4 reported in mm, a space never makes a second point',
  commands: ['LINE', 'PLINE', 'CIRCLE', 'PROPERTIES'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
      const shots = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_fraction-input-${viewport.width}`);
      const capture = async (name) => {
        fs.mkdirSync(shots, { recursive: true });
        await waitRaf(page);
        await page.screenshot({ path: path.join(shots, `${name}.png`) });
      };
      const cli = page.getByTestId('cli-input');
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      const logsHave = async (needle) => (await summary()).lastLogs.some((l) => l.includes(needle)) || (await logText()).includes(needle);
      const entities = async () => (await getActiveDoc(page)).entities;
      const lines = async () => (await entities()).filter((e) => e.type === 'line');
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      /** Type on the command line key by key and finish with Enter (or Space). */
      const typeCli = async (text, end = 'Enter') => {
        await cli.click();
        await page.keyboard.type(text);
        await page.keyboard.press(end);
        await waitRaf(page);
      };
      const newDrawing = async (unit) => {
        await key('Escape');
        await key('Escape');
        await page.locator('select.sample-select').selectOption(unit === 'mm' ? 'blank-mm' : 'blank-in');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
        if (unit === 'ft') {
          await submitCli(page, 'UNITS');
          await page.locator('select[data-autofocus="true"]').selectOption('ft');
          await page.getByRole('button', { name: 'Save Settings' }).click();
          await waitRaf(page);
        }
        assert((await getActiveDoc(page)).settings.units === unit, `The new drawing must use ${unit}`);
        for (const c of ['ZOOM', 'W', '80,80', '130,120']) await submitCli(page, c);
        await waitRaf(page);
      };
      const moveTo = async (x, y, click = false) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        if (click) { await page.mouse.click(pos.x, pos.y); await waitRaf(page); }
      };
      const props = page.locator('[data-side-panel="props"]');
      /** The Properties field that shows `shown` for the selected circle (rows are found by their value). */
      const radiusField = async (cx, cy, shown) => {
        await key('Escape');
        await moveTo(cx + shown, cy, true);
        if (!(await props.isVisible().catch(() => false))) await key('Control+1');
        await props.waitFor({ state: 'visible', timeout: 4000 });
        const found = await props.evaluate((el, v) => {
          el.querySelectorAll('[data-d2d-radius]').forEach((x) => x.removeAttribute('data-d2d-radius'));
          const input = [...el.querySelectorAll('.prop-row input')].find((i) => Math.abs(Number(i.value) - v) < 1e-9);
          input?.setAttribute('data-d2d-radius', '');
          return Boolean(input);
        }, shown);
        assert(found, `No Properties field shows the radius ${shown}`);
        return props.locator('[data-d2d-radius]');
      };
      const typeInField = async (field, text) => {
        await field.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type(text);
        await page.keyboard.press('Enter');
        await waitRaf(page);
      };
      /** The radius of the newest circle. */
      const radius = async () => (await entities()).filter((e) => e.type === 'circle').at(-1)?.radius;

      try {
        await ctx.startBlankViaRibbon(page);

        await recordStep('Inch: command line', 'LINE 100,100 > @6-3/4<0 typed with the keyboard', 'K4: the line is 6.75 long, history says how it was read', async () => {
          await newDrawing('in');
          await submitCli(page, 'LINE');
          await typeCli('100,100');
          await typeCli('@6-3/4<0');
          await typeCli('');
          const [l] = await lines();
          assert(l && close(len(l), 6.75), `@6-3/4<0 gave a line ${l ? len(l) : 'none'} long, expected 6.75`);
          assert(await logsHave('6-3/4 was read as 6 and 3/4 = 6.75.'), 'The history must say 6-3/4 was read as 6.75');
          await capture('inch-command-line');

          await submitCli(page, 'LINE');
          await typeCli('100,100');
          await typeCli('@1-1/2,2-1/4');
          await typeCli('@-6-3/4,0');
          await typeCli('');
          const [, a, b] = await lines();
          assert(a && close(a.p2.x, 101.5) && close(a.p2.y, 102.25), `@1-1/2,2-1/4 gave ${JSON.stringify(a?.p2)}`);
          assert(b && close(b.p2.x, 101.5 - 6.75) && close(b.p2.y, 102.25), `@-6-3/4,0 gave ${JSON.stringify(b?.p2)}`);

          await submitCli(page, 'CIRCLE');
          await typeCli('100,100');
          await typeCli('3/4');
          assert(close(await radius(), 0.75), `CIRCLE radius 3/4 gave ${await radius()}`);
          await submitCli(page, 'CIRCLE');
          await typeCli('100,100');
          await typeCli('10-3');
          assert(close(await radius(), 7), `Clear arithmetic 10-3 must stay 7, got ${await radius()}`);
        });

        await recordStep('Inch: space', '14 + one Space draws immediately in LINE, PLINE, CIRCLE; proper fraction next is caught with U / Ctrl+Z hint and kept on the line; Enter again uses it; invalid 14 5/4 & 14 20 refused', 'Single Space commits immediately; split fraction caught cleanly with text kept', async () => {
          await newDrawing('in');
          // 1) LINE: 14 + one Space draws a 14" line immediately; 1/2,-1 next is caught with U hint and kept on the line.
          await submitCli(page, 'LINE');
          await typeCli('100,110', 'Space');
          await moveTo(120, 110);
          await typeCli('14', 'Space');
          let ls = await lines();
          assert(ls.length === 1 && close(len(ls[0]), 14), `LINE 14 + one Space must draw 14 immediately, got ${ls.length} lines`);
          await typeCli('1/2,-1');
          assert((await lines()).length === 1, '1/2,-1 right after 14 Space must not draw an extra segment');
          assert((await cli.inputValue()) === '1/2,-1', `1/2,-1 must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('Did you mean 14 1/2? Press U, and type 14-1/2,-1.'), `Expected U hint, got ${(await summary()).lastLogs.slice(-4).join(' | ')}`);
          await capture('inch-space-refused');
          // Pressing Enter again uses the kept fraction as typed!
          await page.keyboard.press('Enter');
          await waitRaf(page);
          ls = await lines();
          assert(ls.length === 2 && close(ls[1].p2.x, 0.5) && close(ls[1].p2.y, -1), `Second Enter must use 1/2,-1 as typed, got ${JSON.stringify(ls[1]?.p2)}`);
          await key('Escape');

          // 2) PLINE: 14 + one Space commits the 14" segment immediately; 3/4 next is caught with U hint.
          await submitCli(page, 'PLINE');
          await typeCli('100,100');
          await moveTo(120, 100);
          await typeCli('14', 'Space');
          assert((await cli.inputValue()) === '', `PLINE 14 + one Space must commit immediately, got "${await cli.inputValue()}"`);
          await typeCli('3/4');
          assert((await cli.inputValue()) === '3/4', `PLINE must keep 3/4 on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('Did you mean 14 3/4? Press U, and type 14-3/4.'), 'PLINE must show U hint');
          await cli.fill('');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const pl = (await entities()).find((e) => e.type === 'polyline');
          assert(pl && pl.vertices?.length === 2 && close(Math.hypot(pl.vertices[1].x - 100, pl.vertices[1].y - 100), 14),
            `PLINE 14 + one Space must draw a 14" segment (without 3/4), got ${JSON.stringify(pl?.vertices)}`);

          // 3) CIRCLE: 14 + one Space draws radius 14 and ends CIRCLE; 1/2 next gives Ctrl+Z hint (not Unknown command).
          await submitCli(page, 'CIRCLE');
          await typeCli('100,100');
          await typeCli('14', 'Space');
          assert(close(await radius(), 14), `CIRCLE 14 + one Space must draw radius 14 immediately, got ${await radius()}`);
          assert(!(await summary()).activeCommand, 'CIRCLE must be finished after 14 Space');
          await typeCli('1/2');
          assert((await cli.inputValue()) === '1/2', `After CIRCLE 14 Space, 1/2 must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('Did you mean 14 1/2? Press Ctrl+Z, and type 14-1/2.'), 'After CIRCLE, 1/2 must show Ctrl+Z hint');
          assert(!(await logsHave('Unknown command "1/2"')), 'After CIRCLE, 1/2 must not show Unknown command');
          await cli.fill('');

          // 4) OFFSET: 14 + one Space sets distance 14; 1/2 next is caught with Ctrl+Z hint and kept on the line.
          await submitCli(page, 'OFFSET');
          await typeCli('14', 'Space');
          await typeCli('1/2');
          assert((await cli.inputValue()) === '1/2', `OFFSET 1/2 after 14 Space must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('Did you mean 14 1/2? Press Ctrl+Z, and type 14-1/2.'), 'OFFSET must show Ctrl+Z hint');
          await cli.fill('');
          await key('Escape');

          // 5) Invalid spaced inputs (pasted/filled as one line) draw nothing, show hyphenated hint, and stay on the line.
          await submitCli(page, 'LINE');
          await typeCli('100,110');
          await cli.fill('14 5/4');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await lines()).length === 2, '14 5/4 must not draw a line');
          assert((await cli.inputValue()) === '14 5/4', `14 5/4 must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('Type 14+5/4 for a sum.'), '14 5/4 must suggest 14+5/4');
          await cli.fill('14 20');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await lines()).length === 2, '14 20 must not draw a line');
          assert((await cli.inputValue()) === '14 20', `14 20 must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('for a fraction type 14-1/2 with a hyphen'), '14 20 must show the hyphenated 14-1/2 hint');
          await cli.fill('');
          await key('Escape');
        });

        await recordStep('Inch: mixed measures', 'Use spaces inside a polar expression or a marked length', 'Only the complete segment is drawn', async () => {
          await newDrawing('in');
          await submitCli(page, 'PLINE');
          await typeCli('100,100');
          await typeCli('@6 3/4<0');
          await typeCli('');
          const pl = (await entities()).find((e) => e.type === 'polyline' || e.type === 'lwpolyline');
          assert(pl && pl.vertices?.length === 2 && close(pl.vertices[1].x, 106.75), 'Mixed polar distance');
          await submitCli(page, 'LINE');
          await typeCli('100,110');
          await moveTo(120, 110);
          await typeCli("1'-4 5/16\"");
          const ls = await lines();
          assert(ls.length === 1 && close(len(ls[0]), 16.3125), 'A space must not finish the segment');
          await typeCli('1/0"');
          assert((await lines()).length === 1, 'Invalid inches created a segment');
          await capture('inch-marked-space');
          await key('Escape');

          await submitCli(page, 'LINE');
          await typeCli('100,110');
          const prefix = "@0,−1'-4";
          await cli.fill(prefix);
          await key('Space');
          assert((await cli.inputValue()) === prefix + ' ' && (await lines()).length === 1,
            'Space after a pasted Unicode minus must not commit a partial line');
          await page.keyboard.type('5/16"');
          await key('Enter');
          const completed = await lines();
          assert(completed.length === 2 && close(completed[1].p2.x, 100) && close(completed[1].p2.y, 93.6875),
            'The complete negative mixed length must create exactly one downward segment');
          await key('Escape');
        });

        await recordStep('Feet & inch marks', 'Valid and malformed lengths in inches and feet', 'Keep valid geometry and retain only invalid input for correction', async () => {
          for (const unit of ['in', 'ft']) {
            await newDrawing(unit);
            await submitCli(page, 'CIRCLE');
            await typeCli('0,0');
            await typeCli(unit === 'in' ? '16"' : "1'");
            const circle = (await entities()).find((e) => e.type === 'circle');
            assert(circle && close(circle.radius, unit === 'in' ? 16 : 1), 'Wrong ' + unit + ' radius');
            await submitCli(page, 'LINE');
            await typeCli('0,0');
            await typeCli(unit === 'in' ? "@6'2\",3'4\"" : '14-1/2,-1');
            const [line] = await lines();
            assert(line && close(line.p2.x, unit === 'in' ? 74 : 14.5) && close(line.p2.y, unit === 'in' ? 40 : -1), 'Wrong ' + unit + ' point');
            for (const bad of ['16""', "1''", '1/0"']) {
              await cli.fill('');
              await typeCli(bad);
              assert((await lines()).length === 1, bad + ' must not draw a line');
              assert((await cli.inputValue()) === bad, bad + ' must stay on the line');
              assert(await logsHave('Check the length'), 'Missing imperial format help');
            }
            await cli.fill('');
            await key('Escape');
          }
        });

        await recordStep('Sheet: foot and inch marks in Properties', "Select a circle on a sheet, type 1', 2\" and 1'-2\" in Radius, Enter; then 7", 'Sheets are measured in mm: a mark is refused with a message, never saved as 1 or 2 mm; 7 is saved', async () => {
          for (const unit of ['in', 'ft', 'mm']) {
            await newDrawing(unit);
            await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
            const onSheet = async () => {
              const d = await getActiveDoc(page);
              return d.layouts.find((l) => l.id === d.activeSpace).paperEntities.find((e) => e.type === 'circle')?.radius;
            };
            await submitCli(page, 'CIRCLE');
            await typeCli('150,120');
            await typeCli('20');
            await key('Escape');
            const s = await page.evaluate(() => window.__DESK2D_TEST__.paperToScreen(170, 120));
            const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
            await page.mouse.click(box.x + s.x, box.y + s.y);
            await waitRaf(page);
            if (!(await props.isVisible().catch(() => false))) await key('Control+1');
            const field = props.locator('input[aria-label="Radius"]');
            await field.waitFor({ state: 'visible', timeout: 4000 });
            for (const bad of ["1'", '2"', `1'-2"`]) {
              await typeInField(field, bad);
              assert(close(await onSheet(), 20), `${unit}: ${bad} on a sheet saved ${await onSheet()} instead of keeping 20`);
              assert((await field.inputValue()) === '20', `${unit}: the field must show 20 again, got "${await field.inputValue()}"`);
              assert(/Radius must be a number/.test(await props.innerText()), `${unit}: ${bad} was refused without a message`);
            }
            await capture(`sheet-marks-${unit}`);
            await typeInField(field, '7');
            assert(close(await onSheet(), 7), `${unit}: 7 on a sheet gave ${await onSheet()}`);
            await key('Escape');
            await page.getByTestId('space-tab-model').click();
            await waitRaf(page);
          }
        });

        await recordStep('Inch: decimal comma + fraction with minus', 'Decimal mark active: LINE 14-1/2,-1 and filled 14 1/2,-1; OFFSET 14 1/2,-1', 'Point steps draw (14.5, -1); OFFSET refuses with semicolon hint', async () => {
          await newDrawing('in');
          await page.evaluate(() => localStorage.setItem('desk2d_command_comma_v1', 'decimal'));
          await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: 'decimal' })));
          await waitRaf(page);
          try {
            await submitCli(page, 'LINE');
            await typeCli('0;0');
            await cli.fill('14 1/2,-1');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            await key('Escape');
            const [l] = await lines();
            assert(l && close(l.p2.x, 14.5) && close(l.p2.y, -1), `Decimal mode 14 1/2,-1 gave ${JSON.stringify(l?.p2)}`);
            assert((await lines()).length === 1, 'Decimal mode 14 1/2,-1 must create only 1 line');

            await submitCli(page, 'OFFSET');
            await cli.fill('14 1/2,-1');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            assert((await cli.inputValue()) === '14 1/2,-1', `OFFSET must keep refused 14 1/2,-1, got "${await cli.inputValue()}"`);
            assert(await logsHave('14 1/2;-1'), 'OFFSET refusal must suggest 14 1/2;-1');
            await cli.fill('');
            await key('Escape');
          } finally {
            await page.evaluate(() => localStorage.removeItem('desk2d_command_comma_v1'));
            await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: null })));
            await waitRaf(page);
          }
        });

        await recordStep('Inch: cursor', 'LINE, click 100,100, type 6-3/4, 6 3/4, 14 1/2,-1 and 1\'-4" at the cursor, Enter', 'Same length and refusal as the command line', async () => {
          await newDrawing('in');
          for (const [typed, n] of [['6-3/4', 0], ['6 3/4', 1], ['6 3/4"', 2]]) {
            await submitCli(page, 'LINE');
            await moveTo(100, 100 + n * 5, true);
            await moveTo(120, 100 + n * 5);
            await page.keyboard.type(typed);
            await waitRaf(page);
            assert(await page.getByTestId('dyn-input-hud').locator('input:focus').count() === 1, `Typing ${typed} did not go to the field at the cursor`);
            await key('Enter');
            await key('Escape');
            const l = (await lines())[n];
            assert(l && close(len(l), 6.75, 1e-6), `${typed} at the cursor gave ${l ? len(l) : 'none'}`);
          }
          // Keep the five starts separate and clear of the command bar at the top of the canvas.
          const beforePoint = (await lines()).length;
          // 14 1/2,-1 and 1'-4" at the cursor
          await submitCli(page, 'LINE');
          await moveTo(100, 95, true);
          await moveTo(120, 95);
          await page.keyboard.type('14 1/2,-1');
          await key('Enter');
          await key('Escape');
          const afterPoint = await lines();
          assert(afterPoint.length === beforePoint + 1, 'The mixed coordinate must add exactly one line');
          const curPt = afterPoint.at(-1);
          assert(curPt && close(curPt.p2.x, 14.5, 1e-6) && close(curPt.p2.y, -1, 1e-6), `14 1/2,-1 at cursor gave ${JSON.stringify(curPt?.p2)}`);

          await submitCli(page, 'LINE');
          await moveTo(100, 115, true);
          await moveTo(120, 115);
          await page.keyboard.type("1'-4\"");
          await key('Enter');
          const afterFeet = await lines();
          assert(afterFeet.length === afterPoint.length + 1, 'The marked length must add exactly one line');
          const marked = afterFeet.at(-1);
          assert(marked && close(len(marked), 16), 'Expected 16 inches at the cursor');
          await moveTo(125, 115);
          await page.keyboard.type('16""');
          await key('Enter');
          assert((await lines()).length === afterFeet.length, 'Invalid inches must not add geometry');
          assert((await cli.inputValue()) === '16""', 'Invalid inches must stay on the line');
          await cli.fill('');
          await key('Escape');
        });

        await recordStep('Inch: Properties', 'CIRCLE r=1, Properties radius: type 6-3/4, then 3/4', 'The radius becomes 6.75 and 0.75', async () => {
          await newDrawing('in');
          await submitCli(page, 'CIRCLE');
          await submitCli(page, '100,100');
          await submitCli(page, '10');
          let field = await radiusField(100, 100, 10);
          await typeInField(field, '6-3/4');
          assert(close(await radius(), 6.75), `Properties 6-3/4 gave ${await radius()}`);
          field = await radiusField(100, 100, 6.75);
          await typeInField(field, '3/4');
          assert(close(await radius(), 0.75), `Properties 3/4 gave ${await radius()}`);
          field = await radiusField(100, 100, 0.75);
          await typeInField(field, "1'-4 5/16\"");
          assert(close(await radius(), 16.3125), 'Properties must read the entire length');
          field = await radiusField(100, 100, 16.3125);
          await typeInField(field, '1/0"');
          assert(close(await radius(), 16.3125), 'Invalid inches committed a prefix');
          assert(await props.locator('[role="alert"], [data-testid="props-shared-notice"]').first().isVisible(), 'Expected an explanation for the rejected length');
          await capture('inch-properties');
          await key('Escape');
        });

        await recordStep('Millimetres', 'Blank metric: LINE 100,100 > @100-3/4<0; Properties radius 100-3/4', '99.25 with a note; the field never changes the value', async () => {
          await newDrawing('mm');
          for (const c of ['ZOOM', 'W', '0,0', '250,250']) await submitCli(page, c);
          await submitCli(page, 'LINE');
          await typeCli('100,100');
          await typeCli('@100-3/4<0');
          await typeCli('');
          const [l] = await lines();
          assert(l && close(len(l), 99.25), `In mm @100-3/4<0 stays 99.25, got ${l ? len(l) : 'none'}`);
          assert(await logsHave('100-3/4 was calculated as 100 minus 3/4 = 99.25. For 100 and 3/4, type 100+3/4.'), 'The history must say 100-3/4 was 100 minus 3/4');
          await capture('mm-command-line');
          await submitCli(page, 'CIRCLE');
          await submitCli(page, '150,150');
          await submitCli(page, '20');
          const field = await radiusField(150, 150, 20);
          await typeInField(field, '100-3/4');
          assert(close(await radius(), 20), `A mm Properties field must not change the radius from 100-3/4, got ${await radius()}`);
          await key('Escape');

          // In mm drawings, Space after a whole number still ends the input immediately like Enter.
          await submitCli(page, 'LINE');
          await typeCli('100,150');
          await moveTo(120, 150);
          await typeCli('6', 'Space');
          const mmLines = await lines();
          assert(mmLines.length === 2 && close(len(mmLines[1]), 6), `mm 6 Space must draw 6 immediately, got ${mmLines.length} lines`);
          await typeCli('3/4');
          assert((await lines()).length === 2, 'mm 3/4 after 6 Space must be refused');
          assert(await logsHave('Type 6+3/4 without a space.'), 'mm refusal must show 6+3/4');
          await key('Escape');
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
      } finally {
        await context.close();
      }
    }
  },
};
