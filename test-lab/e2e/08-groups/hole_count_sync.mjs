// Suite 08 · 8.G[hole_count_sync] — hulantal-foraeldet-01.
// Verifies that SMARTDIM hole counts (e.g. "4x Ø12") stay linked to their holes through resize,
// delete, Undo/Redo, 1-click remediation for resized holes, manual override preservation, and
// skippable Pre-Export Check / PDF dialog warning on clear mismatches.
export default {
  id: 'hole_count_sync',
  title: 'SMARTDIM hole counts follow edits, notify on resized holes, and warn on manual mismatches before PDF',
  commands: ['SMARTDIM', 'SCALE', 'ERASE', 'UNDO', 'REDO', 'PLOT', 'PREEXPORTAUDIT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }

        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const clickWorld = async (x, y) => {
          const pt = await worldToPagePoint(page, x, y);
          await page.mouse.move(pt.x, pt.y);
          await waitRaf(page);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
        };
        const diaDims = async () => {
          const doc = await getActiveDoc(page);
          return doc.entities.filter((e) => e.type === 'dimension' && e.dimType === 'diameter');
        };

        await recordStep('SMARTDIM 4x Ø12 plate', 'Ribbon > Annotate > Smart Dimension', `4 holes, ${viewport.width}`, async () => {
          await ctx.startBlankViaRibbon(page);
          for (const cmd of [
            'RECT', '0,0', '120,80',
            'CIRCLE', '25,20', '6',
            'CIRCLE', '95,20', '6',
            'CIRCLE', '25,60', '6',
            'CIRCLE', '95,60', '6',
          ]) {
            await submitCli(page, cmd);
          }
          await key('Escape');
          await clickRibbonTab(page, 'Annotate');
          await clickRibbonTool(page, /^Smart Dimension$/i);
          await waitRaf(page);
          await submitCli(page, 'APPLY');
          await waitRaf(page);
          const dims = await diaDims();
          assert(dims.length === 1 && dims[0].textOverride === '4x <>', `Expected 4x <>, got ${JSON.stringify(dims.map((d) => d.textOverride))}`);
          assert(Array.isArray(dims[0].holeCountRefs) && dims[0].holeCountRefs.length === 4, 'Expected 4 holeCountRefs');
          return 'SMARTDIM placed linked 4x Ø12 callout';
        });

        await recordStep('Resize one hole and use 1-click Add dimension', 'Mouse pick + SCALE + outcome button + Undo/Redo', `Resize, ${viewport.width}`, async () => {
          await key('Escape');
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'W');
          await submitCli(page, '-30,-30');
          await submitCli(page, '160,120');
          await key('Escape');

          // Select top-right hole at (95,60), r=6 by clicking its rim at 135° (clear of 0°/90° centerlines and 45° dim arrow)
          const rDiag = 6 * Math.SQRT1_2;
          await clickWorld(95 - rDiag, 60 + rDiag);
          await submitCli(page, 'SCALE');
          await submitCli(page, '95,60');
          await submitCli(page, '1.5');
          await waitRaf(page);

          const dimsAfterScale = await diaDims();
          assert(dimsAfterScale.length === 1 && dimsAfterScale[0].textOverride === '3x <>',
            `Expected 3x <> after enlarging 1 of 4 holes, got ${JSON.stringify(dimsAfterScale.map((d) => d.textOverride))}`);

          // 1-click button to dimension the resized Ø18 hole must appear
          const addBtn = page.getByTestId('outcome-add-hole-dim-btn');
          await addBtn.waitFor({ state: 'visible', timeout: 5000 });
          await addBtn.click();
          await waitRaf(page);

          const dimsAfterAdd = await diaDims();
          assert(dimsAfterAdd.length === 2, `Expected 2 diameter dims after 1-click add, got ${dimsAfterAdd.length}`);

          // Undo twice restores 4x <>; Redo restores 3x <>
          await submitCli(page, 'U');
          await waitRaf(page);
          assert((await diaDims()).length === 1, 'Undo should remove added Ø18 dimension');
          await submitCli(page, 'U');
          await waitRaf(page);
          assert((await diaDims())[0].textOverride === '4x <>', 'Second Undo should restore 4x <>');
          await submitCli(page, 'REDO');
          await waitRaf(page);
          assert((await diaDims())[0].textOverride === '3x <>', 'Redo should restore 3x <>');
          return '4x -> 3x + 1-click Ø18 + Undo/Redo verified';
        });

        await recordStep('Delete holes down to 1 (no 1x)', 'Mouse pick + ERASE', `3x -> 2x -> single, ${viewport.width}`, async () => {
          const eraseOneSmall = async () => {
            await key('Escape');
            const d = await getActiveDoc(page);
            const h = d.entities.find((e) => e.type === 'circle' && Math.abs(e.radius - 6) < 0.1);
            assert(h, 'Small Ø12 hole not found');
            await clickWorld(h.center.x - h.radius * Math.SQRT1_2, h.center.y + h.radius * Math.SQRT1_2);
            await submitCli(page, 'ERASE');
            await waitRaf(page);
          };
          await eraseOneSmall();
          assert((await diaDims())[0].textOverride === '2x <>', `Expected 2x <> after deleting 1 of 3, got ${JSON.stringify((await diaDims()).map((d) => d.textOverride))}`);
          await eraseOneSmall();
          assert((await diaDims())[0].textOverride === undefined, `Expected undefined textOverride (no 1x) when 1 hole remains, got ${JSON.stringify((await diaDims()).map((d) => d.textOverride))}`);
          return '3x -> 2x -> plain Ø12 (no 1x) verified';
        });

        await recordStep('Manual override preserved + Plot pre-export warning skippable', 'Properties Override + PLOT', `Manual mismatch, ${viewport.width}`, async () => {
          await key('Escape');
          const dim = (await diaDims())[0];
          await clickWorld(dim.textPos.x, dim.textPos.y);
          const ovInput = page.locator('input[aria-label="Override"]');
          if (!(await ovInput.isVisible())) {
            await page.locator('.side-dock-tab, button').filter({ hasText: /^Properties/i }).first().click();
          }
          await ovInput.waitFor({ state: 'visible', timeout: 5000 });
          await ovInput.fill('5x <>');
          await ovInput.press('Enter');
          await waitRaf(page);

          const afterOv = (await diaDims())[0];
          assert(afterOv.textOverride === '5x <>' && !afterOv.holeCountRefs, 'Manual Override should preserve 5x <> and clear holeCountRefs');

          // Open Plot dialog and verify skippable holeCountMismatch warning
          await submitCli(page, 'PLOT');
          await waitRaf(page);
          const chip = page.getByTestId('plot-precheck-item-holeCountMismatch');
          await chip.waitFor({ state: 'visible', timeout: 5000 });
          const downloadBtn = page.getByRole('button', { name: /Download Vector PDF/i });
          assert(await downloadBtn.isEnabled(), 'Download Vector PDF must remain enabled so warning can be skipped');
          await key('Escape');
          return 'Manual 5x <> preserved and warned cleanly in Plot dialog without blocking PDF export';
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${JSON.stringify(guards.telemetry)}`);
      } finally {
        await context.close();
      }
    }
  },
};
