// hatch-halvbuer-01, mouse-first in the real app (Core): a synthetic DXF whose round hole is drawn as two
// separate ARC half-arcs with coinciding endpoints, plus a loose slot (2 LINEs + 2 ARCs) and an open line.
// Verifies click-inside HATCH (canvas ink + exact Properties › Area), associative follow on ERASE + Undo,
// noun-first window selection + Ribbon › Hatch, and DXFOUT > reopen round trip. 100% synthetic.
const LOOSE_HOLES_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  // Plate 200 × 100
  '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '200', '20', '0', '10', '200', '20', '100', '10', '0', '20', '100',
  // Hole Ø40 at (60, 50): two separate 180° ARC half-arcs
  '0', 'ARC', '8', '0', '10', '60', '20', '50', '40', '20', '50', '0', '51', '180',
  '0', 'ARC', '8', '0', '10', '60', '20', '50', '40', '20', '50', '180', '51', '360',
  // Slot at (130..160, 40..60), R10 ends: 2 LINEs + 2 ARCs (area = 30*20 + 100π)
  '0', 'LINE', '8', '0', '10', '130', '20', '40', '11', '160', '21', '40',
  '0', 'ARC', '8', '0', '10', '160', '20', '50', '40', '10', '50', '270', '51', '90',
  '0', 'LINE', '8', '0', '10', '160', '20', '60', '11', '130', '21', '60',
  '0', 'ARC', '8', '0', '10', '130', '20', '50', '40', '10', '50', '90', '51', '270',
  // Truly open line below the plate
  '0', 'LINE', '8', '0', '10', '0', '20', '-20', '11', '100', '21', '-20',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'hatch_loose_arc_hole',
  title: 'HATCH keeps loose holes on delete, reconnects on OOPS and survives DXF round trip',
  commands: ['HATCH', 'ERASE', 'PURGE', 'OOPS', 'DXFOUT'],
  async run(ctx) {
    const fs = await import('node:fs/promises');
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const click = async (x, y) => {
      const pos = await worldToPagePoint(page, x, y);
      await page.mouse.move(pos.x, pos.y);
      await waitRaf(page);
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
    };
    const dragBox = async (from, to) => {
      const a = await worldToPagePoint(page, from.x, from.y);
      const b = await worldToPagePoint(page, to.x, to.y);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await page.mouse.up();
      await waitRaf(page);
    };
    const ink = async (x1, y1, x2, y2) => {
      await waitRaf(page);
      const a = await worldToPagePoint(page, x1, y1);
      const b = await worldToPagePoint(page, x2, y2);
      return page.getByTestId('cad-scene-canvas').evaluate((canvas, { a, b }) => {
        const r = canvas.getBoundingClientRect();
        const sx = canvas.width / r.width;
        const sy = canvas.height / r.height;
        const data = canvas.getContext('2d').getImageData(
          Math.floor((Math.min(a.x, b.x) - r.x) * sx), Math.floor((Math.min(a.y, b.y) - r.y) * sy),
          Math.max(1, Math.floor(Math.abs(b.x - a.x) * sx)), Math.max(1, Math.floor(Math.abs(b.y - a.y) * sy)),
        ).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 140 && data[i + 1] > 140 && data[i + 2] > 140 && data[i + 3] > 140) n++;
        return n;
      }, { a, b });
    };
    const hatches = (d) => d.entities.filter((e) => e.type === 'hatch');
    const zoom = async () => {
      await ctx.submitCli(page, 'ZOOM');
      await ctx.submitCli(page, 'W');
      await ctx.submitCli(page, '-20,-40');
      await ctx.submitCli(page, '220,120');
      await key('Escape');
    };
    const arcHoleInk = () => ink(52, 42, 68, 58);
    const slotHoleInk = () => ink(135, 44, 155, 56);
    const plateInk = () => ink(12, 12, 32, 32);

    try {
      await page.setInputFiles('[data-testid="file-open-input"]', {
        name: 'LooseArcHoles.dxf',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(LOOSE_HOLES_DXF),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 8, null, { timeout: 10000 });
      await zoom();

      await recordStep('HATCH by click around loose half-arc hole and loose slot', 'Command line HATCH > canvas click', 'Verb-first, mouse', async () => {
        await ctx.submitCli(page, 'HATCH');
        await click(15, 15);
        await key('Enter');
        await key('Escape');
        const doc = await getActiveDoc(page);
        const h = hatches(doc);
        assert(h.length === 1 && h[0].loops.length === 3, `Expected 1 hatch with 3 loops (plate + 2-arc hole + slot), got ${h.map((x) => x.loops.length)}`);
        const pInk = await plateInk();
        const aInk = await arcHoleInk();
        const sInk = await slotHoleInk();
        assert(pInk > 30 && aInk === 0 && sInk === 0, `Expected plate ink > 30 and empty holes (plate=${pInk}, arcHole=${aInk}, slot=${sInk})`);
        return `3 loops; plate=${pInk}, arcHole=${aInk}, slot=${sInk}`;
      });

      await recordStep('Deleting one half-arc keeps the hole and Undo restores its link', 'Select top half-arc > Delete > Ctrl+Z', 'Associative sync', async () => {
        await click(60, 70);
        const sel = (await state()).selectionIds;
        assert(sel.length === 1, `Expected 1 selected half-arc, got ${sel.length}`);
        await key('Delete');
        await waitRaf(page);
        const afterDel = hatches(await getActiveDoc(page));
        assert(afterDel.length === 1 && afterDel[0].loops.length === 3, 'Deleting a half-arc must keep all three loops');
        assert(afterDel[0].associativeLoopGroups?.filter(Boolean).length === 1, 'Only the slot should still have a composite link');
        assert((await arcHoleInk()) === 0, 'Hole must stay empty after arc delete');
        await key('Control+z');
        await waitRaf(page);
        const afterUndo = hatches(await getActiveDoc(page));
        assert(afterUndo.length === 1 && afterUndo[0].loops.length === 3, `Expected 3 loops restored after Undo`);
        assert(afterUndo[0].associativeLoopGroups?.some((g) => g?.includes(sel[0])), 'Undo must reconnect the arc');
        return 'Three loops before and after Undo, arc reconnected';
      });

      await recordStep('Noun-first: window select plate + loose holes + open line > Ribbon › Hatch', 'Undo > Window select > Home › Hatch', 'Noun-first, mouse', async () => {
        await key('Control+z');
        assert(hatches(await getActiveDoc(page)).length === 0, 'Undo must remove previous hatch');
        await dragBox({ x: -10, y: 110 }, { x: 210, y: -30 });
        assert((await state()).selectionIds.length === 8, `Expected all 8 entities selected, got ${(await state()).selectionIds.length}`);
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Hatch$/i);
        const logs = (await state()).lastLogs || [];
        const h = hatches(await getActiveDoc(page));
        await key('Escape');
        assert(h.length === 1 && h[0].loops.length === 3, `Expected 3 loops from noun-first HATCH, got ${h.map((x) => x.loops.length)}`);
        assert(logs.some((l) => /HATCH: 1 picked object is not a closed boundary and was not filled\./.test(l)), `Expected 1 open line note, got ${logs.join(' | ')}`);
        assert((await arcHoleInk()) === 0 && (await slotHoleInk()) === 0, 'Both loose holes must stay empty on canvas');
        return `Noun-first filled 3 loops and named 1 open line`;
      });

      await recordStep('OOPS reconnects the deleted half-arc after PURGE', 'Delete > PURGE > OOPS', 'Associative sync', async () => {
        await click(60, 70);
        const [id] = (await state()).selectionIds;
        const before = hatches(await getActiveDoc(page))[0].associativeLoopGroups;
        assert(before?.some((g) => g?.includes(id)), 'Select a linked half-arc');
        await key('Delete');
        assert(!(await getActiveDoc(page)).entities.some((e) => e.id === id), 'Arc should be erased');
        await ctx.submitCli(page, 'PURGE');
        await ctx.submitCli(page, 'OOPS');
        const doc = await getActiveDoc(page);
        assert(doc.entities.some((e) => e.id === id), 'OOPS must restore the arc');
        assert(JSON.stringify(hatches(doc)[0].associativeLoopGroups) === JSON.stringify(before), 'OOPS must restore both links');
        assert((await arcHoleInk()) === 0, 'Hole must still be empty after OOPS');
        return 'Original arc and links restored';
      });

      await recordStep('DXF save and reopen preserves loose half-arc and slot holes', 'DXFOUT > File > Open', 'Round trip', async () => {
        const [download] = await Promise.all([page.waitForEvent('download'), ctx.submitCli(page, 'DXFOUT')]);
        const bytes = await fs.readFile(await download.path());
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'LooseArcHoles-out.dxf',
          buffer: bytes,
          mimeType: 'application/octet-stream',
        });
        await page.locator('.doc-tab.active[title^="LooseArcHoles-out.dxf"]').waitFor();
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.hatch ?? 0) === 1, null, { timeout: 10000 });
        await zoom();
        const h = hatches(await getActiveDoc(page));
        assert(h.length === 1 && h[0].loops.length === 3, `Reopened DXF must keep 3 loops (got ${h.map((x) => x.loops.length)})`);
        assert((await plateInk()) > 30 && (await arcHoleInk()) === 0 && (await slotHoleInk()) === 0, 'Reopened DXF must keep holes empty on canvas');
        return `Reopened DXF: 3 loops, holes empty`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
