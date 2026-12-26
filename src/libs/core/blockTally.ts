import { matApply, type Matrix2D, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity, InsertEntity } from './types';
import { getLayer } from './colors';
import {
  clipEntitiesToPolygon,
  getVisibleBlockEntities,
  insertFrame,
  MAX_BLOCK_RECURSION_DEPTH,
  resolveInsertEntities,
} from './entityOps';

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

const hasClip = (e: InsertEntity): boolean => Boolean(e.clipPolygon && e.clipPolygon.length >= 3);

const hasDynamicDeform = (e: InsertEntity): boolean => {
  const d = e.dynamicValues;
  if (!d) return false;
  return Boolean(d.flipX || d.flipY || Math.abs(d.stretchX ?? 0) > 1e-9 || Math.abs(d.stretchY ?? 0) > 1e-9);
};

function blockTreeHasClip(
  doc: CadDocument,
  name: string,
  cache: Map<string, boolean>,
  visiting: Set<string> = new Set(),
): boolean {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  if (visiting.has(name) || !Object.prototype.hasOwnProperty.call(doc.blocks, name)) return false;
  const block = doc.blocks[name];
  if (!block || !Array.isArray(block.entities)) return false;
  visiting.add(name);
  let found = false;
  for (const child of block.entities) {
    if (child.type !== 'insert') continue;
    if (hasClip(child) || blockTreeHasClip(doc, child.blockName, cache, visiting)) {
      found = true;
      break;
    }
  }
  visiting.delete(name);
  if (visiting.size === 0 || found) cache.set(name, found);
  return found;
}

const hasVisibleGeometry = (entities: readonly CadEntity[]): boolean =>
  entities.some((e) => e.type !== 'xref' || (e.loaded && e.entities.length > 0));

export interface BlockTally {
  /** All block copies inside one copy of `insert` drawn on `layer` (all levels, multiplied). */
  contentsOf(insert: InsertEntity, layer?: string): readonly NestedBlockCopy[];
  /**
   * Shared-count key for copies that are guaranteed to have the same nested block counts.
   * Returns `null` when this copy must be counted individually (clipped, or dynamically deformed with clips inside).
   */
  groupKey(insert: InsertEntity, layer?: string): string | null;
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
  const clipTreeCache = new Map<string, boolean>();
  const hasClipInTree = (name: string): boolean => blockTreeHasClip(doc, name, clipTreeCache);
  const memo = new Map<string, Contents>();
  const stack: string[] = [];
  const onStack = new Map<string, number>();
  const rings = new Set<string>();
  // The lowest stack position a ring was cut at while working out the current definition.
  let cutAt = Infinity;

  const survivesClips = (
    child: InsertEntity,
    childLayer: string,
    parentMatrix: Matrix2D | undefined,
    clips: readonly (readonly Point2D[])[],
  ): boolean => {
    let resolved = resolveInsertEntities(
      child,
      doc,
      stack.length,
      new Set(stack),
      parentMatrix,
      childLayer,
      { applyLayerVisibility: !includeHidden },
    );
    if (!includeHidden) {
      resolved = resolved.filter((e) => e.visible !== false && shown(e.layer));
    }
    let visible: CadEntity[] = resolved;
    for (const poly of clips) {
      if (visible.length === 0) return false;
      visible = clipEntitiesToPolygon(visible, poly, doc);
    }
    return hasVisibleGeometry(visible);
  };

  const collectClipped = (
    ins: InsertEntity,
    insLayer: string,
    parentMatrix: Matrix2D | undefined,
    clips: readonly (readonly Point2D[])[],
    add: (insert: InsertEntity, onLayer: string, n: number) => void,
  ): void => {
    if (stack.length > MAX_BLOCK_RECURSION_DEPTH) return;
    if (!Object.prototype.hasOwnProperty.call(doc.blocks, ins.blockName)) return;
    const block = doc.blocks[ins.blockName];
    if (!block || !Array.isArray(block.entities)) return;

    const depth = stack.length;
    stack.push(ins.blockName);
    onStack.set(ins.blockName, depth);

    // Use the exact same visibility, dynamic stretch, flip and affine matrix as canvas rendering and EXPLODE.
    const sourceEntities = [...getVisibleBlockEntities(block, ins)];
    const { localEntities, m } = insertFrame(ins, block, doc, parentMatrix);

    for (let i = 0; i < localEntities.length; i++) {
      const child = localEntities[i];
      if (child.type !== 'insert') continue;
      const origChild = sourceEntities[i] as InsertEntity;
      const childLayer = child.layer === '0' ? insLayer : child.layer;
      if (!includeHidden && (child.visible === false || !shown(childLayer))) continue;
      const ringAt = onStack.get(child.blockName);
      if (ringAt !== undefined) {
        rings.add(child.blockName);
        cutAt = Math.min(cutAt, ringAt);
        continue;
      }
      const childClips = hasClip(child)
        ? [child.clipPolygon!.map((p) => matApply(m, p)), ...clips]
        : clips;
      if (childClips.length > 0 && !survivesClips(child, childLayer, m, childClips)) continue;
      add(origChild, childLayer, 1);
      if (childClips.length > 0 || hasClipInTree(child.blockName)) {
        collectClipped(child, childLayer, m, childClips, add);
      } else {
        for (const sub of contents(child.blockName, childLayer, child.dynamicValues?.visibilityState).copies) {
          add(sub.insert, sub.layer, sub.count);
        }
      }
    }

    stack.pop();
    onStack.delete(ins.blockName);
  };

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
      if (hasClip(child)) {
        if (!survivesClips(child, childLayer, undefined, [child.clipPolygon!])) continue;
        add(child, childLayer, 1);
        collectClipped(child, childLayer, undefined, [child.clipPolygon!], add);
      } else if (hasDynamicDeform(child) && hasClipInTree(child.blockName)) {
        add(child, childLayer, 1);
        collectClipped(child, childLayer, undefined, [], add);
      } else {
        add(child, childLayer, 1);
        for (const sub of contents(child.blockName, childLayer, child.dynamicValues?.visibilityState).copies) add(sub.insert, sub.layer, sub.count);
      }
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

  const groupKey = (insert: InsertEntity, layer = insert.layer): string | null => {
    if (hasClip(insert) || (hasDynamicDeform(insert) && hasClipInTree(insert.blockName))) return null;
    return `${insert.blockName}\u0000${layer}\u0000${insert.dynamicValues?.visibilityState ?? ''}`;
  };

  return {
    groupKey,
    contentsOf: (insert, layer = insert.layer) => {
      cutAt = Infinity;
      if (groupKey(insert, layer) === null) {
        const acc = new Map<InsertEntity, Map<string, number>>();
        const add = (child: InsertEntity, onLayer: string, n: number) => {
          let byLayer = acc.get(child);
          if (!byLayer) { byLayer = new Map(); acc.set(child, byLayer); }
          byLayer.set(onLayer, (byLayer.get(onLayer) ?? 0) + n);
        };
        collectClipped(insert, layer, undefined, hasClip(insert) ? [insert.clipPolygon!] : [], add);
        const copies: NestedBlockCopy[] = [];
        for (const [child, byLayer] of acc) for (const [onLayer, count] of byLayer) copies.push({ insert: child, layer: onLayer, count });
        return copies;
      }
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
  let soloIdx = 0;
  for (const e of inserts) {
    const r = row(e.blockName);
    r.loose++;
    r.looseIds.push(e.id);
    const key = tally.groupKey(e) ?? `\u0001${soloIdx++}`;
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
  return { rows, rings: [...tally.rings].sort() };
}
