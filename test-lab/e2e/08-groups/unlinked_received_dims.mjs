// Suite 08 · 8.G[unlinked_received_dims] — maal-modtaget-kobling-01.
// Synthetic received DXF (no DIMASSOC): moving a hole leaves its unlinked dimension behind with a one-click
// "Show" and "Link dimensions" bar (never auto-linked), warns before PDF (skippable, 0 warnings on untouched file),
// suppresses repeat banners across consecutive ignored moves, and undoes Link then Move cleanly with Ctrl+Z.
export default {
  id: 'unlinked_received_dims',
  title: 'Unlinked received dimensions: notice, Show, Link dimensions, PDF precheck, suppression and Ctrl+Z',
  commands: ['OPEN', 'MOVE', 'PLOT', 'UNDO'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, worldToPagePoint, getActiveDoc } = ctx;
    const syntheticDxf = [
      '0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1015',
      '9', '$INSUNITS', '70', '4',
      '9', '$DIMTXT', '40', '3.5',
      '9', '$DIMASZ', '40', '2.5',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Plate outline 160x90
      '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
      '10', '0', '20', '0', '10', '160', '20', '0', '10', '160', '20', '90', '10', '0', '20', '90',
      // Two holes
      '0', 'CIRCLE', '8', '0', '10', '30', '20', '45', '30', '0', '40', '8',
      '0', 'CIRCLE', '8', '0', '10', '130', '20', '45', '30', '0', '40', '8',
      // Unlinked linear dim (0,0) -> (30,45) horizontal = 30
      '0', 'DIMENSION', '8', '0',
      '10', '30', '20', '105', '30', '0',
      '11', '15', '21', '108', '31', '0',
      '70', '32', '71', '5', '42', '30', '3', 'Standard',
      '13', '0', '23', '0', '33', '0',
      '14', '30', '24', '45', '34', '0',
      // Unlinked radius dim on hole 2 (130,45) r=8
      '0', 'DIMENSION', '8', '0',
      '10', '130', '20', '45', '30', '0',
      '11', '146', '21', '45', '31', '0',
      '70', '36', '71', '5', '42', '8', '3', 'Standard',
      '15', '138', '25', '45', '35', '0', '40', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');

    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }

      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.move(pt.x, pt.y);
        await waitRaf(page);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };

      const openSynthetic = async (name) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/dxf', buffer: Buffer.from(syntheticDxf, 'utf8') }]);
        await page.waitForFunction(
          (n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n),
          name,
          { timeout: 15000 },
        );
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 5, null, { timeout: 8000 });
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-20,-20');
        await submitCli(page, '180,130');
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };

      const readLinearX = async () => {
        const doc = await getActiveDoc(page);
        const lin = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'linear');
        assert(lin, 'Expected linear dimension');
        return { p2x: lin.p2.x, linked: Boolean(lin.assocRef2), hole1X: doc.entities.find((e) => e.type === 'circle' && e.center.x < 80)?.center.x };
      };

      await recordStep('Untouched received DXF passes PDF precheck cleanly', 'Open DXF > PLOT', '0 false warnings', async () => {
        await openSynthetic('plate-received.dxf');
        // Plot dialog opens cleanly with 0 unlinkedDims warnings
        await submitCli(page, 'PLOT');
        await page.locator('.modal-card').waitFor({ timeout: 5000 });
        assert(!(await page.getByTestId('plot-precheck-item-unlinkedDims').isVisible().catch(() => false)), 'Untouched DXF must not warn about unlinkedDims');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'Untouched DXF has 0 unlinkedDims warnings in Plot dialog';
      });

      await recordStep('Move hole 1: notice appears, PDF precheck warns, Link updates to 45, Ctrl+Z undoes cleanly', 'MOVE > Show > PLOT > Link > Ctrl+Z', 'End-to-end recovery', async () => {
        await clickWorld(38, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '30,45');
        await submitCli(page, '45,45');
        await waitRaf(page);

        const bar = page.getByTestId('command-outcome-bar');
        await bar.waitFor({ timeout: 5000 });
        const linkBtn = page.getByTestId('outcome-link-dims-btn');
        const showBtn = page.getByTestId('outcome-zoom-btn');
        assert(await linkBtn.isVisible(), 'Expected Link dimensions button');
        assert(await showBtn.isVisible(), 'Expected Show button');

        let cur = await readLinearX();
        assert(Math.abs(cur.hole1X - 45) < 1e-3, `Hole 1 should be at x=45, got ${cur.hole1X}`);
        assert(Math.abs(cur.p2x - 30) < 1e-3 && !cur.linked, 'Dimension must NOT auto-link before user clicks');

        // Clicking Show keeps the bar open
        await showBtn.click();
        await waitRaf(page);
        assert(await linkBtn.isVisible(), 'Show must keep the Link dimensions button available');

        // Plot dialog warns about left-behind dimension (and Download remains enabled)
        await submitCli(page, 'PLOT');
        await page.getByTestId('plot-precheck-item-unlinkedDims').waitFor({ timeout: 5000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Re-open fresh and click Link dimensions directly from the banner
        await openSynthetic('plate-received-link.dxf');
        await clickWorld(38, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '30,45');
        await submitCli(page, '45,45');
        await waitRaf(page);
        await page.getByTestId('outcome-link-dims-btn').click();
        await waitRaf(page);

        cur = await readLinearX();
        assert(Math.abs(cur.p2x - 45) < 1e-3 && cur.linked, `Expected linked dim at 45, got p2x=${cur.p2x} linked=${cur.linked}`);

        // Plot precheck is now clean again
        await submitCli(page, 'PLOT');
        await page.locator('.modal-card').waitFor({ timeout: 5000 });
        assert(!(await page.getByTestId('plot-precheck-item-unlinkedDims').isVisible().catch(() => false)), 'Warning must clear after linking');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // First Ctrl+Z undoes Link (dim back to 30, hole still at 45)
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        cur = await readLinearX();
        assert(Math.abs(cur.hole1X - 45) < 1e-3 && Math.abs(cur.p2x - 30) < 1e-3 && !cur.linked, 'First Ctrl+Z must undo Link only');

        // Second Ctrl+Z undoes Move (hole back to 30)
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        cur = await readLinearX();
        assert(Math.abs(cur.hole1X - 30) < 1e-3 && Math.abs(cur.p2x - 30) < 1e-3, 'Second Ctrl+Z must undo Move');

        return 'Move -> warning -> Link (45) -> clean PDF check -> Ctrl+Z (30, hole 45) -> Ctrl+Z (hole 30)';
      });

      await recordStep('Consecutive moves do not repeat the banner once ignored', 'MOVE hole1 > dismiss > MOVE hole2', 'No repeat spam', async () => {
        await openSynthetic('plate-received-nospam.dxf');
        await clickWorld(38, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '30,45');
        await submitCli(page, '45,45');
        await waitRaf(page);
        await page.getByTestId('outcome-link-dims-btn').waitFor({ timeout: 5000 });
        await page.getByTestId('outcome-dismiss-btn').click();
        await waitRaf(page);

        await clickWorld(138, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '130,45');
        await submitCli(page, '120,45');
        await waitRaf(page);
        assert(!(await page.getByTestId('outcome-link-dims-btn').isVisible().catch(() => false)), 'Banner must not repeat on consecutive move after dismissal');
        return 'Suppressed repeated banner on second consecutive move';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
