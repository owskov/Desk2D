// A scale is stored as model length / paper length, even for an enlargement.
export function plotRatio(scale: number): string {
  return scale < 1 && scale > 0
    ? `${Number((1 / scale).toFixed(2))}:1`
    : `1:${Number(scale.toFixed(2))}`;
}
