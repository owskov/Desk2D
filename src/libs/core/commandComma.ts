/**
 * "Comma on the command line" (#252): does 12,5 typed by a person mean the point x=12, y=5 (AutoCAD) or the
 * number 12.5? The choice is stored per device. Until it is made the AutoCAD reading applies, and the first time
 * 12,5 is typed where Desk2D waits for one number (radius, height, factor, angle …) a dialog asks.
 *
 * Scripts, LISP, AI tools and pasted command lists never come through here: they always read x,y.
 */
import type { CommaReading, TypedCommaMode } from './coords';
import type { PreferenceStorageLike } from './appPreferences';

export const COMMAND_COMMA_STORAGE_KEY = 'desk2d_command_comma_v1';

/** Point notation shown in the dialog, Settings and the prompt for the decimal comma choice. */
export const DECIMAL_POINT_EXAMPLE = '10,5;20';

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

export type CommaDecision =
  /** Send the text to the command as usual. */
  | { kind: 'submit'; mode: TypedCommaMode; asPoint?: true }
  /** Ask once: point or number? */
  | { kind: 'ask' }
  /** Decimal comma choice, the text could only be a point with commas (12,5,3 or @10,5) and one number is asked:
   *  explain, do not guess. (Where a point is asked it is read as that point: `submit` with `asPoint`.) */
  | { kind: 'refuse' };

/**
 * Decide what to do with typed text from what `parseCadInput` did with it in a dry run (`readings`, collected with the
 * effective mode), the saved choice (`saved`, null = not chosen) and whether the step waits for one number.
 */
export function decideTypedComma(
  readings: readonly CommaReading[],
  saved: TypedCommaMode | null,
  expectsNumber: boolean,
  commandRefused = false,
): CommaDecision {
  const mode: TypedCommaMode = saved ?? 'separator';
  if (mode === 'decimal') {
    // A comma number the step cannot use (100,100 at "Specify center point") is most likely a point typed out of habit:
    // keep the text and show how to type a point instead of turning it into "Invalid input".
    if (readings.some((r) => r.as === 'rejected')) {
      // 12,5,0 / 1.5,2.5 / @10,5 can only be a coordinate: where a point is asked, it is that point (#172 svar).
      return expectsNumber ? { kind: 'refuse' } : { kind: 'submit', mode: 'separator', asPoint: true };
    }
    return commandRefused && readings.some((r) => r.as === 'number') ? { kind: 'refuse' } : { kind: 'submit', mode };
  }
  if (saved === null && expectsNumber && readings.some((r) => r.as === 'point' && r.ambiguous)) return { kind: 'ask' };
  return { kind: 'submit', mode };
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
