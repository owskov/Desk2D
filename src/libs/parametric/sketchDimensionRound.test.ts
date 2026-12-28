/**
 * SKETCHDIM phase 2 (Preview): radius / diameter on circles, arcs and curved polyline segments, angles between two
 * straight edges, plain-language conflicts with highlight and Add as driven, Esc back to picking, decimal comma,
 * and save / reopen in .f2d, DXF and DWG without changed geometry. The existing radius / diameter / angle rules and
 * the existing solver do the work; nothing here adds an engine.
 */
import { describe, expect, it } from 'vitest';
import { bulgeToArc, type Point2D } from '../geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type DimensionEntity, type PolylineEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand, computeCommandPreview } from '../../engine/commandRunner';
import { sketchDimValueAnchor, sketchDimValueBoxInfo } from '../../engine/sketchDimCommands';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { parseDxf, writeDxf } from '../dxf/index';
import { parseDwg, writeDwg } from '../dwg/index';
import {
  SKETCH_CONFLICT_COLOR,
  applySketchTarget,
  evaluateSketchValue,
  makeDimensionDriven,
  makeDimensionDriving,
  measureSketchTarget,
  normalizeSketchExpression,
  pickSketchTarget,
  refreshSketchTarget,
  sketchAngleGeometry,
  sketchAngleSigns,
  sketchConflictBands,
  sketchConflictMessage,
  sketchDimensionConstraint,
  sketchEdgeOf,
  sketchRoundOf,
  sketchTargetFromDimension,
  trySketchDimensionValue,
  applySketchDimension,
  type SketchEdge,
  type SketchRound,
  type SketchTarget,
} from './sketchDimension';
import { solveConstraintsSafe } from './dofAnalyzer';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from './associative';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const C = (id: string, c: [number, number], r: number): CadEntity =>
  ({ ...base, id, type: 'circle', center: { x: c[0], y: c[1] }, radius: r }) as CadEntity;
const A = (id: string, c: [number, number], r: number, s: number, e: number): CadEntity =>
  ({ ...base, id, type: 'arc', center: { x: c[0], y: c[1] }, radius: r, startAngle: s, endAngle: e }) as CadEntity;
const P = (id: string, pts: Array<[number, number, number?]>, closed = false): PolylineEntity =>
  ({ ...base, id, type: 'polyline', closed, vertices: pts.map(([x, y, b]) => (b ? { x, y, bulge: b } : { x, y })) }) as PolylineEntity;

const docWith = (...ents: CadEntity[]): CadDocument => {
  const doc = createBlankDocument();
  doc.entities = ents;
  return doc;
};
const get = <T extends CadEntity['type']>(doc: CadDocument, id: string) =>
  doc.entities.find((e) => e.id === id) as Extract<CadEntity, { type: T }>;
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const roundOf = (doc: CadDocument, id: string, near?: Point2D) => sketchRoundOf(doc.entities.find((e) => e.id === id)!, near) as SketchRound;
const edgeOf = (doc: CadDocument, id: string, near: Point2D) => sketchEdgeOf(doc.entities.find((e) => e.id === id)!, near) as SketchEdge;
const lineDeg = (doc: CadDocument, id: string) => {
  const l = get<'line'>(doc, id);
  return (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
};
/** Two lines that meet at the origin: a along +x, b at atan(4/3) = 53.13°. */
const twoLines = () => docWith(L('a', [0, 0], [50, 0]), L('b', [0, 0], [30, 40]));
const ACUTE = (Math.atan2(4, 3) * 180) / Math.PI;

describe('SKETCHDIM radius and diameter', () => {
  it('drives a circle radius and diameter with the existing radius / diameter rules, centre in place', () => {
    const doc = docWith(C('c', [10, 10], 7));
    const pick = pickSketchTarget(doc, { x: 17, y: 10 }, 1);
    expect(pick.round).toMatchObject({ entityId: 'c', radius: 7, full: true });
    const r = applySketchTarget(doc, { type: 'round', round: pick.round!, radial: 'radius' }, { x: 30, y: 10 }, '12,5', { dimId: 'dr', constraintId: 'cr' });
    expect(r.status).toBe('driving');
    expect(get<'circle'>(r.doc, 'c')).toMatchObject({ center: { x: 10, y: 10 }, radius: 12.5 });
    const rule = sketchDimensionConstraint(r.doc, 'dr')!;
    expect(rule).toMatchObject({ kind: 'radius', entityIds: ['c'], expression: '12.5', targetValue: 12.5, dimensionId: 'dr' });
    const dim = dims(r.doc)[0];
    expect(dim).toMatchObject({ dimType: 'radius', assocRef1: { entityId: 'c', pointRole: 'center' }, assocRef2: { entityId: 'c', pointRole: 'rim' } });
    expect(Math.hypot(dim.p2.x - 10, dim.p2.y - 10)).toBeCloseTo(12.5, 6);

    const d = applySketchTarget(doc, { type: 'round', round: pick.round!, radial: 'diameter' }, { x: 30, y: 10 }, '40', { dimId: 'dd' });
    expect(d.status).toBe('driving');
    expect(get<'circle'>(d.doc, 'c').radius).toBeCloseTo(20, 9);
    expect(sketchDimensionConstraint(d.doc, 'dd')?.kind).toBe('diameter');
    expect(dims(d.doc)[0].dimType).toBe('diameter');
  });

  it('drives an arc radius and keeps its centre and angles', () => {
    const doc = docWith(A('arc', [0, 0], 10, 0, Math.PI / 2));
    const res = applySketchTarget(doc, { type: 'round', round: roundOf(doc, 'arc'), radial: 'radius' }, { x: 12, y: 12 }, '15');
    expect(res.status).toBe('driving');
    const arc = get<'arc'>(res.doc, 'arc');
    expect(arc.radius).toBeCloseTo(15, 9);
    expect(arc.center.x).toBeCloseTo(0, 9);
    expect(arc.center.y).toBeCloseTo(0, 9);
    expect(arc.startAngle).toBeCloseTo(0, 9);
    expect(arc.endAngle).toBeCloseTo(Math.PI / 2, 9);
  });

  it('drives the radius of a curved polyline segment: the bend stays, the joined edge stays, the free end moves', () => {
    // A semicircle (bulge 1) from (0,0) to (20,0), then a straight edge up.
    const doc = docWith(P('pl', [[0, 0, 1], [20, 0], [20, 30]]));
    // The semicircle bulges to one side of its chord: a click on its far point picks the curved segment.
    const pick = [pickSketchTarget(doc, { x: 10, y: -10 }, 0.5), pickSketchTarget(doc, { x: 10, y: 10 }, 0.5)].find((p) => p.round)!;
    expect(pick.round).toMatchObject({ entityId: 'pl', i: 0, j: 1, full: false });
    expect(pick.round!.radius).toBeCloseTo(10, 9);
    const res = applySketchTarget(doc, { type: 'round', round: pick.round!, radial: 'radius' }, { x: 10, y: -20 }, '15', { dimId: 'dp' });
    expect(res.status).toBe('driving');
    const pl = get<'polyline'>(res.doc, 'pl');
    expect(pl.vertices[0].bulge).toBe(1);
    // The straight edge after the bend is not dimensioned: it keeps its place and length (skitsemaal-hjoerne-01).
    expect(pl.vertices[1].x).toBeCloseTo(20, 6);
    expect(pl.vertices[1].y).toBeCloseTo(0, 6);
    expect(pl.vertices[2]).toMatchObject({ x: 20, y: 30 });
    expect(pl.vertices[0].x).toBeCloseTo(-10, 6);
    expect(pl.vertices[0].y).toBeCloseTo(0, 6);
    expect(Math.hypot(pl.vertices[1].x - pl.vertices[0].x, pl.vertices[1].y - pl.vertices[0].y)).toBeCloseTo(30, 6);
    expect(bulgeToArc(pl.vertices[0], pl.vertices[1], 1)!.radius).toBeCloseTo(15, 6);
    expect(sketchDimensionConstraint(res.doc, 'dp')).toMatchObject({ kind: 'radius', pointIndices: [0, 1] });
    // The radius dimension follows the segment arc.
    const dim = dims(res.doc)[0];
    expect(dim).toMatchObject({ dimType: 'radius', assocRef1: { pointRole: 'center', vertexIndex: 0 } });
    const arc = bulgeToArc(pl.vertices[0], pl.vertices[1], 1)!;
    expect(Math.hypot(dim.p1.x - arc.center.x, dim.p1.y - arc.center.y)).toBeLessThan(1e-6);
    expect(Math.hypot(dim.p2.x - arc.center.x, dim.p2.y - arc.center.y)).toBeCloseTo(15, 6);
  });

  it('keeps the radius dimension on the same segment when the polyline is reversed', () => {
    const doc = docWith(P('pl', [[0, 0, 1], [20, 0], [20, 30]]));
    const placed = applySketchTarget(doc, { type: 'round', round: roundOf(doc, 'pl', { x: 10, y: -10 }) ?? roundOf(doc, 'pl', { x: 10, y: 10 }), radial: 'radius' }, { x: 10, y: -20 }, '10', { dimId: 'dp' }).doc;
    const pl = get<'polyline'>(placed, 'pl');
    // REVERSE: vertex order flips and the bulge moves to the other end of the segment with the opposite sign.
    const reversed: PolylineEntity = { ...pl, vertices: [{ x: 20, y: 30 }, { x: 20, y: 0, bulge: -1 }, { x: 0, y: 0 }] };
    const next = { ...placed, entities: placed.entities.map((e) => (e.id === 'pl' ? reversed : e)) };
    const repaired = syncAssociativeDimensions(repairDimensionVertexRefs(placed, next));
    const dim = dims(repaired)[0];
    expect(dim.assocRef1).toMatchObject({ entityId: 'pl', pointRole: 'center', vertexIndex: 1 });
    expect(dim.assocRef2).toMatchObject({ entityId: 'pl', pointRole: 'rim', vertexIndex: 1 });
    expect(Math.hypot(dim.p1.x - 10, dim.p1.y)).toBeLessThan(1e-6);
  });
});

describe('SKETCHDIM angles', () => {
  it('lets the mouse choose the quadrant: the sector under the cursor is the one measured', () => {
    const doc = twoLines();
    const a = edgeOf(doc, 'a', { x: 25, y: 0 });
    const b = edgeOf(doc, 'b', { x: 15, y: 20 });
    const value = (at: Point2D) => sketchAngleGeometry(a, b, sketchAngleSigns(a, b, at)!)!.value;
    expect(value({ x: 20, y: 10 })).toBeCloseTo(ACUTE, 6);
    expect(value({ x: -20, y: 10 })).toBeCloseTo(180 - ACUTE, 6);
    expect(value({ x: -20, y: -10 })).toBeCloseTo(ACUTE, 6);
    expect(value({ x: 20, y: -10 })).toBeCloseTo(180 - ACUTE, 6);
    expect(sketchAngleSigns(a, edgeOf(docWith(L('p', [0, 5], [50, 5])), 'p', { x: 1, y: 5 }), { x: 1, y: 1 })).toBeNull();
  });

  it('drives the angle in the chosen sector with the existing angle rule, acute and obtuse', () => {
    for (const [at, v] of [[{ x: 20, y: 10 }, 30], [{ x: -20, y: 10 }, 100], [{ x: 20, y: -10 }, 135], [{ x: -20, y: -10 }, 70]] as Array<[Point2D, number]>) {
      const doc = twoLines();
      const a = edgeOf(doc, 'a', { x: 25, y: 0 });
      const b = edgeOf(doc, 'b', { x: 15, y: 20 });
      const t: SketchTarget = { type: 'angle', a, b, signs: sketchAngleSigns(a, b, at)! };
      const res = applySketchTarget(doc, t, at, String(v), { dimId: 'da', constraintId: 'ca' });
      expect(res.status, `${v}°`).toBe('driving');
      expect(measureSketchTarget(refreshSketchTarget(res.doc, t)!)).toBeCloseTo(v, 5);
      const rule = sketchDimensionConstraint(res.doc, 'da')!;
      expect(rule).toMatchObject({ kind: 'angle', entityIds: ['a', 'b'], pointIndices: [0, 0], dimensionId: 'da' });
      expect(rule.angleReference).toBeDefined();
      const dim = dims(res.doc)[0];
      expect(dim).toMatchObject({ dimType: 'angular', assocRef2: { entityId: 'a', pointRole: 'edge' }, assocRef3: { entityId: 'b', pointRole: 'edge' } });
      // The shown angle is the driven one, and the dimension stays in the chosen sector.
      const g = sketchTargetFromDimension(res.doc, dim);
      expect(g?.type).toBe('angle');
      expect(measureSketchTarget(g!)).toBeCloseTo(v, 5);
    }
  });

  it('dimensions the angle between two edges of one polyline', () => {
    const box = P('box', [[0, 0], [103, 2], [98, 61], [-3, 57]], true);
    const doc = docWith(box);
    const a = edgeOf(doc, 'box', { x: 50, y: 1 });
    const b = edgeOf(doc, 'box', { x: 100, y: 30 });
    expect([a.i, b.i]).toEqual([0, 1]);
    const inside = { x: 95, y: 10 };
    const t: SketchTarget = { type: 'angle', a, b, signs: sketchAngleSigns(a, b, inside)! };
    expect(Math.abs(measureSketchTarget(t) - 90)).toBeGreaterThan(1);
    const res = applySketchTarget(doc, t, inside, '90', { dimId: 'da' });
    expect(res.status).toBe('driving');
    expect(measureSketchTarget(refreshSketchTarget(res.doc, t)!)).toBeCloseTo(90, 5);
    expect(sketchDimensionConstraint(res.doc, 'da')).toMatchObject({ entityIds: ['box', 'box'], pointIndices: [0, 1] });
  });

  it('the angle dimension follows when a line moves', () => {
    const doc = twoLines();
    const a = edgeOf(doc, 'a', { x: 25, y: 0 });
    const b = edgeOf(doc, 'b', { x: 15, y: 20 });
    const placed = applySketchTarget(doc, { type: 'angle', a, b, signs: [1, 1] }, { x: 20, y: 10 }, '', { asDriven: true, dimId: 'da' }).doc;
    const moved = { ...placed, entities: placed.entities.map((e) => (e.id === 'a' ? L('a', [0, 10], [50, 10]) : e)) };
    const dim = dims(syncAssociativeDimensions(moved))[0];
    // New intersection of y = 10 with the line through (0,0) and (30,40).
    expect(dim.p1.x).toBeCloseTo(7.5, 6);
    expect(dim.p1.y).toBeCloseTo(10, 6);
    expect(measureSketchTarget(sketchTargetFromDimension(moved, dim)!)).toBeCloseTo(ACUTE, 6);
  });
});

describe('SKETCHDIM conflicts', () => {
  const ruledCircle = () => ({
    ...docWith(C('c', [0, 0], 7)),
    constraints: [{ id: 'r1', category: 'dimensional' as const, kind: 'radius' as const, entityIds: ['c'], expression: '7', targetValue: 7 }],
  });

  it('names the rule in the way in plain words, outlines it in red and changes nothing', () => {
    const doc = ruledCircle();
    const t: SketchTarget = { type: 'round', round: roundOf(doc, 'c'), radial: 'radius' };
    const res = applySketchTarget(doc, t, { x: 20, y: 0 }, '9', { lang: 'en' });
    expect(res.status).toBe('failed');
    expect(res.doc).toBe(doc);
    expect(res.conflict).toBe(true);
    expect(res.removableIds).toContain('r1');
    expect(res.message).toMatch(/because of the rule “Radius = 7” on the circle/);
    expect(res.message).toMatch(/marked in red/);
    expect(res.message).toMatch(/Add as driven/);
    const bands = sketchConflictBands(doc, res.removableIds);
    expect(bands.length).toBeGreaterThan(8);
    expect(bands.every((b) => b.color === SKETCH_CONFLICT_COLOR && Math.abs(Math.hypot(b.p1.x, b.p1.y) - 7) < 1e-9)).toBe(true);
    // Danish: the same in plain Danish.
    const da = applySketchTarget(doc, t, { x: 20, y: 0 }, '9', { lang: 'da' });
    expect(da.message).toMatch(/på grund af reglen »Radius = 7« på cirkel/);
    // The same value as the rule: added as a driven dimension in parentheses.
    expect(applySketchTarget(doc, t, { x: 20, y: 0 }, '7').status).toBe('driven');
  });

  it('a conflicting sketch dimension is named by its dimension and outlined where it is drawn', () => {
    const doc = docWith(L('h', [0, 0], [80, 3]));
    const a = applySketchDimension(doc, edgeOf(doc, 'h', { x: 1, y: 0 }), 'aligned', { x: 40, y: 20 }, '100', { dimId: 'd1', constraintId: 'c1' }).doc;
    const b = applySketchDimension(a, edgeOf(a, 'h', { x: 1, y: 0 }), 'horizontal', { x: 40, y: -20 }, '50', { dimId: 'd2', constraintId: 'c2' }).doc;
    const tried = trySketchDimensionValue(b, 'd2', '150', 'en');
    expect(tried.status).toBe('failed');
    expect(tried.conflict).toBe(true);
    expect(tried.removableIds).toContain('c1');
    expect(tried.message).toMatch(/the dimension “.*= 100”/);
    expect(tried.message).toMatch(/Make driven/);
    const bands = sketchConflictBands(b, ['c1']);
    expect(bands.length).toBeGreaterThan(0);
    // Make driven: the rule goes, the dimension stays in parentheses, nothing moves.
    const driven = makeDimensionDriven(b, 'd2');
    expect(sketchDimensionConstraint(driven, 'd2')).toBeUndefined();
    expect(dims(driven).find((d) => d.id === 'd2')?.textOverride).toBe('(<>)');
    expect(get<'line'>(driven, 'h')).toEqual(get<'line'>(b, 'h'));
    // And a value that fits still applies through the same path.
    const ok = trySketchDimensionValue(b, 'd2', '60,5', 'en');
    expect(ok.status).toBe('driving');
    expect(Math.abs(get<'line'>(ok.doc, 'h').p2.x - get<'line'>(ok.doc, 'h').p1.x)).toBeCloseTo(60.5, 5);
  });

  it('lists two rules joined in plain language', () => {
    const doc = {
      ...docWith(L('h', [0, 0], [80, 0])),
      constraints: [
        { id: 'g1', category: 'geometric' as const, kind: 'horizontal' as const, entityIds: ['h'] },
        { id: 'k1', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['h'], expression: '80', targetValue: 80 },
      ],
    };
    expect(sketchConflictMessage(doc, ['k1', 'g1'], 'place', 'en')).toMatch(/the rule “.*80” on the line or the rule “Horizontal” on the line/);
    expect(sketchConflictMessage(doc, [], 'place', 'en')).toBeNull();
  });
});

describe('SKETCHDIM command, phase 2', () => {
  it('a circle goes to Diameter placement, R/Ø switch, and 12,5 is read as 12.5 (one Undo step)', () => {
    const doc = docWith(C('c', [0, 0], 7), A('arc', [50, 0], 5, 0, Math.PI));
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const place = handleCommandPoint(pick, { x: 7, y: 0 }, doc, 0.5).nextState!;
    expect(place).toMatchObject({ step: 1, mode: 'PLACE', sketchDim: { radial: 'diameter' } });
    expect(place.options.map((o) => o.keyword)).toEqual(['RADIUS', 'DIAMETER']);
    expect(computeCommandPreview(place, { x: 15, y: 5 }, doc).entities[0]).toMatchObject({ type: 'dimension', dimType: 'diameter' });
    const radius = handleCommandInput(place, 'R', doc, null, 2).nextState!;
    expect(radius.sketchDim?.radial).toBe('radius');
    expect(handleCommandInput(radius, 'Ø', doc, null, 2).nextState?.sketchDim?.radial).toBe('diameter');
    const value = handleCommandPoint(radius, { x: 15, y: 5 }, doc, 0.5).nextState!;
    expect(value).toMatchObject({ step: 2, mode: 'VALUE' });
    expect(value.numbers?.[0]).toBeCloseTo(7, 9);
    expect(sketchDimValueAnchor(value, doc)).not.toBeNull();
    expect(sketchDimValueBoxInfo(value, doc)?.labelKey).toBe('sdBoxRadius');
    const done = handleCommandInput(value, '12,5', doc, null, 2);
    expect(done.pushUndo).toBe(true);
    expect(done.nextState).toMatchObject({ step: 0, mode: 'PICK' });
    const after = done.docPatch!(doc);
    expect(get<'circle'>(after, 'c').radius).toBeCloseTo(12.5, 9);
    expect(after.constraints).toHaveLength(1);
    expect(dims(after)).toHaveLength(1);
    // An arc starts as Radius.
    expect(handleCommandPoint(pick, { x: 50, y: 5 }, doc, 0.5).nextState?.sketchDim?.radial).toBe('radius');
  });

  it('keeps the length ghost and places that length even directly on an adjacent edge', () => {
    const doc = docWith(P('L', [[0, 0], [50, 0], [50, 30]]));
    const pick = startCommand('SKETCHDIM', doc, new Set(['L'])).nextState!;
    const place = handleCommandPoint(pick, { x: 25, y: 0 }, doc, 1).nextState!;
    for (const x of [49.5, 50]) {
      const cursor = { x, y: 15 };
      expect(computeCommandPreview(place, cursor, doc, 8).entities[0]).toMatchObject({ dimType: 'aligned' });
      const value = handleCommandPoint(place, cursor, doc, 1).nextState!;
      expect(value).toMatchObject({ mode: 'VALUE', numbers: [50] });
      expect(sketchDimValueBoxInfo(value, doc)?.labelKey).toBe('sdBoxLength');
    }
  });

  it.each(['SKETCHDIM', 'DCDIAMETER', 'DCRADIUS'])('%s picks the centre or rim, not the whole disc', (cmd) => {
    const doc = docWith(C('c', [0, 0], 10));
    const pick = startCommand(cmd, doc, new Set()).nextState!;
    for (const x of [0, 0.4, 10]) {
      const place = handleCommandPoint(pick, { x, y: 0 }, doc, 0.5).nextState!;
      expect(place.entityIds).toEqual(['c']);
      if (cmd === 'SKETCHDIM') {
        expect(place.sketchDim?.radial).toBe('diameter');
        expect(computeCommandPreview(pick, { x, y: 0 }, doc, 16).rubberBands.length).toBeGreaterThan(0);
      } else expect(place.numbers).toEqual([cmd === 'DCRADIUS' ? 10 : 20]);
    }
    expect(handleCommandPoint(pick, { x: 5, y: 0 }, doc, 0.5).nextState?.step).toBe(0);
  });

  it('angle: click a line, choose Angle, click a second line, the mouse picks the quadrant, then type the angle', () => {
    const doc = twoLines();
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const edgePlace = handleCommandPoint(pick, { x: 25, y: 0 }, doc, 0.5).nextState!;
    expect(edgePlace.sketchDim?.edge?.entityId).toBe('a');
    const second = handleCommandInput(edgePlace, 'ANGLE', doc, null, 2).nextState!;
    expect(second.mode).toBe('PICK_ANGLE');
    expect(handleCommandPoint(second, { x: 25, y: 0 }, doc, 0.5).nextState).toBe(second);
    expect(handleCommandInput(second, 'ALIGNED', doc, null, 2).nextState?.mode).toBe('PLACE');
    const hover = computeCommandPreview(second, { x: 15, y: 20 }, doc, 2);
    expect(hover.entities).toHaveLength(0);
    expect(hover.rubberBands.some((b) => b.color === '#f59e0b')).toBe(true);
    const anglePlace = handleCommandPoint(second, { x: 15, y: 20 }, doc, 0.5).nextState!;
    expect(anglePlace).toMatchObject({ step: 1, mode: 'PLACE', sketchDim: { edge: { entityId: 'a' }, edge2: { entityId: 'b' } } });
    expect(computeCommandPreview(anglePlace, { x: -20, y: 10 }, doc, 2).entities[0]).toMatchObject({ type: 'dimension', dimType: 'angular' });
    const value = handleCommandPoint(anglePlace, { x: 20, y: 10 }, doc, 0.5).nextState!;
    expect(value).toMatchObject({ step: 2, mode: 'VALUE' });
    expect(value.numbers?.[0]).toBeCloseTo(ACUTE, 6);
    expect(sketchDimValueBoxInfo(value, doc)?.labelKey).toBe('sdBoxAngle');
    const after = handleCommandInput(value, '45', doc, null, 2).docPatch!(doc);
    expect(Math.abs(lineDeg(after, 'b') - lineDeg(after, 'a'))).toBeCloseTo(45, 5);
    // Noun-first: two selected lines go straight to the angle placement.
    expect(startCommand('SKETCHDIM', doc, new Set(['a', 'b'])).nextState).toMatchObject({ step: 1, sketchDim: { edge2: { entityId: expect.any(String) } } });
    // Parallel lines are not an angle: the click places the length dimension instead.
    const par = docWith(L('a', [0, 0], [50, 0]), L('p', [0, 5], [50, 5]));
    const parPlace = handleCommandPoint(startCommand('SKETCHDIM', par, new Set()).nextState!, { x: 25, y: 0 }, par, 0.5).nextState!;
    const parValue = handleCommandPoint(parPlace, { x: 25, y: 5 }, par, 0.5);
    expect(parValue.nextState).toMatchObject({ step: 2, mode: 'VALUE' });
    const parPick = handleCommandInput(parPlace, 'ANGLE', par, null, 2).nextState!;
    const rejected = handleCommandPoint(parPick, { x: 25, y: 5 }, par, 0.5);
    expect(rejected.nextState).toBe(parPick);
    expect(rejected.logs?.join(' ')).toMatch(/parallel/);
    expect(handleCommandPoint(parPlace, { x: 25, y: 12 }, par, 0.5).logs ?? []).toEqual([]);
  });

  it('Vertical on a flat edge explains why the dimension stays Aligned (User Test R2 bug 2)', () => {
    const doc = docWith(L('h', [0, 0], [50, 0]), L('s', [60, 0], [90, 30]));
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const place = handleCommandPoint(pick, { x: 25, y: 0 }, doc, 0.5).nextState!;
    const vertical = handleCommandInput(place, 'VERTICAL', doc, null, 2);
    expect(vertical.nextState).toMatchObject({ step: 1, mode: 'PLACE', sketchDim: { orient: 'aligned' } });
    expect(vertical.logs?.join(' ')).toMatch(/measures 0, so the dimension stays \(aligned\)/);
    // Horizontal fits a flat edge: no message, and the direction is taken.
    const horizontal = handleCommandInput(place, 'HORIZONTAL', doc, null, 2);
    expect(horizontal.nextState?.sketchDim?.orient).toBe('horizontal');
    expect(horizontal.logs ?? []).toEqual([]);
    // A direction chosen before the pick is explained the same way.
    const preset = handleCommandInput(pick, 'V', doc, null, 2).nextState!;
    const presetPlace = handleCommandPoint(preset, { x: 25, y: 0 }, doc, 0.5);
    expect(presetPlace.nextState?.sketchDim?.orient).toBe('aligned');
    expect(presetPlace.logs?.join(' ')).toMatch(/measures 0/);
    expect(handleCommandPoint(preset, { x: 75, y: 15 }, doc, 0.5).nextState?.sketchDim?.orient).toBe('vertical');
  });

  it('Esc in the value box goes back to picking, and Esc again ends the tool', () => {
    const doc = docWith(C('c', [0, 0], 7));
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const value = handleCommandPoint(handleCommandPoint(pick, { x: 7, y: 0 }, doc, 0.5).nextState!, { x: 15, y: 5 }, doc, 0.5).nextState!;
    const back = handleCommandInput(value, 'REPICK', doc, null, 2);
    expect(back.docPatch).toBeUndefined();
    expect(back.nextState).toMatchObject({ name: 'SKETCHDIM', step: 0, mode: 'PICK' });
    expect(back.logs?.join(' ')).toMatch(/not added|ikke sat på/);
    expect(handleCommandInput(back.nextState!, '', doc, null, 2).nextState).toBeNull();
  });

  it('a conflict keeps the value box open with the rule outlined in red, and Add as driven applies', () => {
    const doc = {
      ...docWith(C('c', [0, 0], 7)),
      constraints: [{ id: 'r1', category: 'dimensional' as const, kind: 'radius' as const, entityIds: ['c'], expression: '7', targetValue: 7 }],
    };
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const place = handleCommandInput(handleCommandPoint(pick, { x: 7, y: 0 }, doc, 0.5).nextState!, 'RADIUS', doc, null, 2).nextState!;
    const value = handleCommandPoint(place, { x: 15, y: 5 }, doc, 0.5).nextState!;
    const refused = handleCommandInput(value, '9', doc, null, 2);
    expect(refused.docPatch).toBeUndefined();
    expect(refused.nextState).toMatchObject({ step: 2, sketchDim: { blockers: ['r1'] } });
    expect(refused.nextState?.sketchDim?.error).toBeTruthy();
    const red = computeCommandPreview(refused.nextState!, null, doc).rubberBands.filter((b) => b.color === SKETCH_CONFLICT_COLOR);
    expect(red.length).toBeGreaterThan(8);
    const driven = handleCommandInput(refused.nextState!, 'DRIVEN', doc, null, 2);
    const after = driven.docPatch!(doc);
    expect(dims(after)[0].textOverride).toBe('(<>)');
    expect(get<'circle'>(after, 'c').radius).toBe(7);
  });

  it('double-click edit: a driven radius or angle dimension becomes driving with a new value', () => {
    const doc = twoLines();
    const a = edgeOf(doc, 'a', { x: 25, y: 0 });
    const b = edgeOf(doc, 'b', { x: 15, y: 20 });
    const placed = applySketchTarget(doc, { type: 'angle', a, b, signs: [1, 1] }, { x: 20, y: 10 }, '', { asDriven: true, dimId: 'da' }).doc;
    const res = makeDimensionDriving(placed, 'da', '60', 'en');
    expect(res.status).toBe('driving');
    expect(Math.abs(lineDeg(res.doc, 'b') - lineDeg(res.doc, 'a'))).toBeCloseTo(60, 5);
    expect(dims(res.doc)[0].textOverride).toBeUndefined();
    const circ = docWith(C('c', [0, 0], 7));
    const driven = applySketchTarget(circ, { type: 'round', round: roundOf(circ, 'c'), radial: 'diameter' }, { x: 20, y: 0 }, '', { asDriven: true, dimId: 'dd' }).doc;
    const made = makeDimensionDriving(driven, 'dd', '30', 'en');
    expect(made.status).toBe('driving');
    expect(get<'circle'>(made.doc, 'c').radius).toBeCloseTo(15, 9);
  });
});

describe('SKETCHDIM numbers and files', () => {
  it('reads a decimal comma the same way as the command line', () => {
    expect(normalizeSketchExpression('12,5')).toBe('12.5');
    expect(normalizeSketchExpression('12.5')).toBe('12.5');
    expect(normalizeSketchExpression('width')).toBe('width');
    expect(Number(normalizeSketchExpression('(25,4+12,7)/2'))).toBeCloseTo(19.05, 9);
    const doc = docWith(C('c', [0, 0], 7));
    expect(evaluateSketchValue(doc, '12,5', 'en', 'radius')).toEqual({ value: 12.5 });
    expect(evaluateSketchValue(doc, '0', 'en', 'radius')).toMatchObject({ error: expect.stringMatching(/radius must be greater than 0/) });
    expect(evaluateSketchValue(doc, '180', 'en', 'angle')).toMatchObject({ error: expect.stringMatching(/less than 180/) });
  });

  /** A drawing with a driven circle, a curved polyline segment and an angle. */
  const dimensioned = () => {
    let doc = docWith(C('c', [0, 0], 7), P('pl', [[100, 0, 0.5], [120, 0], [120, 30]]), L('a', [0, 100], [50, 100]), L('b', [0, 100], [30, 140]));
    doc = applySketchTarget(doc, { type: 'round', round: roundOf(doc, 'c'), radial: 'diameter' }, { x: 20, y: 5 }, '30', { dimId: 'd1' }).doc;
    const seg = pickSketchTarget(doc, { x: 110, y: -2.5 }, 3).round ?? pickSketchTarget(doc, { x: 110, y: 2.5 }, 3).round!;
    doc = applySketchTarget(doc, { type: 'round', round: seg, radial: 'radius' }, { x: 110, y: -30 }, '20', { dimId: 'd2' }).doc;
    const a = edgeOf(doc, 'a', { x: 25, y: 100 });
    const b = edgeOf(doc, 'b', { x: 15, y: 120 });
    doc = applySketchTarget(doc, { type: 'angle', a, b, signs: [1, 1] }, { x: 20, y: 110 }, '40', { dimId: 'd3' }).doc;
    // Three driving rules, and the two lines that meet at (0, 100) are joined there (skitsemaal-hjoerne-01).
    expect(doc.constraints?.map((c) => c.kind).sort()).toEqual(['angle', 'coincident', 'diameter', 'radius']);
    return doc;
  };
  const geometry = (doc: CadDocument) =>
    doc.entities
      .filter((e) => e.type !== 'dimension')
      .map((e) => (e.type === 'circle' ? [e.center.x, e.center.y, e.radius] : e.type === 'line' ? [e.p1.x, e.p1.y, e.p2.x, e.p2.y] : e.type === 'polyline' ? e.vertices.flatMap((v) => [v.x, v.y, v.bulge ?? 0]) : []));
  const sameGeometry = (x: number[][], y: number[][], digits = 6) => {
    expect(y.length).toBe(x.length);
    x.forEach((row, i) => row.forEach((v, k) => expect(y[i][k]).toBeCloseTo(v, digits)));
  };

  it('saves and reopens in .f2d with the rules and without moving anything', () => {
    const doc = dimensioned();
    const reopened = deserializeProject(serializeProject(doc));
    sameGeometry(geometry(doc), geometry(reopened), 9);
    expect(reopened.constraints?.map((c) => c.kind).sort()).toEqual(['angle', 'coincident', 'diameter', 'radius']);
    expect(dims(reopened).map((d) => d.dimType).sort()).toEqual(['angular', 'diameter', 'radius']);
    // Solving the reopened drawing again changes nothing (the values are already met).
    const solved = solveConstraintsSafe(reopened);
    expect(solved.rolledBack).toBe(false);
    sameGeometry(geometry(doc), geometry(solved.doc), 6);
    for (const d of dims(reopened)) expect(sketchTargetFromDimension(reopened, d)).not.toBeNull();
  });

  it('exports to DXF and DWG and reopens with the same geometry and the dimensions', async () => {
    const doc = dimensioned();
    const fromDxf = parseDxf(writeDxf(doc), 'sketch.dxf');
    const fromDwg = (await parseDwg(writeDwg(doc), 'sketch.dwg')).doc;
    for (const back of [fromDxf, fromDwg]) {
      const circle = back.entities.find((e) => e.type === 'circle') as Extract<CadEntity, { type: 'circle' }>;
      expect(circle.radius).toBeCloseTo(15, 6);
      const pl = back.entities.find((e) => e.type === 'polyline') as PolylineEntity;
      const src = get<'polyline'>(doc, 'pl');
      expect(pl.vertices).toHaveLength(3);
      pl.vertices.forEach((v, i) => {
        expect(v.x).toBeCloseTo(src.vertices[i].x, 6);
        expect(v.y).toBeCloseTo(src.vertices[i].y, 6);
        expect(v.bulge ?? 0).toBeCloseTo(src.vertices[i].bulge ?? 0, 6);
      });
      const lines = back.entities.filter((e): e is Extract<CadEntity, { type: 'line' }> => e.type === 'line');
      expect(lines).toHaveLength(2);
      const ang = (l: Extract<CadEntity, { type: 'line' }>) => (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
      expect(Math.abs(ang(lines[1]) - ang(lines[0]))).toBeCloseTo(40, 5);
      expect(back.entities.filter((e) => e.type === 'dimension').map((e) => (e as DimensionEntity).dimType).sort()).toEqual(['angular', 'diameter', 'radius']);
    }
  });
});
