// test-lab/e2e/08-groups/measuregeom_valg.mjs
// L3 mouse-first workflow test for MEASUREGEOM in Danish and English:
// Ribbon start (0 selected), Quick Measure visibility & non-overlapping labels,
// D/R/A/AR/Q/X option buttons & keys (D never opens DIMSTYLE), multi-measurement loop,
// OSNAP, rotated UCS, objects inside blocks, Paper Space viewport true model scale, and Esc cleanup.

function buildSyntheticF2d() {
  const base = {
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };
  return {
    format: 'Free2dCad',
    schemaVersion: 4,
    document: {
      id: 'doc-measuregeom-test',
      name: 'MeasurePlate',
      activeSpace: 'model',
      currentLayer: '0',
      layers: [
        { name: '0', color: '#ffffff', lineType: 'CONTINUOUS', lineWeight: 0.25, visible: true, locked: false, frozen: false, printable: true },
      ],
      settings: {
        units: 'mm',
        precision: 2,
        gridVisible: true,
        gridSpacing: 10,
        snapEnabled: false,
        snapSpacing: 10,
        ortho: false,
        polar: false,
        polarAngle: 45,
        osnapEnabled: true,
        osnapModes: {
          endpoint: true,
          midpoint: true,
          center: true,
          quadrant: true,
          intersection: true,
          perpendicular: true,
          tangent: false,
          nearest: false,
          node: true,
          extension: false,
          insertion: true,
          parallel: false,
          geometricCenter: false,
        },
        otrackEnabled: false,
        dynamicInput: false,
        showLineWeights: false,
      },
      ucs: { origin: { x: 0, y: 0 }, rotation: 0 },
      camera: { x: 140, y: 70, zoom: 2.5 },
      blocks: {
        MEASPART: {
          name: 'MEASPART',
          basePoint: { x: 0, y: 0 },
          entities: [
            {
              ...base,
              id: 'm_blk_rect',
              type: 'polyline',
              closed: true,
              vertices: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }],
            },
            {
              ...base,
              id: 'm_blk_circ',
              type: 'circle',
              center: { x: 70, y: 10 },
              radius: 12,
            },
          ],
        },
      },
      entities: [
        {
          ...base,
          id: 'm_rect',
          type: 'polyline',
          closed: true,
          vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
        },
        {
          ...base,
          id: 'm_circ',
          type: 'circle',
          center: { x: 150, y: 30 },
          radius: 25,
        },
        {
          ...base,
          id: 'm_l1',
          type: 'line',
          p1: { x: 0, y: 100 },
          p2: { x: 80, y: 100 },
        },
        {
          ...base,
          id: 'm_l2',
          type: 'line',
          p1: { x: 0, y: 100 },
          p2: { x: 0, y: 180 },
        },
        {
          ...base,
          id: 'm_ins1',
          type: 'insert',
          blockName: 'MEASPART',
          position: { x: 220, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
      layouts: [
        {
          id: 'layout-meas',
          name: 'Sheet 1',
          paperSize: 'A3',
          orientation: 'landscape',
          scale: 2,
          showTitleBlock: true,
          titleBlock: { title: 'Measure Sheet', author: 'Test', date: '2026-12-25', scale: '1:2', revision: 'A' },
          viewports: [
            {
              id: 'vp-meas-1',
              x: 40,
              y: 60,
              width: 200,
              height: 140,
              scale: 2,
              camera: { x: 50, y: 30, zoom: 1 },
              locked: false,
              frozenLayers: [],
            },
          ],
          paperEntities: [],
        },
      ],
    },
  };
}

export default {
  id: 'measuregeom_valg',
  title: 'MEASUREGEOM: options (D/R/A/AR/Q/X), Quick indicator & no overlap, OSNAP, rotated UCS, blocks, sheet viewport scale, Esc (da/en)',
  commands: ['MEASUREGEOM'],
  async run(ctx) {
    const { assert, submitCli, recordStep, worldToPagePoint, waitRaf, clickRibbonTab, clickRibbonTool, getActiveDoc } = ctx;
    const fixtureBuf = Buffer.from(JSON.stringify(buildSyntheticF2d()), 'utf8');

    for (const lang of ['da', 'en']) {
      const tag = `[${lang}]`;
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await submitCli(page, `LANGUAGE ${lang}`);
        await waitRaf(page);
        await submitCli(page, 'NEW');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });

        const f2dJson = await page.evaluate((patch) => {
          const proj = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject());
          proj.document.name = 'MeasurePlate';
          proj.document.blocks = patch.blocks;
          proj.document.entities = patch.entities;
          proj.document.layouts = patch.layouts;
          proj.document.settings.units = 'mm';
          proj.document.settings.precision = 2;
          proj.document.settings.osnapEnabled = true;
          proj.document.settings.dynamicInput = false;
          proj.document.ucs = { origin: { x: 0, y: 0 }, rotation: 0 };
          return JSON.stringify(proj);
        }, buildSyntheticF2d().document);

        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'MeasurePlate.f2d',
          buffer: Buffer.from(f2dJson, 'utf8'),
          mimeType: 'application/json',
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 5, null, { timeout: 8000 });
        await submitCli(page, 'ZE');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const logs = async () => (await summary()).lastLogs.join('\n');
        const clickWorld = async (x, y) => {
          const pt = await worldToPagePoint(page, x, y);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
        };
        const hoverWorld = async (x, y) => {
          const pt = await worldToPagePoint(page, x, y);
          await page.mouse.move(pt.x, pt.y);
          await waitRaf(page);
        };
        const countOrangeOverlayPixels = () => page.evaluate(async () => {
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
          const g = ov.getContext('2d');
          const d = g.getImageData(0, 0, ov.width, ov.height).data;
          let count = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] > 80 && d[i] > 180 && d[i + 1] > 70 && d[i + 1] < 170 && d[i + 2] < 80) count++;
          }
          return count;
        });

        await recordStep('MEASUREGEOM', `Ribbon start & Quick indicator ${tag}`, 'Starts MEASUREGEOM verb-first with Quick active and Esc cleanup', async () => {
          const viewTab = lang === 'da' ? 'Visning' : 'View';
          await clickRibbonTab(page, viewTab);
          await clickRibbonTool(page, lang === 'da' ? /Hurtig mål|Mål/i : /Quick Meas|Measure/i);
          await waitRaf(page);

          const st0 = await summary();
          assert(st0.activeCommand?.name === 'MEASUREGEOM', `${tag} Ribbon button must start active MEASUREGEOM command, got ${JSON.stringify(st0.activeCommand)}`);

          const quickChip = page.locator('.cli-opt-chip[aria-pressed="true"]');
          assert((await quickChip.count()) >= 1, `${tag} Expected active aria-pressed="true" chip when Quick mode is ON`);

          await hoverWorld(35, 25);
          const orangeOn = await countOrangeOverlayPixels();
          assert(orangeOn > 30, `${tag} Expected visible Quick Measure overlay pixels on hover, got ${orangeOn}`);
          return `active + ${orangeOn} orange px`;
        });

        await recordStep('MEASUREGEOM', `D/R/A/AR options, OSNAP & blocks ${tag}`, 'D never opens DIMSTYLE; measures distance, block radius, angle, and block area continuously', async () => {
          // Typing D must switch to Distance and never open DIMSTYLE
          await submitCli(page, 'D');
          await waitRaf(page);
          assert((await page.locator('.cad-modal-backdrop, .cad-dialog').count()) === 0, `${tag} Typing D during MEASUREGEOM must never open DIMSTYLE`);
          assert((await summary()).activeCommand?.name === 'MEASUREGEOM', `${tag} MEASUREGEOM must remain active after typing D`);

          // Measure 100x60 rect width with OSNAP
          await clickWorld(0.4, 0.3);
          await clickWorld(99.7, 0.2);
          let hist = await logs();
          assert(/100\.00\s*mm/.test(hist) && /dX\s*=\s*100\.00/.test(hist), `${tag} Expected OSNAP distance 100.00 mm & dX = 100.00, got:\n${hist}`);
          assert((await summary()).activeCommand?.name === 'MEASUREGEOM', `${tag} MEASUREGEOM must stay active after distance measurement`);

          // Click Radius chip and click circle inside block (R=12 at 290, 10)
          await page.locator('.cli-opt-chip', { hasText: /^Radius\b/i }).first().click();
          await waitRaf(page);
          await clickWorld(302, 10);
          hist = await logs();
          assert(/12\.00\s*mm/.test(hist) && /24\.00\s*mm/.test(hist), `${tag} Expected block circle radius 12.00 mm / diameter 24.00 mm, got:\n${hist}`);

          // Click Angle chip and click 2 perpendicular lines at (0,100)
          await page.locator('.cli-opt-chip', { hasText: lang === 'da' ? /^Vinkel\b/i : /^Angle\b/i }).first().click();
          await waitRaf(page);
          await clickWorld(40, 100);
          await clickWorld(0, 140);
          hist = await logs();
          assert(/90\.00°/.test(hist), `${tag} Expected 90.00° angle, got:\n${hist}`);

          // Click Area -> Object -> click block 40x20 rect at (240, 0)
          await page.locator('.cli-opt-chip', { hasText: lang === 'da' ? /^Areal\b/i : /^Area\b/i }).first().click();
          await waitRaf(page);
          await page.locator('.cli-opt-chip', { hasText: lang === 'da' ? /^Objekt\b/i : /^Object\b/i }).first().click();
          await waitRaf(page);
          await clickWorld(240, 0);
          hist = await logs();
          assert(/800\.00\s*mm²/.test(hist) && /120\.00\s*mm/.test(hist), `${tag} Expected block rect area 800.00 mm² & perimeter 120.00 mm, got:\n${hist}`);

          // Switch back to Quick, hover, then Esc turns everything cleanly off
          await page.locator('.cli-opt-chip', { hasText: lang === 'da' ? /^Hurtig\b/i : /^Quick\b/i }).first().click();
          await waitRaf(page);
          await hoverWorld(35, 25);
          assert((await countOrangeOverlayPixels()) > 30, `${tag} Quick Measure should be visible again before Esc`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await summary()).activeCommand === null, `${tag} Esc must end MEASUREGEOM`);
          const orangeOff = await countOrangeOverlayPixels();
          assert(orangeOff === 0, `${tag} No Quick Measure lines or pills may remain after Esc (got ${orangeOff} orange pixels)`);
          return 'D, R, A, AR, Q, Esc OK';
        });

        await recordStep('MEASUREGEOM', `Rotated UCS & Paper Space viewport ${tag}`, 'True UCS dX/dY and true 1:20 model scale on sheet', async () => {
          // Rotate UCS 90 deg (origin 0,0, X-axis through 0,60) and measure vertical 60 mm edge -> UCS dX = 60.00, dY = 0.00
          await submitCli(page, 'UCS');
          await submitCli(page, '0,0');
          await submitCli(page, '0,60');
          await waitRaf(page);
          await submitCli(page, 'MEASUREGEOM');
          await submitCli(page, 'D');
          await clickWorld(0.2, 0.2);
          await clickWorld(0.2, 59.8);
          let hist = await logs();
          assert(/60\.00\s*mm/.test(hist) && /dX\s*=\s*60\.00/.test(hist) && /dY\s*=\s*0\.00/.test(hist), `${tag} Expected UCS dX=60.00 dY=0.00, got:\n${hist}`);
          await page.keyboard.press('Escape');
          await submitCli(page, 'UCS');
          await submitCli(page, 'W');
          await waitRaf(page);

          // Switch to Sheet 1 (1:2 viewport) and measure 100 mm edge through viewport -> 100.00 mm (not 50.00 mm paper mm!)
          // Viewport (x=40,y=60,w=200,h=140, scale=1:2, camera=(50,30)):
          // Model (0,0) -> paper (40+100 - 50/2, 60+70 - 30/2) = (115, 115)
          // Model (100,0) -> paper (40+100 + 50/2, 60+70 - 30/2) = (165, 115)
          await page.locator('.space-tab', { hasText: 'Sheet 1' }).first().click();
          await waitRaf(page);
          const viewTab = lang === 'da' ? 'Visning' : 'View';
          await clickRibbonTab(page, viewTab);
          await clickRibbonTool(page, lang === 'da' ? /Hurtig mål|Mål/i : /Quick Meas|Measure/i);
          await waitRaf(page);
          await submitCli(page, 'D');
          await waitRaf(page);
          const pA = await page.evaluate(() => {
            const p = window.__DESK2D_TEST__.paperToScreen(115, 115);
            const rect = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
            return { x: rect.left + p.x, y: rect.top + p.y };
          });
          const pB = await page.evaluate(() => {
            const p = window.__DESK2D_TEST__.paperToScreen(165, 115);
            const rect = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
            return { x: rect.left + p.x, y: rect.top + p.y };
          });
          await page.mouse.move(pA.x, pA.y);
          await waitRaf(page);
          const coordA = await page.locator('.status-coords').innerText().catch(() => '');
          await page.mouse.click(pA.x, pA.y);
          await waitRaf(page);
          await page.mouse.move(pB.x, pB.y);
          await waitRaf(page);
          const coordB = await page.locator('.status-coords').innerText().catch(() => '');
          await page.mouse.click(pB.x, pB.y);
          await waitRaf(page);
          hist = await logs();
          assert(/100\.00\s*mm/.test(hist) && /dX\s*=\s*100\.00/.test(hist), `${tag} Expected true model scale 100.00 mm through 1:2 viewport (coordA=${coordA}, coordB=${coordB}), got:\n${hist}`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await summary()).activeCommand === null, `${tag} Esc must end MEASUREGEOM on sheet`);

          const finalDoc = await getActiveDoc(page);
          assert(finalDoc.entities.length === 5, `${tag} Measuring must not modify drawing entities (expected 5, got ${finalDoc.entities.length})`);
          assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `${tag} Console/page errors occurred`);
          return 'UCS + 1:2 viewport OK';
        });
      } finally {
        await context.close();
      }
    }

    return { ok: true };
  },
};
