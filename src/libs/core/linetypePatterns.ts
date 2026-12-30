import { ALL_LINETYPES, getLayer, LINETYPE_DASHES } from './colors';
import type { CadDocument, CadEntity, CadUnit, DrawingSettings, Layer, LinetypeDefinition, LinetypeName } from './types';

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

/**
 * The file's own linetype name (upper case) to keep beside the built-in it is read as, when they differ. A name that
 * says nothing (read as CONTINUOUS) is kept too; `settleFileLinetypes` keeps it only when the file defines it.
 */
export function fileLinetypeNameOf(raw: string | undefined, mapped: LinetypeName): { linetypeName?: string } {
  if (!raw || mapped === 'BYLAYER' || (mapped as string) === 'BYBLOCK') return {};
  const u = raw.trim().toUpperCase();
  return u && u !== mapped && u !== 'CONTINUOUS' ? { linetypeName: u } : {};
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
 * The built-in linetype a simple pattern (signed: + dash, − gap, 0 dot) looks most like, for a file linetype whose
 * name says nothing (`FENCE`, `GRENZE`): Desk2D draws it with the file's own pattern under that name, and it shows
 * as that built-in in the lists. Only dots: DOT; dashes only: DASHED; two dots or more per dash: DIVIDE; else
 * DASHDOT. A pattern without a gap is CONTINUOUS.
 */
export function classifyLinetypePattern(signed: readonly number[]): BuiltinLinetype {
  const runs = normalizeLinetypePattern(signed);
  if (!runs || runs.length === 0) return 'CONTINUOUS';
  let dashes = 0;
  let dots = 0;
  for (let i = 0; i < runs.length; i += 2) {
    if (runs[i] > 1e-9) dashes++;
    else dots++;
  }
  if (dashes === 0) return 'DOT';
  if (dots === 0) return 'DASHED';
  return dots >= 2 * dashes ? 'DIVIDE' : 'DASHDOT';
}

const classifyCache = new WeakMap<readonly number[], BuiltinLinetype>();

type LinetypeTables = Pick<DrawingSettings, 'linetypeUnits' | 'linetypePatterns' | 'linetypeDefinitions'>;

/** True for a file linetype with text or shapes (LTYPE group 74 not 0). */
export function isComplexLinetype(settings: Pick<DrawingSettings, 'linetypeDefinitions'>, name: string): boolean {
  const defs = settings.linetypeDefinitions;
  return !!defs && Object.prototype.hasOwnProperty.call(defs, name) && !!defs[name].complex;
}

/** True for a complex file linetype whose definition the drawing keeps as the file wrote it (from a DXF). */
export function isKeptComplexLinetype(settings: Pick<DrawingSettings, 'linetypeDefinitions'>, name: string): boolean {
  return isComplexLinetype(settings, name) && (settings.linetypeDefinitions![name].complex!.pairs?.length ?? 0) > 0;
}

/**
 * The built-in a linetype name is drawn as in this drawing: `linetypeBase`, but a simple file linetype whose name says
 * nothing gets the built-in its own pattern looks like (`classifyLinetypePattern`), so it is drawn and saved with that
 * pattern. Two drawings can give one name two patterns; each decides by its own (linjetyper-bevares-01).
 */
export function linetypeBaseIn(settings: LinetypeTables, name: string): LinetypeName {
  const b = linetypeBase(name);
  if (b !== 'CONTINUOUS' || name === 'CONTINUOUS' || settings.linetypeUnits !== 'drawing') return b;
  const table = settings.linetypePatterns;
  if (!table || !Object.prototype.hasOwnProperty.call(table, name) || isComplexLinetype(settings, name)) return b;
  const pattern = table[name];
  let c = classifyCache.get(pattern);
  if (c === undefined) {
    c = cleanLinetypePattern(pattern) ? classifyLinetypePattern(pattern) : 'CONTINUOUS';
    classifyCache.set(pattern, c);
  }
  return c;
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
  settings: Pick<DrawingSettings, 'linetypeUnits' | 'linetypePatterns' | 'linetypeDefinitions' | 'units'>,
  lt: BuiltinLinetype,
  name?: string,
): readonly number[] {
  const builtin = Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, lt) ? LINETYPE_DASHES[lt] : EMPTY;
  if (builtin.length === 0 || settings.linetypeUnits !== 'drawing') return builtin;
  const table = settings.linetypePatterns;
  if (table) {
    if (name !== undefined && name !== lt && Object.prototype.hasOwnProperty.call(table, name) && linetypeBaseIn(settings, name) === lt) {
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
  defs: DrawingSettings['linetypeDefinitions'];
  units: CadUnit;
  byLt: Record<string, readonly number[]>;
  byName: Map<string, { lt: LinetypeName; pattern: readonly number[] }>;
}

/** The drawing's patterns resolved once per settings object, so drawing an object costs two map lookups. */
const resolvedCache = new WeakMap<DrawingSettings, ResolvedLinetypes>();

function resolvedLinetypes(s: DrawingSettings): ResolvedLinetypes {
  const hit = resolvedCache.get(s);
  if (hit && hit.table === s.linetypePatterns && hit.defs === s.linetypeDefinitions && hit.units === s.units) return hit;
  const byLt: Record<string, readonly number[]> = Object.create(null);
  for (const lt of ALL_LINETYPES) byLt[lt] = linetypeDashes(s, lt);
  const byName = new Map<string, { lt: LinetypeName; pattern: readonly number[] }>();
  for (const name of Object.keys(s.linetypePatterns ?? {})) {
    const lt = linetypeBaseIn(s, name);
    if (lt !== 'BYLAYER' && (lt as string) !== 'BYBLOCK') byName.set(name, { lt, pattern: linetypeDashes(s, lt as BuiltinLinetype, name) });
  }
  const out = { table: s.linetypePatterns, defs: s.linetypeDefinitions, units: s.units, byLt, byName };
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
  const lt = (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, name) ? name : linetypeBaseIn(settings, name)) as BuiltinLinetype;
  const p = settings.linetypeUnits === 'drawing' ? fallbackLinetypePattern(settings.units, lt) : LINETYPE_DASHES[lt] ?? EMPTY;
  return p.map((v, i) => (i % 2 === 0 ? v : -v));
}

/** What a save can write: `complex: false` for a format that cannot keep a linetype with text or shapes (DWG). */
export interface LinetypeWriteOptions {
  complex?: boolean;
}

/**
 * True when a save writes file linetype `name` as it is: the drawing holds its pattern, and it is not a linetype with
 * text or shapes the format (or the reader) cannot keep. A complex one that is not kept is written as before: under
 * its name with its dashes when the name says which built-in it is, else as the built-in.
 */
export function writesOwnLinetype(settings: DrawingSettings, name: string, opts?: LinetypeWriteOptions): boolean {
  const table = settings.linetypePatterns;
  const own = !!table && Object.prototype.hasOwnProperty.call(table, name) && cleanLinetypePattern(table[name]) !== undefined;
  if (!isComplexLinetype(settings, name)) return own;
  if (opts?.complex !== false && isKeptComplexLinetype(settings, name)) return true;
  return own && linetypeBase(name) !== 'CONTINUOUS';
}

/** File names (not built-in names) a DXF/DWG save writes with their own definition, in table order. */
export function extraLinetypeNames(settings: DrawingSettings, opts?: LinetypeWriteOptions): string[] {
  if (settings.linetypeUnits !== 'drawing') return [];
  const names = new Set([...Object.keys(settings.linetypePatterns ?? {}), ...Object.keys(settings.linetypeDefinitions ?? {})]);
  return [...names].filter((n) => !Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, n) && n !== 'BYLAYER' && n !== 'BYBLOCK'
    && writesOwnLinetype(settings, n, opts));
}

/** The name a DXF/DWG save writes for an object or layer: its file name when the table still holds it, else the built-in. */
export function exchangeLinetypeName(settings: DrawingSettings, lt: string, name: string | undefined, opts?: LinetypeWriteOptions): string {
  if (!name || name === lt || settings.linetypeUnits !== 'drawing') return lt;
  return linetypeBaseIn(settings, name) === lt && writesOwnLinetype(settings, name, opts) ? name : lt;
}

/**
 * The kept linetypes with text or shapes that layers or objects use, as the file spelled them (linjetyper-bevares-01):
 * what a DWG save writes without the text or shapes.
 */
export function complexLinetypesInUse(doc: Pick<CadDocument, 'layers' | 'entities' | 'blocks' | 'layouts' | 'settings'>): string[] {
  const s = doc.settings;
  if (s.linetypeUnits !== 'drawing' || !s.linetypeDefinitions) return [];
  const used = new Set<string>();
  const note = (name: string | undefined) => {
    if (name && isKeptComplexLinetype(s, name)) used.add(name);
  };
  const walk = (list: readonly CadEntity[] | undefined) => {
    for (const e of list ?? []) note(e.linetypeName);
  };
  for (const l of doc.layers) note(l.linetypeName);
  walk(doc.entities);
  for (const b of Object.values(doc.blocks ?? {})) walk(b.entities);
  for (const layout of doc.layouts ?? []) walk(layout.paperEntities);
  return [...used].map((n) => s.linetypeDefinitions![n].name ?? n);
}

/** The file's definition of linetype `name` (spelling, description, complex elements), when it has one. */
export function linetypeDefinitionOf(settings: Pick<DrawingSettings, 'linetypeUnits' | 'linetypeDefinitions'>, name: string): LinetypeDefinition | undefined {
  const defs = settings.linetypeUnits === 'drawing' ? settings.linetypeDefinitions : undefined;
  return defs && Object.prototype.hasOwnProperty.call(defs, name) ? defs[name] : undefined;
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
  /** The source's `linetypeDefinitions` (linjetyper-bevares-01). */
  definitions?: Record<string, LinetypeDefinition>;
}

export function clipboardLinetypesOf(settings: DrawingSettings): ClipboardLinetypes {
  const drawing = settings.linetypeUnits === 'drawing';
  return {
    drawing,
    ltscale: Number.isFinite(settings.ltscale) && settings.ltscale > 0 ? settings.ltscale : 1,
    units: settings.units,
    ...(drawing && settings.linetypePatterns ? { patterns: settings.linetypePatterns } : {}),
    ...(drawing && settings.linetypeDefinitions ? { definitions: settings.linetypeDefinitions } : {}),
  };
}

/** LTYPE groups that are lengths in drawing units: total (40), element (49), scale (46) and offsets (44, 45). */
const LENGTH_CODES = new Set([40, 49, 46, 44, 45]);

/** A definition with its lengths multiplied by `factor` (a copy or unit change), or itself for factor 1. */
export function scaleLinetypeDefinition(def: LinetypeDefinition, factor: number): LinetypeDefinition {
  const pairs = def.complex?.pairs;
  if (!pairs || !(Number.isFinite(factor) && factor > 0) || factor === 1) return def;
  return {
    ...def,
    complex: {
      ...def.complex,
      pairs: pairs.map(([c, v]): [number, string] => {
        if (!LENGTH_CODES.has(c)) return [c, v];
        const n = Number(v);
        return Number.isFinite(n) ? [c, String(n * factor)] : [c, v];
      }),
    },
  };
}

/**
 * What a complex definition means: its elements, and per style its name (a save points to the drawing's own style of
 * that name) or, for a shape file, its record. Equal for a file and the same file saved again.
 */
export function linetypeDefinitionKey(def: LinetypeDefinition | undefined): string {
  const c = def?.complex;
  if (!c) return 'null';
  return JSON.stringify({ pairs: c.pairs ?? null, styles: (c.styles ?? []).map((s) => (s.name.trim() ? s.name.trim().toUpperCase() : s.pairs)) });
}

function sameDefinition(a: LinetypeDefinition | undefined, b: LinetypeDefinition | undefined): boolean {
  return linetypeDefinitionKey(a) === linetypeDefinitionKey(b);
}

/** The tables of a drawing with copied linetypes added; the drawing's own names win (see `planPasteLinetypes`). */
export function withPastedLinetypes(settings: DrawingSettings, plan: Pick<PasteLinetypesPlan, 'patterns' | 'definitions'>): DrawingSettings {
  if (!plan.patterns && !plan.definitions) return settings;
  return {
    ...settings,
    ...(plan.patterns ? { linetypePatterns: { ...plan.patterns, ...settings.linetypePatterns } } : {}),
    ...(plan.definitions ? { linetypeDefinitions: { ...plan.definitions, ...settings.linetypeDefinitions } } : {}),
  };
}

export interface PasteLinetypesPlan {
  /** Patterns to add to the target's table (already in the target's unit). */
  patterns?: Record<string, number[]>;
  /** Definitions to add to the target's `linetypeDefinitions` (already in the target's unit). */
  definitions?: Record<string, LinetypeDefinition>;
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
  // A file name the source defines counts too, also when its name says nothing (`FENCE`) or it has text or shapes.
  const has = (o: object | undefined, n: string) => !!o && Object.prototype.hasOwnProperty.call(o, n);
  const dashed = names.filter((n) => n !== 'CONTINUOUS' && n !== 'BYLAYER' && n !== 'BYBLOCK'
    && (linetypeBase(n) !== 'CONTINUOUS' || has(source?.patterns, n) || has(source?.definitions, n)));
  if (!source || dashed.length === 0) return { ltscaleFactor: 1 };
  const targetDrawing = target.linetypeUnits === 'drawing';
  if (source.drawing !== targetDrawing) return { ltscaleFactor: 1, note: 'rule' };
  const tLts = Number.isFinite(target.ltscale) && target.ltscale > 0 ? target.ltscale : 1;
  const ltscaleFactor = source.ltscale / tLts;
  const factor = Number.isFinite(unitFactor) && unitFactor > 0 ? unitFactor : 1;
  // Paper lengths never take the unit factor. Compensate only for a different global scale during conversion.
  if (!targetDrawing) return { ltscaleFactor: factor === 1 || source.units === target.units ? 1 : ltscaleFactor };
  const srcSettings = { linetypeUnits: 'drawing' as const, linetypePatterns: source.patterns, linetypeDefinitions: source.definitions, units: source.units };
  const tgtTable = target.linetypePatterns ?? {};
  const tgtDefs = target.linetypeDefinitions;
  let patterns: Record<string, number[]> | undefined;
  let definitions: Record<string, LinetypeDefinition> | undefined;
  let note: PasteLinetypesPlan['note'];
  let conflicts: Record<string, number[]> | undefined;
  for (const name of new Set(dashed)) {
    const lt = (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, name) ? name : linetypeBaseIn(srcSettings, name)) as BuiltinLinetype;
    const own = source.patterns && Object.prototype.hasOwnProperty.call(source.patterns, name) ? cleanLinetypePattern(source.patterns[name]) : undefined;
    const want = (own ?? exchangeLinetypePattern(srcSettings as DrawingSettings, name)).map((v) => v * factor);
    const have = Object.prototype.hasOwnProperty.call(tgtTable, name) ? cleanLinetypePattern(tgtTable[name]) : undefined;
    const srcDef = has(source.definitions, name) ? scaleLinetypeDefinition(source.definitions![name], factor) : undefined;
    if (have || has(tgtDefs, name)) {
      // The name means something here already: the drawing's own wins, and a different one is said, never mixed.
      if ((have && !samePattern(have, want)) || !sameDefinition(srcDef, has(tgtDefs, name) ? tgtDefs![name] : undefined)) {
        note = 'conflict';
        (conflicts ??= {})[name] = want;
      }
      continue;
    }
    if (srcDef) (definitions ??= {})[name] = srcDef;
    if (!own && name === lt) {
      // Both sides fall back to the built-in pattern in their own unit: the same real length.
      const tgtFallback = exchangeLinetypePattern({ ...target, linetypePatterns: undefined }, lt);
      if (samePattern(tgtFallback, want)) continue;
    }
    (patterns ??= {})[name] = want;
  }
  return {
    ltscaleFactor,
    ...(patterns ? { patterns } : {}),
    ...(definitions ? { definitions } : {}),
    ...(note ? { note } : {}),
    ...(conflicts ? { conflicts } : {}),
  };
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
