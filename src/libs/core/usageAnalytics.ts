/**
 * Anonymous, ID-free daily usage pattern & feature summary collector (extends Model 2A).
 *
 * Privacy Guarantees:
 * - Zero cookies, zero user/device/session IDs, zero IP storage, zero geolocation,
 *   zero drawing content, zero filenames/paths, zero free-text search queries, zero per-action timestamps.
 * - Strictly allowlisted keys only (feature groups, canonical commands, file format enums,
 *   F1 Help article IDs, studio workflow IDs, friction/error enums, input surfaces, and
 *   coarse environment buckets).
 * - Controlled by the single Model 2A toggle (`readUsageCounterEnabled()`):
 *   turning it OFF immediately stops all recording, clears in-memory buffers, cancels
 *   timers, and wipes all local summary storage keys (including under exclusive Web Lock).
 * - Automatically skips loopback (`127.0.0.1` / `localhost`), `file:`, `desktop-loopback`,
 *   self-hosted web origins, and automated test browsers (`navigator.webdriver`) unless
 *   explicitly enabled in unit tests (`allowLoopback: true`).
 * - Aggregates locally and emits compact daily summaries (prior completed UTC day on boot/
 *   rollover, plus cooldown-gated optimistic `keepalive` delta on tab hide / page exit) so
 *   both active user-day reach and usage volume stay exact without any user identifier.
 */
import { progress } from './progressMetrics';
import {
  PreferenceStorageLike,
  readUsageCounterEnabled,
} from './appPreferences';
import { COMMAND_CATALOG } from './commands';
import { FEATURE_REGISTRY, getFeatureForCommand } from './featureRegistry';
import { HELP_ARTICLES } from './helpContent';
import { AppLanguage, normalizeAppLanguage, readAppLanguage } from './i18n';
import {
  detectTelemetryOs,
  formatUtcDayKey,
  normalizeTelemetryOs,
  normalizeTelemetryRuntime,
  resolveUpdateTelemetryEndpoint,
  sanitizeTelemetrySemver,
  shouldSkipTelemetryEnvironment,
  UpdateTelemetryEnvironmentOptions,
  UpdateTelemetryOs,
  UpdateTelemetryRuntime,
} from './updateTelemetry';

export const USAGE_SUMMARY_STORAGE_KEY = 'desk2d_usage_summary_v1';
export const USAGE_SUMMARY_INFLIGHT_STORAGE_KEY = 'desk2d_usage_summary_inflight_v1';
export const USAGE_SUMMARY_MUTEX_X_KEY = 'desk2d_usage_summary_mx_v1';
export const USAGE_SUMMARY_MUTEX_Y_KEY = 'desk2d_usage_summary_my_v1';
export const USAGE_SUMMARY_SPILL_PREFIX = 'desk2d_usage_spill_v1_';
export const USAGE_SUMMARY_LOG_PREFIX = 'desk2d_usage_log_v1_';
export const USAGE_SUMMARY_ACK_PREFIX = 'desk2d_usage_ack_v1_';

export type UsageSummaryEvent = 'app_usage_summary';
export type UsageInputSource = 'ribbon' | 'cli' | 'shortcut' | 'help' | 'menu';
export type UsageOpenFileFormat =
  | 'dwg'
  | 'dxf'
  | 'f2d'
  | 'dwt'
  | 'f2dt'
  | 'svg'
  | 'pdf'
  | 'ai'
  | 'image'
  | 'csv'
  | 'other';
export type UsageExportFileFormat =
  | 'dwg'
  | 'dxf'
  | 'f2d'
  | 'dwt'
  | 'svg'
  | 'pdf'
  | 'png'
  | 'gcode'
  | 'zip'
  | 'csv'
  | 'html'
  | 'other';
export type UsageWorkflowId =
  | 'nesting'
  | 'camStudio'
  | 'laserClean'
  | 'engrave'
  | 'splitParts'
  | 'v4Studio'
  | 'v5Studio'
  | 'plot'
  | 'batchExport'
  | 'package'
  | 'compare'
  | 'extract'
  | 'block'
  | 'insert'
  | 'superhatch'
  | 'table'
  | 'find'
  | 'views'
  | 'palettes'
  | 'scripting'
  | 'aiLaser';
export type UsageFrictionKey =
  | 'import_failed_dwg'
  | 'import_failed_dxf'
  | 'import_failed_svg'
  | 'import_failed_pdf'
  | 'import_failed_other'
  | 'import_unsupported_type'
  | 'cli_unknown_cmd'
  | 'command_rejected';
/**
 * Academy Mode counters (F-061): Academy turned on, the view the user chose, the panel popping out by itself or
 * opened by a click, Play on a film, and a film that could not get its own window (opened the usual way).
 */
export type UsageAcademyKey = 'on' | 'dynamic' | 'always' | 'manual' | 'popout' | 'open' | 'play' | 'fallback';
export type UsageEntitySizeBucket = 'empty' | 'xs' | 's' | 'm' | 'l' | 'xl';
export type UsageUnitsCode = 'mm' | 'cm' | 'm' | 'in' | 'ft';
export type UsageThemeCode = 'dark' | 'light';
export type UsageFlushMode = 'rollover' | 'background' | 'exit';

export interface UsageCountMaps {
  g: Record<string, number>;
  c: Record<string, number>;
  of: Record<string, number>;
  ef: Record<string, number>;
  h: Record<string, number>;
  so: Record<string, number>;
  sd: Record<string, number>;
  se: Record<string, number>;
  in: Record<string, number>;
  ac: Record<string, number>;
}

export interface UsageContextSnapshot {
  preview: boolean;
  theme: UsageThemeCode;
  units: UsageUnitsCode;
  size: UsageEntitySizeBucket;
  sample: number;
}

export interface StoredUsageDayBucket {
  day: string;
  sentAny: boolean;
  /** True once at least one summary (initial or continuation) for `day` received a 2xx ack. */
  confirmedSentAny?: boolean;
  /** True once a base (`cont: false`) summary for `day` received a confirmed 2xx ack. */
  baseDayConfirmed?: boolean;
  reached: string[];
  counts: UsageCountMaps;
  ctx: UsageContextSnapshot;
}

export interface StoredUsageDoneDayMarker {
  sentAny: boolean;
  baseDayConfirmed: boolean;
  reached: string[];
}

export interface StoredUsageSummaryEnvelope {
  v: 1;
  rev?: number;
  current?: StoredUsageDayBucket;
  /** Oldest completed/unsent prior UTC day (head of the bounded multi-day queue). */
  prior?: StoredUsageDayBucket;
  /** Additional unsent prior UTC days sorted oldest-first (total prior retention bounded to 14 days). */
  priorQueue?: StoredUsageDayBucket[];
  /** Compact 14-day accounting tombstones so late deltas after drain stay `cont: true` without duplicating reach/activeUserDays. */
  doneDays?: Record<string, StoredUsageDoneDayMarker>;
  /** Bounded list of durably applied reconciliation/log operation IDs preventing cross-tab double-application. */
  appliedOpIds?: string[];
  lastFlushAt?: number;
}

export interface UsageSummaryPayload {
  event: UsageSummaryEvent;
  day: string;
  runtime: UpdateTelemetryRuntime;
  os: UpdateTelemetryOs;
  version: string;
  lang: AppLanguage;
  cont: boolean;
  ctx: UsageContextSnapshot;
  g?: Record<string, number>;
  c?: Record<string, number>;
  of?: Record<string, number>;
  ef?: Record<string, number>;
  h?: Record<string, number>;
  so?: Record<string, number>;
  sd?: Record<string, number>;
  se?: Record<string, number>;
  in?: Record<string, number>;
  ac?: Record<string, number>;
  nr?: string[];
}

export interface UsageSummaryFlushResult {
  sent: boolean;
  skipped?:
    | 'disabled'
    | 'environment'
    | 'empty'
    | 'cooldown'
    | 'in-flight'
    | 'backoff'
    | 'no-fetch'
    | 'failed';
  slot?: 'prior' | 'current';
  day?: string;
  cont?: boolean;
  batchesSent?: number;
}

export interface FlushUsageSummaryContext {
  mode: UsageFlushMode;
  currentVersion: string;
  runtime: UpdateTelemetryRuntime;
  os?: string | null;
  lang?: AppLanguage;
  nowMs?: number;
}

const MAX_COUNT_VALUE = 99_999;
const MAX_SAMPLE_VALUE = 999;
const MAX_MAP_KEYS = 32;
const MAX_NEW_REACH_PAYLOAD_KEYS = 64;
const TARGET_MAX_PAYLOAD_BYTES = 3_600;
const DEBOUNCE_PERSIST_MS = 2_000;
const CONTENTION_RETRY_PERSIST_MS = 25;
const BACKGROUND_FLUSH_COOLDOWN_MS = 60_000;
const EXIT_FLUSH_COOLDOWN_MS = 10_000;
const SUMMARY_FETCH_TIMEOUT_MS = 4_000;
const SUMMARY_FAILURE_BACKOFF_MS = 15 * 60 * 1000;
const SUMMARY_INFLIGHT_LEASE_MS = 30_000;
const SUMMARY_LEASE_SKEW_TOLERANCE_MS = 5_000;
const STORAGE_MUTEX_TTL_MS = 200;
const POST_FETCH_ACK_MAX_RETRIES = 25;
const MAX_RETAINED_PRIOR_DAYS = 14;
const MAX_ROLLOVER_BATCHES = 20;
const MAX_APPLIED_OP_IDS = 128;
const SUMMARY_WEB_LOCK_NAME = 'desk2d_usage_summary_v1';

const COUNT_MAP_KEYS = ['g', 'c', 'of', 'ef', 'h', 'so', 'sd', 'se', 'in', 'ac'] as const;
type CountMapCategory = (typeof COUNT_MAP_KEYS)[number];

const SIZE_BUCKET_RANK: Record<UsageEntitySizeBucket, number> = {
  empty: 0,
  xs: 1,
  s: 2,
  m: 3,
  l: 4,
  xl: 5,
};

// Feature groups, commands and help articles that are never counted. The Quick Bar and linked iso views are kept out of the usage
// statistics altogether until the owner decides otherwise, so the website allowlist stays unchanged.
export const UNCOUNTED_FEATURE_GROUPS: ReadonlySet<string> = new Set(['quick_band', 'linked_iso_views']);
export const UNCOUNTED_HELP_ARTICLES: ReadonlySet<string> = new Set(['quick-band', 'linked-iso-views']);

export const ALLOWED_USAGE_FEATURE_GROUPS: ReadonlySet<string> = new Set([
  ...FEATURE_REGISTRY.map((spec) => spec.id).filter((id) => !UNCOUNTED_FEATURE_GROUPS.has(id)),
  'ai_laser',
]);

// Commands that are never counted. SNAP is the F9 grid snap as a typed word; DIMSCALE is a CLI-only scale variable;
// QUICKBAR toggles the Quick Bar, DIMEDIT changes extension lines, ISOLINK creates a linked view,
// and MAKERAIL names electrical rails. Keep these out of the server allowlist.
export const UNCOUNTED_COMMANDS: ReadonlySet<string> = new Set(['SNAP', 'DIMLUNIT', 'DIMSCALE', 'QUICKBAR', 'DIMEDIT', 'ISOLINK', 'MAKERAIL']);

export const ALLOWED_USAGE_COMMANDS: ReadonlySet<string> = new Set([
  ...COMMAND_CATALOG.map((cmd) => cmd.name.toUpperCase()).filter((name) => !UNCOUNTED_COMMANDS.has(name)),
  ...FEATURE_REGISTRY.flatMap((spec) => spec.commands.map((cmd) => cmd.toUpperCase())).filter((name) => !UNCOUNTED_COMMANDS.has(name)),
  '-LAYER',
  'MEASUREGEOM',
  'PLACEBLOCK',
  'STDPART',
  'GEAR',
  'LISP_RUN',
  'AIIMPORT',
  'AILASER',
]);

export const ALLOWED_USAGE_OPEN_FORMATS: ReadonlySet<UsageOpenFileFormat> = new Set([
  'dwg',
  'dxf',
  'f2d',
  'dwt',
  'f2dt',
  'svg',
  'pdf',
  'ai',
  'image',
  'csv',
  'other',
]);

export const ALLOWED_USAGE_EXPORT_FORMATS: ReadonlySet<UsageExportFileFormat> = new Set([
  'dwg',
  'dxf',
  'f2d',
  'dwt',
  'svg',
  'pdf',
  'png',
  'gcode',
  'zip',
  'csv',
  'html',
  'other',
]);

export const ALLOWED_USAGE_HELP_ARTICLES: ReadonlySet<string> = new Set(
  HELP_ARTICLES.map((article) => article.id).filter((id) => !UNCOUNTED_HELP_ARTICLES.has(id)),
);

export const ALLOWED_USAGE_WORKFLOWS: ReadonlySet<UsageWorkflowId> = new Set([
  'nesting',
  'camStudio',
  'laserClean',
  'engrave',
  'splitParts',
  'v4Studio',
  'v5Studio',
  'plot',
  'batchExport',
  'package',
  'compare',
  'extract',
  'block',
  'insert',
  'superhatch',
  'table',
  'find',
  'views',
  'palettes',
  'scripting',
  'aiLaser',
]);

export const ALLOWED_USAGE_FRICTION_KEYS: ReadonlySet<UsageFrictionKey> = new Set([
  'import_failed_dwg',
  'import_failed_dxf',
  'import_failed_svg',
  'import_failed_pdf',
  'import_failed_other',
  'import_unsupported_type',
  'cli_unknown_cmd',
  'command_rejected',
]);

export const ALLOWED_USAGE_ACADEMY_KEYS: ReadonlySet<UsageAcademyKey> = new Set([
  'on',
  'dynamic',
  'always',
  'manual',
  'popout',
  'open',
  'play',
  'fallback',
]);

export const ALLOWED_USAGE_INPUT_SOURCES: ReadonlySet<UsageInputSource> = new Set([
  'ribbon',
  'cli',
  'shortcut',
  'help',
  'menu',
]);

const ALLOWED_UNITS_SET: ReadonlySet<string> = new Set(['mm', 'cm', 'm', 'in', 'ft']);
const ALLOWED_THEMES_SET: ReadonlySet<string> = new Set(['dark', 'light']);
const ALLOWED_SIZE_SET: ReadonlySet<string> = new Set(['empty', 'xs', 's', 'm', 'l', 'xl']);
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createEmptyCounts(): UsageCountMaps {
  return {
    g: {},
    c: {},
    of: {},
    ef: {},
    h: {},
    so: {},
    sd: {},
    se: {},
    in: {},
    ac: {},
  };
}

function createDefaultContext(): UsageContextSnapshot {
  return {
    preview: false,
    theme: 'dark',
    units: 'mm',
    size: 'empty',
    sample: 0,
  };
}

function createEmptyDayBucket(day: string, seedCtx?: Partial<UsageContextSnapshot> | null): StoredUsageDayBucket {
  const ctx = createDefaultContext();
  if (seedCtx) {
    mergeContextInto(ctx, seedCtx, 0);
  }
  return {
    day,
    sentAny: false,
    confirmedSentAny: false,
    baseDayConfirmed: false,
    reached: [],
    counts: createEmptyCounts(),
    ctx,
  };
}

function cloneDayBucket(bucket: StoredUsageDayBucket): StoredUsageDayBucket {
  const counts = createEmptyCounts();
  for (const cat of COUNT_MAP_KEYS) {
    counts[cat] = { ...bucket.counts[cat] };
  }
  return {
    day: bucket.day,
    sentAny: bucket.sentAny,
    confirmedSentAny: bucket.confirmedSentAny === true,
    baseDayConfirmed: bucket.baseDayConfirmed === true,
    reached: [...bucket.reached],
    counts,
    ctx: { ...bucket.ctx },
  };
}

function cloneDoneDays(
  doneDays?: Record<string, StoredUsageDoneDayMarker>,
): Record<string, StoredUsageDoneDayMarker> | undefined {
  if (!doneDays) return undefined;
  const entries = Object.entries(doneDays);
  if (entries.length === 0) return undefined;
  const out: Record<string, StoredUsageDoneDayMarker> = {};
  for (const [day, marker] of entries) {
    out[day] = {
      sentAny: marker.sentAny === true,
      baseDayConfirmed: marker.baseDayConfirmed === true,
      reached: [...marker.reached],
    };
  }
  return out;
}

function cloneEnvelope(env: StoredUsageSummaryEnvelope): StoredUsageSummaryEnvelope {
  const clonedDone = cloneDoneDays(env.doneDays);
  return {
    v: 1,
    ...(typeof env.rev === 'number' && Number.isFinite(env.rev) ? { rev: env.rev } : {}),
    ...(env.current ? { current: cloneDayBucket(env.current) } : {}),
    ...(env.prior ? { prior: cloneDayBucket(env.prior) } : {}),
    ...(env.priorQueue && env.priorQueue.length > 0
      ? { priorQueue: env.priorQueue.map((b) => cloneDayBucket(b)) }
      : {}),
    ...(clonedDone ? { doneDays: clonedDone } : {}),
    ...(env.appliedOpIds && env.appliedOpIds.length > 0 ? { appliedOpIds: [...env.appliedOpIds] } : {}),
    ...(typeof env.lastFlushAt === 'number' && Number.isFinite(env.lastFlushAt)
      ? { lastFlushAt: env.lastFlushAt }
      : {}),
  };
}

function getDefaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return null;
}

type WebLocksLike = {
  request<T>(
    name: string,
    options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
    callback: (lock: unknown | null) => Promise<T> | T,
  ): Promise<T>;
};

function getBrowserWebLocks(
  storage: PreferenceStorageLike | null | undefined,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): WebLocksLike | null {
  const effectiveOpts = envOpts ?? configuredEnvOpts;
  if (effectiveOpts?.navigatorLike && 'locks' in effectiveOpts.navigatorLike) {
    const injected = effectiveOpts.navigatorLike.locks;
    return injected && typeof injected.request === 'function' ? injected : null;
  }
  if (storage !== undefined) {
    const isDefaultBrowserStorage =
      typeof window !== 'undefined' && Boolean(window.localStorage) && storage === window.localStorage;
    if (!isDefaultBrowserStorage) return null;
  }
  if (typeof navigator === 'undefined') return null;
  const locks = (navigator as Navigator & { locks?: WebLocksLike }).locks;
  return locks && typeof locks.request === 'function' ? locks : null;
}

function removeOrClearStorageKey(store: PreferenceStorageLike, key: string): void {
  try {
    if (typeof store.removeItem === 'function') {
      store.removeItem(key);
    } else {
      store.setItem(key, '');
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/** Accept strictly finite positive numbers >= 1 (never coerces booleans/arrays/strings). */
function clampPositiveInt(value: unknown, max = MAX_COUNT_VALUE): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return 0;
  return Math.min(max, Math.floor(value));
}

function isAllowedKeyForCategory(cat: CountMapCategory, key: string): boolean {
  switch (cat) {
    case 'g':
      return ALLOWED_USAGE_FEATURE_GROUPS.has(key);
    case 'c':
      return ALLOWED_USAGE_COMMANDS.has(key);
    case 'of':
      return ALLOWED_USAGE_OPEN_FORMATS.has(key as UsageOpenFileFormat);
    case 'ef':
      return ALLOWED_USAGE_EXPORT_FORMATS.has(key as UsageExportFileFormat);
    case 'h':
      return ALLOWED_USAGE_HELP_ARTICLES.has(key);
    case 'so':
    case 'sd':
      return ALLOWED_USAGE_WORKFLOWS.has(key as UsageWorkflowId);
    case 'se':
      return ALLOWED_USAGE_FRICTION_KEYS.has(key as UsageFrictionKey);
    case 'in':
      return ALLOWED_USAGE_INPUT_SOURCES.has(key as UsageInputSource);
    case 'ac':
      return ALLOWED_USAGE_ACADEMY_KEYS.has(key as UsageAcademyKey);
  }
}

function sanitizeCountMap(cat: CountMapCategory, raw: unknown, maxKeys?: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isAllowedKeyForCategory(cat, k)) continue;
    const count = clampPositiveInt(v);
    if (count > 0) entries.push([k, count]);
  }
  entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const selected = typeof maxKeys === 'number' ? entries.slice(0, maxKeys) : entries;
  for (const [k, count] of selected) {
    out[k] = count;
  }
  return out;
}

function sanitizeReachedList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const colon = item.indexOf(':');
    if (colon <= 0) continue;
    const cat = item.slice(0, colon) as CountMapCategory;
    const key = item.slice(colon + 1);
    if (!COUNT_MAP_KEYS.includes(cat)) continue;
    if (!isAllowedKeyForCategory(cat, key)) continue;
    const token = `${cat}:${key}`;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

function sanitizeContext(raw: unknown): UsageContextSnapshot {
  const base = createDefaultContext();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  const theme = typeof obj.theme === 'string' && ALLOWED_THEMES_SET.has(obj.theme)
    ? (obj.theme as UsageThemeCode)
    : 'dark';
  const units = typeof obj.units === 'string' && ALLOWED_UNITS_SET.has(obj.units)
    ? (obj.units as UsageUnitsCode)
    : 'mm';
  const size = typeof obj.size === 'string' && ALLOWED_SIZE_SET.has(obj.size)
    ? (obj.size as UsageEntitySizeBucket)
    : 'empty';
  return {
    preview: obj.preview === true,
    theme,
    units,
    size,
    sample: clampPositiveInt(obj.sample, MAX_SAMPLE_VALUE),
  };
}

function sanitizeDayBucket(raw: unknown): StoredUsageDayBucket | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.day !== 'string' || !UTC_DAY_RE.test(obj.day)) return undefined;
  const rawCounts =
    obj.counts && typeof obj.counts === 'object' && !Array.isArray(obj.counts)
      ? (obj.counts as Record<string, unknown>)
      : {};
  const counts = createEmptyCounts();
  for (const cat of COUNT_MAP_KEYS) {
    counts[cat] = sanitizeCountMap(cat, rawCounts[cat]);
  }
  return {
    day: obj.day,
    sentAny: obj.sentAny === true,
    confirmedSentAny: obj.confirmedSentAny === true,
    baseDayConfirmed: obj.baseDayConfirmed === true,
    reached: sanitizeReachedList(obj.reached),
    counts,
    ctx: sanitizeContext(obj.ctx),
  };
}

function sanitizeDoneDays(raw: unknown): Record<string, StoredUsageDoneDayMarker> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, StoredUsageDoneDayMarker> = {};
  let count = 0;
  for (const [day, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!UTC_DAY_RE.test(day) || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as Record<string, unknown>;
    const sentAny = obj.sentAny === true;
    const baseDayConfirmed = obj.baseDayConfirmed === true;
    const reached = sanitizeReachedList(obj.reached);
    if (!sentAny && !baseDayConfirmed && reached.length === 0) continue;
    out[day] = { sentAny, baseDayConfirmed, reached };
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function sanitizeAppliedOpIds(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 64 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  const bounded = out.length > MAX_APPLIED_OP_IDS ? out.slice(out.length - MAX_APPLIED_OP_IDS) : out;
  return bounded.length > 0 ? bounded : undefined;
}

function hasAppliedOpId(env: StoredUsageSummaryEnvelope, opId: string): boolean {
  return Boolean(env.appliedOpIds && env.appliedOpIds.includes(opId));
}

function recordAppliedOpId(env: StoredUsageSummaryEnvelope, opId: string): void {
  if (!opId) return;
  const list = env.appliedOpIds ? [...env.appliedOpIds] : [];
  if (list.includes(opId)) return;
  list.push(opId);
  env.appliedOpIds = list.length > MAX_APPLIED_OP_IDS ? list.slice(list.length - MAX_APPLIED_OP_IDS) : list;
}

function sanitizeEnvelope(raw: unknown): StoredUsageSummaryEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { v: 1, rev: 0 };
  const obj = raw as Record<string, unknown>;
  const current = sanitizeDayBucket(obj.current);
  const rawPrior = sanitizeDayBucket(obj.prior);
  const rawQueue = Array.isArray(obj.priorQueue)
    ? obj.priorQueue
        .map((item) => sanitizeDayBucket(item))
        .filter((b): b is StoredUsageDayBucket => Boolean(b))
    : [];
  const doneDays = sanitizeDoneDays(obj.doneDays);
  const appliedOpIds = sanitizeAppliedOpIds(obj.appliedOpIds);
  const lastFlushAt =
    typeof obj.lastFlushAt === 'number' && Number.isFinite(obj.lastFlushAt) && obj.lastFlushAt > 0
      ? obj.lastFlushAt
      : undefined;
  const rev =
    typeof obj.rev === 'number' && Number.isFinite(obj.rev) && obj.rev >= 0
      ? Math.floor(obj.rev)
      : 0;
  const env: StoredUsageSummaryEnvelope = {
    v: 1,
    rev,
    ...(current ? { current } : {}),
    ...(doneDays ? { doneDays } : {}),
    ...(appliedOpIds ? { appliedOpIds } : {}),
    ...(lastFlushAt !== undefined ? { lastFlushAt } : {}),
  };
  const allPriors: StoredUsageDayBucket[] = [];
  if (rawPrior) allPriors.push(rawPrior);
  for (const q of rawQueue) allPriors.push(q);
  if (allPriors.length > 0) {
    setPriorBuckets(env, allPriors, current?.day);
  } else if (doneDays && current?.day) {
    pruneDoneDays(env, current.day);
  }
  return env;
}

function bucketHasPendingActivity(bucket: StoredUsageDayBucket | undefined): boolean {
  if (!bucket) return false;
  if (bucket.ctx.sample > 0) return true;
  for (const cat of COUNT_MAP_KEYS) {
    for (const v of Object.values(bucket.counts[cat])) {
      if (v > 0) return true;
    }
  }
  return false;
}

function mergeCountsInto(target: UsageCountMaps, delta: UsageCountMaps): void {
  for (const cat of COUNT_MAP_KEYS) {
    for (const [key, val] of Object.entries(delta[cat])) {
      if (val <= 0 || !isAllowedKeyForCategory(cat, key)) continue;
      target[cat][key] = Math.min(MAX_COUNT_VALUE, (target[cat][key] ?? 0) + val);
    }
  }
}

function mergeContextInto(target: UsageContextSnapshot, next: Partial<UsageContextSnapshot>, addSample = 0): void {
  if (typeof next.preview === 'boolean') target.preview = next.preview;
  if (next.theme && ALLOWED_THEMES_SET.has(next.theme)) target.theme = next.theme;
  if (next.units && ALLOWED_UNITS_SET.has(next.units)) target.units = next.units;
  if (next.size && ALLOWED_SIZE_SET.has(next.size)) {
    if (SIZE_BUCKET_RANK[next.size] >= SIZE_BUCKET_RANK[target.size]) {
      target.size = next.size;
    }
  }
  if (addSample > 0) {
    target.sample = Math.min(MAX_SAMPLE_VALUE, target.sample + addSample);
  }
}

/** Merge two buckets representing the same UTC day without losing counts, reach, confirmation, or context. */
function mergeBucketsInto(target: StoredUsageDayBucket, source: StoredUsageDayBucket): void {
  mergeCountsInto(target.counts, source.counts);
  mergeContextInto(target.ctx, source.ctx, source.ctx.sample);
  target.sentAny = target.sentAny || source.sentAny;
  target.confirmedSentAny = Boolean(target.confirmedSentAny || source.confirmedSentAny);
  target.baseDayConfirmed = Boolean(target.baseDayConfirmed || source.baseDayConfirmed);
  if (source.reached.length > 0) {
    const merged = new Set(target.reached);
    for (const token of source.reached) {
      merged.add(token);
    }
    target.reached = Array.from(merged);
  }
}

function utcDayToEpochDays(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function getPriorBuckets(env: StoredUsageSummaryEnvelope): StoredUsageDayBucket[] {
  const list: StoredUsageDayBucket[] = [];
  if (env.prior) list.push(env.prior);
  if (env.priorQueue && env.priorQueue.length > 0) {
    for (const b of env.priorQueue) list.push(b);
  }
  return list;
}

function pruneDoneDays(env: StoredUsageSummaryEnvelope, referenceTodayUtc?: string): void {
  if (!env.doneDays) return;
  const refDay = referenceTodayUtc && UTC_DAY_RE.test(referenceTodayUtc) ? referenceTodayUtc : env.current?.day;
  const refEpochDays = refDay && UTC_DAY_RE.test(refDay) ? utcDayToEpochDays(refDay) : null;
  const kept: Array<[string, StoredUsageDoneDayMarker]> = [];
  for (const [day, marker] of Object.entries(env.doneDays)) {
    if (!UTC_DAY_RE.test(day)) continue;
    if (refEpochDays !== null && refEpochDays - utcDayToEpochDays(day) > MAX_RETAINED_PRIOR_DAYS) {
      continue;
    }
    kept.push([day, marker]);
  }
  kept.sort((a, b) => a[0].localeCompare(b[0]));
  const bounded = kept.length > MAX_RETAINED_PRIOR_DAYS + 2 ? kept.slice(kept.length - (MAX_RETAINED_PRIOR_DAYS + 2)) : kept;
  if (bounded.length === 0) {
    delete env.doneDays;
    return;
  }
  const next: Record<string, StoredUsageDoneDayMarker> = {};
  for (const [day, marker] of bounded) next[day] = marker;
  env.doneDays = next;
}

function recordDoneDayMarker(
  env: StoredUsageSummaryEnvelope,
  bucket: StoredUsageDayBucket,
  referenceTodayUtc?: string,
): void {
  if (!bucket.sentAny && !bucket.baseDayConfirmed && bucket.reached.length === 0) return;
  if (!env.doneDays) env.doneDays = {};
  const existing = env.doneDays[bucket.day];
  if (!existing) {
    env.doneDays[bucket.day] = {
      sentAny: bucket.sentAny === true,
      baseDayConfirmed: bucket.baseDayConfirmed === true,
      reached: [...bucket.reached],
    };
  } else {
    existing.sentAny = existing.sentAny || bucket.sentAny === true;
    existing.baseDayConfirmed = existing.baseDayConfirmed || bucket.baseDayConfirmed === true;
    if (bucket.reached.length > 0) {
      const merged = new Set(existing.reached);
      for (const tok of bucket.reached) merged.add(tok);
      existing.reached = Array.from(merged);
    }
  }
  pruneDoneDays(env, referenceTodayUtc);
}

function hydrateBucketFromDoneDays(env: StoredUsageSummaryEnvelope, bucket: StoredUsageDayBucket): void {
  const marker = env.doneDays?.[bucket.day];
  if (!marker) return;
  bucket.sentAny = bucket.sentAny || marker.sentAny;
  bucket.confirmedSentAny = Boolean(bucket.confirmedSentAny || marker.sentAny || marker.baseDayConfirmed);
  bucket.baseDayConfirmed = Boolean(bucket.baseDayConfirmed || marker.baseDayConfirmed);
  if (marker.reached.length > 0) {
    const merged = new Set(bucket.reached);
    for (const tok of marker.reached) merged.add(tok);
    bucket.reached = Array.from(merged);
  }
}

/**
 * Maintain a bounded, oldest-first queue of unsent prior UTC days (`prior` = oldest head,
 * `priorQueue` = remaining days). Preserves compact `doneDays` accounting tombstones when
 * drained buckets are compacted so late-arriving deltas remain `cont: true` without duplicating
 * active user-days or feature reach.
 */
function setPriorBuckets(
  env: StoredUsageSummaryEnvelope,
  buckets: readonly StoredUsageDayBucket[],
  referenceTodayUtc?: string,
): void {
  const byDay = new Map<string, StoredUsageDayBucket>();
  for (const b of buckets) {
    if (!b || !UTC_DAY_RE.test(b.day)) continue;
    if (env.current && b.day === env.current.day) {
      mergeBucketsInto(env.current, b);
      continue;
    }
    const existing = byDay.get(b.day);
    if (existing) {
      mergeBucketsInto(existing, b);
    } else {
      const cloned = cloneDayBucket(b);
      hydrateBucketFromDoneDays(env, cloned);
      byDay.set(b.day, cloned);
    }
  }

  let refEpochDays: number | null = null;
  if (referenceTodayUtc && UTC_DAY_RE.test(referenceTodayUtc)) {
    refEpochDays = utcDayToEpochDays(referenceTodayUtc);
  }

  let retained = Array.from(byDay.values()).filter((b) => {
    if (refEpochDays !== null) {
      const ageDays = refEpochDays - utcDayToEpochDays(b.day);
      if (ageDays > MAX_RETAINED_PRIOR_DAYS) return false;
    }
    if (!bucketHasPendingActivity(b)) {
      recordDoneDayMarker(env, b, referenceTodayUtc);
      return false;
    }
    return true;
  });

  retained.sort((a, b) => a.day.localeCompare(b.day));
  if (retained.length > MAX_RETAINED_PRIOR_DAYS) {
    retained = retained.slice(retained.length - MAX_RETAINED_PRIOR_DAYS);
  }

  if (retained.length === 0) {
    delete env.prior;
    delete env.priorQueue;
  } else if (retained.length === 1) {
    env.prior = retained[0];
    delete env.priorQueue;
  } else {
    env.prior = retained[0];
    env.priorQueue = retained.slice(1);
  }
  pruneDoneDays(env, referenceTodayUtc);
}

function enqueuePriorBucket(
  env: StoredUsageSummaryEnvelope,
  bucket: StoredUsageDayBucket,
  referenceTodayUtc?: string,
): void {
  if (!bucketHasPendingActivity(bucket)) {
    recordDoneDayMarker(env, bucket, referenceTodayUtc);
    return;
  }
  const all = getPriorBuckets(env);
  all.push(bucket);
  setPriorBuckets(env, all, referenceTodayUtc);
}

function findDayBucket(env: StoredUsageSummaryEnvelope, dayKey: string): StoredUsageDayBucket | null {
  if (env.current?.day === dayKey) return env.current;
  if (env.prior?.day === dayKey) return env.prior;
  if (env.priorQueue) {
    for (const b of env.priorQueue) {
      if (b.day === dayKey) return b;
    }
  }
  return null;
}

function compactPriorBuckets(env: StoredUsageSummaryEnvelope, referenceTodayUtc?: string): void {
  setPriorBuckets(env, getPriorBuckets(env), referenceTodayUtc);
}

export function classifyEntitySizeBucket(entityCount: number): UsageEntitySizeBucket {
  if (!Number.isFinite(entityCount) || entityCount <= 0) return 'empty';
  if (entityCount <= 25) return 'xs';
  if (entityCount <= 150) return 's';
  if (entityCount <= 1_000) return 'm';
  if (entityCount <= 5_000) return 'l';
  return 'xl';
}

export function normalizeUsageUnits(raw: unknown): UsageUnitsCode {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'cm' || s === 'm' || s === 'in' || s === 'ft') return s;
  return 'mm';
}

export function normalizeOpenFileFormat(fileNameOrExt: string | null | undefined): UsageOpenFileFormat {
  const lower = String(fileNameOrExt ?? '').trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : lower;
  if (ext === 'dwg') return 'dwg';
  if (ext === 'dxf') return 'dxf';
  if (ext === 'f2d' || ext === 'json') return 'f2d';
  if (ext === 'dwt') return 'dwt';
  if (ext === 'f2dt') return 'f2dt';
  if (ext === 'svg') return 'svg';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'ai') return 'ai';
  if (ext === 'csv') return 'csv';
  if (
    ext === 'image' ||
    ext === 'png' ||
    ext === 'jpg' ||
    ext === 'jpeg' ||
    ext === 'webp' ||
    ext === 'gif' ||
    ext === 'bmp'
  ) {
    return 'image';
  }
  return 'other';
}

export function normalizeExportFileFormat(fileNameOrExt: string | null | undefined): UsageExportFileFormat {
  const lower = String(fileNameOrExt ?? '').trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : lower;
  if (ext === 'dwg') return 'dwg';
  if (ext === 'dxf') return 'dxf';
  if (ext === 'f2d' || ext === 'json') return 'f2d';
  if (ext === 'dwt' || ext === 'f2dt') return 'dwt';
  if (ext === 'svg') return 'svg';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'png') return 'png';
  if (ext === 'nc' || ext === 'gcode' || ext === 'tap' || ext === 'ngc') return 'gcode';
  if (ext === 'zip') return 'zip';
  if (ext === 'csv') return 'csv';
  if (ext === 'html' || ext === 'htm') return 'html';
  return 'other';
}

// ---------------------------------------------------------------------------
// Runtime state, Lamport 2-key mutex + Web Lock coordination, per-day buffering
// ---------------------------------------------------------------------------

interface PendingDeltaState {
  day: string;
  counts: UsageCountMaps;
  ctxPatch: Partial<UsageContextSnapshot>;
  sampleDelta: number;
  dirty: boolean;
}

type SerializableReconciliationOp =
  | {
      opId: string;
      kind: 'rollover_ack';
      dayKey: string;
      slot: 'prior' | 'current';
      nowMs: number;
      todayUtc: string;
      includedCounts: UsageCountMaps;
      includedSample: number;
      newlyReached: string[];
      wasBaseDayPayload: boolean;
    }
  | {
      opId: string;
      kind: 'keepalive_ack';
      dayKey: string;
      wasBaseDayPayload: boolean;
    }
  | {
      opId: string;
      kind: 'keepalive_restore';
      slot: 'prior' | 'current';
      dayKey: string;
      flushedCounts: UsageCountMaps;
      flushedSample: number;
      prevSentAny: boolean;
      prevConfirmedSentAny: boolean;
      prevBaseDayConfirmed: boolean;
      prevReached: string[];
      addedReached: string[];
      prevCtx: UsageContextSnapshot;
    };

type PendingReconciliationOp = SerializableReconciliationOp & {
  generation: number;
  rolloverLeaseToken?: string | null;
  store: PreferenceStorageLike | null;
  /** Non-null when mirrored into an authoritative shared journal key (so local copy is never re-applied after sibling consumption). */
  persistedToSharedKey?: string | null;
};

type ImmutableDrainStatus = 'pending__' | 'confirmed' | 'cancelled';

type ImmutableLogEntry =
  | {
      opId: string;
      flushId: string;
      ts: number;
      kind: 'drain';
      dayKey: string;
      slot: 'prior' | 'current';
      includedCounts: UsageCountMaps;
      includedSample: number;
      newlyReached: string[];
      confirmed: boolean;
      status?: ImmutableDrainStatus;
      wasBaseDayPayload: boolean;
      lastFlushAt?: number;
      todayUtc?: string;
    }
  | {
      opId: string;
      flushId: string;
      ts: number;
      kind: 'confirm';
      dayKey: string;
      wasBaseDayPayload: boolean;
    }
  | {
      opId: string;
      flushId: string;
      ts: number;
      kind: 'cancel_drain';
      dayKey: string;
    };

let configuredRuntime: UpdateTelemetryRuntime = 'unknown';
let configuredEnvOpts: UpdateTelemetryEnvironmentOptions | undefined;
let usageSummaryDisabledRuntime = false;
let optOutGeneration = 0;

/** Latest known workspace context (in memory only — never forces idle-boot storage writes). */
let latestContextSnapshot: Partial<UsageContextSnapshot> | null = null;

let memoryEnvelopeByStorage = new WeakMap<PreferenceStorageLike, StoredUsageSummaryEnvelope>();
let memoryEnvelopeNullStorage: StoredUsageSummaryEnvelope | null = null;
/** Mode 2 per-tab exclusive cumulative delta cache (`<= 1` storage key per `(tab, UTC day)`). */
let mode2TabDeltasByStore = new WeakMap<PreferenceStorageLike, Map<string, PendingDeltaState>>();
/** Mode 2 in-memory log status overrides when a post-fetch in-place status update hits storage errors. */
let mode2MemoryLogOverridesByStore = new WeakMap<PreferenceStorageLike, Map<string, ImmutableLogEntry>>();
/** Per-UTC-day pending deltas so a contended day-1 delta is never overwritten when day-2 starts. */
const pendingDeltasByDay = new Map<string, PendingDeltaState>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** Durable reconciliation queue (mirrored into write-once shared storage keys when retries exhaust). */
let pendingReconciliations: PendingReconciliationOp[] = [];
let reconciliationTimer: ReturnType<typeof setTimeout> | null = null;

/** Ephemeral local-only write-once spill, log & ack journal tracking (never transmitted; wiped on opt-out). */
let tabInstanceToken = Math.random().toString(36).slice(2, 10);
let tabSpillSeq = 0;
let tabLogSeq = 0;
let tabAckSeq = 0;
let tabOpSeq = 0;
const ownSpillKeys = new Set<string>();
const ownLogKeys = new Set<string>();
const ownAckKeys = new Set<string>();

/** Immutable UTC day keys currently in-flight for non-optimistic rollover flushes (or awaiting rollover ack drain). */
const summaryInFlightDays = new Set<string>();
let summaryLastFailureAt = 0;
let summaryLeaseSeq = 0;
let storageMutexSeq = 0;

function nextOpId(): string {
  tabOpSeq += 1;
  return `${tabInstanceToken}_${Date.now().toString(36)}_${tabOpSeq}`;
}

function clearPendingTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function clearReconciliationTimer(): void {
  if (reconciliationTimer !== null) {
    clearTimeout(reconciliationTimer);
    reconciliationTimer = null;
  }
}

function isEnumerableStorage(
  store: PreferenceStorageLike,
): store is PreferenceStorageLike & { length: number; key: (index: number) => string | null } {
  const s = store as PreferenceStorageLike & { length?: unknown; key?: unknown };
  return typeof s.length === 'number' && typeof s.key === 'function';
}

function listSpillKeysInStorage(store: PreferenceStorageLike): string[] {
  const found = new Set<string>();
  for (const ownKey of ownSpillKeys) {
    try {
      const rawOwn = store.getItem(ownKey);
      if (rawOwn && rawOwn.trim()) found.add(ownKey);
      else ownSpillKeys.delete(ownKey);
    } catch {
      // Ignore read errors
    }
  }
  if (isEnumerableStorage(store)) {
    try {
      const len = store.length;
      for (let i = 0; i < len; i++) {
        const k = store.key(i);
        if (typeof k === 'string' && k.startsWith(USAGE_SUMMARY_SPILL_PREFIX)) {
          found.add(k);
        }
      }
    } catch {
      // Ignore enumeration errors
    }
  }
  return Array.from(found);
}

function listAckJournalKeysInStorage(store: PreferenceStorageLike): string[] {
  const found = new Set<string>();
  for (const ownKey of ownAckKeys) {
    try {
      const rawOwn = store.getItem(ownKey);
      if (rawOwn && rawOwn.trim()) found.add(ownKey);
      else ownAckKeys.delete(ownKey);
    } catch {
      // Ignore read errors
    }
  }
  if (isEnumerableStorage(store)) {
    try {
      const len = store.length;
      for (let i = 0; i < len; i++) {
        const k = store.key(i);
        if (typeof k === 'string' && k.startsWith(USAGE_SUMMARY_ACK_PREFIX)) {
          found.add(k);
        }
      }
    } catch {
      // Ignore enumeration errors
    }
  }
  return Array.from(found);
}

function listLogKeysInStorage(store: PreferenceStorageLike): string[] {
  const found = new Set<string>();
  for (const ownKey of ownLogKeys) {
    try {
      const rawOwn = store.getItem(ownKey);
      if (rawOwn && rawOwn.trim()) found.add(ownKey);
      else ownLogKeys.delete(ownKey);
    } catch {
      // Ignore read errors
    }
  }
  if (isEnumerableStorage(store)) {
    try {
      const len = store.length;
      for (let i = 0; i < len; i++) {
        const k = store.key(i);
        if (typeof k === 'string' && k.startsWith(USAGE_SUMMARY_LOG_PREFIX)) {
          found.add(k);
        }
      }
    } catch {
      // Ignore enumeration errors
    }
  }
  return Array.from(found);
}

function wipeAllSpillAndAckKeys(store: PreferenceStorageLike): void {
  const keys = [
    ...listSpillKeysInStorage(store),
    ...listLogKeysInStorage(store),
    ...listAckJournalKeysInStorage(store),
    ...Array.from(ownSpillKeys),
    ...Array.from(ownLogKeys),
    ...Array.from(ownAckKeys),
  ];
  ownSpillKeys.clear();
  ownLogKeys.clear();
  ownAckKeys.clear();
  for (const key of new Set(keys)) {
    removeOrClearStorageKey(store, key);
  }
}

function parseSpillDeltas(raw: string | null): PendingDeltaState[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PendingDeltaState[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.day !== 'string' || !UTC_DAY_RE.test(obj.day)) continue;
      const counts = createEmptyCounts();
      const rawCounts =
        obj.counts && typeof obj.counts === 'object' && !Array.isArray(obj.counts)
          ? (obj.counts as Record<string, unknown>)
          : {};
      for (const cat of COUNT_MAP_KEYS) {
        counts[cat] = sanitizeCountMap(cat, rawCounts[cat]);
      }
      const rawCtx =
        obj.ctxPatch && typeof obj.ctxPatch === 'object' && !Array.isArray(obj.ctxPatch)
          ? (obj.ctxPatch as Record<string, unknown>)
          : {};
      const ctxPatch: Partial<UsageContextSnapshot> = {};
      if (typeof rawCtx.preview === 'boolean') ctxPatch.preview = rawCtx.preview;
      if (typeof rawCtx.theme === 'string' && ALLOWED_THEMES_SET.has(rawCtx.theme)) {
        ctxPatch.theme = rawCtx.theme as UsageThemeCode;
      }
      if (typeof rawCtx.units === 'string' && ALLOWED_UNITS_SET.has(rawCtx.units)) {
        ctxPatch.units = rawCtx.units as UsageUnitsCode;
      }
      if (typeof rawCtx.size === 'string' && ALLOWED_SIZE_SET.has(rawCtx.size)) {
        ctxPatch.size = rawCtx.size as UsageEntitySizeBucket;
      }
      const sampleDelta = clampPositiveInt(obj.sampleDelta, MAX_SAMPLE_VALUE);
      out.push({ day: obj.day, counts, ctxPatch, sampleDelta, dirty: true });
    }
    return out;
  } catch {
    return [];
  }
}

function mergeDeltaListByDay(deltas: readonly PendingDeltaState[]): PendingDeltaState[] {
  const byDay = new Map<string, PendingDeltaState>();
  for (const d of deltas) {
    const prev = byDay.get(d.day);
    if (!prev) {
      const copy: PendingDeltaState = {
        day: d.day,
        counts: createEmptyCounts(),
        ctxPatch: { ...d.ctxPatch },
        sampleDelta: d.sampleDelta,
        dirty: true,
      };
      mergeCountsInto(copy.counts, d.counts);
      byDay.set(d.day, copy);
    } else {
      mergeCountsInto(prev.counts, d.counts);
      if (typeof d.ctxPatch.preview === 'boolean') prev.ctxPatch.preview = d.ctxPatch.preview;
      if (d.ctxPatch.theme) prev.ctxPatch.theme = d.ctxPatch.theme;
      if (d.ctxPatch.units) prev.ctxPatch.units = d.ctxPatch.units;
      if (d.ctxPatch.size) {
        const prevSize = prev.ctxPatch.size;
        if (!prevSize || SIZE_BUCKET_RANK[d.ctxPatch.size] >= SIZE_BUCKET_RANK[prevSize]) {
          prev.ctxPatch.size = d.ctxPatch.size;
        }
      }
      prev.sampleDelta = Math.min(MAX_SAMPLE_VALUE, prev.sampleDelta + d.sampleDelta);
    }
  }
  return Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Persist deltas into a brand-new, per-writer unique write-once storage entry on enumerable
 * `Storage` (`window.localStorage`). Never reads or overwrites `USAGE_SUMMARY_STORAGE_KEY` or
 * any other collector's key, and enforces pre/post opt-out checks.
 */
function writeImmutableDeltaEntry(
  store: PreferenceStorageLike | null,
  deltas: readonly PendingDeltaState[],
  generationAtStart: number,
): boolean {
  if (!store || !isEnumerableStorage(store) || deltas.length === 0) return false;
  if (
    optOutGeneration !== generationAtStart ||
    usageSummaryDisabledRuntime ||
    !readUsageCounterEnabled(store)
  ) {
    return false;
  }
  try {
    tabSpillSeq += 1;
    const key = `${USAGE_SUMMARY_SPILL_PREFIX}${tabInstanceToken}_${tabSpillSeq}`;
    const payloadDeltas = mergeDeltaListByDay(deltas);

    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      wipeAllSpillAndAckKeys(store);
      return false;
    }

    store.setItem(key, JSON.stringify(payloadDeltas));
    ownSpillKeys.add(key);

    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      removeOrClearStorageKey(store, key);
      ownSpillKeys.delete(key);
      wipeAllSpillAndAckKeys(store);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Mode 2 (no Web Locks on enumerable `Storage`) bounded delta persistence:
 * binds this tab's deltas to **one exclusive cumulative key per `(tabInstanceToken, day)`**,
 * preventing unbounded `localStorage` key growth while keeping cross-tab writes 100% disjoint
 * (zero shared-envelope RMW, zero lost updates under arbitrary process pauses).
 */
function writeMode2CumulativeDeltas(
  store: PreferenceStorageLike | null,
  deltas: readonly PendingDeltaState[],
  generationAtStart: number,
): boolean {
  if (!store || !isEnumerableStorage(store) || deltas.length === 0) return false;
  if (
    optOutGeneration !== generationAtStart ||
    usageSummaryDisabledRuntime ||
    !readUsageCounterEnabled(store)
  ) {
    return false;
  }
  const mergedIncoming = mergeDeltaListByDay(deltas);
  let byDay = mode2TabDeltasByStore.get(store);
  if (!byDay) {
    byDay = new Map<string, PendingDeltaState>();
    mode2TabDeltasByStore.set(store, byDay);
  }
  try {
    for (const incoming of mergedIncoming) {
      const key = `${USAGE_SUMMARY_SPILL_PREFIX}${tabInstanceToken}_${incoming.day}`;
      let prev = byDay.get(incoming.day);
      if (prev) {
        // If a Mode 1 tab or GC swept this tab's key since last write, reset stale local accumulation
        if (store.getItem(key) === null) {
          byDay.delete(incoming.day);
          prev = undefined;
        }
      }
      const nextCumulative = prev ? mergeDeltaListByDay([prev, incoming])[0] : incoming;

      if (
        optOutGeneration !== generationAtStart ||
        usageSummaryDisabledRuntime ||
        !readUsageCounterEnabled(store)
      ) {
        mode2TabDeltasByStore.delete(store);
        wipeAllSpillAndAckKeys(store);
        return false;
      }

      store.setItem(key, JSON.stringify([nextCumulative]));
      ownSpillKeys.add(key);

      if (
        optOutGeneration !== generationAtStart ||
        usageSummaryDisabledRuntime ||
        !readUsageCounterEnabled(store)
      ) {
        removeOrClearStorageKey(store, key);
        ownSpillKeys.delete(key);
        mode2TabDeltasByStore.delete(store);
        wipeAllSpillAndAckKeys(store);
        return false;
      }
      byDay.set(incoming.day, nextCumulative);
    }
    return true;
  } catch {
    return false;
  }
}

function collectSpillDeltas(store: PreferenceStorageLike): { keys: string[]; deltas: PendingDeltaState[] } {
  const keys = listSpillKeysInStorage(store);
  const deltas: PendingDeltaState[] = [];
  for (const key of keys) {
    try {
      const parsed = parseSpillDeltas(store.getItem(key));
      for (const d of parsed) deltas.push(d);
    } catch {
      // Ignore corrupt spill key
    }
  }
  deltas.sort((a, b) => a.day.localeCompare(b.day));
  return { keys, deltas };
}

function parseSharedReconciliationOp(raw: string | null): SerializableReconciliationOp | null {
  if (!raw || !raw.trim()) return null;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    if (typeof obj.opId !== 'string' || !obj.opId) return null;
    if (typeof obj.dayKey !== 'string' || !UTC_DAY_RE.test(obj.dayKey)) return null;
    if (obj.kind === 'keepalive_ack') {
      return {
        opId: obj.opId,
        kind: 'keepalive_ack',
        dayKey: obj.dayKey,
        wasBaseDayPayload: obj.wasBaseDayPayload === true,
      };
    }
    if (obj.kind === 'rollover_ack') {
      const rawCounts =
        obj.includedCounts && typeof obj.includedCounts === 'object' && !Array.isArray(obj.includedCounts)
          ? (obj.includedCounts as Record<string, unknown>)
          : {};
      const includedCounts = createEmptyCounts();
      for (const cat of COUNT_MAP_KEYS) includedCounts[cat] = sanitizeCountMap(cat, rawCounts[cat]);
      const todayUtc = typeof obj.todayUtc === 'string' && UTC_DAY_RE.test(obj.todayUtc) ? obj.todayUtc : obj.dayKey;
      return {
        opId: obj.opId,
        kind: 'rollover_ack',
        dayKey: obj.dayKey,
        slot: obj.slot === 'current' ? 'current' : 'prior',
        nowMs: typeof obj.nowMs === 'number' && Number.isFinite(obj.nowMs) ? obj.nowMs : Date.now(),
        todayUtc,
        includedCounts,
        includedSample: clampPositiveInt(obj.includedSample, MAX_SAMPLE_VALUE),
        newlyReached: sanitizeReachedList(obj.newlyReached),
        wasBaseDayPayload: obj.wasBaseDayPayload === true,
      };
    }
    if (obj.kind === 'keepalive_restore') {
      const rawCounts =
        obj.flushedCounts && typeof obj.flushedCounts === 'object' && !Array.isArray(obj.flushedCounts)
          ? (obj.flushedCounts as Record<string, unknown>)
          : {};
      const flushedCounts = createEmptyCounts();
      for (const cat of COUNT_MAP_KEYS) flushedCounts[cat] = sanitizeCountMap(cat, rawCounts[cat]);
      return {
        opId: obj.opId,
        kind: 'keepalive_restore',
        slot: obj.slot === 'current' ? 'current' : 'prior',
        dayKey: obj.dayKey,
        flushedCounts,
        flushedSample: clampPositiveInt(obj.flushedSample, MAX_SAMPLE_VALUE),
        prevSentAny: obj.prevSentAny === true,
        prevConfirmedSentAny: obj.prevConfirmedSentAny === true,
        prevBaseDayConfirmed: obj.prevBaseDayConfirmed === true,
        prevReached: sanitizeReachedList(obj.prevReached),
        addedReached: sanitizeReachedList(obj.addedReached),
        prevCtx: sanitizeContext(obj.prevCtx),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function serializeReconciliationOp(op: PendingReconciliationOp): SerializableReconciliationOp {
  if (op.kind === 'keepalive_ack') {
    return {
      opId: op.opId,
      kind: 'keepalive_ack',
      dayKey: op.dayKey,
      wasBaseDayPayload: op.wasBaseDayPayload,
    };
  }
  if (op.kind === 'rollover_ack') {
    return {
      opId: op.opId,
      kind: 'rollover_ack',
      dayKey: op.dayKey,
      slot: op.slot,
      nowMs: op.nowMs,
      todayUtc: op.todayUtc,
      includedCounts: op.includedCounts,
      includedSample: op.includedSample,
      newlyReached: op.newlyReached,
      wasBaseDayPayload: op.wasBaseDayPayload,
    };
  }
  return {
    opId: op.opId,
    kind: 'keepalive_restore',
    slot: op.slot,
    dayKey: op.dayKey,
    flushedCounts: op.flushedCounts,
    flushedSample: op.flushedSample,
    prevSentAny: op.prevSentAny,
    prevConfirmedSentAny: op.prevConfirmedSentAny,
    prevBaseDayConfirmed: op.prevBaseDayConfirmed,
    prevReached: op.prevReached,
    addedReached: op.addedReached,
    prevCtx: op.prevCtx,
  };
}

function parseImmutableLogEntry(raw: string | null): ImmutableLogEntry | null {
  if (!raw || !raw.trim()) return null;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    if (typeof obj.opId !== 'string' || !obj.opId) return null;
    if (typeof obj.flushId !== 'string' || !obj.flushId) return null;
    if (typeof obj.dayKey !== 'string' || !UTC_DAY_RE.test(obj.dayKey)) return null;
    const ts = typeof obj.ts === 'number' && Number.isFinite(obj.ts) ? obj.ts : 0;
    if (obj.kind === 'cancel_drain') {
      return { opId: obj.opId, flushId: obj.flushId, ts, kind: 'cancel_drain', dayKey: obj.dayKey };
    }
    if (obj.kind === 'confirm') {
      return {
        opId: obj.opId,
        flushId: obj.flushId,
        ts,
        kind: 'confirm',
        dayKey: obj.dayKey,
        wasBaseDayPayload: obj.wasBaseDayPayload === true,
      };
    }
    if (obj.kind === 'drain') {
      const rawCounts =
        obj.includedCounts && typeof obj.includedCounts === 'object' && !Array.isArray(obj.includedCounts)
          ? (obj.includedCounts as Record<string, unknown>)
          : {};
      const includedCounts = createEmptyCounts();
      for (const cat of COUNT_MAP_KEYS) includedCounts[cat] = sanitizeCountMap(cat, rawCounts[cat]);
      const lastFlushAt =
        typeof obj.lastFlushAt === 'number' && Number.isFinite(obj.lastFlushAt) && obj.lastFlushAt > 0
          ? obj.lastFlushAt
          : undefined;
      const todayUtc = typeof obj.todayUtc === 'string' && UTC_DAY_RE.test(obj.todayUtc) ? obj.todayUtc : undefined;
      const status: ImmutableDrainStatus | undefined =
        obj.status === 'pending__' || obj.status === 'confirmed' || obj.status === 'cancelled'
          ? obj.status
          : obj.status === 'pending'
            ? 'pending__'
            : undefined;
      return {
        opId: obj.opId,
        flushId: obj.flushId,
        ts,
        kind: 'drain',
        dayKey: obj.dayKey,
        slot: obj.slot === 'current' ? 'current' : 'prior',
        includedCounts,
        includedSample: clampPositiveInt(obj.includedSample, MAX_SAMPLE_VALUE),
        newlyReached: sanitizeReachedList(obj.newlyReached),
        confirmed: obj.confirmed === true || status === 'confirmed',
        ...(status ? { status } : {}),
        wasBaseDayPayload: obj.wasBaseDayPayload === true,
        ...(lastFlushAt !== undefined ? { lastFlushAt } : {}),
        ...(todayUtc ? { todayUtc } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeImmutableLogEntry(
  store: PreferenceStorageLike | null,
  entry: ImmutableLogEntry,
  generationAtStart: number,
): string | null {
  if (!store || !isEnumerableStorage(store)) return null;
  if (
    optOutGeneration !== generationAtStart ||
    usageSummaryDisabledRuntime ||
    !readUsageCounterEnabled(store)
  ) {
    return null;
  }
  try {
    tabLogSeq += 1;
    const key = `${USAGE_SUMMARY_LOG_PREFIX}${tabInstanceToken}_${tabLogSeq}`;
    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      wipeAllSpillAndAckKeys(store);
      return null;
    }
    store.setItem(key, JSON.stringify(entry));
    ownLogKeys.add(key);
    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      removeOrClearStorageKey(store, key);
      ownLogKeys.delete(key);
      wipeAllSpillAndAckKeys(store);
      return null;
    }
    return key;
  } catch {
    return null;
  }
}

/**
 * Update this tab's own exclusive `desk2d_usage_log_v1_<token>_<seq>` entry in-place
 * (`pending__` -> `confirmed` or `cancelled`, identical or shorter JSON byte length, zero extra keys).
 * Falls back to `mode2MemoryLogOverridesByStore` if storage throws `QuotaExceededError`.
 */
function updateOwnImmutableLogEntry(
  store: PreferenceStorageLike | null,
  key: string,
  updatedEntry: ImmutableLogEntry,
  generationAtStart: number,
): boolean {
  if (!store || !isEnumerableStorage(store)) return false;
  if (
    optOutGeneration !== generationAtStart ||
    usageSummaryDisabledRuntime ||
    !readUsageCounterEnabled(store)
  ) {
    removeOrClearStorageKey(store, key);
    ownLogKeys.delete(key);
    mode2MemoryLogOverridesByStore.delete(store);
    wipeAllSpillAndAckKeys(store);
    return false;
  }
  try {
    store.setItem(key, JSON.stringify(updatedEntry));
    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      removeOrClearStorageKey(store, key);
      ownLogKeys.delete(key);
      mode2MemoryLogOverridesByStore.delete(store);
      wipeAllSpillAndAckKeys(store);
      return false;
    }
    mode2MemoryLogOverridesByStore.get(store)?.delete(key);
    return true;
  } catch {
    let overrides = mode2MemoryLogOverridesByStore.get(store);
    if (!overrides) {
      overrides = new Map<string, ImmutableLogEntry>();
      mode2MemoryLogOverridesByStore.set(store, overrides);
    }
    overrides.set(key, updatedEntry);
    return false;
  }
}

function collectImmutableLogEntries(
  store: PreferenceStorageLike,
): { keys: string[]; entries: ImmutableLogEntry[] } {
  const keys = listLogKeysInStorage(store);
  const overrides = mode2MemoryLogOverridesByStore.get(store);
  const entries: ImmutableLogEntry[] = [];
  for (const key of keys) {
    try {
      const override = overrides?.get(key);
      if (override) {
        entries.push(override);
        continue;
      }
      const parsed = parseImmutableLogEntry(store.getItem(key));
      if (parsed) entries.push(parsed);
    } catch {
      // Ignore corrupt log key
    }
  }
  entries.sort((a, b) => a.ts - b.ts || a.opId.localeCompare(b.opId));
  return { keys, entries };
}

function foldImmutableLogOntoEnvelope(
  env: StoredUsageSummaryEnvelope,
  entries: readonly ImmutableLogEntry[],
  referenceTodayUtc?: string,
  recordIds = false,
): boolean {
  if (entries.length === 0) return false;
  const cancelledFlushIds = new Set<string>();
  const confirmedFlushIds = new Set<string>();
  for (const e of entries) {
    if (e.kind === 'cancel_drain') cancelledFlushIds.add(e.flushId);
    else if (e.kind === 'confirm') confirmedFlushIds.add(e.flushId);
    else if (e.kind === 'drain') {
      if (e.status === 'cancelled') cancelledFlushIds.add(e.flushId);
      else if (e.confirmed || e.status === 'confirmed') confirmedFlushIds.add(e.flushId);
    }
  }
  const hasActiveBaseDayDrain = new Set<string>();
  const hadCancelledBaseDayDrain = new Set<string>();
  let mutated = false;
  for (const e of entries) {
    if (e.kind !== 'drain') continue;
    if (cancelledFlushIds.has(e.flushId)) {
      if (e.wasBaseDayPayload) hadCancelledBaseDayDrain.add(e.dayKey);
      if (recordIds) recordAppliedOpId(env, e.opId);
      continue;
    }
    if (e.wasBaseDayPayload) hasActiveBaseDayDrain.add(e.dayKey);
    if (hasAppliedOpId(env, e.opId)) continue;
    const confirmed = e.confirmed || e.status === 'confirmed' || confirmedFlushIds.has(e.flushId);
    const matching = findDayBucket(env, e.dayKey);
    if (matching) {
      subtractFlushedFromBucket(
        matching,
        e.includedCounts,
        e.includedSample,
        e.newlyReached,
        confirmed,
        e.wasBaseDayPayload,
      );
      if (matching !== env.current && !bucketHasPendingActivity(matching)) {
        compactPriorBuckets(env, e.todayUtc ?? referenceTodayUtc);
      }
      mutated = true;
    } else if (confirmed && env.doneDays?.[e.dayKey]) {
      env.doneDays[e.dayKey].sentAny = true;
      if (e.wasBaseDayPayload) env.doneDays[e.dayKey].baseDayConfirmed = true;
      mutated = true;
    }
    if (e.lastFlushAt !== undefined) {
      env.lastFlushAt = Math.max(env.lastFlushAt ?? 0, e.lastFlushAt);
      mutated = true;
    }
    if (recordIds) recordAppliedOpId(env, e.opId);
  }
  for (const e of entries) {
    if (e.kind !== 'confirm') continue;
    if (cancelledFlushIds.has(e.flushId)) {
      if (recordIds) recordAppliedOpId(env, e.opId);
      continue;
    }
    if (hasAppliedOpId(env, e.opId)) continue;
    const matching = findDayBucket(env, e.dayKey);
    if (matching) {
      if (e.wasBaseDayPayload) {
        matching.sentAny = true;
        matching.baseDayConfirmed = true;
      }
      matching.confirmedSentAny = true;
      mutated = true;
    } else if (env.doneDays?.[e.dayKey]) {
      env.doneDays[e.dayKey].sentAny = true;
      if (e.wasBaseDayPayload) env.doneDays[e.dayKey].baseDayConfirmed = true;
      mutated = true;
    }
    if (recordIds) recordAppliedOpId(env, e.opId);
  }
  // If an initial `cont: false` drain failed/cancelled while a sibling `cont: true` succeeded
  // (leaving `baseDayConfirmed === false` with no active base-day drain), allow the next flush
  // to emit a `cont: false` base-day recovery payload without losing `confirmedSentAny` or `reached`.
  for (const dayKey of hadCancelledBaseDayDrain) {
    if (hasActiveBaseDayDrain.has(dayKey)) continue;
    const matching = findDayBucket(env, dayKey);
    if (matching && !matching.baseDayConfirmed && matching.sentAny) {
      matching.sentAny = false;
      mutated = true;
    }
    if (env.doneDays?.[dayKey] && !env.doneDays[dayKey].baseDayConfirmed && env.doneDays[dayKey].sentAny) {
      env.doneDays[dayKey].sentAny = false;
      mutated = true;
    }
  }
  if (recordIds) {
    for (const e of entries) {
      if (e.kind === 'cancel_drain') recordAppliedOpId(env, e.opId);
    }
  }
  return mutated;
}

/**
 * Safely garbage-collect write-once spill/log entries strictly older than the 14-day server window
 * without performing any read-modify-write on `USAGE_SUMMARY_STORAGE_KEY`.
 */
function pruneExpiredCrdtKeys(store: PreferenceStorageLike, todayUtc: string): void {
  if (!isEnumerableStorage(store) || !UTC_DAY_RE.test(todayUtc)) return;
  const refEpochDays = utcDayToEpochDays(todayUtc);
  for (const key of listSpillKeysInStorage(store)) {
    try {
      const deltas = parseSpillDeltas(store.getItem(key));
      if (
        deltas.length === 0 ||
        deltas.every((d) => !UTC_DAY_RE.test(d.day) || refEpochDays - utcDayToEpochDays(d.day) > MAX_RETAINED_PRIOR_DAYS)
      ) {
        removeOrClearStorageKey(store, key);
        ownSpillKeys.delete(key);
      }
    } catch {
      // Ignore storage errors
    }
  }
  for (const key of listLogKeysInStorage(store)) {
    try {
      const parsed = parseImmutableLogEntry(store.getItem(key));
      if (
        !parsed ||
        !UTC_DAY_RE.test(parsed.dayKey) ||
        refEpochDays - utcDayToEpochDays(parsed.dayKey) > MAX_RETAINED_PRIOR_DAYS
      ) {
        removeOrClearStorageKey(store, key);
        ownLogKeys.delete(key);
      }
    } catch {
      // Ignore storage errors
    }
  }
}

/**
 * Persist a deferred reconciliation op into a shared, write-once storage journal key so sibling
 * tabs also apply it before selecting any flush payload (even after the 30s lease expires or
 * if the original tab closes before retrying). Returns the allocated key (or `null` on failure).
 */
function writeImmutableReconciliationEntry(
  store: PreferenceStorageLike | null,
  op: PendingReconciliationOp,
): string | null {
  if (!store || !isEnumerableStorage(store)) return null;
  if (
    optOutGeneration !== op.generation ||
    usageSummaryDisabledRuntime ||
    !readUsageCounterEnabled(store)
  ) {
    return null;
  }
  try {
    tabAckSeq += 1;
    const key = `${USAGE_SUMMARY_ACK_PREFIX}${tabInstanceToken}_${tabAckSeq}`;
    store.setItem(key, JSON.stringify(serializeReconciliationOp(op)));
    ownAckKeys.add(key);
    if (
      optOutGeneration !== op.generation ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      removeOrClearStorageKey(store, key);
      ownAckKeys.delete(key);
      wipeAllSpillAndAckKeys(store);
      return null;
    }
    return key;
  } catch {
    return null;
  }
}

function collectSharedReconciliations(
  store: PreferenceStorageLike,
): { keys: string[]; ops: SerializableReconciliationOp[] } {
  const keys = listAckJournalKeysInStorage(store);
  const ops: SerializableReconciliationOp[] = [];
  for (const key of keys) {
    try {
      const parsed = parseSharedReconciliationOp(store.getItem(key));
      if (parsed) ops.push(parsed);
    } catch {
      // Ignore corrupt journal key
    }
  }
  return { keys, ops };
}

function applyReconciliationOpToEnvelope(
  env: StoredUsageSummaryEnvelope,
  op: SerializableReconciliationOp,
): void {
  if (op.kind === 'keepalive_ack') {
    const matching = findDayBucket(env, op.dayKey);
    if (matching) {
      matching.sentAny = true;
      matching.confirmedSentAny = true;
      if (op.wasBaseDayPayload) {
        matching.baseDayConfirmed = true;
      }
    } else if (env.doneDays?.[op.dayKey]) {
      env.doneDays[op.dayKey].sentAny = true;
      if (op.wasBaseDayPayload) {
        env.doneDays[op.dayKey].baseDayConfirmed = true;
      }
    }
    return;
  }
  if (op.kind === 'rollover_ack') {
    const matching = findDayBucket(env, op.dayKey);
    if (matching) {
      subtractFlushedFromBucket(
        matching,
        op.includedCounts,
        op.includedSample,
        op.newlyReached,
        true,
        op.wasBaseDayPayload,
      );
      if (matching !== env.current && !bucketHasPendingActivity(matching)) {
        compactPriorBuckets(env, op.todayUtc);
      }
    }
    if (op.slot === 'current') {
      env.lastFlushAt = op.nowMs;
    }
    return;
  }
  // keepalive_restore
  let bucket = findDayBucket(env, op.dayKey);
  if (!bucket) {
    bucket = createEmptyDayBucket(op.dayKey, op.prevCtx);
    const doneMarker = env.doneDays?.[op.dayKey];
    bucket.sentAny = op.prevSentAny || Boolean(doneMarker?.baseDayConfirmed);
    bucket.confirmedSentAny = op.prevConfirmedSentAny || Boolean(doneMarker?.sentAny);
    bucket.baseDayConfirmed = op.prevBaseDayConfirmed || Boolean(doneMarker?.baseDayConfirmed);
    bucket.reached = [...op.prevReached];
    if (doneMarker && doneMarker.reached.length > 0) {
      const removeSet = new Set(op.addedReached);
      const merged = new Set(bucket.reached);
      for (const tok of doneMarker.reached) {
        if (!removeSet.has(tok)) merged.add(tok);
      }
      bucket.reached = Array.from(merged);
    }
    if (env.doneDays && Object.prototype.hasOwnProperty.call(env.doneDays, op.dayKey)) {
      delete env.doneDays[op.dayKey];
      if (Object.keys(env.doneDays).length === 0) delete env.doneDays;
    }
    mergeCountsInto(bucket.counts, op.flushedCounts);
    bucket.ctx.sample = Math.min(MAX_SAMPLE_VALUE, bucket.ctx.sample + op.flushedSample);
    if (op.slot === 'prior' || (env.current && env.current.day > op.dayKey)) {
      enqueuePriorBucket(env, bucket, env.current?.day);
    } else {
      env.current = bucket;
    }
    return;
  }
  mergeContextInto(bucket.ctx, op.prevCtx, 0);
  if (op.addedReached.length > 0) {
    const removeSet = new Set(op.addedReached);
    bucket.reached = bucket.reached.filter((tok) => !removeSet.has(tok));
  }
  if (!op.prevSentAny && !bucket.baseDayConfirmed) {
    bucket.sentAny = false;
  }
  mergeCountsInto(bucket.counts, op.flushedCounts);
  bucket.ctx.sample = Math.min(MAX_SAMPLE_VALUE, bucket.ctx.sample + op.flushedSample);
}

function finalizeCommittedReconciliations(
  ops: readonly PendingReconciliationOp[],
  store: PreferenceStorageLike | null,
): void {
  if (ops.length === 0) return;
  const committedIds = new Set(ops.map((op) => op.opId));
  pendingReconciliations = pendingReconciliations.filter((op) => !committedIds.has(op.opId));
  for (const op of ops) {
    if (op.kind === 'rollover_ack') {
      const stillPendingForDay = pendingReconciliations.some(
        (other) => other.kind === 'rollover_ack' && other.dayKey === op.dayKey,
      );
      if (!stillPendingForDay) {
        summaryInFlightDays.delete(op.dayKey);
      }
      if (op.rolloverLeaseToken) {
        releaseSummaryLease(store, op.rolloverLeaseToken);
      }
    }
  }
}

function enqueuePendingReconciliation(
  op: PendingReconciliationOp,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): void {
  if (op.generation !== optOutGeneration || usageSummaryDisabledRuntime) return;
  // Persist immediately to an authoritative shared write-once journal key so sibling tabs also apply
  // it before selecting any payload, and record `persistedToSharedKey` so this tab never re-applies
  // the local copy after a sibling consumes and deletes the shared key!
  const sharedKey = writeImmutableReconciliationEntry(op.store, op);
  op.persistedToSharedKey = sharedKey;
  pendingReconciliations.push(op);
  scheduleReconciliationRetry(op.store, envOpts);
}

function scheduleReconciliationRetry(
  store: PreferenceStorageLike | null,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): void {
  if (reconciliationTimer !== null || pendingReconciliations.length === 0) return;
  reconciliationTimer = setTimeout(() => {
    reconciliationTimer = null;
    if (pendingReconciliations.length === 0) return;
    const gen = optOutGeneration;
    const locks = getBrowserWebLocks(store, envOpts);
    const run = (hasWebLock: boolean) => {
      const outcome = mutateEnvelopeAtomically(store, gen, () => false, { alreadyHoldingWebLock: hasWebLock });
      if (outcome === 'contended' && pendingReconciliations.length > 0) {
        scheduleReconciliationRetry(store, envOpts);
      }
    };
    if (locks) {
      void locks
        .request(SUMMARY_WEB_LOCK_NAME, { mode: 'exclusive' }, async () => {
          run(true);
        })
        .catch(() => {
          run(false);
        });
    } else {
      run(false);
    }
  }, CONTENTION_RETRY_PERSIST_MS);
}

function readEnvelopeFromStorage(storage?: PreferenceStorageLike | null): StoredUsageSummaryEnvelope {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) {
    return memoryEnvelopeNullStorage ? cloneEnvelope(memoryEnvelopeNullStorage) : { v: 1, rev: 0 };
  }
  if (memoryEnvelopeByStorage.has(store)) {
    return cloneEnvelope(memoryEnvelopeByStorage.get(store)!);
  }
  try {
    const raw = store.getItem(USAGE_SUMMARY_STORAGE_KEY);
    if (!raw || !raw.trim()) return { v: 1, rev: 0 };
    return sanitizeEnvelope(JSON.parse(raw));
  } catch {
    return { v: 1, rev: 0 };
  }
}

function writeEnvelopeToStorage(
  env: StoredUsageSummaryEnvelope,
  storage?: PreferenceStorageLike | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const clean = cloneEnvelope(env);
  if (!store) {
    memoryEnvelopeNullStorage = clean;
    return;
  }
  try {
    store.setItem(USAGE_SUMMARY_STORAGE_KEY, JSON.stringify(clean));
    memoryEnvelopeByStorage.delete(store);
  } catch {
    memoryEnvelopeByStorage.set(store, clean);
  }
}

function parseMutexRecord(raw: string | null): { token: string; exp: number } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { token?: unknown; exp?: unknown };
    if (
      parsed &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed.exp === 'number' &&
      Number.isFinite(parsed.exp)
    ) {
      return { token: parsed.token, exp: parsed.exp };
    }
  } catch {
    // Ignore corrupt mutex
  }
  return null;
}

function isMutexActive(rec: { token: string; exp: number } | null, wallNowMs: number): boolean {
  return Boolean(
    rec &&
      rec.exp > wallNowMs &&
      rec.exp <= wallNowMs + STORAGE_MUTEX_TTL_MS + SUMMARY_LEASE_SKEW_TOLERANCE_MS,
  );
}

/**
 * Lamport (1987) 2-register fast mutual exclusion splitter over individually atomic
 * `getItem`/`setItem` operations (`X` and `Y`).
 *
 * Safety invariants:
 * - Step 3 stamps a fresh `Date.now() + STORAGE_MUTEX_TTL_MS` deadline so a paused worker
 *   can never overwrite an active `Y` with an already-expired timestamp.
 * - A loser at Step 2 or Step 4 NEVER clears `Y` (eliminating any ABA clear of another
 *   owner's critical section); stray loser `Y` self-expires within `STORAGE_MUTEX_TTL_MS`
 *   (200 ms) while async/debounced retries recover automatically.
 * - `releaseStorageMutex` only clears `Y` when `Y.token === token`, so a stalled owner
 *   waking past TTL can never delete a subsequent owner's lock.
 */
function tryAcquireStorageMutex(store: PreferenceStorageLike): { token: string; exp: number } | null {
  const startNowMs = Date.now();
  storageMutexSeq += 1;
  const token = `${startNowMs}:${storageMutexSeq}:${Math.random().toString(36).slice(2, 10)}`;
  try {
    // 1) Announce intent in X
    store.setItem(
      USAGE_SUMMARY_MUTEX_X_KEY,
      JSON.stringify({ token, exp: startNowMs + STORAGE_MUTEX_TTL_MS }),
    );
    // 2) If Y is actively held, back off immediately without touching Y
    const yBefore = parseMutexRecord(store.getItem(USAGE_SUMMARY_MUTEX_Y_KEY));
    if (isMutexActive(yBefore, Date.now())) {
      return null;
    }
    // 3) Claim Y with a freshly computed TTL deadline
    const yExp = Date.now() + STORAGE_MUTEX_TTL_MS;
    store.setItem(
      USAGE_SUMMARY_MUTEX_Y_KEY,
      JSON.stringify({ token, exp: yExp }),
    );
    // 4) Re-check X: if another worker wrote X after step 1, we lost the splitter -> abort without touching Y!
    const xAfter = parseMutexRecord(store.getItem(USAGE_SUMMARY_MUTEX_X_KEY));
    if (xAfter?.token !== token) {
      return null;
    }
    return { token, exp: yExp };
  } catch {
    // Quota / read-only storage fallback: allow in-memory mutation
    return { token: 'mem', exp: Number.POSITIVE_INFINITY };
  }
}

function releaseStorageMutex(store: PreferenceStorageLike, token: string): void {
  if (token === 'mem') return;
  try {
    if (parseMutexRecord(store.getItem(USAGE_SUMMARY_MUTEX_X_KEY))?.token === token) {
      removeOrClearStorageKey(store, USAGE_SUMMARY_MUTEX_X_KEY);
    }
    if (parseMutexRecord(store.getItem(USAGE_SUMMARY_MUTEX_Y_KEY))?.token === token) {
      removeOrClearStorageKey(store, USAGE_SUMMARY_MUTEX_Y_KEY);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function applyDeltaToEnvelope(env: StoredUsageSummaryEnvelope, delta: PendingDeltaState): void {
  let target: StoredUsageDayBucket;
  if (env.current && env.current.day === delta.day) {
    target = env.current;
  } else if (env.current && env.current.day < delta.day) {
    const expiredCurrent = env.current;
    target = createEmptyDayBucket(delta.day, delta.ctxPatch);
    hydrateBucketFromDoneDays(env, target);
    env.current = target;
    enqueuePriorBucket(env, expiredCurrent, delta.day);
  } else if (env.current && env.current.day > delta.day) {
    const existingPrior = findDayBucket(env, delta.day);
    if (existingPrior) {
      target = existingPrior;
    } else {
      target = createEmptyDayBucket(delta.day, delta.ctxPatch);
      hydrateBucketFromDoneDays(env, target);
      mergeCountsInto(target.counts, delta.counts);
      mergeContextInto(target.ctx, delta.ctxPatch, delta.sampleDelta);
      enqueuePriorBucket(env, target, env.current.day);
      return;
    }
  } else {
    target = createEmptyDayBucket(delta.day, delta.ctxPatch);
    hydrateBucketFromDoneDays(env, target);
    env.current = target;
  }

  mergeCountsInto(target.counts, delta.counts);
  mergeContextInto(target.ctx, delta.ctxPatch, delta.sampleDelta);
}

function requeueDeltas(deltas: readonly PendingDeltaState[]): void {
  for (const delta of deltas) {
    if (!delta.dirty) continue;
    const existing = pendingDeltasByDay.get(delta.day);
    if (!existing) {
      const copy: PendingDeltaState = {
        day: delta.day,
        counts: createEmptyCounts(),
        ctxPatch: { ...delta.ctxPatch },
        sampleDelta: delta.sampleDelta,
        dirty: true,
      };
      mergeCountsInto(copy.counts, delta.counts);
      pendingDeltasByDay.set(delta.day, copy);
      continue;
    }
    mergeCountsInto(existing.counts, delta.counts);
    if (typeof delta.ctxPatch.preview === 'boolean' && existing.ctxPatch.preview === undefined) {
      existing.ctxPatch.preview = delta.ctxPatch.preview;
    }
    if (delta.ctxPatch.theme && !existing.ctxPatch.theme) {
      existing.ctxPatch.theme = delta.ctxPatch.theme;
    }
    if (delta.ctxPatch.units && !existing.ctxPatch.units) {
      existing.ctxPatch.units = delta.ctxPatch.units;
    }
    if (delta.ctxPatch.size) {
      const prev = existing.ctxPatch.size;
      if (!prev || SIZE_BUCKET_RANK[delta.ctxPatch.size] >= SIZE_BUCKET_RANK[prev]) {
        existing.ctxPatch.size = delta.ctxPatch.size;
      }
    }
    existing.sampleDelta = Math.min(MAX_SAMPLE_VALUE, existing.sampleDelta + delta.sampleDelta);
    existing.dirty = true;
  }
}

function takeAllPendingDeltasSorted(): PendingDeltaState[] {
  if (pendingDeltasByDay.size === 0) return [];
  const entries = Array.from(pendingDeltasByDay.values())
    .filter((d) => d.dirty)
    .sort((a, b) => a.day.localeCompare(b.day));
  pendingDeltasByDay.clear();
  return entries;
}

type MutateEnvelopeOutcome = 'written' | 'aborted' | 'contended' | 'disabled';

/**
 * Single-shot mutually exclusive read-modify-write on the shared summary envelope.
 * - Executes `mutator(env)` AT MOST ONCE (never re-runs side-effecting mutators).
 * - When `alreadyHoldingWebLock` is true, serialization is guaranteed by the browser/host
 *   exclusive Web Lock (immune to arbitrary process suspension — no TTL expiry).
 * - When Web Locks is unavailable, uses Lamport's 2-register splitter (`X`, `Y`) PLUS a
 *   pre-write ownership/deadline/snapshot fence so a paused owner waking after TTL expiration
 *   aborts cleanly (`'contended'`) instead of overwriting another tab's committed data.
 * - Sweeps any isolated per-tab `exit` spill keys and applies any deferred post-fetch
 *   reconciliations (`pendingReconciliations`) inside the same atomic transaction.
 * - Re-checks `readUsageCounterEnabled(store)` immediately before AND after writing so
 *   a concurrent opt-out can never be resurrected by a stale writer.
 */
function mutateEnvelopeAtomically(
  storage: PreferenceStorageLike | null | undefined,
  generationAtStart: number,
  mutator: (env: StoredUsageSummaryEnvelope) => boolean | void,
  opts?: { alreadyHoldingWebLock?: boolean },
): MutateEnvelopeOutcome {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (
    optOutGeneration !== generationAtStart ||
    usageSummaryDisabledRuntime ||
    !readUsageCounterEnabled(store)
  ) {
    return 'disabled';
  }

  const matchingReconciliations = pendingReconciliations.filter(
    (op) => op.generation === generationAtStart && op.store === store,
  );

  if (!store) {
    const env = readEnvelopeFromStorage(null);
    let dirty = false;
    for (const op of matchingReconciliations) {
      applyReconciliationOpToEnvelope(env, op);
      dirty = true;
    }
    const mutResult = mutator(env);
    if (mutResult !== false) dirty = true;
    if (!dirty) return 'aborted';
    if (optOutGeneration !== generationAtStart || usageSummaryDisabledRuntime) return 'disabled';
    env.rev = (env.rev ?? 0) + 1;
    writeEnvelopeToStorage(env, null);
    finalizeCommittedReconciliations(matchingReconciliations, null);
    return 'written';
  }

  const hasWebLock = opts?.alreadyHoldingWebLock === true;
  // Always acquire the fast synchronous storage mutex (even while holding a Web Lock)
  // so a synchronous `pagehide` (`mode: 'exit'`) flush cannot race a sibling tab's
  // Web-Lock-guarded mutation on `USAGE_SUMMARY_STORAGE_KEY`.
  const mutex = tryAcquireStorageMutex(store);
  if (!mutex) {
    return 'contended';
  }

  try {
    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      return 'disabled';
    }

    let rawBefore: string | null = null;
    let env: StoredUsageSummaryEnvelope;
    const fromMemFallback = memoryEnvelopeByStorage.has(store);
    if (fromMemFallback) {
      env = cloneEnvelope(memoryEnvelopeByStorage.get(store)!);
    } else {
      try {
        rawBefore = store.getItem(USAGE_SUMMARY_STORAGE_KEY);
        env = rawBefore && rawBefore.trim() ? sanitizeEnvelope(JSON.parse(rawBefore)) : { v: 1, rev: 0 };
      } catch {
        env = { v: 1, rev: 0 };
      }
    }

    let dirty = false;

    // 1) Sweep any write-once immutable delta entries (exit spills & enumerable fallback recorder entries)
    const swept = collectSpillDeltas(store);
    if (swept.deltas.length > 0) {
      for (const d of swept.deltas) {
        applyDeltaToEnvelope(env, d);
      }
      dirty = true;
    }

    // 1b) Fold any write-once immutable CRDT log entries (`drain` / `confirm` / `cancel_drain`)
    const sweptLog = collectImmutableLogEntries(store);
    if (sweptLog.entries.length > 0) {
      if (foldImmutableLogOntoEnvelope(env, sweptLog.entries, undefined, true)) {
        dirty = true;
      }
    }

    // 2) Sweep shared immutable reconciliation journal entries + non-mirrored local pending reconciliations,
    //    strictly deduplicated against durable `env.appliedOpIds`!
    //    When `op.persistedToSharedKey` is set, the shared key is the SINGLE authoritative record:
    //    if a sibling tab already consumed & deleted that key, we NEVER re-apply the local copy!
    const sharedAck = collectSharedReconciliations(store);
    const sharedKeySet = new Set(sharedAck.keys);
    const seenOpIds = new Set<string>(env.appliedOpIds ?? []);
    const combinedReconciliations: SerializableReconciliationOp[] = [];
    for (const op of sharedAck.ops) {
      if (!seenOpIds.has(op.opId)) {
        seenOpIds.add(op.opId);
        combinedReconciliations.push(op);
      }
    }
    const alreadyConsumedBySibling: PendingReconciliationOp[] = [];
    for (const op of matchingReconciliations) {
      if (op.persistedToSharedKey) {
        if (!sharedKeySet.has(op.persistedToSharedKey)) {
          alreadyConsumedBySibling.push(op);
        }
        continue;
      }
      if (!seenOpIds.has(op.opId)) {
        seenOpIds.add(op.opId);
        combinedReconciliations.push(op);
      } else {
        alreadyConsumedBySibling.push(op);
      }
    }
    if (combinedReconciliations.length > 0) {
      for (const op of combinedReconciliations) {
        applyReconciliationOpToEnvelope(env, op);
        recordAppliedOpId(env, op.opId);
      }
      dirty = true;
    }

    const mutResult = mutator(env);
    if (mutResult !== false) dirty = true;

    // 3) Ownership/TTL/snapshot fence for non-Web-Lock fallback runs BEFORE `if (!dirty)` so even
    //    read-only rollover prepares abort cleanly as `'contended'` if paused past TTL!
    if (!hasWebLock && mutex && mutex.token !== 'mem' && !fromMemFallback) {
      try {
        const yNow = parseMutexRecord(store.getItem(USAGE_SUMMARY_MUTEX_Y_KEY));
        const rawNow = store.getItem(USAGE_SUMMARY_STORAGE_KEY);
        if (!yNow || yNow.token !== mutex.token || Date.now() >= mutex.exp || rawNow !== rawBefore) {
          return 'contended';
        }
      } catch {
        // Quota/storage read error falls through to memory fallback
      }
    }

    if (!dirty) {
      if (swept.keys.length > 0) {
        for (const k of swept.keys) {
          removeOrClearStorageKey(store, k);
          ownSpillKeys.delete(k);
        }
        mode2TabDeltasByStore.delete(store);
      }
      if (sweptLog.keys.length > 0) {
        for (const k of sweptLog.keys) {
          removeOrClearStorageKey(store, k);
          ownLogKeys.delete(k);
        }
        mode2MemoryLogOverridesByStore.delete(store);
      }
      if (sharedAck.keys.length > 0) {
        for (const k of sharedAck.keys) {
          removeOrClearStorageKey(store, k);
          ownAckKeys.delete(k);
        }
      }
      if (alreadyConsumedBySibling.length > 0) {
        finalizeCommittedReconciliations(alreadyConsumedBySibling, store);
      }
      return 'aborted';
    }

    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      memoryEnvelopeByStorage.delete(store);
      mode2TabDeltasByStore.delete(store);
      mode2MemoryLogOverridesByStore.delete(store);
      removeOrClearStorageKey(store, USAGE_SUMMARY_STORAGE_KEY);
      wipeAllSpillAndAckKeys(store);
      return 'disabled';
    }

    env.rev = (env.rev ?? 0) + 1;
    writeEnvelopeToStorage(env, store);

    if (swept.keys.length > 0) {
      for (const k of swept.keys) {
        removeOrClearStorageKey(store, k);
        ownSpillKeys.delete(k);
      }
      mode2TabDeltasByStore.delete(store);
    }
    if (sweptLog.keys.length > 0) {
      for (const k of sweptLog.keys) {
        removeOrClearStorageKey(store, k);
        ownLogKeys.delete(k);
      }
      mode2MemoryLogOverridesByStore.delete(store);
    }
    if (sharedAck.keys.length > 0) {
      for (const k of sharedAck.keys) {
        removeOrClearStorageKey(store, k);
        ownAckKeys.delete(k);
      }
    }

    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(store)
    ) {
      memoryEnvelopeByStorage.delete(store);
      mode2TabDeltasByStore.delete(store);
      mode2MemoryLogOverridesByStore.delete(store);
      removeOrClearStorageKey(store, USAGE_SUMMARY_STORAGE_KEY);
      wipeAllSpillAndAckKeys(store);
      return 'disabled';
    }

    finalizeCommittedReconciliations(matchingReconciliations, store);
    return 'written';
  } finally {
    if (mutex) {
      releaseStorageMutex(store, mutex.token);
    }
  }
}

async function mutateEnvelopeWithRetryAsync(
  storage: PreferenceStorageLike | null | undefined,
  generationAtStart: number,
  mutator: (env: StoredUsageSummaryEnvelope) => boolean | void,
  maxRetries = POST_FETCH_ACK_MAX_RETRIES,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): Promise<MutateEnvelopeOutcome> {
  const locks = getBrowserWebLocks(storage, envOpts);
  if (locks) {
    try {
      return await locks.request(SUMMARY_WEB_LOCK_NAME, { mode: 'exclusive' }, async () =>
        mutateEnvelopeAtomically(storage, generationAtStart, mutator, { alreadyHoldingWebLock: true }),
      );
    } catch {
      // Fall back to Lamport mutex retries if Web Locks rejects
    }
  }
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const outcome = mutateEnvelopeAtomically(storage, generationAtStart, mutator);
    if (outcome !== 'contended') return outcome;
    if (attempt < maxRetries) {
      await sleepMs(CONTENTION_RETRY_PERSIST_MS);
    }
  }
  return 'contended';
}

function isRecordingAllowed(opts?: UpdateTelemetryEnvironmentOptions): boolean {
  const mergedOpts = opts ?? configuredEnvOpts;
  if (usageSummaryDisabledRuntime) return false;
  if (!readUsageCounterEnabled(mergedOpts?.storage)) return false;
  if (configuredRuntime === 'unknown' && !mergedOpts?.allowLoopback) {
    return false;
  }
  const hasCustomFetch = typeof mergedOpts?.fetchFn === 'function';
  if (
    shouldSkipTelemetryEnvironment(configuredRuntime === 'unknown' ? 'web' : configuredRuntime, {
      allowLoopback: mergedOpts?.allowLoopback,
      telemetryDisabledByEnv: mergedOpts?.telemetryDisabledByEnv,
      hasCustomFetch,
      windowLike: mergedOpts?.windowLike,
      navigatorLike: mergedOpts?.navigatorLike,
    })
  ) {
    return false;
  }
  return true;
}

function ensurePendingDelta(
  day: string,
  storage?: PreferenceStorageLike | null,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): PendingDeltaState {
  // If any earlier day is buffered and we are in sync fallback mode (no Web Locks), attempt to persist it first;
  // if contended or when Web Locks are active, it remains safely buffered in `pendingDeltasByDay`!
  const effectiveStorage = storage === undefined ? configuredEnvOpts?.storage : storage;
  const hasOtherDay = Array.from(pendingDeltasByDay.keys()).some((d) => d !== day);
  if (hasOtherDay && !getBrowserWebLocks(effectiveStorage, envOpts)) {
    persistPendingDeltaNow(effectiveStorage);
  }
  let delta = pendingDeltasByDay.get(day);
  if (!delta) {
    delta = {
      day,
      counts: createEmptyCounts(),
      ctxPatch: latestContextSnapshot ? { ...latestContextSnapshot } : {},
      sampleDelta: 0,
      dirty: false,
    };
    pendingDeltasByDay.set(day, delta);
  }
  return delta;
}

function schedulePendingPersist(
  delayMs = DEBOUNCE_PERSIST_MS,
  storageOverride?: PreferenceStorageLike | null,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): void {
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const effectiveStorage = storageOverride === undefined ? configuredEnvOpts?.storage : storageOverride;
    const locks = getBrowserWebLocks(effectiveStorage, envOpts);
    if (locks) {
      void locks
        .request(SUMMARY_WEB_LOCK_NAME, { mode: 'exclusive' }, async () => {
          persistPendingDeltaInternal(effectiveStorage, true, envOpts);
        })
        .catch(() => {
          persistPendingDeltaInternal(effectiveStorage, false, envOpts);
        });
      return;
    }
    persistPendingDeltaInternal(effectiveStorage, false, envOpts);
  }, delayMs);
}

function persistPendingDeltaInternal(
  storage: PreferenceStorageLike | null | undefined,
  alreadyHoldingWebLock: boolean,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): void {
  clearPendingTimer();
  const deltas = takeAllPendingDeltasSorted();
  const effectiveStorage = storage === undefined ? configuredEnvOpts?.storage : storage;
  const resolvedStore = effectiveStorage === undefined ? getDefaultStorage() : effectiveStorage;
  const generationAtStart = optOutGeneration;
  if (usageSummaryDisabledRuntime || !readUsageCounterEnabled(effectiveStorage)) return;

  // Without an exclusive Web Lock on enumerable `Storage` (`window.localStorage`), recorders NEVER
  // perform shared-envelope RMW on `USAGE_SUMMARY_STORAGE_KEY`: each tab writes strictly to its own
  // bounded cumulative per-`(tabInstanceToken, day)` key (`<= 1` key per tab × day), preventing
  // unbounded `localStorage` growth while staying 100% immune to cross-tab overwrites under pauses.
  // Non-enumerable 3-method stores without Web Locks are single-collector environments and persist
  // directly through `mutateEnvelopeAtomically`.
  if (!alreadyHoldingWebLock && resolvedStore && isEnumerableStorage(resolvedStore)) {
    if (deltas.length === 0) return;
    if (writeMode2CumulativeDeltas(resolvedStore, deltas, generationAtStart)) {
      return;
    }
    // Storage quota / write error fallback: retain cleanly in per-storage memory envelope
    if (
      optOutGeneration !== generationAtStart ||
      usageSummaryDisabledRuntime ||
      !readUsageCounterEnabled(resolvedStore)
    ) {
      return;
    }
    const memEnv = readEnvelopeFromStorage(resolvedStore);
    for (const d of deltas) applyDeltaToEnvelope(memEnv, d);
    memoryEnvelopeByStorage.set(resolvedStore, memEnv);
    return;
  }

  const hasSpills = Boolean(resolvedStore && listSpillKeysInStorage(resolvedStore).length > 0);
  const hasLogs = Boolean(resolvedStore && listLogKeysInStorage(resolvedStore).length > 0);
  const hasAcks = Boolean(resolvedStore && listAckJournalKeysInStorage(resolvedStore).length > 0);
  if (deltas.length === 0 && pendingReconciliations.length === 0 && !hasSpills && !hasLogs && !hasAcks) return;

  const outcome = mutateEnvelopeAtomically(
    effectiveStorage,
    generationAtStart,
    (env) => {
      if (deltas.length === 0) return false;
      for (const d of deltas) {
        applyDeltaToEnvelope(env, d);
      }
      return true;
    },
    { alreadyHoldingWebLock },
  );

  if (outcome === 'contended') {
    if (deltas.length > 0) {
      requeueDeltas(deltas);
      schedulePendingPersist(CONTENTION_RETRY_PERSIST_MS, effectiveStorage, envOpts);
    }
  }
}

/**
 * Commit all buffered in-memory per-day deltas into storage.
 * When called without an active Web Lock, falls back to Lamport 2-register mutex + pre-write fence.
 * If contended by another worker/tab, all unpersisted day deltas remain safely buffered in
 * `pendingDeltasByDay` and are retried shortly so zero counts are ever dropped.
 */
export function persistPendingDeltaNow(storage?: PreferenceStorageLike | null): void {
  persistPendingDeltaInternal(storage, false, configuredEnvOpts);
}

function commitOrScheduleDelta(envOpts?: UpdateTelemetryEnvironmentOptions): void {
  const effectiveStorage = envOpts?.storage === undefined ? configuredEnvOpts?.storage : envOpts.storage;
  const locks = getBrowserWebLocks(effectiveStorage, envOpts);
  if (locks) {
    if (envOpts?.storage !== undefined) {
      // Explicit env storage with Web Locks: serialize every writer immediately through the exclusive Web Lock
      void locks
        .request(SUMMARY_WEB_LOCK_NAME, { mode: 'exclusive' }, async () => {
          persistPendingDeltaInternal(effectiveStorage, true, envOpts);
        })
        .catch(() => {
          persistPendingDeltaInternal(effectiveStorage, false, envOpts);
        });
    } else {
      schedulePendingPersist(DEBOUNCE_PERSIST_MS, effectiveStorage, envOpts);
    }
    return;
  }
  if (envOpts?.storage !== undefined) {
    persistPendingDeltaInternal(envOpts.storage, false, envOpts);
  } else {
    schedulePendingPersist(DEBOUNCE_PERSIST_MS, undefined, envOpts);
  }
}

function recordCountInternal(
  cat: CountMapCategory,
  key: string,
  nowMs?: number,
  opts?: UpdateTelemetryEnvironmentOptions,
): boolean {
  if (!isRecordingAllowed(opts)) return false;
  if (!isAllowedKeyForCategory(cat, key)) return false;
  const day = formatUtcDayKey(new Date(typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()));
  const delta = ensurePendingDelta(day, opts?.storage, opts);
  delta.counts[cat][key] = Math.min(MAX_COUNT_VALUE, (delta.counts[cat][key] ?? 0) + 1);
  delta.dirty = true;
  commitOrScheduleDelta(opts);
  return true;
}

/**
 * Configure the active runtime & environment options once during app startup (from `appUpdater.ts`).
 */
export function configureUsageAnalyticsRuntime(
  runtime: UpdateTelemetryRuntime,
  opts?: UpdateTelemetryEnvironmentOptions,
): void {
  configuredRuntime = normalizeTelemetryRuntime(runtime);
  configuredEnvOpts = opts;
  usageSummaryDisabledRuntime = !readUsageCounterEnabled(opts?.storage);
}

/**
 * Immediately wipe all local usage summary buffers and storage when the user turns OFF
 * the anonymous daily usage counter in Settings.
 */
export function syncUsageSummaryState(
  enabled: boolean,
  storage?: PreferenceStorageLike | null,
): void {
  usageSummaryDisabledRuntime = !enabled;
  if (enabled) return;
  optOutGeneration += 1;
  clearPendingTimer();
  clearReconciliationTimer();
  pendingDeltasByDay.clear();
  pendingReconciliations = [];
  summaryInFlightDays.clear();
  summaryLastFailureAt = 0;
  memoryEnvelopeNullStorage = null;

  const store = storage === undefined ? (configuredEnvOpts?.storage ?? getDefaultStorage()) : storage;
  if (store) {
    memoryEnvelopeByStorage.delete(store);
    mode2TabDeltasByStore.delete(store);
    mode2MemoryLogOverridesByStore.delete(store);
    removeOrClearStorageKey(store, USAGE_SUMMARY_STORAGE_KEY);
    removeOrClearStorageKey(store, USAGE_SUMMARY_INFLIGHT_STORAGE_KEY);
    removeOrClearStorageKey(store, USAGE_SUMMARY_MUTEX_X_KEY);
    removeOrClearStorageKey(store, USAGE_SUMMARY_MUTEX_Y_KEY);
    wipeAllSpillAndAckKeys(store);
  }

  const locks = getBrowserWebLocks(storage === undefined ? configuredEnvOpts?.storage : storage, configuredEnvOpts);
  if (locks && store) {
    const gen = optOutGeneration;
    void locks
      .request(SUMMARY_WEB_LOCK_NAME, { mode: 'exclusive' }, async () => {
        if (optOutGeneration !== gen && readUsageCounterEnabled(store)) return;
        if (!readUsageCounterEnabled(store)) {
          memoryEnvelopeByStorage.delete(store);
          mode2TabDeltasByStore.delete(store);
          mode2MemoryLogOverridesByStore.delete(store);
          removeOrClearStorageKey(store, USAGE_SUMMARY_STORAGE_KEY);
          removeOrClearStorageKey(store, USAGE_SUMMARY_INFLIGHT_STORAGE_KEY);
          removeOrClearStorageKey(store, USAGE_SUMMARY_MUTEX_X_KEY);
          removeOrClearStorageKey(store, USAGE_SUMMARY_MUTEX_Y_KEY);
          wipeAllSpillAndAckKeys(store);
        }
      })
      .catch(() => {
        // Ignore restricted Web Locks contexts
      });
  }
}

/** Record an executed canonical CAD command + its owning feature group + input entry surface. */
export function recordUsageCommand(
  canonicalCommand: string,
  source: UsageInputSource = 'ribbon',
  opts?: { isCustomLisp?: boolean; nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  const envOpts = opts?.env;
  if (!isRecordingAllowed(envOpts)) return false;

  const normalizedSource: UsageInputSource = ALLOWED_USAGE_INPUT_SOURCES.has(source) ? source : 'ribbon';
  let cmdKey: string;
  let groupId: string;

  if (opts?.isCustomLisp) {
    cmdKey = 'LISP_RUN';
    groupId = 'automation_scripting';
  } else {
    const raw = canonicalCommand.trim().toUpperCase();
    cmdKey = raw === 'U' ? 'UNDO' : raw;
    if (!ALLOWED_USAGE_COMMANDS.has(cmdKey)) return false;
    groupId = getFeatureForCommand(cmdKey).id;
    if (!ALLOWED_USAGE_FEATURE_GROUPS.has(groupId)) groupId = 'core_drafting';
  }

  const day = formatUtcDayKey(
    new Date(typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()),
  );
  const delta = ensurePendingDelta(day, envOpts?.storage, envOpts);
  delta.counts.c[cmdKey] = Math.min(MAX_COUNT_VALUE, (delta.counts.c[cmdKey] ?? 0) + 1);
  delta.counts.g[groupId] = Math.min(MAX_COUNT_VALUE, (delta.counts.g[groupId] ?? 0) + 1);
  delta.counts.in[normalizedSource] = Math.min(MAX_COUNT_VALUE, (delta.counts.in[normalizedSource] ?? 0) + 1);
  delta.dirty = true;
  commitOrScheduleDelta(envOpts);
  return true;
}

/** Record a file open/import format enum (never filenames/paths). */
export function recordUsageFileOpen(
  formatOrFileName: string,
  opts?: { isSample?: boolean; nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  const envOpts = opts?.env;
  if (!isRecordingAllowed(envOpts)) return false;
  const day = formatUtcDayKey(
    new Date(typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()),
  );
  const delta = ensurePendingDelta(day, envOpts?.storage, envOpts);
  progress(opts?.isSample?'sample':'own_file');
  if (opts?.isSample) {
    delta.sampleDelta = Math.min(MAX_SAMPLE_VALUE, delta.sampleDelta + 1);
  } else {
    const fmt = normalizeOpenFileFormat(formatOrFileName);
    delta.counts.of[fmt] = Math.min(MAX_COUNT_VALUE, (delta.counts.of[fmt] ?? 0) + 1);
  }
  delta.dirty = true;
  commitOrScheduleDelta(envOpts);
  return true;
}

/** Record a file save/export format enum (never filenames/paths). */
export function recordUsageFileExport(
  formatOrFileName: string,
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  const fmt = normalizeExportFileFormat(formatOrFileName);
  return recordCountInternal('ef', fmt, opts?.nowMs, opts?.env);
}

/** Record an F1 Help article view (strictly allowlisted article IDs only). */
export function recordUsageHelpArticle(
  articleId: string,
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  return recordCountInternal('h', articleId.trim(), opts?.nowMs, opts?.env);
}

/** Record opening a tracked workflow/studio modal. */
export function recordUsageWorkflowOpen(
  workflowId: string,
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  return recordCountInternal('so', workflowId.trim(), opts?.nowMs, opts?.env);
}

/** Record completing/applying/exporting from a tracked workflow/studio modal. */
export function recordUsageWorkflowDone(
  workflowId: string,
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  if(workflowId==='nesting'||workflowId==='compare'||workflowId==='plot') progress(workflowId);
  if(workflowId==='laserClean') progress('laser');
  return recordCountInternal('sd', workflowId.trim(), opts?.nowMs, opts?.env);
}

/** Record an Academy Mode counter (fixed keys only, never a film, command or address). */
export function recordUsageAcademy(
  key: UsageAcademyKey,
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  return recordCountInternal('ac', typeof key === 'string' ? key.trim() : '', opts?.nowMs, opts?.env);
}

/** Record a friction / empty / import-error enum (never free text or error messages). */
export function recordUsageFriction(
  frictionKey: UsageFrictionKey,
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  progress('friction');
  return recordCountInternal('se', frictionKey, opts?.nowMs, opts?.env);
}

/**
 * Update the coarse workspace context snapshot (preview toggle, theme, units, peak entity size).
 * Stored in memory and merged onto active day buckets (never triggers idle-boot `localStorage` writes
 * when zero user actions have occurred, and seeds new UTC day buckets automatically across midnight).
 */
export function recordUsageContextSnapshot(
  snapshot: {
    preview?: boolean;
    theme?: UsageThemeCode;
    units?: string;
    entityCount?: number;
  },
  opts?: { nowMs?: number; env?: UpdateTelemetryEnvironmentOptions },
): boolean {
  const envOpts = opts?.env;
  if (!isRecordingAllowed(envOpts)) return false;

  const patch: Partial<UsageContextSnapshot> = {};
  if (typeof snapshot.preview === 'boolean') patch.preview = snapshot.preview;
  if (snapshot.theme === 'dark' || snapshot.theme === 'light') patch.theme = snapshot.theme;
  if (snapshot.units !== undefined) patch.units = normalizeUsageUnits(snapshot.units);
  if (typeof snapshot.entityCount === 'number') {
    patch.size = classifyEntitySizeBucket(snapshot.entityCount);
  }

  latestContextSnapshot = {
    ...(latestContextSnapshot ?? {}),
    ...patch,
  };

  const day = formatUtcDayKey(
    new Date(typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()),
  );

  // Only merge into the pending delta matching the exact same UTC day (guards midnight boundary).
  const sameDayDelta = pendingDeltasByDay.get(day);
  if (sameDayDelta && sameDayDelta.dirty) {
    if (typeof patch.preview === 'boolean') sameDayDelta.ctxPatch.preview = patch.preview;
    if (patch.theme) sameDayDelta.ctxPatch.theme = patch.theme;
    if (patch.units) sameDayDelta.ctxPatch.units = patch.units;
    if (patch.size) {
      const prev = sameDayDelta.ctxPatch.size;
      if (!prev || SIZE_BUCKET_RANK[patch.size] >= SIZE_BUCKET_RANK[prev]) {
        sameDayDelta.ctxPatch.size = patch.size;
      }
    }
  }

  const effectiveStorage = envOpts?.storage === undefined ? configuredEnvOpts?.storage : envOpts.storage;
  const resolvedStore = effectiveStorage === undefined ? getDefaultStorage() : effectiveStorage;
  const genAtCall = optOutGeneration;
  const applyContextUpdate = (hasWebLock: boolean) => {
    if (!hasWebLock && resolvedStore && isEnumerableStorage(resolvedStore)) {
      // O(1) fast path: if this tab already has an active cumulative delta for `day`,
      // update its exclusive per-(tab, day) key directly without scanning localStorage.
      const ownTodayDelta = mode2TabDeltasByStore.get(resolvedStore)?.get(day);
      if (ownTodayDelta) {
        writeMode2CumulativeDeltas(
          resolvedStore,
          [{ day, counts: createEmptyCounts(), ctxPatch: patch, sampleDelta: 0, dirty: true }],
          genAtCall,
        );
        return;
      }
      const existingEnv = readStoredUsageSummary(effectiveStorage);
      if (!existingEnv.current || existingEnv.current.day !== day || !bucketHasPendingActivity(existingEnv.current)) {
        return;
      }
      writeMode2CumulativeDeltas(
        resolvedStore,
        [{ day, counts: createEmptyCounts(), ctxPatch: patch, sampleDelta: 0, dirty: true }],
        genAtCall,
      );
      return;
    }
    const existingEnv = readStoredUsageSummary(effectiveStorage);
    if (!existingEnv.current || existingEnv.current.day !== day || !bucketHasPendingActivity(existingEnv.current)) {
      return;
    }
    mutateEnvelopeAtomically(
      effectiveStorage,
      genAtCall,
      (env) => {
        if (!env.current || env.current.day !== day || !bucketHasPendingActivity(env.current)) return false;
        mergeContextInto(env.current.ctx, patch, 0);
        return true;
      },
      { alreadyHoldingWebLock: hasWebLock },
    );
  };

  const locks = getBrowserWebLocks(effectiveStorage, envOpts);
  if (locks) {
    void locks
      .request(SUMMARY_WEB_LOCK_NAME, { mode: 'exclusive' }, async () => {
        applyContextUpdate(true);
      })
      .catch(() => {
        applyContextUpdate(false);
      });
  } else {
    applyContextUpdate(false);
  }

  return true;
}

// ---------------------------------------------------------------------------
// Payload construction, exact reach accounting & size-budget enforcement
// ---------------------------------------------------------------------------

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).byteLength;
  }
  return str.length * 2;
}

function collectAllPayloadTokens(payload: UsageSummaryPayload): string[] {
  const tokens: string[] = [];
  for (const cat of COUNT_MAP_KEYS) {
    const map = payload[cat];
    if (!map) continue;
    for (const key of Object.keys(map)) {
      tokens.push(`${cat}:${key}`);
    }
  }
  return tokens;
}

export function buildUsageSummaryPayload(
  bucket: StoredUsageDayBucket,
  meta: {
    runtime: UpdateTelemetryRuntime;
    os?: string | null;
    currentVersion?: string | null;
    lang?: AppLanguage;
  },
  opts?: UpdateTelemetryEnvironmentOptions,
): {
  payload: UsageSummaryPayload;
  includedCounts: UsageCountMaps;
  includedSample: number;
  newlyReached: string[];
} | null {
  if (!bucketHasPendingActivity(bucket)) return null;

  const runtime = normalizeTelemetryRuntime(meta.runtime);
  const nav =
    opts?.navigatorLike !== undefined
      ? opts.navigatorLike
      : typeof navigator !== 'undefined'
        ? (navigator as Navigator & { userAgentData?: { architecture?: string; platform?: string } })
        : null;
  const os =
    meta.os && normalizeTelemetryOs(meta.os) !== 'unknown'
      ? normalizeTelemetryOs(meta.os)
      : detectTelemetryOs(nav);
  const lang = meta.lang ?? readAppLanguage(opts?.storage);

  const alreadyReached = new Set(bucket.reached);
  // Base-day recovery mode: if an initial `cont: false` flush failed AFTER a later continuation flush
  // already credited some keys (`alreadyReached.size > 0`), exclude those already-reached keys from the
  // `cont: false` base-day recovery payload (leaving them queued for the next `cont: true` continuation)
  // so BOTH `activeUserDays` AND per-feature reach stay 100% exact without double-counting!
  let isCont = bucket.sentAny === true;
  const excludeAlreadyReachedInBaseRecovery = !isCont && alreadyReached.size > 0;

  const buildWithMode = (contFlag: boolean, skipReached: boolean) => {
    const includedCounts = createEmptyCounts();
    const payload: UsageSummaryPayload = {
      event: 'app_usage_summary',
      day: bucket.day,
      runtime,
      os,
      version: sanitizeTelemetrySemver(meta.currentVersion),
      lang: normalizeAppLanguage(lang),
      cont: contFlag,
      ctx: sanitizeContext(bucket.ctx),
    };

    let remainingNewReachBudget = MAX_NEW_REACH_PAYLOAD_KEYS;
    const contNrTokens: string[] = [];

    for (const cat of COUNT_MAP_KEYS) {
      const cleanMap = sanitizeCountMap(cat, bucket.counts[cat], MAX_MAP_KEYS);
      const chosen: Record<string, number> = {};
      for (const [key, count] of Object.entries(cleanMap)) {
        const token = `${cat}:${key}`;
        if (skipReached && alreadyReached.has(token)) {
          continue;
        }
        if (contFlag && !alreadyReached.has(token)) {
          if (remainingNewReachBudget <= 0) continue;
          remainingNewReachBudget -= 1;
          contNrTokens.push(token);
        }
        chosen[key] = count;
      }
      if (Object.keys(chosen).length > 0) {
        includedCounts[cat] = chosen;
        payload[cat] = chosen;
      }
    }

    const syncContNr = () => {
      if (!contFlag) {
        delete payload.nr;
        return;
      }
      const presentNr: string[] = [];
      for (const token of contNrTokens) {
        const colon = token.indexOf(':');
        const cat = token.slice(0, colon) as CountMapCategory;
        const key = token.slice(colon + 1);
        if (payload[cat] && Object.prototype.hasOwnProperty.call(payload[cat], key)) {
          presentNr.push(token);
        }
      }
      if (presentNr.length > 0) payload.nr = presentNr;
      else delete payload.nr;
    };
    syncContNr();

    const dropPayloadEntry = (cat: CountMapCategory, key: string): void => {
      const map = payload[cat];
      if (!map || !Object.prototype.hasOwnProperty.call(map, key)) return;
      delete map[key];
      delete includedCounts[cat][key];
      if (Object.keys(map).length === 0) delete payload[cat];
      syncContNr();
    };

    const trimCategoryLowest = (cat: CountMapCategory): boolean => {
      const map = payload[cat];
      if (!map) return false;
      const entries = Object.entries(map);
      if (entries.length === 0) return false;
      entries.sort((a, b) => a[1] - b[1] || b[0].localeCompare(a[0]));
      dropPayloadEntry(cat, entries[0][0]);
      return true;
    };

    const trimOrder: CountMapCategory[] = ['c', 'h', 'so', 'sd', 'se', 'ac', 'g', 'of', 'ef', 'in'];
    while (utf8ByteLength(JSON.stringify(payload)) > TARGET_MAX_PAYLOAD_BYTES) {
      let trimmed = false;
      for (const cat of trimOrder) {
        if (trimCategoryLowest(cat)) {
          trimmed = true;
          break;
        }
      }
      if (!trimmed) break;
    }

    const hasAnyMap = COUNT_MAP_KEYS.some((cat) => payload[cat] && Object.keys(payload[cat]!).length > 0);
    if (!hasAnyMap && payload.ctx.sample <= 0) return null;

    const newlyReached = contFlag
      ? [...(payload.nr ?? [])]
      : collectAllPayloadTokens(payload).filter((tok) => !alreadyReached.has(tok));

    return {
      payload,
      includedCounts,
      includedSample: payload.ctx.sample,
      newlyReached,
    };
  };

  let built = buildWithMode(isCont, excludeAlreadyReachedInBaseRecovery);
  if (!built && excludeAlreadyReachedInBaseRecovery) {
    // If every pending key was already reached (e.g. only repeated keys remain), emit as continuation
    // so we never double-count their reach.
    isCont = true;
    built = buildWithMode(true, false);
  }
  return built;
}

// ---------------------------------------------------------------------------
// Flush coordination (single-shot atomic snapshot+drain + guaranteed ack)
// ---------------------------------------------------------------------------

function tryAcquireSummaryLease(
  store: PreferenceStorageLike | null,
  dayKey: string,
  nowMs: number,
): string | null {
  if (!store) return 'mem';
  try {
    const raw = store.getItem(USAGE_SUMMARY_INFLIGHT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { day?: unknown; exp?: unknown };
      if (
        parsed &&
        parsed.day === dayKey &&
        typeof parsed.exp === 'number' &&
        Number.isFinite(parsed.exp) &&
        parsed.exp > nowMs &&
        parsed.exp <= nowMs + SUMMARY_INFLIGHT_LEASE_MS + SUMMARY_LEASE_SKEW_TOLERANCE_MS
      ) {
        return null;
      }
    }
  } catch {
    // Ignore corrupt lease
  }
  summaryLeaseSeq += 1;
  const token = `${nowMs}:${summaryLeaseSeq}:${Math.random().toString(36).slice(2, 8)}`;
  try {
    store.setItem(
      USAGE_SUMMARY_INFLIGHT_STORAGE_KEY,
      JSON.stringify({ day: dayKey, exp: nowMs + SUMMARY_INFLIGHT_LEASE_MS, token }),
    );
  } catch {
    // Ignore storage lease errors
  }
  return token;
}

function releaseSummaryLease(store: PreferenceStorageLike | null, token: string): void {
  if (!store || token === 'mem') return;
  try {
    const raw = store.getItem(USAGE_SUMMARY_INFLIGHT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { token?: unknown };
    if (parsed && parsed.token === token) {
      removeOrClearStorageKey(store, USAGE_SUMMARY_INFLIGHT_STORAGE_KEY);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function isSummaryLeaseActive(store: PreferenceStorageLike | null, dayKey: string, nowMs: number): boolean {
  if (!store) return false;
  try {
    const raw = store.getItem(USAGE_SUMMARY_INFLIGHT_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { day?: unknown; exp?: unknown };
    return Boolean(
      parsed &&
        parsed.day === dayKey &&
        typeof parsed.exp === 'number' &&
        Number.isFinite(parsed.exp) &&
        parsed.exp > nowMs &&
        parsed.exp <= nowMs + SUMMARY_INFLIGHT_LEASE_MS + SUMMARY_LEASE_SKEW_TOLERANCE_MS,
    );
  } catch {
    return false;
  }
}

function subtractFlushedFromBucket(
  bucket: StoredUsageDayBucket,
  flushedCounts: UsageCountMaps,
  flushedSample: number,
  newlyReached: readonly string[],
  confirmed: boolean,
  wasBaseDayPayload: boolean,
): string[] {
  for (const cat of COUNT_MAP_KEYS) {
    for (const [key, sentVal] of Object.entries(flushedCounts[cat])) {
      const curr = bucket.counts[cat][key] ?? 0;
      const remaining = curr - sentVal;
      if (remaining > 0) bucket.counts[cat][key] = remaining;
      else delete bucket.counts[cat][key];
    }
  }
  bucket.ctx.sample = Math.max(0, bucket.ctx.sample - flushedSample);
  if (wasBaseDayPayload) {
    bucket.sentAny = true;
  }
  if (confirmed) {
    bucket.confirmedSentAny = true;
    if (wasBaseDayPayload) {
      bucket.baseDayConfirmed = true;
    }
  }

  const addedReached: string[] = [];
  if (newlyReached.length > 0) {
    const merged = new Set(bucket.reached);
    for (const token of newlyReached) {
      if (!merged.has(token)) {
        merged.add(token);
        addedReached.push(token);
      }
    }
    bucket.reached = Array.from(merged);
  }
  return addedReached;
}

async function restoreFlushedToEnvelopeAsync(
  targetSlot: 'prior' | 'current',
  targetDay: string,
  flushedCounts: UsageCountMaps,
  flushedSample: number,
  prevSentAny: boolean,
  prevConfirmedSentAny: boolean,
  prevBaseDayConfirmed: boolean,
  prevReached: readonly string[],
  addedReached: readonly string[],
  prevCtx: UsageContextSnapshot,
  storage: PreferenceStorageLike | null | undefined,
  generationAtStart: number,
  envOpts?: UpdateTelemetryEnvironmentOptions,
): Promise<void> {
  const resolvedStore = storage === undefined ? getDefaultStorage() : storage;
  const restoreOp: PendingReconciliationOp = {
    opId: nextOpId(),
    kind: 'keepalive_restore',
    slot: targetSlot,
    dayKey: targetDay,
    generation: generationAtStart,
    flushedCounts,
    flushedSample,
    prevSentAny,
    prevConfirmedSentAny,
    prevBaseDayConfirmed,
    prevReached: [...prevReached],
    addedReached: [...addedReached],
    prevCtx: { ...prevCtx },
    store: resolvedStore,
  };
  const outcome = await mutateEnvelopeWithRetryAsync(
    storage,
    generationAtStart,
    (env) => {
      applyReconciliationOpToEnvelope(env, restoreOp);
      return true;
    },
    POST_FETCH_ACK_MAX_RETRIES,
    envOpts,
  );
  if (outcome === 'contended') {
    enqueuePendingReconciliation(restoreOp, envOpts);
  }
}

/**
 * Flush pending anonymous usage summary to `/api/track` when eligible.
 * - `mode: 'rollover'` (startup / day change): flushes completed prior UTC days (`prior.day < todayUtc`)
 *   oldest-first across the bounded 14-day queue; drains after `2xx` response and mirrors deferred
 *   reconciliation ops to a shared write-once journal if contention outlasts bounded retries so
 *   neither this tab nor sibling tabs can duplicate an accepted batch.
 * - `mode: 'background'` (tab hidden): keeps pending deltas in `pendingDeltasByDay` while awaiting
 *   the exclusive Web Lock so an interrupting `pagehide` (`exit`) can still spill them durably.
 * - `mode: 'exit'` (`pagehide`): synchronously spills pending deltas to a unique write-once entry
 *   before attempting a non-blocking exclusive Web Lock (`ifAvailable: true`).
 */
export async function flushUsageSummaryIfNeeded(
  ctx: FlushUsageSummaryContext,
  opts?: UpdateTelemetryEnvironmentOptions,
): Promise<UsageSummaryFlushResult> {
  const effectiveOpts = opts ?? configuredEnvOpts;
  const storage = effectiveOpts?.storage;
  if (usageSummaryDisabledRuntime || !readUsageCounterEnabled(storage)) {
    return { sent: false, skipped: 'disabled' };
  }

  const runtime = normalizeTelemetryRuntime(ctx.runtime);
  const hasCustomFetch = typeof effectiveOpts?.fetchFn === 'function';
  if (
    shouldSkipTelemetryEnvironment(runtime, {
      allowLoopback: effectiveOpts?.allowLoopback,
      telemetryDisabledByEnv: effectiveOpts?.telemetryDisabledByEnv,
      hasCustomFetch,
      windowLike: effectiveOpts?.windowLike,
      navigatorLike: effectiveOpts?.navigatorLike,
    })
  ) {
    return { sent: false, skipped: 'environment' };
  }

  const nowMs = typeof ctx.nowMs === 'number' && Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now();
  const todayUtc = formatUtcDayKey(new Date(nowMs));
  const generationAtStart = optOutGeneration;
  const isOptimisticKeepalive = ctx.mode === 'background' || ctx.mode === 'exit';

  const runSingleBatch = async (): Promise<UsageSummaryFlushResult & { hasMorePrior?: boolean }> => {
    if (optOutGeneration !== generationAtStart || usageSummaryDisabledRuntime || !readUsageCounterEnabled(storage)) {
      return { sent: false, skipped: 'disabled' };
    }

    const doFetch = effectiveOpts?.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) {
      return { sent: false, skipped: 'no-fetch' };
    }

    if (
      summaryLastFailureAt > 0 &&
      nowMs >= summaryLastFailureAt &&
      nowMs - summaryLastFailureAt < SUMMARY_FAILURE_BACKOFF_MS
    ) {
      return { sent: false, skipped: 'backoff' };
    }

    const store = storage === undefined ? getDefaultStorage() : storage;
    const navLocks = getBrowserWebLocks(storage, effectiveOpts);

    // Mode 2 (Web Locks unavailable on enumerable Storage, e.g., `window.localStorage`):
    // 100% bounded per-(tab, day) deltas + write-then-scan lock-free claim log with ZERO
    // shared-envelope read-modify-write on `USAGE_SUMMARY_STORAGE_KEY`.
    // Linearizability guarantee: every flush (both keepalive and rollover) snapshots `knownLogKeys`
    // BEFORE folding, writes its exclusive `drain` claim (`status: 'pending__'`) BEFORE `doFetch`,
    // and scans all log keys for `dayKey` AFTER `setItem`. If any concurrent collector wrote a new
    // log key for `dayKey` outside `knownLogKeys`, this collector cancels its own claim in-place
    // and aborts without calling `doFetch` — mathematically preventing duplicate sends and lost
    // updates even under arbitrary process pauses (zero TTL dependency) and preventing post-202
    // `QuotaExceededError` retransmission loops.
    if (!navLocks && store && isEnumerableStorage(store)) {
      clearPendingTimer();
      const pendingLocal = takeAllPendingDeltasSorted();
      if (pendingLocal.length > 0) {
        if (!writeMode2CumulativeDeltas(store, pendingLocal, generationAtStart)) {
          if (
            optOutGeneration !== generationAtStart ||
            usageSummaryDisabledRuntime ||
            !readUsageCounterEnabled(store)
          ) {
            return { sent: false, skipped: 'disabled' };
          }
          requeueDeltas(pendingLocal);
          return { sent: false, skipped: 'failed' };
        }
      }

      pruneExpiredCrdtKeys(store, todayUtc);
      const { env: folded, knownLogKeys } = readStoredUsageSummaryWithMeta(storage);
      if (folded.current && folded.current.day < todayUtc) {
        const expiredCurrent = folded.current;
        delete folded.current;
        enqueuePriorBucket(folded, expiredCurrent, todayUtc);
      }
      if (folded.prior || (folded.priorQueue && folded.priorQueue.length > 0) || folded.doneDays) {
        compactPriorBuckets(folded, todayUtc);
      }

      let slot: 'prior' | 'current' | null = null;
      if (
        bucketHasPendingActivity(folded.prior) &&
        (ctx.mode !== 'rollover' || folded.prior!.day < todayUtc)
      ) {
        slot = 'prior';
      } else if (ctx.mode !== 'rollover' && bucketHasPendingActivity(folded.current)) {
        slot = 'current';
      }
      if (!slot) {
        return { sent: false, skipped: 'empty' };
      }

      const targetBucket = slot === 'prior' ? folded.prior! : folded.current!;
      const dayKey = targetBucket.day;

      if (
        slot === 'current' &&
        typeof folded.lastFlushAt === 'number' &&
        nowMs >= folded.lastFlushAt
      ) {
        const cooldown = ctx.mode === 'exit' ? EXIT_FLUSH_COOLDOWN_MS : BACKGROUND_FLUSH_COOLDOWN_MS;
        if (nowMs - folded.lastFlushAt < cooldown) {
          return { sent: false, skipped: 'cooldown', slot, day: dayKey };
        }
      }

      if (summaryInFlightDays.has(dayKey) || isSummaryLeaseActive(store, dayKey, nowMs)) {
        return { sent: false, skipped: 'in-flight', slot, day: dayKey };
      }

      const built = buildUsageSummaryPayload(
        targetBucket,
        {
          runtime,
          os: ctx.os,
          currentVersion: ctx.currentVersion,
          lang: ctx.lang,
        },
        effectiveOpts,
      );
      if (!built) {
        return { sent: false, skipped: 'empty', slot, day: dayKey };
      }

      const flushId = nextOpId();
      const wasBaseDayPayload = !built.payload.cont;
      const claimEntry: Extract<ImmutableLogEntry, { kind: 'drain' }> = {
        opId: flushId,
        flushId,
        ts: nowMs,
        kind: 'drain',
        dayKey,
        slot,
        includedCounts: built.includedCounts,
        includedSample: built.includedSample,
        newlyReached: [...built.newlyReached],
        confirmed: false,
        status: 'pending__',
        wasBaseDayPayload,
        ...(slot === 'current' ? { lastFlushAt: nowMs } : {}),
        todayUtc,
      };

      // Write the exclusive drain claim BEFORE `doFetch` for BOTH keepalive and rollover so:
      // 1) Pre-fetch QuotaExceededError prevents sending completely;
      // 2) Post-202 QuotaExceededError can never resend an already-accepted batch;
      // 3) Post-write scan detects any concurrent sibling claim on `dayKey` without any TTL.
      const claimKey = writeImmutableLogEntry(store, claimEntry, generationAtStart);
      if (!claimKey) {
        const disabled =
          optOutGeneration !== generationAtStart ||
          usageSummaryDisabledRuntime ||
          !readUsageCounterEnabled(store);
        if (!disabled) summaryLastFailureAt = nowMs;
        return { sent: false, skipped: disabled ? 'disabled' : 'failed', slot, day: dayKey };
      }

      // Linearizable write-then-scan check: if any other collector wrote a log key for `dayKey`
      // after `knownLogKeys` was captured, cancel our own claim in-place and abort without sending.
      let concurrentClaimDetected = false;
      for (const k of listLogKeysInStorage(store)) {
        if (k === claimKey || knownLogKeys.has(k)) continue;
        try {
          const other = parseImmutableLogEntry(store.getItem(k));
          if (!other || other.dayKey === dayKey) {
            concurrentClaimDetected = true;
            break;
          }
        } catch {
          concurrentClaimDetected = true;
          break;
        }
      }
      if (concurrentClaimDetected) {
        updateOwnImmutableLogEntry(
          store,
          claimKey,
          { ...claimEntry, confirmed: false, status: 'cancelled' },
          generationAtStart,
        );
        return { sent: false, skipped: 'in-flight', slot, day: dayKey };
      }

      if (
        optOutGeneration !== generationAtStart ||
        usageSummaryDisabledRuntime ||
        !readUsageCounterEnabled(store)
      ) {
        removeOrClearStorageKey(store, claimKey);
        ownLogKeys.delete(claimKey);
        wipeAllSpillAndAckKeys(store);
        return { sent: false, skipped: 'disabled', slot, day: dayKey };
      }

      if (!isOptimisticKeepalive) {
        summaryInFlightDays.add(dayKey);
      }

      const endpoint = resolveUpdateTelemetryEndpoint(runtime, effectiveOpts?.windowLike, effectiveOpts?.endpoint);
      const ctrl = !isOptimisticKeepalive && typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), SUMMARY_FETCH_TIMEOUT_MS) : null;
      try {
        const res = await doFetch(endpoint, {
          method: 'POST',
          // Use CORS-safelisted `text/plain` on `exit` (`pagehide`) so cross-origin
          // Tauri WebView2 (`http://tauri.localhost`) skips the OPTIONS preflight roundtrip.
          headers: { 'Content-Type': ctx.mode === 'exit' ? 'text/plain;charset=UTF-8' : 'application/json' },
          body: JSON.stringify(built.payload),
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          keepalive: true,
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        if (res?.ok) {
          summaryLastFailureAt = 0;
          const confirmUpdated = updateOwnImmutableLogEntry(
            store,
            claimKey,
            { ...claimEntry, confirmed: true, status: 'confirmed' },
            generationAtStart,
          );
          let hasMorePrior = false;
          if (!isOptimisticKeepalive && confirmUpdated) {
            const afterFold = readStoredUsageSummary(storage);
            if (afterFold.current && afterFold.current.day < todayUtc) {
              const expired = afterFold.current;
              delete afterFold.current;
              enqueuePriorBucket(afterFold, expired, todayUtc);
            }
            compactPriorBuckets(afterFold, todayUtc);
            hasMorePrior = Boolean(
              bucketHasPendingActivity(afterFold.prior) && afterFold.prior!.day < todayUtc,
            );
          }
          return { sent: true, slot, day: dayKey, cont: built.payload.cont, hasMorePrior };
        }
        summaryLastFailureAt = nowMs;
        updateOwnImmutableLogEntry(
          store,
          claimKey,
          { ...claimEntry, confirmed: false, status: 'cancelled' },
          generationAtStart,
        );
        return { sent: false, skipped: 'failed', slot, day: dayKey, cont: built.payload.cont };
      } catch {
        summaryLastFailureAt = nowMs;
        updateOwnImmutableLogEntry(
          store,
          claimKey,
          { ...claimEntry, confirmed: false, status: 'cancelled' },
          generationAtStart,
        );
        return { sent: false, skipped: 'failed', slot, day: dayKey, cont: built.payload.cont };
      } finally {
        if (timer) clearTimeout(timer);
        if (!isOptimisticKeepalive) {
          summaryInFlightDays.delete(dayKey);
        }
      }
    }

    let prepared: {
      slot: 'prior' | 'current';
      dayKey: string;
      built: NonNullable<ReturnType<typeof buildUsageSummaryPayload>>;
      prevSentAny: boolean;
      prevConfirmedSentAny: boolean;
      prevBaseDayConfirmed: boolean;
      prevReached: string[];
      prevCtx: UsageContextSnapshot;
      addedReached: string[];
      rolloverLeaseToken: string | null;
    } | null = null;
    let skipResult: UsageSummaryFlushResult | null = null;
    let localDeltas: PendingDeltaState[] = [];
    let spilledOnExit = false;

    // On `exit` (`pagehide`), synchronously take & spill local pending deltas into a unique
    // write-once entry BEFORE attempting `ifAvailable: true` (or fallback mutex) so counts survive
    // pagehide even if another tab holds the lock or mutex!
    if (ctx.mode === 'exit' && store && isEnumerableStorage(store)) {
      clearPendingTimer();
      localDeltas = takeAllPendingDeltasSorted();
      if (localDeltas.length > 0) {
        spilledOnExit = writeImmutableDeltaEntry(store, localDeltas, generationAtStart);
      }
    }

    const executePrepareTransaction = (hasWebLock: boolean): MutateEnvelopeOutcome => {
      // For `background`/`rollover` under Web Locks, take pending deltas ONLY inside the lock callback
      // so an interrupting `pagehide` while waiting for the lock still sees and spills them!
      if (!spilledOnExit && localDeltas.length === 0) {
        clearPendingTimer();
        localDeltas = takeAllPendingDeltasSorted();
      }
      return mutateEnvelopeAtomically(
        storage,
        generationAtStart,
        (env) => {
          prepared = null;
          skipResult = null;
          let envMutated = false;

          // 1) Merge any local buffered per-day deltas (if not already spilled & swept above)
          if (!spilledOnExit && localDeltas.length > 0) {
            for (const d of localDeltas) {
              applyDeltaToEnvelope(env, d);
              envMutated = true;
            }
          }

          // 2) Promote an expired `current` bucket into the bounded multi-day prior queue
          //    (recording a `doneDays` tombstone if already drained so late deltas remain `cont: true`)
          if (env.current && env.current.day < todayUtc) {
            const expiredCurrent = env.current;
            delete env.current;
            enqueuePriorBucket(env, expiredCurrent, todayUtc);
            envMutated = true;
          }
          if (env.prior || (env.priorQueue && env.priorQueue.length > 0) || env.doneDays) {
            const beforePriorLen = getPriorBuckets(env).length;
            const beforeDoneLen = env.doneDays ? Object.keys(env.doneDays).length : 0;
            compactPriorBuckets(env, todayUtc);
            const afterDoneLen = env.doneDays ? Object.keys(env.doneDays).length : 0;
            if (getPriorBuckets(env).length !== beforePriorLen || afterDoneLen !== beforeDoneLen) {
              envMutated = true;
            }
          }

          // 3) Select eligible slot (oldest unsent prior day first)
          let slot: 'prior' | 'current' | null = null;
          if (
            bucketHasPendingActivity(env.prior) &&
            (ctx.mode !== 'rollover' || env.prior!.day < todayUtc)
          ) {
            slot = 'prior';
          } else if (ctx.mode !== 'rollover' && bucketHasPendingActivity(env.current)) {
            slot = 'current';
          }

          if (!slot) {
            skipResult = { sent: false, skipped: 'empty' };
            return envMutated;
          }

          const targetBucket = slot === 'prior' ? env.prior! : env.current!;
          const dayKey = targetBucket.day;

          // 4) Check cooldown for `current`
          if (
            slot === 'current' &&
            typeof env.lastFlushAt === 'number' &&
            nowMs >= env.lastFlushAt
          ) {
            const cooldown = ctx.mode === 'exit' ? EXIT_FLUSH_COOLDOWN_MS : BACKGROUND_FLUSH_COOLDOWN_MS;
            if (nowMs - env.lastFlushAt < cooldown) {
              skipResult = { sent: false, skipped: 'cooldown', slot, day: dayKey };
              return envMutated;
            }
          }

          // 5) Check immutable UTC-day in-flight guard (in-memory & cross-tab rollover lease)
          if (summaryInFlightDays.has(dayKey) || isSummaryLeaseActive(store, dayKey, nowMs)) {
            skipResult = { sent: false, skipped: 'in-flight', slot, day: dayKey };
            return envMutated;
          }

          // 6) Build payload strictly from the FRESH exclusively locked bucket
          const built = buildUsageSummaryPayload(
            targetBucket,
            {
              runtime,
              os: ctx.os,
              currentVersion: ctx.currentVersion,
              lang: ctx.lang,
            },
            effectiveOpts,
          );
          if (!built) {
            skipResult = { sent: false, skipped: 'empty', slot, day: dayKey };
            return envMutated;
          }

          const prevSentAny = targetBucket.sentAny;
          const prevConfirmedSentAny = targetBucket.confirmedSentAny === true;
          const prevBaseDayConfirmed = targetBucket.baseDayConfirmed === true;
          const prevReached = [...targetBucket.reached];
          const prevCtx: UsageContextSnapshot = { ...targetBucket.ctx };
          let addedReached: string[] = [];
          let rolloverLeaseToken: string | null = null;

          if (isOptimisticKeepalive) {
            addedReached = subtractFlushedFromBucket(
              targetBucket,
              built.includedCounts,
              built.includedSample,
              built.newlyReached,
              false,
              !built.payload.cont,
            );
            if (slot === 'prior' && !bucketHasPendingActivity(targetBucket)) {
              compactPriorBuckets(env, todayUtc);
            }
            if (slot === 'current') {
              env.lastFlushAt = nowMs;
            }
            envMutated = true;
          } else {
            rolloverLeaseToken = tryAcquireSummaryLease(store, dayKey, nowMs);
            if (!rolloverLeaseToken) {
              skipResult = { sent: false, skipped: 'in-flight', slot, day: dayKey };
              return envMutated;
            }
            summaryInFlightDays.add(dayKey);
          }

          prepared = {
            slot,
            dayKey,
            built,
            prevSentAny,
            prevConfirmedSentAny,
            prevBaseDayConfirmed,
            prevReached,
            prevCtx,
            addedReached,
            rolloverLeaseToken,
          };
          return envMutated;
        },
        { alreadyHoldingWebLock: hasWebLock },
      );
    };

    let outcome: MutateEnvelopeOutcome;
    // Never await `navigator.locks.request` during `mode: 'exit'` (`pagehide`):
    // Chromium/WebView2/WebKit freeze or tear down the page before an async Web Lock IPC
    // callback resolves, preventing `fetch(..., { keepalive: true })` from ever starting.
    // Instead run the synchronous Lamport-mutex path directly (which mutually excludes
    // Web-Lock-guarded writers via `tryAcquireStorageMutex` and preserves `spilledOnExit`
    // if contended) so `doFetch` is initiated synchronously inside `pagehide`.
    if (navLocks && ctx.mode !== 'exit') {
      try {
        outcome = await navLocks.request(
          SUMMARY_WEB_LOCK_NAME,
          { mode: 'exclusive' },
          async () => executePrepareTransaction(true),
        );
      } catch {
        outcome = executePrepareTransaction(false);
      }
    } else {
      outcome = executePrepareTransaction(false);
    }

    const releaseRolloverGuardIfPrepared = () => {
      if (!isOptimisticKeepalive && prepared) {
        const p = prepared as { dayKey: string; rolloverLeaseToken: string | null };
        summaryInFlightDays.delete(p.dayKey);
        if (p.rolloverLeaseToken) {
          releaseSummaryLease(store, p.rolloverLeaseToken);
        }
      }
    };

    if (outcome === 'disabled') {
      releaseRolloverGuardIfPrepared();
      return { sent: false, skipped: 'disabled' };
    }
    if (outcome === 'contended') {
      releaseRolloverGuardIfPrepared();
      if (!spilledOnExit && localDeltas.length > 0) {
        requeueDeltas(localDeltas);
        schedulePendingPersist(CONTENTION_RETRY_PERSIST_MS, storage, effectiveOpts);
      }
      return { sent: false, skipped: 'in-flight' };
    }
    if (skipResult) {
      releaseRolloverGuardIfPrepared();
      return skipResult;
    }
    if (!prepared) {
      return { sent: false, skipped: 'empty' };
    }

    const active = prepared as {
      slot: 'prior' | 'current';
      dayKey: string;
      built: NonNullable<ReturnType<typeof buildUsageSummaryPayload>>;
      prevSentAny: boolean;
      prevConfirmedSentAny: boolean;
      prevBaseDayConfirmed: boolean;
      prevReached: string[];
      prevCtx: UsageContextSnapshot;
      addedReached: string[];
      rolloverLeaseToken: string | null;
    };

    const endpoint = resolveUpdateTelemetryEndpoint(runtime, effectiveOpts?.windowLike, effectiveOpts?.endpoint);
    const ctrl = !isOptimisticKeepalive && typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), SUMMARY_FETCH_TIMEOUT_MS) : null;
    let keepRolloverGuardUntilReconciled = false;

    try {
      const res = await doFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': ctx.mode === 'exit' ? 'text/plain;charset=UTF-8' : 'application/json' },
        body: JSON.stringify(active.built.payload),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: true,
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (res?.ok) {
        summaryLastFailureAt = 0;
        let hasMorePrior = false;
        const wasBaseDayPayload = !active.built.payload.cont;
        if (isOptimisticKeepalive) {
          const ackOp: PendingReconciliationOp = {
            opId: nextOpId(),
            kind: 'keepalive_ack',
            dayKey: active.dayKey,
            generation: generationAtStart,
            wasBaseDayPayload,
            store,
          };
          const ackOutcome =
            ctx.mode === 'exit'
              ? mutateEnvelopeAtomically(storage, generationAtStart, (latest) => {
                  const matching = findDayBucket(latest, active.dayKey);
                  if (!matching && !latest.doneDays?.[active.dayKey]) return false;
                  applyReconciliationOpToEnvelope(latest, ackOp);
                  return true;
                })
              : await mutateEnvelopeWithRetryAsync(
                  storage,
                  generationAtStart,
                  (latest) => {
                    const matching = findDayBucket(latest, active.dayKey);
                    if (!matching && !latest.doneDays?.[active.dayKey]) return false;
                    applyReconciliationOpToEnvelope(latest, ackOp);
                    return true;
                  },
                  POST_FETCH_ACK_MAX_RETRIES,
                  effectiveOpts,
                );
          if (ackOutcome === 'contended') {
            enqueuePendingReconciliation(ackOp, effectiveOpts);
          }
        } else {
          const rolloverAckOp: PendingReconciliationOp = {
            opId: nextOpId(),
            kind: 'rollover_ack',
            dayKey: active.dayKey,
            slot: active.slot,
            nowMs,
            todayUtc,
            generation: generationAtStart,
            includedCounts: active.built.includedCounts,
            includedSample: active.built.includedSample,
            newlyReached: [...active.built.newlyReached],
            wasBaseDayPayload,
            rolloverLeaseToken: active.rolloverLeaseToken,
            store,
          };
          const ackOutcome = await mutateEnvelopeWithRetryAsync(
            storage,
            generationAtStart,
            (latest) => {
              applyReconciliationOpToEnvelope(latest, rolloverAckOp);
              hasMorePrior = Boolean(
                bucketHasPendingActivity(latest.prior) && latest.prior!.day < todayUtc,
              );
              return true;
            },
            POST_FETCH_ACK_MAX_RETRIES,
            effectiveOpts,
          );
          if (ackOutcome === 'contended') {
            // Retain the rollover guard AND mirror the op to the shared write-once reconciliation journal
            // so neither this tab nor sibling tabs can retransmit the accepted batch!
            keepRolloverGuardUntilReconciled = true;
            enqueuePendingReconciliation(rolloverAckOp, effectiveOpts);
          }
        }
        return { sent: true, slot: active.slot, day: active.dayKey, cont: active.built.payload.cont, hasMorePrior };
      }
      summaryLastFailureAt = nowMs;
      if (isOptimisticKeepalive) {
        await restoreFlushedToEnvelopeAsync(
          active.slot,
          active.dayKey,
          active.built.includedCounts,
          active.built.includedSample,
          active.prevSentAny,
          active.prevConfirmedSentAny,
          active.prevBaseDayConfirmed,
          active.prevReached,
          active.addedReached,
          active.prevCtx,
          storage,
          generationAtStart,
          effectiveOpts,
        );
      }
      return { sent: false, skipped: 'failed', slot: active.slot, day: active.dayKey, cont: active.built.payload.cont };
    } catch {
      summaryLastFailureAt = nowMs;
      if (isOptimisticKeepalive) {
        await restoreFlushedToEnvelopeAsync(
          active.slot,
          active.dayKey,
          active.built.includedCounts,
          active.built.includedSample,
          active.prevSentAny,
          active.prevConfirmedSentAny,
          active.prevBaseDayConfirmed,
          active.prevReached,
          active.addedReached,
          active.prevCtx,
          storage,
          generationAtStart,
          effectiveOpts,
        );
      }
      return { sent: false, skipped: 'failed', slot: active.slot, day: active.dayKey, cont: active.built.payload.cont };
    } finally {
      if (timer) clearTimeout(timer);
      if (!isOptimisticKeepalive && !keepRolloverGuardUntilReconciled) {
        summaryInFlightDays.delete(active.dayKey);
        if (active.rolloverLeaseToken) {
          releaseSummaryLease(store, active.rolloverLeaseToken);
        }
      }
    }
  };

  const first = await runSingleBatch();
  if (!first.sent || ctx.mode !== 'rollover' || !first.hasMorePrior) {
    const { hasMorePrior: _ignored, ...clean } = first;
    return clean;
  }
  let batchesSent = 1;
  let last = first;
  while (batchesSent < MAX_ROLLOVER_BATCHES && last.hasMorePrior) {
    const next = await runSingleBatch();
    if (!next.sent) break;
    batchesSent += 1;
    last = next;
  }
  return {
    sent: true,
    slot: first.slot,
    day: first.day,
    cont: first.cont,
    batchesSent,
  };
}

function readStoredUsageSummaryWithMeta(
  storage?: PreferenceStorageLike | null,
): { env: StoredUsageSummaryEnvelope; knownLogKeys: Set<string> } {
  const effectiveStorage = storage === undefined ? configuredEnvOpts?.storage : storage;
  const store = effectiveStorage === undefined ? getDefaultStorage() : effectiveStorage;
  const knownLogKeys = new Set<string>(store ? listLogKeysInStorage(store) : []);
  const env = readEnvelopeFromStorage(effectiveStorage);

  if (store) {
    const swept = collectSpillDeltas(store);
    for (const d of swept.deltas) {
      applyDeltaToEnvelope(env, d);
    }
    const sweptLog = collectImmutableLogEntries(store);
    if (sweptLog.entries.length > 0) {
      foldImmutableLogOntoEnvelope(env, sweptLog.entries, env.current?.day, false);
    }
    const sharedAck = collectSharedReconciliations(store);
    const seen = new Set<string>(env.appliedOpIds ?? []);
    for (const op of sharedAck.ops) {
      if (!seen.has(op.opId)) {
        seen.add(op.opId);
        applyReconciliationOpToEnvelope(env, op);
      }
    }
    for (const op of pendingReconciliations) {
      if (
        op.generation === optOutGeneration &&
        op.store === store &&
        !op.persistedToSharedKey &&
        !seen.has(op.opId)
      ) {
        seen.add(op.opId);
        applyReconciliationOpToEnvelope(env, op);
      }
    }
  }

  if (pendingDeltasByDay.size > 0) {
    const sorted = Array.from(pendingDeltasByDay.values())
      .filter((d) => d.dirty)
      .sort((a, b) => a.day.localeCompare(b.day));
    for (const d of sorted) {
      applyDeltaToEnvelope(env, d);
    }
  }
  return { env, knownLogKeys };
}

/**
 * Pure merged read of current local summary state (for diagnostics & unit tests).
 * Combines the persisted envelope + any write-once immutable delta entries + shared/local
 * reconciliation ops + in-memory pending deltas without performing an unguarded shared-envelope write.
 */
export function readStoredUsageSummary(storage?: PreferenceStorageLike | null): StoredUsageSummaryEnvelope {
  return readStoredUsageSummaryWithMeta(storage).env;
}

/** Test-only reset helper for in-memory usage summary state. */
export function _resetUsageAnalyticsForTest(): void {
  clearPendingTimer();
  clearReconciliationTimer();
  configuredRuntime = 'unknown';
  configuredEnvOpts = undefined;
  usageSummaryDisabledRuntime = false;
  optOutGeneration = 0;
  latestContextSnapshot = null;
  memoryEnvelopeByStorage = new WeakMap<PreferenceStorageLike, StoredUsageSummaryEnvelope>();
  memoryEnvelopeNullStorage = null;
  mode2TabDeltasByStore = new WeakMap<PreferenceStorageLike, Map<string, PendingDeltaState>>();
  mode2MemoryLogOverridesByStore = new WeakMap<PreferenceStorageLike, Map<string, ImmutableLogEntry>>();
  pendingDeltasByDay.clear();
  pendingReconciliations = [];
  tabInstanceToken = Math.random().toString(36).slice(2, 10);
  tabSpillSeq = 0;
  tabLogSeq = 0;
  tabAckSeq = 0;
  tabOpSeq = 0;
  ownSpillKeys.clear();
  ownLogKeys.clear();
  ownAckKeys.clear();
  summaryInFlightDays.clear();
  summaryLastFailureAt = 0;
  summaryLeaseSeq = 0;
  storageMutexSeq = 0;
}
