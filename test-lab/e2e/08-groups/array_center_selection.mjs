// Suite 08 · 8.G[array_center_selection] — array-centrum-og-markering-01. K1: while the polar array asked for its
// center on the drawing, typing 230,100 + Enter was ignored without a word; only a click or the panel fields worked.
// K2: the source stayed selected after the array, so the next ARRAY plus a click on a new hole took 2 objects and
// could lay the first array twice. With the mouse and the keyboard, as a user does it: a typed center (x,y, @dx,dy,
// polar, x;y) is used like a click, the fields and the preview follow, a wrong entry says so and keeps waiting, Esc
// leaves nothing behind, after Generate nothing is selected, the next ARRAY takes only the new hole, Previous (P)
// still finds the source, one Ctrl+Z removes the whole array, and a typed block base point works the same way.
// The drawing is drawn here (synthetic).

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;

export default {
  id: 'array_center_selection',
  title: 'Polar ARRAY: typed center works like a click (x,y, @, polar, x;y, wrong entry, Esc); nothing selected after an array; next ARRAY takes only the new pick; Previous; one Ctrl+Z; typed BLOCK base point',
  commands: ['ARRAY', 'CIRCLE', 'LINE', 'MOVE', 'BLOCK'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    try {
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      const logsHave = async (needle) => (await summary()).lastLogs.some((l) => l.includes(needle)) || (await logText()).includes(needle);
      const circles = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle');
      const clickWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const esc = async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };
      /** Typed on the keyboard, wherever the focus is, like a user who just starts typing. */
      const typeEnter = async (text) => {
        await page.keyboard.type(text);
        await page.keyboard.press('Enter');
        await waitRaf(page);
      };
      const panel = page.locator('[data-tool-panel="array"]');
      const field = (label) => panel.locator(`label:has-text("${label}") input`);
      const fields = async () => [Number(await field('Center X').inputValue()), Number(await field('Center Y').inputValue())];
      const previewText = () => page.getByTestId('array-preview-status').innerText();
      const picking = async () => (await summary()).activeCommand?.mode === 'array-center';
      const centerMarker = async () => (await summary()).uxMarkers.some((m) => m.label === 'Center');
      const openArray = async () => {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Array$/);
      };
      const polarTab = async () => {
        await panel.getByRole('button', { name: 'Polar', exact: true }).click();
        await waitRaf(page);
        assert(await picking(), 'The Polar tab must ask for the center on the drawing');
      };

      await ctx.startBlankViaRibbon(page);
      for (const c of ['CIRCLE', '300,100', '10', 'CIRCLE', '500,100', '10']) await submitCli(page, c);
      await esc();
      for (const c of ['ZOOM', 'W', '100,-20', '600,220']) await submitCli(page, c);
      await waitRaf(page);

      await recordStep('Typed center', 'Click hole A > Home > Array > Polar > type 230,100 Enter (keyboard)', 'K1: the fields show 230/100, the pick ends, the log says so, the preview follows', async () => {
        await clickWorld(310, 100);
        assert((await summary()).selectionIds.length === 1, 'One click must select hole A');
        await openArray();
        await panel.waitFor({ timeout: 4000 });
        await polarTab();
        await typeEnter('230,100');
        const [x, y] = await fields();
        assert(near(x, 230) && near(y, 100), `Typed 230,100 must fill the fields, they show ${x}, ${y}`);
        assert(!(await picking()), 'A typed center must end the pick like a click');
        assert(await logsHave('ARRAY: Polar center set to (230.00, 100.00).'), 'The log must say where the center was set');
        assert(/Live preview: 5 copies/.test(await previewText()), `Preview must say 5 copies, says "${await previewText()}"`);
        assert(await centerMarker(), 'The center mark must stay on the drawing');
        return 'Fields 230/100, pick ended, log line, preview 5 copies';
      });

      await recordStep('Relative, polar and semicolon', 'Pick center > @10,0 · @70<180 · 230.5;100 · 230,100 (keyboard)', 'Each is used like a click; @ counts from the point in the fields', async () => {
        const tries = [['@10,0', 240, 100], ['@70<180', 170, 100], ['230.5;100', 230.5, 100], ['230,100', 230, 100]];
        const got = [];
        for (const [text, x, y] of tries) {
          await panel.getByTestId('array-pick-center-btn').click();
          await waitRaf(page);
          assert(await picking(), 'The pick button must ask for the center');
          await typeEnter(text);
          const [fx, fy] = await fields();
          assert(near(fx, x) && near(fy, y), `${text} must give ${x},${y}, the fields show ${fx},${fy}`);
          got.push(`${text}→${fx},${fy}`);
        }
        return got.join(' · ');
      });

      await recordStep('Wrong entry and Enter', 'Pick center > type abc Enter, then Enter alone (keyboard)', 'A short message, the fields stay, the pick goes on; Enter alone ends it and keeps the point', async () => {
        await panel.getByTestId('array-pick-center-btn').click();
        await waitRaf(page);
        await typeEnter('abc');
        assert(await logsHave('Invalid input "abc" for ARRAY.'), 'A wrong entry must be reported');
        assert(await logsHave('@dx,dy'), 'The message must say how to type the point');
        assert(await picking(), 'After a wrong entry the pick must go on');
        let [x, y] = await fields();
        assert(near(x, 230) && near(y, 100), `A wrong entry must not change the fields (${x}, ${y})`);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert(!(await picking()), 'Enter alone must end the pick');
        [x, y] = await fields();
        assert(near(x, 230) && near(y, 100), `Enter alone must keep the fields (${x}, ${y})`);
        return 'abc → message, pick goes on; Enter → pick ends, 230/100 kept';
      });

      await recordStep('Generate, nothing selected', 'Total Items 6 > Generate Array (mouse)', 'K2: 6 holes around (230,100), 0 selected afterwards', async () => {
        await field('Total Items').click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('6');
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        const around = (await circles()).filter((c) => near(Math.hypot(c.center.x - 230, c.center.y - 100), 70));
        assert(around.length === 6, `6 holes expected on radius 70 around 230,100, got ${around.length}`);
        for (const [x, y] of [[300, 100], [265, 160.622], [195, 160.622], [160, 100], [195, 39.378], [265, 39.378]]) {
          assert(around.some((c) => near(c.center.x, x) && near(c.center.y, y)), `No hole at (${x},${y})`);
        }
        const sel = (await summary()).selectionIds.length;
        assert(sel === 0, `Nothing may stay selected after the array, ${sel} selected`);
        return '6 holes at 0/60/…/300° around 230,100; 0 selected';
      });

      await recordStep('Next ARRAY takes only the new hole', 'Home > Array (0 selected) > click hole B > Enter', 'Verb-first: 1 selected object, preview of B only', async () => {
        await openArray();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ARRAY', null, { timeout: 3000 });
        await clickWorld(510, 100);
        await page.keyboard.press('Enter');
        await panel.waitFor({ timeout: 4000 });
        const title = await panel.locator('h3').first().innerText();
        assert(/Array \(1 selected object\)/.test(title), `The next ARRAY must take only hole B, the panel says "${title}"`);
        await esc();
        assert((await summary()).openToolPanel !== 'array', 'Esc must close the panel');
        assert((await summary()).uxMarkers.length === 0, 'Esc must leave no marks on the drawing');
        assert((await circles()).length === 7, `Esc must add nothing, ${(await circles()).length} circles`);
        return `"${title}", Esc → panel closed, 0 marks, 7 circles`;
      });

      await recordStep('Previous and one Ctrl+Z', 'MOVE > P > Esc; Ctrl+Z', 'Previous finds the last selection; one undo removes the whole array', async () => {
        await esc();
        await submitCli(page, 'MOVE');
        await submitCli(page, 'P');
        const prev = (await summary()).selectionIds.length;
        assert(prev >= 1, 'Previous (P) must still find the last selection');
        await esc();
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        const left = (await circles()).length;
        assert(left === 2, `One Ctrl+Z must remove the whole array, ${left} circles left`);
        return `P → ${prev} selected; Ctrl+Z → ${left} circles`;
      });

      await recordStep('Esc while picking', 'Hole A > Array > Polar > Esc, Esc (keyboard)', 'Pick ends, then the panel closes; nothing added, no marks', async () => {
        await clickWorld(310, 100);
        await openArray();
        await panel.waitFor({ timeout: 4000 });
        await polarTab();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(!(await picking()), 'Esc must end the pick');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const s = await summary();
        assert(s.openToolPanel !== 'array' && s.uxMarkers.length === 0, 'The second Esc must close the panel and leave no marks');
        assert((await circles()).length === 2, 'Esc must add nothing');
        return 'Esc → pick ended; Esc → panel closed, 2 circles, 0 marks';
      });

      await recordStep('Rectangular array, nothing selected', 'Hole A > Home > Array > Rectangular 3×4 > Generate Array; Ctrl+Z (mouse)', '12 holes, 0 selected afterwards; one Ctrl+Z gives the 2 holes back', async () => {
        await clickWorld(310, 100);
        await openArray();
        await panel.waitFor({ timeout: 4000 });
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        const made = (await circles()).length;
        assert(made === 13, `3×4 must give 12 holes from A plus B, got ${made} circles`);
        const sel = (await summary()).selectionIds.length;
        assert(sel === 0, `Nothing may stay selected after a rectangular array, ${sel} selected`);
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        assert((await circles()).length === 2, 'One Ctrl+Z must remove the rectangular array');
        return `${made} circles, 0 selected; Ctrl+Z → 2`;
      });

      await recordStep('Path array, nothing selected', 'LINE 150,0–550,0 > hole A > Array > Path Array > click the line > Generate; Ctrl+Z (mouse)', 'Copies along the line, 0 selected afterwards; one Ctrl+Z removes them', async () => {
        await esc();
        for (const c of ['LINE', '150,0', '550,0', '']) await submitCli(page, c);
        await esc();
        await clickWorld(310, 100);
        assert((await summary()).selectionIds.length === 1, 'One click must select hole A');
        await openArray();
        await panel.waitFor({ timeout: 4000 });
        await panel.getByRole('button', { name: 'Path Array', exact: true }).click();
        await waitRaf(page);
        await clickWorld(350, 0);
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        const made = (await circles()).length;
        assert(made > 2, `The path array must add copies, ${made} circles`);
        const sel = (await summary()).selectionIds.length;
        assert(sel === 0, `Nothing may stay selected after a path array, ${sel} selected`);
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        assert((await circles()).length === 2, 'One Ctrl+Z must remove the path array');
        return `${made} circles, 0 selected; Ctrl+Z → 2`;
      });

      await recordStep('Typed block base point', 'Hole A > BLOCK > Pick Base Point > type 50,25 Enter', 'The dialog comes back with 50/25 like after a click', async () => {
        await esc();
        await clickWorld(310, 100);
        await submitCli(page, 'BLOCK');
        await page.getByTestId('block-pick-base-btn').click();
        await waitRaf(page);
        assert((await summary()).activeCommand?.mode === 'block-base', 'The button must ask for the base point');
        await typeEnter('50,25');
        await page.locator('label:has-text("Base Point X") input').waitFor({ timeout: 4000 });
        const bx = Number(await page.locator('label:has-text("Base Point X") input').inputValue());
        const by = Number(await page.locator('label:has-text("Base Point Y") input').inputValue());
        assert(near(bx, 50) && near(by, 25), `The dialog must show 50/25, it shows ${bx}/${by}`);
        await esc();
        return `Base point ${bx}/${by}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
