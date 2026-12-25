import type { DimensionEntity, DimensionKind } from './types';

/**
 * What a dimension shows when the object it measured is gone: a question mark in place of the value, so it never
 * looks like a valid measurement of what is drawn now. The symbols are the same in every language.
 */
export const LOST_DIMENSION_VALUE: Readonly<Record<DimensionKind, string>> = {
  linear: '?',
  aligned: '?',
  angular: '?°',
  radius: 'R?',
  diameter: 'Ø?',
  ordinate: '?',
  arcLength: '⌒?',
  jogged: 'R?',
};

/**
 * The dimension with `?` instead of its measured value. A text of the user's own with `<>` keeps the text and only
 * the value is replaced. A text of the user's own without `<>` shows no measured value, so it is kept as it is.
 */
export function withLostDimensionValue<T extends DimensionEntity>(dim: T, lost = LOST_DIMENSION_VALUE[dim.dimType]): T {
  const own = dim.textOverride?.trim();
  if (!lost || (own && own !== '<>' && !own.includes('<>'))) return dim;
  return { ...dim, textOverride: own && own !== '<>' ? own.replace(/<>/g, lost) : lost };
}
