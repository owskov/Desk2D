import { describe, expect, it } from 'vitest';
import { breakEntityAtPoints, createBlankDocument, type CadEntity } from '@core/index';
import { pointOnEllipse } from '@geom/index';
import { handleCommandPoint, startCommand } from './commandRunner';

const style = { id: 'target', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
const p = (x: number, y = 0) => ({ x, y });
const line = { ...style, type: 'line', p1: p(0), p2: p(100000) } satisfies CadEntity;
const arc = { ...style, type: 'arc', center: p(0), radius: 50, startAngle: 0, endAngle: Math.PI } satisfies CadEntity;
const poly = { ...style, type: 'polyline', vertices: [p(0), p(100000)], closed: false } satisfies CadEntity;
const spline = { ...style, type: 'spline', points: [p(0), p(50000), p(100000)], degree: 2, mode: 'cv', closed: false } satisfies CadEntity;
const ellipse = { ...style, type: 'ellipse', center: p(0), rx: 100000, ry: 80000, rotation: 0, startAngle: 0, endAngle: Math.PI } satisfies CadEntity;

describe('BREAK on open curves', () => {
  it('retains the first and last five drawing units on long lines', () => {
    expect(breakEntityAtPoints(line, p(5), p(100))).toMatchObject([
      { p1: p(0), p2: p(5) }, { p1: p(100), p2: p(100000) },
    ]);
    expect(breakEntityAtPoints(line, p(99995), p(99900))).toMatchObject([
      { p1: p(0), p2: p(99900) }, { p1: p(99995), p2: p(100000) },
    ]);
  });

  it('measures short ends on a circular and an elliptical arc in drawing units', () => {
    const t = 0.00005;
    const largeArc = { ...arc, radius: 100000 };
    for (const curve of [largeArc, ellipse]) {
      const axes = curve.type === 'arc' ? { ...ellipse, ry: curve.radius } : curve;
      const parts = breakEntityAtPoints(curve, pointOnEllipse(axes, t), pointOnEllipse(axes, Math.PI - t));
      expect(parts).toMatchObject([{ endAngle: expect.closeTo(t, 11) }, { startAngle: expect.closeTo(Math.PI - t, 11) }]);
    }
  });

  it('retains small physical spans even inside a long polyline segment or spline', () => {
    const cut = p(0.000005);
    expect(breakEntityAtPoints(poly, cut, p(100))).toMatchObject([{ vertices: [p(0), cut] }, { vertices: [p(100), p(100000)] }]);
    const parts = breakEntityAtPoints(spline, cut, p(100));
    expect(parts).toHaveLength(2);
    if (parts?.[0].type !== 'spline') throw Error('Missing start of spline');
    expect(parts[0].points.at(-1)!.x).toBeCloseTo(cut.x, 6);
  });

  for (const [curve, start, end] of [
    [line, p(0), p(100000)], [poly, p(0), p(100000)], [spline, p(0), p(100000)],
    [arc, p(50), p(-50)], [ellipse, p(100000), p(-100000)],
  ] as const) {
    it('rejects repeated endpoints without editing or recording undo on ' + curve.type, () => {
      const doc = createBlankDocument();
      doc.entities = [curve];
      for (const pt of [start, end]) {
        const state = startCommand('BREAK', doc, new Set()).nextState!;
        const first = handleCommandPoint(state, pt, doc, 2).nextState!;
        const result = handleCommandPoint(first, pt, doc, 2);
        expect(result.docPatch).toBeUndefined();
        expect(result.pushUndo).toBeFalsy();
        expect(result.logs?.[0]).toContain('different');
      }
      expect(breakEntityAtPoints(curve, end, start)).toEqual([]);
    });
  }

  it('keeps a short elliptical arc crossing zero open for the next break', () => {
    const startAngle = 2 * Math.PI - 0.00002;
    const wrapped = { ...ellipse, startAngle, endAngle: 0.00002 };
    const pieces = breakEntityAtPoints(wrapped, pointOnEllipse(wrapped, -0.00001), pointOnEllipse(wrapped, 0.00001));
    expect(pieces).toMatchObject([
      { startAngle, endAngle: expect.closeTo(2 * Math.PI - 0.00001, 11) },
      { startAngle: expect.closeTo(0.00001, 11), endAngle: wrapped.endAngle },
    ]);
  });

  it('keeps clockwise orientation and rejects either repeated endpoint across zero', () => {
    const cw = { ...arc, clockwise: true, startAngle: Math.PI / 2, endAngle: -Math.PI / 2 };
    for (const pt of [p(0, 50), p(0, -50)]) expect(breakEntityAtPoints(cw, pt, pt)).toBeNull();
    expect(breakEntityAtPoints(cw, p(50), p(50))).toMatchObject([
      { clockwise: true, startAngle: Math.PI / 2, endAngle: 0 },
      { clockwise: true, startAngle: 0, endAngle: 1.5 * Math.PI },
    ]);
  });

  it('distinguishes projected endpoints, deliberate removal and an interior split', () => {
    expect(breakEntityAtPoints(line, p(-1), p(0, 3))).toBeNull();
    expect(breakEntityAtPoints(arc, p(50, 0.0000002), p(50))).toBeNull();
    expect(breakEntityAtPoints(arc, p(0, 50), p(0, 50))).toHaveLength(2);
    expect(breakEntityAtPoints(line, p(5), p(5))).toHaveLength(2);
    expect(breakEntityAtPoints(line, p(0), p(5))).toMatchObject([{ p1: p(5), p2: p(100000) }]);
  });

  it('ignores a repeated mouse position even if the second click snaps onto the endpoint', () => {
    const doc = createBlankDocument();
    doc.entities = [arc];
    const state = startCommand('BREAK', doc, new Set()).nextState!;
    const meta = { rawWorldPt: p(50, 0.1), snapAperture: 2 };
    const first = handleCommandPoint(state, meta.rawWorldPt, doc, 2, meta).nextState!;
    expect(handleCommandPoint(first, p(50), doc, 2, meta).docPatch).toBeUndefined();
  });
});
