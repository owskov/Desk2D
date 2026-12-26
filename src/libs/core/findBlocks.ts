/**
 * FINDBLOCKS group matcher: find every exact copy of one selected set of geometry, under translation and rotation
 * (never mirroring or scaling), and turn the set and its copies into insertions of one new block definition.
 *
 * Typical use: an imported DXF/DWG whose blocks were exploded into loose lines, arcs and polylines.
 *
 * Exact means: same object types, the same layer, colour, linetype, lineweight, linetype scale and transparency per
 * object, and every defining point within `tolerance` drawing units. Only FINDBLOCKS uses this matcher.
 */

import {
  bboxUnion,
  ellipseArcSweep,
  emptyBBox,
  isBBoxValid,
  isFullEllipseSweep,
  pointOnEllipse,
  type Point2D,
} from '@geom/index';
import type {
  ArcEntity,
  BlockDefinition,
  CadDocument,
  CadEntity,
  EllipseEntity,
  InsertEntity,
  PolylineEntity,
} from './types';
import { isEntityLocked, isEntityVisible } from './colors';
import { cloneEntity, createId, entityBBox, makeBaseProps } from './entityOps';

/** Object types the matcher compares. Everything else in a selection stops the search with a clear message. */
export const FIND_BLOCKS_TYPES: readonly CadEntity['type'][] = ['line', 'polyline', 'arc', 'circle', 'ellipse', 'point'];

const SUPPORTED = new Set<string>(FIND_BLOCKS_TYPES);
const TWO_PI = Math.PI * 2;

export type FindBlocksStatus =
  /** At least one copy was found. */
  | 'ok'
  /** The selection is valid, but no other exact copy exists. */
  | 'none'
  /** Nothing usable was selected (empty, hidden or locked objects only). */
  | 'empty'
  /** The selection contains object types the matcher does not compare. */
  | 'unsupported'
  /** The selection contains objects that constraints, associative dimensions, hatches or arrays depend on. */
  | 'linked';

export interface FindBlocksMatch {
  /** Ids of the drawing objects that form this copy. */
  readonly entityIds: readonly string[];
  /** Insertion point of the new block for this copy (the selection's base point carried along). */
  readonly position: Point2D;
  /** Insertion rotation in radians, CCW, in [0, 2π). */
  readonly rotation: number;
}

export interface FindBlocksResult {
  readonly status: FindBlocksStatus;
  /** Ids of the usable selected objects, in drawing order. */
  readonly seedIds: readonly string[];
  /** Base point of the new block: lower-left corner of the selection's extents. */
  readonly basePoint: Point2D;
  /** Distance tolerance used for the comparison. */
  readonly tolerance: number;
  /** Copies found, excluding the selection itself. */
  readonly matches: readonly FindBlocksMatch[];
  /** Unsupported object types in the selection (status 'unsupported'). */
  readonly unsupportedTypes: readonly string[];
}

export interface FindBlocksOptions {
  /** Distance tolerance in drawing units. Defaults to {@link defaultFindBlocksTolerance}. */
  readonly tolerance?: number;
}

/** Default tolerance: one millionth of the selection's size, but at least 0.00001 drawing units. */
export function defaultFindBlocksTolerance(sizeOfSelection: number): number {
  const size = Number.isFinite(sizeOfSelection) ? Math.abs(sizeOfSelection) : 0;
  return Math.max(1e-5, size * 1e-6);
}

// ---------------------------------------------------------------------------------------------
// Rigid transforms
// ---------------------------------------------------------------------------------------------

interface Rigid {
  readonly c: number;
  readonly s: number;
  readonly tx: number;
  readonly ty: number;
  readonly theta: number;
}

function rigidFrom(theta: number, from: Point2D, to: Point2D): Rigid {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return { c, s, tx: to.x - (c * from.x - s * from.y), ty: to.y - (s * from.x + c * from.y), theta };
}

const tx = (t: Rigid, x: number, y: number): number => t.c * x - t.s * y + t.tx;
const ty = (t: Rigid, x: number, y: number): number => t.s * x + t.c * y + t.ty;

function nearXY(t: Rigid, p: Point2D, q: Point2D, tol: number): boolean {
  const dx = tx(t, p.x, p.y) - q.x;
  const dy = ty(t, p.x, p.y) - q.y;
  return dx * dx + dy * dy <= tol * tol;
}

function normAngle(a: number): number {
  let r = a % TWO_PI;
  if (r < 0) r += TWO_PI;
  // Snap float noise around exact quarter turns so 90° copies get a clean 90° insertion.
  const quarter = Math.round(r / (Math.PI / 2));
  if (Math.abs(r - quarter * (Math.PI / 2)) < 1e-9) r = (quarter % 4) * (Math.PI / 2);
  return r >= TWO_PI ? 0 : r;
}

// ---------------------------------------------------------------------------------------------
// Per-object geometry, computed once per object
// ---------------------------------------------------------------------------------------------

interface Shape {
  readonly entity: CadEntity;
  /** Index into the drawing's entity list. */
  readonly index: number;
  /** Type + display properties: only objects with equal keys can match. */
  readonly key: string;
  /** Reference point that moves with the object and is the same for every equal object (centre, midpoint…). */
  readonly ref: Point2D;
  /** Rotation-free size measures used to pre-filter anchor candidates. */
  readonly m1: number;
  readonly m2: number;
  /** Polyline vertices and the curve midpoint of each segment (closed: n segments, open: n-1). */
  readonly verts?: readonly Point2D[];
  readonly mids?: readonly Point2D[];
  /** Arc, elliptical arc: CCW start and end points. Ellipse: also the curve midpoint and the major-axis end. */
  readonly a?: Point2D;
  readonly b?: Point2D;
  readonly mid?: Point2D;
  readonly axis?: Point2D;
  readonly major?: number;
  readonly minor?: number;
  readonly full?: boolean;
}

function propsKey(e: CadEntity): string {
  const width = e.type === 'polyline' ? (e.width ?? 0) : 0;
  return `${e.type}|${e.layer}|${e.color}|${e.colorAci ?? ''}|${e.linetype}|${e.lineweight}|${e.ltscale ?? 1}|${e.transparency ?? ''}|${width}`;
}

function arcCcwEnds(e: ArcEntity): [Point2D, Point2D] {
  const s = e.clockwise ? e.endAngle : e.startAngle;
  const t = e.clockwise ? e.startAngle : e.endAngle;
  return [
    { x: e.center.x + e.radius * Math.cos(s), y: e.center.y + e.radius * Math.sin(s) },
    { x: e.center.x + e.radius * Math.cos(t), y: e.center.y + e.radius * Math.sin(t) },
  ];
}

function arcSweep(e: ArcEntity): number {
  const s = e.clockwise ? e.endAngle : e.startAngle;
  const t = e.clockwise ? e.startAngle : e.endAngle;
  let sweep = (t - s) % TWO_PI;
  if (sweep <= 0) sweep += TWO_PI;
  return sweep;
}

/** Point on a polyline segment's curve halfway between its ends (bulge = tan(sweep / 4)). */
function segmentMid(p: Point2D, q: Point2D, bulge: number): Point2D {
  const mx = (p.x + q.x) / 2;
  const my = (p.y + q.y) / 2;
  if (!bulge) return { x: mx, y: my };
  // Sagitta = bulge · chord / 2, on the right of p→q for a CCW (positive) bulge.
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  return { x: mx + (bulge * dy) / 2, y: my - (bulge * dx) / 2 };
}

function shapeOf(e: CadEntity, index: number): Shape | null {
  const key = propsKey(e);
  switch (e.type) {
    case 'line': {
      const len = Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y);
      return { entity: e, index, key, ref: { x: (e.p1.x + e.p2.x) / 2, y: (e.p1.y + e.p2.y) / 2 }, m1: len, m2: 0 };
    }
    case 'circle':
      return { entity: e, index, key, ref: e.center, m1: e.radius, m2: 0 };
    case 'point':
      return { entity: e, index, key, ref: e.position, m1: 0, m2: 0 };
    case 'arc': {
      const [a, b] = arcCcwEnds(e);
      return { entity: e, index, key, ref: e.center, m1: e.radius, m2: e.radius * arcSweep(e), a, b };
    }
    case 'ellipse': {
      const majorIsX = e.rx >= e.ry;
      const major = majorIsX ? e.rx : e.ry;
      const minor = majorIsX ? e.ry : e.rx;
      const axisAngle = e.rotation + (majorIsX ? 0 : Math.PI / 2);
      const axis = { x: e.center.x + major * Math.cos(axisAngle), y: e.center.y + major * Math.sin(axisAngle) };
      const start = e.startAngle ?? 0;
      const end = e.endAngle ?? TWO_PI;
      const full = (e.startAngle === undefined && e.endAngle === undefined) || isFullEllipseSweep(start, end);
      if (full) return { entity: e, index, key, ref: e.center, m1: major, m2: minor, axis, major, minor, full: true };
      const el = { center: e.center, rx: e.rx, ry: e.ry, rotation: e.rotation, startAngle: e.startAngle, endAngle: e.endAngle };
      const sweep = ellipseArcSweep(start, end);
      return {
        entity: e, index, key, ref: e.center, m1: major, m2: minor, axis, major, minor, full: false,
        a: pointOnEllipse(el, start), b: pointOnEllipse(el, start + sweep), mid: pointOnEllipse(el, start + sweep / 2),
      };
    }
    case 'polyline': {
      const n = e.vertices.length;
      if (n < 2) return null;
      const verts: Point2D[] = new Array(n);
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < n; i++) {
        const v = e.vertices[i];
        verts[i] = { x: v.x, y: v.y };
        sx += v.x;
        sy += v.y;
      }
      const segs = e.closed ? n : n - 1;
      const mids: Point2D[] = new Array(segs);
      let perimeter = 0;
      for (let i = 0; i < segs; i++) {
        const p = verts[i];
        const q = verts[(i + 1) % n];
        mids[i] = segmentMid(p, q, e.vertices[i].bulge ?? 0);
        perimeter += Math.hypot(q.x - p.x, q.y - p.y);
      }
      return { entity: e, index, key, ref: { x: sx / n, y: sy / n }, m1: n * 2 + (e.closed ? 1 : 0), m2: perimeter, verts, mids };
    }
    default:
      return null;
  }
}

/** Frames (origin + direction) that every exact copy carries along. Circles and points have none. */
function framesOf(sh: Shape): Array<{ x: number; y: number; a: number }> {
  const e = sh.entity;
  switch (e.type) {
    case 'line': {
      if (sh.m1 <= 0) return [];
      const a = Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x);
      return [{ x: e.p1.x, y: e.p1.y, a }, { x: e.p2.x, y: e.p2.y, a: a + Math.PI }];
    }
    case 'arc': {
      const a = sh.a!;
      return [{ x: e.center.x, y: e.center.y, a: Math.atan2(a.y - e.center.y, a.x - e.center.x) }];
    }
    case 'ellipse': {
      if (sh.full) {
        if (Math.abs(sh.major! - sh.minor!) <= 1e-12 * Math.max(1, sh.major!)) return [];
        const a = Math.atan2(sh.axis!.y - e.center.y, sh.axis!.x - e.center.x);
        return [{ x: e.center.x, y: e.center.y, a }, { x: e.center.x, y: e.center.y, a: a + Math.PI }];
      }
      const a = sh.a!;
      return [{ x: e.center.x, y: e.center.y, a: Math.atan2(a.y - e.center.y, a.x - e.center.x) }];
    }
    case 'polyline': {
      const v = sh.verts!;
      const n = v.length;
      const out: Array<{ x: number; y: number; a: number }> = [];
      const starts = (e as PolylineEntity).closed ? n : 1;
      const addDir = (i: number, step: 1 | -1) => {
        // First vertex after i (in this direction) that is not on top of it.
        for (let k = 1; k < n; k++) {
          const j = (i + step * k + n) % n;
          if (!(e as PolylineEntity).closed && (step === 1 ? i + k >= n : i - k < 0)) return;
          const dx = v[j].x - v[i].x;
          const dy = v[j].y - v[i].y;
          if (dx !== 0 || dy !== 0) {
            out.push({ x: v[i].x, y: v[i].y, a: Math.atan2(dy, dx) });
            return;
          }
        }
      };
      if ((e as PolylineEntity).closed) {
        for (let i = 0; i < starts; i++) {
          addDir(i, 1);
          addDir(i, -1);
        }
      } else {
        addDir(0, 1);
        addDir(n - 1, -1);
      }
      return out;
    }
    default:
      return [];
  }
}

/** True when `cand` is exactly `seed` moved by `t` (within `tol`). */
function sameShape(t: Rigid, seed: Shape, cand: Shape, tol: number): boolean {
  const e = seed.entity;
  const c = cand.entity;
  switch (e.type) {
    case 'line': {
      if (c.type !== 'line') return false;
      return (nearXY(t, e.p1, c.p1, tol) && nearXY(t, e.p2, c.p2, tol)) || (nearXY(t, e.p1, c.p2, tol) && nearXY(t, e.p2, c.p1, tol));
    }
    case 'circle':
      return c.type === 'circle' && Math.abs(e.radius - c.radius) <= tol && nearXY(t, e.center, c.center, tol);
    case 'point':
      return c.type === 'point' && nearXY(t, e.position, c.position, tol);
    case 'arc':
      return c.type === 'arc' && Math.abs(e.radius - c.radius) <= tol && nearXY(t, e.center, c.center, tol) &&
        nearXY(t, seed.a!, cand.a!, tol) && nearXY(t, seed.b!, cand.b!, tol);
    case 'ellipse': {
      if (c.type !== 'ellipse' || seed.full !== cand.full) return false;
      if (Math.abs(seed.major! - cand.major!) > tol || Math.abs(seed.minor! - cand.minor!) > tol) return false;
      if (!nearXY(t, e.center, c.center, tol)) return false;
      if (!seed.full) return nearXY(t, seed.a!, cand.a!, tol) && nearXY(t, seed.b!, cand.b!, tol) && nearXY(t, seed.mid!, cand.mid!, tol);
      if (seed.major! - seed.minor! <= tol) return true;
      // A full ellipse looks the same after a half turn: either end of the major axis may land on the copy's.
      const opposite = { x: 2 * c.center.x - cand.axis!.x, y: 2 * c.center.y - cand.axis!.y };
      return nearXY(t, seed.axis!, cand.axis!, tol) || nearXY(t, seed.axis!, opposite, tol);
    }
    case 'polyline': {
      if (c.type !== 'polyline' || e.closed !== c.closed) return false;
      const sv = seed.verts!;
      const cv = cand.verts!;
      const n = sv.length;
      if (cv.length !== n) return false;
      const sm = seed.mids!;
      const cm = cand.mids!;
      const segs = sm.length;
      const tryMap = (vertexAt: (i: number) => number, segmentAt: (i: number) => number): boolean => {
        for (let i = 0; i < n; i++) if (!nearXY(t, sv[i], cv[vertexAt(i)], tol)) return false;
        for (let i = 0; i < segs; i++) if (!nearXY(t, sm[i], cm[segmentAt(i)], tol)) return false;
        return true;
      };
      if (!e.closed) {
        return tryMap((i) => i, (i) => i) || tryMap((i) => n - 1 - i, (i) => n - 2 - i);
      }
      for (let k = 0; k < n; k++) {
        if (!nearXY(t, sv[0], cv[k], tol)) continue;
        if (tryMap((i) => (i + k) % n, (i) => (i + k) % n)) return true;
        if (tryMap((i) => (k - i + n) % n, (i) => (k - i - 1 + 2 * n) % n)) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Spatial grid over reference points (integer cells, no string keys)
// ---------------------------------------------------------------------------------------------

class RefGrid {
  private readonly cells = new Map<number, Map<number, number[]>>();
  constructor(private readonly size: number) {}

  add(p: Point2D, item: number): void {
    const ix = Math.floor(p.x / this.size);
    const iy = Math.floor(p.y / this.size);
    let col = this.cells.get(ix);
    if (!col) {
      col = new Map();
      this.cells.set(ix, col);
    }
    const cell = col.get(iy);
    if (cell) cell.push(item);
    else col.set(iy, [item]);
  }

  /** Calls `visit` for items in the 3×3 cells around (x, y) until it returns true. */
  some(x: number, y: number, visit: (item: number) => boolean): boolean {
    const ix = Math.floor(x / this.size);
    const iy = Math.floor(y / this.size);
    for (let i = ix - 1; i <= ix + 1; i++) {
      const col = this.cells.get(i);
      if (!col) continue;
      for (let j = iy - 1; j <= iy + 1; j++) {
        const cell = col.get(j);
        if (!cell) continue;
        for (let k = 0; k < cell.length; k++) if (visit(cell[k])) return true;
      }
    }
    return false;
  }
}

/** Ids the matcher must leave alone: constraints, associative dimensions and hatches, and arrays depend on them. */
function linkedIds(doc: CadDocument): Set<string> {
  const ids = new Set<string>();
  for (const c of doc.constraints ?? []) for (const id of c.entityIds) ids.add(id);
  for (const e of doc.entities) {
    if (e.arrayMeta) ids.add(e.id);
    if (e.type === 'dimension') {
      if (e.assocRef1) ids.add(e.assocRef1.entityId);
      if (e.assocRef2) ids.add(e.assocRef2.entityId);
      if (e.assocRef3) ids.add(e.assocRef3.entityId);
    } else if (e.type === 'hatch' || e.type === 'gradient') {
      for (const id of e.associativeIds ?? []) if (id) ids.add(id);
      for (const g of e.associativeLoopGroups ?? []) if (g) for (const id of g) if (id) ids.add(id);
    }
  }
  return ids;
}

function selectionBBox(doc: CadDocument, seeds: readonly CadEntity[]) {
  let box = emptyBBox();
  for (const e of seeds) box = bboxUnion(box, entityBBox(e, doc));
  return box;
}

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------

/**
 * Find every exact copy of the selected objects in model space. Copies may be moved and rotated, never mirrored or
 * scaled. Hidden objects and objects on locked layers are neither matched nor changed. Copies never share objects.
 */
export function findIdenticalGroups(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  options: FindBlocksOptions = {},
): FindBlocksResult {
  const entities = doc.entities;
  const seeds: CadEntity[] = [];
  for (const e of entities) {
    if (selectedIds.has(e.id) && isEntityVisible(e, doc) && !isEntityLocked(e, doc)) seeds.push(e);
  }
  const seedIds = seeds.map((e) => e.id);
  const box = selectionBBox(doc, seeds);
  const basePoint = isBBoxValid(box) ? { x: box.minX, y: box.minY } : { x: 0, y: 0 };
  const size = isBBoxValid(box) ? Math.hypot(box.maxX - box.minX, box.maxY - box.minY) : 0;
  const tolerance = options.tolerance !== undefined && Number.isFinite(options.tolerance) && options.tolerance > 0
    ? options.tolerance
    : defaultFindBlocksTolerance(size);
  const base = { seedIds, basePoint, tolerance, matches: [] as FindBlocksMatch[] };

  if (seeds.length === 0) return { ...base, status: 'empty', unsupportedTypes: [] };
  const unsupported = [...new Set(seeds.filter((e) => !SUPPORTED.has(e.type)).map((e) => e.type))];
  if (unsupported.length > 0) return { ...base, status: 'unsupported', unsupportedTypes: unsupported };
  const linked = linkedIds(doc);
  if (seeds.some((e) => linked.has(e.id))) return { ...base, status: 'linked', unsupportedTypes: [] };

  const tol = tolerance;
  const seedSet = new Set(seedIds);
  // Shapes of every object that may take part, indexed by drawing position.
  const shapes: Array<Shape | null> = new Array(entities.length).fill(null);
  const used = new Uint8Array(entities.length);
  const byKey = new Map<string, number[]>();
  const grid = new RefGrid(4 * tol);
  const seedShapes: Shape[] = [];
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (!SUPPORTED.has(e.type)) continue;
    const isSeed = seedSet.has(e.id);
    if (!isSeed && (linked.has(e.id) || !isEntityVisible(e, doc) || isEntityLocked(e, doc))) continue;
    const sh = shapeOf(e, i);
    if (!sh) {
      if (isSeed) return { ...base, status: 'unsupported', unsupportedTypes: [e.type] };
      continue;
    }
    if (isSeed) {
      seedShapes.push(sh);
      used[i] = 1;
      continue;
    }
    shapes[i] = sh;
    grid.add(sh.ref, i);
    const list = byKey.get(sh.key);
    if (list) list.push(i);
    else byKey.set(sh.key, [i]);
  }

  // Candidates for a seed object: same key and the same rotation-free size measures.
  const candidatesOf = (sh: Shape): number[] => {
    const list = byKey.get(sh.key) ?? [];
    const slack = sh.entity.type === 'polyline' ? tol * (sh.verts!.length + 1) * 2 : tol * 2;
    return list.filter((i) => {
      const c = shapes[i]!;
      return Math.abs(c.m1 - sh.m1) <= tol * 2 && Math.abs(c.m2 - sh.m2) <= slack;
    });
  };

  // Anchor: the seed object with the fewest candidates, preferring objects that carry a direction.
  let anchor: Shape | null = null;
  let anchorCands: number[] = [];
  let anchorFrames: Array<{ x: number; y: number; a: number }> = [];
  for (const sh of seedShapes) {
    const frames = framesOf(sh);
    if (frames.length === 0) continue;
    const cands = candidatesOf(sh);
    if (!anchor || cands.length < anchorCands.length) {
      anchor = sh;
      anchorCands = cands;
      anchorFrames = frames;
    }
  }

  const matches: FindBlocksMatch[] = [];
  const claim = new Int32Array(entities.length);
  let stamp = 0;
  const near2 = (4 * tol) * (4 * tol);

  /** Tries one placement; on success records the copy and reserves its objects. */
  const tryPlacement = (t: Rigid, firstIndex: number, firstSeed: Shape): boolean => {
    stamp++;
    const picked: number[] = [firstIndex];
    claim[firstIndex] = stamp;
    for (const sh of seedShapes) {
      if (sh === firstSeed) continue;
      const qx = tx(t, sh.ref.x, sh.ref.y);
      const qy = ty(t, sh.ref.x, sh.ref.y);
      let hit = -1;
      grid.some(qx, qy, (i) => {
        if (used[i] || claim[i] === stamp) return false;
        const c = shapes[i]!;
        if (c.key !== sh.key) return false;
        const dx = c.ref.x - qx;
        const dy = c.ref.y - qy;
        if (dx * dx + dy * dy > near2) return false;
        if (!sameShape(t, sh, c, tol)) return false;
        hit = i;
        return true;
      });
      if (hit < 0) return false;
      claim[hit] = stamp;
      picked.push(hit);
    }
    picked.sort((p, q) => p - q);
    for (const i of picked) used[i] = 1;
    matches.push({
      entityIds: picked.map((i) => entities[i].id),
      position: { x: tx(t, basePoint.x, basePoint.y), y: ty(t, basePoint.x, basePoint.y) },
      rotation: normAngle(t.theta),
    });
    return true;
  };

  if (anchor) {
    const f0 = anchorFrames[0];
    for (const ci of anchorCands) {
      if (used[ci]) continue;
      const cand = shapes[ci]!;
      for (const f of framesOf(cand)) {
        const t = rigidFrom(f.a - f0.a, f0, f);
        if (!sameShape(t, anchor, cand, tol)) continue;
        if (tryPlacement(t, ci, anchor)) break;
      }
    }
  } else {
    // Only circles and points: two reference points fix the rotation; one centre (or all concentric) fixes only the position.
    const first = seedShapes.reduce((best, sh) => (candidatesOf(sh).length < candidatesOf(best).length ? sh : best), seedShapes[0]);
    let second: Shape | null = null;
    let far = 0;
    for (const sh of seedShapes) {
      const d = Math.hypot(sh.ref.x - first.ref.x, sh.ref.y - first.ref.y);
      if (d > far) {
        far = d;
        second = sh;
      }
    }
    const firstCands = candidatesOf(first);
    if (!second || far <= tol) {
      for (const ci of firstCands) {
        if (used[ci]) continue;
        tryPlacement(rigidFrom(0, first.ref, shapes[ci]!.ref), ci, first);
      }
    } else {
      const secondCands = candidatesOf(second);
      const coarse = new RefGrid(far);
      for (const di of secondCands) coarse.add(shapes[di]!.ref, di);
      const a0 = Math.atan2(second.ref.y - first.ref.y, second.ref.x - first.ref.x);
      for (const ci of firstCands) {
        if (used[ci]) continue;
        const c = shapes[ci]!;
        coarse.some(c.ref.x, c.ref.y, (di) => {
          if (used[di] || di === ci) return false;
          const d = shapes[di]!;
          const dist = Math.hypot(d.ref.x - c.ref.x, d.ref.y - c.ref.y);
          if (Math.abs(dist - far) > 2 * tol) return false;
          const t = rigidFrom(Math.atan2(d.ref.y - c.ref.y, d.ref.x - c.ref.x) - a0, first.ref, c.ref);
          return sameShape(t, first, c, tol) && tryPlacement(t, ci, first);
        });
      }
    }
  }

  return { ...base, matches, status: matches.length > 0 ? 'ok' : 'none', unsupportedTypes: [] };
}

// ---------------------------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------------------------

const BAD_BLOCK_NAME = /[<>/\\":;?*|=`]/;

/** Block names FINDBLOCKS accepts (the characters DXF/DWG block names cannot hold are refused). */
export function isValidFindBlocksName(name: string): boolean {
  const n = name.trim();
  return n.length > 0 && n.length <= 255 && !BAD_BLOCK_NAME.test(n) && !n.startsWith('*');
}

/** First free name of the form `Block_1`, `Block_2`, … */
export function nextFindBlocksName(doc: CadDocument, stem = 'Block'): string {
  const taken = new Set(Object.keys(doc.blocks).map((k) => k.toUpperCase()));
  for (let i = 1; ; i++) {
    const name = `${stem}_${i}`;
    if (!taken.has(name.toUpperCase())) return name;
  }
}

export interface FindBlocksConversion {
  readonly doc: CadDocument;
  /** New insertions: the selection first, then each copy. */
  readonly insertIds: readonly string[];
}

/**
 * Turn the selection and its copies into insertions of one new block. The block keeps the selected objects as they
 * are (layers and colours included); each copy is replaced by an insertion at its position and rotation. Every
 * insertion takes the place of its copy's first object in the drawing order.
 */
export function convertFindBlocksResult(doc: CadDocument, result: FindBlocksResult, blockName: string): FindBlocksConversion {
  const name = blockName.trim();
  if (result.status !== 'ok' || !isValidFindBlocksName(name) || Object.prototype.hasOwnProperty.call(doc.blocks, name)) {
    return { doc, insertIds: [] };
  }
  const seedSet = new Set(result.seedIds);
  const seeds = doc.entities.filter((e) => seedSet.has(e.id));
  if (seeds.length !== result.seedIds.length) return { doc, insertIds: [] };

  const blockEntities: CadEntity[] = seeds.map((e) => {
    const copy = cloneEntity(e) as CadEntity;
    copy.id = createId();
    delete copy.groupId;
    delete copy.arrayMeta;
    return copy;
  });
  const def: BlockDefinition = { name, basePoint: { x: result.basePoint.x, y: result.basePoint.y }, entities: blockEntities };

  // Objects inside a block on layer 0 take the insertion's layer. Keep them looking the same: a shared layer if the
  // selection has one, else layer 0.
  const layers = new Set(seeds.map((e) => e.layer));
  const insertLayer = layers.size === 1 ? seeds[0].layer : '0';
  const makeInsert = (position: Point2D, rotation: number): InsertEntity => ({
    ...(makeBaseProps(doc) as Omit<InsertEntity, 'type' | 'blockName' | 'position' | 'scaleX' | 'scaleY' | 'rotation'>),
    layer: insertLayer,
    type: 'insert',
    blockName: name,
    position: { x: position.x, y: position.y },
    scaleX: 1,
    scaleY: 1,
    rotation,
  });

  const groups: Array<{ ids: readonly string[]; insert: InsertEntity }> = [
    { ids: result.seedIds, insert: makeInsert(result.basePoint, 0) },
    ...result.matches.map((m) => ({ ids: m.entityIds, insert: makeInsert(m.position, m.rotation) })),
  ];
  // Every object of a copy is removed; the first one met in drawing order is replaced by the copy's insertion.
  const insertFor = new Map<string, InsertEntity>();
  for (const g of groups) for (const id of g.ids) insertFor.set(id, g.insert);
  const placed = new Set<InsertEntity>();
  const nextEntities: CadEntity[] = [];
  for (const e of doc.entities) {
    const ins = insertFor.get(e.id);
    if (!ins) nextEntities.push(e);
    else if (!placed.has(ins)) {
      placed.add(ins);
      nextEntities.push(ins);
    }
  }
  return {
    doc: { ...doc, blocks: { ...doc.blocks, [name]: def }, entities: nextEntities, modifiedAt: new Date().toISOString() },
    insertIds: groups.map((g) => g.insert.id),
  };
}
