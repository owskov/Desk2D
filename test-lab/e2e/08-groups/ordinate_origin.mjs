// Suite 08 · 8.G[ordinate_origin] — ordinate dimensions measure from their own origin (AutoCAD rule).
// Mouse-first L3: open a DXF whose ordinates have an origin away from 0,0 and read the value the user sees in
// Properties; make DIMORDINATE from the Ribbon in a moved 2D UCS; move only the dimension; save as DXF, check the
// written origin (group 10) and reopen the saved file.

import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

/** Synthetic plate 100,50 – 200,120 with an X and a Y ordinate measured from the plate corner (origin 100,50). */
function plateWithOrdinatesDxf() {
  const p = [];
  const pair = (c, v) => p.push(String(c), String(v));
  for (const [c, v] of [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES']]) pair(c, v);
  const corners = [[100, 50], [200, 50], [200, 120], [100, 120]];
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = corners[i];
    const [x2, y2] = corners[(i + 1) % 4];
    for (const [c, v] of [[0, 'LINE'], [8, 'CUT'], [10, x1], [20, y1], [30, 0], [11, x2], [21, y2], [31, 0]]) pair(c, v);
  }
  const ordinate = (handle, x, leader) => {
    for (const [c, v] of [[0, 'DIMENSION'], [5, handle], [100, 'AcDbEntity'], [8, 'DIM'], [100, 'AcDbDimension'],
      [10, 100], [20, 50], [30, 0], [11, leader[0]], [21, leader[1]], [31, 0], [70, 6 | (x ? 64 : 0)], [3, 'Standard'],
      [100, 'AcDbOrdinateDimension'], [13, 130], [23, 80], [33, 0], [14, leader[0]], [24, leader[1]], [34, 0]]) pair(c, v);
  };
  ordinate('1A', true, [130, 150]);
  ordinate('1B', false, [240, 80]);
  pair(0, 'ENDSEC');
  pair(0, 'EOF');
  return Buffer.from(p.join('\n') + '\n', 'utf8');
}

/** The first ordinate DIMENSION's group 10 in a DXF text. */
function ordinateOrigins(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i] !== '0' || lines[i + 1] !== 'DIMENSION') continue;
    const rec = new Map();
    for (let j = i + 2; j < lines.length - 1 && lines[j] !== '0'; j += 2) if (!rec.has(lines[j])) rec.set(lines[j], lines[j + 1]);
    if ((Number(rec.get('70')) & 15) === 6) out.push({ x: Number(rec.get('10')), y: Number(rec.get('20')) });
  }
  return out;
}

export default {
  id: 'ordinate_origin',
  title: 'Ordinate dimensions measure from their own origin when opened, made, moved and saved',
  commands: ['DIMORDINATE', 'UCS', 'MOVE', 'STRETCH'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep, submitCli } = ctx;
    const shots = process.env.ORDINATE_REVIEW_DIR;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const w = String(viewport.width);
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const clickAt = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.down();
        await page.mouse.up();
        await waitRaf(page);
      };
      const shot = async (name) => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: path.join(shots, `${name}-${w}.png`) });
      };
      // The value the user reads in Properties for the single selected dimension.
      const shownLength = async () => {
        const row = page.locator('.prop-kv', { has: page.locator('span', { hasText: /^(Length|Længde)$/ }) }).first();
        if (!(await row.isVisible())) {
          // Narrow windows collapse Properties to the left edge rail: open it as a user would.
          const rail = page.locator('[data-testid="props-edge-rail"] button');
          if (await rail.isVisible()) await rail.click();
        }
        await row.waitFor({ state: 'visible', timeout: 4000 });
        const value = (await row.locator('strong').innerText()).trim();
        // A flyout covers part of the canvas: close it again, as a user would before clicking there.
        const flyoutClose = page.locator('aside.props-dock.dock-flyout > .dock-header button.dock-close').first();
        if (await flyoutClose.isVisible()) {
          await flyoutClose.click();
          await waitRaf(page);
        }
        return value;
      };
      const selectOnly = async (x, y) => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await clickAt(x, y);
        const sel = (await state()).selectionIds;
        assert(sel.length === 1, `Expected one selected dimension at ${x},${y}, got ${sel.length}`);
        return sel[0];
      };
      const zoomPlate = async () => {
        for (const input of ['ZOOM', 'W', '60,20', '300,220']) await submitCli(page, input);
        await waitRaf(page);
      };
      try {
        await recordStep('Ordinate origin', 'Open DXF > select dimension > Properties', w, async () => {
          await page.locator('[data-testid="file-open-input"]').setInputFiles({
            name: 'plate-ordinates.dxf', mimeType: 'application/dxf', buffer: plateWithOrdinatesDxf(),
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 6, null, { timeout: 10000 });
          await zoomPlate();
          await selectOnly(130, 125); // on the X ordinate's leader
          const x = await shownLength();
          await shot('01-open-x');
          await selectOnly(215, 80); // on the Y ordinate's leader
          const y = await shownLength();
          assert(x === '30.00' && y === '30.00', `Opened ordinates must measure from the plate corner: X ${x}, Y ${y} (expected 30.00)`);
          return `X ${x}, Y ${y} from origin 100,50`;
        });

                await recordStep('Ordinate origin', 'View > 2D UCS, Annotate > Ordinate', w, async () => {
          await page.keyboard.press('Escape');
          await clickRibbonTab(page, 'View');
          await clickRibbonTool(page, /2D UCS/i);
          await clickAt(100, 50);
          await page.locator('.cli-opt-chip', { hasText: /0° \(Keep Axis\)|0°/ }).first().click();
          await waitRaf(page);
          const ucs = (await getActiveDoc(page)).ucs;
          assert(Math.hypot(ucs.origin.x - 100, ucs.origin.y - 50) < 1e-6 && Math.abs(ucs.rotation) < 1e-9, 'UCS origin must be the plate corner');
          const before = new Set((await getActiveDoc(page)).entities.map((e) => e.id));
          await clickRibbonTab(page, 'Annotate');
          await clickRibbonTool(page, /^Ordinate$/i);
          await clickAt(200, 120); // plate corner (endpoint snap)
          await clickAt(200, 170); // vertical leader = X ordinate
          const made = (await getActiveDoc(page)).entities.find((e) => !before.has(e.id));
          assert(made?.type === 'dimension' && made.dimType === 'ordinate', 'DIMORDINATE must add one ordinate dimension');
          await selectOnly(200, 150);
          const v = await shownLength();
          await shot('02-ucs-ordinate');
          assert(v === '100.00', `New ordinate must measure from the UCS origin: ${v} (expected 100.00)`);
          return `X ${v} from UCS origin 100,50`;
        });

        await recordStep('Ordinate origin', 'Home > Move: only an opened dimension, then the whole drawing', w, async () => {
          const values = async () => {
            const doc = await getActiveDoc(page);
            return doc.entities.filter((e) => e.type === 'dimension').length;
          };
          // Only the opened X ordinate (not associative): its origin moves with it, so the value stays (AutoCAD).
          await selectOnly(130, 125);
          let depth = (await state()).undoDepth;
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Move$/i);
          await clickAt(130, 150);
          await clickAt(170, 180);
          assert((await state()).undoDepth === depth + 1, 'Move must be one edit');
          await selectOnly(170, 155);
          const alone = await shownLength();
          await shot('03-moved-dimension');
          // The whole drawing (Ctrl+A on the canvas), including the associative ordinate made above.
          await page.keyboard.press('Escape');
          const empty = await worldToPagePoint(page, 280, 200);
          await page.mouse.move(empty.x, empty.y);
          await page.keyboard.press('Control+a');
          await waitRaf(page);
          const selected = (await state()).selectionIds.length;
          assert(selected === 7 && (await values()) === 3, `Ctrl+A must select the whole drawing, got ${selected}`);
          depth = (await state()).undoDepth;
          await clickRibbonTool(page, /^Move$/i);
          await clickAt(100, 50);
          await clickAt(150, 70);
          assert((await state()).undoDepth === depth + 1, 'Move of the drawing must be one edit');
          await selectOnly(250, 165);
          const made = await shownLength();
          await selectOnly(220, 175);
          const opened = await shownLength();
          await shot('04-moved-drawing');
          assert(alone === '30.00' && made === '100.00' && opened === '30.00',
            `Move keeps ordinate values as in AutoCAD: alone ${alone}, drawing ${made} / ${opened}`);
          return `Alone ${alone}; whole drawing ${made} and ${opened}`;
        });

        await recordStep('Ordinate origin', 'Save As DXF > reopen', w, async () => {
          await page.keyboard.press('Escape');
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('Plate-ordinates');
          await page.getByTestId('save-as-fmt-dxf').click();
          const [file] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('save-as-confirm-btn').click()]);
          const text = readFileSync(await file.path(), 'utf8');
          const origins = ordinateOrigins(text);
          // Expected: each ordinate's own origin in the drawing (the moves were mouse clicks, so not round numbers),
          // roughly 190,100 for the opened X ordinate and 150,70 for the other two.
          const want = (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension').map((e) => e.ordinateOrigin);
          assert(origins.length === 3 && want.length === 3 && want.every((o, i) => o && Math.hypot(o.x - origins[i].x, o.y - origins[i].y) < 1e-6)
            && Math.hypot(origins[0].x - 190, origins[0].y - 100) < 1 && Math.hypot(origins[1].x - 150, origins[1].y - 70) < 1,
            'Saved ordinates must keep their own origin in group 10: ' + JSON.stringify({ origins, want }));
          const confirm = page.getByTestId('confirm-dialog-confirm');
          if (await confirm.waitFor({ timeout: 4000 }).then(() => true, () => false)) await confirm.click();
          await page.locator('[data-testid="file-open-input"]').setInputFiles({
            name: 'Plate-ordinates-reopened.dxf', mimeType: 'application/dxf', buffer: Buffer.from(text, 'utf8'),
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('reopened'), null, { timeout: 10000 });
          await zoomPlate();
          await selectOnly(220, 175);
          const x = await shownLength();
          await selectOnly(250, 165);
          const moved = await shownLength();
          await shot('05-reopened');
          assert(x === '30.00' && moved === '100.00', `Reopened values changed: ${x} / ${moved}`);
          return `Group 10 written; reopened X ${x} and ${moved}`;
        });

        await recordStep('Ordinate origin', 'Stretch feature point without text > keeps X axis > one Ctrl+Z restores', w, async () => {
          await page.keyboard.press('Escape');
          const beforeDoc = await getActiveDoc(page);
          const target = beforeDoc.entities.find((e) => e.type === 'dimension' && Math.abs(e.p1.x - 250) < 5 && Math.abs(e.p1.y - 140) < 5);
          assert(target && target.ordinateAxis === 'x', 'Expected reopened X ordinate at (250,140)');
          const depthBefore = (await state()).undoDepth;
          // Stretch only the feature corner around target.p1 by (+60,0) while leaving textPos outside the box.
          // Use * world coordinates because the reopened DXF keeps the moved UCS origin.
          const x1 = (target.p1.x - 8).toFixed(2);
          const y1 = (target.p1.y - 8).toFixed(2);
          const x2 = (target.p1.x + 8).toFixed(2);
          const y2 = (target.p1.y + 8).toFixed(2);
          for (const input of ['STRETCH', `*${x1},${y1}`, `*${x2},${y2}`, '*0,0', '*60,0']) await submitCli(page, input);
          await waitRaf(page);
          assert((await state()).undoDepth === depthBefore + 1, 'STRETCH must be one undo step');
          const stretchedDoc = await getActiveDoc(page);
          const after = stretchedDoc.entities.find((e) => e.id === target.id);
          assert(after?.type === 'dimension' && after.ordinateAxis === 'x', 'Stretched ordinate must keep ordinateAxis="x"');
          await selectOnly((after.p1.x + after.textPos.x) / 2, (after.p1.y + after.textPos.y) / 2);
          const stretchedVal = await shownLength();
          assert(stretchedVal === '160.00', `Stretched X ordinate must show 160.00, got ${stretchedVal}`);
          // One Ctrl+Z restores feature point and value
          await page.keyboard.press('Escape');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await state()).undoDepth === depthBefore, 'One Ctrl+Z must undo STRETCH');
          const undone = (await getActiveDoc(page)).entities.find((e) => e.id === target.id);
          assert(undone?.type === 'dimension' && Math.hypot(undone.p1.x - target.p1.x, undone.p1.y - target.p1.y) < 1e-6, 'Undo must restore p1');
          return `Stretched X=${stretchedVal}, one Ctrl+Z restored`;
        });
        assert(guards.telemetry.pageErrors.length === 0, 'Unexpected page errors: ' + guards.telemetry.pageErrors.join(' | '));
      } finally {
        await context.close();
      }
    }
  },
};
