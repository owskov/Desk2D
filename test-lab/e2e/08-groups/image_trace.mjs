// Synthetic plate with two holes and a cutout. The reference spans just the
// plate, not the white margins in the bitmap.
export default {
  id: 'image_trace',
  title: 'Trace a dimensioned line drawing into editable geometry',
  commands: ['IMAGETRACE'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, waitRaf, clickRibbonTab, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached' });
      }
      const tool = async cmd => page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first().click();
      await recordStep('Trace a sketch', 'Insert > Image > Img Trace', 'One contour per rectangle and two circular holes', async () => {
        await page.getByTestId('ribbon-new').click();
        await clickRibbonTab(page, 'Insert');
        await tool('IMAGETRACE');
        const dialog = page.locator('[role="dialog"]').filter({ hasText: 'IMAGETRACE' });
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), dialog.locator('.btn-primary').click()]);
        const png = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 600; canvas.height = 400;
          const g = canvas.getContext('2d');
          g.fillStyle = 'white'; g.fillRect(0, 0, 600, 400); g.lineWidth = 4;
          g.strokeRect(30, 20, 540, 360); g.strokeRect(250, 120, 100, 160);
          for (const x of [140, 460]) { g.beginPath(); g.arc(x, 200, 40, 0, Math.PI * 2); g.stroke(); }
          return canvas.toDataURL().split(',')[1];
        });
        await chooser.setFiles({ name: 'plate.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
        await page.waitForFunction((cmd) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === cmd, 'IMAGEATTACH', { timeout: 15000 });
        await submitCli(page, '');
        await submitCli(page, '');
        await page.waitForFunction(() => document.body.innerText.includes('plate.png'));
        await clickRibbonTab(page, 'Insert');
        await tool('IMAGETRACE');
        await dialog.locator('svg polygon').first().waitFor();
        const mode = dialog.getByLabel('Tracing mode');
        assert(await mode.inputValue() === 'contour', 'Default is still contour');
        await mode.selectOption('sketch');
        await dialog.getByText(/2 × CIRCLE/).waitFor();
        assert(await dialog.locator('svg polygon').count() === 2, 'The preview must have two rectangles');
        await dialog.getByLabel('Scale new objects').check();
        const box = await dialog.locator('svg polygon').first().boundingBox();
        await page.mouse.click(box.x, box.y);
        await page.mouse.click(box.x + box.width, box.y);
        await dialog.getByLabel('Known length', { exact: true }).fill('540');
        await dialog.getByRole('button', { name: 'Insert geometry' }).click();
        await dialog.waitFor({ state: 'hidden' });
        await waitRaf(page);
        const { entities } = await getActiveDoc(page);
        const frame = entities.find(e => e.type === 'polyline');
        assert(entities.length === 5 && entities.filter(e => e.type === 'circle').length === 2, 'No duplicates');
        const xs = frame.vertices.map(v => v.x);
        assert(Math.abs(Math.max(...xs) - Math.min(...xs) - 540) < 0.001, 'Reference must match');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const after = await getActiveDoc(page);
        assert(after.entities.length === 1 && after.entities[0].type === 'image', 'Undo keeps only the original image');
        return 'Two circles, two outlines, 540 mm and one Undo';
      });
      assert(!guards.telemetry.pageErrors.length, guards.telemetry.pageErrors.join(' | '));
    } finally { await context.close(); }
  },
};
