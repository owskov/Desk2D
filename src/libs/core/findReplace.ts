import type { BlockDefinition, CadDocument, CadEntity, InsertEntity } from './types';
import { entityBBox } from './entityOps';
import { getInsertAttributeRows } from './blockOps';
import { isEntityLocked, isEntityVisible } from './colors';

/**
 * Find & Replace (FIND) for the whole drawing: Model space and the paper of every layout. One engine for the panel
 * (Ribbon, Ctrl+F and the FIND command open it) and `findAndReplaceText`, so the count and the message are the same.
 *
 * Searched: TEXT, MTEXT, ARCTEXT, LEADER, a dimension's text override, TABLE title and cells, and the attributes of
 * each block copy. Text inside the definitions of the blocks the drawing uses (a customer's title block) is counted
 * (`inBlocks`) and, with `includeBlocks`, found and replaced in the definition, so every copy shows the new text. Not
 * searched: constant fields, fields (`fieldExpr`, the drawing computes them), XREFs, dimension and hatch blocks, and the
 * title block Desk2D prints from the layout settings.
 *
 * - Whole words only is on unless `wholeWord: false` (find-erstat-rest-01): 4711-A finds "4711-A." and "(4711-A)",
 *   never "4711-AB" or "4711-A/2". A word is letters, digits and `_`, joined by `-`, `.`, `/` or an apostrophe when a
 *   letter or digit follows (item numbers), and by `,` between digits (a decimal comma). Chinese, Japanese and Thai
 *   write words without spaces, so their characters never make a match part of a longer word. A match that is only
 *   part of a longer word is counted (`partial`) and, with whole words off, marked with that word (`partOf`).
 * - Text on a locked layer is found but never changed. The result says how many were skipped and on which layers.
 * - Text the drawing does not show (layer off or frozen, a hidden object or attribute) is found and counted before
 *   anything is changed. Replace changes it unless `includeHidden: false`.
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
  /** Not shown by the drawing (layer off or frozen, hidden object or attribute) and not locked. */
  hidden: boolean;
  /** Whole words off only: the longer word this match is part of. */
  partOf?: string;
  /**
   * A text inside the definition of this block (`includeBlocks`). `entityId` is then the copy of the block that shows
   * it (to select and zoom to) and `blockEntityId` the text in the definition.
   */
  blockName?: string;
  blockEntityId?: string;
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
  /** Matches the drawing does not show, not locked (part of `total`). */
  hidden: number;
  /** Layers of the hidden matches, in drawing order. */
  hiddenLayers: string[];
  /**
   * Matches that are only part of a longer word. With whole words on they are left out of `total` and the list; with
   * whole words off they are in both and marked with `partOf`.
   */
  partial: number;
  /** The first few longer words those matches are part of (for the panel's note). */
  partialWords: string[];
  /** What Replace All changes with these options and `replacement` (all of `total` but locked, left-out hidden and text that already reads as the replacement). */
  replaceable: number;
  /** Matches in the text of block definitions. Part of `total` (and the list) only with `includeBlocks`. */
  inBlocks: number;
}

export interface FindReplaceAllResult {
  doc: CadDocument;
  /** Occurrences that were changed. */
  count: number;
  changedIds: string[];
  /** Occurrences on locked layers that were left as they are. */
  skippedLocked: number;
  lockedLayers: string[];
  /** Hidden occurrences left because `includeHidden` was false. */
  skippedHidden: number;
  hiddenLayers: string[];
}

export const FIND_LIST_LIMIT = 2000;
const PARTIAL_WORDS_SHOWN = 3;

interface Space {
  id: string;
  name: string;
  entities: readonly CadEntity[];
}

export interface FindOptions {
  /** Only `doc.entities`: the Block Editor shows the block there, and its layouts are not saved from it. */
  modelOnly?: boolean;
  /** Whole words only. Default true. */
  wholeWord?: boolean;
  /** Replace text the drawing does not show. Default true; the search finds and counts it either way. */
  includeHidden?: boolean;
  /** `searchText`: the replacement, so `replaceable` is exactly what Replace All will change. */
  replacement?: string;
  /** Also find and replace the text inside the blocks the drawing uses (changes the block, so every copy). Default false. */
  includeBlocks?: boolean;
}

/** What the panel starts with. Whole words: a match too few is shown in the panel, a match too many changes the drawing without a word (K5). */
export const FIND_DEFAULTS = { wholeWord: true, includeHidden: true } as const;

/** A block whose text is searched, and the first copy of it in the drawing (top level, with its space). */
interface BlockUse {
  name: string;
  block: BlockDefinition;
  host: CadEntity;
  space: Space;
}

/**
 * The blocks the searched spaces use, also blocks inside blocks, each once with its first copy. XREFs are edited in
 * their own file; dimension (`*D`), hatch (`*X`) and table (`*T`) blocks are made from their objects.
 */
function blocksInUse(doc: CadDocument, spaces: readonly Space[], scopeIds?: ReadonlySet<string>): BlockUse[] {
  const out = new Map<string, BlockUse>();
  const visit = (name: string, host: CadEntity, space: Space, depth: number) => {
    if (out.has(name) || depth > 16 || !Object.prototype.hasOwnProperty.call(doc.blocks, name)) return;
    const block = doc.blocks[name];
    if (!block || block.xref || /^\*[DXT]/i.test(name)) return;
    out.set(name, { name, block, host, space });
    for (const c of block.entities) if (c.type === 'insert') visit(c.blockName, host, space, depth + 1);
  };
  for (const space of spaces) {
    for (const e of space.entities) if (e.type === 'insert' && inScope(e, scopeIds)) visit(e.blockName, e, space, 0);
  }
  return [...out.values()];
}

/** A text of a block is drawn on the layer of its copy when it is on layer 0. */
const asDrawn = (e: CadEntity, host: CadEntity): CadEntity => (e.layer === '0' ? { ...e, layer: host.layer } : e);

/** `doc` with `fn` applied to the objects of block `name` (the same object when nothing changed). */
function mapBlock(doc: CadDocument, name: string, fn: (e: CadEntity) => CadEntity): CadDocument {
  const block = doc.blocks[name];
  let changed = false;
  const entities = block.entities.map((e) => {
    const n = fn(e);
    if (n !== e) changed = true;
    return n;
  });
  return changed ? { ...doc, blocks: { ...doc.blocks, [name]: { ...block, entities } } } : doc;
}

/** The object `id` of Model (`space` 'model') or of that layout's sheet. */
function entityIn(doc: CadDocument, space: string, id: string): CadEntity | undefined {
  const list = space === 'model' ? doc.entities : doc.layouts?.find((l) => l.id === space)?.paperEntities;
  return list?.find((e) => e.id === id);
}

function spacesOf(doc: CadDocument, opts?: FindOptions): Space[] {
  const model: Space = { id: 'model', name: 'Model', entities: doc.entities };
  if (opts?.modelOnly) return [model];
  return [model, ...(doc.layouts ?? []).map((l) => ({ id: l.id, name: l.name, entities: l.paperEntities ?? [] }))];
}

/**
 * Runs of visible characters. `starts[i]`/`ends[i]` give the stored span of visible character i (null: 1:1).
 * `ctxStart` is where the run begins in the slot's visible text, which joins the runs and puts a line break between
 * paragraphs, so a word split by a format code is still one word.
 */
interface Segment {
  text: string;
  offset: number;
  starts: number[] | null;
  ends: number[] | null;
  ctxStart: number;
  /** A line break comes before this run. */
  breakBefore?: boolean;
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
  let ctxLen = 0;
  let pendingBreak = false;
  const flush = () => {
    if (text) {
      if (pendingBreak && out.length > 0) ctxLen += 1;
      out.push({ text, offset: 0, starts, ends, ctxStart: ctxLen, ...(pendingBreak && out.length > 0 ? { breakBefore: true } : {}) });
      ctxLen += text.length;
      pendingBreak = false;
    }
    text = '';
    starts = [];
    ends = [];
  };
  const lineBreak = () => {
    flush();
    pendingBreak = true;
  };
  const add = (ch: string, from: number, to: number) => {
    text += ch;
    starts.push(from);
    ends.push(to);
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\n' || ch === '\r') {
      lineBreak();
      continue;
    }
    if (ch === '{' || ch === '}') {
      flush();
      continue;
    }
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'P') {
        lineBreak();
        i++;
        continue;
      }
      if (next === 'L' || next === 'l' || next === 'O' || next === 'o') {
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

interface SlotText {
  segments: Segment[];
  /** The visible text of the whole slot, for the word test. */
  context: string;
}

function textOfSlot(str: string, mtext: boolean): SlotText {
  if (!str) return { segments: [], context: '' };
  if (!mtext) return { segments: [{ text: str, offset: 0, starts: null, ends: null, ctxStart: 0 }], context: str };
  const segments = mtextVisibleSegments(str);
  return { segments, context: segments.map((s) => (s.breakBefore ? `\n${s.text}` : s.text)).join('') };
}

/** Text typed into MTEXT stays text: a backslash or brace is escaped so it is not read as a format code. */
function escapeMText(s: string): string {
  return s.replace(/[\\{}]/g, (c) => `\\${c}`);
}

// --- Words -------------------------------------------------------------------------------------------------------

const WORD_CHAR = /^[\p{L}\p{N}\p{M}_]$/u;
const DIGIT = /^\p{Nd}$/u;
/** Scripts written without spaces between words: their characters never extend a word. */
const NO_SPACE_SCRIPT = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u;
/** Join two word characters into one word (item numbers such as 4711-A/2, 12.5, don't). */
const JOINERS = new Set(['-', '.', '/', "'", '\u2019', '\u2010', '\u2011']);

function isWordChar(ch: string): boolean {
  return ch !== '' && WORD_CHAR.test(ch) && !NO_SPACE_SCRIPT.test(ch);
}

/** The character (code point) that ends at `i`, or ''. */
function charBefore(s: string, i: number): string {
  if (i <= 0) return '';
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = s.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(i - 2, i);
  }
  return s[i - 1];
}

/** The character (code point) that starts at `i`, or ''. */
function charAt(s: string, i: number): string {
  if (i >= s.length) return '';
  const cp = s.codePointAt(i);
  return cp === undefined ? '' : String.fromCodePoint(cp);
}

function joins(left: string, mid: string, right: string): boolean {
  if (mid === ',') return DIGIT.test(left) && DIGIT.test(right);
  return JOINERS.has(mid) && isWordChar(left) && isWordChar(right);
}

/** Where the word that the character at `i` belongs to continues to the left, or -1 when it starts at `i`. */
function stepLeft(s: string, i: number): number {
  const first = charAt(s, i);
  if (!isWordChar(first)) return -1;
  const p = charBefore(s, i);
  if (isWordChar(p)) return i - p.length;
  if (p === '') return -1;
  const pp = charBefore(s, i - p.length);
  return joins(pp, p, first) ? i - p.length - pp.length : -1;
}

/** Where the word that the character before `j` belongs to continues to the right, or -1 when it ends at `j`. */
function stepRight(s: string, j: number): number {
  const last = charBefore(s, j);
  if (!isWordChar(last)) return -1;
  const n = charAt(s, j);
  if (isWordChar(n)) return j + n.length;
  if (n === '') return -1;
  const nn = charAt(s, j + n.length);
  return joins(last, n, nn) ? j + n.length + nn.length : -1;
}

/** The longer word a match at [a, b) of `s` is part of, or null when the match is a whole word. */
function longerWord(s: string, a: number, b: number): string | null {
  let from = a;
  let to = b;
  for (let k = stepLeft(s, from); k >= 0; k = stepLeft(s, from)) from = k;
  for (let k = stepRight(s, to); k >= 0; k = stepRight(s, to)) to = k;
  return from === a && to === b ? null : s.slice(from, to);
}

// --- Matching ----------------------------------------------------------------------------------------------------

/** Turkish dotted and dotless i: i/İ and ı/I are pairs, I/i as in other languages, and ı is never i. */
const TURKISH_I: Record<string, string> = { i: 'İ', 'İ': 'i', I: 'ı', 'ı': 'I' };
const REGEX_SYNTAX = /[.*+?^${}()|[\]\\]/g;
const CLASS_SYNTAX = /[\\\]^[-]/g;

function caseVariants(ch: string): string[] {
  const set = new Set([ch]);
  for (const v of [ch.toLowerCase(), ch.toUpperCase()]) {
    if (Array.from(v).length === 1) set.add(v);
  }
  if (TURKISH_I[ch]) set.add(TURKISH_I[ch]);
  return [...set];
}

/** The query as typed, matched per character in both cases (Unicode; the Turkish i pairs above). */
function queryRegExp(query: string, matchCase: boolean): RegExp {
  let src = '';
  for (const ch of query) {
    const variants = matchCase ? [ch] : caseVariants(ch);
    src += variants.length === 1
      ? ch.replace(REGEX_SYNTAX, '\\$&')
      : `[${variants.map((v) => v.replace(CLASS_SYNTAX, '\\$&')).join('')}]`;
  }
  return new RegExp(src, 'gu');
}

interface RawMatch {
  start: number;
  end: number;
  visibleStart: number;
  visibleText: string;
  /** The visible text that matched. */
  matched: string;
  /** The longer word the match is part of. */
  partOf?: string;
}

/** Every match in the visible text, as spans of the stored string. `partial` collects the parts of longer words left out. */
function matchesIn(str: string, mtext: boolean, re: RegExp, wholeWord: boolean, partial?: RawMatch[]): RawMatch[] {
  const found: RawMatch[] = [];
  const { segments, context } = textOfSlot(str, mtext);
  for (const seg of segments) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(seg.text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const a = m.index;
      const b = a + m[0].length - 1;
      const word = longerWord(context, seg.ctxStart + a, seg.ctxStart + b + 1);
      const raw: RawMatch = {
        start: seg.starts ? seg.starts[a] : seg.offset + a,
        end: seg.ends ? seg.ends[b] : seg.offset + b + 1,
        visibleStart: a,
        visibleText: seg.text,
        matched: m[0],
        ...(word !== null ? { partOf: word } : {}),
      };
      if (word !== null && wholeWord) partial?.push(raw);
      else found.push(raw);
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
  /** A hidden attribute: the drawing does not show it. */
  invisible?: boolean;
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
        .map((row) => ({ field: 'attribute' as const, value: row.value, mtext: false, attrTag: row.tag, ...(row.invisible ? { invisible: true } : {}) }));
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

const pushOnce = (list: string[], name: string) => {
  if (!list.includes(name)) list.push(name);
};

/** All matches with counts. The list stops at `FIND_LIST_LIMIT`; the counts do not. */
export function searchText(
  doc: CadDocument,
  query: string,
  matchCase: boolean,
  scopeIds?: ReadonlySet<string>,
  opts?: FindOptions,
): FindSearchResult {
  const result: FindSearchResult = {
    items: [], total: 0, locked: 0, lockedLayers: [], hidden: 0, hiddenLayers: [], partial: 0, partialWords: [], replaceable: 0, inBlocks: 0,
  };
  if (!query) return result;
  const wholeWord = opts?.wholeWord ?? FIND_DEFAULTS.wholeWord;
  const includeHidden = opts?.includeHidden ?? FIND_DEFAULTS.includeHidden;
  const re = queryRegExp(query, matchCase);
  const notePartial = (m: RawMatch) => {
    result.partial += 1;
    if (m.partOf && result.partialWords.length < PARTIAL_WORDS_SHOWN) pushOnce(result.partialWords, m.partOf);
  };
  const spaces = spacesOf(doc, opts);
  const targets: Array<{ e: CadEntity; space: Space; use?: BlockUse }> = [];
  for (const space of spaces) for (const e of space.entities) if (inScope(e, scopeIds)) targets.push({ e, space });
  // The Block Editor shows one block in `entities` (modelOnly): its own blocks are not searched from there.
  if (!opts?.modelOnly) {
    for (const use of blocksInUse(doc, spaces, scopeIds)) for (const e of use.block.entities) targets.push({ e, space: use.space, use });
  }
  for (const { e, space, use } of targets) {
    {
      const drawn = use ? asDrawn(e, use.host) : e;
      const locked = isEntityLocked(drawn, doc) || (use ? isEntityLocked(use.host, doc) : false);
      const shown = isEntityVisible(drawn, doc) && (use ? isEntityVisible(use.host, doc) : true);
      let bbox: FindMatchItem['bbox'] | undefined;
      for (const slot of slotsOf(e, doc)) {
        const left: RawMatch[] = [];
        const found = matchesIn(slot.value, slot.mtext, re, wholeWord, left);
        if (use) {
          result.inBlocks += found.length;
          if (!opts?.includeBlocks) continue;
        }
        left.forEach(notePartial);
        if (found.length === 0) continue;
        const hidden = !locked && (!shown || Boolean(slot.invisible));
        result.total += found.length;
        if (locked) {
          result.locked += found.length;
          pushOnce(result.lockedLayers, drawn.layer);
        } else if (hidden) {
          result.hidden += found.length;
          pushOnce(result.hiddenLayers, drawn.layer);
        }
        found.forEach((m, occ) => {
          if (m.partOf !== undefined) notePartial(m);
          if (!locked && !(hidden && !includeHidden) && m.matched !== opts?.replacement) result.replaceable += 1;
          if (result.items.length >= FIND_LIST_LIMIT) return;
          if (bbox === undefined) bbox = entityBBox(use ? use.host : e, doc);
          result.items.push({
            key: `${use ? `block:${use.name}` : space.id}:${e.id}:${slot.field}:${slot.rowIdx ?? ''}:${slot.colIdx ?? ''}:${slot.attrTag ?? ''}:${occ}`,
            entityId: use ? use.host.id : e.id,
            ...(use ? { blockName: use.name, blockEntityId: e.id } : {}),
            space: space.id,
            spaceName: space.name,
            layer: drawn.layer,
            locked,
            hidden,
            ...(m.partOf !== undefined ? { partOf: m.partOf } : {}),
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
 * Replaces the one occurrence `item` points to. A match on a locked layer, a hidden one with `includeHidden: false`,
 * or text that changed since the search, is left as it is (`changed: false`).
 */
export function replaceSingleTextMatch(
  doc: CadDocument,
  item: FindMatchItem,
  replacement: string,
  opts?: Pick<FindOptions, 'includeHidden'>,
): { doc: CadDocument; changed: boolean } {
  const includeHidden = opts?.includeHidden ?? FIND_DEFAULTS.includeHidden;
  let changed = false;
  const host = item.blockName ? entityIn(doc, item.space, item.entityId) : undefined;
  const replaceIn = (e: CadEntity, drawn: CadEntity): CadEntity => {
    if (changed || isEntityLocked(drawn, doc) || (host && isEntityLocked(host, doc))) return e;
    const slot = slotsOf(e, doc).find((s) =>
      s.field === item.field && s.rowIdx === item.rowIdx && s.colIdx === item.colIdx && s.attrTag === item.attrTag);
    if (!slot || slot.value !== item.fullText) return e;
    if (!includeHidden && (!isEntityVisible(drawn, doc) || (host && !isEntityVisible(host, doc)) || slot.invisible)) return e;
    if (item.matchStart < 0 || item.matchStart + item.matchLength > slot.value.length) return e;
    // Already the replacement: nothing changes and no Undo step is made.
    if (item.matchText === replacement) return e;
    const insert = slot.mtext ? escapeMText(replacement) : replacement;
    changed = true;
    return withSlot(e, slot, spliceAll(slot.value, [{ start: item.matchStart, end: item.matchStart + item.matchLength, visibleStart: 0, visibleText: '', matched: '' }], insert));
  };
  if (item.blockName && item.blockEntityId) {
    // A text inside a block: the block's definition changes, so every copy of it.
    if (!host || !Object.prototype.hasOwnProperty.call(doc.blocks, item.blockName)) return { doc, changed: false };
    const next = mapBlock(doc, item.blockName, (e) => (e.id === item.blockEntityId ? replaceIn(e, asDrawn(e, host)) : e));
    return { doc: changed ? next : doc, changed };
  }
  const next = mapSpaces(doc, (e) => (e.id !== item.entityId ? e : replaceIn(e, e)));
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
  const result: FindReplaceAllResult = { doc, count: 0, changedIds: [], skippedLocked: 0, lockedLayers: [], skippedHidden: 0, hiddenLayers: [] };
  if (!query) return result;
  const wholeWord = opts?.wholeWord ?? FIND_DEFAULTS.wholeWord;
  const includeHidden = opts?.includeHidden ?? FIND_DEFAULTS.includeHidden;
  const re = queryRegExp(query, matchCase);
  const replaceIn = (e: CadEntity, drawn: CadEntity, host?: CadEntity): CadEntity => {
    const locked = isEntityLocked(drawn, doc) || (host ? isEntityLocked(host, doc) : false);
    const shown = isEntityVisible(drawn, doc) && (host ? isEntityVisible(host, doc) : true);
    let out = e;
    for (const slot of slotsOf(e, doc)) {
      // An occurrence that already reads as the replacement is not a change, so it is not counted.
      const found = matchesIn(slot.value, slot.mtext, re, wholeWord).filter((m) => m.matched !== replacement);
      if (found.length === 0) continue;
      if (locked) {
        result.skippedLocked += found.length;
        pushOnce(result.lockedLayers, drawn.layer);
        continue;
      }
      if (!includeHidden && (!shown || slot.invisible)) {
        result.skippedHidden += found.length;
        pushOnce(result.hiddenLayers, drawn.layer);
        continue;
      }
      result.count += found.length;
      out = withSlot(out, slot, spliceAll(slot.value, found, slot.mtext ? escapeMText(replacement) : replacement));
    }
    if (out !== e) pushOnce(result.changedIds, host ? host.id : e.id);
    return out;
  };
  let next = mapSpaces(doc, (e) => (inScope(e, scopeIds) ? replaceIn(e, e) : e), opts);
  if (opts?.includeBlocks && !opts.modelOnly) {
    // The same document and Undo step: text inside the blocks the drawing uses (each block once).
    for (const use of blocksInUse(doc, spacesOf(doc, opts), scopeIds)) {
      next = mapBlock(next, use.name, (e) => replaceIn(e, asDrawn(e, use.host), use.host));
    }
  }
  return { ...result, doc: result.count > 0 ? next : doc };
}

/**
 * Core FIND & REPLACE (all occurrences, whole drawing). Same engine, rule and count as the Find & Replace panel:
 * whole words only and hidden text included unless `opts` says otherwise.
 */
export function findAndReplaceText(
  doc: CadDocument,
  query: string,
  replacement: string,
  caseSensitive = false,
  opts?: Omit<FindOptions, 'replacement'>,
): { doc: CadDocument; matchCount: number; skippedLocked: number; lockedLayers: string[]; skippedHidden: number; hiddenLayers: string[] } {
  const r = replaceAllTextMatches(doc, query, replacement, caseSensitive, undefined, opts);
  return { doc: r.doc, matchCount: r.count, skippedLocked: r.skippedLocked, lockedLayers: r.lockedLayers, skippedHidden: r.skippedHidden, hiddenLayers: r.hiddenLayers };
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
  skippedHidden = 0,
  hiddenLayers: readonly string[] = [],
): string[] {
  const lines: string[] = [];
  if (count > 0) {
    lines.push(`FIND: Replaced ${count} ${count === 1 ? 'occurrence' : 'occurrences'} of "${query}" with "${replacement}".`);
  }
  if (skippedLocked > 0) {
    lines.push(`FIND: ${skippedLocked} on locked layers not changed (${lockedLayers.join(', ')}). Unlock the layer in the Layers panel and replace again.`);
  }
  if (skippedHidden > 0) {
    lines.push(`FIND: ${skippedHidden} not visible (layer off or frozen, or hidden) not changed (${hiddenLayers.join(', ')}).`);
  }
  if (lines.length === 0) lines.push(`FIND: No matches found for "${query}".`);
  return lines;
}
