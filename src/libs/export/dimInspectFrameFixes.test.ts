import { describe, expect, it } from 'vitest';
import {
  ARC_SYMBOL_ADVANCE_EM,
  computeDimensionGeometry,
  computeDimensionTextPos,
  createBlankDocument,
  explodeEntity,
  HELVETICA_CAP_EM,
  makeBaseProps,
  resolveDimStyle,
  type CadDocument,
  type DimensionEntity,
} from '@core/index';
import { dimensionInspectionFrame } from '@core/dimensionDisplay';
import { polarPoint, type Point2D } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwg } from '@dwg/writer';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToPdf } from './pdfExporter';
import { measurePdfTextEm } from './multiPagePdf';

// User Test maal-hjaelpebue-02 r1: F3 (the frame is lost in a reopened DXF), F4 (an arc value is not in the middle
// of its frame) and F5 (large arcs print as straight pieces).

const rad = Math.PI / 180;
const center = { x: 0, y: 0 };

function doc(...dims: Array<Partial<DimensionEntity>>): CadDocument {
  const d = createBlankDocument();
  d.entities = dims.map((dim) => ({ ...makeBaseProps(d), type: 'dimension', ...dim }) as DimensionEntity);
  return d;
}

const arcLength = (inspection?: DimensionEntity['inspection']): Partial<DimensionEntity> => ({
  dimType: 'arcLength',
  p1: center,
  p2: polarPoint(center, 65, 20 * rad),
  p3: polarPoint(center, 65, 155 * rad),
  textPos: polarPoint(center, 80, 88 * rad),
  ...(inspection ? { inspection } : {}),
});

const linear = (inspection?: DimensionEntity['inspection']): Partial<DimensionEntity> => ({
  dimType: 'linear',
  p1: { x: 0, y: 0 },
  p2: { x: 120, y: 0 },
  textPos: { x: 60, y: -20 },
  ...(inspection ? { inspection } : {}),
});

/** A point in the dimension text's own frame: x along the text, y up from the frame's point. */
function local(p: Point2D, origin: Point2D, angle: number): Point2D {
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return { x: dx * Math.cos(angle) + dy * Math.sin(angle), y: -dx * Math.sin(angle) + dy * Math.cos(angle) };
}

/** Bottom and top of the frame outline, and the value's baseline, in the text's own frame. */
function frameAndBaseline(d: CadDocument) {
  const dim = d.entities[0] as DimensionEntity;
  const g = computeDimensionGeometry(dim, d);
  const ds = resolveDimStyle(dim, d);
  const th = ds.textHeight * (dim.dimScale ?? ds.scale ?? 1);
  const frame = dimensionInspectionFrame(dim, g, d)!;
  const base = computeDimensionTextPos(g, th);
  const ys = frame.strokes[0].map((p) => local(p, base, g.textAngle).y);
  const dividers = frame.strokes.slice(1).map((s) => local(s[0], base, g.textAngle).x);
  return { th, bottom: Math.min(...ys), top: Math.max(...ys), dividers, label: g.label };
}

describe('DIMINSPECT on an arc length (F4)', () => {
  it('puts the value in the middle of its frame, as on a straight dimension', () => {
    const straight = frameAndBaseline(doc(linear({ shape: 'round', label: 'INSP', rate: '100%' })));
    const arc = frameAndBaseline(doc(arcLength({ shape: 'round', label: 'INSP', rate: '100%' })));
    // Same gap under the baseline and over the capitals as a straight dimension, not 0.35 text heights lower.
    expect(arc.bottom).toBeCloseTo(straight.bottom, 6);
    expect(arc.top).toBeCloseTo(straight.top, 6);
    expect(-arc.bottom).toBeGreaterThan(0.3 * arc.th);
    expect(arc.top - arc.th).toBeGreaterThan(0.3 * arc.th);
  });

  it('keeps the arc symbol and digits clear of the dividers', () => {
    const arc = frameAndBaseline(doc(arcLength({ shape: 'round', label: 'INSP', rate: '100%' })));
    expect(arc.label.startsWith('⌒')).toBe(true);
    // The printed width: the vector arc symbol plus the digits in Helvetica, both scaled from the capital height.
    const digits = arc.label.slice(1);
    const half = ((ARC_SYMBOL_ADVANCE_EM + measurePdfTextEm(digits)) * arc.th) / HELVETICA_CAP_EM / 2;
    const [left, right] = [...arc.dividers].sort((a, b) => a - b);
    expect(-left - half).toBeGreaterThan(0.2 * arc.th);
    expect(right - half).toBeGreaterThan(0.2 * arc.th);
  });
});

describe('DIMINSPECT in a saved DXF (F3)', () => {
  const reopen = (d: CadDocument) => parseDxf(writeDxf(d));

  it.each([
    { shape: 'round' as const, label: 'INSP', rate: '100%' },
    { shape: 'angular' as const, rate: '25%' },
    { shape: 'round' as const, label: 'PRÜF', rate: '100 %' },
    { shape: 'angular' as const },
  ])('keeps the frame of a dimension $shape $label $rate', (inspection) => {
    const back = reopen(doc(linear(inspection))).entities.filter((e) => e.type === 'dimension') as DimensionEntity[];
    expect(back).toHaveLength(1);
    expect(back[0].inspection).toEqual(inspection);
  });

  it('keeps both the extension arc and the frame of a radius dimension', () => {
    const d = doc({
      dimType: 'radius',
      p1: center,
      p2: polarPoint(center, 20, 0),
      textPos: polarPoint(center, 40, 200 * rad),
      arcExtent: { start: 0, end: Math.PI / 2 },
      inspection: { shape: 'round', label: 'INSP', rate: '100%' },
    });
    const back = reopen(d).entities.find((e) => e.type === 'dimension') as DimensionEntity;
    expect(back.inspection).toEqual({ shape: 'round', label: 'INSP', rate: '100%' });
    expect(back.arcExtent?.start).toBeCloseTo(0, 9);
    expect(back.arcExtent?.end).toBeCloseTo(Math.PI / 2, 9);
  });

  it('keeps the X=/Y= of a Desk2D ordinate with a frame', () => {
    const d = doc({ dimType: 'ordinate', p1: { x: 30, y: 10 }, p2: { x: 30, y: 40 }, textPos: { x: 30, y: 40 }, ordinateAxis: 'x',
      inspection: { shape: 'angular', label: 'A', rate: '50%' } });
    const back = reopen(d).entities.find((e) => e.type === 'dimension') as DimensionEntity;
    expect(back.ordinatePlain).toBeUndefined();
    expect(back.inspection).toEqual({ shape: 'angular', label: 'A', rate: '50%' });
  });

  it('has no frame on a dimension without one', () => {
    const back = reopen(doc(linear())).entities.find((e) => e.type === 'dimension') as DimensionEntity;
    expect(back.inspection).toBeUndefined();
  });

  it('writes the frame, label and rate of an arc length, which the DXF stores as plain lines and text', () => {
    const back = reopen(doc(arcLength({ shape: 'round', label: 'INSP', rate: '100%' })));
    const texts = back.entities.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''));
    expect(texts).toEqual(expect.arrayContaining(['INSP', '100%']));
    const without = reopen(doc(arcLength())).entities.filter((e) => e.type === 'line').length;
    expect(back.entities.filter((e) => e.type === 'line').length).toBeGreaterThan(without + 10);
  });

  it('EXPLODE keeps the frame, label and rate', () => {
    const d = doc(linear({ shape: 'round', label: 'INSP', rate: '100%' }));
    const parts = explodeEntity(d.entities[0], d) ?? [];
    expect(parts.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''))).toEqual(
      expect.arrayContaining(['INSP', '100%']),
    );
    expect(parts.filter((e) => e.type === 'polyline').length).toBe(3);
  });
});

describe('DIMINSPECT in a saved DWG (User Test r2 N1)', () => {
  const save = {
    DWG: async (d: CadDocument) => (await parseDwg(serializeDrawingDwg(d).bytes)).doc,
    AC1004: async (d: CadDocument) => (await parseDwg(writeDwg(d))).doc,
  };
  it.each(Object.entries(save))('keeps the frame, label and rate of an arc length in %s', async (_name, reopen) => {
    const back = await reopen(doc(arcLength({ shape: 'round', label: 'INSP', rate: '100%' })));
    const texts = back.entities.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''));
    expect(texts).toEqual(expect.arrayContaining(['INSP', '100%']));
    const strokes = (d: CadDocument) => d.entities.filter((e) => e.type === 'line' || e.type === 'polyline').length;
    expect(strokes(back)).toBeGreaterThan(strokes(await reopen(doc(arcLength()))));
  });
});

describe('Large arcs in the PDF (F5)', () => {
  /** The largest bulge, in PDF points, between the printed path's straight pieces and the true circle. */
  function worstBulgePt(pdf: string): number {
    const paths = [...pdf.matchAll(/^([-\d.]+ [-\d.]+ m(?:\s+[-\d.]+ [-\d.]+ l)+)\s+(?:h )?S$/gm)].map((m) =>
      [...m[1].matchAll(/([-\d.]+) ([-\d.]+) [ml]/g)].map((p) => ({ x: Number(p[1]), y: Number(p[2]) })),
    );
    const arc = paths.sort((a, b) => b.length - a.length)[0];
    // The circle through the first, middle and last printed points.
    const [a, b, c] = [arc[0], arc[Math.floor(arc.length / 2)], arc[arc.length - 1]];
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    const sq = (p: Point2D) => p.x * p.x + p.y * p.y;
    const ux = (sq(a) * (b.y - c.y) + sq(b) * (c.y - a.y) + sq(c) * (a.y - b.y)) / d;
    const uy = (sq(a) * (c.x - b.x) + sq(b) * (a.x - c.x) + sq(c) * (b.x - a.x)) / d;
    const r = Math.hypot(a.x - ux, a.y - uy);
    let worst = 0;
    for (let i = 1; i < arc.length; i++) {
      const half = Math.hypot(arc[i].x - arc[i - 1].x, arc[i].y - arc[i - 1].y) / 2;
      worst = Math.max(worst, r - Math.sqrt(Math.max(0, r * r - half * half)));
    }
    return worst;
  }

  it.each([
    { name: 'arc', entity: { type: 'arc', center, radius: 65, startAngle: 20 * rad, endAngle: 155 * rad } },
    { name: 'circle', entity: { type: 'circle', center, radius: 65 } },
    { name: 'polyline bulge', entity: { type: 'polyline', closed: false, vertices: [{ x: 65, y: 0, bulge: 1 }, { x: -65, y: 0 }] } },
  ])('prints a large $name smooth on the sheet', ({ entity }) => {
    const d = createBlankDocument();
    d.entities = [{ ...makeBaseProps(d), ...entity } as never];
    const pdf = new TextDecoder().decode(exportDocumentToPdf(d, { ...d.layouts[0], showTitleBlock: false }));
    expect(worstBulgePt(pdf)).toBeLessThan(0.05);
  });

  it('prints the arc of an arc-length dimension smooth on the sheet', () => {
    const d = doc(arcLength());
    const pdf = new TextDecoder().decode(exportDocumentToPdf(d, { ...d.layouts[0], showTitleBlock: false }));
    expect(worstBulgePt(pdf)).toBeLessThan(0.05);
  });
});
