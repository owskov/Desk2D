import {
  dist,
  fitArcsToMicroSegments,
  Point2D,
  pt,
  simplifyPolylineDP,
  traceBinaryMaskToPolygons,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  createId,
  DwgCompareResult,
  hexToRgb,
  makeBaseProps,
  scaleEntity,
} from '@core/index';

/**
 * FR-032: 2-Point Calibration for imported PDFs, images, or arbitrary entity selections.
 * Scales selected entities around `p1` so the distance between `p1` and `p2` becomes exactly `targetDistance`.
 */
export function calibrateEntitiesBy2Points(
  doc: CadDocument,
  entityIds: readonly string[] | null,
  p1: Point2D,
  p2: Point2D,
  targetDistance: number,
): { doc: CadDocument; scaleFactor: number; calibratedCount: number } {
  const curDist = dist(p1, p2);
  if (!(curDist > 1e-9) || !(targetDistance > 1e-9)) {
    return { doc, scaleFactor: 1, calibratedCount: 0 };
  }
  const factor = targetDistance / curDist;
  const idSet = entityIds ? new Set(entityIds) : null;
  let calibratedCount = 0;
  const entities = doc.entities.map((e) => {
    if (idSet && !idSet.has(e.id)) return e;
    calibratedCount++;
    return scaleEntity(e, p1, factor);
  });
  return { doc: { ...doc, entities }, scaleFactor: factor, calibratedCount };
}

/**
 * FR-032: Simplify micro-segmented PDF curves into clean arc-fitted polylines.
 */
export function simplifyImportedMicroSegments(
  doc: CadDocument,
  entityIds?: readonly string[],
  tolerance = 0.05,
): { doc: CadDocument; simplifiedCount: number; verticesSaved: number } {
  const idSet = entityIds ? new Set(entityIds) : null;
  let simplifiedCount = 0;
  let verticesSaved = 0;

  const entities = doc.entities.map((e) => {
    if (e.type !== 'polyline' || e.vertices.length < 5) return e;
    if (idSet && !idSet.has(e.id)) return e;
    if (e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6)) return e;
    const simp = simplifyPolylineDP(e.vertices, tolerance);
    const arcFitted = fitArcsToMicroSegments(simp, tolerance);
    if (arcFitted.length < e.vertices.length) {
      simplifiedCount++;
      verticesSaved += e.vertices.length - arcFitted.length;
      return { ...e, vertices: arcFitted };
    }
    return e;
  });

  return { doc: { ...doc, entities }, simplifiedCount, verticesSaved };
}

/**
 * FR-032: Trace a binary foreground raster mask into closed CAD polylines (pure-TS raster-to-vector).
 */
export function vectorizeRasterMaskToDocument(
  doc: CadDocument,
  width: number,
  height: number,
  mask: Uint8Array,
  options?: { cellSize?: number; origin?: Point2D; simplifyEpsilon?: number; layer?: string },
): { doc: CadDocument; createdCount: number } {
  const cellSize = options?.cellSize ?? 1;
  const origin = options?.origin ?? pt(0, 0);
  const eps = options?.simplifyEpsilon ?? 0.75;
  const polys = traceBinaryMaskToPolygons(width, height, mask, cellSize, eps);
  if (polys.length === 0) return { doc, createdCount: 0 };

  const base = makeBaseProps(doc);
  const layer = options?.layer ?? doc.currentLayer;
  const added: CadEntity[] = polys.map((loop) => ({
    ...base,
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: loop.map((p) => ({ x: p.x + origin.x, y: p.y + origin.y })),
  }));
  return { doc: { ...doc, entities: [...doc.entities, ...added] }, createdCount: added.length };
}

// ============================================================================
// FR-033: Deterministic Git-Friendly Canonical `.f2d` Serialization & Diff Export
// ============================================================================

const FORBIDDEN_CANON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(rec).sort()) {
      if (FORBIDDEN_CANON_KEYS.has(k)) continue;
      const v = rec[k];
      if (v !== undefined) sorted[k] = canonicalizeValue(v);
    }
    return sorted;
  }
  return value;
}

/**
 * FR-033: Serialize `.f2d` deterministically with sorted keys and stable layer ordering for minimal Git diffs,
 * while strictly preserving `doc.entities` draw order (Z-stacking for WIPEOUT/HATCH/IMAGE/DRAWORDER)!
 */
export function serializeProjectCanonical(
  doc: CadDocument,
  options?: { deterministicTimestamp?: boolean },
): string {
  const stableDoc: CadDocument = {
    ...doc,
    modifiedAt: options?.deterministicTimestamp ?? true ? doc.modifiedAt : new Date().toISOString(),
    layers: [...doc.layers].sort((a, b) => a.name.localeCompare(b.name)),
  };
  const payload = canonicalizeValue({
    format: 'Free2dCad',
    schemaVersion: 4,
    document: stableDoc,
  });
  return JSON.stringify(payload, null, 2) + '\n';
}

export type CompareFilterKind = 'all' | 'geometry' | 'dimensions' | 'text';

const DIM_TYPES = new Set(['dimension', 'tolerance', 'leader']);
const TEXT_TYPES = new Set(['text', 'mtext', 'arctext', 'table']);

export function filterCompareResult(
  res: DwgCompareResult,
  filter: CompareFilterKind,
): DwgCompareResult {
  if (filter === 'all') return res;
  const keep = (e: CadEntity): boolean => {
    if (filter === 'dimensions') return DIM_TYPES.has(e.type);
    if (filter === 'text') return TEXT_TYPES.has(e.type);
    return !DIM_TYPES.has(e.type) && !TEXT_TYPES.has(e.type);
  };
  const onlyInA = res.onlyInA.filter(keep);
  const onlyInB = res.onlyInB.filter(keep);
  const unchanged = res.unchanged.filter(keep);
  return {
    ...res,
    onlyInA,
    onlyInB,
    unchanged,
    summary: `[${filter}] ${onlyInA.length} removed, ${onlyInB.length} added, ${unchanged.length} unchanged`,
  };
}

export function compareResultToCsv(res: DwgCompareResult): string {
  const esc = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: string[][] = [['Status', 'ID', 'Type', 'Layer', 'Details']];
  for (const e of res.onlyInA) {
    rows.push(['REMOVED', e.id, e.type, e.layer, 'text' in e ? e.text : '']);
  }
  for (const e of res.onlyInB) {
    rows.push(['ADDED', e.id, e.type, e.layer, 'text' in e ? e.text : '']);
  }
  for (const e of res.unchanged) {
    rows.push(['UNCHANGED', e.id, e.type, e.layer, 'text' in e ? e.text : '']);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

// ============================================================================
// FR-034: Bulletproof Plot Color Safety (No White-on-White PDF Bugs!)
// ============================================================================

/**
 * FR-034: Safely resolve an entity's hex color for paper plotting.
 * Prevents the infamous AutoCAD/PDF bug where pure white (`#ffffff` / `#e6edf3` / ACI 7)
 * disappears on white paper or prints inconsistently across dark/light themes.
 */
export function resolvePlotColorSafe(
  hexColor: string,
  options?: { monochrome?: boolean; paperBackgroundHex?: string; explicitTrueColor?: boolean; colorAci?: number },
): string {
  if (options?.monochrome) return '#000000';
  const paperIsLight = (options?.paperBackgroundHex ?? '#ffffff').toLowerCase() !== '#000000';
  const norm = hexColor.trim().toLowerCase();

  // Explicit ACI 255 pure white stays white only when explicitly flagged as TrueColor or non-adaptive
  if (options?.explicitTrueColor && options?.colorAci === 255) {
    return '#fefefe'; // avoids driver black-inversion bugs on pure 255,255,255
  }

  const rgb = hexToRgb(norm);
  if (!rgb) return paperIsLight ? '#000000' : '#ffffff';
  const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;

  if (paperIsLight && luminance > 0.88) {
    // High-luminance dark-mode CAD ink (white / light gray ACI 7) maps cleanly to crisp black on white paper
    return '#000000';
  }
  if (!paperIsLight && luminance < 0.12) {
    return '#ffffff';
  }
  return hexColor;
}
