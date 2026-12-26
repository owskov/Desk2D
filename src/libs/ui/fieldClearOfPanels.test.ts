import { describe, expect, it } from 'vitest';
import { fieldClearOfPanels } from './fieldClearOfPanels';

const area = { left: 0, top: 80, right: 1280, bottom: 720 };
const size = { w: 260, h: 40 };
// The docked Parameters & constraints panel: 420 px wide on the right.
const panel = { left: 860, top: 80, right: 1280, bottom: 720 };
const clear = (pos: { left: number; top: number }) =>
  pos.left + size.w <= panel.left || pos.left >= panel.right || pos.top + size.h <= panel.top || pos.top >= panel.bottom;

describe('fieldClearOfPanels', () => {
  it('puts the field beside its point when nothing is in the way', () => {
    expect(fieldClearOfPanels({ x: 300, y: 300 }, size, area, [panel])).toEqual({ left: 308, top: 304 });
  });

  it('moves the field out from under the docked panel, next to it', () => {
    const pos = fieldClearOfPanels({ x: 700, y: 300 }, size, area, [panel]);
    expect(clear(pos)).toBe(true);
    expect(pos.left + size.w).toBeLessThanOrEqual(panel.left);
    expect(pos.top).toBe(304);
  });

  it('keeps the field inside the drawing area for a point under the panel', () => {
    const pos = fieldClearOfPanels({ x: 1000, y: 700 }, size, area, [panel]);
    expect(clear(pos)).toBe(true);
    expect(pos.top + size.h).toBeLessThanOrEqual(area.bottom);
    expect(pos.left).toBeGreaterThanOrEqual(area.left);
  });

  it('stays beside the point when the panels leave no room', () => {
    const full = { left: 0, top: 80, right: 1280, bottom: 720 };
    expect(fieldClearOfPanels({ x: 300, y: 300 }, size, area, [full])).toEqual({ left: 308, top: 304 });
  });
});
