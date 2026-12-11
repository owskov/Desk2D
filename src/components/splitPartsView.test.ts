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
