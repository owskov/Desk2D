// Suite 08 · 8.G[nesting_remnant_as_part] — a remnant sheet drawn among the parts is not quietly nested as a part
// in standard 2D Nesting (nesting-pladerest K2, point 4; AGENTS.md §7: no dead end, visible outcome, one Undo).
// Synthetic DXF from test-lab/fixtures/nest-remnant-as-part-dxf.mjs, opened through File › Open, Preview off:
//   1. The L-shaped remnant with "RESTPLADE …" inside it starts unticked with the reason, the count says so, and the
//      three parts stay ticked ("ARMREST" in a part is no remnant word).
//   2. "Nest it as a part" ticks it, and it stays ticked for that nesting; "Leave it out" unticks it again.
//   3. "Nest on this remnant →" nests the two small parts on it: inside the L, outside the notch, clear of the hole;
//      the 700 × 80 bar is not placed, with the reason. Apply adds the two in one undo step.
//   4. With only the remnant selected, the Studio offers to nest the drawing's parts on it instead of an empty nest.
//   5. In Italian the list's status ("Non posizionato") stays inside its column, clear of the × beside it.
//   6. At 1366 × 768, parts from another open tab show their own name (the file on its own line) and their size uncut.

import { BAR, PARTS, REMNANT, remnantAmongParts } from '../../fixtures/nest-remnant-as-part-dxf.mjs';

const TOL = 1e-6;

export default {
  id: 'nesting_remnant_as_part',
  title: '2D Nesting: a remnant drawn among the parts starts unticked, with Nest on this remnant →',
  commands: ['NEST', 'NESTREMNANT'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd, getActiveDoc, worldToPagePoint, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const openFile = async (name, dxf) => {
      await page.setInputFiles('[data-testid="file-open-input"]', { name, mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
      await page.locator(`.doc-tab.active[title^="${name}"]`).waitFor({ timeout: 15000 });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0, null, { timeout: 15000 });
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const openNesting = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
      await waitRaf(page);
    };
    const closeNesting = async () => {
      for (let i = 0; i < 3 && (await page.getByTestId('nest-apply-btn').count()) > 0; i++) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
        const discard = page.getByTestId('nest-discard-close-btn');
        if (await discard.isVisible().catch(() => false)) await discard.click();
      }
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 10000 });
      await waitRaf(page);
    };
    const partRows = () =>
      page.locator('[data-testid="nest-part-row"]').evaluateAll((rows) =>
        rows.map((r) => {
          const size = (r.querySelector('.nest-part-sub span')?.textContent ?? '').match(/([\d.,]+)\s*×\s*([\d.,]+)/);
          const num = (s) => Math.round(Number(String(s).replace(',', '.')));
          return {
            w: size ? num(size[1]) : NaN,
            h: size ? num(size[2]) : NaN,
            on: !!r.querySelector('.col-check input')?.checked,
            tag: r.querySelector('[data-testid="nest-part-suspect-tag"]')?.textContent ?? '',
          };
        }),
      );
    const fmtRows = (rows) => rows.map((r) => `${r.w}x${r.h}${r.on ? '' : ' off'}${r.tag ? ` [${r.tag}]` : ''}`).join(', ');
    const noDeadEnd = async (label) => {
      const info = await inspectOpenModalForDeadEnd(page);
      assert(info?.open && !info.isDeadEnd, `${label}: the nesting window is a dead end: ${JSON.stringify(info).slice(0, 300)}`);
    };
    const remnantSuspect = page.locator('[data-testid="nest-prep-suspect"][data-kind="remnant"]');
    const waitState = (state) =>
      page.waitForFunction((s) => document.querySelector('[data-testid="nest-prep-suspect"][data-kind="remnant"]')?.getAttribute('data-state') === s, state, { timeout: 8000 });
    const waitRemnantStatus = () =>
      page.waitForFunction(() => /on the remnant/i.test(document.querySelector('[data-testid="nest-status"]')?.textContent || ''), null, { timeout: 15000 });
    const isRemnant = (r) => r.w === REMNANT.w && r.h === REMNANT.h;

    try {
      await recordStep('Remnant among the parts', 'File › Open › Output › 2D Nesting', 'Remnant unticked with the reason, parts ticked', async () => {
        await openFile('Remnant-among-parts.dxf', remnantAmongParts());
        await openNesting();
        await remnantSuspect.waitFor({ state: 'visible', timeout: 10000 });
        const text = await remnantSuspect.innerText();
        assert((await remnantSuspect.getAttribute('data-state')) === 'left-out' && /RESTPLADE/.test(text) && /remnant sheet/i.test(text), `remnant left out with the reason: ${text}`);
        const rows = await partRows();
        assert(rows.length === 4, `remnant and 3 parts listed: ${fmtRows(rows)}`);
        assert(rows.some((r) => isRemnant(r) && !r.on && /remnant/i.test(r.tag)), `remnant row unticked and tagged: ${fmtRows(rows)}`);
        for (const p of [...PARTS, BAR]) assert(rows.some((r) => r.w === p.w && r.h === p.h && r.on && !r.tag), `part ${p.w}x${p.h} ticked: ${fmtRows(rows)}`);
        const count = await page.getByTestId('nest-parts-remnant-off').innerText();
        assert(/1 remnant sheet not nested/i.test(count), `the count says so: ${count}`);
        assert(await page.getByTestId('nest-prep-nest-on-remnant').isVisible(), 'Nest on this remnant → is offered');
        await noDeadEnd('remnant among parts');
        return `${text.split('.')[0]}; ${fmtRows(rows)}; ${count}`;
      });

      await recordStep('Remnant among the parts', '2D Nesting › Nest it as a part / Leave it out', 'Ticked on request and stays ticked', async () => {
        await remnantSuspect.getByTestId('nest-prep-suspect-toggle').click();
        await waitState('included');
        let rows = await partRows();
        assert(rows.some((r) => isRemnant(r) && r.on), `ticked on request: ${fmtRows(rows)}`);
        assert((await page.getByTestId('nest-parts-remnant-off').count()) === 0, 'count no longer says not nested');
        // Another setting changes the nesting: the choice stays.
        const spacing = page.getByTestId('nest-gap');
        if ((await spacing.count()) > 0) {
          await spacing.fill('6');
          await spacing.press('Tab');
          await waitRaf(page);
        }
        rows = await partRows();
        assert(rows.some((r) => isRemnant(r) && r.on), `still ticked after a change: ${fmtRows(rows)}`);
        await remnantSuspect.getByTestId('nest-prep-suspect-toggle').click();
        await waitState('left-out');
        rows = await partRows();
        assert(rows.some((r) => isRemnant(r) && !r.on), `unticked again: ${fmtRows(rows)}`);
        return 'Nest it as a part → ticked, kept after a change; Leave it out → unticked';
      });

      await recordStep('Remnant among the parts', '2D Nesting › Nest on this remnant → › Apply to Drawing', 'Parts inside the L, clear of notch and hole, one undo', async () => {
        const base = await getActiveDoc(page);
        await page.getByTestId('nest-prep-nest-on-remnant').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-source-remnant"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
        const info = await page.getByTestId('nest-remnant-info').innerText();
        assert(/520([.,]0+)?\s*×\s*360([.,]0+)?/.test(info) && /1 cut-out/i.test(info), `remnant info 520 × 360 with 1 cut-out: ${info}`);
        const rows = await partRows();
        assert(rows.length === 3 && rows.every((r) => r.on), `the three parts go to the remnant: ${fmtRows(rows)}`);
        await waitRemnantStatus();
        const status = await page.getByTestId('nest-status').innerText();
        assert(/2 part\(s\) on the remnant/i.test(status) && /1 part\(s\) do not fit/i.test(status), `status: 2 on the remnant, 1 not placed: ${status}`);
        const barPill = await page.locator('[data-testid="nest-part-row"]').evaluateAll((trs, bar) => {
          for (const r of trs) {
            const m = (r.querySelector('.nest-part-sub span')?.textContent ?? '').match(/([\d.,]+)\s*×\s*([\d.,]+)/);
            if (m && Math.round(Number(m[1].replace(',', '.'))) === bar.w) {
              const pill = r.querySelector('.col-status .nest-status-pill');
              return { text: pill?.textContent ?? '', title: pill?.getAttribute('title') ?? '' };
            }
          }
          return null;
        }, BAR);
        assert(barPill && /unplaced|oversized/i.test(barPill.text) && barPill.title.length > 10, `the bar is not placed, with the reason: ${JSON.stringify(barPill)}`);
        await noDeadEnd('nest on this remnant');
        const undo0 = (await summary()).undoDepth;
        await page.getByTestId('nest-apply-btn').click();
        await page.getByTestId('nest-apply-btn').waitFor({ state: 'detached', timeout: 8000 });
        await waitRaf(page);
        const after = await getActiveDoc(page);
        const added = after.entities.filter((e) => !base.entities.some((b) => b.id === e.id) && e.type === 'polyline' && e.nestCopy?.role === 'part');
        assert(added.length === 2, `2 parts added on the remnant, got ${added.length}`);
        for (const e of added) {
          const xs = e.vertices.map((v) => v.x), ys = e.vertices.map((v) => v.y);
          const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
          assert(b.minX >= -TOL && b.minY >= -TOL && b.maxX <= REMNANT.w + TOL && b.maxY <= REMNANT.h + TOL, `part outside the remnant: ${JSON.stringify(b)}`);
          assert(!(b.maxX > REMNANT.notch.minX + TOL && b.maxY > REMNANT.notch.minY + TOL), `part in the notch: ${JSON.stringify(b)}`);
          const cx = Math.max(b.minX, Math.min(REMNANT.hole.x, b.maxX)), cy = Math.max(b.minY, Math.min(REMNANT.hole.y, b.maxY));
          assert(Math.hypot(cx - REMNANT.hole.x, cy - REMNANT.hole.y) >= REMNANT.hole.r - TOL, `part over the hole: ${JSON.stringify(b)}`);
          // The rounded corner: nothing beyond the 45° chord's outside of the arc is reachable for a rectangle here.
          assert(!(b.maxX > 470 + TOL && b.minY < 50 - TOL), `part in the rounded corner: ${JSON.stringify(b)}`);
        }
        const s = await summary();
        assert(s.undoDepth === undo0 + 1, `one undo step, got +${s.undoDepth - undo0}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, base.entities.length, { timeout: 8000 });
        return `${info.replace(/\s+/g, ' ').slice(0, 80)}; 2 parts inside, bar ${barPill.text} (${barPill.title.slice(0, 60)}); Ctrl+Z restored ${base.entities.length} objects`;
      });

      await recordStep('Only the remnant selected', 'Select the remnant › Output › 2D Nesting › Nest on this remnant →', 'Offer instead of an empty nest', async () => {
        const doc = await getActiveDoc(page);
        const rest = doc.entities.find((e) => e.type === 'polyline' && e.vertices?.length === REMNANT.pts.length);
        assert(rest, 'remnant outline in the drawing');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        const p = await worldToPagePoint(page, 150, 0);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        const sel = (await summary()).selectionIds;
        assert(sel.length === 1 && sel[0] === rest.id, `only the remnant selected: ${JSON.stringify(sel)}`);
        await openNesting();
        const offer = page.getByTestId('nest-only-remnant-offer');
        await offer.waitFor({ state: 'visible', timeout: 10000 });
        const text = await offer.innerText();
        assert(/remnant sheet/i.test(text), `offer explains: ${text}`);
        await noDeadEnd('only remnant');
        await page.getByTestId('nest-only-remnant-go').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-source-remnant"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
        const rows = await partRows();
        assert(rows.length === 3 && rows.every((r) => r.on), `the drawing's parts go on it: ${fmtRows(rows)}`);
        await waitRemnantStatus();
        await closeNesting();
        return `${text.split('.')[0]}; → remnant mode with ${fmtRows(rows)}`;
      });

      await recordStep('Remnant among the parts, in Italian', 'NEST › Nest on this remnant →', 'Status stays inside its column', async () => {
        await page.evaluate(() => localStorage.setItem('desk2d_ui_language_v1', 'it'));
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
        await openFile('Avanzo-tra-i-pezzi.dxf', remnantAmongParts());
        await submitCli(page, 'NEST');
        await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
        await remnantSuspect.waitFor({ state: 'visible', timeout: 10000 });
        const why = await remnantSuspect.innerText();
        assert(/ritaglio/i.test(why) && !/looks like|remnant sheet/i.test(why), `the reason is in Italian: ${why}`);
        await page.getByTestId('nest-prep-nest-on-remnant').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-source-remnant"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
        // Wait for the remnant run itself (the bar does not fit on the remnant), not the stock-sheet preview before it.
        await page.waitForFunction(() => [...document.querySelectorAll('.col-status .nest-status-pill')].some((p) => /Non posizionato|Troppo grande/.test(p.textContent || '')), null, { timeout: 15000 });
        await waitRaf(page);
        const boxes = await page.locator('[data-testid="nest-part-row"]').evaluateAll((trs) =>
          trs.map((r) => {
            const cell = r.querySelector('td.col-status')?.getBoundingClientRect();
            const pill = r.querySelector('.col-status .nest-status-pill')?.getBoundingClientRect();
            const next = r.querySelector('td.col-status')?.nextElementSibling?.getBoundingClientRect();
            const text = r.querySelector('.col-status .nest-status-pill')?.textContent ?? '';
            return { text, inside: !!cell && !!pill && pill.left >= cell.left - 0.5 && pill.right <= cell.right + 0.5, clear: !next || next.width === 0 || !pill || pill.right <= next.left + 0.5 };
          }),
        );
        assert(boxes.some((b) => /Non posizionato|Troppo grande/.test(b.text)), `the bar shows an Italian status: ${JSON.stringify(boxes)}`);
        assert(boxes.every((b) => b.inside && b.clear), `every status stays inside its column: ${JSON.stringify(boxes)}`);
        // User Test core-pladerest-01 R1: one decimal mark on the screen, "at most" translated, no tag cut off.
        const kpi = await page.locator('.nest-kpi-val.accent').first().innerText();
        const info = await page.getByTestId('nest-remnant-info').innerText();
        assert(/^\d+,\d%$/.test(kpi.trim()) && /520,0\s*×\s*360,0/.test(info), `decimal comma in Italian: ${kpi} · ${info}`);
        const reason = await page.locator('.col-status .nest-status-pill.warn').first().getAttribute('title');
        assert(/al massimo/.test(reason ?? '') && !/at most|Larger than/.test(reason ?? ''), `the reason is in Italian: ${reason}`);
        const clipped = await page.locator('[data-testid="nest-part-row"] .nest-part-sub .nest-tag').evaluateAll((tags) =>
          tags.filter((t) => { const sub = t.closest('.nest-part-sub').getBoundingClientRect(); const r = t.getBoundingClientRect(); return r.right > sub.right + 0.5 || r.bottom > sub.bottom + 0.5; }).map((t) => t.textContent));
        assert(clipped.length === 0, `no tag is cut off beside the size: ${JSON.stringify(clipped)}`);
        const cutChips = await page.locator('[data-testid="nest-sheet-part-chip"] .nest-sheet-part-name').evaluateAll((ns) =>
          ns.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.textContent));
        assert(cutChips.length === 0, `no chip name is cut in Italian: ${JSON.stringify(cutChips)}`);
        await closeNesting();
        await page.evaluate(() => localStorage.setItem('desk2d_ui_language_v1', 'en'));
        return `reason in Italian; statuses ${boxes.map((b) => b.text).join(' / ')} inside their column`;
      });

      await recordStep('Parts from an open tab at 1366 × 768', 'Open two drawings › NEST › + Open Tabs', 'Part names and sizes are read, not cut', async () => {
        // User Test core-pladerest-01 R2: a long file name filled the name lines ("worksho / p-job-…") and the size was cut.
        await page.setViewportSize({ width: 1366, height: 768 });
        const longName = 'workshop-job-with-a-long-file-name-mm.dxf';
        await openFile(longName, remnantAmongParts());
        await openFile('Next-morning.dxf', remnantAmongParts());
        await submitCli(page, 'NEST');
        await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
        await page.getByTestId('nest-import-tabs-btn').click();
        await page.waitForSelector('[data-testid="nest-part-file"]', { timeout: 20000 });
        await waitRaf(page);
        const rows = await page.locator('[data-testid="nest-part-row"]').evaluateAll((trs) =>
          trs.map((r) => {
            const name = r.querySelector('.nest-part-name');
            const dims = r.querySelector('.nest-part-dims');
            const cell = r.querySelector('td.col-part')?.getBoundingClientRect();
            const d = dims?.getBoundingClientRect();
            return {
              name: name?.textContent ?? '',
              file: r.querySelector('[data-testid="nest-part-file"]')?.getAttribute('title') ?? '',
              nameCut: !!name && name.scrollHeight > name.clientHeight + 1,
              dims: dims?.textContent ?? '',
              dimsCut: !!cell && !!d && (d.right > cell.right + 0.5 || dims.scrollWidth > dims.clientWidth + 1),
            };
          }),
        );
        const fromTab = rows.filter((r) => r.file === longName);
        assert(fromTab.length >= 3, `the other tab's parts come in with their file on a line of its own: ${JSON.stringify(rows)}`);
        assert(fromTab.every((r) => !r.name.includes(longName)), `the name line holds the part's own name: ${JSON.stringify(fromTab)}`);
        assert(rows.every((r) => !r.nameCut && !r.dimsCut), `no part name or size is cut at 1366 × 768: ${JSON.stringify(rows.filter((r) => r.nameCut || r.dimsCut))}`);
        // User Test core-pladerest-01 R3: a chip name was cut ("1 Loc…"), and one sheet's chips were hidden under the totals
        // when a part was not placed. A 650 × 400 sheet holds every part but the 700 mm bars.
        await page.getByTestId('nest-sheet-w').fill('650');
        await page.getByTestId('nest-sheet-h').fill('400');
        await page.getByTestId('nest-sheet-h').press('Tab');
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-sheet-overview"] .nest-ov-unplaced-chip').length > 0, null, { timeout: 20000 });
        await page.waitForSelector('[data-testid="nest-sheet-part-chip"]', { timeout: 20000 });
        await waitRaf(page);
        const ov = await page.evaluate(() => {
          const scroll = document.querySelector('[data-testid="nest-sheet-parts"]');
          const sheets = scroll ? scroll.querySelectorAll('tbody tr').length : 0;
          const cut = [...document.querySelectorAll('[data-testid="nest-sheet-part-chip"] .nest-sheet-part-name')]
            .filter((n) => n.scrollWidth > n.clientWidth + 1)
            .map((n) => n.textContent);
          const unplaced = document.querySelectorAll('[data-testid="nest-sheet-overview"] .nest-ov-unplaced-chip').length;
          const capped = sheets === 1 && !!scroll && getComputedStyle(scroll).maxHeight !== 'none';
          return { sheets, unplaced, capped, hidden: sheets === 1 && !!scroll && scroll.scrollHeight > scroll.clientHeight + 1, cut };
        });
        assert(ov.sheets === 1 && ov.unplaced > 0, `the check runs on one sheet with an unplaced part: ${JSON.stringify(ov)}`);
        assert(!ov.hidden && !ov.capped, `one sheet's chips are all in view, not capped or scrolled away: ${JSON.stringify(ov)}`);
        assert(ov.cut.length === 0, `no chip name is cut: ${JSON.stringify(ov.cut)}`);
        await closeNesting();
        await page.setViewportSize({ width: 1440, height: 900 });
        return `overview ${JSON.stringify(ov)}; ${fromTab.length} parts from the other tab: ${fromTab.map((r) => r.name.replace(/^#\d+/, '').trim()).join(', ')}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
