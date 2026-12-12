import { describe, expect, it } from 'vitest';
import { elevationPaths } from './elevationPaths';

describe('procedural elevation strokes', () => {
  it('leaves the centre clear when laying out a row of buildings from a setback', () => {
    const strokes = elevationPaths({ type: 'facades', heights: [20, 32, 27], x: 25, width: 7 }, 0);
    const outlines = strokes.filter(p => p.length === 10);
    expect(outlines).toHaveLength(3);
    expect(outlines[0][0]).toBe(25);
    expect(outlines[1][0]).toBeGreaterThan(outlines[0][2]);
    expect(outlines[2][0]).toBeGreaterThan(outlines[1][2]);
    expect(outlines.map(p => p[5])).toEqual([20, 32, 27]);
  });
  it('keeps all window endpoints inside each facade, including narrow and very wide buildings', () => {
    for (const [left, w, h] of [[-50, 8, 24], [5, 1, 200], [12, 125, 3]]) {
      const [outline, ...windows] = elevationPaths({ type: 'facades', y: -3, buildings: [[left, w, h]] }, 0);
      expect(outline).toEqual([left, -3, left + w, -3, left + w, h - 3, left, h - 3, left, -3]);
      expect(windows.length).toBeGreaterThan(0);
      for (const [x1, y1, x2, y2] of windows) {
        expect(left < x1 && x1 < x2 && x2 < left + w).toBe(true);
        expect(-3 < y1 && y1 === y2 && y2 < h - 3).toBe(true);
      }
    }
  });
  it('braces a tapered span and leaves the arch clear at the base', () => {
    const levels = [[2, 8], [12, 5], [19, 3]];
    const tower = elevationPaths({ type: 'truss', levels, x: 7, arch: true }, 0);
    expect(tower).toContainEqual([2, 12, 10, 19]);
    expect(tower).toContainEqual([12, 12, 4, 19]);
    expect(tower).not.toContainEqual([-1, 2, 15, 2]);
    const arch = tower.find(p => p.length > 10)!;
    expect(arch[0] + arch.at(-2)!).toBeCloseTo(14);
    expect(arch[1]).toBe(2);
    expect(arch.at(-1)).toBe(2);
  });
  it('closes a pointed top without creating a zero-length rail or duplicate diagonals', () => {
    expect(elevationPaths({ type: 'truss', levels: [[0, 5], [12, 0]] }, 0)).toEqual([
      [-5, 0, 5, 0], [-5, 0, 0, 12], [5, 0, 0, 12],
    ]);
  });
  it('rejects invalid dimensions or an oversized pattern before it can modify the document', () => {
    for (const buildings of [[[1, 0, 5]], [[2, 5]], Array(40).fill([0, 2, 6])]) {
      expect(() => elevationPaths({ type: 'facades', buildings }, 0)).toThrow();
    }
    for (const levels of [[[0, 5]], [[0, 5], [0, 6]], [[0, 5], [1, NaN]]]) {
      expect(() => elevationPaths({ type: 'truss', levels }, 0)).toThrow();
    }
  });
});
