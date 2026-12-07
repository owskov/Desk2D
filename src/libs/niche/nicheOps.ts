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
  CadDocument,
  CadEntity,
  createId,
  detectEnclosedLoops,
  entityBBox,
  InsertEntity,
  makeBaseProps,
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

function computeUnrotatedBlockWidth(ins: InsertEntity, doc: CadDocument): number {
  const blk = doc.blocks[ins.blockName];
  if (blk && blk.entities.length > 0) {
    let minX = Infinity, maxX = -Infinity;
    for (const e of blk.entities) {
      const b = entityBBox(e, doc);
      if (Number.isFinite(b.minX)) minX = Math.min(minX, b.minX);
      if (Number.isFinite(b.maxX)) maxX = Math.max(maxX, b.maxX);
    }
    if (Number.isFinite(minX) && maxX > minX) {
      return (maxX - minX) * Math.abs(ins.scaleX || 1);
    }
  }
  return Math.max(10, bboxSize(entityBBox(ins, doc)).width);
}

/**
 * FR-042: Align a door/window INSERT to the nearest segment of an MLINE wall and cut an automatic opening.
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

  let bestSeg = 0, bestT = 0.5, bestDist = Infinity, bestProj = wall.points[0], bestAngle = 0, bestSegLen = 1;
  const segCount = wall.closed ? wall.points.length : wall.points.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = wall.points[i], b = wall.points[(i + 1) % wall.points.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((ins.position.x - a.x) * dx + (ins.position.y - a.y) * dy) / l2));
    const proj = pt(a.x + t * dx, a.y + t * dy);
    const d = dist(ins.position, proj);
    if (d < bestDist) {
      bestDist = d; bestSeg = i; bestT = t; bestProj = proj; bestAngle = angleBetweenPoints(a, b); bestSegLen = Math.sqrt(l2);
    }
  }

  // Use unrotated block extent so vertically oriented doors never get their thickness as width!
  const width = openingWidth ?? computeUnrotatedBlockWidth(ins, doc);
  const opening = {
    id: createId(),
    insertId: ins.id,
    segmentIndex: bestSeg,
    offsetAlong: bestT * bestSegLen,
    width,
  };

  const entities = doc.entities.map((e) => {
    if (e.id === ins.id && e.type === 'insert') {
      return { ...e, position: bestProj, rotation: bestAngle };
    }
    if (e.id === wall.id && e.type === 'mline') {
      const filtered = (e.openings ?? []).filter((o) => o.insertId !== ins.id);
      return { ...e, openings: [...filtered, opening] };
    }
    return e;
  });

  return { doc: { ...doc, entities }, aligned: true };
}

/**
 * FR-042: Re-project openings when doors slide along a wall, and heal openings when doors are deleted or detached!
 * Uses wall-width-relative tolerance so mm, cm, m, in, ft drawings all work identically.
 */
export function healSmartWallOpenings(doc: CadDocument, maxDetachmentMultiplier = 1.5): { doc: CadDocument; healedCount: number; reprojectedCount: number } {
  const insertMap = new Map(
    doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => [e.id, e]),
  );
  let healedCount = 0;
  let reprojectedCount = 0;

  const entities = doc.entities.map((e) => {
    if (e.type !== 'mline' || !e.openings || e.openings.length === 0) return e;
    const detachTol = Math.max(1e-3, e.width * maxDetachmentMultiplier);
    const nextOpenings: NonNullable<MLineEntity['openings']> = [];
    for (const op of e.openings) {
      const ins = insertMap.get(op.insertId);
      if (!ins) {
        healedCount++;
        continue;
      }
      const a = e.points[op.segmentIndex];
      const b = e.points[(op.segmentIndex + 1) % e.points.length];
      if (!a || !b) {
        healedCount++;
        continue;
      }
      const dx = b.x - a.x, dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      if (l2 < 1e-9) {
        healedCount++;
        continue;
      }
      const segLen = Math.sqrt(l2);
      const t = Math.max(0, Math.min(1, ((ins.position.x - a.x) * dx + (ins.position.y - a.y) * dy) / l2));
      const proj = pt(a.x + t * dx, a.y + t * dy);
      if (dist(ins.position, proj) > detachTol) {
        healedCount++;
        continue;
      }
      const nextOffset = t * segLen;
      if (Math.abs(nextOffset - op.offsetAlong) > 1e-4) reprojectedCount++;
      nextOpenings.push({ ...op, offsetAlong: nextOffset });
    }
    return { ...e, openings: nextOpenings };
  });
  return { doc: { ...doc, entities }, healedCount, reprojectedCount };
}

/**
 * FR-042: Detect an enclosed room around `seedPt` and stamp a Room Name + Area tag guaranteed INSIDE the room.
 */
export function createRoomAreaTag(
  doc: CadDocument,
  seedPt: Point2D,
  roomName = 'ROOM',
): { doc: CadDocument; area: number; formattedArea: string; tagEntity: TextEntity | null } {
  const loops = detectEnclosedLoops(doc, seedPt);
  if (!loops || loops.length === 0) {
    return { doc, area: 0, formattedArea: '0', tagEntity: null };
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
  const formattedArea = `${displayVal.toFixed(2)} ${unitLbl}`;

  const bb = bboxFromPoints(loops[0]);
  const aabbCenter = pt((bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2);
  // Guarantee tag lands INSIDE concave / L-shaped rooms by checking pointInPolygon!
  const insideOuter = pointInPolygon(aabbCenter, loops[0]);
  const insideHole = loops.slice(1).some((h) => pointInPolygon(aabbCenter, h));
  const tagPos = insideOuter && !insideHole ? aabbCenter : { ...seedPt };

  const tagEntity: TextEntity = {
    ...makeBaseProps(doc),
    type: 'text',
    position: tagPos,
    text: `${roomName} (${formattedArea})`,
    height: doc.settings.textHeight || 12,
    rotation: 0,
    align: 'center',
  };
  return {
    doc: { ...doc, entities: [...doc.entities, tagEntity] },
    area: displayVal,
    formattedArea,
    tagEntity,
  };
}

// FR-043 (offline review page + redline import) lives in ./redlineViewer.ts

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
  const blk = doc.blocks[ins.blockName];
  if (!blk) return null;
  const validPins = (blk.connectionPins ?? []).filter(
    (p): p is NonNullable<typeof p> => Boolean(p && typeof p === 'object' && typeof p.id === 'string' && p.position && Number.isFinite(p.position.x) && Number.isFinite(p.position.y)),
  );
  const pin = validPins.find((p) => p.id === ref.pinId || p.name === ref.pinId);
  if (!pin && strictPinLookup && validPins.length > 0) {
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

export function connectBlockPinsWithWire(
  doc: CadDocument,
  from: WirePinRef,
  to: WirePinRef,
  options?: { wireNumber?: string; signalName?: string; gauge?: string },
): { doc: CadDocument; wireNet: WireNet | null } {
  const rA = resolveBlockPinWorldPosition(doc, from, true);
  const rB = resolveBlockPinWorldPosition(doc, to, true);
  if (!rA || !rB) return { doc, wireNet: null };

  const route = buildOrthogonalRoute(rA.point, rB.point, rA.direction, rB.direction);
  const wireEnt: PolylineEntity = {
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: false,
    vertices: route.map((p) => ({ x: p.x, y: p.y })),
  };
  const nextNum = options?.wireNumber ?? `W${String((doc.wireNets?.length ?? 0) + 1).padStart(3, '0')}`;
  const net: WireNet = {
    id: createId(),
    wireNumber: nextNum,
    entityId: wireEnt.id,
    from,
    to,
    signalName: options?.signalName,
    gauge: options?.gauge,
  };

  return {
    doc: {
      ...doc,
      entities: [...doc.entities, wireEnt],
      wireNets: [...(doc.wireNets ?? []), net],
    },
    wireNet: net,
  };
}

/**
 * FR-044: Automatically re-route connected smart wires and prune orphaned nets when endpoints are deleted.
 */
export function rerouteConnectedWires(
  doc: CadDocument,
  movedInsertIds?: ReadonlySet<string>,
): { doc: CadDocument; reroutedCount: number; prunedCount: number } {
  const nets = doc.wireNets ?? [];
  if (nets.length === 0) return { doc, reroutedCount: 0, prunedCount: 0 };

  const routeMap = new Map<string, Point2D[]>();
  const keptNets: WireNet[] = [];
  let reroutedCount = 0;
  let prunedCount = 0;

  for (const net of nets) {
    const rA = resolveBlockPinWorldPosition(doc, net.from, true);
    const rB = resolveBlockPinWorldPosition(doc, net.to, true);
    const wireExists = doc.entities.some((e) => e.id === net.entityId);
    if (!rA || !rB || !wireExists) {
      prunedCount++;
      continue;
    }
    keptNets.push(net);
    if (movedInsertIds && !movedInsertIds.has(net.from.insertId) && !movedInsertIds.has(net.to.insertId)) continue;
    routeMap.set(net.entityId, buildOrthogonalRoute(rA.point, rB.point, rA.direction, rB.direction));
    reroutedCount++;
  }

  if (reroutedCount === 0 && prunedCount === 0) return { doc, reroutedCount: 0, prunedCount: 0 };
  const entities = doc.entities.map((e) => {
    const route = routeMap.get(e.id);
    if (route && e.type === 'polyline') {
      return { ...e, vertices: route.map((p) => ({ x: p.x, y: p.y })) };
    }
    return e;
  });
  return { doc: { ...doc, entities, wireNets: keptNets }, reroutedCount, prunedCount };
}

export function autoNumberWireNets(
  doc: CadDocument,
  prefix = 'W',
  start = 1,
  pad = 3,
): { doc: CadDocument; count: number } {
  const nets = doc.wireNets ?? [];
  const updated = nets.map((n, i) => ({
    ...n,
    wireNumber: `${prefix}${String(start + i).padStart(pad, '0')}`,
  }));
  return { doc: { ...doc, wireNets: updated }, count: updated.length };
}

export function generateElectricalCrossRefReport(doc: CadDocument): {
  wires: Array<{ wireNumber: string; fromBlock: string; fromPin: string; toBlock: string; toPin: string; signal: string }>;
  csv: string;
} {
  const inserts = new Map(
    doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => [e.id, e]),
  );
  const wires = (doc.wireNets ?? []).map((n) => ({
    wireNumber: n.wireNumber,
    fromBlock: inserts.get(n.from.insertId)?.blockName ?? n.from.insertId,
    fromPin: n.from.pinId,
    toBlock: inserts.get(n.to.insertId)?.blockName ?? n.to.insertId,
    toPin: n.to.pinId,
    signal: n.signalName ?? '',
  }));
  const csv = [
    'Wire,FromComponent,FromPin,ToComponent,ToPin,Signal',
    ...wires.map((w) => [w.wireNumber, w.fromBlock, w.fromPin, w.toBlock, w.toPin, w.signal].map(csvSafeCell).join(',')),
  ].join('\r\n');
  return { wires, csv };
}

export { samplePolyline };
