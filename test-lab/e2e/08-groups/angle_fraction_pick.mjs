// Suite 08 · 8.G[angle_fraction_pick] — vinkel-broek-og-valg-01. The same angle text gives the same angle everywhere:
// angles are degrees, so 45-1/2 is 45 minus 1/2 = 44.5 in an inch drawing too, in ROTATE and in @10<45-1/2, and the
// history says to type 45+1/2 for 45.5. <45 in LINE is refused clearly, and the number typed next is not drawn as a
// length toward the cursor. A click on a leg of an angular dimension selects the line under it; a click on the arc
// selects the dimension.
const close = (a, b, eps = 1e-6) => typeof a === 'number' && Math.abs(a - b) < eps;
const angleOf = (l) => (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
const LINE_44_5 = '45-1/2 was calculated as 45 minus 1/2 = 44.5. For 45 and 1/2, type 45+1/2.';

export default {
  id: 'angle_fraction_pick',
  title: 'Angles: 45-1/2 = 44.5° in ROTATE and @10<45-1/2 in an inch drawing, <45 refused without a stray line, a click on a dimension leg selects the line',
  commands: ['LINE', 'ROTATE', 'DIMANGULAR'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const cli = page.getByTestId('cli-input');
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const logsHave = async (needle) => (await summary()).lastLogs.some((l) => l.includes(needle)) || (await logText()).includes(needle);
    const lines = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const typeCli = async (text) => {
      await cli.click();
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };
    const newDrawing = async (unit, win) => {
      await key('Escape');
      await key('Escape');
      await page.locator('select.sample-select').selectOption(unit === 'in' ? 'blank-in' : 'blank-mm');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
      assert((await getActiveDoc(page)).settings.units === unit, `The new drawing must use ${unit}`);
      for (const c of ['ZOOM', 'W', ...win]) await submitCli(page, c);
      await waitRaf(page);
    };
    const clickAt = async (x, y) => {
      const pos = await worldToPagePoint(page, x, y);
      await page.mouse.move(pos.x, pos.y);
      await waitRaf(page);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('Inch: angles', 'LINE 100,100 > @10<0; ROTATE L > 100,100 > 45-1/2; LINE 100,110 > @10<45-1/2', 'Both are 44.5°, the history says to type 45+1/2', async () => {
        await newDrawing('in', ['90,90', '120,120']);
        await submitCli(page, 'LINE');
        await typeCli('100,100');
        await typeCli('@10<0');
        await typeCli('');
        await submitCli(page, 'ROTATE');
        await typeCli('L');
        await typeCli('');
        await typeCli('100,100');
        await typeCli('45-1/2');
        const [rotated] = await lines();
        assert(rotated && close(angleOf(rotated), 44.5, 1e-6), `ROTATE 45-1/2 gave ${rotated ? angleOf(rotated) : 'none'}°, expected 44.5°`);
        assert(await logsHave(LINE_44_5), 'The history must say 45-1/2 was 45 minus 1/2 and how to type 45.5');

        await submitCli(page, 'LINE');
        await typeCli('100,110');
        await typeCli('@10<45-1/2');
        await typeCli('');
        const polar = (await lines())[1];
        assert(polar && close(angleOf(polar), 44.5, 1e-6), `@10<45-1/2 gave ${polar ? angleOf(polar) : 'none'}°`);
        return 'ROTATE and the polar point both turn 44.5°';
      });

      await recordStep('Angle lock', 'LINE 100,100 > <45 Enter > 10 Enter', 'Refused with @10<45, and 10 is not drawn toward the cursor', async () => {
        await newDrawing('mm', ['0,0', '200,200']);
        await submitCli(page, 'LINE');
        await typeCli('100,100');
        await typeCli('<45');
        assert(await logsHave('there is no angle lock with <. Type the length and the angle together, for example @10<45.'), `<45 must be refused clearly, got ${(await summary()).lastLogs.slice(-3).join(' | ')}`);
        const pos = await worldToPagePoint(page, 100, 160);
        await page.mouse.move(pos.x, pos.y);
        await typeCli('10');
        assert((await lines()).length === 0, `10 after <45 must not draw a line, got ${(await lines()).length}`);
        assert(await logsHave('10 was not used as a length toward the cursor, because there is no angle lock with <45. Type @10<45.'), 'The history must say why 10 was not used');
        await typeCli('@10<45');
        await key('Escape');
        const [l] = await lines();
        assert(l && close(angleOf(l), 45, 1e-6) && close(Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y), 10), `@10<45 gave ${JSON.stringify(l)}`);
        return 'Refused twice, then @10<45 drew the line';
      });

      await recordStep('Dimension leg click', 'Two lines, DIMANGULAR on them; click a leg, then the arc', 'The leg selects the line, the arc selects the dimension', async () => {
        await newDrawing('mm', ['-10,40', '80,120']);
        await submitCli(page, 'LINE');
        await typeCli('0,60');
        await typeCli('60,60');
        await typeCli('');
        await submitCli(page, 'LINE');
        await typeCli('0,60');
        await typeCli('30,111.9615242');
        await typeCli('');
        for (const c of ['DIMANGULAR', '0,60', '60,60', '30,111.9615242', '43.30127,85']) await submitCli(page, c);
        await key('Escape');
        const ents = (await getActiveDoc(page)).entities;
        const [m, n] = ents.filter((e) => e.type === 'line');
        const dim = ents.find((e) => e.type === 'dimension');
        assert(m && n && dim, `Expected two lines and a dimension, got ${ents.map((e) => e.type).join(',')}`);
        await clickAt(20, 60);
        assert(JSON.stringify((await summary()).selectionIds) === JSON.stringify([m.id]), `A click on the leg must select the line, got ${JSON.stringify((await summary()).selectionIds)}`);
        await key('Escape');
        await clickAt(10, 60 + 10 * Math.sqrt(3));
        assert(JSON.stringify((await summary()).selectionIds) === JSON.stringify([n.id]), `A click on the other leg must select that line, got ${JSON.stringify((await summary()).selectionIds)}`);
        await key('Escape');
        const a = (Math.PI / 180) * 45;
        await clickAt(50 * Math.cos(a), 60 + 50 * Math.sin(a));
        assert(JSON.stringify((await summary()).selectionIds) === JSON.stringify([dim.id]), `A click on the arc must select the dimension, got ${JSON.stringify((await summary()).selectionIds)}`);
        await key('Escape');
        return 'Legs select the lines, the arc selects the dimension';
      });

      await recordStep('DIMANGULAR two lines, parallel refusal, arc, and corner 3-point', 'Chamfer plate + arc: mouse DIMANGULAR on two edges (45° & 135°), parallel edges, arc (90°), and snapped corner (225°)', 'Two lines always give <180° in the cursor quadrant, parallel refuses cleanly, arc takes 2 clicks, corner snap keeps 3-point', async () => {
        await newDrawing('mm', ['-20,-40', '160,110']);
        await submitCli(page, 'PLINE');
        for (const pt of ['0,0', '80,0', '100,20', '100,80', '0,80', 'C']) await typeCli(pt);
        await submitCli(page, 'ARC');
        for (const pt of ['C', '130,30', '150,30', '130,50']) await typeCli(pt);

        const dimValues = async () => {
          const doc = await getActiveDoc(page);
          return doc.entities
            .filter((e) => e.type === 'dimension' && e.dimType === 'angular')
            .map((e) => {
              const a1 = Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x);
              const a2 = Math.atan2(e.p3.y - e.p1.y, e.p3.x - e.p1.x);
              const aT = Math.atan2(e.textPos.y - e.p1.y, e.textPos.x - e.p1.x);
              const norm = (v) => ((v % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
              const s1 = norm(a2 - a1);
              const rel = norm(aT - a1);
              const sweep = rel <= s1 ? s1 : Math.PI * 2 - s1;
              return Number(((sweep * 180) / Math.PI).toFixed(2));
            });
        };

        // 1. Two polyline edges -> 45° outside chamfer
        await submitCli(page, 'DIMANGULAR');
        await clickAt(40, 0);
        await clickAt(90, 10);
        await clickAt(100, 8);
        assert(JSON.stringify(await dimValues()) === JSON.stringify([45]), `Expected [45], got ${JSON.stringify(await dimValues())}`);

        // 2. Same two edges -> 135° inside plate
        await submitCli(page, 'DIMANGULAR');
        await clickAt(40, 0);
        await clickAt(90, 10);
        await clickAt(75, 18);
        assert(JSON.stringify(await dimValues()) === JSON.stringify([45, 135]), `Expected [45,135], got ${JSON.stringify(await dimValues())}`);

        // 3. Parallel edges (bottom & top) -> clear message, no dimension added
        await submitCli(page, 'DIMANGULAR');
        await clickAt(40, 0);
        await clickAt(40, 80);
        assert(await logsHave('parallel'), 'Parallel lines must log a clear parallel message');
        assert((await dimValues()).length === 2, 'Parallel lines must not add a dimension');
        await key('Escape');

        // 4. Click arc -> 90° in 2 clicks
        await submitCli(page, 'DIMANGULAR');
        await clickAt(130 + 20 * Math.cos(Math.PI / 4), 30 + 20 * Math.sin(Math.PI / 4));
        await clickAt(155, 55);
        assert(JSON.stringify(await dimValues()) === JSON.stringify([45, 135, 90]), `Expected [45,135,90], got ${JSON.stringify(await dimValues())}`);

        // 5. Snapped corner (80, 0) -> 3-point flow (4 clicks) still allows reflex 225°
        await submitCli(page, 'DIMANGULAR');
        await clickAt(80, 0);
        await clickAt(0, 0);
        await clickAt(100, 20);
        await clickAt(110, -10);
        assert(JSON.stringify(await dimValues()) === JSON.stringify([45, 135, 90, 225]), `Expected [45,135,90,225], got ${JSON.stringify(await dimValues())}`);
        return '45°, 135°, parallel refusal, 90° arc, and 225° corner-snap 3-point all verified';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
