// Suite 08 · 8.G[dimension_links_dxf_dwg] — maal-kobling-dxf-dwg-01. A linear dimension on a line and a radius
// dimension on a circle, placed with the mouse from the Ribbon, still follow their geometry after the drawing is saved
// as DXF and as DWG and opened again: a grip edit makes the circle R30 and the line longer, the dimensions follow,
// and Ctrl+Z brings both back. Nothing is lost, so the DWG save asks nothing.
// Only the system Save dialog is simulated: it returns a file in this browser context's private storage (OPFS),
// which the browser writes and reads for real. The drawing is drawn here (synthetic).
export default {
  id: 'dimension_links_dxf_dwg',
  title: 'Dimensions keep following their geometry after save as DXF / DWG and reopen; Ctrl+Z restores',
  commands: ['DIMLINEAR', 'DIMRADIUS', 'SAVEAS', 'OPEN', 'DWGOUT'],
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
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => {
              const root = await navigator.storage.getDirectory();
              return root.getFileHandle(suggestedName, { create: true });
            },
          });
        });
        const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const click = async (x, y) => {
          const pt = await worldToPagePoint(page, x, y);
          await page.mouse.move(pt.x, pt.y);
          await waitRaf(page);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
        };
        const tool = async (tab, label, cmd) => {
          await key('Escape');
          await key('Escape');
          await clickRibbonTab(page, tab);
          await clickRibbonTool(page, label);
          assert((await state()).activeCommand?.name === cmd, `${label} did not start ${cmd}`);
        };
        const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
        const close = (a, b, what) => assert(Math.abs(a - b) < 1e-6, `${what}: expected ${b}, got ${a}`);
        /** The two dimensions and what they measure now (linear: horizontal distance; radius: center to rim). */
        const measured = async () => {
          const doc = await getActiveDoc(page);
          const lin = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'linear');
          const rad = doc.entities.find((e) => e.type === 'dimension' && e.dimType === 'radius');
          assert(lin && rad, 'Expected a linear and a radius dimension');
          return { lin, rad, linear: Math.abs(lin.p2.x - lin.p1.x), radius: len(rad.p1, rad.p2), doc };
        };
        const question = page.getByTestId('confirm-dialog');
        const saveAs = async (name, fmt) => {
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill(name);
          await page.getByTestId(`save-as-fmt-${fmt}`).click();
          await page.getByTestId('save-as-confirm-btn').click();
        };
        const savedTab = (file) => page.locator(`.doc-tab.active[title^="${file}"]:not([title*="*"])`).waitFor({ timeout: 10000 });
        const storedBytes = (file) => page.evaluate(async (n) => {
          const root = await navigator.storage.getDirectory();
          return Array.from(new Uint8Array(await (await (await root.getFileHandle(n)).getFile()).arrayBuffer()));
        }, file);
        // Mouse: Quick Access "Open", then the system file picker (Playwright fills it). A new name opens a new tab.
        const reopen = async (bytes, name) => {
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
          await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n),
            name, { timeout: 15000 });
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 4, null, { timeout: 8000 });
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'W');
          await submitCli(page, '-40,-40');
          await submitCli(page, '140,60');
          await key('Escape');
        };

        await recordStep('Dimension a line and a circle', 'Ribbon > Annotate > Linear, Radius (mouse)', `Verb-first, mouse, ${viewport.width}`, async () => {
          await ctx.startBlankViaRibbon(page);
          for (const input of ['LINE', '50,0', '90,0', '', 'CIRCLE', '0,0', '20']) await submitCli(page, input);
          await key('Escape');
          for (const input of ['ZOOM', 'W', '-40,-40', '140,60']) await submitCli(page, input);
          await key('Escape');
          await tool('Annotate', /^Linear$/i, 'DIMLINEAR');
          await click(50, 0);
          await click(90, 0);
          await click(70, -15);
          await tool('Annotate', /^Radius$/i, 'DIMRADIUS');
          await click(20 * Math.SQRT1_2, 20 * Math.SQRT1_2);
          await click(30, 30);
          await key('Escape');
          const { lin, rad, linear, radius, doc } = await measured();
          close(linear, 40, 'Linear');
          close(radius, 20, 'Radius');
          const line = doc.entities.find((e) => e.type === 'line');
          const circle = doc.entities.find((e) => e.type === 'circle');
          assert(lin.assocRef1?.entityId === line.id && lin.assocRef2?.entityId === line.id, 'The linear dimension must be bound to both line ends');
          assert(rad.assocRef1?.entityId === circle.id, 'The radius dimension must be bound to the circle');
          return 'Linear 40 on the line and R20 on the circle, each bound to its object';
        });

        const originalAt = await page.locator('.doc-tab').evaluateAll((tabs) => tabs.findIndex((t) => t.classList.contains('active')));
        for (const fmt of ['dxf', 'dwg']) {
          await recordStep(`${fmt.toUpperCase()} save, reopen, edit, Ctrl+Z`, `Save As (${fmt.toUpperCase()}) > Open > grip edits > Ctrl+Z`,
            `The dimensions follow the geometry in the reopened file (${viewport.width})`, async () => {
              await page.locator('.doc-tab').nth(originalAt).click();
              const file = `dimension-links-${viewport.width}.${fmt}`;
              await saveAs(file.replace(/\.\w+$/, ''), fmt);
              assert(!(await question.isVisible().catch(() => false)), `Saving as ${fmt} must not ask anything: every link is kept`);
              await savedTab(file);
              const bytes = await storedBytes(file);
              if (fmt === 'dxf') assert(/\nAcDbDimAssoc\r?\n/.test(Buffer.from(bytes).toString('utf8')), 'The DXF must hold DIMASSOC objects');
              await reopen(bytes, `reopened-${viewport.width}.${fmt}`);
              let m = await measured();
              close(m.linear, 40, `Linear after ${fmt} reopen`);
              close(m.radius, 20, `Radius after ${fmt} reopen`);
              assert(m.lin.assocRef1 && m.lin.assocRef2 && m.rad.assocRef1, `The reopened ${fmt} must keep the dimension links`);
              const depth = (await state()).undoDepth;
              // Grip edits, mouse only: the circle's right quadrant grip to R30, the line's end grip to x 110.
              await click(-20, 0);
              await click(20, 0);
              await click(30, 0);
              await key('Escape');
              await click(70, 0);
              await click(90, 0);
              await click(110, 0);
              await key('Escape');
              m = await measured();
              // A mouse click lands on a pixel: the dimensions must measure the geometry as it is now.
              const circle = m.doc.entities.find((e) => e.type === 'circle');
              const line = m.doc.entities.find((e) => e.type === 'line');
              assert(Math.abs(circle.radius - 30) < 0.5 && Math.abs(line.p2.x - 110) < 0.5, `Grip edits missed: R${circle.radius}, end ${line.p2.x}`);
              close(m.radius, circle.radius, `Radius follows the circle after ${fmt} reopen`);
              close(m.linear, Math.abs(line.p2.x - line.p1.x), `Linear follows the line after ${fmt} reopen`);
              const after = `${m.linear.toFixed(2)} / R${m.radius.toFixed(2)}`;
              assert((await state()).undoDepth === depth + 2, 'Each grip edit must be one undo step');
              await key('Escape');
              await page.keyboard.press('Control+z');
              await waitRaf(page);
              await page.keyboard.press('Control+z');
              await waitRaf(page);
              m = await measured();
              close(m.radius, 20, `Radius after Ctrl+Z (${fmt})`);
              close(m.linear, 40, `Linear after Ctrl+Z (${fmt})`);
              return `${fmt.toUpperCase()}: reopened 40 / R20, grip edits gave ${after}, two Ctrl+Z gave 40 / R20`;
            });
        }

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
  },
};
