import assert from 'node:assert/strict';

export default {
  id: 'studio_windows',
  title: 'Studio window size and preview navigation',
  commands: ['PLOT', 'NEST', 'GCODEOUT', 'LASERCLEAN', 'AILASER', 'ENGRAVETEXT'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 } });
    try {
      await ctx.startBlankViaRibbon(page);
      for (const line of ['RECTANG', '0,0', '320,180', 'CIRCLE', '80,80', '10']) await ctx.submitCli(page, line);
      const maximize = page.getByTestId('studio-maximize');
      const card = page.locator('.modal-card');
      await ctx.recordStep('Remember each window separately', 'Plot, Nest, Plot', 'PLOT', async () => {
        await ctx.submitCli(page, 'PLOT');
        await maximize.click();
        assert.equal((await card.boundingBox()).width, 1366);
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'NEST');
        assert.equal(await maximize.getAttribute('aria-pressed'), 'false');
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'PLOT');
        assert.equal(await maximize.getAttribute('aria-pressed'), 'true');
        await card.locator('h3').first().dblclick();
        assert.ok((await card.boundingBox()).width < 1366);
        await page.keyboard.press('Escape');
      });
      await ctx.recordStep('Inspect a PDF without changing scale', 'Wheel, drag, fit, F, Escape', 'PLOT', async () => {
        await ctx.submitCli(page, 'PLOT');
        const preview = page.getByTestId('plot-live-preview');
        const meta = page.getByTestId('plot-preview-meta');
        const settings = await meta.innerText();
        const pixels = () => preview.evaluate(c => c.toDataURL());
        const initial = await pixels();
        await preview.hover();
        await page.mouse.wheel(0, -120);
        await page.waitForFunction(() => document.querySelector('.plot-preview-canvas').style.transform);
        await page.waitForFunction(() => !document.querySelector('.plot-preview-canvas').style.transform);
        const zoomed = await pixels();
        assert.ok(zoomed !== initial);
        await page.mouse.down();
        const b = await preview.boundingBox();
        await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.6);
        await page.mouse.up();
        await page.waitForFunction(() => !document.querySelector('.plot-preview-canvas').style.transform);
        assert.ok(await pixels() !== zoomed);
        await page.getByTestId('plot-fit').click();
        assert.ok(await pixels() === initial);
        await page.keyboard.press('f');
        assert.ok((await preview.boundingBox()).width > 1200);
        await page.keyboard.press('Escape');
        assert.equal(await meta.innerText(), settings);
        await page.keyboard.press('Escape');
      });
      assert.deepEqual(guards.telemetry.pageErrors, []);
    } finally {
      await context.close();
    }
  },
};
