// Suite 08 · 8.G[ailaser_unknown_layers] — ailaser-ukendt-lag-01: Laser Studio (AILASER) never cuts or engraves a
// layer wrongly under a green status because its name is unknown or in another language. Mouse-first on two synthetic
// plates (test-lab/fixtures/laser-layer-language-dxf.mjs, no customer data):
// P1 Polish plate, opened from Output › Parts, Laser & Nesting: five holes on the green OTWORY layer are cut, not
// engraved; the unknown layer KONTROLA_QC has the yellow warning and Cut / Engrave / Leave out, the badge is only green
// after the choice, and the saved DXF and SVG hold five holes on CUT before the outline and nothing from KONTROLA_QC.
// P2 Spanish plate from Tools: AGUJEROS (blue) is cut, CONTROL_QC is engraved by choice, Apply to Drawing puts the same
// layers on the drawing, one Ctrl+Z. The After view keeps unchanged paths in their cut / score / engrave colours with
// Show changes on.
import fs from 'node:fs';
import { makePolishPlateDxf, makeSpanishPlateDxf, PLATE_HOLES } from '../../fixtures/laser-layer-language-dxf.mjs';
import { makePlotPlateDxf } from '../../fixtures/synthetic-laser-dxf.mjs';

/** Entities of a DXF text (R12 or R2000) in file order: type, layer and the first point (group 10/20). */
function dxfEntities(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const out = [];
  let inEntities = false;
  let cur = null;
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i];
    if (code === '2' && value === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION') { inEntities = true; continue; }
    if (!inEntities) continue;
    if (code === '0') {
      if (value === 'ENDSEC') break;
      if (value === 'VERTEX' || value === 'SEQEND') continue;
      cur = { type: value, layer: '', x: null, y: null, r: null };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (code === '8' && !cur.layer) cur.layer = value;
    if (code === '10' && cur.x === null) cur.x = Number(value);
    if (code === '20' && cur.y === null) cur.y = Number(value);
    if (code === '40' && cur.r === null) cur.r = Number(value);
  }
  return out;
}

const isPlateHole = (e) =>
  e.type === 'CIRCLE' && Math.abs(e.r - 4) < 0.01 && PLATE_HOLES.some(([x, y]) => Math.hypot(e.x - x, e.y - y) < 0.01);

/** Number of `<path` elements in each `<g id="…">` group of a saved SVG. */
function svgGroups(svg) {
  const out = {};
  for (const m of svg.matchAll(/<g id="(\w+)"[^>]*>([\s\S]*?)<\/g>/g)) out[m[1]] = (m[2].match(/<path /g) ?? []).length;
  return out;
}

export default {
  id: 'ailaser_unknown_layers',
  title: 'Laser Studio: a hole word wins over the layer colour in 13 languages, unknown layer names ask first (DXF/SVG/Apply)',
  commands: ['AILASER'],
  async run(ctx) {
    const { context, page, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: true });
    const assert = ctx.assert;
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const badge = page.getByTestId('ailaser-ready-badge');
    const badgeState = async () => ((await badge.getAttribute('class')) || '').includes('ready') ? 'ready' : 'warn';
    const unknownRows = page.getByTestId('laser-plan-unknown');
    const dropFile = async (name, text) => {
      await page.locator('[data-testid="bfs-file-input"]').setInputFiles({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
      await badge.waitFor({ state: 'visible', timeout: 10000 });
      await ctx.waitRaf(page);
    };
    /** Saves the one file in the list as `format` (report off, so the file itself downloads) and returns its text. */
    const save = async (format) => {
      // A compact window starts collapsed. Subsequent saves keep the panel open.
      const toggle = studio.getByTestId('bfs-toggle-settings');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await page.getByTestId('ailaser-format').selectOption(format);
      const report = page.getByTestId('bfs-include-report');
      if (await report.isChecked()) await report.uncheck();
      await ctx.waitRaf(page);
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByTestId('bfs-save').click()]);
      const p = await dl.path();
      assert(p, `${format}: download missing`);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(p, 'utf8') };
    };
    const closeStudio = async () => {
      await page.keyboard.press('Escape');
      await studio.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
      if (await studio.isVisible()) {
        await page.keyboard.press('Escape');
        await studio.waitFor({ state: 'hidden', timeout: 4000 });
      }
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await ctx.recordStep(
        'P1 · Polish plate from Output: OTWORY (green) is cut, KONTROLA_QC asks first, saved DXF and SVG',
        'Output > Parts, Laser & Nesting > Laser Studio > drop plyta.dxf > yellow warning > Leave out > green > Save DXF R2000 + SVG',
        'AILASER',
        async () => {
          await ctx.clickRibbonTab(page, 'Output');
          const outBtn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]');
          assert((await outBtn.count()) === 1, 'Output has one Laser Studio button');
          const where = await outBtn.first().evaluate((b) => ({
            label: (b.textContent || '').trim(),
            group: b.closest('.ribbon-group')?.querySelector('.ribbon-group-title')?.textContent?.trim() ?? '',
            col: [...(b.closest('.ribbon-col')?.querySelectorAll('.cad-tool-btn') ?? [])].map((x) => x.getAttribute('data-ribbon-cmd')),
          }));
          assert(where.label === 'Laser Studio', `Output button label: "${where.label}"`);
          // »Parts, Laser & Nesting« in Core, »CNC, Laser & Nesting« with the Preview CNC tools on.
          assert(/^(Parts|CNC), Laser & Nesting$/.test(where.group), `Output button group: "${where.group}"`);
          assert(where.col.join(',') === 'UNFOLD,AILASER', `Laser Studio belongs below Unfold: ${where.col}`);
          await outBtn.first().click();
          await studio.waitFor({ state: 'visible', timeout: 5000 });
          const title = (await studio.locator('.bfs-header h3').innerText()).trim();
          assert(title === 'Laser Studio', `Studio title "${title}"`);
          assert(/\.dxf\b/i.test(await studio.getByTestId('ailaser-start').innerText()), 'The empty studio says it takes DXF files');

          await dropFile('plyta.dxf', makePolishPlateDxf());
          // Before a choice: the yellow warning, never green.
          assert((await unknownRows.count()) === 1 && (await unknownRows.first().getAttribute('data-layer')) === 'KONTROLA_QC',
            `One warning for KONTROLA_QC: ${await unknownRows.allInnerTexts()}`);
          const warnText = await unknownRows.first().innerText();
          assert(/KONTROLA_QC: unknown layer name/.test(warnText), `Warning text: "${warnText}"`);
          assert((await badgeState()) === 'warn', `Badge before the choice: "${await badge.innerText()}"`);
          const fileStatus = await page.locator('[data-testid="bfs-row"]').first().innerText();
          assert(!/✓/.test(fileStatus), `The file list must not say ✓ before the choice: "${fileStatus}"`);
          for (const r of ['cut', 'engrave', 'remove']) {
            assert(await unknownRows.first().getByTestId(`laser-plan-role-${r}`).isVisible(), `Choice ${r} visible`);
            assert((await unknownRows.first().getByTestId(`laser-plan-role-${r}`).getAttribute('aria-pressed')) !== 'true', `${r} is not shown as chosen before the choice`);
          }
          // User Test R1: nothing is saved or applied before the choice — the file is marked ⛔ in the Save column with the
          // reason, and the Apply button says what to choose.
          const blocked = page.locator('[data-testid="bfs-row"]').first().getByTestId('bfs-blocked');
          assert(await blocked.isVisible(), 'The file is kept out of Save until KONTROLA_QC has a choice');
          assert(/choose Cut, Engrave or Leave out for KONTROLA_QC/.test((await blocked.getAttribute('title')) || ''), `⛔ reason: "${await blocked.getAttribute('title')}"`);
          const applyBtn = page.getByTestId('ailaser-heal-apply');
          assert(await applyBtn.isDisabled(), 'Apply plan to drawing waits for the choice');
          assert(/choose Cut, Engrave or Leave out for KONTROLA_QC/.test((await applyBtn.getAttribute('title')) || ''), `Apply says why: "${await applyBtn.getAttribute('title')}"`);
          // The After view keeps unchanged paths in their role colours with Show changes on (no grey).
          const showChanges = page.getByTestId('ailaser-show-changes');
          if ((await showChanges.getAttribute('aria-pressed')) !== 'true') await showChanges.click();
          await ctx.waitRaf(page);
          const strokes = await page.locator('[data-testid="bfs-after"] svg .ailaser-dim path').evaluateAll((ps) =>
            [...new Set(ps.map((p) => getComputedStyle(p).stroke))]);
          assert(strokes.length > 0 && strokes.every((s) => ['rgb(239, 68, 68)', 'rgb(56, 189, 248)', 'rgb(74, 222, 128)'].includes(s)),
            `After view with Show changes keeps role colours: ${strokes.join(', ')}`);

          await unknownRows.first().getByTestId('laser-plan-role-remove').click();
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="laser-plan-unknown"]').length === 0, null, { timeout: 8000 });
          assert((await page.getByTestId('bfs-blocked').count()) === 0, 'After the choice the file can be saved');
          await page.waitForFunction(() => document.querySelector('[data-testid="ailaser-ready-badge"]')?.classList.contains('ready'), null, { timeout: 8000 });

          const dxf = await save('dxf-r2000');
          assert(dxf.name.endsWith('.dxf'), `Direct DXF download, got ${dxf.name}`);
          const ents = dxfEntities(dxf.text);
          const cut = ents.filter((e) => e.layer === 'CUT');
          const holes = cut.filter(isPlateHole);
          assert(holes.length === 5, `Saved DXF: 5 holes on CUT, got ${holes.length} (${JSON.stringify(cut).slice(0, 300)})`);
          assert(cut.length === 6, `Saved DXF: 5 holes + the outline on CUT, got ${cut.length}`);
          const lastHole = Math.max(...holes.map((h) => cut.indexOf(h)));
          const outline = cut.findIndex((e) => !isPlateHole(e));
          assert(lastHole < outline, `Holes are cut before the outline: holes up to #${lastHole}, outline #${outline}`);
          assert(!ents.some((e) => e.layer === 'ENGRAVE'), 'Nothing engraved');
          assert(!ents.some((e) => /KONTROLA/.test(e.layer)), 'KONTROLA_QC left out');

          const svg = await save('svg');
          const g = svgGroups(svg.text);
          assert(g.CUT === 6 && !g.ENGRAVE, `Saved SVG groups: ${JSON.stringify(g)}`);
          await closeStudio();
          return `Output › Parts, Laser & Nesting › Laser Studio; KONTROLA_QC warned + ⚠ until Leave out; DXF CUT ${cut.length} (5 holes first), SVG ${JSON.stringify(g)}; After view role colours ${strokes.length}`;
        },
      );

      await ctx.recordStep(
        'P2 · Spanish plate from Tools: AGUJEROS (blue) is cut, CONTROL_QC engraved by choice, Apply = saved file, one Ctrl+Z',
        'Tools > Laser Studio > drop placa.dxf > Engrave > Save DXF > Apply to drawing > Ctrl+Z',
        'AILASER / UNDO',
        async () => {
          await ctx.clickRibbonTab(page, 'Tools');
          await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="AILASER"]').first().click();
          await studio.waitFor({ state: 'visible', timeout: 5000 });
          // The studio may still hold P1's file; start from the Spanish plate alone.
          const rows = page.locator('[data-testid="bfs-row"]');
          for (let i = (await rows.count()) - 1; i >= 0; i--) {
            const rm = rows.nth(i).locator('button.bfs-remove');
            if (await rm.count()) await rm.click();
          }
          await dropFile('placa.dxf', makeSpanishPlateDxf());
          if ((await rows.count()) > 1) {
            await rows.filter({ hasText: 'placa' }).first().click();
            await ctx.waitRaf(page);
          }
          assert((await unknownRows.count()) === 1 && (await unknownRows.first().getAttribute('data-layer')) === 'CONTROL_QC',
            `One warning for CONTROL_QC: ${await unknownRows.allInnerTexts()}`);
          assert((await badgeState()) === 'warn', 'Badge before the choice is not green');
          await unknownRows.first().getByTestId('laser-plan-role-engrave').click();
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="laser-plan-unknown"]').length === 0, null, { timeout: 8000 });
          await page.waitForFunction(() => document.querySelector('[data-testid="ailaser-ready-badge"]')?.classList.contains('ready'), null, { timeout: 8000 });
          const include = page.locator('[data-testid="bfs-include"]');
          if ((await include.count()) > 1) {
            for (let i = 0; i < (await include.count()); i++) {
              const rowText = await rows.nth(i).innerText();
              if (!/placa/.test(rowText) && (await include.nth(i).isChecked())) await include.nth(i).uncheck();
            }
          }
          const dxf = await save('dxf-r2000');
          const ents = dxfEntities(dxf.text);
          const saved = { CUT: ents.filter((e) => e.layer === 'CUT').length, ENGRAVE: ents.filter((e) => e.layer === 'ENGRAVE').length, SCORE: ents.filter((e) => e.layer === 'SCORE').length };
          assert(ents.filter((e) => e.layer === 'CUT' && isPlateHole(e)).length === 5, `Saved DXF: 5 AGUJEROS holes on CUT (${JSON.stringify(saved)})`);
          assert(!ents.some((e) => e.layer === 'SCORE' && isPlateHole(e)), 'No hole is scored');
          assert(saved.ENGRAVE === 1, `CONTROL_QC is engraved: ${JSON.stringify(saved)}`);

          const undo0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
          const n0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
          const footer = page.getByTestId('bfs-apply-drawing');
          await ((await footer.count()) > 0 ? footer : page.getByTestId('ailaser-heal-apply')).click();
          await page.waitForFunction((u) => window.__DESK2D_TEST__.getStateSummary().undoDepth === u + 1, undo0, { timeout: 8000 });
          if (await studio.isVisible()) await closeStudio();
          await ctx.waitRaf(page);
          const doc = await ctx.getActiveDoc(page);
          const added = doc.entities.slice(n0);
          const onDrawing = { CUT: added.filter((e) => e.layer === 'CUT').length, ENGRAVE: added.filter((e) => e.layer === 'ENGRAVE').length, SCORE: added.filter((e) => e.layer === 'SCORE').length };
          assert(JSON.stringify(onDrawing) === JSON.stringify(saved), `Apply to drawing ${JSON.stringify(onDrawing)} = saved file ${JSON.stringify(saved)}`);
          await page.keyboard.press('Control+z');
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n0, { timeout: 5000 });
          return `AGUJEROS cut (5 holes), CONTROL_QC engraved by choice; saved ${JSON.stringify(saved)} = Apply ${JSON.stringify(onDrawing)}; one Ctrl+Z`;
        },
      );

      await ctx.recordStep(
        'P3 · Plot off excludes the diagonal unless its role is selected explicitly',
        'Output > Laser Studio > plate.dxf > Auto > SCORE > Ignore > Auto',
        'AILASER',
        async () => {
          await ctx.clickRibbonTab(page, 'Output');
          await page.locator('.cad-ribbon-strip [data-ribbon-cmd="AILASER"]').first().click();
          await studio.waitFor({ state: 'visible' });
          const remove = studio.locator('button.bfs-remove[title^="Remove from list"]');
          for (let i = (await remove.count()) - 1; i >= 0; i--) await remove.nth(i).click();
          await dropFile('plate.dxf', makePlotPlateDxf());
          const role = page.getByTestId('ailaser-layer-role-SCORE');
          const after = page.getByTestId('bfs-after');
          assert(await studio.getByText('Plot off', { exact: true }).isVisible(), 'The excluded layer explains why');
          assert(await role.inputValue() === 'auto', 'No override by default');
          const showExcluded = page.getByTestId('ailaser-leftout-show-ignored');
          await showExcluded.click();
          const status = await page.getByTestId('ailaser-chg-status').textContent();
          assert(status.includes('1 / 1') && status.includes('Excluded'), `Excluded object announcement: ${status}`);
          await showExcluded.click();
          for (const choice of [null, 'score', 'ignore', 'auto']) {
            if (choice) await role.selectOption(choice);
            const include = choice === 'score';
            await after.locator('path[d="M12 12L148 88"]').waitFor({ state: include ? 'visible' : 'detached', timeout: 8000 });
            // A horizontal SVG path has a zero-height bounding box even when its stroke is painted.
            const fold = after.locator('path[data-role="score"][d="M12 70L148 70"]');
            const painted = await fold.evaluate(p => {
              const style = getComputedStyle(p);
              return p.getBoundingClientRect().width > 0 && style.visibility === 'visible' &&
                style.stroke === 'rgb(56, 189, 248)' && Number(style.strokeOpacity) > 0;
            });
            assert(painted, 'Printable fold retains its blue score stroke');
            const ents = dxfEntities((await save('dxf-r2000')).text);
            const scores = ents.filter(e => e.layer === 'SCORE');
            assert(scores.length === (include ? 2 : 1) && scores.some(e => e.x === 12 && e.y === 70), `DXF fold after ${choice}`);
            assert(scores.some(e => e.x === 12 && e.y === 12) === include, `DXF diagonal after ${choice}`);
            assert(ents.filter(e => e.layer === 'CUT').length === 1, 'Printable outline remains in DXF');
          }
          await closeStudio();
          return 'After and downloaded DXF agree for default, explicit inclusion, exclusion and reset';
        },
      );

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Uncaught errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
