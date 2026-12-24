// Suite 08 · 8.G[block_attribute_follow] — #176: attribute text from a DXF/DWG block follows the block.
// Mouse-first L3: open a synthetic DXF whose INSERT carries its own ATTRIB placement, then Move, Rotate and Copy from
// the Ribbon with typed points, drag the insertion grip, change X and the angle in Properties, Undo/Redo, Mirror,
// and save as DXF, DWG and .f2d and reopen each. Every step checks the stored ATTRIB place against the facit and
// that the text is drawn there on the canvas (and gone from the old place).

import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

/** Block TB: a 10-unit line and ATTDEF R1. INSERT (50,50), 90°, scale 2 with ATTRIB R1 "101" at (40,50), 90°, height 5, centred. */
export function attribBlockDxf() {
  return Buffer.from([
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'BLOCKS',
    0, 'BLOCK', 8, '0', 2, 'TB', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'TB',
    0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 10, 21, 0, 31, 0,
    0, 'ATTDEF', 8, '0', 10, 5, 20, 0, 30, 0, 40, 2.5, 1, 'X', 3, 'Room', 2, 'R1', 70, 0,
    0, 'ENDBLK', 8, '0',
    0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    0, 'INSERT', 8, '0', 66, 1, 2, 'TB', 10, 50, 20, 50, 30, 0, 41, 2, 42, 2, 50, 90,
    0, 'ATTRIB', 8, '0', 10, 40, 20, 50, 30, 0, 40, 5, 1, '101', 2, 'R1', 70, 0, 50, 90, 41, 0.8, 72, 1, 11, 40, 21, 50, 31, 0,
    0, 'SEQEND', 8, '0',
    0, 'ENDSEC',
    0, 'EOF',
  ].join('\n') + '\n', 'utf8');
}

/** ATTRIB R1 group 11/21 (centre alignment point) and 50 of every INSERT in a DXF text. */
function dxfAttribs(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i] !== '0' || lines[i + 1] !== 'ATTRIB') continue;
    const rec = new Map();
    for (let j = i + 2; j < lines.length - 1 && lines[j] !== '0'; j += 2) if (!rec.has(lines[j])) rec.set(lines[j], lines[j + 1]);
    out.push({ x: Number(rec.get('11') ?? rec.get('10')), y: Number(rec.get('21') ?? rec.get('20')), rot: Number(rec.get('50') ?? 0) });
  }
  return out;
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const normDeg = (r) => (((r * 180 / Math.PI) % 360) + 360) % 360;
const sameDeg = (a, b, eps = 1e-6) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= eps;

export default {
  id: 'block_attribute_follow',
  title: 'Attribute text of an imported block follows Move, Rotate, Copy, grips, Properties, Mirror, Undo and saves',
  commands: ['MOVE', 'ROTATE', 'COPY', 'MIRROR', 'UNDO', 'REDO'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep, submitCli } = ctx;
    const shots = process.env.BLOCK_ATTRIBUTE_REVIEW_DIR;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const w = String(viewport.width);
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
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
      const inserts = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
      const att = (ins) => ins.attributeOverrides?.R1;
      /** Ink on the drawing canvas in a world box around a point (fraction of pixels in strong contrast to the background). */
      const inkAround = async (x, y, half = 3) => {
        const a = await worldToPagePoint(page, x - half, y + half);
        const b = await worldToPagePoint(page, x + half, y - half);
        return page.getByTestId('cad-scene-canvas').evaluate((canvas, { a, b }) => {
          const rect = canvas.getBoundingClientRect();
          const sx = canvas.width / rect.width;
          const sy = canvas.height / rect.height;
          const x0 = Math.round((Math.min(a.x, b.x) - rect.left) * sx);
          const y0 = Math.round((Math.min(a.y, b.y) - rect.top) * sy);
          const wPx = Math.max(1, Math.round(Math.abs(b.x - a.x) * sx));
          const hPx = Math.max(1, Math.round(Math.abs(b.y - a.y) * sy));
          const c = canvas.getContext('2d');
          const bg = c.getImageData(2, 2, 1, 1).data;
          const d = c.getImageData(x0, y0, wPx, hPx).data;
          let ink = 0;
          for (let i = 0; i < d.length; i += 4) {
            // Strong contrast only: drawn text, not the faint grid lines.
            if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 300) ink++;
          }
          return ink / (d.length / 4);
        }, { a, b });
      };
      /** The text "101" (height 5) is drawn around its anchor; nothing is left at the old place. */
      const expectDrawnAt = async (anchor, rotDeg, old, label) => {
        await waitRaf(page);
        await waitRaf(page);
        // Centre of the text body: half a height "up" from the anchor (perpendicular to the text direction).
        const r = rotDeg * Math.PI / 180;
        const cx = anchor.x - Math.sin(r) * 2.5;
        const cy = anchor.y + Math.cos(r) * 2.5;
        const here = await inkAround(cx, cy, 3);
        assert(here > 0.03, `${label}: attribute text must be drawn at ${cx.toFixed(1)},${cy.toFixed(1)} (ink ${here.toFixed(3)})`);
        if (old) {
          const ro = old.rot * Math.PI / 180;
          const gone = await inkAround(old.x - Math.sin(ro) * 2.5, old.y + Math.cos(ro) * 2.5, 3);
          assert(gone < 0.01, `${label}: no text may stay at the old place ${old.x},${old.y} (ink ${gone.toFixed(3)})`);
        }
      };
      const expectAtt = (ins, x, y, rotDeg, label) => {
        const ov = att(ins);
        assert(ov && near(ov.position.x, x) && near(ov.position.y, y) && sameDeg(normDeg(ov.rotation), rotDeg) && near(ov.height, 5),
          `${label}: ATTRIB must be at ${x},${y} ${rotDeg}° h5, got ${JSON.stringify(ov)}`);
      };
      const selectOnly = async (x, y) => {
        await key('Escape');
        await key('Escape');
        await clickAt(x, y);
        const sel = (await state()).selectionIds;
        assert(sel.length === 1, `Expected the block to be selected at ${x},${y}, got ${sel.length}`);
        return sel[0];
      };
      const zoom = async () => {
        for (const input of ['ZOOM', 'W', '-20,-110', '190,120']) await submitCli(page, input);
        await waitRaf(page);
      };
      const openBuffer = async (name, buffer, count) => {
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
        // A new tab opens, or the untouched start tab is reused for the first file.
        await page.waitForFunction(({ tabs, count, base }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(base)) && s.entityCount === count;
        }, { tabs, count, base: name.replace(/\.[^.]+$/, '') }, { timeout: 15000 });
        await zoom();
      };
      const saveAs = async (fmt, name) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${fmt}`).click();
        let file = null;
        page.once('download', (d) => { file = d; });
        await page.getByTestId('save-as-confirm-btn').click();
        const dialog = page.getByTestId('confirm-dialog');
        const t0 = Date.now();
        // The browser download check and a DWG loss question may follow; the file name holds no word of the dialogs.
        while (Date.now() - t0 < 20000) {
          const text = await dialog.innerText({ timeout: 200 }).catch(() => '');
          if (/Did the download finish\?/.test(text)) {
            await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
          } else if (/Save as DWG\?/.test(text)) {
            assert(!/attribute/i.test(text), `DWG must not report the attributes as lost: ${text.slice(0, 300)}`);
            await page.getByTestId('confirm-dialog-secondary').click().catch(() => {});
          }
          const verified = page.getByTestId('file-notice-download-verified');
          if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
          if (file && !(await dialog.isVisible().catch(() => false))) break;
          await page.waitForTimeout(100);
        }
        assert(file, `${fmt}: no download`);
        return readFileSync(await file.path());
      };
      const propsInput = async (label) => {
        const input = page.getByLabel(label, { exact: true }).first();
        if (!(await input.isVisible())) {
          const rail = page.locator('[data-testid="props-edge-rail"] button');
          if (await rail.isVisible()) await rail.click();
        }
        await input.waitFor({ state: 'visible', timeout: 4000 });
        return input;
      };
      const closeFlyout = async () => {
        const flyoutClose = page.locator('aside.props-dock.dock-flyout > .dock-header button.dock-close').first();
        if (await flyoutClose.isVisible()) {
          await flyoutClose.click();
          await waitRaf(page);
        }
      };
      try {
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        await recordStep('Block attribute', 'Open DXF with an ATTRIB of its own', w, async () => {
          await openBuffer('attrib-block.dxf', attribBlockDxf(), 1);
          const [ins] = await inserts();
          expectAtt(ins, 40, 50, 90, 'Opened');
          await expectDrawnAt({ x: 40, y: 50 }, 90, null, 'Opened');
          await shot('01-open');
          return 'INSERT (50,50) 90° ×2; ATTRIB 101 at 40,50 90°';
        });

        await recordStep('Block attribute', 'Click block > Home > Move > 0,0 > 10,0', w, async () => {
          const depth = (await state()).undoDepth;
          await selectOnly(50, 62);
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Move$/i);
          await submitCli(page, '0,0');
          await submitCli(page, '10,0');
          const [ins] = await inserts();
          assert(near(ins.position.x, 60) && near(ins.position.y, 50), `Block must be at 60,50, got ${JSON.stringify(ins.position)}`);
          expectAtt(ins, 50, 50, 90, 'Move');
          assert((await state()).undoDepth === depth + 1, 'Move must be one undo step');
          await expectDrawnAt({ x: 50, y: 50 }, 90, { x: 40, y: 50, rot: 90 }, 'Move');
          await shot('02-move');
          return 'ATTRIB 50,50 (facit 50,50)';
        });

        await recordStep('Block attribute', 'Click block > Home > Rotate > 60,50 > -90', w, async () => {
          await selectOnly(60, 62);
          await clickRibbonTool(page, /^Rotate$/i);
          await submitCli(page, '60,50');
          await submitCli(page, '-90');
          const [ins] = await inserts();
          expectAtt(ins, 60, 60, 0, 'Rotate');
          await expectDrawnAt({ x: 60, y: 60 }, 0, { x: 50, y: 50, rot: 90 }, 'Rotate');
          await shot('03-rotate');
          return 'ATTRIB 60,60 0° (facit 60,60 0°)';
        });

        await recordStep('Block attribute', 'Click block > Home > Copy > 0,0 > 0,-100', w, async () => {
          await selectOnly(72, 50);
          await clickRibbonTool(page, /^Copy$/i);
          await submitCli(page, '0,0');
          await submitCli(page, '0,-100');
          await key('Escape');
          const all = await inserts();
          assert(all.length === 2, `Copy must give 2 blocks, got ${all.length}`);
          expectAtt(all[0], 60, 60, 0, 'Copy original');
          expectAtt(all[1], 60, -40, 0, 'Copy');
          await expectDrawnAt({ x: 60, y: -40 }, 0, null, 'Copy');
          return 'Copy ATTRIB 60,-40 (facit 60,-40); original unchanged';
        });

        await recordStep('Block attribute', 'Click block > drag insertion grip with the mouse', w, async () => {
          await selectOnly(72, 50);
          const [before] = await inserts();
          const offset = { x: att(before).position.x - before.position.x, y: att(before).position.y - before.position.y };
          await clickAt(60, 50); // the insertion grip
          await clickAt(95, 15);
          const [ins] = await inserts();
          assert(Math.hypot(ins.position.x - before.position.x, ins.position.y - before.position.y) > 20, 'Grip must move the block');
          const ov = att(ins).position;
          assert(near(ov.x - ins.position.x, offset.x) && near(ov.y - ins.position.y, offset.y),
            `Grip: text must keep its offset ${JSON.stringify(offset)} from the block, got ${JSON.stringify({ x: ov.x - ins.position.x, y: ov.y - ins.position.y })}`);
          await expectDrawnAt(ov, 0, { x: 60, y: 60, rot: 0 }, 'Grip');
          await key('Escape');
          return `Block to ${ins.position.x.toFixed(2)},${ins.position.y.toFixed(2)}; text offset kept (0,10)`;
        });

        await recordStep('Block attribute', 'Properties: X = 40, Rotation -90, Undo, Redo', w, async () => {
          const [start] = await inserts();
          await selectOnly(start.position.x + 12, start.position.y);
          const x = await propsInput('Pos X');
          await x.fill('40');
          await x.press('Enter');
          await waitRaf(page);
          let [ins] = await inserts();
          assert(near(ins.position.x, 40), `Pos X must be 40, got ${ins.position.x}`);
          expectAtt(ins, 40, ins.position.y + 10, 0, 'Properties X');
          const rot = await propsInput('Rotation °');
          await rot.fill('-90');
          await rot.press('Enter');
          await waitRaf(page);
          [ins] = await inserts();
          // -90° about the insert point: offset (0,10) → (10,0), text 0° → 270°.
          expectAtt(ins, 50, ins.position.y, 270, 'Properties rotation');
          await closeFlyout();
          await expectDrawnAt({ x: 50, y: ins.position.y }, 270, { x: 40, y: ins.position.y + 10, rot: 0 }, 'Properties rotation');
          await key('Escape');
          await page.getByTestId('cli-input').press('Control+z');
          await waitRaf(page);
          [ins] = await inserts();
          expectAtt(ins, 40, ins.position.y + 10, 0, 'Undo');
          await page.getByTestId('cli-input').press('Control+y');
          await waitRaf(page);
          [ins] = await inserts();
          expectAtt(ins, 50, ins.position.y, 270, 'Redo');
          await shot('04-properties');
          return 'X 40 → text 40,y+10; rotation -90 → text 50,y 270°; Undo and Redo follow';
        });

        await recordStep('Block attribute', 'Click copy > Home > Mirror > x=100 axis > erase source', w, async () => {
          await selectOnly(72, -50);
          await clickRibbonTool(page, /^Mirror$/i);
          await submitCli(page, '100,0');
          await submitCli(page, '100,100');
          await submitCli(page, 'Y');
          const all = await inserts();
          const copy = all.find((i) => near(i.position.x, 140));
          assert(copy, `Mirrored copy must be at x=140, got ${JSON.stringify(all.map((i) => i.position))}`);
          // 0° mirrored across a vertical axis would read upside down: Desk2D keeps it readable at 0°.
          expectAtt(copy, 140, -40, 0, 'Mirror');
          assert(att(copy).align === 'center', 'Centred text stays centred');
          await expectDrawnAt({ x: 140, y: -40 }, 0, { x: 60, y: -40, rot: 0 }, 'Mirror');
          await shot('05-mirror');
          return 'Mirrored ATTRIB 140,-40 0° readable, centred';
        });

        const finalDoc = await getActiveDoc(page);
        const want = finalDoc.entities.filter((e) => e.type === 'insert').map((i) => att(i));
        const reopenAndCheck = async (label, name, buffer) => {
          await openBuffer(name, buffer, 2);
          const got = (await inserts()).map((i) => att(i));
          for (const ov of want) {
            const match = got.find((g) => g && near(g.position.x, ov.position.x, 1e-4) && near(g.position.y, ov.position.y, 1e-4)
              && sameDeg(normDeg(g.rotation), normDeg(ov.rotation), 1e-4) && near(g.height, 5, 1e-6));
            assert(match, `${label}: reopened ATTRIB ${JSON.stringify(ov)} missing in ${JSON.stringify(got)}`);
            await expectDrawnAt(ov.position, normDeg(ov.rotation), null, label);
          }
          return got.map((g) => `${g.position.x.toFixed(2)},${g.position.y.toFixed(2)} ${normDeg(g.rotation).toFixed(0)}°`).join(' | ');
        };
        await recordStep('Block attribute', 'Save as DXF > reopen', w, async () => {
          const bytes = await saveAs('dxf', 'room-block');
          const written = dxfAttribs(bytes.toString('utf8'));
          for (const ov of want) {
            assert(written.some((a) => near(a.x, ov.position.x, 1e-6) && near(a.y, ov.position.y, 1e-6) && sameDeg(a.rot, normDeg(ov.rotation), 1e-6)),
              `DXF must write ATTRIB at ${JSON.stringify(ov.position)}: ${JSON.stringify(written)}`);
          }
          return 'Written ' + JSON.stringify(written) + '; reopened ' + await reopenAndCheck('DXF', 'room-block-reopen.dxf', bytes);
        });
        await recordStep('Block attribute', 'Save as DWG > reopen', w, async () => {
          const bytes = await saveAs('dwg', 'room-block');
          return 'Reopened ' + await reopenAndCheck('DWG', 'room-block-reopen.dwg', bytes);
        });
        await recordStep('Block attribute', 'Save as .f2d > reopen', w, async () => {
          const bytes = await saveAs('f2d', 'room-block');
          return 'Reopened ' + await reopenAndCheck('.f2d', 'room-block-reopen.f2d', bytes);
        });
        assert(guards.telemetry.pageErrors.length === 0, 'Unexpected page errors: ' + guards.telemetry.pageErrors.join(' | '));
      } finally {
        await context.close();
      }
    }
  },
};
