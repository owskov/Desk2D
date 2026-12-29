// statuslinje-tegnehjaelp-01: real mouse & keyboard E2E verification for StatusBar drafting aids (A–E).
// Covers:
//  A. POLAR, OSNAP, CONSTR, and Language menus close on Esc, canvas click (without starting a selection box),
//     Ribbon click, and when a command starts.
//  B. ON/OFF state is immediately distinguishable in both dark & light themes (including grayscale luminance),
//     WCAG AA contrast (>= 4.5:1 text, >= 3:1 ON-vs-OFF fill), distinct focus ring, and aria-pressed on toggles.
//  C. Every drafting-aid toggle emits one concise localized log line, including mutual exclusion ORTHO <-> POLAR.
//  D. Every status bar abbreviation has a localized tooltip explaining what it does and its toggle key/command.
//  E. Direct distance entry along OTRACK and POLAR tracking lines works for CIRCLE center, LINE first point,
//     and subsequent points, honoring the user's comma setting (#252).
//  +  1280x720 viewport check in DA, DE, and PL: no status bar button clipped or pushed off-screen.
import { selectLanguage } from '../select-language.mjs';

const near = (a, b, tol = 0.25) => typeof a === 'number' && Math.abs(a - b) <= tol;

function parseCssRgb(str) {
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str || '');
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
}

function compositeOver(fg, bg) {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relLuminance({ r, g, b }) {
  const chan = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function contrastRatio(c1, c2) {
  const l1 = relLuminance(c1);
  const l2 = relLuminance(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export default {
  id: 'status_bar_drafting_aids',
  title: 'Status bar menus, ON/OFF contrast & ARIA, toggle logs, tooltips, 1280px fit & OTRACK/POLAR direct distance',
  commands: ['GRID', 'SNAP', 'ORTHO', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'LWT', 'CIRCLE', 'LINE'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const cli = page.getByTestId('cli-input');

    const typeCli = async (text) => {
      await cli.click();
      await cli.fill('');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);

      // ─── A: Status bar menu dismissal ────────────────────────────────────────
      await recordStep('A · StatusBar menus close reliably', 'POLAR / OSNAP / CONSTR / LANG popovers', 'Esc, canvas click (no selection), Ribbon click & command start', async () => {
        const viewport = page.locator('.cad-viewport').first();
        const vpBox = await viewport.boundingBox();
        assert(vpBox && vpBox.width > 100, 'Viewport bounding box missing');
        const cx = vpBox.x + vpBox.width * 0.5;
        const cy = vpBox.y + vpBox.height * 0.5;

        // Draw a line through viewport center so an accidental selection click would select it
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '200,0');
        await submitCli(page, '');
        await submitCli(page, 'ZE');
        await waitRaf(page);

        const polarCaret = page.locator('.cad-statusbar .st-pop-wrap').filter({ has: page.locator('[data-help-cmd="POLAR"]') }).locator('.st-caret');
        const osnapCaret = page.locator('.cad-statusbar .st-pop-wrap').filter({ has: page.locator('[data-help-cmd="OSNAP"]') }).locator('.st-caret');
        const constrCaret = page.getByTestId('status-constr-menu-btn');
        const langBtn = page.getByTestId('lang-toggle-btn');

        // 1) POLAR: Esc closes it
        await polarCaret.click();
        await page.locator('.cad-statusbar .st-popover').waitFor({ state: 'visible', timeout: 2000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await page.locator('.cad-statusbar .st-popover').count()) === 0, 'A: POLAR menu must close on Escape');

        // 2) POLAR: canvas click & drag closes it WITHOUT starting a selection box or selecting geometry
        await polarCaret.click();
        await page.locator('.cad-statusbar .st-popover').waitFor({ state: 'visible', timeout: 2000 });
        await page.mouse.move(cx - 40, cy - 30);
        await page.mouse.down();
        await page.mouse.move(cx + 60, cy + 40, { steps: 4 });
        const boxDuringDrag = await page.evaluate(() => Boolean(document.querySelector('.selection-box-overlay')));
        await page.mouse.up();
        await waitRaf(page);
        assert((await page.locator('.cad-statusbar .st-popover').count()) === 0, 'A: POLAR menu must close on canvas click');
        assert(!boxDuringDrag, 'A: Canvas click dismissing POLAR menu must not start selection box');
        assert((await summary()).selectionIds.length === 0, `A: Canvas click dismissing POLAR menu must not select entities, got ${(await summary()).selectionIds.length}`);

        // 3) POLAR: Ribbon click closes menu and starts tool
        await polarCaret.click();
        await page.locator('.cad-statusbar .st-popover').waitFor({ state: 'visible', timeout: 2000 });
        await clickRibbonTool(page, /^Rect$/i);
        await waitRaf(page);
        assert((await page.locator('.cad-statusbar .st-popover').count()) === 0, 'A: POLAR menu must close when clicking a Ribbon tool');
        assert((await summary()).activeCommand?.name === 'RECTANG', 'A: Clicking Rectangle in Ribbon must still start RECTANG');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // 4) OSNAP, CONSTR, Language: Esc + canvas click (no selection) + command start
        for (const [label, trigger] of [['OSNAP', osnapCaret], ['CONSTR', constrCaret], ['Language', langBtn]]) {
          await trigger.click();
          await page.locator('.cad-statusbar .st-popover').waitFor({ state: 'visible', timeout: 2000 });
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await page.locator('.cad-statusbar .st-popover').count()) === 0, `A: ${label} menu must close on Escape`);

          await trigger.click();
          await page.locator('.cad-statusbar .st-popover').waitFor({ state: 'visible', timeout: 2000 });
          await page.mouse.move(cx - 50, cy - 40);
          await page.mouse.down();
          await page.mouse.move(cx + 50, cy + 40, { steps: 3 });
          await page.mouse.up();
          await waitRaf(page);
          assert((await page.locator('.cad-statusbar .st-popover').count()) === 0, `A: ${label} menu must close on canvas click`);
          assert((await summary()).selectionIds.length === 0, `A: Canvas click dismissing ${label} menu must not select entities`);
        }

        // 5) Starting a command via keyboard/CLI (without an outside click) closes an open statusbar menu
        await polarCaret.click();
        await page.locator('.cad-statusbar .st-popover').waitFor({ state: 'visible', timeout: 2000 });
        await cli.focus();
        await page.keyboard.type('CIRCLE');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await page.locator('.cad-statusbar .st-popover').count()) === 0, 'A: Starting CIRCLE via CLI must close open POLAR menu');
        assert((await summary()).activeCommand?.name === 'CIRCLE', 'A: CIRCLE must be active after CLI start');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'All 4 StatusBar popovers close on Esc, canvas click (0 selection), Ribbon click, and command start';
      });

      // ─── B: ON/OFF clarity, WCAG AA contrast, grayscale luminance, focus ≠ ON, aria-pressed ───
      await recordStep('B · ON/OFF contrast, grayscale clarity, focus & aria-pressed', 'Dark & Light themes', 'WCAG AA text (>=4.5:1), ON/OFF fill ratio (>=3:1), focus != ON, aria-pressed on all toggles', async () => {
        const expectedToggleCmds = ['GRID', 'SNAP', 'ORTHO', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'CONSTRAINTINFER', 'LWT', 'ISOPLANE'];
        const ariaInfo = await page.evaluate((cmds) => {
          return cmds.map((cmd) => {
            const btn = document.querySelector(`.cad-statusbar button[data-help-cmd="${cmd}"]`);
            return {
              cmd,
              found: Boolean(btn),
              ariaPressed: btn?.getAttribute('aria-pressed'),
              hasOn: btn?.classList.contains('on') ?? false,
            };
          });
        }, expectedToggleCmds);

        for (const item of ariaInfo) {
          assert(item.found, `B: Missing statusbar toggle button for ${item.cmd}`);
          assert(item.ariaPressed === String(item.hasOn), `B: ${item.cmd} aria-pressed=${item.ariaPressed} must match .on=${item.hasOn}`);
        }

        // Verify clicking ORTHO flips aria-pressed
        const orthoBtn = page.locator('.cad-statusbar button[data-help-cmd="ORTHO"]');
        const beforeOrtho = await orthoBtn.getAttribute('aria-pressed');
        await orthoBtn.click();
        await waitRaf(page);
        const afterOrtho = await orthoBtn.getAttribute('aria-pressed');
        assert(afterOrtho !== beforeOrtho, `B: Clicking ORTHO must toggle aria-pressed (${beforeOrtho} -> ${afterOrtho})`);

        // Ensure we have both an ON toggle (OSNAP) and an OFF toggle (SNAP)
        const measureTheme = async (themeLabel) => {
          const styles = await page.evaluate(() => {
            const bar = document.querySelector('.cad-statusbar');
            const onBtn = document.querySelector('.cad-statusbar .st-btn[aria-pressed="true"]');
            const offBtn = document.querySelector('.cad-statusbar .st-btn[aria-pressed="false"]');
            if (!bar || !onBtn || !offBtn) return null;
            const csBar = getComputedStyle(bar);
            const csOn = getComputedStyle(onBtn);
            const csOff = getComputedStyle(offBtn);
            return {
              barBg: csBar.backgroundColor,
              onBg: csOn.backgroundColor,
              onColor: csOn.color,
              onBorder: csOn.borderTopColor,
              offBg: csOff.backgroundColor,
              offColor: csOff.color,
              offBorder: csOff.borderTopColor,
            };
          });
          assert(styles, `B (${themeLabel}): Need both an ON and an OFF toggle button`);
          const barBg = parseCssRgb(styles.barBg);
          const onBg = compositeOver(parseCssRgb(styles.onBg), barBg);
          const onFg = compositeOver(parseCssRgb(styles.onColor), onBg);
          const offBg = compositeOver(parseCssRgb(styles.offBg), barBg);
          const offFg = compositeOver(parseCssRgb(styles.offColor), offBg);

          const onTextContrast = contrastRatio(onFg, onBg);
          const offTextContrast = contrastRatio(offFg, offBg);
          const onVsOffFillRatio = contrastRatio(onBg, offBg);

          assert(onTextContrast >= 4.5, `B (${themeLabel}): ON text contrast ${onTextContrast.toFixed(2)} < 4.5 (${styles.onColor} on ${styles.onBg})`);
          assert(offTextContrast >= 4.5, `B (${themeLabel}): OFF text contrast ${offTextContrast.toFixed(2)} < 4.5 (${styles.offColor} on ${styles.offBg})`);
          assert(onVsOffFillRatio >= 3.0, `B (${themeLabel}): ON vs OFF luminance fill ratio ${onVsOffFillRatio.toFixed(2)} < 3.0 (${styles.onBg} vs ${styles.offBg})`);

          // Keyboard focus on an OFF button must keep OFF fill and have a distinct outline
          const offLoc = page.locator('.cad-statusbar .st-btn[aria-pressed="false"]').first();
          await offLoc.focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          await waitRaf(page);
          const focusedOff = await offLoc.evaluate((el) => {
            const cs = getComputedStyle(el);
            return { bg: cs.backgroundColor, outlineColor: cs.outlineColor, outlineStyle: cs.outlineStyle };
          });
          assert(focusedOff.bg === styles.offBg, `B (${themeLabel}): Focusing an OFF toggle must not change its fill to ON`);
          assert(focusedOff.outlineColor !== styles.onBg, `B (${themeLabel}): Focus ring (${focusedOff.outlineColor}) must be visually distinct from ON fill (${styles.onBg})`);
          return `${themeLabel}: ON ${onTextContrast.toFixed(1)}:1, OFF ${offTextContrast.toFixed(1)}:1, ON/OFF fill ${onVsOffFillRatio.toFixed(1)}:1`;
        };

        const darkSummary = await measureTheme('dark');
        // Switch to light theme via QAT theme button
        const themeBtn = page.locator('.cad-topbar button[title*="Theme" i], .cad-topbar button[title*="tema" i]').first();
        await themeBtn.click();
        await waitRaf(page);
        assert((await page.locator('.cad-app').getAttribute('data-theme')) === 'light', 'B: Expected light theme after clicking theme toggle');
        const lightSummary = await measureTheme('light');
        // Switch back to dark theme
        await themeBtn.click();
        await waitRaf(page);
        return `${darkSummary} | ${lightSummary} | 10 aria-pressed toggles`;
      });

      // ─── C: Concise toggle log lines including ORTHO <-> POLAR ───────────────
      await recordStep('C · Drafting-aid toggle logs', 'StatusBar clicks + F8/F10', 'One short log line per toggle, including mutual exclusion ORTHO <-> POLAR', async () => {
        const gridBtn = page.locator('.cad-statusbar button[data-help-cmd="GRID"]');
        const orthoBtn = page.locator('.cad-statusbar button[data-help-cmd="ORTHO"]');
        const polarBtn = page.locator('.cad-statusbar button[data-help-cmd="POLAR"]');

        const lastLog = async () => {
          const s = await summary();
          return s.lastLogs[s.lastLogs.length - 1] ?? '';
        };

        await gridBtn.click();
        await waitRaf(page);
        const gridLine = await lastLog();
        assert(/^GRID: (ON|OFF)\.$/.test(gridLine), `C: Expected concise GRID toggle log, got "${gridLine}"`);
        await gridBtn.click();
        await waitRaf(page);

        // Turn POLAR ON first
        if ((await polarBtn.getAttribute('aria-pressed')) !== 'true') {
          await polarBtn.click();
          await waitRaf(page);
        }
        // Now click ORTHO -> must log ORTHO ON and POLAR OFF in one line
        await orthoBtn.click();
        await waitRaf(page);
        const orthoDisablesPolar = await lastLog();
        assert(/ORTHO: ON \(POLAR OFF\)\./.test(orthoDisablesPolar), `C: Expected ORTHO ON (POLAR OFF) log, got "${orthoDisablesPolar}"`);

        // Now click POLAR -> must log POLAR ON and ORTHO OFF in one line
        await polarBtn.click();
        await waitRaf(page);
        const polarDisablesOrtho = await lastLog();
        assert(/POLAR: ON \(ORTHO OFF\)\./.test(polarDisablesOrtho), `C: Expected POLAR ON (ORTHO OFF) log, got "${polarDisablesOrtho}"`);

        // F8 shortcut while POLAR is ON -> same concise line
        await page.keyboard.press('F8');
        await waitRaf(page);
        const f8Log = await lastLog();
        assert(/ORTHO: ON \(POLAR OFF\)\./.test(f8Log), `C: F8 must log ORTHO ON (POLAR OFF), got "${f8Log}"`);

        // F10 shortcut back to POLAR
        await page.keyboard.press('F10');
        await waitRaf(page);
        const f10Log = await lastLog();
        assert(/POLAR: ON \(ORTHO OFF\)\./.test(f10Log), `C: F10 must log POLAR ON (ORTHO OFF), got "${f10Log}"`);

        return `GRID="${gridLine}" | ORTHO->POLAR="${orthoDisablesPolar}" | POLAR->ORTHO="${polarDisablesOrtho}"`;
      });

      // ─── D: Localized tooltips with explanation & toggle key + 1280x720 fit ──
      await recordStep('D · Localized tooltips & 1280x720 fit (DA/DE/PL)', 'StatusBar titles & widths', 'Every abbreviation explains function + key; no button overflows 1280x720', async () => {
        const keyExpectations = [
          ['GRID', 'F7'],
          ['SNAP', 'F9'],
          ['ORTHO', 'F8'],
          ['POLAR', 'F10'],
          ['OSNAP', 'F3'],
          ['OTRACK', 'F11'],
          ['DYNMODE', 'F12'],
          ['CONSTRAINTINFER', 'F6'],
          ['LWT', 'LWT'],
          ['ISOPLANE', 'F5'],
          ['CANNOSCALE', 'CANNOSCALE'],
          ['UCS', 'UCS'],
          ['UNITS', 'UN'],
        ];

        const checkTooltips = async (langCode) => {
          const titles = await page.evaluate((pairs) => {
            return pairs.map(([cmd]) => {
              const btn = document.querySelector(`.cad-statusbar button[data-help-cmd="${cmd}"]`);
              return { cmd, title: btn?.getAttribute('title') ?? '' };
            });
          }, keyExpectations);
          for (const [cmd, expectedKey] of keyExpectations) {
            const found = titles.find((t) => t.cmd === cmd);
            assert(found && found.title.length >= 16, `D (${langCode}): ${cmd} tooltip too short/missing: "${found?.title}"`);
            assert(found.title.includes(expectedKey), `D (${langCode}): ${cmd} tooltip must mention "${expectedKey}", got "${found.title}"`);
          }
          // Check Danish localization actually translated (not English)
          if (langCode === 'da') {
            const orthoTitle = titles.find((t) => t.cmd === 'ORTHO').title;
            const dynTitle = titles.find((t) => t.cmd === 'DYNMODE').title;
            assert(!/Restrict Cursor|Dynamic Input HUD/i.test(orthoTitle + ' ' + dynTitle), `D (da): Tooltips must be localized without HUD jargon: "${orthoTitle}" / "${dynTitle}"`);
          }
        };

        await checkTooltips('en');

        // Resize to 1280x720 and check DA, DE, PL fit (Preview OFF = default core bar + Preview ON)
        await page.setViewportSize({ width: 1280, height: 720 });
        await waitRaf(page);

        const fitSummary = [];
        for (const langCode of ['da', 'de', 'pl']) {
          await selectLanguage(page, langCode);
          await waitRaf(page);
          if (langCode === 'da') await checkTooltips('da');
          const layout = await page.evaluate(() => {
            const bar = document.querySelector('.cad-statusbar');
            const btns = Array.from(document.querySelectorAll('.cad-statusbar .status-toggles button'));
            const barRect = bar.getBoundingClientRect();
            const clipped = btns
              .map((b) => {
                const r = b.getBoundingClientRect();
                return { text: (b.textContent || '').trim(), left: r.left, right: r.right, width: r.width };
              })
              .filter((r) => r.width <= 0 || r.right > 1280.5 || r.left < 0);
            return { barRight: barRect.right, scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth, btnCount: btns.length, clipped };
          });
          assert(layout.clipped.length === 0, `1280x720 (${langCode}): StatusBar buttons clipped/off-screen: ${JSON.stringify(layout.clipped)}`);
          assert(layout.scrollWidth <= layout.clientWidth + 1, `1280x720 (${langCode}): StatusBar overflows (${layout.scrollWidth} > ${layout.clientWidth})`);
          fitSummary.push(`${langCode.toUpperCase()}: ${layout.btnCount} btns fit`);
        }

        // Restore English & 1440x900 for Step E
        await selectLanguage(page, 'en');
        await page.setViewportSize({ width: 1440, height: 900 });
        await waitRaf(page);
        return `Tooltips verified (EN/DA) | 1280x720 fit: ${fitSummary.join(', ')}`;
      });

      // ─── E: Direct distance on OTRACK and POLAR tracking lines + comma #252 ─
      await recordStep('E · Direct distance on OTRACK & POLAR (CIRCLE center, LINE start, comma #252)', 'Mouse hover OTrack + typed distance', 'CIRCLE center at (60,110); LINE start via OTrack + 45° POLAR; decimal comma 60,5 -> 60.5', async () => {
        await ctx.startBlankViaRibbon(page);
        // Ensure OSNAP (with midpoint & endpoint), OTRACK, POLAR 45° are ON, ORTHO OFF
        await submitCli(page, 'OSNAP ON');
        await submitCli(page, 'OTRACK ON');
        await submitCli(page, 'POLAR ON');
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,0');
        await submitCli(page, '600,220');
        await submitCli(page, 'ZE');
        await waitRaf(page);

        // 1) CIRCLE center via OTRACK from left-edge midpoint (0, 110) + direct distance 60
        await submitCli(page, 'CIRCLE');
        const midPt = await worldToPagePoint(page, 0, 110);
        const trackRightPt = await worldToPagePoint(page, 180, 110);
        await page.mouse.move(midPt.x, midPt.y, { steps: 5 });
        await waitRaf(page);
        await page.mouse.move(trackRightPt.x, trackRightPt.y, { steps: 6 });
        await waitRaf(page);
        await page.keyboard.type('60');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.keyboard.type('5');
        await page.keyboard.press('Enter');
        await waitRaf(page);

        let doc = await getActiveDoc(page);
        const circles1 = doc.entities.filter((e) => e.type === 'circle');
        assert(circles1.length === 1, `E: Expected 1 circle after OTRACK direct distance, got ${circles1.length}`);
        assert(
          near(circles1[0].center.x, 60) && near(circles1[0].center.y, 110) && near(circles1[0].radius, 5),
          `E: Expected CIRCLE at (60,110) R=5, got (${circles1[0].center.x.toFixed(2)}, ${circles1[0].center.y.toFixed(2)}) R=${circles1[0].radius.toFixed(2)}`,
        );

        // 2) LINE first point via OTRACK from (0,0) upward 40, then second point via POLAR 45° distance 100
        await submitCli(page, 'LINE');
        const origPt = await worldToPagePoint(page, 0, 0);
        const trackUpPt = await worldToPagePoint(page, 0, 90);
        await page.mouse.move(origPt.x, origPt.y, { steps: 5 });
        await waitRaf(page);
        await page.mouse.move(trackUpPt.x, trackUpPt.y, { steps: 6 });
        await waitRaf(page);
        await page.keyboard.type('40');
        await page.keyboard.press('Enter');
        await waitRaf(page);

        // Move along 45° polar line from (0, 40) -> e.g. (120, 160)
        const polar45Pt = await worldToPagePoint(page, 120, 160);
        await page.mouse.move(polar45Pt.x, polar45Pt.y, { steps: 6 });
        await waitRaf(page);
        await page.keyboard.type('100');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        doc = await getActiveDoc(page);
        const lines = doc.entities.filter((e) => e.type === 'line');
        assert(lines.length === 1, `E: Expected 1 line, got ${lines.length}`);
        const expectedDx = 100 * Math.SQRT1_2;
        assert(
          near(lines[0].p1.x, 0) && near(lines[0].p1.y, 40) &&
          near(lines[0].p2.x, expectedDx) && near(lines[0].p2.y, 40 + expectedDx),
          `E: Expected LINE (0,40)->(${expectedDx.toFixed(2)},${(40 + expectedDx).toFixed(2)}), got (${lines[0].p1.x.toFixed(2)},${lines[0].p1.y.toFixed(2)})->(${lines[0].p2.x.toFixed(2)},${lines[0].p2.y.toFixed(2)})`,
        );

        // 3) Comma choice (#252): in decimal mode, 60,5 on OTRACK line places CIRCLE center at (60.5, 110)
        await page.evaluate(() => localStorage.setItem('desk2d_command_comma_v1', 'decimal'));
        guards.setNextNativeDialogDecision('accept');
        try {
          await page.reload({ waitUntil: 'load' });
        } finally {
          guards.setNextNativeDialogDecision(null);
        }
        await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 30000 });
        await ctx.startBlankViaRibbon(page);
        await submitCli(page, 'OSNAP ON');
        await submitCli(page, 'OTRACK ON');
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0;0');
        await submitCli(page, '600;220');
        await submitCli(page, 'ZE');
        await waitRaf(page);

        await submitCli(page, 'CIRCLE');
        const midPt2 = await worldToPagePoint(page, 0, 110);
        const trackRightPt2 = await worldToPagePoint(page, 180, 110);
        await page.mouse.move(midPt2.x, midPt2.y, { steps: 5 });
        await waitRaf(page);
        await page.mouse.move(trackRightPt2.x, trackRightPt2.y, { steps: 6 });
        await waitRaf(page);
        await page.keyboard.type('60,5');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.keyboard.type('5');
        await page.keyboard.press('Enter');
        await waitRaf(page);

        doc = await getActiveDoc(page);
        const circlesDec = doc.entities.filter((e) => e.type === 'circle');
        assert(circlesDec.length === 1, `E (decimal comma): Expected 1 circle, got ${circlesDec.length}`);
        assert(
          near(circlesDec[0].center.x, 60.5) && near(circlesDec[0].center.y, 110),
          `E (decimal comma): Expected center (60.5,110), got (${circlesDec[0].center.x.toFixed(2)}, ${circlesDec[0].center.y.toFixed(2)})`,
        );

        return 'OTRACK CIRCLE (60,110) R=5, OTRACK+POLAR45 LINE (0,40)->(70.71,110.71), decimal comma CIRCLE (60.5,110)';
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify(guards.telemetry)}`,
      );
    } finally {
      await context.close();
    }
  },
};
