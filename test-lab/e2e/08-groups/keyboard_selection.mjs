// tastatur-valg-01: a keyboard user can recall every earlier command with Up/Down (the half-typed text comes back
// at the bottom), and Up never touches the cursor fields of dynamic input. L, P, ALL and x,y work at one-object picks,
// Settings has PERSISTSEL, GRANULARUNDO and PDSIZE, and draw order is on the Ribbon and the right-click menu.
export default {
  id: 'keyboard_selection',
  title: 'Keyboard: Up/Down walk the command history; L, P, ALL and x,y at one-object picks; PERSISTSEL, GRANULARUNDO and PDSIZE in Settings; draw order on the Ribbon and right-click menu',
  commands: ['LINE', 'CIRCLE', 'RECTANG', 'FILLET', 'OFFSET', 'PERSISTSEL', 'GRANULARUNDO', 'PDSIZE', 'HATCH', 'TEXT', 'DRAWORDER'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, startBlankViaRibbon, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const cli = page.getByTestId('cli-input');
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    try {
      await startBlankViaRibbon(page);

      await recordStep('Up/Down walk the whole command history', 'Command line > LINE, CIRCLE, RECTANG > type draft > Up x4 > Down x4',
        'Up reaches RECTANG, CIRCLE, LINE in turn; Down returns to the draft', async () => {
          for (const input of ['LINE', '0,0', '50,0', '', 'CIRCLE', '100,0', '10', 'RECTANG', '200,0', '250,50']) await submitCli(page, input);
          assert(!(await summary()).activeCommand, 'Commands must be finished before recalling');
          await cli.click();
          await page.keyboard.type('qqz');
          await waitRaf(page);
          const seen = [];
          for (let i = 0; i < 4; i++) { await key('ArrowUp'); seen.push(await cli.inputValue()); }
          assert(JSON.stringify(seen) === JSON.stringify(['RECTANG', 'CIRCLE', 'LINE', 'LINE']),
            `Up must walk RECTANG, CIRCLE, LINE and stop at the oldest: ${JSON.stringify(seen)}`);
          const back = [];
          for (let i = 0; i < 3; i++) { await key('ArrowDown'); back.push(await cli.inputValue()); }
          assert(JSON.stringify(back) === JSON.stringify(['CIRCLE', 'RECTANG', 'qqz']),
            `Down must come back to the draft: ${JSON.stringify(back)}`);
          await key('ArrowDown');
          assert((await cli.inputValue()) === 'qqz', `Down at the bottom keeps the draft, got "${await cli.inputValue()}"`);
          // A recalled older command runs with Enter.
          await key('ArrowUp'); await key('ArrowUp');
          assert((await cli.inputValue()) === 'CIRCLE', `Second Up must be CIRCLE, got "${await cli.inputValue()}"`);
          await key('Enter');
          assert((await summary()).activeCommand?.name === 'CIRCLE', 'Enter on the recalled CIRCLE must start CIRCLE');
          await key('Escape'); await key('Escape');
          return `Up: ${seen.join(' → ')}; Down: ${back.join(' → ')}; Enter ran CIRCLE`;
        });

      await recordStep('Up on a half-typed name goes to the history; Escape closes the list first',
        'Command line > REGEN, ZOOM E > type CIR (suggestion list opens) > Up x2 > Down x2 > Down > Escape x2',
        'Up shows ZOOM then REGEN with the list hidden; Down brings CIR and the list back; Down moves in the list; Escape keeps CIR, then clears', async () => {
          for (const input of ['REGEN', 'ZOOM', 'E']) await submitCli(page, input);
          const list = page.locator('.cli-autocomplete');
          await cli.click();
          await page.keyboard.type('CIR');
          await list.waitFor({ state: 'visible', timeout: 3000 });
          const seen = [];
          for (let i = 0; i < 2; i++) { await key('ArrowUp'); seen.push(await cli.inputValue()); }
          assert(JSON.stringify(seen) === JSON.stringify(['ZOOM', 'REGEN']), `Up on CIR must walk ZOOM, REGEN: ${JSON.stringify(seen)}`);
          assert(!(await list.isVisible()), 'The suggestion list must hide while an earlier command is shown');
          const back = [];
          for (let i = 0; i < 2; i++) { await key('ArrowDown'); back.push(await cli.inputValue()); }
          assert(JSON.stringify(back) === JSON.stringify(['ZOOM', 'CIR']), `Down must come back to CIR: ${JSON.stringify(back)}`);
          await list.waitFor({ state: 'visible', timeout: 3000 });
          await key('ArrowDown');
          assert((await list.locator('.cli-auto-item.active').count()) === 1, 'Down on CIR must move into the suggestion list');
          await key('ArrowUp');
          assert((await list.locator('.cli-auto-item.active').count()) === 1 && (await cli.inputValue()) === 'CIR', 'Up inside the list stays in the list');
          await key('Escape');
          assert((await cli.inputValue()) === 'CIR' && !(await list.isVisible()), `First Escape closes the list and keeps CIR, got "${await cli.inputValue()}"`);
          await key('Escape');
          assert((await cli.inputValue()) === '', `Second Escape clears the line, got "${await cli.inputValue()}"`);
          return `Up on CIR: ${seen.join(' → ')}; Down: ${back.join(' → ')}; list keys and two-step Escape OK`;
        });

      await recordStep('Up in dynamic input stays in the field', 'LINE > click start > type 40 in the cursor field > Up',
        'The cursor field keeps 40 and the command line stays empty', async () => {
          await submitCli(page, 'ZOOM'); await submitCli(page, 'W'); await submitCli(page, '-50,-50'); await submitCli(page, '300,200');
          await submitCli(page, 'LINE');
          const a = await worldToPagePoint(page, 20, 20);
          await page.mouse.move(a.x, a.y); await waitRaf(page);
          await page.mouse.click(a.x, a.y); await waitRaf(page);
          const b = await worldToPagePoint(page, 80, 30);
          await page.mouse.move(b.x, b.y); await waitRaf(page);
          const hud = page.getByTestId('dyn-input-hud');
          await hud.waitFor({ state: 'visible', timeout: 4000 });
          await page.locator('body').evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
          await page.keyboard.type('40');
          await waitRaf(page);
          const field = hud.locator('input:focus');
          assert((await field.count()) === 1, 'Typing must go to a focused dynamic input field');
          const before = await field.inputValue();
          await key('ArrowUp');
          const after = await hud.locator('input').first().inputValue();
          assert(before === '40' && after === '40', `Dynamic field must keep 40 after Up (before "${before}", after "${after}")`);
          assert((await cli.inputValue()) === '', `Up in a dynamic field must not recall history into the command line: "${await cli.inputValue()}"`);
          await key('Escape'); await key('Escape');
          return 'Dynamic input kept 40; command line stayed empty';
        });

      await recordStep('L / P / ALL / x,y at one-object picks', 'Command line only: LINE ×2 > FILLET L + x,y > OFFSET P > TRIM ALL then L',
        'FILLET rounds the corner (L never starts LINE), OFFSET takes the previous object, ALL is explained, locked layer is named', async () => {
          await startBlankViaRibbon(page);
          const lastLog = () => page.locator('[data-testid="cli-history"] .cli-log-line').last().innerText();
          const doc = () => ctx.getActiveDoc(page);
          for (const input of ['ZOOM', 'W', '-20,-20', '160,120']) await submitCli(page, input);
          for (const input of ['LINE', '0,0', '100,0', '', 'LINE', '0,0', '0,80', '']) await submitCli(page, input);
          await submitCli(page, 'FILLET');
          await submitCli(page, 'R'); await submitCli(page, '10');
          await submitCli(page, 'L');
          let s = await summary();
          assert(s.activeCommand?.name === 'FILLET', `L in FILLET must pick, not start ${s.activeCommand?.name}`);
          assert(/last object/i.test(await lastLog()) || /0,40/.test(await lastLog()), `History must say what L took: "${await lastLog()}"`);
          await submitCli(page, '60,0');
          await waitRaf(page);
          let ents = (await doc()).entities;
          assert(ents.some((e) => e.type === 'arc' && Math.abs(e.radius - 10) < 1e-6), `FILLET L + 60,0 must round the corner: ${JSON.stringify(ents.map((e) => e.type))}`);
          await key('Escape'); await key('Escape');

          // OFFSET: select the bottom line with the mouse first (the previous selection), then type P.
          const bottom = ents.find((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-6 && Math.abs(e.p2.y) < 1e-6);
          assert(bottom, 'bottom line missing');
          const mid = await worldToPagePoint(page, 70, 0);
          await page.mouse.click(mid.x, mid.y); await waitRaf(page);
          assert((await summary()).selectionIds.length === 1, 'one line selected');
          await key('Escape');
          await submitCli(page, 'OFFSET');
          await submitCli(page, '5');
          await submitCli(page, 'ALL');
          const allLine = await lastLog();
          assert(/ALL/.test(allLine) && /one|ét|eine|uno|un |jedn/i.test(allLine), `OFFSET ALL must explain the step needs one object: "${allLine}"`);
          await submitCli(page, 'P');
          s = await summary();
          assert(s.activeCommand?.name === 'OFFSET' && s.activeCommand?.step === 1, `OFFSET P must pick the previous object and ask for the side: ${JSON.stringify(s.activeCommand)}`);
          await submitCli(page, '50,-20');
          await waitRaf(page);
          ents = (await doc()).entities;
          assert(ents.some((e) => e.type === 'line' && Math.abs(e.p1.y + 5) < 1e-6 && Math.abs(e.p2.y + 5) < 1e-6), 'OFFSET P must create the copy 5 below');
          await key('Escape'); await key('Escape');

          // OFFSET with a typed point on the object (the comma separates x and y).
          await submitCli(page, 'OFFSET');
          await submitCli(page, '5');
          await submitCli(page, '0,50');
          await waitRaf(page);
          const ask = page.getByTestId('comma-choice-dialog');
          if (await ask.isVisible().catch(() => false)) {
            await page.getByTestId('comma-choice-separator').click();
            await waitRaf(page);
          }
          s = await summary();
          assert(s.activeCommand?.name === 'OFFSET' && s.activeCommand?.step === 1, `OFFSET 0,50 must pick the line there: ${JSON.stringify(s.activeCommand)} / "${await lastLog()}"`);
          await key('Escape'); await key('Escape');
          return `FILLET L rounded the corner; OFFSET ALL explained ("${allLine}"); P and 0,50 picked the line`;
        });

      await recordStep('Settings: keep selection, undo, point size', 'Ribbon ⚙ Settings > tick/untick > Save; GRANULARUNDO and PDSIZE on the command line',
        'Each choice has a one-sentence explanation, is saved, and the commands answer ON/OFF', async () => {
          const lastLog = () => page.locator('[data-testid="cli-history"] .cli-log-line').last().innerText();
          const openSettings = async () => {
            await page.locator('[data-testid="ribbon-settings"]').click();
            await page.waitForSelector('[data-testid="settings-persistsel"]', { timeout: 4000 });
          };
          await openSettings();
          for (const id of ['settings-persistsel', 'settings-granularundo', 'settings-pdsize']) {
            const hint = (await page.getByTestId(`${id}-hint`).innerText()).trim();
            assert(hint.length > 20 && /\.$/.test(hint), `${id} needs a one-sentence explanation, got "${hint}"`);
          }
          const persist = page.getByTestId('settings-persistsel');
          const granular = page.getByTestId('settings-granularundo');
          assert(!(await persist.isChecked()) && (await granular.isChecked()), 'Defaults: keep selection off, granular undo on');
          await persist.check();
          await granular.uncheck();
          await page.getByTestId('settings-pdsize').fill('3');
          await page.locator('.modal-footer .btn-primary').click();
          await waitRaf(page);
          let s = (await ctx.getActiveDoc(page)).settings;
          assert(s.persistentSelection === true && s.granularUndo === false && s.pdsize === 3,
            `Saved settings wrong: ${JSON.stringify({ p: s.persistentSelection, g: s.granularUndo, d: s.pdsize })}`);
          await submitCli(page, 'GRANULARUNDO');
          const on = await lastLog();
          assert(/\bON\b/.test(on) && !/\bOFF\b/.test(on), `GRANULARUNDO must say it is now ON: "${on}"`);
          await submitCli(page, 'GRANULARUNDO');
          const off = await lastLog();
          assert(/\bOFF\b/.test(off) && !/\bON\b/.test(off), `GRANULARUNDO must say it is now OFF: "${off}"`);
          await submitCli(page, 'PDSIZE');
          await submitCli(page, '-2');
          s = (await ctx.getActiveDoc(page)).settings;
          assert(s.pdsize === -2, `PDSIZE -2 must set the point size, got ${s.pdsize}`);
          await openSettings();
          assert((await page.getByTestId('settings-pdsize').inputValue()) === '-2', 'Settings must show the PDSIZE typed on the command line');
          assert(!(await page.getByTestId('settings-granularundo').isChecked()), 'Settings must show GRANULARUNDO OFF');
          await page.locator('.modal-footer .btn-secondary').click();
          return `Saved; GRANULARUNDO said "${on}" / "${off}"; PDSIZE -2 shown in Settings`;
        });

      await recordStep('Draw order from the Ribbon and the right-click menu', 'Home › Modify › Draw Order with nothing selected > click text > Enter > Back; select hatch > right-click > Send to Back / Bring Above Objects… > click text > Enter; Ctrl+Z',
        'The Ribbon button selects first, the right-click menu has Front, Back, Above and Under, and each change is one undo step', async () => {
          await startBlankViaRibbon(page);
          const doc = () => ctx.getActiveDoc(page);
          const at = async (x, y, opts) => { const p = await worldToPagePoint(page, x, y); await page.mouse.click(p.x, p.y, opts); await waitRaf(page); };
          for (const input of ['ZOOM', 'W', '-20,-20', '160,100']) await submitCli(page, input);
          for (const input of ['RECTANG', '0,0', '120,70']) await submitCli(page, input);
          await submitCli(page, 'HATCH');
          await at(8, 8);
          await key('Enter'); await key('Escape');
          for (const input of ['TEXT', '30,30', '10', '0', 'ROOM']) await submitCli(page, input);
          await key('Enter'); await key('Escape'); await key('Escape');
          const order = async () => {
            const ents = (await doc()).entities;
            return { hatch: ents.findIndex((e) => e.type === 'hatch'), text: ents.findIndex((e) => e.type === 'text' || e.type === 'mtext'), ents };
          };
          let o = await order();
          assert(o.hatch >= 0 && o.text >= 0, `Need a hatch and a text: ${JSON.stringify(o.ents.map((e) => e.type))}`);
          assert(o.text > o.hatch, 'A new hatch goes behind the text');

          // Verb-first from the Ribbon: nothing selected, so the button asks for objects first.
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DRAWORDER"]').click();
          await waitRaf(page);
          let s = await summary();
          assert(s.activeCommand?.name === 'DRAWORDER' && s.activeCommand?.mode === 'SELECT', `Draw Order must ask for objects first: ${JSON.stringify(s.activeCommand)}`);
          await at(36, 34);
          await key('Enter');
          const ph = await cli.getAttribute('placeholder');
          assert(!ph || !/coordinate/i.test(ph), `The Front/Back choice must not ask for a coordinate, placeholder "${ph}"`);
          await page.locator('.cli-opt-chip', { hasText: /^Back$/ }).first().click();
          await waitRaf(page);
          o = await order();
          assert(o.text < o.hatch, `Back must put the text behind the hatch (text ${o.text}, hatch ${o.hatch})`);

          // Right-click menu on the selected hatch: Send to Back brings the text in front again.
          await key('Escape');
          await at(8, 60);
          s = await summary();
          assert(s.selectionIds.length === 1 && s.selectionIds[0] === o.ents[o.hatch].id, `Click in the fill must select the hatch: ${JSON.stringify(s.selectionIds)}`);
          await at(8, 60, { button: 'right' });
          for (const id of ['front', 'back', 'above', 'under']) {
            assert(await page.getByTestId(`ctx-draworder-${id}`).isEnabled(), `Right-click menu needs ${id}`);
          }
          await page.getByTestId('ctx-draworder-back').click();
          await waitRaf(page);
          o = await order();
          assert(o.hatch < o.text, `Send to Back must put the hatch behind the text (hatch ${o.hatch}, text ${o.text})`);

          // Above: the hatch goes just on top of the text, then one Ctrl+Z puts it back.
          await at(8, 60);
          await at(8, 60, { button: 'right' });
          await page.getByTestId('ctx-draworder-above').click();
          await waitRaf(page);
          s = await summary();
          assert(s.activeCommand?.name === 'DRAWORDER' && s.activeCommand?.mode === 'ABOVE', `Above must ask for the objects to compare with: ${JSON.stringify(s.activeCommand)}`);
          await at(36, 34);
          await key('Enter');
          o = await order();
          assert(o.hatch > o.text, `Above must put the hatch over the text (hatch ${o.hatch}, text ${o.text})`);
          await key('Escape');
          await page.keyboard.press('Control+z'); await waitRaf(page);
          o = await order();
          assert(o.hatch < o.text, 'One Ctrl+Z must undo Above');
          return 'Ribbon Draw Order selected first; right-click Back and Above worked; Ctrl+Z undid Above';
        });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
