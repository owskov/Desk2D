// Suite 08 · 8.G[ai_laser_studio] — AI -> Laser Studio (AILASER) L3 browser workflow on 100% synthetic .ai files.
// Verifies Core UI discoverability (Tools -> AI -> Laser), verb-first (blank drawing + zero dead-end),
// multi-file complex .ai batch upload, live before/after SVG previews, problem scoreboard (Open, Crossings,
// Floating Islands -> 0), stencil bridge markers, per-layer role override, 1-click DXF R12 & SVG 1:1 mm ZIP export
// verified on disk, noun-first Apply to Drawing with visible canvas pixels & 1-step Undo, and Escape close.
import fs from 'node:fs';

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

function buildSyntheticComplexAi(label = 'Art') {
  const MM_TO_PT = 72 / 25.4;
  const pt = (mm) => (mm * MM_TO_PT).toFixed(4);
  const stream = [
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

export default {
  id: 'ai_laser_studio',
  title: 'AI -> Laser Studio (AILASER): Complex .ai Auto Repair, Stencil Bridges, Layer Roles, DXF/SVG Export & Apply/Undo',
  commands: ['AILASER'],
  async run(ctx) {
    const { context, page, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: true });
    const assert = ctx.assert;
    try {
      await ctx.startBlankViaRibbon(page);
      const aiBuf1 = buildSyntheticComplexAi('Art');
      const aiBuf2 = buildSyntheticComplexAi('Body');

      await ctx.recordStep('AILASER Verb-First Open & Complex .ai Batch Auto-Prep', 'Tools -> AI -> Laser (blank 1280x720) -> drop 2 .ai -> presets, Slider layout, direct & ZIP export, Apply', 'AILASER', async () => {
        await ctx.clickRibbonTab(page, 'Tools');
        const btn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first();
        assert((await btn.count()) === 1, 'Tools tab missing AILASER button when Preview features are enabled');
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

        const badgeText = await page.locator('[data-testid="ailaser-ready-badge"]').innerText();
        assert(/laser-ready|laserklar/i.test(badgeText), `Expected laser-ready badge, got "${badgeText}"`);

        const scoreText = await page.locator('[data-testid="ailaser-scorebar"]').innerText();
        assert(/Open:\s*1→0|Åbne:\s*1→0/i.test(scoreText), `Expected Open 1->0 in scoreboard, got "${scoreText}"`);
        assert(/Crossings:\s*1→0|Kryds:\s*1→0/i.test(scoreText), `Expected Crossings 1->0 in scoreboard, got "${scoreText}"`);
        assert(/Islands:\s*1→0|Øer:\s*1→0/i.test(scoreText), `Expected Islands 1->0 in scoreboard, got "${scoreText}"`);
        assert((await page.locator('[data-testid="ailaser-after-bridge"]').count()) === 2, 'Expected 2 teal stencil bridge markers in after preview by default');
        // Toggle Bridge Count 2 -> 1 -> 2 and verify live bridge marker count updates
        const bridgeCountSel = page.locator('[data-testid="ailaser-bridge-count"]');
        assert((await bridgeCountSel.count()) === 1, 'Missing Bridge Count (1/2) UI selector');
        await bridgeCountSel.selectOption('1');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="ailaser-after-bridge"]').length === 1,
          null,
          { timeout: 5000 },
        );
        await bridgeCountSel.selectOption('2');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="ailaser-after-bridge"]').length === 2,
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
        await page.locator('[data-testid="bfs-include"]').nth(1).uncheck();
        await ctx.waitRaf(page);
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

        // Verb-first Apply to Drawing works directly on uploaded .ai file!
        const applyBtnVerb = page.locator('[data-testid="bfs-apply-drawing"]');
        assert(await applyBtnVerb.isVisible() && await applyBtnVerb.isEnabled(), 'Expected Apply to Drawing visible & enabled for uploaded .ai file in verb-first mode');
        await applyBtnVerb.click();
        await ctx.waitRaf(page);
        const afterVerbApplyDoc = await ctx.getActiveDoc(page);
        assert(afterVerbApplyDoc.entities.some((e) => e.layer === 'CUT'), 'Verb-first Apply on uploaded .ai did not add CUT entities to blank drawing');

        // Close studio cleanly via Escape and undo verb-first apply back to clean drawing
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await page.keyboard.press('Control+z');
        await ctx.waitRaf(page);
        return `Verb-first 1280x720 AILASER verified role="dialog", zero Slider clipping, presets (Cut Only + Exact Curves->R2000), direct single-file SVG without Report, DXF R12 ZIP & verb-first Apply+Undo`;
      });

      await ctx.recordStep('AILASER Noun-First Apply to Drawing, Visible Pixels & 1-Step Undo', 'AIIMPORT -> Tools -> AI -> Laser -> Apply -> Ctrl+Z', 'AILASER / UNDO', async () => {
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

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Uncaught errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
