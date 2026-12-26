import { allocateUniqueTableHandle, LAYER_HANDLE_PREFIX } from './colors';
import type { IncomingTables } from './tableNames';
import { tableNameKey } from './tableNames';
import type { CadDocument, CadEntity } from './types';

/** COPYCLIP: visit each definition once, including its styles, even for shared or cyclic block references. */
export function collectCopyTables(doc: CadDocument, selection: readonly CadEntity[]): Omit<IncomingTables, 'entities'> {
  const blocks = new Map<string, CadDocument['blocks'][string]>();
  const layers = new Set<string>();
  const textStyles = new Set<string>();
  const dimStyles = new Set<string>();
  const pending = [...selection].reverse();
  while (pending.length) {
    const e = pending.pop()!;
    layers.add(e.layer);
    if ((e.type === 'text' || e.type === 'mtext') && e.styleName) textStyles.add(e.styleName.toLowerCase());
    if (e.type === 'dimension' && e.styleName) dimStyles.add(e.styleName.toLowerCase());
    if (e.type !== 'insert' || blocks.has(e.blockName) || !Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName)) continue;
    const def = doc.blocks[e.blockName];
    blocks.set(e.blockName, structuredClone(def));
    for (let i = def.entities.length - 1; i >= 0; i--) pending.push(def.entities[i]);
  }
  return {
    blocks: Object.fromEntries(blocks),
    layers: doc.layers.filter((l) => layers.has(l.name)).map((l) => ({ ...l })),
    textStyles: (doc.textStyles ?? []).filter((s) => textStyles.has(s.name.toLowerCase())).map((s) => ({ ...s })),
    dimStyles: (doc.dimStyles ?? []).filter((s) => dimStyles.has(s.name.toLowerCase())).map((s) => ({ ...s })),
  };
}

/**
 * The tables Paste adds to the drawing: only the layers, blocks and styles it does not have yet. A name the drawing
 * has is the drawing's (its record wins, as it always has), in any letter case (lag-navne-store-smaa-02), so pasting
 * the same objects again never adds a table record. Returns the drawing's own arrays when nothing is added.
 */
export function addPastedTables(
  d: CadDocument,
  incoming: Pick<IncomingTables, 'layers' | 'blocks' | 'textStyles' | 'dimStyles'>,
): Pick<CadDocument, 'layers' | 'blocks' | 'textStyles' | 'dimStyles'> {
  const layerKeys = new Set(d.layers.map((l) => tableNameKey(l.name)));
  let layers = d.layers;
  for (const l of incoming.layers) {
    const key = tableNameKey(l.name);
    if (layerKeys.has(key)) continue;
    layerKeys.add(key);
    if (layers === d.layers) layers = [...d.layers];
    // Re-allocate a fresh target-local table handle so cross-tab paste never duplicates an explicit handle!
    layers.push({ ...l, handle: allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, { name: l.name }, layers) });
  }

  const blockKeys = new Set(Object.keys(d.blocks).map(tableNameKey));
  let blocks = d.blocks;
  for (const [name, def] of Object.entries(incoming.blocks)) {
    const key = tableNameKey(name);
    if (blockKeys.has(key)) continue;
    blockKeys.add(key);
    if (blocks === d.blocks) blocks = { ...d.blocks };
    blocks[name] = structuredClone(def);
  }

  const styleKeys = new Set((d.textStyles ?? []).map((s) => tableNameKey(s.name)));
  const extraStyles = (incoming.textStyles ?? [])
    .filter((s) => !styleKeys.has(tableNameKey(s.name)) && (styleKeys.add(tableNameKey(s.name)), true))
    .map(({ handle: _dropHandle, ...rest }) => rest);
  const dimKeys = new Set((d.dimStyles ?? []).map((s) => tableNameKey(s.name)));
  const extraDimStyles = (incoming.dimStyles ?? []).filter((s) => !dimKeys.has(tableNameKey(s.name)) && (dimKeys.add(tableNameKey(s.name)), true));

  return {
    layers,
    blocks,
    textStyles: extraStyles.length > 0 ? [...(d.textStyles ?? []), ...extraStyles] : d.textStyles,
    dimStyles: extraDimStyles.length > 0 ? [...(d.dimStyles ?? []), ...extraDimStyles] : d.dimStyles,
  };
}
