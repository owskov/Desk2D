/**
 * Keys after a mouse click in a panel (lagpanel-fokus-01). A click on a panel button leaves the browser focus on that
 * button. The next keys must still reach the command line: LINE + Enter starts LINE and does not click the button
 * again, and typed x,y while a symbol waits to be placed places it. A keyboard user who tabs to the same button keeps
 * Enter and Space on it. While placing a symbol or an INSERT block, R rotates and F flips as long as no coordinate has
 * been started, also with the command line focused. A rejected entry says why, and the Done count matches the copies.
 */
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

export default {
  id: 'panel_key_focus',
  title: 'Keys after a panel click go to the command line (layers, properties, symbol library, INSERT), keyboard keeps buttons',
  commands: ['LAYER', 'TOOLPALETTES', 'INSERT'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, getActiveDoc } = ctx;
    const summary = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const activeName = async (page) => (await summary(page)).activeCommand?.name ?? null;
    const logsSince = async (page, n) => ((await summary(page)).lastLogs || []).slice(-n).join('\n');
    const focused = (page) =>
      page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return 'body';
        return el.getAttribute('data-testid') || el.getAttribute('title') || el.getAttribute('aria-label') || el.tagName;
      });
    const layer0 = async (page) => (await getActiveDoc(page)).layers.find((l) => l.name === '0');
    const inserts = async (page) => (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
    const escAll = async (page) => {
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
      }
    };

    // PANEL_KEY_FOCUS_PART=A or B runs one half (to see each fail on its own without the fix).
    const part = process.env.PANEL_KEY_FOCUS_PART || "AB";

    // ---- A. Layer panel -------------------------------------------------------------------------------------------
    if (part.includes("A")) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
      try {
        await ctx.startBlankViaRibbon(page);
        const layers = page.getByTestId('layer-manager');
        if (!(await layers.isVisible())) {
          await clickRibbonTab(page, 'View');
          await clickRibbonTool(page, /^Layers$/i);
          await layers.waitFor({ state: 'visible', timeout: 4000 });
        }
        const card0 = layers.locator('.layer-card').filter({ has: page.locator('.layer-name', { hasText: /^0$/ }) }).first();
        const sun = card0.locator('.layer-toggles button').first();

        await recordStep('Layers', 'Layer panel > ☀ (mouse) > type LINE + Enter', 'Keys go to the command line', async () => {
          await page.getByTestId('cli-input').click();
          await sun.click();
          await waitRaf(page);
          assert((await layer0(page)).visible === false, 'The ☀ click must turn layer 0 off');
          await page.keyboard.type('LINE');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const name = await activeName(page);
          assert(name === 'LINE', `LINE + Enter after a click on ☀ must start LINE, got ${name} (focus ${await focused(page)})`);
          assert((await layer0(page)).visible === false, 'Enter after LINE must not click ☀ again (layer 0 turned back on)');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await activeName(page)) === null, 'Esc must end LINE');
          return 'LINE started, layer 0 stayed off';
        });

        await recordStep('Layers', 'Layer panel > lock / freeze (mouse) > type text', 'Letters and Space reach the command line', async () => {
          // Turn the layer on again with the mouse, then lock it: Space must repeat the last command, not unlock.
          await sun.click();
          await waitRaf(page);
          assert((await layer0(page)).visible === true, 'Second ☀ click must turn layer 0 on');
          const lock = card0.locator('.layer-toggles button').nth(2);
          await lock.click();
          await waitRaf(page);
          const lockedBefore = (await layer0(page)).locked;
          await page.keyboard.press(' ');
          await waitRaf(page);
          assert((await activeName(page)) === 'LINE', `Space after a click on the lock must repeat LINE, got ${await activeName(page)}`);
          assert((await layer0(page)).locked === lockedBefore, 'Space after a mouse click must not click the lock again');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await lock.click();
          await waitRaf(page);
          await page.keyboard.type('CIRCLE');
          await waitRaf(page);
          const cli = await page.getByTestId('cli-input').inputValue();
          assert(cli.toUpperCase() === 'CIRCLE', `Typing after a click on the lock must fill the command line, got "${cli}"`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Space repeated LINE, letters filled the command line';
        });

        await recordStep('Layers', 'Layer panel > Tab to ☀ > Enter / Space', 'Keyboard users keep the button', async () => {
          await escAll(page);
          const before = (await layer0(page)).visible;
          await page.getByTestId('layer-add-input').click();
          let reached = false;
          for (let i = 0; i < 40 && !reached; i++) {
            await page.keyboard.press('Tab');
            reached = await sun.evaluate((el) => el === document.activeElement);
          }
          assert(reached, 'Tab must reach the ☀ button of layer 0');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await layer0(page)).visible === !before, 'Enter on a ☀ reached with Tab must toggle the layer');
          assert(await sun.evaluate((el) => el === document.activeElement), 'Focus must stay on ☀ after Enter');
          await page.keyboard.press(' ');
          await waitRaf(page);
          assert((await layer0(page)).visible === before, 'Space on a ☀ reached with Tab must toggle the layer back');
          assert(await sun.evaluate((el) => el === document.activeElement), 'Focus must stay on ☀ after Space');
          assert((await activeName(page)) === null, 'Enter/Space on a keyboard-focused ☀ must not start a command');
          // Typing a command name on that button goes to the command line (the user moves on by typing).
          await page.keyboard.type('LINE');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'LINE', `LINE typed on a keyboard-focused ☀ must start LINE, got ${await activeName(page)}`);
          assert((await layer0(page)).visible === before, 'The Enter after LINE must not press ☀ again');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Enter and Space toggled the layer, focus stayed; LINE typed there started LINE';
        });

        await recordStep('Properties', 'Properties panel > button (mouse) > type LINE + Enter', 'Same rule in the Properties panel', async () => {
          await escAll(page);
          const props = page.locator('.cad-dock-panel.props-dock');
          if (!(await props.isVisible())) {
            await clickRibbonTab(page, 'View');
            await clickRibbonTool(page, /^Properties$/i);
            await props.waitFor({ state: 'visible', timeout: 4000 });
          }
          const btn = props.locator('button:visible:not([disabled])').first();
          assert((await btn.count()) === 1, 'The Properties panel must show a button');
          await btn.click();
          await waitRaf(page);
          // A button that opens a dialog or menu keeps its own focus there; only test plain panel buttons.
          const modal = await page.locator('.modal-card, [role="menu"]').count();
          if (modal === 0) {
            await page.keyboard.type('LINE');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            assert((await activeName(page)) === 'LINE', `LINE + Enter after a click in Properties must start LINE, got ${await activeName(page)}`);
          }
          await escAll(page);
          return modal === 0 ? 'LINE started after a Properties button click' : 'First Properties button opened its own dialog (kept focus)';
        });

        await recordStep('Layers', 'Layer panel > linetype dropdown (mouse, arrow) > type CIRCLE', 'Letters leave a dropdown chosen with the mouse', async () => {
          await escAll(page);
          const sel = card0.locator('.layer-card-meta select').first();
          await sel.click();
          await page.keyboard.press('Escape'); // close the open list like a user who changed their mind
          await waitRaf(page);
          if (!(await sel.evaluate((el) => el === document.activeElement))) await sel.click();
          await page.keyboard.press('ArrowDown');
          await waitRaf(page);
          const chosen = (await layer0(page)).linetype;
          await page.keyboard.type('CIRCLE');
          await waitRaf(page);
          assert((await layer0(page)).linetype === chosen, `Typing CIRCLE must not change the linetype (was ${chosen}, now ${(await layer0(page)).linetype})`);
          const cli = await page.getByTestId('cli-input').inputValue();
          assert(cli.toUpperCase() === 'CIRCLE', `Typing after a dropdown chosen with the mouse must fill the command line, got "${cli}"`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return `Arrow kept on the dropdown (${chosen}); CIRCLE went to the command line`;
        });

        await recordStep('Ribbon', 'Home > Current Layer dropdown (mouse) > type CIRCLE + Enter', 'Letters leave the Ribbon layer dropdown chosen with the mouse', async () => {
          await escAll(page);
          await clickRibbonTab(page, 'Home');
          const sel = page.locator('.cad-header select.layer-dropdown').first();
          await sel.click();
          await page.keyboard.press('Escape'); // close the open list, as after choosing a layer
          await waitRaf(page);
          if (!(await sel.evaluate((el) => el === document.activeElement))) await sel.click();
          const layerBefore = await sel.inputValue();
          await page.keyboard.type('CIRCLE');
          await waitRaf(page);
          const cli = await page.getByTestId('cli-input').inputValue();
          assert(cli.toUpperCase() === 'CIRCLE', `Typing after the Ribbon layer dropdown must fill the command line, got "${cli}" (focus ${await focused(page)})`);
          assert((await sel.inputValue()) === layerBefore, 'Typing must not change the current layer');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'CIRCLE', `CIRCLE + Enter after the Ribbon layer dropdown must start CIRCLE, got ${await activeName(page)}`);
          await escAll(page);
          return 'CIRCLE started after a mouse choice in Current Layer';
        });

        await recordStep('Status bar', 'Status bar > GRID (mouse) > type LINE + Enter', 'Status bar buttons hand keys to the command line', async () => {
          await escAll(page);
          const grid = page.locator('[data-testid="statusbar"] .st-btn', { hasText: /^GRID/ }).first();
          const on = () => grid.evaluate((el) => el.classList.contains('on'));
          const before = await on();
          await grid.click();
          await waitRaf(page);
          assert((await on()) !== before, 'GRID click must toggle the grid');
          await page.keyboard.type('LINE');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'LINE', `LINE + Enter after a GRID click must start LINE, got ${await activeName(page)}`);
          assert((await on()) !== before, 'The Enter after LINE must not toggle GRID back');
          await escAll(page);
          await grid.click();
          await waitRaf(page);
          return 'LINE started, GRID stayed as clicked';
        });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }

    // ---- B. Symbol library and INSERT -----------------------------------------------------------------------------
    if (part.includes("B")) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
      try {
        await ctx.startBlankViaRibbon(page);
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Symbol Library$/i);
        await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
        await page.locator('[data-testid="symbol-search-input"]').fill('');
        if ((await page.locator('[data-testid^="symbol-place-"]').count()) === 0) await page.locator('[data-testid="symbol-cat-All"]').click();
        const tile = page.locator('[data-testid^="symbol-place-"]').first();

        await recordStep('Symbols', 'Symbol tile (mouse) > type 0,0 / 100,50 / @15,0 + Enter', 'Typed points place copies at once', async () => {
          await tile.click();
          await waitRaf(page);
          assert((await activeName(page)) === 'PLACEBLOCK', 'A click on a symbol must start placing it');
          for (const xy of ['0,0', '100,50', '@15,0']) {
            await page.keyboard.type(xy);
            await page.keyboard.press('Enter');
            await waitRaf(page);
          }
          const ins = await inserts(page);
          assert(ins.length === 3, `Three typed points must place 3 copies, got ${ins.length} (focus ${await focused(page)})`);
          const pos = ins.map((e) => e.position);
          assert(near(pos[0].x, 0) && near(pos[0].y, 0), `First copy at 0,0, got ${JSON.stringify(pos[0])}`);
          assert(near(pos[1].x, 100) && near(pos[1].y, 50), `Second copy at 100,50, got ${JSON.stringify(pos[1])}`);
          assert(near(pos[2].x, 115) && near(pos[2].y, 50), `@15,0 must be relative to the last copy (115,50), got ${JSON.stringify(pos[2])}`);
          assert((await activeName(page)) === 'PLACEBLOCK', 'Placement must continue after typed points');
          return '3 copies at 0,0, 100,50 and 115,50';
        });

        await recordStep('Symbols', 'While placing > R, F (command line focused) > 200,0', 'R rotates and F flips before a coordinate', async () => {
          // Like the tester: click into the command line first. R and F still act at once while it is empty.
          await page.getByTestId('cli-input').click();
          // R, then F + Enter (the option habit), then the position at once: no pause.
          await page.keyboard.press('r');
          await page.keyboard.press('f');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'PLACEBLOCK', 'Enter right after F must confirm it, not end the placement');
          const cli = await page.getByTestId('cli-input').inputValue();
          assert(cli === '', `R and F must not become text in an empty command line, got "${cli}"`);
          await page.keyboard.type('200,0');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const ins = await inserts(page);
          const last = ins[ins.length - 1];
          assert(ins.length === 4 && near(last.position.x, 200) && near(last.position.y, 0), `Fourth copy at 200,0, got ${ins.length} / ${JSON.stringify(last?.position)}`);
          assert(near(last.rotation, Math.PI / 2, 1e-6), `R must rotate the next copy 90°, got ${last.rotation}`);
          assert(last.scaleX < 0, `F must flip the next copy, scaleX ${last.scaleX}`);
          return 'Fourth copy rotated 90° and flipped';
        });

        await recordStep('Symbols', 'While placing > type 50 + Enter', 'A rejected entry says why and keeps placing', async () => {
          const before = (await summary(page)).lastLogs?.length ?? 0;
          await page.keyboard.type('50');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'PLACEBLOCK', `50 must not end the placement, active ${await activeName(page)}`);
          assert((await inserts(page)).length === 4, '50 must not place a copy');
          const logs = ((await summary(page)).lastLogs || []).slice(Math.max(0, before - 2)).join('\n');
          assert(/"50" is not a point/.test(logs) && /@dx,dy/.test(logs), `The rejection must name the entry and the @ form, got:\n${logs}`);
          return '50 rejected with a reason';
        });

        await recordStep('Symbols', 'While placing > Enter', 'Done count matches the copies', async () => {
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === null, 'Empty Enter must end the placement');
          const logs = await logsSince(page, 4);
          const n = (await inserts(page)).length;
          const m = /(?:Done \((\d+) placed\)|Finished placing (\d+))/.exec(logs);
          assert(m && Number(m[1] ?? m[2]) === n, `Done message must count ${n} copies, got:\n${logs}`);
          return `Done with ${n} copies`;
        });

        await recordStep('Symbols', 'Symbol tile > Esc order', 'Esc ends placement first, then the palette', async () => {
          await tile.click();
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await activeName(page)) === null, 'First Esc must end the placement');
          assert(await page.getByTestId('symbol-palette').isVisible(), 'First Esc must keep the palette open');
          return 'Esc ended placement and kept the palette';
        });

        await recordStep('Symbols', 'Symbol tile (mouse) > R > Enter', 'Enter after R on a clicked symbol ends placing', async () => {
          await tile.click();
          await waitRaf(page);
          assert((await activeName(page)) === 'PLACEBLOCK', 'A click on a symbol must start placing it');
          await page.keyboard.press('r');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === null, `Enter after R on a clicked symbol must end the placement, active ${await activeName(page)}`);
          const f = await focused(page);
          assert(!/^BODY/i.test(f), `Focus must not drop to the page body, got ${f}`);
          const logs = await logsSince(page, 1);
          assert(/^PLACEBLOCK: (Done|Cancelled|Finished)/.test(logs), `Ending must say so on the command line, got: ${logs}`);
          return `Placement ended (${logs}); focus ${f}`;
        });

        await recordStep('Symbols', 'Search field > Tab to a symbol > Enter', 'Keyboard users still start a symbol with Enter', async () => {
          await page.locator('[data-testid="symbol-search-input"]').click();
          let reached = false;
          for (let i = 0; i < 40 && !reached; i++) {
            await page.keyboard.press('Tab');
            reached = await tile.evaluate((el) => el === document.activeElement);
          }
          assert(reached, 'Tab must reach the first symbol tile');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'PLACEBLOCK', 'Enter on a symbol reached with Tab must start placing it');
          assert(await tile.evaluate((el) => el === document.activeElement), 'Focus must stay on the symbol after Enter');
          const start = (await inserts(page)).length;
          await page.keyboard.type('300,300');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const ins = await inserts(page);
          assert(ins.length === start + 1 && near(ins[ins.length - 1].position.x, 300) && near(ins[ins.length - 1].position.y, 300),
            `A position typed after Enter on a symbol must place a copy at 300,300, got ${ins.length - start} new`);
          assert((await activeName(page)) === 'PLACEBLOCK', 'Placement must go on after the typed position');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await activeName(page)) === null, 'Esc must end the placement started from the keyboard');
          // Enter on the pressed tile ends placing, as the prompt says (Esc/Enter done).
          await page.locator('[data-testid="symbol-search-input"]').click();
          reached = false;
          for (let i = 0; i < 40 && !reached; i++) {
            await page.keyboard.press('Tab');
            reached = await tile.evaluate((el) => el === document.activeElement);
          }
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === 'PLACEBLOCK', 'Enter on a tile must start placing it');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert((await activeName(page)) === null, `Enter again on the pressed tile must end placing, got ${await activeName(page)}`);
          return 'Enter started the symbol, typed 300,300 placed a copy, Esc ended it; Enter on the pressed tile ends placing';
        });

        await recordStep('INSERT', 'Insert Block > Place on Canvas > type 30,30 / R / @10,0', 'Typed points and R in INSERT', async () => {
          await escAll(page);
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Insert Block$/i);
          await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEBLOCK', null, { timeout: 3000 });
          const start = (await inserts(page)).length;
          await page.keyboard.type('30,30');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await page.keyboard.press('r');
          await page.keyboard.type('ANGLE');
          await waitRaf(page);
          assert(await page.getByTestId('cli-input').inputValue() === 'ANGLE', 'The previous R leaked into ANGLE');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert(/rotation angle.*<90>/i.test((await summary(page)).activeCommand?.prompt), 'ANGLE must keep the turn');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await page.keyboard.type('@10,0');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const ins = (await inserts(page)).slice(start);
          assert(ins.length === 2, `INSERT: two typed points must place 2 copies, got ${ins.length}`);
          assert(near(ins[0].position.x, 30) && near(ins[0].position.y, 30), `INSERT first copy at 30,30, got ${JSON.stringify(ins[0].position)}`);
          assert(near(ins[1].position.x, 40) && near(ins[1].position.y, 30), `INSERT @10,0 at 40,30, got ${JSON.stringify(ins[1].position)}`);
          assert(near(ins[1].rotation, ins[0].rotation + Math.PI / 2, 1e-6), 'INSERT: R must rotate the next copy 90°');
          await page.keyboard.type('FOO');
          await waitRaf(page);
          assert(await page.getByTestId('cli-input').inputValue() === 'FOO', 'Show the full rejected draft');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const rejected = await logsSince(page, 5);
          assert(/Flipped/.test(rejected) && /"FOO" is not a point/.test(rejected), `Missing flip or rejection: ${rejected}`);
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const logs = await logsSince(page, 4);
          assert(/(?:Done \(2 placed\)|Finished placing 2 )/.test(logs), `INSERT Done message must count 2 copies, got:\n${logs}`);
          return 'INSERT placed 2 copies, R rotated, count 2';
        });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
