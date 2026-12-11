import { describe, expect, it } from 'vitest';
import { fitViewToBBox, polylinePointsAttr } from './splitPartsView';

const P = (x: number, y: number) => ({ x, y });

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
