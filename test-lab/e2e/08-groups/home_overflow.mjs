// Home must remain operable without a horizontal wheel or a system scrollbar.
export default {
  id: 'home_overflow',
  title: 'Reach the full Home ribbon with buttons and keyboard',
  commands: ['LINE', 'MOVE', 'BLOCK', 'INSERT', 'DIST', 'AREA', 'CAL', 'GROUP', 'UNGROUP', 'QSELECT'],
  async run(ctx) {
    const { assert, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: true });
    try {
      await ctx.startBlankViaRibbon(page);
      const strip = page.locator('.cad-ribbon-strip');
      const left = page.getByTestId('home-scroll-left');
      const right = page.getByTestId('home-scroll-right');
      const read = () => strip.evaluate(el => {
        const box = el.getBoundingClientRect();
        const groups = [...el.querySelectorAll('.ribbon-group')];
        return groups.map(g => {
          const r = g.getBoundingClientRect();
          const buttons = [...g.querySelectorAll('button')];
          const whole = r.left >= box.left - 0.5 && r.right <= box.right + 0.5 &&
            getComputedStyle(g).opacity === '1' && buttons.every(b => {
              const t = b.getBoundingClientRect();
              return t.top >= box.top && t.bottom <= box.top + el.clientHeight + 0.5 &&
                b.scrollHeight <= b.clientHeight + 1 && b.scrollWidth <= b.clientWidth + 1 &&
                b.contains(document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2));
            });
          return { whole, commands: buttons.map(b => b.dataset.ribbonCmd) };
        });
      });
      const ends = async atRight => {
        await waitRaf(page);
        const groups = await read();
        const visible = groups.filter(g => g.whole).flatMap(g => g.commands);
        const required = atRight ? ['BLOCK', 'INSERT', 'DIST', 'AREA', 'CAL', 'GROUP', 'UNGROUP', 'QSELECT'] : ['LINE', 'MOVE'];
        assert(required.every(c => visible.includes(c)), 'Incomplete Home groups: ' + JSON.stringify(groups));
      };
      for (const [width, height] of [[1024, 680], [1280, 800], [1920, 1080]]) {
        await ctx.recordStep('Home', width + ' px', 'Reach both ends of the ribbon', async () => {
          await page.setViewportSize({ width, height });
          await ends(false);
          const fits = await page.locator('.cad-topbar').evaluate(bar => {
            const picker = bar.querySelector('.sample-select');
            const feedback = bar.querySelector('.cad-topbar-right').lastElementChild;
            return picker.clientWidth >= 74 && feedback.getBoundingClientRect().right <= innerWidth;
          });
          assert(fits, 'Drawing picker or Feedback clipped at ' + width);
          const canvas = await page.getByTestId('cad-viewport').boundingBox();
          if (width === 1024) {
            await right.click({ timeout: 3500 });
            await ends(true);
            await left.click({ timeout: 3500 });
            await ends(false);
            await right.focus();
            await page.keyboard.press('Enter');
            await ends(true);
            await left.focus();
            await page.keyboard.press('Space');
            await ends(false);
            await right.click();
          } else {
            assert(await right.count() === 0 && await left.count() === 0, 'Unneeded scroll controls');
            await ends(true);
          }
          await page.locator('[data-ribbon-tab="insert"]').click();
          assert(await right.count() === 0, 'Home arrows leaked to Insert');
          await page.locator('[data-ribbon-tab="home"]').click();
          await ends(false);
          const after = await page.getByTestId('cad-viewport').boundingBox();
          assert(JSON.stringify(after) === JSON.stringify(canvas), 'Canvas moved during ribbon navigation');
          return 'Reachable tool groups, stable drawing area and tab return';
        });
      }
      await ctx.recordStep('Home', '1024 px', 'Use one-shot OSNAP beside floating Properties', async () => {
        await page.setViewportSize({ width: 1024, height: 680 });
        await waitRaf(page);
        const props = page.locator('[data-side-panel="props"]');
        if (await props.count() === 0) await page.getByTestId('dock-tab-props').click();
        if (!await props.evaluate(el => el.classList.contains('dock-flyout'))) {
          await page.getByTestId('dock-pin-props').click();
          if (await props.count() === 0) await page.getByTestId('dock-tab-props').click();
        }
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="LINE"]').first().click();
        const canvas = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(canvas.x + canvas.width * 0.6, canvas.y + canvas.height * 0.6);
        await waitRaf(page);
        const banner = page.locator('.drafting-prompt');
        const panel = await props.boundingBox();
        const box = await banner.boundingBox();
        assert(box.x >= panel.x + panel.width && box.x + box.width <= canvas.x + canvas.width,
          'Floating Properties must not cover LINE controls');
        const snap = banner.locator('.snap-picker');
        await snap.click({ timeout: 3000 });
        assert(await snap.getAttribute('aria-expanded') === 'true', 'OSNAP must open beside Properties');
        const menu = page.locator('.cad-viewport > .cad-context-menu');
        const aboveInput = await menu.evaluate(el => {
          const hud = document.querySelector('[data-testid="dyn-input-hud"]');
          return !hud || Number(getComputedStyle(el).zIndex) > Number(getComputedStyle(hud).zIndex);
        });
        assert(aboveInput, 'The DYN readout must not cover the OSNAP menu');
        await menu.getByRole('button', { name: /Endpoint/i }).first().click({ timeout: 3000 });
        assert(await snap.getAttribute('aria-expanded') === 'false', 'Endpoint must close the OSNAP menu');
        await page.keyboard.press('Escape');
        // Explicit unpin enables auto-hide. The first click must still reach its target.
        await page.setViewportSize({ width: 1920, height: 1080 });
        await waitRaf(page);
        if (await props.count() === 0) await page.getByTestId('dock-tab-props').click();
        if (!await props.evaluate(el => el.classList.contains('dock-flyout'))) {
          await page.getByTestId('dock-pin-props').click();
        }
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="LINE"]').first().click();
        if (await props.count() === 0) await page.getByTestId('dock-tab-props').click();
        await snap.click({ timeout: 3000 });
        assert(await snap.getAttribute('aria-expanded') === 'true', 'Unpinned dock moved OSNAP during click');
        await menu.getByRole('button', { name: /Endpoint/i }).first().click({ timeout: 3000 });
        await page.keyboard.press('Escape');
        return 'OSNAP remains visible and clickable during LINE';
      });
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
