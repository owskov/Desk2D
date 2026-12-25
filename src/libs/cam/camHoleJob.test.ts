import { describe, expect, it } from 'vitest';
import { CadDocument, CadEntity, createBlankDocument, createId, makeBaseProps } from '@core/index';
import { pt } from '@geom/index';
import { nestParts2D } from './nestingEngine';
import {
  applyKerfToolpathPlan,
  CAM_TOOL_LIBRARY,
  exportDocumentToGcode,
  getContourDepths,
  getDefaultCamParamsForUnits,
  getKerfPaths,
  planKerfToolpaths,
  type CamToolPreset,
} from './camOps';
import { fitBitForOutlines, leftOutHeaderText, leftOutSizes, narrowKerfLeftOut, referenceOutlinesOf } from './camHoleJob';
import { sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';

// cnc-kun-huller-01 (finder K3). FACIT, written before the fix:
// Plate 200 × 120 mm with 2 × Ø4, 2 × Ø6 and 2 × Ø10 holes (7 contours: 1 outline + 6 holes), cut through with
// kerf toolpaths and 2 holding tabs per part.
//   mm/cm/m, Ø6 bit:  file 1 = 1 outline + 4 holes (2 × Ø6 as an exact fit, 2 × Ø10), skipped=2 (2 × Ø4)
//                     → the separate file takes the Ø3 bit: file 2 = 0 outlines + 2 holes (2 × Ø4), skipped=0.
//   in/ft, 1/4" bit:  file 1 = 1 outline + 2 holes (2 × Ø10), skipped=4 (2 × Ø4, 2 × Ø6: narrower than 6.35 mm)
//                     → the separate file takes the 1/8" bit: file 2 = 0 outlines + 4 holes, skipped=0.
//   in, metric Ø6 bit: as mm (2 left out), and the separate file takes the inch 1/8" bit (the drawing's own system).
//   Ø3 bit from the start: 1 file with 1 outline + 6 holes, nothing left out, no second file.
// 3 plates nested on 2 sheets: file 1 per sheet = sheet 1: 2 outlines + 8 holes, skipped=4; sheet 2: 1 + 4, skipped=2;
// file 2 per sheet = sheet 1: 0 + 4, sheet 2: 0 + 2, zeroed at the same sheet corner as file 1.
// In every case the two files together cut each outline exactly once, and nothing is missing.
// Only the 2 Ø4 holes selected: 0 outlines + 2 holes are cut; the plate outline is only a reference (not cut).

const MM = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
type Unit = keyof typeof MM;
const UNITS: Unit[] = ['mm', 'cm', 'm', 'in', 'ft'];
const imperial = (u: Unit) => u === 'in' || u === 'ft';
const tool = (id: string) => CAM_TOOL_LIBRARY.find((t) => t.id === id)!;

function plate(units: Unit) {
  const k = 1 / MM[units];
  const doc = createBlankDocument('K3 plate', units);
  const base = () => makeBaseProps(doc);
  const outline = { ...base(), id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(200 * k, 0), pt(200 * k, 120 * k), pt(0, 120 * k)] } as CadEntity;
  const hole = (x: number, y: number, dia: number) => ({ ...base(), id: createId(), type: 'circle', center: pt(x * k, y * k), radius: (dia / 2) * k }) as CadEntity;
  const holes = [hole(30, 30, 4), hole(170, 30, 4), hole(30, 90, 6), hole(170, 90, 6), hole(100, 30, 10), hole(100, 90, 10)];
  doc.entities.push(outline, ...holes);
  return doc;
}

const bitDoc = (doc: CadDocument, t: CamToolPreset) => Number((t.diameterMm / MM[doc.settings.units]).toPrecision(4));

/** Step 3 of the Studio: kerf toolpaths for `ids` with the bit. */
function kerf(doc: CadDocument, ids: readonly string[], t: CamToolPreset): CadDocument {
  return applyKerfToolpathPlan(doc, planKerfToolpaths(doc, ids, bitDoc(doc, t)));
}

/** The Studio's step 4 for these outlines and this bit, exactly as CamStudioDialog builds the router job. */
function routerJob(doc: CadDocument, partIds: readonly string[], t: CamToolPreset) {
  const dia = bitDoc(doc, t);
  const kerfInfo = getKerfPaths(doc);
  const kerfMode = partIds.some((id) => kerfInfo.has(id));
  const widths = partIds.filter((id) => kerfInfo.has(id)).map((id) => kerfInfo.get(id)!.width);
  const widest = kerfMode ? Math.max(...widths) : dia;
  const candidates = partIds.filter((id) => !kerfInfo.has(id));
  const collapsed = candidates.length > 0 ? planKerfToolpaths(doc, candidates, widest).result.collapsedIds : [];
  const skip = [...collapsed, ...narrowKerfLeftOut(doc, partIds, dia, kerfInfo)];
  const skipSet = new Set(skip);
  const cutIds = partIds.filter((id) => !skipSet.has(id)).map((id) => (kerfInfo.get(id)?.fresh ? kerfInfo.get(id)!.kerfId : id));
  const depths = getContourDepths(doc);
  const depthById = new Map<string, number>();
  for (const id of partIds) {
    depthById.set(id, depths.get(id) ?? 0);
    const kk = kerfInfo.get(id);
    if (kk) depthById.set(kk.kerfId, depths.get(id) ?? 0);
  }
  const inch = doc.settings.units === 'in';
  const outK = inch ? 1 / 25.4 : 1;
  const d = getDefaultCamParamsForUnits(doc.settings.units);
  const docToOut = MM[doc.settings.units] / (inch ? 25.4 : 1);
  const split = splitCutByNestSheet(doc, cutIds);
  const skipSplit = splitCutByNestSheet(doc, skip);
  const jobs = split.sheets.length === 0
    ? [{ sheet: null as number | null, origin: null as ReturnType<typeof splitCutByNestSheet>['sheets'][number]['origin'], ids: cutIds, skip }]
    : split.sheets.map((s) => ({ sheet: s.sheet as number | null, origin: s.origin, ids: s.ids, skip: skipSplit.sheets.find((x) => x.sheet === s.sheet)?.ids ?? [] }));
  const files = jobs.map((job) => {
    const res = exportDocumentToGcode(job.origin ? sheetLocalCutDoc(doc, job.ids, job.origin) : doc, job.ids, {
      cutDepth: d.cutDepth,
      stepDown: Number((t.stepDownMm * outK).toFixed(3)),
      holdingTabs: 2,
      units: inch ? 'in' : 'mm',
      toolDiameter: t.diameterMm * outK,
      arcs: true,
      depthById,
      leftOut: { count: job.skip.length, sizes: leftOutHeaderText(leftOutSizes(doc, job.skip), docToOut, inch ? 'in' : 'mm') },
    });
    expect(res.error).toBeUndefined();
    const g = res.gcode;
    const src = job.ids.map((id) => doc.entities.find((e) => e.id === id)?.camKerf?.sourceId ?? id);
    return {
      sheet: job.sheet,
      origin: job.origin,
      outer: (g.match(/Outer Profile/g) ?? []).length,
      inner: (g.match(/Inner Cutout/g) ?? []).length,
      skipped: Number(/skipped=(\d+)/.exec(g)?.[1] ?? NaN),
      notCut: /NOT CUT: .*/.exec(g)?.[0] ?? '',
      g20: /^G20\b/m.test(g),
      src,
    };
  });
  return { skip, files };
}

const contours = (doc: CadDocument) => doc.entities.filter((e) => getContourDepths(doc).has(e.id)).map((e) => e.id);
const holesOf = (doc: CadDocument) => contours(doc).filter((id) => (getContourDepths(doc).get(id) ?? 0) % 2 === 1);

/** Every outline in exactly one file. */
function cutOnce(all: readonly string[], ...fileSets: string[][]) {
  const seen = new Map<string, number>();
  for (const s of fileSets) for (const id of s) seen.set(id, (seen.get(id) ?? 0) + 1);
  expect([...seen.values()].every((n) => n === 1)).toBe(true);
  expect([...seen.keys()].sort()).toEqual([...all].sort());
}

describe('cnc-kun-huller-01: holes the bit does not fit are named, written into the file and cut once in a second file', () => {
  it.each(UNITS)('%s: wide bit leaves holes out with skipped= and their size; the separate file cuts exactly those', (u) => {
    const wide = tool(imperial(u) ? 'em-1-4in' : 'em-6mm');
    let doc = plate(u);
    const all = contours(doc);
    expect(all).toHaveLength(7);
    doc = kerf(doc, all, wide);
    const one = routerJob(doc, all, wide);
    const leftOut = imperial(u) ? 4 : 2;
    expect(one.skip).toHaveLength(leftOut);
    expect(one.files).toHaveLength(1);
    const f1 = one.files[0];
    expect([f1.outer, f1.inner, f1.skipped]).toEqual([1, 6 - leftOut, leftOut]);
    expect(f1.g20).toBe(u === 'in');
    const outU = u === 'in' ? 'in' : 'mm';
    expect(f1.notCut).toContain(imperial(u) ? `2 x D${u === 'in' ? 0.157 : 4} ${outU}, 2 x D${u === 'in' ? 0.236 : 6} ${outU}` : '2 x D4 mm');

    // "Make a separate file for the holes with a narrower bit": the bit that fits, the left-out holes only
    const narrow = fitBitForOutlines(doc, one.skip, wide.diameterMm);
    expect(narrow?.id).toBe(imperial(u) ? 'em-1-8in' : 'em-3mm');
    doc = kerf(doc, one.skip, narrow!);
    expect(referenceOutlinesOf(doc, one.skip)).toEqual([all[0]]);
    const two = routerJob(doc, one.skip, narrow!);
    expect(two.skip).toHaveLength(0);
    const f2 = two.files[0];
    expect([f2.outer, f2.inner, f2.skipped]).toEqual([0, leftOut, 0]);
    expect(f2.notCut).toBe('');
    cutOnce(all, f1.src, f2.src);

    // The first file again after the second one was set up: the same file, not blocked by the narrower toolpaths
    const again = routerJob(doc, all, wide);
    expect([again.files[0].outer, again.files[0].inner, again.files[0].skipped]).toEqual([1, 6 - leftOut, leftOut]);
    cutOnce(all, again.files[0].src, f2.src);
  });

  it('in: a metric Ø6 bit leaves the 2 Ø4 holes out; the separate file takes the inch 1/8" bit', () => {
    let doc = plate('in');
    const all = contours(doc);
    doc = kerf(doc, all, tool('em-6mm'));
    const one = routerJob(doc, all, tool('em-6mm'));
    expect([one.files[0].outer, one.files[0].inner, one.files[0].skipped]).toEqual([1, 4, 2]);
    expect(leftOutSizes(doc, one.skip)).toEqual([{ dia: Number((4 / 25.4).toPrecision(6)), count: 2 }]);
    expect(fitBitForOutlines(doc, one.skip, 6)?.id).toBe('em-1-8in');
  });

  it.each(UNITS)('%s: a narrow bit cuts everything in one file, and there is no second file', (u) => {
    const t = tool(imperial(u) ? 'em-1-8in' : 'em-3mm');
    let doc = plate(u);
    const all = contours(doc);
    doc = kerf(doc, all, t);
    const one = routerJob(doc, all, t);
    expect(one.skip).toHaveLength(0);
    expect([one.files[0].outer, one.files[0].inner, one.files[0].skipped]).toEqual([1, 6, 0]);
    expect(one.files[0].notCut).toBe('');
  });

  it.each(['mm', 'in'] as Unit[])('%s, 3 plates nested on 2 sheets: one file per sheet in both jobs, same sheet corners, every outline once', (u) => {
    const k = 1 / MM[u];
    const wide = tool(u === 'in' ? 'em-1-4in' : 'em-6mm');
    const src = plate(u);
    const outline = src.entities[0];
    const gap = 2 * bitDoc(src, wide);
    const nested = nestParts2D(src, contours(src), {
      sheetWidth: 230 * k, sheetHeight: 290 * k, spacing: gap, sheetMargin: gap, timeBudgetMs: 800,
      quantities: { [outline.id]: 3 }, origin: { x: 400 * k, y: 0 }, allowedRotationsDeg: [0],
    });
    expect(nested.sheetsUsed).toBe(2);
    let doc = nested.doc;
    const packed = contours(doc).filter((id) => doc.entities.find((e) => e.id === id)?.nestCopy?.role === 'part');
    expect(packed).toHaveLength(21);
    doc = kerf(doc, packed, wide);
    const one = routerJob(doc, packed, wide);
    const per = u === 'in' ? 4 : 2;
    expect(one.files.map((f) => [f.sheet, f.outer, f.inner, f.skipped])).toEqual([[0, 2, 2 * (6 - per), 2 * per], [1, 1, 6 - per, per]]);
    const narrow = fitBitForOutlines(doc, one.skip, wide.diameterMm)!;
    doc = kerf(doc, one.skip, narrow);
    const two = routerJob(doc, one.skip, narrow);
    expect(two.files.map((f) => [f.sheet, f.outer, f.inner, f.skipped])).toEqual([[0, 0, 2 * per, 0], [1, 0, per, 0]]);
    // the hole files are zeroed at the same sheet corner as the outline files, so they line up on the machine
    expect(two.files.map((f) => f.origin)).toEqual(one.files.map((f) => f.origin));
    cutOnce(packed, ...one.files.map((f) => f.src), ...two.files.map((f) => f.src));
    const again = routerJob(doc, packed, wide);
    expect(again.files.map((f) => [f.outer, f.inner, f.skipped])).toEqual(one.files.map((f) => [f.outer, f.inner, f.skipped]));
  });

  it.each(UNITS)('%s: only the 2 Ø4 holes selected: 2 holes are cut, 0 outlines; the plate outline is only a reference', (u) => {
    let doc = plate(u);
    const t = tool(imperial(u) ? 'em-1-8in' : 'em-3mm');
    const small = holesOf(doc).filter((id) => {
      const e = doc.entities.find((x) => x.id === id)!;
      return e.type === 'circle' && Math.abs(e.radius * 2 * MM[u] - 4) < 1e-6;
    });
    expect(small).toHaveLength(2);
    expect(referenceOutlinesOf(doc, small)).toEqual([doc.entities[0].id]);
    doc = kerf(doc, small, t);
    const job = routerJob(doc, small, t);
    expect([job.files[0].outer, job.files[0].inner, job.files[0].skipped]).toEqual([0, 2, 0]);
    // saying yes to the outline adds exactly that outline
    const withOutline = [...small, doc.entities[0].id];
    expect(referenceOutlinesOf(doc, withOutline)).toEqual([]);
  });
});
