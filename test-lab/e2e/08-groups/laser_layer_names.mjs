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

// laser-lagnavne-02: Turkish and Chinese (and German, Polish) from DWG and SVG, each with a layer whose name says nothing.
const WORLD = [
  { lang: 'tr', cut: 'KESİM', hole: 'DELİKLER', engrave: 'GRAVÜR', bend: 'BÜKÜM', dimension: 'ÖLÇÜ', text: 'METİN', unknown: 'KATMAN7' },
  { lang: 'zh', cut: '切割', hole: '孔', engrave: '雕刻', bend: '折弯', dimension: '尺寸', text: '文字', unknown: '图层7' },
  { lang: 'de', cut: 'ZUSCHNITT', hole: 'BOHRUNGEN', engrave: 'GRAVUR', bend: 'BIEGELINIEN', dimension: 'BEMASSUNG', text: 'BESCHRIFTUNG', unknown: 'EBENE7' },
  { lang: 'pl', cut: 'CIĘCIE', hole: 'OTWORY', engrave: 'GRAWEROWANIE', bend: 'GIĘCIE', dimension: 'WYMIARY', text: 'OPISY', unknown: 'WARSTWA7' },
];

/** The name an engraving or bend layer gets in an R12 laser file (plain letters; none left → the role's layer). */
const r12Name = (name, fallback) => {
  const plain = name.replace(/[^A-Za-z0-9_$-]/g, '_').slice(0, 31);
  return /[A-Za-z0-9]/.test(plain) ? plain : fallback;
};

/** The plate as an SVG with one named group per layer, in millimetres (y down, so the plate is drawn upside down). */
function plateSvg(d) {
  const g = (name, body) => `<g inkscape:groupmode="layer" inkscape:label="${name}">${body}</g>`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="200mm" height="140mm" viewBox="0 -10 200 140">',
    g(d.cut, '<rect x="0" y="0" width="200" height="120" fill="none" stroke="#000"/>'),
    g(d.hole, '<circle cx="30" cy="90" r="6" fill="none" stroke="#000"/><circle cx="170" cy="90" r="6" fill="none" stroke="#000"/>'),
    g(d.engrave, '<line x1="60" y1="40" x2="140" y2="40" stroke="#000"/><line x1="60" y1="30" x2="140" y2="30" stroke="#000"/>'),
    g(d.bend, '<line x1="100" y1="0" x2="100" y2="120" stroke="#000"/>'),
    g(d.dimension, '<line x1="0" y1="130" x2="200" y2="130" stroke="#000"/>'),
    g(d.text, '<text x="10" y="20" font-size="4">P-1</text>'),
    g(d.unknown, '<rect x="150" y="45" width="30" height="15" fill="none" stroke="#000"/>'),
    '</svg>',
  ].join('');
}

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
      if (name.endsWith('.svg')) {
        // The SVG states its own size in mm: Import keeps it.
        await page.getByTestId('svg-import-dialog').waitFor({ state: 'visible', timeout: 8000 });
        await page.getByTestId('svg-import-ok').click();
      }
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

      // 3b — laser-lagnavne-03: the calm line stays right when the print source switches between Model and a sheet, and
      //      when the area is Selection or Window (the check looks at the whole drawing, as the issue chip does).
      await recordStep('Laser layer names', 'Plot PDF › Model / Sheet › Whole drawing / Selection / Window', 'Calm line in every source and area', async () => {
        await ctx.startBlankViaRibbon(page);
        const project = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        const seg = (id, x1, y1, x2, y2) => ({ ...base, id, layer: 'PLAAT', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
        project.document.name = 'PlaatSheet';
        project.document.settings.units = 'mm';
        project.document.activeSpace = 'model';
        project.document.layers = [...project.document.layers.filter((l) => l.name !== 'PLAAT'), { ...project.document.layers[0], name: 'PLAAT' }];
        project.document.entities = [seg('p1', 0, 0, 200, 0), seg('p2', 200, 0, 200, 100), seg('p3', 200, 100, 0, 100), seg('p4', 0, 100, 0, 3)];
        project.document.layouts = [{
          id: 'layout-1', name: 'Sheet 1', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: false,
          title: '', author: '', drawingNumber: '', revision: '',
          viewports: [{ id: 'vp-1', x: 20, y: 30, width: 380, height: 237, scale: 1, camera: { x: 100, y: 50, zoom: 1 }, frozenLayers: [], locked: false }],
        }];
        project.document.camera = { x: 100, y: 50, zoom: 3 };
        await page.getByTestId('file-open-input').setInputFiles({ name: 'PlaatSheet.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'PlaatSheet', null, { timeout: 8000 });
        await waitRaf(page);
        const calm = async (where) => {
          await plotChip().waitFor({ state: 'visible', timeout: 5000 });
          const cls = await plotChip().getAttribute('class');
          const text = await plotChip().innerText();
          assert(cls.includes('is-neutral') && text.includes('This only matters if the drawing is to be cut.') && !text.includes('✓'), `${where}: calm line expected, got "${text}" (${cls})`);
          assert(await page.locator('[data-testid="plot-precheck-quiet-open"]').isVisible(), `${where}: the Pre-Export Check button is there`);
          return where;
        };
        const seen = [];
        // Select the plate's top edge first, so Selection can be chosen.
        const edge = await ctx.worldToPagePoint(page, 100, 100);
        await page.mouse.click(edge.x, edge.y);
        await waitRaf(page);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().selectionIds ?? []).length > 0, null, { timeout: 5000 });
        await openPlot();
        assert(await page.getByTestId('plot-source-model').getAttribute('aria-checked') === 'true', 'starts on Model');
        seen.push(await calm('Model, whole drawing'));
        await page.getByTestId('plot-area-selection').click();
        seen.push(await calm('Model, Selection'));
        await page.getByTestId('plot-source-layout-1').click();
        await waitRaf(page);
        seen.push(await calm('Sheet 1'));
        await page.getByTestId('plot-source-model').click();
        await waitRaf(page);
        seen.push(await calm('back on Model'));
        await page.getByTestId('plot-area-pick-window').click();
        await waitRaf(page);
        const w1 = await ctx.worldToPagePoint(page, -10, 110);
        const w2 = await ctx.worldToPagePoint(page, 210, -10);
        await page.mouse.click(w1.x, w1.y);
        await waitRaf(page);
        await page.mouse.move(w2.x, w2.y, { steps: 4 });
        await page.mouse.click(w2.x, w2.y);
        await page.getByTestId('plot-area-window-size').waitFor({ state: 'visible', timeout: 5000 });
        seen.push(await calm('Model, Window'));
        await capture('pdf-calm-window');
        await page.keyboard.press('Escape');
        return `calm line, never the green tick: ${seen.join('; ')}`;
      });

      // 4 — laser-lagnavne-02: Turkish, Chinese, German and Polish plates saved as DWG by Desk2D, plus a Chinese DXF, in
      //     one batch; then Turkish and Chinese SVGs opened as drawings. Each unknown layer is asked about; cut,
      //     engraving, bend and left-out layers come out right in the saved laser files.
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
      };
      const nextDownload = async (from) => {
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          await confirmFinished();
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, 'a file was downloaded');
        const d = downloads[from];
        const dir = path.join(tmp, `dl-${from}`);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, d.suggestedFilename());
        await d.saveAs(file);
        await page.waitForTimeout(200);
        await confirmFinished();
        return { name: d.suggestedFilename(), file };
      };
      const savedDxfs = async () => {
        const from = downloads.length;
        await page.locator('[data-testid="bfs-save"]').click();
        const { name, file } = await nextDownload(from);
        if (name.endsWith('.zip')) return [...readStoredZip(fs.readFileSync(file))].filter(([n]) => n.endsWith('.dxf')).map(([n, b]) => [n, b.toString('utf8')]);
        return [[name, fs.readFileSync(file, 'utf8')]];
      };
      const fileFor = (dxfs, base) => {
        const hit = dxfs.find(([n]) => n.replace(/^.*\//, '').startsWith(`${base}_`) || n.replace(/^.*\//, '') === `${base}.dxf`);
        assert(hit, `saved file for ${base}: ${dxfs.map(([n]) => n)}`);
        return dxfByLayer(hit[1]);
      };
      await recordStep('Laser layer names', 'File > Open DXF > Save As DWG (tr, zh, de, pl) > Laser Clean > + Add Files (4 DWG + zh DXF)', 'Each unknown layer asked; cut, engraving and left-out right in the saved files', async () => {
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        const dwgs = [];
        for (const d of WORLD) {
          await openFile(`plate-${d.lang}.dxf`, plateDxf(d));
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill(`plate-${d.lang}`);
          await page.getByTestId('save-as-fmt-dwg').click();
          const from = downloads.length;
          await page.getByTestId('save-as-confirm-btn').click();
          const { name, file } = await nextDownload(from);
          assert(name === `plate-${d.lang}.dwg` && fs.readFileSync(file).subarray(0, 6).toString('latin1') === 'AC1015', `${d.lang}: saved ${name} as DWG R2000`);
          dwgs.push(file);
        }
        const zhDxf = path.join(tmp, 'plate-zh-src.dxf');
        fs.writeFileSync(zhDxf, plateDxf(WORLD[1]));
        await ctx.startBlankViaRibbon(page);
        await openStudioViaRibbon();
        await page.setInputFiles('[data-testid="bfs-file-input"]', [...dwgs, zhDxf]);
        await waitAllProcessed(WORLD.length + 1);
        await plan.waitFor({ state: 'visible', timeout: 5000 });
        const cut = await planLine('cut');
        const engrave = await planLine('engrave');
        const removed = await planLine('removed');
        for (const d of WORLD) {
          assert(cut.includes(d.cut) && cut.includes(d.hole), `${d.lang}: ${d.cut} and ${d.hole} are cut: ${cut}`);
          assert(engrave.includes(d.engrave) && !cut.includes(d.engrave), `${d.lang}: ${d.engrave} is engraved: ${engrave}`);
          for (const layer of [d.bend, d.dimension, d.text]) assert(removed.includes(layer), `${d.lang}: ${layer} left out: ${removed}`);
        }
        const asked = await unknownRows.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-layer')).sort());
        assert(JSON.stringify(asked) === JSON.stringify(WORLD.map((d) => d.unknown).sort()), `each unknown layer is asked about once: ${asked}`);
        await capture('dwg-overview');
        // One click engraves the Chinese unknown layer, in both Chinese files.
        await page.locator(`[data-testid="laser-plan-unknown"][data-layer="${WORLD[1].unknown}"] [data-testid="laser-plan-role-engrave"]`).click();
        await page.waitForFunction((n) => !document.querySelector(`[data-testid="laser-plan-unknown"][data-layer="${n}"]`), WORLD[1].unknown, { timeout: 10000 });
        await page.waitForFunction((n) => (document.querySelector('[data-testid="laser-plan-engrave"]')?.textContent ?? '').includes(n), WORLD[1].unknown, { timeout: 15000 });
        await waitAllProcessed(WORLD.length + 1);
        assert(await unknownRows.count() === WORLD.length - 1, `three layers still asked about: ${await unknownRows.count()}`);
        const dxfs = await savedDxfs();
        assert(dxfs.length === WORLD.length + 1, `one laser file per drawing: ${dxfs.map(([n]) => n)}`);
        const results = [];
        for (const [d, base] of [...WORLD.map((d) => [d, `plate-${d.lang}`]), [WORLD[1], 'plate-zh-src']]) {
          const got = fileFor(dxfs, base);
          const zh = d.lang === 'zh';
          const want = {
            CUT: zh ? ['circle', 'circle', 'polyline'] : ['circle', 'circle', 'polyline', 'polyline'],
            [r12Name(d.engrave, 'ENGRAVE')]: ['line', 'line', 'text'],
            ...(zh ? { [r12Name(d.unknown, 'ENGRAVE')]: ['polyline'] } : {}),
          };
          assert(same(got, want), `${base}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
          results.push(`${base}${base.endsWith('src') ? '.dxf' : '.dwg'} ${Object.keys(got).join('/')}`);
        }
        await closeStudio();
        return `4 DWGs saved by Desk2D + a Chinese DXF: 4 unknown layers asked, 图层7 engraved with one click; laser files: ${results.join('; ')}`;
      });

      await recordStep('Laser layer names', 'File > Open plate-tr.svg / plate-zh.svg > Laser Clean > untick Bend lines > Save', 'SVG: unknown layer asked; bend kept on its own layer, never on CUT', async () => {
        const results = [];
        for (const d of [WORLD[0], WORLD[1]]) {
          await openFile(`plate-${d.lang}.svg`, plateSvg(d));
          await openStudioViaRibbon();
          await waitAllProcessed(1);
          await plan.waitFor({ state: 'visible', timeout: 5000 });
          assert(await unknownRows.count() === 1 && await unknownRows.first().getAttribute('data-layer') === d.unknown, `${d.lang} svg: ${d.unknown} is asked about`);
          assert((await planLine('engrave')).includes(d.engrave), `${d.lang} svg: ${d.engrave} engraved: ${await planLine('engrave')}`);
          // Keep the bend line: untick the rule that leaves bend lines out.
          const bendRule = page.locator('[data-testid="laser-rule-bend"]');
          if (!(await bendRule.isVisible().catch(() => false))) await page.getByTestId('bfs-toggle-settings').click();
          if (await bendRule.isChecked()) await bendRule.click();
          await page.waitForFunction((n) => (document.querySelector('[data-testid="laser-plan-bend"]')?.textContent ?? '').includes(n), d.bend, { timeout: 15000 });
          await waitAllProcessed(1);
          if (d.lang === 'tr') await capture('svg-tr');
          const dxfs = await savedDxfs();
          assert(dxfs.length === 1, `one laser file: ${dxfs.map(([n]) => n)}`);
          const got = dxfByLayer(dxfs[0][1]);
          const want = { CUT: ['circle', 'circle', 'polyline', 'polyline'], [r12Name(d.engrave, 'ENGRAVE')]: ['line', 'line'], [r12Name(d.bend, 'BEND')]: ['line'] };
          assert(same(got, want), `${d.lang} svg: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
          results.push(`${d.lang}.svg ${Object.keys(got).join('/')}`);
          await bendRule.click();
          await closeStudio();
        }
        return `SVG opened as drawings, unknown layer asked, bend kept on its own layer: ${results.join('; ')}`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      assert(guards.telemetry.consoleErrors.length === 0, `console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
