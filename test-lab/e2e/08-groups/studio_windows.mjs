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
        // PlotPreview paints from ResizeObserver. A visible canvas can still be its blank
        // 300 x 150 backing store, which would make Fit compare a real sheet with empty pixels.
        await page.waitForFunction(() => {
          const c = document.querySelector('.plot-preview-canvas');
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          return c && c.width === Math.round(c.parentElement.clientWidth * dpr)
            && c.height === Math.round(c.parentElement.clientHeight * dpr);
        });
        const initial = await pixels();
        await preview.hover();
        await page.mouse.wheel(0, -120);
        await page.waitForFunction(data => {
          const canvas = document.querySelector('.plot-preview-canvas');
          return !canvas.style.transform && canvas.toDataURL() !== data;
        }, initial);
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
        // Keep a point on the left edge of the printed sheet under the pointer when the frame changes shape.
        const edge = await preview.evaluate(c => {
          const y = Math.floor(c.height / 2);
          const pixels = c.getContext('2d').getImageData(0, y, c.width, 1).data;
          for (let x = 0; x < c.width; x++) if (pixels[4 * x] > 220) return x / c.width;
        });
        assert.ok(edge > 0 && edge < 0.4);
        await preview.evaluate((c, x) => {
          const frame = c.parentElement;
          const rect = frame.getBoundingClientRect();
          for (let i = 0; i < 10; i++) frame.dispatchEvent(new WheelEvent('wheel', {
            clientX: Math.round(rect.left + x * rect.width), clientY: Math.round(rect.top + rect.height / 2),
            deltaY: -120, bubbles: true, cancelable: true,
          }));
        }, edge);
        await page.keyboard.press('f');
        assert.ok((await preview.boundingBox()).width > 1200);
        await ctx.waitRaf(page);
        const sheetEdge = await preview.evaluate(c => {
          const pixels = c.getContext('2d').getImageData(0, Math.floor(c.height / 2), c.width, 1).data;
          for (let x = 0; x < c.width; x++) if (pixels[4 * x] > 220) return x / c.width;
        });
        assert.ok(Math.abs(edge - sheetEdge) < 0.05, 'Lost the zoomed sheet edge on resize: ' + sheetEdge);
        await page.keyboard.press('Escape');
        assert.equal(await meta.innerText(), settings);
        await page.keyboard.press('Escape');
      });
      await ctx.recordStep('Wheel at a hole', 'Nest, zoom and reset', 'NEST', async () => {
        await ctx.submitCli(page, 'NEST');
        const sheet = page.locator('.nest-preview-svg');
        await sheet.waitFor();
        const bounds = await sheet.boundingBox();
        const x = Math.round(bounds.x + bounds.width * 0.35);
        const y = Math.round(bounds.y + bounds.height * 0.6);
        const atPointer = () => sheet.evaluate((svg, [x, y]) => {
          const m = svg.getScreenCTM();
          const p = new DOMPoint(x, y).matrixTransform(m.inverse());
          return [p.x, p.y, m.a];
        }, [x, y]);
        const before = await atPointer();
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, -100);
        await page.getByText('125%', { exact: true }).first().waitFor();
        const after = await atPointer();
        assert.ok(after[2] > before[2]);
        assert.ok(Math.hypot(before[0] - after[0], before[1] - after[1]) * after[2] < 2);
        await page.getByLabel('Reset preview zoom to 100%').click();
        assert.equal(await sheet.evaluate(svg => svg.style.width), '100%');
        await page.keyboard.press('Escape');
      });
      await ctx.recordStep('Follow the toolpath', 'Simulate, maximize and return to the same step', 'GCODEOUT', async () => {
        await ctx.submitCli(page, 'GCODEOUT');
        await page.getByTestId('cam-simulate').click();
        const path = page.getByTestId('cam-toolpath-preview');
        const svg = path.locator('svg[role=img]');
        const replay = path.locator('input[type=range]');
        await replay.press('Home');
        const initial = await svg.boundingBox();
        await maximize.click();
        assert.ok((await svg.boundingBox()).height > initial.height);
        await page.getByTestId('studio-expand').click();
        assert.ok((await svg.boundingBox()).height > 500);
        await page.keyboard.press('Escape');
        assert.equal(await replay.inputValue(), '1');
        await page.keyboard.press('Escape');
      });
      await ctx.recordStep('Compare the cleaned plate', 'F, wheel, drag and Escape', 'LASERCLEAN', async () => {
        await ctx.submitCli(page, 'LASERCLEAN');
        const panes = page.locator('.bfs-compare-side .bfs-canvas svg');
        await panes.nth(1).waitFor();
        const small = await panes.first().boundingBox();
        await maximize.click();
        const large = await panes.first().boundingBox();
        assert.ok(large.width > small.width && large.height > small.height);
        await card.locator('h3').click();
        await page.keyboard.press('f');
        const expanded = page.getByTestId('bfs-preview-expand');
        assert.equal(await expanded.getAttribute('aria-pressed'), 'true');
        const boxes = () => panes.evaluateAll(items => items.map(el => el.getAttribute('viewBox')));
        await ctx.waitRaf(page);
        const initial = await boxes();
        await panes.first().hover();
        await page.mouse.wheel(0, -180);
        await page.waitForFunction(old => document.querySelector('.bfs-canvas svg').getAttribute('viewBox') !== old, initial[0]);
        const zoomed = await boxes();
        assert.equal(zoomed[0], zoomed[1]);
        const b = await panes.nth(1).boundingBox();
        await page.mouse.move(b.x + 100, b.y + 100);
        await page.mouse.down();
        await page.mouse.move(b.x + 140, b.y + 130, { steps: 4 });
        await page.mouse.up();
        const moved = await boxes();
        assert.notEqual(moved[0], zoomed[0]);
        assert.equal(moved[0], moved[1]);
        await page.keyboard.press('Escape');
        assert.equal(await expanded.getAttribute('aria-pressed'), 'false');
        for (const scope of ['part', 'sheet']) {
          const fit = page.getByTestId('laser-fit-' + scope);
          await fit.click();
          await page.getByTestId('bfs-zoom-in').click();
          assert.notEqual(await page.getByTestId('bfs-zoom-reset').innerText(), '100%');
          await fit.click();
          await ctx.waitRaf(page);
          assert.equal(await page.getByTestId('bfs-zoom-reset').innerText(), '100%');
        }
        const search = page.getByTestId('bfs-search');
        await search.click();
        await search.pressSequentially('f ');
        assert.equal(await search.inputValue(), 'f ');
        assert.equal(await expanded.getAttribute('aria-pressed'), 'false');
      });
      assert.deepEqual(guards.telemetry.pageErrors, []);
    } finally {
      await context.close();
    }
  },
};
