// Suite 08 · 8.G[symbol_library] — Symbol Library & Smart Domain Tools (L3 mouse-first workflows).
//
// Covers every command of the group (TOOLPALETTES, WALLOPENING, ROOMTAG, WIRECONNECT, AUTOWIRENUM,
// WIREREPORT) along the 7 points of ./README.md, using the group's review checklist as test cases:
// palette search, unit-aware scale (mm/cm/m), ghost + OSNAP + R/F + multi-stamp + Esc + Undo, door
// Properties (Flip Hinge Side, Door Width), MLINE + LINE wall openings (centred, MOVE follows, delete
// closes, Undo), ROOMTAG on an L-shaped room with a column (area checked), WIRECONNECT pin to pin,
// MOVE/ROTATE re-routing, delete + redraw without duplicate numbers, AUTOWIRENUM, WIREREPORT > 6 wires,
// duplicate designators, wire table placed on the canvas, delete symbol -> wire gone, .f2d + DXF round trip.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const ptNear = (p, q, tol = 1e-6) => near(p.x, q.x, tol) && near(p.y, q.y, tol);

export default {
  id: 'symbol_library',
  title: 'Symbol Library & Smart Domain Tools: palette, wall openings, room tags, wires & wire list',
  commands: ['STDPART', 'TOOLPALETTES', 'SCALEBAR', 'NORTHARROW', 'WALLOPENING', 'ROOMTAG', 'MAKERAIL', 'WIRECONNECT', 'AUTOWIRENUM', 'WIREREPORT'],

  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const width = Number(process.env.SYMBOL_VIEWPORT_WIDTH);
    const viewport = width === 1280 ? { width, height: 720 } : width === 1920 ? { width, height: 1080 } : undefined;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
    const captureDir = process.env.SYMBOL_CAPTURE_DIR;
    const capture = async (command) => {
      const prompt = page.locator('.canvas-command-banner .cmd-prompt:visible').first();
      if (await prompt.count()) {
        const fitsCanvas = await prompt.evaluate((node) => {
          const banner = node.closest('.canvas-command-banner');
          const canvas = node.closest('[data-testid="cad-viewport"]').getBoundingClientRect();
          const box = banner.getBoundingClientRect();
          return box.left >= canvas.left && box.right <= canvas.right && banner.scrollWidth <= banner.clientWidth;
        });
        assert(fitsCanvas, `${command}: command prompt is clipped by the canvas`);
      }
      if (!captureDir) return;
      const dir = path.join(captureDir, String(page.viewportSize().width));
      fs.mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `${command}.png`) });
    };

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const activeName = async () => (await summary()).activeCommand?.name ?? null;
    const lastLogs = async (n = 6) => ((await summary()).lastLogs || []).slice(-n).join('\n');
    const moveWorld = async (wx, wy) => {
      const p = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      return p;
    };
    // A world click must land on the drawing itself. Below 1440 px the Properties drawer and other side panels
    // float over the canvas, so name what covers the point instead of failing later with a missing result.
    const assertOnCanvas = async (p, wx, wy) => {
      const cover = await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        if (el?.tagName === 'CANVAS' && el.closest('[data-testid="cad-viewport"]')) return null;
        const owner = el?.closest('[aria-label], [data-testid]');
        return owner ? owner.getAttribute('aria-label') || owner.getAttribute('data-testid') : el ? el.tagName : 'nothing';
      }, p);
      assert(!cover, `Click at world (${wx}, ${wy}) is covered by "${cover}" at ${page.viewportSize().width} px, not the drawing`);
    };
    const clickWorld = async (wx, wy, modifiers) => {
      const p = await moveWorld(wx, wy);
      await assertOnCanvas(p, wx, wy);
      if (modifiers) await page.keyboard.down(modifiers);
      await page.mouse.click(p.x, p.y);
      if (modifiers) await page.keyboard.up(modifiers);
      await waitRaf(page);
    };
    const esc = async () => {
      await page.mouse.move(5, 5);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const undo = async () => {
      await page.mouse.move(5, 5);
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };
    const zoomWindow = async (x1, y1, x2, y2) => {
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, `${x1},${y1}`);
      await submitCli(page, `${x2},${y2}`);
      await waitRaf(page);
    };
    const inserts = (doc) => doc.entities.filter((e) => e.type === 'insert');
    // A point on a (rotation 0) door's 90° swing arc — where a user clicks to select the door
    const onArc = (ins) => ({ x: ins.position.x + 90 * Math.abs(ins.scaleX) * Math.cos(Math.PI / 3), y: ins.position.y + 90 * Math.abs(ins.scaleY) * Math.sin(Math.PI / 3) });
    const byId = (doc, id) => doc.entities.find((e) => e.id === id);
    const pinWorld = (doc, ins, pinId) => {
      const pin = doc.blocks[ins.blockName].connectionPins.find((p) => p.id === pinId);
      const lx = pin.position.x * ins.scaleX;
      const ly = pin.position.y * ins.scaleY;
      const c = Math.cos(ins.rotation || 0);
      const s = Math.sin(ins.rotation || 0);
      return { x: ins.position.x + lx * c - ly * s, y: ins.position.y + lx * s + ly * c };
    };
    const ghostPixels = () =>
      page.evaluate(() => {
        const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
        if (!ov) return 0;
        const d = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 16) if (d[i] > 20) n++;
        return n;
      });
    // Sample the painted scene separately from cursor, pin markers and ghost overlays.
    const scene = page.getByTestId('cad-scene-canvas');
    const sceneSnapshot = () => scene.evaluateHandle((canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
    const changedScenePixels = async (before, position, radius = 16) => {
      const point = position ? await worldToPagePoint(page, position.x, position.y) : null;
      try {
        return await scene.evaluate((canvas, { before, point, radius }) => {
          const box = canvas.getBoundingClientRect();
          const dx = canvas.width / box.width, dy = canvas.height / box.height;
          const x = point ? Math.floor((point.x - box.left) * dx) : 0;
          const y = point ? Math.floor((point.y - box.top) * dy) : 0;
          const left = point ? Math.max(0, x - Math.round(radius * dx)) : 0;
          const top = point ? Math.max(0, y - Math.round(radius * dy)) : 0;
          const right = point ? Math.min(canvas.width, x + Math.round(radius * dx)) : canvas.width;
          // A command dock height change keeps the top of the drawing fixed.
          // Compare a local sample within both canvases, even when their heights differ.
          const bottom = point ? Math.min(canvas.height, before.height, y + Math.round(radius * dy)) : canvas.height;
          if (left >= right || top >= bottom || before.width !== canvas.width || (!point && before.height !== canvas.height)) return 0;
          const w = right - left;
          const after = canvas.getContext('2d').getImageData(left, top, w, bottom - top).data;
          let changed = 0;
          for (let row = top; row < bottom; row++) {
            for (let col = left; col < right; col++) {
              const a = ((row - top) * w + col - left) * 4;
              const b = (row * before.width + col) * 4;
              if (Math.abs(after[a] - before.data[b]) + Math.abs(after[a + 1] - before.data[b + 1]) + Math.abs(after[a + 2] - before.data[b + 2]) > 48) changed++;
            }
          }
          return changed;
        }, { before, point, radius });
      } finally {
        await before.dispose();
      }
    };
    const openPalette = async () => {
      await clickRibbonTab(page, 'Insert');
      await clickRibbonTool(page, /^Symbol Library$/i);
      await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
    };
    const pickTile = async (id) => {
      // The palette reopens on "Recent"; like a user, switch to All to find any symbol
      await page.locator('[data-testid="symbol-search-input"]').fill('');
      if ((await page.locator(`[data-testid="symbol-place-${id}"]`).count()) === 0) await page.locator('[data-testid="symbol-cat-All"]').click();
      await page.locator(`[data-testid="symbol-place-${id}"]`).first().click();
      await waitRaf(page);
    };
    const closePalette = () => page.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
    const drawingUnits = page.locator('.modal-card').getByRole('combobox', { name: 'Units', exact: true });
    const setUnits = async (unit) => {
      await submitCli(page, 'UNITS');
      await page.waitForSelector('.modal-card', { timeout: 3000 });
      await drawingUnits.selectOption(unit);
      await page.locator('.modal-card .modal-footer .btn-primary').last().click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    };
    // Wall Opening and Room Area Tag sit in Home › Floor Plan; the wire tools stay in Annotate › Wiring.
    const annotateTool = async (label) => {
      if (/Wall Opening|Room Area Tag/.test(String(label))) {
        await clickRibbonTab(page, 'Home');
        const tool = page.getByTestId('ribbon-group-floor-plan').locator('.cad-tool-btn', { hasText: label }).first();
        await tool.waitFor({ state: 'visible', timeout: 4000 });
        await tool.click();
        await waitRaf(page);
        return;
      }
      await clickRibbonTab(page, 'Annotate');
      const more = page.getByTestId('ribbon-rooms-wiring-more');
      if (await more.isVisible()) await more.click();
      await clickRibbonTool(page, label);
    };

    try {
      await recordStep('Steel sections (STDPART)', 'Insert -> Parts & Steel', 'Snap, rotate, stamp, undo and redo', async () => {
        await startBlankViaRibbon(page);
        for (const input of ['LINE', '-250,0', '0,0', '']) await submitCli(page, input);
        await zoomWindow(-450, -300, 650, 300);
        await esc();
        const choose = async (family, size) => {
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Parts & Steel$/);
          const dialog = page.locator('[role="dialog"]').filter({ has: page.getByTestId('stdpart-place-canvas-btn') });
          await dialog.getByLabel('Part Type').selectOption(family);
          await dialog.getByLabel('Section size (mm)').selectOption(size);
          await waitRaf(page);
          assert((await dialog.innerText()).includes(family + ' ' + size), 'Missing steel designation');
          assert(await dialog.locator('svg path[d*=" A "]').count() > 0, 'No curved section preview');
          await dialog.getByTestId('stdpart-place-canvas-btn').click();
          await waitRaf(page);
          assert(await activeName() === 'PLACEBLOCK', 'Placement did not start');
        };
        await choose('HEA', '200');
        await moveWorld(50, 50);
        assert(await ghostPixels() > 25, 'Missing section ghost');
        const before = await sceneSnapshot();
        const end = await worldToPagePoint(page, 0, 0);
        await page.mouse.move(end.x + 3, end.y - 2);
        await waitRaf(page);
        await page.mouse.click(end.x + 3, end.y - 2);
        await waitRaf(page);
        assert(await changedScenePixels(before, { x: 0, y: 95 }) > 10, 'Missing top flange');
        await moveWorld(300, 0);
        await page.keyboard.press('r');
        await waitRaf(page);
        await clickWorld(300, 0);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const parts = inserts(await getActiveDoc(page));
        assert(parts.length === 2 && parts[0].blockName === 'HEA_200_EN10365' && parts[0].blockName === parts[1].blockName, 'Wrong blocks');
        assert(ptNear(parts[0].position, { x: 0, y: 0 }) && near(parts[1].rotation, Math.PI / 2), 'Snap or rotation failed');
        assert(!await activeName(), 'Enter did not finish stamping');
        await undo();
        assert(inserts(await getActiveDoc(page)).length === 1, 'Undo must remove one stamp');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        assert(inserts(await getActiveDoc(page)).length === 2, 'Redo must restore the second stamp');
        await clickWorld(-175, 0);
        assert((await summary()).selectionIds.length === 1, 'Select the original line first');
        await choose('RHS', '100x50x5');
        await clickWorld(150, 150);
        await esc();
        const doc = await getActiveDoc(page);
        assert(!await activeName() && inserts(doc).length === 3 && doc.entities.some(e => e.type === 'line'), 'Noun-first placement lost geometry');
        assert(doc.blocks[inserts(doc)[2].blockName].entities.length === 2, 'Missing hollow bore');
      });

      // ------------------------------------------------------------------------------------------
      await recordStep('Site plan', 'Insert -> Symbol Library', 'Parking row, north arrow and scale bar', async () => {
        await startBlankViaRibbon(page);
        await zoomWindow(-10000, -7000, 18000, 12000);
        await openPalette();
        await page.getByTestId('symbol-cat-Site').click();
        await page.getByTestId('site-count').fill('3');
        await page.getByTestId('site-count').press('Tab');
        await pickTile('SITE-PARKING');
        await clickWorld(0, 0);
        await esc();
        assert(inserts(await getActiveDoc(page)).some(e => e.blockName === 'SITE-PARKING-3'), 'Parking row missing');
        await closePalette();
        for (const [label, command, x] of [[/^North arrow$/i, 'NORTHARROW', -5000], [/^Scale bar$/i, 'SCALEBAR', 0]]) {
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, label);
          await moveWorld(x, -3500);
          await capture(command);
          await clickWorld(x, -3500);
          await esc();
          await closePalette();
        }
        const rows = inserts(await getActiveDoc(page));
        assert(rows.some(e => e.blockName === 'NORTH-ARROW') && rows.some(e => e.blockName.startsWith('D2D-SCALE-')), 'Annotations missing');
      });

      // 1. TOOLPALETTES: search, verb/noun-first, ghost + OSNAP, R/F, multi-stamp, Esc, Undo, units
      // ------------------------------------------------------------------------------------------
      await recordStep('Symbol Library (TOOLPALETTES)', 'Ribbon Insert -> Symbol Library', 'Verb-First + Canvas-First stamping', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '3000,0');
        await submitCli(page, '');
        await zoomWindow(-500, -1500, 4000, 1500);
        await esc();
        assert((await summary()).selectionIds.length === 0, 'Expected 0 selection before verb-first palette');

        await openPalette();
        assert((await page.locator('.modal-card').count()) === 0, 'Symbol Library must be a docked palette, not a blocking modal');
        assert(
          await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'symbol-search-input'),
          'Palette search is not focused on open',
        );

        // Search ("door", "window", "plc", "m10") gives what a user expects
        const search = page.locator('[data-testid="symbol-search-input"]');
        const tileIds = () => page.locator('[data-testid^="symbol-place-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
        await search.fill('door');
        await waitRaf(page);
        const doorIds = await tileIds();
        const firstOther = doorIds.findIndex((t) => !/DOOR/i.test(t));
        assert(
          doorIds.filter((t) => /DOOR/i.test(t)).length >= 3 && (firstOther < 0 || doorIds.slice(firstOther).every((t) => !/DOOR/i.test(t))) && !doorIds.some((t) => /PLANT/i.test(t)),
          `Search "door" should list doors first and never "indoor plant": ${doorIds.join(',')}`,
        );
        await search.fill('window');
        await waitRaf(page);
        const winIds = await tileIds();
        assert(winIds.length >= 1 && /WINDOW/i.test(winIds[0]), `Search "window" returned ${winIds.join(',')}`);
        for (const q of ['plc', 'm10']) {
          await search.fill(q);
          await waitRaf(page);
          const txt = await page.locator('[data-testid="symbol-grid"]').innerText().catch(() => '');
          assert((await tileIds()).length >= 1 && new RegExp(q, 'i').test(txt), `Search "${q}" found nothing useful: ${txt.slice(0, 120)}`);
        }
        await page.getByTestId('symbol-cat-Plumbing').click();
        await search.fill('NF');
        for (const id of ['CONTACT-NC', 'PUSHBUTTON-NC']) {
          assert(await page.getByTestId('symbol-place-ELEC-' + id).isVisible(), 'Search hid ' + id + ' outside Electrical');
        }
        await search.fill('HPFI');
        assert(await page.getByTestId('symbol-place-ELEC-RCD').isVisible(), 'Missing residual current device');
        for (const word of ['ruhed', 'Ra', 'rugosità', '粗糙度']) {
          await search.fill(word);
          await waitRaf(page);
          assert((await tileIds()).filter(id => id.startsWith('symbol-place-SURFACE-FINISH')).length === 3, word);
        }
        await search.fill('Schweiß');
        await waitRaf(page);
        assert((await tileIds()).includes('symbol-place-WELD-FILLET'), 'Missing fillet weld');
        // Actionable empty result
        await search.fill('zzqx');
        await waitRaf(page);
        assert(await page.locator('[data-testid="symbol-empty-state"]').isVisible(), 'No empty-state for a search without hits');
        await page.locator('[data-testid="symbol-empty-state"] button', { hasText: /Clear search/i }).click();
        await waitRaf(page);
        assert((await tileIds()).length >= 60, 'Clear search did not bring the symbols back');

        // Verb-first: tile -> PLACEBLOCK with a live ghost under the cursor
        await pickTile('DOOR-SINGLE-90');
        assert((await activeName()) === 'PLACEBLOCK', 'Clicking a tile did not start placing');
        await moveWorld(1500, 800);
        const ghost = await ghostPixels();
        assert(ghost > 25, `No ghost preview under the cursor (${ghost} px)`);
        await capture('TOOLPALETTES');

        // OSNAP: a click 4 px off the line end lands exactly on (3000,0); mm drawing -> 90 cm door scaled x10
        const beforeStamp = await sceneSnapshot();
        const endPx = await worldToPagePoint(page, 3000, 0);
        await page.mouse.move(endPx.x + 4, endPx.y - 3);
        await waitRaf(page);
        await page.mouse.click(endPx.x + 4, endPx.y - 3);
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        let ins = inserts(doc);
        assert(ins.length === 1 && ptNear(ins[0].position, { x: 3000, y: 0 }, 1e-6), `OSNAP endpoint missed: ${JSON.stringify(ins[0]?.position)}`);
        assert(near(Math.abs(ins[0].scaleX), 10) && near(Math.abs(ins[0].scaleY), 10), `Door not real size in mm: scale ${ins[0].scaleX}`);
        assert(await changedScenePixels(beforeStamp, { x: 3450, y: 780 }, 22) > 10, 'Stamped door swing was not painted');
        await capture('TOOLPALETTES-stamped');

        // R rotates 90°, F flips; continuous stamping
        await moveWorld(1000, -800);
        await page.keyboard.press('r');
        await waitRaf(page);
        await clickWorld(1000, -800);
        await page.keyboard.press('f');
        await waitRaf(page);
        // Abandon an unfinished word with a click. Only the deliberate flip survives.
        await page.keyboard.type('fro');
        await waitRaf(page);
        const cli = page.getByTestId('cli-input');
        assert(/^fro$/i.test(await cli.inputValue()), 'Expected an editable FRO draft');
        await clickWorld(2200, -800);
        assert(await cli.inputValue() === '', 'Click left a stale placement draft');
        doc = await getActiveDoc(page);
        ins = inserts(doc);
        assert(ins.length === 3, `Expected 3 stamps, got ${ins.length}`);
        assert(near(ins[1].rotation, Math.PI / 2, 1e-6), `R did not rotate 90°: ${ins[1].rotation}`);
        assert(ins[2].scaleX < 0 || ins[2].scaleY < 0, 'F did not flip the symbol');
        assert(near(ins[2].rotation, ins[1].rotation, 1e-6), 'The R in an abandoned FRO rotated the stamp');

        // R acts immediately. O alone is also a valid command, so the editable draft must not undo R.
        const rotBefore = (await summary()).activeCommand;
        await page.keyboard.press('r');
        await page.keyboard.press('o');
        await waitRaf(page);
        const cliVal = await page.locator('[data-testid="cli-input"]').inputValue();
        assert(/^RO/i.test(cliVal), `Typed "RO" while placing did not reach the command line: "${cliVal}"`);
        const pb = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand);
        assert(pb?.name === 'PLACEBLOCK' && pb.prompt !== rotBefore.prompt, `R was undone before submission: ${pb?.prompt}`);
        await page.locator('[data-testid="cli-input"]').fill('');
        await waitRaf(page);
        assert((await summary()).activeCommand?.prompt === rotBefore.prompt, 'Erasing the draft must remove its rotation');

        // Esc finishes without orphans; palette stays docked
        const beforeEsc = (await summary()).lastLogs.at(-1);
        await page.keyboard.type('fro');
        await waitRaf(page);
        await esc();
        const afterEsc = (await summary()).lastLogs;
        assert(beforeEsc && afterEsc.at(-2) === beforeEsc, 'Esc left temporary placement keys in history');
        assert((await activeName()) === null, 'Esc did not finish placing');
        assert(await page.locator('[data-testid="symbol-palette"]').isVisible(), 'Palette closed on the first Esc');
        doc = await getActiveDoc(page);
        assert(inserts(doc).length === 3, `Esc left orphans or removed stamps: ${inserts(doc).length}`);
        assert((await summary()).selectionIds.length === 0, 'Last stamp stayed selected after Esc');

        // Undo: one Ctrl+Z removes exactly the last stamp
        await undo();
        doc = await getActiveDoc(page);
        assert(inserts(doc).length === 2, `Ctrl+Z should remove only the last stamp, now ${inserts(doc).length}`);

        // Noun-first: with the LINE selected, stamping never changes the selected object
        await clickWorld(700, 0);
        const sel = (await summary()).selectionIds;
        assert(sel.length === 1, `Could not select the line (${sel.length})`);
        const lineBefore = byId(doc, sel[0]);
        await pickTile('WINDOW-120');
        await clickWorld(1500, 1000);
        await esc();
        doc = await getActiveDoc(page);
        assert(JSON.stringify(byId(doc, sel[0])) === JSON.stringify(lineBefore), 'Stamping changed the selected line');
        assert(inserts(doc).length === 3, 'Noun-first stamp missing');

        // Unit-aware scale: cm -> 1, m -> 0.01 (90 cm door is always 90 cm)
        for (const [unit, expect] of [['cm', 1], ['m', 0.01]]) {
          await setUnits(unit);
          const chip = await page.locator('[data-testid="symbol-drawing-units"]').innerText();
          assert(chip.includes(unit), `Palette does not show drawing units ${unit}: ${chip}`);
          const n0 = inserts(await getActiveDoc(page)).length;
          await pickTile('DOOR-SINGLE-90');
          await clickWorld(500 + n0 * 300, -1200);
          await esc();
          const last = inserts(await getActiveDoc(page)).at(-1);
          assert(near(Math.abs(last.scaleX), expect, 1e-9), `Door in a ${unit} drawing has scale ${last.scaleX}, expected ${expect}`);
        }
        await setUnits('mm');
        return 'search door/window/plc/m10 + empty state; ghost; OSNAP endpoint; R/F; "RO" typed reaches CLI; Esc 0 orphans; 1 Undo = 1 stamp; noun-first safe; mm/cm/m scale 10/1/0.01';
      });

      // ------------------------------------------------------------------------------------------
      // 2. Door Properties (Dynamic Block): Flip Hinge Side + Door Width in real units
      // ------------------------------------------------------------------------------------------
      await recordStep('Door Properties (Flip Hinge Side, Door Width)', 'Select door -> Properties', 'Noun-First edit', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'MLINE');
        await submitCli(page, 'W');
        await submitCli(page, '150');
        for (const p of ['0,0', '6000,0', '6000,4000', '0,4000']) await submitCli(page, p);
        await submitCli(page, 'C');
        await waitRaf(page);
        await zoomWindow(-500, -1500, 4500, 1500);
        await esc();
        await openPalette();
        await pickTile('DOOR-SINGLE-90');
        await clickWorld(1500, 40);
        await esc();
        await closePalette();
        // The door has already cut its opening in the placement step.
        let doc = await getActiveDoc(page);
        const door = inserts(doc)[0];
        const wall = doc.entities.find((e) => e.type === 'mline');
        assert(wall.openings?.length === 1, 'Door not set into the wall for the Properties test');
        const w0 = wall.openings[0].width;

        { const p = onArc(byId(doc, door.id)); await clickWorld(p.x, p.y); } // on the swing arc
        if (!(await page.locator('.cad-dock-panel.left-dock').isVisible().catch(() => false))) {
          await page.keyboard.press('Control+1');
          await waitRaf(page);
        }
        const props = page.locator('.cad-dock-panel.left-dock');
        await props.waitFor({ state: 'visible', timeout: 3000 });
        const widthInput = props.locator('.prop-row', { hasText: /Door Width \(mm\)/ }).locator('input');
        assert((await widthInput.count()) === 1, 'Door Width field missing in Properties');
        const shown = Number(await widthInput.inputValue());
        assert(near(shown, 900, 1e-6), `Door Width should show the real width 900 mm, shows ${shown}`);
        await widthInput.fill('800');
        await widthInput.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        const d1 = byId(doc, door.id);
        assert(near(d1.dynamicValues?.stretchX ?? 0, -10, 1e-9), `Door Width 800 stored wrongly: ${JSON.stringify(d1.dynamicValues)}`);
        const w1 = doc.entities.find((e) => e.type === 'mline').openings[0].width;
        assert(near(w0 - w1, 100, 1e-6), `Wall opening did not follow the narrower door: ${w0} -> ${w1}`);

        const flip = props.locator('.prop-row', { hasText: /Flip Hinge Side/ }).locator('input[type="checkbox"]');
        await flip.check();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(byId(doc, door.id).dynamicValues?.flipX === true, 'Flip Hinge Side did not flip the door');
        assert(doc.entities.find((e) => e.type === 'mline').openings.length === 1, 'Flipping the door lost its wall opening');
        await undo();
        doc = await getActiveDoc(page);
        assert(!byId(doc, door.id).dynamicValues?.flipX, 'One Undo did not revert the flip');
        await esc();
        // Done with Properties: close it like a user. Below 1440 px it is a drawer over the left of the canvas.
        await props.getByRole('button', { name: 'Close Properties', exact: true }).click();
        await props.waitFor({ state: 'hidden', timeout: 3000 });
        await waitRaf(page);
        return `Door Width shows 900 mm, 800 -> stretch -10 and opening ${w0}->${w1}; Flip Hinge Side + Undo`;
      });

      // ------------------------------------------------------------------------------------------
      // 3. WALLOPENING: verb-first, errors, Undo, noun-first, MOVE follows, delete closes, LINE walls
      // ------------------------------------------------------------------------------------------
      await recordStep('Wall Opening (WALLOPENING)', 'Ribbon Home -> Floor Plan -> Wall Opening', 'Verb-First + Noun-First', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'MLINE');
        await submitCli(page, 'W');
        await submitCli(page, '150');
        for (const p of ['0,0', '6000,0', '6000,4000', '0,4000']) await submitCli(page, p);
        await submitCli(page, 'C');
        // LINE wall (two faces) below the MLINE room
        await submitCli(page, 'LINE');
        await submitCli(page, '0,-3000');
        await submitCli(page, '6000,-3000');
        await submitCli(page, '');
        await submitCli(page, 'LINE');
        await submitCli(page, '0,-2850');
        await submitCli(page, '6000,-2850');
        await submitCli(page, '');
        await zoomWindow(-500, -3700, 6500, 2200);
        await esc();
        await openPalette();
        await pickTile('DOOR-SINGLE-90');
        await clickWorld(1000, 155); // D1 outside the wall: the manual tool must still work
        await clickWorld(3500, -155); // D2 outside for noun-first
        await clickWorld(2000, -2925); // D3 in the LINE wall
        await pickTile('SOFA-3SEAT');
        await clickWorld(3800, 450);
        await esc();
        await closePalette();
        let doc = await getActiveDoc(page);
        const [d1, d2, d3, sofa] = inserts(doc);
        const mline = () => doc.entities.find((e) => e.type === 'mline');

        // Verb-first with 0 selection: asks for a door
        await annotateTool(/^Wall Opening$/i);
        let st = (await summary()).activeCommand;
        assert(st?.name === 'WALLOPENING' && /door\/window/i.test(st.prompt), `Verb-first prompt wrong: ${st?.prompt}`);
        // Errors: empty space and a sofa give guidance, change nothing
        const n0 = (await getActiveDoc(page)).entities.length;
        await clickWorld(3000, -1500);
        assert(/Click a door\/window/i.test(await lastLogs(2)), `No guidance for an empty click: ${await lastLogs(2)}`);
        await clickWorld(sofa.position.x + 900, sofa.position.y + 670);
        assert(/not a door or window/i.test(await lastLogs(2)), `Sofa click not explained: ${await lastLogs(2)}`);
        assert((await getActiveDoc(page)).entities.length === n0, 'An invalid click changed the drawing');

        // One click on D1: wall found, door centred in the wall, opening jamb to jamb
        const beforeCut = await sceneSnapshot();
        await clickWorld(d1.position.x + 450, d1.position.y + 400);
        doc = await getActiveDoc(page);
        assert(mline().openings?.length === 1, 'Door click did not cut an MLINE opening');
        const d1a = byId(doc, d1.id);
        assert(near(d1a.position.y, 0, 1e-6), `Door not centred in the MLINE wall: y=${d1a.position.y}`);
        const op1 = mline().openings[0];
        assert(near(op1.offsetAlong, d1a.position.x + 450, 1e-6), `Opening not centred on the door: ${op1.offsetAlong} vs ${d1a.position.x + 450}`);
        assert(near(op1.width, 980, 1e-6), `Opening is not jamb to jamb (980 mm): ${op1.width}`);
        assert(await changedScenePixels(beforeCut, { x: d1a.position.x + 450, y: -75 }, 10) > 8, 'Wall face did not visibly open at the door');
        await capture('WALLOPENING');
        assert((await activeName()) === 'WALLOPENING', 'Tool did not stay active for the next door');
        await esc();
        await submitCli(page, 'DXFOUT');
        const warning = await page.getByTestId('confirm-dialog').innerText({ timeout: 5000 });
        assert(warning.includes('Walls with openings or joints are saved as fixed lines.'), `Missing wall opening warning: ${warning}`);
        const [cutWallDxf] = await Promise.all([
          page.waitForEvent('download', { timeout: 12000 }),
          page.getByRole('button', { name: 'Create DXF copy', exact: true }).click(),
        ]);
        // Undo: one step reverts cut + alignment
        await undo();
        doc = await getActiveDoc(page);
        assert(
          (mline().openings ?? []).length === 0 && ptNear(byId(doc, d1.id).position, d1.position, 1e-6),
          `One Undo did not revert the opening and alignment: openings=${(mline().openings ?? []).length} door=${JSON.stringify(byId(doc, d1.id).position)} was ${JSON.stringify(d1.position)}`,
        );

        // Noun-first: select D2, run the tool -> cut immediately
        { const p = onArc(byId(await getActiveDoc(page), d2.id)); await clickWorld(p.x, p.y); }
        assert((await summary()).selectionIds.includes(d2.id), `Could not select D2 at ${JSON.stringify(d2.position)} rot ${d2.rotation} sx ${d2.scaleX}: sel=${JSON.stringify((await summary()).selectionIds)} cmd=${await activeName()} logs=${await lastLogs(3)}`);
        await annotateTool(/^Wall Opening$/i);
        doc = await getActiveDoc(page);
        assert(mline().openings?.length === 1 && mline().openings[0].insertId === d2.id, 'Noun-first did not cut the selected door');
        await esc();

        // MOVE along the wall: the opening follows; ERASE: it closes
        await esc();
        { const p = onArc(byId(await getActiveDoc(page), d2.id)); await clickWorld(p.x, p.y); }
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '500,0');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        const moved = byId(doc, d2.id);
        assert(near(mline().openings[0].offsetAlong, moved.position.x + 450, 1e-6), `Opening did not follow MOVE: ${mline().openings[0].offsetAlong} vs ${moved.position.x + 450}`);
        await esc();
        { const p = onArc(moved); await clickWorld(p.x, p.y); }
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert((mline().openings ?? []).length === 0, 'Deleting the door did not close the opening');

        // LINE/PLINE wall: both faces cut, two square jambs (tagged), door centred
        await annotateTool(/^Wall Opening$/i);
        { const p = onArc(d3); await clickWorld(p.x, p.y); }
        await esc();
        doc = await getActiveDoc(page);
        const jambs = doc.entities.filter((e) => e.type === 'line' && e.wallJamb);
        assert(jambs.length === 2, `Expected 2 jamb lines in the LINE wall, got ${jambs.length}: ${await lastLogs(3)}`);
        assert(jambs.every((j) => near(j.p1.x, j.p2.x, 1e-6) && near(Math.abs(j.p1.y - j.p2.y), 150, 1e-6)), 'LINE-wall jambs are not square');
        assert(near(byId(doc, d3.id).position.y, -2925, 1e-6), 'Door not centred in the LINE wall');
        // Clicking it again explains instead of cutting twice
        await annotateTool(/^Wall Opening$/i);
        { const p = onArc(byId(doc, d3.id)); await clickWorld(p.x, p.y); }
        assert(/already has its opening/i.test(await lastLogs(2)), 'Second cut on the same door not explained');
        await esc();
        assert(doc.entities.filter((e) => e.type === 'line' && e.wallJamb).length === 2, 'Double cut added jambs');

        await startBlankViaRibbon(page);
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'wall-opening.dxf',
          mimeType: 'application/dxf',
          buffer: fs.readFileSync(await cutWallDxf.path()),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0, null, { timeout: 12000 });
        const exportedLines = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
        const left = op1.offsetAlong - op1.width / 2;
        const right = op1.offsetAlong + op1.width / 2;
        const matchesSegment = (p1, p2) => exportedLines.some((e) =>
          (ptNear(e.p1, p1, 0.001) && ptNear(e.p2, p2, 0.001)) || (ptNear(e.p1, p2, 0.001) && ptNear(e.p2, p1, 0.001)),
        );
        for (const x of [left, right]) {
          assert(matchesSegment({ x, y: -75 }, { x, y: 75 }), `Reopened DXF lost square jamb at x=${x}`);
        }
        for (const y of [-75, 75]) {
          const face = exportedLines.filter((e) => near(e.p1.y, y, 0.001) && near(e.p2.y, y, 0.001));
          assert(face.some((e) => near(Math.max(e.p1.x, e.p2.x), left, 0.001)), 'Left wall face segment missing');
          assert(face.some((e) => near(Math.min(e.p1.x, e.p2.x), right, 0.001)), 'Right wall face segment missing');
          assert(!face.some((e) => Math.min(e.p1.x, e.p2.x) < right - 0.001 && Math.max(e.p1.x, e.p2.x) > left + 0.001), 'Reopened DXF closed the wall opening');
        }
        await capture('WALLOPENING-reopened-dxf');

        // Cavity wall (3 parallel lines), worktop 600 mm away (1-click), single-line RECTANG hinge click, WINDOW-120 face snap, and MLINE S alias
        await startBlankViaRibbon(page);
        // MLINE S (Scale) alias sets wall width to 200
        await submitCli(page, 'MLINE');
        await submitCli(page, 'S');
        await submitCli(page, '200');
        await submitCli(page, '0,3000');
        await submitCli(page, '4000,3000');
        await submitCli(page, '');
        doc = await getActiveDoc(page);
        assert(doc.entities.some((e) => e.type === 'mline' && near(e.width, 200, 1e-6)), 'MLINE S alias did not set width 200');
        // 3-line cavity wall (y=0, 150, 300)
        for (const y of [0, 150, 300]) {
          await submitCli(page, 'LINE');
          await submitCli(page, `0,${y}`);
          await submitCli(page, `4500,${y}`);
          await submitCli(page, '');
        }
        // 200 mm double-line wall (y=1200, 1400) + parallel worktop 600 mm away (y=2000)
        for (const y of [1200, 1400, 2000]) {
          await submitCli(page, 'LINE');
          await submitCli(page, `0,${y}`);
          await submitCli(page, `4500,${y}`);
          await submitCli(page, '');
        }
        // Single-line RECTANG (x=5500..9000, y=0..2000) and a clean 200 mm wall above it for face-snapped WINDOW-120
        await submitCli(page, 'RECTANG');
        await submitCli(page, '5500,0');
        await submitCli(page, '9000,2000');
        for (const y of [2800, 3000]) {
          await submitCli(page, 'LINE');
          await submitCli(page, `5500,${y}`);
          await submitCli(page, `9000,${y}`);
          await submitCli(page, '');
        }
        await zoomWindow(-400, -600, 9600, 3600);
        await esc();
        await openPalette();
        await pickTile('DOOR-SINGLE-90');
        await clickWorld(1800, 150); // cavity wall door
        await clickWorld(1800, 1300); // worktop-nearby wall door
        await clickWorld(6800, 0); // single-line RECTANG door
        await pickTile('WINDOW-120');
        await clickWorld(7250, 3000); // MIDpoint OSNAP of the top face line (5500..9000) puts the window exactly on it
        await esc();
        await closePalette();
        doc = await getActiveDoc(page);
        const [dCav, dWork, dRect, wFace] = inserts(doc);
        assert(inserts(doc).length === 4, `Expected 3 doors + 1 window placed, got ${inserts(doc).length}`);
        // The two unambiguous walls now open at placement. The cavity must still wait for the user.
        assert(doc.entities.filter(e => e.type === 'line' && e.wallJamb).length === 4, 'Expected automatic openings in both two-face walls');
        assert(near(wFace.position.y, 2900, 1e-6), `WINDOW-120 was not centred from the snapped wall face: y=${wFace.position.y}`);
        // 1) Cavity wall: pick door -> pick y=0 -> pick y=300 -> middle y=150 is also cut cleanly
        await annotateTool(/^Wall Opening$/i);
        { const p = onArc(dCav); await clickWorld(p.x, p.y); }
        await clickWorld(500, 0);
        await clickWorld(500, 300);
        doc = await getActiveDoc(page);
        const cavJambs = doc.entities.filter((e) => e.type === 'line' && e.wallJamb && e.p1.x < 4500 && e.p1.y <= 300);
        assert(cavJambs.length === 2, `Expected 2 cavity jambs, got ${cavJambs.length}`);
        const [cavLeft, cavRight] = cavJambs.map((j) => j.p1.x).sort((a, b) => a - b);
        const midLines = doc.entities.filter((e) => e.type === 'line' && !e.wallJamb && near(e.p1.y, 150, 1e-6) && near(e.p2.y, 150, 1e-6));
        assert(midLines.length === 2, `Cavity middle line should be split into 2 pieces, got ${midLines.length}`);
        assert(
          midLines.every((m) => Math.max(m.p1.x, m.p2.x) <= cavLeft + 0.01 || Math.min(m.p1.x, m.p2.x) >= cavRight - 0.01),
          'Cavity middle line still crosses inside the door opening',
        );
        const midEnds = midLines.flatMap((m) => [m.p1.x, m.p2.x]);
        assert(
          midEnds.some((x) => near(x, cavLeft, 0.01)) && midEnds.some((x) => near(x, cavRight, 0.01)),
          `Cavity middle line endpoints do not meet jambs (${cavLeft}, ${cavRight})`,
        );
        // 2) Double-line wall with worktop 600 mm away: 1-click cuts wall and leaves y=2000 untouched
        { const p = onArc(dWork); await clickWorld(p.x, p.y); }
        doc = await getActiveDoc(page);
        const worktopIntact = doc.entities.filter((e) => e.type === 'line' && !e.wallJamb && near(e.p1.y, 2000, 1e-6) && near(e.p2.y, 2000, 1e-6));
        assert(worktopIntact.length === 1 && near(Math.abs(worktopIntact[0].p2.x - worktopIntact[0].p1.x), 4500, 1e-6), 'Worktop 600 mm away should stay untouched');
        assert(
          doc.entities.filter((e) => e.type === 'line' && e.wallJamb).length === 6,
          `Worktop-nearby wall did not cut in 1 click (dWork=${JSON.stringify(dWork.position)}, jambs=${doc.entities.filter((e) => e.type === 'line' && e.wallJamb).length}, logs=${await lastLogs(4)})`,
        );
        // 3) Single-line RECTANG: clicking directly on the door hinge (overlapping y=0) cuts in 1 click
        await clickWorld(dRect.position.x - 10, dRect.position.y);
        doc = await getActiveDoc(page);
        assert(!doc.entities.some((e) => e.type === 'polyline' && e.closed), 'Single-line RECTANG hinge click did not cut in 1 click');
        // 4) WINDOW-120 snapped to top face (y=3000) cuts in 1 click and centres at y=2900
        assert(near(doc.blocks[wFace.blockName].wallCenterY ?? 99, 0, 1e-6), 'WINDOW-120 wallCenterY should be 0');
        await clickWorld(wFace.position.x + 600, wFace.position.y);
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'line' && e.wallJamb).length === 6, 'Face-snapped WINDOW-120 did not cut in 1 click');
        assert(near(byId(doc, wFace.id).position.y, 2900, 1e-6), `WINDOW-120 not centred at y=2900: y=${byId(doc, wFace.id).position.y}`);
        await esc();
        return 'verb-first prompt; MLINE cut centred 980 mm; 1 Undo; noun-first; MOVE follows; delete closes; LINE wall 2 square jambs; cavity 3-line cut; worktop 600 mm 1-click; RECTANG hinge priority; WINDOW-120 centred; MLINE S alias; reopened DXF retains gaps and jambs';
      });

      // ------------------------------------------------------------------------------------------
      // 4. ROOMTAG: L-shaped room with a column, readable tag, errors, Undo, noun-first outline
      // ------------------------------------------------------------------------------------------
      await recordStep('Room Area Tag (ROOMTAG)', 'Ribbon Home -> Floor Plan -> Room Area Tag', 'Verb-First + Noun-First', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'PLINE');
        for (const p of ['0,0', '6000,0', '6000,3000', '3000,3000', '3000,5000', '0,5000']) await submitCli(page, p);
        await submitCli(page, 'C');
        await submitCli(page, 'RECTANG');
        await submitCli(page, '1000,1000');
        await submitCli(page, '1300,1300');
        await zoomWindow(-500, -500, 6500, 5500);
        await esc();
        const n0 = (await getActiveDoc(page)).entities.length;

        await annotateTool(/^Room Area Tag$/i);
        let st = (await summary()).activeCommand;
        assert(st?.name === 'ROOMTAG' && /Click inside a room/i.test(st.prompt), `Verb-first prompt wrong: ${st?.prompt}`);
        await submitCli(page, 'Kitchen');
        // Error: outside any room -> guidance, nothing added, still waiting
        await clickWorld(5000, 4500);
        assert(/No closed room found/i.test(await lastLogs(2)), `Outside click not explained: ${await lastLogs(2)}`);
        assert((await getActiveDoc(page)).entities.length === n0, 'Outside click added entities');
        // Inside the L, next to the column (OSNAP must not drag the click onto the column)
        const beforeTag = await sceneSnapshot();
        await clickWorld(1400, 1150);
        let doc = await getActiveDoc(page);
        const texts = doc.entities.filter((e) => e.type === 'text');
        const name = texts.find((t) => t.text === 'Kitchen');
        const area = texts.find((t) => /m²/.test(t.text));
        assert(name && area, `Room tag missing: ${texts.map((t) => t.text).join(' | ')}`);
        assert(/^23[.,]91 m²$/.test(area.text), `L-room minus column should be 23.91 m², got ${area.text}`);
        assert(name.layer === 'A-ROOM' && area.layer === 'A-ROOM', 'Room tag not on A-ROOM');
        const zoom = (await summary()).camera.zoom;
        assert(name.height * zoom >= 8, `Room tag unreadable at this zoom: ${(name.height * zoom).toFixed(1)} px`);
        const inL = (p) => (p.x > 0 && p.x < 6000 && p.y > 0 && p.y < 3000) || (p.x > 0 && p.x < 3000 && p.y >= 3000 && p.y < 5000);
        const inCol = (p) => p.x > 1000 && p.x < 1300 && p.y > 1000 && p.y < 1300;
        assert(inL(name.position) && !inCol(name.position), `Tag placed outside the room: ${JSON.stringify(name.position)}`);
        assert(await changedScenePixels(beforeTag, area.position, 48) > 45, 'Room area and name were not painted');
        await capture('ROOMTAG');
        assert((await activeName()) === 'ROOMTAG', 'ROOMTAG did not stay active');
        await esc();
        assert((await activeName()) === null, 'Esc did not end ROOMTAG');
        await undo();
        doc = await getActiveDoc(page);
        assert(doc.entities.length === n0, `One Undo did not remove the whole tag (${doc.entities.length - n0} left)`);

        // Noun-first: select the room outline, run Room Area Tag, type the name -> tagged with its net area
        await clickWorld(4500, 0);
        assert((await summary()).selectionIds.length === 1, 'Could not select the room outline');
        await annotateTool(/^Room Area Tag$/i);
        st = (await summary()).activeCommand;
        assert(st?.name === 'ROOMTAG' && /Type the room name/i.test(st.prompt), `Noun-first ROOMTAG should ask for the name: ${st?.prompt}`);
        await submitCli(page, 'Office');
        await esc();
        doc = await getActiveDoc(page);
        const t2 = doc.entities.filter((e) => e.type === 'text').map((t) => t.text);
        assert(t2.includes('Office') && t2.some((t) => /^23[.,]91 m²$/.test(t)), `Noun-first tag wrong: ${t2.join(' | ')}`);

        // A floor pattern can use the same LINE geometry as a partition. Use an explicit boundary.
        await undo();
        await submitCli(page, 'LINE');
        await submitCli(page, '1500,0');
        await submitCli(page, '1500,5000');
        await submitCli(page, '');
        await clickWorld(4500, 0);
        await annotateTool(/^Room Area Tag$/i);
        await page.getByRole('button', { name: 'Use outline area', exact: true }).click();
        const beforeOutline = await sceneSnapshot();
        await submitCli(page, 'Floor area');
        await esc();
        doc = await getActiveDoc(page);
        const outlineArea = doc.entities.find((e) => e.type === 'text' && /^24[.,]00 m²$/.test(e.text));
        assert(outlineArea && await changedScenePixels(beforeOutline, outlineArea.position, 48) > 40, 'Explicit outline did not paint the full room area');
        return 'Kitchen and Office 23.91 m² (L minus column); A-ROOM; visible inside; Esc and Undo; explicit outline 24.00 m² despite crossing linework';
      });

      // ------------------------------------------------------------------------------------------
      // 5. WIRECONNECT / AUTOWIRENUM / WIREREPORT on an 8-component schematic
      // ------------------------------------------------------------------------------------------
      await recordStep('Shared relay reference', 'Insert -> Symbol Library', 'Continuous placement', async () => {
        await startBlankViaRibbon(page);
        await openPalette();
        await zoomWindow(-100, -120, 180, 90);
        await pickTile('ELEC-RELAY-COIL');
        await clickWorld(-50, 0);
        await page.getByTestId('symbol-placing-bar').getByRole('button', { name: /Rotate 90/i }).click();
        await pickTile('ELEC-CONTACT-NC');
        await page.getByTestId('symbol-reference').selectOption({ label: 'K1' });
        await clickWorld(10, 0);
        await pickTile('ELEC-MAIN-SWITCH');
        await clickWorld(65, 0);
        await clickWorld(130, 0);
        await esc();
        const devices = inserts(await getActiveDoc(page));
        assert(devices.map(e => e.attributes?.TAG).join() === 'K1,K1,Q1,Q2', 'Wrong shared reference or stamp sequence');
        assert(devices.slice(1).every(e => near(e.rotation, Math.PI / 2, 1e-6)), 'Working angle lost');
        await capture('shared-contact');
        await closePalette();
        return 'K1 shared by relay and NC contact, Q1 and Q2 at the chosen angle';
      });

      await recordStep('Electrical rail', 'Annotate -> Make Rail -> Connect Wire', 'Verb-first and noun-first', async () => {
        await startBlankViaRibbon(page);
        await zoomWindow(-90, -100, 180, 100);
        await openPalette();
        await pickTile('ELEC-RELAY-COIL');
        await clickWorld(80, 0);
        await esc();
        await closePalette();
        await annotateTool(/^Make Rail$/i);
        await page.locator('.cli-opt-chip', { hasText: /^Draw Rail$/ }).click();
        await clickWorld(0, 70);
        await moveWorld(0, -70);
        assert(await ghostPixels() > 25, 'Rail preview not painted');
        await clickWorld(0, -70);
        await page.locator('.cli-opt-chip', { hasText: /^L1$/ }).click();
        await waitRaf(page);
        const first = await getActiveDoc(page);
        const rail = first.entities.find(e => e.rail?.name === 'L1');
        assert(rail && near(rail.p1.x, rail.p2.x, 1e-6), 'New vertical rail is missing');
        await clickWorld(0, 50);
        await annotateTool(/^Make Rail$/i);
        await page.locator('.cli-opt-chip', { hasText: /^L2$/ }).click();
        await waitRaf(page);
        assert(byId(await getActiveDoc(page), rail.id)?.rail?.name === 'L2', 'Rail rename missed preselection');
        await annotateTool(/^Connect Wire$/i);
        await clickWorld(0, 20);
        await esc();
        assert(!(await getActiveDoc(page)).wireNets?.length, 'Escape left a branch');
        await annotateTool(/^Connect Wire$/i);
        await clickWorld(60, 0);
        const before = await sceneSnapshot();
        await clickWorld(0, 20);
        await esc();
        const wired = await getActiveDoc(page);
        const branch = wired.wireNets?.[0];
        assert(branch?.from.railKey === rail.rail.key && branch.to.pinId === 'A1', 'Rail must be first');
        assert(await changedScenePixels(before, { x: 0, y: 20 }, 8) > 20, 'Rail tap is invisible');
        await capture('rail-branch');
        await annotateTool(/^Wire List$/i);
        const row = page.getByTestId('wire-report-table').locator('tbody tr');
        await row.waitFor({ state: 'visible', timeout: 3000 });
        const cells = row.locator('td');
        // The number and its edit pencil are separate controls in the first cell.
        assert(await cells.first().getByRole('button', { name: 'W001', exact: true }).isVisible(), 'Rail wire number missing');
        assert(await cells.first().getByTestId('wire-number-edit').isVisible(), 'Rail number is not editable');
        const [, ...fields] = await cells.allInnerTexts();
        assert(JSON.stringify(fields) === JSON.stringify(['L2', '', 'K1', 'A1', '']), `Wrong rail list fields: ${JSON.stringify(fields)}`);
        await esc();
        await clickWorld(0, 50);
        await page.keyboard.press('Delete');
        await waitRaf(page);
        const deleted = await getActiveDoc(page);
        assert(!byId(deleted, rail.id) && !byId(deleted, branch.entityId) && !byId(deleted, branch.labelEntityId), 'Rail deletion left geometry');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const restored = await getActiveDoc(page);
        assert(byId(restored, rail.id) && byId(restored, branch.entityId) && byId(restored, branch.labelEntityId) &&
          restored.wireNets?.length === 1, 'One Undo did not restore the circuit');
        return 'L1 renamed to L2, one K1:A1 tap, list, deletion and undo';
      });

      let f2dPath = null;
      await recordStep('Wires (WIRECONNECT, AUTOWIRENUM, WIREREPORT)', 'Ribbon Annotate -> Connect Wire / Renumber / Wire List', 'Verb-First + Noun-First', async () => {
        await startBlankViaRibbon(page);
        // 0-result guidance before any wire exists
        await annotateTool(/^Wire List$/i);
        await page.waitForSelector('[data-testid="wire-report-empty"]', { timeout: 3000 });
        assert((await page.locator('[data-testid="wire-report-empty"] button').count()) >= 1, 'Empty wire list has no next step');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await annotateTool(/^Renumber$/i);
        assert(/No wires yet/i.test(await lastLogs(2)), `Renumber without wires not explained: ${await lastLogs(2)}`);

        await zoomWindow(-80, -300, 820, 200);
        await esc();
        await openPalette();
        await pickTile('ELEC-FUSE');
        await clickWorld(0, 0);
        await pickTile('ELEC-LAMP-PILOT');
        for (let i = 1; i <= 7; i++) await clickWorld(i * 100, 0);
        await clickWorld(0, -200); // H8
        await clickWorld(100, -200); // H9
        await esc();
        await closePalette();
        let doc = await getActiveDoc(page);
        const comps = inserts(doc);
        assert(comps.length === 10, `Expected 10 electrical symbols, got ${comps.length}`);
        const tag = (t) => comps.find((c) => c.attributes?.TAG === t);
        const chain = [tag('F1'), ...[1, 2, 3, 4, 5, 6, 7].map((i) => tag(`H${i}`))];
        assert(chain.every(Boolean), `Designators wrong: ${comps.map((c) => c.attributes?.TAG).join(',')}`);
        const pinsOf = (c) => doc.blocks[c.blockName].connectionPins.map((p) => p.id);

        // Verb-first: empty click explained, then 7 wires pin to pin
        await annotateTool(/^Connect Wire$/i);
        await clickWorld(350, 150);
        assert(/Click near a pin end/i.test(await lastLogs(2)), `Empty click not explained: ${await lastLogs(2)}`);
        for (let i = 0; i < 7; i++) {
          const a = pinWorld(doc, chain[i], pinsOf(chain[i]).at(-1));
          const b = pinWorld(doc, chain[i + 1], pinsOf(chain[i + 1])[0]);
          await clickWorld(a.x + 0.5, a.y + 0.5);
          const beforeWire = i === 0 ? await sceneSnapshot() : null;
          if (beforeWire) {
            await moveWorld(b.x - 0.5, b.y + 0.5);
            assert(await ghostPixels() > 25, 'Wire rubber-band and target pin were not painted');
          }
          await clickWorld(b.x - 0.5, b.y + 0.5);
          if (beforeWire) {
            assert(await changedScenePixels(beforeWire, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 20) > 12, 'Committed wire was not painted');
            await capture('WIRECONNECT');
            await clickWorld(b.x, b.y);
            await clickWorld(a.x, a.y);
            assert(/already connected by W001/i.test(await lastLogs(2)), 'Repeated pin pair lacks actionable feedback');
            assert((await getActiveDoc(page)).wireNets.length === 1, 'Repeated pin pair added an overlapping wire');
            await capture('WIRECONNECT-existing-pair');
            await esc();
            await annotateTool(/^Connect Wire$/i);
          }
        }
        // Esc in the middle of a wire leaves nothing behind
        const nBefore = (await getActiveDoc(page)).entities.length;
        const h7end = pinWorld(doc, chain[7], pinsOf(chain[7]).at(-1));
        await clickWorld(h7end.x, h7end.y);
        await esc();
        doc = await getActiveDoc(page);
        assert((await activeName()) === null && doc.entities.length === nBefore, 'Esc mid-wire left an orphan or kept the tool');
        await annotateTool(/^Connect Wire$/i);
        await clickWorld(h7end.x, h7end.y);
        await submitCli(page, 'WIREREPORT');
        await page.getByTestId('wire-report-table').waitFor({ state: 'visible', timeout: 3000 });
        assert((await getActiveDoc(page)).entities.length === nBefore && !/Invalid input/i.test(await lastLogs(3)), 'WIREREPORT did not cleanly interrupt wire picking');
        // The real drawing must stay legible while tracing a wire, before any selection.
        const list = page.getByTestId('wire-report-table');
        const firstWire = list.getByRole('button', { name: 'W001' });
        const initFocus = await firstWire.evaluate((button) => ({
          focused: button === document.activeElement,
          outline: getComputedStyle(button).outlineStyle,
        }));
        assert(initFocus.focused && initFocus.outline !== 'none', `Initial focus on Wire List wrong: ${JSON.stringify(initFocus)}`);
        const panel = await page.locator('.modal-card').boundingBox();
        const canvas = await scene.boundingBox();
        if (canvas && panel && canvas.width >= 760 && canvas.height >= 260) {
          assert(Math.abs(canvas.y - panel.y) < 1 && Math.abs(canvas.height - panel.height) < 1,
            'Wire List did not use the available drawing height');
        }
        assert(panel && canvas && canvas.x + canvas.width <= panel.x, 'Wire List covers the drawing');
        assert(await list.evaluate((table) => {
          const style = getComputedStyle(table.closest('.modal-backdrop'));
          return style.backdropFilter === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
        }), 'Wire List obscures the drawing');
        const secondWire = list.getByRole('button', { name: 'W002' });
        const [, from, fromPin, to, toPin] = await list.locator('tbody tr').nth(1).locator('td').allTextContents();
        const endpoints = `${from}:${fromPin} → ${to}:${toPin}`;
        const beforeHover = await ghostPixels();
        const waitOverlayPixels = (minExclusive, exact, errMsg) =>
          page.waitForFunction(({ minExclusive, exact }) => {
            const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
            if (!ov) return false;
            const d = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
            let n = 0;
            for (let i = 3; i < d.length; i += 16) if (d[i] > 20) n++;
            return exact !== null ? n === exact : n > minExclusive;
          }, { minExclusive, exact }, { timeout: 5000 }).catch(async () => {
            const cur = await ghostPixels();
            const rowClass = await secondWire.evaluate((el) => el.closest('tr')?.className ?? '');
            throw new Error(`${errMsg} (overlay pixels=${cur}, before=${beforeHover}, rowClass="${rowClass}")`);
          });
        await secondWire.hover();
        await waitOverlayPixels(beforeHover + 20, null, 'No visible wire highlight before click');
        await page.locator('.modal-header h3').hover();
        await waitOverlayPixels(null, beforeHover, 'Wire highlight remained after leaving row');
        await secondWire.click();
        await secondWire.click();
        const selectedWire = page.locator('.modal-header [role="status"]');
        const checkSelection = async () => {
          assert(await secondWire.getAttribute('aria-pressed') === 'true' &&
            (await selectedWire.innerText()).includes('W002'), 'Wire selection is not identified');
          assert(await secondWire.locator('[aria-hidden="true"]').isVisible(), 'Missing selection mark');
        };
        await checkSelection();
        const thirdWire = list.getByRole('button', { name: 'W003' });
        await thirdWire.hover();
        await waitRaf(page);
        await checkSelection();
        const rowColor = (button) => button.evaluate((el) => getComputedStyle(el.closest('tr')).backgroundColor);
        assert(await rowColor(secondWire) !== await rowColor(thirdWire), 'Selection and preview look alike');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'));
        let nets = doc.wireNets || [];
        const picked = (await summary()).selectionIds;
        assert(picked.length === 2 && picked.includes(nets[1].entityId) && picked.includes(nets[1].labelEntityId),
          'Closing the wire report lost the picked wire or its number');
        const activeWire = page.getByTestId('selected-wire');
        assert(await activeWire.isVisible() && (await activeWire.innerText()).includes('W002') &&
          (await activeWire.innerText()).includes(endpoints), 'Selected wire endpoints missing after close');
        await annotateTool(/^Wire List$/i);
        await secondWire.waitFor({ state: 'visible' });
        assert(!await activeWire.isVisible(), 'Stale canvas badge behind the open list');
        await checkSelection();
        const reopenFocus = await secondWire.evaluate((button) => ({
          focused: button === document.activeElement,
          outline: getComputedStyle(button).outlineStyle,
        }));
        assert(reopenFocus.focused && reopenFocus.outline !== 'none', `Reopened Wire List focus wrong: ${JSON.stringify(reopenFocus)}`);
        await page.keyboard.press('Tab');
        assert(await list.evaluate(table => table.contains(document.activeElement)),
          'Tab after reopening Wire List did not reach a wire');
        await secondWire.press('ArrowDown');
        assert(await thirdWire.evaluate((button) => button === document.activeElement), 'ArrowDown did not inspect the next wire');
        await checkSelection();
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('Enter');
        await checkSelection();
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'));
        assert((await activeWire.innerText()).includes(endpoints), 'Keyboard selection lost its endpoints');
        await esc();
        assert(!await activeWire.isVisible(), 'Escape left stale wire terminals on the drawing');
        assert(nets.length === 7, `Expected 7 wires, got ${nets.length}`);
        assert(JSON.stringify(nets.map((n) => n.wireNumber)) === JSON.stringify(['W001', 'W002', 'W003', 'W004', 'W005', 'W006', 'W007']), `Numbers: ${nets.map((n) => n.wireNumber)}`);
        const checkWiresOnPins = (d) => {
          for (const n of d.wireNets || []) {
            const poly = byId(d, n.entityId);
            const a = pinWorld(d, byId(d, n.from.insertId), n.from.pinId);
            const b = pinWorld(d, byId(d, n.to.insertId), n.to.pinId);
            assert(poly && ptNear(poly.vertices[0], a, 1e-6) && ptNear(poly.vertices.at(-1), b, 1e-6), `Wire ${n.wireNumber} does not end on its pins`);
            const lbl = byId(d, n.labelEntityId);
            assert(lbl?.type === 'text' && lbl.text === n.wireNumber && lbl.layer === 'E-WIRE', `Wire ${n.wireNumber} label wrong`);
          }
        };
        checkWiresOnPins(doc);

        // Undo removes the last wire (polyline + label), Redo brings it back
        await undo();
        doc = await getActiveDoc(page);
        assert((doc.wireNets || []).length === 6 && !byId(doc, nets[6].entityId) && !byId(doc, nets[6].labelEntityId), 'Undo did not remove wire W007 completely');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert((doc.wireNets || []).length === 7, 'Redo did not restore W007');

        // MOVE and ROTATE a lamp: wires follow and still end on the pins
        await clickWorld(chain[2].position.x, chain[2].position.y + 3);
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '0,60');
        await esc();
        await clickWorld(chain[4].position.x, chain[4].position.y + 3);
        await submitCli(page, 'ROTATE');
        await submitCli(page, `${chain[4].position.x},${chain[4].position.y}`);
        await submitCli(page, '90');
        await esc();
        doc = await getActiveDoc(page);
        const mv = byId(doc, chain[2].id);
        const rt = byId(doc, chain[4].id);
        assert(
          near(mv.position.y, chain[2].position.y + 60, 1e-6) && near(rt.rotation, (chain[4].rotation || 0) + Math.PI / 2, 1e-6),
          `MOVE/ROTATE did not apply: y ${chain[2].position.y} -> ${mv.position.y}, rot ${chain[4].rotation} -> ${rt.rotation}; logs ${await lastLogs(4)}`,
        );
        checkWiresOnPins(doc);

        // Delete wire W002 and draw a new one: no duplicate number; Renumber -> W001..W007
        nets = doc.wireNets;
        const w2 = byId(doc, nets[1].entityId);
        const mid = w2.vertices[Math.floor(w2.vertices.length / 2)];
        const mid2 = w2.vertices[Math.floor(w2.vertices.length / 2) - 1];
        await clickWorld((mid.x + mid2.x) / 2, (mid.y + mid2.y) / 2);
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.wireNets.length === 6 && !byId(doc, nets[1].labelEntityId), 'Deleting a wire left its net or label');
        await annotateTool(/^Connect Wire$/i);
        const a2 = pinWorld(doc, byId(doc, nets[1].from.insertId), nets[1].from.pinId);
        const b2 = pinWorld(doc, byId(doc, nets[1].to.insertId), nets[1].to.pinId);
        await clickWorld(a2.x, a2.y);
        await clickWorld(b2.x, b2.y);
        await esc();
        doc = await getActiveDoc(page);
        const numbers = doc.wireNets.map((n) => n.wireNumber);
        assert(new Set(numbers).size === numbers.length && numbers.length === 7, `Duplicate wire numbers after redraw: ${numbers}`);
        const beforeRenumber = await sceneSnapshot();
        await annotateTool(/^Renumber$/i);
        doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.wireNets.map((n) => n.wireNumber)) === JSON.stringify(['W001', 'W002', 'W003', 'W004', 'W005', 'W006', 'W007']), `Renumber: ${doc.wireNets.map((n) => n.wireNumber)}`);
        checkWiresOnPins(doc);
        assert(await changedScenePixels(beforeRenumber) > 20, 'Renumber did not visibly update the wire labels');
        await capture('AUTOWIRENUM');
        await undo();
        doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.wireNets.map((n) => n.wireNumber)) === JSON.stringify(numbers), 'One Undo did not revert Renumber');
        await page.keyboard.press('Control+y');
        await waitRaf(page);

        // Noun-first: select H8 + H9, Connect Wire asks for pins; Enter = closest pins H8:X2 -> H9:X1
        await clickWorld(tag('H8').position.x, tag('H8').position.y + 3);
        await clickWorld(tag('H9').position.x, tag('H9').position.y + 3, 'Shift');
        assert((await summary()).selectionIds.length === 2, 'Could not select H8 + H9');
        await annotateTool(/^Connect Wire$/i);
        const nst = (await summary()).activeCommand;
        assert(/Enter = closest pins/i.test(nst?.prompt ?? ''), `Noun-first WIRECONNECT does not offer pins: ${nst?.prompt}`);
        assert(((await getActiveDoc(page)).wireNets || []).length === 7, 'Noun-first committed before the user chose');
        await submitCli(page, '');
        await esc();
        doc = await getActiveDoc(page);
        const w8 = doc.wireNets.at(-1);
        assert(doc.wireNets.length === 8 && w8.from.insertId === tag('H8').id && w8.from.pinId === 'X2' && w8.to.insertId === tag('H9').id && w8.to.pinId === 'X1', `Noun-first wire wrong: ${JSON.stringify(w8)}`);

        // Wire list: > 6 wires all listed with designators
        await annotateTool(/^Wire List$/i);
        await page.waitForSelector('[data-testid="wire-report-table"]', { timeout: 3000 });
        const rows = await page.locator('[data-testid="wire-report-table"] tbody tr').count();
        const tableText = await page.locator('[data-testid="wire-report-table"]').innerText();
        assert(rows === 8 && /W008/.test(tableText) && /F1/.test(tableText) && /H9/.test(tableText), `Wire list incomplete (${rows} rows)`);
        await capture('WIREREPORT');
        const [csvDownload] = await Promise.all([
          page.waitForEvent('download'),
          page.getByTestId('wire-report-csv').click(),
        ]);
        const csv = fs.readFileSync(await csvDownload.path(), 'utf8').trim().split(/\r?\n/);
        assert(csv.length === 9 && /W008/.test(csv[8]) && /F1/.test(csv[1]) && /H9/.test(csv[8]), 'CSV does not match the eight visible wire rows');
        // Place the table on the canvas (closes the list, ghost follows, click places)
        await page.locator('[data-testid="wire-report-insert-table"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        assert((await activeName()) === 'WIREREPORT', 'Place Table did not start a canvas pick');
        await moveWorld(500, -150);
        assert((await ghostPixels()) > 25, 'No table ghost under the cursor');
        const beforeTable = await sceneSnapshot();
        await clickWorld(500, -150);
        doc = await getActiveDoc(page);
        const tbl = doc.entities.find((e) => e.type === 'table');
        assert(tbl && ptNear(tbl.position, { x: 500, y: -150 }, 2), `Table not placed at the click: ${JSON.stringify(tbl?.position)}`);
        assert(await changedScenePixels(beforeTable, tbl.position, 40) > 25, 'Wire list table was not painted at the placement point');
        await undo();
        assert(!(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Undo did not remove the placed table');

        // COPY allocates H10. An explicit duplicate still gets the warning and one-click fix.
        await esc();
        await clickWorld(tag('H9').position.x, tag('H9').position.y + 3);
        await submitCli(page, 'COPY');
        await submitCli(page, '0,0');
        await submitCli(page, '0,-60');
        await submitCli(page, '');
        await esc();
        const copied = inserts(await getActiveDoc(page)).find(e => e.attributes?.TAG === 'H10');
        assert(copied, 'COPY failed to allocate H10');
        await submitCli(page, 'ATTEDIT');
        await clickWorld(copied.position.x, copied.position.y + 3);
        const field = page.locator('.modal-card [data-testid="attr-value-TAG"]');
        await field.fill('H9');
        await field.press('Enter');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await esc(); // ATTEDIT keeps its insert selected. Start the wire-list and deletion checks with no selection.
        assert((await summary()).selectionIds.length === 0, 'Esc did not clear the edited lamp');
        await annotateTool(/^Wire List$/i);
        await page.waitForSelector('[data-testid="wire-report-fix-designators"]', { timeout: 3000 });
        await page.locator('[data-testid="wire-report-fix-designators"]').click();
        await waitRaf(page);
        assert((await page.locator('[data-testid="wire-report-duplicates"]').count()) === 0, 'Fix designations did not clear the warning');
        // Closing a populated Wire List changes the drawing width again (1040 -> 885 px at 1440x900). Ask for
        // H1's screen point in the same task as the close, before any frame or ResizeObserver callback. It
        // must already match the laid-out canvas: a stale width moved the next click ~77 px off H1 (#226).
        const afterClose = await page.evaluate(async ({ x, y }) => {
          document.querySelector('.modal-card .modal-header button[aria-label="Close dialog"]').click();
          for (let i = 0; i < 20 && document.querySelector('.modal-card'); i++) await Promise.resolve();
          const hooks = window.__DESK2D_TEST__;
          const hook = hooks.worldToScreen(x, y, 0);
          const box = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
          const cam = hooks.getStateSummary().camera;
          const layout = { x: Math.floor(box.width) / 2 + (x - cam.x) * cam.zoom, y: Math.floor(box.height) / 2 - (y - cam.y) * cam.zoom };
          return { closed: !document.querySelector('.modal-card'), hook, layout, canvas: [box.width, box.height] };
        }, tag('H1').position);
        assert(afterClose.closed && afterClose.hook && Math.hypot(afterClose.hook.x - afterClose.layout.x, afterClose.hook.y - afterClose.layout.y) < 1,
          `Drawing coordinates lag the canvas after closing the Wire List: ${JSON.stringify(afterClose)}`);
        doc = await getActiveDoc(page);
        const tags = inserts(doc).map((c) => c.attributes?.TAG);
        assert(new Set(tags).size === tags.length, `Designators still duplicated: ${tags}`);

        // Delete a symbol: its wires (polyline + label) disappear and the list no longer shows it.
        // Click the lamp body. Both wire ends are 18 units (~16 px) away, outside the 8 px pick distance.
        // Check that exactly H1 is selected, so a missed click cannot pass as a deletion bug.
        const h1 = tag('H1');
        const touching = doc.wireNets.filter((n) => n.from.insertId === h1.id || n.to.insertId === h1.id);
        assert(touching.length === 2, `H1 should have 2 wires before Delete, got ${touching.map((n) => n.wireNumber)}`);
        await clickWorld(h1.position.x, h1.position.y + 3);
        const pickedH1 = (await summary()).selectionIds;
        assert(pickedH1.length === 1 && pickedH1[0] === h1.id,
          `Click on H1 selected ${JSON.stringify(pickedH1.map((id) => byId(doc, id)?.type ?? id))} instead of the symbol`);
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(!byId(doc, h1.id), 'Delete did not remove the selected symbol H1');
        assert(touching.every((n) => !byId(doc, n.entityId) && !byId(doc, n.labelEntityId)), 'Deleting a symbol left its wires on the drawing');
        await annotateTool(/^Wire List$/i);
        await page.waitForSelector('[data-testid="wire-report-table"]', { timeout: 3000 });
        assert(!/\bH1\b/.test(await page.locator('[data-testid="wire-report-table"]').innerText()), 'Deleted symbol H1 still in the wire list');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        // .f2d round trip keeps the wire numbers; DXF keeps them as text
        const beforeNums = doc.wireNets.map((n) => n.wireNumber);
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-symbols-'));
        await clickRibbonTab(page, 'Output');
        const [f2dDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 12000 }),
          page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /Save \.f2d|Project/i }).first().click(),
        ]);
        f2dPath = path.join(tmp, 'wires.f2d');
        await f2dDl.saveAs(f2dPath);
        const [dxfDl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), submitCli(page, 'DXFOUT')]);
        const dxfPath = path.join(tmp, 'wires.dxf');
        await dxfDl.saveAs(dxfPath);
        const dxfText = fs.readFileSync(dxfPath, 'utf8');
        assert(beforeNums.every((w) => dxfText.includes(w)), 'DXF export lost the wire numbers');
        await startBlankViaRibbon(page);
        await page.setInputFiles('[data-testid="file-open-input"]', f2dPath);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) > 10, null, { timeout: 8000 });
        doc = await getActiveDoc(page);
        assert(JSON.stringify((doc.wireNets || []).map((n) => n.wireNumber)) === JSON.stringify(beforeNums), `.f2d lost wire numbers: ${(doc.wireNets || []).map((n) => n.wireNumber)}`);
        checkWiresOnPins(doc);
        await startBlankViaRibbon(page);
        await page.setInputFiles('[data-testid="file-open-input"]', dxfPath);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) > 10, null, { timeout: 12000 });
        const dxfDoc = await getActiveDoc(page);
        const dxfTexts = dxfDoc.entities.filter((e) => e.type === 'text').map((t) => t.text);
        assert(beforeNums.every((w) => dxfTexts.includes(w)), `Re-opened DXF lost the wire number texts: ${dxfTexts.slice(0, 10)}`);
        fs.rmSync(tmp, { recursive: true, force: true });
        return '0-wire guidance; 7 wires W001-W007 on pins; Esc mid-wire clean; Undo/Redo; MOVE/ROTATE reroute; delete+redraw unique; Renumber + Undo; noun-first asks pins (Enter = closest); 8-row list; table placed by click + Undo; duplicate TAG fix; delete symbol removes wires; .f2d + DXF keep numbers';
      });

      await recordStep('Numbers beside parallel wires', 'Ribbon Annotate -> Connect Wire / Renumber', 'Canvas placement + MOVE', async () => {
        await startBlankViaRibbon(page);
        await zoomWindow(-40, -140, 155, 40);
        await openPalette();
        for (const [symbol, point] of [['ELEC-FUSE', '0,0'], ['ELEC-PUSHBUTTON', '100,0'], ['ELEC-LAMP-PILOT', '100,-80']]) {
          await pickTile(symbol);
          await submitCli(page, point);
        }
        await esc();
        await closePalette();
        const doc = await getActiveDoc(page);
        const tag = (name) => inserts(doc).find((ins) => ins.attributes?.TAG === name);
        // The palette changes the canvas width. Take the baseline from the expanded, repainted canvas.
        await waitRaf(page);
        const before = [await sceneSnapshot(), await sceneSnapshot()];
        await annotateTool(/^Connect Wire$/i);
        for (const [from, fromPin, to, toPin] of [['F1', '2', 'S1', '1'], ['S1', '1', 'H1', 'X1'], ['F1', '2', 'H1', 'X2']]) {
          const a = pinWorld(doc, tag(from), fromPin);
          const b = pinWorld(doc, tag(to), toPin);
          await clickWorld(a.x, a.y);
          await clickWorld(b.x, b.y);
        }
        await esc();
        const checkLabels = async (beforePlacement) => {
          const current = await getActiveDoc(page);
          assert(current.wireNets.every(net => byId(current, net.labelEntityId).height === 3.5), 'Wire numbers should match component label height');
          assert(current.wireNets.length === 3, 'Expected one horizontal wire and two branches');
          const branches = current.wireNets.slice(1).map((net) => {
            const wire = byId(current, net.entityId);
            const segments = wire.vertices.slice(1).map((b, i) => ({ a: wire.vertices[i], b }));
            // The X2 branch turns above the lamp. Check the actual parallel span, not the full height of the lamp.
            const vertical = segments.find(({ a, b }) => near(a.x, b.x) && Math.abs(a.y - b.y) >= 60);
            assert(vertical, `Missing parallel run for ${net.wireNumber}`);
            return { x: vertical.a.x, segments, label: byId(current, net.labelEntityId), number: net.wireNumber };
          }).sort((a, b) => a.x - b.x);
          const [left, right] = branches;
          assert(near(right.x - left.x, 4), 'Expected 4 mm between the two branches');
          for (const { label, number, segments, x } of branches) {
            const { x: lx, y: ly } = label.position;
            assert(label.text === number, `Wrong number on ${number}`);
            if (label.align === 'center') {
              assert(lx < left.x || lx > right.x, `${number} in the narrow gap between the branches`);
              assert(segments.some(({ a, b }) => near(a.y, b.y) && Math.abs(ly - a.y) < 2 * label.height &&
                lx > Math.min(a.x, b.x) && lx < Math.max(a.x, b.x)), `${number} not beside its own horizontal segment`);
            } else {
              assert(x === left.x ? label.align === 'right' && lx < x : label.align === 'left' && lx > x,
                `${number} not on the outside of its own vertical branch`);
            }
          }
          if (beforePlacement) {
            for (const [i, { label }] of branches.entries()) {
              const dx = (label.align === 'center' ? 0 : label.align === 'right' ? -1 : 1) * label.height;
              assert(await changedScenePixels(beforePlacement[i], { x: label.position.x + dx, y: label.position.y + label.height / 2 }, 9) > 15, `${label.text} was not painted beside the wire`);
            }
          }
        };
        await checkLabels(before);
        await capture('WIRECONNECT-parallel-labels');
        await clickWorld(100, -72);
        await submitCli(page, 'MOVE');
        await submitCli(page, '0,0');
        await submitCli(page, '0,-20');
        await esc();
        await annotateTool(/^Renumber$/i);
        const moved = byId(await getActiveDoc(page), tag('H1').id);
        assert(near(moved.position.y, -100), 'MOVE did not move the lamp to the new position');
        await checkLabels();
        await capture('WIRECONNECT-parallel-labels-moved');
        return 'W002 and W003 painted on the outside of their own branches; association retained after MOVE and Renumber';
      });

      await recordStep('Symbol Library beside Parameters', 'Ribbon Parametric -> Parameters; Insert -> Symbol Library', 'Docked panels + Escape', async () => {
        await startBlankViaRibbon(page);
        const parameters = page.locator('.modal-card.modal-docked');
        const palette = page.getByTestId('symbol-palette');
        const openParameters = async () => {
          await clickRibbonTab(page, 'Parametric');
          await clickRibbonTool(page, /^Parameters$/i);
          await parameters.waitFor({ state: 'visible' });
        };
        await openParameters();
        await openPalette();
        const [p, s] = await Promise.all([parameters.boundingBox(), palette.boundingBox()]);
        assert(p && s && p.x + p.width <= s.x, 'Opening Symbol Library covered or closed Parameters');
        await pickTile('DOOR-SINGLE-90');
        assert(await activeName() === 'PLACEBLOCK', 'Palette tile was not operable with Parameters open');
        await esc();
        assert(!(await activeName()) && await parameters.isVisible() && await palette.isVisible(), 'Escape must end placement before closing either panel');
        await esc();
        assert(!(await parameters.isVisible()) && await palette.isVisible(), 'Second Escape must close Parameters while leaving the palette open');
        await openParameters();
        assert(await palette.isVisible(), 'Opening Parameters closed Symbol Library');
        await pickTile('DOOR-SINGLE-90');
        await submitCli(page, 'WIREREPORT');
        await page.getByTestId('wire-report-empty').waitFor({ state: 'visible' });
        assert(!/Invalid input/i.test(await lastLogs(3)), 'Parameters blocked command interruption');
        await esc();
        await closePalette();
        return 'Both opening orders work; Escape ends placement first; WIREREPORT starts from active placement';
      });

      await recordStep('Weld dimensions', 'Insert -> Symbol Library', 'Fields on the cursor', async () => {
        await startBlankViaRibbon(page);
        await zoomWindow(-100, -80, 120, 80);
        await openPalette();
        await page.getByTestId('symbol-search-input').fill('welding');
        await page.getByTestId('symbol-place-WELD-FILLET').click();
        await page.getByTestId('weld-size').fill('4');
        await page.getByTestId('weld-length').fill('60');
        await page.getByTestId('weld-both').check();
        await page.getByTestId('weld-around').check();
        await clickWorld(-50, 0);
        await page.getByTestId('weld-size').fill('3');
        await clickWorld(10, 0);
        await esc();
        const doc = await getActiveDoc(page);
        const [first, second] = inserts(doc);
        assert(first?.attributes?.A === 'a4' && second?.attributes?.A === 'a3', 'A copy changed an earlier throat size');
        assert(second.attributes.A_OTHER === 'a3' && second.attributes.LENGTH === '60' && second.attributes.LENGTH_OTHER === '60',
          'Missing reverse side or length');
        assert(doc.blocks[first.blockName].entities.some(e => e.type === 'circle'), 'Missing all-around ring');
        await closePalette();
        return 'Two copies keep their own weld dimensions on both sides and the ring';
      });

      await recordStep('Surface texture', 'Insert -> Symbol Library', 'Place a roughness note on a vertical edge', async () => {
        await startBlankViaRibbon(page);
        for (const token of ['LINE', '0,-40', '0,40', '']) await submitCli(page, token);
        await zoomWindow(-60, -55, 60, 55);
        await esc();
        await openPalette();
        await page.getByTestId('symbol-search-input').fill('roughness');
        await page.getByTestId('symbol-place-SURFACE-FINISH').click();
        await moveWorld(0, 0);
        const before = await sceneSnapshot();
        await clickWorld(0, 0);
        const box = page.getByTestId('block-field-box');
        await box.getByRole('button', { name: /^Ra 1[.,]6$/ }).click();
        await box.getByRole('button', { name: 'Apply', exact: true }).click();
        await esc();
        const note = inserts(await getActiveDoc(page)).at(-1);
        assert(/^Ra 1[.,]6$/.test(note?.attributes?.ROUGHNESS), 'The value did not stay on the note');
        assert(near(note.position.x, 0) && near(Math.cos(note.rotation), 0), 'Tip or angle off the edge');
        assert(await changedScenePixels(before, note.position, 100) > 25, 'No visible surface mark');
        await closePalette();
        return 'A vertical surface carries its own roughness value';
      });

      await recordStep('Drawing units', 'Ribbon Output -> Units & Scale', 'Open and inspect dialog', async () => {
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Units & Scale$/i);
        assert(await drawingUnits.isVisible(), 'Units control is not visible');
        await page.keyboard.press('Escape');
        return 'Units & Scale reachable from Output';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3).join(' | ')}`);
      return { commands: 6 };
    } finally {
      await context.close();
    }
  },
};
