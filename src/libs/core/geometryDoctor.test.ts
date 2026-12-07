import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import {
  createBlankDocument,
  makeBaseProps,
  runGeometryDoctor,
  type CadDocument,
  type LineEntity,
  type PolylineEntity,
} from './index';

const CAM_DOCTOR_OPTS = { gapTolerance: 0.05, autoFix: true, simplifyTolerance: 0.02, fitArcs: true } as const;

function poly(doc: CadDocument, pts: Array<[number, number]>, closed: boolean): PolylineEntity {
  return { ...makeBaseProps(doc), type: 'polyline', closed, vertices: pts.map(([x, y]) => ({ x, y })) };
}

function line(doc: CadDocument, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...makeBaseProps(doc), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) };
}

function expectCrispRectangle(ent: PolylineEntity | undefined, corners: Array<[number, number]>): void {
  expect(ent).toBeDefined();
  expect(ent!.closed).toBe(true);
  expect(ent!.vertices.every((v) => !v.bulge)).toBe(true);
  expect(ent!.vertices).toHaveLength(4);
  for (const [x, y] of corners) {
    expect(ent!.vertices.some((v) => Math.abs(v.x - x) < 1e-9 && Math.abs(v.y - y) < 1e-9), `corner ${x},${y}`).toBe(true);
  }
}

describe('GEOMDOCTOR rectangle safety (review cam_nesting 2.7/2.8)', () => {
  it('closes an open rectangle with a 0.03 mm end gap into a crisp rectangle (never an arc barrel)', () => {
    for (const [w, h] of [[300, 140], [1000, 600]] as const) {
      const doc = createBlankDocument('d', 'mm');
      const lid = poly(doc, [[0, 0], [w, 0], [w, h], [0, h], [0, 0.03]], false);
      const res = runGeometryDoctor({ ...doc, entities: [lid] }, CAM_DOCTOR_OPTS);
      const out = res.doc.entities.find((e) => e.id === lid.id) as PolylineEntity | undefined;
      expectCrispRectangle(out, [[0, 0], [w, 0], [w, h], [0, h]]);
      expect(res.loopsClosed).toBe(1);
      expect(res.polylinesSimplified).toBe(0);
      expect(res.remainingOpenLoops).toHaveLength(0);
    }
  });

  it('keeps a closed rectangle whose last DXF point repeats the first as a crisp 4-corner rectangle', () => {
    const doc = createBlankDocument('d', 'mm');
    const rect = poly(doc, [[10, 10], [310, 10], [310, 210], [10, 210], [10, 10]], true);
    const res = runGeometryDoctor({ ...doc, entities: [rect] }, CAM_DOCTOR_OPTS);
    const out = res.doc.entities.find((e) => e.id === rect.id) as PolylineEntity | undefined;
    expectCrispRectangle(out, [[10, 10], [310, 10], [310, 210], [10, 210]]);
    expect(res.verticesCleaned).toBe(1);
    expect(res.changedIds).toEqual([rect.id]);
  });

  it('still fits arcs to genuine micro-segment curves', () => {
    const doc = createBlankDocument('d', 'mm');
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 18; i++) {
      const a = (Math.PI * i) / 18;
      pts.push([50 * Math.cos(a), 50 * Math.sin(a)]);
    }
    const arcLike = poly(doc, pts, false);
    const res = runGeometryDoctor({ ...doc, entities: [arcLike] }, CAM_DOCTOR_OPTS);
    const out = res.doc.entities.find((e) => e.id === arcLike.id) as PolylineEntity;
    expect(out.vertices.length).toBeLessThan(pts.length);
    expect(out.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-3)).toBe(true);
  });

  it('removes a duplicate LINE drawn on top of a polyline edge', () => {
    const doc = createBlankDocument('d', 'mm');
    const lid = poly(doc, [[250, 260], [550, 260], [550, 400], [250, 400]], true);
    const dup = line(doc, 250, 400, 550, 400);
    const res = runGeometryDoctor({ ...doc, entities: [lid, dup] }, CAM_DOCTOR_OPTS);
    expect(res.duplicatesRemoved).toBe(1);
    expect(res.removedIds).toContain(dup.id);
    expect(res.doc.entities.map((e) => e.id)).toEqual([lid.id]);
  });

  it('reproduces the review drawing (cam_kasse): lid fixed, duplicate + zero-length gone, other panels untouched', () => {
    const doc = createBlankDocument('d', 'mm');
    const gavl = poly(doc, [[250, 0], [550, 0], [550, 200], [250, 200]], true);
    const hole = poly(doc, [[360, 120], [440, 120], [440, 150], [360, 150]], true);
    const bund = poly(doc, [[600, 0], [900, 0], [900, 150], [600, 150]], true);
    const lid = poly(doc, [[250, 260], [550, 260], [550, 400], [250, 400], [250, 260.03]], false);
    const dup = line(doc, 250, 400, 550, 400);
    const zero = line(doc, 700, 330, 700, 330);
    const res = runGeometryDoctor({ ...doc, entities: [gavl, hole, bund, lid, dup, zero] }, CAM_DOCTOR_OPTS);
    expect(res.zeroLengthRemoved).toBe(1);
    expect(res.duplicatesRemoved).toBe(1);
    expect(res.loopsClosed).toBe(1);
    expect(res.remainingOpenLoops).toHaveLength(0);
    expect(res.changedIds).toEqual([lid.id]);
    expect(new Set(res.removedIds)).toEqual(new Set([dup.id, zero.id]));
    expectCrispRectangle(res.doc.entities.find((e) => e.id === lid.id) as PolylineEntity, [[250, 260], [550, 260], [550, 400], [250, 400]]);
    for (const keep of [gavl, hole, bund]) {
      expect(res.doc.entities.find((e) => e.id === keep.id)).toEqual(keep);
    }
    expect(res.summary).toContain('closed 1 nearly-closed outline');
    expect(res.summary).toContain('No open endpoints remain.');
  });

  it('limits every fix to the chosen entities when entityIds is given', () => {
    const doc = createBlankDocument('d', 'mm');
    const a = poly(doc, [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0.03]], false);
    const b = poly(doc, [[200, 0], [300, 0], [300, 50], [200, 50], [200, 0.03]], false);
    const zero = line(doc, 500, 500, 500, 500);
    const res = runGeometryDoctor({ ...doc, entities: [a, b, zero] }, { ...CAM_DOCTOR_OPTS, entityIds: [a.id] });
    expect(res.loopsClosed).toBe(1);
    expect(res.zeroLengthRemoved).toBe(0);
    expect(res.changedIds).toEqual([a.id]);
    expect(res.doc.entities.find((e) => e.id === b.id)).toEqual(b);
    expect(res.doc.entities.find((e) => e.id === zero.id)).toEqual(zero);
  });
});
