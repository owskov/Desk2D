/**
 * Size of a raster image underlay in drawing units (billede-underlag-01).
 *
 * The height follows the image's own pixel ratio exactly. Rounding it (1400×950 px at width 160 gave 109 instead of
 * 108.5714) stretched the picture by 0.4 %, about 20 mm on a 5 m wall after calibrating on the length.
 */

/** Height for `width` that keeps the pixel ratio `pixelWidth`×`pixelHeight`. */
export function imageHeightForWidth(width: number, pixelWidth: number, pixelHeight: number): number {
  if (!(pixelWidth > 0) || !(pixelHeight > 0)) return width;
  return (width * pixelHeight) / pixelWidth;
}

/** True when the image is drawn with a different height/width ratio than its pixels (more than 1 part in a million). */
export function isImageStretched(
  image: { width: number; height: number },
  pixelWidth: number,
  pixelHeight: number,
): boolean {
  if (!(pixelWidth > 0) || !(pixelHeight > 0) || !(image.width > 0) || !(image.height > 0)) return false;
  const original = imageHeightForWidth(image.width, pixelWidth, pixelHeight);
  return Math.abs(image.height - original) > 1e-6 * Math.max(1, original);
}

/** A size as the Properties panel shows it (4 decimals, no trailing zeros), so the history shows the same number. */
export function formatImageLength(value: number): string {
  return String(Number(value.toFixed(4)));
}
