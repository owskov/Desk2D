import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import { createBlankDocument, makeBaseProps, type CadDocument, type LineEntity, type PolylineEntity, type TableEntity } from '@core/index';
import { generateWoodworkingCutList } from '@niche/index';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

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
    expect(tbl.layer).toBe(doc.currentLayer);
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
});

describe('GEOMDOCTOR command', () => {
  it('previews first, edits nothing until Apply, and Cancel leaves the drawing unchanged', () => {
    const { doc, lid, dup, zero } = camKasse();
    const s0 = startCommand('GEOMDOCTOR', doc, new Set());
    expect(s0.docPatch).toBeUndefined();
    expect(s0.nextState?.mode).toBe('CONFIRM');
    expect(new Set(s0.selection)).toEqual(new Set([lid.id, dup.id, zero.id]));
    const ghost = computeCommandPreview(s0.nextState!, pt(0, 0), doc);
    expect(ghost.entities.map((e) => e.id)).toEqual([lid.id]);
    expect(ghost.rubberBands.length).toBeGreaterThanOrEqual(1);

    const cancel = handleCommandInput(s0.nextState!, 'CANCEL', doc, null, 2);
    expect(cancel.nextState).toBeNull();
    expect(cancel.docPatch).toBeUndefined();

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
    expect(s1.logs?.[0]).toContain('No corners needed a relief');
  });
});
