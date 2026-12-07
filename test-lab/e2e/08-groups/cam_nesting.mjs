// Suite 08 · 8.G[cam_nesting] — CNC / CAM preview group, real mouse-first workflows (AGENTS.md §7).
// Test cases follow the group's internal review checklist: Geometry Doctor keeps rectangles and removes double strokes,
// Cut List counts holes inside their panel and places the table on the canvas, Dog-bones / Kerf Offset work verb-first
// and noun-first, CNC / CAM Studio exports real G-code (G21/G20, S/F, G2/G3) and blocks a wrong cutter.
// FINGERJOINT / TABSLOT were removed from the group on purpose; the blind G-code export in Nesting Studio stays removed.

const PROMPT = '[data-testid="cli-prompt"]';

async function promptText(page) {
  return ((await page.locator(PROMPT).count()) > 0 ? await page.locator(PROMPT).innerText() : '').trim();
}

async function waitPrompt(page, re, timeout = 4000) {
  await page.waitForFunction(
    (src) => new RegExp(src, 'i').test(document.querySelector('[data-testid="cli-prompt"]')?.textContent || ''),
    re.source,
    { timeout },
  );
}

async function waitNoCommand(page, timeout = 4000) {
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout });
}

async function clickChip(page, re) {
  const chip = page.locator('.cli-opt-chip', { hasText: re }).first();
  await chip.waitFor({ state: 'visible', timeout: 4000 });
  await chip.click();
}

async function lastLogs(page) {
  return page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
}

async function overlayPixels(page) {
  return page.evaluate(() => {
    const ov = document.querySelector('[data-testid="cad-overlay-canvas"]');
    if (!ov) return 0;
    const d = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 16) if (d[i] > 20) n++;
    return n;
  });
}

function bbox(ent) {
  const xs = ent.vertices.map((v) => v.x);
  const ys = ent.vertices.map((v) => v.y);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), minX: Math.min(...xs), minY: Math.min(...ys) };
}

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;

export default {
  id: 'cam_nesting',
  title: 'CNC / CAM: Geometry Doctor, Cut List, Dog-bones, Kerf Offset & CNC / CAM Studio (verb/noun-first, canvas table, G-code, Esc/Undo)',
  commands: ['GEOMDOCTOR', 'CUTLIST', 'DOGBONE', 'KERFCOMP', 'GCODEOUT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();

    const rect = async (x1, y1, x2, y2) => {
      await submitCli(page, 'RECTANG');
      await submitCli(page, `${x1},${y1}`);
      await submitCli(page, `${x2},${y2}`);
      await waitNoCommand(page);
    };
    const line = async (a, b) => {
      await submitCli(page, 'LINE');
      await submitCli(page, a);
      await submitCli(page, b);
      await submitCli(page, '');
      await waitNoCommand(page);
    };
    const zoomExtents = async () => {
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await waitNoCommand(page).catch(() => {});
      await waitRaf(page);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    // One click on the toolbar Undo button (mouse-first; a canvas click would start a selection window)
    const undo = async () => {
      const rev = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      await page.locator('button[title^="Undo"]').first().click();
      await page.waitForFunction((r) => window.__DESK2D_TEST__.getStateSummary().docRevision > r, rev, { timeout: 4000 });
      await waitRaf(page);
    };

    try {
      // 1. Every command of the group has a visible Ribbon button (Output › CNC, Laser & Nesting, Preview ON)
      await recordStep('CNC / CAM', 'Ribbon > Output', 'Ribbon reachable (all 5 commands)', async () => {
        await startBlankViaRibbon(page);
        await clickRibbonTab(page, 'Output');
        for (const label of [/^Geometry Doctor$/i, /^Dog-bones$/i, /^Kerf Offset$/i, /^CNC \/ CAM$/i, /^Cut List$/i]) {
          const btn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: label }).first();
          assert(await btn.isVisible(), `Ribbon button ${label} not visible on Output`);
        }
        return 'Geometry Doctor, Dog-bones, Kerf Offset, CNC / CAM, Cut List visible on Output';
      });

      // 2. GEOMDOCTOR — verb-first preview, Esc leaves the drawing untouched, Apply joins loose lines, removes the double
      //    stroke and keeps the drawn rectangle a 4-corner rectangle; one Undo reverts everything.
      await recordStep('Geometry Doctor', 'Ribbon > Output > Geometry Doctor', 'Verb-First preview + Esc + Apply + Undo', async () => {
        await startBlankViaRibbon(page);
        await line('0,0', '100,0');
        await line('100,0', '100,60');
        await line('100,60', '0,60');
        await line('0,60', '0,0');
        await line('0,0', '100,0'); // double stroke
        await rect(200, 0, 300, 60);
        await zoomExtents();
        const before = await getActiveDoc(page);
        assert(before.entities.length === 6, `setup expected 6 entities, got ${before.entities.length}`);
        const rectBefore = before.entities.find((e) => e.type === 'polyline');

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Geometry Doctor$/i);
        await waitPrompt(page, /GEOMDOCTOR \(the whole drawing\) will fix/);
        const plan = await promptText(page);
        assert(/join loose lines into 1 closed outline/i.test(plan) && /duplicate/i.test(plan), `Doctor plan unclear: ${plan}`);
        assert((await getActiveDoc(page)).entities.length === 6, 'Doctor changed the drawing before Apply (no preview-first)');
        assert((await overlayPixels(page)) > 25, 'Doctor preview highlight not drawn');
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        assert((await getActiveDoc(page)).entities.length === 6, 'Esc changed the drawing');

        await clickRibbonTool(page, /^Geometry Doctor$/i);
        await clickChip(page, /^Apply fixes$/i);
        await waitNoCommand(page);
        const after = await getActiveDoc(page);
        const closed = after.entities.filter((e) => e.type === 'polyline' && e.closed);
        assert(after.entities.filter((e) => e.type === 'line').length === 0, 'Loose lines left after Apply');
        assert(closed.length === 2, `expected 2 closed outlines, got ${closed.length}`);
        const joined = closed.find((e) => e.id !== rectBefore.id);
        const jb = bbox(joined);
        assert(near(jb.w, 100) && near(jb.h, 60) && joined.vertices.length === 4, `joined outline wrong: ${JSON.stringify(jb)} / ${joined.vertices.length} vertices`);
        assert(joined.vertices.every((v) => !v.bulge), 'joined rectangle got curved edges');
        const rectAfter = after.entities.find((e) => e.id === rectBefore.id);
        assert(rectAfter && rectAfter.vertices.length === 4 && rectAfter.vertices.every((v) => !v.bulge), 'drawn rectangle changed / became curved');

        await undo();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 6, null, { timeout: 4000 });
        return `preview-first, Esc no-op, Apply → 2 closed 4-corner outlines, double stroke gone, 1 Undo restores 6 objects`;
      });

      // 3. GEOMDOCTOR noun-first: a window selection limits the repair to the selected objects
      await recordStep('Geometry Doctor', 'Canvas window selection → Ribbon', 'Noun-First (selection scope)', async () => {
        const a = await worldToPagePoint(page, -10, -10);
        const b = await worldToPagePoint(page, 110, 70);
        await page.mouse.move(a.x, a.y);
        await waitRaf(page);
        await page.mouse.down();
        const ov0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayRevision);
        await page.mouse.move(b.x, b.y, { steps: 10 });
        await page.waitForFunction((r) => window.__DESK2D_TEST__.getStateSummary().overlayRevision > r, ov0, { timeout: 3000 });
        await page.mouse.up();
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(sel === 5, `window should select the 5 loose lines, got ${sel} (box ${JSON.stringify([a, b])}, entities ${(await getActiveDoc(page)).entities.length})`);
        await clickRibbonTool(page, /^Geometry Doctor$/i);
        await waitPrompt(page, /GEOMDOCTOR \(5 selected objects\) will fix/);
        await clickChip(page, /^Apply fixes$/i);
        await waitNoCommand(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 2, `noun-first repair expected 2 outlines, got ${doc.entities.length}`);
        await undo();
        return 'scope = 5 selected lines, the unselected rectangle stays untouched';
      });

      // 4. CUTLIST — verb-first on a panel with a hole: hole counted inside the panel, material + thickness asked,
      //    table placed with a live ghost where the user clicks, one Undo removes it.
      await recordStep('Cut List', 'Ribbon > Output > Cut List', 'Verb-First + canvas ghost placement + Undo', async () => {
        await startBlankViaRibbon(page);
        await rect(0, 0, 300, 200);
        await rect(100, 100, 180, 140);
        await zoomExtents();
        await submitCli(page, 'ZOOM 0.5X'); // room beside the panel for the table
        await waitRaf(page);
        await clickRibbonTool(page, /^Cut List$/i);
        await waitPrompt(page, /1 panel/);
        const p = await promptText(page);
        assert(/1 hole/i.test(p) && /Material and thickness/i.test(p), `Cut list prompt unclear: ${p}`);
        await submitCli(page, 'Birch 18');
        await waitPrompt(page, /Click where to place the table/);
        const at = await worldToPagePoint(page, 360, 200);
        await page.mouse.move(at.x, at.y, { steps: 4 });
        await waitRaf(page);
        const ghost = await overlayPixels(page);
        assert(ghost > 25, `no ghost table before click (${ghost} px)`);
        await page.mouse.click(at.x, at.y);
        await waitNoCommand(page);
        assert(!(await page.locator('.modal-card').count()), 'a modal covers the placed table');
        const doc = await getActiveDoc(page);
        const tbl = doc.entities.find((e) => e.type === 'table');
        assert(tbl, 'no table placed');
        assert(near(tbl.position.x, 360, 1) && near(tbl.position.y, 200, 1), `table not at the click: ${JSON.stringify(tbl.position)}`);
        assert(tbl.rows === 2 && tbl.cells[1][1] === 'Birch' && tbl.cells[1][2] === '18' && tbl.cells[1][7] === '1', `table data wrong: ${JSON.stringify(tbl.cells)}`);
        assert(/300/.test(tbl.cells[1][3]) && /200/.test(tbl.cells[1][4]), `panel size wrong: ${JSON.stringify(tbl.cells[1])}`);
        await undo();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 4000 });
        return `1 panel 300×200 + 1 hole, Birch 18, ghost ${ghost} px, table at click, Undo removes it`;
      });

      // 5. CUTLIST error guidance: only open outlines → explained, 1-click Geometry Doctor, back into the cut list
      await recordStep('Cut List', 'Ribbon > Output > Cut List (open outlines)', 'Actionable error + 1-click fix', async () => {
        await startBlankViaRibbon(page);
        await line('0,0', '120,0');
        await line('120,0', '120,80');
        await line('120,80', '0,80');
        await line('0,80', '0,0');
        await zoomExtents();
        await clickRibbonTool(page, /^Cut List$/i);
        await waitPrompt(page, /No closed panels found/);
        await clickChip(page, /^Fix 4 open outlines/i);
        await waitPrompt(page, /GEOMDOCTOR .* will fix: .*join loose lines into 1 closed outline/);
        await clickChip(page, /^Apply fixes$/i);
        await waitPrompt(page, /CUTLIST: 1 panel/);
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 1 && doc.entities[0].type === 'polyline' && doc.entities[0].closed, 'repair did not leave 1 closed panel');
        assert(!doc.entities.some((e) => e.type === 'table'), 'Esc left an orphan table');
        return 'open outlines explained → Fix → Apply → cut list continues with 1 panel; Esc leaves no table';
      });

      // 6. DOGBONE verb-first (pick on canvas) — auto mode relieves the pocket corners, never the outside corners
      await recordStep('Dog-bones', 'Ribbon > Output > Dog-bones', 'Verb-First pick + auto default + Esc/Undo', async () => {
        await startBlankViaRibbon(page);
        await rect(0, 0, 200, 100);
        await rect(50, 30, 110, 70);
        await zoomExtents();
        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /Select the closed pockets/);
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        assert((await getActiveDoc(page)).entities.every((e) => e.vertices.length === 4), 'Esc in selection changed geometry');

        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /Select the closed pockets/);
        await clickWorld(80, 30); // pocket bottom edge
        await submitCli(page, '');
        await waitPrompt(page, /router bit diameter/);
        const chips = await page.locator('.cli-opt-chip').allInnerTexts();
        assert(chips.some((c) => /Every corner \(also outside/i.test(c)), `option chips do not explain "every corner": ${chips.join(' | ')}`);
        await submitCli(page, '6');
        await waitNoCommand(page);
        const doc = await getActiveDoc(page);
        const [outer, pocket] = [...doc.entities].sort((a, b) => bbox(b).w - bbox(a).w);
        assert(outer.vertices.length === 4, 'outer outline corners were notched in auto mode');
        assert(pocket.vertices.length > 4 && pocket.vertices.some((v) => v.bulge), `pocket got no reliefs (${pocket.vertices.length} vertices)`);
        assert(/4 dog-bone reliefs/i.test(await lastLogs(page)), 'result not reported');
        await undo();
        const reverted = await getActiveDoc(page);
        assert(reverted.entities.every((e) => e.vertices.length === 4), 'Undo did not revert the reliefs');
        return 'pick pocket → 6 mm → 4 reliefs on the pocket only; Esc no-op; Undo reverts';
      });

      // 7. DOGBONE noun-first + error guidance on a plain outline
      await recordStep('Dog-bones', 'Canvas click → Ribbon', 'Noun-First + "nothing to relieve" guidance', async () => {
        await clickWorld(0, 50); // outer outline only
        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /router bit diameter/);
        await submitCli(page, '6');
        await waitNoCommand(page);
        assert(/Nothing to relieve/i.test(await lastLogs(page)), 'plain outline: no actionable explanation');
        assert((await getActiveDoc(page)).entities.every((e) => e.vertices.length === 4), 'plain outline was modified');
        return 'selected outline goes straight to the bit prompt; no inside corners → explained, nothing changed';
      });

      // 8. KERFCOMP — verb-first whole drawing, toolpaths on CAM_KERF (outer +½, hole −½), re-run replaces, Undo
      await recordStep('Kerf Offset', 'Ribbon > Output > Kerf Offset', 'Verb-First + exact offsets + re-run + Undo', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape'); // clear the selection → verb-first
        await clickRibbonTool(page, /^Kerf Offset$/i);
        await waitPrompt(page, /KERFCOMP \(every part in the drawing\).*bit diameter/);
        await submitCli(page, '6');
        await waitNoCommand(page);
        let doc = await getActiveDoc(page);
        let kerf = doc.entities.filter((e) => e.layer === 'CAM_KERF');
        assert(kerf.length === 2, `expected 2 kerf toolpaths, got ${kerf.length}`);
        const sizes = kerf.map(bbox).sort((a, b) => b.w - a.w);
        assert(near(sizes[0].w, 206) && near(sizes[0].h, 106), `outer kerf not +3 mm per side: ${JSON.stringify(sizes[0])}`);
        assert(near(sizes[1].w, 54) && near(sizes[1].h, 34), `hole kerf not −3 mm per side: ${JSON.stringify(sizes[1])}`);
        assert(doc.entities.filter((e) => e.layer !== 'CAM_KERF').length === 2, 'source outlines changed');
        // Noun-first re-run on the hole only replaces its own toolpath (Esc clears the new toolpaths' selection first)
        await page.keyboard.press('Escape');
        await clickWorld(80, 30);
        await clickRibbonTool(page, /^Kerf Offset$/i);
        await waitPrompt(page, /KERFCOMP \(1 selected object\)/);
        await submitCli(page, '3');
        await waitNoCommand(page);
        doc = await getActiveDoc(page);
        kerf = doc.entities.filter((e) => e.layer === 'CAM_KERF');
        assert(kerf.length === 2, `re-run stacked toolpaths: ${kerf.length}`);
        assert(kerf.some((k) => near(bbox(k).w, 57)), 'hole toolpath not replaced by the 3 mm one');
        await undo();
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.layer === 'CAM_KERF').some((k) => near(bbox(k).w, 54)), 'Undo did not restore the 6 mm hole path');
        return 'outer 206×106, hole 54×34 on CAM_KERF; noun-first re-run replaces (no stacking); Undo';
      });

      // 9. GCODEOUT — CNC / CAM Studio: no dead end, cutter mismatch blocked with 1-click fix, real G-code file
      await recordStep('CNC / CAM Studio', 'Ribbon > Output > CNC / CAM', 'Studio blockers + G-code file content + Esc', async () => {
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        const dead = await inspectOpenModalForDeadEnd(page);
        assert(!dead.deadEnd, `CNC / CAM Studio is a dead end: ${JSON.stringify(dead)}`);
        const body = await page.locator('.modal-card').innerText();
        for (const step of [/Clean geometry/i, /Dog-bone corners/i, /Kerf toolpaths/i, /Router G-code/i]) assert(step.test(body), `workflow step ${step} not visible`);
        // Drawing has 6 mm hole + 3 mm part paths → mixed / wrong widths for the default bit must block the export
        const blocker = page.locator('[data-testid="cam-gcode-blocker"]');
        await blocker.waitFor({ state: 'visible', timeout: 3000 });
        await page.locator('[data-testid="cam-export-gcode"]').click();
        assert(/G-code export blocked/i.test(await page.locator('[data-testid="cam-status"]').innerText()), 'wrong-size kerf paths were exported');
        await page.locator('[data-testid="cam-reapply-kerf-for-bit"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-gcode-blocker"]'), null, { timeout: 4000 });
        await page.locator('[data-testid="cam-spindle"]').fill('18000');
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const fs = await import('node:fs');
        const gcode = fs.readFileSync(await dl.path(), 'utf8');
        assert(/^G21/m.test(gcode), 'mm drawing must export G21');
        assert(/S18000/.test(gcode) && /F\d+/.test(gcode), 'spindle S / feed F missing');
        assert(/Outer Profile/.test(gcode) && /Inner Cutout/.test(gcode), 'part / hole classification missing');
        assert(/Holding tab/.test(gcode), 'holding tabs missing');
        const status = await page.locator('[data-testid="cam-status"]').innerText();
        assert(/Exported GRBL G-code \(G21 mm\)/.test(status), `no visible outcome: ${status}`);
        assert(await page.locator('[data-testid="cam-toolpath-preview"]').isVisible(), 'toolpath preview not shown after export');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return `blocked wrong cutter → 1-click re-apply → G21 file with S18000, F, outer/inner, tabs (${gcode.split('\n').length} lines)`;
      });

      // 10. GCODEOUT inch drawing → G20 + G2/G3 arcs; empty drawing → actionable message (no blind export)
      await recordStep('CNC / CAM Studio', 'Inch template → CNC / CAM', 'G20 inch + G2/G3 arcs + empty-drawing guidance', async () => {
        await page.locator('select[title="Open Sample Drawing or Blank Template"]').selectOption('blank-in');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 6000 });
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-simulate"]', { timeout: 4000 });
        assert(/G20 inch|\(in\)/i.test(await page.locator('.modal-card').innerText()), 'inch drawing does not show inch G-code units');
        await page.locator('[data-testid="cam-simulate"]').click();
        assert(/Nothing to cut/i.test(await page.locator('[data-testid="cam-status"]').innerText()), 'empty drawing: no actionable message');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '5,5');
        await submitCli(page, '3');
        await waitNoCommand(page);
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const fs = await import('node:fs');
        const gcode = fs.readFileSync(await dl.path(), 'utf8');
        assert(/^G20/m.test(gcode), 'inch drawing did not export G20');
        assert(/^G[23] /m.test(gcode), 'circle not written as G2/G3 arcs');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'inch drawing → G20 + G2/G3; empty drawing → "Nothing to cut" guidance';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 300)}`);
    } finally {
      await context.close();
    }
  },
};
