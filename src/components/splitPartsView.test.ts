import { describe, expect, it } from 'vitest';
import { classifyCloseUpPolylines, fitViewToBBox, polylinePointsAttr } from './splitPartsView';

const P = (x: number, y: number) => ({ x, y });
const rectLoop = (x1: number, y1: number, x2: number, y2: number) => [P(x1, y1), P(x2, y1), P(x2, y2), P(x1, y2), P(x1, y1)];
const circle = (cx: number, cy: number, r: number) =>
  Array.from({ length: 33 }, (_, i) => P(cx + Math.cos((i / 32) * Math.PI * 2) * r, cy + Math.sin((i / 32) * Math.PI * 2) * r));

describe('split parts close-up classification', () => {
  const plate = { minX: 0, minY: 0, maxX: 100, maxY: 100 };

  it('keeps an edge-to-edge bend line as an inner line, not outline', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), [P(0, 50), P(100, 50)]], plate)).toEqual(['outer', 'inner']);
  });

  it('keeps a bend line inner when the outline is separate lines split at the bend ends', () => {
    // Flat pattern: outline of six LINE pieces split at y=50 on both sides, bend line joins those junctions
    const outline = [
      [P(0, 0), P(100, 0)], [P(100, 0), P(100, 50)], [P(100, 50), P(100, 100)],
      [P(100, 100), P(0, 100)], [P(0, 100), P(0, 50)], [P(0, 50), P(0, 0)],
    ];
    expect(classifyCloseUpPolylines([...outline, [P(0, 50), P(100, 50)]], plate)).toEqual([...Array(6).fill('outer'), 'inner']);
  });

  it('keeps outline pieces between two bend lines as outline', () => {
    const outline = [
      [P(0, 0), P(100, 0)], [P(100, 0), P(100, 30)], [P(100, 30), P(100, 70)], [P(100, 70), P(100, 100)],
      [P(100, 100), P(0, 100)], [P(0, 100), P(0, 70)], [P(0, 70), P(0, 30)], [P(0, 30), P(0, 0)],
    ];
    expect(classifyCloseUpPolylines([...outline, [P(0, 30), P(100, 30)], [P(0, 70), P(100, 70)]], plate))
      .toEqual([...Array(8).fill('outer'), 'inner', 'inner']);
  });

  it('keeps the base edge between two flanges on one side as outline', () => {
    // Base [0,10]x[0,4] with flanges [1,4]x[4,6] and [6,9]x[4,6], separate lines, bend lines along y=4
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const outline = [
      L(0, 0, 10, 0), L(10, 0, 10, 4), L(10, 4, 9, 4), L(9, 4, 9, 6), L(9, 6, 6, 6), L(6, 6, 6, 4),
      L(6, 4, 4, 4), L(4, 4, 4, 6), L(4, 6, 1, 6), L(1, 6, 1, 4), L(1, 4, 0, 4), L(0, 4, 0, 0),
    ];
    expect(classifyCloseUpPolylines([...outline, L(1, 4, 4, 4), L(6, 4, 9, 4)], { minX: 0, minY: 0, maxX: 10, maxY: 6 }))
      .toEqual([...Array(12).fill('outer'), 'inner', 'inner']);
  });

  it('keeps a concave outline edge between two bends as outline', () => {
    // L contour (0,0)-(100,0)-(100,40)-(40,40)-(40,100)-(0,100), bends at y=60 and y=80 from x=0 to x=40
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const outline = [
      L(0, 0, 100, 0), L(100, 0, 100, 40), L(100, 40, 40, 40), L(40, 40, 40, 60), L(40, 60, 40, 80), L(40, 80, 40, 100),
      L(40, 100, 0, 100), L(0, 100, 0, 80), L(0, 80, 0, 60), L(0, 60, 0, 0),
    ];
    expect(classifyCloseUpPolylines([...outline, L(0, 60, 40, 60), L(0, 80, 40, 80)], plate))
      .toEqual([...Array(10).fill('outer'), 'inner', 'inner']);
  });

  it('finds the outline from its true extreme point when pieces are multi-point polylines', () => {
    const A = P(5, -5);
    const B = P(5, 5);
    const pieces = [[A, P(4, -6), P(-10, 0), P(4, 6), B], [A, P(10, 0), B], [A, B]];
    const box = { minX: -10, minY: -6, maxX: 10, maxY: 6 };
    expect(classifyCloseUpPolylines(pieces, box)).toEqual(['outer', 'outer', 'inner']);
    // Same drawing, every piece reversed and listed in the opposite order
    const reversed = [...pieces].reverse().map((pl) => [...pl].reverse());
    expect(classifyCloseUpPolylines(reversed, box)).toEqual(['inner', 'outer', 'outer']);
  });

  it('keeps a chord inner when the outline is two sampled arcs', () => {
    const arc = (a0: number, a1: number) =>
      Array.from({ length: 25 }, (_, i) => P(10 * Math.cos(a0 + ((a1 - a0) * i) / 24), 10 * Math.sin(a0 + ((a1 - a0) * i) / 24)));
    const d = Math.PI / 180;
    const chord = [P(10 * Math.cos(60 * d), 10 * Math.sin(60 * d)), P(10 * Math.cos(-60 * d), 10 * Math.sin(-60 * d))];
    const box = { minX: -10, minY: -10, maxX: 10, maxY: 10 };
    expect(classifyCloseUpPolylines([arc(60 * d, 300 * d), arc(-60 * d, 60 * d), chord], box)).toEqual(['outer', 'outer', 'inner']);
    expect(classifyCloseUpPolylines([arc(300 * d, 60 * d), arc(60 * d, -60 * d), [chord[1], chord[0]]], box))
      .toEqual(['outer', 'outer', 'inner']);
  });

  it('draws X cross-breaks on a closed outline as inner lines', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), [P(0, 0), P(100, 100)], [P(100, 0), P(0, 100)]], plate))
      .toEqual(['outer', 'inner', 'inner']);
  });

  it('keeps a duplicated outline line as outline', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    expect(classifyCloseUpPolylines([L(0, 0, 100, 0), L(100, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0), L(100, 0, 0, 0)], plate))
      .toEqual(Array(5).fill('outer'));
  });

  it('keeps a line ending mid-way on an outline edge (T-junction) inner', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const square = [L(0, 0, 100, 0), L(100, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0)];
    expect(classifyCloseUpPolylines([...square, L(0, 0, 100, 50)], plate)).toEqual([...Array(4).fill('outer'), 'inner']);
    // Reversed and reordered
    expect(classifyCloseUpPolylines([L(100, 50, 0, 0), ...[...square].reverse()], plate)).toEqual(['inner', ...Array(4).fill('outer')]);
    // With an explicit vertex on the outline where the line ends
    const withVertex = [L(0, 0, 100, 0), [P(100, 0), P(100, 50), P(100, 100)], L(100, 100, 0, 100), L(0, 100, 0, 0)];
    expect(classifyCloseUpPolylines([...withVertex, L(0, 0, 100, 50)], plate)).toEqual([...Array(4).fill('outer'), 'inner']);
    // A short line hanging off the outline is an inner line too
    expect(classifyCloseUpPolylines([...square, L(0, 50, 30, 50)], plate)).toEqual([...Array(4).fill('outer'), 'inner']);
  });

  it('keeps an outline edge drawn twice with different subdivision as outline', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const square = [L(0, 0, 100, 0), L(100, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0)];
    expect(classifyCloseUpPolylines([...square, [P(0, 0), P(50, 0), P(100, 0)]], plate)).toEqual(Array(5).fill('outer'));
    expect(classifyCloseUpPolylines([...square, L(0, 0, 40, 0), L(0, 0, 100, 50)], plate)).toEqual([...Array(5).fill('outer'), 'inner']);
  });

  it('keeps a broken outline when the only closed loop is an edge notch', () => {
    const broken = [P(0, 0), P(100, 0), P(100, 100), P(0, 100)];
    expect(classifyCloseUpPolylines([broken, rectLoop(0, 40, 10, 60)], plate)).toEqual(['outer', 'outer']);
  });

  it('closes small outline gaps so a bend line stays inner', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    for (const gap of [0.001, 0.01, 0.5]) {
      expect(classifyCloseUpPolylines([L(0, 0, 100, 0), L(100, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, gap), L(50, 0, 50, 100)], plate))
        .toEqual([...Array(4).fill('outer'), 'inner']);
    }
    // A broken outline drawn as one polyline plus a bend line
    expect(classifyCloseUpPolylines([[P(0, 0.3), P(0, 0), P(100, 0), P(100, 100), P(0, 100), P(0, 0.6)], L(50, 0, 50, 100)], plate))
      .toEqual(['outer', 'inner']);
    // Endpoints a hair apart (different snap cells, well inside the tolerance)
    expect(classifyCloseUpPolylines([L(0, 0, 100, 0), L(100, 0.000072125, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0), L(0, 0, 100, 50)], plate))
      .toEqual([...Array(4).fill('outer'), 'inner']);
  });

  it('keeps a hole a hole when a line ties it to the outline', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const hole = [L(30, 30, 70, 30), L(70, 30, 70, 70), L(70, 70, 30, 70), L(30, 70, 30, 30)];
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), ...hole, L(0, 50, 30, 50)], plate))
      .toEqual(['outer', 'hole', 'hole', 'hole', 'hole', 'inner']);
    const square = [L(0, 0, 100, 0), L(100, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0)];
    expect(classifyCloseUpPolylines([...square, ...hole, L(0, 50, 30, 50)], plate))
      .toEqual([...Array(4).fill('outer'), 'hole', 'hole', 'hole', 'hole', 'inner']);
  });

  it('stays correct and fast on dense outlines', () => {
    const dense = Array.from({ length: 2202 }, (_, i) => P((i * 100) / 2201, 0));
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    expect(classifyCloseUpPolylines([dense, L(100, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0), [P(0, 0), P(50.01, 0), P(100, 0)]], plate))
      .toEqual(Array(5).fill('outer'));
    const N = 20000;
    const circleLines = Array.from({ length: N }, (_, i) => {
      const a0 = (i / N) * Math.PI * 2;
      const a1 = ((i + 1) / N) * Math.PI * 2;
      return [P(50 + 50 * Math.cos(a0), 50 + 50 * Math.sin(a0)), P(50 + 50 * Math.cos(a1), 50 + 50 * Math.sin(a1))];
    });
    const t0 = performance.now();
    const kinds = classifyCloseUpPolylines(circleLines, plate);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(kinds.every((k) => k === 'outer')).toBe(true);
  });

  it('never joins side-by-side lines into holes (parallel bend lines, "=" / "11" strokes)', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const wide = { minX: 0, minY: 0, maxX: 1000, maxY: 500 };
    const square = [L(0, 0, 1000, 0), L(1000, 0, 1000, 500), L(1000, 500, 0, 500), L(0, 500, 0, 0)];
    // Bend zone: two parallel bend lines 3 apart, edge to edge and short of the edges
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 1000, 500), L(0, 200, 1000, 200), L(0, 203, 1000, 203)], wide))
      .toEqual(['outer', 'inner', 'inner']);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 1000, 500), L(10, 200, 990, 200), L(10, 203, 990, 203)], wide))
      .toEqual(['outer', 'inner', 'inner']);
    expect(classifyCloseUpPolylines([...square, L(10, 200, 990, 200), L(10, 203, 990, 203)], wide))
      .toEqual([...Array(4).fill('outer'), 'inner', 'inner']);
    // Engraving strokes
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 1000, 500), L(400, 250, 440, 250), L(400, 254, 440, 254)], wide))
      .toEqual(['outer', 'inner', 'inner']);
    expect(classifyCloseUpPolylines([...square, L(400, 250, 400, 280), L(404, 250, 404, 280)], wide))
      .toEqual([...Array(4).fill('outer'), 'inner', 'inner']);
    const strokes = Array.from({ length: 30 }, (_, i) => L(100 + i * 4, 250, 100 + i * 4, 260));
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 1000, 500), ...strokes], wide)).toEqual(['outer', ...Array(30).fill('inner')]);
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), L(30, 40, 31, 40), L(30, 40.2, 31, 40.2)], plate))
      .toEqual(['outer', 'inner', 'inner']);
  });

  it('keeps every vertex of long diagonals (duplicate hypotenuse drawn as line and as polyline)', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const poly = [P(0, 0), P(50, 50), P(100, 100)];
    expect(classifyCloseUpPolylines([L(0, 0, 100, 100), L(100, 100, 0, 100), L(0, 100, 0, 0), poly], plate)).toEqual(Array(4).fill('outer'));
    expect(classifyCloseUpPolylines([poly, L(100, 100, 0, 100), L(0, 100, 0, 0), L(0, 0, 100, 100)], plate)).toEqual(Array(4).fill('outer'));
  });

  it('handles huge absolute coordinates without hanging', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    for (const [o, s] of [[1e12, 0.1], [-1e12, 0.1], [1e15, 100], [1e18, 100]]) {
      const sq = [L(o, o, o + s, o), L(o + s, o, o + s, o + s), L(o + s, o + s, o, o + s), L(o, o + s, o, o)];
      expect(classifyCloseUpPolylines(sq, { minX: o, minY: o, maxX: o + s, maxY: o + s })).toEqual(Array(4).fill('outer'));
    }
  });

  it('stays fast when thousands of long lines cross the whole part', () => {
    const N = 30000;
    const lines = Array.from({ length: N }, (_, i) => [P(0, (10 * i) / N), P(100, 90 + (10 * i) / N)]);
    const t0 = performance.now();
    classifyCloseUpPolylines(lines, plate);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it('stays fast on a fan of thousands of lines from one point (no quadratic node scans)', () => {
    const N = 20000;
    const fan = Array.from({ length: N }, (_, i) => [P(0, 0), P(50 + 50 * ((i * 0.618033988749895) % 1), (100 * (i + 0.5)) / N)]);
    const t0 = performance.now();
    const kinds = classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), ...fan], plate);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(kinds[0]).toBe('outer');
  });

  it('closes acute corners where both ends stop short of the tip (any angle)', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    // Tip at (1000, 0): both edges stop 3 short of the apex, bend chord across
    for (const deg of [5, 10, 30, 59]) {
      const a = (deg * Math.PI) / 180;
      const tan = Math.tan(a);
      const tri = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 * tan };
      const kinds = classifyCloseUpPolylines([
        L(0, 0, 997, 0),
        [P(1000 - 3 * Math.cos(a), 3 * Math.sin(a)), P(0, 1000 * tan)],
        L(0, 1000 * tan, 0, 0),
        L(500, 0, 500, 500 * tan),
      ], tri);
      expect(kinds, `${deg}° tip`).toEqual(['outer', 'outer', 'outer', 'inner']);
    }
  });

  it('finds the far T-junction of a long outline edge with a dense row of holes along it', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    // 1000×100 plate, bottom edge first with a T-corner overshoot, r=3 holes every 8 mm at 1 mm clearance
    const outline = [L(0, 0, 1020, 0), L(1000, 0, 1000, 100), L(1000, 100, 0, 100), L(0, 100, 0, 0)];
    const holes: Array<Array<{ x: number; y: number }>> = [];
    for (let x = 8; x < 1000; x += 8) {
      for (let i = 0; i < 32; i++) {
        const a0 = (i / 32) * Math.PI * 2;
        const a1 = ((i + 1) / 32) * Math.PI * 2;
        holes.push(L(x + 3 * Math.cos(a0), 4 + 3 * Math.sin(a0), x + 3 * Math.cos(a1), 4 + 3 * Math.sin(a1)));
      }
    }
    const kinds = classifyCloseUpPolylines([...outline, L(500, 0, 500, 100), ...holes], { minX: 0, minY: 0, maxX: 1020, maxY: 100 });
    expect(kinds.slice(0, 5)).toEqual([...Array(4).fill('outer'), 'inner']);
  });

  it('does not invent a hole from two short strokes whose ends converge pairwise', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const big = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 1000, 1000), L(499.5, 500.5, 500, 502), L(500.5, 500.5, 500, 500)], big))
      .toEqual(['outer', 'inner', 'inner']);
    // A real sloppy hole (corner gap 2) still closes
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 1000, 1000), L(100, 100, 110, 100), L(110, 100, 110, 110), L(110, 110, 100, 110), L(100, 110, 100, 102)], big))
      .toEqual(['outer', 'hole', 'hole', 'hole', 'hole']);
  });

  it('keeps a T-junction when a nearby point of the same node comes first', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const lines = [
      L(99.984, 20.016, 90, 40), // short stroke ending next to the T point
      L(0, 0, 120, 24), // slanted outline edge
      L(100, 20, 100, 120), // right edge starts exactly on it
      L(100, 120, 0, 120),
      L(0, 120, 0, 0),
      L(0, 60, 100, 60), // bend line
    ];
    expect(classifyCloseUpPolylines(lines, { minX: 0, minY: 0, maxX: 120, maxY: 120 }))
      .toEqual(['inner', 'outer', 'outer', 'outer', 'outer', 'inner']);
  });

  it('does not let one dense curve starve the outline after it of T-junction splits', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    const N = 12000;
    const ring = Array.from({ length: N }, (_, i) => {
      const a0 = ((i + 0.37) / N) * Math.PI * 2;
      const a1 = ((i + 1.37) / N) * Math.PI * 2;
      return [P(600 + 150 * Math.cos(a0), 250 + 150 * Math.sin(a0)), P(600 + 150 * Math.cos(a1), 250 + 150 * Math.sin(a1))];
    });
    // Outline split at the bend ends; the bottom line overshoots 20 past the right edge (T corner)
    const outline = [L(0, 0, 300, 0), L(300, 0, 1020, 0), L(1000, 0, 1000, 500), L(1000, 500, 300, 500), L(300, 500, 0, 500), L(0, 500, 0, 0)];
    const kinds = classifyCloseUpPolylines([...ring, ...outline, L(300, 0, 300, 500)], { minX: 0, minY: 0, maxX: 1020, maxY: 500 });
    expect(kinds.slice(N)).toEqual([...Array(6).fill('outer'), 'inner']);
    expect(kinds.slice(0, N).every((k) => k === 'hole')).toBe(true);
  });

  it('lets a long outline edge listed first reach its far T-junction despite thousands of later lines', () => {
    const L = (a: number, b: number, c: number, d: number) => [P(a, b), P(c, d)];
    // Bottom line overshoots the right edge (T corner); bend line; 150 exploded 32-line circles after it
    const outline = [L(0, 0, 1020, 0), L(1000, 0, 1000, 1000), L(1000, 1000, 0, 1000), L(0, 1000, 0, 0)];
    const holes: Array<Array<{ x: number; y: number }>> = [];
    for (let h = 0; h < 150; h++) {
      const cx = 100 + (h % 15) * 55;
      const cy = 150 + Math.floor(h / 15) * 75;
      for (let i = 0; i < 32; i++) {
        const a0 = (i / 32) * Math.PI * 2;
        const a1 = ((i + 1) / 32) * Math.PI * 2;
        holes.push(L(cx + 10 * Math.cos(a0), cy + 10 * Math.sin(a0), cx + 10 * Math.cos(a1), cy + 10 * Math.sin(a1)));
      }
    }
    const kinds = classifyCloseUpPolylines([...outline, L(500, 0, 500, 1000), ...holes], { minX: 0, minY: 0, maxX: 1020, maxY: 1000 });
    expect(kinds.slice(0, 5)).toEqual([...Array(4).fill('outer'), 'inner']);
  });

  it('marks closed loops strictly inside as holes', () => {
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), circle(50, 50, 8), rectLoop(10, 10, 20, 20)], plate))
      .toEqual(['outer', 'hole', 'hole']);
  });

  it('recognises a concave outline drawn as separate lines, including notch edges away from the bbox', () => {
    // L-profile: 40 x 50 with a 35 x 45 notch, six separate LINE pieces
    const l = [
      [P(0, 0), P(5, 0)], [P(5, 0), P(5, 45)], [P(5, 45), P(40, 45)],
      [P(40, 45), P(40, 50)], [P(40, 50), P(0, 50)], [P(0, 50), P(0, 0)],
    ];
    expect(classifyCloseUpPolylines(l, { minX: 0, minY: 0, maxX: 40, maxY: 50 })).toEqual(Array(6).fill('outer'));
  });

  it('chains separate lines inside the plate into a hole', () => {
    const slot = [[P(30, 30), P(70, 30)], [P(70, 30), P(70, 40)], [P(70, 40), P(30, 40)], [P(30, 40), P(30, 30)]];
    expect(classifyCloseUpPolylines([rectLoop(0, 0, 100, 100), ...slot], plate)).toEqual(['outer', 'hole', 'hole', 'hole', 'hole']);
  });

  it('falls back to the largest piece as outline when nothing closes', () => {
    expect(classifyCloseUpPolylines([[P(0, 0), P(100, 0), P(100, 80)], [P(20, 20), P(30, 30)]], plate))
      .toEqual(['outer', 'inner']);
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
