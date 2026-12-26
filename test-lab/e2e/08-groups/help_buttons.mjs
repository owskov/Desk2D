// F1 Help shows every function's button and where it sits (bank-f-063-02). A user finds a button
// without searching, clicks »Show on the Ribbon« and then clicks the very button Help lit up. Also: a
// slide-out, the File menu, the status bar, a hidden tab, a command without a button, everyday words in
// Danish and the buttons inside a guide. Help never starts a tool by itself.
export default {
  id: 'help_buttons',
  title: 'F1 Help: button and place for every function, »Show on the Ribbon« lights the real button, nothing starts by mistake',
  commands: ['HELP', 'FILLET', 'SKETCH', 'SAVEAS', 'OSNAP'],
  async run(ctx) {
    const { assert, waitRaf } = ctx;
    const viewport = { width: 1440, height: 900 };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const help = page.locator('.modal-help');
    const card = page.getByTestId('help-card');
    const openHelp = async () => {
      await page.getByTestId('ribbon-help').click();
      await help.locator('.help-fn-row').first().waitFor({ timeout: 5000 });
    };
    const search = async (q) => {
      await help.locator('.help-search').fill(q);
      await page.waitForFunction((want) => document.querySelector('[data-testid="help-card"]') && document.querySelector('.help-search')?.value === want, q);
      await waitRaf(page);
    };
    /** Click »Show on the Ribbon« / »Show the button« and return the element Help lit up. */
    const show = async () => {
      await card.getByTestId('help-show-on-ribbon').click();
      await page.waitForFunction(() => !document.querySelector('.modal-help'), null, { timeout: 3000 });
      const lit = page.locator('.help-reveal-flash');
      await lit.first().waitFor({ state: 'visible', timeout: 3000 });
      return lit.first();
    };
    /** The text a sighted user sees: without the hidden commas that make a screen reader say »Home, Modify, Fillet«. */
    const seen = (loc) => loc.evaluate((el) => {
      const c = el.cloneNode(true);
      c.querySelectorAll('.help-sr-only').forEach((n) => n.remove());
      return c.textContent;
    });
    try {
      await ctx.recordStep('F1 Help', 'Ribbon > Help (no search)', 'Find the Fillet button by browsing', async () => {
        await openHelp();
        assert(await help.locator('.help-tabs [role="tab"][aria-selected="true"]').innerText().then((t) => /^Buttons & functions/.test(t)), 'F1 must open on »Buttons & functions«');
        const row = help.locator('.help-fn-row[data-cmd="FILLET"]').first();
        await row.scrollIntoViewIfNeeded();
        assert(/Home › Modify › Fillet/.test(await seen(row)), 'The Fillet row must say Home › Modify › Fillet');
        await row.click();
        assert(/Where:\s*Home › Modify › Fillet/.test(await seen(card)), 'The card must show where Fillet sits');
        // The small Ribbon map: group names never run into each other, and the marked group's name is whole (User Test R1).
        const map = await card.getByTestId('help-map').evaluate((m) => {
          const groups = [...m.querySelectorAll('.help-map-group')].map((g) => {
            const r = g.getBoundingClientRect();
            const t = g.querySelector('.help-map-gtitle');
            const tr = t.getBoundingClientRect();
            return { l: r.left, r: r.right, tl: tr.left, tr: tr.right, on: g.classList.contains('on'), whole: t.scrollWidth <= t.clientWidth + 1 };
          });
          return { groups, overlap: groups.some((g, i) => i > 0 && (g.l < groups[i - 1].r - 0.5 || g.tl < groups[i - 1].tr - 0.5)), onWhole: groups.find((g) => g.on)?.whole };
        });
        assert(!map.overlap && map.onWhole, `Ribbon map labels overlap or the marked group is cut: ${JSON.stringify(map)}`);
        assert((await state()).activeCommand == null, 'Choosing a function must not start it');
        const lit = await show();
        assert(await lit.getAttribute('data-ribbon-cmd') === 'FILLET', 'Help must light up the Fillet button');
        assert(await page.locator('.ribbon-tab-btn.active').innerText() === 'Home', 'Help must switch to the Home tab');
        await lit.click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'FILLET', null, { timeout: 3000 });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        return 'F1 → Fillet row → Show on the Ribbon → the lit button starts FILLET';
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help > Parametric filter', 'A button on another tab', async () => {
        await openHelp();
        await help.locator('.help-filter-row button', { hasText: /^Parametric$/ }).click();
        const row = help.locator('.help-fn-row').first();
        const cmd = await row.getAttribute('data-cmd');
        await row.click();
        const lit = await show();
        assert(await page.locator('.ribbon-tab-btn.active').innerText() === 'Parametric', 'Help must switch to the Parametric tab');
        assert(await lit.getAttribute('data-ribbon-cmd') === cmd, `Help must light ${cmd}, lit ${await lit.getAttribute('data-ribbon-cmd')}`);
        assert((await state()).activeCommand == null, 'Showing a button must not start it');
        return `${cmd} lit on the Parametric tab`;
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help > search »freehand«', 'A button inside a slide-out', async () => {
        await openHelp();
        await search('freehand');
        assert(await card.getAttribute('data-cmd') === 'SKETCH', 'Best answer for »freehand« should be SKETCH');
        assert(/More curves ▾/.test(await card.innerText()), 'The place must name the slide-out');
        const lit = await show();
        assert(await lit.evaluate((el) => Boolean(el.closest('.ribbon-slideout, [data-testid$="-panel"]'))), 'The slide-out must be open with the button inside');
        await page.keyboard.press('Escape');
        return 'Draw · More curves ▾ opened and Freehand lit';
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help > search »save as dwg«', 'A File-menu item', async () => {
        await page.keyboard.press('Escape');
        await openHelp();
        await search('save as dwg');
        assert(await card.getAttribute('data-cmd') === 'SAVEAS', 'Best answer for »save as dwg« should be Save As');
        assert(/File ▾ › Save › Save As/.test(await seen(card)), 'Save As must be shown in the File menu');
        const lit = await show();
        assert(await lit.evaluate((el) => Boolean(el.closest('[data-testid="file-menu-dropdown"]'))), 'The File menu must open with Save As lit');
        assert((await state()).activeCommand == null && (await state()).openModal == null, 'No Save dialog may open');
        await page.keyboard.press('Escape');
        return 'File ▾ opened, Save As… lit, nothing saved';
      });

      await ctx.recordStep('F1 Help', 'File menu open, then F1', 'Help is not covered by the menu', async () => {
        await page.getByTestId('ribbon-file-menu').click();
        await page.getByTestId('file-menu-dropdown').waitFor({ timeout: 3000 });
        await page.keyboard.press('F1');
        await help.locator('.help-fn-row').first().waitFor({ timeout: 5000 });
        assert(await page.getByTestId('file-menu-dropdown').count() === 0, 'The File menu must close when F1 opens Help');
        await page.keyboard.press('Escape');
        return 'File menu closed, Help on top';
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help, then Esc', 'Help has a name, and Esc hands focus back to the drawing', async () => {
        await page.keyboard.press('Escape');
        await openHelp();
        const name = await help.evaluate((d) => document.getElementById(d.getAttribute('aria-labelledby') || '')?.textContent ?? '');
        assert(/^Desk2D Help/.test(name), `The Help dialog must be named by its title, got »${name}«`);
        await page.keyboard.press('Escape');
        // The Help button gives up focus on click, so focus goes to the command line, as after the Academy panel.
        await page.waitForFunction(() => ['ribbon-help', 'cli-input'].includes(document.activeElement?.getAttribute('data-testid') ?? ''), null, { timeout: 2000 })
          .catch(() => { throw new Error('Esc must hand focus back (Help button or command line), not leave it on the page'); });
        await page.keyboard.type('L');
        assert(await page.getByTestId('cli-input').inputValue() === 'L', 'After closing Help, typing must reach the command line');
        await page.getByTestId('cli-input').fill('');
        return `»${name}«, focus back in the drawing (${await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))})`;
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help > Status bar filter', 'A status-bar toggle', async () => {
        await page.keyboard.press('Escape');
        await openHelp();
        await help.locator('.help-filter-row button', { hasText: /^Status bar & right-click$/ }).click();
        const row = help.locator('.help-fn-row[data-cmd="OSNAP"]').first();
        await row.click();
        const osnapOn = () => page.locator('.cad-statusbar [data-help-cmd="OSNAP"]').first().evaluate((el) => el.classList.contains('on'));
        const before = await osnapOn();
        const lit = await show();
        assert(await lit.evaluate((el) => Boolean(el.closest('.cad-statusbar'))), 'OSNAP must be lit in the status bar');
        assert(await osnapOn() === before, 'Showing OSNAP must not toggle it');
        return 'OSNAP lit in the status bar, setting unchanged';
      });

      await ctx.recordStep('F1 Help', 'Preview off, search a Preview tool', 'Says how to get it, no dead button', async () => {
        await openHelp();
        await search('gd&t'); // only Tolerance (GD&T), a Preview tool; »cleanup« finds Purge, »laser« Export DXF
        const text = await card.innerText();
        assert(/turn on Preview features in Settings to get its button/.test(text), `Preview tool with Preview off must say how to get it: ${text.slice(0, 200)}`);
        assert(!/it is shown because Preview features are on/.test(text), 'Must not claim Preview is on');
        assert(await card.getByTestId('help-show-on-ribbon').count() === 0 && await card.getByTestId('help-run').count() === 0, 'No »Show on the Ribbon« or Start for a tool that has no button yet');
        assert(await help.getByRole('heading', { name: 'Only with Preview features (off now)' }).isVisible(), 'Heading must say Preview is off now');
        const tab = await help.locator('.help-tabs [role="tab"]').first().innerText();
        assert(!/\(0\)/.test(tab), `The functions tab must count the Preview answer: ${tab}`);
        assert(/^Only with Preview features: /.test(await page.getByTestId('help-live').innerText()), 'The live answer must name the Preview tool');
        const turnOnBtn = card.getByTestId('help-turn-on-preview');
        assert(await turnOnBtn.isVisible(), 'Preview-off card must offer the existing Turn on Preview button');
        // Everyday phrase "separate parts" must also surface Split Parts first even with Preview off (splitparts-ordreblad-01)
        await search('separate parts');
        assert(await card.getAttribute('data-cmd') === 'SPLITPARTS', `»separate parts« must answer SPLITPARTS, got ${await card.getAttribute('data-cmd')}`);
        assert(/^Only with Preview features: /.test(await page.getByTestId('help-live').innerText()), 'The live answer must announce Split Parts as Preview');
        await page.keyboard.press('Escape');
        return 'gd&t → Preview note, Turn on Preview button, no dead Show/Start button, counted and announced';
      });

      await ctx.recordStep('F1 Help', 'Preview off, exact search »splitparts«', 'Shows SPLITPARTS on top (never REGEN/UCS) and Turn on Preview enables it', async () => {
        await openHelp();
        await search('splitparts');
        assert(await card.getAttribute('data-cmd') === 'SPLITPARTS', `»splitparts« must show SPLITPARTS, got ${await card.getAttribute('data-cmd')}`);
        assert(await help.getByRole('heading', { name: 'Best answer' }).count() === 0, 'No unrelated Core tool may stand as Best answer');
        const firstRowCmd = await help.locator('.help-fn-main .help-fn-row').first().getAttribute('data-cmd');
        assert(firstRowCmd === 'SPLITPARTS', `First row must be SPLITPARTS, got ${firstRowCmd}`);
        assert(await help.locator('.help-fn-row[data-cmd="REGEN"]').count() === 0 || await help.locator('.help-fn-section:not(details) .help-fn-row[data-cmd="REGEN"]').count() === 0, 'REGEN must not appear in top sections for splitparts');
        const turnOnBtn = card.getByTestId('help-turn-on-preview');
        assert((await turnOnBtn.innerText()).trim() === 'Turn on Preview', `Expected Turn on Preview button, got ${await turnOnBtn.innerText()}`);
        await turnOnBtn.click();
        await card.getByTestId('help-show-on-ribbon').waitFor({ state: 'visible', timeout: 3000 });
        assert(await card.getAttribute('data-cmd') === 'SPLITPARTS', 'After turning Preview on, SPLITPARTS card stays shown');
        await page.keyboard.press('Escape');
        // Turn Preview back off so the rest of the Core checks stay in Core mode.
        await page.locator('[data-testid="ribbon-settings"]').click();
        const toggle = page.locator('[data-testid="settings-preview-features-toggle"]');
        await toggle.waitFor({ timeout: 4000 });
        await toggle.uncheck();
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'splitparts (Preview off) → SPLITPARTS on top, Turn on Preview enables it immediately';
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help, search »cleanup«', 'The cleanup tools on the Ribbon are found', async () => {
        await openHelp();
        await search('cleanup');
        assert(await card.getAttribute('data-cmd') === 'PURGE', `»cleanup« must answer Purge, got ${await card.getAttribute('data-cmd')}`);
        assert(await help.locator('.help-fn-row[data-cmd="OVERKILL"]').count() > 0, 'Overkill (remove duplicates) must be offered too');
        await page.keyboard.press('Escape');
        return 'cleanup → Purge, with Overkill';
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help > Only as a command', 'A function without a button', async () => {
        await openHelp();
        await help.locator('.help-filter-row button', { hasText: /^Only as a command$/ }).click();
        await help.locator('.help-fn-row').first().click();
        const text = await card.innerText();
        assert(/Only as a command: type \S+ on the command line and press Enter\./.test(text), `Command-only card must say how to type it: ${text.slice(0, 160)}`);
        assert(await card.getByTestId('help-show-on-ribbon').count() === 0, 'No dead »Show on the Ribbon« for a command without a button');
        await page.keyboard.press('Escape');
        return 'Command-only functions say »Only as a command: type …«';
      });

      await ctx.recordStep('F1 Help', 'Ribbon > Help > Guides > a guide > its buttons', 'Guides show the buttons they mention', async () => {
        await openHelp();
        await help.locator('.help-tabs button', { hasText: /^Guides \(/ }).click();
        // Open guides one by one, as a reader does, until one names a tool.
        const cards = help.locator('.help-article-card');
        let rel = null;
        for (let i = 0; i < Math.min(8, await cards.count()) && !rel; i++) {
          await cards.nth(i).locator('.help-article-head').click();
          await waitRaf(page);
          if (await cards.nth(i).locator('.help-rel-button').count()) rel = cards.nth(i).locator('.help-rel-button').first();
        }
        assert(rel, 'None of the first guides shows the buttons it mentions');
        await rel.scrollIntoViewIfNeeded();
        const cmd = await rel.getAttribute('data-cmd');
        await rel.click();
        assert(await card.getAttribute('data-cmd') === cmd, `Clicking ${cmd} in a guide must show its button card`);
        assert((await state()).activeCommand == null, 'A button in a guide must not start the tool');
        await page.keyboard.press('Escape');
        return `guide button ${cmd} → its card, nothing started`;
      });

      await ctx.recordStep('F1 Help', 'Danish, search »runde hjørner«', 'Everyday words and Enter', async () => {
        await ctx.submitCli(page, 'LANGUAGE da');
        await page.waitForFunction(() => (document.querySelector('[data-testid="lang-toggle-btn"]')?.textContent || '').trim().startsWith('DA'), null, { timeout: 5000 });
        await openHelp();
        await search('runde hjørner');
        assert(await card.getAttribute('data-cmd') === 'FILLET', 'Best answer for »runde hjørner« should be Afrunding');
        assert(/Hvor:\s*Start › Redigér › Afrunding/.test(await seen(card)), 'Danish place should be Start › Redigér › Afrunding');
        await help.locator('.help-search').press('Enter');
        await help.locator('.help-fn-row:focus').waitFor({ timeout: 2000 });
        await page.keyboard.press('Enter');
        assert((await state()).activeCommand == null && (await state()).openModal === 'help', 'Enter must not start Afrunding');
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'LANGUAGE en');
        return 'runde hjørner → Afrunding, Start › Redigér › Afrunding; Enter only moves focus';
      });

      await ctx.recordStep('F1 Help', 'Hidden Parametric tab', 'Explains the hidden tab', async () => {
        await page.evaluate(() => localStorage.setItem('desk2d_hidden_ribbon_tabs_v1', JSON.stringify(['parametric'])));
        await page.reload({ waitUntil: 'load' });
        await page.locator('.cad-ribbon-strip').waitFor({ timeout: 15000 });
        await openHelp();
        await search('GCHORIZONTAL');
        const text = await card.innerText();
        assert(/which you have hidden/.test(text), `Hidden tab must be explained: ${text.slice(0, 200)}`);
        // It names the real button that shows tabs again, by the name it has on screen (User Test R3).
        const customize = await page.getByTestId('ribbon-tabs-customize-btn').getAttribute('aria-label');
        assert(customize && text.includes(`»${customize}«`), `The hint must name the »${customize}« button: ${text.slice(0, 300)}`);
        assert(await card.getByTestId('help-show-on-ribbon').count() === 0, 'No dead »Show on the Ribbon« for a hidden tab');
        // The list row says the same as the card, not »Only as a command« (User Test R2).
        const row = await help.locator('.help-fn-row[data-cmd="GCHORIZONTAL"]').first().innerText();
        assert(/On the Parametric tab, which you have hidden/.test(row) && !/Only as a command/.test(row), `The row must name the hidden tab: ${row}`);
        await page.keyboard.press('Escape');
        await page.evaluate(() => localStorage.removeItem('desk2d_hidden_ribbon_tabs_v1'));
        return 'Parametric hidden → the card says the tab is hidden and how to show it';
      });

      await ctx.recordStep('F1 Help', 'Preview on, search »ai chat« in the browser edition', 'No AI Chat offered where it does not exist', async () => {
        await ctx.ensurePreviewFeaturesEnabled(page);
        await openHelp();
        await search('ai chat');
        for (const cmd of ['AICHAT', 'AICONNECT', 'AISCRIPT']) {
          assert(await help.locator(`.help-fn-row[data-cmd="${cmd}"]`).count() === 0, `${cmd} must not be offered in the browser edition`);
        }
        assert(await card.getAttribute('data-cmd') !== 'AICHAT', 'AI Chat must not be the answer');
        await page.keyboard.press('Escape');
        return 'browser edition: no AI Chat / Connect AI Agent / AI script in Help';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
