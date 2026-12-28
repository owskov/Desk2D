// baand-donut-break-01: DONUT/XLINE/RAY on Home > Draw · More curves (not Insert), BREAK on Home > Modify near TRIM,
// non-confusable BREAK/DIVIDE labels across languages with zero widening or clipping at 1280 px, and diameter-first
// DONUT with remembered defaults, live ghost preview with OSNAP, continuous stamping until Enter/Esc, and script compat.
export default {
  id: 'baand_donut_break',
  title: 'DONUT/XLINE/RAY under Home › Draw · More curves, BREAK next to TRIM, 1280 px ribbon fit (DE/PL/FR/DA) & diameter-first DONUT',
  commands: ['DONUT', 'RAY', 'XLINE', 'BREAK', 'DIVIDE'],
  async run(ctx) {
    const { assert, clickRibbonTab, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const openDrawMore = async () => {
      await clickRibbonTab(page, 'Home');
      await page.getByTestId('ribbon-draw-more').click();
      await page.getByTestId('ribbon-draw-more-panel').waitFor({ state: 'visible', timeout: 3000 });
      await waitRaf(page);
    };
    const setLang = async (lang) => {
      await submitCli(page, `LANGUAGE ${lang}`);
      await page.waitForFunction((want) => document.querySelector('.ribbon-row')?.getAttribute('lang') === want, lang, { timeout: 4000 });
      await waitRaf(page);
    };
    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep(
        'Ribbon homes: DONUT/XLINE/RAY exclusively under Home › Draw · More curves; BREAK on Home › Modify near TRIM',
        'Check Home › Draw · More curves, Home › Modify, and Insert',
        'Single Ribbon home per command',
        async () => {
          await clickRibbonTab(page, 'Insert');
          for (const cmd of ['DONUT', 'XLINE', 'RAY']) {
            assert((await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).count()) === 0, `${cmd} must no longer appear on Insert`);
          }
          await openDrawMore();
          for (const cmd of ['DONUT', 'XLINE', 'RAY']) {
            assert((await page.locator(`[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="${cmd}"]`).count()) === 1, `${cmd} missing in Home › Draw · More curves`);
          }
          await page.keyboard.press('Escape');
          await waitRaf(page);
          const brBox = await page.locator('.cad-ribbon-strip [data-ribbon-cmd="BREAK"]').first().boundingBox();
          const trBox = await page.locator('.cad-ribbon-strip [data-ribbon-cmd="TRIM"]').first().boundingBox();
          assert(brBox && trBox, 'BREAK and TRIM must both be visible on Home › Modify');
          assert(Math.abs(brBox.y - trBox.y) < 30 && Math.abs(trBox.x - (brBox.x + brBox.width)) < 30, `BREAK should sit close to TRIM: br=${JSON.stringify(brBox)} tr=${JSON.stringify(trBox)}`);
          return 'DONUT/XLINE/RAY in Draw · More curves (0 on Insert); BREAK next to TRIM on Home › Modify';
        },
      );

      await recordStep(
        '1280 px Home & Insert ribbon fit and non-confusable BREAK/DIVIDE labels in EN, DA, DE, PL, FR',
        'Switch UI language at 1280×800 and check overflow, clipping and BREAK/DIVIDE labels',
        'Zero overflow, zero clipping, distinct labels',
        async () => {
          const expected = {
            en: ['Break', 'Divide'],
            da: ['Bryd', 'Inddel'],
            de: ['Brechen', 'Teilpunkte'],
            es: ['Partir', 'Graduar'],
            fr: ['Coupure', 'Graduer'],
            it: ['Spezza', 'Gradua'],
            nl: ['Breken', 'Deelpunt'],
            no: ['Bryt', 'Inndel'],
            pl: ['Przerwij', 'Podziałka'],
            pt: ['Quebrar', 'Graduar'],
            sv: ['Bryt', 'Indela'],
            tr: ['Kopar', 'Eşit böl'],
            zh: ['打断', '等分点'],
          };
          for (const [lang, [wantBr, wantDiv]] of Object.entries(expected)) {
            await setLang(lang);
            await page.locator('[data-ribbon-tab="home"]').click();
            await waitRaf(page);
            const audit = await page.evaluate(() => {
              const strip = document.querySelector('.cad-ribbon-strip');
              const br = strip?.querySelector('[data-ribbon-cmd="BREAK"]')?.textContent?.trim() ?? '';
              const div = strip?.querySelector('[data-ribbon-cmd="DIVIDE"]')?.textContent?.trim() ?? '';
              const box = strip.getBoundingClientRect();
              const clipped = [...strip.querySelectorAll('button')].filter((b) => {
                const r = b.getBoundingClientRect();
                return r.width > 0 && (b.scrollWidth > b.clientWidth + 1 || r.right > box.right + 1 || r.left < box.left - 1);
              }).map((b) => `${b.dataset.ribbonCmd || b.dataset.testid}:${b.textContent?.trim()}`);
              const arrows = document.querySelectorAll('.home-scroll').length;
              return { br, div, scrollW: strip.scrollWidth, clientW: strip.clientWidth, clipped, arrows };
            });
            assert(audit.br === wantBr && audit.div === wantDiv, `${lang}: expected BREAK="${wantBr}" DIVIDE="${wantDiv}", got ${JSON.stringify(audit)}`);
            assert(audit.clipped.length === 0, `${lang}: clipped Home ribbon buttons at 1280px: ${audit.clipped.join(', ')}`);
            assert(audit.arrows === 0 && audit.scrollW <= audit.clientW + 2, `${lang}: Home ribbon overflowed at 1280px: ${JSON.stringify(audit)}`);
          }
          await setLang('en');
          return 'All 13 languages: zero clipping, zero overflow at 1280 px, unambiguous BREAK/DIVIDE labels';
        },
      );

      await recordStep(
        'DONUT diameter-first flow: inside -> outside -> live ghost preview with OSNAP -> stamp -> Enter -> remember defaults',
        'Home › Draw · More curves › Donut -> 12 -> 24 -> hover & click endpoint + point -> Enter -> repeat Enter, Enter -> click -> Esc',
        'Rings created with Ø12/Ø24, live ghost visible, defaults remembered, Undo removes each ring',
        async () => {
          await ctx.startBlankViaRibbon(page);
          await submitCli(page, 'LINE');
          await submitCli(page, '0,0');
          await submitCli(page, '100,0');
          await submitCli(page, '');
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'W');
          await submitCli(page, '-40,-40');
          await submitCli(page, '160,80');
          await waitRaf(page);

          await openDrawMore();
          await page.locator('[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="DONUT"]').click();
          await waitRaf(page);
          let st = await summary();
          assert(st.activeCommand?.name === 'DONUT' && st.activeCommand?.mode === 'IN', `DONUT must start asking inside diameter, got ${JSON.stringify(st.activeCommand)}`);

          await submitCli(page, '12');
          st = await summary();
          assert(st.activeCommand?.mode === 'OUT', `Expected OUT step, got ${JSON.stringify(st.activeCommand)}`);
          await submitCli(page, '24');
          st = await summary();
          assert(!st.activeCommand?.mode, `Expected placement step, got ${JSON.stringify(st.activeCommand)}`);

          // Snap to endpoint (100,0) with mouse hover and verify ghost preview pixels appear on canvas!
          const canvas = page.locator('canvas').first();
          const cBox = await canvas.boundingBox();
          const toPage = async (wx, wy) => {
            const p = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.worldToScreen(x, y), [wx, wy]);
            return { x: cBox.x + p.x, y: cBox.y + p.y };
          };
          const pt100 = await toPage(100, 0);
          const pt40 = await toPage(40, 30);
          const beforeHover = await canvas.screenshot();
          await page.mouse.move(pt40.x, pt40.y);
          await waitRaf(page);
          const duringHover = await canvas.screenshot();
          assert(Buffer.compare(beforeHover, duringHover) !== 0, 'DONUT live ghost preview did not draw at cursor');

          // Click slightly off (100,0) by 3 px so OSNAP genuinely pulls the center onto (100,0)
          await page.mouse.move(pt100.x + 3, pt100.y - 3);
          await waitRaf(page);
          await page.mouse.click(pt100.x + 3, pt100.y - 3);
          await waitRaf(page);
          await page.mouse.click(pt40.x, pt40.y);
          await waitRaf(page);
          await submitCli(page, '');
          st = await summary();
          assert(st.activeCommand === null, 'Enter must finish DONUT placement');

          let donuts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'donut');
          assert(donuts.length === 2, `Expected 2 donuts, got ${donuts.length}`);
          assert(Math.hypot(donuts[0].center.x - 100, donuts[0].center.y) < 1e-3, `First donut did not OSNAP to (100,0): ${JSON.stringify(donuts[0].center)}`);
          assert(Math.abs(donuts[0].innerRadius - 6) < 1e-6 && Math.abs(donuts[0].outerRadius - 12) < 1e-6, `Expected Ø12/Ø24, got ${JSON.stringify(donuts[0])}`);

          // Repeat DONUT: remembered <12> / <24> accepted with two Enters, stamp third ring, end with Esc
          await openDrawMore();
          await page.locator('[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="DONUT"]').click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.prompt?.includes('<12>'), 'DONUT did not remember inside diameter 12');
          await submitCli(page, '');
          assert((await summary()).activeCommand?.prompt?.includes('<24>'), 'DONUT did not remember outside diameter 24');
          await submitCli(page, '');
          await submitCli(page, '20,30');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await summary()).activeCommand === null, 'Esc must end DONUT placement');
          donuts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'donut');
          assert(donuts.length === 3 && Math.abs(donuts[2].innerRadius - 6) < 1e-6 && Math.abs(donuts[2].outerRadius - 12) < 1e-6, `Third remembered donut wrong: ${JSON.stringify(donuts[2])}`);

          // Undo removes the last ring
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'donut').length === 2, 'Ctrl+Z must undo the last donut');
          return 'Ø12/Ø24 ghost preview, OSNAP to (100,0), Enter & Esc end, defaults remembered, Undo verified';
        },
      );

      await recordStep(
        'BREAK from Home › Modify breaks a line; DIVIDE places points without cutting the line',
        'Home › Modify › Break on line 1; Home › Modify › Divide on line 2',
        'Line 1 broken into 2 segments; Line 2 intact with 3 division points',
        async () => {
          await ctx.startBlankViaRibbon(page);
          await submitCli(page, 'LINE');
          await submitCli(page, '0,0');
          await submitCli(page, '100,0');
          await submitCli(page, '');
          await submitCli(page, 'LINE');
          await submitCli(page, '0,40');
          await submitCli(page, '100,40');
          await submitCli(page, '');
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'W');
          await submitCli(page, '-20,-20');
          await submitCli(page, '120,60');
          await waitRaf(page);

          // BREAK via Ribbon
          await clickRibbonTab(page, 'Home');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="BREAK"]').first().click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.name === 'BREAK', 'BREAK button must start BREAK');
          const cBox2 = await page.locator('canvas').first().boundingBox();
          const toPage2 = async (wx, wy) => {
            const p = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.worldToScreen(x, y), [wx, wy]);
            return { x: cBox2.x + p.x, y: cBox2.y + p.y };
          };
          const b1 = await toPage2(35, 0);
          const b2 = await toPage2(65, 0);
          await page.mouse.click(b1.x, b1.y);
          await waitRaf(page);
          await page.mouse.click(b2.x, b2.y);
          await waitRaf(page);

          let doc = await getActiveDoc(page);
          const bottomLines = doc.entities.filter((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-3 && Math.abs(e.p2.y) < 1e-3);
          assert(bottomLines.length === 2, `BREAK must cut bottom line into 2 pieces, got ${bottomLines.length}`);

          // DIVIDE via Ribbon -> places points without cutting top line
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIVIDE"]').first().click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.name === 'DIVIDE', 'DIVIDE button must start DIVIDE');
          const dPt = await toPage2(50, 40);
          await page.mouse.click(dPt.x, dPt.y);
          await waitRaf(page);
          await submitCli(page, '4');
          await waitRaf(page);

          doc = await getActiveDoc(page);
          const topLines = doc.entities.filter((e) => e.type === 'line' && Math.abs(e.p1.y - 40) < 1e-3 && Math.abs(e.p2.y - 40) < 1e-3);
          const pts = doc.entities.filter((e) => e.type === 'point');
          assert(topLines.length === 1, `DIVIDE must NOT cut the line, got ${topLines.length} lines`);
          assert(pts.length === 3, `DIVIDE 4 on open line must place 3 points, got ${pts.length}`);
          return 'Home › Modify › Break cut line 1 into 2 pieces; Divide placed 3 points without cutting line 2';
        },
      );

      assert(
        !guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Unexpected browser errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3))}`,
      );
    } finally {
      await context.close();
    }
  },
};
