/**
 * Quick Bar (Preview, `quick_band`): a row of icon buttons right below the Ribbon in three groups —
 * Recently used, Most used and Suggested next.
 *
 * Privacy: the history lives only in this app's own local storage on this computer. It holds canonical command
 * names from the list below and counts, nothing else (no coordinates, text, file or layer names, no times). It is
 * not usage statistics: usageAnalytics.ts never reads it, and turning statistics off does not touch it. Settings →
 * Clear history empties it at once.
 */
import type { PreferenceStorageLike } from './appPreferences';

export const QUICK_BAND_COMMAND = 'QUICKBAR';
export const QUICK_BAND_STORAGE_KEY = 'desk2d_quick_band_v1';
export const QUICK_BAND_VISIBLE_STORAGE_KEY = 'desk2d_quick_band_visible_v1';
export const QUICK_BAND_SUGGESTIONS_STORAGE_KEY = 'desk2d_quick_band_suggestions_v1';

/** Buttons per group. Recently used shows as many as fit (up to 10); the icons never shrink. */
export const QUICK_BAND_MOST_SLOTS = 8;
export const QUICK_BAND_NEXT_SLOTS = 4;
export const QUICK_BAND_RECENT_MAX = 10;
/** A command joins Most used from the user's own counts once it has been used this many times. */
export const QUICK_BAND_OWN_MIN = 5;
/** Suggested next follows the user's own habit after a command once it has been seen this many times. */
export const QUICK_BAND_FOLLOW_MIN = 3;
/** The counts are halved when they pass this sum, so the band follows the current work without storing times. */
const QUICK_BAND_HALVE_AT = 1000;

/**
 * Every command that can appear in the band, with the icon and label of its Ribbon button (the exact icon of the
 * Ribbon). Commands whose Ribbon button borrows another command's icon (Boundary uses Rectangle, Smart Dimension
 * uses Dim), or that shares its icon with a sibling (MText, Aligned and Create Block look like Text, Dim and Insert
 * Block), are left out, so two buttons in the band never look alike. quickBand.test.ts keeps this in step with
 * Ribbon.tsx and checks that every icon is drawn and unique.
 */
export const QUICK_BAND_BUTTONS: Readonly<Record<string, { readonly icon: string; readonly label: string }>> = {
  LINE: { icon: 'LINE', label: 'Line' },
  PLINE: { icon: 'PLINE', label: 'Pline' },
  CIRCLE: { icon: 'CIRCLE', label: 'Circle' },
  ARC: { icon: 'ARC', label: 'Arc' },
  RECTANG: { icon: 'RECTANG', label: 'Rect' },
  POLYGON: { icon: 'POLYGON', label: 'Polygon' },
  ELLIPSE: { icon: 'ELLIPSE', label: 'Ellipse' },
  SPLINE: { icon: 'SPLINE', label: 'Spline' },
  HATCH: { icon: 'HATCH', label: 'Hatch' },
  REVCLOUD: { icon: 'REVCLOUD', label: 'RevCloud' },
  TEXT: { icon: 'TEXT', label: 'Text' },
  MOVE: { icon: 'MOVE', label: 'Move' },
  COPY: { icon: 'COPY', label: 'Copy' },
  STRETCH: { icon: 'STRETCH', label: 'Stretch' },
  ROTATE: { icon: 'ROTATE', label: 'Rotate' },
  MIRROR: { icon: 'MIRROR', label: 'Mirror' },
  SCALE: { icon: 'SCALE', label: 'Scale' },
  TRIM: { icon: 'TRIM', label: 'Trim' },
  EXTEND: { icon: 'EXTEND', label: 'Extend' },
  OFFSET: { icon: 'OFFSET', label: 'Offset' },
  FILLET: { icon: 'FILLET', label: 'Fillet' },
  CHAMFER: { icon: 'CHAMFER', label: 'Chamfer' },
  ARRAY: { icon: 'ARRAY', label: 'Array' },
  JOIN: { icon: 'JOIN', label: 'Join' },
  EXPLODE: { icon: 'EXPLODE', label: 'Explode' },
  ERASE: { icon: 'ERASE', label: 'Erase' },
  MATCHPROP: { icon: 'MATCHPROP', label: 'Match' },
  DIMLINEAR: { icon: 'DIMLINEAR', label: 'Dim' },
  DIMANGULAR: { icon: 'DIMANGULAR', label: 'Angular' },
  DIMRADIUS: { icon: 'DIMRADIUS', label: 'Radius' },
  DIMDIAMETER: { icon: 'DIMDIAMETER', label: 'Diameter' },
  LEADER: { icon: 'LEADER', label: 'Leader' },
  DIST: { icon: 'DIST', label: 'Dist' },
  AREA: { icon: 'AREA', label: 'Area' },
  INSERT: { icon: 'INSERT', label: 'Insert Block' },
  WALLOPENING: { icon: 'WALLOPENING', label: 'Wall Opening' },
  ROOMTAG: { icon: 'ROOMTAG', label: 'Room Area Tag' },
  LASERCLEAN: { icon: 'LASERCLEAN', label: 'Laser Clean' },
  NEST: { icon: 'NEST', label: '2D Nesting' },
  SPLITPARTS: { icon: 'SPLITPARTS', label: 'Split Parts' },
  GEOMDOCTOR: { icon: 'GEOMDOCTOR', label: 'Geometry Doctor' },
  KERFCOMP: { icon: 'KERFCOMP', label: 'Kerf Offset' },
  DOGBONE: { icon: 'DOGBONE', label: 'Dog-bones' },
  CUTLIST: { icon: 'CUTLIST', label: 'Cut List' },
  GCODEOUT: { icon: 'GCODEOUT', label: 'CNC / CAM' },
  PLOT: { icon: 'PLOT', label: 'Plot PDF' },
};
export const QUICK_BAND_COMMANDS: readonly string[] = Object.keys(QUICK_BAND_BUTTONS);
const CANDIDATES: ReadonlySet<string> = new Set(QUICK_BAND_COMMANDS);

export function isQuickBandCommand(cmd: string): boolean {
  return CANDIDATES.has(cmd);
}

/** Most used before the user has counts of their own: the most used commands in Desk2D (insight hurtigbaand-01). */
export const QUICK_BAND_START_MOST_USED: readonly string[] = ['LINE', 'CIRCLE', 'DIMLINEAR', 'RECTANG', 'MOVE', 'TRIM', 'JOIN', 'OFFSET'];

/**
 * With objects selected, suggest the menu's standalone editing commands. Clipboard actions and
 * the four draw order options stay on the menu (CadCanvas.tsx).
 */
export const SELECTION_CONTEXT_COMMANDS: readonly string[] = ['MOVE', 'COPY', 'ROTATE', 'MIRROR', 'ERASE'];

export interface QuickBandHistory {
  readonly v: 1;
  /** How often each command was started. */
  readonly counts: Readonly<Record<string, number>>;
  /** Newest first, at most 10. */
  readonly recent: readonly string[];
  /** follow[a][b]: how often b was started right after a. */
  readonly follow: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly last: string | null;
}

export function emptyQuickBandHistory(): QuickBandHistory {
  return { v: 1, counts: {}, recent: [], follow: {}, last: null };
}

const cleanCount = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(1e6, Math.floor(n)) : 0);
function cleanCounts(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = cleanCount(v);
    if (CANDIDATES.has(k) && n > 0) out[k] = n;
  }
  return out;
}

/** Reads stored history; anything that is not a known command or a count is dropped. */
export function parseQuickBandHistory(text: string | null): QuickBandHistory {
  if (!text) return emptyQuickBandHistory();
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || raw.v !== 1) return emptyQuickBandHistory();
    const recent = Array.isArray(raw.recent)
      ? [...new Set(raw.recent.filter((c): c is string => typeof c === 'string' && CANDIDATES.has(c)))].slice(0, QUICK_BAND_RECENT_MAX)
      : [];
    const follow: Record<string, Record<string, number>> = {};
    if (raw.follow && typeof raw.follow === 'object') {
      for (const [a, row] of Object.entries(raw.follow as Record<string, unknown>)) {
        if (!CANDIDATES.has(a)) continue;
        const r = cleanCounts(row);
        if (Object.keys(r).length) follow[a] = r;
      }
    }
    const last = typeof raw.last === 'string' && CANDIDATES.has(raw.last) ? raw.last : null;
    return { v: 1, counts: cleanCounts(raw.counts), recent, follow, last };
  } catch {
    return emptyQuickBandHistory();
  }
}

const sum = (r: Readonly<Record<string, number>> | undefined): number => (r ? Object.values(r).reduce((a, b) => a + b, 0) : 0);
const halve = (r: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(r).map(([k, n]) => [k, Math.floor(n / 2)]).filter(([, n]) => (n as number) > 0));

/** The history after `cmd` was started. Commands that cannot appear in the band leave it unchanged. */
export function recordQuickBandCommand(h: QuickBandHistory, cmd: string): QuickBandHistory {
  const c = cmd.trim().toUpperCase();
  if (!CANDIDATES.has(c)) return h;
  let counts: Record<string, number> = { ...h.counts, [c]: (h.counts[c] ?? 0) + 1 };
  let follow: Record<string, Record<string, number>> = { ...h.follow };
  if (h.last) follow[h.last] = { ...(follow[h.last] ?? {}), [c]: ((follow[h.last] ?? {})[c] ?? 0) + 1 };
  if (sum(counts) > QUICK_BAND_HALVE_AT) {
    counts = halve(counts);
    follow = Object.fromEntries(Object.entries(follow).map(([k, r]) => [k, halve(r)]).filter(([, r]) => Object.keys(r).length));
  }
  return { v: 1, counts, recent: [c, ...h.recent.filter((x) => x !== c)].slice(0, QUICK_BAND_RECENT_MAX), follow, last: c };
}

/** Most used: the user's own commands used at least 5 times, filled up with the start list. */
export function quickBandMostUsed(h: QuickBandHistory, isVisible: (cmd: string) => boolean = () => true): string[] {
  const startRank = (c: string) => {
    const i = QUICK_BAND_START_MOST_USED.indexOf(c);
    return i < 0 ? QUICK_BAND_START_MOST_USED.length : i;
  };
  const own = Object.entries(h.counts)
    .filter(([c, n]) => n >= QUICK_BAND_OWN_MIN && isVisible(c))
    .sort((a, b) => b[1] - a[1] || startRank(a[0]) - startRank(b[0]) || a[0].localeCompare(b[0]))
    .map(([c]) => c);
  const out: string[] = [];
  for (const c of [...own, ...QUICK_BAND_START_MOST_USED]) {
    if (!out.includes(c) && isVisible(c)) out.push(c);
    if (out.length === QUICK_BAND_MOST_SLOTS) break;
  }
  return out;
}

export interface QuickBandContext {
  /** The last command started (from the band's own history). */
  readonly last: string | null;
  readonly selectionCount: number;
  /** A sheet (paper space) is active. */
  readonly paper: boolean;
}

/** Why the suggestions are what they are, for the tooltip and the screen reader. */
export type QuickBandReason =
  | { readonly kind: 'selection' }
  | { readonly kind: 'paper' }
  | { readonly kind: 'start' }
  | { readonly kind: 'after'; readonly cmd: string };

const DRAW = new Set(['LINE', 'PLINE', 'RECTANG', 'CIRCLE', 'ARC', 'POLYGON', 'ELLIPSE', 'SPLINE', 'REVCLOUD']);
const XFORM = new Set(['MOVE', 'COPY', 'ROTATE', 'MIRROR', 'SCALE', 'STRETCH', 'ARRAY']);
const DIMS = new Set(['DIMLINEAR', 'DIMANGULAR', 'DIMRADIUS', 'DIMDIAMETER', 'LEADER']);
const LASER = new Set(['LASERCLEAN', 'JOIN', 'EXPLODE', 'GEOMDOCTOR', 'KERFCOMP', 'DOGBONE']);
const FILL = ['OFFSET', 'TRIM', 'FILLET', 'MIRROR', 'ARRAY', 'HATCH', 'TEXT', 'JOIN', 'EXTEND', 'ROTATE', 'DIMANGULAR', 'SCALE', 'COPY', 'MOVE'];

/** The fixed rule: what usually follows, from the last command, a sheet, or a new drawing. */
export function quickBandRule(last: string | null, paper: boolean): readonly string[] {
  if (paper) return ['PLOT', 'TEXT', 'DIMLINEAR', 'LEADER'];
  if (!last) return ['LINE', 'RECTANG', 'CIRCLE', 'PLINE'];
  if (DRAW.has(last)) return ['OFFSET', 'TRIM', 'DIMLINEAR', 'FILLET'];
  if (last === 'OFFSET') return ['TRIM', 'EXTEND', 'FILLET', 'LINE'];
  if (last === 'TRIM' || last === 'EXTEND') return ['FILLET', 'OFFSET', 'JOIN', 'DIMLINEAR'];
  if (last === 'FILLET' || last === 'CHAMFER') return ['DIMLINEAR', 'TRIM', 'OFFSET', 'JOIN'];
  if (XFORM.has(last)) return ['COPY', 'ROTATE', 'MIRROR', 'DIMLINEAR', 'MOVE'];
  if (DIMS.has(last)) return ['DIMLINEAR', 'TEXT', 'LEADER', 'DIMANGULAR', 'DIMRADIUS'];
  if (last === 'HATCH') return ['DIMLINEAR', 'TEXT', 'LEADER', 'AREA'];
  if (last === 'TEXT') return ['DIMLINEAR', 'LEADER', 'MOVE', 'PLOT'];
  if (last === 'NEST' || last === 'SPLITPARTS') return ['NEST', 'GCODEOUT', 'CUTLIST', 'PLOT'];
  if (LASER.has(last)) return ['LASERCLEAN', 'JOIN', 'NEST', 'SPLITPARTS', 'GEOMDOCTOR'];
  if (last === 'INSERT') return ['MOVE', 'ROTATE', 'COPY', 'INSERT'];
  if (last === 'WALLOPENING' || last === 'ROOMTAG') return ['WALLOPENING', 'ROOMTAG', 'DIMLINEAR', 'HATCH'];
  if (last === 'DIST' || last === 'AREA') return ['DIST', 'AREA', 'DIMLINEAR', 'TEXT'];
  return ['OFFSET', 'TRIM', 'DIMLINEAR', 'MOVE'];
}

/**
 * Suggested next, best first: with a selection the right-click menu's list; otherwise the user's own habit after the
 * last command once it has been seen 3 times, else the fixed rule. The last command itself is never suggested
 * (Enter repeats it).
 */
export function quickBandSuggestions(h: QuickBandHistory, ctx: QuickBandContext): { list: string[]; reason: QuickBandReason } {
  if (ctx.selectionCount > 0) return { list: [...SELECTION_CONTEXT_COMMANDS], reason: { kind: 'selection' } };
  const last = ctx.last;
  const reason: QuickBandReason = ctx.paper ? { kind: 'paper' } : last ? { kind: 'after', cmd: last } : { kind: 'start' };
  const row = last ? h.follow[last] : undefined;
  const own = !ctx.paper && row && sum(row) >= QUICK_BAND_FOLLOW_MIN
    ? Object.entries(row).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c)
    : [];
  const list = [...new Set([...own, ...quickBandRule(last, ctx.paper), ...FILL])].filter((c) => c !== last && CANDIDATES.has(c));
  return { list, reason };
}

/**
 * Keeps a button in its slot while it is still among the new ones, and only fills the free slots, so buttons never
 * change places under the pointer.
 */
export function keepQuickBandSlots(prev: readonly string[], next: readonly string[], n: number): string[] {
  const top = next.slice(0, n);
  const out: (string | null)[] = Array.from({ length: Math.min(n, top.length) }, (_, i) => (top.includes(prev[i]) ? prev[i] : null));
  const rest = top.filter((c) => !out.includes(c));
  return out.map((c) => c ?? (rest.shift() as string));
}

export interface QuickBandLayout {
  readonly recent: readonly string[];
  readonly most: readonly string[];
  readonly next: readonly string[];
  /** Suggestions that already stand in Most used: those buttons are marked instead of shown twice. */
  readonly marked: readonly string[];
  readonly reason: QuickBandReason;
}

/**
 * What the band shows. Each command stands in one place only: Most used (kept as given) first, then Suggested next,
 * then Recently used with whatever is left.
 */
export function quickBandLayout(
  h: QuickBandHistory,
  ctx: QuickBandContext,
  opts: {
    readonly most: readonly string[];
    readonly suggestions: boolean;
    readonly prevNext?: readonly string[];
    readonly isVisible?: (cmd: string) => boolean;
  },
): QuickBandLayout {
  const visible = opts.isVisible ?? (() => true);
  const most = opts.most.filter(visible);
  const { list, reason } = quickBandSuggestions(h, ctx);
  const ranked = list.filter(visible);
  const next = opts.suggestions
    ? keepQuickBandSlots(opts.prevNext ?? [], ranked.filter((c) => !most.includes(c)), QUICK_BAND_NEXT_SLOTS)
    : [];
  const marked = opts.suggestions ? ranked.slice(0, QUICK_BAND_NEXT_SLOTS).filter((c) => most.includes(c)) : [];
  const recent = h.recent.filter((c) => visible(c) && !most.includes(c) && !next.includes(c));
  return { recent, most, next, marked, reason };
}

// ---- Local storage (only on this computer) ----

function storageOrDefault(storage?: PreferenceStorageLike | null): PreferenceStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Restricted storage (sandboxed iframe, Node tests)
  }
  return null;
}

function readFlag(key: string, fallback: boolean, storage?: PreferenceStorageLike | null): boolean {
  const store = storageOrDefault(storage);
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    return raw === null ? fallback : raw === '1';
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean, storage?: PreferenceStorageLike | null): void {
  const store = storageOrDefault(storage);
  try {
    store?.setItem(key, value ? '1' : '0');
  } catch {
    // Quota / privacy mode
  }
}

export function readQuickBandHistory(storage?: PreferenceStorageLike | null): QuickBandHistory {
  const store = storageOrDefault(storage);
  try {
    return parseQuickBandHistory(store ? store.getItem(QUICK_BAND_STORAGE_KEY) : null);
  } catch {
    return emptyQuickBandHistory();
  }
}

function writeQuickBandHistory(h: QuickBandHistory, storage?: PreferenceStorageLike | null): void {
  const store = storageOrDefault(storage);
  try {
    store?.setItem(QUICK_BAND_STORAGE_KEY, JSON.stringify(h));
  } catch {
    // Quota / privacy mode: the band then simply forgets.
  }
}

export interface QuickBandPrefs {
  /** The band is shown (when its Preview group is on). */
  readonly visible: boolean;
  readonly suggestions: boolean;
}

// One small store so the band, the Ribbon toggle and Settings always agree.
type Listener = () => void;
const listeners = new Set<Listener>();
let historyCache: QuickBandHistory | null = null;
let prefsCache: QuickBandPrefs | null = null;
/** Bumped by Clear history, so Most used is worked out again from the start list. */
let epoch = 0;
const emit = () => listeners.forEach((l) => l());

export function subscribeQuickBand(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function getQuickBandHistory(): QuickBandHistory {
  return (historyCache ??= readQuickBandHistory());
}
export function getQuickBandPrefs(): QuickBandPrefs {
  return (prefsCache ??= {
    visible: readFlag(QUICK_BAND_VISIBLE_STORAGE_KEY, true),
    suggestions: readFlag(QUICK_BAND_SUGGESTIONS_STORAGE_KEY, true),
  });
}
export function getQuickBandEpoch(): number {
  return epoch;
}

/** Notes a started command (called for every accepted command start while the band's group is on). */
export function noteQuickBandCommand(cmd: string): void {
  const prev = getQuickBandHistory();
  const next = recordQuickBandCommand(prev, cmd);
  if (next === prev) return;
  historyCache = next;
  writeQuickBandHistory(next);
  emit();
}

/** Settings → Clear history: empties the history at once; Most used returns to the start list. */
export function clearQuickBandHistory(): void {
  historyCache = emptyQuickBandHistory();
  const store = storageOrDefault();
  try {
    if (store?.removeItem) store.removeItem(QUICK_BAND_STORAGE_KEY);
    else store?.setItem(QUICK_BAND_STORAGE_KEY, JSON.stringify(emptyQuickBandHistory()));
  } catch {
    // ignore
  }
  epoch += 1;
  emit();
}

export function setQuickBandVisible(visible: boolean): void {
  writeFlag(QUICK_BAND_VISIBLE_STORAGE_KEY, visible);
  prefsCache = { ...getQuickBandPrefs(), visible };
  emit();
}

export function setQuickBandSuggestions(suggestions: boolean): void {
  writeFlag(QUICK_BAND_SUGGESTIONS_STORAGE_KEY, suggestions);
  prefsCache = { ...getQuickBandPrefs(), suggestions };
  emit();
}

/** Re-reads storage (another window changed it, or tests). */
export function reloadQuickBand(): void {
  historyCache = null;
  prefsCache = null;
  emit();
}
