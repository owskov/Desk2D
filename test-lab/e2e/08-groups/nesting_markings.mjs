// Suite 08 · 8.G[nesting_markings] — 2D Nesting never cuts engraving, bend lines or markings and never drops them in
// silence (nesting-bukkelinjer-02). Mouse-first on the synthetic drawing from test-lab/fixtures/nest-marking-dxf.mjs
// (no customer files), opened through File › Open:
//   1. The sign with a closed engraving frame on SKYLT: the window asks about the layer by name, nothing on it is cut
//      meanwhile, and Export / Apply wait for the answer.
//   2. "Keep as marking": the window names what follows the parts (BEND, ENGRAVE, SKYLT) and what the cutting files
//      leave out, per layer (NOTES, CENTER, DIM, 0) before export.
//   3. Export Sheet DXF, read with an independent group-code reader (not the Desk2D parser): 16 cut objects on NESTED,
//      the marking on its own layers with the layer colour and linetype, and no text on a cutting layer.
//   4. "Marking text: as lines": the same file has no text, only strokes, still off the cutting layer.
//   5. The answer is kept for the drawing: closing and reopening the window does not ask again.
//   6. Apply to Drawing: the marking lands on its own layers next to the parts on NESTED.

import { readFile } from 'node:fs/promises';
import { nestMarkingDrawing } from '../../fixtures/nest-marking-dxf.mjs';

/** DXF read by group codes only: layers (name, colour, linetype) and entities (type, layer). */
function readDxfIndependently(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].replace(/\s+$/, '')]);
  const layers = new Map();
  const entities = [];
  let section = null;
  let cur = null;
  let inLayerTable = false;
  const flush = () => {
    if (!cur) return;
    if (cur.kind === 'layer' && cur.name) layers.set(cur.name, { color: cur.color, linetype: cur.linetype });
    if (cur.kind === 'entity') entities.push({ type: cur.type, layer: cur.layer ?? '0' });
    cur = null;
  };
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'SECTION') {
        section = pairs[i + 1]?.[0] === '2' ? pairs[i + 1][1].trim() : null;
        continue;
      }
      if (v === 'ENDSEC') {
        section = null;
        continue;
      }
      if (section === 'TABLES') {
        if (v === 'TABLE') inLayerTable = pairs[i + 1]?.[1].trim() === 'LAYER';
        else if (v === 'ENDTAB') inLayerTable = false;
        else if (v === 'LAYER' && inLayerTable) cur = { kind: 'layer' };
      } else if (section === 'ENTITIES') {
        cur = { kind: 'entity', type: v.trim() };
      }
      continue;
    }
    if (!cur) continue;
    if (cur.kind === 'layer') {
      if (c === '2') cur.name = v.trim();
      else if (c === '62') cur.color = Math.abs(Number(v));
      else if (c === '6') cur.linetype = v.trim();
    } else if (c === '8') cur.layer = v.trim();
  }
  flush();
  return { layers, entities };
}

const countBy = (entities, pred) => entities.filter(pred).length;
const isText = (e) => e.type === 'TEXT' || e.type === 'MTEXT';
const perLayer = (entities) => {
  const m = {};
  for (const e of entities) m[e.layer] = (m[e.layer] ?? 0) + 1;
  return m;
};

export default {
  id: 'nesting_markings',
  title: '2D Nesting keeps engraving, bend lines and markings apart from cutting: layer question, left-out list, sheet DXF read independently, text as lines, Apply',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });

    const fixture = nestMarkingDrawing();
    const question = page.locator('[data-testid="nest-layer-q"][data-layer="SKYLT"]');
    const exportBtn = page.getByTestId('nest-export-dxf-btn');
    const applyBtn = page.getByTestId('nest-apply-btn');
    const openNesting = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
      await waitRaf(page);
    };
    const closeNesting = async () => {
      await page.keyboard.press('Escape');
      const discard = page.getByTestId('nest-discard-close-btn');
      await page.waitForTimeout(150);
      if (await discard.isVisible().catch(() => false)) await discard.click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 10000 });
      await waitRaf(page);
    };
    const waitEnabled = (testId) =>
      page.waitForFunction((id) => {
        const b = document.querySelector(`[data-testid="${id}"]`);
        return b && !b.disabled;
      }, testId, { timeout: 30000 });
    const exportDxf = async () => {
      await waitEnabled('nest-export-dxf-btn');
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), exportBtn.click()]);
      return { name: download.suggestedFilename(), dxf: readDxfIndependently(await readFile(await download.path(), 'utf8')) };
    };
    const holesOfSigns = () =>
      page.locator('[data-testid="nest-part-row"]').evaluateAll((rows) =>
        rows
          .map((r) => {
            const size = (r.querySelector('.nest-part-sub span')?.textContent ?? '').match(/([\d.]+)\s*×\s*([\d.]+)/);
            const holeEl = r.querySelector('.nest-tag[data-holes]');
            const holeTag = [...r.querySelectorAll('.nest-tag')].map((t) => t.textContent ?? '').find((t) => /^\d+\s*(?:h|holes?)$/i.test(t));
            const holes = holeEl ? Number(holeEl.getAttribute('data-holes')) : holeTag ? Number(holeTag.match(/^\d+/)?.[0] ?? 0) : 0;
            return { w: size ? Math.round(Number(size[1])) : 0, h: size ? Math.round(Number(size[2])) : 0, holes };
          })
          .filter((r) => r.w === 120 && r.h === 60)
          .map((r) => r.holes),
      );

    try {
      await recordStep('Engraving frame on its own layer', 'File › Open › Ribbon › Output › 2D Nesting', 'Asked by layer name, not cut meanwhile', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', { name: 'SKILT.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixture.dxf) });
        await page.locator('.doc-tab.active[title^="SKILT.dxf"]').waitFor({ timeout: 15000 });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0, null, { timeout: 15000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await openNesting();
        await question.waitFor({ state: 'visible', timeout: 15000 });
        assert((await question.getAttribute('data-choice')) === '', 'SKYLT is not answered yet');
        const text = await question.innerText();
        assert(/SKYLT/.test(text) && /: 1\b/.test(text), `the question names the layer and its 1 closed shape: ${text}`);
        assert((await page.locator('[data-testid="nest-layer-q"]').count()) === 1, 'only SKYLT is asked about');
        const holes = await holesOfSigns();
        assert(holes.length === 2 && holes.every((h) => h === 2), `both signs have 2 holes, the frame is not a third: ${JSON.stringify(holes)}`);
        await page.getByTestId('nest-layer-pending').waitFor({ state: 'visible', timeout: 15000 });
        assert(/SKYLT/.test(await page.getByTestId('nest-layer-pending').innerText()), 'the note beside Export names the layer');
        assert(await exportBtn.isDisabled(), 'Export waits for the answer');
        assert(await applyBtn.isDisabled(), 'Apply waits for the answer');
        const info = await inspectOpenModalForDeadEnd(page);
        assert(info?.open && !info.isDeadEnd, `the window is no dead end: ${JSON.stringify(info).slice(0, 300)}`);
        return `"${text.split('.')[0]}"; signs ${JSON.stringify(holes)} holes; Export and Apply wait`;
      });

      let keptText = '';
      let leftText = '';
      await recordStep('Keep as marking', 'Keep as marking (not cut)', 'Marking and left-out list per layer before export', async () => {
        await question.getByTestId('nest-layer-mark').click();
        await page.waitForFunction(
          () => document.querySelector('[data-testid="nest-layer-q"][data-layer="SKYLT"]')?.getAttribute('data-choice') === 'mark',
          null,
          { timeout: 8000 },
        );
        await waitEnabled('nest-export-dxf-btn');
        await page.getByTestId('nest-marks').waitFor({ state: 'visible', timeout: 15000 });
        keptText = await page.getByTestId('nest-marks-kept').innerText();
        leftText = await page.getByTestId('nest-marks-left').innerText();
        for (const l of ['BEND: 3', 'ENGRAVE: 3', 'SKYLT: 3']) assert(keptText.includes(l), `follows the parts: ${l} in "${keptText}"`);
        for (const l of ['texts on layer NOTES: 1', 'lines on layer CENTER: 2', 'dimensions and other notes on layer DIM: 1', 'texts on layer 0: 1', 'lines on layer 0: 1']) {
          assert(leftText.includes(l), `left out: ${l} in "${leftText}"`);
        }
        assert(!(await page.getByTestId('nest-layer-pending').isVisible().catch(() => false)), 'the pending note is gone');
        const marksDrawn = await page.getByTestId('nest-svg-mark').count();
        assert(marksDrawn === 3, `the preview draws the marking dashed on the 3 marked parts (two signs, the bend part), got ${marksDrawn}`);
        return `${keptText} | ${leftText}; ${marksDrawn} marked parts in the preview`;
      });

      await recordStep('Sheet DXF read independently', 'Export Sheet DXF', 'Cut keeps original layers (0, CUT_OUTER, CUT_INNER), marking on its own layers, no text on a cutting layer', async () => {
        const { name, dxf } = await exportDxf();
        const by = perLayer(dxf.entities);
        const cutCount = (by['0'] ?? 0) + (by.CUT_OUTER ?? 0) + (by.CUT_INNER ?? 0);
        assert(cutCount === 16, `16 cut objects across original layers (0, CUT_OUTER, CUT_INNER), got ${cutCount} (${JSON.stringify(by)})`);
        assert(by.CUT_OUTER === 1 && by.CUT_INNER === 2, `CUT_OUTER (1) and CUT_INNER (2) preserved: ${JSON.stringify(by)}`);
        assert(!by.NESTED, `cuts keep original layers by default (no NESTED flattening): ${JSON.stringify(by)}`);
        assert(countBy(dxf.entities, (e) => e.layer === 'SKYLT' && isText(e)) === 2, `2 texts on SKYLT: ${JSON.stringify(by)}`);
        assert(countBy(dxf.entities, (e) => e.layer === 'SKYLT' && !isText(e)) === 1, `the frame on SKYLT: ${JSON.stringify(by)}`);
        assert(countBy(dxf.entities, (e) => e.layer === 'BEND' && e.type === 'LINE') === 2, `2 bend lines: ${JSON.stringify(by)}`);
        assert(countBy(dxf.entities, (e) => e.layer === 'ENGRAVE') === 3, `ENGRAVE frame and texts: ${JSON.stringify(by)}`);
        assert(!dxf.entities.some((e) => isText(e) && (e.layer === 'NESTED' || e.layer === '0' || e.layer === 'CUT_OUTER' || e.layer === 'CUT_INNER')), 'no text on a cutting layer');
        for (const l of ['NOTES', 'CENTER', 'DIM']) assert(!by[l], `${l} is left out, not in the cutting file`);
        const src = { SKYLT: 3, ENGRAVE: 5, CUT_OUTER: 7, CUT_INNER: 6 };
        for (const [l, c] of Object.entries(src)) assert(dxf.layers.get(l)?.color === c, `${l} keeps colour ${c}: ${JSON.stringify(dxf.layers.get(l))}`);
        assert(dxf.layers.get('BEND')?.linetype === 'DASHED', `BEND keeps DASHED: ${JSON.stringify(dxf.layers.get('BEND'))}`);
        const msg = await page.getByTestId('nest-status').innerText();
        assert(/NOTES/.test(msg) && /CENTER/.test(msg), `the export message names what is left out per layer: "${msg}"`);
        return `${name}: ${JSON.stringify(by)}; CUT_OUTER/CUT_INNER/SKYLT colours kept, BEND DASHED`;
      });

      await recordStep('Marking text as lines', 'Marking text › as lines › Export Sheet DXF', 'No marking text in the file, strokes off the cutting layer', async () => {
        await page.getByTestId('nest-mark-text-as').selectOption('strokes');
        await page.waitForTimeout(100);
        const { dxf } = await exportDxf();
        const by = perLayer(dxf.entities);
        const texts = dxf.entities.filter(isText);
        assert(texts.length === 1 && texts[0].layer === 'NEST_LABELS', `only the sheet number remains: ${JSON.stringify(by)}`);
        const cutCount = (by['0'] ?? 0) + (by.CUT_OUTER ?? 0) + (by.CUT_INNER ?? 0);
        assert(cutCount === 16, `still 16 cut objects on original layers: ${JSON.stringify(by)}`);
        assert((by.SKYLT ?? 0) > 3 && (by.ENGRAVE ?? 0) > 3, `texts became strokes on their own layer: ${JSON.stringify(by)}`);
        return JSON.stringify(by);
      });

      await recordStep('Answer kept for the drawing', 'Esc › 2D Nesting', 'Not asked again', async () => {
        await closeNesting();
        await openNesting();
        await question.waitFor({ state: 'visible', timeout: 15000 });
        assert((await question.getAttribute('data-choice')) === 'mark', 'SKYLT is still kept as marking');
        await waitEnabled('nest-apply-btn');
        return 'reopened: SKYLT = marking, Export and Apply ready';
      });

      await recordStep('Apply to Drawing', 'Apply to Drawing', 'Marking on its own layers, cut copies keep original layers', async () => {
        await applyBtn.click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 15000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const copies = doc.entities.filter((e) => e.nestCopy?.role === 'part');
        const marks = copies.filter((e) => e.nestCopy?.mark);
        const cuts = copies.filter((e) => !e.nestCopy?.mark);
        const markLayers = [...new Set(marks.map((e) => e.layer))].sort();
        const cutLayers = [...new Set(cuts.map((e) => e.layer))].sort();
        assert(JSON.stringify(markLayers) === JSON.stringify(['BEND', 'ENGRAVE', 'SKYLT']), `marking layers: ${markLayers.join(', ')}`);
        assert(JSON.stringify(cutLayers) === JSON.stringify(['0', 'CUT_INNER', 'CUT_OUTER']), `cut layers preserved: ${cutLayers.join(', ')}`);
        assert(!marks.some((e) => e.layer === 'NESTED' || e.layer === 'CUT_OUTER' || e.layer === 'CUT_INNER'), 'no marking on cutting layer');
        return `${cuts.length} cut objects on ${cutLayers.join(', ')}, ${marks.length} marking objects on ${markLayers.join(', ')}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
