/**
 * xbind-lagfarver-01: the layers of an Xref are its own.
 *
 * An attached Xref keeps the layers of the drawing it shows (`XrefEntity.layers`): colour, linetype, lineweight, on,
 * frozen, locked and plot. Its objects are drawn, plotted, snapped and picked with those layers, never with a layer
 * of the same name in the host drawing, as in other CAD programs, where they are the separate `x|A` layers. XBIND
 * keeps them: Bind as `x$0$A`, Insert merged into the host layer of the same name (any letter case), or as a new
 * layer with the Xref's values. Layer 0 and DEFPOINTS are always the host's.
 *
 * An Xref saved before Desk2D kept the table has none: its objects use the host's layers of the same name, as before.
 */

import { tableNameKey } from './tableNames';
import type { CadDocument, CadEntity, Layer, LayerSymbologyOverride, LinetypeDefinition, XrefEntity } from './types';

/** Between a nested Xref's name and its layer in the outer Xref's table (`x|A`), as other programs name them. */
export const NESTED_XREF_LAYER_SEPARATOR = '|';

/** Between the Xref name and the layer or linetype name of a bound Xref (`x$0$A`). */
export const BOUND_XREF_SEPARATOR = '$0$';

/** Layer 0 and DEFPOINTS of a referenced drawing are the host drawing's own. */
export function isHostSharedLayer(name: string | undefined): boolean {
  const k = tableNameKey(name || '0');
  return k === '0' || k === 'DEFPOINTS';
}

/** A layer with an Xref's per-layer override (Xref Manager) applied. */
export function applyLayerSymbologyOverride(layer: Layer, overrides?: Record<string, LayerSymbologyOverride>): Layer {
  if (!overrides) return layer;
  let ov: LayerSymbologyOverride | undefined = Object.prototype.hasOwnProperty.call(overrides, layer.name)
    ? overrides[layer.name]
    : undefined;
  if (!ov) {
    const key = tableNameKey(layer.name);
    for (const k in overrides) {
      if (Object.prototype.hasOwnProperty.call(overrides, k) && tableNameKey(k) === key) {
        ov = overrides[k];
        break;
      }
    }
  }
  if (!ov) return layer;
  return {
    ...layer,
    color: ov.color ?? layer.color,
    ...(ov.color ? { colorAci: undefined, sourceTrueColor: undefined } : {}),
    linetype: ov.linetype ?? layer.linetype,
    ...(ov.linetype ? { linetypeName: undefined } : {}),
    lineweight: ov.lineweight ?? layer.lineweight,
    ...(ov.lineweight !== undefined ? { lineweightDefault: undefined } : {}),
    ...(ov.transparency !== undefined ? { transparency: ov.transparency } : {}),
    visible: ov.visible ?? layer.visible,
    frozen: ov.frozen ?? layer.frozen,
  };
}

/**
 * The layers of `table` (and `nested`, the tables of nested Xrefs) that `entities` use, in the order the objects first
 * use them. Layer 0, DEFPOINTS and names the table does not have are left out; file handles are not copied.
 */
export function usedLayerTable(entities: readonly CadEntity[], table: readonly Layer[], nested: readonly Layer[] = []): Layer[] {
  const byKey = new Map<string, Layer>();
  for (const l of table) {
    const k = tableNameKey(l.name);
    if (!byKey.has(k)) byKey.set(k, l);
  }
  for (const l of nested) byKey.set(tableNameKey(l.name), l);
  const out: Layer[] = [];
  const seen = new Set<string>();
  for (const e of entities) {
    const name = e.layer || '0';
    if (isHostSharedLayer(name)) continue;
    const k = tableNameKey(name);
    if (seen.has(k)) continue;
    seen.add(k);
    const l = byKey.get(k);
    if (!l) continue;
    const { handle: _h, ...copy } = l;
    out.push(copy);
  }
  return out;
}

/** The name a nested Xref's layer gets in the outer Xref: `x|A`. Already nested names (`z|B`) are kept. */
export function nestedXrefLayerName(xrefName: string, layer: string): string {
  if (isHostSharedLayer(layer) || layer.includes(NESTED_XREF_LAYER_SEPARATOR)) return layer;
  return `${xrefName}${NESTED_XREF_LAYER_SEPARATOR}${layer}`;
}

/** The layer an Xref object lands on with XBIND Bind: `x$0$A`; a nested Xref's `y|A` becomes `y$0$A`. */
export function boundXrefLayerName(xrefName: string, layer: string): string {
  const i = layer.lastIndexOf(NESTED_XREF_LAYER_SEPARATOR);
  if (i > 0) return `${layer.slice(0, i)}${BOUND_XREF_SEPARATOR}${layer.slice(i + 1)}`;
  return `${xrefName}${BOUND_XREF_SEPARATOR}${layer}`;
}

/** The layer an Xref object lands on with XBIND Insert: its own name, also for a nested Xref's `y|A`. */
export function insertedXrefLayerName(layer: string): string {
  const i = layer.lastIndexOf(NESTED_XREF_LAYER_SEPARATOR);
  return i > 0 ? layer.slice(i + 1) : layer;
}

/**
 * The linetype name an Xref's own linetype gets in the host drawing: `X$0$MYDASH` (file names are upper case).
 * A name that already is a bound or Xref name (`…$0$…`) is kept, so binding twice never adds a second prefix.
 */
export function boundXrefLinetypeName(xrefName: string, linetype: string): string {
  const u = linetype.toUpperCase();
  return u.includes(BOUND_XREF_SEPARATOR) ? u : `${xrefName.toUpperCase()}${BOUND_XREF_SEPARATOR}${u}`;
}

/**
 * XATTACH of a drawing whose linetype `conflicts` (name → its own pattern) the host names another length: the Xref's
 * layers and objects get the Xref's own name for it (`X$0$MYDASH`), and `patterns` holds those for the host's table,
 * so its dashes keep their own length before and after XBIND, as the `x|MYDASH` linetype does in other programs.
 */
export function withOwnXrefLinetypes(
  xref: XrefEntity,
  conflicts: Readonly<Record<string, number[]>> | undefined,
  /** The attached drawing's `linetypeDefinitions` in this drawing's unit: a renamed one keeps its own (linjetyper-bevares-01). */
  definitions?: Readonly<Record<string, LinetypeDefinition>>,
): { xref: XrefEntity; patterns: Record<string, number[]>; definitions: Record<string, LinetypeDefinition> } {
  const patterns: Record<string, number[]> = {};
  const defs: Record<string, LinetypeDefinition> = {};
  if (!conflicts || Object.keys(conflicts).length === 0) return { xref, patterns, definitions: defs };
  const rename = new Map<string, string>();
  for (const [name, pattern] of Object.entries(conflicts)) {
    const to = boundXrefLinetypeName(xref.name, name);
    if (to === name.toUpperCase()) continue;
    rename.set(name, to);
    patterns[to] = [...pattern];
    const def = definitions && Object.prototype.hasOwnProperty.call(definitions, name) ? definitions[name] : undefined;
    // The new name is the drawing's own spelling now; the description and text or shapes come along.
    if (def) {
      const { name: _spelling, ...rest } = def;
      if (Object.keys(rest).length > 0) defs[to] = rest;
    }
  }
  const fix = <T extends { linetype: string; linetypeName?: string }>(o: T): T => {
    if (o.linetype === 'BYLAYER' || o.linetype === 'BYBLOCK') return o;
    const to = rename.get(o.linetypeName ?? o.linetype);
    return to ? { ...o, linetypeName: to } : o;
  };
  return {
    xref: { ...xref, ...(xref.layers ? { layers: xref.layers.map(fix) } : {}), entities: xref.entities.map(fix) },
    patterns,
    definitions: defs,
  };
}

/** True when the Xref carries its own layer table (Xrefs saved before xbind-lagfarver-01 do not). */
export function xrefHasOwnLayers(xref: Pick<XrefEntity, 'layers'>): boolean {
  return Array.isArray(xref.layers) && xref.layers.length > 0;
}

interface ChildDocCacheEntry {
  doc: CadDocument;
  layers: CadDocument['layers'];
  blocks: CadDocument['blocks'];
  entities: CadDocument['entities'];
  xrefLayers: XrefEntity['layers'];
  xrefOv: XrefEntity['layerOverrides'];
  out: CadDocument;
}
const childDocCache = new WeakMap<XrefEntity, ChildDocCacheEntry>();

/**
 * The drawing an Xref's objects are drawn, plotted, snapped and picked in: the host drawing with the Xref's own layers
 * in place of host layers of the same name (any letter case), and the Xref's layer overrides applied. Returns `doc`
 * itself when the Xref has neither. Cached per Xref object and drawing, so a frame costs one lookup per Xref.
 */
export function xrefChildDoc(doc: CadDocument, xref: XrefEntity): CadDocument {
  const own = xref.layers;
  const ov = xref.layerOverrides;
  const hasOwn = !!own && own.length > 0;
  const hasOv = !!ov && Object.keys(ov).length > 0;
  if (!hasOwn && !hasOv) return doc;
  const hit = childDocCache.get(xref);
  if (
    hit &&
    hit.doc === doc &&
    hit.layers === doc.layers &&
    hit.blocks === doc.blocks &&
    hit.entities === doc.entities &&
    hit.xrefLayers === own &&
    hit.xrefOv === ov
  ) {
    return hit.out;
  }
  let layers: Layer[] = doc.layers;
  if (hasOwn) {
    const byKey = new Map<string, Layer>();
    for (const l of own!) if (!isHostSharedLayer(l.name)) byKey.set(tableNameKey(l.name), l);
    const used = new Set<string>();
    layers = doc.layers.map((l) => {
      const k = tableNameKey(l.name);
      const x = byKey.get(k);
      if (!x) return l;
      used.add(k);
      return x;
    });
    for (const [k, l] of byKey) if (!used.has(k)) layers.push(l);
  }
  if (hasOv) layers = layers.map((l) => applyLayerSymbologyOverride(l, ov));
  const out: CadDocument = { ...doc, layers };
  childDocCache.set(xref, { doc, layers: doc.layers, blocks: doc.blocks, entities: doc.entities, xrefLayers: own, xrefOv: ov, out });
  return out;
}
