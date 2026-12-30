import assert from 'node:assert/strict';

async function panWithDraft(page, paper, frame) {
  const cli = page.getByTestId('cli-input');
  const canvas = page.getByTestId('cad-scene-canvas');
  const viewport = page.getByTestId('cad-viewport');
  const view = () => page.evaluate(sheet => {
    const api = window.__DESK2D_TEST__;
    const project = x => sheet ? api.paperToScreen(x, 0) : api.worldToScreen(x, 0);
    const { x, y } = project(0);
    return { x, y, scale: project(100).x - x };
  }, paper);

  // Seed the browser's primary selection with a known name, without opening a native picker.
  await cli.press('Control+Shift+s');
  const name = page.getByTestId('save-as-filename-input');
  await name.fill('PanSample');
  await name.press('Control+a');
  await frame(page);
  await name.press('Escape');
  await name.waitFor({ state: 'hidden' });
  await cli.focus();
  await page.keyboard.type('987');
  assert.equal(await cli.inputValue(), '987');
  const box = await canvas.boundingBox();
  const x = Math.floor(box.x + box.width * 0.6);
  const y = Math.floor(box.y + box.height * 0.45);
  const before = await view();
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x - 60, y + 30, { steps: 6 });
  await frame(page);
  await page.mouse.up({ button: 'middle' });
  await frame(page);
  const after = await view();
  const draft = await cli.inputValue();
  await page.mouse.move(x, y);
  await frame(page);
  const released = await view();

  // Check cancellation separately, even on platforms without middle-click paste.
  const cancelled = target => target.evaluate(el => [0, 1, 2].map(button =>
    !el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button }))));
  const buttons = await cancelled(canvas);
  const background = await cancelled(viewport);
  const field = await cancelled(cli);
  return { before, after, released, draft, buttons, background, field };
}

export default {
  id: 'pan_command_input',
  title: 'Middle-button pan preserves the command draft and its undo history in model and paper space',
  commands: ['PAN', 'LINE'],
  async run(ctx) {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        await ctx.startBlankViaRibbon(page);
        for (const text of ['LINE', '0,0', '960,720']) await ctx.submitCli(page, text);
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'ZE');
        await ctx.waitRaf(page);
        const { entities } = await ctx.getActiveDoc(page);
        assert.equal(entities.length, 1);
        assert.equal(entities[0].type, 'line');

        for (const space of ['model', 'paper']) {
          await ctx.recordStep(`Pan in ${space} space at ${viewport.width}px`, 'Save As > Escape > command line > middle drag', 'Core', async () => {
            if (space === 'paper') {
              await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
              await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model');
              await ctx.waitRaf(page);
            }
            const { before, after, released, draft, buttons, background, field } = await panWithDraft(page, space === 'paper', ctx.waitRaf);
            assert.equal(draft, '987', 'A canvas pan must not paste the selected file name');
            assert.deepEqual(buttons, [false, true, false], 'Only middle release on the canvas is cancelled');
            assert.deepEqual(background, buttons, 'The viewport background handles the same releases');
            assert.deepEqual(field, [false, false, false], 'Text fields keep native mouse actions');
            assert.ok(Math.abs(after.x - before.x + 60) < 1 && Math.abs(after.y - before.y - 30) < 1, 'Pan follows the pointer');
            assert.ok(Math.abs(after.scale - before.scale) < 0.001, 'Pan preserves zoom');
            assert.deepEqual(released, after, 'Pointer movement after release must not pan');
            for (const [key, expected] of [['Control+z', ''], ['Control+z', ''], ['Control+y', '987']]) {
              await page.keyboard.press(key);
              await ctx.waitRaf(page);
              assert.equal(await page.getByTestId('cli-input').inputValue(), expected, key);
              assert.deepEqual((await ctx.getActiveDoc(page)).entities, entities, 'Text undo must leave the line intact');
            }
            await page.keyboard.press('Escape');
            return 'Pan stopped on release, text undo and redo preserved the line';
          });
        }
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
      } finally {
        await context.close();
      }
    }
  },
};
