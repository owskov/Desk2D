// gns-tegn-01: the drawing commands with mouse and keyboard in the real app, checked against expected results.
// One Undo removes one step, Esc leaves nothing behind, a right-click finishes like Enter, a choice clicked on the
// command line does what the typed key does, and the fixes in this branch hold: a repeated click in PLINE or XLINE
// says so instead of drawing nothing useful, and a typed POLYGON radius gives an upright square.
export default {
  id: 'draw_commands_facit',
  title: 'Drawing commands: mouse and keyboard give the expected geometry, one Undo per step, Esc and right-click',
  commands: ['LINE', 'PLINE', 'CIRCLE', 'RECTANG', 'POLYGON', 'XLINE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      const fresh = async () => {
        // A new blank drawing per step, so no click snaps to geometry from the step before.
        await ctx.startBlankViaRibbon(page);
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        return (dx, dy) => ({ x: vp.x + vp.width / 2 + dx, y: vp.y + vp.height / 2 + dy });
      };
      const click = async (p, button = 'left') => {
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.mouse.click(p.x, p.y, { button });
        await waitRaf(page);
      };
      const ribbon = async (cmd) => {
        await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first().click();
        await waitRaf(page);
        const s = await summary();
        assert(s.activeCommand?.name === cmd, `Ribbon ${cmd} must start ${cmd}, active: ${JSON.stringify(s.activeCommand)}`);
      };
      const entities = async () => (await getActiveDoc(page)).entities;
      const ctrlZ = async () => {
        await page.keyboard.press('Control+z');
        await waitRaf(page);
      };
      const historyHas = async (text) => page.waitForFunction((want) => [...document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')]
        .some((el) => el.textContent.trim() === want), text, { timeout: 4000 }).then(() => true, () => false);

      await recordStep('LINE by mouse, right-click finishes, one Undo per segment', 'Ribbon > Line, 3 clicks, right-click, Ctrl+Z',
        '2 connected lines; right-click ends LINE like Enter; each Ctrl+Z removes one segment', async () => {
          const at = await fresh();
          await ribbon('LINE');
          await click(at(-150, 60));
          await click(at(50, 60));
          await click(at(50, -40));
          await click(at(200, 200), 'right');
          const s = await summary();
          assert(s.activeCommand === null, `Right-click must finish LINE, still active: ${JSON.stringify(s.activeCommand)}`);
          const lines = await entities();
          assert(lines.length === 2 && lines.every((e) => e.type === 'line'), `Expected 2 lines, got ${JSON.stringify(lines.map((e) => e.type))}`);
          assert(near(lines[0].p2.x, lines[1].p1.x) && near(lines[0].p2.y, lines[1].p1.y), 'The two clicked segments must share the middle point');
          await ctrlZ();
          assert((await summary()).entityCount === 1, 'One Ctrl+Z must remove exactly the last segment');
          await ctrlZ();
          assert((await summary()).entityCount === 0, 'A second Ctrl+Z must remove the first segment');
          return 'right-click = Enter; 2 segments, 2 undo steps';
        });

      await recordStep('CIRCLE: click the center, type the radius; Enter repeats', 'Ribbon > Circle, click, 25 Enter, Enter',
        'Circle with radius exactly 25 at the click; one Ctrl+Z removes it; Enter on an empty line starts CIRCLE again', async () => {
          const at = await fresh();
          await ribbon('CIRCLE');
          await click(at(0, 0));
          await submitCli(page, '25');
          const [c] = await entities();
          assert(c?.type === 'circle' && c.radius === 25, `Expected a circle with radius 25, got ${JSON.stringify(c)}`);
          await submitCli(page, '');
          assert((await summary()).activeCommand?.name === 'CIRCLE', 'Enter on an empty command line must repeat CIRCLE');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await ctrlZ();
          assert((await summary()).entityCount === 0, 'One Ctrl+Z must remove the circle');
          return 'R=25 exactly; Enter repeats; 1 undo step';
        });

      await recordStep('CIRCLE diameter', 'Circle > center > Ø Diameter > 10', 'One marked choice, radius 5', async () => {
        const at = await fresh();
        await ribbon('CIRCLE');
        await click(at(0, 0));
        const diameter = page.locator('.cli-opt-chip', { hasText: 'Diameter' });
        assert(await diameter.count() === 1 && (await diameter.innerText()).includes('Ø'), 'Mark the existing diameter choice');
        await diameter.click();
        await submitCli(page, '10');
        const [c] = await entities();
        assert(c?.type === 'circle' && near(c.radius, 5), 'A diameter of 10 should give radius 5');
        return 'Ø10 gives R5';
      });

      await recordStep('CIRCLE 2P chosen on the command line = typed 2P', 'Click the 2P choice, type 0,0 and 10,0',
        'Circle at (5,0) with radius 5, as when 2P is typed', async () => {
          await fresh();
          await ribbon('CIRCLE');
          await page.locator('.cli-opt-chip', { hasText: /^2P$/ }).first().click();
          await waitRaf(page);
          await submitCli(page, '0,0');
          await submitCli(page, '10,0');
          const [c] = await entities();
          assert(c?.type === 'circle' && near(c.center.x, 5) && near(c.center.y, 0) && near(c.radius, 5),
            `2P chip must give center (5,0) R5, got ${JSON.stringify(c)}`);
          return 'chip 2P → c(5,0) R5';
        });

      await recordStep('RECTANG: Esc after the first corner leaves nothing', 'Ribbon > Rectangle, click, Esc',
        'No rectangle, no active command (no ghost), nothing to undo', async () => {
          const at = await fresh();
          const undoBefore = (await summary()).undoDepth;
          await ribbon('RECTANG');
          await click(at(-100, 50));
          await page.mouse.move(at(100, -50).x, at(100, -50).y);
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          const s = await summary();
          assert(s.activeCommand === null, `Esc must end RECTANG, active: ${JSON.stringify(s.activeCommand)}`);
          assert(s.entityCount === 0 && s.undoDepth === undoBefore, `Esc must leave nothing: ${s.entityCount} objects, undo ${s.undoDepth}`);
          return 'Esc: 0 objects, undo depth unchanged';
        });

      await recordStep('Esc keeps what is already placed in LINE and POINT', 'LINE 3 clicks + Esc; POINT 2 clicks + Esc',
        'The 2 finished segments and the 2 points stay; Esc ends the command', async () => {
          const at = await fresh();
          await ribbon('LINE');
          await click(at(-150, 60));
          await click(at(50, 60));
          await click(at(50, -40));
          await page.keyboard.press('Escape');
          await waitRaf(page);
          let s = await summary();
          assert(s.activeCommand === null && s.entityCount === 2, `LINE + Esc: expected 2 lines and no command, got ${s.entityCount} / ${JSON.stringify(s.activeCommand)}`);
          await submitCli(page, 'POINT');
          await click(at(-60, -60));
          await click(at(60, -60));
          await page.keyboard.press('Escape');
          await waitRaf(page);
          s = await summary();
          assert(s.activeCommand === null && s.entityCountsByType.point === 2, `POINT + Esc: expected 2 points, got ${JSON.stringify(s.entityCountsByType)}`);
          return 'LINE keeps 2 segments, POINT keeps 2 points';
        });

      await recordStep('PLINE: a second click on the same point says so', 'Ribbon > Polyline, click A, click A, click B, Enter',
        'History says the zero-length segment was ignored; the polyline has 2 vertices', async () => {
          const at = await fresh();
          await ribbon('PLINE');
          await click(at(-100, 0));
          await click(at(-100, 0));
          assert(await historyHas('PLINE: Zero-length segment ignored — specify a distinct next point.'), 'The repeated click must be reported');
          await click(at(100, 0));
          await submitCli(page, '');
          const [pl] = await entities();
          assert(pl?.type === 'polyline' && pl.vertices.length === 2, `Expected a 2-vertex polyline, got ${JSON.stringify(pl)}`);
          await ctrlZ();
          assert((await summary()).entityCount === 0, 'One Ctrl+Z must remove the whole polyline');
          return 'message shown; 2 vertices; 1 undo step';
        });

      await recordStep('XLINE: the same point twice draws nothing and says so', 'Ribbon Home > Draw · More curves > XLine, click A, click A, Esc',
        'No construction line; the history names the problem', async () => {
          const at = await fresh();
          await ctx.clickRibbonTab(page, 'Home');
          await page.getByTestId('ribbon-draw-more').click();
          await waitRaf(page);
          await page.locator('[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="XLINE"]').first().click();
          await waitRaf(page);
          await click(at(0, 0));
          await click(at(0, 0));
          assert(await historyHas('XLINE: Pick a through point away from the first point.'), 'The repeated click must be reported');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await summary()).entityCount === 0, 'No construction line may be drawn from one point');
          return 'message shown; 0 objects';
        });

      await recordStep('POLYGON with a typed radius is upright', 'Type POLYGON, 4, 0,0, C, 10',
        'A 20 x 20 square with corners (±10, ±10)', async () => {
          await fresh();
          for (const input of ['POLYGON', '4', '0,0', 'C', '10']) await submitCli(page, input);
          const [pl] = await entities();
          assert(pl?.type === 'polyline' && pl.closed && pl.vertices.length === 4, `Expected a closed 4-sided polygon, got ${JSON.stringify(pl)}`);
          const ok = pl.vertices.every((v) => near(Math.abs(v.x), 10, 1e-9) && near(Math.abs(v.y), 10, 1e-9));
          assert(ok, `Expected corners (±10, ±10), got ${JSON.stringify(pl.vertices)}`);
          return 'corners (±10, ±10)';
        });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Unexpected browser errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3))}`);
      return 'LINE/CIRCLE/RECTANG/PLINE/XLINE/POLYGON with mouse and keyboard';
    } finally {
      await context.close();
    }
  },
};
