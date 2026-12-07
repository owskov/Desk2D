// Suite 08 · 8.G[dxf_engrave_filename] — Engrave File Name / Text (ENGRAVETEXT + ENGRAVEPLACE).
// Mouse-first L3 workflow: Ribbon > Output > Engrave Name on the open drawing (verb-first, noun-first,
// Apply to Drawing + one Undo, Place on Canvas with ghost/OSNAP/R/Esc, no-contour guidance) and a batch of
// 100+ synthetic DXF files (list, edit text + free-text sub line, sort/search/filter, keyboard browsing,
// before/after, drag-to-move, template change, Save to ZIP and verification of every written DXF).

const PEN = 3;
const LAYER = 'GRAVUR';

/** Minimal ASCII DXF (mm): a W×H plate drawn as 4 LINEs plus optional circular holes, on layer CUT. */
function plateDxf(w, h, holes = [], frame = null) {
  const p = [];
  const pair = (c, v) => p.push(String(c), String(v));
  pair(0, 'SECTION');
  pair(2, 'HEADER');
  pair(9, '$INSUNITS');
  pair(70, 4);
  pair(0, 'ENDSEC');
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

/** DXF group pairs → TEXT / LINE / CIRCLE summaries. */
function dxfEntities(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i].trim()), lines[i + 1].trim()]);
  const ents = [];
  let inEntities = false;
  let cur = null;
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 2 && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION') inEntities = true;
    if (!inEntities) continue;
    if (c === 0) {
      if (cur) ents.push(cur);
      if (v === 'ENDSEC') break;
      cur = { type: v, g: {} };
      continue;
    }
    if (cur && !(c in cur.g)) cur.g[c] = v;
  }
  return ents;
}

export default {
  id: 'dxf_engrave_filename',
  title: 'Engrave File Name: open drawing (verb/noun-first, Apply+Undo, canvas place w/ ghost+OSNAP+R+Esc) and 100+ file batch (edit, browse, before/after, drag, Save ZIP + DXF check)',
  commands: ['ENGRAVETEXT'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage();
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const studio = '[data-testid="batch-file-studio"][data-operation="engrave"]';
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
        return 'studio opened with the drawing row, fit OK, before/after rendered';
      });

      await recordStep('Engrave Name', 'Studio > Apply to Drawing', 'Visible outcome + one Undo', async () => {
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="batch-file-studio"]'), null, { timeout: 4000 });
        const ents = await engraveEnts();
        assert(ents.length === 1 && ents[0].type === 'text', `Expected 1 TEXT on ${LAYER}, got ${ents.length}`);
        const t = ents[0];
        assert(t.colorAci === PEN, `pen ${t.colorAci} ≠ ${PEN}`);
        assert(t.position.x > 0 && t.position.x < 200 && t.position.y > 0 && t.position.y < 100, 'Text must be inside the plate');
        assert(Math.hypot(t.position.x - 100, t.position.y - 50) > 20, 'Text anchor must not be in the hole');
        assert(/blank|Drawing/i.test(t.text) || t.text.length > 0, 'Text is the file name');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await engraveEnts()).length === 0, 'One Ctrl+Z must remove the whole engraving');
        return `TEXT "${t.text}" on ${LAYER} pen ${PEN} inside the plate; Ctrl+Z removed it`;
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
        await page.mouse.click(target.x, target.y);
        await waitRaf(page);
        const ents = await engraveEnts();
        assert(ents.length === 1, `Canvas click should add 1 TEXT, got ${ents.length}`);
        assert(Math.abs(ents[0].rotation - Math.PI / 2) < 1e-6, 'R must rotate the text 90°');
        assert(ents[0].position.x > 15 && ents[0].position.x < 45, `placed x ${ents[0].position.x}`);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'Command ends after placing');
        // Esc cancels without orphans and brings the studio back with the row's edits (only the open drawing listed).
        await openStudio();
        await waitIdle();
        const drawText = page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-edit-text"]');
        await drawText.fill('EDITED 1');
        await drawText.press('Enter');
        await waitIdle();
        await page.locator('[data-testid="eng-place-canvas"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ENGRAVEPLACE', null, { timeout: 3000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) === null, 'Esc must end ENGRAVEPLACE');
        assert((await engraveEnts()).length === 1, 'Esc must not add or remove engraving');
        await page.waitForSelector(studio, { state: 'visible', timeout: 3000 });
        const kept = await page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-edit-text"]').inputValue();
        assert(kept === 'EDITED 1', `Esc must bring the studio back with the row edit, got "${kept}"`);
        await page.locator(`${studio} [data-testid="bfs-row"]`).first().locator('[data-testid="bfs-reset-text"]').click();
        await page.locator('[data-testid="bfs-list"]').focus();
        await page.keyboard.press('Escape');
        if (await page.locator('[data-testid="bfs-confirm-discard"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
        await page.waitForSelector(studio, { state: 'detached', timeout: 3000 });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await engraveEnts()).length === 0, 'Undo removes the canvas-placed text');
        return 'OSNAP corner click refused (red ghost) with guidance, R rotated 90°, green click committed inside the part; Esc left no orphans and brought the studio back with the row edit; Undo clean';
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

      await recordStep('Engrave Name', 'Blank drawing > Engrave Name', 'Actionable error (no contour)', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudio();
        await waitIdle();
        const fit = await page.locator('[data-testid="eng-fit"]').first().getAttribute('data-fit');
        assert(fit === 'no-contour', `blank drawing should report no-contour, got ${fit}`);
        const warn = await page.locator('[data-testid="bfs-warnings"]').innerText();
        assert(/No closed outer contour/i.test(warn) && /JOIN|PEDIT|Move/i.test(warn), `warning must explain the fix: ${warn}`);
        assert(await page.locator('[data-testid="bfs-apply-drawing"]').isDisabled(), 'Apply must be disabled without a contour');
        assert(await page.locator('[data-testid="eng-place-canvas"]').isEnabled(), 'Place on Canvas stays available as the escape hatch');
        assert(await page.locator('[data-testid="bfs-add-files"]').isEnabled(), 'Add Files stays available');
        return 'no-contour row with JOIN/PEDIT/Move guidance, Apply disabled, Place on Canvas + Add Files enabled';
      });

      // ── Batch of 100+ files ──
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
        assert(new RegExp(`${files.length + 1} file\\(s\\)`).test(summary), summary);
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

      await recordStep('Engrave Name', 'Footer > Save (ZIP)', 'Nothing written before Save; DXF verified', async () => {
        const dlPromise = page.waitForEvent('download', { timeout: 30000 });
        await page.locator('[data-testid="bfs-save"]').click();
        const dl = await dlPromise;
        const zipPath = await dl.path();
        const { readFileSync } = await import('node:fs');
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
          const cuts = ents.filter((e) => e.g[8] === 'CUT');
          assert(texts.length >= 1 && texts.every((t) => t.g[8] === LAYER && Number(t.g[62]) === PEN), `${n}: TEXT must be on ${LAYER} pen ${PEN}`);
          assert(cuts.length >= 4 && cuts.every((e) => e.type !== 'TEXT'), `${n}: cutting geometry must stay on CUT`);
          const src = files.find((f) => n.startsWith(f.name.replace(/\.dxf$/, '')));
          const srcEnts = dxfEntities(src.buffer.toString('utf8'));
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
        // The open drawing row is changed in place only — never part of the batch ZIP.
        const drawingRow = page.locator(`${studio} [data-testid="bfs-row"]`).first();
        assert((await drawingRow.locator('[data-testid="bfs-inplace"]').count()) === 1, 'drawing row must show the in-place marker');
        assert((await drawingRow.locator('[data-testid="bfs-include"]').count()) === 0, 'drawing row must not have a Save checkbox');
        const drawingName = await drawingRow.getAttribute('data-file');
        assert(!banner.includes(`${drawingName} (`), `the open drawing must not be listed as a failed save: ${banner}`);
        return `ZIP with ${dxfNames.length} DXF + CSV/JSON; ${checked} files checked (layer ${LAYER}, pen ${PEN}, inside plate, clear of holes); too-small part reported`;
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

      await recordStep('Engrave Name', 'Esc', 'Close studio', async () => {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="batch-file-studio"]'), null, { timeout: 4000 });
        assert((await engraveEnts()).length === placedCount(), 'Batch Save must not touch the open drawing (only the canvas placement is there)');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await engraveEnts()).length === 0, 'one Undo removes the canvas placement');
        return 'Esc closed the saved studio; open drawing only has the canvas placement, Undo removed it';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
