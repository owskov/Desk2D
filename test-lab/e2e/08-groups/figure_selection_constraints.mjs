// Suite 08 · 8.G[figure_selection_constraints] — lodret-afstand-markering-01. A whole figure selected before a
// dimension or shape-rule button: Vertical distance binds the height and Horizontal distance the width, with the
// current size as the suggestion and the history naming the edge. When the figure does not say which edge (a skewed
// figure, Length, Angle, Horizontal, Vertical, Parallel …) nothing is bound until the user clicks. Mouse for picks
// and Ribbon buttons, keyboard for the value, Ctrl+Z is one step, and the rule survives .f2d save and reopen.
// Only the system Save dialog is simulated (a file in this browser context's private storage, OPFS). Synthetic drawing.
const near = (a, b, eps = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= eps;
const corners = (e) => e.vertices.map((v) => [Math.round(v.x * 1e6) / 1e6 + 0, Math.round(v.y * 1e6) / 1e6 + 0]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default {
  id: 'figure_selection_constraints',
  title: 'Whole figure selected: Vert/Horiz Dist bind height/width (suggests the size, names the edge), unclear figures and the other rule buttons ask for the edge, one Undo, .f2d keeps it',
  commands: ['DCVERT', 'DCHORIZ', 'DCDISTANCE', 'DCANGLE', 'DCRADIUS', 'DCDIAMETER', 'GCHORIZONTAL', 'GCVERTICAL', 'GCPERPENDICULAR', 'GCPARALLEL', 'GCEQUAL', 'GCSYMMETRIC'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const cli = page.getByTestId('cli-input');
    const prompt = async () => (await page.getByTestId('cli-prompt').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const cons = async () => (await getActiveDoc(page)).constraints ?? [];
    const poly = async () => (await getActiveDoc(page)).entities.find((e) => e.type === 'polyline');
    const escapeAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const ribbon = async (cmd) => {
      await clickRibbonTab(page, 'Parametric');
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, cmd, { timeout: 4000 });
      await waitRaf(page);
    };
    /** Keyboard into the command line: the value, then Enter. */
    const typeValue = async (text) => {
      await cli.click();
      if (text) await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };
    const undo = async () => {
      await page.locator('[data-testid="cad-viewport"]').hover();
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };
    /** A fresh drawing with one closed figure drawn from the command line, zoomed to the window. */
    const figure = async (draw, win = ['-40,-40', '240,140']) => {
      await escapeAll();
      await ctx.startBlankViaRibbon(page);
      for (const s of draw) await submitCli(page, s);
      for (const s of ['ZOOM', 'W', ...win]) await submitCli(page, s);
      await escapeAll();
      const p = await poly();
      assert(p, `No figure drawn by ${draw.join(' ')}`);
      return p;
    };
    /** Mouse: click the figure's edge with no command running, so the whole figure is selected. */
    const selectFigure = async (x, y, id) => {
      await clickWorld(x, y);
      assert(same((await summary()).selectionIds, [id]), `A click on the edge must select the whole figure, got ${JSON.stringify((await summary()).selectionIds)}`);
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('K1: Vertical distance on a selected rectangle', 'RECTANG 160×80 > click it > Parametric > Vert Dist > type 100 Enter > Ctrl+Z',
        'Suggests 80.00 for the height, binds the left edge, stays a 160×100 rectangle, one Undo', async () => {
          const r = await figure(['RECTANG', '0,0', '160,80']);
          assert(same(corners(r), [[0, 0], [160, 0], [160, 80], [0, 80]]), `Before: ${JSON.stringify(corners(r))}`);
          await selectFigure(80, 0, r.id);
          const depth = (await summary()).undoDepth;
          await ribbon('DCVERT');
          const asked = await prompt();
          assert(asked.includes('<80.00>') && asked.includes('height, left edge'), `The prompt must suggest the height 80.00 and name it, got "${asked}"`);
          assert(!asked.includes('<0.00>'), `Never suggest 0.00: "${asked}"`);
          assert(await page.locator('.cli-opt-chip').filter({ hasText: 'Keep 80.00' }).isVisible(), 'The Keep 80.00 chip must be visible');
          await typeValue('100');
          const after = await poly();
          assert(same(corners(after), [[0, 0], [160, 0], [160, 100], [0, 100]]), `After 100 the plate must be 160×100 with the bottom in place, got ${JSON.stringify(corners(after))}`);
          const c = (await cons()).find((x) => x.kind === 'verticalDist');
          assert(c && same(c.entityIds, [r.id]) && same(c.pointIndices, [0, 3]) && c.targetValue === 100, `The rule must be on the left edge: ${JSON.stringify(c)}`);
          assert((await logText()).includes('DCVERT: set Vertical distance · height, left edge = 100 and solved.'), 'The history must name the height and the left edge');
          assert((await summary()).undoDepth === depth + 1, 'Vertical distance must be one Undo step');
          await undo();
          assert(same(corners(await poly()), [[0, 0], [160, 0], [160, 80], [0, 80]]) && (await cons()).length === 0, 'One Ctrl+Z must restore 160×80 without the rule');
          return 'Suggested 80.00 (height, left edge); 100 gave 160×100; Ctrl+Z restored 160×80';
        });

      await recordStep('K1: 160×100 keeps 100', 'RECTANG 160×100 > click it > Vert Dist > Enter (keep) > 100 later', 'Suggests 100.00, Enter binds it, nothing moves, no refusal', async () => {
        const r = await figure(['RECTANG', '0,0', '160,100']);
        await selectFigure(160, 50, r.id);
        await ribbon('DCVERT');
        const asked = await prompt();
        assert(asked.includes('<100.00>'), `The prompt must suggest 100.00, got "${asked}"`);
        await typeValue('100');
        assert(!(await logText()).includes('cannot all be satisfied'), '100 must not be refused');
        assert(same(corners(await poly()), [[0, 0], [160, 0], [160, 100], [0, 100]]), 'Nothing may move');
        assert((await cons()).some((x) => x.kind === 'verticalDist'), 'The height must be bound');
        return 'Suggested 100.00 and bound it without moving anything';
      });

      await recordStep('Horizontal distance on a selected rectangle', 'RECTANG 160×80 > click it > Horiz Dist > type 100 Enter', 'Binds the width (bottom edge) and names it', async () => {
        const r = await figure(['RECTANG', '0,0', '160,80']);
        await selectFigure(0, 40, r.id);
        await ribbon('DCHORIZ');
        const asked = await prompt();
        assert(asked.includes('<160.00>') && asked.includes('width, bottom edge'), `The prompt must suggest the width 160.00 and name it, got "${asked}"`);
        await typeValue('100');
        assert(same(corners(await poly()), [[0, 0], [100, 0], [100, 80], [0, 80]]), `Expected 100×80, got ${JSON.stringify(corners(await poly()))}`);
        assert((await logText()).includes('DCHORIZ: set Horizontal distance · width, bottom edge = 100 and solved.'), 'The history must name the width and the bottom edge');
        return 'Width 160 → 100, history names the bottom edge';
      });

      await recordStep('Skewed figure: the user picks the edge', 'PLINE skewed > click it > Vert Dist > 100 Enter (ignored) > click the left edge > 100 Enter',
        'Nothing is bound before the click; then the clicked edge gets 100', async () => {
          const p = await figure(['PLINE', '0,0', '160,0', '190,80', '30,80', 'C']);
          const before = corners(p);
          await selectFigure(80, 0, p.id);
          await ribbon('DCVERT');
          const asked = await prompt();
          assert(asked.includes('does not show which') && !asked.includes('<0.00>'), `The prompt must ask for the edge, got "${asked}"`);
          await typeValue('100');
          assert((await cons()).length === 0 && same(corners(await poly()), before), 'A value before the click must bind nothing');
          await clickWorld(15, 40);
          const asked2 = await prompt();
          assert(asked2.includes('<80.00>'), `After the click on the left edge the prompt must suggest 80.00, got "${asked2}"`);
          await typeValue('100');
          const v = corners(await poly());
          assert(near(Math.abs(v[3][1] - v[0][1]), 100, 1e-6), `The left edge must rise 100, got ${JSON.stringify(v)}`);
          await escapeAll();
          return 'Asked first; the clicked left edge got 100';
        });

      await recordStep('Edge across the direction', 'RECTANG > Vert Dist (no selection) > click the bottom edge', 'No 0.00 suggestion: it asks for a second object', async () => {
        const r = await figure(['RECTANG', '0,0', '160,80']);
        await ribbon('DCVERT');
        await clickWorld(80, 0);
        const asked = await prompt();
        assert(asked.includes('measures 0') && !asked.includes('<0.00>'), `Clicking the bottom edge must not suggest 0.00, got "${asked}"`);
        await typeValue('100');
        assert((await cons()).length === 0 && same(corners(await poly()), corners(r)), 'Typing a value now must not bind the bottom edge');
        await escapeAll();
        return 'Asked for a second object instead of 0.00';
      });

      await recordStep('Verb-first Vertical distance', 'RECTANG > Vert Dist (no selection) > click the left edge > 100 Enter > Ctrl+Z', 'Suggests 80.00 and gives a 160×100 rectangle in one Undo step', async () => {
        await figure(['RECTANG', '0,0', '160,80']);
        const depth = (await summary()).undoDepth;
        await ribbon('DCVERT');
        await clickWorld(0, 40);
        assert((await prompt()).includes('<80.00>'), `Expected <80.00>, got "${await prompt()}"`);
        await typeValue('100');
        const v = corners(await poly());
        assert(near(v[3][1] - v[0][1], 100) && near(v[1][0] - v[0][0], 160) && near(v[1][1], v[0][1]) && near(v[2][0], v[1][0]), `Expected a 160×100 rectangle, got ${JSON.stringify(v)}`);
        await escapeAll();
        assert((await summary()).undoDepth === depth + 1, 'One Undo step');
        await undo();
        assert((await cons()).length === 0, 'Ctrl+Z must remove the rule');
        return 'Verb-first gives 160×100, one Undo';
      });

      await recordStep('The other buttons with the rectangle selected', 'Click the rectangle > Length, Angle, Radius, Diameter, Horizontal, Vertical, Perpendicular, Parallel, Equal, Symmetric > Esc',
        'Each asks for an edge (or a circle); nothing is bound or moved', async () => {
          const r = await figure(['RECTANG', '0,0', '160,80']);
          const seen = [];
          for (const cmd of ['DCDISTANCE', 'DCANGLE', 'DCRADIUS', 'DCDIAMETER', 'GCHORIZONTAL', 'GCVERTICAL', 'GCPERPENDICULAR', 'GCPARALLEL', 'GCEQUAL', 'GCSYMMETRIC']) {
            await escapeAll();
            await selectFigure(80, 0, r.id);
            await ribbon(cmd);
            const asked = await prompt();
            const ok = cmd === 'DCRADIUS' || cmd === 'DCDIAMETER' ? asked.includes('circle or arc') : asked.includes('does not show which');
            assert(ok, `${cmd}: expected a request to click, got "${asked}"`);
            await escapeAll();
            assert((await cons()).length === 0 && same(corners(await poly()), [[0, 0], [160, 0], [160, 80], [0, 80]]), `${cmd} bound or moved something`);
            seen.push(cmd);
          }
          return `Asked and bound nothing: ${seen.join(', ')}`;
        });

      await recordStep('Parallel between two edges of one figure', 'PLINE quad > Parallel > click the left edge > click the right edge > Ctrl+Z', 'The edges become parallel in one Undo step', async () => {
        await figure(['PLINE', '0,0', '160,0', '190,80', '20,90', 'C']);
        const depth = (await summary()).undoDepth;
        await ribbon('GCPARALLEL');
        await clickWorld(10, 45);
        await clickWorld(175, 40);
        await escapeAll();
        assert(!(await logText()).includes('pick a second, different object'), 'Two edges of one figure must be accepted');
        const c = (await cons()).find((x) => x.kind === 'parallel');
        assert(c && same(c.entityIds, [c.entityIds[0], c.entityIds[0]]) && same(c.pointIndices, [3, 1]), `Expected parallel on edges 3 and 1, got ${JSON.stringify(c)}`);
        const v = corners(await poly());
        const cross = (v[0][0] - v[3][0]) * (v[2][1] - v[1][1]) - (v[0][1] - v[3][1]) * (v[2][0] - v[1][0]);
        assert(Math.abs(cross) < 1e-2, `The edges must be parallel, cross ${cross}`);
        assert((await summary()).undoDepth === depth + 1, 'One Undo step');
        await undo();
        assert((await cons()).length === 0, 'Ctrl+Z must remove it');
        return 'Left and right edge parallel; one Undo';
      });

      await recordStep('.f2d keeps the bound height', 'Rectangle > Vert Dist 100 > Save As .f2d > Open', 'The reopened drawing has the rule on the left edge and 160×100', async () => {
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
          });
        });
        const r = await figure(['RECTANG', '0,0', '160,80']);
        await selectFigure(80, 0, r.id);
        await ribbon('DCVERT');
        await typeValue('100');
        await cli.press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('figure-height');
        await page.getByTestId('save-as-fmt-f2d').click();
        await page.getByTestId('save-as-confirm-btn').click();
        await page.waitForFunction(() => /^figure-height\.f2d(?! \*)/.test(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? ''), null, { timeout: 8000 });
        const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await (await (await navigator.storage.getDirectory()).getFileHandle('figure-height.f2d')).getFile()).arrayBuffer())));
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name: 'figure-reopened.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith('figure-reopened'), null, { timeout: 15000 });
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 1, null, { timeout: 8000 });
        const p = await poly();
        const c = (await cons()).find((x) => x.kind === 'verticalDist');
        assert(same(corners(p), [[0, 0], [160, 0], [160, 100], [0, 100]]), `Reopened corners: ${JSON.stringify(corners(p))}`);
        assert(c && same(c.entityIds, [p.id]) && same(c.pointIndices, [0, 3]) && c.targetValue === 100, `Reopened rule: ${JSON.stringify(c)}`);
        return 'Saved as .f2d and reopened with the rule on the left edge';
      });

      await recordStep('K1: Parametric rectangle + centered hole stays rectangular after .f2d reopen, rejected 2nd click changes nothing',
        'RECTANG 120×80 + CIRCLE R15 > Bredde/Hoejde/HulR > 160×100 > rejected DCVERT 2nd click > center hole (circle first) > .f2d reopen > Bredde=140 > Re-solve all',
        'Rejected 2nd click changes nothing; centering moves hole not plate; reopened 140×100 stays exact rectangle with 5/5 satisfied', async () => {
          await figure(['RECTANG', '0,0', '120,80', 'CIRCLE', '60,40', '15'], ['-40,-30', '220,130']);
          // Open Parameters and add Bredde, Hoejde, HulR
          await clickRibbonTab(page, 'Parametric');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PARAMETERS"]').first().click();
          await page.getByTestId('param-new-name').waitFor({ state: 'visible', timeout: 4000 });
          for (const [n, v] of [['Bredde', '120'], ['Hoejde', '80'], ['HulR', '15']]) {
            await page.getByTestId('param-new-name').fill(n);
            await page.getByTestId('param-new-expr').fill(v);
            await page.getByTestId('param-set-btn').click();
            await waitRaf(page);
          }
          await escapeAll();

          // Bind top edge = Bredde, right edge = Hoejde, circle radius = HulR
          await ribbon('DCDISTANCE');
          await clickWorld(60, 80);
          await typeValue('Bredde');
          await ribbon('DCVERT');
          await clickWorld(120, 40);
          await typeValue('Hoejde');
          await ribbon('DCRADIUS');
          await clickWorld(75, 40);
          await typeValue('HulR');

          // Resize to 160x100 via Parameters
          await clickRibbonTab(page, 'Parametric');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PARAMETERS"]').first().click();
          await page.getByTestId('param-var-expr-Bredde').fill('160');
          await page.getByTestId('param-var-expr-Bredde').press('Enter');
          await waitRaf(page);
          await page.getByTestId('param-var-expr-Hoejde').fill('100');
          await page.getByTestId('param-var-expr-Hoejde').press('Enter');
          await waitRaf(page);
          await escapeAll();
          assert(same(corners(await poly()), [[0, 0], [160, 0], [160, 100], [0, 100]]), `Expected 160x100, got ${JSON.stringify(corners(await poly()))}`);

          // Rejected 2nd click in DCVERT (click left edge, then inside circle, then type Hoejde/2) -> must NOT bend plate!
          // Inside the R15 circle, away from its centre and its rim: a click on the centre itself picks the hole's centre.
          await ribbon('DCVERT');
          await clickWorld(0, 50);
          await clickWorld(66, 44);
          await typeValue('Hoejde/2');
          await escapeAll();
          assert((await cons()).length === 3, `Rejected 2nd click must add 0 rules, got ${(await cons()).length}`);
          assert(same(corners(await poly()), [[0, 0], [160, 0], [160, 100], [0, 100]]), `Rejected 2nd click moved plate: ${JSON.stringify(corners(await poly()))}`);

          // Center hole clicking CIRCLE RIM FIRST, PLATE SECOND -> hole moves to (80,50), plate stays at (0,0)
          await ribbon('DCHORIZ');
          await clickWorld(75, 40);
          await clickWorld(0, 50);
          await typeValue('Bredde/2');
          await ribbon('DCVERT');
          await clickWorld(80, 55);
          await clickWorld(80, 0);
          await typeValue('Hoejde/2');
          assert(same(corners(await poly()), [[0, 0], [160, 0], [160, 100], [0, 100]]), `Hole centering moved plate: ${JSON.stringify(corners(await poly()))}`);
          const cirCentered = (await getActiveDoc(page)).entities.find((e) => e.type === 'circle');
          assert(near(cirCentered.center.x, 80, 1e-3) && near(cirCentered.center.y, 50, 1e-3), `Hole must be at (80,50), got ${JSON.stringify(cirCentered.center)}`);

          // Save as .f2d and reopen
          await cli.press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('k1-param-rect');
          await page.getByTestId('save-as-fmt-f2d').click();
          await page.getByTestId('save-as-confirm-btn').click();
          await page.waitForFunction(() => /^k1-param-rect\.f2d(?! \*)/.test(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? ''), null, { timeout: 8000 });
          const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await (await (await navigator.storage.getDirectory()).getFileHandle('k1-param-rect.f2d')).getFile()).arrayBuffer())));
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name: 'k1-reopened.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
          await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith('k1-reopened'), null, { timeout: 15000 });
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 2, null, { timeout: 8000 });

          // Change Bredde 160 -> 140 after reopen and click Re-solve all
          await clickRibbonTab(page, 'Parametric');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PARAMETERS"]').first().click();
          await page.getByTestId('param-var-expr-Bredde').waitFor({ state: 'visible', timeout: 4000 });
          await page.getByTestId('param-var-expr-Bredde').fill('140');
          await page.getByTestId('param-var-expr-Bredde').press('Enter');
          await waitRaf(page);
          await page.getByRole('button', { name: 'Re-solve all' }).click();
          await waitRaf(page);
          await escapeAll();

          const reopenedPoly = await poly();
          const reopenedCir = (await getActiveDoc(page)).entities.find((e) => e.type === 'circle');
          assert(same(corners(reopenedPoly), [[0, 0], [140, 0], [140, 100], [0, 100]]), `Reopened 140x100 skewed: ${JSON.stringify(corners(reopenedPoly))}`);
          assert(near(reopenedCir.center.x, 70, 1e-3) && near(reopenedCir.center.y, 50, 1e-3), `Reopened hole must be (70,50), got ${JSON.stringify(reopenedCir.center)}`);
          assert((await logText()).includes('SOLVER: Re-solved: 5/5 constraints satisfied.'), 'Re-solve all must confirm 5/5 satisfied');
          return 'K1 end-to-end: 140×100 exact rectangle at (0,0), hole (70,50), rejected 2nd click safe, 5/5 satisfied';
        });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
