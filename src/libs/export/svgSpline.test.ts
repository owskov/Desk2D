import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type SplineEntity } from '@core/index';
import { pt } from '@geom/index';
import { buildSvgFile } from './batchFileOps';
import { exportDocumentToSvg } from './svgExporter';
import { importSvgToCadDocument } from './svgImporter';

function drawing(fields: Partial<SplineEntity> = {}) {
  const doc = createBlankDocument('curve', 'mm');
  doc.entities = [{
    ...makeBaseProps(doc), type: 'spline', mode: 'cv', closed: false, degree: 2,
    points: [pt(0, 0), pt(500, 1000), pt(1000, 0)], knots: [0, 0, 0, 1, 1, 1],
    ...fields,
  }];
  return doc;
}

function path(svg: string) {
  const paths = [...svg.matchAll(/<path d="([^"]+)"/g)];
  expect(paths).toHaveLength(1);
  return paths[0][1];
}

describe.each([false, true])('SVG spline (cutFile=%s)', cutFile => {
  it('writes the full parabola x = 1000t, y = 2000t(1-t), including (250,375)', () => {
    const { svg } = buildSvgFile(drawing(), { cutFile }, 'en');
    expect(path(svg)).toBe('M 0 0 Q 500 -1000 1000 0');
    expect(new TextEncoder().encode(svg).length).toBeLessThan(600);
    const { doc } = importSvgToCadDocument(svg);
    expect(doc.entities).toHaveLength(1);
    expect(doc.entities[0]).toMatchObject({ type: 'polyline', closed: false });
    const curve = doc.entities[0];
    if (curve.type !== 'polyline') throw Error('Expected the imported quadratic');
    const v = curve.vertices;
    expect(v[0].x).toBeCloseTo(0, 9);
    expect(v.at(-1)!.x).toBeCloseTo(1000, 9);
    // Cover every point of each imported arc. On an x-interval of length h the
    // error between a function and its chord is at most max|f''| h² / 8.
    let bound = 0;
    for (let i = 1; i < v.length; i++) {
      const a = v[i - 1], b = v[i], bulge = a.bulge!;
      expect(b.x).toBeGreaterThan(a.x);
      expect(bulge).toBeLessThan(0);
      expect(bulge).toBeGreaterThan(-1);
      const dx = b.x - a.x, dy = b.y - a.y;
      const k = (1 - bulge ** 2) / (4 * bulge);
      const cx = a.x + dx / 2 - k * dy, cy = a.y + dy / 2 + k * dx;
      const r2 = (a.x - cx) ** 2 + (a.y - cy) ** 2;
      const low = Math.min(a.y, b.y) - cy;
      expect(low).toBeGreaterThan(0);
      const h = dx / 128;
      for (let j = 0; j <= 128; j++) {
        const x = a.x + j * h;
        const y = cy + Math.sqrt(r2 - (x - cx) ** 2);
        const error = Math.abs(y - 2 * x * (1 - x / 1000));
        bound = Math.max(bound, error + (r2 / low ** 3 + 0.004) * h * h / 8);
      }
    }
    expect(bound).toBeLessThan(0.01);
  });

  it('preserves the entire rational quarter turn, including radius between vertices', () => {
    const doc = drawing({ points: [pt(1000, 0), pt(1000, 1000), pt(0, 1000)], weights: [1, Math.SQRT1_2, 1] });
    const { svg } = buildSvgFile(doc, { cutFile }, 'en');
    expect(path(svg)).toBe('M 1000 0 A 1000 1000 0 0 0 0 -1000');
    expect(new TextEncoder().encode(svg).length).toBeLessThan(600);
    const { entities } = importSvgToCadDocument(svg).doc;
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({
      type: 'arc', center: { x: expect.closeTo(0, 9), y: expect.closeTo(0, 9) }, radius: expect.closeTo(1000, 8),
      startAngle: 0, endAngle: expect.closeTo(Math.PI / 2, 10),
    });
  });
});

const frameOptions = { cutFile: true, margin: false, background: false };
const cut = (fields: Partial<SplineEntity>) => exportDocumentToSvg(drawing(fields), frameOptions);

it('uses the true knot spacing, with no line across a discontinuity', () => {
  const points = [pt(0, 0), pt(1, 4), pt(5, 0), pt(7, 0), pt(10, 0), pt(11, 1), pt(12, 0)];
  expect(path(cut({ points, knots: [0, 0, 0, 1, 4, 4, 4, 5, 5, 5] })))
    .toBe('M 0 0 Q 1 -4 2 -3 Q 5 0 7 0 M 10 0 Q 11 -1 12 0');
});

it('keeps fit and periodic splines closed and cubic', () => {
  for (const mode of ['fit', 'cv'] as const) {
    const points = [pt(0, 0), pt(2, 0), pt(2, 2), pt(0, 2)];
    const d = path(cut({ mode, points, knots: undefined, degree: 3, closed: true }));
    expect(d.match(/[MLQCZ]/g)).toEqual(['M', 'C', 'C', 'C', 'C', 'Z']);
    const tokens = d.split(' ');
    expect(tokens.slice(-3, -1)).toEqual(tokens.slice(1, 3));
  }
});

it('does not crop a peak between sampled extents', () => {
  const svg = cut({ points: [pt(0, 0), pt(500, 1000), pt(1000, 200)] });
  const peak = 1000000 / 1800;
  const height = Number(/height="([\d.]+)mm"/.exec(svg)![1]);
  expect(height).toBeGreaterThanOrEqual(peak);
  expect(height).toBeLessThan(peak + 0.003);
});

it('keeps the physical frame and curve at the same scale in meters', () => {
  const doc = drawing({ points: [pt(0, 0), pt(0.5, 1), pt(1.000049, 0)] });
  doc.settings.units = 'm';
  const svg = exportDocumentToSvg(doc, frameOptions);
  expect(svg).toContain('viewBox="0 -0.5 1.000049 0.5" width="1000.049mm"');
});

it('follows both lobes even when a higher-degree curve meets its chord at the midpoint', () => {
  const d = path(cut({
    degree: 4, knots: undefined, points: [pt(0, 0), pt(25, 100), pt(50, 0), pt(75, -100), pt(100, 0)],
  }));
  const ys = [...d.matchAll(/L [\d.]+ (-?[\d.]+)/g)].map(m => -Number(m[1]));
  // y = 400t(1-t)(1-2t)
  expect(Math.max(...ys)).toBeCloseTo(200 / (3 * Math.sqrt(3)), 2);
  expect(Math.min(...ys)).toBeCloseTo(-200 / (3 * Math.sqrt(3)), 2);
});

it('bounds a noncircular rational curve in physical units, even with equal tangent lengths', () => {
  for (const scale of [1, 1000]) {
    const doc = drawing({ points: [pt(0, 0), pt(500 / scale, 1000 / scale), pt(1000 / scale, 0)], weights: [1, 2, 1] });
    doc.settings.units = scale === 1 ? 'mm' : 'm';
    const d = path(exportDocumentToSvg(doc, frameOptions));
    expect(d).not.toMatch(/[AQC]/);
    const vertices = [...d.matchAll(/[ML] ([\d.]+) (-?[\d.]+)/g)].map(m => pt(+m[1] * scale, -m[2] * scale));
    expect(vertices.length).toBeLessThan(1500);
    let i = 1, worst = 0;
    for (let j = 0; j <= 10000; j++) {
      const t = j / 10000, w = 1 + 2 * t * (1 - t);
      const x = 1000 * (2 * t - t * t) / w, y = 4000 * t * (1 - t) / w;
      while (vertices[i].x < x) i++;
      const a = vertices[i - 1], b = vertices[i];
      worst = Math.max(worst, Math.abs(y - a.y - (x - a.x) * (b.y - a.y) / (b.x - a.x)));
    }
    expect(worst).toBeLessThan(0.005);
  }
});

it('rejects invalid weights instead of silently changing the spline', () => {
  expect(() => cut({ weights: [1, 0, 1] })).toThrow(/spline/);
});

it('keeps reversed and DXF-rounded quarter turns compact', () => {
  const svg = cut({ points: [pt(0, 1000), pt(1000, 1000), pt(1000, 0)], weights: [1, 0.707106781, 1] });
  expect(path(svg)).toMatch(/^M 0 -1000 A [\d.]+ [\d.]+ 0 0 1 1000 0$/);
  expect(importSvgToCadDocument(svg).doc.entities[0]).toMatchObject({ type: 'arc', radius: expect.closeTo(1000, 5) });
});
