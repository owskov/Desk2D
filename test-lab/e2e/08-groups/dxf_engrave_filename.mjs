// Suite 08 · 8.G[dxf_engrave_filename] — Engrave File Name / Text (ENGRAVETEXT + ENGRAVEPLACE).
// Mouse-first L3 workflow: Ribbon > Output > Engrave Name on the open drawing (verb-first, noun-first,
// Apply to Drawing + one Undo, Place on Canvas with ghost/OSNAP/R/Esc, no-contour guidance) and a batch of
// 100+ synthetic DXF files (list, edit text + free-text sub line, sort/search/filter, keyboard browsing,
// before/after, drag-to-move, template change, Save to ZIP and verification of every written DXF).

import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

// Own Ribbon icon check (kept in this group file so an isolated test stage needs no extra helper module).
/**
 * Reads the icon of a visible Ribbon button as the user sees it: its rendered size, its SVG markup and the number
 * of pixels in a given colour when the same SVG is drawn at that size and device pixel ratio.
 * Used by Suite 08 groups that check a tool has its own recognisable icon (not one borrowed from another tool).
 */
async function inspectRibbonIcon(page, cmd, { colour = '#ea580c', tolerance = 60 } = {}) {
  const btn = page.locator(`.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="${cmd}"]`).first();
  await btn.waitFor({ state: 'visible', timeout: 5000 });
  return btn.evaluate(async (b, { colour, tolerance }) => {
    const svg = b.querySelector('svg');
    if (!svg) return { missing: true };
    const box = svg.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('color', getComputedStyle(b).color);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    const w = Math.round(box.width * dpr), h = Math.round(box.height * dpr);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    const { data } = g.getImageData(0, 0, w, h);
    const want = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
    let hits = 0, ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      ink++;
      if (Math.abs(data[i] - want[0]) + Math.abs(data[i + 1] - want[1]) + Math.abs(data[i + 2] - want[2]) <= tolerance) hits++;
    }
    return { w: box.width, h: box.height, dpr, html: svg.innerHTML, colourPixels: hits, inkPixels: ink };
  }, { colour, tolerance });
}

/** Signatures of icons a laser tool must not borrow: Text (T glyph), Trim (cutting cross) and the unknown-icon square. */
const BORROWED_ICON_SIGNATURES = {
  TEXT: 'points="5,7 5,5 19,5 19,7"',
  TRIM: 'x1="12" y1="3" x2="12" y2="21"',
  fallback: '<rect x="5" y="5" width="14" height="14" rx="2"',
};

const PEN = 3;
const LAYER = 'GRAVUR';
const PEN_RGB = 0x34c759;

/** Minimal ASCII DXF (mm): a W×H plate drawn as 4 LINEs plus optional circular holes, on layer CUT. */
function plateDxf(w, h, holes = [], frame = null) {
  const p = [];
  const pair = (c, v) => p.push(String(c), String(v));
  pair(0, 'SECTION');
  pair(2, 'HEADER');
  pair(9, '$INSUNITS');
  pair(70, 4);
  pair(0, 'ENDSEC');
  if (holes.some((hole) => hole.layer === LAYER)) {
    // The existing mark is already on the chosen pen. Separate tests check mismatched layer colours.
    pair(0, 'SECTION');
    pair(2, 'TABLES');
    pair(0, 'TABLE');
    pair(2, 'LAYER');
    pair(70, 1);
    pair(0, 'LAYER');
    pair(2, LAYER);
    pair(70, 0);
    pair(62, PEN);
    pair(6, 'CONTINUOUS');
    pair(0, 'ENDTAB');
    pair(0, 'ENDSEC');
  }
  pair(0, 'SECTION');
  pair(2, 'ENTITIES');
  const corners = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = corners[i];
    const [x2, y2] = corners[(i + 1) % 4];
    pair(0, 'LINE');
    pair(8, 'CUT');
    pair(10, x1);
    pair(20, y1);
    pair(30, 0);
    pair(11, x2);
    pair(21, y2);
    pair(31, 0);
  }
  if (frame) {
    // A closed frame of four lines just inside the outline on its own layer (cut-out or reference frame?).
    const f = [
      [frame.inset, frame.inset],
      [w - frame.inset, frame.inset],
      [w - frame.inset, h - frame.inset],
      [frame.inset, h - frame.inset],
    ];
    for (let i = 0; i < 4; i++) {
      pair(0, 'LINE');
      pair(8, frame.layer);
      pair(10, f[i][0]);
      pair(20, f[i][1]);
      pair(30, 0);
      pair(11, f[(i + 1) % 4][0]);
      pair(21, f[(i + 1) % 4][1]);
      pair(31, 0);
    }
  }
  for (const c of holes) {
    pair(0, 'CIRCLE');
    pair(8, c.layer || 'CUT');
    pair(10, c.x);
    pair(20, c.y);
    pair(30, 0);
    pair(40, c.r);
  }
  pair(0, 'ENDSEC');
  pair(0, 'EOF');
  return p.join('\n') + '\n';
}

/** Parse a stored (method 0) ZIP into { name: Buffer }. */
function readStoredZip(buf) {
  const out = {};
  let o = 0;
  while (o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50) {
    const method = buf.readUInt16LE(o + 8);
    const size = buf.readUInt32LE(o + 18);
    const nameLen = buf.readUInt16LE(o + 26);
    const extraLen = buf.readUInt16LE(o + 28);
    const name = buf.slice(o + 30, o + 30 + nameLen).toString('utf8');
    const start = o + 30 + nameLen + extraLen;
    if (method !== 0) throw new Error(`zip entry ${name} uses method ${method}`);
    out[name] = buf.slice(start, start + size);
    o = start + size;
  }
  return out;
}

function addDxfEntities(dxf, groups) {
  return dxf.replace('0\nENDSEC\n0\nEOF', `${groups.join('\n')}\n0\nENDSEC\n0\nEOF`);
}

function plateWithEllipse({ inBlock, startAngle = 0, endAngle, radius = 25 }) {
  const plate = plateDxf(200, 100);
  const ellipse = ['0', 'ELLIPSE', '8', inBlock ? '0' : LAYER, '10', '100', '20', '50', '30', '0',
    '11', String(radius), '21', '0', '31', '0', '40', '0.5', '41', String(startAngle), '42', String(endAngle)];
  if (!inBlock) return addDxfEntities(plate, ellipse);
  const blocks = ['0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '8', '0', '2', 'ELLIPSE_MARK', '70', '0',
    '10', '0', '20', '0', '30', '0', ...ellipse, '0', 'ENDBLK', '8', '0', '0', 'ENDSEC'].join('\n');
  const withBlock = plate.replace('0\nSECTION\n2\nENTITIES', `${blocks}\n0\nSECTION\n2\nENTITIES`);
  return addDxfEntities(withBlock, ['0', 'INSERT', '8', LAYER, '2', 'ELLIPSE_MARK', '10', '0', '20', '0', '30', '0']);
}

/** Return the actual on-disk records, including repeated vertex and XDATA groups. */
function dxfRecords(text, section) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i].trim()), lines[i + 1].trim()]);
  const ents = [];
  let inSection = false;
  let cur = null;
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 2 && v === section && pairs[i - 1]?.[1] === 'SECTION') inSection = true;
    if (!inSection) continue;
    if (c === 0) {
      if (cur) ents.push(cur);
      if (v === 'ENDSEC') break;
      cur = { type: v, g: {}, pairs: [] };
      continue;
    }
    if (cur) {
      cur.pairs.push([c, v]);
      if (!(c in cur.g)) cur.g[c] = v;
    }
  }
  return ents;
}

const dxfEntities = (text) => dxfRecords(text, 'ENTITIES').filter(({ g }) => g[67] !== '1');

async function canvasColourPixels(page, overlay = false) {
  const testId = overlay ? 'cad-overlay-canvas' : 'cad-scene-canvas';
  const rgb = overlay ? [56, 189, 248] : [52, 199, 89];
  return page.getByTestId(testId).evaluate((canvas, [r, g, b]) => {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 45 && Math.abs(data[i] - r) <= 5 && Math.abs(data[i + 1] - g) <= 5 && Math.abs(data[i + 2] - b) <= 5) count++;
    }
    return count;
  }, rgb);
}

async function previewPenPixels(page, side) {
  const screenshot = await page.getByTestId(`eng-preview-${side}`).screenshot({ scale: 'css' });
  return page.evaluate(async (png) => {
    const blob = new Blob([Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0))], { type: 'image/png' });
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    bitmap.close();
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 1] - data[i] > 40 && data[i + 1] - data[i + 2] > 30) count++;
    }
    return count;
  }, screenshot.toString('base64'));
}

function machiningGeometry(entities) {
  return entities.filter(({ g }) => g[8] !== LAYER).map(({ type, g }) =>
    JSON.stringify([type, g[8], ...[10, 20, 11, 21, 40].map((code) => g[code] === undefined ? null : Number(g[code]))]),
  ).sort();
}

function segmentClearance(a, b, point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(a.x + t * dx - point.x, a.y + t * dy - point.y);
}

export default {
  id: 'dxf_engrave_filename',
  title: 'Engrave File Name: open drawing (verb/noun-first, Apply+Undo, canvas place w/ ghost+OSNAP+R+Esc) and 100+ file batch (edit, browse, before/after, drag, Save ZIP + DXF check)',
  commands: ['ENGRAVETEXT'],
  async run(ctx) {
    const screenshotDir = process.env.ENGRAVE_SCREENSHOTS;
    const width = Number(process.env.ENGRAVE_VIEWPORT_WIDTH) || 1440;
    const viewport = { width, height: width === 1280 ? 720 : width === 1920 ? 1080 : 900 };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const studio = '[data-testid="batch-file-studio"][data-operation="engrave"]';
    const downloads = [];
    page.on('download', (download) => downloads.push(download));
    const capture = async (stage) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, `engrave-${width}-${stage}.png`) });
    };
    const openStudio = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^Engrave Name$/i);
      await page.waitForSelector(studio, { timeout: 5000 });
    };
    let placed = 0;
    const placedCount = () => placed;
    const rowCount = () => page.locator(`${studio} [data-testid="bfs-row"]`).count();
    const engraveEnts = async () => (await getActiveDoc(page)).entities.filter((e) => e.layer === LAYER);
    const waitIdle = () =>
      page.waitForFunction(() => !/processing \d+\/\d+/.test(document.querySelector('[data-testid="bfs-summary"]')?.textContent || 'processing 0/1'), null, { timeout: 60000 });
    const setProfile = async () => {
      // Settings fields commit on Enter / blur (no re-plan per keystroke).
      for (const [id, v] of [['eng-layer', LAYER], ['eng-pen', String(PEN)], ['eng-height', '5'], ['eng-minheight', '2'], ['eng-margin', '2']]) {
        await page.locator(`[data-testid="${id}"]`).fill(v);
        await page.locator(`[data-testid="${id}"]`).press('Enter');
      }
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);
      // Fixture: 200×100 plate with a Ø40 hole in the middle (CLI only builds the test geometry).
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, '200,100');
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '100,50');
      await submitCli(page, '20');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
      await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press('Escape');
      await submitCli(page, 'ZE');
      await waitRaf(page);
      const cleanScenePixels = await canvasColourPixels(page);

      await recordStep('Engrave Name', 'Ribbon > Output > Engrave Name', 'Own Ribbon icon: a name tag with a number and the laser writing it, not the Text icon', async () => {
        await clickRibbonTab(page, 'Output');
        const icon = await inspectRibbonIcon(page, 'ENGRAVETEXT');
        assert(!icon.missing && icon.w >= 14 && icon.w <= 21 && icon.h === icon.w, 'Icon size: ' + JSON.stringify({ w: icon.w, h: icon.h }));
        for (const [name, sig] of Object.entries(BORROWED_ICON_SIGNATURES)) assert(!icon.html.includes(sig), `Engrave Name must not use the ${name} icon: ${icon.html}`);
        assert(icon.html.includes('M6.5 8.5h13a2 2 0 0 1 2 2v9') && /M8\.2 13\.4l1\.5-1\.2v6\.6/.test(icon.html), 'Expected a name tag with the number 12: ' + icon.html);
        assert(icon.colourPixels >= 6, `The laser beam must be visible at ${icon.w} px: ${icon.colourPixels} orange of ${icon.inkPixels} pixels`);
        return `icon: name tag + 12 + laser (${icon.w} px, ${icon.colourPixels} laser pixels)`;
      });

      await recordStep('Engrave Name', 'Ribbon > Output > Engrave Name', 'Verb-First (0 selection) → studio, no dead end', async () => {
        await openStudio();
        const dead = await ctx.inspectOpenModalForDeadEnd(page);
        assert(!dead || !dead.deadEnd, `Engrave studio is a dead-end modal: ${JSON.stringify(dead)}`);
        assert((await rowCount()) === 1, 'The open drawing must be the first row');
        await setProfile();
        await waitIdle();
        const fit = await page.locator('[data-testid="eng-fit"]').first().getAttribute('data-fit');
        assert(fit === 'ok', `Open drawing should fit, got ${fit}`);
        const after = page.locator('[data-testid="eng-preview-after"] [data-testid="eng-preview-text"]');
        assert((await after.count()) === 1, 'After preview must show the engraving');
        assert((await page.locator('[data-testid="eng-preview-before"] [data-testid="eng-preview-text"]').count()) === 0, 'Before preview must not show the engraving');
        assert(await previewPenPixels(page, 'before') === 0, 'Before must display only the unengraved part');
        const afterPixels = await previewPenPixels(page, 'after');
        assert(afterPixels > 5, `After must visibly render engraving in the pen colour, got ${afterPixels} pixels`);
        return `studio opened with the drawing row, fit OK, After shows ${afterPixels} engraving pixels`;
      });

      await recordStep('Engrave Name', 'Studio > Apply to Drawing', 'Visible outcome + one Undo', async () => {
        const sourceName = await page.getByTestId('bfs-row').first().getAttribute('data-file');
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="batch-file-studio"]'), null, { timeout: 4000 });
        await waitRaf(page);
        const ents = await engraveEnts();
        assert(ents.length === 1 && ents[0].type === 'text', `Expected 1 TEXT on ${LAYER}, got ${ents.length}`);
        const t = ents[0];
        assert(t.colorAci === PEN, `pen ${t.colorAci} ≠ ${PEN}`);
        assert(t.position.x > 0 && t.position.x < 200 && t.position.y > 0 && t.position.y < 100, 'Text must be inside the plate');
        assert(Math.hypot(t.position.x - 100, t.position.y - 50) > 20, 'Text anchor must not be in the hole');
        assert(t.text === sourceName.replace(/^Current drawing — /, '').replace(/\.[^.]+$/, '').toUpperCase(), `Open drawing should be engraved with its file base name, got ${t.text}`);
        const scenePixels = await canvasColourPixels(page);
        assert(scenePixels - cleanScenePixels > 10, `Applied engraving must be visible on canvas, got ${scenePixels - cleanScenePixels} added pen pixels`);
        await capture('applied');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await engraveEnts()).length === 0, 'One Ctrl+Z must remove the whole engraving');
        assert(await canvasColourPixels(page) === cleanScenePixels, 'Undo must also clear the visible engraving');
        return `TEXT "${t.text}" on ${LAYER} pen ${PEN} inside the plate, ${scenePixels - cleanScenePixels} visible pen pixels; Ctrl+Z clears it`;
      });

      await recordStep('Engrave Name', 'Studio > Place on Canvas', 'Canvas placement: ghost + OSNAP (exact corner) + red spot refused + R + click, then Esc cancels', async () => {
        await openStudio();
        await waitIdle();
        await page.locator('[data-testid="eng-place-canvas"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ENGRAVEPLACE', null, { timeout: 3000 });
        // The studio is parked (hidden, rows and edits kept) so the canvas is free.
        assert((await page.locator('.modal-card:visible').count()) === 0, 'Studio must be out of the way so the canvas is free');
        // OSNAP: a click a few pixels off the plate corner lands exactly on (200,100) (endpoint snap), shown in the log.
        const corner = await worldToPagePoint(page, 200, 100);
        await page.mouse.move(corner.x - 60, corner.y + 40);
        await page.mouse.move(corner.x + 3, corner.y + 2, { steps: 6 });
        await waitRaf(page);
        await page.mouse.click(corner.x + 3, corner.y + 2);
        await waitRaf(page);
        const logs = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs)).join(' | ');
        assert(/at \(200\.00, 100\.00\)/.test(logs), `OSNAP did not snap the placement to the corner: ${logs.slice(-300)}`);
        // A red ghost (on the edge) is never committed: actionable message, command stays active.
        assert(/Not placed at \(200\.00, 100\.00\).*(green|Esc)/.test(logs), `edge click must be refused with guidance: ${logs.slice(-300)}`);
        assert((await engraveEnts()).length === 0, 'a red (no-fit) spot must not add text');
        assert(
          (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name)) === 'ENGRAVEPLACE',
          'ENGRAVEPLACE must stay active after a refused click',
        );
        await submitCli(page, 'R');
        await page.waitForFunction(() => /rot 90/.test(window.__DESK2D_TEST__.getStateSummary().activeCommand?.prompt || ''), null, { timeout: 3000 });
        const target = await worldToPagePoint(page, 30, 50);
        await page.mouse.move(target.x, target.y, { steps: 6 });
        await waitRaf(page);
        const ghostPixels = await canvasColourPixels(page, true);
        assert(ghostPixels > 10, `Expected visible text ghost before clicking, got ${ghostPixels} ghost pixels`);
        await capture('canvas-ghost');
        await page.mouse.click(target.x, target.y);
        await waitRaf(page);
        const ents = await engraveEnts();
        assert(ents.length === 1, `Canvas click should add 1 TEXT, got ${ents.length}`);
        assert(Math.abs(ents[0].rotation - Math.PI / 2) < 1e-6, 'R must rotate the text 90°');
        assert(ents[0].position.x > 15 && ents[0].position.x < 45, `placed x ${ents[0].position.x}`);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'Command ends after placing');
        // A camera update during placement must not be mistaken for a commit when Esc ends the command.
        await openStudio();
        await waitIdle();
        const drawText = page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-edit-text"]');
        await drawText.fill('EDITED 1');
        await drawText.press('Enter');
        const drawSubLine = page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-edit-sub"]');
        await drawSubLine.fill('LOT 2');
        await drawSubLine.press('Enter');
        await waitIdle();
        await page.locator('[data-testid="eng-place-canvas"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ENGRAVEPLACE', null, { timeout: 3000 });
        const zoom = (await getActiveDoc(page)).camera.zoom;
        await page.mouse.move(target.x, target.y);
        await page.mouse.wheel(0, -180);
        await page.waitForFunction((previousZoom) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.camera.zoom !== previousZoom, zoom, { timeout: 3000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'Esc must end ENGRAVEPLACE');
        assert((await engraveEnts()).length === 1, 'Esc must not add or remove engraving');
        await page.waitForSelector(studio, { state: 'visible', timeout: 3000 });
        const kept = await page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-edit-text"]').inputValue();
        assert(kept === 'EDITED 1', `Esc must bring the studio back with the row edit, got "${kept}"`);
        assert((await drawSubLine.inputValue()) === 'LOT 2', 'Esc after zoom must keep the free-text sub line');
        await page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-reset-text"]').click();
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-discard"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await page.waitForSelector(studio, { state: 'detached', timeout: 3000 });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await engraveEnts()).length === 0, 'Undo removes the canvas-placed text');
        return 'OSNAP corner refused with guidance, R rotated 90°, green click committed in the part, zoom then Esc restored both edited lines, Undo clean';
      });

      await recordStep('Engrave Name', 'Select part + Ribbon > Engrave Name', 'Noun-First (selected part only)', async () => {
        // Second, separate plate far right; select it with a window and engrave only that one.
        await submitCli(page, 'RECTANG');
        await submitCli(page, '400,0');
        await submitCli(page, '480,30');
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZE');
        await waitRaf(page);
        const a = await worldToPagePoint(page, 390, 40);
        const b = await worldToPagePoint(page, 490, -10);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(sel === 1, `window selection should pick the small plate, got ${sel}`);
        await openStudio();
        await waitIdle();
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="batch-file-studio"]'), null, { timeout: 4000 });
        const ents = await engraveEnts();
        assert(ents.length === 1 && ents[0].position.x > 400 && ents[0].position.x < 480, `text must be in the selected plate, got x=${ents[0]?.position.x}`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        return 'with a selection the text went into the selected plate (x 400–480), not the larger plate';
      });

      await recordStep('Engrave Name', 'Open DXF > Engrave Name', 'Unsupported source units block placement in the open drawing', async () => {
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'UNSUPPORTED-MICROMETERS.dxf',
          mimeType: 'application/dxf',
          buffer: Buffer.from(plateDxf(120, 60).replace('$INSUNITS\n70\n4\n', '$INSUNITS\n70\n13\n')),
        });
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.settings.unsupportedSourceUnitsCode === 13, null, { timeout: 10000 });
        await openStudio();
        await waitIdle();
        const fit = await page.locator('[data-testid="eng-fit"]').first().getAttribute('data-fit');
        assert(fit === 'unsupported-units', `open micrometre DXF must be blocked, got ${fit}`);
        assert(await page.locator('[data-testid="eng-units-blocked"]').evaluate((notice) => {
          const viewport = notice.closest('[data-testid="bfs-preview"]').getBoundingClientRect();
          const bounds = notice.getBoundingClientRect();
          return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
        }), 'corrective guidance must appear in the visible preview details');
        assert(/micromet.*verified drawing units/i.test(await page.locator('[data-testid="bfs-warnings"]').innerText()), 'expected guidance for opening a corrected file');
        assert(await page.locator('[data-testid="bfs-apply-drawing"]').isDisabled(), 'Apply must stay disabled');
        assert(await page.locator('[data-testid="eng-place-canvas"]').isDisabled(), 'Canvas placement must stay disabled');
        assert(await page.locator('[data-testid="bfs-add-files"]').isEnabled(), 'Add Files remains available');
        const [jsonReport] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="bfs-report-json"]').click()]);
        const row = JSON.parse(readFileSync(await jsonReport.path(), 'utf8')).items[0];
        assert(row.fit === 'Unsupported units' && ['heightMm', 'rotationDeg', 'centerX', 'centerY'].every((field) => row[field] === ''),
          'JSON must omit unverified measurements for the blocked drawing');
        const [csvReport] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="bfs-report-csv"]').click()]);
        const csv = readFileSync(await csvReport.path(), 'utf8');
        assert(csv.includes(',fit,heightMm,rotationDeg,centerX,centerY,layer,pen') && csv.includes(`,Unsupported units,,,,,${LAYER},${PEN}`),
          'CSV must leave the height, rotation, and centre blank for the blocked drawing');
        await capture('unsupported-source-units');
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        await page.waitForSelector(studio, { state: 'detached', timeout: 3000 });
        return 'micrometres shown as unsupported, no engraving preview or placement, add files remains available';
      });

      await recordStep('Engrave Name', 'Add Files > Save ZIP', 'Open elliptical marks in or out of a block remain saveable', async () => {
        await openStudio();
        const fixture = (name, inBlock, endAngle, radius, startAngle) => ({
          name, mimeType: 'application/dxf', buffer: Buffer.from(plateWithEllipse({ inBlock, endAngle, radius, startAngle })),
        });
        await page.locator('[data-testid="bfs-file-input"]').setInputFiles([
          fixture('FLAT-ARC.dxf', false, Math.PI), fixture('BLOCK-ARC.dxf', true, Math.PI), fixture('FULL-ELLIPSE.dxf', true, 2 * Math.PI),
          fixture('TINY-FULL-ELLIPSE.dxf', true, 2 * Math.PI, 0.005),
          fixture('MICRO-BLOCK-ARC.dxf', true, 2e-10, 25, 6.283185306579586),
        ]);
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-row"]').length === 6);
        await waitIdle();
        for (const name of ['FLAT-ARC.dxf', 'BLOCK-ARC.dxf', 'MICRO-BLOCK-ARC.dxf']) {
          const fit = await page.locator(`[data-file="${name}"] [data-testid="eng-fit"]`).getAttribute('data-fit');
          assert(fit === 'ok', `${name} must fit, got ${fit}`);
        }
        for (const name of ['FULL-ELLIPSE.dxf', 'TINY-FULL-ELLIPSE.dxf']) {
          const fit = await page.locator(`[data-file="${name}"] [data-testid="eng-fit"]`).getAttribute('data-fit');
          assert(fit === 'layer-conflict', `${name} must block regardless of radius`);
        }
        await page.locator('[data-file="BLOCK-ARC.dxf"]').click({ position: { x: 50, y: 8 } });
        assert(await page.locator('[data-testid="eng-preview-after"] [data-testid="eng-preview-text"]').isVisible(), 'the block arc row must show the new engraving');
        await capture('ellipse-block-mark');
        const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="bfs-save"]').click()]);
        const zip = readStoredZip(readFileSync(await download.path()));
        assert(!zip['FULL-ELLIPSE_engraved.dxf'] && !zip['TINY-FULL-ELLIPSE_engraved.dxf'], 'both closed ellipses must stay out of Save');
        for (const [name, section, sweep] of [
          ['FLAT-ARC', 'ENTITIES', Math.PI], ['BLOCK-ARC', 'BLOCKS', Math.PI], ['MICRO-BLOCK-ARC', 'BLOCKS', 8e-10],
        ]) {
          const output = zip[`${name}_engraved.dxf`].toString('utf8');
          const arc = dxfRecords(output, section).find(({ type }) => type === 'ELLIPSE');
          assert(arc && Math.abs(Number(arc.g[42]) - Number(arc.g[41]) - sweep) < Math.min(sweep / 10, 1e-6),
            `${name} must keep the original open ellipse arc and its sweep`);
          assert(dxfEntities(output).some(({ type, g }) => type === 'TEXT' && g[8] === LAYER && Number(g[62]) === PEN), `${name} must contain new text on the selected layer and pen`);
        }
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-discard"]').isVisible()) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await page.waitForSelector(studio, { state: 'detached', timeout: 3000 });
        return 'all three open arcs kept their sweep and new engraving; both closed ellipses stayed out of the ZIP';
      });

      await recordStep('Engrave Name', 'Blank drawing & open-line drawing > Engrave Name', 'Blank opens empty drop zone; open line reports no-contour', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudio();
        await waitRaf(page);
        assert((await rowCount()) === 0, `blank drawing should open empty drop zone, got ${await rowCount()} rows`);
        assert(await page.locator('[data-testid="bfs-add-files"]').isEnabled(), 'Add Files stays available on blank drawing');
        await page.keyboard.press('Escape');
        await page.waitForSelector(studio, { state: 'detached', timeout: 3000 });
        // Non-empty drawing with only an open line (away from viewport center) loads as row 1 and reports no-contour.
        await submitCli(page, 'LINE');
        await submitCli(page, '-200,-200');
        await submitCli(page, '-150,-200');
        await submitCli(page, '');
        await page.keyboard.press('Escape');
        await openStudio();
        await waitIdle();
        const fit = await page.locator('[data-testid="eng-fit"]').first().getAttribute('data-fit');
        assert(fit === 'no-contour', `open-line drawing should report no-contour, got ${fit}`);
        const warn = await page.locator('[data-testid="bfs-warnings"]').innerText();
        assert(/No closed outer contour/i.test(warn) && /JOIN|PEDIT|Move/i.test(warn), `warning must explain the fix: ${warn}`);
        assert(await page.locator('[data-testid="bfs-apply-drawing"]').isDisabled(), 'Apply must be disabled without a contour');
        assert(await page.locator('[data-testid="eng-place-canvas"]').isEnabled(), 'Place on Canvas stays available as the escape hatch');
        assert(await page.locator('[data-testid="bfs-add-files"]').isEnabled(), 'Add Files stays available');
        return 'blank opens empty drop zone; open-line row reports no-contour with JOIN/PEDIT/Move guidance, Apply disabled, Place on Canvas + Add Files enabled';
      });

      // ── Batch of 100+ files ──
      const downloadsBeforeBatch = downloads.length;
      const files = [];
      files.push({ name: 'PART-001_S235_rev-B.dxf', mimeType: 'application/dxf', buffer: Buffer.from(plateDxf(120, 40, [{ x: 60, y: 20, r: 10 }, { x: 10, y: 10, r: 3 }])) });
      files.push({ name: 'PART-002_ALU.dxf', mimeType: 'application/dxf', buffer: Buffer.from(plateDxf(12, 5)) }); // too small → "Too big"
      for (let i = 3; i <= 102; i++) {
        const n = String(i).padStart(3, '0');
        files.push({ name: `PART-${n}_S235.dxf`, mimeType: 'application/dxf', buffer: Buffer.from(plateDxf(80 + (i % 7) * 10, 40 + (i % 3) * 10, [{ x: 20, y: 20, r: 6 }])) });
      }
      // A frame just inside the outline (cut-out or reference frame?) and a marking dot on the engraving layer.
      files.push({ name: 'A-FRAME_REF.dxf', mimeType: 'application/dxf', buffer: Buffer.from(plateDxf(120, 60, [{ x: 20, y: 30, r: 4 }], { inset: 2, layer: 'TITLEBLOCK' })) });
      files.push({ name: 'A-MARKDOT.dxf', mimeType: 'application/dxf', buffer: Buffer.from(plateDxf(120, 40, [{ x: 100, y: 30, r: 1.5, layer: LAYER }])) });

      await recordStep('Engrave Name', 'Studio > + Add Files (104 DXF)', 'Batch list, fit/status columns', async () => {
        await page.locator('[data-testid="bfs-file-input"]').setInputFiles(files);
        await page.waitForFunction((n) => document.querySelectorAll('[data-testid="bfs-row"]').length === n, files.length + 1, { timeout: 10000 });
        await waitIdle();
        const summary = await page.locator('[data-testid="bfs-summary"]').innerText();
        assert(summary.startsWith(`${files.length + 1} files ·`), summary);
        const tooBig = page.locator(`[data-testid="bfs-row"][data-file="PART-002_ALU.dxf"] [data-testid="eng-fit"]`);
        assert((await tooBig.getAttribute('data-fit')) === 'no-fit', 'tiny part must be flagged Too big');
        return `${files.length} files processed: ${summary}`;
      });

      await recordStep('Engrave Name', 'List: search, filter, sort', 'Advanced list', async () => {
        await page.locator('[data-testid="bfs-search"]').fill('PART-05');
        await waitRaf(page);
        assert((await rowCount()) === 10, `search PART-05 should give 10 rows, got ${await rowCount()}`);
        await page.locator('[data-testid="bfs-search"]').fill('');
        await page.locator('[data-testid="bfs-filter-warnings"]').click();
        const toCheck = await page.locator(`${studio} [data-testid="bfs-row"]`).evaluateAll((rs) => rs.map((r) => r.getAttribute('data-file')));
        assert(toCheck.includes('PART-002_ALU.dxf'), `To check must list the tiny part: ${toCheck.join(',')}`);
        await page.locator('[data-testid="bfs-filter-all"]').click();
        await page.locator('[data-testid="bfs-sort-file"]').click();
        await page.locator('[data-testid="bfs-sort-file"]').click();
        const first = await page.locator(`${studio} [data-testid="bfs-row"]`).first().getAttribute('data-file');
        assert(first === 'PART-102_S235.dxf', `desc sort should start with PART-102, got ${first}`);
        await page.locator('[data-testid="bfs-sort-#"]').click();
        return 'search narrowed to 10, "To check" shows the too-small part, natural sort desc works';
      });

      await recordStep('Engrave Name', 'List: ↑/↓ browse + before/after', 'Browse file by file', async () => {
        await page.locator(`${studio} [data-testid="bfs-row"]`).nth(1).click({ position: { x: 40, y: 8 } });
        const n1 = await page.locator('[data-testid="bfs-preview-name"]').innerText();
        assert(/PART-001_S235_rev-B/.test(n1), n1);
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('ArrowDown');
        await waitRaf(page);
        const n2 = await page.locator('[data-testid="bfs-preview-name"]').innerText();
        assert(/PART-002_ALU/.test(n2), `ArrowDown should move to PART-002, got ${n2}`);
        await page.locator('[data-testid="bfs-next"]').click();
        const n3 = await page.locator('[data-testid="bfs-preview-name"]').innerText();
        assert(/PART-003/.test(n3), n3);
        assert((await page.locator('[data-testid="eng-preview-after"] [data-testid="eng-preview-text"]').count()) === 1, 'after shows text');
        await page.locator('[data-testid="bfs-prev"]').click();
        await page.locator('[data-testid="bfs-prev"]').click();
        return 'click, ArrowDown and Next/Prev move the before/after preview row by row';
      });

      await recordStep('Engrave Name', 'List: edit engrave text + free-text sub line', 'Per-file text', async () => {
        const row = page.locator(`[data-testid="bfs-row"][data-file="PART-001_S235_rev-B.dxf"]`);
        const textInput = row.locator('[data-testid="bfs-edit-text"]');
        const auto = await textInput.inputValue();
        // The built-in single-line fonts are capitals-only, so the list shows what the machine engraves.
        assert(auto === 'PART-001_S235_REV-B', `template {base} should give the file name in capitals, got ${auto}`);
        await textInput.fill('ORDER 4711');
        await row.locator('[data-testid="bfs-edit-sub"]').fill('S235 4MM');
        await waitIdle();
        await page.waitForTimeout(150);
        const fitEdited = await row.locator('[data-testid="eng-fit"]').getAttribute('data-fit');
        assert(fitEdited === 'ok' || fitEdited === 'scaled', `edited text must still fit (ok/scaled), got ${fitEdited}`);
        assert((await row.locator('[data-testid="bfs-reset-text"]').count()) === 1, 'reset button for the edited text');
        await row.locator('[data-testid="bfs-note-input"]').fill('rush order');
        await capture('batch-review');
        return `text overridden to "ORDER 4711" + sub line "S235 4MM" + note; fit=${fitEdited}`;
      });

      await recordStep('Engrave Name', 'After preview: drag text / Rotate 90° / exact X / Auto place', 'Manual move per file', async () => {
        await page.locator(`[data-testid="bfs-row"][data-file="PART-003_S235.dxf"]`).click({ position: { x: 40, y: 8 } });
        await waitIdle();
        const svg = page.locator('[data-testid="eng-preview-after"]');
        // world → screen inside the preview SVG (y is flipped in the SVG)
        const toScreen = (wx, wy) =>
          svg.evaluate((el, [x, y]) => {
            const m = el.getScreenCTM();
            const p = new DOMPoint(x, -y).matrixTransform(m);
            return { x: p.x, y: p.y };
          }, [wx, wy]);
        const from = await toScreen(55, 25);
        const to = await toScreen(60, 35);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 5 });
        await page.mouse.up();
        await waitIdle();
        await page.waitForTimeout(150);
        const row = page.locator(`[data-testid="bfs-row"][data-file="PART-003_S235.dxf"]`);
        const fit = await row.locator('[data-testid="eng-fit"]').getAttribute('data-fit');
        assert(fit === 'manual' || fit === 'no-fit', `drag must set a manual position, got ${fit}`);
        await page.locator('[data-testid="eng-rotate"]').click();
        await waitIdle();
        await page.locator('[data-testid="eng-auto"]').click();
        await waitIdle();
        await page.waitForTimeout(150);
        assert((await row.locator('[data-testid="eng-fit"]').getAttribute('data-fit')) === 'ok', 'Auto place restores the automatic fit');
        // Exact spot by typed coordinates (any batch file, e.g. measured from a corner).
        const xIn = page.locator('[data-testid="eng-x"]');
        await xIn.fill('40');
        await xIn.press('Enter');
        await waitIdle();
        await page.waitForTimeout(150);
        const typedFit = await row.locator('[data-testid="eng-fit"]').getAttribute('data-fit');
        assert(typedFit === 'manual' || typedFit === 'no-fit', `typed X must set a manual position, got ${typedFit}`);
        assert(Math.abs(Number(await xIn.inputValue()) - 40) < 1e-6, 'typed X is kept as the text centre');
        await page.locator('[data-testid="eng-auto"]').click();
        await waitIdle();
        await page.waitForTimeout(150);
        assert((await row.locator('[data-testid="eng-fit"]').getAttribute('data-fit')) === 'ok', 'Auto place restores the automatic fit after typing');
        return `dragged (${fit}), rotated, typed X=40 (${typedFit}), Auto place restored the automatic spot`;
      });

      await recordStep('Engrave Name', 'Details: "Only a frame" + "marks, not cuts" (+ Undo)', 'One-click remedies for blocked rows', async () => {
        const frameRow = page.locator(`[data-testid="bfs-row"][data-file="A-FRAME_REF.dxf"]`);
        await frameRow.click({ position: { x: 40, y: 8 } });
        await waitIdle();
        assert((await frameRow.locator('[data-testid="eng-fit"]').getAttribute('data-fit')) === 'no-fit', 'text only inside the frame → blocked first');
        assert((await frameRow.locator('[data-testid="bfs-blocked"]').count()) === 1, 'frame row is marked as left out of Save');
        await page.locator('[data-testid="eng-frame-ok"]').click();
        await waitIdle();
        await page.waitForTimeout(150);
        const frameFit = await frameRow.locator('[data-testid="eng-fit"]').getAttribute('data-fit');
        assert(frameFit === 'ok' || frameFit === 'scaled', `"Only a frame" must make the row fit, got ${frameFit}`);
        assert((await frameRow.locator('[data-testid="bfs-blocked"]').count()) === 0, 'confirmed frame row is saved again');
        await page.locator('[data-testid="eng-frame-undo"]').click();
        await waitIdle();
        await page.waitForTimeout(150);
        assert((await frameRow.locator('[data-testid="eng-fit"]').getAttribute('data-fit')) === 'no-fit', 'Undo confirmation blocks the row again');
        const frameLayers = page.getByTestId('eng-frame-layers');
        await frameLayers.fill('TITLEBLOCK');
        await frameLayers.press('Enter');
        await frameRow.locator('[data-fit="ok"], [data-fit="scaled"]').waitFor();
        await frameLayers.fill('');
        await frameLayers.press('Enter');
        await frameRow.getByTestId('bfs-blocked').waitFor();
        await page.locator('[data-testid="eng-frame-ok"]').click();
        await waitIdle();

        const markRow = page.locator(`[data-testid="bfs-row"][data-file="A-MARKDOT.dxf"]`);
        await markRow.click({ position: { x: 40, y: 8 } });
        await waitIdle();
        assert((await markRow.locator('[data-testid="eng-fit"]').getAttribute('data-fit')) === 'layer-conflict', 'a dot on the engraving layer is a layer clash');
        assert((await page.locator('[data-testid="eng-preview-before"] [data-testid="eng-preview-conflict"]').count()) === 1, 'the clashing dot is framed in Before');
        const clashText = await page.locator('[data-testid="eng-marks"]').innerText();
        await page.locator('[data-testid="eng-marks-ok"]').click();
        await waitIdle();
        await page.waitForTimeout(150);
        const markFit = await markRow.locator('[data-testid="eng-fit"]').getAttribute('data-fit');
        assert(markFit === 'ok' || markFit === 'scaled', `"marks, not cuts" must make the row fit, got ${markFit}`);
        await page.locator('[data-testid="eng-marks-undo"]').click();
        await waitIdle();
        await page.waitForTimeout(150);
        assert((await markRow.locator('[data-testid="eng-fit"]').getAttribute('data-fit')) === 'layer-conflict', 'Undo confirmation restores the block');
        await page.locator('[data-testid="eng-marks-ok"]').click();
        await waitIdle();
        return `frame row blocked → "Only a frame" fits (${frameFit}), Undo blocks again; dot row clash ("${clashText.slice(0, 60)}…") → confirmed fits (${markFit}), Undo restores`;
      });

      await recordStep('Engrave Name', 'Rules & Output: template {part:_:1} + token chip', 'Template re-processes all files', async () => {
        await page.locator('[data-testid="eng-template"]').fill('{part:_:1}');
        await page.locator('[data-testid="eng-template"]').press('Enter');
        await waitRaf(page);
        await waitIdle();
        const v = await page.locator(`[data-testid="bfs-row"][data-file="PART-050_S235.dxf"] [data-testid="bfs-edit-text"]`).inputValue();
        assert(v === 'PART-050', `template {part:_:1} should give PART-050, got ${v}`);
        const v1 = await page.locator(`[data-testid="bfs-row"][data-file="PART-001_S235_rev-B.dxf"] [data-testid="bfs-edit-text"]`).inputValue();
        assert(v1 === 'ORDER 4711', 'per-file free text survives a template change');
        return 'all rows re-processed; per-file override kept';
      });

      await recordStep('Engrave Name', 'Drawing row > Place on Canvas > click (batch kept)', 'Confirmed canvas placement returns to the studio with the row updated', async () => {
        await page.locator(`${studio} [data-testid="bfs-row"]`).first().click({ position: { x: 40, y: 8 } });
        await page.locator('[data-testid="eng-place-canvas"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ENGRAVEPLACE', null, { timeout: 3000 });
        const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.move(vp.x + vp.width / 2 - 20, vp.y + vp.height / 2);
        await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2, { steps: 4 });
        await page.mouse.click(vp.x + vp.width / 2, vp.y + vp.height / 2);
        await page.waitForSelector(studio, { state: 'visible', timeout: 4000 });
        placed = (await engraveEnts()).length;
        assert(placed >= 1, 'the confirmed click must add the engraving');
        assert((await rowCount()) === files.length + 1, 'batch rows survive the placement');
        await page.locator(`${studio} [data-testid="bfs-row"]`).first().click({ position: { x: 40, y: 8 } });
        await page.waitForSelector('[data-testid="eng-already"]', { timeout: 4000 });
        const note = await page.locator('[data-testid="eng-already"]').innerText();
        assert(/already has/.test(note), `drawing row must show the placed engraving: ${note}`);
        const fitAfter = await page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="eng-fit"]').getAttribute('data-fit');
        assert(fitAfter === 'manual', `drawing row must keep the clicked spot (manual), got ${fitAfter}`);
        return `placed on the canvas, studio came back with ${files.length + 1} rows; drawing row now shows the existing engraving`;
      });

      await recordStep('Engrave Name', 'Footer > Save (ZIP)', 'Skipped files named before & after Save; DXF verified', async () => {
        assert(downloads.length === downloadsBeforeBatch, 'Adding, editing and reviewing files must not download outputs');
        // B1: before Save, ticked rows that will be skipped (PART-002_ALU.dxf — Doesn't fit) must be named with a Show first jump button.
        const skippedBefore = page.locator('[data-testid="bfs-skipped-preview"]');
        await skippedBefore.waitFor({ state: 'visible', timeout: 4000 });
        const skippedBeforeText = await skippedBefore.innerText();
        assert(/PART-002_ALU\.dxf/.test(skippedBeforeText) && /text does not fit/i.test(skippedBeforeText), `pre-save skipped notice missing file/reason: ${skippedBeforeText}`);
        assert(await page.locator('[data-testid="bfs-jump-skipped"]').isVisible(), 'Show first jump button missing on skipped preview');
        const dlPromise = page.waitForEvent('download', { timeout: 30000 });
        await page.locator('[data-testid="bfs-save"]').click();
        const dl = await dlPromise;
        const zipPath = await dl.path();
        const zip = readStoredZip(readFileSync(zipPath));
        const names = Object.keys(zip);
        const dxfNames = names.filter((n) => n.endsWith('.dxf'));
        assert(!dxfNames.includes('PART-002_ALU_engraved.dxf'), 'a part where the text does not fit must not be written');
        assert(dxfNames.length === 103, `expected 103 engraved DXF (104 files − 1 too small; frame + marks rows confirmed), got ${dxfNames.length}`);
        assert(names.includes('engrave-report.csv') && names.includes('engrave-report.json'), 'report missing');
        const csv = zip['engrave-report.csv'].toString('utf8');
        assert(/ORDER 4711/.test(csv) && /S235 4MM/.test(csv) && /rush order/.test(csv), 'report must contain the edited text, sub line and note');
        // Verify every written file: TEXT on the engraving layer + pen, inside the plate, away from the hole; cut lines untouched.
        let checked = 0;
        for (const n of dxfNames) {
          const txt = zip[n].toString('utf8');
          assert(/simplex\.shx/i.test(txt), `${n}: engraving style must use simplex.shx`);
          const ents = dxfEntities(txt);
          const texts = ents.filter((e) => e.type === 'TEXT');
          const layer = dxfRecords(txt, 'TABLES').find(({ type, g }) => type === 'LAYER' && g[2] === LAYER);
          assert(texts.length >= 1 && texts.every((t) => t.g[8] === LAYER && Number(t.g[62]) === PEN), `${n}: TEXT must be on ${LAYER} pen ${PEN}`);
          assert(Number(layer?.g[62]) === PEN, `${n}: layer table must declare the selected ACI colour ${PEN}`);
          assert(texts.every(({ g }) => g[420] === undefined || Number(g[420]) === PEN_RGB), `${n}: true colour must not override the green pen`);
          const src = files.find((f) => n === f.name.replace(/\.dxf$/, '_engraved.dxf'));
          const srcEnts = dxfEntities(src.buffer.toString('utf8'));
          const outputGeometry = machiningGeometry(ents);
          const sourceGeometry = machiningGeometry(srcEnts);
          assert(JSON.stringify(outputGeometry) === JSON.stringify(sourceGeometry), `${n}: expected ${sourceGeometry.join(', ')}; wrote ${outputGeometry.join(', ')}`);
          const originalMarks = srcEnts.filter(({ g }) => g[8] === LAYER && g[40] !== undefined);
          assert(originalMarks.every(({ type, g }) => ents.some((e) => e.type === type && e.g[8] === LAYER && [10, 20, 40].every((c) => Number(e.g[c]) === Number(g[c])))), `${n}: confirmed marks must stay in the output`);
          const xs = srcEnts.filter((e) => e.type === 'LINE').flatMap((e) => [Number(e.g[10]), Number(e.g[11])]);
          const ys = srcEnts.filter((e) => e.type === 'LINE').flatMap((e) => [Number(e.g[20]), Number(e.g[21])]);
          const W = Math.max(...xs);
          const H = Math.max(...ys);
          const holes = srcEnts.filter((e) => e.type === 'CIRCLE').map((e) => ({ x: Number(e.g[10]), y: Number(e.g[20]), r: Number(e.g[40]) }));
          for (const t of texts) {
            const ax = Number(t.g[11] ?? t.g[10]);
            const ay = Number(t.g[21] ?? t.g[20]);
            assert(ax > 2 && ax < W - 2 && ay > 2 && ay < H - 2, `${n}: text anchor (${ax},${ay}) outside the plate ${W}×${H}`);
            for (const h of holes) assert(Math.hypot(ax - h.x, ay - h.y) > h.r + 1, `${n}: text anchor inside hole`);
          }
          checked++;
        }
        const p1 = dxfEntities(zip['PART-001_S235_rev-B_engraved.dxf'].toString('utf8')).filter((e) => e.type === 'TEXT').map((e) => e.g[1]);
        assert(p1.includes('ORDER 4711') && p1.includes('S235 4MM'), `PART-001 text/sub line wrong: ${p1}`);
        const banner = await page.locator('[data-testid="bfs-banner"]').innerText();
        assert(/Not saved:.*PART-002_ALU\.dxf \(text does not fit/.test(banner), `banner must name the file that was not saved: ${banner}`);
        // B2: The open drawing row uses the unified Save checkbox (auto-unticked when batch files were added) — never silently part of the batch ZIP.
        const drawingRow = page.locator(`${studio} [data-testid="bfs-row"]`).first();
        assert((await drawingRow.locator('[data-testid="bfs-include"]').count()) === 1, 'drawing row must use the unified Save checkbox');
        assert(!(await drawingRow.locator('[data-testid="bfs-include"]').isChecked()), 'drawing row Save checkbox must auto-untick when batch files are added');
        const drawingName = await drawingRow.getAttribute('data-file');
        assert(!banner.includes(`${drawingName} (`), `the open drawing must not be listed as a failed save: ${banner}`);
        return `ZIP with ${dxfNames.length} DXF + CSV/JSON; ${checked} files checked (layer ${LAYER}, pen ${PEN}, inside plate, clear of holes); too-small part reported before and after Save`;
      });

      await recordStep('Engrave Name', 'Rules & Output > Exploded lines > Save', 'Machine-readable strokes, true clearance and cut geometry preserved', async () => {
        await page.getByTestId('eng-output').selectOption('polylines');
        await waitIdle();
        const download = page.waitForEvent('download', { timeout: 30000 });
        await page.getByTestId('bfs-save').click();
        const zip = readStoredZip(readFileSync(await (await download).path()));
        const names = Object.keys(zip).filter((name) => name.endsWith('.dxf'));
        assert(names.length === 103, `expected 103 engraved DXFs with strokes, got ${names.length}`);
        let segmentCount = 0;
        for (const name of names) {
          const text = zip[name].toString('utf8');
          const ents = dxfEntities(text);
          const layer = dxfRecords(text, 'TABLES').find(({ type, g }) => type === 'LAYER' && g[2] === LAYER);
          assert(Number(layer?.g[62]) === PEN, `${name}: wrong stroke layer ACI`);
          assert(!ents.some(({ type }) => type === 'TEXT' || type === 'MTEXT'), `${name}: exploded mode must produce geometry`);
          const strokes = ents.filter(({ type, g }) => type === 'LWPOLYLINE' && g[8] === LAYER);
          assert(strokes.length > 0, `${name}: no minted engraving on ${LAYER}`);
          const source = files.find((f) => name === f.name.replace(/\.dxf$/, '_engraved.dxf'));
          const originals = dxfEntities(source.buffer.toString('utf8'));
          assert(JSON.stringify(machiningGeometry(ents)) === JSON.stringify(machiningGeometry(originals)), `${name}: cut geometry changed`);
          const contour = originals.filter(({ type, g }) => type === 'LINE' && g[8] === 'CUT');
          const width = Math.max(...contour.map(({ g }) => Number(g[10])));
          const height = Math.max(...contour.map(({ g }) => Number(g[20])));
          const holes = originals.filter(({ type }) => type === 'CIRCLE').map(({ g }) => ({ x: Number(g[10]), y: Number(g[20]), r: Number(g[40]) }));
          for (const { g, pairs } of strokes) {
            assert(Number(g[62]) === PEN && (g[420] === undefined || Number(g[420]) === PEN_RGB), `${name}: stroke pen/colour mismatch`);
            assert(Number(g[70]) === 0 && g[1001] === 'DESK2D' && g[1000] === 'ENGRAVING_STROKE', `${name}: expected an open, replaceable engraving stroke`);
            const vertices = [];
            for (const [code, value] of pairs) {
              if (code === 10) vertices.push({ x: Number(value) });
              if (code === 20) vertices.at(-1).y = Number(value);
            }
            assert(vertices.length >= 2 && Number(g[90]) === vertices.length, `${name}: wrong vertex count`);
            for (let i = 0; i < vertices.length; i++) {
              const v = vertices[i];
              assert(v.x >= 1.99 && v.x <= width - 1.99 && v.y >= 1.99 && v.y <= height - 1.99, `${name}: stroke violates edge margin`);
              if (i === 0) continue;
              for (const hole of holes) {
                assert(segmentClearance(vertices[i - 1], v, hole) >= hole.r + 1.98, `${name}: stroke violates hole margin`);
              }
              segmentCount++;
            }
          }
        }
        return `${names.length} DXFs with ${segmentCount} single-line segments, validated against the cut boundaries and hole margins`;
      });

      await recordStep('Engrave Name', 'Drawing row > Place on Canvas (batch kept)', 'Studio parks during canvas placement and comes back', async () => {
        await page.locator(`${studio} [data-testid="bfs-row"]`).first().click({ position: { x: 40, y: 8 } });
        await page.locator('[data-testid="eng-place-canvas"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ENGRAVEPLACE', null, { timeout: 3000 });
        assert(!(await page.locator(studio).isVisible()), 'studio must be hidden while placing on the canvas');
        await page.keyboard.press('Escape');
        await page.waitForSelector(studio, { state: 'visible', timeout: 4000 });
        assert((await rowCount()) === files.length + 1, `batch rows must survive the canvas detour, got ${await rowCount()}`);
        const v1 = await page.locator(`[data-testid="bfs-row"][data-file="PART-001_S235_rev-B.dxf"] [data-testid="bfs-edit-text"]`).inputValue();
        assert(v1 === 'ORDER 4711', 'per-file edits survive the canvas detour');
        assert((await engraveEnts()).length === placedCount(), 'Esc during placement adds nothing');
        return `studio hidden during ENGRAVEPLACE, Esc brought it back with ${files.length + 1} rows and the edits intact`;
      });

      await recordStep('Engrave Name', 'Batch row > Apply to Drawing', 'Uploaded batch file appends engraved geometry in one Undo step without discarding batch', async () => {
        const beforeCount = (await getActiveDoc(page)).entities.length;
        await page.locator(`[data-testid="bfs-row"][data-file="PART-003_S235.dxf"]`).click({ position: { x: 40, y: 8 } });
        await waitIdle();
        const applyBtn = page.locator('[data-testid="bfs-apply-drawing"]');
        assert(await applyBtn.isVisible() && await applyBtn.isEnabled(), 'Apply to Drawing must be available on an uploaded batch file');
        await applyBtn.click();
        await page.waitForFunction((n) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length > n, beforeCount, { timeout: 4000 });
        assert(await page.locator(studio).isVisible(), 'Apply to Drawing keeps studio open while other batch files are loaded');
        const afterCount = (await getActiveDoc(page)).entities.length;
        assert(afterCount > beforeCount, `Apply to Drawing on batch file should add entities (${beforeCount} → ${afterCount})`);
        // Close studio, then Undo the batch Apply (leaving the earlier canvas placement intact)
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="batch-file-studio"]'), null, { timeout: 4000 });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.length === beforeCount, 'one Ctrl+Z must undo the batch Apply to Drawing');
        assert((await engraveEnts()).length === placedCount(), 'Batch Save + undone batch Apply must leave only the canvas placement');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await engraveEnts()).length === 0, 'one Undo removes the canvas placement');
        return `batch row appended ${afterCount - beforeCount} entities while keeping batch open; Esc closed studio; Undo restored cleanly`;
      });

      await recordStep('Engrave Name', 'Details > Save anyway for all such files', 'Unreadable objects require confirmation for the current batch', async () => {
        await openStudio();
        const lossyFile = (name) => ({
          name,
          mimeType: 'application/dxf',
          buffer: Buffer.from(plateDxf(180, 90).replace('0\nENDSEC\n0\nEOF', '0\nREGION\n8\nCUT\n0\nENDSEC\n0\nEOF')),
        });
        const fileInput = page.getByTestId('bfs-file-input');
        const row = (name) => page.locator(`${studio} [data-testid="bfs-row"][data-file="${name}"]`);
        const blocked = (name) => row(name).getByTestId('bfs-blocked');
        await fileInput.setInputFiles(['LOSSY-A.dxf', 'LOSSY-B.dxf'].map(lossyFile));
        await blocked('LOSSY-A.dxf').waitFor();
        await blocked('LOSSY-B.dxf').waitFor();
        await row('LOSSY-A.dxf').click({ position: { x: 65, y: 8 } });
        await page.getByTestId('eng-lossy-ok-all').click();
        await blocked('LOSSY-A.dxf').waitFor({ state: 'hidden' });
        await blocked('LOSSY-B.dxf').waitFor({ state: 'hidden' });
        await fileInput.setInputFiles(lossyFile('LOSSY-C.dxf'));
        await blocked('LOSSY-C.dxf').waitFor();
        await page.keyboard.press('Escape');
        await page.getByTestId('bfs-confirm-discard').click();
        return 'Two previously checked files were confirmed together; a later file stayed blocked.';
      });

      await recordStep('Engrave Name', 'Frame layers and row confirmation', 'Reference frames are preserved and engraving is inside the actual part', async () => {
        await openStudio();
        await setProfile();
        const row = (name) => page.locator(`${studio} [data-testid="bfs-row"][data-file="${name}"]`);
        const layers = page.getByTestId('eng-frame-layers');
        const batchFile = (name, text) => ({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
        const part = ['0', 'LWPOLYLINE', '8', 'CUT', '90', '4', '70', '1', '10', '100', '20', '100', '10', '260', '20', '100', '10', '260', '20', '190', '10', '100', '20', '190'];
        const holes = [{ x: 125, y: 145, r: 6 }, { x: 235, y: 145, r: 6 }];
        const sheet = plateDxf(420, 297, holes);
        const named = addDxfEntities(sheet.replaceAll('LINE\n8\nCUT', 'LINE\n8\nFRAME'), part);
        const untagged = addDxfEntities(sheet, part).replaceAll('\n8\nCUT\n', '\n8\n0\n');
        await page.getByTestId('bfs-file-input').setInputFiles([
          batchFile('NAMED-SHEET.dxf', named), batchFile('UNTAGGED-SHEET.dxf', untagged),
          batchFile('KEPT-LINE.dxf', addDxfEntities(plateDxf(180, 90), ['0', 'LINE', '8', LAYER, '10', '40', '20', '10', '11', '140', '21', '10'])),
        ]);
        await row('NAMED-SHEET.dxf').getByTestId('bfs-blocked').waitFor();
        await layers.fill('FRAME');
        await layers.press('Enter');
        await row('NAMED-SHEET.dxf').locator('[data-fit="ok"], [data-fit="scaled"]').waitFor();
        await row('UNTAGGED-SHEET.dxf').click({ position: { x: 70, y: 8 } });
        await page.getByTestId('eng-preview-frame').waitFor();
        assert(await row('UNTAGGED-SHEET.dxf').getByTestId('bfs-blocked').isVisible(), 'Unknown sheet must ask before saving');
        await page.getByTestId('eng-frame-ok').click();
        await row('UNTAGGED-SHEET.dxf').locator('[data-fit="ok"], [data-fit="scaled"]').waitFor();
        for (const name of ['NAMED-SHEET.dxf', 'UNTAGGED-SHEET.dxf']) {
          await row(name).click({ position: { x: 70, y: 8 } });
          const x = Number(await page.getByTestId('eng-x').inputValue());
          const y = Number(await page.getByTestId('eng-y').inputValue());
          assert(x > 100 && x < 260 && y > 100 && y < 190, `${name}: text unexpectedly outside part at ${x},${y}`);
        }
        return 'Dedicated frame layer and per-file decision both select the interior part.';
      });

      await recordStep('Engrave Name', 'Before / After and Replace old engraving', 'A retained line remains equally visible in both previews', async () => {
        await page.locator(`${studio} [data-file="KEPT-LINE.dxf"]`).click({ position: { x: 70, y: 8 } });
        await page.getByTestId('eng-replace').uncheck();
        await waitIdle();
        // A re-analysis can replace the preview between resolving a locator and evaluating its element.
        // Read both attached, visible paths together so this measures the rendered comparison.
        const preview = await page.waitForFunction(() => {
          const paths = ['before', 'after'].map((side) => document.querySelector(`[data-testid="eng-preview-${side}"] [data-testid="eng-preview-geometry"]`));
          if (paths.some((el) => !el?.isConnected || el.getClientRects().length === 0)) return false;
          return paths.map((el) => {
            const s = getComputedStyle(el);
            return { geometry: el.getAttribute('d'), style: [s.opacity, s.strokeWidth, s.vectorEffect].join('/') };
          });
        }, null, { timeout: 5000 });
        const [before, after] = await preview.jsonValue();
        assert(before.geometry.includes('M40.000 10.000L140.000 10.000'), 'The retained engraving-layer line must appear in Before');
        assert(after.geometry === before.geometry, 'The same geometry must appear in After');
        for (const [side, { style }] of [['before', before], ['after', after]]) {
          assert(style === '1/1px/non-scaling-stroke', `${side}: retained geometry has weak or inconsistent rendering (${style})`);
        }
        return 'Before and After render the identical preserved geometry with a full-opacity screen-pixel stroke.';
      });

      await recordStep('Engrave Name', 'Rules & Output > Load preset', 'Restoring a preset drops an unfinished pen edit', async () => {
        const pen = page.getByTestId('eng-pen');
        const name = page.getByTestId('eng-preset-name');
        await name.fill('Shop Green');
        await name.press('Enter');
        await page.getByTestId('eng-preset-save').click();
        await pen.fill('1');
        assert(await pen.evaluate((el) => document.activeElement === el), 'Pen editor must still be focused');
        await page.getByTestId('eng-preset-select').selectOption({ label: 'Shop Green' });
        assert(await pen.inputValue() === String(PEN), 'The loaded preset must immediately replace the focused pen draft');
        await pen.blur();
        await waitIdle();
        assert(await pen.inputValue() === String(PEN), 'Blurring must not commit an older pen draft');
        await page.keyboard.press('Escape');
        await page.getByTestId('bfs-confirm-discard').click();
        return 'The loaded pen value is shown immediately and the old draft cannot overwrite it.';
      });

      await recordStep('Engrave Name', 'Flexible filename rules, batch extra text, placement rules & click-to-place', 'Trim left/right, charge text after/below, bottom-left rule, click-to-place (Side + Slider) and saved DXF verified', async () => {
        await openStudio();
        await setProfile();
        await page.getByTestId('eng-template').fill('{base}');
        await page.getByTestId('eng-template').press('Enter');
        await page.getByTestId('eng-output').selectOption('text');
        const batchFile = (name, text) => ({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
        await page.getByTestId('bfs-file-input').setInputFiles([
          batchFile('1_1234-rev3_dex2.dxf', plateDxf(200, 100, [{ x: 100, y: 50, r: 12 }])),
          batchFile('2_5678-rev1_dex2.dxf', plateDxf(200, 100, [{ x: 100, y: 50, r: 12 }])),
        ]);
        const row1 = page.locator(`${studio} [data-testid="bfs-row"][data-file="1_1234-rev3_dex2.dxf"]`);
        const row2 = page.locator(`${studio} [data-testid="bfs-row"][data-file="2_5678-rev1_dex2.dxf"]`);
        await row1.waitFor();
        await waitIdle();

        // 1) Flexible filename trimming: 1_1234-rev3_dex2.dxf -> 1234-REV3
        await page.getByTestId('eng-rule-add-trim-left').click();
        await page.getByTestId('eng-rule-add-trim-right').click();
        await waitRaf(page);
        await waitIdle();
        const t1 = await row1.getByTestId('bfs-edit-text').inputValue();
        const t2 = await row2.getByTestId('bfs-edit-text').inputValue();
        assert(t1 === '1234-REV3', `Expected 1234-REV3, got ${t1}`);
        assert(t2 === '5678-REV1', `Expected 5678-REV1, got ${t2}`);

        // Clearing a numeric rule count and pausing longer than the 250 ms debounce must not snap back.
        const countInput = page.getByTestId('eng-rule-count').first();
        await countInput.click();
        await countInput.press('Backspace');
        await page.waitForTimeout(350);
        assert((await countInput.inputValue()) === '', `Cleared rule count snapped back after debounce pause: "${await countInput.inputValue()}"`);
        await countInput.type('2');
        await countInput.press('Enter');
        await waitRaf(page);
        await waitIdle();
        assert((await countInput.inputValue()) === '2', 'Rule count must accept 2 after clearing and pausing');
        await countInput.fill('1');
        await countInput.press('Enter');
        await waitRaf(page);
        await waitIdle();
        assert((await row1.getByTestId('bfs-edit-text').inputValue()) === '1234-REV3', 'Restoring count to 1 must restore 1234-REV3');

        // 2) Batch-wide extra text: after (same line) and below (2nd line)
        const extraInput = page.getByTestId('eng-extra-text');
        await extraInput.fill(' charge 41235');
        await extraInput.press('Enter');
        await waitRaf(page);
        await waitIdle();
        const t1After = await row1.getByTestId('bfs-edit-text').inputValue();
        const t2After = await row2.getByTestId('bfs-edit-text').inputValue();
        assert(t1After === '1234-REV3 CHARGE 41235', `Extra after failed: ${t1After}`);
        assert(t2After === '5678-REV1 CHARGE 41235', `Extra after row2 failed: ${t2After}`);

        await page.getByTestId('eng-extra-pos').selectOption('below');
        await waitRaf(page);
        await waitIdle();
        assert((await row1.getByTestId('bfs-edit-text').inputValue()) === '1234-REV3', 'Main line should restore when extra text moves below');
        assert((await row1.getByTestId('bfs-edit-sub').inputValue()) === 'CHARGE 41235', `Extra below failed: ${await row1.getByTestId('bfs-edit-sub').inputValue()}`);
        assert((await row2.getByTestId('bfs-edit-sub').inputValue()) === 'CHARGE 41235', 'Extra below must apply to all files');

        // 3) Placement rule: Bottom-Left via 3x3 position grid
        await page.getByTestId('eng-place-bottom-left').click();
        await waitRaf(page);
        await waitIdle();
        await row1.click({ position: { x: 40, y: 8 } });
        await waitRaf(page);
        await waitIdle();
        const blX = Number(await page.getByTestId('eng-x').inputValue());
        const blY = Number(await page.getByTestId('eng-y').inputValue());
        assert(blX < 75 && blY < 25, `Bottom-Left rule should place near bottom-left, got (${blX}, ${blY})`);
        await capture('flexible-bottom-left');

        // 4) Click-to-place (single click, zero drag) on After preview for row 1
        const toScreen = (sel, wx, wy) =>
          page.getByTestId(sel).evaluate((el, [x, y]) => {
            const m = el.getScreenCTM();
            const p = new DOMPoint(x, -y).matrixTransform(m);
            return { x: p.x, y: p.y };
          }, [wx, wy]);
        const target1 = await toScreen('eng-preview-after', 155, 80);
        await page.mouse.click(target1.x, target1.y);
        await waitRaf(page);
        await waitIdle();
        assert((await row1.getByTestId('eng-fit').getAttribute('data-fit')) === 'manual', 'Single click on preview must place manually');
        const clickX1 = Number(await page.getByTestId('eng-x').inputValue());
        const clickY1 = Number(await page.getByTestId('eng-y').inputValue());
        assert(Math.abs(clickX1 - 155) < 3 && Math.abs(clickY1 - 80) < 3, `Click-to-place landed at (${clickX1}, ${clickY1}) instead of ~(155, 80)`);

        // Per-file height override on row 1 (while row 2 keeps global height)
        const hIn = page.getByTestId('eng-item-height');
        await hIn.fill('7');
        await hIn.press('Enter');
        await waitRaf(page);
        await waitIdle();
        assert(Math.abs(Number(await hIn.inputValue()) - 7) < 0.1, 'Per-file height must update to 7 mm');
        assert((await page.getByTestId('eng-item-height-reset').count()) === 1, 'Per-file height reset button must appear');

        // 5) Full-browser Before/After & Slider mode with synchronized zoom, Shift+drag pan, slider handle, and zoomed click-to-place
        await row2.click({ position: { x: 40, y: 8 } });
        await waitRaf(page);
        await waitIdle();
        await page.getByTestId('bfs-view-slider').click();
        await waitRaf(page);
        await page.getByTestId('bfs-preview-expand').click();
        await waitRaf(page);
        await waitRaf(page);
        const fullMetrics = await page.evaluate(() => {
          const modal = document.querySelector('[data-testid="batch-file-studio"]');
          const stack = document.querySelector('.bfs-slider-stack');
          if (!modal || !stack) return null;
          const mr = modal.getBoundingClientRect();
          const sr = stack.getBoundingClientRect();
          return {
            expanded: modal.getAttribute('data-preview-expanded'),
            modalW: Math.round(mr.width),
            modalH: Math.round(mr.height),
            canvasW: Math.round(sr.width),
            canvasH: Math.round(sr.height),
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        });
        assert(
          fullMetrics &&
            fullMetrics.expanded === 'true' &&
            fullMetrics.modalW >= fullMetrics.vw * 0.96 &&
            fullMetrics.modalH >= fullMetrics.vh * 0.94 &&
            fullMetrics.canvasW >= fullMetrics.modalW * 0.90 &&
            fullMetrics.canvasH >= fullMetrics.vh * 0.65,
          `Engrave Full-Browser preview did not fill viewport: ${JSON.stringify(fullMetrics)}`,
        );

        // Synchronized zoom updates Before and After SVG viewBoxes identically
        const vbBeforeZoom = await page.evaluate(() => ({
          b: document.querySelector('[data-testid="eng-preview-before"]')?.getAttribute('viewBox') || '',
          a: document.querySelector('[data-testid="eng-preview-after"]')?.getAttribute('viewBox') || '',
        }));
        assert(vbBeforeZoom.b && vbBeforeZoom.b === vbBeforeZoom.a, `Before/After viewBox mismatch at 100%: ${JSON.stringify(vbBeforeZoom)}`);
        await page.getByTestId('bfs-zoom-in').click();
        await page.getByTestId('bfs-zoom-in').click();
        await waitRaf(page);
        const zoomPct = Number.parseInt((await page.getByTestId('bfs-zoom-reset').innerText()).trim(), 10);
        assert(zoomPct >= 180, `Expected synchronized zoom >= 180%, got ${zoomPct}%`);
        const vbAfterZoom = await page.evaluate(() => ({
          b: document.querySelector('[data-testid="eng-preview-before"]')?.getAttribute('viewBox') || '',
          a: document.querySelector('[data-testid="eng-preview-after"]')?.getAttribute('viewBox') || '',
        }));
        assert(vbAfterZoom.b !== vbBeforeZoom.b && vbAfterZoom.b === vbAfterZoom.a, `Synchronized SVG viewBox zoom failed: ${JSON.stringify(vbAfterZoom)}`);

        // Shift+drag pans both Before and After SVGs identically without moving engraving
        const stackBox = await page.locator('.bfs-slider-stack').boundingBox();
        assert(stackBox, 'Slider stack missing in fullscreen');
        const prePanX = Number(await page.getByTestId('eng-x').inputValue());
        await page.keyboard.down('Shift');
        await page.mouse.move(stackBox.x + stackBox.width * 0.35, stackBox.y + stackBox.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(stackBox.x + stackBox.width * 0.52, stackBox.y + stackBox.height * 0.6, { steps: 6 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await waitRaf(page);
        const vbAfterPan = await page.evaluate(() => ({
          b: document.querySelector('[data-testid="eng-preview-before"]')?.getAttribute('viewBox') || '',
          a: document.querySelector('[data-testid="eng-preview-after"]')?.getAttribute('viewBox') || '',
        }));
        assert(vbAfterPan.b !== vbAfterZoom.b && vbAfterPan.b === vbAfterPan.a, `Shift+drag pan failed: ${JSON.stringify(vbAfterPan)}`);
        assert(Math.abs(Number(await page.getByTestId('eng-x').inputValue()) - prePanX) < 0.1, 'Shift+drag pan must not move engraving');

        // Dragging interactive slider handle moves split without moving engraving
        const handleBox = await page.getByTestId('bfs-slider-handle').boundingBox();
        assert(handleBox, 'Interactive slider divider handle missing');
        await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(stackBox.x + stackBox.width * 0.68, handleBox.y + handleBox.height / 2, { steps: 5 });
        await page.mouse.up();
        await waitRaf(page);
        assert(Number(await page.getByTestId('bfs-slider').inputValue()) >= 60, 'Dragging slider handle did not move split');
        assert(Math.abs(Number(await page.getByTestId('eng-x').inputValue()) - prePanX) < 0.1, 'Slider handle drag must not move engraving');

        // Reset zoom and click-to-place in Full-Browser Slider mode (left/Before half)
        await page.getByTestId('bfs-zoom-reset').click();
        await waitRaf(page);
        const target2 = await toScreen('eng-preview-before', 45, 78);
        await page.mouse.click(target2.x, target2.y);
        await waitRaf(page);
        await waitIdle();
        assert((await row2.getByTestId('eng-fit').getAttribute('data-fit')) === 'manual', 'Click on left side of Slider preview must place manually');
        const clickX2 = Number(await page.getByTestId('eng-x').inputValue());
        const clickY2 = Number(await page.getByTestId('eng-y').inputValue());
        assert(Math.abs(clickX2 - 45) < 3 && Math.abs(clickY2 - 78) < 3, `Slider click landed at (${clickX2}, ${clickY2}) instead of ~(45, 78)`);

        // Esc exits Full-Browser preview FIRST without closing the studio
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await waitRaf(page);
        assert(await page.locator(studio).isVisible(), 'Esc in Full-Browser mode must not close the studio');
        assert((await page.locator(studio).getAttribute('data-preview-expanded')) === 'false', 'Esc must exit Full-Browser mode');

        // 6) Save ZIP and verify actual written DXF text, sub line, height, and clicked positions
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.getByTestId('bfs-save').click()]);
        const zip = readStoredZip(readFileSync(await dl.path()));
        const dxf1 = zip['1_1234-rev3_dex2_engraved.dxf']?.toString('utf8') ?? '';
        const dxf2 = zip['2_5678-rev1_dex2_engraved.dxf']?.toString('utf8') ?? '';
        const texts1 = dxfEntities(dxf1).filter((e) => e.type === 'TEXT');
        const texts2 = dxfEntities(dxf2).filter((e) => e.type === 'TEXT');
        assert(texts1.some((t) => t.g[1] === '1234-REV3' && Math.abs(Number(t.g[40]) - 7) < 0.05), 'Saved DXF 1 must have trimmed text at 7 mm height');
        assert(texts1.some((t) => t.g[1] === 'CHARGE 41235'), 'Saved DXF 1 must have batch extra text below');
        assert(texts1.every((t) => Number(t.g[11] ?? t.g[10]) > 120 && Number(t.g[21] ?? t.g[20]) > 60), 'Saved DXF 1 must be at clicked top-right spot');
        assert(texts2.some((t) => t.g[1] === '5678-REV1') && texts2.some((t) => t.g[1] === 'CHARGE 41235'), 'Saved DXF 2 must have trimmed text + extra text below');
        assert(texts2.every((t) => Number(t.g[11] ?? t.g[10]) < 80 && Number(t.g[21] ?? t.g[20]) > 60), 'Saved DXF 2 must be at clicked top-left spot');

        // Clean up rules so later runs start clean and close studio
        await page.getByTestId('eng-rule-clear').click();
        await page.getByTestId('eng-extra-text').fill('');
        await page.getByTestId('eng-extra-text').press('Enter');
        await page.getByTestId('eng-placement').selectOption('auto');
        await page.getByTestId('bfs-view-side').click();
        await waitIdle();
        await page.keyboard.press('Escape');
        if (await page.getByTestId('bfs-confirm-discard').isVisible().catch(() => false)) {
          await page.getByTestId('bfs-confirm-discard').click();
        }
        await page.waitForSelector(studio, { state: 'detached', timeout: 3000 });
        return 'Trim left/right (1234-REV3), extra text after+below (CHARGE 41235), Bottom-Left rule, click-to-place (Side+Slider), per-file height (7mm), and saved DXFs verified';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
