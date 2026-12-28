// Suite 08 · 8.G[dim_extension_arc] — maal-hjaelpebue-01. A radius and a diameter dimension on rounded RECTANG
// corners, placed with the mouse from the Ribbon with the value beside the corner, draw a thin extension arc from the
// arc's nearer end to the arrow. The arc is ink on the canvas, a click on it picks the dimension, it follows STRETCH,
// and a DXF save writes it into the dimension's own block (with its extent) so the reopened drawing shows it again.
// Only the system Save dialog is simulated (OPFS of this browser context). The drawing is drawn here (synthetic).
export default {
  id: 'dim_extension_arc',
  title: 'Radius and diameter dimensions beyond their arc draw an extension arc; it follows STRETCH and DXF save',
  commands: ['DIMRADIUS', 'DIMDIAMETER', 'STRETCH', 'SAVEAS', 'OPEN', 'AUDIT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => {
              const root = await navigator.storage.getDirectory();
              return root.getFileHandle(suggestedName, { create: true });
            },
          });
        });
        const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const click = async (x, y) => {
          const pt = await worldToPagePoint(page, x, y);
          await page.mouse.move(pt.x, pt.y);
          await waitRaf(page);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
        };
        const tool = async (tab, label, cmd) => {
          await key('Escape');
          await key('Escape');
          await clickRibbonTab(page, tab);
          await clickRibbonTool(page, label);
          assert((await state()).activeCommand?.name === cmd, `${label} did not start ${cmd}`);
        };
        const zoom = async () => {
          for (const input of ['ZOOM', 'W', '-20,-15', '150,95']) await submitCli(page, input);
          await key('Escape');
        };
        /** RGBA of the scene canvas pixel under a world point. */
        const pixel = (x, y) => page.evaluate(([wx, wy]) => {
          const s = window.__DESK2D_TEST__.worldToScreen(wx, wy, 0);
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          const rect = canvas.getBoundingClientRect();
          return Array.from(canvas.getContext('2d').getImageData(
            Math.round(s.x * canvas.width / rect.width), Math.round(s.y * canvas.height / rect.height), 1, 1).data);
        }, [x, y]);
        /** Ink anywhere in a 5×5 pixel square around a world point (a 1 px arc never lands exactly on one pixel). */
        const inkNear = (x, y) => page.evaluate(([wx, wy]) => {
          const s = window.__DESK2D_TEST__.worldToScreen(wx, wy, 0);
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          const rect = canvas.getBoundingClientRect();
          const px = Math.round(s.x * canvas.width / rect.width);
          const py = Math.round(s.y * canvas.height / rect.height);
          return Array.from(canvas.getContext('2d').getImageData(px - 2, py - 2, 5, 5).data);
        }, [x, y]);
        const differs = (sample, bg) => {
          for (let i = 0; i < sample.length; i += 4) {
            if (Math.abs(sample[i] - bg[0]) + Math.abs(sample[i + 1] - bg[1]) + Math.abs(sample[i + 2] - bg[2]) > 60) return true;
          }
          return false;
        };
        const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
        const polar = (c, r, a) => [c.x + r * Math.cos(a), c.y + r * Math.sin(a)];
        const deg = Math.PI / 180;
        // Top right corner arc: center (92,52), R8, 0°..90°. Top left: center (8,52), R8, 90°..180°.
        const TR = { x: 92, y: 52 };
        const TL = { x: 8, y: 52 };
        // Where the extension arcs must run: below the start of the right arc (value at -50°), and on both sides of the
        // left arc for the diameter (value at 45°, so its arrows sit at 45° and 225°).
        const rightExt = polar(TR, 8, -30 * deg);
        const leftExtA = polar(TL, 8, 60 * deg);
        const leftExtB = polar(TL, 8, 215 * deg);

        let bg;
        await recordStep('Radius and diameter beside a rounded corner', 'Ribbon > Annotate > Radius, Diameter (mouse)',
          `Verb-first, mouse, ${viewport.width}`, async () => {
            await ctx.startBlankViaRibbon(page);
            for (const input of ['RECTANG', 'F', '8', '0,0', '100,60']) await submitCli(page, input);
            await key('Escape');
            await zoom();
            // Sample the empty cell, not a grid intersection whose brightness varies with pixel alignment.
            bg = await pixel(63.5, 33.5);
            for (const [x, y] of [rightExt, leftExtA, leftExtB]) assert(!differs(await inkNear(x, y), bg), `No ink at (${x.toFixed(1)}, ${y.toFixed(1)}) before the dimensions`);
            await tool('Annotate', /^Radius$/i, 'DIMRADIUS');
            await click(...polar(TR, 8, 45 * deg));
            await click(...polar(TR, 22, -50 * deg));
            await tool('Annotate', /^Diameter$/i, 'DIMDIAMETER');
            await click(...polar(TL, 8, 135 * deg));
            await click(...polar(TL, 20, 45 * deg));
            await key('Escape');
            const [r, d] = await dims();
            assert(r?.dimType === 'radius' && d?.dimType === 'diameter', 'Expected a radius and a diameter dimension');
            assert(r.arcExtent && d.arcExtent, `Both dimensions must know the arc they measure (got ${JSON.stringify([r.arcExtent, d.arcExtent])})`);
            await waitRaf(page);
            for (const [x, y] of [rightExt, leftExtA, leftExtB]) {
              assert(differs(await inkNear(x, y), bg), `Extension arc must be drawn at (${x.toFixed(1)}, ${y.toFixed(1)})`);
            }
            return 'R8 and Ø16 with the value beside the corner: extension arcs drawn below the right arc and on both sides of the left arc';
          });

        await recordStep('A click on the extension arc picks the dimension', 'Click on the thin arc', `Mouse, ${viewport.width}`, async () => {
          await key('Escape');
          await click(...rightExt);
          const s = await state();
          const [r] = await dims();
          assert(s.selectionIds.length === 1 && s.selectionIds[0] === r.id, `The click must select the radius dimension (got ${JSON.stringify(s.selectionIds)})`);
          await key('Escape');
          return 'One click on the arc selects the radius dimension, not the rectangle';
        });

        await recordStep('STRETCH the right side', 'Type STRETCH, crossing window by 2 clicks, base 0,0, second point 20,0',
          `The arc and its extension follow (${viewport.width})`, async () => {
            const entities = async () => JSON.stringify((await getActiveDoc(page)).entities);
            const beforeStretch = await entities();
            const depth = (await state()).undoDepth;
            const [oldR, oldD] = await dims();
            await submitCli(page, 'STRETCH');
            await click(85, 70);
            await click(103, -5); // Leave the value outside the window.
            // The crossing window may leave STRETCH asking for more objects: Enter ends the selection.
            if (!/base point/i.test((await state()).activeCommand?.prompt ?? '')) await key('Enter');
            assert(/base point/i.test((await state()).activeCommand?.prompt ?? ''), `STRETCH must ask for the base point (got ${(await state()).activeCommand?.prompt})`);
            await submitCli(page, '0,0');
            await submitCli(page, '20,0');
            await key('Escape');
            const [r] = await dims();
            const rad = Math.hypot(r.p2.x - r.p1.x, r.p2.y - r.p1.y);
            assert(Math.abs(r.p1.x - 112) < 1e-6 && Math.abs(rad - 8) < 1e-6, `The radius must follow the corner to (112,52) R8 (got ${r.p1.x}, R${rad})`);
            assert(Math.abs(r.arcExtent.start) < 1e-6 && Math.abs(r.arcExtent.end - Math.PI / 2) < 1e-6, `Arc extent stays 0..90° (got ${JSON.stringify(r.arcExtent)})`);
            await waitRaf(page);
            const moved = polar({ x: 112, y: 52 }, 8, -30 * deg);
            assert(differs(await inkNear(...moved), bg), 'The extension arc must move with the corner');
            assert(!differs(await inkNear(...rightExt), bg), 'No extension arc left at the old place');
            assert(Math.abs(r.textPos.x - oldR.textPos.x - 20) < 1e-6 && r.textPos.y === oldR.textPos.y, 'R8 must follow the corner');
            assert(JSON.stringify((await dims())[1]) === JSON.stringify(oldD), 'The opposite diameter must not move');
            const afterStretch = await entities();
            assert((await state()).undoDepth === depth + 1, 'Stretch must be a single edit');
            await key('Control+z');
            assert(await entities() === beforeStretch, 'One Undo must restore the plate, both values and their links');
            await key('Control+y');
            assert(await entities() === afterStretch, 'Redo must restore the whole stretch');
            return 'The radius follows to R8 at (112,52); the extension arc moves with it and leaves nothing behind';
          });

        await recordStep('DXF save and reopen', 'Save As (DXF) > Open', `The reopened drawing shows the arcs (${viewport.width})`, async () => {
          const file = `dim-extension-arc-${viewport.width}.dxf`;
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill(file.replace(/\.dxf$/, ''));
          await page.getByTestId('save-as-fmt-dxf').click();
          await page.getByTestId('save-as-confirm-btn').click();
          await page.locator(`.doc-tab.active[title^="${file}"]:not([title*="*"])`).waitFor({ timeout: 10000 });
          const bytes = await page.evaluate(async (n) => {
            const root = await navigator.storage.getDirectory();
            return Array.from(new Uint8Array(await (await (await root.getFileHandle(n)).getFile()).arrayBuffer()));
          }, file);
          const text = Buffer.from(bytes).toString('utf8');
          assert((text.match(/\r?\nARC_EXT\r?\n/g) ?? []).length === 2, 'Both dimensions must carry their arc extent');
          // One chunk per BLOCK; a dimension's own block is named *D<n> (as in radialArcExtension.test.ts).
          const own = text.split(/\n0\r?\nBLOCK\r?\n/).slice(1).map((b) => b.split(/\n0\r?\nENDBLK\r?\n/)[0]);
          const anon = own.filter((b) => /\n2\r?\n\*D\d+\r?\n/.test(b));
          const arcsIn = anon.map((b) => (b.match(/\n0\r?\nARC\r?\n/g) ?? []).length).sort();
          assert(JSON.stringify(arcsIn) === JSON.stringify([1, 2]), `The dimension blocks must hold 1 and 2 arcs (got ${JSON.stringify(arcsIn)})`);
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name: `reopened-${file}`, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
          await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n),
            `reopened-${file}`, { timeout: 15000 });
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 3, null, { timeout: 8000 });
          await zoom();
          const all = await dims();
          assert(all.length === 2 && all.every((d) => d.arcExtent), 'The reopened dimensions are still two real dimensions with their arc extent');
          await submitCli(page, 'AUDIT');
          const audit = ((await state()).lastLogs || []).join(' | ');
          assert(/AUDIT: Checked 3 objects\. Found 0 errors, repaired 0\./.test(audit), `AUDIT must find nothing in the reopened DXF (got ${audit})`);
          await key('Escape');
          await waitRaf(page);
          for (const [x, y] of [polar({ x: 112, y: 52 }, 8, -30 * deg), leftExtA, leftExtB]) {
            assert(differs(await inkNear(x, y), bg), `Reopened drawing must show the extension arc at (${x.toFixed(1)}, ${y.toFixed(1)})`);
          }
          return 'DXF: 2 dimensions with ARC_EXT, their blocks hold 1 and 2 arcs; reopened: still 2 dimensions with the arcs drawn, AUDIT finds 0 errors';
        });

        // Exercise the line break independently of STRETCH by placing the value inside the arc.
        await recordStep('Radius with the value inside the arc', 'Ribbon > Annotate > Radius (mouse)',
          `The line breaks around the value (${viewport.width})`, async () => {
            await ctx.startBlankViaRibbon(page);
            for (const input of ['RECTANG', 'F', '15', '0,0', '240,100']) await submitCli(page, input);
            await key('Escape');
            for (const input of ['ZOOM', 'W', '150,-20', '260,120']) await submitCli(page, input);
            await key('Escape');
            await tool('Annotate', /^Radius$/i, 'DIMRADIUS');
            await click(...polar({ x: 225, y: 15 }, 15, -45 * deg));
            await click(225, 8);
            await key('Escape');
            const [r] = await dims();
            assert(r?.dimType === 'radius', 'Expected the radius dimension');
            for (const input of ['ZOOM', 'W', '205,-2', '245,22']) await submitCli(page, input);
            await key('Escape');
            await waitRaf(page);
            // Empty canvas left of the value, off the grid lines (the right side may be under the layer panel).
            const bgHere = await pixel(211.3, 17.7);
            // Text 2.5: baseline 0.875 above the value's point, capitals 2.625 high, DIMGAP 0.625 around them.
            const tp = r.textPos;
            const onLine = (y) => [r.p1.x + ((tp.x - r.p1.x) * (y - r.p1.y)) / (tp.y - r.p1.y), y];
            const base = tp.y + 0.875;
            const gapAbove = onLine(base + 2.625 + 0.31);
            const gapBelow = onLine(base - 0.31);
            const lineAbove = onLine(base + 2.625 + 0.625 + 1.2);
            const lineBelow = onLine(base - 0.625 - 3);
            for (const [x, y] of [gapAbove, gapBelow]) {
              assert(!differs(await inkNear(x, y), bgHere), `The radius line must stop DIMGAP short of the value: ink at (${x.toFixed(2)}, ${y.toFixed(2)})`);
            }
            for (const [x, y] of [lineAbove, lineBelow]) {
              assert(differs(await inkNear(x, y), bgHere), `The radius line must go on beyond the value at (${x.toFixed(2)}, ${y.toFixed(2)})`);
            }
            return 'R15.00 inside the arc; the line stops DIMGAP above and below the digits and goes on to the centre and the arrow';
          });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
  },
};
