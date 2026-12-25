import { arcSweepCCW, clipArcToPolygons, normalizeAngle, type Point2D } from '@geom/index';
import {
  dimensionStrokeBreaks, resolveDimStyle, wrapDimLabel, estimateTextWidth, TEXT_ASCENT, TEXT_DESCENT, TEXT_LINE_PITCH,
  type CadDocument, type ComputedDimension, type DimensionEntity,
} from '@core/index';

/** Exploded DIMARC keeps native circular pieces. Never approximate a break with a
 * chord or move the original dimension endpoints (the ticks still use those). */
export function arcLengthPrimitives(e: DimensionEntity, g: ComputedDimension, doc: CadDocument, format?: 'AC1004') {
  const ds = resolveDimStyle(e, doc);
  const scale = e.dimScale ?? ds.scale ?? 1;
  const height = ds.textHeight * scale;
  const rows = wrapDimLabel(g.label, (ds.multilineWrapWidth ?? 0) * scale, height);
  const labels = rows.map((text, i) => ({
    // Measure the legacy writer's actual ASCII prefix, not a single glyph.
    text: format === 'AC1004' ? text.replace(/⌒/g, 'ARC ') : text,
    position: { x: g.textPoint.x, y: g.textPoint.y + (rows.length - 1 - i) * height * TEXT_LINE_PITCH },
  }));
  const arcs: NonNullable<ComputedDimension['arc']>[] = [];
  const lines: [Point2D, Point2D][] = [];
  for (const { stroke, centers, halfGap, length } of dimensionStrokeBreaks(e, g, doc)) {
    if (!(length > 1e-9) || !Number.isFinite(length)) continue;
    const cuts: [number, number][] = centers.map(t => [t - halfGap, t + halfGap]);
    const sweep = stroke.kind === 'arc' ? arcSweepCCW(stroke.startAngle, stroke.endAngle) : 0;
    if (stroke.kind === 'arc') {
      // DIMARC text is horizontal. Use the same nominal TEXT advance as the
      // drawing bounds, with room for bearings and descenders in receiving CAD.
      labels.forEach(({ position: p, text }, i) => {
        if (!text.trim()) return;
        const w = estimateTextWidth(text, height) / 2 + height * 0.15;
        // A row under another reaches up to that row's box, so no sliver of the arc shows between the rows.
        const bottom = p.y - height * (TEXT_DESCENT + 0.1);
        const top = p.y + height * (i > 0 ? TEXT_LINE_PITCH - TEXT_DESCENT - 0.1 : TEXT_ASCENT + 0.1);
        const box = [{ x: p.x - w, y: bottom }, { x: p.x + w, y: bottom },
          { x: p.x + w, y: top }, { x: p.x - w, y: top }];
        for (const part of clipArcToPolygons(stroke, [box])) {
          const start = normalizeAngle(part.startAngle - stroke.startAngle) / sweep;
          cuts.push([start, start + arcSweepCCW(part.startAngle, part.endAngle) / sweep]);
        }
      });
    }
    const emit = (a: number, b: number) => {
      if (b - a < 1e-9) return;
      if (stroke.kind === 'arc') {
        const startAngle = a === 0 ? stroke.startAngle : normalizeAngle(stroke.startAngle + a * sweep);
        const endAngle = b === 1 ? stroke.endAngle : normalizeAngle(stroke.startAngle + b * sweep);
        // Never let a sliver rounded to coincident endpoints become a full turn.
        if (startAngle === endAngle && (a !== 0 || b !== 1)) return;
        arcs.push({ center: stroke.center, radius: stroke.radius, startAngle, endAngle });
      } else {
        const { p1, p2 } = stroke;
        const at = (t: number) => ({ x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t });
        lines.push([a === 0 ? p1 : at(a), b === 1 ? p2 : at(b)]);
      }
    };
    let cursor = 0;
    for (const [a, b] of cuts.sort((x, y) => x[0] - y[0])) {
      emit(cursor, Math.min(1, a));
      cursor = Math.max(cursor, b);
    }
    emit(cursor, 1);
  }
  return { arcs, lines, labels, height };
}
