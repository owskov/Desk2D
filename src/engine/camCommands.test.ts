import { describe, expect, it } from 'vitest';
import { decomposePolyline, distPointToSegment, pt, sampleArc, samplePolyline, type PolylineVertex } from '@geom/index';
import { createBlankDocument, createId, makeBaseProps, runGeometryDoctor, translateEntity, type CadDocument, type LineEntity, type PolylineEntity, type TableEntity } from '@core/index';
import { cutListToTableEntity, generateWoodworkingCutList } from '@niche/index';
import { exportDocumentToSvg } from '@export/svgExporter';
import {
  CAM_KERF_LAYER,
  expandPartsWithHoles,
  exportDocumentToGcode,
  findCutterInterference,
  findLikelySheetBorders,
  moveToDefpoints,
  planKerfToolpaths,
  densifyCurvesForCutFile,
  referenceLayerOutlines,
  findKerfPathsFor,
  getContourDepths,
  getKerfPaths,
  isContourInsideAnother,
  simulateGcodeToolpath,
} from '@cam/index';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, isCommandTextStep, startCommand } from './commandRunner';
import { promptTemplate } from '@core/commandPromptText';
import { getCamDoctorOptions } from './camCommands';

function poly(doc: CadDocument, pts: Array<[number, number]>, closed = true, layer = doc.currentLayer): PolylineEntity {
  return { ...makeBaseProps(doc), layer, type: 'polyline', closed, vertices: pts.map(([x, y]) => ({ x, y })) };
}
function rect(doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity {
  return poly(doc, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
}
function line(doc: CadDocument, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...makeBaseProps(doc), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) };
}

/** Synthetic copy of the review drawing `cam_kasse` (end panel + handle hole, bottom, sloppy lid). */
function camKasse() {
  const doc = createBlankDocument('cam_kasse', 'mm');
  const gavl = rect(doc, 250, 0, 300, 200);
  const hole = rect(doc, 360, 120, 80, 30);
  const bund = rect(doc, 600, 0, 300, 150);
  const lid = poly(doc, [[250, 260], [550, 260], [550, 400], [250, 400], [250, 260.03]], false);
  const dup = line(doc, 250, 400, 550, 400);
  const zero = line(doc, 700, 330, 700, 330);
  return { doc: { ...doc, entities: [gavl, hole, bund, lid, dup, zero] } as CadDocument, gavl, hole, bund, lid, dup, zero };
}

describe('CUTLIST', () => {
  it('counts holes inside their panel instead of listing them as panels', () => {
    const { doc, gavl, hole, bund } = camKasse();
    const rep = generateWoodworkingCutList(doc);
    expect(rep.rows.map((r) => r.entityId)).toEqual([gavl.id, bund.id]);
    expect(rep.rows.find((r) => r.entityId === hole.id)).toBeUndefined();
    expect(rep.rows[0].holeCount).toBe(1);
    expect(rep.holeCount).toBe(1);
    expect(rep.totalParts).toBe(2);
    // The open lid and the stray lines are reported, never silently dropped
    expect(rep.skippedOpenIds).toHaveLength(3);
  });

  it('treats an island inside a hole as a panel again (even-odd nesting) and circles as holes', () => {
    const doc = createBlankDocument('d', 'mm');
    const outer = rect(doc, 0, 0, 400, 400);
    const window = rect(doc, 100, 100, 200, 200);
    const island = rect(doc, 150, 150, 100, 100);
    const bolt = { ...makeBaseProps(doc), type: 'circle' as const, center: pt(20, 20), radius: 4 };
    const rep = generateWoodworkingCutList({ ...doc, entities: [outer, window, island, bolt] });
    expect(rep.rows.map((r) => r.entityId)).toEqual([outer.id, island.id]);
    expect(rep.rows[0].holeCount).toBe(2);
  });

  it('asks for material & thickness, then places the table where the user clicks (ghost preview first)', () => {
    const { doc } = camKasse();
    const s0 = startCommand('CUTLIST', doc, new Set());
    expect(s0.nextState?.name).toBe('CUTLIST');
    expect(s0.nextState?.prompt).toContain('2 panels');
    expect(s0.nextState?.prompt).toContain('1 hole');
    expect(s0.nextState?.prompt).toContain('3 open outlines skipped');
    expect(s0.nextState?.options.some((o) => o.keyword === 'FIX')).toBe(true);
    expect(s0.docPatch).toBeUndefined();

    const s1 = handleCommandInput(s0.nextState!, 'Birch 9', doc, null, 2);
    expect(s1.nextState?.mode).toBe('PLACE');
    expect(s1.docPatch).toBeUndefined();

    const ghost = computeCommandPreview(s1.nextState!, pt(1000, 500), doc);
    expect(ghost.entities).toHaveLength(1);
    expect((ghost.entities[0] as TableEntity).position).toEqual(pt(1000, 500));

    const s2 = handleCommandPoint(s1.nextState!, pt(1000, 500), doc, 2);
    expect(s2.nextState).toBeNull();
    const out = s2.docPatch!(doc);
    const tbl = out.entities[out.entities.length - 1] as TableEntity;
    expect(tbl.type).toBe('table');
    expect(tbl.position).toEqual(pt(1000, 500));
    expect(tbl.layer).toBe('CUTLIST-NOTES');
    expect(tbl.rows).toBe(3); // header + 2 panels
    expect(tbl.cells[1][1]).toBe('Birch');
    expect(tbl.cells[1][2]).toBe('9');
    expect(tbl.cells[1][7]).toBe('1'); // holes column
    expect(s2.logs?.[0]).toContain('run GEOMDOCTOR');
  });

  it('offers a 1-click Geometry Doctor fix when only open outlines exist', () => {
    const doc = createBlankDocument('d', 'mm');
    const lid = poly(doc, [[0, 0], [300, 0], [300, 140], [0, 140], [0, 0.03]], false);
    const d = { ...doc, entities: [lid] };
    const s0 = startCommand('CUTLIST', d, new Set());
    expect(s0.nextState?.mode).toBe('FIXOPEN');
    expect([...(s0.selection ?? [])]).toEqual([lid.id]);
    const s1 = handleCommandInput(s0.nextState!, 'FIX', d, null, 2);
    expect(s1.nextState?.name).toBe('GEOMDOCTOR');
    const s2 = handleCommandInput(s1.nextState!, '', d, null, 2);
    const fixed = s2.docPatch!(d);
    const again = startCommand('CUTLIST', fixed, new Set());
    expect(again.nextState?.mode).toBe('MATERIAL');
    expect(again.nextState?.prompt).toContain('1 panel');
  });

  it('requires an explicit stock choice for direct CSV, but still places a table with the suggested stock', () => {
    const doc = createBlankDocument('stock', 'mm');
    doc.entities.push({ ...rect(doc, 0, 0, 300, 200), layer: 'STEEL_3MM' });
    const first = startCommand('CUTLIST', doc, new Set()).nextState!;
    for (const input of ['', 'STEEL', '3', 'S235']) {
      const place = handleCommandInput(first, input, doc, null, 2).nextState!;
      expect(place.mode).toBe('PLACE');
      expect(place.prompt).not.toContain('Save CSV');
      expect(place.options.map(o => o.keyword)).toEqual(['CANCEL']);
      for (const cmd of ['CSV', 'CSVSEMI', 'CSVOTHER', 'SAVE CSV', 'S']) {
        const denied = handleCommandInput(place, cmd, doc, null, 2);
        expect(denied.downloadFile).toBeUndefined();
        expect(denied.nextState?.mode).toBe('MATERIAL');
      }
      expect(handleCommandInput(place, '0,-50', doc, null, 2).docPatch).toBeDefined();
    }
    for (const input of ['STEEL 3', 'Plywood 18']) {
      const place = handleCommandInput(first, input, doc, null, 2).nextState!;
      expect(place.options.some(o => o.keyword === 'CSV')).toBe(true);
      const csv = handleCommandInput(place, 'CSV', doc, null, 2).downloadFile!;
      expect(csv.text).toContain(input.split(' ')[0]);
    }
  });

  it('uses the chosen stock for nested parts without a cut list, even when the sheet has a layer name', () => {
    const doc = createBlankDocument('separate sheets', 'mm');
    for (const [sheet, material] of ['STEEL_3MM', 'CUT', 'NESTED'].entries()) {
      doc.entities.push({
        ...rect(doc, sheet * 250, 0, 180, 125),
        nestCopy: { run: 'a', role: 'part', sheet, material, partName: `Panel ${sheet}` },
        ...(sheet === 2 ? { cutListMeta: { material: 'ALU', thickness: 5 } } : {}),
      });
    }
    const first = startCommand('CUTLIST', doc, new Set(doc.entities.map(e => e.id))).nextState!;
    const place = handleCommandInput(first, 'S235 4', doc, null, 2).nextState!;
    const csv = handleCommandInput(place, 'CSV', doc, null, 2).downloadFile!;
    const placed = handleCommandInput(place, '0,-50', doc, null, 2).docPatch!(doc);
    const table = placed.entities.find((e): e is TableEntity => e.type === 'table')!;
    const rows = table.cells.slice(1).map(row => row.slice(0, 3));
    expect(rows).toEqual([['Panel 0', 'S235', '4'], ['Panel 1', 'S235', '4'], ['Panel 2', 'ALU', '5']]);
    const separator = csv.text.split('\n')[1].includes(';') ? ';' : ',';
    for (const row of rows) expect(csv.text).toContain(row.join(separator));
    const partial = handleCommandInput(first, 'STEEL', doc, null, 2).nextState!;
    expect(partial.options.some(o => o.keyword === 'CSV')).toBe(false);
    const placedPartial = handleCommandInput(partial, '0,-50', doc, null, 2).docPatch!(doc);
    expect(placedPartial.entities.find((e): e is TableEntity => e.type === 'table')!.cells[1][1]).toBe('STEEL');
  });

  it('keeps unknown stock blank in the ghost and placed table for nested copies', () => {
    const doc = createBlankDocument('selected copies', 'mm');
    for (const [sheet, cutListMeta] of [undefined, { thickness: 3 }, { material: 'ALU', thickness: 5 }].entries()) {
      doc.entities.push({
        ...rect(doc, sheet * 250, 0, 180, 125), cutListMeta,
        nestCopy: { run: 'a', role: 'part', sheet, material: 'STEEL_3MM', partName: `Part ${sheet}` },
      });
    }
    const first = startCommand('CUTLIST', doc, new Set(doc.entities.map(e => e.id))).nextState!;
    for (const input of ['', 'S235', '4', 'Steel']) {
      const place = handleCommandInput(first, input, doc, null, 2).nextState!;
      expect(place.options.some(o => o.keyword === 'CSV')).toBe(false);
      const ghost = computeCommandPreview(place, pt(0, -50), doc).entities[0] as TableEntity;
      const placed = handleCommandPoint(place, pt(0, -50), doc, 2).docPatch!(doc);
      const table = placed.entities.find((e): e is TableEntity => e.type === 'table')!;
      expect(ghost.cells).toEqual(table.cells);
      expect(table.title).not.toMatch(/STEEL_3MM|Plywood|18 mm|235 mm/);
      expect(table.cells.slice(1).map(row => row.slice(1, 3))).toEqual([
        [input === 'Steel' ? 'Steel' : '', ''], ['', '3'], ['ALU', '5'],
      ]);
    }
    expect(generateWoodworkingCutList(doc).rows[0].material).toBe('STEEL_3MM');
  });

  it('checks every scoped panel and rechecks its stock when downloading', () => {
    const doc = createBlankDocument('mixed-stock', 'mm');
    const steel = { ...rect(doc, 0, 0, 80, 80), cutListMeta: { material: 'STEEL', thickness: 3 } };
    const aluminium = { ...rect(doc, 120, 0, 100, 100), cutListMeta: { material: 'ALU', thickness: 5 } };
    doc.entities.push(steel, aluminium);
    const begin = (drawing: typeof doc, ids: string[] = []) => handleCommandInput(
      startCommand('CUTLIST', drawing, new Set(ids)).nextState!, '', drawing, null, 2).nextState!;
    const known = begin(doc);
    const csv = handleCommandInput(known, 'CSV', doc, null, 2).downloadFile!.text;
    expect(csv).toContain('STEEL');
    expect(csv).toContain('ALU');
    expect(csv).not.toContain('Plywood');
    for (const cutListMeta of [undefined, { thickness: 5 }, { material: 'ALU' }]) {
      const mixed = { ...doc, entities: [steel, { ...aluminium, cutListMeta }] };
      expect(begin(mixed).prompt).not.toContain('Save CSV');
      expect(begin(mixed, [steel.id]).prompt).toContain('Save CSV');
      expect(handleCommandInput(known, 'CSV', mixed, null, 2).downloadFile).toBeUndefined();
    }
  });

  it('treats CUTLIST material prompt as a text step (spaces allowed) and uses unit-appropriate examples', () => {
    const mmDoc = createBlankDocument('d-mm', 'mm');
    mmDoc.entities.push(rect(mmDoc, 0, 0, 300, 200));
    const sMm = startCommand('CUTLIST', mmDoc, new Set());
    expect(sMm.nextState?.mode).toBe('MATERIAL');
    expect(isCommandTextStep(sMm.nextState!)).toBe(true);
    expect(sMm.nextState?.prompt).toContain('e.g. "Birch 9"');
    expect(promptTemplate(sMm.nextState!.prompt)?.key).toBe('prompt.cutlist.materialThicknessBirch');

    const afterMat = handleCommandInput(sMm.nextState!, 'Birch 9', mmDoc, null, 2);
    expect(afterMat.nextState?.mode).toBe('PLACE');
    expect(isCommandTextStep(afterMat.nextState!)).toBe(false);

    const inDoc = createBlankDocument('d-in', 'in');
    inDoc.entities.push(rect(inDoc, 0, 0, 12, 8));
    const sIn = startCommand('CUTLIST', inDoc, new Set());
    expect(isCommandTextStep(sIn.nextState!)).toBe(true);
    expect(sIn.nextState?.prompt).toContain('<Plywood 0.75>, e.g. "Birch 0.5"');
    expect(promptTemplate(sIn.nextState!.prompt)?.key).toBe('prompt.cutlist.materialThicknessBirch');

    const afterInMat = handleCommandInput(sIn.nextState!, 'Oak 0.5', inDoc, null, 2);
    expect(afterInMat.nextState?.prompt).toContain('CUTLIST (Oak 0.5 in)');
  });

  it('treats ROOMTAG opening width prompt as a space-tolerant text step and accepts its unit example', () => {
    const doc = createBlankDocument('room-mm', 'mm');
    const s0 = startCommand('ROOMTAG', doc, new Set());
    const sW = handleCommandInput(s0.nextState!, 'W', doc, null, 2);
    expect(sW.nextState?.mode).toBe('WIDTH');
    expect(isCommandTextStep(sW.nextState!, '')).toBe(false);
    expect(isCommandTextStep(sW.nextState!, '1200')).toBe(true);
    const sDone = handleCommandInput(sW.nextState!, '1200 mm', doc, null, 2);
    expect(sDone.nextState?.mode).toBe('PICK');
    expect(sDone.logs?.join(' ')).toContain('1200 mm');

    const inDoc = createBlankDocument('room-in', 'in');
    const sIn0 = startCommand('ROOMTAG', inDoc, new Set());
    const sInW = handleCommandInput(sIn0.nextState!, 'W', inDoc, null, 2);
    const sInDone = handleCommandInput(sInW.nextState!, '36 in', inDoc, null, 2);
    expect(sInDone.nextState?.mode).toBe('PICK');
    expect(sInDone.logs?.join(' ')).toContain('36 in');
  });
});

describe('GEOMDOCTOR command', () => {
  it('previews first, edits nothing until Apply, and Cancel leaves the drawing unchanged', () => {
    const { doc, lid, dup, zero } = camKasse();
    const s0 = startCommand('GEOMDOCTOR', doc, new Set());
    expect(s0.docPatch).toBeUndefined();
    expect(s0.nextState?.mode).toBe('CONFIRM');
    expect(s0.selection).toBeUndefined();
    const ghost = computeCommandPreview(s0.nextState!, pt(0, 0), doc);
    expect(ghost.entities.map((e) => e.id)).toEqual([lid.id]);
    expect(ghost.rubberBands.length).toBeGreaterThanOrEqual(1);

    const cancel = handleCommandInput(s0.nextState!, 'CANCEL', doc, null, 2);
    expect(cancel.nextState).toBeNull();
    expect(cancel.docPatch).toBeUndefined();
    expect(cancel.selection).toBeUndefined();

    const apply = handleCommandInput(s0.nextState!, '', doc, null, 2);
    expect(apply.pushUndo).toBe(true);
    // The preview highlight must not leak into the next command's noun-first scope
    expect([...(apply.selection ?? new Set(['x']))]).toEqual([]);
    expect(s0.nextState?.prompt).toContain('will fix: close 1 nearly-closed outline');
    expect(s0.nextState?.prompt).not.toContain('repeated corner point');
    const fixed = apply.docPatch!(doc);
    const fixedLid = fixed.entities.find((e) => e.id === lid.id) as PolylineEntity;
    expect(fixedLid.closed).toBe(true);
    expect(fixedLid.vertices).toHaveLength(4);
    expect(fixedLid.vertices.every((v) => !v.bulge)).toBe(true);
    expect(fixed.entities.some((e) => e.id === dup.id || e.id === zero.id)).toBe(false);
  });

  it('only fixes the selection when objects are selected (noun-first)', () => {
    const { doc, lid, zero } = camKasse();
    const s0 = startCommand('GEOMDOCTOR', doc, new Set([lid.id]));
    const fixed = handleCommandInput(s0.nextState!, 'APPLY', doc, null, 2).docPatch!(doc);
    expect((fixed.entities.find((e) => e.id === lid.id) as PolylineEntity).closed).toBe(true);
    expect(fixed.entities.some((e) => e.id === zero.id)).toBe(true);
  });

  it('reports a clean drawing without opening a prompt', () => {
    const doc = createBlankDocument('d', 'mm');
    const clean = { ...doc, entities: [rect(doc, 0, 0, 10, 10)] };
    const s0 = startCommand('GEOMDOCTOR', clean, new Set());
    expect(s0.nextState).toBeNull();
    expect(s0.logs?.[0]).toContain('nothing to fix');
  });
});

describe('DOGBONE command', () => {
  it('asks the user to select outlines instead of stopping when nothing is selected (verb-first)', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const pocket = rect(doc, 50, 30, 60, 40);
    const d = { ...doc, entities: [plate, pocket] };
    const s0 = startCommand('DOGBONE', d, new Set());
    expect(s0.nextState?.name).toBe('DOGBONE');
    expect(s0.nextState?.mode).toBe('SELECT');
    // Click the pocket edge, then Enter → bit prompt
    const s1 = handleCommandPoint(s0.nextState!, pt(80, 30), d, 2);
    expect(s1.nextState?.entityIds).toEqual([pocket.id]);
    const s2 = handleCommandInput(s1.nextState!, '', d, null, 2);
    expect(s2.nextState?.mode).toBe('dogbone:auto');
    expect(s2.nextState?.prompt).toContain('router bit diameter (mm)');
    expect(s2.nextState?.options.some((o) => o.label.includes('Router bit'))).toBe(true);
    // Auto: a pocket inside the plate gets all 4 corners relieved
    const s3 = handleCommandInput(s2.nextState!, '6', d, null, 2);
    expect(s3.logs?.[0]).toContain('4 dog-bone reliefs');
    expect(s3.logs?.[0]).toContain('1 hole/pocket');
  });

  it('auto mode never relieves the outside corners of a plain part outline', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const d = { ...doc, entities: [plate] };
    const s0 = startCommand('DOGBONE', d, new Set([plate.id]));
    const s1 = handleCommandInput(s0.nextState!, '6', d, null, 2);
    expect(s1.docPatch).toBeUndefined();
    expect(s1.logs?.[0]).toContain('Nothing to relieve');
  });
});

describe('CNC / CAM council round 1 regressions', () => {
  it('CUTLIST → Fix → Apply on a 4-line rectangle continues straight into the cut list with 1 panel (no loop)', () => {
    const doc = createBlankDocument('d', 'mm');
    const ls = [line(doc, 0, 0, 300, 0), line(doc, 300, 0, 300, 140), line(doc, 300, 140, 0, 140), line(doc, 0, 140, 0, 0)];
    const d = { ...doc, entities: ls };
    const s0 = startCommand('CUTLIST', d, new Set());
    expect(s0.nextState?.mode).toBe('FIXOPEN');
    const s1 = handleCommandInput(s0.nextState!, 'FIX', d, null, 2);
    expect(s1.nextState?.name).toBe('GEOMDOCTOR');
    expect(s1.nextState?.prompt).toContain('join loose lines into 1 closed outline');
    const s2 = handleCommandInput(s1.nextState!, '', d, null, 2);
    expect(s2.pushUndo).toBe(true);
    expect(s2.nextState?.name).toBe('CUTLIST');
    expect(s2.nextState?.mode).toBe('MATERIAL');
    expect(s2.nextState?.prompt).toContain('1 panel');
    const fixed = s2.docPatch!(d);
    expect(generateWoodworkingCutList(fixed).totalParts).toBe(1);
  });

  it('GEOMDOCTOR tolerances follow the drawing units (an inch drawing never closes a 0.03 in = 0.76 mm gap)', () => {
    const doc = createBlankDocument('d', 'in');
    const lid = poly(doc, [[0, 0], [12, 0], [12, 6], [0, 6], [0, 0.03]], false);
    const s0 = startCommand('GEOMDOCTOR', { ...doc, entities: [lid] }, new Set());
    expect(s0.nextState).toBeNull();
    const tiny = poly(doc, [[0, 0], [12, 0], [12, 6], [0, 6], [0, 0.001]], false);
    const s1 = startCommand('GEOMDOCTOR', { ...doc, entities: [tiny] }, new Set());
    expect(s1.nextState?.prompt).toContain('close 1 nearly-closed outline');
  });

  it('GEOMDOCTOR keeps its preview while the cursor is off the canvas', () => {
    const { doc, lid } = camKasse();
    const s0 = startCommand('GEOMDOCTOR', doc, new Set());
    const prev = computeCommandPreview(s0.nextState!, null, doc);
    expect(prev.entities.map((e) => e.id)).toEqual([lid.id]);
    expect(prev.rubberBands.length).toBeGreaterThan(0);
  });

  it('CUTLIST: a selected hole is never listed as a panel; DEFPOINTS sheet frames and kerf paths are ignored', () => {
    const { doc, gavl, hole } = camKasse();
    expect(generateWoodworkingCutList(doc, [hole.id]).rows).toHaveLength(0);
    const sel = generateWoodworkingCutList(doc, [gavl.id]);
    expect(sel.rows.map((r) => r.entityId)).toEqual([gavl.id]);
    expect(sel.rows[0].holeCount).toBe(1);
    const frame = { ...rect(doc, -100, -100, 2000, 1000), layer: 'DEFPOINTS' };
    const rep = generateWoodworkingCutList({ ...doc, entities: [frame, ...doc.entities] });
    expect(rep.rows.map((r) => r.entityId)).not.toContain(frame.id);
    expect(rep.totalParts).toBe(2);
  });

  it('KERFCOMP: a selected hole shrinks, toolpaths go on CAM_KERF, and a second run replaces instead of stacking', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const slot = rect(doc, 50, 30, 20, 20);
    const d = { ...doc, entities: [plate, slot] };
    const s0 = startCommand('KERFCOMP', d, new Set([slot.id]));
    const s1 = handleCommandInput(s0.nextState!, '3', d, null, 2);
    const d1 = s1.docPatch!(d);
    const kerf = d1.entities.filter((e) => e.layer === CAM_KERF_LAYER) as PolylineEntity[];
    expect(kerf).toHaveLength(1);
    const xs = kerf[0].vertices.map((v) => v.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(17, 6); // 20 − 3
    expect(d1.layers.some((l) => l.name === CAM_KERF_LAYER)).toBe(true);
    // Whole drawing, run twice with a different kerf: exactly one path per outline remains
    const w0 = startCommand('KERFCOMP', d1, new Set());
    const d2 = handleCommandInput(w0.nextState!, '6', d1, null, 2).docPatch!(d1);
    expect(d2.entities.filter((e) => e.layer === CAM_KERF_LAYER)).toHaveLength(2);
    // Kerf paths never become panels or holes themselves
    expect(generateWoodworkingCutList(d2).totalParts).toBe(1);
    expect(generateWoodworkingCutList(d2).rows[0].holeCount).toBe(1);
    expect(findKerfPathsFor(d2, [plate.id, slot.id]).size).toBe(2);
  });

  it('DOGBONE auto treats an island inside a hole as a part (even-odd), and the style chip toggles both ways', () => {
    const doc = createBlankDocument('d', 'mm');
    const outer = rect(doc, 0, 0, 400, 400);
    const window = rect(doc, 100, 100, 200, 200);
    const island = rect(doc, 150, 150, 100, 100);
    const d = { ...doc, entities: [outer, window, island] };
    expect(isContourInsideAnother(d, window)).toBe(true);
    expect(isContourInsideAnother(d, island)).toBe(false);
    const s0 = startCommand('DOGBONE', d, new Set([island.id]));
    const t = handleCommandInput(s0.nextState!, 'TBONE', d, null, 2);
    expect(t.nextState?.options.some((o) => o.keyword === 'DOGBONE')).toBe(true);
    const back = handleCommandInput(t.nextState!, 'DOGBONE', d, null, 2);
    expect(back.nextState?.mode).toBe('dogbone:auto');
    expect(back.nextState?.options.some((o) => o.keyword === 'TBONE')).toBe(true);
    const r = handleCommandInput(back.nextState!, '6', d, null, 2);
    expect(r.logs?.[0]).toContain('Nothing to relieve'); // island = part: square outside corners are left alone
  });

  it('CUTLIST understands fractional inch stock like Birch 3/4"', () => {
    const doc = createBlankDocument('d', 'in');
    const d = { ...doc, entities: [rect(doc, 0, 0, 24, 12)] };
    const s0 = startCommand('CUTLIST', d, new Set());
    const s1 = handleCommandInput(s0.nextState!, 'Birch 3/4"', d, null, 2);
    expect(s1.nextState?.pendingText).toBe('Birch');
    expect(s1.nextState?.numbers?.[0]).toBeCloseTo(0.75, 6);
  });
});

describe('CNC / CAM council round 2 regressions', () => {
  it('a hole exported on its own stays an Inner Cutout (whole-drawing depths): no tabs, cut inside', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const slot = rect(doc, 50, 30, 40, 40);
    const d = { ...doc, entities: [plate, slot] };
    const depthById = getContourDepths(d);
    const res = exportDocumentToGcode(d, [slot.id], { cutDepth: 6, stepDown: 6, holdingTabs: 2, units: 'mm', depthById });
    expect(res.error).toBeUndefined();
    expect(res.gcode).toContain('Inner Cutout');
    expect(res.gcode).not.toContain('Outer Profile');
    expect(res.gcode).not.toContain('Holding tab');
    // Selecting a part always brings its holes along
    expect(new Set(expandPartsWithHoles(d, [plate.id]))).toEqual(new Set([plate.id, slot.id]));
  });

  it('a 32-gon is never turned into an arc (arc fit stays within the drawn polygon)', () => {
    const doc = createBlankDocument('d', 'mm');
    const n = 32;
    const gon = poly(doc, Array.from({ length: n }, (_, i) => [100 + 50 * Math.cos((2 * Math.PI * i) / n), 100 + 50 * Math.sin((2 * Math.PI * i) / n)] as [number, number]));
    const res = exportDocumentToGcode({ ...doc, entities: [gon] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm' });
    expect(res.gcode.split('\n').filter((l) => /^G[23] /.test(l))).toHaveLength(0);
  });

  it('linuxcnc arc output declares relative arc centres (G91.1)', () => {
    const doc = createBlankDocument('d', 'mm');
    const disc = { ...makeBaseProps(doc), type: 'circle' as const, center: pt(50, 50), radius: 20 };
    const res = exportDocumentToGcode({ ...doc, entities: [disc] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', postProcessor: 'linuxcnc' });
    expect(res.gcode).toContain('G91.1');
    expect(res.gcode).toMatch(/^G[23] /m);
  });

  it('DOGBONE after KERFCOMP marks the kerf toolpath stale; a collapsed hole drops its old toolpath', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const pocket = rect(doc, 50, 30, 60, 40);
    const tiny = rect(doc, 150, 40, 4, 4);
    const d = { ...doc, entities: [plate, pocket, tiny] };
    const k0 = startCommand('KERFCOMP', d, new Set());
    const d1 = handleCommandInput(k0.nextState!, '2', d, null, 2).docPatch!(d);
    expect([...getKerfPaths(d1).values()].every((k) => k.fresh)).toBe(true);
    expect(getKerfPaths(d1).get(tiny.id)?.width).toBe(2);
    // Dog-bone the pocket → its kerf path no longer matches the outline
    const b0 = startCommand('DOGBONE', d1, new Set([pocket.id]));
    const b1 = handleCommandInput(b0.nextState!, '6', d1, null, 2);
    expect(b1.logs?.join(' ')).toContain('out of date');
    const d2 = b1.docPatch!(d1);
    expect([...getKerfPaths(d2).values()].some((k) => !k.fresh)).toBe(true);
    expect(findKerfPathsFor(d2, [pocket.id]).size).toBe(0); // stale paths are never used
    // A bigger bit collapses the 4 mm hole: its old 2 mm toolpath must not survive
    const k1 = startCommand('KERFCOMP', d2, new Set());
    const d3 = handleCommandInput(k1.nextState!, '6', d2, null, 2).docPatch!(d2);
    expect(getKerfPaths(d3).has(tiny.id)).toBe(false);
    expect(d3.entities.filter((e) => e.camKerf?.sourceId === tiny.id)).toHaveLength(0);
    expect([...getKerfPaths(d3).values()].every((k) => k.fresh && k.width === 6)).toBe(true);
  });

  it('cut-list metadata on a hole never promotes it to a panel', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const slot = { ...rect(doc, 50, 30, 40, 40), cutListMeta: {} };
    const named = { ...rect(doc, 120, 30, 40, 40), cutListMeta: { partName: 'Handle', quantity: 2 } };
    const rep = generateWoodworkingCutList({ ...doc, entities: [plate, slot, named] });
    expect(rep.totalParts).toBe(1);
    expect(rep.rows[0].holeCount).toBe(2);
  });

  it('CUTLIST → Fix keeps the selected scope (other parts in the drawing are not added)', () => {
    const doc = createBlankDocument('d', 'mm');
    const ls = [line(doc, 0, 0, 300, 0), line(doc, 300, 0, 300, 140), line(doc, 300, 140, 0, 140), line(doc, 0, 140, 0, 0)];
    const other = rect(doc, 500, 0, 100, 100);
    const d = { ...doc, entities: [...ls, other] };
    const s0 = startCommand('CUTLIST', d, new Set(ls.map((l) => l.id)));
    expect(s0.nextState?.mode).toBe('FIXOPEN');
    const s1 = handleCommandInput(s0.nextState!, 'FIX', d, null, 2);
    const s2 = handleCommandInput(s1.nextState!, '', d, null, 2);
    expect(s2.nextState?.name).toBe('CUTLIST');
    expect(s2.nextState?.prompt).toContain('1 panel');
    expect(s2.nextState?.prompt).not.toContain('2 panels');
    // …and the table can really be placed on the repaired drawing (same ids as the cut list was started with)
    const fixed = s2.docPatch!(d);
    const s3 = handleCommandInput(s2.nextState!, 'Birch 18', fixed, null, 2);
    expect(computeCommandPreview(s3.nextState!, pt(800, 0), fixed).entities).toHaveLength(1);
    const s4 = handleCommandPoint(s3.nextState!, pt(800, 0), fixed, 2);
    expect(s4.logs?.[0]).toContain('Placed cut list (1 panel');
    const tbl = s4.docPatch!(fixed).entities.at(-1) as TableEntity;
    expect(tbl.rows).toBe(2);
  });

  it('inch drawings get an inch cut-list table (G20 drawings never show mm columns)', () => {
    const doc = createBlankDocument('d', 'in');
    const d = { ...doc, entities: [rect(doc, 0, 0, 24, 12)] };
    const rep = generateWoodworkingCutList(d, undefined, { material: 'Birch', thickness: 0.75 });
    const tbl = cutListToTableEntity(rep, d, pt(0, 0));
    expect(tbl.cells[0][3]).toBe('Length (in)');
    expect(tbl.cells[1][3]).toBe('24');
    expect(tbl.cells[1][2]).toBe('0.75');
    expect(tbl.title).toContain('ft²');
  });

  it('formats the Danish table title, headings and numbers while preserving the report data', () => {
    const doc = createBlankDocument('d', 'mm');
    const d = { ...doc, entities: [rect(doc, 0, 0, 300, 200)] };
    const report = generateWoodworkingCutList(d, undefined, { material: 'Birk', thickness: 18.5 });
    const table = cutListToTableEntity(report, d, pt(0, 0), 'da');
    expect(table.title).toBe('Skæreliste — Birk 18,5 mm · 1 emne · Nettoareal 0,06 m²');
    expect(table.cells[0]).toContain('Huller');
    expect(table.cells[1][2]).toBe('18,5');
    expect(table.cells[1][8]).toBe('0,06');
    expect(report.totalAreaM2).toBe(0.06);
  });
});

describe('CNC / CAM council round 3 regressions', () => {
  const kerfAll = (d: CadDocument, w: string, sel = new Set<string>()) => {
    const s0 = startCommand('KERFCOMP', d, sel);
    return handleCommandInput(s0.nextState!, w, d, null, 2);
  };

  it('re-running the kerf on a hole now too small for the cutter removes its old toolpath', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const tiny = rect(doc, 150, 40, 4, 4);
    const d = { ...doc, entities: [plate, tiny] };
    const d1 = kerfAll(d, '2').docPatch!(d);
    expect(getKerfPaths(d1).has(tiny.id)).toBe(true);
    const r = kerfAll(d1, '6', new Set([tiny.id]));
    expect(r.logs?.[0]).toContain('removed 1 earlier kerf path');
    const d2 = r.docPatch!(d1);
    expect(getKerfPaths(d2).has(tiny.id)).toBe(false);
    expect(getKerfPaths(d2).get(plate.id)?.fresh).toBe(true);
  });

  it('a copied, moved or re-classified kerf toolpath is never trusted', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const slot = rect(doc, 50, 30, 40, 40);
    const d = { ...doc, entities: [plate, slot] };
    const d1 = kerfAll(d, '6').docPatch!(d);
    const kPlate = d1.entities.find((e) => e.camKerf?.sourceId === plate.id)!;
    // COPY part + its toolpath: both toolpaths claim the original part
    const copyPart = { ...translateEntity(plate, 300, 0), id: createId() };
    const copyKerf = { ...translateEntity(kPlate, 300, 0), id: createId() };
    const dCopy = { ...d1, entities: [...d1.entities, copyPart, copyKerf] };
    expect(getKerfPaths(dCopy).get(plate.id)?.fresh).toBe(false);
    expect(findKerfPathsFor(dCopy, [plate.id]).size).toBe(0);
    // MOVE only the toolpath
    const dMove = { ...d1, entities: d1.entities.map((e) => (e.id === kPlate.id ? translateEntity(e, 5, 0) : e)) };
    expect(getKerfPaths(dMove).get(plate.id)?.fresh).toBe(false);
    // Delete the plate: the slot is a part now, its inward toolpath is wrong
    const dNoPlate = { ...d1, entities: d1.entities.filter((e) => e.id !== plate.id) };
    expect(getKerfPaths(dNoPlate).get(slot.id)?.fresh).toBe(false);
    // Untouched drawing: both fresh
    expect([...getKerfPaths(d1).values()].every((k) => k.fresh)).toBe(true);
  });

  it('GEOMDOCTOR keeps a closed 20 × 0.03 sliver a 4-corner rectangle', () => {
    const doc = createBlankDocument('d', 'mm');
    const sliver = rect(doc, 0, 0, 20, 0.03);
    const res = runGeometryDoctor({ ...doc, entities: [sliver] }, { gapTolerance: 0.05, autoFix: true });
    const out = res.doc.entities.find((e) => e.id === sliver.id) as PolylineEntity;
    expect(out.vertices).toHaveLength(4);
  });

  it('CUTLIST counts an ellipse cut-out as a hole and never as a panel', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const oval = { ...makeBaseProps(doc), type: 'ellipse' as const, center: pt(100, 50), rx: 30, ry: 15, rotation: 0, cutListMeta: { partName: 'x' } };
    const rep = generateWoodworkingCutList({ ...doc, entities: [plate, oval] as CadDocument['entities'] });
    expect(rep.totalParts).toBe(1);
    expect(rep.rows[0].holeCount).toBe(1);
  });

  it('the G-code simulator reads G91.1 as arc-centre mode, not incremental moves', () => {
    const sim = simulateGcodeToolpath(['G21', 'G90', 'G91.1', 'G1 X10 Y10 F500', 'G1 X20 Y10'].join(String.fromCharCode(10)));
    expect(sim.bbox.maxX).toBeCloseTo(20, 6);
    expect(sim.bbox.maxY).toBeCloseTo(10, 6);
  });

  it('DOGBONE on loose lines offers a 1-click Geometry Doctor repair of exactly those lines', () => {
    const doc = createBlankDocument('d', 'mm');
    const ls = [line(doc, 0, 0, 100, 0), line(doc, 100, 0, 100, 50), line(doc, 100, 50, 0, 50), line(doc, 0, 50, 0, 0), line(doc, 0, 0, 100, 0)];
    const other = rect(doc, 300, 0, 50, 50);
    const d = { ...doc, entities: [...ls, other] };
    const s0 = startCommand('DOGBONE', d, new Set(ls.map((l) => l.id)));
    expect(s0.nextState?.options.some((o) => o.keyword === 'GEOMDOCTOR')).toBe(true);
    const s1 = handleCommandInput(s0.nextState!, 'GEOMDOCTOR', d, null, 2);
    expect(s1.nextState?.name).toBe('GEOMDOCTOR');
    expect(s1.nextState?.prompt).toContain('5 selected objects');
    expect(s1.nextState?.prompt).toContain('join loose lines into 1 closed outline');
  });
});

describe('CNC / CAM council round 4 regressions', () => {
  const circle = (doc: CadDocument, x: number, y: number, r: number) => ({ ...makeBaseProps(doc), type: 'circle' as const, center: pt(x, y), radius: r });
  const kerfAll = (d: CadDocument, w: string, sel = new Set<string>()) => {
    const s0 = startCommand('KERFCOMP', d, sel);
    return handleCommandInput(s0.nextState!, w, d, null, 2);
  };

  it('the drill cycle never drills a kerf toolpath circle and only drills holes that are the bit size', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const big = circle(doc, 50, 50, 5); // Ø10 → milled on its Ø4 kerf path
    const exact = circle(doc, 100, 50, 3); // Ø6 = the bit → drilled
    const small = circle(doc, 150, 50, 1.5); // Ø3 → never drilled at Ø6
    const d = { ...doc, entities: [plate, big, exact, small] };
    const d1 = kerfAll(d, '6').docPatch!(d);
    const kerfBig = d1.entities.find((e) => e.camKerf?.sourceId === big.id)!;
    const depthById = new Map([...getContourDepths(d1), [kerfBig.id, 1]]);
    const res = exportDocumentToGcode(d1, [kerfBig.id, exact.id, small.id], { cutDepth: 6, stepDown: 6, holdingTabs: 0, units: 'mm', toolDiameter: 6, drillCycle: 'G81', postProcessor: 'linuxcnc', depthById });
    const drills = res.gcode.split(String.fromCharCode(10)).filter((l) => /G8[13]/.test(l) && /X/.test(l));
    expect(drills).toHaveLength(1);
    expect(drills[0]).toContain('X100');
    expect(res.gcode).toContain('Inner Cutout');
  });

  it('inch drilling keeps the R plane below the initial Z (no controller alarm)', () => {
    const doc = createBlankDocument('d', 'in');
    const plate = rect(doc, 0, 0, 4, 4);
    const hole = circle(doc, 2, 2, 0.125);
    const res = exportDocumentToGcode({ ...doc, entities: [plate, hole] }, undefined, { cutDepth: 0.75, stepDown: 0.125, toolDiameter: 0.25, drillCycle: 'G83', postProcessor: 'linuxcnc' });
    const cyc = res.gcode.split(String.fromCharCode(10)).find((l) => l.startsWith('G98 G83'))!;
    const r = Number(/R(-?[0-9.]+)/.exec(cyc)![1]);
    expect(r).toBeLessThan(0.25);
    expect(Number(/Q(-?[0-9.]+)/.exec(cyc)![1])).toBeCloseTo(0.125, 6);
  });

  it('KERFCOMP right after KERFCOMP works on the selected kerf toolpaths (they stand for their outlines)', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const d = { ...doc, entities: [plate] };
    const r1 = kerfAll(d, '3');
    const d1 = r1.docPatch!(d);
    const r2 = kerfAll(d1, '6', r1.selection as Set<string>);
    expect(r2.logs?.[0]).toContain('1 outer outline');
    const d2 = r2.docPatch!(d1);
    expect(getKerfPaths(d2).get(plate.id)?.width).toBe(6);
    expect(d2.entities.filter((e) => e.camKerf)).toHaveLength(1);
  });

  it('a kerf toolpath moved to a design layer never becomes a part or a hole', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const d = { ...doc, entities: [plate] };
    const d1 = kerfAll(d, '6').docPatch!(d);
    const moved = { ...d1, entities: d1.entities.map((e) => (e.camKerf ? { ...e, layer: '0' } : e)) };
    expect(getContourDepths(moved).get(plate.id)).toBe(0);
    expect(getContourDepths(moved).size).toBe(1);
    expect(generateWoodworkingCutList(moved).totalParts).toBe(1);
    expect(generateWoodworkingCutList(moved).rows[0].holeCount).toBe(0);
  });

  it('GEOMDOCTOR Apply keeps the joined outline in the selection (the next step still sees every part)', () => {
    const doc = createBlankDocument('d', 'mm');
    const panel = rect(doc, 300, 0, 100, 100);
    const ls = [line(doc, 0, 0, 100, 0), line(doc, 100, 0, 100, 50), line(doc, 100, 50, 0, 50), line(doc, 0, 50, 0, 0)];
    const d = { ...doc, entities: [panel, ...ls] };
    const s0 = startCommand('GEOMDOCTOR', d, new Set([panel.id, ...ls.map((l) => l.id)]));
    const s1 = handleCommandInput(s0.nextState!, '', d, null, 2);
    const out = s1.docPatch!(d);
    const joined = out.entities.find((e) => e.type === 'polyline' && e.id !== panel.id)!;
    expect([...(s1.selection ?? [])].sort()).toEqual([panel.id, joined.id].sort());
  });

  it('CUTLIST measures an oval panel along its grain (length follows the grain direction)', () => {
    const doc = createBlankDocument('d', 'mm');
    const oval = { ...makeBaseProps(doc), type: 'ellipse' as const, center: pt(0, 0), rx: 20, ry: 40, rotation: 0, cutListMeta: { grainAngleDeg: 90 } };
    const rep = generateWoodworkingCutList({ ...doc, entities: [oval] as CadDocument['entities'] });
    expect(rep.rows[0].length).toBeCloseTo(80, 1);
    expect(rep.rows[0].width).toBeCloseTo(40, 1);
  });

  it('DOGBONE → repair loose lines → continues straight into DOGBONE on the joined outline', () => {
    const doc = createBlankDocument('d', 'mm');
    const ls = [line(doc, 0, 0, 100, 0), line(doc, 100, 0, 100, 50), line(doc, 100, 50, 0, 50), line(doc, 0, 50, 0, 0), line(doc, 0, 0, 100, 0)];
    const d = { ...doc, entities: ls };
    const s0 = startCommand('DOGBONE', d, new Set(ls.map((l) => l.id)));
    const s1 = handleCommandInput(s0.nextState!, 'GEOMDOCTOR', d, null, 2);
    const s2 = handleCommandInput(s1.nextState!, '', d, null, 2);
    expect(s2.pushUndo).toBe(true);
    expect(s2.nextState?.name).toBe('DOGBONE');
    expect(s2.nextState?.entityIds).toHaveLength(1);
    expect(s2.nextState?.prompt).toContain('router bit diameter');
  });
});

describe('CNC / CAM council round 5 regressions', () => {
  const circle = (doc: CadDocument, x: number, y: number, r: number) => ({ ...makeBaseProps(doc), type: 'circle' as const, center: pt(x, y), radius: r });

  it('GEOMDOCTOR never merges two panels that share a common cutting edge', () => {
    const doc = createBlankDocument('d', 'mm');
    const ls = [
      line(doc, 0, 0, 100, 0), line(doc, 100, 0, 200, 0), line(doc, 200, 0, 200, 60),
      line(doc, 200, 60, 100, 60), line(doc, 100, 60, 0, 60), line(doc, 0, 60, 0, 0),
      line(doc, 100, 0, 100, 60),
    ];
    const rep = runGeometryDoctor({ ...doc, entities: ls }, { gapTolerance: 0.05, autoFix: true });
    expect(rep.outlinesJoined).toBe(0);
    expect(rep.doc.entities.some((e) => e.type === 'polyline' && e.closed)).toBe(false);
    expect(rep.summary).toContain('shared edge between two parts');
  });

  it('KERFCOMP cuts a part with a notch exactly the bit width instead of dropping the part', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = poly(doc, [[0, 0], [200, 0], [200, 100], [96, 100], [96, 80], [90, 80], [90, 100], [0, 100]]);
    const d = { ...doc, entities: [plate] };
    const r = handleCommandInput(startCommand('KERFCOMP', d, new Set()).nextState!, '6', d, null, 2);
    expect(r.logs?.[0]).toContain('exactly the cutter width');
    const d1 = r.docPatch!(d);
    const path = getKerfPaths(d1).get(plate.id);
    expect(path?.fresh).toBe(true);
    expect(path?.width).toBe(6);
  });

  it('the drill cycle never drills a free-standing round part the size of the bit', () => {
    const doc = createBlankDocument('d', 'mm');
    const disc = circle(doc, 50, 50, 3);
    const res = exportDocumentToGcode({ ...doc, entities: [disc] }, undefined, { cutDepth: 6, stepDown: 6, holdingTabs: 0, units: 'mm', toolDiameter: 6, drillCycle: 'G81', postProcessor: 'linuxcnc' });
    expect(res.gcode.split(String.fromCharCode(10)).some((l) => /^G9[89] G81/.test(l) || /^G81/.test(l))).toBe(false);
  });

  it('CUTLIST measures circles and rotated ellipses exactly at any grain angle', () => {
    const doc = createBlankDocument('d', 'mm');
    const disc = { ...circle(doc, 0, 0, 10), cutListMeta: { grainAngleDeg: 30 } };
    const oval = { ...makeBaseProps(doc), type: 'ellipse' as const, center: pt(200, 0), rx: 40, ry: 20, rotation: Math.PI / 4 };
    const rep = generateWoodworkingCutList({ ...doc, entities: [disc, oval] as CadDocument['entities'] });
    const byId = new Map(rep.rows.map((r) => [r.entityId, r]));
    expect(byId.get(disc.id)?.length).toBeCloseTo(20, 2);
    expect(byId.get(disc.id)?.width).toBeCloseTo(20, 2);
    expect(byId.get(oval.id)?.length).toBeCloseTo(2 * Math.sqrt(1000), 1);
    expect(byId.get(oval.id)?.width).toBeCloseTo(2 * Math.sqrt(1000), 1);
  });

  it('DOGBONE on a selected kerf toolpath works on the outline it was made from', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const d = { ...doc, entities: [plate] };
    const r1 = handleCommandInput(startCommand('KERFCOMP', d, new Set()).nextState!, '6', d, null, 2);
    const d1 = r1.docPatch!(d);
    const s0 = startCommand('DOGBONE', d1, r1.selection as Set<string>);
    expect(s0.nextState?.entityIds).toEqual([plate.id]);
  });
});

describe('CNC / CAM council round 6 regressions', () => {
  const withLockedLayer = (doc: CadDocument): CadDocument => ({ ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }] });
  const kerf = (d: CadDocument, w: string, sel = new Set<string>()) => handleCommandInput(startCommand('KERFCOMP', d, sel).nextState!, w, d, null, 2);

  it('DOGBONE never edits an outline on a locked layer and says how to proceed', () => {
    const doc = withLockedLayer(createBlankDocument('d', 'mm'));
    const plate = rect(doc, 0, 0, 200, 100);
    const pocket = { ...rect(doc, 50, 30, 60, 40), layer: 'LOCKED' };
    const d = { ...doc, entities: [plate, pocket] };
    const only = startCommand('DOGBONE', d, new Set([pocket.id]));
    expect(only.nextState).toBeNull();
    expect(only.logs?.[0]).toContain('locked layer');
    const both = startCommand('DOGBONE', d, new Set([plate.id, pocket.id]));
    expect(both.nextState?.entityIds).toEqual([plate.id]);
    expect(both.logs?.[0]).toContain('locked layer');
  });

  it('an exact-fit notch keeps the part true to size; a notch narrower than the bit is still rejected', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = poly(doc, [[0, 0], [200, 0], [200, 100], [96, 100], [96, 80], [90, 80], [90, 100], [0, 100]]);
    const d = { ...doc, entities: [plate] };
    const d1 = kerf(d, '6').docPatch!(d);
    const path = d1.entities.find((e) => e.camKerf) as PolylineEntity;
    const xs = path.vertices.map((v) => v.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(206, 2); // within 0.005 mm (exact-fit clearance is 0.0006 mm)
    const narrow = poly(doc, [[0, 0], [200, 0], [200, 100], [95.98, 100], [95.98, 80], [90, 80], [90, 100], [0, 100]]);
    const r = kerf({ ...doc, entities: [narrow] }, '6');
    expect(r.logs?.[0]).toContain('narrower than');
  });

  it('GEOMDOCTOR sees a divider on a locked layer or outside the selection and does not merge across it', () => {
    const doc = withLockedLayer(createBlankDocument('d', 'mm'));
    const perim = [line(doc, 0, 0, 200, 0), line(doc, 200, 0, 200, 60), line(doc, 200, 60, 0, 60), line(doc, 0, 60, 0, 0)];
    const lockedDivider = { ...line(doc, 100, 0, 100, 60), layer: 'LOCKED' };
    const r1 = runGeometryDoctor({ ...doc, entities: [...perim, lockedDivider] }, { gapTolerance: 0.05, autoFix: true });
    expect(r1.outlinesJoined).toBe(0);
    const divider = line(doc, 100, 0, 100, 60);
    const d2 = { ...doc, entities: [...perim, divider] };
    const s0 = startCommand('GEOMDOCTOR', d2, new Set(perim.map((l) => l.id)));
    expect(s0.nextState).toBeNull();
    expect(s0.logs?.[0]).toContain('shared edge between two parts');
  });

  it('CUTLIST and CAM agree: a rectangle bridging the opening of a U-shaped panel is a separate panel', () => {
    const doc = createBlankDocument('d', 'mm');
    const u = poly(doc, [[0, 0], [100, 0], [100, 100], [70, 100], [70, 30], [30, 30], [30, 100], [0, 100]]);
    const bridge = rect(doc, 10, 60, 80, 20);
    const d = { ...doc, entities: [u, bridge] };
    expect(getContourDepths(d).get(bridge.id)).toBe(0);
    const rep = generateWoodworkingCutList(d);
    expect(rep.rows.map((r) => r.entityId).sort()).toEqual([u.id, bridge.id].sort());
  });

  it('finds kerf toolpaths that would cut into a neighbouring part', () => {
    const doc = createBlankDocument('d', 'mm');
    const a = rect(doc, 0, 0, 100, 60);
    const b = rect(doc, 100, 0, 100, 60);
    const c = rect(doc, 300, 0, 100, 60);
    const d = { ...doc, entities: [a, b, c] };
    const d1 = kerf(d, '6').docPatch!(d);
    expect(findCutterInterference(d1, [a.id, b.id, c.id]).sort()).toEqual([a.id, b.id].sort());
    const apart = { ...doc, entities: [a, { ...b, vertices: b.vertices.map((v) => ({ x: v.x + 6, y: v.y })) }] };
    const d2 = kerf(apart, '6').docPatch!(apart);
    expect(findCutterInterference(d2, [a.id, b.id])).toEqual([]);
  });
});

describe('CNC / CAM council round 7 regressions', () => {
  const circle = (doc: CadDocument, x: number, y: number, r: number) => ({ ...makeBaseProps(doc), type: 'circle' as const, center: pt(x, y), radius: r });
  const kerf = (d: CadDocument, w: string) => handleCommandInput(startCommand('KERFCOMP', d, new Set()).nextState!, w, d, null, 2);
  const NL = String.fromCharCode(10);

  it('a drawn sheet border is detected (parts inside it would be cut as holes) and DEFPOINTS fixes it', () => {
    const doc = createBlankDocument('d', 'mm');
    const sheet = rect(doc, 0, 0, 1220, 2440);
    const panel = rect(doc, 20, 20, 600, 400);
    const hole = circle(doc, 300, 200, 20);
    const d = { ...doc, entities: [sheet, panel, hole] };
    expect(findLikelySheetBorders(d)).toEqual([sheet.id]);
    const plain = { ...doc, entities: [sheet, panel] };
    // a standard sheet size (4×8 ft) with a panel inside is flagged in "All parts" too (round 8)
    expect(findLikelySheetBorders(plain)).toEqual([sheet.id]);
    expect(findLikelySheetBorders(plain, [panel.id])).toEqual([sheet.id]);
    const fixed = moveToDefpoints(plain, [sheet.id]);
    expect(getContourDepths(fixed).get(panel.id)).toBe(0);
    expect(getContourDepths(fixed).has(sheet.id)).toBe(false);
    const titled = { ...plain, layers: [...plain.layers, { ...plain.layers[0], name: 'TITLEBLOCK' }], entities: [{ ...sheet, layer: 'TITLEBLOCK' }, panel] };
    expect(getContourDepths(titled).get(panel.id)).toBe(0);
    const cl = startCommand('CUTLIST', plain, new Set([panel.id]));
    expect(cl.logs?.[0]).toContain('DEFPOINTS');
  });

  it('holding tabs leave a real bridge: each raised span is the tab width plus the bit diameter', () => {
    const doc = createBlankDocument('d', 'mm');
    const part = rect(doc, 0, 0, 100, 40);
    const res = exportDocumentToGcode({ ...doc, entities: [part] }, undefined, { cutDepth: 6, stepDown: 6, holdingTabs: 2, tabWidth: 4, tabHeight: 1.5, toolDiameter: 6, units: 'mm' });
    expect(res.error).toBeUndefined();
    let z = 5, x = 0, y = 0, tab = 0;
    for (const l of res.gcode.split(NL)) {
      const mz = /^G1 Z(-?[0-9.]+)/.exec(l);
      if (mz) { z = Number(mz[1]); continue; }
      const m = /^G[01] X(-?[0-9.]+) Y(-?[0-9.]+)/.exec(l);
      if (m) {
        const nx = Number(m[1]), ny = Number(m[2]);
        if (Math.abs(z + 4.5) < 1e-6) tab += Math.hypot(nx - x, ny - y);
        x = nx; y = ny;
      }
    }
    expect(tab).toBeGreaterThanOrEqual(2 * (4 + 6) - 1e-3);
    const tiny = exportDocumentToGcode({ ...doc, entities: [rect(doc, 0, 0, 10, 6)] }, undefined, { cutDepth: 6, stepDown: 6, holdingTabs: 4, toolDiameter: 6, units: 'mm' });
    expect(tiny.error).toContain('too small for 4 holding tab');
  });

  it('the kerf toolpath of an acute outside corner keeps half the cutter from the part (round join, no gouge)', () => {
    const doc = createBlankDocument('d', 'mm');
    const tri = poly(doc, [[0, 0], [100, -10], [100, 10]]);
    const d = { ...doc, entities: [tri] };
    const d1 = kerf(d, '6').docPatch!(d);
    const path = d1.entities.find((e) => e.camKerf) as PolylineEntity;
    const ring = samplePolyline(path.vertices, true);
    const src = [pt(0, 0), pt(100, -10), pt(100, 10)];
    const minD = Math.min(...ring.map((p) => Math.min(...src.map((a, k) => distPointToSegment(p, a, src[(k + 1) % 3])))));
    expect(minD).toBeGreaterThan(3 - 0.01);
  });

  it('G41/G42 that cannot be applied blocks the export instead of cutting on the line', () => {
    const doc = createBlankDocument('d', 'mm');
    const a = rect(doc, 20, 20, 100, 50);
    const b = rect(doc, 10, 10, 9, 20);
    const res = exportDocumentToGcode({ ...doc, entities: [a, b] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', toolDiameter: 6, cutterComp: 'G41', postProcessor: 'linuxcnc' });
    // refused (since round 10 the start moved to the longest edge, so the neighbour clearance check names the cause)
    expect(res.gcode).toBe('');
    expect(res.error).toMatch(/cannot be applied|closer than the/);
  });

  it('only holes within ±0.5 % of the bit are drilled; 5.9 / 6.1 mm holes are not', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const h59 = circle(doc, 40, 50, 2.95);
    const h60 = circle(doc, 100, 50, 3);
    const h61 = circle(doc, 160, 50, 3.05);
    const res = exportDocumentToGcode({ ...doc, entities: [plate, h59, h60, h61] }, undefined, { cutDepth: 6, stepDown: 6, holdingTabs: 0, units: 'mm', toolDiameter: 6, drillCycle: 'G81', postProcessor: 'linuxcnc' });
    const drills = res.gcode.split(NL).filter((l) => /G81/.test(l) && /X/.test(l));
    expect(drills).toHaveLength(1);
    expect(drills[0]).toContain('X100');
  });

  it('an exact-fit hole path never floods the G-code with zero-length moves', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 600, 400);
    const hole = circle(doc, 100, 100, 3);
    const d = { ...doc, entities: [plate, hole] };
    const d1 = kerf(d, '6').docPatch!(d);
    const k = d1.entities.find((e) => e.camKerf?.sourceId === hole.id)!;
    const res = exportDocumentToGcode(d1, [k.id], { cutDepth: 18, stepDown: 3, holdingTabs: 0, units: 'mm', toolDiameter: 6, depthById: new Map([[k.id, 1]]) });
    const lines = res.gcode.split(NL);
    expect(lines.filter((l) => /^G1 X100(\.0+)? Y100(\.0+)? /.test(l)).length).toBeLessThanOrEqual(6);
    for (let i = 1; i < lines.length; i++) if (/^G1 X/.test(lines[i])) expect(lines[i]).not.toBe(lines[i - 1]);
  });

  it('GEOMDOCTOR does not join across a (locked) divider that runs past the outline', () => {
    const doc = { ...createBlankDocument('d', 'mm') };
    const d0 = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }] };
    const perim = [line(d0, 0, 0, 200, 0), line(d0, 200, 0, 200, 60), line(d0, 200, 60, 0, 60), line(d0, 0, 60, 0, 0)];
    const divider = { ...line(d0, 100, -1, 100, 61), layer: 'LOCKED' };
    const rep = runGeometryDoctor({ ...d0, entities: [...perim, divider] }, { gapTolerance: 0.05, autoFix: true });
    expect(rep.outlinesJoined).toBe(0);
  });

  it('CUTLIST uses the CAM contour tree: same parts and holes, touching-ends polylines are panels', () => {
    const doc = createBlankDocument('d', 'mm');
    const big = circle(doc, 0, 0, 1000);
    const a = (5.625 * Math.PI) / 180;
    const pin = circle(doc, 997 * Math.cos(a), 997 * Math.sin(a), 1.6);
    const openRect = poly(doc, [[3000, 0], [3100, 0], [3100, 50], [3000, 50], [3000, 0]], false);
    const d = { ...doc, entities: [big, pin, openRect] };
    const depths = getContourDepths(d);
    const rep = generateWoodworkingCutList(d);
    const camParts = [...depths].filter(([, k]) => k % 2 === 0).map(([id]) => id).sort();
    expect(rep.rows.map((r) => r.entityId).sort()).toEqual(camParts);
    expect(rep.skippedOpenIds).not.toContain(openRect.id);
  });
});

describe('G-code arcs (G2/G3)', () => {
  const radiusMismatch = (gcode: string) => {
    let x = 0, y = 0, worst = 0, arcs = 0;
    for (const raw of gcode.split('\n')) {
      const ln = raw.replace(/;.*$/, '').trim();
      const X = /X(-?[\d.]+)/.exec(ln), Y = /Y(-?[\d.]+)/.exec(ln);
      const nx = X ? Number(X[1]) : x, ny = Y ? Number(Y[1]) : y;
      if (/^G[23] /.test(ln)) {
        arcs++;
        const I = Number(/I(-?[\d.]+)/.exec(ln)![1]), J = Number(/J(-?[\d.]+)/.exec(ln)![1]);
        const cx = x + I, cy = y + J;
        worst = Math.max(worst, Math.abs(Math.hypot(x - cx, y - cy) - Math.hypot(nx - cx, ny - cy)));
      }
      x = nx; y = ny;
    }
    return { arcs, worst };
  };

  it('writes circles and dog-boned corners as G2/G3 arcs with consistent radii (GRBL-safe)', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const bolt = { ...makeBaseProps(doc), type: 'circle' as const, center: pt(40, 50), radius: 10 };
    const d = { ...doc, entities: [plate, bolt] };
    const res = exportDocumentToGcode(d, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm' });
    expect(res.error).toBeUndefined();
    const { arcs, worst } = radiusMismatch(res.gcode);
    expect(arcs).toBeGreaterThanOrEqual(2);
    expect(worst).toBeLessThan(0.002);
    expect(res.gcode.split('\n').filter((l) => l.startsWith('G1 X')).length).toBeLessThan(12);
    const plain = exportDocumentToGcode(d, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', arcs: false });
    expect(radiusMismatch(plain.gcode).arcs).toBe(0);
    // Simulation of the arc file covers the full circle
    const sim = simulateGcodeToolpath(res.gcode);
    expect(sim.bbox.minX).toBeLessThanOrEqual(0.001);
    expect(sim.totalCutDistance).toBeGreaterThan(2 * (200 + 100) + 2 * Math.PI * 10 - 1);
  });

  it('keeps arcs exact with holding tabs and in inch output (G20)', () => {
    const doc = createBlankDocument('d', 'in');
    const disc = { ...makeBaseProps(doc), type: 'circle' as const, center: pt(5, 5), radius: 3 };
    const res = exportDocumentToGcode({ ...doc, entities: [disc] }, undefined, { cutDepth: 0.25, stepDown: 0.125, holdingTabs: 2 });
    expect(res.error).toBeUndefined();
    expect(res.gcode).toContain('G20');
    const { arcs, worst } = radiusMismatch(res.gcode);
    expect(arcs).toBeGreaterThan(0);
    expect(worst).toBeLessThan(0.0002);
    expect(res.gcode).toContain('Holding tab');
  });

  it('a dog-boned pocket exports with G2/G3 reliefs, consistent radii and no zero-radius arcs', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 200, 100);
    const pocket = rect(doc, 50, 30, 60, 40);
    const d = { ...doc, entities: [plate, pocket] };
    const b0 = startCommand('DOGBONE', d, new Set([pocket.id]));
    const d1 = handleCommandInput(b0.nextState!, '6', d, null, 2).docPatch!(d);
    const res = exportDocumentToGcode(d1, undefined, { cutDepth: 6, stepDown: 6, holdingTabs: 0, units: 'mm' });
    expect(res.error).toBeUndefined();
    const { arcs, worst } = radiusMismatch(res.gcode);
    expect(arcs).toBeGreaterThanOrEqual(4);
    expect(worst).toBeLessThan(0.002);
    expect(res.gcode).not.toMatch(/^G[23] .*I-?0\.0+ J-?0\.0+\b/m);
  });
});

describe('CNC / CAM council round 8 regressions', () => {
  const B = Math.tan(Math.PI / 8);
  /** CCW rounded rectangle (quarter-circle corners of radius r) as a bulged polyline. */
  const roundedRect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number, r: number): PolylineEntity => ({
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: x0 + r, y: y0 }, { x: x1 - r, y: y0, bulge: B },
      { x: x1, y: y0 + r }, { x: x1, y: y1 - r, bulge: B },
      { x: x1 - r, y: y1 }, { x: x0 + r, y: y1, bulge: B },
      { x: x0, y: y1 - r }, { x: x0, y: y0 + r, bulge: B },
    ],
  });
  /** Smallest distance from the written toolpath (arcs sampled finely) to the source outline. */
  const fine = (vs: readonly PolylineVertex[]) =>
    decomposePolyline(vs, true).flatMap((pc) => (pc.kind === 'line' ? [pc.p1] : sampleArc(pc.arc, 720).slice(0, -1)));
  const clearance = (path: PolylineEntity, src: PolylineEntity) => {
    const ring = fine(path.vertices);
    const s = fine(src.vertices);
    let best = Infinity;
    for (const p of ring) for (let k = 0; k < s.length; k++) best = Math.min(best, distPointToSegment(p, s[k], s[(k + 1) % s.length]));
    return best;
  };

  it('a hole with corner fillets smaller than the bit gets a toolpath (corners at the bit radius, no gouge)', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 300, 200);
    const d = { ...doc, entities: [plate] as CadDocument['entities'] };
    for (const r of [1, 2, 3]) {
      const hole = roundedRect(doc, 50, 50, 150, 110, r);
      const dd = { ...d, entities: [plate, hole] };
      const plan = planKerfToolpaths(dd, [hole.id], 6);
      expect(plan.result.collapsedIds).toEqual([]);
      const path = plan.result.createdEntities[0] as PolylineEntity;
      expect(clearance(path, hole)).toBeGreaterThan(3 * (1 - 2e-3));
      if (r < 3) expect(plan.result.roundedIds).toEqual([hole.id]);
    }
  });

  it('an L-shaped part with a 2 mm inside fillet gets a toolpath around it without gouging', () => {
    const doc = createBlankDocument('d', 'mm');
    const L: PolylineEntity = {
      ...makeBaseProps(doc), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 42, y: 40, bulge: -B }, { x: 40, y: 42 }, { x: 40, y: 100 }, { x: 0, y: 100 }],
    };
    const plan = planKerfToolpaths({ ...doc, entities: [L] }, [L.id], 6);
    expect(plan.result.collapsedIds).toEqual([]);
    const path = plan.result.createdEntities[0] as PolylineEntity;
    expect(clearance(path, L)).toBeGreaterThan(3 * (1 - 2e-3));
  });

  it('a V-notch narrower than the bit never gives a gouging toolpath', () => {
    const doc = createBlankDocument('d', 'mm');
    const part = poly(doc, [[0, 0], [100, 0], [100, 60], [52.75, 60], [45, 50], [47.25, 60], [0, 60]]);
    const plan = planKerfToolpaths({ ...doc, entities: [part] }, [part.id], 6);
    for (const e of plan.result.createdEntities) expect(clearance(e as PolylineEntity, part)).toBeGreaterThan(3 * (1 - 2e-3));
    const wide = poly(doc, [[0, 0], [100, 0], [100, 60], [60, 60], [50, 30], [40, 60], [0, 60]]);
    const p2 = planKerfToolpaths({ ...doc, entities: [wide] }, [wide.id], 6);
    expect(p2.result.collapsedIds).toEqual([]);
    expect(clearance(p2.result.createdEntities[0] as PolylineEntity, wide)).toBeGreaterThan(3 * (1 - 2e-3));
  });

  it('a long slot narrower than the bit is refused, not silently skipped', () => {
    const doc = createBlankDocument('d', 'mm');
    const part = poly(doc, [[0, 0], [100, 0], [100, 60], [52, 60], [52, 10], [48, 10], [48, 60], [0, 60]]);
    const plan = planKerfToolpaths({ ...doc, entities: [part] }, [part.id], 6);
    expect(plan.result.collapsedIds).toEqual([part.id]);
    expect(plan.result.createdEntities).toHaveLength(0);
  });
});

describe('CNC / CAM council round 8 regressions (borders, layers, comp, tabs)', () => {
  const NL = String.fromCharCode(10);
  const circle = (doc: CadDocument, x: number, y: number, r: number) => ({ ...makeBaseProps(doc), type: 'circle' as const, center: pt(x, y), radius: r });

  it('sheet borders: panels without holes are flagged in "All parts"; a part\'s own small holes are not', () => {
    const doc = createBlankDocument('d', 'mm');
    const sheet = rect(doc, 0, 0, 2000, 1000);
    const a = rect(doc, 20, 20, 800, 600);
    const b = rect(doc, 900, 20, 800, 600);
    expect(findLikelySheetBorders({ ...doc, entities: [sheet, a, b] })).toEqual([sheet.id]);
    // a cabinet side with two small holes is a part, also when only its holes are selected
    const side = rect(doc, 0, 0, 600, 400);
    const h1 = circle(doc, 50, 50, 4);
    const h2 = circle(doc, 550, 50, 4);
    const d2 = { ...doc, entities: [side, h1, h2] };
    expect(findLikelySheetBorders(d2)).toEqual([]);
    expect(findLikelySheetBorders(d2, [h1.id, h2.id])).toEqual([]);
    // with a scope only the outline around the scope is considered
    const far = rect(doc, 5000, 0, 1220, 2440);
    const inFar = rect(doc, 5100, 100, 500, 500);
    expect(findLikelySheetBorders({ ...doc, entities: [side, h1, h2, far, inFar] }, [side.id])).toEqual([]);
  });

  it('parts on FRAME / STOCK / SHEET layers are parts; reference layers are reported', () => {
    const doc = createBlankDocument('d', 'mm');
    const layers = [...doc.layers, ...['FRAME', 'STOCK', 'SHEET', 'CONSTRUCTION'].map((name) => ({ ...doc.layers[0], name }))];
    const f = { ...rect(doc, 0, 0, 100, 50), layer: 'FRAME' };
    const s = { ...rect(doc, 200, 0, 100, 50), layer: 'STOCK' };
    const c = { ...rect(doc, 400, 0, 100, 50), layer: 'CONSTRUCTION' };
    const d = { ...doc, layers, entities: [f, s, c] };
    const depths = getContourDepths(d);
    expect(depths.get(f.id)).toBe(0);
    expect(depths.get(s.id)).toBe(0);
    expect(depths.has(c.id)).toBe(false);
    expect(referenceLayerOutlines(d)).toEqual([{ layer: 'CONSTRUCTION', count: 1 }]);
  });

  it('moveToDefpoints reuses an existing defpoints layer and leaves locked borders alone', () => {
    const doc = createBlankDocument('d', 'mm');
    const base = doc.layers.filter((l) => l.name.toUpperCase() !== 'DEFPOINTS');
    const layers = [...base, { ...doc.layers[0], name: 'Defpoints', printable: false }, { ...doc.layers[0], name: 'LOCKED', locked: true }];
    const a = rect(doc, 0, 0, 10, 10);
    const b = { ...rect(doc, 20, 0, 10, 10), layer: 'LOCKED' };
    const out = moveToDefpoints({ ...doc, layers, entities: [a, b] }, [a.id, b.id]);
    expect(out.layers.filter((l) => l.name.toUpperCase() === 'DEFPOINTS')).toHaveLength(1);
    expect(out.entities.find((e) => e.id === a.id)!.layer).toBe('Defpoints');
    expect(out.entities.find((e) => e.id === b.id)!.layer).toBe('LOCKED');
  });

  it('G41/G42 entry and G40 exit moves are longer than the cutter diameter', () => {
    const doc = createBlankDocument('d', 'mm');
    const part = rect(doc, 20, 20, 100, 50);
    const res = exportDocumentToGcode({ ...doc, entities: [part] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', toolDiameter: 6, cutterComp: 'G41', postProcessor: 'linuxcnc' });
    expect(res.error).toBeUndefined();
    const lines = res.gcode.split(NL);
    const xy = (l: string) => { const m = /X(-?[0-9.]+) Y(-?[0-9.]+)/.exec(l)!; return pt(Number(m[1]), Number(m[2])); };
    const exitIdx = lines.findIndex((l) => l.startsWith('G40 G1'));
    expect(exitIdx).toBeGreaterThan(0);
    let k = exitIdx - 1;
    while (!/X-?[0-9.]+ Y/.test(lines[k])) k--;
    expect(Math.hypot(xy(lines[exitIdx]).x - xy(lines[k]).x, xy(lines[exitIdx]).y - xy(lines[k]).y)).toBeGreaterThan(6);
  });

  it('a full-depth open path next to a holding tab blocks the export (it would sever the tab)', () => {
    const doc = createBlankDocument('d', 'mm');
    const part = rect(doc, 0, 0, 100, 40);
    const opts = { cutDepth: 6, stepDown: 6, holdingTabs: 2, tabWidth: 4, tabHeight: 1.5, toolDiameter: 6, units: 'mm' as const };
    const alone = exportDocumentToGcode({ ...doc, entities: [part] }, undefined, opts);
    expect(alone.error).toBeUndefined();
    // find a tab span and run an open cut 4 mm beside it (closer than the 6 mm bit)
    let z = 5, x = 0, y = 0;
    let tab: [number, number, number, number] | null = null;
    for (const l of alone.gcode.split(NL)) {
      const mz = /^G1 Z(-?[0-9.]+)/.exec(l);
      if (mz) { z = Number(mz[1]); continue; }
      const m = /^G[01] X(-?[0-9.]+) Y(-?[0-9.]+)/.exec(l);
      if (m) {
        const nx = Number(m[1]), ny = Number(m[2]);
        if (!tab && Math.abs(z + 4.5) < 1e-6) tab = [x, y, nx, ny];
        x = nx; y = ny;
      }
    }
    expect(tab).not.toBeNull();
    const [x1, y1, x2, y2] = tab!;
    const horiz = Math.abs(y2 - y1) < 1e-6;
    const cut = horiz ? line(doc, x1, y1 - 4, x2, y1 - 4) : line(doc, x1 - 4, y1, x1 - 4, y2);
    const res = exportDocumentToGcode({ ...doc, entities: [part, cut] }, undefined, opts);
    expect(res.error).toContain('Holding tabs');
    const farCut = horiz ? line(doc, x1, y1 - 40, x2, y1 - 40) : line(doc, x1 - 40, y1, x1 - 40, y2);
    expect(exportDocumentToGcode({ ...doc, entities: [part, farCut] }, undefined, opts).error).toBeUndefined();
  });

  it('CUTLIST measures a 2-vertex bulged closed polyline (a round disc) like CAM does', () => {
    const doc = createBlankDocument('d', 'mm');
    const disc: PolylineEntity = { ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 100, y: 0, bulge: 1 }] };
    const rep = generateWoodworkingCutList({ ...doc, entities: [disc] });
    expect(rep.rows).toHaveLength(1);
    expect(Math.max(rep.rows[0].length, rep.rows[0].width)).toBeCloseTo(100, 0);
  });

  it('GEOMDOCTOR is not blocked by a dimension / DEFPOINTS line touching the loop', () => {
    const doc = createBlankDocument('d', 'mm');
    const d0 = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'DEFPOINTS', printable: false }] };
    const perim = [line(d0, 0, 0, 200, 0), line(d0, 200, 0, 200, 60), line(d0, 200, 60, 0, 60), line(d0, 0, 60, 0, 0)];
    const ref = { ...line(d0, 100, 0, 100, -30), layer: 'DEFPOINTS' };
    const rep = runGeometryDoctor({ ...d0, entities: [...perim, ref] }, { gapTolerance: 0.05, autoFix: true });
    expect(rep.outlinesJoined).toBe(1);
  });
});

describe('CNC / CAM council round 9 regressions', () => {
  const NL = String.fromCharCode(10);
  const circle = (doc: CadDocument, x: number, y: number, r: number) => ({ ...makeBaseProps(doc), type: 'circle' as const, center: pt(x, y), radius: r });
  const fine = (vs: readonly PolylineVertex[]) =>
    decomposePolyline(vs, true).flatMap((pc) => (pc.kind === 'line' ? [pc.p1] : sampleArc(pc.arc, 720).slice(0, -1)));
  const clearance = (path: PolylineEntity, src: readonly PolylineVertex[] | Array<{ x: number; y: number }>) => {
    const ring = fine(path.vertices);
    const s = fine(src as PolylineVertex[]);
    let best = Infinity;
    for (const p of ring) for (let k = 0; k < s.length; k++) best = Math.min(best, distPointToSegment(p, s[k], s[(k + 1) % s.length]));
    return best;
  };

  it('a tenon shoulder or an import jog shallower than the bit radius still gets a toolpath (part and hole)', () => {
    const doc = createBlankDocument('d', 'mm');
    for (const [pts, bit] of [
      [[[0, 0], [400, 0], [400, 2], [420, 2], [420, 198], [400, 198], [400, 200], [0, 200]], 6],
      [[[0, 0], [400, 0], [400, 3], [420, 3], [420, 197], [400, 197], [400, 200], [0, 200]], 6.35],
      [[[0, 0], [200, 0], [200, 100], [100, 100], [100, 100.01], [0, 100.01]], 6],
    ] as Array<[Array<[number, number]>, number]>) {
      const part = poly(doc, pts);
      const plan = planKerfToolpaths({ ...doc, entities: [part] }, [part.id], bit);
      expect(plan.result.collapsedIds).toEqual([]);
      expect(clearance(plan.result.createdEntities[0] as PolylineEntity, part.vertices)).toBeGreaterThan((bit / 2) * (1 - 2e-3));
    }
    const plate = rect(doc, -100, -100, 500, 400);
    const hole = poly(doc, [[0, 0], [200, 0], [200, 100], [100, 100], [100, 100.05], [0, 100.05]]);
    const plan = planKerfToolpaths({ ...doc, entities: [plate, hole] }, [hole.id], 6);
    expect(plan.result.collapsedIds).toEqual([]);
    expect(clearance(plan.result.createdEntities[0] as PolylineEntity, hole.vertices)).toBeGreaterThan(3 * (1 - 2e-3));
  });

  it('a big ellipse kerf path keeps half the bit from the real curve (tolerance sampling)', () => {
    const doc = createBlankDocument('d', 'mm');
    const el = { ...makeBaseProps(doc), type: 'ellipse' as const, center: pt(0, 0), rx: 500, ry: 400, rotation: 0 };
    const plan = planKerfToolpaths({ ...doc, entities: [el] }, [el.id], 6);
    const path = plan.result.createdEntities[0] as PolylineEntity;
    let worst = Infinity;
    const ring = fine(path.vertices);
    // distance to the true ellipse: sample it very densely
    const ell: Array<{ x: number; y: number }> = [];
    for (let k = 0; k < 20000; k++) ell.push({ x: 500 * Math.cos((2 * Math.PI * k) / 20000), y: 400 * Math.sin((2 * Math.PI * k) / 20000) });
    for (let k = 0; k < ring.length; k += 3) {
      const p = ring[k];
      for (const q of ell) worst = Math.min(worst, Math.hypot(p.x - q.x, p.y - q.y));
    }
    expect(worst).toBeGreaterThan(3 - 0.02);
  });

  it('G41: the comp-off plunge never gouges a small hole; too-small holes are refused with guidance', () => {
    const doc = createBlankDocument('d', 'mm');
    for (const dia of [7, 8, 9, 10, 12]) {
      const plate = rect(doc, 0, 0, 100, 60);
      const hole = circle(doc, 50, 30, dia / 2);
      const res = exportDocumentToGcode({ ...doc, entities: [plate, hole] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', toolDiameter: 6, cutterComp: 'G41', postProcessor: 'linuxcnc' });
      if (res.error) {
        expect(res.error).toContain('step 3 kerf toolpaths');
        continue;
      }
      // every comp-off position (the G0 before G41 and the G40 return) clears the hole wall by the tool radius
      for (const l of res.gcode.split(NL).filter((x) => /^G40 G1 X/.test(x))) {
        const m = /X(-?[0-9.]+) Y(-?[0-9.]+)/.exec(l)!;
        const dc = Math.hypot(Number(m[1]) - 50, Number(m[2]) - 30);
        const inHole = dc < dia / 2;
        if (inHole) expect(dia / 2 - dc).toBeGreaterThanOrEqual(3 - 1e-3);
      }
    }
  });

  it('G41: parts closer than the bit diameter are refused (the compensated cutter would cut the neighbour)', () => {
    const doc = createBlankDocument('d', 'mm');
    const a = rect(doc, 0, 0, 100, 40);
    const b = rect(doc, 104, -20, 100, 40);
    const res = exportDocumentToGcode({ ...doc, entities: [a, b] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', toolDiameter: 6, cutterComp: 'G41', postProcessor: 'linuxcnc' });
    expect(res.error).toMatch(/closer than the .*bit|cannot be applied/);
    const far = rect(doc, 120, -20, 100, 40);
    expect(exportDocumentToGcode({ ...doc, entities: [a, far] }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm', toolDiameter: 6, cutterComp: 'G41', postProcessor: 'linuxcnc' }).error).toBeUndefined();
  });

  it('a drill point on a holding tab blocks the export (one profile is enough)', () => {
    const doc = createBlankDocument('d', 'mm');
    const part = rect(doc, 0, 0, 100, 40);
    const opts = { cutDepth: 6, stepDown: 6, holdingTabs: 2, tabWidth: 4, tabHeight: 1.5, toolDiameter: 6, units: 'mm' as const, drillCycle: 'G81' as const, postProcessor: 'linuxcnc' as const };
    const alone = exportDocumentToGcode({ ...doc, entities: [part] }, undefined, opts);
    let z = 5, x = 0, y = 0;
    let mid: { x: number; y: number } | null = null;
    for (const l of alone.gcode.split(NL)) {
      const mz = /^G1 Z(-?[0-9.]+)/.exec(l);
      if (mz) { z = Number(mz[1]); continue; }
      const m = /^G[01] X(-?[0-9.]+) Y(-?[0-9.]+)/.exec(l);
      if (m) {
        const nx = Number(m[1]), ny = Number(m[2]);
        if (!mid && Math.abs(z + 4.5) < 1e-6) mid = { x: (x + nx) / 2, y: (y + ny) / 2 };
        x = nx; y = ny;
      }
    }
    const drill = { ...makeBaseProps(doc), type: 'point' as const, position: pt(mid!.x, mid!.y) };
    expect(exportDocumentToGcode({ ...doc, entities: [part, drill] }, undefined, opts).error).toContain('drilled through');
    const away = { ...makeBaseProps(doc), type: 'point' as const, position: pt(50, 20) };
    expect(exportDocumentToGcode({ ...doc, entities: [part, away] }, undefined, opts).error).toBeUndefined();
  });

  it('GEOMDOCTOR never joins a CONSTRUCTION edge into a part, nor deletes part edges lying on a DEFPOINTS border', () => {
    const doc = createBlankDocument('d', 'mm');
    const d0 = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'CONSTRUCTION' }] };
    const three = [line(d0, 0, 0, 100, 0), line(d0, 100, 0, 100, 40), line(d0, 0, 40, 0, 0)];
    const top = { ...line(d0, 100, 40, 0, 40), layer: 'CONSTRUCTION' };
    const rep = runGeometryDoctor({ ...d0, entities: [...three, top] }, { gapTolerance: 0.05, autoFix: true });
    expect(rep.outlinesJoined).toBe(0);
    const sheet = { ...rect(d0, 0, 0, 1220, 2440), layer: 'DEFPOINTS' };
    const panel = [line(d0, 0, 0, 300, 0), line(d0, 300, 0, 300, 200), line(d0, 300, 200, 0, 200), line(d0, 0, 200, 0, 0)];
    const rep2 = runGeometryDoctor({ ...d0, entities: [sheet, ...panel] }, { gapTolerance: 0.05, autoFix: true });
    expect(rep2.duplicatesRemoved).toBe(0);
    expect(rep2.outlinesJoined).toBe(1);
  });

  it('a small offcut border with panels is still flagged (round 10: a missed border undersizes parts; the UI only asks)', () => {
    const doc = createBlankDocument('d', 'mm');
    const offcut = rect(doc, 0, 0, 900, 600);
    const p1 = rect(doc, 20, 20, 400, 250);
    const p2 = rect(doc, 450, 20, 400, 250);
    expect(findLikelySheetBorders({ ...doc, entities: [offcut, p1, p2] })).toEqual([offcut.id]);
    // a part with small holes is never flagged
    const side = rect(doc, 0, 0, 600, 400);
    expect(findLikelySheetBorders({ ...doc, entities: [side, circle(doc, 50, 50, 4), circle(doc, 550, 50, 4)] })).toEqual([]);
  });
});

describe('CNC / CAM council round 10 regressions', () => {
  const circle = (doc: CadDocument, x: number, y: number, r: number) => ({ ...makeBaseProps(doc), type: 'circle' as const, center: pt(x, y), radius: r });
  const g41 = { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm' as const, toolDiameter: 6, cutterComp: 'G41' as const, postProcessor: 'linuxcnc' as const };

  it('GEOMDOCTOR never deletes a part that lies on top of a CONSTRUCTION outline', () => {
    const doc = createBlankDocument('d', 'mm');
    const d0 = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'CONSTRUCTION' }] };
    const ref = { ...rect(d0, 0, 0, 100, 40), layer: 'CONSTRUCTION' };
    const part = poly(d0, [[0, 0], [100, 0], [100, 40], [0, 40], [0, 0]], false);
    const rep = runGeometryDoctor({ ...d0, entities: [ref, part] }, { gapTolerance: 0.05, autoFix: true });
    const out = rep.doc!.entities;
    expect(out.some((e) => e.layer !== 'CONSTRUCTION' && e.type === 'polyline')).toBe(true);
    expect(out.some((e) => e.layer === 'CONSTRUCTION')).toBe(true);
  });

  it('a hole close to a big round edge is a hole (CAM-precision contour tree)', () => {
    const doc = createBlankDocument('d', 'mm');
    const big = circle(doc, 0, 0, 500);
    const hole = circle(doc, 496.0018, 24.367, 3);
    expect(getContourDepths({ ...doc, entities: [big, hole] }).get(hole.id)).toBe(1);
  });

  it('G41: a rectangular hole gets compensated (start mid-edge), a corner start no longer blocks it', () => {
    const doc = createBlankDocument('d', 'mm');
    const plate = rect(doc, 0, 0, 300, 200);
    const hole = rect(doc, 100, 75, 100, 50);
    const res = exportDocumentToGcode({ ...doc, entities: [plate, hole] }, undefined, g41);
    expect(res.error).toBeUndefined();
    expect(res.gcode).toContain('G41');
  });

  it('G41: a neighbour outside the selection is still protected', () => {
    const doc = createBlankDocument('d', 'mm');
    const a = rect(doc, 0, 0, 100, 40);
    const b = rect(doc, 104, -20, 100, 40);
    const res = exportDocumentToGcode({ ...doc, entities: [a, b] }, [a.id], g41);
    expect(res.error).toMatch(/outside the selection|closer than|cannot be applied/);
  });

  it('G41 + tabs: the tab check measures where the compensated cutter really runs', () => {
    const doc = createBlankDocument('d', 'mm');
    const a = rect(doc, 0, 0, 100, 50);
    const b = rect(doc, 108, 0, 100, 50);
    const tabs = { ...g41, cutDepth: 6, stepDown: 6, holdingTabs: 2, tabWidth: 4, tabHeight: 1.5 };
    // 8 mm apart: the drawn lines clear the bit, but the compensated cutters run only 2 mm apart over the tabs
    expect(exportDocumentToGcode({ ...doc, entities: [a, b] }, undefined, tabs).error).toContain('Holding tabs');
    expect(exportDocumentToGcode({ ...doc, entities: [a, b] }, undefined, { ...tabs, cutterComp: 'none' as const }).error).toBeUndefined();
    // a hole 5 mm inside the wall: the cutters run 11 mm apart → fine
    const part = rect(doc, 0, 0, 200, 100);
    const hole = rect(doc, 40, 20, 120, 75);
    expect(exportDocumentToGcode({ ...doc, entities: [part, hole] }, undefined, tabs).error).toBeUndefined();
  });

  it('the laser SVG cut file keeps big arcs within the CAM chord tolerance', () => {
    const doc = createBlankDocument('d', 'mm');
    const dShape: PolylineEntity = { ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 1000, y: 0 }] };
    const [out] = densifyCurvesForCutFile(doc, [dShape]) as PolylineEntity[];
    expect(out.vertices.every((v) => !v.bulge)).toBe(true);
    const vs = out.vertices;
    let worst = 0;
    for (let k = 0; k + 1 < vs.length; k++) {
      const mx = (vs[k].x + vs[k + 1].x) / 2, my = (vs[k].y + vs[k + 1].y) / 2;
      if (Math.abs(vs[k].y) < 1e-9 && Math.abs(vs[k + 1].y) < 1e-9) continue;
      worst = Math.max(worst, 500 - Math.hypot(mx - 500, my));
    }
    expect(worst).toBeLessThan(0.005);
  });
});

describe('CAM geometry and preview fidelity', () => {
  it.each([['mm', 1], ['m', 1000], ['ft', 304.8]] as const)(
    'classifies the same physical endpoint gap in %s drawings',
    (units, scale) => {
      const doc = createBlankDocument('part', units);
      const outline = poly(doc, [[0, 0], [100 / scale, 0], [100 / scale, 50 / scale], [0, 50 / scale], [0, 0.2 / scale]], false);
      const job = { ...doc, entities: [outline] };
      expect(getContourDepths(job).has(outline.id)).toBe(false);
      expect(generateWoodworkingCutList(job).rows).toHaveLength(0);
      expect(planKerfToolpaths(job, undefined, 3 / scale).result.createdIds).toHaveLength(0);
      const output = exportDocumentToGcode(job, [outline.id], { units: 'mm', cutDepth: 3, stepDown: 3 });
      expect(output.error).toBeUndefined();
      const cuts = simulateGcodeToolpath(output.gcode).segments.filter((seg) => seg.kind === 'cut');
      expect(cuts.at(-1)?.to).toEqual({ x: 0, y: 0.2 });

      const closed = { ...outline, vertices: [...outline.vertices.slice(0, -1), { x: 0, y: 0.0005 / scale }] };
      expect(getContourDepths({ ...job, entities: [closed] }).get(outline.id)).toBe(0);
    },
  );

  it.each([['mm', 1], ['m', 1000]] as const)('exports an open ellipse within 0.002 mm in a %s drawing', (units, scale) => {
    const doc = createBlankDocument('ellipse', units);
    const arc = {
      ...makeBaseProps(doc), type: 'ellipse' as const, center: pt(1900 / scale, -600 / scale),
      rx: 500 / scale, ry: 500 / scale, rotation: 0, startAngle: 0, endAngle: Math.PI,
    };
    const job = { ...doc, entities: [arc] };
    const entities = densifyCurvesForCutFile(job, [arc]);
    const svg = exportDocumentToSvg({ ...job, entities }, { theme: 'light', background: false, minCoordinateDecimals: 8 });
    const path = svg.match(/<path d="([^"]+)"/)?.[1] ?? '';
    expect(path).not.toContain(' Z');
    const points = [...path.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => pt(Number(x) * scale, -Number(y) * scale));
    expect(points[0]).toEqual(pt(2400, -600));
    expect(points.at(-1)).toEqual(pt(1400, -600));
    expect(points.length).toBeGreaterThan(500);
    const sagitta = points.slice(1).map((p, i) => Math.abs(500 - Math.hypot((p.x + points[i].x) / 2 - 1900, (p.y + points[i].y) / 2 + 600)));
    expect(Math.max(...sagitta)).toBeLessThan(0.002);
    const output = exportDocumentToGcode(job, [arc.id], { units: 'mm', cutDepth: 1, stepDown: 1, arcs: true });
    expect(output.error).toBeUndefined();
    expect(output.gcode).toMatch(/^G[23] /m);
  });

  it.each([
    ['grbl', 'G81'],
    ['grbl', 'G83'],
    ['marlin', 'G83'],
    ['linuxcnc', 'G83'],
  ] as const)('counts each bore hole once for %s / %s', (postProcessor, drillCycle) => {
    const doc = createBlankDocument('drill', 'mm');
    const holes = [pt(15, 20), pt(30, 45)].map((position) => ({ ...makeBaseProps(doc), type: 'point' as const, position }));
    const output = exportDocumentToGcode({ ...doc, entities: holes }, undefined, {
      cutDepth: 3, stepDown: 1, postProcessor, drillCycle, peckDepth: 1,
    });
    expect(output.error).toBeUndefined();
    const simulation = simulateGcodeToolpath(output.gcode);
    expect(simulation.drillCount).toBe(2);
    expect(simulation.segments.filter((seg) => seg.kind === 'drill').map((seg) => seg.to)).toEqual(holes.map((hole) => hole.position));
  });

  it('Geometry Doctor preserves degenerate references and exact-fit kerf paths', () => {
    const doc = createBlankDocument('references', 'm');
    const panel = rect(doc, 0, 0, 0.1, 0.05);
    const hole = { ...makeBaseProps(doc), type: 'circle' as const, center: pt(0.025, 0.025), radius: 0.003 };
    const kerfDoc = planKerfToolpaths({ ...doc, entities: [panel, hole] }, undefined, 0.006).result.doc;
    const path = kerfDoc.entities.find((e) => e.camKerf?.sourceId === hole.id);
    expect(path?.type === 'circle' && path.radius).toBeGreaterThan(0);
    expect(path?.type === 'circle' && path.radius).toBeLessThan(1e-5);
    const reference = { ...line(doc, 0.2, 0, 0.2, 0), layer: 'CONSTRUCTION' };
    const zero = line(doc, 0.3, 0, 0.3, 0);
    const report = runGeometryDoctor({
      ...kerfDoc,
      entities: [...kerfDoc.entities, reference, zero],
      layers: [...kerfDoc.layers, { ...doc.layers[0], name: reference.layer }],
    }, getCamDoctorOptions('m'));
    expect(report.doc?.entities).toContainEqual(reference);
    expect(report.doc?.entities).toContainEqual(path);
    expect(report.doc?.entities.some((e) => e.id === zero.id)).toBe(false);
  });
});
