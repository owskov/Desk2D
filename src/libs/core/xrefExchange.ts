// dwg-xref-tab-01: an XREF saved to DWG or DXF is an INSERT of a named block that holds its objects, on layers named
// `FILE$0$LAYER`, plus DESK2D XDATA on the INSERT. This turns such INSERTs back into XREFs when Desk2D opens the file.
import { cloneEntity } from './entityOps';
import type { CadDocument, CadEntity, InsertEntity, LayerSymbologyOverride, XrefEntity } from './types';
import type { Point2D } from '@geom/index';

/** The Desk2D data on the INSERT of an XREF written to a file (`{"v":1,"xref":{…}}`). */
export interface XrefFileMeta {
  name: string;
  /** The block name as written to the file. */
  block: string;
  /** The source file name or relative path (never a full path). */
  file: string;
  pathMode?: 'relative' | 'absolute';
  opacity?: number;
  loaded?: boolean;
  autoReload?: boolean;
  visRetain?: boolean;
  lastModifiedMs?: number;
  layerOverrides?: Record<string, LayerSymbologyOverride>;
  /** File layer name → source layer name, for layers that could not be named `FILE$0$LAYER` exactly. */
  layers?: Record<string, string>;
  /** A clipped copy is an INSERT of the clipped picture at 0,0: its own placement and clip are here. */
  clip?: Point2D[];
  position?: Point2D;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const point = (v: unknown): Point2D | undefined => {
  const p = v as { x?: unknown; y?: unknown } | null;
  return p && finite(p.x) && finite(p.y) ? { x: p.x, y: p.y } : undefined;
};

/** The XREF data in DESK2D XDATA strings (code 1000, joined), or undefined for any other data. */
export function parseXrefFileMeta(json: string): XrefFileMeta | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  const outer = raw as { v?: unknown; xref?: unknown } | null;
  const x = outer && outer.v === 1 ? (outer.xref as Record<string, unknown> | undefined) : undefined;
  if (!x || typeof x !== 'object' || typeof x.name !== 'string' || typeof x.block !== 'string' || !x.block) return undefined;
  const meta: XrefFileMeta = { name: x.name || x.block, block: x.block, file: typeof x.file === 'string' ? x.file : '' };
  if (x.pathMode === 'relative' || x.pathMode === 'absolute') meta.pathMode = x.pathMode;
  if (finite(x.opacity)) meta.opacity = Math.min(1, Math.max(0, x.opacity));
  if (x.loaded === false) meta.loaded = false;
  if (typeof x.autoReload === 'boolean') meta.autoReload = x.autoReload;
  if (typeof x.visRetain === 'boolean') meta.visRetain = x.visRetain;
  if (finite(x.lastModifiedMs)) meta.lastModifiedMs = x.lastModifiedMs;
  if (x.layerOverrides && typeof x.layerOverrides === 'object' && !Array.isArray(x.layerOverrides)) {
    const ovs: Record<string, LayerSymbologyOverride> = {};
    for (const [layer, ov] of Object.entries(x.layerOverrides as Record<string, unknown>)) {
      if (layer === '__proto__' || layer === 'constructor' || layer === 'prototype' || !ov || typeof ov !== 'object') continue;
      ovs[layer] = ov as LayerSymbologyOverride;
    }
    if (Object.keys(ovs).length) meta.layerOverrides = ovs;
  }
  if (x.layers && typeof x.layers === 'object' && !Array.isArray(x.layers)) {
    const layers: Record<string, string> = {};
    for (const [k, v] of Object.entries(x.layers as Record<string, unknown>)) {
      if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && typeof v === 'string') layers[k] = v;
    }
    if (Object.keys(layers).length) meta.layers = layers;
  }
  if (Array.isArray(x.clip)) {
    const clip = x.clip.map(point).filter((p): p is Point2D => !!p);
    const position = point(x.position);
    if (clip.length >= 3 && position && finite(x.scaleX) && finite(x.scaleY) && finite(x.rotation)) {
      Object.assign(meta, { clip, position, scaleX: x.scaleX, scaleY: x.scaleY, rotation: x.rotation });
    }
  }
  return meta;
}

/**
 * Turns the INSERTs that carry XREF data back into XREFs: the objects of the named block (their `FILE$0$LAYER` layers
 * named as in the source again), with the placement, clip and settings Desk2D saved. Blocks and layers that only
 * held XREFs are removed. `metaOf` gives the data of an INSERT as read from the file.
 */
export function restoreXrefsFromBlocks(
  doc: CadDocument,
  metaOf: (ins: InsertEntity) => XrefFileMeta | undefined,
  decodeName: (raw: string) => string = (s) => s,
  separator = '$0$',
): number {
  const restoredBlocks = new Set<string>();
  const prefixes = new Set<string>();
  const helperLayers = new Set<string>();
  let restored = 0;
  const visit = (list: CadEntity[] | undefined): void => {
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.type !== 'insert') continue;
      const meta = metaOf(e);
      if (!meta) continue;
      const blockName = decodeName(meta.block);
      const block = Object.prototype.hasOwnProperty.call(doc.blocks, blockName) ? doc.blocks[blockName] : undefined;
      if (!block) continue;
      const prefix = blockName + separator;
      const own = new Map(Object.entries(meta.layers ?? {}).map(([k, v]) => [decodeName(k), v]));
      const entities = block.entities.map((ch) => {
        const copy = cloneEntity(ch, true);
        const source = own.get(copy.layer);
        if (source !== undefined) return { ...copy, layer: source || '0' };
        return copy.layer?.startsWith(prefix) ? { ...copy, layer: copy.layer.slice(prefix.length) || '0' } : copy;
      });
      const file = meta.file;
      const clipped = meta.clip && meta.position;
      const xref: XrefEntity = {
        ...(e as Omit<InsertEntity, 'type'>),
        type: 'xref',
        name: meta.name,
        fileName: meta.pathMode === 'relative' && file && !file.startsWith('.') ? './' + file : file,
        ...(meta.pathMode ? { pathMode: meta.pathMode } : {}),
        ...(meta.pathMode === 'relative' ? { relativePath: file.startsWith('.') ? file : './' + file } : {}),
        ...(meta.autoReload !== undefined ? { autoReload: meta.autoReload } : {}),
        ...(meta.visRetain !== undefined ? { visRetain: meta.visRetain } : {}),
        ...(meta.lastModifiedMs !== undefined ? { lastModifiedMs: meta.lastModifiedMs } : {}),
        ...(meta.layerOverrides ? { layerOverrides: meta.layerOverrides } : {}),
        position: clipped ? { ...meta.position! } : { ...e.position },
        scaleX: clipped ? meta.scaleX! : e.scaleX,
        scaleY: clipped ? meta.scaleY! : e.scaleY,
        rotation: clipped ? meta.rotation! : e.rotation,
        opacity: meta.opacity ?? 0.75,
        loaded: meta.loaded !== false,
        // An unloaded XREF is written as an invisible INSERT.
        visible: meta.loaded === false ? true : e.visible,
        entities,
        ...(clipped ? { clipPolygon: meta.clip!.map((p) => ({ ...p })) } : {}),
      };
      for (const k of ['blockName', 'attributes', 'attributeTags', 'exactAttributes', 'attributeOverrides', 'dynamicValues', 'clipPolygon'] as const) {
        if (!(k === 'clipPolygon' && clipped)) delete (xref as unknown as Record<string, unknown>)[k];
      }
      list[i] = xref;
      restoredBlocks.add(blockName);
      if (e.blockName !== blockName) restoredBlocks.add(e.blockName);
      prefixes.add(prefix.toUpperCase());
      for (const name of own.keys()) helperLayers.add(name.toUpperCase());
      restored++;
    }
  };
  visit(doc.entities);
  for (const l of doc.layouts ?? []) visit(l.paperEntities);
  for (const b of Object.values(doc.blocks)) visit(b?.entities);
  if (!restored) return 0;

  // Drop the blocks and `FILE$0$LAYER` layers that only held XREFs.
  const usedBlocks = new Set<string>();
  const usedLayers = new Set<string>();
  const mark = (list: readonly CadEntity[] | undefined) => {
    for (const e of list ?? []) {
      if (e.type === 'insert') usedBlocks.add(e.blockName);
      usedLayers.add((e.layer || '0').toUpperCase());
    }
  };
  mark(doc.entities);
  for (const l of doc.layouts ?? []) mark(l.paperEntities);
  for (const [name, b] of Object.entries(doc.blocks)) if (!restoredBlocks.has(name)) mark(b?.entities);
  for (const name of restoredBlocks) if (!usedBlocks.has(name)) delete doc.blocks[name];
  // A block that is still inserted as a block keeps its layers.
  for (const name of restoredBlocks) if (usedBlocks.has(name)) mark(doc.blocks[name]?.entities);
  doc.layers = doc.layers.filter((l) => {
    const upper = l.name.toUpperCase();
    return usedLayers.has(upper) || !(helperLayers.has(upper) || [...prefixes].some((p) => upper.startsWith(p)));
  });
  return restored;
}
