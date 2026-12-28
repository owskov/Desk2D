import { wblockRules } from './wblockRules';
import {
  angleBetweenPoints,
  bboxExpand,
  bboxUnion,
  emptyBBox,
  isBBoxValid,
  matApply,
  matBlockTransform,
  matInvert,
  normalizeAngle,
  Point2D,
  pt,
} from '@geom/index';
import {
  BlockAttributeDef,
  BlockDefinition,
  CadDocument,
  CadEntity,
  createBlankDocument,
  createDefaultLayers,
  DynamicBlockParam,
  ImageEntity,
  InsertEntity,
  Layer,
  TextEntity,
  XrefEntity,
  LinetypeDefinition,
} from './types';
import { freeFieldDef, isFreeField } from './blockFieldEntry';
import { isEntityVisible } from './colors';
import { remapFilletMemoryIds } from './filletMemory';
import {
  attributeDefKeys,
  attributeKeyTag,
  clipEntitiesToPolygon,
  cloneEntity,
  collectModelOnlyBlockNames,
  createId,
  entityBBox,
  insertAttributeSlots,
  makeBaseProps,
  resolveDimStyle,
  resolveBlockAttributeTexts,
  resolveInsertEntities,
  ResolveInsertOptions,
  stretchParamAxis,
  transformEntityByMatrix,
  translateEntity,
} from './entityOps';
import { syncBlockAttrParamLinks } from './v4BlockAndDataOps';
import { isValidTableName, remapLayerReferences, sameBlockContent, tableNameKey } from './tableNames';
import { historyLine } from './historyMessage';
import { isLayerHiddenInViewport } from './paperSheet';
import { forEachXref, mapXrefs } from './xrefLayerTable';
import {
  applyLayerSymbologyOverride,
  BOUND_XREF_SEPARATOR,
  boundXrefLayerName,
  boundXrefLinetypeName,
  insertedXrefLayerName,
  isHostSharedLayer,
  NESTED_XREF_LAYER_SEPARATOR,
  nestedXrefLayerName,
  usedLayerTable,
  withOwnXrefLinetypes,
  xrefHasOwnLayers,
} from './xrefLayers';
import { clipboardLinetypesOf, collectLinetypeKeys, planPasteLinetypes, scaleLinetypeDefinition } from './linetypePatterns';
import { entityLinetypeFactor } from './linetypeScale';
import { clipboardUnitsOf, planPasteUnits } from './pasteUnits';
import type { PlacedXref } from './xrefExchange';
import { fitInsertedDimension, snapshotDimension } from './dimensionUnits';
export { resolveBlockAttributeTexts } from './entityOps';

// ============================================================================
// 1. BLOCK ATTRIBUTES (ATTDEF, ATTEDIT, BATTMAN, ATTSYNC)
// ============================================================================

/** Add or replace an attribute definition (`ATTDEF`) on a named `BlockDefinition`. */
export function addAttributeDefToBlock(
  doc: CadDocument,
  blockName: string,
  attDef: BlockAttributeDef,
): CadDocument {
  if (!Object.prototype.hasOwnProperty.call(doc.blocks, blockName)) return doc;
  const blk = doc.blocks[blockName];
  if (!blk) return doc;

  const cleanDef: BlockAttributeDef = {
    ...attDef,
    position: { x: attDef.position.x, y: attDef.position.y },
  };
  const prev = blk.attDefs ?? [];
  const existingIdx = prev.findIndex((a) => a.tag === cleanDef.tag);
  const nextAttDefs =
    existingIdx >= 0
      ? prev.map((a, idx) => (idx === existingIdx ? cleanDef : a))
      : [...prev, cleanDef];

  return {
    ...doc,
    blocks: {
      ...doc.blocks,
      [blockName]: {
        ...blk,
        attDefs: nextAttDefs,
      },
    },
    modifiedAt: new Date().toISOString(),
  };
}

/** Remove an attribute definition by key or `tag` (`BATTMAN`) from a named `BlockDefinition`. */
export function removeAttributeDefFromBlock(
  doc: CadDocument,
  blockName: string,
  tag: string,
): CadDocument {
  const blk = doc.blocks[blockName];
  if (!blk || !blk.attDefs) return doc;

  const oldEntries = attributeDefKeys(blk.attDefs);
  const kept = oldEntries.filter(({ key }) => key !== tag);
  if (kept.length === oldEntries.length) return doc;
  const nextAttDefs = kept.map(({ def }) => def);
  const newEntries = attributeDefKeys(nextAttDefs);
  const removedKeys = new Set<string>();
  for (const { key, def } of oldEntries) {
    if (key === tag && !def.constant) removedKeys.add(key);
  }
  const keyRemap = new Map<string, string>();
  for (let i = 0; i < kept.length; i++) {
    if (!kept[i].def.constant && kept[i].key !== newEntries[i].key) {
      keyRemap.set(kept[i].key, newEntries[i].key);
    }
  }
  const updated: CadDocument = {
    ...doc,
    blocks: {
      ...doc.blocks,
      [blockName]: {
        ...blk,
        attDefs: nextAttDefs,
      },
    },
    modifiedAt: new Date().toISOString(),
  };
  return remapBlockInsertAttributes(updated, blockName, removedKeys, keyRemap);
}

/**
 * `ATTSYNC`: Synchronize every `InsertEntity` of `blockName` with the block's `attDefs`,
 * adding missing tags with their `defaultValue`, removing deleted tags, and preserving
 * existing customized attribute values.
 */
export function syncBlockAttributes(doc: CadDocument, blockName: string, removedTags?: readonly string[]): CadDocument {
  const blk = Object.prototype.hasOwnProperty.call(doc.blocks, blockName) ? doc.blocks[blockName] : undefined;
  if (!blk || blk.xref) return doc;

  const removalOnly = Boolean(removedTags && removedTags.length > 0);
  const defKeys = removalOnly ? attributeDefKeys(blk.attDefs) : [];
  const dropRemovedOnOpenedCopy = (entity: InsertEntity): InsertEntity => {
    const prevAttrs = entity.attributes;
    if (!prevAttrs) return entity;
    let changed = false;
    const nextAttrs: Record<string, string> = {};
    const dropped = new Set<string>();
    for (const [key, value] of Object.entries(prevAttrs)) {
      const isDefined = defKeys.some((d) => d.key === key);
      const tag = Object.prototype.hasOwnProperty.call(entity.attributeTags ?? {}, key)
        ? entity.attributeTags![key]
        : attributeKeyTag(key);
      const removed = !isDefined && removedTags!.some(
        (r) => r === key || (!r.includes('\u0001') && r === tag && !defKeys.some((d) => d.def.tag === tag)),
      );
      if (removed) {
        changed = true;
        dropped.add(key);
      } else {
        nextAttrs[key] = value;
      }
    }
    if (!changed) return entity;
    const next: InsertEntity = { ...cloneEntity(entity) };
    if (Object.keys(nextAttrs).length > 0) next.attributes = nextAttrs;
    else delete next.attributes;
    if (next.attributeTags) {
      const tags = Object.fromEntries(Object.entries(next.attributeTags).filter(([k]) => !dropped.has(k)));
      if (Object.keys(tags).length > 0) next.attributeTags = tags;
      else delete next.attributeTags;
    }
    if (next.attributeOverrides) {
      const overrides = Object.fromEntries(Object.entries(next.attributeOverrides).filter(([k]) => !dropped.has(k)));
      if (Object.keys(overrides).length > 0) next.attributeOverrides = overrides;
      else delete next.attributeOverrides;
    }
    return next;
  };

  return mapBlockCopies(doc, blockName, entity => removalOnly && entity.exactAttributes
    ? dropRemovedOnOpenedCopy(entity)
    : syncInsertAttributes(entity, blk, removedTags));
}

function mapBlockCopies(doc: CadDocument, blockName: string, update: (copy: InsertEntity) => InsertEntity): CadDocument {
  const syncInsert = (entity: CadEntity): CadEntity =>
    entity.type === 'insert' && entity.blockName === blockName ? update(entity) : entity;

  const nextEntities = doc.entities.map(syncInsert);
  const nextLayouts = doc.layouts.map((layout) =>
    layout.paperEntities
      ? { ...layout, paperEntities: layout.paperEntities.map(syncInsert) }
      : layout,
  );
  let blocksChanged = false;
  const nextBlocks: CadDocument['blocks'] = {};
  for (const [name, outerBlk] of Object.entries(doc.blocks)) {
    if (outerBlk.xref) {
      nextBlocks[name] = outerBlk;
      continue;
    }
    let changed = false;
    const mapped = outerBlk.entities.map((e) => {
      const next = syncInsert(e);
      if (next !== e) changed = true;
      return next;
    });
    if (changed) {
      blocksChanged = true;
      nextBlocks[name] = { ...outerBlk, entities: mapped };
    } else {
      nextBlocks[name] = outerBlk;
    }
  }

  return {
    ...doc,
    entities: nextEntities,
    layouts: nextLayouts,
    ...(doc.traces ? { traces: doc.traces.map(t => ({ ...t, entities: t.entities.map(syncInsert) })) } : {}),
    ...(blocksChanged ? { blocks: nextBlocks } : {}),
    modifiedAt: new Date().toISOString(),
  };
}

/** Compare in the insert's coordinate system. Imported ATTRIB positions are absolute, ATTDEFs are relative.
 * Keep equivalent overrides, including those on rotated or scaled inserts, and never touch extra attributes. */
function hasAttributeFormatChanges(ins: InsertEntity, blk: BlockDefinition): boolean {
  if (!ins.attributeOverrides || !blk.attDefs?.length) return false;
  const inherited = resolveBlockAttributeTexts({ ...ins, attributeOverrides: undefined }, blk);
  const current = resolveBlockAttributeTexts(ins, blk);
  const keys = new Set(attributeDefKeys(blk.attDefs).filter(({ def }) => !def.constant).map(({ key }) => `${ins.id}_att_${key}`));
  const differs = (a: number, b: number) => Math.abs(a - b) > 1e-8;
  return current.some((t, i) => {
    if (!keys.has(t.id)) return false;
    const ref = inherited[i];
    return t.align !== ref.align || t.layer !== ref.layer || t.color !== ref.color ||
      (t.styleName || 'STANDARD').toUpperCase() !== (ref.styleName || 'STANDARD').toUpperCase() ||
      differs(t.position.x, ref.position.x) || differs(t.position.y, ref.position.y) ||
      differs(t.height, ref.height) || differs(t.rotation, ref.rotation) ||
      differs(t.widthFactor ?? 1, ref.widthFactor ?? 1) || differs(t.obliqueDeg ?? 0, ref.obliqueDeg ?? 0);
  });
}

/**
 * `ATTSYNC` for one insert: add missing fields with their default, drop values the block no longer defines (on a copy
 * made in Desk2D; an opened copy keeps its own attributes without a field, except those with a tag in `removedTags`,
 * the fields just removed from the block). A constant field gets no value of its own;
 * the n-th field with the same tag keeps its key (attributeKey).
 */
export function syncInsertAttributes(entity: InsertEntity, blk: BlockDefinition, removedTags?: readonly string[]): InsertEntity {
  const prevAttrs = entity.attributes ?? {};
  const nextAttrs: Record<string, string> = Object.create(null);
  const defKeys = attributeDefKeys(blk.attDefs);
  for (const { key, def } of defKeys) {
    if (def.constant) continue;
    nextAttrs[key] = Object.prototype.hasOwnProperty.call(prevAttrs, key) ? prevAttrs[key] : def.defaultValue;
  }
  // An opened copy's own attributes without a field (shown on the drawing) are kept, never removed silently.
  if (entity.exactAttributes || removedTags?.length === 0) {
    for (const [key, value] of Object.entries(prevAttrs)) {
      const tag = Object.prototype.hasOwnProperty.call(entity.attributeTags ?? {}, key) ? entity.attributeTags![key] : attributeKeyTag(key);
      const removed = removedTags?.some(
        (r) => r === key || (!r.includes('\u0001') && r === tag && !defKeys.some((d) => d.def.tag === tag)),
      );
      // Constants have no per-copy value. An imported ATTRIB with that name still belongs to the copy.
      if (!Object.hasOwn(nextAttrs, key) && !removed) nextAttrs[key] = value;
    }
  }
  const next: InsertEntity = { ...cloneEntity(entity), attributes: nextAttrs };
  if (removedTags === undefined && next.attributeOverrides && hasAttributeFormatChanges(entity, blk)) {
    const overrides = { ...next.attributeOverrides };
    for (const { key, def } of defKeys) {
      if (def.constant) continue;
      const ov = overrides[key];
      if (!ov) continue;
      if (ov.invisible !== undefined) overrides[key] = { invisible: ov.invisible };
      else delete overrides[key];
    }
    if (Object.keys(overrides).length) next.attributeOverrides = overrides;
    else delete next.attributeOverrides;
  }
  if (next.attributeTags) {
    const tags = Object.fromEntries(Object.entries(next.attributeTags).filter(([k]) => Object.prototype.hasOwnProperty.call(nextAttrs, k)));
    if (Object.keys(tags).length > 0) next.attributeTags = tags;
    else delete next.attributeTags;
  }
  return next;
}

/**
 * `ATTEDIT`: Update attribute tag values on one `InsertEntity` by ID, or on several copies at once (ATTEDIT with
 * "all selected copies"): one document change, so one undo step. Only the given keys change on each copy.
 */
export function updateInsertAttributes(
  doc: CadDocument,
  insertId: string | readonly string[],
  attrs: Record<string, string>,
): CadDocument {
  const ids = new Set<string>(typeof insertId === 'string' ? [insertId] : insertId);
  const updateEntity = (entity: CadEntity): CadEntity => {
    if (!ids.has(entity.id) || entity.type !== 'insert') return entity;
    const blk = Object.prototype.hasOwnProperty.call(doc.blocks, entity.blockName) ? doc.blocks[entity.blockName] : undefined;
    return applyInsertAttributeValues(entity, blk, attrs);
  };

  return {
    ...doc,
    entities: doc.entities.map(updateEntity),
    layouts: doc.layouts.map((layout) =>
      layout.paperEntities
        ? { ...layout, paperEntities: layout.paperEntities.map(updateEntity) }
        : layout,
    ),
    modifiedAt: new Date().toISOString(),
  };
}

/**
 * Single source of truth for writing attribute values onto one insert (used by ATTEDIT, the
 * Properties panel and the ATTDEF placement flow). Keys are those of `insertAttributeSlots`. On a copy made in
 * Desk2D, missing fields (e.g. an insert created from an older block version) are filled with the definition defaults
 * first, so editing a value also syncs that insert — no separate ATTSYNC step is needed. A copy opened from DXF/DWG
 * (`exactAttributes`) keeps exactly the attributes it has, so a save adds no empty ones. A constant field takes no
 * value. Linked dynamic parameters follow the new values.
 */
export function applyInsertAttributeValues(
  insert: InsertEntity,
  blk: BlockDefinition | undefined,
  attrs: Record<string, string>,
): InsertEntity {
  const defaults: Record<string, string> = {};
  const constants = new Set<string>();
  for (const { key, def } of attributeDefKeys(blk?.attDefs)) {
    if (def.constant) constants.add(key);
    else if (!insert.exactAttributes) defaults[key] = def.defaultValue;
  }
  const values: Record<string, string> = { ...defaults, ...(insert.attributes ?? {}) };
  for (const [k, v] of Object.entries(attrs)) if (!constants.has(k)) values[k] = v;
  const nextInsert: InsertEntity = {
    ...cloneEntity(insert),
    attributes: values,
  };
  return blk?.attrParamLinks?.length ? syncBlockAttrParamLinks(nextInsert, blk, 'attrToParam') : nextInsert;
}

export interface InsertAttributeRow {
  /** Key of the value (`InsertEntity.attributes`): the tag, or its own key for a repeated tag (attributeKey). */
  tag: string;
  /** The field name to show: the tag in the file (also for a repeated tag). */
  name: string;
  prompt: string;
  defaultValue: string;
  /** Value shown on the drawing (stored value, or the default when the insert has no ATTRIB yet). */
  value: string;
  /** True when this insert has no stored value for the tag (older block version / not synced). */
  missing: boolean;
  invisible: boolean;
  /** The copy's own attribute without a field in the block. */
  extra?: boolean;
  /** Constant field: the same value on every copy, edited in the block. */
  constant?: boolean;
}

/**
 * Rows for every attribute the drawing shows on the insert, plus every block field it has no value for (so one can be
 * typed) — identical in ATTEDIT and Properties. On an opened DXF/DWG copy such a field shows nothing: its row value is
 * empty.
 */
export function getInsertAttributeRows(insert: InsertEntity, doc: CadDocument): InsertAttributeRow[] {
  if (!Object.prototype.hasOwnProperty.call(doc.blocks, insert.blockName)) return [];
  const blk = doc.blocks[insert.blockName];
  const slots = insertAttributeSlots(insert, blk);
  const slotByKey = new Map(slots.filter((s) => !s.extra).map((s) => [s.key, s]));
  const ordered = [
    ...attributeDefKeys(blk?.attDefs).map(({ key, def }) =>
      slotByKey.get(key) ?? { key, tag: def.tag, def, value: '', stored: false, extra: false, constant: false, shown: true },
    ),
    ...slots.filter((s) => s.extra),
  ];
  return ordered
    .filter((s) => s.shown)
    .map((s) => {
      const ov = !s.constant && insert.attributeOverrides && Object.prototype.hasOwnProperty.call(insert.attributeOverrides, s.key)
        ? insert.attributeOverrides[s.key]
        : undefined;
      return {
        tag: s.key,
        name: s.tag,
        prompt: s.def.prompt,
        defaultValue: s.def.defaultValue,
        value: s.value,
        missing: !s.stored && !s.constant,
        invisible: Boolean(ov?.invisible ?? s.def.invisible),
        ...(s.extra ? { extra: true } : {}),
        ...(s.constant ? { constant: true } : {}),
      };
    });
}

/** One field across several copies of the same block (ATTEDIT on all selected copies). */
export interface SharedAttributeRow extends InsertAttributeRow {
  /** The value of each copy, in the order the copies were given. */
  values: string[];
  /** True when the copies show different values: the editor shows none, and keeps them unless a new one is typed. */
  varies: boolean;
}

/**
 * Rows for editing several copies together, or null when that is not possible: the copies belong to different blocks
 * or do not show the same fields (e.g. one has an extra attribute of its own). `value` is the shared value, or ''
 * when the copies differ.
 */
export function getSharedAttributeRows(inserts: readonly InsertEntity[], doc: CadDocument): SharedAttributeRow[] | null {
  if (inserts.length < 2 || inserts.some((e) => e.blockName !== inserts[0].blockName)) return null;
  const perCopy = inserts.map((e) => getInsertAttributeRows(e, doc));
  const first = perCopy[0];
  if (first.length === 0) return null;
  const sameFields = perCopy.every((rows) => rows.length === first.length && rows.every((r, i) => r.tag === first[i].tag));
  if (!sameFields) return null;
  return first.map((row, i) => {
    const values = perCopy.map((rows) => rows[i].value);
    const varies = values.some((v) => v !== values[0]);
    return { ...row, value: varies ? '' : values[0], missing: perCopy.some((rows) => rows[i].missing), values, varies };
  });
}

export interface AttributeSyncPlanItem {
  blockName: string;
  /** Inserts of this block (model + paper space). */
  insertCount: number;
  /** Inserts that would change. */
  outdatedInsertIds: string[];
  /** Tags some inserts lack (will be added with their default value). */
  missingTags: string[];
  /** Stored tags no longer defined on the block (will be removed). */
  obsoleteTags: string[];
  formatChanged?: boolean;
}

function forEachInsertOfDoc(doc: CadDocument, fn: (ins: InsertEntity) => void): void {
  for (const e of doc.entities) if (e.type === 'insert') fn(e);
  for (const trace of doc.traces ?? []) for (const e of trace.entities) if (e.type === 'insert') fn(e);
  for (const layout of doc.layouts) {
    for (const e of layout.paperEntities ?? []) if (e.type === 'insert') fn(e);
  }
  for (const blk of Object.values(doc.blocks)) {
    if (blk.xref) continue;
    for (const e of blk.entities) if (e.type === 'insert') fn(e);
  }
}

/** `ATTSYNC` preview: which blocks have inserts whose attribute set differs from the definition. */
export function planAttributeSync(doc: CadDocument, blockNames?: readonly string[]): AttributeSyncPlanItem[] {
  const only = blockNames ? new Set(blockNames) : null;
  const byBlock = new Map<string, AttributeSyncPlanItem & { missing: Set<string>; obsolete: Set<string> }>();
  forEachInsertOfDoc(doc, (ins) => {
    if (only && !only.has(ins.blockName)) return;
    if (!Object.prototype.hasOwnProperty.call(doc.blocks, ins.blockName)) return;
    const blk = doc.blocks[ins.blockName];
    if (!blk || blk.xref) return;
    let item = byBlock.get(ins.blockName);
    if (!item) {
      item = { blockName: ins.blockName, insertCount: 0, outdatedInsertIds: [], missingTags: [], obsoleteTags: [], missing: new Set(), obsolete: new Set() };
      byBlock.set(ins.blockName, item);
    }
    item.insertCount++;
    const stored = ins.attributes ?? {};
    const defKeys = attributeDefKeys(blk.attDefs);
    let outdated = false;
    for (const { key, def } of defKeys) {
      if (!def.constant && !Object.prototype.hasOwnProperty.call(stored, key)) {
        item.missing.add(def.tag);
        outdated = true;
      }
    }
    // An opened copy's own attributes without a field are shown and kept by ATTSYNC, so they are not out of date.
    for (const key of ins.exactAttributes ? [] : Object.keys(stored)) {
      if (!defKeys.some((d) => d.key === key && !d.def.constant)) {
        item.obsolete.add(Object.prototype.hasOwnProperty.call(ins.attributeTags ?? {}, key) ? ins.attributeTags![key] : attributeKeyTag(key));
        outdated = true;
      }
    }
    if (hasAttributeFormatChanges(ins, blk)) {
      item.formatChanged = true;
      outdated = true;
    }
    if (outdated) item.outdatedInsertIds.push(ins.id);
  });
  const out: AttributeSyncPlanItem[] = [];
  for (const item of byBlock.values()) {
    if (item.outdatedInsertIds.length === 0) continue;
    out.push({
      blockName: item.blockName,
      insertCount: item.insertCount,
      outdatedInsertIds: item.outdatedInsertIds,
      missingTags: [...item.missing].sort(),
      obsoleteTags: [...item.obsolete].sort(),
      ...(item.formatChanged ? { formatChanged: true } : {}),
    });
  }
  return out.sort((a, b) => a.blockName.localeCompare(b.blockName));
}

/** `ATTSYNC` for several blocks at once (only blocks with outdated inserts are touched). */
export function syncAllBlockAttributes(doc: CadDocument, blockNames?: readonly string[]): CadDocument {
  let next = doc;
  for (const item of planAttributeSync(doc, blockNames)) next = syncBlockAttributes(next, item.blockName);
  return next;
}

/** Text height new attribute fields should use: the block's own attribute/text height, not the drawing default. */
export function inferBlockAttributeTextHeight(blk: BlockDefinition | undefined, fallback: number): number {
  const heights: number[] = [];
  for (const ad of blk?.attDefs ?? []) if (ad.height > 0) heights.push(ad.height);
  if (heights.length === 0) {
    for (const e of blk?.entities ?? []) {
      if ((e.type === 'text' || e.type === 'mtext') && e.height > 0) heights.push(e.height);
    }
  }
  if (heights.length === 0) return fallback > 0 ? fallback : 10;
  heights.sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)];
}

/**
 * Convert a world point into the attribute-definition space of `insert`'s block
 * (attDef positions are stored relative to the block base point).
 */
export function worldToAttributeLocal(insert: InsertEntity, world: Point2D): Point2D {
  const dyn = insert.dynamicValues ?? {};
  const totalRot = (insert.rotation || 0) + (dyn.extraRotation ?? 0);
  const sx = (insert.scaleX || 1) * (dyn.flipX ? -1 : 1);
  const sy = (insert.scaleY || 1) * (dyn.flipY ? -1 : 1);
  const m = matBlockTransform(insert.position, totalRot, sx, sy, { x: 0, y: 0 });
  const inv = matInvert(m);
  return inv ? matApply(inv, world) : { x: world.x - insert.position.x, y: world.y - insert.position.y };
}

/** Convert a world point into the block's own geometry space (where dynamic parameter positions live). */
export function worldToBlockLocal(insert: InsertEntity, blk: BlockDefinition, world: Point2D): Point2D {
  const dyn = insert.dynamicValues ?? {};
  const totalRot = (insert.rotation || 0) + (dyn.extraRotation ?? 0);
  const m = matBlockTransform(insert.position, totalRot, insert.scaleX || 1, insert.scaleY || 1, blk.basePoint);
  const inv = matInvert(m);
  const p = inv ? matApply(inv, world) : { x: world.x - insert.position.x + blk.basePoint.x, y: world.y - insert.position.y + blk.basePoint.y };
  // Undo the copy's mirror (dynamic flip mirrors about the base point), so grips land where they were clicked.
  if (dyn.flipX) p.x = 2 * blk.basePoint.x - p.x;
  if (dyn.flipY) p.y = 2 * blk.basePoint.y - p.y;
  return p;
}

/** The insert used as reference when placing fields/grips: the selected one, else the first in model space. */
export function findReferenceInsert(
  doc: CadDocument,
  blockName: string,
  selectedIds?: ReadonlySet<string>,
): InsertEntity | undefined {
  let first: InsertEntity | undefined;
  // Active space first (a title block usually lives on a layout), then Model Space.
  const active = doc.activeSpace === 'model' ? [] : (doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? []);
  for (const e of active.length ? [...active, ...doc.entities] : doc.entities) {
    if (e.type !== 'insert' || e.blockName !== blockName) continue;
    if (selectedIds?.has(e.id)) return e;
    if (!first) first = e;
  }
  return first;
}

// ============================================================================
// 2. DYNAMIC BLOCKS ENGINE
// ============================================================================

export interface DynamicBlockGrip {
  entityId: string;
  gripId: string;
  point: Point2D;
  kind: 'stretch' | 'flip' | 'rotate' | 'visibility';
  label: string;
}

/**
 * Evaluate a Dynamic Block `InsertEntity` via the single unified `resolveInsertEntities` engine
 * (visibility state filtering, stretchX/stretchY, flipX/flipY, extraRotation, nested affine
 * composition, nested clip polygons, and resolved `BlockAttributeDef` text entities).
 */
export function resolveDynamicInsertEntities(
  insert: InsertEntity,
  doc: CadDocument,
  options?: ResolveInsertOptions,
): CadEntity[] {
  const resolved = resolveInsertEntities(insert, doc, 0, new Set(), undefined, undefined, options);
  const block = Object.prototype.hasOwnProperty.call(doc.blocks, insert.blockName)
    ? doc.blocks[insert.blockName]
    : undefined;
  if (block?.autoWipeout && resolved.length > 0) {
    // Compute auto-wipeout bounds from the EVALUATED world-space entities (after stretch/flip/visibility!)
    let bb = emptyBBox();
    for (const ent of resolved) {
      // A construction line (XLINE/RAY) has no extents: the wipeout covers the block's finite contents only.
      if (ent.type === 'wipeout' || ent.type === 'xline' || ent.type === 'ray') continue;
      bb = bboxUnion(bb, entityBBox(ent, doc));
    }
    if (isBBoxValid(bb)) {
      const avgScale = (Math.abs(insert.scaleX) + Math.abs(insert.scaleY)) * 0.5 || 1;
      const pad = Math.max(0, block.wipeoutPadding ?? 1) * avgScale;
      const exp = bboxExpand(bb, pad);
      const worldWipe: CadEntity = {
        id: `autowipe_${insert.id}`,
        type: 'wipeout',
        layer: insert.layer || '0',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: -1,
        ltscale: 1,
        visible: insert.visible ?? true,
        showFrame: false,
        points: [
          pt(exp.minX, exp.minY),
          pt(exp.maxX, exp.minY),
          pt(exp.maxX, exp.maxY),
          pt(exp.minX, exp.maxY),
        ],
      };
      return [worldWipe, ...resolved];
    }
  }
  return resolved;
}

/**
 * Remap any `visibility` dynamic parameter entity indices by entity `id` whenever a block's
 * entity list is edited (`BEDIT`/`BSAVE`) or cleaned (`onDeleteBlock`), so visibility states
 * stay bound to the same entities instead of shifting or dropping out of range.
 */
export function remapDynamicVisibilityIndices(
  oldEntities: readonly CadEntity[],
  newEntities: readonly CadEntity[],
  dynamicParams?: readonly DynamicBlockParam[],
): DynamicBlockParam[] | undefined {
  if (!dynamicParams || dynamicParams.length === 0) return undefined;
  const newIndexById = new Map<string, number>();
  for (let i = 0; i < newEntities.length; i++) {
    newIndexById.set(newEntities[i].id, i);
  }
  return dynamicParams.map((p) => {
    if (p.kind !== 'visibility' || !p.states) return p;
    const nextStates: Record<string, number[]> = {};
    for (const [stateName, indices] of Object.entries(p.states)) {
      const remapped: number[] = [];
      for (const oldIdx of indices) {
        const oldEnt = oldEntities[oldIdx];
        if (!oldEnt) continue;
        const nextIdx = newIndexById.get(oldEnt.id);
        if (nextIdx !== undefined) remapped.push(nextIdx);
      }
      nextStates[stateName] = remapped;
    }
    return { ...p, states: nextStates };
  });
}

/** Compute world-space interactive Dynamic Block grips for an `InsertEntity`. */
export function getDynamicBlockGrips(
  insert: InsertEntity,
  doc: CadDocument,
): DynamicBlockGrip[] {
  if (!Object.prototype.hasOwnProperty.call(doc.blocks, insert.blockName)) return [];
  const block = doc.blocks[insert.blockName];
  if (!block || !block.dynamicParams || block.dynamicParams.length === 0) return [];

  const dyn = insert.dynamicValues ?? {};
  const bp = block.basePoint;
  const totalRotation = (insert.rotation || 0) + (dyn.extraRotation ?? 0);
  const m = matBlockTransform(
    insert.position,
    totalRotation,
    insert.scaleX,
    insert.scaleY,
    bp,
  );

  return block.dynamicParams.map((param: DynamicBlockParam) => {
    let lx = param.position.x;
    let ly = param.position.y;

    if (param.kind === 'stretch') {
      if (stretchParamAxis(param, bp) === 'y') {
        ly += dyn.stretchY ?? 0;
      } else {
        lx += dyn.stretchX ?? 0;
      }
    }

    if (dyn.flipX) lx = 2 * bp.x - lx;
    if (dyn.flipY) ly = 2 * bp.y - ly;

    const worldPt = matApply(m, { x: lx, y: ly });
    const label =
      param.kind === 'visibility' && dyn.visibilityState
        ? `${param.name}: ${dyn.visibilityState}`
        : param.name;

    return {
      entityId: insert.id,
      gripId: param.id,
      point: worldPt,
      kind: param.kind,
      label,
    };
  });
}

/** Apply an interactive Dynamic Block grip action (stretch, flip, rotate, or visibility cycle). */
export function applyDynamicGripAction(
  insert: InsertEntity,
  gripId: string,
  newPos: Point2D,
  doc: CadDocument,
): InsertEntity {
  const block = doc.blocks[insert.blockName];
  const next = cloneEntity(insert);
  if (!block || !block.dynamicParams) return next;

  const param = block.dynamicParams.find((p) => p.id === gripId || p.name === gripId);
  if (!param) return next;

  const dyn = { ...(next.dynamicValues ?? {}) };
  const bp = block.basePoint;

  switch (param.kind) {
    case 'flip': {
      if (param.axis === 'y') {
        dyn.flipY = !dyn.flipY;
      } else {
        dyn.flipX = !dyn.flipX;
      }
      break;
    }

    case 'visibility': {
      const stateKeys = param.states ? Object.keys(param.states) : [];
      if (stateKeys.length > 0) {
        const curIdx = dyn.visibilityState ? stateKeys.indexOf(dyn.visibilityState) : -1;
        dyn.visibilityState = stateKeys[(curIdx + 1) % stateKeys.length];
      }
      break;
    }

    case 'rotate': {
      const hasOffset =
        Math.abs(param.position.x - bp.x) > 1e-6 || Math.abs(param.position.y - bp.y) > 1e-6;
      const baseParamAngle = hasOffset ? angleBetweenPoints(bp, param.position) : 0;
      const worldAngle = angleBetweenPoints(next.position, newPos);
      dyn.extraRotation = normalizeAngle(worldAngle - (next.rotation || 0) - baseParamAngle);
      break;
    }

    case 'stretch': {
      const totalRotation = (next.rotation || 0) + (dyn.extraRotation ?? 0);
      const m = matBlockTransform(
        next.position,
        totalRotation,
        next.scaleX,
        next.scaleY,
        bp,
      );
      const inv = matInvert(m);
      if (inv) {
        const localPos = matApply(inv, newPos);
        if (dyn.flipX) localPos.x = 2 * bp.x - localPos.x;
        if (dyn.flipY) localPos.y = 2 * bp.y - localPos.y;
        if (stretchParamAxis(param, bp) === 'y') {
          dyn.stretchY = localPos.y - param.position.y;
        } else {
          dyn.stretchX = localPos.x - param.position.x;
        }
      }
      break;
    }
  }

  next.dynamicValues = dyn;
  return block.attrParamLinks?.length
    ? syncBlockAttrParamLinks(next, block, 'paramToAttr')
    : next;
}

// ============================================================================
// 3. IN-CANVAS BLOCK EDITOR SESSION HELPERS (BEDIT / BSAVE)
// ============================================================================

export function describeBlockContents(block: BlockDefinition, lang = 'en'): string {
  const objects = block.entities.length;
  const fields = block.attDefs?.length ?? 0;
  if (lang === 'da') {
    const label = `${objects} ${objects === 1 ? 'objekt' : 'objekter'}`;
    return fields === 0 ? label : `${label} og ${fields} ${fields === 1 ? 'felt' : 'felter'}`;
  }
  const objectLabel = `${objects} ${objects === 1 ? 'object' : 'objects'}`;
  return fields === 0 ? objectLabel : `${objectLabel} and ${fields} ${fields === 1 ? 'field' : 'fields'}`;
}

/** `BEDIT`: Enter an isolated in-canvas editing session for `blockName`. */
export function enterBlockEditorSession(
  doc: CadDocument,
  blockName: string,
): { editingEntities: CadEntity[]; basePoint: Point2D; fields: ReadonlyMap<string, BlockAttributeDef> } | null {
  const blk = doc.blocks[blockName];
  if (!blk) return null;

  const editingEntities = blk.entities.map((e) => cloneEntity(e, false));
  const fields = new Map<string, BlockAttributeDef>();
  for (const def of blk.attDefs ?? []) {
    // A field is editable as text in the isolated canvas. Its tag and value
    // stay in the definition, even when the displayed label is moved or resized.
    const base = makeBaseProps(doc);
    const text: TextEntity = {
      ...base,
      type: 'text',
      blockEditorFieldSourceId: base.id,
      layer: def.layer ?? '0',
      color: def.color ?? 'BYLAYER',
      text: def.tag,
      position: pt(blk.basePoint.x + def.position.x, blk.basePoint.y + def.position.y),
      height: def.height,
      rotation: def.rotation ?? 0,
      align: def.align ?? 'left',
      styleName: def.styleName,
      widthFactor: def.widthFactor,
      obliqueDeg: def.obliqueDeg,
    };
    fields.set(text.id, def);
    editingEntities.push(text);
  }
  return {
    editingEntities,
    basePoint: { x: blk.basePoint.x, y: blk.basePoint.y },
    fields,
  };
}

/** A projected block field keeps its type and identity unless the user explicitly erases or cuts it. */
export function getBlockEditorFieldWarning(
  original: readonly CadEntity[],
  edited: readonly CadEntity[],
  fields: ReadonlyMap<string, BlockAttributeDef>,
  allowRemoval: boolean,
): string | undefined {
  if (original === edited) return;
  const remaining = new Set<string>();
  for (const entity of edited) {
    if (entity.type === 'text' && entity.blockEditorFieldSourceId && entity.blockEditorFieldSourceId !== entity.id) {
      return 'Block fields have unique names. Use Add Field to create another field.';
    }
    if (isFreeField(entity) && entity.blockEditorFieldSourceId && entity.text !== entity.attDef.tag) {
      return 'Use Add Field to define block fields. Use the field grip or Properties to change its placement.';
    }
    const def = fields.get(entity.id);
    if (!def && isFreeField(entity) && entity.blockEditorFieldSourceId) remaining.add(entity.id);
    if (!def) continue;
    if (entity.type !== 'text' || entity.text !== def.tag) {
      return 'Use Add Field to define block fields. Use the field grip or Properties to change its placement.';
    }
    remaining.add(entity.id);
  }
  if (!allowRemoval && original.some(entity =>
    (fields.has(entity.id) || (isFreeField(entity) && entity.blockEditorFieldSourceId)) && !remaining.has(entity.id))) {
    return 'Block fields cannot be converted to other objects. To remove a field from every copy, select it and press Delete.';
  }
}

function entityListReferencesTarget(
  blocks: Readonly<Record<string, BlockDefinition>>,
  entities: readonly CadEntity[],
  targetName: string,
  visited: Set<string>,
  depth = 0,
): boolean {
  if (depth > 16) return false;
  for (const ent of entities) {
    if (ent.type === 'insert') {
      if (blockReferencesTarget(blocks, ent.blockName, targetName, visited)) return true;
    } else if (ent.type === 'xref') {
      if (entityListReferencesTarget(blocks, ent.entities, targetName, visited, depth + 1)) return true;
    }
  }
  return false;
}

/** Check whether block `startName` (directly or transitively, including through embedded XREFs) references `targetName`. */
export function blockReferencesTarget(
  blocks: Readonly<Record<string, BlockDefinition>>,
  startName: string,
  targetName: string,
  visited = new Set<string>(),
): boolean {
  if (startName === targetName) return true;
  if (visited.has(startName)) return false;
  visited.add(startName);
  if (!Object.prototype.hasOwnProperty.call(blocks, startName)) return false;
  const blk = blocks[startName];
  if (!blk) return false;
  return entityListReferencesTarget(blocks, blk.entities, targetName, visited);
}

/** Check whether assigning `candidateEntities` to `blockName` would introduce a circular block reference. */
export function wouldCreateBlockCycle(
  blocks: Readonly<Record<string, BlockDefinition>>,
  blockName: string,
  candidateEntities: readonly CadEntity[],
): boolean {
  return entityListReferencesTarget(blocks, candidateEntities, blockName, new Set<string>());
}

const fieldAppearance = ['layer', 'color', 'styleName', 'widthFactor', 'obliqueDeg', 'align'] as const;

/** `BSAVE`: Commit edited entities, basePoint, and any nested blocks/layers created during BEDIT back into `doc`. */
export function saveBlockEditorSession(
  doc: CadDocument,
  blockName: string,
  editedEntities: CadEntity[],
  basePoint: Point2D,
  editedLayers?: readonly Layer[],
  editedBlocks?: Readonly<Record<string, BlockDefinition>>,
  editingFields?: ReadonlyMap<string, BlockAttributeDef>,
): CadDocument {
  // The block format cannot store a view definition. Do not persist orphan members,
  // even when an autosave or script bypasses the interactive command gate.
  if (editedEntities.some(e => e.isoLinkId)) return doc;
  const existing = doc.blocks[blockName];
  const oldEntries = attributeDefKeys(existing?.attDefs);
  const oldKeyByDef = new Map<BlockAttributeDef, string>();
  for (const { key, def } of oldEntries) oldKeyByDef.set(def, key);
  const editingDefEntries = editingFields?.size ? attributeDefKeys([...editingFields.values()]) : [];
  for (const { key, def } of editingDefEntries) {
    if (!oldKeyByDef.has(def)) oldKeyByDef.set(def, key);
  }
  const clonedEntities: CadEntity[] = [];
  const attDefs: BlockAttributeDef[] = [];
  const additions: BlockAttributeDef[] = [];
  const survivingOldKeys: string[] = [];
  const survivingDefs = new Set<BlockAttributeDef>();
  const fieldEdits = new Map<string, { before: BlockAttributeDef; after: BlockAttributeDef }>();
  for (const entity of editedEntities) {
    const def = editingFields?.get(entity.id);
    if (!def) {
      if (isFreeField(entity)) additions.push(freeFieldDef(entity, basePoint));
      else clonedEntities.push(cloneEntity(entity, false));
    } else if (entity.type === 'text') {
      const oldKey = oldKeyByDef.get(def) ?? def.tag;
      // Avoid subtracting the base point from an unchanged projection, which can introduce rounding drift.
      const samePosition = entity.position.x === basePoint.x + def.position.x &&
        entity.position.y === basePoint.y + def.position.y;
      const after = {
        ...def,
        position: samePosition ? def.position : pt(entity.position.x - basePoint.x, entity.position.y - basePoint.y),
        height: entity.height,
        rotation: entity.rotation,
        align: entity.align === (def.align ?? 'left') ? def.align : entity.align,
        prompt: entity.attDef?.prompt ?? def.prompt,
        defaultValue: entity.attDef?.defaultValue ?? def.defaultValue,
        layer: entity.layer === (def.layer ?? '0') ? def.layer : entity.layer,
        color: entity.color === (def.color ?? 'BYLAYER') ? def.color : entity.color,
        styleName: entity.styleName,
        widthFactor: entity.widthFactor,
        obliqueDeg: entity.obliqueDeg,
      };
      attDefs.push(after);
      survivingOldKeys.push(oldKey);
      survivingDefs.add(def);
      if (!def.constant && (def.position.x !== after.position.x || def.position.y !== after.position.y ||
          def.height !== after.height || (def.rotation ?? 0) !== after.rotation ||
          fieldAppearance.some(k => def[k] !== after[k]))) {
        fieldEdits.set(oldKey, { before: def, after });
      }
    }
  }
  const remappedDynParams = existing?.dynamicParams
    ? remapDynamicVisibilityIndices(existing.entities, clonedEntities, existing.dynamicParams)
    : undefined;

  const updatedBlock: BlockDefinition = {
    ...(existing ?? { name: blockName }),
    name: blockName,
    basePoint: { x: basePoint.x, y: basePoint.y },
    entities: clonedEntities,
    ...(editingFields?.size || additions.length ? { attDefs: [...(editingFields ? attDefs : existing?.attDefs ?? []), ...additions] } : {}),
    ...(remappedDynParams ? { dynamicParams: remappedDynParams } : {}),
  };

  // Merge any nested block definitions created or pasted inside BEDIT (excluding `blockName` itself)
  const mergedBlocks: Record<string, BlockDefinition> = { ...doc.blocks };
  if (editedBlocks) {
    for (const [bName, bDef] of Object.entries(editedBlocks)) {
      if (bName === blockName) continue;
      if (!mergedBlocks[bName] || mergedBlocks[bName] !== bDef) {
        mergedBlocks[bName] = {
          ...bDef,
          basePoint: { ...bDef.basePoint },
          entities: bDef.entities.map((e) => cloneEntity(e, false)),
        };
      }
    }
  }
  mergedBlocks[blockName] = updatedBlock;

  // Merge new AND modified layers from BEDIT back into host document (preserving on/off, color, lock edits!)
  const editedLayerByName = new Map((editedLayers ?? []).map((l) => [l.name, l]));
  const updatedExistingLayers = doc.layers.map((l) => {
    const mod = editedLayerByName.get(l.name);
    return mod ? { ...mod } : l;
  });
  const knownLayers = new Set(updatedExistingLayers.map((l) => l.name));
  const extraLayers: Layer[] = [];
  for (const el of editedLayers ?? []) {
    if (!knownLayers.has(el.name)) {
      knownLayers.add(el.name);
      extraLayers.push({ ...el });
    }
  }
  for (const e of clonedEntities) {
    const lname = e.layer || '0';
    if (!knownLayers.has(lname)) {
      knownLayers.add(lname);
      const fromEdited = editedLayerByName.get(lname);
      extraLayers.push(
        fromEdited
          ? { ...fromEdited }
          : {
              name: lname,
              color: '#e6edf3',
              linetype: 'CONTINUOUS',
              lineweight: 0.25,
              visible: true,
              frozen: false,
              locked: false,
              printable: true,
            },
      );
    }
  }

  const savedDoc = {
    ...doc,
    layers: extraLayers.length > 0 ? [...updatedExistingLayers, ...extraLayers] : updatedExistingLayers,
    blocks: mergedBlocks,
    modifiedAt: new Date().toISOString(),
  };
  const movedDoc = moveStoredAttributes(savedDoc, blockName, fieldEdits);
  if (!editingFields?.size && !additions.length) return movedDoc;
  const editingDefSet = new Set(editingFields?.values());
  const sourceEntries = oldEntries.some(({ def }) => editingDefSet.has(def)) ? oldEntries : editingDefEntries;
  const removedKeys = new Set<string>();
  for (const { key, def } of sourceEntries) {
    if (!survivingDefs.has(def) && !def.constant) removedKeys.add(key);
  }
  const newEntries = attributeDefKeys(attDefs);
  const keyRemap = new Map<string, string>();
  for (let i = 0; i < survivingOldKeys.length; i++) {
    if (!attDefs[i].constant && survivingOldKeys[i] !== newEntries[i].key) {
      keyRemap.set(survivingOldKeys[i], newEntries[i].key);
    }
  }
  const remapped = remapBlockInsertAttributes(movedDoc, blockName, removedKeys, keyRemap);
  if (!additions.length) return remapped;
  // BSAVE adds only the new defaults. An explicit ATTSYNC can also reset imported placement and formatting.
  const added = attributeDefKeys(updatedBlock.attDefs).slice(-additions.length).filter(({ def }) => !def.constant);
  return mapBlockCopies(remapped, blockName, copy => {
    const attributes = { ...copy.attributes };
    for (const { key, def } of added) {
      if (!Object.hasOwn(attributes, key)) attributes[key] = def.defaultValue;
    }
    return { ...copy, attributes };
  });
}

/**
 * When one or more block fields are removed, surviving fields with the same tag receive lower ordinal keys from
 * `attributeDefKeys`. Drop removed keys and shift surviving values, tags and overrides onto their new keys on every
 * copy of `blockName` (model space, paper space, nested blocks and traces).
 */
function remapBlockInsertAttributes(
  doc: CadDocument,
  blockName: string,
  removedKeys: ReadonlySet<string>,
  keyRemap: ReadonlyMap<string, string>,
): CadDocument {
  if (removedKeys.size === 0 && keyRemap.size === 0) return doc;
  const remapRecord = <T>(rec: Record<string, T> | undefined): { next: Record<string, T> | undefined; changed: boolean } => {
    if (!rec) return { next: rec, changed: false };
    let changed = false;
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (removedKeys.has(k)) {
        changed = true;
        continue;
      }
      const nk = keyRemap.get(k) ?? k;
      if (nk !== k) changed = true;
      out[nk] = v;
    }
    if (!changed) return { next: rec, changed: false };
    return { next: Object.keys(out).length > 0 ? out : undefined, changed: true };
  };
  const remapInsert = (entity: CadEntity): CadEntity => {
    if (entity.type !== 'insert' || entity.blockName !== blockName) return entity;
    const attrs = remapRecord(entity.attributes);
    const overrides = remapRecord(entity.attributeOverrides);
    let tagsChanged = false;
    let nextTags: Record<string, string> | undefined = entity.attributeTags;
    if (entity.attributeTags) {
      const outTags: Record<string, string> = {};
      for (const [k, tag] of Object.entries(entity.attributeTags)) {
        if (removedKeys.has(k)) {
          tagsChanged = true;
          continue;
        }
        const nk = keyRemap.get(k) ?? k;
        if (nk !== k) tagsChanged = true;
        if (nk !== tag) outTags[nk] = tag;
        else tagsChanged = true;
      }
      if (tagsChanged) nextTags = Object.keys(outTags).length > 0 ? outTags : undefined;
    }
    if (!attrs.changed && !overrides.changed && !tagsChanged) return entity;
    const next: InsertEntity = { ...entity };
    if (attrs.changed) {
      if (attrs.next) next.attributes = attrs.next;
      else delete next.attributes;
    }
    if (overrides.changed) {
      if (overrides.next) next.attributeOverrides = overrides.next;
      else delete next.attributeOverrides;
    }
    if (tagsChanged) {
      if (nextTags) next.attributeTags = nextTags;
      else delete next.attributeTags;
    }
    return next;
  };
  let blocksChanged = false;
  const blocks = { ...doc.blocks };
  for (const [name, block] of Object.entries(doc.blocks)) {
    const entities = block.entities.map(remapInsert);
    if (entities.some((e, i) => e !== block.entities[i])) {
      blocks[name] = { ...block, entities };
      blocksChanged = true;
    }
  }
  const entities = doc.entities.map(remapInsert);
  const entitiesChanged = entities.some((e, i) => e !== doc.entities[i]);
  let layoutsChanged = false;
  const layouts = doc.layouts.map((layout) => {
    if (!layout.paperEntities) return layout;
    const paperEntities = layout.paperEntities.map(remapInsert);
    if (!paperEntities.some((e, i) => e !== layout.paperEntities![i])) return layout;
    layoutsChanged = true;
    return { ...layout, paperEntities };
  });
  let tracesChanged = false;
  const traces = doc.traces?.map((trace) => {
    const traceEnts = trace.entities.map(remapInsert);
    if (!traceEnts.some((e, i) => e !== trace.entities[i])) return trace;
    tracesChanged = true;
    return { ...trace, entities: traceEnts };
  });
  if (!blocksChanged && !entitiesChanged && !layoutsChanged && !tracesChanged) return doc;
  return {
    ...doc,
    ...(blocksChanged ? { blocks } : {}),
    ...(entitiesChanged ? { entities } : {}),
    ...(layoutsChanged ? { layouts } : {}),
    ...(tracesChanged && traces ? { traces } : {}),
  };
}

/** Imported ATTRIBs can store absolute placement. Carry their offsets from the old field to its new geometry. */
function moveStoredAttributes(
  doc: CadDocument,
  blockName: string,
  fieldEdits: ReadonlyMap<string, { before: BlockAttributeDef; after: BlockAttributeDef }>,
): CadDocument {
  if (fieldEdits.size === 0) return doc;
  const origin = pt(0, 0);
  const moveOnInsert = (entity: CadEntity): CadEntity => {
    if (entity.type !== 'insert' || entity.blockName !== blockName || !entity.attributeOverrides) return entity;
    const dyn = entity.dynamicValues;
    const linear = matBlockTransform(
      origin,
      entity.rotation + (dyn?.extraRotation ?? 0),
      entity.scaleX * (dyn?.flipX ? -1 : 1),
      entity.scaleY * (dyn?.flipY ? -1 : 1),
      origin,
    );
    const transformedAngle = (angle: number): number =>
      angleBetweenPoints(origin, matApply(linear, pt(Math.cos(angle), Math.sin(angle))));
    let updated: InsertEntity['attributeOverrides'];
    for (const [tag, { before, after }] of fieldEdits) {
      if (!Object.prototype.hasOwnProperty.call(entity.attributeOverrides, tag)) continue;
      const old = entity.attributeOverrides[tag];
      const angleBefore = before.rotation ?? 0;
      const angleAfter = after.rotation ?? 0;
      const dx = after.position.x - before.position.x;
      const dy = after.position.y - before.position.y;
      const patch: typeof old = {};
      if (old.position && (dx !== 0 || dy !== 0)) {
        const delta = matApply(linear, pt(dx, dy));
        patch.position = pt(old.position.x + delta.x, old.position.y + delta.y);
      }
      if (old.height !== undefined && before.height > 0 && after.height !== before.height) {
        patch.height = old.height * (after.height / before.height);
      }
      if (old.rotation !== undefined && angleAfter !== angleBefore) {
        patch.rotation = normalizeAngle(old.rotation + transformedAngle(angleAfter) - transformedAngle(angleBefore));
      }
      const changed = fieldAppearance.filter(k => before[k] !== after[k] && old[k] !== undefined);
      if (changed.length || Object.keys(patch).length > 0) {
        const next = { ...old, ...patch };
        for (const k of changed) delete next[k];
        (updated ??= { ...entity.attributeOverrides })[tag] = next;
      }
    }
    return updated ? { ...entity, attributeOverrides: updated } : entity;
  };
  const blocks = { ...doc.blocks };
  for (const [name, block] of Object.entries(doc.blocks)) {
    const entities = block.entities.map(moveOnInsert);
    if (entities.some((entity, index) => entity !== block.entities[index])) blocks[name] = { ...block, entities };
  }
  return {
    ...doc,
    blocks,
    entities: doc.entities.map(moveOnInsert),
    layouts: doc.layouts.map((layout) => layout.paperEntities
      ? { ...layout, paperEntities: layout.paperEntities.map(moveOnInsert) }
      : layout),
    ...(doc.traces ? { traces: doc.traces.map((trace) => ({ ...trace, entities: trace.entities.map(moveOnInsert) })) } : {}),
  };
}

// ============================================================================
// 4. WBLOCK (WRITE BLOCK / STANDALONE DOCUMENT EXTRACTION)
// ============================================================================

/**
 * `WBLOCK`: Extract either a named `BlockDefinition` or a selection of entities into
 * a clean standalone `CadDocument` shifted to `(0,0)`, keeping only used layers and
 * referenced nested blocks, ready for `writeDwg()` / `writeDxf()`.
 */
export function createWBlockDocument(
  doc: CadDocument,
  target:
    | { kind: 'block'; blockName: string }
    | { kind: 'selection'; entityIds: Set<string>; basePoint: Point2D; name: string },
): CadDocument {
  const docName = target.kind === 'block' ? target.blockName : target.name || 'WBlock';
  const outDoc = createBlankDocument(docName, doc.settings.units);
  outDoc.settings = JSON.parse(JSON.stringify(doc.settings));
  outDoc.dimStyle = { ...doc.dimStyle };
  if (doc.dimStyles) outDoc.dimStyles = JSON.parse(JSON.stringify(doc.dimStyles));
  if (doc.textStyles) outDoc.textStyles = JSON.parse(JSON.stringify(doc.textStyles));
  outDoc.currentTextStyle = doc.currentTextStyle;

  let rawEntities: CadEntity[] = [];
  let originShift: Point2D = { x: 0, y: 0 };

  if (target.kind === 'block') {
    const blk = doc.blocks[target.blockName];
    if (blk) {
      rawEntities = blk.entities.map((e) => cloneEntity(e, false));
      originShift = blk.basePoint;
    }
    if (!collectModelOnlyBlockNames(doc).has(target.blockName)) {
      outDoc.settings.annotativeScale = 1;
    }
  } else {
    const picked = doc.entities
      .filter((e) => target.entityIds.has(e.id))
      .map((e) => cloneEntity(e, false));
    const keepIds = new Map(picked.map((e) => [e.id, e.id]));
    rawEntities = picked.map((e) => remapFilletMemoryIds(e, keepIds));
    originShift = target.basePoint;
  }

  const dx = -originShift.x;
  const dy = -originShift.y;
  const hasSheetFrame = rawEntities.some((e) => e.nestCopy?.role === 'sheet');
  const shiftedEntities =
    Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9
      ? rawEntities.map((e) => {
          const moved = translateEntity(e, dx, dy);
          if (!hasSheetFrame && moved.nestCopy?.sheetBox) {
            const { sheetBox: _drop, ...restTag } = moved.nestCopy;
            return { ...moved, nestCopy: restTag };
          }
          return moved;
        })
      : rawEntities;

  const usedLayerNames = new Set<string>(['0']);
  const referencedBlocks: Record<string, BlockDefinition> = {};

  const collectRefs = (entity: CadEntity, depth = 0): void => {
    if (depth > 12) return;
    usedLayerNames.add(entity.layer || '0');
    if (entity.type === 'insert') {
      if (entity.attributeOverrides) {
        for (const ov of Object.values(entity.attributeOverrides)) {
          if (ov?.layer) usedLayerNames.add(ov.layer);
        }
      }
      const bName = entity.blockName;
      const refBlk = doc.blocks[bName];
      if (refBlk && !referencedBlocks[bName]) {
        referencedBlocks[bName] = JSON.parse(JSON.stringify(refBlk)) as BlockDefinition;
        for (const ad of refBlk.attDefs ?? []) {
          if (ad.layer) usedLayerNames.add(ad.layer);
        }
        for (const child of refBlk.entities) {
          collectRefs(child, depth + 1);
        }
      }
    } else if (entity.type === 'xref') {
      for (const child of entity.entities) {
        collectRefs(child, depth + 1);
      }
    }
  };

  for (const e of shiftedEntities) {
    collectRefs(e);
  }

  if (target.kind === 'block') {
    // Keep the block definition itself (attribute definitions, dynamic grips, links, wipeout) in the
    // written file, so WBLOCK -> reopen/INSERT never loses PLADS-style fields or "Width" grips.
    const blk = doc.blocks[target.blockName];
    if (blk && !referencedBlocks[target.blockName]) {
      referencedBlocks[target.blockName] = JSON.parse(JSON.stringify(blk)) as BlockDefinition;
      for (const ad of blk.attDefs ?? []) {
        if (ad.layer) usedLayerNames.add(ad.layer);
      }
    }
  }

  const sourceLayerByLower = new Map<string, Layer>();
  for (const l of doc.layers) {
    sourceLayerByLower.set(l.name.toLowerCase(), l);
  }
  const defaultZeroLayer = createDefaultLayers()[0];

  const finalLayers: Layer[] = [];
  const emittedLower = new Set<string>();
  for (const lname of usedLayerNames) {
    const key = lname.toLowerCase();
    if (emittedLower.has(key)) continue;
    emittedLower.add(key);
    const srcLayer = sourceLayerByLower.get(key);
    if (srcLayer) {
      finalLayers.push({ ...srcLayer });
    } else if (key === '0') {
      finalLayers.push({ ...defaultZeroLayer });
    } else {
      finalLayers.push({
        name: lname,
        color: '#e6edf3',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });
    }
  }

  outDoc.entities = shiftedEntities;
  if (target.kind === 'selection') {
    const rules = wblockRules(doc, target.entityIds, target.basePoint);
    outDoc.constraints = rules.constraints;
    outDoc.parameters = rules.parameters;
  }
  outDoc.layers = finalLayers;
  outDoc.currentLayer = usedLayerNames.has(doc.currentLayer) ? doc.currentLayer : '0';
  outDoc.blocks = referencedBlocks;
  outDoc.ucs = { origin: { x: 0, y: 0 }, rotation: 0 };

  return outDoc;
}

/**
 * Attribute definitions WBLOCK writes into the new file's model space (standard CAD convention: a block
 * written to its own file keeps its ATTDEFs as top-level attribute definitions). Positions are
 * relative to the block base point, which becomes the new file's origin.
 */
export function getWBlockModelSpaceAttDefs(doc: CadDocument, blockName: string): BlockAttributeDef[] {
  if (!Object.prototype.hasOwnProperty.call(doc.blocks, blockName)) return [];
  return (doc.blocks[blockName]?.attDefs ?? []).map((ad) => ({ ...ad, position: { x: ad.position.x, y: ad.position.y } }));
}

// ============================================================================
// 5. EXTERNAL REFERENCES (XREF, XATTACH, XCLIP, XBIND) & IMAGECLIP
// ============================================================================

function extractXrefBaseName(fileName: string, fallbackName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return fallbackName || 'XREF';
  const base = trimmed.replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '');
  return base || fallbackName || 'XREF';
}

/**
 * The objects of a referenced drawing as an Xref shows them, flattened (blocks and nested Xrefs resolved), and the
 * layers they use. xbind-lagfarver-01: objects on layers that are off or frozen in that drawing are kept, because the
 * Xref keeps its layer table (`XrefEntity.layers`): they stay hidden through it, and XBIND keeps them on their layer.
 * A nested Xref's own layers are named `nested|LAYER`; an INSERT or nested Xref on a hidden layer is left out.
 */
function collectSnapshotEntities(
  entities: readonly CadEntity[],
  refDoc: CadDocument,
  nestedLayers: Layer[],
  keepBlockScale: boolean,
  depth = 0,
): CadEntity[] {
  if (depth > 8) return [];
  const out: CadEntity[] = [];
  for (const e of entities) {
    if (e.type === 'insert') {
      if (!isEntityVisible(e, refDoc)) continue;
      let resolved = resolveDynamicInsertEntities(e, refDoc);
      if (e.clipPolygon && e.clipPolygon.length >= 3) {
        resolved = clipEntitiesToPolygon(resolved, e.clipPolygon, refDoc);
      }
      out.push(...collectSnapshotEntities(resolved, refDoc, nestedLayers, keepBlockScale, depth + 1));
    } else if (e.type === 'xref') {
      if (!e.loaded || !isEntityVisible(e, refDoc)) continue;
      const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
      let resolved = e.entities.map((ch) => transformEntityByMatrix(ch, m));
      if (e.clipPolygon && e.clipPolygon.length >= 3) {
        resolved = clipEntitiesToPolygon(resolved, e.clipPolygon, refDoc);
      }
      if (xrefHasOwnLayers(e)) {
        // The nested Xref's own layers, with its overrides in this drawing, under `nested|LAYER`.
        for (const l of e.layers!) {
          nestedLayers.push({ ...applyLayerSymbologyOverride(l, e.layerOverrides), name: nestedXrefLayerName(e.name, l.name) });
        }
        resolved = resolved.map((ch) => {
          const layer = nestedXrefLayerName(e.name, ch.layer || '0');
          return layer === ch.layer ? ch : { ...ch, layer };
        });
      }
      out.push(...collectSnapshotEntities(resolved, refDoc, nestedLayers, keepBlockScale, depth + 1));
    } else if (e.visible !== false) {
      // Hidden by its layer: kept, the Xref's layer table hides it. Hidden itself (or in a hidden INSERT): left out.
      const copy = cloneEntity(e, true);
      // A reference can be repeated, scaled, rotated and bound. Its original sheet coordinates
      // and toolpath links have no meaning in the host drawing.
      delete copy.nestCopy;
      delete copy.camKerf;
      // The resolved block's scale is transient. Preserve it before the snapshot loses the insert hierarchy.
      if (keepBlockScale) copy.ltscale = entityLinetypeFactor(e, refDoc.settings);
      out.push(copy);
    }
  }
  return out;
}

function snapshotRefDocument(refDoc: CadDocument, host: CadDocument): { entities: CadEntity[]; layers: Layer[] } {
  const nested: Layer[] = [];
  const keepBlockScale = refDoc.settings.units !== host.settings.units && refDoc.settings.linetypeUnits === 'drawing';
  const factor = planPasteUnits(clipboardUnitsOf(refDoc.settings), host.settings, undefined, 'XATTACH').factor;
  const entities = collectSnapshotEntities(refDoc.entities, refDoc, nested, keepBlockScale);
  if (factor !== 1) {
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (e.type !== 'dimension') continue;
      const dim = snapshotDimension(e, resolveDimStyle(e, refDoc));
      entities[i] = fitInsertedDimension(dim, refDoc.settings.units, host);
    }
  }
  return { entities, layers: usedLayerTable(entities, refDoc.layers, nested) };
}

/** The file name as an Xref stores it, compared without letter case and with `/` for `\\`. */
function xrefFileKey(fileName: string): string {
  return String(fileName || '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
}

/** xref-lag-i-laglisten-01: an Xref of the drawing that shows this file (the first insertion), if any. */
export function existingXrefForFile(doc: CadDocument, fileName: string, matches?: (x: PlacedXref) => boolean): XrefEntity | undefined {
  const key = xrefFileKey(fileName);
  if (!key) return undefined;
  let hit: XrefEntity | undefined;
  forEachXref(doc, (x) => {
    if (!hit && (xrefFileKey(x.fileName) === key || (x.relativePath && xrefFileKey(x.relativePath) === key)) && (!matches || matches(x))) hit = x;
  });
  return hit;
}

/** Another insertion of an attached Xref: its definition (objects, layers, the host's layer settings), placed anew. */
export function xrefInsertionOf(doc: CadDocument, xref: XrefEntity, position: Point2D, scale = 1, rotation = 0): XrefEntity {
  const { clipPolygon: _clip, ...definition } = cloneEntity(xref);
  return {
    ...definition,
    ...makeBaseProps(doc),
    id: createId('xref'),
    position: { x: position.x, y: position.y },
    scaleX: scale,
    scaleY: scale,
    rotation,
  };
}

/** The ids of every insertion of the Xref of `xrefId` (the same name, any letter case). */
export function xrefInsertionIds(doc: CadDocument, xrefId: string): string[] {
  let name: string | undefined;
  forEachXref(doc, (x) => { if (x.id === xrefId) name = x.name; });
  if (name === undefined) return [];
  const key = tableNameKey(name);
  const ids: string[] = [];
  forEachXref(doc, (x) => { if (tableNameKey(x.name) === key) ids.push(x.id); });
  return ids;
}

/** `XATTACH`: Create an `XrefEntity` snapshot referencing an external `CadDocument`. */
export function createXrefFromDocument(
  hostDoc: CadDocument,
  refDoc: CadDocument,
  fileName: string,
  position: Point2D,
  scale = 1,
  rotation = 0,
): XrefEntity {
  return prepareXref(hostDoc, refDoc, fileName, position, scale, rotation, false).xref;
}

function prepareXref(hostDoc: CadDocument, refDoc: CadDocument, fileName: string, position: Point2D, scale: number, rotation: number, fit: boolean) {
  // A browser supplies only the basename. A second file (or revision) must never
  // borrow the first one's snapshot and multiply it by the second one's scale.
  const rawName = extractXrefBaseName(fileName, refDoc.name);
  const existingNames = new Set<string>();
  forEachXref(hostDoc, x => existingNames.add(tableNameKey(x.name)));
  const sourceUnit = clipboardUnitsOf(refDoc.settings).declared ? refDoc.settings.units : undefined;
  const base = sourceUnit && existingXrefForFile(hostDoc, fileName) ? `${rawName}_${sourceUnit}` : rawName;
  let name = base;
  let suffix = 1;
  while (existingNames.has(tableNameKey(name))) {
    name = `${base}_${suffix++}`;
  }

  const attached: PlacedXref = {
    ...makeBaseProps(hostDoc),
    id: createId('xref'),
    type: 'xref',
    ...(sourceUnit ? { sourceUnit } : {}),
    name,
    fileName,
    position: { x: position.x, y: position.y },
    scaleX: scale,
    scaleY: scale,
    rotation,
    opacity: 0.75,
    loaded: true,
    ...snapshotRefDocument(refDoc, hostDoc),
  };
  const same = existingXrefForFile(hostDoc, fileName, (previous) => {
    if (previous.sourceUnit !== sourceUnit || previous.entities.length !== attached.entities.length) return false;
    const candidate = fit ? fitXrefLinetypes(hostDoc, refDoc, { ...attached, name: previous.name }, scale) : undefined;
    // A changed file pattern can have the same qualified name but different lengths.
    if (candidate?.patterns && Object.entries(candidate.patterns).some(([k, v]) =>
      !sameBlockContent(v, hostDoc.settings.linetypePatterns?.[k]))) return false;
    if (candidate?.definitions && Object.entries(candidate.definitions).some(([k, v]) =>
      !sameBlockContent(v, hostDoc.settings.linetypeDefinitions?.[k]))) return false;
    const incoming = candidate?.xref ?? attached;
    return sameBlockContent(previous.layers, incoming.layers) && sameBlockContent(previous.entities, incoming.entities);
  });
  if (same) return { xref: xrefInsertionOf(hostDoc, same, position, scale, rotation), note: false };
  return fit ? fitXrefLinetypes(hostDoc, refDoc, attached, scale) : { xref: attached, note: false };
}

/**
 * `XATTACH` with linetypes: the Xref of `createXrefFromDocument` with its dashes kept at their length in the host
 * (linjetype-skala-03), `patterns` to add to the host's table, and `note` when the host's rule cannot keep them. A
 * linetype the host names another length keeps the Xref's own pattern as `X$0$NAME` (xbind-lagfarver-01).
 */
export function createXrefWithLinetypes(
  hostDoc: CadDocument,
  refDoc: CadDocument,
  fileName: string,
  position: Point2D,
  scale = 1,
): { xref: XrefEntity; patterns?: Record<string, number[]>; definitions?: Record<string, LinetypeDefinition>; note: boolean } {
  return prepareXref(hostDoc, refDoc, fileName, position, scale, 0, true);
}

function fitXrefLinetypes(hostDoc: CadDocument, refDoc: CadDocument, attached: XrefEntity, scale: number) {
  const plan = planPasteLinetypes(
    clipboardLinetypesOf(refDoc.settings), hostDoc.settings, scale, collectLinetypeKeys(attached.entities, attached.layers ?? refDoc.layers),
  );
  if (hostDoc.settings.linetypeUnits === 'drawing' && hostDoc.settings.units !== refDoc.settings.units &&
      Number.isFinite(scale) && scale > 0 && scale !== 1) {
    attached.linetypeUnitFactor = scale;
  }
  const f = plan.ltscaleFactor;
  const scaled = f !== 1 && Number.isFinite(f) && f > 0
    ? { ...attached, entities: attached.entities.map((e) => ({ ...e, ltscale: (e.ltscale > 0 ? e.ltscale : 1) * f })) }
    : attached;
  const srcDefs = refDoc.settings.linetypeUnits === 'drawing' ? refDoc.settings.linetypeDefinitions : undefined;
  const scaledDefs = srcDefs && Number.isFinite(scale) && scale > 0 && scale !== 1
    ? Object.fromEntries(Object.entries(srcDefs).map(([k, d]) => [k, scaleLinetypeDefinition(d, scale)]))
    : srcDefs;
  const own = withOwnXrefLinetypes(scaled, plan.conflicts, scaledDefs);
  const patterns = plan.patterns || Object.keys(own.patterns).length ? { ...plan.patterns, ...own.patterns } : undefined;
  const definitions = plan.definitions || Object.keys(own.definitions).length ? { ...plan.definitions, ...own.definitions } : undefined;
  return {
    xref: own.xref,
    ...(patterns ? { patterns } : {}),
    ...(definitions ? { definitions } : {}),
    note: plan.note === 'rule' || (plan.note === 'conflict' && !plan.conflicts),
  };
}

/** `XCLIP`: Apply or clear a world-space polygonal clipping boundary on an `XrefEntity`. */
export function clipXrefEntity(
  xref: XrefEntity,
  clipPolygon: Point2D[] | undefined,
): XrefEntity {
  const next = cloneEntity(xref);
  delete next.clipOffPolygon;
  if (!clipPolygon || clipPolygon.length < 3) {
    delete next.clipPolygon;
  } else {
    next.clipPolygon = clipPolygon.map((p) => ({ x: p.x, y: p.y }));
  }
  return next;
}

/** `XCLIP OFF / ON` on an Xref: hides the clip while keeping the boundary, or restores it. Null if nothing to toggle. */
export function setXrefClipOff(xref: XrefEntity, off: boolean): XrefEntity | null {
  if (off) {
    if (!xref.clipPolygon || xref.clipPolygon.length < 3) return null;
    const next = cloneEntity(xref);
    next.clipOffPolygon = xref.clipPolygon.map((p) => ({ x: p.x, y: p.y }));
    delete next.clipPolygon;
    return next;
  }
  if (!xref.clipOffPolygon || xref.clipOffPolygon.length < 3) return null;
  const next = cloneEntity(xref);
  next.clipPolygon = xref.clipOffPolygon.map((p) => ({ x: p.x, y: p.y }));
  delete next.clipOffPolygon;
  return next;
}

/**
 * `XBIND`: Convert an `XrefEntity` into a permanent `BlockDefinition` + `InsertEntity`,
 * merging referenced layers cleanly (`'bind'` prefixes `${xrefName}$0$${layer}`, `'insert'` merges directly).
 *
 * xbind-lagfarver-01 (measured in another CAD program's console): Bind gives `x$0$A` the Xref's own colour, linetype
 * (its pattern as `X$0$NAME`), lineweight, on, frozen, locked and plot, with the Xref Manager's overrides; a nested
 * Xref's `y|A` becomes `y$0$A`. Insert puts objects on the host's layer of the same name (any letter case), which
 * keeps its values, and makes the other layers with the Xref's values; the host's linetype of the same name wins.
 * An Xref without a layer table (saved before Desk2D kept one) still gets the plain bound layers it got before.
 */
export function bindXrefIntoDocument(
  doc: CadDocument,
  xrefId: string,
  mode: 'bind' | 'insert' = 'bind',
): CadDocument {
  const xref = doc.entities.find(
    (e): e is XrefEntity => e.id === xrefId && e.type === 'xref',
  );
  if (!xref) return doc;

  const mapLayerName = (layerName: string): string => {
    const clean = layerName || '0';
    if (isHostSharedLayer(clean)) return clean;
    return mode === 'bind' ? boundXrefLayerName(xref.name, clean) : insertedXrefLayerName(clean);
  };

  // The Xref's own layers as it shows them (with its overrides), by name in any letter case.
  const ownLayers = new Map<string, Layer>();
  for (const l of xref.layers ?? []) ownLayers.set(tableNameKey(l.name), applyLayerSymbologyOverride(l, xref.layerOverrides));

  // Linetypes: Bind gives the Xref's own patterns their `X$0$NAME`; Insert keeps the name and the host's pattern wins.
  const table = doc.settings.linetypePatterns;
  const defs = doc.settings.linetypeDefinitions;
  let patterns: Record<string, number[]> | undefined;
  let definitions: Record<string, LinetypeDefinition> | undefined;
  const ownPrefix = `${xref.name.toUpperCase()}${BOUND_XREF_SEPARATOR}`;
  const mapLinetype = <T extends { linetype: string; linetypeName?: string }>(o: T): T => {
    // A file linetype drawn as CONTINUOUS (text or shapes, linjetyper-bevares-01) has its name too.
    if (!table || o.linetype === 'BYLAYER' || o.linetype === 'BYBLOCK' || (o.linetype === 'CONTINUOUS' && !o.linetypeName)) return o;
    const key = o.linetypeName ?? o.linetype;
    if (!Object.prototype.hasOwnProperty.call(table, key)) return o;
    let to = key;
    if (mode === 'bind') to = boundXrefLinetypeName(xref.name, key);
    else if (key.toUpperCase().startsWith(ownPrefix)) to = key.slice(ownPrefix.length);
    if (to === key) return o;
    if (!Object.prototype.hasOwnProperty.call(patterns ?? table, to)) (patterns ??= { ...table })[to] = [...table[key]];
    if (defs && Object.prototype.hasOwnProperty.call(defs, key) && !Object.prototype.hasOwnProperty.call(definitions ?? defs, to)) {
      const { name: _spelling, ...rest } = defs[key];
      if (Object.keys(rest).length > 0) (definitions ??= { ...defs })[to] = rest;
    }
    const { linetypeName: _old, ...rest } = o;
    return (to === o.linetype ? rest : { ...rest, linetypeName: to }) as T;
  };

  // A layer the drawing has in another letter case is that layer, spelled as the drawing spells it ("WALL" lands on
  // "Wall", as "Wall" does), so no second spelling is ever added (lag-navne-store-smaa-01).
  const knownLayers = new Map(doc.layers.map((l) => [tableNameKey(l.name), l.name] as const));
  const mergedLayers: Layer[] = [...doc.layers];
  const qualifiedToBound = new Map<string, string>();

  const ensureBoundLayer = (srcLayerName: string): string => {
    const clean = srcLayerName || '0';
    const wanted = mapLayerName(clean);
    const mappedLayer = knownLayers.get(tableNameKey(wanted)) ?? wanted;
    if (!isHostSharedLayer(clean)) {
      qualifiedToBound.set(tableNameKey(nestedXrefLayerName(xref.name, clean)), mappedLayer);
    }
    if (!knownLayers.has(tableNameKey(mappedLayer))) {
      knownLayers.set(tableNameKey(mappedLayer), mappedLayer);
      const own = ownLayers.get(tableNameKey(clean));
      if (own) {
        const { handle: _h, ...values } = own;
        mergedLayers.push(mapLinetype({ ...values, name: mappedLayer }));
      } else {
        mergedLayers.push({
          name: mappedLayer,
          color: '#94a3b8',
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
          description: `Bound from XREF ${xref.name}`,
        });
      }
    }
    return mappedLayer;
  };

  // An INSERT keeps a dash's length at any scale, as an Xref does (dxf-doerbue-stiplet-01): the objects keep theirs.
  const boundEntities = xref.entities.map((child) => {
    const mappedLayer = ensureBoundLayer(child.layer);
    return mapLinetype({
      ...cloneEntity(child, true),
      layer: mappedLayer,
    }) as CadEntity;
  });
  // Empty layers carried in the Xref's own table also bind cleanly so viewport freezes on them keep a real layer.
  for (const l of xref.layers ?? []) {
    if (!isHostSharedLayer(l.name)) ensureBoundLayer(l.name);
  }

  const rawBlockName = xref.name || 'XREF';
  const content: BlockDefinition = {
    name: rawBlockName,
    basePoint: { x: 0, y: 0 },
    description: `Bound from external reference ${xref.fileName}`,
    entities: boundEntities,
  };
  // A block name in another letter case is the same name ("Plan" and "PLAN"): never a twin (lag-navne-store-smaa-01).
  // The block an earlier bind of the same content made is used again, so binding again never adds a copy (-02).
  const blockByKey = new Map(Object.entries(doc.blocks).map(([n, b]) => [tableNameKey(n), { name: n, def: b }] as const));
  let blockName = rawBlockName;
  let reused = false;
  for (let idx = 1; ; idx++) {
    const taken = blockByKey.get(tableNameKey(blockName));
    if (!taken) break;
    if (sameBlockContent(taken.def, content)) {
      blockName = taken.name;
      reused = true;
      break;
    }
    blockName = `${rawBlockName}_${idx}`;
  }
  const blockDef: BlockDefinition = { ...content, name: blockName };

  const replacementInsert: InsertEntity = {
    id: createId('ins'),
    type: 'insert',
    layer: xref.layer || '0',
    color: xref.color,
    linetype: xref.linetype,
    lineweight: xref.lineweight,
    ltscale: xref.ltscale,
    visible: xref.visible ?? true,
    blockName,
    position: { x: xref.position.x, y: xref.position.y },
    scaleX: xref.scaleX,
    scaleY: xref.scaleY,
    rotation: xref.rotation,
    ...(xref.clipPolygon && xref.clipPolygon.length >= 3
      ? { clipPolygon: xref.clipPolygon.map((p) => ({ x: p.x, y: p.y })) }
      : {}),
  };

  const nextEntities = doc.entities.map((e) => (e.id === xrefId ? replacementInsert : e));

  const boundDoc: CadDocument = {
    ...doc,
    entities: nextEntities,
    layers: mergedLayers,
    blocks: reused ? doc.blocks : { ...doc.blocks, [blockName]: blockDef },
    ...(patterns || definitions
      ? { settings: { ...doc.settings, ...(patterns ? { linetypePatterns: patterns } : {}), ...(definitions ? { linetypeDefinitions: definitions } : {}) } }
      : {}),
    modifiedAt: new Date().toISOString(),
  };

  // xbind-visningsfelt-lag-01: keep viewport freezes, viewport overrides, layer states and isolation snapshots in sync
  // with the new bound/inserted layer names. Keep the old `x|...` entry too only while another Xref still uses it.
  const remainingQualified = new Set<string>();
  const xrefNameKey = tableNameKey(xref.name);
  let sameXrefRemains = false;
  forEachXref(boundDoc, (other) => {
    if (tableNameKey(other.name) === xrefNameKey) sameXrefRemains = true;
    for (const ch of other.entities) {
      if (!isHostSharedLayer(ch.layer)) remainingQualified.add(tableNameKey(nestedXrefLayerName(other.name, ch.layer || '0')));
    }
    for (const l of other.layers ?? []) {
      if (!isHostSharedLayer(l.name)) remainingQualified.add(tableNameKey(nestedXrefLayerName(other.name, l.name)));
    }
  });
  const prefixKey = `${xrefNameKey}${NESTED_XREF_LAYER_SEPARATOR}`;
  return remapLayerReferences(
    boundDoc,
    (name) => {
      if (!name.includes(NESTED_XREF_LAYER_SEPARATOR)) return undefined;
      const k = tableNameKey(name);
      const mapped = qualifiedToBound.get(k);
      if (mapped !== undefined) return mapped;
      if (!sameXrefRemains && k.startsWith(prefixKey)) return null;
      return undefined;
    },
    {
      includeEntities: false,
      keepSource: (name) => remainingQualified.has(tableNameKey(name)),
    },
  );
}

/** A viewport where XBIND merged an Xref layer with an existing host layer that had different visibility. */
export interface XbindViewportConflict {
  readonly layoutName: string;
  readonly viewportNumber: number;
  readonly xrefLayer: string;
  readonly targetLayer: string;
  /** True when the host layer was visible and became hidden so the hidden Xref layer would not pop up. */
  readonly hidHostLayer: boolean;
}

/**
 * xbind-visningsfelt-lag-01 (Req 3): detect viewports where XBIND merges an Xref layer into an existing host layer
 * with different visibility. Safe rule: hidden wins (nothing hidden by the user ever appears), and the user is told.
 */
export function findXbindViewportConflicts(
  doc: CadDocument,
  xrefId: string,
  mode: 'bind' | 'insert',
): XbindViewportConflict[] {
  const xref = doc.entities.find((e): e is XrefEntity => e.id === xrefId && e.type === 'xref');
  if (!xref) return [];
  const hostByKey = new Map(doc.layers.map((l) => [tableNameKey(l.name), l.name] as const));
  const pairs: Array<{ qualified: string; target: string }> = [];
  const seenSrc = new Set<string>();
  const addSrc = (raw: string) => {
    const clean = raw || '0';
    if (isHostSharedLayer(clean)) return;
    const qualified = nestedXrefLayerName(xref.name, clean);
    const qk = tableNameKey(qualified);
    if (seenSrc.has(qk)) return;
    seenSrc.add(qk);
    const wanted = mode === 'bind' ? boundXrefLayerName(xref.name, clean) : insertedXrefLayerName(clean);
    const existingHost = hostByKey.get(tableNameKey(wanted));
    if (existingHost) pairs.push({ qualified, target: existingHost });
  };
  for (const ch of xref.entities) addSrc(ch.layer);
  for (const l of xref.layers ?? []) addSrc(l.name);
  if (pairs.length === 0) return [];

  const out: XbindViewportConflict[] = [];
  const seenConflict = new Set<string>();
  for (const layout of doc.layouts) {
    const vps = layout.viewports ?? [];
    for (let vi = 0; vi < vps.length; vi++) {
      const vp = vps[vi];
      for (const { qualified, target } of pairs) {
        const srcHidden = isLayerHiddenInViewport(vp, qualified);
        const hostHidden = isLayerHiddenInViewport(vp, target);
        if (srcHidden === hostHidden) continue;
        const ck = `${layout.id}\u0000${vi}\u0000${tableNameKey(target)}`;
        if (seenConflict.has(ck)) continue;
        seenConflict.add(ck);
        out.push({
          layoutName: layout.name,
          viewportNumber: vi + 1,
          xrefLayer: qualified,
          targetLayer: target,
          hidHostLayer: srcHidden && !hostHidden,
        });
      }
    }
  }
  return out;
}

/** Translated history lines explaining viewport visibility merges during XBIND. */
export function xbindViewportConflictLines(
  doc: CadDocument,
  xrefId: string,
  mode: 'bind' | 'insert',
): string[] {
  return findXbindViewportConflicts(doc, xrefId, mode).map((c) =>
    c.hidHostLayer
      ? historyLine(
          'XBIND: Layer "{layer}" was kept hidden in viewport {viewport} on "{sheet}" because "{xrefLayer}" was hidden there. Press Ctrl+Z to undo, or use VPLAYER to change it.',
          { layer: c.targetLayer, viewport: c.viewportNumber, sheet: c.layoutName, xrefLayer: c.xrefLayer },
        )
      : historyLine(
          'XBIND: Layer "{layer}" stayed hidden in viewport {viewport} on "{sheet}", so objects from "{xrefLayer}" are hidden there too. Press Ctrl+Z to undo, or use VPLAYER to change it.',
          { layer: c.targetLayer, viewport: c.viewportNumber, sheet: c.layoutName, xrefLayer: c.xrefLayer },
        ),
  );
}

/**
 * xref-lag-i-laglisten-01: XBIND of an Xref binds every insertion of it (facit: `-XREF _B x` with 6 insertions gives
 * one block `x` and 6 INSERTs), so all of them share one block and the same `x$0$A` layers.
 */
export function bindXrefGroup(doc: CadDocument, xrefId: string, mode: 'bind' | 'insert' = 'bind'): CadDocument {
  const ids = xrefInsertionIds(doc, xrefId);
  let out = doc;
  for (const id of ids.length ? ids : [xrefId]) out = bindXrefIntoDocument(out, id, mode);
  return out;
}

/** Unload (or load) every insertion of the Xref of `xrefId`. */
export function setXrefGroupLoaded(doc: CadDocument, xrefId: string, loaded: boolean): CadDocument {
  const ids = new Set(xrefInsertionIds(doc, xrefId));
  return mapXrefs(doc, (e) => (ids.has(e.id) && e.loaded !== loaded ? { ...e, loaded } : e));
}

/** Detach every insertion of the Xref of `xrefId` and prune its stale `x|*` layer references. */
export function detachXrefGroup(doc: CadDocument, xrefId: string): CadDocument {
  const ids = new Set(xrefInsertionIds(doc, xrefId));
  if (ids.size === 0) return doc;
  const removedNames = new Set<string>();
  const removedQualified = new Set<string>();
  forEachXref(doc, (x) => {
    if (!ids.has(x.id)) return;
    removedNames.add(tableNameKey(x.name));
    for (const ch of x.entities) {
      if (!isHostSharedLayer(ch.layer)) removedQualified.add(tableNameKey(nestedXrefLayerName(x.name, ch.layer || '0')));
    }
    for (const l of x.layers ?? []) {
      if (!isHostSharedLayer(l.name)) removedQualified.add(tableNameKey(nestedXrefLayerName(x.name, l.name)));
    }
  });
  const keep = (list: CadEntity[]) => (list.some((e) => ids.has(e.id)) ? list.filter((e) => !ids.has(e.id)) : list);
  const layouts = doc.layouts?.map((l) => (l.paperEntities && keep(l.paperEntities) !== l.paperEntities ? { ...l, paperEntities: keep(l.paperEntities) } : l));
  const nextDoc: CadDocument = { ...doc, entities: keep(doc.entities), ...(layouts ? { layouts } : {}) };
  const remainingQualified = new Set<string>();
  const remainingNames = new Set<string>();
  forEachXref(nextDoc, (x) => {
    remainingNames.add(tableNameKey(x.name));
    for (const ch of x.entities) {
      if (!isHostSharedLayer(ch.layer)) remainingQualified.add(tableNameKey(nestedXrefLayerName(x.name, ch.layer || '0')));
    }
    for (const l of x.layers ?? []) {
      if (!isHostSharedLayer(l.name)) remainingQualified.add(tableNameKey(nestedXrefLayerName(x.name, l.name)));
    }
  });
  return remapLayerReferences(
    nextDoc,
    (name) => {
      if (!name.includes(NESTED_XREF_LAYER_SEPARATOR)) return undefined;
      const k = tableNameKey(name);
      if (remainingQualified.has(k)) return undefined;
      if (removedQualified.has(k)) return null;
      const sep = k.indexOf(NESTED_XREF_LAYER_SEPARATOR);
      if (sep > 0) {
        const prefix = k.slice(0, sep);
        if (removedNames.has(prefix) && !remainingNames.has(prefix)) return null;
      }
      return undefined;
    },
    { includeEntities: false },
  );
}

/** Rename every insertion of an Xref group and remap its `oldName|<layer>` references in viewports and states. */
export function renameXrefGroup(doc: CadDocument, xrefId: string, newName: string): CadDocument {
  const trimmed = newName.trim();
  if (!isValidTableName(trimmed)) return doc;
  const ids = new Set(xrefInsertionIds(doc, xrefId));
  if (ids.size === 0) return doc;
  let oldName: string | undefined;
  let clash = false;
  forEachXref(doc, (x) => {
    if (ids.has(x.id)) oldName ??= x.name;
    else if (tableNameKey(x.name) === tableNameKey(trimmed)) clash = true;
  });
  if (!oldName || clash || oldName === trimmed) return doc;
  const oldKey = tableNameKey(oldName);
  const oldPrefix = `${oldKey}${NESTED_XREF_LAYER_SEPARATOR}`;
  const renamed = mapXrefs(doc, (x) => (ids.has(x.id) ? { ...x, name: trimmed } : x));
  const remapped = remapLayerReferences(
    renamed,
    (name) => {
      const sep = name.indexOf(NESTED_XREF_LAYER_SEPARATOR);
      if (sep <= 0) return undefined;
      const k = tableNameKey(name);
      if (!k.startsWith(oldPrefix)) return undefined;
      return `${trimmed}${NESTED_XREF_LAYER_SEPARATOR}${name.slice(sep + 1)}`;
    },
    { includeEntities: false },
  );
  return { ...remapped, modifiedAt: new Date().toISOString() };
}

/** Reload an existing `XrefEntity` in `doc` with fresh entities from `freshRefDoc`. */
export function reloadXrefEntity(
  doc: CadDocument,
  xrefId: string,
  freshRefDoc: CadDocument,
  newFileName?: string,
): CadDocument {
  // xref-lag-i-laglisten-01: every insertion of the Xref shows the file again. The host's settings of its layers
  // (`x|A`) are kept, as VISRETAIN 1 does; an Xref with `visRetain: false` takes the file's layers as they are.
  const ids = new Set(xrefInsertionIds(doc, xrefId));
  if (ids.size === 0) return doc;
  const fresh = snapshotRefDocument(freshRefDoc, doc);
  // Reload replaces the raw snapshot. Apply the same unit and global dash conversion as
  // attach, independently of any extra scale the user gave an individual insertion.
  const source = clipboardUnitsOf(freshRefDoc.settings);
  const factor = planPasteUnits(source, doc.settings, undefined, 'XATTACH').factor;
  let definition: ReturnType<typeof fitXrefLinetypes> | undefined;
  const freshLayerSpelling = new Map<string, string>();
  for (const l of fresh.layers) {
    if (!isHostSharedLayer(l.name)) freshLayerSpelling.set(tableNameKey(l.name), l.name);
  }
  for (const ch of fresh.entities) {
    const clean = ch.layer || '0';
    if (!isHostSharedLayer(clean) && !freshLayerSpelling.has(tableNameKey(clean))) {
      freshLayerSpelling.set(tableNameKey(clean), clean);
    }
  }
  const nextFile = newFileName?.trim();
  let nextName: string | undefined;
  let targetXrefName: string | undefined;
  const oldQualified = new Set<string>();
  const next = mapXrefs(doc, (e: PlacedXref) => {
    if (!ids.has(e.id)) return e;
    if (!targetXrefName && nextFile && e.name === extractXrefBaseName(e.fileName, '')) {
      nextName = extractXrefBaseName(nextFile, e.name);
    }
    targetXrefName ??= e.name;
    for (const ch of e.entities) {
      if (!isHostSharedLayer(ch.layer)) oldQualified.add(tableNameKey(nestedXrefLayerName(e.name, ch.layer || '0')));
    }
    for (const l of e.layers ?? []) {
      if (!isHostSharedLayer(l.name)) oldQualified.add(tableNameKey(nestedXrefLayerName(e.name, l.name)));
    }
    const { layerOverrides: oldOv, sourceUnit, linetypeUnitFactor: _oldFactor, ...rest } = cloneEntity(e);
    let nextOv: typeof oldOv;
    if (e.visRetain !== false && oldOv) {
      const cleaned: NonNullable<typeof oldOv> = {};
      for (const [k, v] of Object.entries(oldOv)) {
        const spelling = freshLayerSpelling.get(tableNameKey(k));
        if (spelling !== undefined) cleaned[spelling] = v;
      }
      if (Object.keys(cleaned).length > 0) nextOv = cleaned;
    }
    // A replacement may itself have switched units. Keep the user's extra X/Y factors.
    const oldFactor = sourceUnit && source.declared
      ? planPasteUnits({ units: sourceUnit, declared: true }, doc.settings, undefined, 'XATTACH').factor
      : factor;
    const ratio = Number.isFinite(oldFactor) && oldFactor > 0 ? factor / oldFactor : 1;
    definition ??= fitXrefLinetypes(doc, freshRefDoc, { ...rest, ...fresh }, factor);
    const { entities, layers, linetypeUnitFactor } = definition.xref;
    return {
      ...rest,
      ...(nextOv ? { layerOverrides: nextOv } : {}),
      ...(linetypeUnitFactor !== undefined ? { linetypeUnitFactor } : {}),
      ...(source.declared ? { sourceUnit: source.units } : {}),
      scaleX: e.scaleX * ratio,
      scaleY: e.scaleY * ratio,
      loaded: true,
      entities,
      layers,
      ...(nextFile ? { fileName: nextFile } : {}),
    };
  });
  if (!targetXrefName) return { ...next, modifiedAt: new Date().toISOString() };

  // Keep viewport/state names aligned with the reloaded Xref's layer table: update letter case, prune removed layers.
  const freshQualified = new Map<string, string>();
  for (const src of freshLayerSpelling.values()) {
    const q = nestedXrefLayerName(targetXrefName, src);
    freshQualified.set(tableNameKey(q), q);
  }
  const otherQualified = new Set<string>();
  forEachXref(next, (other) => {
    if (ids.has(other.id)) return;
    for (const ch of other.entities) {
      if (!isHostSharedLayer(ch.layer)) otherQualified.add(tableNameKey(nestedXrefLayerName(other.name, ch.layer || '0')));
    }
    for (const l of other.layers ?? []) {
      if (!isHostSharedLayer(l.name)) otherQualified.add(tableNameKey(nestedXrefLayerName(other.name, l.name)));
    }
  });
  const prefixKey = `${tableNameKey(targetXrefName)}${NESTED_XREF_LAYER_SEPARATOR}`;
  const synced = remapLayerReferences(
    next,
    (name) => {
      if (!name.includes(NESTED_XREF_LAYER_SEPARATOR)) return undefined;
      const k = tableNameKey(name);
      const hit = freshQualified.get(k);
      if (hit !== undefined) return hit === name ? undefined : hit;
      if (otherQualified.has(k)) return undefined;
      if (oldQualified.has(k) || k.startsWith(prefixKey)) return null;
      return undefined;
    },
    { includeEntities: false },
  );
  const patterns = definition?.patterns;
  const definitions = definition?.definitions;
  return {
    ...(nextName ? renameXrefGroup(synced, xrefId, nextName) : synced),
    ...(patterns || definitions ? { settings: {
      ...synced.settings,
      ...(patterns ? { linetypePatterns: { ...synced.settings.linetypePatterns, ...patterns } } : {}),
      ...(definitions ? { linetypeDefinitions: { ...synced.settings.linetypeDefinitions, ...definitions } } : {}),
    } } : {}),
    modifiedAt: new Date().toISOString(),
  };
}

/** `IMAGECLIP`: Apply or clear a world-space polygonal clipping boundary on an `ImageEntity`. */
export function clipImageEntity(
  img: ImageEntity,
  clipPolygon: Point2D[] | undefined,
): ImageEntity {
  const next = cloneEntity(img);
  delete next.clipOffPolygon;
  if (!clipPolygon || clipPolygon.length < 3) {
    delete next.clipPolygon;
  } else {
    next.clipPolygon = clipPolygon.map((p) => ({ x: p.x, y: p.y }));
  }
  return next;
}

/** `XCLIP / IMAGECLIP OFF / ON` on an Image: hides the clip while keeping the boundary, or restores it. */
export function setImageClipOff(img: ImageEntity, off: boolean): ImageEntity | null {
  if (off) {
    if (!img.clipPolygon || img.clipPolygon.length < 3) return null;
    const next = cloneEntity(img);
    next.clipOffPolygon = img.clipPolygon.map((p) => ({ x: p.x, y: p.y }));
    delete next.clipPolygon;
    return next;
  }
  if (!img.clipOffPolygon || img.clipOffPolygon.length < 3) return null;
  const next = cloneEntity(img);
  next.clipPolygon = img.clipOffPolygon.map((p) => ({ x: p.x, y: p.y }));
  delete next.clipOffPolygon;
  return next;
}

/** Whether a block, Xref or image currently has a clip (active or turned off). */
export function entityHasClip(e: CadEntity | undefined): boolean {
  if (!e) return false;
  if (e.type === 'insert') return Boolean((e.clipPolygon && e.clipPolygon.length >= 3) || e.clipFilter);
  if (e.type === 'xref' || e.type === 'image') {
    return Boolean((e.clipPolygon && e.clipPolygon.length >= 3) || (e.clipOffPolygon && e.clipOffPolygon.length >= 3));
  }
  return false;
}

/** Whether a block, Xref or image has a clip that is currently turned off. */
export function entityClipIsOff(e: CadEntity | undefined): boolean {
  if (!e) return false;
  if (e.type === 'insert') return Boolean(e.clipFilter?.off && !(e.clipPolygon && e.clipPolygon.length >= 3));
  if (e.type === 'xref' || e.type === 'image') {
    return Boolean(e.clipOffPolygon && e.clipOffPolygon.length >= 3 && !(e.clipPolygon && e.clipPolygon.length >= 3));
  }
  return false;
}
