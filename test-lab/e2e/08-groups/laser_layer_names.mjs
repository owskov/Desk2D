// Suite 08 · 8.G[laser_layer_names] — layer names in every app language (laser-lagnavne-01, finde-ux-20261225-1540 K3/K4).
// Synthetic plates in seven languages (no customer data). Laser Clean shows which layers are cut, engraved and left
// out, marks an unknown layer that would be cut, and changes it with one click. The saved files are opened again and
// counted per layer; Apply to Drawing gives the same split on the drawing's own layers. The PDF dialog shows a calm
// line instead of the green tick when the check finds loose ends in a drawing it does not see as cut work, and a
// wiring diagram still gets no warning.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDxf } from '../../fixtures/synthetic-laser-dxf.mjs';
import { readStoredZip } from './dxf_laser_cleanup.mjs';

const DRAWINGS = [
  { lang: 'es', cut: 'CONTORNO', hole: 'AGUJEROS', engrave: 'GRABADO', bend: 'PLEGADO', dimension: 'COTAS', text: 'TEXTO', unknown: 'LAG7' },
  { lang: 'nl', cut: 'SNIJDEN', hole: 'GATEN', engrave: 'GRAVEREN', bend: 'BUIGLIJNEN', dimension: 'MAATVOERING', text: 'TEKST' },
  { lang: 'fr', cut: 'DECOUPE', hole: 'TROUS', engrave: 'GRAVURE', bend: 'PLIAGE', dimension: 'COTATION', text: 'TEXTE' },
  { lang: 'it', cut: 'TAGLIO', hole: 'FORI', engrave: 'INCISIONE', bend: 'PIEGATURA', dimension: 'QUOTATURA', text: 'TESTO' },
  { lang: 'pt', cut: 'CORTAR', hole: 'FUROS', engrave: 'GRAVACAO', bend: 'DOBRAGEM', dimension: 'COTAGEM', text: 'TEXTO' },
  { lang: 'pl', cut: 'CIECIE', hole: 'OTWORY', engrave: 'GRAWEROWANIE', bend: 'GIECIE', dimension: 'WYMIARY', text: 'OPISY' },
  { lang: 'tr', cut: 'KESIM', hole: 'DELIKLER', engrave: 'GRAVUR', bend: 'BUKUM', dimension: 'OLCU', text: 'METIN' },
];

/** A 200 × 120 plate with two holes, an engraved mark, a bend line, a dimension line and a text; es also has LAG7. */
function plateDxf(d) {
  const names = [d.cut, d.hole, d.engrave, d.bend, d.dimension, d.text, ...(d.unknown ? [d.unknown] : [])];
  return buildDxf({
    layers: [...new Set(names)].map((name) => ({ name })),
    entities: [
      { t: 'LWPOLYLINE', layer: d.cut, closed: true, pts: [[0, 0], [200, 0], [200, 120], [0, 120]] },
      { t: 'CIRCLE', layer: d.hole, c: [30, 30], r: 6 },
      { t: 'CIRCLE', layer: d.hole, c: [170, 30], r: 6 },
      { t: 'LINE', layer: d.engrave, a: [60, 80], b: [140, 80] },
      { t: 'LINE', layer: d.engrave, a: [60, 90], b: [140, 90] },
      { t: 'TEXT', layer: d.engrave, p: [60, 70], h: 5, text: `N-${d.lang}` },
      { t: 'LINE', layer: d.bend, a: [100, 0], b: [100, 120] },
      { t: 'LINE', layer: d.dimension, a: [0, -10], b: [200, -10] },
      { t: 'TEXT', layer: d.text, p: [10, 100], h: 4, text: `P-${d.lang}` },
      ...(d.unknown ? [{ t: 'LWPOLYLINE', layer: d.unknown, closed: true, pts: [[150, 60], [180, 60], [180, 75], [150, 75]] }] : []),
    ],
  });
}

/** Entity types per layer, sorted, from a DXF text (R12 or R2000). */
function dxfByLayer(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const records = [];
  for (let i = 0; i < lines.length - 1; i += 2) {
    if (lines[i] === '0') records.push({ type: lines[i + 1], g: {} });
    else if (records.length) records[records.length - 1].g[lines[i]] ??= lines[i + 1];
  }
  const start = records.findIndex((r) => r.type === 'SECTION' && r.g['2'] === 'ENTITIES');
  const end = records.findIndex((r, i) => i > start && r.type === 'ENDSEC');
  const out = {};
  for (const r of records.slice(start + 1, end)) {
    if (['VERTEX', 'SEQEND'].includes(r.type)) continue;
    const type = r.type === 'LWPOLYLINE' || r.type === 'POLYLINE' ? 'polyline' : r.type.toLowerCase();
    (out[r.g['8']] ??= []).push(type);
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}

const byLayer = (entities) => {
  const out = {};
  for (const e of entities) (out[e.layer] ??= []).push(e.type);
  for (const k of Object.keys(out)) out[k].sort();
  return out;
};
const same = (a, b) => JSON.stringify(Object.fromEntries(Object.entries(a).sort())) === JSON.stringify(Object.fromEntries(Object.entries(b).sort()));

export default {
  id: 'laser_layer_names',
  title: 'Layer names in all app languages: Laser Clean shows cut / engraved / left out, one click changes an unknown layer, saved files reopened and counted; PDF dialog calm line',
  commands: ['LASERCLEAN', 'PLOT'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-laser-names-'));
    const width = Number(process.env.SUITE08_LASER_WIDTH || 1440);
    const height = width === 1280 ? 720 : width === 1920 ? 1080 : 900;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width, height } });
    const evidence = process.env.SUITE08_LASER_SCREENSHOTS;
    const capture = async (name) => {
      if (!evidence) return;
      fs.mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: path.join(evidence, `${width}-names-${name}.png`) });
    };
    const studio = page.locator('[data-testid="batch-file-studio"]');
    const plan = page.locator('[data-testid="laser-layer-plan"]');
    const unknownRows = page.locator('[data-testid="laser-plan-unknown"]');
    const openStudioViaRibbon = async () => {
      await ctx.clickRibbonTab(page, 'Output');
      await ctx.clickRibbonTool(page, /^Laser Clean$/);
      await studio.waitFor({ state: 'visible', timeout: 5000 });
    };
    const waitAllProcessed = async (expected) =>
      page.waitForFunction(
        (n) => {
          const rs = [...document.querySelectorAll('[data-testid="bfs-row"]')];
          return rs.length === n && rs.every((r) => !['queued', 'processing'].includes(r.getAttribute('data-status')));
        },
        expected,
        { timeout: 60000 },
      );
    const planLine = async (id) => (await page.locator(`[data-testid="laser-plan-${id}"]`).innerText()).trim();
    const closeStudio = async () => {
      await page.keyboard.press('Escape');
      if (await page.locator('[data-testid="bfs-confirm-close"]').isVisible().catch(() => false)) await page.locator('[data-testid="bfs-confirm-discard"]').click();
      await studio.waitFor({ state: 'detached', timeout: 3000 });
    };
    const openFile = async (name, text) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, text);
      const before = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeTabName);
      await page.setInputFiles('[data-testid="file-open-input"]', p);
      await page.waitForFunction((b) => window.__DESK2D_TEST__.getStateSummary().activeTabName !== b && (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) > 0, before, { timeout: 15000 });
      await waitRaf(page);
      return ctx.getActiveDoc(page);
    };
    const plotChip = () => page.locator('[data-testid="plot-precheck-chip"]');
    const openPlot = async () => {
      await ctx.clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await plotChip().waitFor({ state: 'visible', timeout: 5000 });
    };

    try {
      // 1 — Seven files in seven languages: the overview says what is cut, engraved and left out; the one unknown
      //     layer is marked before Save; one click engraves it; the saved files hold exactly that.
      await recordStep('Laser layer names', 'Ribbon > Output > Laser Clean > + Add Files (7 languages)', 'Layer overview + one-click change + Save + reopen', async () => {
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        const files = DRAWINGS.map((d) => {
          const file = path.join(tmp, `plate-${d.lang}.dxf`);
          fs.writeFileSync(file, plateDxf(d));
          return file;
        });
        await page.setInputFiles('[data-testid="bfs-file-input"]', files);
        await waitAllProcessed(DRAWINGS.length);
        await plan.waitFor({ state: 'visible', timeout: 5000 });
        const cut = await planLine('cut');
        const engrave = await planLine('engrave');
        const removed = await planLine('removed');
        for (const d of DRAWINGS) {
          assert(cut.includes(d.cut) && cut.includes(d.hole), `${d.lang}: cut line names ${d.cut} and ${d.hole}: ${cut}`);
          assert(engrave.includes(d.engrave) && !cut.includes(d.engrave), `${d.lang}: ${d.engrave} is engraved, not cut: ${engrave} / ${cut}`);
          for (const layer of [d.bend, d.dimension, d.text]) assert(removed.includes(layer) && !cut.split(/[:,]\s*/).includes(layer), `${d.lang}: ${layer} left out: ${removed}`);
        }
        assert(cut.includes('LAG7 ⚠'), `the unknown layer is marked in the cut line: ${cut}`);
        assert(await unknownRows.count() === 1 && await unknownRows.first().getAttribute('data-layer') === 'LAG7', 'one unknown layer row, for LAG7');
        const note = await unknownRows.first().innerText();
        assert(note.includes('LAG7: unknown layer name, cut for now.'), `unknown note: ${note}`);
        assert(await page.locator('[data-testid="laser-plan-merged"]').isVisible(), 'the merge onto CUT in the file is stated');
        await capture('batch-overview');
        await unknownRows.first().locator('[data-testid="laser-plan-role-engrave"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="laser-plan-unknown"]'), null, { timeout: 10000 });
        await page.waitForFunction(() => (document.querySelector('[data-testid="laser-plan-engrave"]')?.textContent ?? '').includes('LAG7'), null, { timeout: 15000 });
        await waitAllProcessed(DRAWINGS.length);
        assert((await planLine('engrave')).includes('LAG7') && !(await planLine('cut')).includes('LAG7'), `LAG7 is engraved after one click: ${await planLine('engrave')}`);
        // The engraved part numbers are engraved by default and said so; »Remove text« and back are one click each.
        const engraveText = page.locator('[data-testid="laser-plan-engrave-text"]');
        const engraveTextSays = (text) => page.waitForFunction((t) => (document.querySelector('[data-testid="laser-plan-engrave-text"]')?.textContent ?? '').includes(t), text, { timeout: 15000 });
        assert((await engraveText.innerText()).includes('7 texts on engraving layers are engraved.'), `engraved text line: ${await engraveText.innerText()}`);
        assert(await page.locator('[data-testid="laser-engrave-text-keep"]').getAttribute('aria-pressed') === 'true', 'Engrave text is the default');
        await page.locator('[data-testid="laser-engrave-text-remove"]').click();
        await engraveTextSays('7 texts on engraving layers are removed by the rule Texts & attributes.');
        await waitAllProcessed(DRAWINGS.length);
        await page.locator('[data-testid="laser-engrave-text-keep"]').click();
        await engraveTextSays('7 texts on engraving layers are engraved.');
        await waitAllProcessed(DRAWINGS.length);
        await capture('batch-engraved');
        const zipFile = path.join(tmp, 'names.zip');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.locator('[data-testid="bfs-save"]').click(),
        ]);
        await download.saveAs(zipFile);
        const dxfs = [...readStoredZip(fs.readFileSync(zipFile))].filter(([n]) => n.endsWith('.dxf'));
        assert(dxfs.length === DRAWINGS.length, `one file per language: ${dxfs.map(([n]) => n)}`);
        const saved = new Map();
        for (const d of DRAWINGS) {
          const entry = dxfs.find(([n]) => n.includes(`plate-${d.lang}`));
          assert(entry, `saved file for ${d.lang}: ${dxfs.map(([n]) => n)}`);
          const want = { CUT: ['circle', 'circle', 'polyline'], [d.engrave]: ['line', 'line', 'text'], ...(d.unknown ? { [d.unknown]: ['polyline'] } : {}) };
          const got = dxfByLayer(entry[1].toString('utf8'));
          assert(same(got, want), `${d.lang} file: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
          saved.set(d.lang, { name: entry[0], text: entry[1].toString('utf8'), want });
        }
        await closeStudio();
        // Open two finished files again in Desk2D and count what is on each layer.
        const reopened = [];
        for (const lang of ['es', 'pl']) {
          const s = saved.get(lang);
          const doc = await openFile(s.name, s.text);
          const got = byLayer(doc.entities);
          assert(same(got, s.want), `${lang} reopened: ${JSON.stringify(got)} ≠ ${JSON.stringify(s.want)}`);
          reopened.push(`${lang} ${doc.entities.length} objects`);
        }
        await capture('reopened');
        return `7 languages: cut/engraved/left out named per layer, LAG7 marked and engraved with one click, 7 part numbers engraved by default (Remove text and back in one click each); 7 saved files counted per layer; reopened ${reopened.join(', ')}`;
      });

      // 2 — The open drawing: Apply to Drawing gives the same split on the drawing's own layers; »Change a layer« is
      //     one click too, and one Undo restores everything.
      await recordStep('Laser layer names', 'Laser Clean > Change a layer > Apply to Drawing', 'Apply = Save split, one Undo', async () => {
        const es = DRAWINGS[0];
        const doc0 = await openFile('plate-es-open.dxf', plateDxf(es));
        const n0 = doc0.entities.length;
        await openStudioViaRibbon();
        await waitAllProcessed(1);
        await plan.waitFor({ state: 'visible', timeout: 5000 });
        assert(await unknownRows.count() === 1, 'LAG7 is marked again in a new session');
        // Confirm LAG7 as cut: the mark goes, it stays cut.
        await unknownRows.first().locator('[data-testid="laser-plan-role-cut"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="laser-plan-unknown"]'), null, { timeout: 10000 });
        await waitAllProcessed(1);
        // Leave out the engraving with one click under »Change a layer«.
        await page.locator('[data-testid="laser-plan-change"] summary').click();
        const row = page.locator(`[data-testid="laser-plan-row"][data-layer="${es.engrave}"]`);
        await row.locator('[data-testid="laser-plan-role-remove"]').click();
        await page.waitForFunction((n) => document.querySelector(`[data-testid="laser-plan-row"][data-layer="${n}"] [data-testid="laser-plan-role-remove"]`)?.getAttribute('aria-pressed') === 'true', es.engrave, { timeout: 10000 });
        // The button is pressed at once; the overview follows when the file has been cleaned again.
        await page.waitForFunction((n) => (document.querySelector('[data-testid="laser-plan-removed"]')?.textContent ?? '').includes(n), es.engrave, { timeout: 15000 });
        await waitAllProcessed(1);
        assert((await planLine('removed')).includes(es.engrave) && await page.locator('[data-testid="laser-plan-engrave"]').count() === 0, `${es.engrave} left out: ${await planLine('removed')}`);
        await capture('open-changed');
        await page.locator('[data-testid="bfs-apply-drawing"]').click();
        await studio.waitFor({ state: 'detached', timeout: 4000 });
        await waitRaf(page);
        const got = byLayer((await ctx.getActiveDoc(page)).entities);
        const want = { [es.cut]: ['polyline'], [es.hole]: ['circle', 'circle'], LAG7: ['polyline'] };
        assert(same(got, want), `Apply: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n0, { timeout: 4000 });
        return `LAG7 confirmed as cut, ${es.engrave} left out with one click; Apply left ${JSON.stringify(want)}; one Undo restored ${n0}`;
      });

      // 3 — PDF dialog (K4): loose ends in a plate on a layer that does not say cut → a calm line, no green tick; the
      //     same plate on a Dutch cut layer asks; a wiring diagram gets neither (081d30463).
      await recordStep('Laser layer names', 'Ribbon > Output > Plot PDF', 'Calm line instead of the green tick; cut layer in another language asks; wiring stays quiet', async () => {
        const plate = (layer) => buildDxf({
          layers: [{ name: layer }],
          entities: [
            { t: 'LINE', layer, a: [0, 0], b: [200, 0] },
            { t: 'LINE', layer, a: [200, 0], b: [200, 100] },
            { t: 'LINE', layer, a: [200, 100], b: [0, 100] },
            { t: 'LINE', layer, a: [0, 100], b: [0, 3] },
          ],
        });
        await openFile('plaat.dxf', plate('PLAAT'));
        await openPlot();
        const quiet = await plotChip().innerText();
        assert((await plotChip().getAttribute('class')).includes('is-neutral'), `neutral chip: ${await plotChip().getAttribute('class')}`);
        assert(quiet.includes('Loose line ends or double paths found. This only matters if the drawing is to be cut.') && !quiet.includes('✓'), `calm line: ${quiet}`);
        await capture('pdf-calm');
        await page.locator('[data-testid="plot-precheck-quiet-open"]').click();
        await page.getByTestId('preflight-back-to-plot').waitFor({ state: 'visible', timeout: 4000 });
        assert(await page.getByTestId('preflight-openEnds').isVisible(), 'the check opens on the loose ends');
        await page.getByTestId('preflight-back-to-plot').click();
        await plotChip().waitFor({ state: 'visible', timeout: 4000 });
        await page.keyboard.press('Escape');

        await openFile('snijden.dxf', plate('SNIJDEN'));
        await openPlot();
        assert((await plotChip().getAttribute('class')).includes('has-issues'), 'a Dutch cut layer is cut work: the dialog asks');
        assert(await page.getByTestId('plot-precheck-item-openEnds').isVisible(), 'loose ends named as an item');
        await page.keyboard.press('Escape');

        await openFile('wiring.dxf', buildDxf({
          layers: [{ name: 'WIRES' }],
          entities: [
            { t: 'LINE', layer: 'WIRES', a: [0, 0], b: [120, 0] },
            { t: 'LINE', layer: 'WIRES', a: [0, 20], b: [120, 20] },
            { t: 'LINE', layer: 'WIRES', a: [60, 0], b: [60, 40] },
          ],
        }));
        await openPlot();
        const wiring = await plotChip().innerText();
        assert((await plotChip().getAttribute('class')).includes('is-clean') && wiring.includes('✓'), `wiring keeps the clean chip: ${wiring}`);
        assert(await page.locator('[data-testid="plot-precheck-quiet-open"]').count() === 0, 'no extra line for wiring');
        await page.keyboard.press('Escape');
        return 'PLAAT plate: calm neutral line + Pre-Export Check → opens on loose ends; SNIJDEN asks; wiring: green tick, no line';
      });

      assert(guards.telemetry.pageErrors.length === 0, `page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      assert(guards.telemetry.consoleErrors.length === 0, `console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
