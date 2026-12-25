import type { CadDocument, InsertEntity } from './types';
import { getLayer } from './colors';
import { clipEntitiesToPolygon, explodeEntity, explodeInsertOneLevel, getVisibleBlockEntities } from './entityOps';

// count-blokke-i-blokke-01: the one count of blocks inside other blocks that COUNT, the parts list (BOM), their tables
// and the CSV all use, so they always give the same numbers.
//
// Rules (the same as drawing the block):
// - A block copy inside a block counts once per copy of the block that holds it, at every level.
// - Hidden is the same rule as for the objects in the drawing: a copy with visible = false or on a layer that is off or
//   frozen is not counted, and neither is anything inside it. Layer 0 inside a block means the layer of the block that
//   holds it. `includeHidden` counts them all.
// - A dynamic block counts only what its current visibility state shows.
// - Blocks inside an external reference belong to the other drawing and are not counted.
// - A ring (a block that contains itself through other blocks) is cut where it closes, as when it is drawn, and reported.
//
// Speed: the content of each block definition is worked out once per layer and visibility state, then reused for
// every copy, so a drawing with many copies of a deep block costs about as much as the definitions themselves.

/** One block copy inside a definition, with how many times it occurs there in all (all levels multiplied). */
export interface NestedBlockCopy {
  /** The insert as it is stored in the block definition that holds it. */
  readonly insert: InsertEntity;
  /** The layer it is drawn on (layer 0 resolved to the layer of the block that holds it). */
  readonly layer: string;
  readonly count: number;
}

export interface BlockTallyOptions {
  /** Count copies on layers that are off or frozen and copies set to hidden (default false). */
  includeHidden?: boolean;
}

interface Contents {
  readonly copies: readonly NestedBlockCopy[];
  /** Block names that occur anywhere inside (for the ring check when a stored result is reused). */
  readonly names: ReadonlySet<string>;
}

const EMPTY: Contents = { copies: [], names: new Set() };

export interface BlockTally {
  /** All block copies inside one copy of `insert` drawn on `layer` (all levels, multiplied). */
  contentsOf(insert: InsertEntity, layer?: string): readonly NestedBlockCopy[];
  /** Blocks that contain themselves through other blocks (the loop is not followed). */
  readonly rings: ReadonlySet<string>;
}

/** The shared count of blocks inside blocks for one document. Reuse one tally for all the copies in a count. */
export function createBlockTally(doc: CadDocument, opts: BlockTallyOptions = {}): BlockTally {
  const includeHidden = Boolean(opts.includeHidden);
  const layerShown = new Map<string, boolean>();
  const shown = (layer: string): boolean => {
    let v = layerShown.get(layer);
    if (v === undefined) {
      const l = getLayer(doc, layer);
      v = !l || (l.visible && !l.frozen);
      layerShown.set(layer, v);
    }
    return v;
  };
  const memo = new Map<string, Contents>();
  const stack: string[] = [];
  const onStack = new Map<string, number>();
  const rings = new Set<string>();
  // The lowest stack position a ring was cut at while working out the current definition.
  let cutAt = Infinity;

  const contents = (name: string, layer: string, state: string | undefined): Contents => {
    if (!Object.prototype.hasOwnProperty.call(doc.blocks, name)) return EMPTY;
    const block = doc.blocks[name];
    if (!block || !Array.isArray(block.entities)) return EMPTY;
    const key = `${name}\u0000${includeHidden ? '' : layer.toLowerCase()}\u0000${state ?? ''}`;
    const known = memo.get(key);
    // A stored result is only valid when none of the blocks around this one occur inside it (else that is a ring to cut).
    if (known && !stack.some((s) => known.names.has(s))) return known;

    const depth = stack.length;
    stack.push(name);
    onStack.set(name, depth);
    const outerCut = cutAt;
    cutAt = Infinity;
    const acc = new Map<InsertEntity, Map<string, number>>();
    const names = new Set<string>();
    const add = (insert: InsertEntity, onLayer: string, n: number) => {
      let byLayer = acc.get(insert);
      if (!byLayer) { byLayer = new Map(); acc.set(insert, byLayer); }
      byLayer.set(onLayer, (byLayer.get(onLayer) ?? 0) + n);
      names.add(insert.blockName);
    };
    for (const child of getVisibleBlockEntities(block, { dynamicValues: state === undefined ? undefined : { visibilityState: state } })) {
      if (child.type !== 'insert') continue;
      const childLayer = child.layer === '0' ? layer : child.layer;
      if (!includeHidden && (child.visible === false || !shown(childLayer))) continue;
      const ringAt = onStack.get(child.blockName);
      if (ringAt !== undefined) {
        // Drawn the same way: a block inside itself is not drawn again.
        rings.add(child.blockName);
        cutAt = Math.min(cutAt, ringAt);
        continue;
      }
      add(child, childLayer, 1);
      for (const sub of contents(child.blockName, childLayer, child.dynamicValues?.visibilityState).copies) add(sub.insert, sub.layer, sub.count);
    }
    stack.pop();
    onStack.delete(name);
    const copies: NestedBlockCopy[] = [];
    for (const [insert, byLayer] of acc) for (const [onLayer, count] of byLayer) copies.push({ insert, layer: onLayer, count });
    const result: Contents = { copies, names };
    // Cut against a block further out: the result depends on where it was reached from, so it is not stored.
    if (cutAt >= depth) memo.set(key, result);
    cutAt = Math.min(outerCut, cutAt);
    return result;
  };

  return {
    contentsOf: (insert, layer = insert.layer) => {
      cutAt = Infinity;
      const copies = contents(insert.blockName, layer, insert.dynamicValues?.visibilityState).copies;
      return copies;
    },
    rings,
  };
}

/** COUNT's numbers for one block name. */
export interface BlockCountRow {
  name: string;
  /** Copies placed directly in the drawing (or the selection). */
  loose: number;
  /** Copies inside other blocks. */
  nested: number;
  looseIds: string[];
  /** The objects in the drawing that hold the nested copies (what a click can select). */
  hostIds: string[];
  /** Names of the blocks in the drawing that hold them. */
  hostNames: string[];
}

/**
 * Count the copies of each block among `inserts` (the visible block copies in the drawing or the selection) and
 * inside them. Copies of the same block on the same layer share one lookup, so this is fast on large drawings.
 */
export function countBlocksWithNested(
  doc: CadDocument,
  inserts: readonly InsertEntity[],
  opts: BlockTallyOptions = {},
): { rows: Map<string, BlockCountRow>; rings: string[] } {
  const tally = createBlockTally(doc, opts);
  const rows = new Map<string, BlockCountRow>();
  const row = (name: string): BlockCountRow => {
    let r = rows.get(name);
    if (!r) { r = { name, loose: 0, nested: 0, looseIds: [], hostIds: [], hostNames: [] }; rows.set(name, r); }
    return r;
  };
  const groups = new Map<string, InsertEntity[]>();
  const clipped: InsertEntity[] = [];
  for (const e of inserts) {
    const r = row(e.blockName);
    r.loose++;
    r.looseIds.push(e.id);
    if (e.clipPolygon && e.clipPolygon.length >= 3) {
      clipped.push(e);
      continue;
    }
    const key = `${e.blockName}\u0000${e.layer}\u0000${e.dynamicValues?.visibilityState ?? ''}`;
    const list = groups.get(key);
    if (list) list.push(e); else groups.set(key, [e]);
  }
  const hostSeen = new Map<BlockCountRow, Set<string>>();
  for (const list of groups.values()) {
    const first = list[0];
    const perName = new Map<string, number>();
    for (const c of tally.contentsOf(first)) perName.set(c.insert.blockName, (perName.get(c.insert.blockName) ?? 0) + c.count);
    for (const [name, n] of perName) {
      const r = row(name);
      r.nested += n * list.length;
      let seen = hostSeen.get(r);
      if (!seen) { seen = new Set(); hostSeen.set(r, seen); }
      for (const host of list) if (!seen.has(host.id)) { seen.add(host.id); r.hostIds.push(host.id); }
      if (!r.hostNames.includes(first.blockName)) r.hostNames.push(first.blockName);
    }
  }
  // blok-beskaering-01: a clipped copy holds only the copies its clip leaves (partly) visible.
  for (const host of clipped) {
    for (const [name, n] of clippedContents(doc, host, opts)) {
      const r = row(name);
      r.nested += n;
      if (!r.hostIds.includes(host.id)) r.hostIds.push(host.id);
      if (!r.hostNames.includes(host.blockName)) r.hostNames.push(host.blockName);
    }
  }
  return { rows, rings: [...tally.rings].sort() };
}

/** The block copies inside a clipped copy, at all levels, that its clip leaves (partly) visible, by block name. */
function clippedContents(doc: CadDocument, host: InsertEntity, opts: BlockTallyOptions): Map<string, number> {
  const clip = host.clipPolygon!;
  const out = new Map<string, number>();
  const shown = (e: InsertEntity) => {
    if (opts.includeHidden) return true;
    const l = getLayer(doc, e.layer);
    return e.visible !== false && (!l || (l.visible && !l.frozen));
  };
  const walk = (ins: InsertEntity, stack: readonly string[]) => {
    if (stack.length > 32) return;
    // The copies inside, placed in the drawing (one level), without the clip: the clip is tested per copy.
    const { clipPolygon: _c, ...whole } = ins;
    for (const e of explodeInsertOneLevel(whole as InsertEntity, doc).entities) {
      if (e.type !== 'insert' || !shown(e) || stack.includes(e.blockName)) continue;
      if (clipEntitiesToPolygon(explodeEntity(e, doc) ?? [], clip, doc).length === 0) continue;
      out.set(e.blockName, (out.get(e.blockName) ?? 0) + 1);
      walk(e, [...stack, e.blockName]);
    }
  };
  walk(host, [host.blockName]);
  return out;
}
