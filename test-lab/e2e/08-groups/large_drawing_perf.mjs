import assert from 'node:assert/strict';

// ydelse-store-tegninger-01: real-mouse L3 verification on a synthetic 10,000-entity drawing
// with nested blocks, hatches, text, and dimensions:
// - Zoom out preserves StrokeBatcher + sub-pixel LOD (bounded Canvas2D draw calls)
// - Click, Window select, and Center OSNAP inside nested blocks work accurately
// - Layer Off / On / Freeze perform a single scene paint (no double paint from VisibilityStatus layout)
// - Hidden and frozen layers (top-level and inside blocks) can never be clicked, box-selected, or snapped.

export default {
  id: 'large_drawing_perf',
  title: 'Large drawing (10k): batched zoom/pan, nested-block OSNAP, single-paint layer toggle, and hidden/frozen exclusion',
  commands: ['ZOOM', 'LINE', 'LAYER'],
  async run(ctx) {
    const { recordStep, submitCli, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(15000);
    try {
      await ctx.startBlankViaRibbon(page);

      // Build a 10,000-entity synthetic drawing with background grid + an uncluttered test zone at x in [-1000..-200]
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      fixture.document.name = 'LargePerf10k';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.settings.gridVisible = false;
      fixture.document.settings.osnapEnabled = true;
      fixture.document.settings.osnapModes = {
        ...fixture.document.settings.osnapModes,
        endpoint: true,
        midpoint: true,
        center: true,
        intersection: true,
      };
      fixture.document.layers.push(
        { name: 'L_VIS', color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: false, printable: true },
        { name: 'L_HIDE', color: '#f97316', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: false, printable: true },
        { name: 'L_FREEZE', color: '#a855f7', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: false, printable: true },
      );
      fixture.document.blocks = {
        BLK_LEAF: {
          name: 'BLK_LEAF',
          basePoint: { x: 0, y: 0 },
          entities: [
            { ...base, id: 'bl_c', type: 'circle', layer: '0', center: { x: 20, y: 20 }, radius: 8 },
            { ...base, id: 'bl_l', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
          ],
        },
        BLK_TOP: {
          name: 'BLK_TOP',
          basePoint: { x: 0, y: 0 },
          entities: [
            { ...base, id: 'bt_i', type: 'insert', layer: '0', blockName: 'BLK_LEAF', position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0 },
          ],
        },
        BLK_MIXED_LAYER: {
          name: 'BLK_MIXED_LAYER',
          basePoint: { x: 0, y: 0 },
          entities: [
            { ...base, id: 'bm_vis', type: 'circle', layer: 'L_VIS', center: { x: 0, y: 0 }, radius: 15 },
            { ...base, id: 'bm_hid', type: 'circle', layer: 'L_HIDE', center: { x: 120, y: 0 }, radius: 15 },
            { ...base, id: 'bm_frz', type: 'circle', layer: 'L_FREEZE', center: { x: 240, y: 0 }, radius: 15 },
          ],
        },
      };

      const ents = [];
      // 1,600 groups * 6 entities = 9,600 background entities across [0..8000, 0..8000]
      for (let i = 0; i < 1600; i++) {
        const gx = (i % 40) * 200;
        const gy = Math.floor(i / 40) * 200;
        const layer = i % 3 === 0 ? 'L_VIS' : i % 3 === 1 ? 'L_HIDE' : 'L_FREEZE';
        ents.push(
          { ...base, id: `ln_${i}`, type: 'line', layer, p1: { x: gx, y: gy }, p2: { x: gx + 120, y: gy } },
          { ...base, id: `ci_${i}`, type: 'circle', layer, center: { x: gx + 60, y: gy + 60 }, radius: 15 },
          { ...base, id: `tx_${i}`, type: 'text', layer, position: { x: gx + 10, y: gy + 10 }, text: `T${i}`, height: 2.5, rotation: 0, align: 'left' },
          {
            ...base,
            id: `ht_${i}`,
            type: 'hatch',
            layer,
            loops: [[
              { x: gx + 20, y: gy + 20 },
              { x: gx + 25, y: gy + 20 },
              { x: gx + 25, y: gy + 25 },
              { x: gx + 20, y: gy + 25 },
            ]],
            pattern: 'SOLID',
            scale: 1,
            angle: 0,
          },
          {
            ...base,
            id: `dm_${i}`,
            type: 'dimension',
            layer,
            dimType: 'linear',
            p1: { x: gx, y: gy + 100 },
            p2: { x: gx + 12, y: gy + 100 },
            textPos: { x: gx + 6, y: gy + 105 },
          },
          {
            ...base,
            id: `ins_${i}`,
            type: 'insert',
            layer,
            blockName: 'BLK_TOP',
            position: { x: gx + 100, y: gy + 100 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
          },
        );
      }
      // Uncluttered interactive targets in the left margin x in [-900..-200], y in [200..600]
      ents.push(
        { ...base, id: 'tgt_vis_line', type: 'line', layer: 'L_VIS', p1: { x: -800, y: 500 }, p2: { x: -650, y: 500 } },
        { ...base, id: 'tgt_vis_blk', type: 'insert', layer: 'L_VIS', blockName: 'BLK_TOP', position: { x: -500, y: 500 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { ...base, id: 'tgt_hide_line', type: 'line', layer: 'L_HIDE', p1: { x: -800, y: 350 }, p2: { x: -650, y: 350 } },
        { ...base, id: 'tgt_hide_circle', type: 'circle', layer: 'L_HIDE', center: { x: -500, y: 350 }, radius: 18 },
        { ...base, id: 'tgt_freeze_line', type: 'line', layer: 'L_FREEZE', p1: { x: -800, y: 200 }, p2: { x: -650, y: 200 } },
        { ...base, id: 'tgt_mixed_blk', type: 'insert', layer: 'L_VIS', blockName: 'BLK_MIXED_LAYER', position: { x: -800, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0 },
      );
      // Pad cleanly to 10,000 entities
      while (ents.length < 10000) {
        const k = ents.length;
        ents.push({ ...base, id: `pad_${k}`, type: 'line', layer: 'L_VIS', p1: { x: (k % 50) * 150, y: 8200 }, p2: { x: (k % 50) * 150 + 80, y: 8200 } });
      }
      fixture.document.entities = ents;

      await page.getByTestId('file-open-input').setInputFiles({
        name: 'LargePerf10k.f2d',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 10000, undefined, { timeout: 25000 });
      await submitCli(page, 'ZE');
      await waitRaf(page);
      await waitRaf(page);

      // Step 1: Instrument Canvas2D calls and verify wheel zoom out stays batched with sub-pixel LOD
      await recordStep('Wheel zoom out on 10k heavy drawing keeps Canvas2D strokes batched and culls sub-pixel fill/text', 'Mouse wheel zoom out on canvas', 'Canvas2D call bounds', async () => {
        await page.evaluate(() => {
          const C = { stroke: 0, fill: 0, fillText: 0 };
          window.__perfCounts = C;
          if (!window.__perfPatched) {
            window.__perfPatched = true;
            const proto = CanvasRenderingContext2D.prototype;
            for (const k of ['stroke', 'fill', 'fillText']) {
              const orig = proto[k];
              proto[k] = function (...args) {
                if (window.__perfCounts) window.__perfCounts[k]++;
                return orig.apply(this, args);
              };
            }
          }
        });
        const box = await page.locator('canvas').first().boundingBox();
        assert.ok(box, 'Canvas bounding box missing');
        await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
        const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        // Zoom out 3 wheel steps so tiny texts/hatches/dims are sub-pixel
        for (let i = 0; i < 3; i++) {
          await page.mouse.wheel(0, 240);
          await page.waitForTimeout(40);
        }
        await page.waitForFunction((prev) => window.__DESK2D_TEST__.getPaintRevision(0) > prev, pBefore, { timeout: 10000 });
        await waitRaf(page);
        await waitRaf(page);
        const counts = await page.evaluate(() => ({ ...window.__perfCounts, paints: window.__DESK2D_TEST__.getPaintRevision(0) }));
        const paintsDelta = Math.max(1, counts.paints - pBefore);
        const strokesPerPaint = counts.stroke / paintsDelta;
        assert.ok(strokesPerPaint < 80, `Expected batched strokes/paint < 80 on zoomed-out 10k heavy drawing, got ${strokesPerPaint.toFixed(1)} (total=${counts.stroke}, paints=${paintsDelta})`);
        assert.equal(counts.fill, 0, `Expected 0 sub-pixel hatch/arrow fills when zoomed out, got ${counts.fill}`);
        assert.ok(counts.fillText / paintsDelta <= 4, `Expected <= 4 fillText/paint (origin axes only), got ${(counts.fillText / paintsDelta).toFixed(1)}`);
        return `zoom-out 10k: ${strokesPerPaint.toFixed(1)} strokes/paint, ${counts.fill} fills, ${counts.fillText} fillText across ${paintsDelta} paint(s)`;
      });

      // Zoom into the uncluttered left target zone [-900..-350, 0..600]
      await submitCli(page, 'ZOOM');
      await submitCli(page, '-900,-50');
      await submitCli(page, '-350,600');
      await waitRaf(page);
      await waitRaf(page);

      // Step 2: Single click, window select, and nested-block Center OSNAP with real mouse
      await recordStep('Mouse click, window select, and nested-block Center OSNAP work accurately on 10k drawing', 'Click + Window drag + LINE center snap', 'Selection & snap state', async () => {
        const visPt = await worldToPagePoint(page, -725, 500);
        await page.mouse.click(visPt.x, visPt.y);
        await waitRaf(page);
        let sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds ?? []);
        assert.deepEqual(sel, ['tgt_vis_line'], `Expected click to select tgt_vis_line, got ${JSON.stringify(sel)}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Left-to-right Window selection box enclosing tgt_vis_line [-800..-650, 500]
        const w1 = await worldToPagePoint(page, -830, 540);
        const w2 = await worldToPagePoint(page, -620, 460);
        await page.mouse.move(w1.x, w1.y);
        await page.mouse.down();
        await page.mouse.move(w2.x, w2.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
        sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds ?? []);
        assert.deepEqual(sel, ['tgt_vis_line'], `Expected window select to select tgt_vis_line, got ${JSON.stringify(sel)}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Nested block circle center OSNAP: tgt_vis_blk at (-500,500) + (10,10) + (20,20) = (-470,530)
        await submitCli(page, 'LINE');
        await waitRaf(page);
        const cenPt = await worldToPagePoint(page, -470, 530);
        await page.mouse.move(cenPt.x, cenPt.y, { steps: 3 });
        await waitRaf(page);
        const snapKind = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayState?.snap?.kind ?? null);
        assert.equal(snapKind, 'center', `Expected Center OSNAP on nested block circle at (-470,530), got ${snapKind}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'Click=tgt_vis_line, Window=tgt_vis_line, nested block OSNAP=center';
      });

      // Step 3: Layer Off, Hidden exclusion, Layer On, and Freeze via Layer Manager UI with real mouse (single paint!)
      await recordStep('Layer Off/On/Freeze each perform 1 scene paint and strictly block hidden/frozen click, box select, and OSNAP', 'Click Layer Manager ☀ and ❄ toggles + mouse probe', '1 paint + 0 hidden hits', async () => {
        const panel = page.getByTestId('layer-manager');
        if (!(await panel.isVisible().catch(() => false))) {
          await submitCli(page, 'LAYER');
          await panel.waitFor({ state: 'visible', timeout: 8000 });
          await waitRaf(page);
          await waitRaf(page);
        }
        const hideCard = panel.locator('.layer-card').filter({ has: page.locator('.layer-name', { hasText: /^L_HIDE$/ }) }).first();
        const hideEye = hideCard.locator('button.ltog').nth(0);
        const freezeCard = panel.locator('.layer-card').filter({ has: page.locator('.layer-name', { hasText: /^L_FREEZE$/ }) }).first();
        const freezeBtn = freezeCard.locator('button.ltog').nth(1);

        // Toggle L_HIDE OFF: must trigger exactly 1 scene paint!
        const pOff0 = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        await hideEye.click();
        await page.waitForFunction((prev) => window.__DESK2D_TEST__.getPaintRevision(0) > prev, pOff0, { timeout: 10000 });
        await waitRaf(page);
        await waitRaf(page);
        const pOff1 = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        assert.equal(pOff1 - pOff0, 1, `Expected exactly 1 scene paint on Layer Off, got ${pOff1 - pOff0}`);

        // Freeze L_FREEZE: must trigger exactly 1 scene paint!
        const pFrz0 = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        await freezeBtn.click();
        await page.waitForFunction((prev) => window.__DESK2D_TEST__.getPaintRevision(0) > prev, pFrz0, { timeout: 10000 });
        await waitRaf(page);
        await waitRaf(page);
        const pFrz1 = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        assert.equal(pFrz1 - pFrz0, 1, `Expected exactly 1 scene paint on Layer Freeze, got ${pFrz1 - pFrz0}`);

        // Click on hidden L_HIDE line, frozen L_FREEZE line, and hidden/frozen leaves inside BLK_MIXED_LAYER -> 0 selections!
        for (const [label, wx, wy] of [
          ['hidden top line', -725, 350],
          ['frozen top line', -725, 200],
          ['hidden block circle rim', -665, 50],
          ['frozen block circle rim', -545, 50],
        ]) {
          const pt = await worldToPagePoint(page, wx, wy);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
          const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds ?? []);
          assert.equal(sel.length, 0, `Clicked ${label} at (${wx},${wy}) and unexpectedly selected ${JSON.stringify(sel)}`);
        }

        // Crossing box drag (right-to-left) over hidden L_HIDE line & circle -> 0 selections!
        const c1 = await worldToPagePoint(page, -460, 390);
        const c2 = await worldToPagePoint(page, -820, 310);
        await page.mouse.move(c1.x, c1.y);
        await page.mouse.down();
        await page.mouse.move(c2.x, c2.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
        let sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds ?? []);
        assert.equal(sel.length, 0, `Crossing box over hidden L_HIDE unexpectedly selected ${JSON.stringify(sel)}`);

        // OSNAP over hidden L_HIDE circle center (-500, 350) and hidden block circle center (-680, 50) -> no snap!
        await submitCli(page, 'LINE');
        await waitRaf(page);
        for (const [label, wx, wy] of [
          ['hidden top circle center', -500, 350],
          ['hidden block circle center', -680, 50],
          ['frozen block circle center', -560, 50],
        ]) {
          const pt = await worldToPagePoint(page, wx, wy);
          await page.mouse.move(pt.x, pt.y, { steps: 3 });
          await waitRaf(page);
          const snapKind = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayState?.snap?.kind ?? null);
          assert.equal(snapKind, 'none', `OSNAP unexpectedly snapped (${snapKind}) to ${label} at (${wx},${wy})`);
        }
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Thaw L_FREEZE and turn L_HIDE back ON -> each 1 scene paint, and tgt_hide_line is clickable again!
        await freezeBtn.click();
        await waitRaf(page);
        await waitRaf(page);
        const pOn0 = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        await hideEye.click();
        await page.waitForFunction((prev) => window.__DESK2D_TEST__.getPaintRevision(0) > prev, pOn0, { timeout: 10000 });
        await waitRaf(page);
        await waitRaf(page);
        const pOn1 = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        assert.equal(pOn1 - pOn0, 1, `Expected exactly 1 scene paint on Layer On, got ${pOn1 - pOn0}`);

        const restoredPt = await worldToPagePoint(page, -725, 350);
        await page.mouse.click(restoredPt.x, restoredPt.y);
        await waitRaf(page);
        sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds ?? []);
        assert.deepEqual(sel, ['tgt_hide_line'], `Expected restored L_HIDE line to be selectable again, got ${JSON.stringify(sel)}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `layerOff=${pOff1 - pOff0} paint, layerFreeze=${pFrz1 - pFrz0} paint, layerOn=${pOn1 - pOn0} paint; 0 hidden/frozen hits; restored click ok`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in large_drawing_perf');
    } finally {
      await context.close();
    }
  },
};
