// Nesting never turns engraving, bend lines or other marking into cuts, and never drops them in silence
// (nesting-bukkelinjer-02). Facit: test-lab/fixtures/nest-marking-dxf.mjs, written before the fix.
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { writeDxf } from '@dxf/writer';
import type { CadDocument, CadEntity } from '@core/index';
import { buildSheetLocalExportDocument, extractNestableParts, nestParts2D, type NestOptions, type NestResult } from './nestingEngine';
import { exportDocumentToGcode, getContourDepths, isCamPartCandidate } from './camOps';
import { nestSheetsOnlyDoc } from './nestExport';
import { exportDocumentToSvg } from '../export/svgExporter';
import { runWorkshopTool } from '../agent/workshopTools';
import { prepareAppliedNestEntitiesAndLayers } from './nestingBatch';
import { nestLeftOutList, nestMarkingList } from './nestSheetFiles';
import { checkCutPaths } from '../laser/cutPathCheck';
import { classifyCadName, classifyLayerAutoRole, isMarkLayerName, layerRoleByName } from '../laser/layerRoles';
import { hasCutWord } from '../core/cutLayerNames';
import { nestMarkingDrawing, NEST_MARKING_EXPECT } from '../../../test-lab/fixtures/nest-marking-dxf.mjs';
import { messyBracketDrawing, platesInFrameDrawing } from '../../../test-lab/fixtures/messy-nesting-dxf.mjs';
import { buildDxf, makeSheetMetalDrawing } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string, enc: 'utf8') => string };
const corpus = (name: string) => readFileSync(`test-lab/corpus/public/dxf/${name}`, 'utf8');

const UI: Partial<NestOptions> = {
  sheetWidth: 1500,
  sheetHeight: 1000,
  spacing: 5,
  quality: 'fast',
  timeBudgetMs: 4000,
  excludeNonCuttingLayers: true,
  attachMarkings: true,
  outputLayer: 'NESTED',
  // Nesting Studio: a layer it asks about is not cut before the user has chosen.
  undecidedLayers: 'mark',
};

const load = (): CadDocument => parseDxf(nestMarkingDrawing().dxf, 'SKILT.dxf');
const nest = (doc: CadDocument, over: Partial<NestOptions> = {}): NestResult =>
  nestParts2D(doc, doc.entities.map((e) => e.id), { ...UI, ...over } as NestOptions);

const partBySize = (r: NestResult, w: number, h: number) =>
  r.extractedParts.filter((p) => Math.abs(p.width - w) < 0.01 && Math.abs(p.height - h) < 0.01);

const added = (r: NestResult) => r.addedEntities.filter((e) => e.nestCopy?.role === 'part');
const marks = (r: NestResult) => added(r).filter((e) => e.nestCopy?.mark);
const cuts = (r: NestResult) => added(r).filter((e) => !e.nestCopy?.mark);

describe('nesting keeps marking apart from cutting (nesting-bukkelinjer-02)', () => {
  it('Apply to Drawing keeps each marking on its own layer with its colour and linetype', () => {
    const doc = load();
    const r = nest(doc);
    const frames = new Set([...r.frameEntityIds, ...r.labelEntityIds]);
    const applied = prepareAppliedNestEntitiesAndLayers(r.addedEntities, frames, doc.layers, doc.layers);
    const markIds = new Set(marks(r).map((e) => e.id));
    const appliedMarks = applied.entities.filter((e) => markIds.has(e.id));
    expect(new Set(appliedMarks.map((e) => e.layer))).toEqual(new Set(['GRAVYR', 'ENGRAVE', 'BEND']));
    const layer = (n: string) => applied.layers.find((l) => l.name === n);
    expect(layer('GRAVYR')?.color).toBe(doc.layers.find((l) => l.name === 'GRAVYR')?.color);
    expect(layer('BEND')?.linetype).toBe('DASHED');
    expect(applied.entities.filter((e) => e.layer === 'NESTED').every((e) => !e.nestCopy?.mark)).toBe(true);
  });

  it('names what follows as marking and what is left out, per layer, before export', () => {
    const r = nest(load());
    expect(nestMarkingList(r.addedEntities, 'en')).toBe(
      'marking on layer BEND: 3, marking on layer ENGRAVE: 3, marking on layer GRAVYR: 3',
    );
    expect(nestLeftOutList(r.leftOut, 'en')).toContain('texts on layer NOTES: 1');
  });

  it('asks about a closed frame on a layer whose name says neither cut nor engrave, and does not cut it meanwhile', () => {
    const r = nest(load());
    expect(r.doubtfulLayers.map((d) => d.layer)).toEqual(NEST_MARKING_EXPECT.ask);
    expect(r.doubtfulLayers[0]).toMatchObject({ layer: 'GRAVYR', closed: 1, texts: 2, choice: undefined });
    const signs = partBySize(r, 120, 60);
    expect(signs).toHaveLength(2);
    for (const s of signs) {
      expect(s.holes).toHaveLength(2);
      expect(s.netArea).toBeCloseTo(7143.45, 1);
    }
    // Nothing of GRAVYR is on the cutting layer.
    expect(cuts(r).some((e) => e.layer === 'GRAVYR')).toBe(false);
    expect(marks(r).filter((e) => e.layer === 'GRAVYR')).toHaveLength(3);
  });

  it('cuts the frame as a third hole only when the user says so, and then leaves its texts out by name', () => {
    const r = nest(load(), { layerChoices: { GRAVYR: 'cut' } });
    const sign = partBySize(r, 120, 60).find((p) => p.layer === '0' && p.holes.length === 3);
    expect(sign).toBeDefined();
    expect(r.doubtfulLayers[0].choice).toBe('cut');
    expect(marks(r).some((e) => e.layer === 'GRAVYR')).toBe(false);
    expect(r.leftOut.byLayer).toContainEqual({ layer: 'GRAVYR', texts: 2, lines: 0, other: 0 });
  });

  it('carries bend lines, engraving and their texts on their own layer with the same move and turn', () => {
    const doc = load();
    const r = nest(doc, { layerChoices: { GRAVYR: 'mark' }, allowedRotationsDeg: [90] });
    expect(r.placedCount).toBe(6);
    const m = marks(r);
    const by = (layer: string, type?: CadEntity['type']) => m.filter((e) => e.layer === layer && (!type || e.type === type));
    expect(by('BEND', 'line')).toHaveLength(2);
    expect(by('BEND', 'text')).toHaveLength(1);
    expect(by('ENGRAVE', 'polyline')).toHaveLength(1);
    expect(by('ENGRAVE', 'text')).toHaveLength(2);
    expect(by('GRAVYR')).toHaveLength(3);
    // Turned 90° with the part: a vertical bend line is horizontal after placement, and texts turn too.
    for (const l of by('BEND', 'line')) {
      if (l.type !== 'line') continue;
      expect(Math.abs(l.p1.y - l.p2.y)).toBeLessThan(1e-6);
      expect(Math.abs(l.p1.x - l.p2.x)).toBeCloseTo(100, 6);
    }
    for (const t of by('ENGRAVE', 'text')) if (t.type === 'text') expect(t.rotation).toBeCloseTo(Math.PI / 2, 6);
    // Each marking lies on its own placed part (inside the outline of the same placement).
    for (const pl of r.placements) {
      const ids = new Set(pl.placedEntityIds);
      const own = m.filter((e) => ids.has(e.id));
      for (const e of own) {
        const xs = e.type === 'line' ? [e.p1.x, e.p2.x] : e.type === 'text' ? [e.position.x] : e.type === 'polyline' ? e.vertices.map((v) => v.x) : [];
        for (const x of xs) {
          expect(x).toBeGreaterThanOrEqual(pl.x - 1e-6);
          expect(x).toBeLessThanOrEqual(pl.x + pl.width + 1e-6);
        }
      }
    }
    // Layers keep their colour and linetype in the result drawing.
    expect(r.doc.layers.find((l) => l.name === 'BEND')?.linetype).toBe('DASHED');
  });

  it('names what is left out with count and layer: notes, centre lines, dimensions and lines or text on a cutting layer', () => {
    const r = nest(load(), { layerChoices: { GRAVYR: 'mark' } });
    const left = Object.fromEntries((r.leftOut.byLayer ?? []).map((l) => [l.layer, l]));
    expect(left.NOTES).toEqual({ layer: 'NOTES', texts: 1, lines: 0, other: 0 });
    expect(left.CENTER).toEqual({ layer: 'CENTER', texts: 0, lines: 2, other: 0 });
    expect(left.DIM).toEqual({ layer: 'DIM', texts: 0, lines: 0, other: 1 });
    expect(left['0']).toEqual({ layer: '0', texts: 1, lines: 1, other: 0 });
    expect(left.BEND).toBeUndefined();
    expect(r.leftOut).toMatchObject(NEST_MARKING_EXPECT.leftOut);
  });

  it('counts holes and area of the cut lines only', () => {
    const r = nest(load(), { layerChoices: { GRAVYR: 'mark' } });
    for (const f of NEST_MARKING_EXPECT.parts) {
      const found = partBySize(r, f.w, f.h);
      expect(found.length, f.key).toBeGreaterThan(0);
      expect(found.some((p) => p.holes.length === f.holes && Math.abs(p.netArea - f.net) < 0.05), f.key).toBe(true);
    }
  });

  it('sheet DXF: cut lines on NESTED, marking on its own layer with colour and linetype, text as text or as lines', () => {
    const doc = load();
    for (const textAs of ['text', 'strokes'] as const) {
      const r = nest(doc, { layerChoices: { GRAVYR: 'mark' }, markTextAs: textAs });
      const built = buildSheetLocalExportDocument(r.doc, r, 0)!;
      const back = parseDxf(writeDxf(built.exportDoc), 'sheet.dxf');
      const onLayer = (l: string) => back.entities.filter((e) => e.layer === l);
      expect(onLayer('NESTED').every((e) => e.type === 'polyline' || e.type === 'circle')).toBe(true);
      expect(onLayer('NESTED')).toHaveLength(6 + 10);
      expect(onLayer('GRAVYR').length).toBeGreaterThan(0);
      expect(onLayer('BEND').filter((e) => e.type === 'line')).toHaveLength(2);
      const texts = back.entities.filter((e) => e.type === 'text' || e.type === 'mtext');
      if (textAs === 'text') expect(texts.map((t) => t.layer).sort()).toEqual(['BEND', 'ENGRAVE', 'ENGRAVE', 'GRAVYR', 'GRAVYR']);
      else {
        expect(texts).toHaveLength(0);
        expect(onLayer('ENGRAVE').filter((e) => e.type === 'polyline').length).toBeGreaterThan(5);
      }
      expect(back.layers.find((l) => l.name === 'BEND')?.linetype).toBe('DASHED');
      expect(back.layers.find((l) => l.name === 'GRAVYR')?.color.toLowerCase()).toBe(doc.layers.find((l) => l.name === 'GRAVYR')!.color.toLowerCase());
      // Never a text on a cutting layer.
      expect(texts.some((t) => t.layer === 'NESTED' || t.layer === '0')).toBe(false);
    }
  });

  it('SVG of the sheets: marking in its own layer group, never in the cutting layer group', () => {
    const r = nest(load(), { layerChoices: { GRAVYR: 'mark' } });
    const svg = exportDocumentToSvg(nestSheetsOnlyDoc({ ...r.doc }));
    const group = (layer: string) => new RegExp(`<g id="layer-${layer}">([\\s\\S]*?)</g>`).exec(svg)?.[1] ?? '';
    expect(group('GRAVYR')).toContain('DESK2D');
    expect(group('ENGRAVE')).toContain('SK-450');
    expect(group('BEND')).toContain('BUK OP 90');
    expect(group('NESTED')).not.toMatch(/<text/);
    for (const left of ['RAA KANT', 'P4']) expect(svg).not.toContain(left);
  });

  it('the AI nesting tool (nobody to ask) names the layer it cuts as holes', async () => {
    const doc = load();
    const out = await runWorkshopTool('cad_nest', { sheetWidth: 1500, sheetHeight: 1000 }, doc, undefined, (a, b) => `${a}/${b}`);
    expect(out.reply.summary).toContain('Closed shapes on layer GRAVYR are cut as holes');
    expect((out.reply.data as { doubtfulLayers: unknown[] }).doubtfulLayers).toHaveLength(1);
  });

  it('G-code, the cut-path check and CAM parts never use a marking', () => {
    const r = nest(load(), { layerChoices: { GRAVYR: 'mark' } });
    const after: CadDocument = { ...r.doc };
    const sheets = nestSheetsOnlyDoc(after);
    expect(sheets.entities.filter((e) => e.nestCopy?.mark)).toHaveLength(marks(r).length);
    for (const e of marks(r)) expect(isCamPartCandidate(after, e)).toBe(false);
    const depths = getContourDepths(sheets);
    expect([...depths.keys()].some((id) => marks(r).some((m) => m.id === id))).toBe(false);
    const all = exportDocumentToGcode(sheets, undefined, { cutDepth: 2 });
    const cutOnly = exportDocumentToGcode(sheets, cuts(r).map((e) => e.id), { cutDepth: 2 });
    expect(all.pathCount).toBe(cutOnly.pathCount);
    const check = checkCutPaths(sheets);
    expect(check.paths).toBe(cuts(r).length);
  });
});

// Numbers recorded with the code before this change (same options as Nesting Studio, 3000 × 1500, 5 mm, fast): area,
// hole count and packing come from the cut lines only, so files without marking nest exactly as before.
describe('files without marking nest exactly as before (nesting-bukkelinjer-02)', () => {
  const BEFORE: Array<[string, () => string, { parts: number; holes: number; net: number; placed: number; sheets: number; util: number }]> = [
    ['r2013-ac1027-flange.dxf', () => corpus('r2013-ac1027-flange.dxf'), { parts: 27, holes: 8, net: 1934.798, placed: 27, sheets: 1, util: 0.04 }],
    ['r10-ac1006-entities.dxf', () => corpus('r10-ac1006-entities.dxf'), { parts: 2, holes: 0, net: 4.142, placed: 2, sheets: 1, util: 0 }],
    ['r2018-ac1032-wipeout-door.dxf', () => corpus('r2018-ac1032-wipeout-door.dxf'), { parts: 16, holes: 8, net: 879131.159, placed: 14, sheets: 1, util: 3.73 }],
    ['messy bracket', () => messyBracketDrawing().dxf, { parts: 8, holes: 0, net: 15304.399, placed: 8, sheets: 1, util: 0.34 }],
    ['plates in frame', () => platesInFrameDrawing().dxf, { parts: 6, holes: 3, net: 32024.159, placed: 6, sheets: 1, util: 0.71 }],
    ['sheet metal part', () => makeSheetMetalDrawing({ frame: 'none' }).dxf, { parts: 2, holes: 4, net: 19136.427, placed: 2, sheets: 1, util: 0.43 }],
  ];
  for (const [name, read, before] of BEFORE) {
    it(name, () => {
      const doc = parseDxf(read(), name);
      const r = nestParts2D(doc, doc.entities.map((e) => e.id), {
        sheetWidth: 3000, sheetHeight: 1500, spacing: 5, quality: 'fast', timeBudgetMs: 60000,
        excludeNonCuttingLayers: true, attachMarkings: true, drawSheetFrames: true, undecidedLayers: 'mark',
      });
      expect(r.doubtfulLayers).toEqual([]);
      expect({
        parts: r.extractedParts.length,
        holes: r.extractedParts.reduce((a, p) => a + p.holes.length, 0),
        net: Number(r.extractedParts.reduce((a, p) => a + p.netArea, 0).toFixed(3)),
        placed: r.placedCount,
        sheets: r.sheetsUsed,
        util: r.utilizationPct,
      }).toEqual(before);
    });
  }

  const holesOn = (holeLayer: string) => {
    const dxf = buildDxf({
      units: 4,
      layers: [{ name: 'PLADE' }, { name: holeLayer }],
      entities: [
        { t: 'LWPOLYLINE', layer: 'PLADE', closed: true, pts: [[0, 0], [200, 0], [200, 100], [0, 100]] },
        { t: 'CIRCLE', layer: holeLayer, c: [50, 50], r: 10 },
        { t: 'CIRCLE', layer: holeLayer, c: [150, 50], r: 10 },
      ],
    });
    const doc = parseDxf(dxf, 'plade.dxf');
    return { doc, ids: doc.entities.map((e) => e.id) };
  };
  const studio = { excludeNonCuttingLayers: true, attachMarkings: true, undecidedLayers: 'mark' } as const;

  it('closed shapes on a layer whose name says nothing are asked about, and "Cut" gives the numbers from before', () => {
    // A plate on PLADE with closed shapes on DETALJE: the names say neither cut, hole nor mark.
    const { doc, ids } = holesOn('DETALJE');
    const before = extractNestableParts(doc, ids, { excludeNonCuttingLayers: true });
    const pending = extractNestableParts(doc, ids, studio);
    expect(pending.doubtfulLayers).toHaveLength(1);
    expect(pending.doubtfulLayers).toMatchObject([{ layer: 'DETALJE', closed: 2, open: 0, texts: 0, choice: undefined }]);
    expect(pending.parts[0].holes).toHaveLength(0);
    const cut = extractNestableParts(doc, ids, { ...studio, layerChoices: { DETALJE: 'cut' } });
    expect(cut.parts.map((p) => [p.holes.length, p.netArea])).toEqual(before.parts.map((p) => [p.holes.length, p.netArea]));
    expect(cut.parts[0].holes).toHaveLength(2);
    // API, CLI and agents (no answer, default) nest as before.
    expect(extractNestableParts(doc, ids, { excludeNonCuttingLayers: true, attachMarkings: true }).parts[0].holes).toHaveLength(2);
  });

  it('a layer named for holes (HULLER, HOLES, Bohrung …) is cut without a question (nesting-bukkelinjer-03)', () => {
    for (const layer of ['HULLER', 'HOLES', 'Bohrung', 'TROU', 'GAT', 'agujeros', 'FURO', 'foro', 'OTWOR', 'Hål', 'HUL_2']) {
      const { doc, ids } = holesOn(layer);
      const r = extractNestableParts(doc, ids, studio);
      expect(r.doubtfulLayers, layer).toEqual([]);
      expect(r.parts[0].holes, layer).toHaveLength(2);
    }
  });
});

// Hole words are weaker than cut words: they never change what Laser Clean or AI → Laser make of a name
// (nesting-bukkelinjer-03). Roles and categories below were read on the code before the hole words.
describe('hole words in the shared layer rule (nesting-bukkelinjer-03)', () => {
  const BEFORE: Array<[string, string | null, string, boolean]> = [
    ['HULLER', null, 'cut', false], ['HOLES', null, 'cut', false], ['HOLE', null, 'cut', false], ['Bohrung', null, 'cut', false],
    ['TROU', null, 'cut', false], ['GAT', null, 'cut', false], ['HOLE_DIM', 'dimension', 'ignore', false],
    ['DIM_HOLES', 'dimension', 'ignore', false], ['HOLE_TABLE', null, 'cut', false], ['HOLE_CENTERS', null, 'cut', false],
    ['CENTER_HOLES', null, 'cut', false], ['HOLE_NOTES', 'text', 'ignore', false], ['HOLE_TEXT', 'text', 'ignore', false],
    ['HOLE_ENGRAVE', null, 'engrave', true], ['BEND_HOLES', 'bend', 'score', true], ['HULLER_MAAL', 'dimension', 'ignore', false],
    ['HUL_CENTER', null, 'cut', false], ['HOLE_HIDDEN', 'hidden', 'ignore', false], ['HIDDEN_HOLES', 'hidden', 'ignore', false],
    ['THREAD_HOLES', 'thread', 'cut', false], ['HOLE_HATCH', 'hatch', 'cut', false],
  ];
  it('Laser Clean roles, categories and marking stay as before for every name with a hole word', () => {
    for (const [name, cad, role, mark] of BEFORE) {
      expect([classifyCadName(name), classifyLayerAutoRole(name, true, undefined, false, {}), isMarkLayerName(name)], name).toEqual([cad, role, mark]);
      expect(hasCutWord(name), name).toBe(false);
    }
  });

  it('a hole word decides only when nothing else in the name does', () => {
    for (const name of ['HULLER', 'HOLES', 'Bohrung', 'HUL_2', 'HOLE_TABLE', 'CENTER_HOLES']) expect(layerRoleByName(name), name).toEqual({ role: 'cut', byName: true });
    expect(layerRoleByName('HOLE_DIM')).toEqual({ role: 'ignore', byName: true });
    expect(layerRoleByName('HOLE_ENGRAVE')).toEqual({ role: 'engrave', byName: true });
    expect(layerRoleByName('BEND_HOLES')).toEqual({ role: 'score', byName: true });
    expect(layerRoleByName('HOLE_HATCH')).toEqual({ role: 'cut', byName: false });
    expect(layerRoleByName('THREAD_HOLES')).toEqual({ role: 'cut', byName: false });
  });

  it('»hul« and the other hole words never match inside another word', () => {
    for (const name of ['SCHULTER', 'THULE', 'HULK', 'Hulrum', 'GATE', 'Gatter', 'FORUM', 'Foroyar', 'TROUGH', 'HOLEX', 'Bohrungsbild', 'Furore']) {
      expect(layerRoleByName(name), name).toEqual({ role: 'cut', byName: false });
    }
  });
});
