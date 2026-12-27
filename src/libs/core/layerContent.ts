import type { CadDocument, CadEntity } from './types';
import { tableNameKey } from './tableNames';

/**
 * slet-lag-spoerg-01: what a layer holds and whether it is hidden or locked, so deleting a layer can ask first.
 *
 * Counts the same places that deleting or merging a layer changes (precisionOps removeLayer): the model and traces, the sheets' paper space, and block definitions (their objects and attribute definitions).
 * A block reference counts once in the place it sits. Viewports that freeze the layer count separately: the layer is
 * hidden there although it may be on.
 */
export interface LayerContent {
  /** Objects in the model, including traces but excluding objects inside attached Xrefs. */
  model: number;
  /** Objects in the paper space of the sheets. */
  sheets: number;
  /** Objects and attribute definitions inside block definitions. */
  blocks: number;
  total: number;
  off: boolean;
  frozen: boolean;
  locked: boolean;
  /** Viewports on sheets that freeze this layer. */
  viewportsFrozen: number;
}

function countOn(entities: readonly CadEntity[] | undefined, key: string): number {
  let n = 0;
  for (const entity of entities ?? []) {
    if (tableNameKey(entity.layer || '0') === key) n++;
    // Only the reference itself belongs to this drawing. Its children keep their own layers.
  }
  return n;
}

export function layerContent(doc: CadDocument, layerName: string): LayerContent {
  const key = tableNameKey(layerName);
  const layer = doc.layers.find((l) => tableNameKey(l.name) === key);
  let model = countOn(doc.entities, key);
  for (const trace of doc.traces ?? []) model += countOn(trace.entities, key);
  let sheets = 0;
  let viewportsFrozen = 0;
  for (const layout of doc.layouts) {
    sheets += countOn(layout.paperEntities, key);
    for (const viewport of layout.viewports ?? []) {
      if (viewport.frozenLayers.some((name) => tableNameKey(name) === key)) viewportsFrozen++;
    }
  }
  let blocks = 0;
  for (const block of Object.values(doc.blocks)) {
    blocks += countOn(block.entities, key);
    for (const att of block.attDefs ?? []) if (att.layer && tableNameKey(att.layer) === key) blocks++;
  }
  return {
    model,
    sheets,
    blocks,
    total: model + sheets + blocks,
    off: layer ? !layer.visible : false,
    frozen: layer ? layer.frozen : false,
    locked: layer ? layer.locked : false,
    viewportsFrozen,
  };
}

/** True when some of the layer's objects cannot be seen now: the layer is off or frozen, or frozen in a viewport. */
export function layerContentHidden(content: LayerContent): boolean {
  return content.off || content.frozen || content.viewportsFrozen > 0;
}
