// Suite 08 · 8.G[fetch_blocks_file] — INSERT › Fetch blocks from a file (mine-blokke-valg-01).
//
// Mouse-first, like a user: a new empty drawing in mm → Insert › Insert Block shows, in the UI language, how to get
// blocks from a DWG, DXF or .f2d, with a button → a damaged file and a file without blocks say so and offer another
// file → a synthetic .f2d drawn in inches lists its named blocks with check boxes (no anonymous or layout blocks) →
// Cancel changes nothing → tick FRAME and fetch: FRAME and the block inside it, its field and its layer come in, at the
// right size for mm, in one Undo step, nothing is placed, the dialog stays and FRAME is chosen → Place on Canvas places
// it. The same file again shows FRAME as already in the drawing; a different FRAME asks Keep both / Replace inline.
// A real public DXF (test-lab/corpus/public) lists its named blocks and fetches one. The current drawing tab stays the
// only tab. The .f2d drawings are synthetic (built here).

import fs from 'node:fs';
import path from 'node:path';

export default {
  id: 'fetch_blocks_file',
  title: 'INSERT: fetch blocks from a DWG, DXF or .f2d into the drawing (empty drawing hint, check boxes, nested blocks, units, one Undo, errors)',
  commands: ['INSERT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const esc = async () => {
        await page.mouse.move(5, 5);
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };
      const modal = page.locator('.modal-card');
      const openInsert = async () => {
        await clickRibbonTab(page, 'Insert');
        await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="INSERT"]').first().click();
        await modal.waitFor({ timeout: 4000 });
      };
      const chooseFile = async (name, buffer) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('insert-fetch-btn').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer }]);
      };

      // A synthetic drawing in inches: FRAME (2 in line on layer DOORS, a field TAG, LEAF inside), LEAF, a layout block.
      await ctx.startBlankViaRibbon(page);
      for (const input of ['LINE', '0,0', '10,0', '']) await submitCli(page, input);
      await esc();
      const blank = await getActiveDoc(page);
      const base = { ...blank.entities.find((e) => e.type === 'line') };
      const mk = (id, layer, x2) => ({ ...base, id, layer, p1: { x: 0, y: 0 }, p2: { x: x2, y: 0 } });
      const ins = { ...base, id: 'f-2', type: 'insert', layer: '0', blockName: 'LEAF', position: { x: 2, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
      delete ins.p1;
      delete ins.p2;
      const sourceDoc = (frameLength) => ({
        ...blank,
        entities: [],
        layers: [...blank.layers, { ...blank.layers[0], name: 'DOORS', color: '#ff0000' }],
        settings: { ...blank.settings, units: 'in' },
        blocks: {
          FRAME: {
            name: 'FRAME',
            basePoint: { x: 0, y: 0 },
            attDefs: [{ tag: 'TAG', prompt: 'Tag', defaultValue: 'D1', position: { x: 0, y: -1 }, height: 0.25 }],
            entities: [mk('f-1', 'DOORS', frameLength), ins],
          },
          LEAF: { name: 'LEAF', basePoint: { x: 0, y: 0 }, entities: [mk('l-1', '0', 1)] },
          '*Paper_Space': { name: '*Paper_Space', basePoint: { x: 0, y: 0 }, entities: [mk('p-1', '0', 1)] },
        },
      });
      const f2d = (doc) => Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: doc }));
      // The drawing the blocks go to: a new, empty drawing in mm.
      await ctx.startBlankViaRibbon(page);
      const tabsAtStart = (await state()).tabCount;

      await recordStep('Empty drawing: INSERT says how to get blocks from a file', 'Insert › Insert Block', 'Hint and a Fetch button', async () => {
        assert((await getActiveDoc(page)).settings.units === 'mm' && Object.keys((await getActiveDoc(page)).blocks).length === 0, 'Must start in an empty mm drawing');
        await openInsert();
        const hint = await page.getByTestId('insert-empty-hint').innerText();
        assert(/DWG, DXF or \.f2d/.test(hint) && /Fetch blocks from a file/.test(hint), `The empty INSERT must say how to fetch blocks, got: ${hint}`);
        const btn = page.getByTestId('insert-fetch-btn');
        assert(await btn.isEnabled() && /btn-primary/.test(await btn.getAttribute('class')), 'Fetch blocks from a file must be the main button of an empty INSERT');
        return hint;
      });

      await recordStep('A damaged file and a file without blocks', 'Fetch blocks from a file… › broken.dwg, then empty.f2d', 'Clear message, another file can be chosen', async () => {
        await chooseFile('broken.dwg', Buffer.from('this is not a drawing'));
        const err = page.getByTestId('insert-fetch-error');
        await err.waitFor({ timeout: 10000 });
        assert(/could not read/.test(await err.innerText()) && /broken\.dwg/.test(await err.innerText()), `A damaged file must say so, got: ${await err.innerText()}`);
        assert(/Choose another file/.test(await page.getByTestId('insert-fetch-btn').innerText()), 'The button must offer another file');
        await chooseFile('empty.f2d', f2d({ ...blank, entities: [], blocks: {} }));
        await page.waitForFunction(() => /no named blocks/.test(document.querySelector('[data-testid="insert-fetch-error"]')?.textContent ?? ''), null, { timeout: 10000 });
        assert(Object.keys((await getActiveDoc(page)).blocks).length === 0, 'Nothing may change in the drawing');
        return (await err.innerText()).slice(0, 120);
      });

      await recordStep('Cancel changes nothing', 'Fetch blocks from a file… › inch-blocks.f2d › Cancel', 'List of named blocks; drawing unchanged', async () => {
        const before = await getActiveDoc(page);
        const undoBefore = (await state()).undoDepth;
        await chooseFile('inch-blocks.f2d', f2d(sourceDoc(2)));
        const list = page.getByTestId('insert-fetch-list');
        await list.waitFor({ timeout: 10000 });
        const rows = await list.locator('[data-testid="insert-fetch-list-check"]').evaluateAll((els) => els.map((e) => e.dataset.block));
        assert(rows.join(',') === 'FRAME,LEAF', `Only the named blocks must be listed, got ${rows.join(',')}`);
        // User Test r1 (F3): in the dialog each row keeps its tick box, picture and name on one line.
        const layout = await list.locator('[data-testid="insert-fetch-list-check"]').first().evaluate((box) => {
          const row = box.closest('label');
          const name = row.querySelector('strong');
          const b = box.getBoundingClientRect();
          const n = name.getBoundingClientRect();
          return { sameLine: b.top < n.bottom && n.top < b.bottom, boxLeftOfName: b.right <= n.left, rowHeight: row.getBoundingClientRect().height };
        });
        assert(layout.sameLine && layout.boxLeftOfName && layout.rowHeight < 60, `Each row must show the tick box left of the name on one line, got ${JSON.stringify(layout)}`);
        const unitNote = await page.getByTestId('insert-fetch-units').innerText();
        assert(/inches/.test(unitNote) && /millimeters/.test(unitNote) && !/\bin in\b|\bin\b(?= and)/.test(unitNote), `The unit change must name the units in words, got: ${unitNote}`);
        assert(await page.getByTestId('insert-fetch-confirm').isDisabled(), 'Fetch must wait for a tick');
        await list.locator('[data-block="FRAME"]').check();
        await page.getByTestId('insert-fetch-cancel').click();
        await waitRaf(page);
        const after = await getActiveDoc(page);
        assert(JSON.stringify(after.blocks) === JSON.stringify(before.blocks) && JSON.stringify(after.layers) === JSON.stringify(before.layers) && (await state()).undoDepth === undoBefore,
          'Cancel must not change blocks, layers or Undo');
        return `Listed ${rows.join(', ')}; Cancel left the drawing as it was`;
      });

      let undoBeforeFetch;
      await recordStep('Fetch one ticked block', 'Fetch blocks from a file… › tick FRAME › Fetch 1 block', 'FRAME, LEAF, field, layer at mm size; one Undo; nothing placed', async () => {
        undoBeforeFetch = (await state()).undoDepth;
        await chooseFile('inch-blocks.f2d', f2d(sourceDoc(2)));
        const list = page.getByTestId('insert-fetch-list');
        await list.waitFor({ timeout: 10000 });
        await list.locator('[data-block="FRAME"]').check();
        await page.getByTestId('insert-fetch-confirm').click();
        await page.getByTestId('insert-fetch-done').waitFor({ timeout: 4000 });
        const done = await page.getByTestId('insert-fetch-done').innerText();
        assert(/LEAF/.test(done), `The note must name the block inside FRAME that came along, got: ${done}`);
        const history = ((await state()).lastLogs || []).slice(-4).join('\n');
        assert(/inches → millimeters/.test(history), `The history must name the units in words, got:\n${history}`);
        const doc = await getActiveDoc(page);
        assert(doc.blocks.FRAME && doc.blocks.LEAF, `FRAME and LEAF must be in the drawing, got [${Object.keys(doc.blocks).join(', ')}]`);
        const line = doc.blocks.FRAME.entities.find((e) => e.type === 'line');
        assert(Math.abs(line.p2.x - 50.8) < 1e-6, `2 in must become 50.8 mm, got ${line.p2.x}`);
        assert(Math.abs(doc.blocks.LEAF.entities[0].p2.x - 25.4) < 1e-6, `LEAF 1 in must become 25.4 mm, got ${doc.blocks.LEAF.entities[0].p2.x}`);
        assert(doc.blocks.FRAME.attDefs?.[0]?.defaultValue === 'D1', 'The field must come along');
        assert(doc.layers.some((l) => l.name === 'DOORS' && l.color.toLowerCase() === '#ff0000'), 'Layer DOORS (red) must come along');
        assert(!doc.blocks['*Paper_Space'], 'A layout block must not come along');
        assert(doc.entities.filter((e) => e.type === 'insert').length === 0, 'Fetching must not place anything');
        const st = await state();
        assert(st.undoDepth === undoBeforeFetch + 1, `Fetching must be one Undo step, got ${st.undoDepth - undoBeforeFetch}`);
        assert(st.tabCount === tabsAtStart, 'No new drawing tab may open');
        const chosen = await modal.getByRole('combobox').first().inputValue();
        assert(chosen === 'FRAME', `FRAME must be chosen in INSERT, got ${chosen}`);
        return `FRAME 2 in → ${line.p2.x} mm, LEAF, TAG=D1, red DOORS; one Undo; FRAME chosen`;
      });

      await recordStep('Place the fetched block', 'Place on Canvas → click', 'Placed with the usual placement', async () => {
        await modal.getByRole('button', { name: /Place on Canvas/ }).click();
        const pt = await worldToPagePoint(page, 0, 0);
        await page.mouse.move(pt.x, pt.y);
        await waitRaf(page);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        await esc();
        const doc = await getActiveDoc(page);
        const placed = doc.entities.find((e) => e.type === 'insert' && e.blockName === 'FRAME');
        assert(placed && Math.abs(placed.scaleX - 1) < 1e-9, `FRAME must be placed at scale 1 (the block is already in mm), got ${placed && placed.scaleX}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(!undone.blocks.FRAME && !undone.blocks.LEAF && !undone.layers.some((l) => l.name === 'DOORS') && undone.entities.every((e) => e.type !== 'insert'),
          'Two Undo steps must remove the copy and then the fetched blocks and layer');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        return 'Placed FRAME at scale 1; Undo, Undo removes the copy and then the fetch';
      });

      await recordStep('Same name again', 'Fetch the same file; then a file with a different FRAME', 'Already in the drawing; Keep both / Replace asked inline', async () => {
        await openInsert();
        await chooseFile('inch-blocks.f2d', f2d(sourceDoc(2)));
        const list = page.getByTestId('insert-fetch-list');
        await list.waitFor({ timeout: 10000 });
        assert(await list.locator('[data-block="FRAME"]').isDisabled() && /Already in this drawing/.test(await list.innerText()), 'The same FRAME must be marked as already in the drawing');
        await page.getByTestId('insert-fetch-cancel').click();
        await chooseFile('other-frame.f2d', f2d(sourceDoc(3)));
        await list.waitFor({ timeout: 10000 });
        await list.locator('[data-block="FRAME"]').check();
        const choice = page.getByTestId('insert-fetch-choice');
        await choice.waitFor({ timeout: 4000 });
        assert(/Keep both/.test(await choice.innerText()) && /Replace/.test(await choice.innerText()), 'A different FRAME must ask Keep both or Replace');
        const frameBefore = JSON.stringify((await getActiveDoc(page)).blocks.FRAME);
        await page.getByTestId('insert-fetch-confirm').click();
        await page.getByTestId('insert-fetch-done').waitFor({ timeout: 4000 });
        const doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.blocks.FRAME) === frameBefore && doc.blocks.FRAME_2, `Keep both must leave FRAME and add FRAME_2, got [${Object.keys(doc.blocks).join(', ')}]`);
        assert(await modal.getByRole('combobox').first().inputValue() === 'FRAME_2', 'FRAME_2 must be chosen');
        await esc();
        return 'Same FRAME marked; different FRAME kept as FRAME_2';
      });

      await recordStep('Fetch from a DXF', 'Fetch blocks from a file… › r2013-ac1027-nested-block-dims.dxf › tick BLK1', 'Named blocks listed; BLK1 fetched', async () => {
        const dxf = fs.readFileSync(path.resolve(process.cwd(), 'test-lab/corpus/public/dxf/r2013-ac1027-nested-block-dims.dxf'));
        await openInsert();
        await chooseFile('nested-block-dims.dxf', dxf);
        const list = page.getByTestId('insert-fetch-list');
        await list.waitFor({ timeout: 15000 });
        const rows = await list.locator('[data-testid="insert-fetch-list-check"]').evaluateAll((els) => els.map((e) => e.dataset.block));
        assert(['BLK1', 'BLK2', 'BLK3'].every((n) => rows.includes(n)) && rows.every((n) => !n.startsWith('*')), `The DXF must list BLK1-BLK3 and no anonymous blocks, got ${rows.join(',')}`);
        await list.locator('[data-block="BLK1"]').check();
        await page.getByTestId('insert-fetch-confirm').click();
        await page.getByTestId('insert-fetch-done').waitFor({ timeout: 4000 });
        const doc = await getActiveDoc(page);
        assert(doc.blocks.BLK1?.entities?.length > 0, 'BLK1 must be fetched from the DXF');
        assert((await state()).tabCount === tabsAtStart, 'No new drawing tab may open');
        await esc();
        return `DXF listed ${rows.join(', ')}; BLK1 fetched`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3).join(' | ')}`);
      return 'INSERT fetches ticked blocks from a file into the drawing';
    } finally {
      await context.close();
    }
  },
};
