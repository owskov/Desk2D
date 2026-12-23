// bank-f-035: what happens to the start drawing (the sample Desk2D opens with) when the user opens a file.
// One rule for every way of opening: an untouched start drawing gives way to the first opened file; a start
// drawing the user has worked in is always kept. Fixtures are synthetic one-circle DXF files.
const circleDxf = (r) => `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n${r}\n0\nENDSEC\n0\nEOF\n`;
const SAMPLE = 'Studio_FloorPlan';

export default {
  id: 'open_start_drawing',
  title: 'Open and drop in a fresh session treat the untouched sample the same; touched work is always kept',
  commands: ['OPEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf } = ctx;

    const fresh = async () => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      const { page } = opened;
      // A first-time user sees Quick setup; Skip keeps the sample as the start drawing.
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      return opened;
    };
    const tabNames = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()
      .then((names) => names.map((n) => n.trim()));
    const waitForTab = (page, name) =>
      page.locator('.cad-doc-tabs-scroll .doc-tab').filter({ hasText: name }).first().waitFor({ timeout: 8000 });
    const files = (names) => names.map((name, i) => ({ name, mimeType: 'application/dxf', buffer: Buffer.from(circleDxf(5 + i)) }));
    // Mouse: Quick Access "Open" button, then the system file picker (Playwright fills the picker).
    const openWithMouse = async (page, names) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
      await chooser.setFiles(files(names));
      for (const name of names) await waitForTab(page, name);
      await waitRaf(page);
    };
    // Mouse: the files are released over the drawing area (the browser's drop event with real File objects).
    const dropOnCanvas = async (page, names) => {
      const transfer = await page.evaluateHandle((list) => {
        const d = new DataTransfer();
        for (const f of list) d.items.add(new File([f.text], f.name));
        return d;
      }, files(names).map((f) => ({ name: f.name, text: f.buffer.toString() })));
      const canvas = page.locator('canvas').first();
      const box = await canvas.boundingBox();
      const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      await page.mouse.move(at.clientX, at.clientY);
      for (const type of ['dragenter', 'dragover', 'drop']) await canvas.dispatchEvent(type, { dataTransfer: transfer, ...at });
      for (const name of names) await waitForTab(page, name);
      await waitRaf(page);
    };
    const editSample = async (page) => {
      for (const input of ['LINE', '0,0', '40,0', '']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };

    const scenarios = [
      ['Open, fresh session', 'Quick Access > Open (mouse)', async (page) => {
        await openWithMouse(page, ['plan-a.dxf']);
        return ['plan-a.dxf'];
      }],
      ['Drop, fresh session', 'Drop one file on the drawing area (mouse)', async (page) => {
        await dropOnCanvas(page, ['plan-a.dxf']);
        return ['plan-a.dxf'];
      }],
      ['Open two files, fresh session', 'Quick Access > Open, multi-select (mouse)', async (page) => {
        await openWithMouse(page, ['plan-a.dxf', 'plan-b.dxf']);
        return ['plan-a.dxf', 'plan-b.dxf'];
      }],
      ['Drop two files, fresh session', 'Drop two files on the drawing area (mouse)', async (page) => {
        await dropOnCanvas(page, ['plan-a.dxf', 'plan-b.dxf']);
        return ['plan-a.dxf', 'plan-b.dxf'];
      }],
    ];
    for (const [feature, entry, act] of scenarios) {
      await recordStep(feature, entry, 'Untouched sample is replaced', async () => {
        const { page, context, guards } = await fresh();
        try {
          const start = await tabNames(page);
          assert(start.length === 1 && start[0].startsWith(SAMPLE), `Fresh session must start on the sample (tabs: ${start.join(', ')})`);
          const expected = await act(page);
          const after = await tabNames(page);
          assert(JSON.stringify(after) === JSON.stringify(expected), `${feature}: expected tabs ${expected.join(', ')}, got ${after.join(', ')}`);
          // A second file later is added next to the user's drawing, never in its place.
          await openWithMouse(page, ['later.dxf']);
          const later = await tabNames(page);
          assert(JSON.stringify(later) === JSON.stringify([...expected, 'later.dxf']), `A later Open replaced a user drawing (${later.join(', ')})`);
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return `Tabs ${start.join(', ')} → ${after.join(', ')} → ${later.join(', ')}`;
        } finally { await context.close(); }
      });
    }

    const touched = [
      ['Open after editing the sample', 'Quick Access > Open (mouse)', openWithMouse, false],
      ['Drop after editing the sample', 'Drop one file on the drawing area (mouse)', dropOnCanvas, false],
      ['Open after editing and undoing the sample', 'Quick Access > Undo, then Open (mouse)', openWithMouse, true],
    ];
    for (const [feature, entry, act, undo] of touched) {
      await recordStep(feature, entry, 'Touched sample is kept', async () => {
        const { page, context, guards } = await fresh();
        try {
          await editSample(page);
          if (undo) {
            await page.getByTestId('ribbon-undo').click();
            await waitRaf(page);
          }
          const before = await ctx.getActiveDoc(page);
          await act(page, ['plan-a.dxf']);
          const after = await tabNames(page);
          assert(after.length === 2 && after[0].startsWith(SAMPLE) && after[1] === 'plan-a.dxf', `${feature}: the sample must stay next to the file (tabs: ${after.join(', ')})`);
          await page.locator('.cad-doc-tabs-scroll .doc-tab').first().click();
          await waitRaf(page);
          const kept = await ctx.getActiveDoc(page);
          assert(kept.entities.length === before.entities.length, `${feature}: the sample lost work (${before.entities.length} → ${kept.entities.length} objects)`);
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return `Sample kept with ${kept.entities.length} objects; tabs ${after.join(', ')}`;
        } finally { await context.close(); }
      });
    }
  },
};
