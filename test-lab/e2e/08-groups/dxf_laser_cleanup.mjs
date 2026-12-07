// Suite 08 · 8.G[dxf_laser_cleanup] — DXF Laser Cleanup (LASERCLEAN) on the shared BatchFileStudio.
// Real mouse/keyboard workflows on synthetic DXFs (test-lab/fixtures/synthetic-laser-dxf.mjs, no customer data):
// Ribbon reachability, verb-first (blank + populated), noun-first selection, Apply + one Undo, a 100-file batch
// (keyboard browsing, before/after, slider, note column, search/filter/sort, per-file exception, exclude),
// Save to ZIP and verification of the written files on disk, actionable errors, Esc behaviour.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSheetMetalDrawing, makeSyntheticBatch, buildDxf } from '../../fixtures/synthetic-laser-dxf.mjs';

/** Minimal reader for the stored (method 0) ZIPs Desk2D writes. */
function readStoredZip(buf) {
  const files = new Map();
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP: no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP: bad central header');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (method !== 0) throw new Error(`ZIP: unexpected method ${method} for ${name}`);
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    files.set(name, buf.slice(start, start + size));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** Count DXF entities in the ENTITIES section by type (group code 0 values). */
function dxfEntityTypes(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l, i) => l.trim() === 'ENTITIES' && lines[i - 1]?.trim() === '2');
  const out = {};
  for (let i = start + 1; i < lines.length - 1; i += 2) {
    if (lines[i].trim() === '0') {
      const t = lines[i + 1].trim();
      if (t === 'ENDSEC') break;
      out[t] = (out[t] ?? 0) + 1;
    }
  }
  return out;
}

export default {
  id: 'dxf_laser_cleanup',
  title: 'DXF Laser Cleanup: Ribbon, verb/noun-first, Apply+Undo, 100-file batch with list/notes/before-after, Save + on-disk verification',
  commands: ['LASERCLEAN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laser-'));
    const { page, context, guards } = await ctx.openWorkflowPage();
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const rows = page.locator('[data-testid="bfs-row"]');
    const openStudioViaRibbon = async () => {
      await ctx.clickRibbonTab(page, 'Output');
      await ctx.clickRibbonTool(page, /^Laser Clean$/);
      await studio.waitFor({ state: 'visible', timeout: 5000 });
    };
    const waitAllProcessed = async (expected) =>
      page.waitForFunction(
        (n) => {
          const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
          return rs.length === n && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
        },
        expected,
        { timeout: 60000 },
      );
    const summary = async () => (await page.locator('[data-testid="bfs-summary"]').textContent()) ?? '';
    const cell = (row, col) => row.locator(`td[data-col="${col}"]`);
    const loadDrawing = async (name, dxf) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, dxf);
      await page.setInputFiles('[data-testid="file-open-input"]', p);
      await page.waitForFunction((n) => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) > n, 10, { timeout: 15000 });
      await waitRaf(page);
      return page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    };

    try {
      // 1 — Ribbon reachable + verb-first on a blank drawing: empty state with an enabled escape hatch.
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Verb-First (blank drawing, 0 selection)', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        await page.locator('[data-testid="bfs-empty"]').waitFor({ state: 'visible', timeout: 3000 });
        const dead = await ctx.inspectOpenModalForDeadEnd(page);
        assert(dead.open && !dead.deadEnd, `Laser Clean on blank drawing is a dead-end modal: ${JSON.stringify(dead)}`);
        assert(await page.locator('[data-testid="bfs-save"]').isDisabled(), 'Save must be disabled with 0 files');
        assert(await page.locator('[data-testid="bfs-footer-add"]').isEnabled(), 'Footer "+ Add Files…" escape hatch must be enabled');
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'Esc must close the studio without orphans');
        return 'empty state + enabled Add Files escape hatch, Save disabled, Esc closes';
      });

      // 2 — Verb-first on a populated drawing: whole drawing listed, before/after, Apply = one Undo step.
      const n0 = await loadDrawing('synthetic_bracket.dxf', makeSheetMetalDrawing({ frame: 'block' }).dxf);
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Verb-First (open drawing) + Apply to Drawing + Undo', async () => {
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const row = rows.first();
        const label = (await row.getAttribute('data-file')) ?? '';
        assert(label.startsWith('Current drawing'), `first row should be the open drawing, got "${label}"`);
        assert(Number(await cell(row, 'titleblock').innerText()) >= 6, 'title block objects counted');
        assert(Number(await cell(row, 'dimension').innerText()) >= 4, 'dimensions counted');
        assert(Number(await cell(row, 'bend').innerText()) === 2, 'bend lines counted');
        assert(Number(await cell(row, 'countersink').innerText()) === 1, 'countersink counted');
        assert(Number(await cell(row, 'thread').innerText()) === 1, 'thread counted');
        assert(Number(await cell(row, 'kept').innerText()) === 5, 'five cut contours after joining');
        const beforeCats = await page.locator('[data-testid="bfs-before"] path').evaluateAll((ps) => ps.map((p) => p.getAttribute('data-cat')));
        const afterCats = await page.locator('[data-testid="bfs-after"] path').evaluateAll((ps) => ps.map((p) => p.getAttribute('data-cat')));
        assert(beforeCats.includes('dimension') && beforeCats.includes('keep') && beforeCats.includes('titleblock'), `before preview: ${beforeCats}`);
        assert(afterCats.length > 0 && afterCats.every((c) => c === 'keep'), `after preview must only show cut geometry: ${afterCats}`);
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        assert((await page.locator('.modal-card').count()) === 0, 'Result must be visible (studio closed) after Apply');
        const doc = await ctx.getActiveDoc(page);
        const types = doc.entities.map((e) => e.type);
        assert(!types.some((t) => ['text', 'mtext', 'dimension', 'leader', 'insert', 'hatch', 'xline', 'point'].includes(t)), `noise left in drawing: ${types}`);
        const circles = doc.entities.filter((e) => e.type === 'circle').map((e) => e.radius).sort((a, b) => a - b);
        assert(JSON.stringify(circles) === JSON.stringify([3.4, 5, 6]), `kept circles ${circles}`);
        // Apply matches the "After" preview: the four loose outline lines became one closed polyline.
        assert(!types.includes('line'), `loose lines left after Apply (preview showed them joined): ${types}`);
        assert(doc.entities.some((e) => e.type === 'polyline' && e.closed && e.vertices.length === 4), 'joined closed outline polyline in the drawing');
        const n1 = doc.entities.length;
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n0, { timeout: 4000 });
        return `Apply removed ${n0 - n1} objects (exact circles 3.4/5/6 kept); one Ctrl+Z restored all ${n0}`;
      });

      // 3 — Noun-first: a window selection limits the cleanup to the selected objects.
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Noun-First (window selection of the title area)', async () => {
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        // Window (left → right) around the stand-alone "M8" text and the leader end — fully enclosed objects only.
        const a = await ctx.worldToPagePoint(page, 166, 44);
        const b = await ctx.worldToPagePoint(page, 182, 52);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.up();
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(sel >= 1, `window selection picked nothing (${sel})`);
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        const label = (await rows.first().getAttribute('data-file')) ?? '';
        assert(label.startsWith(`Selection (${sel})`), `noun-first row label: "${label}"`);
        const removed = Number(await cell(rows.first(), 'removed').innerText());
        assert(removed >= 1 && removed <= sel, `noun-first removed ${removed} of ${sel}`);
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        const n2 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
        assert(n2 === n0 - removed, `only the selection was cleaned: ${n0} → ${n2} (removed ${removed})`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n0, { timeout: 4000 });
        return `selection of ${sel} → ${removed} removed, rest untouched, Undo restores`;
      });

      // 4 — 100-file batch: list, keyboard browsing, before/after, notes, search/filter/sort, exception, exclude, Save.
      const batch = makeSyntheticBatch(100);
      const batchDir = path.join(tmp, 'batch');
      fs.mkdirSync(batchDir);
      for (const f of batch) fs.writeFileSync(path.join(batchDir, f.name), f.dxf);
      const zipPath = path.join(tmp, 'out.zip');
      await recordStep('DXF Laser Cleanup', 'Studio > + Add Files… (100 DXF)', 'Batch review: list, ↑/↓, before/after, note, exception, Save ZIP', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        await page.setInputFiles('[data-testid="bfs-file-input"]', batch.map((f) => path.join(batchDir, f.name)));
        await waitAllProcessed(100);
        const s = await summary();
        assert(/100 file\(s\)/.test(s) && /6 to check/.test(s), `summary: ${s}`);
        // Keyboard browsing (list focus) + Prev/Next buttons.
        await rows.nth(0).locator('td').nth(2).click();
        await page.locator('[data-testid="bfs-list"]').focus();
        for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
        assert(/^4\/100 · plate_004_none\.dxf$/.test((await page.locator('[data-testid="bfs-preview-name"]').innerText()).trim()), 'ArrowDown ×3 → file 4');
        await page.locator('[data-testid="bfs-next"]').click();
        assert((await page.locator('[data-testid="bfs-preview-name"]').innerText()).includes('5/100 · plate_005_geometry.dxf'), 'Next → file 5');
        // Before/after: removed categories only in "before"; slider mode works.
        const before = await page.locator('[data-testid="bfs-before"] path[data-cat]').count();
        const afterNoise = await page.locator('[data-testid="bfs-after"] path:not([data-cat="keep"])').count();
        assert(before >= 8 && afterNoise === 0, `before ${before} categories, after noise ${afterNoise}`);
        await page.locator('[data-testid="bfs-view-slider"]').click();
        await page.locator('[data-testid="bfs-slider"]').fill('30');
        const clip = await page.locator('.bfs-layer-after').getAttribute('style');
        assert(/inset\(0(px)? 0(px)? 0(px)? 30%\)/.test(clip ?? ''), `slider clip ${clip}`);
        await page.locator('[data-testid="bfs-view-side"]').click();
        // Free-text note on file 2 (Enter edits the note, typed text stays).
        await rows.nth(1).locator('td').nth(2).click();
        await rows.nth(1).locator('[data-testid="bfs-note-input"]').fill('rev B kunde');
        await page.locator('[data-testid="bfs-search"]').fill('rev b');
        assert((await rows.count()) === 1, 'search by note finds 1 file');
        await page.locator('[data-testid="bfs-search"]').fill('');
        // Filter "To check": the 6 drawings with an open outline.
        await page.locator('[data-testid="bfs-filter-warnings"]').click();
        assert((await rows.count()) === 6, `To check filter shows ${await rows.count()}`);
        await page.locator('[data-testid="bfs-filter-all"]').click();
        // Sort by Open contours (desc) → an open file first.
        await page.locator('[data-testid="bfs-sort-open"]').click();
        await page.locator('[data-testid="bfs-sort-open"]').click();
        assert(Number(await cell(rows.first(), 'open').innerText()) === 1, 'sort by Open desc');
        await page.locator('[data-testid="bfs-sort-#"]').click();
        // Per-file exception on file 3: keep the thread arc for this file only.
        await rows.nth(2).locator('td').nth(2).click();
        await page.locator('.bfs-overrides summary').click();
        await page.locator('[data-testid="bfs-override-thread"]').uncheck();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-row"]')[2]?.querySelector('td[data-col="thread"]')?.textContent === '0', null, { timeout: 5000 });
        assert((await cell(rows.nth(3), 'thread').innerText()) === '1', 'exception must not touch other files');
        // Exclude file 4 from saving.
        await rows.nth(3).locator('[data-testid="bfs-include"]').uncheck();
        assert(/Save 99 file/.test(await page.locator('[data-testid="bfs-save"]').innerText()), 'Save button counts 99');
        // Save → ZIP download.
        await page.locator('[data-testid="bfs-save-target"]').selectOption('zip');
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.locator('[data-testid="bfs-save"]').click()]);
        await dl.saveAs(zipPath);
        await page.locator('[data-testid="bfs-banner"]').filter({ hasText: 'Saved 99 file(s)' }).waitFor({ timeout: 5000 });
        return 'ArrowDown/Next, before/after + slider, note+search, To check=6, sort, per-file exception, exclude, Save 99 → ZIP';
      });

      await recordStep('DXF Laser Cleanup', 'Saved ZIP on disk', 'Visible, correct outcome (file content)', async () => {
        const files = readStoredZip(fs.readFileSync(zipPath));
        const dxfs = [...files.keys()].filter((n) => n.endsWith('.dxf'));
        assert(dxfs.length === 99, `99 cleaned DXFs expected, got ${dxfs.length}`);
        assert(dxfs.every((n) => /^plate_\d{3}_[a-z]+_laser\.dxf$/.test(n)), 'names = original + _laser');
        assert(!files.has('plate_004_none_laser.dxf'), 'excluded file must not be written');
        for (const name of ['plate_001_geometry_laser.dxf', 'plate_002_block_laser.dxf', 'plate_007_layer_laser.dxf']) {
          const text = files.get(name).toString('utf8');
          assert(text.includes('AC1009'), `${name}: R12 header`);
          assert(!/SYNTHETIC BRACKET|BEMAALING|DIMENSION|HATCH|TEXT\r?\n/.test(text), `${name}: annotation leaked`);
          const t = dxfEntityTypes(text);
          const expArc = name.startsWith('plate_003') ? 1 : 0;
          assert(t.CIRCLE === 3 && (t.ARC ?? 0) === expArc && t.POLYLINE === 2, `${name}: entities ${JSON.stringify(t)}`);
          const layers = new Set([...text.matchAll(/\r?\n  8\r?\n([^\r\n]+)/g)].map((m) => m[1]));
          assert(layers.size === 1 && layers.has('CUT'), `${name}: layers ${[...layers]}`);
          assert(/\r?\n 40\r?\n3\.4\r?\n/.test(text), `${name}: exact drill radius 3.4`);
        }
        const plate3 = dxfEntityTypes(files.get('plate_003_layer_laser.dxf').toString('utf8'));
        assert(plate3.ARC === 1, `exception kept the thread arc in plate_003: ${JSON.stringify(plate3)}`);
        const csv = files.get('laser-clean-report.csv').toString('utf8');
        assert(csv.includes('rev B kunde') && csv.includes('thread=off') && csv.split(/\r?\n/).filter(Boolean).length === 101, 'CSV report rows/note/exception');
        const json = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
        assert(json.items.length === 100 && json.profile?.output?.format === 'R12', 'JSON report');
        return `99 DXF R12 files on one CUT layer, exact geometry, excluded file absent, CSV/JSON report with note + exception`;
      });

      // 5 — Actionable errors: unreadable file and a file whose rules remove everything.
      await recordStep('DXF Laser Cleanup', 'Studio > + Add Files… (bad input)', 'Actionable errors + Esc confirm', async () => {
        const bad = path.join(tmp, 'broken.dxf');
        fs.writeFileSync(bad, 'this is not a dxf');
        const allDim = path.join(tmp, 'only_dims.dxf');
        fs.writeFileSync(allDim, buildDxf({ layers: [{ name: 'DIM', color: 3 }], entities: [{ t: 'LINE', layer: 'DIM', a: [0, 0], b: [10, 0] }] }));
        await page.setInputFiles('[data-testid="bfs-file-input"]', [bad, allDim]);
        await waitAllProcessed(102);
        await page.locator('[data-testid="bfs-filter-errors"]').click();
        assert((await rows.count()) === 1, 'broken file listed as error');
        await rows.first().locator('td').nth(2).click();
        await page.locator('[data-testid="bfs-preview-error"]').waitFor({ timeout: 3000 });
        assert(await page.locator('.bfs-preview-pane button', { hasText: 'Remove from list' }).isVisible(), 'error offers a 1-click remedy');
        await page.locator('[data-testid="bfs-filter-all"]').click();
        await page.locator('[data-testid="bfs-search"]').fill('only_dims');
        await rows.first().locator('td').nth(2).click();
        const warn = await page.locator('[data-testid="bfs-warnings"]').innerText();
        assert(/No cut geometry left.*Exceptions.*Keep layers/s.test(warn), `actionable warning: ${warn}`);
        // Remedy in one click: switch the dimension rule off for this file only → the line becomes cut geometry.
        await page.locator('.bfs-overrides summary').click();
        await page.locator('[data-testid="bfs-override-dimension"]').uncheck();
        await page.waitForFunction(() => document.querySelector('[data-testid="bfs-row"] td[data-col="kept"]')?.textContent === '1', null, { timeout: 5000 });
        await page.locator('[data-testid="bfs-search"]').fill('');
        // Esc with unsaved additions asks first; "Keep working" keeps the studio, Discard closes it cleanly.
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-close"]').waitFor({ timeout: 3000 });
        await page.locator('[data-testid="bfs-confirm-close"] button', { hasText: 'Keep working' }).click();
        assert(await studio.isVisible(), 'Keep working leaves the studio open');
        // A second Esc on the question never discards — it means "keep working".
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-close"]').waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-close"]').waitFor({ state: 'detached', timeout: 3000 });
        assert(await studio.isVisible(), 'Esc on the unsaved-work question keeps the studio (no silent discard)');
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'no orphan modal');
        return 'unreadable file → error + Remove/Retry; all-removed file → warning naming Exceptions/Keep layers, 1-click exception fixes it; Esc confirm';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
