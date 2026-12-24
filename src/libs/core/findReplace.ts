import type { CadDocument, CadEntity, InsertEntity } from './types';
import { entityBBox } from './entityOps';
import { getInsertAttributeRows } from './blockOps';
import { isEntityLocked } from './colors';

/**
 * Find & Replace (FIND) for the whole drawing: Model space and the paper of every layout. One engine for the panel
 * (Ribbon, Ctrl+F and the FIND command open it) and `findAndReplaceText`, so the count and the message are the same.
 *
 * Searched: TEXT, MTEXT, ARCTEXT, LEADER, a dimension's text override, TABLE title and cells, and the attributes of
 * each block copy. Not searched: text inside block definitions, constant fields, fields (`fieldExpr`, the drawing
 * computes them) and the title block Desk2D prints from the layout settings.
 *
 * - Text on a locked layer is found but never changed. The result says how many were skipped and on which layers.
 * - The replacement is used as typed (no `$&` or `$$` patterns). In MTEXT only the visible text is searched, so a
 *   format code such as `\P` or `{\fArial;…}` is never changed, and `\`, `{` and `}` in the replacement are escaped.
 */

export type FindField = 'text' | 'dimOverride' | 'tableTitle' | 'tableCell' | 'attribute';

export interface FindMatchItem {
  key: string;
  entityId: string;
  /** `'model'` or the layout id the object is drawn on. */
  space: string;
  /** "Model" or the layout's name. */
  spaceName: string;
  layer: string;
  /** On a locked layer: shown, but Replace leaves it. */
  locked: boolean;
  entityType: string;
  field: FindField;
  rowIdx?: number;
  colIdx?: number;
  attrTag?: string;
  occurrenceIdx: number;
  /** Position in the stored string (MTEXT: with its format codes). */
  matchStart: number;
  matchLength: number;
  /** The visible text that matched (as the user sees it, without MTEXT codes). */
  matchText: string;
  /** The stored string the match was found in. */
  fullText: string;
  snippet: string;
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

export interface FindSearchResult {
  /** The first `FIND_LIST_LIMIT` matches, in drawing order (Model, then each layout). */
  items: FindMatchItem[];
  /** All matches, also those past the list limit. */
  total: number;
  /** Matches on locked layers (part of `total`). */
  locked: number;
  /** Locked layers that hold a match, in drawing order. */
  lockedLayers: string[];
}

export interface FindReplaceAllResult {
  doc: CadDocument;
  /** Occurrences that were changed. */
  count: number;
  changedIds: string[];
  /** Occurrences on locked layers that were left as they are. */
  skippedLocked: number;
  lockedLayers: string[];
}

export const FIND_LIST_LIMIT = 2000;

interface Space {
  id: string;
  name: string;
  entities: readonly CadEntity[];
}

export interface FindOptions {
  /** Only `doc.entities`: the Block Editor shows the block there, and its layouts are not saved from it. */
  modelOnly?: boolean;
}

function spacesOf(doc: CadDocument, opts?: FindOptions): Space[] {
  const model: Space = { id: 'model', name: 'Model', entities: doc.entities };
  if (opts?.modelOnly) return [model];
  return [model, ...(doc.layouts ?? []).map((l) => ({ id: l.id, name: l.name, entities: l.paperEntities ?? [] }))];
}

/** Runs of visible characters. `starts[i]`/`ends[i]` give the stored span of visible character i (null: 1:1). */
interface Segment {
  text: string;
  offset: number;
  starts: number[] | null;
  ends: number[] | null;
}

const MTEXT_ARG_CODES = /[fFHCcSWQAaTp]/;
const MAX_CTRL_ARG_LEN = 128;

/** Same rule as `parseRichMText`: a code argument ends at `;` within 128 characters, not across `{`, `}` or a line. */
function codeEnd(raw: string, start: number): number {
  const limit = Math.min(raw.length, start + MAX_CTRL_ARG_LEN);
  for (let j = start; j < limit; j++) {
    const c = raw[j];
    if (c === ';') return j;
    if (c === '\n' || c === '\r' || c === '{' || c === '}') return -1;
    if (c === '\\' && j + 1 < limit) j++;
  }
  return -1;
}

/** The text an MTEXT shows, split where a format code, group or line break sits (the lexer of `parseRichMText`). */
export function mtextVisibleSegments(raw: string): Segment[] {
  const out: Segment[] = [];
  let text = '';
  let starts: number[] = [];
  let ends: number[] = [];
  const flush = () => {
    if (text) out.push({ text, offset: 0, starts, ends });
    text = '';
    starts = [];
    ends = [];
  };
  const add = (ch: string, from: number, to: number) => {
    text += ch;
    starts.push(from);
    ends.push(to);
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\n' || ch === '\r' || ch === '{' || ch === '}') {
      flush();
      continue;
    }
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'P' || next === 'L' || next === 'l' || next === 'O' || next === 'o') {
        flush();
        i++;
        continue;
      }
      if (next === '~') {
        add(' ', i, i + 2);
        i++;
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') {
        add(next, i, i + 2);
        i++;
        continue;
      }
      if (MTEXT_ARG_CODES.test(next)) {
        const semi = codeEnd(raw, i + 2);
        if (semi > i + 1) {
          flush();
          i = semi;
          continue;
        }
      }
    }
    add(ch, i, i + 1);
  }
  flush();
  return out;
}

function segmentsOf(str: string, mtext: boolean): Segment[] {
  if (!str) return [];
  return mtext ? mtextVisibleSegments(str) : [{ text: str, offset: 0, starts: null, ends: null }];
}

/** Text typed into MTEXT stays text: a backslash or brace is escaped so it is not read as a format code. */
function escapeMText(s: string): string {
  return s.replace(/[\\{}]/g, (c) => `\\${c}`);
}

function queryRegExp(query: string, matchCase: boolean): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
}

interface RawMatch {
  start: number;
  end: number;
  visibleStart: number;
  visibleText: string;
  /** The visible text that matched. */
  matched: string;
}

/** Every match in the visible text, as spans of the stored string. */
function matchesIn(str: string, mtext: boolean, re: RegExp): RawMatch[] {
  const found: RawMatch[] = [];
  for (const seg of segmentsOf(str, mtext)) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(seg.text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const a = m.index;
      const b = a + m[0].length - 1;
      found.push({
        start: seg.starts ? seg.starts[a] : seg.offset + a,
        end: seg.ends ? seg.ends[b] : seg.offset + b + 1,
        visibleStart: a,
        visibleText: seg.text,
        matched: m[0],
      });
    }
  }
  return found;
}

function spliceAll(str: string, spans: readonly RawMatch[], insert: string): string {
  let out = '';
  let at = 0;
  for (const s of spans) {
    out += str.slice(at, s.start) + insert;
    at = s.end;
  }
  return out + str.slice(at);
}

function makeSnippet(text: string, start: number, len: number): string {
  const flat = text.replace(/\s+/g, ' ');
  if (flat.length <= 46) return flat;
  const from = Math.max(0, start - 14);
  const to = Math.min(flat.length, start + len + 20);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to)}${to < flat.length ? '…' : ''}`;
}

/** One searchable string of an object. `set` writes a new value and returns the changed object. */
interface TextSlot {
  field: FindField;
  value: string;
  mtext: boolean;
  rowIdx?: number;
  colIdx?: number;
  attrTag?: string;
}

function slotsOf(e: CadEntity, doc: CadDocument): TextSlot[] {
  switch (e.type) {
    case 'text':
    case 'mtext':
    case 'arctext':
    case 'leader':
      if ('fieldExpr' in e && e.fieldExpr) return [];
      return e.text ? [{ field: 'text', value: e.text, mtext: e.type === 'mtext' }] : [];
    case 'dimension':
      return e.textOverride ? [{ field: 'dimOverride', value: e.textOverride, mtext: false }] : [];
    case 'table': {
      const slots: TextSlot[] = e.title ? [{ field: 'tableTitle', value: e.title, mtext: false }] : [];
      e.cells.forEach((row, r) => row.forEach((cell, c) => {
        if (cell) slots.push({ field: 'tableCell', value: cell, mtext: false, rowIdx: r, colIdx: c });
      }));
      return slots;
    }
    case 'insert':
      // The values the drawing shows, also a block default and an attribute without a field. A constant field is
      // edited in the block. `tag` is the key, so the second of two fields with the same tag is its own slot.
      return getInsertAttributeRows(e, doc)
        .filter((row) => !row.constant && row.value)
        .map((row) => ({ field: 'attribute' as const, value: row.value, mtext: false, attrTag: row.tag }));
    default:
      return [];
  }
}

function withSlot(e: CadEntity, slot: TextSlot, value: string): CadEntity {
  switch (slot.field) {
    case 'text':
      return 'text' in e ? ({ ...e, text: value } as CadEntity) : e;
    case 'dimOverride':
      return e.type === 'dimension' ? { ...e, textOverride: value } : e;
    case 'tableTitle':
      return e.type === 'table' ? { ...e, title: value } : e;
    case 'tableCell':
      if (e.type !== 'table' || slot.rowIdx === undefined || slot.colIdx === undefined) return e;
      return {
        ...e,
        cells: e.cells.map((row, r) => (r === slot.rowIdx ? row.map((c, ci) => (ci === slot.colIdx ? value : c)) : row)),
      };
    case 'attribute':
      return e.type === 'insert' && slot.attrTag
        ? ({ ...e, attributes: { ...(e.attributes ?? {}), [slot.attrTag]: value } } as InsertEntity)
        : e;
  }
}

function inScope(e: CadEntity, scopeIds?: ReadonlySet<string>): boolean {
  return !scopeIds || scopeIds.size === 0 || scopeIds.has(e.id);
}

/** All matches with counts. The list stops at `FIND_LIST_LIMIT`; the counts do not. */
export function searchText(
  doc: CadDocument,
  query: string,
  matchCase: boolean,
  scopeIds?: ReadonlySet<string>,
  opts?: FindOptions,
): FindSearchResult {
  const result: FindSearchResult = { items: [], total: 0, locked: 0, lockedLayers: [] };
  if (!query) return result;
  const re = queryRegExp(query, matchCase);
  for (const space of spacesOf(doc, opts)) {
    for (const e of space.entities) {
      if (!inScope(e, scopeIds)) continue;
      const locked = isEntityLocked(e, doc);
      let bbox: FindMatchItem['bbox'] | undefined;
      for (const slot of slotsOf(e, doc)) {
        const found = matchesIn(slot.value, slot.mtext, re);
        if (found.length === 0) continue;
        result.total += found.length;
        if (locked) {
          result.locked += found.length;
          if (!result.lockedLayers.includes(e.layer)) result.lockedLayers.push(e.layer);
        }
        found.forEach((m, occ) => {
          if (result.items.length >= FIND_LIST_LIMIT) return;
          if (bbox === undefined) bbox = entityBBox(e, doc);
          result.items.push({
            key: `${space.id}:${e.id}:${slot.field}:${slot.rowIdx ?? ''}:${slot.colIdx ?? ''}:${slot.attrTag ?? ''}:${occ}`,
            entityId: e.id,
            space: space.id,
            spaceName: space.name,
            layer: e.layer,
            locked,
            entityType: e.type.toUpperCase(),
            field: slot.field,
            rowIdx: slot.rowIdx,
            colIdx: slot.colIdx,
            attrTag: slot.attrTag,
            occurrenceIdx: occ,
            matchStart: m.start,
            matchLength: m.end - m.start,
            matchText: m.matched,
            fullText: slot.value,
            snippet: makeSnippet(m.visibleText, m.visibleStart, m.end - m.start),
            bbox: bbox ?? null,
          });
        });
      }
    }
  }
  return result;
}

/** One addressable entry per occurrence (the list of the panel). */
export function findTextMatches(
  doc: CadDocument,
  query: string,
  matchCase: boolean,
  scopeIds?: ReadonlySet<string>,
  opts?: FindOptions,
): FindMatchItem[] {
  return searchText(doc, query, matchCase, scopeIds, opts).items;
}

function mapSpaces(doc: CadDocument, fn: (e: CadEntity) => CadEntity, opts?: FindOptions): CadDocument {
  let entitiesChanged = false;
  const entities = doc.entities.map((e) => {
    const n = fn(e);
    if (n !== e) entitiesChanged = true;
    return n;
  });
  let layoutsChanged = false;
  const layouts = (doc.layouts ?? []).map((l) => {
    if (opts?.modelOnly || !l.paperEntities?.length) return l;
    let changed = false;
    const paperEntities = l.paperEntities.map((e) => {
      const n = fn(e);
      if (n !== e) changed = true;
      return n;
    });
    if (!changed) return l;
    layoutsChanged = true;
    return { ...l, paperEntities };
  });
  if (!entitiesChanged && !layoutsChanged) return doc;
  return { ...doc, ...(entitiesChanged ? { entities } : {}), ...(layoutsChanged ? { layouts } : {}) };
}

/**
 * Replaces the one occurrence `item` points to. A match on a locked layer, or text that changed since the search,
 * is left as it is (`changed: false`).
 */
export function replaceSingleTextMatch(
  doc: CadDocument,
  item: FindMatchItem,
  replacement: string,
): { doc: CadDocument; changed: boolean } {
  let changed = false;
  const next = mapSpaces(doc, (e) => {
    if (changed || e.id !== item.entityId || isEntityLocked(e, doc)) return e;
    const slot = slotsOf(e, doc).find((s) =>
      s.field === item.field && s.rowIdx === item.rowIdx && s.colIdx === item.colIdx && s.attrTag === item.attrTag);
    if (!slot || slot.value !== item.fullText) return e;
    if (item.matchStart < 0 || item.matchStart + item.matchLength > slot.value.length) return e;
    // Already the replacement: nothing changes and no Undo step is made.
    if (item.matchText === replacement) return e;
    const insert = slot.mtext ? escapeMText(replacement) : replacement;
    changed = true;
    return withSlot(e, slot, spliceAll(slot.value, [{ start: item.matchStart, end: item.matchStart + item.matchLength, visibleStart: 0, visibleText: '', matched: '' }], insert));
  });
  return { doc: changed ? next : doc, changed };
}

/** Replaces every occurrence that is not on a locked layer, in one new document (one Undo step). */
export function replaceAllTextMatches(
  doc: CadDocument,
  query: string,
  replacement: string,
  matchCase: boolean,
  scopeIds?: ReadonlySet<string>,
  opts?: FindOptions,
): FindReplaceAllResult {
  const result: FindReplaceAllResult = { doc, count: 0, changedIds: [], skippedLocked: 0, lockedLayers: [] };
  if (!query) return result;
  const re = queryRegExp(query, matchCase);
  const next = mapSpaces(doc, (e) => {
    if (!inScope(e, scopeIds)) return e;
    const locked = isEntityLocked(e, doc);
    let out = e;
    for (const slot of slotsOf(e, doc)) {
      // An occurrence that already reads as the replacement is not a change, so it is not counted.
      const found = matchesIn(slot.value, slot.mtext, re).filter((m) => m.matched !== replacement);
      if (found.length === 0) continue;
      if (locked) {
        result.skippedLocked += found.length;
        if (!result.lockedLayers.includes(e.layer)) result.lockedLayers.push(e.layer);
        continue;
      }
      result.count += found.length;
      out = withSlot(out, slot, spliceAll(slot.value, found, slot.mtext ? escapeMText(replacement) : replacement));
    }
    if (out !== e) result.changedIds.push(e.id);
    return out;
  }, opts);
  return { ...result, doc: result.count > 0 ? next : doc };
}

/** Core FIND & REPLACE (all occurrences, whole drawing). Same engine and count as the Find & Replace panel. */
export function findAndReplaceText(
  doc: CadDocument,
  query: string,
  replacement: string,
  caseSensitive = false,
): { doc: CadDocument; matchCount: number; skippedLocked: number; lockedLayers: string[] } {
  const r = replaceAllTextMatches(doc, query, replacement, caseSensitive);
  return { doc: r.doc, matchCount: r.count, skippedLocked: r.skippedLocked, lockedLayers: r.lockedLayers };
}

/**
 * The history lines of a replace (English; the history shows them in the UI language). The same for Replace and
 * Replace All, from the panel whether it was opened from the Ribbon, Ctrl+F or the FIND command.
 */
export function findReplaceHistoryLines(
  query: string,
  replacement: string,
  count: number,
  skippedLocked = 0,
  lockedLayers: readonly string[] = [],
): string[] {
  const lines: string[] = [];
  if (count > 0) {
    lines.push(`FIND: Replaced ${count} ${count === 1 ? 'occurrence' : 'occurrences'} of "${query}" with "${replacement}".`);
  }
  if (skippedLocked > 0) {
    lines.push(`FIND: ${skippedLocked} on locked layers not changed (${lockedLayers.join(', ')}). Unlock the layer in the Layers panel and replace again.`);
  }
  if (lines.length === 0) lines.push(`FIND: No matches found for "${query}".`);
  return lines;
}
