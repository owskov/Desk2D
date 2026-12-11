import { describe, expect, it } from 'vitest';
import { classifyCloseUpPolylines, fitViewToBBox, polylinePointsAttr } from './splitPartsView';

const P = (x: number, y: number) => ({ x, y });
const rectLoop = (x1: number, y1: number, x2: number, y2: number) => [P(x1, y1), P(x2, y1), P(x2, y2), P(x1, y2), P(x1, y1)];
const rectLines = (x1: number, y1: number, x2: number, y2: number) => [
  [P(x1, y1), P(x2, y1)], [P(x2, y1), P(x2, y2)], [P(x2, y2), P(x1, y2)], [P(x1, y2), P(x1, y1)],
];
const circle = (cx: number, cy: number, r: number) =>
  Array.from({ length: 33 }, (_, i) => P(cx + Math.cos((i / 32) * Math.PI * 2) * r, cy + Math.sin((i / 32) * Math.PI * 2) * r));
const box = (x1: number, y1: number, x2: number, y2: number) => ({ minX: x1, minY: y1, maxX: x2, maxY: y2 });

describe('split parts close-up classification', () => {
  const plate = box(0, 0, 100, 100);

  it('returns nothing for no geometry', () => {
    expect(classifyCloseUpPolylines([], plate)).toEqual([]);
  });

  it('marks a closed outline as outline and closed loops inside it as holes', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), circle(30, 30, 5), circle(70, 70, 5)], plate))
      .toEqual(['outer', 'hole', 'hole']);
  });

  it('marks an island inside a hole as outline again', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), rectLoop(20, 20, 80, 80), rectLoop(40, 40, 60, 60)], plate))
      .toEqual(['outer', 'hole', 'outer']);
  });

  it('keeps an edge-to-edge bend line and X cross-breaks as inner lines', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), [P(0, 50), P(100, 50)]], plate)).toEqual(['outer', 'inner']);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), [P(0, 0), P(100, 100)], [P(0, 100), P(100, 0)]], plate))
      .toEqual(['outer', 'inner', 'inner']);
  });

  it('traces an outline drawn as separate lines, with a bend line ending on its edges', () => {
    expect(classifyCloseUpPolylines([...rectLines(0, 0, 100, 100), [P(0, 40), P(100, 40)]], plate))
      .toEqual(['outer', 'outer', 'outer', 'outer', 'inner']);
  });

  it('traces a concave outline of lines given in any order and direction', () => {
    const L = [P(0, 0), P(100, 0), P(100, 40), P(40, 40), P(40, 100), P(0, 100)];
    const pieces = L.map((p, i) => (i % 2 ? [L[(i + 1) % L.length], p] : [p, L[(i + 1) % L.length]])).reverse();
    expect(classifyCloseUpPolylines(pieces, plate)).toEqual(new Array(6).fill('outer'));
  });

  it('chains separate lines inside the outline into a hole', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), ...rectLines(40, 40, 60, 60)], plate))
      .toEqual(['outer', 'hole', 'hole', 'hole', 'hole']);
  });

  it('keeps a contour drawn twice as outline, and a line drawn twice as an inner line', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), rectLoop(0, 0, 100, 100)], plate)).toEqual(['outer', 'outer']);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), [P(20, 20), P(80, 70)], [P(80, 70), P(20, 20)]], plate))
      .toEqual(['outer', 'inner', 'inner']);
  });

  it('counts a contour drawn twice once when nesting (outline or hole drawn twice)', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), rectLoop(0, 0, 100, 100), rectLoop(40, 40, 60, 60)], plate))
      .toEqual(['outer', 'outer', 'hole']);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), rectLoop(20, 20, 80, 80), rectLoop(20, 20, 80, 80), rectLoop(40, 40, 60, 60)], plate))
      .toEqual(['outer', 'hole', 'hole', 'outer']);
  });

  it('does not guess with overlapping or touching contours', () => {
    const u = [P(0, 0), P(100, 0), P(100, 100), P(70, 100), P(70, 30), P(30, 30), P(30, 100), P(0, 100), P(0, 0)];
    expect(classifyCloseUpPolylines([u, rectLoop(10, 10, 90, 90)], plate)).toEqual(['line', 'line']);
    expect(classifyCloseUpPolylines([u, rectLoop(10, 10, 20, 20)], plate)).toEqual(['outer', 'hole']);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), rectLoop(0, 0, 20, 20)], plate)).toEqual(['line', 'line']);
  });

  it('peels a line hanging off an outline corner', () => {
    expect(classifyCloseUpPolylines([...rectLines(0, 0, 100, 100), [P(100, 100), P(70, 70)]], plate))
      .toEqual(['outer', 'outer', 'outer', 'outer', 'inner']);
  });

  it('marks each outline of a merged part as outline', () => {
    const merged = box(0, 0, 300, 100);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), rectLoop(200, 0, 300, 60), [P(0, 50), P(100, 50)], circle(250, 30, 5)], merged))
      .toEqual(['outer', 'outer', 'inner', 'hole']);
  });

  it('does not guess when the outline cannot be traced (corner gap, lines split at bend ends, stray line outside)', () => {
    const gap = [[P(0, 0), P(100, 0)], [P(100, 0), P(100, 100)], [P(100, 100), P(0, 100)], [P(0, 100), P(0, 0.3)], circle(50, 50, 5)];
    expect(classifyCloseUpPolylines(gap, plate)).toEqual(new Array(5).fill('line'));
    const split = [
      [P(0, 0), P(100, 0)], [P(100, 0), P(100, 50)], [P(100, 50), P(100, 100)], [P(100, 100), P(0, 100)],
      [P(0, 100), P(0, 50)], [P(0, 50), P(0, 0)], [P(0, 50), P(100, 50)],
    ];
    expect(classifyCloseUpPolylines(split, plate)).toEqual(new Array(7).fill('line'));
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), [P(50, 50), P(120, 50)]], box(0, 0, 120, 100)))
      .toEqual(['line', 'line']);
  });

  it('does not take the inner loop of a thin-walled part with a broken outline for its outline', () => {
    const gasket = [[P(0, 0), P(1000, 0)], [P(1000, 0), P(1000, 1000)], [P(1000, 1000), P(0, 1000)], [P(0, 1000), P(0, 1)], rectLoop(3, 3, 997, 997)];
    expect(classifyCloseUpPolylines(gasket, box(0, 0, 1000, 1000))).toEqual(new Array(5).fill('line'));
  });

  it('never turns side-by-side strokes into holes', () => {
    const strokes = [[P(40, 40), P(60, 40)], [P(40, 41), P(60, 41)], [P(45, 30), P(45, 70)], [P(46, 30), P(46, 70)]];
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), ...strokes], plate)).toEqual(['outer', 'inner', 'inner', 'inner', 'inner']);
  });

  it('handles huge absolute coordinates and broken (NaN) points', () => {
    for (const o of [1e12, -1e15]) {
      const kinds = classifyCloseUpPolylines([...rectLines(o, o, o + 100, o + 100), circle(o + 50, o + 50, 10)], box(o, o, o + 100, o + 100));
      expect(kinds).toEqual(['outer', 'outer', 'outer', 'outer', 'hole']);
    }
    // Beyond float precision the shape collapses; it must still return promptly
    expect(classifyCloseUpPolylines([...rectLines(1e18, 1e18, 1e18 + 100, 1e18 + 100)], box(1e18, 1e18, 1e18 + 100, 1e18 + 100))).toHaveLength(4);
    const broken = Array.from({ length: 5000 }, () => [P(NaN, NaN), P(NaN, 1)]);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), ...broken], plate)[0]).toBe('outer');
  });

  it('stays fast on thousands of crossing lines, a fan of lines and a plate with thousands of holes', () => {
    const big = box(0, 0, 1000, 1000);
    const t = performance.now();
    const crossing = [rectLoop(0, 0, 1000, 1000)];
    for (let i = 0; i < 15000; i++) crossing.push([P(0, (i * 1000) / 15000), P(1000, 1000 - (i * 1000) / 15000)]);
    for (let i = 0; i < 15000; i++) crossing.push([P((i * 1000) / 15000, 0), P(1000 - (i * 1000) / 15000, 1000)]);
    expect(classifyCloseUpPolylines(crossing, big)[0]).toBe('outer');
    const fan = [rectLoop(0, 0, 1000, 1000)];
    for (let i = 0; i < 20000; i++) fan.push([P(500, 500), P(500 + Math.cos(i) * 400, 500 + Math.sin(i) * 400)]);
    expect(classifyCloseUpPolylines(fan, big).slice(0, 2)).toEqual(['outer', 'inner']);
    const holes = [rectLoop(0, 0, 1000, 1000)];
    for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) holes.push(circle(5 + i * 9.9, 5 + j * 9.9, 3));
    const kinds = classifyCloseUpPolylines(holes, big);
    expect(kinds.filter((k) => k === 'hole').length).toBe(10000);
    // Mixed hole sizes, thousands of nested rings (too many to check: drawn as drawn), hub of two-piece petals
    const mixed = [rectLoop(0, 0, 1000, 1000)];
    for (let i = 0; i < 20000; i++) {
      const x = (i % 141) * 7;
      const y = Math.floor(i / 141) * 7;
      const r = 1 + (i % 97) * 0.02;
      mixed.push(rectLoop(x + 3 - r, y + 3 - r, x + 3 + r, y + 3 + r));
    }
    expect(classifyCloseUpPolylines(mixed, big).filter((k) => k === 'hole').length).toBe(20000);
    const nested = [];
    for (let i = 0; i < 30000; i++) nested.push(rectLoop(i * 0.01, i * 0.01, 1000 - i * 0.01, 1000 - i * 0.01));
    expect(classifyCloseUpPolylines(nested, big)[0]).toBe('line');
    const petals = [rectLoop(0, 0, 1000, 1000)];
    for (let i = 0; i < 30000; i++) {
      const e = P(500 + 400 * Math.cos(i * 1e-4), 500 + 400 * Math.sin(i * 1e-4));
      petals.push([P(500, 500), e], [e, P(500, 500)]);
    }
    expect(classifyCloseUpPolylines(petals, big).slice(0, 2)).toEqual(['outer', 'inner']);
    expect(performance.now() - t).toBeLessThan(8000);
  });
});

describe('split parts map view helpers', () => {
  it('fits a bbox inside the canvas margins with a uniform scale', () => {
    const v = fitViewToBBox({ minX: 0, minY: 0, maxX: 200, maxY: 100 }, 640, 480, 20);
    expect(v.cx).toBe(100);
    expect(v.cy).toBe(50);
    expect(v.upp).toBeCloseTo(200 / 600);
  });

  it('flips Y for SVG points', () => {
    expect(polylinePointsAttr([P(1, 2), P(3.5, -4)])).toBe('1.000,-2.000 3.500,4.000');
  });
});
