// komma-forvalg-tal-01: real keyboard E2E tests in Danish, German and English.
// Verifies:
// 1. CommaChoiceDialog pre-selects and focuses Decimal mark (12,5); Enter accepts 80,5 as 80.5; Esc keeps 80,5.
// 2. Choosing or having saved "Separates x and y" refuses comma-pairs on number-only steps (RECTANG Dimensions,
//    FILLET radius, CHAMFER, LENGTHEN, TEXT height) with text kept and nothing drawn, while point-capable steps
//    (CIRCLE radius) still accept a real point. OFFSET's first step also picks an object (tastatur-valg-01): there 12,5
//    is the point with the separator, the distance 12.5 with the decimal mark, and asks when nothing is chosen.
// 3. Typing "95,5, 52,25" with a space never draws 95x5 and never triggers Unknown command "52,25".
// 4. Point steps (LINE) and LISP keep x,y unchanged.
import { selectLanguage } from '../select-language.mjs';

const near = (a, b, tol = 1e-4) => typeof a === 'number' && Math.abs(a - b) < tol;
const POINT_RADIUS = Math.hypot(100 - 12, 100 - 5);

export default {
  id: 'command_comma_number_default',
  title: 'Comma at single-number steps: decimal default & focus, separator refusal, 95,5, 52,25 (da/de/en)',
  commands: ['RECTANG', 'OFFSET', 'CIRCLE', 'FILLET', 'CHAMFER', 'LENGTHEN', 'TEXT', 'LINE'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    const dialog = page.getByTestId('comma-choice-dialog');
    const decBtn = page.getByTestId('comma-choice-decimal');
    const sepBtn = page.getByTestId('comma-choice-separator');
    const cli = page.getByTestId('cli-input');
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const stored = () => page.evaluate(() => localStorage.getItem('desk2d_command_comma_v1'));
    const entities = async () => (await getActiveDoc(page)).entities;

    const reloadCleanComma = async () => {
      await page.evaluate(() => localStorage.removeItem('desk2d_command_comma_v1'));
      guards.setNextNativeDialogDecision('accept');
      try {
        await page.reload({ waitUntil: 'load' });
      } finally {
        guards.setNextNativeDialogDecision(null);
      }
      await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 30000 });
      await ctx.startBlankViaRibbon(page);
    };

    const typeKeys = async (text) => {
      await cli.click();
      await cli.fill('');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };

    const rectSize = (ent) => {
      if (!ent || ent.type !== 'polyline' || !ent.vertices?.length) return null;
      const xs = ent.vertices.map((v) => v.x);
      const ys = ent.vertices.map((v) => v.y);
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };

    const filletChoice = async (choice) => {
      await reloadCleanComma();
      for (const text of ['LINE', '0;5', '100;5', '', 'LINE', '100;5', '100;105', '']) await submitCli(page, text);
      await typeKeys('FILLET');
      const snapshot = async () => {
        const doc = await getActiveDoc(page);
        const state = await summary();
        return JSON.stringify([doc.entities, doc.settings.filletRadius, state.selectionIds, state.activeCommand, state.undoDepth]);
      };
      const before = await snapshot();
      const initialRadius = (await getActiveDoc(page)).settings.filletRadius;
      const button = choice === 'decimal' ? decBtn : sepBtn;
      await typeKeys('12,5');
      await dialog.waitFor({ state: 'visible', timeout: 3000 });
      assert(await button.evaluate(el => el === document.activeElement), `FILLET should focus ${choice}`);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden', timeout: 3000 });
      await waitRaf(page);
      assert((await stored()) === null && (await cli.inputValue()) === '12,5', 'Esc must keep 12,5 without saving a choice');
      assert(await snapshot() === before, 'Esc must preserve geometry, radius, selection, command and undo depth');
      await page.keyboard.press('Enter');
      await dialog.waitFor({ state: 'visible', timeout: 3000 });
      assert(await button.evaluate(el => el === document.activeElement), 'Reopening must restore language-specific focus');
      await page.keyboard.press('Enter');
      await dialog.waitFor({ state: 'hidden', timeout: 3000 });
      await waitRaf(page);
      assert((await stored()) === choice, `Enter must save ${choice}`);
      const checkPick = async () => {
        const cmd = (await summary()).activeCommand;
        assert(cmd?.name === 'FILLET' && cmd.step === 1, '12,5 should pick the horizontal line');
        assert(near((await getActiveDoc(page)).settings.filletRadius, initialRadius), 'A point must not change the radius');
      };
      if (choice === 'separator') {
        await checkPick();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await typeKeys('12,5');
        assert(!(await dialog.isVisible()), 'Stored separator must not ask again');
        await checkPick();
        return 'FILLET picked at (12,5) twice and kept the radius';
      }
      const checkRadius = async () => {
        const cmd = (await summary()).activeCommand;
        assert(cmd?.name === 'FILLET' && cmd.step === 0, 'A radius must not pick an object');
        assert(near((await getActiveDoc(page)).settings.filletRadius, 12.5), 'Expected radius 12.5');
      };
      await checkRadius();
      await typeKeys('12,5');
      assert(!(await dialog.isVisible()), 'Stored decimal must not ask again');
      await checkRadius();
      await typeKeys('100;50');
      assert((await summary()).activeCommand?.step === 1, 'First pick must select the vertical line');
      const picked = await snapshot();
      await typeKeys('12,5');
      assert(!(await dialog.isVisible()) && (await cli.inputValue()) === '12,5', 'Second pick must keep the refused input');
      assert((await summary()).lastLogs.some(l => /12;5/.test(l)), 'Second pick must explain 12;5');
      assert(await snapshot() === picked, 'Refusal must preserve the first pick, command, radius, geometry and undo depth');
      await typeKeys('12;5');
      const arc = (await entities()).find(e => e.type === 'arc');
      assert(arc && near(arc.radius, 12.5), 'Correcting the second pick must round the two lines at radius 12.5');
      return 'FILLET kept the first pick after refusal and used radius 12.5';
    };

    try {
      // === DANISH (DA) ===
      await selectLanguage(page, 'da');

      await recordStep('DA: Decimal default on Enter & Esc', 'RECTANG > D > 80,5', 'Decimal focused; Esc keeps text; Enter gives 80.5 x 45.25', async () => {
        await reloadCleanComma();
        await typeKeys('RECTANG');
        await typeKeys('0,0');
        await typeKeys('D');
        await typeKeys('80,5');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        const decFocused = await decBtn.evaluate((el) => el === document.activeElement);
        assert(decFocused, 'DA: Decimal mark button must have initial focus');
        // Esc keeps 80,5 on command line and draws nothing
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await cli.inputValue()) === '80,5', `DA: Esc must keep 80,5, got "${await cli.inputValue()}"`);
        assert((await entities()).length === 0, 'DA: Esc must draw nothing');
        assert((await stored()) === null, 'DA: Esc must not save a choice');
        // Enter re-opens dialog, second Enter accepts Decimal mark!
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        assert(await decBtn.evaluate((el) => el === document.activeElement), 'DA: Decimal mark focused on reopen');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await stored()) === 'decimal', `DA: Enter must save decimal, got ${await stored()}`);
        await typeKeys('45,25');
        const ents = await entities();
        const sz = rectSize(ents[0]);
        assert(ents.length === 1 && sz && near(sz.w, 80.5) && near(sz.h, 45.25), `DA: Expected 80.5 x 45.25 rect, got ${JSON.stringify(sz)}`);
        return 'DA: Enter accepted Decimal mark and created 80.5 x 45.25';
      });

      await recordStep('DA: Decimal mark at pick steps', 'Decimal saved; LINE through 12,5; OFFSET 12,5; FILLET 12;5; reset; OFFSET 12,5',
        'OFFSET takes 12.5 as distance; FILLET picks at 12;5; unset OFFSET asks', async () => {
          assert((await stored()) === 'decimal', 'DA: decimal must still be saved');
          await submitCli(page, 'LINE'); await submitCli(page, '0;5'); await submitCli(page, '50;5'); await submitCli(page, '');
          await submitCli(page, 'LINE'); await submitCli(page, '12;-20'); await submitCli(page, '12;40'); await submitCli(page, '');
          await typeKeys('OFFSET');
          await typeKeys('12,5');
          let st = await summary();
          assert(!(await dialog.isVisible()), 'DA: decimal saved, so no question');
          assert(st.activeCommand?.name === 'OFFSET' && st.activeCommand?.step === 0 && /Dist=12\.5\b/.test(st.activeCommand?.prompt ?? ''),
            `DA: decimal on, OFFSET 12,5 must be the distance 12.5: ${JSON.stringify(st.activeCommand)}`);
          await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await waitRaf(page);
          await typeKeys('FILLET');
          await typeKeys('12;5');
          st = await summary();
          assert(st.activeCommand?.name === 'FILLET' && st.activeCommand?.step === 1, `DA: FILLET 12;5 must pick the line there: ${JSON.stringify(st.activeCommand)}`);
          await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await waitRaf(page);

          await reloadCleanComma();
          await submitCli(page, 'LINE'); await submitCli(page, '0,5'); await submitCli(page, '50,5'); await submitCli(page, '');
          await typeKeys('OFFSET');
          await typeKeys('12,5');
          await dialog.waitFor({ state: 'visible', timeout: 3000 });
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden', timeout: 3000 });
          assert((await stored()) === null && (await cli.inputValue()) === '12,5', 'DA: unset OFFSET 12,5 must ask, and Esc keeps the text without a choice');
          await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await waitRaf(page);
          return 'DA: decimal OFFSET 12,5 = distance 12.5; FILLET 12;5 picked; unset OFFSET asked';
        });

      await recordStep('DA: FILLET decimal radius and second pick', '12,5 > Esc > Enter > Enter > 12,5 > 100;50 > 12,5 > 12;5',
        'Decimal focused, first pick kept after refusal, arc radius 12.5', () => filletChoice('decimal'));

      await recordStep('DA: Separator refused on RECTANG & OFFSET', 'Choose separator on 80,5; OFFSET 12,5; CIRCLE 12,5', 'Number-only refused with text kept; OFFSET 12,5 picks the line; CIRCLE point works', async () => {
        await reloadCleanComma();
        await typeKeys('RECTANG');
        await typeKeys('0,0');
        await typeKeys('D');
        await typeKeys('80,5');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        await sepBtn.click();
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await stored()) === 'separator', 'DA: Separator choice must be saved');
        assert((await entities()).length === 0, 'DA: Choosing separator on RECTANG width must NOT draw 80x5');
        assert((await summary()).activeCommand?.name === 'RECTANG', 'DA: RECTANG must stay active on width');
        assert((await cli.inputValue()) === '80,5', `DA: Refused 80,5 must stay on command line, got "${await cli.inputValue()}"`);
        assert((await summary()).lastLogs.some((l) => /80\.5/.test(l)), `DA: Refusal hint must show 80.5: ${(await summary()).lastLogs.slice(-3).join(' | ')}`);
        // Complete with dot
        await typeKeys('80.5');
        await typeKeys('45.25');
        const sz = rectSize((await entities())[0]);
        assert(sz && near(sz.w, 80.5) && near(sz.h, 45.25), `DA: Dot input after refusal must draw 80.5 x 45.25, got ${JSON.stringify(sz)}`);

        // Draw a line right through (12, 5) so a bogus click would hit it
        await submitCli(page, 'LINE');
        await submitCli(page, '0,5');
        await submitCli(page, '50,5');
        await submitCli(page, '');
        await typeKeys('OFFSET');
        await typeKeys('12,5');
        const stOff = await summary();
        // tastatur-valg-01: OFFSET's first step also picks an object, so with "separates x and y" chosen, 12,5 is the
        // point on the line there (as a click), not a refused number. A distance is typed as 12.5.
        assert(stOff.activeCommand?.name === 'OFFSET', 'DA: OFFSET must stay active');
        assert(stOff.activeCommand?.step === 1 && /side/i.test(stOff.activeCommand?.prompt ?? ''),
          `DA: OFFSET 12,5 must pick the line at (12, 5) (state: ${JSON.stringify(stOff.activeCommand)})`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');

        // Point-capable step: CIRCLE radius with separator still works as real point (12,5)
        await typeKeys('CIRCLE');
        await typeKeys('100,100');
        await typeKeys('12,5');
        const circ = (await entities()).find((e) => e.type === 'circle');
        assert(circ && near(circ.radius, POINT_RADIUS, 1e-3), `DA: CIRCLE radius in separator mode must still accept point (12,5), got ${circ?.radius}`);
        return 'DA: RECTANG refused 80,5 with text kept; OFFSET 12,5 picked the line; CIRCLE point radius worked';
      });

      // === GERMAN (DE) ===
      await selectLanguage(page, 'de');

      await recordStep('DE: 95,5, 52,25 with space & decimal default', 'RECTANG 95,5, 52,25 + D 95,5/52,25', 'No 95x5 and no Unknown command 52,25; Enter gives 95.5 x 52.25', async () => {
        await reloadCleanComma();
        await typeKeys('RECTANG');
        await typeKeys('0,0');
        // Real keyboard keys including the space after the second comma!
        await typeKeys('95,5, 52,25');
        const stAfter = await summary();
        assert((await entities()).length === 0, `DE: 95,5, 52,25 must draw nothing, drew ${(await entities()).length}`);
        assert(stAfter.activeCommand?.name === 'RECTANG', 'DE: RECTANG must stay active after 95,5, 52,25');
        assert(!stAfter.lastLogs.some((l) => /Unbekannter Befehl|Unknown command/i.test(l)), `DE: Must NOT report unknown command 52,25: ${stAfter.lastLogs.slice(-4).join(' | ')}`);
        assert(stAfter.lastLogs.some((l) => /95\.5,52\.25|95,5;52,25/.test(l)), `DE: Must show clear coordinate hint: ${stAfter.lastLogs.slice(-4).join(' | ')}`);
        assert((await cli.inputValue()) === '95,5, 52,25', `DE: 95,5, 52,25 must stay on line, got "${await cli.inputValue()}"`);

        // Now use Dimensions with 95,5 + Enter (accepting pre-focused Decimal mark)
        await typeKeys('D');
        await typeKeys('95,5');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        assert(await decBtn.evaluate((el) => el === document.activeElement), 'DE: Decimal mark button must have focus');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        await typeKeys('52,25');
        const sz = rectSize((await entities())[0]);
        assert(sz && near(sz.w, 95.5) && near(sz.h, 52.25), `DE: Expected 95.5 x 52.25, got ${JSON.stringify(sz)}`);

        // In decimal mode too, 95,5, 52,25 must give a clear hint with 95,5;52,25 and draw nothing
        await typeKeys('RECTANG');
        await typeKeys('0;0');
        await typeKeys('95,5, 52,25');
        const stDec = await summary();
        assert((await entities()).length === 1, 'DE decimal: 95,5, 52,25 must not draw a second rect');
        assert(stDec.activeCommand?.name === 'RECTANG', 'DE decimal: RECTANG must stay active');
        assert(!stDec.lastLogs.some((l) => /Unbekannter Befehl|Unknown command/i.test(l)), 'DE decimal: No unknown command');
        assert(stDec.lastLogs.some((l) => /95,5;52,25/.test(l)), `DE decimal: Hint must show 95,5;52,25: ${stDec.lastLogs.slice(-4).join(' | ')}`);
        return 'DE: 95,5, 52,25 safely refused with hints; D 95,5 + Enter drew 95.5 x 52.25';
      });

      // === ENGLISH (EN) ===
      await selectLanguage(page, 'en');

      await recordStep('EN: FILLET coordinate separator', '12,5 > Esc > Enter > Enter > Esc > 12,5',
        'Separator focused, two point picks with unchanged radius', () => filletChoice('separator'));

      await recordStep('EN: Separator default on EN & single-number commands & LISP/LINE unchanged', 'FILLET, CHAMFER, LENGTHEN, TEXT, LINE, LISP', 'EN focuses separator by default; decimal click still gives 80.5 x 45.25; all number-only steps refuse comma-pairs in separator mode', async () => {
        await reloadCleanComma();
        // On English (decimal-point language), Separates x and y has initial focus (K2), while Decimal mark stays one click away.
        await typeKeys('RECTANG');
        await typeKeys('0,0');
        await typeKeys('D');
        await typeKeys('80,5');
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        assert(await sepBtn.evaluate((el) => el === document.activeElement), 'EN: Separates x and y must have initial focus on English UI');
        await decBtn.click();
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });
        await typeKeys('45,25');
        const sz = rectSize((await entities())[0]);
        assert(sz && near(sz.w, 80.5) && near(sz.h, 45.25), `EN: Expected 80.5 x 45.25, got ${JSON.stringify(sz)}`);

        // LISP stays x,y even in decimal mode
        await typeKeys('(command "CIRCLE" "100,100" "12,5")');
        const lispCirc = (await entities()).find((e) => e.type === 'circle');
        assert(lispCirc && near(lispCirc.radius, POINT_RADIUS, 1e-3), `EN: LISP must keep x,y reading, got ${lispCirc?.radius}`);

        // Switch to separator via Settings and test FILLET / CHAMFER / LENGTHEN / TEXT height
        await page.locator('[data-testid="ribbon-settings"]').click();
        await page.getByTestId('settings-command-comma-separator').check();
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        for (const [cmd, prep] of [
          ['FILLET', ['R']],
          ['CHAMFER', ['D']],
          ['LENGTHEN', ['DE']],
          ['TEXT', ['H']],
        ]) {
          await page.keyboard.press('Escape');
          await typeKeys(cmd);
          for (const p of prep) await typeKeys(p);
          await typeKeys('12,5');
          const st = await summary();
          assert(st.activeCommand?.name === cmd, `EN: ${cmd} must stay active after 12,5 in separator mode`);
          assert((await cli.inputValue()) === '12,5', `EN: ${cmd} must keep 12,5 on line, got "${await cli.inputValue()}"`);
          assert(st.lastLogs.some((l) => /12\.5/.test(l)), `EN: ${cmd} must hint 12.5: ${st.lastLogs.slice(-3).join(' | ')}`);
          await cli.fill('');
          await page.keyboard.press('Escape');
        }

        // Point step LINE 0,0 -> 100,50 still works cleanly in separator mode
        await typeKeys('LINE');
        await typeKeys('0,0');
        await typeKeys('100,50');
        await submitCli(page, '');
        const line = (await entities()).find((e) => e.type === 'line');
        assert(line && near(line.p2.x, 100) && near(line.p2.y, 50), `EN: LINE point step must remain (100,50), got ${JSON.stringify(line?.p2)}`);
        return 'EN: Decimal default, separator refusals across FILLET/CHAMFER/LENGTHEN/TEXT, LISP and LINE all verified';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
