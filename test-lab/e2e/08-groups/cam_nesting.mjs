import { selectLanguage } from '../select-language.mjs';
// Suite 08 · 8.G[cam_nesting] — CNC / CAM preview group, real mouse-first workflows (AGENTS.md §7).
// Test cases follow the group's internal review checklist: Geometry Doctor keeps rectangles and removes double strokes,
// Cut List counts holes inside their panel and places the table on the canvas, Dog-bones / Kerf Offset work verb-first
// and noun-first, CNC / CAM Studio exports real G-code (G21/G20, S/F, G2/G3) and blocks a wrong cutter.
// FINGERJOINT / TABSLOT were removed from the group on purpose; the blind G-code export in Nesting Studio stays removed.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const PROMPT = '[data-testid="cli-prompt"]';

async function promptText(page) {
  return ((await page.locator(PROMPT).count()) > 0 ? await page.locator(PROMPT).innerText() : '').trim();
}

async function waitPrompt(page, re, timeout = 4000) {
  try {
    await page.waitForFunction(
      (src) => new RegExp(src, 'i').test(document.querySelector('[data-testid="cli-prompt"]')?.textContent || ''),
      re.source,
      { timeout },
    );
  } catch {
    const s = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    throw new Error(`prompt ${re} not shown; prompt="${await promptText(page)}", selection=${s.selectionIds.length}, logs=${s.lastLogs.slice(-2).join(' | ')}`);
  }
}

async function waitNoCommand(page, timeout = 4000) {
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand === null, null, { timeout });
}

async function clickChip(page, re) {
  const chip = page.locator('.cli-opt-chip', { hasText: re }).first();
  await chip.waitFor({ state: 'visible', timeout: 4000 });
  await chip.click();
}

async function waitLog(page, re, timeout = 4000) {
  try {
    await page.waitForFunction((src) => new RegExp(src, 'i').test(window.__DESK2D_TEST__.getStateSummary().lastLogs.join(' ')), re.source, { timeout });
  } catch {
    throw new Error(`log ${re} not shown; logs=${(await lastLogs(page)).slice(-300)}`);
  }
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
    // Existing file comparisons intentionally keep drawing coordinates and release the waste.
    const reviewTravelAndWaste = async () => {
      const release = page.getByTestId('cam-release-inner');
      if (await release.count() && await release.getAttribute('aria-pressed') !== 'true') await release.click();
      const travel = page.getByTestId('cam-check-travel');
      if (await travel.count()) await travel.check();
    };
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const captureDir = process.env.CAM_WORKFLOW_SCREENSHOTS;
    const captureWidth = Number(process.env.CAM_WORKFLOW_WIDTH || 1440);
    const viewport = { width: captureWidth, height: captureWidth === 1920 ? 1080 : captureWidth === 1280 ? 720 : 900 };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });

    const assertCommandFits = async () => {
      await waitRaf(page);
      const clipped = await page.evaluate(() => {
        const viewport = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
        return [...document.querySelectorAll('.cli-prompt, .cli-opt-chip, .cli-input, .cli-history-toggle, .canvas-command-banner')]
          .filter((element) => {
            const box = element.getBoundingClientRect();
            if (box.width === 0 || box.height === 0) return false;
            const left = element.matches('.canvas-command-banner') ? viewport.left : 0;
            const right = element.matches('.canvas-command-banner') ? viewport.right : innerWidth;
            return box.left < left - 1 || box.right > right + 1
              || element.scrollWidth > element.clientWidth + 1
              || (element.matches('.cli-input') && box.width < 100);
          })
          .map((element) => element.textContent.trim() || element.className);
      });
      assert(clipped.length === 0, `Clipped command controls at ${viewport.width}px: ${clipped.join(' | ')}`);
    };

    const capture = async (name) => {
      if (!captureDir) return;
      const dir = path.join(captureDir, String(viewport.width));
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
    };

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
    // Esc until nothing is selected (a command's result selection can land a frame after the command ends)
    const clearSelection = async () => {
      await waitRaf(page);
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        if ((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length)) === 0) return;
      }
      throw new Error('selection could not be cleared with Esc');
    };
    // Park the pointer before sampling the scene, so hover highlights and the overlay do not count.
    const parkPointer = async () => {
      await page.mouse.move(4, 4);
      await waitRaf(page);
    };
    const snapshotScene = async () => {
      await parkPointer();
      await page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
        window.__camSceneSnap = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      });
    };
    const scenePixels = async (x0, y0, x1, y1, compareWithSnapshot = true) => {
      const a = await worldToPagePoint(page, x0, y0);
      const b = await worldToPagePoint(page, x1, y1);
      return page.evaluate(({ a, b, compareWithSnapshot }) => {
        const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
        const rect = canvas.getBoundingClientRect();
        const scale = canvas.width / rect.width;
        const left = Math.max(0, Math.floor((Math.min(a.x, b.x) - rect.left) * scale));
        const top = Math.max(0, Math.floor((Math.min(a.y, b.y) - rect.top) * scale));
        const right = Math.min(canvas.width, Math.ceil((Math.max(a.x, b.x) - rect.left) * scale));
        const bottom = Math.min(canvas.height, Math.ceil((Math.max(a.y, b.y) - rect.top) * scale));
        if (right <= left || bottom <= top) throw new Error('Expected canvas sample area is off-screen');
        const width = right - left;
        const pixels = canvas.getContext('2d').getImageData(left, top, width, bottom - top).data;
        const before = window.__camSceneSnap;
        if (compareWithSnapshot && (before?.width !== canvas.width || before.height !== canvas.height)) {
          throw new Error('Canvas was resized after the scene snapshot');
        }
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (!compareWithSnapshot) {
            // Light linework on the default dark canvas, above the brightness of the grid.
            if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 420) count++;
            continue;
          }
          const index = i / 4;
          const previous = ((top + Math.floor(index / width)) * canvas.width + left + index % width) * 4;
          const delta = Math.abs(pixels[i] - before.data[previous])
            + Math.abs(pixels[i + 1] - before.data[previous + 1])
            + Math.abs(pixels[i + 2] - before.data[previous + 2]);
          if (delta > 60) count++;
        }
        return count;
      }, { a, b, compareWithSnapshot });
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
        const group = page.locator('.ribbon-group').filter({ has: page.getByText('CNC, Laser & Nesting', { exact: true }) });
        for (const label of [/^Geometry Doctor$/i, /^Dog-bones$/i, /^Kerf Offset$/i, /^CNC \/ CAM$/i, /^Cut List$/i]) {
          const btn = group.locator('.cad-tool-btn', { hasText: label }).first();
          assert(await btn.isVisible(), `Ribbon button ${label} not visible on Output`);
        }
        for (const language of ['EN', 'DA']) {
          await selectLanguage(page, language.toLowerCase());
          for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
            await page.setViewportSize(size);
            await waitRaf(page);
            const clipped = await page.locator('.cad-ribbon-strip').evaluate((strip) => {
              const bounds = strip.getBoundingClientRect();
              return [...strip.querySelectorAll('.ribbon-group-title, button')]
                .filter((element) => {
                  const box = element.getBoundingClientRect();
                  return box.width === 0 || box.height === 0 || box.left < bounds.left - 1
                    || box.right > bounds.left + strip.clientWidth + 1 || box.top < bounds.top - 1
                    || box.bottom > bounds.top + strip.clientHeight + 1;
                })
                .map((element) => element.textContent.trim() || element.getAttribute('aria-label') || element.title);
            });
            assert(clipped.length === 0, `Output clips controls in ${language} at ${size.width}×${size.height}: ${clipped.join(', ')}`);
            const feedback = await page.getByTestId('ribbon-feedback').boundingBox();
            assert(feedback && feedback.x + feedback.width <= size.width + 1, `Feedback is clipped in ${language} at ${size.width}px`);
          }
        }
        for (const label of ['Reparér geometri', 'Fræsehjørner', 'Snitkompensation', 'Skæreliste', 'Oprydning og opsætning', 'Enheder og skala']) {
          assert(await page.locator('.cad-ribbon-strip').getByText(label, { exact: true }).isVisible(), `Danish Output label missing: ${label}`);
        }
        await page.setViewportSize(viewport);
        await waitRaf(page);
        await capture('output-ribbon-da');
        await page.locator('.cad-ribbon-strip').getByRole('button', { name: 'CNC/CAM-studie', exact: true }).click();
        assert(await page.getByRole('dialog', { name: 'CNC/CAM-studie' }).isVisible(), 'Danish CAM Studio title missing');
        assert(await page.getByRole('button', { name: 'Simulér værktøjsbane', exact: true }).isVisible(), 'Danish simulation control missing');
        await page.getByRole('button', { name: 'Luk dialog', exact: true }).click();
        await selectLanguage(page, 'en');
        await page.setViewportSize(viewport);
        await waitRaf(page);
        await capture('output-ribbon');
        return 'All Output group titles and buttons fit at 1280×720 and 1920×1080 in English and Danish';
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
        await assertCommandFits();
        const plan = await promptText(page);
        assert(/join loose lines into 1 closed outline/i.test(plan) && /duplicate/i.test(plan), `Doctor plan unclear: ${plan}`);
        assert((await getActiveDoc(page)).entities.length === 6, 'Doctor changed the drawing before Apply (no preview-first)');
        assert((await overlayPixels(page)) > 25, 'Doctor preview highlight not drawn');
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        assert((await getActiveDoc(page)).entities.length === 6, 'Esc changed the drawing');
        assert(await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0), 'Esc left Geometry Doctor preview objects selected');

        await snapshotScene();
        await clickRibbonTool(page, /^Geometry Doctor$/i);
        await waitPrompt(page, /GEOMDOCTOR \(the whole drawing\) will fix/);
        await capture('geomdoctor-preview');
        await clickChip(page, /^Apply fixes$/i);
        await waitNoCommand(page);
        await clearSelection();
        await parkPointer();
        await capture('geomdoctor');
        // Visible: both outlines still drawn exactly where they were (no "barrel" bulge, nothing vanished)
        const bulge = (await scenePixels(5, 64, 95, 90)) + (await scenePixels(205, 64, 295, 90)) + (await scenePixels(5, -30, 95, -4)) + (await scenePixels(205, -30, 295, -4));
        const moved = await scenePixels(-5, -5, 305, 65);
        assert(bulge === 0 && moved < 60, `Doctor visibly changed the outlines (bulge px ${bulge}, changed px ${moved})`);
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
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        assert(await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 5), 'Esc did not preserve the original Geometry Doctor selection');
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
        // Esc while the ghost follows the mouse places nothing
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        assert(!(await getActiveDoc(page)).entities.some((e) => e.type === 'table'), 'Esc during placement left a table');
        await clickRibbonTool(page, /^Cut List$/i);
        await waitPrompt(page, /1 panel/);
        await submitCli(page, 'Birch 18');
        await waitPrompt(page, /Click where to place the table/);
        // Click a few pixels off the panel corner (300,200): OSNAP endpoint must pull the table exactly onto it
        const corner = await worldToPagePoint(page, 300, 200);
        const at = { x: corner.x + 3, y: corner.y - 2 };
        await page.mouse.move(at.x, at.y, { steps: 4 });
        await waitRaf(page);
        const ghost = await overlayPixels(page);
        assert(ghost > 25, `no ghost table before click (${ghost} px)`);
        await capture('cutlist-ghost');
        await page.mouse.click(at.x, at.y);
        await waitNoCommand(page);
        assert(!(await page.locator('.modal-card').count()), 'a modal covers the placed table');
        const doc = await getActiveDoc(page);
        const tbl = doc.entities.find((e) => e.type === 'table');
        assert(tbl, 'no table placed');
        assert(near(tbl.position.x, 300, 1e-6) && near(tbl.position.y, 200, 1e-6), `table not snapped to the panel corner (OSNAP): ${JSON.stringify(tbl.position)}`);
        assert(tbl.rows === 2 && tbl.cells[1][1] === 'Birch' && tbl.cells[1][2] === '18' && tbl.cells[1][7] === '1', `table data wrong: ${JSON.stringify(tbl.cells)}`);
        assert(/300/.test(tbl.cells[1][3]) && /200/.test(tbl.cells[1][4]), `panel size wrong: ${JSON.stringify(tbl.cells[1])}`);
        await clearSelection();
        await parkPointer();
        await capture('cutlist');
        const right = tbl.position.x + tbl.colWidths.reduce((sum, width) => sum + width, 0);
        const bottom = tbl.position.y - tbl.textHeight * 2.2 - tbl.rowHeights.reduce((sum, height) => sum + height, 0);
        const farCorner = await worldToPagePoint(page, right, bottom);
        const canvas = await page.locator('[data-testid="cad-scene-canvas"]').boundingBox();
        assert(farCorner.x < canvas.x + canvas.width && farCorner.y < canvas.y + canvas.height, 'the placed table is clipped');
        const lastColumnInk = await scenePixels(right - tbl.colWidths.at(-1), bottom, right + 2, tbl.position.y, false);
        assert(lastColumnInk > 100, `the rightmost cut list column did not render (${lastColumnInk} px)`);
        await undo();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 4000 });
        // Noun-first: with one of two panels selected, the cut list covers only that panel
        await rect(400, 0, 500, 50);
        await zoomExtents();
        await clearSelection();
        await clickWorld(450, 0);
        await clickRibbonTool(page, /^Cut List$/i);
        await waitPrompt(page, /CUTLIST: /);
        const np = await promptText(page);
        assert(/CUTLIST: 1 panel\. Material/.test(np), `noun-first cut list scope wrong (expected only the selected panel): ${np}`);
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        await undo();
        return `1 panel 300×200 + 1 hole, Birch 18, Esc during ghost = no table, ghost ${ghost} px, OSNAP onto corner, Undo; noun-first = 1 selected panel`;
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
        await assertCommandFits();
        await capture('cutlist-open-outlines');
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

        await clearSelection();
        await snapshotScene();
        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /Select the closed pockets/);
        await clickWorld(80, 30); // pocket bottom edge
        await submitCli(page, '');
        await waitPrompt(page, /router bit diameter/);
        await assertCommandFits();
        await capture('dogbone-options');
        const chips = await page.locator('.cli-opt-chip').allInnerTexts();
        assert(chips.some((c) => /Every corner \(also outside/i.test(c)), `option chips do not explain "every corner": ${chips.join(' | ')}`);
        await clickChip(page, /^T-bone style/);
        await waitPrompt(page, /, T-bone,/);
        await clickChip(page, /^Dog-bone style/);
        await waitPrompt(page, /, dog-bone,/);
        await submitCli(page, '6');
        await waitNoCommand(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 2, 'expected just the part and its pocket');
        const [outer, pocket] = doc.entities.sort((a, b) => bbox(b).w - bbox(a).w);
        assert(outer.vertices.length === 4, 'outer outline corners were notched in auto mode');
        assert(pocket.vertices.length > 4 && pocket.vertices.some((v) => v.bulge), `pocket got no reliefs (${pocket.vertices.length} vertices)`);
        await waitLog(page, /4 dog-bone reliefs/);
        await clearSelection();
        await parkPointer();
        await capture('dogbone');
        // Visible: relief circles appear at the pocket corners, the outer outline's corners look unchanged
        const relief = await scenePixels(46, 26, 54, 34);
        const outerCorner = await scenePixels(-4, -4, 4, 4);
        // A subpixel stroke can be rasterized differently after a canvas resize.
        assert(relief > 8 && outerCorner <= 2, `dog-bones not visible on the canvas (pocket corner ${relief} px, outer corner ${outerCorner} px)`);
        await undo();
        const reverted = await getActiveDoc(page);
        assert(reverted.entities.every((e) => e.vertices.length === 4), 'Undo did not revert the reliefs');
        return `pick pocket → 6 mm → 4 reliefs on the pocket only (visible: ${relief} px changed at the pocket corner, ${outerCorner} at the outer corner); Esc no-op; Undo reverts`;
      });

      // 7. DOGBONE noun-first + error guidance on a plain outline
      await recordStep('Dog-bones', 'Canvas click → Ribbon', 'Noun-First + "nothing to relieve" guidance', async () => {
        await clickWorld(0, 50); // outer outline only
        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /router bit diameter/);
        await submitCli(page, '6');
        await waitNoCommand(page);
        await waitLog(page, /Nothing to relieve/);
        assert((await getActiveDoc(page)).entities.every((e) => e.vertices.length === 4), 'plain outline was modified');
        return 'selected outline goes straight to the bit prompt; no inside corners → explained, nothing changed';
      });

      // 8. KERFCOMP — verb-first whole drawing, toolpaths on CAM_KERF (outer +½, hole −½), re-run replaces, Undo
      await recordStep('Kerf Offset', 'Ribbon > Output > Kerf Offset', 'Verb-First + exact offsets + re-run + Undo', async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape'); // clear the selection → verb-first
        const anchorBefore = await worldToPagePoint(page, 0, 100);
        await clickRibbonTool(page, /^Kerf Offset$/i);
        await waitPrompt(page, /KERFCOMP \(every part in the drawing\).*bit diameter/);
        await waitRaf(page);
        const anchorDuring = await worldToPagePoint(page, 0, 100);
        assert(Math.abs(anchorDuring.y - anchorBefore.y) < 1, `Canvas jumped ${anchorDuring.y - anchorBefore.y}px when the kerf prompt wrapped`);
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        await waitRaf(page);
        const anchorAfter = await worldToPagePoint(page, 0, 100);
        assert(Math.abs(anchorAfter.y - anchorBefore.y) < 1, `Canvas jumped ${anchorAfter.y - anchorBefore.y}px after closing the kerf prompt`);
        assert(!(await getActiveDoc(page)).entities.some((e) => e.layer === 'CAM_KERF'), 'Esc at the kerf prompt made toolpaths');
        await snapshotScene();
        await clickRibbonTool(page, /^Kerf Offset$/i);
        await waitPrompt(page, /KERFCOMP \(every part in the drawing\).*bit diameter/);
        await assertCommandFits();
        await capture('kerf-options');
        await submitCli(page, '6');
        await waitNoCommand(page);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 2, null, { timeout: 3000 });
        await clearSelection();
        await parkPointer();
        await capture('kerfcomp');
        // Visible: a toolpath line appears 3 mm outside the part and 3 mm inside the hole
        const outerPath = await scenePixels(-5, 20, -1, 80);
        const holePath = await scenePixels(52, 40, 56, 60);
        assert(outerPath > 8 && holePath > 8, `kerf toolpaths not visible on the canvas (outer ${outerPath} px, hole ${holePath} px)`);
        let doc = await getActiveDoc(page);
        let kerf = doc.entities.filter((e) => e.layer === 'CAM_KERF');
        assert(kerf.length === 2, `expected 2 kerf toolpaths, got ${kerf.length}`);
        const sizes = kerf.map(bbox).sort((a, b) => b.w - a.w);
        assert(near(sizes[0].w, 206) && near(sizes[0].h, 106), `outer kerf not +3 mm per side: ${JSON.stringify(sizes[0])}`);
        assert(near(sizes[1].w, 54) && near(sizes[1].h, 34), `hole kerf not −3 mm per side: ${JSON.stringify(sizes[1])}`);
        assert(doc.entities.filter((e) => e.layer !== 'CAM_KERF').length === 2, 'source outlines changed');
        // Noun-first re-run on the hole only replaces its own toolpath.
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
        return `visible toolpaths (${outerPath}/${holePath} px); ` + 'Esc at prompt = no-op; outer 206×106, hole 54×34 on CAM_KERF; noun-first re-run replaces (no stacking); Undo';
      });

      // 9. GCODEOUT — CNC / CAM Studio: no dead end, cutter mismatch blocked with 1-click fix, real G-code file
      await recordStep('CNC / CAM Studio', 'Ribbon > Output > CNC / CAM', 'Studio blockers + G-code file content + Esc', async () => {
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        const dead = await inspectOpenModalForDeadEnd(page);
        assert(!dead.deadEnd, `CNC / CAM Studio is a dead end: ${JSON.stringify(dead)}`);
        const body = await page.locator('.modal-card').innerText();
        for (const step of [/Clean geometry/i, /Dog-bone corners/i, /Kerf toolpaths/i, /Router G-code/i]) assert(step.test(body), `workflow step ${step} not visible`);
        for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
          await page.setViewportSize(size);
          await waitRaf(page);
          const fit = await page.evaluate(() => {
            const modal = document.querySelector('.modal-card');
            const card = modal.getBoundingClientRect();
            const buttons = ['cam-simulate', 'cam-export-gcode'].map((id) =>
              document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect(),
            );
            return modal.scrollWidth <= modal.clientWidth + 1 && card.left >= 0 && card.right <= innerWidth
              && buttons.every((button) => button.left >= card.left && button.right <= card.right);
          });
          assert(fit, `Studio overflows at ${size.width}×${size.height}`);
        }
        await page.setViewportSize(viewport);
        // The drawing has 6 mm kerf paths (step 8 after Undo) while the default bit is Ø3 → cutting them with the
        // Ø3 bit makes the parts the wrong size, so the export must be blocked with a 1-click fix
        const blocker = page.locator('[data-testid="cam-gcode-blocker"]');
        await blocker.waitFor({ state: 'visible', timeout: 3000 });
        const kerfStep = page.locator('.cam-step-pill').nth(2);
        assert(!/✓/.test(await kerfStep.innerText()) && await kerfStep.evaluate(e => e.classList.contains('warn')), 'wrong bit marked ready');
        const save = page.getByTestId('cam-export-gcode');
        for (const [width, height] of [[1366, 768], [1280, 720]]) {
          await page.setViewportSize({ width, height });
          await kerfStep.evaluate(e => e.scrollIntoView({ block: 'start' }));
          if (width === 1366) await save.click();
          else await save.press('Enter');
          await waitRaf(page);
          assert(await blocker.evaluate(e => {
            const b = e.getBoundingClientRect();
            const top = e.closest('.modal-body').getBoundingClientRect().top;
            const bottom = e.closest('.modal-card').querySelector('.modal-footer').getBoundingClientRect().top;
            return b.top >= top && b.bottom <= bottom && document.activeElement?.dataset.testid === 'cam-reapply-kerf-for-bit'
              && [...e.querySelectorAll('button')].every(button => button.scrollHeight <= button.clientHeight + 1);
          }), `blocked export: explanation or action out of view at ${width}`);
        }
        await page.setViewportSize(viewport);
        assert(/G-code export blocked/i.test(await page.locator('[data-testid="cam-status"]').innerText()), 'wrong-size kerf paths were exported');
        await page.locator('[data-testid="cam-reapply-kerf-for-bit"]').click();
        await page.locator('[data-testid="cam-reapply-confirm"]').waitFor({ state: 'visible', timeout: 3000 });
        await page.locator('[data-testid="cam-reapply-confirm-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-gcode-blocker"]'), null, { timeout: 4000 });
        await page.locator('[data-testid="cam-spindle"]').fill('18000');
        await page.locator('label', { hasText: /^Feed F/ }).locator('input').fill('1234');
        await page.locator('[data-testid="cam-simulate"]').click();
        assert(/Simulated 2 toolpaths/i.test(await page.locator('[data-testid="cam-status"]').innerText()), 'simulation does not show both the part and its hole');
        const replay = page.getByRole('slider', { name: 'Simulation step' });
        const segments = page.locator('[data-testid="cam-toolpath-preview"] svg line');
        const complete = await segments.count();
        await replay.press('Home');
        assert(await segments.count() < complete, 'replay did not hide later moves');
        // A1/A3: sheet thickness comparison, cut direction notice, and inline bit/depth confirmation before first .nc export
        const sheetInput = page.locator('[data-testid="cam-sheet-thickness"]');
        const confirm = page.getByTestId('cam-confirm-tool-depth');
        assert(!(await sheetInput.inputValue()) && !/\d/.test(await sheetInput.getAttribute('placeholder') ?? ''), 'empty thickness looks filled');
        const summary = page.getByTestId('cam-depth-summary');
        const blind = page.getByTestId('cam-same-depth-note');
        assert(/enter sheet thickness/i.test(await summary.innerText()) && !await blind.count(), 'unknown thickness asserted a through cut');
        assert(await page.getByTestId('cam-confirm-tab-stock').isVisible(), 'unverified tab height was not part of confirmation');
        await confirm.check();
        await sheetInput.fill('4');
        assert(!await page.getByTestId('cam-confirm-tab-stock').count(), 'known thickness still asks to assume cut depth');
        assert(!await confirm.isChecked() && /deeper/.test(await summary.innerText()) && await blind.count(), 'through cut not flagged');
        await sheetInput.fill('6');
        assert(/matches/.test(await summary.innerText()) && await blind.count(), 'equal depth did not reach underside');
        await sheetInput.fill('5.7');
        await page.locator('#cam-cut-depth').fill('3');
        assert(/does not cut through/.test(await summary.innerText()) && !await blind.count(), 'contradictory 3 / 5.7 mm guidance');
        await page.locator('#cam-cut-depth').fill('6');
        await sheetInput.fill('18');
        assert(!await blind.count(), 'spurious through-cut warning');
        const depthSummary = await page.locator('[data-testid="cam-depth-summary"]').innerText();
        assert(/6 mm/.test(depthSummary) && /12 mm less than the 18 mm sheet/.test(depthSummary), `sheet depth comparison unclear: ${depthSummary}`);
        assert(await page.locator('[data-testid="cam-set-through-depth"]').isVisible(), '1-click through-cut button missing when depth < sheet');
        const dirText = await page.locator('[data-testid="cam-cut-direction"]').innerText();
        assert(/Climb milling/i.test(dirText) && /CW/.test(dirText) && /CCW/.test(dirText), `cut direction unclear: ${dirText}`);
        await sheetInput.fill('');
        let earlyDownload = false;
        const onEarlyDownload = () => { earlyDownload = true; };
        page.once('download', onEarlyDownload);
        await page.locator('[data-testid="cam-export-gcode"]').click();
        await waitRaf(page);
        page.off('download', onEarlyDownload);
        assert(!earlyDownload, 'first G-code export downloaded before bit and depth were confirmed');
        assert(/confirm/i.test(await page.locator('[data-testid="cam-status"]').innerText()), 'missing confirmation guidance before first G-code export');
        await confirm.check();
        assert(!await page.getByTestId('cam-status').count(), 'confirmation request stayed after confirmation');
        const zero = page.getByTestId('cam-work-zero');
        await zero.selectOption('bottomLeft');
        assert(!await confirm.isChecked(), 'work zero kept old confirmation');
        await confirm.check();
        await save.click();
        await waitRaf(page);
        assert(await page.getByTestId('cam-hold-inner').evaluate(e => e === document.activeElement), 'large cutout was not gated');
        await page.getByTestId('cam-hold-inner').click();
        assert(!await confirm.isChecked(), 'adding tabs kept old confirmation');
        await page.getByTestId('cam-tab-width').fill('4');
        await page.getByTestId('cam-tab-height').fill('1.5');
        await confirm.check();
        await save.click();
        await waitRaf(page);
        assert(await page.getByTestId('cam-check-travel').evaluate(e => e === document.activeElement), 'off-part cut did not require a travel check');
        await page.getByTestId('cam-check-travel').check();
        assert(!await page.getByTestId('cam-status').count(), 'resolved travel prompt still visible');
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), save.click()]);
        const fs = await import('node:fs');
        const gcode = fs.readFileSync(await dl.path(), 'utf8');
        assert(/^G21\b/m.test(gcode) && !/^G20\b/m.test(gcode), 'mm drawing must export G21');
        assert(/^; Tool: .*diameter 3 mm, depth 6 mm, passes 4, units mm$/m.test(gcode), `G-code tool/depth header missing: ${gcode.slice(0, 300)}`);
        assert(/^; Z0: top surface of material/m.test(gcode), `G-code Z0 header missing: ${gcode.slice(0, 300)}`);
        assert(/M3 S18000\r?\nG4 P3 ; /.test(gcode), `GRBL G4 P3 spin-up dwell missing after M3 S18000: ${gcode.slice(0, 500)}`);
        assert(/S18000/.test(gcode) && /F1234\b/.test(gcode), 'typed spindle S18000 / feed F1234 missing from the file');
        // The file cuts the Ø3 kerf toolpaths: outer 200×100 → X −1.5 … 201.5, hole 50…110 → X 51.5 … 108.5
        const xs = gcode
          .split(String.fromCharCode(10))
          .filter((l) => /^G[0123] /.test(l))
          .map((l) => /X(-?[0-9.]+)/.exec(l))
          .filter(Boolean)
          .map((m) => Number(m[1]));
        for (const want of [-1.5, 201.5, 51.5, 108.5]) assert(xs.some((x) => near(x, want, 0.01)), `G-code never reaches kerf X=${want} (got ${[...new Set(xs)].slice(0, 12).join(', ')})`);
        assert(/Outer Profile/.test(gcode) && /Inner Cutout/.test(gcode), 'part / hole classification missing');
        assert(/XY zero: lower left/.test(gcode) && /Holding tab/.test(gcode.split('Outer Profile')[0]), 'missing datum or inner bridges');
        for (const panel of ['cam-overview', 'cam-toolpath-preview']) {
          const preview = page.getByTestId(panel);
          assert(await preview.getByTestId('cam-axes').count() && await preview.locator('[data-tab]').count() >= 4, 'missing axes or tabs');
          assert((await preview.locator('[data-path]').evaluateAll(els => els.map(e => e.dataset.path))).join() === '1,2', 'missing path order');
        }
        const status = await page.locator('[data-testid="cam-status"]').innerText();
        assert(/Exported GRBL G-code \(G21 mm\)/.test(status), `no visible outcome: ${status}`);
        await page.waitForFunction(() => {
          const preview = document.querySelector('[data-testid="cam-toolpath-preview"] svg')?.getBoundingClientRect();
          const modal = document.querySelector('.modal-card')?.getBoundingClientRect();
          return preview && modal && preview.y >= modal.y && preview.bottom <= modal.bottom;
        }, null, { timeout: 4000 });
        await capture('gcodeout');
        const nesting = await page.locator('[data-testid="open-nesting-studio-btn"]').evaluate((button) => {
          const text = document.createRange();
          text.selectNodeContents(button);
          const label = text.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return {
            label: label.toJSON(),
            box: box.toJSON(),
            fits: label.bottom <= box.bottom + 1 && label.top >= box.top - 1
              && label.right <= box.right + 1 && label.left >= box.left - 1,
          };
        });
        assert(nesting.fits, `2D Nesting label extends outside the button: ${JSON.stringify(nesting)}`);
        // Visible: the preview draws the cut paths as real shapes on screen (not an empty frame)
        const drawn = await page.evaluate(() => {
          const svg = document.querySelector('[data-testid="cam-toolpath-preview"] svg');
          return [...svg.querySelectorAll('path, polyline, line, circle')].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 20 || r.height > 20;
          }).length;
        });
        assert(drawn >= 2, `toolpath preview shows ${drawn} visible shapes (expected the part + the hole)`);
        assert(/Estimated machine time ≈ .*[0-9]/.test(await page.locator('[data-testid="cam-time-estimate"]').innerText()), 'no machine time estimate');
        const zoom = page.getByTestId('cam-toolpath-preview').getByRole('button', { name: /^Zoom (in|out)$/ });
        assert((await zoom.allTextContents()).join('') === '+-', 'zoom controls depend on full-width glyphs');
        assert(!(await page.getByTestId('cam-origin-note').innerText()).includes('⌖'), 'missing target glyph in datum note');
        const vb0 = await page.locator('[data-testid="cam-toolpath-preview"] svg').getAttribute('viewBox');
        await page.locator('[data-testid="cam-toolpath-preview"] button[aria-label="Zoom in"]').click();
        await waitRaf(page);
        const vb1 = await page.locator('[data-testid="cam-toolpath-preview"] svg').getAttribute('viewBox');
        assert(await confirm.isChecked(), 'preview zoom invalidated confirmation');
        for (const input of [page.locator('#cam-cut-depth'), page.getByTestId('cam-step-down')]) {
          const previous = await input.inputValue();
          await confirm.check();
          await input.fill('2.25');
          await input.fill(previous);
          assert(!await confirm.isChecked(), 'depth round trip revived confirmation');
        }
        await confirm.check();
        assert(Number(vb1.split(' ')[2]) < Number(vb0.split(' ')[2]) * 0.8, `preview zoom did nothing (${vb0} → ${vb1})`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return '1280×720 and 1920×1080 fit; blocked wrong cutter → 1-click re-apply → simulate + replay; G21 file with S18000, F1234, kerf-path X −1.5/201.5/51.5/108.5, outer/inner, tabs; fully visible preview, time estimate and zoom';
      });

      // 9b. GCODEOUT noun-first: a selected part is the whole job; the Studio hands Dog-bones / Geometry Doctor the same scope
      await recordStep('CNC / CAM Studio', 'Canvas click → Ribbon > CNC / CAM', 'Noun-First scope + hand-off to Dog-bones / Geometry Doctor', async () => {
        await rect(300, 0, 350, 40);
        await zoomExtents();
        await clearSelection();
        await clickWorld(325, 0);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length)) === 1, 'part not selected');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        assert(await page.locator('[data-testid="cam-scope-selection"]').isChecked(), 'selection is not the Studio scope');
        assert(!await page.getByTestId('cam-confirm-tool-depth').isChecked(), 'reopening kept confirmation');
        const origin = page.getByTestId('cam-work-zero');
        assert(await origin.inputValue() === 'bottomLeft', 'work zero not remembered');
        await origin.selectOption(''); // Existing selection assertions below use absolute drawing coordinates.
        assert(/Selection \(1 outline/.test(await page.locator('[data-testid="cam-scope-status"]').innerText()), 'scope line does not name the 1 selected outline');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const fs = await import('node:fs');
        const gcode = fs.readFileSync(await dl.path(), 'utf8');
        const xs = gcode
          .split(String.fromCharCode(10))
          .filter((l) => /^G[0123] /.test(l))
          .map((l) => /X(-?[0-9.]+)/.exec(l))
          .filter(Boolean)
          .map((m) => Number(m[1]));
        const cutXs = xs.filter((x) => Math.abs(x) > 1e-9);
        assert(cutXs.length > 0 && cutXs.every((x) => x >= 280 && x <= 370), `noun-first export cut something outside the selected part: X ${[...new Set(cutXs)].slice(0, 12).join(', ')}`);
        assert(xs.some((x) => near(x, 300, 0.01)) && xs.some((x) => near(x, 350, 0.01)), 'selected part (no kerf path) not cut on its outline');
        // …and the user is told the part comes out undersized, with a 1-click fix that makes the Ø3 kerf toolpath
        assert(/cut ON the line/.test(await page.locator('[data-testid="cam-status"]').innerText()), 'on-the-line export not flagged as undersized');
        const makeKerf = page.getByTestId('cam-make-kerf-for-bit');
        assert(await makeKerf.evaluate(b => b.scrollHeight <= b.clientHeight && b.scrollWidth <= b.clientWidth),
          'kerf button clips its label');
        await makeKerf.click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-online-warning"]'), null, { timeout: 4000 });
        assert(!await page.getByTestId('cam-confirm-tool-depth').isChecked(), 'new toolpaths kept confirmation');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const xs2 = fs
          .readFileSync(await dl2.path(), 'utf8')
          .split(String.fromCharCode(10))
          .filter((l) => /^G[0123] /.test(l))
          .map((l) => /X(-?[0-9.]+)/.exec(l))
          .filter(Boolean)
          .map((m) => Number(m[1]));
        assert(xs2.some((x) => near(x, 298.5, 0.01)) && xs2.some((x) => near(x, 351.5, 0.01)), `1-click kerf: G-code not on the Ø3 kerf path (X ${[...new Set(xs2)].slice(0, 12).join(', ')})`);
        // The laser / plasma file of the same scope holds exactly that one kerf toolpath, at drawing scale
        const [dxf] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-dxf"]').click()]);
        const dxfText = fs.readFileSync(await dxf.path(), 'utf8');
        assert(/Exported 1 cut path as DXF \(kerf-compensated toolpaths\)/.test(await page.locator('[data-testid="cam-status"]').innerText()), 'DXF export outcome not shown');
        assert(/CAM_KERF/.test(dxfText) && /298\.5/.test(dxfText), 'DXF does not contain the kerf toolpath at drawing scale');
        // Hand-off: step 2 closes the Studio and runs Dog-bones on the same part (straight to the bit prompt)
        await page.locator('[data-testid="cam-run-dogbone"]').click();
        await waitPrompt(page, /router bit diameter/);
        assert(!(await page.locator('.modal-card').count()), 'Studio still covers the canvas during Dog-bones');
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-run-geomdoctor"]', { timeout: 4000 });
        await page.locator('[data-testid="cam-run-geomdoctor"]').click();
        await page.waitForFunction(() => /GEOMDOCTOR \(1 selected object\)/.test(window.__DESK2D_TEST__.getStateSummary().lastLogs.join(' ') + (document.querySelector('[data-testid="cli-prompt"]')?.textContent || '')), null, { timeout: 4000 });
        await page.keyboard.press('Escape');
        await waitNoCommand(page).catch(() => {});
        return 'selected part = Studio scope; G-code only X 300…350 + "cut ON the line" warning → 1-click Ø3 kerf → X 298.5…351.5; Dog-bones / Geometry Doctor get the same 1-part scope';
      });

      // 9c. GCODEOUT safety: a part drawn edge-to-edge with another would be cut into by the cutter → blocked + shown
      await recordStep('CNC / CAM Studio', 'Ribbon > Output > CNC / CAM (All parts)', 'Neighbour-gouge blocker + show on canvas', async () => {
        await rect(200, 10, 260, 40); // touches the 200×100 panel's right edge
        await zoomExtents();
        await clearSelection();
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-apply-kerf"]', { timeout: 4000 });
        assert(await page.locator('[data-testid="cam-scope-all"]').isChecked(), 'no selection → scope must be All parts');
        await page.locator('[data-testid="cam-apply-kerf"]').click();
        const blocker = page.locator('[data-testid="cam-kerf-blocker"]');
        await page.waitForFunction(() => /closer than the cutter/.test(document.querySelector('[data-testid="cam-kerf-blocker"]')?.textContent || ''), null, { timeout: 4000 });
        assert(/2 outlines/.test(await blocker.innerText()), `interference count wrong: ${await blocker.innerText()}`);
        await page.locator('[data-testid="cam-export-gcode"]').click();
        assert(/G-code export blocked: .*closer than the cutter/.test(await page.locator('[data-testid="cam-status"]').innerText()), 'gouging job was exported');
        await page.locator('[data-testid="cam-export-dxf"]').click();
        assert(/Export blocked: .*closer than the cutter/.test(await page.locator('[data-testid="cam-status"]').innerText()), 'gouging laser file was exported');
        await page.locator('[data-testid="cam-show-interference"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const doc = await getActiveDoc(page);
        const selIds = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        const sel = doc.entities.filter((e) => selIds.includes(e.id)).map(bbox).sort((a, b) => a.minX - b.minX);
        assert(sel.length === 2 && near(sel[0].minX, 0) && near(sel[1].minX, 200), `wrong parts shown: ${JSON.stringify(sel)}`);
        return 'edge-to-edge parts → "2 outlines closer than the cutter" blocks G-code and DXF → "Show them" selects exactly those 2';
      });

      // 9d. A drawn sheet border makes the panel inside it a "hole" → warned, 1-click move to DEFPOINTS makes it a part
      await recordStep('CNC / CAM Studio', 'Canvas click → Ribbon > CNC / CAM (sheet border)', 'Sheet-border trap explained + 1-click fix', async () => {
        await startBlankViaRibbon(page);
        await rect(0, 0, 1220, 2440);
        await rect(20, 20, 620, 420);
        await zoomExtents();
        await clearSelection();
        await clickWorld(320, 20);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        const warn = page.locator('[data-testid="cam-border-warning"]');
        await warn.waitFor({ state: 'visible', timeout: 4000 });
        assert(/1220 × 2440 mm encloses your parts, so they are cut as holes/.test(await warn.innerText()), `border warning unclear: ${await warn.innerText()}`);
        assert(/0<\/strong> part outline/.test(await page.locator('[data-testid="cam-scope-status"]').innerHTML()), 'panel inside the border should show as a hole before the fix');
        await page.locator('[data-testid="cam-border-to-defpoints"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-border-warning"]'), null, { timeout: 4000 });
        assert(/<strong>1<\/strong> part outline/.test(await page.locator('[data-testid="cam-scope-status"]').innerHTML()), 'panel is not a part after moving the border');
        const doc = await getActiveDoc(page);
        assert(doc.entities.some((e) => e.layer === 'DEFPOINTS' && near(bbox(e).w, 1220)), 'border not on DEFPOINTS');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await undo();
        assert((await getActiveDoc(page)).entities.every((e) => e.layer !== 'DEFPOINTS'), 'Undo did not restore the border layer');
        await selectLanguage(page, 'da');
        await page.locator('.cad-ribbon-strip').getByRole('button', { name: 'CNC/CAM-studie', exact: true }).click();
        await page.getByTestId('cam-border-to-defpoints').click();
        await page.waitForFunction(() => /Pladerammen er flyttet til DEFPOINTS/.test(document.querySelector('[data-testid="cam-status"]')?.textContent ?? ''), null, { timeout: 4000 });
        const cutDepth = page.getByRole('textbox', { name: /Skæredybde/ });
        const originalDepth = await cutDepth.inputValue();
        await cutDepth.fill('0');
        const fieldError = page.locator('#cam-cut-depth-error');
        assert(await fieldError.innerText() === 'Indtast en skæredybde større end 0.', 'Missing Danish cut-depth guidance');
        for (const action of ['cam-simulate', 'cam-export-gcode']) {
          await page.getByTestId(action).click();
          assert(await cutDepth.evaluate((input) => input === document.activeElement), `${action} did not return focus to the invalid field`);
          assert(await page.getByTestId('cam-toolpath-preview').count() === 0, `${action} simulated an invalid cut depth`);
        }
        await capture('cut-depth-error-da');
        await cutDepth.fill(originalDepth);
        assert(await fieldError.count() === 0, 'Valid cut depth left a stale error');
        await page.getByRole('button', { name: 'Luk dialog', exact: true }).click();
        await selectLanguage(page, 'en');
        return 'sheet border moved to DEFPOINTS, Undo restores it, Danish confirmation and cut-depth validation work through Simulate and Export';
      });

      await recordStep('CNC / CAM Studio', 'Output > CNC / CAM > Advanced', 'GRBL drill markers and LinuxCNC programmed contour', async () => {
        await startBlankViaRibbon(page);
        await rect(0, 0, 100, 60);
        await submitCli(page, 'POINT');
        await submitCli(page, '30,25');
        await submitCli(page, '');
        await waitNoCommand(page);
        await clearSelection();
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        const simulate = page.locator('[data-testid="cam-simulate"]');
        await simulate.waitFor({ timeout: 4000 });
        const machine = page.locator('select:has(option[value="linuxcnc"])');
        await machine.selectOption('grbl');
        const advanced = page.locator('summary').filter({ hasText: /Advanced: arcs/ });
        if (!(await advanced.evaluate((el) => el.parentElement.open))) await advanced.click();
        const drill = page.locator('select:has(option[value="G83"])');
        await drill.selectOption('G83');
        await simulate.click();
        const preview = page.locator('[data-testid="cam-toolpath-preview"]');
        const boreMarker = preview.locator('svg > circle'); // Exclude the zero and path-label groups.
        await boreMarker.waitFor({ timeout: 4000 });
        assert(await boreMarker.count() === 1, 'One GRBL G83 hole must have one bore marker');
        if (captureDir) await boreMarker.scrollIntoViewIfNeeded();
        await capture('grbl-drill-preview');
        await drill.selectOption('none');
        await machine.selectOption('linuxcnc');
        const compensation = page.locator('select:has(option[value="G41"])');
        await compensation.selectOption('G41');
        await simulate.click();
        const compNote = page.locator('[data-testid="cam-comp-preview-note"]');
        await compNote.waitFor({ timeout: 4000 });
        assert(/programmed contour.*G41.*tool table/i.test(await compNote.innerText()), 'G41 preview must identify the programmed contour and controller tool table');
        await capture('g41-programmed-contour');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 6000 }),
          page.locator('[data-testid="cam-export-gcode"]').click(),
        ]);
        assert(/^G41\b/m.test(await readFile(await download.path(), 'utf8')), 'Downloaded program omitted G41');
        assert(await compNote.isVisible(), 'G41 export preview lost the programmed contour note');
        await compensation.selectOption('none');
        await machine.selectOption('grbl');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'One GRBL G83 hole has one visible bore marker. Simulate and Export both label the G41 programmed contour.';
      });

      // 9e. gns-cam-laser-01: one cut depth for the whole job — a Ø35 hinge cup in an 18 mm board is cut through, so the
      //     Studio says so and the cup can be cut alone with its own depth; an outline drawn twice is flagged and shown.
      await recordStep('CNC / CAM Studio', 'Ribbon > Output > CNC / CAM (board + Ø35 cup, duplicate panel)', 'Same-depth warning, cup cut alone at 13 mm, duplicate outline shown', async () => {
        await startBlankViaRibbon(page);
        await rect(0, 0, 400, 300);
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '50,50');
        await submitCli(page, '17.5');
        await waitNoCommand(page);
        await zoomExtents();
        await clearSelection();
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        const depthBox = page.getByRole('textbox', { name: /Cut depth/ });
        await page.getByTestId('cam-sheet-thickness').fill('18');
        await depthBox.fill('18.3');
        const note = page.locator('[data-testid="cam-same-depth-note"]');
        await note.waitFor({ state: 'visible', timeout: 4000 });
        assert(/same depth as the parts: 18\.3 mm.*hinge cup.*cut through.*own layer/.test(await note.innerText()), `same-depth warning unclear: ${await note.innerText()}`);
        if (captureDir) await note.scrollIntoViewIfNeeded();
        await capture('same-depth-note');
        const zOf = (text) => text.split(String.fromCharCode(10)).map((l) => /^G[01] .*Z(-[0-9.]+)/.exec(l)).filter(Boolean).map((m) => Number(m[1]));
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [all] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const allText = await readFile(await all.path(), 'utf8');
        const tabTops = [...allText.matchAll(/G1 Z(-?[\d.]+).*Holding tab/g)].map(m => Number(m[1]));
        assert(tabTops.length >= 2 && tabTops.every(z => z === -16.5), 'default tabs measured from cut depth instead of stock');
        const cupBlock = allText.split('(Inner Cutout)')[1]?.split('; Path')[0] ?? '';
        assert(Math.min(...zOf(cupBlock)) === -18.3, `the cup is not cut at the job depth (Z ${zOf(cupBlock).join(', ')})`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        // The cup alone: click its edge, open the Studio on the selection, give it its own depth
        await clickWorld(67.5, 50);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length)) === 1, 'cup not selected');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        assert(await page.locator('[data-testid="cam-scope-selection"]').isChecked(), 'selected cup is not the scope');
        await depthBox.fill('13');
        assert(!await note.count(), 'blind hole incorrectly marked as through cut');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [cup] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const cupText = await readFile(await cup.path(), 'utf8');
        assert(Math.min(...zOf(cupText)) === -13 && !/Outer Profile/.test(cupText), `cup file is not the cup alone at Z-13 (Z ${[...new Set(zOf(cupText))].join(', ')})`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        // A panel drawn twice on top of itself: flagged, shown on the canvas, gone after Delete
        await rect(500, 0, 600, 60);
        await rect(500, 0, 600, 60);
        await clearSelection();
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        const dup = page.locator('[data-testid="cam-duplicate-warning"]');
        await dup.waitFor({ state: 'visible', timeout: 4000 });
        assert(/1 outline is drawn twice.*cut twice.*Geometry Doctor/.test(await dup.innerText()), `duplicate warning unclear: ${await dup.innerText()}`);
        await capture('duplicate-warning');
        assert(!/✓/.test(await page.locator('[data-testid="cam-step-strip"] .cam-step-pill').first().innerText()), 'step 1 is ticked as clean while an outline is drawn twice');
        await page.locator('[data-testid="cam-show-duplicates"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length)) === 1, 'Show them did not select exactly the repeat');
        await page.keyboard.press('Delete');
        await waitRaf(page);
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        assert((await dup.count()) === 0, 'duplicate warning stays after the repeat was deleted');
        assert(/✓/.test(await page.locator('[data-testid="cam-step-strip"] .cam-step-pill').first().innerText()), 'step 1 not ticked again after the repeat was deleted');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'board + Ø35 cup at 18.3 → warning names 18.3 mm and the hinge-cup case, cup cut at Z-18.3; cup alone at 13 → Z-13 only; panel drawn twice → warning, Show them selects 1, Delete clears it';
      });

      // 10. GCODEOUT inch drawing → G20 + G2/G3 arcs; empty drawing → actionable message (no blind export)
      await recordStep('CNC / CAM Studio', 'Inch template → CNC / CAM', 'G20 inch + G2/G3 arcs + empty-drawing guidance', async () => {
        await page.locator('select[title="Open Sample Drawing or Blank Template"]').selectOption('blank-in');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 6000 });
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-simulate"]', { timeout: 4000 });
        assert(/G20 inch|\(in\)/i.test(await page.locator('.modal-card').innerText()), 'inch drawing does not show inch G-code units');
        // cam-tommer-afstand-01: 1/8" (as 3 mm in metric), so 2 × bit fits the 0.25 in router gap of 2D Nesting
        assert((await page.locator('select:has(option[value="em-1-8in"])').inputValue()) === 'em-1-8in', 'inch drawing does not default to the 1/8" bit');
        await page.locator('[data-testid="cam-simulate"]').click();
        assert(/Nothing to cut/i.test(await page.locator('[data-testid="cam-status"]').innerText()), 'empty drawing: no actionable message');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        // KERFCOMP on an empty drawing explains what is missing instead of doing nothing silently
        await clickRibbonTool(page, /^Kerf Offset$/i);
        await waitPrompt(page, /KERFCOMP/);
        await submitCli(page, '0.25');
        await waitNoCommand(page);
        await waitLog(page, /No closed part outlines found.*GEOMDOCTOR/);
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '5,5');
        await submitCli(page, '3');
        await waitNoCommand(page);
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '5,5');
        await submitCli(page, '1');
        await waitNoCommand(page);
        await clearSelection();
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 4000 });
        const thick = page.getByTestId('cam-sheet-thickness');
        for (const [stock, note] of [['0.5', false], ['0.25', true], ['', false], ['0.24', true]]) {
          await thick.fill(stock);
          assert((await page.getByTestId('cam-same-depth-note').count() > 0) === note, 'wrong inch depth guidance at ' + stock);
        }
        await page.getByTestId('cam-work-zero').selectOption('bottomLeft');
        await page.getByTestId('cam-hold-inner').click();
        await page.locator('[data-testid="cam-confirm-tool-depth"]').check();
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('[data-testid="cam-export-gcode"]').click()]);
        const fs = await import('node:fs');
        const gcode = fs.readFileSync(await dl.path(), 'utf8');
        assert(/^G20\b/m.test(gcode) && !/^G21\b/m.test(gcode), `inch drawing did not export G20 only: ${gcode.split(String.fromCharCode(10)).filter((l) => /^G2[01]/.test(l)).join(' / ')}`);
        assert(/^; Tool: .*diameter 0\.125 in, depth 0\.25 in, passes \d+, units in$/m.test(gcode), `inch G-code tool/depth header missing: ${gcode.slice(0, 300)}`);
        assert(/^G[23] /m.test(gcode), 'circle not written as G2/G3 arcs');
        const inner = gcode.split('Outer Profile')[0];
        assert(/XY zero: lower left/.test(gcode) && /G1 Z-0\.18 F\d+ ; Holding tab/.test(inner), 'through-cut bridge not 0.06 in above bottom');
        assert(/G0 X4 Y3\b/.test(inner) && /G0 X6 Y3\b/.test(gcode), 'inch circles not referenced to lower left');
        await page.getByTestId('cam-work-zero').selectOption('');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'inch drawing → 1/8" bit default, G20 only + G2/G3; empty drawing → "Nothing to cut" + KERFCOMP guidance';
      });

      await recordStep('Dog-bones', 'CNC / CAM → Dog-bones → CNC / CAM', 'Loose pocket, return, confirmation and Undo', async () => {
        await startBlankViaRibbon(page);
        await rect(0, 0, 200, 120);
        await line('50,30', '110,30');
        await line('110,30', '110,70');
        await line('110,70', '50,70');
        await line('50,70', '50,30');
        await zoomExtents();
        await clearSelection();
        const originals = (await getActiveDoc(page)).entities;
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.getByTestId('cam-scope-all').check();
        await page.locator('#cam-cut-depth').fill('7');
        await page.getByTestId('cam-confirm-tool-depth').check();
        await page.getByTestId('cam-run-dogbone').click();
        await waitPrompt(page, /router bit diameter/);
        await submitCli(page, '6');
        await page.getByTestId('cam-run-dogbone').waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('cam-scope-all').isChecked(), 'scope changed after Dog-bones');
        assert(Number(await page.locator('#cam-cut-depth').inputValue()) === 7, 'cut depth changed');
        assert(!await page.getByTestId('cam-confirm-tool-depth').isChecked(), 'confirmation survived geometry change');
        const after = (await getActiveDoc(page)).entities;
        assert(after.length === 2 && after.find(e => e.camDogbone)?.vertices.filter(v => v.bulge).length === 4, 'expected one relieved pocket');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 5, null, { timeout: 4000 });
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(originals), 'one Undo must restore all loose pieces');
        await clearSelection();
        await clickWorld(80, 30);
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.getByTestId('cam-scope-selection').check();
        await page.getByTestId('cam-run-dogbone').click();
        await waitPrompt(page, /router bit diameter/);
        await submitCli(page, '6');
        await page.getByTestId('cam-run-dogbone').waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('cam-scope-selection').isChecked(), 'selection scope lost');
        const joined = (await getActiveDoc(page)).entities.find(e => e.camDogbone);
        const selected = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        assert(joined && selected.length === 1 && selected[0] === joined.id, 'selection must follow the joined pocket');
        await page.keyboard.press('Escape');
        return '4 loose pieces replaced by one pocket, 4 reliefs, depth and scope restored, verification cleared, one Undo, picked edge follows pocket';
      });

      await recordStep('Dog-bones', 'Output > Dog-bones > T-bone', 'Acute corner, cancel, accept diagonal, undo', async () => {
        await startBlankViaRibbon(page);
        const points = ['0,0', '80,0', '80,30', '40,30', '60,60', '0,60'];
        for (let i = 0; i < points.length; i++) await line(points[i], points[(i + 1) % points.length]);
        await zoomExtents();
        await clickRibbonTab(page, 'Output');
        const before = (await getActiveDoc(page)).entities;
        const chooseT = async () => {
          await clearSelection();
          await clickWorld(20, 0);
          await clickRibbonTool(page, /^Dog-bones$/i);
          await clickChip(page, /^T-bone style/);
          await submitCli(page, '6');
          await waitPrompt(page, /T-bone cannot reach/);
          await assertCommandFits();
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'T-bone changed an acute corner before confirmation');
        };
        await chooseT();
        await page.keyboard.press('Escape');
        await waitNoCommand(page);
        await chooseT();
        await clickChip(page, /^Dog-bone style/);
        await waitNoCommand(page);
        const after = (await getActiveDoc(page)).entities;
        assert(after.length === 1 && after[0].camDogbone?.style === 'dogbone', 'expected a single diagonal relief');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'one Undo must restore all six edges');
        return 'T-bone declined, Esc unchanged, dog-bone applied only on request, restored with one Undo';
      });

      // 11. fokus-cnc-01 (K1, K2, K3): custom 4 mm bit remembered across DOGBONE/KERFCOMP/Studio, safe Re-apply step 3
      //     with selection kept + 1x Ctrl+Z, skipped dog-bone cutout reason + 1-click bit fix, Z0 + per-controller G4 dwell.
      await recordStep('CNC / CAM fokus-cnc-01', 'Custom Ø4 mm + Re-apply + Dog-bone Ø6 vs Ø6.35 + Z0/G4', 'K1 custom bit & undo, K2 skipped cutout fix, K3 Z0 & 5-controller G4', async () => {
        const fs = await import('node:fs');
        await startBlankViaRibbon(page);
        await rect(0, 0, 200, 120);
        await rect(50, 35, 150, 85);
        await zoomExtents();

        // K1: DOGBONE 4 mm → KERFCOMP Enter (remembers 4 mm, leaves CAM_KERF selected) → Studio opens with Custom 4 mm!
        await clickRibbonTab(page, 'Output');
        await clickWorld(100, 35); // select 100×50 cutout
        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /router bit diameter/);
        await submitCli(page, '4');
        await waitNoCommand(page);
        await clearSelection();
        await clickRibbonTool(page, /^Kerf Offset$/i);
        await waitPrompt(page, /<4>/);
        await submitCli(page, ''); // Enter accepts remembered 4 mm
        await waitNoCommand(page);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 2, null, { timeout: 4000 });
        // Open Studio with ONLY the 2 CAM_KERF entities selected (exact K1 bug trigger!)
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-bit"]', { timeout: 4000 });
        assert((await page.getByTestId('cam-bit').inputValue()) === 'custom', 'Studio did not remember custom 4 mm bit');
        assert((await page.getByTestId('cam-custom-bit-diameter').inputValue()) === '4', 'Custom bit field not pre-filled with 4');
        assert(/Z0 is the top surface/i.test(await page.getByTestId('cam-z0-note').innerText()), 'Z0 note missing in Studio');

        // Switch Step 4 to Ø3 mm → Re-apply step 3 asks for confirmation, keeps selection (2 outlines), and 1× Ctrl+Z restores 4 mm!
        const confirm = page.getByTestId('cam-confirm-tool-depth');
        await confirm.check();
        await page.getByTestId('cam-bit').selectOption('em-3mm');
        assert(!await confirm.isChecked(), 'bit change kept confirmation');
        await page.getByTestId('cam-gcode-blocker').waitFor({ state: 'visible', timeout: 3000 });
        assert(await page.getByTestId('cam-use-kerf-bit').isVisible(), 'Use Ø4 mm in step 4 button missing');
        await page.getByTestId('cam-reapply-kerf-for-bit').click();
        await page.getByTestId('cam-reapply-confirm').waitFor({ state: 'visible', timeout: 3000 });
        await page.getByTestId('cam-reapply-confirm-btn').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-gcode-blocker"]'), null, { timeout: 4000 });
        const scopeAfterReapply = await page.getByTestId('cam-scope-status').innerText();
        assert(/Selection \(2 outlines\)/.test(scopeAfterReapply) && !/0 outlines/.test(scopeAfterReapply), `Selection emptied after Re-apply step 3: "${scopeAfterReapply}"`);
        await confirm.check();
        // One Ctrl+Z restores the 4 mm kerf toolpaths cleanly!
        await page.keyboard.press('Control+z');
        await page.getByTestId('cam-gcode-blocker').waitFor({ state: 'visible', timeout: 4000 });
        assert(!await confirm.isChecked(), 'Undo kept confirmation');
        assert(/4 mm/.test(await page.getByTestId('cam-gcode-blocker').innerText()), 'Ctrl+Z did not restore 4 mm kerf paths');
        // Click "Use Ø4 mm in step 4" → matches back to Custom 4 mm without changing the drawing
        await page.getByTestId('cam-use-kerf-bit').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-gcode-blocker"]'), null, { timeout: 4000 });
        assert((await page.getByTestId('cam-bit').inputValue()) === 'custom', 'Use Ø4 mm button did not select custom bit');
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [dl4] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.getByTestId('cam-export-gcode').click()]);
        const nc4 = fs.readFileSync(await dl4.path(), 'utf8');
        assert(/diameter 4 mm/.test(nc4) && /Z0: top surface/.test(nc4) && /M3 S\d+\r?\nG4 P3 ; /.test(nc4), `Custom 4 mm G-code header/dwell invalid: ${nc4.slice(0, 450)}`);

        // K3: verify controller-exact G4 dwell on Marlin (G4 S3), Mach3 (G4 P3.0), and Fanuc (G4 P3000)
        const postSelect = page.locator('label', { hasText: /Machine \(post-processor\)/i }).locator('select');
        for (const [post, re] of [['marlin', /M3 S\d+\r?\nG4 S3 ; /], ['mach3', /M3 S\d+\r?\nG4 P3\.0 \(/], ['fanuc', /M3 S\d+\r?\nG4 P3000 \(/]]) {
          await postSelect.selectOption(post);
          await reviewTravelAndWaste();
          await page.getByTestId('cam-confirm-tool-depth').check();
          const [dlp] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.getByTestId('cam-export-gcode').click()]);
          const ncp = fs.readFileSync(await dlp.path(), 'utf8');
          assert(re.test(ncp), `${post} dwell mismatch: ${ncp.slice(0, 500)}`);
        }
        await postSelect.selectOption('grbl');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

        // K2: 100×50 cutout with Ø6 mm dog-bones + Ø6.35 mm bit → real reason, pause before partial export, 1-click switch to Ø6 mm fixes it!
        await startBlankViaRibbon(page);
        await rect(0, 0, 200, 120);
        await rect(50, 35, 150, 85);
        await zoomExtents();
        await clickWorld(100, 35);
        await clickRibbonTool(page, /^Dog-bones$/i);
        await waitPrompt(page, /router bit diameter/);
        await submitCli(page, '6');
        await waitNoCommand(page);
        await clearSelection();
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        await page.waitForSelector('[data-testid="cam-bit"]', { timeout: 4000 });
        await page.getByTestId('cam-bit').selectOption('em-1-4in'); // Ø6.35 mm
        const smallText = await page.getByTestId('cam-small-holes').innerText();
        assert(/100\s*×\s*50\s*mm/i.test(smallText) && /dog-bone/i.test(smallText) && /6 mm/.test(smallText) && /6\.35 mm/.test(smallText), `K2 real dog-bone reason missing: "${smallText}"`);
        let blockedPartial = false;
        const onBlockedPartial = () => { blockedPartial = true; };
        page.once('download', onBlockedPartial);
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        await page.getByTestId('cam-export-gcode').click();
        await waitRaf(page);
        page.off('download', onBlockedPartial);
        assert(!blockedPartial, 'K2 partial G-code exported without deliberate opt-in');
        await page.getByTestId('cam-switch-fitting-bit').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="cam-small-holes"]'), null, { timeout: 4000 });
        assert((await page.getByTestId('cam-bit').inputValue()) === 'em-6mm', '1-click switch did not pick Ø6 mm bit');
        await page.getByTestId('cam-apply-kerf').click();
        await page.waitForFunction(() => /CAM_KERF/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 6000 });
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const [dl6] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.getByTestId('cam-export-gcode').click()]);
        const nc6 = fs.readFileSync(await dl6.path(), 'utf8');
        assert(/2 paths.*skipped=0/.test(nc6) && /Outer Profile/.test(nc6) && /Inner Cutout/.test(nc6), `K2 fixed Ø6 G-code missing cutout: ${nc6.slice(0, 400)}`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'K1 custom Ø4 mm + safe Re-apply + Ctrl+Z; K2 100×50 dog-bone reason + 1-click Ø6 switch; K3 Z0 + GRBL/Marlin/Mach3/Fanuc G4 dwell';
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 300)}`);
    } finally {
      await context.close();
    }
  },
};
