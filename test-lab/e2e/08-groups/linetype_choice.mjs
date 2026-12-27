// Suite 08 · 8.G[linetype_choice] — make a line dashed from the Ribbon (stregtype-indgang-01).
//
// A new user needed about a minute and only found the linetype in Properties. Home › Layers & Blocks › Linetype is
// now the one place: with objects selected it changes them (one Undo), with nothing selected it sets the linetype of
// the next lines, and the button, the list heading and the result bar say which. ByLayer stays the usual choice.
// Also covered: keyboard and screen-reader roles, LT on the Command Line, locked layers, a line too short to show its
// dashes (with a way on to Properties, the scale is never changed), Show / Previous selection give the objects back,
// no scroll arrows at 1366 px, and DIST / AREA results in the result bar with Copy.

export default {
  id: 'linetype_choice',
  title: 'Linetype on the Home Ribbon: selection or next lines, keyboard, Undo, locked, short lines; DIST/AREA result with Copy',
  commands: ['LINETYPE', 'DIST', 'AREA'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const btn = page.getByTestId('ribbon-linetype');
    const list = page.getByTestId('ribbon-linetype-list');
    const forLine = page.getByTestId('ribbon-linetype-for');
    const bar = page.getByTestId('command-outcome-bar');
    const entity = async (id) => (await getActiveDoc(page)).entities.find((e) => e.id === id);
    const lines = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
    const drawLine = async (x1, y1, x2, y2) => {
      const before = new Set((await lines()).map((e) => e.id));
      await submitCli(page, 'LINE');
      await submitCli(page, `${x1},${y1}`);
      await submitCli(page, `${x2},${y2}`);
      await submitCli(page, '');
      await waitRaf(page);
      const made = (await lines()).find((e) => !before.has(e.id));
      assert(made, 'LINE drew nothing');
      return made;
    };
    const clickWorld = async (x, y, opts = {}) => {
      const s = await worldToPagePoint(page, x, y);
      await page.mouse.click(s.x, s.y, opts);
      await waitRaf(page);
    };
    const clearSelection = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const choose = async (lt) => {
      await btn.click();
      await list.waitFor({ state: 'visible', timeout: 3000 });
      await list.locator(`[data-linetype="${lt}"]`).click();
      await list.waitFor({ state: 'hidden', timeout: 3000 });
      await waitRaf(page);
    };
    try {
      await ctx.startBlankViaRibbon(page);

      await ctx.recordStep('Linetype', 'Home › Layers & Blocks › Linetype', 'Visible at 1366 px, no scroll arrows (en, da)', async () => {
        for (const lang of ['en', 'da']) {
          if (lang !== 'en') {
            await page.evaluate((l) => localStorage.setItem('desk2d_ui_language_v1', l), lang);
            await page.reload({ waitUntil: 'load' });
            await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
            await ctx.startBlankViaRibbon(page);
          }
          await btn.waitFor({ state: 'visible', timeout: 5000 });
          const arrows = await page.locator('[data-testid="home-scroll-right"], [data-testid="home-scroll-left"]').evaluateAll(
            (els) => els.filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden').length);
          assert(arrows === 0, `Home shows scroll arrows at 1366 px (${lang})`);
          const box = await btn.boundingBox();
          const strip = await page.locator('.cad-ribbon-strip').boundingBox();
          assert(box && strip && box.x >= strip.x && box.x + box.width <= strip.x + strip.width, `Linetype button outside the Ribbon (${lang})`);
          const text = (await forLine.textContent())?.trim();
          assert(text === (lang === 'da' ? 'Til nye streger' : 'For new lines'), `Line under the button: ${text} (${lang})`);
        }
        await page.evaluate(() => localStorage.setItem('desk2d_ui_language_v1', 'en'));
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
        await ctx.startBlankViaRibbon(page);
        return 'button inside the Ribbon, no arrows, "For new lines" / "Til nye streger"';
      });

      await ctx.recordStep('Linetype', 'Ribbon › Linetype (0 selected)', 'Verb-first: next lines get Dashed, ByLayer goes back', async () => {
        await clearSelection();
        await btn.click();
        await list.waitFor({ state: 'visible', timeout: 3000 });
        assert((await list.getAttribute('role')) === 'listbox', 'List is not a listbox');
        const heading = (await list.getAttribute('aria-label')) ?? '';
        assert(heading === 'Linetype · For new lines', `List heading: ${heading}`);
        assert((await list.locator('[role="option"]').count()) >= 10, 'Too few linetypes in the list');
        assert((await list.locator('[data-linetype="BYLAYER"]').getAttribute('aria-selected')) === 'true', 'ByLayer is not the current choice');
        assert((await list.locator('[data-linetype="BYLAYER"] svg').count()) === 1, 'No drawn sample');
        await list.locator('[data-linetype="DASHED"]').click();
        await list.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await bar.getAttribute('data-outcome-cmd')) === 'LINETYPE', 'No result bar');
        const said = (await bar.textContent()) ?? '';
        assert(/New lines will be Dashed/.test(said) && /ByLayer/.test(said), `Result bar: ${said}`);
        const made = await drawLine(0, 0, 200, 0);
        assert(made.linetype === 'DASHED', `New line is ${made.linetype}`);
        assert((await getActiveDoc(page)).settings.currentLinetype === 'DASHED', 'currentLinetype not saved');
        await choose('BYLAYER');
        assert(!('currentLinetype' in (await getActiveDoc(page)).settings), 'ByLayer did not clear currentLinetype');
        const next = await drawLine(0, 50, 200, 50);
        assert(next.linetype === 'BYLAYER', `After ByLayer the new line is ${next.linetype}`);
        return 'Dashed for the next line, ByLayer again after';
      });

      let a; let b;
      await ctx.recordStep('Linetype', 'Ribbon › Linetype (2 selected)', 'Noun-first: two lines Dotted, one Undo, Show and P give them back', async () => {
        a = await drawLine(0, 100, 200, 100);
        b = await drawLine(0, 150, 200, 150);
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await clearSelection();
        await clickWorld(100, 100);
        await clickWorld(100, 150);
        assert((await summary()).selectionIds.length === 2, 'Could not select two lines');
        assert((await forLine.textContent())?.trim() === 'For 2 selected', 'Button line does not say For 2 selected');
        await btn.click();
        await list.waitFor({ state: 'visible', timeout: 3000 });
        assert((await list.getAttribute('aria-label')) === 'Linetype · For 2 selected', 'Heading and button line differ');
        const depth = (await summary()).undoDepth;
        await list.locator('[data-linetype="DOT"]').click();
        await list.waitFor({ state: 'hidden', timeout: 3000 });
        await waitRaf(page);
        assert((await entity(a.id)).linetype === 'DOT' && (await entity(b.id)).linetype === 'DOT', 'Selected lines not Dotted');
        assert((await summary()).selectionIds.length === 0, 'Selection was not cleared to show the result');
        assert((await summary()).undoDepth === depth + 1, 'Not one undo step');
        assert(/2 objects are now Dotted/.test((await bar.textContent()) ?? ''), 'Result bar does not name the change');
        await page.getByTestId('outcome-zoom-btn').click();
        await waitRaf(page);
        const shown = new Set((await summary()).selectionIds);
        assert(shown.size === 2 && shown.has(a.id) && shown.has(b.id), 'Show did not select the two lines again');
        await clearSelection();
        await submitCli(page, 'MOVE');
        await submitCli(page, 'P');
        await waitRaf(page);
        const logs = (await page.locator('.cli-log-line').allTextContents()).join('\n');
        assert(/MOVE: 2 object\(s\) in previous selection|MOVE: 2 objects? selected/i.test(logs), 'Previous selection (P) did not give the two lines: ' + logs.split('\n').slice(-6).join(' | '));
        await clearSelection();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await entity(a.id)).linetype === 'BYLAYER' && (await entity(b.id)).linetype === 'BYLAYER', 'One Undo did not give the old linetypes back');
        return 'Dotted on both, one Undo, Show and P reselect them';
      });

      await ctx.recordStep('Linetype', 'Keyboard', 'Arrow keys, Enter, Esc; focus back on the button', async () => {
        await clearSelection();
        await btn.focus();
        await page.keyboard.press('ArrowDown');
        await list.waitFor({ state: 'visible', timeout: 3000 });
        assert((await btn.getAttribute('aria-expanded')) === 'true', 'aria-expanded not true');
        await page.keyboard.press('Escape');
        await list.waitFor({ state: 'hidden', timeout: 3000 });
        assert(await btn.evaluate((el) => el === document.activeElement), 'Esc did not give focus back to the button');
        await page.keyboard.press('ArrowDown');
        await list.waitFor({ state: 'visible', timeout: 3000 });
        // BYLAYER, CONTINUOUS, DASHED: two steps down.
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        const active = await list.getAttribute('aria-activedescendant');
        assert(active && (await page.locator(`[id="${active}"]`).getAttribute('data-linetype')) === 'DASHED', 'Arrow keys do not move the active option');
        await page.keyboard.press('Enter');
        await list.waitFor({ state: 'hidden', timeout: 3000 });
        assert((await getActiveDoc(page)).settings.currentLinetype === 'DASHED', 'Enter did not choose');
        await choose('BYLAYER');
        return 'listbox with active option, Enter chooses, Esc closes';
      });

      await ctx.recordStep('Linetype', 'Command Line › LT', 'LT opens the same list (no second place)', async () => {
        await clearSelection();
        await clickWorld(100, 100);
        assert((await summary()).selectionIds.includes(a.id), 'Line not selected for LT');
        const depth = (await summary()).undoDepth;
        await submitCli(page, 'LT');
        await list.waitFor({ state: 'visible', timeout: 3000 });
        assert((await page.locator('[role="dialog"]').count()) === 0, 'LT opened a dialog');
        await list.locator('[data-linetype="DASHED"]').click();
        await list.waitFor({ state: 'hidden', timeout: 3000 });
        await waitRaf(page);
        assert((await entity(a.id)).linetype === 'DASHED' && (await entity(b.id)).linetype === 'BYLAYER', 'LT changed the wrong lines');
        assert((await summary()).undoDepth === depth + 1, 'LT should add one undo step');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await entity(a.id)).linetype === 'BYLAYER', 'Undo after LT did not restore the line');
        return 'LT opens Home › Linetype, Dashed changes one line and Undo restores it';
      });

      await ctx.recordStep('Linetype', 'Locked layer', 'Nothing changes and the bar says why', async () => {
        await submitCli(page, '-LAYER');
        await submitCli(page, 'M');
        await submitCli(page, 'LOCKED');
        await submitCli(page, '');
        const locked = await drawLine(0, 250, 200, 250);
        await submitCli(page, '-LAYER');
        await submitCli(page, 'LO');
        await submitCli(page, 'LOCKED');
        await submitCli(page, '');
        await submitCli(page, '-LAYER');
        await submitCli(page, 'S');
        await submitCli(page, '0');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await clearSelection();
        const layer = (await getActiveDoc(page)).layers.find((l) => l.name === 'LOCKED');
        assert(layer?.locked, 'Layer LOCKED was not locked');
        await clickWorld(100, 250);
        assert((await summary()).selectionIds.includes(locked.id), 'Could not select the locked line');
        const depth = (await summary()).undoDepth;
        await choose('HIDDEN');
        assert((await entity(locked.id)).linetype === 'BYLAYER', 'A locked line changed');
        assert((await summary()).undoDepth === depth, 'An undo step for nothing');
        assert(/locked layers/i.test((await bar.textContent()) ?? ''), 'Result bar does not say the layer is locked');
        await clearSelection();
        return 'locked line kept, bar explains';
      });

      await ctx.recordStep('Linetype', 'Short line', 'Looks solid: explained, Open in Properties reselects, scale unchanged', async () => {
        const tiny = await drawLine(0, 300, 0.5, 300);
        const ltscale = (await getActiveDoc(page)).settings.ltscale;
        await clearSelection();
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-2,298');
        await submitCli(page, '3,302');
        await clearSelection();
        await clickWorld(0.25, 300);
        assert((await summary()).selectionIds.includes(tiny.id), 'Could not select the short line');
        await choose('DASHED');
        assert((await entity(tiny.id)).linetype === 'DASHED', 'Short line not Dashed');
        const said = (await bar.textContent()) ?? '';
        assert(/looks like a full line/.test(said), `No explanation: ${said}`);
        assert((await getActiveDoc(page)).settings.ltscale === ltscale, 'The linetype scale changed by itself');
        await page.getByTestId('outcome-linetype-properties-btn').click();
        await waitRaf(page);
        assert((await summary()).selectionIds.includes(tiny.id), 'Open in Properties did not select the line again');
        assert(await page.locator('[data-side-panel="props"]').isVisible(), 'Properties did not open');
        await clearSelection();
        return 'explained, Properties opened on the same line, LT scale unchanged';
      });

      await ctx.recordStep('DIST', 'Command Line › DIST', 'Result in the bar with Copy; Enter repeats DIST', async () => {
        await clearSelection();
        await submitCli(page, 'DIST');
        await submitCli(page, '0,0');
        await submitCli(page, '30,40');
        await waitRaf(page);
        assert((await bar.getAttribute('data-outcome-cmd')) === 'DIST', 'DIST result not in the bar');
        assert(/50\.00/.test((await bar.textContent()) ?? ''), 'Bar does not show 50.00');
        const copy = page.getByTestId('outcome-copy-btn');
        assert((await copy.getAttribute('data-copy-text')) === '50.00', 'Copy text differs from what is shown');
        const logs = (await page.locator('.cli-log-line').allTextContents()).join('\n');
        assert(/DIST: Distance = 50\.00/.test(logs), 'History line is gone');
        await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
        await copy.click();
        assert(!(await copy.evaluate((el) => el === document.activeElement)), 'Copy took the focus');
        const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
        if (clip !== null) assert(clip === '50.00', `Clipboard has ${clip}`);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'DIST', 'Enter did not repeat DIST');
        await submitCli(page, '0,0');
        await submitCli(page, '6,8');
        await waitRaf(page);
        assert((await copy.getAttribute('data-copy-text')) === '10.00', 'A new measurement did not replace the old one');
        return 'bar 50.00 + Copy, focus stays, Enter repeats, new result replaces';
      });

      await ctx.recordStep('AREA', 'Command Line › AREA', 'Area in the bar with Copy', async () => {
        await submitCli(page, 'AREA');
        await submitCli(page, '0,0');
        await submitCli(page, '10,0');
        await submitCli(page, '10,10');
        await submitCli(page, '0,10');
        await submitCli(page, '');
        await waitRaf(page);
        assert((await bar.getAttribute('data-outcome-cmd')) === 'AREA', 'AREA result not in the bar');
        assert((await page.getByTestId('outcome-copy-btn').getAttribute('data-copy-text')) === '100.00', 'AREA copy text');
        return 'area 100.00 with Copy';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
