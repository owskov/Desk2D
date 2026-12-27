// Suite 08 · 8.G[cam_nest_sheets] — CNC / CAM Studio writes one file per nesting sheet, zeroed at the sheet's
// lower-left corner (cam-plader-nulpunkt-01, finder K2). Synthetic drawing, opened as DXF:
//   plate A 200×100 with a Ø20 hole and a 80×20 slot (3 contours), disc B Ø80 with a Ø20 hole (2 contours).
// 3 A + 3 B on 300×250 (spacing and margin 5) gives sheet 1: 2 A + 2 B (4 parts, 10 contours) and
// sheet 2: 1 A + 1 B (2 parts, 5 contours).
// FACIT, per file: sheet 1 → 10 toolpaths (4 outlines + 6 holes), sheet 2 → 5 toolpaths (2 + 3), G21 (mm), the cut
// moves start at X 5 / Y 5 (the margin) and stay on the 300 × 250 sheet, and the outer size of every file equals the
// sheet DXF that Nesting Studio itself exports. Before the fix: 1 program with 15 toolpaths on the drawing's
// coordinates (X 495 and up).
// Mouse-first: Ribbon › 2D Nesting › Apply › Ribbon › CNC / CAM › Sheets only › Export G-code / DXF / SVG, a selection
// on both sheets, the per-sheet simulation, and a drawing without a nest (unchanged, the dialog says drawing
// coordinates). Every file is read back without the Desk2D parser.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { selectLanguage } from '../select-language.mjs';

const SHEET = { w: 300, h: 250, margin: 5 };
const FACIT = [
  { sheet: 1, parts: 4, paths: 10, outer: 4, inner: 6 },
  { sheet: 2, parts: 2, paths: 5, outer: 2, inner: 3 },
];
const TOTAL_PATHS = 15;

/** The drawing: ENTITIES only (LWPOLYLINE with bulges, CIRCLE). */
function fixtureDxf() {
  const poly = (pts) => ['0', 'LWPOLYLINE', '8', '0', '90', pts.length, '70', '1', ...pts.flatMap(([x, y, b]) => ['10', x, '20', y, ...(b ? ['42', b] : [])])];
  const circle = (x, y, r) => ['0', 'CIRCLE', '8', '0', '10', x, '20', y, '30', 0, '40', r];
  const rows = [
    '0', 'SECTION', '2', 'ENTITIES',
    ...poly([[0, 0], [200, 0], [200, 100], [0, 100]]),
    ...circle(40, 50, 10),
    ...poly([[90, 40], [150, 40, 1], [150, 60], [90, 60, 1]]),
    ...circle(400, 50, 40),
    ...circle(400, 50, 10),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Independent G-code reader: toolpaths (a plunge at a new XY), cut extent incl. G2/G3 arc extremes, units. */
function readGcode(text) {
  let x = 0, y = 0, z = 0, abs = true, mode = 'G0';
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let paths = 0;
  let lastPlunge = null;
  const add = (px, py) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };
  const units = { g20: 0, g21: 0 };
  const comments = { outer: 0, inner: 0 };
  for (const raw of text.split(/\r?\n/)) {
    if (/Outer Profile/i.test(raw)) comments.outer++;
    if (/Inner Cutout/i.test(raw)) comments.inner++;
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!line) continue;
    const words = {};
    for (const m of line.matchAll(/([A-Z])\s*(-?\d*\.?\d+)/g)) {
      const k = m[1];
      if (k === 'G') {
        const g = Number(m[2]);
        if (g === 20) units.g20++;
        else if (g === 21) units.g21++;
        else if (g === 90) abs = true;
        else if (g === 91) abs = false;
        else if (g >= 0 && g <= 3) mode = `G${g}`;
      } else words[k] = Number(m[2]);
    }
    const nx = words.X === undefined ? x : abs ? words.X : x + words.X;
    const ny = words.Y === undefined ? y : abs ? words.Y : y + words.Y;
    const nz = words.Z === undefined ? z : abs ? words.Z : z + words.Z;
    const cutting = Math.min(z, nz) < 0 && mode !== 'G0';
    if (z >= 0 && nz < 0 && mode !== 'G0') {
      const key = `${x.toFixed(3)},${y.toFixed(3)}`;
      if (key !== lastPlunge) paths++;
      lastPlunge = key;
    }
    if (cutting) {
      add(x, y);
      add(nx, ny);
      if ((mode === 'G2' || mode === 'G3') && (words.I !== undefined || words.J !== undefined)) {
        const cx = x + (words.I ?? 0), cy = y + (words.J ?? 0);
        const r = Math.hypot(x - cx, y - cy);
        const a0 = Math.atan2(y - cy, x - cx);
        let a1 = Math.atan2(ny - cy, nx - cx);
        const ccw = mode === 'G3';
        let sweep = ccw ? a1 - a0 : a0 - a1;
        while (sweep <= 1e-9) sweep += Math.PI * 2;
        for (let k = 0; k < 4; k++) {
          const q = (k * Math.PI) / 2;
          let d = ccw ? q - a0 : a0 - q;
          while (d < 0) d += Math.PI * 2;
          while (d >= Math.PI * 2) d -= Math.PI * 2;
          if (d <= sweep) add(cx + r * Math.cos(q), cy + r * Math.sin(q));
        }
        void a1;
      }
    }
    x = nx; y = ny; z = nz;
  }
  return { paths, units, comments, box: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null };
}

/** Closed contours in a DXF ENTITIES section (LWPOLYLINE with bulges, CIRCLE): count and outer box. */
function readDxf(dxf) {
  const lines = dxf.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const boxes = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.type === 'LWPOLYLINE' && cur.layer !== 'NEST_SHEET' && cur.xs.length >= 3) {
      // Bulges only occur on the slot (a hole): its outer box never sets the sheet extent.
      boxes.push({ minX: Math.min(...cur.xs), maxX: Math.max(...cur.xs), minY: Math.min(...cur.ys), maxY: Math.max(...cur.ys) });
    } else if (cur.type === 'CIRCLE' && cur.r !== undefined) {
      boxes.push({ minX: cur.xs[0] - cur.r, maxX: cur.xs[0] + cur.r, minY: cur.ys[0] - cur.r, maxY: cur.ys[0] + cur.r });
    }
    cur = null;
  };
  for (let i = start + 1; start >= 0 && i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      cur = { type: v, xs: [], ys: [] };
    } else if (cur && c === '10') cur.xs.push(Number(v));
    else if (cur && c === '20') cur.ys.push(Number(v));
    else if (cur && c === '8') cur.layer = v;
    else if (cur && c === '40' && cur.type === 'CIRCLE') cur.r = Number(v);
  }
  flush();
  const box = boxes.length
    ? { minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)), maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)) }
    : null;
  return { contours: boxes.length, box };
}

/** SVG contours (circle, path, polyline, polygon) and the viewBox. */
function readSvg(svg) {
  const contours = (svg.match(/<(?:circle|path|polyline|polygon|rect)\b/g) ?? []).length;
  const vb = /viewBox="([^"]+)"/.exec(svg)?.[1]?.split(/[\s,]+/).map(Number) ?? null;
  return { contours, viewBox: vb };
}

/** Entries of a stored (method 0) PKZIP archive, read without the Desk2D zip code. */
function unzipStored(buf) {
  const out = new Map();
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const start = p + 30 + nameLen + extraLen;
    if (method !== 0) throw new Error(`${name}: compressed ZIP entry`);
    out.set(name, buf.subarray(start, start + size));
    p = start + size;
  }
  return [...out].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
}

const fmtBox = (b) => (b ? `X ${b.minX.toFixed(2)}–${b.maxX.toFixed(2)}, Y ${b.minY.toFixed(2)}–${b.maxY.toFixed(2)}` : 'empty');
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;

export default {
  id: 'cam_nest_sheets',
  title: 'CNC / CAM after 2D Nesting: one G-code / DXF / SVG file per sheet, zeroed at the sheet corner; a selection on two sheets is split too; without a nest nothing changes',
  commands: ['NEST', 'GCODEOUT'],
  async run(ctx) {
    // Existing file comparisons intentionally keep drawing coordinates and release the waste.
    const reviewTravelAndWaste = async () => {
      const release = page.getByTestId('cam-release-inner');
      if (await release.count() && await release.getAttribute('aria-pressed') !== 'true') await release.click();
      const travel = page.getByTestId('cam-check-travel');
      if (await travel.count()) await travel.check();
    };
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, worldToPagePoint, getActiveDoc, startBlankViaRibbon } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const bytesOf = async (download) => readFile(await download.path());
    const camStatus = () => page.getByTestId('cam-status').innerText();
    const originNote = () => page.getByTestId('cam-origin-note').innerText();
    // CAM_SHEETS_SCREENSHOTS=<dir>: the studio with the zero-point note at 1280 and 1920 px (report only).
    const shots = async (name) => {
      const dir = process.env.CAM_SHEETS_SCREENSHOTS;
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
    const openCam = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^CNC \/ CAM$/i);
      await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
    };
    const closeModal = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
    };
    // CAM_SHEETS_FILES=<dir>: keep every downloaded file, for a second check with a reader outside the test (report only).
    const download = async (testId) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId(testId).click()]);
      const out = { name: dl.suggestedFilename(), bytes: await bytesOf(dl) };
      if (process.env.CAM_SHEETS_FILES) {
        await mkdir(process.env.CAM_SHEETS_FILES, { recursive: true });
        await writeFile(path.join(process.env.CAM_SHEETS_FILES, `${String(++saved).padStart(2, '0')}-${testId}-${out.name}`), out.bytes);
      }
      return out;
    };
    /** The sheet files of one export: ZIP entries (or the single file). */
    const filesOf = ({ name, bytes }) => (/\.zip$/i.test(name) ? unzipStored(bytes) : [[name, bytes]]);
    let reference = [];
    let saved = 0;

    try {
      await recordStep('2D Nesting', 'Open DXF › Ribbon › Output › 2D Nesting › Qty 3 + 3 · 300 × 250', 'Fixture: 6 parts on 2 sheets', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'cam-two-sheets.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtureDxf()) });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('cam-two-sheets'), null, { timeout: 10000 });
        await waitRaf(page);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        const qty = page.locator('[data-testid="nest-part-qty"]');
        assert((await qty.count()) === 2, `2 parts detected, got ${await qty.count()}`);
        for (let i = 0; i < 2; i++) {
          await qty.nth(i).fill('3');
          await qty.nth(i).press('Tab');
        }
        await page.getByTestId('nest-sheet-w').fill(String(SHEET.w));
        await page.getByTestId('nest-sheet-w').press('Tab');
        await page.getByTestId('nest-sheet-h').fill(String(SHEET.h));
        await page.getByTestId('nest-sheet-h').press('Tab');
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && (btn.textContent || '').includes('6');
        }, null, { timeout: 20000 });
        const tabs = await page.locator('.nest-sheet-tab').allInnerTexts();
        assert(tabs.length === 3, `2 sheet tabs and All, got ${JSON.stringify(tabs)}`);
        // Reference: Nesting Studio's own sheet export (one DXF per sheet, zeroed), read without the Desk2D parser.
        const own = await download('nest-export-dxf-btn');
        assert(/\.zip$/i.test(own.name), `Nesting Studio exports a ZIP for 2 sheets: ${own.name}`);
        reference = filesOf(own).map(([n, b]) => ({ name: n, ...readDxf(b.toString('utf8')) }));
        assert(reference.length === 2, `2 sheet DXF files, got ${reference.length}`);
        reference.forEach((r, i) => assert(r.contours === FACIT[i].paths, `${r.name}: ${r.contours} contours, facit ${FACIT[i].paths}`));
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        return `nesting's own files: ${reference.map((r) => `${r.name} ${r.contours} contours ${fmtBox(r.box)}`).join(' · ')}`;
      });

      await recordStep('CNC / CAM Studio', 'Esc › Ribbon › Output › CNC / CAM', 'Starts on Sheets only (originals and copies in the drawing)', async () => {
        // Apply selects the packed parts; Esc clears it, so the studio starts on Sheets only.
        await page.keyboard.press('Escape');
        await openCam();
        assert(await page.getByTestId('cam-scope-sheets').isChecked(), 'the studio starts on Sheets only');
        return 'Sheets only (packed parts) is checked';
      });

      await recordStep('Export G-code', 'CNC / CAM › Export G-code (.nc)', 'One program per sheet in a ZIP, zeroed at the sheet corner', async () => {
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const out = await download('cam-export-gcode');
        const files = filesOf(out);
        if (files.length === 1) {
          const g = readGcode(files[0][1].toString('utf8'));
          assert(false, `one program "${out.name}" with ${g.paths} of ${TOTAL_PATHS} toolpaths at ${fmtBox(g.box)}; status "${await camStatus()}"`);
        }
        assert(/_sheets\.zip$/.test(out.name), `ZIP named after the sheets: ${out.name}`);
        assert(files.length === 2, `2 programs, got ${files.map(([n]) => n).join(', ')}`);
        const seen = [];
        for (const [i, [name, data]] of files.entries()) {
          const want = FACIT[i];
          const g = readGcode(data.toString('utf8'));
          assert(new RegExp(`_sheet_${i + 1}\\.nc$`).test(name), `program ${i + 1} is named after its sheet: ${name}`);
          assert(g.paths === want.paths, `${name}: ${g.paths} toolpaths, facit ${want.paths}`);
          assert(g.comments.outer === want.outer && g.comments.inner === want.inner, `${name}: ${g.comments.outer} outer + ${g.comments.inner} inner, facit ${want.outer} + ${want.inner}`);
          assert(g.units.g21 > 0 && g.units.g20 === 0, `${name}: G21 only (${JSON.stringify(g.units)})`);
          const b = g.box;
          assert(b && near(b.minX, SHEET.margin) && near(b.minY, SHEET.margin), `${name}: the cut starts at the margin (5, 5): ${fmtBox(b)}`);
          assert(b.maxX <= SHEET.w - SHEET.margin + 0.02 && b.maxY <= SHEET.h - SHEET.margin + 0.02, `${name}: on the ${SHEET.w} × ${SHEET.h} sheet: ${fmtBox(b)}`);
          const r = reference[i].box;
          assert(near(b.maxX, r.maxX) && near(b.maxY, r.maxY) && near(b.minX, r.minX) && near(b.minY, r.minY),
            `${name}: same extent as Nesting Studio's ${reference[i].name}: ${fmtBox(b)} vs ${fmtBox(r)}`);
          seen.push(`${name}: ${g.paths} toolpaths (${g.comments.outer}+${g.comments.inner}), G21, ${fmtBox(b)}`);
        }
        const msg = await camStatus();
        assert(/2 sheets/.test(msg) && /sheet 1: 10 toolpaths/.test(msg) && /sheet 2: 5 toolpaths/.test(msg), `the message counts per sheet: "${msg}"`);
        assert(/lower-left corner/i.test(msg), `the message says where X0 Y0 is: "${msg}"`);
        return `${out.name} → ${seen.join(' · ')} — "${msg}"`;
      });

      await recordStep('CNC / CAM Studio', 'CNC / CAM (Sheets only)', 'The dialog says where X0 Y0 is and that 2 files come', async () => {
        const note = await originNote();
        assert(/lower-left corner of each sheet/i.test(note) && /2 sheets/.test(note) && /2 files/.test(note), `zero-point note: "${note}"`);
        await shots('cam-sheets-note');
        return `"${note}"`;
      });

      await recordStep('Simulate', 'CNC / CAM › Simulate sheet 2', 'Simulation and time are for the chosen sheet', async () => {
        const pick = page.getByTestId('cam-sim-sheet');
        assert((await pick.locator('option').count()) === 2, 'the simulation offers sheet 1 and sheet 2');
        await page.getByTestId('cam-simulate').click();
        const t1 = await page.getByTestId('cam-time-estimate').innerText();
        const m1 = await camStatus();
        assert(/sheet 1/i.test(m1) && /10 toolpaths/.test(m1), `sheet 1 simulated: "${m1}"`);
        await pick.selectOption({ index: 1 });
        await page.getByTestId('cam-simulate').click();
        const m2 = await camStatus();
        const t2 = await page.getByTestId('cam-time-estimate').innerText();
        assert(/sheet 2/i.test(m2) && /5 toolpaths/.test(m2), `sheet 2 simulated: "${m2}"`);
        assert(t1 !== t2, `the time is per sheet: "${t1}" vs "${t2}"`);
        await shots('cam-sheets-simulate');
        return `sheet 1 "${m1}" ${t1.split('—')[0].trim()} · sheet 2 "${m2}" ${t2.split('—')[0].trim()}`;
      });

      await recordStep('Laser DXF / SVG', 'CNC / CAM › DXF · SVG', 'One cut file per sheet, zeroed', async () => {
        const dxf = await download('cam-export-dxf');
        const dfiles = filesOf(dxf);
        assert(dfiles.length === 2 && /_sheets\.zip$/.test(dxf.name), `2 DXF files in a ZIP: ${dxf.name} (${dfiles.map(([n]) => n).join(', ')})`);
        const seen = [];
        for (const [i, [name, data]] of dfiles.entries()) {
          const d = readDxf(data.toString('utf8'));
          const r = reference[i];
          assert(new RegExp(`_sheet_${i + 1}\\.dxf$`).test(name), `DXF ${i + 1} named after its sheet: ${name}`);
          assert(d.contours === FACIT[i].paths, `${name}: ${d.contours} contours, facit ${FACIT[i].paths}`);
          assert(near(d.box.minX, r.box.minX) && near(d.box.minY, r.box.minY) && near(d.box.maxX, r.box.maxX) && near(d.box.maxY, r.box.maxY),
            `${name}: zeroed like Nesting Studio's ${r.name}: ${fmtBox(d.box)} vs ${fmtBox(r.box)}`);
          seen.push(`${name} ${d.contours} ${fmtBox(d.box)}`);
        }
        const svg = await download('cam-export-svg');
        const sfiles = filesOf(svg);
        assert(sfiles.length === 2 && /_sheets\.zip$/.test(svg.name), `2 SVG files in a ZIP: ${svg.name}`);
        for (const [i, [name, data]] of sfiles.entries()) {
          const s = readSvg(data.toString('utf8'));
          assert(new RegExp(`_sheet_${i + 1}\\.svg$`).test(name), `SVG ${i + 1} named after its sheet: ${name}`);
          assert(s.contours === FACIT[i].paths, `${name}: ${s.contours} contours, facit ${FACIT[i].paths}`);
          // The drawing extent of a zeroed sheet starts near X 5: the viewBox never reaches the drawing coordinates.
          assert(s.viewBox && s.viewBox[0] < SHEET.w && s.viewBox[0] + s.viewBox[2] <= SHEET.w + 20, `${name}: viewBox on the sheet: ${s.viewBox}`);
          seen.push(`${name} ${s.contours} viewBox ${s.viewBox?.map((v) => v.toFixed(1)).join(' ')}`);
        }
        const msg = await camStatus();
        assert(/2 sheets/.test(msg), `the message counts the sheets: "${msg}"`);
        await closeModal();
        return seen.join(' · ');
      });

      await recordStep('Selection on 2 sheets', 'Canvas › click a part on each sheet › CNC / CAM', 'Split per sheet, with a message', async () => {
        const doc = await getActiveDoc(page);
        const discs = doc.entities.filter((e) => e.nestCopy?.role === 'part' && e.type === 'circle' && Math.abs(e.radius - 40) < 1e-6);
        const one = discs.find((e) => e.nestCopy.sheet === 0);
        const two = discs.find((e) => e.nestCopy.sheet === 1);
        assert(one && two, 'a disc on each sheet');
        await page.keyboard.press('Escape');
        for (const e of [one, two]) {
          const p = await worldToPagePoint(page, e.center.x + e.radius, e.center.y);
          await page.mouse.click(p.x, p.y);
          await waitRaf(page);
        }
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(sel === 2, `2 discs selected, got ${sel}`);
        await openCam();
        assert(await page.getByTestId('cam-scope-selection').isChecked(), 'the studio starts on the selection');
        const note = await originNote();
        assert(/2 sheets/.test(note) && /2 files/.test(note), `the note says the selection is on 2 sheets: "${note}"`);
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const out = await download('cam-export-gcode');
        const files = filesOf(out);
        assert(files.length === 2, `2 programs for a selection on 2 sheets: ${out.name}`);
        const facts = files.map(([n, b]) => ({ n, ...readGcode(b.toString('utf8')) }));
        // Each disc brings its hole: 2 toolpaths per sheet, zeroed on its own sheet.
        for (const f of facts) {
          assert(f.paths === 2, `${f.n}: disc + hole = 2 toolpaths, got ${f.paths}`);
          assert(f.box.maxX <= SHEET.w && f.box.maxY <= SHEET.h && f.box.minX >= 0 && f.box.minY >= 0, `${f.n}: on the sheet: ${fmtBox(f.box)}`);
        }
        await closeModal();
        return `"${note}" → ${facts.map((f) => `${f.n} ${f.paths} ${fmtBox(f.box)}`).join(' · ')}`;
      });

      await recordStep('Danish', 'Sprog DA › CNC/CAM-studie', 'The zero-point note is Danish', async () => {
        await page.keyboard.press('Escape');
        await selectLanguage(page, 'da');
        await page.locator('[data-ribbon-tab="output"]').click();
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="GCODEOUT"]').first().click();
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
        const note = await originNote();
        assert(/nederste venstre hjørne/i.test(note) && /2 plader/.test(note) && /2 filer/.test(note), `Danish note: "${note}"`);
        await shots('cam-sheets-note-da');
        await closeModal();
        await selectLanguage(page, 'en');
        return `"${note}"`;
      });

      await recordStep('Ambiguous second sheet', 'Open two frames for sheet 2 › review drawing coordinates', 'No partial ZIP or automatic download after changing the origin', async () => {
        const doc = await getActiveDoc(page);
        const frame = doc.entities.find(e => e.nestCopy?.role === 'sheet' && e.nestCopy.sheet === 1);
        assert(frame, 'sheet 2 has a frame');
        const name = 'unsafe-sheets.f2d';
        const payload = JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: {
          ...doc, id: 'unsafe-sheets', name, entities: [...doc.entities, { ...frame, id: 'ambiguous-frame' }],
        } });
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/json', buffer: Buffer.from(payload) }]);
        await page.waitForFunction(n => document.querySelector('.doc-tab.active')?.title.startsWith(n), name);
        await openCam();
        const travel = page.getByTestId('cam-travel');
        const confirm = page.getByTestId('cam-confirm-tool-depth');
        const change = page.getByTestId('cam-use-drawing-coords');
        const downloads = [];
        const onDownload = dl => downloads.push(dl);
        page.on('download', onDownload);
        for (const key of [true, false]) {
          assert(await travel.count() === 2, 'both sheets visible before review');
          assert(!await confirm.isChecked(), 'returning to the sheets cannot restore approval');
          await reviewTravelAndWaste();
          await confirm.check();
          await page.getByTestId('cam-export-gcode').click();
          await page.waitForFunction(() => document.activeElement?.dataset.testid === 'cam-use-drawing-coords');
          assert(!downloads.length, 'an unsafe second sheet blocks even the first program');
          if (key) await page.keyboard.press('Enter');
          else await change.click();
          await page.getByTestId('cam-back-to-sheets').waitFor();
          assert(await travel.count() === 1 && /drawing/i.test(await travel.innerText()), 'one new program at drawing zero');
          assert(!await confirm.isChecked() && !await page.getByTestId('cam-check-travel').isChecked(), 'fresh approval required');
          assert(!downloads.length, 'switching coordinates only previews the program');
          if (key) await page.getByTestId('cam-back-to-sheets').click();
        }
        await reviewTravelAndWaste();
        await confirm.check();
        const out = await download('cam-export-gcode');
        page.off('download', onDownload);
        const nc = out.bytes.toString('utf8');
        assert(downloads.length === 1 && /\.nc$/i.test(out.name) && nc.includes('XY zero: drawing 0,0'), 'one approved drawing file');
        const { box } = readGcode(nc);
        assert(box.maxX > SHEET.w || box.maxY > SHEET.h, 'program retains drawing positions across sheets');
        await closeModal();
        return fmtBox(box);
      });

      await recordStep('Without nesting', 'New drawing › rectangle › CNC / CAM', 'One program as before; the dialog says drawing coordinates', async () => {
        await startBlankViaRibbon(page);
        await ctx.submitCli(page, 'RECTANG');
        await ctx.submitCli(page, '10,20');
        await ctx.submitCli(page, '110,70');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await openCam();
        const note = await originNote();
        assert(/drawing's coordinates/i.test(note) && /1 file/.test(note), `note without a nest: "${note}"`);
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const out = await download('cam-export-gcode');
        assert(/\.nc$/.test(out.name) && !/sheet/.test(out.name), `one .nc file as before: ${out.name}`);
        const g = readGcode(out.bytes.toString('utf8'));
        assert(g.paths === 1 && near(g.box.minX, 10) && near(g.box.minY, 20) && near(g.box.maxX, 110) && near(g.box.maxY, 70), `the drawing's coordinates: ${g.paths} toolpath, ${fmtBox(g.box)}`);
        await shots('cam-drawing-note');
        await closeModal();
        return `"${note}" → ${out.name} ${fmtBox(g.box)}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
