// Suite 08 · 8.G[my_blocks] — "Save blocks from this drawing to My Blocks" keeps the ticked ones for every drawing
// (mine-blokke-vaek-01, mine-blokke-valg-01: only ticked blocks, each with the blocks it holds).
//
// Mouse-first, like a user: open a drawing in cm with a block that holds a nested block, a field with a default value
// and a line on its own coloured layer → Symbol Library › tick FRAME › Save (only FRAME) › tick LEAF › Save → a NEW drawing in mm still lists My Blocks
// (Symbol Library and Insert Block) → placing it brings the nested block, the field default, the layer with its
// colour and the right size (cm → mm = ×10). After a reload (restart) and in a new browser tab the blocks are still
// there. A name that already exists asks Replace / Keep both (on save and on insert), never a silent overwrite.
// Rename and delete in My Blocks; deleting leaves drawings alone. A failing save says so (no success line).
// My Blocks save to a file and load back. Right after Create Block, the result bar saves the new block to My Blocks
// with one click, and blocks an older Desk2D (beta.38) kept inside a drawing are placed with the blocks they hold
// (mine-blokke-valg-01). The drawings are synthetic (built here).

const LEAF_LINE = { from: [0, 0], to: [0, 20] };

export default {
  id: 'my_blocks',
  title: 'My Blocks: save in one drawing, find and place them in a new drawing, after reload and in a new tab (nested blocks, fields, layers, units, name questions, rename/delete, file)',
  commands: ['TOOLPALETTES', 'INSERT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const pages = [page];
    try {
      const dismissSetup = async (p) => {
        const setup = p.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
      };
      await dismissSetup(page);
      const logs = async (p = page, n = 8) => ((await p.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).lastLogs || []).slice(-n).join('\n');
      const openPalette = async (p = page) => {
        if (await p.getByTestId('symbol-palette').isVisible().catch(() => false)) return;
        await clickRibbonTab(p, 'Insert');
        await clickRibbonTool(p, /^Symbol Library$/i);
        await p.waitForSelector('[data-testid="symbol-palette"]', { timeout: 4000 });
      };
      const closePalette = async (p = page) => {
        if (await p.getByTestId('symbol-palette').isVisible().catch(() => false)) {
          await p.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
        }
      };
      const catCount = async (p, key) => {
        const tab = p.getByTestId(`symbol-cat-${key}`);
        if ((await tab.count()) === 0) return null;
        return Number((await tab.locator('.symlib-cat-count').innerText()).trim());
      };
      const myTiles = async (p = page) => {
        await p.getByTestId('symbol-search-input').fill('');
        if ((await p.getByTestId('symbol-cat-Custom').count()) === 0) return [];
        await p.getByTestId('symbol-cat-Custom').click();
        await waitRaf(p);
        return p.locator('[data-testid="symbol-grid"] .symlib-tile-title').allInnerTexts();
      };
      const tileNamed = (p, name) =>
        p.locator('.symlib-tile').filter({ has: p.locator('.symlib-tile-title', { hasText: new RegExp(`^${name}$`) }) }).first();
      const openSaveList = async (p = page) => {
        await openPalette(p);
        const details = p.locator('details.symlib-save');
        if (!(await details.evaluate((d) => d.open))) await details.locator('summary').click();
        return details;
      };
      // mine-blokke-valg-01: tick the blocks to save (a block already saved exactly like this cannot be ticked).
      const saveBlocks = async (p = page, names = ['FRAME', 'LEAF']) => {
        const details = await openSaveList(p);
        for (const n of names) {
          const box = details.locator(`[data-testid="my-blocks-save-list-check"][data-block="${n}"]`);
          if (await box.isEnabled()) await box.check();
        }
        await details.getByTestId('my-blocks-save-btn').click();
        await waitRaf(p);
      };
      const clickWorld = async (p, x, y) => {
        const pt = await worldToPagePoint(p, x, y);
        await p.mouse.move(pt.x, pt.y);
        await waitRaf(p);
        await p.mouse.click(pt.x, pt.y);
        await waitRaf(p);
      };
      const esc = async (p = page) => {
        await p.mouse.move(5, 5);
        await p.keyboard.press('Escape');
        await waitRaf(p);
      };
      const openF2d = async (p, name, docJson) => {
        const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: docJson })) }]);
        await p.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), name, { timeout: 15000 });
        await waitRaf(p);
      };

      // A synthetic drawing in cm: FRAME holds a line on layer DOORS (red), a field TAG (default D1) and LEAF.
      let template;
      const buildDrawing = async ({ units, frameLength, extraLayer = true }) => {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '10,0', '']) await submitCli(page, input);
        await esc();
        const doc = await getActiveDoc(page);
        const line = doc.entities.find((e) => e.type === 'line');
        template = template ?? { line, layer: doc.layers.find((l) => l.name === '0') ?? doc.layers[0] };
        const base = { ...template.line };
        const mk = (id, layer, from, to) => ({ ...base, id, layer, p1: { x: from[0], y: from[1] }, p2: { x: to[0], y: to[1] } });
        const leaf = { name: 'LEAF', basePoint: { x: 0, y: 0 }, entities: [mk('leaf-1', '0', LEAF_LINE.from, LEAF_LINE.to)] };
        const frame = {
          name: 'FRAME',
          basePoint: { x: 0, y: 0 },
          description: 'Synthetic frame',
          attDefs: [{ tag: 'TAG', prompt: 'Tag', defaultValue: 'D1', position: { x: 0, y: -5 }, height: 2.5 }],
          entities: [
            mk('frame-1', 'DOORS', [0, 0], [frameLength, 0]),
            { ...base, id: 'frame-2', type: 'insert', layer: '0', blockName: 'LEAF', position: { x: frameLength, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
          ],
        };
        delete frame.entities[1].p1;
        delete frame.entities[1].p2;
        const layers = extraLayer ? [...doc.layers, { ...template.layer, name: 'DOORS', color: '#ff0000' }] : doc.layers;
        return { ...doc, entities: [], layers, blocks: { FRAME: frame, LEAF: leaf }, settings: { ...doc.settings, units } };
      };

      await recordStep('Save only the ticked block', 'Insert › Symbol Library › Save blocks from this drawing › tick FRAME', 'Only FRAME is saved; nothing without a tick', async () => {
        await openF2d(page, 'frames-cm.f2d', await buildDrawing({ units: 'cm', frameLength: 9 }));
        assert((await getActiveDoc(page)).settings.units === 'cm', 'The synthetic drawing must open in cm');
        const details = await openSaveList();
        const rows = await details.locator('[data-testid="my-blocks-save-list-check"]').evaluateAll((els) => els.map((e) => `${e.dataset.block}:${e.checked}`));
        assert(rows.join(',') === 'FRAME:false,LEAF:false', `The list must show FRAME and LEAF, none ticked, got ${rows.join(',')}`);
        assert(await details.getByTestId('my-blocks-save-btn').isDisabled(), 'With no tick, Save must be disabled');
        assert(await details.getByTestId('my-blocks-save-hint').isVisible(), 'With no tick, a hint must say what to do');
        assert(/holds 1 block/.test(await details.getByTestId('my-blocks-save-list').innerText()), 'FRAME must say it holds 1 block');
        await saveBlocks(page, ['FRAME']);
        const tiles = await myTiles();
        assert(tiles.join(',') === 'FRAME', `Only the ticked FRAME may be saved, got [${tiles.join(', ')}]`);
        assert(/Saved 1 drawing block\b/.test(await logs()), `The save must report 1 block:\n${await logs()}`);
        return `My Blocks: ${tiles.join(', ')}`;
      });

      await recordStep('Save a second ticked block', 'Symbol Library › tick LEAF', 'FRAME shows Already in My Blocks; LEAF is added', async () => {
        const details = await openSaveList();
        const frame = details.locator('[data-testid="my-blocks-save-list-check"][data-block="FRAME"]');
        assert(await frame.isDisabled(), 'FRAME, saved exactly like this, cannot be ticked again');
        assert(/Already in My Blocks/.test(await details.getByTestId('my-blocks-save-list').innerText()), 'FRAME must say Already in My Blocks');
        await saveBlocks(page, ['LEAF']);
        const tiles = await myTiles();
        assert(tiles.some((t) => /FRAME$/.test(t)) && tiles.some((t) => /LEAF$/.test(t)) && tiles.length === 2, `My Blocks must list FRAME and LEAF, got [${tiles.join(', ')}]`);
        await closePalette();
        return `My Blocks: ${tiles.join(', ')}`;
      });

      let allInFirst;
      await recordStep('My Blocks in a new drawing', 'File › New › Insert › Symbol Library', 'My Blocks are still listed (K1)', async () => {
        await openPalette();
        allInFirst = await catCount(page, 'All');
        await closePalette();
        await ctx.startBlankViaRibbon(page);
        await openPalette();
        const custom = await catCount(page, 'Custom');
        const all = await catCount(page, 'All');
        assert(custom === 2, `A new drawing must still list the 2 saved My Blocks, got ${custom ?? 'no My Blocks tab'} (All ${allInFirst} → ${all})`);
        assert(all === allInFirst, `All must stay ${allInFirst} in the new drawing, got ${all}`);
        const tiles = await myTiles();
        assert(tiles.includes('FRAME') && tiles.includes('LEAF'), `Tiles show the block names, got [${tiles.join(', ')}]`);
        return `New drawing: My Blocks ${custom}, All ${all}`;
      });

      await recordStep('Place a My Block in a new mm drawing', 'Symbol Library › My Blocks › FRAME › click', 'Nested block, field, layer colour and size', async () => {
        const doc0 = await getActiveDoc(page);
        assert(doc0.settings.units === 'mm', `The new drawing must be in mm, is ${doc0.settings.units}`);
        assert(!doc0.blocks.FRAME && !doc0.layers.some((l) => l.name === 'DOORS'), 'The new drawing must start without FRAME and DOORS');
        await tileNamed(page, 'FRAME').locator('.symlib-tile-main').click();
        await waitRaf(page);
        await clickWorld(page, 0, 0);
        await esc();
        const doc = await getActiveDoc(page);
        const ins = doc.entities.find((e) => e.type === 'insert' && e.blockName === 'FRAME');
        assert(ins, `A FRAME insert must be placed:\n${await logs()}`);
        assert(Math.abs(ins.scaleX - 10) < 1e-9 && Math.abs(ins.scaleY - 10) < 1e-9, `cm → mm must scale ×10, got ${ins.scaleX}×${ins.scaleY}`);
        assert(ins.attributes?.TAG === 'D1', `The field TAG must get its default D1, got ${JSON.stringify(ins.attributes)}`);
        assert(doc.blocks.LEAF?.entities?.length === 1, 'The nested block LEAF must come along');
        assert(doc.blocks.FRAME.entities.some((e) => e.type === 'insert' && e.blockName === 'LEAF'), 'FRAME must still hold LEAF');
        const doors = doc.layers.find((l) => l.name === 'DOORS');
        assert(doors && doors.color.toLowerCase() === '#ff0000', `Layer DOORS (red) must come along, got ${JSON.stringify(doors)}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(!undone.entities.some((e) => e.type === 'insert') && !undone.blocks.FRAME && !undone.blocks.LEAF && !undone.layers.some((l) => l.name === 'DOORS'),
          'One Undo must remove the insert with its blocks and layer');
        return `FRAME ×${ins.scaleX}, TAG=${ins.attributes.TAG}, LEAF and red DOORS added; one Undo removes all`;
      });

      await recordStep('My Blocks in Insert Block', 'Insert › Insert Block › My Blocks › Place on Canvas', 'Lists and places My Blocks', async () => {
        await closePalette();
        await clickRibbonTab(page, 'Insert');
        await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="INSERT"]').first().click();
        const modal = page.locator('.modal-card');
        await modal.waitFor({ timeout: 4000 });
        const select = modal.getByRole('combobox').first();
        const labels = await select.locator('option').allInnerTexts();
        assert(labels.some((t) => /^LEAF\b/.test(t)) && labels.some((t) => /^FRAME\b/.test(t)), `Insert Block must list My Blocks, got [${labels.join(' | ')}]`);
        const leafValue = await select.locator('option', { hasText: /^LEAF\b/ }).first().getAttribute('value');
        await select.selectOption(leafValue);
        await modal.getByRole('button', { name: /Place on Canvas/ }).click();
        await clickWorld(page, 50, 0);
        await esc();
        const doc = await getActiveDoc(page);
        const ins = doc.entities.find((e) => e.type === 'insert' && e.blockName === 'LEAF');
        assert(ins && Math.abs(ins.scaleX - 10) < 1e-9, `LEAF must be placed at ×10 from Insert Block, got ${JSON.stringify(ins && [ins.scaleX, ins.scaleY])}`);
        return `Insert Block lists ${labels.length} entries incl. My Blocks; LEAF placed ×${ins.scaleX}`;
      });

      await recordStep('My Blocks after restart and in a new tab', 'Reload › New › Symbol Library; second browser tab', 'Still listed', async () => {
        // The drawings have unsaved changes, so the page asks before it unloads: accept for this reload only.
        guards.setNextNativeDialogDecision('accept');
        try { await page.reload({ waitUntil: 'load' }); } finally { guards.setNextNativeDialogDecision(null); }
        await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__), null, { timeout: 20000 });
        await dismissSetup(page);
        const restored = page.locator('[data-testid="recovery-dialog"], .recovery-dialog');
        if (await restored.first().isVisible().catch(() => false)) await page.keyboard.press('Escape');
        await ctx.startBlankViaRibbon(page);
        await openPalette();
        const afterReload = await catCount(page, 'Custom');
        assert(afterReload === 2, `After a reload My Blocks must still hold 2, got ${afterReload}`);
        await closePalette();
        const tab = await context.newPage();
        pages.push(tab);
        await tab.goto(page.url(), { waitUntil: 'load' });
        await tab.waitForFunction(() => Boolean(window.__DESK2D_TEST__), null, { timeout: 20000 });
        await dismissSetup(tab);
        await ctx.startBlankViaRibbon(tab);
        await openPalette(tab);
        const inTab = await catCount(tab, 'Custom');
        assert(inTab === 2, `A new browser tab must list My Blocks (2), got ${inTab}`);
        await tab.close();
        pages.pop();
        return `After reload ${afterReload}, new tab ${inTab}`;
      });

      await recordStep('Name already in the drawing', 'Symbol Library › My Blocks › FRAME into a drawing with another FRAME', 'Asks Replace / Keep both', async () => {
        await openF2d(page, 'other-frame-mm.f2d', await buildDrawing({ units: 'mm', frameLength: 40, extraLayer: false }));
        const before = await getActiveDoc(page);
        await openPalette();
        await myTiles();
        await tileNamed(page, 'FRAME').locator('.symlib-tile-main').click();
        const question = page.getByTestId('confirm-dialog');
        await question.waitFor({ timeout: 4000 });
        const text = await question.innerText();
        assert(/FRAME/.test(text), `The question must name FRAME, got: ${text}`);
        assert(/Replace/i.test(await page.getByTestId('confirm-dialog-confirm').innerText()) || /Replace/i.test(await page.getByTestId('confirm-dialog-secondary').innerText()),
          `The question must offer Replace, got: ${text}`);
        await page.getByRole('button', { name: /Keep both/i }).click();
        await clickWorld(page, 0, 0);
        await esc();
        const doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.blocks.FRAME) === JSON.stringify(before.blocks.FRAME), 'Keep both must leave the drawing’s own FRAME unchanged');
        const ins = doc.entities.find((e) => e.type === 'insert');
        assert(ins && ins.blockName !== 'FRAME' && doc.blocks[ins.blockName], `Keep both must place a copy under a new name, got ${ins?.blockName}`);
        return `Kept both: drawing FRAME unchanged, My Block placed as ${ins.blockName}`;
      });

      await recordStep('Name already in My Blocks', 'Symbol Library › Save blocks (FRAME differs)', 'Asks Replace / Keep both', async () => {
        await ctx.startBlankViaRibbon(page);
        // Same unit (cm) as the saved blocks: LEAF is identical (not asked about), FRAME differs.
        await openF2d(page, 'other-frame-cm.f2d', await buildDrawing({ units: 'cm', frameLength: 40 }));
        const list = (await openSaveList()).getByTestId('my-blocks-save-list');
        assert(/different block with this name/.test(await list.innerText()), 'FRAME must be marked as a different block of the same name before saving');
        await saveBlocks();
        const question = page.getByTestId('confirm-dialog');
        await question.waitFor({ timeout: 4000 });
        const asked = await question.innerText();
        assert(/FRAME/.test(asked) && !/LEAF/.test(asked), `The save question must name FRAME only, got: ${asked}`);
        await page.getByRole('button', { name: /Keep both/i }).click();
        const tiles = await myTiles();
        assert(tiles.filter((t) => /^FRAME/.test(t)).length === 2 && tiles.includes('FRAME'), `Keep both must add a second FRAME entry, got [${tiles.join(', ')}]`);
        return `My Blocks now: ${tiles.join(', ')}`;
      });

      await recordStep('Rename and delete in My Blocks', 'My Blocks tile › Rename / Delete', 'Library changes, drawing does not', async () => {
        const tiles = await myTiles();
        const second = tiles.find((t) => /^FRAME./.test(t));
        const tile = tileNamed(page, second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        await tile.getByTestId('my-block-rename-btn').click();
        const input = page.getByTestId('my-block-rename-input');
        await input.fill('Frame long');
        await input.press('Enter');
        let now = await myTiles();
        assert(now.includes('Frame long') && !now.includes(second), `Rename must show the new name, got [${now.join(', ')}]`);
        const docBefore = await getActiveDoc(page);
        await tileNamed(page, 'Frame long').getByTestId('my-block-delete-btn').click();
        await page.getByTestId('confirm-dialog-confirm').click();
        now = await myTiles();
        assert(!now.includes('Frame long') && now.length === 2, `Delete must remove the entry, got [${now.join(', ')}]`);
        const docAfter = await getActiveDoc(page);
        assert(JSON.stringify(docAfter.blocks) === JSON.stringify(docBefore.blocks), 'Deleting from My Blocks must not change the drawing');
        return `Renamed ${second} → Frame long, then deleted it; drawing blocks unchanged`;
      });

      await recordStep('Save failure is reported', 'Save blocks while storage is full', 'No success, a clear message', async () => {
        await page.evaluate(() => {
          const orig = Storage.prototype.setItem;
          window.__myBlocksOrigSetItem = orig;
          Storage.prototype.setItem = function (k, v) {
            if (String(k).includes('my_blocks')) throw new DOMException('full', 'QuotaExceededError');
            return orig.call(this, k, v);
          };
        });
        await ctx.startBlankViaRibbon(page);
        await openF2d(page, 'frames-cm-again.f2d', await buildDrawing({ units: 'cm', frameLength: 12 }));
        await saveBlocks();
        const question = page.getByTestId('confirm-dialog');
        if (await question.isVisible().catch(() => false)) await page.getByRole('button', { name: /Replace/i }).click();
        const status = page.getByTestId('my-blocks-status');
        await status.waitFor({ timeout: 4000 });
        const msg = await status.innerText();
        await page.evaluate(() => { Storage.prototype.setItem = window.__myBlocksOrigSetItem; });
        assert(/not saved|space|storage/i.test(msg), `A failed save must say so, got: ${msg}`);
        assert(!/Saved \d+ drawing block/.test(await logs(page, 3)), `A failed save must not report success:\n${await logs(page, 3)}`);
        const tiles = await myTiles();
        assert(tiles.length === 2, `A failed save must leave My Blocks as they were, got [${tiles.join(', ')}]`);
        return `Message: ${msg}`;
      });

      await recordStep('My Blocks to a file and back', 'My Blocks › Save to file… / Load from file…', 'Same entries after loading', async () => {
        await myTiles();
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('my-blocks-export-btn').click()]);
        const filePath = await download.path();
        const text = (await import('node:fs')).readFileSync(filePath, 'utf8');
        const data = JSON.parse(text);
        assert(Array.isArray(data.blocks) && data.blocks.length === 2, `The file must hold 2 My Blocks, got ${data.blocks?.length}`);
        for (const name of ['FRAME', 'LEAF']) {
          await tileNamed(page, name).getByTestId('my-block-delete-btn').click();
          await page.getByTestId('confirm-dialog-confirm').click();
        }
        assert((await catCount(page, 'Custom')) === null, 'With all deleted, the My Blocks tab hides');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('my-blocks-import-btn').click()]);
        await chooser.setFiles([{ name: download.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(text) }]);
        await page.getByTestId('symbol-cat-Custom').waitFor({ timeout: 4000 });
        const tiles = await myTiles();
        assert(tiles.includes('FRAME') && tiles.includes('LEAF'), `Loading the file must bring FRAME and LEAF back, got [${tiles.join(', ')}]`);
        return `${download.suggestedFilename()}: ${data.blocks.length} blocks out and back`;
      });

      await recordStep('Save a new block right after Create Block', 'Insert › Create Block › result bar › Save to My Blocks', 'One click, no dialog; listed in My Blocks', async () => {
        await closePalette();
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '100,0', '100,40', '']) await submitCli(page, input);
        await esc();
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await clickWorld(page, 50, 0);
        await clickWorld(page, 100, 20);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).selectionIds.length === 2, 'Both lines must be selected before Create Block');
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Create Block$/i);
        const dialog = page.locator('.modal-card');
        await dialog.getByLabel('Block Name').fill('PLATE_A');
        await dialog.getByRole('button', { name: /^Create Block \(/ }).click();
        await dialog.waitFor({ state: 'detached', timeout: 4000 });
        const bar = page.getByTestId('command-outcome-bar');
        await bar.waitFor({ timeout: 4000 });
        assert(/PLATE_A/.test(await bar.innerText()) && /My Blocks/.test(await bar.innerText()), `The result bar must offer My Blocks for PLATE_A, got: ${await bar.innerText()}`);
        await page.getByTestId('outcome-save-my-blocks-btn').click();
        await waitRaf(page);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).openModal === null, 'Saving a new name must not open a dialog');
        await page.waitForFunction(() => /Saved "PLATE_A" to My Blocks/.test((window.__DESK2D_TEST__.getStateSummary().lastLogs || []).join('\n')), null, { timeout: 4000 });
        await openPalette();
        const tiles = await myTiles();
        assert(tiles.includes('PLATE_A'), `PLATE_A must be in My Blocks, got [${tiles.join(', ')}]`);
        return `Result bar: Save to My Blocks → My Blocks: ${tiles.join(', ')}`;
      });

      await recordStep('Blocks saved inside a drawing by beta.38', 'Open an older .f2d › Symbol Library › My Blocks / FRAME › click', 'Placed with LEAF; a block without its inner blocks says why', async () => {
        await closePalette();
        // beta.38 kept "My Blocks" inside the drawing (paletteFolders): a copy of every block of that drawing.
        const old = await buildDrawing({ units: 'cm', frameLength: 9 });
        const broken = { ...old.blocks.FRAME, name: 'BROKEN', entities: old.blocks.FRAME.entities.map((e) => (e.type === 'insert' ? { ...e, id: 'broken-ins', blockName: 'GONE' } : { ...e, id: 'broken-line' })) };
        const legacyDoc = { ...old, blocks: {}, paletteFolders: [{ id: 'pal-b38', name: 'Old blocks', blocks: { FRAME: old.blocks.FRAME, LEAF: old.blocks.LEAF, BROKEN: broken } }] };
        await openF2d(page, 'beta38-blocks.f2d', legacyDoc);
        await openPalette();
        await page.getByTestId('symbol-search-input').fill('Old blocks');
        await waitRaf(page);
        const frameTile = page.getByTestId('symbol-place-pal-b38:FRAME');
        await frameTile.click();
        await waitRaf(page);
        await clickWorld(page, 0, 0);
        await esc();
        let doc = await getActiveDoc(page);
        const ins = doc.entities.find((e) => e.type === 'insert' && e.blockName === 'FRAME');
        assert(ins, `The old FRAME must be placed:\n${await logs()}`);
        assert(doc.blocks.LEAF?.entities?.length === 1 && doc.blocks.FRAME.entities.some((e) => e.type === 'insert' && e.blockName === 'LEAF'),
          `FRAME must come with its inner block LEAF from the data beta.38 saved, got blocks [${Object.keys(doc.blocks).join(', ')}]`);
        const brokenTile = page.getByTestId('symbol-place-pal-b38:BROKEN');
        assert(/missing/i.test(await brokenTile.innerText()), `The broken tile must say its inner blocks are missing, got: ${await brokenTile.innerText()}`);
        const before = (await getActiveDoc(page)).entities.length;
        await brokenTile.click();
        await waitRaf(page);
        const warning = await page.getByTestId('symbol-place-warning').innerText();
        assert(/BROKEN/.test(warning) && /GONE/.test(warning) && /draw the block again/.test(warning), `Clicking the broken block must say why and what to do when the old drawing is gone, got: ${warning}`);
        const state = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        assert(state.activeCommand?.name !== 'PLACEBLOCK', 'A broken old block must not be put on the cursor');
        doc = await getActiveDoc(page);
        assert(doc.entities.length === before && !doc.blocks.BROKEN, 'A broken old block must not be placed');
        await page.getByTestId('symbol-search-input').fill('');
        return `Old FRAME placed with LEAF; BROKEN: ${warning}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3).join(' | ')}`);
      return 'My Blocks work across drawings, reloads and tabs';
    } finally {
      await context.close();
    }
  },
};
