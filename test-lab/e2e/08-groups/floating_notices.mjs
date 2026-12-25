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

async function exportPdfViaPlot(page) {
  await page.locator('[data-testid="ribbon-pdf"]').click();
  const card = page.locator('.modal-card').first();
  await card.waitFor({ timeout: 4000 });
  await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    card.getByRole('button', { name: /Download (Vector|Tiled) PDF/ }).click(),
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

        await recordStep('Sheet viewports', 'Ribbon DWG > Save as DWG (sheet with a viewport)', 'Viewport note in the notice, not only in F2', async () => {
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
          await page.getByTestId('ribbon-dwg').click();
          const ask = page.getByRole('button', { name: 'Save as DWG', exact: true });
          await ask.waitFor({ timeout: 6000 });
          await Promise.all([page.waitForEvent('download', { timeout: 10000 }), ask.click()]);
          const notice = page.getByTestId('file-notice');
          await page.waitForFunction(() => /viewport on the sheets/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 8000 });
          const text = (await notice.innerText()).replace(/\s+/g, ' ');
          assert(text.includes('1 viewport on the sheets is kept only for Desk2D. Other CAD programs show the sheet without it.'), `Notice: ${text}`);
          assert(!text.includes('See the command history'), `The notice still sends the user to the history: ${text}`);
          return text.slice(0, 140);
        });
        assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
    return 'Floating cards never cover the save notice at 1024, 1280 and 1920, wait for it and for dialogs, keep focus; S2 and S4 said';
  },
};
