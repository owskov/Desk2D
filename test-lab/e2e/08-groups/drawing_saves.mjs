import fs from 'node:fs';

// A browser download can be blocked or cancelled outside Desk2D. Closing requires explicit verification.
export default {
  id: 'drawing_saves',
  title: 'Save and close an inactive drawing without losing browser recovery',
  commands: ['SAVE', 'SAVEAS', 'CLOSE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      await recordStep('Confirm a browser download before closing', 'Tab close button', 'Save and Close', async () => {
        // Simulate the standard download-only environment, including browsers with no file system API.
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        await page.getByTestId('ribbon-new').click();
        const active = page.locator('.doc-tab.active');
        const draw = async () => {
          for (const input of ['REC', '0,0', '35,10']) await submitCli(page, input);
        };
        await draw();
        const verify = page.getByTestId('file-notice-download-verified');
        const original = await active.getAttribute('title');
        assert(original.includes('*'), 'The original drawing must be dirty before Save');
        await page.getByTestId('ribbon-save').click();
        await verify.waitFor();
        const saveAs = async () => {
          await page.getByTestId('ribbon-file-menu').click();
          await page.getByTestId('file-menu-save-as').click();
          await page.getByTestId('save-as-filename-input').fill('Plate');
          await page.getByTestId('save-as-fmt-f2d').click();
          assert(!await verify.isVisible(), 'Earlier Save question is still visible');
          const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save-as-confirm-btn').click()]);
          assert(file.suggestedFilename() === 'Plate.f2d' && await file.path(), 'Expected Plate.f2d');
          await verify.waitFor();
          assert(!await page.getByTestId('confirm-dialog').isVisible(), 'Save As must not block drawing');
          assert(await verify.evaluate(b => b === document.activeElement && !b.classList.contains('danger-btn')), 'Confirm must have focus and be safe');
          assert(await active.getAttribute('title') === original, 'Unverified Save As changed the name or star');
          return file;
        };
        await saveAs();
        await page.getByTestId('file-notice').getByRole('button', { name: 'Not yet' }).click();
        assert(await active.getAttribute('title') === original, 'Declining changed the name or cleared the star');
        await saveAs();
        for (const input of ['CIRCLE', '10,5', '2']) await submitCli(page, input);
        assert(await active.getAttribute('title') === original, 'New edit changed the original name or star');
        await verify.click();
        await verify.waitFor({ state: 'hidden' });
        assert(await active.getAttribute('title') === original, 'An older download renamed the edited tab');
        assert((await active.getAttribute('title')).includes('*'), 'An older download cleared a newer edit');
        const saved = await saveAs();
        await page.keyboard.press('Enter');
        await page.locator('.doc-tab.active[title^="Plate.f2d"]:not([title*="*"])').waitFor();
        assert(!await verify.isVisible(), 'Question left behind after Enter');
        const count = await page.locator('.doc-tab').count();
        const buffer = fs.readFileSync(await saved.path());
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Plate.f2d', mimeType: 'application/octet-stream', buffer });
        await page.getByTestId('file-notice-open-copy').waitFor();
        assert(await page.locator('.doc-tab').count() === count, 'Reopening Plate.f2d duplicated its tab');
        const beforeEdit = await getActiveDoc(page);
        for (const input of ['CIRCLE', '24,5', '3']) await submitCli(page, input);
        const expected = await getActiveDoc(page);
        const last = expected.entities.at(-1);
        assert(expected.entities.length === beforeEdit.entities.length + 1 && last.type === 'circle' &&
          last.center.x === 24 && last.center.y === 5 && last.radius === 3, 'Missing the last edit before switching tabs');
        await page.getByTestId('ribbon-new').click();
        const other = await active.getAttribute('title');
        const plate = page.locator('.doc-tab[title^="Plate.f2d"]');
        const close = async () => {
          await plate.locator('.doc-tab-close').click();
          const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('confirm-dialog-secondary').click()]);
          assert(file.suggestedFilename() === 'Plate.f2d' && await file.path(), 'Expected the inactive Plate.f2d');
          const text = fs.readFileSync(await file.path(), 'utf8');
          assert(text.trim().length > 0, 'Inactive tab download is empty');
          const project = JSON.parse(text);
          assert(project.format === 'Free2dCad' && project.document.id === expected.id &&
            JSON.stringify(project.document.entities) === JSON.stringify(expected.entities),
            'Inactive tab file must include the last edit and all earlier geometry');
          await page.getByTestId('confirm-dialog-confirm').waitFor();
        };
        await close();
        await page.keyboard.press('Escape');
        assert((await plate.getAttribute('title')).includes('*'), 'Unverified download cleared unsaved changes');
        await close();
        await page.getByTestId('confirm-dialog-confirm').click();
        await plate.waitFor({ state: 'detached', timeout: 4000 });
        assert(await active.getAttribute('title') === other, 'Changed another tab');
        assert(!guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
        return 'Verified downloaded file name, Escape, unsaved mark and target-only close';
      });
      await recordStep('Resume a prepared DXF save', 'Save As', 'Choose location after an expired gesture', async () => {
        // Only the picker is simulated. The browser writes and reads an actual file in this isolated context.
        await page.evaluate(() => {
          let calls = 0;
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => {
              if (++calls === 1) throw new DOMException('Gesture expired', 'SecurityError');
              if (!navigator.userActivation.isActive || calls !== 2) throw new Error('Expected one fresh click');
              const root = await navigator.storage.getDirectory();
              return root.getFileHandle(suggestedName, { create: true });
            },
          });
        });
        for (const input of ['REC', '0,0', '35,10']) await submitCli(page, input);
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Resumed');
        await page.getByTestId('save-as-fmt-dxf').click();
        await page.getByTestId('save-as-confirm-btn').click();
        await page.getByTestId('confirm-dialog-confirm').click();
        await page.locator('.doc-tab.active[title^="Resumed.dxf"]:not([title*="*"])').waitFor({ timeout: 8000 });
        const valid = await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const file = await (await root.getFileHandle('Resumed.dxf')).getFile();
          const text = await file.text();
          return text.includes('LWPOLYLINE') && text.trimEnd().endsWith('EOF');
        });
        assert(valid, 'The saved DXF must contain the rectangle and end-of-file record');
        assert(!guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
        return 'Fresh click completed the save and the DXF was read back from browser storage';
      });
    } finally {
      await context.close();
    }
  },
};
