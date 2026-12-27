/**
 * Quick Bar (Preview, quick_band): one row of icon buttons right below the Ribbon in three groups — Recently used,
 * Most used and Suggested next (hurtigbaand-03). Mouse-first: Ribbon buttons, band buttons, the ⋯ menu, Settings and
 * canvas clicks; the command line only to show that a typed command is remembered too.
 *
 * Proves: no band in Core; every button is icon-only with exactly its Ribbon icon and a 32 px+ target; name, how to
 * type it and the reason show on hover and keyboard focus; the buttons hold still under the pointer; one place per
 * command; selection suggestions are the right-click menu's; suggestions can be turned off on their own; hide/show
 * with one click is remembered and hidden takes no space; Settings → Clear history empties Recently used.
 */
const HEADINGS = ['Recently used', 'Most used', 'Suggested next'];

export default {
  id: 'quick_band',
  title: 'Quick Bar: recent / most used / suggested next icon row (Preview, hide/show, suggestions off, clear history)',
  commands: ['QUICKBAR'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const band = (page) => page.locator('[data-testid="quick-band"]');
    const bandCmds = (page, group) =>
      page.evaluate((g) => [...document.querySelectorAll(`[data-quick-band-group="${g}"] [data-quick-band-cmd]`)].map((b) => b.getAttribute('data-quick-band-cmd')), group);
    const state = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const quickBarBtn = (page) => page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="QUICKBAR"]').first();

    // 1. Core: no band, no View button, no setting.
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
      try {
        await ctx.recordStep('Quick Bar', 'Core (Preview off)', 'Nothing of the Quick Bar', async () => {
          await ctx.startBlankViaRibbon(page);
          assert((await band(page).count()) === 0, 'Core must not show the Quick Bar');
          await clickRibbonTab(page, 'View');
          assert((await quickBarBtn(page).count()) === 0, 'Core View tab must not show the Quick Bar button');
          await clickRibbonTab(page, 'Home');
          await page.locator('[data-testid="ribbon-settings"]').click();
          await page.waitForSelector('[data-testid="settings-preview-features-toggle"]', { timeout: 4000 });
          assert((await page.locator('[data-testid="settings-quick-band"]').count()) === 0, 'Settings must not offer the Quick Bar while Preview is off');
          await page.locator('.modal-header button[aria-label]').first().click();
          return 'No band, no button and no setting in Core';
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors (Core)');
      } finally {
        await context.close();
      }
    }

    for (const viewport of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      try {
        await ctx.startBlankViaRibbon(page);
        let mostLeftAtStart = null;

        await ctx.recordStep('Quick Bar', `Below the Ribbon @${viewport.width}`, 'Visible when Preview is on', async () => {
          await band(page).waitFor({ state: 'visible', timeout: 4000 });
          const layout = await page.evaluate(() => {
            const b = document.querySelector('[data-testid="quick-band"]').getBoundingClientRect();
            const ribbon = document.querySelector('.cad-ribbon-strip').getBoundingClientRect();
            const tabs = document.querySelector('.cad-doc-tabs').getBoundingClientRect();
            const heads = [...document.querySelectorAll('.quick-band-heading')].map((h) => ({ text: h.textContent, r: h.getBoundingClientRect(), clipped: h.scrollWidth > h.clientWidth }));
            return { b: { top: b.top, bottom: b.bottom, right: b.right }, ribbonBottom: ribbon.bottom, tabsTop: tabs.top, heads, vw: window.innerWidth };
          });
          assert(layout.b.top >= layout.ribbonBottom - 1 && layout.b.bottom <= layout.tabsTop + 1, `Band must sit between the Ribbon and the drawing tabs: ${JSON.stringify(layout)}`);
          assert(JSON.stringify(layout.heads.map((h) => h.text)) === JSON.stringify(HEADINGS), `Full headings in order: ${layout.heads.map((h) => h.text)}`);
          for (const h of layout.heads) assert(!h.clipped && h.r.right <= layout.vw, `Heading "${h.text}" must be fully visible`);
          // User Test r1: the groups stay together on a wide screen (no wide gap after Recently used).
          const gap = await page.evaluate(() => {
            const r = document.querySelector('[data-quick-band-group="recent"]').getBoundingClientRect();
            const m = document.querySelector('[data-quick-band-group="most"]').getBoundingClientRect();
            return Math.round(m.left - r.right);
          });
          assert(gap <= 12, `Most used must follow Recently used directly: gap ${gap} px`);
          // An even height keeps the drawing's default origin on a whole pixel (academy_mode moves a line exactly 40).
          const bandH = layout.b.bottom - layout.b.top;
          assert(Number.isInteger(bandH) && bandH % 2 === 0, `Band height must be a whole, even number of pixels: ${bandH}`);
          mostLeftAtStart = await page.evaluate(() => Math.round(document.querySelector('[data-quick-band-group="most"]').getBoundingClientRect().left));
          return `Band ${Math.round(layout.b.bottom - layout.b.top)} px high, headings ${HEADINGS.join(' · ')}`;
        });

        await ctx.recordStep('Quick Bar', 'Buttons', 'Icon only, exactly the Ribbon icon, 32 px+', async () => {
          const buttons = await page.evaluate(() => [...document.querySelectorAll('[data-quick-band-cmd]')].map((b) => {
            const r = b.getBoundingClientRect();
            const ownText = [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
            const visibleText = [...b.querySelectorAll('span')].filter((s) => s.getBoundingClientRect().width > 2).map((s) => s.textContent).join('');
            return { cmd: b.getAttribute('data-quick-band-cmd'), icon: b.querySelector('svg')?.getAttribute('data-icon'), w: r.width, h: r.height, text: ownText + visibleText, label: b.getAttribute('aria-label') };
          }));
          assert(buttons.length >= 12, `Most used and Suggested next must be filled: ${buttons.length}`);
          for (const b of buttons) {
            assert(b.w >= 32 && b.h >= 32, `${b.cmd}: target ${b.w}×${b.h} below 32 px`);
            assert(!b.text, `${b.cmd}: no visible text on a band button ("${b.text}")`);
            assert(b.label && b.label.length > 1, `${b.cmd}: needs a name for screen readers`);
            assert(b.icon === b.cmd, `${b.cmd}: icon ${b.icon}`);
          }
          // The same icon as the command's Ribbon button (Home tab).
          await clickRibbonTab(page, 'Home');
          for (const cmd of ['LINE', 'CIRCLE', 'RECTANG', 'MOVE', 'TRIM', 'OFFSET']) {
            const ribbonIcon = await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"] svg`).first().getAttribute('data-icon');
            const bandSvg = await page.locator(`[data-quick-band-cmd="${cmd}"] svg`).first().innerHTML();
            const ribbonSvg = await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"] svg`).first().innerHTML();
            assert(ribbonIcon === cmd && bandSvg === ribbonSvg, `${cmd}: band icon must be drawn exactly like the Ribbon icon`);
          }
          return `${buttons.length} buttons, all icon-only with their Ribbon icon`;
        });

        await ctx.recordStep('Quick Bar', 'Hover Most used › Line', 'Name and how to type it', async () => {
          await page.locator('[data-quick-band-group="most"] [data-quick-band-cmd="LINE"]').hover();
          const tip = page.locator('[data-testid="quick-band-tip"]');
          await tip.waitFor({ state: 'visible', timeout: 2000 });
          const text = await tip.innerText();
          assert(/^Line\b/.test(text) && /Type Line or L\b/.test(text), `Tooltip must name Line and how to type it: ${JSON.stringify(text)}`);
          const described = await page.locator('[data-quick-band-cmd="LINE"]').getAttribute('aria-describedby');
          assert(described, 'Line must have a description for screen readers');
          return text.replace(/\n/g, ' · ');
        });

        await ctx.recordStep('Quick Bar', 'Click Most used › Line, draw', 'Starts the command like the Ribbon', async () => {
          await page.locator('[data-quick-band-group="most"] [data-quick-band-cmd="LINE"]').click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'LINE', null, { timeout: 3000 });
          const a = await worldToPagePoint(page, 0, 0);
          const b = await worldToPagePoint(page, 200, 0);
          await page.mouse.click(a.x, a.y);
          await page.mouse.click(b.x, b.y);
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 3000 });
          const doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'line').length === 1, 'One line must be drawn');
          return 'LINE drawn from the Quick Bar';
        });

        await ctx.recordStep('Quick Bar', 'Suggested next after Line', 'Own group, reason in tooltip, one place per command', async () => {
          await page.mouse.move(5, viewport.height - 5);
          await page.waitForTimeout(450);
          const most = await bandCmds(page, 'most');
          const next = await bandCmds(page, 'next');
          const recent = await bandCmds(page, 'recent');
          assert(next.length === 4, `Four suggestions: ${next}`);
          const all = [...most, ...next, ...recent];
          assert(new Set(all).size === all.length, `Each command in one place only: ${all}`);
          assert(!next.includes('LINE'), 'The last command is never suggested');
          // User Test r1 F1: Line was used but stands in Most used, so Recently used must say where it is, not "appear here".
          if (recent.length === 0) {
            const empty = await page.locator('[data-testid="quick-band-recent-empty"]').innerText();
            assert(/already in the groups to the right/.test(empty), `Recently used must not look broken: "${empty}"`);
          }
          // OFFSET, TRIM and DIMLINEAR follow a line; those already in Most used are marked there.
          const marked = await page.evaluate(() => [...document.querySelectorAll('[data-quick-band-group="most"] .quick-band-btn.suggested')].map((b) => b.getAttribute('data-quick-band-cmd')));
          assert(['OFFSET', 'TRIM', 'DIMLINEAR'].every((c) => marked.includes(c) || next.includes(c)), `Rule after Line: marked ${marked}, next ${next}`);
          await page.locator(`[data-quick-band-group="next"] [data-quick-band-cmd="${next[0]}"]`).hover();
          const tip = await page.locator('[data-testid="quick-band-tip"]').innerText();
          assert(/Suggested after Line/.test(tip), `Reason must show: ${tip}`);
          const boxed = await page.evaluate(() => getComputedStyle(document.querySelector('[data-quick-band-group="next"]')).borderTopStyle);
          assert(boxed === 'dashed', 'Suggested next is its own framed group');
          return `next ${next.join(',')}; marked in Most used ${marked.join(',')}`;
        });

        await ctx.recordStep('Quick Bar', 'Pointer over the band', 'Buttons hold still while aiming', async () => {
          const before = await bandCmds(page, 'next');
          await page.locator(`[data-quick-band-group="next"] [data-quick-band-cmd="${before[1]}"]`).hover();
          // A command typed meanwhile with the other hand must not move the buttons under the pointer.
          const cli = page.locator('[data-testid="cli-input"], .cli-input').first();
          await cli.focus();
          await page.keyboard.type('DIST');
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'DIST', null, { timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(500);
          const held = await bandCmds(page, 'next');
          assert(JSON.stringify(held) === JSON.stringify(before), `Buttons moved under the pointer: ${before} → ${held}`);
          await page.mouse.move(5, viewport.height - 5);
          await page.waitForTimeout(450);
          const after = await bandCmds(page, 'next');
          assert(JSON.stringify(after) !== JSON.stringify(before), `Suggestions follow DIST once the pointer has left: ${after}`);
          return `held ${held.join(',')} while aiming; then ${after.join(',')}`;
        });

        await ctx.recordStep('Quick Bar', 'Select the line › Suggested next', 'Same list as the right-click menu (noun-first)', async () => {
          await page.keyboard.press('Escape');
          const mid = await worldToPagePoint(page, 100, 0);
          await page.mouse.click(mid.x, mid.y);
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 1, null, { timeout: 3000 });
          await page.mouse.move(5, viewport.height - 5);
          await page.waitForTimeout(450);
          const next = await bandCmds(page, 'next');
          const most = await bandCmds(page, 'most');
          const menu = ['MOVE', 'COPY', 'ROTATE', 'MIRROR', 'ERASE'];
          assert(JSON.stringify([...next].sort()) === JSON.stringify(menu.filter((c) => !most.includes(c)).slice(0, 4).sort()), `Selection suggestions ${next}`);
          await page.locator('[data-quick-band-group="next"] [data-quick-band-cmd="ERASE"]').click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 3000 });
          await page.keyboard.press('Control+z');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 3000 });
          await page.keyboard.press('Escape');
          return `With 1 selected: ${next.join(',')}; Erase from the band erased it, one Undo restored it`;
        });

        await ctx.recordStep('Quick Bar', 'Recently used', 'Newest first, never smaller icons', async () => {
          await page.mouse.move(5, viewport.height - 5);
          await page.waitForTimeout(450);
          const recent = await bandCmds(page, 'recent');
          assert(recent.includes('ERASE') || (await bandCmds(page, 'most')).includes('ERASE') || (await bandCmds(page, 'next')).includes('ERASE'),
            `Erase must be shown once: ${recent}`);
          const sizes = await page.evaluate(() => [...document.querySelectorAll('[data-quick-band-cmd]')].map((b) => Math.round(b.getBoundingClientRect().width)));
          assert(new Set(sizes).size === 1, `All buttons the same size: ${sizes}`);
          // User Test r3: Most used stays where it was when the band was empty, whatever Recently used holds now;
          // its unused slots show as empty frames instead of a gap (User Test r2).
          const pos = await page.evaluate(() => ({
            most: Math.round(document.querySelector('[data-quick-band-group="most"]').getBoundingClientRect().left),
            slots: document.querySelectorAll('[data-quick-band-group="recent"] .quick-band-slot').length,
          }));
          assert(pos.most === mostLeftAtStart, `Most used moved from x=${mostLeftAtStart} to x=${pos.most}`);
          assert(recent.length === 0 || pos.slots > 0 || recent.length >= 9, `Unused Recently used slots must show: ${JSON.stringify(pos)}`);
          return `recent ${recent.join(',') || '—'}`;
        });

        await ctx.recordStep('Quick Bar', 'Keyboard: Tab into the band, arrows', 'Name shows on focus', async () => {
          const first = page.locator('[data-quick-band-item]').first();
          await first.focus();
          await page.keyboard.press('ArrowRight');
          await page.keyboard.press('ArrowLeft');
          await page.keyboard.press('ArrowRight');
          const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-quick-band-cmd'));
          assert(focused, 'Arrow keys must move between band buttons');
          const tabStops = await page.evaluate(() => [...document.querySelectorAll('[data-quick-band-item]')].filter((b) => b.tabIndex === 0).length);
          assert(tabStops === 1, `One Tab stop in the band: ${tabStops}`);
          const tip = await page.locator('[data-testid="quick-band-tip"]').innerText().catch(() => '');
          assert(tip.length > 1, 'Tooltip must show on keyboard focus');
          await page.keyboard.press('Escape');
          // User Test r2: after leaving the band, Tab comes back to its first icon, not to the last button used.
          const stop = await page.evaluate(() => [...document.querySelectorAll('[data-quick-band-item]')].findIndex((b) => b.tabIndex === 0));
          assert(stop === 0, `Tab stop must go back to the first button: ${stop}`);
          return `focus on ${focused}: ${tip.split('\n')[0]}`;
        });

        await ctx.recordStep('Quick Bar', '⋯ › Show Suggested next (off, on)', 'Suggestions can be turned off on their own', async () => {
          await page.locator('[data-testid="quick-band-options"]').click();
          await page.locator('[data-testid="quick-band-menu-suggestions"]').click();
          await waitRaf(page);
          assert((await page.locator('[data-quick-band-group="next"]').count()) === 0, 'Suggested next must disappear');
          assert((await page.locator('[data-quick-band-group="most"]').count()) === 1, 'Most used stays');
          const stored = await page.evaluate(() => localStorage.getItem('desk2d_quick_band_suggestions_v1'));
          assert(stored === '0', 'The choice is remembered');
          await page.locator('[data-testid="quick-band-options"]').click();
          await page.locator('[data-testid="quick-band-menu-suggestions"]').click();
          await waitRaf(page);
          assert((await page.locator('[data-quick-band-group="next"]').count()) === 1, 'Suggested next comes back');
          return 'Off and on again from the ⋯ menu';
        });

        await ctx.recordStep('Quick Bar', 'Hide (arrow) › View › Quick Bar', 'One click each way, hidden takes no space, remembered', async () => {
          const canvasH = () => page.evaluate(() => document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect().height);
          const shownH = await canvasH();
          const bandH = await band(page).evaluate((el) => el.getBoundingClientRect().height);
          await page.locator('[data-testid="quick-band-hide"]').click();
          await waitRaf(page);
          assert((await band(page).count()) === 0, 'Hidden band must leave the page');
          const hiddenH = await canvasH();
          assert(Math.abs(hiddenH - shownH - bandH) <= 2, `Hidden takes no space: ${shownH} → ${hiddenH} (band ${bandH})`);
          // A second window of the app (same computer, same storage) starts with the band hidden too.
          const again = await context.newPage();
          await again.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
          await again.waitForFunction(() => !!window.__DESK2D_TEST__ && !!document.querySelector('.cad-ribbon-strip'), null, { timeout: 30000 });
          await again.waitForTimeout(300);
          assert((await band(again).count()) === 0, 'Hidden is remembered in a new window');
          await again.close();
          await clickRibbonTab(page, 'View');
          await quickBarBtn(page).click();
          await band(page).waitFor({ state: 'visible', timeout: 3000 });
          assert((await quickBarBtn(page).getAttribute('class')).includes('active'), 'View › Quick Bar looks pressed while shown');
          await clickRibbonTab(page, 'Home');
          return `canvas +${Math.round(hiddenH - shownH)} px when hidden; shown again with one click`;
        });

        await ctx.recordStep('Quick Bar', 'Settings › Clear history', 'Recently used is emptied at once', async () => {
          await page.locator('[data-testid="ribbon-settings"]').click();
          await page.waitForSelector('[data-testid="settings-quick-band-clear"]', { timeout: 4000 });
          await page.locator('[data-testid="settings-quick-band-clear"]').click();
          await page.locator('[data-testid="settings-quick-band-cleared"]').waitFor({ state: 'visible', timeout: 2000 });
          await page.locator('.modal-header button[aria-label]').first().click();
          await page.mouse.move(5, viewport.height - 5);
          await page.waitForTimeout(450);
          assert((await bandCmds(page, 'recent')).length === 0, 'Recently used must be empty after Clear history');
          const stored = await page.evaluate(() => localStorage.getItem('desk2d_quick_band_v1'));
          assert(!stored || !/LINE|ERASE/.test(stored), 'The stored history is gone');
          return 'History cleared';
        });

        const summary = await state(page);
        assert(!summary.openModal, 'No modal left open');
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors @${viewport.width}`);
      } finally {
        await context.close();
      }
    }
  },
};
