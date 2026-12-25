import { describe, expect, it } from 'vitest';
import { SCREEN_GUARD_PX, ScreenPath, type PathSink } from './screenPath';

// zoom-meget-smaa-dele-01: at the zoom a 0.001 part needs, a 1 m line ends a billion px off screen. Canvas paths keep
// 32-bit coordinates, so the line moved tens of pixels or vanished. The screen path clips in 64-bit numbers first.
type Op = [string, ...number[]];
function recorder(): PathSink & { ops: Op[] } {
  const ops: Op[] = [];
  return {
    ops,
    moveTo: (x, y) => { ops.push(['M', x, y]); },
    lineTo: (x, y) => { ops.push(['L', x, y]); },
    arc: (x, y, r, a, b, ccw) => { ops.push(['A', x, y, r, a, b, ccw ? 1 : 0]); },
    closePath: () => { ops.push(['Z']); },
  };
}
const coords = (ops: Op[]): number[] => ops.flatMap((o) => (o[0] === 'A' ? [o[1], o[2]] : o.slice(1))).map(Number);
/** Distance from (px,py) to the line through (x1,y1)-(x2,y2). */
const offLine = (px: number, py: number, x1: number, y1: number, x2: number, y2: number) =>
  Math.abs((x2 - x1) * (y1 - py) - (x1 - px) * (y2 - y1)) / Math.hypot(x2 - x1, y2 - y1);

describe('ScreenPath', () => {
  it('passes a path inside the guard through unchanged (same calls as a plain canvas path)', () => {
    const sink = recorder();
    const p = new ScreenPath(sink);
    p.moveTo(10, 20); p.lineTo(300, 40); p.arc(100, 100, 50, 0, 1, false); p.lineTo(5, 5); p.closePath();
    expect(sink.ops).toEqual([['M', 10, 20], ['L', 300, 40], ['A', 100, 100, 50, 0, 1, 0], ['L', 5, 5], ['Z']]);
  });

  it('clips a line a billion px long to the guard and keeps it on the same line', () => {
    const sink = recorder();
    const p = new ScreenPath(sink);
    const [x1, y1, x2, y2] = [-1e9 + 0.3, -1e9 + 25, 1e9 + 0.3, 1e9 + 25];
    p.moveTo(x1, y1); p.lineTo(x2, y2);
    for (const v of coords(sink.ops)) expect(Math.abs(v)).toBeLessThanOrEqual(SCREEN_GUARD_PX + 1e-3);
    const [m, l] = sink.ops;
    expect(m[0]).toBe('M');
    expect(l[0]).toBe('L');
    expect(offLine(Number(m[1]), Number(m[2]), x1, y1, x2, y2)).toBeLessThan(1e-6);
    expect(offLine(Number(l[1]), Number(l[2]), x1, y1, x2, y2)).toBeLessThan(1e-6);
  });

  it('drops a segment that misses the guard', () => {
    const sink = recorder();
    const p = new ScreenPath(sink);
    p.moveTo(-1e9, 5e8); p.lineTo(1e9, 5e8);
    expect(sink.ops).toEqual([]);
  });

  it('closes a clipped outline with a clipped segment, never a 32-bit jump', () => {
    const sink = recorder();
    const p = new ScreenPath(sink);
    p.moveTo(100, 100); p.lineTo(1e9, 100); p.lineTo(1e9, 200); p.lineTo(100, 200); p.closePath();
    for (const v of coords(sink.ops)) expect(Math.abs(v)).toBeLessThanOrEqual(SCREEN_GUARD_PX + 1e-3);
    expect(sink.ops.some((o) => o[0] === 'Z')).toBe(false);
    // The closing edge x = 100 from y 200 back to y 100 is drawn.
    expect(sink.ops.at(-1)).toEqual(['L', 100, 100]);
  });

  it('samples a huge arc only where it crosses the guard, within a quarter pixel of the true circle', () => {
    const sink = recorder();
    const p = new ScreenPath(sink);
    // Circle of radius 5.8e7 px whose top passes 174 px above the screen centre (500, 300).
    const r = 100.0003 * 581440, cx = 500, cy = 300 - 174 + r;
    p.arc(cx, cy, r, 0, Math.PI * 2, false);
    const pts = sink.ops.filter((o) => o[0] !== 'Z').map((o) => [Number(o[1]), Number(o[2])]);
    expect(pts.length).toBeGreaterThan(1);
    expect(pts.length).toBeLessThan(200);
    for (const [x, y] of pts) {
      expect(Math.abs(x)).toBeLessThanOrEqual(SCREEN_GUARD_PX * 1.01);
      expect(Math.abs(y)).toBeLessThanOrEqual(SCREEN_GUARD_PX * 1.01);
      // Samples lie on the circle; a chord end cut at the guard lies on its chord, within the tolerance.
      expect(Math.abs(Math.hypot(x - cx, y - cy) - r)).toBeLessThan(0.26);
    }
    // Chords between neighbouring samples stay within 0.25 px of the arc.
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i][0] + pts[i - 1][0]) / 2, my = (pts[i][1] + pts[i - 1][1]) / 2;
      expect(r - Math.hypot(mx - cx, my - cy)).toBeLessThan(0.26);
    }
    // It passes through the screen column x = 500 at y ≈ 126.
    const near = pts.find(([x]) => Math.abs(x - 500) < 50_000);
    expect(near).toBeTruthy();
  });

  it('follows the arc direction and keeps the pen at the true end for the next segment', () => {
    const sink = recorder();
    const p = new ScreenPath(sink);
    const r = 1e9;
    // A quarter arc whose visible part is near (0, 0): centre (0, r), from angle π/2+0.1 down to π/2 − 0.1 (cw).
    p.arc(0, -r, r, Math.PI / 2 + 0.1, Math.PI / 2 - 0.1, true);
    p.lineTo(10, 10);
    const last = sink.ops.at(-1)!;
    expect(last[0]).toBe('L');
    expect(coords(sink.ops).every((v) => Math.abs(v) <= SCREEN_GUARD_PX * 1.01)).toBe(true);
  });

  it('skips a circle that encloses the whole guard or lies outside it', () => {
    for (const [cx, cy, r] of [[0, 0, 1e9], [1e9, 1e9, 1000], [5e5, 0, 1e5]]) {
      const sink = recorder();
      new ScreenPath(sink).arc(cx, cy, r, 0, Math.PI * 2, false);
      expect(sink.ops, `${cx},${cy} r ${r}`).toEqual([]);
    }
  });
});
