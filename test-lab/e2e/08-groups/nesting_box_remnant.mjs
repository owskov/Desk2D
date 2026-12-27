/**
 * Suite 08 · 8.G[nesting_box_remnant] — a box from the Box Maker nested on a remnant, nested again, and a plate an
 * earlier nesting used, used again as the remnant for another box (core-pladerest-03). Two rules work together here:
 *  - replacing an untouched earlier nest of the same parts, with a message and one Undo (kasse-skaereliste-nest-01);
 *  - nesting on a remnant: the plate is the sheet, a plate an earlier nesting used is a remnant, not a part.
 * Mouse-first at 1366 × 768: Ribbon › Output › Box Maker › Place, Ribbon › Output › Nest on Remnant › click the plate,
 * Apply; again; then a second box with the plate selected › 2D Nesting › Nest on this remnant →. The part list (names,
 * finished and cut size, the remnant row's size on one line) is read at 1366 × 768. Synthetic geometry only.
 */

const REST = { x: 0, y: -1500, w: 900, h: 620 };
const TOL = 1e-6;

const boxOf = (e) => {
  const xs = e.vertices.map((v) => v.x);
  const ys = e.vertices.map((v) => v.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};
const onRest = (b) => b.minX >= REST.x - TOL && b.minY >= REST.y - TOL && b.maxX <= REST.x + REST.w + TOL && b.maxY <= REST.y + REST.h + TOL;
/** True when point p lies strictly inside the closed polygon (ray casting). */
const inPoly = (p, vs) => {
  let inside = false;
  for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
    const a = vs[i], b = vs[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

export default {
  id: 'nesting_box_remnant',
  title: 'Box Maker › Nest on Remnant › again (replaced, one Undo) › second box on the same plate: the two nesting rules work together at 1366 × 768',
  commands: ['FINGERBOX', 'NESTREMNANT', 'NEST'],
  async run(ctx) {
    const { assert, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 } });
    const dialog = () => page.locator('.modal-card');
    const field = (re) => dialog().getByLabel(re);
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const waitNoCommand = () => page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 5000 });
    const waitPrompt = (re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.querySelector('[data-testid="cli-prompt"]')?.textContent || ''), re.source, { timeout: 5000 });
    const cli = async (...steps) => {
      for (const s of steps) await submitCli(page, s);
      await waitNoCommand().catch(() => {});
      await waitRaf(page);
    };
    const clickWorld = async (x, y, shift = false) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y, shift ? { modifiers: ['Shift'] } : {});
      await waitRaf(page);
    };
    const clearSelection = async () => {
      for (let i = 0; i < 3 && (await summary()).selectionIds.length > 0; i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
      }
    };
    const plates = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.cutListMeta && !e.nestCopy && !e.nestedOutput);
    const copies = (doc, run) => doc.entities.filter((e) => e.nestCopy?.role === 'part' && e.type === 'polyline' && !e.camKerf && (!run || e.nestCopy.run === run));
    const places = (doc, run) => new Set(copies(doc, run).map((e) => `${e.nestCopy.run}:${e.nestCopy.place}`)).size;
    const runs = (doc) => [...new Set(copies(doc).map((e) => e.nestCopy.run))];
    const waitStudio = () => page.getByTestId('nest-apply-btn').waitFor({ state: 'visible', timeout: 8000 });
    const waitRemnantStatus = (n) =>
      page.waitForFunction((src) => new RegExp(src, 'i').test(document.querySelector('[data-testid="nest-status"]')?.textContent || ''), `${n} part\\(s\\) on the remnant`, { timeout: 20000 })
        .catch(async () => { throw new Error(`remnant status: "${(await page.getByTestId('nest-status').innerText().catch(() => '')).slice(0, 200)}"`); });
    const apply = async () => {
      await page.getByTestId('nest-apply-btn').click();
      await page.getByTestId('nest-apply-btn').waitFor({ state: 'detached', timeout: 8000 });
      await waitRaf(page);
    };

    const placeBox = async (w, d, h, at) => {
      await page.keyboard.press('Escape');
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Box Maker$/i);
      await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
      await field(/^Width \(X\)/).fill(String(w));
      await field(/^Depth \(Y\)/).fill(String(d));
      await field(/^Height \(Z\)/).fill(String(h));
      await field(/^Material thickness/).fill('6');
      await field(/^Kerf/).fill('0.15');
      await field(/^Finger width/).fill('12');
      const before = new Set((await plates()).map((p) => p.id));
      await dialog().locator('.modal-footer .btn-primary', { hasText: /Place on Canvas/i }).click();
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEENTITIES', null, { timeout: 5000 });
      const p = await worldToPagePoint(page, at.x, at.y);
      await page.mouse.move(p.x, p.y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
      await page.keyboard.press('Escape');
      await waitNoCommand();
      const added = (await plates()).filter((e) => !before.has(e.id));
      assert(added.length === 6, `6 box plates placed, got ${added.length}`);
      return added;
    };

    /** Clicks the remnant plate's lower edge for Nest on Remnant (verb-first) and waits for the Studio on it. */
    const nestOnRest = async () => {
      await clearSelection();
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Nest on Remnant$/i);
      await waitPrompt(/Click the outline of the remnant/);
      await clickWorld(REST.x + REST.w / 2, REST.y + REST.h);
      await waitStudio();
      return page.getByTestId('nest-remnant-info').innerText();
    };

    // The part list at 1366 × 768: every name whole, every size inside its cell, no tag over a size, the footer in view.
    const assertListReadable = async (label) => {
      const m = await page.evaluate(() => {
        const vpH = window.innerHeight;
        const rows = [...document.querySelectorAll('[data-testid="nest-part-row"]')];
        const bad = [];
        for (const r of rows) {
          const cell = r.querySelector('td.col-part')?.getBoundingClientRect();
          const name = r.querySelector('.nest-part-name');
          if (name && name.scrollHeight > name.clientHeight + 1) bad.push(`name cut: ${name.textContent}`);
          const sub = r.querySelector('.nest-part-sub');
          const size = sub?.querySelector('span:first-child');
          if (!cell || !size) { bad.push('no size'); continue; }
          const range = document.createRange();
          range.selectNodeContents(size);
          const lines = [...range.getClientRects()].filter((x) => x.width > 0);
          const right = Math.max(...lines.map((x) => x.right));
          if (right > cell.right + 0.5) bad.push(`size past the cell: ${size.textContent} (${Math.round(right)} > ${Math.round(cell.right)})`);
          const finished = size.matches('[data-testid="nest-part-finished-cut"]');
          // Finished and cut size: one line each. Any other size: one line.
          const expected = finished ? size.querySelectorAll('.nest-part-size-line').length : 1;
          const tops = new Set(lines.map((x) => Math.round(x.top)));
          if (tops.size > expected) bad.push(`size on ${tops.size} lines, expected ${expected}: ${size.textContent}`);
          for (const tag of r.querySelectorAll('.nest-tag')) {
            const t = tag.getBoundingClientRect();
            if (lines.some((x) => x.left < t.right && t.left < x.right && x.top < t.bottom && t.top < x.bottom)) bad.push(`${tag.textContent} over "${size.textContent}"`);
            if (t.right > cell.right + 0.5) bad.push(`tag past the cell: ${tag.textContent}`);
          }
        }
        const footer = ['nest-cancel-btn', 'nest-apply-btn'].every((id) => {
          const b = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
          return Boolean(b && b.height > 0 && b.top >= 0 && b.bottom <= vpH + 1);
        });
        const scroll = document.querySelector('.nest-grid-scroll')?.getBoundingClientRect();
        const visible = scroll ? rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= scroll.top - 1 && b.bottom <= Math.min(scroll.bottom, vpH) + 2; }).length : 0;
        return {
          rows: rows.length,
          visible,
          footer,
          bad,
          names: rows.map((r) => (r.querySelector('.nest-part-name')?.textContent ?? '').replace(/^#\d+/, '').trim()),
          finished: document.querySelectorAll('[data-testid="nest-part-finished-cut"]').length,
          maxRowH: Math.max(0, ...rows.map((r) => Math.round(r.getBoundingClientRect().height))),
        };
      });
      assert(m.bad.length === 0, `${label}: part list not readable at 1366 × 768: ${m.bad.slice(0, 3).join(' | ')}`);
      assert(m.footer, `${label}: Cancel and Apply must stay in view at 1366 × 768`);
      assert(m.visible >= Math.min(4, m.rows), `${label}: at least 4 parts in view without scrolling, got ${m.visible} of ${m.rows}`);
      return m;
    };

    let restId;
    let firstRun = '';
    let afterFirst = null;
    try {
      await recordStep('Box on a remnant', 'Ribbon › Output › Box Maker › Place, then Output › Nest on Remnant › click the plate', 'All 6 plates on the remnant, names and finished/cut size readable at 1366 × 768', async () => {
        await startBlankViaRibbon(page);
        await cli('ZOOM', 'W', '-100,-1600', '1600,700');
        await placeBox(240, 160, 100, { x: 0, y: 0 });
        await cli('RECTANG', `${REST.x},${REST.y}`, `${REST.x + REST.w},${REST.y + REST.h}`);
        const plate = (await getActiveDoc(page)).entities.find((e) => {
          if (e.type !== 'polyline') return false;
          const b = boxOf(e);
          return onRest(b) && Math.abs(b.maxX - b.minX - REST.w) < TOL && Math.abs(b.maxY - b.minY - REST.h) < TOL;
        });
        assert(plate, 'the remnant rectangle was created');
        restId = plate.id;
        await cli('ZOOM', 'E');
        const info = await nestOnRest();
        assert(/900([.,]0+)?\s*×\s*620([.,]0+)?/.test(info) && /\b0 cut-out/i.test(info), `remnant 900 × 620 with 0 cut-outs: ${info}`);
        assert((await page.getByTestId('nest-part-row').count()) === 6, 'the 6 box plates are the parts');
        await waitRemnantStatus(6);
        const m = await assertListReadable('first nest');
        assert(m.finished === 6, `every box plate shows its finished and cut size, got ${m.finished}`);
        assert(['Bottom', 'Lid', 'Front', 'Back', 'Left side', 'Right side'].every((n) => m.names.some((x) => x.startsWith(n))), `the plates keep their names: ${m.names.join(', ')}`);
        await inspectOpenModalForDeadEnd(page, 'Nest on Remnant with a box');
        const undo0 = (await summary()).undoDepth;
        await apply();
        afterFirst = await getActiveDoc(page);
        assert((await summary()).undoDepth === undo0 + 1, 'one Undo step');
        assert(places(afterFirst) === 6 && runs(afterFirst).length === 1, `6 plates on the remnant, got ${places(afterFirst)} in ${runs(afterFirst).length} nests`);
        firstRun = runs(afterFirst)[0];
        for (const e of copies(afterFirst)) assert(onRest(boxOf(e)), `a plate outside the remnant: ${JSON.stringify(boxOf(e))}`);
        return `remnant ${info.replace(/\s+/g, ' ').slice(0, 60)}; ${m.rows} rows (max ${m.maxRowH} px, ${m.visible} in view): ${m.names.join(', ')}`;
      });

      await recordStep('The same box nested again on the remnant', 'Output › Nest on Remnant › click the plate › Apply › Ctrl+Z', 'Earlier nest replaced with a message and one Undo; its plates are not cut-outs; the plate stays a remnant', async () => {
        const info = await nestOnRest();
        // The earlier copies of the box go on Apply: they are not cut-outs to keep free (before: "6 cut-out(s)").
        assert(/\b0 cut-out/i.test(info), `the earlier copies of the same box are not cut-outs: ${info}`);
        assert((await page.getByTestId('nest-part-row').count()) === 6, 'the 6 box plates are the parts again');
        await waitRemnantStatus(6);
        assert((await page.getByTestId('nest-prior-ask').count()) === 0, 'an untouched earlier nest on the remnant is replaced without asking');
        await assertListReadable('nested again');
        const undo0 = (await summary()).undoDepth;
        await apply();
        const after = await getActiveDoc(page);
        const logs = (await summary()).lastLogs.join(' ');
        assert(/Replaced the earlier nest of the same parts \(1 sheet\)\. Ctrl\+Z brings it back/.test(logs), `the replace message: ${logs.slice(-300)}`);
        assert((await summary()).undoDepth === undo0 + 1, 'one Undo step');
        assert(places(after) === 6 && runs(after).length === 1 && !runs(after).includes(firstRun), `the box once, in the new nest: ${places(after)} plates in ${runs(after).join(', ')}`);
        for (const e of copies(after)) assert(onRest(boxOf(e)), `a plate outside the remnant: ${JSON.stringify(boxOf(e))}`);
        const rest = after.entities.filter((e) => e.type === 'polyline' && !e.nestCopy && !e.cutListMeta);
        assert(rest.length === 1, `the remnant plate stays: ${rest.length}`);
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Control+z');
        await page.waitForFunction((run) => {
          const doc = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return doc.entities.some((e) => e.nestCopy?.run === run);
        }, firstRun, { timeout: 8000 });
        const undone = await getActiveDoc(page);
        assert(undone.entities.length === afterFirst.entities.length && places(undone, firstRun) === 6, 'Ctrl+Z brings the earlier nest back');
        return `0 cut-outs, no question; "${logs.match(/NEST: Replaced[^.]*\./)?.[0]}"; Ctrl+Z → earlier nest back (${undone.entities.length} objects)`;
      });

      await recordStep('A plate an earlier nesting used, used again', 'Second box › select it and the plate › Output › 2D Nesting › Nest on this remnant → › Apply', 'The plate is a remnant, not a part; the first box stays and is kept free', async () => {
        const doc0 = await getActiveDoc(page);
        const top = Math.max(...doc0.entities.filter((e) => e.type === 'polyline').map((e) => boxOf(e).maxY));
        await cli('ZOOM', 'W', `-100,${REST.y - 100}`, `1600,${top + 700}`);
        const box2 = await placeBox(120, 80, 60, { x: 0, y: top + 200 });
        await cli('ZOOM', 'E');
        await clearSelection();
        // A window around the second box (it lies alone above the rest), then Shift+click the plate's edge.
        const bb = box2.map(boxOf).reduce((m, b) => ({ minX: Math.min(m.minX, b.minX), minY: Math.min(m.minY, b.minY), maxX: Math.max(m.maxX, b.maxX), maxY: Math.max(m.maxY, b.maxY) }));
        await cli('ZOOM', 'W', `${bb.minX - 150},${bb.minY - 150}`, `${bb.maxX + 150},${bb.maxY + 150}`);
        const w1 = await worldToPagePoint(page, bb.minX - 40, bb.minY - 40);
        const w2 = await worldToPagePoint(page, bb.maxX + 40, bb.maxY + 40);
        await page.mouse.move(Math.min(w1.x, w2.x), Math.max(w1.y, w2.y));
        await page.mouse.down();
        await page.mouse.move(Math.max(w1.x, w2.x), Math.min(w1.y, w2.y), { steps: 10 });
        await page.mouse.up();
        await waitRaf(page);
        const winSel = (await summary()).selectionIds.length;
        await cli('ZOOM', 'E');
        // The first nest puts its sheet label over the middle of the top edge.
        await clickWorld(REST.x + REST.w, REST.y + REST.h / 2, true);
        const ids = (await summary()).selectionIds;
        const sel = ids.length;
        const picked = (await getActiveDoc(page)).entities.filter((e) => ids.includes(e.id)).map((e) => e.type);
        assert(ids.includes(restId) && box2.every((e) => ids.includes(e.id)), `expected the original remnant and six new plates, got ${picked}`);
        assert(sel === 7, `the second box and the plate selected, got ${sel} (window ${winSel})`);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
        const suspect = page.locator('[data-testid="nest-prep-suspect"][data-kind="remnant"]');
        await suspect.waitFor({ state: 'visible', timeout: 10000 });
        assert((await suspect.getAttribute('data-state')) === 'left-out', 'the plate an earlier nesting used starts unticked as a remnant');
        const flagged = await page.locator('[data-testid="nest-part-row"]').evaluateAll((rows) => rows.filter((r) => /remnant/i.test(r.querySelector('[data-testid="nest-part-suspect-tag"]')?.textContent ?? '')).map((r) => ({ on: !!r.querySelector('.col-check input')?.checked, size: r.querySelector('.nest-part-sub > span')?.textContent ?? '' })));
        assert(flagged.length === 1 && !flagged[0].on && /900([.,]0+)?×620([.,]0+)? mm/.test(flagged[0].size), `the plate is one unticked remnant row, its size on one line: ${JSON.stringify(flagged)}`);
        const both = await assertListReadable('remnant among the box plates');
        await page.getByTestId('nest-prep-nest-on-remnant').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-source-remnant"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
        const info = await page.getByTestId('nest-remnant-info').innerText();
        const holes = Number(info.match(/(\d+) cut-out/i)?.[1] ?? NaN);
        assert(holes >= 6, `the first box's plates on the remnant are cut-outs kept free: ${info}`);
        assert((await page.getByTestId('nest-part-row').count()) === 6, 'the 6 plates of the second box are the parts');
        await waitRemnantStatus(6);
        assert((await page.getByTestId('nest-prior-ask').count()) === 0, 'a nest of other parts is not asked about');
        await assertListReadable('second box on the plate');
        const undo0 = (await summary()).undoDepth;
        await apply();
        const after = await getActiveDoc(page);
        assert((await summary()).undoDepth === undo0 + 1, 'one Undo step');
        assert(places(after, firstRun) === 6, `the first box stays on the plate: ${places(after, firstRun)}`);
        const newRun = runs(after).find((r) => r !== firstRun);
        assert(newRun && places(after, newRun) === 6, `the second box is on the plate: ${places(after, newRun)}`);
        const logs = (await summary()).lastLogs.join(' ');
        assert(!/Replaced the earlier/.test(logs.split('NEST (remnant)').pop() ?? ''), 'nothing replaced');
        const first = copies(after, firstRun);
        for (const e of copies(after, newRun)) {
          assert(onRest(boxOf(e)), `a plate of the second box outside the remnant: ${JSON.stringify(boxOf(e))}`);
          const hit = first.find((f) => e.vertices.some((v) => inPoly(v, f.vertices)) || f.vertices.some((v) => inPoly(v, e.vertices)));
          assert(!hit, `a plate of the second box lies on a plate of the first box`);
        }
        return `${both.rows} rows with the remnant row; ${info.replace(/\s+/g, ' ').slice(0, 70)}; first box 6 + second box 6 on the plate, none overlapping`;
      });

      await recordStep('Whole drawing with the first box left out', 'Ctrl+Z › Output › 2D Nesting (whole drawing) › untick the first box › Nest on this remnant → › Apply', 'A box left out keeps its earlier nest on the plate, kept free', async () => {
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Control+z');
        await page.waitForFunction((run) => {
          const doc = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return new Set(doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.nestCopy.run)).size === 1
            && doc.entities.some((e) => e.nestCopy?.run === run);
        }, firstRun, { timeout: 8000 });
        await clearSelection();
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
        await page.locator('[data-testid="nest-prep-suspect"][data-kind="remnant"]').waitFor({ state: 'visible', timeout: 10000 });
        // The first box (finished 252 × 172, 252 × 112 and 172 × 112) is left out; the second box goes on the plate.
        const firstRows = page.locator('[data-testid="nest-part-row"]').filter({ hasText: /finished (252|172) × / });
        assert((await firstRows.count()) === 6, `the first box's 6 plates are listed, got ${await firstRows.count()}`);
        for (let i = 0; i < 6; i++) await firstRows.nth(i).locator('.col-check input').uncheck();
        await page.getByTestId('nest-prep-nest-on-remnant').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-source-remnant"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
        await waitRemnantStatus(6);
        const info = await page.getByTestId('nest-remnant-info').innerText();
        const holes = Number(info.match(/(\d+) cut-out/i)?.[1] ?? NaN);
        assert(holes >= 6, `the first box was left out: its plates on the remnant are cut-outs kept free: ${info}`);
        assert((await page.getByTestId('nest-prior-ask').count()) === 0, 'a nest of parts left out is not asked about');
        await assertListReadable('whole drawing, first box left out');
        await apply();
        const after = await getActiveDoc(page);
        assert(places(after, firstRun) === 6, `the first box's nest stays: ${places(after, firstRun)}`);
        const newRun = runs(after).find((r) => r !== firstRun);
        assert(newRun && places(after, newRun) === 6, `the second box is on the plate: ${places(after, newRun)}`);
        const first = copies(after, firstRun);
        for (const e of copies(after, newRun)) {
          assert(onRest(boxOf(e)), `a plate of the second box outside the remnant: ${JSON.stringify(boxOf(e))}`);
          assert(!first.some((f) => e.vertices.some((v) => inPoly(v, f.vertices)) || f.vertices.some((v) => inPoly(v, e.vertices))), 'a plate of the second box lies on a plate of the first box');
        }
        return `${info.replace(/\s+/g, ' ').slice(0, 70)}; first box kept (6), second box 6 on the plate, none overlapping`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};

