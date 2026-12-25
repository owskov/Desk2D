// Command history auto-follow & manual scroll retention (kommandolog-haenger-01 / K3):
// 1) User commands, tool clicks, and user-triggered log responses always scroll to the newest line.
// 2) Manual scroll-up holds the user's reading position when passive/background lines arrive.
// 3) Both rules hold across pane height changes, F2 expanded history, tab switches, language switches, and multi-line scripts.
import { selectLanguage } from '../select-language.mjs';

export default {
  id: 'command_history_scroll',
  title: 'Command history: always follow user actions/responses while holding manual scroll on passive lines (height, F2, tabs, language, scripts)',
  commands: ['DIST', 'ID', 'LINE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1440, height: 900 },
      enablePreview: true,
    });

    const readPane = (selector = '[data-testid="cli-history"]') =>
      page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        const gap = maxScroll - el.scrollTop;
        const paneRect = el.getBoundingClientRect();
        const rows = Array.from(el.querySelectorAll('.cli-log-line'));
        const lastRow = rows[rows.length - 1];
        const lastRect = lastRow ? lastRow.getBoundingClientRect() : null;
        const lastVisible = Boolean(
          lastRect &&
            lastRect.bottom <= paneRect.bottom + 2 &&
            lastRect.top >= paneRect.top - 2,
        );
        const firstVisible = rows.find((r) => r.getBoundingClientRect().bottom > paneRect.top + 1);
        return {
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          maxScroll,
          gap,
          rowCount: rows.length,
          lastText: lastRow?.textContent?.trim() ?? '',
          lastVisible,
          firstVisibleText: firstVisible?.textContent?.trim() ?? '',
        };
      }, selector);

    const scrollPaneTo = async (top, selector = '[data-testid="cli-history"]') => {
      await page.evaluate(
        ([sel, y]) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error(`Missing pane ${sel}`);
          el.scrollTop = y;
          el.dispatchEvent(new Event('scroll'));
        },
        [selector, top],
      );
      await waitRaf(page);
    };

    const assertAtBottom = async (label, selector = '[data-testid="cli-history"]') => {
      await waitRaf(page);
      const st = await readPane(selector);
      assert(st, `${label}: missing ${selector}`);
      assert(
        st.gap <= 2 && st.lastVisible,
        `${label}: expected ${selector} at bottom (gap=${st.gap.toFixed(1)}, scrollTop=${st.scrollTop.toFixed(1)}, max=${st.maxScroll}, lastVisible=${st.lastVisible}, last="${st.lastText}")`,
      );
      return st;
    };

    try {
      await ctx.startBlankViaRibbon(page);

      // Build enough history rows so compact and F2 panes both overflow well past 50 px.
      for (let i = 1; i <= 10; i++) {
        await submitCli(page, 'ID');
        await submitCli(page, `${i * 10},${i * 5}`);
      }
      await assertAtBottom('initial history');

      // 1) K3 exact reproduction: scroll up, then run DIST -> must jump to bottom and show Distance = 33.
      await recordStep('CLI command after scroll-up', 'Scroll .cli-history to 50px -> DIST 0,0 -> 33,0', 'Must jump to newest line', async () => {
        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50, got ${before.gap}`);

        await submitCli(page, 'DIST');
        await submitCli(page, '0,0');
        await submitCli(page, '33,0');

        const after = await assertAtBottom('after DIST');
        assert(/33/.test(after.lastText), `Expected DIST result with 33 as newest line, got "${after.lastText}"`);
        return `Jumped from gap=${Math.round(before.gap)}px to gap=${after.gap.toFixed(1)}px ("${after.lastText}")`;
      });

      // 2) Ribbon tool click after scrolling up -> must jump back to bottom.
      await recordStep('Ribbon tool after scroll-up', 'Scroll .cli-history to 50px -> click Ribbon Line -> Esc', 'Must jump to newest line', async () => {
        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50, got ${before.gap}`);

        await clickRibbonTool(page, /^Line$/);
        await waitRaf(page);
        await assertAtBottom('after Ribbon Line click');

        await page.keyboard.press('Escape');
        await waitRaf(page);
        const after = await assertAtBottom('after Escape');
        return `Ribbon tool click snapped to bottom (gap=${after.gap.toFixed(1)}px)`;
      });

      // 3) Manual scroll-up stays put on passive/background lines, then snaps on next user command.
      await recordStep('Passive lines while scrolled up', 'Scroll up -> passive background lines -> user ID command', 'Hold reading position on passive, snap on user action', async () => {
        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50, got ${before.gap}`);

        const hasHook = await page.evaluate(() => typeof window.__DESK2D_TEST__?.appendPassiveLogs === 'function');
        assert(hasHook, 'Expected __DESK2D_TEST__.appendPassiveLogs test hook in v1-test build');

        await page.evaluate(() => {
          window.__DESK2D_TEST__.appendPassiveLogs([
            'Passive background notice 1',
            'Passive background notice 2',
          ]);
        });
        await waitRaf(page);

        const duringPassive = await readPane();
        assert(
          duringPassive.gap > 50 && Math.abs(duringPassive.scrollTop - before.scrollTop) <= 2,
          `Passive log must not yank scrolled-up history (before scrollTop=${before.scrollTop}, after=${duringPassive.scrollTop}, gap=${duringPassive.gap})`,
        );
        assert(
          duringPassive.firstVisibleText === before.firstVisibleText,
          `Reading anchor shifted on passive log ("${before.firstVisibleText}" -> "${duringPassive.firstVisibleText}")`,
        );

        await submitCli(page, 'ID');
        await submitCli(page, '12,34');
        const afterUser = await assertAtBottom('after user ID command');
        assert(/12/.test(afterUser.lastText) && /34/.test(afterUser.lastText), `Expected ID (12, 34), got "${afterUser.lastText}"`);
        return 'Held reading position across passive lines, then snapped to newest line on user ID';
      });

      // 4) Pane height changes (both while following and while scrolled up).
      await recordStep('Log height change', 'Resize .cli-history taller & shorter while at bottom and while scrolled up', 'Follow stays at bottom; manual stays anchored until next command', async () => {
        await assertAtBottom('before height change');
        for (const h of ['96px', '36px', '']) {
          await page.evaluate((val) => {
            const el = document.querySelector('[data-testid="cli-history"]');
            if (el) el.style.height = val;
          }, h);
          await waitRaf(page);
          await waitRaf(page);
          await assertAtBottom(`height=${h || 'default'} while following`);
        }

        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50, got ${before.gap}`);
        await page.evaluate(() => {
          const el = document.querySelector('[data-testid="cli-history"]');
          if (el) el.style.height = '96px';
        });
        await waitRaf(page);
        await waitRaf(page);
        const resizedWhileReading = await readPane();
        assert(resizedWhileReading.gap > 20, `Height change while reading should not jump to bottom (gap=${resizedWhileReading.gap})`);

        await page.evaluate(() => {
          const el = document.querySelector('[data-testid="cli-history"]');
          if (el) el.style.height = '';
        });
        await waitRaf(page);
        await waitRaf(page);
        await submitCli(page, 'ID');
        await submitCli(page, '21,42');
        await assertAtBottom('after height restore + ID');
        return 'Height changes preserve bottom-follow and manual reading position';
      });

      // 5) F2 expanded history drawer.
      await recordStep('F2 expanded history', 'Scroll compact up -> open F2 -> scroll F2 up -> passive line -> DIST -> close F2', 'F2 & compact follow user action, hold on passive', async () => {
        await scrollPaneTo(50);
        await page.getByTestId('cli-history-toggle').click();
        await page.getByTestId('cli-history-expanded').waitFor({ timeout: 4000 });
        await waitRaf(page);

        const drawerSel = '.cli-history-drawer-body';
        await assertAtBottom('F2 opened', drawerSel);

        await scrollPaneTo(40, drawerSel);
        const f2Before = await readPane(drawerSel);
        assert(f2Before.gap > 20, `Expected F2 drawer scrolled up (gap=${f2Before.gap})`);

        await page.evaluate(() => {
          window.__DESK2D_TEST__.appendPassiveLogs(['Passive line during F2']);
        });
        await waitRaf(page);
        const f2AfterPassive = await readPane(drawerSel);
        assert(
          f2AfterPassive.gap > 20 && Math.abs(f2AfterPassive.scrollTop - f2Before.scrollTop) <= 2,
          `F2 drawer moved on passive line (before=${f2Before.scrollTop}, after=${f2AfterPassive.scrollTop})`,
        );

        await submitCli(page, 'DIST');
        await submitCli(page, '0,0');
        await submitCli(page, '44,0');
        const f2AfterDist = await assertAtBottom('F2 after DIST', drawerSel);
        assert(/44/.test(f2AfterDist.lastText), `Expected 44 in F2 newest line, got "${f2AfterDist.lastText}"`);

        await page.getByTestId('cli-history-toggle').click();
        await waitRaf(page);
        const compactAfterClose = await assertAtBottom('compact after F2 close');
        assert(/44/.test(compactAfterClose.lastText), `Expected 44 in compact newest line, got "${compactAfterClose.lastText}"`);
        return 'F2 drawer and compact pane both snapped to DIST result and held on passive line';
      });

      // 6) Tab switch.
      await recordStep('Tab switch', 'Open 2nd tab -> scroll up on tab 1 -> switch to tab 2 -> DIST', 'Follows after tab switch and stays at bottom across switches', async () => {
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        await assertAtBottom('after new tab');

        const tabs = page.locator('.doc-tab');
        const count = await tabs.count();
        assert(count >= 2, `Expected at least 2 tabs, got ${count}`);

        await tabs.nth(0).click();
        await waitRaf(page);
        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50 on tab 1, got ${before.gap}`);

        await tabs.nth(count - 1).click();
        await waitRaf(page);
        await submitCli(page, 'DIST');
        await submitCli(page, '0,0');
        await submitCli(page, '55,0');
        const afterDist = await assertAtBottom('after tab switch + DIST');
        assert(/55/.test(afterDist.lastText), `Expected 55 in newest line, got "${afterDist.lastText}"`);

        await tabs.nth(0).click();
        await waitRaf(page);
        await assertAtBottom('back to tab 1 while following');
        await tabs.nth(count - 1).click();
        await waitRaf(page);
        await assertAtBottom('back to tab 2 while following');
        return 'Tab switches keep bottom-follow and snap on new command';
      });

      // 7) Language switch.
      await recordStep('Language switch', 'Scroll up -> switch EN -> DE -> DA -> EN', 'Stays on newest line across rewraps and language switches', async () => {
        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50 before language switch, got ${before.gap}`);

        for (const lang of ['de', 'da', 'en']) {
          await selectLanguage(page, lang);
          await waitRaf(page);
          await assertAtBottom(`after language switch to ${lang}`);
        }
        return 'Language switches (de, da, en) all landed cleanly on newest line';
      });

      // 8) Many lines at once (LISP script batch > 40-line compact buffer).
      await recordStep('Multi-line script batch', 'Scroll up -> run 60-line LISP loop', 'Compact pane jumps to newest line even when entire 40-row window turns over', async () => {
        await scrollPaneTo(50);
        const before = await readPane();
        assert(before.gap > 50, `Expected scrolled-up gap > 50 before script, got ${before.gap}`);

        await submitCli(page, '(progn (setq i 0) (repeat 60 (setq i (1+ i)) (princ (strcat "SCR_BATCH_" (itoa i) "\\n"))) (princ))');
        await page.waitForFunction(
          () => [...document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')].some((el) => /SCR_BATCH_60/.test(el.textContent || '')),
          null,
          { timeout: 5000 },
        );
        const after = await assertAtBottom('after 60-line script');
        return `60-line script landed at bottom (gap=${after.gap.toFixed(1)}px, last="${after.lastText}")`;
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Unexpected page/console errors: ${JSON.stringify(guards.telemetry)}`,
      );
      return { ok: true };
    } finally {
      await context.close();
    }
  },
};
