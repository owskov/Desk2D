import { describe, expect, it } from 'vitest';
import { keepWholeOnShrink } from './fitAroundPanels';

const bb = { minX: 0, minY: 0, maxX: 100, maxY: 60 };
const prev = { width: 956, height: 532 };
const anchor = (cam: { x: number; y: number; zoom: number }, from: number, to: number) =>
  ({ ...cam, y: cam.y + (from - to) / (2 * cam.zoom) });
const shown = (cam: { x: number; y: number; zoom: number }, size: { width: number; height: number }) => {
  const hw = size.width / (2 * cam.zoom), hh = size.height / (2 * cam.zoom);
  return bb.minX >= cam.x - hw && bb.maxX <= cam.x + hw && bb.minY >= cam.y - hh && bb.maxY <= cam.y + hh;
};

describe('keepWholeOnShrink (User Test bank-f-047-01 R2 N-01)', () => {
  it('keeps the zoom and moves a whole drawing up when the lower canvas still has room for it', () => {
    const cur = { x: 50, y: 30, zoom: 6.5 };
    const next = { width: 956, height: 435 };
    const kept = keepWholeOnShrink(bb, cur, anchor(cur, 532, 435), prev, next);
    expect(kept?.zoom).toBe(6.5);
    expect(shown(anchor(cur, 532, 435), next)).toBe(false);
    expect(kept && shown(kept, next)).toBe(true);
  });

  it('zooms out only as far as needed when the drawing no longer fits', () => {
    const cur = { x: 50, y: 30, zoom: 7.5367 };
    const next = { width: 956, height: 435 };
    const kept = keepWholeOnShrink(bb, cur, anchor(cur, 532, 435), prev, next);
    expect(kept && kept.zoom < cur.zoom).toBe(true);
    expect(kept && shown(kept, next)).toBe(true);
  });

  it('leaves the view alone when the drawing was not whole, is still whole, or the canvas grew', () => {
    const zoomedIn = { x: 50, y: 30, zoom: 40 };
    expect(keepWholeOnShrink(bb, zoomedIn, anchor(zoomedIn, 532, 435), prev, { width: 956, height: 435 })).toBeNull();
    const small = { x: 50, y: 30, zoom: 2 };
    expect(keepWholeOnShrink(bb, small, anchor(small, 532, 500), prev, { width: 956, height: 500 })).toBeNull();
    expect(keepWholeOnShrink(bb, small, small, prev, { width: 956, height: 600 })).toBeNull();
  });
});
