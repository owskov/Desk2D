// offset-smal-hals-01: real-browser L3 verification for OFFSET through narrow necks,
// outward notch closing, self-intersecting source rejection, no-room collapse,
// layer/property inheritance on all split parts, and single-Undo removal.
export default {
  id: 'offset_narrow_neck',
  title: 'OFFSET splits narrow necks cleanly without self-intersections, closes notches, refuses self-crossing sources, and undoes all parts together',
  commands: ['OFFSET'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());

    const base = { color: '#22c55e', linetype: 'CENTER', lineweight: 0.5, ltscale: 2, visible: true };
    const loadShapesDoc = async (name, entities) => {
      await ctx.startBlankViaRibbon(page);
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      const l0 = project.document.layers[0];
      project.document.layers = [
        l0,
        { ...l0, name: 'PARTS', color: '#ff3b30', locked: false, visible: true, frozen: false },
        { ...l0, name: 'ACTIVE', color: '#3b82f6', locked: false, visible: true, frozen: false },
      ];
      project.document.currentLayer = 'ACTIVE';
      project.document.entities = entities;
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(JSON.stringify(project)),
      });
      await page.waitForFunction(
        ({ tabs, stem, expected }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(stem)) && s.entityCount === expected;
        },
        { tabs, stem: name.replace(/\.[^.]+$/, ''), expected: entities.length },
        { timeout: 15000 },
      );
      for (const input of ['ZOOM', 'W', '-40,-40', '140,140']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };

    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };

    const polyArea = (verts) => {
      let a = 0;
      for (let i = 0; i < verts.length; i++) {
        const p = verts[i];
        const q = verts[(i + 1) % verts.length];
        a += p.x * q.y - q.x * p.y;
      }
      return Math.abs(a * 0.5);
    };

    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }

      // 1. H-shape 100x100 with 20mm neck -> OFFSET 15 inward splits into 2 bars totaling 1400 mm²,
      //    keeps PARTS layer & overrides, and 1 Ctrl+Z removes both parts together.
      await recordStep(
        'H-shape narrow neck splits cleanly and undoes in one step',
        'Ribbon OFFSET -> 15 -> pick H-shape -> click inside -> Ctrl+Z',
        'Creates 2 closed polylines (700 + 700 = 1400 mm²) on PARTS layer; 1 Ctrl+Z removes both',
        async () => {
          await loadShapesDoc('offset-h-neck.f2d', [
            {
              ...base,
              id: 'h_shape',
              type: 'polyline',
              layer: 'PARTS',
              closed: true,
              vertices: [
                { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 60, y: 40 },
                { x: 60, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 100 }, { x: 0, y: 100 },
                { x: 0, y: 60 }, { x: 40, y: 60 }, { x: 40, y: 40 }, { x: 0, y: 40 },
              ],
            },
          ]);
          const d0 = (await summary()).undoDepth;
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="OFFSET"]').first().click();
          await waitRaf(page);
          await submitCli(page, '15');
          await clickWorld(50, 0);
          await clickWorld(50, 20);

          const docAfter = await getActiveDoc(page);
          assert(docAfter.entities.length === 3, `Expected 3 entities (1 source + 2 offset parts), got ${docAfter.entities.length}`);
          const parts = docAfter.entities.slice(1);
          let totalArea = 0;
          for (const part of parts) {
            assert(part.type === 'polyline' && part.closed === true, 'Each offset part must be a closed polyline');
            assert(part.layer === 'PARTS', `Offset part must inherit Source layer PARTS, got ${part.layer}`);
            assert(part.color === '#22c55e' && part.linetype === 'CENTER', 'Offset part must preserve source properties');
            const area = polyArea(part.vertices);
            assert(Math.abs(area - 700) < 0.05, `Expected each bar area 700 mm², got ${area}`);
            totalArea += area;
          }
          assert(Math.abs(totalArea - 1400) < 0.05, `Expected total area 1400 mm², got ${totalArea}`);
          assert((await summary()).undoDepth === d0 + 1, 'Multi-part OFFSET must push exactly 1 Undo step');

          await page.keyboard.press('Escape');
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === 1, '1 Ctrl+Z must remove all offset parts together');
          return 'H-shape split into 2 exact 700 mm² parts on PARTS layer and undid together';
        },
      );

      // 2. Self-intersecting bowtie refused without modifying drawing; small square total collapse reports no room.
      await recordStep(
        'Self-intersecting source and total collapse refused cleanly',
        'OFFSET 10 on bowtie (refused) and OFFSET 15 inward on 20x20 square (no room)',
        'Zero entities created and clear messages logged',
        async () => {
          await loadShapesDoc('offset-refusals.f2d', [
            {
              ...base,
              id: 'bowtie',
              type: 'polyline',
              layer: 'PARTS',
              closed: true,
              vertices: [{ x: 0, y: 0 }, { x: 60, y: 60 }, { x: 60, y: 0 }, { x: 0, y: 60 }],
            },
            {
              ...base,
              id: 'small_sq',
              type: 'polyline',
              layer: 'PARTS',
              closed: true,
              vertices: [{ x: 80, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 80, y: 20 }],
            },
          ]);

          await submitCli(page, 'OFFSET');
          await submitCli(page, '15');
          await clickWorld(10, 10);
          await clickWorld(10, 30);
          let doc = await getActiveDoc(page);
          assert(doc.entities.length === 2, `Self-intersecting bowtie must not create entities, got ${doc.entities.length}`);
          let logs = (await summary()).lastLogs || [];
          assert(logs.some((l) => /crosses itself/i.test(l)), `Expected self-crossing log, got ${JSON.stringify(logs)}`);

          await clickWorld(90, 0);
          await clickWorld(90, 10);
          doc = await getActiveDoc(page);
          assert(doc.entities.length === 2, `Collapsed square must not create entities, got ${doc.entities.length}`);
          logs = (await summary()).lastLogs || [];
          assert(logs.some((l) => /no room/i.test(l)), `Expected no-room log, got ${JSON.stringify(logs)}`);
          assert(/no room/i.test(await page.locator('.command-outcome-bar.tone-warn').innerText()), 'No-room warning must be visible above the command line');

          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Bowtie self-intersection and total collapse both refused cleanly';
        },
      );

      // 3. Plate with R=10 semicircular notch: OFFSET d=5 (R/2) preserves R=5 arc + swing arcs,
      //    OFFSET d=10 & d=15 outward succeed cleanly, and SYMOFFSET warns when inward side has no room.
      await recordStep(
        'OFFSET preserves arcs at d=R/2 and succeeds outward at d>=R; SYMOFFSET reports missing side',
        'OFFSET 5 and 10 outward on notchR10 plate, plus SYMOFFSET 15 on 20x20 square',
        'R=5 arc preserved at d=5 (3 arcs), outward succeeds at d=10 (2 arcs), SYMOFFSET logs inward no-room notice',
        async () => {
          await loadShapesDoc('offset-arc-notch.f2d', [
            {
              ...base,
              id: 'notch_r10',
              type: 'polyline',
              layer: 'PARTS',
              closed: true,
              vertices: [
                { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
                { x: 60, y: 60, bulge: -1 }, { x: 40, y: 60 }, { x: 0, y: 60 },
              ],
            },
            {
              ...base,
              id: 'tiny_sq',
              type: 'polyline',
              layer: 'PARTS',
              closed: true,
              vertices: [{ x: 0, y: 80 }, { x: 20, y: 80 }, { x: 20, y: 100 }, { x: 0, y: 100 }],
            },
          ]);

          await submitCli(page, 'OFFSET');
          await submitCli(page, '5');
          await clickWorld(50, 0);
          await clickWorld(50, -25);
          let doc = await getActiveDoc(page);
          assert(doc.entities.length === 3, `Expected 3 entities after notch d=5, got ${doc.entities.length}`);
          const out5 = doc.entities[2];
          const arcs5 = out5.vertices.filter((v) => Math.abs(v.bulge || 0) > 1e-6);
          assert(arcs5.length === 3, `Expected 3 arcs at d=R/2 (two swing arcs + R=5 notch arc), got ${arcs5.length}`);
          await page.keyboard.press('Escape');
          await waitRaf(page);

          await submitCli(page, 'OFFSET');
          await submitCli(page, '10');
          await clickWorld(50, 0);
          await clickWorld(50, -25);
          doc = await getActiveDoc(page);
          assert(doc.entities.length === 4, `Expected 4 entities after notch d=10 outward, got ${doc.entities.length}`);
          const out10 = doc.entities[3];
          const arcs10 = out10.vertices.filter((v) => Math.abs(v.bulge || 0) > 1e-6);
          assert(arcs10.length === 2, `Expected 2 swing arcs at d=R outward, got ${arcs10.length}`);
          await page.keyboard.press('Escape');
          await waitRaf(page);

          // SYMOFFSET 15 on 20x20 square: creates outward copy and explicitly states inward side has no room
          await submitCli(page, 'SYMOFFSET');
          await submitCli(page, '15');
          await clickWorld(10, 80);
          doc = await getActiveDoc(page);
          assert(doc.entities.length === 5, `Expected 5 entities after partial SYMOFFSET, got ${doc.entities.length}`);
          const logs = (await summary()).lastLogs || [];
          assert(
            logs.some((l) => /inward side has no room|no room/i.test(l)),
            `Expected partial SYMOFFSET notice, got ${JSON.stringify(logs)}`,
          );
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'Notch R=10 preserved arcs at d=5, succeeded outward at d=10, and SYMOFFSET reported missing inward side';
        },
      );

      assert(
        !guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
