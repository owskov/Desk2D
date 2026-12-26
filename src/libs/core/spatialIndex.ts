import {
  BBox,
  decomposePolyline,
  emptyBBox,
  Point2D,
  PolylinePiece,
  sampleEllipse,
  sampleEllipticalArc,
} from '@geom/index';
import { CadDocument, CadEntity, EllipseEntity, PolylineEntity, XrefEntity } from './types';
import type { FlatBvh2D } from '@geom/flatBvh2D';

export { FlatBvh2D } from '@geom/flatBvh2D';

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
    // Zoomed-in curves sample finely (up to 4608 steps); keep only the latest such level per ellipse.
    if (s > 72) for (const k of entry.bySteps.keys()) if (k > 72) entry.bySteps.delete(k);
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
  /** Leaves drawn, picked and snapped whatever the view: XLINE/RAY, and XREFs that draw one (not in `bvh`). */
  infiniteLeafIndices: number[];
  /** Start points of the XLINE/RAY leaves: what `entityBBox` gives a block of nothing but construction lines. */
  constructionStarts: BBox;
  /**
   * Every XREF this insert draws, nested ones included. `bbox` counts all their layers; while one of them has a layer
   * that is off or frozen, the extents are measured leaf by leaf instead (zoom-xref-skjult-02). Empty for most blocks.
   */
  xrefs: XrefEntity[];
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
  /**
   * Indices (ascending) of visible top-level entities that reach outside any box: `xline`, `ray`, and blocks/XREFs
   * that draw one. They are not in `topBvh` and are visited on every draw, pick, snap and box selection.
   * `topBounds` still holds the finite part of such a block or XREF.
   */
  infiniteIndices: number[];
  /**
   * Overall bounding box of all geometry on any layer, also the off and frozen layers inside XREFs. Use
   * `documentBBox`, which counts only what is drawn; the per-layer-visibility results are cached below.
   */
  docBBox: BBox;
  /** Every XREF the drawing draws: top-level, nested and inside blocks. Their own layers decide what counts. */
  xrefs: XrefEntity[];
  visibleDocBBoxCache?: Map<string, BBox>;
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
/**
 * Upper bound on the expanded leaves held by all cached indexes together. A huge drawing's index costs
 * hundreds of MB, and every edit leaves the previous one cached for the undo snapshot, so one edit could
 * double that and leave too little memory to save. Past this budget the oldest indexes are dropped (an undo
 * then rebuilds its index); ordinary drawings keep several cached indexes for fast undo.
 * Trade-off: with two drawings this large open, switching tabs also rebuilds the index of the tab shown
 * (seconds, not a crash); keeping both would cost the memory a save of either one needs.
 */
export const SCENE_INDEX_LRU_LEAF_BUDGET = 3_000_000;

interface SceneIndexLruEntry {
  index: DocumentSceneIndex;
  textStylesRef: CadDocument['textStyles'];
  dimStyleRef: CadDocument['dimStyle'];
  dimStylesRef: CadDocument['dimStyles'];
  settingsRef: CadDocument['settings'];
  annotativeScale: number;
}

const sceneIndexLru: SceneIndexLruEntry[] = [];

export function computeLayerVisSignature(doc: CadDocument): string {
  const layers = doc.layers;
  const scale = doc.settings.annotativeScale ?? doc.dimStyle?.scale ?? 1;
  let sig = `${scale}|${layers.length};`;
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

/**
 * Drops cached scene indexes whose geometry no longer belongs to any live document (e.g. a closed drawing tab).
 * Without this a closed large drawing stays pinned by the LRU (entities, blocks and expanded inserts) until
 * SCENE_INDEX_LRU_MAX newer indexes are built, so opening and closing big files repeatedly exhausts the heap.
 * Returns the number of evicted entries.
 */
export function pruneDocumentSceneIndexCache(liveEntityArrays: ReadonlySet<CadDocument['entities']>): number {
  let removed = 0;
  for (let i = sceneIndexLru.length - 1; i >= 0; i--) {
    if (!liveEntityArrays.has(sceneIndexLru[i].index.entitiesRef)) {
      sceneIndexLru.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

/** Same as `MAX_BLOCK_RECURSION_DEPTH` in entityOps (not imported from there: entityOps imports this module). */
export const ESTIMATE_MAX_BLOCK_DEPTH = 32;

/**
 * How many leaves the scene index of `doc` will expand to (every INSERT counts the objects and attribute texts
 * of its block, nested blocks included, as deep as the renderer draws them), stopping at `cap`. A small file can still expand to a huge scene through
 * repeated or nested block references; this measures that without building the index.
 */
export function estimateExpandedLeaves(doc: CadDocument, cap = Number.POSITIVE_INFINITY): number {
  // Counted per block and nesting depth, like the renderer: blocks nested deeper than it draws add nothing.
  const perDepth: Map<string, number>[] = [];
  const inProgress = new Set<string>();
  const blockLeaves = (name: string, depth: number): number => {
    if (depth > ESTIMATE_MAX_BLOCK_DEPTH) return 0;
    const memo = (perDepth[depth] ??= new Map<string, number>());
    const known = memo.get(name);
    if (known !== undefined) return known;
    const block = doc.blocks?.[name];
    if (!block || !Array.isArray(block.entities) || inProgress.has(name)) return 0; // missing or cyclic
    inProgress.add(name);
    // Every insert also draws one text per attribute definition of the block (see resolveBlockAttributeTexts).
    let n = Array.isArray(block.attDefs) ? block.attDefs.length : 0;
    for (const e of block.entities) {
      n += e.type === 'insert' ? blockLeaves(e.blockName, depth + 1) : 1;
      if (n >= cap) break;
    }
    inProgress.delete(name);
    memo.set(name, Math.min(n, cap));
    return Math.min(n, cap);
  };
  let total = 0;
  for (const e of doc.entities) {
    total += e.type === 'insert' ? blockLeaves(e.blockName, 0) : 1;
    if (total >= cap) return cap;
  }
  return total;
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
  const annotativeScale = doc.settings.annotativeScale ?? doc.dimStyle?.scale ?? 1;

  // Bounded structural LRU lookup:
  // 1. Shallow document clones (e.g. buildSnapDoc, pan/zoom renderDoc, Paper Space vpDoc) share
  //    geometry & style refs and hit cache directly instead of rebuilding BVH per frame/mousemove.
  // 2. Layer visibility/freeze toggles reuse the geometry index directly (visibility is filtered O(1) at query/draw time).
  // 3. Edits to textStyles, dimStyle, dimStyles, settings, or annotativeScale always invalidate stale BBoxes.
  // 4. Historical undoStack snapshots are evicted automatically past SCENE_INDEX_LRU_MAX instead of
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
      slot.textStylesRef === doc.textStyles &&
      slot.dimStyleRef === doc.dimStyle &&
      slot.dimStylesRef === doc.dimStyles &&
      slot.settingsRef === doc.settings &&
      slot.annotativeScale === annotativeScale
    ) {
      if (i !== sceneIndexLru.length - 1) {
        sceneIndexLru.splice(i, 1);
        sceneIndexLru.push(slot);
      }
      return entry;
    }
  }

  const layerVisSig = computeLayerVisSignature(doc);
  const built = builder(doc, layerVisSig);
  sceneIndexLru.push({
    index: built,
    textStylesRef: doc.textStyles,
    dimStyleRef: doc.dimStyle,
    dimStylesRef: doc.dimStyles,
    settingsRef: doc.settings,
    annotativeScale,
  });
  if (sceneIndexLru.length > SCENE_INDEX_LRU_MAX) {
    sceneIndexLru.shift();
  }
  let leaves = 0;
  for (const slot of sceneIndexLru) leaves += slot.index.totalExpandedLeaves;
  while (sceneIndexLru.length > 1 && leaves > SCENE_INDEX_LRU_LEAF_BUDGET) {
    leaves -= sceneIndexLru.shift()!.index.totalExpandedLeaves;
  }
  return built;
}

export function makeEmptyBBox(): BBox {
  return emptyBBox();
}

const entityByIdCache = new WeakMap<
  CadDocument['entities'],
  { len: number; first: CadEntity | undefined; last: CadEntity | undefined; map: Map<string, CadEntity> }
>();

/** O(1) entity lookup by ID cached lazily per `doc.entities` array (matches `Array.prototype.find`: first match wins). */
export function getEntityById(doc: CadDocument, id: string): CadEntity | undefined {
  const entities = doc.entities;
  const len = entities.length;
  if (len === 0) return undefined;
  const first = entities[0];
  const last = entities[len - 1];
  let cached = entityByIdCache.get(entities);
  if (!cached || cached.len !== len || cached.first !== first || cached.last !== last) {
    const map = new Map<string, CadEntity>();
    for (let i = 0; i < len; i++) {
      const e = entities[i];
      if (!map.has(e.id)) map.set(e.id, e);
    }
    cached = { len, first, last, map };
    entityByIdCache.set(entities, cached);
  }
  return cached.map.get(id);
}
