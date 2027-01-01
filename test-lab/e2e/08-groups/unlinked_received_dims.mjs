// Suite 08 · 8.G[unlinked_received_dims] — maal-modtaget-kobling-01.
// Synthetic received DXF (no DIMASSOC): moving a hole leaves its unlinked dimension behind with a "Show" notice
// and no link offer (never linked, dimension behaves as in beta.39), warns before PDF (skippable, 0 warnings
// on untouched file), suppresses repeat banners across consecutive ignored moves, and undoes Move cleanly with Ctrl+Z.
export default {
  id: 'unlinked_received_dims',
  title: 'Unlinked received dimensions: notice, Show, no link offer, PDF precheck, suppression and Ctrl+Z',
  commands: ['OPEN', 'MOVE', 'PLOT', 'UNDO'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, worldToPagePoint, getActiveDoc, clickRibbonTool } = ctx;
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

      // Pre-Export Check: the left-behind row is tracked for edits in this session only, so it is shown only with
      // findings (no green tick that could be read as "all dimensions are fine" in an opened drawing).
      const preExportRow = async () => {
        await page.keyboard.press('Escape');
        await ctx.clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^Pre-Export Check$/i);
        await page.locator('[data-tool-panel="preflight"]').waitFor({ state: 'visible', timeout: 4000 });
        await page.getByTestId('preflight-summary').waitFor({ timeout: 4000 });
        const row = page.getByTestId('preflight-unlinkedDims');
        const visible = await row.isVisible().catch(() => false);
        const text = visible ? (await row.textContent()) ?? '' : '';
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return { visible, text };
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
        const pre = await preExportRow();
        assert(!pre.visible, `Pre-Export Check must not show an empty "Dimensions left behind" row: ${pre.text}`);
        return 'Untouched DXF has 0 unlinkedDims warnings in Plot dialog and no unlinkedDims row in Pre-Export Check';
      });

      await recordStep('Move hole 1: notice appears without a link offer, PDF precheck warns, dimension stays as in beta.39, Ctrl+Z undoes cleanly', 'MOVE > Show > PLOT > Ctrl+Z', 'Warning only', async () => {
        await clickWorld(38, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '30,45');
        await submitCli(page, '45,45');
        await waitRaf(page);

        const bar = page.getByTestId('command-outcome-bar');
        await bar.waitFor({ timeout: 5000 });
        const showBtn = page.getByTestId('outcome-zoom-btn');
        assert(await showBtn.isVisible(), 'Expected Show button');
        const warning = 'Check all dimensions and center marks against the geometry, including those Show does not highlight.';
        const check = 'Check all dimensions and center marks against the geometry, even those not highlighted.';
        assert((await bar.textContent() ?? '').includes(warning), 'Expected the warning about the limits of Show');
        assert(!(await page.getByTestId('outcome-link-dims-btn').isVisible().catch(() => false)), 'No one-click link may be offered');
        assert(!/\blink\b/i.test(await bar.textContent() ?? ''), 'The notice must not promise a link');

        let cur = await readLinearX();
        assert(Math.abs(cur.hole1X - 45) < 1e-3, `Hole 1 should be at x=45, got ${cur.hole1X}`);
        assert(Math.abs(cur.p2x - 30) < 1e-3 && !cur.linked, 'Dimension must stay unlinked at its received position');

        // Clicking Show keeps the bar open
        await showBtn.click();
        await waitRaf(page);
        assert(await bar.isVisible() && (await bar.textContent() ?? '').includes(warning), 'Show must keep the full warning open');

        // Plot dialog warns about left-behind dimension without promising a link (and Download remains enabled)
        await submitCli(page, 'PLOT');
        const item = page.getByTestId('plot-precheck-item-unlinkedDims');
        await item.waitFor({ timeout: 5000 });
        assert((await item.textContent()) === check, 'Plot must warn without a partial count');
        assert(!/\blink them\b/i.test(await item.textContent() ?? ''), 'Pre-Export Check must not promise linking');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        cur = await readLinearX();
        assert(Math.abs(cur.p2x - 30) < 1e-3 && !cur.linked, 'Plot check must not change the dimension');

        const pre = await preExportRow();
        assert(pre.visible && pre.text.includes(check) && !/link them|Link dimensions|Linked \d/.test(pre.text),
          `Pre-Export Check must show the left-behind dimension without a link promise: ${pre.text}`);

        // Ctrl+Z undoes Move (hole back to 30, dimension unchanged)
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        cur = await readLinearX();
        assert(Math.abs(cur.hole1X - 30) < 1e-3 && Math.abs(cur.p2x - 30) < 1e-3 && !cur.linked, 'Ctrl+Z must undo Move');

        return 'Move -> warning without link offer -> PDF and Pre-Export checks warn -> dimension still 30 and unlinked -> Ctrl+Z (hole 30)';
      });

      await recordStep('Consecutive moves do not repeat the banner once ignored', 'MOVE hole1 > dismiss > MOVE hole2', 'No repeat spam', async () => {
        await openSynthetic('plate-received-nospam.dxf');
        await clickWorld(38, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '30,45');
        await submitCli(page, '45,45');
        await waitRaf(page);
        await page.getByTestId('command-outcome-bar').filter({ hasText: 'Check all dimensions and center marks' }).waitFor({ timeout: 5000 });
        await page.getByTestId('outcome-dismiss-btn').click();
        await waitRaf(page);

        await clickWorld(138, 45);
        await submitCli(page, 'MOVE');
        await submitCli(page, '130,45');
        await submitCli(page, '120,45');
        await waitRaf(page);
        assert(!(await page.getByTestId('command-outcome-bar').filter({ hasText: 'Check all dimensions and center marks' }).isVisible().catch(() => false)), 'Banner must not repeat on consecutive move after dismissal');
        return 'Suppressed repeated banner on second consecutive move';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
