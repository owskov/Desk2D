/**
 * greb-paa-bundet-01: a bound plate keeps its origin when variables change, a grip on a fully bound figure leaves it
 * where it is (and names the dimension that holds it), and "already determined" says which hole or edge it was for.
 *
 * Fixtures: a rectangle (one closed polyline, as RECTANG draws it) and an L-figure (six lines joined at their ends, as
 * LINE draws it), each with 0, 1 or 4 holes bound 15 (A) from the edges, fully bound (B, H) or partially bound (no H).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type ParametricConstraint } from '../core/types';
import { resolveParameters } from './expressions';
import { solveVariableChange } from './variableChange';
import { constraintUsesAny } from './variableDelete';
import { planBoundGrip } from './boundGrip';
import { redundantRuleFeedback, unboundHoles } from './redundantRule';
import { boundFigureOf, variableChangeAnchors } from './figureOrigin';
import { solveGripPreviewComponent } from './dofAnalyzer';
import { applyEntityGripMove } from '../core/entityOps';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { addRuleKeepingCorners, trySketchDimensionValue, updateRuleKeepingCorners } from './sketchDimension';

type Shape = 'rect' | 'L';
type Bound = 'full' | 'partial';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const DIMS = new Set(['distance', 'horizontalDist', 'verticalDist', 'diameter', 'radius']);
let seq = 0;
const rule = (kind: ParametricConstraint['kind'], entityIds: string[], extra: Partial<ParametricConstraint> = {}): ParametricConstraint =>
  ({ id: `r${++seq}`, category: DIMS.has(kind) ? 'dimensional' : 'geometric', kind, entityIds, ...extra }) as ParametricConstraint;
const line = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const circle = (id: string, x: number, y: number): CadEntity => ({ ...base, id, type: 'circle', center: { x, y }, radius: 4.5 }) as CadEntity;

/** The plate. `holes`: 0, 1 or 4. Partially bound: no height H (and the first hole has no vertical distance). */
function plate(shape: Shape, holes: 0 | 1 | 4, bound: Bound): CadDocument {
  const doc = createBlankDocument();
  const full = bound === 'full';
  const entities: CadEntity[] = [];
  const cons: ParametricConstraint[] = [];
  if (shape === 'rect') {
    entities.push({ ...base, id: 'pl', type: 'polyline', closed: true, vertices: [[0, 0], [200, 0], [200, 120], [0, 120]].map(([x, y]) => ({ x, y, bulge: 0 })) } as CadEntity);
    cons.push(
      rule('horizontal', ['pl'], { pointIndices: [0, 1] }), rule('horizontal', ['pl'], { pointIndices: [2, 3] }),
      rule('vertical', ['pl'], { pointIndices: [1, 2] }), rule('vertical', ['pl'], { pointIndices: [3, 0] }),
      rule('distance', ['pl'], { id: 'dB', expression: 'B', pointIndices: [0, 1] }),
    );
    // H measured top-down, as the user in the report picked it (its first point is the upper corner).
    if (full) cons.push(rule('distance', ['pl'], { id: 'dH', expression: 'H', pointIndices: [3, 0] }));
  } else {
    entities.push(
      line('l0', [0, 0], [200, 0]), line('l1', [200, 0], [200, 60]), line('l2', [200, 60], [80, 60]),
      line('l3', [80, 60], [80, 120]), line('l4', [80, 120], [0, 120]), line('l5', [0, 120], [0, 0]),
    );
    for (let k = 0; k < 6; k++) cons.push(rule('coincident', [`l${k}`, `l${(k + 1) % 6}`], { pointIndices: [1, 0] }));
    for (const k of [0, 2, 4]) cons.push(rule('horizontal', [`l${k}`]));
    for (const k of [1, 3, 5]) cons.push(rule('vertical', [`l${k}`]));
    cons.push(
      rule('distance', ['l0'], { id: 'dB', expression: 'B', pointIndices: [0, 1] }),
      rule('distance', ['l1'], { id: 'dE', expression: 'E', pointIndices: [0, 1] }),
      rule('distance', ['l2'], { id: 'dC', expression: 'C', pointIndices: [0, 1] }),
    );
    if (full) cons.push(rule('distance', ['l5'], { id: 'dH', expression: 'H', pointIndices: [0, 1] }));
  }
  // Holes 15 (A) in from the corners: lower left, lower right, upper right (of the L: of its low part), upper left.
  const ref = (corner: 'll' | 'lr' | 'ur' | 'ul'): [string, number] =>
    shape === 'rect'
      ? ['pl', { ll: 0, lr: 1, ur: 2, ul: 3 }[corner]]
      : ({ ll: ['l0', 0], lr: ['l0', 1], ur: ['l1', 1], ul: ['l5', 0] } as Record<string, [string, number]>)[corner];
  const spots: Array<{ id: string; x: number; y: number; corner: 'll' | 'lr' | 'ur' | 'ul' }> = [
    { id: 'h1', x: 15, y: 15, corner: 'll' as const },
    { id: 'h2', x: 185, y: 15, corner: 'lr' as const },
    { id: 'h3', x: 185, y: shape === 'rect' ? 105 : 45, corner: 'ur' as const },
    { id: 'h4', x: 15, y: 105, corner: 'ul' as const },
  ].slice(0, holes);
  for (const s of spots) {
    entities.push(circle(s.id, s.x, s.y));
    const [eid, idx] = ref(s.corner);
    const left = s.corner === 'll' || s.corner === 'ul';
    const low = s.corner === 'll' || s.corner === 'lr';
    cons.push(left
      ? rule('horizontalDist', [eid, s.id], { expression: 'A', pointIndices: [idx, 2] })
      : rule('horizontalDist', [s.id, eid], { expression: 'A', pointIndices: [2, idx] }));
    // Partially bound: the first hole lacks its vertical distance (the misclick from the report).
    if (full || s.id !== 'h1') {
      cons.push(low
        ? rule('verticalDist', [eid, s.id], { expression: 'A', pointIndices: [idx, 2] })
        : rule('verticalDist', [s.id, eid], { expression: 'A', pointIndices: [2, idx] }));
    }
    cons.push(s.id === 'h1' ? rule('diameter', ['h1'], { expression: 'D' }) : rule('equal', ['h1', s.id]));
  }
  doc.entities = entities;
  doc.constraints = cons;
  doc.parameters = resolveParameters([
    { name: 'B', expression: '200', value: 200 }, { name: 'H', expression: '120', value: 120 },
    { name: 'C', expression: '120', value: 120 }, { name: 'E', expression: '60', value: 60 },
    { name: 'D', expression: '9', value: 9 }, { name: 'A', expression: '15', value: 15 },
  ]).resolved;
  return doc;
}

/** What the Parameters panel does when a variable gets a new value. */
function setVar(doc: CadDocument, name: string, value: number): CadDocument {
  const params = (doc.parameters ?? []).map((p) => (p.name === name ? { ...p, expression: String(value) } : p));
  const withParams = { ...doc, parameters: resolveParameters(params).resolved };
  const driven = (doc.constraints ?? []).filter((c) => constraintUsesAny(c, new Set([name])));
  if (!driven.length) return withParams;
  const res = solveVariableChange(doc, withParams, driven, 'failed');
  if (!res.ok) throw new Error(`${name}=${value}: ${res.message}`);
  return res.doc;
}

const r3 = (v: number) => Number(v.toFixed(3)) + 0;
const pt = (p: { x: number; y: number }): [number, number] => [r3(p.x), r3(p.y)];
const byId = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id)!;
function corners(doc: CadDocument, shape: Shape): Array<[number, number]> {
  if (shape === 'rect') return (byId(doc, 'pl') as Extract<CadEntity, { type: 'polyline' }>).vertices.map(pt);
  return [0, 1, 2, 3, 4, 5].map((k) => pt((byId(doc, `l${k}`) as Extract<CadEntity, { type: 'line' }>).p1));
}
const centres = (doc: CadDocument) =>
  doc.entities.filter((e): e is Extract<CadEntity, { type: 'circle' }> => e.type === 'circle').map((c) => [c.id, ...pt(c.center)]);

/** The expected outline for B × H (L: notch C wide, low part E high). */
function expectedCorners(shape: Shape, B: number, H: number, C = 120, E = 60): Array<[number, number]> {
  return shape === 'rect'
    ? [[0, 0], [B, 0], [B, H], [0, H]]
    : [[0, 0], [B, 0], [B, E], [B - C, E], [B - C, H], [0, H]];
}
function expectedHoles(shape: Shape, holes: number, B: number, H: number, A = 15, E = 60) {
  return [
    ['h1', A, A], ['h2', B - A, A], ['h3', B - A, (shape === 'rect' ? H : E) - A], ['h4', A, H - A],
  ].slice(0, holes);
}

/** Facit rows for the report (printed as `FACIT {json}` only when D2D_FACIT is set). */
const FACIT_ON = Boolean((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.D2D_FACIT);
const facit = (row: Record<string, unknown>) => {
  if (FACIT_ON) console.log(`FACIT ${JSON.stringify(row)}`);
};

const SHAPES: Shape[] = ['rect', 'L'];
const HOLES: Array<0 | 1 | 4> = [0, 1, 4];

describe('variables: the lower left corner stays at 0,0 and holes follow their dimensions', () => {
  it('the report case: 200×120 → 300×150 gives (0,0) (300,0) (300,150) (0,150), not (0.714; −29.286)', () => {
    let doc = setVar(plate('rect', 4, 'full'), 'B', 300);
    doc = setVar(doc, 'H', 150);
    expect(corners(doc, 'rect')).toEqual([[0, 0], [300, 0], [300, 150], [0, 150]]);
    expect(centres(doc)).toEqual(expectedHoles('rect', 4, 300, 150));
  });

  for (const shape of SHAPES) {
    for (const holes of HOLES) {
      for (const bound of ['full', 'partial'] as Bound[]) {
        for (const [dir, B, H] of [['up', 300, 150], ['down', 150, 100]] as const) {
          it(`${shape}, ${holes} holes, ${bound}: B=${B}${bound === 'full' ? `, H=${H}` : ''} (${dir})`, () => {
            let doc = setVar(plate(shape, holes, bound), 'B', B);
            if (bound === 'full') doc = setVar(doc, 'H', H);
            const h = bound === 'full' ? H : 120;
            expect(corners(doc, shape)).toEqual(expectedCorners(shape, B, h));
            expect(centres(doc)).toEqual(expectedHoles(shape, holes, B, h));
            facit({ kind: 'var', shape, holes, bound, dir, B, H: h, corners: corners(doc, shape), holesAt: centres(doc) });
          });
        }
      }
    }
  }

  it('variables up and down again come back exactly (variant 1 → 2 → 1)', () => {
    const start = plate('rect', 4, 'full');
    let doc = setVar(setVar(start, 'B', 300), 'H', 150);
    doc = setVar(setVar(doc, 'A', 20), 'D', 11);
    expect(corners(doc, 'rect')).toEqual([[0, 0], [300, 0], [300, 150], [0, 150]]);
    expect(centres(doc)).toEqual(expectedHoles('rect', 4, 300, 150, 20));
    doc = setVar(setVar(doc, 'B', 200), 'H', 120);
    doc = setVar(setVar(doc, 'A', 15), 'D', 9);
    expect(corners(doc, 'rect')).toEqual(corners(start, 'rect'));
    expect(centres(doc)).toEqual(centres(start));
  });

  it('changing the hole distance A moves the holes, never the plate', () => {
    const doc = setVar(plate('rect', 4, 'full'), 'A', 20);
    expect(corners(doc, 'rect')).toEqual([[0, 0], [200, 0], [200, 120], [0, 120]]);
    expect(centres(doc)).toEqual(expectedHoles('rect', 4, 200, 120, 20));
  });

  it('a point the user locked holds instead of the lower left corner', () => {
    const doc0 = plate('rect', 0, 'full');
    doc0.constraints = [...doc0.constraints!, rule('fix', ['pl'], { pointIndices: [2], anchorPoints: [{ x: 200, y: 120 }] })];
    expect(boundFigureOf(doc0, 'pl')?.origin).toBeNull();
    const doc = setVar(setVar(doc0, 'B', 300), 'H', 150);
    const c = corners(doc, 'rect');
    expect(c[2]).toEqual([200, 120]);
    expect(r3(c[1][0] - c[0][0])).toBe(300);
    expect(r3(c[2][1] - c[1][1])).toBe(150);
  });

  it('an open sketch (one dimensioned line) keeps the old anchors', () => {
    const doc = createBlankDocument();
    doc.entities = [line('a', [0, 0], [50, 0])];
    doc.constraints = [rule('distance', ['a'], { pointIndices: [0, 1], expression: 'B' })];
    expect(variableChangeAnchors(doc, doc.constraints)).toEqual({ entityIds: [], points: [{ entityId: 'a', index: 0 }] });
  });

  it('survives .f2d save and reopen: the reopened plate changes the same way', () => {
    const reopened = deserializeProject(serializeProject(plate('L', 4, 'full')));
    const doc = setVar(setVar(reopened, 'B', 300), 'H', 150);
    expect(corners(doc, 'L')).toEqual(expectedCorners('L', 300, 150));
    expect(centres(doc)).toEqual(expectedHoles('L', 4, 300, 150));
    const again = deserializeProject(serializeProject(doc));
    expect(corners(again, 'L')).toEqual(expectedCorners('L', 300, 150));
    expect(again.parameters?.find((p) => p.name === 'B')?.value).toBe(300);
  });
});

describe('direct badge, list and sketch-dimension edits keep the bound figure origin (same as PARAMETERS)', () => {
  /** Bound rectangle (0,0)-(100,60) with W on the chosen horizontal side and H on the chosen vertical side. */
  function rectWithDims(wSide: 'bottom' | 'top', hSide: 'left' | 'right'): CadDocument {
    const doc = createBlankDocument();
    doc.entities = [{
      ...base,
      id: 'pl',
      type: 'polyline',
      closed: true,
      vertices: [[0, 0], [100, 0], [100, 60], [0, 60]].map(([x, y]) => ({ x, y, bulge: 0 })),
    } as CadEntity];
    doc.constraints = [
      rule('horizontal', ['pl'], { pointIndices: [0, 1] }),
      rule('horizontal', ['pl'], { pointIndices: [2, 3] }),
      rule('vertical', ['pl'], { pointIndices: [1, 2] }),
      rule('vertical', ['pl'], { pointIndices: [3, 0] }),
      rule('distance', ['pl'], { id: 'dW', expression: 'W', pointIndices: wSide === 'top' ? [2, 3] : [0, 1] }),
      rule('distance', ['pl'], { id: 'dH', expression: 'H', pointIndices: hSide === 'right' ? [1, 2] : [3, 0] }),
    ];
    doc.parameters = resolveParameters([
      { name: 'W', expression: '100', value: 100 },
      { name: 'H', expression: '60', value: 60 },
    ]).resolved;
    return doc;
  }

  it('report case: editing W to W+40 directly on top edge keeps (0,0), and save/reopen + PARAMETERS W=60 returns to (0,0)-(100,60)', () => {
    const start = rectWithDims('top', 'right');
    const edit = updateRuleKeepingCorners(start, 'dW', { expression: 'W+40' });
    expect(edit.ok).toBe(true);
    if (!edit.ok) return;
    expect(corners(edit.doc, 'rect')).toEqual([[0, 0], [140, 0], [140, 60], [0, 60]]);

    // Same edit after save & reopen, then W=60 in PARAMETERS (so W+40 = 100): zero drift!
    const reopened = deserializeProject(serializeProject(edit.doc));
    const back = setVar(reopened, 'W', 60);
    expect(corners(back, 'rect')).toEqual([[0, 0], [100, 0], [100, 60], [0, 60]]);

    // Direct edit gives the exact same geometry as PARAMETERS for the same target size.
    const viaParams = setVar(start, 'W', 140);
    expect(corners(edit.doc, 'rect')).toEqual(corners(viaParams, 'rect'));
  });

  it('all four sides, larger and smaller values, keep (0,0) via updateRuleKeepingCorners and sketch dimensions', () => {
    for (const wSide of ['bottom', 'top'] as const) {
      for (const hSide of ['left', 'right'] as const) {
        const doc0 = rectWithDims(wSide, hSide);
        for (const [w, h] of [[140, 90], [70, 40]] as const) {
          const r1 = updateRuleKeepingCorners(doc0, 'dW', { expression: String(w), targetValue: w });
          expect(r1.ok, `${wSide}/${hSide} W=${w}`).toBe(true);
          if (!r1.ok) continue;
          const r2 = updateRuleKeepingCorners(r1.doc, 'dH', { expression: String(h), targetValue: h });
          expect(r2.ok, `${wSide}/${hSide} H=${h}`).toBe(true);
          if (!r2.ok) continue;
          expect(corners(r2.doc, 'rect'), `${wSide}/${hSide} ${w}x${h}`).toEqual([[0, 0], [w, 0], [w, h], [0, h]]);
        }
      }
    }

    // Sketch dimension on the top edge (v2->v3) edited via trySketchDimensionValue keeps (0,0).
    const docS = rectWithDims('top', 'right');
    docS.entities.push({
      ...base,
      id: 'dimW',
      type: 'dimension',
      dimType: 'aligned',
      p1: { x: 100, y: 60 },
      p2: { x: 0, y: 60 },
      textPos: { x: 50, y: 75 },
    } as CadEntity);
    docS.constraints = docS.constraints!.map((c) => (c.id === 'dW' ? { ...c, dimensionId: 'dimW' } : c));
    const bigger = trySketchDimensionValue(docS, 'dimW', '140');
    expect(bigger.status).toBe('driving');
    expect(corners(bigger.doc, 'rect')).toEqual([[0, 0], [140, 0], [140, 60], [0, 60]]);
    const smaller = trySketchDimensionValue(bigger.doc, 'dimW', '75');
    expect(smaller.status).toBe('driving');
    expect(corners(smaller.doc, 'rect')).toEqual([[0, 0], [75, 0], [75, 60], [0, 60]]);
  });

  it('a user GCFIX wins over the default lower-left origin', () => {
    const doc = rectWithDims('top', 'right');
    doc.constraints = [
      ...doc.constraints!,
      rule('fix', ['pl'], { pointIndices: [2], anchorPoints: [{ x: 100, y: 60 }] }),
    ];
    const res = updateRuleKeepingCorners(doc, 'dW', { expression: 'W+40' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const c = corners(res.doc, 'rect');
    expect(c[2]).toEqual([100, 60]);
    expect(c[0]).toEqual([-40, 0]);
    expect(c[1]).toEqual([100, 0]);
    expect(c[3]).toEqual([-40, 60]);
  });

  it('rounded corners (bulge polyline and 4 lines + 4 fillet arcs) keep lower-left origin on badge edit and PARAMETERS', () => {
    // A) Closed polyline with 4 rounded corners R=10: (10,0)-(90,0) arc (100,10)-(100,50) arc (90,60)-(10,60) arc (0,50)-(0,10) arc
    const b90 = Math.tan(Math.PI / 8);
    const polyDoc = createBlankDocument();
    polyDoc.entities = [{
      ...base,
      id: 'pl',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 10, y: 0, bulge: 0 }, { x: 90, y: 0, bulge: b90 },
        { x: 100, y: 10, bulge: 0 }, { x: 100, y: 50, bulge: b90 },
        { x: 90, y: 60, bulge: 0 }, { x: 10, y: 60, bulge: b90 },
        { x: 0, y: 50, bulge: 0 }, { x: 0, y: 10, bulge: b90 },
      ],
    } as CadEntity];
    polyDoc.constraints = [
      rule('horizontal', ['pl'], { pointIndices: [0, 1] }),
      rule('vertical', ['pl'], { pointIndices: [2, 3] }),
      rule('horizontal', ['pl'], { pointIndices: [4, 5] }),
      rule('vertical', ['pl'], { pointIndices: [6, 7] }),
      rule('radius', ['pl'], { pointIndices: [1, 2], targetValue: 10 }),
      rule('radius', ['pl'], { pointIndices: [3, 4], targetValue: 10 }),
      rule('radius', ['pl'], { pointIndices: [5, 6], targetValue: 10 }),
      rule('radius', ['pl'], { pointIndices: [7, 0], targetValue: 10 }),
      rule('distance', ['pl'], { id: 'dTop', expression: 'W', pointIndices: [4, 5] }),
      rule('distance', ['pl'], { id: 'dRight', expression: 'H', pointIndices: [2, 3] }),
    ];
    polyDoc.parameters = resolveParameters([
      { name: 'W', expression: '80', value: 80 },
      { name: 'H', expression: '40', value: 40 },
    ]).resolved;
    const polyRes = updateRuleKeepingCorners(polyDoc, 'dTop', { expression: 'W+40' });
    expect(polyRes.ok).toBe(true);
    if (polyRes.ok) {
      const verts = (byId(polyRes.doc, 'pl') as Extract<CadEntity, { type: 'polyline' }>).vertices;
      // Lower-left vertex (10,0) stays pinned (same as PARAMETERS) and the top edge grows to 120.
      expect(pt(verts[0])).toEqual([10, 0]);
      expect(r3(Math.abs(verts[4].x - verts[5].x))).toBe(120);
      const viaParams = setVar(polyDoc, 'W', 120);
      expect(verts.map(pt)).toEqual((byId(viaParams, 'pl') as Extract<CadEntity, { type: 'polyline' }>).vertices.map(pt));
    }

    // B) 4 lines + 4 fillet arcs forming a closed rounded rectangle (0,0)-(100,60), R=10.
    const arc = (id: string, cx: number, cy: number, startAngle: number, endAngle: number): CadEntity =>
      ({ ...base, id, type: 'arc', center: { x: cx, y: cy }, radius: 10, startAngle, endAngle }) as CadEntity;
    const arcDoc = createBlankDocument();
    arcDoc.entities = [
      line('lb', [10, 0], [90, 0]),
      arc('a0', 90, 10, -Math.PI / 2, 0),
      line('lr', [100, 10], [100, 50]),
      arc('a1', 90, 50, 0, Math.PI / 2),
      line('lt', [90, 60], [10, 60]),
      arc('a2', 10, 50, Math.PI / 2, Math.PI),
      line('ll', [0, 50], [0, 10]),
      arc('a3', 10, 10, Math.PI, 1.5 * Math.PI),
    ];
    arcDoc.constraints = [
      rule('coincident', ['lb', 'a0'], { pointIndices: [1, 0] }),
      rule('coincident', ['a0', 'lr'], { pointIndices: [1, 0] }),
      rule('coincident', ['lr', 'a1'], { pointIndices: [1, 0] }),
      rule('coincident', ['a1', 'lt'], { pointIndices: [1, 0] }),
      rule('coincident', ['lt', 'a2'], { pointIndices: [1, 0] }),
      rule('coincident', ['a2', 'll'], { pointIndices: [1, 0] }),
      rule('coincident', ['ll', 'a3'], { pointIndices: [1, 0] }),
      rule('coincident', ['a3', 'lb'], { pointIndices: [1, 0] }),
      rule('horizontal', ['lb']),
      rule('vertical', ['lr']),
      rule('horizontal', ['lt']),
      rule('vertical', ['ll']),
      rule('radius', ['a0'], { targetValue: 10 }),
      rule('radius', ['a1'], { targetValue: 10 }),
      rule('radius', ['a2'], { targetValue: 10 }),
      rule('radius', ['a3'], { targetValue: 10 }),
      rule('distance', ['lt'], { id: 'dTop', expression: 'W', pointIndices: [0, 1] }),
      rule('distance', ['lr'], { id: 'dRight', expression: 'H', pointIndices: [0, 1] }),
    ];
    arcDoc.parameters = resolveParameters([
      { name: 'W', expression: '80', value: 80 },
      { name: 'H', expression: '40', value: 40 },
    ]).resolved;
    expect(boundFigureOf(arcDoc, 'lt')?.origin).toEqual({ entityId: 'lb', index: 0, at: { x: 10, y: 0 } });
    const arcRes = updateRuleKeepingCorners(arcDoc, 'dTop', { expression: 'W+40' });
    expect(arcRes.ok).toBe(true);
    if (arcRes.ok) {
      const lb = byId(arcRes.doc, 'lb') as Extract<CadEntity, { type: 'line' }>;
      const lt = byId(arcRes.doc, 'lt') as Extract<CadEntity, { type: 'line' }>;
      expect(pt(lb.p1)).toEqual([10, 0]);
      expect(r3(Math.abs(lt.p2.x - lt.p1.x))).toBe(120);
      const viaParams = setVar(arcDoc, 'W', 120);
      expect(pt((byId(viaParams, 'lb') as Extract<CadEntity, { type: 'line' }>).p1)).toEqual([10, 0]);
    }
  });
});

/** Grips per shape: corner, edge (a line's middle grip; a polyline has none) and middle (a hole's centre). */
type GripCase = { id: string; grip: string; to: { x: number; y: number } } | null;
const GRIPS: Record<Shape, Record<'corner' | 'edge' | 'middle', GripCase>> = {
  rect: { corner: { id: 'pl', grip: 'v2', to: { x: 230, y: 150 } }, edge: null, middle: { id: 'h1', grip: 'center', to: { x: 30, y: 30 } } },
  L: { corner: { id: 'l5', grip: 'p1', to: { x: -20, y: 150 } }, edge: { id: 'l4', grip: 'mid', to: { x: 50, y: 150 } }, middle: { id: 'h1', grip: 'center', to: { x: 30, y: 30 } } },
};

describe('grips on a bound figure: the figure stays, free corners follow', () => {
  for (const shape of SHAPES) {
    for (const holes of HOLES) {
      for (const bound of ['full', 'partial'] as Bound[]) {
        for (const where of ['corner', 'edge', 'middle'] as const) {
          const g = GRIPS[shape][where];
          if (!g || (where === 'middle' && holes === 0)) continue;
          it(`${shape}, ${holes} holes, ${bound}: grip on the ${where}`, () => {
            const doc = plate(shape, holes, bound);
            const res = planBoundGrip(doc, g.id, g.grip, g.to);
            const row: Record<string, unknown> = { kind: 'grip', shape, holes, bound, where, result: res.kind };
            if (bound === 'full') {
              // Fully bound: nothing moves, the message names the holding dimension, never "applied".
              expect(res.kind).toBe('held');
              if (res.kind !== 'held') return;
              expect(res.message).toMatch(/^Nothing changed: ".+" (holds|and ".+" hold) this point/);
              expect(res.message).not.toMatch(/applied/i);
              expect(res.blockerIds.length).toBeGreaterThan(0);
              expect(res.actionLabel).toMatch(/^Change [A-Z]$/);
              row.message = res.message;
            } else {
              expect(res.kind).toBe('moved');
              if (res.kind !== 'moved') return;
              const c = corners(res.doc, shape);
              if (where === 'middle') {
                // The hole is bound across (x) but free up and down: it follows the mouse in y only.
                expect(centres(res.doc)[0]).toEqual(['h1', 15, 30]);
                expect(c).toEqual(expectedCorners(shape, 200, 120));
              } else {
                // The origin stays and the bound width holds; the free height follows the grip to 150.
                expect(c).toEqual(expectedCorners(shape, 200, 150));
                expect(centres(res.doc)).toEqual(expectedHoles(shape, holes, 200, 150).map((h) => (h[0] === 'h1' ? ['h1', 15, 15] : h)));
              }
              row.corners = c;
              row.holesAt = centres(res.doc);
              row.note = res.note;
            }
            facit(row);
          });
        }
      }
    }
  }

  it('the held message offers one click to change the variable that holds the point', () => {
    const res = planBoundGrip(plate('rect', 0, 'full'), 'pl', 'v2', { x: 230, y: 150 });
    expect(res).toMatchObject({ kind: 'held', blockerIds: ['dB', 'dH'], actionLabel: 'Change B' });
    if (res.kind === 'held') expect(res.message).toContain('"Length / distance = B (200)" and "Length / distance = H (120)"');
  });

  it('the live preview shows a fully bound plate in place (no sliding)', () => {
    const doc = plate('rect', 4, 'full');
    const pl = byId(doc, 'pl');
    const preview = solveGripPreviewComponent(doc, pl, applyEntityGripMove(pl, 'v2', { x: 230, y: 150 }));
    const shown = preview.find((e) => e.id === 'pl') as Extract<CadEntity, { type: 'polyline' }>;
    expect(shown.vertices.map(pt)).toEqual([[0, 0], [200, 0], [200, 120], [0, 120]]);
  });

  it("a grip on a figure with the user's own Fix keeps the ordinary grip commit", () => {
    const doc = plate('rect', 0, 'full');
    doc.constraints = [...doc.constraints!, rule('fix', ['pl'], { pointIndices: [0], anchorPoints: [{ x: 0, y: 0 }] })];
    expect(planBoundGrip(doc, 'pl', 'v2', { x: 230, y: 150 }).kind).toBe('ordinary');
  });

  it('objects without rules keep the ordinary grip', () => {
    const doc = plate('rect', 0, 'full');
    doc.entities = [...doc.entities, circle('free', 100, 60)];
    expect(planBoundGrip(doc, 'free', 'center', { x: 110, y: 70 }).kind).toBe('ordinary');
  });
});

describe('elapsed time cannot change which dimensions hold a grip', () => {
  afterEach(() => vi.restoreAllMocks());
  for (const shape of SHAPES) {
    for (const where of ['corner', 'edge', 'middle'] as const) {
      const g = GRIPS[shape][where];
      if (!g) continue;
      it(`${shape}, 4 holes, full: grip on the ${where} names the same dimensions, also after save and reopen`, () => {
        const fresh = plate(shape, 4, 'full');
        const reopened = deserializeProject(serializeProject(fresh));
        const ids = where === 'middle'
          ? fresh.constraints!.filter(c => c.entityIds.includes('h1') && (c.kind === 'horizontalDist' || c.kind === 'verticalDist')).map(c => c.id)
          : shape === 'rect' ? ['dB', 'dH'] : where === 'edge' ? ['dB', 'dC'] : ['dH'];
        const answer = (doc: CadDocument) => {
          const res = planBoundGrip(doc, g.id, g.grip, g.to);
          expect(corners(doc, shape)).toEqual(expectedCorners(shape, 200, 120));
          expect(centres(doc)).toEqual(expectedHoles(shape, 4, 200, 120));
          expect(res).toMatchObject({ kind: 'held', blockerIds: ids });
          return res;
        };
        const expected = answer(fresh);
        if (where === 'edge') {
          expect(expected).toMatchObject({
            message: expect.stringContaining('"Length / distance = B (200)" and "Length / distance = C (120)"'),
            actionLabel: 'Change B',
          });
        }
        // Advance beyond the former 150 ms deadline between any two clock reads, without sleeping.
        let t = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => (t += 1000));
        vi.spyOn(Date, 'now').mockImplementation(() => (t += 1000));
        expect(answer(fresh)).toEqual(expected);
        expect(answer(reopened)).toEqual(expected);
      });
    }
  }
});

describe('"already determined" says which hole or edge and shows the free holes', () => {
  it('names the hole picked twice and lists the hole that is still free (the report case)', () => {
    const doc = plate('rect', 4, 'partial');
    // The upper left hole is already bound across; the lower left hole lacks its vertical distance.
    const again = rule('horizontalDist', ['pl', 'h4'], { expression: 'A', pointIndices: [3, 2] });
    const res = addRuleKeepingCorners(doc, again);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('redundant');
    const fb = redundantRuleFeedback(doc, again);
    expect(fb.message).toBe(
      'Horizontal distance on Circle Ø9 (15, 105) is already determined by existing constraints — nothing added. '
      + 'Still not bound to the outline: 1 hole (Circle Ø9 (15, 15)), shown on the drawing.',
    );
    expect(fb.highlightIds).toEqual(['h4', 'h1']);
    facit({ kind: 'redundant', message: fb.message, highlight: fb.highlightIds });
  });

  it('says so when every hole is bound', () => {
    const doc = plate('rect', 4, 'full');
    const fb = redundantRuleFeedback(doc, rule('verticalDist', ['pl', 'h1'], { expression: 'A', pointIndices: [0, 2] }));
    expect(fb.message).toBe('Vertical distance on Circle Ø9 (15, 15) is already determined by existing constraints — nothing added. All holes are bound to the outline.');
    expect(fb.unboundHoleIds).toEqual([]);
  });

  it('names the edge of a length that is already determined', () => {
    const doc = plate('rect', 0, 'full');
    const fb = redundantRuleFeedback(doc, rule('distance', ['pl'], { pointIndices: [1, 2], targetValue: 120 }));
    expect(fb.message).toBe('Length / distance on edge (200, 0) – (200, 120) is already determined by existing constraints — nothing added.');
    expect(fb.highlightIds).toEqual(['pl']);
  });

  it('counts a hole without any rule as unbound, in Danish too', () => {
    const doc = plate('L', 4, 'full');
    doc.entities = [...doc.entities, circle('loose', 40, 90)];
    expect(unboundHoles(doc, 'l0').map((h) => h.id)).toEqual(['loose']);
    const fb = redundantRuleFeedback(doc, rule('horizontalDist', ['l0', 'h1'], { expression: 'A', pointIndices: [0, 2] }), 'da');
    expect(fb.message).toBe(
      'Vandret afstand på Cirkel Ø9 (15, 15) er allerede bestemt af eksisterende bindinger — intet tilføjet. '
      + 'Stadig ikke bundet til omridset: 1 hul (Cirkel Ø9 (40, 90)), vist på tegningen.',
    );
  });
});
