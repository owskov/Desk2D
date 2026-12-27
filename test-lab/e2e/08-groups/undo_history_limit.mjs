// Suite 08 · 8.G[undo_history_limit] — fortryd-graense (skabelon-indgange-01). Undo keeps at least 80 steps and more
// on a small drawing. The first time a drawing drops its oldest step, one quiet line in the command window says so
// (no bar over the drawing), and Undo with nothing left explains why, also on the disabled Undo button.
export default {
  id: 'undo_history_limit',
  title: 'Undo: more than 80 steps on a small drawing; one quiet note when old steps go; empty Undo explains it',
  commands: ['UNDO', 'U', 'LINE'],

  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc } = ctx;
    const history = (page) => page.getByTestId('cli-history').innerText();
    const allHistory = async (page) => {
      const toggle = page.locator('.cli-history-toggle').first();
      await toggle.click();
      const text = await page.locator('.cli-history-drawer-body').innerText();
      await toggle.click();
      return text;
    };
    const drawLines = async (page, n) => {
      for (let s = 1; s <= n; s++) {
        await submitCli(page, 'LINE');
        await submitCli(page, `${-500 - s * 3},-500`);
        await submitCli(page, `${-500 - s * 3},-400`);
        await submitCli(page, '');
      }
    };
    const undoDepth = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);

    await recordStep('A small drawing keeps more than 80 Undo steps, with no note', 'LINE ×100 → U ×100', 'Sample drawing', async () => {
      const { page, context } = await ctx.openWorkflowPage({ enablePreview: false });
      try {
        const before = (await getActiveDoc(page)).entities.length;
        await drawLines(page, 100);
        assert(await undoDepth(page) === 100, `Expected 100 Undo steps on a small drawing, got ${await undoDepth(page)}`);
        assert(!/keeps the last/.test(await allHistory(page)), 'A small drawing must not say that old steps were removed');
        for (let i = 0; i < 100; i++) await submitCli(page, 'U');
        assert((await getActiveDoc(page)).entities.length === before, 'Undo of all 100 steps did not return to the start');
        await submitCli(page, 'U');
        assert((await history(page)).trim().split('\n').pop() === 'Nothing to undo.', 'An untouched history says Nothing to undo.');
        return '100 steps kept and undone back to the start';
      } finally {
        await context.close();
      }
    });

    await recordStep('A 31,000-object drawing keeps 80 steps; one note when the oldest goes; empty Undo explains it', 'LINE ×83 → U ×81', '31,000 lines', async () => {
      const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
      try {
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, layer: '0' };
        fixture.document.name = 'Heavy31k';
        fixture.document.entities = Array.from({ length: 31000 }, (_, k) => ({
          ...base, id: `h${k}`, type: 'line',
          p1: { x: (k % 200) * 60, y: Math.floor(k / 200) * 60 }, p2: { x: (k % 200) * 60 + 40, y: Math.floor(k / 200) * 60 + 25 },
        }));
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Heavy31k.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 31000, undefined, { timeout: 60000 });
        await drawLines(page, 80);
        assert(!/keeps the last/.test(await allHistory(page)), 'The note came before any step was dropped');
        await drawLines(page, 3);
        assert(await undoDepth(page) === 80, `Expected 80 Undo steps on the heavy drawing, got ${await undoDepth(page)}`);
        const notes = (await allHistory(page)).split('\n').filter((l) => l.includes('keeps the last'));
        assert(notes.length === 1 && notes[0] === 'UNDO: Desk2D keeps the last 80 steps of this drawing. Older steps are removed as you work; the drawing itself does not change.',
          `Expected exactly one note about removed steps, got ${JSON.stringify(notes)}`);
        assert(await page.getByTestId('command-outcome-bar').filter({ hasText: 'keeps the last' }).count() === 0, 'The note must not cover the drawing with a bar');
        for (let i = 0; i < 80; i++) await submitCli(page, 'U');
        assert((await getActiveDoc(page)).entities.length === 31003, 'Undo did not stop at the oldest kept step');
        await submitCli(page, 'U');
        const last = (await history(page)).trim().split('\n').pop();
        assert(last === 'Nothing more to undo: only the last 80 steps of this drawing are kept. Older steps were removed.', `Empty Undo did not explain: ${last}`);
        const undoBtn = page.getByTestId('ribbon-undo');
        assert(await undoBtn.isDisabled(), 'Undo button should be disabled with nothing left');
        assert((await undoBtn.getAttribute('title')).startsWith('Nothing more to undo: only the last 80 steps'), 'Disabled Undo button does not explain');
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
        return 'One note at step 81, 80 steps undone, then an explanation in the command window and on the button';
      } finally {
        await context.close();
      }
    });
  },
};
