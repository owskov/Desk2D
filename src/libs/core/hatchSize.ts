import { isMaterial, materialBounds, materialRenderScale, HATCH_DEFINITIONS, type HatchPatternName, type Point2D } from '@geom/index';
import type { CadUnit } from './types';
import { MM_PER_UNIT } from './quickCalcExpr';

/**
 * skravering-maal-i-mm-01: the one true size of a built-in hatch pattern at scale 1, in drawing units.
 * The hatch engine draws every pattern in drawing units times the hatch scale, so size × scale is what the user sees.
 *
 * - `spacing`: distance between parallel lines (ANSI31, DASH)
 * - `repeat`: a group of lines repeats every `size` (ANSI32: two lines per step)
 * - `square`: lines in two directions at right angles make squares of `size` (CROSS tiles, ANSI37, NET)
 * - `dots`: dots `size` apart in rows `size` apart (DOTS)
 * - `brick`: bricks `size` long and `height` high (AR-BRICK)
 *
 * Patterns without one meaningful size (SOLID, AR-CONC, HEX, ZIGZAG, GRASS) return null: no number is better than a
 * wrong one.
 */
export type HatchPatternSize =
  | { kind: 'spacing' | 'repeat' | 'square' | 'dots' | 'module'; size: number }
  | { kind: 'brick'; size: number; height: number };

const SIZES: Partial<Record<HatchPatternName, HatchPatternSize>> = {
  // A repeat is measured along a lattice axis, or across groups of parallel lines.
  D2_WOOL: { kind: 'module', size: 100 },
  D2_RIGID: { kind: 'module', size: 28 },
  D2_END: { kind: 'module', size: 80 },
  D2_GRAIN: { kind: 'module', size: 60 },
  D2_PLY: { kind: 'module', size: 12 },
  D2_GYPSUM: { kind: 'module', size: 12 },
  D2_PLASTER: { kind: 'module', size: 10 },
  D2_SAND: { kind: 'module', size: 36 },
  D2_EARTH: { kind: 'module', size: 40 },
  D2_STEEL: { kind: 'module', size: 16 },
  D2_TILE: { kind: 'module', size: 100 },
  ANSI31: { kind: 'spacing', size: 5 },
  DASH: { kind: 'spacing', size: 5 },
  ANSI32: { kind: 'repeat', size: 10 },
  ANSI37: { kind: 'square', size: 5 },
  CROSS: { kind: 'square', size: 6 },
  NET: { kind: 'square', size: 4 },
  DOTS: { kind: 'dots', size: 4 },
  'AR-BRICK': { kind: 'brick', size: 10, height: 5 },
};

export function hatchPatternSize(pattern: HatchPatternName): HatchPatternSize | null {
  return Object.prototype.hasOwnProperty.call(SIZES, pattern) ? SIZES[pattern]! : null;
}

const positive = (v: number): boolean => Number.isFinite(v) && v > 0;

/** The pattern's size in drawing units at `scale`, or null when the pattern has no single size. */
export function hatchSizeForScale(pattern: HatchPatternName, scale: number): number | null {
  const s = hatchPatternSize(pattern);
  return s && positive(scale) ? s.size * scale : null;
}

/** The hatch scale that gives the pattern `size` drawing units, or null when it has no single size. */
export function hatchScaleForSize(pattern: HatchPatternName, size: number): number | null {
  const s = hatchPatternSize(pattern);
  // 12 significant digits: 1/8" at 1:48 is stored as 1.2, not 1.1999999999999997, in F2D, DXF and DWG.
  return s && positive(size) ? Number((size / s.size).toPrecision(12)) : null;
}

/** Paper is measured in mm for metric drawings and in inches for inch and foot drawings. */
export function hatchPaperUnit(units: CadUnit): 'mm' | 'in' {
  return units === 'in' || units === 'ft' ? 'in' : 'mm';
}

/** Common sheet scales 1:N offered for "Size on paper"; `current` (the drawing's annotation scale) is always included. */
export function hatchPaperScales(units: CadUnit, current?: number): number[] {
  const base = hatchPaperUnit(units) === 'in'
    ? [1, 2, 4, 8, 12, 16, 24, 48, 96, 192]
    : [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  const out = current !== undefined && positive(current) && !base.includes(current) ? [...base, current] : base;
  return [...out].sort((a, b) => a - b);
}

/** A length on paper (mm or in, see hatchPaperUnit) at 1:`denom` as drawing units. */
export function hatchPaperToDrawing(paper: number, denom: number, units: CadUnit): number {
  const paperMm = paper * (hatchPaperUnit(units) === 'in' ? 25.4 : 1);
  return (paperMm * denom) / MM_PER_UNIT[units];
}

/** A length in drawing units as printed at 1:`denom` (mm or in, see hatchPaperUnit). */
export function hatchDrawingToPaper(drawing: number, denom: number, units: CadUnit): number {
  const paperMm = (drawing * MM_PER_UNIT[units]) / denom;
  return paperMm / (hatchPaperUnit(units) === 'in' ? 25.4 : 1);
}

/**
 * A value shown in the size field: 6 significant digits, no float noise (0.1 / 3 * 3 → 0.1, 2.5 / 48 →
 * 0.0520833 rather than 0.05208333333). Display only: the scale is not touched unless the user types.
 */
export function hatchFieldNumber(value: number): number {
  return Number.isFinite(value) ? Number(value.toPrecision(6)) : value;
}

/** A length for display: at most 4 significant digits, no float noise, with the unit symbol. */
export function formatHatchNumber(value: number): string {
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toPrecision(4)));
}

export function formatHatchLength(value: number, units: CadUnit | null): string {
  const n = formatHatchNumber(value);
  return units ? `${n} ${units}` : n;
}

/** The pattern's size at `scale` as shown to the user: "5 mm", "200 × 200 mm", "240 × 120 mm"; null without one. */
export function formatHatchPatternSize(pattern: HatchPatternName, scale: number, units: CadUnit | null): string | null {
  const ps = hatchPatternSize(pattern);
  if (!ps || !positive(scale)) return null;
  const unit = units ? ` ${units}` : '';
  if (ps.kind === 'square') return `${formatHatchNumber(ps.size * scale)} × ${formatHatchNumber(ps.size * scale)}${unit}`;
  if (ps.kind === 'brick') return `${formatHatchNumber(ps.size * scale)} × ${formatHatchNumber(ps.height * scale)}${unit}`;
  return formatHatchLength(ps.size * scale, units);
}

/** Width and height of an area to hatch, in drawing units. */
export interface HatchArea {
  w: number;
  h: number;
}

/** The bounding box of hatches' outlines (one pass over their loop points, no hatch lines are built). */
export function hatchAreaOf(hatches: readonly { loops: readonly (readonly Point2D[])[] }[]): HatchArea | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const h of hatches) {
    for (const loop of h.loops) {
      for (const p of loop) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }
  if (!(maxX > minX) || !(maxY > minY)) return null;
  return { w: maxX - minX, h: maxY - minY };
}

/** The densest line distance of a pattern at scale 1 (its smallest family spacing). */
function densestSpacing(pattern: HatchPatternName): number | null {
  if (pattern === 'SOLID' || !Object.prototype.hasOwnProperty.call(HATCH_DEFINITIONS, pattern)) return null;
  return Math.min(...HATCH_DEFINITIONS[pattern as Exclude<HatchPatternName, 'SOLID'>].map((f) => f.spacing));
}

/** Lines across the area's diagonal at most: the drawing never has to thin the pattern (its limit is 240 and more). */
const MAX_LINES_ACROSS = 200;
/** Fewer lines than this across the whole area and the pattern can hardly be recognised. */
const MIN_LINES_ACROSS = 8;
/** More lines than this across the short side and the hatch reads as a grey area. */
const MAX_LINES_SHORT_SIDE = 60;
/** A suggestion aims at this many lines across the short side. */
const TARGET_LINES_SHORT_SIDE = 25;

/** True when the pattern at `scale` can be read in the area: not a grey blur, not one or two stray lines. */
export function hatchAreaReadable(pattern: HatchPatternName, area: HatchArea, scale: number): boolean {
  const c = densestSpacing(pattern);
  if (c === null || !positive(scale)) return true;
  const step = c * scale;
  const diag = Math.hypot(area.w, area.h);
  const short = Math.min(area.w, area.h);
  return diag / step >= MIN_LINES_ACROSS && diag / step <= MAX_LINES_ACROSS && short / step <= MAX_LINES_SHORT_SIDE;
}

/** Round up to a clean scale on the 1 – 2 – 2.5 – 5 – 10 ladder. */
function ceilCleanScale(value: number): number {
  const base = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((n) => value / base <= n * (1 + 1e-9)) ?? 10;
  return Number((step * base).toPrecision(6));
}

/**
 * skravering-maal-i-mm-01: a clean, readable scale for `pattern` in `area`, or null when `current` already reads well
 * (or there is nothing to suggest). Only bounding-box arithmetic: cheap enough for any area.
 */
export function suggestHatchScale(pattern: HatchPatternName, area: HatchArea, current: number): number | null {
  if (isMaterial(pattern)) return null;
  const c = densestSpacing(pattern);
  if (c === null || !positive(area.w) || !positive(area.h)) return null;
  if (positive(current) && hatchAreaReadable(pattern, area, current)) return null;
  const short = Math.min(area.w, area.h);
  const diag = Math.hypot(area.w, area.h);
  const wanted = Math.max(short / (TARGET_LINES_SHORT_SIDE * c), diag / (MAX_LINES_ACROSS * c));
  const s = ceilCleanScale(wanted);
  return positive(current) && Math.abs(s - current) <= 1e-9 * s ? null : s;
}

export function materialUnitScale(units: CadUnit): number {
  return 1 / MM_PER_UNIT[units];
}

/** Fit one row of batts to a rectangular layer at placement. Store ordinary scale and angle,
 * so later manual edits and exchange need no special interpretation. */
export function placedHatch(pattern: HatchPatternName, loops: readonly (readonly Point2D[])[],
  units: CadUnit, scale: number, angle: number) {
  if (!isMaterial(pattern)) return { scale, angle };
  const mm = materialUnitScale(units);
  const loop = loops[0];
  // A picked boundary repeats its start, while a preselected polyline usually does not.
  const fourCorners = loop?.length === 4 ||
    (loop?.length === 5 && loop[0].x === loop[4].x && loop[0].y === loop[4].y);
  if ((pattern === 'D2_WOOL' || pattern === 'D2_END') && loops.length === 1 && fourCorners && angle === 0 && Math.abs(scale - mm) < mm * 1e-8) {
    const [a, b, c, d] = loop;
    const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - b.x, ey = c.y - b.y;
    const w = Math.hypot(dx, dy), h = Math.hypot(ex, ey);
    const thickness = Math.min(w, h);
    if (thickness > 0 && thickness <= 600 * mm && Math.max(w, h) >= 2 * thickness &&
        Math.abs(dx * ex + dy * ey) < 1e-7 * w * h && Math.hypot(a.x + c.x - b.x - d.x, a.y + c.y - b.y - d.y) < thickness * 1e-7) {
      // A stud narrower than one end-grain cell should show a complete ring across it.
      if (pattern === 'D2_END') return { scale: Math.min(scale, thickness / 80), angle };
      scale = thickness / 100;
      angle = ((Math.atan2(w > h ? dy : ey, w > h ? dx : ex) * 180 / Math.PI) + 180) % 180;
    }
  }
  return { scale, angle };
}

export function materialLimited({ pattern, loops, scale }: {
  pattern: HatchPatternName; loops: readonly (readonly Point2D[])[]; scale: number;
}): boolean {
  if (!isMaterial(pattern)) return false;
  const { w, h } = materialBounds(loops);
  return materialRenderScale(pattern, w, h, scale) > scale * (1 + 1e-8);
}
