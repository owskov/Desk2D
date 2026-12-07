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
  sampleEllipse,
  samplePolyline,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  createId,
  detectEnclosedLoops,
  entityBBox,
  InsertEntity,
  isEntityVisible,
  makeBaseProps,
  MLineEntity,
  PolylineEntity,
  sampleSplineEntity,
  TableEntity,
  TextEntity,
  TraceOverlay,
  transformLocalBlockPoint,
  WireNet,
  WirePinRef,
} from '@core/index';
import { exportDocumentToSvg } from '@export/index';
import { ringStrictlyInside } from '@cam/index';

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
  /** Closed contours (cut-outs) found inside this panel; they are listed here, never as separate panels. */
  holeCount: number;
}

export interface CutListReport {
  rows: CutListRow[];
  totalParts: number;
  totalAreaM2: number;
  csv: string;
  /** Total cut-outs assigned to panels. */
  holeCount: number;
  /** Open outlines (open polylines, lines, arcs, open splines) that could not be measured as panels. */
  skippedOpenIds: string[];
  material: string;
  thicknessMm: number;
}

export interface CutListOptions {
  /** Default material for panels without their own cutListMeta.material. */
  material?: string;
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
  if (e.type === 'polyline' && e.closed && e.vertices.length >= 3) ring = samplePolyline(e.vertices, true);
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
  if (!ring || ring.length < 3) return null;
  const bb = bboxFromPoints(ring);
  return { ent: e, ring, area: Math.abs(polygonArea(ring)), minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
}

function contourInside(inner: CutContour, outer: CutContour): boolean {
  if (inner.area >= outer.area) return false;
  if (inner.minX < outer.minX || inner.maxX > outer.maxX || inner.minY < outer.minY || inner.maxY > outer.maxY) return false;
  // Same strict rule as the CAM contour tree (no edge crossings), so cut list and G-code agree on part vs hole
  return ringStrictlyInside(inner.ring, outer.ring);
}

function isOpenOutline(e: CadEntity): boolean {
  if (e.type === 'line' || e.type === 'arc') return true;
  if (e.type === 'ellipse') return !contourOf(e);
  if (e.type === 'polyline') return !e.closed && e.vertices.length >= 2;
  if (e.type === 'spline') return !e.closed;
  return false;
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
  const idSet = entityIds ? new Set(entityIds) : null;
  const toMm =
    doc.settings.units === 'm' ? 1000 : doc.settings.units === 'cm' ? 10 : doc.settings.units === 'in' ? 25.4 : doc.settings.units === 'ft' ? 304.8 : 1;
  const stock = getDefaultCutListStock(doc.settings.units);
  const defaultMaterial = (opts.material ?? '').trim() || stock.material;
  const defaultThickness = opts.thickness !== undefined && Number.isFinite(opts.thickness) && opts.thickness > 0 ? opts.thickness : stock.thickness;

  // Holes are classified against EVERY visible contour (not only the selection), so selecting just a cut-out
  // never lists it as a panel. Sheet frames (DEFPOINTS), non-printing layers and kerf toolpaths (CAM_KERF) are no parts.
  const noPartLayers = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name.toUpperCase()));
  noPartLayers.add('DEFPOINTS');
  noPartLayers.add('CAM_KERF');
  const contours: CutContour[] = [];
  const metaOnly: CadEntity[] = [];
  const skippedOpenIds: string[] = [];
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc) || noPartLayers.has(e.layer.toUpperCase()) || e.camKerf) continue;
    const c = contourOf(e);
    if (c) contours.push(c);
    else if (idSet && !idSet.has(e.id)) continue;
    else if (e.cutListMeta) metaOnly.push(e);
    else if (isOpenOutline(e)) skippedOpenIds.push(e.id);
  }

  // Even-odd nesting: depth 0 = panel, 1 = hole in that panel, 2 = island panel inside a hole, ...
  const byAreaDesc = [...contours].sort((a, b) => b.area - a.area);
  const depth = new Map<CutContour, number>();
  const parent = new Map<CutContour, CutContour | null>();
  for (let i = 0; i < byAreaDesc.length; i++) {
    const c = byAreaDesc[i];
    let best: CutContour | null = null;
    for (let j = i - 1; j >= 0; j--) {
      const cand = byAreaDesc[j];
      if (contourInside(c, cand) && (!best || cand.area < best.area)) best = cand;
    }
    parent.set(c, best);
    depth.set(c, best ? (depth.get(best) ?? 0) + 1 : 0);
  }
  const holesByPanel = new Map<string, number>();
  let holeCount = 0;
  for (const c of contours) {
    // Holes stay holes even if they carry cut-list fields — naming a cut-out never turns it into a panel
    if ((depth.get(c) ?? 0) % 2 === 1) {
      // A hole counts for its panel when that panel is listed (selected or whole drawing)
      if (idSet && !idSet.has(parent.get(c)?.ent.id ?? '')) continue;
      const p = parent.get(c);
      if (p) {
        holesByPanel.set(p.ent.id, (holesByPanel.get(p.ent.id) ?? 0) + 1);
        holeCount++;
      }
    }
  }
  const panelEntities = new Set<CadEntity>([
    ...contours
      .filter((c) => (!idSet || idSet.has(c.ent.id)) && (depth.get(c) ?? 0) % 2 === 0)
      .map((c) => c.ent),
    ...metaOnly,
  ]);

  // Every closed panel (polyline, circle, ellipse, closed spline) is measured in the grain frame from its outline
  const ringByEnt = new Map(contours.map((c) => [c.ent, c.ring]));
  const rows: CutListRow[] = [];
  let idx = 1;
  for (const e of doc.entities) {
    if (!panelEntities.has(e)) continue;
    const meta = e.cutListMeta ?? {};
    const grainDeg = meta.grainAngleDeg ?? 0;
    const grainRad = (grainDeg * Math.PI) / 180;

    let lengthMm: number;
    let widthMm: number;
    const ring = ringByEnt.get(e) ?? (e.type === 'polyline' && e.vertices.length >= 3 ? samplePolyline(e.vertices, e.closed) : null);
    if (e.type === 'circle') {
      // Exact: a circle is 2r in every direction (a sampled ring would undersize it at some grain angles)
      lengthMm = widthMm = 2 * e.radius * toMm;
    } else if (e.type === 'ellipse' && ringByEnt.has(e)) {
      // Exact extent of a (rotated) ellipse along / across the grain
      const half = (dirRad: number) => {
        const t = dirRad - (e.rotation ?? 0);
        return Math.hypot(e.rx * Math.cos(t), e.ry * Math.sin(t));
      };
      lengthMm = 2 * half(grainRad) * toMm;
      widthMm = 2 * half(grainRad + Math.PI / 2) * toMm;
    } else if (ring) {
      const pts = ring;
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
    const thicknessMm = Number(((meta.thickness ?? defaultThickness) * toMm).toFixed(2));
    const length = Number(lengthMm.toFixed(2));
    const width = Number(widthMm.toFixed(2));
    const areaM2 = Number(((length * width * qty) / 1_000_000).toFixed(4));
    rows.push({
      entityId: e.id,
      partName: meta.partName ?? `Panel ${idx++}`,
      material: meta.material ?? defaultMaterial,
      thicknessMm,
      length,
      width,
      grainAngleDeg: grainDeg,
      quantity: qty,
      areaM2,
      holeCount: holesByPanel.get(e.id) ?? 0,
    });
  }

  const header = ['Part', 'Material', 'Thickness (mm)', 'Length Along Grain (mm)', 'Width Across Grain (mm)', 'Grain (deg)', 'Qty', 'Holes', 'Area (m2)'];
  const csvLines = [
    header.join(','),
    ...rows.map((r) =>
      [r.partName, r.material, r.thicknessMm, r.length, r.width, r.grainAngleDeg, r.quantity, r.holeCount, r.areaM2]
        .map(csvSafeCell)
        .join(','),
    ),
  ];

  return {
    rows,
    totalParts: rows.reduce((s, r) => s + r.quantity, 0),
    totalAreaM2: Number(rows.reduce((s, r) => s + r.areaM2, 0).toFixed(4)),
    csv: csvLines.join('\r\n'),
    holeCount,
    skippedOpenIds,
    material: defaultMaterial,
    thicknessMm: Number((defaultThickness * toMm).toFixed(2)),
  };
}

export function cutListToTableEntity(report: CutListReport, doc: CadDocument, position: Point2D): TableEntity {
  const h = doc.settings.textHeight || 10;
  // Inch drawings get inch columns; metric drawings mm. Decimal point as everywhere else in the app.
  const inch = doc.settings.units === 'in' || doc.settings.units === 'ft';
  const lu = inch ? 'in' : 'mm';
  const dec = inch ? 3 : Math.max(0, Math.min(2, doc.settings.precision ?? 1));
  const len = (mm: number) => {
    const v = inch ? mm / 25.4 : mm;
    return Number(v.toFixed(dec)).toString();
  };
  const cells: string[][] = [
    ['Part', 'Material', `Thk (${lu})`, `Length (${lu})`, `Width (${lu})`, 'Grain', 'Qty', 'Holes', inch ? 'ft²' : 'm²'],
    ...report.rows.map((r) => [
      r.partName,
      r.material,
      len(r.thicknessMm),
      len(r.length),
      len(r.width),
      `${r.grainAngleDeg}°`,
      String(r.quantity),
      String(r.holeCount),
      inch ? Number((r.areaM2 * 10.7639).toFixed(2)).toString() : String(r.areaM2),
    ]),
  ];
  const totalArea = inch ? `${Number((report.totalAreaM2 * 10.7639).toFixed(2))} ft²` : `${report.totalAreaM2} m²`;
  return {
    ...makeBaseProps(doc),
    type: 'table',
    title: `Cut list — ${report.material} ${len(report.thicknessMm)} ${lu} · ${report.totalParts} ${report.totalParts === 1 ? 'part' : 'parts'} · ${totalArea}`,
    position: { ...position },
    rows: cells.length,
    cols: 9,
    colWidths: [h * 12, h * 10, h * 6, h * 8, h * 8, h * 6, h * 5, h * 6, h * 7],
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
