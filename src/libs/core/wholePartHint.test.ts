import { describe, expect, it } from 'vitest';
import { wholePartTarget, newPartBounds, partNeedsWholeView, takeWholePartHint, WHOLE_PART_HINT_MAX } from './wholePartHint';

const view = { minX: 0, minY: 0, maxX: 500, maxY: 300 };

describe('nybegynder-emne-01: »Show whole object« after drawing a part larger than the view', () => {
  it('offers it when the new part is wider or taller than the view', () => {
    // 600 × 200 mm shelf in a 500 mm wide view (the first-time user at 200 % zoom).
    expect(partNeedsWholeView({ minX: 0, minY: 0, maxX: 600, maxY: 200 }, view)).toBe(true);
    expect(partNeedsWholeView({ minX: 100, minY: -50, maxX: 200, maxY: 400 }, view)).toBe(true);
  });

  it('offers it when most of the part lies outside the view', () => {
    expect(partNeedsWholeView({ minX: 400, minY: 200, maxX: 800, maxY: 500 }, view)).toBe(true);
  });

  it('stays quiet when the part is in view or only a little of it is cut at the edge', () => {
    expect(partNeedsWholeView({ minX: 10, minY: 10, maxX: 300, maxY: 200 }, view)).toBe(false);
    expect(partNeedsWholeView({ minX: 200, minY: 100, maxX: 520, maxY: 250 }, view)).toBe(false);
    expect(partNeedsWholeView({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }, view)).toBe(false);
  });

  it('keeps the plate around its last hole, but shows just the new detail on a large plan', () => {
    for (const unit of [1, 1 / 25.4]) {
      const hole = { minX: 370 * unit, minY: 120 * unit, maxX: 380 * unit, maxY: 130 * unit };
      const plate = { minX: 0, minY: 0, maxX: 400 * unit, maxY: 150 * unit };
      for (const width of [800, 1500]) {
        expect(wholePartTarget(hole, plate, width, 400)).toEqual({ bounds: plate, newOnly: false });
        expect(wholePartTarget(hole, { ...plate, maxY: 50000 * unit }, width, 400)).toEqual({ bounds: hole, newOnly: true });
      }
    }
  });

  it('finds only the objects the command added', () => {
    const before = [{ id: 'a' }, { id: 'b' }];
    const after = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const bbox = (e: { id: string }) => (e.id === 'c' ? { minX: 0, minY: 0, maxX: 600, maxY: 200 } : { minX: -9e9, minY: -9e9, maxX: 9e9, maxY: 9e9 });
    expect(newPartBounds(before, after, bbox)).toEqual({ minX: 0, minY: 0, maxX: 600, maxY: 200 });
    expect(newPartBounds(after, after, bbox)).toBeNull();
    // Moving or changing existing objects is not "a part just drawn".
    expect(newPartBounds(before, [{ id: 'a' }, { id: 'b2' }], bbox)).toBeNull();
  });

  it('is offered only a few times, then never again for a practised user', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const shown = Array.from({ length: WHOLE_PART_HINT_MAX + 2 }, () => takeWholePartHint(storage));
    expect(shown.filter(Boolean)).toHaveLength(WHOLE_PART_HINT_MAX);
    expect(shown.slice(WHOLE_PART_HINT_MAX)).toEqual([false, false]);
  });

  it('still works once per session when storage is blocked', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    const session = new Map<string, number>();
    expect(takeWholePartHint(blocked, session)).toBe(true);
    expect(takeWholePartHint(blocked, session)).toBe(true);
    expect(takeWholePartHint(blocked, session)).toBe(true);
    expect(takeWholePartHint(blocked, session)).toBe(false);
  });
});
