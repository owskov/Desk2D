import assert from 'node:assert/strict';

export default {
  id: 'plot_paper_height',
  title: 'Choose a printed height for dimensions in Properties and undo it',
  commands: ['DIMLINEAR', 'PROPERTIES'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    try {
      await ctx.startBlankViaRibbon(page);
      for (const input of ['DIMLINEAR', '0,0', '120,0', '60,20']) await ctx.submitCli(page, input);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+a');
      const panel = page.locator('[data-side-panel="props"]');
      if (!(await panel.isVisible())) await page.keyboard.press('Control+1');
      await ctx.recordStep('Set paper height', 'Selection > Properties', 'Mouse and keyboard', async () => {
        const toggle = panel.getByRole('checkbox', { name: 'Same height on paper at every scale' });
        await toggle.check();
        const height = panel.getByRole('textbox', { name: 'Height on paper (mm)' });
        assert.equal(Number(await height.inputValue()), 2.5);
        await height.fill('3.5');
        await height.press('Enter');
        await ctx.waitRaf(page);
        const value = async () => (await ctx.getActiveDoc(page)).entities.find(e => e.type === 'dimension').paperHeightMm;
        assert.equal(await value(), 3.5);
        await height.press('Tab');
        await page.keyboard.press('Control+z');
        await ctx.waitRaf(page);
        assert.equal(await value(), 2.5);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        return 'Dimension paper height 2.5 mm, edited to 3.5 mm, restored by Undo';
      });
    } finally { await context.close(); }
  },
};
