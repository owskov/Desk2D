/**
 * The longest chord of an arc of radius `r` (drawing units) whose bulge stays under PDF_ARC_SAGITTA_PT on the
 * sheet, so large arcs print smooth instead of as visible straight pieces (maal-hjaelpebue-02 F5).
 */
const PDF_ARC_SAGITTA_PT = 0.03;
export function pdfArcChord(r: number, ptPerUnit: number): number | undefined {
  const s = PDF_ARC_SAGITTA_PT / ptPerUnit;
  if (!(s > 0) || !Number.isFinite(s) || !(r > s)) return undefined;
  return 2 * Math.sqrt(2 * r * s - s * s);
}

/** A whole circle's steps that print smooth at this sheet scale: at least `min`, at most 512. */
export function pdfCircleSteps(radius: number, ptPerUnit: number, min = 64): number {
  const chord = pdfArcChord(radius, ptPerUnit);
  // Include all four extrema so the plotted width and height stay equal to the diameter.
  const steps = chord ? Math.max(min, (2 * Math.PI * radius) / chord) : min;
  return Math.min(512, 4 * Math.ceil(steps / 4));
}
