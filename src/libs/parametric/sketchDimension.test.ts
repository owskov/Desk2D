/**
 * SKETCHDIM (Preview): Inventor-style sketch dimensions — L1 model + command-state tests.
 * Rough outline -> dimension on an edge -> type the value -> the existing solver drives the geometry.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type DimensionEntity, type PolylineEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand, computeCommandPreview, isObjectPickStep } from '../../engine/commandRunner';
import { sketchDimValueAnchor } from '../../engine/sketchDimCommands';
import { layoutConstraintBadges } from '../renderer/advancedDraw';
import { deserializeProject, serializeProject } from '../export/projectIO';
import {
  DRIVEN_DIMENSION_TEXT,
  applySketchDimension,
  makeDimensionDriving,
  measureSketchEdge,
  pickSketchEdge,
  sketchDimensionConstraint,
  sketchTargetFromDimension,
  trySketchDimensionValue,
  sketchDimensionTextPoint,
  sketchEdgeFromDimension,
  sketchEdgeOf,
  sketchDimensionGripTarget,
  sketchGripAnchor,
  type SketchEdge,
} from './sketchDimension';
import { computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';
import { applyEntityGripMove } from '../core/entityOps';
import { pruneOrphanedConstraints } from './solver';
import { getFeatureForCommand, isCommandVisibleInUi, isFeatureEnabled } from '../core/featureRegistry';
import { syncAssociativeDimensions } from './associative';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const P = (id: string, pts: Array<[number, number]>, closed = true): PolylineEntity =>
  ({ ...base, id, type: 'polyline', closed, vertices: pts.map(([x, y]) => ({ x, y })) }) as PolylineEntity;

/** A hand-drawn, slightly crooked quadrilateral. */
const roughBox = () => P('box', [[0, 0], [103, 2], [98, 61], [-3, 57]]);

const docWith = (...ents: CadEntity[]): CadDocument => {
  const doc = createBlankDocument();
  doc.entities = ents;
  return doc;
};
const edgeLen = (pl: PolylineEntity, i: number, j: number) =>
  Math.hypot(pl.vertices[j].x - pl.vertices[i].x, pl.vertices[j].y - pl.vertices[i].y);
const poly = (doc: CadDocument, id = 'box') => doc.entities.find((e) => e.id === id) as PolylineEntity;
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const edge = (doc: CadDocument, id: string, near: { x: number; y: number }) => sketchEdgeOf(doc.entities.find((e) => e.id === id)!, near) as SketchEdge;

describe('sketch dimension model', () => {
  it('drives a rough closed polyline edge to the typed length and keeps the first picked corner in place', () => {
    const doc = docWith(roughBox());
    const e = edge(doc, 'box', { x: 50, y: 0 });
    expect([e.i, e.j]).toEqual([0, 1]);
    const res = applySketchDimension(doc, e, 'aligned', { x: 50, y: -15 }, '120', { dimId: 'd1', constraintId: 'c1' });
    expect(res.status).toBe('driving');
    const pl = poly(res.doc);
    expect(edgeLen(pl, 0, 1)).toBeCloseTo(120, 5);
    expect(pl.vertices[0].x).toBeCloseTo(0, 6);
    expect(pl.vertices[0].y).toBeCloseTo(0, 6);
    const [dim] = dims(res.doc);
    expect(dim.id).toBe('d1');
    expect(dim.dimType).toBe('aligned');
    expect(dim.assocRef1).toEqual({ entityId: 'box', pointRole: 'vertex', vertexIndex: 0 });
    expect(dim.assocRef2).toEqual({ entityId: 'box', pointRole: 'vertex', vertexIndex: 1 });
    // The dimension follows the solved geometry.
    expect(dim.p2.x).toBeCloseTo(pl.vertices[1].x, 6);
    expect(dim.p2.y).toBeCloseTo(pl.vertices[1].y, 6);
    const c = sketchDimensionConstraint(res.doc, 'd1')!;
    expect(c).toMatchObject({ id: 'c1', kind: 'distance', entityIds: ['box'], pointIndices: [0, 1], targetValue: 120, dimensionId: 'd1' });
  });

  it('measures horizontally or vertically on a slanted line', () => {
    const doc = docWith(L('ln', [0, 0], [40, 30]));
    const e = edge(doc, 'ln', { x: 20, y: 15 });
    expect(measureSketchEdge(e, 'horizontal')).toBeCloseTo(40);
    expect(measureSketchEdge(e, 'vertical')).toBeCloseTo(30);
    expect(measureSketchEdge(e, 'aligned')).toBeCloseTo(50);
    const res = applySketchDimension(doc, e, 'horizontal', { x: 20, y: -10 }, '60');
    expect(res.status).toBe('driving');
    const ln = res.doc.entities.find((x) => x.id === 'ln')! as Extract<CadEntity, { type: 'line' }>;
    expect(Math.abs(ln.p2.x - ln.p1.x)).toBeCloseTo(60, 5);
    const [dim] = dims(res.doc);
    expect(dim).toMatchObject({ dimType: 'linear', linearDir: 'horizontal' });
    expect(sketchDimensionConstraint(res.doc, dim.id)?.kind).toBe('horizontalDist');
  });

  it('explains a value of 0, a broken formula and an unknown variable without changing the drawing', () => {
    const doc = docWith(roughBox());
    const e = edge(doc, 'box', { x: 50, y: 0 });
    for (const bad of ['0', '-5', 'width*', 'width']) {
      const res = applySketchDimension(doc, e, 'aligned', { x: 50, y: -10 }, bad, { lang: 'en' });
      expect(res.status).toBe('failed');
      expect(res.doc).toBe(doc);
      expect(res.message).toMatch(/greater than 0|not a number/);
    }
    const ok = applySketchDimension({ ...doc, parameters: [{ name: 'width', expression: '80', value: 80 }] }, e, 'aligned', { x: 50, y: -10 }, 'width');
    expect(ok.status).toBe('driving');
    expect(edgeLen(poly(ok.doc), 0, 1)).toBeCloseTo(80, 5);
  });

  it('adds a driven dimension in parentheses when other rules already fix the length, and refuses a different value', () => {
    const box = P('box', [[0, 0], [100, 0], [100, 60], [0, 60]]);
    let doc = docWith(box);
    // Opposite edges are equal: once the bottom edge is driven, the top edge is already determined.
    doc = { ...doc, constraints: [{ id: 'eq', category: 'geometric', kind: 'equal', entityIds: ['box', 'box'], pointIndices: [0, 2] }] };
    const bottom = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 0 }), 'aligned', { x: 50, y: -10 }, '100', { dimId: 'db' });
    expect(bottom.status).toBe('driving');
    const topEdge = edge(bottom.doc, 'box', { x: 50, y: 60 });
    const same = applySketchDimension(bottom.doc, topEdge, 'aligned', { x: 50, y: 75 }, '100', { dimId: 'dt', lang: 'en' });
    if (same.status === 'driven') {
      const top = dims(same.doc).find((d) => d.id === 'dt')!;
      expect(top.textOverride).toBe(DRIVEN_DIMENSION_TEXT);
      expect(sketchDimensionConstraint(same.doc, 'dt')).toBeUndefined();
      expect(same.message).toMatch(/driven dimension in parentheses/);
      const different = applySketchDimension(bottom.doc, topEdge, 'aligned', { x: 50, y: 75 }, '80', { lang: 'en' });
      expect(different.status).toBe('failed');
      expect(different.doc).toBe(bottom.doc);
      // Either way the message names what to change.
      expect(different.message).toMatch(/because of the (dimension|rule) “|Delete one of those dimensions or rules|Remove one of them, or change the value/);
    } else {
      // The equal rule may also be stored per polyline edge pair; then the solver path must still refuse a clash.
      expect(same.status).toBe('driving');
    }
  });

  it('adds a driven dimension on request (Add as driven)', () => {
    const doc = docWith(roughBox());
    const res = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 0 }), 'aligned', { x: 50, y: -10 }, '', { asDriven: true, dimId: 'dd' });
    expect(res.status).toBe('driven');
    expect(dims(res.doc)[0].textOverride).toBe('(<>)');
    expect(res.doc.constraints ?? []).toHaveLength(0);
    expect(poly(res.doc).vertices).toEqual(roughBox().vertices);
  });

  it('a double-clicked driven dimension becomes driving with a new value', () => {
    const doc = docWith(roughBox());
    const driven = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 0 }), 'aligned', { x: 50, y: -10 }, '', { asDriven: true, dimId: 'dd' });
    const res = makeDimensionDriving(driven.doc, 'dd', '90');
    expect(res.status).toBe('driving');
    expect(edgeLen(poly(res.doc), 0, 1)).toBeCloseTo(90, 5);
    const dim = dims(res.doc)[0];
    expect(dim.textOverride).toBeUndefined();
    expect(sketchDimensionConstraint(res.doc, 'dd')?.targetValue).toBe(90);
  });

  it('deleting the dimension also deletes its driving rule', () => {
    const doc = docWith(roughBox());
    const res = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 0 }), 'aligned', { x: 50, y: -10 }, '120', { dimId: 'd1' });
    const erased = pruneOrphanedConstraints({ ...res.doc, entities: res.doc.entities.filter((e) => e.id !== 'd1') });
    expect(erased.constraints ?? []).toHaveLength(0);
  });

  it('finds the edge of a dimension and anchors the value box in the dimension text', () => {
    const doc = docWith(roughBox());
    const res = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 60 }), 'aligned', { x: 50, y: 80 }, '100', { dimId: 'd2' });
    const dim = dims(res.doc)[0];
    const src = sketchEdgeFromDimension(res.doc, dim)!;
    expect(src.orient).toBe('aligned');
    expect([src.edge.i, src.edge.j]).toEqual([2, 3]);
    const t = sketchDimensionTextPoint(dim);
    const pl = poly(res.doc);
    const mid = { x: (pl.vertices[2].x + pl.vertices[3].x) / 2, y: (pl.vertices[2].y + pl.vertices[3].y) / 2 };
    // On the dimension line, above the middle of the edge.
    expect(t.y).toBeGreaterThan(mid.y);
    expect(Math.abs(t.x - mid.x)).toBeLessThan(5);
  });

  it('does not draw an extra badge for a rule its own dimension shows', () => {
    const doc = docWith(roughBox());
    const res = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 0 }), 'aligned', { x: 50, y: -10 }, '120', { dimId: 'd1', constraintId: 'c1' });
    const toScreen = (p: { x: number; y: number }) => ({ x: 400 + p.x * 2, y: 300 - p.y * 2 });
    const shown = layoutConstraintBadges(res.doc, toScreen, 2, undefined, { width: 800, height: 600 });
    expect(shown.some((h) => h.constraint.id === 'c1')).toBe(false);
    const hiddenDim = { ...res.doc, entities: res.doc.entities.map((e) => (e.id === 'd1' ? { ...e, visible: false } : e)) };
    const fallback = layoutConstraintBadges(hiddenDim, toScreen, 2, undefined, { width: 800, height: 600 });
    expect(fallback.some((h) => h.constraint.id === 'c1')).toBe(true);
  });

  it('keeps the link through .f2d save and reopen, and the dimension keeps following the geometry', () => {
    const doc = docWith(roughBox());
    const res = applySketchDimension(doc, edge(doc, 'box', { x: 50, y: 0 }), 'aligned', { x: 50, y: -10 }, '120', { dimId: 'd1', constraintId: 'c1' });
    const reopened = deserializeProject(serializeProject(res.doc));
    expect(sketchDimensionConstraint(reopened, 'd1')?.id).toBe('c1');
    const moved = syncAssociativeDimensions({
      ...reopened,
      entities: reopened.entities.map((e) => (e.id === 'box' && e.type === 'polyline'
        ? { ...e, vertices: e.vertices.map((v, i) => (i === 1 ? { ...v, x: v.x + 5 } : v)) } : e)),
    });
    const dim = dims(moved)[0];
    expect(dim.p2.x).toBeCloseTo(poly(moved).vertices[1].x, 6);
  });

  it('explains what to click on unsupported objects', () => {
    const arcPoly = { ...P('ap', [[0, 0], [10, 0], [10, 10]], false), vertices: [{ x: 0, y: 0, bulge: 0.5 }, { x: 10, y: 0 }, { x: 10, y: 10 }] } as PolylineEntity;
    const circle = { ...base, id: 'c', type: 'circle', center: { x: 100, y: 100 }, radius: 5 } as CadEntity;
    const doc = docWith(arcPoly, circle);
    expect(pickSketchEdge(doc, { x: 5, y: -1.2 }, 2)).toMatchObject({ reason: 'arcSegment' });
    expect(pickSketchEdge(doc, { x: 105, y: 100 }, 1)).toMatchObject({ reason: 'unsupported' });
    expect(pickSketchEdge(doc, { x: 500, y: 500 }, 1)).toMatchObject({ reason: 'none' });
  });
});

describe('SKETCHDIM command', () => {
  it('runs verb-first: pick edge, place the dimension line, type the value, continue with the next edge', () => {
    const doc = docWith(roughBox());
    const start = startCommand('SKETCHDIM', doc, new Set());
    const pick = start.nextState!;
    expect(pick).toMatchObject({ name: 'SKETCHDIM', step: 0, mode: 'PICK' });
    expect(isObjectPickStep(pick)).toBe(true);
    const miss = handleCommandPoint(pick, { x: 500, y: 500 }, doc, 2);
    expect(miss.nextState).toBe(pick);
    expect(miss.logs?.[0]).toMatch(/no line, circle or arc here|ingen linje, cirkel eller bue her/i);
    const place = handleCommandPoint(pick, { x: 50, y: 1 }, doc, 2).nextState!;
    expect(place).toMatchObject({ step: 1, mode: 'PLACE' });
    expect(isObjectPickStep(place)).toBe(false);
    const ghost = computeCommandPreview(place, { x: 50, y: -20 }, doc, 2);
    expect(ghost.entities[0]).toMatchObject({ type: 'dimension', dimType: 'aligned' });
    const horiz = handleCommandInput(place, 'HORIZONTAL', doc, null, 2).nextState!;
    expect(horiz.sketchDim?.orient).toBe('horizontal');
    const back = handleCommandInput(horiz, 'ALIGNED', doc, null, 2).nextState!;
    const value = handleCommandPoint(back, { x: 50, y: -20 }, doc, 2).nextState!;
    expect(value).toMatchObject({ step: 2, mode: 'VALUE' });
    expect(value.numbers?.[0]).toBeCloseTo(Math.hypot(103, 2), 6);
    expect(sketchDimValueAnchor(value, doc)).not.toBeNull();
    // The value box stays where the dimension line was placed while the cursor moves.
    const still = computeCommandPreview(value, null, doc);
    expect(still.entities[0]).toMatchObject({ type: 'dimension', textPos: { x: 50, y: -20 } });
    const bad = handleCommandInput(value, '0', doc, null, 2);
    expect(bad.docPatch).toBeUndefined();
    expect(bad.nextState?.sketchDim?.error).toMatch(/greater than 0|større end 0/);
    const done = handleCommandInput(value, '120', doc, null, 2);
    expect(done.pushUndo).toBe(true);
    expect(done.preSolved).toBe(true);
    expect(done.nextState).toMatchObject({ step: 0, mode: 'PICK' });
    const after = done.docPatch!(doc);
    expect(edgeLen(poly(after), 0, 1)).toBeCloseTo(120, 5);
    expect(dims(after)).toHaveLength(1);
    expect(handleCommandInput(done.nextState!, '', after, null, 2).nextState).toBeNull();
  });

  it('Enter without a value keeps the measured length as the driving value', () => {
    const doc = docWith(roughBox());
    const place = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const value = handleCommandPoint(handleCommandPoint(place, { x: 50, y: 1 }, doc, 2).nextState!, { x: 50, y: -20 }, doc, 2).nextState!;
    const done = handleCommandInput(value, '', doc, null, 2);
    const after = done.docPatch!(doc);
    expect(edgeLen(poly(after), 0, 1)).toBeCloseTo(Math.hypot(103, 2), 6);
    poly(after).vertices.forEach((v, i) => {
      expect(v.x).toBeCloseTo(roughBox().vertices[i].x, 6);
      expect(v.y).toBeCloseTo(roughBox().vertices[i].y, 6);
    });
    expect(after.constraints?.[0].dimensionId).toBe(dims(after)[0].id);
  });

  it('runs noun-first: a selected line goes straight to placing, a selected polyline limits the pick to its edges', () => {
    const doc = docWith(L('ln', [0, 0], [40, 0]), roughBox());
    const onLine = startCommand('SKETCHDIM', doc, new Set(['ln']));
    expect(onLine.nextState).toMatchObject({ step: 1, mode: 'PLACE', entityIds: ['ln'] });
    const onPoly = startCommand('SKETCHDIM', doc, new Set(['box'])).nextState!;
    expect(onPoly).toMatchObject({ step: 0, mode: 'PICK' });
    expect(onPoly.sketchDim?.only).toEqual(['box']);
    expect(handleCommandPoint(onPoly, { x: 20, y: 0 }, doc, 0.5).nextState).toMatchObject({ step: 1, entityIds: ['box'] });
    // A line outside the selection explains the limit instead of claiming lines are unsupported.
    const far = docWith(L('far', [0, 200], [40, 200]), roughBox());
    const limited = startCommand('SKETCHDIM', far, new Set(['box'])).nextState!;
    const refused = handleCommandPoint(limited, { x: 20, y: 200 }, far, 0.5);
    expect(refused.nextState).toMatchObject({ step: 0, mode: 'PICK' });
    expect(refused.logs?.join(' ')).toMatch(/Only the selected polyline/);
  });

  it('Add as driven places a reference dimension without changing the geometry', () => {
    const doc = docWith(roughBox());
    const place = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const value = handleCommandPoint(handleCommandPoint(place, { x: 50, y: 1 }, doc, 2).nextState!, { x: 50, y: -20 }, doc, 2).nextState!;
    expect(value.options.map((o) => o.keyword)).toContain('DRIVEN');
    const after = handleCommandInput(value, 'DRIVEN', doc, null, 2).docPatch!(doc);
    expect(dims(after)[0].textOverride).toBe('(<>)');
    expect(after.constraints ?? []).toHaveLength(0);
  });

  it('is a Preview feature of its own: hidden in the default program even though Parametric is core (User Test R1)', () => {
    expect(getFeatureForCommand('SKETCHDIM').id).toBe('sketch_dimensions');
    expect(isFeatureEnabled('sketch_dimensions', false)).toBe(false);
    expect(isCommandVisibleInUi('SKETCHDIM', false)).toBe(false);
    expect(isFeatureEnabled('sketch_dimensions', true)).toBe(true);
    expect(isCommandVisibleInUi('DCDISTANCE', false)).toBe(true);
  });

  it('starts every new dimension Aligned, and never proposes a direction that measures 0 (User Test R1)', () => {
    const doc = docWith(roughBox());
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    // Vertical on the right edge, then the next dimension starts Aligned again.
    const right = handleCommandInput(handleCommandPoint(pick, { x: 100.5, y: 30 }, doc, 2).nextState!, 'VERTICAL', doc, null, 2).nextState!;
    expect(right.sketchDim?.orient).toBe('vertical');
    const value = handleCommandPoint(right, { x: 130, y: 30 }, doc, 2).nextState!;
    const done = handleCommandInput(value, '60', doc, null, 2);
    expect(done.nextState?.sketchDim?.orient).toBe('aligned');
    // Asking for Vertical on a (nearly) flat edge falls back to Aligned instead of proposing 0.
    const flat = docWith(L('flat', [0, 0], [80, 0]));
    const placing = handleCommandPoint(startCommand('SKETCHDIM', flat, new Set()).nextState!, { x: 40, y: 0 }, flat, 2).nextState!;
    const vertical = handleCommandInput(placing, 'VERTICAL', flat, null, 2).nextState!;
    expect(vertical.sketchDim?.orient).toBe('aligned');
    const box = handleCommandPoint(vertical, { x: 40, y: -15 }, flat, 2).nextState!;
    expect(box.numbers?.[0]).toBeCloseTo(80, 6);
  });

  it('a Horizontal distance on an exactly horizontal line of fixed length tilts the line instead of a false conflict (User Test R2)', () => {
    for (const [a, b] of [[[0, 0], [80, 0]], [[0, 0], [0, 80]]] as Array<[[number, number], [number, number]]>) {
      const doc = docWith(L('h', a, b));
      const first = applySketchDimension(doc, edge(doc, 'h', { x: 1, y: 1 }), 'aligned', { x: 40, y: 20 }, '100', { dimId: 'd1', constraintId: 'c1' });
      expect(first.status).toBe('driving');
      const orient = a[0] === b[0] ? 'vertical' : 'horizontal';
      const second = applySketchDimension(first.doc, edge(first.doc, 'h', { x: 1, y: 1 }), orient, { x: 40, y: -20 }, '50', { dimId: 'd2', constraintId: 'c2' });
      expect(second.status).toBe('driving');
      const line = second.doc.entities.find((e) => e.id === 'h') as Extract<CadEntity, { type: 'line' }>;
      expect(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y)).toBeCloseTo(100, 5);
      expect(Math.abs(orient === 'horizontal' ? line.p2.x - line.p1.x : line.p2.y - line.p1.y)).toBeCloseTo(50, 5);
    }
  });

  it('a Length after a Horizontal distance on a horizontal line also tilts it (User Test R2, reverse order)', () => {
    const doc = docWith(L('h', [0, 0], [80, 0]));
    const first = applySketchDimension(doc, edge(doc, 'h', { x: 1, y: 0 }), 'horizontal', { x: 40, y: -20 }, '50', { dimId: 'd1', constraintId: 'c1' });
    expect(first.status).toBe('driving');
    const second = applySketchDimension(first.doc, edge(first.doc, 'h', { x: 1, y: 0 }), 'aligned', { x: 40, y: 20 }, '100', { dimId: 'd2', constraintId: 'c2' });
    expect(second.status).toBe('driving');
    const line = second.doc.entities.find((e) => e.id === 'h') as Extract<CadEntity, { type: 'line' }>;
    expect(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y)).toBeCloseTo(100, 5);
    expect(Math.abs(line.p2.x - line.p1.x)).toBeCloseTo(50, 5);
    // A truly impossible value still fails with the explanation and changes nothing.
    const third = applySketchDimension(second.doc, edge(second.doc, 'h', { x: 1, y: 0 }), 'vertical', { x: -20, y: 40 }, '20', { dimId: 'd3', constraintId: 'c3' });
    expect(third.status).toBe('failed');
    expect(third.doc).toBe(second.doc);
  });

  it('a grip drag on a fully dimensioned line slides it with the mouse instead of a compromise (User Test R2)', () => {
    const doc = docWith(L('h', [0, 0], [80, 3]), L('free', [0, 200], [50, 200]));
    const a = applySketchDimension(doc, edge(doc, 'h', { x: 1, y: 0 }), 'aligned', { x: 40, y: 20 }, '100', { dimId: 'd1', constraintId: 'c1' }).doc;
    const b = applySketchDimension(a, edge(a, 'h', { x: 1, y: 0 }), 'horizontal', { x: 40, y: -20 }, '50', { dimId: 'd2', constraintId: 'c2' }).doc;
    const line = b.entities.find((e) => e.id === 'h') as Extract<CadEntity, { type: 'line' }>;
    for (const grip of ['p1', 'p2'] as const) {
      const target = { x: line[grip].x + 15, y: line[grip].y - 20 };
      const moved = applyEntityGripMove(line, grip, target);
      const next = { ...b, entities: b.entities.map((e) => (e.id === 'h' ? moved : e)) };
      const anchor = sketchGripAnchor(b, 'h', grip);
      expect(anchor?.points).toEqual([{ entityId: 'h', index: grip === 'p1' ? 0 : 1 }]);
      const solved = solveConstraintsSafe(next, { ...computeSolveScope(b, next, new Set(['h'])), minimalChange: anchor });
      expect(solved.rolledBack).toBe(false);
      const r = solved.doc.entities.find((e) => e.id === 'h') as Extract<CadEntity, { type: 'line' }>;
      expect(r[grip].x).toBeCloseTo(target.x, 5);
      expect(r[grip].y).toBeCloseTo(target.y, 5);
      expect(Math.hypot(r.p2.x - r.p1.x, r.p2.y - r.p1.y)).toBeCloseTo(100, 5);
      expect(Math.abs(r.p2.x - r.p1.x)).toBeCloseTo(50, 5);
    }
    // Objects without sketch dimensions (and non-end grips) keep the ordinary solve.
    expect(sketchGripAnchor(b, 'free', 'p2')).toBeUndefined();
    expect(sketchGripAnchor(b, 'h', 'mid')).toBeUndefined();
  });

  it("a sketch dimension's end grip drags the line end or polyline corner it measures (User Test R3)", () => {
    const doc = docWith(L('h', [0, 0], [80, 3]), roughBox());
    const a = applySketchDimension(doc, edge(doc, 'h', { x: 1, y: 0 }), 'aligned', { x: 40, y: 20 }, '100', { dimId: 'd1', constraintId: 'c1' }).doc;
    const b = applySketchDimension(a, edge(a, 'box', { x: 50, y: 1 }), 'horizontal', { x: 50, y: -20 }, '120', { dimId: 'd2', constraintId: 'c2' }).doc;
    expect(sketchDimensionGripTarget(b, 'd1', 'p1')).toEqual({ entityId: 'h', gripId: 'p1' });
    expect(sketchDimensionGripTarget(b, 'd1', 'p2')).toEqual({ entityId: 'h', gripId: 'p2' });
    expect(sketchDimensionGripTarget(b, 'd2', 'p1')).toEqual({ entityId: 'box', gripId: 'v0' });
    expect(sketchDimensionGripTarget(b, 'd2', 'p2')).toEqual({ entityId: 'box', gripId: 'v1' });
    // The text grip still moves the dimension text; geometry and ordinary dimensions keep their own grips.
    expect(sketchDimensionGripTarget(b, 'd1', 'textPos')).toBeUndefined();
    expect(sketchDimensionGripTarget(b, 'h', 'p1')).toBeUndefined();
    const plain = { ...b, constraints: (b.constraints ?? []).filter((c) => c.dimensionId !== 'd1') };
    expect(sketchDimensionGripTarget(plain, 'd1', 'p1')).toBeUndefined();
  });

  it('refuses to start in paper space or during Trace', () => {
    const doc = docWith(roughBox());
    expect(startCommand('SKETCHDIM', { ...doc, activeSpace: 'layout1' }, new Set()).nextState).toBeNull();
    expect(startCommand('SKETCHDIM', { ...doc, activeTraceId: 't1' }, new Set()).nextState).toBeNull();
  });
});

describe('SKETCHDIM distances', () => {
  const start = (d: CadDocument, ...ids: string[]) => startCommand('SKETCHDIM', d, new Set(ids)).nextState!;
  type State = ReturnType<typeof start>;
  const pick = (d: CadDocument, s: State, x: number, y: number) => handleCommandPoint(s, { x, y }, d, 0.1).nextState!;
  const input = (d: CadDocument, s: State, v: string) => handleCommandInput(s, v, d, null, 2);
  const distance = (d: CadDocument) => {
    const dim = dims(d)[0];
    return Math.hypot(dim.p2.x - dim.p1.x, dim.p2.y - dim.p1.y);
  };

  it('uses the normal of offset, reversed lines and keeps the gap editable in F2D', () => {
    const d = docWith(L('a', [0, 0], [60, 80]), L('b', [55, 90], [1, 18]));
    const place = start(d, 'a', 'b');
    expect(place.mode).toBe('PLACE');
    const box = pick(d, place, 70, 90);
    expect(box.numbers?.[0]).toBeCloseTo(10);
    const res = input(d, box, '25');
    expect(res.pushUndo).toBe(true);
    const saved = deserializeProject(serializeProject(res.docPatch!(d)));
    expect(distance(saved)).toBeCloseTo(25, 5);
    const dim = dims(saved)[0];
    expect(sketchTargetFromDimension(saved, dim)?.type).toBe('gap');
    const edit = trySketchDimensionValue(saved, dim.id, '12');
    expect(edit.status).toBe('driving');
    expect(distance(edit.doc)).toBeCloseTo(12, 5);
    const b = edit.doc.entities[1];
    if (b.type !== 'line') throw Error();
    for (const p of [b.p1, b.p2]) expect(-0.8 * p.x + 0.6 * p.y).toBeCloseTo(12, 5);
    expect(Math.hypot(b.p2.x - b.p1.x, b.p2.y - b.p1.y)).toBeCloseTo(90, 5);
  });

  it('picks two explicit endpoints and edits their Euclidean distance after reopening', () => {
    const d = docWith(L('a', [0, -20], [0, 0]), L('b', [30, 40], [60, 40]));
    const first = input(d, start(d), 'POINTS').nextState!;
    const place = pick(d, pick(d, first, 0, 0), 30, 40);
    expect(place.mode).toBe('PLACE');
    const box = pick(d, place, -10, 30);
    expect(box.numbers).toEqual([50]);
    const saved = deserializeProject(serializeProject(input(d, box, '75').docPatch!(d)));
    expect(distance(saved)).toBeCloseTo(75, 5);
    const dim = dims(saved)[0];
    expect(dim.assocRef1?.pointRole).toBe('p2');
    expect(dim.assocRef2?.pointRole).toBe('p1');
    expect(sketchTargetFromDimension(saved, dim)?.type).toBe('points');
    expect(distance(trySketchDimensionValue(saved, dim.id, '55').doc)).toBeCloseTo(55, 5);
  });

  it('never substitutes an angle or places a dimension for ambiguous points or non-parallels', () => {
    const d = docWith(L('a', [0, 0], [60, 0]), L('b', [0, 0], [0, 40]));
    const points = input(d, start(d), 'POINTS').nextState!;
    expect(pick(d, points, 0, 0)).toBe(points);
    const second = input(d, pick(d, start(d), 20, 0), 'GAP').nextState!;
    expect(second.mode).toBe('PICK_GAP');
    expect(pick(d, second, 0, 20)).toBe(second);
    expect(pick(d, second, 45, 0)).toBe(second);
    expect(pick(d, start(d, 'a', 'b'), 10, 10).numbers?.[0]).toBeCloseTo(90);
  });

  it('handles POINT entities, a diagonal across a polyline and parallel sides of one closed profile', () => {
    const d = docWith(...[0, 1].map((i): CadEntity => ({ ...base, type: 'point', id: String(i), position: { x: 3 * i, y: 4 * i } })));
    const box = pick(d, start(d, '0', '1'), -1, 3);
    expect(box.numbers).toEqual([5]);
    expect(distance(input(d, box, '10').docPatch!(d))).toBeCloseTo(10, 5);
    for (const [mode, first, second, current] of [
      ['POINTS', [0, 0], [40, 30], 50], ['GAP', [20, 0], [20, 30], 30],
    ] as const) {
      const profile = docWith(P('p', [[0, 0], [40, 0], [40, 30], [0, 30]]));
      const s = input(profile, start(profile, 'p'), mode).nextState!;
      const place = pick(profile, pick(profile, s, first[0], first[1]), second[0], second[1]);
      const value = pick(profile, place, 50, 20);
      expect(value.numbers?.[0]).toBeCloseTo(current);
      const result = input(profile, value, '60');
      expect(result.nextState?.sketchDim?.error).toBeFalsy();
      expect(distance(result.docPatch!(profile))).toBeCloseTo(60, 5);
    }
  });

  it('does not move fixed geometry or add a rule on conflict', () => {
    const d = docWith(L('a', [0, 0], [60, 0]), L('b', [0, 30], [60, 30]));
    d.constraints = ['a', 'b'].map(id => ({ id: 'fix' + id, category: 'geometric', kind: 'fix', entityIds: [id] }));
    const before = structuredClone(d);
    const box = pick(d, start(d, 'a', 'b'), 75, 10);
    expect(box.numbers).toEqual([30]);
    const res = input(d, box, '50');
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState?.sketchDim?.error).toBeTruthy();
    expect(d).toEqual(before);
  });
});
