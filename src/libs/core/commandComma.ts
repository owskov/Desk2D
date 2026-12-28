/**
 * "Comma on the command line" (#252): does 12,5 typed by a person mean the point x=12, y=5 (AutoCAD) or the
 * number 12.5? The choice is stored per device. Until it is made the AutoCAD reading applies, and the first time
 * 12,5 is typed where Desk2D waits for one number (radius, height, factor, angle …) a dialog asks.
 *
 * Scripts, LISP, AI tools and pasted command lists never come through here: they always read x,y.
 */
import { parseNumberExpr, withInputUnits, type CommaReading, type TypedCommaMode } from './coords';
import type { CadUnit } from './types';
import type { PreferenceStorageLike } from './appPreferences';

export const COMMAND_COMMA_STORAGE_KEY = 'desk2d_command_comma_v1';

/** Point notation shown in the dialog, Settings and the prompt for the decimal comma choice. */
export const DECIMAL_POINT_EXAMPLE = '10,5;20';

/** Show the two valid interpretations in drawing units, including marked lengths. */
export function commaChoiceExamples(text: string, units: CadUnit) {
  const raw = text.trim();
  const [xs, ys] = raw.split(',');
  return withInputUnits(units, () => {
    const display = (part: string) => {
      if (Number.isFinite(Number(part))) return String(Number(part));
      const n = parseNumberExpr(part);
      return n === null ? part : String(Number(n.toPrecision(12)));
    };
    return { raw, x: display(xs), y: display(ys), dot: display(raw.replace(',', '.')), example: DECIMAL_POINT_EXAMPLE };
  }).result;
}

function defaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Restricted storage (sandboxed iframe, private mode)
  }
  return null;
}

/** The saved choice, or null when the user has not chosen yet (then x,y applies and the dialog may ask once). */
export function readCommandCommaMode(storage?: PreferenceStorageLike | null): TypedCommaMode | null {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(COMMAND_COMMA_STORAGE_KEY);
    return raw === 'separator' || raw === 'decimal' ? raw : null;
  } catch {
    return null;
  }
}

export function writeCommandCommaMode(mode: TypedCommaMode, storage?: PreferenceStorageLike | null): TypedCommaMode {
  const store = storage === undefined ? defaultStorage() : storage;
  try {
    store?.setItem(COMMAND_COMMA_STORAGE_KEY, mode);
  } catch {
    // Quota / privacy mode: the choice still applies for this session.
  }
  return mode;
}

const NUMBER_NOUN =
  'radius|height|distance|factor|angle|length|width|diameter|percentage|sides|turns|tolerance|spacing|depth|thickness|value|rotation|scale';
const POINT_NOUN = 'point|corner|center|centre|location|position|origin|vertex|endpoint|base';
// "Specify radius", "Enter fillet radius", "type new distance", "Enter number of sides", "Type the TRUE distance".
const NUMBER_ASK = new RegExp(`\\b(?:specify|enter|type)\\b(?:\\s+[a-z0-9-]+){0,4}?\\s+(?:${NUMBER_NOUN})\\b`, 'i');
// "Specify start point", "Specify second endpoint of diameter", "Click center", "Specify angle vertex point".
const POINT_ASK = new RegExp(`\\b(?:specify|pick|click|select)\\b(?:\\s+[a-z0-9-]+){0,3}?\\s+(?:${POINT_NOUN})\\b`, 'i');

/**
 * Whether a command step mainly waits for one number (radius, height, distance, factor, angle …), judged from its
 * English prompt. Steps that mainly wait for a point ("LINE Specify next point") return false: there 100,50 is a point.
 */
export function promptExpectsNumber(prompt: string | undefined | null): boolean {
  if (!prompt) return false;
  // Current values in (…) and defaults in <…> name nouns ("Height=12") without asking for them.
  const p = prompt.replace(/\([^)]*\)/g, ' ').replace(/<[^>]*>/g, ' ');
  const num = NUMBER_ASK.exec(p);
  if (!num) return false;
  const pt = POINT_ASK.exec(p);
  return !pt || pt.index > num.index;
}

export type CommaStepRole =
  /** Step expects ONLY one number: a comma-pair must never be used as size, distance or click. */
  | 'number-only'
  /** Step mainly expects one number (so unset asks once), but a real point is also a legal answer (e.g. CIRCLE radius). */
  | 'number-or-point'
  /** Step expects a point, pick, keyword or comma-separated list (never asks the one-time dialog). */
  | 'point';

export type CommaRefuseReason =
  /** Separates x and y active on a number-only step (hint: type a number with a dot or switch in Settings). */
  | 'separator-number-only'
  /** Separates x and y active, and the typed comma list is not a valid coordinate (e.g. "95,5, 52,25"). */
  | 'separator-invalid-coord';

export type CommaDecision =
  /** Send the text to the command as usual. */
  | { kind: 'submit'; mode: TypedCommaMode; asPoint?: true }
  /** Ask once: point or number? (Decimal mark is pre-selected.) */
  | { kind: 'ask' }
  /** Keep the text on the command line and show a short hint instead of guessing or drawing wrong geometry.
   *  When `reason` is omitted, the decimal mark refusal hint applies (semicolon for points). */
  | { kind: 'refuse'; reason?: CommaRefuseReason };

/**
 * Decide what to do with typed text from what `parseCadInput` did with it in a dry run (`readings`, collected with the
 * effective mode), the saved choice (`saved`, null = not chosen) and the step's comma role.
 * `separatorValidPoint`: in decimal mode, whether a rejected coordinate-only value (e.g. 12,5,0 / @10,5 / 1.5,2.5)
 * actually parses as a valid point in separator mode (false for invalid 4-part lists like "95,5, 52,25").
 */
export function decideTypedComma(
  readings: readonly CommaReading[],
  saved: TypedCommaMode | null,
  roleOrExpectsNumber: CommaStepRole | boolean,
  commandRefused = false,
  separatorValidPoint = true,
): CommaDecision {
  const role: CommaStepRole =
    typeof roleOrExpectsNumber === 'boolean'
      ? (roleOrExpectsNumber ? 'number-or-point' : 'point')
      : roleOrExpectsNumber;
  const expectsNumber = role !== 'point';
  const mode: TypedCommaMode = saved ?? 'separator';
  if (mode === 'decimal') {
    // A comma number the step cannot use (100,100 at "Specify center point") is most likely a point typed out of habit:
    // keep the text and show how to type a point instead of turning it into "Invalid input".
    if (readings.some((r) => r.as === 'rejected')) {
      // Multi-comma values like @12,5,0 or 12,5,3 must NEVER be read as 3D points in decimal mode:
      // refuse them with a semicolon hint (finde-ux-20261225-1320 K1).
      const hasMultiComma = readings.some((r) => r.as === 'rejected' && (r.raw.match(/,/g)?.length ?? 0) >= 2);
      if (hasMultiComma) return { kind: 'refuse' };
      // Single-comma coordinate-only forms like 1.5,2.5 or @10,5 where a point is asked stay points (#172 svar).
      return !expectsNumber && separatorValidPoint
        ? { kind: 'submit', mode: 'separator', asPoint: true }
        : { kind: 'refuse' };
    }
    return commandRefused && readings.some((r) => r.as === 'number')
      ? { kind: 'refuse' }
      : { kind: 'submit', mode };
  }
  if (readings.some((r) => r.as === 'rejected')) {
    return { kind: 'refuse', reason: role === 'number-only' ? 'separator-number-only' : 'separator-invalid-coord' };
  }
  if (saved === null && expectsNumber && readings.some((r) => r.as === 'point' && r.ambiguous)) return { kind: 'ask' };
  if (role === 'number-only' && readings.some((r) => r.as === 'point')) {
    return { kind: 'refuse', reason: 'separator-number-only' };
  }
  return { kind: 'submit', mode };
}

/** Concrete examples derived from a refused typed input for concise history hints. */
export function suggestCommaHintExamples(typed: string): { number: string; semicolon: string; dotCoord: string } {
  const s = typed.trim();
  // "95,5, 52,25" or "@95,5, 52,25" -> semicolon "95,5;52,25", dot-comma "95.5,52.25"
  const pair = /^([@#]?)([-+]?\d+,\d+)\s*,\s*([-+]?\d+,\d+)$/.exec(s);
  if (pair) {
    const [, prefix, a, b] = pair;
    return {
      number: a.replace(',', '.'),
      semicolon: `${prefix}${a};${b}`,
      dotCoord: `${prefix}${a.replace(',', '.')},${b.replace(',', '.')}`,
    };
  }
  // 3-part comma input like "@12,5,0" or "12,5,0" -> semicolon "@12,5;0" / "12,5;0"
  const triple = /^([@#]?)([-+]?\d+,\d+)\s*,\s*([-+]?\d+)$/.exec(s);
  if (triple) {
    const [, prefix, a, b] = triple;
    return {
      number: a.replace(',', '.'),
      semicolon: `${prefix}${a};${b}`,
      dotCoord: `${prefix}${a.replace(',', '.')},${b}`,
    };
  }
  // Single ambiguous number like "80,5" or "-12,5"
  if (/^[-+]?\d+,\d+$/.test(s)) {
    return {
      number: s.replace(',', '.'),
      semicolon: s.replace(',', ';'),
      dotCoord: '10.5,20',
    };
  }
  // Simple coordinate like "@10,5", "100,100", "14 1/2,-1", or "6-3/4,-3"
  if (/^[@#]?[-+]?\d*\.?\d+,[-+]?\d*\.?\d+$/.test(s)) {
    return {
      number: '12.5',
      semicolon: s.replace(',', ';'),
      dotCoord: '10.5,20',
    };
  }
  const commaParts = s.split(',');
  if (commaParts.length === 2 && commaParts.every((p) => /^[@#]?[-+\d./()\s]+$/.test(p.trim()) && /\d/.test(p))) {
    return {
      number: '12.5',
      semicolon: `${commaParts[0].trim()};${commaParts[1].trim()}`,
      dotCoord: '10.5,20',
    };
  }
  return {
    number: '12.5',
    semicolon: DECIMAL_POINT_EXAMPLE,
    dotCoord: '10.5,20',
  };
}

/**
 * Pasted text that is one value (12,5 or @10,5<45, also with a line break at the end as from a spreadsheet cell) is
 * read like typed text, with the person's choice. Pasted text with several values or lines is a command list and
 * always reads a comma as x,y, without a question (#172 svar).
 */
export function isSinglePastedValue(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && !/\s/.test(t);
}

/** Plain point text for the history: "(12, 5)". */
export function formatCommaPoint(p: { x: number; y: number }): string {
  const f = (n: number) => String(Number(n.toPrecision(12)));
  return `(${f(p.x)}, ${f(p.y)})`;
}

/**
 * Languages whose users normally write decimal commas (true) vs decimal points (false: English, Chinese).
 * Determines which option is pre-selected and focused in the first-time "point or number?" dialog (K2).
 */
export function prefersDecimalCommaLanguage(lang: string): boolean {
  const code = String(lang || 'en').toLowerCase().split('-')[0];
  return code !== 'en' && code !== 'zh';
}

/**
 * Clear history note when a comma number like "10,20" is read as a direct distance at a point step in decimal mode,
 * showing the exact distance and reminding the user how to type a point with a semicolon (K1).
 */
export function formatDecimalDistanceNote(
  raw: string,
  value: number,
  _lang: string,
  fmt: (key: string, vars: Record<string, string>) => string,
): string {
  const trimmed = raw.trim();
  const distText = /^[-+]?\d+,\d+$/.test(trimmed) ? trimmed : String(Number(value.toPrecision(12)));
  const pointHint = suggestCommaHintExamples(trimmed).semicolon;
  return fmt('{v0} was read as the distance {v1} in the cursor direction (for a point, type {v2}).', {
    v0: trimmed,
    v1: distText,
    v2: pointHint,
  });
}
