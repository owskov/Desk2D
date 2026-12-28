// trim-extend-01 (UX finde-ux-20261225-1645 K3):
// 1) Empty clicks and uneditable/closed targets in TRIM/EXTEND show a short non-blocking notice that clears on next click.
// 2) EXTEND gets the same Boundary option as TRIM (button + keyboard across languages); without it, extends to nearest edge.
// 3) Command line & canvas banner mention x,y (and switch to x;y when comma is the decimal mark).
// 4) Concise result reporting including PowerTrim multi-segment drags (1 Undo per click/drag).
// 5) Typing LAYER <name> points to -LAYER instead of "Unknown command".
export default {
  id: 'trim_extend_feedback',
  title: 'TRIM & EXTEND miss/refusal notices, EXTEND Boundary (button & keyboard/i18n), x,y/x;y prompt, PowerTrim outcome & LAYER hint',
  commands: ['TRIM', 'EXTEND', 'FILLET', 'LAYER', '-LAYER'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, worldToPagePoint, waitRaf, submitCli, clickRibbonTab } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 760 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const bar = page.getByTestId('command-outcome-bar');
    const promptEl = page.getByTestId('cli-prompt');
    const bannerPromptEl = page.locator('.canvas-command-banner.drafting-prompt .cmd-prompt').first();
    const logText = async () => (await page.locator('.cli-log-line').allTextContents()).join('\n');

    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };

    const dragWorld = async (x1, y1, x2, y2) => {
      const a = await worldToPagePoint(page, x1, y1);
      const b = await worldToPagePoint(page, x2, y2);
      await page.mouse.move(a.x, a.y);
      await waitRaf(page);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
      await page.mouse.move(b.x, b.y, { steps: 6 });
      await page.mouse.up();
      await waitRaf(page);
    };

    const hitAt = (x, y) => page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px, py);
      return {
        tag: el?.tagName ?? null,
        isCanvas: el?.tagName === 'CANVAS' || Boolean(el?.closest('[data-testid="cad-viewport"]') && !el?.closest('.command-outcome-bar, .canvas-banner-stack')),
      };
    }, [x, y]);

    try {
      await ctx.startBlankViaRibbon(page);

      // Build synthetic test geometry via CLI commands:
      // Vertical boundaries at x=50 and x=80 (y=-40..120)
      await submitCli(page, 'LINE'); await submitCli(page, '50,-40'); await submitCli(page, '50,120'); await key('Escape');
      await submitCli(page, 'LINE'); await submitCli(page, '80,-40'); await submitCli(page, '80,120'); await key('Escape');
      // Horizontal crossing line at y=0 (0..110)
      await submitCli(page, 'LINE'); await submitCli(page, '0,0'); await submitCli(page, '110,0'); await key('Escape');
      // Three lines for PowerTrim at y=60, 75, 90 (0..100)
      await submitCli(page, 'LINE'); await submitCli(page, '0,60'); await submitCli(page, '100,60'); await key('Escape');
      await submitCli(page, 'LINE'); await submitCli(page, '0,75'); await submitCli(page, '100,75'); await key('Escape');
      await submitCli(page, 'LINE'); await submitCli(page, '0,90'); await submitCli(page, '100,90'); await key('Escape');
      // Short line to extend at y=25 (0..30)
      await submitCli(page, 'LINE'); await submitCli(page, '0,25'); await submitCli(page, '30,25'); await key('Escape');
      // Closed circle at (120, 40), r=15
      await submitCli(page, 'CIRCLE'); await submitCli(page, '120,40'); await submitCli(page, '15'); await key('Escape');
      // Text object at (-40, 40)
      await submitCli(page, 'TEXT'); await submitCli(page, '-40,40'); await submitCli(page, 'LABEL'); await key('Escape');
      // Zoom nicely around everything
      await submitCli(page, 'ZOOM'); await submitCli(page, 'W'); await submitCli(page, '-70,-60'); await submitCli(page, '160,140');
      await key('Escape');

      await recordStep('TRIM feedback & TR+Enter (K6)', 'TR + Enter stays in TRIM & explains all edges active > miss click warns > valid click trims & clears > Enter finishes', 'Requirement 1, 3 & K6', async () => {
        await submitCli(page, 'TR');
        const pText = await promptEl.textContent();
        assert(pText && /right away/i.test(pText) && /cutting edges/i.test(pText) && pText.includes('x,y'), `TRIM prompt must say click trims right away with all objects as cutting edges and x,y, got "${pText}"`);
        assert(await page.locator('.cli-opt-chip', { hasText: 'Pick boundary' }).isVisible(), 'TRIM must show Pick boundary chip');

        // K6: Enter before the first cut stays in TRIM (never restarts > TRIM) and explains all objects are already cutting edges
        await submitCli(page, '');
        assert((await summary()).activeCommand?.name === 'TRIM', 'Enter before first cut must stay in TRIM');
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        assert(/All objects are already cutting edges/i.test((await bar.textContent()) ?? ''), `Expected all-edges hint on TR+Enter, got "${await bar.textContent()}"`);

        // Empty click shows non-blocking warn notice
        await clickWorld(-55, -20);
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        const barText = (await bar.textContent()) ?? '';
        assert(/No object here/i.test(barText), `Expected empty-click message, got "${barText}"`);
        const box = await bar.locator('.command-outcome-summary').boundingBox();
        assert(box && box.width > 0, 'Expected outcome summary box');
        const hit = await hitAt(box.x + box.width / 2, box.y + box.height / 2);
        assert(hit.isCanvas, `TRIM notice must pass pointer clicks through to canvas: ${JSON.stringify(hit)}`);

        // Clicking valid segment at (65, 0) splits the line and clears the refusal banner
        const depthBefore = (await summary()).undoDepth;
        await clickWorld(65, 0);
        await bar.waitFor({ state: 'detached', timeout: 3000 });
        assert((await summary()).undoDepth === depthBefore + 1, 'Single TRIM click must push 1 Undo step');
        assert(/Split object into 2 pieces/i.test(await logText()), `Expected split feedback in log, got:\n${await logText()}`);

        // Enter after >=1 cut finishes TRIM cleanly (as before)
        await submitCli(page, '');
        assert((await summary()).activeCommand === null, 'Enter after at least one cut must finish TRIM');

        // Undo restores the single line
        await key('Control+z');
        const linesY0 = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-3 && Math.abs(e.p2.y) < 1e-3);
        assert(linesY0.length === 1 && Math.abs(linesY0[0].p2.x - 110) < 1e-3, 'Single Undo must restore pre-trim line');
        return 'TR+Enter stayed in TRIM with all-edges notice, miss click showed pass-through warn banner, valid click trimmed & cleared it, Enter finished, and 1 Undo restored it';
      });

      await recordStep('EXTEND Boundary & feedback', 'Closed circle refusal > Boundary chip picks x=80 > extends to x=80 > Danish keyboard Boundary', 'Requirement 1, 2 & 3', async () => {
        await clickRibbonTab(page, 'Home');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="EXTEND"]').first().click();
        await waitRaf(page);
        const pText = await promptEl.textContent();
        assert(pText && pText.includes('x,y'), `EXTEND prompt must mention x,y, got "${pText}"`);
        const bChip = page.locator('.cli-opt-chip', { hasText: 'Pick boundary' }).first();
        assert(await bChip.isVisible(), 'EXTEND must show Pick boundary chip');

        // Clicking closed circle explains why it cannot be extended
        await clickWorld(135, 40);
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        const closedMsg = (await bar.textContent()) ?? '';
        assert(/Closed objects have no open end/i.test(closedMsg), `Expected closed-object reason, got "${closedMsg}"`);

        // Click Pick boundary chip -> pick x=80 boundary -> extend short line at (28,25) past x=50 all the way to x=80!
        await bChip.click();
        await waitRaf(page);
        await bar.waitFor({ state: 'detached', timeout: 3000 });
        await clickWorld(80, 25);
        await clickWorld(28, 25);

        const extLine = (await getActiveDoc(page)).entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - 25) < 1e-3);
        assert(extLine && Math.abs(extLine.p2.x - 80) < 1e-3, `Expected line extended to x=80 via Boundary, got ${JSON.stringify(extLine)}`);

        // Undo back to x=30, then test keyboard-only Danish Boundary flow
        await key('Escape');
        await key('Control+z');
        await submitCli(page, 'LANGUAGE DA');
        await submitCli(page, 'EXTEND');
        assert(await page.locator('.cli-opt-chip', { hasText: 'Vælg grænse' }).isVisible(), 'Danish EXTEND chip must say Vælg grænse');
        await submitCli(page, 'Grænse');
        await submitCli(page, '80,25');
        await submitCli(page, '28,25');
        const extLineDa = (await getActiveDoc(page)).entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - 25) < 1e-3);
        assert(extLineDa && Math.abs(extLineDa.p2.x - 80) < 1e-3, `Danish keyboard Boundary EXTEND failed: ${JSON.stringify(extLineDa)}`);
        await key('Escape');
        await key('Control+z');
        await submitCli(page, 'LANGUAGE EN');
        return 'EXTEND refused closed circle with reason, extended to chosen x=80 boundary by button and Danish keyboard, and undid cleanly';
      });

      await recordStep('PowerTrim drag & decimal comma prompt', 'Empty drag warns > 3-line drag reports Trimmed 3 segments & 1 Undo > decimal comma shows x;y', 'Requirement 3, 4 & 6', async () => {
        await submitCli(page, 'TRIM');
        const depth0 = (await summary()).undoDepth;
        await dragWorld(-50, -30, -30, -10);
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        assert(/Nothing along the drag/i.test((await bar.textContent()) ?? ''), 'Empty PowerTrim drag must warn');
        assert((await summary()).undoDepth === depth0, 'Empty PowerTrim drag must not push Undo');

        // Drag across right tails of y=60, 75, 90 lines at x=92
        await dragWorld(92, 52, 92, 98);
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        const multiMsg = (await bar.textContent()) ?? '';
        assert(/Trimmed 3 segments/i.test(multiMsg), `Expected "Trimmed 3 segments.", got "${multiMsg}"`);
        assert((await summary()).undoDepth === depth0 + 1, 'Multi-segment PowerTrim drag must push 1 Undo');
        await key('Escape');
        await key('Control+z');
        const restored = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line' && [60, 75, 90].some((y) => Math.abs(e.p1.y - y) < 1e-3));
        assert(restored.every((l) => Math.abs(l.p2.x - 100) < 1e-3), '1 Undo must restore all 3 PowerTrimmed lines');

        // Switch comma mode to decimal via Settings and check x;y on both Command Line and Canvas banner
        await submitCli(page, 'OPTIONS');
        const modal = page.locator('.modal-backdrop').first();
        await modal.waitFor({ state: 'visible', timeout: 4000 });
        await modal.getByText(/Decimal mark/i).first().click();
        await modal.getByRole('button', { name: /Save Settings/i }).click();
        await modal.waitFor({ state: 'detached', timeout: 4000 });

        await submitCli(page, 'TRIM');
        assert(((await promptEl.textContent()) ?? '').includes('x;y'), `CLI prompt must show x;y in decimal mode, got "${await promptEl.textContent()}"`);
        assert(((await bannerPromptEl.textContent()) ?? '').includes('x;y'), `Canvas banner must show x;y in decimal mode, got "${await bannerPromptEl.textContent()}"`);
        await submitCli(page, '65,0;0');
        const splitAfter = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-3 && Math.abs(e.p2.y) < 1e-3);
        assert(splitAfter.length === 2, 'Typed 65,0;0 in decimal mode must trim the line');
        const cutDepth = (await summary()).undoDepth;
        await submitCli(page, 'FILLET');
        assert((await summary()).activeCommand?.name === 'FILLET', 'FILLET must start directly after the cut');
        await clickWorld(20, 0);
        await submitCli(page, 'EXTEND');
        assert((await summary()).activeCommand?.name === 'EXTEND', 'A first fillet pick must not block EXTEND');
        await submitCli(page, 'TRIM');
        assert((await summary()).activeCommand?.name === 'TRIM', 'TRIM must start directly from EXTEND');
        await key('Escape');
        assert((await summary()).undoDepth === cutDepth, 'Switching tools must not commit a partial fillet');
        const retained = (await getActiveDoc(page)).entities.filter(e => splitAfter.some(piece => piece.id === e.id));
        assert(JSON.stringify(retained) === JSON.stringify(splitAfter), 'Switching must preserve both pieces of the cut');
        await key('Control+z');
        assert((await summary()).undoDepth === cutDepth - 1, 'Only the cut should need undoing');

        // Restore separator mode
        await submitCli(page, 'OPTIONS');
        await modal.waitFor({ state: 'visible', timeout: 4000 });
        await modal.getByText(/Separates x and y/i).first().click();
        await modal.getByRole('button', { name: /Save Settings/i }).click();
        await modal.waitFor({ state: 'detached', timeout: 4000 });
        return 'PowerTrim reported 3 segments + 1 Undo; decimal comma showed x;y on CLI & canvas and trimmed with 65,0;0';
      });

      await recordStep('LAYER with name hint', 'Type LAYER MATT > response points to -LAYER', 'Requirement 5', async () => {
        await submitCli(page, 'LAYER MATT');
        const logs = await logText();
        assert(logs.includes('-LAYER'), `Expected LAYER MATT hint pointing to -LAYER, got:\n${logs}`);
        assert(!logs.includes('Unknown command "LAYER MATT"'), 'LAYER MATT must not fall back to Unknown command');
        return 'LAYER MATT pointed to -LAYER (Set or Make)';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Page/console errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
