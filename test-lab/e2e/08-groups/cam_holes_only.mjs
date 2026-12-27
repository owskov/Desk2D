// Suite 08 · 8.G[cam_holes_only] — CNC / CAM Studio: holes only, holes the bit does not fit, and their separate file
// (cnc-kun-huller-01, finder K3). Synthetic drawings, opened as DXF:
//   plate 200 × 120 mm with 2 × Ø4, 2 × Ø6 and 2 × Ø10 holes (1 outline + 6 holes), and the same plate in inches.
// FACIT (written before the fix; bits Ø3 / Ø6 mm, 1/8" / 1/4" in, kerf toolpaths, 2 holding tabs):
//   A. Only the 2 Ø4 holes selected, Ø3 bit: the file has 0 outlines + 2 holes; the dialog says "0 part outlines + 2
//      holes" and that the plate outline is only a reference. Ticking "Also cut the part outline" adds exactly it.
//   B. 3 plates nested on 2 sheets, Ø6 bit: before the export the dialog says the 6 Ø4 holes are left out
//      ("Left out: 6 × Ø4 mm"), shows them with one click, and offers "Make a separate file for the 6 holes with the
//      Ø3 mm bit". File 1 per sheet: sheet 1 = 2 outlines + 8 holes, skipped=4; sheet 2 = 1 + 4, skipped=2.
//      File 2 (Ø3) per sheet: sheet 1 = 0 + 4, sheet 2 = 0 + 2, skipped=0. Every hole centre is in exactly one file,
//      on the same sheet coordinates; the 3 outlines only in file 1. File 1 exported again afterwards is unchanged.
//   C. Inch plate, 1/4" bit: G20, 1 outline + 2 holes, skipped=4 (2 × Ø0.157 in, 2 × Ø0.236 in); the separate file
//      takes the 1/8" bit: 0 + 4, skipped=0. Danish: the same status in Danish.
// Before the fix: file 1 says skipped=0, the dialog gives no size, no button and no reference note.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { selectLanguage as pickLanguage } from '../select-language.mjs';

async function selectLanguage(page, code) {
  try {
    await pickLanguage(page, code);
  } catch {
    await page.waitForFunction((lang) => document.documentElement.lang === lang, code, { timeout: 15000 });
  }
}

const HOLES = [[30, 30, 4], [170, 30, 4], [30, 90, 6], [170, 90, 6], [100, 30, 10], [100, 90, 10]];

/** Plate 200 × 120 with the 6 holes; `k` scales mm to the drawing unit, `insunits` 4 = mm, 1 = inch. */
function fixtureDxf(k, insunits) {
  const poly = (pts) => ['0', 'LWPOLYLINE', '8', '0', '90', pts.length, '70', '1', ...pts.flatMap(([x, y]) => ['10', x * k, '20', y * k])];
  const circle = (x, y, d) => ['0', 'CIRCLE', '8', '0', '10', x * k, '20', y * k, '30', 0, '40', (d / 2) * k];
  const rows = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', insunits, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...poly([[0, 0], [200, 0], [200, 120], [0, 120]]),
    ...HOLES.flatMap(([x, y, d]) => circle(x, y, d)),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Independent G-code reader: header skipped=, Outer / Inner comments, units and the centre of every hole path. */
function readGcode(text) {
  const skipped = Number(/skipped=(\d+)/.exec(text)?.[1] ?? NaN);
  const notCut = /NOT CUT: [^\n]*/.exec(text)?.[0] ?? '';
  const paths = [];
  let cur = null;
  let x = 0, y = 0, z = 0;
  for (const raw of text.split(/\r?\n/)) {
    const kind = /Path \d+ \((Outer Profile|Inner Cutout|Open)\)/.exec(raw)?.[1];
    if (kind) {
      cur = { kind, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      paths.push(cur);
      continue;
    }
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!line) continue;
    const w = {};
    for (const m of line.matchAll(/([XYZIJ])\s*(-?\d*\.?\d+)/g)) w[m[1]] = Number(m[2]);
    const nx = w.X ?? x, ny = w.Y ?? y, nz = w.Z ?? z;
    if (cur && Math.min(z, nz) < 0 && /^G[123]\b/.test(line)) {
      for (const [px, py] of [[x, y], [nx, ny]]) {
        cur.minX = Math.min(cur.minX, px); cur.maxX = Math.max(cur.maxX, px);
        cur.minY = Math.min(cur.minY, py); cur.maxY = Math.max(cur.maxY, py);
      }
      if (/^G[23]\b/.test(line) && (w.I !== undefined || w.J !== undefined)) {
        // an arc: its centre and radius give the true extent of the circle
        const cx = x + (w.I ?? 0), cy = y + (w.J ?? 0), r = Math.hypot(x - cx, y - cy);
        cur.minX = Math.min(cur.minX, cx - r); cur.maxX = Math.max(cur.maxX, cx + r);
        cur.minY = Math.min(cur.minY, cy - r); cur.maxY = Math.max(cur.maxY, cy + r);
      }
    }
    x = nx; y = ny; z = nz;
  }
  const centre = (p) => [Number(((p.minX + p.maxX) / 2).toFixed(2)), Number(((p.minY + p.maxY) / 2).toFixed(2))];
  return {
    g20: /^G20\b/m.test(text),
    g21: /^G21\b/m.test(text),
    skipped,
    notCut,
    outer: paths.filter((p) => p.kind === 'Outer Profile').length,
    inner: paths.filter((p) => p.kind === 'Inner Cutout').length,
    holeCentres: paths.filter((p) => p.kind === 'Inner Cutout').map(centre),
  };
}

function unzipStored(buf) {
  const out = [];
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const start = p + 30 + nameLen + extraLen;
    out.push([name, buf.subarray(start, start + size)]);
    p = start + size;
  }
  return out.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
}

const facts = (g) => `${g.outer} outlines + ${g.inner} holes, skipped=${g.skipped}`;

export default {
  id: 'cam_holes_only',
  title: 'CNC / CAM: only the selected holes are cut; holes the bit does not fit are counted with their size before the export and in the file, shown with one click, and cut once in a separate file with a narrower bit (mm, inch, 2 nest sheets)',
  commands: ['GCODEOUT', 'NEST'],
  async run(ctx) {
    // Existing file comparisons intentionally keep drawing coordinates and release the waste.
    const reviewTravelAndWaste = async () => {
      const release = page.getByTestId('cam-release-inner');
      if (await release.count() && await release.getAttribute('aria-pressed') !== 'true') await release.click();
      const travel = page.getByTestId('cam-check-travel');
      if (await travel.count()) await travel.check();
    };
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const status = () => page.getByTestId('cam-scope-status').innerText();
    const camMsg = () => page.getByTestId('cam-status').innerText();
    const openCam = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^CNC \/ CAM$/i);
      await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
    };
    const closeModal = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
    };
    const download = async (testId) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId(testId).click()]);
      const bytes = await readFile(await dl.path());
      const name = dl.suggestedFilename();
      return (/\.zip$/i.test(name) ? unzipStored(bytes) : [[name, bytes]]).map(([n, b]) => ({ name: n, ...readGcode(b.toString('utf8')) }));
    };
    const openDxf = async (name, text) => {
      await page.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
      await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')), name, { timeout: 10000 });
      await waitRaf(page);
    };
    /** Click circles on their edge (Shift adds to the selection). */
    const clickCircles = async (circles) => {
      await page.keyboard.press('Escape');
      for (const [i, e] of circles.entries()) {
        const p = await worldToPagePoint(page, e.center.x + e.radius, e.center.y);
        if (i > 0) await page.keyboard.down('Shift');
        await page.mouse.click(p.x, p.y);
        if (i > 0) await page.keyboard.up('Shift');
        await waitRaf(page);
      }
      return page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    };
    const applyKerf = async () => {
      await page.getByTestId('cam-apply-kerf').click();
      await page.waitForFunction(() => /CAM_KERF/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
    };
    const near = (a, b) => Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05;
    // CAM_HOLES_SCREENSHOTS=<dir>: the studio at 1280 and 1920 px (report only).
    const shots = async (name) => {
      const dir = process.env.CAM_HOLES_SCREENSHOTS;
      if (!dir) return;
      await mkdir(dir, { recursive: true });
      const size = page.viewportSize();
      for (const width of [1280, 1920]) {
        await page.setViewportSize({ width, height: width === 1280 ? 800 : 1080 });
        await waitRaf(page);
        await page.screenshot({ path: path.join(dir, `${name}-${width}.png`) });
      }
      await page.setViewportSize(size);
      await waitRaf(page);
    };

    try {
      await recordStep('Only holes', 'Open plate.dxf › click the 2 Ø4 holes › CNC / CAM › Ø3 › Kerf › Export', 'File: 0 outlines + 2 holes; the outline is only a reference', async () => {
        await openDxf('holes-plate.dxf', fixtureDxf(1, 4));
        const doc = await getActiveDoc(page);
        const small = doc.entities.filter((e) => e.type === 'circle' && Math.abs(e.radius - 2) < 1e-6);
        const sel = await clickCircles(small);
        assert(sel.length === 2 && small.every((e) => sel.includes(e.id)), `exactly the 2 Ø4 holes selected: ${JSON.stringify(sel)}`);
        await openCam();
        assert(await page.getByTestId('cam-scope-selection').isChecked(), 'the studio starts on the selection');
        await page.getByTestId('cam-bit').selectOption('em-3mm');
        const s = await status();
        assert(/0 part outlines \+ 2 holes/.test(s), `the dialog counts 0 part outlines + 2 holes: "${s}"`);
        const ref = page.getByTestId('cam-reference-outlines');
        assert((await ref.count()) === 1, `the dialog says the plate outline is only a reference: "${s}"`);
        const refText = await ref.innerText();
        assert(/only tells inside from outside: it is not cut/.test(refText), `reference note: "${refText}"`);
        assert(!(await page.getByTestId('cam-cut-reference-outlines').isChecked()), 'the outline is not cut until the user says yes');
        await applyKerf();
        await shots('holes-only');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [f] = await download('cam-export-gcode');
        assert(f.outer === 0 && f.inner === 2 && f.skipped === 0, `holes-only file: ${facts(f)}`);
        await page.getByTestId('cam-cut-reference-outlines').check();
        assert(!await page.getByTestId('cam-confirm-tool-depth').isChecked(), 'adding the outline kept confirmation');
        const s2 = await status();
        assert(/1 part outline \+ 2 holes/.test(s2), `saying yes adds exactly the outline: "${s2}"`);
        await page.getByTestId('cam-cut-reference-outlines').uncheck();
        assert(!await page.getByTestId('cam-confirm-tool-depth').isChecked(), 'scope round trip revived confirmation');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        await closeModal();
        return `${f.name}: ${facts(f)} · "${refText}"`;
      });

      let first = [];
      await recordStep('2 nest sheets, Ø6', 'Open the plate again › 2D Nesting 3 plates, 230 × 290, gap 12 › CNC / CAM › Sheets only › Ø6 › Kerf', 'Before the export: 6 × Ø4 left out, show, separate file', async () => {
        await openDxf('holes-sheets.dxf', fixtureDxf(1, 4));
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        const qty = page.locator('[data-testid="nest-part-qty"]');
        assert((await qty.count()) === 1, `1 part detected, got ${await qty.count()}`);
        await qty.first().fill('3');
        await qty.first().press('Tab');
        for (const [id, v] of [['nest-sheet-w', 230], ['nest-sheet-h', 290], ['nest-gap', 12]]) {
          await page.getByTestId(id).fill(String(v));
          await page.getByTestId(id).press('Tab');
        }
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && (btn.textContent || '').includes('3');
        }, null, { timeout: 20000 });
        const tabs = await page.locator('.nest-sheet-tab').allInnerTexts();
        assert(tabs.length === 3, `2 sheet tabs and All, got ${JSON.stringify(tabs)}`);
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await page.keyboard.press('Escape');
        await openCam();
        assert(!await page.getByTestId('cam-confirm-tool-depth').isChecked(), 'approval carried to another drawing');
        await page.getByTestId('cam-scope-sheets').check();
        await page.getByTestId('cam-bit').selectOption('em-6mm');
        await applyKerf();
        const s = await status();
        assert(/6 holes are smaller than the cutter/.test(s), `the dialog counts the 6 left-out holes: "${s}"`);
        const sizes = await page.getByTestId('cam-left-out-sizes').innerText();
        assert(/Left out: 6 × Ø4 mm\./.test(sizes), `with their size, before the export: "${sizes}"`);
        const btn = page.getByTestId('cam-hole-file');
        assert((await btn.count()) === 1, 'one click to a separate file');
        const label = await btn.innerText();
        assert(/Make a separate file for the 6 holes with the Ø3 mm bit/.test(label), `button: "${label}"`);
        await shots('left-out');
        // K2 deliberate opt-in gate: clicking Export while outlines are left out pauses until explicitly confirmed
        let earlyPartial = false;
        const onEarlyPartial = () => { earlyPartial = true; };
        page.once('download', onEarlyPartial);
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        await page.getByTestId('cam-export-gcode').click();
        await waitRaf(page);
        page.off('download', onEarlyPartial);
        assert(!earlyPartial, 'partial G-code downloaded without deliberate opt-in');
        assert(/paused|left out/i.test(await camMsg()), `missing partial-export pause guidance: "${await camMsg()}"`);
        await page.getByTestId('cam-confirm-left-out').check();
        first = await download('cam-export-gcode');
        assert(first.length === 2, `one file per sheet: ${first.map((f) => f.name).join(', ')}`);
        assert(first[0].outer === 2 && first[0].inner === 8 && first[0].skipped === 4, `sheet 1: ${facts(first[0])}`);
        assert(first[1].outer === 1 && first[1].inner === 4 && first[1].skipped === 2, `sheet 2: ${facts(first[1])}`);
        assert(first.every((f) => /NOT CUT: \d outline\(s\) narrower than the tool were left out \(\d x D4 mm\)/.test(f.notCut)), `the files name the left-out holes: ${first.map((f) => f.notCut).join(' | ')}`);
        const msg = await camMsg();
        assert(/Left out: 6 × Ø4 mm/.test(msg), `the export message names them too: "${msg}"`);
        // one click shows them on the canvas
        await page.getByTestId('cam-show-left-out').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
        const shown = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        const doc = await getActiveDoc(page);
        const smallPacked = doc.entities.filter((e) => e.nestCopy?.role === 'part' && !e.camKerf && e.type === 'circle' && Math.abs(e.radius - 2) < 1e-6).map((e) => e.id);
        assert(shown.length === 6 && smallPacked.length === 6 && smallPacked.every((id) => shown.includes(id)), `the 6 packed Ø4 holes are selected: ${JSON.stringify(shown)} vs ${JSON.stringify(smallPacked)}`);
        return `${first.map((f) => `${f.name}: ${facts(f)}`).join(' · ')} · "${sizes}" · "${label}"`;
      });

      await recordStep('Separate file, Ø3', 'CNC / CAM (selection: the 6 holes) › Make a separate file for the 6 holes… › Export', 'Per sheet 0 outlines + 4 / 2 holes; every hole once', async () => {
        await openCam();
        await page.getByTestId('cam-bit').selectOption('em-6mm');
        await page.getByTestId('cam-hole-file').click();
        await page.waitForFunction(() => /Separate file: only the 6 left-out outlines are selected/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
        assert((await page.getByTestId('cam-bit').inputValue()) === 'em-3mm', 'the Ø3 bit is chosen');
        assert(await page.getByTestId('cam-scope-selection').isChecked(), 'the scope is the selection');
        const s = await status();
        assert(/0 part outlines \+ 6 holes/.test(s), `the dialog counts 0 part outlines + 6 holes: "${s}"`);
        assert((await page.getByTestId('cam-small-holes').count()) === 0, `nothing is left out with Ø3: "${s}"`);
        const pill = await page.getByTestId('cam-step-gcode').innerText();
        assert(/\(6\)/.test(pill), `the G-code step counts the 6 holes it cuts: "${pill}"`);
        await shots('hole-file');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const second = await download('cam-export-gcode');
        assert(second.length === 2, `one file per sheet: ${second.map((f) => f.name).join(', ')}`);
        assert(second[0].outer === 0 && second[0].inner === 4 && second[0].skipped === 0, `sheet 1: ${facts(second[0])}`);
        assert(second[1].outer === 0 && second[1].inner === 2 && second[1].skipped === 0, `sheet 2: ${facts(second[1])}`);
        // every hole centre in exactly one of the two files of its sheet (same sheet coordinates)
        for (let i = 0; i < 2; i++) {
          const all = [...first[i].holeCentres, ...second[i].holeCentres];
          const dup = all.filter((c, j) => all.findIndex((d) => near(c, d)) !== j);
          assert(dup.length === 0, `sheet ${i + 1}: no hole is cut twice: ${JSON.stringify(dup)}`);
          assert(all.length === (i === 0 ? 12 : 6), `sheet ${i + 1}: every hole is cut: ${all.length}`);
        }
        // file 1 again: unchanged, not blocked by the narrower toolpaths of the holes
        await page.getByTestId('cam-scope-sheets').check();
        await page.getByTestId('cam-bit').selectOption('em-6mm');
        await page.getByTestId('cam-confirm-left-out').check();
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const again = await download('cam-export-gcode');
        assert(again.map(facts).join('|') === first.map(facts).join('|'), `file 1 again: ${again.map(facts).join(' · ')}`);
        await closeModal();
        return `${second.map((f) => `${f.name}: ${facts(f)}`).join(' · ')} · file 1 again ${again.map(facts).join(' · ')}`;
      });

      await recordStep('Inch, 1/4"', 'Open plate-in.dxf › CNC / CAM › 1/4" › Kerf › Export › separate file › Export', 'G20: 1 + 2, skipped=4; 1/8" file 0 + 4', async () => {
        await openDxf('holes-plate-in.dxf', fixtureDxf(1 / 25.4, 1));
        await page.keyboard.press('Escape');
        await openCam();
        await page.getByTestId('cam-scope-all').check();
        await page.getByTestId('cam-bit').selectOption('em-1-4in');
        await applyKerf();
        const sizes = await page.getByTestId('cam-left-out-sizes').innerText();
        assert(/Left out: 2 × Ø0\.1575 in, 2 × Ø0\.2362 in\./.test(sizes), `inch sizes: "${sizes}"`);
        const label = await page.getByTestId('cam-hole-file').innerText();
        assert(/the 4 holes with the Ø0\.125 in bit/.test(label), `the 1/8" bit: "${label}"`);
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        await page.getByTestId('cam-confirm-left-out').check();
        const [f1] = await download('cam-export-gcode');
        assert(f1.g20 && !f1.g21 && f1.outer === 1 && f1.inner === 2 && f1.skipped === 4, `file 1: G20 ${facts(f1)}`);
        assert(/2 x D0\.157 in, 2 x D0\.236 in/.test(f1.notCut), `file 1 names the holes in inches: "${f1.notCut}"`);
        await closeModal();
        await selectLanguage(page, 'da');
        await page.locator('[data-ribbon-tab="output"]').click();
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="GCODEOUT"]').first().click();
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
        const da = await status();
        await shots('left-out-da');
        assert(/Udeladt: 2 × Ø0\.1575 in, 2 × Ø0\.2362 in\./.test(da) && /Lav en særskilt fil til de 4 huller med fræseren Ø0\.125 in/.test(da), `Danish: "${da}"`);
        await page.getByTestId('cam-hole-file').click();
        await page.waitForFunction(() => /Særskilt fil: Kun de 4 udeladte omrids er markeret/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
        await closeModal();
        await selectLanguage(page, 'en');
        await openCam();
        assert(await page.getByTestId('cam-scope-selection').isChecked(), 'the studio opens on the 4 selected holes');
        assert((await page.getByTestId('cam-bit').inputValue()) === 'em-1-8in', 'the 1/8" bit is chosen');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [f2] = await download('cam-export-gcode');
        assert(f2.g20 && f2.outer === 0 && f2.inner === 4 && f2.skipped === 0, `file 2: G20 ${facts(f2)}`);
        const all = [...f1.holeCentres, ...f2.holeCentres];
        assert(all.length === 6 && all.every((c, j) => all.findIndex((d) => near(c, d)) === j), `every hole once: ${JSON.stringify(all)}`);
        await closeModal();
        return `file 1 ${facts(f1)} "${f1.notCut}" · file 2 ${facts(f2)} · DA "${da.slice(0, 160)}…"`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
