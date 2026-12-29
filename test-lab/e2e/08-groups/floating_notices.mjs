/**
 * Suite 08 · 8.G[floating_notices] — floating cards never cover a notice's buttons (toast-over-gembanner-01).
 *
 * The voluntary question "Did you get the result you wanted?" after a PDF export used to lie on top of the save
 * notice's "Download verified" and "Not yet" (seen twice in User Tests). Mouse-first real-user path:
 *  A. The question is up, then the drawing is saved as a plain browser download: the notice's buttons take a real
 *     mouse click and no floating card overlaps them.
 *  B. The question is due while the save notice waits for an answer: it waits, and comes after "Download verified".
 *  C. It never comes over an open dialog and never takes the focus from text being typed.
 * Synthetic drawings only; /api/feedback is intercepted and never reached.
 */

const FLOATING = '[data-testid="result-feedback-prompt"], .desktop-nudge-toast';

async function drawLine(ctx, page) {
  await ctx.startBlankViaRibbon(page);
  await ctx.submitCli(page, 'LINE');
  await ctx.submitCli(page, '0,0');
  await ctx.submitCli(page, '120,80');
  await page.keyboard.press('Escape');
}

async function exportPdfViaPlot(page, name = /Download (Vector|Tiled) PDF/) {
  await page.locator('[data-testid="ribbon-pdf"]').click();
  const card = page.locator('.modal-card').first();
  await card.waitFor({ timeout: 4000 });
  await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    card.getByRole('button', { name }).click(),
  ]);
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
}

/** The next PDF export is the one that asks (the 3rd), as for a user who has exported twice before. */
async function dueOnNextExport(page) {
  await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 2, nextAt: 0, off: false })));
}

/** A plain browser download (no system Save dialog): the notice asks whether the download finished. */
async function saveAsDownload(page) {
  await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.getByTestId('cli-input').press('Control+s'),
  ]);
  await page.getByTestId('file-notice-download-verified').waitFor({ state: 'visible', timeout: 6000 });
}

/** Rects of every floating card that overlaps a button of the notices above the command line. */
async function coveredButtons(page) {
  return page.evaluate((floatingSel) => {
    const cards = [...document.querySelectorAll(floatingSel)].filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed')
      .map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    const buttons = [...document.querySelectorAll('.cli-notices button, [data-testid="file-open-notice"] button')]
      .filter((b) => b.getBoundingClientRect().width > 0);
    const hits = [];
    for (const b of buttons) {
      const r = b.getBoundingClientRect();
      for (const c of cards) {
        if (r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top) hits.push(b.textContent?.trim());
      }
      // What the mouse would hit in the middle of the button.
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && !b.contains(top)) hits.push(`${b.textContent?.trim()} → ${top.closest('[data-testid]')?.getAttribute('data-testid') ?? top.className}`);
    }
    return [...new Set(hits)];
  }, FLOATING);
}

/** Synthetic template drawing: Layout1 on A3 with a viewport, an unused Layout2 (paper 0×0), and a sheet that only names its paper. */
const j = (a) => a.join('\r\n') + '\r\n';
const layout = (handle, name, tab, owner, plot) => [
  0, 'LAYOUT', 5, handle, 100, 'AcDbPlotSettings', 1, '', ...plot, 73, 0, 142, 1, 143, 1,
  100, 'AcDbLayout', 1, name, 70, 1, 71, tab, 10, 0, 20, 0, 11, 12, 21, 9, 330, owner,
];
const templateLayoutsDxf = j([
  0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
  0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 70, 4,
  0, 'BLOCK_RECORD', 5, '1F', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space',
  0, 'BLOCK_RECORD', 5, '1B', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space',
  0, 'BLOCK_RECORD', 5, '1C', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space0',
  0, 'BLOCK_RECORD', 5, '1D', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space1',
  0, 'ENDTAB', 0, 'ENDSEC',
  0, 'SECTION', 2, 'BLOCKS',
  0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
  0, 'LWPOLYLINE', 8, '0', 67, 1, 90, 4, 70, 1, 10, 10, 20, 10, 10, 410, 20, 10, 10, 410, 20, 287, 10, 10, 20, 287,
  0, 'VIEWPORT', 8, '0', 67, 1, 10, 210, 20, 148, 40, 380, 41, 257, 68, 1, 69, 2, 12, 50, 22, 25, 45, 100, 90, 0,
  0, 'ENDBLK',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES', 0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 100, 21, 0, 0, 'CIRCLE', 8, '0', 10, 50, 20, 25, 40, 10, 0, 'ENDSEC',
  0, 'SECTION', 2, 'OBJECTS',
  ...layout('A1', 'Layout1', 1, '1B', [4, 'ISO_A3_(420.00_x_297.00_MM)', 44, 420, 45, 297, 72, 1]),
  ...layout('A2', 'Layout2', 2, '1C', [44, 0, 45, 0, 72, 0]),
  ...layout('A3', 'Plan A3', 3, '1D', [4, 'ISO_A3_(420.00_x_297.00_MM)', 44, 0, 45, 0, 72, 1]),
  0, 'ENDSEC', 0, 'EOF',
]);

const prompt = (page) => page.getByTestId('result-feedback-prompt');
const appears = (loc, timeout = 6000) => loc.waitFor({ state: 'visible', timeout }).then(() => true, () => false);

export default {
  id: 'floating_notices',
  title: 'Floating cards (PDF question, desktop suggestion) never cover the save notice or a dialog and never take focus',
  commands: ['PLOT', 'SAVE', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep } = ctx;
    const sizes = [{ width: 1280, height: 720 }, { width: 1024, height: 680 }, { width: 1920, height: 1080 }];

    for (const viewport of sizes) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      await page.route('**/api/feedback**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
      const size = `${viewport.width}×${viewport.height}`;
      try {
        await drawLine(ctx, page);

        await recordStep('Floating notices', `${size}: PDF question up > Ctrl+S (download) > click Download verified`,
          'Question first, then the save notice', async () => {
            await dueOnNextExport(page);
            await exportPdfViaPlot(page);
            assert(await appears(prompt(page)), 'The question should appear after the 3rd PDF export');
            await saveAsDownload(page);
            await page.waitForTimeout(400);
            const covered = await coveredButtons(page);
            // besked-sluger-01 together with the shared place: every button of both cards takes the mouse, and
            // the cards pass a click beside their buttons through to the drawing.
            const reach = await page.evaluate(() => {
              const q = document.querySelector('[data-testid="result-feedback-prompt"]');
              const n = document.querySelector('[data-testid="file-notice"]');
              const missed = [];
              for (const b of [...(q?.querySelectorAll('button') ?? []), ...(n?.querySelectorAll('button') ?? [])]) {
                const r = b.getBoundingClientRect();
                if (!r.width) continue;
                const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                if (!top || !b.contains(top)) missed.push(b.textContent?.trim());
              }
              const title = q?.querySelector('.result-feedback-toast__title, strong, h2, h3, p');
              const t = (title ?? q)?.getBoundingClientRect();
              return { missed, cardPe: q ? getComputedStyle(q.closest('.result-feedback-toast') ?? q).pointerEvents : null,
                noticePe: n ? getComputedStyle(n).pointerEvents : null, beside: t ? { x: t.left + 6, y: t.top + t.height / 2 } : null };
            });
            assert(reach.missed.length === 0, `Buttons the mouse cannot reach: ${reach.missed.join(' | ')}`);
            assert(reach.cardPe === 'none' && reach.noticePe === 'none', `The cards must pass clicks beside their buttons: ${JSON.stringify(reach)}`);
            const before = (await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities)).length;
            await ctx.submitCli(page, 'LINE');
            await page.mouse.click(reach.beside.x, reach.beside.y);
            await page.mouse.click(Math.round(viewport.width * 0.3), Math.round(viewport.height * 0.4));
            await page.keyboard.press('Escape');
            const after = (await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities)).length;
            assert(after === before + 1, `A click on the question beside its buttons did not reach the drawing (${before} → ${after} objects)`);
            assert(await prompt(page).isVisible(), 'The question should stay up after a click beside it');
            // A real mouse click on the button (Playwright refuses when another element would get the click).
            const clicked = await page.getByTestId('file-notice-download-verified').click({ timeout: 3000 })
              .then(() => null, (e) => String(e.message).split('\n').find((l) => /intercepts pointer events/.test(l)) ?? String(e.message).slice(0, 160));
            assert(clicked === null, `A mouse click on Download verified does not reach it: ${clicked}`);
            assert(covered.length === 0, `A floating card covers the save notice's buttons: ${covered.join(' | ')}`);
            await page.getByTestId('file-notice-download-verified').waitFor({ state: 'detached', timeout: 3000 });
            assert(await prompt(page).isVisible(), 'The question stays available after the notice was answered');
            await prompt(page).getByTestId('result-feedback-close').click();
            return 'Download verified took the mouse click; no card over the notice';
          });

        await recordStep('Floating notices', `${size}: Ctrl+S (download) > 3rd PDF export while the notice waits`,
          'Queued after the save notice', async () => {
            await ctx.submitCli(page, 'LINE');
            await ctx.submitCli(page, '0,10');
            await ctx.submitCli(page, '50,10');
            await page.keyboard.press('Escape');
            await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 2, nextAt: 0, off: false })));
            await saveAsDownload(page);
            await exportPdfViaPlot(page);
            // The question is due, but the notice still waits for the user's answer.
            await page.waitForTimeout(3500);
            assert((await prompt(page).count()) === 0, 'The question must wait while the save notice waits for an answer');
            assert((await coveredButtons(page)).length === 0, 'Nothing covers the notice');
            await page.getByTestId('file-notice-download-verified').click({ timeout: 3000 });
            assert(await appears(prompt(page)), 'The question comes once the notice was answered');
            const covered = await coveredButtons(page);
            assert(covered.length === 0, `Covered after the answer: ${covered.join(' | ')}`);
            const focus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
            assert(focus !== 'result-feedback-close' && !(await prompt(page).evaluate((el) => el.contains(document.activeElement))),
              `The question must not take focus (focus: ${focus})`);
            await prompt(page).getByTestId('result-feedback-close').click();
            return 'Waited for Download verified, then shown without focus';
          });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------ The desktop suggestion waits too; dialogs; typing
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      await page.route('**/api/feedback**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
      try {
        await drawLine(ctx, page);
        const nudge = page.getByTestId('desktop-app-nudge');
        await recordStep('Floating notices', 'Ctrl+S (download) > desktop suggestion due > Download verified > Ctrl+S again',
          'One shared place, queued', async () => {
            await saveAsDownload(page);
            // As after a save in the browser edition (the suggestion never comes on its own in test builds).
            await page.evaluate(() => window.__DESK2D_TEST__.requestDesktopNudge());
            await page.waitForTimeout(800);
            assert((await nudge.count()) === 0, 'The desktop suggestion must wait while the save notice waits for an answer');
            await page.getByTestId('file-notice-download-verified').click({ timeout: 3000 });
            await nudge.waitFor({ state: 'visible', timeout: 3000 });
            // A new save notice while the suggestion is up: the suggestion moves above it.
            await ctx.submitCli(page, 'LINE');
            await ctx.submitCli(page, '0,20');
            await ctx.submitCli(page, '40,20');
            await page.keyboard.press('Escape');
            await saveAsDownload(page);
            await page.waitForTimeout(400);
            const covered = await coveredButtons(page);
            assert(covered.length === 0, `The suggestion covers the notice: ${covered.join(' | ')}`);
            await page.getByTestId('file-notice-download-verified').click({ timeout: 3000 });
            await nudge.getByRole('button').first().click();
            await nudge.waitFor({ state: 'detached', timeout: 3000 });
            return 'Suggestion queued behind the notice, then moved above the next one';
          });

        await recordStep('Floating notices', 'PDF question up > open Plot / PDF > Esc', 'Never over an open dialog', async () => {
          await dueOnNextExport(page);
          await exportPdfViaPlot(page);
          assert(await appears(prompt(page)), 'The question should appear');
          await page.locator('[data-testid="ribbon-pdf"]').click();
          await page.locator('.modal-card').first().waitFor({ timeout: 4000 });
          await page.waitForTimeout(300);
          const state = await page.getByTestId('floating-card-slot').getAttribute('data-state');
          assert(state === 'dialog' && !(await prompt(page).isVisible()), `The question must not show over the dialog (slot ${state})`);
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => document.querySelector('[data-testid="floating-card-slot"]')?.getAttribute('data-state') === 'shown', null, { timeout: 3000 });
          await prompt(page).getByTestId('result-feedback-close').click();
          return 'Hidden while the dialog was open, back after Esc';
        });

        await recordStep('Floating notices', 'Typing CIRCLE in the command line while the question appears', 'Never takes focus', async () => {
          await dueOnNextExport(page);
          await exportPdfViaPlot(page);
          const input = page.getByTestId('cli-input');
          await input.click();
          await input.pressSequentially('CIRC', { delay: 30 });
          assert(await appears(prompt(page)), 'The question should appear');
          await input.pressSequentially('LE', { delay: 30 });
          const value = await input.inputValue();
          const focus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          assert(value === 'CIRCLE' && focus === 'cli-input', `Typing lost: "${value}", focus ${focus}`);
          await input.fill('');
          await prompt(page).getByTestId('result-feedback-close').click();
          return 'Text and focus kept';
        });

        // proeve-work-not-lost-01: a PDF with other settings than the sheet says so in the notice line, with
        // "Update Layout Sheet". While the save notice waits for "Download verified", that notice waits behind it
        // (the same line as the floating cards) instead of replacing it and losing the question. Last in this page:
        // the ticked title block is remembered for the next PDF.
        await recordStep('Floating notices', 'Ctrl+S (download) > Plot / PDF > tick Title block > Download while the notice waits',
          'The sheet notice comes after the save notice', async () => {
            await ctx.submitCli(page, 'LINE');
            await ctx.submitCli(page, '0,30');
            await ctx.submitCli(page, '60,30');
            await page.keyboard.press('Escape');
            await saveAsDownload(page);
            await page.locator('[data-testid="ribbon-pdf"]').click();
            const card = page.locator('.modal-card').first();
            await card.waitFor({ timeout: 4000 });
            await page.getByTestId('plot-title-block').click();
            await Promise.all([
              page.waitForEvent('download', { timeout: 8000 }),
              card.getByRole('button', { name: /Download (Vector|Tiled) PDF/ }).click(),
            ]);
            await page.waitForTimeout(1500);
            const notice = (await page.getByTestId('file-notice').innerText().catch(() => '')).replace(/\s+/g, ' ');
            assert(await page.getByTestId('file-notice-download-verified').isVisible(),
              `The save notice must keep its question while the PDF notice waits; the notice line says "${notice}"`);
            await page.getByTestId('file-notice-download-verified').click({ timeout: 3000 });
            const update = page.getByTestId('file-notice-update-layout');
            assert(await appears(update, 4000), 'The PDF notice with Update Layout Sheet should come after Download verified');
            const tabMark = await page.locator('.cad-doc-tabs-scroll .doc-tab.active').innerText();
            assert(!/\*/.test(tabMark), `Download verified should take the * off the tab: "${tabMark}"`);
            await update.click({ timeout: 3000 });
            await prompt(page).getByTestId('result-feedback-close').click({ timeout: 4000 }).catch(() => {});
            return 'Save question kept; the sheet notice came after Download verified and its button worked';
          });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------ The question and the result line's "Move to current layer"
    // (maal-paa-valgt-lag-01) never cover each other: a dimension placed on the layer chosen in Dim Styles says so in the
    // result line at the bottom of the canvas, with a button, while the question may be up at the bottom right.
    // German and Turkish make the result line longer, so at 1024 × 680 it may reach the question's column.
    const pdfButton = { en: /Download (Vector|Tiled) PDF/, de: /PDF herunterladen/, tr: /PDF indir/ };
    const cases = [...sizes.map((viewport) => ({ viewport, lang: 'en' })), { viewport: sizes[1], lang: 'de' }, { viewport: sizes[1], lang: 'tr' }];
    for (const { viewport, lang } of cases) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      await page.route('**/api/feedback**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
      const size = `${viewport.width}×${viewport.height} ${lang}`;
      try {
        if (lang !== 'en') {
          await page.evaluate((l) => localStorage.setItem('desk2d_ui_language_v1', l), lang);
          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
        }
        await ctx.startBlankViaRibbon(page);
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const layer = (name) => ({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
        fixture.document.settings.units = 'mm';
        fixture.document.settings.dimLayer = 'MAAL2';
        fixture.document.layers = [...fixture.document.layers.filter((l) => !['GEO', 'MAAL2', 'MAAL10'].includes(l.name)), layer('GEO'), layer('MAAL2'), layer('MAAL10')];
        fixture.document.currentLayer = 'MAAL10';
        fixture.document.entities = [{ id: 'plate', type: 'polyline', layer: 'GEO', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true,
          vertices: [{ x: 0, y: 0 }, { x: 137, y: 0 }, { x: 137, y: 60 }, { x: 0, y: 60 }] }];
        // The note is said once per tab and pair of layers, so each order opens the drawing in its own tab.
        const openFixture = async (name) => {
          fixture.document.name = name;
          await page.getByTestId('file-open-input').setInputFiles({ name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
        };
        await openFixture('Dimension layers');
        const moveBtn = page.getByTestId('outcome-dim-layer-move-btn');
        const dimension = async (y) => {
          await ctx.submitCli(page, 'DIMLINEAR');
          await ctx.submitCli(page, `0,${y}`);
          await ctx.submitCli(page, `137,${y}`);
          await ctx.submitCli(page, `68,${y - 8}`);
          await page.keyboard.press('Escape');
        };
        /** Overlap of the question with the result line, and what the mouse hits in the middle of each one's buttons. */
        const clash = () => page.evaluate(() => {
          const q = document.querySelector('[data-testid="result-feedback-prompt"]');
          const bar = document.querySelector('[data-testid="command-outcome-bar"]');
          const hits = [];
          if (q && bar && q.getBoundingClientRect().width > 0) {
            const a = q.getBoundingClientRect();
            const b = bar.getBoundingClientRect();
            if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) hits.push('the question overlaps the result line');
          }
          for (const btn of [...(q?.querySelectorAll('button') ?? []), ...(bar?.querySelectorAll('button') ?? [])]) {
            const r = btn.getBoundingClientRect();
            if (!r.width) continue;
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (top && !btn.contains(top)) hits.push(`${btn.textContent?.trim()} → ${top.closest('[data-testid]')?.getAttribute('data-testid') ?? top.className}`);
          }
          return hits;
        });
        /** The question's bottom edge and the result line's top edge, with whether they share columns. */
        const edges = () => page.evaluate(() => {
          const a = document.querySelector('[data-testid="result-feedback-prompt"]')?.getBoundingClientRect();
          const b = document.querySelector('[data-testid="command-outcome-bar"]')?.getBoundingClientRect();
          return a && b ? `question bottom ${Math.round(a.bottom)}, result line top ${Math.round(b.top)}${a.left < b.right && a.right > b.left ? ' (same columns)' : ' (side by side)'}` : '';
        });
        const onLayer = async () => (await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities))
          .filter((e) => e.type === 'dimension').map((e) => e.layer);

        await recordStep('Floating notices', `${size}: PDF question up > DIMLINEAR on the chosen layer > click Move to current layer`,
          'Question and result line apart', async () => {
            await dueOnNextExport(page);
            await exportPdfViaPlot(page, pdfButton[lang]);
            assert(await appears(prompt(page)), 'The question should appear after the 3rd PDF export');
            await dimension(0);
            await moveBtn.waitFor({ state: 'visible', timeout: 4000 });
            await page.waitForTimeout(400);
            const hits = await clash();
            const geometry = await edges();
            assert(hits.length === 0, `The question and the result line cover each other: ${hits.join(' | ')}`);
            assert(await prompt(page).isVisible(), 'The question should stay up above the result line');
            const clicked = await moveBtn.click({ timeout: 3000 })
              .then(() => null, (e) => String(e.message).split('\n').find((l) => /intercepts pointer events/.test(l)) ?? String(e.message).slice(0, 160));
            assert(clicked === null, `A mouse click on Move to current layer does not reach it: ${clicked}`);
            const layers = await onLayer();
            assert(layers.join() === 'MAAL10', `After Move to current layer: ${layers.join()}`);
            await prompt(page).getByTestId('result-feedback-close').click();
            return `Question above the result line (${geometry}); Move to current layer took the mouse click`;
          });

        await recordStep('Floating notices', `${size}: Ctrl+S (download) > 3rd PDF export > DIMLINEAR on the chosen layer > Download verified`,
          'The question comes while the result line is up', async () => {
            await openFixture('Dimension layers B');
            await saveAsDownload(page);
            await dueOnNextExport(page);
            await exportPdfViaPlot(page, pdfButton[lang]);
            await dimension(-30);
            await moveBtn.waitFor({ state: 'visible', timeout: 4000 });
            assert(!(await prompt(page).isVisible()), 'The question must wait while the save notice waits');
            await page.getByTestId('file-notice-download-verified').click({ timeout: 3000 });
            assert(await appears(prompt(page)), 'The question should come after Download verified');
            assert(await moveBtn.isVisible(), 'The result line with Move to current layer should still be up');
            await page.waitForTimeout(400);
            const hits = await clash();
            const geometry = await edges();
            assert(hits.length === 0, `The question and the result line cover each other: ${hits.join(' | ')}`);
            const clicked = await moveBtn.click({ timeout: 3000 })
              .then(() => null, (e) => String(e.message).split('\n').find((l) => /intercepts pointer events/.test(l)) ?? String(e.message).slice(0, 160));
            assert(clicked === null, `A mouse click on Move to current layer does not reach it: ${clicked}`);
            const layers = await onLayer();
            assert(layers.join() === 'MAAL10', `After Move to current layer: ${layers.join()}`);
            await prompt(page).getByTestId('result-feedback-close').click({ timeout: 3000 });
            return `Question came above the result line that was already up (${geometry}); both took the mouse click`;
          });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------ S4 and S2: open and save notices say what happened
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      try {
        await recordStep('Sheet paper', 'Open a DXF whose Layout2 has paper 0×0 (mouse: Open)', 'Said in the notice', async () => {
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles({ name: 'template-layouts.dxf', mimeType: 'application/dxf', buffer: Buffer.from(templateLayoutsDxf) });
          const notice = page.getByTestId('file-notice');
          await notice.waitFor({ timeout: 10000 });
          const text = (await notice.innerText()).replace(/\s+/g, ' ');
          assert(text.includes('template-layouts.dxf gives no paper size for the sheet “Layout2”, so Desk2D shows it on A4.'), `Notice: ${text}`);
          const sheets = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.layouts.map((l) => `${l.name}:${l.paperSize}`));
          assert(sheets.join(',') === 'Layout1:A3,Layout2:A4,Plan A3:A3', `Sheets: ${sheets.join(',')}`);
          return text.slice(0, 120);
        });

        const project = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const downloads = [];
        page.on('download', (file) => downloads.push(file));
        const links = await page.evaluateHandle(() => {
          const clicks = [];
          document.addEventListener('click', (event) => {
            const link = event.target.closest?.('a[download]');
            if (link) clicks.push({ name: link.getAttribute('download'), url: link.href });
          }, true);
          return clicks;
        });
        const checkExport = async (file, name, count) => {
          const clicks = await links.jsonValue();
          const link = clicks[count - 1];
          assert(clicks.length === count && link.name === name && file.suggestedFilename() === name &&
            link.url === file.url() && link.url.startsWith(`blob:${new URL(page.url()).origin}/`),
            `Expected DWG link and download "${name}", got "${link?.name}" and "${file.suggestedFilename()}"`);
          const expected = `Exported "${name}" (DWG R2000 (AC1015)).`;
          const receipt = page.getByTestId('command-outcome-bar').locator('.command-outcome-summary');
          await receipt.waitFor({ state: 'visible', timeout: 8000 });
          assert(await receipt.innerText() === expected, `Expected receipt: ${expected}`);
          await page.locator('.cli-log-line').last().waitFor({ state: 'visible', timeout: 8000 });
          assert(await page.locator('.cli-log-line').last().innerText() === expected, `Expected history: ${expected}`);
        };
        const dwg = page.getByTestId('ribbon-dwg');
        const dialog = page.getByTestId('confirm-dialog');
        const notice = page.getByTestId('file-notice');
        const open = async (name, ext, buffer) => {
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles({ name: name + ext, mimeType: 'application/octet-stream', buffer });
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name, { timeout: 10000 });
          return ctx.getActiveDoc(page);
        };
        // Check the actual download in a new tab. Neither a suggested filename nor a viewport count proves preservation.
        const reopen = async (file, name) => {
          const chunks = [];
          for await (const chunk of await file.createReadStream()) chunks.push(chunk);
          const bytes = Buffer.concat(chunks);
          assert(bytes.subarray(0, 6).toString() === 'AC1015', 'Expected a binary R2000 DWG');
          const doc = await open(name, '.dwg', bytes);
          const [line, circle] = doc.entities;
          assert(doc.entities.length === 2 && line.type === 'line' && line.p1.x === 0 && line.p1.y === 0 &&
            line.p2.x === 100 && line.p2.y === 0 && circle.type === 'circle' &&
            circle.center.x === 50 && circle.center.y === 25 && circle.radius === 10, 'DWG model geometry changed');
          const sheets = doc.layouts.map((l) => [l.name, l.paperSize, l.orientation, l.viewports?.length ?? 0]);
          assert(JSON.stringify(sheets) === JSON.stringify([['Layout1', 'A3', 'landscape', 1], ['Layout2', 'A4', 'landscape', 0],
            ['Plan A3', 'A3', 'landscape', 0]]), `Reopened sheets: ${JSON.stringify(sheets)}`);
          const view = doc.layouts[0].viewports[0];
          assert(view.x === 20 && view.y === 19.5 && view.width === 380 && view.height === 257 &&
            view.camera.x === 50 && view.camera.y === 25 && view.camera.zoom === 1 && view.scale === 0.3891 &&
            view.locked === false, `Reopened viewport: ${JSON.stringify(view)}`);
          return view;
        };

        await recordStep('Sheet viewports', 'Ribbon DWG > open the downloaded DWG', 'Native viewport without a loss question', async () => {
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
          const [file] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), dwg.click()]);
          await checkExport(file, 'template-layouts_export.dwg', 1);
          assert(!(await dialog.isVisible()) && !(await notice.isVisible()), 'A preserved viewport must not raise a loss question or warning');
          await reopen(file, 'Reopened sheet');
          assert(downloads.length === 1, 'Expected one DWG copy');
          return 'Line, circle, three sheets and native viewport preserved';
        });

        await recordStep('Sheet viewports', 'Ribbon DWG > Cancel > DWG > Save as DWG', 'Oversized viewport settings need consent', async () => {
          // Exceed the per-object XDATA limit, including a real colour override on the model layer.
          project.document.name = 'Detail';
          const overrides = Object.fromEntries(['0', ...Array.from({ length: 900 }, (_, i) => 'Detail-' + i)]
            .map((name) => [name, { color: '#ff0000' }]));
          project.document.layouts[0].viewports[0].layerOverrides = overrides;
          const source = await open('Detail', '.f2d', Buffer.from(JSON.stringify(project)));
          const settings = source.layouts[0].viewports[0].layerOverrides;
          assert(settings?.['0']?.color === '#ff0000' && Object.keys(settings).length === 901, 'Missing source overrides');
          const save = dialog.getByRole('button', { name: 'Save as DWG', exact: true });
          const ask = async () => {
            await dwg.click();
            await save.waitFor({ state: 'visible', timeout: 6000 });
            const message = await dialog.innerText();
            assert(/Some Desk2D settings were too large to save for 1 viewports?\./.test(message), `Question: ${message}`);
            const primary = dialog.getByTestId('confirm-dialog-confirm');
            assert(await primary.isVisible() && (await primary.innerText()).includes('Also save a .f2d') &&
              await primary.evaluate((el) => el === document.activeElement), 'The recommended .f2d choice must be visible and focused');
            assert(downloads.length === 1 && (await links.jsonValue()).length === 1, 'No additional download before consent');
          };
          await ask();
          await dialog.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 3000 });
          await dialog.waitFor({ state: 'hidden', timeout: 6000 });
          await ask();
          const [file] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), save.click({ timeout: 3000 })]);
          await notice.waitFor({ state: 'visible', timeout: 8000 });
          const text = (await notice.innerText()).replace(/\s+/g, ' ');
          await checkExport(file, 'Detail.dwg', 2);
          assert(text.includes('Content was changed or omitted.') && text.includes('Also save as .f2d to retain Desk2D data.'),
            `Missing visible loss warning: ${text}`);
          assert(!/kept only for Desk2D|without it|left out/.test(text), `The viewport itself survives: ${text}`);
          assert((await coveredButtons(page)).length === 0, 'Save notice buttons must be reachable');
          const view = await reopen(file, 'Reopened detail');
          assert(Object.keys(view.layerOverrides ?? {}).length === 0 && downloads.length === 2, 'Only the requested DWG should download, without the oversized overrides');
          return text;
        });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
    return 'Floating cards never cover the save notice at 1024, 1280 and 1920, wait for it and for dialogs, keep focus; S2 and S4 said';
  },
};
