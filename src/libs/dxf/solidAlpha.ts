// DXF group 440 has one byte for both paint and object opacity. Reserve
// the endpoints for truly transparent / opaque fills, even at low alpha.
export function solidAlpha(opacity: number, transparency: number): number {
  if (opacity <= 0 || transparency >= 1) return 0;
  if (opacity >= 1 && transparency <= 0) return 255;
  return Math.max(1, Math.min(254, Math.round(255 * opacity * (1 - transparency))));
}
