// besked-sluger-01 (UX finde-ux-20261225-1610 K4): messages floating over the drawing must never swallow the user's
// next click, OSNAP, live preview, right-click, wheel zoom or pan — only their buttons take clicks. Refused-command
// notices disappear on Esc and when the next command begins, while notices with an important button (such as Undo)
// stay usable and screen readers still get live announcements.
export default {
  id: 'canvas_message_passthrough',
  title: 'Canvas overlays pass clicks/OSNAP/preview/right-click/wheel/pan through outside buttons; refused notices clear on Esc and next command',
  commands: ['HATCH', 'DIMLINEAR', 'LINE', 'OVERKILL', 'BEDIT', 'TRACE', 'MOVE'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, worldToPagePoint, waitRaf, submitCli, clickRibbonTab } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const overlay = () => page.evaluate(() => window.__DESK2D_TEST__.getOverlayState());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const bar = page.getByTestId('command-outcome-bar');

    const hitAt = (x, y) => page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px, py);
      return {
        tag: el?.tagName ?? null,
        testId: el?.getAttribute('data-testid') ?? el?.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
        className: el?.className ? String(el.className) : '',
        isCanvas: el?.tagName === 'CANVAS' || Boolean(el?.closest('[data-testid="cad-viewport"]') && !el?.closest('.command-outcome-bar, .canvas-banner-stack, .desktop-nudge-toast, .result-feedback-toast, [data-testid="file-notice"]')),
      };
    }, [x, y]);

    const boxCenter = async (locator) => {
      const b = await locator.boundingBox();
      assert(b && b.width > 0 && b.height > 0, `Expected visible bounding box for ${locator}`);
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
    };

    try {
      await ctx.startBlankViaRibbon(page);

      // Draw a 100x60 rectangle and zoom so its bottom edge lies behind where the outcome bar appears.
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, '100,60');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '-40,-10');
      await submitCli(page, '140,180');
      await key('Escape');

      await recordStep('Canvas messages', 'HATCH rejected > pass-through > Esc clears > HATCH rejected > DIMLINEAR clears & clicks underneath', 'K4 reproduction', async () => {
        await submitCli(page, 'HATCH');
        const outside = await worldToPagePoint(page, -20, 120);
        await page.mouse.click(outside.x, outside.y);
        await waitRaf(page);

        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const aria = await bar.evaluate((el) => ({
          role: el.getAttribute('role'),
          live: el.getAttribute('aria-live'),
          text: el.textContent?.trim() ?? '',
        }));
        assert(aria.role === 'alert' && aria.live === 'assertive', `Screen reader attributes missing on HATCH refusal: ${JSON.stringify(aria)}`);
        assert(/No closed boundary/i.test(aria.text), `Expected HATCH refusal text, got "${aria.text}"`);

        // Non-button text of the outcome bar must let pointer hit the canvas; dismiss button must still take clicks.
        const summaryPos = await boxCenter(bar.locator('.command-outcome-summary'));
        const summaryHit = await hitAt(summaryPos.x, summaryPos.y);
        assert(summaryHit.isCanvas, `Outcome bar summary swallowed hit-test instead of canvas: ${JSON.stringify(summaryHit)}`);
        const dismissPos = await boxCenter(page.getByTestId('outcome-dismiss-btn'));
        const dismissHit = await hitAt(dismissPos.x, dismissPos.y);
        assert(dismissHit.tag === 'BUTTON' && dismissHit.testId === 'outcome-dismiss-btn', `Dismiss button must take clicks: ${JSON.stringify(dismissHit)}`);

        // Esc must immediately clear the refused HATCH notice.
        await key('Escape');
        await bar.waitFor({ state: 'detached', timeout: 2000 });

        // Trigger HATCH refusal again, then start DIMLINEAR directly without Esc: notice disappears and clicking
        // right where the notice sat creates the 100 mm linear dimension.
        await submitCli(page, 'HATCH');
        await page.mouse.click(outside.x, outside.y);
        await waitRaf(page);
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const noticeSpot = await boxCenter(bar.locator('.command-outcome-summary'));

        // Switch directly to DIMLINEAR via Ribbon without pressing Esc: notice disappears and clicking
        // right where the notice sat creates the 100 mm linear dimension.
        await clickRibbonTab(page, 'Annotate');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIMLINEAR"]').first().click();
        await waitRaf(page);
        await bar.waitFor({ state: 'detached', timeout: 2000 });

        const p1 = await worldToPagePoint(page, 0, 0);
        const p2 = await worldToPagePoint(page, 100, 0);
        await page.mouse.move(p1.x, p1.y, { steps: 3 });
        await page.mouse.click(p1.x, p1.y);
        await waitRaf(page);
        await page.mouse.move(p2.x, p2.y, { steps: 3 });
        await page.mouse.click(p2.x, p2.y);
        await waitRaf(page);
        // Place the dimension line directly at the screen spot where the HATCH notice had been.
        await page.mouse.move(noticeSpot.x, noticeSpot.y, { steps: 3 });
        await page.mouse.click(noticeSpot.x, noticeSpot.y);
        await waitRaf(page);
        await key('Escape');

        const dims = (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
        assert(dims.length === 1, `Expected 1 linear dimension after clicking under former HATCH notice, got ${dims.length}`);
        const span = Math.hypot(dims[0].p2.x - dims[0].p1.x, dims[0].p2.y - dims[0].p1.y);
        assert(Math.abs(span - 100) < 1e-3, `Expected 100 mm dimension, got ${span}`);
        return 'HATCH refusal passed hits outside buttons, cleared on Esc and on DIMLINEAR, and DIMLINEAR placed 100 mm dimension';
      });

      await recordStep('Canvas messages', 'OVERKILL Undo bar stays across Esc/LINE while text passes click, OSNAP, preview, right-click, wheel, pan; Undo button works', 'Important button + full pass-through', async () => {
        // Draw two duplicate lines whose endpoint sits right behind the outcome bar summary text.
        // First trigger OVERKILL to measure where the bar summary sits in world coordinates, then place the endpoint there.
        await submitCli(page, 'LINE');
        await submitCli(page, '20,10');
        await submitCli(page, '80,10');
        await key('Escape');
        await submitCli(page, 'LINE');
        await submitCli(page, '20,10');
        await submitCli(page, '80,10');
        await key('Escape');

        await submitCli(page, 'OVERKILL');
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const undoBtn = page.getByTestId('outcome-undo-btn');
        await undoBtn.waitFor({ state: 'visible', timeout: 2000 });

        const aria = await bar.evaluate((el) => ({ role: el.getAttribute('role'), live: el.getAttribute('aria-live') }));
        assert(aria.role === 'status' && aria.live === 'polite', `Expected polite status live region on OVERKILL bar: ${JSON.stringify(aria)}`);

        // Esc must NOT prematurely dismiss a result bar carrying Undo.
        await key('Escape');
        await page.waitForTimeout(200);
        assert(await bar.isVisible(), 'Result bar with Undo button must stay visible after Esc');

        // Verify Undo button itself actually undoes OVERKILL on click (and does not click through to canvas).
        const countAfterOverkill = (await getActiveDoc(page)).entities.length;
        await undoBtn.click();
        await bar.waitFor({ state: 'detached', timeout: 2000 });
        const countAfterUndo = (await getActiveDoc(page)).entities.length;
        assert(countAfterUndo === countAfterOverkill + 1, `Undo button must restore removed duplicate (${countAfterOverkill} -> ${countAfterUndo})`);

        // Run OVERKILL again so the bar stays up while we test OSNAP, preview, click, right-click, wheel, and pan through it!
        // First draw a target line right across the world Y behind the outcome bar.
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        const camNow = (await getActiveDoc(page)).camera;
        const barTargetY = camNow.y - ((vp.height - 26) - vp.height / 2) / camNow.zoom;
        const barTargetX = camNow.x - 40 / camNow.zoom;
        await submitCli(page, 'LINE');
        await submitCli(page, `${barTargetX.toFixed(2)},${barTargetY.toFixed(2)}`);
        await submitCli(page, `${(barTargetX + 35).toFixed(2)},${barTargetY.toFixed(2)}`);
        await key('Escape');

        await submitCli(page, 'OVERKILL');
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const summaryCenter = await boxCenter(bar.locator('.command-outcome-summary'));
        const snapTargetScreen = await worldToPagePoint(page, barTargetX, barTargetY);
        const barBox = await bar.boundingBox();
        assert(
          snapTargetScreen.x >= barBox.x && snapTargetScreen.x <= barBox.x + barBox.width &&
          snapTargetScreen.y >= barBox.y && snapTargetScreen.y <= barBox.y + barBox.height,
          `Target endpoint (${JSON.stringify(snapTargetScreen)}) should lie under outcome bar (${JSON.stringify(barBox)})`,
        );

        // Start LINE while the OVERKILL Undo bar is visible: Undo bar stays visible AND passes everything through!
        await submitCli(page, 'LINE');
        assert(await bar.isVisible(), 'Result bar with Undo button must stay visible when starting LINE');

        const hitUnder = await hitAt(snapTargetScreen.x, snapTargetScreen.y);
        assert(hitUnder.isCanvas, `Summary text under LINE must hit canvas, got ${JSON.stringify(hitUnder)}`);

        // Move slightly offset from the endpoint underneath the bar -> OSNAP must snap to exact endpoint!
        const revBefore = (await state()).overlayPaintRevision;
        await page.mouse.move(snapTargetScreen.x + 2, snapTargetScreen.y + 1, { steps: 3 });
        await waitRaf(page);
        await waitRaf(page);
        const snapNow = (await overlay()).snap;
        assert(snapNow && snapNow.kind === 'endpoint' && Math.hypot(snapNow.point.x - barTargetX, snapNow.point.y - barTargetY) < 0.1,
          `OSNAP through outcome bar text must snap to endpoint (${barTargetX.toFixed(2)},${barTargetY.toFixed(2)}), got ${JSON.stringify(snapNow)}`);

        // Click through the bar text to place first point of LINE (snapped to endpoint!).
        const entitiesBefore = (await getActiveDoc(page)).entities.length;
        await page.mouse.click(snapTargetScreen.x + 2, snapTargetScreen.y + 1);
        await waitRaf(page);
        assert((await state()).activeCommand?.step === 1, `LINE first click through outcome bar text must register (state: ${JSON.stringify((await state()).activeCommand)})`);

        // Move across the summary text -> live preview repaints!
        await page.mouse.move(summaryCenter.x + 20, summaryCenter.y, { steps: 3 });
        await waitRaf(page);
        const revAfter = (await state()).overlayPaintRevision;
        assert(revAfter > revBefore, `Live preview must repaint while moving over outcome bar text (${revBefore} -> ${revAfter})`);

        await page.mouse.click(summaryCenter.x + 20, summaryCenter.y);
        await waitRaf(page);
        const entitiesAfter = (await getActiveDoc(page)).entities;
        assert(entitiesAfter.length === entitiesBefore + 1, 'LINE second click through outcome bar text must draw a line');
        const createdLine = entitiesAfter[entitiesAfter.length - 1];
        assert(Math.hypot(createdLine.p1.x - barTargetX, createdLine.p1.y - barTargetY) < 0.1,
          `Created line start must use OSNAP point through bar text: ${JSON.stringify(createdLine.p1)}`);

        // Right-click over the outcome bar summary finishes LINE.
        await page.mouse.click(summaryCenter.x, summaryCenter.y, { button: 'right' });
        await waitRaf(page);
        assert((await state()).activeCommand === null, 'Right-click through outcome bar text must finish active LINE command');

        // Mouse wheel over the outcome bar summary zooms the canvas.
        const camBeforeWheel = (await getActiveDoc(page)).camera;
        await page.mouse.move(summaryCenter.x, summaryCenter.y);
        await page.mouse.wheel(0, -240);
        await waitRaf(page);
        const camAfterWheel = (await getActiveDoc(page)).camera;
        assert(Math.abs(camAfterWheel.zoom - camBeforeWheel.zoom) > 1e-4, `Wheel over outcome bar must zoom canvas (${camBeforeWheel.zoom} -> ${camAfterWheel.zoom})`);

        // Middle-button drag starting on the outcome bar summary pans the canvas.
        const camBeforePan = (await getActiveDoc(page)).camera;
        await page.mouse.move(summaryCenter.x, summaryCenter.y);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(summaryCenter.x + 60, summaryCenter.y - 30, { steps: 4 });
        await page.mouse.up({ button: 'middle' });
        await waitRaf(page);
        const camAfterPan = (await getActiveDoc(page)).camera;
        assert(Math.hypot(camAfterPan.x - camBeforePan.x, camAfterPan.y - camBeforePan.y) > 1e-3, 'Middle-drag over outcome bar must pan canvas');

        if (await bar.isVisible()) {
          await page.getByTestId('outcome-dismiss-btn').click();
          await bar.waitFor({ state: 'detached', timeout: 2000 });
        }
        return 'OVERKILL Undo button worked; bar stayed across Esc/LINE and passed click, OSNAP, live preview, right-click, wheel, and pan through text';
      });

      await recordStep('Canvas messages', 'Selection box, BEDIT, TRACE, Paper Space banners & refusals + locked-layer refusal', 'All canvas overlays audited', async () => {
        // 1) Selection box banner: click empty canvas to start window selection box.
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(vp.x + 24, vp.y + vp.height - 24);
        await waitRaf(page);
        const selBanner = page.getByTestId('canvas-selection-box-banner');
        await selBanner.waitFor({ state: 'visible', timeout: 3000 });
        const selTextSpot = await boxCenter(selBanner.locator('.cmd-prompt'));
        assert((await hitAt(selTextSpot.x, selTextSpot.y)).isCanvas, 'Selection box banner text must pass clicks through');
        const selCancelSpot = await boxCenter(selBanner.locator('.cmd-cancel-x'));
        assert((await hitAt(selCancelSpot.x, selCancelSpot.y)).tag === 'BUTTON', 'Selection box cancel button must take clicks');
        await selBanner.locator('.cmd-cancel-x').click();
        await selBanner.waitFor({ state: 'detached', timeout: 2000 });

        // 2) BEDIT banner & TRACE banner: load a drawing with a block and a review trace, verify text passes through while buttons work.
        const tabsBefore = (await state()).tabCount;
        const docWithBlock = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        docWithBlock.document.name = 'overlay-audit';
        docWithBlock.document.blocks = {
          ...(docWithBlock.document.blocks || {}),
          TESTBLK: {
            name: 'TESTBLK',
            basePoint: { x: 0, y: 0 },
            entities: [{ id: 'blk-l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } }],
          },
        };
        docWithBlock.document.traces = [{ id: 'trace-1', name: 'Review 1', visible: true, createdAt: new Date().toISOString(), entities: [] }];
        docWithBlock.document.activeTraceId = 'trace-1';
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'overlay-audit.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(docWithBlock)),
        });
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 6000 });
        await waitRaf(page);

        // TRACE banner: text passes hits through to canvas; Exit Trace button takes click and exits Trace!
        const traceExitBtn = page.getByTestId('trace-exit-btn');
        await traceExitBtn.waitFor({ state: 'visible', timeout: 4000 });
        const traceBanner = traceExitBtn.locator('..');
        const traceTextSpot = await boxCenter(traceBanner.locator('span').nth(1));
        assert((await hitAt(traceTextSpot.x, traceTextSpot.y)).isCanvas, 'TRACE banner text must pass clicks through');
        const traceExitSpot = await boxCenter(traceExitBtn);
        assert((await hitAt(traceExitSpot.x, traceExitSpot.y)).tag === 'BUTTON', 'Exit Trace button must take clicks');
        await traceExitBtn.click();
        await traceExitBtn.waitFor({ state: 'detached', timeout: 3000 });

        await submitCli(page, 'BEDIT');
        const editGeomBtn = page.getByTestId('bedit-edit-geometry-btn');
        await editGeomBtn.waitFor({ state: 'visible', timeout: 4000 });
        await editGeomBtn.click();
        await waitRaf(page);
        const beditBanner = page.locator('.bedit-banner').first();
        await beditBanner.waitFor({ state: 'visible', timeout: 4000 });
        const beditTextSpot = await boxCenter(beditBanner.locator('span').nth(1));
        assert((await hitAt(beditTextSpot.x, beditTextSpot.y)).isCanvas, 'BEDIT banner text must pass clicks through');
        const bcloseBtn = beditBanner.getByRole('button', { name: /Cancel|BCLOSE/i });
        const bcloseSpot = await boxCenter(bcloseBtn);
        assert((await hitAt(bcloseSpot.x, bcloseSpot.y)).tag === 'BUTTON', 'BEDIT Cancel button must take clicks');
        await bcloseBtn.click();
        await beditBanner.waitFor({ state: 'detached', timeout: 3000 });

        // 3) Paper Space banner + Paper Space command refusal.
        await submitCli(page, 'PSPACE');
        const paperBanner = page.locator('.canvas-command-banner.paper-banner').first();
        await paperBanner.waitFor({ state: 'visible', timeout: 3000 });
        const paperPromptSpot = await boxCenter(paperBanner.locator('.cmd-prompt'));
        assert((await hitAt(paperPromptSpot.x, paperPromptSpot.y)).isCanvas, 'Paper Space banner text must pass clicks through');
        const plotBtnSpot = await boxCenter(paperBanner.getByRole('button', { name: /Plot/i }));
        assert((await hitAt(plotBtnSpot.x, plotBtnSpot.y)).tag === 'BUTTON', 'Paper Space Plot button must take clicks');

        // Refused Model Space command in Paper Space: appears, passes text hits through, clears on Esc!
        // papirrum-skriv: LINE now draws on the sheet; HATCH still belongs to the model.
        await submitCli(page, 'HATCH');
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        const psRefusalSpot = await boxCenter(bar.locator('.command-outcome-summary'));
        assert((await hitAt(psRefusalSpot.x, psRefusalSpot.y)).isCanvas, 'Paper Space refusal summary must pass clicks through');
        await key('Escape');
        await bar.waitFor({ state: 'detached', timeout: 2000 });

        await page.getByTestId('space-tab-model').click();
        await waitRaf(page);

        // 4) Locked layer refusal clears on Esc and on next command!
        await submitCli(page, '-LAYER');
        await submitCli(page, 'M');
        await submitCli(page, 'LOCKED_TEST');
        await key('Escape');
        await key('Escape');
        await submitCli(page, 'LINE');
        await submitCli(page, '0,100');
        await submitCli(page, '50,100');
        await key('Escape');
        await submitCli(page, '-LAYER');
        await submitCli(page, 'S');
        await submitCli(page, '0');
        await key('Escape');
        await key('Escape');
        await submitCli(page, '-LAYER');
        await submitCli(page, 'LO');
        await submitCli(page, 'LOCKED_TEST');
        await key('Escape');
        await key('Escape');

        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-20,70');
        await submitCli(page, '80,130');
        await key('Escape');

        const lockedPt = await worldToPagePoint(page, 25, 100);
        await page.mouse.click(lockedPt.x, lockedPt.y);
        await waitRaf(page);
        await submitCli(page, 'MOVE');
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        await page.getByTestId('outcome-unlock-layers-btn').waitFor({ state: 'visible', timeout: 2000 });
        await key('Escape');
        await bar.waitFor({ state: 'detached', timeout: 2000 });

        // Trigger locked refusal again and start LINE directly: refusal clears!
        await page.mouse.click(lockedPt.x, lockedPt.y);
        await waitRaf(page);
        await submitCli(page, 'MOVE');
        await bar.waitFor({ state: 'visible', timeout: 3000 });
        await submitCli(page, 'LINE');
        await bar.waitFor({ state: 'detached', timeout: 2000 });
        await key('Escape');

        // 5) File notice (which can grow upward over the drawing) keeps non-button area click-through while OK button takes clicks.
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'overlay-audit.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(docWithBlock)),
        });
        const fileNotice = page.getByTestId('file-notice');
        await fileNotice.waitFor({ state: 'visible', timeout: 4000 });
        const fnStyles = await fileNotice.evaluate((el) => {
          const btn = el.querySelector('button');
          return {
            noticePe: getComputedStyle(el).pointerEvents,
            btnPe: btn ? getComputedStyle(btn).pointerEvents : null,
          };
        });
        assert(fnStyles.noticePe === 'none' && fnStyles.btnPe === 'auto', `file-notice must pass non-button hits through: ${JSON.stringify(fnStyles)}`);
        await fileNotice.getByRole('button', { name: 'OK' }).click();
        await fileNotice.waitFor({ state: 'detached', timeout: 2000 });

        return 'Selection box, TRACE, BEDIT, Paper Space banners/refusals, locked-layer refusal, and file-notice all pass through and clear cleanly';
      });

      await recordStep('Canvas messages', 'PURGE Details (35): mouse/wheel/edges/select/Ctrl+C/keyboard/Esc/timer while rest of bar passes through', 'besked-detaljer-mus-01', async () => {
        // Load a synthetic drawing with 35 unused layers and one line on layer 0.
        const tabsBefore = (await state()).tabCount;
        const docPurge = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        docPurge.document.name = 'purge-details-35';
        docPurge.document.activeSpace = 'model';
        docPurge.document.activeTraceId = null;
        docPurge.document.traces = [];
        docPurge.document.entities = [
          { id: 'ln-keep-1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        ];
        const baseLayers = (docPurge.document.layers || []).filter((l) => l.name === '0');
        for (let i = 1; i <= 35; i++) {
          baseLayers.push({
            name: `UNUSED_DETAIL_LAYER_${String(i).padStart(2, '0')}`,
            color: '#64748b',
            linetype: 'CONTINUOUS',
            lineweight: 0.25,
            visible: true,
            frozen: false,
            locked: false,
            printable: true,
          });
        }
        docPurge.document.layers = baseLayers;
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'purge-details-35.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(docPurge)),
        });
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 6000 });
        await waitRaf(page);

        await submitCli(page, '-PURGE');
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const detailsBtn = page.getByTestId('outcome-details-btn');
        await detailsBtn.waitFor({ state: 'visible', timeout: 2000 });
        // Wait 4s before opening Details so that 5s later (9s total) proves opening Details paused the 8s auto-dismiss.
        await page.waitForTimeout(4000);
        await detailsBtn.click();
        const details = page.getByTestId('outcome-details-list');
        await details.waitFor({ state: 'visible', timeout: 2000 });

        // 1) Details list owns pointer, cursor, text selection, and wheel (including at top/bottom bounds).
        const detailsPos = await boxCenter(details);
        const detailsHit = await hitAt(detailsPos.x, detailsPos.y);
        assert(!detailsHit.isCanvas && detailsHit.testId === 'outcome-details-list',
          `Details list must receive pointer hits instead of canvas: ${JSON.stringify(detailsHit)}`);
        const detailsMetrics = await details.evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            pe: cs.pointerEvents,
            userSelect: cs.userSelect,
            cursor: cs.cursor,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
          };
        });
        assert(detailsMetrics.pe === 'auto', `Details list pointer-events must be auto: ${JSON.stringify(detailsMetrics)}`);
        assert(detailsMetrics.userSelect === 'text', `Details list user-select must be text: ${JSON.stringify(detailsMetrics)}`);
        assert(detailsMetrics.cursor !== 'none', `Details list must show a visible cursor: ${JSON.stringify(detailsMetrics)}`);
        assert(detailsMetrics.scrollHeight > detailsMetrics.clientHeight + 20,
          `Expected scrollable 35-layer details list: ${JSON.stringify(detailsMetrics)}`);

        const camBeforeWheel = (await getActiveDoc(page)).camera;
        await page.mouse.move(detailsPos.x, detailsPos.y);
        await page.mouse.wheel(0, 120);
        await waitRaf(page);
        const scrollAfterDown = await details.evaluate((el) => el.scrollTop);
        const camAfterDown = (await getActiveDoc(page)).camera;
        assert(scrollAfterDown > 0, `Wheel down over details list must scroll it (scrollTop=${scrollAfterDown})`);
        assert(Math.abs(camAfterDown.zoom - camBeforeWheel.zoom) < 1e-6,
          `Wheel over details list must NOT zoom canvas (${camBeforeWheel.zoom} -> ${camAfterDown.zoom})`);

        // Scroll all the way to the bottom, then wheel down past the bottom -> canvas must still NOT zoom.
        await details.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await waitRaf(page);
        await page.mouse.wheel(0, 300);
        await waitRaf(page);
        const camAtBottom = (await getActiveDoc(page)).camera;
        assert(Math.abs(camAtBottom.zoom - camBeforeWheel.zoom) < 1e-6,
          `Wheel past bottom of details list must NOT zoom canvas (${camBeforeWheel.zoom} -> ${camAtBottom.zoom})`);

        // Scroll all the way back to the top, then wheel up past the top -> canvas must still NOT zoom.
        await details.evaluate((el) => { el.scrollTop = 0; });
        await waitRaf(page);
        await page.mouse.wheel(0, -300);
        await waitRaf(page);
        const camAtTop = (await getActiveDoc(page)).camera;
        assert(Math.abs(camAtTop.zoom - camBeforeWheel.zoom) < 1e-6,
          `Wheel past top of details list must NOT zoom canvas (${camBeforeWheel.zoom} -> ${camAtTop.zoom})`);

        // Drag to select text inside details list without triggering canvas selection box.
        const db = detailsPos.box;
        await page.mouse.move(db.x + 12, db.y + 12);
        await page.mouse.down();
        await page.mouse.move(db.x + Math.min(200, db.width - 16), db.y + 12, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        const selectedDetailsText = await page.evaluate(() => window.getSelection()?.toString() ?? '');
        assert(selectedDetailsText.trim().length > 3,
          `Dragging in details list must select text, got "${selectedDetailsText}"`);
        assert(!(await page.getByTestId('canvas-selection-box-banner').isVisible()),
          'Dragging inside details list must not open canvas selection box');

        // 2) While details are open, the rest of the bar (summary) still passes hits and wheel zoom to the canvas.
        const summaryPos = await boxCenter(bar.locator('.command-outcome-summary'));
        const summaryHitOpen = await hitAt(summaryPos.x, summaryPos.y);
        assert(summaryHitOpen.isCanvas,
          `Summary text must still pass hits to canvas while details are open: ${JSON.stringify(summaryHitOpen)}`);
        const zoomBeforeSummaryWheel = (await getActiveDoc(page)).camera.zoom;
        await page.mouse.move(summaryPos.x, summaryPos.y);
        await page.mouse.wheel(0, -240);
        await waitRaf(page);
        const zoomAfterSummaryWheel = (await getActiveDoc(page)).camera.zoom;
        assert(Math.abs(zoomAfterSummaryWheel - zoomBeforeSummaryWheel) > 1e-4,
          `Wheel over outcome summary must still zoom canvas while details are open (${zoomBeforeSummaryWheel} -> ${zoomAfterSummaryWheel})`);

        // 3) Ctrl+C with selected text in details list must NOT run COPYCLIP on drawing objects!
        await page.evaluate(() => {
          window.__DESK2D_TEST__.selectEntities?.(['ln-keep-1']);
        });
        await waitRaf(page);
        await page.evaluate(() => {
          const el = document.querySelector('[data-testid="outcome-details-list"]');
          if (!el || !el.firstChild) return;
          const range = document.createRange();
          range.setStart(el.firstChild, 0);
          range.setEnd(el.firstChild, Math.min(18, el.firstChild.textContent?.length ?? 0));
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        });
        const copyCountBefore = await page.evaluate(() => {
          const lines = [...document.querySelectorAll('.cli-log-line')].map((el) => el.textContent ?? '');
          return lines.filter((l) => /COPYCLIP|Copied \d+ object/i.test(l)).length;
        });
        await page.keyboard.press('Control+c');
        await waitRaf(page);
        const copyCountAfter = await page.evaluate(() => {
          const lines = [...document.querySelectorAll('.cli-log-line')].map((el) => el.textContent ?? '');
          return lines.filter((l) => /COPYCLIP|Copied \d+ object/i.test(l)).length;
        });
        assert(copyCountAfter === copyCountBefore,
          `Ctrl+C with text selected in details list must not copy drawing objects (${copyCountBefore} -> ${copyCountAfter})`);

        // 4) Keyboard scrolling in details list + Esc behavior preserved.
        await details.evaluate((el) => {
          window.getSelection()?.removeAllRanges();
          el.scrollTop = 0;
        });
        await details.focus();
        const purgeLogsBeforeSpace = await page.evaluate(() =>
          [...document.querySelectorAll('.cli-log-line')].filter((el) => /PURGE/i.test(el.textContent ?? '')).length,
        );
        await page.keyboard.press('ArrowDown');
        await page.waitForFunction(() => (document.querySelector('[data-testid="outcome-details-list"]')?.scrollTop ?? 0) > 0, null, { timeout: 4000 });
        await page.keyboard.press('Home');
        await page.waitForFunction(() => (document.querySelector('[data-testid="outcome-details-list"]')?.scrollTop ?? -1) === 0, null, { timeout: 4000 });
        await page.keyboard.press('PageDown');
        await page.waitForFunction(() => (document.querySelector('[data-testid="outcome-details-list"]')?.scrollTop ?? 0) > 0, null, { timeout: 4000 });
        await page.keyboard.press('Home');
        await page.waitForFunction(() => (document.querySelector('[data-testid="outcome-details-list"]')?.scrollTop ?? -1) === 0, null, { timeout: 4000 });
        await page.keyboard.press('Space');
        await page.waitForFunction(() => (document.querySelector('[data-testid="outcome-details-list"]')?.scrollTop ?? 0) > 0, null, { timeout: 4000 });
        const purgeLogsAfterSpace = await page.evaluate(() =>
          [...document.querySelectorAll('.cli-log-line')].filter((el) => /PURGE/i.test(el.textContent ?? '')).length,
        );
        assert(purgeLogsAfterSpace === purgeLogsBeforeSpace,
          `Space inside details list must not repeat -PURGE (${purgeLogsBeforeSpace} -> ${purgeLogsAfterSpace})`);
        await page.keyboard.press('End');
        await page.waitForFunction(() => {
          const el = document.querySelector('[data-testid="outcome-details-list"]');
          return Boolean(el && el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
        }, null, { timeout: 4000 });
        await page.keyboard.press('Home');
        await page.waitForFunction(() => (document.querySelector('[data-testid="outcome-details-list"]')?.scrollTop ?? -1) === 0, null, { timeout: 4000 });

        // Esc keeps committed PURGE Undo bar visible (same as today).
        await key('Escape');
        await page.waitForTimeout(150);
        assert(await bar.isVisible(), 'Esc must keep committed PURGE outcome bar visible');

        // 5) Auto-dismiss pauses while details are open (mouse far away on canvas), pauses while hovering buttons,
        //    and restarts the full 8s timer once details close and pointer leaves.
        const vpBox = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.move(vpBox.x + 30, vpBox.y + 30);
        await page.waitForTimeout(5500);
        assert(await bar.isVisible(), 'Outcome bar must stay open while details are expanded even after >8s with mouse away');

        // Close details via Hide button, then move mouse onto the (now-lower) Details button for 8.5s -> stays open.
        await detailsBtn.click();
        await details.waitFor({ state: 'detached', timeout: 2000 });
        const collapsedBtnPos = await boxCenter(detailsBtn);
        await page.mouse.move(collapsedBtnPos.x, collapsedBtnPos.y);
        await page.waitForTimeout(8500);
        assert(await bar.isVisible(), 'Outcome bar must stay open while mouse hovers its buttons');

        // Move mouse away onto canvas -> fresh 8s timer starts (still visible at 4s, gone by 10s).
        await page.mouse.move(vpBox.x + 30, vpBox.y + 30);
        await page.waitForTimeout(4000);
        assert(await bar.isVisible(), 'After closing details and leaving buttons, full 8s timer must restart (still visible at 4s)');
        await bar.waitFor({ state: 'detached', timeout: 7000 });

        return 'PURGE Details (35): mouse/wheel/edges, text selection, Ctrl+C guard, keyboard scroll, Esc, summary pass-through, and auto-dismiss pause/restart all passed';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Page/console errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }

    // Narrow viewport (720x640) with 50 long layer names + save notice (487aed7f3): details list must fit, scroll,
    // and never cover the save banner or its buttons.
    const narrow = await ctx.openWorkflowPage({ viewport: { width: 720, height: 640 }, enablePreview: false });
    try {
      const { page } = narrow;
      await ctx.startBlankViaRibbon(page);

      await recordStep('Canvas messages', 'Narrow 720x640: 50 long PURGE details + save banner do not overlap and stay scrollable', 'besked-detaljer-mus-01 narrow & save banner', async () => {
        const tabsBefore = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
        const docNarrow = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        docNarrow.document.name = 'narrow-save-banner-details-check';
        docNarrow.document.entities = [
          { id: 'ln-n1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
        ];
        const baseLayers = (docNarrow.document.layers || []).filter((l) => l.name === '0');
        for (let i = 1; i <= 50; i++) {
          baseLayers.push({
            name: `LONG_NARROW_UNUSED_ARCHITECTURAL_LAYER_${String(i).padStart(2, '0')}`,
            color: '#64748b',
            linetype: 'CONTINUOUS',
            lineweight: 0.25,
            visible: true,
            frozen: false,
            locked: false,
            printable: true,
          });
        }
        docNarrow.document.layers = baseLayers;
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'narrow-save-banner-details-check.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(docNarrow)),
        });
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 6000 });
        await waitRaf(page);

        // Trigger plain browser download save so the save banner (file-notice) is visible with Download verified / Not yet.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
        await Promise.all([
          page.waitForEvent('download', { timeout: 8000 }),
          page.getByTestId('cli-input').press('Control+s'),
        ]);
        const saveBanner = page.getByTestId('file-notice');
        const verifiedBtn = page.getByTestId('file-notice-download-verified');
        await verifiedBtn.waitFor({ state: 'visible', timeout: 6000 });

        await submitCli(page, '-PURGE');
        const nBar = page.getByTestId('command-outcome-bar');
        await nBar.waitFor({ state: 'visible', timeout: 4000 });
        await page.getByTestId('outcome-details-btn').click();
        const nDetails = page.getByTestId('outcome-details-list');
        await nDetails.waitFor({ state: 'visible', timeout: 2000 });
        await waitRaf(page);
        await waitRaf(page);

        const layout = await page.evaluate(() => {
          const barEl = document.querySelector('[data-testid="command-outcome-bar"]');
          const detEl = document.querySelector('[data-testid="outcome-details-list"]');
          const noticeEl = document.querySelector('[data-testid="file-notice"]');
          const btnEl = document.querySelector('[data-testid="file-notice-download-verified"]');
          const br = barEl.getBoundingClientRect();
          const dr = detEl.getBoundingClientRect();
          const nr = noticeEl.getBoundingClientRect();
          const vr = btnEl.getBoundingClientRect();
          const topAtBtn = document.elementFromPoint(vr.left + vr.width / 2, vr.top + vr.height / 2);
          const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          return {
            vw: window.innerWidth,
            vh: window.innerHeight,
            bar: { left: br.left, top: br.top, right: br.right, bottom: br.bottom },
            details: { left: dr.left, top: dr.top, right: dr.right, bottom: dr.bottom, scrollH: detEl.scrollHeight, clientH: detEl.clientHeight },
            notice: { left: nr.left, top: nr.top, right: nr.right, bottom: nr.bottom },
            barOverlapsNotice: overlaps(br, nr),
            detailsOverlapsNotice: overlaps(dr, nr),
            verifiedBtnReachable: Boolean(topAtBtn && btnEl.contains(topAtBtn)),
          };
        });
        assert(layout.bar.left >= 0 && layout.bar.right <= layout.vw + 1 && layout.bar.top >= 0 && layout.bar.bottom <= layout.vh + 1,
          `Narrow outcome bar clipped outside 720x640 viewport: ${JSON.stringify(layout)}`);
        assert(!layout.barOverlapsNotice && !layout.detailsOverlapsNotice,
          `Outcome bar / details must not overlap save banner at 720x640: ${JSON.stringify(layout)}`);
        assert(layout.verifiedBtnReachable,
          `Save banner "Download verified" button must stay uncovered: ${JSON.stringify(layout)}`);
        assert(layout.details.scrollH > layout.details.clientH + 40,
          `50 long layers must scroll in narrow viewport: ${JSON.stringify(layout.details)}`);

        // Wheel scroll works cleanly in narrow viewport without zooming canvas.
        const narrowZoomBefore = (await getActiveDoc(page)).camera.zoom;
        await page.mouse.move(
          (layout.details.left + layout.details.right) / 2,
          (layout.details.top + layout.details.bottom) / 2,
        );
        await page.mouse.wheel(0, 140);
        await waitRaf(page);
        const narrowScroll = await nDetails.evaluate((el) => el.scrollTop);
        const narrowZoomAfter = (await getActiveDoc(page)).camera.zoom;
        assert(narrowScroll > 0, `Narrow details list must scroll on wheel (scrollTop=${narrowScroll})`);
        assert(Math.abs(narrowZoomAfter - narrowZoomBefore) < 1e-6,
          `Narrow details wheel must not zoom canvas (${narrowZoomBefore} -> ${narrowZoomAfter})`);

        // Clicking Download verified on the save banner succeeds cleanly while details are open.
        await verifiedBtn.click();
        await verifiedBtn.waitFor({ state: 'detached', timeout: 3000 });
        return 'Narrow 720x640: 50 long details fit, scroll without zooming, and never overlap the save banner or its buttons';
      });

      assert(narrow.guards.telemetry.pageErrors.length === 0 && narrow.guards.telemetry.consoleErrors.length === 0,
        `Narrow viewport page/console errors: ${[...narrow.guards.telemetry.pageErrors, ...narrow.guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await narrow.context.close();
    }
  },
};
