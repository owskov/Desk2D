// Suite 08 · 8.G[cam_kerf_stale] — cut files never use out-of-date kerf toolpaths, and selected marking text is named
// (kerf-foraeldet-skaerefil-01, with cnc-tekst-udeladt and ailaser-kerfbaner). Synthetic drawings, opened as DXF:
//   plate 100 × 50 with a Ø20 hole at (50, 25) in mm, the same plate 4 × 2 in with a Ø0.8 in hole in inches, and a
//   marking drawing with a line and a TEXT on ENGRAVE.
// FACIT, measured in the files themselves (own DXF / SVG reader, not the Desk2D parser):
//   A. CNC / CAM, custom kerf 3 mm: DXF outer path 103 × 53, hole r 8.5. Kerf typed 3.01: DXF and SVG are not saved,
//      the message names 3.01 and has one click; after it the outer path is 103.01 × 53.01 and the hole r 8.495
//      (offset 1.505). Before the fix the file was saved with 1.500.
//   B. The hole moved by 0.01 mm: no file until the toolpaths are made again; then the hole path centre is at 50.01.
//      Saved as .f2d and opened again: the same file, no new block.
//   C. Inches, kerf 0.125 in: 4.125 × 2.125 in; 0.1254 in (0.01 mm more) is blocked, then 4.1254 × 2.1254 in.
//   D. After 2D Nesting with kerf on the sheets, a packed hole moved by 0.01 mm: Export DXF › Sheets only and Batch ZIP
//      are not written, the notice has one click, after it the sheet file has the new path (r 8.5, moved 0.01).
//   E. Laser Studio on a plate with current toolpaths: the details say it cuts 2 toolpaths (3 mm kerf) instead of the
//      outlines; the DXF has the 103 × 53 path and the r 8.5 hole, once each, no bridges and no 100 × 50 / r 10
//      outline. With the hole moved: the row is not made, one click makes the toolpaths again, the row follows.
//   F. Line + TEXT on ENGRAVE selected: the studio, the G-code and the DXF message say the text is not cut (TXTEXP).

import { readFile } from 'node:fs/promises';

/** Plate W × H with a hole of diameter D at its centre; `insunits` 4 = mm, 1 = inch. */
function plateDxf(w, h, d, insunits) {
  const rows = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', insunits, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', '0', '90', 4, '70', 1, '10', 0, '20', 0, '10', w, '20', 0, '10', w, '20', h, '10', 0, '20', h,
    '0', 'CIRCLE', '8', '0', '10', w / 2, '20', h / 2, '30', 0, '40', d / 2,
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

function markingDxf() {
  const rows = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', 1,
    '0', 'LAYER', '2', 'ENGRAVE', '70', 0, '62', 3, '6', 'CONTINUOUS', '0', 'ENDTAB', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', 'ENGRAVE', '10', 0, '20', 0, '30', 0, '11', 40, '21', 0, '31', 0,
    '0', 'TEXT', '8', 'ENGRAVE', '10', 0, '20', 10, '30', 0, '40', 5, '1', 'A-01',
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Bounding box of a bulged polyline (arc extents included). */
function polyBox(pts, closed) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const add = (x, y) => { box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x); box.minY = Math.min(box.minY, y); box.maxY = Math.max(box.maxY, y); };
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    add(a.x, a.y);
    if (!closed && i === n - 1) break;
    const b = pts[(i + 1) % n];
    if (!a.b) continue;
    const th = 4 * Math.atan(a.b);
    const c = Math.hypot(b.x - a.x, b.y - a.y);
    const r = c / (2 * Math.sin(Math.abs(th) / 2));
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const s = (c / 2) / Math.tan(th / 2);
    const cx = mx - (s * (b.y - a.y)) / c, cy = my + (s * (b.x - a.x)) / c;
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    for (let k = 0; k < 4; k++) {
      const q = (k * Math.PI) / 2;
      let d = th > 0 ? q - a0 : a0 - q;
      d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      if (d <= Math.abs(th) + 1e-12) add(cx + r * Math.cos(q), cy + r * Math.sin(q));
    }
  }
  return box;
}

/** Closed shapes of a DXF file: polylines as boxes, circles (and full sets of arcs) as centre + radius. */
function readDxfShapes(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const ents = [];
  let cur = null;
  for (let i = start + 1; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      if (v === 'ENDSEC') break;
      cur = { type: v, g: [] };
      ents.push(cur);
    } else if (cur) cur.g.push([Number(c), v]);
  }
  const shapes = [];
  const arcs = new Map();
  const num = (e, code) => Number(e.g.find(([c]) => c === code)?.[1]);
  for (let i = 0; i < ents.length; i++) {
    const e = ents[i];
    if (e.type === 'LWPOLYLINE') {
      const pts = [];
      for (const [c, v] of e.g) {
        if (c === 10) pts.push({ x: Number(v), y: 0, b: 0 });
        else if (c === 20) pts[pts.length - 1].y = Number(v);
        else if (c === 42) pts[pts.length - 1].b = Number(v);
      }
      shapes.push({ kind: 'poly', layer: e.g.find(([c]) => c === 8)?.[1], ...polyBox(pts, (num(e, 70) & 1) === 1) });
    } else if (e.type === 'POLYLINE') {
      const pts = [];
      let j = i + 1;
      for (; j < ents.length && ents[j].type === 'VERTEX'; j++) pts.push({ x: num(ents[j], 10), y: num(ents[j], 20), b: num(ents[j], 42) || 0 });
      shapes.push({ kind: 'poly', layer: e.g.find(([c]) => c === 8)?.[1], ...polyBox(pts, (num(e, 70) & 1) === 1) });
      i = j;
    } else if (e.type === 'CIRCLE') {
      shapes.push({ kind: 'circle', cx: num(e, 10), cy: num(e, 20), r: num(e, 40) });
    } else if (e.type === 'ARC') {
      const key = [num(e, 10), num(e, 20), num(e, 40)].map((x) => x.toFixed(6)).join(',');
      const sweep = (((num(e, 51) - num(e, 50)) % 360) + 360) % 360 || 360;
      arcs.set(key, (arcs.get(key) ?? 0) + sweep);
    } else if (e.type === 'LINE') {
      shapes.push({ kind: 'line' });
    }
  }
  for (const [key, sweep] of arcs) {
    const [cx, cy, r] = key.split(',').map(Number);
    shapes.push({ kind: sweep >= 359.9 ? 'circle' : 'arc', cx, cy, r, sweep });
  }
  return shapes;
}

/** Closed paths of an SVG cut file (curves are written as points): box and largest distance from the box centre. */
function readSvgShapes(text) {
  const out = [];
  for (const m of text.matchAll(/<path\b[^>]*\sd="([^"]+)"/g)) {
    const pts = [];
    for (const seg of m[1].matchAll(/([MLAZ])([^MLAZ]*)/gi)) {
      const n = (seg[2].match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
      const cmd = seg[1].toUpperCase();
      if (cmd === 'A') for (let k = 0; k + 6 < n.length; k += 7) pts.push([n[k + 5], n[k + 6]]);
      else for (let k = 0; k + 1 < n.length; k += 2) pts.push([n[k], n[k + 1]]);
    }
    if (pts.length < 3) continue;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const box = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
    out.push({ ...box, w: box.maxX - box.minX, h: box.maxY - box.minY, cx, cy, r: Math.max(...pts.map(([x, y]) => Math.hypot(x - cx, y - cy))) });
  }
  for (const m of text.matchAll(/<circle\b[^>]*>/g)) {
    const a = (k) => Number(new RegExp(`\\s${k}="([^"]+)"`).exec(m[0])?.[1]);
    out.push({ w: 2 * a('r'), h: 2 * a('r'), cx: a('cx'), cy: a('cy'), r: a('r') });
  }
  return out;
}

const close = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;
const sizeOf = (s) => `${(s.maxX - s.minX).toFixed(4)} × ${(s.maxY - s.minY).toFixed(4)}`;

/** The outer path and the hole of a plate cut file. */
function plateFacts(shapes) {
  const polys = shapes.filter((s) => s.kind === 'poly');
  const circles = shapes.filter((s) => s.kind === 'circle');
  const outer = polys.length === 1 ? polys[0] : null;
  return {
    polys: polys.length,
    circles: circles.length,
    other: shapes.length - polys.length - circles.length,
    w: outer ? outer.maxX - outer.minX : NaN,
    h: outer ? outer.maxY - outer.minY : NaN,
    r: circles.length === 1 ? circles[0].r : NaN,
    cx: circles.length === 1 ? circles[0].cx : NaN,
    ox: outer ? outer.minX : NaN,
    text: `${polys.map(sizeOf).join(', ')} | ${circles.map((c) => `r ${c.r.toFixed(4)} @ ${c.cx.toFixed(4)},${c.cy.toFixed(4)}`).join(', ')}`,
  };
}

function unzipStored(buf) {
  const out = new Map();
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const s = p + 30 + nameLen + extraLen;
    out.set(name, buf.subarray(s, s + size));
    p = s + size;
  }
  return out;
}

export default {
  id: 'cam_kerf_stale',
  title: 'Cut files never use out-of-date kerf toolpaths (CNC / CAM DXF and SVG, sheets only, Batch ZIP, Laser Studio), measured in the files, with one click to make them again; selected marking text is named (mm, inch, .f2d)',
  commands: ['GCODEOUT', 'NEST', 'AILASER', 'DXFOUT'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, submitCli, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const camMsg = () => page.getByTestId('cam-status').innerText();
    const modalGone = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 8000 });
    const openCam = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^CNC \/ CAM$/i);
      await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
    };
    const closeCam = async () => {
      await page.keyboard.press('Escape');
      await modalGone();
    };
    const cutterSelect = () => page.locator('select:has(option[value="plasma"])').first();
    const kerfInput = () => page.locator('label', { hasText: /^Kerf \(/ }).locator('input').first();
    const setKerf = async (v) => {
      await cutterSelect().selectOption('custom');
      await kerfInput().fill(String(v));
      await kerfInput().press('Tab');
      await waitRaf(page);
    };
    const applyKerf = async () => {
      await page.getByTestId('cam-apply-kerf').click();
      await page.waitForFunction(() => /CAM_KERF/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
    };
    /**
     * The one click next to the file block. The paragraph itself can stay: a 3.01 mm custom kerf still differs from the
     * router bit of step 4, which only blocks the G-code (as before). The new status line says the toolpaths are made.
     */
    const reapply = async () => {
      const before = await camMsg();
      await page.getByTestId('cam-kerf-mismatch-reapply').click();
      await page.waitForFunction((b) => {
        const t = document.querySelector('[data-testid="cam-status"]')?.textContent || '';
        return t !== b && /CAM_KERF/.test(t);
      }, before, { timeout: 8000 });
    };
    const download = async (click) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click()]);
      return { name: dl.suggestedFilename(), bytes: await readFile(await dl.path()) };
    };
    /** Clicks and asserts that nothing is downloaded. */
    const noDownload = async (click, what) => {
      let got = null;
      const on = (d) => { got = d.suggestedFilename(); };
      page.on('download', on);
      await click();
      await page.waitForTimeout(1200);
      page.off('download', on);
      assert(got === null, `${what}: a file was written (${got})`);
    };
    const openDxf = async (name, text) => {
      await page.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
      await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')), name, { timeout: 10000 });
      await waitRaf(page);
      await page.keyboard.press('Escape');
    };
    /** Clicks a circle on its edge (the side away from its kerf path), like a user picks it. */
    const pickCircle = async (c) => {
      await page.keyboard.press('Escape');
      const p = await worldToPagePoint(page, c.center.x, c.center.y + c.radius);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
      const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
      assert(sel.length === 1 && sel[0] === c.id, `picked ${JSON.stringify(sel)} instead of ${c.id}`);
    };
    /** MOVE the given circle by (dx, dy), typed like a user does. */
    const move = async (c, dx, dy) => {
      await pickCircle(c);
      await submitCli(page, 'MOVE');
      await submitCli(page, '0,0');
      await submitCli(page, `@${dx},${dy}`);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const hole = async (r) => (await getActiveDoc(page)).entities.find((e) => e.type === 'circle' && !e.camKerf && Math.abs(e.radius - r) < 1e-6 && !e.nestCopy);
    const camDxf = async () => plateFacts(readDxfShapes((await download(() => page.getByTestId('cam-export-dxf').click())).bytes.toString('utf8')));

    try {
      let freshDxf = null;
      await recordStep('A · Ø3 → Ø3.01 mm', 'Open plate.dxf › CNC / CAM › Custom width 3 › Kerf › DXF › 3.01 › DXF › one click › DXF / SVG', 'Blocked, then 103.01 × 53.01 and r 8.495 in the file', async () => {
        await openDxf('kerf-plate.dxf', plateDxf(100, 50, 20, 4));
        await openCam();
        await page.getByTestId('cam-scope-all').check();
        await setKerf(3);
        await applyKerf();
        const a = await camDxf();
        assert(a.polys === 1 && a.circles === 1 && close(a.w, 103) && close(a.h, 53) && close(a.r, 8.5), `3 mm kerf file: ${a.text}`);
        await setKerf(3.01);
        await noDownload(() => page.getByTestId('cam-export-dxf').click(), 'DXF with 3 mm toolpaths for a 3.01 mm kerf');
        await noDownload(() => page.getByTestId('cam-export-svg').click(), 'SVG with 3 mm toolpaths for a 3.01 mm kerf');
        const why = await page.getByTestId('cam-kerf-mismatch').innerText();
        assert(/3\.01/.test(why) && /\b3 mm\b|\b3\b/.test(why), `the message names both widths: "${why}"`);
        const btn = page.getByTestId('cam-kerf-mismatch-reapply');
        const label = await btn.innerText();
        assert(/Make the toolpaths again for 3\.01 mm/.test(label), `one click: "${label}"`);
        await reapply();
        const b = await camDxf();
        assert(b.polys === 1 && b.circles === 1 && close(b.w, 103.01) && close(b.h, 53.01) && close(b.r, 8.495), `3.01 mm kerf file: ${b.text}`);
        const svg = readSvgShapes((await download(() => page.getByTestId('cam-export-svg').click())).bytes.toString('utf8'));
        const outer = svg.find((s) => s.w > 100);
        const inner = svg.find((s) => s.w < 20);
        assert(svg.length === 2 && outer && inner && close(outer.w, 103.01, 1e-3) && close(outer.h, 53.01, 1e-3) && close(inner.r, 8.495, 1e-3),
          `SVG: ${svg.map((s) => `${s.w.toFixed(4)} × ${s.h.toFixed(4)} r ${s.r.toFixed(4)}`).join(', ')}`);
        freshDxf = b;
        return `3 mm: ${a.text} · 3.01 blocked "${why.slice(0, 140)}" → "${label}" → ${b.text} · SVG ${outer.w.toFixed(3)} × ${outer.h.toFixed(3)}, r ${inner.r.toFixed(4)}`;
      });

      await recordStep('B · hole moved 0.01 mm, .f2d', 'MOVE the hole @0.01,0 › CNC / CAM › DXF › Kerf › DXF › Save .f2d › open › DXF', 'Blocked, then the hole path at 50.01; reopened file the same', async () => {
        await closeCam();
        const h = await hole(10);
        await move(h, 0.01, 0);
        assert(close((await hole(10)).center.x, 50.01, 1e-9), 'the hole moved by 0.01 mm');
        await openCam();
        await noDownload(() => page.getByTestId('cam-export-dxf').click(), 'DXF with the old hole path');
        const msg = await camMsg();
        assert(/out of date|changed|update|again/i.test(msg), `the message says what is old: "${msg}"`);
        await applyKerf();
        const b = await camDxf();
        assert(close(b.cx, 50.01) && close(b.r, 8.495) && close(b.w, 103.01), `after one click: ${b.text}`);
        await closeCam();
        const saved = await download(() => page.locator('.cad-ribbon-strip').getByRole('button', { name: 'Save .f2d', exact: true }).click());
        await page.getByTestId('file-open-input').setInputFiles({ name: 'kerf-plate-reopened.f2d', mimeType: 'application/json', buffer: saved.bytes });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('kerf-plate-reopened'), null, { timeout: 8000 });
        await waitRaf(page);
        await openCam();
        await page.getByTestId('cam-scope-all').check();
        await setKerf(3.01);
        // Only the router note may stay (3.01 mm toolpaths vs the Ø3 bit of step 4, G-code only); never the file block.
        const note = (await page.getByTestId('cam-kerf-mismatch').count()) ? await page.getByTestId('cam-kerf-mismatch').innerText() : '';
        assert(!/but the step 3 cutter is/.test(note), `no new file block after save and open: "${note}"`);
        const c = await camDxf();
        assert(c.text === b.text, `the reopened drawing gives the same file: ${c.text} vs ${b.text}`);
        await closeCam();
        return `blocked "${msg.slice(0, 160)}" → ${b.text} · .f2d reopened → ${c.text}`;
      });

      await recordStep('C · inches', 'Open plate-in.dxf › CNC / CAM › Custom width 0.125 in › Kerf › DXF › 0.1254 › one click › DXF', '4.125 × 2.125 in, blocked at +0.01 mm, then 4.1254 × 2.1254 in', async () => {
        await openDxf('kerf-plate-in.dxf', plateDxf(4, 2, 0.8, 1));
        await openCam();
        await page.getByTestId('cam-scope-all').check();
        await setKerf(0.125);
        await applyKerf();
        const a = await camDxf();
        assert(close(a.w, 4.125, 1e-6) && close(a.h, 2.125, 1e-6) && close(a.r, 0.3375, 1e-6), `0.125 in file: ${a.text}`);
        await setKerf(0.1254);
        await noDownload(() => page.getByTestId('cam-export-dxf').click(), 'inch DXF 0.01 mm too narrow');
        await reapply();
        const b = await camDxf();
        assert(close(b.w, 4.1254, 1e-6) && close(b.h, 2.1254, 1e-6) && close(b.r, 0.3373, 1e-6), `0.1254 in file: ${b.text}`);
        await closeCam();
        return `${a.text} → blocked → ${b.text}`;
      });

      await recordStep('D · sheets after NEST', 'Open plate › 2D Nesting 2 × 300 × 200 › CNC / CAM Sheets only › Kerf 3 › MOVE a packed hole @0.01,0 › Export DXF › Sheets only · Batch ZIP › one click › Export DXF', 'Not written, then the new hole path in the sheet file', async () => {
        await openDxf('kerf-sheets.dxf', plateDxf(100, 50, 20, 4));
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        const qty = page.locator('[data-testid="nest-part-qty"]').first();
        await qty.fill('2');
        await qty.press('Tab');
        for (const [id, v] of [['nest-sheet-w', 300], ['nest-sheet-h', 200]]) {
          await page.getByTestId(id).fill(String(v));
          await page.getByTestId(id).press('Tab');
        }
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && (btn.textContent || '').includes('2');
        }, null, { timeout: 20000 });
        await page.getByTestId('nest-apply-btn').click();
        await modalGone();
        await page.keyboard.press('Escape');
        await openCam();
        await page.getByTestId('cam-scope-sheets').check();
        await setKerf(3);
        await applyKerf();
        await closeCam();
        const dismiss = page.getByTestId('file-notice').getByRole('button', { name: /^OK$/ });
        if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
        const doc = await getActiveDoc(page);
        const packed = doc.entities.filter((e) => e.type === 'circle' && !e.camKerf && e.nestCopy?.role === 'part');
        assert(packed.length === 2, `2 packed holes, got ${packed.length}`);
        const target = packed[0];
        await move(target, 0.01, 0);
        const exportDxf = async () => {
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^Export DXF$/i);
          // Asked once per nest; a given answer (Sheets only) is kept for the next export.
          const asked = await page.getByTestId('confirm-dialog').waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false);
          if (asked) await page.getByTestId('confirm-dialog-confirm').click();
        };
        await noDownload(exportDxf, 'sheets-only DXF with the old hole path');
        const notice = await page.getByTestId('file-notice').innerText();
        assert(/1 kerf toolpath is out of date/.test(notice), `the notice says what is old: "${notice}"`);
        const refresh = page.getByTestId('file-notice-refresh-kerf');
        assert(/Make the toolpaths again/.test(await refresh.innerText()), 'one click in the notice');
        // pdf-import-side-02: other notices hide after 7 s; this one keeps its one click until the user acts.
        await page.waitForTimeout(7600);
        assert(await refresh.isVisible(), 'The out-of-date kerf notice must stay after 7 s');
        // Batch ZIP takes the same answer and is not written either.
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Batch ZIP$/i);
        await page.getByTestId('batch-export-dialog').waitFor({ state: 'visible', timeout: 4000 });
        await page.getByTestId('batch-format-dxf-zip').click();
        const active = await page.evaluate(() => [...document.querySelectorAll('.doc-tab')].findIndex((t) => t.classList.contains('active')));
        await page.getByTestId('batch-export-dialog').getByRole('button', { name: /^None$/ }).click();
        await page.locator('.batch-tab-row input[type="checkbox"]').nth(active).check();
        await noDownload(async () => {
          await page.getByTestId('batch-export-confirm-btn').click();
          const q = page.getByTestId('confirm-dialog');
          if (await q.isVisible().catch(() => false)) await page.getByTestId('confirm-dialog-confirm').click();
        }, 'Batch ZIP of the sheets with the old hole path');
        await modalGone().catch(() => undefined);
        await page.getByTestId('file-notice-refresh-kerf').click();
        await waitRaf(page);
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), exportDxf()]);
        const shapes = readDxfShapes((await readFile(await dl.path())).toString('utf8'));
        // Sheets only is a cut file. Measure the actual DXF entities, without reconstructing any toolpaths.
        const paths = shapes.filter((s) => s.kind === 'circle').sort((a, b) => a.cx - b.cx);
        const outer = shapes.filter((s) => s.kind === 'poly');
        assert(outer.length === 2 && outer.every((p) => close(p.maxX - p.minX, 103) && close(p.maxY - p.minY, 53)),
          `sheet file: expected two 103 × 53 toolpaths: ${JSON.stringify(outer)}`);
        assert(paths.length === 2 && paths.every((c) => close(c.r, 8.5)), `expected two r8.5 toolpaths only: ${JSON.stringify(paths)}`);
        const current = await getActiveDoc(page);
        const outlines = current.entities.filter((e) => packed.some((p) => p.id === e.id))
          .map((e) => ({ cx: e.center.x - e.nestCopy.sheetBox.x, cy: e.center.y - e.nestCopy.sheetBox.y }))
          .sort((a, b) => a.cx - b.cx);
        assert(outlines.length === 2 && paths.every((c, i) => close(c.cx, outlines[i].cx) && close(c.cy, outlines[i].cy)),
          `every path is centred on its hole in the drawing: ${JSON.stringify({ paths, outlines })}`);
        assert(paths.filter((c) => close(c.cx - Math.round(c.cx), 0.01, 1e-6)).length === 1, 'Expected one hole moved by 0.01');
        const holes = paths;
        return `blocked "${notice.slice(0, 150)}" (DXF and Batch ZIP) → ${dl.suggestedFilename()}: holes ${holes.map((c) => `r ${c.r} @ ${c.cx.toFixed(3)}`).join(', ')}`;
      });

      await recordStep('E · Laser Studio', 'Open plate › CNC / CAM Kerf 3 › Tools › Laser Studio › Cut CAM_KERF › Save · MOVE hole @0.01,0 › Laser Studio › Refresh › Cut CAM_KERF › Save', '103 × 53 and r 8.5 once each, no bridges; stale blocked with one click', async () => {
        await openDxf('kerf-laser.dxf', plateDxf(100, 50, 20, 4));
        await openCam();
        await page.getByTestId('cam-scope-all').check();
        await setKerf(3);
        await applyKerf();
        await closeCam();
        const studio = page.getByTestId('batch-file-studio');
        const openStudio = async () => {
          await clickRibbonTab(page, 'Tools');
          await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
          await studio.waitFor({ state: 'visible', timeout: 5000 });
          // With Preview on (Laser-Heal) the open drawing is suggested, not loaded by itself (laser-heal-ux-01).
          await page.waitForFunction(() => document.querySelector('[data-testid="ailaser-suggest-load"]') || document.querySelector('[data-testid="bfs-row"]'), null, { timeout: 15000 });
          const load = page.getByTestId('ailaser-suggest-load');
          if (await load.isVisible().catch(() => false)) await load.click();
        };
        const saveFile = async () => {
          // A fresh Studio session must ask about the generated layer, even after refreshing stale toolpaths.
          const kerf = page.locator('[data-testid="laser-plan-unknown"][data-layer="CAM_KERF"]');
          await kerf.waitFor({ state: 'visible' });
          assert(await page.getByTestId('bfs-save').isDisabled(), 'Saving waits for the CAM_KERF role');
          await kerf.getByTestId('laser-plan-role-cut').click();
          await kerf.waitFor({ state: 'detached' });
          const { name, bytes } = await download(() => page.getByTestId('bfs-save').click());
          const text = /\.zip$/i.test(name) ? [...unzipStored(bytes).values()][0].toString('utf8') : bytes.toString('utf8');
          return plateFacts(readDxfShapes(text));
        };
        await openStudio();
        await page.getByTestId('ailaser-ready-badge').waitFor({ state: 'visible', timeout: 15000 });
        const notes = await page.getByTestId('ailaser-notes').innerText();
        assert(/Cuts 2 kerf toolpaths from CNC \/ CAM \(3 mm kerf\) instead of their outlines/.test(notes), `the studio says what it cuts: "${notes}"`);
        const a = await saveFile();
        assert(a.polys === 1 && a.circles === 1 && a.other === 0 && close(a.w, 103) && close(a.h, 53) && close(a.r, 8.5), `laser file: ${a.text} (+${a.other} other)`);
        await page.keyboard.press('Escape');
        const discard = page.getByTestId('bfs-confirm-discard');
        if (await discard.isVisible().catch(() => false)) await discard.click();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        const h = await hole(10);
        await move(h, 0.01, 0);
        await openStudio();
        const err = page.getByTestId('bfs-preview-error');
        await err.waitFor({ state: 'visible', timeout: 15000 });
        const errText = await err.innerText();
        assert(/1 kerf toolpath is out of date/.test(errText), `the row is not made: "${errText}"`);
        const banner = page.getByTestId('ailaser-kerf-stale');
        assert(/1 kerf toolpath is out of date/.test(await banner.innerText()), 'the studio says it above the rules');
        await page.getByTestId('ailaser-kerf-refresh').click();
        await page.getByTestId('ailaser-ready-badge').waitFor({ state: 'visible', timeout: 15000 });
        assert((await banner.count()) === 0, 'the banner goes once the toolpaths are current');
        const b = await saveFile();
        assert(b.polys === 1 && b.circles === 1 && b.other === 0 && close(b.cx, 50.01) && close(b.r, 8.5) && close(b.w, 103), `after one click: ${b.text}`);
        await page.keyboard.press('Escape');
        if (await discard.isVisible().catch(() => false)) await discard.click();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        return `"${notes.match(/Cuts[^.]*\./)?.[0]}" → ${a.text} · moved: "${errText.slice(0, 90)}" → one click → ${b.text}`;
      });

      await recordStep('F · marking text', 'Open marks.dxf › select line + text › CNC / CAM › G-code › DXF', 'The studio, the G-code and the DXF message name the text and TXTEXP', async () => {
        await openDxf('kerf-marks.dxf', markingDxf());
        const doc = await getActiveDoc(page);
        await submitCli(page, 'SELECTALL');
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        assert(sel.length === doc.entities.length, `line and text selected: ${JSON.stringify(sel)}`);
        await openCam();
        const said = await page.getByTestId('cam-skipped-text').innerText();
        assert(/1 text on a marking layer is not cut/.test(said) && /TXTEXP/.test(said), `the studio: "${said}"`);
        const depth = page.getByTestId('cam-confirm-tool-depth');
        if (await depth.isVisible().catch(() => false)) await depth.check();
        await page.getByTestId('cam-export-gcode').click();
        await waitRaf(page);
        const nc = await camMsg();
        assert(/1 text on a marking layer is not cut/.test(nc), `G-code message: "${nc}"`);
        await page.getByTestId('cam-export-dxf').click();
        await waitRaf(page);
        const dxf = await camMsg();
        assert(/1 text on a marking layer is not cut/.test(dxf), `DXF message: "${dxf}"`);
        await closeCam();
        return `"${said}"`;
      });

      await recordStep('G · CNC after moving a cutout', 'Move hole › reject old paths › recalculate › center zero › tabs › review travel', 'Fresh numbered cuts, bridges and limits in the approved program', async () => {
        await openDxf('moved-cutout.dxf', plateDxf(160, 100, 50, 4));
        await openCam();
        await page.getByTestId('cam-scope-all').check();
        await setKerf(3);
        await applyKerf();
        await closeCam();
        await move(await hole(25), 5, 0);
        await openCam();
        const save = () => page.getByTestId('cam-export-gcode').click();
        await noDownload(save, 'G-code with a stale hole path');
        assert(/out of date|changed|update|again/i.test(await camMsg()), 'G-code should explain the stale path');
        await applyKerf();
        await page.getByTestId('cam-work-zero').selectOption('center');
        await page.getByTestId('cam-hold-inner').click();
        await page.getByTestId('cam-simulate').click();
        const preview = page.getByTestId('cam-toolpath-preview');
        await preview.getByTestId('cam-axes').waitFor();
        const order = await preview.locator('[data-path] text').allTextContents();
        assert(order.join() === '1,2' && await preview.locator('[data-tab]').count() > 0, 'simulation shows two numbered paths and tabs');
        await page.getByTestId('cam-confirm-tool-depth').check();
        await noDownload(save, 'unreviewed travel outside the stock');
        const travel = page.getByTestId('cam-check-travel');
        assert(await travel.evaluate(e => e === document.activeElement), 'travel warning should receive focus');
        await travel.check();
        const nc = (await download(save)).bytes.toString('utf8');
        assert(nc.includes('XY zero: center') && nc.includes('Path 1 (Inner Cutout)') && nc.includes('Path 2 (Outer Profile)'), 'center origin and cut order in G-code');
        const [inner, outer] = nc.split('Path 2 (Outer Profile)');
        assert(inner.includes('Holding tab') && outer.includes('Holding tab'), 'both pieces have bridges');
        // Original center (80,50), moved circle (85,50), compensated radius 23.5.
        const points = [...inner.matchAll(/^G[0123] X([0-9.-]+) Y([0-9.-]+)/gm)];
        assert(points.length > 2 && points.every(([, x, y]) => Math.abs(Math.hypot(+x - 5, +y) - 23.5) < 0.02), 'only the moved cutout was machined');
        assert(outer.includes('X-81.5') && outer.includes('X81.5') && outer.includes('Y-51.5') && outer.includes('Y51.5'), 'centered limits after compensation');
        await closeCam();
        return 'stale cut blocked, new center X5 Y0, travel ±81.5 × ±51.5 mm';
      });

      assert(freshDxf !== null, 'step A ran');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
