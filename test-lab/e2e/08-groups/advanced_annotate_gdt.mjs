/**
 * Suite 08 group section (8.G) for the preview group `advanced_annotate_gdt` (Tables, GD&T, Fields & Styles).
 * Covers every command of the group with the 08-groups/README.md contract (Ribbon button, verb-first,
 * noun-first, canvas placement, correct outcome, actionable errors, Esc/Undo). Test cases follow the
 * checklist (section 6) of the group's internal review report.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const COMMANDS = [
  'TABLE', 'DATALINK', 'TOLERANCE', 'FIELD', 'ARCTEXT', 'SECTIONSTYLE',
  'QDIM', 'DIMJOGGED', 'DIMSPACE', 'DIMBREAK', 'DIMINSPECT', 'MLEADERALIGN',
  'CANNOSCALE', 'DIMAUTOSPACE', 'TCOUNT', 'WORKSHEET', 'STROKEFONT',
];

/** `mode` = 'SELECT' waits for the verb-first pick step (step -1). */
async function waitForCommand(page, name, mode) {
  await page.waitForFunction(
    ([n, m]) => {
      const c = window.__DESK2D_TEST__.getStateSummary().activeCommand;
      return c?.name === n && (!m || c.step === -1);
    },
    [name, mode],
    { timeout: 4000 },
  );
}

/** Wait for an active-command condition; on timeout, report the actual command and the last log lines. */
async function waitForState(page, fn, arg, what) {
  try {
    await page.waitForFunction(fn, arg, { timeout: 4000 });
  } catch {
    const st = await page.evaluate(() => {
      const s = window.__DESK2D_TEST__.getStateSummary();
      return { cmd: s.activeCommand, sel: s.selectionIds.length, logs: s.lastLogs.slice(-3) };
    });
    throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(st)}`);
  }
}

async function waitForNoCommand(page) {
  await waitForState(page, () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, 'the command to finish');
}

async function waitForNoModal(page) {
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
}

async function clickChip(page, label) {
  await page.locator('.cli-opt-chip', { hasText: label }).first().click({ timeout: 5000 });
}

async function runWorkflow(ctx, page) {
  const { assert, submitCli, startBlankViaRibbon, getActiveDoc, worldToPagePoint, waitForMeasuredCanvas, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
  const evidenceDir = process.env.ANNOTATE_REVIEW_DIR;
  const screenshot = async (label) => {
    if (!evidenceDir) return;
    await fs.mkdir(evidenceDir, { recursive: true });
    await page.screenshot({ path: path.join(evidenceDir, `${page.viewportSize().width}-${label.replace(/[^\w-]+/g, '-')}.png`) });
  };
  const recordStep = (label, entry, mode, action) => ctx.recordStep(label, entry, mode, async () => {
    const result = await action();
    await screenshot(label);
    return result;
  });
  const watchRenderedText = () => page.evaluate(() => {
    window.annotateDrawnText = [];
    window.annotateFrameText = { scene: [], overlay: [] };
    const patchCanvas = (canvas, kind) => {
      const ctx = canvas.getContext('2d');
      if (!ctx || ctx.__annotateTextPatched) return;
      ctx.__annotateTextPatched = true;
      const clearRect = ctx.clearRect.bind(ctx);
      ctx.clearRect = (x, y, w, h) => {
        const rect = canvas.getBoundingClientRect();
        if (w >= rect.width - 1 && h >= rect.height - 1) window.annotateFrameText[kind] = [];
        clearRect(x, y, w, h);
      };
      const fillRect = ctx.fillRect.bind(ctx);
      ctx.fillRect = (x, y, w, h) => {
        const rect = canvas.getBoundingClientRect();
        if (kind === 'scene' && w >= rect.width - 1 && h >= rect.height - 1) window.annotateFrameText.scene = [];
        fillRect(x, y, w, h);
      };
      const fillText = ctx.fillText.bind(ctx);
      ctx.fillText = (text, x = 0, y = 0, ...rest) => {
        const label = String(text);
        const rect = canvas.getBoundingClientRect();
        const m = ctx.getTransform();
        const sx = canvas.width > 0 ? rect.width / canvas.width : 1;
        const sy = canvas.height > 0 ? rect.height / canvas.height : 1;
        const tm = ctx.measureText(label);
        const lx0 = -(tm.actualBoundingBoxLeft || 0);
        const lx1 = tm.actualBoundingBoxRight || tm.width;
        const ly0 = -(tm.actualBoundingBoxAscent || 0);
        const ly1 = tm.actualBoundingBoxDescent || 0;
        const corners = [[x + lx0, y + ly0], [x + lx1, y + ly0], [x + lx1, y + ly1], [x + lx0, y + ly1]].map(([cx, cy]) => ({
          x: rect.left + (m.a * cx + m.c * cy + m.e) * sx,
          y: rect.top + (m.b * cx + m.d * cy + m.f) * sy,
        }));
        const box = {
          left: Math.min(...corners.map((p) => p.x)),
          right: Math.max(...corners.map((p) => p.x)),
          top: Math.min(...corners.map((p) => p.y)),
          bottom: Math.max(...corners.map((p) => p.y)),
        };
        const entry = { label, font: ctx.font, box };
        window.annotateFrameText[kind].push(entry);
        if (kind === 'scene') {
          window.annotateDrawnText.push(entry);
          window.annotateDrawnText = window.annotateDrawnText.slice(-600);
        }
        fillText(text, x, y, ...rest);
      };
    };
    for (const canvas of document.querySelectorAll('[data-testid="cad-scene-canvas"]')) patchCanvas(canvas, 'scene');
    for (const canvas of document.querySelectorAll('[data-testid="cad-overlay-canvas"]')) patchCanvas(canvas, 'overlay');
  });
  const renderedText = () => page.evaluate(() => window.annotateDrawnText);
  const currentFrameText = () => page.evaluate(() => [...(window.annotateFrameText?.overlay || []), ...(window.annotateFrameText?.scene || [])]);
  // Section Style's "Select Objects on Canvas" closes its dock and widens the canvas before the app measures it:
  // the shared helpers wait for the measured canvas (test-lab/harness/browser.mjs).
  const scenePixel = async (x, y) => {
    await waitForMeasuredCanvas(page);
    return page.evaluate(([wx, wy]) => {
      const screen = window.__DESK2D_TEST__.worldToScreen(wx, wy, 0);
      const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
      const rect = canvas.getBoundingClientRect();
      return Array.from(canvas.getContext('2d').getImageData(
        Math.round(screen.x * canvas.width / rect.width),
        Math.round(screen.y * canvas.height / rect.height), 1, 1,
      ).data);
    }, [x, y]);
  };
  const clickWorld = async (x, y) => {
    const p = await worldToPagePoint(page, x, y);
    await page.mouse.click(p.x, p.y);
    await waitRaf(page);
  };
  const ents = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);
  const byId = async (id) => (await getActiveDoc(page)).entities.find((e) => e.id === id);
  const newest = async (type, beforeIds) => (await ents(type)).filter((e) => !beforeIds.has(e.id));
  const idsOf = async (type) => new Set((await ents(type)).map((e) => e.id));
  const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
  const annotate = async () => {
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await clickRibbonTab(page, 'Annotate');
  };
  const placeFromDialog = async (button) => {
    await page.locator('.modal-card button.btn-primary', { hasText: button }).click();
    await waitForCommand(page, 'PLACEENTITIES');
    assert((await page.locator('.modal-card').count()) === 0, 'Dialog must close while placing on the canvas');
  };

  // ---- Drawing: plate with a hole, two stacked dims, an arc, two leaders, texts ----
  await startBlankViaRibbon(page);
  await watchRenderedText();
  const cli = async (...lines) => {
    for (const l of lines) await submitCli(page, l);
  };
  await cli('RECTANG', '0,0', '100,60');
  await cli('CIRCLE', '50,30', '10');
  await cli('ARC', '130,0', '160,30', '190,0');
  await cli('DIMLINEAR', '0,0', '100,0', '50,-10');
  await cli('DIMLINEAR', '0,0', '60,0', '30,-13');
  await cli('LEADER', '120,80', '140,90', '', 'L1');
  await cli('LEADER', '120,100', '146,110', '', 'L2');
  await cli('TEXT', '-50,100', 'A');
  await cli('TEXT', '-25,100', 'B');
  await cli('TEXT', '-50,122', 'PUMP');
  await cli('TEXT', '-50,144', 'EGDES');
  await cli('ZOOM', 'W', '-70,-70', '270,170');
  await page.keyboard.press('Escape');
  await waitRaf(page);
  const doc0 = await getActiveDoc(page);
  const dims0 = doc0.entities.filter((e) => e.type === 'dimension');
  assert(dims0.length === 2, `Setup: expected 2 dimensions, got ${dims0.length}`);
  assert(doc0.entities.filter((e) => e.type === 'leader').length === 2, 'Setup: expected 2 leaders');
  assert(doc0.entities.filter((e) => e.type === 'text').length === 4, 'Setup: expected 4 texts');
  const dimA = dims0.find((d) => Math.abs((d.p2?.x ?? 0) - 100) < 1e-6) ?? dims0[0];
  const arc = doc0.entities.find((e) => e.type === 'arc');
  assert(arc && Math.abs(arc.radius - 30) < 1e-6, 'Setup: expected an arc with R30');
  const textByValue = (doc, v) => doc.entities.find((e) => e.type === 'text' && e.text === v);
  const clicks = {};

  // 1. RAPPORT 2.8 — dialog number fields keep the minus sign, decimal point and Danish decimal comma.
  await recordStep('Number fields (minus / decimal)', 'Ribbon Home -> Array dialog', 'Keyboard in modal', async () => {
    await clickRibbonTab(page, 'Home');
    await clickRibbonTool(page, /^Array$/i);
    await waitForCommand(page, 'ARRAY');
    await clickWorld(100, 30);
    await clickChip(page, /^Done$/i);
    await page.waitForSelector('[data-tool-panel="array"]', { timeout: 4000 });
    const rowSp = page.locator('[data-tool-panel="array"] label', { hasText: /^Row Spacing/ }).locator('input');
    const colSp = page.locator('[data-tool-panel="array"] label', { hasText: /^Column Spacing/ }).locator('input');
    const typeInto = async (loc, text) => {
      await loc.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.type(text);
      return loc.inputValue();
    };
    for (const [loc, text] of [[rowSp, '-88'], [colSp, '0.1'], [rowSp, '-2.5'], [colSp, '-12,5']]) {
      const shown = await typeInto(loc, text);
      assert(shown === text, `Number field rewrote "${text}" while typing: "${shown}"`);
    }
    await rowSp.click();
    assert((await colSp.inputValue()) === '-12.5', `Decimal comma should normalise to -12.5 on blur, got "${await colSp.inputValue()}"`);
    // An unfinished number left in a field stays visible and flagged (never silently the old value).
    await typeInto(colSp, '1e');
    await rowSp.click();
    assert((await colSp.inputValue()) === '1e' && (await colSp.getAttribute('data-number-invalid')) !== null, 'Unfinished "1e" was dropped on blur instead of being flagged');
    // Enter on an unfinished number must not quietly restore the old value either.
    await typeInto(rowSp, '1e');
    await page.keyboard.press('Enter');
    assert((await rowSp.inputValue()) === '1e' && (await rowSp.getAttribute('data-number-invalid')) !== null, 'Enter on "1e" restored the old value instead of flagging');
    await page.locator('[data-tool-panel="array"] .tool-dock-footer button', { hasText: /^Cancel$/i }).click();
    await page.waitForFunction(() => !document.querySelector('[data-tool-panel="array"]'), null, { timeout: 3000 });
    return 'Typed -88, 0.1, -2.5 and -12,5 into real dialog number fields without losing characters';
  });

  // 2. DIMBREAK: click on the dimension line -> break on THAT dimension.
  await recordStep('DIMBREAK', 'Ribbon Annotate -> Dim Break', 'Canvas pick', async () => {
    await annotate();
    await clickRibbonTool(page, /^Dim Break$/i);
    await waitForCommand(page, 'DIMBREAK');
    await clickWorld(80, -10);
    await waitForNoCommand(page);
    const d = await byId(dimA.id);
    assert((d.breaks ?? []).length === 1, `DIMBREAK did not break the clicked dimension: ${JSON.stringify(d.breaks)}`);
    assert(Math.abs(d.breaks[0].x - 80) < 3, `Break not at the clicked point: ${JSON.stringify(d.breaks[0])}`);
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert(((await byId(dimA.id)).breaks ?? []).length === 0, 'One Undo did not remove the dimension break');
    await page.keyboard.press('Control+Y');
    await waitRaf(page);
    return 'Dim Break -> click the dimension line (2 clicks); break on the clicked dimension; Undo reverts';
  });

  // 3. DIMINSPECT verb-first: pick, Done, label + rate, shape, Apply.
  await recordStep('DIMINSPECT', 'Ribbon Annotate -> Inspect Dim (0 selected)', 'Verb-first + options', async () => {
    await annotate();
    await clickRibbonTool(page, /^Inspect Dim$/i);
    await waitForCommand(page, 'DIMINSPECT', 'SELECT');
    await clickWorld(80, -10);
    await clickChip(page, /^Done$/i);
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 1, null, { timeout: 4000 });
    await submitCli(page, 'KONTROL,25%');
    await clickChip(page, /^Angular$/);
    await clickChip(page, /^Apply$/);
    await waitForNoCommand(page);
    const insp = (await byId(dimA.id)).inspection;
    assert(insp?.label === 'KONTROL' && /25/.test(insp?.rate ?? '') && insp?.shape === 'angular', `DIMINSPECT result wrong: ${JSON.stringify(insp)}`);
    return 'Inspect Dim -> pick -> Done -> KONTROL,25% -> Angular -> Apply';
  });

  // 4. DIMSPACE verb-first: pick both dims, Done -> evenly spaced.
  await recordStep('DIMSPACE', 'Ribbon Annotate -> DimSpace (0 selected)', 'Verb-first', async () => {
    await annotate();
    const before = JSON.stringify(await ents('dimension'));
    await clickRibbonTool(page, /^DimSpace$/i);
    await waitForCommand(page, 'DIMSPACE', 'SELECT');
    await clickWorld(80, -10);
    await clickWorld(20, -13);
    await clickChip(page, /^Done$/i);
    await waitForNoCommand(page);
    const dims = await ents('dimension');
    assert(JSON.stringify(dims) !== before, 'DIMSPACE did not move the picked dimensions');
    clicks.dimspace = 4;
    return 'DimSpace with nothing selected -> pick 2 dims -> Done (4 clicks), dimensions re-spaced';
  });

  // 5. DIMJOGGED: arc, jog, text -> R30 on the dimension layer.
  await recordStep('DIMJOGGED', 'Ribbon Annotate -> Jogged', 'Canvas picks', async () => {
    await annotate();
    const before = await idsOf('dimension');
    await clickRibbonTool(page, /^Jogged$/i);
    await waitForCommand(page, 'DIMJOGGED');
    await clickWorld(160, 30);
    await clickWorld(175, 12);
    await clickWorld(185, 45);
    await waitForNoCommand(page);
    const [jog] = await newest('dimension', before);
    assert(jog && jog.dimType === 'jogged', 'DIMJOGGED created no jogged dimension');
    assert(jog.layer === dimA.layer, `Jogged dimension on layer ${jog.layer}, expected the dimension layer ${dimA.layer}`);
    const geom = await page.evaluate((id) => window.__DESK2D_TEST__.getEntityGeometry(id), jog.id);
    const label = JSON.stringify(geom ?? jog);
    assert(/R\s?30(\.0+)?\b/.test(label) || Math.abs(Math.hypot(jog.p2.x - jog.p1.x, jog.p2.y - jog.p1.y) - 30) < 0.5, `Jogged radius is not R30: ${label.slice(0, 200)}`);
    return 'Jogged -> arc -> jog -> text (4 clicks); R30 on the dimension layer';
  });

  // 6. ARCTEXT: click arc, type text, Place -> centred letters with normal spacing.
  await recordStep('ARCTEXT', 'Ribbon Annotate -> ArcText (0 selected)', 'Canvas pick + text', async () => {
    await annotate();
    const before = await idsOf('arctext');
    await clickRibbonTool(page, /^ArcText$/i);
    await waitForCommand(page, 'ARCTEXT');
    await clickWorld(160 - 30 * Math.SQRT1_2, 30 * Math.SQRT1_2);
    await submitCli(page, 'PUMP SIDE');
    await clickChip(page, /^Place$/);
    await waitForNoCommand(page);
    const [at] = await newest('arctext', before);
    assert(at && at.text === 'PUMP SIDE' && Math.abs(at.radius - 30) < 1e-6, `ARCTEXT result wrong: ${JSON.stringify(at)}`);
    assert(!at.align || at.align === 'center', `ARCTEXT should default to centred spacing, got ${at.align}`);
    return 'ArcText -> click arc -> type text -> Place; centred on the R30 arc';
  });

  // 7. MLEADERALIGN verb-first: pick both leaders, Done, click the line to align to.
  await recordStep('MLEADERALIGN', 'Ribbon Annotate -> Align Leaders (0 selected)', 'Verb-first + click line', async () => {
    await annotate();
    const leaders = await ents('leader');
    await clickRibbonTool(page, /^Align Leaders$/i);
    await waitForCommand(page, 'MLEADERALIGN', 'SELECT');
    await clickWorld(130, 85);
    await clickWorld(133, 105);
    await clickChip(page, /^Done$/i);
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 1, null, { timeout: 4000 });
    await clickWorld(160, 95);
    await waitForNoCommand(page);
    for (const l of leaders) {
      const after = await byId(l.id);
      const end = after.points[after.points.length - 1];
      assert(Math.abs(end.x - 160) < 1, `Leader ${l.id} not aligned to x=160: ${JSON.stringify(end)}`);
    }
    return 'Align Leaders -> pick 2 -> Done -> click line (5 clicks); both landings at the clicked x';
  });

  // 8. TCOUNT verb-first: pick two texts, Done, Before default keeps names, Replace overwrites, no doubling.
  await recordStep('TCOUNT', 'Ribbon Annotate -> Number Items (0 selected)', 'Verb-first + placement chips', async () => {
    await annotate();
    const a = textByValue(doc0, 'A');
    const b = textByValue(doc0, 'B');
    await clickRibbonTool(page, /^Number Items$/i);
    await waitForCommand(page, 'TCOUNT', 'SELECT');
    await clickWorld(-47, 104);
    await clickWorld(-22, 104);
    await clickChip(page, /^Done$/i);
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 4000 });
    const promptBefore = await page.locator('[data-testid="cli-prompt"]').innerText();
    assert(promptBefore.includes('"A" → "1 A"'), `TCOUNT prompt missing live preview: ${promptBefore}`);
    assert(await page.locator('.cli-opt-chip', { hasText: /^Before$/ }).getAttribute('aria-pressed') === 'true', 'TCOUNT should default to Before for named texts');
    await clickChip(page, /^D-01, D-02/);
    await waitForNoCommand(page);
    let [ta, tb] = [await byId(a.id), await byId(b.id)];
    assert(ta.text === 'D-01 A' && tb.text === 'D-02 B', `TCOUNT Before numbering wrong: ${ta.text}, ${tb.text}`);
    // Re-running the same numbering (noun-first, keeping selection) must not double the prefix, and Replace overwrites cleanly.
    await submitCli(page, 'TCOUNT');
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 4000 });
    await clickChip(page, /^D-01, D-02/);
    await waitForNoCommand(page);
    [ta, tb] = [await byId(a.id), await byId(b.id)];
    assert(ta.text === 'D-01 A' && tb.text === 'D-02 B', `TCOUNT re-run doubled prefix: ${ta.text}, ${tb.text}`);
    // Verify Replace mode too.
    await submitCli(page, 'TCOUNT');
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 0, null, { timeout: 4000 });
    await clickChip(page, /^Replace$/);
    await clickChip(page, /^D-01, D-02/);
    await waitForNoCommand(page);
    [ta, tb] = [await byId(a.id), await byId(b.id)];
    assert(ta.text === 'D-01' && tb.text === 'D-02', `TCOUNT Replace numbering wrong: ${ta.text}, ${tb.text}`);
    return 'Number Items -> pick 2 texts -> Before keeps names ("D-01 A"), re-run does not double, Replace overwrites ("D-01")';
  });

  // 9. STROKEFONT verb-first: pick text, font, Convert -> strokes + hidden editable copy.
  await recordStep('STROKEFONT', 'Ribbon Annotate -> Engrave Text (0 selected)', 'Verb-first + chips', async () => {
    await annotate();
    const pump = textByValue(doc0, 'PUMP');
    const polysBefore = await idsOf('polyline');
    await clickRibbonTool(page, /^Engrave Text$/i);
    await waitForCommand(page, 'STROKEFONT', 'SELECT');
    await clickWorld(-42, 126);
    await clickChip(page, /^Done$/i);
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 1, null, { timeout: 4000 });
    await clickChip(page, /^RomanS$/);
    await clickChip(page, /^Convert$/);
    await waitForNoCommand(page);
    const doc = await getActiveDoc(page);
    const src = doc.entities.find((e) => e.id === pump.id);
    assert(src?.layer === 'STROKEFONT-SOURCE', `Editable copy not kept on STROKEFONT-SOURCE: ${src?.layer}`);
    assert(doc.layers.find((l) => l.name === 'STROKEFONT-SOURCE')?.visible === false, 'STROKEFONT-SOURCE layer should be hidden');
    const strokes = doc.entities.filter((e) => e.type === 'polyline' && !polysBefore.has(e.id));
    assert(strokes.length >= 4, `STROKEFONT produced ${strokes.length} stroke polylines for PUMP`);
    return 'Engrave Text -> pick -> Done -> RomanS -> Convert; strokes + hidden editable copy';
  });

  // 13. CANNOSCALE: scale list instead of a silent cycle.
  await recordStep('CANNOSCALE', 'Ribbon Annotate -> 1:1', 'Chip list', async () => {
    await annotate();
    await cli('TEXT', '-40,20', 'SCALE');
    await page.keyboard.press('Escape');
    const text = textByValue(await getActiveDoc(page), 'SCALE');
    await clickRibbonTool(page, /^1:1$/);
    await waitForCommand(page, 'CANNOSCALE');
    await clickChip(page, /^Select Text to Make Annotative/i);
    await waitForCommand(page, 'CANNOSCALE', 'SELECT');
    await clickWorld(text.position.x + 2, text.position.y + 2);
    const picked = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(picked.includes(text.id), `CANNOSCALE did not pick the SCALE text: ${JSON.stringify(picked)} / ${JSON.stringify(text)}`);
    await clickChip(page, /^Done$/i);
    await waitRaf(page);
    assert((await byId(text.id)).annotative, 'CANNOSCALE did not mark the picked text on Done');
    await waitForState(page, () => {
      const command = window.__DESK2D_TEST__.getStateSummary().activeCommand;
      return command?.name === 'CANNOSCALE' && /Fixed paper height: 0\. Text following 1:[\d.]+: 1\./.test(command.prompt);
    }, null, 'scale list showing one annotative object after Done');
    const before = (await renderedText()).filter((draw) => draw.label === 'SCALE').at(-1)?.font;
    await clickChip(page, /^1:10$/);
    await waitForNoCommand(page);
    const doc = await getActiveDoc(page);
    assert(doc.settings.annotativeScale === 10, `CANNOSCALE not set to 1:10: ${doc.settings.annotativeScale}`);
    await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^1:10$/ }).first().waitFor({ timeout: 3000 });
    await waitRaf(page);
    const after = (await renderedText()).filter((draw) => draw.label === 'SCALE').at(-1)?.font;
    assert(before && after && before !== after, `Annotative SCALE text did not resize (${before}, ${after})`);
    await screenshot('CANNOSCALE-resized');
    // Reset so later checks can click the original annotations.
    await clickRibbonTool(page, /^1:10$/);
    await clickChip(page, /^1:1$/);
    clicks.cannoscale = 5;
    return 'Select Text to Make Annotative → pick → Done applies immediately; choose 1:10 directly and see the text grow (5 clicks total)';
  });

  // 14. QDIM verb-first and noun-first, placed with a click.
  await recordStep('QDIM', 'Ribbon Annotate -> QuickDim (0 selected / circle selected)', 'Verb-first + noun-first + ghost', async () => {
    await annotate();
    let before = (await ents('dimension')).length;
    await clickRibbonTool(page, /^QuickDim$/i);
    await waitForCommand(page, 'QDIM', 'SELECT');
    await clickWorld(50, 60);
    await clickChip(page, /^Done$/i);
    await waitForState(page, () => {
      const c = window.__DESK2D_TEST__.getStateSummary().activeCommand;
      return c?.name === 'QDIM' && c.step !== -1;
    }, null, 'QDIM placement step');
    await clickWorld(50, 75);
    await waitForNoCommand(page);
    assert((await ents('dimension')).length > before, 'Verb-first QDIM added no dimensions');

    await page.keyboard.press('Escape');
    before = (await ents('dimension')).length;
    await clickWorld(60, 30); // select the circle first (noun-first)
    await clickRibbonTool(page, /^QuickDim$/i);
    // One circle has nothing to chain: QDIM keeps it and asks for more instead of a dead placement step.
    await waitForCommand(page, 'QDIM', 'SELECT');
    assert(/fewer than 2 positions/.test(await lastLogs()), 'QDIM with one circle gave no explanation');
    await clickWorld(0, 30); // add the left edge
    await clickChip(page, /^Done$/i);
    await waitForState(page, () => {
      const c = window.__DESK2D_TEST__.getStateSummary().activeCommand;
      return c?.name === 'QDIM' && c.step !== -1;
    }, null, 'QDIM placement step');
    await clickWorld(-30, 30);
    await waitForNoCommand(page);
    assert((await ents('dimension')).length > before, 'Noun-first QDIM added no dimensions');
    return 'QuickDim verb-first (4 clicks) and noun-first (circle selected -> asked for more -> edge -> Done -> place), both placed where clicked';
  });

  // 15. DIMAUTOSPACE: nothing selected -> ghost + confirm; labels move outward (below), one Undo reverts.
  await recordStep('DIMAUTOSPACE', 'Ribbon Annotate -> Auto Space (0 selected)', 'Confirm chip + ghost + Undo', async () => {
    await annotate();
    const before = await idsOf('dimension');
    // Two dimensions below a feature with labels on top of each other.
    await cli('DIMLINEAR', '200,-40', '250,-40', '225,-52');
    await cli('DIMLINEAR', '205,-40', '245,-40', '225,-53');
    await page.keyboard.press('Escape');
    const crowded = await newest('dimension', before);
    assert(crowded.length === 2, 'Setup: expected 2 crowded dimensions');
    await clickRibbonTool(page, /^Auto Space$/i);
    await waitForCommand(page, 'DIMAUTOSPACE');
    assert(!(await inspectOpenModalForDeadEnd(page)).open, 'DIMAUTOSPACE must not open a modal');
    // A stray Enter must not move every dimension in the drawing.
    await page.keyboard.press('Enter');
    await waitRaf(page);
    await waitForCommand(page, 'DIMAUTOSPACE');
    const still = await Promise.all(crowded.map((d) => byId(d.id)));
    assert(still.every((d, k) => Math.abs(d.textPos.y - crowded[k].textPos.y) < 1e-6), 'Enter alone moved dimension labels');
    await clickChip(page, /^Move all/);
    await waitForNoCommand(page);
    const moved = await Promise.all(crowded.map((d) => byId(d.id)));
    const lowest = Math.min(...moved.map((d) => d.textPos.y));
    assert(lowest < -53 - 1, `Crowded label not moved outward (down): ${moved.map((d) => d.textPos.y).join(', ')}`);
    assert(moved.every((d) => d.textPos.y <= -52 + 1e-6), 'A label moved up into the part');
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    const undone = await Promise.all(crowded.map((d) => byId(d.id)));
    assert(undone.every((d, k) => Math.abs(d.textPos.y - crowded[k].textPos.y) < 1e-6), 'One Undo did not restore the label positions');
    await page.keyboard.press('Control+Y');
    await waitRaf(page);
    return 'Auto Space -> ghost + "Move all" (2 clicks); labels moved outward below the part; one Undo reverts';
  });

  // 16. GD&T frame: no X/Y, leader tip + placement click.
  await recordStep('TOLERANCE', 'Ribbon Annotate -> GD&T Tol', 'Canvas placement + leader', async () => {
    await annotate();
    const before = await idsOf('tolerance');
    const leadersBefore = await idsOf('leader');
    await clickRibbonTool(page, /^GD&T Tol$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const labels = await page.locator('.modal-card label').allTextContents();
    assert(!labels.some((t) => /^\s*(Insert |Position )?[XY]\b/.test(t)), `TOLERANCE dialog still asks for X/Y: ${labels.join(' | ')}`);
    await placeFromDialog(/Place on Canvas/i);
    const rim = { x: 55, y: 30 - Math.sqrt(75) };
    await clickWorld(rim.x, rim.y); // Free point on the small hole, away from its quadrant
    await clickWorld(110, 150); // frame position
    await waitForNoCommand(page);
    const [tol] = await newest('tolerance', before);
    assert(tol && Math.hypot(tol.position.x - 110, tol.position.y - 150) < 3, `GD&T frame not at the clicked point: ${JSON.stringify(tol?.position)}`);
    const [ld] = await newest('leader', leadersBefore);
    assert(ld && Math.abs(Math.hypot(ld.points[0].x - 50, ld.points[0].y - 30) - 10) < 1e-6,
      `GD&T leader tip not exactly on the circle rim: ${JSON.stringify(ld?.points?.[0])}`);
    clicks.tolerance = 4;
    return 'GD&T Tol -> Place on Canvas -> tip -> frame (4 clicks)';
  });

  // 17. FIELD and TABLE: placed with a click; Esc leaves nothing; one Undo reverts.
  await recordStep('FIELD & TABLE', 'Ribbon Annotate -> Field / Table', 'Canvas placement + Esc/Undo', async () => {
    await annotate();
    const entBefore = (await ents()).length;
    await clickRibbonTool(page, /^Field$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const field = page.locator('.modal-card');
    await field.getByRole('button', { name: 'Sheet name', exact: true }).click();
    assert(await field.locator('input[type=text]').first().inputValue() === '%<\\AcVar Layout>%', 'Sheet name must use the live layout field');
    await placeFromDialog(/Place on Canvas/i);
    await clickWorld(210, 100);
    await waitForNoCommand(page);
    const added = (await ents()).slice(entBefore);
    assert(added.length === 1 && added[0].fieldExpr, `FIELD placement wrong: ${JSON.stringify(added).slice(0, 160)}`);
    await screenshot('FIELD-result');

    const tablesBefore = await idsOf('table');
    await cli('LANGUAGE da');
    await clickRibbonTool(page, /^(Table|Tabel)$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const tLabels = await page.locator('.modal-card label').allTextContents();
    assert(!tLabels.some((t) => /^\s*(Insert )?[XY]\b/.test(t)), `TABLE dialog still asks for X/Y: ${tLabels.join(' | ')}`);
    const header = await page.locator('.modal-card input').evaluateAll((fields) => fields.map((field) => field.value));
    assert(['POS.', 'BESKRIVELSE', 'ANTAL'].every((value) => header.includes(value)), 'TABLE does not show Danish column headers');
    await screenshot('TABLE-Danish');
    await placeFromDialog(/Placér på lærredet/i);
    await clickWorld(200, -20);
    await waitForNoCommand(page);
    const [tbl] = await newest('table', tablesBefore);
    assert(tbl && Math.hypot(tbl.position.x - 200, tbl.position.y + 20) < 3, `TABLE not at the clicked point: ${JSON.stringify(tbl?.position)}`);
    await cli('LANGUAGE en');

    // Esc while the ghost is shown: nothing placed, back in the dialog with the typed title kept.
    await clickRibbonTool(page, /^Table$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    await page.locator('.modal-card label', { hasText: /Title/i }).locator('input').fill('PARTS LIST');
    await placeFromDialog(/Place on Canvas/i);
    await page.keyboard.press('Escape');
    await waitForNoCommand(page);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const keptTitle = await page.locator('.modal-card label', { hasText: /Title/i }).locator('input').inputValue();
    assert(keptTitle === 'PARTS LIST', `Esc during placement lost the typed table title: "${keptTitle}"`);
    await page.keyboard.press('Escape');
    await waitForNoModal(page);
    assert((await ents('table')).length === tablesBefore.size + 1, 'Esc during TABLE placement left an orphan table');
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert((await ents('table')).length === tablesBefore.size, 'One Undo did not remove the placed table');
    await page.keyboard.press('Control+Y');
    await waitRaf(page);
    clicks.field = 3;
    clicks.table = 3;
    return 'Field and Table: button -> Place on Canvas -> click (3 clicks each); Esc returns to the dialog with values kept, no orphan; one Undo reverts';
  });

  // 18. DATALINK: place a sized table, then re-read the linked file without opening the picker again.
  await recordStep('DATALINK', 'Ribbon Annotate -> Data Link', 'File + canvas placement + update', async () => {
    await annotate();
    const before = await idsOf('table');
    await page.evaluate(() => {
      window.annotateSourceRows = 'ITEM,PART,QTY\n1,BOLT M6,4\n2,ZZPARTTOKEN,4';
      window.annotatePickedSource = 'parts.csv';
      window.annotatePickerCalls = 0;
      window.showOpenFilePicker = async () => {
        window.annotatePickerCalls++;
        const name = window.annotatePickedSource;
        return [{ getFile: async () => new File(
          [name === 'parts.csv' ? window.annotateSourceRows : 'ITEM,PART,QTY\n1,NUT M20,20'],
          name, { type: 'text/csv' },
        ) }];
      };
    });
    await clickRibbonTool(page, /^Data Link$/i);
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('heading', { name: /CSV \/ Excel Data Link/ }).waitFor({ timeout: 3000 });
    assert(await dialog.getByRole('tab').count() === 0, 'DATALINK still opens a shared Studio tab');
    await dialog.getByRole('button', { name: /Choose CSV/ }).click();
    await dialog.getByRole('status').filter({ hasText: 'Loaded parts.csv' }).waitFor({ timeout: 3000 });
    await dialog.getByLabel('Text Height').fill('2');
    await screenshot('DATALINK-file');
    await placeFromDialog(/Place Table on Canvas/i);
    await clickWorld(200, 150);
    await waitForNoCommand(page);
    const [tbl] = await newest('table', before);
    assert(tbl && tbl.cells.flat().includes('BOLT M6'), `DATALINK table missing CSV data: ${JSON.stringify(tbl?.cells)}`);
    assert(tbl.textHeight === 2, 'DATALINK did not use the selected text height');
    await waitRaf(page);
    assert((await renderedText()).some((draw) => draw.label === 'BOLT M6'), 'DATALINK table contents are not drawn on the canvas');

    await page.evaluate(() => { window.annotateSourceRows = 'ITEM,PART,QTY\n1,BOLT M8,6\n2,ZZPARTTOKEN,6'; });
    await clickRibbonTool(page, /^Data Link$/i);
    await dialog.getByRole('heading', { name: /CSV \/ Excel Data Link/ }).waitFor({ timeout: 3000 });
    assert(
      (await page.locator('.modal-card button.btn-primary', { hasText: /Update Linked Table/i }).count()) === 0,
      'Data Link could overwrite the existing table before reading the file',
    );
    await dialog.getByRole('button', { name: 'Read Changes from Linked File' }).click({ timeout: 5000 });
    const updateBtn = page.locator('.modal-card button.btn-primary', { hasText: /Update Linked Table/i });
    await updateBtn.waitFor({ timeout: 3000 });
    await updateBtn.click();
    await waitForNoModal(page);
    const after = await byId(tbl.id);
    assert(after.cells.flat().includes('BOLT M8') && (await ents('table')).length === before.size + 1 && after.textHeight === 2, 'Refreshing did not update the linked table in place at its original text size');
    assert(await page.evaluate(() => window.annotatePickerCalls) === 1, 'Refreshing opened the file picker again');
    await waitRaf(page);
    assert((await renderedText()).some((draw) => draw.label === 'BOLT M8'), 'Refreshed table values are not drawn');

    await page.evaluate(() => { window.annotatePickedSource = 'alternate.csv'; });
    await clickRibbonTool(page, /^Data Link$/i);
    await dialog.getByRole('button', { name: /Choose CSV/ }).click();
    await dialog.getByRole('status').filter({ hasText: 'Loaded alternate.csv' }).waitFor({ timeout: 3000 });
    await dialog.getByLabel('Target Table').selectOption(tbl.id);
    await updateBtn.click();
    await waitForNoModal(page);
    assert((await byId(tbl.id)).dataLinkMeta.sourceName === 'alternate.csv', 'The table did not switch to the chosen source');
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert((await byId(tbl.id)).dataLinkMeta.sourceName === 'parts.csv', 'Undo did not restore the original file link');
    await page.evaluate(() => { window.annotateSourceRows = 'ITEM,PART,QTY\n1,BOLT M10,8\n2,ZZPARTTOKEN,6'; });
    await clickRibbonTool(page, /^Data Link$/i);
    await dialog.getByRole('button', { name: 'Read Changes from Linked File' }).click({ timeout: 5000 });
    await dialog.getByRole('status').filter({ hasText: 'Loaded parts.csv' }).waitFor({ timeout: 3000 });
    await updateBtn.click();
    await waitForNoModal(page);
    await waitRaf(page);
    assert((await renderedText()).some((draw) => draw.label === 'BOLT M10'), 'Refresh after Undo did not draw data from the restored file');
    assert(await page.evaluate(() => window.annotatePickerCalls) === 2, 'The restored source required choosing the file again');
    return 'Data Link draws the chosen text height, refreshes in place and reads the correct file after Undo';
  });

  // 19. WORKSHEET: geometry-only table placed with a click, no internal IDs.
  await recordStep('WORKSHEET', 'Ribbon Annotate -> Worksheet', 'Filter chips + canvas placement', async () => {
    await annotate();
    const before = await idsOf('table');
    await clickRibbonTool(page, /^Worksheet$/i);
    await waitForCommand(page, 'WORKSHEET');
    await clickWorld(-60, -30);
    await waitForNoCommand(page);
    const [ws] = await newest('table', before);
    assert(ws && ws.worksheetBinding, 'WORKSHEET placed no live worksheet');
    assert(JSON.stringify(ws.cells[0]) === JSON.stringify(['Type', 'Layer', 'Length', 'Area']), `WORKSHEET header: ${JSON.stringify(ws.cells[0])}`);
    const types = ws.cells.slice(1).map((r) => String(r[0]).toLowerCase());
    assert(!types.some((t) => /dimension|text|leader|table|tolerance/.test(t)), `WORKSHEET listed non-geometry rows: ${types.join(',')}`);
    assert(types.some((t) => /circle/.test(t)) && types.some((t) => /arc/.test(t)), `WORKSHEET missed geometry: ${types.join(',')}`);
    await waitRaf(page);
    assert((await renderedText()).some((draw) => draw.label === 'Length'), 'WORKSHEET did not draw its measurement headings');
    await page.keyboard.press('Escape');
    await clickWorld(100, 34);
    await page.getByTestId('cutlist-meta').getByPlaceholder(/Panel 1/).fill('Flange plate');
    await clickRibbonTool(page, /^Worksheet$/i);
    await clickChip(page, /^Refresh all worksheets/i);
    await waitForNoCommand(page);
    const refreshed = await byId(ws.id);
    assert(refreshed.cells[0].join('|') === 'Type|Layer|Length|Area|Label', 'Refresh did not reveal the new Label column');
    await cli('ZOOM', 'W', '-80,-150', '470,175');
    await waitRaf(page);
    await page.waitForFunction(() => window.annotateDrawnText.some((draw) => draw.label === 'Flange plate'), null, { timeout: 3000 });
    await clickRibbonTool(page, /^Spell$/i);
    const spellPanel = page.locator('[data-tool-panel="spell"]');
    await spellPanel.waitFor({ timeout: 3000 });
    assert(!/ZZPARTTOKEN|\bType\b/.test(await spellPanel.textContent()), 'SPELL is reporting generated worksheet or imported table cells');
    await spellPanel.locator('.tool-dock-close').click();
    await page.waitForFunction(() => !document.querySelector('[data-tool-panel="spell"]'), null, { timeout: 3000 });
    await screenshot('WORKSHEET-current');

    // Load the pre-marker worksheet format through the same file input used by Open.
    const doc = await getActiveDoc(page);
    const flange = doc.entities.find((e) => e.cutListMeta?.partName === 'Flange plate');
    assert(flange, 'The fixture needs geometry with a part name');
    const legacy = {
      ...ws,
      title: 'LIVE WORKSHEET ? GEOMETRY',
      worksheetBinding: { ...ws.worksheetBinding, deferredLabel: undefined },
    };
    const project = { format: 'Free2dCad', schemaVersion: 4, document: { ...doc, entities: [flange, legacy] } };
    await page.locator('[data-testid="file-open-input"]').setInputFiles({
      name: 'legacy-worksheet.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
    });
    await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('legacy-worksheet.f2d'));
    await cli('ZOOM', 'E');
    await annotate();
    const beforeRefresh = await byId(ws.id);
    assert(beforeRefresh.cols === 4 && beforeRefresh.worksheetBinding.deferredLabel === undefined, 'The legacy worksheet must load without Label or a deferred marker');
    await watchRenderedText();
    await clickRibbonTool(page, /^Worksheet$/i);
    await clickChip(page, /^Refresh all worksheets/i);
    await waitForNoCommand(page);
    await page.waitForFunction(() => window.annotateDrawnText.some((draw) => draw.label === 'Flange plate'), null, { timeout: 3000 });
    const migrated = await byId(ws.id);
    assert(migrated.cells[0].join('|') === 'Type|Layer|Length|Area|Label', 'Refresh did not reveal the Label column from the legacy binding');
    assert(JSON.stringify(migrated.colWidths.slice(0, 4)) === JSON.stringify(beforeRefresh.colWidths), 'Refresh moved the original legacy worksheet columns');
    return 'Both new and saved four-column worksheets draw part labels after Refresh, preserving their columns';
  });

  // 20. SECTIONSTYLE: save, Select Objects on Canvas, Assign & Close.
  await recordStep('SECTIONSTYLE', 'Ribbon Annotate -> Section Style (0 selected)', 'Modal + canvas pick', async () => {
    // Isolate the two contours from dimension extension lines and text built by earlier commands.
    await startBlankViaRibbon(page);
    await cli('RECTANG', '0,0', '100,60', 'CIRCLE', '50,30', '10', 'ZOOM', 'W', '-20,-20', '120,80');
    await annotate();
    const interior = [[12, 31], [52, 33]];
    const before = await Promise.all(interior.map(([x, y]) => scenePixel(x, y)));
    await clickRibbonTool(page, /^Section Style$/i);
    const secPanel = page.locator('[data-tool-panel="styles"]');
    await secPanel.waitFor({ timeout: 3000 });
    assert(await secPanel.locator('.section-style-fields').evaluate(el => el.scrollWidth <= el.clientWidth + 1),
      'Section style fields overflow the dock');
    await secPanel.locator('button', { hasText: /Save Section Style/i }).click();
    await secPanel.locator('button', { hasText: /Select Objects on Canvas/i }).click();
    await waitForCommand(page, 'SECTIONSTYLE', 'SELECT');
    await clickWorld(100, 30);
    await clickWorld(50, 40);
    const picked = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(picked.length === 2, 'SECTIONSTYLE did not pick both contours');
    await clickChip(page, /^Done$/i);
    await secPanel.waitFor({ timeout: 4000 });
    await screenshot('SECTIONSTYLE-assign');
    await secPanel.locator('button', { hasText: /Assign & Close/i }).first().click();
    await page.waitForFunction(() => !document.querySelector('[data-tool-panel="styles"]'), null, { timeout: 3000 });
    await waitRaf(page);
    const doc = await getActiveDoc(page);
    const rect = doc.entities.find((e) => e.type === 'polyline' && e.closed && e.sectionStyleId);
    assert(rect && doc.sectionStyles?.some((s) => s.id === rect.sectionStyleId), 'Section style was not assigned to the rectangle');
    const circle = doc.entities.find((e) => e.type === 'circle' && e.sectionStyleId === rect.sectionStyleId);
    assert(circle, 'Section style was not assigned to the hole');
    await page.keyboard.press('Escape');
    await waitRaf(page);
    const after = await Promise.all(interior.map(([x, y]) => scenePixel(x, y)));
    assert(after.every((pixel, i) => pixel.slice(0, 3).some((channel, c) => Math.abs(channel - before[i][c]) > 12)),
      `SECTIONSTYLE did not paint both the rectangle and the hole: ${JSON.stringify({ before, after })}`);
    assert(after[1].slice(0, 3).some((channel, c) => Math.abs(channel - after[0][c]) > 12),
      `The circle did not paint its own fill over the rectangle: ${JSON.stringify(after)}`);
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    const reverted = await Promise.all(interior.map(([x, y]) => scenePixel(x, y)));
    assert(JSON.stringify(reverted) === JSON.stringify(before), 'Undo did not remove the painted section fills');
    await page.keyboard.press('Control+Y');
    await waitRaf(page);
    clicks.sectionstyle = 7;
    return 'Style assigned to the rectangle and hole; both fills stay visible after Esc and one Undo removes both';
  });

  await recordStep('Table inspector', 'Select a Cut List or a Table on canvas', 'Read, scroll, edit and export', async () => {
    if (page.viewportSize().width === 1280) await page.setViewportSize({ width: 1280, height: 720 });
    await startBlankViaRibbon(page);
    await cli('RECTANG', '0,0', '300,200', 'ZOOM', 'W', '-80,-210', '610,330');
    const inspector = page.locator('.left-dock .dock-body');
    const title = inspector.getByRole('textbox', { name: 'Title', exact: true });
    const height = inspector.getByRole('textbox', { name: 'Text Height', exact: true });
    const grid = inspector.getByRole('region', { name: 'Table cells' });
    const exportCsv = inspector.getByRole('button', { name: 'Export Table CSV' });
    const inspect = async (table) => {
      await page.keyboard.press('Escape');
      await clickWorld(table.position.x + table.colWidths[0] / 2, table.position.y - table.textHeight);
      await title.waitFor();
      assert(await title.inputValue() === table.title, 'The table title is missing from the inspector');
      assert(Number(await height.inputValue()) === table.textHeight, 'The table text height is missing from the inspector');
      const bounds = await inspector.evaluate((element) => {
        const limits = element.getBoundingClientRect();
        return {
          overflow: element.scrollWidth - element.clientWidth,
          clipped: Array.from(element.querySelectorAll('.prop-table-fields > .prop-row input, .prop-table-fields > .prop-kv strong, .prop-table-fields > button'))
            .some((control) => control.getBoundingClientRect().right > limits.right),
        };
      });
      assert(bounds.overflow <= 1 && !bounds.clipped, `Table geometry pushes controls outside the inspector: ${JSON.stringify(bounds)}`);
      assert(await inspector.getByText(`${table.rows} × ${table.cols}`, { exact: true }).isVisible(), 'The table grid dimensions are hidden');
      assert(await exportCsv.isVisible(), 'Export Table CSV is hidden');
    };

    await clickRibbonTab(page, 'Output');
    await clickRibbonTool(page, /^Cut List$/i);
    await cli('Plywood 18');
    await waitForCommand(page, 'CUTLIST');
    await clickWorld(0, -55);
    await waitForNoCommand(page);
    const cutList = (await ents('table'))[0];
    assert(cutList?.cols === 9, 'CUTLIST must create the nine-column table used in the film');
    await inspect(cutList);
    const firstCell = grid.getByRole('textbox', { name: 'Row 1, column 1', exact: true });
    const cellColors = await firstCell.evaluate((cell) => {
      const style = getComputedStyle(cell);
      return { fg: style.color, bg: style.backgroundColor, theme: getComputedStyle(cell.parentElement).getPropertyValue('--bg-chrome').trim() };
    });
    assert(cellColors.bg !== 'rgb(255, 255, 255)' && cellColors.bg !== 'rgba(0, 0, 0, 0)' && cellColors.fg !== cellColors.bg,
      `The dark theme did not style the table input: ${JSON.stringify(cellColors)}`);
    await screenshot('Inspector-CUTLIST');
    await grid.hover();
    await page.mouse.wheel(1200, 0);
    await page.waitForFunction(() => document.querySelector('.prop-table-grid').scrollLeft > 0);
    const lastCell = grid.getByRole('textbox', { name: 'Row 1, column 9', exact: true });
    assert(await lastCell.inputValue() === cutList.cells[0][8], 'The far-right cut-list column is missing');
    const [viewport, farRight] = await Promise.all([grid.boundingBox(), lastCell.boundingBox()]);
    assert(farRight.x >= viewport.x && farRight.x + farRight.width <= viewport.x + viewport.width, 'The final column cannot be scrolled into view');
    await screenshot('Inspector-CUTLIST-last-column');

    await startBlankViaRibbon(page);
    await annotate();
    await clickRibbonTool(page, /^Table$/i);
    await page.getByRole('dialog').getByLabel('Title').fill('Parts list');
    await placeFromDialog(/Place on Canvas/i);
    const canvas = await page.getByTestId('cad-viewport').boundingBox();
    await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await waitForNoCommand(page);
    const table = (await ents('table')).find((entity) => entity.title === 'Parts list');
    assert(table, `TABLE did not create the parts list: ${(await ents('table')).map((entity) => entity.title).join(', ')}`);
    await inspect(table);
    await grid.getByRole('textbox', { name: 'Row 2, column 3', exact: true }).fill('=1+2');
    await height.fill('4');
    await height.press('Enter');
    assert(Number(await height.inputValue()) === 4, 'Text Height edit did not commit');
    await screenshot('Inspector-TABLE');
    const downloadReady = page.waitForEvent('download');
    await exportCsv.click();
    const download = await downloadReady;
    const csv = await fs.readFile(await download.path(), 'utf8');
    assert(download.suggestedFilename() === 'Parts list.csv' && /(?:^|[,;])3\r?$/m.test(csv), `CSV lost the edited formula result: ${csv}`);
    return 'Cut List and TABLE keep Title, Text Height and CSV export in the dock; the themed inner grid scrolls to column nine';
  });

  for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    await recordStep(`Smart Dimension ${viewport.width}`, 'Annotate → Smart Dimension', 'Preview, scope, undo', async () => {
      await startBlankViaRibbon(page);
      await watchRenderedText();
      await cli('RECTANG', '0,0', '160,80');
      for (const center of ['20,20','140,20','20,60','140,60']) await cli('CIRCLE', center, '5');
      // Smart Dimension keeps the chosen view. Leave room for dimension rows on all sides.
      const framePart = () => cli('ZOOM', 'W', '-55,-50', '215,135');
      const currentZoom = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().camera.zoom);
      await framePart();
      await annotate();
      const chosenZoom = await currentZoom();
      const props = page.locator('[data-side-panel="props"]');
      const showInspector = async () => {
        if (!await props.isVisible()) await page.locator('[data-dock-tab="props"]').click();
        await props.waitFor({state:'visible', timeout:3000});
        assert(await props.evaluate(el => el.classList.contains('dock-flyout')) === (viewport.width === 1280),
          'Expected a floating inspector on the laptop and a pinned one on the wide screen');
      };
      const outerDimBounds = async () => {
        const [labels, doc, summary] = await Promise.all([
          currentFrameText(),
          getActiveDoc(page),
          page.evaluate(() => window.__DESK2D_TEST__.getStateSummary()),
        ]);
        const leftCandidates = labels.filter((t) => /^80(?:\.0+)?$/.test(t.label.trim()));
        const bottomCandidates = labels.filter((t) => /^160(?:\.0+)?$/.test(t.label.trim()));
        const topCandidates = labels.filter((t) => /^[24]x\s/.test(t.label.trim()));
        const leftLabel = leftCandidates.sort((a, b) => a.box.left - b.box.left)[0];
        const bottomLabel = bottomCandidates.sort((a, b) => b.box.bottom - a.box.bottom)[0];
        const topLabel = topCandidates.sort((a, b) => a.box.top - b.box.top)[0];
        const ds = doc.dimStyle || { textHeight: 2.5, arrowSize: 2.5, scale: 1 };
        const scale = ds.scale > 0 ? ds.scale : 1;
        const zoom = summary.camera?.zoom || 1;
        // computeDimensionTextPos offsets horizontal dimension text 0.35 * textHeight above the dim line,
        // and arrowheads extend 0.5 * arrowSize around the dim line.
        const dimLineBelowPx = (0.35 * (ds.textHeight || 2.5) + 0.5 * (ds.arrowSize || 2.5)) * scale * zoom;
        // Also derive committed world bounds whenever the dimensions are already in the drawing.
        const committed = doc.entities.filter((e) => e.type === 'dimension');
        let committedLeft = null;
        if (committed.length > 0) {
          const minWorldX = Math.min(...committed.map((d) => d.textPos?.x ?? Infinity));
          if (Number.isFinite(minWorldX)) {
            committedLeft = await worldToPagePoint(page, minWorldX - (ds.textHeight || 2.5) * scale, 40);
          }
        }
        return { leftLabel, bottomLabel, topLabel, dimLineBelowPx, committedLeft, labelCount: labels.length };
      };
      const checkInspector = async () => {
        assert(await currentZoom() === chosenZoom, 'Smart Dimension changed the user zoom');
        if (viewport.width === 1920) assert(await props.isVisible(), 'Smart Dimension hid a pinned inspector');
        const panel = await props.isVisible() ? await props.boundingBox() : null;
        const { leftLabel, committedLeft } = await outerDimBounds();
        const outerX = leftLabel?.box.left ?? committedLeft?.x;
        assert(Number.isFinite(outerX), 'Could not locate the outer vertical dimension (80) on the canvas');
        assert(!panel || outerX > panel.x + panel.width,
          `Properties covers the vertical dimension row (${JSON.stringify({ panel, outerX, leftLabel, committedLeft })})`);
      };
      await showInspector();
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await waitForCommand(page, 'SMARTDIM');
      await waitRaf(page);
      await screenshot('SmartDim-inspector-preview');
      await checkInspector();
      const previewFits = async () => {
        await screenshot('SmartDim-fit');
        const view = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const { leftLabel, bottomLabel, topLabel, dimLineBelowPx, labelCount } = await outerDimBounds();
        assert(leftLabel && bottomLabel && topLabel,
          `Smart Dimension preview is missing expected outer labels (80, 160, 2x/4x): ${JSON.stringify({ leftLabel, bottomLabel, topLabel, labelCount })}`);
        const leftX = leftLabel.box.left;
        const bottomY = bottomLabel.box.bottom + dimLineBelowPx;
        const topY = topLabel.box.top;
        assert(leftX >= view.x && bottomY <= view.y + view.height && topY >= view.y + 44 && topLabel.box.right <= view.x + view.width,
          'Smart Dimension preview clips the outer dimensions or hides the diameter under the prompt ' +
          JSON.stringify({ view, leftX, bottomY, topY, leftLabel, bottomLabel, topLabel, dimLineBelowPx }));
      };
      await previewFits();
      const activeMethod = () => page.locator('.cli-opt-chip[aria-pressed="true"]').allTextContents();
      assert((await activeMethod()).includes('Auto'), 'Initial Auto strategy is not highlighted');
      await clickChip(page, /^From datum$/i);
      await clickChip(page, /^Auto$/i);
      const method = viewport.width === 1280 ? 'Chain' : 'From datum';
      await clickChip(page, new RegExp('^' + method + '$', 'i'));
      assert((await activeMethod()).includes(method), 'Selected strategy is not highlighted');
      await waitRaf(page);
      await previewFits();
      assert(!(await ents('dimension')).length, 'Preview modified the part');
      await screenshot('SmartDim-preview');
      await showInspector();
      await clickChip(page, /^Apply$/i);
      await waitForNoCommand(page);
      await waitRaf(page);
      await checkInspector();
      const made = await ents('dimension');
      assert(made.length === 7 && made.filter(d => d.dimType === 'diameter').length === 1, 'Expected 2 overall, 4 positions and 1 grouped diameter');
      assert((await ents('line')).filter(l => l.layer === 'CENTER').length === 0, 'Smart Dimension added unwanted centre lines');
      assert((await renderedText()).some(t => t.label.includes('4x')), 'Grouped diameter not drawn');
      await screenshot('SmartDim-applied');
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await waitForNoCommand(page);
      assert((await ents('dimension')).length === 7 && (await lastLogs()).includes('nothing added'),
        'Immediately repeating Smart Dimension should report the existing dimensions');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert(!(await ents('dimension')).length, 'Smart Dimension did not undo in one step');
      assert(!(await ents('line')).some(l => l.layer === 'CENTER'), 'Undo left centre lines behind');
      await framePart();
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await clickChip(page, /^Pick part$/i);
      await clickWorld(80, 0);
      await clickWorld(25, 20);
      await clickWorld(25, 60);
      await clickChip(page, /^Done$/i);
      await waitRaf(page);
      assert((await lastLogs()).includes('Partly selected'), 'Missing partial selection warning');
      await previewFits();
      await screenshot('SmartDim-partial');
      await clickChip(page, /^Apply$/i);
      await waitForNoCommand(page);
      const diameterText = async () => (await ents('dimension')).filter(d => d.dimType === 'diameter').map(d => d.textOverride).join(',');
      assert(await diameterText() === '2x <>', 'Expected the partial two-hole callout');
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await waitRaf(page);
      await screenshot('SmartDim-expand-preview');
      assert(!(await lastLogs()).includes('replaceExisting'), 'Editor showed an MCP-only argument');
      assert(await diameterText() === '2x <>', 'Preview changed the drawing');
      await page.keyboard.press('Escape');
      await waitForNoCommand(page);
      assert(await diameterText() === '2x <>', 'Cancel did not preserve the partial set');
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await clickChip(page, /^Apply$/i);
      await waitForNoCommand(page);
      await waitRaf(page);
      await screenshot('SmartDim-expand-applied');
      assert(await diameterText() === '4x <>', 'The updated set must contain one four-hole callout');
      const rows = (await ents('dimension')).filter(d => d.linearDir === 'horizontal').sort((a,b) => b.textPos.y-a.textPos.y);
      assert(rows.map(d=>d.p2.x-d.p1.x).join(',') === '20,140,160', 'Position dimensions must be inside the overall size');
      assert((await ents('line')).filter(l=>l.layer==='CENTER').length === 0, 'Updating the partial set added unwanted centre lines');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert(await diameterText() === '2x <>', 'Undo should restore the partial set');
      const [partialDxf] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }), submitCli(page, 'DXFOUT'),
      ]);
      const partialBytes = await fs.readFile(await partialDxf.path());
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert(!(await ents('dimension')).length, 'Undo should restore the unannotated plate');
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await clickChip(page, /^Pick part$/i);
      await clickWorld(80, 0);
      await clickChip(page, /^Done$/i);
      await clickChip(page, /^Chain$/i);
      await clickChip(page, /^Apply$/i);
      await waitForNoCommand(page);
      assert((await ents('dimension')).length === 2, 'Pick part measured unselected holes');
      assert(!(await ents('line')).some(l => l.layer === 'CENTER'), 'Inferred symmetry despite a partial selection');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      await clickWorld(80, 0);
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await waitForCommand(page, 'SMARTDIM');
      await clickChip(page, /^Pick part$/i);
      await page.keyboard.press('Enter');
      await clickChip(page, /^Pick part$/i);
      await clickChip(page, /^Done$/i);
      await clickChip(page, /^Auto$/i);
      await screenshot('SmartDim-retained');
      await clickChip(page, /^Pick part$/i);
      await clickWorld(-8, -8);
      await clickWorld(168, 88);
      await clickChip(page, /^Done$/i);
      await clickChip(page, /^Apply$/i);
      await waitForNoCommand(page);
      assert((await ents('dimension')).length === 7, 'Two clicks did not select the whole plate');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      await page.keyboard.press('Escape');
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await clickChip(page, /^Pick part$/i);
      await clickChip(page, /^Window$/i);
      await clickChip(page, /^Done$/i);
      assert((await lastLogs()).includes('Select the part outline'), 'Window > Done did not explain empty selection');
      await clickChip(page, /^Window$/i);
      await clickWorld(8, 8);
      await page.keyboard.press('Enter');
      await clickChip(page, /^Window$/i);
      const start = await worldToPagePoint(page, 8, 8);
      const end = await worldToPagePoint(page, 152, 72);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, {steps: 10});
      await page.mouse.up();
      await waitRaf(page);
      await clickChip(page, /^Done$/i);
      assert((await lastLogs()).includes('Only holes selected'), 'Window drag did not select the four holes');
      assert(!await page.locator('.cli-opt-chip', {hasText: /^Apply$/i}).count(), 'Holes alone offered a fictitious size');
      await screenshot('SmartDim-holes-only');
      await clickWorld(80, 0);
      await clickChip(page, /^Done$/i);
      await clickChip(page, /^Pick part$/i);
      await clickChip(page, /^Window$/i);
      await clickChip(page, /^All$/i);
      await clickChip(page, /^Done$/i);
      await page.keyboard.press('Enter');
      await waitForNoCommand(page);
      assert((await ents('dimension')).length === 7, 'Window > All or Enter did not apply the full preview');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await waitForCommand(page, 'SMARTDIM');
      await page.keyboard.press('Escape');
      await waitForNoCommand(page);
      assert(!(await ents('dimension')).length, 'Esc modified the drawing');
      // The visible outline covers an extra DXF segment. A click on the top
      // edge selects the entire polyline without picking that hidden copy.
      await cli('LINE', '20,0', '140,0', '');
      await page.keyboard.press('Escape');
      for (const preselect of [false,true]) {
        if (!preselect) {
          await clickRibbonTool(page, /^Smart Dimension$/i);
          await clickChip(page, /^Pick part$/i);
        }
        await clickWorld(80,80);
        for (const x of [25,145]) for (const y of [20,60]) await clickWorld(x,y);
        if (preselect) await clickRibbonTool(page, /^Smart Dimension$/i);
        else await clickChip(page, /^Done$/i);
        await waitRaf(page);
        await screenshot(preselect ? 'SmartDim-overlap-preselected' : 'SmartDim-overlap-picked');
        await clickChip(page, /^Apply$/i);
        await waitForNoCommand(page);
        const centers = (await ents('line')).filter(l => l.layer === 'CENTER');
        assert((await ents('dimension')).length === 7 && centers.length === 0,
          'An unpicked duplicate must not change dimensions or add centre lines');
        await clickRibbonTool(page, /^Smart Dimension$/i);
        await waitForNoCommand(page);
        assert((await lastLogs()).toLowerCase().includes('nothing added'), 'Repeat should explain that nothing was added');
        await page.keyboard.press('Control+Z');
        await waitRaf(page);
        assert(!(await ents('dimension')).length && (await ents('line')).length === 1,
          'Undo should keep the original overlapping edge only');
        await page.keyboard.press('Escape');
      }
      // One name per viewport: the 1920 run exports the same bytes as the 1280 run, and opening a file that is
      // already open (same name and bytes) switches to its tab instead of making a fresh copy.
      const partialName = `partial-plate-${viewport.width}.dxf`;
      await page.getByTestId('file-open-input').setInputFiles({
        name: partialName, mimeType: 'application/dxf', buffer: partialBytes,
      });
      await waitForState(page, (n) => document.querySelector('.doc-tab.active')?.textContent.includes(n),
        partialName, 'the saved partial plate to reopen');
      await annotate();
      const existingFits = async phase => {
        await waitRaf(page);
        await screenshot('SmartDim-reopened-' + phase);
        const view = await page.getByTestId('cad-viewport').boundingBox();
        const old = await ents('dimension');
        const total = old.find(d => Math.abs(d.p2.x-d.p1.x) === 160);
        assert(total, 'Existing overall dimension is missing');
        const bottom = await worldToPagePoint(page, 80, total.textPos.y);
        const left = await worldToPagePoint(page, old.find(d => Math.abs(d.p2.y-d.p1.y) === 80).textPos.x, 40);
        assert(bottom.y < view.y + view.height && left.x > view.x,
          'Existing dimensions clipped after DXF reopen in ' + phase + JSON.stringify({view,bottom,left}));
        // A label can be inside the viewport and still be behind a floating message.
        const { topLabel, bottomLabel } = await outerDimBounds();
        assert(topLabel && bottomLabel, 'Missing reopened hole or overall label in ' + phase);
        const messages = page.locator('.drafting-prompt, .command-outcome-bar');
        if (phase === 'cancel') {
          assert(!await messages.count(), 'Cancel left a message over the plate');
          return;
        }
        const message = await messages.boundingBox();
        assert(message, 'Missing Smart Dimension message in ' + phase);
        const start = await worldToPagePoint(page, total.p1.x, total.textPos.y);
        const end = await worldToPagePoint(page, total.p2.x, total.textPos.y);
        const line = { left: Math.min(start.x, end.x), right: Math.max(start.x, end.x), top: bottom.y - 1, bottom: bottom.y + 1 };
        for (const box of [topLabel.box, bottomLabel.box, line]) {
          assert(message.y >= box.bottom || message.y + message.height <= box.top ||
            message.x >= box.right || message.x + message.width <= box.left,
            'Smart Dimension message covers a dimension in ' + phase + JSON.stringify({ message, box }));
        }
        if (phase === 'preview' || phase === 'pick') {
          await messages.locator('.cmd-cancel-x').click({ trial: true, timeout: 2000 });
          if (phase === 'preview') {
            assert((await messages.innerText()).includes('4 holes'), 'Lost the incorrect hole count warning');
          }
        } else {
          const actions = phase === 'move' ? ['zoom', 'dismiss'] : ['zoom', 'dim-layer-move', 'undo', 'dismiss'];
          for (const action of actions) {
            await page.getByTestId('outcome-' + action + '-btn').click({ trial: true, timeout: 2000 });
          }
        }
      };
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await waitForCommand(page, 'SMARTDIM');
      await existingFits('preview');
      await clickChip(page, /^Cancel$/i);
      await waitForNoCommand(page);
      await existingFits('cancel');
      // Leave the new-layer notice open through picking, preview and Apply.
      if (!await page.getByTestId('layer-add-input').isVisible()) {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Layers?$/i);
        await clickRibbonTab(page, 'Annotate');
      }
      await page.getByTestId('layer-add-input').fill('SMART_DIMS');
      await page.getByTestId('layer-add-btn').click();
      const checkLayerNotice = async () => {
        await page.getByTestId('file-notice-make-layer-current').click({ trial: true, timeout: 2000 });
        const notice = await page.getByTestId('file-notice').boundingBox();
        const dock = await page.locator('.smartdim-dock').boundingBox();
        assert(notice && dock && notice.x + notice.width <= dock.x, 'Layer notice overlaps Smart Dimension');
      };
      await clickRibbonTool(page, /^Smart Dimension$/i);
      await clickChip(page, /^Pick part$/i);
      await existingFits('pick');
      await checkLayerNotice();
      await clickChip(page, /^All$/i);
      await clickChip(page, /^Done$/i);
      await checkLayerNotice();
      await page.locator('.drafting-prompt .cmd-cancel-x').click({ trial: true, timeout: 2000 });
      await clickChip(page, /^Apply$/i);
      await waitForNoCommand(page);
      await existingFits('apply');
      await checkLayerNotice();
      assert((await ents('dimension')).length === 7, 'Expected one new position dimension');
      await page.getByTestId('outcome-dim-layer-move-btn').click();
      await existingFits('move');
      await checkLayerNotice();
      await page.getByTestId('outcome-dismiss-btn').click();
      return 'Editable plate dimensions, grouped diameter, preview, Escape and Undo';
    });
    await recordStep(`Automatic dimensions and GD&T builder ${viewport.width}`, 'Ribbon Annotate -> Auto Space / Dim Break / GD&T Tol', 'Menus, canvas result, Undo/Redo', async () => {
      await startBlankViaRibbon(page);
      await watchRenderedText();
      await cli('RECTANG', '0,0', '160,80');
      await cli('CIRCLE', '20,20', '5');
      await cli('DIMLINEAR', '0,0', '0,80', '-15,40');
      await cli('DIMLINEAR', '20,20', '20,70', '-35,45');
      await cli('ZOOM', 'W', '-80,-60', '200,130');
      await annotate();
      const before = await ents('dimension');
      await clickRibbonTool(page, /^Auto Space$/i);
      await waitForCommand(page, 'DIMAUTOSPACE');
      await screenshot('Automatic-layout-preview');
      await clickChip(page, /^Move all/);
      await waitForNoCommand(page);
      await page.keyboard.press('Escape');
      const spaced = await ents('dimension');
      assert(spaced[0].textPos.x < spaced[1].textPos.x && spaced[1].textPos.x === -35,
        `Auto Space did not put 80 outside 50: ${JSON.stringify(spaced.map((d) => d.textPos))}`);
      assert((await renderedText()).some((t) => t.label === '80.00') && (await renderedText()).some((t) => t.label === '50.00'), 'Dimensions no longer render their measurements');
      await screenshot('Automatic-layout-result');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert((await ents('dimension')).every((d, i) => d.textPos.x === before[i].textPos.x), 'Auto Space Undo did not restore both positions');
      await page.keyboard.press('Control+Y');
      await waitRaf(page);
      assert((await ents('dimension'))[0].textPos.x === spaced[0].textPos.x, 'Auto Space Redo lost the outer dimension');

      // Separate crossings on one horizontal dimension: one automatic action replaces two manual operations.
      await startBlankViaRibbon(page);
      await cli('DIMLINEAR', '0,0', '100,0', '50,-30');
      await cli('LINE', '35,-40', '35,-20', '');
      await cli('LINE', '70,-40', '70,-20', '');
      await cli('ZOOM', 'W', '-15,-55', '115,20');
      await annotate();
      const unbroken = (await ents('dimension'))[0];
      const beforeGap = await scenePixel(34.5, -30);
      const beforeCrossing = await scenePixel(35, -30);
      await clickRibbonTool(page, /^Dim Break$/i);
      await clickChip(page, /^Automatic/);
      await waitForNoCommand(page);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      const broken = await byId(unbroken.id);
      assert(broken.breaks.length === 2, `Automatic DIMBREAK did not find both crossings: ${JSON.stringify(broken.breaks)}`);
      const afterGap = await scenePixel(34.5, -30);
      const afterCrossing = await scenePixel(35, -30);
      assert(beforeGap.slice(0, 3).some((channel, i) => Math.abs(channel - afterGap[i]) > 25), `Automatic gap is not visible on canvas: ${beforeGap} -> ${afterGap}`);
      await screenshot('Automatic-breaks-visible');
      const crossingAway = await scenePixel(35, -32);
      assert(afterCrossing.slice(0, 3).some((channel) => channel > 40) && afterCrossing.slice(0, 3).every((channel, i) => Math.abs(channel - crossingAway[i]) < 30), `DIMBREAK erased the crossing line instead of just the dimension stroke: ${beforeCrossing} -> ${afterCrossing}, continuous line ${crossingAway}`);
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert(((await byId(unbroken.id)).breaks ?? []).length === 0, 'One Undo did not remove both automatic breaks');
      await page.keyboard.press('Control+Y');
      await waitRaf(page);
      assert((await byId(unbroken.id)).breaks.length === 2, 'Redo did not restore both automatic gaps');

      // Real crossings at internal vertices and sampled ellipse axes, plus an extension stroke.
      await startBlankViaRibbon(page);
      await cli('DIMLINEAR', '10,0', '110,0', '60,-10');
      await cli('PLINE', '25,-20', '25,-10', '25,0', '');
      await cli('ELLIPSE', '50,-10', '55,-10', '50,0');
      await cli('LINE', '5,-5', '15,-5', '');
      await cli('ZOOM', 'W', '-15,-40', '115,20');
      await annotate();
      const internalDoc = await getActiveDoc(page);
      const internalDim = internalDoc.entities.find((e) => e.type === 'dimension');
      const breakScale = internalDoc.dimStyle?.scale > 0 ? internalDoc.dimStyle.scale : 1;
      const breakHalfGap = (internalDoc.dimStyle?.arrowSize || 2.5) * breakScale * 0.375;
      const gapSample = breakHalfGap * 0.5;
      const beforeVertexGap = await scenePixel(25 - gapSample, -10);
      const beforeExtensionGap = await scenePixel(10, -5 - gapSample);
      const beforeExtensionLine = await scenePixel(10, -5 - breakHalfGap * 1.6);
      await clickRibbonTool(page, /^Dim Break$/i);
      await clickChip(page, /^Automatic/);
      await waitForNoCommand(page);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      const internalBreaks = (await byId(internalDim.id)).breaks ?? [];
      for (const [x, y] of [[25, -10], [45, -10], [55, -10], [10, -5]]) {
        assert(internalBreaks.some((p) => Math.hypot(p.x - x, p.y - y) < 1e-5), `Missing automatic internal/extension crossing ${x},${y}: ${JSON.stringify(internalBreaks)}`);
      }
      assert(internalBreaks.length === 4, 'Internal primitive boundaries produced duplicate automatic gaps');
      const afterVertexGap = await scenePixel(25 - gapSample, -10);
      const afterExtensionGap = await scenePixel(10, -5 - gapSample);
      const afterExtensionLine = await scenePixel(10, -5 - breakHalfGap * 1.6);
      await screenshot('Automatic-internal-and-extension-crossings');
      assert(beforeExtensionLine.slice(0, 3).every((c, i) => Math.abs(c - afterExtensionLine[i]) < 10), 'Break removed the extension line beyond the gap');
      assert(beforeVertexGap.slice(0, 3).some((c, i) => Math.abs(c - afterVertexGap[i]) > 25), 'Polyline vertex gap is not visible');
      assert(beforeExtensionGap.slice(0, 3).some((c, i) => Math.abs(c - afterExtensionGap[i]) > 25), `Automatic extension-line gap is not visible: ${beforeExtensionGap} -> ${afterExtensionGap}`);
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert(((await byId(internalDim.id)).breaks ?? []).length === 0, 'One Undo did not restore all four internal/extension crossings');

      // The manual center is offset: compare the rendered gap interval, not exact point equality.
      await startBlankViaRibbon(page);
      await cli('DIMLINEAR', '10,0', '110,0', '60,-10');
      await cli('DIMLINEAR', '0,-50', '0,50', '60,0');
      await cli('ZOOM', 'W', '-20,-65', '135,65');
      await annotate();
      await clickRibbonTool(page, /^Dim Break$/i);
      await submitCli(page, '60,-9.5');
      await waitForNoCommand(page);
      await annotate();
      const afterOffsetManual = JSON.stringify(await ents('dimension'));
      const uncutCrossingBefore = await scenePixel(59, -10);
      await clickRibbonTool(page, /^Dim Break$/i);
      await clickChip(page, /^Automatic/);
      await waitForNoCommand(page);
      assert(JSON.stringify(await ents('dimension')) === afterOffsetManual, 'Automatic added a second gap despite the offset manual gap already covering the crossing');
      await clickWorld(90, -10);
      await clickRibbonTool(page, /^Dim Break$/i);
      await clickChip(page, /^Automatic/);
      await waitForNoCommand(page);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      assert(JSON.stringify(await ents('dimension')) === afterOffsetManual, 'Selected-only Automatic ignored the neighbour’s physical manual gap');
      const uncutCrossingAfter = await scenePixel(59, -10);
      assert(uncutCrossingAfter.slice(0, 3).every((c, i) => Math.abs(c - uncutCrossingBefore[i]) < 10), 'The previously intact crossing stroke became a hole');
      await screenshot('DIMBREAK-offset-manual-no-double-gap');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert((await ents('dimension')).every((d) => !(d.breaks ?? []).length), 'No-op Automatic introduced an undo step over the manual operation');

      // A typed manual point at an angular arc start must not wrap its 90° arc into a circle.
      await startBlankViaRibbon(page);
      await cli('DIMANGULAR', '0,0', '100,0', '0,100', '50,0');
      await cli('ZOOM', 'W', '-65,-65', '115,115');
      await annotate();
      const angular = (await ents('dimension'))[0];
      const arcDiagonal = 50 / Math.sqrt(2);
      const outsideArcPoints = [[arcDiagonal, -arcDiagonal], [-arcDiagonal, arcDiagonal], [-arcDiagonal, -arcDiagonal]];
      const outsideArcBefore = await Promise.all(outsideArcPoints.map(([x, y]) => scenePixel(x, y)));
      await clickRibbonTool(page, /^Dim Break$/i);
      await submitCli(page, '50,0');
      await waitForNoCommand(page);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      assert((await byId(angular.id)).breaks.length === 1, 'Typed DIMBREAK coordinates were not accepted');
      const outsideArcAfter = await Promise.all(outsideArcPoints.map(([x, y]) => scenePixel(x, y)));
      assert(outsideArcAfter.every((pixel, k) => pixel.slice(0, 3).every((c, i) => Math.abs(c - outsideArcBefore[k][i]) < 10)), 'Arc-start break drew outside the original quarter arc');
      await screenshot('DIMBREAK-typed-arc-start');

      await annotate();
      await clickRibbonTool(page, /^GD&T Tol$/i);
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: /Perpendicularity/ }).click();
      await dialog.getByLabel('Tolerance Value', { exact: true }).fill('0,1');
      await dialog.getByLabel('Primary Datum', { exact: true }).selectOption('C');
      await dialog.getByLabel('Datum 1 modifier', { exact: true }).selectOption('M');
      await dialog.getByRole('button', { name: 'Add control row', exact: true }).click();
      await dialog.getByRole('button', { name: /Parallelism/ }).click();
      await dialog.getByLabel('Tolerance Value', { exact: true }).fill('0.05');
      await dialog.getByLabel('Primary Datum', { exact: true }).selectOption('D');
      await dialog.getByRole('button', { name: 'Edit row 1', exact: true }).click();
      await dialog.getByLabel('Height', { exact: true }).fill('3.5');
      assert((await dialog.getByLabel('Primary Datum', { exact: true }).inputValue()) === 'C', 'Switching control rows lost the chosen datum');
      const frame = dialog.getByRole('group', { name: 'Frame preview' });
      assert((await frame.innerText()).includes('CⓂ') && (await frame.innerText()).includes('0.05'), 'Frame preview did not show independent row cells');
      assert(await frame.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return [...el.querySelectorAll('button')].every((row) => row.getBoundingClientRect().bottom <= bounds.bottom + 1)
          && el.nextElementSibling.getBoundingClientRect().top >= bounds.bottom - 1;
      }), 'A control row is clipped inside the frame preview');
      const overflow = await dialog.evaluate((el) => ({ width: el.scrollWidth - el.clientWidth, bottom: el.getBoundingClientRect().bottom }));
      assert(overflow.width <= 1 && overflow.bottom <= viewport.height, `GD&T builder overflows at ${viewport.width}: ${JSON.stringify(overflow)}`);
      await screenshot('GDT-builder-two-rows');
      await placeFromDialog(/Place on Canvas/i);
      // Escape must preserve the complete builder draft.
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal-card');
      assert((await dialog.getByRole('group', { name: 'Frame preview' }).innerText()).includes('CⓂ'), 'Esc lost the frame builder draft');
      await dialog.getByLabel(/Leader arrow to the feature/).uncheck();
      await placeFromDialog(/Place on Canvas/i);
      const frameIds = await idsOf('tolerance');
      await clickWorld(10, -20);
      await waitForNoCommand(page);
      const [tol] = await newest('tolerance', frameIds);
      assert(tol?.rawRows?.length === 2 && tol.rawRows[0][0] === '⊥' && tol.rawRows[1][0] === '∥' && tol.rawRows[0].includes('CⓂ') && tol.rawRows[1].includes('D'), `Built GD&T rows incorrect: ${JSON.stringify(tol?.rawRows)}`);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      const drawnLabels = (await renderedText()).map((t) => t.label);
      assert(
        drawnLabels.includes('C') && drawnLabels.includes('M') && !drawnLabels.some((l) => /[ⓂⓁⓈⓅ]/.test(l)),
        `Built datum cell CⓂ must render as C + circled M (got ${JSON.stringify(drawnLabels.slice(-12))})`,
      );
      await screenshot('GDT-builder-placed');
      await page.keyboard.press('Control+Z');
      await waitRaf(page);
      assert(!(await byId(tol.id)), 'One Undo did not remove the complete stacked GD&T frame');
      await page.keyboard.press('Control+Y');
      await waitRaf(page);
      assert((await byId(tol.id)).rawRows.length === 2, 'Redo lost a control row');
      return 'Shorter 50 inside longer 80; two crossing gaps in one action with visible empty strokes; GD&T frame built entirely with menus and numeric fields, draft/Undo/Redo intact';
    });
  }
  await page.keyboard.press('Escape');
  return clicks;
}

export default {
  id: 'advanced_annotate_gdt',
  title: 'All 17 commands: number fields, canvas placement (GD&T/Field/Table/Data Link/Worksheet), verb-first + noun-first dims, section styles, Esc/Undo',
  commands: COMMANDS,
  async run(ctx) {
    const width = Number(process.env.ANNOTATE_REVIEW_WIDTH);
    const { page, context, guards } = await ctx.openWorkflowPage(width ? { viewport: { width, height: width === 1280 ? 900 : 1080 } } : {});
    try {
      // This group types x,y coordinates, also where a distance may be given (ELLIPSE other axis 50,0): it plays a user
      // who has chosen "Separates x and y" for Comma on the command line, so the one-time question (#252) does not come.
      await page.evaluate(() => {
        localStorage.setItem('desk2d_command_comma_v1', 'separator');
        window.dispatchEvent(new StorageEvent('storage', { key: 'desk2d_command_comma_v1', newValue: 'separator' }));
      });
      await runWorkflow(ctx, page);
      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
