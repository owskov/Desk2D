// Single-source-of-truth sheet overview, identical-sheet grouping, Excel-safe CSV export,
// and exact contour-bounded part label fitting for 2D Nesting Studio (nesting-pladeoversigt-01).

import { bboxFromPoints, distPointToSegment, pointInPolygon, polygonArea, pt, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity, CadUnit } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { computePartLabelPoint, type NestResult, type NestedPartPlacement } from './nestingEngine';
import { looksLikeMaterialOrThicknessLayer } from './nestMaterials';
import { nestLayerName } from './nestLeftOut';
import { panelSize } from '@core/panelSize';
import { nestSheetNumbers } from './nestSheetCut';

const DECIMAL_COMMA_LANGS = new Set<AppLanguage>([
  'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr',
]);

/** Decimal mark for the active UI language (',' for EU/Nordic/TR/PL locales, '.' for EN/ZH). */
export function decimalMarkForLang(lang: AppLanguage): ',' | '.' {
  return DECIMAL_COMMA_LANGS.has(lang) ? ',' : '.';
}

/** Excel-native CSV field delimiter matching the UI language (';' for decimal-comma locales, ',' for EN/ZH). */
export function csvDelimiterForLang(lang: AppLanguage): ';' | ',' {
  return DECIMAL_COMMA_LANGS.has(lang) ? ';' : ',';
}

/** Format a finite number with fixed decimals and the language's decimal mark. */
export function formatOverviewNumber(value: number, decimals: number, lang: AppLanguage): string {
  const safe = Number.isFinite(value) ? value : 0;
  const fixed = safe.toFixed(decimals);
  return decimalMarkForLang(lang) === ',' ? fixed.replace('.', ',') : fixed;
}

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

/** Format an area value (m² or ft²) with adaptive precision so small test sheets never display 0.00. */
export function formatOverviewArea(area: number, lang: AppLanguage): string {
  const safe = Number.isFinite(area) ? Math.max(0, area) : 0;
  const dec = safe > 0 && safe < 0.01 ? 4 : safe > 0 && safe < 0.1 ? 3 : 2;
  return formatOverviewNumber(safe, dec, lang);
}

/** Dimensional precision matching NestingDialog and NestOverviewPdf. */
export function overviewDimPrecision(units: CadUnit): number {
  return units === 'm' || units === 'ft' ? 3 : units === 'in' ? 2 : 1;
}

/** Convert area in square drawing units to m² (metric) or ft² (imperial). */
export function toDisplayArea(areaDocSq: number, units: CadUnit): { value: number; unit: 'm²' | 'ft²' } {
  if (units === 'in') return { value: areaDocSq / 144, unit: 'ft²' };
  if (units === 'ft') return { value: areaDocSq, unit: 'ft²' };
  if (units === 'cm') return { value: areaDocSq / 10_000, unit: 'm²' };
  if (units === 'm') return { value: areaDocSq, unit: 'm²' };
  return { value: areaDocSq / 1_000_000, unit: 'm²' };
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

// ============================================================================
// Single-Source-of-Truth Sheet Overview Model
// ============================================================================

export interface NestOverviewPartEntry {
  partId: string;
  /** 1-based part number matching `#N` labels on the sheet and parts list. */
  partNumber: number;
  label: string;
  /** Copies of this part on ONE sheet of this group. */
  countPerSheet: number;
  /** Total copies across all identical sheets in this row (`countPerSheet * sheetCount`). */
  totalCount: number;
  width: number;
  height: number;
}

export interface NestSheetOverviewRow {
  /** Stable key for React rendering & selection. */
  key: string;
  /** Number of identical sheets collapsed into this row (1 for unique sheet, >1 e.g. 3 for "3 × Sheet 1"). */
  sheetCount: number;
  /** Global 0-based `NestSheetSummary.sheetIndex` values belonging to this row. */
  sheetIndices: number[];
  /** Representative global 0-based sheet index shown when clicking / pressing Enter on this row. */
  representativeSheetIndex: number;
  /** 1-based display sheet numbers (per-material when multi-material, else global). */
  displaySheetNumbers: number[];
  /** Formatted sheet label, e.g. `"Sheet 1"`, `"3 × Sheet 1"`, or `"Remnant"`. */
  sheetLabel: string;
  /** Material name (from `nestCopy.material`, `cutListMeta.material`, or material-like layer; `''` if unnamed). */
  material: string;
  /** Thickness label (from `cutListMeta.thickness` or material layer name; `''` if unknown). */
  thicknessLabel: string;
  /** Sheet dimensions in drawing units (from `sheetBox` / sheet summary). */
  width: number;
  height: number;
  /** Single sheet area in `areaUnit` (`m²` or `ft²`). */
  sheetArea: number;
  /** Total area across all identical sheets in this row (`sheetArea * sheetCount`). */
  totalGroupArea: number;
  /** Used part area per sheet in `areaUnit`. */
  usedAreaPerSheet: number;
  /** Scrap / offcut area per sheet in `areaUnit`. */
  scrapAreaPerSheet: number;
  /** Parts placed on ONE sheet of this row. */
  parts: NestOverviewPartEntry[];
  /** Placed part count on ONE sheet of this row. */
  placedCountPerSheet: number;
  /** Total placed part count across all identical sheets in this row. */
  totalPlacedCount: number;
  /** Sheet utilization percentage (0..100). */
  utilizationPct: number;
  /** Sheet scrap/offcut percentage (0..100). */
  wastePct: number;
  isRemnant: boolean;
}

export interface NestMaterialTotal {
  key: string;
  material: string;
  thicknessLabel: string;
  /** Total physical sheets required for this material. */
  sheetCount: number;
  /** Total stock sheet area in `areaUnit`. */
  totalArea: number;
  /** Total used part area in `areaUnit`. */
  usedArea: number;
  /** Total scrap area in `areaUnit`. */
  scrapArea: number;
  utilizationPct: number;
  wastePct: number;
  /** Total placed parts across all sheets of this material. */
  placedPartsCount: number;
  sheetIndices: number[];
}

export interface NestUnplacedPartEntry {
  partId: string;
  partNumber: number;
  label: string;
  material: string;
  width: number;
  height: number;
  requestedCount: number;
  placedCount: number;
  unplacedCount: number;
  reason: string;
}

export interface NestSheetOverview {
  rows: NestSheetOverviewRow[];
  materialTotals: NestMaterialTotal[];
  unplacedParts: NestUnplacedPartEntry[];
  totalSheets: number;
  totalArea: number;
  totalUsedArea: number;
  totalScrapArea: number;
  utilizationPct: number;
  wastePct: number;
  totalPlacedParts: number;
  totalUnplacedParts: number;
  units: CadUnit;
  dimPrec: number;
  areaUnit: 'm²' | 'ft²';
  isRemnant: boolean;
  hasMultipleMaterials: boolean;
  hasAnyMaterial: boolean;
  hasAnyThickness: boolean;
}

export interface BuildNestSheetOverviewOptions {
  units: CadUnit;
  lang?: AppLanguage;
  /** Optional filter restricting which 0-based `sheetIndex` values are included (for scoped PDF/CSV export). */
  sheetFilter?: number | 'all' | readonly number[];
  /** Optional custom/localized part display names keyed by `partId`. */
  displayLabelByPartId?: ReadonlyMap<string, string>;
  /** Optional short part names (user-edited or discovered) keyed by `partId`. */
  partNameByPartId?: ReadonlyMap<string, string>;
  /** Optional requested copy counts keyed by `partId` (for exact unplaced count when partially placed). */
  requestedQtyByPart?: ReadonlyMap<string, number>;
}

/** Localize standard engine unplaced reasons for display in UI/PDF/CSV. */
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

/**
 * Build the canonical Sheet Overview from `NestResult` and its tagged `addedEntities` (`nestCopy`,
 * `sheetBox`, `cutListMeta`), guaranteeing 100% parity with the drawing, Cut List, PDF, CSV, and CNC split.
 */
export function buildNestSheetOverview(
  result: NestResult,
  options: BuildNestSheetOverviewOptions,
): NestSheetOverview {
  const lang: AppLanguage = options.lang ?? 'en';
  const units = options.units;
  const dimPrec = overviewDimPrecision(units);
  const areaUnit: 'm²' | 'ft²' = units === 'in' || units === 'ft' ? 'ft²' : 'm²';
  const isRemnant = Boolean(result.remnant);

  const filterSet: Set<number> | null = Array.isArray(options.sheetFilter)
    ? new Set(options.sheetFilter)
    : typeof options.sheetFilter === 'number'
      ? new Set([options.sheetFilter])
      : null;

  const selectedSheets = filterSet
    ? result.sheets.filter((sh) => filterSet.has(sh.sheetIndex))
    : result.sheets;

  // Index extracted parts once (O(E))
  const partNumberById = new Map<string, number>();
  const extractedById = new Map(result.extractedParts.map((p, idx) => {
    partNumberById.set(p.id, idx + 1);
    return [p.id, p] as const;
  }));

  // Index saved entity metadata (`nestCopy`, `sheetBox`, `cutListMeta`) from `result.addedEntities` in one O(N) pass
  const sheetBoxBySheet = new Map<number, { x: number; y: number; w: number; h: number }>();
  const tagMaterialBySheet = new Map<number, string>();
  const cutMetaMaterialBySheet = new Map<number, string>();
  const cutMetaThicknessBySheet = new Map<number, number>();
  const cutMetaPartNameByPlace = new Map<number, string>();
  const tagPartNameByPlace = new Map<number, string>();
  const partLayerBySheet = new Map<number, Set<string>>();

  for (const ent of result.addedEntities) {
    const tag = ent.nestCopy;
    if (!tag || tag.role !== 'part' || tag.mark) continue;
    const sIdx = tag.sheet;
    if (typeof sIdx !== 'number') continue;
    if (tag.sheetBox && !sheetBoxBySheet.has(sIdx)) {
      sheetBoxBySheet.set(sIdx, tag.sheetBox);
    }
    if (tag.material && !tagMaterialBySheet.has(sIdx)) {
      tagMaterialBySheet.set(sIdx, tag.material);
    }
    if (ent.cutListMeta?.material && !cutMetaMaterialBySheet.has(sIdx)) {
      cutMetaMaterialBySheet.set(sIdx, ent.cutListMeta.material.trim());
    }
    if (
      typeof ent.cutListMeta?.thickness === 'number' &&
      Number.isFinite(ent.cutListMeta.thickness) &&
      ent.cutListMeta.thickness > 0 &&
      !cutMetaThicknessBySheet.has(sIdx)
    ) {
      cutMetaThicknessBySheet.set(sIdx, ent.cutListMeta.thickness);
    }
    if (typeof tag.place === 'number') {
      if (ent.cutListMeta?.partName?.trim() && !cutMetaPartNameByPlace.has(tag.place)) {
        cutMetaPartNameByPlace.set(tag.place, ent.cutListMeta.partName.trim());
      }
      if (tag.partName?.trim() && !tagPartNameByPlace.has(tag.place)) {
        tagPartNameByPlace.set(tag.place, tag.partName.trim());
      }
    }
    let layerSet = partLayerBySheet.get(sIdx);
    if (!layerSet) {
      layerSet = new Set();
      partLayerBySheet.set(sIdx, layerSet);
    }
    const cleanLayer = nestLayerName(ent.layer).trim();
    if (cleanLayer) layerSet.add(cleanLayer);
  }

  // Group placements by sheetIndex in a single O(P) pass
  const placementsBySheet = new Map<number, Array<{ placeIdx: number; pl: NestedPartPlacement }>>();
  const placedCountByPartId = new Map<string, number>();
  for (let i = 0; i < result.placements.length; i++) {
    const pl = result.placements[i];
    placedCountByPartId.set(pl.partId, (placedCountByPartId.get(pl.partId) ?? 0) + 1);
    let list = placementsBySheet.get(pl.sheetIndex);
    if (!list) {
      list = [];
      placementsBySheet.set(pl.sheetIndex, list);
    }
    list.push({ placeIdx: i, pl });
  }

  const resolvePartLabel = (partId: string, fallback: string, placeIdx?: number): string => {
    const customShort = options.partNameByPartId?.get(partId)?.trim();
    if (customShort) return customShort;
    const displayOverride = options.displayLabelByPartId?.get(partId)?.trim();
    if (displayOverride) return displayOverride;
    if (placeIdx !== undefined) {
      const cutName = cutMetaPartNameByPlace.get(placeIdx);
      if (cutName) return cutName;
    }
    const ext = extractedById.get(partId);
    const metaName = ext?.outerEntities[0]?.cutListMeta?.partName?.trim();
    if (metaName) return metaName;
    if (ext?.partName?.trim()) return ext.partName.trim();
    if (placeIdx !== undefined) {
      const tagName = tagPartNameByPlace.get(placeIdx);
      if (tagName) return tagName;
    }
    return fallback;
  };

  const resolveMaterialForPart = (partId: string): string => {
    const ext = extractedById.get(partId);
    if (!ext) return '';
    const metaMat = ext.outerEntities[0]?.cutListMeta?.material?.trim();
    if (metaMat) return metaMat;
    const cleanLayer = nestLayerName(ext.layer).trim();
    return looksLikeMaterialOrThicknessLayer(cleanLayer) ? cleanLayer : '';
  };

  const sheetWord = trUi('Sheet', lang, 'nest');
  const remnantWord = trUi('Remnant', lang);

  // Build identical-sheet groups in first-appearance order
  const rowBySig = new Map<string, NestSheetOverviewRow>();
  const rows: NestSheetOverviewRow[] = [];

  for (const sh of selectedSheets) {
    const box = sheetBoxBySheet.get(sh.sheetIndex);
    const shW = box && box.w > 0 ? box.w : sh.width;
    const shH = box && box.h > 0 ? box.h : sh.height;

    // Resolve material from nestCopy.material -> cutListMeta.material -> single material-like layer on sheet
    let material = sh.material ?? tagMaterialBySheet.get(sh.sheetIndex) ?? cutMetaMaterialBySheet.get(sh.sheetIndex) ?? '';
    if (!material) {
      const layers = partLayerBySheet.get(sh.sheetIndex);
      if (layers && layers.size === 1) {
        const only = [...layers][0];
        if (looksLikeMaterialOrThicknessLayer(only)) material = only;
      }
    }

    // Resolve thickness from cutListMeta.thickness -> explicit token in material/layer name
    const cutThk = cutMetaThicknessBySheet.get(sh.sheetIndex);
    const thicknessLabel =
      cutThk !== undefined
        ? formatCutListThickness(cutThk, units, lang)
        : extractThicknessFromMaterialName(material, lang);

    const shPlacements = placementsBySheet.get(sh.sheetIndex) ?? [];
    const displayNum =
      sh.material && typeof sh.materialSheetIndex === 'number'
        ? sh.materialSheetIndex + 1
        : sh.sheetIndex + 1;

    // Exact layout equivalence key: same material, thickness, remnant flag, sheet size, AND same placement of same parts
    const placementTokens = shPlacements
      .map(({ pl }) => {
        const normRot = ((Math.round(pl.rotationDeg * 10) % 3600) + 3600) % 3600;
        return `${pl.partId}@${Math.round(pl.localX * 100)},${Math.round(pl.localY * 100)}@${normRot}:${pl.nestedInHole ? 1 : 0}`;
      })
      .sort()
      .join(';');
    const sig = `${isRemnant ? 'R' : 'S'}|${material.toLowerCase()}|${thicknessLabel.toLowerCase()}|${shW.toFixed(3)}x${shH.toFixed(3)}|${placementTokens}`;

    const existing = rowBySig.get(sig);
    if (existing) {
      existing.sheetCount += 1;
      existing.sheetIndices.push(sh.sheetIndex);
      existing.displaySheetNumbers.push(displayNum);
      existing.totalGroupArea = existing.sheetArea * existing.sheetCount;
      existing.totalPlacedCount = existing.placedCountPerSheet * existing.sheetCount;
      for (const p of existing.parts) {
        p.totalCount = p.countPerSheet * existing.sheetCount;
      }
      existing.sheetLabel = isRemnant
        ? `${existing.sheetCount} × ${remnantWord}`
        : `${existing.sheetCount} × ${sheetWord} ${existing.displaySheetNumbers[0]}`;
      continue;
    }

    const rawSheetArea = isRemnant && result.remnant ? result.remnant.netArea : shW * shH;
    const sheetAreaDisp = toDisplayArea(rawSheetArea, units).value;
    const usedAreaDisp = toDisplayArea(sh.usedArea, units).value;
    const scrapAreaDisp = Math.max(0, sheetAreaDisp - usedAreaDisp);

    // Map part counts for this sheet using the first placement's resolved label
    const firstPlaceByPart = new Map<string, number>();
    for (const item of shPlacements) {
      if (!firstPlaceByPart.has(item.pl.partId)) firstPlaceByPart.set(item.pl.partId, item.placeIdx);
    }

    const parts: NestOverviewPartEntry[] = (sh.parts ?? []).map((entry) => ({
      partId: entry.partId,
      partNumber: partNumberById.get(entry.partId) ?? 0,
      label: resolvePartLabel(entry.partId, entry.label, firstPlaceByPart.get(entry.partId)),
      countPerSheet: entry.count,
      totalCount: entry.count,
      width: entry.width,
      height: entry.height,
    }));

    const row: NestSheetOverviewRow = {
      key: `row-${sh.sheetIndex}`,
      sheetCount: 1,
      sheetIndices: [sh.sheetIndex],
      representativeSheetIndex: sh.sheetIndex,
      displaySheetNumbers: [displayNum],
      sheetLabel: isRemnant ? remnantWord : `${sheetWord} ${displayNum}`,
      material,
      thicknessLabel,
      width: shW,
      height: shH,
      sheetArea: sheetAreaDisp,
      totalGroupArea: sheetAreaDisp,
      usedAreaPerSheet: usedAreaDisp,
      scrapAreaPerSheet: scrapAreaDisp,
      parts,
      placedCountPerSheet: sh.placedCount,
      totalPlacedCount: sh.placedCount,
      utilizationPct: sh.utilizationPct,
      wastePct: sh.wastePct,
      isRemnant,
    };
    rowBySig.set(sig, row);
    rows.push(row);
  }

  // Aggregate material totals strictly from rows so totals can NEVER diverge from rows
  const totalsByKey = new Map<string, NestMaterialTotal>();
  const materialTotals: NestMaterialTotal[] = [];

  for (const row of rows) {
    const matKey = `${row.material.toLowerCase()}|${row.thicknessLabel.toLowerCase()}`;
    let tot = totalsByKey.get(matKey);
    if (!tot) {
      tot = {
        key: matKey || 'default',
        material: row.material,
        thicknessLabel: row.thicknessLabel,
        sheetCount: 0,
        totalArea: 0,
        usedArea: 0,
        scrapArea: 0,
        utilizationPct: 0,
        wastePct: 0,
        placedPartsCount: 0,
        sheetIndices: [],
      };
      totalsByKey.set(matKey, tot);
      materialTotals.push(tot);
    }
    tot.sheetCount += row.sheetCount;
    tot.totalArea += row.totalGroupArea;
    tot.usedArea += row.usedAreaPerSheet * row.sheetCount;
    tot.scrapArea += row.scrapAreaPerSheet * row.sheetCount;
    tot.placedPartsCount += row.totalPlacedCount;
    tot.sheetIndices.push(...row.sheetIndices);
  }

  for (const tot of materialTotals) {
    tot.utilizationPct = tot.totalArea > 1e-12 ? Number(((tot.usedArea / tot.totalArea) * 100).toFixed(2)) : 0;
    tot.wastePct = tot.totalArea > 1e-12 ? Number(Math.max(0, 100 - tot.utilizationPct).toFixed(2)) : 0;
  }

  // Build unplaced parts list
  const unplacedParts: NestUnplacedPartEntry[] = [];
  const activeMaterials = filterSet ? new Set(rows.map((r) => r.material.toLowerCase()).filter(Boolean)) : null;

  // Count unplaced copies per partId from requestedQtyByPart (when provided) or from result.unplacedIds
  const unplacedCountByPartId = new Map<string, number>();
  if (options.requestedQtyByPart) {
    for (const p of result.extractedParts) {
      const req = Math.max(0, options.requestedQtyByPart.get(p.id) ?? 0);
      const got = placedCountByPartId.get(p.id) ?? 0;
      if (req > got) unplacedCountByPartId.set(p.id, req - got);
    }
  } else if (result.unplacedIds.length > 0) {
    const partIdBySourceId = new Map<string, string>();
    for (const p of result.extractedParts) {
      partIdBySourceId.set(p.id, p.id);
      if (p.sourceEntityIds[0]) partIdBySourceId.set(p.sourceEntityIds[0], p.id);
    }
    for (const sid of result.unplacedIds) {
      const pid = partIdBySourceId.get(sid) ?? sid;
      unplacedCountByPartId.set(pid, (unplacedCountByPartId.get(pid) ?? 0) + 1);
    }
  }

  for (const p of result.extractedParts) {
    const unplacedCount = unplacedCountByPartId.get(p.id) ?? 0;
    if (unplacedCount <= 0) continue;
    const partMaterial = resolveMaterialForPart(p.id);
    if (activeMaterials && activeMaterials.size > 0 && partMaterial && !activeMaterials.has(partMaterial.toLowerCase())) {
      continue;
    }
    const placedCount = placedCountByPartId.get(p.id) ?? 0;
    const requestedCount = options.requestedQtyByPart?.get(p.id) ?? placedCount + unplacedCount;
    unplacedParts.push({
      partId: p.id,
      partNumber: partNumberById.get(p.id) ?? 0,
      label: resolvePartLabel(p.id, p.label),
      material: partMaterial,
      width: p.cutSize?.width ?? p.width,
      height: p.cutSize?.height ?? p.height,
      requestedCount,
      placedCount,
      unplacedCount,
      reason: localizeUnplacedReason(result.unplacedReasons[p.id] ?? '', lang),
    });
  }

  const totalSheets = materialTotals.reduce((s, t) => s + t.sheetCount, 0);
  const totalArea = materialTotals.reduce((s, t) => s + t.totalArea, 0);
  const totalUsedArea = materialTotals.reduce((s, t) => s + t.usedArea, 0);
  const totalScrapArea = Math.max(0, totalArea - totalUsedArea);
  const utilizationPct = totalArea > 1e-12 ? Number(((totalUsedArea / totalArea) * 100).toFixed(2)) : 0;
  const wastePct = totalArea > 1e-12 ? Number(Math.max(0, 100 - utilizationPct).toFixed(2)) : 0;
  const totalPlacedParts = materialTotals.reduce((s, t) => s + t.placedPartsCount, 0);
  const totalUnplacedParts = unplacedParts.reduce((s, u) => s + u.unplacedCount, 0);

  return {
    rows,
    materialTotals,
    unplacedParts,
    totalSheets,
    totalArea,
    totalUsedArea,
    totalScrapArea,
    utilizationPct,
    wastePct,
    totalPlacedParts,
    totalUnplacedParts,
    units,
    dimPrec,
    areaUnit,
    isRemnant,
    hasMultipleMaterials: materialTotals.length > 1,
    hasAnyMaterial: materialTotals.some((t) => t.material.length > 0),
    hasAnyThickness: materialTotals.some((t) => t.thicknessLabel.length > 0),
  };
}

/**
 * Build a Sheet Overview directly from an applied/saved `CadDocument` using ONLY its saved
 * `nestCopy`, `sheetBox`, and `cutListMeta` tags. Used to guarantee single-source-of-truth parity
 * between the live Nesting Studio preview, the applied drawing, Cut List, PDF, CSV, and CNC split.
 */
export function buildNestSheetOverviewFromDoc(
  doc: CadDocument,
  options?: { lang?: AppLanguage },
): NestSheetOverview {
  const lang: AppLanguage = options?.lang ?? 'en';
  const units = doc.settings.units;
  const dimPrec = overviewDimPrecision(units);
  const areaUnit: 'm²' | 'ft²' = units === 'in' || units === 'ft' ? 'ft²' : 'm²';
  const numbers = nestSheetNumbers(doc);
  const sheetWord = trUi('Sheet', lang, 'nest');

  interface DocPlace {
    placeKey: string;
    partName: string;
    material: string;
    thicknessDoc?: number;
    layer: string;
    localMinX: number;
    localMinY: number;
    w: number;
    h: number;
    areaDocSq: number;
    cutSize?: { width: number; height: number };
  }

  interface DocSheetAcc {
    sheetIndex: number;
    material: string;
    thicknessDoc?: number;
    w: number;
    h: number;
    originX: number;
    originY: number;
    places: Map<string, DocPlace>;
    layers: Set<string>;
  }

  const sheetsByIndex = new Map<number, DocSheetAcc>();

  const entityRoughBox = (e: CadEntity): { minX: number; minY: number; maxX: number; maxY: number; area: number } | null => {
    if (e.type === 'circle') {
      return {
        minX: e.center.x - e.radius,
        minY: e.center.y - e.radius,
        maxX: e.center.x + e.radius,
        maxY: e.center.y + e.radius,
        area: Math.PI * e.radius * e.radius,
      };
    }
    if (e.type === 'polyline' && e.vertices.length >= 3) {
      const b = bboxFromPoints(e.vertices);
      return { ...b, area: Math.abs(polygonArea(e.vertices)) };
    }
    return null;
  };

  for (const ent of doc.entities) {
    const tag = ent.nestCopy;
    if (!tag || tag.role !== 'part' || tag.mark || typeof tag.sheet !== 'number') continue;
    const sheetIndex = numbers.get(`${tag.run}:${tag.sheet}`);
    if (sheetIndex === undefined) continue;

    let sh = sheetsByIndex.get(sheetIndex);
    if (!sh) {
      sh = {
        sheetIndex,
        material: tag.material ?? ent.cutListMeta?.material?.trim() ?? '',
        thicknessDoc: ent.cutListMeta?.thickness,
        w: tag.sheetBox?.w ?? 0,
        h: tag.sheetBox?.h ?? 0,
        originX: tag.sheetBox?.x ?? 0,
        originY: tag.sheetBox?.y ?? 0,
        places: new Map(),
        layers: new Set(),
      };
      sheetsByIndex.set(sheetIndex, sh);
    } else {
      if (!sh.material) sh.material = tag.material ?? ent.cutListMeta?.material?.trim() ?? '';
      if (sh.thicknessDoc === undefined && ent.cutListMeta?.thickness) sh.thicknessDoc = ent.cutListMeta.thickness;
      if (sh.w <= 0 && tag.sheetBox) {
        sh.w = tag.sheetBox.w;
        sh.h = tag.sheetBox.h;
        sh.originX = tag.sheetBox.x;
        sh.originY = tag.sheetBox.y;
      }
    }
    const cleanLayer = nestLayerName(ent.layer).trim();
    if (cleanLayer) sh.layers.add(cleanLayer);

    const placeKey = `${tag.run}:${tag.place ?? ent.id}`;
    const box = entityRoughBox(ent);
    const existing = sh.places.get(placeKey);
    if (!existing) {
      sh.places.set(placeKey, {
        placeKey,
        partName: ent.cutListMeta?.partName?.trim() || tag.partName?.trim() || `#${sh.places.size + 1}`,
        material: tag.material ?? ent.cutListMeta?.material?.trim() ?? '',
        thicknessDoc: ent.cutListMeta?.thickness,
        layer: cleanLayer,
        localMinX: box ? box.minX - sh.originX : 0,
        localMinY: box ? box.minY - sh.originY : 0,
        w: box ? box.maxX - box.minX : 0,
        h: box ? box.maxY - box.minY : 0,
        areaDocSq: box ? box.area : 0,
        cutSize: panelSize(ent),
      });
    } else if (box && box.area < existing.areaDocSq) {
      // Subtract interior holes from net area
      existing.areaDocSq = Math.max(0, existing.areaDocSq - box.area);
    }
  }

  const orderedSheets = [...sheetsByIndex.values()].sort((a, b) => a.sheetIndex - b.sheetIndex);
  const perMatCount = new Map<string, number>();
  const rowBySig = new Map<string, NestSheetOverviewRow>();
  const rows: NestSheetOverviewRow[] = [];

  for (const sh of orderedSheets) {
    let material = sh.material;
    if (!material && sh.layers.size === 1) {
      const only = [...sh.layers][0];
      if (looksLikeMaterialOrThicknessLayer(only)) material = only;
    }
    const thicknessLabel =
      sh.thicknessDoc !== undefined
        ? formatCutListThickness(sh.thicknessDoc, units, lang)
        : extractThicknessFromMaterialName(material, lang);

    const matCounterKey = material.toLowerCase();
    const matSheetNum = (perMatCount.get(matCounterKey) ?? 0) + 1;
    perMatCount.set(matCounterKey, matSheetNum);
    const displayNum = material ? matSheetNum : sh.sheetIndex + 1;

    const placeList = [...sh.places.values()];
    const placeSig = placeList
      .map((pl) => `${pl.partName}@${Math.round(pl.localMinX * 100)},${Math.round(pl.localMinY * 100)}:${Math.round(pl.w * 100)}x${Math.round(pl.h * 100)}`)
      .sort()
      .join(';');
    const sig = `S|${matCounterKey}|${thicknessLabel.toLowerCase()}|${sh.w.toFixed(3)}x${sh.h.toFixed(3)}|${placeSig}`;

    const existing = rowBySig.get(sig);
    if (existing) {
      existing.sheetCount += 1;
      existing.sheetIndices.push(sh.sheetIndex);
      existing.displaySheetNumbers.push(displayNum);
      existing.totalGroupArea = existing.sheetArea * existing.sheetCount;
      existing.totalPlacedCount = existing.placedCountPerSheet * existing.sheetCount;
      for (const p of existing.parts) p.totalCount = p.countPerSheet * existing.sheetCount;
      existing.sheetLabel = `${existing.sheetCount} × ${sheetWord} ${existing.displaySheetNumbers[0]}`;
      continue;
    }

    const sheetAreaDisp = toDisplayArea(sh.w * sh.h, units).value;
    const usedDocSq = placeList.reduce((s, p) => s + p.areaDocSq, 0);
    const usedAreaDisp = toDisplayArea(usedDocSq, units).value;
    const scrapAreaDisp = Math.max(0, sheetAreaDisp - usedAreaDisp);
    const util = sheetAreaDisp > 1e-12 ? Number(((usedAreaDisp / sheetAreaDisp) * 100).toFixed(2)) : 0;

    const byPartName = new Map<string, NestOverviewPartEntry>();
    let pSeq = 1;
    for (const pl of placeList) {
      const cur = byPartName.get(pl.partName);
      if (cur) {
        cur.countPerSheet += 1;
        cur.totalCount += 1;
      } else {
        byPartName.set(pl.partName, {
          partId: pl.partName,
          partNumber: pSeq++,
          label: pl.partName,
          countPerSheet: 1,
          totalCount: 1,
          width: pl.cutSize?.width ?? pl.w,
          height: pl.cutSize?.height ?? pl.h,
        });
      }
    }

    const row: NestSheetOverviewRow = {
      key: `doc-row-${sh.sheetIndex}`,
      sheetCount: 1,
      sheetIndices: [sh.sheetIndex],
      representativeSheetIndex: sh.sheetIndex,
      displaySheetNumbers: [displayNum],
      sheetLabel: `${sheetWord} ${displayNum}`,
      material,
      thicknessLabel,
      width: sh.w,
      height: sh.h,
      sheetArea: sheetAreaDisp,
      totalGroupArea: sheetAreaDisp,
      usedAreaPerSheet: usedAreaDisp,
      scrapAreaPerSheet: scrapAreaDisp,
      parts: [...byPartName.values()],
      placedCountPerSheet: placeList.length,
      totalPlacedCount: placeList.length,
      utilizationPct: util,
      wastePct: Number(Math.max(0, 100 - util).toFixed(2)),
      isRemnant: false,
    };
    rowBySig.set(sig, row);
    rows.push(row);
  }

  const totalsByKey = new Map<string, NestMaterialTotal>();
  const materialTotals: NestMaterialTotal[] = [];
  for (const row of rows) {
    const matKey = `${row.material.toLowerCase()}|${row.thicknessLabel.toLowerCase()}`;
    let tot = totalsByKey.get(matKey);
    if (!tot) {
      tot = {
        key: matKey || 'default',
        material: row.material,
        thicknessLabel: row.thicknessLabel,
        sheetCount: 0,
        totalArea: 0,
        usedArea: 0,
        scrapArea: 0,
        utilizationPct: 0,
        wastePct: 0,
        placedPartsCount: 0,
        sheetIndices: [],
      };
      totalsByKey.set(matKey, tot);
      materialTotals.push(tot);
    }
    tot.sheetCount += row.sheetCount;
    tot.totalArea += row.totalGroupArea;
    tot.usedArea += row.usedAreaPerSheet * row.sheetCount;
    tot.scrapArea += row.scrapAreaPerSheet * row.sheetCount;
    tot.placedPartsCount += row.totalPlacedCount;
    tot.sheetIndices.push(...row.sheetIndices);
  }
  for (const tot of materialTotals) {
    tot.utilizationPct = tot.totalArea > 1e-12 ? Number(((tot.usedArea / tot.totalArea) * 100).toFixed(2)) : 0;
    tot.wastePct = tot.totalArea > 1e-12 ? Number(Math.max(0, 100 - tot.utilizationPct).toFixed(2)) : 0;
  }

  const totalSheets = materialTotals.reduce((s, t) => s + t.sheetCount, 0);
  const totalArea = materialTotals.reduce((s, t) => s + t.totalArea, 0);
  const totalUsedArea = materialTotals.reduce((s, t) => s + t.usedArea, 0);
  const totalScrapArea = Math.max(0, totalArea - totalUsedArea);
  const utilizationPct = totalArea > 1e-12 ? Number(((totalUsedArea / totalArea) * 100).toFixed(2)) : 0;
  const wastePct = totalArea > 1e-12 ? Number(Math.max(0, 100 - utilizationPct).toFixed(2)) : 0;

  return {
    rows,
    materialTotals,
    unplacedParts: [],
    totalSheets,
    totalArea,
    totalUsedArea,
    totalScrapArea,
    utilizationPct,
    wastePct,
    totalPlacedParts: materialTotals.reduce((s, t) => s + t.placedPartsCount, 0),
    totalUnplacedParts: 0,
    units,
    dimPrec,
    areaUnit,
    isRemnant: false,
    hasMultipleMaterials: materialTotals.length > 1,
    hasAnyMaterial: materialTotals.some((t) => t.material.length > 0),
    hasAnyThickness: materialTotals.some((t) => t.thicknessLabel.length > 0),
  };
}

// ============================================================================
// Excel-Safe Localized CSV Export (Requirement 3)
// ============================================================================

function csvCell(value: string, delimiter: ';' | ','): string {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (s.includes(delimiter) || s.includes('"') || s.includes('\r') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export interface BuildNestOverviewCsvOptions {
  lang?: AppLanguage;
  docName?: string;
}

/**
 * Build a UTF-8 BOM Excel-compatible CSV of the exact Sheet Overview:
 * - Semicolon delimiter & comma decimals for Danish/European Excel locales (`da, de, es, fr, it, nl, no, pl, pt, sv, tr`)
 * - Comma delimiter & period decimals for English/Chinese Excel locales (`en, zh`)
 * - Localized headers and totals across all 13 UI languages.
 */
export function buildNestOverviewCsv(
  overview: NestSheetOverview,
  options?: BuildNestOverviewCsvOptions,
): string {
  const lang: AppLanguage = options?.lang ?? 'en';
  const sep = csvDelimiterForLang(lang);
  const fmtDim = (v: number) => formatOverviewNumber(v, overview.dimPrec, lang);
  const fmtPct = (v: number) => formatOverviewNumber(v, 1, lang);
  const fmtArea = (v: number) => formatOverviewArea(v, lang);
  const rowLine = (cells: readonly string[]) => cells.map((c) => csvCell(c, sep)).join(sep);

  const lines: string[] = [];

  // Section 1: Sheet Overview (one row per unique sheet or identical sheet group)
  lines.push(
    rowLine([
      trUi('Sheet', lang, 'nest'),
      trUi('Sheets', lang, 'nestOverview'),
      trUi('Material', lang, 'nestMat'),
      trUi('Thickness', lang, 'nestOverview'),
      trFmt('Width ({units})', { units: overview.units }, lang, 'nestOverview'),
      trFmt('Height ({units})', { units: overview.units }, lang, 'nestOverview'),
      trUi('Parts on sheet', lang, 'nestOverview'),
      trUi('Parts / sheet', lang, 'nestOverview'),
      trUi('Total parts', lang, 'nestOverview'),
      trUi('Utilization (%)', lang, 'nestOverview'),
      trUi('Scrap (%)', lang, 'nestOverview'),
      trFmt('Sheet area ({unit})', { unit: overview.areaUnit }, lang, 'nestOverview'),
    ]),
  );

  for (const r of overview.rows) {
    const partsSummary = r.parts
      .map((p) => (p.partNumber > 0 ? `#${p.partNumber} ${p.label} ×${p.countPerSheet}` : `${p.label} ×${p.countPerSheet}`))
      .join(' · ');
    lines.push(
      rowLine([
        r.sheetLabel,
        String(r.sheetCount),
        r.material || trUi('Default', lang, 'nestOverview'),
        r.thicknessLabel,
        fmtDim(r.width),
        fmtDim(r.height),
        partsSummary,
        String(r.placedCountPerSheet),
        String(r.totalPlacedCount),
        fmtPct(r.utilizationPct),
        fmtPct(r.wastePct),
        fmtArea(r.totalGroupArea),
      ]),
    );
  }

  // Section 2: Totals by Material
  lines.push('');
  lines.push(
    rowLine([
      trUi('Total by material', lang, 'nestOverview'),
      trUi('Thickness', lang, 'nestOverview'),
      trUi('Sheets', lang, 'nestOverview'),
      trFmt('Total area ({unit})', { unit: overview.areaUnit }, lang, 'nestOverview'),
      trFmt('Used area ({unit})', { unit: overview.areaUnit }, lang, 'nestOverview'),
      trFmt('Scrap area ({unit})', { unit: overview.areaUnit }, lang, 'nestOverview'),
      trUi('Utilization (%)', lang, 'nestOverview'),
      trUi('Total parts', lang, 'nestOverview'),
    ]),
  );

  for (const tot of overview.materialTotals) {
    lines.push(
      rowLine([
        tot.material || trUi('Default', lang, 'nestOverview'),
        tot.thicknessLabel,
        String(tot.sheetCount),
        fmtArea(tot.totalArea),
        fmtArea(tot.usedArea),
        fmtArea(tot.scrapArea),
        fmtPct(tot.utilizationPct),
        String(tot.placedPartsCount),
      ]),
    );
  }

  if (overview.materialTotals.length > 1) {
    lines.push(
      rowLine([
        trUi('Grand total', lang, 'nestOverview'),
        '',
        String(overview.totalSheets),
        fmtArea(overview.totalArea),
        fmtArea(overview.totalUsedArea),
        fmtArea(overview.totalScrapArea),
        fmtPct(overview.utilizationPct),
        String(overview.totalPlacedParts),
      ]),
    );
  }

  // Section 3: Unplaced Parts (only when any part did not fit)
  if (overview.unplacedParts.length > 0) {
    lines.push('');
    lines.push(
      rowLine([
        trUi('Unplaced parts', lang, 'nestOverview'),
        trUi('Material', lang, 'nestMat'),
        trFmt('Width ({units})', { units: overview.units }, lang, 'nestOverview'),
        trFmt('Height ({units})', { units: overview.units }, lang, 'nestOverview'),
        trUi('Unplaced qty', lang, 'nestOverview'),
        trUi('Reason', lang, 'nestOverview'),
      ]),
    );
    for (const u of overview.unplacedParts) {
      lines.push(
        rowLine([
          u.label,
          u.material || trUi('Default', lang, 'nestOverview'),
          fmtDim(u.width),
          fmtDim(u.height),
          String(u.unplacedCount),
          u.reason,
        ]),
      );
    }
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
