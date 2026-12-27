import {
  applyProjectionPoint2D,
  bboxCenter,
  bboxFromPoints,
  bboxUnion,
  decomposePolyline,
  emptyBBox,
  isBBoxValid,
  Point2D,
  projectCircleToEllipse2D,
  projectEllipseToEllipse2D,
  Projection2DMode,
  pt,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  EllipseEntity,
  PdfUnderlayEntity,
  PolylineEntity,
} from './types';
import { isEntityLocked, isEntityVisible } from './colors';
import { clipEntitiesToPolygon, createId, entityBBox, makeBaseProps, resolveInsertEntities, sampleSplineEntity } from './entityOps';

/** Shared context of one projection: origin, mode, cylinder radius, optional target layer and the id generator. */
export interface Projection2DContext {
  origin: Point2D;
  mode: Projection2DMode;
  cylinderRadius: number;
  targetLayer?: string;
  /** New id for each projected piece (random by default; ISOLINK passes deterministic ids). */
  makeId?: () => string;
}

/**
 * Project ONE entity into zero or more 2D pieces (circles/arcs become ellipses, cylinder mode samples).
 * Returns [] for unsupported types. Pure: never reads or changes the document.
 */
export function projectEntityToPieces2D(e: CadEntity, ctx: Projection2DContext): CadEntity[] {
  const { origin, mode } = ctx;
  const cylR = ctx.cylinderRadius;
  const makeId = ctx.makeId ?? (() => createId());
  const projPt = (p: Point2D) => applyProjectionPoint2D(p, origin, mode, cylR);
  const isoTextDeltaRot =
    mode === 'iso-top' || mode === 'iso-right'
      ? Math.PI / 6
      : mode === 'iso-left'
        ? -Math.PI / 6
        : 0;
  const layer = ctx.targetLayer ?? e.layer;
  const baseStyle = {
    layer,
    color: e.color,
    linetype: e.linetype,
    lineweight: e.lineweight,
    ltscale: e.ltscale,
    visible: e.visible,
    ...(e.transparency !== undefined ? { transparency: e.transparency } : {}),
  };

  if (e.type === 'line') {
    if (mode === 'cylinder') {
      const steps = 16;
      const verts = Array.from({ length: steps + 1 }, (_, i) => {
        const t = i / steps;
        return projPt(pt(e.p1.x + (e.p2.x - e.p1.x) * t, e.p1.y + (e.p2.y - e.p1.y) * t));
      });
      return [{ ...baseStyle, id: makeId(), type: 'polyline', vertices: verts, closed: false }];
    }
    return [{ ...baseStyle, id: makeId(), type: 'line', p1: projPt(e.p1), p2: projPt(e.p2) }];
  }

  if (e.type === 'circle') {
    if (mode === 'cylinder') {
      const pts = sampleArc({ center: e.center, radius: e.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false }, 48).slice(0, -1);
      return [{ ...baseStyle, id: makeId(), type: 'polyline', vertices: pts.map(projPt), closed: true }];
    }
    const el = projectCircleToEllipse2D(e.center, e.radius, origin, mode);
    const out: EllipseEntity = {
      ...baseStyle,
      id: makeId(),
      type: 'ellipse',
      center: el.center,
      rx: el.rx,
      ry: el.ry,
      rotation: el.rotation,
    };
    return [out];
  }

  if (e.type === 'arc') {
    if (mode === 'cylinder') {
      const pts = sampleArc(e, 32);
      return [{ ...baseStyle, id: makeId(), type: 'polyline', vertices: pts.map(projPt), closed: false }];
    }
    const el = projectCircleToEllipse2D(e.center, e.radius, origin, mode, {
      startAngle: e.startAngle,
      endAngle: e.endAngle,
      clockwise: e.clockwise,
    });
    const out: EllipseEntity = {
      ...baseStyle,
      id: makeId(),
      type: 'ellipse',
      center: el.center,
      rx: el.rx,
      ry: el.ry,
      rotation: el.rotation,
      startAngle: el.startAngle,
      endAngle: el.endAngle,
    };
    return [out];
  }

  if (e.type === 'polyline') {
    const hasBulge = e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6);
    if (!hasBulge && mode !== 'cylinder') {
      const pl: PolylineEntity = {
        ...baseStyle,
        id: makeId(),
        type: 'polyline',
        closed: e.closed,
        width: e.width,
        vertices: e.vertices.map((v) => projPt(v)),
      };
      return [pl];
    }
    const pieces = decomposePolyline(e.vertices, e.closed);
    const out: CadEntity[] = [];
    let pendingLineVerts: Point2D[] = [];
    const flushLines = () => {
      if (pendingLineVerts.length === 2) {
        out.push({ ...baseStyle, id: makeId(), type: 'line', p1: pendingLineVerts[0], p2: pendingLineVerts[1] });
      } else if (pendingLineVerts.length > 2) {
        out.push({ ...baseStyle, id: makeId(), type: 'polyline', vertices: pendingLineVerts, closed: false, width: e.width });
      }
      pendingLineVerts = [];
    };
    for (const pc of pieces) {
      if (pc.kind === 'line') {
        if (mode === 'cylinder') {
          const steps = 16;
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const p = projPt(pt(pc.p1.x + (pc.p2.x - pc.p1.x) * t, pc.p1.y + (pc.p2.y - pc.p1.y) * t));
            if (pendingLineVerts.length === 0) {
              pendingLineVerts.push(p);
            } else {
              const last = pendingLineVerts[pendingLineVerts.length - 1];
              if (Math.hypot(last.x - p.x, last.y - p.y) >= 1e-6) {
                pendingLineVerts.push(p);
              }
            }
          }
        } else {
          const p1 = projPt(pc.p1);
          const p2 = projPt(pc.p2);
          if (pendingLineVerts.length === 0) {
            pendingLineVerts.push(p1, p2);
          } else {
            const last = pendingLineVerts[pendingLineVerts.length - 1];
            if (Math.hypot(last.x - p1.x, last.y - p1.y) < 1e-6) {
              pendingLineVerts.push(p2);
            } else {
              flushLines();
              pendingLineVerts.push(p1, p2);
            }
          }
        }
      } else if (mode === 'cylinder') {
        flushLines();
        const pts = sampleArc(pc.arc, 24);
        out.push({ ...baseStyle, id: makeId(), type: 'polyline', vertices: pts.map(projPt), closed: false });
      } else {
        flushLines();
        const el = projectCircleToEllipse2D(pc.arc.center, pc.arc.radius, origin, mode, {
          startAngle: pc.arc.startAngle,
          endAngle: pc.arc.endAngle,
          clockwise: pc.arc.clockwise,
        });
        out.push({
          ...baseStyle,
          id: makeId(),
          type: 'ellipse',
          center: el.center,
          rx: el.rx,
          ry: el.ry,
          rotation: el.rotation,
          startAngle: el.startAngle,
          endAngle: el.endAngle,
        });
      }
    }
    flushLines();
    return out;
  }

  if (e.type === 'ellipse') {
    if (mode !== 'cylinder') {
      const isArc = e.startAngle !== undefined && e.endAngle !== undefined;
      const el = projectEllipseToEllipse2D(
        e.center,
        e.rx,
        e.ry,
        e.rotation,
        origin,
        mode,
        isArc ? { startAngle: e.startAngle!, endAngle: e.endAngle! } : undefined,
      );
      return [
        {
          ...baseStyle,
          id: makeId(),
          type: 'ellipse',
          center: el.center,
          rx: el.rx,
          ry: el.ry,
          rotation: el.rotation,
          ...(isArc ? { startAngle: el.startAngle, endAngle: el.endAngle } : {}),
        },
      ];
    }
    const isArc = e.startAngle !== undefined && e.endAngle !== undefined;
    const pts = isArc ? sampleEllipticalArc(e, 48) : sampleEllipse(e, 64).slice(0, -1);
    return [
      {
        ...baseStyle,
        id: makeId(),
        type: 'polyline',
        vertices: pts.map(projPt),
        closed: !isArc,
      },
    ];
  }

  if (e.type === 'spline') {
    if (mode !== 'cylinder' && e.mode === 'cv') {
      // Only NURBS CV-mode splines are strictly affine-invariant; fit-mode centripetal Catmull-Rom depends on Euclidean chord lengths!
      return [
        {
          ...e,
          ...baseStyle,
          id: makeId(),
          points: e.points.map(projPt),
        },
      ];
    }
    const pts = sampleSplineEntity(e, 48);
    return [{ ...baseStyle, id: makeId(), type: 'polyline', vertices: pts.map(projPt), closed: e.closed }];
  }

  if (e.type === 'point') {
    return [{ ...baseStyle, id: makeId(), type: 'point', position: projPt(e.position) }];
  }

  if (e.type === 'text') {
    return [
      {
        ...e,
        ...baseStyle,
        id: makeId(),
        position: projPt(e.position),
        rotation: (e.rotation ?? 0) + isoTextDeltaRot,
      },
    ];
  }

  if (e.type === 'mtext') {
    return [
      {
        ...e,
        ...baseStyle,
        id: makeId(),
        position: projPt(e.position),
        rotation: (e.rotation ?? 0) + isoTextDeltaRot,
      },
    ];
  }

  return [];
}

/**
 * GAP-10: Project selected 2D CAD entities into Isometric (Top/Left/Right), Dimetric,
 * Cabinet, Cavalier, or Cylinder 2D projection — preserving circles, arcs, ellipses, and splines analytically!
 */
export function projectEntities2D(
  doc: CadDocument,
  entityIds: ReadonlySet<string> | readonly string[],
  options: {
    mode: Projection2DMode;
    origin?: Point2D;
    cylinderRadius?: number;
    keepOriginal?: boolean;
    targetLayer?: string;
  },
): {
  doc: CadDocument;
  createdIds: string[];
  projectedCount: number;
  skippedCount: number;
  skippedTypes: string[];
} {
  const keep = options.keepOriginal ?? true;
  const idSet = entityIds instanceof Set ? entityIds : new Set(entityIds);
  const targets = doc.entities.filter(
    (e) => idSet.has(e.id) && isEntityVisible(e, doc) && (keep || !isEntityLocked(e, doc)),
  );
  if (targets.length === 0) {
    return { doc, createdIds: [], projectedCount: 0, skippedCount: 0, skippedTypes: [] };
  }

  let bb = emptyBBox();
  for (const e of targets) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  const origin = options.origin ?? (isBBoxValid(bb) ? bboxCenter(bb) : pt(0, 0));
  const mode = options.mode;
  const cylR = options.cylinderRadius ?? 100;
  const created: CadEntity[] = [];
  const createdIds: string[] = [];
  const replacedIds = new Set<string>();
  const skippedTypesSet = new Set<string>();
  let skippedCount = 0;

  const projectOne = (e: CadEntity): CadEntity[] =>
    projectEntityToPieces2D(e, { origin, mode, cylinderRadius: cylR, targetLayer: options.targetLayer });

  for (const e of targets) {
    // Use the same world-space leaves and clipping as the canvas. A projection only
    // captures visible geometry, so it must never replace a block reference.
    const res: CadEntity[] = [];
    if (e.type === 'insert' && keep) {
      let children = resolveInsertEntities(e, doc);
      if (e.clipPolygon && e.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, e.clipPolygon, doc);
      }
      for (const child of children) {
        if (!isEntityVisible(child, doc)) continue;
        const projected = projectOne(child);
        if (!projected.length) {
          skippedCount++;
          skippedTypesSet.add(child.type);
        }
        res.push(...projected);
      }
    } else {
      res.push(...projectOne(e));
    }
    if (res.length > 0) {
      replacedIds.add(e.id);
      for (const item of res) {
        created.push(item);
        createdIds.push(item.id);
      }
    } else {
      skippedCount++;
      skippedTypesSet.add(e.type);
    }
  }

  if (created.length === 0) {
    return {
      doc,
      createdIds: [],
      projectedCount: 0,
      skippedCount,
      skippedTypes: Array.from(skippedTypesSet),
    };
  }

  const remaining = keep ? doc.entities : doc.entities.filter((e) => !replacedIds.has(e.id));
  return {
    doc: { ...doc, entities: [...remaining, ...created] },
    createdIds,
    projectedCount: replacedIds.size,
    skippedCount,
    skippedTypes: Array.from(skippedTypesSet),
  };
}

/**
 * GAP-07: Construct a live `PdfUnderlayEntity` from per-page imported vector geometry (and optional raster preview).
 */
export function createPdfUnderlayEntity(
  doc: CadDocument,
  params: {
    fileName: string;
    pages: CadEntity[][];
    pageDimensions?: Array<{ width: number; height: number }>;
    position?: Point2D;
    scale?: number;
    rotation?: number;
    opacity?: number;
    pageNumber?: number;
    previewDataUrl?: string;
    width?: number;
    height?: number;
  },
): { doc: CadDocument; entity: PdfUnderlayEntity } {
  const pageCount = Math.max(1, params.pages.length);
  const pageNumber = Math.max(1, Math.min(pageCount, Math.floor(params.pageNumber ?? 1)));
  const activeEnts = params.pages[pageNumber - 1] ?? [];

  // Compute per-page dimensions if not provided
  const pageDimensions: Array<{ width: number; height: number }> = params.pages.map((pg, idx) => {
    const provided = params.pageDimensions?.[idx];
    if (provided && Number.isFinite(provided.width) && provided.width > 0 && Number.isFinite(provided.height) && provided.height > 0) {
      return { width: provided.width, height: provided.height };
    }
    let pbb = emptyBBox();
    for (const e of pg) {
      const eb = entityBBox(e, doc);
      if (isBBoxValid(eb)) pbb = bboxUnion(pbb, eb);
    }
    return {
      width: isBBoxValid(pbb) ? Math.max(10, pbb.maxX - pbb.minX) : 210,
      height: isBBoxValid(pbb) ? Math.max(10, pbb.maxY - pbb.minY) : 297,
    };
  });

  // Compute local bounding box of active page for fallback width/height
  let bb = emptyBBox();
  for (const e of activeEnts) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  const activeDim = pageDimensions[pageNumber - 1];
  const width = params.width ?? activeDim?.width ?? (isBBoxValid(bb) ? Math.max(10, bb.maxX - bb.minX) : 210);
  const height = params.height ?? activeDim?.height ?? (isBBoxValid(bb) ? Math.max(10, bb.maxY - bb.minY) : 297);

  const base = makeBaseProps(doc);
  const entity: PdfUnderlayEntity = {
    ...base,
    id: createId(),
    type: 'pdfunderlay',
    name: params.fileName.replace(/\.pdf$/i, ''),
    fileName: params.fileName,
    pageNumber,
    pageCount,
    position: params.position ?? pt(0, 0),
    scale: params.scale ?? 1,
    rotation: params.rotation ?? 0,
    opacity: params.opacity ?? 0.8,
    width,
    height,
    pageDimensions,
    showFrame: true,
    snapEnabled: true,
    pages: params.pages,
    ...(params.previewDataUrl ? { previewDataUrl: params.previewDataUrl } : {}),
  };

  return {
    doc: { ...doc, entities: [...doc.entities, entity] },
    entity,
  };
}

export function setPdfUnderlayClip(
  doc: CadDocument,
  underlayId: string,
  clipPolygon?: Point2D[],
): CadDocument {
  const validClip =
    clipPolygon && clipPolygon.length >= 3 && isBBoxValid(bboxFromPoints(clipPolygon))
      ? clipPolygon
      : undefined;
  return {
    ...doc,
    entities: doc.entities.map((e) =>
      e.id === underlayId && e.type === 'pdfunderlay' ? { ...e, clipPolygon: validClip } : e,
    ),
  };
}

export function setPdfUnderlayPage(
  doc: CadDocument,
  underlayId: string,
  pageNumber: number,
): CadDocument {
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.id !== underlayId || e.type !== 'pdfunderlay') return e;
      const clamped = Math.max(1, Math.min(e.pageCount, Math.floor(pageNumber)));
      const dim = e.pageDimensions?.[clamped - 1];
      return {
        ...e,
        pageNumber: clamped,
        ...(dim ? { width: dim.width, height: dim.height } : {}),
      };
    }),
  };
}
