// Force the layout change in the same event as the first point. Waiting for
// ResizeObserver before the click would make the old implementation pass.
// A side-panel width change keeps the drawing where it was on screen (bank-f-049 #4), so the first point is
// the one under the cursor when the button went down, in the canvas as it was before the reflow.
export default {
  id: 'viewport_placement',
  title: 'First placement during a canvas resize',
  commands: ['LINE', 'CIRCLE'],
  async run(ctx) {
    const { assert, waitRaf, clickRibbonTool, getActiveDoc } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        for (const tool of ['Line', 'Circle']) {
          await ctx.startBlankViaRibbon(page);
          await ctx.recordStep(tool, 'Home', 'First click at ' + viewport.width, async () => {
            await clickRibbonTool(page, new RegExp('^' + tool + '$', 'i'));
            const canvas = page.getByTestId('cad-viewport');
            const bounds = await canvas.boundingBox();
            const x = Math.floor(bounds.x + bounds.width * 0.41);
            const y = Math.floor(bounds.y + bounds.height * 0.43);
            await canvas.evaluate(el => {
              window.addEventListener('mousedown', e => {
                const hooks = window.__DESK2D_TEST__;
                const before = el.getBoundingClientRect();
                const cam = hooks.getStateSummary().camera;
                el.style.maxWidth = Math.floor(before.width) - 112 + 'px';
                const r = el.getBoundingClientRect();
                const width = Math.floor(r.width);
                const height = Math.floor(r.height);
                el.dataset.firstClick = JSON.stringify({
                  pending: hooks.getPaneRects()[0].w !== width,
                  x: cam.x + (e.clientX - before.left - Math.floor(before.width) / 2) / cam.zoom,
                  y: cam.y - (e.clientY - r.top - height / 2) / cam.zoom,
                });
              }, { capture: true, once: true });
            });
            await page.mouse.click(x, y);
            const expected = await canvas.evaluate(el => JSON.parse(el.dataset.firstClick));
            assert(expected.pending, 'The click did not exercise a pending resize');
            await waitRaf(page);
            await page.mouse.click(x + 95, y + 34);
            await page.keyboard.press('Escape');
            await waitRaf(page);
            const { entities } = await getActiveDoc(page);
            const pt = tool === 'Line' ? entities[0]?.p1 : entities[0]?.center;
            assert(entities.length === 1 && pt && Math.hypot(pt.x - expected.x, pt.y - expected.y) < 1e-7,
              tool + ' used the wrong first point after resize');
            await page.keyboard.press('Control+z');
            await waitRaf(page);
            assert(!(await getActiveDoc(page)).entities.length, 'Expected one undo');
            await canvas.evaluate(el => el.style.removeProperty('max-width'));
            await waitRaf(page);
            return 'Single click during reflow placed the expected point';
          });
        }
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
