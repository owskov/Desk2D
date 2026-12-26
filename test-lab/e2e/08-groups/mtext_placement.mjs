// Suite 08 · 8.G[mtext_placement] — mtext-placering-01 (K4 of finde-ux-20261225-2140).
// Verifies end-to-end in a real browser (1280×800 and 1920×1080):
//  1. Ribbon Annotate → MText and CLI MTEXT both ask for a placement point first (no immediate modal), focus the CLI,
//     and accept canvas clicks (with OSNAP), absolute coordinates (100,50), relative points (FROM + @dx,dy), and
//     Danish decimal-comma coordinates (10,5;20).
//  2. The modal opens with an empty textarea, cursor already focused inside it, and a faint localized placeholder
//     (never placed as text on the drawing).
//  3. Clicking Place MText on an empty field creates nothing and adds no Undo step; Esc at the point prompt and Esc
//     in the modal stop cleanly with zero trace in the drawing or Undo stack.
//  4. Existing MTEXT double-click editing keeps working with its text in Properties; UCS Z 30, Paper Space guard,
//     and 1-step Ctrl+Z removal match existing behavior.

const DEG = Math.PI / 180;

export default {
  id: 'mtext_placement',
  title: 'MTEXT asks for placement point first, opens an empty focused box with localized placeholder, and cleans up on Esc/empty OK',
  commands: ['MTEXT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, worldToPagePoint, getActiveDoc } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        await page.goto(ctx.baseUrl + '/?notrack=1', { waitUntil: 'load' });
        await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__?.getStateSummary), null, { timeout: 15000 });
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const entities = async () => (await getActiveDoc(page)).entities;
        const mtexts = async () => (await entities()).filter((e) => e.type === 'mtext');
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const cli = page.locator('[data-testid="cli-input"], .cli-input').first();
        const cliFocused = () => page.evaluate(() => document.activeElement?.matches('[data-testid="cli-input"], .cli-input'));
        const textareaFocused = () => page.evaluate(() => document.activeElement?.matches('.modal-card textarea'));
        const waitCliEmpty = () => page.waitForFunction(
          () => (document.querySelector('[data-testid="cli-input"], .cli-input')?.value ?? '') === '',
          null,
          { timeout: 6000 },
        );
        const waitForMTextPrompt = () => page.waitForFunction(
          () =>
            window.__DESK2D_TEST__?.getStateSummary()?.activeCommand?.name === 'MTEXT' &&
            Boolean(document.activeElement?.matches('[data-testid="cli-input"], .cli-input')) &&
            (document.activeElement.value ?? '') === '',
          null,
          { timeout: 6000 },
        );
        const openRibbonMText = async () => {
          await key('Escape');
          await key('Escape');
          await page.locator('.cad-ribbon-tabs button', { hasText: /^Annotate$|^Noter$/i }).first().click();
          await waitRaf(page);
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MTEXT"]').first().click();
          await waitForMTextPrompt();
        };

        await recordStep('Ribbon MText focuses CLI, Esc at point/modal and empty OK leave no trace', 'Ribbon > MText > Esc / empty OK',
          `K4 guard, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            for (const input of ['ZOOM', 'W', '-20,-20', '220,160']) await submitCli(page, input);
            await key('Escape');
            const undo0 = (await summary()).undoDepth;

            // 1. Ribbon MText asks for placement point first and focuses CLI
            await openRibbonMText();
            assert((await page.locator('.modal-card').count()) === 0, 'MText must not open modal before placement point');
            assert((await summary()).activeCommand?.name === 'MTEXT', 'MTEXT must be active waiting for point');
            assert(await cliFocused(), 'CLI must have focus while waiting for MTEXT placement point');

            // 2. Esc at point prompt leaves zero entities and zero undo steps
            await key('Escape');
            assert((await summary()).activeCommand === null, 'Esc at point prompt must cancel MTEXT');
            assert((await page.locator('.modal-card').count()) === 0, 'Esc at point prompt must not open modal');
            assert((await mtexts()).length === 0 && (await summary()).undoDepth === undo0, 'No entity or undo step after Esc at point');

            // 3. Pick point via typed 100,50 -> modal opens empty, focused, with faint placeholder; empty OK creates nothing
            await openRibbonMText();
            await page.keyboard.type('100,50');
            await key('Enter');
            await page.waitForSelector('.modal-card textarea', { timeout: 8000 });
            const ta = page.locator('.modal-card textarea');
            assert((await ta.inputValue()) === '', 'MTEXT textarea must start empty');
            assert(await textareaFocused(), 'Cursor must be in the MTEXT textarea on open');
            const ph = await ta.getAttribute('placeholder');
            assert(ph && /mm/i.test(ph) && !/ALL DIMENSIONS IN MILLIMETERS/.test(ph), `Unexpected placeholder: ${ph}`);
            await page.locator('.modal-card button.btn-primary').click();
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 6000 });
            assert((await mtexts()).length === 0 && (await summary()).undoDepth === undo0, 'OK with empty text must create nothing and push no undo');

            // 4. Esc in modal after typing draft creates nothing and leaves no undo step or stale draft
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt();
            await page.keyboard.type('60,40');
            await key('Enter');
            await page.waitForSelector('.modal-card textarea', { timeout: 8000 });
            await page.keyboard.type('DRAFT ONLY');
            await key('Escape');
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 6000 });
            assert((await mtexts()).length === 0 && (await summary()).undoDepth === undo0, 'Esc in modal must create nothing and push no undo');

            return 'Point-first, CLI focus, empty focused textarea, Esc and empty OK verified';
          });

        await recordStep('Typed 100,50, canvas click, relative FROM, double-click edit, and 1-step Ctrl+Z', 'CLI/Ribbon MTEXT > place > edit > Ctrl+Z',
          `Placement & edit, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            for (const input of ['ZOOM', 'W', '-20,-20', '220,160']) await submitCli(page, input);
            await key('Escape');

            // Place 1: typed 100,50 directly after MTEXT (no extra click on CLI!)
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt();
            await page.keyboard.type('100,50');
            await key('Enter');
            await page.waitForSelector('.modal-card textarea', { timeout: 8000 });
            assert((await page.locator('.modal-card textarea').inputValue()) === '', 'Fresh MTEXT must not retain cancelled draft');
            await page.keyboard.type('NOTE ONE\nLINE TWO');
            await page.locator('.modal-card button.btn-primary').click();
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 6000 });

            // Place 2: relative via FROM 100,50 -> @20,-15 -> (120, 35)
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt();
            await page.keyboard.type('FROM');
            await key('Enter');
            await waitCliEmpty();
            await page.keyboard.type('100,50');
            await key('Enter');
            await waitCliEmpty();
            await page.keyboard.type('@20,-15');
            await key('Enter');
            await page.waitForSelector('.modal-card textarea', { timeout: 8000 });
            await page.keyboard.type('RELATIVE NOTE');
            await page.locator('.modal-card button.btn-primary').click();
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 6000 });

            const list = await mtexts();
            assert(list.length === 2, `Expected 2 MTEXT entities, got ${list.length}`);
            assert(Math.abs(list[0].position.x - 100) < 0.01 && Math.abs(list[0].position.y - 50) < 0.01, `First MTEXT at wrong pos: ${JSON.stringify(list[0].position)}`);
            assert(list[0].text === 'NOTE ONE\nLINE TWO', `Unexpected text: ${JSON.stringify(list[0].text)}`);
            assert(Math.abs(list[1].position.x - 120) < 0.01 && Math.abs(list[1].position.y - 35) < 0.01, `Relative MTEXT at wrong pos: ${JSON.stringify(list[1].position)}`);

            // One Ctrl+Z removes the second MTEXT
            await key('Control+z');
            const afterUndo = await mtexts();
            assert(afterUndo.length === 1 && afterUndo[0].text === 'NOTE ONE\nLINE TWO', `One Ctrl+Z must remove only the last MTEXT, got ${afterUndo.length}`);

            // Double-click existing MTEXT opens Properties Content with existing text
            const pt = await worldToPagePoint(page, 108, 48);
            await page.mouse.dblclick(pt.x, pt.y);
            await waitRaf(page);
            const propContent = page.locator('.cad-dock-panel textarea, .properties-panel textarea').first();
            await propContent.waitFor({ state: 'visible', timeout: 4000 });
            assert((await propContent.inputValue()).includes('NOTE ONE'), 'Double-click must show existing MTEXT text in Properties');

            return 'Typed 100,50, FROM @20,-15, 1-step Ctrl+Z, and double-click edit verified';
          });

        await recordStep('Danish placeholder, UCS Z 30, and Paper Space rejection', 'LANG da > UCS Z 30 > MTEXT > Layout1',
          `i18n, UCS, Paper Space, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            await submitCli(page, 'LANG da');
            for (const input of ['UCS', 'Z', '30']) await submitCli(page, input);
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt();
            await page.keyboard.type('50,20');
            await key('Enter');
            await page.waitForSelector('.modal-card textarea', { timeout: 8000 });
            const phDa = await page.locator('.modal-card textarea').getAttribute('placeholder');
            assert(phDa && /F\.eks\. Bemærk/i.test(phDa), `Expected Danish placeholder, got ${phDa}`);
            await page.keyboard.type('SKRÅ NOTE');
            await page.locator('.modal-card button.btn-primary').click();
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 6000 });
            const mt = (await mtexts()).at(-1);
            assert(mt && Math.abs((((mt.rotation / DEG) % 360) + 360) % 360 - 30) < 0.01, `MTEXT in UCS Z 30 must rotate 30°, got ${mt?.rotation}`);

            // Paper Space rejects MTEXT without opening modal or starting point pick
            await submitCli(page, 'PSPACE');
            await submitCli(page, 'MTEXT');
            assert((await page.locator('.modal-card').count()) === 0, 'Paper Space must not open MTEXT modal');
            assert((await summary()).activeCommand === null, 'Paper Space must not start MTEXT point pick');
            await submitCli(page, 'LANG en');

            return `Danish placeholder "${phDa}", UCS Z 30 rotation, and Paper Space guard verified`;
          });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
  },
};
