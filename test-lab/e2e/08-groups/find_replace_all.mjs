// Find & Replace covers attributes and layouts, never changes a locked layer and uses the text as typed
// (find-erstat-alt-01, finding O4). A synthetic .f2d is opened the way a user opens a drawing. Facit: "Rev A" is shown
// 6 times (TEXT in Model, TEXT on the locked layer LOCKED, MTEXT with format codes, the second POS attribute of a block
// with the same tag twice, the REV attribute of a title block on the layout and a TEXT on the layout). Replace All
// changes 5, skips 1 and says so, the same from the Ribbon and from the FIND command, and one Ctrl+Z takes it all back.
const LAYOUT_ID = 'layout-find-1';

function fixture(blank) {
  const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
  const text = (id, text, x, y, layer = '0') => ({ ...base, id, layer, type: 'text', position: { x, y }, text, height: 5, rotation: 0, align: 'left' });
  const ins = (id, blockName, x, y, attributes) => ({ ...base, id, layer: '0', type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, attributes });
  const line = (id, x1, y1, x2, y2) => ({ ...base, id, layer: '0', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const layer0 = blank.layers.find((l) => l.name === '0') ?? blank.layers[0];
  const layout = blank.layouts[0] ?? {};
  return {
    format: 'Free2dCad',
    schemaVersion: 4,
    document: {
      ...blank,
      name: 'FindReplace',
      layers: [...blank.layers, { ...layer0, name: 'LOCKED', locked: true }],
      blocks: {
        ...blank.blocks,
        TB: { name: 'TB', basePoint: { x: 0, y: 0 }, entities: [line('tb-l', 0, 0, 60, 0)], attDefs: [{ tag: 'REV', prompt: 'Revision', defaultValue: '-', position: { x: 2, y: 2 }, height: 4 }] },
        TWIN: {
          name: 'TWIN', basePoint: { x: 0, y: 0 }, entities: [line('tw-l', 0, 0, 40, 0)],
          attDefs: [
            { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: 4 }, height: 4 },
            { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: -8 }, height: 4 },
          ],
        },
      },
      entities: [
        text('model', 'Rev A', 0, 0),
        text('locked', 'Rev A', 0, 20, 'LOCKED'),
        { ...base, id: 'mt', layer: '0', type: 'mtext', position: { x: 0, y: 60 }, text: '{\\fArial|b1;Rev A}\\PNote P', height: 5, width: 80, rotation: 0, lineSpacing: 1.35 },
        ins('twin', 'TWIN', 100, 0, { POS: 'Rev B', 'POS (2)': 'Rev A' }),
      ],
      activeSpace: 'model',
      layouts: [{ ...layout, id: LAYOUT_ID, name: 'Sheet A', paperEntities: [ins('tb', 'TB', 200, 20, { REV: 'Rev A' }), text('sheet', 'Rev A', 40, 40)] }, ...blank.layouts.slice(1)],
    },
  };
}

export default {
  id: 'find_replace_all',
  title: 'Find & Replace: attributes and layouts, locked layers kept and counted, the text used as typed, one Undo',
  commands: ['FIND'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      const outcome = async () => (await page.getByTestId('command-outcome-bar').first().innerText()).replace(/\s+/g, ' ');
      const history = async () => (await page.getByTestId('cli-history').locator('.cli-log-line').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
      const all = (doc) => [...doc.entities, ...doc.layouts.flatMap((l) => l.paperEntities ?? [])];
      const byId = (doc, id) => all(doc).find((e) => e.id === id);
      const openFixture = async () => {
        await ctx.startBlankViaRibbon(page);
        const buffer = Buffer.from(JSON.stringify(fixture(await getActiveDoc(page))), 'utf8');
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'FindReplace.f2d', mimeType: 'application/octet-stream', buffer });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('FindReplace'), null, { timeout: 15000 });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 4, null, { timeout: 15000 });
        await waitRaf(page);
        return getActiveDoc(page);
      };
      const fill = async (query, replacement) => {
        await page.getByTestId('find-query-input').fill(query);
        await page.getByTestId('find-replace-input').fill(replacement);
        await waitRaf(page);
      };
      const closePanel = async () => {
        await page.getByTestId('find-query-input').press('Escape');
        await page.getByTestId('find-query-input').waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
      };

      let original;
      await recordStep('Coverage, count and locked note', 'Ribbon > Annotate > Find/Repl', 'Verb-first (0 selection)', async () => {
        original = await openFixture();
        await clickRibbonTab(page, 'Annotate');
        await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Find\/Repl$/ }).first().click();
        await page.getByTestId('find-query-input').waitFor({ state: 'visible', timeout: 4000 });
        // Before a search the panel says what it searches and what not.
        const hint = (await page.getByTestId('find-scope-hint').innerText()).trim();
        assert(/every layout/.test(hint) && /Not included/.test(hint), `Coverage hint: "${hint}"`);
        await fill('Rev A', 'US$$ $&');
        const count = (await page.getByTestId('find-match-count').innerText()).trim();
        assert(count === '1 / 6', `Count: expected "1 / 6" (Model, locked, MText, attribute, layout attribute, layout text), got "${count}"`);
        const btn = (await page.getByTestId('find-replace-all').innerText()).trim();
        assert(btn.endsWith('(5)'), `Replace All must offer the 5 that can change, got "${btn}"`);
        const note = (await page.getByTestId('find-locked-note').innerText()).replace(/\s+/g, ' ');
        assert(note.includes('1 on locked layers will not be changed (LOCKED)') && note.includes('Layers panel'), `Locked note: "${note}"`);
        const rows = await page.getByTestId('find-match-list').locator('button').allInnerTexts();
        assert(rows.some((r) => r.includes('Sheet A')), `A layout match must name its sheet: ${JSON.stringify(rows)}`);
        assert(rows.some((r) => r.includes('LOCKED') && r.includes('🔒')), `The locked match must be marked: ${JSON.stringify(rows)}`);
        return `${count} · ${btn} · ${note}`;
      });

      await recordStep('Replace All', 'Find panel > Replace All', 'Text used as typed, locked kept, codes kept', async () => {
        await page.getByTestId('find-replace-all').click();
        await page.getByTestId('command-outcome-bar').first().waitFor({ state: 'visible', timeout: 4000 });
        const doc = await getActiveDoc(page);
        assert(byId(doc, 'model').text === 'US$$ $&', `Model text: "${byId(doc, 'model').text}"`);
        assert(byId(doc, 'locked').text === 'Rev A', 'Text on the locked layer must not change');
        assert(byId(doc, 'mt').text === '{\\fArial|b1;US$$ $&}\\PNote P', `MText codes must stay: "${byId(doc, 'mt').text}"`);
        // The file stores the second POS under the old `POS (2)` key; Desk2D keys it its own way when it opens the file.
        const twin = byId(doc, 'twin').attributes;
        const second = Object.keys(twin).find((k) => k !== 'POS');
        assert(twin.POS === 'Rev B' && second && twin[second] === 'US$$ $&', `Only the second POS: ${JSON.stringify(twin)}`);
        assert(byId(doc, 'tb').attributes.REV === 'US$$ $&', `Layout title block attribute: ${JSON.stringify(byId(doc, 'tb').attributes)}`);
        assert(byId(doc, 'sheet').text === 'US$$ $&', `Layout text: "${byId(doc, 'sheet').text}"`);
        const text = await outcome();
        assert(text.includes('Replaced 5 occurrences of "Rev A" with "US$$ $&"') && text.includes('1 on locked layers not changed (LOCKED)'), `Outcome bar: "${text}"`);
        const log = await history();
        assert(log.some((l) => l.includes('FIND: Replaced 5 occurrences of "Rev A" with "US$$ $&".')), `History: ${JSON.stringify(log.slice(-4))}`);
        assert(log.some((l) => l.includes('FIND: 1 on locked layers not changed (LOCKED). Unlock the layer in the Layers panel and replace again.')), `History: ${JSON.stringify(log.slice(-4))}`);
        return text;
      });

      await recordStep('One Undo', 'Ctrl+Z', 'The whole Replace All goes back, Model and layout', async () => {
        await closePanel();
        await page.locator('canvas').first().click({ position: { x: 900, y: 140 } });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.entities.find((e) => e.id === 'model')?.text === 'Rev A';
        }, null, { timeout: 4000 }).catch(() => undefined);
        const doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.entities) === JSON.stringify(original.entities), 'One Ctrl+Z must restore every Model object');
        assert(JSON.stringify(doc.layouts.map((l) => l.paperEntities)) === JSON.stringify(original.layouts.map((l) => l.paperEntities)), 'The same Ctrl+Z must restore the layout');
        return 'Model and layout restored by one Ctrl+Z';
      });

      await recordStep('Command line', 'FIND', 'Same panel, same message; a layout match opens its sheet; locked Replace is off', async () => {
        await submitCli(page, 'FIND');
        await page.getByTestId('find-query-input').waitFor({ state: 'visible', timeout: 4000 });
        await fill('Rev A', 'Rev C');
        const rows = page.getByTestId('find-match-list').locator('button');
        const texts = await rows.allInnerTexts();
        const lockedIdx = texts.findIndex((r) => r.includes('LOCKED'));
        await rows.nth(lockedIdx).click();
        // find-erstat-rest-01: Replace is no dead end on a locked match; it steps past it, and the panel says why.
        assert(!(await page.getByTestId('find-replace-one').isDisabled()), 'Replace must step past a match on a locked layer');
        const why = (await page.getByTestId('find-active-reason').innerText()).trim();
        assert(why.includes('locked layer'), `The reason must be on screen, not only in a tooltip: "${why}"`);
        const sheetIdx = texts.findIndex((r) => r.includes('Sheet A') && !r.includes('LOCKED'));
        await rows.nth(sheetIdx).click();
        await page.waitForFunction((id) => window.__DESK2D_TEST__.getStateSummary().activeSpace === id, LAYOUT_ID, { timeout: 4000 }).catch(() => undefined);
        const summary = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        assert(summary.activeSpace === LAYOUT_ID, `A layout match must show its sheet (activeSpace ${summary.activeSpace})`);
        // User Test R1: the jump zoomed to an empty part of the sheet. The match must be on screen, beside the panel,
        // and readable (the 5 mm text taller than 12 px).
        await waitRaf(page);
        await waitRaf(page);
        // The first sheet row is the REV attribute of the title block (insert 200,20 + attribute 2,2, 4 mm high), the
        // second the layout TEXT (40,40, 5 mm high). Check the one the jump selected.
        const picked = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).selectionIds[0];
        const at = picked === 'tb' ? { x: 206, y: 22, h: 4 } : { x: 45, y: 40, h: 5 };
        const seen = await page.evaluate((at) => {
          const t = window.__DESK2D_TEST__;
          const vp = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
          const dock = document.querySelector('[data-testid="tool-panel-find"]')?.getBoundingClientRect();
          const base = t.paperToScreen(at.x, at.y);
          const top = t.paperToScreen(at.x, at.y + at.h);
          return { base, top, vp: { left: vp.left, top: vp.top, right: vp.right, bottom: vp.bottom }, dock: dock ? { left: dock.left, right: dock.right, top: dock.top, bottom: dock.bottom } : null };
        }, at);
        assert(seen.base && seen.top, 'paperToScreen must work on the layout');
        const sx = seen.vp.left + seen.base.x;
        const sy = seen.vp.top + (seen.base.y + seen.top.y) / 2;
        const onScreen = sx > seen.vp.left && sx < seen.vp.right && sy > seen.vp.top && sy < seen.vp.bottom;
        const underPanel = seen.dock && sx > seen.dock.left && sx < seen.dock.right && sy > seen.dock.top && sy < seen.dock.bottom;
        assert(onScreen && !underPanel, `The sheet match (${picked}) must be visible after the jump: ${JSON.stringify({ sx, sy, ...seen })}`);
        assert(seen.base.y - seen.top.y > 12, `The sheet match (${picked}) must be readable: ${at.h} mm = ${(seen.base.y - seen.top.y).toFixed(1)} px`);
        await page.getByTestId('find-replace-all').click();
        await page.getByTestId('command-outcome-bar').first().waitFor({ state: 'visible', timeout: 4000 });
        const text = await outcome();
        assert(text.includes('Replaced 5 occurrences of "Rev A" with "Rev C"') && text.includes('1 on locked layers not changed (LOCKED)'), `Outcome bar from FIND: "${text}"`);
        const doc = await getActiveDoc(page);
        assert(byId(doc, 'locked').text === 'Rev A' && byId(doc, 'tb').attributes.REV === 'Rev C', 'FIND: same result as the Ribbon');
        await closePanel();
        return text;
      });

      await recordStep('Layers and back', 'Locked note > Layers, then Find again', 'The search is kept; nothing to change is said', async () => {
        await submitCli(page, 'FIND');
        await page.getByTestId('find-query-input').waitFor({ state: 'visible', timeout: 4000 });
        await fill('Rev', 'Rev Z');
        await page.getByTestId('find-open-layers').click();
        await waitRaf(page);
        // At 1280 px Layers takes the dock; reopening Find must give back what was typed (User Test R1).
        if (await page.getByTestId('find-query-input').count() === 0) {
          await submitCli(page, 'FIND');
          await page.getByTestId('find-query-input').waitFor({ state: 'visible', timeout: 4000 });
        }
        const kept = [await page.getByTestId('find-query-input').inputValue(), await page.getByTestId('find-replace-input').inputValue()];
        assert(kept[0] === 'Rev' && kept[1] === 'Rev Z', `Find must keep the search after Layers: ${JSON.stringify(kept)}`);
        // The same text as replacement is no change: no count, no Undo step.
        const undoBefore = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).undoDepth;
        await fill('Rev C', 'Rev C');
        const btn = page.getByTestId('find-replace-all');
        const label = (await btn.innerText()).trim();
        assert(await btn.isDisabled(), `Replace All must be off when nothing would change, got "${label}"`);
        assert(label.endsWith('(0)'), `Replace All must count only real changes, got "${label}"`);
        const undoAfter = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).undoDepth;
        assert(undoAfter === undoBefore, 'No Undo step for nothing');
        // One Esc in a Find field closes the panel, as its close button says (User Test R1).
        await page.getByTestId('find-query-input').press('Escape');
        await page.getByTestId('find-query-input').waitFor({ state: 'detached', timeout: 2000 }).catch(() => undefined);
        assert(await page.getByTestId('find-query-input').count() === 0, 'One Esc in the Find field must close the panel');
        return `kept ${JSON.stringify(kept)} · ${label}`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
