// dwg-xref-tab-01: an XREF saved to DWG or DXF is an INSERT of a named block that holds its objects, on layers named
// `FILE$0$LAYER`, plus DESK2D XDATA on the INSERT. This turns such INSERTs back into XREFs when Desk2D opens the file.
// dxf-xref-tab-01: the DXF writer uses the same naming, layers and data (`xrefsToBlocks`), so both files read back alike.
import { cloneEntity, transformEntityByMatrix } from './entityOps';
import { aciToHex, ALL_LINETYPES } from './colors';
import type { BlockDefinition, CadDocument, CadEntity, CadUnit, InsertEntity, Layer, LayerSymbologyOverride, LinetypeName, PaperViewport, XrefEntity } from './types';
import { matBlockTransform, type Point2D } from '@geom/index';
import { tableNameKey } from './tableNames';
import { isHostSharedLayer, nestedXrefLayerName } from './xrefLayers';

/**
 * Between the XREF name and the source layer name in the layers of an XREF written as a block, e.g. `slup-S1$0$SLUP`,
 * as other programs name the layers of a bound XREF. `slup-S1|SLUP` is only allowed for a real attached XREF:
 * the AUDIT of other programs reports such a name on an ordinary layer as an error.
 */
export const XREF_LAYER_SEPARATOR = '$0$';

/** Source coordinates stay in their own units even after moving or scaling an insertion. */
export type PlacedXref = XrefEntity & { sourceUnit?: CadUnit };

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

/** Look up a layer override by exact key first, then case-insensitively. */
function findLayerOverride(
  overrides: Record<string, LayerSymbologyOverride> | undefined,
  name: string,
  fallback?: string,
): LayerSymbologyOverride | undefined {
  if (!overrides) return undefined;
  if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name];
  if (fallback && fallback !== name && Object.prototype.hasOwnProperty.call(overrides, fallback)) return overrides[fallback];
  const key = tableNameKey(name);
  for (const k in overrides) {
    if (Object.prototype.hasOwnProperty.call(overrides, k) && tableNameKey(k) === key) return overrides[k];
  }
  return undefined;
}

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
  const host = own ?? hostLayers.find((l) => l.name === src) ?? hostLayers.find((l) => tableNameKey(l.name) === key);
  const base: Layer = host ?? {
    name: src, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, lineweightDefault: true,
    visible: true, frozen: false, locked: false, printable: true,
  };
  const ov = findLayerOverride(overrides, src, own?.name);
  return {
    ...base,
    name,
    ...(ov?.color ? { color: ov.color, colorAci: undefined, sourceTrueColor: undefined } : {}),
    ...(ov?.linetype ? { linetype: ov.linetype, linetypeName: undefined } : {}),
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

const VALID_LAYER_LINETYPES = new Set<string>(ALL_LINETYPES);

/** Compact ASCII-friendly encoding of an XREF's own base layer for DESK2D XDATA (xref-lag-rundtur-01). */
function encodeBaseLayer(l: Layer): Record<string, unknown> {
  const out: Record<string, unknown> = { n: l.name };
  const aci = l.colorAci !== undefined && Number.isInteger(l.colorAci) && l.colorAci >= 1 && l.colorAci <= 255 ? l.colorAci : undefined;
  const color = typeof l.color === 'string' && l.color ? l.color : '#ffffff';
  if (aci !== undefined) out.a = aci;
  const defaultColor = aci !== undefined ? aciToHex(aci) : '#ffffff';
  if (color.toLowerCase() !== defaultColor.toLowerCase()) out.c = color;
  if (typeof l.sourceTrueColor === 'string' && l.sourceTrueColor) out.t = l.sourceTrueColor;
  if (l.linetype && l.linetype !== 'CONTINUOUS') out.lt = l.linetype;
  if (typeof l.linetypeName === 'string' && l.linetypeName) out.ln = l.linetypeName;
  if (typeof l.lineweight === 'number' && Number.isFinite(l.lineweight) && l.lineweight !== 0.25) out.lw = l.lineweight;
  if (l.lineweightDefault) out.ld = 1;
  if (l.visible === false) out.v = 0;
  if (l.frozen === true) out.f = 1;
  if (l.locked === true) out.k = 1;
  if (l.printable === false) out.p = 0;
  if (typeof l.transparency === 'number' && Number.isFinite(l.transparency) && l.transparency > 0) out.tr = l.transparency;
  if (typeof l.description === 'string' && l.description) out.d = l.description;
  if (typeof l.plotStyleName === 'string' && l.plotStyleName) out.ps = l.plotStyleName;
  return out;
}

/** Decode a compact base layer stored in DESK2D XDATA back into a `Layer`, or undefined if malformed. */
function decodeBaseLayer(raw: unknown): Layer | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.n !== 'string' || !r.n) return undefined;
  const aci = typeof r.a === 'number' && Number.isInteger(r.a) && r.a >= 1 && r.a <= 255 ? r.a : undefined;
  const color = typeof r.c === 'string' && /^#[0-9a-f]{3,6}$/i.test(r.c)
    ? r.c
    : aci !== undefined
      ? aciToHex(aci)
      : '#ffffff';
  const lt = typeof r.lt === 'string' && VALID_LAYER_LINETYPES.has(r.lt) ? (r.lt as Exclude<LinetypeName, 'BYLAYER'>) : 'CONTINUOUS';
  const lw = typeof r.lw === 'number' && Number.isFinite(r.lw) && r.lw >= 0 ? r.lw : 0.25;
  return {
    name: r.n,
    color,
    ...(aci !== undefined ? { colorAci: aci } : {}),
    ...(typeof r.t === 'string' && /^#[0-9a-f]{3,6}$/i.test(r.t) ? { sourceTrueColor: r.t } : {}),
    linetype: lt,
    ...(typeof r.ln === 'string' && r.ln ? { linetypeName: r.ln } : {}),
    lineweight: lw,
    ...(r.ld === 1 || r.ld === true ? { lineweightDefault: true as const } : {}),
    visible: r.v !== 0 && r.v !== false,
    frozen: r.f === 1 || r.f === true,
    locked: r.k === 1 || r.k === true,
    printable: r.p !== 0 && r.p !== false,
    ...(typeof r.tr === 'number' && Number.isFinite(r.tr) && r.tr > 0 && r.tr <= 0.9 ? { transparency: r.tr } : {}),
    ...(typeof r.d === 'string' && r.d ? { description: r.d } : {}),
    ...(typeof r.ps === 'string' && r.ps ? { plotStyleName: r.ps } : {}),
  };
}

/** The Desk2D data written on the INSERT of an XREF copy (see {@link XrefFileMeta}). */
export function xrefFileMeta(e: PlacedXref, block: string, renamed: Record<string, string>): Record<string, unknown> {
  const clip = e.clipPolygon && e.clipPolygon.length >= 3 ? e.clipPolygon : undefined;
  const baseLayers = (e.layers ?? []).filter((l) => !isHostSharedLayer(l.name)).map(encodeBaseLayer);
  return {
    name: e.name,
    block,
    file: xrefFileForFile(e),
    ...(e.sourceUnit ? { sourceUnit: e.sourceUnit } : {}),
    ...(e.linetypeUnitFactor ? { linetypeUnitFactor: e.linetypeUnitFactor } : {}),
    ...(e.pathMode ? { pathMode: e.pathMode } : {}),
    opacity: e.opacity,
    ...(e.loaded ? {} : { loaded: false }),
    ...(e.autoReload !== undefined ? { autoReload: e.autoReload } : {}),
    ...(e.visRetain !== undefined ? { visRetain: e.visRetain } : {}),
    ...(e.lastModifiedMs !== undefined ? { lastModifiedMs: e.lastModifiedMs } : {}),
    ...(e.layerOverrides && Object.keys(e.layerOverrides).length ? { layerOverrides: e.layerOverrides } : {}),
    ...(baseLayers.length ? { baseLayers } : {}),
    ...(clip ? { clip, position: e.position, scaleX: e.scaleX, scaleY: e.scaleY, rotation: e.rotation } : {}),
    ...(Object.keys(renamed).length ? { layers: renamed } : {}),
  };
}

/**
 * The data as XDATA strings (code 1000, at most 255 characters each): ASCII-only JSON, with non-ASCII characters and
 * spaces as `\uXXXX` (a DXF reader trims its values). Very large layer tables that exceed one object's XDATA (16 KB)
 * keep the overridden base layers (with `basePartial: true`, letting helper layers carry the rest), then fall back to
 * dropping base layers and overrides so the copy still reopens as an XREF.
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
  const full = chunk(meta);
  if (full) return full;
  if (Array.isArray(meta.baseLayers) && meta.baseLayers.length > 0) {
    const overrides = meta.layerOverrides as Record<string, LayerSymbologyOverride> | undefined;
    const overriddenOnly = overrides
      ? (meta.baseLayers as Array<Record<string, unknown>>).filter(
          (l) => typeof l?.n === 'string' && findLayerOverride(overrides, l.n) !== undefined,
        )
      : [];
    const partial = chunk({
      ...meta,
      baseLayers: overriddenOnly.length ? overriddenOnly : undefined,
      basePartial: true,
    });
    if (partial) return partial;
    const withoutBase = chunk({ ...meta, baseLayers: undefined, basePartial: undefined });
    if (withoutBase) return withoutBase;
  }
  return chunk({ ...meta, baseLayers: undefined, basePartial: undefined, layerOverrides: undefined });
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
    const mappedKeys = new Set<string>();
    const renamed: Record<string, string> = {};
    const mapLayer = (raw: string | undefined): string => {
      const src = raw || '0';
      // Layer 0 stays 0 (its objects take the INSERT's layer), unless this copy changes how layer 0 looks.
      if (src === '0' && !findLayerOverride(overrides, '0')) return '0';
      const known = layerFor.get(src);
      if (known) return known;
      const wanted = `${name}${XREF_LAYER_SEPARATOR}${fileName(src, 'LAYER')}`;
      const layerName = unique(wanted, usedLayers);
      // Keep the source name whenever the file layer name differs from `BLOCK$0$SOURCE` (collision, unsafe chars, etc.).
      if (layerName !== wanted || XREF_UNSAFE_NAME.test(src) || src !== src.trim() || src.length > 250) renamed[layerName] = src;
      layers.push(xrefHelperLayer(doc.layers, src, layerName, overrides, e.layers));
      layerFor.set(src, layerName);
      mappedKeys.add(tableNameKey(src));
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
    // Also emit helper layers for own layers with 0 objects (empty Xref layers), without duplicating case variants.
    for (const l of e.layers ?? []) {
      if (!isHostSharedLayer(l.name) && !mappedKeys.has(tableNameKey(l.name))) mapLayer(l.name);
    }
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
  sourceUnit?: CadUnit;
  linetypeUnitFactor?: number;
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
  /** xref-lag-rundtur-01: the XREF's own unmodified base layers (from the referenced file), separate from host overrides. */
  baseLayers?: Layer[];
  /** True when `baseLayers` holds only the overridden subset due to the 16 KB XDATA cap and helper layers carry the rest. */
  basePartial?: boolean;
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
  if (x.sourceUnit === 'in' || x.sourceUnit === 'ft' || x.sourceUnit === 'mm' || x.sourceUnit === 'cm' || x.sourceUnit === 'm') meta.sourceUnit = x.sourceUnit;
  if (finite(x.linetypeUnitFactor) && x.linetypeUnitFactor > 0) meta.linetypeUnitFactor = x.linetypeUnitFactor;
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
  if (Array.isArray(x.baseLayers)) {
    const decoded = x.baseLayers.map(decodeBaseLayer).filter((l): l is Layer => !!l);
    if (decoded.length) meta.baseLayers = decoded;
  }
  if (x.basePartial === true) meta.basePartial = true;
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
  const activeBlocks = new Set<string>();
  const visit = (list: CadEntity[] | undefined): void => {
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.type !== 'insert') continue;
      const meta = metaOf(e);
      if (!meta) continue;
      const blockName = decodeName(meta.block);
      if (activeBlocks.has(blockName)) continue;
      const block = Object.prototype.hasOwnProperty.call(doc.blocks, blockName) ? doc.blocks[blockName] : undefined;
      if (!block) continue;
      activeBlocks.add(blockName);
      const prefix = blockName + separator;
      const prefixUpper = prefix.toUpperCase();
      const own = new Map(Object.entries(meta.layers ?? {}).map(([k, v]) => [decodeName(k), v]));
      const ownUpper = new Map<string, string>();
      for (const [k, v] of own) ownUpper.set(k.toUpperCase(), v);

      // xref-lag-rundtur-01: base layers stored in DESK2D XDATA keep the XREF's own unmodified layer table (including
      // empty layers), while helper layers show the host's overrides for other CAD programs. Legacy files without
      // `baseLayers` fall back to the helper layers (the best data in the file, never guessing silently).
      const table: Layer[] = [];
      const tableKeys = new Set<string>();
      const baseByKey = new Map<string, Layer>();
      if (meta.baseLayers) {
        for (const l of meta.baseLayers) {
          if (isHostSharedLayer(l.name)) continue;
          const k = tableNameKey(l.name);
          if (!baseByKey.has(k)) baseByKey.set(k, l);
        }
      }
      const mappedSources = new Set<string>();
      for (const [fileLayer, source] of own) {
        if (isHostSharedLayer(source)) continue;
        qualifiedOf.set(fileLayer.toUpperCase(), nestedXrefLayerName(meta.name, source));
        mappedSources.add(tableNameKey(source));
      }
      if (!meta.basePartial && meta.baseLayers) {
        for (const l of baseByKey.values()) {
          const k = tableNameKey(l.name);
          tableKeys.add(k);
          table.push({ ...l });
          if (!mappedSources.has(k)) {
            qualifiedOf.set((prefix + l.name).toUpperCase(), nestedXrefLayerName(meta.name, l.name));
          }
        }
      }
      const keep = (fileLayer: string, source: string) => {
        if (isHostSharedLayer(source)) return;
        const k = tableNameKey(source);
        qualifiedOf.set(fileLayer.toUpperCase(), nestedXrefLayerName(meta.name, source));
        if (tableKeys.has(k)) return;
        tableKeys.add(k);
        const exactBase = baseByKey.get(k);
        if (exactBase) {
          table.push({ ...exactBase });
          return;
        }
        const lower = fileLayer.toLowerCase();
        const l = doc.layers.find((x) => x.name === fileLayer) ?? doc.layers.find((x) => x.name.toLowerCase() === lower);
        if (!l) return;
        const { handle: _h, ...values } = l;
        table.push({ ...values, name: source });
      };
      if (meta.basePartial) {
        // Recover all layers (including empty ones) in file layer-table order, substituting exact bases for overridden layers.
        for (const l of doc.layers) {
          const fromOwn = own.get(l.name) ?? ownUpper.get(l.name.toUpperCase());
          if (fromOwn !== undefined) {
            keep(l.name, fromOwn || '0');
          } else if (l.name.toUpperCase().startsWith(prefixUpper)) {
            const src = l.name.slice(prefix.length) || '0';
            keep(l.name, src);
          }
        }
        for (const l of baseByKey.values()) {
          const k = tableNameKey(l.name);
          if (tableKeys.has(k)) continue;
          tableKeys.add(k);
          table.push({ ...l });
          if (!mappedSources.has(k)) {
            qualifiedOf.set((prefix + l.name).toUpperCase(), nestedXrefLayerName(meta.name, l.name));
          }
        }
      }
      const entities = block.entities.map((ch) => {
        const copy = cloneEntity(ch, true);
        const source = own.get(copy.layer) ?? ownUpper.get((copy.layer || '').toUpperCase());
        if (source !== undefined) {
          keep(copy.layer, source || '0');
          return { ...copy, layer: source || '0' };
        }
        if (!copy.layer || !copy.layer.toUpperCase().startsWith(prefixUpper)) return copy;
        const name = copy.layer.slice(prefix.length) || '0';
        keep(copy.layer, name);
        return { ...copy, layer: name };
      });
      visit(entities);
      activeBlocks.delete(blockName);
      const file = meta.file;
      const clipped = meta.clip && meta.position;
      const xref: XrefEntity = {
        ...(e as Omit<InsertEntity, 'type'>),
        type: 'xref',
        name: meta.name,
        ...(meta.sourceUnit ? { sourceUnit: meta.sourceUnit } : {}),
        ...(meta.linetypeUnitFactor ? { linetypeUnitFactor: meta.linetypeUnitFactor } : {}),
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
