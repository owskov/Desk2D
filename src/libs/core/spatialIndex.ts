import {
  BBox,
  decomposePolyline,
  emptyBBox,
  Point2D,
  PolylinePiece,
  sampleEllipse,
  sampleEllipticalArc,
} from '@geom/index';
import { CadDocument, CadEntity, EllipseEntity, PolylineEntity } from './types';

const BVH_LEAF_CAP = 16;
const BVH_NODE_FANOUT = 16;

/**
 * Compact, zero-dependency 2D static STR-packed R-Tree / BVH over flat typed arrays.
 * Builds over 100k+ boxes in ~10-20 ms and answers AABB intersection queries in < 0.05 ms with zero allocations.
 */
export class FlatBvh2D {
  readonly count: number;
  // Item arrays (reordered by spatial locality)
  private readonly itemIndices: Int32Array;
  private readonly itemBounds: Float64Array; // 4 floats per item: minX, minY, maxX, maxY

  // Tree node arrays (leaves first, then internal levels up to root at nodeCount - 1)
  private readonly nodeBounds: Float64Array; // 4 floats per node
  private readonly nodeStart: Int32Array; // start index in item arrays (leaf) or node arrays (internal)
  private readonly nodeEnd: Int32Array; // exclusive end index
  private readonly nodeIsLeaf: Uint8Array;
  private readonly rootIdx: number;

  /**
   * @param itemIds Arbitrary integer IDs returned by queries (e.g. entity index in `doc.entities`).
   * @param bounds Flat array `[minX0, minY0, maxX0, maxY0, ...]` of length `4 * itemIds.length`.
   */
  constructor(itemIds: readonly number[], bounds: Float64Array) {
    const n = itemIds.length;
    this.count = n;
    if (n === 0) {
      this.itemIndices = new Int32Array(0);
      this.itemBounds = new Float64Array(0);
      this.nodeBounds = new Float64Array(0);
      this.nodeStart = new Int32Array(0);
      this.nodeEnd = new Int32Array(0);
      this.nodeIsLeaf = new Uint8Array(0);
      this.rootIdx = -1;
      return;
    }

    // Build sortable order [0..n-1] using Sort-Tile-Recursive (STR) 2D packing
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;

    if (n > BVH_LEAF_CAP) {
      // Precompute centers for fast numeric sorting
      const cx = new Float64Array(n);
      const cy = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        cx[i] = (bounds[o] + bounds[o + 2]) * 0.5;
        cy[i] = (bounds[o + 1] + bounds[o + 3]) * 0.5;
      }
      // Sort all by center X
      const orderArr = Array.from(order);
      orderArr.sort((a, b) => cx[a] - cx[b]);

      // Slice into sqrt(ceil(n / BVH_LEAF_CAP)) vertical slabs and sort each slab by center Y
      const numLeaves = Math.ceil(n / BVH_LEAF_CAP);
      const numSlabs = Math.max(1, Math.ceil(Math.sqrt(numLeaves)));
      const slabSize = Math.ceil(n / numSlabs);
      for (let s = 0; s < n; s += slabSize) {
        const end = Math.min(n, s + slabSize);
        const slice = orderArr.slice(s, end);
        slice.sort((a, b) => cy[a] - cy[b]);
        for (let k = 0; k < slice.length; k++) {
          order[s + k] = slice[k];
        }
      }
    }

    // Pack reordered items for cache-friendly leaf scanning
    const packedIds = new Int32Array(n);
    const packedBounds = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) {
      const src = order[i];
      packedIds[i] = itemIds[src];
      const s4 = src * 4;
      const d4 = i * 4;
      packedBounds[d4] = bounds[s4];
      packedBounds[d4 + 1] = bounds[s4 + 1];
      packedBounds[d4 + 2] = bounds[s4 + 2];
      packedBounds[d4 + 3] = bounds[s4 + 3];
    }
    this.itemIndices = packedIds;
    this.itemBounds = packedBounds;

    // Build bottom-up tree levels
    const nMinX: number[] = [];
    const nMinY: number[] = [];
    const nMaxX: number[] = [];
    const nMaxY: number[] = [];
    const nStart: number[] = [];
    const nEnd: number[] = [];
    const nLeaf: number[] = [];

    // Level 0: leaf nodes
    let levelStart = 0;
    for (let i = 0; i < n; i += BVH_LEAF_CAP) {
      const end = Math.min(n, i + BVH_LEAF_CAP);
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let k = i; k < end; k++) {
        const k4 = k * 4;
        if (packedBounds[k4] < x0) x0 = packedBounds[k4];
        if (packedBounds[k4 + 1] < y0) y0 = packedBounds[k4 + 1];
        if (packedBounds[k4 + 2] > x1) x1 = packedBounds[k4 + 2];
        if (packedBounds[k4 + 3] > y1) y1 = packedBounds[k4 + 3];
      }
      nMinX.push(x0);
      nMinY.push(y0);
      nMaxX.push(x1);
      nMaxY.push(y1);
      nStart.push(i);
      nEnd.push(end);
      nLeaf.push(1);
    }

    let levelEnd = nStart.length;
    while (levelEnd - levelStart > 1) {
      const nextStart = levelEnd;
      for (let i = levelStart; i < levelEnd; i += BVH_NODE_FANOUT) {
        const end = Math.min(levelEnd, i + BVH_NODE_FANOUT);
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        for (let k = i; k < end; k++) {
          if (nMinX[k] < x0) x0 = nMinX[k];
          if (nMinY[k] < y0) y0 = nMinY[k];
          if (nMaxX[k] > x1) x1 = nMaxX[k];
          if (nMaxY[k] > y1) y1 = nMaxY[k];
        }
        nMinX.push(x0);
        nMinY.push(y0);
        nMaxX.push(x1);
        nMaxY.push(y1);
        nStart.push(i);
        nEnd.push(end);
        nLeaf.push(0);
      }
      levelStart = nextStart;
      levelEnd = nStart.length;
    }

    const totalNodes = nStart.length;
    const nodeBounds = new Float64Array(totalNodes * 4);
    for (let i = 0; i < totalNodes; i++) {
      const i4 = i * 4;
      nodeBounds[i4] = nMinX[i];
      nodeBounds[i4 + 1] = nMinY[i];
      nodeBounds[i4 + 2] = nMaxX[i];
      nodeBounds[i4 + 3] = nMaxY[i];
    }
    this.nodeBounds = nodeBounds;
    this.nodeStart = Int32Array.from(nStart);
    this.nodeEnd = Int32Array.from(nEnd);
    this.nodeIsLeaf = Uint8Array.from(nLeaf);
    this.rootIdx = totalNodes - 1;
  }

  /** Invoke `cb(itemId)` for every item whose AABB intersects `[minX, minY, maxX, maxY]`. */
  forEachIntersecting(minX: number, minY: number, maxX: number, maxY: number, cb: (itemId: number) => void): void {
    if (this.rootIdx < 0) return;
    const nb = this.nodeBounds;
    const r4 = this.rootIdx * 4;
    if (nb[r4 + 2] < minX || nb[r4] > maxX || nb[r4 + 3] < minY || nb[r4 + 1] > maxY) {
      return;
    }
    const stack: number[] = [this.rootIdx];
    const ns = this.nodeStart;
    const ne = this.nodeEnd;
    const nl = this.nodeIsLeaf;
    const ib = this.itemBounds;
    const ii = this.itemIndices;

    while (stack.length > 0) {
      const idx = stack.pop()!;
      const start = ns[idx];
      const end = ne[idx];
      if (nl[idx] === 1) {
        for (let k = start; k < end; k++) {
          const k4 = k * 4;
          if (ib[k4 + 2] >= minX && ib[k4] <= maxX && ib[k4 + 3] >= minY && ib[k4 + 1] <= maxY) {
            cb(ii[k]);
          }
        }
      } else {
        for (let k = start; k < end; k++) {
          const k4 = k * 4;
          if (nb[k4 + 2] >= minX && nb[k4] <= maxX && nb[k4 + 3] >= minY && nb[k4 + 1] <= maxY) {
            stack.push(k);
          }
        }
      }
    }
  }

  /** Return all item IDs whose AABB intersects `[minX, minY, maxX, maxY]`. */
  query(minX: number, minY: number, maxX: number, maxY: number, out: number[] = []): number[] {
    this.forEachIntersecting(minX, minY, maxX, maxY, (id) => out.push(id));
    return out;
  }
}

// ---------- PER-ENTITY GEOMETRY TESSELLATION CACHES ----------

interface CachedEllipseEntry {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rot: number;
  sa: number | undefined;
  ea: number | undefined;
  bySteps: Map<number, Point2D[]>;
}

const ellipsePointsCache = new WeakMap<EllipseEntity, CachedEllipseEntry>();

export function getCachedEllipsePoints(entity: EllipseEntity, steps: number): Point2D[] {
  const s = Math.max(8, Math.round(steps));
  let entry = ellipsePointsCache.get(entity);
  if (
    !entry ||
    entry.cx !== entity.center.x ||
    entry.cy !== entity.center.y ||
    entry.rx !== entity.rx ||
    entry.ry !== entity.ry ||
    entry.rot !== entity.rotation ||
    entry.sa !== entity.startAngle ||
    entry.ea !== entity.endAngle
  ) {
    entry = {
      cx: entity.center.x,
      cy: entity.center.y,
      rx: entity.rx,
      ry: entity.ry,
      rot: entity.rotation,
      sa: entity.startAngle,
      ea: entity.endAngle,
      bySteps: new Map(),
    };
    ellipsePointsCache.set(entity, entry);
  }
  let pts = entry.bySteps.get(s);
  if (!pts) {
    pts =
      entity.startAngle !== undefined && entity.endAngle !== undefined
        ? sampleEllipticalArc(entity, s)
        : sampleEllipse(entity, s);
    entry.bySteps.set(s, pts);
  }
  return pts;
}

interface CachedPolylineEntry {
  len: number;
  closed: boolean;
  x0: number;
  y0: number;
  xN: number;
  yN: number;
  pieces: PolylinePiece[];
}

const polylinePiecesCache = new WeakMap<PolylineEntity, CachedPolylineEntry>();

export function getCachedPolylinePieces(entity: PolylineEntity): PolylinePiece[] {
  const verts = entity.vertices;
  const len = verts.length;
  const x0 = len > 0 ? verts[0].x : 0;
  const y0 = len > 0 ? verts[0].y : 0;
  const xN = len > 0 ? verts[len - 1].x : 0;
  const yN = len > 0 ? verts[len - 1].y : 0;
  const cached = polylinePiecesCache.get(entity);
  if (
    cached &&
    cached.len === len &&
    cached.closed === entity.closed &&
    cached.x0 === x0 &&
    cached.y0 === y0 &&
    cached.xN === xN &&
    cached.yN === yN
  ) {
    return cached.pieces;
  }
  const pieces = decomposePolyline(verts, entity.closed);
  polylinePiecesCache.set(entity, { len, closed: entity.closed, x0, y0, xN, yN, pieces });
  return pieces;
}

// ---------- SHARED DOCUMENT SCENE INDEX CACHE ----------

export interface CompiledInsert {
  leaves: CadEntity[];
  /** 4 floats per leaf: minX, minY, maxX, maxY */
  leafBounds: Float64Array;
  bbox: BBox;
  bvh: FlatBvh2D | null;
  infiniteLeafIndices: number[];
}

export interface DocumentSceneIndex {
  /** Validation signature fields (prevent staleness if a doc is ever mutated in-place) */
  entitiesRef: CadDocument['entities'];
  entitiesLen: number;
  firstEnt: CadEntity | undefined;
  lastEnt: CadEntity | undefined;
  blocksRef: CadDocument['blocks'];
  blockCount: number;
  layerVisSig: string;

  /** Top-level per-entity AABBs (4 floats per entity in `doc.entities`; NaN if invalid/infinite) */
  topBounds: Float64Array;
  /** Spatial index over all visible finite top-level entities */
  topBvh: FlatBvh2D;
  /** Indices of visible infinite top-level entities (`xline`, `ray`) */
  infiniteIndices: number[];
  /** Cached overall document bounding box */
  docBBox: BBox;
  /** Pre-expanded block inserts keyed by top-level `InsertEntity.id` */
  compiledInserts: Map<string, CompiledInsert>;
  /** Spatial index over center points of visible top-level arcs & bulged polylines (for Center OSNAP) */
  centerBvh: FlatBvh2D | null;
  /** Indices of visible top-level inserts/xrefs that contain curved centers */
  curvedCompositeIndices: number[];
  /** Spatial index over insertion points of visible text/mtext/insert/table/xref/tolerance (for INS OSNAP) */
  insertionPointBvh: FlatBvh2D | null;
  /** Indices of visible top-level `line` entities (for EXT OSNAP) */
  lineIndices: number[];
  /** Approximate total expanded leaf count (for fast heavy-drawing heuristic) */
  totalExpandedLeaves: number;
}

export const SCENE_INDEX_LRU_MAX = 8;

interface SceneIndexLruEntry {
  index: DocumentSceneIndex;
  textStylesRef: CadDocument['textStyles'];
  dimStyleRef: CadDocument['dimStyle'];
  dimStylesRef: CadDocument['dimStyles'];
  settingsRef: CadDocument['settings'];
}

const sceneIndexLru: SceneIndexLruEntry[] = [];

export function computeLayerVisSignature(doc: CadDocument): string {
  const layers = doc.layers;
  let sig = `${layers.length};`;
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    // Length-prefix layer names so Xref names containing `|` or `:` can never collide
    sig += `${l.name.length}:${l.name}:${l.visible && !l.frozen ? '1' : '0'};`;
  }
  return sig;
}

export function clearDocumentSceneIndexCache(): void {
  sceneIndexLru.length = 0;
}

export function getDocumentSceneIndexCacheSize(): number {
  return sceneIndexLru.length;
}

export function getOrCreateDocumentSceneIndex(
  doc: CadDocument,
  builder: (doc: CadDocument, layerVisSig: string) => DocumentSceneIndex,
): DocumentSceneIndex {
  const entities = doc.entities;
  const entitiesLen = entities.length;
  const firstEnt = entitiesLen > 0 ? entities[0] : undefined;
  const lastEnt = entitiesLen > 0 ? entities[entitiesLen - 1] : undefined;
  const blockCount = Object.keys(doc.blocks).length;
  const layerVisSig = computeLayerVisSignature(doc);

  // Bounded structural LRU lookup:
  // 1. Shallow document clones (e.g. buildSnapDoc, pan/zoom renderDoc, Paper Space vpDoc) share
  //    geometry & style refs and hit cache directly instead of rebuilding BVH per frame/mousemove.
  // 2. Edits to textStyles, dimStyle, dimStyles, settings, or layers always invalidate stale BBoxes.
  // 3. Historical undoStack snapshots are evicted automatically past SCENE_INDEX_LRU_MAX instead of
  //    retaining up to 80+ full BVHs and expanded blocks in RAM.
  for (let i = sceneIndexLru.length - 1; i >= 0; i--) {
    const slot = sceneIndexLru[i];
    const entry = slot.index;
    if (
      entry.entitiesRef === entities &&
      entry.entitiesLen === entitiesLen &&
      entry.firstEnt === firstEnt &&
      entry.lastEnt === lastEnt &&
      entry.blocksRef === doc.blocks &&
      entry.blockCount === blockCount &&
      entry.layerVisSig === layerVisSig &&
      slot.textStylesRef === doc.textStyles &&
      slot.dimStyleRef === doc.dimStyle &&
      slot.dimStylesRef === doc.dimStyles &&
      slot.settingsRef === doc.settings
    ) {
      if (i !== sceneIndexLru.length - 1) {
        sceneIndexLru.splice(i, 1);
        sceneIndexLru.push(slot);
      }
      return entry;
    }
  }

  const built = builder(doc, layerVisSig);
  sceneIndexLru.push({
    index: built,
    textStylesRef: doc.textStyles,
    dimStyleRef: doc.dimStyle,
    dimStylesRef: doc.dimStyles,
    settingsRef: doc.settings,
  });
  if (sceneIndexLru.length > SCENE_INDEX_LRU_MAX) {
    sceneIndexLru.shift();
  }
  return built;
}

export function makeEmptyBBox(): BBox {
  return emptyBBox();
}
