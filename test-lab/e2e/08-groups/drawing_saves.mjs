// A browser download can be blocked or cancelled outside Desk2D. Closing requires explicit verification.
export default {
  id: 'drawing_saves',
  title: 'Save and close an inactive drawing without losing browser recovery',
  commands: ['SAVE', 'SAVEAS', 'CLOSE'],
  async run(ctx) {
    const { assert, submitCli, recordStep } = ctx;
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
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Plate');
        await page.getByTestId('save-as-fmt-f2d').click();
        const download = async (button) => {
          const [file] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), button.click()]);
          assert(file.suggestedFilename() === 'Plate.f2d', 'Wrong save destination');
          assert(await file.path(), 'Expected a completed download');
          await page.getByTestId('confirm-dialog-confirm').waitFor();
        };
        await download(page.getByTestId('save-as-confirm-btn'));
        await page.getByTestId('confirm-dialog-confirm').click();
        await draw();
        await page.getByTestId('ribbon-new').click();
        const other = await active.getAttribute('title');
        const plate = page.locator('.doc-tab[title^="Plate.f2d"]');
        const close = async () => {
          await plate.locator('.doc-tab-close').click();
          await download(page.getByTestId('confirm-dialog-secondary'));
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
