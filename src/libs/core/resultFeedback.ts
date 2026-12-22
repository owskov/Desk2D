/**
 * Voluntary result feedback after a concrete task (first task: PDF export).
 *
 * Asks rarely and discreetly "Did you get the result you wanted?" 👍/👎 in a non-blocking toast.
 *
 * Privacy guarantees:
 * - Nothing is sent until the user presses Send. A rating can be sent without text and without technical details.
 * - Technical details are off by default and limited to app version, coarse platform and a work area the user
 *   picks; they are shown to the user before sending.
 * - Never attaches the drawing, file names, screenshots, command history, session events or identifiers.
 *   The request is sent without cookies (`credentials: 'omit'`) and carries no user or device id.
 * - Kept apart from usage statistics (Model 2A): this module never records usage counters, and the local
 *   prompt state below is not part of any statistics payload.
 *
 * Local state (localStorage `desk2d_result_feedback_v1`): an export counter, the next allowed time and the
 * "Don't ask again" flag. Nothing else.
 */
import type { PreferenceStorageLike } from './appPreferences';
import { detectRuntimeMode, type FeedbackReportMeta } from './diagnostics';
import { detectDesktopNudgePlatform } from './desktopAppNudge';

export const RESULT_FEEDBACK_STORAGE_KEY = 'desk2d_result_feedback_v1';
/** The first question comes on the 3rd PDF export, never on the first impression. */
export const RESULT_FEEDBACK_MIN_EXPORTS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** After the question was shown (also when closed): wait at least 30 days. */
export const RESULT_FEEDBACK_COOLDOWN_MS = 30 * DAY_MS;
/** After an answer was sent: wait at least 90 days. */
export const RESULT_FEEDBACK_ANSWERED_COOLDOWN_MS = 90 * DAY_MS;
/** A question that could not be shown yet (a dialog was open) expires after 10 minutes. */
export const RESULT_FEEDBACK_PENDING_TTL_MS = 10 * 60 * 1000;

export type ResultFeedbackTask = 'pdf-export';
export type ResultFeedbackOutcome = 'ok' | 'failed';
export type ResultFeedbackRating = 'up' | 'down';
/** Same choices as the industry question in Settings, but stored and sent separately (never linked to statistics). */
export const RESULT_FEEDBACK_WORK_AREAS = [
  'unknown',
  'building',
  'design',
  'metal',
  'wood',
  'electrical',
  'landscape',
  'education',
  'other',
] as const;
export type ResultFeedbackWorkArea = (typeof RESULT_FEEDBACK_WORK_AREAS)[number];

export interface ResultFeedbackState {
  /** PDF exports (completed or failed) since the question was last shown. */
  exports: number;
  /** Earliest time (ms) the question may be shown again. */
  nextAt: number;
  /** "Don't ask again". */
  off: boolean;
}

const EMPTY: ResultFeedbackState = { exports: 0, nextAt: 0, off: false };

function defaultStorage(): PreferenceStorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readResultFeedbackState(storage: PreferenceStorageLike | null = defaultStorage()): ResultFeedbackState {
  try {
    const raw = storage?.getItem(RESULT_FEEDBACK_STORAGE_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<ResultFeedbackState>;
    const exports = Number(parsed.exports);
    const nextAt = Number(parsed.nextAt);
    return {
      exports: Number.isFinite(exports) && exports > 0 ? Math.min(Math.floor(exports), 1000) : 0,
      nextAt: Number.isFinite(nextAt) && nextAt > 0 ? nextAt : 0,
      off: parsed.off === true,
    };
  } catch {
    return { ...EMPTY };
  }
}

function write(state: ResultFeedbackState, storage: PreferenceStorageLike | null): ResultFeedbackState {
  try {
    storage?.setItem(RESULT_FEEDBACK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage blocked: the question simply follows the in-memory decision for this session.
  }
  return state;
}

/**
 * Count one finished PDF export (completed or failed; a cancelled save dialog is not counted) and say whether
 * the question may be offered now. Offering does not consume the cooldown: call `markResultFeedbackShown`
 * once the question is actually visible.
 */
export function recordResultFeedbackTask(
  outcome: ResultFeedbackOutcome,
  opts: { storage?: PreferenceStorageLike | null; now?: number } = {},
): boolean {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const now = opts.now ?? Date.now();
  const prev = readResultFeedbackState(storage);
  if (prev.off) return false;
  const next = write({ ...prev, exports: Math.min(prev.exports + 1, 1000) }, storage);
  if (now < next.nextAt) return false;
  // A failed export is the case we most need to understand, so it may ask before the 3rd export.
  return outcome === 'failed' || next.exports >= RESULT_FEEDBACK_MIN_EXPORTS;
}

export function markResultFeedbackShown(opts: { storage?: PreferenceStorageLike | null; now?: number } = {}): ResultFeedbackState {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const now = opts.now ?? Date.now();
  const prev = readResultFeedbackState(storage);
  return write({ ...prev, exports: 0, nextAt: Math.max(prev.nextAt, now + RESULT_FEEDBACK_COOLDOWN_MS) }, storage);
}

export function markResultFeedbackAnswered(opts: { storage?: PreferenceStorageLike | null; now?: number } = {}): ResultFeedbackState {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const now = opts.now ?? Date.now();
  const prev = readResultFeedbackState(storage);
  return write({ ...prev, exports: 0, nextAt: Math.max(prev.nextAt, now + RESULT_FEEDBACK_ANSWERED_COOLDOWN_MS) }, storage);
}

/** "Don't ask again", remembered locally. */
export function disableResultFeedback(opts: { storage?: PreferenceStorageLike | null } = {}): ResultFeedbackState {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  return write({ ...readResultFeedbackState(storage), off: true }, storage);
}

// ---------- Task outcome signal (any PDF export path reports here) ----------

type Listener = (task: ResultFeedbackTask, outcome: ResultFeedbackOutcome) => void;
const listeners = new Set<Listener>();

export function onResultFeedbackTask(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Report that a PDF export finished (completed or failed). Never throws and never delays the export. */
export function notePdfExportOutcome(outcome: ResultFeedbackOutcome): void {
  for (const l of [...listeners]) {
    try {
      l('pdf-export', outcome);
    } catch {
      // A listener must never affect the export.
    }
  }
}

// ---------- Optional technical details (shown before sending) ----------

export interface ResultFeedbackTechnical {
  version: string;
  /** Coarse platform, e.g. "Desktop app · Windows" or "Browser · macOS". */
  platform: string;
  workArea: ResultFeedbackWorkArea;
}

export function collectResultFeedbackTechnical(workArea: ResultFeedbackWorkArea): ResultFeedbackTechnical {
  const version = typeof __FREE2DCAD_APP_VERSION__ !== 'undefined' ? __FREE2DCAD_APP_VERSION__ : '1.0.0';
  const runtime = detectRuntimeMode();
  const os = detectDesktopNudgePlatform();
  const osLabel = os === 'windows' ? 'Windows' : os === 'macos' ? 'macOS' : os === 'linux' ? 'Linux' : 'Other';
  const kind = runtime === 'tauri' ? 'Desktop app' : runtime === 'desktop-loopback' ? 'Local launcher' : 'Browser';
  return { version, platform: `${kind} · ${osLabel}`, workArea };
}

const RATING_TEXT: Record<ResultFeedbackRating, string> = {
  up: '👍 Yes, I got the result I wanted',
  down: '👎 No, I did not get the result I wanted',
};
const WORK_AREA_TEXT: Record<ResultFeedbackWorkArea, string> = {
  building: 'Construction',
  design: 'Architecture and consulting',
  metal: 'Metal and machinery',
  wood: 'Wood and furniture',
  electrical: 'Electrical',
  landscape: 'Landscaping',
  education: 'Teaching and research',
  other: 'Other',
  unknown: 'Not stated',
};

export const RESULT_FEEDBACK_MAX_COMMENT = 1000;
export const RESULT_FEEDBACK_MAX_EMAIL = 160;

/** Same rule as the server (website/functions/api/feedback.js), so a typo is caught before sending. */
export function isResultFeedbackEmailValid(email: string): boolean {
  const e = email.trim();
  return e.length <= RESULT_FEEDBACK_MAX_EMAIL && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

/** The complete report as sent. Contains only what the user saw in the prompt. */
export function buildResultFeedbackMeta(input: {
  rating: ResultFeedbackRating;
  comment?: string;
  technical?: ResultFeedbackTechnical | null;
  /** Voluntary, only so we can reply; sent with this one report only and never stored. */
  contactEmail?: string;
  nowIso?: string;
}): FeedbackReportMeta {
  const email = (input.contactEmail ?? '').trim();
  const comment = (input.comment ?? '').replace(/\r\n/g, '\n').trim().slice(0, RESULT_FEEDBACK_MAX_COMMENT);
  const t = input.technical;
  const lines = [
    'Voluntary result feedback after a PDF export.',
    '',
    `Did you get the result you wanted? ${RATING_TEXT[input.rating]}`,
    `${input.rating === 'up' ? 'What worked well?' : 'What got in the way?'} ${comment || '(no comment)'}`,
    t
      ? `Technical details: Desk2D ${t.version} · ${t.platform} · Work area: ${WORK_AREA_TEXT[t.workArea]}`
      : 'Technical details: not included',
  ];
  return {
    kind: 'feature',
    category: 'export-pdf',
    title: `PDF export result: ${input.rating === 'up' ? '👍' : '👎'}`,
    description: lines.join('\n'),
    source: 'in-app',
    includeDiagnostics: false,
    attachedFiles: [],
    createdAt: input.nowIso ?? new Date().toISOString(),
    ...(email && isResultFeedbackEmailValid(email) ? { contactEmail: email } : {}),
  };
}
