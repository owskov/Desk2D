// Suite 08 · 8.G[dxf_laser_cleanup_nest] — Laser Clean after 2D Nesting (core-laserrens-01, TEAM 92's find).
// Synthetic drawing, opened as DXF: bracket A 100×60 with a Ø20 hole, an engraved line on GRAVERING and its part
// number as text, plate B 50×40 drawn as four loose lines.
// Nest 3 A + 2 B on 600 × 400 › Apply to Drawing. FACIT for the cutting file of the open drawing:
//   Sheets only (the default) → 8 closed cuts on CUT (3 A + 3 holes + 2 B), 3 engraved lines off the cut layer, no
//   original and no sheet frame; Whole drawing → 11 (the originals once more, said in the studio).
// Mouse-first: Ribbon › Output › 2D Nesting › Apply › Esc › Ribbon › Output › Laser Clean › Save / Whole drawing /
// Apply to Drawing + Ctrl+Z (originals never touched), a selection of everything (doubles shown), Undo of the nest
// (no choice, cleaned whole as before) and the nest saved as DXF and opened again with and without its production tags.
// Every file is read back without the Desk2D parser.

import { saveSingleLaserDxf } from './dxf_laser_cleanup.mjs';

const SHEET = { w: 600, h: 400 };

function fixtureDxf() {
  const poly = (layer, pts) => ['0', 'LWPOLYLINE', '8', layer, '90', pts.length, '70', '1', ...pts.flatMap(([x, y]) => ['10', x, '20', y])];
  const circle = (x, y, r) => ['0', 'CIRCLE', '8', 'KONTUR', '10', x, '20', y, '30', 0, '40', r];
  const line = (layer, a, b) => ['0', 'LINE', '8', layer, '10', a[0], '20', a[1], '30', 0, '11', b[0], '21', b[1], '31', 0];
  const rows = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...poly('KONTUR', [[0, 0], [100, 0], [100, 60], [0, 60]]),
    ...circle(30, 30, 10),
    ...line('GRAVERING', [60, 20], [90, 20]),
    // A part number written inside the bracket: Laser Clean removes texts from the packed copies; the original keeps it.
    ...['0', 'LINE', '8', 'BUK', '6', 'DASHED', '10', 5, '20', 50, '30', 0, '11', 95, '21', 50, '31', 0],
    '0', 'TEXT', '8', 'TEKST', '10', 60, '20', 40, '30', 0, '40', 5, '1', 'POS 1',
    // Plate B drawn as four loose lines: Laser Clean joins them in the packed copies; the original stays four lines.
    ...line('KONTUR', [200, 0], [250, 0]),
    ...line('KONTUR', [250, 0], [250, 40]),
    ...line('KONTUR', [250, 40], [200, 40]),
    ...line('KONTUR', [200, 40], [200, 0]),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Independent DXF reader (R12 POLYLINE/VERTEX and R2000 LWPOLYLINE): closed cuts on CUT and lines on other layers. */
function readLaserDxf(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const ents = [];
  let cur = null;
  for (let i = start + 1; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      if (cur && !['VERTEX', 'SEQEND'].includes(cur.type)) ents.push(cur);
      if (v === 'ENDSEC') break;
      cur = { type: v, layer: '', flags: 0, xs: [], ys: [] };
      if (v === 'VERTEX' || v === 'SEQEND') cur.parent = ents[ents.length - 1];
    } else if (cur && c === '8') cur.layer = v;
    else if (cur && c === '70') cur.flags = Number(v);
    // An R12 POLYLINE header carries a dummy 10/20 point; only its VERTEX points are the outline.
    else if (cur && c === '10' && cur.type !== 'POLYLINE') (cur.parent ?? cur).xs.push(Number(v));
    else if (cur && c === '20' && cur.type !== 'POLYLINE') (cur.parent ?? cur).ys.push(Number(v));
    else if (cur && c === '40') cur.r = Number(v);
  }
  const onCut = ents.filter((e) => e.layer.toUpperCase() === 'CUT');
  const closed = onCut.filter((e) => e.type === 'CIRCLE' || ((e.type === 'POLYLINE' || e.type === 'LWPOLYLINE') && (e.flags & 1)));
  const sizes = {};
  for (const e of closed) {
    const key = e.type === 'CIRCLE'
      ? `circle r${Math.round(e.r)}`
      : `rect ${Math.round(Math.max(...e.xs) - Math.min(...e.xs))}x${Math.round(Math.max(...e.ys) - Math.min(...e.ys))}`;
    sizes[key] = (sizes[key] ?? 0) + 1;
  }
  const bigFrame = onCut.some((e) => e.xs.length && Math.max(...e.xs) - Math.min(...e.xs) >= SHEET.w - 1);
  return { closed: closed.length, sizes, marks: ents.filter((e) => e.type === 'LINE' && e.layer.toUpperCase() !== 'CUT').length, bigFrame };
}

// The packing translation comes from the source drawing before Laser Clean.
// The dimensions, holes and engraving offsets come from the fixture, never from the saved file.
export function nestGeometry(brackets, plates) {
  const box = (x, y, w, h) => ({
    type: 'polyline', layer: 'CUT', closed: true,
    vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  });
  return [
    ...brackets.flatMap(({ x, y }) => [
      box(x, y, 100, 60),
      { type: 'circle', layer: 'CUT', center: { x: x + 30, y: y + 30 }, radius: 10 },
      { type: 'line', layer: 'GRAVERING', p1: { x: x + 60, y: y + 20 }, p2: { x: x + 90, y: y + 20 } },
    ]),
    ...plates.map(({ x, y }) => box(x, y, 50, 40)),
  ];
}

export default {
  id: 'dxf_laser_cleanup_nest',
  title: 'Laser Clean after 2D Nesting: Sheets only by default (each part cut once, engraving kept), Whole drawing as a choice, Apply never touches originals, doubles in a selection, Undo and reopened DXF',
  commands: ['LASERCLEAN', 'NEST'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const openLaserClean = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Laser Clean$/);
      await studio.waitFor({ state: 'visible', timeout: 5000 });
      await page.waitForFunction(() => {
        const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
        return rs.length > 0 && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
      }, null, { timeout: 20000 });
    };
    const waitProcessed = () => page.waitForFunction(() => {
      const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
      return rs.length > 0 && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
    }, null, { timeout: 20000 });
    const originalTab = page.locator('.doc-tab-btn', { hasText: /^beslag-nest\.dxf(?:\s*\*)?$/ });
    const checkStudioClosed = async () => {
      await studio.waitFor({ state: 'detached', timeout: 5000 });
      assert(await originalTab.count() === 1, 'Closing Studio must keep the original drawing tab');
      assert(await page.locator('[role="alertdialog"]:visible, [role="dialog"]:visible, .modal-backdrop:visible').count() === 0,
        'Closing Studio must not leave a dialog over the drawing');
    };
    const closeStudio = async () => {
      await page.keyboard.press('Escape');
      // Escape can close Studio immediately. A drawing tab also has a "Close …" button.
      const confirm = studio.getByTestId('bfs-confirm-close');
      if (await confirm.isVisible()) await confirm.getByRole('button', { name: 'Discard & Close', exact: true }).click();
      await checkStudioClosed();
    };
    const originalGeometry = nestGeometry([{ x: 0, y: 0 }], [{ x: 200, y: 0 }]);
    let packedGeometry;
    const saveFile = async (expected, name = 'beslag-nest_laser.dxf') => {
      const { text } = await saveSingleLaserDxf(ctx, page, name, expected);
      return readLaserDxf(text);
    };
    let originals = [];

    try {
      await recordStep('2D Nesting', 'Open DXF › Ribbon › Output › 2D Nesting › Qty 3 + 2 › Apply', '5 packed parts next to their originals', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'beslag-nest.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtureDxf()) });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('beslag-nest'), null, { timeout: 10000 });
        await waitRaf(page);
        originals = (await getActiveDoc(page)).entities.map((e) => JSON.stringify(e));
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        const qty = page.locator('[data-testid="nest-part-qty"]');
        assert((await qty.count()) === 2, `2 parts detected, got ${await qty.count()}`);
        // The bracket is the larger part (first by area or by drawing order): give it 3, the plate 2.
        await qty.nth(0).fill('3');
        await qty.nth(0).press('Tab');
        await qty.nth(1).fill('2');
        await qty.nth(1).press('Tab');
        await page.getByTestId('nest-sheet-w').fill(String(SHEET.w));
        await page.getByTestId('nest-sheet-w').press('Tab');
        await page.getByTestId('nest-sheet-h').fill(String(SHEET.h));
        await page.getByTestId('nest-sheet-h').press('Tab');
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && (btn.textContent || '').includes('5');
        }, null, { timeout: 20000 });
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const parts = new Set(doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => `${e.nestCopy.run}:${e.nestCopy.place}`));
        assert(parts.size === 5, `5 packed parts, got ${parts.size}`);
        const brackets = [], plates = [];
        for (const id of parts) {
          const members = doc.entities.filter((e) => e.nestCopy?.role === 'part' && `${e.nestCopy.run}:${e.nestCopy.place}` === id);
          const corners = members.flatMap((e) => e.type === 'polyline' ? e.vertices : e.type === 'line' ? [e.p1, e.p2] : []);
          const origin = { x: Math.min(...corners.map((p) => p.x)), y: Math.min(...corners.map((p) => p.y)) };
          (members.some((e) => e.type === 'circle') ? brackets : plates).push(origin);
        }
        assert(brackets.length === 3 && plates.length === 2, 'expected three brackets and two plates');
        packedGeometry = nestGeometry(brackets, plates);
        return `${doc.entities.length} objects: 4 originals, 5 packed parts with marking, sheet frame`;
      });

      await recordStep('DXF Laser Cleanup', 'Esc › Ribbon › Output › Laser Clean › Save', 'Sheets only by default: each part cut once, engraving kept, originals and frame left out', async () => {
        await page.keyboard.press('Escape');
        await openLaserClean();
        const choice = page.getByTestId('laser-nest-choice');
        await choice.waitFor({ state: 'visible', timeout: 5000 });
        assert(await page.getByTestId('laser-nest-sheets').isChecked(), 'Sheets only is chosen when the studio opens');
        const detail = await page.getByTestId('laser-nest-detail').innerText();
        assert(/5 packed parts are cleaned/.test(detail) && /2 original parts/.test(detail) && /the frame and label of 1 sheet/.test(detail), `detail names parts and what is left out: ${detail}`);
        const file = await saveFile(packedGeometry);
        assert(file.closed === 8 && file.sizes['rect 100x60'] === 3 && file.sizes['circle r10'] === 3 && file.sizes['rect 50x40'] === 2, `8 closed cuts, got ${JSON.stringify(file)}`);
        assert(file.marks === 3, `3 engraved lines off the cut layer, got ${file.marks}`);
        assert(!file.bigFrame, 'no sheet frame in the cutting file');
        return `Sheets only: ${JSON.stringify(file.sizes)}, ${file.marks} engraved lines; "${detail}"`;
      });

      await recordStep('DXF Laser Cleanup', 'Studio › Whole drawing › Save › Sheets only › Apply to Drawing › Ctrl+Z', 'Whole drawing is a choice; Apply changes only the packed parts', async () => {
        await page.getByTestId('laser-nest-whole').check();
        await waitProcessed();
        const message = await page.getByTestId('laser-nest-choice').innerText();
        assert(/cut every part twice/.test(message), `the choice says what Whole drawing does: ${message}`);
        const whole = await saveFile([...packedGeometry, ...originalGeometry]);
        assert(whole.closed === 11 && whole.sizes['rect 100x60'] === 4, `Whole drawing holds the originals too: ${JSON.stringify(whole)}`);
        await page.getByTestId('laser-nest-sheets').check();
        await waitProcessed();
        const before = (await getActiveDoc(page)).entities.length;
        await page.getByTestId('bfs-apply-drawing').click();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        const after = await getActiveDoc(page);
        const kept = new Set(after.entities.map((e) => JSON.stringify(e)));
        const lost = originals.filter((o) => !kept.has(o));
        assert(lost.length === 0, `Apply must not change or remove an original: ${lost.length} changed`);
        assert(after.entities.length < before, `Apply joined the packed plates' loose lines: ${before} → ${after.entities.length}`);
        assert(after.entities.some((e) => e.nestCopy?.role === 'sheet'), 'the sheet frame stays in the drawing');
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, before, { timeout: 5000 });
        return `Whole drawing: ${whole.closed} closed cuts (said); Apply kept all ${originals.length} originals; Ctrl+Z restored ${before}`;
      });

      await recordStep('DXF Laser Cleanup', 'Ctrl+A › Ribbon › Output › Laser Clean', 'A selection is used as picked and its doubles are shown', async () => {
        await page.locator('[data-testid="cad-scene-canvas"]').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+a');
        await openLaserClean();
        const note = await page.getByTestId('laser-nest-selection').innerText();
        assert(/5 parts twice/.test(note), `the selection's doubles are named: ${note}`);
        assert((await page.getByTestId('laser-nest-choice').count()) === 0, 'no Sheets only choice for a selection');
        await page.getByTestId('bfs-file-input').setInputFiles({ name: 'other.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtureDxf()) });
        const other = page.locator('[data-testid="bfs-row"][data-file="other.dxf"]');
        await other.waitFor();
        await waitProcessed();
        assert(await page.getByTestId('bfs-preview-name').getAttribute('title') === 'other.dxf', 'the imported file is selected');
        assert(await page.getByTestId('laser-nest-selection').count() === 0, 'no stale warning on the other file');
        await page.getByTestId('bfs-row').first().locator('td').nth(2).click();
        assert(await page.getByTestId('laser-nest-selection').innerText() === note, 'the drawing still warns about doubles');
        await other.locator('td').nth(2).click();
        assert(await page.getByTestId('laser-nest-selection').count() === 0, 'switching back removes the warning');
        // The extra file has unsaved output. Close the confirmation, not the studio's Close button.
        await page.keyboard.press('Escape');
        await studio.getByTestId('bfs-confirm-close').getByRole('button', { name: 'Discard & Close', exact: true }).click();
        await checkStudioClosed();
        await page.keyboard.press('Escape');
        return note;
      });

      await recordStep('DXF Laser Cleanup', 'Save as DXF › open again › Laser Clean', 'Keep the saved sheets and warn for an older file without tags', async () => {
        const doc = await getActiveDoc(page);
        // DXFOUT asks Sheets only / Whole drawing; Whole drawing saves the nest drawing as it is, frames and originals too.
        await ctx.submitCli(page, 'DXFOUT');
        await page.getByTestId('confirm-dialog-secondary').waitFor({ state: 'visible', timeout: 5000 });
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('confirm-dialog-secondary').click()]);
        const fs = await import('node:fs/promises');
        const dxf = await fs.readFile(await dl.path(), 'utf8');
        assert(dxf.includes('ENTITIES'), `DXFOUT wrote a DXF: ${dl.suggestedFilename()}`);
        await page.getByTestId('file-open-input').setInputFiles({ name: 'beslag-nest-gemt.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('beslag-nest-gemt'), null, { timeout: 10000 });
        await waitRaf(page);
        await openLaserClean();
        assert(await page.getByTestId('laser-nest-sheets').isChecked(), 'Reopening a tagged nest must default to Sheets only');
        const cuts = await saveFile(packedGeometry, 'beslag-nest-gemt_laser.dxf');
        assert(cuts.closed === 8 && cuts.marks === 3 && !cuts.bigFrame, 'Reopened sheet cuts and engraving must be kept once');
        await closeStudio();

        // Simulate an older DXF by removing only production XDATA from the saved drawing.
        const legacy = dxf.replace(/^[ \t]*1001\r?\nDESK2D\r?\n[ \t]*1000\r?\nPRODUCTION\r?\n(?:[ \t]*1000\r?\n[^\r\n]*\r?\n)+/gm, '');
        assert(legacy !== dxf, 'The saved DXF must contain production tags');
        await page.getByTestId('file-open-input').setInputFiles({ name: 'beslag-legacy.dxf', mimeType: 'application/dxf', buffer: Buffer.from(legacy) });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('beslag-legacy'), null, { timeout: 10000 });
        await waitRaf(page);
        await openLaserClean();
        const note = await page.getByTestId('laser-nest-tags-missing').innerText();
        assert(/does not say which parts are the packed copies/.test(note), `reopened DXF: ${note}`);
        await closeStudio();
        return `${doc.entities.length} objects as DXF; studio says: ${note.slice(0, 80)}…`;
      });

      await recordStep('DXF Laser Cleanup', 'Ctrl+Z (undo the nest) › Laser Clean › Save', 'Without a nest nothing changes: no choice, the drawing as before', async () => {
        await originalTab.click();
        await waitRaf(page);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, originals.length, { timeout: 5000 });
        await openLaserClean();
        assert((await page.getByTestId('laser-nest-choice').count()) === 0, 'no Sheets only choice without a nest');
        const file = await saveFile(originalGeometry);
        assert(file.closed === 3 && file.marks === 1, `the plain drawing: 3 closed cuts and its engraved line, got ${JSON.stringify(file)}`);
        await closeStudio();
        return `after Undo: ${JSON.stringify(file.sizes)}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
