import { selectLanguage } from '../select-language.mjs';
/**
 * Suite 08 · 8.G[contextual_feedback] — "⚑ Feedback" inside tool dialogs (report D2D-20261211-C98E74).
 *
 * Mouse-first real-user path for every place the shared button appears: open tool → do some work →
 * click Feedback → the feedback dialog shows which tool it is about → Cancel / ✕ / Esc → back in the tool
 * with the work intact (✕ / Esc / backdrop ask "Discard your feedback?" once text is typed). Download ZIP only proves the tool name reaches the report title, summary and
 * diagnostics. Nothing is ever sent: every /api/feedback request is intercepted and must stay at zero.
 * All fixtures are synthetic and built in memory.
 */
import fs from 'node:fs';

function makeTwoSquaresDxf(offset = 0) {
  const line = (x1, y1, x2, y2) => `0\nLINE\n8\n0\n10\n${x1}\n20\n${y1}\n30\n0\n11\n${x2}\n21\n${y2}\n31\n0\n`;
  const square = (x, y, s) => line(x, y, x + s, y) + line(x + s, y, x + s, y + s) + line(x + s, y + s, x, y + s) + line(x, y + s, x, y);
  return `0\nSECTION\n2\nENTITIES\n${square(0, 0, 40)}${square(60 + offset, 0, 25)}0\nENDSEC\n0\nEOF\n`;
}

/** Read one STORED entry from a Desk2D ZIP (createZipArchive never compresses). */
function readZipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP: no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (name === wanted) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      return buf.slice(start, start + size).toString('utf8');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

export default {
  id: 'contextual_feedback',
  title: 'Contextual ⚑ Feedback in tool dialogs: context shown, work kept on Cancel/✕/Esc, tool name in report, never sent',
  commands: ['NEST', 'SPLITPARTS', 'AILASER', 'DWGCOMPARE', 'FEEDBACK'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    let feedbackRequests = 0;
    await page.route('**/api/feedback**', (route) => {
      feedbackRequests++;
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"blocked in test"}' });
    });

    const overlay = page.getByTestId('ctx-feedback-overlay');
    // The trigger can include a longer studio title than the dialog heading.
    const openFeedbackFrom = async (toolLabel, buttonName = `Feedback on ${toolLabel}`, expectedHeading = `Feedback on ${toolLabel}`) => {
      const btn = page.locator(`[data-testid="ctx-feedback-btn"][aria-label="${buttonName}"]`);
      assert((await btn.count()) === 1, `Missing Feedback button "${buttonName}"`);
      await btn.click();
      await overlay.waitFor({ timeout: 3000 });
      const heading = (await overlay.locator('#feedback-dialog-title').innerText()).trim();
      assert(heading === expectedHeading, `Dialog heading should be "${expectedHeading}", got "${heading}"`);
      const note = await overlay.getByTestId('feedback-context').innerText();
      assert(note.includes(toolLabel), `Context note should name ${toolLabel}: "${note}"`);
      assert(!note.includes('&apos;'), `Context note contains a literal HTML entity: "${note}"`);
      const onTop = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="ctx-feedback-overlay"] .modal-card');
        const r = card.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return card.contains(hit) && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
      });
      assert(onTop, `${toolLabel}: feedback dialog must be on top of the tool and fit the window`);
      for (const id of ['feedback-attach-file', 'feedback-paste-screenshot']) {
        const fits = await overlay.getByTestId(id).evaluate((button) => {
          const label = document.createRange();
          label.selectNodeContents(button);
          const text = label.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return text.height > 0 && text.top >= box.top + 2 && text.bottom <= box.bottom - 2 &&
            text.left >= box.left && text.right <= box.right;
        });
        assert(fits, `${toolLabel}: ${id} must fit its label inside the button`);
      }
      return btn;
    };

    try {
      // ------------------------------------------------------------------ Nesting Studio (Core)
      await recordStep('Feedback from Nesting Studio', 'Tools > 2D Nesting > ⚑ Feedback > Cancel', 'Mouse-first, work kept', async () => {
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 4000 });
        // User work: add a part file and change the sheet width.
        await page.locator('[data-testid="nest-file-input"]').setInputFiles({ name: 'Bracket.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeTwoSquaresDxf()) });
        await page.waitForFunction(() => /Bracket/i.test(document.querySelector('.modal-card')?.textContent || ''), null, { timeout: 6000 });
        const sheetW = page.getByTestId('nest-sheet-w');
        await sheetW.click({ clickCount: 3 });
        await sheetW.fill('777');
        await sheetW.press('Tab');

        await openFeedbackFrom('Nesting Studio');
        await overlay.getByTestId('feedback-description').fill('The part list should remember my sheet size.');
        await overlay.getByTestId('feedback-mode-feature').click();
        await overlay.getByRole('button', { name: 'Cancel', exact: true }).click();
        await overlay.waitFor({ state: 'detached', timeout: 3000 });

        assert((await page.locator('[data-testid="nest-apply-btn"]').count()) === 1, 'Nesting Studio closed after Cancel on feedback');
        assert((await sheetW.inputValue()) === '777', `Sheet width lost after feedback: ${await sheetW.inputValue()}`);
        assert(/Bracket/i.test(await page.locator('.modal-card').innerText()), 'Added part file lost after feedback');
        const focusBack = await page
          .waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'ctx-feedback-btn', null, { timeout: 2000 })
          .then(() => true, () => false);
        assert(focusBack, 'Focus should return to the Feedback button');

        // Reopen: the dialog starts fresh (no stale text) and Esc closes only the feedback dialog.
        await openFeedbackFrom('Nesting Studio');
        assert((await overlay.getByTestId('feedback-description').inputValue()) === '', 'Feedback text should start empty on reopen');
        await page.keyboard.press('Escape');
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        assert((await sheetW.inputValue()) === '777', 'Esc on feedback must leave Nesting Studio and its work intact');

        // Backdrop click: empty closes at once; typed text asks first with Keep editing focused; Nesting stays open.
        await openFeedbackFrom('Nesting Studio');
        await page.mouse.click(8, 360);
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        await openFeedbackFrom('Nesting Studio');
        await overlay.getByTestId('feedback-description').fill('Backdrop must not lose this.');
        await page.mouse.click(8, 360);
        await overlay.getByTestId('feedback-discard-confirm').waitFor({ timeout: 2000 });
        await waitRaf(page);
        assert((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'feedback-discard-keep',
          'Keep editing must keep focus after a backdrop click');
        await overlay.getByTestId('feedback-discard-keep').click();
        assert((await overlay.getByTestId('feedback-description').inputValue()) === 'Backdrop must not lose this.', 'Keep editing lost the text');
        await page.mouse.click(8, 360);
        await overlay.getByTestId('feedback-discard-yes').click();
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        assert((await sheetW.inputValue()) === '777', 'Backdrop dismiss must leave Nesting Studio and its work intact');
        await page.getByRole('button', { name: 'Close Nesting Studio' }).click();
        const discard = page.getByTestId('nest-discard-close-btn');
        if (await discard.count()) await discard.click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'Context shown; Cancel and Esc return to Nesting with sheet 777 + Bracket.dxf intact; focus back on the button';
      });

      // ------------------------------------------------------------------ Split Parts (Preview)
      await recordStep('Feedback from Split Parts', 'Output > Split Parts > ⚑ Feedback > ✕', 'Mouse-first, work kept', async () => {
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Split Parts$/i }).first().click();
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });
        const profile = page.getByTestId('split-profile-select');
        const options = await profile.locator('option').evaluateAll((els) => els.map((o) => o.value));
        assert(options.length >= 2, 'Split Parts needs at least two profiles for this check');
        await profile.selectOption(options[1]);

        await openFeedbackFrom('Split Parts');
        await overlay.getByTestId('feedback-description').fill('Labels on small parts overlap.');
        // ✕ with typed text asks first; "Keep editing" keeps the text, "Discard" closes.
        await overlay.getByRole('button', { name: 'Close', exact: true }).click();
        await overlay.getByTestId('feedback-discard-confirm').waitFor({ timeout: 2000 });
        await overlay.getByTestId('feedback-discard-keep').click();
        assert((await overlay.getByTestId('feedback-description').inputValue()) === 'Labels on small parts overlap.', 'Keep editing lost the text');
        await overlay.getByRole('button', { name: 'Close', exact: true }).click();
        await overlay.getByTestId('feedback-discard-yes').click();
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.locator('[data-testid="split-parts-dialog"]').count()) === 1, 'Split Parts closed after closing feedback');
        assert((await profile.inputValue()) === options[1], 'Split Parts profile choice lost after feedback');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 3000 });
        return `✕ asks Discard/Keep editing, then returns to Split Parts with profile "${options[1]}" kept`;
      });

      // ------------------------------------------------------------------ Danish UI: tool name follows the dialog
      // Integration council R1 (Sol): a file loaded INSIDE Split Parts is not the drawing open in Desk2D. In-tool
      // Feedback says so, and parts opened as tabs from it never claim the open drawing as their original file.
      await recordStep('Split Parts on a file loaded inside the tool', 'Open TabDrawing.dxf > Split Parts > load OtherPlate.dxf > ⚑ Feedback > Esc > Open in tabs > FEEDBACK', 'Honest attachments', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', { name: 'TabDrawing.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeTwoSquaresDxf(0)) });
        await page.locator('.doc-tab.active', { hasText: 'TabDrawing.dxf' }).waitFor({ timeout: 15000 });
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Split Parts$/i }).first().click();
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });
        // Own tool, untouched open drawing: no working-file note.
        await openFeedbackFrom('Split Parts');
        await overlay.getByTestId('feedback-opt-original').waitFor({ timeout: 8000 });
        assert((await overlay.getByTestId('feedback-tool-file-note').count()) === 0, 'No working-file note while Split Parts works on the open drawing');
        await page.keyboard.press('Escape');
        await overlay.waitFor({ state: 'detached', timeout: 3000 });

        await page.locator('[data-testid="split-parts-dialog"] input[type="file"][multiple]').setInputFiles({ name: 'OtherPlate.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeTwoSquaresDxf(30)) });
        await page.waitForFunction(() => /OtherPlate\.dxf/.test(document.querySelector('[data-testid="split-parts-dialog"]')?.textContent ?? ''), null, { timeout: 8000 });
        await openFeedbackFrom('Split Parts');
        const note = overlay.getByTestId('feedback-tool-file-note');
        await note.waitFor({ timeout: 4000 });
        const noteText = (await note.textContent()) ?? '';
        assert(/Split Parts is working on OtherPlate\.dxf/.test(noteText) && /Attach another file/.test(noteText),
          `In-tool Feedback must say Split Parts works on the loaded file: "${noteText}"`);
        await page.keyboard.press('Escape');
        await overlay.waitFor({ state: 'detached', timeout: 3000 });

        await page.getByTestId('split-tab-export').click();
        await page.getByTestId('split-open-tabs-btn').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 5000 });
        await ctx.submitCli(page, 'FEEDBACK');
        await page.getByTestId('feedback-description').waitFor({ timeout: 4000 });
        const group = await page.evaluate(() => ({
          mode: document.querySelector('[data-testid="feedback-drawing-group"]')?.getAttribute('data-mode') ?? null,
          original: document.querySelector('[data-testid="feedback-opt-original"]')?.closest('label')?.querySelector('code')?.textContent?.trim() ?? null,
        }));
        assert(group.mode === 'single' && group.original === null, `A part split from OtherPlate.dxf must offer no original file (never TabDrawing.dxf): ${JSON.stringify(group)}`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return `Note names OtherPlate.dxf; its parts as tabs offer ${group.original ?? 'no original'} (mode ${group.mode})`;
      });

      await recordStep('Feedback from Split Parts in Danish UI', 'Status bar EN→DA > SPLITPARTS > ⚑ Feedback > Esc', 'Language consistency', async () => {
        await selectLanguage(page, 'da');
        await ctx.submitCli(page, 'SPLITPARTS');
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });
        const title = 'Feedback om Opdel emner';
        await openFeedbackFrom('Opdel emner', title, title);
        const note = await overlay.getByTestId('feedback-context').innerText();
        assert(note.includes('rapportens titel begynder med »Split Parts«'), `Missing report name in Danish note: ${note}`);
        await page.keyboard.press('Escape');
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 3000 });
        await selectLanguage(page, 'en');
        return 'Danish button and dialog say "Feedback om Opdel emner" and identify the report name "Split Parts"';
      });

      // ------------------------------------------------------------------ Illustrator → Laser Studio (Batch File Studio)
      await recordStep('Feedback from Illustrator → Laser Studio', 'Tools > Illustrator → Laser > ⚑ Feedback > Download ZIP only', 'Mouse-first, report content', async () => {
        await clickRibbonTab(page, 'Tools');
        await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
        const studio = page.locator('[data-testid="batch-file-studio"]');
        await studio.waitFor({ state: 'visible', timeout: 5000 });
        await waitRaf(page);
        const studioTitle = (await studio.locator('.bfs-header h3').innerText()).trim();
        const toolLabel = 'Illustrator → Laser Studio';
        const search = page.getByTestId('bfs-search');
        await search.fill('plaque');

        await openFeedbackFrom(toolLabel, `Feedback on ${studioTitle}`);
        await overlay.getByTestId('feedback-description').fill('Please show which lines were merged.');
        const [download] = await Promise.all([page.waitForEvent('download'), overlay.getByTestId('feedback-download-zip').click()]);
        const zipPath = await download.path();
        const zip = fs.readFileSync(zipPath);
        const summary = readZipEntry(zip, 'summary.md') || '';
        const report = JSON.parse(readZipEntry(zip, 'report.json') || '{}');
        const diag = JSON.parse(readZipEntry(zip, 'diagnostics.json') || '{}');
        assert(summary.includes(`# [Bug Report] ${toolLabel}: Please show which lines were merged.`), `Summary title should start with the tool name:\n${summary.slice(0, 200)}`);
        assert(summary.includes(`- **Opened from:** ${toolLabel} (\`batch:ai-to-laser\`)`), 'Summary should say which tool the report came from');
        assert(report.context?.toolId === 'batch:ai-to-laser' && report.title.startsWith(`${toolLabel}: `), `report.json context/title wrong: ${JSON.stringify(report).slice(0, 200)}`);
        assert(diag.uiContext?.toolId === 'batch:ai-to-laser', 'Diagnostics should carry the tool id');
        assert(!/StencilPlaque|\.ai\b/.test(JSON.stringify(diag.uiContext)), 'Tool context must not contain file names');

        // Cancel is the labelled, deliberate discard: it closes at once even with typed text.
        await overlay.getByRole('button', { name: 'Cancel', exact: true }).click();
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        assert(await studio.isVisible(), 'Illustrator → Laser Studio closed after feedback');
        assert((await search.inputValue()) === 'plaque', 'Studio search text lost after feedback');
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        return `ZIP summary/report/diagnostics carry "${toolLabel}" (batch:ai-to-laser); studio search kept`;
      });

      // ------------------------------------------------------------------ DWG Compare result panel
      await recordStep('Feedback from DWG Compare result', 'Tools > DWG Compare > Compare > ⚑ Feedback > Cancel', 'Mouse-first, overlay kept', async () => {
        const input = page.locator('[data-testid="file-open-input"]');
        await input.setInputFiles({ name: 'Plate_revB.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeTwoSquaresDxf(30)) });
        await page.waitForFunction(() => /Plate_revB/.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), null, { timeout: 10000 });
        await input.setInputFiles({ name: 'Plate_revA.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeTwoSquaresDxf(0)) });
        await page.waitForFunction(() => /Plate_revA/.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), null, { timeout: 10000 });
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^DWG Compare$/i);
        await page.locator('[data-testid="compare-run-btn"]').click();
        const panel = page.getByTestId('compare-results-panel');
        await panel.waitFor({ timeout: 4000 });

        await openFeedbackFrom('DWG Compare');
        // Dragging a screenshot onto the dialog (outside the attachment box) must not show "drop to open" or open it
        // as a drawing — Compare has no tool dialog in App's dialog slot, so App's own drop handling is live here.
        const tabsBefore = await page.locator('.doc-tab').count();
        const dt = await page.evaluateHandle(() => {
          const d = new DataTransfer();
          d.items.add(new File(['0\nEOF\n'], 'stray.dxf', { type: 'application/dxf' }));
          return d;
        });
        for (const type of ['dragenter', 'dragover']) {
          await page.dispatchEvent('[data-testid="ctx-feedback-overlay"]', type, { dataTransfer: dt });
        }
        await waitRaf(page);
        assert((await page.locator('.cad-drop-overlay').count()) === 0, 'Dragging over the feedback dialog showed the app "drop to open" overlay');
        await page.dispatchEvent('[data-testid="ctx-feedback-overlay"]', 'drop', { dataTransfer: dt });
        await waitRaf(page);
        assert((await page.locator('.doc-tab').count()) === tabsBefore, 'A file dropped on the feedback dialog was opened as a drawing');
        await overlay.getByTestId('feedback-description').fill('Moved parts are hard to see.');
        await overlay.getByRole('button', { name: 'Cancel', exact: true }).click();
        await overlay.waitFor({ state: 'detached', timeout: 3000 });
        assert(await panel.isVisible(), 'Compare result panel disappeared after feedback');
        return 'Compare result panel stays after Cancel';
      });

      assert(feedbackRequests === 0, `The test must never send a report, but saw ${feedbackRequests} /api/feedback request(s)`);
      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 300)}`);
    } finally {
      await context.close();
    }
  },
};
