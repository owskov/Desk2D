import {
  angleBetweenPoints,
  BBox,
  bboxIntersects,
  bboxSize,
  dist,
  intersectPrimitives,
  isBBoxValid,
  Point2D,
  polygonArea,
  RAD2DEG,
} from '@geom/index';
import {
  auditAndRecoverDocument,
  CadDocument,
  CadEntity,
  compareDrawings,
  countDrawingObjects,
  documentBBox,
  entityBBox,
  entityToPrimitives,
  getEntityMetrics,
  insertAttributeSlots,
  isEntityVisible,
  overkillDocument,
  type InsertEntity,
} from '@core/index';

function round4(n: number): number {
  return Number.isFinite(n) ? Number(n.toFixed(4)) : 0;
}

function compactPoint(p: Point2D): Point2D {
  return { x: round4(p.x), y: round4(p.y) };
}

/**
 * A copy's fields in drawing order, by field name (never the internal key). `n` numbers the 2nd, 3rd … field with the
 * same name, and `drawn: false` marks a value the copy keeps but the drawing does not show.
 */
function compactAttributes(insert: InsertEntity, doc: CadDocument) {
  const blk = Object.prototype.hasOwnProperty.call(doc.blocks, insert.blockName) ? doc.blocks[insert.blockName] : undefined;
  const seen = new Map<string, number>();
  return insertAttributeSlots(insert, blk).map((s) => {
    const n = (seen.get(s.tag) ?? 0) + 1;
    seen.set(s.tag, n);
    return { name: s.tag, ...(n > 1 ? { n } : {}), value: s.value, ...(s.shown ? {} : { drawn: false }) };
  });
}

function compactBBox(bb: BBox): BBox | null {
  if (!isBBoxValid(bb)) return null;
  return {
    minX: round4(bb.minX),
    minY: round4(bb.minY),
    maxX: round4(bb.maxX),
    maxY: round4(bb.maxY),
  };
}

export interface CompactEntitySummary {
  id: string;
  type: CadEntity['type'];
  layer: string;
  color: string;
  linetype: string;
  visible: boolean;
  bbox: BBox | null;
  geometry: Record<string, unknown>;
  metrics: {
    length?: number;
    perimeter?: number;
    area?: number;
  };
}

export function summarizeEntityCompact(entity: CadEntity, doc: CadDocument): CompactEntitySummary {
  const bb = compactBBox(entityBBox(entity, doc));
  const rawMetrics = getEntityMetrics(entity, doc);
  const metrics: CompactEntitySummary['metrics'] = {};
  if (rawMetrics.length !== undefined && Number.isFinite(rawMetrics.length)) metrics.length = round4(rawMetrics.length);
  if (rawMetrics.perimeter !== undefined && Number.isFinite(rawMetrics.perimeter)) metrics.perimeter = round4(rawMetrics.perimeter);
  if (rawMetrics.area !== undefined && Number.isFinite(rawMetrics.area)) metrics.area = round4(rawMetrics.area);

  let geometry: Record<string, unknown> = {};
  switch (entity.type) {
    case 'line':
      geometry = { p1: compactPoint(entity.p1), p2: compactPoint(entity.p2) };
      break;
    case 'polyline':
      geometry = {
        vertexCount: entity.vertices.length,
        closed: entity.closed,
        ...(entity.width ? { width: round4(entity.width) } : {}),
        vertices:
          entity.vertices.length <= 24
            ? entity.vertices.map((v) => ({
                x: round4(v.x),
                y: round4(v.y),
                ...(v.bulge ? { bulge: round4(v.bulge) } : {}),
              }))
            : [
                ...entity.vertices.slice(0, 8).map((v) => ({ x: round4(v.x), y: round4(v.y) })),
                { truncated: entity.vertices.length - 12 },
                ...entity.vertices.slice(-4).map((v) => ({ x: round4(v.x), y: round4(v.y) })),
              ],
      };
      break;
    case 'circle':
      geometry = { center: compactPoint(entity.center), radius: round4(entity.radius) };
      break;
    case 'arc':
      geometry = {
        center: compactPoint(entity.center),
        radius: round4(entity.radius),
        startAngleDeg: round4(entity.startAngle * RAD2DEG),
        endAngleDeg: round4(entity.endAngle * RAD2DEG),
        ...(entity.clockwise ? { clockwise: true } : {}),
      };
      break;
    case 'ellipse':
      geometry = {
        center: compactPoint(entity.center),
        rx: round4(entity.rx),
        ry: round4(entity.ry),
        rotationDeg: round4(entity.rotation * RAD2DEG),
        ...(entity.startAngle !== undefined ? { startAngleDeg: round4(entity.startAngle * RAD2DEG) } : {}),
        ...(entity.endAngle !== undefined ? { endAngleDeg: round4(entity.endAngle * RAD2DEG) } : {}),
      };
      break;
    case 'spline':
      geometry = {
        pointCount: entity.points.length,
        closed: entity.closed,
        mode: entity.mode ?? 'fit',
        degree: entity.degree ?? 3,
        samplePoints: entity.points.slice(0, 12).map(compactPoint),
      };
      break;
    case 'xline':
    case 'ray':
      geometry = { origin: compactPoint(entity.origin), dir: compactPoint(entity.dir) };
      break;
    case 'point':
      geometry = { position: compactPoint(entity.position) };
      break;
    case 'text':
      geometry = {
        position: compactPoint(entity.position),
        text: entity.text.slice(0, 200),
        height: round4(entity.height),
        rotationDeg: round4(entity.rotation * RAD2DEG),
        align: entity.align,
      };
      break;
    case 'mtext':
      geometry = {
        position: compactPoint(entity.position),
        text: entity.text.slice(0, 240),
        height: round4(entity.height),
        width: round4(entity.width),
        rotationDeg: round4(entity.rotation * RAD2DEG),
      };
      break;
    case 'hatch':
      geometry = {
        pattern: entity.pattern,
        scale: round4(entity.scale),
        angleDeg: round4(entity.angle),
        loopCount: entity.loops.length,
      };
      break;
    case 'gradient':
      geometry = {
        gradientStyle: entity.gradientStyle,
        color1: entity.color1,
        color2: entity.color2,
        loopCount: entity.loops.length,
      };
      break;
    case 'region':
      geometry = { loopCount: entity.loops.length };
      break;
    case 'dimension':
      geometry = {
        dimType: entity.dimType,
        p1: compactPoint(entity.p1),
        p2: compactPoint(entity.p2),
        ...(entity.p3 ? { p3: compactPoint(entity.p3) } : {}),
        textPos: compactPoint(entity.textPos),
        ...(entity.textOverride ? { textOverride: entity.textOverride } : {}),
      };
      break;
    case 'tolerance':
      geometry = {
        position: compactPoint(entity.position),
        symbol: entity.symbol,
        toleranceValue: entity.toleranceValue,
      };
      break;
    case 'arctext':
      geometry = {
        center: compactPoint(entity.center),
        radius: round4(entity.radius),
        text: entity.text.slice(0, 160),
      };
      break;
    case 'leader':
      geometry = {
        points: entity.points.slice(0, 12).map(compactPoint),
        text: entity.text.slice(0, 200),
        textHeight: round4(entity.textHeight),
      };
      break;
    case 'insert': {
      const attributes = compactAttributes(entity, doc);
      geometry = {
        blockName: entity.blockName,
        position: compactPoint(entity.position),
        scaleX: round4(entity.scaleX),
        scaleY: round4(entity.scaleY),
        rotationDeg: round4(entity.rotation * RAD2DEG),
        ...(attributes.length > 0 ? { attributes } : {}),
      };
      break;
    }
    case 'donut':
      geometry = {
        center: compactPoint(entity.center),
        innerRadius: round4(entity.innerRadius),
        outerRadius: round4(entity.outerRadius),
      };
      break;
    case 'wipeout':
      geometry = { pointCount: entity.points.length, showFrame: entity.showFrame };
      break;
    case 'table':
      geometry = {
        position: compactPoint(entity.position),
        rows: entity.rows,
        cols: entity.cols,
        ...(entity.title ? { title: entity.title } : {}),
      };
      break;
    case 'mline':
      geometry = {
        pointCount: entity.points.length,
        width: round4(entity.width),
        closed: entity.closed,
      };
      break;
    case 'image':
      geometry = {
        name: entity.name,
        position: compactPoint(entity.position),
        width: round4(entity.width),
        height: round4(entity.height),
        rotationDeg: round4(entity.rotation * RAD2DEG),
      };
      break;
    case 'xref':
      geometry = {
        name: entity.name,
        fileName: entity.fileName,
        position: compactPoint(entity.position),
        loaded: entity.loaded,
        childCount: entity.entities.length,
      };
      break;
    case 'pdfunderlay':
      geometry = {
        name: entity.name,
        fileName: entity.fileName,
        position: compactPoint(entity.position),
        pageNumber: entity.pageNumber,
        pageCount: entity.pageCount,
        scale: round4(entity.scale),
        width: round4(entity.width),
        height: round4(entity.height),
        snapEnabled: entity.snapEnabled,
      };
      break;
  }

  return {
    id: entity.id,
    type: entity.type,
    layer: entity.layer,
    color: entity.color,
    linetype: entity.linetype,
    visible: isEntityVisible(entity, doc),
    bbox: bb,
    geometry,
    metrics,
  };
}

export function buildDocumentSummary(doc: CadDocument, meta?: { sessionId?: string; undoCount?: number; redoCount?: number; lastSavedPath?: string }) {
  const byType: Record<string, number> = {};
  const byLayer: Record<string, number> = {};
  for (const e of doc.entities) {
    byType[e.type] = (byType[e.type] ?? 0) + 1;
    byLayer[e.layer] = (byLayer[e.layer] ?? 0) + 1;
  }

  const rawBb = documentBBox(doc);
  const bb = compactBBox(rawBb);
  const size = bb ? bboxSize(rawBb) : null;
  const audit = auditAndRecoverDocument(doc, false);

  return {
    ...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
    name: doc.name,
    units: doc.settings.units,
    precision: doc.settings.precision,
    currentLayer: doc.currentLayer,
    activeSpace: doc.activeSpace,
    entityCount: doc.entities.length,
    entitiesByType: byType,
    layers: doc.layers.map((l) => ({
      name: l.name,
      color: l.color,
      linetype: l.linetype,
      lineweight: l.lineweight,
      visible: l.visible,
      frozen: l.frozen,
      locked: l.locked,
      printable: l.printable,
      entityCount: byLayer[l.name] ?? 0,
    })),
    blocks: Object.entries(doc.blocks).map(([name, blk]) => ({
      name,
      entityCount: blk.entities.length,
      basePoint: compactPoint(blk.basePoint),
      ...(blk.description ? { description: blk.description } : {}),
    })),
    bbox: bb,
    extents: size ? { width: round4(size.width), height: round4(size.height) } : null,
    dimStyle: {
      name: doc.dimStyle.name,
      textHeight: doc.dimStyle.textHeight,
      arrowSize: doc.dimStyle.arrowSize,
      precision: doc.dimStyle.precision,
      unitSuffix: doc.dimStyle.unitSuffix,
      tickStyle: doc.dimStyle.tickStyle,
    },
    layouts: doc.layouts.map((l) => ({
      id: l.id,
      name: l.name,
      paperSize: l.paperSize,
      orientation: l.orientation,
      paperEntityCount: l.paperEntities?.length ?? 0,
    })),
    namedViews: doc.namedViews.map((v) => v.name),
    auditIssuesCount: audit.errorsFound,
    ...(audit.errorsFound > 0 ? { auditIssuesSample: audit.issues.slice(0, 10) } : {}),
    ...(meta?.undoCount !== undefined ? { undoAvailable: meta.undoCount } : {}),
    ...(meta?.redoCount !== undefined ? { redoAvailable: meta.redoCount } : {}),
    ...(meta?.lastSavedPath ? { lastSavedPath: meta.lastSavedPath } : {}),
  };
}

export interface QueryEntitiesParams {
  layer?: string;
  type?: string;
  ids?: string[];
  bbox?: BBox;
  textContains?: string;
  blockName?: string;
  includeHidden?: boolean;
  limit?: number;
  offset?: number;
}

export function queryDocumentEntities(doc: CadDocument, params: QueryEntitiesParams) {
  const idSet = params.ids && params.ids.length > 0 ? new Set(params.ids) : null;
  const layerLower = params.layer ? params.layer.toLowerCase() : null;
  const typeLower = params.type ? params.type.toLowerCase() : null;
  const textNeedle = params.textContains ? params.textContains.toLowerCase() : null;
  const blockLower = params.blockName ? params.blockName.toLowerCase() : null;
  const includeHidden = params.includeHidden !== false;

  const matched: CadEntity[] = [];
  for (const e of doc.entities) {
    if (!includeHidden && !isEntityVisible(e, doc)) continue;
    if (idSet && !idSet.has(e.id)) continue;
    if (layerLower !== null && e.layer.toLowerCase() !== layerLower) continue;
    if (typeLower !== null && e.type.toLowerCase() !== typeLower) continue;
    if (blockLower !== null && (e.type !== 'insert' || e.blockName.toLowerCase() !== blockLower)) continue;
    if (textNeedle !== null) {
      const hay =
        'text' in e && typeof e.text === 'string'
          ? e.text
          : e.type === 'dimension' && e.textOverride
            ? e.textOverride
            : e.type === 'table'
              ? [e.title ?? '', ...e.cells.flat()].join(' ')
              : '';
      if (!hay.toLowerCase().includes(textNeedle)) continue;
    }
    if (params.bbox) {
      const ebb = entityBBox(e, doc);
      if (!isBBoxValid(ebb) || !bboxIntersects(ebb, params.bbox)) continue;
    }
    matched.push(e);
  }

  const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const slice = matched.slice(offset, offset + limit);

  return {
    totalMatched: matched.length,
    offset,
    limit,
    hasMore: offset + slice.length < matched.length,
    entities: slice.map((e) => summarizeEntityCompact(e, doc)),
  };
}

function entityAnchorPoint(e: CadEntity, doc: CadDocument): Point2D {
  if ('center' in e) return e.center;
  if ('position' in e) return e.position;
  if ('p1' in e && 'p2' in e) return { x: (e.p1.x + e.p2.x) * 0.5, y: (e.p1.y + e.p2.y) * 0.5 };
  const bb = entityBBox(e, doc);
  if (isBBoxValid(bb)) return { x: (bb.minX + bb.maxX) * 0.5, y: (bb.minY + bb.maxY) * 0.5 };
  return { x: 0, y: 0 };
}

export function measureDistance(
  doc: CadDocument,
  args: { p1?: Point2D; p2?: Point2D; entityId1?: string; entityId2?: string },
): { ok: true; data: Record<string, unknown>; summary: string } | { ok: false; error: string } {
  let a = args.p1;
  let b = args.p2;
  if ((!a || !b) && args.entityId1 && args.entityId2) {
    const e1 = doc.entities.find((e) => e.id === args.entityId1);
    const e2 = doc.entities.find((e) => e.id === args.entityId2);
    if (!e1) return { ok: false, error: `Entity "${args.entityId1}" not found.` };
    if (!e2) return { ok: false, error: `Entity "${args.entityId2}" not found.` };
    a = entityAnchorPoint(e1, doc);
    b = entityAnchorPoint(e2, doc);
  }
  if (!a || !b) {
    return { ok: false, error: 'Provide either p1 & p2 points or entityId1 & entityId2.' };
  }
  const d = dist(a, b);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const angleDeg = angleBetweenPoints(a, b) * RAD2DEG;
  return {
    ok: true,
    summary: `Distance = ${round4(d)} ${doc.settings.units} (dx=${round4(dx)}, dy=${round4(dy)}, angle=${round4(angleDeg)}°)`,
    data: {
      units: doc.settings.units,
      p1: compactPoint(a),
      p2: compactPoint(b),
      distance: round4(d),
      dx: round4(dx),
      dy: round4(dy),
      angleDeg: round4(angleDeg),
    },
  };
}

export function measureArea(
  doc: CadDocument,
  args: { entityId?: string; points?: Point2D[] },
): { ok: true; data: Record<string, unknown>; summary: string } | { ok: false; error: string } {
  if (args.entityId) {
    const ent = doc.entities.find((e) => e.id === args.entityId);
    if (!ent) return { ok: false, error: `Entity "${args.entityId}" not found.` };
    const m = getEntityMetrics(ent, doc);
    const area = m.area ?? 0;
    const perimeter = m.perimeter ?? m.length ?? 0;
    return {
      ok: true,
      summary: `Entity ${ent.id} (${ent.type}): area=${round4(area)} ${doc.settings.units}², length/perimeter=${round4(perimeter)} ${doc.settings.units}`,
      data: {
        entityId: ent.id,
        type: ent.type,
        units: doc.settings.units,
        area: round4(area),
        perimeter: round4(perimeter),
      },
    };
  }
  if (args.points && args.points.length >= 3) {
    const area = polygonArea(args.points);
    let perimeter = 0;
    for (let i = 0; i < args.points.length; i++) {
      perimeter += dist(args.points[i], args.points[(i + 1) % args.points.length]);
    }
    return {
      ok: true,
      summary: `Polygon (${args.points.length} pts): area=${round4(area)} ${doc.settings.units}², perimeter=${round4(perimeter)} ${doc.settings.units}`,
      data: {
        units: doc.settings.units,
        pointCount: args.points.length,
        area: round4(area),
        perimeter: round4(perimeter),
      },
    };
  }
  return { ok: false, error: 'Provide either entityId or points (at least 3 vertices).' };
}

export function measureIntersections(
  doc: CadDocument,
  entityId1: string,
  entityId2: string,
): { ok: true; data: Record<string, unknown>; summary: string } | { ok: false; error: string } {
  const e1 = doc.entities.find((e) => e.id === entityId1);
  const e2 = doc.entities.find((e) => e.id === entityId2);
  if (!e1) return { ok: false, error: `Entity "${entityId1}" not found.` };
  if (!e2) return { ok: false, error: `Entity "${entityId2}" not found.` };

  const p1s = entityToPrimitives(e1, doc);
  const p2s = entityToPrimitives(e2, doc);
  const hits: Point2D[] = [];
  for (const a of p1s) {
    for (const b of p2s) {
      for (const h of intersectPrimitives(a, b, false)) {
        if (!hits.some((prev) => dist(prev, h) < 1e-6)) {
          hits.push(compactPoint(h));
        }
      }
    }
  }
  return {
    ok: true,
    summary: `Found ${hits.length} intersection(s) between ${entityId1} and ${entityId2}.`,
    data: {
      entityId1,
      entityId2,
      count: hits.length,
      intersections: hits,
    },
  };
}

export function runAuditCheck(doc: CadDocument, fix: boolean) {
  const res = auditAndRecoverDocument(doc, fix);
  return {
    doc: res.doc,
    mutated: fix && res.errorsFixed > 0,
    summary:
      res.errorsFound === 0
        ? 'Audit clean: 0 issues found.'
        : fix
          ? `Audit found ${res.errorsFound} issue(s) and repaired ${res.errorsFixed}.`
          : `Audit found ${res.errorsFound} issue(s) (pass fix=true to repair).`,
    data: {
      errorsFound: res.errorsFound,
      errorsFixed: res.errorsFixed,
      issues: res.issues.slice(0, 50),
    },
  };
}

export function runOverkillCheck(doc: CadDocument, tol: number, apply: boolean) {
  const safeTol = Number.isFinite(tol) && tol > 0 ? Math.min(tol, 1e6) : 1e-3;
  const res = overkillDocument(doc, safeTol);
  const changed = res.removedCount > 0 || res.mergedCount > 0;
  // Hidden objects (HIDEOBJECTS, layer off or frozen) are never deleted or merged; say how many were left out.
  const skipped = res.hiddenSkipped > 0 ? ` Skipped ${res.hiddenSkipped} hidden object(s).` : '';
  return {
    doc: apply && changed ? res.doc : doc,
    mutated: apply && changed,
    summary:
      (!changed
        ? 'Overkill clean: no duplicate or collinear overlapping entities found.'
        : apply
          ? `Overkill removed ${res.removedCount} duplicate(s) and merged ${res.mergedCount} collinear segment(s).`
          : `Overkill preview: would remove ${res.removedCount} duplicate(s) and merge ${res.mergedCount} collinear segment(s) (pass apply=true to modify).`) + skipped,
    data: {
      tolerance: safeTol,
      applied: apply && changed,
      removedCount: res.removedCount,
      mergedCount: res.mergedCount,
      hiddenSkipped: res.hiddenSkipped,
    },
  };
}

export function runCountCheck(doc: CadDocument) {
  const res = countDrawingObjects(doc);
  return {
    summary: `Counted ${res.totalObjects} visible object(s) across ${res.items.length} group(s).`,
    data: {
      totalObjects: res.totalObjects,
      items: res.items.map((i) => ({
        kind: i.kind,
        key: i.key,
        count: i.count,
        // Blocks inside other blocks are part of count; these say where the copies are.
        ...(i.nestedCount ? { inDrawing: i.looseCount ?? 0, insideOtherBlocks: i.nestedCount } : {}),
        ...(i.warning ? { warning: i.warning } : {}),
      })),
      warnings: res.warnings.slice(0, 30),
    },
  };
}

export function runCompareCheck(docA: CadDocument, docB: CadDocument, tol: number) {
  const safeTol = Number.isFinite(tol) && tol >= 0 ? Math.min(tol, 1e6) : 1e-6;
  const res = compareDrawings(docA, docB, safeTol);
  return {
    summary: `Compare "${docA.name}" vs "${docB.name}": ${res.summary}`,
    data: {
      docA: docA.name,
      docB: docB.name,
      tolerance: safeTol,
      removedCount: res.onlyInA.length,
      addedCount: res.onlyInB.length,
      unchangedCount: res.unchanged.length,
      removedIds: res.onlyInA.slice(0, 50).map((e) => e.id),
      addedIds: res.onlyInB.slice(0, 50).map((e) => e.id),
      changeRegionCount: res.revClouds.length,
    },
  };
}
