import assert from 'node:assert/strict';

// The sheet pan is computed in a requestAnimationFrame after mousemove, and React applies the pan update
// later still. Releasing the mouse in between used to crash the whole canvas ("Cannot read properties of
// null (reading 'startPanX')"): the updater read the pan ref after mouseup had cleared it.
// The release is sent from a frame callback queued right after the canvas's own, so it always lands in
// that gap, the same as a quick double click or a short drag on a busy PC.

// The middle button pans the sheet; a left drag on empty paper draws a selection box. Both are released in the gap.
async function releaseInsideTheFrame(page, from, to, button = 1) {
  return page.evaluate(([fx, fy, tx, ty, button]) => new Promise((resolve) => {
    const target = document.elementFromPoint(fx, fy);
    const opts = { bubbles: true, cancelable: true, view: window };
    const buttons = button === 1 ? 4 : 1;
    target.dispatchEvent(new MouseEvent('mousedown', { ...opts, clientX: fx, clientY: fy, button, buttons }));
    target.dispatchEvent(new MouseEvent('mousemove', { ...opts, clientX: tx, clientY: ty, button, buttons }));
    // Queued after the canvas's frame callback: runs after the pan is computed, before React renders it.
    requestAnimationFrame(() => {
      target.dispatchEvent(new MouseEvent('mouseup', { ...opts, clientX: tx, clientY: ty, button, buttons: 0 }));
      resolve(target.getAttribute('data-testid') || target.tagName);
    });
  }), [from[0], from[1], to[0], to[1], button]);
}

export default {
  id: 'paper_pan_release',
  title: 'Sheet pan: releasing the mouse before the pan is drawn never crashes the canvas',
  commands: ['PAN'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    try {
      await ctx.recordStep('Sheet pan released inside one frame', 'Layout tab > middle-button drag / left box drag / click on the sheet', 'Paper Space Pan', async () => {
        await ctx.startBlankViaRibbon(page);
        await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await ctx.waitRaf(page);
        const canvas = page.getByTestId('cad-scene-canvas');
        const box = await canvas.boundingBox();
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        // A drag of 40 px and a click that barely moves (the second half of a double click).
        for (const [dx, dy, button] of [[40, 25, 1], [2, 1, 1], [-40, -25, 1], [40, 25, 0], [2, 1, 0]]) {
          const hit = await releaseInsideTheFrame(page, [cx, cy], [cx + dx, cy + dy], button);
          assert.equal(hit, 'cad-scene-canvas', `The release must reach the sheet canvas, got ${hit}`);
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          const crashed = await page.getByText('Canvas Render Recovery', { exact: true }).count();
          assert.equal(crashed, 0, `The canvas crashed after a release inside the frame (${dx}, ${dy}, button ${button})`);
        }
        assert.ok(await canvas.isVisible(), 'The sheet canvas must still be shown');
        assert.notEqual((await ctx.getActiveDoc(page)).activeSpace, 'model', 'The pan must stay on the sheet');
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Five releases inside the frame (middle-button pan drag, near-click, drag back; left box drag, near-click): no crash, no console error, sheet still shown';
      });
    } finally {
      await context.close();
    }
  },
};
