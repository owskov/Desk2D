import assert from 'node:assert/strict';

export default {
  id: 'sheet_box_windows',
  title: 'Inspect the working drawing and box plates',
  commands: ['FINGERBOX'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      await ctx.startBlankViaRibbon(page);
      for (const line of ['RECTANG', '0,0', '160,90', 'CIRCLE', '35,45', '12']) await ctx.submitCli(page, line);
      const maximize = page.getByTestId('studio-maximize');
      const expand = page.getByTestId('studio-expand');
      const fit = page.getByTestId('plot-fit');
      const card = page.locator('.modal-card');
      const escape = () => page.keyboard.press('Escape');
      async function inspect(box) {
        const art = card.locator(box ? '.fbox-preview svg' : '.sheet-preview canvas');
        await art.waitFor();
        assert.equal(await maximize.count(), 1);
        assert.equal(await maximize.getAttribute('aria-pressed'), 'false');
        await maximize.click();
        assert.equal((await card.boundingBox()).width, 1280);
        const field = card.locator(box ? '.fbox-grid input' : '.sheet-fields input').first();
        await field.focus();
        const value = await field.inputValue();
        await page.keyboard.press('f');
        assert.equal(await expand.getAttribute('aria-pressed'), 'false');
        await field.fill(value);
        await field.press('Tab');
        await field.focus();
        const scroll = () => art.evaluate(el => {
          const offsets = [];
          for (let p = el.parentElement; p; p = p.parentElement) offsets.push(p.scrollTop);
          return offsets;
        });
        await art.hover();
        const before = await scroll();
        const view = () => art.evaluate(el => el instanceof HTMLCanvasElement ? el.toDataURL() : el.getAttribute('viewBox'));
        const initial = await view();
        await page.mouse.wheel(0, -120);
        const settled = async () => {
          await ctx.waitRaf(page);
          await page.waitForFunction(() => !document.querySelector('.sheet-preview canvas')?.style.transform);
        };
        await settled();
        const zoom = await view();
        assert.ok(zoom !== initial, 'wheel did not zoom');
        assert.equal(await field.inputValue(), value);
        assert.deepEqual(await scroll(), before);
        const b = await art.boundingBox();
        await page.mouse.down();
        await page.mouse.move(b.x + b.width * 0.55, b.y + b.height * 0.55, { steps: 4 });
        await page.mouse.up();
        await settled();
        assert.ok(await view() !== zoom, 'drag did not pan');
        await fit.click();
        assert.ok(await view() === initial, 'Fit did not restore the page');
        await page.keyboard.press('f');
        assert.equal(await expand.getAttribute('aria-pressed'), 'true');
        assert.ok((await art.boundingBox()).width > 1200);
        await page.keyboard.press('Tab');
        assert.ok(await fit.evaluate(e => e === document.activeElement));
        await page.keyboard.down('Escape');
        await page.keyboard.down('Escape');
        await page.keyboard.up('Escape');
        assert.equal(await expand.getAttribute('aria-pressed'), 'false');
        assert.ok(await expand.evaluate(e => e === document.activeElement));
        assert.equal(await maximize.getAttribute('aria-pressed'), 'true');
        await art.hover();
        // Wheel delivery is asynchronous. Observe the zoom before the next step
        // temporarily removes the SVG by entering an invalid width.
        const fitted = box ? await art.evaluate(e => e.viewBox.baseVal.width) : 0;
        await page.mouse.wheel(0, -120);
        if (box) await page.waitForFunction(w => document.querySelector('.fbox-preview svg')?.viewBox.baseVal.width < w, fitted);
        await settled();
      }
      await ctx.recordStep('Working drawing', 'Annotate > Working Drawing', 'Create and review a zoomed sheet', async () => {
        const open = async () => {
          await ctx.clickRibbonTab(page, 'Annotate');
          await ctx.clickRibbonTool(page, /^Working Drawing$/i);
        };
        const output = doc => {
          const sheet = doc.layouts.find(l => l.name === 'Working drawing');
          assert.ok(sheet);
          // Each creation generates fresh identifiers, but all geometry and printed settings must match.
          return JSON.stringify([sheet, doc.entities], (key, value) => key === 'id' ? undefined : value);
        };
        await open();
        await card.locator('.modal-footer .btn-primary').click();
        await card.waitFor({ state: 'hidden' });
        const reference = output(await ctx.getActiveDoc(page));
        await ctx.submitCli(page, 'U');
        await open();
        await inspect(false);
        await card.locator('.modal-footer .btn-primary').click();
        await card.waitFor({ state: 'hidden' });
        assert.ok(output(await ctx.getActiveDoc(page)) === reference, 'zoom changed the generated sheet');
        await open();
        await expand.click();
        await escape();
        assert.ok(await card.locator('.sheet-preview canvas').isVisible());
        await escape();
        await ctx.submitCli(page, 'U');
      });
      await ctx.recordStep('Box Maker', 'Output > Box Maker', 'Change the width without resetting zoom', async () => {
        await ctx.clickRibbonTab(page, 'Output');
        await ctx.clickRibbonTool(page, /^Box Maker$/i);
        await inspect(true);
        const svg = card.locator('.fbox-preview svg');
        const width = () => svg.evaluate(e => e.viewBox.baseVal.width);
        const path = () => svg.locator('path').first().getAttribute('d');
        const before = await path();
        const field = card.locator('.fbox-grid input').first();
        await field.fill('0');
        await field.press('Tab');
        assert.equal(await svg.count(), 0);
        await field.fill('145');
        await field.press('Tab');
        assert.notEqual(await path(), before);
        // The new SVG exists before ResizeObserver sets its first viewBox.
        await page.waitForFunction(() => document.querySelector('.fbox-preview svg')?.viewBox.baseVal.width > 0);
        const zoom = await width();
        await fit.click();
        const fitted = await width();
        assert.ok(Math.abs(fitted / zoom - 1.25) < 0.001, 'Unexpected plate widths: ' + zoom + ' to ' + fitted);
        await page.setViewportSize({ width: 640, height: 360 });
        await ctx.waitRaf(page);
        const compact = await svg.boundingBox();
        assert.ok(compact.y > 0 && compact.y + compact.height < 360);
        await expand.click();
        assert.ok((await svg.boundingBox()).height > 270);
        await page.keyboard.press('Control+Escape');
        assert.equal(await expand.getAttribute('aria-pressed'), 'false');
        await escape();
      });
      assert.deepEqual(guards.telemetry.pageErrors, []);
    } finally {
      await context.close();
    }
  },
};
