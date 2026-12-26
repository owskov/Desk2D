// rektangel-dyn-felter-01 (K2): RECTANG dynamic input fields at the cursor show Width and Height in drawing units
// (no angle sign), Tab switches between them, Enter draws exact dimensions, cursor direction applies when unsigned,
// explicit minus overrides direction, comma choice is respected, rotated UCS & 6'2" inches work, HUD stays readable
// without covering the corner on 1280x720 in light and dark themes, and LINE/PLINE keep length & angle.
import { selectLanguage } from '../select-language.mjs';

const near = (a, b, tol = 1e-4) => typeof a === 'number' && Math.abs(a - b) <= tol;

function rectDims(ent) {
  const xs = ent.vertices.map((v) => v.x);
  const ys = ent.vertices.map((v) => v.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const [v0, v1, v2] = ent.vertices;
  const edge1 = Math.hypot(v1.x - v0.x, v1.y - v0.y);
  const edge2 = Math.hypot(v2.x - v1.x, v2.y - v1.y);
  const angleDeg = ((Math.atan2(v1.y - v0.y, v1.x - v0.x) * 180) / Math.PI + 360) % 360;
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY, edge1, edge2, angleDeg };
}

export default {
  id: 'rectang_dyn_fields',
  title: 'RECTANG cursor fields show Width & Height in drawing units (Tab, Enter, direction, comma, UCS, inches, themes)',
  commands: ['RECTANG', 'LINE', 'PLINE', 'UCS'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1280, height: 720 },
      enablePreview: false,
    });
    const hud = page.getByTestId('dyn-input-hud');
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const moveTo = async (wx, wy) => {
      const pos = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(pos.x, pos.y);
      await waitRaf(page);
      return pos;
    };
    const clickAt = async (wx, wy) => {
      const pos = await moveTo(wx, wy);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
      return pos;
    };
    const clickRibbonCmd = async (cmd) => {
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.click();
      await waitRaf(page);
    };
    const clearDrawing = async () => {
      await key('Escape');
      await key('Escape');
      await page.getByTestId('ribbon-new').click();
      await waitRaf(page);
    };
    const blurFocus = async () => {
      await page.locator('body').evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await waitRaf(page);
    };
    const rects = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.closed);

    try {
      await ctx.startBlankViaRibbon(page);
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '-200,-200');
      await submitCli(page, '700,400');

      await recordStep('RECTANG 500 Tab 200', 'Home > Rectangle > click corner > type 500 Tab 200 Enter', 'Exact 500 x 200 without angle sign', async () => {
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        const cornerPos = await moveTo(180, 95);
        await hud.waitFor({ state: 'visible', timeout: 4000 });
        const hudText = await hud.innerText();
        assert(!hudText.includes('∠') && !hudText.includes('°'), `RECTANG HUD must not show angle sign: "${hudText}"`);
        assert(/Width/i.test(hudText) && /Height/i.test(hudText), `RECTANG HUD must show Width and Height labels: "${hudText}"`);
        assert(/\bmm\b/i.test(hudText), `RECTANG HUD must show drawing unit mm: "${hudText}"`);

        const inputs = hud.locator('input');
        assert((await inputs.count()) === 2, `Expected 2 inputs, got ${await inputs.count()}`);
        assert((await inputs.nth(0).getAttribute('aria-label')) === 'Dynamic Width', 'First field must be Dynamic Width');
        assert((await inputs.nth(1).getAttribute('aria-label')) === 'Dynamic Height', 'Second field must be Dynamic Height');

        // HUD must not cover the corner being drawn and must stay inside 1280x720
        const hudBox = await hud.boundingBox();
        assert(hudBox && hudBox.x >= 0 && hudBox.y >= 0 && hudBox.x + hudBox.width <= 1280 && hudBox.y + hudBox.height <= 720,
          `HUD out of 1280x720 bounds: ${JSON.stringify(hudBox)}`);
        const overlapsCorner =
          cornerPos.x >= hudBox.x - 2 && cornerPos.x <= hudBox.x + hudBox.width + 2 &&
          cornerPos.y >= hudBox.y - 2 && cornerPos.y <= hudBox.y + hudBox.height + 2;
        assert(!overlapsCorner, `HUD overlaps drawn corner ${JSON.stringify(cornerPos)}: ${JSON.stringify(hudBox)}`);

        await blurFocus();
        await page.keyboard.type('500');
        await waitRaf(page);
        await key('Tab');
        assert(await inputs.nth(1).evaluate((el) => el === document.activeElement), 'Tab must focus Height field');
        await page.keyboard.type('200');
        await waitRaf(page);
        await key('Enter');

        const all = await rects();
        assert(all.length === 1, `Expected 1 rectangle, got ${all.length}`);
        const d = rectDims(all[0]);
        assert(near(d.w, 500, 1e-3) && near(d.h, 200, 1e-3), `Expected 500 x 200, got ${d.w.toFixed(2)} x ${d.h.toFixed(2)}`);

        // Esc while typing in Width/Height HUD cancels cleanly with no extra rectangle
        await clickRibbonCmd('RECTANG');
        await clickAt(50, 50);
        await moveTo(200, 150);
        await hud.waitFor({ state: 'visible', timeout: 4000 });
        await blurFocus();
        await page.keyboard.type('123');
        await key('Tab');
        await page.keyboard.type('45');
        await key('Escape');
        await hud.waitFor({ state: 'hidden', timeout: 4000 });
        assert((await rects()).length === 1, `Esc must not draw a rectangle, got ${(await rects()).length}`);
        return `500 Tab 200 drew ${d.w.toFixed(2)} x ${d.h.toFixed(2)} mm; Esc cancelled HUD cleanly`;
      });

      await recordStep('Direction & explicit minus', 'Unsigned follows cursor; minus sets direction', 'Left-down & explicit -300', async () => {
        await clearDrawing();
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-500,-400');
        await submitCli(page, '500,400');

        // Move cursor left-down from (0,0), type unsigned 300 Tab 120
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(-120, -90);
        await blurFocus();
        await page.keyboard.type('300');
        await key('Tab');
        await page.keyboard.type('120');
        await key('Enter');
        const r1 = rectDims((await rects())[0]);
        assert(near(r1.minX, -300, 1) && near(r1.maxX, 0, 1) && near(r1.minY, -120, 1) && near(r1.maxY, 0, 1),
          `Unsigned in bottom-left must draw [-300..0, -120..0], got ${JSON.stringify(r1)}`);

        // Move cursor top-right from (0,0), type explicit -250 Tab 100 -> goes left-up
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(120, 90);
        await blurFocus();
        await page.keyboard.type('-250');
        await key('Tab');
        await page.keyboard.type('100');
        await key('Enter');
        const r2 = rectDims((await rects())[1]);
        assert(near(r2.minX, -250, 1) && near(r2.maxX, 0, 1) && near(r2.minY, 0, 1) && near(r2.maxY, 100, 1),
          `Explicit -250 with cursor top-right must draw [-250..0, 0..100], got ${JSON.stringify(r2)}`);
        return 'Unsigned followed bottom-left cursor (-300 x -120); explicit -250 went left despite top-right cursor';
      });

      await recordStep('Comma choice both ways (500,5/200,25 & 500,200)', 'Unset asks; Decimal & Separator follow shared rule and refusal text', 'Exact parity with command line', async () => {
        const setCommaPref = async (val) => {
          await page.evaluate((v) => {
            if (v === null) localStorage.removeItem('desk2d_command_comma_v1');
            else localStorage.setItem('desk2d_command_comma_v1', v);
            window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: v }));
          }, val);
          await waitRaf(page);
        };
        const getLogText = async () => {
          const logs = await page.evaluate(() => window.__DESK2D_TEST__.getCommandLog?.() ?? []);
          if (Array.isArray(logs) && logs.length > 0) return logs.join('\n');
          return await page.locator('.cad-cli-log, .command-history').first().innerText().catch(() => '');
        };

        // 1. Unset -> 500,5 Tab 200,25 asks once and draws exact 500.5 x 200.25 when Decimal is chosen
        await clearDrawing();
        await setCommaPref(null);
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(120, 80);
        await blurFocus();
        await page.keyboard.type('500,5');
        await key('Tab');
        await page.keyboard.type('200,25');
        await key('Enter');

        const dialog = page.getByTestId('comma-choice-dialog');
        await dialog.waitFor({ state: 'visible', timeout: 4000 });
        await page.getByTestId('comma-choice-decimal').click();
        await dialog.waitFor({ state: 'hidden', timeout: 4000 });
        await waitRaf(page);

        const rDec = rectDims((await rects())[0]);
        assert(near(rDec.w, 500.5, 1e-3) && near(rDec.h, 200.25, 1e-3),
          `Expected 500.5 x 200.25 after decimal choice, got ${JSON.stringify(rDec)}`);

        // 2. Decimal mode -> 500,200 (single Width field, no Tab) is read as 500.2 x live Height
        await clearDrawing();
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(120, 80);
        await blurFocus();
        await page.keyboard.type('500,200');
        await key('Enter');
        const rDecSingle = rectDims((await rects())[0]);
        assert(near(rDecSingle.w, 500.2, 1e-3) && Math.abs(rDecSingle.h - 200) > 10,
          `Decimal mode 500,200 expected Width 500.2 x live Height, got ${JSON.stringify(rDecSingle)}`);

        // 3. Decimal mode -> 50,-90 (comma not followed by digit, 0d15c072c) is point (50,-90), never -40
        await clearDrawing();
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(120, 80);
        await blurFocus();
        await page.keyboard.type('50,-90');
        await key('Enter');
        const rPt = rectDims((await rects())[0]);
        assert(near(rPt.minX, 0, 1) && near(rPt.maxX, 50, 1) && near(rPt.minY, -90, 1) && near(rPt.maxY, 0, 1),
          `Decimal mode 50,-90 expected point (50,-90), got ${JSON.stringify(rPt)}`);

        // 4. Separator mode -> 500,5 Tab 200,25 is refused with the exact shared refusal text, drawing 0 rectangles
        await clearDrawing();
        await setCommaPref('separator');
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(120, 80);
        await blurFocus();
        await page.keyboard.type('500,5');
        await key('Tab');
        await page.keyboard.type('200,25');
        await key('Enter');
        assert((await rects()).length === 0, `Separator mode must refuse 500,5 Tab 200,25, got ${(await rects()).length} rects`);
        const sepLog = await getLogText();
        assert(
          sepLog.includes('Desk2D expects one number here, not 500,5. Type a number with a dot (e.g. 500.5), or choose Decimal mark in Settings.'),
          `Expected shared separator-number-only refusal text, got:\n${sepLog}`,
        );

        // 5. Separator mode -> 500,200 (single field, no Tab) draws opposite corner (500, 200)
        await key('Escape');
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(120, 80);
        await blurFocus();
        await page.keyboard.type('500,200');
        await key('Enter');
        const rSep = rectDims((await rects())[0]);
        assert(near(rSep.w, 500, 1) && near(rSep.h, 200, 1),
          `Separator mode 500,200 expected 500 x 200 opposite corner, got ${JSON.stringify(rSep)}`);
        return 'Decimal (500,5/200,25 -> 500.5x200.25; 500,200 -> 500.2; 50,-90 -> point) and Separator (500,5 refused with shared text; 500,200 -> 500x200) all verified';
      });

      await recordStep('Rotated UCS, inches 6\'2", and LINE/PLINE polar', 'UCS 30°, inches 6\'2" x 3\'4", LINE polar', 'All preserved', async () => {
        // Rotated UCS (RECTANG aligns with 30° UCS axes per tekst-i-drejet-ucs-01)
        await clearDrawing();
        await submitCli(page, 'UCS');
        await submitCli(page, 'A');
        await submitCli(page, '30');
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(150, 90);
        await blurFocus();
        await page.keyboard.type('500');
        await key('Tab');
        await page.keyboard.type('200');
        await key('Enter');
        const ucsR = rectDims((await rects())[0]);
        assert(near(ucsR.edge1, 500, 1e-2) && near(ucsR.edge2, 200, 1e-2) && near(ucsR.angleDeg, 30, 0.1),
          `Rotated UCS 500 Tab 200 expected 500x200 at 30°, got ${JSON.stringify(ucsR)}`);

        // Inches with 6'2"
        await key('Escape');
        await key('Escape');
        await page.locator('select.sample-select').selectOption('blank-in');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
        await waitRaf(page);
        await clickRibbonCmd('RECTANG');
        await clickAt(0, 0);
        await moveTo(10, 5);
        await hud.waitFor({ state: 'visible', timeout: 4000 });
        assert(/\bin\b/i.test(await hud.innerText()), `Inch HUD must show unit "in", got "${await hud.innerText()}"`);
        await blurFocus();
        await page.keyboard.type(`6'2"`);
        await key('Tab');
        await page.keyboard.type(`3'4"`);
        await key('Enter');
        const inR = rectDims((await rects())[0]);
        assert(near(inR.w, 74, 1e-3) && near(inR.h, 40, 1e-3), `Inches 6'2" x 3'4" expected 74 x 40, got ${JSON.stringify(inR)}`);

        // LINE and PLINE keep polar length & angle
        for (const cmd of ['LINE', 'PLINE']) {
          await key('Escape');
          await clickRibbonCmd(cmd);
          await clickAt(0, 0);
          await moveTo(4, 2);
          await hud.waitFor({ state: 'visible', timeout: 4000 });
          const txt = await hud.innerText();
          assert(txt.includes('∠') && txt.includes('°'), `${cmd} must keep polar ∠ and °, got "${txt}"`);
          await key('Escape');
        }
        return 'Rotated UCS drew 500x200; inches 6\'2" x 3\'4" drew 74x40; LINE & PLINE kept ∠ and °';
      });

      await recordStep('1280x720 light & dark themes + Danish labels', 'Both themes and da locale', 'Readable and clear', async () => {
        await clearDrawing();
        await selectLanguage(page, 'da');
        const themeToggle = page.getByTitle(/Toggle Dark\/Light Canvas Theme|Skift mørkt\/lyst/i).first();
        for (const theme of ['light', 'dark']) {
          const cur = await page.locator('[data-theme]').first().getAttribute('data-theme');
          if (cur !== theme) {
            await themeToggle.click();
            await page.waitForFunction((t) => document.querySelector('[data-theme]')?.getAttribute('data-theme') === t, theme, { timeout: 3000 });
          }
          await key('Escape');
          await clickRibbonCmd('RECTANG');
          await clickAt(0, 0);
          await moveTo(120, 80);
          await hud.waitFor({ state: 'visible', timeout: 4000 });
          const txt = await hud.innerText();
          assert(/Bredde/.test(txt) && /Højde/.test(txt) && !txt.includes('∠') && !txt.includes('°'),
            `Danish ${theme} HUD expected Bredde/Højde without angle sign, got "${txt}"`);
          const box = await hud.boundingBox();
          assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720,
            `HUD out of 1280x720 in ${theme}: ${JSON.stringify(box)}`);
          await key('Escape');
        }
        return 'Danish Bredde/Højde HUD visible and in-bounds at 1280x720 in both light and dark themes';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
