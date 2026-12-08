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

async function previewPixels(page, side) {
  const png = await page.locator(`[data-testid="bfs-${side}"] svg`).screenshot();
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    bitmap.close();
    let ink = 0;
    let colored = 0;
    for (let i = 0; i < data.length; i += 4) {
      const rgb = [data[i], data[i + 1], data[i + 2]];
      if (rgb.some((v, j) => Math.abs(v - data[j]) > 50)) ink++;
      if (Math.max(...rgb) - Math.min(...rgb) > 60) colored++;
    }
    return { ink, colored };
  }, png.toString('base64'));
}

export default {
  id: 'dxf_laser_cleanup',
  title: 'DXF Laser Cleanup: Ribbon, verb/noun-first, Apply+Undo, 100-file batch with list/notes/before-after, Save + on-disk verification',
  commands: ['LASERCLEAN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laser-'));
    const width = Number(process.env.SUITE08_LASER_WIDTH || 1440);
    const height = width === 1280 ? 720 : width === 1920 ? 1080 : 900;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width, height } });
    const evidence = process.env.SUITE08_LASER_SCREENSHOTS;
    const capture = async (name) => {
      if (!evidence) return;
      fs.mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: path.join(evidence, `${width}-${name}.png`) });
    };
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
    const clickedDownload = async (target) => {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        page.locator('[data-testid="bfs-save"]').click(),
      ]);
      await download.saveAs(target);
    };
    const scenePixelsAt = async (x, y) => {
      const at = await ctx.worldToPagePoint(page, x, y);
      return page.locator('[data-testid="cad-scene-canvas"]').evaluate((canvas, { x, y }) => {
        const bounds = canvas.getBoundingClientRect();
        const px = Math.round((x - bounds.left) * canvas.width / bounds.width);
        const py = Math.round((y - bounds.top) * canvas.height / bounds.height);
        const { data } = canvas.getContext('2d').getImageData(px - 4, py - 4, 9, 9);
        let lit = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (Math.max(data[i], data[i + 1], data[i + 2]) > 128) lit++;
        }
        return lit;
      }, at);
    };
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
        await capture('empty');
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 3000 });
        assert((await page.locator('.modal-card').count()) === 0, 'Esc must close the studio without orphans');
        return 'empty state + enabled Add Files escape hatch, Save disabled, Esc closes';
      });

      // 2 — Verb-first on a populated drawing: whole drawing listed, before/after, Apply = one Undo step.
      const n0 = await loadDrawing('synthetic_bracket.dxf', makeSheetMetalDrawing({ frame: 'block' }).dxf);
      await recordStep('DXF Laser Cleanup', 'Ribbon > Output > Laser Clean', 'Verb-First (open drawing) + Apply to Drawing + Undo', async () => {
        await ctx.submitCli(page, 'ZE');
        await waitRaf(page);
        const bendBefore = await scenePixelsAt(120, 35) + await scenePixelsAt(120, 40) + await scenePixelsAt(120, 45);
        assert(bendBefore > 0, 'bend is visible in the original drawing');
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
        const beforePixels = await previewPixels(page, 'before');
        const afterPixels = await previewPixels(page, 'after');
        assert(beforePixels.colored > 20 && afterPixels.colored < 5 && afterPixels.ink > 20, `preview raster before ${JSON.stringify(beforePixels)}, after ${JSON.stringify(afterPixels)}`);
        await capture('open-drawing');
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);
        assert((await page.locator('.modal-card').count()) === 0, 'Result must be visible (studio closed) after Apply');
        const bendAfter = await scenePixelsAt(120, 35) + await scenePixelsAt(120, 40) + await scenePixelsAt(120, 45);
        assert(bendAfter === 0 && await scenePixelsAt(0, 35) > 0, `Apply canvas: bend ${bendBefore} → ${bendAfter}, outline visible`);
        await capture('applied');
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
      let downloads = 0;
      page.on('download', () => downloads++);
      await recordStep('DXF Laser Cleanup', 'Studio > + Add Folder…', 'Import and list of 100 drawings', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        await page.setInputFiles('[data-testid="bfs-folder-input"]', batchDir);
        await waitAllProcessed(100);
        const s = await summary();
        assert(/100 files/.test(s) && /6 to check/.test(s), `summary: ${s}`);
        assert(await page.getByRole('columnheader', { name: /Note/ }).isVisible(), 'free-text column is visible');
        assert(await rows.first().getAttribute('data-file') === batch[0].name, 'actual file name in list');
        if (width === 1280) {
          await studio.getByTestId('laser-batch-layers').locator('summary').click();
          const layout = await studio.evaluate((root) => {
            const list = root.querySelector('.bfs-table-wrap');
            const view = list.getBoundingClientRect();
            const removed = root.querySelector('th[data-col="removed"]').getBoundingClientRect();
            const preview = root.querySelector('.bfs-preview-pane').getBoundingClientRect();
            const fitPart = root.querySelector('[data-testid="laser-fit-part"]').getBoundingClientRect();
            return {
              fullRows: [...list.querySelectorAll('tbody tr')].filter((row) => row.getBoundingClientRect().bottom <= view.bottom).length,
              removedFits: removed.right <= view.left + list.clientWidth + 1,
              fitPartVisible: fitPart.bottom <= preview.bottom,
            };
          });
          assert(layout.fullRows >= 4 && layout.removedFits && layout.fitPartVisible, `compact layout: ${JSON.stringify(layout)}`);
          const extraColumns = studio.getByRole('checkbox', { name: 'Show category columns' });
          await extraColumns.check();
          assert(await studio.getByTestId('bfs-sort-bend').isVisible(), 'compact view can reveal category columns');
          await extraColumns.uncheck();
          await capture('batch100-compact-layers');
          await studio.getByTestId('laser-batch-layers').locator('summary').click();
        }
        return 'Folder import listed all 100 DXFs with file names, Note and six warnings';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Before/After', 'Review every drawing with keyboard and mouse', async () => {
        // Keyboard browsing (list focus) + Prev/Next buttons.
        await rows.nth(0).locator('td').nth(2).click();
        await page.locator('[data-testid="bfs-list"]').focus();
        for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
        assert(/^4\/100 · plate_004_none\.dxf$/.test((await page.locator('[data-testid="bfs-preview-name"]').innerText()).trim()), 'ArrowDown ×3 → file 4');
        await page.locator('[data-testid="bfs-next"]').click();
        assert((await page.locator('[data-testid="bfs-preview-name"]').innerText()).includes('5/100 · plate_005_geometry.dxf'), 'Next → file 5');
        await page.locator('[data-testid="bfs-prev"]').click();
        assert((await page.locator('[data-testid="bfs-preview-name"]').innerText()).includes(batch[3].name), 'Prev → file 4');
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Home');
        for (const [i, file] of batch.entries()) {
          const current = page.locator('[data-testid="bfs-preview-name"]');
          assert((await current.innerText()).includes(`${i + 1}/100 · ${file.name}`), `preview for ${file.name}`);
          const cuts = await page.locator('[data-testid="bfs-after"] svg path[data-cat="keep"]').getAttribute('d');
          assert((cuts.match(/M/g)?.length ?? 0) >= 5, `${file.name}: visible cut contours`);
          if (i < batch.length - 1) await page.keyboard.press('ArrowDown');
        }
        assert(await page.locator('[data-testid="bfs-next"]').isDisabled(), 'Next disabled at final file');
        await page.locator('[data-testid="bfs-unreviewed-note"]').waitFor({ state: 'detached', timeout: 4000 });
        assert(await page.locator('[data-testid="bfs-unreviewed-note"]').count() === 0, 'all 100 rows were reviewed');
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        // Before/after: removed categories only in "before"; slider mode works.
        const before = await page.locator('[data-testid="bfs-before"] path[data-cat]').count();
        const afterNoise = await page.locator('[data-testid="bfs-after"] path:not([data-cat="keep"])').count();
        assert(before >= 8 && afterNoise === 0, `before ${before} categories, after noise ${afterNoise}`);
        const beforePixels = await previewPixels(page, 'before');
        const afterPixels = await previewPixels(page, 'after');
        assert(beforePixels.colored > 20 && afterPixels.colored < 5 && afterPixels.ink > 20, 'batch previews visibly distinguish annotations from cuts');
        await capture('batch');
        await page.locator('[data-testid="bfs-view-slider"]').click();
        await page.locator('[data-testid="bfs-slider"]').fill('30');
        const clip = await page.locator('.bfs-layer-after').getAttribute('style');
        assert(/inset\(0(px)? 0(px)? 0(px)? 30%\)/.test(clip ?? ''), `slider clip ${clip}`);
        await capture('slider');
        await page.locator('[data-testid="bfs-view-side"]').click();
        const previewY = await page.locator('[data-testid="bfs-preview"]').evaluate((pane) => pane.scrollTop);
        assert(previewY === 0, 'switching preview modes shows both full previews from the top');
        return 'Browsed all 100 files individually, saw colored marks disappear in After, and checked slider and Prev/Next';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Note and Exceptions', 'Free-text, filter, sort and change one file', async () => {
        // Free-text note on file 2 (Enter edits the note, typed text stays).
        await rows.nth(1).locator('td').nth(2).click();
        await rows.nth(1).locator('[data-testid="bfs-note-input"]').fill('Synthetic revision B');
        await page.locator('[data-testid="bfs-search"]').fill('revision b');
        assert((await rows.count()) === 1, 'search by note finds 1 file');
        assert(await rows.first().locator('[data-testid="bfs-note-input"]').inputValue() === 'Synthetic revision B', 'note remains visible on its row');
        await capture('note');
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
        const review = page.locator('[data-testid="bfs-mark-reviewed"]');
        await review.click();
        await review.waitFor({ state: 'detached' });
        return 'Free-text survived filtering and one file kept its thread marking';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Save', 'Exclude one file and save the reviewed DXFs', async () => {
        // Exclude file 4 from saving.
        await rows.nth(3).locator('[data-testid="bfs-include"]').uncheck();
        assert(/Save 99 file/.test(await page.locator('[data-testid="bfs-save"]').innerText()), 'Save button counts 99');
        // Save → ZIP download.
        assert(downloads === 0 && !fs.existsSync(zipPath), 'nothing was downloaded before Save');
        assert(await page.locator('[data-testid="bfs-save-target"]').count() === 0, 'laser output uses the browser download and cannot write into the source folder');
        assert(await page.locator('[data-testid="bfs-apply-drawing"]').count() === 0, 'batch files do not show the open drawing Apply action');
        await clickedDownload(zipPath);
        await page.locator('[data-testid="bfs-banner"]').filter({ hasText: 'Extract to a folder separate from the source files' }).waitFor({ timeout: 5000 });
        await capture('saved');
        return 'Save downloaded 99 selected DXFs and reports in a ZIP';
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
        assert(csv.includes('Synthetic revision B') && csv.includes('thread=off') && csv.split(/\r?\n/).filter(Boolean).length === 101, 'CSV report rows/note/exception');
        const json = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
        assert(json.items.length === 100 && json.profile?.output?.format === 'R12', 'JSON report');
        for (const file of batch) {
          assert(fs.readFileSync(path.join(batchDir, file.name), 'utf8') === file.dxf, `${file.name} source bytes unchanged`);
          const saved = files.get(file.name.replace(/\.dxf$/, '_laser.dxf'))?.toString('utf8');
          if (!saved) continue;
          const types = dxfEntityTypes(saved);
          assert(types.CIRCLE === 3 && !types.INSERT && !types.DIMENSION && !types.TEXT && !types.HATCH, `${file.name}: cleaned entity types`);
        }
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

      await recordStep('DXF Laser Cleanup', 'Studio > Exceptions > Correct source units to mm', 'Explicit correction for one file and for the open drawing', async () => {
        const mislabeled = makeSheetMetalDrawing({ frame: 'none' }).dxf.replace('$INSUNITS\n70\n4\n', '$INSUNITS\n70\n10\n');
        const source = path.join(tmp, 'incorrect_units.dxf');
        fs.writeFileSync(source, mislabeled);
        await openStudioViaRibbon();
        await page.setInputFiles('[data-testid="bfs-file-input"]', source);
        await page.locator('[data-testid="bfs-preview-error"]').filter({ hasText: /yards.*Correct source units to mm/ }).waitFor();
        const save = page.locator('[data-testid="bfs-save"]');
        assert(await save.isDisabled(), 'unsupported units block output before the user corrects the declaration');
        await page.locator('.bfs-overrides').getByText('Exceptions for this file').click();
        const correction = page.locator('[data-testid="bfs-override-correct-source-units-mm"]');
        await correction.check();
        await page.locator('[data-testid="bfs-warnings"]').filter({ hasText: 'Unit declaration corrected to millimetres' }).waitFor();
        const unitZip = path.join(tmp, 'corrected.zip');
        await clickedDownload(unitZip);
        const dxf = readStoredZip(fs.readFileSync(unitZip)).get('incorrect_units_laser.dxf').toString('utf8');
        assert(/\$INSUNITS\r?\n\s*70\r?\n4\r?\n/.test(dxf) && /\r?\n 40\r?\n3\.4\r?\n/.test(dxf), 'corrected DXF declares mm and retains the original drill size');
        assert(fs.readFileSync(source, 'utf8') === mislabeled, 'source declaration remains as provided');
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached' });

        await loadDrawing('open_incorrect_units.dxf', mislabeled);
        assert((await ctx.getActiveDoc(page)).settings.unsupportedSourceUnitsCode === 10, 'open drawing retains the original declaration');
        await openStudioViaRibbon();
        await page.locator('[data-testid="bfs-preview-error"]').filter({ hasText: 'yards' }).waitFor();
        await page.locator('.bfs-overrides').getByText('Exceptions for this file').click();
        await correction.check();
        await page.locator('[data-testid="bfs-warnings"]').filter({ hasText: 'Unit declaration corrected to millimetres' }).waitFor();
        await capture('corrected-units');
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached' });
        const corrected = await ctx.getActiveDoc(page);
        assert(corrected.settings.units === 'mm' && corrected.settings.unsupportedSourceUnitsCode === undefined, 'Apply stores the explicit unit correction');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(
          () => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.settings.unsupportedSourceUnitsCode === 10,
          null,
          { timeout: 5000 },
        );
        await page.keyboard.press('Control+y');
        await page.waitForFunction(
          () => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.settings.unsupportedSourceUnitsCode === undefined,
          null,
          { timeout: 5000 },
        );
        return 'Unsupported units blocked Save and Apply until explicit correction; coordinates unchanged and Undo/Redo restore both declarations';
      });

      await recordStep('DXF Laser Cleanup', 'Studio > Batch layers', 'Inspect and remove source layers across files', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        const sources = ['SHOP_A', 'SHOP_B', 'shop_a'].map((layer, i) => {
          const dxf = buildDxf({
            layers: [{ name: 'CUT' }, { name: layer }, { name: 'UNUSED' }],
            entities: [
              { t: 'CIRCLE', layer: 'CUT', c: [10, 10], r: 4 },
              { t: 'CIRCLE', layer, c: [35, 35], r: 2 },
            ],
          });
          const file = path.join(tmp, `supplier_${i}.dxf`);
          fs.writeFileSync(file, dxf);
          return { file, dxf };
        });
        await page.setInputFiles('[data-testid="bfs-file-input"]', sources.map(({ file }) => file));
        await waitAllProcessed(3);
        const panel = studio.getByTestId('laser-batch-layers');
        await panel.locator('summary').click();
        assert(await panel.getByRole('button', { name: 'SHOP_B 1 file' }).isVisible(), 'other supplier layer is listed');
        assert(await panel.getByText('UNUSED', { exact: true }).count() === 0, 'unused layer is omitted');
        await panel.getByRole('button', { name: /^SHOP_A 2 files$/i }).click();
        const matching = studio.locator('[data-testid="bfs-row"][data-highlighted="true"]');
        assert((await matching.count()) === 2, 'same layer name highlights both matching files; other supplier is untouched');
        assert((await rows.count()) === 3, 'all files remain visible');
        await matching.last().locator('td').nth(2).click();
        const geometry = studio.getByTestId('bfs-before').getByTestId('laser-layer-geometry');
        assert(await geometry.isVisible() && (await geometry.getAttribute('d'))?.includes('37'), 'selected source layer geometry is visibly highlighted');
        assert(await cell(matching.last(), 'kept').innerText() === '2', 'inspection alone preserves the export');
        await capture('batch-layer-highlight');
        const remove = panel.getByRole('checkbox', { name: /^Remove layer SHOP_A from the batch$/i });
        const waitForCutCount = (expected) => page.waitForFunction((count) => {
          const row = document.querySelector('[data-testid="bfs-row"][data-file="supplier_2.dxf"]');
          return row && ['ready', 'warning'].includes(row.dataset.status) &&
            row.querySelector('td[data-col="kept"]')?.textContent === count;
        }, expected);
        await remove.check();
        await waitForCutCount('1');
        await waitAllProcessed(3);
        await remove.uncheck();
        await waitForCutCount('2');
        await waitAllProcessed(3);
        await remove.check();
        await waitForCutCount('1');
        await waitAllProcessed(3);
        const blockedUnits = path.join(tmp, 'supplier_unsupported_units.dxf');
        fs.writeFileSync(blockedUnits, buildDxf({
          units: 10,
          layers: [{ name: 'UNITS_MARK' }, { name: 'SHOP_A' }],
          entities: [{ t: 'CIRCLE', layer: 'UNITS_MARK', c: [10, 10], r: 4 }, { t: 'CIRCLE', layer: 'SHOP_A', c: [25, 25], r: 3 }],
        }));
        await page.setInputFiles('[data-testid="bfs-file-input"]', blockedUnits);
        await waitAllProcessed(4);
        const blocked = rows.filter({ hasText: 'supplier_unsupported_units.dxf' });
        await panel.getByRole('button', { name: 'UNITS_MARK 1 file' }).click();
        assert(await blocked.getAttribute('data-highlighted') === 'true', 'readable source layers remain discoverable for blocked units');
        assert(await cell(blocked, 'kept').innerText() === '' && await cell(blocked, 'removed').innerText() === '' &&
          await cell(blocked, 'thumb').locator('svg').count() === 0, 'unit error does not show cleaned metrics or thumbnail');
        const layerZip = path.join(tmp, 'layers.zip');
        await clickedDownload(layerZip);
        const files = readStoredZip(fs.readFileSync(layerZip));
        assert(dxfEntityTypes(files.get('supplier_0_laser.dxf').toString('utf8')).CIRCLE === 1, 'supplier 0 removed the selected layer');
        assert(dxfEntityTypes(files.get('supplier_1_laser.dxf').toString('utf8')).CIRCLE === 2, 'supplier 1 retained its different layer');
        assert(dxfEntityTypes(files.get('supplier_2_laser.dxf').toString('utf8')).CIRCLE === 1, 'supplier 2 matched the same layer case-insensitively');
        const report = JSON.parse(files.get('laser-clean-report.json').toString('utf8'));
        assert(report.removedLayerKeys.join() === 'shop_a', 'report records exact batch removal');
        const failedRow = report.items.find((item) => item.file === 'supplier_unsupported_units.dxf');
        assert(failedRow?.status === 'error' && !Object.hasOwn(failedRow, 'cutObjects') && !Object.hasOwn(failedRow, 'batchLayersRemoved'),
          'report lists unit error without claiming an analysis or layer removal');
        assert(!files.has('supplier_unsupported_units_laser.dxf'), 'unit error stays out of ZIP');
        assert(sources.every(({ file, dxf }) => fs.readFileSync(file, 'utf8') === dxf), 'source bytes unchanged');
        await capture('batch-layer-saved');
        return 'Cross-file layer list, row and geometry highlight, reversible toggle and exported content verified';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
