// A number typed in the field at the cursor gives what the same number gives on the command line:
// a factor in SCALE, degrees in ROTATE (also Copy), a width in MLINE/SLOT, turns in SPIRAL, a radius in POLYGON.
// Point steps keep distance + Tab + angle, and dragging without typing works as before.
export default {
  id: 'cursor_values',
  title: 'Numbers typed at the cursor mean what the command asks for (factor, angle, width, count, length)',
  commands: ['SCALE', 'ROTATE', 'MLINE', 'SLOT', 'SPIRAL', 'POLYGON', 'RECTANG', 'CIRCLE', 'LINE', 'MOVE'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const point = async (x, y, click = true) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        if (click) { await page.mouse.click(pos.x, pos.y); await waitRaf(page); }
      };
      const tool = async (name) => {
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="' + name + '"]').first();
        if (await btn.isVisible().catch(() => false)) await btn.click();
        else await submitCli(page, name);
        await waitRaf(page);
      };
      const entities = async () => (await getActiveDoc(page)).entities;
      const command = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand);
      const hud = page.getByTestId('dyn-input-hud');
      const typeAtCursor = async (text) => {
        await page.keyboard.type(text);
        await waitRaf(page);
        assert(await hud.locator('input:focus').count() === 1, 'Typing ' + text + ' did not go to the field at the cursor');
      };
      const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
      const lineEnd = async (i = 0) => (await entities())[i].p2;
      try {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['LINE', '0,0', '100,0', '', 'ZOOM', 'W', '-250,-250', '250,250']) await submitCli(page, c);
        // 0,6 and 12,5 at the cursor are decimal numbers here: this user has chosen "Decimal mark (12,5)" for Comma on
        // the command line (#252). Without a choice Desk2D asks once, and with "Separates x and y" 12,5 is a point.
        await page.evaluate(() => {
          localStorage.setItem('desk2d_command_comma_v1', 'decimal');
          window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: 'decimal' }));
        });
        await waitRaf(page);
        assert((await getActiveDoc(page)).settings.dynInput, 'DYN must be on by default');
        assert((await entities()).length === 1, 'Expected the 100-unit start line');

        // Home > Scale, verb-first, as in the report: pick the line, Enter, base point, type the factor at the cursor.
        await ctx.recordStep('Scale', 'Home > Scale at ' + viewport.width, 'Typed factor at the cursor = command line', async () => {
          for (const [typed, factor] of [['2', 2], ['0,6', 0.6], ['0.6', 0.6], ['1.5', 1.5]]) {
            await key('Escape');
            await tool('SCALE');
            await point(50, 0);
            await key('Enter');
            await point(0, 0);
            await point(150, 0, false);
            await typeAtCursor(typed);
            await key('Enter');
            const end = await lineEnd();
            assert(close(end.x, 100 * factor) && close(end.y, 0), 'Typed ' + typed + ' scaled to ' + JSON.stringify(end));
            assert(!(await command()), 'SCALE did not finish');
            await key('Control+z');
            assert(close((await lineEnd()).x, 100), 'One undo should restore the line');
          }
          // The command line gives the same.
          await key('Escape');
          await tool('SCALE');
          await point(50, 0);
          await key('Enter');
          await point(0, 0);
          await submitCli(page, '2');
          assert(close((await lineEnd()).x, 200), 'Command line 2 did not scale by 2');
          await key('Control+z');
          return '2, 0,6, 0.6 and 1.5 typed at the cursor scale by exactly that factor, like the command line';
        });

        await ctx.recordStep('Scale', 'Drag without typing at ' + viewport.width, 'Factor shown = factor applied', async () => {
          await key('Escape');
          await tool('SCALE');
          await point(50, 0);
          await key('Enter');
          await point(0, 0);
          await point(150, 0, false);
          const fields = hud.locator('input');
          assert(await fields.count() === 1, 'SCALE shows a distance and an angle field');
          assert(await fields.first().getAttribute('aria-label') === 'Dynamic Scale Factor', 'Field is not labelled as a scale factor');
          // The pointer lands on whole pixels, so compare with the factor the click really applies.
          const near150 = Number(await fields.first().inputValue());
          assert(Math.abs(near150 - 1.5) < 0.02, 'Live readout is not the drag factor (distance / 100): ' + near150);
          assert(!(await hud.innerText()).includes('°') && !(await hud.innerText()).includes('∠'), 'SCALE field shows an angle');
          await point(0, 250, false);
          const shown = Number(await hud.locator('input').first().inputValue());
          assert(Math.abs(shown - 2.5) < 0.02, 'Readout should follow the drag: ' + shown);
          await point(0, 250);
          const applied = (await lineEnd()).x / 100;
          assert(Math.abs(applied - shown) < 0.0005, 'Drag click applied ' + applied + ' but the field showed ' + shown);
          await key('Control+z');
          // A typed factor wins over the pointer, also when the user clicks instead of pressing Enter.
          await key('Escape');
          await tool('SCALE');
          await point(50, 0);
          await key('Enter');
          await point(0, 0);
          await point(0, 250, false);
          await typeAtCursor('2');
          await point(0, 250);
          assert(close((await lineEnd()).x, 200), 'Click after typing 2 should scale by 2, got ' + JSON.stringify(await lineEnd()));
          await key('Control+z');
          return 'Dragging about 250 units shows about 2.500 and the click applies the shown factor, as before; typed 2 + click scales by 2';
        });

        // After a choice on the command line the keyboard stays there, so the value is typed on the command line.
        // The field at the cursor must still show the right kind of value meanwhile.
        const chip = async (label) => {
          await page.locator('.cli-opt-chip', { hasText: new RegExp('^' + label + '$') }).first().click();
          await waitRaf(page);
        };
        const cliType = async (text) => {
          await page.keyboard.type(text);
          await waitRaf(page);
          assert(await page.getByTestId('cli-input').evaluate((el) => el === document.activeElement), 'Keyboard should stay on the command line');
          await key('Enter');
        };
        const fieldIs = async (label, suffix) => {
          const fields = hud.locator('input');
          assert(await fields.count() === 1 && await fields.first().getAttribute('aria-label') === label,
            'Expected one ' + label + ' field, got ' + await fields.count() + ' ' + await fields.first().getAttribute('aria-label'));
          const t = await hud.innerText();
          assert(!t.includes('∠') && (suffix ? t.includes(suffix) : !t.includes('°')), label + ' field shows a unit or angle that does not apply: ' + t);
        };
        await ctx.recordStep('Scale', 'Copy and Reference chips at ' + viewport.width, 'Factor field, values on the command line', async () => {
          await key('Escape');
          await tool('SCALE');
          await point(50, 0);
          await key('Enter');
          await point(0, 0);
          await chip('Copy');
          await point(80, 40, false);
          await fieldIs('Dynamic Scale Factor', '×');
          await cliType('3');
          let ents = await entities();
          assert(ents.length === 2 && close(ents[0].p2.x, 100) && close(ents[1].p2.x, 300), 'SCALE Copy 3: ' + JSON.stringify(ents.map((e) => e.p2)));
          await key('Control+z');
          await key('Escape');
          await tool('SCALE');
          await point(50, 0);
          await key('Enter');
          await point(0, 0);
          await chip('Reference');
          await cliType('100');
          await point(30, 70, false);
          assert(await hud.locator('input').first().getAttribute('aria-label') === 'Dynamic Distance', 'Reference length is a distance');
          await cliType('25');
          ents = await entities();
          assert(ents.length === 1 && close(ents[0].p2.x, 25), 'SCALE Reference 100 -> 25: ' + JSON.stringify(ents[0].p2));
          await key('Control+z');
          return 'Copy shows one factor field and adds a 3x copy; Reference 100 to 25 scales by 0.25';
        });

        await ctx.recordStep('Rotate', 'Copy at ' + viewport.width, 'Typed degrees in the angle editor at the cursor', async () => {
          await key('Escape');
          await tool('ROTATE');
          await point(50, 0);
          await key('Enter');
          await point(0, 0);
          await chip('Copy');
          await point(60, 21, false);
          const editor = hud.locator('input').last();
          await editor.click({ timeout: 3000 });
          await waitRaf(page);
          assert(await editor.evaluate((el) => el === document.activeElement) && await hud.locator('input').count() === 1,
            'ROTATE Copy should offer the clickable degree editor');
          await page.keyboard.type('30');
          await key('Enter');
          const ents = await entities();
          const r = 30 * Math.PI / 180;
          assert(ents.length === 2 && close(ents[0].p2.x, 100) &&
            close(ents[1].p2.x, 100 * Math.cos(r)) && close(ents[1].p2.y, 100 * Math.sin(r)), 'ROTATE Copy 30: ' + JSON.stringify(ents.map((e) => e.p2)));
          await key('Control+z');
          return 'ROTATE Copy 30 in the degree editor adds a copy turned 30 degrees, not the pointer angle';
        });

        await ctx.recordStep('Width and count', 'MLINE, SLOT, SPIRAL and RECTANG Rotation at ' + viewport.width, 'Right field, right value', async () => {
          for (const [cmd, opt, label, suffix, value, expect] of [
            ['MLINE', 'W', 'Dynamic Width', '', '5', 'W=5'],
            ['SLOT', 'W', 'Dynamic Width', '', '8', 'width 8'],
            ['SPIRAL', 'T', 'Dynamic Count', '', '2,5', '2.5 turns'],
            ['RECTANG', 'R', 'Dynamic Angle', '°', '30', 'Rot=30'],
          ]) {
            await key('Escape');
            await tool(cmd);
            await point(0, -100);
            await submitCli(page, opt);
            await point(40, -60, false);
            await fieldIs(label, suffix);
            await submitCli(page, value.replace(',', '.'));
            assert((await command())?.prompt.includes(expect), cmd + ' ' + opt + ' ' + value + ' not set: ' + (await command())?.prompt);
            await key('Escape');
            await key('Escape');
          }
          assert((await entities()).length === 1, 'Width, count and angle entries must not draw');
          return 'MLINE W, SLOT W, SPIRAL T and RECTANG R show one field of the right kind; values set, nothing drawn';
        });

        await ctx.recordStep('Lengths', 'POLYGON and CIRCLE at ' + viewport.width, 'Same result as the command line', async () => {
          const polygon = async (viaCursor) => {
            await key('Escape');
            await submitCli(page, 'POLYGON');
            await submitCli(page, '6');
            await point(0, -150);
            await point(25, -120, false);
            if (viaCursor) { await typeAtCursor('20'); await key('Enter'); } else await submitCli(page, '20');
            const p = (await entities()).at(-1);
            await key('Control+z');
            return p.vertices.map((v) => [Number(v.x.toFixed(6)), Number(v.y.toFixed(6))]);
          };
          const a = await polygon(true);
          const b = await polygon(false);
          assert(JSON.stringify(a) === JSON.stringify(b), 'POLYGON radius 20 differs: ' + JSON.stringify([a, b]));
          await key('Escape');
          await tool('CIRCLE');
          await point(0, 0);
          await point(40, 40, false);
          await typeAtCursor('12,5');
          await key('Enter');
          await key('Escape');
          assert(close((await entities()).at(-1).radius, 12.5), 'CIRCLE 12,5');
          await key('Control+z');
          return 'POLYGON radius 20 at the cursor = command line; CIRCLE 12,5';
        });

        await ctx.recordStep('Points', 'LINE and MOVE at ' + viewport.width, 'Distance, Tab, angle, comma unchanged', async () => {
          await key('Escape');
          await tool('LINE');
          await point(0, 0);
          await point(40, 40, false);
          await typeAtCursor('12,5');
          await key('Tab');
          assert(await hud.locator('input').last().evaluate((el) => el === document.activeElement), 'Tab did not move to the angle');
          await page.keyboard.type('90');
          await key('Enter');
          await key('Escape');
          let e = (await entities()).at(-1);
          assert(close(e.p2.x, 0) && close(e.p2.y, 12.5), 'LINE 12,5 Tab 90: ' + JSON.stringify(e.p2));
          await key('Control+z');
          await key('Escape');
          await point(50, 0);
          await tool('MOVE');
          await point(0, 0);
          await point(0, 80, false);
          await typeAtCursor('25');
          await key('Enter');
          e = (await entities())[0];
          // Exactly 25 along the pointer; the pointer itself sits on a whole pixel.
          assert(close(Math.hypot(e.p1.x, e.p1.y), 25) && e.p1.y > 24.9 && close(e.p2.x - e.p1.x, 100), 'MOVE 25 up: ' + JSON.stringify(e));
          await key('Control+z');
          return 'LINE 12,5 Tab 90 and MOVE 25 along the pointer work as before';
        });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
