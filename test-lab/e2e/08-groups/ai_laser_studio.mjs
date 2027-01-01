// Suite 08 · 8.G[ai_laser_studio] — Illustrator -> Laser Studio (AILASER) L3 browser workflow on 100% synthetic .ai files.
// Verifies Core UI discoverability (Tools -> Illustrator -> Laser), verb-first (blank drawing + zero dead-end),
// multi-file complex .ai batch upload, live before/after SVG previews, problem scoreboard (Open, Crossings,
// Floating Islands -> 0), stencil bridge markers, per-layer role override, 1-click DXF R12 & SVG 1:1 mm ZIP export
// verified on disk, noun-first Apply to Drawing with visible canvas pixels & 1-step Undo, and Escape close.
import fs from 'node:fs';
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
    if (method !== 0) throw new Error(`ZIP: unexpected compression method ${method} for ${name}`);
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    files.set(name, buf.slice(start, start + size));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function buildSyntheticComplexAi(label = 'Art', { diffExtras = false, smoothOnly = false, smoothOpen = false } = {}) {
  const MM_TO_PT = 72 / 25.4;
  const pt = (mm) => (mm * MM_TO_PT).toFixed(4);
  // Optional extra synthetic geometry for the "Show changes" diff view: an exact duplicate of the plaque (double cut),
  // a 0.2 mm micro-gap square, a 4-Bezier circle (smoothed to arcs) and an open stroke far outside every CUT contour
  // (routed to SCORE, outside the "Fit cut" frame).
  const k = 0.5523 * 8;
  const extras = diffExtras
    ? [
        `${pt(10)} ${pt(10)} ${pt(90)} ${pt(70)} re S`,
        `${pt(120)} ${pt(60)} m ${pt(140)} ${pt(60)} l ${pt(140)} ${pt(75)} l ${pt(120)} ${pt(75)} l ${pt(120)} ${pt(60.2)} l S`,
        `${pt(160)} ${pt(120)} m ${pt(176)} ${pt(120)} l S`,
        `${pt(138)} ${pt(30)} m ${pt(138)} ${pt(30 + k)} ${pt(130 + k)} ${pt(38)} ${pt(130)} ${pt(38)} c ${pt(130 - k)} ${pt(38)} ${pt(122)} ${pt(30 + k)} ${pt(122)} ${pt(30)} c ${pt(122)} ${pt(30 - k)} ${pt(130 - k)} ${pt(22)} ${pt(130)} ${pt(22)} c ${pt(130 + k)} ${pt(22)} ${pt(138)} ${pt(30 - k)} ${pt(138)} ${pt(30)} c h S`,
      ]
    : [];
  // Council R5: a file whose ONLY change is curve smoothing (one clean 4-Bezier circle).
  const smoothStream = [
    '/OC /MC0 BDC',
    '0 0 0 RG 0.567 w',
    // Closed, irregular Bezier blob (not a circle): its curves are refitted as tangent arcs = "smoothed".
    `${pt(20)} ${pt(20)} m ${pt(40)} ${pt(8)} ${pt(62)} ${pt(28)} ${pt(60)} ${pt(45)} c ${pt(58)} ${pt(62)} ${pt(40)} ${pt(72)} ${pt(22)} ${pt(62)} c ${pt(6)} ${pt(52)} ${pt(4)} ${pt(32)} ${pt(20)} ${pt(20)} c h S`,
    // Optional open inner stroke: kept on CUT it is a warning (▲), not a geometry change.
    ...(smoothOpen ? [`${pt(25)} ${pt(40)} m ${pt(45)} ${pt(40)} l S`] : []),
    'EMC',
  ].join('\n');
  const stream = smoothOnly ? smoothStream : [
    // Hidden draft OCG layer (must be skipped by default)
    '/OC /MC2 BDC',
    '0 0 1 RG 0.283 w',
    `0 0 ${pt(180)} ${pt(140)} re S`,
    'EMC',
    // Visible cut artwork layer: outer plaque + cutout hole + floating depth-2 island + overlapping tab + open internal curve
    '/OC /MC0 BDC',
    '0 0 0 RG 0.567 w',
    `${pt(10)} ${pt(10)} ${pt(90)} ${pt(70)} re S`,
    `${pt(20)} ${pt(20)} ${pt(35)} ${pt(45)} re S`,
    `${pt(28)} ${pt(30)} ${pt(18)} ${pt(22)} re S`,
    `${pt(85)} ${pt(25)} ${pt(30)} ${pt(35)} re S`,
    `${pt(62)} ${pt(20)} m ${pt(66)} ${pt(35)} ${pt(60)} ${pt(50)} ${pt(65)} ${pt(65)} c S`,
    ...extras,
    'EMC',
    // Visible Engrave OCG layer
    '/OC /MC1 BDC',
    '0 1 0 RG 0.283 w',
    `${pt(72)} ${pt(40)} ${pt(8)} ${pt(8)} re S`,
    'EMC',
  ].join('\n');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R 7 0 R] /D << /OFF [7 0 R] >> >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 500] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /MC0 5 0 R /MC1 6 0 R /MC2 7 0 R >> >> /Contents 4 0 R >>',
    { dict: '', stream },
    `<< /Type /OCG /Name (${label}) >>`,
    '<< /Type /OCG /Name (Engrave) >>',
    '<< /Type /OCG /Name (HiddenDraft) >>',
  ];
  const parts = ['%PDF-1.6\n'];
  objects.forEach((body, idx) => {
    if (typeof body === 'string') {
      parts.push(`${idx + 1} 0 obj\n${body}\nendobj\n`);
    } else {
      const len = Buffer.byteLength(body.stream, 'latin1');
      parts.push(`${idx + 1} 0 obj\n<< ${body.dict} /Length ${len} >>\nstream\n${body.stream}\nendstream\nendobj\n`);
    }
  });
  parts.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
  return Buffer.from(parts.join(''), 'latin1');
}

/**
 * Synthetic stencil (laser-broer-indre-oeer): one sheet, one cut-out hole and 4 × 3 smooth irregular islands with
 * the same formula and seed as `grid-12` in src/libs/laser/stencilFixtures.ts. The two middle islands cannot reach
 * the hole edge, so without "Hold inner islands via neighbours" they stay loose. No external data.
 */
function buildInnerIslandsSvg() {
  let a = 5 >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const cols = 4, rows = 3, nV = 120, pitch = 14, gap = 2.5, margin = 4;
  const hx0 = 10, hy0 = 10;
  const hx1 = hx0 + cols * pitch + margin * 2, hy1 = hy0 + rows * pitch + margin * 2;
  const W = hx1 + 10, H = hy1 + 10;
  const f = (n) => n.toFixed(4);
  const loop = (pts) => 'M' + pts.map((p) => `${f(p.x)} ${f(H - p.y)}`).join(' L') + ' Z';
  const rectPts = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const paths = [loop(rectPts(0, 0, W, H)), loop(rectPts(hx0, hy0, hx1, hy1))];
  const radius = (pitch - gap) / 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = hx0 + margin + (c + 0.5) * pitch;
      const cy = hy0 + margin + (r + 0.5) * pitch;
      const lobes = 2 + Math.floor(rand() * 4);
      const amp = 0.08 + rand() * 0.18;
      const phase = rand() * Math.PI * 2;
      const rot = rand() * Math.PI * 2;
      const pts = [];
      for (let i = 0; i < nV; i++) {
        const t = rot + (i / nV) * Math.PI * 2;
        const rr = radius * (1 - amp * (1 + Math.sin(lobes * t + phase)) * 0.5);
        pts.push({ x: cx + rr * Math.cos(t), y: cy + rr * Math.sin(t) });
      }
      paths.push(loop(pts));
    }
  }
  const body = paths.map((d) => `<path d="${d}" fill="none" stroke="#000" stroke-width="0.1"/>`).join('');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">${body}</svg>`, 'utf8');
}
// Synthetic untidy drawing (Desk2D test fixture, written by hand, public domain / CC0): dust strokes, an open gap, micro-holes, a doubled rectangle,
// a V notch + a 16° spike, a curve drawn as 32 short lines (SVG Bézier curves now import as arcs
// already, so they no longer need smoothing), a 0.2 mm slit and a floating inner island.
const UNTIDY_PLATE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="90mm" viewBox="0 0 140 90">
  <g fill="none" stroke="#000000" stroke-width="0.1">
    <path d="M10 10 L60 10 L60.1 10.2 L60.2 10 L110 10 L110 40 L135 43.5 L110 47 L110 80 L10 80 Z"/>
    <rect x="20" y="20" width="20" height="15"/>
    <rect x="20" y="20" width="20" height="15"/>
    <rect x="50" y="20" width="30" height="25"/>
    <rect x="58" y="27" width="14" height="11"/>
    <circle cx="25" cy="60" r="0.15"/>
    <circle cx="30" cy="60" r="0.15"/>
    <circle cx="35" cy="60" r="0.15"/>
    <path d="M90 60 l0.1 0.05"/>
    <path d="M92 62 l0.08 0"/>
    <path d="M94 61 l0.05 0.1"/>
    <rect x="20" y="50" width="40" height="0.2"/>
    <path d="M85 55 L100 55 L100 70 L85 70 L85 55.3"/>
    <path d="M43.00 70.00 L42.88 70.78 L42.54 71.53 L41.99 72.22 L41.24 72.83 L40.33 73.33 L39.30 73.70 L38.17 73.92 L37.00 74.00 L35.83 73.92 L34.70 73.70 L33.67 73.33 L32.76 72.83 L32.01 72.22 L31.46 71.53 L31.12 70.78 L31.00 70.00 L31.12 69.22 L31.46 68.47 L32.01 67.78 L32.76 67.17 L33.67 66.67 L34.70 66.30 L35.83 66.08 L37.00 66.00 L38.17 66.08 L39.30 66.30 L40.33 66.67 L41.24 67.17 L41.99 67.78 L42.54 68.47 L42.88 69.22 Z"/>
  </g>
</svg>
`;

export default {
  id: 'ai_laser_studio',
  title: 'Illustrator -> Laser Studio (AILASER): Complex .ai Auto Repair, Stencil Bridges, Layer Roles, DXF/SVG Export & Apply/Undo',
  commands: ['AILASER'],
  async run(ctx) {
    const { context, page, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: true });
    const assert = ctx.assert;
    const showSettings = async (target = page) => {
      const toggle = target.getByTestId('bfs-toggle-settings');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await target.getByTestId('ailaser-format').waitFor({ state: 'visible', timeout: 5000 });
    };
    try {
      await ctx.startBlankViaRibbon(page);
      const aiBuf1 = buildSyntheticComplexAi('Art');
      const aiBuf2 = buildSyntheticComplexAi('Body');

      await ctx.recordStep('AILASER Verb-First Open & Complex .ai Batch Auto-Prep', 'Tools -> Illustrator -> Laser (blank 1280x720) -> drop 2 .ai -> presets, Slider layout, direct & ZIP export, Apply', 'AILASER', async () => {
        await ctx.clickRibbonTab(page, 'Tools');
        const btn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first();
        assert((await btn.count()) === 1, 'Tools tab missing AILASER button when Preview features are enabled');
        const icon = await inspectRibbonIcon(page, 'AILASER');
        assert(!icon.missing && icon.w === 20 && icon.h === 20, 'Large-button icon size: ' + JSON.stringify({ w: icon.w, h: icon.h }));
        for (const [name, sig] of Object.entries(BORROWED_ICON_SIGNATURES)) assert(!icon.html.includes(sig), `Illustrator -> Laser must not use the ${name} icon: ${icon.html}`);
        assert(icon.html.includes('M3 7h10l4 4v11H3z') && icon.html.includes('stroke-dasharray="1.4 1.5"'), 'Expected an artwork file whose curve is being cut: ' + icon.html);
        assert(icon.colourPixels >= 8, `The laser beam must be visible at 20 px: ${icon.colourPixels} orange of ${icon.inkPixels} pixels`);
        await btn.click();

        const studio = page.locator('[data-testid="batch-file-studio"]');
        await studio.waitFor({ state: 'visible', timeout: 5000 });
        await ctx.waitRaf(page);

        // Verify accessible dialog ARIA attributes
        assert((await studio.getAttribute('role')) === 'dialog', 'AILASER studio missing role="dialog"');
        assert((await studio.getAttribute('aria-modal')) === 'true', 'AILASER studio missing aria-modal="true"');

        const deadEnd = await ctx.inspectOpenModalForDeadEnd(page);
        assert(!deadEnd.deadEnd, `AILASER empty studio dead-end: ${deadEnd.reason}`);

        // Upload 2 synthetic complex .ai files at once (batch workflow)
        await page.locator('[data-testid="bfs-file-input"]').setInputFiles([
          { name: 'StencilPlaque.ai', mimeType: 'application/illustrator', buffer: aiBuf1 },
          { name: 'BadgeOutline.ai', mimeType: 'application/illustrator', buffer: aiBuf2 },
        ]);
        await page.locator('[data-testid="ailaser-ready-badge"]').waitFor({ state: 'visible', timeout: 8000 });
        await ctx.waitRaf(page);

        const rows = await page.locator('[data-testid="bfs-row"]').count();
        assert(rows === 2, `Expected 2 batch rows, got ${rows}`);
        // ailaser-ukendt-lag-01: »Art« is a default artwork name; »Body« in black is a real name no word list knows, so
        // BadgeOutline.ai waits (⛔) for Cut / Engrave / Leave out. One click on Cut, as for the default before.
        const rowLoc = page.locator('[data-testid="bfs-row"]');
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-row"] [data-testid="bfs-blocked"]').length === 1, null, { timeout: 10000 })
          .catch(() => {});
        assert((await page.getByTestId('bfs-blocked').count()) === 1, 'Only BadgeOutline.ai (layer Body) waits for a choice');
        assert(/BadgeOutline/.test(await page.locator('[data-testid="bfs-row"]', { has: page.getByTestId('bfs-blocked') }).innerText()), 'The ⛔ is on BadgeOutline.ai');
        await rowLoc.filter({ hasText: 'BadgeOutline' }).first().click();
        const bodyRow = page.locator('[data-testid="laser-plan-unknown"][data-layer="Body"]');
        await bodyRow.waitFor({ state: 'visible', timeout: 5000 });
        await bodyRow.getByTestId('laser-plan-role-cut').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-blocked"]').length === 0, null, { timeout: 8000 });
        await rowLoc.filter({ hasText: 'StencilPlaque' }).first().click();
        await ctx.waitRaf(page);

        const badgeText = await page.locator('[data-testid="ailaser-ready-badge"]').innerText();
        assert(/laser-ready|laserklar/i.test(badgeText), `Expected laser-ready badge, got "${badgeText}"`);

        const scoreText = await page.locator('[data-testid="ailaser-scorebar"]').innerText();
        // kontrol-foer-eksport-laser-01 / laser-heal-ux-01: "Open lines" counts lines that do not close before → after joining;
        // "In the file now" shows the file itself by the Pre-Export Check rules in plain words.
        assert(/Open lines:\s*1→0|Åbne linjer:\s*1→0/i.test(scoreText), `Expected Open lines 1->0 in scoreboard, got "${scoreText}"`);
        assert(/(In the file now|I filen nu):\s*\d+ (loose line ends|løse linjeender) · \d+ (small gaps|små gab) · \d+ (doubled lines|dobbelte linjer)/i.test(scoreText), `Expected the file check in the scoreboard, got "${scoreText}"`);
        assert(/Crossings:\s*1→0|Kryds:\s*1→0/i.test(scoreText), `Expected Crossings 1->0 in scoreboard, got "${scoreText}"`);
        assert(/Loose parts:\s*1→0|Løse dele:\s*1→0/i.test(scoreText), `Expected Loose parts 1->0 in scoreboard, got "${scoreText}"`);
        // "Show changes" is on by default: bridge tabs are drawn as change markers (filled squares) in the After view.
        assert((await page.locator('[data-testid="ailaser-chg-mark"][data-kind="bridge"]').count()) === 2, 'Expected 2 stencil bridge change markers in after preview by default');
        // Toggle Bridge Count 2 -> 1 -> 2 and verify live bridge marker count updates
        await showSettings();
        const bridgeCountSel = page.locator('[data-testid="ailaser-bridge-count"]');
        assert((await bridgeCountSel.count()) === 1, 'Missing Bridge Count (1/2) UI selector');
        await bridgeCountSel.selectOption('1');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="ailaser-chg-mark"][data-kind="bridge"]').length === 1,
          null,
          { timeout: 5000 },
        );
        await bridgeCountSel.selectOption('2');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="ailaser-chg-mark"][data-kind="bridge"]').length === 2,
          null,
          { timeout: 5000 },
        );
        assert((await page.locator('[data-testid="bfs-before"] svg path').count()) >= 5, 'Expected visible before SVG paths');
        assert((await page.locator('[data-testid="bfs-after"] svg path').count()) >= 4, 'Expected visible after SVG paths');

        // Verify zero clipping at 1280x720 in Slider mode (slider range handle & scoreboard visible inside preview pane!)
        await page.locator('[data-testid="bfs-view-slider"]').click();
        await ctx.waitRaf(page);
        const sliderCheck = await page.evaluate(() => {
          const pane = document.querySelector('[data-testid="bfs-preview"]')?.getBoundingClientRect();
          const slider = document.querySelector('[data-testid="bfs-slider"]')?.getBoundingClientRect();
          const score = document.querySelector('[data-testid="ailaser-scorebar"]')?.getBoundingClientRect();
          if (!pane || !slider || !score) return { ok: false, reason: 'missing element' };
          return {
            ok: slider.bottom <= pane.bottom + 2 && score.bottom <= pane.bottom + 2,
            paneBottom: Math.round(pane.bottom),
            sliderBottom: Math.round(slider.bottom),
            scoreBottom: Math.round(score.bottom),
          };
        });
        assert(sliderCheck.ok, `1280x720 Slider layout clipped: ${JSON.stringify(sliderCheck)}`);

        // Verify Full-Browser Preview + Synchronized Crisp Vector Zoom/Pan + Direct Slider Handle + Esc-exits-full-first
        await page.locator('[data-testid="bfs-preview-expand"]').click();
        await ctx.waitRaf(page);
        await ctx.waitRaf(page);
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
          `Full-browser preview did not fill viewport width & height: ${JSON.stringify(fullMetrics)}`,
        );

        // Synchronized mouse-wheel zoom + pointer pan on Before/After SVGs
        const vbBeforeZoom = await page.evaluate(() => ({
          b: document.querySelector('[data-testid="bfs-before"] svg')?.getAttribute('viewBox') || '',
          a: document.querySelector('[data-testid="bfs-after"] svg')?.getAttribute('viewBox') || '',
        }));
        assert(vbBeforeZoom.b && vbBeforeZoom.b === vbBeforeZoom.a, `Before/After viewBox mismatch at 100%: ${JSON.stringify(vbBeforeZoom)}`);

        const stackBox = await page.locator('.bfs-slider-stack').boundingBox();
        assert(stackBox, 'Slider stack bounding box missing');
        await page.mouse.move(stackBox.x + stackBox.width * 0.35, stackBox.y + stackBox.height * 0.45);
        await page.mouse.wheel(0, -300);
        await ctx.waitRaf(page);
        await page.locator('[data-testid="bfs-zoom-in"]').click();
        await ctx.waitRaf(page);
        const zoomLabel = (await page.locator('[data-testid="bfs-zoom-reset"]').innerText()).trim();
        assert(Number.parseInt(zoomLabel, 10) > 120, `Expected zoom > 120% after wheel + zoom-in, got "${zoomLabel}"`);
        const vbAfterZoom = await page.evaluate(() => ({
          b: document.querySelector('[data-testid="bfs-before"] svg')?.getAttribute('viewBox') || '',
          a: document.querySelector('[data-testid="bfs-after"] svg')?.getAttribute('viewBox') || '',
        }));
        assert(vbAfterZoom.b !== vbBeforeZoom.b && vbAfterZoom.b === vbAfterZoom.a, `Synchronized SVG viewBox zoom failed: ${JSON.stringify(vbAfterZoom)}`);

        // Pointer drag pan moves BOTH Before and After SVGs identically
        await page.mouse.move(stackBox.x + stackBox.width * 0.3, stackBox.y + stackBox.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(stackBox.x + stackBox.width * 0.48, stackBox.y + stackBox.height * 0.62, { steps: 6 });
        await page.mouse.up();
        await ctx.waitRaf(page);
        const vbAfterPan = await page.evaluate(() => ({
          b: document.querySelector('[data-testid="bfs-before"] svg')?.getAttribute('viewBox') || '',
          a: document.querySelector('[data-testid="bfs-after"] svg')?.getAttribute('viewBox') || '',
        }));
        assert(vbAfterPan.b !== vbAfterZoom.b && vbAfterPan.b === vbAfterPan.a, `Synchronized pan failed: ${JSON.stringify(vbAfterPan)}`);

        // Direct on-canvas divider handle drag moves slider without changing pan
        const handleBox = await page.locator('[data-testid="bfs-slider-handle"]').boundingBox();
        assert(handleBox, 'Interactive slider divider handle missing');
        await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(stackBox.x + stackBox.width * 0.72, handleBox.y + handleBox.height / 2, { steps: 6 });
        await page.mouse.up();
        await ctx.waitRaf(page);
        const sliderValAfterDrag = Number(await page.locator('[data-testid="bfs-slider"]').inputValue());
        assert(sliderValAfterDrag >= 65 && sliderValAfterDrag <= 80, `Direct divider drag expected ~72%, got ${sliderValAfterDrag}`);
        const vbAfterSliderDrag = await page.evaluate(() => document.querySelector('[data-testid="bfs-before"] svg')?.getAttribute('viewBox') || '');
        assert(vbAfterSliderDrag === vbAfterPan.b, 'Dragging slider divider unexpectedly panned the canvas');

        // WAI-ARIA divider keyboard navigation: ArrowDown/ArrowUp/Home/End adjust divider WITHOUT switching file or resetting zoom!
        const fileBeforeHandleKeys = (await page.locator('[data-testid="bfs-preview-name"]').innerText()).trim();
        const zoomBeforeHandleKeys = (await page.locator('[data-testid="bfs-zoom-reset"]').innerText()).trim();
        await page.locator('[data-testid="bfs-slider-handle"]').focus();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Home');
        await ctx.waitRaf(page);
        assert((await page.locator('[data-testid="bfs-preview-name"]').innerText()).trim() === fileBeforeHandleKeys, 'ArrowDown on slider handle unexpectedly changed selected file');
        assert((await page.locator('[data-testid="bfs-zoom-reset"]').innerText()).trim() === zoomBeforeHandleKeys, 'ArrowDown on slider handle unexpectedly reset zoom');
        assert(Number(await page.locator('[data-testid="bfs-slider"]').inputValue()) === 0, 'Home on slider handle did not jump to 0%');
        await page.keyboard.press('End');
        await ctx.waitRaf(page);
        assert(Number(await page.locator('[data-testid="bfs-slider"]').inputValue()) === 100, 'End on slider handle did not jump to 100%');

        // Rapid burst of 5 wheel events within one frame must compound cleanly (not drop events via stale ref)
        await page.locator('[data-testid="bfs-zoom-reset"]').click();
        await ctx.waitRaf(page);
        await page.evaluate(() => {
          const el = document.querySelector('.bfs-slider-stack');
          if (!el) return;
          const r = el.getBoundingClientRect();
          for (let i = 0; i < 5; i++) {
            el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5, bubbles: true, cancelable: true }));
          }
        });
        await ctx.waitRaf(page);
        const burstZoom = Number.parseInt((await page.locator('[data-testid="bfs-zoom-reset"]').innerText()).trim(), 10);
        assert(burstZoom >= 300, `5-event rapid wheel burst should compound >= 300%, got ${burstZoom}%`);

        // Reset zoom to 100%, then Esc exits Full-Browser mode FIRST without closing studio AND restores keyboard list browsing!
        await page.locator('[data-testid="bfs-zoom-reset"]').click();
        await ctx.waitRaf(page);
        assert((await page.locator('[data-testid="bfs-zoom-reset"]').innerText()).trim() === '100%', 'Zoom reset did not restore 100%');
        await page.keyboard.press('Escape');
        await ctx.waitRaf(page);
        await ctx.waitRaf(page);
        assert(await studio.isVisible(), 'Escape in Full-Browser preview closed the entire studio instead of returning to split mode');
        assert((await studio.getAttribute('data-preview-expanded')) === 'false', 'Escape did not exit Full-Browser preview');
        await page.keyboard.press('ArrowDown');
        await ctx.waitRaf(page);
        assert(/BadgeOutline\.ai/.test(await page.locator('[data-testid="bfs-preview-name"]').innerText()), 'ArrowDown after exiting Full-Browser did not browse to next file');
        await page.keyboard.press('ArrowUp');
        await ctx.waitRaf(page);

        await page.locator('[data-testid="bfs-view-side"]').click();
        await ctx.waitRaf(page);

        // Verify Presets: Cut Only ignores Engrave/Score, Preserve Exact Curves switches format to dxf-r2000
        await showSettings();
        const presetSel = page.locator('[data-testid="ailaser-preset"]');
        const formatSel = page.locator('[data-testid="ailaser-format"]');
        await presetSel.selectOption('cut-only');
        await page.waitForFunction(
          () => /0\s+SCORE\s*·\s*0\s+ENGRAVE/.test(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent || ''),
          null,
          { timeout: 5000 },
        );
        await presetSel.selectOption('exact-curves');
        await ctx.waitRaf(page);
        assert((await formatSel.inputValue()) === 'dxf-r2000', `Expected Preserve Exact Curves to switch format to dxf-r2000, got ${await formatSel.inputValue()}`);
        await presetSel.selectOption('auto');
        await page.waitForFunction(
          () => /1\s+SCORE\s*·\s*1\s+ENGRAVE/.test(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent || ''),
          null,
          { timeout: 5000 },
        );

        // Live per-layer role override: switch Engrave -> Ignore -> Auto
        const engRole = page.locator('[data-testid="ailaser-layer-role-Engrave"]');
        assert((await engRole.count()) === 1, 'Missing per-layer role select for Engrave');
        await engRole.selectOption('ignore');
        await page.waitForFunction(
          () => /0\s+ENGRAVE/.test(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent || ''),
          null,
          { timeout: 5000 },
        );
        await engRole.selectOption('auto');
        await page.waitForFunction(
          () => /1\s+ENGRAVE/.test(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent || ''),
          null,
          { timeout: 5000 },
        );

        // Save batch as DXF R12 ZIP and verify contents on disk
        const [dxfZipDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 8000 }),
          page.locator('[data-testid="bfs-save"]').click(),
        ]);
        const dxfZipPath = await dxfZipDl.path();
        assert(dxfZipPath, 'DXF R12 ZIP download missing');
        const dxfFiles = readStoredZip(fs.readFileSync(dxfZipPath));
        const dxfEntry = [...dxfFiles.entries()].find(([name]) => name.endsWith('.dxf'));
        assert(dxfEntry, `Expected .dxf inside ZIP, got [${[...dxfFiles.keys()].join(', ')}]`);
        const dxfText = dxfEntry[1].toString('utf8');
        assert(dxfText.includes('AC1009') && dxfText.includes('CUT') && dxfText.includes('SCORE') && dxfText.includes('ENGRAVE'), 'Exported DXF R12 missing AC1009 or CUT/SCORE/ENGRAVE layers');

        // Uncheck Report + leave 1 file included -> verify direct single-file .svg download (NOT a ZIP!)
        await formatSel.selectOption('svg');
        await page.locator('[data-testid="bfs-include-report"]').uncheck();
        // Return the space to the file list before aiming at the second checkbox.
        const settingsToggle = page.getByTestId('bfs-toggle-settings');
        if ((await settingsToggle.getAttribute('aria-expanded')) === 'true') await settingsToggle.click();
        await ctx.waitRaf(page);
        const secondRow = page.getByTestId('bfs-row').nth(1);
        const secondTick = secondRow.getByTestId('bfs-include');
        assert((await secondRow.getAttribute('aria-selected')) === 'false', 'Second file should not be selected yet');
        await secondTick.hover();
        await page.mouse.down();
        try {
          await ctx.waitRaf(page);
          assert((await secondRow.getAttribute('aria-selected')) === 'false', 'Pressing the checkbox must not scroll to the row before release');
        } finally {
          await page.mouse.up();
        }
        await ctx.waitRaf(page);
        const included = await secondTick.isChecked();
        const selected = await secondRow.getAttribute('aria-selected');
        assert(!included && selected === 'true', `One click excludes the second file and selects its row (included=${included}, selected=${selected})`);
        const [directSvgDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 8000 }),
          page.locator('[data-testid="bfs-save"]').click(),
        ]);
        const directName = directSvgDl.suggestedFilename();
        assert(directName.endsWith('.svg'), `Expected direct .svg download when 1 file + Report OFF, got ${directName}`);
        const directSvgPath = await directSvgDl.path();
        assert(directSvgPath, 'Direct SVG download missing');
        const svgText = fs.readFileSync(directSvgPath, 'utf8');
        assert(svgText.includes('mm"') && svgText.includes('<g id="CUT"') && svgText.includes('<g id="SCORE"'), 'Exported SVG missing physical mm units or CUT/SCORE groups');

        // Verb-first Apply works directly on an uploaded .ai file — one commit button, in the footer.
        const applyBtnVerb = page.locator('[data-testid="bfs-apply-drawing"]');
        assert((await applyBtnVerb.count()) === 1, 'Laser Studio shows one Apply button');
        assert(await applyBtnVerb.isVisible() && await applyBtnVerb.isEnabled() && /Apply to Drawing/.test(await applyBtnVerb.innerText()), 'Expected Apply to Drawing visible & enabled for uploaded .ai file in verb-first mode');
        await applyBtnVerb.click();
        await ctx.waitRaf(page);
        const afterVerbApplyDoc = await ctx.getActiveDoc(page);
        assert(afterVerbApplyDoc.entities.some((e) => e.layer === 'CUT'), 'Verb-first Apply on uploaded .ai did not add CUT entities to blank drawing');

        // Other files are still in the batch: the studio steps aside so the applied result is visible (§7.3),
        // and a bar brings the batch back.
        const peekBar = page.locator('[data-testid="bfs-peek-bar"]');
        await peekBar.waitFor({ state: 'visible', timeout: 4000 });
        assert(!(await studio.isVisible()), 'After Apply with other files open, the studio must not cover the result');
        const peekPx = await page.evaluate(() => {
          const c = document.querySelector('[data-testid="cad-viewport"] canvas');
          const g = c && c.getContext('2d');
          if (!g) return 0;
          const d = g.getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 16) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 25) n++;
          return n;
        });
        assert(peekPx > 50, `Applied result must be visible on the canvas while the studio steps aside (${peekPx} px)`);
        // Undo works on the canvas while the studio waits; Redo brings the result back.
        const nApplied = afterVerbApplyDoc.entities.length;
        assert((await page.locator('[aria-modal="true"]').count()) === 0, 'The studio is aside, so nothing may still claim to be a modal (Ctrl+Z would be blocked)');
        await page.mouse.click(640, 400);
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 4000 });
        await page.keyboard.press('Control+y');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, nApplied, { timeout: 4000 });
        await page.locator('[data-testid="bfs-peek-back"]').click();
        await studio.waitFor({ state: 'visible', timeout: 4000 });
        assert((await page.locator('[data-testid="bfs-row"]').count()) === 2, 'Back to the studio keeps both batch files');
        assert((await peekBar.count()) === 0, 'Peek bar goes away when the studio is back');

        // Close studio cleanly via Escape and undo verb-first apply back to clean drawing
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await page.keyboard.press('Control+z');
        await ctx.waitRaf(page);
        return `Verb-first 1280x720 AILASER verified role="dialog", zero Slider clipping, presets (Cut Only + Exact Curves->R2000), direct single-file SVG without Report, DXF R12 ZIP & verb-first Apply (studio steps aside, result visible, Undo/Redo, Back keeps 2 files)+Undo`;
      });

      await ctx.recordStep(
        'AILASER Show Changes Diff View (D2D-20261211-D8798D)',
        'Tools -> Illustrator -> Laser -> drop ChangesDemo.ai -> changes legend + counts -> click summary line (zoom, cycle, keyboard) -> hide/show category -> toggle off/on -> 1920 + light theme',
        'AILASER',
        async () => {
          const evidenceDir = process.env.AILASER_REVIEW_DIR;
          const shot = async (label) => {
            if (!evidenceDir) return;
            fs.mkdirSync(evidenceDir, { recursive: true });
            await page.screenshot({ path: `${evidenceDir}/${page.viewportSize().width}-${label}.png` });
          };
          const studio = page.locator('[data-testid="batch-file-studio"]');
          const openWithDemo = async () => {
            await ctx.clickRibbonTab(page, 'Tools');
            await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
            await studio.waitFor({ state: 'visible', timeout: 5000 });
            await page.locator('[data-testid="bfs-file-input"]').setInputFiles({
              name: 'ChangesDemo.ai',
              mimeType: 'application/illustrator',
              buffer: buildSyntheticComplexAi('Art', { diffExtras: true }),
            });
            await page.locator('[data-testid="ailaser-chg-legend"]').waitFor({ state: 'visible', timeout: 8000 });
            await ctx.waitRaf(page);
          };
          await openWithDemo();
          // User-test R5: every mark drawn in Before is explained in the legend, and only marks that are drawn.
          const beforeLegend = await page.evaluate(() => {
            const before = document.querySelector('[data-testid="bfs-before"] svg');
            const has = (sel) => Boolean(document.querySelector(sel));
            return {
              island: [Boolean(before?.querySelector('path[data-tag="island"]')), has('[data-testid="ailaser-before-legend-island"]')],
              open: [Boolean(before?.querySelector('[data-testid="ailaser-before-open-end"]')), has('[data-testid="ailaser-before-legend-open"]')],
              crossing: [Boolean(before?.querySelector('[data-testid="ailaser-before-crossing"]')), has('[data-testid="ailaser-before-legend-crossing"]')],
            };
          });
          for (const [mark, [drawn, explained]] of Object.entries(beforeLegend)) {
            assert(drawn === explained, `Before legend for "${mark}" must match what is drawn (drawn ${drawn}, legend ${explained})`);
          }
          assert(Object.values(beforeLegend).some(([drawn]) => drawn), `Demo file should draw at least one Before mark: ${JSON.stringify(beforeLegend)}`);
          // User-test R5: no "✓ Laser-ready" next to warnings.
          const badgeInfo = await page.evaluate(() => ({
            badge: document.querySelector('[data-testid="ailaser-ready-badge"]')?.textContent || '',
            warns: Number(document.querySelector('[data-testid="ailaser-chg-chip-warning"] b')?.textContent || 0),
          }));
          assert(!(badgeInfo.warns > 0 && /✓/.test(badgeInfo.badge)), `Badge must not say ✓ while spots need attention: ${JSON.stringify(badgeInfo)}`);
          const measureBaseContrast = () =>
            page.evaluate(() => {
            const el = document.querySelector('[data-testid="bfs-after"] .ailaser-dim path');
            const canvas = document.querySelector('[data-testid="bfs-after"] .bfs-canvas') || document.querySelector('[data-testid="bfs-after"]');
            if (!el || !canvas) return -1;
            const parse = (c) => (c.match(/[\d.]+/g) || []).map(Number);
            const cs = getComputedStyle(el);
            const [r, g, b] = parse(cs.stroke);
            const a = Number(cs.strokeOpacity || 1);
            let bgEl = canvas;
            let bg = [255, 255, 255];
            while (bgEl) {
              const v = parse(getComputedStyle(bgEl).backgroundColor);
              if (v.length >= 3 && (v.length < 4 || v[3] > 0.5)) {
                bg = v.slice(0, 3);
                break;
              }
              bgEl = bgEl.parentElement;
            }
            const mix = [r, g, b].map((c, i) => c * a + bg[i] * (1 - a));
            const lum = (rgb) => {
              const [R, G, B] = rgb.map((v) => {
                const x = v / 255;
                return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * R + 0.7152 * G + 0.0722 * B;
            };
            const l1 = lum(mix);
            const l2 = lum(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          });

          // 1. On by default, and the After pane shows the changes on top of the unchanged geometry in its role colours.
          const toggle = page.locator('[data-testid="ailaser-show-changes"]');
          // User-test R1: the toggle and legend must be visible at 1280x720 without scrolling the preview pane.
          const aboveFold = await page.evaluate(() => {
            const pane = document.querySelector('[data-testid="bfs-preview"]');
            const t = document.querySelector('[data-testid="ailaser-show-changes"]')?.getBoundingClientRect();
            const lg = document.querySelector('[data-testid="ailaser-chg-legend"]')?.getBoundingClientRect();
            const pr = pane?.getBoundingClientRect();
            if (!pane || !t || !lg || !pr) return 'missing';
            return pane.scrollTop === 0 && t.bottom <= pr.bottom && lg.bottom <= pr.bottom ? 'ok' : `toggle ${Math.round(t.bottom)} legend ${Math.round(lg.bottom)} pane ${Math.round(pr.bottom)}`;
          });
          assert(aboveFold === 'ok', `Show changes controls below the fold at 1280x720: ${aboveFold}`);
          assert((await toggle.getAttribute('aria-pressed')) === 'true', 'Show changes should be on by default');
          const look = await page.evaluate(() => {
            const before = document.querySelector('[data-testid="bfs-before"] svg');
            const after = document.querySelector('[data-testid="bfs-after"] svg');
            const bPath = before?.querySelector('path[data-role="cut"]');
            const aBase = after?.querySelector('.ailaser-dim path[data-role="cut"]');
            const removed = after?.querySelector('[data-testid="ailaser-chg-removed"]');
            return {
              beforeFlag: before?.getAttribute('data-changes') ?? null,
              afterFlag: after?.getAttribute('data-changes') ?? null,
              beforeStroke: bPath ? getComputedStyle(bPath).stroke : '',
              afterBaseStroke: aBase ? getComputedStyle(aBase).stroke : '',
              highlighted: after ? after.querySelectorAll('[data-testid="ailaser-chg-path"], [data-testid="ailaser-chg-removed"]').length : 0,
              removedDash: removed ? getComputedStyle(removed).strokeDasharray : '',
              removedStroke: removed ? getComputedStyle(removed).stroke : '',
            };
          });
          const darkContrast = await measureBaseContrast();
          assert(darkContrast >= 3, `Unchanged geometry contrast in dark theme should be >= 3:1, got ${darkContrast.toFixed(2)}`);
          assert(look.afterFlag === 'on' && look.beforeFlag === null, `Overlay must be on the After pane only: ${JSON.stringify(look)}`);
          // ailaser-ukendt-lag-01: unchanged geometry keeps its role colour (red cut) in After, like Before; the changes
          // are drawn on top in their own colours and dash patterns.
          assert(look.beforeStroke && look.afterBaseStroke === look.beforeStroke && look.removedStroke !== look.afterBaseStroke, `After base geometry must keep its cut colour as in Before: ${JSON.stringify(look)}`);
          assert(look.highlighted >= 4, `Expected highlighted changed paths in After, got ${look.highlighted}`);
          assert(look.removedDash && look.removedDash !== 'none', `Removed duplicate must be drawn dashed: ${JSON.stringify(look)}`);

          // 2. Legend chips with counts (each kind has its own glyph = colour + dash + marker shape).
          const chipCount = async (kind) => {
            const chip = page.locator(`[data-testid="ailaser-chg-chip-${kind}"]`);
            if ((await chip.count()) === 0) return 0;
            return Number((await chip.locator('b').innerText()).trim());
          };
          const counts = {};
          for (const k of ['removed', 'closed', 'relayered', 'repaired', 'bridge', 'smoothed', 'warning']) counts[k] = await chipCount(k);
          assert(counts.removed >= 1 && counts.closed >= 1 && counts.relayered >= 1 && counts.repaired >= 1 && counts.bridge === 2, `Unexpected change counts ${JSON.stringify(counts)}`);
          assert(counts.warning === 0, `Clean result must not show warnings: ${JSON.stringify(counts)}`);
          if (counts.smoothed > 0) {
            assert((await page.locator('[data-testid="ailaser-chg-chip-smoothed"]').getAttribute('aria-pressed')) === 'false', 'Smoothed curves should start hidden (noise)');
          }
          const markers = await page.evaluate(() => {
            const out = {};
            for (const m of document.querySelectorAll('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"]')) {
              const k = m.getAttribute('data-kind');
              out[k] = `${m.tagName}`;
            }
            return out;
          });
          assert(markers.removed === 'path' && markers.closed === 'circle' && markers.bridge === 'rect', `Distinct marker shapes expected per kind: ${JSON.stringify(markers)}`);
          // Council R1: markers are scaled with the zoom via CSS (not rebuilt) — their on-screen size must stay readable.
          const markerPx = () =>
            page.evaluate(() => {
              const m = document.querySelector('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"][data-kind="closed"]');
              const r = m?.getBoundingClientRect();
              return r ? Math.round(r.width) : -1;
            });
          const px100 = await markerPx();
          assert(px100 >= 4 && px100 <= 40, `Change marker should be a readable size at 100%, got ${px100}px`);
          await shot('ailaser-changes-overview');

          // 3. Clicking a summary line zooms to that spot (Before + After in sync) and marks it with a focus box.
          const zoomPct = async () => Number.parseInt((await page.locator('[data-testid="bfs-zoom-reset"]').innerText()).trim(), 10);
          const gapBtn = page.locator('[data-testid^="ailaser-note-zoom-"][data-kind="closed"]').filter({ hasText: /micro-gap|mikrogab/i });
          assert((await gapBtn.count()) === 1, 'Expected a clickable micro-gap summary line');
          await gapBtn.click();
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          // User-test R4: the dashed focus box must stay inside the visible frame (never run off the preview edges).
          const focusInside = () =>
            page.evaluate(() => {
              const svg = document.querySelector('[data-testid="bfs-after"] svg');
              const r = svg?.querySelector('[data-testid="ailaser-chg-focus"]');
              if (!svg || !r) return 'missing';
              const [vx, vy, vw, vh] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
              const x = Number(r.getAttribute('x'));
              const w = Number(r.getAttribute('width'));
              const top = -(Number(r.getAttribute('y')) + Number(r.getAttribute('height')));
              const bottom = -Number(r.getAttribute('y'));
              const eps = 1e-6 * Math.max(vw, vh);
              return x >= vx - eps && x + w <= vx + vw + eps && top >= vy - eps && bottom <= vy + vh + eps ? 'ok' : `out: rect ${x},${top} ${w}x${bottom - top} vs view ${vx},${vy} ${vw}x${vh}`;
            });
          const z1 = await zoomPct();
          assert(z1 >= 300 && z1 <= 1200, `Clicking the micro-gap line should zoom in with context (300–1200%), got ${z1}%`);
          const focusGeom = await page.evaluate(() => {
            const res = {};
            for (const side of ['before', 'after']) {
              const svg = document.querySelector(`[data-testid="bfs-${side}"] svg`);
              const rect = svg?.querySelector('[data-testid="ailaser-chg-focus"]');
              if (!svg || !rect) return { missing: side };
              const [vx, vy, vw, vh] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
              const cx = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2;
              const cy = -(Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2);
              res[side] = { dx: Math.abs(cx - (vx + vw / 2)) / vw, dy: Math.abs(cy - (vy + vh / 2)) / vh, vb: svg.getAttribute('viewBox') };
            }
            return res;
          });
          assert(!focusGeom.missing, `Focus box missing on ${focusGeom.missing}`);
          assert(focusGeom.before.vb === focusGeom.after.vb, 'Before/After must zoom in sync');
          assert(focusGeom.after.dx < 0.1 && focusGeom.after.dy < 0.1, `Focused change must be centred in the view: ${JSON.stringify(focusGeom)}`);
          const inside1 = await focusInside();
          assert(inside1 === 'ok', `Focus box must stay inside the preview (gap): ${inside1}`);
          assert(/Showing 1 \/ 1|Viser 1 \/ 1/.test(await page.locator('[data-testid="ailaser-chg-status"]').innerText()), 'Status live region must announce the focused change');
          const pxZoom = await markerPx();
          assert(pxZoom >= px100 * 0.5 && pxZoom <= px100 * 2, `Marker on-screen size must not explode with zoom: ${px100}px → ${pxZoom}px`);
          await shot('ailaser-changes-zoom-gap');

          // User-test R1: "Fit full" resets the zoom even when it is already the active fit mode, and clears the focus box.
          await page.locator('[data-testid="ailaser-fit-full"]').click();
          await ctx.waitRaf(page);
          assert((await zoomPct()) === 100, `Fit full should reset zoom to 100%, got ${await zoomPct()}%`);
          assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0, 'Fit full should clear the focus box');
          // Clicking the active single-spot line again clears the focus and fits the drawing.
          await gapBtn.click();
          await ctx.waitRaf(page);
          assert((await zoomPct()) > 100 && /1\/1/.test(await gapBtn.innerText()), 'Gap line should zoom in again (1/1)');
          await gapBtn.click();
          await ctx.waitRaf(page);
          assert((await zoomPct()) === 100, `Second click on a 1/1 line should fit the drawing, got ${await zoomPct()}%`);
          assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0 && /Show|Vis/.test(await gapBtn.innerText()), 'Second click on a 1/1 line should clear the focus');

          // 4. Repeated clicks cycle through the spots of a line (2 bridge tabs).
          const bridgeBtn = page.locator('[data-testid^="ailaser-note-zoom-"][data-kind="bridge"]');
          await bridgeBtn.click();
          await ctx.waitRaf(page);
          assert(/1\/2/.test(await bridgeBtn.innerText()), `Bridge line should show 1/2, got "${await bridgeBtn.innerText()}"`);
          await bridgeBtn.click();
          await ctx.waitRaf(page);
          assert(/2\/2/.test(await bridgeBtn.innerText()), `Bridge line should cycle to 2/2, got "${await bridgeBtn.innerText()}"`);

          // 5. Keyboard: the lines are real buttons (Enter activates).
          const relayerBtn = page.locator('[data-testid^="ailaser-note-zoom-"][data-kind="relayered"]').first();
          await relayerBtn.focus();
          await page.keyboard.press('Enter');
          await ctx.waitRaf(page);
          assert(/SCORE/.test(await page.locator('[data-testid="ailaser-chg-status"]').innerText()), 'Enter on a summary line should focus its change');

          // Council R1: in "Fit cut", a spot outside the CUT frame switches to "Fit full" and is still zoomed into view.
          await page.locator('[data-testid="ailaser-fit-cut"]').click();
          await ctx.waitRaf(page);
          const outsideBtn = page.locator('[data-testid^="ailaser-note-zoom-"][data-kind="relayered"]').filter({ hasText: /outside closed CUT|uden omgivende/i });
          assert((await outsideBtn.count()) === 1, 'Expected a clickable "routed to SCORE (outside CUT)" line');
          await outsideBtn.click();
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          const outside = await page.evaluate(() => {
            const svg = document.querySelector('[data-testid="bfs-after"] svg');
            const rect = svg?.querySelector('[data-testid="ailaser-chg-focus"]');
            if (!svg || !rect) return null;
            const [vx, vy, vw, vh] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
            const cx = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2;
            const cy = -(Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2);
            return { inView: cx >= vx && cx <= vx + vw && cy >= vy && cy <= vy + vh, full: document.querySelector('[data-testid="ailaser-fit-full"]')?.getAttribute('aria-pressed') };
          });
          assert(outside && outside.inView, `Spot outside the CUT frame must be zoomed into view: ${JSON.stringify(outside)}`);
          assert(outside.full === 'true', `Clicking a spot outside the CUT frame should switch to Fit full: ${JSON.stringify(outside)}`);
          assert((await zoomPct()) > 100, 'Outside spot should be zoomed in');

          // User-test R1: in Full-Browser preview the summary lines are hidden, so their "click a line" hint must be too.
          await page.locator('[data-testid="bfs-preview-expand"]').click();
          await ctx.waitRaf(page);
          assert(!(await page.locator('.ailaser-chg-hint').isVisible()), 'Summary hint must be hidden in Full-Browser preview');
          assert(await page.locator('[data-testid="ailaser-chg-legend"]').isVisible(), 'Changes legend should stay visible in Full-Browser preview');
          // User-test R2 / council R1: Esc first clears the highlighted spot (and its zoom), then leaves full-screen.
          assert((await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-focus"]').count()) === 1, 'Focus box expected before Esc');
          await page.keyboard.press('Escape');
          await ctx.waitRaf(page);
          assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0, 'First Esc should clear the focus box');
          assert((await zoomPct()) === 100, `First Esc should reset the zoom, got ${await zoomPct()}%`);
          assert((await studio.getAttribute('data-preview-expanded')) === 'true', 'First Esc must not leave Full-Browser preview while a spot is focused');
          await page.keyboard.press('Escape');
          await ctx.waitRaf(page);
          assert((await studio.getAttribute('data-preview-expanded')) === 'false', 'Esc should leave Full-Browser preview first');

          // User-test R2: at 1280x720, clicking a line further down brings the previews back into view.
          // Shorter window so the summary really scrolls the previews away (precondition checked below).
          await page.setViewportSize({ width: 1280, height: 600 });
          await ctx.waitRaf(page);
          const visibleFrac = () =>
            page.evaluate(() => {
              const c = document.querySelector('[data-testid="bfs-after"] svg')?.getBoundingClientRect();
              const p = document.querySelector('[data-testid="bfs-preview"]')?.getBoundingClientRect();
              if (!c || !p || c.height <= 0) return 0;
              return Math.max(0, Math.min(c.bottom, p.bottom, window.innerHeight) - Math.max(c.top, p.top, 0)) / c.height;
            });
          const lastLine = page.locator('[data-testid^="ailaser-note-zoom-"]').last();
          await page.evaluate(() => {
            const pane = document.querySelector('[data-testid="bfs-preview"]');
            if (pane) pane.scrollTop = pane.scrollHeight;
          });
          await lastLine.scrollIntoViewIfNeeded();
          const beforeClick = await visibleFrac();
          await lastLine.click();
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          const afterVisible = await visibleFrac();
          await shot('ailaser-changes-scroll-back');
          const lastText = await lastLine.innerText();
          const focusInfo = await page.evaluate(() => {
            const r = document.querySelector('[data-testid="bfs-after"] [data-testid="ailaser-chg-focus"]');
            return r ? `${Math.round(Number(r.getAttribute('width')))}x${Math.round(Number(r.getAttribute('height')))}` : 'none';
          });
          assert(focusInfo !== 'none', `Clicking the lowest line should highlight its spot (zoom ${await zoomPct()}%, line "${lastText}")`);
          const inside2 = await focusInside();
          assert(inside2 === 'ok', `Focus box must stay inside the preview (lowest line): ${inside2}`);
          // User-test R4: the "Before" / "After" captions come back into view too, not only the canvas.
          const capsVisible = await page.evaluate(() => {
            const p = document.querySelector('[data-testid="bfs-preview"]')?.getBoundingClientRect();
            const caps = [...document.querySelectorAll('[data-testid="bfs-before"] figcaption, [data-testid="bfs-after"] figcaption')];
            if (!p || caps.length === 0) return 'no captions';
            // Hit-test: a caption tucked under the sticky Prev / Next bar counts as hidden.
            const bad = caps.filter((c) => {
              const r = c.getBoundingClientRect();
              if (r.top < Math.max(p.top, 0) - 1 || r.bottom > Math.min(p.bottom, window.innerHeight) + 1) return true;
              const hit = document.elementFromPoint(r.left + Math.min(8, r.width / 2), r.top + r.height / 2);
              return !hit || !c.contains(hit);
            });
            return bad.length ? `${bad.length} caption(s) hidden` : 'ok';
          });
          assert(capsVisible === 'ok', `Before/After captions must be visible after a summary click: ${capsVisible}`);
          console.log(`[ailaser] lowest line "${lastText.slice(0, 40)}" → zoom ${await zoomPct()}%, focus ${focusInfo}`);
          assert(
            // User-test R3: even a partly cut-off preview (focus box possibly hidden) must come fully into view.
            beforeClick < 0.95 && afterVisible >= 0.98,
            `After preview should be scrolled back into view when a lower line is clicked (visible before ${beforeClick.toFixed(2)}, after ${afterVisible.toFixed(2)})`,
          );
          await page.setViewportSize({ width: 1280, height: 720 });
          await ctx.waitRaf(page);
          await page.keyboard.press('Escape');
          await ctx.waitRaf(page);
          assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0, 'Esc should clear the focus');

          // Council R2: a focus on an older result (options changed → reprocessed) must not swallow Esc.
          await page.locator('[data-testid^="ailaser-note-zoom-"][data-kind="bridge"]').click();
          await ctx.waitRaf(page);
          assert((await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-focus"]').count()) === 1, 'Focus box expected after clicking the bridge line');
          await showSettings();
          const bridgeCountSel2 = page.locator('[data-testid="ailaser-bridge-count"]');
          await bridgeCountSel2.selectOption('1');
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"][data-kind="bridge"]').length === 1, null, { timeout: 8000 });
          assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0, 'Reprocessing must drop the old focus box');
          await page.keyboard.press('Escape');
          const staleConfirm = page.locator('[data-testid="bfs-confirm-discard"]');
          await staleConfirm.waitFor({ state: 'visible', timeout: 3000 });
          // "Keep working": Esc on the question closes it without discarding.
          await page.keyboard.press('Escape');
          await staleConfirm.waitFor({ state: 'detached', timeout: 3000 });
          await bridgeCountSel2.selectOption('2');
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"][data-kind="bridge"]').length === 2, null, { timeout: 8000 });

          // 6. Legend chip hides / shows a category.
          const bridgeChip = page.locator('[data-testid="ailaser-chg-chip-bridge"]');
          await bridgeChip.click();
          await ctx.waitRaf(page);
          assert((await bridgeChip.getAttribute('aria-pressed')) === 'false', 'Bridge chip should toggle off');
          assert((await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"][data-kind="bridge"]').count()) === 0, 'Hidden category must disappear');
          // User-test R4: the count stays readable (a struck "1" read as "4"). UX test R1: nothing is
          // struck through any more (it read as "this change is off") — a hidden category says "not marked".
          const chipDeco = await bridgeChip.evaluate((el) => ({
            label: getComputedStyle(el.querySelector('.ailaser-chg-chip-label')).textDecorationLine,
            count: getComputedStyle(el.querySelector('b')).textDecorationLine,
            own: getComputedStyle(el).textDecorationLine,
            text: el.textContent,
          }));
          assert(!/line-through/.test(chipDeco.label) && !/line-through/.test(chipDeco.count) && !/line-through/.test(chipDeco.own) && /not marked/.test(chipDeco.text),
            `Hidden chip: readable, not struck, says "not marked": ${JSON.stringify(chipDeco)}`);
          await bridgeChip.click();
          await ctx.waitRaf(page);
          assert((await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"][data-kind="bridge"]').count()) === 2, 'Shown category must come back');

          // Council R3: the "Needs attention" line — keep the internal open vein on CUT (an open CUT path).
          const openInside = page.locator('[data-testid="ailaser-open-inside"]');
          await openInside.selectOption('keep-cut');
          const warnBtn = page.locator('[data-testid="ailaser-note-zoom-warn"]');
          await warnBtn.waitFor({ state: 'visible', timeout: 8000 });
          const warnChip = Number((await page.locator('[data-testid="ailaser-chg-chip-warning"] b').innerText()).trim());
          assert(warnChip >= 1, `Warning chip expected for an open CUT path, got ${warnChip}`);
          const warnBadge = await page.locator('[data-testid="ailaser-ready-badge"]').innerText();
          assert(/⚠/.test(warnBadge) && !/✓/.test(warnBadge), `With spots needing attention the badge must warn, got "${warnBadge}"`);
          const warnMarks = await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-mark"][data-kind="warning"]').count();
          assert(warnMarks >= 2, `An open CUT path should be marked at both ends (▲), got ${warnMarks}`);
          await warnBtn.click();
          await ctx.waitRaf(page);
          assert((await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-focus"]').count()) === 1, 'Warning line should highlight its spot');
          assert(/1\/\d/.test(await warnBtn.innerText()), `Warning line should show its position, got "${await warnBtn.innerText()}"`);
          assert(/attention|opmærksomhed/i.test(await page.locator('[data-testid="ailaser-chg-status"]').innerText()), 'Status should announce a needs-attention spot');
          await shot('ailaser-changes-needs-attention');
          // Hiding the warning category also clears its highlighted spot.
          await page.locator('[data-testid="ailaser-chg-chip-warning"]').click();
          await ctx.waitRaf(page);
          assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0, 'Hiding a category should clear its highlighted spot');
          await page.locator('[data-testid="ailaser-chg-chip-warning"]').click();
          await openInside.selectOption('score');
          await page.waitForFunction(() => !document.querySelector('[data-testid="ailaser-note-zoom-warn"]'), null, { timeout: 8000 });
          await page.locator('[data-testid="ailaser-fit-full"]').click();
          await ctx.waitRaf(page);

          // 7. Turning the view off restores the normal CUT/SCORE/ENGRAVE colours (and the classic markers).
          await page.locator('[data-testid="bfs-zoom-reset"]').click();
          await toggle.click();
          await ctx.waitRaf(page);
          assert((await toggle.getAttribute('aria-pressed')) === 'false', 'Toggle should switch off');
          assert((await page.locator('[data-testid="bfs-after"] svg').getAttribute('data-changes')) === null, 'Overlay must be gone when off');
          assert((await page.locator('[data-testid="ailaser-after-bridge"]').count()) === 2, 'Normal bridge markers must return when the overlay is off');
          await toggle.click();
          await ctx.waitRaf(page);

          // 8. No horizontal overflow of the new rows at 1280 and 1920.
          const noOverflow = async () =>
            page.evaluate(() => {
              const pane = document.querySelector('[data-testid="bfs-preview"]')?.getBoundingClientRect();
              const els = [...document.querySelectorAll('[data-testid="ailaser-chg-legend"], [data-testid="ailaser-notes"], [data-testid^="ailaser-note-zoom-"], [data-testid^="ailaser-chg-chip-"]')];
              if (!pane || els.length === 0) return 'missing';
              const bad = els.find((el) => el.getBoundingClientRect().right > pane.right + 1);
              return bad ? `${bad.getAttribute('data-testid')} right=${Math.round(bad.getBoundingClientRect().right)} pane=${Math.round(pane.right)}` : 'ok';
            });
          const o1280 = await noOverflow();
          assert(o1280 === 'ok', `1280 overflow: ${o1280}`);
          await page.setViewportSize({ width: 1920, height: 1080 });
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          const o1920 = await noOverflow();
          assert(o1920 === 'ok', `1920 overflow: ${o1920}`);
          // The studio uses the width of a 1920 × 1080 screen and gives the pictures room;
          // on 1366 × 768 the buttons that finish the work stay in view without scrolling.
          const studioSpace = () =>
            page.evaluate(() => {
              const box = (sel) => {
                const el = document.querySelector(sel);
                if (!el || !el.offsetParent) return null;
                const r = el.getBoundingClientRect();
                return { w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom), right: Math.round(r.right) };
              };
              const preset = document.querySelector('[data-testid="ailaser-preset"]');
              return {
                vw: innerWidth,
                vh: innerHeight,
                modal: box('[data-testid="batch-file-studio"]'),
                canvas: box('.bfs-compare-side .bfs-canvas'),
                buttons: ['bfs-apply-drawing', 'bfs-save'].map((id) => ({ id, box: box(`[data-testid="${id}"]`) })),
                // A select does not scroll, so measure the chosen name against the room it has (arrow ≈ 24 px).
                presetCut: preset
                  ? (() => {
                      const c = document.createElement('canvas').getContext('2d');
                      c.font = getComputedStyle(preset).font;
                      const text = preset.options[preset.selectedIndex]?.text || '';
                      return c.measureText(text).width + 24 > preset.clientWidth;
                    })()
                  : null,
              };
            });
          const wide = await studioSpace();
          assert(wide.modal && wide.modal.w >= 1800, `At 1920 × 1080 the studio must use the width (≥ 1800 px): ${JSON.stringify(wide.modal)}`);
          assert(wide.canvas && wide.canvas.h >= 330, `At 1920 × 1080 the Before/After pictures must be large (≥ 330 px high): ${JSON.stringify(wide.canvas)}`);
          assert(wide.presetCut === false, 'The preset name must not be cut off');
          await page.setViewportSize({ width: 1366, height: 768 });
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          const small = await studioSpace();
          for (const b of small.buttons) {
            assert(b.box, `At 1366 × 768 ${b.id} must be shown`);
            assert(b.box.bottom <= small.vh && b.box.right <= small.vw, `At 1366 × 768 ${b.id} must be in view: ${JSON.stringify(b.box)}`);
          }
          assert(small.buttons.some((b) => b.id === 'bfs-save' && b.box), 'Save must be shown at 1366 × 768');
          await page.setViewportSize({ width: 1920, height: 1080 });
          await ctx.waitRaf(page);
          await ctx.waitRaf(page);
          await shot('ailaser-changes-overview');
          await gapBtn.click();
          await ctx.waitRaf(page);
          await shot('ailaser-changes-zoom-gap');


          // 9. Light theme: theme-aware colours (different, still dashed) — via the real theme toggle.
          const darkRemoved = look.removedStroke;
          // Nothing was saved, so Esc asks "not saved?" — discard via the explicit button.
          const closeStudio = async () => {
            // A highlighted spot takes the first Esc (clears focus + zoom); the next Esc asks to close.
            if ((await page.locator('[data-testid="ailaser-chg-focus"]').count()) > 0) {
              await page.keyboard.press('Escape');
              await ctx.waitRaf(page);
              assert((await page.locator('[data-testid="ailaser-chg-focus"]').count()) === 0, 'Esc should clear the focus before closing');
            }
            await page.keyboard.press('Escape');
            const confirm = page.locator('[data-testid="bfs-confirm-discard"]');
            await confirm.waitFor({ state: 'visible', timeout: 3000 });
            await confirm.click();
            await studio.waitFor({ state: 'detached', timeout: 4000 });
          };
          await closeStudio();
          const themeToggle = page.getByTitle('Toggle Dark/Light Canvas Theme');
          await themeToggle.click();
          await ctx.waitRaf(page);
          await openWithDemo();
          const lightRemoved = await page.evaluate(() => {
            const el = document.querySelector('[data-testid="bfs-after"] [data-testid="ailaser-chg-removed"]');
            return el ? getComputedStyle(el).stroke : '';
          });
          assert(lightRemoved && lightRemoved !== darkRemoved, `Light theme must use its own change colours (dark ${darkRemoved}, light ${lightRemoved})`);
          // Council R3: unchanged geometry must stay readable for orientation (≥ 3:1 against the canvas).
          const baseContrast = await measureBaseContrast();
          assert(baseContrast >= 3, `Unchanged geometry contrast in light theme should be >= 3:1, got ${baseContrast.toFixed(2)}`);
          await shot('ailaser-changes-light');
          // On the demo file smoothing is one change among many → it starts hidden.
          assert((await page.locator('[data-testid="ailaser-chg-chip-smoothed"]').getAttribute('aria-pressed')) === 'false', 'Smoothed starts hidden next to real fixes');
          // Council R5 (fresh studio, default categories): when smoothing is the ONLY change, it is shown (else After looks unchanged — the original report).
          await page.locator('[data-testid="bfs-file-input"]').setInputFiles({
            name: 'SmoothOnly.ai',
            mimeType: 'application/illustrator',
            buffer: buildSyntheticComplexAi('Art', { smoothOnly: true }),
          });
          const smoothChip = page.locator('[data-testid="ailaser-chg-chip-smoothed"]');
          // The new file is added as the 2nd row; open it like a user (Next ▶).
          await page.waitForFunction(() => /\d\s*\/\s*2\b/.test(document.querySelector('[data-testid="bfs-preview"]')?.textContent || ''), null, { timeout: 8000 });
          await page.locator('[data-testid="bfs-next"]').click();
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="ailaser-chg-chip-smoothed"]') &&
              !document.querySelector('[data-testid="ailaser-chg-chip-removed"]') &&
              !document.querySelector('[data-testid="ailaser-chg-chip-closed"]'),
            null,
            { timeout: 8000 },
          ).catch(async () => {
            const why = await page.evaluate(() => ({
              legend: document.querySelector('[data-testid="ailaser-chg-legend"]')?.textContent,
              title: document.querySelector('[data-testid="bfs-preview"]')?.textContent?.slice(0, 120),
            }));
            throw new Error(`Smoothing-only file not shown: ${JSON.stringify(why)}`);
          });
          await ctx.waitRaf(page);
          assert((await smoothChip.getAttribute('aria-pressed')) === 'true', 'Smoothing-only file: the Smoothed chip must start shown');
          assert(
            (await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-path"][data-chg="smoothed"]').count()) >= 1,
            'Smoothing-only file: smoothed paths must be highlighted in After',
          );
          await shot('ailaser-changes-smooth-only');
          await smoothChip.click();
          await ctx.waitRaf(page);
          assert((await smoothChip.getAttribute('aria-pressed')) === 'false', 'Smoothed chip must hide on click');
          assert(
            (await page.locator('[data-testid="bfs-after"] [data-testid="ailaser-chg-path"][data-chg="smoothed"]').count()) === 0,
            'Hidden smoothed paths must disappear',
          );
          // Council R6: the badge follows the same rule as the file-list status (import + cleanup warnings).
          const badgeVsRow = () =>
            page.evaluate(() => ({
              badge: document.querySelector('[data-testid="ailaser-ready-badge"]')?.textContent || '',
              status: document.querySelector('[data-testid="bfs-row"][aria-selected="true"]')?.getAttribute('data-status') || '',
            }));
          const bv1 = await badgeVsRow();
          assert(bv1.status && (bv1.status === 'warning') === !/✓/.test(bv1.badge), `Badge must match the row status: ${JSON.stringify(bv1)}`);
          // Council R6: smoothing + a warning (▲ is not a geometry change) still shows the smoothed paths, on a new file
          // (the hide-click on the previous file does not carry over).
          const openInsideL = page.locator('[data-testid="ailaser-open-inside"]');
          await openInsideL.selectOption('keep-cut');
          await page.locator('[data-testid="bfs-file-input"]').setInputFiles({
            name: 'SmoothWarn.ai',
            mimeType: 'application/illustrator',
            buffer: buildSyntheticComplexAi('Art', { smoothOnly: true, smoothOpen: true }),
          });
          await page.waitForFunction(() => /\d\s*\/\s*3\b/.test(document.querySelector('[data-testid="bfs-preview"]')?.textContent || ''), null, { timeout: 8000 });
          await page.locator('[data-testid="bfs-next"]').click();
          await page.waitForFunction(
            () => /SmoothWarn/.test(document.querySelector('[data-testid="bfs-preview"]')?.textContent || '') && document.querySelector('[data-testid="ailaser-chg-chip-warning"]'),
            null,
            { timeout: 8000 },
          );
          await ctx.waitRaf(page);
          assert((await smoothChip.getAttribute('aria-pressed')) === 'true', 'Smoothing + warning: the Smoothed chip must start shown on a new file');
          const bv2 = await badgeVsRow();
          assert(bv2.status === 'warning' && /⚠/.test(bv2.badge) && !/✓/.test(bv2.badge), `Warning file: badge must warn like the row: ${JSON.stringify(bv2)}`);
          await shot('ailaser-changes-smooth-warn');
          await openInsideL.selectOption('score');
          // Move keyboard focus off the dropdown (Esc on an open select belongs to the select) — like a user clicking Fit full.
          await page.locator('[data-testid="ailaser-fit-full"]').click();
          await ctx.waitRaf(page);
          await closeStudio();
          await themeToggle.click();
          await page.setViewportSize({ width: 1280, height: 720 });
          await ctx.waitRaf(page);
          return `Show changes: counts ${JSON.stringify(counts)}, role-coloured base under coloured changes, dashed removed path, zoom ${z1}% centred on micro-gap (Before/After synced), cycle 1/2→2/2, Enter, chip hide/show, toggle off restores roles, no overflow at 1280/1920, light theme colours`;
        },
      );

      await ctx.recordStep(
        'AILASER Hold Inner Islands via Neighbours (laser-broer-indre-oeer)',
        'Tools -> Illustrator -> Laser -> drop InnerIslands.svg -> Islands 12->0 -> click "Hold inner islands via neighbours" off (12->2, warning) -> on again (12->0) -> Esc',
        'AILASER',
        async () => {
          await ctx.clickRibbonTab(page, 'Tools');
          await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
          const studio = page.locator('[data-testid="batch-file-studio"]');
          await studio.waitFor({ state: 'visible', timeout: 5000 });
          await page.locator('[data-testid="bfs-file-input"]').setInputFiles({
            name: 'InnerIslands.svg',
            mimeType: 'image/svg+xml',
            buffer: buildInnerIslandsSvg(),
          });
          await page.locator('[data-testid="ailaser-ready-badge"]').waitFor({ state: 'visible', timeout: 15000 });
          await ctx.waitRaf(page);
          const islandsText = async () => {
            const t = await page.locator('[data-testid="ailaser-scorebar"]').innerText();
            return (/(?:Loose parts|Løse dele):\s*(\d+)→(\d+)/.exec(t) || []).slice(1).map(Number);
          };
          const waitIslands = async (after) => {
            await page.waitForFunction(
              (want) => /(?:Loose parts|Løse dele):\s*\d+→(\d+)/.exec(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent || '')?.[1] === String(want),
              after,
              { timeout: 15000 },
            );
          };
          await showSettings();
          const hold = page.locator('[data-testid="ailaser-hold-inner-islands"]');
          assert((await hold.count()) === 1, 'Missing "Hold inner islands via neighbours" checkbox next to the bridge options');
          assert(await hold.isChecked(), '"Hold inner islands via neighbours" must be on by default (Auto preset)');
          const label = page.locator('label', { has: hold });
          const labelText = (await label.innerText()).trim();
          assert(/Hold inner islands via neighbours|Hold indre øer via naboøer/.test(labelText), `Unexpected checkbox label "${labelText}"`);
          const box = await label.boundingBox();
          const sBox = await studio.boundingBox();
          assert(box && sBox && box.x >= sBox.x && box.x + box.width <= sBox.x + sBox.width + 1 && box.y + box.height <= sBox.y + sBox.height + 1, `Checkbox label clipped at 1280: ${JSON.stringify({ box, sBox })}`);
          // bank-f-051-01: a visible explanation on the spot says when the option changes anything (not only a hover title).
          const hint = page.locator('[data-testid="ailaser-hold-inner-islands-hint"]');
          assert(await hint.isVisible(), 'Missing the visible explanation next to "Hold inner islands via neighbours"');
          const hintText = (await hint.innerText()).trim();
          assert(
            /Only for islands that cannot reach the edge of the hole, such as the middle of a grid\.|Kun for øer, der ikke kan nå hullets kant, fx midten af et gitter\./.test(hintText),
            `Unexpected explanation "${hintText}"`,
          );
          assert((await hold.getAttribute('aria-describedby')) === (await hint.getAttribute('id')), 'The checkbox must be described by the visible explanation');
          const hBox = await hint.boundingBox();
          assert(hBox && sBox && hBox.x >= sBox.x && hBox.x + hBox.width <= sBox.x + sBox.width + 1 && hBox.y + hBox.height <= sBox.y + sBox.height + 1, `Explanation clipped at 1280: ${JSON.stringify({ hBox, sBox })}`);
          assert(await hint.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Explanation text is cut off');
          // Next to the checkbox: same row, just to its right (not wrapped onto another row of the settings).
          assert(
            Math.abs(hBox.y + hBox.height / 2 - (box.y + box.height / 2)) <= 4 && hBox.x >= box.x + box.width - 1 && hBox.x - (box.x + box.width) <= 16,
            `Explanation is not next to the checkbox: ${JSON.stringify({ hBox, box })}`,
          );
          await waitIslands(0);
          const [before, onAfter] = await islandsText();
          assert(before >= 12 && onAfter === 0, `With the option on every island must be held, got Loose parts ${before}->${onAfter}`);
          // Mouse: switch it off, the two middle islands are loose again (beta.35 behaviour) and the warning says so.
          await label.click();
          await page.waitForFunction(() => {
            const m = /(?:Loose parts|Løse dele):\s*\d+→(\d+)/.exec(document.querySelector('[data-testid="ailaser-scorebar"]')?.textContent || '');
            return m && Number(m[1]) > 0;
          }, null, { timeout: 15000 });
          const [, offAfter] = await islandsText();
          assert(!(await hold.isChecked()) && offAfter > 0, `Option off: expected loose islands again, got ${offAfter}`);
          const offText = await studio.innerText();
          assert(/could not be held by the automatic stencil bridges|holdes ikke af de automatiske stensil-broer/.test(offText), 'Option off: expected the "not held by the stencil bridges" warning');
          // laser-broer-optaelling: "bridged" counts only the held islands (before − loose), never every island.
          const scoreOff = await page.locator('[data-testid="ailaser-scorebar"]').innerText();
          const bridgedOff = Number((/(?:Loose parts|Løse dele):\s*\d+→\d+\s*\((\d+)/.exec(scoreOff) || [])[1]);
          assert(bridgedOff === before - offAfter, `Option off: expected "(${before - offAfter} held by bridges)", got "${scoreOff.replace(/\s+/g, ' ')}"`);
          assert(
            new RegExp(`(?:to hold|til) ${before - offAfter} (?:floating inner islands|løse indre øer)\\.`).test(offText),
            `Option off: the bridge note must say it holds ${before - offAfter} islands`,
          );
          await label.click();
          await waitIslands(0);
          assert(await hold.isChecked(), 'Option should be on again after the second click');
          await page.keyboard.press('Escape');
          const confirm = page.locator('[data-testid="bfs-confirm-discard"]');
          if (await confirm.isVisible().catch(() => false)) await confirm.click();
          else {
            await confirm.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
            if (await confirm.isVisible().catch(() => false)) await confirm.click();
          }
          await studio.waitFor({ state: 'detached', timeout: 5000 });
          return `Inner islands: on by default ${before}->0, click off ${before}->${offAfter} (${before - offAfter} bridged) with warning, click on ${before}->0, label and visible explanation inside the dialog at 1280, Esc closes`;
        },
      );

      await ctx.recordStep('AILASER Noun-First Apply to Drawing, Visible Pixels & 1-Step Undo', 'AIIMPORT -> Tools -> Illustrator -> Laser -> Apply -> Ctrl+Z', 'AILASER / UNDO', async () => {
        await page.locator('[data-testid="ai-import-input"]').setInputFiles({
          name: 'StencilPlaque.ai',
          mimeType: 'application/illustrator',
          buffer: aiBuf1,
        });
        await page.waitForFunction(
          () => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).some((l) => /AIIMPORT:\s*Imported\s+"StencilPlaque\.ai"/i.test(l)),
          null,
          { timeout: 6000 },
        );
        await ctx.waitRaf(page);
        const beforeDoc = await ctx.getActiveDoc(page);
        const beforeCount = beforeDoc.entities.length;
        assert(beforeCount >= 6, `Expected >= 6 imported entities, got ${beforeCount}`);

        await ctx.clickRibbonTab(page, 'Tools');
        await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
        const studio = page.locator('[data-testid="batch-file-studio"]');
        await studio.waitFor({ state: 'visible', timeout: 5000 });
        await page.locator('[data-testid="ailaser-ready-badge"]').waitFor({ state: 'visible', timeout: 8000 });

        const applyBtn = page.locator('[data-testid="bfs-apply-drawing"]');
        assert(await applyBtn.isEnabled(), 'Expected Apply to Drawing enabled for open drawing');
        await applyBtn.click();
        await studio.waitFor({ state: 'detached', timeout: 5000 });
        await ctx.waitRaf(page);
        await ctx.waitRaf(page);

        const afterDoc = await ctx.getActiveDoc(page);
        const layerNames = afterDoc.layers.map((l) => l.name);
        assert(layerNames.includes('CUT') && layerNames.includes('SCORE') && layerNames.includes('ENGRAVE'), `Expected CUT/SCORE/ENGRAVE layers after Apply, got [${layerNames.join(', ')}]`);
        assert(afterDoc.entities.some((e) => e.layer === 'CUT') && afterDoc.entities.some((e) => e.layer === 'SCORE'), 'Expected entities on both CUT and SCORE layers');

        // Confirm visible rendered geometry on canvas after Apply + auto zoom
        const nonBgPixels = await page.evaluate(() => {
          const c = document.querySelector('[data-testid="cad-viewport"] canvas');
          if (!c) return 0;
          const ctx2d = c.getContext('2d');
          if (!ctx2d) return 0;
          const data = ctx2d.getImageData(0, 0, c.width, c.height).data;
          const bgR = data[0], bgG = data[1], bgB = data[2];
          let diff = 0;
          for (let i = 0; i < data.length; i += 16) {
            if (Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB) > 25) diff++;
          }
          return diff;
        });
        assert(nonBgPixels > 50, `Expected visible rendered geometry after AILASER Apply, got ${nonBgPixels} pixels`);

        // Single Undo (Ctrl+Z) restores pre-AILASER drawing cleanly, and Redo (Ctrl+Y) re-applies
        await page.keyboard.press('Control+z');
        await page.waitForFunction(
          (expected) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === expected,
          beforeCount,
          { timeout: 5000 },
        );
        const undoneDoc = await ctx.getActiveDoc(page);
        assert(undoneDoc.entities.length === beforeCount, `Expected 1-step Undo to restore ${beforeCount} entities, got ${undoneDoc.entities.length}`);
        await page.keyboard.press('Control+y');
        await page.waitForFunction(
          (expected) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === expected,
          afterDoc.entities.length,
          { timeout: 5000 },
        );
        return `Applied AILASER to open drawing (CUT + SCORE + ENGRAVE, ${nonBgPixels} visible pixels) and verified 1-step Ctrl+Z Undo & Ctrl+Y Redo`;
      });

      // kontrol-foer-eksport-laser-01: the Pre-Export Check finds the double path by the Laser Studio rules, and its
      // button opens Laser Studio on the drawing; with a 3 mm sheet the two Ø1.5 holes are a warning and are kept.
      await ctx.recordStep('Pre-Export Check → Clean up in Laser Studio: double path, holes under the sheet thickness', 'PREEXPORTAUDIT -> Double paths -> Clean up in Laser Studio… -> Sheet thickness 3', 'PREEXPORTAUDIT / AILASER', async () => {
        const fx = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const b = { color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: -1, ltscale: 1, visible: true, layer: 'KONTUR' };
        const ln = (id, x1, y1, x2, y2) => ({ ...b, id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
        fx.document.name = 'Plate with a double edge';
        fx.document.activeSpace = 'model';
        fx.document.settings.units = 'mm';
        fx.document.layers = [...fx.document.layers.filter((l) => l.name !== 'KONTUR'), { name: 'KONTUR', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true }];
        fx.document.entities = [
          ln('p1', 0, 0, 120, 0), ln('p2', 120, 0, 120, 60), ln('p3', 120, 60, 0, 60), ln('p4', 0, 60, 0, 0), ln('p5', 30, 0, 90, 0),
          { ...b, id: 'h1', type: 'circle', center: { x: 30, y: 30 }, radius: 0.75 },
          { ...b, id: 'h2', type: 'circle', center: { x: 90, y: 30 }, radius: 0.75 },
        ];
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Plate with a double edge.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fx)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Plate with a double edge', null, { timeout: 5000 });
        await ctx.submitCli(page, 'PREEXPORTAUDIT');
        const row = page.getByTestId('preflight-doublePaths');
        await row.waitFor({ state: 'visible', timeout: 4000 });
        assert((await row.locator('.preflight-badge').innerText()).trim() === '1', `Expected 1 double path, got ${await row.innerText()}`);
        await page.getByTestId('preflight-action-doublePaths').click();
        const studio = page.locator('[data-testid="batch-file-studio"]');
        await studio.waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('ailaser-file-check').waitFor({ state: 'visible', timeout: 8000 });
        const fileCheck = (await page.getByTestId('ailaser-file-check').innerText()).replace(/\s+/g, ' ');
        assert(/0 loose line ends · 0 small gaps · 1 doubled lines/.test(fileCheck), `Laser Studio does not show the same findings as the check: ${fileCheck}`);
        await showSettings();
        const thick = page.getByTestId('ailaser-sheet-thickness');
        await thick.fill('3');
        await thick.press('Enter');
        const holes = page.getByTestId('ailaser-small-holes');
        await holes.waitFor({ state: 'visible', timeout: 8000 });
        const words = (await holes.innerText()).replace(/\s+/g, ' ');
        assert(/2 holes are smaller than the 3 mm sheet thickness \(Ø1\.5 mm\)/.test(words), `Missing the small-hole warning: ${words}`);
        assert(/check warnings/.test(await page.getByTestId('ailaser-ready-badge').innerText()), 'The badge still says ready without a warning');
        assert(/\b3 CUT\b/.test(await page.getByTestId('ailaser-scorebar').innerText()), 'The plate and both holes must still be cut (3 CUT)');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Discard & Close' }).click();
        await studio.waitFor({ state: 'hidden', timeout: 4000 });
        return `${fileCheck} · ${words.slice(0, 90)}`;
      });

      // The tool is called Laser Studio (ailaser-ukendt-lag-01; before: Illustrator → Laser, and before that AI → Laser,
      // which was read as artificial intelligence). In every UI language the Tools button has the same name as the
      // Pre-Export Check's »Clean up in Laser Studio…«, never AI/IA/YZ → or Illustrator →, its tooltip names DXF, and it
      // is not cut off at 1280x720; the studio title follows. Set AILASER_NAME_REVIEW_DIR to keep one screenshot per language.
      await ctx.recordStep('Laser Studio name in 13 languages', 'Status bar -> language -> Tools tab (1280x720) -> Laser Studio -> title -> Esc', 'AILASER', async () => {
        const LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
        const OLD_NAME = /(^|[^A-Za-z])(AI|IA|YZ)\s*(→|->)/;
        const shotsDir = process.env.AILASER_NAME_REVIEW_DIR;
        const pickLanguage = async (code) => {
          const tag = code === 'zh' ? 'zh-Hans' : code;
          const toggle = page.getByTestId('lang-toggle-btn');
          if (await page.locator('html').getAttribute('lang') !== tag) {
            await toggle.click();
            await page.getByTestId('lang-opt-' + code).click();
          }
          await page.waitForFunction(t => document.documentElement.lang === t, tag, { timeout: 3000 });
        };
        const seen = [];
        try {
          for (const lang of LANGS) {
            await pickLanguage(lang);
            // The tab name is translated, so open it by its stable id.
            await page.locator('.ribbon-tab-btn[data-ribbon-tab="tools"]').first().click();
            await ctx.waitRaf(page);
            await ctx.waitRaf(page);
            const r = await page.locator('.cad-ribbon-strip').evaluate((strip) => {
              const b = strip.querySelector('.cad-tool-btn[data-ribbon-cmd="AILASER"]');
              if (!b) return { missing: true };
              const box = strip.getBoundingClientRect();
              const t = b.getBoundingClientRect();
              const bad = [];
              if (t.left < box.left - 0.5 || t.right > box.right + 0.5 || t.top < box.top - 0.5 || t.bottom > box.top + strip.clientHeight + 0.5) bad.push('outside the strip');
              else if (!b.contains(document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2))) bad.push('covered');
              for (const n of [b, ...b.querySelectorAll('*')]) {
                const cs = getComputedStyle(n);
                if (n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0 && cs.overflowX !== 'visible') bad.push(`cut off (${n.scrollWidth}>${n.clientWidth}px)`);
                if (n.scrollHeight > n.clientHeight + 1 && n.clientHeight > 0 && cs.overflowY !== 'visible') bad.push(`cut off vertically (${n.scrollHeight}>${n.clientHeight}px)`);
                if (cs.textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth + 1) bad.push('ellipsis');
              }
              return { text: (b.textContent || '').trim().replace(/\s+/g, ' '), title: b.getAttribute('title') || '', bad };
            });
            assert(!r.missing, `${lang}: Tools has no AILASER button`);
            assert(r.text.length > 0 && !OLD_NAME.test(r.text) && !/Illustrator\s*→/.test(r.text), `${lang}: button label should be the studio name, got "${r.text}"`);
            assert(r.title.startsWith(r.text) && /DXF/.test(r.title) && !OLD_NAME.test(r.title), `${lang}: tooltip should start with "${r.text}" and name DXF, got "${r.title.slice(0, 80)}"`);
            assert(r.bad.length === 0, `${lang}: "${r.text}" ${r.bad.join('; ')}`);
            if (shotsDir) {
              fs.mkdirSync(shotsDir, { recursive: true });
              await page.screenshot({ path: path.join(shotsDir, `tools-${lang}-1280x720.png`), clip: { x: 0, y: 0, width: 1280, height: 200 } });
            }
            if (['en', 'da', 'de'].includes(lang)) {
              await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
              const studio = page.locator('[data-testid="batch-file-studio"]');
              await studio.waitFor({ state: 'visible', timeout: 5000 });
              const title = (await studio.locator('.bfs-header h3').innerText()).trim();
              assert(title === r.text && !OLD_NAME.test(title), `${lang}: studio title "${title}" = button "${r.text}"`);
              await page.keyboard.press('Escape');
              await studio.waitFor({ state: 'hidden', timeout: 4000 });
              seen.push(`${lang} "${r.text}" / "${title}"`);
            } else {
              seen.push(`${lang} "${r.text}"`);
            }
          }
        } finally {
          await pickLanguage('en');
        }
        return seen.join(' · ');
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Uncaught errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }

    // ---------------- Core (Preview OFF) ----------------
    // Laser-Heal is held back in this release: no plan, no rules, no LASERHEAL and no Output entry. Laser Studio keeps
    // its own settings and Apply.
    const core = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    try {
      const cp = core.page;
      await ctx.startBlankViaRibbon(cp);
      await ctx.recordStep(
        'Core (Preview off): Laser Studio without Laser-Heal; LASERHEAL is unknown',
        'Preview off -> Output (no Laser-Heal button) -> type LASERHEAL (unknown command) -> Tools -> Illustrator -> Laser -> drop SVG -> no plan, own gap/tolerance/bridge settings -> Apply to Drawing -> Ctrl+Z',
        'AILASER (Core)',
        async () => {
          await ctx.clickRibbonTab(cp, 'Output');
          assert((await cp.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="LASERHEAL"]').count()) === 0, 'Core: no Laser-Heal button on Output');
          // ailaser-ukendt-lag-01: Laser Studio is also on Output, under Parts, Laser & Nesting, in Core too.
          assert((await cp.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').count()) === 1, 'Core: Output has one Laser Studio button');
          const coreGroup = await cp.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().evaluate((b) =>
            b.closest('.ribbon-group')?.querySelector('.ribbon-group-title')?.textContent?.trim() ?? '');
          assert(coreGroup === 'Parts, Laser & Nesting', `Core: Laser Studio sits under Parts, Laser & Nesting, got "${coreGroup}"`);
          await ctx.submitCli(cp, 'LASERHEAL');
          await cp.waitForFunction(
            () => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).some((l) => /unknown command/i.test(l) && /LASERHEAL/.test(l)),
            null,
            { timeout: 5000 },
          );
          assert((await cp.locator('[data-testid="preview-gate-enable-btn"]').count()) === 0, 'Core: LASERHEAL must not offer Preview');
          assert((await cp.locator('[data-testid="batch-file-studio"]').count()) === 0, 'Core: LASERHEAL must not open the studio');

          await ctx.clickRibbonTab(cp, 'Tools');
          await cp.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
          const studio = cp.locator('[data-testid="batch-file-studio"]');
          await studio.waitFor({ state: 'visible', timeout: 5000 });
          await cp.locator('[data-testid="bfs-file-input"]').setInputFiles({
            name: 'plate-demo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(UNTIDY_PLATE_SVG, 'utf8'),
          });
          await cp.locator('[data-testid="ailaser-ready-badge"]').waitFor({ state: 'visible', timeout: 8000 });
          assert((await cp.locator('[data-testid="ailaser-heal"]').count()) === 0, 'Core: no Laser-Heal plan in the studio');
          const studioText = await studio.innerText();
          const healAt = studioText.search(/Laser-Heal/i);
          assert(healAt < 0, `Core: the studio never names Laser-Heal: "…${studioText.slice(Math.max(0, healAt - 80), healAt + 80)}…"`);
          // The Core settings are back where they were: gap, curve tolerance, bridge width, remove duplicates.
          await showSettings(cp);
          for (const id of ['ailaser-close-gap', 'ailaser-curve-tol', 'ailaser-bridge-width', 'ailaser-remove-dups']) {
            assert((await cp.locator(`[data-testid="${id}"]`).count()) === 1, `Core setting ${id} missing`);
          }
          const apply = cp.locator('[data-testid="bfs-apply-drawing"]');
          assert(await apply.isVisible() && await apply.isEnabled() && /Apply to Drawing/.test(await apply.innerText()), 'Core: footer Apply to Drawing is the commit button');
          const undo0 = await cp.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
          await apply.click();
          await studio.waitFor({ state: 'detached', timeout: 5000 });
          await ctx.waitRaf(cp);
          const applied = await ctx.getActiveDoc(cp);
          assert(applied.entities.some((e) => e.layer === 'CUT'), 'Core Apply adds CUT geometry');
          // No Laser-Heal rule ran: the three 0.3 mm micro-holes are still there (Laser-Heal would delete them).
          const tiny = applied.entities.filter((e) => e.type === 'circle' && e.radius < 0.2).length;
          assert(tiny === 3, `Core: micro-holes must stay without Laser-Heal (found ${tiny})`);
          assert((await cp.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth)) === undo0 + 1, 'Core Apply is one Undo step');
          await cp.keyboard.press('Control+z');
          await cp.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 5000 });
          return `Core: Output has Laser Studio and no Laser-Heal button, LASERHEAL is unknown, studio without plan (own gap/tolerance/bridge/duplicates settings), Apply to Drawing keeps ${tiny} micro-holes, 1-step Ctrl+Z`;
        },
      );
      assert(core.guards.telemetry.pageErrors.length === 0 && core.guards.telemetry.consoleErrors.length === 0, `Core: uncaught errors: ${JSON.stringify(core.guards.telemetry).slice(0, 400)}`);
    } finally {
      await core.context.close();
    }
  },
};
