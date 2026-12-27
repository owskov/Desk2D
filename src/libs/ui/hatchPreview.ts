import { generateHatchSegments, type HatchPatternName, type Segment2D } from '@geom/index';

export interface HatchPreviewData {
  width: number;
  height: number;
  isSolid: boolean;
  segments: Segment2D[];
}

const THUMB_SCALE_BY_PATTERN: Record<Exclude<HatchPatternName, 'SOLID'>, number> = {
  D2_WOOL: 0.34, D2_RIGID: 0.54, D2_END: 0.44, D2_GRAIN: 0.55,
  D2_PLY: 0.9, D2_GYPSUM: 1.2, D2_PLASTER: 1.2, D2_SAND: 0.8,
  D2_EARTH: 0.8, D2_STEEL: 0.8, D2_TILE: 0.26,
  ANSI31: 1.5,
  ANSI32: 1.0,
  ANSI37: 1.5,
  CROSS: 1.5,
  NET: 1.8,
  DASH: 1.4,
  DOTS: 1.4,
  'AR-BRICK': 1.25,
  'AR-CONC': 1.05,
  HEX: 1.05,
  ZIGZAG: 1.15,
  GRASS: 1.15,
};

/**
 * Generates clipped 2D vector line segments for rendering crisp SVG hatch pattern thumbnails
 * and live angle/scale previews in HatchModal.
 */
export function buildHatchThumbnailSegments(
  pattern: HatchPatternName,
  options?: {
    width?: number;
    height?: number;
    angleDeg?: number;
    scale?: number;
  },
): HatchPreviewData {
  const width = options?.width ?? 64;
  const height = options?.height ?? 36;
  if (pattern === 'SOLID') {
    return { width, height, isSolid: true, segments: [] };
  }
  const baseScale = THUMB_SCALE_BY_PATTERN[pattern] ?? 1.25;
  const userScale = options?.scale !== undefined && Number.isFinite(options.scale) && options.scale > 0
    ? Math.max(0.25, Math.min(6, options.scale))
    : 1;
  const effectiveScale = baseScale * userScale;
  const angleDeg = options?.angleDeg !== undefined && Number.isFinite(options.angleDeg) ? options.angleDeg : 0;
  const box = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const segments = generateHatchSegments([box], pattern, angleDeg, effectiveScale, 48);
  return { width, height, isSolid: false, segments };
}
