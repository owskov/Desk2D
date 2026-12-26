// Suite 08 · 8.G[cam_inch_gap] — 2D Nesting and CNC / CAM Studio fit together in inches (cam-tommer-afstand-01,
// finder K1 + UX K2). Synthetic inch drawing, opened as DXF ($INSUNITS 1): plate 8 × 4 in with a Ø0.8 in hole, disc
// Ø3.2 in with a Ø0.8 in hole. 3 + 3 on a 12 × 10 in sheet gives 2 sheets.
// FACIT (recomputed by hand): a router bit cuts a channel one bit wide beside every outline; a holding tab bridges it
// to the material between the parts, so with tabs the parts need 2 × bit between them.
//   · Nesting's own gap (laser, unchanged): 0.2 in. Standard bit now 1/8" (0.125 in) → needs 0.25 in.
//   · 1/4" bit (0.25 in) → needs 0.5 in. K1 before the fix: 1/4" bit by default, export blocked every time.
// Mouse-first: Ribbon › 2D Nesting › Apply › Ribbon › CNC / CAM — the Studio says the gap, the bit and what is needed
// as soon as it opens · 1/4" bit › Kerf › Export (French): blocked, in French, naming the sheet, 0.2 in and 0.5 in, and
// "show the 2 parts" selects them · 1/8" bit › "Nest again 0.25 in apart…" › Nesting Studio with 0.25 in, 3 + 3 and the
// same sheet › Apply replaces the earlier nest › CNC / CAM: no warning › Kerf › Export: 2 G20 programs with tabs.
// Last: an open line in the cut gives a warning after the export, and the file still comes.

import { readFile } from 'node:fs/promises';
import { selectLanguage as pickLanguage } from '../select-language.mjs';

/** The language files load on demand: give a slow first load more time than the shared helper's 3 s. */
async function selectLanguage(page, code) {
  try {
    await pickLanguage(page, code);
  } catch {
    await page.waitForFunction((lang) => document.documentElement.lang === lang, code, { timeout: 15000 });
  }
}

const SHEET = { w: 12, h: 10 };

function fixtureDxf() {
  const poly = (pts) => ['0', 'LWPOLYLINE', '8', '0', '90', pts.length, '70', '1', ...pts.flatMap(([x, y]) => ['10', x, '20', y])];
  const circle = (x, y, r) => ['0', 'CIRCLE', '8', '0', '10', x, '20', y, '30', 0, '40', r];
  const rows = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 1, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...poly([[0, 0], [8, 0], [8, 4], [0, 4]]),
    ...circle(1.6, 2, 0.4),
    ...circle(16, 2, 1.6),
    ...circle(16, 2, 0.4),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Independent G-code reader: units, plunges to full depth and lifts to the tab height on the last pass. */
function readGcode(text, cutDepth, tabHeight) {
  let z = 0, tabs = 0, plunges = 0;
  const units = { g20: /^G20\b/m.test(text), g21: /^G21\b/m.test(text) };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    const m = /Z\s*(-?\d*\.?\d+)/.exec(line);
    if (!m || !/^G[01]\b/.test(line)) continue;
    const nz = Number(m[1]);
    if (Math.abs(nz + cutDepth) < 1e-6 && z >= 0) plunges++;
    if (Math.abs(nz + cutDepth - tabHeight) < 1e-6 && Math.abs(z + cutDepth) < 1e-6) tabs++;
    z = nz;
  }
  return { units, tabs, plunges };
}

function unzipStored(buf) {
  const out = [];
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const start = p + 30 + nameLen + extraLen;
    out.push([name, buf.subarray(start, start + size)]);
    p = start + size;
  }
  return out.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
}

export default {
  id: 'cam_inch_gap',
  title: 'CNC / CAM after 2D Nesting in inches: the Studio says at once when the parts lie too close for the bit, a blocked export names the sheet, the gap and what is needed in the user language, and "Nest again" fixes it with the mouse',
  commands: ['NEST', 'GCODEOUT'],
  async run(ctx) {
    // Existing file comparisons intentionally keep drawing coordinates and release the waste.
    const reviewTravelAndWaste = async () => {
      const release = page.getByTestId('cam-release-inner');
      if (await release.count() && await release.getAttribute('aria-pressed') !== 'true') await release.click();
      const travel = page.getByTestId('cam-check-travel');
      if (await travel.count()) await travel.check();
    };
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const openCam = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^CNC \/ CAM$|^CNC\/CAM$|CNC/i);
      await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
    };
    const closeModal = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
    };
    const download = async (testId) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId(testId).click()]);
      return { name: dl.suggestedFilename(), bytes: await readFile(await dl.path()) };
    };
    const gapWarning = async () => ((await page.getByTestId('cam-nest-gap-warning').count()) ? page.getByTestId('cam-nest-gap-warning').innerText() : '');
    const runs = async () => new Set((await getActiveDoc(page)).entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.nestCopy.run));
    const waitNestReady = () =>
      page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="nest-apply-btn"]');
        return btn && !btn.disabled && (btn.textContent || '').includes('6');
      }, null, { timeout: 20000 });

    try {
      await recordStep('2D Nesting', 'Open inch DXF › Ribbon › Output › 2D Nesting › Qty 3 + 3 · 12 × 10 in › Apply', 'Nesting\'s own gap stays 0.2 in (laser)', async () => {
        await page.getByTestId('file-open-input').setInputFiles({ name: 'cam-inch-gap.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtureDxf()) });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('cam-inch-gap'), null, { timeout: 10000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.settings.units === 'in', `inch drawing, got ${doc.settings.units}`);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        const gap = await page.getByTestId('nest-gap').inputValue();
        assert(gap === '0.2', `Nesting's gap in inches is 0.2 (laser, unchanged), got ${gap}`);
        const qty = page.locator('[data-testid="nest-part-qty"]');
        assert((await qty.count()) === 2, `2 parts, got ${await qty.count()}`);
        for (let i = 0; i < 2; i++) {
          await qty.nth(i).fill('3');
          await qty.nth(i).press('Tab');
        }
        await page.getByTestId('nest-sheet-w').fill(String(SHEET.w));
        await page.getByTestId('nest-sheet-w').press('Tab');
        await page.getByTestId('nest-sheet-h').fill(String(SHEET.h));
        await page.getByTestId('nest-sheet-h').press('Tab');
        await waitNestReady();
        const tabs = await page.locator('.nest-sheet-tab').allInnerTexts();
        assert(tabs.length === 3, `2 sheets and All, got ${JSON.stringify(tabs)}`);
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        return `gap ${gap} in, sheets ${tabs.join(' | ')}`;
      });

      await recordStep('CNC / CAM Studio', 'Esc › Ribbon › Output › CNC / CAM', 'Says the gap, the bit and what is needed before any setup', async () => {
        await page.keyboard.press('Escape');
        await openCam();
        const bit = await page.getByTestId('cam-bit').inputValue();
        assert(bit === 'em-1-8in', `the standard bit in inches is 1/8", got ${bit}`);
        const w = await gapWarning();
        assert(/0\.2 in apart/.test(w) && /Ø0\.125 in/.test(w) && /at least 0\.25 in/.test(w), `warning with the numbers: "${w}"`);
        assert(/Sheet 1/.test(w), `the warning names the sheet: "${w}"`);
        assert(await page.getByTestId('cam-nest-again').isVisible(), 'one click: Nest again');
        // The step 4 bit choice is the first thing after the warning: 1/4" makes the need 0.5 in at once
        await page.getByTestId('cam-bit').selectOption('em-1-4in');
        const w2 = await gapWarning();
        assert(/Ø0\.25 in/.test(w2) && /at least 0\.5 in/.test(w2), `with 1/4": "${w2}"`);
        assert(/Nest again 0\.5 in apart/.test(await page.getByTestId('cam-nest-again').innerText()), 'the button follows the bit');
        await closeModal();
        return `"${w}" · with 1/4": "${w2}"`;
      });

      await recordStep('Blocked export, French', 'Langue FR › CNC / CAM › Exporter le G-code · puis Trait de coupe › Exporter', 'K2: in French, names the sheet, 0.2 in and 0.5 in, and shows the 2 parts', async () => {
        await selectLanguage(page, 'fr');
        await page.locator('[data-ribbon-tab="output"]').click();
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="GCODEOUT"]').first().click();
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
        assert((await page.getByTestId('cam-bit').inputValue()) === 'em-1-4in', 'the chosen 1/4" bit is kept');
        const banner = await gapWarning();
        assert(/Tôle 1/.test(banner) && /0\.2 in/.test(banner) && /0\.5 in/.test(banner), `French banner: "${banner}"`);
        // On the line (no step 3): the tab check of the export stops it
        await page.getByTestId('cam-export-gcode').click();
        await page.waitForSelector('[data-testid="cam-tab-clash"]', { timeout: 8000 });
        const msg = await page.getByTestId('cam-status').innerText();
        assert(/Sur la tôle \d/.test(msg) && /0\.2 in/.test(msg) && /0\.5 in/.test(msg) && /attaches de maintien/.test(msg), `French message with sheet and numbers: "${msg}"`);
        assert(!/profile #|toolpath #/i.test(msg), `no hidden numbers: "${msg}"`);
        // With kerf toolpaths for the bit the kerf check stops it first: the same numbers
        await page.getByTestId('cam-apply-kerf').click();
        await page.waitForFunction(() => /CAM_KERF/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
        await page.getByTestId('cam-export-gcode').click();
        await page.waitForFunction(() => /G-code|G-kode|G-Code/i.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
        const kerfMsg = await page.getByTestId('cam-status').innerText();
        assert(/Tôle 1/.test(kerfMsg) && /0\.2 in/.test(kerfMsg) && /0\.5 in/.test(kerfMsg), `kerf clash in French with the numbers: "${kerfMsg}"`);
        // Back on the line for the tab clash and its show button
        await page.getByTestId('cam-export-gcode').click();
        const show = page.getByTestId('cam-show-interference');
        assert(await show.isVisible(), 'the clashing parts can be shown');
        await closeModal();
        // The tab clash itself, with its show button (on the line again: undo the kerf toolpaths)
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await page.locator('[data-ribbon-tab="output"]').click();
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="GCODEOUT"]').first().click();
        await page.waitForSelector('[data-testid="cam-export-gcode"]', { timeout: 6000 });
        await page.getByTestId('cam-export-gcode').click();
        await page.waitForSelector('[data-testid="cam-show-tab-clash"]', { timeout: 8000 });
        const btn = page.getByTestId('cam-show-tab-clash');
        assert(/Afficher les 2 pièces/.test(await btn.innerText()), 'the show button is French');
        await btn.click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        const doc = await getActiveDoc(page);
        const chosen = doc.entities.filter((e) => sel.includes(e.id));
        assert(chosen.length === 2 && chosen.every((e) => e.nestCopy?.role === 'part'), `the 2 parts are selected: ${chosen.length}`);
        assert(doc.entities.filter((e) => e.camKerf).length === 0, 'Ctrl+Z took the kerf toolpaths away');
        await page.keyboard.press('Escape');
        await selectLanguage(page, 'en');
        return `tabs: "${msg}" · kerf: "${kerfMsg}" → ${chosen.length} parts selected`;
      });

      await recordStep('Nest again', 'CNC / CAM › bit 1/8" › Nest again 0.25 in apart… › Apply', 'Same parts, 3 + 3, same sheet; the earlier nest is replaced', async () => {
        const before = await runs();
        assert(before.size === 1, `one nest so far, got ${before.size}`);
        await openCam();
        await page.getByTestId('cam-bit').selectOption('em-1-8in');
        const btn = page.getByTestId('cam-nest-again');
        assert(/Nest again 0\.25 in apart/.test(await btn.innerText()), `button: "${await btn.innerText()}"`);
        await btn.click();
        await page.waitForSelector('[data-testid="nest-part-qty"]', { timeout: 6000 });
        const gap = await page.getByTestId('nest-gap').inputValue();
        const w = await page.getByTestId('nest-sheet-w').inputValue();
        const h = await page.getByTestId('nest-sheet-h').inputValue();
        const qty = await page.locator('[data-testid="nest-part-qty"]').evaluateAll((els) => els.map((e) => e.value));
        const note = await page.getByTestId('nest-again-note').innerText();
        assert(gap === '0.25', `gap 0.25 in, got ${gap}`);
        assert(Number(w) === SHEET.w && Number(h) === SHEET.h, `same sheet 12 × 10, got ${w} × ${h}`);
        assert(qty.length === 2 && qty.every((q) => q === '3'), `3 + 3, got ${qty}`);
        assert(/0\.25 in/.test(note) && /6 parts/.test(note), `note: "${note}"`);
        await waitNestReady();
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
        await waitRaf(page);
        const after = await runs();
        assert(after.size === 1 && ![...after].some((r) => before.has(r)), `the earlier nest is replaced by one new nest: ${[...before]} → ${[...after]}`);
        const doc = await getActiveDoc(page);
        const kerf = doc.entities.filter((e) => e.camKerf).length;
        assert(kerf === 0, `no kerf toolpaths of the earlier nest left, ${kerf}`);
        const packed = doc.entities.filter((e) => e.nestCopy?.role === 'part' && (e.type === 'polyline' || (e.type === 'circle' && e.radius > 1))).length;
        assert(packed === 6, `6 packed parts, got ${packed}`);
        return `gap ${gap}, sheet ${w} × ${h}, qty ${qty.join(' + ')}, "${note}"`;
      });

      await recordStep('G-code', 'Esc › CNC / CAM › Kerf › Export G-code (.nc)', '2 G20 programs, 2 tabs per part, not blocked', async () => {
        await page.keyboard.press('Escape');
        await openCam();
        assert((await gapWarning()) === '', `no gap warning any more: "${await gapWarning()}"`);
        assert((await page.getByTestId('cam-bit').inputValue()) === 'em-1-8in', '1/8" bit');
        await page.getByTestId('cam-apply-kerf').click();
        await page.waitForFunction(() => /CAM_KERF/.test(document.querySelector('[data-testid="cam-status"]')?.textContent || ''), null, { timeout: 8000 });
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const out = await download('cam-export-gcode');
        assert(/_sheets\.zip$/.test(out.name), `one program per sheet in a ZIP: ${out.name}`);
        const files = unzipStored(out.bytes);
        assert(files.length === 2, `2 programs, got ${files.length}`);
        const facts = [];
        let tabs = 0;
        for (const [name, data] of files) {
          const g = readGcode(data.toString('utf8'), 0.25, 0.06);
          assert(g.units.g20 && !g.units.g21, `${name}: G20 inch`);
          tabs += g.tabs;
          facts.push(`${name}: G20, ${g.tabs} tabs`);
        }
        // 6 parts × 2 tabs (holes get none)
        assert(tabs === 12, `12 tabs over both sheets, got ${tabs}`);
        const msg = await page.getByTestId('cam-status').innerText();
        assert(!/blocked/i.test(msg), `not blocked: "${msg}"`);
        await closeModal();
        return `${facts.join(' · ')} — "${msg.slice(0, 160)}…"`;
      });

      await recordStep('Open path warning', 'Draw a line › click it › CNC / CAM › Export G-code', 'Warns about open ends, still exports', async () => {
        await ctx.submitCli(page, 'LINE');
        await ctx.submitCli(page, '-10,0');
        await ctx.submitCli(page, '-5,0');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'ZOOM');
        await ctx.submitCli(page, 'W');
        await ctx.submitCli(page, '-12,-3');
        await ctx.submitCli(page, '-3,3');
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const line = doc.entities.find((e) => e.type === 'line');
        assert(line, 'a line was drawn');
        const p = await ctx.worldToPagePoint(page, -7.5, 0);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        assert(sel.length === 1 && sel[0] === line.id, `the line is selected with the mouse: ${JSON.stringify(sel)}`);
        await openCam();
        await reviewTravelAndWaste();
        await page.getByTestId('cam-confirm-tool-depth').check();
        const out = await download('cam-export-gcode');
        assert(/\.nc$/.test(out.name), `the file still comes: ${out.name}`);
        const msg = await page.getByTestId('cam-status').innerText();
        assert(/2 open ends in the cut/.test(msg), `open-end warning: "${msg}"`);
        await closeModal();
        return `${out.name}: "${msg}"`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
