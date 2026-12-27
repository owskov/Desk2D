import { resolveUpdateTelemetryEndpoint, shouldSkipTelemetryEnvironment } from './updateTelemetry';
import { readUsageCounterEnabled, readShowPreviewFeatures, USAGE_COUNTER_ENABLED_STORAGE_KEY } from './appPreferences';

export const sectors = [
  'building',
  'design',
  'metal',
  'wood',
  'electrical',
  'landscape',
  'education',
  'other',
  'unknown',
] as const;
export const purposes = ['work', 'personal', 'study', 'mixed', 'unknown'] as const;
type Sector = (typeof sectors)[number];
type Purpose = (typeof purposes)[number];
type Signal =
  | 'open'
  | 'result'
  | 'preview'
  | 'friction'
  | 'setup_done'
  | 'setup_skip'
  | 'blank'
  | 'sample'
  | 'own_file'
  | 'recovered'
  | 'chat'
  | 'mcp'
  | 'guide'
  | 'edit'
  | 'nesting'
  | 'laser'
  | 'plot'
  | 'compare'
  | 'exercise'
  | 'export_ok'
  | 'download_start'
  | 'export_cancel'
  | 'export_fail'
  | 'fail_pdf'
  | 'fail_dxf'
  | 'fail_dwg'
  | 'fail_other'
  | 'too_large';
type Counts = Record<string, number>;
type Batch = {
  day: number;
  startWeek: number;
  counts: Counts;
  receipt: string;
  sector?: Sector;
  purpose?: Purpose;
  channel?: string;
};
type State = {
  start: number;
  day: number;
  week: number;
  ms: number;
  first: boolean;
  results: number;
  heavy: number;
  flags: Record<string, boolean>;
  areas: string[];
  queue: Batch[];
  pending: Counts;
  sector?: Sector;
};
const industryMilestones = ['start', 'return_7', 'value_7', 'first_week_repeat', 'first_week_heavy'];
const DAY = 86400000;
const week = (d: number) => d - ((d + 3) % 7); // Monday UTC, including ISO year boundaries.
const KEY = 'desk2d_progress_v1';
const OPT = 'desk2d_progress_opt_v1';
export function initialProgress(day: number): State {
  return {
    start: day,
    day,
    week: week(day),
    ms: 0,
    first: false,
    results: 0,
    heavy: 0,
    flags: {},
    areas: [],
    queue: [],
    pending: {},
  };
}
function count(s: State, k: string, n = 1) {
  s.pending[k] = Math.min(9999, (s.pending[k] || 0) + n);
}
function once(s: State, k: string, period = '') {
  if (s.flags[period + k]) return false;
  s.flags[period + k] = true;
  count(s, k);
  return true;
}
export function drainProgress(s: State, receipt: () => string) {
  if (!Object.keys(s.pending).length) return;
  const counts = s.pending;
  s.pending = {};
  s.queue.push({ day: s.day, startWeek: week(s.start), receipt: receipt(), counts });
  // A separate receipt and no starting cohort for the coarse distribution report.
  if (runtime && (counts.active || counts.preview || counts.friction || counts.export_fail)) {
    const summary: Counts = {};
    for (const k of ['active', 'preview', 'friction', 'export_fail']) if (counts[k]) summary[k] = counts[k];
    s.queue.push({ day: s.day, startWeek: week(s.day), receipt: receipt(), counts: summary, channel });
  }
  if (s.sector) {
    const shared: Counts = {};
    for (const k of industryMilestones) {
      if (counts[k]) shared[k] = 1;
    }
    if (Object.keys(shared).length)
      s.queue.push({ day: s.day, startWeek: week(s.start), receipt: receipt(), counts: shared, sector: s.sector });
  }
  s.queue = s.queue.filter((b) => s.day - b.day <= 7).slice(-5100);
}
export function advanceProgress(s: State, d: number, signal: Signal, ms = 0, receipt = () => crypto.randomUUID()) {
  if (d < s.day) return;
  if (d !== s.day) {
    drainProgress(s, receipt);
    if (d - s.start > 13) delete s.sector;
    if (new Date(d * DAY).getUTCMonth() !== new Date(s.day * DAY).getUTCMonth() || d - s.day >= 31) {
      delete s.flags.monthly;
      delete s.flags.preview_month;
    }
    s.day = d;
    s.ms = 0;
    for (const key of Object.keys(s.flags)) if (key.startsWith('day:')) delete s.flags[key];
    if (week(d) !== s.week) {
      s.week = week(d);
      s.results = 0;
      s.heavy = 0;
      s.areas = [];
      for (const key of Object.keys(s.flags)) if (key.startsWith('week:')) delete s.flags[key];
    }
  }
  const age = d - s.start;
  const windowKey =
    age === 0 ? '0' : age === 1 ? '1' : age >= 7 && age <= 13 ? '7' : age >= 28 && age <= 34 ? '28' : '';
  once(s, 'start');
  once(s, 'active', 'day:');
  once(s, 'weekly', 'week:');
  once(s, 'monthly');
  if (signal === 'preview') {
    once(s, 'preview_week', 'week:');
    once(s, 'preview_month');
  }
  if (windowKey) once(s, 'return_' + windowKey);
  if (ms > 0) {
    const prev = Math.floor(s.ms / 60000);
    s.ms = Math.min(DAY, s.ms + ms);
    const minutes = Math.floor(s.ms / 60000);
    if (minutes > prev) count(s, 'minutes', minutes - prev);
    for (const t of [5, 30, 60, 120])
      if (minutes >= t && once(s, 'min_' + t, 'day:') && t === 120) {
        if (age < 7) s.flags['long:' + age] = true;
        if (++s.heavy === 3) count(s, 'heavy_week');
        if (age < 7 && Object.keys(s.flags).filter((k) => k.startsWith('long:')).length === 3)
          once(s, 'first_week_heavy');
      }
  }
  if (signal === 'result') {
    if (once(s, 'result', 'day:')) {
      if (++s.results === 2) count(s, 'repeat_week');
      if (age < 7) {
        if (s.flags.priorResult) once(s, 'first_week_repeat');
        s.flags.priorResult = true;
      }
    }
    if (windowKey) once(s, 'value_' + windowKey);
    if (age <= 6) once(s, 'activated');
    if (!s.first) {
      s.first = true;
      count(
        s,
        age
          ? 'later'
          : s.ms < 300000
            ? 'first_5'
            : s.ms < 900000
              ? 'first_15'
              : s.ms < 1800000
                ? 'first_30'
                : 'first_plus',
      );
    }
  } else if (['nesting', 'laser', 'plot', 'compare'].includes(signal)) {
    if (!s.areas.includes(signal)) {
      s.areas.push(signal);
      if (s.areas.length <= 3) count(s, 'areas_' + s.areas.length);
    }
    once(s, signal, 'day:');
  } else if (signal !== 'open') {
    if (
      signal.startsWith('export_') ||
      signal.startsWith('fail_') ||
      signal === 'download_start' ||
      signal === 'too_large'
    )
      count(s, signal);
    else once(s, signal, 'day:');
  }
}

let runtime: 'web' | 'tauri' | null = null;
let timer: number | undefined;
let controller: AbortController | undefined;
let generation = 0;
let preview = false;
let store = false;
let channel = 'unknown';
const today = () => Math.floor(Date.now() / DAY);
// Earlier versions removed OPT on refusal. Missing is the default, never proof of consent.
export function progressChoice(): boolean | null {
  try {
    if (!readUsageCounterEnabled()) return false;
    const saved = localStorage.getItem(OPT);
    return saved === null ? null : saved === 'yes';
  } catch {
    return false;
  }
}
export function progressEnabled() {
  return progressChoice() !== false;
}
function allowed() {
  return (
    !!runtime &&
    progressEnabled() &&
    !shouldSkipTelemetryEnvironment(runtime) &&
    typeof navigator.locks?.request === 'function' &&
    typeof crypto.randomUUID === 'function'
  );
}
function encodeBatch(b: Batch) {
  const { day, startWeek, counts, receipt, sector, purpose, channel } = b;
  if (
    channel !== undefined &&
    !['web', 'nsis', 'msi', 'dmg', 'appimage', 'deb', 'msix', 'pwa', 'unknown'].includes(channel)
  )
    return null;
  if (
    !Number.isInteger(day) ||
    !Number.isInteger(startWeek) ||
    !/^([a-f0-9-]{36})$/.test(receipt) ||
    (purpose !== undefined && !purposes.includes(purpose)) ||
    (sector !== undefined && !sectors.includes(sector)) ||
    !Object.entries(counts).every(
      ([key, n]) => /^[a-z][a-z0-9_]{0,20}$/.test(key) && Number.isSafeInteger(n) && n > 0 && n <= 9999,
    )
  )
    return null;
  return JSON.stringify({
    event: 'app_progress',
    schema: 1,
    day,
    startWeek,
    counts,
    receipt,
    sector,
    purpose,
    channel,
  });
}
function readState(): State {
  const raw = localStorage.getItem(KEY);
  return raw ? (JSON.parse(raw) as State) : initialProgress(today());
}
// Never hold the cross-window write lock over a request. One random receipt per
// immutable retry batch, not per profile, account, session or drawing.
async function update(change: (s: State) => void) {
  if (!allowed()) return;
  const gen = generation;
  try {
    await navigator.locks.request(KEY, () => {
      if (gen !== generation || !allowed()) return;
      const s = readState();
      change(s);
      if (gen === generation && allowed()) localStorage.setItem(KEY, JSON.stringify(s));
      if (!progressEnabled()) localStorage.removeItem(KEY);
    });
  } catch {
    /* Optional reporting must not block drawing. */
  }
}
export function progress(signal: Signal, elapsed = 0) {
  if (!allowed()) return;
  const day = today();
  const previewAtEvent = preview;
  void update((s) => {
    advanceProgress(s, day, signal, elapsed);
    if (previewAtEvent) advanceProgress(s, day, 'preview');
    if (s.flags['day:channel'] !== true) {
      s.flags['day:channel'] = true;
      if (previewAtEvent) count(s, 'preview_initial');
      count(s, runtime === 'tauri' ? 'desktop' : 'web');
      if (store) count(s, 'store');
      count(s, innerWidth < 600 ? 'small' : innerWidth < 1024 ? 'medium' : innerWidth < 1600 ? 'large' : 'wide');
    }
  });
}
export function progressPreview(enabled: boolean) {
  preview = enabled;
  if (enabled) progress('preview');
}
export function progressExport(
  result: { saved: boolean; cancelled: boolean; via: string; tooLargeBytes?: number },
  format: string,
  example: boolean,
  qualifies = true,
) {
  if (result.cancelled) return progress('export_cancel');
  if (!result.saved) {
    progress('export_fail');
    if (result.tooLargeBytes) progress('too_large');
    const ext = format.toLowerCase().split('.').pop();
    progress(ext === 'dxf' ? 'fail_dxf' : ext === 'dwg' ? 'fail_dwg' : ext === 'pdf' ? 'fail_pdf' : 'fail_other');
  } else if (result.via === 'browser') progress('download_start');
  else {
    progress('export_ok');
    if (qualifies) progress(example ? 'exercise' : 'result');
  }
}
async function flush() {
  if (!allowed() || !runtime) return;
  const url = resolveUpdateTelemetryEndpoint(runtime);
  const gen = generation;
  try {
    await navigator.locks.request(KEY + '_send', { ifAvailable: true }, async (lock) => {
      if (!lock || gen !== generation || !allowed()) return;
      let batches: Batch[] = [];
      await update((s) => {
        drainProgress(s, () => crypto.randomUUID());
        s.queue = s.queue.filter((x) => today() - x.day <= 7);
        batches = s.queue.slice(0, 8);
      });
      for (const batch of batches) {
        if (!allowed() || gen !== generation) return;
        const body = encodeBatch(batch);
        if (!body) {
          await update((s) => {
            s.queue = s.queue.filter((x) => x.receipt !== batch.receipt);
          });
          continue;
        }
        controller = new AbortController();
        const abort = controller;
        const timeout = setTimeout(() => abort.abort(), 12000);
        try {
          const r = await fetch(url, {
            method: 'POST',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            keepalive: true,
            signal: controller.signal,
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body,
          });
          if (!r.ok || !(await r.json()).ok || !allowed() || gen !== generation) return;
          await update((s) => {
            s.queue = s.queue.filter((x) => x.receipt !== batch.receipt);
          });
        } finally {
          clearTimeout(timeout);
        }
      }
    });
  } catch {
    /* retry retained batches */
  }
}
// A saved preference alone does not mean the optional answers were recorded.
export function progressAnswersSaved() {
  try {
    return progressEnabled() && readState().flags.answered === true;
  } catch {
    return false;
  }
}

export async function setProgressOptIn(enabled: boolean, purpose?: Purpose, sector?: Sector, share = false) {
  generation++;
  controller?.abort();
  try {
    if (!enabled || !readUsageCounterEnabled()) {
      localStorage.removeItem(KEY);
      localStorage.setItem(OPT, 'no');
      return false;
    }
    // A stale survey in another tab must never reverse an explicit refusal.
    if (purpose && progressChoice() === false) return false;
    if (progressChoice() === true) return true;
    if (purpose && purpose !== 'unknown') {
      // Saving a survey is not an opt-in. Only a committed answer consumes the one-time form.
      await update((s) => {
        // Serialize simultaneous saves from different tabs under the progress lock.
        if (s.flags.answered) return;
        s.flags.answered = true;
        const day = today();
        if (share && sector && sector !== 'unknown' && !s.sector && day >= s.start && day - s.start < 14) {
          s.sector = sector;
          // Pending events will be included by drainProgress. Only add previously drained ones.
          const counts: Counts = {};
          for (const key of industryMilestones) {
            if (s.flags[key] && !s.pending[key]) counts[key] = 1;
          }
          if (Object.keys(counts).length) {
            s.queue.push({ day, startWeek: week(s.start), receipt: crypto.randomUUID(), sector, counts });
          }
        }
        s.queue.push({
          day,
          startWeek: week(day),
          receipt: crypto.randomUUID(),
          purpose,
          sector: sector || 'unknown',
          counts: { answer: 1 },
        });
      });
      if (!progressAnswersSaved()) return false;
    } else {
      localStorage.setItem(OPT, 'yes');
    }
    progress('open');
    void flush();
    return progressEnabled();
  } catch {
    return false;
  }
}

export function startProgress(rt: string, disabled: boolean, bundle?: string) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  // Tauri reports both Mac app and DMG bundles as "macos".
  if (rt === 'tauri' && bundle === 'macos') bundle = 'dmg';
  store = bundle === 'msix';
  channel =
    rt === 'web'
      ? 'web'
      : bundle && ['nsis', 'msi', 'dmg', 'appimage', 'deb', 'msix', 'pwa'].includes(bundle)
        ? bundle
        : 'unknown';
  preview = readShowPreviewFeatures();
  runtime = !disabled && (rt === 'web' || rt === 'tauri') ? rt : null;
  if (!progressEnabled()) {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // Storage may be unavailable.
    }
  }
  if (!runtime) {
    generation++;
    controller?.abort();
    return;
  }
  if (timer !== undefined) return;
  let lastInput = -Infinity,
    previous = performance.now(),
    lastFlush = previous;
  function tick() {
    const now = performance.now();
    const delta = Math.min(now, lastInput + 120000) - previous;
    const awake = now - previous <= 30000;
    previous = now;
    if (!allowed()) {
      lastInput = -Infinity;
      return;
    }
    if (awake && delta > 0 && document.visibilityState === 'visible' && document.hasFocus()) {
      progress('open', Math.min(delta, Date.now() % DAY));
    }
    if (!awake) lastInput = -Infinity;
    if (now - lastFlush >= 120000) {
      lastFlush = now;
      void flush();
    }
  }
  function input(e: Event) {
    if (!e.isTrusted || !document.hasFocus() || document.hidden || !allowed()) return;
    const now = performance.now();
    if (now - lastInput > 120000) previous = now;
    lastInput = now;
  }
  function leave() {
    lastInput = -Infinity;
    void flush();
  }
  for (const name of ['keydown', 'pointerdown', 'wheel'])
    window.addEventListener(name, input, { capture: true, passive: true });
  window.addEventListener('blur', leave);
  window.addEventListener('pagehide', leave);
  window.addEventListener('storage', (e) => {
    if (e.key === null || ((e.key === OPT || e.key === USAGE_COUNTER_ENABLED_STORAGE_KEY) && !progressEnabled())) {
      generation++;
      controller?.abort();
      lastInput = -Infinity;
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leave();
    else progress('open');
  });
  timer = window.setInterval(tick, 10000);
  progress('open');
  void flush();
}
