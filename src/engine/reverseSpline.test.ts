import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  sampleSplineEntity,
  type CadDocument,
  type CadEntity,
  type LineEntity,
  type SplineEntity,
} from '../libs/core/index';
import { dist, reverseSpline, type Point2D } from '../libs/geom/index';
import { parseDxf } from '../libs/dxf/parser';
import { writeDxf } from '../libs/dxf/writer';
import { deserializeProject, serializeProject } from '../libs/export/index';
import { parseDwg, writeDwgR2000 } from '../libs/dwg/index';
import { solveConstraintsSafe } from '../libs/parametric/index';
import { handleCommandInput, startCommand } from './commandRunner';

// node:fs without Node typings in the app's tsconfig (as in v5GapFeatures.test.ts).
const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string, enc: 'utf8') => string };

/**
 * Expected result (written before the fix): reversing a spline only changes its direction. The curve is
 * the same point for point (also after saving as DXF, DWG and .f2d), the start becomes the end, two
 * reversals give the original spline, and Undo gives the original drawing back.
 */

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const P = (x: number, y: number): Point2D => ({ x, y });

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function oneWay(a: readonly Point2D[], b: readonly Point2D[]): number {
  let worst = 0;
  for (const p of a) {
    let best = Infinity;
    for (let i = 0; i + 1 < b.length; i++) best = Math.min(best, distToSegment(p, b[i], b[i + 1]));
    if (b.length === 1) best = dist(p, b[0]);
    worst = Math.max(worst, best);
  }
  return worst;
}

/** Largest distance between two curves (both ways), on dense samples. */
function deviation(a: readonly Point2D[], b: readonly Point2D[]): number {
  return Math.max(oneWay(a, b), oneWay(b, a));
}

const dense = (e: SplineEntity) => sampleSplineEntity(e, 64);

function sizeOf(pts: readonly Point2D[]): number {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return Math.hypot(x1 - x0, y1 - y0);
}

/** The same curve within 1e-9 of its size, start and end swapped when open. */
function expectSameCurveReversed(before: SplineEntity, after: SplineEntity) {
  const a = dense(before);
  const b = dense(after);
  const tol = Math.max(1e-9, sizeOf(a) * 1e-9);
  expect(deviation(a, b)).toBeLessThan(tol);
  if (!before.closed) {
    expect(dist(a[0], b[b.length - 1])).toBeLessThan(tol);
    expect(dist(a[a.length - 1], b[0])).toBeLessThan(tol);
  }
}

// A non-uniform, rational, clamped CV spline as DWG/DXF files carry it.
const nonUniform = (): SplineEntity => ({
  ...base,
  id: 'nu',
  type: 'spline',
  mode: 'cv',
  degree: 3,
  closed: false,
  points: [P(0, 0), P(10, 30), P(25, -10), P(40, 20), P(60, 5), P(80, 40)],
  knots: [0, 0, 0, 0, 0.1, 0.7, 2, 2, 2, 2],
  weights: [1, 2, 0.5, 3, 1, 1.5],
});

// Unclamped knots (the curve starts off its first CV), longer knot list than the sampler uses.
const unclamped = (): SplineEntity => ({
  ...base,
  id: 'uc',
  type: 'spline',
  mode: 'cv',
  degree: 2,
  closed: false,
  points: [P(0, 0), P(5, 12), P(15, 14), P(22, 2), P(35, 9)],
  knots: [0, 0.5, 1.5, 1.7, 4, 6, 7, 9.5, 99],
});

// A closed spline with an explicit periodic knot vector (wrapped CVs), as AutoCAD writes it.
const closedKnots = (): SplineEntity => ({
  ...base,
  id: 'ck',
  type: 'spline',
  mode: 'cv',
  degree: 3,
  closed: true,
  points: [P(0, 0), P(20, -5), P(30, 15), P(10, 30), P(-5, 12), P(0, 0), P(20, -5), P(30, 15)],
  knots: [0, 1, 2.5, 3, 4.2, 6, 7, 8.5, 9, 10.1, 12, 13],
});

// A closed periodic CV spline without knots whose last point repeats the first, with weights.
const closedRepeat = (): SplineEntity => ({
  ...base,
  id: 'cr',
  type: 'spline',
  mode: 'cv',
  degree: 3,
  closed: true,
  points: [P(0, 0), P(30, 0), P(40, 25), P(10, 35), P(0, 0)],
  weights: [3, 1, 2, 0.5, 1],
});

const fitOpen = (): SplineEntity => ({
  ...base,
  id: 'fo',
  type: 'spline',
  mode: 'fit',
  closed: false,
  points: [P(0, 0), P(3, 8), P(20, 9), P(24, -4), P(50, 2)],
});

const fitClosed = (): SplineEntity => ({
  ...base,
  id: 'fc',
  type: 'spline',
  closed: true,
  points: [P(0, 0), P(30, 4), P(35, 30), P(-2, 22)],
});

const allCases = () => [nonUniform(), unclamped(), closedKnots(), closedRepeat(), fitOpen(), fitClosed()];

function docWith(...entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('ReverseSpline', 'mm');
  doc.entities = entities;
  return doc;
}

function runReverse(doc: CadDocument, ids: string[]) {
  const res = startCommand('REVERSE', doc, new Set(ids));
  expect(res.pushUndo).toBe(true);
  return { res, doc: res.docPatch!(doc) };
}

function runSplineditReverse(doc: CadDocument, id: string): CadDocument {
  const st = startCommand('SPLINEDIT', doc, new Set([id])).nextState!;
  const res = handleCommandInput(st, 'R', doc, null, 2);
  expect(res.pushUndo).toBe(true);
  return res.docPatch!(doc);
}

const splineById = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as SplineEntity;

describe('reverseSpline: one shared reversal for every spline', () => {
  it.each(allCases().map((s) => [s.id, s] as const))('%s keeps the curve and swaps start and end', (_id, sp) => {
    expectSameCurveReversed(sp, reverseSpline(sp));
  });

  it.each(allCases().map((s) => [s.id, s] as const))('%s reversed twice is the original spline', (_id, sp) => {
    const twice = reverseSpline(reverseSpline(sp));
    expect(twice.points).toEqual(sp.points);
    expect(twice.weights).toEqual(sp.weights);
    if (sp.knots) {
      expect(twice.knots).toHaveLength(sp.knots.length);
      twice.knots!.forEach((k, i) => expect(k).toBeCloseTo(sp.knots![i], 12));
    } else {
      expect(twice.knots).toBeUndefined();
    }
    expect({ ...twice, points: sp.points, knots: sp.knots, weights: sp.weights }).toEqual(sp);
  });

  it('never changes the spline it is given', () => {
    const sp = nonUniform();
    const copy = structuredClone(sp);
    reverseSpline(sp);
    expect(sp).toEqual(copy);
  });
});

describe('REVERSE, SPLINEDIT Reverse and PEDIT keep the spline shape', () => {
  it.each(allCases().map((s) => [s.id, s] as const))('REVERSE on %s keeps the curve', (_id, sp) => {
    const { doc } = runReverse(docWith(sp), [sp.id]);
    expectSameCurveReversed(sp, splineById(doc, sp.id));
  });

  it.each(allCases().map((s) => [s.id, s] as const))('SPLINEDIT Reverse on %s keeps the curve', (_id, sp) => {
    const doc = runSplineditReverse(docWith(sp), sp.id);
    expectSameCurveReversed(sp, splineById(doc, sp.id));
  });

  it('REVERSE and SPLINEDIT Reverse give the same spline', () => {
    for (const sp of allCases()) {
      const viaReverse = splineById(runReverse(docWith(sp), [sp.id]).doc, sp.id);
      const viaSplinedit = splineById(runSplineditReverse(docWith(sp), sp.id), sp.id);
      expect(viaSplinedit).toEqual(viaReverse);
    }
  });

  it('REVERSE twice gives the original drawing back', () => {
    const doc0 = docWith(...allCases());
    const ids = doc0.entities.map((e) => e.id);
    const once = runReverse(doc0, ids).doc;
    const twice = runReverse(once, ids).doc;
    for (const sp of doc0.entities as SplineEntity[]) {
      const back = splineById(twice, sp.id);
      expect(back.points).toEqual(sp.points);
      expect(back.weights).toEqual(sp.weights);
      expect(deviation(dense(back), dense(sp))).toBeLessThan(1e-9);
    }
  });

  it('Undo restores the original drawing: the command leaves the drawing it was given untouched', () => {
    const doc0 = docWith(...allCases());
    const snapshot = structuredClone(doc0);
    const { res } = runReverse(doc0, doc0.entities.map((e) => e.id));
    // The undo stack keeps the drawing as it was before the command (App.tsx commitDocChange).
    expect(res.pushUndo).toBe(true);
    expect(doc0).toEqual(snapshot);
  });

  it('PEDIT Reverse runs through REVERSE and keeps a polyline exact', () => {
    const doc = docWith({
      ...base,
      id: 'pl',
      type: 'polyline',
      closed: false,
      vertices: [{ x: 0, y: 0, bulge: 0.4 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
    });
    const st = startCommand('PEDIT', doc, new Set(['pl'])).nextState!;
    const res = handleCommandInput(st, 'R', doc, null, 2);
    expect(res.pushUndo).toBe(true);
    const out = res.docPatch!(doc).entities[0];
    expect(out.type === 'polyline' && out.vertices.map((v) => [v.x, v.y, v.bulge ?? 0])).toEqual([
      [10, 10, 0],
      [10, 0, -0.4],
      [0, 0, 0],
    ]);
  });
});

describe('a reversed spline is saved with the same shape', () => {
  const reversed = () => {
    const doc0 = docWith(...allCases());
    return { doc0, doc: runReverse(doc0, doc0.entities.map((e) => e.id)).doc };
  };

  it('DXF save and reopen', () => {
    const { doc0, doc } = reversed();
    const back = parseDxf(writeDxf(doc), 'reverse.dxf');
    const splines = back.entities.filter((e): e is SplineEntity => e.type === 'spline');
    expect(splines).toHaveLength(doc0.entities.length);
    doc0.entities.forEach((sp, i) => {
      const a = dense(sp as SplineEntity);
      expect(deviation(a, dense(splines[i]))).toBeLessThan(1e-6 * Math.max(1, sizeOf(a)));
    });
  });

  it('.f2d save and reopen', () => {
    const { doc0, doc } = reversed();
    const back = deserializeProject(serializeProject(doc), 'reverse');
    doc0.entities.forEach((sp) => expectSameCurveReversed(sp as SplineEntity, splineById(back, sp.id)));
  });

  it('DWG save and reopen (written as plain geometry)', async () => {
    const { doc0, doc } = reversed();
    const res = await parseDwg(writeDwgR2000(doc), 'reverse.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    const curves = res.doc.entities.filter((e) => e.type === 'polyline');
    expect(curves).toHaveLength(doc0.entities.length);
    doc0.entities.forEach((sp, i) => {
      const a = dense(sp as SplineEntity);
      const c = curves[i];
      const pts = c.type === 'polyline' ? c.vertices.map((v) => P(v.x, v.y)) : [];
      if (c.type === 'polyline' && c.closed) pts.push(pts[0]);
      // DWG R2000 stores splines as polylines: allow the sampling chord error, never a changed shape.
      expect(deviation(a, pts)).toBeLessThan(sizeOf(a) * 2e-3);
    });
  }, 30000);
});

describe('splines with dimensions and sketch rules', () => {
  it('REVERSE keeps a constrained spline and its neighbour in place and moves the rule to the other end', () => {
    const sp = nonUniform();
    const line: LineEntity = { ...base, id: 'ln', type: 'line', p1: P(0, 0), p2: P(-20, 0) };
    const doc0 = docWith(sp, line);
    doc0.constraints = [
      { id: 'co', category: 'geometric', kind: 'coincident', entityIds: ['nu', 'ln'], pointIndices: [0, 0] },
      { id: 'len', category: 'dimensional', kind: 'distance', entityIds: ['ln'], pointIndices: [0, 1], targetValue: 20, expression: '20' },
    ];
    const { doc } = runReverse(doc0, ['nu']);
    expect(doc.constraints?.find((c) => c.id === 'co')?.pointIndices).toEqual([1, 0]);
    const solved = solveConstraintsSafe(doc);
    expect(solved.rolledBack).toBe(false);
    expectSameCurveReversed(sp, splineById(solved.doc, 'nu'));
    expect((solved.doc.entities.find((e) => e.id === 'ln') as LineEntity).p1).toEqual(P(0, 0));
  });

  it('REVERSE keeps an associative dimension on a spline vertex where it was', () => {
    const sp = nonUniform();
    const doc0 = docWith(sp, {
      ...base,
      id: 'dim',
      type: 'dimension',
      dimType: 'aligned',
      p1: P(0, 0),
      p2: P(80, 40),
      textPos: P(40, 60),
      assocRef1: { entityId: 'nu', pointRole: 'vertex', vertexIndex: 0 },
      assocRef2: { entityId: 'nu', pointRole: 'vertex', vertexIndex: 5 },
    } as CadEntity);
    const { doc } = runReverse(doc0, ['nu']);
    const dim = doc.entities.find((e) => e.id === 'dim');
    expect(dim?.type === 'dimension' && [dim.p1, dim.p2]).toEqual([P(0, 0), P(80, 40)]);
    expectSameCurveReversed(sp, splineById(doc, 'nu'));
  });
});

describe('public DXF files from the finding (finde-fejl-20261224-1612)', () => {
  const files = [
    'r2004-ac1018-example.dxf',
    'r2007-ac1021-example.dxf',
    'r2010-ac1024-example.dxf',
    'r2018-ac1032-curved-hatches.dxf',
    'r2018-ac1032-uncommon.dxf',
  ];

  it.each(files)('%s: REVERSE leaves every spline with the same shape, also after DXF save and reopen', (file) => {
    const doc0 = parseDxf(readFileSync(`test-lab/corpus/public/dxf/${file}`, 'utf8'), file);
    const ids = doc0.entities.filter((e) => e.type === 'spline').map((e) => e.id);
    expect(ids.length).toBeGreaterThan(0);
    const { doc } = runReverse(doc0, ids);
    const reopened = parseDxf(writeDxf(doc), file);
    const reopenedSplines = reopened.entities.filter((e): e is SplineEntity => e.type === 'spline');
    expect(reopenedSplines).toHaveLength(ids.length);
    ids.forEach((id, i) => {
      const before = splineById(doc0, id);
      expectSameCurveReversed(before, splineById(doc, id));
      const a = dense(before);
      expect(deviation(a, dense(reopenedSplines[i]))).toBeLessThan(1e-6 * Math.max(1, sizeOf(a)));
    });
  });

  it.each(files)('%s: every spline, also inside blocks, keeps its shape with reverseSpline', (file) => {
    const doc0 = parseDxf(readFileSync(`test-lab/corpus/public/dxf/${file}`, 'utf8'), file);
    const all = [...doc0.entities, ...Object.values(doc0.blocks).flatMap((b) => b.entities)].filter(
      (e): e is SplineEntity => e.type === 'spline',
    );
    expect(all.length).toBeGreaterThan(0);
    for (const sp of all) expectSameCurveReversed(sp, reverseSpline(sp));
  });
});
