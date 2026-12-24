import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { screenToWorld, worldToScreen } from '../renderer/canvasRenderer';
import { entitiesUnder, filletBannerSlot } from './commandBannerSlot';

// A 1280×800 window leaves about 1280×640 for the drawing. Zoom Extents puts the top edge of a
// 200×100 plate a few pixels below the top of the pane: exactly where the FILLET instruction sits.
const pane = { width: 1280, height: 640 };
const camera = { x: 100, y: 50, zoom: 5.9 };
const toWorld = (p: { x: number; y: number }) => screenToWorld(p, camera, pane.width, pane.height);
const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
  ({ id, type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

function plate(): CadDocument {
  const doc = createBlankDocument();
  return {
    ...doc,
    camera,
    entities: [line('top', 0, 100, 200, 100), line('right', 200, 0, 200, 100),
      line('bottom', 0, 0, 200, 0), line('left', 0, 0, 0, 100)],
  };
}

// The measured FILLET instruction at its top place (banner stack plus its 8 px offset).
const banner = { x: 340, y: 2, w: 600, h: 36 };

describe('FILLET instruction place', () => {
  it('the fixed top place covers the picked top edge of a fitted plate (before)', () => {
    const doc = plate();
    const topEdge = worldToScreen({ x: 100, y: 100 }, camera, pane.width, pane.height);
    expect(topEdge.y).toBeGreaterThan(banner.y);
    expect(topEdge.y).toBeLessThan(banner.y + banner.h);
    expect(entitiesUnder(doc, ['top'], banner, toWorld)).toBe(true);
  });

  it('moves to the bottom place, which leaves the picked line visible (after)', () => {
    const doc = plate();
    expect(filletBannerSlot(doc, ['top'], banner, pane.height, toWorld)).toBe('bottom');
    const bottomPlace = { ...banner, y: pane.height - banner.y - banner.h };
    expect(entitiesUnder(doc, ['top'], bottomPlace, toWorld)).toBe(false);
  });

  it('stays at the top when nothing is picked or the picked line is clear of it', () => {
    const doc = plate();
    expect(filletBannerSlot(doc, undefined, banner, pane.height, toWorld)).toBe('top');
    expect(filletBannerSlot(doc, [], banner, pane.height, toWorld)).toBe('top');
    // Upright legs end at the top edge outside the centred instruction.
    expect(filletBannerSlot(doc, ['left'], banner, pane.height, toWorld)).toBe('top');
    expect(filletBannerSlot(doc, ['bottom'], banner, pane.height, toWorld)).toBe('top');
  });

  it('turns see-through when a picked line runs under both places', () => {
    const doc = { ...plate(), entities: [line('tall', 100, -60, 100, 160)] };
    expect(filletBannerSlot(doc, ['tall'], banner, pane.height, toWorld)).toBe('see-through');
  });

  it('counts arcs by their curve, not their bounding box', () => {
    const doc = {
      ...plate(),
      entities: [{ id: 'arc', type: 'arc', layer: '0', center: { x: 100, y: 0 }, radius: 100, startAngle: 0, endAngle: Math.PI }] as CadEntity[],
    };
    expect(filletBannerSlot(doc, ['arc'], banner, pane.height, toWorld)).toBe('bottom');
  });
});
