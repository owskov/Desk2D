import { ALL_LINETYPES, getLayer, LINETYPE_DASHES } from './colors';
import type { CadDocument, CadEntity, CadUnit, DrawingSettings, Layer, LinetypeName } from './types';

// linjetype-skala-03: a drawing from DXF/DWG draws its linetypes with the file's own pattern lengths (LTYPE group 49,
// in drawing units: positive dash, negative gap, 0 dot). Desk2D still shows them under its built-in names; the name
// the file used (HIDDEN2, DASHEDX2 …) rides on the object or layer as `linetypeName`, so each keeps its own length.
// A Desk2D drawing ignores the table and keeps its fixed paper length (linetypeScale.ts).

type BuiltinLinetype = Exclude<LinetypeName, 'BYLAYER'>;

const EMPTY: readonly number[] = Object.freeze([]);
/** More elements than this is not a linetype a person drew (the format allows 12 per element group). */
const MAX_PATTERN_ELEMENTS = 64;

/** The Desk2D linetype a DXF or DWG linetype name is read as (the DXF and DWG readers use the same rule). */
export function mapDxfLinetype(raw?: string): LinetypeName {
  if (!raw) return 'BYLAYER';
  // A bound or Xref linetype (`X$0$HIDDEN2`, `x|HIDDEN2`) is the linetype after its Xref name (xbind-lagfarver-01):
  // an Xref named "center" must not make its HIDDEN2 a centre line.
  const full = raw.toUpperCase();
  const bound = full.lastIndexOf('$0$');
  const cut = Math.max(bound < 0 ? 0 : bound + 3, full.lastIndexOf('|') + 1);
  const u = cut > 0 && cut < full.length ? full.slice(cut) : full;
  if (u === 'BYLAYER') return 'BYLAYER';
  if (u === 'BYBLOCK') return 'BYBLOCK' as LinetypeName;
  if ((ALL_LINETYPES as string[]).includes(u)) return u as LinetypeName;
  // ISO 128 linetypes from the metric templates (ACAD_ISO02W100 … ACAD_ISO15W100, JIS/ISO variants).
  const iso = /ISO0?(\d{1,2})W\d+/.exec(u);
  if (iso) {
    const n = Number(iso[1]);
    if (n === 2 || n === 3) return 'DASHED';
    if (n === 4 || n === 8 || n === 10 || n === 11 || n === 12) return 'CENTER';
    if (n === 7) return 'DOT';
    if (n >= 5 && n <= 15) return 'PHANTOM';
  }
  // JIS Z 8312 (Japanese templates): 02 dashed, 08 chain (centre), 09 double chain (phantom).
  const jis = /JIS_0?(\d{1,2})/.exec(u);
  if (jis) {
    const n = Number(jis[1]);
    if (n === 2 || n === 3) return 'DASHED';
    if (n === 8) return 'CENTER';
    if (n === 9) return 'PHANTOM';
  }
  if (u.includes('DASHDOT') || u.includes('DOTDASH') || u.includes('DASH_DOT')) return 'DASHDOT';
  if (u.includes('CENTER') || u.includes('CENTRE')) return 'CENTER';
  if (u.startsWith('BORDER')) return 'BORDER';
  if (u.startsWith('DIVIDE')) return 'DIVIDE';
  if (u.includes('HIDDEN')) return 'HIDDEN';
  if (u.includes('DASH')) return 'DASHED';
  if (u.includes('DOT')) return 'DOT';
  if (u.includes('PHANTOM')) return 'PHANTOM';
  return 'CONTINUOUS';
}

const baseCache = new Map<string, LinetypeName>();

/** `mapDxfLinetype` for a stored file name (upper case), cached: it is asked for every object drawn. */
export function linetypeBase(name: string): LinetypeName {
  let b = baseCache.get(name);
  if (b === undefined) {
    b = mapDxfLinetype(name);
    if (baseCache.size < 4096) baseCache.set(name, b);
  }
  return b;
}

/**
 * A file's LTYPE elements (group 49) as Desk2D keeps them, or undefined when they cannot be a pattern: too many, not
 * finite, or nothing but zero. Kept as the file wrote them (signed), so a DXF/DWG save can write them back.
 */
export function cleanLinetypePattern(values: readonly number[] | undefined): number[] | undefined {
  if (!values || values.length === 0 || values.length > MAX_PATTERN_ELEMENTS) return undefined;
  let total = 0;
  for (const v of values) {
    if (!Number.isFinite(v) || Math.abs(v) > 1e9) return undefined;
    total += Math.abs(v);
  }
  return total > 1e-12 ? values.map((v) => (Object.is(v, -0) ? 0 : v)) : undefined;
}

/**
 * The file pattern as a dash array: dash, gap, dash, gap … starting with a dash and of even length (as canvas, PDF and
 * SVG expect). Neighbours of one kind are merged; a leading gap moves to the end, a trailing dash joins the first.
 * A single dash is a full line (empty array). A dot (0) stays 0: round caps draw it.
 */
export function normalizeLinetypePattern(signed: readonly number[]): number[] | undefined {
  const runs: number[] = [];
  const kinds: boolean[] = []; // true = dash
  for (const v of signed) {
    const dash = v >= 0;
    const len = Math.abs(v);
    if (kinds.length > 0 && kinds[kinds.length - 1] === dash) runs[runs.length - 1] += len;
    else {
      runs.push(len);
      kinds.push(dash);
    }
  }
  if (runs.length === 0) return undefined;
  if (!kinds[0]) {
    // Starts with a gap: rotate it behind the last element.
    const gap = runs.shift()!;
    kinds.shift();
    if (kinds.length > 0 && !kinds[kinds.length - 1]) runs[runs.length - 1] += gap;
    else {
      runs.push(gap);
      kinds.push(false);
    }
  }
  if (runs.length === 0) return undefined; // only gaps
  if (kinds[kinds.length - 1]) {
    // Ends with a dash: it runs on into the first dash.
    if (runs.length === 1) return [];
    runs[0] += runs.pop()!;
    kinds.pop();
  }
  let period = 0;
  for (const r of runs) period += r;
  return period > 1e-12 ? runs : undefined;
}

const normalizedCache = new WeakMap<readonly number[], readonly number[] | null>();

function normalizedOf(signed: readonly number[]): readonly number[] | undefined {
  let n = normalizedCache.get(signed);
  if (n === undefined) {
    n = normalizeLinetypePattern(signed) ?? null;
    normalizedCache.set(signed, n);
  }
  return n ?? undefined;
}

const fallbackCache = new Map<string, readonly number[]>();

/**
 * The pattern for a linetype the file gives no usable lengths for, as the standard linetype file of the drawing's
 * measurement system would: metric drawings take the built-in numbers as drawing units (like the ISO file, 12 / 6),
 * inch and foot drawings the same pattern ÷ 25.4 (like the imperial file, about 0.5 / 0.25).
 */
export function fallbackLinetypePattern(units: CadUnit, lt: BuiltinLinetype): readonly number[] {
  const builtin = Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, lt) ? LINETYPE_DASHES[lt] : EMPTY;
  const mm = units === 'in' || units === 'ft' ? 25.4 : 1;
  if (builtin.length === 0 || mm === 1) return builtin;
  const key = `${units}|${lt}`;
  let p = fallbackCache.get(key);
  if (!p) {
    p = builtin.map((v) => v / mm);
    fallbackCache.set(key, p);
  }
  return p;
}

/** True when the drawing's linetypes use file pattern lengths (a DXF/DWG drawing). */
export function usesFileLinetypePatterns(settings: Pick<DrawingSettings, 'linetypeUnits'>): boolean {
  return settings.linetypeUnits === 'drawing';
}

/**
 * The dash pattern, in pattern units (`linetypeUnitLength`), for built-in linetype `lt` drawn under the file's name
 * `name`. A Desk2D drawing gets the built-in pattern; a DXF/DWG drawing the file's own, else the built-in in mm.
 */
export function linetypeDashes(
  settings: Pick<DrawingSettings, 'linetypeUnits' | 'linetypePatterns' | 'units'>,
  lt: BuiltinLinetype,
  name?: string,
): readonly number[] {
  const builtin = Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, lt) ? LINETYPE_DASHES[lt] : EMPTY;
  if (builtin.length === 0 || settings.linetypeUnits !== 'drawing') return builtin;
  const table = settings.linetypePatterns;
  if (table) {
    if (name !== undefined && name !== lt && Object.prototype.hasOwnProperty.call(table, name) && linetypeBase(name) === lt) {
      const own = normalizedOf(table[name]);
      if (own) return own;
    }
    if (Object.prototype.hasOwnProperty.call(table, lt)) {
      const own = normalizedOf(table[lt]);
      if (own) return own;
    }
  }
  return fallbackLinetypePattern(settings.units, lt);
}

/** The file's own linetype name the object is drawn with (through ByLayer), when it has one. */
export function entityLinetypeName(entity: CadEntity, doc: Pick<CadDocument, 'layers'>, layer?: Layer): string | undefined {
  if (entity.linetype === 'BYLAYER') return (layer ?? getLayer(doc as CadDocument, entity.layer))?.linetypeName;
  return entity.linetypeName;
}

interface ResolvedLinetypes {
  table: DrawingSettings['linetypePatterns'];
  units: CadUnit;
  byLt: Record<string, readonly number[]>;
  byName: Map<string, { lt: LinetypeName; pattern: readonly number[] }>;
}

/** The drawing's patterns resolved once per settings object, so drawing an object costs two map lookups. */
const resolvedCache = new WeakMap<DrawingSettings, ResolvedLinetypes>();

function resolvedLinetypes(s: DrawingSettings): ResolvedLinetypes {
  const hit = resolvedCache.get(s);
  if (hit && hit.table === s.linetypePatterns && hit.units === s.units) return hit;
  const byLt: Record<string, readonly number[]> = Object.create(null);
  for (const lt of ALL_LINETYPES) byLt[lt] = linetypeDashes(s, lt);
  const byName = new Map<string, { lt: LinetypeName; pattern: readonly number[] }>();
  for (const name of Object.keys(s.linetypePatterns ?? {})) {
    const lt = linetypeBase(name);
    if (lt !== 'BYLAYER' && (lt as string) !== 'BYBLOCK') byName.set(name, { lt, pattern: linetypeDashes(s, lt as BuiltinLinetype, name) });
  }
  const out = { table: s.linetypePatterns, units: s.units, byLt, byName };
  resolvedCache.set(s, out);
  return out;
}

/** `linetypeDashes` for an object: Desk2D drawings skip the name lookup altogether. */
export function entityLinetypeDashes(
  entity: CadEntity,
  doc: Pick<CadDocument, 'layers' | 'settings'>,
  lt: BuiltinLinetype,
  layer?: Layer,
): readonly number[] {
  const s = doc.settings;
  if (s.linetypeUnits !== 'drawing') return Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, lt) ? LINETYPE_DASHES[lt] : EMPTY;
  const r = resolvedLinetypes(s);
  if (s.linetypePatterns) {
    const name = entity.linetype === 'BYLAYER' ? (layer ?? getLayer(doc as CadDocument, entity.layer))?.linetypeName : entity.linetypeName;
    if (name !== undefined) {
      const own = r.byName.get(name);
      if (own && own.lt === lt) return own.pattern;
    }
  }
  return r.byLt[lt] ?? EMPTY;
}

/** Pattern lookup bound to one drawing for a whole frame (the screen batcher): no per-object cache lookups. */
export type LinetypeDashesLookup = (entity: CadEntity, lt: BuiltinLinetype, layer: Layer | undefined) => readonly number[];

const builtinLookup: LinetypeDashesLookup = (_e, lt) => (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, lt) ? LINETYPE_DASHES[lt] : EMPTY);

export function linetypeDashesLookup(doc: Pick<CadDocument, 'layers' | 'settings'>): LinetypeDashesLookup {
  const s = doc.settings;
  if (s.linetypeUnits !== 'drawing') return builtinLookup;
  const { byLt, byName } = resolvedLinetypes(s);
  if (byName.size === 0) return (_e, lt) => byLt[lt] ?? EMPTY;
  return (e, lt, layer) => {
    const name = e.linetype === 'BYLAYER' ? (layer ?? getLayer(doc as CadDocument, e.layer))?.linetypeName : e.linetypeName;
    if (name !== undefined) {
      const own = byName.get(name);
      if (own !== undefined && own.lt === lt) return own.pattern;
    }
    return byLt[lt] ?? EMPTY;
  };
}

/**
 * The signed pattern a DXF/DWG save writes for linetype `name` (a built-in name or a file name in the table): the
 * file's own when the drawing has one, else the built-in (in mm, in the drawing's unit for a DXF/DWG drawing).
 */
export function exchangeLinetypePattern(settings: DrawingSettings, name: string): number[] {
  const table = settings.linetypeUnits === 'drawing' ? settings.linetypePatterns : undefined;
  if (table && Object.prototype.hasOwnProperty.call(table, name) && cleanLinetypePattern(table[name])) return [...table[name]];
  const lt = (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, name) ? name : linetypeBase(name)) as BuiltinLinetype;
  const p = settings.linetypeUnits === 'drawing' ? fallbackLinetypePattern(settings.units, lt) : LINETYPE_DASHES[lt] ?? EMPTY;
  return p.map((v, i) => (i % 2 === 0 ? v : -v));
}

/** File names (not built-in names) the drawing's table holds patterns for, in table order. */
export function extraLinetypeNames(settings: DrawingSettings): string[] {
  const table = settings.linetypeUnits === 'drawing' ? settings.linetypePatterns : undefined;
  if (!table) return [];
  return Object.keys(table).filter((n) => !Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, n) && n !== 'BYLAYER' && n !== 'BYBLOCK'
    && linetypeBase(n) !== 'CONTINUOUS' && cleanLinetypePattern(table[n]) !== undefined);
}

/** The name a DXF/DWG save writes for an object or layer: its file name when the table still holds it, else the built-in. */
export function exchangeLinetypeName(settings: DrawingSettings, lt: string, name: string | undefined): string {
  if (!name || name === lt || settings.linetypeUnits !== 'drawing') return lt;
  const table = settings.linetypePatterns;
  return table && Object.prototype.hasOwnProperty.call(table, name) && linetypeBase(name) === lt && cleanLinetypePattern(table[name]) ? name : lt;
}

// ── Copy between drawings ───────────────────────────────────────────────────────────────────────────────────────

/** History lines when pasted or attached dashes cannot keep their length (appHistoryText translates them). */
export const PASTE_LINETYPE_NOTE = "PASTE: Dashed lines follow this drawing's own linetype lengths, so they can look different from the copied drawing.";
export const XATTACH_LINETYPE_NOTE = "XATTACH: Dashed lines follow this drawing's own linetype lengths, so they can look different from the attached drawing.";

/** What a copy remembers about the linetypes of the drawing it came from. */
export interface ClipboardLinetypes {
  drawing: boolean;
  ltscale: number;
  units: CadUnit;
  patterns?: Record<string, number[]>;
}

export function clipboardLinetypesOf(settings: DrawingSettings): ClipboardLinetypes {
  return {
    drawing: settings.linetypeUnits === 'drawing',
    ltscale: Number.isFinite(settings.ltscale) && settings.ltscale > 0 ? settings.ltscale : 1,
    units: settings.units,
    ...(settings.linetypeUnits === 'drawing' && settings.linetypePatterns ? { patterns: settings.linetypePatterns } : {}),
  };
}

export interface PasteLinetypesPlan {
  /** Patterns to add to the target's table (already in the target's unit). */
  patterns?: Record<string, number[]>;
  /** Multiply the pasted objects' own linetype scale by this so the dash keeps its length (LTSCALE differs). */
  ltscaleFactor: number;
  /** `conflict`: a name already means another length here; `rule`: one drawing is a Desk2D drawing. */
  note?: 'conflict' | 'rule';
  /** `conflict` names: the source's own pattern (target unit), which the target names another length (xbind-lagfarver-01). */
  conflicts?: Record<string, number[]>;
}

/**
 * How pasted (or attached) objects keep their dash length in the target drawing, as far as its rule allows.
 * `names` are the linetype keys the objects use (built-in or file names); `unitFactor` the paste's unit scale.
 */
export function planPasteLinetypes(
  source: ClipboardLinetypes | undefined,
  target: DrawingSettings,
  unitFactor: number,
  names: readonly string[],
): PasteLinetypesPlan {
  const dashed = names.filter((n) => n !== 'CONTINUOUS' && n !== 'BYLAYER' && n !== 'BYBLOCK' && linetypeBase(n) !== 'CONTINUOUS');
  if (!source || dashed.length === 0) return { ltscaleFactor: 1 };
  const targetDrawing = target.linetypeUnits === 'drawing';
  if (source.drawing !== targetDrawing) return { ltscaleFactor: 1, note: 'rule' };
  const tLts = Number.isFinite(target.ltscale) && target.ltscale > 0 ? target.ltscale : 1;
  const ltscaleFactor = source.ltscale / tLts;
  const factor = Number.isFinite(unitFactor) && unitFactor > 0 ? unitFactor : 1;
  // Paper lengths never take the unit factor. Compensate only for a different global scale during conversion.
  if (!targetDrawing) return { ltscaleFactor: factor === 1 || source.units === target.units ? 1 : ltscaleFactor };
  const srcSettings = { linetypeUnits: 'drawing' as const, linetypePatterns: source.patterns, units: source.units };
  const tgtTable = target.linetypePatterns ?? {};
  let patterns: Record<string, number[]> | undefined;
  let note: PasteLinetypesPlan['note'];
  let conflicts: Record<string, number[]> | undefined;
  for (const name of new Set(dashed)) {
    const lt = (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, name) ? name : linetypeBase(name)) as BuiltinLinetype;
    const own = source.patterns && Object.prototype.hasOwnProperty.call(source.patterns, name) ? cleanLinetypePattern(source.patterns[name]) : undefined;
    const want = (own ?? exchangeLinetypePattern(srcSettings as DrawingSettings, name)).map((v) => v * factor);
    const have = Object.prototype.hasOwnProperty.call(tgtTable, name) ? cleanLinetypePattern(tgtTable[name]) : undefined;
    if (have) {
      if (!samePattern(have, want)) {
        note = 'conflict';
        (conflicts ??= {})[name] = want;
      }
      continue;
    }
    if (!own && name === lt) {
      // Both sides fall back to the built-in pattern in their own unit: the same real length.
      const tgtFallback = exchangeLinetypePattern({ ...target, linetypePatterns: undefined }, lt);
      if (samePattern(tgtFallback, want)) continue;
    }
    (patterns ??= {})[name] = want;
  }
  return { ltscaleFactor, ...(patterns ? { patterns } : {}), ...(note ? { note } : {}), ...(conflicts ? { conflicts } : {}) };
}

function samePattern(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-6 * Math.max(1, Math.abs(a[i]), Math.abs(b[i]))) return false;
  return true;
}

/** The linetype keys objects and their layers use: file names where they have one, else built-in names. */
export function collectLinetypeKeys(
  entities: readonly CadEntity[],
  layers: readonly Layer[],
  blocks: Readonly<Record<string, { entities?: readonly CadEntity[] }>> = {},
): string[] {
  const out = new Set<string>();
  const layerMap = new Map(layers.map((l) => [l.name.toLowerCase(), l]));
  const visit = (list: readonly CadEntity[] | undefined) => {
    for (const e of list ?? []) {
      if (e.linetype === 'BYLAYER') {
        const l = layerMap.get(e.layer.toLowerCase());
        if (l) out.add(l.linetypeName ?? l.linetype);
      } else if ((e.linetype as string) !== 'BYBLOCK') out.add(e.linetypeName ?? e.linetype);
      if (e.type === 'xref') visit(e.entities);
    }
  };
  visit(entities);
  for (const b of Object.values(blocks)) visit(b.entities);
  return [...out];
}
