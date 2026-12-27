// "Comma on the command line" (#252). The first time 12,5 is typed where Desk2D waits for one number, a dialog asks
// whether it is the point x=12, y=5 or the number 12.5. Esc goes back to the line with the text kept, the choice is
// remembered and can be changed in Settings. Where a point is expected (LINE next point) nothing is asked. With the
// decimal mark 12,5 is a number, points are typed 10,5;20 and @ and < keep working; 12,5,3 / 1.5,2.5 / @10,5 are the
// point where a point is asked and refused with a hint where one number is asked. A single pasted value is read like
// typed text; LISP keeps x,y. The field at the cursor (DYN) gives the same result as the command line.
import fs from 'node:fs';
import path from 'node:path';
import { RUNS_DIR } from '../../harness/runner.mjs';
import { selectLanguage } from '../select-language.mjs';

const near = (a, b, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) < tol;
const POINT_RADIUS = Math.hypot(100 - 12, 100 - 5);

export default {
  id: 'command_comma',
  title: 'Comma on the command line: one-time point-or-number dialog, Settings choice, decimal mark, x;y points, DYN parity',
  commands: ['CIRCLE', 'LINE', 'OPTIONS'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
    const shots = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_command-comma`);
    const capture = async (name, locator) => {
      fs.mkdirSync(shots, { recursive: true });
      await waitRaf(page);
      await (locator ?? page).screenshot({ path: path.join(shots, `${name}.png`) });
    };
    const dialog = page.getByTestId('comma-choice-dialog');
    const cli = page.getByTestId('cli-input');
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const circles = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle');
    const lines = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
    const stored = () => page.evaluate(() => localStorage.getItem('desk2d_command_comma_v1'));
    const logsHave = async (re) => (await summary()).lastLogs.some((l) => re.test(l));
    // komma-dialog-tydelig: "the answer is remembered" stands above the choices, the point notation is its own field.
    const remembered = page.getByTestId('comma-choice-remembered');
    const pointExample = page.getByTestId('comma-choice-point-example');
    const assertClearDialog = async (where) => {
      assert(await remembered.isVisible(), `${where}: the remembered notice must be visible`);
      assert(await pointExample.isVisible() && (await pointExample.innerText()).trim() === '10,5;20', `${where}: 10,5;20 must stand as its own field`);
      const note = await remembered.boundingBox();
      const first = await dialog.locator('.comma-choice-option').first().boundingBox();
      assert(note && first && note.y + note.height <= first.y + 1, `${where}: the remembered notice must come before the choices`);
      const size = await remembered.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      assert(size >= 13, `${where}: the remembered notice must not be small print, got ${size}px`);
      const described = (await dialog.getAttribute('aria-describedby')) ?? '';
      assert(described.split(/\s+/).includes('comma-choice-remembered'), `${where}: a screen reader must hear the remembered notice, got "${described}"`);
      assert(await dialog.getByTestId('comma-choice-decimal').evaluate((el, ex) => el.contains(ex), await pointExample.elementHandle()), `${where}: 10,5;20 belongs to the Decimal mark choice`);
    };
    const fresh = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.getByTestId('ribbon-new').click();
      await waitRaf(page);
    };
    /** Type into the command line with the keyboard (not paste) and press Enter. */
    const typeCli = async (text) => {
      await cli.click();
      await cli.fill('');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };
    // 100;100 is a point with either choice (the semicolon always separates x and y).
    const circleAt100 = async () => {
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '100;100');
    };
    // The drawing has unsaved changes, so the page asks before it unloads; accept that question for this reload only
    // (the harness answers native dialogs, as in app_updates).
    const reloadPage = async () => {
      guards.setNextNativeDialogDecision('accept');
      try { await page.reload({ waitUntil: 'load' }); } finally { guards.setNextNativeDialogDecision(null); }
    };
    const openSettings = async () => {
      await page.locator('[data-testid="ribbon-settings"]').click();
      const box = page.getByTestId('settings-command-comma');
      await box.waitFor({ timeout: 4000 });
      await box.scrollIntoViewIfNeeded();
      return box;
    };
    const saveSettings = async () => {
      await page.locator('.modal-footer .btn-primary').click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('Point step', 'Command line > LINE 0,0 > 100,50', 'Fresh profile, nothing chosen', async () => {
        await submitCli(page, 'LINE');
        await typeCli('0,0');
        await typeCli('100,50');
        assert(!(await dialog.isVisible()), 'No dialog where a point is expected (LINE next point)');
        await submitCli(page, '');
        const l = (await lines())[0];
        assert(l && near(l.p2.x, 100) && near(l.p2.y, 50), `LINE should end at (100,50), got ${JSON.stringify(l?.p2)}`);
        assert((await stored()) === null, 'A point step must not save a choice');
        return '100,50 at LINE next point is the point (100,50), no dialog';
      });

      await recordStep('One-time dialog', 'CIRCLE > radius 12,5', 'Asks point or number; Esc keeps the text', async () => {
        await fresh();
        await circleAt100();
        await typeCli('12,5');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        const text = await dialog.innerText();
        assert(/12,5/.test(text) && /x=12, y=5/.test(text) && /12\.5/.test(text) && /10,5;20/.test(text), `Dialog must show both outcomes and 10,5;20: ${text}`);
        assert(/Settings/.test(text), 'Dialog must say the choice can be changed in Settings');
        await assertClearDialog('EN');
        assert((await circles()).length === 0, 'Nothing is drawn while the dialog asks');
        await capture('dialog-en-light', dialog.locator('xpath=..'));
        for (let i = 0; i < 4; i++) {
          await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab');
          await page.keyboard.press('Tab');
          assert(await dialog.evaluate((el) => el.contains(document.activeElement)), 'Tab must stay inside the question dialog');
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await cli.inputValue()) === '12,5', `Esc must put 12,5 back on the line, got "${await cli.inputValue()}"`);
        assert(await cli.evaluate((el) => el === document.activeElement), 'Esc must return focus to the command line');
        const st = await summary();
        assert(st.activeCommand?.name === 'CIRCLE', 'CIRCLE must still wait for the radius after Esc');
        assert((await stored()) === null, 'Esc must not save a choice');
        return 'Dialog shown with both outcomes; Esc returned to the line with 12,5 kept and CIRCLE still active';
      });

      await recordStep('Small window', 'Command line 12,5 > Enter at 800×480 and 360×640', 'Both choices on screen without scrolling', async () => {
        for (const vp of [{ width: 800, height: 480 }, { width: 360, height: 640 }]) {
          await page.setViewportSize(vp);
          await waitRaf(page);
          await cli.click();
          await page.keyboard.press('Enter');
          await dialog.waitFor({ state: 'visible', timeout: 3000 });
          await assertClearDialog(`${vp.width}×${vp.height}`);
          const body = dialog.locator('.comma-choice-body');
          const scrolls = await body.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
          assert(!scrolls, `${vp.width}×${vp.height}: the dialog must fit without scrolling`);
          for (const id of ['comma-choice-decimal', 'comma-choice-separator']) {
            const b = await page.getByTestId(id).boundingBox();
            assert(b && b.y >= 0 && b.x >= 0 && b.y + b.height <= vp.height && b.x + b.width <= vp.width, `${vp.width}×${vp.height}: ${id} must be fully on screen, got ${JSON.stringify(b)}`);
          }
          await capture(`dialog-en-${vp.width}x${vp.height}`);
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await waitRaf(page);
        assert((await cli.inputValue()) === '12,5', 'Esc keeps 12,5 on the line');
        return 'Notice and 10,5;20 visible, both choices on screen at 800×480 and 360×640';
      });

      await recordStep('Choose decimal mark', 'Dialog > Decimal mark (12,5)', 'The input continues at once', async () => {
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        await page.getByTestId('comma-choice-decimal').click();
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        const c = (await circles())[0];
        assert(c && near(c.radius, 12.5), `Radius must be 12.5 after choosing the decimal mark, got ${c?.radius}`);
        assert((await stored()) === 'decimal', 'The choice must be remembered');
        assert(await logsHave(/12,5 was read as the number 12\.5/), 'History must say 12,5 was read as 12.5');
        return 'Radius 12.5, choice saved, history line shown';
      });

      await recordStep('Decimal mark', 'LINE with 10,5;20, @10,5;-2, @10,5<90, @10,5 and 1.5,2.5; @12,5,0 refused', 'Points with ; and <; multi-comma refused; refused text selected', async () => {
        await fresh();
        const ph = await (async () => { await submitCli(page, 'LINE'); return cli.getAttribute('placeholder'); })();
        assert(/10,5;20/.test(ph ?? ''), `Prompt must show the point notation 10,5;20, got "${ph}"`);
        // 10,20 at start point is refused AND selected so immediately typing 0;0 replaces it instead of appending.
        await typeCli('10,20');
        assert((await cli.inputValue()) === '10,20', `Refused 10,20 must stay on the line, got "${await cli.inputValue()}"`);
        const selRange = await cli.evaluate((el) => [el.selectionStart, el.selectionEnd]);
        assert(selRange[0] === 0 && selRange[1] === 5, `Refused 10,20 must be selected for immediate replacement, got ${JSON.stringify(selRange)}`);
        await page.keyboard.type('0;0');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await typeCli('10,5;20');
        await typeCli('@10,5;-2');
        await typeCli('@10,5<90');
        // Multi-comma values like @12,5,0 / 12,5,3 must NEVER be read as 3D points in decimal mode.
        for (const bad3d of ['@12,5,0', '12,5,3']) {
          await typeCli(bad3d);
          assert(!(await dialog.isVisible()), 'No dialog once a choice is made');
          assert((await cli.inputValue()) === bad3d, `${bad3d} must be refused and kept on the line, got "${await cli.inputValue()}"`);
          await cli.fill('');
        }
        // Single-comma coordinate-only forms (@10,5, 1.5,2.5) stay points at a point step.
        for (const only of ['@10,5', '1.5,2.5']) {
          await typeCli(only);
          assert(!(await dialog.isVisible()), 'No dialog once a choice is made');
          assert(await logsHave(new RegExp(`^${only.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} was read as the point \\(`)), `History must say ${only} was read as a point`);
        }
        // Direct distance entry with decimal comma (10,20) clearly says it was read as distance 10,20 in cursor direction.
        const startPt = await worldToPagePoint(page, 1.5, 2.5);
        await page.mouse.move(startPt.x + 300, startPt.y);
        await waitRaf(page);
        await typeCli('10,20');
        assert(await logsHave(/10,20 was read as the distance 10,20 in the cursor direction \(for a point, type 10;20\)\./), 'History must say 10,20 was read as distance 10,20');
        await submitCli(page, '');
        const ends = (await lines()).map((l) => [l.p2.x, l.p2.y]);
        const want = [[10.5, 20], [21, 18], [21, 28.5], [31, 33.5], [1.5, 2.5]];
        assert(ends.length === want.length + 1 && want.every((w, i) => near(ends[i][0], w[0], 1e-2) && near(ends[i][1], w[1], 1e-2)), `First 5 segments must end at ${JSON.stringify(want)}, got ${JSON.stringify(ends)}`);
        const ddeEnd = ends[5];
        const ddeDist = Math.hypot(ddeEnd[0] - 1.5, ddeEnd[1] - 2.5);
        assert(near(ddeDist, 10.2, 1e-3) && ddeEnd[0] > 11.5 && near(ddeEnd[1], 2.5, 0.2), `Direct distance 10,20 must step 10.20 right from (1.5,2.5), got ${JSON.stringify(ddeEnd)} (dist=${ddeDist})`);
        return '10,5;20 / @10,5;-2 / @10,5<90 drawn; @12,5,0 & 12,5,3 refused; refused 10,20 selected & replaced';
      });

      await recordStep('Decimal mark', 'CIRCLE center 100,100, radius 12,5,3 / @10,5, then 1,250 and ,5', 'Kept with a hint; read as 1.25 and 0.5', async () => {
        await fresh();
        await submitCli(page, 'CIRCLE');
        await typeCli('100,100');
        assert((await cli.inputValue()) === '100,100', `100,100 at the center step must stay on the line, got "${await cli.inputValue()}"`);
        assert(await logsHave(/With the decimal mark, 100,100 is not used\. For a point, type 100;100 with a semicolon/), 'A hint must show how to type the center point');
        assert((await summary()).activeCommand?.name === 'CIRCLE', 'CIRCLE must still wait for the center');
        await cli.fill('');
        await typeCli('100;100');
        for (const bad of ['12,5,3', '@10,5']) {
          await typeCli(bad);
          assert((await cli.inputValue()) === bad, `Refused ${bad} must stay on the line, got "${await cli.inputValue()}"`);
          assert(await logsHave(new RegExp(`${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not used\\. For a point, type ${bad === '@10,5' ? '@10;5' : '12,5;3'} with a semicolon`)), `A hint must explain how to write a point after ${bad}`);
          await cli.fill('');
        }
        assert((await circles()).length === 0, 'Nothing is drawn from a refused value');
        await typeCli('1,250');
        const c = (await circles())[0];
        assert(c && near(c.radius, 1.25), `1,250 must give radius 1.25, got ${c?.radius}`);
        assert(await logsHave(/1,250 was read as the number 1\.25/), 'History must show 1,250 → 1.25');
        await circleAt100();
        await typeCli(',5');
        assert(near((await circles())[1]?.radius, 0.5), ',5 must give radius 0.5');
        return '1,250 → 1.25 (shown in history), ,5 → 0.5';
      });

      await recordStep('Pasted text and LISP', 'Ctrl+V 12,5 at CIRCLE radius; (command "CIRCLE" "100,100" "12,5")', 'A pasted value uses the choice; LISP is always x,y', async () => {
        await fresh();
        await circleAt100();
        await page.evaluate(() => navigator.clipboard.writeText('12,5'));
        await cli.click();
        await page.keyboard.press('Control+v');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert(!(await dialog.isVisible()), 'No dialog once a choice is made');
        assert(near((await circles())[0]?.radius, 12.5), `A pasted single 12,5 is read like typed text: 12.5, got radius ${(await circles())[0]?.radius}`);
        assert(await logsHave(/12,5 was read as the number 12\.5/), 'History must say the pasted 12,5 was read as 12.5');
        // Pasted, emptied and typed again: still the person's own text, read with the decimal mark.
        await circleAt100();
        await cli.click();
        await page.keyboard.press('Control+v');
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
        await page.keyboard.type('12,5');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert(near((await circles())[1]?.radius, 12.5), `Pasted, emptied and typed 12,5 must be 12.5, got ${(await circles())[1]?.radius}`);
        await typeCli('(command "CIRCLE" "100,100" "12,5")');
        const r = (await circles())[2]?.radius;
        assert(near(r, POINT_RADIUS), `LISP must read 12,5 as a point, got radius ${r}`);
        return 'A pasted 12,5 gave 12.5 like typed text; LISP gave the point reading with the decimal mark chosen';
      });

      await recordStep('Field at the cursor', 'CIRCLE center click > type 12,5 in DYN', 'Same result as the command line', async () => {
        await fresh();
        await submitCli(page, 'CIRCLE');
        const c = await worldToPagePoint(page, 100, 100);
        await page.mouse.click(c.x, c.y);
        await page.mouse.move(c.x + 60, c.y);
        await waitRaf(page);
        await page.locator('body').evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
        await page.keyboard.type('12,5');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const r = (await circles())[0]?.radius;
        assert(near(r, 12.5), `DYN 12,5 with the decimal mark must give radius 12.5, got ${r}`);
        assert(await logsHave(/12,5 was read as the number 12\.5/), 'History must say how the field at the cursor read 12,5');
        return 'DYN gave radius 12.5 like the command line';
      });

      // startup-cleanup-sprog-01: with the decimal mark, 50,-90 was the sum 50.-90 = -40 and LINE drew 40 the wrong way.
      await recordStep('Decimal mark', 'LINE with 50,-90 · 50,+90 · -5,-3 · @50,-90 · #50,-90 · 10.5,-3 · 50, -90 · 12,5;-3 · 50,(-90)', 'A point is never a sum', async () => {
        await fresh();
        await submitCli(page, 'LINE');
        await typeCli('0;0');
        for (const t of ['50,-90', '50,+90', '-5,-3', '@50,-90', '#50,-90', '10.5,-3', '50, -90', '12,5;-3', '50,(-90)']) {
          // A space ends typed input like Enter, so "50, -90" arrives in one piece only when pasted or filled in.
          if (t.includes(' ')) { await cli.fill(t); await cli.press('Enter'); await waitRaf(page); } else await typeCli(t);
          assert(!(await dialog.isVisible()), 'No dialog once a choice is made: ' + t);
          assert((await cli.inputValue()) === '', `${t} must be used, not left on the line`);
          assert(!(await logsHave(new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} was read as the number`))), `${t} must never be read as a number`);
        }
        await submitCli(page, '');
        const ends = (await lines()).map((l) => [l.p2.x, l.p2.y]);
        const want = [[50, -90], [50, 90], [-5, -3], [45, -93], [50, -90], [10.5, -3], [50, -90], [12.5, -3], [50, -90]];
        assert(ends.length === want.length && want.every((w, i) => near(ends[i][0], w[0]) && near(ends[i][1], w[1])), `Segments must end at ${JSON.stringify(want)}, got ${JSON.stringify(ends)}`);
        return 'all nine drawn as the typed points; none read as a number';
      });

      await recordStep('Decimal mark', 'OFFSET 5,-1 · CIRCLE radius 5,-1 in the command line and at the cursor · LENGTHEN DE -(2,5+1) · CIRCLE 12,5-3', 'Refused with the semicolon hint where one number is asked; real sums still work', async () => {
        await fresh();
        await submitCli(page, 'LINE');
        await submitCli(page, '0;0');
        await submitCli(page, '100;0');
        await submitCli(page, '');
        const before = JSON.stringify(await getActiveDoc(page).then((d) => d.entities));
        await submitCli(page, 'OFFSET');
        await typeCli('5,-1');
        assert((await cli.inputValue()) === '5,-1', `OFFSET must keep the refused 5,-1 on the line, got "${await cli.inputValue()}"`);
        assert(await logsHave(/With the decimal mark, 5,-1 is not used\. For a point, type 5;-1 with a semicolon/), 'OFFSET must explain 5,-1');
        assert((await summary()).activeCommand?.name === 'OFFSET', 'OFFSET must still wait for the distance');
        await cli.fill('');
        await typeCli('12,5,-3');
        assert((await cli.inputValue()) === '12,5,-3' && (await summary()).activeCommand?.name === 'OFFSET', 'OFFSET must refuse 12,5,-3 and keep it on the line');
        await cli.fill('');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        // CIRCLE radius also takes a point, but 5,-1 there could be either: refused, never a radius of 4.
        await circleAt100();
        await typeCli('5,-1');
        assert((await circles()).length === 0 && await logsHave(/With the decimal mark, 5,-1 is not used/), 'CIRCLE radius must refuse 5,-1');
        await cli.fill('');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        // The field at the cursor gives the same answer.
        await submitCli(page, 'CIRCLE');
        const c = await worldToPagePoint(page, 100, 100);
        await page.mouse.click(c.x, c.y);
        await page.mouse.move(c.x + 60, c.y);
        await waitRaf(page);
        await page.locator('body').evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
        await page.keyboard.type('5,-1');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await circles()).length === 0, 'The field at the cursor must refuse 5,-1 like the command line');
        assert(JSON.stringify(await getActiveDoc(page).then((d) => d.entities)) === before, 'Nothing may change from a refused 5,-1');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await cli.fill('');
        // Real sums with decimal commas still work.
        await circleAt100();
        await typeCli('12,5-3');
        assert(near((await circles())[0]?.radius, 9.5), `12,5-3 must give radius 9.5, got ${(await circles())[0]?.radius}`);
        await submitCli(page, 'LENGTHEN');
        await submitCli(page, 'DE');
        await typeCli('-(2,5+1)');
        const end = await worldToPagePoint(page, 95, 0);
        await page.mouse.click(end.x, end.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        const line = (await lines())[0];
        assert(near(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y), 96.5), `LENGTHEN DE -(2,5+1) must shorten 100 to 96.5, got ${JSON.stringify(line)}`);
        return 'OFFSET and CIRCLE radius (line and cursor field) refused 5,-1 with the hint; 12,5-3 = 9.5 and -(2,5+1) = -3.5 still work';
      });

      await recordStep('Settings', 'Ribbon Settings > Comma on the command line', 'Switch to x,y; remembered', async () => {
        await fresh();
        const box = await openSettings();
        assert(await page.getByTestId('settings-command-comma-decimal').isChecked(), 'Settings must show the decimal mark as chosen');
        assert(/10,5;20/.test(await box.innerText()), 'Settings must show the point notation 10,5;20');
        await capture('settings-en-light', box);
        await page.getByTestId('settings-command-comma-separator').check();
        await saveSettings();
        assert((await stored()) === 'separator', 'Saving Settings must store the x,y choice');
        await circleAt100();
        await typeCli('12,5');
        assert(!(await dialog.isVisible()), 'No dialog once x,y is chosen');
        assert(near((await circles())[0]?.radius, POINT_RADIUS), 'With x,y the result is as before: 12,5 is the point');
        assert(await logsHave(/12,5 was read as the point \(12, 5\)\. Type 12\.5 for the number/), 'History must say 12,5 was a point and how to type the number');
        // DYN gives the same result as the command line with the same choice.
        await submitCli(page, 'CIRCLE');
        const c = await worldToPagePoint(page, 100, 100);
        await page.mouse.click(c.x, c.y);
        await page.mouse.move(c.x + 60, c.y);
        await waitRaf(page);
        await page.locator('body').evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
        await page.keyboard.type('12,5');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert(near((await circles())[1]?.radius, POINT_RADIUS), `DYN with x,y must match the command line, got ${(await circles())[1]?.radius}`);
        await typeCli('CIRCLE');
        await typeCli('100,100');
        await typeCli('12.5');
        assert(near((await circles())[2]?.radius, 12.5), '12.5 is always the number');
        // ROTATE's only field at the cursor is the angle: 12,5 there is the point (12,5) too, as on the command line.
        await fresh();
        for (const t of ['LINE', '0;0', '100;0', '']) await submitCli(page, t);
        const mid = await worldToPagePoint(page, 50, 0);
        await page.mouse.click(mid.x, mid.y);
        await waitRaf(page);
        await submitCli(page, 'ROTATE');
        const o = await worldToPagePoint(page, 0, 0);
        await page.mouse.click(o.x, o.y);
        await page.mouse.move(o.x + 80, o.y - 20);
        await waitRaf(page);
        await page.locator('body').evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
        await page.keyboard.type('12,5');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const rl = (await lines())[0];
        const want = Math.atan2(5, 12);
        assert(rl && near(rl.p2.x, 100 * Math.cos(want), 1e-3) && near(rl.p2.y, 100 * Math.sin(want), 1e-3), `ROTATE 12,5 at the cursor with x,y must turn towards (12,5), got ${JSON.stringify(rl?.p2)}`);
        assert(await logsHave(/12,5 was read as the point \(12, 5\)/), 'History must say ROTATE 12,5 at the cursor was read as a point');
        return 'Settings switched to x,y; 12,5 gave the point with a history note on the command line, in DYN and in the ROTATE angle field; 12.5 gave 12.5';
      });

      await recordStep('Settings, nothing chosen yet', 'Fresh profile > paste 12,5 at a radius > Esc > Settings > pick Separates x and y > Save', 'A pasted value asks like typed; not chosen yet is shown; picking saves', async () => {
        await page.evaluate(() => localStorage.removeItem('desk2d_command_comma_v1'));
        await reloadPage();
        await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 30000 });
        await ctx.startBlankViaRibbon(page);
        await circleAt100();
        await page.evaluate(() => navigator.clipboard.writeText('12,5\n'));
        await cli.click();
        await page.keyboard.press('Control+v');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await cli.inputValue()) === '12,5', `Esc after a pasted value must keep 12,5, got "${await cli.inputValue()}"`);
        await cli.fill('');
        await page.keyboard.press('Escape');
        await openSettings();
        assert(!(await page.getByTestId('settings-command-comma-separator').isChecked()) && !(await page.getByTestId('settings-command-comma-decimal').isChecked()), 'Nothing chosen: no option is shown as chosen');
        assert(await page.getByTestId('settings-command-comma-unset').isVisible(), 'Settings must say nothing is chosen yet');
        await page.getByTestId('settings-command-comma-separator').click();
        await saveSettings();
        assert((await stored()) === 'separator', `Picking the shown default must save it, got ${await stored()}`);
        await circleAt100();
        await typeCli('12,5');
        assert(!(await dialog.isVisible()), 'No question once x,y is picked in Settings');
        assert(near((await circles())[0]?.radius, POINT_RADIUS), '12,5 is the point with x,y');
        return 'Picking Separates x and y in a fresh profile saved it; no question afterwards';
      });

      // Screenshots of the dialog and the setting in Danish and English, light and dark (#252 delivery).
      await recordStep('Screenshots', 'da/de/en × light/dark', 'Dialog and Settings', async () => {
        const themeToggle = page.getByTitle(/Toggle Dark\/Light Canvas Theme|Skift mørkt\/lyst|Dunkles\/Helles/i).first();
        for (const lang of ['en', 'da', 'de']) {
          await selectLanguage(page, lang);
          for (const theme of ['light', 'dark']) {
            const current = await page.locator('[data-theme]').first().getAttribute('data-theme');
            if (current !== theme) await themeToggle.click();
            await page.waitForFunction((t) => document.querySelector('[data-theme]')?.getAttribute('data-theme') === t, theme, { timeout: 3000 });
            await page.evaluate(() => localStorage.removeItem('desk2d_command_comma_v1'));
            await reloadPage();
            await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 30000 });
            await ctx.startBlankViaRibbon(page);
            await circleAt100();
            await typeCli('12,5');
            await dialog.waitFor({ state: 'visible', timeout: 3000 });
            await assertClearDialog(`${lang} ${theme}`);
            await capture(`dialog-${lang}-${theme}`, dialog.locator('xpath=..'));
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            const box = await openSettings();
            await capture(`settings-${lang}-${theme}`, box);
            await page.keyboard.press('Escape');
          }
        }
        return `Saved in ${shots}`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
