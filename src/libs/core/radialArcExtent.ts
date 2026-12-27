import { arcSweepCCW, bulgeToArc, normalizeAngle, type Point2D } from '../geom/index';
import { polylineSegmentBulge, polylineSegmentEnd, polylineSegmentStart } from '../parametric/bulgeSegment';
import type { CadDocument, CadEntity, DimensionEntity } from './types';

/**
 * The arc a radius or diameter dimension measures (maal-hjaelpebue-01): counter-clockwise start and end angles in
 * radians around the dimension's centre. An arrow outside it gets a thin extension arc from the nearer end.
 */
export type RadialArcExtent = NonNullable<DimensionEntity['arcExtent']>;

/** The arc's own span is a whole circle or nothing: then no extension arc is drawn. */
export function isPartialArcExtent(ext: RadialArcExtent | undefined): ext is RadialArcExtent {
  if (!ext || !Number.isFinite(ext.start) || !Number.isFinite(ext.end)) return false;
  const sweep = arcSweepCCW(ext.start, ext.end);
  return sweep > 1e-9 && sweep < Math.PI * 2 - 1e-9;
}

/**
 * The arc a radius or diameter measures, read from the object its associative refs point to: the arc, or the
 * curved polyline segment (a rounded corner). `null` for a whole circle (no arc ends), `undefined` when unknown
 * (no ref, or the object is not there), so the caller keeps what it has.
 */
export function measuredArcExtent(
  dim: DimensionEntity,
  get: (id: string) => CadEntity | undefined,
): RadialArcExtent | null | undefined {
  if (dim.dimType !== 'radius' && dim.dimType !== 'diameter') return undefined;
  for (const ref of [dim.assocRef2, dim.assocRef1]) {
    if (!ref || (ref.pointRole !== 'rim' && ref.pointRole !== 'center')) continue;
    const src = get(ref.entityId);
    if (!src) continue;
    if (src.type === 'circle') return null;
    if (src.type === 'arc') {
      const start = src.clockwise ? src.endAngle : src.startAngle;
      const end = src.clockwise ? src.startAngle : src.endAngle;
      return { start: normalizeAngle(start), end: normalizeAngle(end) };
    }
    if (src.type === 'polyline' && ref.vertexIndex !== undefined) {
      const s = polylineSegmentStart(src, ref.vertexIndex);
      const bulge = polylineSegmentBulge(src, s);
      if (s < 0 || !bulge) return undefined;
      const p = src.vertices[s];
      const q = src.vertices[polylineSegmentEnd(src, s)];
      const arc = bulgeToArc(p, q, bulge);
      if (!arc) return undefined;
      // A positive bulge runs counter-clockwise from p to q.
      const [a, b]: Point2D[] = bulge > 0 ? [p, q] : [q, p];
      return {
        start: normalizeAngle(Math.atan2(a.y - arc.center.y, a.x - arc.center.x)),
        end: normalizeAngle(Math.atan2(b.y - arc.center.y, b.x - arc.center.x)),
      };
    }
    return undefined;
  }
  return undefined;
}

const sameExtent = (a: RadialArcExtent | undefined, b: RadialArcExtent | undefined): boolean =>
  a === b || (!!a && !!b && a.start === b.start && a.end === b.end);

/**
 * The dimension with the arc it measures stored (or cleared for a whole circle); the same object when nothing
 * changes or the arc is unknown. Only `arcExtent` changes: never the value, the text place or the refs.
 */
export function withMeasuredArcExtent(dim: DimensionEntity, get: (id: string) => CadEntity | undefined): DimensionEntity {
  const ext = measuredArcExtent(dim, get);
  if (ext === undefined) return dim;
  if (ext === null) {
    if (!dim.arcExtent) return dim;
    const { arcExtent: _gone, ...rest } = dim;
    return rest as DimensionEntity;
  }
  return sameExtent(dim.arcExtent, ext) ? dim : { ...dim, arcExtent: ext };
}

/**
 * Drawings saved before the extension arc existed: radius and diameter dimensions that are still linked to a loose
 * arc or a rounded polyline corner learn the arc they measure when the drawing is opened. Everything else stays.
 */
export function withMeasuredArcExtents(doc: CadDocument): CadDocument {
  const needs = (e: CadEntity) => e.type === 'dimension' && !e.arcExtent && (e.dimType === 'radius' || e.dimType === 'diameter') &&
    !!(e.assocRef1 || e.assocRef2);
  const fill = (list: CadEntity[], get: (id: string) => CadEntity | undefined): CadEntity[] => {
    if (!list.some(needs)) return list;
    let changed = false;
    const next = list.map((e) => {
      if (!needs(e)) return e;
      const filled = withMeasuredArcExtent(e as DimensionEntity, get);
      if (filled !== e) changed = true;
      return filled;
    });
    return changed ? next : list;
  };
  const lookup = (...lists: CadEntity[][]) => {
    let map: Map<string, CadEntity> | null = null;
    return (id: string) => (map ??= new Map(lists.flat().map((e) => [e.id, e]))).get(id);
  };
  const entities = fill(doc.entities, lookup(doc.entities));
  let blocks = doc.blocks;
  for (const [name, block] of Object.entries(doc.blocks ?? {})) {
    const members = fill(block.entities, lookup(block.entities));
    if (members !== block.entities) {
      if (blocks === doc.blocks) blocks = { ...blocks };
      blocks[name] = { ...block, entities: members };
    }
  }
  let layouts = doc.layouts;
  for (const [i, layout] of (doc.layouts ?? []).entries()) {
    if (!layout.paperEntities?.length) continue;
    const members = fill(layout.paperEntities, lookup(layout.paperEntities, doc.entities));
    if (members !== layout.paperEntities) {
      if (layouts === doc.layouts) layouts = [...layouts];
      layouts[i] = { ...layout, paperEntities: members };
    }
  }
  return entities === doc.entities && blocks === doc.blocks && layouts === doc.layouts ? doc : { ...doc, entities, blocks, layouts };
}

/**
 * Turns and mirrors the stored arc with the dimension: `pt` is the affine map applied to its points. A mirror
 * reverses the direction, so start and end swap.
 */
export function transformArcExtent(e: DimensionEntity, pt: (p: Point2D) => Point2D): void {
  const ext = e.arcExtent;
  if (!ext) return;
  const o = pt({ x: 0, y: 0 });
  const ex = pt({ x: 1, y: 0 });
  const ey = pt({ x: 0, y: 1 });
  const ux = { x: ex.x - o.x, y: ex.y - o.y };
  const uy = { x: ey.x - o.x, y: ey.y - o.y };
  const map = (a: number) => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return normalizeAngle(Math.atan2(ux.y * c + uy.y * s, ux.x * c + uy.x * s));
  };
  const start = map(ext.start);
  const end = map(ext.end);
  e.arcExtent = ux.x * uy.y - ux.y * uy.x < 0 ? { start: end, end: start } : { start, end };
}

/** DESK2D XDATA tag on a radius or diameter DIMENSION that carries the measured arc (DXF and DWG). */
export const ARC_EXTENT_XDATA_TAG = 'ARC_EXT';

/** The DESK2D XDATA strings for a dimension's measured arc: the tag, then start and end in radians. */
export function arcExtentXdataStrings(dim: DimensionEntity): string[] | undefined {
  const ext = dim.arcExtent;
  if ((dim.dimType !== 'radius' && dim.dimType !== 'diameter') || !isPartialArcExtent(ext)) return undefined;
  return [ARC_EXTENT_XDATA_TAG, String(ext.start), String(ext.end)];
}

/** The measured arc read back from DESK2D XDATA strings (after the tag), or undefined. */
export function parseArcExtentXdata(values: readonly string[]): RadialArcExtent | undefined {
  const start = Number(values[0]);
  const end = Number(values[1]);
  const ext = { start: normalizeAngle(start), end: normalizeAngle(end) };
  return Number.isFinite(start) && Number.isFinite(end) && isPartialArcExtent(ext) ? ext : undefined;
}
