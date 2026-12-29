// Home must remain operable without a horizontal wheel or a system scrollbar.
export default {
  id: 'home_overflow',
  title: 'Reach the full Home ribbon with buttons and keyboard',
  commands: ['LINE', 'MOVE', 'MEASURE', 'DRAWORDER', 'BLOCK', 'INSERT', 'DIST', 'AREA', 'CAL', 'GROUP', 'UNGROUP', 'QSELECT'],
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
        const required = atRight ? ['BLOCK', 'INSERT', 'DIST', 'AREA', 'CAL', 'GROUP', 'UNGROUP', 'QSELECT'] : ['LINE', 'MOVE', 'MEASURE', 'DRAWORDER'];
        assert(required.every(c => visible.includes(c)), `Incomplete Home groups at ${page.viewportSize().width}px (${atRight ? 'right' : 'left'}): ` + JSON.stringify(groups));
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
      await ctx.recordStep('Home', 'Keyboard focus', 'Keep the focused command visible when narrowing the window', async () => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await waitRaf(page);
        const dist = strip.locator('[data-ribbon-cmd="DIST"]');
        await dist.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await page.setViewportSize({ width: 1024, height: 768 });
        await waitRaf(page);
        const visibleFocus = async (target) => target.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const clip = el.closest('.cad-ribbon-strip')?.getBoundingClientRect();
          const edge = Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth));
          return el === document.activeElement && el.matches(':focus-visible') && style.outlineStyle !== 'none' &&
            !el.closest('[data-home-clipped]') && rect.left - edge >= (clip?.left ?? 0) &&
            rect.right + edge <= (clip?.right ?? innerWidth) &&
            el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
        assert(await visibleFocus(dist), 'Distance lost visible focus on resize');
        await right.focus();
        assert(await visibleFocus(right), 'Right arrow focus clipped');
        await left.focus();
        assert(await visibleFocus(left), 'Left arrow focus clipped');
        await page.keyboard.press('Enter');
        await ends(false);
        await page.keyboard.press('Tab');
        assert(await visibleFocus(strip.locator('[data-ribbon-cmd="LINE"]')), 'First command not reachable from left arrow');
        return 'Distance, both arrows and Line retain a visible keyboard outline';
      });
      await ctx.recordStep('Home', 'Keyboard', 'Scroll with the arrow keys and leave Welcome with Escape', async () => {
        await page.setViewportSize({ width: 1024, height: 680 });
        await strip.evaluate(el => { el.scrollLeft = 0; });
        await waitRaf(page);
        const at = () => strip.evaluate(el => el.scrollLeft);
        await right.focus();
        await page.keyboard.press('ArrowRight');
        await waitRaf(page);
        const moved = await at();
        assert(moved > 0, 'ArrowRight on the right arrow must scroll Home');
        await left.focus();
        await page.keyboard.press('ArrowLeft');
        await waitRaf(page);
        assert(await at() < moved, 'ArrowLeft on the left arrow must scroll Home back');
        const welcome = page.locator('.ribbon-welcome');
        await welcome.focus();
        await page.keyboard.press('Enter');
        await page.waitForSelector('#quick-setup', { timeout: 3000 });
        await page.keyboard.press('Escape');
        // QuickSetup restores focus in the next animation frame. Both conditions share the original deadline.
        await page.waitForFunction(() => !document.querySelector('#quick-setup') &&
          document.activeElement === document.querySelector('.ribbon-welcome'), null, { timeout: 3000 });
        assert(await welcome.evaluate(el => el === document.activeElement), 'Escape must return focus to Welcome');
        return 'Arrow keys scroll Home both ways; Escape returns focus to Welcome';
      });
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
      await ctx.recordStep('Home', '1024 px', 'Keep the status bar in view with many long layout tabs', async () => {
        await page.setViewportSize({ width: 1024, height: 680 });
        const base = { type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
        const entities = Array.from({ length: 50 }, (_, i) => ({
          ...base, id: 'l' + i, p1: { x: -987654.321 + i * 400, y: -876543.21 }, p2: { x: -987354.321 + i * 400, y: -876243.21 },
        }));
        const layouts = Array.from({ length: 6 }, (_, i) => ({
          id: 'lay' + i, name: `Plan-${i + 1}-Ground-floor-ventilation-revision-B`, paperEntities: [], viewports: [],
        }));
        const drawing = { name: 'status-layouts-1024', entities, constraints: [], layouts, settings: { units: 'mm' } };
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'status-layouts-1024.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: drawing })),
        });
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="statusbar"] .space-tab').length === 7, null, { timeout: 8000 });
        const viewport = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.move(viewport.x + 20, viewport.y + viewport.height - 20);
        await page.locator('[data-testid="statusbar"] .space-tab').last().focus();
        await waitRaf(page);
        const state = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="statusbar"]');
          const app = document.querySelector('.cad-app').getBoundingClientRect();
          const zoom = bar.querySelector('.status-toggles > .st-btn:last-child').getBoundingClientRect();
          const coords = bar.querySelector('.status-coords');
          return { shifted: scrollX !== 0 || Math.abs(app.left) > 0.5, overflow: bar.scrollWidth > bar.clientWidth + 1, zoomRight: zoom.right,
            coordsCut: coords.scrollWidth > coords.clientWidth + 1, coords: coords.textContent.trim() };
        });
        assert(!state.shifted && !state.overflow && !state.coordsCut && state.zoomRight <= 1024.5,
          'Status bar overflows with long layout tabs: ' + JSON.stringify(state));
        return 'Layout tabs scroll in their own strip; the app, the coordinates and every status control stay on screen';
      });
      await ctx.recordStep('Status bar', '1000–1920 px', 'Show each focused layout tab in full and keep Model and the active tab in view', async () => {
        const tabs = page.locator('[data-testid="statusbar"] .space-tab');
        // Every visible tab on one line, inside the window; the focused tab whole, uncovered and with its ring.
        const state = () => page.evaluate(() => {
          const bar = document.querySelector('[data-testid="statusbar"]');
          const strip = bar.querySelector('.space-tabs');
          const s = strip.getBoundingClientRect();
          const all = [...strip.querySelectorAll('.space-tab')];
          const whole = el => {
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            const ring = el.matches(':focus-visible') ? Math.max(0, parseFloat(st.outlineOffset) + parseFloat(st.outlineWidth)) : 0;
            const y = r.top + r.height / 2;
            const at = x => { const hit = document.elementFromPoint(x, y); return hit === el || el.contains(hit); };
            // A pinned tab (and its shadow) painted above this one must not cover the tab or its focus ring.
            const z = t => getComputedStyle(t).position === 'static' ? -1 : (parseInt(getComputedStyle(t).zIndex, 10) || 0);
            const covered = all.some(t => {
              if (t === el || z(t) < 0 || z(t) <= z(el)) return false;
              const o = t.getBoundingClientRect();
              const shadows = [...getComputedStyle(t).boxShadow.matchAll(/(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px/g)];
              const out = side => Math.max(0, ...shadows.map(m => side * +m[1] + +m[4]));
              return r.left - ring < o.right + out(1) && r.right + ring > o.left - out(-1);
            });
            return r.left - ring >= s.left - 0.5 && r.right + ring <= s.right + 0.5 && r.bottom <= innerHeight &&
              at(r.left + 1) && at(r.right - 1) && !covered;
          };
          const focus = document.activeElement;
          const active = strip.querySelector('.space-tab.active');
          const app = document.querySelector('.cad-app').getBoundingClientRect();
          return {
            shifted: scrollX !== 0 || Math.abs(app.left) > 0.5 || document.documentElement.scrollLeft !== 0,
            overflow: bar.scrollWidth > bar.clientWidth + 1 || bar.getBoundingClientRect().bottom > innerHeight + 0.5,
            wrapped: [...bar.querySelectorAll('.space-tab, .st-btn')].filter(b => b.getBoundingClientRect().width > 0 &&
              (b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1)).map(b => b.textContent.trim()),
            focused: all.includes(focus) ? focus.textContent.trim() : null,
            focusWhole: all.includes(focus) ? whole(focus) && focus.matches(':focus-visible') && getComputedStyle(focus).outlineStyle !== 'none' : null,
            model: whole(all[0]),
            active: whole(active),
            lastActive: active === all.at(-1),
            scrollLeft: strip.scrollLeft,
          };
        });
        const sizes = [[1000, 700], [1024, 680], [1024, 768], [1280, 800], [1366, 768], [1440, 900], [1600, 900], [1920, 1080]];
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await waitRaf(page);
          const where = width + 'x' + height;
          await tabs.first().focus();
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          const seen = [];
          for (let i = 0; i < 7; i++) {
            if (i) await page.keyboard.press('Tab');
            await waitRaf(page);
            const s = await state();
            seen.push(s.focused);
            assert(s.focusWhole && s.model && !s.shifted && !s.overflow && !s.wrapped.length,
              `Tab ${i + 1} at ${where}: ` + JSON.stringify(s));
          }
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press('Shift+Tab');
            await waitRaf(page);
            const s = await state();
            assert(s.focusWhole && s.model && !s.shifted, `Shift+Tab ${i + 1} at ${where}: ` + JSON.stringify(s));
          }
          assert(new Set(seen).size === 7, 'Tab must visit all 7 tabs at ' + where + ': ' + JSON.stringify(seen));
          await tabs.last().focus();
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press('ArrowLeft');
            await waitRaf(page);
            const s = await state();
            assert(s.focused === seen[5 - i] && s.focusWhole && s.model, `ArrowLeft ${i + 1} at ${where}: ` + JSON.stringify(s));
          }
          await page.keyboard.press('ArrowRight');
          await waitRaf(page);
          assert((await state()).focused === seen[1], 'ArrowRight must move to the next tab at ' + where);
        }
        // Mouse: activate the last layout, then move keyboard focus away. The active tab stays whole.
        await page.setViewportSize({ width: 1024, height: 680 });
        await waitRaf(page);
        await tabs.last().click();
        await page.waitForFunction(() => {
          const tabs = document.querySelectorAll('[data-testid="statusbar"] .space-tab');
          return tabs[tabs.length - 1]?.classList.contains('active');
        }, null, { timeout: 4000 });
        await tabs.first().focus();
        await page.keyboard.press('Tab');
        await page.getByTestId('statusbar').locator('.st-btn').first().focus();
        await waitRaf(page);
        let s = await state();
        assert(s.lastActive && s.active && s.model && !s.shifted, 'Last layout tab inactive or hidden after focus left the strip: ' + JSON.stringify(s));
        const strip = page.locator('[data-testid="statusbar"] .space-tabs');
        const box = await strip.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        const before = (await state()).scrollLeft;
        await page.mouse.wheel(0, -240);
        await waitRaf(page);
        s = await state();
        assert(s.scrollLeft < before && s.model && !s.shifted, 'Mouse wheel must scroll the tab strip: ' + JSON.stringify({ before, ...s }));
        await tabs.first().click();
        await page.waitForFunction(() => document.querySelector('[data-testid="statusbar"] .space-tab')?.classList.contains('active'), null, { timeout: 4000 });
        return 'Tab, Shift+Tab and the arrow keys show every layout tab whole from 1000 to 1920 px; Model and the active tab stay visible';
      });
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
