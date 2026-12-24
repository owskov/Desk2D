/**
 * Names of blocks, layers, text styles and dimension styles.
 *
 * A name is stored exactly as the user typed it ("Manometr", "Säkring", "Walls"). Two names are the same name when
 * they differ only in letter case: "Dør", "DØR" and "dør" are one name. The comparison never depends on the language
 * setting of the app or the computer, and the Turkish letters i, I, İ and ı all count as the same letter, so a name can
 * never exist twice in spellings another program or language would treat as equal.
 *
 * `renameNamedObject` (RENAME) gives a block, layer or style a new name and moves every reference to it in one step.
 */

import type { CadDocument, CadEntity, DimStyle, Layer, LayerSymbologyOverride, TextStyle } from './types';

/** Locale-independent key: equal for names that differ only in letter case or Unicode composition. */
export function tableNameKey(name: string): string {
  return name.trim().normalize('NFC').replace(/[İı]/g, 'i').toUpperCase().normalize('NFC');
}

export function sameTableName(a: string, b: string): boolean {
  return tableNameKey(a) === tableNameKey(b);
}

/** The existing spelling of `typed` among `names`, or undefined when no name matches. */
export function findTableName(names: Iterable<string>, typed: string): string | undefined {
  const key = tableNameKey(typed);
  if (!key) return undefined;
  for (const name of names) if (tableNameKey(name) === key) return name;
  return undefined;
}

/**
 * What a name typed for a new block or layer becomes: the spelling already in the drawing when the name exists
 * (`existing: true`), otherwise the name exactly as typed, trimmed. Never changes the letter case of a new name.
 */
export function resolveNewTableName(names: Iterable<string>, typed: string): { readonly name: string; readonly existing: boolean } {
  const hit = findTableName(names, typed);
  return hit === undefined ? { name: typed.trim(), existing: false } : { name: hit, existing: true };
}

/** Characters DXF and DWG symbol table names cannot hold. */
const INVALID_TABLE_NAME = /[<>/\\":;?*|=,`\x00-\x1f]/;

/** True when `name` can be the name of a block, layer or style in DXF and DWG. */
export function isValidTableName(name: string): boolean {
  const n = name.trim();
  return n.length > 0 && n.length <= 255 && !INVALID_TABLE_NAME.test(n) && !n.startsWith('*');
}

export type NamedTableKind = 'block' | 'layer' | 'textstyle' | 'dimstyle';

/** Names the user can rename, in drawing order. Anonymous blocks (*U…) and layout blocks are left out. */
export function tableNamesOf(doc: CadDocument, kind: NamedTableKind): string[] {
  switch (kind) {
    case 'block':
      return Object.keys(doc.blocks).filter((n) => !n.startsWith('*'));
    case 'layer':
      return doc.layers.map((l) => l.name);
    case 'textstyle':
      return (doc.textStyles ?? []).map((s) => s.name);
    case 'dimstyle':
      return dimStylesOf(doc).map((s) => s.name);
  }
}

function dimStylesOf(doc: CadDocument): DimStyle[] {
  const list = doc.dimStyles ?? [];
  return list.some((s) => sameTableName(s.name, doc.dimStyle.name)) ? list : [doc.dimStyle, ...list];
}

/** Names that must keep their spelling: layer 0 and DEFPOINTS, the Standard text style. */
function isProtectedName(kind: NamedTableKind, name: string): boolean {
  const key = tableNameKey(name);
  if (kind === 'layer') return key === '0' || key === 'DEFPOINTS';
  if (kind === 'textstyle') return key === 'STANDARD';
  return false;
}

export type RenameRefusal = 'missing' | 'invalid' | 'taken' | 'protected' | 'unchanged';

export type RenameResult =
  | { readonly ok: true; readonly doc: CadDocument; readonly from: string; readonly to: string }
  | { readonly ok: false; readonly reason: RenameRefusal; readonly from?: string; readonly to?: string; readonly existing?: string };

/** Replaces every entity in the drawing through `fn`, keeping arrays that did not change. */
function mapAllEntities(doc: CadDocument, fn: (e: CadEntity) => CadEntity): CadDocument {
  const mapList = (list: CadEntity[]): CadEntity[] => {
    let out: CadEntity[] | null = null;
    for (let i = 0; i < list.length; i++) {
      const next = fn(list[i]);
      if (next !== list[i]) {
        if (!out) out = list.slice();
        out[i] = next;
      }
    }
    return out ?? list;
  };
  const entities = mapList(doc.entities);
  let blocksChanged = false;
  const blocks: CadDocument['blocks'] = {};
  for (const [key, def] of Object.entries(doc.blocks)) {
    const ents = mapList(def.entities);
    blocks[key] = ents === def.entities ? def : { ...def, entities: ents };
    if (ents !== def.entities) blocksChanged = true;
  }
  let layoutsChanged = false;
  const layouts = doc.layouts.map((l) => {
    if (!l.paperEntities) return l;
    const pe = mapList(l.paperEntities);
    if (pe === l.paperEntities) return l;
    layoutsChanged = true;
    return { ...l, paperEntities: pe };
  });
  let tracesChanged = false;
  const traces = doc.traces?.map((t) => {
    const te = mapList(t.entities);
    if (te === t.entities) return t;
    tracesChanged = true;
    return { ...t, entities: te };
  });
  return {
    ...doc,
    entities,
    blocks: blocksChanged ? blocks : doc.blocks,
    layouts: layoutsChanged ? layouts : doc.layouts,
    ...(tracesChanged && traces ? { traces } : {}),
  };
}

function renameKeyOf<T>(rec: Record<string, T> | undefined, matches: (k: string) => boolean, to: string): Record<string, T> | undefined {
  if (!rec || !Object.keys(rec).some(matches)) return rec;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) out[matches(k) ? to : k] = v;
  return out;
}

function renameBlock(doc: CadDocument, from: string, to: string): CadDocument {
  const blocks: CadDocument['blocks'] = {};
  for (const [key, def] of Object.entries(doc.blocks)) {
    if (key === from) blocks[to] = { ...def, name: to };
    else blocks[key] = def;
  }
  const remap = (e: CadEntity): CadEntity => {
    if (e.type === 'insert' && e.blockName === from) return { ...e, blockName: to };
    if (e.type === 'leader' && e.blockName === from) return { ...e, blockName: to };
    return e;
  };
  return mapAllEntities({ ...doc, blocks }, remap);
}

function renameLayer(doc: CadDocument, from: string, to: string): CadDocument {
  const fromKey = tableNameKey(from);
  const isFrom = (n: string | undefined): boolean => n !== undefined && tableNameKey(n) === fromKey;
  const remapOverrides = (o: Record<string, LayerSymbologyOverride> | undefined) => renameKeyOf(o, isFrom, to);
  const remap = (e: CadEntity): CadEntity => {
    let next: CadEntity = isFrom(e.layer) ? { ...e, layer: to } : e;
    if (next.type === 'insert' && next.attributeOverrides && Object.values(next.attributeOverrides).some((o) => isFrom(o.layer))) {
      const ov: NonNullable<typeof next.attributeOverrides> = {};
      for (const [tag, o] of Object.entries(next.attributeOverrides)) ov[tag] = isFrom(o.layer) ? { ...o, layer: to } : o;
      next = { ...next, attributeOverrides: ov };
    }
    if (next.type === 'xref' && next.layerOverrides) {
      const lo = remapOverrides(next.layerOverrides);
      if (lo !== next.layerOverrides) next = { ...next, layerOverrides: lo };
    }
    if (next.type === 'table' && next.worksheetBinding && isFrom(next.worksheetBinding.filterLayer)) {
      next = { ...next, worksheetBinding: { ...next.worksheetBinding, filterLayer: to } };
    }
    return next;
  };
  const layers: Layer[] = doc.layers.map((l) => (isFrom(l.name) ? { ...l, name: to } : l));
  const blocks: CadDocument['blocks'] = {};
  for (const [key, def] of Object.entries(doc.blocks)) {
    blocks[key] = def.attDefs?.some((a) => isFrom(a.layer))
      ? { ...def, attDefs: def.attDefs.map((a) => (isFrom(a.layer) ? { ...a, layer: to } : a)) }
      : def;
  }
  const layouts = doc.layouts.map((l) =>
    l.viewports
      ? {
          ...l,
          viewports: l.viewports.map((vp) => ({
            ...vp,
            frozenLayers: vp.frozenLayers.map((n) => (isFrom(n) ? to : n)),
            ...(vp.layerOverrides ? { layerOverrides: remapOverrides(vp.layerOverrides) } : {}),
          })),
        }
      : l,
  );
  const layerStates = doc.layerStates?.map((s) =>
    s.layers.some((l) => isFrom(l.name)) ? { ...s, layers: s.layers.map((l) => (isFrom(l.name) ? { ...l, name: to } : l)) } : s,
  );
  return mapAllEntities(
    {
      ...doc,
      layers,
      blocks,
      layouts,
      currentLayer: isFrom(doc.currentLayer) ? to : doc.currentLayer,
      ...(layerStates ? { layerStates } : {}),
    },
    remap,
  );
}

function renameTextStyle(doc: CadDocument, from: string, to: string): CadDocument {
  const fromKey = tableNameKey(from);
  const isFrom = (n: string | undefined): boolean => n !== undefined && tableNameKey(n) === fromKey;
  const remap = (e: CadEntity): CadEntity => {
    if ((e.type === 'text' || e.type === 'mtext') && isFrom(e.styleName)) return { ...e, styleName: to };
    if (e.type === 'insert' && e.attributeOverrides && Object.values(e.attributeOverrides).some((o) => isFrom(o.styleName))) {
      const ov: NonNullable<typeof e.attributeOverrides> = {};
      for (const [tag, o] of Object.entries(e.attributeOverrides)) ov[tag] = isFrom(o.styleName) ? { ...o, styleName: to } : o;
      return { ...e, attributeOverrides: ov };
    }
    return e;
  };
  const textStyles: TextStyle[] | undefined = doc.textStyles?.map((s) => (isFrom(s.name) ? { ...s, name: to } : s));
  const blocks: CadDocument['blocks'] = {};
  for (const [key, def] of Object.entries(doc.blocks)) {
    blocks[key] = def.attDefs?.some((a) => isFrom(a.styleName))
      ? { ...def, attDefs: def.attDefs.map((a) => (isFrom(a.styleName) ? { ...a, styleName: to } : a)) }
      : def;
  }
  return mapAllEntities(
    {
      ...doc,
      blocks,
      ...(textStyles ? { textStyles } : {}),
      ...(doc.currentTextStyle !== undefined ? { currentTextStyle: isFrom(doc.currentTextStyle) ? to : doc.currentTextStyle } : {}),
    },
    remap,
  );
}

function renameDimStyle(doc: CadDocument, from: string, to: string): CadDocument {
  const fromKey = tableNameKey(from);
  const isFrom = (n: string | undefined): boolean => n !== undefined && tableNameKey(n) === fromKey;
  const remap = (e: CadEntity): CadEntity => (e.type === 'dimension' && isFrom(e.styleName) ? { ...e, styleName: to } : e);
  return mapAllEntities(
    {
      ...doc,
      dimStyle: isFrom(doc.dimStyle.name) ? { ...doc.dimStyle, name: to } : doc.dimStyle,
      ...(doc.dimStyles ? { dimStyles: doc.dimStyles.map((s) => (isFrom(s.name) ? { ...s, name: to } : s)) } : {}),
    },
    remap,
  );
}

/**
 * Gives a block, layer, text style or dimension style a new name. Every reference follows: insertions, MLEADER
 * blocks, objects on the layer, attribute definitions and overrides, viewport layer settings, layer states, the
 * current layer and current styles. A change of letter case only ("MANOMETR" → "Manometr") is allowed. The new name is
 * refused when it is empty, holds a character DXF/DWG names cannot hold, or is the name of another object.
 */
export function renameNamedObject(doc: CadDocument, kind: NamedTableKind, oldName: string, newName: string): RenameResult {
  const names = tableNamesOf(doc, kind);
  const from = names.includes(oldName) ? oldName : findTableName(names, oldName);
  if (!from) return { ok: false, reason: 'missing', from: oldName.trim() };
  const to = newName.trim();
  if (!isValidTableName(to)) return { ok: false, reason: 'invalid', from, to };
  if (to === from) return { ok: false, reason: 'unchanged', from, to };
  if (isProtectedName(kind, from)) return { ok: false, reason: 'protected', from, to };
  const clash = names.find((n) => n !== from && sameTableName(n, to));
  if (clash) return { ok: false, reason: 'taken', from, to, existing: clash };
  const next =
    kind === 'block' ? renameBlock(doc, from, to)
    : kind === 'layer' ? renameLayer(doc, from, to)
    : kind === 'textstyle' ? renameTextStyle(doc, from, to)
    : renameDimStyle(doc, from, to);
  return { ok: true, doc: { ...next, modifiedAt: new Date().toISOString() }, from, to };
}
