// Suite 08 · 8.G[gcsmooth_conflict_ctrlz] — Real-mouse L3 verification for:
// A. GCSMOOTH local tangent & curvature continuity + shared-endpoint selection (mm, inches, GCFIX, Undo/Redo, .f2d)
// B. Ctrl+Z on open CLI questions (CONSTRAINT_RESOLVE, DELCONSTRAINT confirm) without losing the previous step,
//    while mid-drawing Ctrl+Z (LINE) keeps working as before.
const near = (a, b, eps = 1e-3) => typeof a === 'number' && Math.abs(a - b) <= eps;

export default {
  id: 'gcsmooth_conflict_ctrlz',
  title: 'GCSMOOTH shared endpoint & local spline shaping (mm/in/GCFIX/Undo/Redo/.f2d) + Ctrl+Z on open CLI prompts',
  commands: ['GCSMOOTH', 'GCFIX', 'DCHORIZ', 'DELCONSTRAINT', 'UNITSWITCH'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const escapeAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const ribbonParam = async (cmd) => {
      await clickRibbonTab(page, 'Parametric');
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, cmd, { timeout: 4000 });
      await waitRaf(page);
    };
    const pressCtrlZ = async () => {
      await page.locator('[data-testid="cad-viewport"]').hover();
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };
    const pressCtrlY = async () => {
      await page.locator('[data-testid="cad-viewport"]').hover();
      await page.keyboard.press('Control+y');
      await waitRaf(page);
    };

    const drawK1Scene = async () => {
      await escapeAll();
      await ctx.startBlankViaRibbon(page);
      // Draw horizontal line (140,85)-(185,85) and CV spline [(185,85),(200,115),(230,70),(255,98)]
      await submitCli(page, 'LINE');
      await submitCli(page, '140,85');
      await submitCli(page, '185,85');
      await submitCli(page, '');
      await submitCli(page, 'SPLINECV');
      await submitCli(page, '185,85');
      await submitCli(page, '200,115');
      await submitCli(page, '230,70');
      await submitCli(page, '255,98');
      await submitCli(page, '');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '120,40');
      await submitCli(page, '280,140');
      await escapeAll();
      await waitRaf(page);
    };

    try {
      await recordStep(
        'A1: GCSMOOTH mid-line click uses shared endpoint & local shaping + Undo/Redo',
        'Parametric > GCSMOOTH > click left/middle of line > click spline > Ctrl+Z > Ctrl+Y',
        'Junction stays at (185,85), tangent horizontal, curvature 0, far end (255,98) untouched; 1x Undo & Redo work',
        async () => {
          await drawK1Scene();
          const beforeDoc = await getActiveDoc(page);
          const origSp = beforeDoc.entities.find((e) => e.type === 'spline');
          assert(origSp && origSp.points.length === 4, 'Expected 4-CV spline before GCSMOOTH');

          await ribbonParam('GCSMOOTH');
          // Click on the LEFT half of the horizontal line (closer to x=140 than x=185!)
          await clickWorld(152, 85);
          // Click on the spline curve at t=0.5: (216.25, 92.25)
          await clickWorld(216.25, 92.25);
          await escapeAll();

          const afterDoc = await getActiveDoc(page);
          const ln = afterDoc.entities.find((e) => e.type === 'line');
          const sp = afterDoc.entities.find((e) => e.type === 'spline');
          const con = (afterDoc.constraints ?? []).find((c) => c.kind === 'smooth');
          assert(con && con.pointIndices?.[0] === 1 && con.pointIndices?.[1] === 0, `Expected pointIndices [1,0], got ${JSON.stringify(con?.pointIndices)}`);
          assert(near(ln.p1.x, 140) && near(ln.p2.x, 185) && near(ln.p2.y, 85), `Line moved: ${JSON.stringify(ln)}`);
          assert(near(sp.points[0].x, 185) && near(sp.points[0].y, 85), `Junction moved: ${JSON.stringify(sp.points[0])}`);
          assert(sp.points[1].x > 185 && near(sp.points[1].y, 85), `Tangent CV not horizontal right: ${JSON.stringify(sp.points[1])}`);
          assert(near(sp.points[2].y, 85), `Curvature CV not G2 flat: ${JSON.stringify(sp.points[2])}`);
          assert(near(sp.points[3].x, 255) && near(sp.points[3].y, 98), `Far end moved/rotated: ${JSON.stringify(sp.points[3])}`);

          // One Ctrl+Z restores original spline & removes constraint; Ctrl+Y reapplies
          await pressCtrlZ();
          const undoneDoc = await getActiveDoc(page);
          const undoneSp = undoneDoc.entities.find((e) => e.type === 'spline');
          assert((undoneDoc.constraints ?? []).length === 0, 'Ctrl+Z should remove GCSMOOTH constraint');
          assert(near(undoneSp.points[1].y, 115), `Ctrl+Z did not restore CV1: ${JSON.stringify(undoneSp.points[1])}`);

          await pressCtrlY();
          const redoneDoc = await getActiveDoc(page);
          const redoneSp = redoneDoc.entities.find((e) => e.type === 'spline');
          assert((redoneDoc.constraints ?? []).some((c) => c.kind === 'smooth'), 'Ctrl+Y should restore GCSMOOTH');
          assert(near(redoneSp.points[1].y, 85) && near(redoneSp.points[3].y, 98), 'Ctrl+Y did not restore smooth spline');
          return 'Shared junction kept, local G1+G2 shaping, far end untouched, 1x Undo + Redo verified';
        },
      );

      await recordStep(
        'A2: GCSMOOTH reverse order (Spline then Line), GCFIX + inches + .f2d save/reopen',
        'GCFIX line end > GCSMOOTH spline then line > UNITSWITCH in > Save As .f2d > Open',
        'Reverse selection order shapes spline locally, locked point stays fixed, survives inches & .f2d round-trip',
        async () => {
          await page.evaluate(() => {
            Object.defineProperty(window, 'showSaveFilePicker', {
              configurable: true,
              value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
            });
          });
          await drawK1Scene();
          // Lock the line's left end with GCFIX
          await ribbonParam('GCFIX');
          await clickWorld(141, 85);
          await escapeAll();

          // Apply GCSMOOTH clicking SPLINE first, then LEFT half of LINE second
          await ribbonParam('GCSMOOTH');
          await clickWorld(216.25, 92.25);
          await clickWorld(152, 85);
          await escapeAll();

          let doc = await getActiveDoc(page);
          let ln = doc.entities.find((e) => e.type === 'line');
          let sp = doc.entities.find((e) => e.type === 'spline');
          assert(near(ln.p1.x, 140) && near(ln.p1.y, 85) && near(ln.p2.x, 185) && near(ln.p2.y, 85), 'Line must stay horizontal & fixed');
          assert(near(sp.points[0].x, 185) && near(sp.points[1].y, 85) && near(sp.points[3].x, 255) && near(sp.points[3].y, 98),
            `Reverse order spline mismatch: ${JSON.stringify(sp.points)}`);

          // Switch units to inches and verify constraints & geometry survive
          await submitCli(page, 'UNITSWITCH');
          await submitCli(page, 'IN');
          await waitRaf(page);
          doc = await getActiveDoc(page);
          assert(doc.settings.units === 'in', `Expected inches, got ${doc.settings.units}`);
          sp = doc.entities.find((e) => e.type === 'spline');
          assert(near(sp.points[0].x, 185 / 25.4, 1e-2) && near(sp.points[1].y, 85 / 25.4, 1e-2),
            `Inches spline mismatch: ${JSON.stringify(sp.points)}`);

          // Save as .f2d and reopen
          const cli = page.getByTestId('cli-input');
          await cli.press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('gcsmooth-in');
          await page.getByTestId('save-as-fmt-f2d').click();
          await page.getByTestId('save-as-confirm-btn').click();
          await page.waitForFunction(() => /^gcsmooth-in\.f2d(?! \*)/.test(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? ''), null, { timeout: 8000 });
          const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await (await (await navigator.storage.getDirectory()).getFileHandle('gcsmooth-in.f2d')).getFile()).arrayBuffer())));
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name: 'gcsmooth-reopened.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
          await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith('gcsmooth-reopened'), null, { timeout: 15000 });
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 2, null, { timeout: 8000 });
          const reopened = await getActiveDoc(page);
          const reSp = reopened.entities.find((e) => e.type === 'spline');
          assert(reopened.settings.units === 'in', 'Reopened f2d should stay in inches');
          assert((reopened.constraints ?? []).some((c) => c.kind === 'smooth'), 'Reopened f2d should keep smooth constraint');
          assert(near(reSp.points[0].x, 185 / 25.4, 1e-2) && near(reSp.points[3].x, 255 / 25.4, 1e-2), 'Reopened f2d spline points mismatch');
          return 'Reverse order, GCFIX point lock, inches conversion, and .f2d round-trip verified';
        },
      );

      await recordStep(
        'B1: Ctrl+Z while CONSTRAINT_RESOLVE is open only closes the conflict prompt; next Ctrl+Z undoes normally',
        'LINE > DCHORIZ 100 > CIRCLE R=8 > DCHORIZ 80 (conflict) > Ctrl+Z > Ctrl+Z > Ctrl+Y',
        '1st Ctrl+Z closes CONSTRAINT_RESOLVE keeping the R=8 circle; 2nd Ctrl+Z removes circle; Ctrl+Y restores it',
        async () => {
          await escapeAll();
          await ctx.startBlankViaRibbon(page);
          await submitCli(page, 'LINE');
          await submitCli(page, '10,10');
          await submitCli(page, '110,10');
          await submitCli(page, '');
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'W');
          await submitCli(page, '-10,-20');
          await submitCli(page, '150,80');
          await escapeAll();

          // Apply DCHORIZ = 100 on the line via Ribbon + real mouse click
          await ribbonParam('DCHORIZ');
          await clickWorld(60, 10);
          await submitCli(page, '100');
          await escapeAll();

          // Draw a valid next step: CIRCLE R=8
          await submitCli(page, 'CIRCLE');
          await submitCli(page, '60,45');
          await submitCli(page, '8');
          await escapeAll();
          let doc = await getActiveDoc(page);
          assert(doc.entities.length === 2 && doc.entities.some((e) => e.type === 'circle'), 'Expected line + circle before conflict');
          const depthBeforeConflict = (await summary()).undoDepth;

          // Trigger over-constrained conflict DCHORIZ = 80 on the same line
          await ribbonParam('DCHORIZ');
          await clickWorld(60, 10);
          await submitCli(page, '80');
          await page.waitForFunction(
            () => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CONSTRAINT_RESOLVE',
            null,
            { timeout: 4000 },
          );

          // 1st Ctrl+Z: MUST ONLY close CONSTRAINT_RESOLVE, keeping the R=8 circle intact!
          await pressCtrlZ();
          const afterFirstZ = await summary();
          doc = await getActiveDoc(page);
          assert(afterFirstZ.activeCommand === null, `Expected CONSTRAINT_RESOLVE closed, got ${afterFirstZ.activeCommand?.name}`);
          assert(doc.entities.length === 2 && doc.entities.some((e) => e.type === 'circle'),
            `1st Ctrl+Z during CONSTRAINT_RESOLVE must NOT undo the previous circle (entities=${doc.entities.length})`);
          assert(afterFirstZ.undoDepth === depthBeforeConflict,
            `1st Ctrl+Z must not pop undo stack (before=${depthBeforeConflict}, after=${afterFirstZ.undoDepth})`);

          // 2nd Ctrl+Z: undoes the R=8 circle as normal
          await pressCtrlZ();
          doc = await getActiveDoc(page);
          assert(doc.entities.length === 1 && !doc.entities.some((e) => e.type === 'circle'),
            `2nd Ctrl+Z should undo the circle (entities=${doc.entities.length})`);

          // Ctrl+Y: Redo brings the R=8 circle back
          await pressCtrlY();
          doc = await getActiveDoc(page);
          assert(doc.entities.length === 2 && doc.entities.some((e) => e.type === 'circle'),
            `Ctrl+Y should restore the circle (entities=${doc.entities.length})`);
          return '1st Ctrl+Z closed CONSTRAINT_RESOLVE without losing circle; 2nd Ctrl+Z undid circle; Ctrl+Y restored it';
        },
      );

      await recordStep(
        'B2: Ctrl+Z on DELCONSTRAINT confirmation prompt + mid-drawing LINE Ctrl+Z still works as before',
        'DELCONSTRAINT confirm > Ctrl+Z (closes prompt only) + LINE 2 points > Ctrl+Z (undoes last vertex only)',
        'DELCONSTRAINT confirm closes without undoing; mid-drawing LINE Ctrl+Z steps back one point',
        async () => {
          await escapeAll();
          await ctx.startBlankViaRibbon(page);
          await submitCli(page, 'LINE');
          await submitCli(page, '0,0');
          await submitCli(page, '100,0');
          await submitCli(page, '');
          await submitCli(page, 'SELECTALL');
          await submitCli(page, 'GCHORIZONTAL');
          await submitCli(page, 'DCHORIZ');
          await submitCli(page, '100');
          await escapeAll();
          await submitCli(page, 'CIRCLE');
          await submitCli(page, '50,40');
          await submitCli(page, '10');
          await escapeAll();

          // Open DELCONSTRAINT confirmation prompt (select line with 2 constraints -> asks Yes, delete 2 / Cancel)
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'W');
          await submitCli(page, '-20,-20');
          await submitCli(page, '130,80');
          await escapeAll();
          await clickWorld(50, 0);
          await ribbonParam('DELCONSTRAINT');
          await page.waitForFunction(
            () => {
              const ac = window.__DESK2D_TEST__.getStateSummary().activeCommand;
              return ac?.name === 'DELCONSTRAINT' && ac?.mode === 'CONFIRM';
            },
            null,
            { timeout: 4000 },
          );

          // 1st Ctrl+Z only closes DELCONSTRAINT confirm, circle and 2 constraints stay intact
          await pressCtrlZ();
          let doc = await getActiveDoc(page);
          assert((await summary()).activeCommand === null, 'DELCONSTRAINT confirm should close on Ctrl+Z');
          assert(doc.entities.length === 2 && (doc.constraints ?? []).length === 2,
            `Ctrl+Z on DELCONSTRAINT confirm must not undo previous step (ents=${doc.entities.length}, cons=${(doc.constraints ?? []).length})`);

          // Mid-drawing LINE with 2 placed points: Ctrl+Z undoes last segment/point inside LINE
          await submitCli(page, 'LINE');
          await submitCli(page, '0,20');
          await submitCli(page, '40,20');
          await pressCtrlZ();
          const midLine = await summary();
          assert(midLine.activeCommand?.name === 'LINE', `Expected LINE to stay active after mid-draw Ctrl+Z, got ${midLine.activeCommand?.name}`);
          await escapeAll();
          return 'DELCONSTRAINT confirm closed cleanly without undo; mid-drawing LINE Ctrl+Z kept LINE active';
        },
      );

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
