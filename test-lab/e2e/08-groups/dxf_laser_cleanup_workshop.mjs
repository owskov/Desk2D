// Suite 08 · 8.G[dxf_laser_cleanup_workshop] — Laser Clean as a laser workshop meets it (core-laserrens-01).
// 100 synthetic customer drawings (test-lab/fixtures/workshop-laser-corpus.mjs): Danish, German and Spanish notes, mm and
// inches, title blocks as geometry / layer / block, dimensions, bend lines, a doubled edge and small gaps. A few are
// saved as DWG by Desk2D (File › Save As), one is a broken DWG. All are added to Laser Clean in one go.
// FACIT, measured in the saved files without the Desk2D parser:
//   * the broken file is listed as an error, is easy to find and does not stop the other 99;
//   * a hole on a layer whose name says nothing is shown as an unknown layer, never guessed silently;
//   * one file of 100 can take a removed category back (bend lines) without touching the other 99;
//   * every saved file keeps its units and holds exactly its cuts: no text, dimension, title block or bend line;
//   * the customer's files are never written to (byte for byte the same afterwards);
//   * 100 files cost about ten times 10 files, and the window keeps drawing frames while they are processed;
//   * without Preview, Laser Clean is on Output and the tab still fits at 1366 px.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeWorkshopCorpus, workshopBytes, UNKNOWN_LAYER } from '../../fixtures/workshop-laser-corpus.mjs';
import { readStoredZip } from './dxf_laser_cleanup.mjs';

/** Files saved as DWG by Desk2D first (mm and inch, the unknown layer, block and geometry title blocks). */
const AS_DWG = [0, 1, 2, 3, 7];
/** This file is replaced by a broken DWG. */
const BROKEN = 49;
const BROKEN_NAME = 'de_mm_050_defekt.dwg';

/** Independent reader: header units, entities by type and layer, closed and open contours on CUT. */
function readDxf(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const insIdx = pairs.findIndex(([c, v]) => c === '9' && v === '$INSUNITS');
  const insunits = insIdx >= 0 ? Number(pairs[insIdx + 1][1]) : null;
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const ents = [];
  let cur = null;
  for (let i = start + 1; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      if (cur && !['VERTEX', 'SEQEND'].includes(cur.type)) ents.push(cur);
      if (v === 'ENDSEC') break;
      cur = { type: v, layer: '', flags: 0 };
    } else if (cur && c === '8') cur.layer = v;
    else if (cur && c === '70' && cur.type !== 'VERTEX') cur.flags = Number(v);
  }
  const onCut = ents.filter((e) => e.layer.toUpperCase() === 'CUT');
  const isPoly = (e) => e.type === 'POLYLINE' || e.type === 'LWPOLYLINE';
  return {
    insunits,
    types: [...new Set(ents.map((e) => e.type))].sort(),
    layers: [...new Set(ents.map((e) => e.layer))].sort(),
    closed: onCut.filter((e) => e.type === 'CIRCLE' || (isPoly(e) && (e.flags & 1))).length,
    open: onCut.filter((e) => e.type === 'LINE' || e.type === 'ARC' || (isPoly(e) && !(e.flags & 1))).length,
    offCut: ents.filter((e) => e.layer.toUpperCase() !== 'CUT'),
  };
}

const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export default {
  id: 'dxf_laser_cleanup_workshop',
  title: 'Laser Clean in a workshop: 100 customer drawings (DXF + DWG, mm + inch, da/de/es) and a broken file in one go — error listed and findable, unknown layer shown, one file takes bend lines back, every saved file measured, originals untouched, 100 vs 10 files in the same run',
  commands: ['LASERCLEAN'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 } });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-workshop-'));
    const inbox = path.join(tmp, 'kundefiler');
    fs.mkdirSync(inbox);
    const corpus = makeWorkshopCorpus(100);
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const rows = page.locator('[data-testid="bfs-row"]');
    const downloads = [];
    page.on('download', (d) => downloads.push(d));
    const confirmFinished = async () => {
      const verified = page.getByTestId('file-notice-download-verified');
      if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
      const dialog = page.getByTestId('confirm-dialog');
      if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
    };
    const nextDownload = async (from) => {
      const t0 = Date.now();
      while (downloads.length <= from && Date.now() - t0 < 20000) {
        await confirmFinished();
        await page.waitForTimeout(100);
      }
      assert(downloads.length > from, 'a file was downloaded');
      const d = downloads[from];
      const file = path.join(tmp, `dl-${from}-${d.suggestedFilename()}`);
      await d.saveAs(file);
      await confirmFinished();
      return { name: d.suggestedFilename(), file };
    };
    const openStudio = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Laser Clean$/);
      await studio.waitFor({ state: 'visible', timeout: 5000 });
    };
    const closeStudio = async () => {
      await page.keyboard.press('Escape');
      const discard = page.getByTestId('bfs-confirm-discard');
      if (await discard.isVisible({ timeout: 1500 }).catch(() => false)) await discard.click();
      await studio.waitFor({ state: 'detached', timeout: 5000 });
    };
    const cdp = await context.newCDPSession(page);
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      return page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
    };
    /** Adds files and measures until every row is done: time, the longest task and the longest gap between frames. */
    const addAndMeasure = async (files) => {
      await page.evaluate(() => {
        const m = { longest: 0, tasks: 0, gap: 0, frames: 0, last: performance.now(), on: true };
        window.__workshopMeter = m;
        m.obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) { m.tasks++; m.longest = Math.max(m.longest, e.duration); }
        });
        m.obs.observe({ type: 'longtask', buffered: false });
        const tick = (t) => {
          if (!m.on) return;
          m.gap = Math.max(m.gap, t - m.last);
          m.last = t;
          m.frames++;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const t0 = Date.now();
      await page.setInputFiles('[data-testid="bfs-file-input"]', files);
      await page.waitForFunction((n) => {
        const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
        return rs.length === n && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
      }, files.length, { timeout: 240000, polling: 250 });
      const ms = Date.now() - t0;
      const meter = await page.evaluate(() => {
        const m = window.__workshopMeter;
        m.on = false;
        m.obs.disconnect();
        return { longest: Math.round(m.longest), tasks: m.tasks, gap: Math.round(m.gap), frames: m.frames };
      });
      return { ms, ...meter };
    };
    const rowFor = (name) => page.locator(`[data-testid="bfs-row"][data-file="${name}"]`);
    let names = [];
    let hashes = new Map();
    const perf = {};

    try {
      await recordStep('Laser Clean (workshop)', 'Open DXF › Save As › DWG for 5 customer files; one broken DWG', '94 DXF + 5 DWG + 1 broken DWG in the customer folder', async () => {
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        for (const [i, d] of corpus.entries()) {
          if (i === BROKEN) {
            // Starts like a DWG, then nothing a reader can use: as a cut-off e-mail attachment arrives.
            fs.writeFileSync(path.join(inbox, BROKEN_NAME), Buffer.concat([Buffer.from('AC1015', 'latin1'), Buffer.alloc(4000, 0x5a)]));
            continue;
          }
          if (!AS_DWG.includes(i)) {
            fs.writeFileSync(path.join(inbox, d.name), workshopBytes(d));
            continue;
          }
          await page.getByTestId('file-open-input').setInputFiles({ name: d.name, mimeType: 'application/dxf', buffer: Buffer.from(workshopBytes(d)) });
          const base = d.name.replace(/\.dxf$/, '');
          await page.waitForFunction((b) => document.querySelector('.doc-tab.active')?.textContent.includes(b), base, { timeout: 10000 });
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill(base);
          await page.getByTestId('save-as-fmt-dwg').click();
          const from = downloads.length;
          await page.getByTestId('save-as-confirm-btn').click();
          const { name, file } = await nextDownload(from);
          assert(name === `${base}.dwg`, `saved ${name}`);
          fs.copyFileSync(file, path.join(inbox, name));
        }
        names = fs.readdirSync(inbox).sort();
        assert(names.length === 100, `100 customer files, got ${names.length}`);
        hashes = new Map(names.map((n) => [n, sha(path.join(inbox, n))]));
        await ctx.startBlankViaRibbon(page);
        return `${names.filter((n) => n.endsWith('.dxf')).length} DXF, ${names.filter((n) => n.endsWith('.dwg')).length} DWG (one broken) in ${path.basename(inbox)}`;
      });

      await recordStep('Laser Clean (workshop)', 'Ribbon › Output › Laser Clean › + Add Files (10) › close › + Add Files (100)', '100 files cost about ten times 10; the window keeps drawing frames', async () => {
        const heap0 = await heap();
        await openStudio();
        perf.ten = await addAndMeasure(names.slice(0, 10).map((n) => path.join(inbox, n)));
        perf.heapTen = (await heap()) - heap0;
        await closeStudio();
        const heap1 = await heap();
        await openStudio();
        perf.hundred = await addAndMeasure(names.map((n) => path.join(inbox, n)));
        perf.heapHundred = (await heap()) - heap1;
        const perFile = (r, n) => r.ms / n;
        // Measured against the 10-file run in the same browser: no fixed number of milliseconds.
        assert(perFile(perf.hundred, 100) <= 3 * perFile(perf.ten, 10), `100 files cost more per file than 10: ${JSON.stringify(perf)}`);
        assert(perf.hundred.gap <= 3 * Math.max(perf.ten.gap, perf.ten.longest), `the window stalls longer with 100 files: ${JSON.stringify(perf)}`);
        assert(perf.hundred.frames > 0 && perf.hundred.frames >= perf.ten.frames, `frames kept coming while 100 files were processed: ${JSON.stringify(perf)}`);
        assert(perf.heapHundred <= 15 * Math.max(perf.heapTen, 1), `memory grows faster than the number of files: ${JSON.stringify(perf)}`);
        return `10 files ${perf.ten.ms} ms, 100 files ${perf.hundred.ms} ms (${(perFile(perf.hundred, 100) / perFile(perf.ten, 10)).toFixed(2)}× per file); longest frame gap ${perf.ten.gap} → ${perf.hundred.gap} ms; heap +${(perf.heapTen / 1e6).toFixed(1)} → +${(perf.heapHundred / 1e6).toFixed(1)} MB`;
      });

      await recordStep('Laser Clean (workshop)', 'Studio › Errors filter › the broken file', 'The broken file is listed with its name and an explanation; the other 99 are done', async () => {
        const summary = await page.getByTestId('bfs-summary').innerText();
        assert(/100 files/.test(summary) && /1 error\b/.test(summary), `summary: ${summary}`);
        const statuses = await rows.evaluateAll((rs) => rs.map((r) => [r.getAttribute('data-file'), r.getAttribute('data-status')]));
        const failed = statuses.filter(([, st]) => st === 'error').map(([n]) => n);
        assert(failed.length === 1 && failed[0] === BROKEN_NAME, `only the broken file failed: ${JSON.stringify(failed)}`);
        assert(statuses.filter(([, st]) => st === 'ready' || st === 'warning').length === 99, `the other 99 were processed: ${JSON.stringify(statuses.filter(([, st]) => st !== 'ready' && st !== 'warning'))}`);
        await page.getByTestId('bfs-filter-errors').click();
        assert((await rows.count()) === 1 && (await rows.first().getAttribute('data-file')) === BROKEN_NAME, 'Errors (1) shows the broken file');
        await rows.first().locator('td').nth(2).click();
        const why = await page.getByTestId('bfs-preview-error').innerText();
        const skipped = await page.getByTestId('bfs-skipped-preview').innerText();
        assert(skipped.includes(BROKEN_NAME) && !skipped.includes('.).'), 'single full stop in the warning');
        assert(why.includes('The file is not a readable drawing. Save it again as DWG or DXF in the program that created it.') && !/signature|AC1015|decode DWG/.test(why), `the preview says why: ${why}`);
        await page.getByTestId('bfs-filter-all').click();
        return `${summary}; Errors (1): ${BROKEN_NAME} — "${why.slice(0, 90)}…"`;
      });

      await recordStep('Laser Clean (workshop)', 'Studio › layer plan › To check › search LAG_X17 › Cut', 'The unknown layer is shown on the files that have it, and one choice settles it', async () => {
        const unknown = await page.getByTestId('laser-plan-unknown').evaluateAll((els) => els.map((e) => e.getAttribute('data-layer')));
        assert(JSON.stringify(unknown) === JSON.stringify([UNKNOWN_LAYER]), `the layer plan asks about ${UNKNOWN_LAYER}: ${JSON.stringify(unknown)}`);
        const shownName = (d) => names.find((n) => n.replace(/\.\w+$/, '') === d.name.replace(/\.\w+$/, ''));
        const wanted = corpus.filter((d, i) => d.expect.unknown && i !== BROKEN).map(shownName).sort();
        await page.getByTestId('bfs-filter-warnings').click();
        const toCheck = await rows.evaluateAll((rs) => rs.map((r) => r.getAttribute('data-file')));
        assert(wanted.length === 10 && wanted.every((n) => toCheck.includes(n)), `every file with ${UNKNOWN_LAYER} is To check: missing ${wanted.filter((n) => !toCheck.includes(n))}`);
        await page.getByTestId('bfs-filter-all').click();
        await page.getByTestId('bfs-search').fill(UNKNOWN_LAYER);
        await page.waitForFunction((n) => document.querySelectorAll('[data-testid="bfs-row"]').length === n, wanted.length, { timeout: 5000 });
        const found = (await rows.evaluateAll((rs) => rs.map((r) => r.getAttribute('data-file')))).sort();
        assert(JSON.stringify(found) === JSON.stringify(wanted), `search finds exactly the files with ${UNKNOWN_LAYER}: ${JSON.stringify(found)}`);
        await rowFor(wanted[0]).locator('td').nth(2).click();
        const warning = await page.getByTestId('bfs-warnings').innerText();
        assert(warning.includes(UNKNOWN_LAYER) && /unknown name/.test(warning), `the file says which layer: ${warning}`);
        await page.getByTestId('bfs-search').fill('');
        // The user looks at the hole in Before/After and keeps it as a cut: one click for every file.
        await page.locator(`[data-testid="laser-plan-unknown"][data-layer="${UNKNOWN_LAYER}"] [data-testid="laser-plan-role-cut"]`).click();
        // The files are cleaned again a moment after the click, so wait for the question to go, not only for idle rows.
        const settled = await page.waitForFunction(() => {
          const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
          return document.querySelectorAll('[data-testid="laser-plan-unknown"]').length === 0
            && rs.length === 100 && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
        }, null, { timeout: 120000 }).then(() => true, () => false);
        assert(settled, 'after the choice the layer is no longer asked about');
        await page.getByTestId('bfs-search').fill(UNKNOWN_LAYER);
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-row"]').length === 0, null, { timeout: 5000 });
        await page.getByTestId('bfs-search').fill('');
        return `⚠ ${UNKNOWN_LAYER} in the layer plan; ${wanted.length} files To check and found by search; Cut chosen once → no file asks any more`;
      });

      await recordStep('Laser Clean (workshop)', 'Studio › one file › Before/After › Exceptions › keep bend lines', 'One file of 100 takes bend lines back; the other 99 do not change', async () => {
        const one = names.find((n) => n.startsWith('de_mm_') && n.endsWith('.dxf'));
        const other = names.find((n) => n.startsWith('es_mm_') && n.endsWith('.dxf'));
        const removed = async (n) => Number(await rowFor(n).locator('td[data-col="removed"]').innerText());
        await rowFor(one).locator('td').nth(2).click();
        const beforeCats = await page.locator('[data-testid="bfs-before"] path[data-cat]').evaluateAll((ps) => [...new Set(ps.map((p) => p.getAttribute('data-cat')))]);
        assert(['bend', 'text', 'dimension', 'titleblock'].every((c) => beforeCats.includes(c)), `Before shows what is removed: ${beforeCats}`);
        const was = { one: await removed(one), other: await removed(other) };
        await page.locator('.bfs-overrides summary').click();
        await page.getByTestId('bfs-override-bend').uncheck();
        await page.waitForFunction(([n, v]) => Number(document.querySelector(`[data-testid="bfs-row"][data-file="${n}"] td[data-col="removed"]`)?.textContent) < v, [one, was.one], { timeout: 10000 });
        const now = { one: await removed(one), other: await removed(other) };
        assert(now.other === was.other, `the other files do not change: ${JSON.stringify({ was, now })}`);
        perf.one = one;
        return `${one}: removed ${was.one} → ${now.one} (bend line and its note kept); ${other}: ${was.other} → ${now.other}`;
      });

      await recordStep('Laser Clean (workshop)', 'Studio › Save', 'ZIP with 99 cleaned files; each measured; the customer folder unchanged', async () => {
        const from = downloads.length;
        await page.getByTestId('bfs-save').click();
        const { name, file } = await nextDownload(from);
        const zip = readStoredZip(fs.readFileSync(file));
        const dxfs = [...zip].filter(([n]) => n.endsWith('.dxf'));
        assert(dxfs.length === 99, `99 cleaned files in ${name}, got ${dxfs.length}`);
        assert(!dxfs.some(([n]) => n.includes('defekt')), 'nothing written for the broken file');
        const problems = [];
        for (const [i, d] of corpus.entries()) {
          if (i === BROKEN) continue;
          const base = d.name.replace(/\.dxf$/, '');
          const hit = dxfs.find(([n]) => path.basename(n).startsWith(`${base}_`) || path.basename(n) === `${base}.dxf`);
          if (!hit) { problems.push(`${base}: missing`); continue; }
          const f = readDxf(hit[1].toString('utf8'));
          const want = d.expect;
          const wantClosed = want.gapKind === 'small' ? want.closedContours - 1 : want.closedContours;
          // The one file with bend lines taken back keeps the line and its note, on the bend layer only.
          const keepBend = base === perf.one.replace(/\.dxf$/, '');
          const onBend = (e) => e.layer.toUpperCase() === want.bendLayer.toUpperCase();
          const off = f.offCut.filter((e) => !(keepBend && onBend(e)));
          if (f.insunits !== (want.units === 'in' ? 1 : 4)) problems.push(`${base}: units ${f.insunits}`);
          if (f.closed !== wantClosed) problems.push(`${base}: closed ${f.closed} want ${wantClosed}`);
          if (off.length) problems.push(`${base}: off CUT ${JSON.stringify(off.map((e) => `${e.type}@${e.layer}`))}`);
          const bad = f.types.filter((t) => ['MTEXT', 'DIMENSION', 'INSERT', 'HATCH'].includes(t) || (t === 'TEXT' && !keepBend));
          if (bad.length) problems.push(`${base}: types ${bad}`);
          if (keepBend && !f.offCut.some((e) => onBend(e) && e.type === 'LINE')) problems.push(`${base}: bend line not kept`);
        }
        assert(problems.length === 0, `saved files: ${JSON.stringify(problems.slice(0, 12))}`);
        const changed = names.filter((n) => sha(path.join(inbox, n)) !== hashes.get(n));
        const now = fs.readdirSync(inbox).sort();
        assert(changed.length === 0 && JSON.stringify(now) === JSON.stringify(names), `customer folder untouched: ${changed.length} changed, ${now.length} files`);
        return `${name}: 99 DXFs measured (units, cuts once, no text/dimension/title block/bend line except the one file); 100 originals byte for byte the same`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `page errors: ${JSON.stringify(guards.telemetry.pageErrors).slice(0, 400)}`);

      await recordStep('Laser Clean (standard)', 'Preview off › Ribbon › Output at 1366 px and 1920 px, all 13 languages', 'Laser Clean is on Output without Preview and pushes no other button out', async () => {
        const LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
        /** The Output buttons a user can see without scrolling the strip, in Core mode (Preview off), per language. */
        const outputButtons = async (width, height) => {
          const core = await ctx.openWorkflowPage({ viewport: { width, height }, enablePreview: false });
          const out = {};
          try {
            for (const lang of LANGS) {
              await core.page.evaluate((l) => localStorage.setItem('desk2d_ui_language_v1', l), lang);
              await core.page.reload({ waitUntil: 'load' });
              await core.page.locator('[data-ribbon-tab="output"]').click();
              await core.page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="NEST"]').waitFor({ state: 'visible', timeout: 10000 });
              out[lang] = await core.page.evaluate(() => {
                const strip = document.querySelector('.cad-ribbon-strip');
                const box = strip.getBoundingClientRect();
                const btns = [...strip.querySelectorAll('.cad-tool-btn')].filter((b) => b.getBoundingClientRect().width > 0);
                const inView = (b) => { const r = b.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && r.bottom <= box.bottom + 1; };
                const name = (b) => b.getAttribute('data-ribbon-cmd') || b.getAttribute('data-testid') || b.textContent.trim();
                return {
                  tab: document.querySelector('[data-ribbon-tab="output"]').textContent.trim(),
                  overflow: strip.scrollWidth > strip.clientWidth + 1,
                  shown: btns.filter(inView).map(name).sort(),
                  hidden: btns.filter((b) => !inView(b)).map(name),
                };
              });
            }
          } finally {
            await core.context.close();
          }
          return out;
        };
        const narrow = await outputButtons(1366, 768);
        const wide = await outputButtons(1920, 1080);
        const bad = [];
        for (const lang of LANGS) {
          const n = narrow[lang];
          if (!n.shown.includes('LASERCLEAN')) bad.push(`${lang}: no Laser Clean`);
          if (n.overflow || n.hidden.length) bad.push(`${lang}: Output does not fit at 1366 px (${n.hidden.join(', ')})`);
          if (JSON.stringify(n.shown) !== JSON.stringify(wide[lang].shown)) bad.push(`${lang}: 1366 px shows ${n.shown.length}, 1920 px ${wide[lang].shown.length}`);
        }
        assert(new Set(LANGS.map((l) => narrow[l].tab)).size > 5, `the app language changed: ${LANGS.map((l) => narrow[l].tab)}`);
        assert(bad.length === 0, bad.join('; '));
        return `${narrow.en.shown.length} Output buttons at 1366 px in all 13 languages, all in view and the same as at 1920 px (incl. LASERCLEAN)`;
      });
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
