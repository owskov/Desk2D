import { describe, expect, it } from 'vitest';
import { placeFloatingCard, type PlacementRect } from './floatingCardPlacement';

const rect = (left: number, top: number, right: number, bottom: number): PlacementRect => ({ left, top, right, bottom });
const base = { viewportWidth: 1280, viewportHeight: 720, cardWidth: 360, cardHeight: 150, minHeight: 110, topLimit: 155 };
const cardRect = (p: { bottom: number; maxHeight: number }, vw = 1280, vh = 720, w = 360) =>
  rect(vw - 16 - w, vh - p.bottom - p.maxHeight, vw - 16, vh - p.bottom);
const overlap = (a: PlacementRect, b: PlacementRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

describe('placeFloatingCard (toast-over-gembanner-01)', () => {
  it('sits at the bottom right when nothing is there', () => {
    expect(placeFloatingCard({ ...base, obstacles: [] })).toEqual({ bottom: 8, maxHeight: 150 });
  });

  it('moves above the command line and the save notice that grows over the drawing (the reported case)', () => {
    const statusBar = rect(0, 692, 1280, 720);
    const commandLine = rect(0, 607, 1280, 692);
    const saveNotice = rect(512, 607, 1280, 662); // "Download verified" and "Not yet" at its right end
    const p = placeFloatingCard({ ...base, obstacles: [statusBar, commandLine, saveNotice] })!;
    expect(p).not.toBeNull();
    for (const o of [statusBar, commandLine, saveNotice]) expect(overlap(cardRect(p), o)).toBe(false);
    expect(720 - p.bottom).toBe(607 - 8);
  });

  it('stacks above every obstacle in its column, in any order', () => {
    const obstacles = [rect(900, 400, 1280, 450), rect(0, 600, 1280, 720), rect(1000, 470, 1200, 590)];
    const p = placeFloatingCard({ ...base, cardHeight: 120, obstacles })!;
    for (const o of obstacles) expect(overlap(cardRect(p), o)).toBe(false);
  });

  it('ignores what is beside its column, such as the centred outcome strip on a wide window', () => {
    const outcome = rect(580, 560, 1340 - 760, 600);
    expect(placeFloatingCard({ ...base, viewportWidth: 1920, viewportHeight: 1080, obstacles: [outcome] })).toEqual({ bottom: 8, maxHeight: 150 });
  });

  it('shrinks to the room that is left and scrolls, but never below its smallest useful height', () => {
    const tall = { ...base, cardHeight: 560 };
    const p = placeFloatingCard({ ...tall, obstacles: [rect(0, 560, 1280, 720)] })!;
    expect(p.maxHeight).toBe(560 - 8 - 155);
    expect(720 - p.bottom - p.maxHeight).toBeGreaterThanOrEqual(155);
  });

  it('waits (null) when there is no room, for example under an expanded history drawer at 1024×680', () => {
    const drawer = rect(0, 260, 1024, 680);
    expect(placeFloatingCard({ ...base, viewportWidth: 1024, viewportHeight: 680, obstacles: [drawer] })).toBeNull();
  });

  it('waits when an obstacle reaches above the workspace', () => {
    expect(placeFloatingCard({ ...base, obstacles: [rect(1000, 0, 1280, 720)] })).toBeNull();
  });

  it('ignores empty rectangles and has no room in an empty window', () => {
    expect(placeFloatingCard({ ...base, obstacles: [rect(1000, 600, 1000, 700)] })).toEqual({ bottom: 8, maxHeight: 150 });
    expect(placeFloatingCard({ ...base, viewportWidth: 0, obstacles: [] })).toBeNull();
  });
});
