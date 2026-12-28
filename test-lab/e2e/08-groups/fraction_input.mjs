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
        await page.locator('select.sample-select').selectOption(unit === 'in' ? 'blank-in' : 'blank-mm');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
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

        await recordStep('Inch: space', 'Type whole inches, Space, a fraction, then Enter', 'One complete length, never a partial segment', async () => {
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
          await capture('inch-space');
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

        await recordStep('Inch: cursor', 'LINE, click 100,100, type 6-3/4 (and 6 3/4) at the cursor, Enter', 'Same length as the command line', async () => {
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
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
      } finally {
        await context.close();
      }
    }
  },
};
