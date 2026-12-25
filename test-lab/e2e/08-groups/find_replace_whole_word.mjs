// Find & Replace changes only what was asked for and what can be seen (find-erstat-rest-01). Replace All of 4711-A
// used to turn "Ref. 4711-AB" into "4711-BB" without a word. A synthetic .f2d is opened the way a user opens a drawing.
//
// Facit for 4711-A → 4711-B with Whole words only (on from the start): 13 whole matches, 1 on a locked layer and 2 on
// layers that are off or frozen. 4 are part of a longer word (4711-AB, 4711-A/2, an MTEXT that shows 4711-AB, the
// table title) and are not changed. Replace All offers 12, or 10 without the hidden ones, and the message says the
// same number. One Ctrl+Z takes it all back. Replace one at a time steps past the locked match by itself.
export const LAYOUT_ID = 'layout-find-ww';
export const QUERY = '4711-A';
export const REPLACEMENT = '4711-B';

export function fixture(blank) {
  const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
  const text = (id, text, x, y, layer = '0') => ({ ...base, id, layer, type: 'text', position: { x, y }, text, height: 5, rotation: 0, align: 'left' });
  const line = (id, x1, y1, x2, y2) => ({ ...base, id, layer: '0', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const layer0 = blank.layers.find((l) => l.name === '0') ?? blank.layers[0];
  const layout = blank.layouts[0] ?? {};
  return {
    format: 'Free2dCad',
    schemaVersion: 4,
    document: {
      ...blank,
      name: 'FindWholeWord',
      layers: [
        ...blank.layers,
        { ...layer0, name: 'OFF', visible: false },
        { ...layer0, name: 'FROZEN', frozen: true },
        { ...layer0, name: 'LOCKED', locked: true },
      ],
      blocks: {
        ...blank.blocks,
        TWIN: {
          name: 'TWIN', basePoint: { x: 0, y: 0 }, entities: [line('tw-l', 0, 0, 40, 0)],
          attDefs: [
            { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: 4 }, height: 4 },
            { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: -8 }, height: 4 },
          ],
        },
      },
      entities: [
        text('ab', 'Ref. 4711-AB', 0, 0),
        text('dot', '4711-A.', 0, 10),
        text('par', '(4711-A)', 0, 20),
        text('slash', '4711-A/2', 0, 30),
        { ...base, id: 'mt', layer: '0', type: 'mtext', position: { x: 0, y: 60 }, text: '{\\fArial|b1;Pos 4711-A}\\PNote 4711-A', height: 5, width: 80, rotation: 0, lineSpacing: 1.35 },
        { ...base, id: 'mtab', layer: '0', type: 'mtext', position: { x: 0, y: 80 }, text: '{\\C1;4711-A}B', height: 5, width: 80, rotation: 0, lineSpacing: 1.35 },
        text('off', '4711-A', 60, 0, 'OFF'),
        text('frz', '4711-A', 60, 10, 'FROZEN'),
        text('lck', '4711-A', 60, 20, 'LOCKED'),
        { ...base, id: 'dim', layer: '0', type: 'dimension', dimType: 'linear', p1: { x: 100, y: 0 }, p2: { x: 160, y: 0 }, textPos: { x: 130, y: 12 }, textOverride: '<> 4711-A' },
        {
          ...base, id: 'tbl', layer: '0', type: 'table', position: { x: 100, y: 80 }, rows: 1, cols: 2, colWidths: [30, 30], rowHeights: [8],
          cells: [['4711-A', 'Bolt']], textHeight: 3, title: 'Stykliste 4711-AB',
        },
        { ...base, id: 'ldr', layer: '0', type: 'leader', points: [{ x: 200, y: 0 }, { x: 220, y: 20 }], text: 'Se 4711-A', textHeight: 4 },
        { ...base, id: 'twin', layer: '0', type: 'insert', blockName: 'TWIN', position: { x: 200, y: 60 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { POS: '4711-A', 'POS (2)': '4711-A' } },
      ],
      activeSpace: 'model',
      layouts: [{ ...layout, id: LAYOUT_ID, name: 'Sheet A', paperEntities: [text('sheet', 'Rev 4711-A', 40, 40)] }, ...blank.layouts.slice(1)],
    },
  };
}

export default {
  id: 'find_replace_whole_word',
  title: 'Find & Replace: whole words from the start, hidden and locked counted before Replace, reasons in the panel',
  commands: ['FIND'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      const all = (doc) => [...doc.entities, ...doc.layouts.flatMap((l) => l.paperEntities ?? [])];
      const byId = (doc, id) => all(doc).find((e) => e.id === id);
      const textOf = (doc, id) => {
        const e = byId(doc, id);
        return e.type === 'dimension' ? e.textOverride : e.text;
      };
      const outcome = async () => (await page.getByTestId('command-outcome-bar').first().innerText()).replace(/\s+/g, ' ');
      const said = async (id) => (await page.getByTestId(id).innerText()).replace(/\s+/g, ' ').trim();
      const undoDepth = async () => (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).undoDepth;

      let original;
      await recordStep('Open and search by keyboard', 'Ctrl+F, type, Tab, type', 'Whole words on from the start', async () => {
        await ctx.startBlankViaRibbon(page);
        const buffer = Buffer.from(JSON.stringify(fixture(await getActiveDoc(page))), 'utf8');
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'FindWholeWord.f2d', mimeType: 'application/octet-stream', buffer });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('FindWholeWord'), null, { timeout: 15000 });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 13, null, { timeout: 15000 });
        await waitRaf(page);
        original = await getActiveDoc(page);
        await page.locator('canvas').first().click({ position: { x: 700, y: 200 } });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+f');
        const input = page.getByTestId('find-query-input');
        await input.waitFor({ state: 'visible', timeout: 4000 });
        await input.fill('');
        await page.keyboard.type(QUERY);
        await page.keyboard.press('Tab');
        await page.keyboard.type(REPLACEMENT);
        await waitRaf(page);
        const whole = page.getByTestId('find-whole-word');
        assert(await whole.isChecked(), 'Whole words only must be on from the start');
        const count = (await page.getByTestId('find-match-count').innerText()).trim();
        assert(count === '1 / 13', `Count: expected "1 / 13" whole matches, got "${count}"`);
        const btn = (await page.getByTestId('find-replace-all').innerText()).trim();
        assert(btn.endsWith('(12)'), `Replace All must offer 12 (13 minus the locked one), got "${btn}"`);
        const partial = await said('find-partial-note');
        assert(/\b4\b/.test(partial) && partial.includes('4711-AB'), `The panel must say 4 are part of a longer word, e.g. 4711-AB: "${partial}"`);
        const hidden = await said('find-hidden-note');
        assert(/\b2\b/.test(hidden) && hidden.includes('OFF') && hidden.includes('FROZEN'), `The panel must say 2 are on layers that are off or frozen: "${hidden}"`);
        assert(await page.getByTestId('find-include-hidden').isChecked(), 'The hidden ones are included until the user unticks them');
        const locked = await said('find-locked-note');
        assert(locked.includes('1') && locked.includes('LOCKED'), `Locked note: "${locked}"`);
        const rows = await page.getByTestId('find-match-list').locator('button').allInnerTexts();
        assert(!rows.some((r) => r.includes('4711-AB')), `No row may be the longer word 4711-AB: ${JSON.stringify(rows)}`);
        return `${count} · ${btn} · ${partial} · ${hidden}`;
      });

      await recordStep('Leave out the hidden ones and Replace All', 'Untick hidden > Replace All', 'Only whole words, visible and unlocked', async () => {
        await page.getByTestId('find-include-hidden').click();
        await waitRaf(page);
        const btn = (await page.getByTestId('find-replace-all').innerText()).trim();
        assert(btn.endsWith('(10)'), `Replace All without the hidden ones must offer 10, got "${btn}"`);
        await page.getByTestId('find-replace-all').click();
        await page.getByTestId('command-outcome-bar').first().waitFor({ state: 'visible', timeout: 4000 });
        const doc = await getActiveDoc(page);
        const expected = {
          ab: 'Ref. 4711-AB', dot: '4711-B.', par: '(4711-B)', slash: '4711-A/2',
          mt: '{\\fArial|b1;Pos 4711-B}\\PNote 4711-B', mtab: '{\\C1;4711-A}B',
          off: '4711-A', frz: '4711-A', lck: '4711-A', dim: '<> 4711-B', ldr: 'Se 4711-B', sheet: 'Rev 4711-B',
        };
        for (const [id, want] of Object.entries(expected)) {
          assert(textOf(doc, id) === want, `${id}: expected "${want}", got "${textOf(doc, id)}"`);
        }
        const tbl = byId(doc, 'tbl');
        assert(tbl.title === 'Stykliste 4711-AB' && tbl.cells[0][0] === '4711-B', `Table: ${JSON.stringify({ title: tbl.title, cells: tbl.cells })}`);
        const attrs = Object.values(byId(doc, 'twin').attributes);
        assert(attrs.length === 2 && attrs.every((v) => v === '4711-B'), `Both POS fields: ${JSON.stringify(byId(doc, 'twin').attributes)}`);
        const text = await outcome();
        assert(text.includes('Replaced 10 occurrences of "4711-A" with "4711-B"'), `The message must say 10: "${text}"`);
        assert(text.includes('1 on locked layers not changed (LOCKED)'), `The message must name the locked one: "${text}"`);
        assert(/2 not visible.*not changed/.test(text), `The message must name the 2 left on hidden layers: "${text}"`);
        return text;
      });

      await recordStep('One Undo', 'Ctrl+Z', 'Model and layout back as they were', async () => {
        await page.getByTestId('find-query-input').press('Escape');
        await page.getByTestId('find-query-input').waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
        await page.locator('canvas').first().click({ position: { x: 700, y: 200 } });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.entities.find((e) => e.id === 'dot')?.text === '4711-A.';
        }, null, { timeout: 4000 }).catch(() => undefined);
        const doc = await getActiveDoc(page);
        assert(JSON.stringify(doc.entities) === JSON.stringify(original.entities), 'One Ctrl+Z must restore every Model object');
        assert(JSON.stringify(doc.layouts.map((l) => l.paperEntities)) === JSON.stringify(original.layouts.map((l) => l.paperEntities)), 'The same Ctrl+Z must restore the layout');
        return 'restored';
      });

      await recordStep('Whole words off', 'Untick Whole words only', 'Each part of a longer word is marked in the list', async () => {
        await page.keyboard.press('Control+f');
        await page.getByTestId('find-query-input').waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('find-query-input').inputValue() === QUERY, 'The search is kept for the session');
        await page.getByTestId('find-whole-word').click();
        await waitRaf(page);
        const count = (await page.getByTestId('find-match-count').innerText()).trim();
        assert(count === '1 / 17', `Without whole words: expected 17, got "${count}"`);
        const partialRows = page.getByTestId('find-match-list').locator('button[data-partial="true"]');
        const marked = await partialRows.allInnerTexts();
        assert(marked.length === 4 && marked.some((r) => r.includes('4711-AB')), `The 4 parts of longer words must be marked: ${JSON.stringify(marked)}`);
        const partial = await said('find-partial-note');
        assert(/\b4\b/.test(partial), `The panel must say 4 are part of a longer word: "${partial}"`);
        await page.getByTestId('find-whole-word').click();
        await waitRaf(page);
        return `${count} · ${JSON.stringify(marked)}`;
      });

      await recordStep('Replace one at a time', 'Click the locked row, then Replace, Replace', 'The locked match is skipped by Replace itself', async () => {
        await page.getByTestId('find-include-hidden').click(); // back on
        await waitRaf(page);
        const rows = page.getByTestId('find-match-list').locator('button');
        const texts = await rows.allInnerTexts();
        const lockedIdx = texts.findIndex((r) => r.includes('LOCKED'));
        assert(lockedIdx >= 0, `A locked row: ${JSON.stringify(texts)}`);
        await rows.nth(lockedIdx).click();
        const replaceOne = page.getByTestId('find-replace-one');
        assert(!(await replaceOne.isDisabled()), 'Replace must not be a dead end on a locked match');
        const reason = await said('find-active-reason');
        assert(reason.includes('locked'), `The panel must say why this match is not changed: "${reason}"`);
        const before = await undoDepth();
        await replaceOne.click();
        await waitRaf(page);
        assert(await undoDepth() === before, 'Stepping past the locked match changes nothing');
        let doc = await getActiveDoc(page);
        assert(textOf(doc, 'lck') === '4711-A', 'The locked text stays');
        const active = page.getByTestId('find-match-list').locator('button.active');
        assert(!((await active.innerText()).includes('LOCKED')), 'Replace must step to a match that can change');
        await replaceOne.click();
        await page.getByTestId('command-outcome-bar').first().waitFor({ state: 'visible', timeout: 4000 });
        assert(await undoDepth() === before + 1, 'One Replace is one Undo step');
        const text = await outcome();
        assert(text.includes('Replaced 1 occurrence of "4711-A" with "4711-B"'), `Outcome: "${text}"`);
        doc = await getActiveDoc(page);
        const changed = all(doc).filter((e) => JSON.stringify(e) !== JSON.stringify(all(original).find((o) => o.id === e.id)));
        assert(changed.length === 1 && changed[0].id !== 'lck', `Exactly one object changed: ${changed.map((e) => e.id)}`);
        assert(!((await active.innerText()).includes('LOCKED')), 'After Replace the next active match can change');
        return `${text} · changed ${changed[0].id}`;
      });

      await recordStep('Nothing to change', 'Replace With = Find What', 'The reason is in the panel, not only in a tooltip', async () => {
        await page.getByTestId('find-replace-input').fill(QUERY);
        await waitRaf(page);
        assert(await page.getByTestId('find-replace-all').isDisabled(), 'Replace All must be off when nothing would change');
        const reason = await said('find-nothing-reason');
        // 12 whole matches are left after the one Replace: 1 locked, 11 that already read the replacement.
        assert(reason.includes('1 on locked layers') && reason.includes('11 already read "4711-A"'), `The panel must say why nothing changes: "${reason}"`);
        await page.getByTestId('find-query-input').press('Escape');
        return reason;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
