// Suite 08 · 8.G[fraction_input] — broek-indtastning-01. A user who types 6-3/4 in an inch drawing means 6.75, but
// Desk2D drew 5.25 (6 minus 3/4) without a word, and 6 3/4 typed with a space became two inputs. With the keyboard,
// as a user types: in an inch drawing 6-3/4, 3/4 and 6 3/4 are lengths on the command line, at the cursor and in
// Properties, also relative, polar and negative; the history says which number was used. A space after a whole
// number ends the input, so the fraction typed next is refused with the right way to write it, never used as a
// second point. In a millimetre drawing 100-3/4 stays 100 minus 3/4 and is reported; a Properties field does not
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

        await recordStep('Inch: space', 'LINE 0,0 > 14 Space 1/2,-1 Enter; PLINE @6 Space 3/4<0; CIRCLE 6 Space 3/4; 14 Space Space; invalid 14 5/4 & 14 20', 'Space after a whole number never draws early; valid fractions work, invalid ones show a hint and stay on the line', async () => {
          await newDrawing('in');
          await submitCli(page, 'LINE');
          await typeCli('0,0', 'Space');
          await moveTo(120, 100);
          await cli.click();
          await page.keyboard.type('14');
          await page.keyboard.press('Space');
          await waitRaf(page);
          assert((await lines()).length === 0, `Space after 14 must not draw a 14" line, got ${(await lines()).length}`);
          assert((await cli.inputValue()) === '14 ', `CLI must hold "14 ", got "${await cli.inputValue()}"`);
          await page.keyboard.type('1/2,-1');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await key('Escape');
          const [k1Line] = await lines();
          assert(k1Line && close(k1Line.p2.x, 14.5) && close(k1Line.p2.y, -1), `14 1/2,-1 must draw to (14.5, -1), got ${JSON.stringify(k1Line?.p2)}`);
          assert((await lines()).length === 1, `14 1/2,-1 must create exactly 1 line, got ${(await lines()).length}`);

          await submitCli(page, 'PLINE');
          await typeCli('100,100');
          await typeCli('@6', 'Space');
          assert((await cli.inputValue()) === '@6 ', `CLI must hold "@6 ", got "${await cli.inputValue()}"`);
          await page.keyboard.type('3/4<0');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await typeCli('');
          const pl = (await entities()).find((e) => e.type === 'polyline' || e.type === 'lwpolyline');
          assert(pl && pl.vertices?.length === 2, `PLINE must have 2 vertices, got ${JSON.stringify(pl?.vertices)}`);
          assert(close(pl.vertices[1].x, 106.75) && close(pl.vertices[1].y, 100), `PLINE end ${JSON.stringify(pl.vertices[1])}`);

          await submitCli(page, 'CIRCLE');
          await typeCli('100,100');
          await cli.click();
          await page.keyboard.type('6');
          await page.keyboard.press('Space');
          await waitRaf(page);
          assert((await entities()).filter((e) => e.type === 'circle').length === 0, 'Space after 6 in CIRCLE must not finish early');
          await page.keyboard.type('3/4');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert(close(await radius(), 6.75), `CIRCLE 6 3/4 gave ${await radius()}`);

          await submitCli(page, 'OFFSET');
          await cli.click();
          await page.keyboard.type('1 1/2');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert(await logsHave('1 1/2 was read as 1 and 1/2 = 1.5.'), 'OFFSET 1 1/2 must be read as 1.5');
          await key('Escape');

          // Plain whole number confirmed with a second Space (or Enter) still draws 14.
          await submitCli(page, 'LINE');
          await typeCli('100,110');
          await moveTo(120, 110);
          await cli.click();
          await page.keyboard.type('14');
          await page.keyboard.press('Space');
          await waitRaf(page);
          assert((await lines()).length === 1, 'First Space after 14 must not draw yet');
          await page.keyboard.press('Space');
          await waitRaf(page);
          const ls = await lines();
          assert(ls.length === 2 && close(len(ls[1]), 14), `Second Space must draw 14, got ${ls.length} lines (len ${ls[1] ? len(ls[1]) : 'none'})`);

          // Invalid spaced inputs draw nothing, show a short hint, and keep the typed text on the line.
          await cli.click();
          await page.keyboard.type('14 5/4');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await lines()).length === 2, '14 5/4 must not draw a line');
          assert((await cli.inputValue()) === '14 5/4', `14 5/4 must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('Type 14+5/4 for a sum.'), '14 5/4 must suggest 14+5/4');
          await capture('inch-space-refused');
          await cli.fill('');
          await cli.click();
          await page.keyboard.type('14 20');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await lines()).length === 2, '14 20 must not draw a line');
          assert((await cli.inputValue()) === '14 20', `14 20 must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave('for a fraction type 14-1/2'), '14 20 must show the 14-1/2 hint');
          await cli.fill('');
          await key('Escape');
        });

        await recordStep('Feet & inch marks', '1\'-4", 16", 1\' in inch and foot drawings (command line + cursor)', 'Refused without drawing; explains what works instead and keeps text on the line', async () => {
          await newDrawing('in');
          await submitCli(page, 'LINE');
          await typeCli('100,100');
          for (const bad of ["1'-4\"", '16"', "1'"]) {
            await cli.fill('');
            await typeCli(bad);
            assert((await lines()).length === 0, `in ${bad} must not draw a line`);
            assert((await cli.inputValue()) === bad, `in ${bad} must stay on the line, got "${await cli.inputValue()}"`);
            assert(await logsHave('e.g. 16 or 14-1/2 (1 ft = 12 in).'), `in ${bad} must explain inch format`);
          }
          await cli.fill('');
          await key('Escape');

          await newDrawing('ft');
          await submitCli(page, 'LINE');
          await typeCli('0,0');
          await cli.click();
          await page.keyboard.type('14 1/2,-1');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const [ftLine] = await lines();
          assert(ftLine && close(ftLine.p2.x, 14.5) && close(ftLine.p2.y, -1), `ft 14 1/2,-1 gave ${JSON.stringify(ftLine?.p2)}`);
          for (const bad of ["1'-4\"", '16"', "1'"]) {
            await cli.fill('');
            await typeCli(bad);
            assert((await lines()).length === 1, `ft ${bad} must not draw a line`);
            assert((await cli.inputValue()) === bad, `ft ${bad} must stay on the line, got "${await cli.inputValue()}"`);
            assert(await logsHave('e.g. 1.5, 1-1/2, or 1+4/12.'), `ft ${bad} must explain foot format`);
          }
          await cli.fill('');
          await key('Escape');
        });

        await recordStep('Inch: decimal comma + spaced fraction', 'Decimal mark active: LINE 14 1/2,-1 and 14 1/2;-1; OFFSET 14 1/2,-1', 'Point steps draw (14.5, -1) with no stray 14" line; OFFSET refuses with semicolon hint', async () => {
          await newDrawing('in');
          await page.evaluate(() => localStorage.setItem('desk2d_command_comma_v1', 'decimal'));
          await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: 'decimal' })));
          await waitRaf(page);
          try {
            await submitCli(page, 'LINE');
            await typeCli('0;0');
            await cli.click();
            await page.keyboard.type('14 1/2,-1');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            await key('Escape');
            const [l] = await lines();
            assert(l && close(l.p2.x, 14.5) && close(l.p2.y, -1), `Decimal mode 14 1/2,-1 gave ${JSON.stringify(l?.p2)}`);
            assert((await lines()).length === 1, 'Decimal mode 14 1/2,-1 must create only 1 line');

            await submitCli(page, 'OFFSET');
            await cli.click();
            await page.keyboard.type('14 1/2,-1');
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
          for (const [typed, n] of [['6-3/4', 0], ['6 3/4', 1]]) {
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
          // 14 1/2,-1 and 1'-4" at the cursor
          await submitCli(page, 'LINE');
          await moveTo(100, 110, true);
          await moveTo(120, 110);
          await page.keyboard.type('14 1/2,-1');
          await key('Enter');
          await key('Escape');
          const curPt = (await lines())[2];
          assert(curPt && close(curPt.p2.x, 14.5, 1e-6) && close(curPt.p2.y, -1, 1e-6), `14 1/2,-1 at cursor gave ${JSON.stringify(curPt?.p2)}`);

          await submitCli(page, 'LINE');
          await moveTo(100, 115, true);
          await moveTo(120, 115);
          await page.keyboard.type("1'-4\"");
          await key('Enter');
          assert((await lines()).length === 3, '1\'-4" at the cursor must not draw a line');
          assert((await cli.inputValue()) === "1'-4\"", `1'-4" from cursor must be kept on the line, got "${await cli.inputValue()}"`);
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
