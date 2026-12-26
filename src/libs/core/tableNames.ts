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

import type { CadDocument, CadEntity, CadUnit, DimStyle, Layer, LayerSymbologyOverride, TextStyle } from './types';
import { fitDimDisplay, fitInsertedDimension } from './dimensionUnits';

/** Locale-independent key: equal for names that differ only in letter case or Unicode composition. */
export function tableNameKey(name: string): string {
  return name.trim().normalize('NFC').replace(/[İı]/g, 'i').toLowerCase().toUpperCase().normalize('NFC');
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

/** True for the spellings of a name whose references move. */
type NameMatch = (name: string | undefined) => boolean;

/** Every spelling of `name` (RENAME). */
function anySpelling(name: string): NameMatch {
  const key = tableNameKey(name);
  return (n) => n !== undefined && tableNameKey(n) === key;
}

/** Only `name` as spelled (a second spelling of a name that is moved away from the first). */
function exactly(name: string): NameMatch {
  return (n) => n === name;
}

function renameBlock(doc: CadDocument, from: string, to: string): CadDocument {
  const blocks: CadDocument['blocks'] = {};
  for (const [key, def] of Object.entries(doc.blocks)) {
    if (key === from) blocks[to] = { ...def, name: to };
    else blocks[key] = def;
  }
  return remapBlockReferences({ ...doc, blocks }, from, to);
}

/** Insertions and MLEADER blocks that name `from` name `to` (spelled exactly: block names are table keys). */
function remapBlockReferences(doc: CadDocument, from: string, to: string): CadDocument {
  const remap = (e: CadEntity): CadEntity => {
    if (e.type === 'insert' && e.blockName === from) return { ...e, blockName: to };
    if (e.type === 'leader' && e.blockName === from) return { ...e, blockName: to };
    return e;
  };
  return mapAllEntities(doc, remap);
}

function renameLayer(doc: CadDocument, isFrom: NameMatch, to: string): CadDocument {
  const remapOverrides = (o: Record<string, LayerSymbologyOverride> | undefined) => renameKeyOf(o, isFrom, to);
  const remap = (e: CadEntity): CadEntity => {
    let next: CadEntity = isFrom(e.layer) ? { ...e, layer: to } : e;
    if (next.type === 'insert' && next.attributeOverrides && Object.values(next.attributeOverrides).some((o) => isFrom(o.layer))) {
      const ov: NonNullable<typeof next.attributeOverrides> = {};
      for (const [tag, o] of Object.entries(next.attributeOverrides)) ov[tag] = isFrom(o.layer) ? { ...o, layer: to } : o;
      next = { ...next, attributeOverrides: ov };
    }
    // An Xref with its own layer table (xbind-lagfarver-01) keeps its overrides: they name its own layers, not this one.
    if (next.type === 'xref' && next.layerOverrides && !next.layers?.length) {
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
  const dimLayer = doc.settings?.dimLayer?.trim();
  const settings =
    doc.settings && dimLayer && dimLayer !== '.' && isFrom(dimLayer)
      ? { ...doc.settings, dimLayer: to }
      : doc.settings;
  return mapAllEntities(
    {
      ...doc,
      layers,
      blocks,
      layouts,
      ...(settings !== doc.settings ? { settings } : {}),
      currentLayer: isFrom(doc.currentLayer) ? to : doc.currentLayer,
      ...(layerStates ? { layerStates } : {}),
    },
    remap,
  );
}

function renameTextStyle(doc: CadDocument, isFrom: NameMatch, to: string): CadDocument {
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

function renameDimStyle(doc: CadDocument, isFrom: NameMatch, to: string): CadDocument {
  const remap = (e: CadEntity): CadEntity =>
    (e.type === 'dimension' || e.type === 'tolerance') && isFrom(e.styleName) ? { ...e, styleName: to } : e;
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
    : kind === 'layer' ? renameLayer(doc, anySpelling(from), to)
    : kind === 'textstyle' ? renameTextStyle(doc, anySpelling(from), to)
    : renameDimStyle(doc, anySpelling(from), to);
  return { ok: true, doc: { ...next, modifiedAt: new Date().toISOString() }, from, to };
}

// ─── Names that differ only in letter case (lag-navne-store-smaa-01) ────────────────────────────────────────────────
//
// A DXF or DWG can hold the layers "Wall" (red) and "WALL" (green). Desk2D and other CAD programs treat them as one
// name: other programs keep the first record and drop the second, with its color, linetype and the rest. Desk2D keeps
// both instead. When the two records are the same apart from the spelling, and other programs would see one name,
// they become one (the first spelling) and the objects on the second follow; otherwise the second gets a new name of
// its own ("WALL (2)") and keeps its objects and properties. Opening, Paste and saving say what changed.

export interface TableNameCaseChange {
  readonly kind: NamedTableKind;
  /** The second spelling, as the file or the source drawing has it. */
  readonly from: string;
  /** The first spelling it joined (`merged`), or its new name. */
  readonly to: string;
  readonly merged: boolean;
}

export interface TableNameCaseResult {
  readonly doc: CadDocument;
  readonly changes: readonly TableNameCaseChange[];
}

/**
 * The name as other CAD programs compare it, measured with AutoCAD LT 2027: one letter for one letter, so "dør" and
 * "DØR" are one name, while "Straße" and "STRASSE" (which AUDIT reports as a duplicate) and the Turkish i/ı/İ pairs
 * are not. Only names that are equal here and in `tableNameKey` can become one: everything else is kept apart.
 */
function letterForLetterKey(name: string): string {
  let out = '';
  for (const ch of name.trim().normalize('NFC')) {
    const up = ch === 'ı' || ch === 'İ' ? ch : ch.toUpperCase();
    out += [...up].length === 1 ? up : ch;
  }
  return out;
}

/** Stable text for a record, without the keys in `skip` at any depth (ids and handles differ per object). */
function canonical(value: unknown, skip: ReadonlySet<string>, top = true): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, skip, false)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
      .filter((k) => (top ? k !== 'name' && k !== 'handle' : !skip.has(k)) && (value as Record<string, unknown>)[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k], skip, false)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const RECORD_SKIP = new Set<string>();
const BLOCK_SKIP = new Set(['id', 'handle', 'sourceHandle', 'groupId']);

/** True when two block definitions draw the same, whatever their names, ids and handles. */
export function sameBlockContent(a: unknown, b: unknown): boolean {
  return canonical(a, BLOCK_SKIP) === canonical(b, BLOCK_SKIP);
}

/** The records of one table, in drawing order. */
interface TableRecords {
  readonly kind: NamedTableKind;
  readonly records: ReadonlyArray<{ readonly name: string; readonly record: unknown }>;
}

function tablesOf(doc: CadDocument): TableRecords[] {
  return [
    { kind: 'layer', records: doc.layers.map((l) => ({ name: l.name, record: l })) },
    { kind: 'block', records: Object.entries(doc.blocks).filter(([n]) => !n.startsWith('*')).map(([name, record]) => ({ name, record })) },
    { kind: 'textstyle', records: (doc.textStyles ?? []).map((s) => ({ name: s.name, record: s })) },
    { kind: 'dimstyle', records: (doc.dimStyles ?? []).map((s) => ({ name: s.name, record: s })) },
  ];
}

/** True when some name of a table is there twice in another letter case. One pass, no allocation per name beyond the key. */
function hasCaseTwin(names: Iterable<string>): boolean {
  const seen = new Set<string>();
  const exact = new Set<string>();
  for (const name of names) {
    if (exact.has(name)) continue;
    exact.add(name);
    const key = tableNameKey(name);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/** "WALL (2)", "WALL (3)" … the first that is free in `taken` (keys), within the 255 characters of a table name. */
function freeCaseName(name: string, taken: Set<string>): string {
  const base = name.trim();
  for (let n = 2; ; n++) {
    const tail = ` (${n})`;
    const candidate = `${base.slice(0, 255 - tail.length)}${tail}`;
    const key = tableNameKey(candidate);
    if (!taken.has(key)) {
      taken.add(key);
      return candidate;
    }
  }
}

function withoutRecord(doc: CadDocument, kind: NamedTableKind, name: string): CadDocument {
  switch (kind) {
    case 'layer':
      return { ...doc, layers: doc.layers.filter((l) => l.name !== name) };
    case 'block': {
      const blocks = { ...doc.blocks };
      delete blocks[name];
      return { ...doc, blocks };
    }
    case 'textstyle':
      return { ...doc, textStyles: (doc.textStyles ?? []).filter((s) => s.name !== name) };
    case 'dimstyle':
      return { ...doc, dimStyles: (doc.dimStyles ?? []).filter((s) => s.name !== name) };
  }
}

/** Moves the record spelled `from` and every reference spelled exactly so to `to`. */
function moveSpelling(doc: CadDocument, kind: NamedTableKind, from: string, to: string): CadDocument {
  switch (kind) {
    case 'layer':
      return renameLayer(doc, exactly(from), to);
    case 'block':
      return renameBlock(doc, from, to);
    case 'textstyle':
      return renameTextStyle(doc, exactly(from), to);
    case 'dimstyle':
      return renameDimStyle(doc, exactly(from), to);
  }
}

/** The references spelled `from` follow the record `to` that stays (the record `from` is gone). */
function joinSpelling(doc: CadDocument, kind: NamedTableKind, from: string, to: string): CadDocument {
  const without = withoutRecord(doc, kind, from);
  return kind === 'block' ? remapBlockReferences(without, from, to) : moveSpelling(without, kind, from, to);
}

/**
 * Makes every name of `doc`'s layers, blocks, text styles and dimension styles unique regardless of letter case,
 * without losing a property: a second spelling joins the first when both records are the same and other programs see
 * one name, and gets a free name of its own otherwise.
 * Returns `doc` itself and no changes when every name is already unique, which is the case for almost every file.
 */
export function resolveTableNameCase(doc: CadDocument): TableNameCaseResult {
  const ownTables = tablesOf(doc);
  if (!ownTables.some((t) => hasCaseTwin(t.records.map((r) => r.name)))) return { doc, changes: [] };

  let next = doc;
  const changes: TableNameCaseChange[] = [];
  ownTables.forEach(({ kind, records }) => {
    const first = new Map<string, { name: string; record: unknown }>();
    const taken = new Set<string>(records.map((r) => tableNameKey(r.name)));
    for (const r of records) {
      const key = tableNameKey(r.name);
      const kept = first.get(key);
      if (!kept) {
        first.set(key, r);
        continue;
      }
      if (kept.name === r.name) continue;
      const skip = kind === 'block' ? BLOCK_SKIP : RECORD_SKIP;
      const same = letterForLetterKey(kept.name) === letterForLetterKey(r.name) && canonical(kept.record, skip) === canonical(r.record, skip);
      if (same) {
        next = joinSpelling(next, kind, r.name, kept.name);
        changes.push({ kind, from: r.name, to: kept.name, merged: true });
      } else {
        const to = freeCaseName(r.name, taken);
        next = moveSpelling(next, kind, r.name, to);
        changes.push({ kind, from: r.name, to, merged: false });
      }
    }
  });
  return { doc: next, changes };
}

/**
 * For the readers: puts a table record in a map keyed by the upper-case name. A second spelling of a name the file
 * already has is kept under its own key instead of replacing the first (`resolveTableNameCase` decides afterwards).
 * A starter record of the blank drawing (`starters`, e.g. the layer TEXT) is replaced by the file's own record.
 */
export function putTableRecord<T extends { name: string }>(map: Map<string, T>, record: T, starters?: Set<string>): void {
  const upper = record.name.toUpperCase();
  const first = map.get(upper);
  // The file's first record of a name always takes the starter's place, whatever its spelling.
  const starter = starters?.delete(upper) ?? false;
  if (!first || first.name === record.name || starter) {
    map.set(upper, record);
    return;
  }
  map.set(`${upper}\u0000${record.name}`, record);
}

/** The record `putTableRecord` stored for `name`: its own spelling first, then the first spelling. */
export function getTableRecord<T>(map: ReadonlyMap<string, T>, name: string): T | undefined {
  const upper = name.toUpperCase();
  return map.get(`${upper}\u0000${name}`) ?? map.get(upper);
}

/** The tables Paste carries from another drawing. */
export interface IncomingTables {
  /** Present only after geometry was actually converted (never same-tab or unitless paste). */
  convertedFrom?: CadUnit;
  entities: CadEntity[];
  blocks: CadDocument['blocks'];
  layers: Layer[];
  textStyles: TextStyle[];
  dimStyles: DimStyle[];
}

/** What Paste does with the names: the drawing's own spelling used for a name it has (`fromHost`), twins inside the pasted set. */
export interface FittedIncomingTables<T extends IncomingTables> {
  readonly incoming: T;
  /** Twins inside what is pasted, resolved as Open does (joined or kept apart under a free name). */
  readonly changes: readonly TableNameCaseChange[];
  /** Names the drawing already has in another letter case: the drawing's record is used, spelled as the drawing spells it. */
  readonly fromHost: readonly TableNameCaseChange[];
}

/**
 * Paste from another drawing (or DXF text) (lag-navne-store-smaa-02). A layer, block or style the drawing already has
 * in another letter case ("Wall" pasted into a drawing with "WALL") is the drawing's: the pasted objects use the
 * drawing's record and spelling, exactly as for a name spelled the same, so pasting again never adds "Wall (2)",
 * "Wall (3)" … The drawing's records never change (a block keeps its own content, as for the same spelling). Twins
 * inside the pasted set itself follow the rule of Open first. The drawing itself never changes here.
 */
export function fitIncomingTableNames<T extends IncomingTables>(host: CadDocument, incoming: T): FittedIncomingTables<T> {
  const from = incoming.convertedFrom;
  if (from && from !== host.settings.units) {
    const fit = (e: CadEntity) => fitInsertedDimension(e, from, host, 1);
    incoming = {
      ...incoming,
      entities: incoming.entities.map(fit),
      blocks: Object.fromEntries(Object.entries(incoming.blocks).map(([name, b]) => [name, { ...b, entities: b.entities.map(fit) }])),
      dimStyles: incoming.dimStyles.map(s => fitDimDisplay(s, from, host)),
    };
  }
  // Only what the rename helpers read: the incoming objects and tables, no sheets, states or current names.
  const asDoc = {
    entities: incoming.entities,
    blocks: incoming.blocks,
    layers: incoming.layers,
    textStyles: incoming.textStyles,
    dimStyles: incoming.dimStyles,
    layouts: [],
    currentLayer: '',
    dimStyle: { name: '' },
  } as unknown as CadDocument;
  const own = resolveTableNameCase(asDoc);
  let next = own.doc;
  const fromHost: TableNameCaseChange[] = [];
  const hostTables = tablesOf(host);
  tablesOf(next).forEach(({ kind, records }, i) => {
    if (!records.length) return;
    const hostNames = new Map<string, string>();
    for (const r of hostTables[i].records) if (!hostNames.has(tableNameKey(r.name))) hostNames.set(tableNameKey(r.name), r.name);
    for (const r of records) {
      const to = hostNames.get(tableNameKey(r.name));
      if (to === undefined || to === r.name) continue;
      next = joinSpelling(next, kind, r.name, to);
      fromHost.push({ kind, from: r.name, to, merged: true });
    }
  });
  if (next === asDoc) return { incoming, changes: [], fromHost: [] };
  return {
    incoming: { ...incoming, entities: next.entities, blocks: next.blocks, layers: next.layers, textStyles: next.textStyles ?? [], dimStyles: next.dimStyles ?? [] },
    changes: own.changes,
    fromHost,
  };
}
