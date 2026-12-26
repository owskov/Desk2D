import type { HatchPatternName } from '@geom/index';
import type { CadUnit } from './types';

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
  | { kind: 'spacing' | 'repeat' | 'square' | 'dots'; size: number }
  | { kind: 'brick'; size: number; height: number };

const SIZES: Partial<Record<HatchPatternName, HatchPatternSize>> = {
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
  return s && positive(size) ? size / s.size : null;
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
