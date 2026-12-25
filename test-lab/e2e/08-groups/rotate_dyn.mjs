// In ordinary ROTATE a number is a relative angle, never a polar length.
export default {
  id: 'rotate_dyn',
  title: 'Direct ROTATE degrees with dynamic input and distance controls',
  commands: ['ROTATE', 'LINE', 'CIRCLE'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const key = async k => { await page.keyboard.press(k); await waitRaf(page); };
      const point = async (x, y, click = true) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        if (click) { await page.mouse.click(pos.x, pos.y); await waitRaf(page); }
      };
      const tool = async name => {
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="' + name + '"]').first().click();
        await waitRaf(page);
      };
      const entities = async () => (await getActiveDoc(page)).entities;
      try {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['LINE', '0,0', '100,0', '', 'ZOOM', 'W', '-120,-120', '120,120']) await submitCli(page, c);
        await waitRaf(page);
        // -12,5 at the cursor is -12.5 degrees here: this user has chosen "Decimal mark (12,5)" for Comma on the command
        // line (#252), so the angle field and the command line read it the same way.
        await page.evaluate(() => {
          localStorage.setItem('desk2d_command_comma_v1', 'decimal');
          window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: 'decimal' }));
        });
        const initial = (await entities())[0];
        assert(initial?.p2.x === 100 && (await getActiveDoc(page)).settings.dynInput, 'Expected 100-unit line and DYN on');
        for (const first of ['object', 'tool']) {
          await ctx.recordStep('Rotate', first + ' first at ' + viewport.width, 'Command line and on-canvas angle agree', async () => {
            const cli = page.getByTestId('cli-input');
            const hud = page.getByTestId('dyn-input-hud').locator('input').last();
            await key('Escape');
            await point(30, 0);
            await tool('ROTATE');
            await point(0, 0);
            const view = await page.getByTestId('cad-viewport').boundingBox();
            await page.mouse.move(view.x + view.width / 2, view.y + 55);
            await waitRaf(page);
            assert(await page.locator('.drafting-prompt .cmd-prompt').evaluate(el => getComputedStyle(el).opacity === '1'),
              'Rotation instructions disappeared as the cursor approached');
            await hud.click({ timeout: 3000 });
            await waitRaf(page);
            assert(await hud.evaluate(el => el === document.activeElement), 'Angle click did not focus the editor');
            assert(JSON.stringify((await entities())[0]) === JSON.stringify(initial), 'Angle focus rotated a line');
            await key('Escape');
            for (const confirm of ['click', 'Enter', 'Escape']) {
              await key('Escape');
              if (first === 'tool') await tool('ROTATE');
              await point(30, 0);
              if (first === 'tool') await key('Enter');
              else await tool('ROTATE');
              await point(0, 0);
              await cli.focus();
              await point(40, 63, false);
              const live = Number(await hud.inputValue());
              assert(live > 55 && live < 60, 'Expected a different pointer angle, got ' + live);
              await page.keyboard.type('15');
              await waitRaf(page);
              assert(await cli.inputValue() === '15' && Number(await hud.inputValue()) === 15,
                'Typed 15 in command line, but DYN showed ' + await hud.inputValue());
              const rad = 15 * Math.PI / 180;
              const a = await worldToPagePoint(page, 65 * Math.cos(rad), 65 * Math.sin(rad));
              const b = await worldToPagePoint(page, 99 * Math.cos(rad), 99 * Math.sin(rad));
              const ink = await page.locator('canvas.cad-canvas-overlay').evaluate((canvas, {a, b}) => {
                const rect = canvas.getBoundingClientRect();
                const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                let count = 0;
                for (let i = 0; i < 80; i++) {
                  const x = Math.round((a.x + (b.x - a.x) * i / 80 - rect.left) * canvas.width / rect.width);
                  const y = Math.round((a.y + (b.y - a.y) * i / 80 - rect.top) * canvas.height / rect.height);
                  for (let dy = -2; dy <= 2; dy++) {
                    const j = ((y + dy) * canvas.width + x) * 4;
                    if (data[j] < 85 && data[j+1] > 170 && data[j+2] > 215 && data[j+3] > 35) { count++; break; }
                  }
                }
                return count;
              }, {a,b});
              assert(ink > 16 && (await entities())[0].p2.x === 100, 'Missing 15 degree preview or premature edit');
              await key('Backspace');
              await key('Backspace');
              assert(Number(await hud.inputValue()) === live, 'Deleting CLI angle must restore live angle');
              await page.keyboard.type('15');
              await point(50, 50, false);
              assert(Number(await hud.inputValue()) === 15, 'Polar tracking replaced typed angle');
              if (confirm === 'click') await point(50, 50);
              else await key(confirm);
              const end = (await entities())[0].p2;
              const turn = confirm === 'Escape' ? 0 : rad;
              assert(Math.hypot(end.x - 100 * Math.cos(turn), end.y - 100 * Math.sin(turn)) < 1e-7 &&
                !(await cli.inputValue()), 'Unexpected rotation or leftover input on ' + confirm);
              if (confirm !== 'Escape') await key('Control+z');
              assert((await entities())[0].p2.x === 100, 'One undo should restore start geometry');
            }
            return 'Typed angle, live preview, erase, click, Enter and Escape';
          });
          await ctx.recordStep('Rotate', first + ' first at ' + viewport.width, 'Degrees and one undo', async () => {
            for (const input of ['30', '45', '-23', '0', '12.5', '-12,5', 'click', 'erase', 'Escape']) {
              await key('Escape');
              if (first === 'tool') await tool('ROTATE');
              await point(30, 0);
              if (first === 'tool') await key('Enter');
              else await tool('ROTATE');
              await point(0, 0);
              if (['30', '-23', 'click', 'erase'].includes(input)) await point(50, 50, false);
              else if (input !== '12.5') await point(60, 21, false);
              if (input === '-12,5') await key('Tab');
              await page.keyboard.type(['Escape', 'click', 'erase'].includes(input) ? '30' : input);
              assert(await page.getByTestId('dyn-input-hud').locator('input:focus').count(), 'Expected focused DYN input');
              if (input === 'erase') {
                const angle = page.getByTestId('dyn-input-hud').locator('input').last();
                const locked = await angle.boundingBox();
                await key('Backspace');
                await key('Backspace');
                assert(Number(await angle.inputValue()) === 45, 'Deleting the last digit should restore the live angle');
                await point(0, 60, false);
                const live = await angle.boundingBox();
                assert(Number(await angle.inputValue()) === 90 && Math.abs(live.x - locked.x) > 20,
                  'Angle and position should follow the pointer after erasing');
              }
              if (input === 'click' || input === 'erase') await point(50, 50);
              else await key(input === 'Escape' ? 'Escape' : 'Enter');
              const line = (await entities())[0];
              const degrees = { Escape: 0, click: 30, erase: 45 }[input] ?? Number(input.replace(',', '.'));
              const rad = degrees * Math.PI / 180;
              assert(Math.hypot(line.p1.x, line.p1.y) < 1e-7 &&
                Math.hypot(line.p2.x - 100 * Math.cos(rad), line.p2.y - 100 * Math.sin(rad)) < 1e-7,
                first + ' first: wrong endpoints for ' + input + ' at ' + viewport.width + ': ' + JSON.stringify(line.p2));
              if (input !== 'Escape') await key('Control+z');
              assert((await entities())[0]?.p2.x === 100 && (await entities())[0]?.p2.y === 0, 'Start geometry not restored');
            }
            return 'Direct, stationary, polar, Tab, negative, decimal and Esc';
          });
        }
        await ctx.recordStep('Distances', 'Line and Circle', 'DYN units at ' + viewport.width, async () => {
          for (const name of ['LINE', 'CIRCLE']) {
            await key('Escape');
            await tool(name);
            await point(0, 0);
            await point(40, 40, false);
            await page.keyboard.type('25');
            await key('Enter');
            await key('Escape');
            const e = (await entities())[1];
            const length = name === 'LINE' ? Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) : e.radius;
            assert(Math.abs(length - 25) < 1e-7, name + ' should keep dynamic distance');
            await key('Control+z');
          }
          return 'Typed length and radius preserved';
        });
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
