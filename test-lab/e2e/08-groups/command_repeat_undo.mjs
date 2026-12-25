// In-command Ctrl+Z, U, Undo button, and Ctrl+Y across repeating commands (FILLET, TRIM, OFFSET, COPY, LINE),
// plus text-input native Ctrl+Z and open-dialog isolation (fortryd-i-kommando-01).
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;

export default {
  id: 'command_repeat_undo',
  title: 'Ctrl+Z, U, and Undo button undo the last step inside repeating commands and keep options; Ctrl+Y redoes cleanly',
  commands: ['FILLET', 'TRIM', 'OFFSET', 'COPY', 'LINE', 'U', 'REDO'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1440, height: 900 },
      enablePreview: false,
    });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => {
      await page.keyboard.press(k);
      await waitRaf(page);
    };
    const click = async (x, y) => {
      const pos = await worldToPagePoint(page, x, y);
      await page.mouse.move(pos.x, pos.y, { steps: 3 });
      await waitRaf(page);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);
      // Draw a synthetic L-corner (0,0)-(100,0) and (100,0)-(100,100) plus a cross line for TRIM
      for (const seg of [
        ['0,0', '100,0'],
        ['100,0', '100,100'],
        ['50,-30', '50,30'],
      ]) {
        for (const input of ['LINE', seg[0], seg[1], '']) await submitCli(page, input);
      }
      for (const input of ['ZOOM', 'W', '-40,-60', '180,140']) await submitCli(page, input);
      await waitRaf(page);

      await recordStep(
        'FILLET Ctrl+Z, Ctrl+Y, Undo button, and U stay in FILLET (K3)',
        'FILLET R=5 > corner > Ctrl+Z > Ctrl+Y > Undo button > 2nd Ctrl+Z > R 10 > corner > U',
        'Every undo/redo keeps FILLET active with radius; R and 10 work immediately without Unknown command',
        async () => {
          const depth0 = (await summary()).undoDepth;
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Fillet$/i);
          await submitCli(page, 'R');
          await submitCli(page, '5');
          await click(80, 0);
          await click(100, 50);

          let doc = await getActiveDoc(page);
          let arcs = doc.entities.filter((e) => e.type === 'arc');
          assert(arcs.length === 1 && near(arcs[0].radius, 5), `Expected R=5 fillet arc, got ${JSON.stringify(arcs)}`);
          assert((await summary()).undoDepth === depth0 + 1, 'Expected +1 undo step after fillet');
          assert((await summary()).activeCommand?.name === 'FILLET', 'FILLET must stay active after rounding');

          // 1. Ctrl+Z undoes fillet and stays in FILLET
          await key('Control+z');
          doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'arc').length === 0, 'Ctrl+Z must undo fillet arc');
          assert((await summary()).activeCommand?.name === 'FILLET', 'Ctrl+Z must keep FILLET active');
          assert((await summary()).undoDepth === depth0 && (await summary()).redoDepth === 1, 'History depth after Ctrl+Z mismatch');

          // 2. Ctrl+Y immediately redoes fillet and keeps FILLET active
          await key('Control+y');
          doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'arc').length === 1, 'Ctrl+Y must redo fillet arc');
          assert((await summary()).activeCommand?.name === 'FILLET', 'Ctrl+Y must keep FILLET active');
          assert((await summary()).undoDepth === depth0 + 1 && (await summary()).redoDepth === 0, 'History depth after Ctrl+Y mismatch');

          // 3. Quick Access Undo button undoes fillet and keeps FILLET active
          await page.getByTestId('ribbon-undo').click();
          await waitRaf(page);
          doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'arc').length === 0, 'Undo button must undo fillet arc');
          assert((await summary()).activeCommand?.name === 'FILLET', 'Undo button must keep FILLET active');

          // 4. Second Ctrl+Z with nothing left in FILLET must NOT undo earlier drawing lines
          await key('Control+z');
          const sEmpty = await summary();
          assert(sEmpty.activeCommand?.name === 'FILLET', '0-step Ctrl+Z must stay in FILLET');
          assert(sEmpty.undoDepth === depth0, '0-step Ctrl+Z must not undo drawing before FILLET');
          assert((sEmpty.lastLogs || []).some((l) => /FILLET:.*Nothing to undo/i.test(l)), `Expected nothing-to-undo notice, got ${JSON.stringify(sEmpty.lastLogs?.slice(-3))}`);

          // 5. Immediately type R then 10 (the exact K3 failure) and round corner with R=10
          await submitCli(page, 'R');
          await submitCli(page, '10');
          const logsAfterR = (await summary()).lastLogs || [];
          assert(!logsAfterR.some((l) => /Unknown command/i.test(l)), `R/10 triggered Unknown command: ${JSON.stringify(logsAfterR.slice(-4))}`);
          await click(80, 0);
          await click(100, 50);
          doc = await getActiveDoc(page);
          arcs = doc.entities.filter((e) => e.type === 'arc');
          assert(arcs.length === 1 && near(arcs[0].radius, 10), `Expected R=10 fillet arc, got ${JSON.stringify(arcs)}`);

          // 6. Typed U undoes R=10 fillet and stays in FILLET
          await submitCli(page, 'U');
          doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'arc').length === 0, 'Typed U must undo fillet arc');
          assert((await summary()).activeCommand?.name === 'FILLET', 'Typed U must keep FILLET active');
          assert((await summary()).undoDepth === depth0 && (await summary()).redoDepth === 1, 'Typed U must leave clean undo/redo depths');

          await key('Escape');
          return 'FILLET Ctrl+Z, Ctrl+Y, Undo button, 0-step guard, R=10 continuation, and typed U verified';
        },
      );

      await recordStep(
        'TRIM, OFFSET, and COPY stay active on Ctrl+Z and U with clean Redo',
        'TRIM > Ctrl+Z > Ctrl+Y > U; OFFSET Dist=15 > Ctrl+Z > Ctrl+Y; COPY x2 > Ctrl+Z > U',
        'Each repeating command keeps its tool and options across Undo/Redo and protects pre-command history',
        async () => {
          // TRIM
          const dTrim = (await summary()).undoDepth;
          await submitCli(page, 'TRIM');
          await click(25, 0);
          assert((await summary()).undoDepth === dTrim + 1, 'TRIM should push 1 undo step');
          await key('Control+z');
          assert((await summary()).activeCommand?.name === 'TRIM' && (await summary()).undoDepth === dTrim, 'Ctrl+Z in TRIM must undo and stay in TRIM');
          await key('Control+y');
          assert((await summary()).activeCommand?.name === 'TRIM' && (await summary()).undoDepth === dTrim + 1, 'Ctrl+Y in TRIM must redo and stay in TRIM');
          await submitCli(page, 'U');
          assert((await summary()).activeCommand?.name === 'TRIM' && (await summary()).undoDepth === dTrim, 'U in TRIM must undo and stay in TRIM');
          await key('Control+z');
          assert((await summary()).activeCommand?.name === 'TRIM' && (await summary()).undoDepth === dTrim, '0-step Ctrl+Z in TRIM must not alter prior drawing');
          await key('Escape');

          // OFFSET
          const dOff = (await summary()).undoDepth;
          await submitCli(page, 'OFFSET');
          await submitCli(page, '15');
          await click(25, 0);
          await click(25, -20);
          assert((await summary()).undoDepth === dOff + 1, 'OFFSET should push 1 undo step');
          await key('Control+z');
          const sOff = await summary();
          assert(sOff.activeCommand?.name === 'OFFSET' && sOff.undoDepth === dOff, 'Ctrl+Z in OFFSET must undo and stay in OFFSET');
          assert(/15/.test(sOff.activeCommand?.prompt ?? ''), `OFFSET must keep Dist=15, got ${sOff.activeCommand?.prompt}`);
          await key('Escape');

          // COPY
          const dCopy = (await summary()).undoDepth;
          await submitCli(page, 'COPY');
          await click(50, 20);
          await submitCli(page, '');
          await click(50, 0); // base
          await click(70, 0); // copy 1
          await click(90, 0); // copy 2
          assert((await summary()).undoDepth === dCopy + 2, 'COPY x2 should push 2 undo steps');
          await key('Control+z');
          assert((await summary()).activeCommand?.name === 'COPY' && (await summary()).undoDepth === dCopy + 1, 'Ctrl+Z in COPY must undo copy 2 and stay in COPY');
          await submitCli(page, 'U');
          assert((await summary()).activeCommand?.name === 'COPY' && (await summary()).undoDepth === dCopy, 'U in COPY must undo copy 1 and stay in COPY');
          await key('Escape');
          return 'TRIM, OFFSET (Dist=15), and COPY x2 in-command Undo/Redo verified';
        },
      );

      await recordStep(
        'Text inputs keep native Ctrl+Z and open dialogs are unaffected',
        'Type into CLI input inside FILLET + press Ctrl+Z; open Settings dialog + press Ctrl+Z',
        'Neither text-field Ctrl+Z nor modal-dialog Ctrl+Z alters drawing history or closes dialog',
        async () => {
          const depth0 = (await summary()).undoDepth;
          await submitCli(page, 'FILLET');
          await submitCli(page, 'R');
          await submitCli(page, '8');
          await click(80, 0);
          await click(100, 50);
          assert((await summary()).undoDepth === depth0 + 1, 'Fillet should be committed before text-input test');

          // Focus CLI input and type text (non-empty -> blockedByInput = true)
          const cli = page.getByTestId('cli-input');
          await cli.click();
          await page.keyboard.type('123');
          await key('Control+z');
          assert((await summary()).undoDepth === depth0 + 1, 'Ctrl+Z in non-empty CLI text input must NOT undo fillet');
          assert((await summary()).activeCommand?.name === 'FILLET', 'FILLET must stay active after text-input Ctrl+Z');
          await cli.fill('');
          await key('Escape');

          // Open Settings modal dialog and press Ctrl+Z -> must not touch drawing or close dialog
          const depthBeforeModal = (await summary()).undoDepth;
          await submitCli(page, 'OPTIONS');
          await page.waitForSelector('.modal-backdrop', { timeout: 3000 });
          await key('Control+z');
          assert((await page.locator('.modal-backdrop').count()) > 0, 'Ctrl+Z must not close open Settings dialog');
          assert((await summary()).undoDepth === depthBeforeModal, 'Ctrl+Z with open dialog must not undo drawing');
          await key('Escape');
          return 'CLI text input kept native Ctrl+Z; open Settings modal unaffected by Ctrl+Z';
        },
      );

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Zero console/page errors');
    } finally {
      await context.close();
    }
  },
};
