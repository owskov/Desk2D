import { angleBetweenPoints, bulgeToArc, dist, type Point2D } from '../geom/index';
import type { CadDocument, CadEntity, DimensionAssocRef, DimensionEntity } from './types';

// maal-kobling-dxf-dwg-01: an associative dimension keeps following its geometry through DXF and DWG R2000. The file
// keeps the link in the format's own DIMASSOC object, as other CAD programs write it, read and written the same way
// for both formats. DIMENSION → extension dictionary (ACAD_DIMASSOC) → DIMASSOC → one point ref per associated
// definition point; the geometry points back to the DIMASSOC (reactor).

/** Object snap types in a DIMASSOC point ref. */
export const OSNAP_END = 1;
export const OSNAP_CENTER = 3;
export const OSNAP_NODE = 4;
export const OSNAP_START = 13;

/** One DIMASSOC point ref (AcDbOsnapPointRef). */
export interface FileDimAssocRef {
  osnap: number;
  /** The referenced object: a Desk2D entity id when writing, the file handle when reading. */
  geometry: string;
  /** The polyline segment, counted from 1 (0 for other objects). */
  gsMarker: number;
  /** Where on the object (curve parameter), as other programs write it. Desk2D reads the point itself. */
  param: number;
  /** The point the ref gives, in world coordinates (written as the cached point). */
  point: Point2D;
  /** The ref also names an intersecting object or an external reference path: Desk2D cannot follow that. */
  unclear?: boolean;
}

/** A DIMASSOC: which definition points are associated (bits 1, 2, 4, 8) and their refs in bit order. */
export interface FileDimAssoc {
  associativity: number;
  refs: FileDimAssocRef[];
  /** The dimension is on a sheet and its geometry in model space (through a viewport). */
  transSpace?: boolean;
}

type Ref = DimensionAssocRef;
type Dim = DimensionEntity;

/** The definition point each DIMASSOC bit stands for, per dimension type (as other CAD programs write it). */
function bitPoints(dim: Dim): Array<{ bit: number; slot: 'assocRef1' | 'assocRef2' | 'assocRef3'; point: Point2D }> | null {
  switch (dim.dimType) {
    case 'linear': case 'aligned':
      return [{ bit: 1, slot: 'assocRef1', point: dim.p1 }, { bit: 2, slot: 'assocRef2', point: dim.p2 }];
    case 'angular':
      // Three-point angle: the first and second angle end points, then the vertex.
      return dim.p3 ? [{ bit: 1, slot: 'assocRef2', point: dim.p2 }, { bit: 2, slot: 'assocRef3', point: dim.p3 },
        { bit: 4, slot: 'assocRef1', point: dim.p1 }] : null;
    case 'radius': case 'diameter':
      return [{ bit: 2, slot: 'assocRef1', point: dim.p1 }];
    case 'ordinate':
      return [{ bit: 2, slot: 'assocRef1', point: dim.p1 }];
    default:
      return null;
  }
}

/** The arc of the curved polyline segment that starts at vertex `s`, or null for a straight one. */
function segmentArc(e: Extract<CadEntity, { type: 'polyline' }>, s: number) {
  const n = e.vertices.length;
  if (!Number.isInteger(s) || s < 0 || s >= n || (!e.closed && s >= n - 1) || n < 2) return null;
  const b = e.vertices[s].bulge ?? 0;
  return b && Number.isFinite(b) ? bulgeToArc(e.vertices[s], e.vertices[(s + 1) % n], b) : null;
}

/** The DIMASSOC point ref for a Desk2D ref, or null when the file cannot express it. */
function refToFile(ref: Ref, e: CadEntity): FileDimAssocRef | null {
  if (ref.wallFraction !== undefined) return null; // No endpoint snap at a virtual corner.
  const r = (osnap: number, point: Point2D, gsMarker = 0, param = 0): FileDimAssocRef => ({ osnap, geometry: e.id, gsMarker, param, point });
  const role = ref.pointRole;
  switch (e.type) {
    case 'line':
      if (role === 'p1') return r(OSNAP_START, e.p1);
      if (role === 'p2') return r(OSNAP_END, e.p2, 0, 1);
      return null;
    case 'arc': {
      if (role === 'center') return r(OSNAP_CENTER, e.center);
      if (role !== 'start' && role !== 'end') return null;
      // A clockwise arc is written counter-clockwise: its start is the file's end point.
      const angle = role === 'start' ? e.startAngle : e.endAngle;
      const point = { x: e.center.x + e.radius * Math.cos(angle), y: e.center.y + e.radius * Math.sin(angle) };
      const fileStart = (role === 'start') !== Boolean(e.clockwise);
      const param = ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      return r(fileStart ? OSNAP_START : OSNAP_END, point, 0, param);
    }
    case 'circle': case 'ellipse':
      return role === 'center' ? r(OSNAP_CENTER, e.center) : null;
    case 'point':
      return role === 'vertex' && (ref.vertexIndex ?? 0) === 0 ? r(OSNAP_NODE, e.position) : null;
    case 'polyline': {
      const n = e.vertices.length;
      const i = ref.vertexIndex;
      if (i === undefined || !Number.isInteger(i) || i < 0 || i >= n || n < 2) return null;
      if (role === 'vertex') return i === 0 ? r(OSNAP_START, e.vertices[0], 1, 0) : r(OSNAP_END, e.vertices[i], i, 1);
      if (role === 'center' || role === 'rim') {
        const arc = segmentArc(e, i);
        return arc ? r(OSNAP_CENTER, arc.center, i + 1) : null;
      }
      return null;
    }
    default:
      return null;
  }
}

const sameRef = (a: Ref | undefined, b: Ref | undefined) =>
  !!a && !!b && a.entityId === b.entityId && a.pointRole === b.pointRole && a.loopIndex === b.loopIndex && a.vertexIndex === b.vertexIndex;

/**
 * The DIMASSOC of an associative dimension, with its geometry as entity ids, or null when it has none or the file
 * cannot keep all of it. `geometry(id)` gives an object written in the same space as the dimension, as one native
 * object of its own type (LINE, ARC, CIRCLE, ELLIPSE, POINT, LWPOLYLINE with the same vertices); otherwise undefined.
 */
export function dimensionAssociationToFile(dim: Dim, geometry: (id: string) => CadEntity | undefined): FileDimAssoc | null {
  const bits = bitPoints(dim);
  if (!bits || !(dim.assocRef1 || dim.assocRef2 || dim.assocRef3)) return null;
  const covered = new Set<'assocRef1' | 'assocRef2' | 'assocRef3'>();
  const refs: FileDimAssocRef[] = [];
  let associativity = 0;
  for (const { bit, slot } of bits) {
    const ref = dim[slot];
    // A jamb has no native DIMASSOC equivalent. Keep any unrelated, representable endpoint.
    if (!ref || ref.pointRole === 'jamb') continue;
    const e = geometry(ref.entityId);
    const out = e ? refToFile(ref, e) : null;
    if (!out) return null;
    associativity |= bit;
    refs.push(out);
    covered.add(slot);
  }
  // A radius or diameter keeps its direction from the dimension itself; an ordinate's second ref is its first point.
  if (dim.assocRef2 && dim.assocRef2.pointRole !== 'jamb' && !covered.has('assocRef2')) {
    const r1 = dim.assocRef1;
    const radial = (dim.dimType === 'radius' || dim.dimType === 'diameter') && r1?.pointRole === 'center' &&
      dim.assocRef2.pointRole === 'rim' && dim.assocRef2.entityId === r1.entityId && dim.assocRef2.vertexIndex === r1.vertexIndex;
    if (!radial && !(dim.dimType === 'ordinate' && sameRef(dim.assocRef2, r1))) return null;
  }
  if (dim.assocRef3 && !covered.has('assocRef3')) return null;
  if (dim.dimType === 'radius' || dim.dimType === 'diameter') {
    if (dim.assocRef1?.pointRole !== 'center') return null;
  }
  return refs.length ? { associativity, refs } : null;
}

const near = (a: Point2D, b: Point2D) => dist(a, b) <= 1e-6 * Math.max(1, Math.abs(b.x), Math.abs(b.y));

/** The Desk2D ref a DIMASSOC point ref gives on `e` at the dimension's own point `at`, or null when it is unclear. */
function refFromFile(r: FileDimAssocRef, e: CadEntity, at: Point2D): Ref | null {
  const pick = (cands: Array<{ ref: Ref; point: Point2D }>) => cands.find((c) => near(c.point, at))?.ref ?? null;
  const id = e.id;
  if (r.osnap === OSNAP_START || r.osnap === OSNAP_END) {
    // The named end only: a start ref at the dimension's end point is unclear, not the other end.
    const start = r.osnap === OSNAP_START;
    if (e.type === 'line') return pick([start ? { ref: { entityId: id, pointRole: 'p1' }, point: e.p1 } : { ref: { entityId: id, pointRole: 'p2' }, point: e.p2 }]);
    if (e.type === 'arc') {
      // The file's arc runs counter-clockwise: a clockwise Desk2D arc starts at the file's end.
      const role = start !== Boolean(e.clockwise) ? 'start' : 'end';
      const a = role === 'start' ? e.startAngle : e.endAngle;
      return pick([{ ref: { entityId: id, pointRole: role }, point: { x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) } }]);
    }
    if (e.type === 'polyline') {
      const n = e.vertices.length;
      const g = r.gsMarker;
      const segments = e.closed ? n : n - 1;
      if (!Number.isInteger(g) || g < 1 || g > segments) return null;
      const i = start ? g - 1 : g % n;
      return pick([{ ref: { entityId: id, pointRole: 'vertex', vertexIndex: i }, point: e.vertices[i] }]);
    }
    return null;
  }
  if (r.osnap === OSNAP_CENTER) {
    if (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse') return pick([{ ref: { entityId: id, pointRole: 'center' }, point: e.center }]);
    if (e.type === 'polyline') {
      const arc = segmentArc(e, r.gsMarker - 1);
      return arc ? pick([{ ref: { entityId: id, pointRole: 'center', vertexIndex: r.gsMarker - 1 }, point: arc.center }]) : null;
    }
    return null;
  }
  if (r.osnap === OSNAP_NODE && e.type === 'point') return pick([{ ref: { entityId: id, pointRole: 'vertex', vertexIndex: 0 }, point: e.position }]);
  return null;
}

/** The radius of what a radius / diameter dimension's center ref names. */
function refRadius(ref: Ref, e: CadEntity): number | null {
  if (e.type === 'circle' || e.type === 'arc') return e.radius;
  if (e.type === 'polyline' && ref.vertexIndex !== undefined) return segmentArc(e, ref.vertexIndex)?.radius ?? null;
  return null;
}

/**
 * The Desk2D refs of a dimension from the DIMASSOC of the file, or null when the link is unclear: a ref names an
 * object that is not there (or more than one), a kind of point Desk2D cannot follow, or a point that is not where the
 * dimension is. The dimension then stays a fixed dimension, as it is in the file.
 */
export function dimensionAssociationFromFile(
  dim: Dim, assoc: FileDimAssoc, resolve: (geometry: string) => CadEntity | undefined,
): Pick<Dim, 'assocRef1' | 'assocRef2' | 'assocRef3'> | null {
  const bits = bitPoints(dim);
  if (!bits || assoc.transSpace || !assoc.associativity) return null;
  const allowed = bits.reduce((m, b) => m | b.bit, 0);
  if (assoc.associativity & ~allowed) return null;
  const used = [1, 2, 4, 8].filter((b) => assoc.associativity & b);
  if (used.length !== assoc.refs.length) return null;
  const out: Pick<Dim, 'assocRef1' | 'assocRef2' | 'assocRef3'> = {};
  for (const [k, bit] of used.entries()) {
    const r = assoc.refs[k];
    const slot = bits.find((b) => b.bit === bit)!;
    const e = r.unclear ? undefined : resolve(r.geometry);
    const ref = e ? refFromFile(r, e, slot.point) : null;
    if (!e || !ref) return null;
    if (dim.dimType === 'radius' || dim.dimType === 'diameter') {
      const radius = ref.pointRole === 'center' ? refRadius(ref, e) : null;
      if (radius === null || Math.abs(dist(dim.p1, dim.p2) - radius) > 1e-6 * Math.max(1, radius)) return null;
      out.assocRef1 = ref;
      out.assocRef2 = { ...ref, pointRole: 'rim', angle: angleBetweenPoints(dim.p1, dim.p2) };
      continue;
    }
    out[slot.slot] = ref;
  }
  return out;
}

/** A dimension DXF and DWG R2000 write as a native DIMENSION (arc length and jogged ones become lines and text). */
export const writtenAsFileDimension = (e: CadEntity) => e.type !== 'dimension' || (e.dimType !== 'arcLength' && e.dimType !== 'jogged');

/** Only file associations count towards the DXF and DWG loss guards. */
export const isAssociativeDim = (e: CadEntity): e is Dim => e.type === 'dimension' &&
  Boolean((e.assocRef1 && e.assocRef1.pointRole !== 'jamb') || (e.assocRef2 && e.assocRef2.pointRole !== 'jamb') || e.assocRef3);

/**
 * The DIMASSOC of each associative dimension among `entities` (one space: model space or one sheet), by dimension id.
 * `native(e)` says whether an object is written as one native object of its own type; geometry must be in the same
 * space. Arc length and jogged dimensions are written as plain geometry and have no DIMASSOC.
 */
export function planDimensionAssociations(
  entities: readonly CadEntity[], native: (e: CadEntity) => boolean,
): Map<string, FileDimAssoc> {
  const plan = new Map<string, FileDimAssoc>();
  if (!entities.some(isAssociativeDim)) return plan;
  const byId = new Map(entities.map((e) => [e.id, e]));
  for (const e of entities) {
    if (!isAssociativeDim(e) || !native(e)) continue;
    const assoc = dimensionAssociationToFile(e, (id) => {
      const g = byId.get(id);
      return g && g.type !== 'dimension' && native(g) ? g : undefined;
    });
    if (assoc) plan.set(e.id, assoc);
  }
  return plan;
}

/**
 * How many associative dimensions a DXF or DWG save writes as fixed dimensions (the link cannot be kept): their
 * geometry is on another sheet or in model space, a block, or a kind the file cannot point to (a spline point, a sketch
 * dimension's edge). Arc length and jogged dimensions are not counted: they are named as plain geometry already.
 */
export function dimensionAssociationsLostOnSave(doc: CadDocument, native: (e: CadEntity) => boolean = () => true): number {
  let lost = 0;
  const count = (entities: readonly CadEntity[] | undefined, own: boolean) => {
    if (!entities?.length) return;
    const plan = own ? planDimensionAssociations(entities, native) : new Map();
    for (const e of entities) {
      if (!isAssociativeDim(e) || e.dimType === 'arcLength' || e.dimType === 'jogged' || !native(e)) continue;
      if (!plan.has(e.id)) lost++;
    }
  };
  count(doc.entities, true);
  for (const l of doc.layouts ?? []) count(l.paperEntities, true);
  for (const b of Object.values(doc.blocks)) count(b.entities, false);
  return lost;
}

/**
 * Give the dimensions of a drawing just read the links of their DIMASSOC objects. `assocs` are the file's DIMASSOC
 * objects by the handle of their dimension; `byHandle` the drawing objects (model space and sheets) by file handle. A
 * dimension with more than one DIMASSOC, or a link that is unclear, stays fixed. Returns how many became associative.
 */
export function applyFileDimensionAssociations(
  doc: CadDocument,
  assocs: ReadonlyArray<{ dimension: string; assoc: FileDimAssoc }>,
  byHandle: ReadonlyMap<string, readonly CadEntity[]>,
): number {
  if (!assocs.length) return 0;
  const perDim = new Map<string, FileDimAssoc[]>();
  for (const a of assocs) perDim.set(a.dimension, [...(perDim.get(a.dimension) ?? []), a.assoc]);
  const handleOf = new Map<CadEntity, string>();
  for (const [h, es] of byHandle) if (es.length === 1 && es[0].type === 'dimension') handleOf.set(es[0], h);
  let linked = 0;
  const visit = (list: CadEntity[]): CadEntity[] => {
    let next: CadEntity[] | null = null;
    const local = new Set(list.map((e) => e.id));
    list.forEach((e, i) => {
      if (e.type !== 'dimension' || e.dimType === 'arcLength' || e.dimType === 'jogged') return;
      const handle = handleOf.get(e);
      const found = handle ? perDim.get(handle) : undefined;
      if (found?.length !== 1) return;
      const refs = dimensionAssociationFromFile(e, found[0], (h) => {
        const hit = byHandle.get(h);
        // Only one object, in the same space as the dimension.
        return hit?.length === 1 && local.has(hit[0].id) ? hit[0] : undefined;
      });
      if (!refs) return;
      next ??= list.slice();
      next[i] = { ...e, ...refs };
      linked++;
    });
    return next ?? list;
  };
  doc.entities = visit(doc.entities);
  for (const l of doc.layouts ?? []) if (l.paperEntities?.length) l.paperEntities = visit(l.paperEntities);
  return linked;
}
