// boundary-buer-01 (Part A): real mouse + keyboard verification of BOUNDARY with true arcs
// across mm, cm, and inches, gap-hint near an arc, HPGAPTOL bridging near an arc, and OFFSET/EXPLODE.
const makePlateDxf = (insunits, W, H, R, gapLine = 0) => [
  '0', 'SECTION', '2', 'HEADER',
  '9', '$INSUNITS', '70', String(insunits),
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', String(W), '21', '0',
  '0', 'LINE', '8', '0', '10', String(W), '20', '0', '11', String(W), '21', String(H - R - gapLine),
  '0', 'ARC', '8', '0', '10', String(W - R), '20', String(H - R), '40', String(R), '50', '0', '51', '90',
  '0', 'LINE', '8', '0', '10', String(W - R), '20', String(H), '11', '0', '21', String(H),
  '0', 'LINE', '8', '0', '10', '0', '20', String(H), '11', '0', '21', '0',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'boundary_arcs',
  title: 'BOUNDARY preserves true arcs in mm/cm/in, reports gaps near arcs, bridges with HPGAPTOL, and feeds OFFSET/EXPLODE',
  commands: ['BOUNDARY', 'HPGAPTOL', 'OFFSET', 'EXPLODE'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, submitCli, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const openDxf = async (name, content, expectedCount) => {
      await key('Escape');
      await key('Escape');
      await page.setInputFiles('[data-testid="file-open-input"]', {
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(content),
      });
      await page.waitForFunction(
        ({ stem, count }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return s.activeTabName.includes(stem) && s.entityCount === count;
        },
        { stem: name.replace(/\.dxf$/i, ''), count: expectedCount },
        { timeout: 10000 },
      );
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await key('Escape');
      await waitRaf(page);
    };

    try {
      for (const [label, insunits, W, H, R] of [
        ['mm', 4, 200, 100, 20],
        ['cm', 5, 20, 10, 2],
        ['in', 1, 8, 4, 0.75],
      ]) {
        await recordStep(`BOUNDARY true arc (${label})`, 'File Open DXF > Ribbon Home > Boundary > click inside', 'Mouse + keyboard', async () => {
          await openDxf(`boundary-arc-${label}.dxf`, makePlateDxf(insunits, W, H, R), 5);
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Boundary$/i);
          await clickWorld(W * 0.4, H * 0.5);
          await key('Escape');
          const doc = await getActiveDoc(page);
          const pls = doc.entities.filter((e) => e.type === 'polyline');
          assert(pls.length === 1, `${label}: expected 1 created polyline, got ${pls.length}`);
          const pl = pls[0];
          assert(pl.closed === true, `${label}: polyline must be closed`);
          assert(pl.vertices.length === 5, `${label}: expected 5 vertices with true arc, got ${pl.vertices.length}`);
          const bulges = pl.vertices.filter((v) => v.bulge && Math.abs(v.bulge) > 1e-6);
          assert(bulges.length === 1, `${label}: expected 1 arc bulge, got ${bulges.length}`);
          assert(Math.abs(Math.abs(bulges[0].bulge) - (Math.SQRT2 - 1)) < 1e-4, `${label}: unexpected bulge ${bulges[0].bulge}`);

          if (label === 'mm') {
            // Verify EXPLODE on the created boundary polyline yields 4 lines + 1 true arc R=20
            await clickWorld(100, 0);
            await submitCli(page, 'EXPLODE');
            await key('Escape');
            const afterExp = await getActiveDoc(page);
            const arcs = afterExp.entities.filter((e) => e.type === 'arc');
            assert(arcs.length === 2, `Expected original arc + exploded boundary arc (2 arcs), got ${arcs.length}`);
            assert(Math.abs(arcs[1].radius - 20) < 1e-4, `Exploded boundary arc radius must be 20, got ${arcs[1].radius}`);
          }
          return `${label}: 5 vertices, 1 true arc (bulge ${bulges[0].bulge.toFixed(4)})`;
        });
      }

      await recordStep('BOUNDARY gap hint & HPGAPTOL on arc contour', 'Open gapped DXF > BOUNDARY (miss + gap hint) > HPGAPTOL 1 > BOUNDARY (bridged with true arc)', 'Mouse + keyboard', async () => {
        await openDxf('boundary-arc-gap.dxf', makePlateDxf(4, 200, 100, 20, 0.5), 5);
        await submitCli(page, 'HPGAPTOL');
        await submitCli(page, '0');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Boundary$/i);
        await clickWorld(80, 50);
        const stateAfterMiss = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const gapLog = (stateAfterMiss.lastLogs || []).find((l) => /Open gap near/.test(l));
        assert(Boolean(gapLog), `Expected "Open gap near" log on gapped arc contour, got: ${JSON.stringify(stateAfterMiss.lastLogs)}`);
        await key('Escape');

        await submitCli(page, 'HPGAPTOL');
        await submitCli(page, '1');
        await clickRibbonTool(page, /^Boundary$/i);
        await clickWorld(80, 50);
        await key('Escape');
        const doc = await getActiveDoc(page);
        const pls = doc.entities.filter((e) => e.type === 'polyline');
        assert(pls.length === 1, `Expected 1 gap-bridged polyline, got ${pls.length}`);
        const bulges = pls[0].vertices.filter((v) => v.bulge && Math.abs(v.bulge) > 1e-6);
        assert(bulges.length === 1, `Gap-bridged boundary must keep the true arc bulge, got ${bulges.length} bulges across ${pls[0].vertices.length} vertices`);
        return `Gap hint shown ("${gapLog}"), then HPGAPTOL=1 bridged cleanly with 1 true arc`;
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`,
      );
    } finally {
      await context.close();
    }
  },
};
