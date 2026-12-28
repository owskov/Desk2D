/**
 * My Blocks (mine-blokke-vaek-01): the user's own block library, kept on this computer and shown in every drawing,
 * in every tab and after a restart. It lives in the app's local storage (next to favourites and other settings),
 * is never sent anywhere and holds no data about the user. Up to v0.x the blocks were saved inside the open drawing
 * (`paletteFolders`), so a new drawing never had them.
 *
 * An entry keeps everything a block needs in another drawing: the block itself, every block it holds (nested,
 * to any depth), the layers its objects use (name, colour, linetype, lineweight) and the drawing unit it was drawn
 * in, so placing it in a drawing in another unit gives the right size. A name that already exists is never
 * overwritten silently: the caller asks Replace / Keep both (see `planSave` and `prepareInsert`).
 */
import type { BlockDefinition, CadDocument, CadEntity, CadUnit, InsertEntity, Layer } from '../core/types';
import { createBlankDocument, resolveInsertEntities } from '@core/index';
import { isValidBlockLibraryParts } from './projectIO';
import { fitInsertedDimension } from '@core/dimensionUnits';
import { clipboardUnitsOf, planPasteUnits, scalePayloadForUnits } from '../core/pasteUnits';

export const MY_BLOCKS_STORAGE_KEY = 'desk2d_my_blocks_v1';
export const MY_BLOCKS_CHANGED_EVENT = 'desk2d:my-blocks-changed';
export const MY_BLOCKS_FILE_FORMAT = 'Desk2D-MyBlocks';
export const MY_BLOCKS_FILE_NAME = 'desk2d-my-blocks.json';
const MAX_ENTRIES = 1000;
const MAX_NAME = 255;

export interface MyBlockEntry {
  id: string;
  /** Library name; also the block name it gets in a drawing (unless that name is taken there and the user keeps both). */
  name: string;
  /** Drawing unit the block was drawn in. */
  unit: CadUnit;
  savedAt: string;
  block: BlockDefinition;
  /** Every block the block holds, directly or deeper, by name. */
  nested: Record<string, BlockDefinition>;
  /** Layers the objects use (not layer 0), without file handles. */
  layers: Layer[];
}

export type MyBlocksWriteResult = { ok: true } | { ok: false; reason: 'quota' | 'unavailable' };

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validate untrusted entries (storage or a loaded file); invalid ones are left out. */
export function parseMyBlockEntries(raw: unknown): MyBlockEntry[] {
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.blocks) ? raw.blocks : null;
  if (!list) return [];
  const out: MyBlockEntry[] = [];
  const names = new Set<string>();
  for (const e of list.slice(0, MAX_ENTRIES)) {
    if (!isRecord(e) || typeof e.id !== 'string' || !e.id || typeof e.name !== 'string') continue;
    const name = e.name.trim();
    if (!name || name.length > MAX_NAME || names.has(name.toLowerCase())) continue;
    const nested = isRecord(e.nested) ? e.nested : {};
    if (!isRecord(e.block) || Object.prototype.hasOwnProperty.call(nested, name)) continue;
    const blocks = { [name]: { ...e.block, name }, ...nested };
    if (!isValidBlockLibraryParts(blocks, e.layers ?? [], e.unit)) continue;
    names.add(name.toLowerCase());
    out.push({
      id: e.id,
      name,
      unit: e.unit as CadUnit,
      savedAt: typeof e.savedAt === 'string' ? e.savedAt : '',
      block: blocks[name] as BlockDefinition,
      nested: nested as Record<string, BlockDefinition>,
      layers: (e.layers ?? []) as Layer[],
    });
  }
  return out;
}

let cache: { raw: string | null; entries: MyBlockEntry[] } | null = null;

/** The library as stored now (parsed once per stored text, so React can read it on every render). */
export function readMyBlocks(storage: StorageLike | null = defaultStorage()): MyBlockEntry[] {
  let raw: string | null = null;
  try {
    raw = storage ? storage.getItem(MY_BLOCKS_STORAGE_KEY) : null;
  } catch {
    raw = null;
  }
  if (cache && cache.raw === raw) return cache.entries;
  let entries: MyBlockEntry[] = [];
  try {
    entries = raw ? parseMyBlockEntries(JSON.parse(raw)) : [];
  } catch {
    entries = [];
  }
  cache = { raw, entries };
  return entries;
}

function isQuotaError(e: unknown): boolean {
  const err = e as { name?: string; code?: number } | null;
  return Boolean(err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014));
}

/**
 * Stored entries this version cannot read (for example saved by a newer Desk2D): kept as they are when the library
 * is written, after the readable ones, so a save here never deletes them (mine-blokke-valg-01).
 */
function unreadStoredEntries(storage: StorageLike, readable: ReadonlySet<string>): unknown[] {
  try {
    const raw = storage.getItem(MY_BLOCKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.blocks) ? parsed.blocks : [];
    const known = new Set(parseMyBlockEntries(list).map((e) => e.id));
    return list.filter((e) => !(isRecord(e) && typeof e.id === 'string' && (known.has(e.id) || readable.has(e.id))));
  } catch {
    return [];
  }
}

/** Store the whole library. A failure (full, or storage not allowed) is returned, never hidden. */
export function writeMyBlocks(entries: readonly MyBlockEntry[], storage: StorageLike | null = defaultStorage()): MyBlocksWriteResult {
  if (!storage) return { ok: false, reason: 'unavailable' };
  const kept = unreadStoredEntries(storage, new Set(entries.map((e) => e.id)));
  try {
    storage.setItem(MY_BLOCKS_STORAGE_KEY, JSON.stringify({ version: 1, blocks: [...entries, ...kept] }));
  } catch (e) {
    return { ok: false, reason: isQuotaError(e) ? 'quota' : 'unavailable' };
  }
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(MY_BLOCKS_CHANGED_EVENT));
  } catch {
    // no window (tests)
  }
  return { ok: true };
}

/** Calls `onChange` when My Blocks change in this window or in another tab. */
export function subscribeMyBlocks(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === MY_BLOCKS_STORAGE_KEY) onChange();
  };
  window.addEventListener(MY_BLOCKS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(MY_BLOCKS_CHANGED_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks a block holds, the layers it uses, and comparing two blocks

function eachEntity(entities: readonly CadEntity[], fn: (e: CadEntity) => void, depth = 0): void {
  if (depth > 16) return;
  for (const e of entities) {
    fn(e);
    if (e.type === 'xref' && Array.isArray(e.entities)) eachEntity(e.entities, fn, depth + 1);
  }
}

function referencedNames(def: BlockDefinition): string[] {
  const out: string[] = [];
  eachEntity(def.entities, (e) => {
    const name = (e as { blockName?: unknown }).blockName;
    if ((e.type === 'insert' || e.type === 'leader') && typeof name === 'string' && name) out.push(name);
  });
  return out;
}

/** Every block `rootName` holds (directly or deeper), found in `blocks`; the root itself is not included. */
export function nestedBlocks(blocks: Readonly<Record<string, BlockDefinition>>, rootName: string): Record<string, BlockDefinition> {
  const out: Record<string, BlockDefinition> = {};
  const visit = (name: string, depth: number) => {
    if (depth > 32) return;
    const def = Object.prototype.hasOwnProperty.call(blocks, name) ? blocks[name] : undefined;
    if (!def) return;
    for (const ref of referencedNames(def)) {
      if (ref === rootName || Object.prototype.hasOwnProperty.call(out, ref) || !Object.prototype.hasOwnProperty.call(blocks, ref)) continue;
      out[ref] = blocks[ref];
      visit(ref, depth + 1);
    }
  };
  visit(rootName, 0);
  return out;
}

const layerKey = (name: string) => name.toLowerCase();

/** The drawing's layers that objects in these blocks use (layer 0 belongs to every drawing). */
export function layersUsedBy(doc: Pick<CadDocument, 'layers'>, defs: readonly BlockDefinition[]): Layer[] {
  const wanted = new Set<string>();
  for (const def of defs) {
    eachEntity(def.entities, (e) => {
      if (typeof e.layer === 'string' && e.layer && e.layer !== '0') wanted.add(layerKey(e.layer));
    });
  }
  return doc.layers
    .filter((l) => wanted.has(layerKey(l.name)))
    .map(({ handle: _handle, ...rest }) => ({ ...rest }));
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
}

/** One block's content (not its name or object ids), plus the content of the blocks it holds, by name. */
function deepSignature(name: string, blocks: Readonly<Record<string, BlockDefinition>>, seen: Set<string> = new Set()): string {
  const def = Object.prototype.hasOwnProperty.call(blocks, name) ? blocks[name] : undefined;
  if (!def) return 'missing';
  if (seen.has(name)) return 'cycle';
  seen.add(name);
  // The unit is compared on its own (insertConflicts): a copy placed before blocks kept their unit is the same block.
  const { name: _n, entities, units: _u, ...meta } = def;
  const own = stable({ ...meta, entities: entities.map(({ id: _id, ...rest }) => rest) });
  const kids = [...new Set(referencedNames(def))].sort().map((k) => `${k}=${deepSignature(k, blocks, new Set(seen))}`);
  return `${own}|${kids.join(';')}`;
}

function entryBlocks(entry: MyBlockEntry): Record<string, BlockDefinition> {
  return { ...entry.nested, [entry.name]: entry.block };
}

function entrySignature(entry: MyBlockEntry): string {
  return `${entry.unit}|${deepSignature(entry.name, entryBlocks(entry))}`;
}

/** `base`, or `base_2`, `base_3` … — the first that `taken` does not hold. */
export function freeName(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  let n = 2;
  while (taken(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Saving the drawing's blocks

/** The drawing's own blocks that can go to My Blocks (not anonymous `*` blocks or external references). */
export function savableBlockNames(doc: Pick<CadDocument, 'blocks'>): string[] {
  return Object.keys(doc.blocks).filter((n) => !n.startsWith('*') && !doc.blocks[n].xref && doc.blocks[n].entities.length > 0);
}

export function entryFromDrawing(doc: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>, blockName: string, id: string, savedAt: string): MyBlockEntry {
  const block = doc.blocks[blockName];
  const nested = nestedBlocks(doc.blocks, blockName);
  return {
    id,
    name: blockName,
    // A standard part or symbol is drawn in its own unit (mm) whatever the drawing's unit (indsaet-tommer-rest-01).
    unit: block.units ?? doc.settings.units,
    savedAt,
    block: structuredClone(block),
    nested: structuredClone(nested),
    layers: layersUsedBy(doc, [block, ...Object.values(nested)]),
  };
}

/** How a drawing block compares with My Blocks: not there yet, there exactly like this, or a different block of that name. */
export type MyBlockSaveStatus = 'new' | 'same' | 'different';

/** The status of each named drawing block against the library (names case-insensitive, like `planSave`). */
export function saveStatusOf(
  library: readonly MyBlockEntry[],
  doc: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>,
  names: readonly string[],
): Record<string, MyBlockSaveStatus> {
  const byName = new Map(library.map((e) => [e.name.toLowerCase(), e]));
  const out: Record<string, MyBlockSaveStatus> = {};
  for (const n of names) {
    const existing = byName.get(n.toLowerCase());
    if (!existing) out[n] = 'new';
    else out[n] = entrySignature(existing) === entrySignature(entryFromDrawing(doc, n, existing.id, existing.savedAt)) ? 'same' : 'different';
  }
  return out;
}

/** A folder of blocks that Desk2D up to beta.38 kept inside the drawing (`paletteFolders`). */
export interface LegacyBlockFolder {
  id: string;
  name: string;
  blocks: Record<string, BlockDefinition>;
}

/**
 * A block from an older drawing's folder as a My Blocks entry, so it is placed with the blocks it holds from the
 * copy that version saved (beta.38 placed only the block itself, and the blocks inside it were lost). `missing` names
 * the blocks it holds that were never saved with it and that the drawing does not have either: such a block is not
 * placed, the caller says why instead.
 */
export function legacyFolderEntry(
  doc: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>,
  folder: LegacyBlockFolder,
  blockName: string,
): { entry: MyBlockEntry; missing: string[] } {
  const own = (n: string) => Object.prototype.hasOwnProperty.call(folder.blocks, n);
  const missing = new Set<string>();
  const seen = new Set<string>();
  const visit = (name: string, depth: number) => {
    if (depth > 32 || seen.has(name) || !own(name)) return;
    seen.add(name);
    for (const ref of referencedNames(folder.blocks[name])) {
      if (own(ref)) visit(ref, depth + 1);
      else if (!Object.prototype.hasOwnProperty.call(doc.blocks, ref)) missing.add(ref);
    }
  };
  visit(blockName, 0);
  const block = folder.blocks[blockName];
  const nested = nestedBlocks(folder.blocks, blockName);
  return {
    entry: {
      id: `${folder.id}:${blockName}`,
      name: blockName,
      unit: doc.settings.units,
      savedAt: '',
      block: structuredClone(block),
      nested: structuredClone(nested),
      layers: layersUsedBy(doc, [block, ...Object.values(nested)]),
    },
    missing: [...missing].sort(),
  };
}

export interface SavePlan {
  /** New names: added as they are. */
  fresh: MyBlockEntry[];
  /** A different block of the same name is already in My Blocks: the user chooses. */
  conflicts: MyBlockEntry[];
  /** Exactly this block is already in My Blocks: nothing to do. */
  unchanged: string[];
}

/** Compare incoming entries with the library (names case-insensitive, like the tiles show them). */
export function planSave(library: readonly MyBlockEntry[], incoming: readonly MyBlockEntry[]): SavePlan {
  const plan: SavePlan = { fresh: [], conflicts: [], unchanged: [] };
  const byName = new Map(library.map((e) => [e.name.toLowerCase(), e]));
  for (const e of incoming) {
    const existing = byName.get(e.name.toLowerCase());
    if (!existing) plan.fresh.push(e);
    else if (entrySignature(existing) === entrySignature(e)) plan.unchanged.push(e.name);
    else plan.conflicts.push(e);
  }
  return plan;
}

/** The library after a save: `replace` puts the new content under the old entry, `keep` adds it as NAME_2. */
export function applySave(library: readonly MyBlockEntry[], plan: SavePlan, choice: 'replace' | 'keep'): MyBlockEntry[] {
  const next = [...library];
  const taken = (n: string) => next.some((e) => e.name.toLowerCase() === n.toLowerCase());
  for (const e of plan.conflicts) {
    if (choice === 'replace') {
      const at = next.findIndex((x) => x.name.toLowerCase() === e.name.toLowerCase());
      next[at] = { ...e, id: next[at].id, name: next[at].name, block: { ...e.block, name: next[at].name } };
    } else {
      const name = freeName(e.name, taken);
      next.push({ ...e, name, block: { ...e.block, name } });
    }
  }
  for (const e of plan.fresh) next.push(e);
  return next.slice(0, MAX_ENTRIES);
}

// ---------------------------------------------------------------------------------------------------------------
// Rename, delete, file

export type RenameError = 'empty' | 'long' | 'taken' | 'nested';

/** Rename an entry. The name may not be used by another entry, or by a block this entry holds. */
export function renameEntry(library: readonly MyBlockEntry[], id: string, raw: string): { entries: MyBlockEntry[] } | { error: RenameError } {
  const name = raw.trim();
  if (!name) return { error: 'empty' };
  if (name.length > MAX_NAME || name.startsWith('*')) return { error: 'long' };
  const entry = library.find((e) => e.id === id);
  if (!entry) return { entries: [...library] };
  if (library.some((e) => e.id !== id && e.name.toLowerCase() === name.toLowerCase())) return { error: 'taken' };
  if (Object.prototype.hasOwnProperty.call(entry.nested, name)) return { error: 'nested' };
  return { entries: library.map((e) => (e.id === id ? { ...e, name, block: { ...e.block, name } } : e)) };
}

/** Delete an entry. Drawings keep their own copy of a block, so no drawing changes. */
export function deleteEntry(library: readonly MyBlockEntry[], id: string): MyBlockEntry[] {
  return library.filter((e) => e.id !== id);
}

export function myBlocksFileText(entries: readonly MyBlockEntry[]): string {
  return JSON.stringify({ format: MY_BLOCKS_FILE_FORMAT, version: 1, blocks: entries }, null, 1);
}

/** Entries in a My Blocks file; throws when the file holds none Desk2D can read. Ids are renewed. */
export function parseMyBlocksFile(text: string, makeId: () => string): MyBlockEntry[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('not-my-blocks');
  }
  if (!isRecord(raw) || raw.format !== MY_BLOCKS_FILE_FORMAT) throw new Error('not-my-blocks');
  const entries = parseMyBlockEntries(raw);
  if (entries.length === 0) throw new Error('not-my-blocks');
  return entries.map((e) => ({ ...e, id: makeId() }));
}

/**
 * The block as a library tile shows it: blocks it holds are drawn in, so the preview and the size on the tile
 * include them. Only for display; placing uses the entry itself.
 */
export function previewBlock(entry: MyBlockEntry): BlockDefinition {
  if (Object.keys(entry.nested).length === 0) return entry.block;
  const blank = createBlankDocument('My Blocks');
  const doc: CadDocument = { ...blank, blocks: entryBlocks(entry), layers: [...blank.layers, ...entry.layers.map((l) => ({ ...l, visible: true, frozen: false }))] };
  const ins = {
    id: 'my-blocks-preview',
    type: 'insert',
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    blockName: entry.name,
    position: { ...entry.block.basePoint },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
  } as unknown as InsertEntity;
  try {
    return { ...entry.block, entities: resolveInsertEntities(ins, doc) };
  } catch {
    return entry.block;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Placing an entry in a drawing

/** Names of the entry's blocks that the drawing already has with different content (or another known unit). */
export function insertConflicts(doc: Pick<CadDocument, 'blocks'>, entry: MyBlockEntry): string[] {
  const incoming = entryBlocks(entry);
  const unitOf = (def: BlockDefinition) => def.units ?? (def === entry.block ? entry.unit : undefined);
  const otherUnit = (a: BlockDefinition, b: BlockDefinition) => Boolean(unitOf(a) && unitOf(b) && unitOf(a) !== unitOf(b));
  return Object.keys(incoming).filter(
    (n) => Object.prototype.hasOwnProperty.call(doc.blocks, n) &&
      (deepSignature(n, doc.blocks) !== deepSignature(n, incoming) || otherUnit(doc.blocks[n], incoming[n])),
  );
}

export interface PreparedInsert {
  /** Block name of the placed insert in the drawing. */
  rootName: string;
  /** Block definitions to write into the drawing when the first copy is placed (root included when written). */
  defs: Record<string, BlockDefinition>;
  /** Layers to add (the drawing does not have them yet). */
  layers: Layer[];
}

/**
 * What placing the entry writes into the drawing. Blocks the drawing already has with the same content are reused.
 * A name with different content is replaced (`replace`, every copy in the drawing changes) or the incoming block
 * gets a free name such as FRAME_2 (`keep`, the drawing's own block stays as it is).
 */
export function prepareInsert(
  doc: Pick<CadDocument, 'blocks' | 'layers'> & Partial<Pick<CadDocument, 'settings' | 'dimStyle' | 'dimStyles'>>,
  entry: MyBlockEntry,
  choice: 'replace' | 'keep',
): PreparedInsert {
  const incoming = entryBlocks(entry);
  const conflicts = new Set(insertConflicts(doc, entry));
  const rename: Record<string, string> = {};
  const has = (n: string) => Object.prototype.hasOwnProperty.call(doc.blocks, n);
  if (choice === 'keep') {
    const taken = (n: string) => has(n) || Object.prototype.hasOwnProperty.call(incoming, n) || Object.values(rename).includes(n);
    for (const n of conflicts) rename[n] = freeName(n, taken);
  }
  const renameRefs = (entities: CadEntity[], fitDimensions: boolean, depth = 0): CadEntity[] =>
    depth > 16
      ? entities
      : entities.map((e) => {
          const bn = (e as { blockName?: unknown }).blockName;
          let out = e;
          if (fitDimensions && e.type === 'dimension' && doc.settings && doc.dimStyle && entry.unit !== doc.settings.units) {
            out = fitInsertedDimension(e, entry.unit, { settings: doc.settings, dimStyle: doc.dimStyle, dimStyles: doc.dimStyles });
          }
          if ((e.type === 'insert' || e.type === 'leader') && typeof bn === 'string' && rename[bn]) out = { ...e, blockName: rename[bn] } as CadEntity;
          if (out.type === 'xref' && Array.isArray(out.entities)) out = { ...out, entities: renameRefs(out.entities, fitDimensions, depth + 1) } as CadEntity;
          return out;
        });
  const defs: Record<string, BlockDefinition> = {};
  for (const [n, def] of Object.entries(incoming)) {
    if (has(n) && !conflicts.has(n)) continue; // the same block is already there
    const name = rename[n] ?? n;
    defs[name] = { ...structuredClone(def), name, entities: renameRefs(structuredClone(def.entities), !def.units) };
    // Saved from a drawing with another unit: the numbers stay in that unit (the copy's scale converts them), so the
    // definition says so, and INSERT by name in this drawing proposes the same scale (indsaet-tommer-rest-01).
    if (!defs[name].units && doc.settings && entry.unit !== doc.settings.units) defs[name].units = entry.unit;
  }
  const present = new Set(doc.layers.map((l) => layerKey(l.name)));
  const layers = entry.layers.filter((l) => !present.has(layerKey(l.name))).map((l) => ({ ...l }));
  return { rootName: rename[entry.name] ?? entry.name, defs, layers };
}

// ---------------------------------------------------------------------------------------------------------------
// Fetching blocks from another file into the drawing (INSERT › Fetch blocks from a file, mine-blokke-valg-01)

/** The named blocks of another drawing that INSERT offers to fetch (no anonymous, layout or external-reference blocks). */
export function blocksToFetch(source: Pick<CadDocument, 'blocks'>): string[] {
  return savableBlockNames(source).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * How the blocks of another file are sized in this drawing, with the rules of Paste: converted when both declare
 * their unit (`scaled`), kept as drawn when either does not (`undeclared`), untouched when the units are the same.
 */
export function fetchUnits(
  doc: Pick<CadDocument, 'settings'>,
  source: Pick<CadDocument, 'settings'>,
): { factor: number; kind: 'same' | 'scaled' | 'undeclared'; from: CadUnit; to: CadUnit } {
  const plan = planPasteUnits(clipboardUnitsOf(source.settings), doc.settings as CadDocument['settings']);
  return { factor: plan.factor, kind: plan.kind, from: source.settings.units, to: doc.settings.units };
}

/** One fetched block as an entry in the drawing's unit (`factor` converts the file's unit, 1 when they are the same). */
function fetchedEntry(doc: Pick<CadDocument, 'settings'>, source: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>, name: string, factor: number): MyBlockEntry {
  const e = entryFromDrawing(source, name, `fetch:${name}`, '');
  if (factor === 1 || !Number.isFinite(factor) || factor <= 0) return { ...e, unit: doc.settings.units };
  // Same rules as Paste: a block with its own unit keeps its numbers, copies of it change their scale instead
  // (mine-blokke-valg-02: a gear drawn in mm was converted a second time, Ø40 became Ø1016 in a mm drawing).
  const blocks = { [e.block.name]: e.block, ...e.nested };
  const scaled = scalePayloadForUnits({ entities: [], blocks, textStyles: [], dimStyles: [], units: clipboardUnitsOf(source.settings) }, factor).blocks;
  return { ...e, unit: doc.settings.units, block: scaled[e.block.name], nested: Object.fromEntries(Object.keys(e.nested).map((n) => [n, scaled[n]])) };
}

/** For each named block of the file: not in the drawing yet, there with the same content, or a different block of that name. */
export function importStatusOf(
  doc: Pick<CadDocument, 'blocks' | 'settings'>,
  source: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>,
  names: readonly string[],
  factor: number,
): Record<string, MyBlockSaveStatus> {
  const out: Record<string, MyBlockSaveStatus> = {};
  for (const n of names) {
    if (!Object.prototype.hasOwnProperty.call(doc.blocks, n)) out[n] = 'new';
    else out[n] = insertConflicts(doc, fetchedEntry(doc, source, n, factor)).length === 0 ? 'same' : 'different';
  }
  return out;
}

export interface BlockImportPlan {
  /** Block definitions to add to (or, with `replace`, change in) the drawing. */
  defs: Record<string, BlockDefinition>;
  /** Layers the drawing does not have yet. */
  layers: Layer[];
  /** Name in the drawing of each fetched block, in the order asked for (FRAME_2 when the user keeps both). */
  roots: string[];
}

/**
 * What fetching the ticked blocks of `source` writes into the drawing, with the same rules as placing from My Blocks:
 * nested blocks, fields and layers come along, the same block already in the drawing is reused, and a different block
 * of the same name is replaced or kept beside under a free name. Nothing is placed.
 */
export function planBlockImport(
  doc: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>,
  source: Pick<CadDocument, 'blocks' | 'layers' | 'settings'>,
  names: readonly string[],
  choice: 'replace' | 'keep',
  factor: number,
): BlockImportPlan {
  const acc = { blocks: { ...doc.blocks }, layers: [...doc.layers] };
  const plan: BlockImportPlan = { defs: {}, layers: [], roots: [] };
  for (const n of names) {
    if (!Object.prototype.hasOwnProperty.call(source.blocks, n)) continue;
    const prep = prepareInsert(acc, fetchedEntry(doc, source, n, factor), choice);
    Object.assign(acc.blocks, prep.defs);
    Object.assign(plan.defs, prep.defs);
    acc.layers.push(...prep.layers);
    plan.layers.push(...prep.layers);
    plan.roots.push(prep.rootName);
  }
  return plan;
}
