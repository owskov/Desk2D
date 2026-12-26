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
    } finally {
      await context.close();
    }
  },
};
