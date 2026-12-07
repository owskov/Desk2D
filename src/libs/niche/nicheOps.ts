import {
  angleBetweenPoints,
  bboxFromPoints,
  bboxSize,
  dist,
  matApply,
  matBlockTransform,
  Point2D,
  pointInPolygon,
  polygonArea,
  pt,
  rotatePoint,
  samplePolyline,
} from '@geom/index';
import {
  breakEntityAtPoints,
  CadDocument,
  CadEntity,
  computeBlockLocalBounds,
  createId,
  detectEnclosedLoops,
  entityBBox,
  getDesignatorPrefix,
  InsertEntity,
  isEntityLocked,
  isEntityVisible,
  Layer,
  LineEntity,
  makeBaseProps,
  mmPerUnit,
  MLineEntity,
  PolylineEntity,
  TableEntity,
  TextEntity,
  TraceOverlay,
  transformLocalBlockPoint,
  WireNet,
  WirePinRef,
} from '@core/index';
import { exportDocumentToSvg } from '@export/index';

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
  length: number; // along grain
  width: number;  // across grain
  grainAngleDeg: number;
  quantity: number;
  areaM2: number;
}

export interface CutListReport {
  rows: CutListRow[];
  totalParts: number;
  totalAreaM2: number;
  csv: string;
}

/**
 * FR-041: Compute woodworking panel dimensions in the local grain-aligned coordinate frame (OBB)
 * so rotated boards report exact true length (along grain) & width (across grain)!
 */
export function generateWoodworkingCutList(
  doc: CadDocument,
  entityIds?: readonly string[],
): CutListReport {
  const idSet = entityIds ? new Set(entityIds) : null;
  const toMm =
    doc.settings.units === 'm' ? 1000 : doc.settings.units === 'cm' ? 10 : doc.settings.units === 'in' ? 25.4 : doc.settings.units === 'ft' ? 304.8 : 1;

  const rows: CutListRow[] = [];
  let idx = 1;
  for (const e of doc.entities) {
    if (idSet && !idSet.has(e.id)) continue;
    if (!e.cutListMeta && e.type !== 'polyline') continue;
    if (e.type === 'polyline' && !e.closed && !e.cutListMeta) continue;

    const meta = e.cutListMeta ?? {};
    const grainDeg = meta.grainAngleDeg ?? 0;
    const grainRad = (grainDeg * Math.PI) / 180;

    let lengthMm: number;
    let widthMm: number;
    if (e.type === 'polyline' && e.vertices.length >= 3) {
      const pts = samplePolyline(e.vertices, e.closed);
      const origin = pt(0, 0);
      // Rotate into grain-aligned local frame (-grainRad) so X = along grain, Y = across grain
      const localPts = pts.map((p) => rotatePoint(p, origin, -grainRad));
      const obb = bboxFromPoints(localPts);
      const sz = bboxSize(obb);
      lengthMm = sz.width * toMm;
      widthMm = sz.height * toMm;
    } else {
      const bb = entityBBox(e, doc);
      const sz = bboxSize(bb);
      lengthMm = sz.width * toMm;
      widthMm = sz.height * toMm;
    }

    if (lengthMm < 1e-3 && widthMm < 1e-3) continue;
    const qty = Math.max(1, Math.floor(meta.quantity ?? 1));
    const thicknessMm = Number(((meta.thickness ?? (doc.settings.units === 'in' ? 0.75 : 18)) * (meta.thickness !== undefined ? toMm : (doc.settings.units === 'in' ? 25.4 : 1))).toFixed(2));
    const length = Number(lengthMm.toFixed(2));
    const width = Number(widthMm.toFixed(2));
    const areaM2 = Number(((length * width * qty) / 1_000_000).toFixed(4));
    rows.push({
      entityId: e.id,
      partName: meta.partName ?? `Panel ${idx++}`,
      material: meta.material ?? 'Plywood',
      thicknessMm,
      length,
      width,
      grainAngleDeg: grainDeg,
      quantity: qty,
      areaM2,
    });
  }

  const header = ['Part', 'Material', 'Thickness (mm)', 'Length Along Grain (mm)', 'Width Across Grain (mm)', 'Grain (deg)', 'Qty', 'Area (m2)'];
  const csvLines = [
    header.join(','),
    ...rows.map((r) =>
      [r.partName, r.material, r.thicknessMm, r.length, r.width, r.grainAngleDeg, r.quantity, r.areaM2]
        .map(csvSafeCell)
        .join(','),
    ),
  ];

  return {
    rows,
    totalParts: rows.reduce((s, r) => s + r.quantity, 0),
    totalAreaM2: Number(rows.reduce((s, r) => s + r.areaM2, 0).toFixed(4)),
    csv: csvLines.join('\r\n'),
  };
}

export function cutListToTableEntity(report: CutListReport, doc: CadDocument, position: Point2D): TableEntity {
  const h = doc.settings.textHeight || 10;
  const cells: string[][] = [
    ['Part', 'Material', 'Thk', 'Length', 'Width', 'Grain', 'Qty', 'm²'],
    ...report.rows.map((r) => [
      r.partName,
      r.material,
      String(r.thicknessMm),
      String(r.length),
      String(r.width),
      `${r.grainAngleDeg}°`,
      String(r.quantity),
      String(r.areaM2),
    ]),
  ];
  return {
    ...makeBaseProps(doc),
    type: 'table',
    title: `WOODWORKING CUT LIST (${report.totalParts} pcs, ${report.totalAreaM2} m²)`,
    position: { ...position },
    rows: cells.length,
    cols: 8,
    colWidths: [h * 12, h * 10, h * 5, h * 7, h * 7, h * 6, h * 5, h * 7],
    rowHeights: cells.map(() => h * 2),
    cells,
    textHeight: h,
  };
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
  const cy = blk.wallCenterY ?? blk.basePoint?.y ?? 0;
  return { l: pt(bx + lb.minX, cy), r: pt(bx + lb.maxX, cy) };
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
 * FR-042: Align a door/window INSERT to the nearest segment of an MLINE wall and cut an automatic opening.
 * The opening is centred on the door/window itself (jamb to jamb), not on its insertion (hinge) point.
 */
export function insertSmartWallOpening(
  doc: CadDocument,
  wallId: string,
  insertId: string,
  openingWidth?: number,
): { doc: CadDocument; aligned: boolean } {
  const wall = doc.entities.find((e): e is MLineEntity => e.id === wallId && e.type === 'mline');
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  if (!wall || !ins || wall.points.length < 2) return { doc, aligned: false };

  const probe = currentOpeningCenter(ins, doc);
  let bestSeg = -1, bestDist = Infinity, bestProj = wall.points[0];
  const segCount = wall.closed ? wall.points.length : wall.points.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = wall.points[i], b = wall.points[(i + 1) % wall.points.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((probe.x - a.x) * dx + (probe.y - a.y) * dy) / l2));
    const proj = pt(a.x + t * dx, a.y + t * dy);
    const d = dist(probe, proj);
    if (d < bestDist) {
      bestDist = d; bestSeg = i; bestProj = proj;
    }
  }
  if (bestSeg < 0) return { doc, aligned: false };
  const a = wall.points[bestSeg];
  const b = wall.points[(bestSeg + 1) % wall.points.length];
  const alignedIns = alignInsertOnLine(ins, doc, a, b, bestProj);
  const span = computeOpeningSpan(alignedIns, doc, a, b);
  if (!span) return { doc, aligned: false };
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
 */
export function healSmartWallOpenings(doc: CadDocument, maxDetachmentMultiplier = 1.5): { doc: CadDocument; healedCount: number; reprojectedCount: number } {
  const insertMap = new Map<string, InsertEntity>();
  for (const e of doc.entities) if (e.type === 'insert') insertMap.set(e.id, e);
  let healedCount = 0;
  let reprojectedCount = 0;

  const entities = doc.entities.map((e) => {
    if (e.type !== 'mline' || !e.openings || e.openings.length === 0) return e;
    const detachTol = Math.max(1e-3, e.width * maxDetachmentMultiplier);
    const nextOpenings: NonNullable<MLineEntity['openings']> = [];
    let changed = false;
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
        changed = true;
        continue;
      }
      if (Math.abs(span.center - op.offsetAlong) > 1e-4 || Math.abs(span.width - op.width) > 1e-4) {
        reprojectedCount++;
        changed = true;
        nextOpenings.push({ ...op, offsetAlong: span.center, width: span.width });
      } else {
        nextOpenings.push(op);
      }
    }
    return changed ? { ...e, openings: nextOpenings } : e;
  });
  if (healedCount === 0 && reprojectedCount === 0) return { doc, healedCount, reprojectedCount };
  return { doc: { ...doc, entities }, healedCount, reprojectedCount };
}

interface StraightSeg {
  entityId: string;
  /** Vertex index for polylines (segment i -> i+1), -1 for LINE */
  index: number;
  a: Point2D;
  b: Point2D;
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

/**
 * FR-042: Cut a door/window opening into a wall drawn with plain LINE / PLINE faces (no MLINE).
 * The picked face and its nearest parallel partner face (≤ 80 cm away) are broken jamb to jamb and
 * closed with jamb lines; the door is centred in the wall. This is a one-time cut: unlike MLINE walls,
 * the hole does not follow the door when it is moved later.
 */
/**
 * The two jamb segments of a LINE/PLINE wall opening a door/window sits in (both ends of its wall
 * line — jamb to jamb — lie on lines running across the wall), or null when it is not in such an opening.
 */
function findLineWallOpeningJambs(doc: CadDocument, ins: InsertEntity): { p1: Point2D; p2: Point2D; j1: StraightSeg; j2: StraightSeg } | null {
  const blk = doc.blocks[ins.blockName];
  if (!blk || blk.connectionPins?.length) return null;
  const ends = blockWallLineEndpoints(ins, doc);
  if (!ends) return null;
  const p1 = transformLocalBlockPoint(ends.l, blk, ins, doc);
  const p2 = transformLocalBlockPoint(ends.r, blk, ins, doc);
  const span = dist(p1, p2);
  if (span < 1e-9) return null;
  const tol = span * 1e-6;
  const jambAt = (p: Point2D): StraightSeg | null => {
    for (const e of doc.entities) {
      if (e.type !== 'line' && e.type !== 'polyline') continue;
      for (const sg of straightSegmentsOf(e)) {
        const dx = sg.b.x - sg.a.x, dy = sg.b.y - sg.a.y;
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-18) continue;
        // jamb lines run across the wall (perpendicular to the door's wall line)
        if (Math.abs(dx * (p2.x - p1.x) + dy * (p2.y - p1.y)) > 1e-6 * Math.sqrt(l2) * span) continue;
        const t = ((p.x - sg.a.x) * dx + (p.y - sg.a.y) * dy) / l2;
        if (t < -1e-9 || t > 1 + 1e-9) continue;
        if (Math.hypot(sg.a.x + t * dx - p.x, sg.a.y + t * dy - p.y) <= tol) return sg;
      }
    }
    return null;
  };
  const j1 = jambAt(p1);
  if (!j1) return null;
  const j2 = jambAt(p2);
  return j2 ? { p1, p2, j1, j2 } : null;
}

/** True when a door/window already sits in a LINE/PLINE wall opening cut by WALLOPENING. */
export function isInsertInLineWallOpening(doc: CadDocument, insertId: string): boolean {
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  return Boolean(ins && findLineWallOpeningJambs(doc, ins));
}

export function cutOpeningInLineWall(
  doc: CadDocument,
  wallEntityId: string,
  insertId: string,
  pickPt?: Point2D,
): { doc: CadDocument; aligned: boolean; partnerFound: boolean; alreadyOpen?: boolean; reason?: string } {
  const wallEnt = doc.entities.find((e) => e.id === wallEntityId && (e.type === 'line' || e.type === 'polyline'));
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  if (!wallEnt || !ins) return { doc, aligned: false, partnerFound: false };
  if (!isEntityVisible(wallEnt, doc) || isEntityLocked(wallEnt, doc)) {
    return { doc, aligned: false, partnerFound: false, reason: 'That wall is on a hidden or locked layer.' };
  }
  if (isInsertInLineWallOpening(doc, insertId)) return { doc, aligned: false, partnerFound: false, alreadyOpen: true };
  const probe = currentOpeningCenter(ins, doc);
  const face = nearestStraightSeg(wallEnt, pickPt ?? probe);
  if (!face) return { doc, aligned: false, partnerFound: false };
  const len = dist(face.a, face.b);
  const ux = (face.b.x - face.a.x) / len;
  const uy = (face.b.y - face.a.y) / len;
  const nx = -uy;
  const ny = ux;
  const maxThk = 800 / mmPerUnit(doc.settings.units);
  const sProbe = (probe.x - face.a.x) * ux + (probe.y - face.a.y) * uy;

  // Nearest parallel partner face that overlaps the door position
  let partner: StraightSeg | null = null;
  let partnerOff = 0;
  for (const e of doc.entities) {
    if (e.type !== 'line' && e.type !== 'polyline') continue;
    if (!isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
    for (const s of straightSegmentsOf(e)) {
      if (s.entityId === face.entityId && s.index === face.index) continue;
      const sl = dist(s.a, s.b);
      if (sl < 1e-9) continue;
      const vx = (s.b.x - s.a.x) / sl, vy = (s.b.y - s.a.y) / sl;
      if (Math.abs(ux * vy - uy * vx) > 0.01) continue;
      const off = (s.a.x - face.a.x) * nx + (s.a.y - face.a.y) * ny;
      if (Math.abs(off) < 1e-6 || Math.abs(off) > maxThk) continue;
      const t0 = (s.a.x - face.a.x) * ux + (s.a.y - face.a.y) * uy;
      const t1 = (s.b.x - face.a.x) * ux + (s.b.y - face.a.y) * uy;
      if (sProbe < Math.min(t0, t1) - 1e-6 || sProbe > Math.max(t0, t1) + 1e-6) continue;
      if (!partner || Math.abs(off) < Math.abs(partnerOff)) {
        partner = s;
        partnerOff = off;
      }
    }
  }

  const half = partner ? partnerOff / 2 : 0;
  const ca = pt(face.a.x + nx * half, face.a.y + ny * half);
  const cb = pt(face.b.x + nx * half, face.b.y + ny * half);
  const target = pt(ca.x + ux * sProbe, ca.y + uy * sProbe);
  const alignedIns = alignInsertOnLine(ins, doc, ca, cb, target);
  const span = computeOpeningSpan(alignedIns, doc, ca, cb);
  if (!span) return { doc, aligned: false, partnerFound: false };
  const s1 = span.center - span.width / 2;
  const s2 = span.center + span.width / 2;
  // The door already sits in a gap of this face (opening cut before): never cut twice or add duplicate jambs.
  const eps = 1e-6 * Math.max(1, len);
  if (s1 >= len - eps || s2 <= eps) return { doc, aligned: false, partnerFound: false, alreadyOpen: true };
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

  let entities = doc.entities.map((e) => (e.id === ins.id ? alignedIns : e));
  const breakNear = (list: CadEntity[], entityId: string, p1: Point2D, p2: Point2D): CadEntity[] => {
    const mid = pt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
    // After a first break the same polyline may have been split: pick the piece closest to this cut.
    let targetIdx = list.findIndex((e) => e.id === entityId);
    if (targetIdx < 0) {
      let bestD = Infinity;
      list.forEach((e, idx) => {
        if (!(e.type === 'line' || e.type === 'polyline') || !(e as { _wallCut?: boolean })._wallCut) return;
        const s = nearestStraightSeg(e, mid);
        if (!s) return;
        const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((mid.x - s.a.x) * dx + (mid.y - s.a.y) * dy) / l2)) : 0;
        const d = Math.hypot(s.a.x + t * dx - mid.x, s.a.y + t * dy - mid.y);
        if (d < bestD) {
          bestD = d;
          targetIdx = idx;
        }
      });
    }
    if (targetIdx < 0) return list;
    const pieces = breakEntityAtPoints(list[targetIdx], p1, p2);
    if (!pieces) return list;
    const tagged = pieces.map((p) => Object.assign(p, { _wallCut: true }));
    return [...list.slice(0, targetIdx), ...tagged, ...list.slice(targetIdx + 1)];
  };
  entities = breakNear(entities, face.entityId, onFace(s1, 0), onFace(s2, 0));
  if (partner) {
    entities = breakNear(entities, partner.entityId, onFace(s1, partnerOff), onFace(s2, partnerOff));
    const style = { layer: wallEnt.layer, color: wallEnt.color, linetype: wallEnt.linetype, lineweight: wallEnt.lineweight, ltscale: wallEnt.ltscale, visible: true };
    const jamb1: LineEntity = { ...style, id: createId(), type: 'line', p1: onFace(s1, 0), p2: onFace(s1, partnerOff) };
    const jamb2: LineEntity = { ...style, id: createId(), type: 'line', p1: onFace(s2, 0), p2: onFace(s2, partnerOff) };
    entities = [...entities, jamb1, jamb2];
  }
  // Strip the internal marker
  entities = entities.map((e) => {
    if (!(e as { _wallCut?: boolean })._wallCut) return e;
    const { _wallCut: _drop, ...rest } = e as CadEntity & { _wallCut?: boolean };
    return rest as CadEntity;
  });
  return { doc: { ...doc, entities }, aligned: true, partnerFound: Boolean(partner) };
}

/** Text height for room tags: readable at normal zoom, scaled to the room and clamped to 10–30 cm. */
export function computeRoomTagTextHeight(roomWidth: number, roomHeight: number, units: CadDocument['settings']['units']): number {
  const perMm = mmPerUnit(units);
  const minSide = Math.max(0, Math.min(roomWidth, roomHeight));
  let h = Math.min(300 / perMm, Math.max(100 / perMm, minSide / 22));
  if (minSide > 0) h = Math.min(h, minSide / 6);
  return h;
}

/** Format a number with a fixed number of decimals and an optional Danish decimal comma. */
export function formatDecimal(v: number, decimals: number, decimalComma = false): string {
  const s = v.toFixed(decimals);
  return decimalComma ? s.replace('.', ',') : s;
}

/**
 * Room areas are measured to the wall faces: smart MLINE openings are bridged (as if closed) and the
 * doors/windows sitting in them are ignored, so swing arcs and jambs never distort the room boundary.
 */
function roomDetectionDoc(doc: CadDocument): CadDocument {
  const skip = new Set<string>();
  const bridges: LineEntity[] = [];
  let mlineOpenings = false;
  for (const e of doc.entities) {
    if (e.type === 'mline' && e.openings && e.openings.length > 0) {
      mlineOpenings = true;
      for (const o of e.openings) skip.add(o.insertId);
    }
  }
  // LINE/PLINE walls: close each cut opening along both wall faces (jamb end to jamb end)
  for (const e of doc.entities) {
    if (e.type !== 'insert' || skip.has(e.id)) continue;
    const jambs = findLineWallOpeningJambs(doc, e);
    if (!jambs) continue;
    skip.add(e.id);
    const { p1, p2, j1, j2 } = jambs;
    const ux = p2.x - p1.x, uy = p2.y - p1.y;
    const side = (q: Point2D) => (q.x - p1.x) * -uy + (q.y - p1.y) * ux;
    const [a1, b1] = side(j1.a) <= side(j1.b) ? [j1.a, j1.b] : [j1.b, j1.a];
    const [a2, b2] = side(j2.a) <= side(j2.b) ? [j2.a, j2.b] : [j2.b, j2.a];
    for (const [q1, q2] of [[a1, a2], [b1, b2]] as const) {
      bridges.push({ ...makeBaseProps(doc), type: 'line', p1: { ...q1 }, p2: { ...q2 } });
    }
  }
  if (skip.size === 0 && !mlineOpenings) return doc;
  const kept = doc.entities
    .filter((e) => !skip.has(e.id))
    .map((e) => (e.type === 'mline' && e.openings && e.openings.length > 0 ? { ...e, openings: [] } : e));
  return { ...doc, entities: bridges.length > 0 ? [...kept, ...bridges] : kept };
}

/**
 * FR-042: Detect an enclosed room around `seedPt` and stamp a Room Name + Area tag guaranteed INSIDE the room.
 * The tag is two centred TEXT lines (name, area) on layer `A-ROOM`, sized to the room so it is readable.
 */
export function createRoomAreaTag(
  doc: CadDocument,
  seedPt: Point2D,
  roomName = 'ROOM',
  options?: { decimalComma?: boolean },
): { doc: CadDocument; area: number; formattedArea: string; tagEntity: TextEntity | null; areaEntity: TextEntity | null } {
  const loops = detectEnclosedLoops(roomDetectionDoc(doc), seedPt);
  if (!loops || loops.length === 0) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null, areaEntity: null };
  }
  const rawArea = Math.max(
    0,
    polygonArea(loops[0]) - loops.slice(1).reduce((s, l) => s + polygonArea(l), 0),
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

  const bb = bboxFromPoints(loops[0]);
  const aabbCenter = pt((bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2);
  // Guarantee tag lands INSIDE concave / L-shaped rooms by checking pointInPolygon!
  const insideOuter = pointInPolygon(aabbCenter, loops[0]);
  const insideHole = loops.slice(1).some((h) => pointInPolygon(aabbCenter, h));
  const tagPos = insideOuter && !insideHole ? aabbCenter : { ...seedPt };
  const h = computeRoomTagTextHeight(bb.maxX - bb.minX, bb.maxY - bb.minY, unit);
  const layers = ensureNamedLayer(doc.layers, ROOM_TAG_LAYER, '#22c55e');
  const layer = resolveLayerName(layers, ROOM_TAG_LAYER);
  const name = roomName.trim() || 'ROOM';

  const tagEntity: TextEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'text',
    position: pt(tagPos.x, tagPos.y + h * 0.35),
    text: name,
    height: h,
    rotation: 0,
    align: 'center',
    bold: true,
  };
  const areaEntity: TextEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'text',
    position: pt(tagPos.x, tagPos.y - h * 1.15),
    text: formattedArea,
    height: h * 0.75,
    rotation: 0,
    align: 'center',
  };
  return {
    doc: { ...doc, layers, entities: [...doc.entities, tagEntity, areaEntity] },
    area: displayVal,
    formattedArea,
    tagEntity,
    areaEntity,
  };
}

// ============================================================================
// FR-043: Offline Shareable HTML Redline Viewer (True CAD World Coords via SVG CTM)
// ============================================================================

export interface RedlinePayload {
  format: 'Desk2D-Redlines';
  version: 1;
  coordSpace?: 'cad-world-v1';
  drawingId?: string;
  author: string;
  createdAt: string;
  notes: Array<{ x: number; y: number; text: string }>;
  strokes: Array<{ points: Point2D[]; color?: string }>;
}

/**
 * FR-043: Export a standalone offline HTML review file with restrictive CSP and exact SVG CTM
 * world-coordinate projection (`svgEl.getScreenCTM().inverse()` -> `{ x: svgPt.x, y: -svgPt.y }`).
 */
export function exportShareableRedlineHtml(doc: CadDocument, title?: string): string {
  const safeTitle = (title ?? doc.name).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const safeDrawingId = doc.id.replace(/[^a-zA-Z0-9_-]/g, '');
  // Strip XML prolog for valid HTML5 inline SVG
  const rawSvg = exportDocumentToSvg(doc, { theme: 'dark', background: true, monochrome: false });
  const svg = rawSvg.replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none';" />
<title>${safeTitle} — Desk2D Offline Review</title>
<style>
  html,body{margin:0;height:100%;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;overflow:hidden}
  header{display:flex;gap:8px;align-items:center;padding:8px 12px;background:#1e293b;border-bottom:1px solid #334155}
  button{background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:4px 10px;cursor:pointer}
  button.active{background:#0284c7;border-color:#38bdf8}
  #stage{position:relative;width:100%;height:calc(100% - 46px);overflow:hidden;touch-action:none}
  #wrap{position:absolute;inset:0;transform-origin:0 0}
  svg{width:100%;height:100%;display:block}
  #overlay{position:absolute;inset:0;pointer-events:none}
</style>
</head>
<body>
<header>
  <strong>${safeTitle}</strong>
  <button id="btnPan" class="active">Pan / Zoom</button>
  <button id="btnDraw">Redline Pen</button>
  <button id="btnNote">Add Note</button>
  <button id="btnExport">Export Redlines JSON</button>
</header>
<div id="stage">
  <div id="wrap">${svg}</div>
  <canvas id="overlay"></canvas>
</div>
<script>
(function(){
  var mode='pan', scale=1, tx=0, ty=0, notes=[], strokes=[], cur=null;
  var wrap=document.getElementById('wrap'), stage=document.getElementById('stage'), cv=document.getElementById('overlay'), ctx=cv.getContext('2d');
  var svgEl=wrap.querySelector('svg');
  function clientToCad(cx,cy){
    if(svgEl&&svgEl.getScreenCTM){
      var ctm=svgEl.getScreenCTM();
      if(ctm){
        var p=svgEl.createSVGPoint(); p.x=cx; p.y=cy;
        var sp=p.matrixTransform(ctm.inverse());
        return {x:sp.x, y:-sp.y};
      }
    }
    var r=stage.getBoundingClientRect();
    return {x:(cx-r.left-tx)/scale, y:-(cy-r.top-ty)/scale};
  }
  function cadToOverlay(pt){
    var r=stage.getBoundingClientRect();
    if(svgEl&&svgEl.getScreenCTM){
      var ctm=svgEl.getScreenCTM();
      if(ctm){
        var p=svgEl.createSVGPoint(); p.x=pt.x; p.y=-pt.y;
        var sp=p.matrixTransform(ctm);
        return {x:sp.x-r.left, y:sp.y-r.top};
      }
    }
    return {x:pt.x*scale+tx, y:-pt.y*scale+ty};
  }
  function resize(){cv.width=stage.clientWidth;cv.height=stage.clientHeight;redraw();}
  function redraw(){
    wrap.style.transform='translate('+tx+'px,'+ty+'px) scale('+scale+')';
    ctx.clearRect(0,0,cv.width,cv.height);
    ctx.strokeStyle='#f43f5e'; ctx.lineWidth=2;
    strokes.forEach(function(s){ctx.beginPath();s.points.forEach(function(pt,i){var o=cadToOverlay(pt);i?ctx.lineTo(o.x,o.y):ctx.moveTo(o.x,o.y);});ctx.stroke();});
    ctx.fillStyle='#facc15'; ctx.font='13px sans-serif';
    notes.forEach(function(n){var o=cadToOverlay(n);ctx.fillText('● '+n.text, o.x, o.y);});
  }
  function setMode(m){mode=m;['Pan','Draw','Note'].forEach(function(k){document.getElementById('btn'+k).className=(m===k.toLowerCase()?'active':'');});}
  document.getElementById('btnPan').onclick=function(){setMode('pan');};
  document.getElementById('btnDraw').onclick=function(){setMode('draw');};
  document.getElementById('btnNote').onclick=function(){setMode('note');};
  document.getElementById('btnExport').onclick=function(){
    var data={format:'Desk2D-Redlines',version:1,coordSpace:'cad-world-v1',drawingId:'${safeDrawingId}',author:'Reviewer',createdAt:new Date().toISOString(),notes:notes,strokes:strokes};
    var a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    a.download='redlines.json'; a.click();
  };
  stage.onwheel=function(e){e.preventDefault();var f=e.deltaY<0?1.12:0.89;scale=Math.max(0.1,Math.min(40,scale*f));redraw();};
  var dragging=false, lx=0, ly=0;
  stage.onpointerdown=function(e){
    var wpt=clientToCad(e.clientX,e.clientY);
    if(mode==='note'){var t=prompt('Redline comment:');if(t){notes.push({x:wpt.x,y:wpt.y,text:t});redraw();}return;}
    dragging=true; lx=e.clientX; ly=e.clientY;
    if(mode==='draw'){cur={points:[wpt],color:'#f43f5e'};strokes.push(cur);}
  };
  stage.onpointermove=function(e){
    if(!dragging)return;
    if(mode==='pan'){tx+=e.clientX-lx;ty+=e.clientY-ly;lx=e.clientX;ly=e.clientY;redraw();}
    else if(mode==='draw'&&cur){cur.points.push(clientToCad(e.clientX,e.clientY));redraw();}
  };
  stage.onpointerup=function(){dragging=false;cur=null;};
  window.onresize=resize; resize();
})();
</script>
</body>
</html>`;
}

export function importRedlinesToTrace(
  doc: CadDocument,
  redlineJson: string,
  traceName = 'Client Redlines',
): { doc: CadDocument; trace: TraceOverlay | null; importedCount: number; error?: string } {
  if (typeof redlineJson !== 'string' || redlineJson.length > 5_000_000) {
    return { doc, trace: null, importedCount: 0, error: 'Redline payload exceeds 5 MB safety limit.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(redlineJson);
  } catch {
    return { doc, trace: null, importedCount: 0, error: 'Malformed redline JSON.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { doc, trace: null, importedCount: 0, error: 'Invalid redline payload object.' };
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.format !== 'Desk2D-Redlines' || rec.version !== 1) {
    return { doc, trace: null, importedCount: 0, error: 'Unsupported redline format or version.' };
  }
  if (rec.strokes !== undefined && !Array.isArray(rec.strokes)) {
    return { doc, trace: null, importedCount: 0, error: 'Invalid strokes array.' };
  }
  if (rec.notes !== undefined && !Array.isArray(rec.notes)) {
    return { doc, trace: null, importedCount: 0, error: 'Invalid notes array.' };
  }

  const base = makeBaseProps(doc);
  const traceEntities: CadEntity[] = [];
  const rawStrokes = Array.isArray(rec.strokes) ? rec.strokes.slice(0, 2000) : [];
  const rawNotes = Array.isArray(rec.notes) ? rec.notes.slice(0, 2000) : [];

  for (const s of rawStrokes) {
    if (!s || typeof s !== 'object' || !Array.isArray((s as Record<string, unknown>).points)) continue;
    const pts = ((s as Record<string, unknown>).points as unknown[])
      .slice(0, 5000)
      .filter((p): p is Point2D => Boolean(p && typeof p === 'object' && typeof (p as Point2D).x === 'number' && typeof (p as Point2D).y === 'number' && Number.isFinite((p as Point2D).x) && Number.isFinite((p as Point2D).y)));
    if (pts.length >= 2) {
      traceEntities.push({
        ...base,
        id: createId(),
        color: '#f43f5e',
        type: 'polyline',
        closed: false,
        vertices: pts.map((p) => ({ x: p.x, y: p.y })),
      });
    }
  }
  for (const n of rawNotes) {
    if (!n || typeof n !== 'object') continue;
    const nr = n as Record<string, unknown>;
    if (typeof nr.x !== 'number' || typeof nr.y !== 'number' || !Number.isFinite(nr.x) || !Number.isFinite(nr.y) || typeof nr.text !== 'string') {
      continue;
    }
    traceEntities.push({
      ...base,
      id: createId(),
      color: '#facc15',
      type: 'text',
      position: pt(nr.x, nr.y),
      text: nr.text.slice(0, 500),
      height: doc.settings.textHeight || 10,
      rotation: 0,
      align: 'left',
    });
  }

  const trace: TraceOverlay = {
    id: createId(),
    name: traceName.slice(0, 120),
    author: typeof rec.author === 'string' ? rec.author.slice(0, 80) : 'Reviewer',
    createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
    visible: true,
    entities: traceEntities,
  };

  return {
    doc: { ...doc, traces: [...(doc.traces ?? []), trace], activeTraceId: trace.id },
    trace,
    importedCount: traceEntities.length,
  };
}

// ============================================================================
// FR-044: Electrical Netlists, Pin-Aware Smart Orthogonal Wires & Cross-References
// ============================================================================

export function resolveBlockPinWorldPosition(
  doc: CadDocument,
  ref: WirePinRef,
  strictPinLookup = true,
): { point: Point2D; direction?: 'left' | 'right' | 'up' | 'down' } | null {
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

function buildOrthogonalRoute(
  a: Point2D,
  b: Point2D,
  dirA?: 'left' | 'right' | 'up' | 'down',
  dirB?: 'left' | 'right' | 'up' | 'down',
): Point2D[] {
  const stub = Math.min(12, Math.max(2, dist(a, b) * 0.15));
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
): { insertId: string; pinId: string; point: Point2D } | null {
  let best: { insertId: string; pinId: string; point: Point2D } | null = null;
  let bestD = tol;
  for (const e of doc.entities) {
    if (e.type !== 'insert') continue;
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
        bestD = d;
        best = { insertId: e.id, pinId: pinDef.id, point: r.point };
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
): { from: WirePinRef; to: WirePinRef } | null {
  const insA = doc.entities.find((e): e is InsertEntity => e.id === insertIdA && e.type === 'insert');
  const insB = doc.entities.find((e): e is InsertEntity => e.id === insertIdB && e.type === 'insert');
  if (!insA || !insB) return null;
  const pinsA = validPinsOf(doc, insA);
  const pinsB = validPinsOf(doc, insB);
  if (pinsA.length === 0 || pinsB.length === 0) return null;
  const used = new Set<string>();
  for (const n of doc.wireNets ?? []) {
    used.add(`${n.from.insertId}|${n.from.pinId}`);
    used.add(`${n.to.insertId}|${n.to.pinId}`);
  }
  let best: { from: WirePinRef; to: WirePinRef } | null = null;
  let bestScore = Infinity;
  for (const pa of pinsA) {
    const ra = resolveBlockPinWorldPosition(doc, { insertId: insA.id, pinId: pa.id }, true);
    if (!ra) continue;
    for (const pb of pinsB) {
      const rb = resolveBlockPinWorldPosition(doc, { insertId: insB.id, pinId: pb.id }, true);
      if (!rb) continue;
      const penalty = (used.has(`${insA.id}|${pa.id}`) ? 1 : 0) + (used.has(`${insB.id}|${pb.id}`) ? 1 : 0);
      const score = penalty * 1e12 + dist(ra.point, rb.point);
      if (score < bestScore) {
        bestScore = score;
        best = { from: { insertId: insA.id, pinId: pa.id }, to: { insertId: insB.id, pinId: pb.id } };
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

/** Wire-number label size: 3.5 mm at the symbol's own scale (so it matches the schematic symbols). */
function wireLabelHeight(doc: CadDocument, ref: WirePinRef): number {
  const ins = doc.entities.find((e): e is InsertEntity => e.id === ref.insertId && e.type === 'insert');
  const s = ins ? Math.abs(ins.scaleY || ins.scaleX || 1) : 1;
  return 3.5 * (Number.isFinite(s) && s > 0 ? s : 1);
}

function wireLabelPlacement(route: readonly Point2D[], h: number): { position: Point2D; align: 'center' | 'left' } {
  let bestI = 0;
  let bestLen = -1;
  for (let i = 0; i < route.length - 1; i++) {
    const l = dist(route[i], route[i + 1]);
    if (l > bestLen) {
      bestLen = l;
      bestI = i;
    }
  }
  const a = route[bestI] ?? pt(0, 0);
  const b = route[bestI + 1] ?? a;
  const mid = pt((a.x + b.x) / 2, (a.y + b.y) / 2);
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  return horizontal
    ? { position: pt(mid.x, mid.y + h * 0.5), align: 'center' }
    : { position: pt(mid.x + h * 0.5, mid.y - h * 0.5), align: 'left' };
}

export function connectBlockPinsWithWire(
  doc: CadDocument,
  from: WirePinRef,
  to: WirePinRef,
  options?: { wireNumber?: string; signalName?: string; gauge?: string },
): { doc: CadDocument; wireNet: WireNet | null } {
  const rA = resolveBlockPinWorldPosition(doc, from, true);
  const rB = resolveBlockPinWorldPosition(doc, to, true);
  if (!rA || !rB) return { doc, wireNet: null };

  const layers = ensureNamedLayer(doc.layers, WIRE_LAYER, '#38bdf8');
  const layer = resolveLayerName(layers, WIRE_LAYER);
  const route = buildOrthogonalRoute(rA.point, rB.point, rA.direction, rB.direction);
  const wireEnt: PolylineEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'polyline',
    closed: false,
    vertices: route.map((p) => ({ x: p.x, y: p.y })),
  };
  const nextNum = options?.wireNumber ?? nextFreeWireNumber(doc);
  const h = wireLabelHeight(doc, from);
  const place = wireLabelPlacement(route, h);
  const labelEnt: TextEntity = {
    ...makeBaseProps(doc),
    layer,
    type: 'text',
    position: place.position,
    text: nextNum,
    height: h,
    rotation: 0,
    align: place.align,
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
  };

  return {
    doc: {
      ...doc,
      layers,
      entities: [...doc.entities, wireEnt, labelEnt],
      wireNets: [...(doc.wireNets ?? []), net],
    },
    wireNet: net,
  };
}

/**
 * FR-044: Automatically re-route connected smart wires and prune orphaned nets when endpoints are deleted.
 * Wire-number labels follow their wire; labels of pruned nets are removed.
 */
export function rerouteConnectedWires(
  doc: CadDocument,
  movedInsertIds?: ReadonlySet<string>,
): { doc: CadDocument; reroutedCount: number; prunedCount: number } {
  const nets = doc.wireNets ?? [];
  if (nets.length === 0) return { doc, reroutedCount: 0, prunedCount: 0 };

  const entityIds = new Set<string>();
  for (const e of doc.entities) entityIds.add(e.id);
  const routeMap = new Map<string, Point2D[]>();
  const labelMap = new Map<string, { position: Point2D; align: 'center' | 'left' }>();
  const removeLabels = new Set<string>();
  const keptNets: WireNet[] = [];
  let reroutedCount = 0;
  let prunedCount = 0;

  for (const net of nets) {
    const wireExists = entityIds.has(net.entityId);
    const rA = wireExists ? resolveBlockPinWorldPosition(doc, net.from, true) : null;
    const rB = wireExists && rA ? resolveBlockPinWorldPosition(doc, net.to, true) : null;
    if (!rA || !rB || !wireExists) {
      prunedCount++;
      if (net.labelEntityId) removeLabels.add(net.labelEntityId);
      continue;
    }
    keptNets.push(net);
    if (movedInsertIds && !movedInsertIds.has(net.from.insertId) && !movedInsertIds.has(net.to.insertId)) continue;
    const route = buildOrthogonalRoute(rA.point, rB.point, rA.direction, rB.direction);
    routeMap.set(net.entityId, route);
    if (net.labelEntityId && entityIds.has(net.labelEntityId)) {
      labelMap.set(net.labelEntityId, wireLabelPlacement(route, wireLabelHeight(doc, net.from)));
    }
    reroutedCount++;
  }

  if (reroutedCount === 0 && prunedCount === 0) return { doc, reroutedCount: 0, prunedCount: 0 };
  const entities: CadEntity[] = [];
  let changed = prunedCount > 0;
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
      if (!same) changed = true;
      entities.push(same ? e : { ...e, vertices: route.map((p) => ({ x: p.x, y: p.y })) });
      continue;
    }
    const lbl = labelMap.get(e.id);
    if (lbl && e.type === 'text') {
      const same = Math.abs(lbl.position.x - e.position.x) < 1e-9 && Math.abs(lbl.position.y - e.position.y) < 1e-9 && lbl.align === e.align;
      if (!same) changed = true;
      entities.push(same ? e : { ...e, position: lbl.position, align: lbl.align });
      continue;
    }
    entities.push(e);
  }
  if (!changed) return { doc, reroutedCount, prunedCount };
  return { doc: { ...doc, entities, wireNets: prunedCount > 0 ? keptNets : nets }, reroutedCount, prunedCount };
}

/** Renumber all wire nets W001, W002 … in drawing order and update the wire-number labels on the drawing. */
export function autoNumberWireNets(
  doc: CadDocument,
  prefix = 'W',
  start = 1,
  pad = 3,
): { doc: CadDocument; count: number } {
  const nets = doc.wireNets ?? [];
  const labelText = new Map<string, string>();
  const textIds = new Set<string>();
  for (const e of doc.entities) if (e.type === 'text') textIds.add(e.id);
  const newLabels: TextEntity[] = [];
  let layers = doc.layers;
  const updated = nets.map((n, i) => {
    const wireNumber = `${prefix}${String(start + i).padStart(pad, '0')}`;
    if (n.labelEntityId && textIds.has(n.labelEntityId)) {
      labelText.set(n.labelEntityId, wireNumber);
      return { ...n, wireNumber };
    }
    // Wire from an older drawing without a visible number: add the label now
    const wire = doc.entities.find((e) => e.id === n.entityId);
    if (!wire || wire.type !== 'polyline' || wire.vertices.length < 2) return { ...n, wireNumber };
    layers = ensureNamedLayer(layers, WIRE_LAYER, '#38bdf8');
    const h = wireLabelHeight(doc, n.from);
    const place = wireLabelPlacement(wire.vertices, h);
    const label: TextEntity = {
      ...makeBaseProps(doc),
      layer: wire.layer,
      type: 'text',
      position: place.position,
      text: wireNumber,
      height: h,
      rotation: 0,
      align: place.align,
    };
    newLabels.push(label);
    return { ...n, wireNumber, labelEntityId: label.id };
  });
  const relabeled =
    labelText.size > 0
      ? doc.entities.map((e) => (e.type === 'text' && labelText.has(e.id) ? { ...e, text: labelText.get(e.id)! } : e))
      : doc.entities;
  const entities = newLabels.length > 0 ? [...relabeled, ...newLabels] : relabeled;
  return { doc: { ...doc, layers, entities, wireNets: updated }, count: updated.length };
}

/** Designators used by more than one component (e.g. after COPY/ARRAY/MIRROR of a tagged symbol). */
export function findDuplicateDesignators(doc: CadDocument): string[] {
  const seen = new Map<string, number>();
  for (const e of doc.entities) {
    if (e.type !== 'insert') continue;
    const tag = e.attributes?.TAG?.trim().toUpperCase();
    if (!tag || tag.endsWith('?') || !getDesignatorPrefix(doc.blocks[e.blockName])) continue;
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
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !getDesignatorPrefix(doc.blocks[e.blockName])) continue;
    const tag = e.attributes?.TAG?.trim().toUpperCase();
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

function symbolLabel(doc: CadDocument, ins: InsertEntity | undefined): string {
  if (!ins) return '';
  const blk = doc.blocks[ins.blockName];
  return blk?.description || ins.blockName;
}

function naturalWireCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function generateElectricalCrossRefReport(doc: CadDocument): {
  wires: ElectricalWireRow[];
  csv: string;
} {
  const inserts = new Map<string, InsertEntity>();
  for (const e of doc.entities) if (e.type === 'insert') inserts.set(e.id, e);
  const designators = resolveComponentDesignators(doc);
  const wires: ElectricalWireRow[] = (doc.wireNets ?? [])
    .map((n) => {
      const fromIns = inserts.get(n.from.insertId);
      const toIns = inserts.get(n.to.insertId);
      const fromComponent = designators.get(n.from.insertId) ?? fromIns?.blockName ?? n.from.insertId;
      const toComponent = designators.get(n.to.insertId) ?? toIns?.blockName ?? n.to.insertId;
      return {
        wireNumber: n.wireNumber,
        fromComponent,
        fromPin: n.from.pinId,
        toComponent,
        toPin: n.to.pinId,
        fromSymbol: symbolLabel(doc, fromIns),
        toSymbol: symbolLabel(doc, toIns),
        signal: n.signalName ?? '',
        fromBlock: fromComponent,
        toBlock: toComponent,
      };
    })
    .sort((a, b) => naturalWireCompare(a.wireNumber, b.wireNumber));
  const csv = [
    'Wire,From,FromPin,To,ToPin,FromSymbol,ToSymbol,Signal',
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
): TableEntity {
  const firstIns = (doc.wireNets ?? [])[0]?.from;
  const h = firstIns ? wireLabelHeight(doc, firstIns) : doc.settings.textHeight || 3.5;
  const cells: string[][] = [
    ['Wire', 'From', 'Pin', 'To', 'Pin', 'Signal'],
    ...report.wires.map((w) => [w.wireNumber, w.fromComponent, w.fromPin, w.toComponent, w.toPin, w.signal]),
  ];
  const layers = doc.layers;
  return {
    ...makeBaseProps(doc),
    layer: layers.some((l) => l.name === WIRE_LAYER) ? WIRE_LAYER : doc.currentLayer || '0',
    type: 'table',
    title: `WIRE LIST (${report.wires.length})`,
    position: { ...position },
    rows: cells.length,
    cols: 6,
    colWidths: [h * 5, h * 5, h * 4, h * 5, h * 4, h * 7],
    rowHeights: cells.map(() => h * 2),
    cells,
    textHeight: h,
  };
}

export { samplePolyline };
