import { describe, expect, it } from 'vitest';
import { dist, type Point2D } from '@geom/index';
import {
  breakEntityAtPoints,
  createBlankDocument,
  decideTypedComma,
  extendEntityAtPoint,
  lengthenEntityDetailed,
  makeBaseProps,
  sampleSplineEntity,
  splineMeasure,
  trimEntityAtPoint,
  withTypedCommaMode,
  type CadDocument,
  type CadEntity,
  type LineEntity,
  type SplineEntity,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { commandStepCommaRole } from '../../engine/commandStepComma';
import { isAngleInputStep } from '../../engine/angleInput';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';

// ---------- Independent mathematical reference evaluators (completely separate from app geometry code) ----------

function indepCoxDeBoorBasis(i: number, p: number, u: number, K: readonly number[]): number {
  const uMax = K[K.length - p - 1];
  if (p === 0) {
    if (u >= K[i] && u < K[i + 1]) return 1;
    if (Math.abs(u - uMax) <= 1e-13 && K[i] < K[i + 1] && Math.abs(K[i + 1] - uMax) <= 1e-13) return 1;
    return 0;
  }
  let res = 0;
  const d1 = K[i + p] - K[i];
  if (d1 > 1e-15) res += ((u - K[i]) / d1) * indepCoxDeBoorBasis(i, p - 1, u, K);
  const d2 = K[i + p + 1] - K[i + 1];
  if (d2 > 1e-15) res += ((K[i + p + 1] - u) / d2) * indepCoxDeBoorBasis(i + 1, p - 1, u, K);
  return res;
}

function indepNurbsEval(sp: SplineEntity, u: number): Point2D {
  const pts = sp.points;
  const n = pts.length;
  const p = Math.max(1, Math.min(Math.round(sp.degree ?? 3), n - 1));
  const K = sp.knots && sp.knots.length >= n + p + 1
    ? sp.knots.slice(0, n + p + 1)
    : [...Array(p + 1).fill(0), ...Array.from({ length: Math.max(0, n - p - 1) }, (_, i) => i + 1), ...Array(p + 1).fill(Math.max(1, n - p))];
  const W = pts.map((_, i) => (sp.weights && i < sp.weights.length ? sp.weights[i] : 1));
  let x = 0, y = 0, w = 0;
  for (let i = 0; i < n; i++) {
    const b = indepCoxDeBoorBasis(i, p, u, K) * W[i];
    x += b * pts[i].x;
    y += b * pts[i].y;
    w += b;
  }
  return { x: x / w, y: y / w };
}

function indepNurbsLength(sp: SplineEntity, stepsPerSpan = 200): number {
  const n = sp.points.length;
  const p = Math.max(1, Math.min(Math.round(sp.degree ?? 3), n - 1));
  const K = sp.knots && sp.knots.length >= n + p + 1
    ? sp.knots.slice(0, n + p + 1)
    : [...Array(p + 1).fill(0), ...Array.from({ length: Math.max(0, n - p - 1) }, (_, i) => i + 1), ...Array(p + 1).fill(Math.max(1, n - p))];
  let total = 0;
  for (let k = p; k < n; k++) {
    if (K[k + 1] - K[k] <= 1e-12) continue;
    let prev = indepNurbsEval(sp, K[k]);
    for (let s = 1; s <= stepsPerSpan; s++) {
      const u = K[k] + ((K[k + 1] - K[k]) * s) / stepsPerSpan;
      const cur = indepNurbsEval(sp, u);
      total += Math.hypot(cur.x - prev.x, cur.y - prev.y);
      prev = cur;
    }
  }
  return total;
}

function indepCatmullRomLength(pts: readonly Point2D[], closed = false): number {
  const n = pts.length;
  if (n < 2) return 0;
  if (n === 2) return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  const getP = (i: number): Point2D => {
    if (closed) return pts[((i % n) + n) % n];
    if (i < 0) return { x: 2 * pts[0].x - pts[1].x, y: 2 * pts[0].y - pts[1].y };
    if (i >= n) return { x: 2 * pts[n - 1].x - pts[n - 2].x, y: 2 * pts[n - 1].y - pts[n - 2].y };
    return pts[i];
  };
  const lerp = (a: Point2D, b: Point2D, ta: number, tb: number, t: number): Point2D => {
    const u = (t - ta) / (tb - ta);
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  };
  const spans = closed ? n : n - 1;
  const chordLen = (stepsPerSpan: number): number => {
    let total = 0;
    for (let i = 0; i < spans; i++) {
      const p0 = getP(i - 1), p1 = getP(i), p2 = getP(i + 1), p3 = getP(i + 2);
      const t0 = 0;
      const t1 = Math.sqrt(Math.max(Math.hypot(p1.x - p0.x, p1.y - p0.y), 1e-4));
      const t2 = t1 + Math.sqrt(Math.max(Math.hypot(p2.x - p1.x, p2.y - p1.y), 1e-4));
      const t3 = t2 + Math.sqrt(Math.max(Math.hypot(p3.x - p2.x, p3.y - p2.y), 1e-4));
      let prev = p1;
      for (let s = 1; s <= stepsPerSpan; s++) {
        const t = t1 + ((t2 - t1) * s) / stepsPerSpan;
        const A1 = lerp(p0, p1, t0, t1, t);
        const A2 = lerp(p1, p2, t1, t2, t);
        const A3 = lerp(p2, p3, t2, t3, t);
        const B1 = lerp(A1, A2, t0, t2, t);
        const B2 = lerp(A2, A3, t1, t3, t);
        const C = lerp(B1, B2, t1, t2, t);
        total += Math.hypot(C.x - prev.x, C.y - prev.y);
        prev = C;
      }
    }
    return total;
  };
  const baseSteps = spans > 64 ? 32 : 256;
  const l1 = chordLen(baseSteps);
  const l2 = chordLen(baseSteps * 2);
  // Richardson extrapolation cancels O(1/k^2) chord error -> O(1/k^4) exact arc length
  return (4 * l2 - l1) / 3;
}

function maxPointToCurveDist(src: readonly Point2D[], dst: readonly Point2D[]): number {
  let worst = 0;
  for (const p of src) {
    let best = Infinity;
    for (let i = 0; i + 1 < dst.length; i++) {
      const a = dst[i], b = dst[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
      if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}

function makeDoc(entities: CadEntity[], units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument('Test', units);
  doc.entities = entities;
  return doc;
}

function waveFitSpline(doc: CadDocument): SplineEntity {
  // 7-point smooth wave (~617.4 mm, matching the report's wave scale)
  return {
    ...makeBaseProps(doc),
    id: 'wave_fit',
    type: 'spline',
    points: [
      { x: 0, y: 0 },
      { x: 65, y: 46 },
      { x: 130, y: -46 },
      { x: 195, y: 46 },
      { x: 260, y: -46 },
      { x: 325, y: 46 },
      { x: 390, y: 0 },
    ],
    closed: false,
    mode: 'fit',
    degree: 3,
  };
}

function rationalCvSpline(doc: CadDocument): SplineEntity {
  return {
    ...makeBaseProps(doc),
    id: 'rat_cv',
    type: 'spline',
    points: [
      { x: 0, y: 0 },
      { x: 40, y: 80 },
      { x: 100, y: -60 },
      { x: 160, y: 70 },
      { x: 220, y: 10 },
    ],
    closed: false,
    mode: 'cv',
    degree: 3,
    knots: [0, 0, 0, 0, 0.4, 1, 1, 1, 1],
    weights: [1, 1.5, 0.8, 1.2, 1],
  };
}

function quarterCircleNurbs(doc: CadDocument): SplineEntity {
  return {
    ...makeBaseProps(doc),
    id: 'qcirc_nurbs',
    type: 'spline',
    points: [
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ],
    closed: false,
    mode: 'cv',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    weights: [1, Math.SQRT1_2, 1],
  };
}

describe('LENGTHEN exact spline geometry (fit & CV NURBS)', () => {
  it('lengthens and shortens a 7-point fit-point wave spline within 0.001 mm without moving the old part', () => {
    const doc = makeDoc([]);
    const sp = waveFitSpline(doc);
    const origLen = indepCatmullRomLength(sp.points);
    const origSamples = sampleSplineEntity(sp, 512);

    // Delta +10 at end
    const plus10 = lengthenEntityDetailed(sp, 'delta', 10, { x: 388, y: 1 }).entity as SplineEntity;
    expect(plus10).not.toBeNull();
    expect(plus10.mode).toBe('fit');
    expect(plus10.knots).toBeUndefined();
    expect(plus10.weights).toBeUndefined();
    expect(Math.abs(indepCatmullRomLength(plus10.points) - (origLen + 10))).toBeLessThan(0.001);
    expect(Math.abs(splineMeasure(plus10).length - (origLen + 10))).toBeLessThan(0.001);
    expect(maxPointToCurveDist(origSamples, sampleSplineEntity(plus10, 8))).toBeLessThan(0.001);

    // Delta -10 at end (shortening)
    const minus10 = lengthenEntityDetailed(sp, 'delta', -10, { x: 388, y: 1 }).entity as SplineEntity;
    expect(minus10).not.toBeNull();
    expect(minus10.mode).toBe('fit');
    expect(Math.abs(indepCatmullRomLength(minus10.points) - (origLen - 10))).toBeLessThan(0.001);
    expect(maxPointToCurveDist(sampleSplineEntity(minus10, 8), origSamples)).toBeLessThan(0.001);

    // Delta +120 at start (larger than end chord -> exact fast path)
    const plusStart = lengthenEntityDetailed(sp, 'delta', 120, { x: 2, y: 1 }).entity as SplineEntity;
    expect(plusStart).not.toBeNull();
    expect(plusStart.mode).toBe('fit');
    expect(Math.abs(indepCatmullRomLength(plusStart.points) - (origLen + 120))).toBeLessThan(0.001);
    expect(maxPointToCurveDist(origSamples, sampleSplineEntity(plusStart, 512))).toBeLessThan(0.001);

    // Percent 85% and Total 450
    const pct85 = lengthenEntityDetailed(sp, 'percent', 85, { x: 388, y: 1 }).entity as SplineEntity;
    expect(pct85).not.toBeNull();
    expect(Math.abs(indepCatmullRomLength(pct85.points) - origLen * 0.85)).toBeLessThan(0.001);
    expect(maxPointToCurveDist(sampleSplineEntity(pct85, 8), origSamples)).toBeLessThan(0.001);

    const tot450 = lengthenEntityDetailed(sp, 'total', 450, { x: 2, y: 1 }).entity as SplineEntity;
    expect(tot450).not.toBeNull();
    expect(Math.abs(indepCatmullRomLength(tot450.points) - 450)).toBeLessThan(0.001);
    expect(maxPointToCurveDist(sampleSplineEntity(tot450, 8), origSamples)).toBeLessThan(0.001);
  });

  it('preserves CV mode, degree, control points, knots, and weights on rational NURBS splines with < 0.001 mm length error and zero drift', () => {
    const doc = makeDoc([]);
    const sp = rationalCvSpline(doc);
    const origLen = indepNurbsLength(sp);
    const origSamples = sampleSplineEntity(sp, 512);

    // Delta +10 at end
    const plus10 = lengthenEntityDetailed(sp, 'delta', 10, { x: 218, y: 12 }).entity as SplineEntity;
    expect(plus10).not.toBeNull();
    expect(plus10.mode).toBe('cv');
    expect(plus10.degree).toBe(3);
    expect(plus10.knots?.length).toBe(plus10.points.length + 4);
    expect(plus10.weights?.length).toBe(plus10.points.length);
    // Original 5 CVs and weights preserved at indices 0..4
    for (let i = 0; i < 5; i++) {
      expect(dist(plus10.points[i], sp.points[i])).toBeLessThan(1e-9);
      expect(plus10.weights![i]).toBeCloseTo(sp.weights![i], 9);
    }
    expect(Math.abs(indepNurbsLength(plus10) - (origLen + 10))).toBeLessThan(0.001);
    // Exact mathematical identity on every parameter u of the original domain [0, 1]
    for (let k = 0; k <= 100; k++) {
      const u = k / 100;
      expect(dist(indepNurbsEval(sp, u), indepNurbsEval(plus10, u))).toBeLessThan(1e-9);
    }

    // Delta -25 at end
    const minus25 = lengthenEntityDetailed(sp, 'delta', -25, { x: 218, y: 12 }).entity as SplineEntity;
    expect(minus25).not.toBeNull();
    expect(minus25.mode).toBe('cv');
    expect(minus25.degree).toBe(3);
    expect(minus25.knots?.length).toBe(minus25.points.length + 4);
    expect(minus25.weights?.length).toBe(minus25.points.length);
    expect(Math.abs(indepNurbsLength(minus25) - (origLen - 25))).toBeLessThan(0.001);
    const uMaxShort = minus25.knots![minus25.points.length];
    for (let k = 0; k <= 100; k++) {
      const u = (uMaxShort * k) / 100;
      expect(dist(indepNurbsEval(sp, u), indepNurbsEval(minus25, u))).toBeLessThan(1e-9);
    }

    // Delta +15 at start
    const plusStart = lengthenEntityDetailed(sp, 'delta', 15, { x: 2, y: 4 }).entity as SplineEntity;
    expect(plusStart).not.toBeNull();
    expect(plusStart.mode).toBe('cv');
    expect(Math.abs(indepNurbsLength(plusStart) - (origLen + 15))).toBeLessThan(0.001);
    for (let k = 0; k <= 100; k++) {
      const u = k / 100;
      expect(dist(indepNurbsEval(sp, u), indepNurbsEval(plusStart, u))).toBeLessThan(1e-9);
    }

    // DXF round-trip keeps exact length, mode, knots, weights
    const dxfBack = parseDxf(writeDxf(makeDoc([plus10])), 'rat_plus10.dxf');
    const spBack = dxfBack.entities.find((e): e is SplineEntity => e.type === 'spline')!;
    expect(spBack.mode).toBe('cv');
    expect(spBack.degree).toBe(3);
    expect(spBack.weights?.length).toBe(spBack.points.length);
    expect(Math.abs(indepNurbsLength(spBack) - (origLen + 10))).toBeLessThan(0.001);
  });

  it('shortens and lengthens an exact degree-2 rational NURBS quarter circle (R=100, L=50*pi) accurately', () => {
    const doc = makeDoc([]);
    const qc = quarterCircleNurbs(doc);
    const exactLen = 50 * Math.PI;

    const shorter = lengthenEntityDetailed(qc, 'delta', -20, { x: 5, y: 99 }).entity as SplineEntity;
    expect(shorter).not.toBeNull();
    expect(shorter.mode).toBe('cv');
    expect(shorter.degree).toBe(2);
    expect(shorter.weights?.length).toBe(shorter.points.length);
    expect(Math.abs(indepNurbsLength(shorter) - (exactLen - 20))).toBeLessThan(0.001);
    // Every point on the shortened quarter circle must lie on radius R=100!
    for (const pt of sampleSplineEntity(shorter, 64)) {
      expect(Math.abs(Math.hypot(pt.x, pt.y) - 100)).toBeLessThan(1e-5);
    }

    const longer = lengthenEntityDetailed(qc, 'total', 200, { x: 5, y: 99 }).entity as SplineEntity;
    expect(longer).not.toBeNull();
    expect(longer.mode).toBe('cv');
    expect(longer.degree).toBe(2);
    expect(Math.abs(indepNurbsLength(longer) - 200)).toBeLessThan(0.001);
    // Extended end must continue horizontally along (-1, 0) from (0, 100) by (200 - 50*pi)
    const tip = longer.points[longer.points.length - 1];
    expect(tip.x).toBeCloseTo(-(200 - exactLen), 4);
    expect(tip.y).toBeCloseTo(100, 4);
  });

  it('rejects malformed or degenerate splines cleanly without modifying them and translates the message in all 13 languages', async () => {
    const doc = makeDoc([]);
    const badKnots: SplineEntity = {
      ...makeBaseProps(doc),
      id: 'bad_knots',
      type: 'spline',
      mode: 'cv',
      degree: 3,
      closed: false,
      points: [{ x: 0, y: 0 }, { x: 20, y: 10 }, { x: 40, y: -10 }, { x: 60, y: 0 }],
      knots: [0, 0, 0, 0, 2, 1, 1, 1], // non-monotonic!
    };
    const res = lengthenEntityDetailed(badKnots, 'delta', 10, { x: 58, y: 0 });
    expect(res.entity).toBeNull();
    expect(res.reason).toBe('spline_invalid');

    const badWeight: SplineEntity = {
      ...rationalCvSpline(doc),
      id: 'bad_w',
      weights: [1, -2, 1, 1, 1],
    };
    const resW = lengthenEntityDetailed(badWeight, 'delta', 10, { x: 218, y: 12 });
    expect(resW.entity).toBeNull();
    expect(resW.reason).toBe('spline_invalid');

    const langs = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    const msg = 'LENGTHEN: This spline cannot be lengthened accurately and was left unchanged.';
    for (const lang of langs) {
      expect(commandHistoryLine(msg, lang), `${lang}: ${msg}`).not.toBe(msg);
    }
  });
});

describe('BREAK, TRIM, and EXTEND preserve spline mode and geometry accurately', () => {
  it('BREAK preserves CV mode, weights, knots, and curve shape on open and closed splines', () => {
    const doc = makeDoc([]);
    const cv = rationalCvSpline(doc);
    const cvLen = indepNurbsLength(cv);
    const cvSamples = sampleSplineEntity(cv, 512);
    const pieces = breakEntityAtPoints(cv, { x: 100, y: -10 }, { x: 100, y: -10 }) as SplineEntity[];
    expect(pieces).toHaveLength(2);
    for (const pc of pieces) {
      expect(pc.mode).toBe('cv');
      expect(pc.degree).toBe(3);
      expect(pc.weights?.length).toBe(pc.points.length);
      const uA = pc.knots![pc.degree!];
      const uB = pc.knots![pc.points.length];
      for (let k = 0; k <= 50; k++) {
        const u = uA + ((uB - uA) * k) / 50;
        expect(dist(indepNurbsEval(cv, u), indepNurbsEval(pc, u))).toBeLessThan(1e-9);
      }
    }
    expect(Math.abs(indepNurbsLength(pieces[0]) + indepNurbsLength(pieces[1]) - cvLen)).toBeLessThan(0.001);

    const fit = waveFitSpline(doc);
    const fitLen = indepCatmullRomLength(fit.points);
    const fitSamples = sampleSplineEntity(fit, 512);
    const fitPieces = breakEntityAtPoints(fit, { x: 195, y: 46 }, { x: 195, y: 46 }) as SplineEntity[];
    expect(fitPieces).toHaveLength(2);
    for (const pc of fitPieces) {
      expect(pc.mode).toBe('fit');
      expect(maxPointToCurveDist(sampleSplineEntity(pc, 8), fitSamples)).toBeLessThan(0.001);
    }
    expect(Math.abs(indepCatmullRomLength(fitPieces[0].points) + indepCatmullRomLength(fitPieces[1].points) - fitLen)).toBeLessThan(0.002);
  });

  it('TRIM and EXTEND preserve CV and fit spline geometry without 20-point distortion', () => {
    const doc = makeDoc([]);
    const cv = rationalCvSpline(doc);
    const cvSamples = sampleSplineEntity(cv, 512);
    const cutter: LineEntity = { ...makeBaseProps(doc), id: 'c1', type: 'line', p1: { x: 140, y: -100 }, p2: { x: 140, y: 100 } };
    const trimRes = trimEntityAtPoint(makeDoc([cv, cutter]), cv, { x: 210, y: 15 });
    expect(trimRes?.addEntities).toHaveLength(1);
    const trimmed = trimRes!.addEntities[0] as SplineEntity;
    expect(trimmed.mode).toBe('cv');
    expect(trimmed.degree).toBe(3);
    expect(trimmed.weights?.length).toBe(trimmed.points.length);
    const uTrimEnd = trimmed.knots![trimmed.points.length];
    for (let k = 0; k <= 50; k++) {
      const u = (uTrimEnd * k) / 50;
      expect(dist(indepNurbsEval(cv, u), indepNurbsEval(trimmed, u))).toBeLessThan(1e-9);
    }
    expect(Math.abs(trimmed.points[trimmed.points.length - 1].x - 140)).toBeLessThan(1e-6);

    // Also test closed periodic CV spline BREAK & TRIM (preserving CV mode and curve shape)
    const closedCv: SplineEntity = {
      ...makeBaseProps(doc),
      id: 'closed_cv',
      type: 'spline',
      mode: 'cv',
      degree: 3,
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 60, y: 40 },
        { x: 120, y: 0 },
        { x: 60, y: -40 },
      ],
    };
    const closedCvLen = splineMeasure(closedCv).length;
    const closedCvSamples = sampleSplineEntity(closedCv, 512);
    const brokenClosedCv = breakEntityAtPoints(closedCv, { x: 60, y: 30 }, { x: 60, y: 30 }) as SplineEntity[];
    expect(brokenClosedCv).toHaveLength(1);
    expect(brokenClosedCv[0].mode).toBe('cv');
    expect(brokenClosedCv[0].closed).toBe(false);
    expect(Math.abs(splineMeasure(brokenClosedCv[0]).length - closedCvLen)).toBeLessThan(0.001);
    expect(maxPointToCurveDist(sampleSplineEntity(brokenClosedCv[0], 128), closedCvSamples)).toBeLessThan(0.001);

    // High-amplitude 7-point wave (±80, ~875.6 mm) TRIM last ~20 mm keeps untouched wave within < 0.001 mm
    const bigWave: SplineEntity = {
      ...makeBaseProps(doc),
      id: 'big_wave',
      type: 'spline',
      mode: 'fit',
      degree: 3,
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: 70, y: 80 },
        { x: 140, y: -80 },
        { x: 210, y: 80 },
        { x: 280, y: -80 },
        { x: 350, y: 80 },
        { x: 420, y: 0 },
      ],
    };
    const bigCut: LineEntity = { ...makeBaseProps(doc), id: 'bc', type: 'line', p1: { x: 405, y: -120 }, p2: { x: 405, y: 120 } };
    const bigTrimmed = trimEntityAtPoint(makeDoc([bigWave, bigCut]), bigWave, { x: 418, y: 2 })!.addEntities[0] as SplineEntity;
    expect(bigTrimmed.mode).toBe('fit');
    expect(maxPointToCurveDist(sampleSplineEntity(bigTrimmed, 8), sampleSplineEntity(bigWave, 1024))).toBeLessThan(0.001);
    expect(Math.abs(bigTrimmed.points[bigTrimmed.points.length - 1].x - 405)).toBeLessThan(0.001);

    const wall: LineEntity = { ...makeBaseProps(doc), id: 'w1', type: 'line', p1: { x: 250, y: -200 }, p2: { x: 250, y: 200 } };
    const extended = extendEntityAtPoint(makeDoc([cv, wall]), cv, { x: 218, y: 12 }) as SplineEntity;
    expect(extended).not.toBeNull();
    expect(extended.mode).toBe('cv');
    expect(extended.degree).toBe(3);
    expect(extended.weights?.length).toBe(extended.points.length);
    for (let k = 0; k <= 50; k++) {
      const u = k / 50;
      expect(dist(indepNurbsEval(cv, u), indepNurbsEval(extended, u))).toBeLessThan(1e-9);
    }
    expect(Math.abs(extended.points[extended.points.length - 1].x - 250)).toBeLessThan(1e-6);
  });
});

describe('LENGTHEN typed coordinate pick (separator and decimal comma) and active percent fraction', () => {
  it('picks an object by typed coordinate in separator mode and decimal comma mode while WAIT_* stays number-only', () => {
    const doc = makeDoc([]);
    const line: LineEntity = { ...makeBaseProps(doc), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    doc.entities = [line];

    let st = startCommand('LENGTHEN', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'DE', doc, null, 2).nextState!;
    expect(commandStepCommaRole(st)).toBe('number-only');
    st = handleCommandInput(st, '2', doc, null, 2).nextState!;
    expect(commandStepCommaRole(st)).toBe('point');

    // Typed coordinate in separator mode: 9.5,0 picks the line near its right end
    const sepPick = withTypedCommaMode('separator', () => handleCommandInput(st, '9.5,0', doc, null, 2));
    expect(sepPick.result.docPatch).toBeDefined();
    const afterSep = sepPick.result.docPatch!(doc).entities[0] as LineEntity;
    expect(dist(afterSep.p1, afterSep.p2)).toBeCloseTo(12, 6);

    // Typed semicolon coordinate in decimal comma mode: 9,5;0 picks the line
    const decSemi = withTypedCommaMode('decimal', () => handleCommandInput(st, '9,5;0', doc, null, 2));
    expect(decSemi.result.docPatch).toBeDefined();
    const afterSemi = decSemi.result.docPatch!(doc).entities[0] as LineEntity;
    expect(dist(afterSemi.p1, afterSemi.p2)).toBeCloseTo(12, 6);

    // Typed dot-comma coordinate in decimal comma mode: decideTypedComma routes as point
    const decDot = withTypedCommaMode('decimal', () => handleCommandInput(st, '9.5,0', doc, null, 2));
    expect(decideTypedComma(decDot.readings, 'decimal', commandStepCommaRole(st), false, true)).toEqual({
      kind: 'submit',
      mode: 'separator',
      asPoint: true,
    });

    // Typed decimal number in decimal comma mode updates delta value instead of picking
    const decNum = withTypedCommaMode('decimal', () => handleCommandInput(st, '3,5', doc, null, 2));
    expect(decNum.result.docPatch).toBeUndefined();
    expect(decNum.result.nextState?.numbers?.[0]).toBeCloseTo(3.5, 9);
  });

  it('reads 100-1/2 as 99.5 when already in active percent mode in inch and foot drawings', () => {
    for (const units of ['in', 'ft'] as const) {
      const doc = makeDoc([], units);
      let st = startCommand('LENGTHEN', doc, new Set()).nextState!;
      st = handleCommandInput(st, 'P', doc, null, 2).nextState!;
      st = handleCommandInput(st, '80', doc, null, 2).nextState!;
      expect(st.mode).toBe('percent');
      expect(isAngleInputStep(st)).toBe(true);
      const r = handleCommandInput(st, '100-1/2', doc, null, 2);
      expect(r.nextState?.numbers?.[0]).toBeCloseTo(99.5, 9);
    }
  });
});
