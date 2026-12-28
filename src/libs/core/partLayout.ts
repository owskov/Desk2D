import { bboxIntersects, isBBoxValid, segmentIntersectsRect, type BBox, type Point2D } from '@geom/index';
import type { CadDocument, DimensionEntity } from './types';
import { computeDimensionGeometry, computeDimensionTextPos, computeDimensionTicks, entityBBox, entityMatchesBox, resolveDimStyle, wrapDimLabel } from './entityOps';
import { dimensionStrokeSegments } from './dimensionBreaks';
import { isEntityVisible } from './colors';
import { isCenterLine, mergeSpans } from './partCenters';
import { TEXT_DISPLAY_FONT_SCALE, TEXT_LINE_PITCH } from './textMetrics';

export type PartStrategy = 'auto' | 'chain' | 'baseline';
export interface PartQuality {
  strategy: PartStrategy;
  adjusted: number;
  missingPositions: string[];
  unresolved: string[];
  reviewRequired: boolean;
  symmetryAxes?: string[];
  markedHoles?: number;
}

type Segment = [Point2D, Point2D];
const crosses = ([a, b]: Segment, box: BBox) => segmentIntersectsRect(a, b, box.minX, box.minY, box.maxX, box.maxY);

// Canvas and PDF use a centred alphabetic baseline. Use the actual canvas font when
// available, with conservative fallbacks for headless DXF and PDF generation.
function measureLabels() {
  const ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  // 100 px of capital height: the font size that makes capitals the text height.
  if (ctx) ctx.font = `600 ${100 * TEXT_DISPLAY_FONT_SCALE}px "Inter", "Segoe UI", Arial, sans-serif`;
  const cache = new Map<string, number>();
  return (label: string) => {
    let width = cache.get(label);
    if (width === undefined) {
      width = ctx ? Math.max(label.length * 0.62, ctx.measureText(label).width / 100) : fallbackLabelWidth(label);
      cache.set(label, width);
    }
    return width;
  };
}

/** Width of a dimension label in text heights without a canvas: semibold digits 0.8, points and commas 0.4, others 0.85. */
function fallbackLabelWidth(label: string): number {
  let w = 0;
  for (const ch of label) w += ch >= '0' && ch <= '9' ? 0.8 : ch === '.' || ch === ',' ? 0.4 : 0.85;
  return w;
}

export function dimensionLabelBox(doc: CadDocument, d: DimensionEntity, width = measureLabels()): BBox {
  const g = computeDimensionGeometry(d, doc);
  const style = resolveDimStyle(d, doc);
  const scale = d.dimScale ?? style.scale;
  const h = style.textHeight * scale;
  const lines = wrapDimLabel(g.label, (style.multilineWrapWidth || 0) * scale, h);
  const w = lines.reduce((max, line) => Math.max(max, width(line)), 1) * h;
  const p = computeDimensionTextPos(g, h);
  const c = Math.cos(g.textAngle), s = Math.sin(g.textAngle);
  // Capitals stand from the baseline to one text height above it; the box is centred on them.
  const x = p.x - s * 0.5 * h, y = p.y + c * 0.5 * h;
  const halfWidth = w / 2 + h * 0.2, halfHeight = (0.8 + (lines.length - 1) * TEXT_LINE_PITCH * 0.5) * h;
  const dx = Math.abs(c) * halfWidth + Math.abs(s) * halfHeight;
  const dy = Math.abs(c) * halfHeight + Math.abs(s) * halfWidth;
  return { minX: x - dx, maxX: x + dx, minY: y - dy, maxY: y + dy };
}

function strokes(doc: CadDocument, d: DimensionEntity, spans?: Segment[]) {
  const g = computeDimensionGeometry(d, doc);
  if (spans && (d.dimType === 'linear' || d.dimType === 'aligned')) {
    spans.push([g.dimLineStart, g.dimLineEnd]);
  }
  const segments = dimensionStrokeSegments(d, g, doc);
  for (const tick of computeDimensionTicks(d, g, doc)) {
    if (tick.kind === 'archtick') {
      segments.push([tick.p1, tick.p2]);
      if (tick.ext) segments.push(tick.ext);
    } else {
      const points = tick.kind === 'arrow' ? tick.triangle : tick.loop;
      points.forEach((p, i) => segments.push([p, points[(i + 1) % points.length]]));
    }
  }
  return segments;
}

/** Place new annotations only. Short spans go inside, overall dimensions outside.
 * Candidates are bounded. Unresolved collisions remain explicit in the report. */
export function layoutPartDimensions(doc: CadDocument, part: BBox, created: DimensionEntity[],
  strategy: PartStrategy, missingPositions: string[], h: number,
  existing: { x: DimensionEntity[]; y: DimensionEntity[] }, spanTolerance: number,
  holes: readonly { center: Point2D }[]): PartQuality {
  const width = measureLabels();
  const labels: BBox[] = [];
  const lines: Segment[] = [];
  const spans: Segment[] = [];
  const obstacles: { box: BBox; hits: (box: BBox) => boolean }[] = [];
  const unresolved: string[] = [];
  const tol = Math.max(1, part.maxX - part.minX, part.maxY - part.minY) * 1e-8;
  const marks: BBox[] = [];
  let adjusted = 0;
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    if (e.type === 'dimension') {
      labels.push(dimensionLabelBox(doc, e, width));
      lines.push(...strokes(doc, e, spans));
    } else {
      const box = entityBBox(e, doc);
      if (!isBBoxValid(box)) continue;
      if (isCenterLine(e, doc) && doc.layers.find(l => l.name === e.layer)?.printable !== false) {
        marks.push(box);
      }
      if (['text', 'mtext', 'arctext', 'leader', 'table', 'tolerance'].includes(e.type)) labels.push(box);
      else obstacles.push({ box, hits: b => entityMatchesBox(e, b, true, doc) });
    }
  }

  // Use the visible tip of the centre mark as the extension origin, so the
  // normal extension gap clears it. Stop at the part edge for a through axis.
  function origins(p: Point2D, horizontal: boolean) {
    const v = horizontal ? p.y : p.x;
    let low = v, high = v;
    // A row can move to the opposite side during collision avoidance. Keep
    // both outermost hole centres so either side gets the shortest extension.
    const axis = horizontal ? 'x' : 'y';
    const normal = horizontal ? 'y' : 'x';
    for (const { center } of holes) {
      if (Math.abs(center[axis] - p[axis]) > spanTolerance * 10) continue;
      low = Math.min(low, center[normal]);
      high = Math.max(high, center[normal]);
    }
    const aligned: [number,number][] = [];
    for (const b of marks) {
      if (horizontal ? Math.abs(b.minX - p.x) > tol || Math.abs(b.maxX - p.x) > tol
        : Math.abs(b.minY - p.y) > tol || Math.abs(b.maxY - p.y) > tol) continue;
      aligned.push(horizontal ? [b.minY,b.maxY] : [b.minX,b.maxX]);
    }
    for (const [a,z] of mergeSpans(aligned,tol)) {
      if (a <= low + tol && z >= low - tol) low = Math.min(low, a);
      if (a <= high + tol && z >= high - tol) high = Math.max(high, z);
    }
    return { low: Math.max(low, horizontal ? part.minY : part.minX),
      high: Math.min(high, horizontal ? part.maxY : part.maxX) };
  }

  function conflict(box: BBox, segments: Segment[]) {
    return labels.some(other => bboxIntersects(box, other) || segments.some(s => crosses(s, other))) ||
      lines.some(s => crosses(s, box)) ||
      obstacles.some(o => bboxIntersects(o.box, box) && o.hits(box));
  }
  const pending = [...created].sort((a, b) => Number(a.dimType === 'diameter') - Number(b.dimType === 'diameter') ||
    computeDimensionGeometry(a, doc).value - computeDimensionGeometry(b, doc).value);
  const depths = { left: 0, right: 0, top: 0, bottom: 0 };
  // Keep imported and hand-placed overall dimensions outermost. If there is
  // no room between one and the part, try the opposite side of the part.
  const limits = { left: Infinity, right: Infinity, top: Infinity, bottom: Infinity };
  for (const axis of ['x','y'] as const) {
    const horizontal = axis === 'x';
    const start = horizontal ? part.minX : part.minY;
    const end = horizontal ? part.maxX : part.maxY;
    for (const d of existing[axis]) {
      if (Math.abs(Math.min(d.p1[axis], d.p2[axis]) - start) > spanTolerance ||
          Math.abs(Math.max(d.p1[axis], d.p2[axis]) - end) > spanTolerance) continue;
      const line = computeDimensionGeometry(d, doc).dimLineStart;
      const low = horizontal ? part.minY - line.y : part.minX - line.x;
      const high = horizontal ? line.y - part.maxY : line.x - part.maxX;
      const side = horizontal ? low > 0 ? 'bottom' : 'top' : low > 0 ? 'left' : 'right';
      if (Math.max(low, high) > 0) limits[side] = Math.min(limits[side], Math.max(low, high));
    }
  }
  for (const d of pending) {
    const candidates: { pos: Point2D; cost: number; side?: keyof typeof depths; depth?: number }[] = [];
    if (d.dimType === 'diameter') {
      d.diameterLeader = true;
      const r = Math.hypot(d.p2.x - d.p1.x, d.p2.y - d.p1.y);
      for (const [i, angle] of [45, 135, 315, 225, 65, 115, 295, 245].entries()) {
        const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
        const edge = Math.min(((c > 0 ? part.maxX : part.minX) - d.p1.x) / c,
          ((s > 0 ? part.maxY : part.minY) - d.p1.y) / s);
        for (let step = 0; step < 8; step++) {
          const reach = Math.max(r + 2 * h, edge) + (2.5 + step * 2) * h;
          candidates.push({ pos: { x: d.p1.x + reach * c, y: d.p1.y + reach * s }, cost: reach + i * h * 0.2 });
        }
      }
    } else {
      const horizontal = d.linearDir === 'horizontal';
      const overall = horizontal ? Math.abs(d.p2.x - d.p1.x) >= part.maxX - part.minX :
        Math.abs(d.p2.y - d.p1.y) >= part.maxY - part.minY;
      for (const flip of [false, true]) {
        const side = horizontal ? flip ? 'top' : 'bottom' : flip ? 'right' : 'left';
        const edge = horizontal ? flip ? part.maxY : part.minY : flip ? part.maxX : part.minX;
        const depth = Math.max(4 * h, overall || strategy === 'baseline' ||
          (strategy === 'auto' && (horizontal ? d.p1.x === part.minX : d.p1.y === part.minY))
          ? depths[side] + h * 3 : 0);
        for (let row = 0; row < 16; row++) {
          const distance = depth + row * 3 * h;
          const offset = edge + (flip ? distance : -distance);
          const pos = horizontal ? { x: d.textPos.x, y: offset } : { x: offset, y: d.textPos.y };
          candidates.push({ pos, side, depth: distance, cost: distance + (flip ? 8 * h : 0) });
        }
      }
    }
    candidates.sort((a, b) => a.cost - b.cost);
    const initial = d.textPos;
    const originalA = d.p1, originalB = d.p2;
    const horizontal = d.linearDir === 'horizontal';
    const axis = horizontal ? 'x' : 'y';
    const normal = horizontal ? 'y' : 'x';
    // Reserve only the measured interval between arrow tips. A chain may
    // share an endpoint, and extension lines may cross other rows.
    function overlapsSpan(pos: Point2D) {
      return spans.some(([p, q]) => Math.abs(p[normal] - pos[normal]) <= tol &&
        Math.abs(q[normal] - pos[normal]) <= tol &&
        Math.min(Math.max(p[axis], q[axis]), originalB[axis]) -
          Math.max(Math.min(p[axis], q[axis]), originalA[axis]) > tol);
    }
    const a = d.dimType === 'linear' && origins(originalA, horizontal);
    const b = d.dimType === 'linear' && origins(originalB, horizontal);
    function place(candidate: typeof candidates[number]) {
      d.textPos = candidate.pos;
      if (!candidate.side || !a || !b) return;
      const side = candidate.side === 'top' || candidate.side === 'right' ? 'high' : 'low';
      const edge = side === 'high' ? (horizontal ? part.maxY : part.maxX) : (horizontal ? part.minY : part.minX);
      d.p1 = { ...originalA, [normal]: originalA[axis] === (horizontal ? part.minX : part.minY) ? edge : a[side] };
      d.p2 = { ...originalB, [normal]: originalB[axis] === (horizontal ? part.maxX : part.maxY) ? edge : b[side] };
    }
    function clear(candidate: typeof candidates[number]) {
      if (candidate.side && overlapsSpan(candidate.pos)) return false;
      place(candidate);
      const box = dimensionLabelBox(doc, d, width);
      return !bboxIntersects(part, box) && !conflict(box, strokes(doc, d));
    }
    const found = candidates.find(c => (!c.side || c.depth! + 2 * h <= limits[c.side]) && clear(c));
    let chosen = found ?? candidates[0];
    // Both sides can be boxed in by overall dimensions. Keep the review
    // warning, but prefer a clear outer row to drawing over another span.
    if (!found && chosen.side && overlapsSpan(chosen.pos)) {
      chosen = candidates.find(clear) ?? chosen;
    }
    place(chosen);
    if (chosen.side) depths[chosen.side] = Math.max(depths[chosen.side], chosen.depth!);
    if (!found) unresolved.push(d.id);
    if (initial.x !== d.textPos.x || initial.y !== d.textPos.y) adjusted++;
    labels.push(dimensionLabelBox(doc, d, width));
    lines.push(...strokes(doc, d, spans));
  }
  return { strategy, adjusted, missingPositions, unresolved, reviewRequired: !!(missingPositions.length || unresolved.length) };
}
