import { analyzeSplitParts, createDefaultSplitProfile } from '@export/partSplitter';
import { panelSize } from '@core/panelSize';
import {
  angleBetweenPoints,
  arcLength, ellipseArcSweep, ellipticalArcLength, polylineExactLength,
  BBox,
  bboxFromPoints,
  bboxIntersects,
  bboxSize,
  computeMLineOutlines,
  dist,
  distPointToSegment,
  matApply,
  matBlockTransform,
  Point2D,
  pointInPolygon,
  polygonArea,
  pt,
  sampleEllipse,
  samplePolyline,
} from '@geom/index';
import {
  BlockDefinition,
  CUT_LIST_LAYER,
  polylineGeometryKey,
  getDocumentSceneIndex,
  isLargeDocumentForIndex,
  CadDocument,
  CadEntity,
  type DynamicBlockParam,
  computeBlockLocalBounds,
  createId,
  detectEnclosedLoops,
  explodeEntity,
  getAllBuiltInSymbols,
  entityBBox,
  entityToPrimitives,
  extractClosedLoop,
  exactLoopMeasure,
  getDesignatorPrefix,
  isAuxiliaryContact,
  relayReferences,
  insertAttributeSlots,
  relayRole,
  InsertEntity,
  isEntityLocked,
  isEntityVisible,
  Layer,
  LeaderEntity,
  LineEntity,
  makeBaseProps,
  mmPerUnit,
  MLineEntity,
  PolylineEntity,
  sampleSplineEntity,
  TableEntity,
  TextEntity,
  TraceOverlay,
  transformLocalBlockPoint,
  WireNet,
  WirePinRef,
  WireEndpoint,
  readAppLanguage,
  type AppLanguage,
  TEXT_DISPLAY_FONT_SCALE,
  trFmt,
  trUi,
  TEXT_LINE_PITCH,
} from '@core/index';
import { csvDelimiterForLang, decimalMarkForLang } from '@cam/nestSheetOverview';
import { exportDocumentToSvg } from '@export/index';
import { getSingleEntityContourTree, isCamPartCandidate } from '@cam/index';
import { railAxis, railIndex, railPoint } from '@core/wireRails';
import { routeAround, wireObstacles, type RouteOptions, type WireLane } from './wireRoute';
import { jointOutlines } from '@core/wallJoints';
import {
  DEFAULT_ROOM_OPENING_MM,
  findWallOpenings,
  roomOpeningLimitInUnits,
  type OpeningSearch,
  type RoomOpeningBridge,
} from './roomOpenings';
import { BLANK_DRAWING_TEMPLATES, createTemplateDocument } from '@core/drawingTemplates';

function csvSafeCell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ============================================================================
// FR-041: Woodworking Cut List / BOM with Grain-Aligned OBB Dimensions
// ============================================================================

export interface CutListRow {
  entityId: string;
  partName: string;
  material: string;
  thicknessMm: number;
  /** CUTLIST has no confirmed thickness for this nested part. */
  thicknessOpen?: boolean;
  /** Measured outline along / across the grain: the cut size when the outline is a kerf-compensated cut path. */
  length: number; // along grain
  width: number;  // across grain
  /**
   * Only for a panel whose outline already includes the kerf (`cutListMeta.kerf`, e.g. a Box Maker plate): the finished
   * size (outline minus the kerf) and that kerf, in mm. `length` / `width` are then the cut size.
   */
  finishedLength?: number;
  finishedWidth?: number;
  kerfMm?: number;
  /**
   * The same cut size and kerf unrounded (mm), so a drawing in inches shows 9.506 in and not 9.5059 from a size rounded
   * to 0.01 mm first (User Test r3). Only for the table and the Excel CSV; `csv` keeps its own numbers.
   */
  exactMm?: { length: number; width: number; kerf: number };
  /** Grain used to measure length / width (0 when the panel has none). */
  grainAngleDeg: number;
  /** The panel has a fixed grain of its own (`cutListMeta.grainAngleDeg`); otherwise the cut list shows "—". */
  grainFixed: boolean;
  quantity: number;
  areaM2: number;
  /** Closed contours (cut-outs) found inside this panel; they are listed here, never as separate panels. */
  holeCount: number;
}

export interface CutListReport {
  rows: CutListRow[];
  panelCount: number;
  totalParts: number;
  totalAreaM2: number;
  csv: string;
  /** Total cut-outs assigned to panels. */
  holeCount: number;
  /** Open outlines (open polylines, lines, arcs, open splines) that could not be measured as panels. */
  skippedOpenIds: string[];
  /** Material and thickness for panels without their own (the prompt's default); `''` = material left open. */
  material: string;
  thicknessMm: number;
  /** The same default thickness in drawing units. */
  thickness: number;
  /** Panels listed with their own thickness from the drawing (e.g. Box Maker plates). */
  ownThicknessCount: number;
  /** A thickness is missing or the stock prompt offers a material for unlabelled panels. */
  needsStockInput: boolean;
  /** Interactive CUTLIST omitted unconfirmed stock on at least one nested part. */
  openNestedStock?: boolean;
  /** The different thicknesses of the listed panels in mm, thinnest first (a 3 mm and a 6 mm box give [3, 6]). */
  thicknessesMm: number[];
  /** Panels of another own thickness that did not get the chosen material (only when the panels' own thicknesses differ). */
  otherThicknessCount: number;
}

export interface CutListOptions {
  /** Default material for panels without their own cutListMeta.material. */
  material?: string;
  /** Only interactive CUTLIST distinguishes a suggestion from stock the user chose. */
  commandStock?: 'suggestion' | 'material' | 'stock';
  /** Default panel thickness in DOCUMENT units for panels without their own cutListMeta.thickness. */
  thickness?: number;
}

/** Default cut-list stock: 18 mm (or 3/4") plywood. */
export function getDefaultCutListStock(units: CadDocument['settings']['units']): { material: string; thickness: number } {
  const thickness = units === 'in' ? 0.75 : units === 'ft' ? 0.0625 : units === 'cm' ? 1.8 : units === 'm' ? 0.018 : 18;
  return { material: 'Plywood', thickness };
}

interface CutContour {
  ent: CadEntity;
  ring: Point2D[];
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function circleRing(cx: number, cy: number, r: number, n = 32): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    out.push(pt(cx + r * Math.cos(a), cy + r * Math.sin(a)));
  }
  return out;
}

function contourOf(e: CadEntity): CutContour | null {
  let ring: Point2D[] | null = null;
  // Same rule as the CAM contour tree: closed or touching-ends, 2 bulged vertices (a round disc) count too
  if (
    e.type === 'polyline' &&
    e.vertices.length >= 2 &&
    (e.closed || Math.hypot(e.vertices[0].x - e.vertices[e.vertices.length - 1].x, e.vertices[0].y - e.vertices[e.vertices.length - 1].y) < 1e-3)
  )
    ring = samplePolyline(e.vertices, true);
  else if (e.type === 'circle' && e.radius > 0) ring = circleRing(e.center.x, e.center.y, e.radius);
  else if (
    e.type === 'ellipse' &&
    (e.startAngle === undefined ||
      e.endAngle === undefined ||
      Math.abs(e.endAngle - e.startAngle) < 1e-6 ||
      Math.abs(Math.abs(e.endAngle - e.startAngle) - Math.PI * 2) < 1e-3)
  )
    ring = sampleEllipse(e, 48);
  else if (e.type === 'spline' && e.closed && e.points.length >= 3) ring = sampleSplineEntity(e, 256);
  if (!ring || ring.length < 3 || !(Math.abs(polygonArea(ring)) > 0)) return null;
  const bb = bboxFromPoints(ring);
  return { ent: e, ring, area: Math.abs(exactLoopMeasure(null, ring, e, true).signedArea), minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
}

function isOpenOutline(e: CadEntity): boolean {
  if (e.type === 'line' || e.type === 'arc') return true;
  if (e.type === 'ellipse') return !contourOf(e);
  if (e.type === 'polyline') return !e.closed && e.vertices.length >= 2;
  if (e.type === 'spline') return !e.closed;
  return false;
}

// Resolve the complete sheet once, before filtering the selection. This preserves order, adjacent
// labels and archived names even if the user picks just one contour or changes the stock.
const splitOrderCache = new WeakMap<CadDocument, Map<string, { index: number; name: string }>>();
function splitOrder(doc: CadDocument) {
  const cached = splitOrderCache.get(doc);
  if (cached) return cached;
  const order = new Map<string, { index: number; name: string }>();
  const { parts } = analyzeSplitParts(doc, createDefaultSplitProfile());
  for (const part of parts) {
    const entry = { index: part.index, name: part.parsed.partName.trim() };
    for (const id of part.entityIds) order.set(id, entry);
  }
  splitOrderCache.set(doc, order);
  return order;
}

// Matching dimensions alone would combine mirror parts or panels drilled at different positions.
function panelShapeKey(panel: CutContour, holes: CutContour[], toMm: number): string {
  const local = (p: Point2D) => ({ x: (p.x - panel.minX) * toMm, y: (p.y - panel.minY) * toMm });
  const key = ({ ent, ring }: CutContour) => {
    if (ent.type === 'polyline') {
      const vertices = ent.vertices.map(v => ({ ...local(v), bulge: v.bulge }));
      return polylineGeometryKey({ ...ent, vertices }, 1e-6, true);
    }
    return ent.type + ':' + ring.map(p => {
      const { x, y } = local(p);
      return Math.round(x * 1e6) + ',' + Math.round(y * 1e6);
    }).join('|');
  };
  return [key(panel), ...holes.map(key).sort()].join(';');
}

/**
 * FR-041: Compute woodworking panel dimensions in the local grain-aligned coordinate frame (OBB)
 * so rotated boards report exact true length (along grain) & width (across grain).
 * Closed contours nested inside another closed contour are treated as cut-outs (holes) of that panel,
 * an island inside a hole is a panel again (even-odd nesting).
 */
export function generateWoodworkingCutList(
  doc: CadDocument,
  entityIds?: readonly string[],
  opts: CutListOptions = {},
): CutListReport {
  // The whole drawing after NEST › Apply: a packed copy of a plate that is still in the drawing is the same plate, so it
  // is not listed twice (as the nesting window leaves the copies out). Sheet frames are never plates. Copies whose
  // originals were deleted are the plates now and stay in the list.
  const allIds = new Set(doc.entities.map((e) => e.id));
  const isRepeat = (e: CadEntity) =>
    !!e.nestCopy && (e.nestCopy.role === 'sheet' || (e.nestCopy.sourceIds ?? []).some((id) => allIds.has(id)));
  const idSet = entityIds
    ? new Set(entityIds)
    : doc.entities.some(isRepeat) ? new Set(doc.entities.filter((e) => !isRepeat(e)).map((e) => e.id)) : null;
  const toMm =
    doc.settings.units === 'm' ? 1000 : doc.settings.units === 'cm' ? 10 : doc.settings.units === 'in' ? 25.4 : doc.settings.units === 'ft' ? 304.8 : 1;
  const stock = getDefaultCutListStock(doc.settings.units);

  // Part / hole classification is the CAM contour tree itself (same eligibility, containment and depth as the
  // kerf step and the G-code), always against the WHOLE drawing, so selecting just a cut-out never lists it as a panel.
  const tree = getSingleEntityContourTree(doc);
  const contours: CutContour[] = [];
  const metaOnly: CadEntity[] = [];
  const skippedOpenIds: string[] = [];
  for (const e of doc.entities) {
    if (tree.has(e.id)) {
      const c = contourOf(e);
      contours.push(c ?? { ent: e, ring: [], area: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 });
      continue;
    }
    if (!isCamPartCandidate(doc, e)) continue;
    if (idSet && !idSet.has(e.id)) continue;
    if (e.cutListMeta) metaOnly.push(e);
    else if (isOpenOutline(e)) skippedOpenIds.push(e.id);
  }
  const byEntId = new Map(contours.map((c) => [c.ent.id, c]));
  const holesByPanel = new Map<string, CutContour[]>();
  const panelEntities = new Set<CadEntity>(metaOnly);
  for (const c of contours) {
    const { depth, parent } = tree.get(c.ent.id)!;
    if (depth % 2 === 0) {
      if (!idSet || idSet.has(c.ent.id)) panelEntities.add(c.ent);
    } else if (parent) {
      const holes = holesByPanel.get(parent) ?? [];
      holes.push(c);
      holesByPanel.set(parent, holes);
    }
  }

  // Panels that know their own thickness (Box Maker plates) never get the 18 mm stock silently: when every listed panel
  // has one, the default is that thickness (the most common) and the material stays open unless the user names one.
  const ownThickness = [...panelEntities].map((e) => e.cutListMeta?.thickness).filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0);
  const allOwn = panelEntities.size > 0 && ownThickness.length === panelEntities.size;
  const commonThickness = (() => {
    const n = new Map<number, number>();
    for (const t of ownThickness) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  })();
  const defaultMaterial = opts.material !== undefined ? opts.material.trim() : allOwn && ![...panelEntities].some((e) => e.cutListMeta?.material?.trim()) ? '' : stock.material;
  const defaultThickness = opts.thickness !== undefined && Number.isFinite(opts.thickness) && opts.thickness > 0
    ? opts.thickness
    : allOwn && commonThickness !== undefined ? commonThickness : stock.thickness;
  // When the panels' own thicknesses differ (a 6 mm birch box and a 3 mm MDF box), the chosen material belongs to the
  // chosen thickness: "Birch 6" names the 6 mm panels, so the 3 mm panels keep their material open instead of "Birch".
  const mixedOwn = new Set(ownThickness.map((t) => Number(t.toPrecision(6)))).size >= 2;
  const otherThickness = (meta: NonNullable<CadEntity['cutListMeta']>) =>
    mixedOwn && typeof meta.thickness === 'number' && Math.abs(meta.thickness - defaultThickness) > Math.max(1e-9, defaultThickness * 1e-6);
  let otherThicknessCount = 0;
  let needsStockInput = !allOwn;
  let openNestedStock = false;
  const rowMaterial = (meta: NonNullable<CadEntity['cutListMeta']>): string => {
    if (!defaultMaterial) return '';
    needsStockInput = true;
    if (!otherThickness(meta)) return defaultMaterial;
    otherThicknessCount++;
    return '';
  };

  // Every closed panel (polyline, circle, ellipse, closed spline) is measured in the grain frame from its outline
  const order = panelEntities.size ? splitOrder(doc) : new Map<string, { index: number; name: string }>();
  const rank = (e: CadEntity) => order.get(e.id)?.index ?? Infinity;
  const rows: CutListRow[] = [];
  const groups = new Map<string, CutListRow>();
  let totalAreaM2 = 0;
  let holeCount = 0;
  let idx = 1;
  for (const e of doc.entities.filter(e => panelEntities.has(e)).sort((a, b) => rank(a) - rank(b))) {
    const panel = byEntId.get(e.id);
    const meta = e.cutListMeta ?? {};
    const grainDeg = meta.grainAngleDeg ?? 0;
    let lengthMm: number, widthMm: number;
    if (!panel?.ring.length && (e.type === 'line' || e.type === 'arc' || e.type === 'polyline' || e.type === 'ellipse')) {
      // Open stock has a path length, independent of its rotation. Each surviving
      // piece is needed once per copy of the original. Never bill the removed gap.
      const start = e.type === 'ellipse' ? e.startAngle ?? 0 : 0;
      lengthMm = toMm * (e.type === 'line' ? dist(e.p1, e.p2)
        : e.type === 'arc' ? arcLength(e)
        : e.type === 'polyline' ? polylineExactLength(e.vertices, e.closed)
        : ellipticalArcLength(e.rx, e.ry, start, start + ellipseArcSweep(start, e.endAngle ?? 2 * Math.PI)));
      widthMm = 0;
    } else {
      const size = panelSize(e, panel?.ring) ?? bboxSize(entityBBox(e, doc));
      lengthMm = size.width * toMm;
      widthMm = size.height * toMm;
    }

    if (lengthMm < 1e-3 && widthMm < 1e-3) continue;
    const qty = Math.max(1, Math.floor(meta.quantity ?? 1));
    const thicknessMm = Number(((meta.thickness ?? defaultThickness) * toMm).toFixed(2));
    const length = Number(lengthMm.toFixed(2));
    const width = Number(widthMm.toFixed(2));
    const kerfMm = typeof meta.kerf === 'number' && Number.isFinite(meta.kerf) && meta.kerf > 0 ? meta.kerf * toMm : 0;
    const finished = kerfMm > 0 && lengthMm > kerfMm && widthMm > kerfMm
      ? { finishedLength: Number((lengthMm - kerfMm).toFixed(2)), finishedWidth: Number((widthMm - kerfMm).toFixed(2)), kerfMm: Number(kerfMm.toFixed(3)), exactMm: { length: lengthMm, width: widthMm, kerf: kerfMm } }
      : {};
    const holes = holesByPanel.get(e.id) ?? [];
    const netMm2 = panel ? Math.max(0, panel.area - holes.reduce((sum, h) => sum + h.area, 0)) * toMm ** 2 : 0;
    const areaM2 = netMm2 * qty / 1e6;
    totalAreaM2 += areaM2;
    holeCount += holes.length * qty;
    const partName = meta.partName?.trim() || e.nestCopy?.partName || order.get(e.id)?.name || `Panel ${idx++}`;
    // Nesting can group parts by layer. That label is not a stock specification.
    const nested = opts.commandStock !== undefined && e.nestCopy?.role === 'part';
    const thicknessOpen = nested && opts.commandStock !== 'stock' && meta.thickness == null;
    const groupMaterial = nested ? undefined : e.nestCopy?.material;
    const material = meta.material?.trim() ? meta.material
      : nested && opts.commandStock === 'suggestion' ? '' : groupMaterial ?? rowMaterial(meta);
    if (!meta.material?.trim() && (nested || groupMaterial !== undefined)) needsStockInput = true;
    const open = nested && (!material || thicknessOpen);
    if (open) openNestedStock = true;
    const group = panel && JSON.stringify([partName, material, thicknessOpen ? null : meta.thickness ?? defaultThickness,
      open ? e.nestCopy?.material : undefined,
      meta.grainAngleDeg, kerfMm, panelShapeKey(panel, holes, toMm)]);
    const previous = group && groups.get(group);
    if (previous) {
      previous.quantity += qty;
      previous.areaM2 += areaM2;
      continue;
    }
    const row: CutListRow = {
      entityId: e.id,
      partName,
      material,
      thicknessMm,
      ...(thicknessOpen ? { thicknessOpen: true } : {}),
      length,
      width,
      ...finished,
      grainAngleDeg: grainDeg,
      grainFixed: typeof meta.grainAngleDeg === 'number' && Number.isFinite(meta.grainAngleDeg),
      quantity: qty,
      areaM2,
      holeCount: holes.length,
    };
    if (group) groups.set(group, row);
    rows.push(row);
  }
  for (const row of rows) row.areaM2 = Number(row.areaM2.toFixed(4));

  const header = ['Part', 'Material', 'Thickness (mm)', 'Length Along Grain (mm)', 'Width Across Grain (mm)', 'Grain (deg)', 'Qty', 'Holes', 'Area (m2)'];
  const csvLines = [
    header.join(','),
    ...rows.map((r) =>
      [r.partName, r.material, r.thicknessOpen ? '' : r.thicknessMm, r.length, r.width, r.grainAngleDeg, r.quantity, r.holeCount, r.areaM2]
        .map(csvSafeCell)
        .join(','),
    ),
  ];

  return {
    rows,
    panelCount: panelEntities.size,
    totalParts: rows.reduce((s, r) => s + r.quantity, 0),
    totalAreaM2: Number(totalAreaM2.toFixed(4)),
    csv: csvLines.join('\r\n'),
    holeCount,
    skippedOpenIds,
    material: defaultMaterial,
    thicknessMm: Number((defaultThickness * toMm).toFixed(2)),
    thickness: defaultThickness,
    ownThicknessCount: ownThickness.length,
    needsStockInput,
    ...(openNestedStock ? { openNestedStock } : {}),
    thicknessesMm: [...new Set(rows.map((r) => r.thicknessMm))].sort((a, b) => a - b),
    otherThicknessCount,
  };
}

/**
 * The cut list as the user sees it (table and CSV), in the UI language: names, material ("" = left open), thickness,
 * size along / across the grain, grain ("—" = none), quantity, holes and area. A panel whose outline already holds the
 * kerf (Box Maker) shows its finished size and its cut size in separate columns, so the kerf is added only once.
 */
function cutListCells(
  report: CutListReport,
  doc: CadDocument,
  language: AppLanguage,
  decimalComma = decimalMarkForLang(language) === ',',
): { header: string[]; rows: string[][]; title: string } {
  const inch = doc.settings.units === 'in' || doc.settings.units === 'ft';
  const lu = inch ? 'in' : 'mm';
  const au = inch ? 'ft²' : 'm²';
  const comma = decimalComma;
  const dec = inch ? 3 : Math.max(0, Math.min(2, doc.settings.precision ?? 1));
  // Never round a kerf away: 252.15 stays 252.15 even at one decimal, so the cut size never reads like the finished one.
  const kerfDec = inch ? 4 : 2;
  const withKerf = report.rows.some((r) => r.kerfMm !== undefined);
  const displayNumber = (n: number) => comma ? String(n).replace('.', ',') : String(n);
  const displayArea = (m2: number) => displayNumber(inch ? Number((m2 * 10.7639).toFixed(2)) : m2);
  const len = (mm: number, d = dec) => displayNumber(Number((inch ? mm / 25.4 : mm).toFixed(d)));
  const t = (text: string) => trUi(text, language, 'cutListTable');
  const tf = (text: string, vars: Record<string, string | number>) => trFmt(text, vars, language, 'cutListTable');
  const header = [
    t('Part'),
    t('Material'),
    tf('Thk ({unit})', { unit: lu }),
    ...(withKerf
      ? [tf('Finished length ({unit})', { unit: lu }), tf('Finished width ({unit})', { unit: lu }), tf('Cut length ({unit})', { unit: lu }), tf('Cut width ({unit})', { unit: lu })]
      : [tf('Length ({unit})', { unit: lu }), tf('Width ({unit})', { unit: lu })]),
    t('Grain'),
    t('Qty'),
    t('Holes'),
    au,
  ];
  const rows = report.rows.map((r) => [
    r.partName,
    r.material,
    r.thicknessOpen ? '' : len(r.thicknessMm),
    ...(withKerf
      ? r.exactMm
        ? [len(r.exactMm.length - r.exactMm.kerf, kerfDec), len(r.exactMm.width - r.exactMm.kerf, kerfDec), len(r.exactMm.length, kerfDec), len(r.exactMm.width, kerfDec)]
        : [len(r.finishedLength ?? r.length, kerfDec), len(r.finishedWidth ?? r.width, kerfDec), len(r.length, kerfDec), len(r.width, kerfDec)]
      : [len(r.length), len(r.width)]),
    r.grainFixed ? `${displayNumber(r.grainAngleDeg)}°` : '—',
    String(r.quantity),
    String(r.holeCount),
    displayArea(r.areaM2),
  ]);
  const kerfs = [...new Set(report.rows.map((r) => r.exactMm?.kerf ?? r.kerfMm).filter((k): k is number => k !== undefined).map((k) => Number(k.toFixed(6))))];
  // The title names what the rows hold: one material only when every row has it, and every thickness (3 / 6 mm).
  const materials = [...new Set(report.rows.map((r) => r.material))];
  const thicknesses = report.thicknessesMm.length > 0 ? report.thicknessesMm : [report.thicknessMm];
  const stock = report.rows.some(r => r.thicknessOpen) ? ''
    : [materials.length === 1 ? materials[0] : '', `${thicknesses.map((mm) => len(mm)).join(' / ')} ${lu}`].filter(Boolean).join(' ');
  const parts = report.totalParts === 1 ? t('1 part') : tf('{count} parts', { count: report.totalParts });
  const kerfNote = kerfs.length === 1 ? ` · ${tf('cut size = finished size + kerf {kerf} {unit}', { kerf: len(kerfs[0], inch ? 4 : 3), unit: lu })}` : '';
  return { header, rows, title: `${t('Cut list')}${stock ? ' — ' + stock : ''} · ${parts} · ${t('Net area')} ${displayArea(report.totalAreaM2)} ${au}${kerfNote}` };
}

export function cutListToTableEntity(report: CutListReport, doc: CadDocument, position: Point2D, language: AppLanguage = 'en'): TableEntity {
  const h = doc.settings.textHeight || 10;
  const { header, rows, title } = cutListCells(report, doc, language);
  const cells = [header, ...rows];
  const minWidths = header.length > 9 ? [12, 10, 6, 9, 9, 9, 9, 6, 5, 6, 7] : [12, 10, 6, 8, 8, 6, 5, 6, 7];
  const colWidths = minWidths.map(w => w * h);
  for (const row of cells) {
    row.forEach((value, i) => {
      colWidths[i] = Math.max(colWidths[i], labelTextWidth(value, h, row === header) + h);
    });
  }
  return {
    ...makeBaseProps(doc),
    type: 'table',
    layer: resolveLayerName(doc.layers, CUT_LIST_LAYER),
    title,
    position: { ...position },
    rows: cells.length,
    cols: header.length,
    colWidths,
    rowHeights: cells.map(() => h * 2),
    cells,
    textHeight: h,
  };
}

/**
 * The cut list as a CSV file that opens right in Excel in the UI language: UTF-8 with BOM (so ø, ü, ° and m² survive),
 * `;` between columns and decimal commas where the language writes decimals with a comma (da, de …), `,` and points
 * otherwise. Same columns and numbers as the table. `report.csv` (scripts, MCP) keeps its own fixed format.
 */
export function cutListToExcelCsv(
  report: CutListReport,
  doc: CadDocument,
  language: AppLanguage = 'en',
  format: ExcelCsvFormat | 'semicolon-local' = excelCsvFormatOfLang(language),
): string {
  const local = format === 'semicolon-local';
  const { header, rows, title } = cutListCells(report, doc, language, local ? undefined : format === 'semicolon');
  return excelCsv([[title], header, ...rows], local ? 'semicolon' : format);
}

/**
 * The placed cut-list table (as the user may have edited it) as the same Excel CSV, with the headers in the language
 * it was made in. The numbers get the decimal mark of `format` (12.5 becomes 12,5 for ';').
 */
export function cutListTableToExcelCsv(table: TableEntity, format?: ExcelCsvFormat): string {
  const lang = (table.cutList?.language ?? 'en') as AppLanguage;
  const f = format ?? excelCsvFormatOfLang(lang);
  const want = f === 'semicolon' ? ',' : '.';
  const num = (c: string) => {
    const m = /^(-?\d+)[.,](\d+)(°?)$/.exec(c.trim());
    return m ? `${m[1]}${want}${m[2]}${m[3]}` : c;
  };
  // Convert the measurements in the title too, without touching part names or material codes.
  const title = table.title?.replace(/(\d+)[.,](\d+)(?= (?:\/ |mm\b|in\b|m²|ft²))/g, `$1${want}$2`);
  return excelCsv([...(title ? [[title]] : []), ...table.cells.map((row) => row.map((cell, i) => i < 2 ? cell : num(cell)))], f);
}

/**
 * How a CSV opens right in Excel: ';' with decimal commas (Excel in Danish, German and other decimal-comma languages)
 * or ',' with decimal points (Excel in English). Excel reads a file with the list separator and decimal mark of the
 * PC, so "12.5" in a Danish Excel can become a date.
 */
export type ExcelCsvFormat = 'semicolon' | 'comma';

const excelCsvFormatOfLang = (lang: AppLanguage): ExcelCsvFormat => (csvDelimiterForLang(lang) === ';' ? 'semicolon' : 'comma');

function localeUsesDecimalComma(locale: string): boolean {
  try {
    return new Intl.NumberFormat(locale).format(1.5).includes(',');
  } catch {
    return false;
  }
}

/** The languages of the browser and the PC that number formats follow (empty outside a browser). */
export function browserNumberLocales(): string[] {
  const out: string[] = [];
  if (typeof navigator !== 'undefined') out.push(...(navigator.languages ?? []), navigator.language);
  try {
    out.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    /* no Intl locale */
  }
  return [...new Set(out.filter((l): l is string => typeof l === 'string' && l.length > 0))];
}

/**
 * The format a saved cut list gets: ';' and decimal commas when the app's language or the browser's / PC's language
 * writes a decimal comma (a Danish user with the app in English gets a file that opens right), else ',' and points.
 */
export function excelCsvFormatFor(language: AppLanguage, systemLocales: readonly string[] = browserNumberLocales()): ExcelCsvFormat {
  return excelCsvFormatOfLang(language) === 'semicolon' || systemLocales.some(localeUsesDecimalComma) ? 'semicolon' : 'comma';
}

export const otherExcelCsvFormat = (f: ExcelCsvFormat): ExcelCsvFormat => (f === 'semicolon' ? 'comma' : 'semicolon');

function excelCsv(lines: readonly (readonly string[])[], format: ExcelCsvFormat): string {
  const sep = format === 'semicolon' ? ';' : ',';
  const cell = (v: string) => {
    let c = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(c) && !/^-?\d/.test(c)) c = `'${c}`;
    return c.includes(sep) || /["\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c;
  };
  return '\uFEFF' + lines.map((r) => r.map(cell).join(sep)).join('\r\n') + '\r\n';
}

/** File name for the cut list CSV: plain letters, digits, spaces and dashes only. */
export function cutListCsvFileName(doc: CadDocument, language: AppLanguage = 'en'): string {
  const base = (doc.name || 'drawing').replace(/\.[a-z0-9]{2,4}$/i, '');
  const word = trUi('Cut list', language, 'cutListTable');
  return `${`${base} ${word}`.replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'cut list'}.csv`;
}

// ============================================================================
// FR-042: Smart 2D Architectural Walls, Auto-Openings & Room Area Tags
// ============================================================================

/** Dedicated layers so smart annotation never lands on layer 0 (created on demand). */
export const ROOM_TAG_LAYER = 'A-ROOM';
export const WIRE_LAYER = 'E-WIRE';

/** Return `layers` with `name` appended when missing (case-insensitive), otherwise the same array. */
export function ensureNamedLayer(layers: readonly Layer[], name: string, color: string): Layer[] {
  if (layers.some((l) => l.name.toLowerCase() === name.toLowerCase())) return layers as Layer[];
  return [
    ...layers,
    { name, color, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
  ];
}

function resolveLayerName(layers: readonly Layer[], name: string): string {
  return layers.find((l) => l.name.toLowerCase() === name.toLowerCase())?.name ?? name;
}

let startLayerNames: ReadonlySet<string> | undefined;
/** Layers a new drawing or a blank template starts with (0, TEXT, A-WALL …), upper-case: being current says nothing about wires. */
function startLayers(): ReadonlySet<string> {
  startLayerNames ??= new Set(BLANK_DRAWING_TEMPLATES.flatMap((t) => createTemplateDocument(t.id).layers.map((l) => l.name.toUpperCase())));
  return startLayerNames;
}

/** Why new wires go where they go: on the current layer, or on E-WIRE and why not the current one. */
export type WireLayerReason = 'current' | 'wireLayer' | 'startLayer' | 'hidden' | 'locked';

/**
 * el-numre-01 (fund 3): the layer new wires and their numbers go on. The current layer is the user's own choice for
 * wires when the user made it (it is not one a new drawing or template starts with, such as 0 or A-WALL) and wires
 * drawn on it can be seen and edited. Otherwise E-WIRE, so a wire never lands on 0 by accident.
 */
export function wireLayerFor(doc: Pick<CadDocument, 'layers' | 'currentLayer'>): { layer: string; why: WireLayerReason; current: string } {
  const cur = doc.layers.find((l) => l.name.toLowerCase() === (doc.currentLayer || '0').toLowerCase());
  const current = cur?.name ?? (doc.currentLayer || '0');
  const eWire = { layer: resolveLayerName(doc.layers, WIRE_LAYER), current };
  if (!cur) return { ...eWire, why: 'startLayer' };
  if (cur.name.toUpperCase() === WIRE_LAYER) return { ...eWire, why: 'wireLayer' };
  if (startLayers().has(cur.name.toUpperCase())) return { ...eWire, why: 'startLayer' };
  if (!cur.visible || cur.frozen) return { ...eWire, why: 'hidden' };
  if (cur.locked) return { ...eWire, why: 'locked' };
  return { layer: cur.name, why: 'current', current };
}

interface OpeningSpan {
  /** Distance along the segment (from its start point) of the opening centre */
  center: number;
  width: number;
  /** World point of the opening centre on the block's wall line */
  centerPt: Point2D;
}

/**
 * Local (block-space) left/right extremes of a door/window on its wall line. Uses the block's
 * own extents so the hole is centred on the door (jamb to jamb), never on the hinge/insertion point.
 */
function blockWallLineEndpoints(ins: InsertEntity, doc: CadDocument): { l: Point2D; r: Point2D } | null {
  const blk = doc.blocks[ins.blockName];
  if (!blk || blk.entities.length === 0) return null;
  const lb = computeBlockLocalBounds(blk);
  if (!Number.isFinite(lb.minX) || !Number.isFinite(lb.maxX) || lb.maxX - lb.minX < 1e-9) return null;
  const bx = blk.basePoint?.x ?? 0;
  const cy = blk.wallCenterY ?? builtInWallCenterY(blk.name, lb) ?? blk.basePoint?.y ?? 0;
  return { l: pt(bx + lb.minX, cy), r: pt(bx + lb.maxX, cy) };
}

let builtInWallCentres: Map<string, Array<{ cy: number; minX: number; maxX: number; minY: number; maxY: number }>> | null = null;

/** Legacy extents for pre-fix DXF files whose WINDOW-120 block was drawn 0..20 instead of -10..10. */
const LEGACY_BUILT_IN_WALL_CENTRES: Record<string, { cy: number; minX: number; maxX: number; minY: number; maxY: number }> = {
  'WINDOW-120': { cy: 10, minX: 0, maxX: 120, minY: 0, maxY: 20 },
};

/**
 * Wall centre line of a built-in door/window by block name (DXF does not keep `wallCenterY`, e.g.
 * WINDOW-120) — only when the block is really that symbol (same extents), never an unrelated block that
 * happens to share the name.
 */
function builtInWallCenterY(name: string, lb: { minX: number; maxX: number; minY: number; maxY: number }): number | undefined {
  if (!builtInWallCentres) {
    builtInWallCentres = new Map();
    for (const s of getAllBuiltInSymbols()) {
      if (s.block.wallCenterY === undefined) continue;
      const b = computeBlockLocalBounds(s.block);
      const key = s.block.name.toUpperCase();
      const entry = { cy: s.block.wallCenterY, minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY };
      const legacy = LEGACY_BUILT_IN_WALL_CENTRES[key];
      builtInWallCentres.set(key, legacy ? [entry, legacy] : [entry]);
    }
  }
  const refs = builtInWallCentres.get(name.replace(/_\d+$/, '').toUpperCase());
  if (!refs) return undefined;
  for (const ref of refs) {
    const tol = 1e-6 * Math.max(1, ref.maxX - ref.minX, ref.maxY - ref.minY);
    const same =
      Math.abs(lb.minX - ref.minX) <= tol && Math.abs(lb.maxX - ref.maxX) <= tol && Math.abs(lb.minY - ref.minY) <= tol && Math.abs(lb.maxY - ref.maxY) <= tol;
    if (same) return ref.cy;
  }
  return undefined;
}

function computeOpeningSpan(ins: InsertEntity, doc: CadDocument, a: Point2D, b: Point2D): OpeningSpan | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  const ux = dx / len;
  const uy = dy / len;
  const blk = doc.blocks[ins.blockName];
  const ends = blockWallLineEndpoints(ins, doc);
  if (!blk || !ends) {
    const s = (ins.position.x - a.x) * ux + (ins.position.y - a.y) * uy;
    return { center: s, width: Math.max(10, bboxSize(entityBBox(ins, doc)).width), centerPt: { ...ins.position } };
  }
  const p1 = transformLocalBlockPoint(ends.l, blk, ins, doc);
  const p2 = transformLocalBlockPoint(ends.r, blk, ins, doc);
  const s1 = (p1.x - a.x) * ux + (p1.y - a.y) * uy;
  const s2 = (p2.x - a.x) * ux + (p2.y - a.y) * uy;
  return {
    center: (s1 + s2) / 2,
    width: Math.abs(s2 - s1),
    centerPt: pt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2),
  };
}

function normAngle(a: number): number {
  const t = a % (Math.PI * 2);
  return t < 0 ? t + Math.PI * 2 : t;
}

function angleDelta(a: number, b: number): number {
  const d = Math.abs(normAngle(a) - normAngle(b));
  return Math.min(d, Math.PI * 2 - d);
}

/**
 * Rotate `ins` parallel to segment a->b (keeping its current facing, i.e. which way the door
 * swings) and translate it so the centre of its wall line lands on `target`.
 */
function alignInsertOnLine(ins: InsertEntity, doc: CadDocument, a: Point2D, b: Point2D, target: Point2D): InsertEntity {
  const segAngle = angleBetweenPoints(a, b);
  const extra = ins.dynamicValues?.extraRotation ?? 0;
  const current = (ins.rotation || 0) + extra;
  const raw = (angleDelta(current, segAngle) <= angleDelta(current, segAngle + Math.PI) ? segAngle : segAngle + Math.PI) - extra;
  const TAU = Math.PI * 2;
  let rotation = ((raw % TAU) + TAU) % TAU;
  if (TAU - rotation < 1e-12) rotation = 0;
  const blk = doc.blocks[ins.blockName];
  const ends = blockWallLineEndpoints(ins, doc);
  if (!blk || !ends) return { ...ins, rotation, position: { ...target } };
  const probe: InsertEntity = { ...ins, rotation, position: pt(0, 0) };
  const p1 = transformLocalBlockPoint(ends.l, blk, probe, doc);
  const p2 = transformLocalBlockPoint(ends.r, blk, probe, doc);
  const off = pt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
  return { ...ins, rotation, position: pt(target.x - off.x, target.y - off.y) };
}

/** Centre of a door/window's own wall line (jamb to jamb) — not its insertion (hinge) point. */
export function currentOpeningCenter(ins: InsertEntity, doc: CadDocument): Point2D {
  const blk = doc.blocks[ins.blockName];
  const ends = blockWallLineEndpoints(ins, doc);
  if (!blk || !ends) return { ...ins.position };
  const p1 = transformLocalBlockPoint(ends.l, blk, ins, doc);
  const p2 = transformLocalBlockPoint(ends.r, blk, ins, doc);
  return pt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
}

/**
 * Straight, corner-free part of MLINE segment `seg` along its reference line (offsets from points[seg]):
 * an opening must stay between these on BOTH faces (never eat a corner or run past a wall end).
 */
function mlineClearRange(wall: MLineEntity, outlines: { left: Point2D[]; right: Point2D[] }, seg: number): { from: number; to: number } | null {
  const a = wall.points[seg];
  const j = (seg + 1) % wall.points.length;
  const b = wall.points[j];
  const { left, right } = outlines;
  if (!a || !b || !left[seg] || !right[seg] || !left[j] || !right[j]) return null;
  const len = dist(a, b);
  if (len < 1e-12) return null;
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const along = (p: Point2D) => (p.x - a.x) * ux + (p.y - a.y) * uy;
  return { from: Math.max(along(left[seg]), along(right[seg])), to: Math.min(along(left[j]), along(right[j])) };
}

/**
 * FR-042: Align a door/window INSERT to an MLINE wall segment and cut an automatic opening: the leg the
 * user clicked (`pickPt`), else the leg nearest the door. The opening is centred on the door/window itself
 * (jamb to jamb), not on its insertion (hinge) point.
 */
export function insertSmartWallOpening(
  doc: CadDocument,
  wallId: string,
  insertId: string,
  openingWidth?: number,
  pickPt?: Point2D,
  pickedSegment?: number,
): { doc: CadDocument; aligned: boolean; reason?: string } {
  const wall = doc.entities.find((e): e is MLineEntity => e.id === wallId && e.type === 'mline');
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  if (!wall || !ins || wall.points.length < 2) return { doc, aligned: false };
  if (isEntityLocked(ins, doc)) return { doc, aligned: false, reason: 'That door/window is on a locked layer — unlock it first.' };

  const probe = currentOpeningCenter(ins, doc);
  let bestSeg = -1, bestDist = Infinity;
  const segCount = wall.closed ? wall.points.length : wall.points.length - 1;
  const { left, right } = computeMLineOutlines(wall.points, wall.width, wall.justification, wall.closed);
  // Wall centre line of segment i (midway between the two faces — not the justification reference line)
  const centreOf = (i: number): [Point2D, Point2D] | null => {
    const j = (i + 1) % wall.points.length;
    const l0 = left[i], r0 = right[i], l1 = left[j], r1 = right[j];
    if (!l0 || !r0 || !l1 || !r1) return null;
    return [pt((l0.x + r0.x) / 2, (l0.y + r0.y) / 2), pt((l1.x + r1.x) / 2, (l1.y + r1.y) / 2)];
  };
  const segDist = (p: Point2D, a: Point2D, b: Point2D) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) return Infinity;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
  };
  for (let i = 0; i < segCount; i++) {
    if (pickedSegment !== undefined && i !== pickedSegment) continue;
    const c = centreOf(i);
    if (!c) continue;
    let d: number;
    if (pickPt) {
      // The leg whose visible face the user clicked (centre lines share the corner point at a mitre)
      const j = (i + 1) % wall.points.length;
      d = Math.min(segDist(pickPt, left[i], left[j]), segDist(pickPt, right[i], right[j]));
    } else {
      d = segDist(probe, c[0], c[1]);
    }
    if (d < bestDist) {
      bestDist = d; bestSeg = i;
    }
  }
  if (bestSeg < 0) return { doc, aligned: false };
  const centre = centreOf(bestSeg)!;
  const [ca, cb] = centre;
  const segLen = dist(ca, cb);
  const ux = (cb.x - ca.x) / segLen, uy = (cb.y - ca.y) / segLen;
  const sProbe = (probe.x - ca.x) * ux + (probe.y - ca.y) * uy;
  const target = pt(ca.x + ux * sProbe, ca.y + uy * sProbe);
  const alignedIns = alignInsertOnLine(ins, doc, ca, cb, target);
  // Openings are stored along the reference segment (points[i] -> points[i+1]); same direction, shifted origin
  const a = wall.points[bestSeg];
  const b = wall.points[(bestSeg + 1) % wall.points.length];
  const span = computeOpeningSpan(alignedIns, doc, a, b);
  if (!span) return { doc, aligned: false };
  // Both jambs must fit on the straight part of BOTH faces (never eat a corner or run past a wall end)
  const clear = mlineClearRange(wall, { left, right }, bestSeg);
  const eps = 1e-6 * Math.max(1, segLen);
  const s1 = span.center - span.width / 2;
  const s2 = span.center + span.width / 2;
  if (!clear || s1 < clear.from - eps || s2 > clear.to + eps) {
    return { doc, aligned: false, reason: 'The door/window is wider than the straight wall piece here (corner or wall end) — move it along the wall first.' };
  }
  const opening = {
    id: createId(),
    insertId: ins.id,
    segmentIndex: bestSeg,
    offsetAlong: span.center,
    width: openingWidth ?? span.width,
  };

  const entities = doc.entities.map((e) => {
    if (e.id === ins.id && e.type === 'insert') return alignedIns;
    if (e.id === wall.id && e.type === 'mline') {
      const filtered = (e.openings ?? []).filter((o) => o.insertId !== ins.id);
      return { ...e, openings: [...filtered, opening] };
    }
    // A door/window belongs to one wall: drop its opening from any other MLINE it was set into before
    if (e.type === 'mline' && e.openings?.some((o) => o.insertId === ins.id)) {
      return { ...e, openings: e.openings.filter((o) => o.insertId !== ins.id) };
    }
    return e;
  });

  return { doc: { ...doc, entities }, aligned: true };
}

/**
 * FR-042: Re-project openings when doors slide along a wall (MOVE / stretch / flip), and heal openings
 * when doors are deleted or detached. Uses wall-width-relative tolerance so every unit works identically.
 * A door moved/stretched partly past the straight wall piece (into a corner or past a wall end) keeps its
 * previous opening while that still overlaps the door (`blocked`), so the hole never wraps a corner and
 * moving the door back re-projects it. When the kept hole would no longer sit on the door (door moved
 * far into the corner, or the wall end dragged through the door) the opening is closed (`closedBlocked`).
 */
export function healSmartWallOpenings(
  doc: CadDocument,
  maxDetachmentMultiplier = 1.5,
): {
  doc: CadDocument;
  healedCount: number;
  reprojectedCount: number;
  blockedCount: number;
  blocked: Array<{ insertId: string; wallId: string }>;
  closedBlocked: number;
  /** openings closed because their (still existing) door was moved off the wall leg */
  detachedCount: number;
} {
  const insertMap = new Map<string, InsertEntity>();
  for (const e of doc.entities) if (e.type === 'insert') insertMap.set(e.id, e);
  let healedCount = 0;
  let reprojectedCount = 0;
  const blocked: Array<{ insertId: string; wallId: string }> = [];
  let closedBlocked = 0;
  let detachedCount = 0;

  const entities = doc.entities.map((e) => {
    if (e.type !== 'mline' || !e.openings || e.openings.length === 0) return e;
    const detachTol = Math.max(1e-3, e.width * maxDetachmentMultiplier);
    const nextOpenings: NonNullable<MLineEntity['openings']> = [];
    let changed = false;
    let outlines: { left: Point2D[]; right: Point2D[] } | null = null;
    for (const op of e.openings) {
      const ins = insertMap.get(op.insertId);
      const a = e.points[op.segmentIndex];
      const b = e.points[(op.segmentIndex + 1) % e.points.length];
      const span = ins && a && b ? computeOpeningSpan(ins, doc, a, b) : null;
      if (!ins || !a || !b || !span) {
        healedCount++;
        changed = true;
        continue;
      }
      const segLen = dist(a, b);
      const t = Math.max(0, Math.min(1, span.center / segLen));
      const proj = pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      if (dist(span.centerPt, proj) > detachTol) {
        healedCount++;
        detachedCount++;
        changed = true;
        continue;
      }
      outlines ??= computeMLineOutlines(e.points, e.width, e.justification, e.closed);
      const clear = mlineClearRange(e, outlines, op.segmentIndex);
      const eps = 1e-6 * Math.max(1, segLen);
      const spanMoved = Math.abs(span.center - op.offsetAlong) > 1e-4 || Math.abs(span.width - op.width) > 1e-4;
      // The wall itself changed (end/corner vertex dragged, wider wall): the hole must still fit its straight piece
      const keptOutOfRange = clear !== null && (op.offsetAlong - op.width / 2 < clear.from - eps || op.offsetAlong + op.width / 2 > clear.to + eps);
      if (spanMoved || keptOutOfRange) {
        if (clear && (span.center - span.width / 2 < clear.from - eps || span.center + span.width / 2 > clear.to + eps)) {
          const keptFits = op.offsetAlong - op.width / 2 >= clear.from - eps && op.offsetAlong + op.width / 2 <= clear.to + eps;
          const keptOnDoor = Math.abs(op.offsetAlong - span.center) < (op.width + span.width) / 2;
          if (keptFits && keptOnDoor) {
            blocked.push({ insertId: op.insertId, wallId: e.id });
            nextOpenings.push(op);
          } else {
            // the kept hole would sit beside the door (or off the wall): close it instead of a stray hole
            closedBlocked++;
            healedCount++;
            changed = true;
          }
          continue;
        }
        reprojectedCount++;
        changed = true;
        nextOpenings.push({ ...op, offsetAlong: span.center, width: span.width });
      } else {
        nextOpenings.push(op);
      }
    }
    return changed ? { ...e, openings: nextOpenings } : e;
  });
  const blockedCount = blocked.length;
  if (healedCount === 0 && reprojectedCount === 0) return { doc, healedCount, reprojectedCount, blockedCount, blocked, closedBlocked, detachedCount };
  return { doc: { ...doc, entities }, healedCount, reprojectedCount, blockedCount, blocked, closedBlocked, detachedCount };
}

interface StraightSeg {
  entityId: string;
  /** Vertex index for polylines (segment i -> i+1), -1 for LINE */
  index: number;
  a: Point2D;
  b: Point2D;
}

function copyEntityStyle(entity: CadEntity) {
  return {
    layer: entity.layer,
    color: entity.color,
    linetype: entity.linetype,
    lineweight: entity.lineweight,
    ltscale: entity.ltscale,
    visible: entity.visible,
    ...(entity.transparency !== undefined ? { transparency: entity.transparency } : {}),
    ...(entity.groupId !== undefined ? { groupId: entity.groupId } : {}),
    ...(entity.url !== undefined ? { url: entity.url } : {}),
    ...(entity.annotative !== undefined ? { annotative: entity.annotative } : {}),
  };
}

/** Merge normalized [u0, u1] cut intervals inside [0, 1] and return the complementary kept spans. */
function keptUnitSpans(cuts: Array<{ u0: number; u1: number }>, segLen: number): Array<[number, number]> {
  const clamped = cuts
    .map(({ u0, u1 }) => [Math.max(0, Math.min(1, Math.min(u0, u1))), Math.max(0, Math.min(1, Math.max(u0, u1)))] as [number, number])
    .filter(([a, b]) => b - a > 1e-9)
    .sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [a, b] of clamped) {
    if (merged.length > 0 && a <= merged[merged.length - 1][1] + 1e-7) {
      if (b > merged[merged.length - 1][1]) merged[merged.length - 1][1] = b;
    } else {
      merged.push([a, b]);
    }
  }
  const kept: Array<[number, number]> = [];
  let cur = 0;
  for (const [a, b] of merged) {
    if (a - cur > 1e-6 && (a - cur) * segLen > 1e-4) kept.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (1 - cur > 1e-6 && (1 - cur) * segLen > 1e-4) kept.push([cur, 1]);
  return kept;
}

/** Remove one or more normalized [u0, u1] spans from a LineEntity without coordinate-projection ambiguity. */
function removeLineSpans(line: LineEntity, cuts: Array<{ u0: number; u1: number }>): LineEntity[] {
  const segLen = dist(line.p1, line.p2);
  const style = copyEntityStyle(line);
  const pAt = (u: number) => ({
    x: line.p1.x + (line.p2.x - line.p1.x) * u,
    y: line.p1.y + (line.p2.y - line.p1.y) * u,
  });
  return keptUnitSpans(cuts, segLen).map(([a, b]) => ({
    ...style,
    id: createId(),
    type: 'line',
    p1: a <= 1e-6 ? { ...line.p1 } : pAt(a),
    p2: b >= 1 - 1e-6 ? { ...line.p2 } : pAt(b),
  }));
}

/**
 * Remove normalized [u0, u1] spans from specific straight segments of a PolylineEntity by exact segment
 * index, preserving untouched segments/arcs and non-collinear excursions even if the polyline revisits a vertex.
 */
function removePolylineSegmentSpans(
  pl: PolylineEntity,
  cuts: Array<{ segIndex: number; u0: number; u1: number }>,
): PolylineEntity[] {
  type PV = PolylineEntity['vertices'][number];
  const verts = pl.vertices;
  const n = verts.length;
  const segCount = pl.closed ? n : n - 1;
  if (n < 2 || segCount < 1) return [pl];
  const cutsBySeg = new Map<number, Array<{ u0: number; u1: number }>>();
  for (const c of cuts) {
    const list = cutsBySeg.get(c.segIndex);
    if (list) list.push({ u0: c.u0, u1: c.u1 });
    else cutsBySeg.set(c.segIndex, [{ u0: c.u0, u1: c.u1 }]);
  }
  const chains: Array<{ verts: PV[]; startsAtV0: boolean; endsAtV0: boolean }> = [];
  let cur: PV[] | null = null;
  let curStartsAtV0 = false;
  const flush = (endsAtV0: boolean) => {
    if (cur && cur.length >= 2) chains.push({ verts: cur, startsAtV0: curStartsAtV0, endsAtV0 });
    cur = null;
  };
  for (let i = 0; i < segCount; i++) {
    const vA = verts[i];
    const vB = verts[(i + 1) % n];
    const segCuts = cutsBySeg.get(i);
    if (!segCuts || segCuts.length === 0) {
      if (!cur) {
        cur = [{ ...vA }, { x: vB.x, y: vB.y }];
        curStartsAtV0 = i === 0;
      } else {
        cur[cur.length - 1] = { ...vA };
        cur.push({ x: vB.x, y: vB.y });
      }
      continue;
    }
    const segLen = Math.hypot(vB.x - vA.x, vB.y - vA.y);
    const kept = keptUnitSpans(segCuts, segLen);
    if (kept.length === 0) {
      flush(false);
      continue;
    }
    for (const [a, b] of kept) {
      const pStart: PV = a <= 1e-6 ? { x: vA.x, y: vA.y } : { x: vA.x + (vB.x - vA.x) * a, y: vA.y + (vB.y - vA.y) * a };
      const pEnd: PV = b >= 1 - 1e-6 ? { x: vB.x, y: vB.y } : { x: vA.x + (vB.x - vA.x) * b, y: vA.y + (vB.y - vA.y) * b };
      if (a <= 1e-6) {
        if (cur) {
          cur[cur.length - 1] = { x: vA.x, y: vA.y };
          cur.push(pEnd);
        } else {
          cur = [pStart, pEnd];
          curStartsAtV0 = i === 0;
        }
      } else {
        flush(false);
        cur = [pStart, pEnd];
        curStartsAtV0 = false;
      }
      if (b < 1 - 1e-6) flush(false);
    }
  }
  flush(Boolean(pl.closed && cur !== null));
  if (pl.closed && chains.length >= 2 && chains[chains.length - 1].endsAtV0 && chains[0].startsAtV0) {
    const last = chains.pop()!;
    const first = chains[0];
    chains[0] = {
      verts: [...last.verts.slice(0, -1), ...first.verts],
      startsAtV0: last.startsAtV0,
      endsAtV0: first.endsAtV0,
    };
  }
  const style = copyEntityStyle(pl);
  const widthProp = pl.width !== undefined ? { width: pl.width } : {};
  return chains.map((c) => ({
    ...style,
    ...widthProp,
    id: createId(),
    type: 'polyline',
    vertices: c.verts,
    closed: false,
  }));
}

function straightSegmentsOf(e: CadEntity): StraightSeg[] {
  if (e.type === 'line') return [{ entityId: e.id, index: -1, a: e.p1, b: e.p2 }];
  if (e.type !== 'polyline' || e.vertices.length < 2) return [];
  const out: StraightSeg[] = [];
  const n = e.vertices.length;
  const segs = e.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const v = e.vertices[i];
    if (v.bulge && Math.abs(v.bulge) > 1e-9) continue;
    const w = e.vertices[(i + 1) % n];
    out.push({ entityId: e.id, index: i, a: pt(v.x, v.y), b: pt(w.x, w.y) });
  }
  return out;
}

function nearestStraightSeg(e: CadEntity, p: Point2D): StraightSeg | null {
  let best: StraightSeg | null = null;
  let bestD = Infinity;
  for (const s of straightSegmentsOf(e)) {
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) continue;
    const t = Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2));
    const d = Math.hypot(s.a.x + t * dx - p.x, s.a.y + t * dy - p.y);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/** A LINE/PLINE wall opening recorded by its two jamb lines: a1/a2 on one face, b1/b2 on the other. */
interface LineWallOpening {
  a1: Point2D;
  b1: Point2D;
  a2: Point2D;
  b2: Point2D;
  /** Layer of the jambs (visible) — room-detection bridges go there, never on a hidden current layer. */
  layer: string;
}

/**
 * LINE/PLINE wall openings cut by WALLOPENING, found from the jamb lines it tagged (`wallJamb`), never
 * guessed from geometry — so furniture touching two walls or stray lines can never count as an opening,
 * and the opening still closes a room after its door was deleted. Copies (COPY/ARRAY) pair up by distance.
 */
function lineWallOpenings(doc: CadDocument): LineWallOpening[] {
  const maxSpan = 3000 / mmPerUnit(doc.settings.units);
  let groups: Map<string, LineEntity[]> | null = null;
  for (const e of doc.entities) {
    if (e.type !== 'line' || !e.wallJamb || !isEntityVisible(e, doc)) continue;
    groups ??= new Map();
    const list = groups.get(e.wallJamb);
    if (list) list.push(e);
    else groups.set(e.wallJamb, [e]);
  }
  const out: LineWallOpening[] = [];
  if (groups) for (const list of groups.values()) {
    const used = new Set<number>();
    for (let i = 0; i < list.length; i++) {
      if (used.has(i)) continue;
      const li = list[i];
      const lenI = dist(li.p1, li.p2);
      const vx = li.p2.x - li.p1.x, vy = li.p2.y - li.p1.y;
      let best = -1;
      let bestD = Infinity;
      for (let k = i + 1; k < list.length; k++) {
        if (used.has(k)) continue;
        const lk = list[k];
        const wx = lk.p2.x - lk.p1.x, wy = lk.p2.y - lk.p1.y;
        const lenK = Math.hypot(wx, wy);
        // Both jambs of one cut run square to the picked face (lengths differ when the other face is slightly angled)
        if (Math.abs(vx * wy - vy * wx) > 1e-6 * lenI * lenK) continue;
        // Partner jamb of the same opening: its ends lie on the same two wall faces, at most ~3 m away
        const q = dist(li.p1, lk.p1) <= dist(li.p1, lk.p2) ? lk.p1 : lk.p2;
        const along = Math.abs((q.x - li.p1.x) * vx + (q.y - li.p1.y) * vy) / Math.max(lenI, 1e-12);
        if (along > Math.max(1e-6, lenI * 1e-6) || dist(li.p1, q) > maxSpan) continue;
        const d = Math.min(dist(li.p1, lk.p1) + dist(li.p2, lk.p2), dist(li.p1, lk.p2) + dist(li.p2, lk.p1));
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      if (best < 0) continue;
      used.add(i);
      used.add(best);
      const lk = list[best];
      const straight = dist(li.p1, lk.p1) + dist(li.p2, lk.p2) <= dist(li.p1, lk.p2) + dist(li.p2, lk.p1);
      out.push({ a1: li.p1, b1: li.p2, a2: straight ? lk.p1 : lk.p2, b2: straight ? lk.p2 : lk.p1, layer: li.layer });
    }
  }
  legacyLineWallOpenings(doc, out);
  return out;
}

/**
 * Openings whose jamb tags were lost (drawing saved as DXF and re-opened): a door/window whose wall line
 * runs jamb-midpoint to jamb-midpoint between two short, visible, untagged lines across the wall (≤ 80 cm).
 * Only real door/window symbols qualify, so furniture can never open a room.
 */
function legacyLineWallOpenings(doc: CadDocument, out: LineWallOpening[]): void {
  const maxThk = 800 / mmPerUnit(doc.settings.units);
  let candidates: LineEntity[] | null = null;
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !isOpeningBlockInsert(doc, e)) continue;
    const blk = doc.blocks[e.blockName];
    const ends = blockWallLineEndpoints(e, doc);
    if (!blk || !ends) continue;
    const p1 = transformLocalBlockPoint(ends.l, blk, e, doc);
    const p2 = transformLocalBlockPoint(ends.r, blk, e, doc);
    const c = pt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
    if (out.some((op) => pointInLineWallOpening(c, op))) continue;
    if (!candidates) {
      candidates = [];
      for (const l of doc.entities) {
        if (l.type === 'line' && !l.wallJamb && isEntityVisible(l, doc) && dist(l.p1, l.p2) <= maxThk) candidates.push(l);
      }
    }
    const jambAt = (p: Point2D): LineEntity | null => {
      for (const l of candidates!) {
        const mid = pt((l.p1.x + l.p2.x) / 2, (l.p1.y + l.p2.y) / 2);
        const len = dist(l.p1, l.p2);
        if (dist(mid, p) > len * 0.05 + 1e-6) continue;
        // runs across the wall (perpendicular to the door's wall line)
        const dot = (l.p2.x - l.p1.x) * (p2.x - p1.x) + (l.p2.y - l.p1.y) * (p2.y - p1.y);
        if (Math.abs(dot) > 1e-3 * len * dist(p1, p2)) continue;
        return l;
      }
      return null;
    };
    const j1 = jambAt(p1);
    const j2 = j1 ? jambAt(p2) : null;
    if (!j1 || !j2) continue;
    const straight = dist(j1.p1, j2.p1) + dist(j1.p2, j2.p2) <= dist(j1.p1, j2.p2) + dist(j1.p2, j2.p1);
    out.push({ a1: j1.p1, b1: j1.p2, a2: straight ? j2.p1 : j2.p2, b2: straight ? j2.p2 : j2.p1, layer: j1.layer });
  }
}

/** Whole-word door/window tokens in a block name (DOOR-SINGLE-90, WINDOW_120, Dør …) — never "OUTDOOR-BENCH". */
const OPENING_NAME_RE = /(^|[^A-ZÆØÅ])(DOORS?|WINDOWS?|OPENING|DØR|DØRE|VINDUE|VINDUER)([^A-ZÆØÅ]|$)/i;

/**
 * Door/window blocks (built-in or named like one, or defining their wall centre line). Electrical
 * symbols with pins and furniture ("Wardrobe with rod & doors") never qualify.
 */
export function isOpeningBlockInsert(doc: CadDocument, e: CadEntity): boolean {
  if (e.type !== 'insert') return false;
  const blk = doc.blocks[e.blockName];
  if (!blk || blk.connectionPins?.length) return false;
  return blk.wallCenterY !== undefined || OPENING_NAME_RE.test(e.blockName);
}

/**
 * The cursor (or a typed point) is the symbol's own base point, the hinge of a door, on a wall as elsewhere: the ghost,
 * a click and a typed point put it in the same place (vaeg-doer-maal-01). On a wall the symbol is turned along the
 * wall and set on its centre line, and the opening is cut around it. Doors already drawn never move.
 */
export function openingPlacement(doc: CadDocument, raw: InsertEntity, block: BlockDefinition) {
  const name = raw.blockName;
  if (block.connectionPins?.length || (block.wallCenterY === undefined && !OPENING_NAME_RE.test(name))) return;
  const layer = resolveLayerName(doc.layers, /WINDOW|VINDUE/i.test(name) ? 'A-GLAZ' : 'A-DOOR');
  const ins = doc.layers.some(l => l.name === layer) ? { ...raw, layer } : raw;
  const p = raw.position;
  const reach = 400 / mmPerUnit(doc.settings.units);
  const candidates = isLargeDocumentForIndex(doc)
    ? getDocumentSceneIndex(doc).topBvh.query(p.x-reach,p.y-reach,p.x+reach,p.y+reach).map(i => doc.entities[i])
    : doc.entities;
  let wall: MLineEntity | undefined;
  let face: StraightSeg | undefined;
  let nearest = Infinity;
  let target = p;
  for (const e of candidates) {
    if (e.type !== 'mline' || !isEntityVisible(e,doc)) continue;
    const shift = e.justification === 'top' ? -e.width/2 : e.justification === 'bottom' ? e.width/2 : 0;
    for (let i=0; i<e.points.length-(e.closed ? 0 : 1); i++) {
      const a = e.points[i], b = e.points[(i+1)%e.points.length];
      const len = dist(a,b);
      if (len < 1e-8) continue;
      const ux = (b.x-a.x)/len, uy = (b.y-a.y)/len;
      const along = (p.x-a.x)*ux+(p.y-a.y)*uy;
      const offset = (p.y-a.y)*ux-(p.x-a.x)*uy-shift;
      if (along < -1e-8 || along > len+1e-8 || Math.abs(offset) > e.width/2+1e-8 || Math.abs(offset) >= nearest) continue;
      nearest = Math.abs(offset);
      target = pt(p.x+uy*offset,p.y-ux*offset);
      wall = e;
      face = { a,b,index:i,entityId:e.id };
    }
  }
  // Imported LINE/PLINE walls have no wall object. Require exactly two parallel,
  // visible faces bracketing the pick, on the same layer. Never cut a lone line.
  if (!wall) {
    const nearby: StraightSeg[] = [];
    for (const e of candidates) {
      if ((e.type !== 'line' && e.type !== 'polyline') || !isEntityVisible(e,doc) || (e.type === 'line' && e.wallJamb)) continue;
      const s = nearestStraightSeg(e,p);
      if (s && distPointToSegment(p,s.a,s.b) <= reach) nearby.push(s);
    }
    if (nearby.length !== 2) return { ins, failed: nearby.length > 2 };
    const [u,v] = nearby;
    const a = u.a, b = u.b;
    const length = dist(a,b);
    const ux = (b.x-a.x)/length, uy = (b.y-a.y)/length;
    const off = (q: Point2D) => (q.y-a.y)*ux-(q.x-a.x)*uy;
    const width = off(v.a);
    if (Math.abs(width) < 40/mmPerUnit(doc.settings.units) || Math.abs(width)>reach ||
        Math.abs(width-off(v.b))>1e-6 || off(p)*(off(p)-width)>1e-8) return { ins };
    const first = candidates.find(e => e.id === u.entityId), second = candidates.find(e => e.id === v.entityId);
    if (!first || !second || first.layer !== second.layer) return { ins };
    if (isEntityLocked(first,doc) || isEntityLocked(second,doc)) return { ins, failed:true };
    target = pt(p.x-uy*(width/2-off(p)),p.y+ux*(width/2-off(p)));
    face = u;
  }
  if (!face) return { ins };
  if (wall && isEntityLocked(wall,doc)) return { ins, failed:true };
  const ctx = doc.blocks[name] === block ? doc : { ...doc, blocks: { ...doc.blocks, [name]: block } };
  const centred = alignInsertOnLine(ins,ctx,face.a,face.b,target);
  // Slide it along the wall until its base point is level with the point given.
  const flen = dist(face.a,face.b);
  const fu = pt((face.b.x-face.a.x)/flen,(face.b.y-face.a.y)/flen);
  const slide = (p.x-centred.position.x)*fu.x+(p.y-centred.position.y)*fu.y;
  const aligned = { ...centred, position: pt(centred.position.x+fu.x*slide, centred.position.y+fu.y*slide) };
  if (wall) {
    const span = computeOpeningSpan(aligned,ctx,face.a,face.b);
    if (!span) return { ins, failed:true };
    if (wall.openings?.some(o => o.segmentIndex === face!.index &&
        Math.abs(o.offsetAlong-span.center) < (o.width+span.width)/2-1e-7)) {
      return { ins: aligned, overlap: true };
    }
    if (wall.joints?.length) {
      const { outlines, cuts } = jointOutlines(wall,doc);
      const clear = mlineClearRange(wall,outlines,face.index);
      const start = span.center - span.width/2, end = span.center + span.width/2;
      if (!clear || start < clear.from || end > clear.to) return { ins, failed:true };
      const { a,b } = face;
      const along = (q: Point2D) => ((q.x-a.x)*(b.x-a.x)+(q.y-a.y)*(b.y-a.y))/dist(a,b);
      for (const [u,v] of cuts) {
        if (distPointToSegment(u,a,b) > wall.width+1e-7) continue;
        if (Math.max(along(u),along(v)) > start && Math.min(along(u),along(v)) < end) return { ins, failed:true };
      }
    }
  }
  return { ins: aligned, wall, face };
}

export function cutPlacedOpening(doc: CadDocument, placement: NonNullable<ReturnType<typeof openingPlacement>>) {
  const { wall, ins, face } = placement;
  if (!face) return { doc, failed: placement.failed };
  if (wall) {
    const result = insertSmartWallOpening(doc,wall.id,ins.id,undefined,undefined,face.index);
    return { doc: result.doc, failed: !result.aligned };
  }
  const result = cutOpeningInLineWall(doc,face.entityId,ins.id,currentOpeningCenter(ins,doc),undefined,true);
  return result.aligned && result.partnerFound ? { doc: result.doc, failed:false } : { doc, failed:true };
}

function pointInLineWallOpening(p: Point2D, op: LineWallOpening): boolean {
  return pointInPolygon(p, [op.a1, op.b1, op.b2, op.a2]);
}

/** True when a door/window already sits in a LINE/PLINE wall opening cut by WALLOPENING. */
export function isInsertInLineWallOpening(doc: CadDocument, insertId: string): boolean {
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  if (!ins) return false;
  const ops = lineWallOpenings(doc);
  if (ops.length === 0) return false;
  const c = currentOpeningCenter(ins, doc);
  return ops.some((op) => pointInLineWallOpening(c, op));
}

/** Edit the Properties copy. Only a fitted door changes hinge about its jamb midpoint. */
export function setInsertFlip(doc: CadDocument, ins: InsertEntity, param: DynamicBlockParam, checked: boolean): void {
  const isY = param.axis === 'y';
  const hinge = !isY && param.id === 'flip_x' && param.name === 'Flip Hinge Side';
  const fitted = hinge && (doc.entities.some(e => e.type === 'mline' && e.openings?.some(o => o.insertId === ins.id))
    || isInsertInLineWallOpening(doc, ins.id));
  const before = fitted && currentOpeningCenter(ins, doc);
  ins.dynamicValues = { ...ins.dynamicValues, ...(isY ? { flipY: checked } : { flipX: checked }) };
  if (before) {
    // Measure both transformed jambs so stretch, negative scale and wall angle are already included.
    const after = currentOpeningCenter(ins, doc);
    ins.position = pt(ins.position.x + (before.x - after.x), ins.position.y + (before.y - after.y));
  }
}

/**
 * FR-042: Cut a door/window opening into a wall drawn with plain LINE / PLINE faces (no MLINE).
 * The picked face and its parallel partner face (≤ 80 cm away, on the door's side) are broken jamb to
 * jamb and closed with tagged jamb lines; the door is centred in the wall. This is a one-time cut: unlike
 * MLINE walls, the hole does not follow the door when it is moved later.
 * When the partner is not certain (parallel lines on both sides, several full-length lines, or the door
 * beside the face) `ambiguous` is returned and the caller asks the user to click the other face
 * (`partnerPick`: that click and the entity clicked — only that entity is then used).
 */
export function cutOpeningInLineWall(
  doc: CadDocument,
  wallEntityId: string,
  insertId: string,
  pickPt?: Point2D,
  partnerPick?: { point: Point2D; entityId: string },
  /** The wall line was found automatically near the door (the user clicked neither face) */
  autoFace?: boolean,
): { doc: CadDocument; aligned: boolean; partnerFound: boolean; cavityCutCount?: number; alreadyOpen?: boolean; ambiguous?: boolean; needFace?: boolean; reason?: string } {
  const wallEnt = doc.entities.find((e) => e.id === wallEntityId && (e.type === 'line' || e.type === 'polyline'));
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  if (!wallEnt || !ins) return { doc, aligned: false, partnerFound: false };
  if (!isEntityVisible(wallEnt, doc) || isEntityLocked(wallEnt, doc)) {
    return { doc, aligned: false, partnerFound: false, reason: 'That wall is on a hidden or locked layer.' };
  }
  if (isEntityLocked(ins, doc)) return { doc, aligned: false, partnerFound: false, reason: 'That door/window is on a locked layer — unlock it first.' };
  if (isInsertInLineWallOpening(doc, insertId)) return { doc, aligned: false, partnerFound: false, alreadyOpen: true };
  const probe = currentOpeningCenter(ins, doc);
  const face = nearestStraightSeg(wallEnt, pickPt ?? probe);
  if (!face) return { doc, aligned: false, partnerFound: false };
  const len = dist(face.a, face.b);
  const ux = (face.b.x - face.a.x) / len;
  const uy = (face.b.y - face.a.y) / len;
  const nx = -uy;
  const ny = ux;
  const perMm = mmPerUnit(doc.settings.units);
  const maxThk = 800 / perMm;
  const sProbe = (probe.x - face.a.x) * ux + (probe.y - face.a.y) * uy;
  // Which side of the picked face the door sits on (0 = on the face itself)
  const probeOff = (probe.x - face.a.x) * nx + (probe.y - face.a.y) * ny;
  const onFaceTol = maxThk * 0.01;
  const doorSide = Math.abs(probeOff) <= onFaceTol ? 0 : Math.sign(probeOff);

  // Nearest parallel partner face that overlaps the door position, on the door's side of the picked face
  let partner: StraightSeg | null = null;
  // partner offset from the picked face at s1 / s2 (a partner that is not perfectly parallel is followed exactly)
  let partnerT0 = 0, partnerT1 = 1, partnerOff0 = 0, partnerOff1 = 0;
  let partnerOff = 0;
  let partnerFull = false;
  let fullCount = 0;
  let fullAll = 0; // full-length parallel lines on either side of the face
  const fullCandidates: Array<{ seg: StraightSeg; off: number }> = [];
  const nonFullOffsets: number[] = [];
  let sidesSeen = 0; // bit 1 = +side candidate, bit 2 = -side candidate
  let hintBest = Infinity;
  const partnerHint = partnerPick?.point;
  const wireIds = doc.wireNets && doc.wireNets.length > 0 ? new Set(doc.wireNets.map((n) => n.entityId)) : null;
  // In the "other face" step only the clicked segment of the clicked line counts (an L-shaped PLINE has more)
  const pickedPartnerSeg = partnerPick
    ? (() => {
        const ent = doc.entities.find((e) => e.id === partnerPick.entityId);
        return ent ? nearestStraightSeg(ent, partnerPick.point) : null;
      })()
    : null;
  // Half the door/window width (jamb to jamb), to prefer a partner face that runs past the whole opening
  const insEnds = blockWallLineEndpoints(ins, doc);
  const insBlk = doc.blocks[ins.blockName];
  const halfW =
    insEnds && insBlk ? dist(transformLocalBlockPoint(insEnds.l, insBlk, ins, doc), transformLocalBlockPoint(insEnds.r, insBlk, ins, doc)) / 2 : 0;
  for (const e of doc.entities) {
    if (e.type !== 'line' && e.type !== 'polyline') continue;
    if (partnerPick && e.id !== partnerPick.entityId) continue;
    if (wireIds?.has(e.id)) continue; // electrical wires are never the other wall face
    if (!isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
    for (const s of straightSegmentsOf(e)) {
      if (s.entityId === face.entityId && s.index === face.index) continue;
      if (partnerPick && (!pickedPartnerSeg || s.index !== pickedPartnerSeg.index)) continue;
      const sl = dist(s.a, s.b);
      if (sl < 1e-9) continue;
      const vx = (s.b.x - s.a.x) / sl, vy = (s.b.y - s.a.y) / sl;
      if (Math.abs(ux * vy - uy * vx) > 0.01) continue;
      const t0 = (s.a.x - face.a.x) * ux + (s.a.y - face.a.y) * uy;
      const t1 = (s.b.x - face.a.x) * ux + (s.b.y - face.a.y) * uy;
      if (sProbe < Math.min(t0, t1) - 1e-6 || sProbe > Math.max(t0, t1) + 1e-6) continue;
      const o0 = (s.a.x - face.a.x) * nx + (s.a.y - face.a.y) * ny;
      const o1 = (s.b.x - face.a.x) * nx + (s.b.y - face.a.y) * ny;
      const off = Math.abs(t1 - t0) > 1e-12 ? o0 + ((o1 - o0) * (sProbe - t0)) / (t1 - t0) : o0;
      if (Math.abs(off) < 1e-6 || Math.abs(off) > maxThk) continue;
      sidesSeen |= off > 0 ? 1 : 2;
      const full = Math.min(t0, t1) <= sProbe - halfW + 1e-6 && Math.max(t0, t1) >= sProbe + halfW - 1e-6;
      if (full) {
        fullAll++;
        fullCandidates.push({ seg: s, off });
      } else {
        nonFullOffsets.push(off);
      }
      if (doorSide !== 0 && Math.sign(off) !== doorSide && !partnerHint) continue;
      if (partnerHint) {
        // The user clicked the other face: take the candidate closest to that click
        const tx = Math.max(0, Math.min(sl, (partnerHint.x - s.a.x) * vx + (partnerHint.y - s.a.y) * vy));
        const d = Math.hypot(s.a.x + vx * tx - partnerHint.x, s.a.y + vy * tx - partnerHint.y);
        if (d < hintBest) {
          hintBest = d;
          partner = s;
          partnerOff = off;
          partnerT0 = t0; partnerT1 = t1; partnerOff0 = o0; partnerOff1 = o1;
        }
        continue;
      }
      // A short sill/trim line between the faces must not mask the real face that spans the whole opening
      if (full) fullCount++;
      if (!partner || (full && !partnerFull) || (full === partnerFull && Math.abs(off) < Math.abs(partnerOff))) {
        partner = s;
        partnerOff = off;
        partnerFull = full;
        partnerT0 = t0; partnerT1 = t1; partnerOff0 = o0; partnerOff1 = o1;
      }
    }
  }
  if (partnerPick && !partner) {
    return { doc, aligned: false, partnerFound: false, ambiguous: true, reason: 'That line is not a parallel wall face within 80 cm along the door — click the OTHER face line of this wall.' };
  }
  // When the door sits inside (or snapped directly onto one face of) a tight 2-face wall pair and
  // every other full-length parallel line (e.g. a kitchen worktop or furniture edge) is well separated
  // outside that wall (at least 1.5x wall thickness and >= 30 cm away), cut the wall pair directly
  // instead of triggering false ambiguity.
  const unambiguousWallPair =
    !partnerPick &&
    partner !== null &&
    partnerFull &&
    (() => {
      const doorInsidePair =
        doorSide !== 0 && Math.sign(partnerOff) === doorSide && Math.abs(probeOff) < Math.abs(partnerOff) - onFaceTol;
      const lo = Math.min(0, partnerOff);
      const hi = Math.max(0, partnerOff);
      const thk = hi - lo;
      const clearance = Math.max(thk * 1.5, 300 / perMm) - 1e-6;
      const doorOnFaceOfPair =
        doorSide === 0 &&
        !nonFullOffsets.some((o) => Math.sign(o) !== Math.sign(partnerOff) && Math.abs(o) < clearance);
      if (!doorInsidePair && !doorOnFaceOfPair) return false;
      return fullCandidates.every(
        (c) => (c.seg.entityId === partner!.entityId && c.seg.index === partner!.index) || c.off <= lo - clearance || c.off >= hi + clearance,
      );
    })();
  // Never guess the other face: door beside the face with lines only on the far side, lines on both
  // sides, or several full-length parallel lines (guide/hatch/cavity lines) — ask the user to click it
  // Face found automatically and more than one other full-length line runs along the door: the nearest
  // line (even one the door sits on) may be a guide, not a wall face — let the user click the wall face first (nothing is changed yet)
  if (autoFace && !partnerPick && fullAll > 1 && !unambiguousWallPair) {
    return { doc, aligned: false, partnerFound: false, ambiguous: true, needFace: true, reason: 'Several parallel lines run along this door — click the wall face line to cut.' };
  }
  if (!partnerPick && !unambiguousWallPair) {
    let reason: string | null = null;
    if (!partner && doorSide !== 0 && sidesSeen !== 0) reason = 'The door/window sits beside this wall line — click the OTHER face of the wall (or move the door onto the wall).';
    else if (doorSide === 0 && sidesSeen === 3) reason = 'There are parallel lines on both sides of this wall line — click the OTHER face of the wall.';
    else if (fullCount > 1) reason = 'Several parallel lines could be the other face of this wall — click the OTHER face of the wall.';
    if (reason) return { doc, aligned: false, partnerFound: false, ambiguous: true, reason };
  }
  const partnerOffAt = (s: number) =>
    Math.abs(partnerT1 - partnerT0) > 1e-12 ? partnerOff0 + ((partnerOff1 - partnerOff0) * (s - partnerT0)) / (partnerT1 - partnerT0) : partnerOff0;

  const half = partner ? partnerOff / 2 : 0;
  const ca = pt(face.a.x + nx * half, face.a.y + ny * half);
  const cb = pt(face.b.x + nx * half, face.b.y + ny * half);
  const target = pt(ca.x + ux * sProbe, ca.y + uy * sProbe);
  const alignedIns = alignInsertOnLine(ins, doc, ca, cb, target);
  const span = computeOpeningSpan(alignedIns, doc, ca, cb);
  if (!span) return { doc, aligned: false, partnerFound: false };
  const s1 = span.center - span.width / 2;
  const s2 = span.center + span.width / 2;
  // The door lies beyond the end of this wall line (another piece of a split wall, or a gap): never cut here.
  // (Doors already in a recorded opening were caught above by isInsertInLineWallOpening.)
  const eps = 1e-6 * Math.max(1, len);
  if (s1 >= len - eps || s2 <= eps) {
    return { doc, aligned: false, partnerFound: false, reason: 'The door/window is past the end of this wall line — click the wall line it sits on, or move it along the wall.' };
  }
  if (s1 < -eps || s2 > len + eps) {
    return { doc, aligned: false, partnerFound: false, reason: 'The door/window is wider than the straight wall piece here (corner or wall end) — move it along the wall first.' };
  }
  if (partner) {
    const t0 = (partner.a.x - face.a.x) * ux + (partner.a.y - face.a.y) * uy;
    const t1 = (partner.b.x - face.a.x) * ux + (partner.b.y - face.a.y) * uy;
    if (s1 < Math.min(t0, t1) - eps || s2 > Math.max(t0, t1) + eps) {
      return { doc, aligned: false, partnerFound: false, reason: 'The other wall line does not run past the whole door/window here — check the wall at this spot.' };
    }
  }
  const onFace = (s: number, off: number) => pt(face.a.x + ux * s + nx * off, face.a.y + uy * s + ny * off);

  // Collect exact segment-index & parameter [u0, u1] cuts per entity (for face, partner, and any
  // intermediate collinear wall/cavity runs strictly between the two outer faces that span the opening).
  // Using segment index + normalized parameter avoids coordinate-projection ambiguity when a polyline
  // revisits a vertex or makes an excursion outside the wall.
  type SegCut = { segIndex: number; u0: number; u1: number };
  const cutsByEntity = new Map<string, SegCut[]>();
  const addSegCut = (seg: StraightSeg, t0: number, t1: number, c1: number, c2: number) => {
    const dt = t1 - t0;
    if (Math.abs(dt) < 1e-12) return;
    const ra = (c1 - t0) / dt;
    const rb = (c2 - t0) / dt;
    const u0 = Math.max(0, Math.min(1, Math.min(ra, rb)));
    const u1 = Math.max(0, Math.min(1, Math.max(ra, rb)));
    if (u1 - u0 <= 1e-9) return;
    const list = cutsByEntity.get(seg.entityId);
    if (list) list.push({ segIndex: seg.index, u0, u1 });
    else cutsByEntity.set(seg.entityId, [{ segIndex: seg.index, u0, u1 }]);
  };

  addSegCut(face, 0, len, s1, s2);
  let cavityRunCount = 0;
  if (partner) {
    addSegCut(partner, partnerT0, partnerT1, s1, s2);
    const p1Off = partnerOffAt(s1);
    const p2Off = partnerOffAt(s2);
    const sign1 = Math.sign(p1Off);
    const sign2 = Math.sign(p2Off);
    const epsOff = Math.max(1e-6, Math.abs(partnerOff) * 1e-4);
    const pLo = Math.min(partnerT0, partnerT1);
    const pHi = Math.max(partnerT0, partnerT1);
    if (sign1 !== 0 && sign1 === sign2) {
      interface CavitySeg {
        seg: StraightSeg;
        vx: number;
        vy: number;
        t0: number;
        t1: number;
        tMin: number;
        tMax: number;
        o0: number;
        o1: number;
        offAt: (sv: number) => number;
      }
      const isStrictlyBetween = (sv: number, mv: number): boolean => {
        const clampedS = Math.max(pLo, Math.min(pHi, sv));
        const pv = partnerOffAt(clampedS);
        const sg = Math.sign(pv);
        return sg === sign1 && mv * sg > epsOff && mv * sg < Math.abs(pv) - epsOff;
      };
      const cavitySegs: CavitySeg[] = [];
      for (const e of doc.entities) {
        if (e.type !== 'line' && e.type !== 'polyline') continue;
        if (e.type === 'line' && e.wallJamb) continue;
        if (wireIds?.has(e.id)) continue;
        if (!isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
        for (const s of straightSegmentsOf(e)) {
          if (s.entityId === face.entityId && s.index === face.index) continue;
          if (s.entityId === partner.entityId && s.index === partner.index) continue;
          const sl = dist(s.a, s.b);
          if (sl < 1e-9) continue;
          const vx = (s.b.x - s.a.x) / sl, vy = (s.b.y - s.a.y) / sl;
          if (Math.abs(ux * vy - uy * vx) > 0.01) continue;
          const t0 = (s.a.x - face.a.x) * ux + (s.a.y - face.a.y) * uy;
          const t1 = (s.b.x - face.a.x) * ux + (s.b.y - face.a.y) * uy;
          const tMin = Math.min(t0, t1);
          const tMax = Math.max(t0, t1);
          const o0 = (s.a.x - face.a.x) * nx + (s.a.y - face.a.y) * ny;
          const o1 = (s.b.x - face.a.x) * nx + (s.b.y - face.a.y) * ny;
          const offAt = (sv: number) => (Math.abs(t1 - t0) > 1e-12 ? o0 + ((o1 - o0) * (sv - t0)) / (t1 - t0) : o0);
          // For segments overlapping [s1, s2], check containment directly across the opening overlap (avoiding
          // far-off extrapolation on slightly angled walls); for outer extension segments, check at the end nearest [s1, s2].
          if (tMax > s1 + eps && tMin < s2 - eps) {
            const ov1 = Math.max(tMin, s1);
            const ov2 = Math.min(tMax, s2);
            if (!isStrictlyBetween(ov1, offAt(ov1)) || !isStrictlyBetween(ov2, offAt(ov2))) continue;
          } else {
            const nearS = tMax <= s1 + eps ? tMax : tMin;
            if (!isStrictlyBetween(nearS, offAt(nearS))) continue;
          }
          cavitySegs.push({ seg: s, vx, vy, t0, t1, tMin, tMax, o0, o1, offAt });
        }
      }

      // Group interior parallel segments into connected collinear runs (joining touching OR overlapping
      // collinear segments on the same supporting line within joinTol).
      const joinTol = Math.max(1e-4, len * 1e-6);
      const visited = new Uint8Array(cavitySegs.length);
      const segsJoin = (a: CavitySeg, b: CavitySeg): boolean => {
        if (Math.abs(a.vx * b.vy - a.vy * b.vx) > 0.01) return false;
        const ovA = Math.max(a.tMin, b.tMin);
        const ovB = Math.min(a.tMax, b.tMax);
        if (ovA > ovB + joinTol) return false;
        return Math.abs(a.offAt(ovA) - b.offAt(ovA)) <= joinTol && Math.abs(a.offAt(ovB) - b.offAt(ovB)) <= joinTol;
      };
      for (let i = 0; i < cavitySegs.length; i++) {
        if (visited[i]) continue;
        visited[i] = 1;
        const run: CavitySeg[] = [cavitySegs[i]];
        for (let q = 0; q < run.length; q++) {
          for (let j = 0; j < cavitySegs.length; j++) {
            if (visited[j]) continue;
            if (segsJoin(run[q], cavitySegs[j])) {
              visited[j] = 1;
              run.push(cavitySegs[j]);
            }
          }
        }
        let runMin = Infinity;
        let runMax = -Infinity;
        for (const r of run) {
          if (r.tMin < runMin) runMin = r.tMin;
          if (r.tMax > runMax) runMax = r.tMax;
        }
        // Only cut connected collinear runs that span the full opening (never isolated short sills inside [s1, s2])
        if (runMin > s1 + eps || runMax < s2 - eps) continue;

        let runAdded = false;
        for (const r of run) {
          if (r.tMax <= s1 + eps || r.tMin >= s2 - eps) continue;
          const c1 = Math.max(r.tMin, s1);
          const c2 = Math.min(r.tMax, s2);
          if (c2 - c1 <= eps) continue;
          addSegCut(r.seg, r.t0, r.t1, c1, c2);
          runAdded = true;
        }
        if (runAdded) cavityRunCount++;
      }
    }
  }

  let entities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (e.id === ins.id) {
      entities.push(alignedIns);
      continue;
    }
    const segCuts = cutsByEntity.get(e.id);
    if (!segCuts) {
      entities.push(e);
      continue;
    }
    if (e.type === 'line') {
      entities.push(...removeLineSpans(e, segCuts));
    } else if (e.type === 'polyline') {
      entities.push(...removePolylineSegmentSpans(e, segCuts));
    } else {
      entities.push(e);
    }
  }
  if (partner) {
    // Jambs run square to the picked face and end exactly on the partner line (even if it is slightly angled)
    const q1 = onFace(s1, partnerOffAt(s1));
    const q2 = onFace(s2, partnerOffAt(s2));
    const style = { layer: wallEnt.layer, color: wallEnt.color, linetype: wallEnt.linetype, lineweight: wallEnt.lineweight, ltscale: wallEnt.ltscale, visible: true };
    const wallJamb = createId();
    const jamb1: LineEntity = { ...style, id: createId(), type: 'line', p1: onFace(s1, 0), p2: q1, wallJamb };
    const jamb2: LineEntity = { ...style, id: createId(), type: 'line', p1: onFace(s2, 0), p2: q2, wallJamb };
    entities.push(jamb1, jamb2);
  }
  return { doc: { ...doc, entities }, aligned: true, partnerFound: Boolean(partner), cavityCutCount: cavityRunCount };
}

/** Fixed ISO 3098-1 paper text height for ROOMTAG room names (mm on paper). */
export const ROOM_TAG_PAPER_HEIGHT_MM = 3.5;
/** Area line height relative to the room name (0.75 × 3.5 = 2.625 mm on paper). */
export const ROOM_TAG_AREA_RATIO = 0.75;
/** Architectural fallback scale when a drawing has no explicit scale set (Fit = 0). */
export const DEFAULT_ROOM_TAG_SCALE = 50;

/**
 * Drawing scale denominator (e.g. 50 for 1:50) used to keep ROOMTAG text at a single fixed paper height
 * across every room in the drawing:
 * 1. Explicit `doc.settings.annotativeScale` (when different from default 1).
 * 2. Active sheet's (or first sheet's) fixed viewport scale or fixed layout scale (`> 0`).
 * 3. Explicit `doc.dimStyle.scale` (when `> 0` and different from default 1).
 * 4. Standard architectural fallback `1:50` when the drawing is still set to Fit (0) with no scale chosen.
 */
export function resolveRoomTagDrawingScale(doc: CadDocument): number {
  const anno = doc.settings.annotativeScale;
  if (typeof anno === 'number' && Number.isFinite(anno) && anno > 0 && Math.abs(anno - 1) > 1e-9) {
    return anno;
  }
  const activeLayout =
    doc.activeSpace && doc.activeSpace !== 'model'
      ? doc.layouts.find((l) => l.id === doc.activeSpace)
      : undefined;
  const layoutsToCheck = activeLayout
    ? [activeLayout, ...doc.layouts.filter((l) => l.id !== activeLayout.id)]
    : doc.layouts;
  for (const layout of layoutsToCheck) {
    if (layout.viewports?.length) {
      const fixedVp = layout.viewports.find((vp) => Number.isFinite(vp.scale) && vp.scale > 0);
      if (fixedVp) return fixedVp.scale;
    }
    if (Number.isFinite(layout.scale) && layout.scale > 0) {
      return layout.scale;
    }
  }
  const dimScale = doc.dimStyle?.scale;
  if (typeof dimScale === 'number' && Number.isFinite(dimScale) && dimScale > 0 && Math.abs(dimScale - 1) > 1e-9) {
    return dimScale;
  }
  return DEFAULT_ROOM_TAG_SCALE;
}

/** Fixed-paper-height ROOMTAG text height in model units for `doc`. */
export function computeRoomTagTextHeightForDoc(doc: CadDocument): number {
  return (ROOM_TAG_PAPER_HEIGHT_MM * resolveRoomTagDrawingScale(doc)) / mmPerUnit(doc.settings.units);
}

/** Text height for room tags in model units: fixed 3.5 mm on paper at `scale` (default 1:50). */
export function computeRoomTagTextHeight(
  _roomWidth: number,
  _roomHeight: number,
  units: CadDocument['settings']['units'],
  scale = DEFAULT_ROOM_TAG_SCALE,
): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : DEFAULT_ROOM_TAG_SCALE;
  return (ROOM_TAG_PAPER_HEIGHT_MM * safeScale) / mmPerUnit(units);
}

/** Format a number with a fixed number of decimals and an optional Danish decimal comma. */
export function formatDecimal(v: number, decimals: number, decimalComma = false): string {
  const s = v.toFixed(decimals);
  return decimalComma ? s.replace('.', ',') : s;
}

let libraryFixtureNames: Map<string, boolean> | null = null;

/**
 * Which block inserts bound rooms: structural symbols (columns) and blocks that are not library symbols
 * (walls imported inside a block). Doors/windows, electrical symbols and library furniture/fixtures
 * (sofa, bathtub, WC …) are ignored, so they never change a room's area.
 */
function roomBoundaryInsert(doc: CadDocument, e: InsertEntity): 'ignore' | 'keep' | 'structure' {
  const blk = doc.blocks[e.blockName];
  if (!blk || blk.connectionPins?.length || isOpeningBlockInsert(doc, e)) return 'ignore';
  if (!libraryFixtureNames) {
    libraryFixtureNames = new Map();
    for (const s of getAllBuiltInSymbols()) {
      const structural = /COLUMN/i.test(s.id) || s.tags.some((t) => /column|structure|structural/i.test(t));
      libraryFixtureNames.set(s.block.name.toUpperCase(), !structural);
    }
  }
  const fixture = libraryFixtureNames.get(e.blockName.replace(/_\d+$/, '').toUpperCase());
  return fixture === true ? 'ignore' : fixture === false ? 'structure' : 'keep';
}

/**
 * Room areas are measured to the wall faces: wall openings (smart MLINE openings and recorded LINE/PLINE
 * jamb pairs) are bridged as if closed, and doors, windows, electrical symbols and library furniture /
 * fixtures are ignored — a bathtub against two walls or a swing arc never changes the room area. Columns
 * and the user's own blocks (e.g. walls imported inside a block) still bound the room.
 */
function roomDetectionDoc(doc: CadDocument): CadDocument {
  const bridges: LineEntity[] = [];
  for (const op of lineWallOpenings(doc)) {
    const base = { ...makeBaseProps(doc), layer: op.layer, visible: true };
    bridges.push({ ...base, id: createId(), type: 'line', p1: { ...op.a1 }, p2: { ...op.a2 } });
    bridges.push({ ...base, id: createId(), type: 'line', p1: { ...op.b1 }, p2: { ...op.b2 } });
  }
  let changed = bridges.length > 0;
  const kept: CadEntity[] = [];
  let structureParts: Set<CadEntity> | null = null;
  // electrical wires and their number labels are annotation, never room boundaries
  const wireIds = doc.wireNets && doc.wireNets.length > 0 ? new Set(doc.wireNets.map((n) => n.entityId)) : null;
  for (const e of doc.entities) {
    // Imported fixture outlines should behave like the matching library symbols.
    const fixture = /(?:^|[-_ ])(?:furniture|furn|inventar|møbler|fixtures?|reception|display[-_ ]wall|back[-_ ]wall)(?:$|[-_ ])/i.test(e.layer);
    if (!isEntityVisible(e, doc) || wireIds?.has(e.id) || (fixture && e.type !== 'mline' && e.type !== 'insert')) {
      changed = true;
      continue;
    }
    if (e.type === 'insert') {
      const role = roomBoundaryInsert(doc, e);
      if (role === 'ignore') {
        changed = true;
        continue;
      }
      if (role === 'structure') {
        // a column's outline becomes its own closed loop, so it is subtracted from the room area
        const parts = explodeEntity(e, doc);
        if (parts) {
          changed = true;
          structureParts ??= new Set();
          for (const part of parts) structureParts.add(part);
          kept.push(...parts);
          continue;
        }
      }
    }
    if (e.type === 'mline' && e.openings && e.openings.length > 0) {
      changed = true;
      kept.push({ ...e, openings: [] });
      continue;
    }
    kept.push(e);
  }
  const all = bridges.length > 0 ? [...kept, ...bridges] : kept;
  // A closed outline crossed by a wall line (partition drawn across a room polyline) is not one room:
  // break it into its edges so the room is traced up to the partition, not taken as the whole outline.
  const split = splitCrossedOutlines(all, doc, structureParts);
  if (split) return { ...doc, entities: split };
  if (!changed) return doc;
  return { ...doc, entities: all };
}

/** Closed polylines with open linework running through their inside are exploded into edges (null = none). */
function splitCrossedOutlines(entities: readonly CadEntity[], doc: CadDocument, keep: ReadonlySet<CadEntity> | null): CadEntity[] | null {
  let out: CadEntity[] | null = null;
  for (let k = 0; k < entities.length; k++) {
    const p = entities[k];
    // a column's own outline (with its X lines) stays one closed loop, so it is still subtracted
    const parts =
      p.type === 'polyline' && p.closed && !keep?.has(p) && p.vertices.length >= 3 && isEntityVisible(p, doc) && outlineIsCrossed(samplePolyline(p.vertices, true), p, entities, doc)
        ? explodeEntity(p, doc)
        : null;
    if (parts) {
      out ??= entities.slice(0, k);
      out.push(...parts);
    } else if (out) out.push(p);
  }
  return out;
}

/**
 * A partition divides the outline `poly` (the entity `self`): linework (LINE, PLINE, MLINE) whose
 * pieces inside the outline form a chain that touches the outline at two or more points (wall to wall).
 * Free-standing lines inside (furniture, the inner faces of the outline's own walls, a wall centre line
 * ring) do not divide it.
 */
function outlineIsCrossed(polyIn: readonly Point2D[], self: CadEntity, entities: readonly CadEntity[], doc: CadDocument): boolean {
  if (polyIn.length < 3) return false;
  const poly = polyIn as Point2D[];
  const bb = bboxFromPoints(poly);
  const tol = 1e-6 * Math.max(1, bb.maxX - bb.minX, bb.maxY - bb.minY);
  const distToOutline = (q: Point2D): number => {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], c = poly[(i + 1) % poly.length];
      const dx = c.x - a.x, dy = c.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y));
    }
    return best;
  };
  const strictlyInside = (q: Point2D): boolean =>
    q.x > bb.minX && q.x < bb.maxX && q.y > bb.minY && q.y < bb.maxY && pointInPolygon(q, poly) && distToOutline(q) > tol;
  // Pieces of linework inside the outline; each end is on the outline (b = true) or free inside
  const pieces: Array<{ p0: Point2D; p1: Point2D; b0: boolean; b1: boolean }> = [];
  const addPieces = (a: Point2D, c: Point2D): void => {
    if (Math.max(a.x, c.x) <= bb.minX || Math.min(a.x, c.x) >= bb.maxX || Math.max(a.y, c.y) <= bb.minY || Math.min(a.y, c.y) >= bb.maxY) return;
    const ts: Array<{ t: number; onOutline: boolean }> = [
      { t: 0, onOutline: distToOutline(a) <= tol },
      { t: 1, onOutline: distToOutline(c) <= tol },
    ];
    const rx = c.x - a.x, ry = c.y - a.y;
    for (let i = 0; i < poly.length; i++) {
      const q0 = poly[i], q1 = poly[(i + 1) % poly.length];
      const sx = q1.x - q0.x, sy = q1.y - q0.y;
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((q0.x - a.x) * sy - (q0.y - a.y) * sx) / den;
      const u = ((q0.x - a.x) * ry - (q0.y - a.y) * rx) / den;
      if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) ts.push({ t, onOutline: true });
    }
    ts.sort((x, y) => x.t - y.t);
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k], t1 = ts[k + 1];
      if (t1.t - t0.t < 1e-9) continue;
      const m = (t0.t + t1.t) / 2;
      if (!strictlyInside(pt(a.x + rx * m, a.y + ry * m))) continue;
      pieces.push({ p0: pt(a.x + rx * t0.t, a.y + ry * t0.t), p1: pt(a.x + rx * t1.t, a.y + ry * t1.t), b0: t0.onOutline, b1: t1.onOutline });
    }
  };
  for (const e of entities) {
    if (e === self || !isEntityVisible(e, doc)) continue;
    if (e.type === 'line') addPieces(e.p1, e.p2);
    else if (e.type === 'polyline' || e.type === 'mline') {
      // closed polylines too: a thick partition drawn as a rectangle wall to wall divides the room,
      // a free-standing one (furniture, a nested room outline) never touches the outline
      const vs = e.type === 'mline' ? e.points : e.vertices;
      const segs = e.closed ? vs.length : vs.length - 1;
      for (let i = 0; i < segs; i++) addPieces(vs[i], vs[(i + 1) % vs.length]);
    }
  }
  if (pieces.length === 0) return false;
  // Chain pieces through their free (inside) ends; a chain touching the outline twice divides the room
  const parent = pieces.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const grid = Math.max(tol * 10, 1e-9);
  const keyOf = (q: Point2D) => `${Math.round(q.x / grid)},${Math.round(q.y / grid)}`;
  const freeEnds = new Map<string, number>();
  pieces.forEach((pc, i) => {
    for (const [q, onOutline] of [[pc.p0, pc.b0], [pc.p1, pc.b1]] as const) {
      if (onOutline) continue;
      const key = keyOf(q);
      const j = freeEnds.get(key);
      if (j === undefined) freeEnds.set(key, i);
      else parent[find(i)] = find(j);
    }
  });
  // Pieces that touch or cross anywhere (T-junction, overshoot, X) are one chain
  const segTol = Math.max(tol * 10, 1e-9);
  const ptSeg = (q: Point2D, s0: Point2D, s1: Point2D): number => {
    const dx = s1.x - s0.x, dy = s1.y - s0.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - s0.x) * dx + (q.y - s0.y) * dy) / l2)) : 0;
    return Math.hypot(s0.x + t * dx - q.x, s0.y + t * dy - q.y);
  };
  const cross = (o: Point2D, a: Point2D, c: Point2D): number => (a.x - o.x) * (c.y - o.y) - (a.y - o.y) * (c.x - o.x);
  const segsTouch = (a0: Point2D, a1: Point2D, c0: Point2D, c1: Point2D): boolean => {
    const d1 = cross(c0, c1, a0), d2 = cross(c0, c1, a1), d3 = cross(a0, a1, c0), d4 = cross(a0, a1, c1);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    return ptSeg(a0, c0, c1) <= segTol || ptSeg(a1, c0, c1) <= segTol || ptSeg(c0, a0, a1) <= segTol || ptSeg(c1, a0, a1) <= segTol;
  };
  // sweep along x: only pieces whose x ranges overlap are compared (dense linework stays fast)
  const order = pieces.map((_, i) => i).sort((i, j) => Math.min(pieces[i].p0.x, pieces[i].p1.x) - Math.min(pieces[j].p0.x, pieces[j].p1.x));
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi];
    const a = pieces[i];
    const aMaxX = Math.max(a.p0.x, a.p1.x) + segTol;
    const aMinY = Math.min(a.p0.y, a.p1.y) - segTol, aMaxY = Math.max(a.p0.y, a.p1.y) + segTol;
    for (let oj = oi + 1; oj < order.length; oj++) {
      const j = order[oj];
      const c = pieces[j];
      if (Math.min(c.p0.x, c.p1.x) > aMaxX) break;
      if (Math.max(c.p0.y, c.p1.y) < aMinY || Math.min(c.p0.y, c.p1.y) > aMaxY || find(i) === find(j)) continue;
      if (segsTouch(a.p0, a.p1, c.p0, c.p1)) parent[find(i)] = find(j);
    }
  }
  const touches = new Map<number, number>();
  pieces.forEach((pc, i) => {
    const n = (pc.b0 ? 1 : 0) + (pc.b1 ? 1 : 0);
    if (n > 0) touches.set(find(i), (touches.get(find(i)) ?? 0) + n);
  });
  for (const n of touches.values()) if (n >= 2) return true;
  return false;
}

/**
 * Noun-first ROOMTAG: a point inside a selected closed outline (room boundary polyline) whose detected
 * room is that outline (not a column or inner room in it). Null when the outline is not a closed room.
 */
export function findRoomSeedInOutline(
  doc: CadDocument,
  outline: readonly Point2D[],
  roomDocIn?: CadDocument,
  /** area of fixtures standing against the outline (counter, bed): the traced room is the outline minus them */
  wallFixtureArea = 0,
): Point2D | null {
  if (outline.length < 3) return null;
  const target = polygonArea(outline as Point2D[]);
  if (!(target > 1e-12)) return null;
  const roomDoc = roomDocIn ?? roomDetectionDoc(doc);
  const bb = bboxFromPoints(outline as Point2D[]);
  // columns standing against a wall split the outline: the room is the outline minus (part of) them
  let columns = Math.max(0, wallFixtureArea);
  for (const e of doc.entities) {
    if (e.type !== 'insert' || roomBoundaryInsert(doc, e) !== 'structure') continue;
    const cb = entityBBox(e, doc);
    if (cb.maxX < bb.minX || cb.minX > bb.maxX || cb.maxY < bb.minY || cb.minY > bb.maxY) continue;
    // only columns standing on the outline (against a wall): free-standing ones are islands, outside ones none
    const corners = [pt(cb.minX, cb.minY), pt(cb.maxX, cb.minY), pt(cb.maxX, cb.maxY), pt(cb.minX, cb.maxY)];
    const inCount = corners.filter((q) => pointInPolygon(q, outline as Point2D[])).length;
    const ctol = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) * 1e-4;
    let onEdge = false;
    for (let i = 0; i < outline.length && !onEdge; i++) {
      const a = outline[i], c = outline[(i + 1) % outline.length];
      // the edge itself passes through (or touches) the column box — not just its bounding box (sloped walls)
      if (segmentTouchesBox(a, c, cb.minX - ctol, cb.minY - ctol, cb.maxX + ctol, cb.maxY + ctol)) onEdge = true;
    }
    if (!onEdge || inCount === 0) continue;
    columns += (cb.maxX - cb.minX) * (cb.maxY - cb.minY);
  }
  // a seed exactly on a wall line traces whichever side the tracer picks (e.g. the wall band): never use it
  const lineTol = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) * 1e-4;
  const nearSeg = (q: Point2D, a: Point2D, c: Point2D): boolean => {
    const dx = c.x - a.x, dy = c.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
    return Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y) <= lineTol;
  };
  const onLinework = (q: Point2D): boolean => {
    for (const e of roomDoc.entities) {
      if (e.type === 'line') {
        if (nearSeg(q, e.p1, e.p2)) return true;
      } else if (e.type === 'polyline' || e.type === 'mline') {
        const vs = e.type === 'mline' ? e.points : e.vertices;
        const segs = e.closed ? vs.length : vs.length - 1;
        for (let i = 0; i < segs; i++) if (nearSeg(q, vs[i], vs[(i + 1) % vs.length])) return true;
      }
    }
    return false;
  };
  for (const f of [0.5, 0.37, 0.63, 0.25, 0.75, 0.13, 0.87]) {
    const y = bb.minY + (bb.maxY - bb.minY) * f;
    const xs: number[] = [];
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % outline.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (const g of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        const cand = pt(xs[k] + (xs[k + 1] - xs[k]) * g, y);
        if (!pointInPolygon(cand, outline as Point2D[]) || onLinework(cand)) continue;
        const loops = detectEnclosedLoops(roomDoc, cand);
        const la = loops && loops.length > 0 ? polygonArea(loops[0]) : 0;
        if (!loops || la > target * 1.005 || la < target * 0.995 - columns) continue;
        // the room itself, not the wall band around an inner room (its island would be most of the outline)
        let islands = 0;
        for (let h = 1; h < loops.length; h++) islands += polygonArea(loops[h]);
        if (islands <= target * 0.5) return cand;
      }
    }
  }
  // No room matches the outline (a partition splits it, or it has gaps): never tag a different area silently
  return null;
}

/**
 * Noun-first ROOMTAG on a selected closed outline:
 * - `room`: the outline is a room boundary (wall faces) → the detected room is tagged (net area, minus columns);
 * - `outline`: nothing runs through the outline but it is not on the wall faces (e.g. drawn on the wall
 *   centre lines for a gross area) → the outline's own area is tagged, as drawn;
 * - `crossed`: a wall line runs through it (two or more rooms) → nothing is tagged.
 */
export function createOutlineRoomTag(
  doc: CadDocument,
  outlineId: string,
  roomName: string,
  options?: { decimalComma?: boolean; skipIfTagged?: boolean; useOutlineArea?: boolean },
): RoomTagResult & { mode: 'room' | 'outline' | 'crossed' | 'invalid' } {
  const e = doc.entities.find((x) => x.id === outlineId);
  if (!e || e.type !== 'polyline' || !e.closed || e.vertices.length < 3) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null, mode: 'invalid' };
  }
  // arcs (bulges) are measured along the curve, not the chord (exact, area-polylinjebuer-01)
  const poly = samplePolyline(e.vertices, true);
  const asDrawn = (): RoomTagResult & { mode: 'outline' | 'invalid' } => {
    const inner = interiorPointOf(poly);
    if (!inner) return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null, mode: 'invalid' };
    return { ...stampRoomTag(doc, [poly], inner, roomName, options, [e]), mode: 'outline' };
  };
  if (options?.useOutlineArea) return asDrawn();
  // only the drawing near the outline: room detection (openings, columns, crossed outlines) stays local
  const roomDoc = roomDetectionDoc(clipToBox(doc, bboxFromPoints(poly), 800 / mmPerUnit(doc.settings.units)));
  const inside = roomsInsideOutline(doc, roomDoc, poly, outlineId);
  const seed = findRoomSeedInOutline(doc, poly, roomDoc, inside.wallFixtureArea);
  // the seed is in the room, not in a wall band whose trace runs along the outline round a smaller room
  const area = polygonArea(poly);
  if (seed && inside.count < 2 && !inside.rooms.some((l) => polygonArea(l) >= area * 0.25 && !pointInPolygon(seed, l))) {
    return { ...createRoomAreaTag(doc, seed, roomName, { ...options, roomDoc }), mode: 'room' };
  }
  // Gross outline: refuse when it holds two or more rooms (partition wall-to-wall, MLINE partition, closet)
  if (inside.count >= 2) return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null, mode: 'crossed' };
  return asDrawn();
}

/**
 * Rooms inside the outline (gross-outline check). Samples a grid plus both sides of every line inside, and
 * traces the region at each sample. Not rooms:
 * - the outline itself (or a wall ring traced along it);
 * - thin regions — wall bands, also when door/window jambs cut them into pieces, and opening pockets: no
 *   point is more than half a wall thickness (max 500 mm, a quarter of the room) from their sides;
 * - the inside of a closed object (counter, cupboard) drawn as one closed polyline;
 * - islands: a region lying in a hole of another room (a table drawn with lines).
 */
function roomsInsideOutline(
  doc: CadDocument,
  roomDocIn: CadDocument,
  poly: readonly Point2D[],
  outlineId?: string,
): { count: number; rooms: Point2D[][]; wallFixtureArea: number } {
  const P = poly as Point2D[];
  // the selected outline as plain edges: tracing then finds the regions inside it, not the outline itself
  const self = outlineId ? roomDocIn.entities.find((e) => e.id === outlineId) : undefined;
  const selfParts = new Set<CadEntity>(self ? (explodeEntity(self, roomDocIn) ?? [self]) : []);
  const roomDoc = self ? { ...roomDocIn, entities: roomDocIn.entities.flatMap((e) => (e === self ? [...selfParts] : [e])) } : roomDocIn;
  const outlineArea = polygonArea(P);
  if (!(outlineArea > 1e-12)) return { count: 0, rooms: [], wallFixtureArea: 0 };
  const bb = bboxFromPoints(P);
  const size = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY);
  const minSide = Math.min(bb.maxX - bb.minX, bb.maxY - bb.minY);
  const tol = size * 1e-4;
  const wallMax = Math.min(500 / mmPerUnit(doc.settings.units), minSide * 0.25);
  // just past half a wall thickness: a strip a little wider than a wall (e.g. 550 mm) keeps its side samples
  const eps = Math.min(size * 0.002, wallMax * 0.02);
  const distToOutline = (q: Point2D): number => {
    let best = Infinity;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], c = P[(i + 1) % P.length];
      const dx = c.x - a.x, dy = c.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y));
    }
    return best;
  };
  const objects: Array<{ area: number; minX: number; minY: number; maxX: number; maxY: number }> = [];
  let wallFixtureArea = 0;
  const samples: Point2D[] = [];
  // a coarse grid (curved walls); rooms are found beside the lines that can bound one (below)
  const N = 4;
  for (let iy = 1; iy < N; iy++) for (let ix = 1; ix < N; ix++) samples.push(pt(bb.minX + ((bb.maxX - bb.minX) * ix) / N, bb.minY + ((bb.maxY - bb.minY) * iy) / N));
  // Side samples sit half a wall thickness off the line: anything narrower is thin (never a room), so a
  // sample with another line closer than that is skipped (tile/parquet grids are not traced one by one)
  const sideOff = wallMax / 2 + eps;
  const besideSeg = (a: Point2D, c: Point2D, off: number): void => {
    const len = Math.hypot(c.x - a.x, c.y - a.y);
    if (!(len > 0)) return;
    const nx = -(c.y - a.y) / len, ny = (c.x - a.x) / len;
    const m = pt((a.x + c.x) / 2, (a.y + c.y) / 2);
    if (m.x < bb.minX || m.x > bb.maxX || m.y < bb.minY || m.y > bb.maxY) return;
    sideSamples.push(pt(m.x + nx * off, m.y + ny * off), pt(m.x - nx * off, m.y - ny * off));
  };
  const sideSamples: Point2D[] = [];
  // straight pieces of linework: only those touching or crossing two or more others (or the outline) can bound
  // a room — free hatching/detail lines never do, and are not traced (dense drawings stay fast)
  // (`s`: sampled here; the outline, MLINE wall faces and closed polylines only count as contacts)
  const segs: Array<{ a: Point2D; c: Point2D; s: boolean }> = [];
  const nOutline = P.length;
  for (let i = 0; i < P.length; i++) segs.push({ a: P[i], c: P[(i + 1) % P.length], s: false });
  for (const e of roomDoc.entities) {
    if (e === self || selfParts.has(e)) continue; // the outline's own edges are already in (once)
    if (e.type === 'line') segs.push({ a: e.p1, c: e.p2, s: true });
    else if (e.type === 'polyline') {
      // arc segments (bulges) as their curve, not the chord: a curved partition drawn as a PLINE splits rooms too
      const vs: readonly Point2D[] = e.vertices.some((v) => v.bulge) ? samplePolyline(e.vertices, e.closed) : e.vertices;
      const n = e.closed ? vs.length : vs.length - 1;
      for (let i = 0; i < n; i++) segs.push({ a: vs[i], c: vs[(i + 1) % vs.length], s: !e.closed });
    } else if (e.type === 'mline') {
      const { left, right } = computeMLineOutlines(e.points, e.width, e.justification, e.closed);
      for (const face of [left, right]) {
        const n = e.closed ? face.length : face.length - 1;
        for (let i = 0; i < n; i++) segs.push({ a: face[i], c: face[(i + 1) % face.length], s: false });
      }
    }
  }
  const touches = new Array<number>(segs.length).fill(0);
  {
    const ptSeg = (q: Point2D, s0: Point2D, s1: Point2D): number => {
      const dx = s1.x - s0.x, dy = s1.y - s0.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - s0.x) * dx + (q.y - s0.y) * dy) / l2)) : 0;
      return Math.hypot(s0.x + t * dx - q.x, s0.y + t * dy - q.y);
    };
    const cr = (o: Point2D, a: Point2D, c: Point2D): number => (a.x - o.x) * (c.y - o.y) - (a.y - o.y) * (c.x - o.x);
    const touch = (s: { a: Point2D; c: Point2D }, u: { a: Point2D; c: Point2D }): boolean => {
      const d1 = cr(u.a, u.c, s.a), d2 = cr(u.a, u.c, s.c), d3 = cr(s.a, s.c, u.a), d4 = cr(s.a, s.c, u.c);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
      return ptSeg(s.a, u.a, u.c) <= tol || ptSeg(s.c, u.a, u.c) <= tol || ptSeg(u.a, s.a, s.c) <= tol || ptSeg(u.c, s.a, s.c) <= tol;
    };
    const order = segs.map((_, i) => i).sort((i, j) => Math.min(segs[i].a.x, segs[i].c.x) - Math.min(segs[j].a.x, segs[j].c.x));
    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      const s = segs[i];
      const maxX = Math.max(s.a.x, s.c.x) + tol, minY = Math.min(s.a.y, s.c.y) - tol, maxY = Math.max(s.a.y, s.c.y) + tol;
      for (let oj = oi + 1; oj < order.length; oj++) {
        const j = order[oj];
        const u = segs[j];
        if (Math.min(u.a.x, u.c.x) > maxX) break;
        if (Math.max(u.a.y, u.c.y) < minY || Math.min(u.a.y, u.c.y) > maxY || (i < nOutline && j < nOutline)) continue;
        if (touch(s, u)) {
          touches[i]++;
          touches[j]++;
        }
      }
    }
  }
  for (let i = nOutline; i < segs.length; i++) if (segs[i].s && touches[i] >= 2) besideSeg(segs[i].a, segs[i].c, sideOff);
  for (const e of roomDoc.entities) {
    if (e === self || selfParts.has(e) || e.type === 'line' || (e.type === 'polyline' && !e.closed)) continue;
    if (e.type === 'arc' || e.type === 'circle') {
      // curved walls: sample both sides at the middle of the curve
      const r = e.radius;
      const mid = e.type === 'arc' ? (e.startAngle + (((e.endAngle - e.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) / 2) : 0;
      for (const rr of [r - sideOff, r + sideOff]) if (rr > 0) samples.push(pt(e.center.x + rr * Math.cos(mid), e.center.y + rr * Math.sin(mid)));
      continue;
    }
    if (e.type === 'polyline' || e.type === 'mline') {
      const vs = e.type === 'mline' ? e.points : e.vertices;
      if (e.type === 'polyline' && e.closed && vs.length >= 3) {
        const ob = bboxFromPoints(vs as Point2D[]);
        if (ob.maxX < bb.minX || ob.minX > bb.maxX || ob.maxY < bb.minY || ob.minY > bb.maxY) continue;
        // an object (table, counter, cupboard): fixture-sized and against one wall at most. A closed polyline drawn
        // as a room (corner bathroom, rooms side by side) is a room like any other.
        const pa = polygonArea(vs as Point2D[]);
        const edgesTouched = new Set<number>();
        for (const v of vs) {
          for (let i = 0; i < P.length; i++) {
            const a = P[i], c = P[(i + 1) % P.length];
            const dx = c.x - a.x, dy = c.y - a.y;
            const l2 = dx * dx + dy * dy;
            const t = l2 > 0 ? Math.max(0, Math.min(1, ((v.x - a.x) * dx + (v.y - a.y) * dy) / l2)) : 0;
            if (Math.hypot(a.x + t * dx - v.x, a.y + t * dy - v.y) <= tol) edgesTouched.add(i);
          }
        }
        // fixture-sized (counter, cupboard, shower, bath, bed): at most 1.6 m deep and under a quarter of the
        // outline, in a corner or against one wall — never a wider strip from wall to opposite wall
        let opposite = false;
        const touched = [...edgesTouched];
        for (let x = 0; x < touched.length && !opposite; x++) {
          for (let y = x + 1; y < touched.length; y++) {
            const i = touched[x], j = touched[y];
            if ((i + 1) % P.length === j || (j + 1) % P.length === i) continue; // adjacent: a corner
            const ux = P[(i + 1) % P.length].x - P[i].x, uy = P[(i + 1) % P.length].y - P[i].y;
            const vx = P[(j + 1) % P.length].x - P[j].x, vy = P[(j + 1) % P.length].y - P[j].y;
            // Extra vertices along a straight wall create several edges pointing the same way.
            if (ux * vx + uy * vy < 0 && Math.abs(ux * vy - uy * vx) <= 0.1 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) {
              opposite = true;
              break;
            }
          }
        }
        // (a counter run from wall to opposite wall, up to 750 mm deep, is still a fixture)
        const depth = Math.min(ob.maxX - ob.minX, ob.maxY - ob.minY);
        const perMm = 1 / mmPerUnit(doc.settings.units);
        if (pa < outlineArea * 0.25 && depth <= 1600 * perMm && (!opposite || depth <= 750 * perMm)) {
          objects.push({ area: pa, ...ob });
          // a free-standing object never splits the room: only its outside matters
          if (edgesTouched.size === 0) continue;
          wallFixtureArea += pa;
        }
      }
      const off = e.type === 'mline' ? e.width / 2 + sideOff : sideOff;
      const segs = e.closed ? vs.length : vs.length - 1;
      for (let i = 0; i < segs; i++) besideSeg(vs[i], vs[(i + 1) % vs.length], off);
    }
  }
  // structural columns: their inside (or the triangles of their X lines) is never a room
  const columnBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  for (const e of doc.entities) if (e.type === 'insert' && roomBoundaryInsert(doc, e) === 'structure') columnBoxes.push(entityBBox(e, doc));
  {
    // uniform grid over all segments: a side sample with a line within half a wall thickness is dropped
    const r = wallMax / 2;
    const cell = Math.max(r * 4, size / 256);
    const gridMap = new Map<string, number[]>();
    const key = (ix: number, iy: number) => `${ix},${iy}`;
    segs.forEach((s, i) => {
      const x0 = Math.floor(Math.min(s.a.x, s.c.x) / cell), x1 = Math.floor(Math.max(s.a.x, s.c.x) / cell);
      const y0 = Math.floor(Math.min(s.a.y, s.c.y) / cell), y1 = Math.floor(Math.max(s.a.y, s.c.y) / cell);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) return; // very long lines: never near enough to matter here
      for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) {
        const k = key(ix, iy);
        const list = gridMap.get(k);
        if (list) list.push(i);
        else gridMap.set(k, [i]);
      }
    });
    const near = (q: Point2D): boolean => {
      const cx = Math.floor(q.x / cell), cy = Math.floor(q.y / cell);
      for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iy = cy - 1; iy <= cy + 1; iy++) {
        for (const i of gridMap.get(key(ix, iy)) ?? []) {
          const s = segs[i];
          const dx = s.c.x - s.a.x, dy = s.c.y - s.a.y;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - s.a.x) * dx + (q.y - s.a.y) * dy) / l2)) : 0;
          if (Math.hypot(s.a.x + t * dx - q.x, s.a.y + t * dy - q.y) < r) return true;
        }
      }
      return false;
    };
    for (const q of sideSamples) if (pointInPolygon(q, P) && !near(q)) samples.push(q);
  }
  const inRegion = (q: Point2D, loops: readonly Point2D[][]): boolean =>
    pointInPolygon(q, loops[0] as Point2D[]) && !loops.slice(1).some((h) => pointInPolygon(q, h as Point2D[]));
  const seen: Point2D[][][] = [];
  const found: Array<{ loops: Point2D[][]; inner: Point2D }> = [];
  for (const q of samples) {
    if (!pointInPolygon(q, P) || seen.some((l) => inRegion(q, l))) continue;
    const loops = detectEnclosedLoops(roomDoc, q);
    if (!loops || loops.length === 0) continue;
    const L = loops[0];
    const a = polygonArea(L);
    // the outline itself (same boundary, so the same area): remembered with its islands (no retracing for
    // every detail line in it), never counted
    seen.push(loops);
    if (Math.abs(a - outlineArea) <= outlineArea * 1e-6) continue;
    const lb = bboxFromPoints(L);
    if (objects.some((o) => Math.abs(o.area - a) <= a * 0.005 && Math.abs(o.minX - lb.minX) <= tol && Math.abs(o.maxX - lb.maxX) <= tol && Math.abs(o.minY - lb.minY) <= tol && Math.abs(o.maxY - lb.maxY) <= tol)) continue;
    // thin: no point of it is more than half a wall thickness from its sides (wall band piece, opening pocket)
    const label = roomLabelPoint(loops, q);
    if (label.clearance <= wallMax / 2) continue;
    if (columnBoxes.some((c) => lb.minX >= c.minX - tol && lb.maxX <= c.maxX + tol && lb.minY >= c.minY - tol && lb.maxY <= c.maxY + tol)) continue;
    // islands (a table drawn with lines): inside another room's outer loop → not a room; a new room holding
    // earlier ones replaces them. Tested with a point well inside each region (shared walls do not count).
    if (found.some((r) => pointInPolygon(label.point, r.loops[0] as Point2D[]))) continue;
    for (let k = found.length - 1; k >= 0; k--) if (pointInPolygon(found[k].inner, L as Point2D[])) found.splice(k, 1);
    found.push({ loops, inner: label.point });
  }
  return { count: found.length, rooms: found.map((r) => r.loops[0]), wallFixtureArea };
}

/** Segment a→c passes through or touches the box (Liang–Barsky). */
function segmentTouchesBox(a: Point2D, c: Point2D, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = c.x - a.x, dy = c.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as const) {
    if (p === 0) {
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

/** Only the entities near the box (room tracing inside an outline never needs the rest of the drawing). */
function clipToBox(d: CadDocument, box: { minX: number; minY: number; maxX: number; maxY: number }, pad: number): CadDocument {
  const entities = d.entities.filter((e) => {
    const b = entityBBox(e, d);
    return !(b.maxX < box.minX - pad || b.minX > box.maxX + pad || b.maxY < box.minY - pad || b.minY > box.maxY + pad);
  });
  return entities.length === d.entities.length ? d : { ...d, entities };
}

function interiorPointOf(poly: readonly Point2D[]): Point2D | null {
  const bb = bboxFromPoints(poly as Point2D[]);
  for (const f of [0.5, 0.37, 0.63, 0.25, 0.75]) {
    const y = bb.minY + (bb.maxY - bb.minY) * f;
    const xs: number[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((u, v) => u - v);
    if (xs.length >= 2) return pt((xs[0] + xs[1]) / 2, y);
  }
  return null;
}

/**
 * FR-042: Detect an enclosed room around `seedPt` and stamp a Room Name + Area tag guaranteed INSIDE the room.
 * The tag is two centred TEXT lines (name, area) on layer `A-ROOM`, sized to the room so it is readable.
 */
export interface RoomTagResult {
  partIds?: string[];
  doc: CadDocument;
  area: number;
  formattedArea: string;
  tagEntity: TextEntity | null;
  areaEntity: TextEntity | null;
  /** `skipIfTagged`: the room already has a room tag (text on A-ROOM) inside it — nothing was added */
  alreadyTagged?: boolean;
  /** Length of the room boundary along the wall faces, incl. closed openings (m or ft, like the area) */
  perimeter?: number;
  formattedPerimeter?: string;
  /** Door/wall openings closed along the wall face to find this room (drawing units) */
  openings?: RoomOpeningBridge[];
  /** No room: openings wider than the limit that leave it open (drawing units) */
  gaps?: RoomOpeningBridge[];
  /** No room: wall ends seen from the click point where the wall stops without anything across */
  openEnds?: Point2D[];
  /** No room: the click is inside a wall opening (between the two wall faces), not in a room */
  inOpening?: boolean;
  /** No room: the closed area around the click is too narrow or too small for a room (inside a wall or a column) */
  inWall?: boolean;
  /** True when at least one closed door opening separated this room from an enclosed neighboring room. */
  hasNeighbor?: boolean;
  /** The closed neighbor-facing openings (so one-click "Include next room" can open only these). */
  neighborBridges?: RoomOpeningBridge[];
  /** Openings left unclosed because splitting would be ambiguous (wide opening or multiple openings to the same neighbor). */
  ambiguousOpenings?: RoomOpeningBridge[];
  /** Why `ambiguousOpenings` were left unclosed ('wide' > limit or 'multiple' to the same neighbor). */
  ambiguousReason?: 'wide' | 'multiple';
  /** Number of already-placed neighbor room tags absorbed when replacing with the combined area. */
  absorbedTags?: number;
}

/** Openings up to this width are looked for to point out why a room stays open or crosses a wide passage. */
const ROOM_GAP_DIAGNOSIS_MM = 6000;
/** Wall thickness upper bound used when stepping across a double-line wall pocket to inspect the next room. */
const ROOM_WALL_MAX_THICK_MM = 700;

export interface RoomDetection {
  loops: Point2D[][] | null;
  openings: RoomOpeningBridge[];
  gaps: RoomOpeningBridge[];
  openEnds: Point2D[];
  inOpening: boolean;
  hasNeighbor?: boolean;
  neighborBridges?: RoomOpeningBridge[];
  ambiguousOpenings?: RoomOpeningBridge[];
  ambiguousReason?: 'wide' | 'multiple';
}

const openingScanCache = new WeakMap<CadDocument, Map<string, ReturnType<typeof findWallOpenings>>>();

function cachedOpenings(key: CadDocument, base: CadDocument, search: OpeningSearch): ReturnType<typeof findWallOpenings> {
  let byDoc = openingScanCache.get(key);
  if (!byDoc) {
    byDoc = new Map();
    openingScanCache.set(key, byDoc);
  }
  const k = `${search.maxWidth}|${search.singleLineWalls ? 1 : 0}|${search.anyAngle ? 1 : 0}`;
  let scan = byDoc.get(k);
  if (!scan) {
    scan = findWallOpenings(base, search);
    byDoc.set(k, scan);
  }
  return scan;
}

function withBridges(base: CadDocument, bridges: readonly RoomOpeningBridge[]): CadDocument {
  if (bridges.length === 0) return base;
  // on a layer that is on (the closing lines exist only for tracing, never in the drawing)
  const layer = base.entities.find((e) => isEntityVisible(e, base))?.layer ?? base.layers[0]?.name ?? '0';
  const lines = bridges.map((b): LineEntity => ({ ...makeBaseProps(base), layer, visible: true, id: createId(), type: 'line', p1: { ...b.a }, p2: { ...b.b } }));
  return { ...base, entities: [...base.entities, ...lines] };
}

/** The bridges lying on the boundary of the room `loop` (the openings that close this room). */
function bridgesOnLoop(loop: readonly Point2D[], bridges: readonly RoomOpeningBridge[], tol: number): RoomOpeningBridge[] {
  const onLoop = (q: Point2D): boolean => {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], c = loop[(i + 1) % loop.length];
      const dx = c.x - a.x, dy = c.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
      if (Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y) <= tol) return true;
    }
    return false;
  };
  return bridges.filter((b) => onLoop(pt((b.a.x + b.b.x) / 2, (b.a.y + b.b.y) / 2)) && onLoop(b.a) && onLoop(b.b));
}

function sameBridge(x: RoomOpeningBridge, y: RoomOpeningBridge, tol: number): boolean {
  return (
    (Math.hypot(x.a.x - y.a.x, x.a.y - y.a.y) <= tol && Math.hypot(x.b.x - y.b.x, x.b.y - y.b.y) <= tol) ||
    (Math.hypot(x.a.x - y.b.x, x.a.y - y.b.y) <= tol && Math.hypot(x.b.x - y.a.x, x.b.y - y.a.y) <= tol)
  );
}

/** True when `cand` matches an excluded opening bridge or its opposite-face partner on a double-line wall. */
function isExcludedBridge(cand: RoomOpeningBridge, excluded: readonly RoomOpeningBridge[], maxThick: number, tol: number): boolean {
  if (excluded.length === 0) return false;
  const cmx = (cand.a.x + cand.b.x) / 2;
  const cmy = (cand.a.y + cand.b.y) / 2;
  const cdx = cand.b.x - cand.a.x;
  const cdy = cand.b.y - cand.a.y;
  const clen = Math.hypot(cdx, cdy);
  for (const ex of excluded) {
    if (sameBridge(cand, ex, tol)) return true;
    const edx = ex.b.x - ex.a.x;
    const edy = ex.b.y - ex.a.y;
    const elen = Math.hypot(edx, edy);
    if (!(clen > tol && elen > tol)) continue;
    const ux = edx / elen;
    const uy = edy / elen;
    if (Math.abs((cdx / clen) * ux + (cdy / clen) * uy) < 0.95) continue;
    const vx = cmx - ex.a.x;
    const vy = cmy - ex.a.y;
    const along = vx * ux + vy * uy;
    const perp = Math.abs(vx * -uy + vy * ux);
    if (along >= -tol && along <= elen + tol && perp <= maxThick + tol && Math.abs(clen - elen) <= Math.max(maxThick, elen * 0.35)) {
      return true;
    }
  }
  return false;
}

function loopsNetArea(loops: readonly Point2D[][]): number {
  return Math.max(0, Math.abs(polygonArea(loops[0] as Point2D[])) - loops.slice(1).reduce((s, l) => s + Math.abs(polygonArea(l as Point2D[])), 0));
}

function isRoomSized(loops: readonly Point2D[][], refPt: Point2D, perMm: number): boolean {
  return roomLabelPoint(loops, refPt).clearance > 200 * perMm && loopsNetArea(loops) >= 0.5e6 * perMm * perMm;
}

/**
 * Stricter neighbor check for a one-sided single-line bridge (e.g. a partition stopping short of a cross wall):
 * requires a real room (> 700 mm wide and >= 0.8 m²) on the other side so a 600 mm kitchen counter or alcove never
 * splits a closed room.
 */
function isSubstantialNeighbor(loops: readonly Point2D[][], refPt: Point2D, perMm: number): boolean {
  return roomLabelPoint(loops, refPt).clearance > 350 * perMm && loopsNetArea(loops) >= 0.8e6 * perMm * perMm;
}

/** First ray-boundary crossing along `origin + t * dir` across outer + island loops (within `maxT`, or 0 if none). */
function rayExitDistance(origin: Point2D, dir: Point2D, loops: readonly Point2D[][], maxT: number, tol: number): number {
  let exitT = Infinity;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const sx = b.x - a.x;
      const sy = b.y - a.y;
      const den = dir.x * sy - dir.y * sx;
      if (Math.abs(den) < 1e-12) continue;
      const ax = a.x - origin.x;
      const ay = a.y - origin.y;
      const t = (ax * sy - ay * sx) / den;
      const u = (ax * dir.y - ay * dir.x) / den;
      if (t > tol && t <= maxT && u >= -1e-6 && u <= 1 + 1e-6 && t < exitT) exitT = t;
    }
  }
  return Number.isFinite(exitT) ? exitT : 0;
}

interface NeighborRoomInfo {
  loops: Point2D[][];
  probe: Point2D;
  substantial: boolean;
}

/**
 * Inspect what lies on the far side of a closed opening `bridge` on `roomLoops[0]`.
 * Steps across a double-line wall pocket (up to 700 mm) when present, and returns the neighboring enclosed room
 * (or null when the opening leads outside / into an outer drawing frame).
 */
function findNeighborAcrossBridge(
  bridgedDoc: CadDocument,
  roomLoops: readonly Point2D[][],
  bridge: RoomOpeningBridge,
  outerBoundary: readonly Point2D[] | null,
  outerFrame: readonly Point2D[] | null,
  perMm: number,
): NeighborRoomInfo | null {
  const isOuterFrameLoop = (cand: readonly Point2D[]) => {
    if (!outerFrame) return false;
    const fa = Math.abs(polygonArea(outerFrame as Point2D[]));
    const ca = Math.abs(polygonArea(cand as Point2D[]));
    return fa > 0 && Math.abs(ca - fa) <= fa * 0.02;
  };
  const dx = bridge.b.x - bridge.a.x;
  const dy = bridge.b.y - bridge.a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-9)) return null;
  const mid = pt((bridge.a.x + bridge.b.x) / 2, (bridge.a.y + bridge.b.y) / 2);
  let nx = -dy / len;
  let ny = dx / len;
  const step0 = 5 * perMm;
  const inRoom = (q: Point2D) => pointInPolygon(q, roomLoops[0] as Point2D[]) && !roomLoops.slice(1).some((h) => pointInPolygon(q, h as Point2D[]));
  if (inRoom(pt(mid.x + nx * step0, mid.y + ny * step0))) {
    nx = -nx;
    ny = -ny;
  }
  const probeAt = (d: number) => pt(mid.x + nx * d, mid.y + ny * d);
  const p1 = probeAt(15 * perMm);
  if (inRoom(p1)) return null;
  if (outerBoundary && !pointInPolygon(p1, outerBoundary as Point2D[])) return null;
  const loops1 = detectEnclosedLoops(bridgedDoc, p1);
  if (!loops1 || loops1.length === 0) return null;
  if (isRoomSized(loops1, p1, perMm) && !isOuterFrameLoop(loops1[0])) {
    return { loops: loops1, probe: p1, substantial: isSubstantialNeighbor(loops1, p1, perMm) };
  }
  // Thin door pocket or wall cavity between the two faces of a double-line wall: step past the opposite bridge into the next room.
  const exitT = rayExitDistance(mid, pt(nx, ny), loops1, (ROOM_WALL_MAX_THICK_MM + 50) * perMm, 2 * perMm);
  if (!(exitT > 0)) return null;
  const p2 = probeAt(exitT + 20 * perMm);
  if (inRoom(p2)) return null;
  if (outerBoundary && !pointInPolygon(p2, outerBoundary as Point2D[])) return null;
  const loops2 = detectEnclosedLoops(bridgedDoc, p2);
  if (!loops2 || loops2.length === 0) return null;
  if (!isRoomSized(loops2, p2, perMm) || isOuterFrameLoop(loops2[0])) return null;
  return { loops: loops2, probe: p2, substantial: isSubstantialNeighbor(loops2, p2, perMm) };
}

/**
 * The room around `seedPt` for ROOMTAG (click inside a room): measured to the wall faces, with narrow door
 * openings up to `maxOpening` (drawing units) closed along the wall face. Both double-line and single-line
 * partition walls between two rooms are detected without adding lines to the drawing. When an opening is
 * ambiguous (wider than `maxOpening`, or multiple openings into the same neighboring room), the whole area
 * is kept and the openings are reported instead of silently guessing.
 */
export function detectRoomAt(
  doc: CadDocument,
  seedPt: Point2D,
  maxOpening: number,
  options?: { excludeBridges?: readonly RoomOpeningBridge[]; skipAmbiguousCheck?: boolean },
): RoomDetection {
  const base = roomDetectionDoc(doc);
  const perMm = 1 / mmPerUnit(doc.settings.units);
  const tol = 1 * perMm;
  const maxThick = ROOM_WALL_MAX_THICK_MM * perMm;
  const excluded = options?.excludeBridges ?? [];
  const filterBridges = (list: readonly RoomOpeningBridge[]) =>
    excluded.length === 0 ? list : list.filter((b) => !isExcludedBridge(b, excluded, maxThick, tol));
  const thin = (loops: Point2D[][]) => roomLabelPoint(loops, seedPt).clearance <= 250 * perMm;

  // A closed outline (drawing frame, site boundary) found around the click is only a frame when walls standing
  // free inside it enclose the click without touching the frame.
  const frame = (loops: Point2D[][]): Point2D[] | null => {
    const L = loops[0];
    const area = polygonArea(L);
    for (const e of base.entities) {
      if (!isEntityVisible(e, base)) continue;
      const c = extractClosedLoop(e);
      if (c && c.length >= 3 && Math.abs(polygonArea(c) - area) <= area * 1e-3 && pointInPolygon(seedPt, c)) return c;
    }
    return null;
  };
  const touches = (L: readonly Point2D[], outline: readonly Point2D[]) =>
    L.some((q) => {
      for (let i = 0; i < outline.length; i++) if (distPointSeg(q, outline[i], outline[(i + 1) % outline.length]) <= tol) return true;
      return false;
    });
  /** `inner` lies free inside the frame-like `outer` result: it is the room (or the open room), not the frame */
  const freeInside = (inner: Point2D[][], outerFrame: Point2D[] | null) =>
    Boolean(outerFrame) && polygonArea(inner[0]) < polygonArea(outerFrame!) * 0.98 && !touches(inner[0], outerFrame!);

  /**
   * Inspect closed openings on `roomLoops` against `bridgedDoc` and find:
   * - which openings separate this room from an enclosed neighbor room (`neighborBridges`),
   * - whether 2+ openings connect to the SAME neighboring room (`multiBridges` -> ambiguous).
   */
  const classifyNeighbors = (
    bridgedDoc: CadDocument,
    roomLoops: Point2D[][],
    roomOpenings: readonly RoomOpeningBridge[],
    outerBoundary: readonly Point2D[] | null,
    outerFrame: readonly Point2D[] | null,
  ): { neighborBridges: RoomOpeningBridge[]; multiBridges: RoomOpeningBridge[]; hasUnsubstantialSingleCorner: boolean } => {
    const neighborBridges: RoomOpeningBridge[] = [];
    const groups: Array<{ nb: NeighborRoomInfo; bridges: RoomOpeningBridge[] }> = [];
    let hasUnsubstantialSingleCorner = false;
    for (const b of roomOpenings) {
      const nb = findNeighborAcrossBridge(bridgedDoc, roomLoops, b, outerBoundary, outerFrame, perMm);
      if (!nb) continue;
      if (b.single && !b.collinear && !nb.substantial) {
        hasUnsubstantialSingleCorner = true;
        continue;
      }
      neighborBridges.push(b);
      const existing = groups.find((g) => pointInPolygon(nb.probe, g.nb.loops[0]));
      if (existing) existing.bridges.push(b);
      else groups.push({ nb, bridges: [b] });
    }
    const multiBridges: RoomOpeningBridge[] = [];
    for (const g of groups) {
      if (g.bridges.length >= 2) multiBridges.push(...g.bridges);
    }
    return { neighborBridges, multiBridges, hasUnsubstantialSingleCorner };
  };

  /** Check whether `resultLoops` contains an unclosed wide passage (> maxOpening) into another real room. */
  const findAmbiguousWideOpenings = (
    workDoc: CadDocument,
    cacheKey: CadDocument,
    resultLoops: Point2D[][],
    extraExcluded: readonly RoomOpeningBridge[],
    outerFrame: readonly Point2D[] | null,
  ): RoomOpeningBridge[] => {
    if (options?.skipAmbiguousCheck || !(maxOpening > 0)) return [];
    const diagMax = Math.max(maxOpening, ROOM_GAP_DIAGNOSIS_MM * perMm);
    const wideScan = cachedOpenings(cacheKey, workDoc, { maxWidth: diagMax, singleLineWalls: true });
    const wideBridges = filterBridges(wideScan.bridges).filter(
      (b) => extraExcluded.length === 0 || !isExcludedBridge(b, extraExcluded, maxThick, tol),
    );
    if (!wideBridges.some((b) => b.width > maxOpening + tol)) return [];
    const wideDoc = withBridges(workDoc, wideBridges);
    const wideLoops = detectEnclosedLoops(wideDoc, seedPt);
    if (!wideLoops || wideLoops.length === 0) return [];
    const resArea = Math.abs(polygonArea(resultLoops[0]));
    const wideArea = Math.abs(polygonArea(wideLoops[0]));
    if (!(wideArea < resArea * 0.98) || !isRoomSized(wideLoops, seedPt, perMm)) return [];
    const onLoop = bridgesOnLoop(wideLoops[0], wideBridges, tol).filter((b) => b.width > maxOpening + tol);
    const valid: RoomOpeningBridge[] = [];
    for (const b of onLoop) {
      const nb = findNeighborAcrossBridge(wideDoc, wideLoops, b, resultLoops[0], outerFrame, perMm);
      if (!nb) continue;
      if (b.single && !b.collinear && !nb.substantial) continue;
      valid.push(b);
    }
    return valid;
  };

  // Step 1: check whether the area around `seedPt` is already enclosed without any opening bridges.
  const rawLoops = detectEnclosedLoops(base, seedPt);
  if (rawLoops && rawLoops.length > 0) {
    const rawFrame = frame(rawLoops);
    const rawArea = Math.abs(polygonArea(rawLoops[0]));
    // Clip to the enclosed area's neighbourhood on large plans (>200 entities) so opening checks stay O(room).
    const clipPad = Math.max(maxOpening, ROOM_GAP_DIAGNOSIS_MM * perMm) + 1000 * perMm;
    const workDoc = base.entities.length > 200 ? clipToBox(base, bboxFromPoints(rawLoops[0]), clipPad) : base;
    const cacheKey = workDoc === base ? doc : workDoc;

    // Step 1a: check if narrow openings (<= maxOpening) divide `rawLoops` into the clicked room.
    // Prefer double-line walls first, then collinear single-line walls (door in a partition), then corner single-line
    // doors (only accepted when a substantial room lies on the other side, protecting counters/alcoves).
    if (maxOpening > 0) {
      const fullScan = cachedOpenings(cacheKey, workDoc, { maxWidth: maxOpening, singleLineWalls: true });
      const allNarrow = filterBridges(fullScan.bridges);
      const stages: Array<readonly RoomOpeningBridge[]> = [];
      const doubleOnly = allNarrow.filter((b) => !b.single);
      const doubleAndCollinear = allNarrow.filter((b) => !b.single || b.collinear);
      if (doubleOnly.length > 0) stages.push(doubleOnly);
      if (doubleAndCollinear.length > doubleOnly.length) stages.push(doubleAndCollinear);
      if (allNarrow.length > doubleAndCollinear.length) stages.push(allNarrow);

      let chosen: { loops: Point2D[][]; openings: RoomOpeningBridge[]; bridges: readonly RoomOpeningBridge[]; bridgedDoc: CadDocument } | null = null;
      for (const stageBridges of stages) {
        const bridgedDoc = withBridges(workDoc, stageBridges);
        const subLoops = detectEnclosedLoops(bridgedDoc, seedPt);
        if (!subLoops || subLoops.length === 0) continue;
        const subArea = Math.abs(polygonArea(subLoops[0]));
        const openings = bridgesOnLoop(subLoops[0], stageBridges, tol);
        if (openings.length > 0 && thin(subLoops)) {
          return { loops: null, openings: [], gaps: [], openEnds: [], inOpening: true };
        }
        if (subArea < rawArea * 0.99 && openings.length > 0 && isRoomSized(subLoops, seedPt, perMm)) {
          // If this stage relies on a one-sided single-line corner bridge, require a substantial room on the far side
          // (or a free-standing room inside an outer drawing frame).
          const isFreeInFrame = freeInside(subLoops, rawFrame);
          const hasCornerSingle = openings.some((b) => b.single && !b.collinear);
          if (!isFreeInFrame && hasCornerSingle) {
            const cornerOk = openings
              .filter((b) => b.single && !b.collinear)
              .every((b) => Boolean(findNeighborAcrossBridge(bridgedDoc, subLoops, b, rawLoops[0], rawFrame, perMm)?.substantial));
            if (!cornerOk) continue;
          }
          chosen = { loops: subLoops, openings, bridges: stageBridges, bridgedDoc };
          // Keep checking later stages only if a finer valid split exists (e.g. double outer + single partition)
        }
      }

      if (chosen) {
        const { neighborBridges, multiBridges } = classifyNeighbors(chosen.bridgedDoc, chosen.loops, chosen.openings, rawLoops[0], rawFrame);
        if (multiBridges.length > 0) {
          // Multiple openings connect to the same neighboring room: ambiguous — do not silently split them.
          const keptBridges = chosen.bridges.filter((b) => !isExcludedBridge(b, multiBridges, maxThick, tol));
          const mergedDoc = withBridges(workDoc, keptBridges);
          const mergedLoops = keptBridges.length > 0 ? detectEnclosedLoops(mergedDoc, seedPt) ?? rawLoops : rawLoops;
          const keptOpenings = bridgesOnLoop(mergedLoops[0], keptBridges, tol);
          const keptNeighbors = keptOpenings.length > 0
            ? classifyNeighbors(mergedDoc, mergedLoops, keptOpenings, rawLoops[0], rawFrame).neighborBridges
            : [];
          return {
            loops: mergedLoops,
            openings: keptOpenings,
            gaps: [],
            openEnds: [],
            inOpening: false,
            hasNeighbor: keptNeighbors.length > 0,
            ...(keptNeighbors.length > 0 ? { neighborBridges: keptNeighbors } : {}),
            ambiguousOpenings: multiBridges,
            ambiguousReason: 'multiple',
          };
        }
        // Check if the chosen room itself still spans a wide opening (> maxOpening) into another room
        const wideAmbiguous = findAmbiguousWideOpenings(workDoc, cacheKey, chosen.loops, [], rawFrame);
        return {
          loops: chosen.loops,
          openings: chosen.openings,
          gaps: [],
          openEnds: [],
          inOpening: false,
          hasNeighbor: neighborBridges.length > 0,
          ...(neighborBridges.length > 0 ? { neighborBridges } : {}),
          ...(wideAmbiguous.length > 0 ? { ambiguousOpenings: wideAmbiguous, ambiguousReason: 'wide' as const } : {}),
        };
      }
    }

    // Step 1b: No narrow opening split `rawLoops`. Check if `rawLoops` is an outer drawing frame around an open room
    // whose door is wider than `maxOpening` (e.g. lineRoom({ door: [500, 2300], frame: true })).
    if (rawFrame) {
      const wideDiag = cachedOpenings(cacheKey, workDoc, {
        maxWidth: Math.max(maxOpening, ROOM_GAP_DIAGNOSIS_MM * perMm),
        singleLineWalls: true,
        anyAngle: true,
      });
      const wideBridges = filterBridges(wideDiag.bridges);
      const wideDoc = withBridges(workDoc, wideBridges);
      const wideLoops = detectEnclosedLoops(wideDoc, seedPt);
      if (wideLoops && wideLoops.length > 0 && !thin(wideLoops) && freeInside(wideLoops, rawFrame)) {
        const closable = cachedOpenings(cacheKey, workDoc, { maxWidth: maxOpening, singleLineWalls: true });
        const gaps = bridgesOnLoop(wideLoops[0], wideBridges, tol).filter(
          (g) => !closable.bridges.some((c) => sameBridge(c, g, tol)),
        );
        // Only treat as an open exterior door inside a drawing frame when the gap leads to the frame itself, not to a neighboring room!
        const hasRealNeighbor = gaps.some((g) => Boolean(findNeighborAcrossBridge(wideDoc, wideLoops, g, rawLoops[0], rawFrame, perMm)));
        if (gaps.length > 0 && !hasRealNeighbor) return { loops: null, openings: [], gaps, openEnds: [], inOpening: false };
      }
    }

    // Step 1c: Check if `rawLoops` is an open-plan area crossing a wide opening (> maxOpening) into another room.
    const wideAmbiguous = findAmbiguousWideOpenings(workDoc, cacheKey, rawLoops, [], rawFrame);
    return {
      loops: rawLoops,
      openings: [],
      gaps: [],
      openEnds: [],
      inOpening: false,
      ...(wideAmbiguous.length > 0 ? { ambiguousOpenings: wideAmbiguous, ambiguousReason: 'wide' as const } : {}),
    };
  }

  // Step 2: Area is open to the outside without bridges (e.g. a single room with an open exterior door, or a
  // multi-room plan whose exterior door is also open).
  let wallBridges = -1;
  for (const singleLineWalls of [false, true]) {
    if (!(maxOpening > 0)) break;
    const scan = cachedOpenings(doc, base, { maxWidth: maxOpening, singleLineWalls });
    const bridges = filterBridges(scan.bridges);
    if (singleLineWalls && bridges.length === wallBridges) break;
    wallBridges = bridges.length;
    if (bridges.length === 0) continue;
    const bridgedDoc = withBridges(base, bridges);
    const loops = detectEnclosedLoops(bridgedDoc, seedPt);
    if (!loops || loops.length === 0) continue;
    const openings = bridgesOnLoop(loops[0], bridges, tol);
    if (openings.length > 0 && thin(loops)) return { loops: null, openings: [], gaps: [], openEnds: [], inOpening: true };
    const { neighborBridges, multiBridges } = classifyNeighbors(bridgedDoc, loops, openings, null, null);
    if (multiBridges.length > 0) {
      const keptBridges = bridges.filter((b) => !isExcludedBridge(b, multiBridges, maxThick, tol));
      const mergedDoc = withBridges(base, keptBridges);
      const mergedLoops = detectEnclosedLoops(mergedDoc, seedPt);
      if (mergedLoops && mergedLoops.length > 0) {
        const keptOpenings = bridgesOnLoop(mergedLoops[0], keptBridges, tol);
        const keptNeighbors = classifyNeighbors(mergedDoc, mergedLoops, keptOpenings, null, null).neighborBridges;
        return {
          loops: mergedLoops,
          openings: keptOpenings,
          gaps: [],
          openEnds: [],
          inOpening: false,
          hasNeighbor: keptNeighbors.length > 0,
          ...(keptNeighbors.length > 0 ? { neighborBridges: keptNeighbors } : {}),
          ambiguousOpenings: multiBridges,
          ambiguousReason: 'multiple',
        };
      }
    }
    const wideAmbiguous = findAmbiguousWideOpenings(bridgedDoc, bridgedDoc, loops, [], null);
    return {
      loops,
      openings,
      gaps: [],
      openEnds: [],
      inOpening: false,
      hasNeighbor: neighborBridges.length > 0,
      ...(neighborBridges.length > 0 ? { neighborBridges } : {}),
      ...(wideAmbiguous.length > 0 ? { ambiguousOpenings: wideAmbiguous, ambiguousReason: 'wide' as const } : {}),
    };
  }

  // Step 3: Still open — diagnose the opening(s) or open wall ends that prevent a closed room.
  const wide = cachedOpenings(doc, base, { maxWidth: Math.max(maxOpening, ROOM_GAP_DIAGNOSIS_MM * perMm), singleLineWalls: true, anyAngle: true });
  const wideBridges = filterBridges(wide.bridges);
  const loops = detectEnclosedLoops(withBridges(base, wideBridges), seedPt);
  if (loops && loops.length > 0 && !thin(loops)) {
    const closable = cachedOpenings(doc, base, { maxWidth: maxOpening, singleLineWalls: true });
    const gaps = bridgesOnLoop(loops[0], wideBridges, tol).filter((g) => !closable.bridges.some((c) => sameBridge(c, g, tol)));
    if (gaps.length > 0) return { loops: null, openings: [], gaps, openEnds: [], inOpening: false };
  }
  return { loops: null, openings: [], gaps: [], openEnds: wallEndsSeenFrom(base, seedPt, wide.ends), inOpening: false };
}

function distPointSeg(q: Point2D, a: Point2D, c: Point2D): number {
  const dx = c.x - a.x, dy = c.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y);
}

/** The (up to 4) nearest wall ends that can be seen from `seed` without crossing a line: where the room is open. */
function wallEndsSeenFrom(base: CadDocument, seed: Point2D, ends: readonly Point2D[]): Point2D[] {
  if (ends.length === 0) return [];
  const perMm = 1 / mmPerUnit(base.settings.units);
  const tol = 1 * perMm;
  const segs: Array<[Point2D, Point2D]> = [];
  for (const e of base.entities) {
    if (e.type === 'hatch' || e.type === 'text' || e.type === 'mtext' || e.type === 'dimension' || e.type === 'image' || !isEntityVisible(e, base)) continue;
    for (const pr of entityToPrimitives(e, base)) if (pr.kind === 'segment') segs.push([pr.p1, pr.p2]);
  }
  const crosses = (a: Point2D, b: Point2D): boolean => {
    const dx = b.x - a.x, dy = b.y - a.y;
    for (const [p, q] of segs) {
      // lines through the end itself are its own wall
      if (Math.hypot(p.x - b.x, p.y - b.y) <= tol || Math.hypot(q.x - b.x, q.y - b.y) <= tol) continue;
      const ux = q.x - p.x, uy = q.y - p.y;
      const den = dx * uy - dy * ux;
      if (Math.abs(den) < 1e-12) continue;
      const ax = p.x - a.x, ay = p.y - a.y;
      const t = (ax * uy - ay * ux) / den;
      const u = (ax * dy - ay * dx) / den;
      if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) return true;
    }
    return false;
  };
  const sorted = [...ends].sort((p, q) => Math.hypot(p.x - seed.x, p.y - seed.y) - Math.hypot(q.x - seed.x, q.y - seed.y));
  const seen: Point2D[] = [];
  for (const p of sorted.slice(0, 40)) {
    if (seen.some((s) => Math.hypot(s.x - p.x, s.y - p.y) <= 50 * perMm)) continue;
    if (!crosses(seed, p)) seen.push(p);
    if (seen.length >= 4) break;
  }
  return seen;
}

export function createRoomAreaTag(
  doc: CadDocument,
  seedPt: Point2D,
  roomName = 'ROOM',
  options?: { decimalComma?: boolean; skipIfTagged?: boolean; roomDoc?: CadDocument; maxOpening?: number },
): RoomTagResult {
  if (options?.roomDoc) {
    const loops = detectEnclosedLoops(options.roomDoc, seedPt);
    if (!loops || loops.length === 0) return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null };
    return stampRoomTag(doc, loops, seedPt, roomName, options);
  }
  const maxOpening = options?.maxOpening ?? roomOpeningLimitInUnits(doc.settings.units, DEFAULT_ROOM_OPENING_MM);
  const found = detectRoomAt(doc, seedPt, maxOpening);
  if (!found.loops) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null, gaps: found.gaps, openEnds: found.openEnds, inOpening: found.inOpening };
  }
  // A closed band between two wall faces, or the inside of a column, is no room: at most 400 mm wide or under 0.5 m²
  const perMm = 1 / mmPerUnit(doc.settings.units);
  if (!isRoomSized(found.loops, seedPt, perMm)) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null, inWall: true };
  }
  return {
    ...stampRoomTag(doc, found.loops, seedPt, roomName, options),
    openings: found.openings,
    ...(found.hasNeighbor ? { hasNeighbor: true } : {}),
    ...(found.neighborBridges && found.neighborBridges.length > 0 ? { neighborBridges: found.neighborBridges } : {}),
    ...(found.ambiguousOpenings && found.ambiguousOpenings.length > 0
      ? { ambiguousOpenings: found.ambiguousOpenings, ambiguousReason: found.ambiguousReason }
      : {}),
  };
}

/** Only a complete, unchanged label made by ROOMTAG can be removed. Never infer ownership from text or proximity. */
// Check for edits without embedding a second copy of the original text in the project.
function roomPartSignature(e: CadEntity): string {
  const value = roomPartValues(e);
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return e.id + ':' + hash;
}

function roomPartValues(e: CadEntity): string {
  if (e.type === 'text') return JSON.stringify([e.id, e.text, e.position.x, e.position.y, e.height, e.rotation]);
  if (e.type === 'leader') return JSON.stringify([e.id, e.text, e.points.map(p => [p.x, p.y])]);
  return '';
}

function completeRoomTags(doc: CadDocument) {
  const groups = new Map<string, CadEntity[]>();
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const e of doc.entities) {
    if (seen.has(e.id)) duplicate.add(e.id);
    seen.add(e.id);
    if (!e.roomTagPart) continue;
    const owner = e.roomTagPart.areaId;
    const parts = groups.get(owner);
    if (parts) parts.push(e);
    else groups.set(owner, [e]);
  }
  const tags: { ids: string[]; anchor: Point2D }[] = [];
  for (const [owner, parts] of groups) {
    const area = parts.find(e => e.id === owner);
    if (area?.type !== 'text' || !ROOM_TAG_AREA_RE.test(area.text) || parts.length < 2) continue;
    if (parts.some(e => duplicate.has(e.id) || e.layer.toLowerCase() !== ROOM_TAG_LAYER.toLowerCase() ||
      (e.type !== 'leader' && e.type !== 'text') || isEntityLocked(e, doc) ||
      e.roomTagPart?.count !== parts.length || e.roomTagPart.signature !== roomPartSignature(e))) continue;
    const leader = parts.find(e => e.type === 'leader');
    tags.push({ ids: parts.map(e => e.id), anchor: leader?.points[0] ?? area.position });
  }
  return tags;
}

/**
 * One-click "Include next room": replace the just-placed room tag (`replacedIds`) — plus any already-placed
 * room tag inside the merged area — with one clean tag for the combined area that leaves the closed
 * neighbor-facing opening(s) open (while keeping any exterior door openings closed).
 */
export function replaceRoomTagWithFullArea(
  doc: CadDocument,
  seedPt: Point2D,
  roomName: string,
  replacedIds: readonly string[],
  options?: { decimalComma?: boolean; maxOpening?: number; excludedBridges?: readonly RoomOpeningBridge[] },
): RoomTagResult {
  const tags = completeRoomTags(doc);
  const drop = new Set(replacedIds);
  const own = tags.find(t => t.ids.length === drop.size && t.ids.every(id => drop.has(id)));
  if (!own) return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null };
  const cleanDoc: CadDocument = drop.size > 0 ? { ...doc, entities: doc.entities.filter((e) => !drop.has(e.id)) } : doc;
  const maxOpening = options?.maxOpening ?? roomOpeningLimitInUnits(cleanDoc.settings.units, DEFAULT_ROOM_OPENING_MM);
  const excluded = options?.excludedBridges ?? [];
  const found = detectRoomAt(cleanDoc, seedPt, maxOpening, { excludeBridges: excluded, skipAmbiguousCheck: true });
  const loops = found.loops ?? detectEnclosedLoops(roomDetectionDoc(cleanDoc), seedPt);
  if (!loops || loops.length === 0) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null };
  }
  const inside = (p: Point2D) => pointInPolygon(p, loops[0]) && !loops.slice(1).some(h => pointInPolygon(p, h));
  if (!inside(own.anchor)) return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null };
  const absorbed = tags.filter(t => t !== own && inside(t.anchor));
  const ids = new Set(absorbed.flatMap(t => t.ids));
  const mergedBase = ids.size ? { ...cleanDoc, entities: cleanDoc.entities.filter(e => !ids.has(e.id)) } : cleanDoc;
  return {
    ...stampRoomTag(mergedBase, loops, seedPt, roomName, { decimalComma: options?.decimalComma, skipIfTagged: false }),
    openings: found.openings,
    absorbedTags: absorbed.length,
  };
}

/** The area line of a room tag ("23.52 m²", "23,52 m²", "120.00 ft²") — plain notes on A-ROOM do not count. */
const ROOM_TAG_AREA_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:m²|ft²|m2|ft2)\s*$/;

/** A room tag (its area line or moved-tag leader on layer A-ROOM, even while that layer is off) already inside `loops`. */
function roomAlreadyTagged(doc: CadDocument, loops: readonly Point2D[][]): boolean {
  const bb = bboxFromPoints(loops[0] as Point2D[]);
  const insideRoom = (q: Point2D): boolean => {
    if (q.x < bb.minX || q.x > bb.maxX || q.y < bb.minY || q.y > bb.maxY) return false;
    return pointInPolygon(q, loops[0] as Point2D[]) && !loops.slice(1).some((h) => pointInPolygon(q, h as Point2D[]));
  };
  for (const e of doc.entities) {
    if (e.layer.toLowerCase() !== ROOM_TAG_LAYER.toLowerCase()) continue;
    if ((e.type === 'text' || e.type === 'mtext') && ROOM_TAG_AREA_RE.test(e.text) && insideRoom(e.position)) {
      return true;
    }
    if (e.type === 'leader' && e.points.length >= 2 && insideRoom(e.points[0])) {
      return true;
    }
  }
  return false;
}

/** Point inside the room (outer loop minus islands) with the most clearance to its walls. */
function roomLabelPoint(loops: readonly Point2D[][], seedPt: Point2D): { point: Point2D; clearance: number } {
  const outer = loops[0] as Point2D[];
  const holes = loops.slice(1) as Point2D[][];
  const bb = bboxFromPoints(outer);
  const clearance = (q: Point2D): number => {
    if (!pointInPolygon(q, outer) || holes.some((h) => pointInPolygon(q, h))) return -1;
    let best = Infinity;
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], c = loop[(i + 1) % loop.length];
        const dx = c.x - a.x, dy = c.y - a.y;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
        best = Math.min(best, Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y));
      }
    }
    return best;
  };
  let bestPt: Point2D = { ...seedPt };
  let bestC = clearance(seedPt);
  const consider = (q: Point2D) => {
    const c = clearance(q);
    if (c > bestC) {
      bestC = c;
      bestPt = q;
    }
  };
  consider(pt((bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2));
  for (let k = 1; k < 10; k++) {
    const y = bb.minY + ((bb.maxY - bb.minY) * k) / 10;
    const xs: number[] = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], c = loop[(i + 1) % loop.length];
        if ((a.y <= y && c.y > y) || (c.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (c.y - a.y)) * (c.x - a.x));
      }
    }
    xs.sort((u, v) => u - v);
    for (let i = 0; i + 1 < xs.length; i += 2) consider(pt((xs[i] + xs[i + 1]) / 2, y));
  }
  return { point: bestPt, clearance: Math.max(0, bestC) };
}

/** Rendered width of a label line (sans-serif with capitals of the text height; wide glyphs & CJK count wider). */
function labelTextWidth(text: string, height: number, bold: boolean): number {
  let em = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x2e80) em += 1.05;
    else if ('WM@%mw'.includes(ch)) em += 0.95;
    else if ("il.,:;|!'1Ijtf".includes(ch)) em += 0.32;
    else if (ch === ' ') em += 0.3;
    else if (ch >= 'A' && ch <= 'Z') em += 0.72;
    else em += 0.6;
  }
  return em * height * TEXT_DISPLAY_FONT_SCALE * (bold ? 1.06 : 1);
}

/** Horizontal interior chord span `[xLeft, xRight]` of `loops` containing `(x, y)`, or 0 if outside. */
function roomHorizontalSpanAt(loops: readonly Point2D[][], p: Point2D): number {
  const xs: number[] = [];
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], c = loop[(i + 1) % loop.length];
      if ((a.y <= p.y && c.y > p.y) || (c.y <= p.y && a.y > p.y)) {
        xs.push(a.x + ((p.y - a.y) / (c.y - a.y)) * (c.x - a.x));
      }
    }
  }
  xs.sort((u, v) => u - v);
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (p.x >= xs[i] - 1e-6 && p.x <= xs[i + 1] + 1e-6) return Math.max(0, xs[i + 1] - xs[i]);
  }
  return 0;
}

/** Interior placement candidates in a room: widest-clearance point first, then horizontal/vertical scanline midpoints sorted by horizontal span. */
function roomLabelCandidates(loops: readonly Point2D[][], primary: Point2D): Point2D[] {
  const outer = loops[0] as Point2D[];
  const holes = loops.slice(1) as Point2D[][];
  const bb = bboxFromPoints(outer);
  const scored: Array<{ point: Point2D; span: number }> = [];
  const inside = (q: Point2D) => pointInPolygon(q, outer) && !holes.some((h) => pointInPolygon(q, h));
  const add = (q: Point2D) => {
    if (!inside(q)) return;
    scored.push({ point: q, span: roomHorizontalSpanAt(loops, q) });
  };
  for (let k = 1; k < 12; k++) {
    const y = bb.minY + ((bb.maxY - bb.minY) * k) / 12;
    const xs: number[] = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], c = loop[(i + 1) % loop.length];
        if ((a.y <= y && c.y > y) || (c.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (c.y - a.y)) * (c.x - a.x));
      }
    }
    xs.sort((u, v) => u - v);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      add(pt((xs[i] + xs[i + 1]) / 2, y));
    }
  }
  // Also probe near the top/bottom 5%..95% in case a narrow horizontal wing sits right at the edge (e.g. L-corridor)
  for (const frac of [0.025, 0.05, 0.95, 0.975]) {
    const y = bb.minY + (bb.maxY - bb.minY) * frac;
    const xs: number[] = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], c = loop[(i + 1) % loop.length];
        if ((a.y <= y && c.y > y) || (c.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (c.y - a.y)) * (c.x - a.x));
      }
    }
    xs.sort((u, v) => u - v);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      add(pt((xs[i] + xs[i + 1]) / 2, y));
    }
  }
  scored.sort((a, b) => b.span - a.span);
  const out: Point2D[] = [primary];
  for (const s of scored) {
    if (!out.some((p) => dist(p, s.point) < 1e-3)) out.push(s.point);
  }
  return out;
}

/**
 * Wrap a room name into multiple lines so each line stays within `maxWidth` (without ever shrinking font height).
 * Splits cleanly on spaces, slashes (`Hall / Kontor` -> `Hall /`, `Kontor`), hyphens, or CJK boundaries.
 */
function wrapRoomTagName(name: string, maxWidth: number, height: number): string[] {
  if (maxWidth <= 0 || labelTextWidth(name, height, true) <= maxWidth) return [name];
  // Tokenize preserving natural break boundaries (keep `/` and `-` with the preceding word when space-separated or inline)
  const rawWords = name.split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    if ((w === '/' || w === '-' || w === '–') && tokens.length > 0) {
      tokens[tokens.length - 1] = `${tokens[tokens.length - 1]} ${w}`;
    } else if (w.includes('/') && !w.startsWith('/') && !w.endsWith('/')) {
      const parts = w.split('/');
      parts.forEach((p, idx) => {
        if (p) tokens.push(idx < parts.length - 1 ? `${p}/` : p);
      });
    } else if (w.includes('-') && !w.startsWith('-') && !w.endsWith('-')) {
      const parts = w.split('-');
      parts.forEach((p, idx) => {
        if (p) tokens.push(idx < parts.length - 1 ? `${p}-` : p);
      });
    } else {
      tokens.push(w);
    }
  }
  if (tokens.length <= 1) {
    // Single token: if it contains CJK characters, wrap between characters
    const chars = Array.from(name);
    if (chars.length > 1 && chars.some((c) => (c.codePointAt(0) ?? 0) >= 0x2e80)) {
      const lines: string[] = [];
      let cur = '';
      for (const ch of chars) {
        const next = cur + ch;
        if (cur && labelTextWidth(next, height, true) > maxWidth) {
          lines.push(cur);
          cur = ch;
        } else {
          cur = next;
        }
      }
      if (cur) lines.push(cur);
      return lines;
    }
    return [name];
  }
  const lines: string[] = [];
  let cur = tokens[0];
  for (let i = 1; i < tokens.length; i++) {
    const cand = `${cur} ${tokens[i]}`;
    if (labelTextWidth(cand, height, true) <= maxWidth) {
      cur = cand;
    } else {
      lines.push(cur);
      cur = tokens[i];
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** The box (centre c, half sizes hw × hh) lies inside the room: corners inside, no wall edge through it. */
function rectInRoom(loops: readonly Point2D[][], c: Point2D, hw: number, hh: number): boolean {
  const x0 = c.x - hw, x1 = c.x + hw, y0 = c.y - hh, y1 = c.y + hh;
  const corners = [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
  const outer = loops[0] as Point2D[];
  const holes = loops.slice(1) as Point2D[][];
  if (corners.some((q) => !pointInPolygon(q, outer) || holes.some((h) => pointInPolygon(q, h)))) return false;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], d = loop[(i + 1) % loop.length];
      // Liang–Barsky: does the edge a→d pass through the box?
      let t0 = 0, t1 = 1;
      const dx = d.x - a.x, dy = d.y - a.y;
      let hit = true;
      for (const [pp, qq] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as const) {
        if (pp === 0) {
          if (qq < 0) { hit = false; break; }
        } else {
          const r = qq / pp;
          if (pp < 0) { if (r > t1) { hit = false; break; } if (r > t0) t0 = r; }
          else { if (r < t0) { hit = false; break; } if (r < t1) t1 = r; }
        }
      }
      if (hit && t1 - t0 > 1e-12) return false;
    }
  }
  return true;
}

function stampRoomTag(
  doc: CadDocument,
  loops: readonly Point2D[][],
  seedPt: Point2D,
  roomName: string,
  options?: { decimalComma?: boolean; skipIfTagged?: boolean },
  /** The outline entity the outer loop samples, when known. */
  sources?: readonly (CadEntity | null)[],
): RoomTagResult {
  if (options?.skipIfTagged && roomAlreadyTagged(doc, loops)) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null, alreadyTagged: true };
  }
  // Each loop exactly when it is the outline of a polyline with arcs, a circle or an ellipse (area-polylinjebuer-01).
  const measured = loops.map((l, i) => exactLoopMeasure(doc, l, sources?.[i] ?? null));
  const rawArea = Math.max(
    0,
    Math.abs(measured[0].signedArea) - measured.slice(1).reduce((s, m) => s + Math.abs(m.signedArea), 0),
  );
  const unit = doc.settings.units;
  let displayVal = rawArea;
  let unitLbl = 'm²';
  if (unit === 'mm') displayVal = rawArea / 1_000_000;
  else if (unit === 'cm') displayVal = rawArea / 10_000;
  else if (unit === 'in') {
    displayVal = rawArea / 144;
    unitLbl = 'ft²';
  } else if (unit === 'ft') {
    unitLbl = 'ft²';
  }
  const formattedArea = `${formatDecimal(displayVal, 2, Boolean(options?.decimalComma))} ${unitLbl}`;
  // the outer boundary along the wall faces (closed openings included), in m or ft like the area
  const rawPerimeter = measured[0].length;
  const perimeter = unit === 'in' ? rawPerimeter / 12 : unit === 'ft' ? rawPerimeter : (rawPerimeter * mmPerUnit(unit)) / 1000;
  const formattedPerimeter = `${formatDecimal(perimeter, 2, Boolean(options?.decimalComma))} ${unit === 'in' || unit === 'ft' ? 'ft' : 'm'}`;

  const bb = bboxFromPoints(loops[0] as Point2D[]);
  // Fixed paper text height across all rooms at the drawing's scale (never shrunk to unreadable).
  const label = roomLabelPoint(loops, seedPt);
  const anchorPt = label.point;
  const name = roomName.trim() || 'ROOM';
  const h = computeRoomTagTextHeightForDoc(doc);
  const areaH = h * ROOM_TAG_AREA_RATIO;
  const lineStep = h * TEXT_LINE_PITCH;

  const blockMetrics = (lines: readonly string[]) => {
    const maxNameW = lines.reduce((m, l) => Math.max(m, labelTextWidth(l, h, true)), 0);
    const hw = Math.max(maxNameW, labelTextWidth(formattedArea, areaH, false)) / 2;
    if (lines.length === 1) {
      // Name baseline +0.15 h (cap top +1.15 h), area baseline -1.15 h (descenders ~ -1.35 h)
      return { hw, hh: h * 1.25, centerYOffset: -0.1 * h, firstLineYOffset: h * 0.15, areaYOffset: -h * 1.15 };
    }
    const extraH = (lines.length - 1) * lineStep;
    const totalH = extraH + h * 2.3 + areaH * 0.25;
    const bottomNameY = -(totalH / 2) + h * 1.3 + areaH * 0.25;
    return {
      hw,
      hh: totalH / 2,
      centerYOffset: 0,
      firstLineYOffset: bottomNameY + extraH,
      areaYOffset: bottomNameY - h * 1.3,
    };
  };

  const fitsAt = (pos: Point2D, lines: readonly string[]) => {
    const m = blockMetrics(lines);
    return rectInRoom(loops, pt(pos.x, pos.y + m.centerYOffset), m.hw, m.hh);
  };

  // 1) Try single-line name inside the room (starting at widest clearance, then other interior candidates).
  // 2) If it doesn't fit on one line, wrap onto multiple lines and try interior candidates.
  // 3) If even wrapped text doesn't fit inside a tiny room, move the tag cleanly outside with a leader.
  const candidates = roomLabelCandidates(loops, anchorPt);
  let chosenPos: Point2D | null = null;
  let chosenLines: string[] = [name];
  let movedOutside = false;

  for (const cand of candidates) {
    if (fitsAt(cand, [name])) {
      chosenPos = cand;
      chosenLines = [name];
      break;
    }
  }
  if (!chosenPos) {
    for (const cand of candidates) {
      const span = roomHorizontalSpanAt(loops, cand);
      const availW = Math.max(labelTextWidth(formattedArea, areaH, false), span * 0.92);
      const wrapped = wrapRoomTagName(name, availW, h);
      if (wrapped.length > 1 && fitsAt(cand, wrapped)) {
        chosenPos = cand;
        chosenLines = wrapped;
        break;
      }
    }
  }
  if (!chosenPos) {
    movedOutside = true;
    // Wrap long names cleanly so the moved callout stays compact
    const compactW = Math.max(labelTextWidth(formattedArea, areaH, false) * 1.4, h * 7.5);
    chosenLines = wrapRoomTagName(name, compactW, h);
    const m = blockMetrics(chosenLines);
    const gap = h * 0.9;
    const outsideOptions: Point2D[] = [
      pt(bb.maxX + gap + m.hw, anchorPt.y),
      pt(anchorPt.x, bb.maxY + gap + m.hh),
      pt(bb.minX - gap - m.hw, anchorPt.y),
      pt(anchorPt.x, bb.minY - gap - m.hh),
    ];
    const existingTags = doc.entities.filter(
      (e): e is TextEntity => e.type === 'text' && e.layer.toLowerCase() === ROOM_TAG_LAYER.toLowerCase(),
    );
    const clearOfExisting = (p: Point2D) =>
      !existingTags.some((t) => Math.abs(t.position.x - p.x) < m.hw * 1.8 && Math.abs(t.position.y - p.y) < m.hh * 1.8);
    chosenPos = outsideOptions.find(clearOfExisting) ?? outsideOptions[0];
  }

  const layers = ensureNamedLayer(doc.layers, ROOM_TAG_LAYER, '#22c55e');
  const layer = resolveLayerName(layers, ROOM_TAG_LAYER);
  const metrics = blockMetrics(chosenLines);

  const nameEntities: TextEntity[] = chosenLines.map((lineText, idx) => ({
    ...makeBaseProps(doc),
    layer,
    type: 'text',
    position: pt(chosenPos.x, chosenPos.y + metrics.firstLineYOffset - idx * lineStep),
    text: lineText,
    height: h,
    rotation: 0,
    align: 'center',
    bold: true,
  }));
  const tagEntity = nameEntities[0];
  const areaEntity: TextEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'text',
    position: pt(chosenPos.x, chosenPos.y + metrics.areaYOffset),
    text: formattedArea,
    height: areaH,
    rotation: 0,
    align: 'center',
  };

  const added: CadEntity[] = [...nameEntities, areaEntity];
  if (movedOutside) {
    // Connect the moved tag cleanly back to the room's interior anchor point
    const dx = chosenPos.x - anchorPt.x;
    const dy = chosenPos.y - anchorPt.y;
    const edgePt: Point2D =
      Math.abs(dx) >= Math.abs(dy)
        ? pt(chosenPos.x - Math.sign(dx || 1) * (metrics.hw + h * 0.25), chosenPos.y)
        : pt(chosenPos.x, chosenPos.y - Math.sign(dy || 1) * (metrics.hh + h * 0.25));
    const leaderEntity: LeaderEntity = {
      ...makeBaseProps(doc),
      layer,
      type: 'leader',
      points: [anchorPt, edgePt],
      text: '',
      textHeight: h,
      arrowSize: h * 0.45,
    };
    added.push(leaderEntity);
  }
  for (const part of added) {
    part.roomTagPart = { areaId: areaEntity.id, count: added.length, signature: roomPartSignature(part) };
  }

  return {
    partIds: added.map(e => e.id),
    doc: { ...doc, layers, entities: [...doc.entities, ...added] },
    area: displayVal,
    formattedArea,
    tagEntity,
    areaEntity,
    perimeter,
    formattedPerimeter,
  };
}

// FR-043 (offline review page + redline import) lives in ./redlineViewer.ts

// ============================================================================
// FR-044: Electrical Netlists, Pin-Aware Smart Orthogonal Wires & Cross-References
// ============================================================================

export function resolveBlockPinWorldPosition(
  doc: CadDocument,
  ref: WireEndpoint,
  strictPinLookup = true,
): { point: Point2D; direction?: 'left' | 'right' | 'up' | 'down' } | null {
  if (ref.kind === 'rail') {
    const rail = railIndex(doc).rails.get(ref.railKey);
    return rail ? { point: railPoint(rail, ref.t) } : null;
  }
  const ins = doc.entities.find((e): e is InsertEntity => e.id === ref.insertId && e.type === 'insert');
  if (!ins) return null;
  return resolvePinOnInsert(doc, ins, ref.pinId, strictPinLookup);
}

/** Same as `resolveBlockPinWorldPosition` for an insert already in hand (no entity lookup). */
export function resolvePinOnInsert(
  doc: CadDocument,
  ins: InsertEntity,
  pinId: string,
  strictPinLookup = true,
): { point: Point2D; direction?: 'left' | 'right' | 'up' | 'down' } | null {
  const ref = { insertId: ins.id, pinId };
  const blk = doc.blocks[ins.blockName];
  if (!blk) return null;
  // No array allocation: this runs on every mouse move during the WIRECONNECT pin-hover preview
  const allPins = blk.connectionPins;
  let pin: NonNullable<NonNullable<typeof allPins>[number]> | undefined;
  let validCount = 0;
  if (allPins) {
    for (const p of allPins) {
      if (!(p && typeof p === 'object' && typeof p.id === 'string' && p.position && Number.isFinite(p.position.x) && Number.isFinite(p.position.y))) continue;
      validCount++;
      if (!pin && (p.id === ref.pinId || p.name === ref.pinId)) pin = p;
    }
  }
  if (!pin && strictPinLookup && validCount > 0) {
    return null;
  }
  const dyn = ins.dynamicValues ?? {};
  const localPt = pin ? pin.position : blk.basePoint;
  // Exact same dynamic stretch + flip + extraRotation + scaleX/scaleY transform as rendered block geometry!
  const worldPt = transformLocalBlockPoint(localPt, blk, ins, doc);

  // Transform pin cardinal direction through flipX/flipY + linear part of insert transform (scale + rotation)
  let dir: 'left' | 'right' | 'up' | 'down' | undefined = pin?.direction;
  if (dir) {
    let vx = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
    let vy = dir === 'up' ? 1 : dir === 'down' ? -1 : 0;
    if (dyn.flipX) vx = -vx;
    if (dyn.flipY) vy = -vy;
    vx *= ins.scaleX >= 0 ? 1 : -1;
    vy *= ins.scaleY >= 0 ? 1 : -1;
    const totalRot = (ins.rotation || 0) + (dyn.extraRotation ?? 0);
    const cos = Math.cos(totalRot);
    const sin = Math.sin(totalRot);
    const wx = vx * cos - vy * sin;
    const wy = vx * sin + vy * cos;
    if (Math.abs(wx) >= Math.abs(wy)) {
      dir = wx >= 0 ? 'right' : 'left';
    } else {
      dir = wy >= 0 ? 'up' : 'down';
    }
  }
  return { point: worldPt, direction: dir };
}

/** Find nearest connection pin on an insert to a clicked world point (for interactive WIRECONNECT!) */
export function findNearestBlockPin(doc: CadDocument, insertId: string, clickWorld: Point2D): string | null {
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  if (!ins) return null;
  const blk = doc.blocks[ins.blockName];
  const validPins = (blk?.connectionPins ?? []).filter(
    (p): p is NonNullable<typeof p> => Boolean(p && typeof p === 'object' && typeof p.id === 'string' && p.position && Number.isFinite(p.position.x) && Number.isFinite(p.position.y)),
  );
  if (validPins.length === 0) return 'CENTER';
  let bestId = validPins[0].id;
  let bestDist = Infinity;
  for (const p of validPins) {
    const resolved = resolveBlockPinWorldPosition(doc, { insertId, pinId: p.id }, true);
    if (!resolved) continue;
    const d = dist(clickWorld, resolved.point);
    if (d < bestDist) {
      bestDist = d;
      bestId = p.id;
    }
  }
  return bestId;
}

/**
 * Orthogonal wire route between two pins: a short stub straight out of each pin (2–12 mm, converted to
 * drawing units), then one dog-leg. With `obstacles` the route goes around them instead (empty when it cannot), and
 * `options.lanes` keeps it clear of other wires. Shared by the WIRECONNECT live preview and the committed wire.
 */
export function buildOrthogonalRoute(
  a: Point2D,
  b: Point2D,
  dirA?: 'left' | 'right' | 'up' | 'down',
  dirB?: 'left' | 'right' | 'up' | 'down',
  units: CadDocument['settings']['units'] = 'mm',
  obstacles?: readonly BBox[],
  options?: RouteOptions,
): Point2D[] {
  const perMm = mmPerUnit(units);
  const stub = Math.min(12 / perMm, Math.max(2 / perMm, dist(a, b) * 0.15));
  const stepOut = (p: Point2D, d?: 'left' | 'right' | 'up' | 'down'): Point2D | null => {
    if (d === 'left') return pt(p.x - stub, p.y);
    if (d === 'right') return pt(p.x + stub, p.y);
    if (d === 'up') return pt(p.x, p.y + stub);
    if (d === 'down') return pt(p.x, p.y - stub);
    return null;
  };
  const sA = stepOut(a, dirA);
  const sB = stepOut(b, dirB);
  const p0 = sA ?? a;
  const p1 = sB ?? b;
  if (obstacles) {
    if (!dirA || !dirB || dist(a, b) < 1e-9) return [];
    // Shorten the initial leads in tight gaps, never jump across a blocking body.
    for (const factor of [1, 0.25, 0.02]) {
      const lead = (p: Point2D, q: Point2D) => pt(p.x + (q.x - p.x) * factor, p.y + (q.y - p.y) * factor);
      const start = lead(a, p0), end = lead(b, p1);
      const route = routeAround(a, start, end, b, obstacles, 2 / perMm, options);
      if (!route.length) continue;
      // Preserve the short editable pin leads when a longer straight continues past a lead.
      if (options && route.length > 2) {
        if (dist(route[1], start) > 1e-9) route.splice(1, 0, start);
        if (dist(route.at(-2)!, end) > 1e-9) route.splice(-1, 0, end);
      }
      return route;
    }
    return [];
  }
  const pts: Point2D[] = [a];
  if (sA) pts.push(sA);
  if (Math.abs(p0.x - p1.x) > 1e-4 && Math.abs(p0.y - p1.y) > 1e-4) {
    const midX = (p0.x + p1.x) / 2;
    pts.push(pt(midX, p0.y), pt(midX, p1.y));
  }
  if (sB) pts.push(sB);
  pts.push(b);
  return pts;
}

function validPinsOf(doc: CadDocument, ins: InsertEntity) {
  const blk = doc.blocks[ins.blockName];
  return (blk?.connectionPins ?? []).filter(
    (p): p is NonNullable<typeof p> => Boolean(p && typeof p === 'object' && typeof p.id === 'string' && p.position && Number.isFinite(p.position.x) && Number.isFinite(p.position.y)),
  );
}

/**
 * Find the connection pin closest to `p` within `tol` across all inserts (so a click near a pin end
 * selects it even if it misses the symbol's lines). Returns null when no pin is within reach.
 */
export function findPinNearPoint(
  doc: CadDocument,
  p: Point2D,
  tol: number,
  /** only pins of these inserts (a noun-first pair): others never hide them */
  only?: readonly string[] | null,
): { insertId: string; pinId: string; point: Point2D; tied?: boolean } | null {
  let best: { insertId: string; pinId: string; point: Point2D; tied?: boolean } | null = null;
  let bestD = tol;
  for (const e of doc.entities) {
    if (e.type !== 'insert' || (only && !only.includes(e.id))) continue;
    const blk = doc.blocks[e.blockName];
    const pins = blk?.connectionPins;
    if (!pins || pins.length === 0) continue;
    if (!isEntityVisible(e, doc)) continue;
    // Cheap reject: pins can never be farther from the insertion point than their block-space radius
    const bpx = blk.basePoint?.x ?? 0;
    const bpy = blk.basePoint?.y ?? 0;
    let rMax = 0;
    for (const pinDef of pins) {
      if (pinDef?.position) rMax = Math.max(rMax, Math.hypot(pinDef.position.x - bpx, pinDef.position.y - bpy));
    }
    const dyn = e.dynamicValues;
    const reach =
      (rMax + Math.abs(dyn?.stretchX ?? 0) + Math.abs(dyn?.stretchY ?? 0)) * Math.max(Math.abs(e.scaleX || 1), Math.abs(e.scaleY || 1));
    if (Math.hypot(e.position.x - p.x, e.position.y - p.y) > reach + bestD) continue;
    for (const pinDef of pins) {
      if (!pinDef || typeof pinDef.id !== 'string') continue;
      const r = resolvePinOnInsert(doc, e, pinDef.id, true);
      if (!r) continue;
      const d = dist(r.point, p);
      if (d <= bestD) {
        const tied: boolean = best !== null && Math.abs(bestD - d) <= 1e-9;
        bestD = d;
        best = { insertId: e.id, pinId: pinDef.id, point: r.point, tied };
      } else if (best && Math.abs(bestD - d) <= 1e-9) {
        best.tied = true;
      }
    }
  }
  return best;
}

/**
 * Noun-first WIRECONNECT: choose the most sensible pin pair between two components — prefer pins
 * that are not wired yet, then the shortest pin-to-pin distance (never blindly the first pin).
 */
export function chooseBestPinPair(
  doc: CadDocument,
  insertIdA: string,
  insertIdB: string,
): { from: WirePinRef; to: WirePinRef; usedPins: number; distance: number } | null {
  const insA = doc.entities.find((e): e is InsertEntity => e.id === insertIdA && e.type === 'insert');
  const insB = doc.entities.find((e): e is InsertEntity => e.id === insertIdB && e.type === 'insert');
  if (!insA || !insB) return null;
  const pinsA = validPinsOf(doc, insA);
  const pinsB = validPinsOf(doc, insB);
  if (pinsA.length === 0 || pinsB.length === 0) return null;
  const used = new Set<string>();
  const connected = new Map<string, Set<string>>();
  for (const n of doc.wireNets ?? []) {
    used.add(`${n.from.insertId}|${n.from.pinId}`);
    used.add(`${n.to.insertId}|${n.to.pinId}`);
    if (n.from.kind === 'rail') continue;
    const forward = n.from.insertId === insertIdA;
    const a = forward ? n.from : n.to;
    const b = forward ? n.to : n.from;
    if (a.insertId !== insertIdA || b.insertId !== insertIdB) continue;
    const targets = connected.get(a.pinId) ?? new Set<string>();
    targets.add(b.pinId);
    connected.set(a.pinId, targets);
  }
  let best: { from: WirePinRef; to: WirePinRef; usedPins: number; distance: number } | null = null;
  for (const pa of pinsA) {
    const ra = resolveBlockPinWorldPosition(doc, { insertId: insA.id, pinId: pa.id }, true);
    if (!ra) continue;
    const existingTargets = connected.get(pa.id);
    for (const pb of pinsB) {
      if (existingTargets?.has(pb.id)) continue;
      const rb = resolveBlockPinWorldPosition(doc, { insertId: insB.id, pinId: pb.id }, true);
      if (!rb) continue;
      const penalty = (used.has(`${insA.id}|${pa.id}`) ? 1 : 0) + (used.has(`${insB.id}|${pb.id}`) ? 1 : 0);
      const d = dist(ra.point, rb.point);
      if (!best || penalty < best.usedPins || (penalty === best.usedPins && d < best.distance)) {
        best = { from: { insertId: insA.id, pinId: pa.id }, to: { insertId: insB.id, pinId: pb.id }, usedPins: penalty, distance: d };
      }
    }
  }
  return best;
}

/** Next free wire number: one higher than the highest existing `W###`, never a duplicate. */
export function nextFreeWireNumber(doc: CadDocument, prefix = 'W', pad = 3): string {
  const taken = new Set((doc.wireNets ?? []).map((n) => n.wireNumber));
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`);
  let max = 0;
  for (const n of doc.wireNets ?? []) {
    const m = re.exec(n.wireNumber);
    if (m) max = Math.max(max, Number(m[1]));
  }
  let next = max + 1;
  let label = `${prefix}${String(next).padStart(pad, '0')}`;
  while (taken.has(label)) {
    next++;
    label = `${prefix}${String(next).padStart(pad, '0')}`;
  }
  return label;
}

/** A number Desk2D gives by itself: W001, W002 … */
const AUTO_WIRE_NUMBER = /^W\d{3,}$/;

/**
 * True when the user set this wire's number (wire list or the label on the drawing). Renumber keeps it. A drawing
 * from before this was recorded has no flag: there only Desk2D's own W001, W002 … count as automatic.
 */
export function isUserWireNumber(net: Pick<WireNet, 'wireNumber' | 'numberSetByUser'>): boolean {
  return net.numberSetByUser ?? !AUTO_WIRE_NUMBER.test(net.wireNumber);
}

/** Plain numbers 1, 2, 3 … when at least half of the numbers the user set (or, with none, of all wires) are plain, else W001, W002 … */
export function wireNumberScheme(doc: Pick<CadDocument, 'wireNets'>): { prefix: string; pad: number } {
  const all = doc.wireNets ?? [];
  // The numbers the user typed set the style (1, 2 → 3 … 7), also while most wires still read W001 …
  const own = all.filter(isUserWireNumber);
  const nets = own.length > 0 ? own : all;
  const plain = nets.filter((n) => /^\d+$/.test(n.wireNumber)).length;
  return plain > 0 && plain * 2 >= nets.length ? { prefix: '', pad: 1 } : { prefix: 'W', pad: 3 };
}

/** The number a new wire gets: the next free one in the drawing's own scheme (8 after 1 … 7, W008 after W007). */
export function nextWireNumber(doc: CadDocument): string {
  const { prefix, pad } = wireNumberScheme(doc);
  return nextFreeWireNumber(doc, prefix, pad);
}

/**
 * el-numre-01 (fund 3): a wire number is as tall as the designation text (K1) of the symbol it starts at, so the
 * schematic reads as one; 3.5 when that symbol has no text of its own.
 */
function wireNumberHeight(doc: CadDocument, ref: WirePinRef): number {
  const ins = doc.entities.find((e): e is InsertEntity => e.id === ref.insertId && e.type === 'insert');
  const s = ins ? Math.abs(ins.scaleY || ins.scaleX || 1) : 1;
  // Keep the existing annotation size for piping symbols.
  if (ins?.blockName.startsWith('PLUMB-')) return 10 * (Number.isFinite(s) && s > 0 ? s : 1);
  const defs = ins ? doc.blocks[ins.blockName]?.attDefs ?? [] : [];
  const text = (defs.find((d) => d.tag.toUpperCase() === 'TAG') ?? defs[0])?.height;
  const base = text !== undefined && Number.isFinite(text) && text > 0 ? text : WIRE_NUMBER_BASE_HEIGHT;
  return base * (Number.isFinite(s) && s > 0 ? s : 1);
}

const WIRE_NUMBER_BASE_HEIGHT = 3.5;

function placeWireLabel(
  doc: CadDocument,
  route: readonly Point2D[],
  label: TextEntity,
  wireSegments: readonly BBox[],
  occupied: readonly BBox[],
): TextEntity {
  const segments = route.slice(1).map((b, i) => ({ a: route[i], b, length: dist(route[i], b) }));
  segments.sort((a, b) => b.length - a.length);
  const h = label.height;
  const gap = h * 0.5;
  let midpointLabel: TextEntity | undefined;
  let fallback: TextEntity | undefined;
  for (const { a, b } of segments) {
    const mid = pt((a.x + b.x) / 2, (a.y + b.y) / 2);
    const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    const axis = horizontal ? 'x' : 'y';
    const min = Math.min(a[axis], b[axis]);
    const max = Math.max(a[axis], b[axis]);
    for (const side of [1, -1]) {
      const placed: TextEntity = horizontal
        ? { ...label, position: pt(mid.x, mid.y + (side > 0 ? gap : -gap - h * 1.2)), align: 'center' }
        : { ...label, position: pt(mid.x + side * gap, mid.y - h * 0.5), align: side > 0 ? 'left' : 'right' };
      midpointLabel ??= placed;
      const box = entityBBox(placed, doc);
      const textMin = horizontal ? box.minX : box.minY;
      const textMax = horizontal ? box.maxX : box.maxY;
      const spacing = textMax - textMin + h * 0.3;
      for (const step of [0, 1, -1, 2, -2, 3, -3]) {
        const shift = spacing * step;
        if (step !== 0 && (textMin + shift < min || textMax + shift > max)) continue;
        const shifted = { ...placed, position: { ...placed.position, [axis]: placed.position[axis] + shift } };
        const labelBox = entityBBox(shifted, doc);
        // Check the space back to the wire too. A clear text box on the far
        // side of a neighboring wire can still label the wrong line visually.
        const clearance = { ...labelBox, minX: labelBox.minX - h * 0.25, maxX: labelBox.maxX + h * 0.25 };
        if (horizontal && side > 0) clearance.minY = mid.y + gap * 0.1;
        if (horizontal && side < 0) clearance.maxY = mid.y - gap * 0.1;
        if (!horizontal && side > 0) clearance.minX = mid.x + gap * 0.1;
        if (!horizontal && side < 0) clearance.maxX = mid.x - gap * 0.1;
        const labelClear = !occupied.some((other) => bboxIntersects(other, clearance));
        if (!labelClear) continue;
        fallback ??= shifted;
        if (!wireSegments.some((other) => bboxIntersects(other, clearance))) return shifted;
      }
    }
  }
  return fallback ?? midpointLabel ?? label;
}

// Number only the part that identifies the branch. Routes from a common tap
// may share several bends or split partway along a straight segment.
function branchForLabel(route: Point2D[], siblings: Point2D[][]): Point2D[] {
  let index = 0, split = route[0];
  for (const other of siblings) {
    if (other === route) continue;
    for (let i = 1; i < Math.min(route.length, other.length); i++) {
      const a = route[i - 1], b = route[i], c = other[i];
      if ((b.x - a.x) * (c.x - a.x) + (b.y - a.y) * (c.y - a.y) <= 0) break;
      const end = dist(a, b) <= dist(a, c) ? b : c;
      if (i - 1 > index || (i - 1 === index && dist(a, end) > dist(a, split))) {
        index = i - 1;
        split = end;
      }
      if (b.x !== c.x || b.y !== c.y) break;
    }
  }
  if (split === route[0]) return route;
  const branch = split === route[index + 1] ? route.slice(index + 1) : [split, ...route.slice(index + 1)];
  return branch.length > 1 ? branch : route;
}

/**
 * The connections in `nets` plus those whose number a wire in `nets` now runs through: a new or moved wire moves only
 * the numbers it touches and those sharing its tap, never the rest of the drawing.
 */
function withLabelsCrossedBy(doc: CadDocument, nets: ReadonlySet<string>): Set<string> {
  const out = new Set(nets);
  if (nets.size === 0) return out;
  const all = doc.wireNets ?? [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const segments: { net: string; box: BBox }[] = [];
  const changedTaps = new Set<string>();
  for (const n of all) {
    if (!nets.has(n.id)) continue;
    if (n.from.kind === 'rail') changedTaps.add(JSON.stringify([n.from.railKey, n.from.t]));
    const w = byId.get(n.entityId);
    if (w?.type !== 'polyline') continue;
    for (let i = 1; i < w.vertices.length; i++) segments.push({ net: n.id, box: bboxFromPoints([w.vertices[i - 1], w.vertices[i]]) });
  }
  for (const n of all) {
    if (out.has(n.id) || !n.labelEntityId) continue;
    // A branch added at the same tap can turn an existing label's segment into a shared run.
    if (n.from.kind === 'rail' && changedTaps.has(JSON.stringify([n.from.railKey, n.from.t]))) {
      out.add(n.id);
      continue;
    }
    const label = byId.get(n.labelEntityId);
    if (label?.type !== 'text') continue;
    const box = entityBBox(label, doc);
    if (segments.some((sg) => sg.net !== n.id && bboxIntersects(sg.box, box))) out.add(n.id);
  }
  return out;
}

/**
 * Place the wire-number labels clear of each other. With `only`, just the labels of those connections move; every
 * other label stays where it is and is kept clear of (Renumber keeps the user's numbers in place).
 */
function layoutWireLabels(doc: CadDocument, only?: ReadonlySet<string>): CadDocument {
  const nets = doc.wireNets ?? [];
  if (nets.length === 0 || only?.size === 0) return doc;
  const entitiesById = new Map(doc.entities.map((entity) => [entity.id, entity]));
  const taps = new Map<string, Point2D[][]>();
  const wires: { label: TextEntity; route: Point2D[]; siblings?: Point2D[][] }[] = [];
  const wireSegments: BBox[] = [];
  const fixed: BBox[] = [];
  for (const net of nets) {
    const wire = entitiesById.get(net.entityId);
    if (wire?.type !== 'polyline') continue;
    for (let i = 1; i < wire.vertices.length; i++) {
      const a = wire.vertices[i - 1];
      const b = wire.vertices[i];
      wireSegments.push(bboxFromPoints([a, b]));
    }
    const label = net.labelEntityId ? entitiesById.get(net.labelEntityId) : undefined;
    let siblings: Point2D[][] | undefined;
    if (net.from.kind === 'rail') {
      const key = JSON.stringify([net.from.railKey, net.from.t]);
      siblings = taps.get(key) ?? [];
      siblings.push(wire.vertices);
      taps.set(key, siblings);
    }
    if (label?.type !== 'text') continue;
    if (!only || only.has(net.id)) wires.push({ label, route: wire.vertices, siblings });
    else fixed.push(entityBBox(label, doc));
  }
  // el-numre-01 (fund 3): numbers sit clear of the symbols too, not only of each other
  for (const e of doc.entities) {
    if (e.type === 'insert' && (doc.blocks[e.blockName]?.connectionPins?.length ?? 0) > 0) fixed.push(entityBBox(e, doc));
  }
  const occupied: BBox[] = fixed;
  const updates = new Map<string, TextEntity>();
  for (const { label, route, siblings } of wires) {
    const branch = siblings && siblings.length > 1 ? branchForLabel(route, siblings) : route;
    const placed = placeWireLabel(doc, branch, label, wireSegments, occupied);
    occupied.push(entityBBox(placed, doc));
    if (placed.position.x !== label.position.x || placed.position.y !== label.position.y || placed.align !== label.align) {
      updates.set(placed.id, placed);
    }
  }
  return updates.size === 0 ? doc : { ...doc, entities: doc.entities.map((e) => updates.get(e.id) ?? e) };
}

type PinPosition = NonNullable<ReturnType<typeof resolvePinOnInsert>>;

/** Preferred separation of parallel wires in millimetres. */
const WIRE_SPACING_MM = 4;

const samePoint = (p: Point2D, q: Point2D) => Math.abs(p.x - q.x) <= 1e-9 && Math.abs(p.y - q.y) <= 1e-9;

/**
 * The straight pieces of the wires in `routes` that a new wire from `a` to `b` keeps its distance from, and the first
 * bit straight out of every other pin (a wire along it would look connected there). A piece that starts
 * or ends at `a` or `b` is left out: wires on the same pin are connected there anyway.
 */
function lanesFor(doc: CadDocument, routes: Iterable<readonly Point2D[]>, a: Point2D, b: Point2D): WireLane[] {
  const lanes: WireLane[] = [];
  for (const pts of routes) {
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i];
      if (p.x !== q.x && p.y !== q.y) continue;
      if (samePoint(p, a) || samePoint(p, b) || samePoint(q, a) || samePoint(q, b)) continue;
      lanes.push({ a: p, b: q });
    }
  }
  for (const lead of pinLeads(doc)) {
    if (!samePoint(lead.a, a) && !samePoint(lead.a, b)) lanes.push(lead);
  }
  return lanes;
}

const leadCache = new WeakMap<CadDocument, WireLane[]>();

/** For every pin with a direction: a short piece straight out of it, where its own wire leaves. */
function pinLeads(doc: CadDocument): WireLane[] {
  const cached = leadCache.get(doc);
  if (cached) return cached;
  const len = (2 * WIRE_SPACING_MM) / mmPerUnit(doc.settings.units);
  const leads: WireLane[] = [];
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !doc.blocks[e.blockName]?.connectionPins?.length || !isEntityVisible(e, doc)) continue;
    for (const p of validPinsOf(doc, e)) {
      const r = resolvePinOnInsert(doc, e, p.id, true);
      if (!r?.direction) continue;
      const { x, y } = r.point;
      const to = r.direction === 'left' ? pt(x - len, y) : r.direction === 'right' ? pt(x + len, y)
        : r.direction === 'up' ? pt(x, y + len) : pt(x, y - len);
      leads.push({ a: r.point, b: to });
    }
  }
  leadCache.set(doc, leads);
  return leads;
}

/** The current route of every wire in the drawing, by connection id. */
function drawnRoutes(doc: CadDocument): Map<string, readonly Point2D[]> {
  const byId = new Map<string, readonly Point2D[]>();
  const nets = doc.wireNets ?? [];
  if (nets.length === 0) return byId;
  const ids = new Map(nets.map((n) => [n.entityId, n.id]));
  for (const e of doc.entities) {
    const id = ids.get(e.id);
    if (id && e.type === 'polyline') byId.set(id, e.vertices);
  }
  return byId;
}

/**
 * Pin to pin: around the symbols (also their legs and, when possible, their texts) and clear of the other wires.
 * Keep the original route for directionless pins and coincident endpoints.
 */
function routeBetweenPins(doc: CadDocument, a: PinPosition, b: PinPosition, others: Iterable<readonly Point2D[]>): Point2D[] {
  const units = doc.settings.units;
  if (a.direction && b.direction && dist(a.point, b.point) > 1e-9) {
    const perMm = mmPerUnit(units);
    const margin = 40 / perMm + 0.5 * Math.max(Math.abs(a.point.x - b.point.x), Math.abs(a.point.y - b.point.y));
    const options: RouteOptions = {
      lanes: lanesFor(doc, others, a.point, b.point),
      spacing: WIRE_SPACING_MM / perMm,
      near: {
        minX: Math.min(a.point.x, b.point.x) - margin, maxX: Math.max(a.point.x, b.point.x) + margin,
        minY: Math.min(a.point.y, b.point.y) - margin, maxY: Math.max(a.point.y, b.point.y) + margin,
      },
    };
    const { bodies, withTags } = wireObstacles(doc);
    for (const boxes of withTags === bodies ? [bodies] : [withTags, bodies]) {
      const route = buildOrthogonalRoute(a.point, b.point, a.direction, b.direction, units, boxes, options);
      if (route.length) return route;
    }
    return [];
  }
  return buildOrthogonalRoute(a.point, b.point, a.direction, b.direction, units);
}

function routeToPin(doc: CadDocument, a: PinPosition, b: PinPosition, rail?: LineEntity, others?: Iterable<readonly Point2D[]>) {
  if (!rail) return routeBetweenPins(doc, a, b, others ?? drawnRoutes(doc).values());
  const vertical = railAxis(rail) === 'vertical';
  const side = vertical ? b.point.x >= a.point.x : b.point.y >= a.point.y;
  const { bodies, withTags } = wireObstacles(doc);
  for (const boxes of withTags === bodies ? [bodies] : [withTags, bodies]) {
    for (const positive of [side, !side]) {
      const dir = vertical ? (positive ? 'right' : 'left') : (positive ? 'up' : 'down');
      const route = buildOrthogonalRoute(a.point, b.point, dir, b.direction, doc.settings.units, boxes);
      if (route.length) return route;
    }
  }
  return [];
}

/** WIRECONNECT asks for the same route on every mouse move over a pin: compute it once per drawing state. */
const routeCache = new WeakMap<CadDocument, { from: WireEndpoint; to: WireEndpoint; route: Point2D[] }>();

export function wireRoute(doc: CadDocument, from: WireEndpoint, to: WireEndpoint): Point2D[] {
  if (from.kind === 'rail' || to.kind === 'rail') return computeWireRoute(doc, from, to);
  const hit = routeCache.get(doc);
  if (hit && hit.from.insertId === from.insertId && hit.from.pinId === from.pinId &&
    hit.to.insertId === to.insertId && hit.to.pinId === to.pinId) return hit.route.map(p => ({ ...p }));
  const route = computeWireRoute(doc, from, to);
  routeCache.set(doc, { from: { ...from }, to: { ...to }, route: route.map(p => ({ ...p })) });
  return route;
}

function computeWireRoute(doc: CadDocument, from: WireEndpoint, to: WireEndpoint): Point2D[] {
  if (to.kind === 'rail') return from.kind === 'rail' ? [] : computeWireRoute(doc, to, from).reverse();
  const b = resolveBlockPinWorldPosition(doc, to);
  if (!b) return [];
  if (from.kind === 'rail') {
    const rail = railIndex(doc).rails.get(from.railKey);
    if (!rail || !(from.t >= 0 && from.t <= 1) || !b.direction) return [];
    return routeToPin(doc, { point: railPoint(rail, from.t) }, b, rail);
  }
  const a = resolveBlockPinWorldPosition(doc, from);
  return a ? routeToPin(doc, a, b) : [];
}

export function connectBlockPinsWithWire(
  doc: CadDocument,
  first: WireEndpoint,
  second: WireEndpoint,
  options?: { wireNumber?: string; signalName?: string; gauge?: string },
): { doc: CadDocument; wireNet: WireNet | null; existingWire?: WireNet } {
  const [from, to] = second.kind === 'rail' ? [second, first] : [first, second];
  if (to.kind === 'rail') return { doc, wireNet: null };
  const samePin = (a: WireEndpoint, b: WireEndpoint) => a.kind === 'rail'
    ? b.kind === 'rail' && a.railKey === b.railKey
    : a.insertId === b.insertId && a.pinId === b.pinId;
  if (samePin(from, to)) return { doc, wireNet: null };
  const existingWire = (doc.wireNets ?? []).find((net) =>
    (samePin(net.from, from) && samePin(net.to, to)) || (samePin(net.from, to) && samePin(net.to, from)),
  );
  if (existingWire) return { doc, wireNet: null, existingWire };
  const route = wireRoute(doc, from, to);
  if (route.length < 2) return { doc, wireNet: null };

  const target = wireLayerFor(doc).layer;
  const layers = target.toUpperCase() === WIRE_LAYER ? ensureNamedLayer(doc.layers, WIRE_LAYER, '#38bdf8') : doc.layers;
  const layer = resolveLayerName(layers, target);
  const wireEnt: PolylineEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'polyline',
    closed: false,
    vertices: route.map((p) => ({ x: p.x, y: p.y })),
  };
  const nextNum = options?.wireNumber ?? nextWireNumber(doc);
  const h = wireNumberHeight(doc, from.kind === 'rail' ? to : from);
  const labelEnt: TextEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'text',
    position: route[0],
    text: nextNum,
    height: h,
    rotation: 0,
    align: 'left',
  };
  const net: WireNet = {
    id: createId(),
    wireNumber: nextNum,
    entityId: wireEnt.id,
    from,
    to,
    signalName: options?.signalName,
    gauge: options?.gauge,
    labelEntityId: labelEnt.id,
    numberSetByUser: options?.wireNumber !== undefined,
  };

  const next: CadDocument = { ...doc, layers, entities: [...doc.entities, wireEnt, labelEnt], wireNets: [...(doc.wireNets ?? []), net] };
  // Reposition only the new label and those affected by the new route.
  return { doc: layoutWireLabels(next, withLabelsCrossedBy(next, new Set([net.id]))), wireNet: net };
}

/**
 * FR-044: Automatically re-route connected smart wires and prune orphaned nets when endpoints are deleted.
 * Wire-number labels follow their wire; the wire polyline and label of a pruned net are removed.
 */
export function rerouteConnectedWires(
  doc: CadDocument,
  movedInsertIds?: ReadonlySet<string>,
): { doc: CadDocument; reroutedCount: number; prunedCount: number; removedWithComponentCount: number; blocked?: boolean } {
  const nets = doc.wireNets ?? [];
  if (nets.length === 0) return { doc, reroutedCount: 0, prunedCount: 0, removedWithComponentCount: 0 };

  const entitiesById = new Map<string, CadEntity>();
  for (const entity of doc.entities) entitiesById.set(entity.id, entity);
  const routeMap = new Map<string, Point2D[]>();
  const netOfWire = new Map<string, string>();
  /** Connections whose wire took a new route: only their numbers are placed again (old drawings keep theirs). */
  const moved = new Set<string>();
  const removeLabels = new Set<string>();
  const keptNets: WireNet[] = [];
  let reroutedCount = 0;
  let prunedCount = 0;
  let removedWithComponentCount = 0; // wires that still existed but lost a component (not erased wires)
  let renamedCount = 0;

  const { rails } = railIndex(doc);
  const pending: { net: WireNet; rA: PinPosition; rB: PinPosition; rail?: LineEntity }[] = [];
  for (const net of nets) {
    const wireExists = entitiesById.has(net.entityId);
    const rail = net.from.kind === 'rail' ? rails.get(net.from.railKey) : undefined;
    const insA = net.from.kind !== 'rail' ? entitiesById.get(net.from.insertId) : undefined;
    const insB = entitiesById.get(net.to.insertId);
    const rA = net.from.kind === 'rail' ? rail && { point: railPoint(rail, net.from.t) }
      : insA?.type === 'insert' ? resolvePinOnInsert(doc, insA, net.from.pinId, true) : null;
    const rB = insB?.type === 'insert' ? resolvePinOnInsert(doc, insB, net.to.pinId, true) : null;
    if (!rA || !rB || !wireExists) {
      prunedCount++;
      if (net.labelEntityId) removeLabels.add(net.labelEntityId);
      // A component was deleted: its wire goes too (same undo step), never an orphan polyline off the list
      if (wireExists) {
        removeLabels.add(net.entityId);
        removedWithComponentCount++;
      }
      continue;
    }
    // The number written on the drawing is the wire's number (as when the drawing is opened again): an edited label
    // renames the wire in the wire list at once.
    const label = net.labelEntityId ? entitiesById.get(net.labelEntityId) : undefined;
    const shown = label?.type === 'text' ? label.text.trim() : '';
    if (shown && shown !== net.wireNumber) renamedCount++;
    keptNets.push(shown && shown !== net.wireNumber ? { ...net, wireNumber: shown, numberSetByUser: true } : net);
    if (movedInsertIds && net.from.kind !== 'rail' && !movedInsertIds.has(net.from.insertId) && !movedInsertIds.has(net.to.insertId)) continue;
    // A wire still on both its pins stays as drawn, so an edit that moves no symbol (or opening an
    // older drawing) never re-routes the wires there.
    const wire = entitiesById.get(net.entityId);
    if (wire?.type === 'polyline' && wire.vertices.length >= 2 && samePoint(wire.vertices[0], rA.point) &&
      samePoint(wire.vertices[wire.vertices.length - 1], rB.point)) continue;
    pending.push({ net, rA, rB, rail });
  }
  // New routes keep clear of the wires that stay and of the ones already re-routed, never of their own old route.
  // A second pass lets the first wires see where the later ones went (a lead out of a pin moved in the same step).
  const current = pending.length ? drawnRoutes(doc) : new Map<string, readonly Point2D[]>();
  for (const { net } of pending) current.delete(net.id);
  for (let pass = 0; pass < (pending.length > 1 ? 2 : 1); pass++) {
    for (const { net, rA, rB, rail } of pending) {
      current.delete(net.id);
      const route = routeToPin(doc, rA, rB, rail, current.values());
      if (!route.length) return { doc, reroutedCount: 0, prunedCount: 0, removedWithComponentCount: 0, blocked: true };
      current.set(net.id, route);
      routeMap.set(net.entityId, route);
      netOfWire.set(net.entityId, net.id);
    }
  }
  reroutedCount = pending.length;

  if (reroutedCount === 0 && prunedCount === 0 && renamedCount === 0) return { doc, reroutedCount: 0, prunedCount: 0, removedWithComponentCount: 0 };
  const entities: CadEntity[] = [];
  let changed = prunedCount > 0 || renamedCount > 0;
  for (const e of doc.entities) {
    if (removeLabels.has(e.id)) {
      changed = true;
      continue;
    }
    const route = routeMap.get(e.id);
    if (route && e.type === 'polyline') {
      const same =
        route.length === e.vertices.length &&
        route.every((p, i) => Math.abs(p.x - e.vertices[i].x) < 1e-9 && Math.abs(p.y - e.vertices[i].y) < 1e-9);
      if (!same) {
        changed = true;
        moved.add(netOfWire.get(e.id)!);
      }
      entities.push(same ? e : { ...e, vertices: route.map((p) => ({ x: p.x, y: p.y })) });
      continue;
    }
    entities.push(e);
  }
  const rerouted = changed ? { ...doc, entities, wireNets: prunedCount > 0 || renamedCount > 0 ? keptNets : nets } : doc;
  return { doc: layoutWireLabels(rerouted, withLabelsCrossedBy(rerouted, moved)), reroutedCount, prunedCount, removedWithComponentCount };
}

/**
 * Renumber the wires in drawing order and update the labels on the drawing. Numbers the user set (see
 * isUserWireNumber) are kept, with their labels in place, unless `all` is set; the others get the free numbers of the
 * drawing's scheme (wireNumberScheme), so no two wires read the same. `count` is how many were numbered, `kept` how
 * many of the user's own stayed.
 */
export function autoNumberWireNets(
  doc: CadDocument,
  prefix?: string,
  start = 1,
  pad?: number,
  options: { all?: boolean } = {},
): { doc: CadDocument; count: number; kept: number; first: string; last: string; skipped: string[] } {
  const nets = doc.wireNets ?? [];
  const scheme = prefix === undefined ? wireNumberScheme(doc) : { prefix, pad: pad ?? 3 };
  const labels = new Map<string, TextEntity>();
  const entitiesById = new Map(doc.entities.map((entity) => [entity.id, entity]));
  const newLabels: TextEntity[] = [];
  let layers = doc.layers;
  const keep = new Set(options.all ? [] : nets.filter(isUserWireNumber).map((n) => n.id));
  // A number already written as plain text (e.g. the label of a wire released on opening a DWG/DXF) is skipped,
  // so no two wires on the drawing read the same. So is a number the user set on a kept wire.
  const netLabelIds = new Set(nets.map((n) => n.labelEntityId).filter((id): id is string => !!id));
  const taken = new Set<string>();
  for (const e of doc.entities) if (e.type === 'text' && !netLabelIds.has(e.id)) taken.add(e.text.trim());
  const keptNumbers = new Set(nets.filter((n) => keep.has(n.id)).map((n) => n.wireNumber));
  const skipped: string[] = [];
  const renumbered = new Set<string>();
  let next = start;
  let first = '';
  let last = '';
  const updated = nets.map((n) => {
    if (keep.has(n.id)) return n;
    let wireNumber = `${scheme.prefix}${String(next++).padStart(scheme.pad, '0')}`;
    while (taken.has(wireNumber) || keptNumbers.has(wireNumber)) {
      if (taken.has(wireNumber)) skipped.push(wireNumber);
      wireNumber = `${scheme.prefix}${String(next++).padStart(scheme.pad, '0')}`;
    }
    first ||= wireNumber;
    last = wireNumber;
    renumbered.add(n.id);
    const existing = n.labelEntityId ? entitiesById.get(n.labelEntityId) : undefined;
    const wire = entitiesById.get(n.entityId);
    if (existing?.type === 'text') {
      labels.set(existing.id, { ...existing, text: wireNumber });
      return { ...n, wireNumber, numberSetByUser: false };
    }
    // Wire from an older drawing without a visible number: add the label now
    if (wire?.type !== 'polyline' || wire.vertices.length < 2) return { ...n, wireNumber, numberSetByUser: false };
    layers = ensureNamedLayer(layers, WIRE_LAYER, '#38bdf8');
    const h = wireNumberHeight(doc, n.from.kind === 'rail' ? n.to : n.from);
    const label: TextEntity = {
      ...makeBaseProps(doc),
      layer: wire.layer,
      type: 'text',
      position: wire.vertices[0],
      text: wireNumber,
      height: h,
      rotation: 0,
      align: 'left',
    };
    newLabels.push(label);
    return { ...n, wireNumber, numberSetByUser: false, labelEntityId: label.id };
  });
  const relabeled =
    labels.size > 0
      ? doc.entities.map((e) => labels.get(e.id) ?? e)
      : doc.entities;
  const entities = newLabels.length > 0 ? [...relabeled, ...newLabels] : relabeled;
  const out = renumbered.size === 0 ? doc : layoutWireLabels({ ...doc, layers, entities, wireNets: updated }, renumbered);
  return { doc: out, count: renumbered.size, kept: keep.size, first, last, skipped };
}

/**
 * Give one wire the number the user typed (wire list). The label on the drawing shows it at once, and Renumber keeps
 * it. Another wire may already have the same number: that is allowed (see duplicateWireNumbers). Null for an empty
 * number, a line break or an unknown wire.
 */
export function setWireNumber(doc: CadDocument, netId: string, value: string): CadDocument | null {
  const wireNumber = value.trim();
  const net = doc.wireNets?.find((n) => n.id === netId);
  if (!net || !wireNumber || /[\r\n]/.test(wireNumber)) return null;
  if (wireNumber === net.wireNumber && net.numberSetByUser) return doc;
  const label = net.labelEntityId ? doc.entities.find((e) => e.id === net.labelEntityId) : undefined;
  const wire = doc.entities.find((e) => e.id === net.entityId);
  let entities = doc.entities;
  let labelEntityId = net.labelEntityId;
  if (label?.type === 'text') {
    entities = entities.map((e) => (e === label ? { ...label, text: wireNumber } : e));
  } else if (wire?.type === 'polyline' && wire.vertices.length >= 2) {
    // A wire from an older drawing without a visible number gets its label now.
    const added: TextEntity = {
      ...makeBaseProps(doc),
      layer: wire.layer,
      type: 'text',
      position: wire.vertices[0],
      text: wireNumber,
      height: wireNumberHeight(doc, net.from.kind === 'rail' ? net.to : net.from),
      rotation: 0,
      align: 'left',
    };
    entities = [...entities, added];
    labelEntityId = added.id;
  }
  const wireNets = doc.wireNets!.map((n) => (n.id === netId ? { ...n, wireNumber, numberSetByUser: true, labelEntityId } : n));
  return { ...doc, entities, wireNets };
}

/**
 * Wire numbers on wires that are not connected to each other, in natural order. Allowed, but the wire list warns about
 * them. Wires that meet at a terminal may share a number without a warning.
 */
export function duplicateWireNumbers(doc: Pick<CadDocument, 'wireNets'>): string[] {
  const byNumber = new Map<string, WireNet[]>();
  for (const n of doc.wireNets ?? []) byNumber.set(n.wireNumber, [...(byNumber.get(n.wireNumber) ?? []), n]);
  // Taps at different positions along the same rail carry one potential.
  const pinKey = (p: WireEndpoint) => p.kind === 'rail'
    ? JSON.stringify(['rail', p.railKey])
    : JSON.stringify(['pin', p.insertId, p.pinId]);
  const out: string[] = [];
  for (const [number, nets] of byNumber) {
    if (nets.length < 2) continue;
    // Wires that meet at a terminal (also through other wires with this number) are one potential: one number is right.
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      let r = k;
      while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
      parent.set(k, r);
      return r;
    };
    for (const n of nets) {
      const a = find(pinKey(n.from));
      const b = find(pinKey(n.to));
      if (a !== b) parent.set(a, b);
    }
    if (new Set(nets.map((n) => find(pinKey(n.from)))).size > 1) out.push(number);
  }
  return out.sort(naturalWireCompare);
}

/**
 * Terminal number of a pin as the drawing shows it: the value of the pin's field (`labelTag`, e.g. 13 changed to 23),
 * else the pin id. The wire list, CSV and the table on the drawing use it, so they say what the drawing says.
 */
export function pinTerminalLabel(doc: CadDocument, ins: InsertEntity | undefined, pinId: string): string {
  const blk = ins ? doc.blocks[ins.blockName] : undefined;
  const tag = blk?.connectionPins?.find((p) => p?.id === pinId)?.labelTag;
  if (!ins || !blk || !tag) return pinId;
  const value = insertAttributeSlots(ins, blk).find((slot) => slot.tag === tag)?.value.trim();
  return value || pinId;
}

/**
 * Designators used by more than one component (e.g. after COPY/ARRAY/MIRROR of a tagged symbol). A relay contact
 * shares its coil's designation (K1) on purpose and never counts.
 */
export function findDuplicateDesignators(doc: CadDocument): string[] {
  const seen = new Map<string, number>();
  const relays = new Set(relayReferences(doc).map(t => t.toUpperCase()));
  for (const e of doc.entities) {
    if (e.type !== 'insert' || relayRole(doc.blocks[e.blockName]) === 'contact') continue;
    const tag = e.attributes?.TAG?.trim().toUpperCase();
    if (!tag || tag.endsWith('?') || !getDesignatorPrefix(doc.blocks[e.blockName])) continue;
    if (isAuxiliaryContact(e.blockName) && relays.has(tag)) continue;
    seen.set(tag, (seen.get(tag) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([t]) => t).sort();
}

/**
 * Give every electrical component a unique, explicit designator: the first component keeps its tag,
 * later duplicates and unset ("H?") ones get the next free number of their letter (H3, H4 …).
 */
export function fixComponentDesignators(doc: CadDocument): { doc: CadDocument; changed: number } {
  const used = new Set<string>();
  const keep = new Set<string>();
  const relays = new Set(relayReferences(doc).map(t => t.toUpperCase()));
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !getDesignatorPrefix(doc.blocks[e.blockName])) continue;
    const tag = e.attributes?.TAG?.trim().toUpperCase();
    // A relay contact keeps its coil's designation (K1): it is not a second component named K1.
    if (relayRole(doc.blocks[e.blockName]) === 'contact' || (tag && isAuxiliaryContact(e.blockName) && relays.has(tag))) {
      if (tag && !tag.endsWith('?')) keep.add(e.id);
      continue;
    }
    if (tag && !tag.endsWith('?') && !used.has(tag)) {
      used.add(tag);
      keep.add(e.id);
    }
  }
  const next = new Map<string, number>();
  let changed = 0;
  const entities = doc.entities.map((e) => {
    if (e.type !== 'insert' || keep.has(e.id)) return e;
    const prefix = getDesignatorPrefix(doc.blocks[e.blockName]);
    if (!prefix) return e;
    let n = next.get(prefix) ?? 1;
    while (used.has(`${prefix}${n}`.toUpperCase())) n++;
    const tag = `${prefix}${n}`;
    used.add(tag.toUpperCase());
    next.set(prefix, n + 1);
    changed++;
    return { ...e, attributes: { ...(e.attributes ?? {}), TAG: tag } };
  });
  return changed > 0 ? { doc: { ...doc, entities }, changed } : { doc, changed: 0 };
}

/**
 * Reference designators (F1, S1, H1, H2 …) for every component insert: the insert's `TAG` attribute
 * when set, otherwise auto-derived from the symbol's IEC letter in drawing order (never a block name
 * that cannot tell two lamps apart).
 */
export function resolveComponentDesignators(doc: CadDocument): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const pending: Array<{ id: string; prefix: string }> = [];
  for (const e of doc.entities) {
    if (e.type !== 'insert') continue;
    const tag = e.attributes?.TAG?.trim();
    if (tag && !tag.endsWith('?')) {
      out.set(e.id, tag);
      used.add(tag.toUpperCase());
      continue;
    }
    const prefix = getDesignatorPrefix(doc.blocks[e.blockName]);
    if (prefix) pending.push({ id: e.id, prefix });
  }
  const counters = new Map<string, number>();
  for (const p of pending) {
    let n = counters.get(p.prefix) ?? 0;
    let label: string;
    do {
      n++;
      label = `${p.prefix}${n}`;
    } while (used.has(label.toUpperCase()));
    counters.set(p.prefix, n);
    used.add(label.toUpperCase());
    out.set(p.id, label);
  }
  return out;
}

export interface ElectricalWireRow {
  /** The connection's own id (two wires may have the same number). */
  netId: string;
  wireNumber: string;
  fromComponent: string;
  fromPin: string;
  toComponent: string;
  toPin: string;
  fromSymbol: string;
  toSymbol: string;
  signal: string;
  /** @deprecated use fromComponent (kept for older callers) */
  fromBlock: string;
  /** @deprecated use toComponent (kept for older callers) */
  toBlock: string;
}

let symbolNames: Map<string, string> | undefined;
function symbolLabel(doc: CadDocument, ins: InsertEntity | undefined, lang: AppLanguage): string {
  if (!ins) return '';
  const blk = doc.blocks[ins.blockName];
  if (lang !== 'en' && blk?.description) {
    symbolNames ??= new Map(getAllBuiltInSymbols().map(s => [s.description, s.name]));
    const title = symbolNames.get(blk.description);
    if (title) return trUi(title, lang, 'symbol');
  }
  return blk?.description || ins.blockName;
}

function naturalWireCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** Only name a multiple selection made entirely of wire paths and their own labels. */
export function selectedWireNumbers(doc: CadDocument, ids: ReadonlySet<string>): string[] {
  if (ids.size < 2 || !doc.wireNets || ids.size > doc.wireNets.length * 2) return [];
  const paths = doc.wireNets.filter(net => ids.has(net.entityId));
  if (paths.length < 2) return [];
  const covered = new Set(paths.map(net => net.entityId));
  if (covered.size !== paths.length) return [];
  for (const net of paths) {
    if (net.labelEntityId && ids.has(net.labelEntityId)) covered.add(net.labelEntityId);
  }
  if (covered.size !== ids.size) return [];
  for (const entity of doc.entities) covered.delete(entity.id);
  return covered.size ? [] : paths.map(net => net.wireNumber);
}

/** A wire is selected by its path, optionally together with its own number label. */
export function selectedWireConnection(doc: CadDocument, ids: ReadonlySet<string>) {
  if (!doc.wireNets?.length || !ids.size || ids.size > 2) return null;
  let wire: WireNet | undefined;
  for (const net of doc.wireNets) {
    if (!ids.has(net.entityId)) continue;
    if (wire || (ids.size === 2 && (!net.labelEntityId || !ids.has(net.labelEntityId)))) return null;
    wire = net;
  }
  if (!wire) return null;
  const { entityId, labelEntityId, wireNumber, from, to } = wire;
  if (!doc.entities.some(e => e.id === entityId && e.type === 'polyline')) return null;
  if (ids.size === 2 && !doc.entities.some(e => e.id === labelEntityId && e.type === 'text')) return null;
  const target = doc.entities.find(e => e.id === to.insertId);
  if (target?.type !== 'insert') return null;
  const tags = resolveComponentDesignators(doc);
  const end = resolvePinOnInsert(doc, target, to.pinId);
  if (!end) return null;
  let point: Point2D;
  let fromPin: string;
  let fromLabel: string;
  if (from.kind === 'rail') {
    const rail = railIndex(doc).rails.get(from.railKey);
    if (!rail) return null;
    point = railPoint(rail, from.t);
    fromLabel = fromPin = rail.rail.name;
  } else {
    const source = doc.entities.find(e => e.id === from.insertId);
    if (source?.type !== 'insert') return null;
    const start = resolvePinOnInsert(doc, source, from.pinId);
    if (!start) return null;
    point = start.point;
    fromPin = pinTerminalLabel(doc, source, from.pinId);
    fromLabel = `${tags.get(source.id) ?? source.blockName}:${fromPin}`;
  }
  const toPin = pinTerminalLabel(doc, target, to.pinId);
  return {
    number: wireNumber,
    terminals: [
      { point, label: fromPin },
      { point: end.point, label: toPin },
    ],
    from: fromLabel,
    to: `${tags.get(target.id) ?? target.blockName}:${toPin}`,
  };
}

export function generateElectricalCrossRefReport(doc: CadDocument, lang: AppLanguage = readAppLanguage()): {
  wires: ElectricalWireRow[];
  csv: string;
} {
  const inserts = new Map<string, InsertEntity>();
  for (const e of doc.entities) if (e.type === 'insert') inserts.set(e.id, e);
  const designators = resolveComponentDesignators(doc);
  const { rails } = railIndex(doc);
  const wires: ElectricalWireRow[] = (doc.wireNets ?? [])
    .map((n) => {
      const rail = n.from.kind === 'rail' ? rails.get(n.from.railKey) : null;
      const fromIns = n.from.kind === 'rail' ? undefined : inserts.get(n.from.insertId);
      const toIns = inserts.get(n.to.insertId);
      const fromComponent = n.from.kind === 'rail' ? rail?.rail.name ?? '' : designators.get(n.from.insertId) ?? fromIns?.blockName ?? n.from.insertId;
      const toComponent = designators.get(n.to.insertId) ?? toIns?.blockName ?? n.to.insertId;
      return {
        netId: n.id,
        wireNumber: n.wireNumber,
        fromComponent,
        fromPin: n.from.kind === 'rail' ? '' : pinTerminalLabel(doc, fromIns, n.from.pinId),
        toComponent,
        toPin: pinTerminalLabel(doc, toIns, n.to.pinId),
        fromSymbol: rail ? trUi('Rail', lang) : symbolLabel(doc, fromIns, lang),
        toSymbol: symbolLabel(doc, toIns, lang),
        signal: n.signalName ?? '',
        fromBlock: fromComponent,
        toBlock: toComponent,
      };
    })
    .sort((a, b) => naturalWireCompare(a.wireNumber, b.wireNumber));
  const csv = [
    ['Wire', 'From', 'FromPin', 'To', 'ToPin', 'FromSymbol', 'ToSymbol', 'Signal']
      .map(key => csvSafeCell(trUi(key, lang))).join(','),
    ...wires.map((w) =>
      [w.wireNumber, w.fromComponent, w.fromPin, w.toComponent, w.toPin, w.fromSymbol, w.toSymbol, w.signal]
        .map(csvSafeCell)
        .join(','),
    ),
  ].join('\r\n');
  return { wires, csv };
}

/** Insert the wire list as a TABLE on the drawing (sized to the schematic symbols). */
export function wireReportToTableEntity(
  report: ReturnType<typeof generateElectricalCrossRefReport>,
  doc: CadDocument,
  position: Point2D,
  lang: AppLanguage = readAppLanguage(),
): TableEntity {
  const first = doc.wireNets?.[0];
  const firstIns = first?.from.kind === 'rail' ? first.to : first?.from;
  const h = firstIns ? wireNumberHeight(doc, firstIns) : doc.settings.textHeight || 3.5;
  const cells: string[][] = [
    ['Wire', 'From', 'Pin', 'To', 'Pin', 'Signal'].map(key => trUi(key, lang)),
    ...report.wires.map((w) => [w.wireNumber, w.fromComponent, w.fromPin, w.toComponent, w.toPin, w.signal]),
  ];
  // Never drop the list on a hidden layer: E-WIRE when it is shown, else the current layer.
  const wireLayer = doc.layers.find((l) => l.name === WIRE_LAYER);
  const layer = wireLayer && wireLayer.visible && !wireLayer.frozen ? WIRE_LAYER : doc.currentLayer || '0';
  return {
    ...makeBaseProps(doc),
    layer,
    type: 'table',
    title: `${trUi('Wire List', lang)} (${report.wires.length})`,
    position: { ...position },
    rows: cells.length,
    cols: 6,
    colWidths: [5, 5, 4, 5, 4, 7].map((min, col) => h * cells.reduce(
      (width, row) => Math.max(width, 1 + Array.from(row[col]).length * 0.85), min)),
    rowHeights: cells.map(() => h * 2),
    cells,
    textHeight: h,
  };
}

export { samplePolyline };
