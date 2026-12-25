import { describe, expect, it } from 'vitest';
import { CadDocument, createBlankDocument, createId, makeBaseProps, type CadEntity } from '@core/index';
import { closeOutlineGaps, findOpenOutlines } from './openOutlineGaps';
import { expectGrowth } from '../../test-support/growth';

const addLine = (doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = '0'): string => {
  const id = createId();
  doc.entities.push({ ...makeBaseProps(doc), id, layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  return id;
};
const addPolyline = (doc: CadDocument, vertices: Array<{ x: number; y: number }>, closed = false): string => {
  const id = createId();
  doc.entities.push({ ...makeBaseProps(doc), id, layer: '0', type: 'polyline', closed, vertices } as CadEntity);
  return id;
};
const addArc = (doc: CadDocument, cx: number, cy: number, r: number, a0: number, a1: number, layer = '0'): string => {
  const id = createId();
  doc.entities.push({ ...makeBaseProps(doc), id, layer, type: 'arc', center: { x: cx, y: cy }, radius: r, startAngle: a0, endAngle: a1 } as CadEntity);
  return id;
};
const addCircle = (doc: CadDocument, cx: number, cy: number, r: number): string => {
  const id = createId();
  doc.entities.push({ ...makeBaseProps(doc), id, layer: '0', type: 'circle', center: { x: cx, y: cy }, radius: r } as CadEntity);
  return id;
};

/** 200x100 plate from four LINEs; `gap` opens it at the bottom-left corner (or mid bottom edge). */
const gapPlate = (gap: number, kind: 'one side short' | 'both sides short' | 'mid-edge' = 'one side short') => {
  const doc = createBlankDocument('Gap plate', 'mm');
  if (kind === 'mid-edge') {
    addLine(doc, 0, 0, 100, 0);
    addLine(doc, 100 + gap, 0, 200, 0);
  } else {
    addLine(doc, kind === 'both sides short' ? gap / 2 : 0, 0, 200, 0);
  }
  addLine(doc, 200, 0, 200, 100);
  addLine(doc, 200, 100, 0, 100);
  addLine(doc, 0, 100, 0, kind === 'one side short' ? gap : kind === 'both sides short' ? gap / 2 : 0);
  addCircle(doc, 100, 50, 10);
  return doc;
};
const closedPlate = () => {
  const doc = createBlankDocument('Closed plate', 'mm');
  addLine(doc, 0, 0, 200, 0);
  addLine(doc, 200, 0, 200, 100);
  addLine(doc, 200, 100, 0, 100);
  addLine(doc, 0, 100, 0, 0);
  return doc;
};
const detect = (doc: CadDocument) => findOpenOutlines(doc.entities, doc);
const area = (poly: Array<{ x: number; y: number }>) => {
  let a = 0;
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k];
    const q = poly[(k + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
};
/** One outline offered, closing the whole 200x100 plate across the given gap widths; nothing changed. */
const expectPlateOffered = (doc: CadDocument, widths: number[]) => {
  const before = JSON.stringify(doc.entities);
  const outlines = detect(doc);
  expect(JSON.stringify(doc.entities)).toBe(before);
  expect(outlines).toHaveLength(1);
  expect(outlines[0].gaps.map((g) => g.length).sort((a, b) => a - b)).toEqual(widths.map((w) => expect.closeTo(w, 6)));
  expect(area(outlines[0].closedPolygon)).toBeCloseTo(20000, -1);
  return outlines[0];
};

describe('findOpenOutlines (nearly closed outlines: detected and offered, never changed)', () => {
  it.each([
    [0.06, 'one side short', 0.06], [0.2, 'one side short', 0.2], [0.4, 'one side short', 0.4],
    [0.3, 'both sides short', Math.hypot(0.15, 0.15)], [0.3, 'mid-edge', 0.3],
  ] as const)('offers a %d mm gap (%s)', (gap, kind, width) => {
    const outline = expectPlateOffered(gapPlate(gap, kind), [width]);
    expect(outline.gaps[0].layer).toBe('0');
  });

  it('offers no gap wider than 0.5 mm (a real opening)', () => {
    expect(detect(gapPlate(1))).toEqual([]);
    expect(detect(gapPlate(0.6))).toEqual([]);
  });

  it('scales the gap limit with the drawing units', () => {
    const doc = createBlankDocument('Inches', 'in');
    addLine(doc, 0, 0, 8, 0);
    addLine(doc, 8, 0, 8, 4);
    addLine(doc, 8, 4, 0, 4);
    addLine(doc, 0, 4, 0, 0.01); // 0.254 mm
    expect(detect(doc)).toHaveLength(1);
    const wide = createBlankDocument('Inches wide', 'in');
    addLine(wide, 0, 0, 8, 0);
    addLine(wide, 8, 0, 8, 4);
    addLine(wide, 8, 4, 0, 4);
    addLine(wide, 0, 4, 0, 0.03); // 0.76 mm
    expect(detect(wide)).toEqual([]);
  });

  it('offers nothing for closed outlines', () => {
    expect(detect(closedPlate())).toEqual([]);
    const doc = createBlankDocument('Polylines', 'mm');
    addPolyline(doc, [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }], true);
    addCircle(doc, 50, 50, 10);
    expect(detect(doc)).toEqual([]);
  });

  it('offers every corner gap of a plate drawn as four separate lines', () => {
    const doc = createBlankDocument('All corners', 'mm');
    addLine(doc, 0.2, 0, 199.8, 0);
    addLine(doc, 200, 0.2, 200, 99.8);
    addLine(doc, 199.8, 100, 0.2, 100);
    addLine(doc, 0, 99.8, 0, 0.2);
    expectPlateOffered(doc, [0.2, 0.2, 0.2, 0.2].map((w) => Math.hypot(w, w)));
  });

  it('offers the gap of an open polyline outline', () => {
    const doc = createBlankDocument('Gap polyline', 'mm');
    addPolyline(doc, [{ x: 0, y: 0.3 }, { x: 0, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 0 }, { x: 0, y: 0 }]);
    expectPlateOffered(doc, [0.3]);
  });

  it('offers the gap of an open polyline outline with a bend line across it', () => {
    const doc = createBlankDocument('Polyline bend', 'mm');
    addPolyline(doc, [{ x: 0, y: 0.3 }, { x: 0, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 0 }, { x: 0, y: 0 }]);
    addLine(doc, 100, 0, 100, 100);
    expect(detect(doc).flatMap((o) => o.gaps.map((g) => g.length))).toEqual([expect.closeTo(0.3, 6)]);
  });

  it('offers the gap of a flange drawn from two arcs and two lines', () => {
    const doc = createBlankDocument('Flange', 'mm');
    addArc(doc, 0, 0, 50, 0, Math.PI);
    addLine(doc, -50, 0, -20, 0);
    addArc(doc, 0, 0, 20, 0, Math.PI);
    addLine(doc, 20, 0, 49.7, 0);
    const outlines = detect(doc);
    expect(outlines).toHaveLength(1);
    expect(outlines[0].gaps.map((g) => g.length)).toEqual([expect.closeTo(0.3, 6)]);
  });

  it('offers the gap of a filleted plate', () => {
    const doc = createBlankDocument('Fillet', 'mm');
    addLine(doc, 10, 0, 190, 0);
    addArc(doc, 190, 10, 10, -Math.PI / 2, 0);
    addLine(doc, 200, 10, 200, 90);
    addArc(doc, 190, 90, 10, 0, Math.PI / 2);
    addLine(doc, 190, 100, 10, 100);
    addArc(doc, 10, 90, 10, Math.PI / 2, Math.PI);
    addLine(doc, 0, 90, 0, 10.25);
    addArc(doc, 10, 10, 10, Math.PI, Math.PI * 1.5);
    expect(detect(doc).flatMap((o) => o.gaps.map((g) => g.length))).toEqual([expect.closeTo(0.25, 6)]);
  });

  it.each([0.06, 0.1, 0.3])('offers the corner gap where an etch line starts (%d mm)', (gap) => {
    for (const etchFirst of [true, false]) {
      const doc = createBlankDocument('Etch corner', 'mm');
      if (etchFirst) addLine(doc, 0, 0, 60, 30);
      addLine(doc, 0, 0, 200, 0);
      addLine(doc, 200, 0, 200, 100);
      addLine(doc, 200, 100, 0, 100);
      addLine(doc, 0, 100, 0, gap);
      if (!etchFirst) addLine(doc, 0, 0, 60, 30);
      expectPlateOffered(doc, [gap]);
    }
  });

  it('offers the gap where both sides stop short of an etch corner', () => {
    const doc = createBlankDocument('Both short etch', 'mm');
    addLine(doc, 0, 0, 60, 30);
    addLine(doc, 0.15, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0.15);
    expect(detect(doc)).toHaveLength(1);
  });

  it('offers both gaps of a plate gapped at two etch corners', () => {
    const doc = createBlankDocument('Two etch corners', 'mm');
    addLine(doc, 0, 0, 60, 30);
    addLine(doc, 200, 100, 140, 70);
    addLine(doc, 0, 0, 200, 0);
    addLine(doc, 200, 0, 200, 99.7);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0.3);
    expectPlateOffered(doc, [0.3, 0.3]);
  });

  it('offers only the outline gap when an etch from the opposite corner ends near it (R8)', () => {
    const doc = createBlankDocument('Etch to gap', 'mm');
    addLine(doc, 0, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0.3);
    addLine(doc, 200, 100, 0.15, 0.2);
    expectPlateOffered(doc, [0.3]);
  });

  it.each(['polyline', 'LINEs'])('offers only the outline gap with a returning etch polyline (%s outline)', (kind) => {
    const doc = createBlankDocument('Returning etch', 'mm');
    const outline = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0.3 }];
    if (kind === 'polyline') addPolyline(doc, outline);
    else for (let k = 0; k < 4; k++) addLine(doc, outline[k].x, outline[k].y, outline[k + 1].x, outline[k + 1].y);
    addPolyline(doc, [{ x: 0, y: 0 }, { x: 150, y: 10 }, { x: 150, y: 90 }, { x: 20, y: 90 }, { x: 0.2, y: 0.1 }]);
    expectPlateOffered(doc, [0.3]);
  });

  it('offers only the outline gap when the returning etch leaves the plate', () => {
    const doc = createBlankDocument('Etch leaves', 'mm');
    addPolyline(doc, [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0.3 }]);
    addPolyline(doc, [{ x: 0, y: 0 }, { x: 150, y: 10 }, { x: 150, y: 90 }, { x: -1, y: 90 }, { x: -0.1, y: 0.1 }]);
    expectPlateOffered(doc, [0.3]);
  });

  it.each([[-0.1, -0.1], [-0.1, 0.1]])('offers the outline gap at an etch corner with a leader ending near it at %d,%d', (ex, ey) => {
    const doc = createBlankDocument('Leader', 'mm');
    addLine(doc, 0, 0, 60, 30);
    addLine(doc, 0, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0.3);
    addLine(doc, -50, -20, ex, ey);
    expectPlateOffered(doc, [0.3]);
  });

  it('offers the outline gap at an etch corner with a small V drawn next to it (R10)', () => {
    const doc = createBlankDocument('V', 'mm');
    addLine(doc, 0, 0, 60, 30);
    addLine(doc, 0, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0.3);
    addLine(doc, -2, 1.1, -0.15, 0.1);
    addLine(doc, -0.15, 0.1, -2, -0.9);
    expectPlateOffered(doc, [0.3]);
  });

  it('offers the corner gap with extension lines at two other corners (R10)', () => {
    const doc = gapPlate(0.3);
    addLine(doc, 0, 100, 0, 110);
    addLine(doc, 200, 0, 210, 0);
    expectPlateOffered(doc, [0.3]);
  });

  it('offers both gapped plates joined by a connecting line as two outlines (Sol R1)', () => {
    const doc = createBlankDocument('Two connected', 'mm');
    for (const [x0, x1] of [[0, 200], [300, 400]]) {
      addLine(doc, x0, 0, x1, 0);
      addLine(doc, x1, 0, x1, 100);
      addLine(doc, x1, 100, x0, 100);
      addLine(doc, x0, 100, x0, 0.3);
    }
    addLine(doc, 200, 100, 300, 100);
    const outlines = detect(doc);
    expect(outlines).toHaveLength(2);
    expect(outlines.map((o) => Math.round(area(o.closedPolygon))).sort((a, b) => a - b)).toEqual([10000, 20000]);
    for (const o of outlines) expect(o.gaps.map((g) => g.length)).toEqual([expect.closeTo(0.3, 6)]);
    const { doc: closed } = closeOutlineGaps(doc, outlines.flatMap((o) => o.gaps));
    expect(detect(closed)).toEqual([]);
  });

  it.each([50, 100, 150])('offers the corner gap of a %d mm plate sharing an edge with a closed square (Opus R1)', (width) => {
    const doc = createBlankDocument('Common line', 'mm');
    addLine(doc, 0, 0, 100, 0);
    addLine(doc, 100, 0, 100, 100);
    addLine(doc, 100, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0);
    addLine(doc, 100, 0, 100 + width, 0);
    addLine(doc, 100 + width, 0, 100 + width, 100);
    addLine(doc, 100 + width, 100, 100.3, 100);
    const outlines = detect(doc);
    expect(outlines).toHaveLength(1);
    expect(outlines[0].gaps.map((g) => g.length)).toEqual([expect.closeTo(0.3, 6)]);
    expect(area(outlines[0].closedPolygon)).toBeCloseTo(100 * width, -1);
  });

  it('never offers a gap between two strokes nearly meeting inside a closed plate', () => {
    const doc = closedPlate();
    addLine(doc, 0, 0, 99.9, 49.95);
    addLine(doc, 200, 100, 100.1, 50.05);
    expect(detect(doc)).toEqual([]);
  });

  it('never offers a gap between two strokes ending across the side of a closed plate', () => {
    const doc = closedPlate();
    addLine(doc, 0, 0, 199.9, 49.95);
    addLine(doc, 200, 100, 200.2, 50.05);
    expect(detect(doc)).toEqual([]);
  });

  it('never offers side-by-side strokes, hatch ends or small open marks', () => {
    const doc = closedPlate();
    addLine(doc, 20, 40, 60, 40);
    addLine(doc, 20, 40.3, 60, 40.3);
    for (let i = 0; i < 10; i++) addLine(doc, 20 + i * 0.4, 60, 20 + i * 0.4, 90);
    // A small "c" mark: an arc whose ends are 0.4 mm apart on a 2.4 mm long stroke.
    addArc(doc, 120, 50, 0.45, 0.45, Math.PI * 2 - 0.45);
    expect(detect(doc)).toEqual([]);
  });

  it('never offers the gaps of dashed linework (a hidden circle drawn as arcs)', () => {
    const doc = closedPlate();
    const n = 16;
    const step = (Math.PI * 2) / n;
    for (let k = 0; k < n; k++) addArc(doc, 100, 50, 20, k * step, (k + 1) * step - 0.02);
    expect(detect(doc)).toEqual([]);
  });

  it('never offers the even gaps of a dashed hidden circle of four arcs or a dashed rectangle', () => {
    const circle = closedPlate();
    const g = 0.4 / 3; // 0.4 mm gaps on an R3 circle
    for (let k = 0; k < 4; k++) addArc(circle, 50, 50, 3, k * Math.PI / 2 + g / 2, (k + 1) * Math.PI / 2 - g / 2);
    expect(detect(circle)).toEqual([]);
    const rect = closedPlate();
    // Four L-shaped dashes around a 20x20 square, 0.4 mm apart in the middle of each side.
    addPolyline(rect, [{ x: 109.8, y: 40 }, { x: 120, y: 40 }, { x: 120, y: 49.8 }]);
    addPolyline(rect, [{ x: 120, y: 50.2 }, { x: 120, y: 60 }, { x: 109.8, y: 60 }]);
    addPolyline(rect, [{ x: 109.4, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 50.2 }]);
    addPolyline(rect, [{ x: 100, y: 49.8 }, { x: 100, y: 40 }, { x: 109.4, y: 40 }]);
    expect(detect(rect)).toEqual([]);
  });

  it('offers the corner gap of a plate whose gapped side is drawn twice', () => {
    const doc = gapPlate(0.3);
    addLine(doc, 0, 100, 0, 0.3);
    expectPlateOffered(doc, [0.3]);
  });

  it('never offers gaps on non-cutting layers', () => {
    const doc = createBlankDocument('Dims', 'mm');
    addLine(doc, 20, 20, 80, 20, 'DIM');
    addLine(doc, 80, 20, 80, 80, 'DIM');
    addLine(doc, 80, 80, 20, 80, 'DIM');
    addLine(doc, 20, 80, 20, 20.3, 'DIM');
    expect(detect(doc)).toEqual([]);
  });

  it('closes exactly the confirmed gaps with straight lines on the outline layer, after which nothing is offered', () => {
    const doc = createBlankDocument('Close', 'mm');
    addLine(doc, 0, 0, 200, 0, 'CUT');
    addLine(doc, 200, 0, 200, 100, 'CUT');
    addLine(doc, 200, 100, 0, 100, 'CUT');
    addLine(doc, 0, 100, 0, 0.3, 'CUT');
    const [outline] = detect(doc);
    const { doc: closed, addedIds } = closeOutlineGaps(doc, outline.gaps);
    expect(addedIds).toHaveLength(1);
    expect(doc.entities).toHaveLength(4);
    const line = closed.entities.find((e) => e.id === addedIds[0]);
    expect(line).toMatchObject({ type: 'line', layer: 'CUT' });
    if (line?.type !== 'line') throw new Error('no line');
    expect([line.p1, line.p2].sort((a, b) => a.y - b.y)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0.3 }]);
    expect(detect(closed)).toEqual([]);
  });

  it('finds every gapped outline on one large piece of connected lines, without re-tracing it per outline (Opus R2)', () => {
    // A grid of LINEs with `plates` small U plates drawn on its top edge, each 0.3 mm short of the grid corner
    const gridWithPlates = (n: number, plates: number) => {
      const doc = createBlankDocument('Grid', 'mm');
      for (let i = 0; i <= n; i++) {
        for (let j = 0; j < n; j++) {
          addLine(doc, j * 10, i * 10, (j + 1) * 10, i * 10);
          addLine(doc, i * 10, j * 10, i * 10, (j + 1) * 10);
        }
      }
      const top = n * 10;
      for (let k = 0; k < plates; k++) {
        addLine(doc, k * 10, top, k * 10, top + 5);
        addLine(doc, k * 10, top + 5, k * 10 + 10, top + 5);
        addLine(doc, k * 10 + 10, top + 5, k * 10 + 10, top + 0.3);
      }
      return doc;
    };
    const expectAllFound = (outlines: ReturnType<typeof detect>, plates: number) => {
      expect(outlines).toHaveLength(plates);
      expect(outlines.every((o) => o.gaps.length === 1 && Math.abs(o.gaps[0].length - 0.3) < 1e-9)).toBe(true);
    };
    // The original 30 x 30 grid with 30 plates still finds all 30.
    expectAllFound(detect(gridWithPlates(30, 30)), 30);
    // One round traces the whole piece once, whatever the number of outlines, so 4x the plates costs only about 2-3
    // (measured 2.4-2.8). Re-tracing the piece once per outline (one outline per round, as before R2: about 2.5 s at 30
    // plates) costs one trace per plate, about 8-11 here (real mutant). The limit 4^1.25 (about 5.7) lies between.
    expectGrowth({
      label: 'Opus R2 gapped outlines on one 16 x 16 grid',
      sizes: [4, 16],
      prepare: (plates) => gridWithPlates(16, plates),
      measure: (doc) => detect(doc),
      check: expectAllFound,
      maxRatio: 4 ** 1.25,
    });
  });

  it.each([false, true])('offers the gap next to an arc whether it is drawn clockwise or not (clockwise: %s, Sol R5)', (clockwise) => {
    const doc = createBlankDocument('D plate', 'mm');
    doc.entities.push({
      ...makeBaseProps(doc), id: createId(), type: 'arc', center: { x: 50, y: 50 }, radius: 50,
      ...(clockwise ? { startAngle: -Math.PI / 2, endAngle: Math.PI / 2, clockwise: true } : { startAngle: Math.PI / 2, endAngle: Math.PI * 1.5 }),
    } as CadEntity);
    addLine(doc, 50, 100, 200, 100);
    addLine(doc, 200, 100, 200, 0);
    addLine(doc, 200, 0, 50.3, 0);
    const outlines = detect(doc);
    expect(outlines).toHaveLength(1);
    expect(outlines[0].gaps.map((g) => Number(g.length.toFixed(2)))).toEqual([0.3]);
  });
});
