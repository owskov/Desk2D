// Suite 08 · 8.G[dimension_ucs_baseline] — maal-ucs-og-stabling-01 (K1, K2). With the mouse from the Ribbon:
//  - UCS Angle 30 (typed, as users do), LINE 0,0 100,0 40,60 in UCS coordinates. Annotate › Linear on the line's ends
//    shows 100 along the UCS X axis (was 86.60 along the world X axis); Annotate › Baseline adds 40 along the UCS X
//    axis, and Ctrl+Z removes it; the Vertical chip measures 60 along UCS Y.
//  - A synthetic DXF with $DIMTXT 0.5, $DIMASZ 2.5 and $DIMDLI 3.75: Linear + Baseline stack the dimension lines
//    3.75 apart (DIMDLI × DIMSCALE), not 1.2 (2.4 text heights), so text and arrows clear the next dimension.
// Set DIM_UCS_REVIEW_DIR to keep a screenshot of each step and viewport. The drawings are drawn here (synthetic).
import fs from 'node:fs/promises';
import path from 'node:path';

const K2_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4',
  '9', '$DIMTXT', '40', '0.5', '9', '$DIMASZ', '40', '2.5', '9', '$DIMDLI', '40', '3.75',
  '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '5', '20', '8', '0', '10', '0', '20', '0', '30', '0', '11', '100', '21', '0', '31', '0',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

const DEG = Math.PI / 180;
const UCS = 30 * DEG;
const w = (x, y) => ({ x: x * Math.cos(UCS) - y * Math.sin(UCS), y: x * Math.sin(UCS) + y * Math.cos(UCS) });

/** What a linear dimension measures and where its dimension line runs (as computeDimensionGeometry does). */
function linearOf(d) {
  const r = typeof d.rotation === 'number' ? d.rotation : d.linearDir === 'vertical' ? Math.PI / 2 : 0;
  const u = { x: Math.cos(r), y: Math.sin(r) };
  const n = { x: -u.y, y: u.x };
  return { value: Math.abs((d.p2.x - d.p1.x) * u.x + (d.p2.y - d.p1.y) * u.y), angle: ((r / DEG) % 180 + 180) % 180, offset: d.textPos.x * n.x + d.textPos.y * n.y };
}

export default {
  id: 'dimension_ucs_baseline',
  title: 'Linear dimensions follow a rotated UCS (100, not 86.60); baseline dimensions stack by DIMDLI',
  commands: ['DIMLINEAR', 'DIMBASELINE', 'UCS', 'OPEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep: record, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const shotDir = process.env.DIM_UCS_REVIEW_DIR;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        await page.goto(ctx.baseUrl + '/?notrack=1', { waitUntil: 'load' });
        await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__?.getStateSummary), null, { timeout: 15000 });
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        const shot = async (name) => {
          if (!shotDir) return;
          await fs.mkdir(shotDir, { recursive: true });
          await page.screenshot({ path: path.join(shotDir, `${viewport.width}-${name}.png`) });
        };
        // With DIM_UCS_REVIEW_DIR set (before/after evidence) a failed step is kept and the next steps still run.
        const failures = [];
        const recordStep = async (label, entry, mode, action) => {
          try {
            await record(label, entry, mode, async () => {
              try {
                return await action();
              } finally {
                await shot(label.replace(/[^\w-]+/g, '-'));
              }
            });
          } catch (err) {
            if (!shotDir) throw err;
            failures.push(`${label}: ${String(err?.message ?? err).split('\n')[0]}`);
          }
        };
        const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const click = async (p) => {
          const pt = await worldToPagePoint(page, p.x, p.y);
          await page.mouse.move(pt.x, pt.y);
          await waitRaf(page);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
        };
        const tool = async (label, cmd) => {
          await key('Escape');
          await key('Escape');
          await clickRibbonTab(page, 'Annotate');
          await clickRibbonTool(page, label);
          assert((await state()).activeCommand?.name === cmd, `${label} did not start ${cmd}`);
        };
        const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension' && e.dimType === 'linear');
        const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, `${what}: expected ${b}, got ${a}`);

        await recordStep('UCS 30 Linear on the line ends', 'UCS A 30 (typed) > Ribbon > Annotate > Linear (mouse)', `Rotated UCS, mouse, ${viewport.width}`, async () => {
          await ctx.startBlankViaRibbon(page);
          for (const input of ['UCS', 'A', '30', 'LINE', '0,0', '100,0', '40,60', '']) await submitCli(page, input);
          await key('Escape');
          for (const input of ['ZOOM', 'W', '-60,-40', '130,110']) await submitCli(page, input);
          await key('Escape');
          await tool(/^Linear$/i, 'DIMLINEAR');
          await click(w(0, 0));
          await click(w(100, 0));
          const chips = await page.locator('.cli-opt-chip').allInnerTexts();
          await click(w(50, -12));
          const [d] = await dims();
          const m = linearOf(d);
          near(m.value, 100, 1e-6, 'DIMLINEAR in UCS 30');
          near(m.angle, 30, 1e-6, 'Dimension line angle');
          assert(['Horizontal', 'Vertical', 'Rotated'].every((c) => chips.some((t) => t.includes(c))), `Expected Horizontal/Vertical/Rotated chips, got ${chips.join(', ')}`);
          assert(d.assocRef1 && d.assocRef2, 'The dimension must be bound to the line ends');
          return `100 along UCS X (angle ${m.angle.toFixed(2)}°), bound to the line`;
        });

        await recordStep('Baseline and Vertical chip', 'Ribbon > Annotate > Baseline (mouse) > Ctrl+Z > Linear > Vertical chip (mouse)',
          `Rotated UCS, stacking and chips, ${viewport.width}`, async () => {
            await key('Escape');
            await key('Escape');
            // Baseline continues from the 100 dimension along UCS X (AutoCAD: 40)
            await clickRibbonTab(page, 'Annotate');
            await clickRibbonTool(page, /^Baseline$/i);
            await click(w(40, 60));
            await key('Escape');
            let all = await dims();
            const first = linearOf(all[0]);
            const b = linearOf(all.at(-1));
            near(b.value, 40, 1e-6, 'Baseline in UCS 30');
            near(b.angle, 30, 1e-6, 'Baseline dimension line angle');
            const step = Math.abs(b.offset - first.offset);
            near(step, 24, 1e-6, 'Baseline spacing (default style: 2.4 × text height 10)');
            const depth = (await state()).undoDepth;
            await page.keyboard.press('Control+z');
            await waitRaf(page);
            assert((await dims()).length === all.length - 1 && (await state()).undoDepth === depth - 1, 'Ctrl+Z must remove the baseline dimension');
            await tool(/^Linear$/i, 'DIMLINEAR');
            await click(w(0, 0));
            await click(w(40, 60));
            await page.locator('.cli-opt-chip', { hasText: 'Vertical' }).first().click();
            await waitRaf(page);
            await click(w(-15, 30));
            all = await dims();
            const v = linearOf(all.at(-1));
            near(v.value, 60, 1e-6, 'Vertical chip in UCS 30');
            near(v.angle, 120, 1e-6, 'Vertical dimension line angle');
            await key('Escape');
            return `Baseline 40 at 30°, ${step.toFixed(2)} further out; Ctrl+Z removed it; Vertical chip 60 at 120°`;
          });

        await recordStep('DXF with DIMDLI 3.75 stacks 3.75 apart', 'Open (mouse) > Ribbon > Annotate > Linear > Baseline (mouse)',
          `Style spacing from the file, ${viewport.width}`, async () => {
            await key('Escape');
            const name = `k2-dimdli-${viewport.width}.dxf`;
            const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
            await chooser.setFiles([{ name, mimeType: 'application/dxf', buffer: Buffer.from(K2_DXF) }]);
            await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), name, { timeout: 15000 });
            for (const input of ['ZOOM', 'W', '-10,-25', '110,8']) await submitCli(page, input);
            await key('Escape');
            await tool(/^Linear$/i, 'DIMLINEAR');
            await click({ x: 0, y: 0 });
            await click({ x: 40, y: 0 });
            await click({ x: 20, y: -10 });
            await key('Escape');
            await clickRibbonTab(page, 'Annotate');
            await clickRibbonTool(page, /^Baseline$/i);
            await click({ x: 70, y: 0 });
            await click({ x: 100, y: 0 });
            await key('Escape');
            const ys = (await dims()).map((d) => d.textPos.y);
            assert(ys.length === 3, `Expected 3 dimensions, got ${ys.length}`);
            near(ys[0] - ys[1], 3.75, 1e-6, 'First baseline step');
            near(ys[1] - ys[2], 3.75, 1e-6, 'Second baseline step');
            return `Dimension lines at ${ys.map((y) => y.toFixed(2)).join(' / ')} (3.75 apart, was 1.2)`;
          });

        assert(failures.length === 0, failures.join(' | '));
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
  },
};
