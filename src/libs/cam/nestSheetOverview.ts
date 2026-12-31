// Part labels, dimensions and placement feedback shared by the nesting tools.

import { bboxFromPoints, distPointToSegment, pointInPolygon, polygonArea, pt, type Point2D } from '@geom/index';
import type { CadUnit } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { computePartLabelPoint } from './nestingEngine';
import { nestLayerName } from './nestLeftOut';
import { decimalMarkForLang, formatOverviewNumber } from './nestDecimal';

export { csvDelimiterForLang, decimalMarkForLang, formatOverviewNumber } from './nestDecimal';

/**
 * A part whose outline already holds the kerf (Box Maker): its finished size and its cut size, with the same numbers
 * as the cut list (2 decimals in mm, 4 in inches, trailing zeros dropped), e.g. "finished 252 × 172 · cut size
 * 252,15 × 172,15 mm". `width` / `height` are the outline (cut size) in drawing units, `kerf` in drawing units.
 */
export function formatFinishedAndCutSize(width: number, height: number, kerf: number, units: string, lang: AppLanguage): string {
  const d = units === 'in' || units === 'ft' ? 4 : units === 'm' ? 5 : units === 'cm' ? 3 : 2;
  const n = (v: number) => {
    const s = String(Number(v.toFixed(d)));
    return decimalMarkForLang(lang) === ',' ? s.replace('.', ',') : s;
  };
  return trFmt('finished {w} × {h} · cut size {cw} × {ch} {unit}', {
    w: n(width - kerf), h: n(height - kerf), cw: n(width), ch: n(height), unit: units,
  }, lang, 'nestOverview');
}

/** Sheet numbers as short ranges: `[1, 2, 3, 4]` -> `1–4`, `[6, 7, 9]` -> `6–7, 9`. */
export function formatSheetNumberList(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  return parts.join(', ');
}

/**
 * Extract an explicit thickness token from a material/layer name (e.g. `STAAL_3MM` -> `3 mm`,
 * `ALU_2.5MM` -> `2.5 mm`, `PLY_0.75IN` -> `0.75 in`, `1/4in` -> `1/4 in`). Returns `''` when none exists.
 */
export function extractThicknessFromMaterialName(
  rawName: string,
  lang: AppLanguage = 'en',
): string {
  const clean = nestLayerName(rawName).trim();
  if (!clean) return '';
  const fracMatch = /(?:^|[\s_\-.(\[])(\d+\/\d+)\s*(in|inch|")(?=$|[\s_\-.)\]])/i.exec(clean);
  if (fracMatch) {
    return `${fracMatch[1]} in`;
  }
  const unitMatch = /(?:^|[\s_\-.(\[])(\d+(?:[.,]\d+)?)\s*(mm|cm|in|inch|ga|gauge)(?=$|[\s_\-.)\]])/i.exec(clean);
  if (unitMatch) {
    const num = Number(unitMatch[1].replace(',', '.'));
    const unitRaw = unitMatch[2].toLowerCase();
    const unit = unitRaw === 'inch' ? 'in' : unitRaw === 'gauge' ? 'ga' : unitRaw;
    if (Number.isFinite(num) && num > 0) {
      const dec = Number.isInteger(num) ? 0 : Math.min(2, (unitMatch[1].split(/[.,]/)[1] ?? '').length);
      return `${formatOverviewNumber(num, dec, lang)} ${unit}`;
    }
  }
  const thkMatch = /(?:^|[\s_\-.(\[])(?:thk[\s_=-]*|t[=_-])(\d+(?:[.,]\d+)?)(?=$|[\s_\-.)\]])/i.exec(clean);
  if (thkMatch) {
    const num = Number(thkMatch[1].replace(',', '.'));
    if (Number.isFinite(num) && num > 0) {
      const dec = Number.isInteger(num) ? 0 : Math.min(2, (thkMatch[1].split(/[.,]/)[1] ?? '').length);
      return `${formatOverviewNumber(num, dec, lang)} mm`;
    }
  }
  return '';
}

export function formatCutListThickness(thicknessDoc: number, units: CadUnit, lang: AppLanguage): string {
  if (!Number.isFinite(thicknessDoc) || thicknessDoc <= 0) return '';
  const dec = Number.isInteger(thicknessDoc) ? 0 : units === 'in' || units === 'ft' ? 2 : 1;
  return `${formatOverviewNumber(thicknessDoc, dec, lang)} ${units}`;
}

// ============================================================================
// Exact Contour-Bounded Part Label Fitter (Requirement 5)
// ============================================================================

export interface PartLabelFitOptions {
  /** Candidate texts in descending preference order (e.g. ['ST-01 · 90°', 'ST-01', '#1']). */
  candidates: readonly string[];
  /** Upper bound font size in contour coordinate units. */
  maxFontSize: number;
  /** Minimum legible font size; if even the shortest candidate needs smaller, omit (return null). */
  minFontSize: number;
  /** Optional advance width estimator in em units (defaults to 0.65 em per character). */
  measureEm?: (text: string) => number;
}

export interface FittedPartLabel {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  boxWidth: number;
  boxHeight: number;
  candidateIndex: number;
}

/** Exact Liang-Barsky test: true if segment (a -> b) intersects or touches the AABB [minX..maxX, minY..maxY]. */
function segmentIntersectsBox(
  a: Point2D,
  b: Point2D,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const checks: readonly [number, number][] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) <= 1e-12) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function pointStrictlyInsideContour(
  p: Point2D,
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
): boolean {
  if (!pointInPolygon(p, outer)) return false;
  for (const h of holes) {
    if (h.length >= 3 && pointInPolygon(p, h)) return false;
  }
  return true;
}

/** True iff the axis-aligned box centered at (cx, cy) with size (w, h) lies 100% inside `outer` and outside every hole. */
function boxFitsInsideContour(
  cx: number,
  cy: number,
  w: number,
  h: number,
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
): boolean {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const minX = cx - hw;
  const maxX = cx + hw;
  const minY = cy - hh;
  const maxY = cy + hh;

  const probes: readonly Point2D[] = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
    { x: cx, y: minY },
    { x: cx, y: maxY },
    { x: minX, y: cy },
    { x: maxX, y: cy },
  ];
  for (const probe of probes) {
    if (!pointStrictlyInsideContour(probe, outer, holes)) return false;
  }

  const rings: readonly (readonly Point2D[])[] = holes.length > 0 ? [outer, ...holes] : [outer];
  for (const ring of rings) {
    const n = ring.length;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      if (
        Math.max(a.x, b.x) < minX ||
        Math.min(a.x, b.x) > maxX ||
        Math.max(a.y, b.y) < minY ||
        Math.min(a.y, b.y) > maxY
      ) {
        continue;
      }
      if (segmentIntersectsBox(a, b, minX, minY, maxX, maxY)) return false;
    }
  }
  return true;
}

/** Ray-cast horizontal and vertical interior clearance from an interior point against outer + all hole rings. */
function interiorAxialSpans(
  p: Point2D,
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
): { left: number; right: number; down: number; up: number } {
  let left = Infinity;
  let right = Infinity;
  let down = Infinity;
  let up = Infinity;
  const rings: readonly (readonly Point2D[])[] = holes.length > 0 ? [outer, ...holes] : [outer];
  for (const ring of rings) {
    const n = ring.length;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      // Horizontal ray y = p.y
      if ((a.y <= p.y && b.y > p.y) || (b.y <= p.y && a.y > p.y)) {
        const t = (p.y - a.y) / (b.y - a.y);
        const ix = a.x + t * (b.x - a.x);
        if (ix >= p.x) right = Math.min(right, ix - p.x);
        if (ix <= p.x) left = Math.min(left, p.x - ix);
      } else if (Math.abs(a.y - p.y) < 1e-9 && Math.abs(b.y - p.y) < 1e-9) {
        const minSegX = Math.min(a.x, b.x);
        const maxSegX = Math.max(a.x, b.x);
        if (maxSegX >= p.x && minSegX <= p.x) {
          left = 0;
          right = 0;
        } else if (minSegX > p.x) {
          right = Math.min(right, minSegX - p.x);
        } else if (maxSegX < p.x) {
          left = Math.min(left, p.x - maxSegX);
        }
      }
      // Vertical ray x = p.x
      if ((a.x <= p.x && b.x > p.x) || (b.x <= p.x && a.x > p.x)) {
        const t = (p.x - a.x) / (b.x - a.x);
        const iy = a.y + t * (b.y - a.y);
        if (iy >= p.y) up = Math.min(up, iy - p.y);
        if (iy <= p.y) down = Math.min(down, p.y - iy);
      } else if (Math.abs(a.x - p.x) < 1e-9 && Math.abs(b.x - p.x) < 1e-9) {
        const minSegY = Math.min(a.y, b.y);
        const maxSegY = Math.max(a.y, b.y);
        if (maxSegY >= p.y && minSegY <= p.y) {
          down = 0;
          up = 0;
        } else if (minSegY > p.y) {
          up = Math.min(up, minSegY - p.y);
        } else if (maxSegY < p.y) {
          down = Math.min(down, p.y - maxSegY);
        }
      }
    }
  }
  return {
    left: Number.isFinite(left) ? left : 0,
    right: Number.isFinite(right) ? right : 0,
    down: Number.isFinite(down) ? down : 0,
    up: Number.isFinite(up) ? up : 0,
  };
}

/**
 * Fit the best candidate part label strictly inside `outer` and outside every hole in `holes`.
 * Guarantees the entire label bounding box stays inside the part (never overflows into a neighbor or hole).
 * Falls back down the candidate list (e.g. full name -> short name -> `#N`) or returns `null` (omit).
 */
export function fitPartLabelInContour(
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
  options: PartLabelFitOptions,
): FittedPartLabel | null {
  if (outer.length < 3 || options.candidates.length === 0) return null;
  if (!(options.maxFontSize > 0) || !(options.minFontSize > 0) || options.maxFontSize < options.minFontSize) {
    return null;
  }

  let anchor = computePartLabelPoint(outer, holes);
  if (!pointStrictlyInsideContour(anchor, outer, holes)) {
    return null;
  }

  let spans = interiorAxialSpans(anchor, outer, holes);
  // Recenter horizontally within the interior chord if that strictly improves centered text room
  const midX = anchor.x + (spans.right - spans.left) * 0.5;
  const midY = anchor.y + (spans.up - spans.down) * 0.5;
  const recentered: Point2D = { x: midX, y: midY };
  if (
    (Math.abs(midX - anchor.x) > 1e-6 || Math.abs(midY - anchor.y) > 1e-6) &&
    pointStrictlyInsideContour(recentered, outer, holes)
  ) {
    const newSpans = interiorAxialSpans(recentered, outer, holes);
    const oldAvailW = 2 * Math.min(spans.left, spans.right);
    const newAvailW = 2 * Math.min(newSpans.left, newSpans.right);
    const oldAvailH = 2 * Math.min(spans.down, spans.up);
    const newAvailH = 2 * Math.min(newSpans.down, newSpans.up);
    if (newAvailW >= oldAvailW && newAvailH >= oldAvailH * 0.9) {
      anchor = recentered;
      spans = newSpans;
    }
  }

  const availW = 2 * Math.min(spans.left, spans.right);
  const availH = 2 * Math.min(spans.down, spans.up);
  // Quick reject when even the vertical interior height cannot hold minFontSize
  if (availH < options.minFontSize * 1.15 || availW <= 1e-6) return null;

  // Verify minimum clearance to boundary so thin curved walls don't falsely pass
  const minClear = Math.min(
    ...([outer, ...holes]
      .filter((r) => r.length >= 3)
      .map((ring) => {
        let best = Infinity;
        for (let i = 0; i < ring.length; i++) {
          const d = distPointToSegment(anchor, ring[i], ring[(i + 1) % ring.length]);
          if (d < best) best = d;
        }
        return best;
      })),
  );
  if (minClear * 2 < options.minFontSize * 1.05) return null;

  const measureEm = options.measureEm ?? ((s: string) => s.length * 0.65);
  const WIDTH_SAFETY = 1.08;
  const HEIGHT_FACTOR = 1.16;

  for (let idx = 0; idx < options.candidates.length; idx++) {
    const raw = options.candidates[idx].trim();
    if (!raw) continue;
    const em = Math.max(0.5, measureEm(raw));
    let fontSize = Math.min(
      options.maxFontSize,
      (availW * 0.88) / (em * WIDTH_SAFETY),
      (availH * 0.84) / HEIGHT_FACTOR,
    );
    if (fontSize < options.minFontSize) continue;

    for (let step = 0; step < 6; step++) {
      if (fontSize < options.minFontSize) break;
      const bw = fontSize * em * WIDTH_SAFETY;
      const bh = fontSize * HEIGHT_FACTOR;
      if (boxFitsInsideContour(anchor.x, anchor.y, bw, bh, outer, holes)) {
        return {
          text: raw,
          x: anchor.x,
          y: anchor.y,
          fontSize,
          boxWidth: bw,
          boxHeight: bh,
          candidateIndex: idx,
        };
      }
      fontSize *= 0.82;
    }
  }

  return null;
}

/** Localize standard engine unplaced reasons for the placement warning. */
export function localizeUnplacedReason(raw: string, lang: AppLanguage): string {
  if (!raw) return trUi('Did not fit on sheet', lang, 'nestOverview');
  const fmtSize = (s: string) => (decimalMarkForLang(lang) === ',' ? s.replace(/(\d)\.(\d)/g, '$1,$2') : s);
  const exceeds = /^Exceeds usable sheet area \((.+)\)$/.exec(raw);
  if (exceeds) {
    return trFmt('Exceeds usable sheet area ({size})', { size: fmtSize(exceeds[1]) }, lang, 'nestOverview');
  }
  const grain = /^Fixed grain: does not fit with the grain along the sheet's grain, and it is not turned \((.+)\)$/.exec(raw);
  if (grain) {
    return trFmt("Fixed grain: does not fit with the grain along the sheet's grain, and it is not turned ({size})", { size: fmtSize(grain[1]) }, lang, 'nestOverview');
  }
  const remLarge = /^Larger than the remnant inside its margin \((.+)\)$/.exec(raw);
  if (remLarge) {
    // The engine writes "(510.0×350.0 mm at most)"; "at most" is shown in the UI language (User Test core-pladerest-01 R1).
    const atMost = /^(.+) at most$/.exec(remLarge[1]);
    if (atMost) return trFmt('Larger than the remnant inside its margin (at most {size})', { size: fmtSize(atMost[1]) }, lang, 'nestOverview');
    return trFmt('Larger than the remnant inside its margin ({size})', { size: fmtSize(remLarge[1]) }, lang, 'nestOverview');
  }
  if (raw.startsWith('Does not fit in the space left on the remnant')) {
    return trUi('Does not fit in the space left on the remnant', lang, 'nestOverview');
  }
  if (raw === 'Could not find a valid placement on the sheet') {
    return trUi('Could not find a valid placement on the sheet', lang, 'nestOverview');
  }
  return raw;
}
