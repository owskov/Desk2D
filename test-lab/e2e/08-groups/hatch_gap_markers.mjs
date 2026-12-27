/**
 * skraver-gab-01: HATCHLEAKS canvas gap markers & navigation, room-scoped HATCH gap reporting &
 * label clamping, and single-room Close gap & hatch with single-step undo (real mouse, 1280x720, dark & light).
 */

function makeK3Dxf() {
  const out = [];
  const p = (c, v) => out.push(String(c), String(v));
  p(0, 'SECTION'); p(2, 'HEADER');
  p(9, '$ACADVER'); p(1, 'AC1015');
  p(9, '$INSUNITS'); p(70, 4);
  p(9, '$MEASUREMENT'); p(70, 1);
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LTYPE'); p(70, 1);
  p(0, 'LTYPE'); p(2, 'CONTINUOUS'); p(70, 0); p(3, 'Solid'); p(72, 65); p(73, 0); p(40, 0);
  p(0, 'ENDTAB');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 4);
  for (const [name, color] of [['0', 7], ['CUT', 7], ['AUX', 5], ['ROOMS', 3]]) {
    p(0, 'LAYER'); p(2, name); p(70, 0); p(62, color); p(6, 'CONTINUOUS');
  }
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  const line = (layer, x1, y1, x2, y2) => {
    p(0, 'LINE'); p(8, layer);
    p(10, x1); p(20, y1); p(30, 0);
    p(11, x2); p(21, y2); p(31, 0);
  };
  // Closed CUT rectangle + circle + crossing AUX centerlines + zero-length lines
  line('CUT', 0, 0, 120, 0);
  line('CUT', 120, 0, 120, 80);
  line('CUT', 120, 80, 0, 80);
  line('CUT', 0, 80, 0, 0);
  p(0, 'CIRCLE'); p(8, 'CUT'); p(10, 60); p(20, 40); p(30, 0); p(40, 14);
  line('AUX', 20, 20, 20, 20);
  line('AUX', 45, 60, 45, 60);
  line('AUX', 95, 25, 95, 25);
  line('AUX', -10, 40, 130, 40);
  line('AUX', 60, -10, 60, 90);
  // Right room [150..240] x [85..145] with 1.5 mm (right edge) & 2.2 mm (top-left corner) gaps
  line('ROOMS', 150, 85, 240, 85);
  line('ROOMS', 240, 85, 240, 112);
  line('ROOMS', 240, 113.5, 240, 145);
  line('ROOMS', 240, 145, 152.2, 145);
  line('ROOMS', 150, 145, 150, 85);
  // Left room [10..105] x [100..145] with 0.9 mm (bottom edge) gap
  line('ROOMS', 10, 100, 55, 100);
  line('ROOMS', 55.9, 100, 105, 100);
  line('ROOMS', 105, 100, 105, 145);
  line('ROOMS', 105, 145, 10, 145);
  line('ROOMS', 10, 145, 10, 100);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

function makeManyGapsDxf(count = 60) {
  const out = [];
  const p = (c, v) => out.push(String(c), String(v));
  p(0, 'SECTION'); p(2, 'HEADER');
  p(9, '$ACADVER'); p(1, 'AC1015');
  p(9, '$INSUNITS'); p(70, 4);
  p(9, '$MEASUREMENT'); p(70, 1);
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  const line = (x1, y1, x2, y2) => {
    p(0, 'LINE'); p(8, '0');
    p(10, x1); p(20, y1); p(30, 0);
    p(11, x2); p(21, y2); p(31, 0);
  };
  for (let i = 0; i < count; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const x0 = col * 30;
    const y0 = row * 25;
    line(x0, y0, x0 + 22, y0);
    line(x0 + 22, y0, x0 + 22, y0 + 18);
    line(x0 + 22, y0 + 18, x0, y0 + 18);
    line(x0, y0 + 18, x0, y0 + 1.0);
  }
  p(0, 'ENDSEC'); p(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

export default {
  id: 'hatch_gap_markers',
  title: 'HATCHLEAKS canvas markers & zoom, room-scoped HATCH gap size/clamping, and single-room Close gap & undo',
  commands: ['HATCHLEAKS', 'HATCH', 'UNDO'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const clickWorld = async (x, y) => {
      const pos = await worldToPagePoint(page, x, y);
      await page.mouse.move(pos.x, pos.y);
      await waitRaf(page);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
    };
    const openDxf = async (name, text) => {
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
      await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')), name, { timeout: 8000 });
      await waitRaf(page);
    };
    const gapMarks = async () => ((await state()).uxMarkers ?? []).filter((m) => m.kind === 'gap');
    const installOverlayTextSpy = async () => {
      await page.evaluate(() => {
        window.__gapLabelCalls = [];
        const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
        if (!ov) return;
        const c2d = ov.getContext('2d');
        if (!c2d || c2d.__gapSpyInstalled) return;
        const origFillText = c2d.fillText.bind(c2d);
        c2d.fillText = (text, x, y, ...rest) => {
          const str = String(text);
          if (/Gap|Gab/i.test(str)) {
            const m = c2d.measureText(str);
            const rect = ov.getBoundingClientRect();
            const dock = document.querySelector('.layers-dock.right-dock')?.getBoundingClientRect();
            const visibleRight = dock ? Math.min(rect.right, dock.left) : rect.right;
            window.__gapLabelCalls.push({ text: str, x, y, w: m.width, canvasW: visibleRight - rect.left, canvasH: rect.height });
          }
          return origFillText(text, x, y, ...rest);
        };
        c2d.__gapSpyInstalled = true;
      });
    };

    try {
      await openDxf('k3-rooms.dxf', makeK3Dxf());
      await ctx.submitCli(page, 'ZE');
      await waitRaf(page);
      await installOverlayTextSpy();

      await recordStep('A: HATCHLEAKS markers, sizes, Next zoom, selection scope & Esc clear', 'Ribbon Insert > Hatch Leaks > Next gap > Esc > Selection scope', 'Mouse-first, 1280x720', async () => {
        const beforeUndo = (await state()).undoDepth;
        const beforeCount = (await state()).entityCount;
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /Hatch Leaks/i);
        await waitRaf(page);

        const marks = await gapMarks();
        assert(marks.length === 3, `HATCHLEAKS should mark exactly 3 boundary gaps (got ${marks.length}: ${JSON.stringify(marks)})`);
        const labels = marks.map((m) => m.label ?? '').join(' | ');
        assert(labels.includes('0.9') && labels.includes('1.5') && labels.includes('2.2'), `Expected gap sizes 0.9, 1.5, 2.2 in markers, got: ${labels}`);
        assert((await state()).entityCount === beforeCount, 'HATCHLEAKS must not add entities');
        assert((await state()).undoDepth === beforeUndo, 'HATCHLEAKS must not push an Undo step');

        const nextBtn = page.getByTestId('outcome-next-gap-btn');
        await nextBtn.waitFor({ state: 'visible', timeout: 4000 });
        const camBefore = (await state()).camera;
        await nextBtn.click();
        await waitRaf(page);
        const camAfter = (await state()).camera;
        assert(camAfter.zoom !== camBefore.zoom || camAfter.x !== camBefore.x || camAfter.y !== camBefore.y, 'Next gap button must zoom to the gap');

        await key('Escape');
        assert((await gapMarks()).length === 0, 'Esc must clear HATCHLEAKS markers');

        // Selection scope: window-select only Left Room [10..105] x [100..145] via mouse drag
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        const p1 = await worldToPagePoint(page, 5, 148);
        const p2 = await worldToPagePoint(page, 110, 96);
        await page.mouse.move(p1.x, p1.y);
        await page.mouse.down();
        await page.mouse.move(p2.x, p2.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        assert((await state()).selectionIds.length === 5, `Expected 5 lines of left room selected (got ${(await state()).selectionIds.length})`);
        await clickRibbonTool(page, /Hatch Leaks/i);
        await waitRaf(page);
        const selMarks = await gapMarks();
        assert(selMarks.length === 1 && (selMarks[0].label ?? '').includes('0.9'), `Selection HATCHLEAKS should mark only the 0.9 mm gap (got ${JSON.stringify(selMarks)})`);
        await key('Escape');
        await key('Escape');
        return `3 gap markers (${labels}), Next zoomed cleanly, selection scope found 1 (0.9 mm), 0 undo/entities, cleared on Esc`;
      });

      await recordStep('B+C: Room-scoped HATCH gap, unclamped-free label, single-room close & 1-step Undo (dark & light)', 'Ribbon Home > Hatch > click right room > Close gap & hatch > Ctrl+Z', 'Mouse-first, 1280x720', async () => {
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        await page.evaluate(() => { window.__gapLabelCalls = []; });
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Hatch$/i);
        await clickWorld(195, 115);
        await waitRaf(page);
        await waitRaf(page);

        const bar = page.getByTestId('command-outcome-bar');
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        const barText = await bar.innerText();
        assert(barText.includes('2.2') && !barText.includes('0.9'), `Right room HATCH banner must report 2.2 mm and NOT neighbor 0.9 mm (got: ${barText})`);

        // Verify canvas gap labels stay strictly inside the canvas bounds (not clipped by Layer Properties Manager!)
        const drawnLabels = await page.evaluate(() => window.__gapLabelCalls || []);
        assert(drawnLabels.length > 0, 'Expected canvas gap labels to be drawn on overlay canvas');
        for (const lbl of drawnLabels) {
          assert(lbl.x >= 0 && lbl.x + lbl.w <= lbl.canvasW, `Gap label "${lbl.text}" clipped outside canvas width ${lbl.canvasW}: x=${lbl.x}, w=${lbl.w}`);
          assert(lbl.y >= 0 && lbl.y <= lbl.canvasH, `Gap label "${lbl.text}" clipped outside canvas height ${lbl.canvasH}: y=${lbl.y}`);
        }

        // Switch to Light theme and verify markers still render cleanly with zero console errors
        const themeBtn = page.locator('.qat-btn[title*="Theme"]').first();
        await themeBtn.click();
        await waitRaf(page);
        assert((await gapMarks()).length === 2, 'Gap markers must stay visible after switching to Light theme');
        await themeBtn.click();
        await waitRaf(page);

        const bridgeBtn = page.getByTestId('outcome-hatch-bridge-btn');
        await bridgeBtn.waitFor({ state: 'visible', timeout: 4000 });
        const btnText = await bridgeBtn.innerText();
        assert(btnText.includes('2.2 mm'), `Repair must identify the 2.2 mm opening (got: ${btnText})`);
        await clickWorld(25, 20);
        assert((await getActiveDoc(page)).entities.filter(e => e.type === 'hatch').length === 1, 'Neighbour should be hatched');
        assert(await page.locator('.cli-options').getByTestId('outcome-hatch-bridge-btn').isVisible(), 'Keep the repair in the active prompt');

        const undoBefore = (await state()).undoDepth;
        const countBefore = (await state()).entityCount;
        await bridgeBtn.click();
        await waitRaf(page);
        assert((await state()).undoDepth === undoBefore + 1, 'Close gap & hatch must be exactly 1 Undo step');
        const docAfterClose = await getActiveDoc(page);
        assert(docAfterClose.entities.filter((e) => e.type === 'hatch').length === 2, 'Both rooms should now be hatched');
        assert(!await bridgeBtn.isVisible(), 'A completed repair must leave the prompt');

        // Verify left room 0.9 mm gap is STILL open via HATCHLEAKS
        await key('Escape');
        await ctx.submitCli(page, 'HATCHLEAKS');
        await waitRaf(page);
        const remaining = await gapMarks();
        assert(remaining.length === 1 && (remaining[0].label ?? '').includes('0.9'), `Only left room 0.9 mm gap should remain open (got ${JSON.stringify(remaining)})`);
        await key('Escape');

        // Single Ctrl+Z reverts BOTH the hatch and closing lines
        await page.locator('canvas').first().hover();
        await key('Control+z');
        await waitRaf(page);
        assert((await state()).entityCount === countBefore, `One Ctrl+Z must restore original entity count ${countBefore} (got ${(await state()).entityCount})`);
        assert((await state()).undoDepth === undoBefore, 'One Ctrl+Z must restore undo depth');
        return `Right room reported 2.2 mm (btn: "${btnText}"), labels stayed inside canvas, dark/light ok, closed only right room, left 0.9 mm stayed open, 1-step Undo restored exact state`;
      });

      await recordStep('A: 60 gaps clutter cap at 1280x720', 'Open 60-gap DXF > HATCHLEAKS > verify <= 12 simultaneous labels', 'Clutter guard, 1280x720', async () => {
        await openDxf('sixty-gaps.dxf', makeManyGapsDxf(60));
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        await installOverlayTextSpy();
        await page.evaluate(() => { window.__gapLabelCalls = []; });
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /Hatch Leaks/i);
        await waitRaf(page);
        await waitRaf(page);
        const marks = await gapMarks();
        assert(marks.length === 60, `Expected 60 gaps detected (got ${marks.length})`);
        const drawnCount = await page.evaluate(() => {
          const calls = window.__gapLabelCalls || [];
          // Count unique labels from the last repaint frame (dedupe by text+pos)
          const uniq = new Set(calls.map((c) => `${c.text}@${Math.round(c.x)},${Math.round(c.y)}`));
          return uniq.size;
        });
        assert(drawnCount >= 1 && drawnCount <= 12, `60 gaps must not flood screen with >12 simultaneous labels (drew ${drawnCount})`);
        await key('Escape');
        return `60 gaps detected, screen capped to ${drawnCount} non-overlapping labels at 1280x720`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Zero page/console errors');
    } finally {
      await context.close();
    }
    return { ok: true };
  },
};
