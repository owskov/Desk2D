// scale-reference-01: SCALE Reference measures old length between two points (including base point),
// accepts numeric new length, single click from base point, or Points (P) two-point new length,
// shows clear prompt + cursor readout + live preview, refuses identical points without exiting,
// and supports Copy (C), in-command Ctrl+Z step-undo, and Danish UI.
export default {
  id: 'scale_reference',
  title: 'SCALE Reference measures old/new length between two points with clear cursor guidance and step undo',
  commands: ['SCALE'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const close = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;
    const lenOf = (l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);

    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 1920, height: 1080 },
    ]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const entities = async () => (await getActiveDoc(page)).entities;
      const key = async (k) => {
        await page.keyboard.press(k);
        await waitRaf(page);
      };
      const move = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
      };
      const click = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const tool = async (name) => {
        await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${name}"]`).first().click();
        await waitRaf(page);
      };
      const chip = async (re) => {
        await page.locator('.cli-opt-chip', { hasText: re }).first().click();
        await waitRaf(page);
      };

      try {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['LINE', '100,50', '190,50', '', 'LINE', '300,10', '300,210', '', 'ZOOM', 'W', '-40,-40', '460,260']) {
          await submitCli(page, c);
        }
        await key('Escape');

        // 1. 2-point old length away from base point -> typed new length 200
        await ctx.recordStep('SCALE Reference 2-point', `away from base (${viewport.width})`, '90 mm edge scaled to 200 mm', async () => {
          const depth = (await summary()).undoDepth;
          await tool('SCALE');
          await click(145, 50);
          await key('Enter');
          await click(0, 0);
          const basePt = (await summary()).activeCommand?.points?.[0];
          assert(basePt && close(basePt.x, 0, 1.5) && close(basePt.y, 0, 1.5), 'Base point near (0,0): ' + JSON.stringify(basePt));
          await chip(/^Reference$/i);
          assert((await summary()).activeCommand?.mode === 'REF_BASE', 'Expected REF_BASE');

          await move(100, 50);
          assert(await page.getByTestId('scale-ref-cursor-hint').isVisible(), 'Expected cursor hint in REF_BASE');
          await click(100, 50);
          assert((await summary()).activeCommand?.mode === 'REF_SECOND', '1st click must enter REF_SECOND, not scale');

          await move(190, 50);
          assert(await page.getByTestId('scale-ref-hud-label').isVisible(), 'Expected cursor HUD label in REF_SECOND');
          await click(190, 50);
          const refNew = (await summary()).activeCommand;
          assert(refNew?.mode === 'REF_NEW', '2nd click must enter REF_NEW');
          assert(refNew.prompt.includes('Ref=90'), 'Prompt must show measured Ref=90: ' + refNew.prompt);
          assert(await page.locator('.cli-opt-chip', { hasText: /^Points$/i }).isVisible(), 'Points chip must appear in REF_NEW');

          await move(150, 50);
          const hudLabel = await page.getByTestId('scale-ref-hud-label').innerText();
          assert(hudLabel.includes('Ref 90'), 'Cursor HUD must show measured Ref 90: ' + hudLabel);

          await submitCli(page, '200');
          assert(!(await summary()).activeCommand, 'SCALE must finish after new length');
          const ln = (await entities())[0];
          const f = 200 / 90;
          const expX = basePt.x + (100 - basePt.x) * f;
          const expY = basePt.y + (50 - basePt.y) * f;
          assert(close(lenOf(ln), 200, 0.05), 'Expected 200 mm line, got ' + lenOf(ln));
          assert(close(ln.p1.x, expX, 0.05) && close(ln.p1.y, expY, 0.05), 'Unexpected scaled origin: ' + JSON.stringify(ln.p1) + ' expected ' + JSON.stringify({ expX, expY }));

          await key('Control+z');
          assert((await summary()).undoDepth === depth, 'Undo depth must return to original');
          assert(close(lenOf((await entities())[0]), 90, 0.01), 'Ctrl+Z must restore 90 mm line');
          return '90 mm -> 200 mm exact, cursor hint & HUD verified, 1 Undo restores';
        });

        // 2. 1st point = base point, duplicate point rejected, Points (P) 2-point new length
        await ctx.recordStep('SCALE Reference Points', `base point + P (${viewport.width})`, 'Base click ok, duplicate refused, P measures 200 mm', async () => {
          await click(145, 50);
          await tool('SCALE');
          await click(100, 50); // base point = left end of line
          await chip(/^Reference$/i);
          await click(100, 50); // clicking base point itself is allowed
          assert((await summary()).activeCommand?.mode === 'REF_SECOND', 'Clicking base point must be allowed');

          // Identical 2nd point must be refused while staying in REF_SECOND
          await click(100, 50);
          assert((await summary()).activeCommand?.mode === 'REF_SECOND', 'Duplicate point must stay in REF_SECOND');

          await click(190, 50);
          assert((await summary()).activeCommand?.mode === 'REF_NEW', 'Valid 2nd point must enter REF_NEW');
          await chip(/^Points$/i);
          assert((await summary()).activeCommand?.mode === 'REF_NEW_FIRST', 'Points chip must enter REF_NEW_FIRST');
          await move(300, 10);
          assert((await page.getByTestId('scale-ref-cursor-hint').innerText()).includes('Ref 90'), 'REF_NEW_FIRST hint must show Ref 90');

          await click(300, 10);
          assert((await summary()).activeCommand?.mode === 'REF_NEW_SECOND', '1st new point must enter REF_NEW_SECOND');
          await click(300, 210); // 200 mm vertical span
          assert(!(await summary()).activeCommand, 'SCALE Points must finish on 2nd point');

          const ln = (await entities())[0];
          assert(close(ln.p1.x, 100, 0.05) && close(ln.p1.y, 50, 0.05), 'Anchor at (100,50) must stay fixed: ' + JSON.stringify(ln.p1));
          assert(close(lenOf(ln), 200, 0.05), 'Expected exact 200 mm line via Points + OSNAP, got ' + lenOf(ln));

          await key('Control+z');
          assert(close(lenOf((await entities())[0]), 90, 0.01), 'Ctrl+Z restores after Points');
          return 'Base click ok, duplicate refused, Points (P) scaled to 200 mm';
        });

        // 3. Copy (C) + in-command Ctrl+Z step-undo
        await ctx.recordStep('SCALE Reference Copy & Undo', `step undo (${viewport.width})`, 'Ctrl+Z steps back inside SCALE without leaving', async () => {
          const depth = (await summary()).undoDepth;
          await click(145, 50);
          await tool('SCALE');
          await click(100, 50);
          await chip(/^Copy$/i);
          await chip(/^Reference$/i);
          await click(100, 50);
          assert((await summary()).activeCommand?.mode === 'REF_SECOND', 'In REF_SECOND');

          await key('Control+z');
          assert((await summary()).activeCommand?.mode === 'REF_BASE', 'Ctrl+Z must step back from REF_SECOND to REF_BASE');
          assert((await summary()).undoDepth === depth, 'In-command Ctrl+Z must not touch drawing undo stack');

          await click(100, 50);
          await click(190, 50);
          assert((await summary()).activeCommand?.mode === 'REF_NEW', 'Back in REF_NEW');
          await chip(/^Points$/i);
          assert((await summary()).activeCommand?.mode === 'REF_NEW_FIRST', 'In REF_NEW_FIRST');
          await key('Control+z');
          assert((await summary()).activeCommand?.mode === 'REF_NEW', 'Ctrl+Z must step back from REF_NEW_FIRST to REF_NEW');

          await submitCli(page, '180');
          const ents = await entities();
          assert(ents.length === 3, 'Copy mode must preserve original + guide and add scaled copy');
          assert(close(lenOf(ents[0]), 90, 0.05) && close(lenOf(ents[2]), 180, 0.05), 'Expected 90 mm + 180 mm copy');
          await key('Control+z');
          assert((await entities()).length === 2, 'Undo removes copy');
          return 'In-command Ctrl+Z + Copy mode verified';
        });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
