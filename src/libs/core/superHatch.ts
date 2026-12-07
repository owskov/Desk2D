import { booleanLoops2D, Point2D, polygonBooleanArea } from '@geom/index';
import type { BlockDefinition, CadDocument, CadUnit, InsertEntity } from './types';
import { cloneEntity, createId, entityBBox } from './entityOps';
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

/** Block size (bounding box) in drawing units. */
export function superHatchItemSize(block: BlockDefinition, scale = 1): { width: number; height: number } {
  const b = computeBlockLocalBounds(block, 0, scale);
  return { width: b.width, height: b.height };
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

function segmentsIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const d1 = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
  const d2 = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
  const d3 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d4 = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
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

  // Item footprints (bounding boxes relative to each block's base point).
  const sizes = items.map((n) => computeBlockLocalBounds(blocks[n], 0, scale));
  const itemW = Math.max(...sizes.map((s) => s.width));
  const itemH = Math.max(...sizes.map((s) => s.height));
  const sx = Math.max(0, Number.isFinite(opts.spacingX) ? opts.spacingX : 0);
  const sy = Math.max(0, Number.isFinite(opts.spacingY) ? opts.spacingY : sx);
  const pitchX = opts.spacingMode === 'joint' ? itemW + sx : sx;
  const pitchY = opts.spacingMode === 'joint' ? itemH + sy : sy;
  const fillArea = polygonBooleanArea(validLoops);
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
  const estimate = Math.ceil(((maxX - minX) / pitchX + 2) * ((maxY - minY) / pitchY + 2));
  if (estimate > SUPERHATCH_MAX_ITEMS * 4) {
    return {
      inserts: [],
      stats: baseStats,
      error: `Too many items (about ${estimate}). Use a larger item or spacing (limit ${SUPERHATCH_MAX_ITEMS}).`,
    };
  }

  // Region edges (local) for fast whole/outside classification.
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
  const halfW = itemW / 2;
  const halfH = itemH / 2;
  const tileArea = itemW * itemH;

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
      const centre = { x: cx, y: cy };
      const pick =
        items.length === 1
          ? 0
          : opts.mix === 'random'
            ? Math.min(items.length - 1, Math.floor(rand() * items.length))
            : (((i + j) % items.length) + items.length) % items.length;
      const extraRot = randomRot ? rand() * Math.PI * 2 : 0;
      const centreIn = pointInLoops(centre, local);

      let kind: 'whole' | 'cut' | 'skip' = 'skip';
      let clipLocal: Point2D[][] = [];
      let pieceArea = tileArea;
      if (opts.edge === 'center') {
        kind = centreIn ? 'whole' : 'skip';
      } else {
        const rx0 = cx - halfW, rx1 = cx + halfW, ry0 = cy - halfH, ry1 = cy + halfH;
        const rect = [
          { x: rx0, y: ry0 }, { x: rx1, y: ry0 }, { x: rx1, y: ry1 }, { x: rx0, y: ry1 },
        ];
        let crosses = false;
        for (const e of edges) {
          if (e.maxX < rx0 || e.minX > rx1 || e.maxY < ry0 || e.minY > ry1) continue;
          // An edge endpoint strictly inside the tile, or a proper crossing of a tile side.
          const inA = e.a.x > rx0 && e.a.x < rx1 && e.a.y > ry0 && e.a.y < ry1;
          const inB = e.b.x > rx0 && e.b.x < rx1 && e.b.y > ry0 && e.b.y < ry1;
          if (inA || inB) { crosses = true; break; }
          for (let k = 0; k < 4; k++) {
            if (segmentsIntersect(e.a, e.b, rect[k], rect[(k + 1) % 4])) { crosses = true; break; }
          }
          if (crosses) break;
        }
        if (!crosses) {
          kind = centreIn ? 'whole' : 'skip';
        } else if (opts.edge === 'whole') {
          kind = 'skip';
        } else {
          const inter = booleanLoops2D([rect], local, 'intersect');
          const area = inter.reduce((s, l) => s + signedArea(l), 0);
          if (area <= tileArea * 1e-6) kind = 'skip';
          else if (area >= tileArea * (1 - 1e-6)) kind = 'whole';
          else {
            kind = 'cut';
            clipLocal = inter;
            pieceArea = area;
          }
        }
      }
      if (kind === 'skip') continue;

      const name = items[pick];
      const sz = sizes[pick];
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
        scaleX: scale,
        scaleY: scale,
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

export function getLastSuperHatchOptions(): SuperHatchOptions | null {
  return lastSuperHatchOptions;
}

export function getLastSuperHatchPendingDefs(): Record<string, BlockDefinition> {
  return lastSuperHatchPendingDefs;
}

export function setLastSuperHatchOptions(opts: SuperHatchOptions, pendingDefs: Record<string, BlockDefinition> = {}): void {
  lastSuperHatchOptions = { ...opts, items: [...opts.items] };
  lastSuperHatchPendingDefs = { ...pendingDefs };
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
