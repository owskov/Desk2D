// dwg-xref-tab-01: an XREF saved to DWG or DXF is an INSERT of a named block that holds its objects, on layers named
// `FILE$0$LAYER`, plus DESK2D XDATA on the INSERT. This turns such INSERTs back into XREFs when Desk2D opens the file.
// dxf-xref-tab-01: the DXF writer uses the same naming, layers and data (`xrefsToBlocks`), so both files read back alike.
import { cloneEntity, transformEntityByMatrix } from './entityOps';
import type { BlockDefinition, CadDocument, CadEntity, InsertEntity, Layer, LayerSymbologyOverride, PaperViewport, XrefEntity } from './types';
import { matBlockTransform, type Point2D } from '@geom/index';
import { tableNameKey } from './tableNames';
import { isHostSharedLayer, nestedXrefLayerName } from './xrefLayers';

/**
 * Between the XREF name and the source layer name in the layers of an XREF written as a block, e.g. `slup-S1$0$SLUP`,
 * as other programs name the layers of a bound XREF. `slup-S1|SLUP` is only allowed for a real attached XREF:
 * the AUDIT of other programs reports such a name on an ordinary layer as an error.
 */
export const XREF_LAYER_SEPARATOR = '$0$';

/**
 * The source of an XREF as it is written to a file: a relative path as Desk2D stores it, otherwise only the file
 * name. Never a full path (drive, root or home folder), so no personal folder names end up in the file.
 */
export function xrefFileForFile(e: Pick<XrefEntity, 'fileName' | 'relativePath'>): string {
  const raw = String(e.relativePath || e.fileName || '').trim().replace(/\\/g, '/');
  const absolute = /^([a-z]:|\/|~)/i.test(raw) || raw.includes('//');
  const rel = raw.replace(/^(\.\/)+/, '');
  return absolute || !rel ? raw.split('/').pop() ?? '' : rel;
}

/** Copies (COPY, ARRAY) have new object ids but the same content and layer settings: they share one block. */
export function xrefCopyKey(e: XrefEntity): string {
  return JSON.stringify([e.name, e.entities, e.layerOverrides ?? {}, e.layers ?? []], (k, v) => (k === 'id' ? undefined : v));
}

/** Characters a layer or block name in a file may not hold; the source name is then kept in the data. */
export const XREF_UNSAFE_NAME = /[<>/":;?*|=,`\\]/;

/**
 * The `FILE$0$LAYER` layer of an XREF copy: the layer its objects are drawn with in Desk2D (the XREF's own layer of
 * that name, xbind-lagfarver-01; for an XREF without a layer table the drawing's own layer of that name, else the
 * default), with this copy's layer settings. Other programs then show the copy as Desk2D does, as a bound XREF.
 */
export function xrefHelperLayer(
  hostLayers: readonly Layer[], src: string, name: string, overrides: Record<string, LayerSymbologyOverride> | undefined,
  ownLayers?: readonly Layer[],
): Layer {
  const key = tableNameKey(src);
  const own = isHostSharedLayer(src) ? undefined : ownLayers?.find((l) => tableNameKey(l.name) === key);
  const host = own ?? hostLayers.find((l) => l.name === src);
  const base: Layer = host ?? {
    name: src, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, lineweightDefault: true,
    visible: true, frozen: false, locked: false, printable: true,
  };
  const ov = overrides && Object.prototype.hasOwnProperty.call(overrides, src) ? overrides[src] : undefined;
  return {
    ...base,
    name,
    ...(ov?.color ? { color: ov.color, colorAci: undefined, sourceTrueColor: undefined } : {}),
    ...(ov?.linetype ? { linetype: ov.linetype } : {}),
    ...(ov?.lineweight !== undefined ? { lineweight: ov.lineweight, lineweightDefault: undefined } : {}),
    ...(ov?.visible !== undefined ? { visible: ov.visible } : {}),
    ...(ov?.frozen !== undefined ? { frozen: ov.frozen } : {}),
  };
}

/**
 * xref-lag-i-laglisten-01: a viewport's frozen layers and overrides with `x|A` named as the layers the Xref's objects
 * are on in the file (`x$0$A`, `fileLayers`), so other programs freeze the same objects; other names are kept.
 */
function viewportsForFile(
  viewports: PaperViewport[] | undefined,
  fileLayers: ReadonlyMap<string, readonly string[]>,
): PaperViewport[] | undefined {
  if (!viewports || fileLayers.size === 0) return viewports;
  const names = (n: string): readonly string[] => fileLayers.get(tableNameKey(n)) ?? [n];
  let changed = false;
  const out = viewports.map((vp) => {
    const named = (vp.frozenLayers ?? []).some((n) => fileLayers.has(tableNameKey(n))) ||
      Object.keys(vp.layerOverrides ?? {}).some((n) => fileLayers.has(tableNameKey(n)));
    if (!named) return vp;
    changed = true;
    const frozenLayers = [...new Set((vp.frozenLayers ?? []).flatMap(names))];
    let layerOverrides = vp.layerOverrides;
    if (layerOverrides) {
      const next: Record<string, LayerSymbologyOverride> = {};
      for (const [k, v] of Object.entries(layerOverrides)) for (const n of names(k)) next[n] = v;
      layerOverrides = next;
    }
    return { ...vp, frozenLayers, ...(layerOverrides ? { layerOverrides } : {}) };
  });
  return changed ? out : viewports;
}

/** The other way: the file's `x$0$A` names in viewports back to the Xref layer `x|A` (`qualified`, upper-case keys). */
function viewportsFromFile(viewports: PaperViewport[] | undefined, qualified: ReadonlyMap<string, string>): PaperViewport[] | undefined {
  if (!viewports || qualified.size === 0) return viewports;
  const name = (n: string) => qualified.get(n.toUpperCase()) ?? n;
  return viewports.map((vp) => {
    const named = (vp.frozenLayers ?? []).some((n) => qualified.has(n.toUpperCase())) ||
      Object.keys(vp.layerOverrides ?? {}).some((n) => qualified.has(n.toUpperCase()));
    if (!named) return vp;
    const frozenLayers = [...new Set((vp.frozenLayers ?? []).map(name))];
    let layerOverrides = vp.layerOverrides;
    if (layerOverrides) {
      const next: Record<string, LayerSymbologyOverride> = {};
      for (const [k, v] of Object.entries(layerOverrides)) next[name(k)] = v;
      layerOverrides = next;
    }
    return { ...vp, frozenLayers, ...(layerOverrides ? { layerOverrides } : {}) };
  });
}

/** The Desk2D data written on the INSERT of an XREF copy (see {@link XrefFileMeta}). */
export function xrefFileMeta(e: XrefEntity, block: string, renamed: Record<string, string>): Record<string, unknown> {
  const clip = e.clipPolygon && e.clipPolygon.length >= 3 ? e.clipPolygon : undefined;
  return {
    name: e.name,
    block,
    file: xrefFileForFile(e),
    ...(e.pathMode ? { pathMode: e.pathMode } : {}),
    opacity: e.opacity,
    ...(e.loaded ? {} : { loaded: false }),
    ...(e.autoReload !== undefined ? { autoReload: e.autoReload } : {}),
    ...(e.visRetain !== undefined ? { visRetain: e.visRetain } : {}),
    ...(e.lastModifiedMs !== undefined ? { lastModifiedMs: e.lastModifiedMs } : {}),
    ...(e.layerOverrides && Object.keys(e.layerOverrides).length ? { layerOverrides: e.layerOverrides } : {}),
    ...(clip ? { clip, position: e.position, scaleX: e.scaleX, scaleY: e.scaleY, rotation: e.rotation } : {}),
    ...(Object.keys(renamed).length ? { layers: renamed } : {}),
  };
}

/**
 * The data as XDATA strings (code 1000, at most 255 characters each): ASCII-only JSON, with non-ASCII characters and
 * spaces as `\uXXXX` (a DXF reader trims its values). Very large layer settings or clip outlines that do not fit in
 * one object's XDATA (16 KB) leave out the layer settings, then the data: the copy stays a block.
 */
export function xrefXdataChunks(meta: Record<string, unknown>): string[] | null {
  const chunk = (value: Record<string, unknown>): string[] | null => {
    const json = JSON.stringify({ v: 1, xref: value }).replace(
      /[\u0020\u007f-\uffff]/g,
      (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    if (json.length > 15000) return null;
    const chunks: string[] = [];
    for (let i = 0; i < json.length; i += 255) chunks.push(json.slice(i, i + 255));
    return chunks;
  };
  return chunk(meta) ?? chunk({ ...meta, layerOverrides: undefined });
}

/** The Desk2D XDATA strings of each INSERT that {@link xrefsToBlocks} made for an XREF. */
export const XREF_INSERT_XDATA = new WeakMap<CadEntity, string[]>();
/** A clipped copy's anonymous block made by {@link xrefsToBlocks} is written clipped to this outline (drawing coordinates). */
export const XREF_BLOCK_CLIPS = new WeakMap<BlockDefinition, Point2D[]>();

const upper = (s: string) => s.toUpperCase();
const fileName = (raw: string, fallback: string) => (raw ?? '').trim().replace(new RegExp(XREF_UNSAFE_NAME.source, 'g'), '_').slice(0, 250) || fallback;

/**
 * dxf-xref-tab-01: the drawing as a DXF writes it, with every XREF as an INSERT of a named block that holds its
 * objects, on `FILE$0$LAYER` layers, exactly as the DWG writer does (r2000Writer `lowerXref`): copies with the same
 * objects and layer settings share one block, a clipped copy is an INSERT at 0,0 of an anonymous block with its picture
 * (written clipped), an unloaded copy an invisible INSERT. `restoreXrefsFromBlocks` turns them back into XREFs.
 * The drawing itself is not changed.
 */
export function xrefsToBlocks(doc: CadDocument): { doc: CadDocument; count: number } {
  const xdata = XREF_INSERT_XDATA;
  const clips = XREF_BLOCK_CLIPS;
  const has = (list: readonly CadEntity[] | undefined) => !!list?.some((e) => e.type === 'xref');
  if (!has(doc.entities) && !(doc.layouts ?? []).some((l) => has(l.paperEntities)) && !Object.values(doc.blocks).some((b) => has(b?.entities))) {
    return { doc, count: 0 };
  }
  const usedBlocks = new Set(['*MODEL_SPACE', '*PAPER_SPACE', ...Object.keys(doc.blocks).map(upper)]);
  const usedLayers = new Set(doc.layers.map((l) => upper(l.name)));
  const unique = (base: string, used: Set<string>) => {
    let cand = base;
    for (let n = 2; used.has(upper(cand)); n++) cand = `${base}_${n}`;
    used.add(upper(cand));
    return cand;
  };
  const layers = [...doc.layers];
  const blocks: Record<string, BlockDefinition> = { ...doc.blocks };
  const byKey = new Map<string, { name: string; children: CadEntity[]; renamed: Record<string, string> }>();
  // `x|A` (tableNameKey) → the layers its objects are on in the file, for the viewports' frozen lists.
  const fileLayers = new Map<string, string[]>();
  let anon = 0;
  let count = 0;

  const blockFor = (e: XrefEntity) => {
    const key = xrefCopyKey(e);
    const cached = byKey.get(key);
    if (cached) return cached;
    const name = unique(fileName(e.name, 'XREF'), usedBlocks);
    const overrides = e.layerOverrides ?? {};
    const layerFor = new Map<string, string>();
    const renamed: Record<string, string> = {};
    const mapLayer = (raw: string | undefined): string => {
      const src = raw || '0';
      // Layer 0 stays 0 (its objects take the INSERT's layer), unless this copy changes how layer 0 looks.
      if (src === '0' && !Object.prototype.hasOwnProperty.call(overrides, '0')) return '0';
      const known = layerFor.get(src);
      if (known) return known;
      const wanted = `${name}${XREF_LAYER_SEPARATOR}${fileName(src, 'LAYER')}`;
      const layerName = unique(wanted, usedLayers);
      // The drawing already has a layer of that name (an XREF bound earlier): the source name is kept in the data.
      if (layerName !== wanted || XREF_UNSAFE_NAME.test(src)) renamed[layerName] = src;
      layers.push(xrefHelperLayer(doc.layers, src, layerName, overrides, e.layers));
      layerFor.set(src, layerName);
      if (!isHostSharedLayer(src)) {
        const q = tableNameKey(nestedXrefLayerName(e.name, src));
        const list = fileLayers.get(q) ?? [];
        if (!list.includes(layerName)) list.push(layerName);
        fileLayers.set(q, list);
      }
      return layerName;
    };
    const made = { name, children: [] as CadEntity[], renamed };
    byKey.set(key, made);
    made.children = lowerList(e.entities.map((ch) => ({ ...ch, layer: mapLayer(ch.layer) }) as CadEntity));
    blocks[name] = { name, basePoint: { x: 0, y: 0 }, entities: made.children };
    return made;
  };

  const lowerOne = (e: XrefEntity): InsertEntity => {
    const def = blockFor(e);
    const clip = e.clipPolygon && e.clipPolygon.length >= 3 ? e.clipPolygon : undefined;
    let blockName = def.name;
    let placed = { position: e.position, scaleX: e.scaleX || 1, scaleY: e.scaleY || 1, rotation: e.rotation || 0 };
    if (clip) {
      // The clipped picture, in drawing coordinates, in its own anonymous block placed at 0,0.
      let name = '';
      do name = `*U${++anon}`;
      while (usedBlocks.has(name));
      usedBlocks.add(name);
      const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
      const block: BlockDefinition = { name, basePoint: { x: 0, y: 0 }, entities: def.children.map((ch) => transformEntityByMatrix(ch, m)) };
      blocks[name] = block;
      clips.set(block, clip);
      blockName = name;
      placed = { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    }
    const {
      name: _n, fileName: _f, pathMode: _p, relativePath: _r, autoReload: _a, visRetain: _v, lastModifiedMs: _m,
      layerOverrides: _o, opacity: _op, loaded: _l, entities: _e, clipPolygon: _c, type: _t, ...rest
    } = e;
    const ins: InsertEntity = { ...rest, type: 'insert', blockName, ...placed, ...(e.loaded ? {} : { visible: false }) };
    const chunks = xrefXdataChunks(xrefFileMeta(e, def.name, def.renamed));
    if (chunks) xdata.set(ins, chunks);
    count++;
    return ins;
  };

  const lowerList = (list: readonly CadEntity[]): CadEntity[] =>
    list.some((e) => e.type === 'xref') ? list.map((e) => (e.type === 'xref' ? lowerOne(e) : e)) : list as CadEntity[];

  const entities = lowerList(doc.entities);
  const lowered = doc.layouts?.map((l) => (has(l.paperEntities) ? { ...l, paperEntities: lowerList(l.paperEntities!) } : l));
  for (const [name, b] of Object.entries(doc.blocks)) if (b && has(b.entities)) blocks[name] = { ...b, entities: lowerList(b.entities) };
  const layouts = lowered?.map((l) => {
    const viewports = viewportsForFile(l.viewports, fileLayers);
    return viewports === l.viewports ? l : { ...l, viewports };
  });
  return { doc: { ...doc, entities, layers, blocks, ...(layouts ? { layouts } : {}) }, count };
}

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
  // The file's `x$0$A` (upper case) → `x|A`, for the viewports' frozen lists (xref-lag-i-laglisten-01).
  const qualifiedOf = new Map<string, string>();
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
      // xbind-lagfarver-01: the `FILE$0$LAYER` layers hold the XREF's own layers: they become its layer table again.
      const table: Layer[] = [];
      const tableKeys = new Set<string>();
      const keep = (fileLayer: string, source: string) => {
        const k = source.toUpperCase();
        if (isHostSharedLayer(source)) return;
        qualifiedOf.set(fileLayer.toUpperCase(), nestedXrefLayerName(meta.name, source));
        if (tableKeys.has(k)) return;
        tableKeys.add(k);
        const lower = fileLayer.toLowerCase();
        const l = doc.layers.find((x) => x.name === fileLayer) ?? doc.layers.find((x) => x.name.toLowerCase() === lower);
        if (!l) return;
        const { handle: _h, ...values } = l;
        table.push({ ...values, name: source });
      };
      const entities = block.entities.map((ch) => {
        const copy = cloneEntity(ch, true);
        const source = own.get(copy.layer);
        if (source !== undefined) {
          keep(copy.layer, source || '0');
          return { ...copy, layer: source || '0' };
        }
        if (!copy.layer?.startsWith(prefix)) return copy;
        const name = copy.layer.slice(prefix.length) || '0';
        keep(copy.layer, name);
        return { ...copy, layer: name };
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
        ...(table.length ? { layers: table } : {}),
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
  if (qualifiedOf.size > 0 && doc.layouts) {
    doc.layouts = doc.layouts.map((l) => {
      const viewports = viewportsFromFile(l.viewports, qualifiedOf);
      return viewports === l.viewports ? l : { ...l, viewports };
    });
  }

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
