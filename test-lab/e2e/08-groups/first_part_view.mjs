// nybegynder-emne-01 (1): a first-time user types RECTANG 0,0 600,200 while zoomed in and sees one corner of the part.
// The result bar under the drawing offers »Show whole object«; the view itself does not move. One click shows the whole
// part. A part that is in view gets no offer, and after three offers it is not shown again (a practised user).
export default {
  id: 'first_part_view',
  title: 'A part drawn larger than the view offers »Show whole object« in the result bar, only when it helps and only a few times',
  commands: ['RECTANG', 'ZOOM'],
  async run(ctx) {
    const { assert, submitCli, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const pane = async () => (await page.evaluate(() => window.__DESK2D_TEST__.getPaneRects()))[0];
    const cli = async (...inputs) => { for (const t of inputs) { await submitCli(page, t); await waitRaf(page); } };
    const settle = async () => { await waitRaf(page); await page.waitForTimeout(150); await waitRaf(page); };
    const bar = page.getByTestId('command-outcome-bar');
    const button = page.getByTestId('outcome-show-whole-part-btn');
    const inside = async (x0, y0, x1, y1) => {
      const p = await pane();
      const [a, b] = await page.evaluate(([x0, y0, x1, y1]) => [
        window.__DESK2D_TEST__.worldToScreen(x0, y0, 0), window.__DESK2D_TEST__.worldToScreen(x1, y1, 0)], [x0, y0, x1, y1]);
      return Math.min(a.x, b.x) >= -0.5 && Math.max(a.x, b.x) <= p.w + 0.5 && Math.min(a.y, b.y) >= -0.5 && Math.max(a.y, b.y) <= p.h + 0.5;
    };
    const zoomIn = async () => { await cli('ZOOM', 'W', '0,0', '200,100'); await settle(); };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await ctx.startBlankViaRibbon(page);

      await ctx.recordStep('Part larger than the view', 'Command line RECTANG 0,0 600,200 at high zoom', 'Keyboard', async () => {
        await zoomIn();
        const before = (await summary()).camera;
        await cli('RECTANG', '0,0', '600,200');
        await settle();
        await button.waitFor({ timeout: 3000 }).catch(() => { throw new Error('No »Show whole object« in the result bar after a part larger than the view'); });
        const text = await bar.innerText();
        assert(/Only part of the new object is in view\./.test(text), `The result bar does not say why: "${text}"`);
        const after = (await summary()).camera;
        assert(after.zoom === before.zoom && after.x === before.x && after.y === before.y, 'The view moved by itself while the user was drawing');
        assert(!(await inside(0, 0, 600, 200)), 'The 600 × 200 part was already fully in view, so the test proves nothing');
        return text.replace(/\s+/g, ' ').trim();
      });

      await ctx.recordStep('Show whole object', 'Result bar > Show whole object', 'Mouse', async () => {
        await button.click();
        await settle();
        assert(await inside(0, 0, 600, 200), 'After »Show whole object« the 600 × 200 part is still not fully in view');
        assert(await button.count() === 0, 'The result bar stayed after the click');
        return 'whole part in view after one click';
      });

      await ctx.recordStep('Part in view', 'Command line RECTANG inside the view', 'Keyboard', async () => {
        await cli('RECTANG', '100,50', '200,120');
        await settle();
        assert(await button.count() === 0, '»Show whole object« was offered for a part that is fully in view');
        return 'no offer';
      });

      await ctx.recordStep('Last hole', 'Show whole object after a circle', 'Mouse', async () => {
        await zoomIn();
        await cli('CIRCLE', '575,175', '5');
        await settle();
        assert((await button.innerText()).trim() === 'Show whole object', 'The plate should fit');
        await button.click();
        await settle();
        assert(await inside(0, 0, 600, 200), 'The last hole hid the plate');
        return 'plate and hole visible';
      });

      await ctx.recordStep('Distant detail', 'Show new object', 'Mouse', async () => {
        await cli('CIRCLE', '50000,175', '5');
        await settle();
        assert((await button.innerText()).trim() === 'Show new object', 'The label should name only the new detail');
        await button.click();
        await settle();
        assert(await inside(49995, 170, 50005, 180) && !await inside(0, 0, 600, 200), 'Expected only the new detail');
        return 'new circle visible';
      });

      await ctx.recordStep('Practised user', 'A fourth part', 'Keyboard', async () => {
        await zoomIn();
        await cli('RECTANG', '0,1200', '600,1400');
        await settle();
        assert(await button.count() === 0, 'The offer came a fourth time: a practised user gets it again and again');
        return 'shown 3 times, then not again';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
