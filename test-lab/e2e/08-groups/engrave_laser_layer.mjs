// Suite 08 · 8.G[engrave_laser_layer] — graveringsramme-konflikt-01: Engrave Name on a drawing prepared for laser
// (finde-ux-20261225-1855 K7, finde-ux-20261225-0501 K3). Mouse-first, in mm and in inches, on a synthetic plate:
// File > Open > Tools > Laser Studio > Cut PLADE > Apply (frame on ENGRAVE) > Output > Engrave Name: no layer clash, the pen is the
// layer's, the H field shows the height the text gets (with the reason), the studio says text or lines before Save,
// Apply, then Output > Export DXF: the saved file is measured (layer, colour, height, number of lines, cut layer
// unchanged) and one short line points to the laser file.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { buildDxf } from '../../fixtures/synthetic-laser-dxf.mjs';
import { makeEngraveFramePlateDxf } from '../../fixtures/synthetic-engrave-frame-dxf.mjs';

/** Entities of an ASCII DXF as { type, codes: { [code]: string[] } } (only what this check reads). */
function dxfSections(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const out = { layers: [], entities: [] };
  let section = null;
  let cur = null;
  let inLayerTable = false;
  for (const [c, v] of pairs) {
    if (c === '0' && v === 'SECTION') { section = null; cur = null; continue; }
    if (c === '2' && section === null && cur === null) { section = v; continue; }
    if (c === '0' && v === 'ENDSEC') { section = null; cur = null; continue; }
    if (section === 'TABLES') {
      if (c === '0' && v === 'TABLE') { inLayerTable = false; cur = null; continue; }
      if (c === '2' && cur === null && !inLayerTable) { inLayerTable = v === 'LAYER'; continue; }
      if (c === '0') { cur = inLayerTable && v === 'LAYER' ? { type: v, codes: {} } : null; if (cur) out.layers.push(cur); continue; }
    } else if (section === 'ENTITIES') {
      if (c === '0') { cur = { type: v, codes: {} }; out.entities.push(cur); continue; }
    }
    if (cur) (cur.codes[c] ??= []).push(v);
  }
  return out;
}

export default {
  id: 'engrave_laser_layer',
  title: 'Engrave Name on a laser-ready drawing: frame on ENGRAVE is a mark, layer colour, real height, text or lines, DXF hint',
  commands: ['ENGRAVETEXT', 'AILASER', 'DXFOUT'],
  async run(ctx) {
    const { context, page, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf } = ctx;
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const waitIdle = () =>
      page.waitForFunction(() => !/processing \d+\/\d+/.test(document.querySelector('[data-testid="bfs-summary"]')?.textContent || 'processing 0/1'), null, { timeout: 60000 });
    const perLayer = (doc) => {
      const out = {};
      for (const e of doc.entities) out[e.layer] = (out[e.layer] ?? 0) + 1;
      return out;
    };
    const openDxf = async (name, text, count) => {
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
      await page.waitForFunction(
        ([n, c]) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')) &&
          JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === c,
        [name, count],
        { timeout: 8000 },
      );
      await waitRaf(page);
    };
    const laserApply = async () => {
      await clickRibbonTab(page, 'Tools');
      await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
      await studio.waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('ailaser-suggest-load').click({ timeout: 15000 });
      await page.getByTestId('ailaser-ready-badge').waitFor({ state: 'visible', timeout: 10000 });
      const plate = page.locator('[data-testid="laser-plan-unknown"][data-layer="PLADE"]');
      await plate.waitFor({ state: 'visible' });
      assert(await page.getByTestId('ailaser-heal-apply').isDisabled(), 'The plate needs an explicit layer role before Apply');
      await plate.getByTestId('laser-plan-role-cut').click();
      await plate.waitFor({ state: 'detached' });
      const footer = page.getByTestId('bfs-apply-drawing');
      await ((await footer.count()) > 0 ? footer : page.getByTestId('ailaser-heal-apply')).click();
      await page.getByTestId('bfs-peek-close').click({ timeout: 8000 });
      await studio.waitFor({ state: 'detached', timeout: 5000 });
      await waitRaf(page);
    };

    try {
      for (const units of ['mm', 'in']) {
        const k = units === 'in' ? 25.4 : 1; // drawing units → mm
        const name = units === 'in' ? 'RUM-102.dxf' : 'RUM-101.dxf';
        let cutBefore = '';
        let lines = 0;
        let shownH = 0;
        await recordStep(`Laser-ready plate (${units})`, 'File > Open > Tools > Laser Studio > Cut PLADE > Apply', 'AILASER', async () => {
          await ctx.startBlankViaRibbon(page);
          await openDxf(name, makeEngraveFramePlateDxf(units), 3);
          await laserApply();
          const doc = await getActiveDoc(page);
          const counts = perLayer(doc);
          assert(counts.CUT === 2 && counts.ENGRAVE === 1, `After AI -> Laser: ${JSON.stringify(counts)}`);
          cutBefore = JSON.stringify(doc.entities.filter((e) => e.layer === 'CUT'));
          return `layers ${JSON.stringify(counts)} — the frame is on ENGRAVE`;
        });

        await recordStep(`Engrave Name on the frame (${units})`, 'Output > Engrave Name', 'ENGRAVETEXT (verb-first, open drawing)', async () => {
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^Engrave Name$/i);
          await studio.waitFor({ state: 'visible', timeout: 5000 });
          // The settings are remembered between runs: start each unit round with TEXT output.
          if ((await page.getByTestId('eng-output').inputValue()) !== 'text') await page.getByTestId('eng-output').selectOption('text');
          await waitIdle();
          const fit = await page.getByTestId('eng-fit').first().getAttribute('data-fit');
          assert(fit !== 'layer-conflict' && ['ok', 'scaled', 'manual'].includes(fit), `Fit status on a laser-ready plate: ${fit}`);
          assert((await page.getByTestId('eng-marks-ok').count()) === 0, 'Studio still asks "These are marks, not cuts" for the frame');
          const marks = await page.getByTestId('eng-marks-layer').innerText();
          assert(/1 frame on engraving layer "ENGRAVE" is a mark/.test(marks), `No note that the frame is a mark: "${marks}"`);
          assert((await page.getByTestId('eng-row-pen').innerText()).trim() === '3', 'Row pen is not the green ENGRAVE layer pen 3');
          assert(await page.getByTestId('eng-pen-layer').isChecked(), 'Layer colour is not on by default');
          assert((await page.getByTestId('eng-pen').inputValue()) === '3', 'Pen / colour field does not show the layer pen 3 that the text gets');
          assert((await page.getByTestId('eng-saved-as').getAttribute('data-output')) === 'text', 'Studio does not say it saves TEXT');
          assert(/saved as text/i.test(await page.getByTestId('eng-saved-as').innerText()), 'Saved-as line does not say text');
          assert(!(await page.getByTestId('bfs-apply-drawing').isDisabled()), 'Apply is disabled although nothing clashes');
          const summary = await page.getByTestId('bfs-summary').innerText();
          assert(/1 OK/.test(summary) && /0 to check/.test(summary), `The row is not OK without a warning: "${summary}"`);
          return `fit ${fit} · "${marks.trim()}" · pen 3 · saved as text`;
        });

        await recordStep(`Height shown is the height the text gets (${units})`, 'Row details > H = 60', 'K3: no room for 60 mm', async () => {
          const h = page.getByTestId('eng-item-height');
          await h.fill('60');
          await h.press('Enter');
          await waitIdle();
          await page.getByTestId('eng-height-shrunk').waitFor({ state: 'visible', timeout: 5000 });
          shownH = Number(await h.inputValue());
          assert(shownH > 2 && shownH < 60, `H field still shows ${shownH} mm`);
          const why = await page.getByTestId('eng-height-shrunk').innerText();
          assert(why.includes('60 mm') && why.includes(`${Number(shownH.toFixed(1))} mm`), `Reason beside H: "${why}"`);
          const fitCell = (await page.getByTestId('eng-fit').first().locator('xpath=..').innerText()).replace(/\s+/g, ' ');
          assert(fitCell.includes(shownH.toFixed(1)), `Fit column "${fitCell}" and H field ${shownH} disagree`);
          return `H ${shownH} mm · "${why.trim()}"`;
        });

        await recordStep(`Lines instead of text (${units})`, 'Rules & Output > Output = Exploded lines > Apply to Drawing', 'Saved-as line before Save', async () => {
          await page.getByTestId('eng-output').selectOption('polylines');
          await waitIdle();
          const savedAs = page.getByTestId('eng-saved-as');
          await page.waitForFunction(() => document.querySelector('[data-testid="eng-saved-as"]')?.getAttribute('data-output') === 'polylines', null, { timeout: 5000 });
          const words = await savedAs.innerText();
          const m = /saved as lines: (\d+) lines/i.exec(words);
          assert(m, `Saved-as line does not count the lines: "${words}"`);
          lines = Number(m[1]);
          await page.getByTestId('bfs-apply-drawing').click();
          await studio.waitFor({ state: 'detached', timeout: 5000 });
          await waitRaf(page);
          const doc = await getActiveDoc(page);
          const eng = doc.entities.filter((e) => e.layer === 'ENGRAVE');
          assert(eng.length === 1 + lines, `ENGRAVE has ${eng.length} objects, expected frame + ${lines} lines`);
          assert(eng.filter((e) => e.engravingStroke).every((e) => e.colorAci === 3), 'Engraved lines are not pen 3');
          assert(JSON.stringify(doc.entities.filter((e) => e.layer === 'CUT')) === cutBefore, 'The CUT layer changed');
          return `"${words.trim()}" → ENGRAVE ${eng.length} (frame + ${lines}) · CUT unchanged`;
        });

        await recordStep(`Export DXF of a laser-ready drawing (${units})`, 'Output > Export DXF', 'DXFOUT (Ribbon)', async () => {
          await clickRibbonTab(page, 'Output');
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="DXFOUT"]').first().click(),
          ]);
          const text = await fs.readFile(await download.path(), 'utf8');
          // ENGRAVE_LASER_DXF_DIR keeps the saved file (e.g. to open it in AutoCAD LT afterwards).
          if (process.env.ENGRAVE_LASER_DXF_DIR) {
            await fs.mkdir(process.env.ENGRAVE_LASER_DXF_DIR, { recursive: true });
            await fs.writeFile(path.join(process.env.ENGRAVE_LASER_DXF_DIR, `engrave-laser-${units}.dxf`), text);
          }
          const { layers, entities } = dxfSections(text);
          const engLayer = layers.find((l) => l.codes['2']?.[0] === 'ENGRAVE');
          assert(engLayer && Number(engLayer.codes['62']?.[0]) === 3, `ENGRAVE layer colour in the DXF: ${JSON.stringify(engLayer?.codes['62'])}`);
          const eng = entities.filter((e) => e.codes['8']?.[0] === 'ENGRAVE');
          const pens = new Set(eng.map((e) => Number(e.codes['62']?.[0] ?? 256)));
          assert([...pens].every((p) => p === 3 || p === 256), `ENGRAVE objects with other pens: ${JSON.stringify([...pens])}`);
          assert(eng.length === 1 + lines, `DXF ENGRAVE objects ${eng.length}, expected ${1 + lines}`);
          const cut = entities.filter((e) => e.codes['8']?.[0] === 'CUT');
          assert(cut.length === 2, `DXF CUT objects ${cut.length}`);
          // The frame is the one closed polyline on ENGRAVE (flag 1); the rest are the letters.
          const letters = eng.filter((e) => !(Number(e.codes['70']?.[0] ?? 0) & 1));
          const ys = letters.flatMap((e) => (e.codes['20'] ?? []).map(Number));
          const heightMm = (Math.max(...ys) - Math.min(...ys)) * k;
          assert(Math.abs(heightMm - shownH) <= Math.max(0.05 * shownH, 0.2), `Letters in the DXF are ${heightMm.toFixed(2)} mm high, the studio showed ${shownH}`);
          const notice = (await page.locator('.sw-update-banner__text').allInnerTexts()).join(' ');
          assert(/prepared for laser/.test(notice) && /save the laser file in Laser Studio/.test(notice), `No laser-file line after Export DXF: "${notice}"`);
          assert((await page.locator('[role="dialog"]').count()) === 0 || !(await page.locator('[role="dialog"]').first().isVisible()), 'Export DXF opened a dialog');
          return `ENGRAVE pen 3 · ${eng.length} objects · letters ${heightMm.toFixed(2)} mm (shown ${shownH}) · CUT ${cut.length} · "${notice.trim()}"`;
        });
      }

      for (const units of ['mm', 'in']) {
        await recordStep(`Four signs (${units})`, 'Output > Engrave Name > One text per part', 'Paste, reorder, DXF and one Undo', async () => {
          const k = units === 'mm' ? 1 : 25.4;
          await page.setViewportSize({ width: 1280, height: 800 });
          const names = ['RUM 101', 'RUM 102', 'RUM 103', 'TEKNIKRUM'];
          const signs = buildDxf({
            units: k === 1 ? 4 : 1,
            layers: [{ name: 'CUT', color: 1 }, { name: 'ENGRAVE', color: 3 }],
            entities: [[150, 0], [0, 80], [0, 0], [150, 80]].map(([x, y]) => ({
              t: 'LWPOLYLINE', layer: 'CUT', closed: true,
              pts: [[x, y], [x + 120, y], [x + 120, y + 50], [x, y + 50]].map(([a,b]) => [a/k, b/k]),
            })),
          });
          await ctx.startBlankViaRibbon(page);
          await openDxf(`Signs-${units}.dxf`, signs, 4);
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^Engrave Name$/i);
          const id = name => page.getByTestId(name);
          await id('eng-output').selectOption('text');
          assert((await id('eng-template-example').innerText()).includes('Example'), 'Missing localized example');
          await id('eng-sign-list').click();
          const fields = id('eng-sign-text');
          const apply = id('bfs-apply-drawing');
          const checkBlocked = async () => {
            await page.locator('.bfs-status-pill-warning').waitFor();
            assert(/0 OK/.test(await id('bfs-summary').innerText()), 'Blocked list counted as OK');
            const overflow = await id('bfs-list').evaluate(el => el.scrollWidth - el.clientWidth);
            assert(overflow <= 1, `Part list overflow at 1280px: ${overflow}px`);
          };
          await checkBlocked();
          const paste = async lines => {
            await fields.first().evaluate((el, text) => {
              const clipboardData = new DataTransfer();
              clipboardData.setData('text/plain', text);
              el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
            }, lines.join('\r\n') + '\r\n');
            await waitRaf(page);
            await waitIdle();
          };
          for (const rows of [names.slice(1), [...names, 'EXTRA']]) {
            await paste(rows);
            await checkBlocked();
            assert(await apply.isDisabled() && await fields.first().inputValue() === '', 'Wrong line count must not apply or partially fill');
            assert((await page.locator('.eng-signs [role=status]').innerText()).includes(String(rows.length)), 'Missing count warning');
          }
          await paste(names);
          await id('eng-saved-as').waitFor();
          const height = id('eng-sign-height');
          const max = Number(await height.inputValue());
          assert(max > 5, 'Automatic height should use available space');
          await id('eng-preview-after').getByTestId('eng-part-3').locator('polygon').click();
          assert(await fields.nth(2).evaluate(e => document.activeElement === e), 'Clicking part 3 did not focus line 3');
          await page.locator('.eng-sign-row').first().locator('button').last().click();
          await height.fill(String(max + 1));
          await height.press('Enter');
          await page.locator('.eng-signs [role=status]').filter({ hasText: '4' }).waitFor();
          await checkBlocked();
          assert(await apply.isDisabled(), 'The long name does not fit at this height');
          await height.fill('9');
          await height.press('Enter');
          await id('eng-saved-as').waitFor();
          await apply.click();
          await studio.waitFor({ state: 'detached' });
          await clickRibbonTab(page, 'Output');
          const [download] = await Promise.all([page.waitForEvent('download'),
            page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="DXFOUT"]').first().click()]);
          const { entities } = dxfSections(await fs.readFile(await download.path(), 'utf8'));
          const labels = entities.filter(e => e.type === 'TEXT');
          assert(labels.length === 4 && entities.length === 8, 'Four labels and four original outlines expected');
          for (const [i, name] of names.entries()) {
            const c = labels.find(e => e.codes[1][0] === name)?.codes;
            assert(c && Math.abs(Number(c[40][0])*k - 9) < 0.001, 'Incorrect height or missing name');
            assert(c[8][0] === 'ENGRAVE' && Number(c[62][0]) === 3, 'Incorrect layer or pen');
            assert((Number(c[10][0])*k > 140) === [0,3].includes(i) && (Number(c[20][0])*k > 70) === (i < 2), 'Wrong order');
          }
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === 4, 'Undo must remove all four labels');
          await clickRibbonTab(page, 'Output');
          await clickRibbonTool(page, /^Engrave Name$/i);
          await id('eng-sign-list').click();
          assert(await height.inputValue() === '9', 'Common height forgotten');
          await page.keyboard.press('Escape');
          await studio.waitFor({ state: 'detached' });
          return `4 names, 9 mm, ENGRAVE 3, common maximum ${max} mm, Undo OK`;
        });
      }

      await recordStep('Ordinary drawing: no laser line', 'Output > Export DXF', 'DXFOUT (Ribbon)', async () => {
        await ctx.startBlankViaRibbon(page);
        await openDxf('Plain.dxf', makeEngraveFramePlateDxf('mm'), 3);
        await clickRibbonTab(page, 'Output');
        // Close a notice left from the laser-ready export first (its last button dismisses it).
        const shown = page.locator('[data-testid="file-notice"]');
        if (await shown.count()) await shown.locator('button').last().click();
        await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="DXFOUT"]').first().click(),
        ]);
        await waitRaf(page);
        const notice = (await page.locator('.sw-update-banner__text').allInnerTexts()).join(' ');
        assert(!/prepared for laser/.test(notice), `An ordinary drawing got the laser line: "${notice}"`);
        return 'no laser line for an ordinary drawing';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Uncaught errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
