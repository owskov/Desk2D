/**
 * DXF engraving text engine (feature group `dxf_engrave_filename`).
 *
 * Puts the file name (or any template / free text) into a part drawing as single-line stroke text
 * on a dedicated engraving layer / pen number (ACI colour), placed automatically INSIDE the part's
 * outer contour with a clearance margin to every edge and hole. Pure TypeScript, no dependencies.
 *
 * Pipeline per file:  `renderEngraveTemplate` → `planEngraving` (placement search) → `applyEngravePlan`.
 * All profile lengths are in millimetres and converted to the drawing's units per file, so a batch
 * of mixed mm / inch drawings gets physically identical text.
 */
import type { Point2D } from '@geom/index';
import { pt } from '@geom/index';
import type { CurvePrimitive } from '@geom/types';
import {
  aciToHex,
  createId,
  entityToPrimitives,
  explodeEntity,
  isEntityVisible,
  MAX_BLOCK_RECURSION_DEPTH,
  PAPER_SIZES_MM,
  layerColorAci,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type Layer,
  type PolylineEntity,
  type TextEntity,
  type TextStyle,
} from '@core/index';
import { getBuiltInStrokeFont, layoutStrokeTextSegments, type StrokeFontFamily } from '@core/v4StrokeFonts';
import { mtextLinePitch } from '@core/textMetrics';
import { ellipseHasClosedContour, extractNestableParts } from './nestingEngine';
import { layerRoleByName } from '../laser/layerRoles';

// ───────────────────────────────────────────── Profile ─────────────────────────────────────────────

export type EngraveOutputMode = 'text' | 'polylines';
export type EngraveAlign = 'left' | 'center' | 'right';
export type EngravePlacement =
  | 'auto'
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';
export type EngraveExtraTextPosition = 'after' | 'below' | 'before';

export type EngraveNameRule =
  | {
      kind: 'trim-left-delim';
      delim: string;
      /** 1-based occurrence index (1 = first occurrence, 2 = second, ...). */
      count: number;
      /** Count occurrences starting from the left or from the right end of the string. */
      from: 'left' | 'right';
      /** True removes the delimiter itself as well; false keeps the delimiter. */
      includeDelim: boolean;
    }
  | {
      kind: 'trim-right-delim';
      delim: string;
      count: number;
      from: 'left' | 'right';
      includeDelim: boolean;
    }
  | {
      kind: 'trim-left-chars';
      count: number;
    }
  | {
      kind: 'trim-right-chars';
      count: number;
    }
  | {
      kind: 'replace';
      find: string;
      replaceWith: string;
      regex?: boolean;
      ignoreCase?: boolean;
    };

export const ENGRAVE_PLACEMENTS: readonly EngravePlacement[] = [
  'auto',
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

export interface EngraveProfile {
  /** Display name of the saved preset. */
  name: string;
  /** Engraving layer name (kept separate from the cutting layer). */
  layer: string;
  /** Pen number = AutoCAD Colour Index 1..255 written to the layer and each engraving entity. */
  aci: number;
  /**
   * The engraving takes the colour of an existing engraving layer, so one layer never has two colours in the laser
   * program (graveringsramme-konflikt-01). False once the user picks a pen: then `aci` is used. A new layer gets `aci`.
   */
  penFromLayer: boolean;
  /** Single-line stroke font (laser/CNC engraves the centre line, no outline text). */
  font: StrokeFontFamily;
  /** Preferred cap height in mm. */
  textHeightMm: number;
  /** Smallest acceptable cap height in mm when shrinking to fit. */
  minTextHeightMm: number;
  /** Optional max text block width in mm (0 = only limited by the part). */
  maxWidthMm: number;
  /** Clearance in mm from the text block to every edge and hole. */
  marginMm: number;
  /** Preferred placement zone inside the part contour (`'auto'` = largest free space near centre). */
  placement: EngravePlacement;
  /** `'auto'` tries horizontal, vertical and the part's long-edge direction; a number fixes the angle in degrees. */
  rotation: 'auto' | number;
  /** Horizontal alignment of the two lines inside the text block. */
  align: EngraveAlign;
  /** Ordered filename extraction / trimming / replace rules applied to `{base}` before rendering templates. */
  nameRules: EngraveNameRule[];
  /** Template for the main line, e.g. `{base}`. */
  template: string;
  /** Template for the optional second (sub) line; empty = no sub line unless a file gives free text. */
  subTemplate: string;
  /** Optional batch-wide extra text appended/prepended/stacked on all files (supports template tokens). */
  extraText: string;
  /** Where `extraText` is placed relative to the main text (`'after'`, `'below'`, or `'before'`). */
  extraTextPosition: EngraveExtraTextPosition;
  /** Sub line height as a fraction of the main line height. */
  subLineRatio: number;
  /** `'text'` writes TEXT entities with a stroke-font style; `'polylines'` explodes them for machines that ignore TEXT. */
  output: EngraveOutputMode;
  /** Remove existing objects on the engraving layer before adding the new text (re-run safe). */
  replaceExisting: boolean;
  /**
   * Layers (comma separated) whose closed shapes are only reference frames, never cut-outs — the batch-wide form
   * of a row's "Only a frame" confirmation. Empty = every such shape is a cut-out until a row confirms it.
   */
  frameLayers: string;
}

export const DEFAULT_ENGRAVE_PROFILE: Readonly<EngraveProfile> = Object.freeze({
  name: 'Laser engrave',
  layer: 'ENGRAVE',
  aci: 5,
  penFromLayer: true,
  font: 'simplex',
  textHeightMm: 5,
  minTextHeightMm: 2,
  maxWidthMm: 0,
  marginMm: 2,
  placement: 'auto',
  rotation: 'auto',
  align: 'center',
  nameRules: [],
  template: '{base}',
  subTemplate: '',
  extraText: '',
  extraTextPosition: 'after',
  subLineRatio: 0.7,
  output: 'text',
  replaceExisting: true,
  frameLayers: '',
});

const FONTS: readonly StrokeFontFamily[] = ['simplex', 'romans', 'iso', 'gothic'];
const EXTRA_POSITIONS: readonly EngraveExtraTextPosition[] = ['after', 'below', 'before'];

function num(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function sanitizeNameRule(raw: unknown): EngraveNameRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case 'trim-left-delim':
    case 'trim-right-delim':
      return {
        kind: r.kind,
        delim: typeof r.delim === 'string' ? r.delim.slice(0, 64) : '_',
        count: Math.round(num(r.count, 1, 1, 50)),
        from: r.from === 'right' ? 'right' : 'left',
        includeDelim: typeof r.includeDelim === 'boolean' ? r.includeDelim : true,
      };
    case 'trim-left-chars':
    case 'trim-right-chars':
      return {
        kind: r.kind,
        count: Math.round(num(r.count, 1, 0, 500)),
      };
    case 'replace':
      return {
        kind: 'replace',
        find: typeof r.find === 'string' ? r.find.slice(0, 128) : '',
        replaceWith: typeof r.replaceWith === 'string' ? r.replaceWith.slice(0, 128) : '',
        regex: r.regex === true,
        ignoreCase: r.ignoreCase === true,
      };
    default:
      return null;
  }
}

/** Validate / clamp an untrusted (e.g. localStorage) profile into a safe `EngraveProfile`. */
export function sanitizeEngraveProfile(raw: unknown): EngraveProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_ENGRAVE_PROFILE;
  const layer = typeof r.layer === 'string' && r.layer.trim() ? r.layer.trim().slice(0, 64) : d.layer;
  const textHeightMm = num(r.textHeightMm, d.textHeightMm, 0.1, 1000);
  const rot = r.rotation === 'auto' ? 'auto' : num(r.rotation, NaN, -360, 360);
  const rawRules = Array.isArray(r.nameRules) ? r.nameRules.slice(0, 16) : [];
  const nameRules = rawRules.map(sanitizeNameRule).filter((x): x is EngraveNameRule => x !== null);
  return {
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 64) : d.name,
    layer: layer.replace(/[<>/\\":;?*|=`]/g, '_'),
    aci: Math.round(num(r.aci, d.aci, 1, 255)),
    // A preset saved before this setting: a pen other than the default was chosen by the user.
    penFromLayer: typeof r.penFromLayer === 'boolean' ? r.penFromLayer : Math.round(num(r.aci, d.aci, 1, 255)) === d.aci,
    font: FONTS.includes(r.font as StrokeFontFamily) ? (r.font as StrokeFontFamily) : d.font,
    textHeightMm,
    // Kept independent of the height (planning uses min(height, minHeight)), so editing one never rewrites the other.
    minTextHeightMm: num(r.minTextHeightMm, d.minTextHeightMm, 0.05, 1000),
    maxWidthMm: num(r.maxWidthMm, d.maxWidthMm, 0, 100000),
    marginMm: num(r.marginMm, d.marginMm, 0, 1000),
    placement: ENGRAVE_PLACEMENTS.includes(r.placement as EngravePlacement) ? (r.placement as EngravePlacement) : d.placement,
    rotation: Number.isFinite(rot as number) || rot === 'auto' ? (rot as 'auto' | number) : d.rotation,
    align: r.align === 'left' || r.align === 'right' || r.align === 'center' ? r.align : d.align,
    nameRules,
    template: typeof r.template === 'string' ? r.template.slice(0, 500) : d.template,
    subTemplate: typeof r.subTemplate === 'string' ? r.subTemplate.slice(0, 500) : d.subTemplate,
    extraText: typeof r.extraText === 'string' ? r.extraText.slice(0, 500) : d.extraText,
    extraTextPosition: EXTRA_POSITIONS.includes(r.extraTextPosition as EngraveExtraTextPosition)
      ? (r.extraTextPosition as EngraveExtraTextPosition)
      : d.extraTextPosition,
    subLineRatio: num(r.subLineRatio, d.subLineRatio, 0.2, 1.5),
    output: r.output === 'polylines' ? 'polylines' : 'text',
    replaceExisting: typeof r.replaceExisting === 'boolean' ? r.replaceExisting : d.replaceExisting,
    frameLayers:
      typeof r.frameLayers === 'string'
        ? r.frameLayers
            .split(',')
            .map((s) => s.trim().replace(/[<>/\\":;?*|=`]/g, '_'))
            .filter(Boolean)
            .join(', ')
            .slice(0, 300)
        : d.frameLayers,
  };
}

// ───────────────────────────────────────────── Templates ─────────────────────────────────────────────

export interface EngraveTemplateContext {
  /** Original file name including extension, e.g. `PART-0042_rev-B.dxf`. */
  fileName: string;
  /** 1-based sequence number of the file in the batch. */
  index: number;
  /** Date used for `{date}` (defaults to now). */
  date?: Date;
  /** Optional ordered filename extraction rules applied to `{base}` / `{name-without-ext}`. */
  nameRules?: readonly EngraveNameRule[];
}

export const ENGRAVE_TEMPLATE_TOKENS: ReadonlyArray<{ token: string; help: string }> = [
  { token: '{base}', help: 'File name without extension (after Filename rules); supports |after:D:N |afterLast:D:N |before:D:N |beforeLast:D:N |skip:N |chop:N |slice:A:B |replace:F:R' },
  { token: '{raw-base}', help: 'Original file name without extension (ignoring Filename rules)' },
  { token: '{name}', help: 'File name with extension' },
  { token: '{name-without-ext}', help: 'Same as {base}' },
  { token: '{ext}', help: 'Extension without dot (DXF)' },
  { token: '{n}', help: 'Running number: added files are 1…N in the order added (the open drawing is also 1, it is not part of the batch); {n:3} pads to 001' },
  { token: '{date}', help: 'Date YYYY-MM-DD; {date:YYMMDD} custom' },
  { token: '{part:_:1}', help: 'Part 1 of the name split by "_" (-1 = last)' },
  { token: '{re:\\d+}', help: 'First regex match (or first capture group)' },
  { token: '{base|upper}', help: 'Filters: |upper |lower |trim' },
];

function splitName(fileName: string): { base: string; ext: string } {
  const clean = fileName.replace(/^.*[\\/]/, '');
  const dot = clean.lastIndexOf('.');
  if (dot <= 0) return { base: clean, ext: '' };
  return { base: clean.slice(0, dot), ext: clean.slice(dot + 1) };
}

function formatDate(d: Date, fmt: string): string {
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return fmt.replace(/YYYY/g, yyyy).replace(/YY/g, yyyy.slice(2)).replace(/MM/g, mm).replace(/DD/g, dd);
}

/** Find the 1-based Nth non-overlapping occurrence of `delim` starting from the left or right end. */
function findNthDelim(str: string, delim: string, count: number, from: 'left' | 'right'): number {
  if (!delim || count < 1) return -1;
  if (from === 'left') {
    let pos = -1;
    let searchFrom = 0;
    for (let i = 0; i < count; i++) {
      pos = str.indexOf(delim, searchFrom);
      if (pos < 0) return -1;
      searchFrom = pos + delim.length;
    }
    return pos;
  }
  let pos = -1;
  let searchFrom = str.length - delim.length;
  for (let i = 0; i < count; i++) {
    if (searchFrom < 0) return -1;
    pos = str.lastIndexOf(delim, searchFrom);
    if (pos < 0) return -1;
    searchFrom = pos - delim.length;
  }
  return pos;
}

const MAX_ENGRAVE_TEXT_LEN = 512;
const MAX_ENGRAVE_REGEX_LEN = 128;
const MAX_VAR_REPEATS = 5;
const MAX_OPTIONAL_QUANTS = 6;
const MAX_ALT_BRANCHES = 10;
const MAX_QUANT_BOUND = 50;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 128-bit ASCII bitmap plus non-ASCII space/non-space flags for sound regex-overlap analysis. */
interface RegexCharSet {
  w0: number;
  w1: number;
  w2: number;
  w3: number;
  nonAsciiSpace: boolean;
  nonAsciiNonSpace: boolean;
}

function emptyCharSet(): RegexCharSet {
  return { w0: 0, w1: 0, w2: 0, w3: 0, nonAsciiSpace: false, nonAsciiNonSpace: false };
}

function allCharSet(): RegexCharSet {
  return { w0: ~0, w1: ~0, w2: ~0, w3: ~0, nonAsciiSpace: true, nonAsciiNonSpace: true };
}

function cloneCharSet(c: RegexCharSet | null): RegexCharSet | null {
  return c
    ? {
        w0: c.w0,
        w1: c.w1,
        w2: c.w2,
        w3: c.w3,
        nonAsciiSpace: c.nonAsciiSpace,
        nonAsciiNonSpace: c.nonAsciiNonSpace,
      }
    : null;
}

function isCharSetEmpty(c: RegexCharSet): boolean {
  return !c.nonAsciiSpace && !c.nonAsciiNonSpace && (c.w0 | c.w1 | c.w2 | c.w3) === 0;
}

function unionCharSets(a: RegexCharSet, b: RegexCharSet): RegexCharSet {
  return {
    w0: a.w0 | b.w0,
    w1: a.w1 | b.w1,
    w2: a.w2 | b.w2,
    w3: a.w3 | b.w3,
    nonAsciiSpace: a.nonAsciiSpace || b.nonAsciiSpace,
    nonAsciiNonSpace: a.nonAsciiNonSpace || b.nonAsciiNonSpace,
  };
}

function unionNullableCharSets(a: RegexCharSet | null, b: RegexCharSet | null): RegexCharSet | null {
  if (!a) return cloneCharSet(b);
  if (!b) return cloneCharSet(a);
  return unionCharSets(a, b);
}

function invertCharSet(c: RegexCharSet): RegexCharSet {
  // Conservatively keep both non-ASCII buckets true on generic negated classes ([^...]).
  return { w0: ~c.w0, w1: ~c.w1, w2: ~c.w2, w3: ~c.w3, nonAsciiSpace: true, nonAsciiNonSpace: true };
}

function charSetsOverlap(a: RegexCharSet, b: RegexCharSet): boolean {
  return (
    (a.nonAsciiSpace && b.nonAsciiSpace) ||
    (a.nonAsciiNonSpace && b.nonAsciiNonSpace) ||
    ((a.w0 & b.w0) | (a.w1 & b.w1) | (a.w2 & b.w2) | (a.w3 & b.w3)) !== 0
  );
}

function setAsciiBit(cs: RegexCharSet, code: number): void {
  const bit = 1 << (code & 31);
  const word = code >>> 5;
  if (word === 0) cs.w0 |= bit;
  else if (word === 1) cs.w1 |= bit;
  else if (word === 2) cs.w2 |= bit;
  else if (word === 3) cs.w3 |= bit;
}

function addCodeToCharSet(cs: RegexCharSet, code: number, ignoreCase: boolean): void {
  if (code < 0) return;
  if (code >= 128) {
    // Non-`u` JS RegExp Canonicalize (ECMA-262 §22.2.2.8.2) never folds non-ASCII to ASCII.
    const ch = String.fromCharCode(code);
    if (/^\s$/.test(ch)) cs.nonAsciiSpace = true;
    else cs.nonAsciiNonSpace = true;
    return;
  }
  setAsciiBit(cs, code);
  if (ignoreCase) {
    if (code >= 65 && code <= 90) setAsciiBit(cs, code + 32);
    else if (code >= 97 && code <= 122) setAsciiBit(cs, code - 32);
  }
}

function addRangeToCharSet(cs: RegexCharSet, start: number, end: number, ignoreCase: boolean): void {
  const lo = Math.max(0, start);
  const hi = Math.max(lo, end);
  if (lo === hi) {
    addCodeToCharSet(cs, lo, ignoreCase);
    return;
  }
  const asciiHi = Math.min(127, hi);
  for (let c = lo; c <= asciiHi; c++) addCodeToCharSet(cs, c, ignoreCase);
  if (hi >= 128) {
    cs.nonAsciiSpace = true;
    cs.nonAsciiNonSpace = true;
  }
}

function shorthandCharSet(ch: string): RegexCharSet | null {
  if (ch === 'd' || ch === 'D') {
    const cs = emptyCharSet();
    for (let c = 48; c <= 57; c++) setAsciiBit(cs, c);
    return ch === 'd' ? cs : invertCharSet(cs);
  }
  if (ch === 'w' || ch === 'W') {
    const cs = emptyCharSet();
    for (let c = 48; c <= 57; c++) setAsciiBit(cs, c);
    for (let c = 65; c <= 90; c++) setAsciiBit(cs, c);
    for (let c = 97; c <= 122; c++) setAsciiBit(cs, c);
    setAsciiBit(cs, 95); // '_'
    return ch === 'w' ? cs : invertCharSet(cs);
  }
  if (ch === 's' || ch === 'S') {
    const cs = emptyCharSet();
    for (const c of [9, 10, 11, 12, 13, 32]) setAsciiBit(cs, c);
    if (ch === 's') {
      cs.nonAsciiSpace = true;
      return cs;
    }
    return { w0: ~cs.w0, w1: ~cs.w1, w2: ~cs.w2, w3: ~cs.w3, nonAsciiSpace: false, nonAsciiNonSpace: true };
  }
  return null;
}

function dotCharSet(dotAll: boolean): RegexCharSet {
  if (dotAll) return allCharSet();
  const cs = allCharSet();
  cs.w0 &= ~((1 << 10) | (1 << 13)); // excludes \n and \r
  return cs;
}

/**
 * Parse one non-`u` JS RegExp escape starting at `pattern[pos] === '\\'`.
 * Fails closed on unsupported escapes (`\p`, `\P`, `\c`, legacy octals) so the static
 * analysis never disagrees with V8's actual non-`u` execution grammar.
 */
function parseRegexEscape(
  pattern: string,
  pos: number,
  ignoreCase: boolean,
  inCharClass: boolean,
): { end: number; cs: RegexCharSet; singleCode?: number; error?: string } {
  const next = pattern[pos + 1];
  if (!next) return { end: pos, cs: emptyCharSet(), error: 'invalid regular expression (trailing backslash)' };
  const sh = shorthandCharSet(next);
  if (sh) return { end: pos + 1, cs: sh };
  if (next === 'p' || next === 'P') {
    return { end: pos + 1, cs: emptyCharSet(), error: 'unicode property escapes (\\p/\\P) are not supported in engraving regexes' };
  }
  if (next === 'c') {
    return { end: pos + 1, cs: emptyCharSet(), error: 'control escapes (\\c) are not supported in engraving regexes' };
  }
  if (next >= '1' && next <= '9') {
    return {
      end: pos + 1,
      cs: emptyCharSet(),
      error: inCharClass
        ? 'legacy octal escapes are not supported in engraving regexes'
        : 'backreferences are not allowed in engraving regexes',
    };
  }
  if (next === '0') {
    const after = pattern[pos + 2];
    if (after !== undefined && after >= '0' && after <= '7') {
      return { end: pos + 2, cs: emptyCharSet(), error: 'legacy octal escapes are not supported in engraving regexes' };
    }
    const cs = emptyCharSet();
    addCodeToCharSet(cs, 0, ignoreCase);
    return { end: pos + 1, cs, singleCode: 0 };
  }
  let code: number;
  let end = pos + 1;
  if (inCharClass && next === 'b') code = 8; // In JS RegExp, [\b] matches U+0008 (backspace), not 'b'.
  else if (next === 't') code = 9;
  else if (next === 'n') code = 10;
  else if (next === 'v') code = 11;
  else if (next === 'f') code = 12;
  else if (next === 'r') code = 13;
  else if (next === 'x' && /^[0-9a-fA-F]{2}/.test(pattern.slice(pos + 2, pos + 4))) {
    code = parseInt(pattern.slice(pos + 2, pos + 4), 16);
    end = pos + 3;
  } else if (next === 'u' && /^[0-9a-fA-F]{4}/.test(pattern.slice(pos + 2, pos + 6))) {
    code = parseInt(pattern.slice(pos + 2, pos + 6), 16);
    end = pos + 5;
  } else {
    code = next.charCodeAt(0);
  }
  const cs = emptyCharSet();
  addCodeToCharSet(cs, code, ignoreCase);
  return { end, cs, singleCode: code };
}

/** Parse a bracket character class starting at `pattern[start] === '['`. Fails closed on errors/unterminated classes. */
function parseRegexCharClass(
  pattern: string,
  start: number,
  ignoreCase: boolean,
): { end: number; cs: RegexCharSet; error?: string } {
  let i = start + 1;
  const negated = pattern[i] === '^';
  if (negated) i++;
  let cs = emptyCharSet();
  while (i < pattern.length) {
    if (pattern[i] === ']') {
      return { end: i, cs: negated ? invertCharSet(cs) : cs };
    }
    let itemCs: RegexCharSet;
    let singleCode: number | undefined;
    if (pattern[i] === '\\') {
      const esc = parseRegexEscape(pattern, i, ignoreCase, true);
      if (esc.error) return { end: esc.end, cs: emptyCharSet(), error: esc.error };
      itemCs = esc.cs;
      singleCode = esc.singleCode;
      i = esc.end + 1;
    } else {
      singleCode = pattern.charCodeAt(i);
      itemCs = emptyCharSet();
      addCodeToCharSet(itemCs, singleCode, ignoreCase);
      i++;
    }
    // Annex B `ClassAtom - ClassAtom` parses `-` + RHS greedily even when the LHS is a shorthand escape.
    if (pattern[i] === '-' && i + 1 < pattern.length && pattern[i + 1] !== ']') {
      const dashPos = i;
      i++;
      let endCode: number | undefined;
      let endCs: RegexCharSet;
      if (pattern[i] === '\\') {
        const esc = parseRegexEscape(pattern, i, ignoreCase, true);
        if (esc.error) return { end: esc.end, cs: emptyCharSet(), error: esc.error };
        endCode = esc.singleCode;
        endCs = esc.cs;
        i = esc.end + 1;
      } else {
        endCode = pattern.charCodeAt(i);
        endCs = emptyCharSet();
        addCodeToCharSet(endCs, endCode, ignoreCase);
        i++;
      }
      if (singleCode !== undefined && endCode !== undefined) {
        if (singleCode > endCode) {
          return { end: i - 1, cs: emptyCharSet(), error: 'invalid regular expression (range out of order in character class)' };
        }
        addRangeToCharSet(cs, singleCode, endCode, ignoreCase);
      } else {
        // Annex B shorthand range (e.g. `[\d-a]` or `[a-\d]`): union start, literal `-`, and rhs.
        cs = unionCharSets(cs, itemCs);
        addCodeToCharSet(cs, pattern.charCodeAt(dashPos), ignoreCase);
        cs = unionCharSets(cs, endCs);
      }
    } else {
      cs = unionCharSets(cs, itemCs);
    }
  }
  return { end: pattern.length - 1, cs: emptyCharSet(), error: 'invalid regular expression (unterminated character class)' };
}

/**
 * Sound, fail-closed guard against catastrophic-backtracking (ReDoS) regexes in user-typed
 * filename rules and `{re:...}` templates (non-`u` JS RegExp mode). Rejects backreferences,
 * unsupported escapes (`\p`/`\P`, `\c`, legacy octals), nested variable-length or repeated
 * groups, excessive alternations/optionals, and any two overlapping variable-length repeating
 * quantifiers whose disjointness cannot be proved (across character classes, `ignoreCase`,
 * `dotAll`, optional atoms, and group boundaries), while accepting normal disjoint CAD patterns
 * (`[A-Z]+\d+`, `REV\s*\d+`, `^\s*\S+`, `\D+\d+`, `\w+-\w+`, `^[^_]*_(\d+)$`, `(?<part>\d+)`,
 * `(\d{2})$|(\d{4})`, `(?:rev)?\d+`, `-rev\d+$`, etc.).
 */
export function validateSafeEngraveRegex(pattern: string, ignoreCase = false): string | null {
  if (pattern.length > MAX_ENGRAVE_REGEX_LEN) {
    return `regex exceeds ${MAX_ENGRAVE_REGEX_LEN} characters`;
  }
  const readQuant = (
    s: string,
    pos: number,
  ): { end: number; min: number; max: number; repeats: boolean; varLen: boolean; overBound: boolean } | null => {
    if (pos >= s.length) return null;
    const ch = s[pos];
    if (ch === '*') {
      const end = s[pos + 1] === '?' ? pos + 2 : pos + 1;
      return { end, min: 0, max: Infinity, repeats: true, varLen: true, overBound: false };
    }
    if (ch === '+') {
      const end = s[pos + 1] === '?' ? pos + 2 : pos + 1;
      return { end, min: 1, max: Infinity, repeats: true, varLen: true, overBound: false };
    }
    if (ch === '?') {
      const end = s[pos + 1] === '?' ? pos + 2 : pos + 1;
      return { end, min: 0, max: 1, repeats: false, varLen: true, overBound: false };
    }
    if (ch === '{') {
      const m = /^\{(\d+)(?:,(\d*))?\}\??/.exec(s.slice(pos));
      if (!m) return null;
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : m[2] === '' ? Infinity : Number(m[2]);
      return {
        end: pos + m[0].length,
        min,
        max,
        repeats: max > 1,
        varLen: min !== max,
        overBound: min > MAX_QUANT_BOUND || (Number.isFinite(max) && max > MAX_QUANT_BOUND),
      };
    }
    return null;
  };

  interface Frame {
    entryActive: RegexCharSet | null;
    branchActive: RegexCharSet | null;
    exitActive: RegexCharSet | null;
    allChars: RegexCharSet;
    hasVarQuant: boolean;
    hasAlt: boolean;
    hasLookaround: boolean;
    isLookaround: boolean;
    ignoreCase: boolean;
    dotAll: boolean;
  }
  const stack: Frame[] = [
    {
      entryActive: null,
      branchActive: null,
      exitActive: null,
      allChars: emptyCharSet(),
      hasVarQuant: false,
      hasAlt: false,
      hasLookaround: false,
      isLookaround: false,
      ignoreCase,
      dotAll: false,
    },
  ];
  let varRepeatCount = 0;
  let optionalCount = 0;
  let altCount = 0;

  const handleAtom = (atomCs: RegexCharSet, afterPos: number): { nextIdx: number; error?: string } => {
    const frame = stack[stack.length - 1];
    const q = readQuant(pattern, afterPos);
    if (!(q && q.max === 0)) {
      frame.allChars = unionCharSets(frame.allChars, atomCs);
    }
    if (!q) {
      if (frame.branchActive !== null && !charSetsOverlap(frame.branchActive, atomCs)) {
        frame.branchActive = null;
      }
      return { nextIdx: afterPos - 1 };
    }
    if (q.overBound) {
      return { nextIdx: q.end - 1, error: `quantifier bound exceeds ${MAX_QUANT_BOUND}` };
    }
    if (q.varLen && q.repeats) {
      varRepeatCount++;
      if (varRepeatCount > MAX_VAR_REPEATS) {
        return { nextIdx: q.end - 1, error: `too many variable-length quantifiers (max ${MAX_VAR_REPEATS})` };
      }
      if (frame.branchActive !== null && charSetsOverlap(frame.branchActive, atomCs)) {
        return { nextIdx: q.end - 1, error: 'overlapping variable-length quantifiers are not allowed' };
      }
      frame.branchActive = q.min === 0 ? unionNullableCharSets(frame.branchActive, atomCs) : cloneCharSet(atomCs);
    } else if (q.varLen) {
      optionalCount++;
      if (optionalCount > MAX_OPTIONAL_QUANTS) {
        return { nextIdx: q.end - 1, error: `too many optional quantifiers (max ${MAX_OPTIONAL_QUANTS})` };
      }
    } else if (q.min >= 1 && frame.branchActive !== null && !charSetsOverlap(frame.branchActive, atomCs)) {
      frame.branchActive = null;
    }
    if (q.varLen || q.repeats) frame.hasVarQuant = true;
    return { nextIdx: q.end - 1 };
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    const frame = stack[stack.length - 1];
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!next) return 'invalid regular expression (trailing backslash)';
      if ((next >= '1' && next <= '9') || next === 'k') {
        return 'backreferences are not allowed in engraving regexes';
      }
      if (next === 'b' || next === 'B') {
        // Zero-width word-boundary assertion: consumes no characters, cannot clear branchActive.
        i++;
        continue;
      }
      const esc = parseRegexEscape(pattern, i, frame.ignoreCase, false);
      if (esc.error) return esc.error;
      const res = handleAtom(esc.cs, esc.end + 1);
      if (res.error) return res.error;
      i = res.nextIdx;
      continue;
    }
    if (ch === '[') {
      const cls = parseRegexCharClass(pattern, i, frame.ignoreCase);
      if (cls.error) return cls.error;
      const res = handleAtom(cls.cs, cls.end + 1);
      if (res.error) return res.error;
      i = res.nextIdx;
      continue;
    }
    if (ch === '(') {
      let isLookaround = false;
      let childIgnoreCase = frame.ignoreCase;
      let childDotAll = frame.dotAll;
      if (pattern[i + 1] === '?') {
        const rest = pattern.slice(i + 2);
        if (rest.startsWith(':')) {
          i += 2;
        } else if (rest.startsWith('=') || rest.startsWith('!')) {
          isLookaround = true;
          i += 2;
        } else if (rest.startsWith('<=') || rest.startsWith('<!')) {
          isLookaround = true;
          i += 3;
        } else if (rest.startsWith('<')) {
          const gt = pattern.indexOf('>', i + 3);
          if (gt <= i + 3) return 'invalid regular expression (named capture group)';
          i = gt;
        } else {
          const mod = /^([ims]*)(?:-([ims]*))?:/.exec(rest);
          if (!mod) return 'unsupported group syntax in engraving regex';
          if (mod[1].includes('i')) childIgnoreCase = true;
          else if (mod[2]?.includes('i')) childIgnoreCase = false;
          if (mod[1].includes('s')) childDotAll = true;
          else if (mod[2]?.includes('s')) childDotAll = false;
          i += 1 + mod[0].length;
        }
      }
      stack.push({
        entryActive: cloneCharSet(frame.branchActive),
        branchActive: cloneCharSet(frame.branchActive),
        exitActive: null,
        allChars: emptyCharSet(),
        hasVarQuant: false,
        hasAlt: false,
        hasLookaround: isLookaround,
        isLookaround,
        ignoreCase: childIgnoreCase,
        dotAll: childDotAll,
      });
      continue;
    }
    if (ch === ')') {
      if (stack.length <= 1) return 'invalid regular expression (unbalanced parentheses)';
      const popped = stack.pop()!;
      const parent = stack[stack.length - 1];
      const groupExit = unionNullableCharSets(popped.exitActive, popped.branchActive);
      const q = readQuant(pattern, i + 1);
      if (!popped.isLookaround && !(q && q.max === 0)) {
        parent.allChars = unionCharSets(parent.allChars, popped.allChars);
      }
      // Always propagate descendant safety metadata through group wrappers (quantified or not).
      if (popped.hasVarQuant) parent.hasVarQuant = true;
      if (popped.hasAlt) parent.hasAlt = true;
      if (popped.hasLookaround) parent.hasLookaround = true;
      if (q) {
        if (q.overBound) return `quantifier bound exceeds ${MAX_QUANT_BOUND}`;
        if (q.repeats && (popped.hasVarQuant || popped.hasAlt || popped.hasLookaround)) {
          return 'unsafe regex (nested quantifier or repeated alternation)';
        }
        if (q.repeats && isCharSetEmpty(popped.allChars)) {
          return 'unsafe regex (repeated empty group)';
        }
        if (q.varLen && q.repeats) {
          varRepeatCount++;
          if (varRepeatCount > MAX_VAR_REPEATS) {
            return `too many variable-length quantifiers (max ${MAX_VAR_REPEATS})`;
          }
          if (popped.entryActive !== null && charSetsOverlap(popped.entryActive, popped.allChars)) {
            return 'overlapping variable-length quantifiers are not allowed';
          }
          if (!popped.isLookaround) {
            parent.branchActive =
              q.min === 0 ? unionNullableCharSets(popped.entryActive, popped.allChars) : cloneCharSet(popped.allChars);
          }
        } else if (q.varLen) {
          optionalCount++;
          if (optionalCount > MAX_OPTIONAL_QUANTS) {
            return `too many optional quantifiers (max ${MAX_OPTIONAL_QUANTS})`;
          }
          if (!popped.isLookaround) {
            parent.branchActive = unionNullableCharSets(popped.entryActive, groupExit);
          }
        } else if (!popped.isLookaround) {
          parent.branchActive = q.min === 0 ? popped.entryActive : groupExit;
        }
        if (q.varLen || q.repeats) parent.hasVarQuant = true;
        i = q.end - 1;
      } else if (!popped.isLookaround) {
        parent.branchActive = groupExit;
      }
      continue;
    }
    if (ch === '|') {
      altCount++;
      if (altCount > MAX_ALT_BRANCHES) {
        return `too many alternations (max ${MAX_ALT_BRANCHES})`;
      }
      frame.hasAlt = true;
      frame.exitActive = unionNullableCharSets(frame.exitActive, frame.branchActive);
      frame.branchActive = cloneCharSet(frame.entryActive);
      continue;
    }
    if (ch === '^' || ch === '$') {
      // Zero-width anchors: do not consume characters and cannot act as barriers.
      continue;
    }
    const atomCs = ch === '.' ? dotCharSet(frame.dotAll) : (() => {
      const cs = emptyCharSet();
      addCodeToCharSet(cs, ch.charCodeAt(0), frame.ignoreCase);
      return cs;
    })();
    const res = handleAtom(atomCs, i + 1);
    if (res.error) return res.error;
    i = res.nextIdx;
  }
  if (stack.length !== 1) return 'invalid regular expression (unbalanced parentheses)';
  return null;
}

/** Literal replace-all with a hard upper bound on output length (Unicode case-expansion safe). */
function safeLiteralReplace(
  input: string,
  find: string,
  replaceWith: string,
  ignoreCase: boolean,
  maxLen: number,
): { text: string; exceeded: boolean } {
  if (!find) return { text: input, exceeded: false };
  if (ignoreCase) {
    // Match directly against `input` so Unicode case expansion (e.g. "İ") never shifts slice indices.
    const re = new RegExp(escapeRegExp(find), 'gi');
    let out = '';
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(input)) !== null) {
      const start = match.index;
      if (out.length + (start - lastIndex) + replaceWith.length > maxLen) return { text: input, exceeded: true };
      out += input.slice(lastIndex, start) + replaceWith;
      lastIndex = start + match[0].length;
    }
    const tail = input.slice(lastIndex);
    if (out.length + tail.length > maxLen) return { text: input, exceeded: true };
    return { text: out + tail, exceeded: false };
  }
  let out = '';
  let from = 0;
  for (;;) {
    const pos = input.indexOf(find, from);
    if (pos < 0) {
      const tail = input.slice(from);
      if (out.length + tail.length > maxLen) return { text: input, exceeded: true };
      return { text: out + tail, exceeded: false };
    }
    const nextLen = out.length + (pos - from) + replaceWith.length;
    if (nextLen > maxLen) return { text: input, exceeded: true };
    out += input.slice(from, pos) + replaceWith;
    from = pos + find.length;
  }
}

/** ECMAScript `GetSubstitution`-compatible replacement expansion (`$$`, `$&`, `` $` ``, `$'`, `$<name>`, `$n`, `$nn` with 1-digit fallback). */
function expandRegexReplacement(replaceWith: string, input: string, match: RegExpExecArray): string {
  const start = match.index;
  const matched = match[0];
  const groupCount = match.length - 1;
  return replaceWith.replace(/\$(?:\$|&|`|'|<([^>]*)>|(\d{1,2}))/g, (tok, groupName?: string, numStr?: string) => {
    if (tok === '$$') return '$';
    if (tok === '$&') return matched;
    if (tok === '$`') return input.slice(0, start);
    if (tok === "$'") return input.slice(start + matched.length);
    if (groupName !== undefined) {
      if (!match.groups) return tok;
      return match.groups[groupName] ?? '';
    }
    if (numStr !== undefined) {
      const n = Number(numStr);
      if (n >= 1 && n <= groupCount) return match[n] ?? '';
      if (numStr.length === 2) {
        const first = Number(numStr[0]);
        if (first >= 1 && first <= groupCount) return (match[first] ?? '') + numStr[1];
      }
      return tok;
    }
    return tok;
  });
}

/** Regex replace-all with safe-regex check and hard output length cap. */
function safeRegexReplace(
  input: string,
  pattern: string,
  replaceWith: string,
  ignoreCase: boolean,
  maxLen: number,
): { text: string; error?: string } {
  const unsafe = validateSafeEngraveRegex(pattern, ignoreCase);
  if (unsafe) return { text: input, error: unsafe };
  let re: RegExp;
  try {
    re = new RegExp(pattern, ignoreCase ? 'gi' : 'g');
  } catch {
    return { text: input, error: `invalid regular expression "${pattern}"` };
  }
  let out = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null) {
    const start = match.index;
    const matched = match[0];
    const expanded = expandRegexReplacement(replaceWith, input, match);
    if (out.length + (start - lastIndex) + expanded.length > maxLen) {
      return { text: input, error: `output exceeded ${maxLen} characters` };
    }
    out += input.slice(lastIndex, start) + expanded;
    lastIndex = start + matched.length;
    if (matched.length === 0) {
      if (re.lastIndex >= input.length) break;
      re.lastIndex++;
    }
  }
  const tail = input.slice(lastIndex);
  if (out.length + tail.length > maxLen) {
    return { text: input, error: `output exceeded ${maxLen} characters` };
  }
  return { text: out + tail };
}

/** Apply an ordered list of filename extraction / trimming / replace rules to a base name. */
export function applyEngraveNameRules(base: string, rules: readonly EngraveNameRule[] | undefined): EngraveTemplateResult {
  const errors: string[] = [];
  if (!rules || rules.length === 0) return { text: base, errors };
  let out = base.slice(0, MAX_ENGRAVE_TEXT_LEN);
  for (let idx = 0; idx < rules.length; idx++) {
    const rule = rules[idx];
    switch (rule.kind) {
      case 'trim-left-delim': {
        if (!rule.delim) break;
        const pos = findNthDelim(out, rule.delim, Math.max(1, Math.floor(rule.count)), rule.from);
        if (pos >= 0) out = out.slice(rule.includeDelim ? pos + rule.delim.length : pos);
        break;
      }
      case 'trim-right-delim': {
        if (!rule.delim) break;
        const pos = findNthDelim(out, rule.delim, Math.max(1, Math.floor(rule.count)), rule.from);
        if (pos >= 0) out = out.slice(0, rule.includeDelim ? pos : pos + rule.delim.length);
        break;
      }
      case 'trim-left-chars': {
        const n = Math.max(0, Math.floor(rule.count));
        if (n > 0) out = out.slice(n);
        break;
      }
      case 'trim-right-chars': {
        const n = Math.max(0, Math.floor(rule.count));
        if (n > 0) out = n >= out.length ? '' : out.slice(0, out.length - n);
        break;
      }
      case 'replace': {
        if (!rule.find) break;
        if (rule.regex) {
          const res = safeRegexReplace(out, rule.find, rule.replaceWith, Boolean(rule.ignoreCase), MAX_ENGRAVE_TEXT_LEN);
          if (res.error) errors.push(`Filename rule ${idx + 1}: ${res.error}`);
          else out = res.text;
        } else {
          const res = safeLiteralReplace(out, rule.find, rule.replaceWith, Boolean(rule.ignoreCase), MAX_ENGRAVE_TEXT_LEN);
          if (res.exceeded) errors.push(`Filename rule ${idx + 1}: output exceeded ${MAX_ENGRAVE_TEXT_LEN} characters`);
          else out = res.text;
        }
        break;
      }
    }
  }
  return { text: out, errors };
}

/** Error found while rendering a template (unknown token, bad regex …). */
export interface EngraveTemplateResult {
  text: string;
  errors: string[];
}

/** Split `s` on unescaped colons (`\:`), unescaping `\:` to `:` in each segment. */
function splitEscapedColon(s: string): string[] {
  const parts: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length && (s[i + 1] === ':' || s[i + 1] === '|' || s[i + 1] === '\\')) {
      cur += s[++i];
    } else if (s[i] === ':') {
      parts.push(cur);
      cur = '';
    } else {
      cur += s[i];
    }
  }
  parts.push(cur);
  return parts;
}

const KNOWN_FILTER_RE = /^(?:upper|lower|trim|(?:after|afterlast|before|beforelast|skip|chop|slice|replace):[\s\S]*)$/i;

/** Find the last unescaped `|` in `s`, or -1. */
function lastUnescapedPipe(s: string): number {
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] !== '|') continue;
    let slashes = 0;
    for (let k = i - 1; k >= 0 && s[k] === '\\'; k--) slashes++;
    if (slashes % 2 === 0) return i;
  }
  return -1;
}

function applyTemplateFilter(out: string, rawFilter: string, body: string, errors: string[]): string {
  const colon = rawFilter.indexOf(':');
  const name = (colon >= 0 ? rawFilter.slice(0, colon) : rawFilter).toLowerCase();
  const arg = colon >= 0 ? rawFilter.slice(colon + 1) : '';
  if (name === 'upper') return out.toUpperCase();
  if (name === 'lower') return out.toLowerCase();
  if (name === 'trim') return out.trim();
  if (name === 'after' || name === 'afterlast' || name === 'before' || name === 'beforelast') {
    const parts = splitEscapedColon(arg);
    const delim = parts[0] ?? '';
    const count = parts.length > 1 && parts[1] !== '' ? Number(parts[1]) : 1;
    if (!delim) {
      errors.push(`{${body}}: |${name} needs a delimiter`);
      return out;
    }
    if (!Number.isInteger(count) || count < 1) {
      errors.push(`{${body}}: |${name} count must be 1, 2, …`);
      return out;
    }
    const from: 'left' | 'right' = name.endsWith('last') ? 'right' : 'left';
    const pos = findNthDelim(out, delim, count, from);
    if (pos < 0) return out;
    return name.startsWith('after') ? out.slice(pos + delim.length) : out.slice(0, pos);
  }
  if (name === 'skip' || name === 'chop') {
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 0) {
      errors.push(`{${body}}: |${name} count must be 0, 1, 2, …`);
      return out;
    }
    if (n === 0) return out;
    return name === 'skip' ? out.slice(n) : n >= out.length ? '' : out.slice(0, out.length - n);
  }
  if (name === 'slice') {
    const parts = splitEscapedColon(arg);
    const start = parts[0] === '' ? 0 : Number(parts[0]);
    const end = parts.length > 1 && parts[1] !== '' ? Number(parts[1]) : undefined;
    if (!Number.isInteger(start) || (end !== undefined && !Number.isInteger(end))) {
      errors.push(`{${body}}: |slice needs integer indices`);
      return out;
    }
    return out.slice(start, end);
  }
  if (name === 'replace') {
    const parts = splitEscapedColon(arg);
    const find = parts[0] ?? '';
    const repl = parts[1] ?? '';
    if (!find) return out;
    const res = safeLiteralReplace(out, find, repl, false, MAX_ENGRAVE_TEXT_LEN);
    if (res.exceeded) {
      errors.push(`{${body}}: output exceeded ${MAX_ENGRAVE_TEXT_LEN} characters`);
      return out;
    }
    return res.text;
  }
  return out;
}

function evalToken(body: string, ctx: EngraveTemplateContext, errors: string[]): string {
  const { base: rawBase, ext } = splitName(ctx.fileName);
  const ruled = applyEngraveNameRules(rawBase, ctx.nameRules);
  const base = ruled.text;
  // Filters are separated by `|` but a regex body may contain `|`, so only peel known filter grammars off the end.
  const filters: string[] = [];
  let core = body;
  for (;;) {
    const pipe = lastUnescapedPipe(core);
    if (pipe < 0) break;
    const candidate = core.slice(pipe + 1);
    if (!KNOWN_FILTER_RE.test(candidate)) break;
    filters.unshift(candidate);
    core = core.slice(0, pipe);
  }
  let out: string;
  if (core === 'name') out = rawBase + (ext ? `.${ext}` : '');
  else if (core === 'raw-base') out = rawBase;
  else if (core === 'base' || core === 'name-without-ext') {
    for (const err of ruled.errors) if (!errors.includes(err)) errors.push(err);
    out = base;
  } else if (core === 'ext') out = ext.toUpperCase();
  else if (core === 'n' || core.startsWith('n:')) {
    const pad = core.startsWith('n:') ? Math.max(0, Math.min(9, Number(core.slice(2)) || 0)) : 0;
    out = String(ctx.index).padStart(pad, '0');
  } else if (core === 'date' || core.startsWith('date:')) {
    out = formatDate(ctx.date ?? new Date(), core.startsWith('date:') ? core.slice(5) : 'YYYY-MM-DD');
  } else if (core.startsWith('part:')) {
    // {part:SEP:IDX} — SEP may itself be ':' only via the escape `\:`; IDX is 1-based, negative from the end.
    for (const err of ruled.errors) if (!errors.includes(err)) errors.push(err);
    const rest = core.slice(5);
    const lastColon = rest.lastIndexOf(':');
    const sep = (lastColon > 0 ? rest.slice(0, lastColon) : rest).replace(/\\:/g, ':');
    const idx = lastColon > 0 ? Number(rest.slice(lastColon + 1)) : 1;
    const parts = sep ? base.split(sep) : [base];
    const i = idx < 0 ? parts.length + idx : idx - 1;
    if (!Number.isInteger(idx) || idx === 0) {
      errors.push(`{${body}}: part index must be 1, 2, … or -1 for the last part`);
      out = '';
    } else out = parts[i] ?? '';
  } else if (core.startsWith('re:')) {
    for (const err of ruled.errors) if (!errors.includes(err)) errors.push(err);
    const pat = core.slice(3);
    const unsafe = validateSafeEngraveRegex(pat);
    if (unsafe) {
      errors.push(`{${body}}: ${unsafe}`);
      out = '';
    } else {
      try {
        const m = new RegExp(pat).exec(base.slice(0, MAX_ENGRAVE_TEXT_LEN));
        out = m ? (m.length > 1 && m[1] !== undefined ? m[1] : m[0]) : '';
      } catch {
        errors.push(`{${body}}: invalid regular expression`);
        out = '';
      }
    }
  } else {
    errors.push(`Unknown token {${body}}`);
    return `{${body}}`;
  }
  for (const f of filters) out = applyTemplateFilter(out, f, body, errors);
  return out;
}

/** Expand a template such as `{part:_:1} {n:3}` for one file. Brace depth is tracked so regex quantifiers like `{3}` work. */
export function renderEngraveTemplateDetailed(template: string, ctx: EngraveTemplateContext): EngraveTemplateResult {
  const errors: string[] = [];
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch !== '{') {
      out += ch;
      i++;
      continue;
    }
    let depth = 0;
    let j = i;
    for (; j < template.length; j++) {
      if (template[j] === '\\') {
        j++;
        continue;
      }
      if (template[j] === '{') depth++;
      else if (template[j] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (j >= template.length) {
      errors.push('Unclosed "{" in template');
      out += template.slice(i);
      break;
    }
    out += evalToken(template.slice(i + 1, j), ctx, errors);
    i = j + 1;
  }
  const cleaned = out.replace(/\s+/g, ' ').trim();
  if (cleaned.length > MAX_ENGRAVE_TEXT_LEN) {
    errors.push(`Template output exceeded ${MAX_ENGRAVE_TEXT_LEN} characters`);
    return { text: cleaned.slice(0, MAX_ENGRAVE_TEXT_LEN), errors };
  }
  return { text: cleaned, errors };
}

export function renderEngraveTemplate(template: string, ctx: EngraveTemplateContext): string {
  return renderEngraveTemplateDetailed(template, ctx).text;
}

function joinExtraInline(baseText: string, extraText: string, rawExtra: string, side: 'after' | 'before'): string {
  if (!baseText) return extraText;
  if (!extraText) return baseText;
  if (side === 'after') {
    const needsSpace = /^\s/.test(rawExtra) || !/^[-/_.:,]/.test(rawExtra);
    return needsSpace ? `${baseText} ${extraText}` : `${baseText}${extraText}`;
  }
  const needsSpace = /\s$/.test(rawExtra) || !/[-/_.:,]$/.test(rawExtra);
  return needsSpace ? `${extraText} ${baseText}` : `${extraText}${baseText}`;
}

export interface EngraveResolvedTexts {
  text: string;
  subText: string;
  mainErrors: string[];
  subErrors: string[];
  extraErrors: string[];
}

/**
 * Single source of truth for resolving a file's automatic main + sub text from a profile:
 * applies `nameRules`, renders `template`, `subTemplate`, and `extraText`, then combines
 * `extraText` according to `extraTextPosition` (`'after'`, `'below'`, or `'before'`).
 */
export function resolveEngraveProfileTexts(profile: EngraveProfile, ctx: EngraveTemplateContext): EngraveResolvedTexts {
  const fullCtx: EngraveTemplateContext = { ...ctx, nameRules: profile.nameRules };
  const mainRes = renderEngraveTemplateDetailed(profile.template, fullCtx);
  const subRes = renderEngraveTemplateDetailed(profile.subTemplate, fullCtx);
  const extraRes = profile.extraText ? renderEngraveTemplateDetailed(profile.extraText, fullCtx) : { text: '', errors: [] };
  let text = mainRes.text;
  let subText = subRes.text;
  if (extraRes.text) {
    if (profile.extraTextPosition === 'below') {
      subText = subText ? `${subText} ${extraRes.text}` : extraRes.text;
    } else {
      text = joinExtraInline(text, extraRes.text, profile.extraText, profile.extraTextPosition);
    }
  }
  return {
    text,
    subText,
    mainErrors: mainRes.errors,
    subErrors: subRes.errors,
    extraErrors: extraRes.errors,
  };
}

/** Characters the chosen stroke font cannot draw (they would silently disappear on the machine). */
export function findUnsupportedEngraveChars(text: string, font: StrokeFontFamily): string[] {
  const glyphs = getBuiltInStrokeFont(font).glyphs;
  const bad = new Set<string>();
  for (const ch of text) {
    if (ch === ' ' || ch === '\n') continue;
    if (!glyphs[ch] && !glyphs[ch.toUpperCase()]) bad.add(ch);
  }
  return [...bad];
}

/** True when the stroke font has real lower-case glyphs (the built-in fonts are capitals-only). */
export function engraveFontHasLowercase(font: StrokeFontFamily): boolean {
  const g = getBuiltInStrokeFont(font).glyphs;
  return Boolean(g.a && g.z);
}

/**
 * Normalise text to what the machine will actually engrave: capitals-only fonts draw `a` as `A`, so the
 * preview, list and DXF all show upper case instead of silently differing from the TEXT string.
 */
export function normalizeEngraveText(text: string, font: StrokeFontFamily): string {
  return engraveFontHasLowercase(font) ? text : text.toUpperCase();
}

// ───────────────────────────────────────────── Geometry helpers ─────────────────────────────────────────────

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

export function mmToDocUnits(doc: CadDocument, mm: number): number {
  return mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
}

interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function ringSegs(ring: readonly Point2D[], out: Seg[]): void {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (a.x === b.x && a.y === b.y) continue;
    out.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y });
  }
}

function pointInRing(x: number, y: number, ring: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distPointSeg(px: number, py: number, s: Seg): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - s.ax) * dx + (py - s.ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = s.ax + t * dx - px;
  const qy = s.ay + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

/**
 * Distance from an axis-aligned box [-hw,hw]×[-hh,hh] to a segment given in the box frame.
 * Returns -1 when the segment touches or crosses the box, so even a 0 mm margin rejects overlaps.
 */
function distBoxSeg(hw: number, hh: number, ax: number, ay: number, bx: number, by: number): number {
  // Liang–Barsky clip: does the segment enter the box?
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax + hw, hw - ax, ay + hh, hh - ay];
  let hit = true;
  for (let k = 0; k < 4; k++) {
    if (p[k] === 0) {
      if (q[k] < 0) {
        hit = false;
        break;
      }
    } else {
      const r = q[k] / p[k];
      if (p[k] < 0) {
        if (r > t1) {
          hit = false;
          break;
        }
        if (r > t0) t0 = r;
      } else {
        if (r < t0) {
          hit = false;
          break;
        }
        if (r < t1) t1 = r;
      }
    }
  }
  if (hit) return -1;
  const boxPt = (x: number, y: number) => {
    const ex = Math.max(Math.abs(x) - hw, 0);
    const ey = Math.max(Math.abs(y) - hh, 0);
    return Math.sqrt(ex * ex + ey * ey);
  };
  const s: Seg = { ax, ay, bx, by };
  return Math.min(
    boxPt(ax, ay),
    boxPt(bx, by),
    distPointSeg(-hw, -hh, s),
    distPointSeg(hw, -hh, s),
    distPointSeg(hw, hh, s),
    distPointSeg(-hw, hh, s),
  );
}

/**
 * Flatten a primitive into segments. Arcs/circles are sampled so the chord never deviates more than `tol`
 * from the true curve (clearances to round holes are measured against the real circle, not a coarse polygon).
 */
function primitiveSegs(p: CurvePrimitive, out: Seg[], tol = 0): void {
  if (p.kind === 'segment') {
    out.push({ ax: p.p1.x, ay: p.p1.y, bx: p.p2.x, by: p.p2.y });
    return;
  }
  if (p.kind === 'circle' || p.kind === 'arc') {
    let a0 = p.kind === 'arc' ? p.startAngle : 0;
    let sweep = Math.PI * 2;
    if (p.kind === 'arc') {
      const s = p.clockwise ? p.endAngle : p.startAngle;
      const e = p.clockwise ? p.startAngle : p.endAngle;
      a0 = s;
      sweep = e - s;
      while (sweep <= 0) sweep += Math.PI * 2;
    }
    const maxStep = tol > 0 && p.radius > tol ? 2 * Math.acos(1 - tol / p.radius) : (Math.PI * 2) / 48;
    const n = Math.min(1440, Math.max(8, Math.ceil(sweep / maxStep)));
    let px = p.center.x + p.radius * Math.cos(a0);
    let py = p.center.y + p.radius * Math.sin(a0);
    for (let i = 1; i <= n; i++) {
      const a = a0 + (sweep * i) / n;
      const qx = p.center.x + p.radius * Math.cos(a);
      const qy = p.center.y + p.radius * Math.sin(a);
      out.push({ ax: px, ay: py, bx: qx, by: qy });
      px = qx;
      py = qy;
    }
  }
}

// ───────────────────────────────────────────── Text block layout ─────────────────────────────────────────────

interface BlockLayout {
  /** Local strokes (block centred on 0,0, unrotated). */
  strokes: Point2D[][];
  width: number;
  height: number;
  /** Local baseline anchors of the main and sub lines (block centred on 0,0). */
  mainAnchor: Point2D;
  subAnchor: Point2D | null;
}

function layoutBlock(
  text: string,
  subText: string,
  h: number,
  subRatio: number,
  font: StrokeFontFamily,
  align: EngraveAlign,
  shxPad = false,
): BlockLayout {
  const subH = h * subRatio;
  const gap = h * 0.45;
  const main = text ? layoutStrokeTextSegments(text, pt(0, 0), h, 0, font, 1, align) : [];
  const subBase = -(gap + subH);
  const sub = subText ? layoutStrokeTextSegments(subText, pt(0, subBase), subH, 0, font, 1, align) : [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of [...main, ...sub]) {
    for (const p of s) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (shxPad && Number.isFinite(minX)) {
    // TEXT output is drawn by the reader's real SHX font: brackets reach about 0.3 × height below the baseline and
    // a little above the caps there, commas/semicolons hang below it, while the built-in glyphs stay on the line.
    // Reserve that room so a green "Fits" also holds for the SHX rendering.
    const BRACKET = /[(){}[\]]/;
    const TAIL = /[,;]/;
    if (BRACKET.test(text) || TAIL.test(text)) minY = Math.min(minY, -0.3 * h);
    if (BRACKET.test(text)) maxY = Math.max(maxY, 1.15 * h);
    if (subText && (BRACKET.test(subText) || TAIL.test(subText))) minY = Math.min(minY, subBase - 0.3 * subH);
  }
  if (!Number.isFinite(minX)) {
    // Nothing drawable: keep a small box so placement still reports something meaningful.
    minX = 0;
    maxX = h;
    minY = 0;
    maxY = h;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const shift = (pts: Point2D[][]) => pts.map((s) => s.map((p) => pt(p.x - cx, p.y - cy)));
  return {
    strokes: shift([...main, ...sub]),
    width: maxX - minX,
    height: maxY - minY,
    mainAnchor: pt(-cx, -cy),
    subAnchor: subText ? pt(-cx, subBase - cy) : null,
  };
}

// ───────────────────────────────────────────── Planning ─────────────────────────────────────────────

export type EngraveStatus =
  /** Fits at the preferred height. */
  | 'ok'
  /** Fits after shrinking towards the minimum height. */
  | 'scaled'
  /** User-placed position (fits). */
  | 'manual'
  /** Does not fit inside the part even at the minimum height — placed at the best spot, needs attention. */
  | 'no-fit'
  /** No closed outer contour found — text placed at the drawing centre, needs attention. */
  | 'no-contour'
  /** Nothing to engrave (empty text). */
  | 'empty'
  /** The text has characters the stroke font cannot draw — blocked until the text is fixed. */
  | 'unsupported'
  /** Source units are unsupported, so physical height and margin cannot be calculated. */
  | 'unsupported-units'
  /** The engraving layer already holds the part's cut contour — blocked until another layer is chosen. */
  | 'layer-conflict'
  /** The template has a syntax error (unknown token, bad regex …) — blocked so no file gets half a text. */
  | 'template-error';

export interface SignList {
  texts: string[];
  /** Zero-based part index assigned to each line. */
  order: number[];
  heightMm?: number;
  /** A rejected paste must not allow saving the previous list by mistake. */
  rejectedCount?: number;
}

export interface EngraveFileInput {
  signs?: SignList;
  fileName: string;
  /** 1-based position in the batch. */
  index: number;
  /** Free text that replaces the template result for this file. */
  textOverride?: string;
  /** Free text for the sub line of this file (replaces the sub template). */
  subTextOverride?: string;
  /** Optional per-file preferred cap height in mm (overrides `profile.textHeightMm` for this file). */
  heightOverrideMm?: number;
  /**
   * Manual placement on canvas: centre of the text block (drawing units), rotation in degrees, the
   * optional main-line height (drawing units) the user saw while placing, and the global profile
   * `textHeightMm` active when that height was recorded (so changing global Height or per-file H
   * automatically supersedes the historical canvas height).
   */
  manual?: { center: Point2D; rotationDeg: number; height?: number; baseHeightMm?: number };
  /**
   * Noun-first: these entities choose which part gets the text (the part whose contour/holes they belong
   * to). Holes and other geometry of the drawing are still respected as obstacles.
   */
  entityIds?: readonly string[];
  /**
   * The user confirmed that the closed shapes on the engraving layer (marking dots, logos, closed glyphs) are
   * not cut geometry: keep them (the text avoids them) and engrave instead of blocking with a layer clash.
   */
  marksOk?: EngraveMarksConfirmation;
  /** The user's decision about a single closed shape, scoped to its exact objects. */
  frameOk?: EngraveFrameConfirmation;
  /** Engraving just added to this drawing by this row (Replace off): not an obstacle for the row's own re-check. */
  ownIds?: readonly string[];
}

/** A row's "these are marks, not cuts" confirmation: valid only for this layer and exactly these shapes. */
export interface EngraveMarksConfirmation {
  layer: string;
  ids: readonly string[];
}

export interface EngraveFrameConfirmation extends EngraveMarksConfirmation {
  /** Treat the suspected outer frame as the actual part boundary. */
  keepOuter?: true;
  /** Resolved geometry of the contours when the user confirmed them. */
  signature?: string;
}

export interface EngravePlan {
  /** Per-part plans in list order. Only the complete set can be applied. */
  signs?: EngravePlan[];
  fileName: string;
  text: string;
  subText: string;
  status: EngraveStatus;
  /** True when the plan can be written without the user looking at it. */
  fits: boolean;
  warnings: string[];
  /** Text block centre (drawing units). */
  center: Point2D;
  rotationDeg: number;
  /** Main line cap height in drawing units. */
  height: number;
  subHeight: number;
  /** Rotated text-block rectangle in world coordinates (preview / ghost). */
  box: Point2D[];
  /** Single-line strokes in world coordinates (preview / polyline output). */
  strokes: Point2D[][];
  /** Smallest clearance from the block to any edge/hole (drawing units); negative = overlaps or outside part. */
  clearance: number;
  /** True when a manual spot lies outside the outer contour or inside a hole. */
  outsidePart?: boolean;
  /** Outer contour used for placement (world), if any. */
  outer: Point2D[] | null;
  holeCount: number;
  units: CadUnit;
  /** Baseline anchors used for TEXT output. */
  mainAnchor: Point2D;
  subAnchor: Point2D | null;
  /** Old engraving inside this part that `applyEngravePlan` removes (replace mode). */
  removeIds: string[];
  /** Closed shapes on the engraving layer that cause (or, when confirmed, would cause) a layer clash. */
  conflictIds: string[];
  /** The clash may be confirmed as marks: every shape lies strictly inside a cut outline (never an outline itself). */
  conflictConfirmable: boolean;
  /** A valid marks confirmation is in effect for this row. */
  marksConfirmed: boolean;
  /** The marks need no confirmation: the engraving layer is named for engraving (graveringsramme-konflikt-01). */
  marksByLayerName?: boolean;
  /** Set when the text only fits inside a "cut-out or frame?" shape on this layer (confirm it is only a frame). */
  frameLayer?: string;
  /** The objects of that shape (what a row confirmation is bound to). */
  frameIds?: string[];
  /** Closed candidate contour in drawing coordinates. */
  framePolygon?: Point2D[];
  /** Allows the confirmation to expire if a block edit changes the contour behind an id. */
  frameSignature?: string;
  /** This frame candidate is the selected outer contour, rather than a ring inside it. */
  outerFrame?: boolean;
  /** Excluding reference frames left no closed contour to engrave. */
  onlyFrames?: boolean;
}

export interface EngravePlanOptions {
  date?: Date;
}

interface FrameCandidate {
  layer: string;
  ids: string[];
  ring: Point2D[];
  signature: string;
}

interface Region {
  outer: Point2D[] | null;
  holes: Point2D[][];
  segs: Seg[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  partCount: number;
  longEdgeDeg: number | null;
  excludedFrames: boolean;
  possibleOuterFrame?: FrameCandidate;
  /** Old engraving inside the chosen part (removed on apply in replace mode). */
  removeIds: string[];
  /** The part's cut contour is on the engraving layer. */
  layerConflict: boolean;
  /** Strokes on the engraving layer inside the part that look like engraving but are not proven text (kept). */
  keptLookalikes: number;
  /** Large closed rings (in `holes`) that may be a cut-out or only a reference frame. */
  ambiguous: FrameCandidate[];
  /** Closed shapes on the engraving layer (or inside blocks) and a short description of each kind. */
  conflictIds: string[];
  conflictKinds: string[];
  conflictConfirmable: boolean;
  marksConfirmed: boolean;
  /** The shapes count as marks because the layer is named for engraving (no confirmation needed). */
  marksByLayerName: boolean;
  /** A confirmation was given but no longer matches (layer or shapes changed). */
  marksStale: boolean;
}

const ENGRAVE_STYLE_PREFIX = 'ENGRAVE_';
/** A closed shape on the engraving layer that covers at least this share of its cut part is a frame, not a hole. */
const ENGRAVE_FRAME_SHARE = 0.2;

function isEngraveEntity(e: CadEntity, layer: string): boolean {
  return e.layer.toUpperCase() === layer.toUpperCase();
}

type ExtractedPart = ReturnType<typeof extractNestableParts>['parts'][number];

// Documents and entities are immutable snapshots, so extraction / flattening is memoised per object. The canvas
// ghost re-plans on every mouse move; without this a full nested sheet would be re-extracted each time.
const partsCache = new WeakMap<CadDocument, Map<string, ExtractedPart[]>>();
const segsCache = new WeakMap<CadEntity, { doc: CadDocument; byTol: Map<number, Seg[]> }>();
const contourDocCache = new WeakMap<CadDocument, { doc: CadDocument; insertIds: Map<string, string> }>();

/** Contour extraction needs a different id per resolved block piece. The source drawing keeps its inserts. */
function contourDocument(doc: CadDocument): { doc: CadDocument; insertIds: Map<string, string> } {
  const cached = contourDocCache.get(doc);
  if (cached) return cached;
  const ids = new Set(doc.entities.map((entity) => entity.id));
  const insertIds = new Map<string, string>();
  const entities = doc.entities.flatMap((entity) => {
    if (entity.type !== 'insert') return [entity];
    return (explodeEntity(entity, doc) ?? []).map((piece, index) => {
      let id = `${entity.id}:engrave-piece:${index}`;
      while (ids.has(id)) id += ':';
      ids.add(id);
      insertIds.set(id, entity.id);
      return { ...piece, id };
    });
  });
  const result = { doc: insertIds.size > 0 ? { ...doc, entities } : doc, insertIds };
  contourDocCache.set(doc, result);
  return result;
}

/**
 * Closed parts built from `ids`. `cutOnly` skips the nesting's non-cutting layer names (TEXT, NOTES, …) — right for
 * picking the plate, wrong for the engraving-layer checks: a hole on a layer named TEXT is still a hole.
 */
function safeParts(doc: CadDocument, ids: string[], cutOnly = true): ExtractedPart[] {
  if (ids.length === 0) return [];
  const key = `${cutOnly ? 'c' : 'a'}${ids.join('')}`;
  let perDoc = partsCache.get(doc);
  if (!perDoc) {
    perDoc = new Map();
    partsCache.set(doc, perDoc);
  }
  const hit = perDoc.get(key);
  if (hit) return hit;
  let parts: ExtractedPart[];
  try {
    parts = extractNestableParts(doc, ids, { excludeNonCuttingLayers: cutOnly }).parts;
  } catch {
    parts = [];
  }
  if (perDoc.size > 8) perDoc.clear();
  perDoc.set(key, parts);
  return parts;
}

function largest(parts: readonly ExtractedPart[]): ExtractedPart | null {
  return parts.reduce<ExtractedPart | null>((acc, p) => (acc === null || p.grossArea > acc.grossArea ? p : acc), null);
}

/**
 * Single-line strokes of a TEXT / MTEXT entity (curve primitives have none), drawn with its stroke-font style
 * (simplex otherwise). Used so existing text shows in previews and is avoided as an obstacle.
 */
export function textEntityStrokes(e: CadEntity, doc: CadDocument): Point2D[][] {
  if (e.type !== 'text' && e.type !== 'mtext') return [];
  const style = e.styleName ? doc.textStyles?.find((st) => st.name.toUpperCase() === e.styleName!.toUpperCase()) : undefined;
  const font: StrokeFontFamily = style?.strokeFont && style.strokeFont !== 'none' ? style.strokeFont : 'simplex';
  const lines =
    e.type === 'mtext'
      ? e.text
          .replace(/\\P/g, '\n')
          .replace(/\\[A-Za-z][^;\\]*;/g, '')
          .replace(/[{}]/g, '')
          .split('\n')
      : [e.text];
  const out: Point2D[][] = [];
  // As shown: MTEXT capitals hang from its top corner (first baseline one height down), lines 5/3 × height apart.
  const spacing = e.type === 'mtext' ? mtextLinePitch(e.height, e.lineSpacing) : 0;
  const first = e.type === 'mtext' ? e.height : 0;
  lines.forEach((line, i) => {
    if (!line) return;
    const off = first + i * spacing;
    const pos = pt(e.position.x + Math.sin(e.rotation) * off, e.position.y - Math.cos(e.rotation) * off);
    const align = e.type === 'text' && (e.align === 'center' || e.align === 'right') ? e.align : 'left';
    const wf = e.type === 'text' && e.widthFactor ? e.widthFactor : 1;
    const glyphs = getBuiltInStrokeFont(font).glyphs;
    const missing = [...line].some((ch) => ch !== ' ' && !glyphs[ch] && !glyphs[ch.toUpperCase()]);
    if (!missing) {
      for (const st of layoutStrokeTextSegments(line, pos, e.height, e.rotation, font, wf, align)) out.push(st);
      return;
    }
    // Characters the stroke font cannot draw (e.g. "!" in a TTF text) still take space on the plate: draw what we
    // can and a frame over the whole line so previews show it and placement keeps clear of it.
    const known = [...line].map((ch) => (ch === ' ' || glyphs[ch] || glyphs[ch.toUpperCase()] ? ch : ' ')).join('');
    for (const st of layoutStrokeTextSegments(known, pos, e.height, e.rotation, font, wf, align)) out.push(st);
    const full = layoutStrokeTextSegments(line.replace(/[^ ]/g, 'H'), pos, e.height, e.rotation, font, wf, align);
    const c = Math.cos(e.rotation);
    const s = Math.sin(e.rotation);
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const st of full) {
      for (const q of st) {
        const dx = q.x - pos.x;
        const dy = q.y - pos.y;
        const u = dx * c + dy * s;
        const v = -dx * s + dy * c;
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        v0 = Math.min(v0, v);
        v1 = Math.max(v1, v);
      }
    }
    if (!Number.isFinite(u0)) return;
    const at = (u: number, v: number) => pt(pos.x + u * c - v * s, pos.y + u * s + v * c);
    out.push([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1), at(u0, v0)]);
  });
  return out;
}

function entitySegs(e: CadEntity, doc: CadDocument, tol = 0): Seg[] {
  let slot = segsCache.get(e);
  if (!slot || slot.doc !== doc) {
    slot = { doc, byTol: new Map() };
    segsCache.set(e, slot);
  }
  const hit = slot.byTol.get(tol);
  if (hit) return hit;
  const out: Seg[] = [];
  if (e.type === 'text' || e.type === 'mtext') {
    for (const st of textEntityStrokes(e, doc)) for (let i = 1; i < st.length; i++) out.push({ ax: st[i - 1].x, ay: st[i - 1].y, bx: st[i].x, by: st[i].y });
    slot.byTol.set(tol, out);
    return out;
  }
  let prims: CurvePrimitive[] = [];
  try {
    prims = entityToPrimitives(e, doc);
  } catch {
    prims = [];
  }
  for (const p of prims) primitiveSegs(p, out, tol);
  slot.byTol.set(tol, out);
  return out;
}


/** A representative point of an entity (text anchor or bbox centre of its geometry). */
function entityAnchor(e: CadEntity, doc: CadDocument): Point2D | null {
  const pos = (e as { position?: Point2D }).position;
  if ((e.type === 'text' || e.type === 'mtext') && pos) return pos;
  const segs = entitySegs(e, doc);
  if (segs.length === 0) return pos ?? null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const g of segs) {
    minX = Math.min(minX, g.ax, g.bx);
    maxX = Math.max(maxX, g.ax, g.bx);
    minY = Math.min(minY, g.ay, g.by);
    maxY = Math.max(maxY, g.ay, g.by);
  }
  return pt((minX + maxX) / 2, (minY + maxY) / 2);
}

// ── Recognising our own exploded engraving: a polyline is a font stroke when its shape (up to position, rotation and
// uniform scale) equals a glyph stroke of one of the built-in single-line fonts.
let glyphSigIndex: Map<number, number[][]> | null = null;

function strokeSignature(pts: readonly Point2D[]): number[] | null {
  const n = pts.length;
  if (n < 2) return null;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  const o = pts[0];
  const len = Math.hypot(cx - o.x, cy - o.y);
  if (len < 1e-12) return null;
  const ux = (cx - o.x) / len;
  const uy = (cy - o.y) / len;
  const out: number[] = [];
  for (const p of pts) {
    const dx = (p.x - o.x) / len;
    const dy = (p.y - o.y) / len;
    out.push(dx * ux + dy * uy, -dx * uy + dy * ux);
  }
  return out;
}

function isFontGlyphStroke(pts: readonly Point2D[]): boolean {
  if (!glyphSigIndex) {
    glyphSigIndex = new Map();
    for (const f of FONTS) {
      for (const g of Object.values(getBuiltInStrokeFont(f).glyphs)) {
        for (const st of g.strokes) {
          const sig = strokeSignature(st);
          if (!sig) continue;
          const list = glyphSigIndex.get(st.length) ?? [];
          list.push(sig);
          glyphSigIndex.set(st.length, list);
        }
      }
    }
  }
  const sig = strokeSignature(pts);
  if (!sig) return false;
  const cands = glyphSigIndex.get(pts.length);
  if (!cands) return false;
  return cands.some((c) => c.every((v, i) => Math.abs(v - sig[i]) < 2e-3));
}

const viewDocCache = new WeakMap<CadDocument, Map<string, CadDocument>>();
/**
 * `doc` as the engraved result shows it: the engraving layer turned on and thawed (what `applyEngravePlan` does), so
 * objects already on a hidden/frozen engraving layer are avoided and drawn in "After" instead of reappearing on Save.
 */
export function engraveViewDoc(doc: CadDocument, layerName: string): CadDocument {
  const key = layerName.toUpperCase();
  const idx = doc.layers.findIndex((l) => l.name.toUpperCase() === key);
  if (idx < 0 || (doc.layers[idx].visible && !doc.layers[idx].frozen)) return doc;
  let per = viewDocCache.get(doc);
  if (!per) {
    per = new Map();
    viewDocCache.set(doc, per);
  }
  let hit = per.get(key);
  if (!hit) {
    const layers = doc.layers.slice();
    layers[idx] = { ...layers[idx], visible: true, frozen: false };
    hit = { ...doc, layers };
    per.set(key, hit);
  }
  return hit;
}

function ringArea(r: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

const blockLoopCache = new WeakMap<object, Map<string, boolean>>();

/** The region with its large "cut-out or reference frame?" rings treated as material (their edges stay obstacles). */
function withoutAmbiguous(region: Region): Region {
  const amb = new Set(region.ambiguous.map((a) => a.ring));
  return { ...region, holes: region.holes.filter((h) => !amb.has(h)), ambiguous: [] };
}

function looksLikeSheetFrame(doc: CadDocument, part: ExtractedPart): boolean {
  if (!part.holes.length || Math.abs(part.width * part.height - part.grossArea) > part.grossArea * 0.001) return false;
  const width = Math.min(part.width, part.height);
  const height = Math.max(part.width, part.height);
  const tolerance = mmToDocUnits(doc, 1);
  return Object.values(PAPER_SIZES_MM).some((size) =>
    Math.abs(width - mmToDocUnits(doc, Math.min(size.width, size.height))) <= tolerance &&
    Math.abs(height - mmToDocUnits(doc, Math.max(size.width, size.height))) <= tolerance,
  );
}

function sameFrame(a: FrameCandidate, b: EngraveFrameConfirmation): boolean {
  return a.layer.toUpperCase() === b.layer.toUpperCase() &&
    a.ids.length === b.ids.length && a.ids.every((id) => b.ids.includes(id)) && a.signature === b.signature;
}

function partSource(
  doc: CadDocument,
  profile: EngraveProfile,
  entityIds?: readonly string[],
  opts: { marksOk?: EngraveMarksConfirmation; frameOk?: EngraveFrameConfirmation; ownIds?: ReadonlySet<string> } = {},
) {
  const selected = entityIds && entityIds.length > 0 ? new Set(entityIds) : null;
  const { doc: contourDoc, insertIds } = contourDocument(doc);
  const only = selected && new Set(contourDoc.entities.filter((e) => selected.has(insertIds.get(e.id) ?? e.id)).map((e) => e.id));
  const frameLayers = new Set(profile.frameLayers.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  const byId = new Map(contourDoc.entities.map((e) => [e.id, e]));
  const inserts = new Map(doc.entities.filter((e) => e.type === 'insert').map((e) => [e.id, e]));
  const parentOf = (e: CadEntity) => inserts.get(insertIds.get(e.id) ?? '');
  const tol = mmToDocUnits(doc, 0.02);
  const frameSignature = (ids: readonly string[]) => JSON.stringify([...ids].sort().map((id) => {
    const piece = byId.get(id);
    return piece ? [piece.layer.toUpperCase(), entitySegs(piece, doc, tol)] : null;
  }));
  const rowFrame = opts.frameOk;
  const rowFrameIds = new Set(rowFrame && !rowFrame.keepOuter &&
    rowFrame.ids.every((id) => byId.has(id)) &&
    rowFrame.ids.some((id) => byId.get(id)?.layer.toUpperCase() === rowFrame.layer.toUpperCase()) &&
    rowFrame.signature === frameSignature(rowFrame.ids) ? rowFrame.ids : []);
  const isFrame = (e: CadEntity) => {
    const parent = parentOf(e);
    return rowFrameIds.has(e.id) || frameLayers.has(e.layer.toUpperCase()) ||
      (parent !== undefined && frameLayers.has(parent.layer.toUpperCase()));
  };
  const excludedFrames = contourDoc.entities.some(isFrame);
  // The drawing row tracks its own engraving so it can recheck or replace the placement safely.
  const own = opts.ownIds;
  const visible = doc.entities.filter((e) => isEntityVisible(e, doc) && !(!profile.replaceExisting && own?.has(e.id)));
  const visibleIds = new Set(visible.map((e) => e.id));
  const visibleContours = contourDoc.entities.filter((e) => visibleIds.has(insertIds.get(e.id) ?? e.id));
  const engr = visible.filter((e) => e.type !== 'insert' && isEngraveEntity(e, profile.layer));
  const cutting = visibleContours.filter((e) => !isEngraveEntity(e, profile.layer) && !isFrame(e) && isEntityVisible(e, contourDoc));

  const cuttingParts = safeParts(contourDoc, cutting.map((e) => e.id));
  return { selected, contourDoc, insertIds, only, byId, parentOf, tol, frameSignature, rowFrame,
    isFrame, excludedFrames, own, visible, visibleContours, engr, cutting, cuttingParts };
}

type PartSource = ReturnType<typeof partSource>;

function orderedParts(source: PartSource) {
  const { cuttingParts, only } = source;
  const candidates = only ? cuttingParts.filter(p => p.sourceEntityIds.some(id => only.has(id))) : cuttingParts;
  const boxes = candidates.map(part => {
    let left = Infinity, bottom = Infinity, top = -Infinity;
    for (const q of part.outerPolygon) {
      left = Math.min(left, q.x);
      bottom = Math.min(bottom, q.y);
      top = Math.max(top, q.y);
    }
    return { part, left, y: (bottom + top) / 2, height: top - bottom };
  }).sort((a, b) => b.y - a.y);
  // Anchor each row to its first centre. A slight vertical offset must not reverse two neighbours.
  const result: ExtractedPart[] = [];
  for (let i = 0; i < boxes.length;) {
    let end = i + 1;
    while (end < boxes.length && boxes[i].y - boxes[end].y <= Math.min(boxes[i].height, boxes[end].height) / 2) end++;
    for (const b of boxes.slice(i, end).sort((a, b) => a.left - b.left)) result.push(b.part);
    i = end;
  }
  return result;
}

function sourceFor(doc: CadDocument, input: EngraveFileInput, profile: EngraveProfile) {
  return partSource(engraveViewDoc(doc, profile.layer), profile, input.entityIds, {
    frameOk: input.frameOk, ownIds: input.ownIds?.length ? new Set(input.ownIds) : undefined,
  });
}

export function engravingOutlines(doc: CadDocument, input: EngraveFileInput, profile: EngraveProfile) {
  return orderedParts(sourceFor(doc, input, profile)).map(part => part.outerPolygon);
}

function buildRegion(doc: CadDocument, profile: EngraveProfile, source: PartSource,
  opts: EngraveFileInput, target?: ExtractedPart): Region {
  const { selected, contourDoc, insertIds, only, byId, parentOf, tol, frameSignature, rowFrame,
    isFrame, excludedFrames, own, visible, visibleContours, engr, cutting, cuttingParts } = source;
  const atPoint = opts.manual?.center;
  let parts = cuttingParts;
  let best: ExtractedPart | null = null;
  if (target) best = target;
  else if (only) {
    // The selection picks the part; the part still brings its own holes along.
    best = largest(parts.filter((p) => p.sourceEntityIds.some((id) => only.has(id))));
    if (!best) {
      parts = safeParts(contourDoc, cutting.filter((e) => only.has(e.id)).map((e) => e.id));
      best = largest(parts);
    }
  } else if (atPoint) {
    // Manual placement: the part under the cursor (the innermost one when parts are nested).
    const under = parts.filter((p) => pointInRing(atPoint.x, atPoint.y, p.outerPolygon));
    best = under.reduce<ExtractedPart | null>((acc, p) => (acc === null || p.grossArea < acc.grossArea ? p : acc), null) ?? largest(parts);
  } else best = largest(parts);
  const enclosing = atPoint ? largest(parts.filter((p) => pointInRing(atPoint.x, atPoint.y, p.outerPolygon))) : best;
  let possibleOuterFrame: Region['possibleOuterFrame'];
  if (enclosing && looksLikeSheetFrame(doc, enclosing)) {
    const holeIds = new Set(enclosing.holes.flatMap((h) => h.sourceEntityIds));
    const ids = enclosing.sourceEntityIds.filter((id) => !holeIds.has(id));
    const outer = { layer: enclosing.layer, ids, ring: enclosing.outerPolygon, signature: frameSignature(ids) };
    if (!outer.ids.some((id) => selected?.has(id)) && !(rowFrame?.keepOuter && sameFrame(outer, rowFrame))) possibleOuterFrame = outer;
  }

  // Untagged strokes can be cutting geometry even when they match an entire glyph beside existing text.
  // Only actual text or straight, zero-width strokes marked by Desk2D can be replaced.
  let layerConflict = false;
  const replaceable = new Set(engr.filter((e) =>
    e.type === 'text' || e.type === 'mtext' ||
    (e.type === 'polyline' && e.engravingStroke && !e.closed && !e.width &&
      e.vertices.length >= 2 && e.vertices.every((v) => !v.bulge)),
  ).map((e) => e.id));
  // Blocks keep their inner objects' own layers in the DXF: a block on CUT whose hole circle sits on the
  // engraving layer would put cut geometry on the engraving layer. Inserts in this part are checked for closed
  // shapes on that layer.
  // Objects on layer 0 inside a block take the layer of the insert that places them (nested: the inner insert's
  // effective layer), so they are checked on that effective layer.
  const blockHasEngraveCut = (name: string, depth: number, inherit: string, ancestors: Set<string>): boolean => {
    if (depth > MAX_BLOCK_RECURSION_DEPTH || ancestors.has(name) || !Object.prototype.hasOwnProperty.call(doc.blocks, name)) return false;
    const def = doc.blocks[name];
    const eff = (c: CadEntity) => (c.layer === '0' ? inherit : c.layer);
    ancestors.add(name);
    const nestedCut = def.entities.some((c) => c.type === 'insert' && blockHasEngraveCut(c.blockName, depth + 1, eff(c), ancestors));
    ancestors.delete(name);
    if (nestedCut) return true;
    const want = profile.layer.toUpperCase();
    const onLayer = def.entities.filter((c) => c.type !== 'insert' && c.type !== 'text' && c.type !== 'mtext' && eff(c).toUpperCase() === want);
    if (onLayer.length === 0) return false;
    // Closed shapes, or open pieces (lines, arcs, polylines) that chain into a closed loop, are cut geometry;
    // a logo or exploded text kept in a block is fine.
    if (onLayer.some((c) => c.type === 'circle' ||
      (c.type === 'ellipse' && c.rx > 0 && c.ry > 0 && ellipseHasClosedContour(c)) ||
      ((c.type === 'polyline' || c.type === 'spline') && c.closed))) return true;
    // The answer depends on the engraving layer: cache per definition AND layer.
    let perLayer = blockLoopCache.get(def);
    if (!perLayer) {
      perLayer = new Map();
      blockLoopCache.set(def, perLayer);
    }
    const cacheKey = `${want}|${def.entities.some((c) => c.layer === '0') ? inherit.toUpperCase() : ''}`;
    let loops = perLayer.get(cacheKey);
    if (loops === undefined) {
      try {
        loops = extractNestableParts({ ...doc, entities: onLayer }, onLayer.map((c) => c.id), { excludeNonCuttingLayers: false }).parts.length > 0;
      } catch {
        loops = false;
      }
      perLayer.set(cacheKey, loops);
    }
    return loops;
  };
  const conflictIds = new Set<string>();
  const conflictKinds = new Map<string, number>();
  const kind = (k: string) => conflictKinds.set(k, (conflictKinds.get(k) ?? 0) + 1);
  // A shape on the engraving layer may be confirmed as a mark only when it lies strictly inside a cut outline
  // (on another layer) — an outline, or a shape outside every part, stays a hard block.
  let confirmable = true;
  const cutOuters = cuttingParts.map((p) => p.outerPolygon);
  const strictlyInsideCut = (ring: readonly Point2D[]): boolean =>
    cutOuters.some((o) => ring.every((q) => pointInRing(q.x, q.y, o)) && Math.abs(ringArea(o)) > Math.abs(ringArea(ring as Point2D[])) + 1e-9);
  const fmt = (v: number) => String(Number(v.toPrecision(3)));
  // graveringsramme-konflikt-01: a frame is a ring that takes up a large share of the cut part it lies in (a hole, a
  // dot or a logo does not). Only frames on a layer named for engraving count as marks without a question.
  const namedEngraveLayer = engraveLayerByName(profile.layer);
  let onlyFrames = true;
  const isFrameRing = (ring: readonly Point2D[]): boolean => {
    const a = Math.abs(ringArea(ring as Point2D[]));
    const host = cutOuters
      .filter((o) => ring.every((q) => pointInRing(q.x, q.y, o)))
      .reduce<number>((acc, o) => Math.min(acc, Math.abs(ringArea(o))), Infinity);
    return Number.isFinite(host) && a >= ENGRAVE_FRAME_SHARE * host;
  };
  for (const e of visible) {
    if (e.type !== 'insert') continue;
    // Any insert in the drawing (its bbox centre can lie outside a concave part, so no position filter).
    const bn = (e as { blockName: string }).blockName;
    if (blockHasEngraveCut(bn, 0, e.layer, new Set())) {
      conflictIds.add(e.id);
      kind(`closed shape inside block ${bn}`);
      onlyFrames = false;
      // Block contents cannot be confirmed piecewise: explode the block or pick another layer.
      confirmable = false;
    }
  }
  const engrIds = new Set(visibleContours.filter((e) => isEngraveEntity(e, profile.layer) && !replaceable.has(e.id)).map((e) => e.id));
  if (engrIds.size > 0) {
    for (const p of safeParts(contourDoc, visibleContours.filter((e) => !replaceable.has(e.id)).map((e) => e.id), false)) {
      // Each ring on its own: the outer contour, then every hole (a hole lies inside the outline by construction).
      const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
      const rings = [
        { ids: p.sourceEntityIds.filter((id) => !holeIds.has(id)), poly: p.outerPolygon, isHole: false },
        ...p.holes.map((h) => ({ ids: h.sourceEntityIds, poly: h.polygon, isHole: true })),
      ];
      for (const ring of rings) {
        const mine = ring.ids.filter((id) => engrIds.has(id));
        if (mine.length === 0) continue;
        // Mixed with cut-layer pieces (a ring half on each layer), or an outline that is not inside another cut
        // outline: never a mark. A loop made from block pieces cannot be confirmed from the parent insert.
        if (mine.length !== ring.ids.length || (!ring.isHole && !strictlyInsideCut(ring.poly)) || mine.some((id) => insertIds.has(id))) confirmable = false;
        const sources = mine.map((id) => insertIds.get(id) ?? id);
        if (sources.every((id) => conflictIds.has(id))) continue;
        if (!namedEngraveLayer || !isFrameRing(ring.poly)) onlyFrames = false;
        let bx0 = Infinity;
        let by0 = Infinity;
        let bx1 = -Infinity;
        let by1 = -Infinity;
        for (const q of ring.poly) {
          bx0 = Math.min(bx0, q.x);
          by0 = Math.min(by0, q.y);
          bx1 = Math.max(bx1, q.x);
          by1 = Math.max(by1, q.y);
        }
        const e = mine.length === 1 ? byId.get(mine[0]) : undefined;
        const v = e?.type === 'polyline' ? (e as PolylineEntity).vertices : null;
        const size = `${fmt(bx1 - bx0)}×${fmt(by1 - by0)}`;
        kind(
          !ring.isHole && !strictlyInsideCut(ring.poly)
            ? `part outline ${size}`
            : e?.type === 'circle'
              ? `circle Ø${fmt(2 * (e as { radius: number }).radius)}`
              : v && !(e as PolylineEntity).closed && isFontGlyphStroke(v)
                ? `closed letter-like shape ${size}`
                : `closed ${mine.length > 1 ? 'loop of lines' : (e?.type ?? 'shape')} ${size}`,
        );
        for (const id of sources) conflictIds.add(id);
      }
    }
  }
  // A confirmation counts only for this layer and exactly the shapes that were shown (any change asks again).
  const conf = opts.marksOk;
  // graveringsramme-konflikt-01: on a layer NAMED for engraving (ENGRAVE, GRAVERING, GRAVUR …) a frame strictly inside
  // the cut part is a mark, not a cut, so nobody has to confirm it. Holes and small shapes on that layer, any other
  // layer, an outline, a shape outside the part or a block still ask (never guess a cut layer to be engraving).
  const marksByLayerName = conflictIds.size > 0 && confirmable && namedEngraveLayer && onlyFrames;
  const marksConfirmed =
    marksByLayerName ||
    (conflictIds.size > 0 &&
      confirmable &&
      !!conf &&
      conf.layer.toUpperCase() === profile.layer.toUpperCase() &&
      [...conflictIds].every((id) => conf.ids.includes(id)));
  const marksStale = !!conf && conflictIds.size > 0 && !marksConfirmed;
  // Confirmed marks stay (as obstacles) and no longer block.
  if (conflictIds.size > 0 && !marksConfirmed) layerConflict = true;

  const segs: Seg[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const holes: Point2D[][] = [];
  const ambiguous: FrameCandidate[] = [];
  let longEdgeDeg: number | null = null;
  if (best) {
    ringSegs(best.outerPolygon, segs);
    for (const p of best.outerPolygon) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    for (const h of best.holes) {
      ringSegs(h.polygon, segs);
      holes.push(h.polygon);
    }
    // A closed cut-out inside the part is a hole whatever its layer is called (CENTER, TEXT, …) and even when its
    // layer is hidden — CAM importers often read every layer. Only the plate itself is picked by cutting layers.
    const ringBox = (r: readonly Point2D[]) => {
      let a = Infinity;
      let b = Infinity;
      let c = -Infinity;
      let d = -Infinity;
      for (const q of r) {
        a = Math.min(a, q.x);
        b = Math.min(b, q.y);
        c = Math.max(c, q.x);
        d = Math.max(d, q.y);
      }
      return [a, b, c, d];
    };
    const sameBox = (r1: readonly Point2D[], r2: readonly Point2D[]) => {
      const x = ringBox(r1);
      const y = ringBox(r2);
      const tolB = 1e-6 * Math.max(1, Math.abs(x[2] - x[0]), Math.abs(x[3] - x[1]));
      return x.every((v, i) => Math.abs(v - y[i]) <= tolB);
    };
    const others = contourDoc.entities.filter((e) => !isEngraveEntity(e, profile.layer) && !isFrame(e) && (parentOf(e) ?? e).visible !== false).map((e) => e.id);
    const bestIds = new Set(best.sourceEntityIds);
    for (const p of safeParts(contourDoc, others, false)) {
      // Each ring with its OWN source objects (the outline's, or one hole's).
      const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
      const rings = [
        { ring: p.outerPolygon, ids: p.sourceEntityIds.filter((id) => !holeIds.has(id)) },
        ...p.holes.map((h) => ({ ring: h.polygon, ids: h.sourceEntityIds })),
      ];
      for (const { ring, ids } of rings) {
        if (ring.length < 3 || sameBox(ring, best.outerPolygon) || holes.some((h) => sameBox(h, ring))) continue;
        if (!ring.every((q) => pointInRing(q.x, q.y, best!.outerPolygon))) continue;
        // Edges from the source curves at 0.02 mm (the polygon is a coarse inscribed one — not conservative).
        for (const id of ids) {
          const src = byId.get(id);
          if (src) for (const g of entitySegs(src, doc, mmToDocUnits(doc, 0.02))) segs.push(g);
        }
        ringSegs(ring, segs);
        // A ring that CROSSES a real hole (a bolt circle / centre line through the hole centres) is only an edge the
        // text keeps clear of — unless it covers most of the part (a big cut-out a pilot hole happens to cross).
        // Every other ring is a cut-out first. One that encloses real holes, or covers most of the part, may
        // instead be a reference frame: it stays a hole, and the row asks for a one-click "only a frame"
        // confirmation when the text only fits inside it (auto or manual) — never placed there silently.
        const large = Math.abs(ringArea(ring)) >= 0.8 * Math.abs(ringArea(best.outerPolygon));
        const crossesHole = best.holes.some(
          (h) => h.polygon.some((q) => pointInRing(q.x, q.y, ring)) && h.polygon.some((q) => !pointInRing(q.x, q.y, ring)),
        );
        if (crossesHole && !large) continue;
        const enclosesHole = best.holes.some((h) => h.polygon.every((q) => pointInRing(q.x, q.y, ring)));
        holes.push(ring);
        if (enclosesHole || large || crossesHole) {
          const srcId = ids.find((id) => !bestIds.has(id)) ?? ids[0];
          const src = byId.get(srcId);
          ambiguous.push({ ring, layer: src?.layer ?? '?', ids: [...ids].sort(), signature: frameSignature(ids) });
        }
      }
    }
    let longest = 0;
    const ring = best.outerPolygon;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l > longest) {
        longest = l;
        longEdgeDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      }
    }
    // A circle-ish outer has no meaningful long edge.
    if (longest < Math.max(maxX - minX, maxY - minY) * 0.25) longEdgeDeg = null;
  }

  // Old engraving of THIS part is replaced (and so is no obstacle); engraving elsewhere is left alone.
  const outer = best ? best.outerPolygon : null;
  const removeIds: string[] = [];
  let keptLookalikes = 0;
  // A straight piece only looks like a letter stroke when it is about letter size (bend/scribe lines are longer).
  const letterMax = 2.5 * mmToDocUnits(doc, profile.textHeightMm);
  const looksLikeText = (v: readonly Point2D[]) =>
    isFontGlyphStroke(v) && (v.length > 2 || Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y) <= letterMax);
  if ((outer || own?.size) && profile.replaceExisting && !layerConflict) {
    for (const e of engr) {
      // Without a part boundary, only text or tagged strokes added by this row have known ownership.
      const a = outer ? entityAnchor(e, doc) : null;
      const inside = outer ? a && pointInRing(a.x, a.y, outer) : own?.has(e.id);
      if (!replaceable.has(e.id)) {
        // Never delete what is not proven engraving — but tell the user when it looks like old engraving.
        if (inside && e.type === 'polyline' && !e.closed && e.vertices.length >= 2 &&
          e.vertices.every((v) => !v.bulge) && looksLikeText(e.vertices)) keptLookalikes++;
        continue;
      }
      if (inside) removeIds.push(e.id);
    }
  }
  const removing = new Set(removeIds);
  // The part's own curves (sampled to 0.02 mm, so round holes are measured exactly) and everything else
  // (other parts, open lines, bend lines, kept engraving) are obstacles.
  for (const e of visible) {
    if (removing.has(e.id)) continue;
    for (const g of entitySegs(e, doc, tol)) segs.push(g);
  }
  if (!best) {
    for (const g of segs) {
      minX = Math.min(minX, g.ax, g.bx);
      maxX = Math.max(maxX, g.ax, g.bx);
      minY = Math.min(minY, g.ay, g.by);
      maxY = Math.max(maxY, g.ay, g.by);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }
  return {
    outer,
    holes,
    segs,
    bbox: { minX, minY, maxX, maxY },
    partCount: parts.length,
    longEdgeDeg,
    excludedFrames,
    possibleOuterFrame,
    removeIds,
    layerConflict,
    keptLookalikes,
    ambiguous,
    conflictIds: [...conflictIds],
    conflictKinds: [...conflictKinds].map(([k, n]) => (n > 1 ? `${n}× ${k}` : k)),
    conflictConfirmable: confirmable,
    marksConfirmed,
    marksByLayerName,
    marksStale,
  };
}

/** The layer's name says it is an engraving layer (the same words Laser Studio and Laser Clean read). */
export function engraveLayerByName(name: string): boolean {
  const r = layerRoleByName(name);
  return r.byName && r.role === 'engrave';
}

function normalizeReadableDeg(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 90 && d <= 270) d -= 180;
  if (d > 270) d -= 360;
  return Math.abs(d) < 1e-9 ? 0 : d;
}

/** Clearance of a rotated w×h block centred at (cx,cy) to all segments (-1 when touching/crossing). Early-outs below `need`. */
function blockClearance(region: Region, cx: number, cy: number, hw: number, hh: number, rad: number, need: number): number {
  const c = Math.cos(-rad);
  const s = Math.sin(-rad);
  const radius = Math.hypot(hw, hh);
  let best = Infinity;
  for (const g of region.segs) {
    // Quick reject: a segment whose bbox lies outside the block's bounding circle grown by the current best
    // distance cannot be closer than `best`.
    if (best !== Infinity) {
      const r = radius + best;
      if (
        Math.min(g.ax, g.bx) > cx + r ||
        Math.max(g.ax, g.bx) < cx - r ||
        Math.min(g.ay, g.by) > cy + r ||
        Math.max(g.ay, g.by) < cy - r
      ) {
        continue;
      }
    }
    const ax = (g.ax - cx) * c - (g.ay - cy) * s;
    const ay = (g.ax - cx) * s + (g.ay - cy) * c;
    const bx = (g.bx - cx) * c - (g.by - cy) * s;
    const by = (g.bx - cx) * s + (g.by - cy) * c;
    const d = distBoxSeg(hw, hh, ax, ay, bx, by);
    if (d < best) best = d;
    if (best < need) return best;
  }
  return best;
}

function insideMaterial(region: Region, x: number, y: number): boolean {
  if (!region.outer) return true;
  if (!pointInRing(x, y, region.outer)) return false;
  for (const h of region.holes) if (pointInRing(x, y, h)) return false;
  return true;
}

function blockCorners(cx: number, cy: number, hw: number, hh: number, rad: number): Point2D[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([x, y]) => pt(cx + x * c - y * s, cy + x * s + y * c));
}

interface Candidate {
  x: number;
  y: number;
  rotDeg: number;
  clearance: number;
  score: number;
}

// Ridge points of the material (local maxima of point clearance), climbed from the local maxima of a cell-centre
// grid (at most 48). Cached per region: the shrink loop asks again at every height.
const peaksCache = new WeakMap<Region, Array<{ x: number; y: number }>>();
function climbPeaks(region: Region): Array<{ x: number; y: number }> {
  const hit = peaksCache.get(region);
  if (hit) return hit;
  const { minX, minY, maxX, maxY } = region.bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  const pointClr = (x: number, y: number) => (insideMaterial(region, x, y) ? blockClearance(region, x, y, 0, 0, 0, -Infinity) : -Infinity);
  // Cell-centre samples (never on the outline, where point-in-ring is ambiguous) and every local maximum of the
  // grid as a seed, so each separate pocket/strip is climbed — not 12 seeds all in the widest pocket.
  const M = 18;
  const grid: number[][] = [];
  for (let i = 0; i < M; i++) {
    grid.push([]);
    for (let j = 0; j < M; j++) grid[i].push(pointClr(minX + (W * (i + 0.5)) / M, minY + (H * (j + 0.5)) / M));
  }
  const seeds: Array<{ x: number; y: number; c: number }> = [];
  for (let i = 0; i < M; i++) {
    for (let j = 0; j < M; j++) {
      const c = grid[i][j];
      if (!Number.isFinite(c)) continue;
      let peak = true;
      for (let di = -1; di <= 1 && peak; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          if ((di || dj) && grid[i + di]?.[j + dj] !== undefined && grid[i + di][j + dj] > c) {
            peak = false;
            break;
          }
        }
      }
      if (peak) seeds.push({ x: minX + (W * (i + 0.5)) / M, y: minY + (H * (j + 0.5)) / M, c });
    }
  }
  seeds.sort((p, q) => q.c - p.c); // bounded below: a long ridge can yield many equal peaks
  const out: Array<{ x: number; y: number }> = [];
  const seen = new Set<string>();
  for (const sd of seeds.slice(0, 48)) {
    let { x, y, c } = sd;
    let st = Math.max(W, H) / M / 2;
    for (let iter = 0; iter < 8; iter++, st /= 2) {
      for (let moved = true, guard = 0; moved && guard < 40; guard++) {
        moved = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
          const c2 = pointClr(x + dx * st, y + dy * st);
          if (c2 > c + 1e-12) {
            x += dx * st;
            y += dy * st;
            c = c2;
            moved = true;
          }
        }
      }
    }
    const key = `${x.toFixed(3)},${y.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x, y });
  }
  peaksCache.set(region, out);
  return out;
}

function placementTarget(
  placement: Exclude<EngravePlacement, 'auto'>,
  bbox: Region['bbox'],
  hw: number,
  hh: number,
  rotDeg: number,
  margin: number,
): Point2D {
  const { minX, minY, maxX, maxY } = bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const rad = (rotDeg * Math.PI) / 180;
  const extX = Math.abs(hw * Math.cos(rad)) + Math.abs(hh * Math.sin(rad));
  const extY = Math.abs(hw * Math.sin(rad)) + Math.abs(hh * Math.cos(rad));
  const eps = Math.max(1e-4, Math.hypot(W, H) * 1e-6);
  const hx = placement.endsWith('-left') ? -1 : placement.endsWith('-right') ? 1 : 0;
  const vy = placement.startsWith('bottom-') ? -1 : placement.startsWith('top-') ? 1 : 0;
  const rawX = hx < 0 ? minX + margin + extX + eps : hx > 0 ? maxX - margin - extX - eps : midX;
  const rawY = vy < 0 ? minY + margin + extY + eps : vy > 0 ? maxY - margin - extY - eps : midY;
  return pt(Math.min(maxX, Math.max(minX, rawX)), Math.min(maxY, Math.max(minY, rawY)));
}

/**
 * Search the best centre/rotation for a w×h block inside the region.
 * - `'auto'`: maximises clearance (capped so the text does not drift into a far corner) and prefers the part centre on ties.
 * - Named placement (`'bottom-left'`, `'top-right'`, `'center'`, …): finds the valid spot closest to that corner/edge/centre
 *   while still keeping `margin` clearance to every edge and hole.
 */
function searchPlacement(
  region: Region,
  hw: number,
  hh: number,
  rotations: number[],
  margin: number,
  placement: EngravePlacement = 'auto',
): Candidate | null {
  const { minX, minY, maxX, maxY } = region.bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  if (W <= 0 || H <= 0) return null;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const diag = Math.hypot(W, H);
  const cap = margin + Math.max(hh, hw * 0.25);
  let best: Candidate | null = null;
  const targetByRot = new Map<number, Point2D>();
  if (placement !== 'auto') {
    for (const rot of rotations) targetByRot.set(rot, placementTarget(placement, region.bbox, hw, hh, rot, margin));
  }
  const rotPenaltyFor = (rotDeg: number): number =>
    rotDeg === rotations[0] ? 0 : placement === 'auto' ? 0.02 * cap : Math.max(diag * 0.005, cap * 0.02);
  const canBeatBest = (x: number, y: number, rotDeg: number): boolean => {
    if (placement === 'auto' || !best) return true;
    const target = targetByRot.get(rotDeg) ?? pt(midX, midY);
    const upperBound = -Math.hypot(x - target.x, y - target.y) - rotPenaltyFor(rotDeg) + cap * 1e-4;
    return upperBound > best.score;
  };
  const evalAt = (x: number, y: number, rotDeg: number, requireFit: boolean): Candidate | null => {
    if (!canBeatBest(x, y, rotDeg)) return null;
    if (!insideMaterial(region, x, y)) return null;
    const clr = blockClearance(region, x, y, hw, hh, (rotDeg * Math.PI) / 180, requireFit ? margin : -Infinity);
    if (requireFit && clr < margin) return null;
    const rotPenalty = rotPenaltyFor(rotDeg);
    if (placement === 'auto') {
      const centreBias = Math.hypot(x - midX, y - midY) / diag;
      return { x, y, rotDeg, clearance: clr, score: Math.min(clr, cap) - centreBias * cap * 0.5 - rotPenalty };
    }
    const target = targetByRot.get(rotDeg) ?? pt(midX, midY);
    const dist = Math.hypot(x - target.x, y - target.y);
    return { x, y, rotDeg, clearance: clr, score: -dist - rotPenalty + Math.min(clr, cap) * 1e-4 };
  };
  const N = 26;
  for (const rot of rotations) {
    if (placement !== 'auto' && best && -rotPenaltyFor(rot) + cap * 1e-4 <= best.score) continue;
    if (placement !== 'auto') {
      const target = targetByRot.get(rot)!;
      const direct = evalAt(target.x, target.y, rot, true);
      if (direct && (!best || direct.score > best.score)) best = direct;
      // Dense local grid around the requested corner/edge catches tight pockets near holes or fillets.
      const rad = (rot * Math.PI) / 180;
      const spanX = Math.min(W, Math.max((Math.abs(hw * Math.cos(rad)) + Math.abs(hh * Math.sin(rad))) * 4, W * 0.45));
      const spanY = Math.min(H, Math.max((Math.abs(hw * Math.sin(rad)) + Math.abs(hh * Math.cos(rad))) * 4, H * 0.45));
      const lx0 = Math.max(minX, target.x - spanX / 2);
      const lx1 = Math.min(maxX, target.x + spanX / 2);
      const ly0 = Math.max(minY, target.y - spanY / 2);
      const ly1 = Math.min(maxY, target.y + spanY / 2);
      const LN = 10;
      for (let i = 0; i <= LN; i++) {
        for (let j = 0; j <= LN; j++) {
          const c = evalAt(lx0 + ((lx1 - lx0) * i) / LN, ly0 + ((ly1 - ly0) * j) / LN, rot, true);
          if (c && (!best || c.score > best.score)) best = c;
        }
      }
    }
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const c = evalAt(minX + (W * i) / N, minY + (H * j) / N, rot, true);
        if (c && (!best || c.score > best.score)) best = c;
      }
    }
    // also the exact centre (symmetric parts)
    const c0 = evalAt(midX, midY, rot, true);
    if (c0 && (!best || c0.score > best.score)) best = c0;
  }
  if (!best) {
    // Narrow usable strips can fall between grid samples: test the text box at the material's "ridge" points
    // (computed once per region and reused on every shrink step).
    const tops = climbPeaks(region);
    for (const tp of tops) {
      for (const rot of rotations) {
        const fit = evalAt(tp.x, tp.y, rot, true);
        if (fit && (!best || fit.score > best.score)) best = fit;
      }
    }
  }
  if (!best) return null;
  let step = Math.max(W, H) / (placement === 'auto' ? N : 18);
  const refineIters = placement === 'auto' ? 3 : 4;
  for (let iter = 0; iter < refineIters; iter++) {
    step /= 3;
    const base: Candidate = best;
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        const c = evalAt(base.x + i * step, base.y + j * step, base.rotDeg, true);
        if (c && c.score > best.score) best = c;
      }
    }
  }
  return best;
}

/** Best "least bad" spot when nothing fits: maximise clearance without the fit requirement. */
function searchLeastBad(
  region: Region,
  hw: number,
  hh: number,
  rotations: number[],
  placement: EngravePlacement = 'auto',
  margin = 0,
): Candidate | null {
  const { minX, minY, maxX, maxY } = region.bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  let best: Candidate | null = null;
  const N = 16;
  for (const rot of rotations) {
    const target = placement === 'auto' ? pt(midX, midY) : placementTarget(placement, region.bbox, hw, hh, rot, margin);
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const x = minX + (W * i) / N;
        const y = minY + (H * j) / N;
        if (!insideMaterial(region, x, y)) continue;
        const clr = blockClearance(region, x, y, hw, hh, (rot * Math.PI) / 180, -Infinity);
        // Ties (e.g. every spot overlaps) go to the spot nearest the target anchor (part centre for auto).
        const d = Math.hypot(x - target.x, y - target.y);
        if (!best || clr > best.clearance + 1e-9 || (Math.abs(clr - best.clearance) <= 1e-9 && d < best.score)) {
          best = { x, y, rotDeg: rot, clearance: clr, score: d };
        }
      }
    }
  }
  return best;
}

function fmtLen(v: number, units: CadUnit): string {
  const prec = units === 'm' || units === 'ft' ? 4 : units === 'in' || units === 'cm' ? 3 : 1;
  return `${Number(v.toFixed(prec))} ${units}`;
}

/**
 * Plan the engraving for one drawing: resolve the text, find a placement inside the part and report
 * status/warnings. Pure — never mutates `doc`.
 */
export function planEngraving(
  doc: CadDocument,
  input: EngraveFileInput,
  profile: EngraveProfile,
  options: EngravePlanOptions = {},
): EngravePlan {
  const source = sourceFor(doc, input, profile);
  const list = input.signs;
  if (!list) return planPart(doc, input, profile, options, source);
  const parts = orderedParts(source);
  const { texts, order, heightMm } = list;
  const valid = parts.length > 0 && texts.length === parts.length && order.length === parts.length &&
    new Set(order).size === parts.length && order.every(i => Number.isInteger(i) && !!parts[i]) &&
    (heightMm === undefined || (Number.isFinite(heightMm) && heightMm >= 0.1 && heightMm <= 1000));
  const run = (i: number, height: number, maximise = false) => planPart(doc, {
    ...input, manual: undefined, textOverride: texts[i], subTextOverride: '', heightOverrideMm: height,
  }, profile, options, source, parts[order[i]], maximise);
  if (!valid) {
    const blocked = planPart(doc, { ...input, textOverride: '', subTextOverride: '' }, profile, options, source);
    return { ...blocked, fits: false, signs: [] };
  }
  // Each succeeding part need only fit the smallest limit found so far. Quantise down in mm
  // before the final pass so typing the displayed value gives exactly the same result.
  let common = heightMm ?? 1000;
  if (heightMm === undefined) {
    for (let i = 0; i < texts.length; i++) {
      if (!texts[i].trim()) continue;
      const limit = run(i, common, true);
      if (!limit.fits) {
        common = profile.minTextHeightMm;
        break;
      }
      common = Math.min(common, Math.floor(limit.height / mmToDocUnits(doc, 1) * 100 + 1e-7) / 100);
    }
    if (!texts.some(s => s.trim())) common = profile.textHeightMm;
  }
  const signs = texts.map((_, i) => run(i, common));
  const firstError = signs.find(p => !p.fits);
  const representative = firstError ?? signs[0];
  return {
    ...representative, signs, fits: !firstError && list.rejectedCount === undefined,
    status: list.rejectedCount !== undefined ? 'empty' : representative.status,
    text: signs.map(p => p.text).join(' / '),
    strokes: signs.flatMap(p => p.strokes), removeIds: signs.flatMap(p => p.removeIds),
    warnings: [...new Set(signs.flatMap(p => p.warnings))],
  };
}

function planPart(doc: CadDocument, input: EngraveFileInput, profile: EngraveProfile,
  options: EngravePlanOptions, source: PartSource, target?: ExtractedPart, maximise = false): EngravePlan {
  const units = doc.settings.units;
  const warnings: string[] = [];
  const ctx: EngraveTemplateContext = { fileName: input.fileName, index: input.index, date: options.date };
  const resolved = resolveEngraveProfileTexts(profile, ctx);
  const text = normalizeEngraveText((input.textOverride ?? resolved.text).trim(), profile.font);
  const subText = normalizeEngraveText((input.subTextOverride ?? resolved.subText).trim(), profile.font);
  const mainExtraErrors = profile.extraTextPosition === 'below' ? [] : resolved.extraErrors;
  const subExtraErrors = profile.extraTextPosition === 'below' ? resolved.extraErrors : [];
  const templateErrors = [
    ...(input.textOverride === undefined ? [...resolved.mainErrors, ...mainExtraErrors] : []),
    ...(input.subTextOverride === undefined ? [...resolved.subErrors, ...subExtraErrors] : []),
  ];
  if (templateErrors.length) warnings.push(`Template error: ${templateErrors.join('; ')} — fix the template or type the text for this file.`);
  const destLayer = doc.layers.find((l) => l.name.toUpperCase() === profile.layer.toUpperCase());
  if (destLayer && (!destLayer.visible || destLayer.frozen)) {
    warnings.push(
      `Engraving layer "${destLayer.name}" is ${destLayer.frozen ? 'frozen' : 'turned off'} in this drawing — it is turned on in the result so the engraving shows and the machine does not ignore it. Pick another layer if it must stay off.`,
    );
  }
  const bad = findUnsupportedEngraveChars(`${text}${subText}`, profile.font);
  // The result turns the engraving layer on: plan against what will be visible in the saved file.
  doc = engraveViewDoc(doc, profile.layer);

  const region = buildRegion(doc, profile, source, input, target);
  if (region.excludedFrames) {
    warnings.push('Reference frame layers and individually confirmed contours stay in the DXF and are excluded from part detection.');
  }
  const prefHeightMm =
    typeof input.heightOverrideMm === 'number' && Number.isFinite(input.heightOverrideMm) && input.heightOverrideMm > 0
      ? Math.min(1000, Math.max(0.1, input.heightOverrideMm))
      : profile.textHeightMm;
  const prefH = mmToDocUnits(doc, prefHeightMm);
  const minH = target && !maximise ? prefH : Math.min(prefH, mmToDocUnits(doc, profile.minTextHeightMm));
  const margin = mmToDocUnits(doc, profile.marginMm);
  const maxW = profile.maxWidthMm > 0 ? mmToDocUnits(doc, profile.maxWidthMm) : Infinity;

  const blank = (status: EngraveStatus): EngravePlan => ({
    fileName: input.fileName,
    text,
    subText,
    status,
    fits: false,
    warnings,
    center: pt((region.bbox.minX + region.bbox.maxX) / 2, (region.bbox.minY + region.bbox.maxY) / 2),
    rotationDeg: 0,
    height: prefH,
    subHeight: prefH * profile.subLineRatio,
    box: [],
    strokes: [],
    clearance: 0,
    outer: region.outer,
    holeCount: region.holes.length,
    units,
    mainAnchor: pt(0, 0),
    subAnchor: null,
    removeIds: [],
    conflictIds: region.conflictIds,
    conflictConfirmable: region.conflictConfirmable,
    marksConfirmed: region.marksConfirmed,
    marksByLayerName: region.marksByLayerName,
  });

  if (doc.settings.unsupportedSourceUnits) {
    warnings.push(`${doc.settings.unsupportedSourceUnits} Open a corrected file with verified drawing units before engraving.`);
    return blank('unsupported-units');
  }
  if (doc.settings.importUnitsNote) warnings.push(doc.settings.importUnitsNote);
  if (!text && !subText) {
    if (templateErrors.length) return blank('template-error');
    warnings.push('Nothing to engrave: the template gives an empty text. Type a text or change the template.');
    return blank('empty');
  }
  if (region.possibleOuterFrame) {
    const { layer, ids, ring, signature } = region.possibleOuterFrame;
    warnings.push(`The outer contour on layer "${layer}" is sheet-sized and contains other contours. Choose whether it is a drawing frame or the engraved part.`);
    return { ...blank('no-fit'), frameLayer: layer, frameIds: ids, framePolygon: ring, frameSignature: signature, outerFrame: true };
  }
  if (!region.outer && region.excludedFrames) {
    warnings.push('No closed part remains after excluding reference frames. Remove the frame setting if it includes the part or close its contour (JOIN / PEDIT).');
    return { ...blank('no-contour'), onlyFrames: true };
  }
  if (region.layerConflict) {
    const n = region.conflictIds.length;
    warnings.push(
      `${n} closed shape(s) on layer "${profile.layer}" (${region.conflictKinds.join(', ')}) — framed in red in Before. ` +
        (region.conflictConfirmable
          ? `They could be cut holes, and the engraving would share their layer. If they are marking dots, logos or old engraving, confirm “These are marks, not cuts”; if they are cuts, pick another engraving layer.`
          : `They include the part outline, a shape outside the part or a block, so they are treated as cut geometry — pick another engraving layer (or explode / move them).`) +
        (region.marksStale ? ' The earlier confirmation no longer matches (layer or shapes changed) — check again.' : ''),
    );
    return blank('layer-conflict');
  }
  // A frame on a layer named for engraving is no warning (the row only notes it); a confirmed mark is.
  if (region.marksConfirmed && !region.marksByLayerName) {
    warnings.push(`${region.conflictIds.length} closed shape(s) on layer "${profile.layer}" kept as marks (confirmed) — the text keeps clear of them.`);
  }
  {
    // Each engraving object carries the pen itself; an existing layer keeps its own colour (other objects on it
    // follow that colour). By default the engraving takes that colour; a pen the user chose is kept, and then say
    // so when they differ instead of silently writing two different pens.
    const lay = doc.layers.find((l) => l.name.toUpperCase() === profile.layer.toUpperCase());
    const actualPen = lay ? layerColorAci(lay) : profile.aci;
    if (lay && actualPen !== profile.aci && !profile.penFromLayer) {
      warnings.push(
        `Layer "${lay.name}" already exists with colour ${actualPen}: the engraving objects get pen ${profile.aci} themselves, the layer keeps colour ${actualPen}. If your CAM program reads the pen from the layer, choose pen ${actualPen} or another layer.`,
      );
    }
  }
  if (region.keptLookalikes > 0) {
    warnings.push(
      `${region.keptLookalikes} line(s) on layer "${profile.layer}" in this part look like old engraving but lack a Desk2D engraving mark, so they are kept. Check the After view and remove them in the drawing only if they are old engraving.`,
    );
  }
  if (!target && region.partCount > 1 && !input.manual) {
    warnings.push(`${region.partCount} closed parts found — text placed in ${input.entityIds?.length ? 'the selected' : 'the largest'} one.`);
  }

  let tooWide = false;
  const finish = (
    status: EngraveStatus,
    cx: number,
    cy: number,
    rotDeg: number,
    h: number,
    layout: BlockLayout,
    clearance: number,
  ): EngravePlan => {
    const rad = (rotDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const tf = (p: Point2D) => pt(cx + p.x * c - p.y * s, cy + p.x * s + p.y * c);
    let st = status;
    if ((st === 'ok' || st === 'scaled' || st === 'manual') && tooWide) st = 'no-fit';
    if (templateErrors.length) st = 'template-error';
    else if (bad.length) {
      warnings.push(`Font "${profile.font}" cannot draw: ${bad.join(' ')} — edit the text (these characters would be missing on the part).`);
      st = 'unsupported';
    }
    return {
      fileName: input.fileName,
      text,
      subText,
      status: st,
      fits: st === 'ok' || st === 'scaled' || st === 'manual',
      warnings,
      center: pt(cx, cy),
      rotationDeg: rotDeg,
      height: h,
      subHeight: h * profile.subLineRatio,
      box: blockCorners(cx, cy, layout.width / 2, layout.height / 2, rad),
      strokes: layout.strokes.map((st2) => st2.map(tf)),
      clearance,
      outer: region.outer,
      holeCount: region.holes.length,
      units,
      mainAnchor: tf(layout.mainAnchor),
      subAnchor: layout.subAnchor ? tf(layout.subAnchor) : null,
      removeIds: region.removeIds,
      conflictIds: region.conflictIds,
      conflictConfirmable: region.conflictConfirmable,
      marksConfirmed: region.marksConfirmed,
      marksByLayerName: region.marksByLayerName,
    };
  };

  const layoutAt = (h: number) => layoutBlock(text, subText, h, profile.subLineRatio, profile.font, profile.align, profile.output === 'text');
  /** Largest height ≤ h0 whose block respects the max width (never below the minimum). */
  const widthLimited = (h0: number): { h: number; layout: BlockLayout } => {
    let hh = h0;
    let lay = layoutAt(hh);
    if (lay.width > maxW) {
      hh = Math.max(minH, (hh * maxW) / lay.width);
      lay = layoutAt(hh);
    }
    tooWide = lay.width > maxW + 1e-9;
    return { h: hh, layout: lay };
  };
  const wideWarning = () => {
    if (tooWide) {
      warnings.push(
        `Text is wider than the max width ${fmtLen(maxW, units)} even at the minimum height ${fmtLen(minH, units)}. Shorten the text or raise the max width.`,
      );
    }
  };

  if (input.manual) {
    const { center, rotationDeg: rotDeg } = input.manual;
    const manualHeightValid =
      input.heightOverrideMm === undefined &&
      typeof input.manual.height === 'number' &&
      input.manual.height > 0 &&
      (input.manual.baseHeightMm === undefined || Math.abs(input.manual.baseHeightMm - profile.textHeightMm) < 1e-6);
    const startH = manualHeightValid ? Math.max(minH, Math.min(input.manual.height!, prefH)) : prefH;
    let { h, layout } = widthLimited(startH);
    wideWarning();
    const rad = (rotDeg * Math.PI) / 180;
    // A spot inside a ring that may be a cut-out or only a reference frame is checked as if it were a frame, but
    // never commits until the row confirms "only a frame" (then the ring is no longer ambiguous).
    const inFrame = region.ambiguous.find((a) => pointInRing(center.x, center.y, a.ring));
    const reg = inFrame ? withoutAmbiguous(region) : region;
    const inside = insideMaterial(reg, center.x, center.y);
    let clr = blockClearance(reg, center.x, center.y, layout.width / 2, layout.height / 2, rad, -Infinity);
    // Shrink at the fixed spot (never below the minimum height) until the margin is respected.
    for (let i = 0; inside && clr < margin - 1e-9 && h > minH + 1e-9 && i < 40; i++) {
      h = Math.max(minH, h * 0.88);
      layout = layoutAt(h);
      clr = blockClearance(reg, center.x, center.y, layout.width / 2, layout.height / 2, rad, -Infinity);
    }
    // The margin applies to every edge/hole/line, also when the drawing has no closed contour.
    const ok = inside && clr >= margin - 1e-9;
    if (!ok) {
      warnings.push(
        inside
          ? `Text at this spot is closer than the ${fmtLen(margin, units)} margin to an edge or hole, even at the minimum height ${fmtLen(minH, units)}.`
          : 'This spot is outside the part (or inside a hole).',
      );
    } else if (h < startH - 1e-9) {
      warnings.push(`Text shrunk from ${fmtLen(startH, units)} to ${fmtLen(h, units)} to keep the ${fmtLen(margin, units)} margin at this spot.`);
    }
    if (ok && inFrame) {
      warnings.push(
        `This spot is inside a closed shape on layer "${inFrame.layer}" that is treated as a cut-out. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details.`,
      );
      return {
        ...finish('no-fit', center.x, center.y, rotDeg, h, layout, clr),
        frameLayer: inFrame.layer, frameIds: inFrame.ids, framePolygon: inFrame.ring, frameSignature: inFrame.signature,
      };
    }
    return {
      ...finish(ok ? 'manual' : 'no-fit', center.x, center.y, rotDeg, h, layout, inside ? clr : -1),
      ...(inside ? {} : { outsidePart: true }),
    };
  }

  let { h, layout } = widthLimited(prefH);
  wideWarning();

  if (!region.outer) {
    warnings.push('No closed outer contour found — text placed at the drawing centre. Move it on the canvas or close the contour (JOIN / PEDIT).');
    const cx = (region.bbox.minX + region.bbox.maxX) / 2;
    const cy = (region.bbox.minY + region.bbox.maxY) / 2;
    const rot = typeof profile.rotation === 'number' ? profile.rotation : 0;
    return finish('no-contour', cx, cy, rot, h, layout, 0);
  }

  const rotations: number[] = [];
  if (typeof profile.rotation === 'number') rotations.push(profile.rotation);
  else {
    rotations.push(0);
    if (region.longEdgeDeg !== null) {
      const d = normalizeReadableDeg(region.longEdgeDeg);
      if (!rotations.some((r) => Math.abs(r - d) < 0.5)) rotations.push(d);
    }
    if (!rotations.some((r) => Math.abs(r - 90) < 0.5)) rotations.push(90);
  }

  const autoSearch = (reg: Region, h0: number, layout0: BlockLayout) => {
    if (maximise) {
      const probe = (height: number, layout: BlockLayout) => {
        const cand = searchPlacement(reg, layout.width / 2, layout.height / 2, rotations, margin, profile.placement);
        return cand && { cand, h: height, layout };
      };
      const full = probe(h0, layout0);
      if (full) return full;
      const unit = mmToDocUnits(doc, 0.01);
      let lo = Math.ceil(minH / unit - 1e-8), hi = Math.floor(h0 / unit + 1e-8);
      let best = null;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const height = mmToDocUnits(doc, mid / 100);
        const fit = probe(height, layoutAt(height));
        if (fit) { best = fit; lo = mid + 1; }
        else hi = mid - 1;
      }
      return best;
    }
    let hh = h0;
    let lay = layout0;
    for (let iter = 0; iter < 40; iter++) {
      const c = searchPlacement(reg, lay.width / 2, lay.height / 2, rotations, margin, profile.placement);
      if (c) return { cand: c, h: hh, layout: lay };
      if (hh <= minH + 1e-9) break;
      hh = Math.max(minH, hh * 0.88);
      lay = layoutAt(hh);
    }
    return null;
  };
  let found = autoSearch(region, h, layout);
  if (!found && region.ambiguous.length > 0) {
    // Nothing fits with the large ring(s) as cut-outs: they may be reference frames — try inside, and say so.
    // Never auto-saved: the row stays blocked until the user drags the text there (a manual spot) on purpose.
    const inner = autoSearch(withoutAmbiguous(region), h, layout);
    if (inner) {
      // The ring that actually holds the found spot (the smallest one when nested): that is the layer to confirm.
      const holding = region.ambiguous.filter((a) => pointInRing(inner.cand.x, inner.cand.y, a.ring));
      const inFrame = holding.reduce<(typeof holding)[number] | undefined>(
        (acc, a) => (!acc || Math.abs(ringArea(a.ring)) < Math.abs(ringArea(acc.ring)) ? a : acc),
        undefined,
      );
      const frame = inFrame ?? region.ambiguous[0];
      const fl = frame.layer;
      warnings.push(
        `Text only fits inside a closed shape on layer "${fl}" (large, or around the part's holes) — it is treated as a cut-out. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details.`,
      );
      return {
        ...finish('no-fit', inner.cand.x, inner.cand.y, inner.cand.rotDeg, inner.h, inner.layout, inner.cand.clearance),
        frameLayer: fl,
        frameIds: frame.ids,
        framePolygon: frame.ring,
        frameSignature: frame.signature,
      };
    }
  }
  if (found) {
    h = found.h;
    layout = found.layout;
    const cand = found.cand;
    {
      const scaled = h < prefH - 1e-9;
      if (scaled && !tooWide) {
        warnings.push(
          `Text shrunk from ${fmtLen(prefH, units)} to ${fmtLen(h, units)} to fit inside the part with a ${fmtLen(margin, units)} margin.`,
        );
      }
      return finish(scaled ? 'scaled' : 'ok', cand.x, cand.y, cand.rotDeg, h, layout, cand.clearance);
    }
  }
  if (!found) {
    h = minH;
    layout = layoutAt(h);
  }
  const lb = searchLeastBad(region, layout.width / 2, layout.height / 2, rotations, profile.placement, margin);
  warnings.push(
    `Text does not fit inside the part even at the minimum height ${fmtLen(minH, units)} with a ${fmtLen(margin, units)} margin. Shorten the text, lower the minimum height or margin, or click a free spot in the preview.`,
  );
  if (!lb) {
    return finish('no-fit', (region.bbox.minX + region.bbox.maxX) / 2, (region.bbox.minY + region.bbox.maxY) / 2, rotations[0], h, layout, -1);
  }
  return finish('no-fit', lb.x, lb.y, lb.rotDeg, h, layout, lb.clearance);
}

// ───────────────────────────────────────────── Apply ─────────────────────────────────────────────

export interface EngraveApplyResult {
  doc: CadDocument;
  /** IDs of the new engraving entities. */
  addedIds: string[];
  /** Number of old objects removed from the engraving layer. */
  removedCount: number;
}

function ensureLayer(layers: Layer[], profile: EngraveProfile): Layer[] {
  const hex = aciToHex(profile.aci);
  // An existing layer keeps its colour (each engraving entity carries its own pen), but it is turned on and thawed:
  // engraving on a hidden/frozen layer would not show and is skipped by many CAM programs (the plan warns about it).
  const idx = layers.findIndex((l) => l.name.toUpperCase() === profile.layer.toUpperCase());
  if (idx >= 0) {
    const l = layers[idx];
    if (l.visible && !l.frozen) return layers;
    const next = layers.slice();
    next[idx] = { ...l, visible: true, frozen: false };
    return next;
  }
  return [
    ...layers,
    {
      name: profile.layer,
      color: hex,
      colorAci: profile.aci,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Engraving (single-line text)',
    },
  ];
}

export function engraveTextStyleName(font: StrokeFontFamily): string {
  return `${ENGRAVE_STYLE_PREFIX}${font.toUpperCase()}`;
}

function engraveStyleMatches(s: TextStyle, font: StrokeFontFamily): boolean {
  return s.strokeFont === font && Math.abs((s.widthFactor ?? 1) - 1) < 1e-9 && Math.abs((s.obliqueDeg ?? 0) - (font === 'iso' ? 10.2 : 0)) < 1e-6 && !s.height;
}

/**
 * The text style the engraving uses: `ENGRAVE_<FONT>` with the metrics the preview used. A same-named style with
 * other metrics in the input file is left alone (other text may use it); the engraving gets `ENGRAVE_<FONT>_2`, … so
 * the saved text is never wider than the green "Fits" and no other text changes.
 */
function pickStyle(styles: TextStyle[] | undefined, font: StrokeFontFamily): { name: string; styles: TextStyle[] } {
  const list = styles ?? [];
  const base = engraveTextStyleName(font);
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}_${i}`;
    const s = list.find((x) => x.name.toUpperCase() === name);
    if (s && engraveStyleMatches(s, font)) return { name: s.name, styles: list };
    if (!s) {
      return {
        name,
        styles: [
          ...list,
          {
            name,
            fontFamily: 'sans',
            strokeFont: font,
            height: 0,
            widthFactor: 1,
            // The built-in ISO stroke font is slanted (skew 0.18 ≈ 10.2°); write the same slant so CAD shows it alike.
            obliqueDeg: font === 'iso' ? 10.2 : 0,
            bold: false,
            italic: false,
          },
        ],
      };
    }
  }
}

/** Add the planned engraving to a copy of `doc` (layer + stroke-font style created as needed). */
/**
 * The pen the engraving gets in `doc`: the colour of the existing engraving layer unless the user chose a pen
 * (graveringsramme-konflikt-01), else the profile pen (a new layer is created with it).
 */
export function engravePen(doc: Pick<CadDocument, 'layers'>, profile: EngraveProfile): number {
  return engraveColour(doc, profile).aci;
}

/**
 * Pen and screen colour of the engraving. Taken from the layer, both are the layer's own (a layer with the true
 * colour #22c55e and pen 3 gives the text #22c55e and pen 3), so a program that reads true colours sees one colour too.
 */
export function engraveColour(
  doc: Pick<CadDocument, 'layers'>,
  profile: EngraveProfile,
): { aci: number; color: string; trueColor: boolean } {
  const lay = profile.penFromLayer ? doc.layers.find((l) => l.name.toUpperCase() === profile.layer.toUpperCase()) : undefined;
  if (!lay) return { aci: profile.aci, color: aciToHex(profile.aci), trueColor: false };
  const aci = layerColorAci(lay);
  // The DXF keeps both the pen (62) and the layer's own true colour (420) when they differ.
  return { aci, color: lay.color, trueColor: lay.color.trim().toLowerCase() !== aciToHex(aci).toLowerCase() };
}

export function applyEngravePlan(doc: CadDocument, plan: EngravePlan, profile: EngraveProfile): EngraveApplyResult {
  if (!plan.fits) return { doc, addedIds: [], removedCount: 0 };
  const { aci: pen, color, trueColor } = engraveColour(doc, profile);
  const base = {
    layer: profile.layer,
    color,
    colorAci: pen,
    ...(trueColor ? { colorTrueColor: true as const } : {}),
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };
  // Only the old engraving of this part (planned in `removeIds`) is replaced; other parts keep theirs.
  const removeSet = profile.replaceExisting ? new Set(plan.removeIds) : new Set<string>();
  const removed = removeSet.size ? doc.entities.filter((e) => removeSet.has(e.id)) : [];
  const kept = removed.length ? doc.entities.filter((e) => !removeSet.has(e.id)) : doc.entities;
  const added: CadEntity[] = [];
  const style = profile.output === 'text' ? pickStyle(doc.textStyles, profile.font) : null;
  if (profile.output === 'polylines') {
    for (const s of plan.strokes) {
      if (s.length < 2) continue;
      const pl: PolylineEntity = {
        ...base,
        id: createId(),
        type: 'polyline',
        engravingStroke: true,
        vertices: s.map((p) => ({ x: p.x, y: p.y })),
        closed: false,
      };
      added.push(pl);
    }
  } else {
    const mk = (plan: EngravePlan, text: string, anchor: Point2D, height: number): TextEntity => {
      const rotation = (plan.rotationDeg * Math.PI) / 180;
      return {
        ...base,
        id: createId(),
        type: 'text',
        position: anchor,
        text,
        height,
        rotation,
        align: profile.align,
        styleName: style!.name,
      };
    };
    for (const part of plan.signs ?? [plan]) {
      if (part.text) added.push(mk(part, part.text, part.mainAnchor, part.height));
      if (part.subText && part.subAnchor) added.push(mk(part, part.subText, part.subAnchor, part.subHeight));
    }
  }
  const next: CadDocument = {
    ...doc,
    layers: ensureLayer(doc.layers, profile),
    textStyles: style ? style.styles : doc.textStyles,
    entities: [...kept, ...added],
    modifiedAt: new Date().toISOString(),
  };
  return { doc: next, addedIds: added.map((e) => e.id), removedCount: removed.length };
}

/** Output file name for a batch save: same name in a new folder (`suffix` empty) or `<base><suffix>.dxf`. */
export function engravedOutputFileName(fileName: string, suffix: string): string {
  const { base } = splitName(fileName);
  const safeSuffix = suffix.replace(/[<>:"/\\|?*]/g, '_');
  return `${base}${safeSuffix}.dxf`;
}
