import { describe, expect, it } from 'vitest';
import type { HatchPatternName } from '@geom/index';
import { buildHatchThumbnailSegments } from '../libs/ui/hatchPreview';

const ALL_PATTERNS: HatchPatternName[] = [
  'SOLID', 'ANSI31', 'ANSI32', 'ANSI37', 'CROSS', 'NET', 'DASH', 'DOTS',
  'AR-BRICK', 'AR-CONC', 'HEX', 'ZIGZAG', 'GRASS',
];

describe('Wave 2 UX — Hatch pattern thumbnails & live preview geometry', () => {
  it('produces valid bounded vector segments for every non-solid hatch pattern', () => {
    for (const pat of ALL_PATTERNS) {
      const data = buildHatchThumbnailSegments(pat);
      expect(data.width).toBe(64);
      expect(data.height).toBe(36);
      if (pat === 'SOLID') {
        expect(data.isSolid).toBe(true);
        expect(data.segments).toEqual([]);
      } else {
        expect(data.isSolid).toBe(false);
        expect(data.segments.length, `Pattern ${pat} should render visible thumbnail lines`).toBeGreaterThan(2);
        for (const seg of data.segments) {
          expect(Number.isFinite(seg.p1.x) && Number.isFinite(seg.p1.y)).toBe(true);
          expect(Number.isFinite(seg.p2.x) && Number.isFinite(seg.p2.y)).toBe(true);
          expect(seg.p1.x).toBeGreaterThanOrEqual(-0.01);
          expect(seg.p1.x).toBeLessThanOrEqual(64.01);
          expect(seg.p2.y).toBeGreaterThanOrEqual(-0.01);
          expect(seg.p2.y).toBeLessThanOrEqual(36.01);
        }
      }
    }
  });

  it('reacts to custom angle and scale in the live hatch preview', () => {
    const base = buildHatchThumbnailSegments('ANSI31', { width: 160, height: 54, angleDeg: 0, scale: 1 });
    const denser = buildHatchThumbnailSegments('ANSI31', { width: 160, height: 54, angleDeg: 0, scale: 0.5 });
    const rotated = buildHatchThumbnailSegments('ANSI31', { width: 160, height: 54, angleDeg: 90, scale: 1 });
    expect(denser.segments.length).toBeGreaterThan(base.segments.length);
    expect(rotated.segments[0]).not.toEqual(base.segments[0]);
  });
});
