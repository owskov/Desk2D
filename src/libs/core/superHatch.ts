import { booleanLoops2D, fillLoopsArea, Point2D, polygonBooleanArea } from '@geom/index';
import type { BlockDefinition, CadDocument, CadEntity, CadUnit, InsertEntity } from './types';
import { cloneEntity, createId, entityBBox, exactFillLoopTags, fillExactTags, resolveInsertEntities, scaleEntity } from './entityOps';
import { pointInLoops } from './fillArea';
import { computeBlockLocalBounds } from './v4SymbolLibrary';

/**
 * SUPERHATCH — fill a closed area (holes respected) with copies of one or more items (blocks):
 * tiles, paving stones, plants in a bed, parts on a sheet.
 *
 * - Spacing is either a JOINT (gap between items) or CENTRE-TO-CENTRE distance, in drawing units.
 * - Patterns: grid, running bond (½ offset rows) and third bond (⅓ offset rows), rotated by `angleDeg`.
 * - Edge handling: cut items at the edge (tiles), only whole items, or every item whose centre
 *   is inside (plants).
 * - Mixed items alternate or are picked at random (seeded, so a preview equals the result).
 * - The result reports counts and areas so it can be used as a material list.
 */
export type SuperHatchPattern = 'grid' | 'running' | 'third';
export type SuperHatchSpacingMode = 'joint' | 'center';
export type SuperHatchEdge = 'cut' | 'whole' | 'center';
export type SuperHatchMix = 'alternate' | 'random';
export type SuperHatchAlign = 'corner' | 'center';

export interface SuperHatchOptions {
  /** Block names (≥ 1). Several names = mixed items. */
  items: string[];
  mix: SuperHatchMix;
  spacingMode: SuperHatchSpacingMode;
  /** Joint width (gap) or centre-to-centre distance along the rows, drawing units. */
  spacingX: number;
  /** Same across rows. */
  spacingY: number;
  pattern: SuperHatchPattern;
  /** Pattern rotation in degrees (rotates rows and items together, e.g. 45 for diagonal laying). */
  angleDeg: number;
  edge: SuperHatchEdge;
  align: SuperHatchAlign;
  /** Uniform item scale (default 1). */
  scale?: number;
  /**
   * Extra scale per item name, e.g. library symbols (drawn in mm) shown at true size in a
   * cm/m/inch drawing. Multiplies `scale`.
   */
  itemScales?: Record<string, number>;
  /** Random rotation of each item (plants); ignored for cut edges. */
  randomRotation?: boolean;
  seed?: number;
  layer?: string;
  groupId?: string;
}

export const DEFAULT_SUPERHATCH_OPTIONS: Omit<SuperHatchOptions, 'items'> = {
  mix: 'alternate',
  spacingMode: 'joint',
  spacingX: 0,
  spacingY: 0,
  pattern: 'grid',
  angleDeg: 0,
  edge: 'cut',
  align: 'corner',
  scale: 1,
  randomRotation: false,
  seed: 1,
};

export interface SuperHatchItemStats {
  name: string;
  whole: number;
  cut: number;
}

export interface SuperHatchStats {
  /** Physical items needed (whole + cut). */
  total: number;
  whole: number;
  cut: number;
  perItem: SuperHatchItemStats[];
  /** Filled area (outer minus holes), drawing units². */
  fillArea: number;
  /** Area actually covered by items (after cutting), drawing units². */
  coveredArea: number;
  itemWidth: number;
  itemHeight: number;
  pitchX: number;
  pitchY: number;
}

export interface SuperHatchResult {
  inserts: InsertEntity[];
  stats: SuperHatchStats;
  error?: string;
}

/** Hard cap so a tiny item in a huge area never freezes the app. */
export const SUPERHATCH_MAX_ITEMS = 20000;

let lastSuperHatchWorkSteps = 0;

/** Deterministic work-step count from the most recent `computeSuperHatch` call (cell/edge/boolean operations). */
export function getLastSuperHatchWorkSteps(): number {
  return lastSuperHatchWorkSteps;
}

/** Grid cells the layout scan visits for an area of w × h (includes the item overhang at every side). */
export function superHatchCellEstimate(w: number, h: number, itemW: number, itemH: number, pitchX: number, pitchY: number): number {
  if (!(pitchX > 0) || !(pitchY > 0)) return Infinity;
  return Math.ceil(((w + itemW) / pitchX + 4) * ((h + itemH) / pitchY + 3));
}

export interface ItemBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

/**
 * Item footprint relative to its insertion point, in drawing units. Resolves nested blocks and every
 * entity type (regions, hatches, inserts …) through the normal insert pipeline, so the size shown in
 * the dialog and used for spacing is the true size.
 */
export function superHatchItemBounds(
  doc: CadDocument,
  blocks: Readonly<Record<string, BlockDefinition>>,
  name: string,
  scale = 1,
): ItemBounds {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const block = blocks[name];
  if (!block) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  const view: CadDocument = blocks === doc.blocks ? doc : { ...doc, blocks: { ...doc.blocks, ...blocks } };
  const probe = {
    id: '__sh_probe__', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    blockName: name, position: { x: 0, y: 0 }, scaleX: s, scaleY: s, rotation: 0,
  } as InsertEntity;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const ch of resolveInsertEntities(probe, view) as CadEntity[]) {
    const b = entityBBox(ch, view, 0, true);
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX) || maxX - minX <= 0 || maxY - minY <= 0) {
    const f = computeBlockLocalBounds(block, 0, s);
    return { minX: f.minX, minY: f.minY, maxX: f.maxX, maxY: f.maxY, width: f.width, height: f.height };
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** The item's geometry with nested blocks resolved, relative to its insertion point (for thumbnails). */
export function resolveSuperHatchItemGeometry(
  doc: CadDocument,
  blocks: Readonly<Record<string, BlockDefinition>>,
  name: string,
): CadEntity[] {
  if (!blocks[name]) return [];
  const view: CadDocument = blocks === doc.blocks ? doc : { ...doc, blocks: { ...doc.blocks, ...blocks } };
  const base = blocks[name].basePoint ?? { x: 0, y: 0 };
  const probe = {
    id: '__sh_probe__', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    blockName: name, position: { x: base.x, y: base.y }, scaleX: 1, scaleY: 1, rotation: 0,
  } as InsertEntity;
  return resolveInsertEntities(probe, view) as CadEntity[];
}

/** Block size (bounding box) in drawing units. */
export function superHatchItemSize(
  doc: CadDocument,
  blocks: Readonly<Record<string, BlockDefinition>>,
  name: string,
  scale = 1,
): { width: number; height: number } {
  const b = superHatchItemBounds(doc, blocks, name, scale);
  return { width: b.width, height: b.height };
}

/** Scale that shows a library symbol (drawn in millimetres) at true size in a drawing with `units`. */
export function libraryItemScale(units: CadUnit | undefined): number {
  switch (units) {
    case 'cm': return 0.1;
    case 'm': return 0.001;
    case 'in': return 1 / 25.4;
    case 'ft': return 1 / 304.8;
    default: return 1;
  }
}

function signedArea(loop: readonly Point2D[]): number {
  let s = 0;
  const ox = loop[0]?.x ?? 0;
  const oy = loop[0]?.y ?? 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    s += (loop[j].x - ox) * (loop[i].y - oy) - (loop[i].x - ox) * (loop[j].y - oy);
  }
  return s * 0.5;
}

/**
 * True when segment a→b touches the CLOSED box [x0,x1]×[y0,y1] (Liang–Barsky clip).
 * Touching a side or a corner counts: such tiles are then measured exactly, never guessed.
 */
function segmentTouchesBox(a: Point2D, b: Point2D, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const p = [-dx, dx, -dy, dy];
  const q = [a.x - x0, x1 - a.x, a.y - y0, y1 - a.y];
  for (let k = 0; k < 4; k++) {
    if (Math.abs(p[k]) < 1e-12) {
      if (q[k] < -1e-9) return false;
    } else {
      const r = q[k] / p[k];
      if (p[k] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1 + 1e-12;
}

/** Merge an outer loop and its holes into one "keyhole" polygon (zero-width bridges), usable as a single clip polygon. */
export function keyholeMerge(outer: readonly Point2D[], holes: readonly (readonly Point2D[])[]): Point2D[] {
  let ring = outer.map((p) => ({ x: p.x, y: p.y }));
  for (const hole of holes) {
    if (hole.length < 3) continue;
    let best = { oi: 0, hi: 0, d: Infinity };
    for (let hi = 0; hi < hole.length; hi++) {
      for (let oi = 0; oi < ring.length; oi++) {
        const dx = ring[oi].x - hole[hi].x;
        const dy = ring[oi].y - hole[hi].y;
        const d = dx * dx + dy * dy;
        if (d < best.d) best = { oi, hi, d };
      }
    }
    const holeSeq: Point2D[] = [];
    for (let k = 0; k <= hole.length; k++) {
      const p = hole[(best.hi + k) % hole.length];
      holeSeq.push({ x: p.x, y: p.y });
    }
    const bridge = { x: ring[best.oi].x, y: ring[best.oi].y };
    ring = [...ring.slice(0, best.oi + 1), ...holeSeq, bridge, ...ring.slice(best.oi + 1)];
  }
  return ring;
}

/** Split Boolean output (CCW outers each followed by their CW holes) into outer+holes groups. */
function groupLoops(loops: readonly Point2D[][]): { outer: Point2D[]; holes: Point2D[][] }[] {
  const groups: { outer: Point2D[]; holes: Point2D[][] }[] = [];
  for (const l of loops) {
    if (l.length < 3) continue;
    if (signedArea(l) >= 0 || groups.length === 0) groups.push({ outer: l, holes: [] });
    else groups[groups.length - 1].holes.push(l);
  }
  return groups;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Compute the SuperHatch layout for `loops` (outer + hole loops, even-odd).
 * `blocks` resolves item names (drawing blocks plus not-yet-registered library symbols).
 */
export function computeSuperHatch(
  doc: CadDocument,
  loops: readonly Point2D[][],
  options: SuperHatchOptions,
  blocks: Readonly<Record<string, BlockDefinition>> = doc.blocks,
): SuperHatchResult {
  const opts = { ...DEFAULT_SUPERHATCH_OPTIONS, ...options };
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const emptyStats: SuperHatchStats = {
    total: 0, whole: 0, cut: 0, perItem: [], fillArea: 0, coveredArea: 0, itemWidth: 0, itemHeight: 0, pitchX: 0, pitchY: 0,
  };
  const validLoops = loops.filter((l) => l.length >= 3);
  const items = opts.items.filter((n) => Boolean(blocks[n]));
  if (validLoops.length === 0) return { inserts: [], stats: emptyStats, error: 'No closed area to fill.' };
  if (items.length === 0) return { inserts: [], stats: emptyStats, error: 'Choose at least one item to fill with.' };

  // Item footprints (bounding boxes relative to the insertion point), per item scale.
  const itemScale = items.map((n) => {
    const extra = opts.itemScales?.[n];
    return scale * (extra && extra > 0 && Number.isFinite(extra) ? extra : 1);
  });
  const sizes = items.map((n, k) => superHatchItemBounds(doc, blocks, n, itemScale[k]));
  if (sizes.some((sz) => !(sz.width > 0) || !(sz.height > 0))) {
    return { inserts: [], stats: emptyStats, error: 'The chosen item has no size (empty block).' };
  }
  const itemW = Math.max(...sizes.map((s) => s.width));
  const itemH = Math.max(...sizes.map((s) => s.height));
  const sx = Math.max(0, Number.isFinite(opts.spacingX) ? opts.spacingX : 0);
  const sy = Math.max(0, Number.isFinite(opts.spacingY) ? opts.spacingY : sx);
  const pitchX = opts.spacingMode === 'joint' ? itemW + sx : sx;
  const pitchY = opts.spacingMode === 'joint' ? itemH + sy : sy;
  // Loops that sample a curve (closed polyline with arcs, circle, a tagged fill) count exactly (area-polylinjebuer-01).
  const exactTags = exactFillLoopTags(doc, validLoops, undefined, fillExactTags(doc.entities));
  const fillArea = exactTags ? fillLoopsArea(validLoops, exactTags) : polygonBooleanArea(validLoops);
  const baseStats = { ...emptyStats, fillArea, itemWidth: itemW, itemHeight: itemH, pitchX, pitchY };
  if (!(pitchX > 1e-9) || !(pitchY > 1e-9)) {
    return { inserts: [], stats: baseStats, error: 'Centre-to-centre spacing must be greater than 0.' };
  }

  // Work in the pattern frame (rotated by -angle about the area's bbox centre).
  const theta = ((opts.angleDeg || 0) * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  let wMinX = Infinity, wMinY = Infinity, wMaxX = -Infinity, wMaxY = -Infinity;
  for (const l of validLoops) for (const p of l) {
    if (p.x < wMinX) wMinX = p.x;
    if (p.y < wMinY) wMinY = p.y;
    if (p.x > wMaxX) wMaxX = p.x;
    if (p.y > wMaxY) wMaxY = p.y;
  }
  const pivot = { x: (wMinX + wMaxX) / 2, y: (wMinY + wMaxY) / 2 };
  const toLocal = (p: Point2D): Point2D => {
    const dx = p.x - pivot.x;
    const dy = p.y - pivot.y;
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
  };
  const toWorld = (p: Point2D): Point2D => ({
    x: pivot.x + p.x * cos - p.y * sin,
    y: pivot.y + p.x * sin + p.y * cos,
  });
  const local = validLoops.map((l) => l.map(toLocal));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of local) for (const p of l) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const estimate = superHatchCellEstimate(maxX - minX, maxY - minY, itemW, itemH, pitchX, pitchY);
  if (estimate > SUPERHATCH_MAX_ITEMS * 4) {
    return {
      inserts: [],
      stats: baseStats,
      error: `Too many items (about ${estimate}). Use a larger item or spacing (limit ${SUPERHATCH_MAX_ITEMS}).`,
    };
  }

  // Loop bounding boxes: a tile is only intersected with the loops whose box it overlaps (a loop whose box
  // misses the tile can neither cut it nor contain it), which keeps many-hole areas fast.
  const loopBoxes = local.map((l) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of l) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
    return { x0, y0, x1, y1 };
  });
  // Region edges (local) for fast whole/outside classification; every tile an edge touches is measured exactly.
  const edges: { a: Point2D; b: Point2D; minX: number; maxX: number; minY: number; maxY: number }[] = [];
  for (const l of local) {
    for (let i = 0; i < l.length; i++) {
      const a = l[i];
      const b = l[(i + 1) % l.length];
      edges.push({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
    }
  }

  const rowShift = opts.pattern === 'running' ? 0.5 : opts.pattern === 'third' ? 1 / 3 : 0;
  // Grid origin: first cell starts at the area's lower-left corner, or a cell is centred on the area.
  const cx0 = opts.align === 'center' ? (minX + maxX) / 2 : minX + itemW / 2;
  const cy0 = opts.align === 'center' ? (minY + maxY) / 2 : minY + itemH / 2;
  const jStart = Math.floor((minY - itemH / 2 - cy0) / pitchY) - 1;
  const jEnd = Math.ceil((maxY + itemH / 2 - cy0) / pitchY) + 1;

  const rand = mulberry32(opts.seed ?? 1);
  const randomRot = Boolean(opts.randomRotation) && opts.edge !== 'cut';
  const perItem = new Map<string, SuperHatchItemStats>(items.map((n) => [n, { name: n, whole: 0, cut: 0 }]));
  const inserts: InsertEntity[] = [];
  const layer = opts.layer ?? doc.currentLayer ?? '0';
  const groupId = opts.groupId;
  let whole = 0;
  let cut = 0;
  let covered = 0;
  let workSteps = 0;
  const halfW = itemW / 2;
  const halfH = itemH / 2;

  for (let j = jStart; j <= jEnd; j++) {
    const cy = cy0 + j * pitchY;
    if (cy + halfH < minY || cy - halfH > maxY) continue;
    let shift = (((j * rowShift) % 1) + 1) % 1;
    if (shift > 1 - 1e-9) shift = 0;
    const offX = shift * pitchX;
    const iStart = Math.floor((minX - halfW - (cx0 + offX)) / pitchX) - 1;
    const iEnd = Math.ceil((maxX + halfW - (cx0 + offX)) / pitchX) + 1;
    for (let i = iStart; i <= iEnd; i++) {
      const cx = cx0 + offX + i * pitchX;
      if (cx + halfW < minX || cx - halfW > maxX) continue;
      workSteps++;
      const centre = { x: cx, y: cy };
      const pick =
        items.length === 1
          ? 0
          : opts.mix === 'random'
            ? Math.min(items.length - 1, Math.floor(rand() * items.length))
            : (((i + j) % items.length) + items.length) % items.length;
      const extraRot = randomRot ? rand() * Math.PI * 2 : 0;
      const centreIn = pointInLoops(centre, local);
      const sz = sizes[pick];
      // Classify by the chosen item's own footprint (not the grid cell). A randomly rotated item
      // is judged by its circumscribed square so it can never stick out.
      const r = extraRot ? Math.hypot(sz.width, sz.height) / 2 : 0;
      const hw = extraRot ? r : sz.width / 2;
      const hh = extraRot ? r : sz.height / 2;
      const tileArea = sz.width * sz.height;

      let kind: 'whole' | 'cut' | 'skip' = 'skip';
      let clipLocal: Point2D[][] = [];
      let pieceArea = tileArea;
      if (opts.edge === 'center') {
        kind = centreIn ? 'whole' : 'skip';
      } else {
        const rx0 = cx - hw, rx1 = cx + hw, ry0 = cy - hh, ry1 = cy + hh;
        let touches = false;
        for (const e of edges) {
          workSteps++;
          if (e.maxX < rx0 || e.minX > rx1 || e.maxY < ry0 || e.minY > ry1) continue;
          if (segmentTouchesBox(e.a, e.b, rx0, ry0, rx1, ry1)) { touches = true; break; }
        }
        if (!touches) {
          kind = centreIn ? 'whole' : 'skip';
        } else {
          const rect = [{ x: rx0, y: ry0 }, { x: rx1, y: ry0 }, { x: rx1, y: ry1 }, { x: rx0, y: ry1 }];
          const boxArea = (rx1 - rx0) * (ry1 - ry0);
          const near = local.filter((_, k) => {
            const bb = loopBoxes[k];
            return !(bb.x1 < rx0 || bb.x0 > rx1 || bb.y1 < ry0 || bb.y0 > ry1);
          });
          for (const nl of near) workSteps += nl.length * 4;
          const inter = booleanLoops2D([rect], near, 'intersect');
          const area = inter.reduce((acc, l) => acc + signedArea(l), 0);
          if (area >= boxArea * (1 - 1e-6)) kind = 'whole';
          else if (opts.edge === 'whole' || area <= boxArea * 1e-6) kind = 'skip';
          else {
            kind = 'cut';
            clipLocal = inter;
            pieceArea = area;
          }
        }
      }
      if (kind === 'skip') continue;

      const name = items[pick];
      const rotation = theta + extraRot;
      const rc = Math.cos(rotation);
      const rs = Math.sin(rotation);
      // Place the item's bbox centre on the cell centre.
      const bcx = (sz.minX + sz.maxX) / 2;
      const bcy = (sz.minY + sz.maxY) / 2;
      const wc = toWorld(centre);
      const position = { x: wc.x - (bcx * rc - bcy * rs), y: wc.y - (bcx * rs + bcy * rc) };
      const base: InsertEntity = {
        id: createId(),
        type: 'insert',
        layer,
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        visible: true,
        ...(groupId ? { groupId } : {}),
        blockName: name,
        position,
        scaleX: itemScale[pick],
        scaleY: itemScale[pick],
        rotation,
      };
      const stats = perItem.get(name)!;
      if (kind === 'whole') {
        inserts.push(base);
        whole++;
        stats.whole++;
        covered += tileArea;
      } else {
        const groups = groupLoops(clipLocal);
        groups.forEach((g, gi) => {
          const clip = keyholeMerge(g.outer, g.holes).map(toWorld);
          inserts.push({ ...base, id: gi === 0 ? base.id : createId(), clipPolygon: clip });
        });
        cut++;
        stats.cut++;
        covered += pieceArea;
      }
      if (whole + cut > SUPERHATCH_MAX_ITEMS) {
        return {
          inserts: [],
          stats: baseStats,
          error: `Too many items (more than ${SUPERHATCH_MAX_ITEMS}). Use a larger item or spacing.`,
        };
      }
    }
  }

  lastSuperHatchWorkSteps = workSteps;
  return {
    inserts,
    stats: {
      ...baseStats,
      total: whole + cut,
      whole,
      cut,
      perItem: items.map((n) => perItem.get(n)!).filter((s, idx, arr) => arr.findIndex((o) => o.name === s.name) === idx),
      coveredArea: covered,
    },
  };
}

/** Cells a layout of `loops` would visit (cheap: bounding boxes only) — used to budget live previews. */
export function superHatchWorkEstimate(
  doc: CadDocument,
  loops: readonly Point2D[][],
  options: SuperHatchOptions,
  blocks: Readonly<Record<string, BlockDefinition>> = doc.blocks,
): number {
  const opts = { ...DEFAULT_SUPERHATCH_OPTIONS, ...options };
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  let w = 0, h = 0;
  for (const n of opts.items) {
    if (!blocks[n]) continue;
    const b = superHatchItemBounds(doc, blocks, n, scale);
    w = Math.max(w, b.width);
    h = Math.max(h, b.height);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (const p of l) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  // A rotated pattern needs the diagonal of the box in both directions.
  const diag = Math.hypot(x1 - x0, y1 - y0);
  const rotated = (opts.angleDeg || 0) % 90 !== 0;
  const spanX = rotated ? diag : x1 - x0;
  const spanY = rotated ? diag : y1 - y0;
  const sx = Math.max(0, opts.spacingX || 0);
  const sy = Math.max(0, opts.spacingY ?? sx);
  const px = opts.spacingMode === 'joint' ? w + sx : sx;
  const py = opts.spacingMode === 'joint' ? h + sy : sy;
  return superHatchCellEstimate(spanX, spanY, w, h, px, py);
}

/** Layout for several separate areas at once (sum of the per-area results). */
export function computeSuperHatchAreas(
  doc: CadDocument,
  areas: readonly Point2D[][][],
  options: SuperHatchOptions,
  blocks: Readonly<Record<string, BlockDefinition>> = doc.blocks,
): SuperHatchResult {
  let merged: SuperHatchResult | null = null;
  for (const loops of areas) {
    const res = computeSuperHatch(doc, loops, options, blocks);
    if (res.error) return res;
    if (!merged) {
      merged = { inserts: [...res.inserts], stats: { ...res.stats, perItem: res.stats.perItem.map((p) => ({ ...p })) } };
      continue;
    }
    const st = merged.stats;
    if (st.total + res.stats.total > SUPERHATCH_MAX_ITEMS) {
      return { inserts: [], stats: st, error: `Too many items (more than ${SUPERHATCH_MAX_ITEMS}). Use a larger item or spacing.` };
    }
    merged.inserts.push(...res.inserts);
    st.total += res.stats.total;
    st.whole += res.stats.whole;
    st.cut += res.stats.cut;
    st.fillArea += res.stats.fillArea;
    st.coveredArea += res.stats.coveredArea;
    res.stats.perItem.forEach((p) => {
      const m = st.perItem.find((q) => q.name === p.name);
      if (m) { m.whole += p.whole; m.cut += p.cut; } else st.perItem.push({ ...p });
    });
  }
  return merged ?? computeSuperHatch(doc, [], options, blocks);
}

const AREA_UNITS: Record<CadUnit, { factor: number; label: string }> = {
  mm: { factor: 1e-6, label: 'm²' },
  cm: { factor: 1e-4, label: 'm²' },
  m: { factor: 1, label: 'm²' },
  in: { factor: 1 / 144, label: 'ft²' },
  ft: { factor: 1, label: 'ft²' },
};

/** Area in drawing units² formatted as m² (metric) or ft² (imperial). */
export function formatFillArea(area: number, units: CadUnit): string {
  const u = AREA_UNITS[units] ?? AREA_UNITS.mm;
  const v = area * u.factor;
  return `${v >= 100 ? v.toFixed(1) : v.toFixed(2)} ${u.label}`;
}

/** One-line material list, e.g. "112 × FLISE (96 whole + 16 cut) · area 16.50 m² · covered 15.90 m²". */
export function formatSuperHatchSummary(stats: SuperHatchStats, units: CadUnit): string {
  const items = stats.perItem
    .filter((s) => s.whole + s.cut > 0)
    .map((s) => `${s.whole + s.cut} × ${s.name} (${s.whole} whole + ${s.cut} cut)`)
    .join(', ');
  return `${items || '0 items'} · area ${formatFillArea(stats.fillArea, units)} · covered ${formatFillArea(stats.coveredArea, units)}`;
}

/** Tab-separated material list for spreadsheets. */
export function superHatchMaterialListTsv(stats: SuperHatchStats, units: CadUnit): string {
  const rows = ['Item\tWhole\tCut\tTotal'];
  for (const s of stats.perItem) rows.push(`${s.name}\t${s.whole}\t${s.cut}\t${s.whole + s.cut}`);
  rows.push(`Total\t${stats.whole}\t${stats.cut}\t${stats.total}`);
  rows.push(`Area\t${formatFillArea(stats.fillArea, units)}`);
  rows.push(`Covered\t${formatFillArea(stats.coveredArea, units)}`);
  return rows.join('\n');
}

// Session memory of the last used SuperHatch settings so a repeat fill is one click.
let lastSuperHatchOptions: SuperHatchOptions | null = null;
let lastSuperHatchPendingDefs: Record<string, BlockDefinition> = {};
let lastSuperHatchPendingUnits: CadUnit | undefined;

export function getLastSuperHatchOptions(): SuperHatchOptions | null {
  return lastSuperHatchOptions;
}

/** Library items chosen last time — only for a drawing in the same units (they are scaled to them). */
export function getLastSuperHatchPendingDefs(units?: CadUnit): Record<string, BlockDefinition> {
  return units === undefined || units === lastSuperHatchPendingUnits ? lastSuperHatchPendingDefs : {};
}

export function setLastSuperHatchOptions(
  opts: SuperHatchOptions,
  pendingDefs: Record<string, BlockDefinition> = {},
  units?: CadUnit,
): void {
  lastSuperHatchOptions = { ...opts, items: [...opts.items] };
  lastSuperHatchPendingDefs = { ...pendingDefs };
  lastSuperHatchPendingUnits = units;
}

/** Register library symbol definitions that are used by `items` but not yet in the drawing. */
export function registerSuperHatchBlocks(
  doc: CadDocument,
  items: readonly string[],
  pendingDefs: Readonly<Record<string, BlockDefinition>>,
): CadDocument {
  let blocks = doc.blocks;
  for (const name of items) {
    if (blocks[name] || !pendingDefs[name]) continue;
    if (blocks === doc.blocks) blocks = { ...doc.blocks };
    blocks[name] = structuredCloneBlock(pendingDefs[name]);
  }
  return blocks === doc.blocks ? doc : { ...doc, blocks };
}

function structuredCloneBlock(def: BlockDefinition): BlockDefinition {
  return typeof structuredClone === 'function' ? structuredClone(def) : (JSON.parse(JSON.stringify(def)) as BlockDefinition);
}

/**
 * A library symbol (drawn in millimetres) as a block at true size in this drawing's units, so a 600 mm
 * plant is 60 cm in a cm drawing and 0.6 m in a metre drawing — also when picked again later from
 * "Blocks in drawing".
 */
const libraryUnitCache = new WeakMap<BlockDefinition, Map<string, BlockDefinition>>();
export function libraryItemForUnits(def: BlockDefinition, units: CadUnit | undefined): BlockDefinition {
  const f = libraryItemScale(units);
  if (f === 1) return def;
  // Same object for the same symbol + unit, so the dialog's card cache keeps hitting while typing.
  let perUnit = libraryUnitCache.get(def);
  if (!perUnit) {
    perUnit = new Map();
    libraryUnitCache.set(def, perUnit);
  }
  const hit = perUnit.get(String(units));
  if (hit) return hit;
  const o = { x: 0, y: 0 };
  const scaled: BlockDefinition = {
    ...def,
    // Own name per unit: the normal symbol library keeps "NAME" in mm and scales the insert instead,
    // so the two never overwrite each other's definition.
    name: `${def.name}_${String(units).toUpperCase()}`,
    basePoint: { x: (def.basePoint?.x ?? 0) * f, y: (def.basePoint?.y ?? 0) * f },
    entities: def.entities.map((e) => scaleEntity(e, o, f)),
  };
  perUnit.set(String(units), scaled);
  return scaled;
}

const libraryRenameCache = new WeakMap<BlockDefinition, Map<string, BlockDefinition>>();

/**
 * The library item as it will live in this drawing: its own name, unless the drawing already has a
 * DIFFERENT block with that name (a user block called "FURN-PLANT") — then a free "NAME_LIB", "NAME_LIB2", …
 * so the card, the material list and the inserts all use the library geometry. A block that already holds
 * this library item (inserted earlier) is reused under its name.
 */
export function libraryItemInDrawing(blocks: Readonly<Record<string, BlockDefinition>>, def: BlockDefinition): BlockDefinition {
  const same = (b: BlockDefinition | undefined) =>
    !!b &&
    (b === def ||
      ((b.basePoint?.x ?? 0) === (def.basePoint?.x ?? 0) &&
        (b.basePoint?.y ?? 0) === (def.basePoint?.y ?? 0) &&
        JSON.stringify(b.entities) === JSON.stringify(def.entities)));
  if (!blocks[def.name] || same(blocks[def.name])) return def;
  for (let k = 1; ; k++) {
    const name = `${def.name}_LIB${k > 1 ? k : ''}`;
    if (blocks[name] && !same(blocks[name])) continue;
    let per = libraryRenameCache.get(def);
    if (!per) {
      per = new Map();
      libraryRenameCache.set(def, per);
    }
    let renamed = per.get(name);
    if (!renamed) {
      renamed = { ...def, name };
      per.set(name, renamed);
    }
    return renamed;
  }
}

/** Next free block name like "SH_ITEM_3" for an item made from selected geometry. */
export function nextSuperHatchItemName(doc: CadDocument): string {
  let n = 1;
  while (doc.blocks[`SH_ITEM_${n}`]) n++;
  return `SH_ITEM_${n}`;
}

/**
 * Turn picked geometry into a SuperHatch item block (base point = bounding-box centre).
 * The originals are left untouched.
 */
export function makeSuperHatchItemBlock(
  doc: CadDocument,
  ids: Iterable<string>,
): { name: string; def: BlockDefinition; width: number; height: number; count: number } | null {
  const idSet = new Set(ids);
  const picked = doc.entities.filter((e) => idSet.has(e.id) && e.type !== 'xref');
  if (picked.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of picked) {
    const b = entityBBox(e, doc);
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX)) return null;
  const name = nextSuperHatchItemName(doc);
  const def: BlockDefinition = {
    name,
    basePoint: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    description: 'SuperHatch item made from selected geometry',
    entities: picked.map((e) => ({ ...cloneEntity(e, true), groupId: undefined })),
  };
  return { name, def, width: maxX - minX, height: maxY - minY, count: picked.length };
}
