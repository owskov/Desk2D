import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The tab's unsaved mark (*) must follow the real difference to the saved file through Undo and Redo, and every
// real difference must still be warned about on closing the tab, leaving the page or opening another file.
export default {
  id: 'unsaved_mark',
  title: 'Unsaved mark after Undo/Redo, Save, Save As, two tabs and changes without undo history',
  commands: ['U', 'REDO', 'SAVE', 'SAVEAS', 'CLOSE', 'RENAME'],
  async run(ctx) {
    const { assert, submitCli, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-unsaved-'));
    try {
      // Only the file picker is simulated: Desk2D writes real files into this context's private browser storage.
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
        });
      });
      const tabEl = (name) => page.locator(`.doc-tab[title^="${name} "], .doc-tab[title^="${name}—"]`).first();
      const marked = async (name) => (await tabEl(name).getAttribute('title')).startsWith(`${name} *`);
      const expectMark = async (name, want, why) => {
        await page.waitForFunction(([n, w]) => {
          const el = [...document.querySelectorAll('.doc-tab')].find(t => (t.getAttribute('title') || '').startsWith(n + ' '));
          return el && (el.getAttribute('title').startsWith(n + ' *') === w);
        }, [name, want], { timeout: 4000 }).catch(() => undefined);
        assert(await marked(name) === want, `${name}: ${why} (expected ${want ? 'an' : 'no'} unsaved mark)`);
      };
      const draw = async (x = 0) => { for (const input of ['REC', `${x},0`, `${x + 30},12`]) await submitCli(page, input); };
      const undo = () => page.getByTestId('ribbon-undo').click();
      const redo = () => page.getByTestId('ribbon-redo').click();
      const saveAs = async (name) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name.replace(/\.f2d$/, ''));
        await page.getByTestId('save-as-fmt-f2d').click();
        await page.getByTestId('save-as-confirm-btn').click();
        await expectMark(name, false, 'Save As must clear the mark');
      };
      const newSaved = async (name) => {
        await page.getByTestId('ribbon-new').click();
        await saveAs(name);
      };
      const closeTab = (name) => tabEl(name).locator('.doc-tab-close').click();
      const closeQuietly = async (name) => {
        await closeTab(name);
        await tabEl(name).waitFor({ state: 'detached', timeout: 4000 });
        assert(!(await page.getByTestId('confirm-dialog-confirm').isVisible()), `${name}: closed with a pending warning`);
      };
      const closeAsks = async (name) => {
        await closeTab(name);
        await page.getByTestId('confirm-dialog-confirm').waitFor({ timeout: 4000 });
        await page.getByTestId('confirm-dialog-cancel').click();
        assert(await tabEl(name).count() === 1, `${name}: Cancel must keep the tab`);
      };
      const storedRects = (name) => page.evaluate(async (n) => {
        const file = await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile();
        const text = await file.text();
        return (text.match(/"type":\s*"(?:lwpolyline|polyline)"/gi) || []).length;
      }, name);

      await recordStep('Edit, Undo, Close', 'Quick Access Undo', 'Back at the saved drawing', async () => {
        await newSaved('MarkA.f2d');
        await draw();
        await expectMark('MarkA.f2d', true, 'an edit must set the mark');
        await undo();
        await expectMark('MarkA.f2d', false, 'Undo back to the saved drawing must clear the mark');
        await closeQuietly('MarkA.f2d');
        return 'Mark set by the edit, cleared by Undo; the tab closed without a warning';
      });

      await recordStep('Edit, Save, Undo, Close', 'Quick Access Save + Undo', 'The file holds the edit', async () => {
        await newSaved('MarkB.f2d');
        await draw();
        await page.getByTestId('ribbon-save').click();
        await expectMark('MarkB.f2d', false, 'Save must clear the mark');
        assert(await storedRects('MarkB.f2d') === 1, 'The saved file must contain the rectangle');
        await undo();
        await expectMark('MarkB.f2d', true, 'Undo after Save differs from the file');
        await closeAsks('MarkB.f2d');
        await redo();
        await expectMark('MarkB.f2d', false, 'Redo back to the saved drawing must clear the mark');
        await closeQuietly('MarkB.f2d');
        return 'Undo after Save warned on close; Redo returned to the file and closed quietly';
      });

      await recordStep('Edit, Undo, Redo, Close', 'Quick Access Undo + Redo', 'Discard & Close', async () => {
        await newSaved('MarkC.f2d');
        await draw();
        await undo();
        await expectMark('MarkC.f2d', false, 'Undo back to the saved drawing must clear the mark');
        await redo();
        await expectMark('MarkC.f2d', true, 'Redo of the edit must set the mark again');
        await closeAsks('MarkC.f2d');
        await closeTab('MarkC.f2d');
        await page.getByTestId('confirm-dialog-confirm').click();
        await tabEl('MarkC.f2d').waitFor({ state: 'detached', timeout: 4000 });
        return 'Redo restored the mark and the close warning; Discard & Close closed the tab';
      });

      await recordStep('Two tabs', 'Tab strip + Quick Access Undo', 'Each tab keeps its own saved state', async () => {
        await newSaved('MarkD1.f2d');
        await draw();
        await newSaved('MarkD2.f2d');
        await draw(50);
        await page.getByTestId('ribbon-save').click();
        await expectMark('MarkD2.f2d', false, 'Save must clear the mark');
        await tabEl('MarkD1.f2d').click();
        await expectMark('MarkD1.f2d', true, 'the other tab keeps its edit');
        await undo();
        await expectMark('MarkD1.f2d', false, 'Undo in the first tab returns it to its own file');
        await expectMark('MarkD2.f2d', false, 'the second tab is unaffected');
        await tabEl('MarkD2.f2d').click();
        await undo();
        await expectMark('MarkD2.f2d', true, 'Undo after Save in the second tab differs from its file');
        await expectMark('MarkD1.f2d', false, 'the first tab is unaffected');
        await closeAsks('MarkD2.f2d');
        await closeQuietly('MarkD1.f2d');
        await closeTab('MarkD2.f2d');
        await page.getByTestId('confirm-dialog-confirm').click();
        return 'Undo/Redo in one tab never changed the mark of the other';
      });

      await recordStep('Save As, reopen F2D', 'Save As + Open', 'New file becomes the reference', async () => {
        await newSaved('MarkE1.f2d');
        await draw();
        await saveAs('MarkE2.f2d');
        assert(await storedRects('MarkE1.f2d') === 0 && await storedRects('MarkE2.f2d') === 1, 'Save As must write only the new file');
        await undo();
        await expectMark('MarkE2.f2d', true, 'Undo after Save As differs from the new file');
        await redo();
        await expectMark('MarkE2.f2d', false, 'Redo returns to the new file');
        // Open the written file again, as a user would after restarting.
        const bytes = await page.evaluate(async () => {
          const file = await (await (await navigator.storage.getDirectory()).getFileHandle('MarkE2.f2d')).getFile();
          return Array.from(new Uint8Array(await file.arrayBuffer()));
        });
        const reopenPath = path.join(tmp, 'MarkE3.f2d');
        fs.writeFileSync(reopenPath, Buffer.from(bytes));
        await page.setInputFiles('[data-testid="file-open-input"]', reopenPath);
        await expectMark('MarkE3.f2d', false, 'a reopened file is clean');
        await draw(80);
        await expectMark('MarkE3.f2d', true, 'an edit marks the reopened file');
        await undo();
        await expectMark('MarkE3.f2d', false, 'Undo returns the reopened file to its content');
        // Opening another file while a tab has a real change adds a tab and keeps the change.
        await redo();
        await expectMark('MarkE3.f2d', true, 'Redo of the edit must set the mark again');
        const otherPath = path.join(tmp, 'MarkE4.f2d');
        fs.copyFileSync(reopenPath, otherPath);
        await page.setInputFiles('[data-testid="file-open-input"]', otherPath);
        await expectMark('MarkE4.f2d', false, 'the other opened file is clean');
        await expectMark('MarkE3.f2d', true, 'Opening another file must keep the changed tab and its mark');
        return 'Save As wrote only the new file and became the reference; the reopened F2D followed Undo/Redo';
      });

      await recordStep('Changes without undo history', 'Rename drawing + UNDO Control None', 'Mark stays after undoing a later edit', async () => {
        await newSaved('MarkF.f2d');
        await tabEl('MarkF.f2d').dblclick();
        await page.getByTestId('rename-drawing-input').fill('MarkG');
        await page.getByTestId('rename-drawing-confirm-btn').click();
        await expectMark('MarkG.f2d', true, 'a rename is unsaved');
        await draw();
        await undo();
        await expectMark('MarkG.f2d', true, 'Undo of a later edit must keep the unsaved rename');
        await page.getByTestId('ribbon-save').click();
        await expectMark('MarkG.f2d', false, 'Save must clear the mark');
        // An edit made while undo history is switched off cannot be undone, so the drawing stays changed.
        for (const input of ['UNDO', 'C', 'NONE']) await submitCli(page, input);
        await draw(40);
        for (const input of ['UNDO', 'C', 'ALL']) await submitCli(page, input);
        await draw(80);
        await undo();
        await expectMark('MarkG.f2d', true, 'Undo must not hide an edit without undo history');
        await closeAsks('MarkG.f2d');
        return 'Rename and an edit without undo history kept the mark and the close warning';
      });

      await recordStep('Settings without undo history', 'UNITS dialog + status bar GRID', 'Units mark the drawing, a drafting aid does not', async () => {
        await newSaved('MarkK.f2d');
        // A drafting aid is a working preference, not drawing content.
        await page.getByTestId('statusbar').getByRole('button', { name: /^(GRID|GITTER)$/ }).first().click();
        await expectMark('MarkK.f2d', false, 'switching the grid is not a drawing change');
        await submitCli(page, 'UNITS');
        await page.locator('select[data-autofocus="true"]').selectOption('cm');
        await page.getByRole('button', { name: 'Save Settings' }).click();
        await expectMark('MarkK.f2d', true, 'changing the units changes the drawing');
        await draw();
        await undo();
        await expectMark('MarkK.f2d', true, 'Undo of a later edit must not hide the units change');
        await closeAsks('MarkK.f2d');
        // The grid spacing is saved with the drawing as well.
        await newSaved('MarkL.f2d');
        await submitCli(page, 'UNITS');
        await page.getByLabel(/^Grid Spacing \(\w+\)$/).fill('25');  // the label names the drawing unit since UNITS (AF-027)
        await page.getByRole('button', { name: 'Save Settings' }).click();
        await expectMark('MarkL.f2d', true, 'changing the grid spacing changes the saved drawing');
        await closeAsks('MarkL.f2d');
        return 'Units and grid spacing marked the drawing and kept the close warning after Undo; the grid toggle did not mark it';
      });

      await recordStep('Leave the page', 'Browser close', 'beforeunload follows the mark', async () => {
        // What the browser asks the page when the user closes the window or tab: may it leave without a warning?
        const leaveWarns = () => page.evaluate(async () => {
          // Let React finish the effects of the last render first.
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const e = new Event('beforeunload', { cancelable: true });
          window.dispatchEvent(e);
          return e.defaultPrevented;
        });
        assert(await leaveWarns(), 'Leaving with a real change must warn');
        // Back to the saved content in every open tab: nothing to warn about.
        const tabs = await page.locator('.doc-tab').evaluateAll(els => els.map(e => e.getAttribute('title')));
        for (const t of tabs.filter(x => x.includes(' *'))) {
          const name = t.split(' *')[0];
          await tabEl(name).locator('.doc-tab-close').click();
          await page.getByTestId('confirm-dialog-confirm').click();
          await tabEl(name).waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
        }
        await newSaved('MarkH.f2d');
        await draw();
        await undo();
        await expectMark('MarkH.f2d', false, 'Undo back to the saved drawing must clear the mark');
        assert(!(await leaveWarns()), 'Leaving without a real change must not warn');
        await redo();
        await expectMark('MarkH.f2d', true, 'Redo of the edit must set the mark again');
        assert(await leaveWarns(), 'Leaving after Redo must warn again');
        assert(!guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
        return 'Leaving warned while a change existed, not after Undo back to the file, and again after Redo';
      });

      await recordStep('Save as a browser download', 'Ctrl+S + Download verified', 'Only a confirmed download clears the mark', async () => {
        // Without a file picker, Save is a browser download. The download event is no proof the file arrived.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        const filePath = path.join(tmp, 'MarkJ.f2d');
        fs.copyFileSync(path.join(tmp, 'MarkE3.f2d'), filePath);
        await page.setInputFiles('[data-testid="file-open-input"]', filePath);
        await expectMark('MarkJ.f2d', false, 'an opened file is clean');
        const verified = page.getByTestId('file-notice-download-verified');
        const save = async () => {
          const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('cli-input').press('Control+s')]);
          assert(download.suggestedFilename() === 'MarkJ.f2d', `Save downloaded ${download.suggestedFilename()}`);
          await verified.waitFor({ timeout: 4000 });
        };
        await draw();
        await save();
        await expectMark('MarkJ.f2d', true, 'a download alone must not clear the mark');
        const btn = await verified.boundingBox();
        assert(btn && btn.height < 30, `The confirm button wraps (${JSON.stringify(btn)})`);
        const clipped = await page.locator('[data-testid="file-notice"] .sw-update-banner__text')
          .evaluate((el) => el.scrollHeight > el.clientHeight + 1);
        assert(!clipped, 'The download question is cut off');
        // The question stays until the user answers it.
        await page.waitForTimeout(7600);
        assert(await verified.isVisible(), 'The download question disappeared before the user answered it');
        await verified.click();
        await expectMark('MarkJ.f2d', false, 'a confirmed download is the saved drawing');
        await undo();
        await expectMark('MarkJ.f2d', true, 'Undo after a confirmed download differs from the file');
        await redo();
        await expectMark('MarkJ.f2d', false, 'Redo returns to the downloaded file');
        // A change after the download is not in the file: confirming the download must keep the mark.
        await draw(40);
        await save();
        await draw(80);
        await verified.click();
        await expectMark('MarkJ.f2d', true, 'a change made after the download must keep the mark');
        assert(/changed after this download/.test(await page.getByTestId('file-notice').innerText()), 'No hint to save again');
        // The confirmed download is now the file: Undo of the later change returns to it.
        await undo();
        await expectMark('MarkJ.f2d', false, 'Undo back to the confirmed download must clear the mark');
        await page.waitForFunction(() => !/changed after this download/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''),
          null, { timeout: 4000 }).catch(() => undefined);
        assert(!/changed after this download/.test(await page.locator('[data-testid="file-notice"]').innerText().catch(() => '')),
          '"Save again" stayed although the drawing is the downloaded file again');
        await redo();
        await expectMark('MarkJ.f2d', true, 'Redo of the later change must set the mark again');
        await closeAsks('MarkJ.f2d');
        return 'A plain Save download kept the mark until confirmed, the question stayed, and Undo/Redo followed the confirmed file';
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      await context.close();
    }
  },
};
