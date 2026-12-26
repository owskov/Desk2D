/**
 * xref-lag-i-laglisten-01: the layers of an Xref in the host drawing, as `x|A`.
 *
 * Facit (another CAD program's console, synthetic files): an attached Xref `x` adds the layers `x|A`, `x|Wall` … to the
 * host's layer list. They can be turned off, frozen and given another colour, linetype or lineweight in the host
 * without changing the Xref's file, and keep it on Reload (VISRETAIN 1; VISRETAIN 0 resets them). They can never be
 * made current, renamed or deleted, and the host's own `A` never affects `x|A`. The same file attached twice is one
 * Xref with two insertions (`Xref "x" has already been defined. Using existing definition.`).
 *
 * Desk2D keeps the host's settings of `x|A` in `XrefEntity.layerOverrides["A"]`, the same on every insertion of `x`
 * (`setXrefLayerProps` changes them all). A viewport freezes or colours one as `x|A` in `frozenLayers` and
 * `layerOverrides`, which `viewportDocument` turns into the overrides its Xrefs are drawn with.
 */

import { getLayer } from './colors';
import { tableNameKey } from './tableNames';
import { applyLayerSymbologyOverride, isHostSharedLayer, nestedXrefLayerName, NESTED_XREF_LAYER_SEPARATOR } from './xrefLayers';
import type { CadDocument, CadEntity, Layer, LayerSymbologyOverride, PaperViewport, XrefEntity } from './types';

/** One layer of an Xref as the host shows it. */
export interface XrefLayerRow {
  /** The layer's name in the Xref's own drawing (a nested Xref's `y|C` stays `y|C`). */
  source: string;
  /** Its name in the host: `x|A` (`y|C` for a nested Xref's layer). */
  qualified: string;
  /** The Xref's own values (from its file). */
  base: Layer;
  /** With the host's settings applied: what is drawn. */
  effective: Layer;
  /** Objects of one insertion on this layer. */
  count: number;
}

/** All insertions of one Xref (the same name), and its layers. */
export interface XrefLayerGroup {
  name: string;
  fileName: string;
  /** Every insertion (model space, sheets and blocks), in drawing order. */
  ids: string[];
  loaded: boolean;
  layers: XrefLayerRow[];
}

/** Browsers normally expose only a basename. Never guess which group or which selected file to use. */
export function planXrefReloads<T extends { name: string }>(groups: readonly XrefLayerGroup[], files: readonly T[]) {
  const key = (n: string) => tableNameKey(n.replace(/\\/g, '/').split('/').pop() ?? n);
  const matches: { group: XrefLayerGroup; file: T }[] = [];
  const ambiguous: string[] = [];
  const unknown: string[] = [];
  const byName = new Map<string, T[]>();
  for (const file of files) {
    const name = key(file.name);
    const list = byName.get(name);
    if (list) list.push(file);
    else byName.set(name, [file]);
  }
  for (const [name, selected] of byName) {
    const targets = groups.filter(g => key(g.fileName) === name);
    if (!targets.length) unknown.push(selected[0].name);
    else if (targets.length !== 1 || selected.length !== 1) ambiguous.push(...targets.map(g => g.name));
    else matches.push({ group: targets[0], file: selected[0] });
  }
  return { matches, ambiguous, unknown };
}

/** The host's settings that may be changed on an Xref layer. */
export type XrefLayerPatch = Partial<Pick<Layer, 'color' | 'linetype' | 'lineweight' | 'transparency' | 'visible' | 'frozen'>>;

const OVERRIDE_KEYS = ['color', 'linetype', 'lineweight', 'transparency', 'visible', 'frozen'] as const;

const own = (o: object | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** Every Xref in the drawing: model space, sheets and block definitions. */
export function forEachXref(doc: CadDocument, visit: (x: XrefEntity) => void): void {
  const walk = (list: readonly CadEntity[] | undefined) => {
    if (!list) return;
    for (const e of list) if (e.type === 'xref') visit(e);
  };
  walk(doc.entities);
  for (const l of doc.layouts ?? []) walk(l.paperEntities);
  for (const b of Object.values(doc.blocks ?? {})) walk(b?.entities);
}

/** The Xref's layers that its objects use, with the values from its file (or, for an old Xref, the host's). */
function baseLayersOf(doc: CadDocument, x: XrefEntity): Layer[] {
  if (x.layers && x.layers.length > 0) return x.layers.filter((l) => !isHostSharedLayer(l.name));
  // An Xref saved before Desk2D kept its table (xbind-lagfarver-01): the host's layer of that name, as it is drawn.
  const out: Layer[] = [];
  const seen = new Set<string>();
  for (const ch of x.entities) {
    const name = ch.layer || '0';
    const k = tableNameKey(name);
    if (isHostSharedLayer(name) || seen.has(k)) continue;
    seen.add(k);
    const host = getLayer(doc, name);
    out.push(host && tableNameKey(host.name) === k ? { ...host, name } : {
      name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true,
    });
  }
  return out;
}

const groupCache = new WeakMap<CadDocument, XrefLayerGroup[]>();

/** The Xrefs of the drawing, one group per name (any letter case), with their layers as the host shows them. */
export function xrefLayerGroups(doc: CadDocument): XrefLayerGroup[] {
  const hit = groupCache.get(doc);
  if (hit) return hit;
  const byKey = new Map<string, { group: XrefLayerGroup; first: XrefEntity }>();
  forEachXref(doc, (x) => {
    const k = tableNameKey(x.name);
    const g = byKey.get(k);
    if (g) {
      g.group.ids.push(x.id);
      g.group.loaded = g.group.loaded || x.loaded;
      return;
    }
    byKey.set(k, { group: { name: x.name, fileName: x.fileName, ids: [x.id], loaded: x.loaded, layers: [] }, first: x });
  });
  const out: XrefLayerGroup[] = [];
  for (const { group, first } of byKey.values()) {
    const counts = new Map<string, number>();
    for (const ch of first.entities) {
      const k = tableNameKey(ch.layer || '0');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    group.layers = baseLayersOf(doc, first).map((base) => ({
      source: base.name,
      qualified: nestedXrefLayerName(first.name, base.name),
      base,
      effective: applyLayerSymbologyOverride(base, first.layerOverrides),
      count: counts.get(tableNameKey(base.name)) ?? 0,
    }));
    out.push(group);
  }
  groupCache.set(doc, out);
  return out;
}

/** True when the name is an Xref layer of this drawing (`x|A`), which cannot be current, renamed or deleted. */
export function isXrefLayerName(doc: CadDocument, name: string): boolean {
  return name.includes(NESTED_XREF_LAYER_SEPARATOR) && findXrefLayer(doc, name) !== undefined;
}

/** The Xref and its layer for `x|A` (any letter case). */
export function findXrefLayer(doc: CadDocument, qualified: string): { group: XrefLayerGroup; row: XrefLayerRow } | undefined {
  const k = tableNameKey(qualified);
  for (const group of xrefLayerGroups(doc)) {
    for (const row of group.layers) if (tableNameKey(row.qualified) === k) return { group, row };
  }
  return undefined;
}

/** A layer name pattern with `*` and `?` (as VPLAYER and -LAYER take them), matched in any letter case. */
function wildcard(pattern: string): RegExp {
  const src = tableNameKey(pattern).replace(/[.+^${}()[\]\\|]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${src}$`);
}

/** The Xref layers a name or pattern names: `x|A`, `x|*`, `*|WALL`. */
export function matchXrefLayers(doc: CadDocument, pattern: string): { group: XrefLayerGroup; row: XrefLayerRow }[] {
  if (!pattern.includes(NESTED_XREF_LAYER_SEPARATOR) && !/[*?]/.test(pattern)) return [];
  const re = wildcard(pattern.trim());
  const out: { group: XrefLayerGroup; row: XrefLayerRow }[] = [];
  for (const group of xrefLayerGroups(doc)) {
    for (const row of group.layers) if (re.test(tableNameKey(row.qualified))) out.push({ group, row });
  }
  return out;
}

/** The overrides with `patch` applied; a value equal to the Xref's own is dropped, so its file decides again. */
function patchOverrides(
  overrides: Record<string, LayerSymbologyOverride> | undefined,
  base: Layer | undefined,
  source: string,
  patch: XrefLayerPatch,
): Record<string, LayerSymbologyOverride> | undefined {
  const next: Record<string, LayerSymbologyOverride> = { ...(overrides ?? {}) };
  const cur: LayerSymbologyOverride = { ...(own(next, source) ? next[source] : {}) };
  for (const key of OVERRIDE_KEYS) {
    if (!own(patch, key)) continue;
    const value = patch[key];
    const same = base && (key === 'color' ? String(base.color).toLowerCase() === String(value).toLowerCase() : base[key] === value);
    if (value === undefined || same) delete (cur as Record<string, unknown>)[key];
    else (cur as Record<string, unknown>)[key] = value;
  }
  if (Object.keys(cur).length > 0) next[source] = cur;
  else delete next[source];
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Each Xref of the drawing changed by `fn` (model space, sheets, blocks); the drawing is unchanged when none is. */
export function mapXrefs(doc: CadDocument, fn: (x: XrefEntity) => XrefEntity): CadDocument {
  let changed = false;
  const mapList = (list: CadEntity[]): CadEntity[] => {
    let hit = false;
    const out = list.map((e) => {
      if (e.type !== 'xref') return e;
      const n = fn(e);
      if (n !== e) hit = true;
      return n;
    });
    if (!hit) return list;
    changed = true;
    return out;
  };
  const entities = mapList(doc.entities);
  const layouts = doc.layouts?.map((l) => {
    if (!l.paperEntities) return l;
    const p = mapList(l.paperEntities);
    return p === l.paperEntities ? l : { ...l, paperEntities: p };
  });
  let blocks = doc.blocks;
  for (const [name, b] of Object.entries(doc.blocks ?? {})) {
    if (!b) continue;
    const list = mapList(b.entities);
    if (list !== b.entities) blocks = { ...(blocks === doc.blocks ? { ...doc.blocks } : blocks), [name]: { ...b, entities: list } };
  }
  if (!changed) return doc;
  return { ...doc, entities, ...(layouts ? { layouts } : {}), blocks };
}

/**
 * The host's settings of Xref layers: `patch` on the layers `sources` of the Xref `xrefName`, on every insertion of
 * it. The Xref's file is not changed. A layer can be named by its qualified name too (`x|A`).
 */
export function setXrefLayerProps(doc: CadDocument, xrefName: string, sources: readonly string[], patch: XrefLayerPatch): CadDocument {
  const key = tableNameKey(xrefName);
  const group = xrefLayerGroups(doc).find((g) => tableNameKey(g.name) === key);
  if (!group) return doc;
  const rows = sources
    .map((s) => group.layers.find((r) => tableNameKey(r.source) === tableNameKey(s) || tableNameKey(r.qualified) === tableNameKey(s)))
    .filter((r): r is XrefLayerRow => !!r);
  if (rows.length === 0) return doc;
  return mapXrefs(doc, (x) => {
    if (tableNameKey(x.name) !== key) return x;
    let ov = x.layerOverrides;
    for (const r of rows) ov = patchOverrides(ov, r.base, r.source, patch);
    if (JSON.stringify(ov ?? {}) === JSON.stringify(x.layerOverrides ?? {})) return x;
    const { layerOverrides: _old, ...rest } = x;
    return (ov ? { ...rest, layerOverrides: ov } : rest) as XrefEntity;
  });
}

/** `patch` on Xref layers named by qualified name (`x|A`), grouped per Xref, as one change. */
export function setXrefLayersByName(doc: CadDocument, qualified: readonly string[], patch: XrefLayerPatch): CadDocument {
  const bySource = new Map<string, { name: string; sources: string[] }>();
  for (const q of qualified) {
    const hit = findXrefLayer(doc, q);
    if (!hit) continue;
    const k = tableNameKey(hit.group.name);
    const g = bySource.get(k) ?? { name: hit.group.name, sources: [] };
    g.sources.push(hit.row.source);
    bySource.set(k, g);
  }
  let out = doc;
  for (const g of bySource.values()) out = setXrefLayerProps(out, g.name, g.sources, patch);
  return out;
}

/** `patch` on every Xref layer of the drawing (LAYON, LAYTHW, LAYISO). */
export function setAllXrefLayers(doc: CadDocument, patch: XrefLayerPatch): CadDocument {
  let out = doc;
  for (const g of xrefLayerGroups(doc)) out = setXrefLayerProps(out, g.name, g.layers.map((r) => r.source), patch);
  return out;
}

/** The Xref layers as rows of a layer table (`x|A`, effective values): a layer state snapshot (LAYISO). */
export function xrefLayerSnapshot(doc: CadDocument): Layer[] {
  const out: Layer[] = [];
  for (const g of xrefLayerGroups(doc)) for (const r of g.layers) out.push({ ...r.effective, name: r.qualified });
  return out;
}

/** Back to a snapshot of `xrefLayerSnapshot`: on and frozen. Other layers stay. */
export function restoreXrefLayerSnapshot(doc: CadDocument, snapshot: readonly Layer[]): CadDocument {
  let out = doc;
  for (const saved of snapshot) {
    if (!saved.name.includes(NESTED_XREF_LAYER_SEPARATOR)) continue;
    const hit = findXrefLayer(out, saved.name);
    if (!hit) continue;
    out = setXrefLayerProps(out, hit.group.name, [hit.row.source], { visible: saved.visible, frozen: saved.frozen });
  }
  return out;
}

/** The lower-case `x|A` names a viewport freezes, mapped to the Xref `x`'s own layer names ("a"), or null. */
function viewportStateFor(
  x: XrefEntity,
  frozen: ReadonlySet<string>,
  overrides: Record<string, LayerSymbologyOverride> | undefined,
): Record<string, LayerSymbologyOverride> | null {
  let out: Record<string, LayerSymbologyOverride> | null = null;
  let byQualified: Map<string, string> | null = null;
  const sourceOf = (qualifiedLower: string): string | undefined => {
    if (!byQualified) {
      byQualified = new Map();
      const add = (n: string) => {
        if (!isHostSharedLayer(n)) byQualified!.set(nestedXrefLayerName(x.name, n).toLowerCase(), n);
      };
      for (const ch of x.entities) add(ch.layer || '0');
      for (const l of x.layers ?? []) add(l.name);
    }
    return byQualified.get(qualifiedLower);
  };
  for (const f of frozen) {
    if (!f.includes(NESTED_XREF_LAYER_SEPARATOR)) continue;
    const src = sourceOf(f);
    if (src === undefined) continue;
    out ??= {};
    out[src] = { ...(out[src] ?? {}), frozen: true };
  }
  for (const [name, ov] of Object.entries(overrides ?? {})) {
    if (!name.includes(NESTED_XREF_LAYER_SEPARATOR) || !ov) continue;
    const src = sourceOf(name.toLowerCase());
    if (src === undefined) continue;
    const { visible: _v, frozen: _f, ...look } = ov;
    if (Object.keys(look).length === 0) continue;
    out ??= {};
    out[src] = { ...(out[src] ?? {}), ...look };
  }
  return out;
}

const vpDocCache = new WeakMap<CadDocument, Map<string, CadDocument>>();

/** True when a viewport names an Xref layer (`x|A`) in its frozen list or overrides. */
function namesXrefLayer(vp: Pick<PaperViewport, 'frozenLayers' | 'layerOverrides'>): boolean {
  for (const n of vp.frozenLayers ?? []) if (n.includes(NESTED_XREF_LAYER_SEPARATOR)) return true;
  for (const n of Object.keys(vp.layerOverrides ?? {})) if (n.includes(NESTED_XREF_LAYER_SEPARATOR)) return true;
  return false;
}

/**
 * The drawing as one viewport shows it: the viewport's layer overrides on the host's layers, and its `x|A` freezes
 * and colours on the Xrefs (the host's `A` is untouched). The drawing itself when the viewport changes nothing.
 * Cached per drawing and viewport settings, so a redraw does not copy the drawing again.
 */
export function viewportDocument(doc: CadDocument, vp: Pick<PaperViewport, 'frozenLayers' | 'layerOverrides'>): CadDocument {
  const hostOv = vp.layerOverrides && Object.keys(vp.layerOverrides).length > 0 ? vp.layerOverrides : undefined;
  const xrefs = namesXrefLayer(vp);
  if (!hostOv && !xrefs) return doc;
  const key = JSON.stringify([xrefs ? [...(vp.frozenLayers ?? [])].map((n) => n.toLowerCase()).sort() : [], hostOv ?? {}]);
  let perDoc = vpDocCache.get(doc);
  const hit = perDoc?.get(key);
  if (hit) return hit;
  let out: CadDocument = hostOv
    ? { ...doc, layers: doc.layers.map((l) => (l.name.includes(NESTED_XREF_LAYER_SEPARATOR) ? l : applyLayerSymbologyOverride(l, hostOv))) }
    : doc;
  if (xrefs) {
    const frozen = new Set((vp.frozenLayers ?? []).map((n) => n.toLowerCase()));
    out = mapXrefs(out, (x) => {
      const state = viewportStateFor(x, frozen, vp.layerOverrides);
      if (!state) return x;
      const merged: Record<string, LayerSymbologyOverride> = { ...(x.layerOverrides ?? {}) };
      for (const [src, ov] of Object.entries(state)) merged[src] = { ...(merged[src] ?? {}), ...ov };
      return { ...x, layerOverrides: merged };
    });
    if (out === doc) out = { ...doc };
  }
  if (!perDoc) vpDocCache.set(doc, (perDoc = new Map()));
  if (perDoc.size > 32) perDoc.clear();
  perDoc.set(key, out);
  return out;
}

const sharedFrozenCache = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
const EMPTY: ReadonlySet<string> = new Set();

/**
 * The names of a viewport's frozen set that reach the objects inside an Xref with its own layers: only the host's
 * layer 0 and DEFPOINTS. The host's `A` frozen in a viewport never hides the Xref's `A` (that is `x|A`).
 */
export function xrefChildFrozen(frozen: ReadonlySet<string> | undefined, x: Pick<XrefEntity, 'layers'>): ReadonlySet<string> | undefined {
  if (!frozen || frozen.size === 0 || !(x.layers && x.layers.length > 0)) return frozen;
  const hit = sharedFrozenCache.get(frozen);
  if (hit) return hit;
  let out: Set<string> | null = null;
  for (const f of frozen) if (isHostSharedLayer(f)) (out ??= new Set()).add(f);
  const res = out ?? EMPTY;
  sharedFrozenCache.set(frozen, res);
  return res;
}
