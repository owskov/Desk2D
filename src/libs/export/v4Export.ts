import { strokeEntities } from './strokeEntities';
import {
  booleanLoops2D,
  polygonArea,
  dist,
  fitArcsToMicroSegments,
  Point2D,
  pt,
  rotatePoint,
  simplifyPolylineDP,
  traceBinaryMaskToPolygons,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  type CadUnit,
  changeCloudsFromBoxes,
  createId,
  csvFormulaGuard,
  DwgCompareResult,
  friendlyEntityTypeName,
  hexToRgb,
  ImageEntity,
  makeBaseProps,
  scaleEntity,
} from '@core/index';
import { decodeImageDataUrlForPdf } from './pdfUnicodeAndImages';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { compareChangeText, formatCompareLength } from './compareChangeText';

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

export interface ImageTraceOptions {
  mode?: 'contour' | 'sketch';
  filterText?: boolean;
  /** Grayscale luminance threshold 0..255 (default 128). Pixels darker than threshold become foreground (unless invert=true). */
  threshold?: number;
  /** Invert foreground/background selection (trace bright lines on dark background). */
  invert?: boolean;
  /** Remove isolated 1-pixel speckles before marching squares (default true). */
  despeckle?: boolean;
  /** Douglas-Peucker simplification tolerance in pixels (default 1.0). */
  simplifyEpsilon?: number;
  /** Minimum polygon area in square pixels to keep (default 4). */
  minAreaPx?: number;
  /** Fit smooth circular arcs to traced micro-segments (default false). */
  fitArcs?: boolean;
  /** Target CAD layer for traced polylines (default 'TRACED_VECTORS'). */
  layer?: string;
}

/**
 * GAP-01: Convert RGBA pixel buffer into a binary foreground mask with optional inversion & despeckle.
 */
export function rgbaToBinaryMask(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: Pick<ImageTraceOptions, 'threshold' | 'invert' | 'despeckle'>,
): Uint8Array {
  const count = width * height;
  const mask = new Uint8Array(count);
  if (width < 2 || height < 2 || rgba.length < count * 4) return mask;
  const thresh = Math.max(0, Math.min(255, options?.threshold ?? 128));
  const invert = Boolean(options?.invert);
  for (let i = 0; i < count; i++) {
    const off = i * 4;
    const alpha = rgba[off + 3];
    if (alpha < 16) {
      mask[i] = 0;
      continue;
    }
    const lum = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
    const fg = invert ? lum >= thresh : lum < thresh;
    mask[i] = fg ? 1 : 0;
  }
  if (options?.despeckle ?? true) {
    const cleaned = new Uint8Array(mask);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        const n =
          mask[idx - 1] +
          mask[idx + 1] +
          mask[idx - width] +
          mask[idx + width] +
          mask[idx - width - 1] +
          mask[idx - width + 1] +
          mask[idx + width - 1] +
          mask[idx + width + 1];
        if (mask[idx] === 1 && n <= 1) cleaned[idx] = 0;
        else if (mask[idx] === 0 && n >= 7) cleaned[idx] = 1;
      }
    }
    return cleaned;
  }
  return mask;
}

/**
 * GAP-01: Headless synchronous PNG data-URL decoder to RGBA buffer (for CLI / Vitest / non-DOM raster tracing).
 * For JPEG/WebP in browsers, the UI decodes onto an offscreen canvas and passes the RGBA buffer directly.
 */
export function decodeRasterDataUrlToRgbaSync(
  dataUrl: string,
): { width: number; height: number; rgba: Uint8ClampedArray } | null {
  const decoded = decodeImageDataUrlForPdf(dataUrl);
  if (!decoded || decoded.filter) return null; // JPEG (DCTDecode) uses browser canvas decoding
  const { width, height, data, colorSpace, softMask } = decoded;
  const count = width * height;
  const rgba = new Uint8ClampedArray(count * 4);
  if (colorSpace === '/DeviceRGB' && data.length >= count * 3) {
    for (let i = 0; i < count; i++) {
      rgba[i * 4] = data[i * 3];
      rgba[i * 4 + 1] = data[i * 3 + 1];
      rgba[i * 4 + 2] = data[i * 3 + 2];
      rgba[i * 4 + 3] = softMask && i < softMask.data.length ? softMask.data[i] : 255;
    }
    return { width, height, rgba };
  }
  if (colorSpace === '/DeviceGray' && data.length >= count) {
    for (let i = 0; i < count; i++) {
      const g = data[i];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = softMask && i < softMask.data.length ? softMask.data[i] : 255;
    }
    return { width, height, rgba };
  }
  return null;
}

/**
 * GAP-01: Trace an attached `ImageEntity` into world-space CAD polylines aligned to the image's
 * position, width, height, and rotation. Accepts an explicit RGBA pixel buffer (browser canvas)
 * or synchronously decodes PNG data URLs headlessly.
 */
export function traceImageUnderlayEntity(
  doc: CadDocument,
  image: ImageEntity,
  pixels?: { width: number; height: number; rgba: Uint8ClampedArray | Uint8Array } | null,
  options?: ImageTraceOptions,
): { doc: CadDocument; createdIds: string[]; createdEntities: CadEntity[]; contourCount: number; skipped?: number } {
  const source = pixels ?? decodeRasterDataUrlToRgbaSync(image.dataUrl);
  if (!source || source.width < 2 || source.height < 2) {
    return { doc, createdIds: [], createdEntities: [], contourCount: 0 };
  }

  const sketch = options?.mode === 'sketch';
  const mask = rgbaToBinaryMask(source.rgba, source.width, source.height, sketch ? { ...options, despeckle: false } : options);
  const eps = Math.max(0.1, options?.simplifyEpsilon ?? 1.0);
  const minAreaPx = Math.max(0, options?.minAreaPx ?? 4);
  const rawPolys = sketch ? [] : traceBinaryMaskToPolygons(source.width, source.height, mask, 1, eps);
  if (!sketch && rawPolys.length === 0) {
    return { doc, createdIds: [], createdEntities: [], contourCount: 0 };
  }

  const targetLayer = options?.layer?.trim() || 'TRACED_VECTORS';
  const hasLayer = doc.layers.some((l) => l.name.toLowerCase() === targetLayer.toLowerCase());
  const nextLayers = hasLayer
    ? doc.layers
    : [
        ...doc.layers,
        {
          name: targetLayer,
          color: '#38bdf8',
          linetype: 'CONTINUOUS' as const,
          lineweight: 0.25,
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
        },
      ];

  const base = makeBaseProps(doc);
  const scaleX = image.width / source.width;
  const scaleY = image.height / source.height;
  const rot = image.rotation || 0;
  const createdEntities: CadEntity[] = [];
  const createdIds: string[] = [];

  if (sketch) {
    const layer = nextLayers.find(l => l.name.toLowerCase() === targetLayer.toLowerCase())!.name;
    const { entities, skipped } = strokeEntities(image, source.width, source.height, mask, options?.filterText ?? true,
      eps, { ...base, layer });
    return {
      doc: entities.length ? { ...doc, layers: nextLayers, entities: [...doc.entities, ...entities] } : doc,
      createdIds: entities.map(e => e.id), createdEntities: entities, contourCount: entities.length, skipped,
    };
  }

  for (const loop of rawPolys) {
    if (loop.length < 3) continue;
    // Signed shoelace area in pixel space for noise filtering
    let area2 = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    if (Math.abs(area2) * 0.5 < minAreaPx) continue;

    const rawWorldPts = loop.map((p) => {
      // Marching squares puts pixel centers at integer indices; shift (+0.5, -0.5) so pixel (x,y) aligns to [0..W, 0..H]
      const pxX = Math.max(0, Math.min(source.width, p.x + 0.5));
      const pxY = Math.max(0, Math.min(source.height, p.y - 0.5));
      const local = pt(pxX * scaleX, pxY * scaleY);
      const rotated = Math.abs(rot) > 1e-9 ? rotatePoint(local, pt(0, 0), rot) : local;
      return { x: image.position.x + rotated.x, y: image.position.y + rotated.y };
    });

    const clippedLoops =
      image.clipPolygon && image.clipPolygon.length >= 3
        ? booleanLoops2D([rawWorldPts], [image.clipPolygon.map((p) => ({ x: p.x, y: p.y }))], 'intersect')
        : [rawWorldPts];

    for (const worldPts of clippedLoops) {
      if (worldPts.length < 3) continue;
      // Intersection can manufacture the entire crop frame from a surrounding background.
      // Keep genuine contours that touch or cross only part of the clip.
      if (image.clipPolygon && image.clipPolygon.length >= 3) {
        const frameArea = Math.abs(polygonArea(image.clipPolygon));
        if (frameArea > 0 && Math.abs(Math.abs(polygonArea(worldPts)) - frameArea) <= frameArea * 1e-8
          && Math.abs(polygonArea(rawWorldPts)) > frameArea * (1 + 1e-8)) continue;
      }
      const vertices = options?.fitArcs
        ? fitArcsToMicroSegments(worldPts, Math.max(0.05, eps * Math.max(scaleX, scaleY)))
        : worldPts;
      const id = createId();
      createdIds.push(id);
      createdEntities.push({
        ...base,
        id,
        layer: hasLayer ? doc.layers.find((l) => l.name.toLowerCase() === targetLayer.toLowerCase())!.name : targetLayer,
        type: 'polyline',
        closed: true,
        vertices,
      });
    }
  }

  if (createdEntities.length === 0) {
    return { doc, createdIds: [], createdEntities: [], contourCount: 0 };
  }
  return {
    doc: { ...doc, layers: nextLayers, entities: [...doc.entities, ...createdEntities] },
    createdIds,
    createdEntities,
    contourCount: createdEntities.length,
  };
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
  const moved = res.moved?.filter((m) => keep(m.to));
  const changed = res.changed?.filter((c) => keep(c.to));
  // Clouds must follow the filter: rebuild them from the boxes of the changes that are still shown.
  const boxes = res.changeBoxes;
  const parts = (key: string) => res.cloudParts?.[key] ?? (boxes?.[key] ? [boxes[key]] : []);
  const revClouds = boxes
    ? changeCloudsFromBoxes([
        ...onlyInA.flatMap((e) => parts(`A:${e.id}`)),
        ...onlyInB.flatMap((e) => parts(`B:${e.id}`)),
        ...(moved ?? []).flatMap((m) => [...parts(`A:${m.from.id}`), ...parts(`B:${m.to.id}`)]),
        ...(changed ?? []).flatMap((c) => [...parts(`A:${c.from.id}`), ...parts(`B:${c.to.id}`)]),
      ])
    : res.revClouds;
  return {
    ...res,
    onlyInA,
    onlyInB,
    unchanged,
    revClouds,
    ...(moved ? { moved } : {}),
    ...(changed ? { changed } : {}),
    summary: `[${filter}] ${onlyInA.length} removed, ${onlyInB.length} added${moved ? `, ${moved.length} moved` : ''}${changed ? `, ${changed.length} changed` : ''}, ${unchanged.length} unchanged`,
  };
}

/** Language, unit and decimals of the CSV (sammenlign-panel-01): the app's language, the drawing's unit and decimals. */
export interface CompareCsvFormat {
  lang?: AppLanguage;
  units?: CadUnit;
  /** The drawing's decimals (Settings › precision). Default 2. */
  precision?: number;
}

export function compareResultToCsv(
  res: DwgCompareResult,
  names?: { current?: string; compared?: string; /** The open drawing is the NEWER revision (A-only = added). */ currentIsNewer?: boolean },
  /** ';' (with decimal commas) for Danish / European Excel. */
  separator: ',' | ';' = ',',
  format: CompareCsvFormat = {},
): string {
  const lang = format.lang ?? 'en';
  const tr = (s: string) => trUi(s, lang);
  const decimalMark = separator === ';' ? ',' : '.';
  const changeFormat = { lang, units: format.units ?? 'mm', precision: format.precision ?? 2, decimalMark } as const;
  const esc = (v: unknown) => {
    const s = csvFormulaGuard(String(v ?? ''));
    return s.includes(separator) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const num = (v: number) => formatCompareLength(v, changeFormat);
  const anchor = (e: CadEntity): { x: string; y: string } => {
    const p = 'position' in e && e.position ? e.position as Point2D
      : 'center' in e && e.center ? e.center as Point2D
        : 'p1' in e && e.p1 ? e.p1 as Point2D
          : e.type === 'polyline' && e.vertices.length ? e.vertices[0] : null;
    return p ? { x: num(p.x), y: num(p.y) } : { x: '', y: '' };
  };
  const nameOf = (e: CadEntity) => (e.type === 'insert' ? e.blockName : 'text' in e && typeof e.text === 'string' ? e.text : '');
  const typeOf = (e: CadEntity) => tr(friendlyEntityTypeName(e.type));
  const where = (side: 'current' | 'compared') => (side === 'current' ? names?.current ?? tr('current drawing') : names?.compared ?? tr('compared drawing'));
  const only = (side: 'current' | 'compared') => trFmt('only in {v0}', { v0: where(side) }, lang);
  const [REMOVED, ADDED, MOVED, CHANGED, UNCHANGED] = ['REMOVED', 'ADDED', 'MOVED', 'CHANGED', 'UNCHANGED'].map(tr);
  // "Handle" is the object's DXF handle (when the drawing came from DXF/DWG), so rows can be found in other CAD programs.
  const rows: string[][] = [['Status', 'Type', 'Block / text', 'Layer', 'X', 'Y', 'Handle', 'Details'].map((h) => tr(h))];
  for (const e of res.onlyInA) {
    const p = anchor(e);
    rows.push([names?.currentIsNewer ? ADDED : REMOVED, typeOf(e), nameOf(e), e.layer, p.x, p.y, e.dxfHandle ?? '', only('current')]);
  }
  for (const e of res.onlyInB) {
    const p = anchor(e);
    rows.push([names?.currentIsNewer ? REMOVED : ADDED, typeOf(e), nameOf(e), e.layer, p.x, p.y, e.dxfHandle ?? '', only('compared')]);
  }
  for (const m of res.moved ?? []) {
    // Row shows the NEW position; the offset points from the old to the new place.
    const newer = names?.currentIsNewer ? m.from : m.to;
    const sign = names?.currentIsNewer ? -1 : 1;
    const p = anchor(newer);
    rows.push([MOVED, typeOf(newer), nameOf(newer), newer.layer, p.x, p.y, newer.dxfHandle ?? '', trFmt('moved by X {v0} / Y {v1}', { v0: num(sign * m.dx), v1: num(sign * m.dy) }, lang)]);
  }
  for (const c of res.changed ?? []) {
    // Row shows the newer object; Details reads older → newer, as the result list does.
    const newer = names?.currentIsNewer ? c.from : c.to;
    const text = compareChangeText(c, Boolean(names?.currentIsNewer), changeFormat, false);
    const p = anchor(newer);
    rows.push([CHANGED, typeOf(newer), nameOf(newer), newer.layer, p.x, p.y, newer.dxfHandle ?? '', `${text.label}: ${text.values}`]);
  }
  for (const e of res.unchanged) {
    const p = anchor(e);
    rows.push([UNCHANGED, typeOf(e), nameOf(e), e.layer, p.x, p.y, e.dxfHandle ?? '', '']);
  }
  return rows.map((r) => r.map(esc).join(separator)).join('\r\n');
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
