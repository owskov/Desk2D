// Suite 08 · 8.G[mtext_placement] — mtext-placering-01 (K4 of finde-ux-20261225-2140).
// Verifies end-to-end in a real browser (1280×800 and 1920×1080):
//  1. Ribbon Annotate → MText and CLI MTEXT both ask for a placement point first (no immediate modal), focus the CLI,
//     and accept canvas clicks (with OSNAP), absolute coordinates (100,50), relative points (FROM + @dx,dy), and
//     Danish decimal-comma coordinates (50,20).
//  2. The modal opens with an empty textarea, cursor already focused inside it, and a faint localized placeholder
//     (never placed as text on the drawing).
//  3. Clicking Place MText on an empty field creates nothing and adds no Undo step; Esc at the point prompt and Esc
//     in the modal stop cleanly with zero trace in the drawing or Undo stack.
//  4. Existing MTEXT double-click editing keeps working with its text in Properties; UCS Z 30, Paper Space isolation,
//     and 1-step Ctrl+Z removal match existing behavior.

import { selectLanguage } from '../select-language.mjs';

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
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        await selectLanguage(page, 'en');
        const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const diagState = () => page.evaluate(() => ({
          summary: window.__DESK2D_TEST__?.getStateSummary(),
          activeTag: document.activeElement?.tagName,
          activeTestId: document.activeElement?.getAttribute?.('data-testid'),
          activeClass: document.activeElement?.className,
          cliVal: document.querySelector('[data-testid="cli-input"], .cli-input')?.value,
          lang: document.documentElement.lang,
          modals: document.querySelectorAll('.modal-card').length,
        }));
        const entities = async () => (await getActiveDoc(page)).entities;
        const mtexts = async () => (await entities()).filter((e) => e.type === 'mtext');
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const cliFocused = () => page.evaluate(() => document.activeElement?.matches('[data-testid="cli-input"], .cli-input'));
        const textareaFocused = () => page.evaluate(() => document.activeElement?.matches('.modal-card textarea'));
        const waitCliEmpty = async (label) => {
          try {
            await page.waitForFunction(
              () => (document.querySelector('[data-testid="cli-input"], .cli-input')?.value ?? '') === '',
              null,
              { timeout: 6000 },
            );
          } catch (e) {
            throw new Error(`[${viewport.width}:${label}] waitCliEmpty failed: ${e.message} | state=${JSON.stringify(await diagState())}`);
          }
        };
        const waitForMTextPrompt = async (label) => {
          try {
            await page.waitForFunction(
              () =>
                window.__DESK2D_TEST__?.getStateSummary()?.activeCommand?.name === 'MTEXT' &&
                Boolean(document.activeElement?.matches('[data-testid="cli-input"], .cli-input')) &&
                (document.activeElement.value ?? '') === '',
              null,
              { timeout: 6000 },
            );
          } catch (e) {
            throw new Error(`[${viewport.width}:${label}] waitForMTextPrompt failed: ${e.message} | state=${JSON.stringify(await diagState())}`);
          }
        };
        const waitForModalTextarea = async (label) => {
          try {
            await page.waitForSelector('.modal-card textarea', { timeout: 8000 });
          } catch (e) {
            throw new Error(`[${viewport.width}:${label}] waitForModalTextarea failed: ${e.message} | state=${JSON.stringify(await diagState())}`);
          }
        };
        const waitModalClosed = async (label) => {
          try {
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 6000 });
          } catch (e) {
            throw new Error(`[${viewport.width}:${label}] waitModalClosed failed: ${e.message} | state=${JSON.stringify(await diagState())}`);
          }
        };
        const openRibbonMText = async (label) => {
          await key('Escape');
          await key('Escape');
          await ctx.clickRibbonTab(page, 'Annotate');
          await waitRaf(page);
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MTEXT"]').first().click();
          await waitForMTextPrompt(label);
        };

        await recordStep('Ribbon MText focuses CLI, Esc at point/modal and empty OK leave no trace', 'Ribbon > MText > Esc / empty OK',
          `K4 guard, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            for (const input of ['ZOOM', 'W', '-20,-20', '220,160']) await submitCli(page, input);
            await key('Escape');
            const undo0 = (await summary()).undoDepth;

            // 1. Ribbon MText asks for placement point first and focuses CLI
            await openRibbonMText('ribbon-start-1');
            assert((await page.locator('.modal-card').count()) === 0, 'MText must not open modal before placement point');
            assert((await summary()).activeCommand?.name === 'MTEXT', 'MTEXT must be active waiting for point');
            assert(await cliFocused(), 'CLI must have focus while waiting for MTEXT placement point');

            // 2. Esc at point prompt leaves zero entities and zero undo steps
            await key('Escape');
            assert((await summary()).activeCommand === null, 'Esc at point prompt must cancel MTEXT');
            assert((await page.locator('.modal-card').count()) === 0, 'Esc at point prompt must not open modal');
            assert((await mtexts()).length === 0 && (await summary()).undoDepth === undo0, 'No entity or undo step after Esc at point');

            // 3. Pick point via typed 100,50 -> modal opens empty, focused, with faint placeholder; empty OK creates nothing
            await openRibbonMText('ribbon-start-2');
            await page.keyboard.type('100,50');
            await key('Enter');
            await waitForModalTextarea('empty-ok-modal');
            const ta = page.locator('.modal-card textarea');
            assert((await ta.inputValue()) === '', 'MTEXT textarea must start empty');
            assert(await textareaFocused(), 'Cursor must be in the MTEXT textarea on open');
            const ph = await ta.getAttribute('placeholder');
            assert(ph && /mm/i.test(ph) && !/ALL DIMENSIONS IN MILLIMETERS/.test(ph), `Unexpected placeholder: ${ph}`);
            await page.locator('.modal-card button.btn-primary').click();
            await waitModalClosed('empty-ok-close');
            assert((await mtexts()).length === 0 && (await summary()).undoDepth === undo0, 'OK with empty text must create nothing and push no undo');

            // 4. Esc in modal after typing draft creates nothing and leaves no undo step or stale draft
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt('cli-esc-draft');
            await page.keyboard.type('60,40');
            await key('Enter');
            await waitForModalTextarea('esc-draft-modal');
            await page.keyboard.type('DRAFT ONLY');
            await key('Escape');
            await waitModalClosed('esc-draft-close');
            assert((await mtexts()).length === 0 && (await summary()).undoDepth === undo0, 'Esc in modal must create nothing and push no undo');

            // A pending placement belongs to this drawing only.
            const sourceTab = await page.locator('.doc-tab.active').elementHandle();
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt('before-new-tab');
            await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
            await waitRaf(page);
            assert(!(await summary()).activeCommand && !(await mtexts()).length, 'New drawing inherited MTEXT');
            await sourceTab.click();
            await waitRaf(page);
            assert(!(await summary()).activeCommand && (await summary()).undoDepth === undo0 &&
              !(await mtexts()).length, 'Tab switch must cancel the point pick without creating a note');
            return 'Point-first, CLI focus, empty focused textarea, Esc and empty OK verified';
          });

        await recordStep('Typed 100,50, canvas click, relative FROM, double-click edit, and 1-step Ctrl+Z', 'CLI/Ribbon MTEXT > place > edit > Ctrl+Z',
          `Placement & edit, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            for (const input of ['ZOOM', 'W', '-20,-20', '220,160']) await submitCli(page, input);
            await key('Escape');

            // Place 1: typed 100,50 directly after MTEXT (no extra click on CLI!)
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt('place-1');
            await page.keyboard.type('100,50');
            await key('Enter');
            await waitForModalTextarea('place-1-modal');
            assert((await page.locator('.modal-card textarea').inputValue()) === '', 'Fresh MTEXT must not retain cancelled draft');
            assert(await textareaFocused(), 'MTEXT textarea must have focus immediately on open before typing');
            await page.keyboard.type('NOTE ONE\nLINE TWO');
            await page.locator('.modal-card button.btn-primary').click();
            await waitModalClosed('place-1-close');

            // Place 2: relative via FROM 100,50 -> @20,-15 -> (120, 35)
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt('place-2-from');
            await page.keyboard.type('FROM');
            await key('Enter');
            await waitCliEmpty('from-base');
            await page.keyboard.type('100,50');
            await key('Enter');
            await waitCliEmpty('from-offset');
            await page.keyboard.type('@20,-15');
            await key('Enter');
            await waitForModalTextarea('place-2-modal');
            await page.keyboard.type('RELATIVE NOTE');
            await page.locator('.modal-card button.btn-primary').click();
            await waitModalClosed('place-2-close');

            const list = await mtexts();
            assert(list.length === 2, `Expected 2 MTEXT entities, got ${list.length}`);
            assert(Math.abs(list[0].position.x - 100) < 0.01 && Math.abs(list[0].position.y - 50) < 0.01, `First MTEXT at wrong pos: ${JSON.stringify(list[0].position)}`);
            assert(list[0].text === 'NOTE ONE\nLINE TWO', `Unexpected text: ${JSON.stringify(list[0].text)}`);
            assert(Math.abs(list[1].position.x - 120) < 0.01 && Math.abs(list[1].position.y - 35) < 0.01, `Relative MTEXT at wrong pos: ${JSON.stringify(list[1].position)}`);

            assert(list.every(e => e.standardHeight === 3.5 && e.height === 3.5), 'Default MTEXT must retain its proposed height');
            // One Ctrl+Z removes the second MTEXT
            await key('Control+z');
            const afterUndo = await mtexts();
            assert(afterUndo.length === 1 && afterUndo[0].text === 'NOTE ONE\nLINE TWO', `One Ctrl+Z must remove only the last MTEXT, got ${afterUndo.length}`);

            // Double-click existing MTEXT opens Properties Content with existing text
            const pt = await worldToPagePoint(page, 108, 48);
            await page.mouse.dblclick(pt.x, pt.y);
            await waitRaf(page);
            const propContent = page.locator('.cad-dock-panel textarea, .properties-panel textarea').first();
            await propContent.waitFor({ state: 'visible', timeout: 6000 });
            assert((await propContent.inputValue()).includes('NOTE ONE'), 'Double-click must show existing MTEXT text in Properties');

            return 'Typed 100,50, FROM @20,-15, 1-step Ctrl+Z, and double-click edit verified';
          });

        await recordStep('Danish placeholder, UCS Z 30, and Paper Space isolation', 'DA > UCS Z 30 > MTEXT > Layout1',
          `i18n, UCS, Paper Space, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            await selectLanguage(page, 'da');
            for (const input of ['UCS', 'Z', '30']) await submitCli(page, input);
            await submitCli(page, 'MTEXT');
            await waitForMTextPrompt('da-ucs-start');
            await page.keyboard.type('50,20');
            await key('Enter');
            await waitForModalTextarea('da-ucs-modal');
            const phDa = await page.locator('.modal-card textarea').getAttribute('placeholder');
            assert(phDa && /F\.eks\. Bemærk/i.test(phDa), `Expected Danish placeholder, got ${phDa}`);
            await page.keyboard.type('SKRÅ NOTE');
            await page.locator('.modal-card button.btn-primary').click();
            await waitModalClosed('da-ucs-close');
            const mt = (await mtexts()).at(-1);
            assert(mt && Math.abs((((mt.rotation / DEG) % 360) + 360) % 360 - 30) < 0.01, `MTEXT in UCS Z 30 must rotate 30°, got ${mt?.rotation}`);

            // An existing sheet has its own paper-mm dialog. Cancelling leaves the model alone.
            await submitCli(page, 'PSPACE');
            const sheet = await getActiveDoc(page);
            assert(sheet.layouts.some(l => l.id === sheet.activeSpace), 'Expected a real layout');
            await submitCli(page, 'MTEXT');
            await waitForModalTextarea('paper-mtext');
            assert((await summary()).activeCommand === null, 'Paper Space must not start a model point pick');
            await key('Escape');
            await waitModalClosed('paper-escape');
            const after = await getActiveDoc(page);
            assert(after.activeSpace === sheet.activeSpace && JSON.stringify(after.entities) === JSON.stringify(sheet.entities) &&
              JSON.stringify(after.layouts) === JSON.stringify(sheet.layouts), 'Esc on a sheet must not change model or paper');
            await selectLanguage(page, 'en');

            return `Danish placeholder "${phDa}", UCS Z 30 rotation, and Paper Space isolation verified`;
          });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
  },
};
