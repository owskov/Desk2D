import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { pt } from '@geom/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '../dwg/index';
import { runWorkshopTool } from '../agent/workshopTools';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { withoutSourcesAndKerf } from './kerfSources';
import { analyzeNestCandidates, applyKerfToolpathPlan, exportDocumentToGcode, getKerfPaths, planKerfToolpaths } from './camOps';
import { extractNestableParts, nestDrawingScope, nestParts2D } from './nestingEngine';
import { buildCompositeNestDocument } from './nestingBatch';
import { nestSheetsOnlyDoc } from './nestExport';
import { nestAgainRequest, withoutNestRun } from './nestAgain';
import { pickRemnantFromSelection, resolveNestRemnant } from './nestRemnant';
import { sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';

const opts = { sheetWidth: 280, sheetHeight: 200, sheetMargin: 10, spacing: 9, timeBudgetMs: 300 };
const ids = (d: CadDocument) => d.entities.map(e => e.id);
const paths = (d: CadDocument) => d.entities.filter(e => e.camKerf).map(e => e.id);
const offset = (d: CadDocument) => applyKerfToolpathPlan(d, planKerfToolpaths(d, undefined, 6));

function ring(radii = [42, 14]) {
  const d = createBlankDocument('Ring', 'mm');
  for (const radius of radii) d.entities.push({ ...makeBaseProps(d), type: 'circle', center: pt(500, 60), radius });
  return offset(d);
}

// Read the actual plunge and relative arc centres from the NC program, independently of CAM's contour tree.
function sheetNC(doc: CadDocument) {
  const packed = doc.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
  const plan = planKerfToolpaths(doc, packed, 6);
  const cut = applyKerfToolpathPlan(doc, plan);
  const split = splitCutByNestSheet(cut, paths(cut));
  expect(split.sheets).toHaveLength(1);
  const sheet = split.sheets[0];
  expect(sheet.ids).toEqual(plan.result.createdEntities.map(e => e.id));
  const depthById = new Map(plan.result.createdEntities.map(e => [e.id, e.camKerf!.outer ? 0 : 1]));
  return exportDocumentToGcode(sheetLocalCutDoc(cut, sheet.ids, sheet.origin), sheet.ids,
    { postProcessor: 'linuxcnc', toolDiameter: 6, cutDepth: 2, stepDown: 2, depthById }).gcode;
}

function checkRing(nc: string) {
  const moves = [...nc.matchAll(/^G0 X([-\d.]+) Y([-\d.]+)\r?\nG1 Z([-\d.]+).*\r?\nG([23]) X.* I([-\d.]+) J([-\d.]+)/gm)];
  expect(nc.match(/^G1 Z-/gm), nc).toHaveLength(2);
  expect(moves, nc).toHaveLength(2);
  const circles = moves.map(([, x, y, z, g, i, j]) => ({
    x: +x + +i, y: +y + +j, diameter: 2 * Math.hypot(+i, +j), z: +z, g,
  }));
  expect(circles.map(c => [c.g, c.z])).toEqual([['3', -2], ['2', -2]]);
  expect(circles[0].diameter).toBeCloseTo(22, 2);
  expect(circles[1].diameter).toBeCloseTo(90, 2);
  expect(circles[0].x).toBeCloseTo(circles[1].x, 2);
  expect(circles[0].y).toBeCloseTo(circles[1].y, 2);
}

it.each([true, false])('keeps the hole concentric after KERFCOMP → NEST → KERFCOMP (part in hole %s)', allowPartInHole => {
  const doc = deserializeProject(serializeProject(ring()));
  const res = nestParts2D(doc, ids(doc), { ...opts, allowPartInHole });
  checkRing(sheetNC(deserializeProject(serializeProject(nestSheetsOnlyDoc(res.doc)))));
  expect(res.placedCount).toBe(1);
  expect(res.leftOut.lines).toBe(0);
  expect(res.addedEntities.some(e => e.camKerf)).toBe(false);
  checkRing(sheetNC(res.doc));
  const removed = new Set(res.addedEntities.find(e => e.nestCopy?.role === 'part')!.nestCopy!.sourceIds);
  const moved = { ...res.doc, entities: withoutSourcesAndKerf(res.doc.entities, removed) };
  expect(paths(moved)).toEqual([]);
  expect(removed.size).toBe(2);
  checkRing(sheetNC(moved));
});

it('keeps the NC hole on centre through Sheets only DXF and DWG', async () => {
  const doc = ring();
  const sheet = nestSheetsOnlyDoc(nestParts2D(doc, ids(doc), opts).doc);
  const dxf = parseDxf(writeDxf(sheet), 'Ring.dxf');
  const dwg = (await parseDwg(writeDwgR2000(sheet), 'Ring.dwg')).doc;
  for (const reopened of [dxf, dwg]) {
    expect(reopened.entities.filter(e => e.type === 'circle')).toHaveLength(2);
    const cut = offset(reopened);
    checkRing(exportDocumentToGcode(cut, paths(cut), { postProcessor: 'linuxcnc', cutDepth: 2, stepDown: 2, toolDiameter: 6 }).gcode);
  }
});

it('uses original contours for toolpath-only selection, including after deleting the CAM_KERF layer', async () => {
  const doc = ring();
  doc.entities.forEach(e => { e.layer = '0'; });
  doc.layers = doc.layers.filter(l => l.name !== 'CAM_KERF');
  const selected = paths(doc);
  expect(analyzeNestCandidates(doc, ids(doc)).closedIds).toEqual(ids(doc).slice(0, 2));
  const batch = buildCompositeNestDocument(doc, selected, true, [], {});
  expect(batch.sourceEntityIds).toEqual(ids(doc).slice(0, 2));
  checkRing(sheetNC(nestParts2D(doc, selected, opts).doc));
  const ai = await runWorkshopTool('cad_nest', { ...opts, ids: selected, apply: true }, doc, undefined, () => '');
  checkRing(sheetNC(ai.doc!));
  const rest = { ...doc, entities: doc.entities.slice(2) };
  expect(extractNestableParts(rest).parts).toEqual([]);
  expect(nestParts2D(rest, selected, opts).placedCount).toBe(0);
  expect(nestParts2D(doc, [...selected, doc.entities[0].id], opts).placements[0].previewHoles).toEqual([]);
});

it('keeps a hand-drawn contour on CAM_KERF and ignores generated paths across tabs and files', () => {
  const doc = ring();
  doc.entities[0].layer = 'CAM_KERF';
  checkRing(sheetNC(nestParts2D(doc, ids(doc), opts).doc));
  const batch = buildCompositeNestDocument(doc, [], false, (['tab', 'file'] as const).map(kind => ({
    kind, sourceId: kind, fileName: kind + '.f2d', doc, originalUnits: 'mm',
  })), { groupHoles: true });
  expect(batch.parts).toHaveLength(2);
  expect(batch.parts.map(p => p.holes.length)).toEqual([1, 1]);
  expect(paths(batch.compositeDoc)).toEqual([]);
});

it('keeps distinct parts inside holes, replaces only the earlier run and its toolpaths', () => {
  const doc = ring([65, 50, 30, 14]);
  const res = nestParts2D(doc, ids(doc), opts);
  expect(res.placedCount).toBe(2);
  expect(sheetNC(res.doc).match(/^G1 Z-2/gm)).toHaveLength(4);
  const packed = res.placements.flatMap(p => p.placedEntityIds);
  const again = nestAgainRequest(res.doc, packed, 12)!;
  const cut = applyKerfToolpathPlan(res.doc, planKerfToolpaths(res.doc, packed, 6));
  const clean = withoutNestRun(cut, again.run);
  expect(paths(clean)).toEqual(paths(doc));
  const next = nestParts2D(clean, again.quantities.flatMap(q => q.sourceIds), { ...opts, spacing: again.gap });
  expect(sheetNC(next.doc).match(/^G1 Z-2/gm)).toHaveLength(4);
});

it('never picks an offset as a remnant or counts it as another stock cut-out', () => {
  const doc = ring([140, 16]);
  expect(pickRemnantFromSelection(doc, ids(doc))).toBe(doc.entities[0].id);
  expect(resolveNestRemnant(doc, paths(doc)[0]).ok).toBe(false);
  const stock = resolveNestRemnant(doc, doc.entities[0].id);
  expect(stock).toMatchObject({ ok: true, holeCount: 1 });
  const part = ring();
  for (const e of part.entities) if (e.type === 'circle') e.center = pt(900, 60);
  const all = { ...doc, entities: [...doc.entities, ...part.entities] };
  if (!stock.ok) throw new Error(stock.problem);
  const options = { ...opts, sheetContour: stock.contour };
  checkRing(sheetNC(nestParts2D(all, paths(all), options).doc));
});

it('resolves all loose line and arc members and removes only offsets linked to replaced members', () => {
  const doc = createBlankDocument('Slot', 'mm');
  doc.entities = [
    { ...makeBaseProps(doc), type: 'line', p1: pt(0, -30), p2: pt(60, -30) },
    { ...makeBaseProps(doc), type: 'arc', center: pt(60, 0), radius: 30, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
    { ...makeBaseProps(doc), type: 'line', p1: pt(60, 30), p2: pt(0, 30) },
    { ...makeBaseProps(doc), type: 'arc', center: pt(0, 0), radius: 30, startAngle: Math.PI / 2, endAngle: 3 * Math.PI / 2 },
    { ...makeBaseProps(doc), type: 'circle', center: pt(30, 0), radius: 14 },
  ];
  const start = startCommand('KERFCOMP', doc, new Set());
  const done = handleCommandInput(start.nextState!, '6', doc, null, 2);
  const withPaths = done.docPatch!(doc);
  expect(paths(withPaths)).toHaveLength(2);
  const batch = buildCompositeNestDocument(withPaths, [...done.selection!], true, [], {});
  expect(batch.activeDocEntityIds).toEqual(new Set(ids(doc)));
  const res = nestParts2D(withPaths, paths(withPaths), opts);
  expect(res.placedCount).toBe(1);
  const nc = sheetNC(res.doc);
  expect(nc.match(/^G1 Z-2/gm), nc).toHaveLength(2);
  expect(nc).toMatch(/G3 .*I-11 J/);
  expect(nc).toMatch(/G2 .*J-?33\b/);
  const kept = withoutSourcesAndKerf(withPaths.entities, new Set([doc.entities[2].id]));
  expect(kept.filter(e => e.camKerf).map(e => e.camKerf!.sourceId)).toEqual([doc.entities[4].id]);
});

it('preserves DOGBONE geometry and discards only the old offset', () => {
  const doc = createBlankDocument('Bracket', 'mm');
  doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true,
    vertices: [pt(0, 0), pt(80, 0), pt(80, 30), pt(40, 30), pt(40, 60), pt(0, 60)] });
  const start = startCommand('DOGBONE', doc, new Set(ids(doc)));
  const relief = handleCommandInput(start.nextState!, '6', doc, null, 2).docPatch!(doc);
  const source = offset(relief);
  expect(paths(source)).toHaveLength(1);
  const res = nestParts2D(source, ids(source), opts);
  expect(res.placedCount).toBe(1);
  expect(res.addedEntities.filter(e => e.camDogbone)).toHaveLength(1);
  const nc = sheetNC(res.doc);
  expect(nc.match(/^G1 Z-2/gm), nc).toHaveLength(1);
  expect(nc).toEqual(sheetNC(nestParts2D(relief, ids(relief), opts).doc));
});

function legacyRing() {
  const d = ring();
  for (const e of d.entities) delete e.camKerf;
  return d;
}

const studio = { ...opts, legacyKerf: 'omit' as const, attachMarkings: true, undecidedLayers: 'mark' as const, excludeNonCuttingLayers: true };

async function reopen(d: CadDocument, format: string) {
  if (format === 'DXF') return parseDxf(writeDxf(d), 'Ring.dxf');
  if (format === 'DWG') return (await parseDwg(writeDwgR2000(d), 'Ring.dwg')).doc;
  return deserializeProject(serializeProject(d));
}

it.each(['DXF', 'DWG', 'F2D'])('legacy %s ring uses the same choice for preview, placement and sheet output', async format => {
  const doc = await reopen(legacyRing(), format);
  expect(paths(doc)).toEqual([]);
  const original = structuredClone(doc);
  for (const legacyKerf of ['omit', 'pack'] as const) {
    const options = { ...studio, legacyKerf };
    const batch = buildCompositeNestDocument(doc, ids(doc), true, [], options);
    const res = nestParts2D(batch.compositeDoc, batch.sourceEntityIds, options);
    const count = legacyKerf === 'omit' ? 1 : 2;
    expect(batch.legacyKerfCount).toBe(2);
    expect(batch.doubtfulLayers).toEqual([]);
    expect(res.leftOut.byLayer).toEqual([]);
    expect(batch.parts).toHaveLength(count);
    expect(res.placedCount).toBe(count);
    expect(res.placements.map(p => p.previewHoles.length)).toEqual(Array(count).fill(1));
    expect(doc).toEqual(original);
    const packed = res.addedEntities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
    const cut = applyKerfToolpathPlan(res.doc, planKerfToolpaths(res.doc, packed, 6));
    for (const sheetsOnly of [false, true]) {
      const saved = await reopen(sheetsOnly ? nestSheetsOnlyDoc(cut) : cut, format);
      const contours = saved.entities.filter(e => e.nestCopy?.role === 'part' && !e.camKerf);
      expect(contours.map(e => e.type === 'circle' ? e.radius : 0).sort((a, b) => a - b))
        .toEqual(count === 1 ? [14, 42] : [11, 14, 42, 45]);
      expect(saved.entities.filter(e => e.type === 'circle' && !e.nestCopy && !e.camKerf)).toHaveLength(sheetsOnly ? 0 : 4);
      const fresh = getKerfPaths(saved);
      expect(contours.every(e => fresh.get(e.id)?.fresh)).toBe(true);
      const sheet = splitCutByNestSheet(saved, paths(saved)).sheets;
      expect(sheet).toHaveLength(1);
      const depthById = new Map(saved.entities.filter(e => e.camKerf).map(e => [e.id, e.camKerf!.outer ? 0 : 1]));
      const nc = exportDocumentToGcode(sheetLocalCutDoc(saved, sheet[0].ids, sheet[0].origin), sheet[0].ids,
        { postProcessor: 'linuxcnc', toolDiameter: 6, cutDepth: 2, stepDown: 2, depthById }).gcode;
      if (count === 1) checkRing(nc);
      else expect(nc.match(/^G1 Z-/gm)).toHaveLength(4);
    }
  }
});

it('legacy choice counts chains once, ignores open lines and never mixes drawings, marking layers or tagged paths', () => {
  const d = legacyRing();
  const pure = legacyRing();
  pure.entities = pure.entities.slice(2);
  const external = { kind: 'file' as const, sourceId: 'other', fileName: 'other.dxf', doc: pure, originalUnits: 'mm' as const };
  expect(buildCompositeNestDocument(d, ids(d), true, [external], studio)).toMatchObject({
    legacyKerfCount: 2, partCountBySourceId: new Map([['drawing', 1], ['other', 1]]),
  });
  const marked = ring();
  expect(buildCompositeNestDocument(marked, ids(marked), true, [], studio).legacyKerfCount).toBe(0);
  pure.entities.push({ ...makeBaseProps(pure), type: 'circle', center: pt(0, 0), radius: 5, layer: 'ENGRAVE' });
  expect(extractNestableParts(pure, ids(pure), studio).legacyKerfCount).toBe(0);
  const corners = [pt(0, 0), pt(20, 0), pt(20, 10), pt(0, 10)];
  d.entities = d.entities.slice(0, 2);
  d.entities.push({ ...makeBaseProps(d), type: 'line', layer: 'CAM_KERF', p1: pt(25, 0), p2: pt(30, 0) });
  expect(extractNestableParts(d, ids(d), studio).legacyKerfCount).toBe(0);
  corners.forEach((p1, i) => d.entities.push({ ...makeBaseProps(d), type: 'line', layer: 'CAM_KERF', p1, p2: corners[(i + 1) % 4] }));
  expect(extractNestableParts(d, ids(d), studio).legacyKerfCount).toBe(1);
  expect(nestParts2D(d, ids(d), studio).placedCount).toBe(1);
  expect(nestParts2D(d, ids(d), { ...studio, legacyKerf: 'pack' }).placedCount).toBe(2);
});

it('keeps the original outline and its hole in scope when toggling old paths in a selection', () => {
  const d = legacyRing();
  for (const legacyKerf of ['omit', 'pack'] as const) {
    const options = { ...studio, legacyKerf };
    const scope = nestDrawingScope(d, [d.entities[0].id, d.entities[2].id], null, options);
    expect(scope.ids).toEqual(ids(d).slice(0, 3));
    expect(nestParts2D(d, scope.ids, options).placedCount).toBe(legacyKerf === 'omit' ? 1 : 2);
  }
});

it('does not offer unselected CAM_KERF circles as marks on the selected ring', () => {
  const d = legacyRing();
  const scope = nestDrawingScope(d, ids(d).slice(0, 2), null, studio);
  const batch = buildCompositeNestDocument(d, scope.ids, true, [], studio);
  expect(batch.legacyKerfCount).toBe(0);
  expect(batch.doubtfulLayers).toEqual([]);
  expect(nestParts2D(d, scope.ids, studio).leftOut.byLayer).toEqual([]);
});

it.each(['omit', 'pack'] as const)('limits an offset-only selection in a mixed drawing to the chosen contours (%s)', legacyKerf => {
  const d = legacyRing();
  const selected = ids(d).slice(2);
  const options = { ...studio, legacyKerf };
  const scope = nestDrawingScope(d, selected, null, options);
  expect(scope.ids).toEqual(legacyKerf === 'pack' ? selected : []);
  expect(scope.selectedKerfCount).toBe(2);
  const batch = buildCompositeNestDocument(d, scope.ids, true, [], options);
  expect(batch.parts.map(p => [p.width, p.holes.length])).toEqual(legacyKerf === 'pack' ? [[90, 1]] : []);
  expect(batch.legacyKerfCount).toBe(0);
});
